import { bpSeries } from "./bp-series.js";
import { SETTLED_MIN_DAYS } from "./blood-pressure-read.js";
import fs from "node:fs";
import { db } from "../db.js";
import { emitBrainEvent } from "../brainEvents.js";
import { emitEnrichTransition } from "../enrichBus.js";
import { inferHealthDocumentKind, normalizeHealthDocumentKind } from "../healthDocumentKinds.js";
import { activeTimeZone } from "../tz.js";
import { contextTagLabel, isContextTagKey } from "../contextTags.js";
import { safeUploadPath } from "../uploadPaths.js";
import { invalidateDayRead } from "./intelligence.js";
import { injuriesResolvedBySymptoms, type SymptomResolution } from "./injury-symptom-link.js";
import { sensorAgeDays } from "./sensor-freshness.js";
import { daysBetweenISO, localDateISO, stampLocalDay } from "./shared.js";
import { copyDeep, requestMemo } from "./request-memo.js";
import { listExercises } from "./exercises.js";
import { bodyRegion, resolveGroup } from "./exercise-canon.js";
import { labUnitsCompatible, normalizeMarkerReading, parseLabNumber, seriesUnitsCompatible } from "./lab-units.js";
import { canonicalMarker, canonicalMarkerForReading, isNonAnalyteMarkerName, normalizeMarkerName } from "./marker-canon.js";
import { bumpMarkerDataVersion, currentMarkerDataVersion, resetMarkerDataVersion } from "./marker-cache.js";
import { directiveMarkerKeys } from "./directives-read.js";
import { syncMeasuredRmrFromHealthDocs } from "./metabolism.js";
import { bumpTrainingDataVersion } from "./training-cache.js";
import { capStr } from "./nutrition.js";
import { getPlan } from "./plan.js";
import { getProfile } from "./profile.js";
import { dailyManualWeighIns } from "./bodyweight.js";
import { matchClinicalReferenceRange } from "./reference-ranges.js";
import { getSettings, pickHealthAgentOrder } from "./settings.js";
import {
  type OptimalZone,
  applyReviewDirectives,
  isNonClinicalMarker,
  markerGroup,
  matchOptimalZone,
  presentGroups,
} from "./propagation.js";
import { belowOptimalFloor, optimalDistance, unitAnalyteZone, withinOptimal } from "./propagation-data.js";
import { markSupersededMeasures, withDerivedReadings } from "./doctor-loop-derived.js";
import { foldedIntoStudyId, foldsIntoStudy } from "./imaging-source.js";

// A modern comprehensive panel (e.g. Function Health) lists 100+ markers. Cap
// generously so a complete transcription is never silently clipped, while still
// bounding a runaway/garbage response. Shared by both the in-place enrich apply
// path (enrich.ts cleanMarkers) and the derived-panel writer below.
export const MAX_MARKERS_PER_PANEL = 250;
export const MAX_CLINICAL_FACTS_PER_DOC = 200;

const CLINICAL_FACT_KINDS = new Set([
  "condition",
  "medication",
  "allergy",
  "procedure",
  "immunization",
  "encounter",
  "family_history",
  "social_history",
  "care_team",
  "other",
]);

export function cleanClinicalFacts(raw: any, max = MAX_CLINICAL_FACTS_PER_DOC): any[] {
  const out: any[] = [];
  const seen = new Set<string>();
  for (const f of Array.isArray(raw) ? raw : []) {
    if (!f || typeof f !== "object") continue;
    const kindRaw = String(f.kind ?? "").trim();
    const kind = CLINICAL_FACT_KINDS.has(kindRaw) ? kindRaw : "other";
    const name = capStr(f.name, 180);
    if (!name) continue;
    const dateRaw = String(f.date ?? "").trim();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : null;
    const status = capStr(f.status, 80);
    const detail = capStr(f.detail, 500);
    const source = capStr(f.source, 160);
    const key = [kind, date ?? "", name.toLowerCase(), (status ?? "").toLowerCase(), (detail ?? "").toLowerCase()].join(
      "|"
    );
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      kind,
      date,
      name,
      status: status ?? null,
      detail: detail ?? null,
      source: source ?? null,
    });
    if (out.length >= max) break;
  }
  return out;
}

function validHealthSignalDate(value: unknown): string {
  const date = String(value ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDateISO();
}

function healthDocumentSignalState(row: any): { markers: boolean; medications: boolean } {
  const parsed = row?.parsed ?? row?.parsed_json ?? null;
  let hydrated = parsed;
  if (typeof parsed === "string") {
    try {
      hydrated = JSON.parse(parsed);
    } catch {
      hydrated = null;
    }
  }
  return {
    markers: Array.isArray(hydrated?.markers) && hydrated.markers.length > 0,
    medications: cleanClinicalFacts(hydrated?.clinical_facts, MAX_CLINICAL_FACTS_PER_DOC).some(
      (fact: any) => fact.kind === "medication"
    ),
  };
}

function emitHealthDocumentSignals(row: any, changed?: { markers?: boolean; medications?: boolean }): void {
  if (!row) return;
  const state = healthDocumentSignalState(row);
  const date = validHealthSignalDate(stampLocalDay(row.doc_date || row.created_at));
  const entityId = row.source_doc_id ?? row.id;
  if (changed?.markers ?? state.markers) {
    emitBrainEvent({
      kind: "health_marker_changed",
      domain: "health",
      date,
      entity_id: entityId,
      subject_key: `health-document:${entityId}`,
      clinical: true,
    });
  }
  if (changed?.medications ?? state.medications) {
    emitBrainEvent({
      kind: "medication_changed",
      domain: "health",
      date,
      entity_id: entityId,
      subject_key: `health-document:${entityId}:medications`,
      clinical: true,
    });
  }
}

// Active medications the user is on, read from the clinical_facts extracted out of
// uploaded health records (a MyChart/CCDA medication list, kind === 'medication'). This
// is the ONLY place meds are captured — there is NO meds CRUD — so it degrades to [] when
// no uploaded record carries a medication section. Deduped by name (most-recent record
// wins), with clearly inactive/discontinued entries dropped. Names are returned verbatim
// for the connected brain to reason WITH (e.g. an off-optimal marker despite a medication
// that targets it). INFORMATIONAL, never a prescription.
const INACTIVE_MED_STATUS =
  /\b(discontinued|inactive|stopped|resolved|completed|historical|no longer|d\/c'?d|expired|held)\b/i;
export function activeMedications(): Array<{ name: string; status: string | null; date: string | null }> {
  const rows = db
    .prepare(
      `SELECT doc_date, created_at, parsed_json FROM health_documents
       ORDER BY COALESCE(doc_date, substr(created_at, 1, 10)) DESC, id DESC`
    )
    .all() as any[];
  const byName = new Map<string, { name: string; status: string | null; date: string | null }>();
  for (const row of rows) {
    let parsed: any = null;
    try {
      parsed = row.parsed_json ? JSON.parse(row.parsed_json) : null;
    } catch {
      continue;
    }
    for (const f of cleanClinicalFacts(parsed?.clinical_facts, 500)) {
      if (f.kind !== "medication") continue;
      if (f.status && INACTIVE_MED_STATUS.test(f.status)) continue;
      const key = f.name.toLowerCase();
      if (!byName.has(key)) byName.set(key, { name: f.name, status: f.status ?? null, date: f.date ?? null }); // DESC order → first seen is most recent
    }
  }
  return [...byName.values()];
}

function isNonResultMarkerValue(value: unknown): boolean {
  const v = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!v) return true;
  return /^(?:tnp(?:\s+index)?|test not performed|not performed|not tested|not done|cancelled|canceled|not run)$/i.test(
    v
  );
}

function isAnthropometricMarkerKey(key: string): boolean {
  return key === "body weight" || key === "height";
}

// Coarse, provider-agnostic estimate of how many results a pasted lab panel
// contains. Used ONLY to DETECT a grossly incomplete extraction (a model that
// curated 111 markers down to 44) so the ingest path can re-run with a stricter
// prompt — it is never used to build markers. Counts "value lines": a marker's
// value sits on its own line and starts with a number/comparator, or is one of a
// small set of qualitative results. Section headers and marker NAMES start with a
// letter (and aren't in the qualitative set), and the "In/Above/Below Range" flag
// lines are deliberately excluded — so this approximates one count per marker.
// Deliberately rough (±20% is fine for "is this way short?"); never exact.
// Deliberately excludes flag-ish words (in/above/below range, normal) so a flag
// line is not mistaken for a value line and double-counted.
const QUALITATIVE_RESULT =
  /^(negative|positive|none seen|not seen|detected|not detected|reactive|non[- ]?reactive|clear|cloudy|hazy|turbid|yellow|colorless|straw|amber|trace|rh\(d\)|a|b|ab|o)\b/i;

export function estimateMarkerCandidates(text: string): number {
  if (!text || typeof text !== "string") return 0;
  let n = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // A value line: starts with a number, sign, comparator or decimal point…
    if (/^[<>≤≥=]?\s*[+-]?(\d|\.\d)/.test(line)) {
      n++;
      continue;
    }
    // …or is a short qualitative result (not a flag word, not a sentence).
    if (line.length <= 24 && QUALITATIVE_RESULT.test(line)) n++;
  }
  return n;
}

function clampInt(value: any, min: number, max: number): number | null {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

// ---------- numeric plausibility / unit guard at lab ingest (defensive) ----------
// A transcription typo (glucose 5000 mg/dL) or a unit mix-up (cholesterol entered in
// mmol/L against a mg/dL band) would otherwise propagate a clinically-WRONG directive
// through the connected brain. This is a CONSERVATIVE last-line guard: it flags ONLY
// clear physiologic impossibilities — a negative, or a value an order of magnitude
// beyond anything a real lab reports — using GENEROUS per-analyte ceilings that sit
// well past the worst real disease value, so a merely-unusual-but-real reading is never
// rejected. Unit-aware: when a recognized marker carries a CONVERTIBLE unit, the value
// is converted to the band's expected unit FIRST (so a "200 mmol/L" LDL is judged as the
// ~7700 mg/dL it really is, and caught). Markers with no known family are left untouched —
// we never reject what we don't understand. It NEVER mutates a value; the caller simply
// SKIPS an implausible reading so it can't reach getMarkerHistory / deriveDirectives.
//
// Bounds are [floor, ceiling] in the analyte's optimal-zone unit. Floors are mostly 0,
// so the floor's real job is rejecting an impossible NEGATIVE; ceilings sit far beyond
// the worst real value, so only a typo / unit error trips them.
const MARKER_PLAUSIBILITY: Record<string, [number, number]> = {
  ApoB: [0, 400],
  "LDL-C": [0, 600],
  "Non-HDL-C": [0, 700],
  Triglycerides: [0, 15000],
  "HDL-C": [0, 250],
  "Total cholesterol": [0, 900],
  "hs-CRP": [0, 600],
  Homocysteine: [0, 300],
  HbA1c: [0, 25],
  "Fasting glucose": [0, 3000],
  "Fasting insulin": [0, 2000],
  Ferritin: [0, 100000],
  "Vitamin D": [0, 400],
  eGFR: [0, 250],
  Creatinine: [0, 50],
  ALT: [0, 20000],
  AST: [0, 20000],
  GGT: [0, 20000],
  TSH: [0, 500],
  "Free T3": [0, 60],
  "Free T4": [0, 30],
  "Vitamin B12": [0, 50000],
  Folate: [0, 200],
  Magnesium: [0, 20],
  Testosterone: [0, 5000],
  Estradiol: [0, 10000],
  "Lp(a)": [0, 2000],
  "Uric acid": [0, 50],
  "Body fat": [0, 80],
  Mercury: [0, 1000],
  "Systolic BP": [30, 350],
  "Diastolic BP": [15, 250],
  VO2max: [0, 120],
  "Resting HR": [10, 300],
  HRV: [0, 600],
};

export interface MarkerPlausibility {
  plausible: boolean;
  reason: string | null;
  value: number | null; // the parsed number, for the caller's convenience (null = non-numeric)
}

function roundForMsg(n: number): number {
  const a = Math.abs(n);
  return a >= 100 ? Math.round(n) : Math.round(n * 100) / 100;
}

// Conservative physiologic-plausibility check for ONE marker reading. Returns
// plausible:true for anything qualitative (non-numeric, e.g. "Negative") or any analyte
// family we don't recognize — we only ever REJECT a clear impossibility. Unit-aware when
// the marker is recognized + the unit is convertible.
export function plausibleMarkerValue(name: string, value: unknown, unit?: string | null): MarkerPlausibility {
  const num = parseLabNumber(value, unit);
  if (num === null) return { plausible: true, reason: null, value: null }; // qualitative / empty — not judged
  if (!Number.isFinite(num)) return { plausible: false, reason: "value is not a finite number", value: null };
  const zone = matchOptimalZone(name);
  const bounds = zone ? MARKER_PLAUSIBILITY[zone.label] : null;
  // Unknown analyte family → no defensible bounds, so accept (never reject what we don't
  // understand). A non-finite was already caught above.
  if (!zone || !bounds) return { plausible: true, reason: null, value: num };

  // Convert to the band's expected unit when the unit is recognized + convertible, so a
  // unit mix-up surfaces as the absurd magnitude it really is. When the unit can't be
  // safely converted (an incompatible family, e.g. Lp(a) mg/dL vs nmol/L) we judge sign
  // only — never magnitude — so we can't false-reject an un-convertible-but-real value.
  let v = num;
  let comparable = true;
  if (unit != null && String(unit).trim()) {
    const norm = normalizeMarkerReading(name, value, String(unit), zone);
    if (norm && typeof norm.value === "number") {
      if (norm.unit_mismatch)
        comparable = false; // couldn't safely convert → don't magnitude-judge
      else v = norm.value; // expected-unit value (possibly converted)
    }
  }

  const [floor, ceil] = bounds;
  // Sign is universally meaningful across every family here (all are non-negative).
  if (num < 0 || v < 0) return { plausible: false, reason: `${zone.label} can't be negative (${num})`, value: num };
  if (!comparable) return { plausible: true, reason: null, value: num };
  if (v < floor)
    return { plausible: false, reason: `${zone.label} ${roundForMsg(v)} sits below any physiologic value`, value: num };
  if (v > ceil)
    return {
      plausible: false,
      reason: `${zone.label} ${roundForMsg(v)} exceeds any physiologic value — likely a unit or transcription error`,
      value: num,
    };
  return { plausible: true, reason: null, value: num };
}

function localTimeHMS(d: Date): string {
  const tz = activeTimeZone();
  if (!tz) return d.toTimeString().slice(0, 8);
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(d);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "00";
    return `${part("hour")}:${part("minute")}:${part("second")}`;
  } catch {
    return d.toTimeString().slice(0, 8);
  }
}

function normalizeBpInput(input: {
  measured_at?: string | null;
  systolic: number;
  diastolic: number;
  pulse?: number | string | null;
  source?: string | null;
  position?: string | null;
  note?: string | null;
}) {
  const systolic = clampInt(input?.systolic, 60, 260);
  const diastolic = clampInt(input?.diastolic, 35, 160);
  if (systolic == null || diastolic == null) throw new Error("systolic and diastolic BP required");
  if (diastolic >= systolic) throw new Error("diastolic must be below systolic");
  const pulse = input.pulse == null || input.pulse === "" ? null : clampInt(input.pulse, 25, 240);
  const source = capStr(String(input.source ?? "manual").trim() || "manual", 40) ?? "manual";
  const position = capStr(input.position, 40);
  const note = capStr(input.note, 240);
  const measured_at = normalizeBpMeasuredAt(input.measured_at);
  return { measured_at, systolic, diastolic, pulse, source, position, note };
}

export function normalizeBpMeasuredAt(input?: string | null, now = new Date()): string {
  const raw = String(input ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return `${raw} 12:00:00`;
  const dt = raw.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?/);
  if (dt) return `${dt[1]} ${dt[2]}:${dt[3] ?? "00"}`;
  return `${localDateISO(now)} ${localTimeHMS(now)}`;
}

