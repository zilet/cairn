// DEXA-to-DEXA comparison — compares a DEXA scan against the prior DEXA by date
// across total/regional fat, lean mass, visceral fat, and bone density / T-score.
// Pure read over stored health_documents; no DB writes, no agent calls, no grades.

import type {
  ClientDexaCompareRead,
  ClientDexaMetricDelta,
  ClientDexaScanSummary,
} from "../../contracts/health-records.js";
import { db } from "../../db.js";
import { daysBetweenISO, isoDate } from "../../lib/dates.js";
import { bodyFatEstimate, isBioimpedanceDoc } from "../../repo/body-fat-estimate.js";
import { getProfile } from "../../repo/profile.js";
import { DEXA_MARKER_RES } from "../../repo/dexa-canon.js";
import { LB_PER_KG, dateWords, lbFromKg, type WeightUnit } from "../../repo/display-words.js";
import { athleteUnits } from "../../repo/settings.js";
import { localDateISO, stampLocalDay, localDayOfStamp } from "../../repo/shared.js";

interface RawMarker {
  name: string;
  value: unknown;
  unit: string | null;
}

interface DexaScanRow {
  id: number;
  date: string | null;
  label: string;
  sourceDocId: number | null;
  markers: RawMarker[];
}

interface MetricSpec {
  key: string;
  label: string;
  category: ClientDexaMetricDelta["category"];
  kind: "pct" | "mass" | "index" | "bmd" | "score" | "ratio";
  unit?: string;
  decimals: number;
  epsilon: number;
  match: (name: string, unit: string) => boolean;
  min: number;
  max: number;
}

const isMassUnit = (unit: string) => /\b(lbs?|pounds?|kgs?|kilos?|g|grams?)\b/i.test(unit);
const isCanonicalMassUnit = (unit: string) => !unit || /^\s*(?:lbs?|pounds?|kgs?|kilos?|g|grams?)\.?\s*$/i.test(unit);
const isPctOrBlank = (unit: string) => !unit || /^%$|percent/i.test(unit);

