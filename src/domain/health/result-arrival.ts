// A read over the original document and existing clinical projections. Arrival time
// and result date answer different questions, especially for an imported history.
import type { ClientHealthResultArrival } from "../../contracts/health-records.js";
import { db } from "../../db.js";
import { healthDocumentKindLabel } from "../../healthDocumentKinds.js";
import { listActiveDirectives, directiveMarkerKeys } from "../../repo/directives-read.js";
import { getHealthDocument, getHealthDocumentRaw, getMarkerHistory, isCurrentHealthDocRow } from "../../repo/health.js";
import { isSummaryImagingMeasurement } from "../../repo/imaging.js";
import { labValueText } from "../../repo/lab-display.js";
import { canonicalMarker } from "../../repo/marker-canon.js";
import { labUnitSystem } from "../../repo/settings.js";
import { clipText, localDateISO, localDayOfStamp } from "../../repo/shared.js";
import { compareDexaScans } from "./dexa-compare.js";
import { evidenceWantedRead } from "./evidence-wanted.js";
import { visitQuestionsRead } from "./visit-questions.js";

const excerpt = (v: unknown, max = 280) =>
  typeof v === "string" ? clipText(v, max, { collapseWhitespace: true, wordBoundary: true }) : "";

const IMAGING_STOP_WORDS = new Set([
  "scan",
  "study",
  "exam",
  "report",
  "imaging",
  "radiograph",
  "ultrasound",
  "with",
  "without",
  "contrast",
  "left",
  "right",
  "bilateral",
  "midline",
  "total",
  "other",
  "unknown",
  "not_applicable",
  "whole_body",
  "normal",
  "mild",
  "moderate",
  "severe",
  "view",
  "views",
  "complete",
  "limited",
  "level",
]);