export function addBloodPressureReading(input: {
  measured_at?: string | null;
  systolic: number;
  diastolic: number;
  pulse?: number | string | null;
  source?: string | null;
  position?: string | null;
  note?: string | null;
}) {
  const row = normalizeBpInput(input);
  const info = db
    .prepare(
      `INSERT INTO blood_pressure_readings (measured_at, systolic, diastolic, pulse, source, position, note)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(row.measured_at, row.systolic, row.diastolic, row.pulse, row.source, row.position, row.note);
  bumpMarkerHistoryVersion(); // BP readings feed getMarkerHistory's Systolic/Diastolic/Pulse series
  const inserted = db.prepare(`SELECT * FROM blood_pressure_readings WHERE id = ?`).get(info.lastInsertRowid) as any;
  emitBrainEvent({
    kind: "health_marker_changed",
    domain: "health",
    date: validHealthSignalDate(inserted?.measured_at),
    entity_id: inserted?.id ?? Number(info.lastInsertRowid),
    subject_key: "blood-pressure",
    clinical: true,
  });
  return inserted;
}

export function upsertBloodPressureReading(input: {
  measured_at?: string | null;
  systolic: number;
  diastolic: number;
  pulse?: number | string | null;
  source?: string | null;
  position?: string | null;
  note?: string | null;
}): { row: any; created: boolean } {
  const row = normalizeBpInput(input);
  const existing = db
    .prepare(
      `SELECT * FROM blood_pressure_readings
        WHERE measured_at = ?
          AND systolic = ?
          AND diastolic = ?
          AND COALESCE(pulse, -1) = COALESCE(?, -1)
          AND source = ?
        ORDER BY id ASC
        LIMIT 1`
    )
    .get(row.measured_at, row.systolic, row.diastolic, row.pulse, row.source);
  if (existing) return { row: existing, created: false };
  const inserted = addBloodPressureReading(row);
  return { row: inserted, created: true };
}

export function listBloodPressureReadings(limit = 60) {
  return db
    .prepare(`SELECT * FROM blood_pressure_readings ORDER BY measured_at DESC, id DESC LIMIT ?`)
    .all(Math.max(1, Math.min(500, Math.round(Number(limit) || 60)))) as any[];
}

// Window comparisons need the earliest settled series even after years of cuff
// readings. The paginated public log keeps its own limit.
export function bloodPressureHistory() {
  return db
    .prepare(
      "SELECT id,measured_at,systolic,diastolic,pulse,source,position,note FROM blood_pressure_readings ORDER BY measured_at DESC,id DESC"
    )
    .all() as any[];
}

export function deleteBloodPressureReading(id: number) {
  const existing = db.prepare(`SELECT measured_at FROM blood_pressure_readings WHERE id = ?`).get(id) as any;
  const ok = db.prepare(`DELETE FROM blood_pressure_readings WHERE id = ?`).run(id).changes > 0;
  if (ok) {
    bumpMarkerHistoryVersion();
    emitBrainEvent({
      kind: "health_marker_changed",
      domain: "health",
      date: validHealthSignalDate(existing?.measured_at),
      entity_id: id,
      subject_key: "blood-pressure",
      reason: "reading removed",
      clinical: true,
    });
  }
  return { ok };
}

export type BpCategory = "optimal" | "elevated" | "high" | "low";
export function bpRead(rows: any[]) {
  const { home, baseline, clinic, clinicSeries, latest } = bpSeries(rows);
  const level = home ?? clinicSeries ?? latest;
  const category: BpCategory | null = !level
    ? null
    : level.systolic < 90 || level.diastolic < 60
      ? "low"
      : level.systolic >= 130 || level.diastolic >= 80
        ? "high"
        : level.systolic >= 120
          ? "elevated"
          : "optimal";
  const tone = category === "optimal" ? ("strong" as const) : category === "elevated" ? ("steady" as const) : ("watch" as const);
  const label = home
    ? home.days === 1
      ? "Home snapshot"
      : "Home average"
    : clinicSeries
      ? clinicSeries.readings === 1
        ? "Clinic reading"
        : "Clinic average"
      : "No home series";
  const baselineElevatedOrHigh = baseline ? baseline.systolic >= 120 || baseline.diastolic >= 80 : false;
  const trajectory =
    baseline && home
      ? {
          from: baseline,
          to: home,
          dir:
            home.systolic <= baseline.systolic - 10 &&
            category !== "low" &&
            (category === "optimal" || baselineElevatedOrHigh)
              ? ("improving" as const)
              : home.systolic >= baseline.systolic + 10
                ? ("rising" as const)
                : ("holding" as const),
        }
      : null;
  const settledHome = home != null && home.days >= SETTLED_MIN_DAYS;
  const white_coat_note =
    settledHome &&
    clinicSeries != null &&
    clinic != null &&
    clinicSeries.systolic >= home.systolic + 10 &&
    clinic.systolic >= home.systolic + 10
      ? "Clinic readings have run higher than your home average — a possible white-coat pattern."
      : null;
  const lines: string[] = [];
  if (home) {
    lines.push(
      `${label} ${home.systolic}/${home.diastolic} mmHg from ${home.readings} reading${home.readings === 1 ? "" : "s"} across ${home.days} day${home.days === 1 ? "" : "s"}, ending ${home.at}.`
    );
  }
  if (baseline) {
    lines.push(
      `Earlier home average ${baseline.systolic}/${baseline.diastolic} mmHg across ${baseline.days} days, ${baseline.start} to ${baseline.at}.`
    );
  }
  if (clinicSeries && clinicSeries.readings > 1 && clinic) {
    lines.push(
      `Clinic average ${clinicSeries.systolic}/${clinicSeries.diastolic} mmHg across ${clinicSeries.readings} readings, latest ${clinic.systolic}/${clinic.diastolic} mmHg on ${clinic.measured_at.slice(0, 10)}.`
    );
  } else if (clinic) {
    lines.push(`Clinic reading ${clinic.systolic}/${clinic.diastolic} mmHg on ${clinic.measured_at.slice(0, 10)}.`);
  }
  if (!lines.length && latest) {
    lines.push(`Latest reading ${latest.systolic}/${latest.diastolic} mmHg on ${latest.measured_at.slice(0, 10)}. Setting unspecified.`);
  }
  return {
    latest,
    home,
    baseline,
    clinic,
    clinic_series: clinicSeries,
    category,
    label,
    tone,
    trajectory,
    white_coat_note,
    read: lines.join(" ") || "Log a couple of resting home readings and Cairn can read the pattern.",
  };
}

function bpFlag(name: "systolic" | "diastolic" | "pulse", value: number): string | null {
  if (name === "systolic") {
    if (value >= 130) return "high";
    if (value < 90) return "low";
    return "normal";
  }
  if (name === "diastolic") {
    if (value >= 80) return "high";
    if (value < 60) return "low";
    return "normal";
  }
  if (value > 100) return "high";
  if (value < 50) return "low";
  return null;
}

function expandBloodPressureMarker(rawName: string, marker: any): any[] {
  const value = marker?.value;
  const unit = marker?.unit ?? "mmHg";
  const text = String(value ?? "").trim();
  const bp = text.match(/\b(\d{2,3})\s*\/\s*(\d{2,3})\b/);
  if (!bp || !/\b(bp|blood pressure)\b/i.test(rawName)) return [{ ...marker, name: rawName }];
  return [
    { name: "Systolic BP", value: Number(bp[1]), unit, flag: marker.flag ?? null },
    { name: "Diastolic BP", value: Number(bp[2]), unit, flag: marker.flag ?? null },
  ];
}

// ---------- health documents ----------
export function hydrateHealthDoc(row: any) {
  if (!row) return row;
  let parsed: any = null;
  try {
    parsed = row.parsed_json ? JSON.parse(row.parsed_json) : null;
  } catch {
    parsed = null;
  }
  return { ...row, parsed };
}

// Strip the on-disk path from API payloads — it's an internal detail and the
// file is served via a dedicated streaming endpoint, not exposed as a path.
function publicHealthDoc(row: any) {
  if (!row) return row;
  const { file_path, parsed_json: _parsedJson, ...rest } = hydrateHealthDoc(row);
  if (row.kind === "imaging" && rest.parsed?.imaging_study) {
    const imaging = structuredClone(rest.parsed.imaging_study);
    if (imaging.study) {
      delete imaging.study.accession;
      delete imaging.study.study_instance_uid;
    }
    if (imaging.provenance) delete imaging.provenance.source_hash;
    const series = Array.isArray(imaging.dicom?.series) ? imaging.dicom.series : [];
    imaging.dicom = {
      series_count: series.length,
      instance_count: series.reduce((sum: number, item: any) => sum + Number(item?.instance_count ?? 0), 0),
      frame_count: series.reduce((sum: number, item: any) => sum + Number(item?.frame_count ?? 0), 0),
      preview_limitations: [...new Set(series.map((item: any) => item?.preview_support_reason).filter(Boolean))].slice(
        0,
        8
      ),
    };
    rest.parsed = { ...rest.parsed, imaging_study: imaging };
  }
  // A fold's snapshots of the records it absorbed are server bookkeeping for a later
  // restore, never part of what a client reads.
  if (Array.isArray(rest.parsed?.merged_from)) {
    rest.parsed = {
      ...rest.parsed,
      merged_from: rest.parsed.merged_from.map(({ snapshot: _snapshot, ...entry }: any) => entry),
    };
  }
  const study_files =
    row.kind === "imaging"
      ? (
          db
            .prepare(
              `SELECT id, health_document_id, sequence, created_at,
              CASE WHEN source_kind='dicom' THEN NULL ELSE original_name END AS original_name,
              mime, size_bytes, source_kind
         FROM imaging_study_files WHERE health_document_id = ? ORDER BY sequence, id`
            )
            .all(row.id) as any[]
        ).map((file) => ({ ...file, has_file: true }))
      : undefined;
  const since = enrichActive(row.enrichment_status) ? enrichSince.get(Number(row.id)) : undefined;
  // Records shows a pasted imaging report THROUGH its study card. The server decides
  // (it sees every derived row); the client folds on this flag alone.
  const folds = foldsIntoStudy(row);
  // An upload kept when its study folded into a twin is shown under THAT study's card.
  const foldedInto = folds ? foldedIntoStudyId(row) : null;
  return {
    ...rest,
    has_file: !!file_path,
    ...(study_files ? { study_files } : {}),
    ...(since ? { enrich_since: since } : {}),
    ...(folds ? { folds_into_study: true } : {}),
    ...(foldedInto != null ? { folded_into_study: foldedInto } : {}),
  };
}

// When the current read of a document was asked for — so a card can say how long
// it has been reading. Process memory only, by design: health_documents has no
// updated stamp, a fresh upload's own created_at covers the first read, and a
// restart's recovery pass stamps the re-queued rows again when they go
// in_progress. Cleared the moment a read settles.
const enrichSince = new Map<number, string>();

function enrichActive(status: unknown): boolean {
  return status === "pending" || status === "in_progress";
}

export interface HealthDocInput {
  kind?: string;
  doc_date?: string | null;
  original_name?: string | null;
  mime?: string | null;
  file_path?: string | null;
  enrichment_status?: string | null;
  parsed_json?: any;
  summary?: string | null;
  source_doc_id?: number | null;
}

export function addHealthDocument(input: HealthDocInput) {
  const kind = inferHealthDocumentKind({
    kind: input.kind,
    type: input.parsed_json?.type,
    summary: input.summary,
    original_name: input.original_name,
    markers: input.parsed_json?.markers,
    clinical_facts: input.parsed_json?.clinical_facts,
    mime: input.mime,
  });
  const info = db
    .prepare(
      `INSERT INTO health_documents (kind, doc_date, original_name, mime, file_path, parsed_json, summary, enrichment_status, source_doc_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      kind,
      input.doc_date ?? null,
      input.original_name ?? null,
      input.mime ?? null,
      input.file_path ?? null,
      input.parsed_json != null ? JSON.stringify(input.parsed_json) : null,
      input.summary ?? null,
      input.enrichment_status ?? null,
      input.source_doc_id ?? null
    );
  bumpMarkerHistoryVersion(); // a new doc (or a derived panel) can add marker series
  const row = getHealthDocument(Number(info.lastInsertRowid));
  if (input.enrichment_status === "done" || (!input.enrichment_status && (input.summary || input.parsed_json))) recordFirstHealthArrival(Number(info.lastInsertRowid));
  if (kind === "metabolic_test") syncMeasuredRmrFromHealthDocs();
  emitHealthDocumentSignals(row);
  return row;
}

// A single dated panel split out of a multi-record import (one lab visit, scan
// date, etc.). Coerced/clamped like the enrichment apply path.
export interface HealthPanelInput {
  doc_date?: string | null;
  kind?: string;
  summary?: string | null;
  markers?: any[];
  type?: string | null;
  clinical_facts?: any[];
  // The encounter time a deterministic source states ("YYYY-MM-DD HH:MM"), when it states one.
  recorded_at?: string | null;
}

// Replace the derived panels of a source upload with a fresh set (used by
// multi-record ingestion + re-analysis). Each panel becomes its own dated row
// pointing back at `sourceId`; the binary stays only on the source row. Returns
// the rows created. `original_name` is carried through for provenance.
export function replaceHealthPanels(sourceId: number, panels: HealthPanelInput[], originalName?: string | null) {
  const orphans = deleteDerivedHealthDocs(sourceId, false).orphans;
  const created = insertHealthPanels(sourceId, panels, originalName);
  restoreOrphanedTwins(orphans, { settle: false });
  return created;
}

// The deterministic CCDA streams. Only the CCDA pass itself (replaceHealthPanelsByType)
// may file a row under one of these types; an agent's panel that names one is filed
// untyped, so nothing that trusts the deterministic read (the same-encounter fold, the
// coexistence rule below) ever trusts an agent's transcription by mistake.
const CCDA_STREAM_TYPES = new Set(["ccda_results", "ccda_vitals"]);

function insertHealthPanels(
  sourceId: number,
  panels: HealthPanelInput[],
  originalName?: string | null,
  opts: { deterministic?: boolean } = {}
) {
  const created: any[] = [];
  for (const p of Array.isArray(panels) ? panels : []) {
    if (!p || typeof p !== "object") continue;
    const markers = Array.isArray(p.markers)
      ? p.markers
          .filter((m: any) => m && typeof m === "object")
          .slice(0, MAX_MARKERS_PER_PANEL)
          .map((m: any) => {
            // getMarkerHistory reads the lab's PRINTED range off the stored marker
            // (ref_low/ref_high, rescaled with any unit conversion), so a derived panel
            // that drops it loses the source lab's own bounds for that reading.
            const refLow = Number(m.ref_low);
            const refHigh = Number(m.ref_high);
            const out: Record<string, any> = {
              name: String(m.name ?? "").slice(0, 120),
              value: typeof m.value === "number" ? m.value : m.value == null ? null : String(m.value).slice(0, 80),
              unit: m.unit == null ? null : String(m.unit).slice(0, 40),
              flag: ["low", "normal", "high"].includes(m.flag) ? m.flag : null,
            };
            if (m.ref_low != null && Number.isFinite(refLow)) out.ref_low = refLow;
            if (m.ref_high != null && Number.isFinite(refHigh)) out.ref_high = refHigh;
            return out;
          })
          // Drop a physiologically-impossible numeric reading (a transcription typo / unit
          // error) so it can't poison the connected brain's directives. Conservative — only
          // CLEAR impossibilities are skipped; qualitative + unknown-family values pass.
          .filter((m: any) => m.name && !isNonAnalyteMarkerName(m.name) && plausibleMarkerValue(m.name, m.value, m.unit).plausible)
      : [];
    const date = typeof p.doc_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(p.doc_date) ? p.doc_date : null;
    const summary = p.summary == null ? null : String(p.summary).slice(0, 1000);
    const clinicalFacts = cleanClinicalFacts((p as any).clinical_facts, 80);
    if (!markers.length && !summary && !clinicalFacts.length) continue; // an empty panel is noise
    const parsed: Record<string, any> = { markers };
    const type = p.type ? String(p.type).slice(0, 80) : null;
    if (type && (opts.deterministic || !CCDA_STREAM_TYPES.has(type))) parsed.type = type;
    if (opts.deterministic) {
      // server-only provenance: this row is the deterministic CCDA pass's own read
      parsed.ccda_pass = true;
      if (typeof p.recorded_at === "string" && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(p.recorded_at)) {
        parsed.recorded_at = p.recorded_at.replace("T", " ");
      }
    }
    if (clinicalFacts.length) parsed.clinical_facts = clinicalFacts;
    const row = addHealthDocument({
      kind: inferHealthDocumentKind({
        kind: p.kind,
        type: parsed.type,
        summary,
        original_name: originalName,
        markers,
        clinical_facts: clinicalFacts,
      }),
      doc_date: date,
      original_name: originalName ?? null,
      file_path: null, // the binary lives on the source row only
      parsed_json: parsed,
      summary,
      enrichment_status: "done",
      source_doc_id: sourceId,
    });
    created.push(row);
  }
  return created;
}

// ---------- twins that outlive the record they folded into ----------
// A fold keeps ONE record for a draw that several uploads carried, and that record
// is owned by one upload (src/repo/health-dedupe.ts). When THAT upload's derived rows
// go (a re-read replaces them, or the upload is deleted) while another upload that
// carried the same draw is still on file, the draw must not go with them: each twin
// the record absorbed from a still-present upload (or a standalone record, such as
// one filed from chat) is filed again from the snapshot the fold kept of it
// (`merged_from[].snapshot`, exactly the row that upload's read wrote), and the
// re-filed rows settle again, so the later export still wins and nothing is lost.
interface OrphanedTwin {
  source_doc_id: number | null;
  snapshot: { kind?: string; doc_date?: string; summary?: string | null; original_name?: string | null; parsed?: any };
}

function parsedOfRow(row: any): any {
  try {
    const parsed = row?.parsed_json ? JSON.parse(row.parsed_json) : null;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function orphanedTwinsOf(rows: any[], removedSourceId: number): OrphanedTwin[] {
  const byKey = new Map<string, OrphanedTwin>();
  for (const row of rows) {
    for (const entry of Array.isArray(parsedOfRow(row).merged_from) ? parsedOfRow(row).merged_from : []) {
      const snapshot = entry?.snapshot;
      if (!snapshot || typeof snapshot !== "object" || !snapshot.parsed) continue;
      const sourceId = entry.source_doc_id == null ? null : Number(entry.source_doc_id);
      if (sourceId === removedSourceId) continue; // it goes with its own upload
      // the latest snapshot per upload and draw wins (a re-read folds in again)
      byKey.set(`${sourceId ?? `row${entry.id}`}|${snapshot.doc_date}|${snapshot.summary ?? ""}`, {
        source_doc_id: sourceId,
        snapshot,
      });
    }
  }
  return [...byKey.values()];
}

let restoredRecordSettler: ((id: number) => void) | null = null;
let uploadWithdrawer: ((id: number) => number) | null = null;
// The dedupe module registers how a deleted upload's readings are taken back from
// the records that folded them in (withdrawUploadReadings, src/repo/health-dedupe.ts).
export function registerUploadWithdrawer(fn: ((id: number) => number) | null): void {
  uploadWithdrawer = fn;
}
// The dedupe chokepoint registers itself (src/domain/health/record-dedupe.ts); the
// repo layer must not import it.
export function registerRestoredRecordSettler(fn: ((id: number) => void) | null): void {
  restoredRecordSettler = fn;
}

function restoreOrphanedTwins(orphans: OrphanedTwin[], opts: { settle: boolean }): number {
  let restored = 0;
  const settle = new Set<number>();
  for (const orphan of orphans) {
    // the upload it came from must still be on file (a standalone record has none)
    if (orphan.source_doc_id != null && !db.prepare(`SELECT 1 FROM health_documents WHERE id = ?`).get(orphan.source_doc_id)) {
      continue;
    }
    const snap = orphan.snapshot;
    // that upload already carries the draw again (its own re-read wrote it): nothing to restore
    if (
      orphan.source_doc_id != null &&
      (db.prepare(`SELECT id, summary FROM health_documents WHERE source_doc_id = ? AND doc_date IS ?`).all(orphan.source_doc_id, snap.doc_date ?? null) as any[])
        .some((row) => (row.summary ?? null) === (snap.summary ?? null))
    ) {
      continue;
    }
    try {
      const row = addHealthDocument({
        kind: snap.kind ?? "other",
        doc_date: snap.doc_date ?? null,
        original_name: snap.original_name ?? null,
        summary: snap.summary ?? null,
        parsed_json: snap.parsed,
        enrichment_status: "done",
        source_doc_id: orphan.source_doc_id,
      }) as any;
      restored++;
      settle.add(orphan.source_doc_id ?? Number(row.id));
    } catch {
      /* a twin that cannot be re-filed is no worse off than before the fold */
    }
  }
  if (opts.settle && restoredRecordSettler) for (const id of settle) restoredRecordSettler(id);
  return restored;
}

function deleteDerivedHealthDocs(sourceId: number, includeImaging = true): { changes: number; orphans: OrphanedTwin[] } {
  // Imaging studies imported from the same MyChart artifact are a separate
  // derived stream. Replacing dated lab panels must never erase them.
  const doomed = (
    includeImaging
      ? db.prepare(`SELECT id, parsed_json FROM health_documents WHERE source_doc_id = ?`).all(sourceId)
      : db.prepare(`SELECT id, parsed_json FROM health_documents WHERE source_doc_id = ? AND kind != 'imaging'`).all(sourceId)
  ) as any[];
  const orphans = orphanedTwinsOf(doomed, sourceId);
  const changes = includeImaging
    ? db.prepare(`DELETE FROM health_documents WHERE source_doc_id = ?`).run(sourceId).changes
    : db.prepare(`DELETE FROM health_documents WHERE source_doc_id = ? AND kind != 'imaging'`).run(sourceId).changes;
  if (changes) bumpMarkerHistoryVersion();
  return { changes: Number(changes), orphans };
}

function deleteDerivedHealthDocsByType(sourceId: number, type: string): { changes: number; orphans: OrphanedTwin[] } {
  const rows = db
    .prepare(`SELECT id, parsed_json FROM health_documents WHERE source_doc_id = ?`)
    .all(sourceId) as any[];
  let deleted = 0;
  const doomed: any[] = [];
  for (const row of rows) {
    if (String(parsedOfRow(row)?.type ?? "") !== type) continue;
    doomed.push(row);
  }
  const orphans = orphanedTwinsOf(doomed, sourceId);
  for (const row of doomed) {
    deleted += Number(db.prepare(`DELETE FROM health_documents WHERE id = ?`).run(row.id).changes);
  }
  if (deleted) bumpMarkerHistoryVersion();
  return { changes: deleted, orphans };
}

// Refresh one deterministic derived stream without disturbing the agent-split
// lab timeline. Used for CCDA vitals, which are facts adjacent to a MyChart
// export rather than a replacement for its dated lab panels.
export function replaceHealthPanelsByType(
  sourceId: number,
  type: string,
  panels: HealthPanelInput[],
  originalName?: string | null
) {
  const orphans = deleteDerivedHealthDocsByType(sourceId, type).orphans;
  const typed = (Array.isArray(panels) ? panels : []).map((p) => ({ ...p, type }));
  // the deterministic CCDA pass's own rows: the only rows that may carry its types
  const created = insertHealthPanels(sourceId, typed, originalName, { deterministic: true });
  // twins of another export re-filed; the re-read's own settle folds them again
  restoreOrphanedTwins(orphans, { settle: false });
  return created;
}

// Coexistence rule for one import that was read BOTH deterministically and by an
// agent: for a given collection date, the deterministic reading of an analyte is
// the source of truth, and the agent's transcription of that SAME analyte is
// dropped — so one lipid panel never shows twice. Everything the deterministic
// pass could not reach (a marker only the PDF prints, a battery it skipped) is
// kept exactly as the agent read it. Matching is on the canonical marker key, so
// "HDL Cholesterol" and "HDL-C" count as the same analyte. Rows of `keepType`
// are the deterministic stream itself and are never touched.
export function dropDuplicateMarkersByDate(
  sourceId: number,
  keepType: string,
  markerKeysByDate: Map<string, Set<string>>
): number {
  if (!markerKeysByDate.size) return 0;
  const rows = db
    .prepare(`SELECT id, doc_date, parsed_json FROM health_documents WHERE id = ? OR source_doc_id = ?`)
    .all(sourceId, sourceId) as any[];
  let removed = 0;
  for (const row of rows) {
    const date = String(row.doc_date ?? "");
    const keys = markerKeysByDate.get(date);
    if (!keys || !keys.size) continue;
    let parsed: any = null;
    try {
      parsed = row.parsed_json ? JSON.parse(row.parsed_json) : null;
    } catch {
      parsed = null;
    }
    if (!parsed || typeof parsed !== "object") continue;
    if (String(parsed.type ?? "") === keepType) continue;
    const markers = Array.isArray(parsed.markers) ? parsed.markers : [];
    if (!markers.length) continue;
    const kept = markers.filter((m: any) => {
      const name = String(m?.name ?? "");
      if (!name) return true;
      const key = canonicalMarker(name).key || normalizeMarkerName(name);
      return !keys.has(key);
    });
    if (kept.length === markers.length) continue;
    removed += markers.length - kept.length;
    db.prepare(`UPDATE health_documents SET parsed_json = ? WHERE id = ?`).run(
      JSON.stringify({ ...parsed, markers: kept }),
      row.id
    );
  }
  if (removed) bumpMarkerHistoryVersion();
  return removed;
}

// Raw row incl. file_path — for internal use (enrichment, file streaming, delete).
export function getHealthDocumentRaw(id: number) {
  return db.prepare(`SELECT * FROM health_documents WHERE id = ?`).get(id) ?? null;
}

// Hydrated row WITHOUT file_path — for API responses.
export function getHealthDocument(id: number) {
  const row = getHealthDocumentRaw(id) as any;
  return row ? publicHealthDoc(row) : null;
}

export function listHealthDocuments(limit = 50) {
  // Newest results first — order by the effective result date (doc_date, falling
  // back to upload time) so a split multi-year import reads as a clean timeline.
  // A 'pending_confirm' draft (a bulk lab pasted in chat, awaiting one-tap confirm)
  // is NOT a record yet — hide it from Records until the user confirms it.
  return (
    db
      .prepare(
        `SELECT * FROM health_documents WHERE COALESCE(enrichment_status,'') != 'pending_confirm' ORDER BY COALESCE(doc_date, substr(created_at,1,10)) DESC, id DESC`
      )
      .all() as any[]
  )
    .filter(isCurrentHealthDocRow)
    .slice(0, limit)
    .map(publicHealthDoc);
}

/**
 * Is this stored row a current record? Every row is, except an imaging study a later
 * correction or merge superseded (its `record_status` is no longer "current"). Reads the
 * raw `parsed_json` column, so a light SELECT needs it only for `kind = 'imaging'` rows.
 */
export function isCurrentHealthDocRow(row: { kind?: unknown; parsed_json?: unknown }): boolean {
  if (row.kind !== "imaging") return true;
  try {
    const study = row.parsed_json ? JSON.parse(String(row.parsed_json))?.imaging_study : null;
    return !study?.provenance?.record_status || study.provenance.record_status === "current";
  } catch {
    return true;
  }
}

// The single source of truth for "newest health document date" — the effective
// result date (doc_date, falling back to the upload day), as a YYYY-MM-DD string or
// null when there are no docs. Used to STAMP the health synthesis (source_doc_at) and
// to READ whether it's gone stale, so both sides derive the date the same way.
export function newestHealthDocDate(): string | null {
  try {
    const row = db
      .prepare(
        `SELECT doc_date, created_at
         FROM health_documents
        WHERE COALESCE(enrichment_status,'') != 'pending_confirm'
        ORDER BY COALESCE(doc_date, substr(created_at, 1, 10)) DESC, id DESC
        LIMIT 1`
      )
      .get() as any;
    // An undated record falls back to its upload stamp, which is UTC.
    const d = stampLocalDay(row?.doc_date || row?.created_at);
    return d || null;
  } catch {
    return null; // table absent / no docs
  }
}

export function updateHealthDocFields(
  id: number,
  fields: { parsed_json?: any; summary?: string | null; kind?: string | null; doc_date?: string | null }
) {
  const before = getHealthDocument(id) as any;
  const sets: string[] = [];
  const vals: any[] = [];
  if (fields.parsed_json !== undefined) {
    sets.push("parsed_json = ?");
    vals.push(fields.parsed_json != null ? JSON.stringify(fields.parsed_json) : null);
  }
  if (fields.summary !== undefined) {
    sets.push("summary = ?");
    vals.push(fields.summary ?? null);
  }
  if (fields.kind !== undefined) {
    const kind = normalizeHealthDocumentKind(fields.kind);
    sets.push("kind = ?");
    vals.push(kind);
  }
  if (fields.doc_date !== undefined) {
    sets.push("doc_date = ?");
    vals.push(fields.doc_date ?? null);
  }
  if (!sets.length) return getHealthDocument(id);
  vals.push(id);
  db.prepare(`UPDATE health_documents SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
  // parsed_json/kind/doc_date all shift the marker series (re-analysis, confirm-lab
  // commit, panel re-date); bump regardless of which field changed — cheap + exact.
  bumpMarkerHistoryVersion();
  const row = getHealthDocument(id) as any;
  if (before?.kind === "metabolic_test" || row?.kind === "metabolic_test") syncMeasuredRmrFromHealthDocs();
  if (fields.parsed_json !== undefined || fields.kind !== undefined || fields.doc_date !== undefined) {
    const previous = healthDocumentSignalState(before);
    const next = healthDocumentSignalState(row);
    emitHealthDocumentSignals(row, {
      markers: previous.markers || next.markers,
      medications: previous.medications || next.medications,
    });
  }
  return row;
}

function recordFirstHealthArrival(id: number) {
  db.prepare("INSERT OR IGNORE INTO health_document_arrivals(document_id) SELECT id FROM health_documents WHERE id=?").run(id);
}

export function setHealthDocEnrichStatus(id: number, status: string) {
  if (!enrichActive(status)) enrichSince.delete(id);
  else if (!enrichSince.has(id)) enrichSince.set(id, new Date().toISOString());
  db.prepare(`UPDATE health_documents SET enrichment_status = ? WHERE id = ?`).run(status, id);
  if (status === "done") recordFirstHealthArrival(id);
  const row = getHealthDocument(id); // public shape — never leaks file_path
  emitEnrichTransition("health", id, row); // wake any SSE watcher on this row
  return row;
}

// ---------- pasted-lab confirm (chat propose→apply gate) ----------
// A substantial lab pasted in chat is persisted as a 'pending_confirm' health document
// (raw text on disk, no markers committed yet — see src/chatTurns.ts persistPendingLabDraft)
// so a big write follows propose→apply instead of the immediate safe path.

// Whether confirming can reach a faithful transcriber right now. Pure so the routing
// decision is unit-testable without the DB/agent state.
export function labConfirmCanTranscribe(enrichOn: boolean, hasAgent: boolean): boolean {
  return enrichOn && hasAgent;
}

export interface ConfirmLabResult {
  ok: boolean;
  reason?: string;
  doc?: any;
  enqueue?: boolean; // caller should enqueue the health enrich job (reliable path)
  committed?: boolean; // markers were committed inline (graceful degrade)
}

// Confirm a pending_confirm lab paste. When a faithful transcriber is reachable
// (enrichment on + a usable health agent), flip it to 'pending' and let the caller
// enqueue the completeness-first, Claude-first health ingest — the SAME path the Health
// tab's paste box uses (enrich.ts → pickHealthAgentOrder + buildHealthIngestPrompt).
// Otherwise gracefully DEGRADE: commit the chat agent's inline markers (stashed under
// parsed.pending_markers) directly so results aren't lost. Idempotent: a non-
// pending_confirm doc is returned unchanged. `opts` injects the enrich/agent state for tests.
export function confirmPendingLab(id: number, opts?: { enrichOn?: boolean; hasAgent?: boolean }): ConfirmLabResult {
  const row = getHealthDocumentRaw(id) as any;
  if (!row) return { ok: false, reason: "not found" };
  if (row.enrichment_status !== "pending_confirm") {
    // Already confirmed / not a draft — idempotent success, nothing to do.
    return { ok: true, doc: getHealthDocument(id), enqueue: false, committed: false };
  }
  const enrichOn =
    opts?.enrichOn ??
    (() => {
      try {
        return !!getSettings().enrich_enabled;
      } catch {
        return false;
      }
    })();
  const hasAgent =
    opts?.hasAgent ??
    (() => {
      try {
        return pickHealthAgentOrder().length > 0;
      } catch {
        return false;
      }
    })();
  if (labConfirmCanTranscribe(enrichOn, hasAgent)) {
    setHealthDocEnrichStatus(id, "pending");
    return { ok: true, doc: getHealthDocument(id), enqueue: true, committed: false };
  }
  // Graceful degrade: no transcriber reachable → commit the chat agent's inline markers
  // (better than dropping them). Coerce/clamp + plausibility-filter like insertHealthPanels.
  let parsed: any = null;
  try {
    parsed = row.parsed_json ? JSON.parse(row.parsed_json) : null;
  } catch {
    parsed = null;
  }
  const rawMarkers = Array.isArray(parsed?.pending_markers) ? parsed.pending_markers : [];
  const markers = rawMarkers
    .filter((m: any) => m && typeof m === "object")
    .slice(0, MAX_MARKERS_PER_PANEL)
    .map((m: any) => ({
      name: String(m.name ?? "").slice(0, 120),
      value: typeof m.value === "number" ? m.value : m.value == null ? null : String(m.value).slice(0, 80),
      unit: m.unit == null ? null : String(m.unit).slice(0, 40),
      flag: ["low", "normal", "high"].includes(m.flag) ? m.flag : null,
    }))
    .filter((m: any) => m.name && plausibleMarkerValue(m.name, m.value, m.unit).plausible);
  updateHealthDocFields(id, {
    parsed_json: { markers },
    summary: (typeof parsed?.pending_summary === "string" ? parsed.pending_summary : null) ?? row.summary ?? null,
  });
  setHealthDocEnrichStatus(id, "done");
  return { ok: true, doc: getHealthDocument(id), enqueue: false, committed: true };
}

// `withdraw: false` is the dedupe fold deleting a duplicate upload it absorbed: what that
// upload brought into other records stays (the fold re-points it to the survivor), so only
// a person's or an API's delete of an upload takes its readings back out.
export function deleteHealthDocument(id: number, opts: { withdraw?: boolean } = {}) {
  const existingRaw = getHealthDocumentRaw(id) as any;
  const existing = getHealthDocument(id) as any;
  const derived = db.prepare(`SELECT * FROM health_documents WHERE source_doc_id = ?`).all(id) as any[];
  const derivedImagingFiles = db
    .prepare(
      `SELECT f.file_path
       FROM imaging_study_files f
       JOIN health_documents d ON d.id = f.health_document_id
      WHERE d.source_doc_id = ? AND d.kind = 'imaging'`
    )
    .all(id) as any[];
  const derivedDicomPreviews = db
    .prepare(
      `SELECT i.preview_path AS file_path
       FROM dicom_instances i
       JOIN dicom_series s ON s.id=i.series_id
       JOIN health_documents d ON d.id=s.health_document_id
      WHERE d.source_doc_id=? AND d.kind='imaging' AND i.preview_path IS NOT NULL`
    )
    .all(id) as any[];
  const affectedMeasuredRmr = [existing, ...derived].some((row) => row?.kind === "metabolic_test");
  const relatedState = [existing, ...derived].reduce(
    (state, row) => {
      const next = healthDocumentSignalState(row);
      return { markers: state.markers || next.markers, medications: state.medications || next.medications };
    },
    { markers: false, medications: false }
  );
  // Delete every owned file before its ownership row. If the filesystem refuses,
  // leave the DB state discoverable and return an explicit failure instead of
  // silently orphaning PHI after a successful-looking record deletion.
  let derivedFilesDeleted = 0;
  const ownedPaths: Array<{ path: unknown; derived: boolean; recursive?: boolean }> = [
    ...derivedImagingFiles.map((file) => ({ path: file.file_path, derived: true })),
    ...derivedDicomPreviews.map((file) => ({ path: file.file_path, derived: true })),
  ];
  if (existingRaw?.file_path) {
    ownedPaths.push({ path: existingRaw.file_path, derived: false });
    ownedPaths.push({ path: `${existingRaw.file_path}-x`, derived: false, recursive: true });
  }
  for (const owned of ownedPaths) {
    const fp = safeUploadPath(owned.path);
    if (!fp) {
      return {
        deleted: 0,
        derived: 0,
        derived_files: derivedFilesDeleted,
        error: "unsafe owned health-document file path",
      };
    }
    try {
      fs.rmSync(fp, { recursive: owned.recursive === true, force: true });
      if (owned.derived) derivedFilesDeleted++;
    } catch (error: any) {
      return {
        deleted: 0,
        derived: 0,
        derived_files: derivedFilesDeleted,
        error: `failed to remove owned health-document file: ${error?.message ?? error}`,
      };
    }
  }
  let derivedDeleted = 0;
  let deleted = 0;
  let orphans: OrphanedTwin[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    // Deleting a source upload takes its derived dated panels with it (they have
    // no binary of their own and are meaningless without the source) — except the
    // twins another upload still on file carried, which are filed again below.
    const derivedOut = deleteDerivedHealthDocs(id);
    derivedDeleted = derivedOut.changes;
    orphans = derivedOut.orphans;
    deleted = Number(db.prepare(`DELETE FROM health_documents WHERE id = ?`).run(id).changes);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  if (deleted) {
    bumpMarkerHistoryVersion();
    if (affectedMeasuredRmr) syncMeasuredRmrFromHealthDocs();
    emitHealthDocumentSignals(existing ?? { id, doc_date: localDateISO() }, relatedState);
  }
  // what this upload brought into records owned by OTHER uploads goes back out
  if (deleted && uploadWithdrawer && opts.withdraw !== false) {
    try {
      uploadWithdrawer(id);
    } catch {
      /* the delete stands; a reading left behind is no worse than before */
    }
  }
  const restored = deleted && orphans.length ? restoreOrphanedTwins(orphans, { settle: true }) : 0;
  return { deleted, derived: derivedDeleted, derived_files: derivedFilesDeleted, ...(restored ? { restored } : {}) };
}

// ---------- marker forecasting (least-squares slope → plain-language projection) ----------
// A marker series read as a TREND, not a two-point delta: an ordinary
// least-squares line over the (date→value) points gives a per-day slope that's
// robust to one noisy reading. From the slope plus the optimal band we derive a
// PLAIN-LANGUAGE projection ("trending toward optimal, roughly 6 weeks out" /
// "drifting away from optimal" / "stable") — words and a direction only, NEVER a
// number-as-score (the constitution bans 0-100 grades). `eta_weeks` is kept
// internal for ordering (prioritizeMarkers); only the text is ever surfaced.
export interface MarkerForecast {
  // direction RELATIVE TO OPTIMAL: improving = heading toward the band,
  // worsening = drifting away the bad way, stable = no meaningful drift,
  // null = not enough data / no zone to judge against.
  direction: "improving" | "worsening" | "stable" | null;
  eta_text: string | null; // human ETA to reach (or leave) optimal, or null
  eta_weeks: number | null; // INTERNAL ordering signal — never surfaced as a grade
  crossing: "entering" | "leaving" | null; // projected to cross the optimal edge
}

// Some markers are genetically fixed / set-for-life — Lp(a), ApoE genotype, MTHFR —
// so a "trend" or an ETA drawn across a couple of noisy readings is meaningless and
// actively misleading (a real n=2 Lp(a) once read "falling, ~3 weeks to optimal" off
// two dots). These never carry a confident direction or projection; the honest read
// is 'stable'. Matched on the display name, substring, case-insensitive.
export function isNonTrendingMarker(name?: string | null): boolean {
  if (!name) return false;
  return /lp\s?\(a\)|lipoprotein\s?\(a\)|apo\s?e\b|apolipoprotein e|mthfr|\bgenotype\b|\bgenetic\b|\bhla\b/i.test(
    String(name)
  );
}

// Ordinary least-squares slope (value per DAY) over ascending (date,value)
// points. Returns null with <2 points or a degenerate (single-day) span.
export function lsqSlopePerDay(points: { date: string; value: number }[]): number | null {
  if (!points || points.length < 2) return null;
  const xs = points.map((p) => Date.parse(p.date + "T00:00:00Z") / 864e5);
  const ys = points.map((p) => p.value);
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0,
    den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) ** 2;
  }
  if (den <= 0) return null;
  return num / den; // value units per day
}

// Plain-language ETA for a count of weeks — words only.
function weeksText(weeks: number): string {
  if (weeks <= 1.5) return "roughly a week out";
  if (weeks <= 8) return `roughly ${Math.round(weeks)} weeks out`;
  if (weeks <= 16) return `a few months out`;
  if (weeks <= 78) return `roughly ${Math.round(weeks / 4.345)} months out`;
  return "well over a year out at this pace";
}

// From a marker's series + its optimal zone, derive a forecast relative to the
// OPTIMAL band (not the lab range). Slope sign vs the "worse" direction decides
// improving / worsening; an ETA is projected only when the line will actually
// cross the relevant edge. No zone (or a flat/short series) → a stable/unknown,
// never a fabricated trend. Everything is plain language + direction. Exported so
// the wearable-fitness marker builder (propagation.ts) reuses the SAME forecast.
export function forecastMarker(
  points: { date: string; value: number }[],
  slopePerDay: number | null,
  zone: OptimalZone | null
): MarkerForecast {
  if (slopePerDay == null || !points.length) {
    return { direction: null, eta_text: null, eta_weeks: null, crossing: null };
  }
  const latest = points[points.length - 1].value;
  const weekly = slopePerDay * 7;
  // Span and spread gate "stable": a slope that won't move the value materially
  // across the series' own window reads as stable, not a trend to act on.
  const xs = points.map((p) => Date.parse(p.date + "T00:00:00Z") / 864e5);
  const spanDays = Math.max(1, xs[xs.length - 1] - xs[0]);
  const projectedMove = Math.abs(slopePerDay) * spanDays;
  const vals = points.map((p) => p.value);
  const spread = Math.max(...vals) - Math.min(...vals);
  // Need a zone to speak "toward / away from optimal".
  if (!zone) {
    if (projectedMove < Math.max(spread * 0.05, 1e-9)) {
      return { direction: "stable", eta_text: null, eta_weeks: null, crossing: null };
    }
    return { direction: null, eta_text: null, eta_weeks: null, crossing: null };
  }
  const [lo, hi] = zone.optimal;
  const width = Math.max(hi - lo, 1);
  // "Stable" when the slope barely moves the value vs the optimal band's width.
  if (projectedMove < width * 0.1 && projectedMove < Math.max(spread * 0.05, 1e-9)) {
    return { direction: "stable", eta_text: null, eta_weeks: null, crossing: null };
  }
  // Under a meaningful low edge (blood pressure under its band) the reading is neither
  // inside optimal nor drifting the worse way, so there is no honest projection to make —
  // never "holding within optimal" for a 55 diastolic, never "trending toward optimal"
  // for one still falling. The forecast is withheld.
  if (belowOptimalFloor(latest, zone)) {
    return { direction: null, eta_text: null, eta_weeks: null, crossing: null };
  }
  const inside = withinOptimal(latest, zone);
  // Which way is the value moving, and is that toward or away from optimal?
  // dir 'high' = high is worse, 'low' = low is worse, 'band' = either side worse.
  let improving: boolean;
  let edge: number | null = null; // the optimal edge it would cross
  if (zone.dir === "high") {
    improving = weekly < 0; // falling = toward optimal
    edge = hi; // crossing the upper edge either way
  } else if (zone.dir === "low") {
    improving = weekly > 0; // rising = toward optimal
    edge = lo;
  } else {
    // band: judge against the nearer edge it's heading at.
    if (latest > hi) {
      improving = weekly < 0;
      edge = hi;
    } else if (latest < lo) {
      improving = weekly > 0;
      edge = lo;
    } else {
      improving = weekly < 0 ? latest <= (lo + hi) / 2 : latest >= (lo + hi) / 2;
      edge = weekly > 0 ? hi : lo;
    }
  }
  // ETA to cross the relevant edge, when the slope actually heads there.
  let eta_weeks: number | null = null;
  let crossing: MarkerForecast["crossing"] = null;
  let eta_text: string | null = null;
  if (edge != null && Math.abs(weekly) > 1e-9) {
    const weeksToEdge = (edge - latest) / weekly;
    if (weeksToEdge > 0 && weeksToEdge < 260) {
      eta_weeks = Math.round(weeksToEdge * 10) / 10;
      crossing = inside ? "leaving" : "entering";
    }
  }
  const direction: MarkerForecast["direction"] = improving ? "improving" : "worsening";
  if (eta_weeks != null) {
    const when = weeksText(eta_weeks);
    eta_text = inside
      ? `drifting toward the edge of optimal, ${when}`
      : improving
        ? `trending toward optimal, ${when}`
        : `drifting further from optimal, ${when}`;
  } else {
    eta_text = inside ? "holding within optimal" : improving ? "trending toward optimal" : "drifting away from optimal";
  }
  return { direction, eta_text, eta_weeks, crossing };
}

// Whether a marker series can actually SUPPORT the forecast just computed off it.
// `forecastMarker` will happily draw a confident line through any two dots; this
// is the honesty layer that decides when that line may be published.
//
// Shared by BOTH marker paths on purpose. The lab path (computeMarkerHistory) has
// carried these guards since an n=2 Lp(a) read "falling, ~3 weeks to optimal" off
// two readings; its wearable twin (wearableFitnessMarkers in propagation.ts) had
// none, so two synced Garmin days could emit an equally confident VO2max forecast
// — which then fed prioritizeMarkers' trajectory boost and moved the marker up the
// athlete's list. One helper, so the two can't drift apart again.
export interface ForecastSupport {
  nonTrending: boolean; // genetically fixed — never carries a direction
  stale: boolean; // newest reading too old to speak for today
  suppressProjection: boolean; // no ETA / projection text may be published
}

export function forecastSupport(input: {
  name?: string | null;
  n: number; // readings in the series
  weeklySlope: number | null; // slope per week, or null when undefined
  latestValue: number | null;
  latestDate?: string | null;
  // Only the SENSOR paths pass this. Labs are dated events that stay true — a
  // cholesterol panel from March is still that March panel — so the lab path
  // leaves it null and never ages out.
  staleAfterDays?: number | null;
  asOf?: string;
}): ForecastSupport {
  const nonTrending = isNonTrendingMarker(input.name);
  // n<3 readings can't sustain a projection — keep the raw direction, drop the ETA.
  const thin = input.n < 3;
  // An implausibly steep slope (>50%/week of the value) won't hold — drop the ETA.
  const latest = input.latestValue;
  const weekly = input.weeklySlope;
  const implausibleSlope =
    weekly != null && latest != null && Number.isFinite(latest) && latest !== 0
      ? Math.abs(weekly) > Math.abs(latest) * 0.5
      : false;
  let stale = false;
  if (input.staleAfterDays != null) {
    const age = sensorAgeDays(input.latestDate, input.asOf ?? localDateISO());
    stale = age == null || age < 0 || age > input.staleAfterDays;
  }
  return { nonTrending, stale, suppressProjection: nonTrending || thin || implausibleSlope || stale };
}

// Apply that verdict to a computed forecast. Stale is checked FIRST and returns
// the fully-null forecast: a series the watch stopped feeding has no direction to
// report at all, not even the "stable" a genetically-fixed marker honestly earns.
export function supportedForecast(forecast: MarkerForecast, support: ForecastSupport): MarkerForecast {
  if (support.stale) return { direction: null, eta_text: null, eta_weeks: null, crossing: null };
  if (support.nonTrending) return { direction: "stable", eta_text: null, eta_weeks: null, crossing: null };
  if (support.suppressProjection) return { direction: null, eta_text: null, eta_weeks: null, crossing: null };
  return forecast;
}

// ---------- a lab series' trend: the long-run line, held to the latest draw ----------
// The least-squares line over years of draws is robust to one noisy reading — and that
// same robustness made it lie about a REAL turn: LDL 135 → 155 → 175 → 175 → 186 → 129
// read "rising, drifting away from optimal" the week it dropped 57 points. So the
// athlete-facing direction is held to the latest draw: when the last step moved
// MEANINGFULLY and the long-run line does not say the same thing (it runs the other way,
// or reads flat), the direction is the recent move, the long-run line rides along as
// context (`long_run`), and the projection is withheld — a line the newest draw just
// contradicted has nothing honest to project. "Meaningfully" is relative to the marker
// itself, never a per-marker constant: the larger of its own typical draw-to-draw step
// (median of the earlier steps), a tenth of its optimal band (the same share
// forecastMarker calls "stable"), and RECENT_MOVE_RELATIVE of the previous value (a
// floor for an analyte with no band whose earlier draws sat still).
export type TrendDir = "rising" | "falling" | "stable" | null;
export interface LabTrend {
  dir: TrendDir;
  change: number | null; // first → last raw delta (back-compat)
  span_days: number | null;
  n: number;
  slope_per_week: number | null; // least-squares slope, value/week (rounded)
  projection: string | null; // PLAIN-LANGUAGE forecast vs optimal — words, no score
  // Present only when the direction is the latest draw's move rather than the long-run line.
  basis?: "recent";
  recent?: { change: number; since: string; days: number };
  long_run?: { dir: TrendDir; slope_per_week: number | null };
}

const RECENT_MOVE_BAND_SHARE = 0.1;
const RECENT_MOVE_RELATIVE = 0.05;

function medianOf(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// The latest draw's move when it is meaningful against the series' own variability, else null.
export function meaningfulRecentMove(
  points: { date: string; value: number }[],
  zone: OptimalZone | null
): { change: number; dir: "rising" | "falling"; since: string; days: number } | null {
  const n = points.length;
  if (n < 3) return null;
  const prev = points[n - 2];
  const last = points[n - 1];
  const delta = last.value - prev.value;
  if (!Number.isFinite(delta) || delta === 0) return null;
  const steps: number[] = [];
  for (let i = 1; i < n - 1; i++) steps.push(Math.abs(points[i].value - points[i - 1].value));
  const bandBar = zone ? Math.max(zone.optimal[1] - zone.optimal[0], 0) * RECENT_MOVE_BAND_SHARE : 0;
  const bar = Math.max(medianOf(steps), bandBar, Math.abs(prev.value) * RECENT_MOVE_RELATIVE);
  if (Math.abs(delta) < bar) return null;
  const days = Math.round((Date.parse(last.date) - Date.parse(prev.date)) / 86_400_000) || 0;
  return { change: Math.round(delta * 100) / 100, dir: delta > 0 ? "rising" : "falling", since: prev.date, days };
}

// Toward or away from optimal, for one step from `prev` to `last` (null with no band to judge).
function stepDirection(prev: number, last: number, zone: OptimalZone | null): MarkerForecast["direction"] {
  if (!zone || belowOptimalFloor(last, zone)) return null;
  if (zone.dir === "high") return last < prev ? "improving" : "worsening";
  if (zone.dir === "low") return last > prev ? "improving" : "worsening";
  const dPrev = optimalDistance(prev, zone);
  const dLast = optimalDistance(last, zone);
  if (dLast < dPrev) return "improving";
  if (dLast > dPrev) return "worsening";
  return null;
}

export function labSeriesTrend(
  points: { date: string; value: number }[],
  zone: OptimalZone | null,
  displayName: string
): { trend: LabTrend; forecast: MarkerForecast } {
  const n = points.length;
  const none: MarkerForecast = { direction: null, eta_text: null, eta_weeks: null, crossing: null };
  if (n < 2) {
    return { trend: { dir: null, change: null, span_days: null, n, slope_per_week: null, projection: null }, forecast: none };
  }
  const first = points[0];
  const lastP = points[n - 1];
  // round to 2 decimals so float noise (5.6-5.8 = -0.1999…) never leaks into the JSON/agent prompt
  const change = Math.round((lastP.value - first.value) * 100) / 100;
  const vals = points.map((p) => p.value);
  const range = Math.max(...vals) - Math.min(...vals);
  const span_days = Math.round((Date.parse(lastP.date) - Date.parse(first.date)) / 86_400_000) || 0;
  // Least-squares slope over the whole series (robust to a single noisy reading) —
  // supersedes the two-point delta for direction. dir 'stable' when the line barely
  // moves the value across the series' own window vs its spread.
  const slope = lsqSlopePerDay(points);
  const weekly = slope != null ? slope * 7 : null;
  const projectedMove = slope != null ? Math.abs(slope) * Math.max(1, span_days) : 0;
  const lineDir: TrendDir =
    weekly == null
      ? range > 0 && Math.abs(change) < range * 0.05
        ? "stable"
        : change > 0
          ? "rising"
          : change < 0
            ? "falling"
            : "stable"
      : projectedMove < Math.max(range * 0.05, 1e-9)
        ? "stable"
        : weekly > 0
          ? "rising"
          : weekly < 0
            ? "falling"
            : "stable";
  // Forecast vs the OPTIMAL band, then the shared honesty layer (genetically-fixed marker /
  // too few readings / implausible slope). A lab reading is a dated event that stays true,
  // so no staleness bound here.
  const support = forecastSupport({ name: displayName, n, weeklySlope: weekly, latestValue: lastP.value });
  const slopePerWeek = weekly == null ? null : Math.round(weekly * 1000) / 1000;
  const recent = support.nonTrending ? null : meaningfulRecentMove(points, zone);
  if (recent && recent.dir !== lineDir) {
    return {
      trend: {
        dir: recent.dir,
        change,
        span_days,
        n,
        slope_per_week: slopePerWeek,
        projection: null,
        basis: "recent",
        recent: { change: recent.change, since: recent.since, days: recent.days },
        long_run: { dir: lineDir, slope_per_week: slopePerWeek },
      },
      forecast: { ...none, direction: stepDirection(points[n - 2].value, lastP.value, zone) },
    };
  }
  const forecast = supportedForecast(forecastMarker(points, slope, zone), support);
  return {
    trend: {
      dir: support.nonTrending ? "stable" : lineDir,
      change,
      span_days,
      n,
      slope_per_week: slopePerWeek,
      projection: support.suppressProjection ? null : forecast.eta_text,
    },
    forecast,
  };
}

// ---------- getMarkerHistory memoization ----------
// getMarkerHistory walks EVERY health_documents row (JSON.parse + canonicalize +
// unit-normalize every marker), reads all blood_pressure_readings, then computes a
// least-squares trend + forecast per marker — heavy, and a single Stand tab load
// calls it 3-4× (markers/priority → prioritizeMarkers, health/synthesis → healthFocus
// → prioritizeMarkers again, coaching-focus → getCoachContext, health/standing). Its
// output is a pure function of (health_documents, blood_pressure_readings, marker_aliases
// — the learned canonicalization — and the profile's sex/age, which personalizes the
// optimal bands), so memoize on a signature of those. Two invalidation paths: (1) an
// in-process WRITE VERSION (marker-cache.ts, shared with marker-canon.ts's alias writes)
// bumped by every repo write that can change marker data — the fast, exact path; (2) a
// cheap SQL signature BACKSTOP (row counts + max(id) of all three tables + profile
// sex/age) for any write that bypasses the counter. Both fold into one key string.
//
// test/_isolate.mjs wipes ALL tables directly (bypassing these repo functions) before
// every test, and rowids can COLLIDE across a wipe — so the SQL signature alone can
// serve a stale cache from a prior test. The wipe therefore calls resetMarkerHistoryCache().
let markerHistoryCache: { key: string; value: { markers: any[]; groups: any[] } } | null = null;

// Bumped by every marker-data write path (add/update/delete health docs, BP insert/
// delete). Also drops the cached value eagerly so memory doesn't hold a stale copy.
function bumpMarkerHistoryVersion(): void {
  bumpMarkerDataVersion();
  markerHistoryCache = null;
}

// Explicit reset for the test isolate (which wipes tables out-of-band). Exported and
// called from test/_isolate.mjs so a pristine-floor test never reads a prior test's
// cached markers despite colliding rowids.
export function resetMarkerHistoryCache(): void {
  resetMarkerDataVersion();
  markerHistoryCache = null;
}

// Cheap read-time signature: the shared write version plus row counts + max(id) of all
// three source tables and the profile's sex/age (the only profile fields that shift the
// personalized optimal bands, hence the trend/forecast). A query failure returns a
// never-matching key so we rebuild rather than risk serving stale data.
function markerHistorySignature(): string {
  try {
    const r = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM health_documents) AS dc,
           (SELECT COALESCE(MAX(id), 0) FROM health_documents) AS dm,
           (SELECT COUNT(*) FROM blood_pressure_readings) AS bc,
           (SELECT COALESCE(MAX(id), 0) FROM blood_pressure_readings) AS bm,
           (SELECT COUNT(*) FROM marker_aliases) AS ac,
           (SELECT COALESCE(MAX(rowid), 0) FROM marker_aliases) AS am,
           (SELECT COUNT(*) FROM bodyweight_log) AS wc,
           (SELECT COALESCE(MAX(id), 0) FROM bodyweight_log) AS wm,
           (SELECT COALESCE(SUM(weight_lb), 0) FROM bodyweight_log) AS ws`
      )
      .get() as any;
    const p = db.prepare(`SELECT sex, age FROM profile WHERE id = 1`).get() as any;
    // The history carries the Body Weight series off bodyweight_log, so a weigh-in moves
    // the signature too — else a history read between two weigh-ins served the first.
    return `${currentMarkerDataVersion()}|${r?.dc ?? 0}|${r?.dm ?? 0}|${r?.bc ?? 0}|${r?.bm ?? 0}|${r?.ac ?? 0}|${r?.am ?? 0}|${r?.wc ?? 0}|${r?.wm ?? 0}|${r?.ws ?? 0}|${p?.sex ?? ""}|${p?.age ?? ""}`;
  } catch {
    return `nocache:${currentMarkerDataVersion()}:${Math.random()}`;
  }
}

/**
 * Does a finding rest only on home readings (blood pressure, pulse) rather than on a
 * record? Surfaces use it to say "readings" instead of "labs". A marker-less finding, or
 * one whose latest point came from a document, is not.
 */
export function isHomeReadingFinding(marker: unknown): boolean {
  const keys = directiveMarkerKeys(String(marker ?? ""));
  if (!keys.length) return false;
  const markers = getMarkerHistory().markers ?? [];
  return keys.every((key) => {
    const latest = markers.find((m: any) => canonicalMarker(m?.name).key === key)?.latest;
    return !!latest && latest.doc_id == null && latest.kind === "vitals";
  });
}

// ---------- health insights: marker history across all documents ----------
// Aggregates every marker from every health document into one per-marker series.
// Docs are walked in effective-date order (doc_date, falling back to the upload
// date), so "latest" is the most recent reading and points form a time series.
//
// MEMOIZED: this thin wrapper serves a structuredClone of the cached result when the
// signature is unchanged (a clone because callers — prioritizeMarkers, healthStanding,
// healthFocus, report.ts — build/sort derived views off it; cloning keeps the exact
// current semantics, where every call returns brand-new objects). The heavy walk lives
// in computeMarkerHistory below.
export function getMarkerHistory(): { markers: any[]; groups: any[] } {
  // Request-memoized over the process memo below: one Today open reads the marker
  // history about eighteen times, each paying the signature and a structuredClone. The
  // key carries the in-process marker version the signature folds in, and the local date.
  return requestMemo(
    `marker_history:${currentMarkerDataVersion()}:${localDateISO()}`,
    getMarkerHistoryCached,
    copyDeep
  );
}

function getMarkerHistoryCached(): { markers: any[]; groups: any[] } {
  const key = markerHistorySignature();
  if (markerHistoryCache && markerHistoryCache.key === key) {
    return structuredClone(markerHistoryCache.value);
  }
  const value = computeMarkerHistory();
  markerHistoryCache = { key, value };
  return structuredClone(value);
}

function computeMarkerHistory() {
  const docs = db
    .prepare(
      `SELECT id, kind, doc_date, created_at, parsed_json FROM health_documents
       ORDER BY COALESCE(doc_date, substr(created_at,1,10)) ASC, id ASC`
    )
    .all() as any[];
  // Personalize the sex/age-dependent optimal bands (testosterone, ferritin, eGFR, …)
  // so the trend/forecast reads "toward optimal" against the athlete's OWN band, not
  // the male/generic default. Null-safe: a fresh DB profile yields the default.
  const zoneProfile = (() => {
    try {
      const p = getProfile();
      return p ? { sex: p.sex ?? null, age: p.age ?? null } : null;
    } catch {
      return null;
    }
  })();

  interface Reading {
    date: string;
    value: number | string;
    flag: string | null;
    unit: string | null;
    source_value?: number | string | null;
    source_unit?: string | null;
    unit_converted?: boolean;
    unit_mismatch?: boolean;
    expected_unit?: string | null;
    ref_low?: number | null;
    ref_high?: number | null;
    ref_source?: string | null;
    ref_source_url?: string | null;
    name: string;
    doc_id: number | null;
    kind: string;
  }
  const readingValueKey = (value: number | string) => {
    if (typeof value === "number") return String(Math.round(value * 1_000_000) / 1_000_000);
    return String(value ?? "")
      .trim()
      .toLowerCase();
  };
  const readingDedupeKey = (r: Reading) =>
    [
      r.date,
      readingValueKey(r.value),
      String(r.unit ?? "")
        .trim()
        .toLowerCase(),
    ].join("|");
  const flagRank = (flag: string | null) => (flag === "high" || flag === "low" ? 3 : flag === "normal" ? 2 : 1);
  const mergeDuplicateReading = (first: Reading, next: Reading): Reading => ({
    ...first,
    // Prefer the later upload for display/source identity, but keep any extra
    // clinical context either copy carried. The docs are already walked ASC.
    name: next.name || first.name,
    doc_id: next.doc_id ?? first.doc_id,
    kind: next.kind || first.kind,
    flag: flagRank(next.flag) > flagRank(first.flag) ? next.flag : (first.flag ?? next.flag),
    ref_low: first.ref_low ?? next.ref_low,
    ref_high: first.ref_high ?? next.ref_high,
    ref_source: first.ref_source ?? next.ref_source,
    ref_source_url: first.ref_source_url ?? next.ref_source_url,
    source_value: first.source_value ?? next.source_value,
    source_unit: first.source_unit ?? next.source_unit,
    unit_converted: first.unit_converted || next.unit_converted,
    unit_mismatch: first.unit_mismatch || next.unit_mismatch,
    expected_unit: first.expected_unit ?? next.expected_unit,
  });
  const dedupeReadings = (readings: Reading[]) => {
    const out: Reading[] = [];
    const seen = new Map<string, number>();
    for (const r of readings) {
      const key = readingDedupeKey(r);
      const idx = seen.get(key);
      if (idx == null) {
        seen.set(key, out.length);
        out.push(r);
      } else {
        out[idx] = mergeDuplicateReading(out[idx], r);
      }
    }
    return out;
  };
  const byKey = new Map<string, Reading[]>();

  for (const d of docs) {
    // Imaging measurements/findings have their own DiagnosticReport/Observation
    // path. Even a legacy/malformed imaging row carrying parsed.markers must never
    // enter lab optimal zones, marker priority, or deterministic directives.
    if (d.kind === "imaging") continue;
    let parsed: any = null;
    try {
      parsed = d.parsed_json ? JSON.parse(d.parsed_json) : null;
    } catch {
      parsed = null;
    }
    const markers = Array.isArray(parsed?.markers) ? parsed.markers : [];
    const date = (d.doc_date && String(d.doc_date).trim()) || stampLocalDay(d.created_at);
    for (const m of markers) {
      if (!m || typeof m !== "object") continue;
      const rawName = String(m.name ?? "")
        .replace(/\s+/g, " ")
        .trim();
      if (!rawName) continue;
      const expanded = expandBloodPressureMarker(rawName, m);
      for (const em of expanded) {
        const name = String(em.name ?? rawName)
          .replace(/\s+/g, " ")
          .trim();
        if (!name) continue;
        // Drop non-clinical extractions (e.g. an eyeglass Rx pulled from an eye-exam
        // doc) so they never form a marker series — non-destructive, the doc stays.
        if (isNonClinicalMarker(name)) continue;
        // Drop non-results from imported panels. MyChart-style HIV/viral screens
        // often include supplemental components with value "TNP" / "test not
        // performed" after the parent screen is non-reactive; those are not
        // dated clinical findings and should not become marker series.
        if (isNonResultMarkerValue(em.value)) continue;
        // A reading is usable when the value is a finite number, a string with a
        // parseable lab number, or a non-empty qualitative result (e.g. "negative").
        // Recognized markers are normalized to the unit their optimal band expects
        // here, while source_value/source_unit keep the lab transcription inspectable.
        // The series KEY is the CANONICAL marker key (marker-canon.ts): different labs'
        // names for the same analyte ("Glucose (random)"/"Glucose Random"; "Vitamin D"/
        // "25-OH Vitamin D"; "eGFR"/the long form) collapse onto one series. The
        // display name is the curated internal label, while raw source labels stay
        // attached for verification in app/report provenance.
        let flag = ["low", "normal", "high"].includes(em.flag) ? em.flag : null;
        const sourceUnit =
          em.unit !== null && em.unit !== undefined && String(em.unit).trim() ? String(em.unit).trim() : null;
        const resolved = canonicalMarkerForReading(name, sourceUnit);
        const key = resolved.key || name.toLowerCase();
        if (isAnthropometricMarkerKey(key)) flag = null;
        const bandZone = matchOptimalZone(resolved.name);
        let unitZone = bandZone;
        let normalized = normalizeMarkerReading(name, em.value, sourceUnit, bandZone);
        if (!normalized) continue;
        // A draw the band does not apply to (a random glucose, a PM cortisol) is still
        // the same analyte: bring it into the canonical unit when the table converts it,
        // so its own series never splits across labs on two unit systems.
        if (!bandZone) {
          const analyte = unitAnalyteZone(resolved.name);
          const unified = analyte ? normalizeMarkerReading(name, em.value, sourceUnit, analyte) : null;
          if (unified?.unit_converted) {
            normalized = unified;
            unitZone = analyte;
          }
        }
        // The lab's printed reference range (source unit). Each bound goes through the
        // SAME conversion the value did — the table's own map, so an affine one (HbA1c's
        // IFCC offset) is honoured and a string-typed value ("8.9") converts its range
        // too. Pass-through markers keep it verbatim. A bound that cannot follow the
        // value into its unit is dropped, never left behind in the old unit.
        const convertedUnit = normalized.unit;
        const unitConverted = !!normalized.unit_converted;
        const scaleRef = (v: unknown): number | null => {
          const n = Number(v);
          if (v == null || v === "" || !Number.isFinite(n)) return null;
          if (!unitConverted) return Math.round(n * 1000) / 1000;
          const bound = normalizeMarkerReading(name, n, sourceUnit, unitZone);
          if (!bound?.unit_converted || typeof bound.value !== "number") return null;
          if (!labUnitsCompatible(bound.unit, convertedUnit)) return null;
          return Math.round(bound.value * 1000) / 1000;
        };
        const refLow = scaleRef(em.ref_low);
        const refHigh = scaleRef(em.ref_high);
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key)!.push({
          date,
          value: normalized.value,
          flag,
          unit: normalized.unit,
          source_value: normalized.source_value,
          source_unit: normalized.source_unit,
          unit_converted: normalized.unit_converted,
          unit_mismatch: normalized.unit_mismatch,
          expected_unit: normalized.expected_unit,
          ref_low: refLow,
          ref_high: refHigh,
          ref_source: refLow != null || refHigh != null ? "source_lab" : null,
          ref_source_url: null,
          name,
          doc_id: d.id,
          kind: d.kind ?? "other",
        });
      }
    }
  }

  const bpRows = db
    .prepare(`SELECT * FROM blood_pressure_readings ORDER BY measured_at ASC, id ASC LIMIT 1000`)
    .all() as any[];
  const addBpMarker = (
    name: "Systolic BP" | "Diastolic BP" | "Pulse",
    value: any,
    unit: string,
    flag: string | null,
    row: any
  ) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return;
    const key = canonicalMarker(name).key || name.toLowerCase();
    const date = String(row.measured_at || "").slice(0, 10);
    if (!byKey.has(key)) byKey.set(key, []);
    const arr = byKey.get(key)!;
    // De-dupe by date: the same vital lives in blood_pressure_readings AND — for
    // MyChart-style imports — as a health-doc marker, so without this the series
    // double-counts (doubling the least-squares forecast weight). One point per date.
    if (arr.some((r) => r.date === date)) return;
    arr.push({ date, value: numeric, flag, unit, name, doc_id: null, kind: "vitals" });
  };
  for (const row of bpRows) {
    addBpMarker("Systolic BP", row.systolic, "mmHg", bpFlag("systolic", Number(row.systolic)), row);
    addBpMarker("Diastolic BP", row.diastolic, "mmHg", bpFlag("diastolic", Number(row.diastolic)), row);
    if (row.pulse != null) addBpMarker("Pulse", row.pulse, "bpm", bpFlag("pulse", Number(row.pulse)), row);
  }

  try {
    const weightKey = canonicalMarker("Body Weight").key;
    // One point per day: the day's latest manual entry (dailyManualWeighIns), so a
    // corrected same-day typo never plots as a second Body Weight reading.
    for (const row of dailyManualWeighIns({ limit: 1000 })) {
      const numeric = Number(row?.weight_lb);
      const date = String(row?.date || "").slice(0, 10);
      if (!Number.isFinite(numeric) || !date) continue;
      if (!byKey.has(weightKey)) byKey.set(weightKey, []);
      const arr = byKey.get(weightKey)!;
      const value = Math.round(numeric * 10) / 10;
      if (arr.some((r) => readingDedupeKey(r) === [date, readingValueKey(value), "lb"].join("|"))) continue;
      arr.push({
        date,
        value,
        flag: null,
        unit: "lb",
        name: "Body Weight",
        doc_id: null,
        kind: "measurement",
      });
    }
  } catch {
    // Bodyweight logging is app context. If it is unavailable for any reason,
    // uploaded health-document markers still render normally.
  }

  const markers = [...byKey.entries()].map(([key, rawReadings]) => {
    const readings = dedupeReadings(rawReadings);
    const last = readings[readings.length - 1];
    const before = readings.length > 1 ? readings[readings.length - 2] : null;
    const displayName = canonicalMarkerForReading(last.name, last.unit).name || last.name;
    const sourceNames = [...new Set(readings.map((r) => r.name).filter(Boolean))];
    // Most recent non-null unit seen for this marker.
    let unit: string | null = null;
    for (let i = readings.length - 1; i >= 0; i--) {
      if (readings[i].unit) {
        unit = readings[i].unit;
        break;
      }
    }
    const sameUnitReadings = readings.filter((r) => seriesUnitsCompatible(r.unit, unit));
    // Readings in an INCOMPATIBLE unit family are kept out of the trend (we never
    // guess a conversion across units we can't safely convert — e.g. Lp(a) in
    // mg/dL vs nmol/L). But dropping them silently truncates the series with no
    // signal, so surface a small non-destructive count: how many older readings
    // sit on a different unit and aren't in the trend below. 0 in the normal case.
    const dropped_other_units = readings.length - sameUnitReadings.length;
    const toPublicReading = (r: Reading, includeKind = false) => {
      const out: any = { value: r.value, date: r.date };
      if (r.name && r.name !== displayName) out.source_name = r.name;
      if (includeKind) {
        out.flag = r.flag;
        out.doc_id = r.doc_id;
        out.kind = r.kind;
        if (r.ref_low != null) out.ref_low = r.ref_low;
        if (r.ref_high != null) out.ref_high = r.ref_high;
        if (r.ref_source) out.ref_source = r.ref_source;
      }
      if (r.unit_converted) {
        out.source_value = r.source_value ?? null;
        out.source_unit = r.source_unit ?? null;
        out.unit_converted = true;
      }
      if (r.unit_mismatch) {
        out.source_value = r.source_value ?? r.value;
        out.source_unit = r.source_unit ?? r.unit ?? null;
        out.unit_mismatch = true;
        out.expected_unit = r.expected_unit ?? null;
      }
      return out;
    };
    // Chart points carry NUMERIC values only (a "5.4" string still counts);
    // readings are already ascending by effective date from the SQL ordering. If
    // a marker has incompatible source units we keep only the latest unit family
    // in the series, never mixing e.g. Lp(a) nmol/L and mg/dL in one trend.
    const points = sameUnitReadings
      .map((r) => ({
        date: r.date,
        value: typeof r.value === "number" ? r.value : Number(r.value),
        flag: r.flag,
        doc_id: r.doc_id,
        ...(r.name && r.name !== displayName ? { source_name: r.name } : {}),
        ...(r.unit_converted
          ? { source_value: r.source_value ?? null, source_unit: r.source_unit ?? null, unit_converted: true }
          : {}),
        ...(r.unit_mismatch
          ? {
              source_value: r.source_value ?? r.value,
              source_unit: r.source_unit ?? r.unit ?? null,
              unit_mismatch: true,
              expected_unit: r.expected_unit ?? null,
            }
          : {}),
      }))
      .filter((p) => Number.isFinite(p.value));
    // Deterministic trend over the numeric series (labSeriesTrend, below).
    const zone = last.unit_mismatch ? null : matchOptimalZone(displayName, zoneProfile);
    const sourceReference =
      last.ref_low != null || last.ref_high != null
        ? {
            low: last.ref_low ?? null,
            high: last.ref_high ?? null,
            source: last.ref_source ?? "source_lab",
            source_url: last.ref_source_url ?? null,
          }
        : null;
    const curatedReference =
      sourceReference || last.unit_mismatch
        ? null
        : (matchClinicalReferenceRange(displayName, unit, zoneProfile) ??
          matchClinicalReferenceRange(last.name, unit, zoneProfile));
    const reference = sourceReference
      ? { low: sourceReference.low, high: sourceReference.high }
      : curatedReference
        ? { low: curatedReference.low, high: curatedReference.high }
        : null;
    const { trend, forecast } = labSeriesTrend(points, zone, displayName);
    const grp = markerGroup(displayName);
    return {
      key,
      name: displayName,
      source_name: last.name !== displayName ? last.name : null,
      source_names: sourceNames.filter((n) => n !== displayName),
      unit,
      group: grp.key,
      group_label: grp.label,
      // The lab's printed reference range for the latest reading (source-of-truth
      // when there's no evidence-anchored optimal zone). If the upload omitted
      // a range for a standard marker, a curated source-backed clinical reference
      // interval may fill it; source_lab always wins over this fallback.
      reference,
      reference_source: sourceReference ? "source_lab" : (curatedReference?.source ?? null),
      reference_source_url: sourceReference ? null : (curatedReference?.source_url ?? null),
      latest: toPublicReading(last, true),
      prev: before && seriesUnitsCompatible(before.unit, unit) ? toPublicReading(before) : null,
      trend,
      // Forecast vs the OPTIMAL band: {direction:'improving'|'worsening'|'stable',
      // eta_text (plain language), crossing}. eta_weeks is kept INTERNAL (ordering
      // only) and never surfaced as a grade. Null fields when there's nothing to say.
      forecast: { direction: forecast.direction, eta_text: forecast.eta_text, crossing: forecast.crossing },
      // How many older readings were left OUT of the trend because they sit on an
      // incompatible unit (no safe conversion). 0 when nothing was dropped — so the
      // series is never silently truncated without a signal a consumer can show.
      dropped_other_units,
      points,
    };
  });

  // THE CURRENT VALUE, once, for every consumer (doctor-loop-derived.ts):
  //  - a derivable marker (non-HDL = total − HDL) whose components were drawn on a draw
  //    NEWER than its own last printed value reads that draw — a November panel with
  //    total cholesterol and HDL is a non-HDL check, so June's printed non-HDL is not
  //    "current". Its trend is re-read over the extended series.
  //  - a series another METHOD of the same analyte measured more recently (calculated
  //    LDL-C vs direct LDL) is stamped `superseded_by`; it keeps its own history, and
  //    every read of the current value skips it.
  // The doctor loop / next-checkup pass their markers through withDerivedReadings again;
  // it is idempotent (nothing newer is left to add).
  const derived = withDerivedReadings(markers).map((m) => {
    if ((m.latest as any)?.kind !== "derived") return m;
    const zone = matchOptimalZone(m.name, zoneProfile);
    const pts = (m.points as any[]).filter((p) => Number.isFinite(Number(p?.value)));
    const read = labSeriesTrend(pts as any, zone, m.name);
    // eta_weeks stays internal, exactly as on every other marker.
    const forecast = { direction: read.forecast.direction, eta_text: read.forecast.eta_text, crossing: read.forecast.crossing };
    return { ...m, trend: read.trend, forecast };
  });
  const current = markSupersededMeasures(derived);
  markers.splice(0, markers.length, ...(current as typeof markers));

  // Flagged-latest markers (low/high) first, then alphabetical by display name.
  markers.sort((a, b) => {
    const af = a.latest.flag === "low" || a.latest.flag === "high" ? 0 : 1;
    const bf = b.latest.flag === "low" || b.latest.flag === "high" ? 0 : 1;
    if (af !== bf) return af - bf;
    return a.name.localeCompare(b.name);
  });

  const sliced = markers.slice(0, 200);
  return { markers: sliced, groups: presentGroups(sliced) };
}

