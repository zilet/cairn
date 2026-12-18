// A read over the original document and existing clinical projections. Arrival time
// and result date answer different questions, especially for an imported history.
import type { ClientHealthResultArrival } from "../../contracts/health-records.js";
import { db } from "../../db.js";
import { healthDocumentKindLabel } from "../../healthDocumentKinds.js";
import { getHealthDocument, getMarkerHistory, isCurrentHealthDocRow } from "../../repo/health.js";
import { directiveMarkerKeys, listActiveDirectives } from "../../repo/directives-read.js";
import { labValueText } from "../../repo/lab-display.js";
import { labUnitSystem } from "../../repo/settings.js";
import { clipText, localDateISO, localDayOfStamp } from "../../repo/shared.js";
import { visitQuestionsRead } from "./visit-questions.js";
import { evidenceWantedRead } from "./evidence-wanted.js";

const excerpt = (v: unknown) =>
  typeof v === "string" ? clipText(v, 280, { collapseWhitespace: true, wordBoundary: true }) : "";

function priorStudy(doc: any) {
  const imaging = doc.parsed?.imaging_study;
  if (!imaging || !doc.doc_date) return null;
  const rows = db
    .prepare(
      "SELECT id,kind,doc_date,parsed_json FROM health_documents WHERE kind='imaging' AND doc_date < ? ORDER BY doc_date DESC,id DESC"
    )
    .all(doc.doc_date);
  const known = (v: unknown) => typeof v === "string" && !["", "unknown", "other"].includes(v.trim().toLowerCase());
  const same = (a: unknown, b: unknown) =>
    known(a) && known(b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  for (const row of rows) {
    if (!isCurrentHealthDocRow(row)) continue;
    const prior = getHealthDocument(Number(row.id))?.parsed?.imaging_study;
    if (!prior) continue;
    const side = imaging.anatomy?.laterality;
    if (known(side) && known(prior.anatomy?.laterality) && side !== prior.anatomy.laterality) continue;
    if (
      same(imaging.study?.procedure, prior.study?.procedure) ||
      (same(imaging.study?.modality, prior.study?.modality) &&
        same(imaging.anatomy?.body_region, prior.anatomy?.body_region))
    ) {
      return { id: Number(row.id), date: String(row.doc_date) };
    }
  }
  return null;
}

export function healthResultArrival(
  todayOnly = false,
  documentId: number | null = null
): ClientHealthResultArrival | null {
  const today = localDateISO();
  const rows = db
    .prepare(`SELECT d.id,d.kind,CASE WHEN d.kind='imaging' THEN d.parsed_json END AS parsed_json,a.processed_at
    FROM health_documents d LEFT JOIN health_document_arrivals a ON d.id=a.document_id
    WHERE COALESCE(d.enrichment_status,'done')='done' AND (d.parsed_json IS NOT NULL OR d.summary IS NOT NULL)
    AND (? IS NULL OR d.id=?) AND (?=0 OR a.processed_at >= datetime('now','-2 days'))
    ORDER BY COALESCE(a.processed_at,d.created_at) DESC,d.doc_date DESC,d.id DESC`)
    .all(documentId, documentId, Number(todayOnly));
  const candidate = rows.find(
    (row) => (!todayOnly || localDayOfStamp(row.processed_at) === today) && isCurrentHealthDocRow(row)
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
      .all(doc.id, doc.doc_date))
      ids.add(Number(child.id));
  const system = labUnitSystem();
  const changes = getMarkerHistory()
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
    .sort((a, b) => Number(b.flagged) - Number(a.flagged));
  const keys = new Set(changes.map((c) => c.key));
  const active = confirmed
    ? listActiveDirectives().filter((d) => directiveMarkerKeys(d.marker).some((k) => keys.has(k)))
    : [];
  const guideByDomain = new Map<string, string>();
  for (const d of active) if (!guideByDomain.has(d.domain)) guideByDomain.set(d.domain, excerpt(d.directive));
  const source = doc.source_doc_id && study ? getHealthDocument(doc.source_doc_id) : null;
  const note = source && ["visit_note", "after_visit_summary", "procedure_note"].includes(source.kind) ? source : null;
  return {
    id: Number(doc.id),
    date: doc.doc_date == null ? null : String(doc.doc_date),
    title: excerpt(study?.study?.procedure) || healthDocumentKindLabel(doc.kind),
    summary: study ? excerpt(study.report?.impression || study.report?.findings) : excerpt(doc.summary),
    imaging: !!study,
    confirmed,
    previousStudy: priorStudy(doc),
    clinicianNote: note ? { id: Number(note.id), text: excerpt(note.summary) } : null,
    comparison: excerpt(study?.report?.comparison),
    changes: changes.slice(0, 6),
    more: Math.max(0, changes.length - 6),
    guides: [...guideByDomain.values()],
    question: visitQuestionsRead({ refresh: false }).questions[0]?.text ?? null,
    recheck: evidenceWantedRead().item?.line ?? null,
  };
}