function priorStudy(doc: any): { id: number; date: string; summary: string | null } | null {
  const imaging = doc.parsed?.imaging_study;
  if (!imaging || !doc.doc_date) return null;
  const rows = db
    .prepare(
      "SELECT id,kind,doc_date,parsed_json FROM health_documents WHERE kind='imaging' AND doc_date < ? ORDER BY doc_date DESC,id DESC"
    )
    .all(doc.doc_date) as any[];
  const known = (v: unknown) => typeof v === "string" && !["", "unknown", "other", "not_applicable"].includes(v.trim().toLowerCase());
  const same = (a: unknown, b: unknown) =>
    known(a) && known(b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  for (const row of rows) {
    if (!isCurrentHealthDocRow(row)) continue;
    const priorDoc = getHealthDocument(Number(row.id));
    const prior = priorDoc?.parsed?.imaging_study;
    if (!prior) continue;
    const side = imaging.anatomy?.laterality;
    if (known(side) && known(prior.anatomy?.laterality) && !same(side, prior.anatomy.laterality)) continue;
    if (
      same(imaging.study?.procedure, prior.study?.procedure) ||
      (same(imaging.study?.modality, prior.study?.modality) &&
        same(imaging.anatomy?.body_region, prior.anatomy?.body_region))
    ) {
      const summary = excerpt(prior.report?.impression || prior.report?.findings || priorDoc?.summary) || null;
      return { id: Number(row.id), date: String(row.doc_date), summary };
    }
  }
  return null;
}

function noteTextOf(note: any): string {
  if (!note) return "";
  const direct = excerpt(note.summary);
  if (direct) return direct;
  const parsedSummary = excerpt(note.parsed?.summary);
  if (parsedSummary) return parsedSummary;
  const facts = Array.isArray(note.parsed?.clinical_facts)
    ? note.parsed.clinical_facts
        .map((f: any) => (typeof f === "string" ? f : f?.text ?? f?.summary ?? ""))
        .filter(Boolean)
        .join(" ")
    : "";
  return excerpt(facts);
}

function resolveClinicianNote(doc: any, hasStudy: boolean): ClientHealthResultArrival["clinicianNote"] {
  // 1. Explicit link in health_document_links (newest first).
  try {
    const links = db
      .prepare(
        `SELECT note_doc_id FROM health_document_links
         WHERE study_doc_id = ?
         ORDER BY created_at DESC, note_doc_id DESC`
      )
      .all(Number(doc.id)) as Array<{ note_doc_id: number }>;
    for (const link of links) {
      const raw = getHealthDocumentRaw(Number(link.note_doc_id)) as any;
      if (!raw || !isCurrentHealthDocRow(raw)) continue;
      const note = getHealthDocument(Number(link.note_doc_id));
      if (!note) continue;
      return {
        id: Number(note.id),
        date: note.doc_date == null ? null : String(note.doc_date),
        kind: String(note.kind || "visit_note"),
        text: noteTextOf(note),
      };
    }
  } catch {
    /* links table optional in partial test mocks */
  }

  // 2. Derived study pointing back to a visit/procedure/summary upload via source_doc_id.
  if (doc.source_doc_id && hasStudy) {
    const source = getHealthDocument(Number(doc.source_doc_id));
    if (
      source &&
      ["visit_note", "after_visit_summary", "procedure_note", "clinical_summary"].includes(String(source.kind))
    ) {
      return {
        id: Number(source.id),
        date: source.doc_date == null ? null : String(source.doc_date),
        kind: String(source.kind || "visit_note"),
        text: noteTextOf(source),
      };
    }
  }
  return null;
}

function imagingMeasurements(study: any): ClientHealthResultArrival["measurements"] {
  if (!study || !Array.isArray(study.findings)) return [];
  const raw: Array<ClientHealthResultArrival["measurements"][number]> = [];
  for (const finding of study.findings) {
    if (!finding || finding.quarantined || finding.source === "image_ai") continue;
    const list = Array.isArray(finding.measurements) ? finding.measurements : [];
    for (const m of list) {
      const name = typeof m?.name === "string" ? m.name.trim() : typeof m?.label === "string" ? m.label.trim() : "";
      if (!name) continue;
      const rawVal = m?.value;
      const value =
        rawVal != null &&
        typeof rawVal !== "boolean" &&
        !(typeof rawVal === "string" && !rawVal.trim()) &&
        Number.isFinite(Number(rawVal))
          ? Number(rawVal)
          : null;
      const valueText = m?.value_text != null ? String(m.value_text).trim() || null : null;
      if (value == null && !valueText) continue;
      raw.push({
        name,
        value,
        value_text: valueText,
        unit: m?.unit != null ? String(m.unit).trim() || null : null,
        qualifier: m?.qualifier != null ? String(m.qualifier).trim() || null : null,
      });
    }
  }
  const summary = raw.filter((m) => isSummaryImagingMeasurement(m.name));
  const rest = raw.filter((m) => !isSummaryImagingMeasurement(m.name));
  return [...summary, ...rest].slice(0, 12);
}

function imagingDirectivesMatch(doc: any, study: any, measurements: ClientHealthResultArrival["measurements"], directive: any): boolean {
  const measurementKeys = new Set<string>();
  const phrases = new Set<string>();
  const tokens = new Set<string>();

  const addPhrase = (raw: unknown) => {
    const s = String(raw ?? "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (!s || IMAGING_STOP_WORDS.has(s)) return;
    if (s.length >= 3) phrases.add(s);
    for (const word of s.split(/[^a-z0-9]+/)) {
      if (word.length >= 4 && !IMAGING_STOP_WORDS.has(word)) tokens.add(word);
    }
  };

  addPhrase(study.study?.procedure);
  addPhrase(study.anatomy?.body_region);
  addPhrase(study.anatomy?.verbatim_site);

  if (Array.isArray(study.findings)) {
    for (const f of study.findings) {
      if (!f || f.quarantined || f.source === "image_ai") continue;
      addPhrase(f.body_region);
      addPhrase(f.verbatim_site);
    }
  }
  for (const m of measurements) {
    addPhrase(m.name);
    const key = canonicalMarker(m.name).key;
    if (key) measurementKeys.add(key);
    measurementKeys.add(m.name.toLowerCase());
  }

  const dKeys = directiveMarkerKeys(directive?.marker);
  if (dKeys.some((k) => measurementKeys.has(k))) return true;

  const dKey = String(directive?.directive_key ?? "").toLowerCase();
  if (dKey === `imaging:${doc.id}` || dKey.startsWith(`imaging:${doc.id}:`)) return true;

  const haystack = [directive?.marker, directive?.directive_key, directive?.directive, directive?.rationale]
    .map((v) =>
      String(v ?? "")
        .replace(/[_-]+/g, " ")
        .toLowerCase()
    )
    .join(" ");

  for (const phrase of phrases) {
    if (haystack.includes(phrase)) return true;
  }
  for (const tok of tokens) {
    const re = new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    if (re.test(haystack)) return true;
  }
  return false;
}

export function dismissHealthResultArrival(
  documentId: number
): { ok: true; document_id: number; dismissed_at: string } | null {
  const row = db.prepare("SELECT id FROM health_documents WHERE id = ?").get(documentId) as { id: number } | undefined;
  if (!row) return null;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO health_document_arrivals (document_id, dismissed_at)
     VALUES (?, ?)
     ON CONFLICT(document_id) DO UPDATE SET dismissed_at = excluded.dismissed_at`
  ).run(documentId, now);
  return { ok: true, document_id: documentId, dismissed_at: now };
}

export function linkHealthDocumentNote(
  studyDocId: number,
  noteDocId: number,
  relation = "clinician_reading"
): { ok: true; study_doc_id: number; note_doc_id: number; relation: string } | { ok: false; error: string; status: number } {
  if (!Number.isSafeInteger(studyDocId) || studyDocId <= 0 || !Number.isSafeInteger(noteDocId) || noteDocId <= 0) {
    return { ok: false, error: "invalid document id", status: 400 };
  }
  if (studyDocId === noteDocId) {
    return { ok: false, error: "cannot link a document to itself", status: 400 };
  }
  const study = getHealthDocumentRaw(studyDocId) as any;
  const note = getHealthDocumentRaw(noteDocId) as any;
  if (!study || !note) {
    return { ok: false, error: "document not found", status: 404 };
  }
  const cleanRelation =
    String(relation || "clinician_reading")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .slice(0, 40) || "clinician_reading";
  db.prepare(
    `INSERT INTO health_document_links (study_doc_id, note_doc_id, relation)
     VALUES (?, ?, ?)
     ON CONFLICT(study_doc_id, note_doc_id) DO UPDATE SET relation = excluded.relation`
  ).run(studyDocId, noteDocId, cleanRelation);
  return { ok: true, study_doc_id: studyDocId, note_doc_id: noteDocId, relation: cleanRelation };
}

export function healthResultArrival(
  todayOnly = false,
  documentId: number | null = null
): ClientHealthResultArrival | null {
  const today = localDateISO();
  const rows = db
    .prepare(
      `SELECT d.id, d.kind, CASE WHEN d.kind='imaging' THEN d.parsed_json END AS parsed_json,
              a.processed_at, a.dismissed_at, d.created_at
       FROM health_documents d
       LEFT JOIN health_document_arrivals a ON d.id = a.document_id
       WHERE COALESCE(d.enrichment_status, 'done') = 'done'
         AND (d.parsed_json IS NOT NULL OR d.summary IS NOT NULL)
         AND (? IS NOT NULL OR d.source_doc_id IS NULL)
         AND (? IS NULL OR d.id = ?)
         AND (? = 0 OR (a.processed_at >= datetime('now', '-2 days') AND a.dismissed_at IS NULL))
       ORDER BY COALESCE(a.processed_at, d.created_at) DESC, d.doc_date DESC, d.id DESC`
    )
    .all(documentId, documentId, documentId, Number(todayOnly)) as any[];
  const candidate = rows.find(
    (row) =>
      (!todayOnly || (localDayOfStamp(row.processed_at) === today && row.dismissed_at == null)) &&
      isCurrentHealthDocRow(row)
  );
  if (!candidate) return null;
  const doc = getHealthDocument(Number(candidate.id));
  if (!doc) return null;
  const study = doc.parsed?.imaging_study;
  const confirmed = !study || study.verification?.user_confirmed === true;
  const ids = new Set([doc.id]);
  // Derived panels dated to this draw belong to this upload. An older draw
  // in the same export must never become the new draw's "current" reading.
  if (doc.doc_date)
    for (const child of db
      .prepare("SELECT id FROM health_documents WHERE source_doc_id=? AND doc_date=?")
      .all(doc.id, doc.doc_date) as any[])
      ids.add(Number(child.id));
  const system = labUnitSystem();
  const allChanges = getMarkerHistory()
    .markers.flatMap((marker) => {
      const point = marker.points.find((p: any) => ids.has(p.doc_id) && !p.unit_mismatch);
      if (!point) return [];
      const prev = marker.points.filter((p: any) => p.date < point.date && !p.unit_mismatch).at(-1);
      return [
        {
          key: String(marker.key),
          name: String(marker.name),
          current: labValueText(marker.name, point.value, marker.unit, system),
          previous: prev ? labValueText(marker.name, prev.value, marker.unit, system) : null,
          previousDate: prev ? String(prev.date) : null,
          flagged: ["high", "low", "abnormal"].includes(String(point.flag).toLowerCase()),
        },
      ];
    })
    .sort((a, b) => {
      const flagDiff = Number(b.flagged) - Number(a.flagged);
      if (flagDiff !== 0) return flagDiff;
      const aChanged = a.previous != null && a.current !== a.previous ? 1 : 0;
      const bChanged = b.previous != null && b.current !== b.previous ? 1 : 0;
      return bChanged - aChanged;
    });

  const changedCount = allChanges.filter((c) => c.previous != null && c.current !== c.previous).length;
  const previousDate =
    allChanges
      .map((c) => c.previousDate)
      .filter((d): d is string => !!d)
      .sort()
      .at(-1) ?? null;

  const measurements = imagingMeasurements(study);
  const keys = new Set(allChanges.map((c) => c.key));
  const active = confirmed
    ? listActiveDirectives().filter(
        (d) =>
          directiveMarkerKeys(d.marker).some((k) => keys.has(k)) ||
          (study ? imagingDirectivesMatch(doc, study, measurements, d) : false)
      )
    : [];
  const guides: ClientHealthResultArrival["guides"] = [];
  const seenGuideIds = new Set<number>();
  for (const d of active) {
    const id = Number(d.id);
    if (seenGuideIds.has(id)) continue;
    seenGuideIds.add(id);
    guides.push({
      id,
      domain: String(d.domain || "watch"),
      marker: d.marker == null ? null : String(d.marker),
      text: excerpt(d.directive),
    });
    if (guides.length >= 6) break;
  }

  const recommendations: ClientHealthResultArrival["recommendations"] = study && Array.isArray(study.recommendations)
    ? study.recommendations
        .filter((r: any) => r && r.source !== "image_ai" && typeof r.recommendation_text === "string" && r.recommendation_text.trim())
        .slice(0, 6)
        .map((r: any) => ({
          id: r.id ? String(r.id) : null,
          text: excerpt(r.recommendation_text),
          timeframe: r.timeframe ? String(r.timeframe).trim() || null : null,
          action: r.action ? excerpt(r.action, 200) || null : null,
          status: String(r.status || "unknown"),
        }))
    : [];

  const findingProse =
    study && Array.isArray(study.findings)
      ? study.findings
          .filter((f: any) => f && !f.quarantined && f.source !== "image_ai" && typeof f.finding_text === "string")
          .map((f: any) => f.finding_text.trim())
          .filter(Boolean)
          .join(" ")
      : "";

  const impression = study ? excerpt(study.report?.impression, 600) || null : null;
  const findings = study ? excerpt(study.report?.findings || findingProse, 600) || null : null;

  const dexa = String(doc.kind).toLowerCase() === "dexa" ? compareDexaScans(Number(doc.id)) : null;

  return {
    id: Number(doc.id),
    kind: String(doc.kind || "other"),
    date: doc.doc_date == null ? null : String(doc.doc_date),
    // When Cairn read it (the upload day for a record from before arrivals), so a surface can fold an old result.
    processedOn: localDayOfStamp(candidate.processed_at || candidate.created_at) || null,
    title: excerpt(study?.study?.procedure) || healthDocumentKindLabel(doc.kind),
    summary: study ? excerpt(study.report?.impression || study.report?.findings) : excerpt(doc.summary),
    imaging: !!study,
    confirmed,
    impression,
    findings,
    measurements,
    previousStudy: priorStudy(doc),
    clinicianNote: resolveClinicianNote(doc, !!study),
    comparison: excerpt(study?.report?.comparison),
    changes: allChanges.slice(0, 6),
    changedCount,
    previousDate,
    more: Math.max(0, allChanges.length - 6),
    guides,
    recommendations,
    dexaCompare: dexa?.available ? dexa : null,
    question: visitQuestionsRead({ refresh: false }).questions[0]?.text ?? null,
    recheck: evidenceWantedRead().item?.line ?? null,
  };
}