// ---------- health reviews (agentic whole-picture read) ----------
function hydrateHealthReview(row: any) {
  if (!row) return null;
  let parsed: any = null;
  try {
    parsed = row.parsed_json ? JSON.parse(row.parsed_json) : null;
  } catch {
    parsed = null;
  }
  return { ...row, parsed };
}

// Agent-provided reviews are coerced/clamped before write, same discipline as
// coerceMeal/coerceRecipe. Returns the hydrated row, or null when the parsed
// shape is unusable (headline, focus AND watchlist all empty — e.g. a stray
// coach-proposal response).
export function addHealthReview(parsed: any, agent: string | null, raw?: string) {
  if (!parsed || typeof parsed !== "object") return null;
  const STATUSES = new Set(["low", "high", "watch"]);
  const headline = capStr(parsed.headline, 240);
  const wins = (Array.isArray(parsed.wins) ? parsed.wins : [])
    .map((w: any) => capStr(w, 200))
    .filter(Boolean)
    .slice(0, 5);
  const watchlist = (Array.isArray(parsed.watchlist) ? parsed.watchlist : [])
    .filter((w: any) => w && typeof w === "object")
    .map((w: any) => ({
      marker: capStr(w.marker, 60),
      status: STATUSES.has(String(w.status)) ? String(w.status) : "watch",
      why: capStr(w.why, 240),
      action: capStr(w.action, 240),
    }))
    .filter((w: any) => w.marker)
    .slice(0, 8);
  // The de-escalation passage: which out-of-optimal/borderline markers are explicitly
  // NOT worrisome, and why. A single named field (not free-floating prose) so it can
  // be validated, capped and rendered like every other review section. Absent/empty
  // input collapses to null rather than an empty-but-present object.
  const notWorriedRaw = parsed.not_worried && typeof parsed.not_worried === "object" ? parsed.not_worried : null;
  const notWorriedMarkers = (Array.isArray(notWorriedRaw?.markers) ? notWorriedRaw.markers : [])
    .map((m: any) => capStr(m, 60))
    .filter(Boolean)
    .slice(0, 8);
  const notWorriedNote = capStr(notWorriedRaw?.note, 400);
  const not_worried = notWorriedMarkers.length || notWorriedNote ? { markers: notWorriedMarkers, note: notWorriedNote } : null;
  const focus = (Array.isArray(parsed.focus) ? parsed.focus : [])
    .filter((f: any) => f && typeof f === "object")
    .map((f: any) => ({ title: capStr(f.title, 80), why: capStr(f.why, 240), action: capStr(f.action, 240) }))
    .filter((f: any) => f.title)
    .slice(0, 4);
  const followups = (Array.isArray(parsed.followups) ? parsed.followups : [])
    .filter((f: any) => f && typeof f === "object")
    .map((f: any) => ({ what: capStr(f.what, 200), when: capStr(f.when, 80) }))
    .filter((f: any) => f.what)
    .slice(0, 6);
  const training_impact = capStr(parsed.training_impact, 400);
  const nutrition_impact = capStr(parsed.nutrition_impact, 400);
  // Cross-domain directives the agent emitted (the connected brain). Coerced/
  // clamped like the rest; carried on the review so the propagation engine
  // (Stage-2 T4) can persist them into health_directives. Additive — older
  // consumers ignore it.
  const DOMAINS = new Set(["nutrition", "training", "watch"]);
  const directives = (Array.isArray(parsed.directives) ? parsed.directives : [])
    .filter((d: any) => d && typeof d === "object")
    .map((d: any) => ({
      domain: DOMAINS.has(String(d.domain)) ? String(d.domain) : "watch",
      marker: d.marker != null && String(d.marker).trim() ? capStr(d.marker, 60) : null,
      directive: capStr(d.directive, 600),
      rationale: capStr(d.rationale, 600),
      citation: d.citation == null || String(d.citation).trim() === "" ? null : capStr(d.citation, 600) || null,
    }))
    .filter((d: any) => d.directive)
    .slice(0, 12);
  if (!headline && !focus.length && !watchlist.length) return null;
  const clean = { headline, wins, watchlist, not_worried, focus, followups, training_impact, nutrition_impact, directives };
  const info = db
    .prepare(`INSERT INTO health_reviews (agent, parsed_json, raw_output) VALUES (?, ?, ?)`)
    .run(agent ?? null, JSON.stringify(clean), raw ?? null);
  // Propagate the review's directives into health_directives (source
  // 'health_review', coexisting with the deterministic 'markers' source).
  // Never auto-applies anything beyond recording the directive for review. Only
  // rewrite when the agent actually addressed directives: an explicit array (even
  // empty = "nothing flagged now") replaces the set; an ABSENT field preserves it.
  if (Array.isArray(parsed.directives)) applyReviewDirectives(directives);
  return hydrateHealthReview(db.prepare(`SELECT * FROM health_reviews WHERE id = ?`).get(info.lastInsertRowid));
}

