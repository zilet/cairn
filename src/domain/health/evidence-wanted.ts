// Evidence wanted — the ONE piece of evidence the team would find most useful right now,
// as a single calm line, or nothing.
//
// Pull, never push: the read waits on the page that asks for it; nothing here notifies,
// schedules or counts. At most one item, so an athlete with three overdue rechecks reads
// one sentence, never a list of debts. Absence is neutral — no item is the common answer.
//
// It reads the signals Cairn already keeps, in this order, and takes the first that fires:
//   1. an overdue doctor-loop follow-up (`doctorLoopRead`, one item per panel already,
//      soonest-due first) — the recheck cadence the attention engine keeps;
//   2. a body-composition directive whose scan has aged while the weight moved
//      (`rescan_reason`, annotateDirectiveFreshness in src/repo/propagation.ts);
//   3. a reading outside the lab's range (labRangeRead) or off-optimal (trusted band only,
//      optimalTrustworthy) past the window where its own kind of marker still describes
//      the person (`readingPastValidity`, src/repo/marker-validity.ts) —
//      never a genetic marker, which never ages out.
//
// Informational, never medical advice: a fresh reading would sharpen the picture, and
// nothing waits on it.

import type { ClientEvidenceWanted, ClientEvidenceWantedRead } from "../../contracts/health-records.js";
import { optimalTrustworthy } from "../../repo/optimal-trust.js";
import { formatReportDate } from "../../reportDates.js";
import { awaitedBloodResults, coveredByAwaitedDraw } from "../../repo/blood-draw.js";
import { listDirectives } from "../../repo/directives.js";
import { doctorLoopRead } from "../../repo/doctor-loop.js";
import type { DoctorLoopItem } from "../../repo/doctor-loop-items.js";
import { markerValidityClass, readingAgeDays, readingPastValidity } from "../../repo/marker-validity.js";
import { labRangeRead } from "../../repo/lab-range.js";
import { markerGroupRank } from "../../repo/propagation-data.js";
import { annotateDirectiveFreshness, prioritizeMarkers } from "../../repo/propagation.js";
import { localDateISO } from "../../repo/shared.js";
import { spokenMarkerName } from "../../repo/loop-speech.js";
import { isoDate } from "../../lib/dates.js";

export type EvidenceWanted = ClientEvidenceWanted;
export type EvidenceWantedRead = ClientEvidenceWantedRead;

export const EVIDENCE_WANTED_FRAME =
  "One piece of evidence the team would find useful, whenever it suits you. Nothing waits on it. Informational, not medical advice.";

// The calendar day a stored date or timestamp names, validated.
const dayOf = (value: unknown): string | null => isoDate(String(value ?? "").slice(0, 10));

function lastOne(date: string | null): string {
  return date ? ` — the last one is from ${formatReportDate(date)}` : "";
}

function fromLoop(item: DoctorLoopItem): EvidenceWanted {
  const since = dayOf(item.latest_evidence?.date);
  if (item.kind === "dexa") {
    return {
      key: item.key,
      kind: "rescan",
      label: "Body composition scan",
      line: `When it suits you, a repeat body-composition scan would help the team${lastOne(since)}.`,
      since,
    };
  }
  if (item.kind === "review") {
    return {
      key: item.key,
      kind: "recheck",
      label: item.label,
      line: `When it suits you, the follow-up your last review named (${item.label}) would help the team.`,
      since,
    };
  }
  return {
    key: item.key,
    kind: "recheck",
    label: item.label,
    // "a recheck of hemoglobin and iron": the label may be a list, so it never takes a
    // singular noun after it, and its plain nouns read lower case mid-sentence.
    line: `When it suits you, a recheck of ${spokenMarkerName(item.label)} would help the team${lastOne(since)}.`,
    since,
  };
}

function overdueLoopItem(asOf: string, awaiting: boolean): DoctorLoopItem | null {
  try {
    // Already one item per real follow-up, soonest-due first.
    return doctorLoopRead({ asOf }).attention.find((item) => item.due && !(awaiting && coveredByAwaitedDraw(item, asOf))) ?? null;
  } catch {
    return null;
  }
}

function staleScan(): EvidenceWanted | null {
  try {
    const d = (annotateDirectiveFreshness(listDirectives() as any[]) as any[]).find(
      (x) => x?.stale_measurement && x?.rescan_reason
    );
    if (!d) return null;
    const since = dayOf(d.trigger_date);
    return {
      key: `rescan:${String(d.marker ?? "body-composition")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")}`,
      kind: "rescan",
      label: "Body composition scan",
      line: "When it suits you, a fresh body-composition scan would help the team — your weight has moved since the last one.",
      since,
    };
  } catch {
    return null;
  }
}

function agedFinding(asOf: string): EvidenceWanted | null {
  try {
    const markers = ((prioritizeMarkers() as any)?.markers ?? []) as any[];
    const aged = markers
      .filter((m) => {
        const name = String(m?.name ?? "");
        // Out of range per the LAB — the one rule (src/repo/lab-range.ts).
        const flagged = labRangeRead(m).state === "out";
        // Off-optimal counts only where the band is trustworthy for this marker — the same
        // guard the Records marks and the packet apply, so the three reads never disagree.
        const offOptimal = m?.in_optimal === false && optimalTrustworthy(name, m?.latest?.value);
        if (!name || !(flagged || offOptimal)) return false;
        if (markerValidityClass(name) === "genetic") return false;
        return readingPastValidity(name, readingAgeDays(dayOf(m?.latest?.date), asOf));
      })
      .sort(
        (a, b) =>
          markerGroupRank(String(a?.group ?? "other")) - markerGroupRank(String(b?.group ?? "other")) ||
          String(a?.name).localeCompare(String(b?.name))
      );
    const m = aged[0];
    if (!m) return null;
    const name = String(m.name);
    const since = dayOf(m?.latest?.date);
    return {
      key: `aging:${String(m.key ?? name).toLowerCase()}`,
      kind: "recheck",
      label: name,
      line: `When it suits you, a fresh ${spokenMarkerName(name)} reading would help the team${lastOne(since)}.`,
      since,
    };
  } catch {
    return null;
  }
}

/** At most one calm line; null when nothing is overdue. Read-only. */
export function evidenceWantedRead(opts: { asOf?: string } = {}): EvidenceWantedRead {
  const asOf = dayOf(opts.asOf) ?? localDateISO();
  // Blood already drawn is evidence on its way: no recheck of it is asked for.
  const awaiting = awaitedBloodResults(asOf) != null;
  const loop = overdueLoopItem(asOf, awaiting);
  const item = loop ? fromLoop(loop) : (staleScan() ?? (awaiting ? null : agedFinding(asOf)));
  return { as_of: asOf, item, frame: EVIDENCE_WANTED_FRAME };
}