const METRIC_SPECS: readonly MetricSpec[] = [
  {
    key: "body_fat_pct",
    label: "Body fat",
    category: "total",
    kind: "pct",
    unit: "%",
    decimals: 1,
    epsilon: 0.2,
    match: (name, unit) =>
      isPctOrBlank(unit) &&
      !isMassUnit(unit) &&
      !/\b(arms?|legs?|trunk|android|gynoid|visceral|regional|mass)\b/i.test(name) &&
      /^\s*(?:total\s+|percent\s+)?body\s*fat\s*(?:%|percent|\(%\))?\s*$/i.test(name),
    min: 3,
    max: 70,
  },
  {
    key: "fat_mass",
    label: "Total fat mass",
    category: "total",
    kind: "mass",
    decimals: 1,
    epsilon: 0.2,
    match: (name) =>
      !/\b(arms?|legs?|trunk|android|gynoid|visceral|regional)\b/i.test(name) &&
      /(?:fat mass\s*\(total\)|^total\s+(?:body\s+)?fat\s+mass$|^fat\s+mass(?:\s+total)?$)/i.test(name),
    min: 3,
    max: 300,
  },
  {
    key: "lean_mass",
    label: "Lean mass",
    category: "lean",
    kind: "mass",
    decimals: 1,
    epsilon: 0.2,
    match: (name) =>
      !/\b(arms?|legs?|trunk|index|almi|ffmi|regional)\b/i.test(name) &&
      /(?:^lean\s+(?:body\s+)?mass(?:\s*\(total\)|\s+total)?$|^total\s+lean\s+mass$)/i.test(name),
    min: 30,
    max: 350,
  },
  {
    key: "visceral_fat",
    label: "Visceral fat",
    category: "visceral",
    kind: "mass",
    decimals: 1,
    epsilon: 0.1,
    match: (name) => !/\b(volume|area)\b/i.test(name) && DEXA_MARKER_RES.visceral_fat.test(name),
    min: 0,
    max: 25,
  },
  {
    key: "fat_trunk",
    label: "Trunk fat",
    category: "regional_fat",
    kind: "pct",
    unit: "%",
    decimals: 1,
    epsilon: 0.2,
    match: (name, unit) => isPctOrBlank(unit) && DEXA_MARKER_RES.fat_trunk.test(name),
    min: 3,
    max: 70,
  },
  {
    key: "fat_arms",
    label: "Arms fat",
    category: "regional_fat",
    kind: "pct",
    unit: "%",
    decimals: 1,
    epsilon: 0.2,
    match: (name, unit) => isPctOrBlank(unit) && DEXA_MARKER_RES.fat_arms.test(name),
    min: 3,
    max: 70,
  },
  {
    key: "fat_legs",
    label: "Legs fat",
    category: "regional_fat",
    kind: "pct",
    unit: "%",
    decimals: 1,
    epsilon: 0.2,
    match: (name, unit) => isPctOrBlank(unit) && DEXA_MARKER_RES.fat_legs.test(name),
    min: 3,
    max: 70,
  },
  {
    key: "lean_trunk",
    label: "Trunk lean mass",
    category: "lean",
    kind: "mass",
    decimals: 1,
    epsilon: 0.2,
    match: (name) => DEXA_MARKER_RES.lean_trunk.test(name),
    min: 5,
    max: 160,
  },
  {
    key: "lean_arms",
    label: "Arms lean mass",
    category: "lean",
    kind: "mass",
    decimals: 1,
    epsilon: 0.2,
    match: (name) => DEXA_MARKER_RES.lean_arms.test(name),
    min: 2,
    max: 90,
  },
  {
    key: "lean_legs",
    label: "Legs lean mass",
    category: "lean",
    kind: "mass",
    decimals: 1,
    epsilon: 0.2,
    match: (name) => DEXA_MARKER_RES.lean_legs.test(name),
    min: 5,
    max: 160,
  },
  {
    key: "almi",
    label: "ALMI",
    category: "lean",
    kind: "index",
    unit: "kg/m²",
    decimals: 1,
    epsilon: 0.1,
    match: (name) => DEXA_MARKER_RES.almi.test(name),
    min: 3,
    max: 20,
  },
  {
    key: "ffmi",
    label: "FFMI",
    category: "lean",
    kind: "index",
    unit: "kg/m²",
    decimals: 1,
    epsilon: 0.1,
    match: (name) => DEXA_MARKER_RES.ffmi.test(name),
    min: 10,
    max: 40,
  },
  {
    key: "bmd_total",
    label: "Total BMD",
    category: "bone",
    kind: "bmd",
    unit: "g/cm²",
    decimals: 2,
    epsilon: 0.01,
    match: (name) => DEXA_MARKER_RES.bmd_total.test(name) || /^bone\s+(?:mineral\s+)?density$/i.test(name),
    min: 0.4,
    max: 2.5,
  },
  {
    key: "t_score",
    label: "BMD T-score",
    category: "bone",
    kind: "score",
    unit: "",
    decimals: 1,
    epsilon: 0.1,
    match: (name) => DEXA_MARKER_RES.t_score.test(name) || /^bmd\s+t[\s-]?score$/i.test(name),
    min: -6,
    max: 6,
  },
  {
    key: "z_score",
    label: "BMD Z-score",
    category: "bone",
    kind: "score",
    unit: "",
    decimals: 1,
    epsilon: 0.1,
    match: (name) => DEXA_MARKER_RES.z_score.test(name) || /^bmd\s+z[\s-]?score$/i.test(name),
    min: -6,
    max: 6,
  },
  {
    key: "android_gynoid",
    label: "Android/Gynoid ratio",
    category: "regional_fat",
    kind: "ratio",
    unit: "",
    decimals: 2,
    epsilon: 0.02,
    match: (name) => DEXA_MARKER_RES.android_gynoid.test(name),
    min: 0.3,
    max: 2.5,
  },
];