export function getLatestHealthReview() {
  return hydrateHealthReview(db.prepare(`SELECT * FROM health_reviews ORDER BY id DESC LIMIT 1`).get() ?? null);
}

export function listHealthReviews(limit = 10) {
  return (db.prepare(`SELECT * FROM health_reviews ORDER BY id DESC LIMIT ?`).all(limit) as any[]).map(
    hydrateHealthReview
  );
}

// ---------- context events (life timeline the coach plans around) ----------
function hydrateContextEvent(row: any) {
  if (!row) return row;
  let meta: any = null;
  try {
    meta = row.meta_json ? JSON.parse(row.meta_json) : null;
  } catch {
    meta = null;
  }
  const { meta_json, ...rest } = row;
  return { ...rest, meta };
}

export interface ContextEventInput {
  kind?: string;
  title?: string | null;
  detail?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  meta?: any;
  archived?: boolean;
  expected_recovery_days?: number | null;
  resolved_at?: string | null;
}

// Default healing window (days) for an injury with no explicit expected_recovery_days,
// keyed off self-reported severity. Minor things (a cut, a blister, a tweak) fade in
// days; a real strain lingers; a tear/fracture lingers for weeks. Conservative and
// deterministic — an injury with no severity defaults to a short-ish week so a passing
// niggle stops gating the day-read once it's clearly outlived its window.
const INJURY_WINDOW_BY_SEVERITY: Record<string, number> = { mild: 5, moderate: 14, severe: 42 };
const DEFAULT_INJURY_WINDOW_DAYS = 7;

export function defaultInjuryWindow(severity?: string | null): number {
  const s = String(severity ?? "")
    .trim()
    .toLowerCase();
  return INJURY_WINDOW_BY_SEVERITY[s] ?? DEFAULT_INJURY_WINDOW_DAYS;
}

const CONTEXT_EVENT_KINDS = ["trip", "injury", "life_event", "family_event", "tag"];

export function addContextEvent(input: ContextEventInput) {
  const kind = input.kind && CONTEXT_EVENT_KINDS.includes(input.kind) ? input.kind : "life_event";
  // Injuries get an expected healing window so the brain can let them fade: honor an
  // explicit value, else default from severity. Non-injury events stay open-ended.
  let erd: number | null = null;
  if (input.expected_recovery_days != null && Number.isFinite(Number(input.expected_recovery_days))) {
    erd = Math.max(1, Math.round(Number(input.expected_recovery_days)));
  } else if (kind === "injury") {
    erd = defaultInjuryWindow(input.meta?.severity);
  }
  const info = db
    .prepare(
      `INSERT INTO context_events (kind, title, detail, start_date, end_date, meta_json, archived, expected_recovery_days, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      kind,
      input.title ?? null,
      input.detail ?? null,
      input.start_date ?? null,
      input.end_date ?? null,
      input.meta != null ? JSON.stringify(input.meta) : null,
      input.archived ? 1 : 0,
      erd,
      input.resolved_at ?? null
    );
  // A just-added trip/injury/life event shapes TODAY (ease the load / expect worse
  // sleep / plan around it) — bust the cached Brief so the next open reflects it,
  // from EVERY surface (REST/MCP/chat), not just the chat path.
  try {
    invalidateDayRead();
  } catch {
    /* best-effort */
  }
  bumpTrainingDataVersion(); // an active trip/illness suppresses expenditure confidence
  const row = getContextEvent(Number(info.lastInsertRowid));
  emitBrainEvent({
    kind: "context_changed",
    domain: "lifestyle",
    date: localDateISO(),
    entity_id: Number(info.lastInsertRowid),
    subject_key: kind,
    reason: "context event added",
    clinical: kind === "injury",
  });
  return row;
}

export function listContextEvents(opts: { activeOnly?: boolean; on?: string } = {}) {
  let rows: any[];
  if (opts.activeOnly) {
    // Active/upcoming = not archived, not explicitly resolved, AND (no end_date OR
    // end_date >= today). A confirmed-healed injury drops out of the active set.
    const today = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.on ?? "")) ? String(opts.on) : localDateISO();
    rows = opts.on
      ? (db
          .prepare(
            `SELECT * FROM context_events
             WHERE archived = 0
               AND (start_date IS NULL OR start_date <= ?)
               AND (resolved_at IS NULL OR resolved_at > ?)
               AND (end_date IS NULL OR end_date >= ?)
             ORDER BY (start_date IS NULL), start_date, id`
          )
          .all(today, today, today) as any[])
      : (db
          .prepare(
            `SELECT * FROM context_events
             WHERE archived = 0 AND (resolved_at IS NULL OR resolved_at > ?) AND (end_date IS NULL OR end_date >= ?)
             ORDER BY (start_date IS NULL), start_date, id`
          )
          .all(today, today) as any[]);
  } else {
    rows = db
      .prepare(`SELECT * FROM context_events ORDER BY (start_date IS NULL), start_date DESC, id DESC`)
      .all() as any[];
  }
  const on = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.on ?? "")) ? String(opts.on) : localDateISO();
  const events = rows.map((r) => hydrateContextEvent(r));
  // An injury whose twin training symptom the athlete resolved reads as resolved
  // (injury-symptom-link.ts) — and so drops out of the ACTIVE set like any closed one.
  const closedBySymptom = injuriesResolvedBySymptoms(events, on);
  return events
    .filter((ev) => !(opts.activeOnly && closedBySymptom.has(Number(ev?.id))))
    .map((ev) => annotateHealing(ev, opts.on, closedBySymptom.get(Number(ev?.id))));
}

/**
 * The context events a day's PLANNING may see: everything active on `date`, plus
 * anything that STARTS the day after it.
 *
 * `listContextEvents({on})` answers one day at a time and asks two questions at once —
 * has it started by `on`, and has it not already ended or been resolved by `on` — so
 * neither day's call is a superset of the other: `on: date` drops tomorrow's new trip,
 * and `on: tomorrow` drops a commitment that ends TODAY. Widening either query in place
 * would silently change every other caller, so the two answers are unioned here
 * instead, by id, with today's rows first.
 *
 * Every existing consumer filters on `start_date <= date` (activeContextEffect, the
 * schedule-pressure observation), so the extra row is invisible to all of them;
 * `tomorrowHolds` is the one reader that wants it. It lives HERE, beside the query it
 * is composed of, because both the deterministic day read and the coach context resolve
 * tomorrow's holds and the two have to be asking the same question — a coach-side list
 * filtered against today would keep an event that resolves tomorrow, and answer
 * "tomorrow is spoken for" on a morning the rule itself reads as open.
 */
export function planningContextEvents(date: string): any[] {
  const rows = listContextEvents({ activeOnly: true, on: date }) as any[];
  const tomorrow = addDaysISOLocal(date, 1);
  if (!tomorrow) return rows;
  const seen = new Set(rows.map((row) => row?.id));
  for (const row of listContextEvents({ activeOnly: true, on: tomorrow }) as any[]) {
    if (!seen.has(row?.id)) rows.push(row);
  }
  return rows;
}

export function getContextEvent(id: number) {
  const row = db.prepare(`SELECT * FROM context_events WHERE id = ?`).get(id) as any;
  if (!row) return null;
  const ev = hydrateContextEvent(row);
  return annotateHealing(ev, undefined, injuriesResolvedBySymptoms([ev], localDateISO()).get(Number(ev.id)));
}

export function updateContextEvent(id: number, patch: ContextEventInput) {
  const cur = db.prepare(`SELECT * FROM context_events WHERE id = ?`).get(id) as any;
  if (!cur) return null;
  const kind = patch.kind && CONTEXT_EVENT_KINDS.includes(patch.kind) ? patch.kind : cur.kind;
  const merged = {
    kind,
    title: patch.title !== undefined ? patch.title : cur.title,
    detail: patch.detail !== undefined ? patch.detail : cur.detail,
    start_date: patch.start_date !== undefined ? patch.start_date : cur.start_date,
    end_date: patch.end_date !== undefined ? patch.end_date : cur.end_date,
    meta_json: patch.meta !== undefined ? (patch.meta != null ? JSON.stringify(patch.meta) : null) : cur.meta_json,
    archived: patch.archived !== undefined ? (patch.archived ? 1 : 0) : cur.archived,
    expected_recovery_days:
      patch.expected_recovery_days !== undefined
        ? patch.expected_recovery_days == null || !Number.isFinite(Number(patch.expected_recovery_days))
          ? null
          : Math.max(1, Math.round(Number(patch.expected_recovery_days)))
        : cur.expected_recovery_days,
    resolved_at: patch.resolved_at !== undefined ? patch.resolved_at : cur.resolved_at,
  };
  db.prepare(
    `UPDATE context_events SET kind=?, title=?, detail=?, start_date=?, end_date=?, meta_json=?, archived=?, expected_recovery_days=?, resolved_at=? WHERE id=?`
  ).run(
    merged.kind,
    merged.title,
    merged.detail,
    merged.start_date,
    merged.end_date,
    merged.meta_json,
    merged.archived,
    merged.expected_recovery_days,
    merged.resolved_at,
    id
  );
  // An edited event can change what shapes today (a new end date, a resolution) —
  // refresh the Brief from every surface.
  try {
    invalidateDayRead();
  } catch {
    /* best-effort */
  }
  bumpTrainingDataVersion(); // an in-place edit (end date/resolution) the backstop can't see
  const row = getContextEvent(id);
  emitBrainEvent({
    kind: "context_changed",
    domain: "lifestyle",
    date: localDateISO(),
    entity_id: id,
    subject_key: kind,
    reason: "context event updated",
    clinical: kind === "injury",
  });
  return row;
}

// ---------- context tags (WHOOP-journal pattern: cheap, athlete-volunteered life
// context that outcomes get quietly tested against — never advice, never a lecture) ----
// Reuses context_events with kind='tag'; `title` holds the vocabulary key (never free
// text). One row per (tag, day): a second tap untags by archiving the row rather than
// deleting it, so a retracted tap still exists on record just like every other archive.
// The vocabulary itself lives in contextTags.ts (ONE contract shared with chat/UI).
export { CONTEXT_TAG_VOCAB, contextTagLabel, isContextTagKey } from "../contextTags.js";

// Tags tapped on `date` (default today), not archived — the one-tap chip row's state.
export function listContextTags(date?: string): Array<{ id: number; key: string; label: string; date: string }> {
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDateISO();
  const rows = db
    .prepare(`SELECT id, title, start_date FROM context_events WHERE kind = 'tag' AND archived = 0 AND start_date = ?`)
    .all(day) as any[];
  return rows
    .filter((r) => isContextTagKey(r.title))
    .map((r) => ({ id: r.id, key: r.title as string, label: contextTagLabel(r.title), date: r.start_date }));
}

// Tag context_events over the trailing `days` (inclusive of today), archived ones
// excluded — a retracted tap never happened. Feeds the insight generator's search
// for tag<->outcome co-occurrence ("three travel weeks each preceded a flat stretch").
export function recentContextTags(days = 30): Array<{ date: string; key: string; label: string }> {
  const today = localDateISO();
  const since = addDaysISOLocal(today, -Math.max(1, days)) ?? today;
  const rows = db
    .prepare(
      `SELECT title, start_date FROM context_events
       WHERE kind = 'tag' AND archived = 0 AND start_date >= ? AND start_date <= ?
       ORDER BY start_date DESC, id DESC`
    )
    .all(since, today) as any[];
  return rows
    .filter((r) => isContextTagKey(r.title))
    .map((r) => ({ date: r.start_date, key: r.title as string, label: contextTagLabel(r.title) }));
}

// One-tap toggle: tap tags today, tap again untags (archives). Throws on an
// unrecognized key — the chip row only ever sends a value from CONTEXT_TAG_VOCAB.
export function toggleContextTag(key: string, date?: string): { on: boolean; row: ReturnType<typeof getContextEvent> } {
  if (!isContextTagKey(key)) throw new Error(`unknown context tag: ${key}`);
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDateISO();
  const existing = db
    .prepare(`SELECT id FROM context_events WHERE kind = 'tag' AND title = ? AND start_date = ? AND archived = 0`)
    .get(key, day) as any;
  if (existing) {
    updateContextEvent(existing.id, { archived: true });
    return { on: false, row: null };
  }
  const row = addContextEvent({ kind: "tag", title: key, start_date: day, end_date: day });
  return { on: true, row };
}

// Idempotent add for the CHAT path: a conversational mention should only ever ADD a
// tag, never remove one — a toggle would make re-stating the same thing later in a
// thread silently untag it, which is not what "also, drinks tonight" means. Returns
// the existing row on a re-mention (no duplicate) or the freshly added one.
export function ensureContextTag(key: string, date?: string): ReturnType<typeof getContextEvent> {
  if (!isContextTagKey(key)) throw new Error(`unknown context tag: ${key}`);
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDateISO();
  const existing = db
    .prepare(`SELECT id FROM context_events WHERE kind = 'tag' AND title = ? AND start_date = ? AND archived = 0`)
    .get(key, day) as any;
  if (existing) return getContextEvent(existing.id);
  return addContextEvent({ kind: "tag", title: key, start_date: day, end_date: day });
}

// Close a context event as healed/over WITHOUT hard-deleting it: stamp resolved_at so
// it drops out of the active set (stops gating the day-read/conductor) but stays on the
// timeline and in exports. `date` defaults to today; returns the hydrated row or null.
export function resolveContextEvent(id: number, date?: string) {
  const cur = db.prepare(`SELECT id, kind FROM context_events WHERE id = ?`).get(id) as any;
  if (!cur) return null;
  const when = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDateISO();
  db.prepare(`UPDATE context_events SET resolved_at = ? WHERE id = ?`).run(when, id);
  // A resolved injury no longer eases load — the next Brief should reflect that.
  try {
    invalidateDayRead();
  } catch {
    /* best-effort */
  }
  bumpTrainingDataVersion(); // resolving an event re-opens expenditure confidence
  const row = getContextEvent(id);
  emitBrainEvent({
    kind: "context_changed",
    domain: "lifestyle",
    date: when,
    entity_id: id,
    subject_key: cur.kind,
    reason: "context event resolved",
    clinical: cur.kind === "injury",
  });
  return row;
}

export interface HealthDocContextEventMatch {
  event_id: number;
  health_document_id: number;
  score: number;
  resolved_at: string;
  reason: string;
}

const VISIT_DOCUMENT_TEXT =
  /\b(after visit summary|visit note|progress note|office visit|televisit|adult patient visit|primary care|pcp|assessment\/plan|follow[-\s]?up)\b/i;
const PCP_CONTEXT_TEXT =
  /\b(pcp|primary care|doctor|clinician|clinic|appointment|visit|follow[-\s]?up|televisit|check[-\s]?up|physical)\b/i;

function compactText(...parts: unknown[]): string {
  return parts
    .flatMap((p) => (Array.isArray(p) ? p : [p]))
    .filter((p) => p != null)
    .map((p) => String(p).replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function healthDocEventDate(doc: any): string | null {
  const own = String(doc?.doc_date ?? "").slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(own)) return own;
  const facts = Array.isArray(doc?.parsed?.clinical_facts) ? doc.parsed.clinical_facts : [];
  for (const f of facts) {
    const d = String(f?.date ?? "").slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  }
  return null;
}

function healthDocVisitText(doc: any): string {
  const facts = Array.isArray(doc?.parsed?.clinical_facts) ? doc.parsed.clinical_facts : [];
  return compactText(
    doc?.kind,
    doc?.summary,
    doc?.original_name,
    facts.flatMap((f: any) => [f?.kind, f?.name, f?.status, f?.source, f?.detail])
  );
}

function healthDocLooksLikeCompletedVisit(doc: any): boolean {
  const kind = String(doc?.kind ?? "");
  if (kind === "visit_note" || kind === "after_visit_summary") return true;
  const facts = Array.isArray(doc?.parsed?.clinical_facts) ? doc.parsed.clinical_facts : [];
  if (
    facts.some(
      (f: any) =>
        f?.kind === "encounter" &&
        /\b(completed|done|visit|televisit|office)\b/i.test(compactText(f?.status, f?.name, f?.detail))
    )
  ) {
    return true;
  }
  return VISIT_DOCUMENT_TEXT.test(healthDocVisitText(doc));
}

function scoreVisitEventMatch(event: any, docDate: string | null, docText: string): { score: number; reason: string } {
  if (!event || event.archived) return { score: 0, reason: "" };
  if (!["life_event", "family_event"].includes(String(event.kind ?? ""))) return { score: 0, reason: "" };
  if (event.meta?.matched_health_doc?.id) return { score: 0, reason: "" };
  const eventText = compactText(event.title, event.detail, event.meta && JSON.stringify(event.meta));
  if (!PCP_CONTEXT_TEXT.test(eventText)) return { score: 0, reason: "" };

  let score = 2;
  const reasons: string[] = ["planned clinical event"];
  if (/\b(pcp|primary care)\b/i.test(eventText)) {
    score += 3;
    reasons.push("PCP wording");
  }
  if (/\b(appointment|visit|follow[-\s]?up|televisit)\b/i.test(eventText)) {
    score += 1;
    reasons.push("visit wording");
  }
  if (
    /\b(pcp|primary care|after visit summary|visit note|televisit|office visit|adult patient visit)\b/i.test(docText)
  ) {
    score += 2;
    reasons.push("matching visit document");
  }

  const eventDate = String(event.start_date ?? "").slice(0, 10);
  if (docDate && /^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
    const delta = Math.abs(daysBetweenISO(docDate, eventDate) ?? 99);
    if (delta === 0) {
      score += 5;
      reasons.push("same date");
    } else if (delta === 1) {
      score += 3;
      reasons.push("one-day date match");
    } else if (delta <= 3) {
      score += 1;
      reasons.push("nearby date");
    } else return { score: 0, reason: "" };
  } else if (docDate || eventDate) {
    score += 1;
  }

  return { score, reason: reasons.join(", ") };
}

// When a processed visit note / after-visit summary clearly corresponds to a planned
// PCP-style life event, close the active event but keep it on the timeline with a
// provenance link to the health document. This prevents a completed appointment from
// continuing to shape the day-read as an upcoming obligation.
export function reconcileHealthDocumentContextEvents(healthDocumentId: number): HealthDocContextEventMatch[] {
  const doc = getHealthDocument(healthDocumentId) as any;
  if (!doc || !healthDocLooksLikeCompletedVisit(doc)) return [];
  const docDate = healthDocEventDate(doc);
  const docText = healthDocVisitText(doc);
  const events = listContextEvents({ activeOnly: false }) as any[];
  let best: { event: any; score: number; reason: string } | null = null;
  for (const event of events) {
    const scored = scoreVisitEventMatch(event, docDate, docText);
    if (scored.score < 8) continue;
    if (!best || scored.score > best.score) best = { event, ...scored };
  }
  if (!best) return [];

  const resolvedAt = docDate ?? localDateISO();
  const existingMeta =
    best.event.meta && typeof best.event.meta === "object" && !Array.isArray(best.event.meta) ? best.event.meta : {};
  const matched = {
    id: doc.id,
    kind: doc.kind,
    doc_date: docDate,
    summary: capStr(doc.summary, 240),
  };
  updateContextEvent(best.event.id, {
    meta: { ...existingMeta, matched_health_doc: matched },
    resolved_at: best.event.resolved_at ?? resolvedAt,
  });
  return [
    {
      event_id: best.event.id,
      health_document_id: doc.id,
      score: best.score,
      resolved_at: resolvedAt,
      reason: best.reason,
    },
  ];
}

export function deleteContextEvent(id: number) {
  const existing = db.prepare(`SELECT kind FROM context_events WHERE id = ?`).get(id) as any;
  const r = { deleted: db.prepare(`DELETE FROM context_events WHERE id = ?`).run(id).changes };
  try {
    invalidateDayRead();
  } catch {
    /* best-effort */
  }
  if (r.deleted) {
    bumpTrainingDataVersion();
    emitBrainEvent({
      kind: "context_changed",
      domain: "lifestyle",
      date: localDateISO(),
      entity_id: id,
      subject_key: existing?.kind ?? "context",
      reason: "context event removed",
      clinical: existing?.kind === "injury",
    });
  }
  return r;
}

// ---- injury healing (temporal decay) ----------------------------------------
// An expected window is a recheck boundary, not evidence that an injury healed.
// Logged training after that boundary remains useful context, but a bare set carries
// no explicit pain-free signal and must never silently close the constraint.
export interface ContextEventHealing {
  resolved: boolean; // explicitly closed (resolved_at on/before today)
  past_window: boolean; // an injury past start_date + expected_recovery_days
  trained_since: boolean; // the injured area was trained after the window ended
  likely_resolved: boolean; // retained for compatibility; never inferred from a bare training log
  needs_recheck: boolean; // past the window and still open
  constraint_level: "none" | "protective" | "soft_recheck" | "resolved";
  window_end: string | null; // YYYY-MM-DD the expected window closes, or null
}

function addDaysISOLocal(iso: string, days: number): string | null {
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return new Date(t + days * 864e5).toISOString().slice(0, 10);
}

// Did the athlete train the injury's affected area on/after `sinceDate`? When the
// injury maps to known body-areas we require a matching movement to have been logged;
// when it maps to nothing recognizable (e.g. "foot sole cuts"), ANY logged training
// after the window is taken as "training resumed" (they're clearly moving through it).
function trainedAffectedAreaSince(ev: any, sinceDate: string, throughDate: string): boolean {
  const sessions = db
    .prepare(
      `SELECT DISTINCT s.id FROM sessions s
       JOIN logged_sets ls ON ls.session_id = s.id
       WHERE s.date > ? AND s.date <= ?`
    )
    .all(sinceDate, throughDate) as any[];
  if (!sessions.length) return false;
  const areas = injuryAreas(ev);
  if (!areas.length) return true; // unmappable area → any training after the window counts
  const rows = db
    .prepare(
      `SELECT DISTINCT e.name AS name, e.muscle_group AS muscle_group FROM logged_sets ls
       JOIN sessions s ON s.id = ls.session_id
       JOIN exercises e ON e.id = ls.exercise_id
       WHERE s.date > ? AND s.date <= ?`
    )
    .all(sinceDate, throughDate) as any[];
  return rows.some((ex) => injuryAffectsExercise(ev, ex, areas));
}

export function contextEventHealing(ev: any, today = localDateISO()): ContextEventHealing {
  const resolved = !!(ev?.resolved_at && String(ev.resolved_at).slice(0, 10) <= today);
  const isInjury = ev?.kind === "injury";
  const start = /^\d{4}-\d{2}-\d{2}$/.test(String(ev?.start_date ?? "")) ? String(ev.start_date) : null;
  const erd = Number(ev?.expected_recovery_days);
  const window_end = isInjury && start && Number.isFinite(erd) ? addDaysISOLocal(start, erd) : null;
  const past_window = !!window_end && today > window_end;
  const trained_since =
    isInjury && past_window && !resolved ? trainedAffectedAreaSince(ev, window_end!, today) : false;
  const likely_resolved = false;
  const needs_recheck = isInjury && !resolved && past_window;
  const constraint_level = !isInjury ? "none" : resolved ? "resolved" : needs_recheck ? "soft_recheck" : "protective";
  return { resolved, past_window, trained_since, likely_resolved, needs_recheck, constraint_level, window_end };
}

// Attach the healing read to a hydrated context event (additive, null-safe). Non-injury
// events get resolved/likely_resolved=false and stay untouched.
// An injury the athlete closed through its twin training symptom reads resolved, with
// the symptom named so the timeline can say why; `resolved_at` itself is untouched.
function annotateHealing(ev: any, on?: string, closedBySymptom?: SymptomResolution) {
  if (!ev || typeof ev !== "object") return ev;
  const h = contextEventHealing(ev, on);
  if (closedBySymptom && ev.kind === "injury" && !h.resolved) {
    return {
      ...ev,
      resolved: true,
      past_window: h.past_window,
      likely_resolved: h.likely_resolved,
      needs_recheck: false,
      constraint_level: "resolved" as const,
      resolved_by_symptom: closedBySymptom,
    };
  }
  return {
    ...ev,
    resolved: h.resolved,
    past_window: h.past_window,
    likely_resolved: h.likely_resolved,
    needs_recheck: h.needs_recheck,
    constraint_level: h.constraint_level,
  };
}

// ============================================================================
// STRUCTURED INJURY TIMELINE — correlate active injuries with the exercises they
// touch, and suggest calm swaps (F3). DETERMINISTIC: works offline, agent-down.
//
// Today an injury is a free-form context_event (kind:'injury', meta {area,
// severity}) and an exercise carries an optional constraint_note — but nothing
// connects them. This is the connective tissue: for each active injury, which
// planned movements load the injured area, and a few safe alternatives for each.
// Suggestions ONLY — never mutates the plan (constitution: suggestion-not-gate).
// ============================================================================

// A body-area vocabulary: each region maps the words an athlete uses for the
// injury (matched against the injury title + detail + meta.area) to the
// muscle_group / exercise-name tokens that LOAD it. Matching mirrors
// matchOptimalZone / markerGroup — lowercased substring, evaluated against both
// the injury text and the exercise's muscle_group + name. Order is not
// significant (an exercise is affected if ANY of a matched region's load-tokens
// hit it). Kept intentionally small and conservative.
interface BodyArea {
  key: string;
  label: string;
  // words in the INJURY text that name this region
  injury: string[];
  // muscle_group / exercise-name tokens that LOAD this region
  load: string[];
}
const BODY_AREAS: BodyArea[] = [
  {
    key: "knee",
    label: "knee",
    injury: ["knee", "patella", "patellar", "acl", "mcl", "meniscus", "quad tendon", "vmo"],
    load: ["leg", "quad", "squat", "lunge", "split squat", "leg extension", "leg press", "step up", "calf"],
  },
  {
    key: "hip",
    label: "hip",
    injury: ["hip", "glute", "groin", "adductor", "hip flexor"],
    load: ["hip", "glute", "squat", "lunge", "split squat", "deadlift", "hinge", "thrust", "leg"],
  },
  {
    key: "lower_back",
    label: "lower back",
    injury: [
      "lower back",
      "low back",
      "lumbar",
      "spine",
      "spinal",
      "disc",
      "si joint",
      "sciatic",
      "sciatica",
      "back strain",
    ],
    load: [
      "deadlift",
      "romanian",
      "rdl",
      "hinge",
      "squat",
      "good morning",
      "bent-over row",
      "barbell row",
      "posterior",
      "back extension",
    ],
  },
  {
    key: "hamstring",
    label: "hamstring",
    injury: ["hamstring", "ham string"],
    load: ["hamstring", "leg curl", "deadlift", "romanian", "rdl", "hinge", "posterior", "good morning"],
  },
  {
    key: "calf",
    label: "calf",
    injury: ["calf", "achilles", "ankle", "shin"],
    load: ["calf", "calves", "jump", "sprint", "run"],
  },
  {
    key: "shoulder",
    label: "shoulder",
    injury: ["shoulder", "rotator cuff", "deltoid", "delt", "ac joint", "labrum", "impingement"],
    load: ["shoulder", "delt", "press", "overhead", "bench", "incline", "lateral raise", "chest", "push-up", "dip"],
  },
  {
    key: "elbow",
    label: "elbow",
    injury: ["elbow", "cubital", "ulnar nerve", "tricep tendon", "tennis elbow", "golfer", "forearm"],
    load: ["tricep", "bicep", "curl", "pushdown", "press", "pull-up", "chin-up", "row", "extension"],
  },
  {
    key: "wrist",
    label: "wrist",
    injury: ["wrist", "hand", "thumb", "carpal"],
    load: ["curl", "press", "pull-up", "chin-up", "row", "deadlift", "grip", "front squat"],
  },
  {
    key: "chest",
    label: "chest",
    injury: ["chest", "pec", "pectoral", "sternum", "rib"],
    load: ["chest", "bench", "incline", "press", "fly", "dip", "push-up"],
  },
  {
    key: "neck",
    label: "neck",
    injury: ["neck", "cervical", "trap", "trapezius"],
    load: ["overhead", "shrug", "press", "deadlift", "row", "face pull"],
  },
  {
    // The flank: an oblique or side strain is a TRUNK area. It loads the rotation and
    // anti-rotation work that provoked it, never a whole back or leg day — "discomfort
    // below my right side after a Pallof press" is not a lower-back injury.
    key: "oblique",
    label: "oblique",
    injury: ["oblique", "flank", "side strain", "intercostal"],
    load: ["oblique", "pallof", "side plank", "woodchop", "wood chop", "russian twist", "rotation", "landmine twist"],
  },
];

// Tokens drawn from an exercise to match against a body-area's load list:
// its muscle_group + name, lowercased. (constraint_note is matched separately,
// as an independent affected-signal — a hand-noted limit on a movement is itself
// evidence it's risky for whatever it constrains.)
function exerciseTokens(ex: { name?: string; muscle_group?: string | null }): string {
  return `${ex.muscle_group ?? ""} ${ex.name ?? ""}`.toLowerCase();
}

// The injury's searchable text: title + detail + meta.area (the most specific
// signal). meta may arrive parsed (hydrateContextEvent) or as a raw string.
function injuryText(ev: any): string {
  let meta: any = ev?.meta;
  if (meta == null && ev?.meta_json) {
    try {
      meta = JSON.parse(ev.meta_json);
    } catch {
      meta = null;
    }
  }
  const area = meta && typeof meta === "object" ? meta.area : null;
  return `${ev?.title ?? ""} ${ev?.detail ?? ""} ${area ?? ""}`.toLowerCase();
}

// An injury word names a place only as a WHOLE word (a trailing plural allowed).
// A substring test read "discomfort" as a DISC and filed a flank strain under the
// lower back, excluding every hinge, squat and row for as long as the note stood;
// "ship" is not a hip and "strap" is not a trap either.
const injuryWordRes = new Map<string, RegExp>();
function namesInjuryWord(text: string, word: string): boolean {
  let re = injuryWordRes.get(word);
  if (!re) {
    re = new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:e?s)?\\b`);
    injuryWordRes.set(word, re);
  }
  return re.test(text);
}