function roundTo(n: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

function parseMarkers(rawJson: unknown): RawMarker[] {
  if (typeof rawJson !== "string" || !rawJson.trim()) return [];
  try {
    const parsed = JSON.parse(rawJson);
    const list = Array.isArray(parsed?.markers) ? parsed.markers : [];
    return list
      .filter((m: any) => m && typeof m === "object" && typeof m.name === "string")
      .map((m: any) => ({
        name: String(m.name).trim(),
        value: m.value,
        unit: m.unit == null ? null : String(m.unit).trim(),
      }));
  } catch {
    return [];
  }
}

function toCanonicalMassLb(raw: number, unit: string): number {
  if (/^\s*(?:kgs?|kilos?)\s*$/i.test(unit)) return lbFromKg(raw);
  if (/^\s*(?:g|grams?)\s*$/i.test(unit)) return lbFromKg(raw / 1000);
  return raw;
}

function extractValue(spec: MetricSpec, markers: RawMarker[], weightUnit: WeightUnit): number | null {
  for (const m of markers) {
    const unit = String(m.unit ?? "").trim();
    if (!spec.match(m.name, unit)) continue;
    if (spec.kind === "mass" && !isCanonicalMassUnit(unit)) continue;
    if (m.value == null || typeof m.value === "boolean" || (typeof m.value === "string" && !m.value.trim())) continue;
    const raw = Number(m.value);
    if (!Number.isFinite(raw)) continue;
    if (spec.kind === "mass") {
      const lb = toCanonicalMassLb(raw, unit);
      if (lb < spec.min || lb > spec.max) continue;
      const out = weightUnit === "kg" ? lb / LB_PER_KG : lb;
      return roundTo(out, spec.decimals);
    }
    if (raw < spec.min || raw > spec.max) continue;
    return roundTo(raw, spec.decimals);
  }
  return null;
}

function formatMetricValue(value: number, unit: string, decimals: number, signed = false): string {
  const fixed = roundTo(value, decimals);
  const abs = Math.abs(fixed);
  const numStr = decimals >= 2 ? abs.toFixed(decimals) : Number.isInteger(abs) ? String(abs) : abs.toFixed(decimals);
  const sign = fixed < 0 ? "-" : signed && fixed > 0 ? "+" : "";
  if (!unit) return `${sign}${numStr}`;
  if (unit === "%") return `${sign}${numStr}%`;
  return `${sign}${numStr} ${unit}`;
}

function loadDexaScans(requestedId: number | null): DexaScanRow[] {
  const rows = db
    .prepare(
      `SELECT id, doc_date, created_at, original_name, summary, parsed_json, source_doc_id
       FROM health_documents
       WHERE lower(kind) = 'dexa'
         AND COALESCE(enrichment_status, 'done') = 'done'
         AND parsed_json IS NOT NULL
       ORDER BY COALESCE(doc_date, substr(created_at, 1, 10)) DESC, id DESC`
    )
    .all() as any[];

  const filtered = rows.filter((row) => {
    if (requestedId != null && Number(row.id) === requestedId) return true;
    let parsed: any = null;
    try {
      parsed = JSON.parse(String(row.parsed_json ?? ""));
    } catch {
      parsed = null;
    }
    return !isBioimpedanceDoc(row, parsed, parseMarkers(row.parsed_json));
  });

  const parentDateKeys = new Set<string>();
  for (const row of filtered) {
    if (row.source_doc_id == null) {
      const date = isoDate(stampLocalDay(row.doc_date || row.created_at));
      parentDateKeys.add(`${row.id}|${date ?? ""}`);
    }
  }

  const childByParentDate = new Map<string, RawMarker[]>();
  for (const row of filtered) {
    if (row.source_doc_id == null) continue;
    const date = isoDate(stampLocalDay(row.doc_date || row.created_at));
    const key = `${row.source_doc_id}|${date ?? ""}`;
    if (!parentDateKeys.has(key)) continue;
    const existing = childByParentDate.get(key) ?? [];
    existing.push(...parseMarkers(row.parsed_json));
    childByParentDate.set(key, existing);
  }

  return filtered
    .filter((row) => {
      if (row.source_doc_id == null) return true;
      if (requestedId != null && Number(row.id) === requestedId) return true;
      const date = isoDate(stampLocalDay(row.doc_date || row.created_at));
      return !parentDateKeys.has(`${row.source_doc_id}|${date ?? ""}`);
    })
    .map((row) => {
      const date = isoDate(stampLocalDay(row.doc_date || row.created_at));
      const markers = parseMarkers(row.parsed_json);
      if (row.source_doc_id == null) {
        const childMarkers = childByParentDate.get(`${row.id}|${date ?? ""}`);
        if (childMarkers?.length) markers.push(...childMarkers);
      }
      return {
        id: Number(row.id),
        date,
        label: row.original_name ? String(row.original_name).trim() : "DEXA scan",
        sourceDocId: row.source_doc_id == null ? null : Number(row.source_doc_id),
        markers,
      };
    });
}

function toScanSummary(scan: DexaScanRow): ClientDexaScanSummary {
  const read = db.prepare("SELECT processed_at FROM health_document_arrivals WHERE document_id = ?").get(scan.id) as any;
  const processedOn = read?.processed_at ? localDayOfStamp(read.processed_at) : null;
  return { id: scan.id, date: scan.date, label: scan.label, ...(processedOn ? { processedOn } : {}) };
}

function buildDeltaNote(d: ClientDexaMetricDelta): string {
  if (d.delta == null || d.previousText == null || d.deltaText == null) {
    return `${d.label}: ${d.currentText}`;
  }
  if (d.direction === "steady") {
    return `${d.label} steady at ${d.currentText}`;
  }
  const verb = d.direction === "down" ? "down" : "up";
  return `${d.label} ${verb} ${d.deltaText.replace(/^[+-]/, "")} (${d.previousText} → ${d.currentText})`;
}

function emptyDexaCompare(): ClientDexaCompareRead {
  return {
    available: false,
    latest: null,
    previous: null,
    days_between: null,
    headline: null,
    deltas: [],
    notes: [],
  };
}

// The scan figures are that day's. Today's body fat is the ONE estimate every other
// screen speaks (body-fat-estimate.ts), said beside them so the two never read as a clash.
function bodyFatNowWords(asOf: string): string | null {
  try {
    const est = bodyFatEstimate(getProfile(), asOf);
    if (!est || !Number.isFinite(est.value)) return null;
    return `The scan figures are from scan day. Today's estimate of your body fat is about ${Math.round(est.value)}%, likely ${Math.round(est.low)} to ${Math.round(est.high)}.`;
  } catch {
    return null;
  }
}

/**
 * Compare a DEXA scan (defaults to the latest `kind = 'dexa'` scan) against the most recent
 * earlier DEXA scan across total/regional fat, lean mass, visceral fat, and BMD/T-score.
 */
export function compareDexaScans(documentId: number | null = null): ClientDexaCompareRead {
  const scans = loadDexaScans(documentId);
  if (!scans.length) return emptyDexaCompare();

  const pool = scans;
  const latest =
    documentId != null
      ? (scans.find((s) => s.id === documentId) ?? null)
      : (scans.find((s) => s.sourceDocId == null) ?? pool[0] ?? null);

  if (!latest) return emptyDexaCompare();

  const previous =
    pool.find((s) => {
      if (s.id === latest.id) return false;
      if (latest.date && s.date) return s.date < latest.date;
      return s.id < latest.id;
    }) ?? null;

  const weightUnit: WeightUnit = (() => {
    try {
      return athleteUnits().weight;
    } catch {
      return "lb";
    }
  })();

  const deltas: ClientDexaMetricDelta[] = [];
  for (const spec of METRIC_SPECS) {
    const current = extractValue(spec, latest.markers, weightUnit);
    if (current == null) continue;
    const prev = previous ? extractValue(spec, previous.markers, weightUnit) : null;
    const unit = spec.kind === "mass" ? weightUnit : (spec.unit ?? "");
    const delta = prev != null ? roundTo(current - prev, spec.decimals) : null;
    const direction: ClientDexaMetricDelta["direction"] =
      delta == null ? null : Math.abs(delta) < spec.epsilon ? "steady" : delta > 0 ? "up" : "down";
    deltas.push({
      key: spec.key,
      label: spec.label,
      category: spec.category,
      current,
      previous: prev,
      delta,
      unit,
      currentText: formatMetricValue(current, unit, spec.decimals),
      previousText: prev != null ? formatMetricValue(prev, unit, spec.decimals) : null,
      deltaText: delta != null ? formatMetricValue(delta, unit, spec.decimals, true) : null,
      direction,
    });
  }

  if (!deltas.length) return emptyDexaCompare();

  const asOf = localDateISO();
  const latestWords = latest.date ? dateWords(latest.date, asOf) : "Latest scan";
  const prevWords = previous?.date ? dateWords(previous.date, asOf) : null;
  const daysBetween = latest.date && previous?.date ? daysBetweenISO(latest.date, previous.date) : null;

  const headline = previous
    ? `DEXA comparison: ${latestWords} vs ${prevWords ?? "previous scan"}`
    : `Baseline DEXA · ${latestWords}`;

  const priorityKeys = ["body_fat_pct", "lean_mass", "visceral_fat", "t_score", "bmd_total"];
  const notes = deltas
    .filter((d) => (previous ? d.delta != null : true))
    .sort((a, b) => {
      const ia = priorityKeys.indexOf(a.key);
      const ib = priorityKeys.indexOf(b.key);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    })
    .slice(0, 5)
    .map(buildDeltaNote);

  return {
    available: true,
    latest: toScanSummary(latest),
    previous: previous ? toScanSummary(previous) : null,
    days_between: daysBetween,
    headline,
    deltas,
    notes,
    now_words: bodyFatNowWords(asOf),
  };
}