// Which body-areas an injury names (an injury can implicate more than one — e.g.
// "knee and hip" — though usually one). Returns the matched BodyArea rows.
function injuryAreas(ev: any): BodyArea[] {
  const text = injuryText(ev);
  return BODY_AREAS.filter((a) => a.injury.some((w) => namesInjuryWord(text, w)));
}

// Does this injury load-affect this exercise? True when any matched area's
// load-token appears in the exercise's muscle_group/name. Exported as the small,
// well-tested deterministic core. `areas` may be precomputed for a batch.
export function injuryAffectsExercise(
  ev: any,
  ex: { name?: string; muscle_group?: string | null },
  areas?: BodyArea[]
): boolean {
  const matched = areas ?? injuryAreas(ev);
  if (!matched.length) return false;
  const toks = exerciseTokens(ex);
  return matched.some((a) => a.load.some((t) => toks.includes(t)));
}

// Which half of the body a movement trains, for swap purposes: a stand-in must do
// the affected lift's job, so a lower-body lift is only ever offered lower-body work
// (never an upper-body pull because it happens to be clear of a sore knee). `null`
// when the group cannot be resolved — then no half rule applies.
function swapBodyHalf(ex: { name?: string; muscle_group?: string | null }): "upper" | "lower" | "trunk" | "mobility" | null {
  const group = resolveGroup(String(ex.name ?? ""), ex.muscle_group ?? null);
  return group ? bodyRegion(group) : null;
}

// Suggest up to `limit` safe alternative exercises for an affected one: movements
// from the existing exercise list that train the SAME half of the body, do NOT load
// any of the injury's areas and sit in a DIFFERENT muscle group, preferring same-mode
// (reps↔reps, timed↔timed). Fewer (or none) is the honest answer when the list holds
// no such movement. Suggestions only — never applied.
function suggestSwapsFor(
  affected: any,
  areas: BodyArea[],
  allExercises: any[],
  limit = 3
): { name: string; muscle_group: string | null; mode: "reps" | "timed"; why: string }[] {
  const affectedTokens = exerciseTokens(affected);
  const affectedMode = affected.mode === "timed" ? "timed" : "reps";
  const affectedHalf = swapBodyHalf(affected);
  const candidates = allExercises.filter((c) => {
    if (!c || !c.name) return false;
    // a stand-in trains the same half of the body as the lift it replaces
    if ((affectedHalf === "upper" || affectedHalf === "lower") && swapBodyHalf(c) !== affectedHalf) return false;
    if (String(c.name).toLowerCase() === String(affected.name ?? "").toLowerCase()) return false;
    // never suggest something that loads the injured area (areas are passed
    // explicitly, so the first arg is unused here)
    if (injuryAffectsExercise(null, c, areas)) return false;
    // skip another exercise that's already constraint-noted (likely also limited)
    if (c.constraint_note && String(c.constraint_note).trim()) return false;
    // a different muscle group than the affected movement
    const cmg = String(c.muscle_group ?? "").toLowerCase();
    if (cmg && affectedTokens.includes(cmg) && cmg.length > 2) {
      // same primary muscle group as the affected lift — only allow if it clearly
      // doesn't load the area (already checked) AND isn't an exact group echo
      return cmg !== String(affected.muscle_group ?? "").toLowerCase();
    }
    return true;
  });
  // rank: same mode first, then those whose muscle group differs from affected,
  // then alphabetical for stable, deterministic output.
  candidates.sort((a, b) => {
    const am = (a.mode === "timed" ? "timed" : "reps") === affectedMode ? 0 : 1;
    const bm = (b.mode === "timed" ? "timed" : "reps") === affectedMode ? 0 : 1;
    if (am !== bm) return am - bm;
    return String(a.name).localeCompare(String(b.name));
  });
  return candidates.slice(0, limit).map((c) => ({
    name: c.name,
    muscle_group: c.muscle_group ?? null,
    mode: (c.mode === "timed" ? "timed" : "reps") as "timed" | "reps",
    why: c.muscle_group ? `hits ${c.muscle_group}, clear of the area` : "clear of the area",
  }));
}

// The full structured read: for each ACTIVE injury context_event, the planned
// exercises it touches (with where they appear in the plan + any existing
// constraint_note) and a few safe swap suggestions per affected movement. Pure
// read — surfaced calmly in the Life tab / on Today, never auto-applied.
//
// Shape: { injuries: [{ id, title, area, severity, since, areas:[label],
//   affected:[{ exercise, muscle_group, mode, constraint_note, days:[{day_number,
//   day_name}], swaps:[{name,muscle_group,mode,why}] }] }], count }
export interface InjuryImpactsRead {
  injuries: Array<{
    id: number;
    title: string;
    area: string | null;
    severity: string | null;
    since: string | null;
    needs_recheck: boolean;
    constraint_level: "protective" | "soft_recheck";
    areas: string[];
    affected: Array<{
      exercise: string;
      muscle_group: string | null;
      mode: "timed" | "reps";
      constraint_note: string | null;
      days: Array<{ day_number: number; day_name: string }>;
      swaps: Array<{ name: string; muscle_group: string | null; mode: "reps" | "timed"; why: string }>;
    }>;
  }>;
  count: number;
  protective_count?: number;
  recheck_count?: number;
}

export function getInjuryImpacts(on?: string): InjuryImpactsRead {
  const injuries = (listContextEvents({ activeOnly: true, on }) as any[]).filter((e) => e.kind === "injury");
  if (!injuries.length) return { injuries: [], count: 0, protective_count: 0, recheck_count: 0 };

  const allExercises = listExercises() as any[];
  const plan = getPlan() as any[]; // [{ day_number, name, items:[{exercise, muscle_group, mode, constraint_note, ...}] }]

  // Build a unique set of planned exercises with the days they appear on.
  const plannedByName = new Map<string, { ex: any; days: { day_number: number; day_name: string }[] }>();
  for (const d of plan) {
    for (const it of d.items ?? []) {
      const key = String(it.exercise ?? "").toLowerCase();
      if (!key) continue;
      if (!plannedByName.has(key)) {
        plannedByName.set(key, {
          ex: {
            name: it.exercise,
            muscle_group: it.muscle_group ?? null,
            mode: it.mode ?? "reps",
            constraint_note: it.constraint_note ?? null,
          },
          days: [],
        });
      }
      plannedByName.get(key)!.days.push({ day_number: d.day_number, day_name: d.name });
    }
  }

  const out: InjuryImpactsRead["injuries"] = injuries.map((inj) => {
    const areas = injuryAreas(inj);
    let meta: any = inj.meta;
    if (meta == null && inj.meta_json) {
      try {
        meta = JSON.parse(inj.meta_json);
      } catch {
        meta = null;
      }
    }
    meta = meta && typeof meta === "object" ? meta : {};
    const affected = [...plannedByName.values()]
      .filter(
        ({ ex }) =>
          injuryAffectsExercise(inj, ex, areas) ||
          // a constraint_note that names the injured area is itself an affected signal
          (ex.constraint_note &&
            areas.some(
              (a) =>
                String(ex.constraint_note).toLowerCase().includes(a.label) ||
                a.injury.some((w) => namesInjuryWord(String(ex.constraint_note).toLowerCase(), w))
            ))
      )
      .map(({ ex, days }) => ({
        exercise: ex.name,
        muscle_group: ex.muscle_group,
        mode: (ex.mode === "timed" ? "timed" : "reps") as "timed" | "reps",
        constraint_note: ex.constraint_note || null,
        days,
        swaps: areas.length ? suggestSwapsFor(ex, areas, allExercises) : [],
      }))
      .sort((a, b) => String(a.exercise).localeCompare(String(b.exercise)));
    return {
      id: Number(inj.id),
      title: String(inj.title || "Injury"),
      area: meta.area ? String(meta.area) : areas[0] ? areas[0].label : null,
      severity: meta.severity ? String(meta.severity) : null,
      since: inj.start_date ? String(inj.start_date) : null,
      needs_recheck: !!inj.needs_recheck,
      constraint_level: (inj.constraint_level === "soft_recheck" ? "soft_recheck" : "protective") as
        | "protective"
        | "soft_recheck",
      areas: areas.map((a) => a.label),
      affected,
    };
  });

  const protective_count = out
    .filter((injury) => injury.constraint_level === "protective")
    .reduce((n, injury) => n + injury.affected.length, 0);
  const recheck_count = out
    .filter((injury) => injury.constraint_level === "soft_recheck")
    .reduce((n, injury) => n + injury.affected.length, 0);
  return { injuries: out, count: protective_count, protective_count, recheck_count };
}
