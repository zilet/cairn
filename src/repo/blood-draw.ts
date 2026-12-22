// A blood draw the athlete told Cairn about, and the wait for its results.
//
// Stored as a life event on the timeline (`context_events`, meta.blood_draw) that is already
// over: it was done when they said so, so it claims no part of any day and never reads as a
// commitment or a load. They can see it, and take it off, in You → Life. While results are
// awaited the checkup reads stop offering the draw that already happened.
import { addDaysISO, daysBetweenISO } from "../lib/dates.js";
import { pickDayVariant } from "./brain/day-read-rules.js";
import { BLOOD_DRAW_AWAIT_DAYS, statedBloodDraw } from "./blood-draw-words.js";
import { dateWords } from "./display-words.js";
import { isDoctorLoopSignal } from "./doctor-loop-items.js";
import { addContextEvent, listContextEvents } from "./health.js";
import { labDraws } from "./lab-draws.js";
import { localDateISO } from "./shared.js";

export interface AwaitedBloodResults {
  event_id: number;
  /** The day the blood was drawn. */
  drawn_on: string;
  /** They named a stretch ("last week"), not a day: `drawn_on` is its middle. */
  approximate: boolean;
  /** One calm sentence for the checkup surfaces. */
  line: string;
}

const AWAITED_LINES: ReadonlyArray<(day: string) => string> = [
  (day) => `Your blood was drawn ${day}; the results are on their way.`,
  (day) => `You had blood drawn ${day}; results are awaited.`,
  (day) => `Blood drawn ${day}, results awaited.`,
];

function statedDraws(): any[] {
  try {
    return (listContextEvents() as any[]).filter((event) => event?.meta?.blood_draw === true && !event.archived);
  } catch {
    return [];
  }
}

const bloodworkSince = (day: string, asOf: string) =>
  labDraws({ through: asOf, today: asOf }).some((row) => row.kind === "bloodwork" && row.date >= day);

/** Remember the draw this message states; the new event, or null when it states none (or a known one). */
export function rememberStatedBloodDraw(message: unknown, today: string = localDateISO()): any | null {
  const draw = statedBloodDraw(message, today);
  if (!draw) return null;
  if (statedDraws().some((event) => event.start_date <= draw.to && (event.end_date ?? event.start_date) >= draw.from))
    return null;
  // "Last week" beside a panel from last week is that panel's draw: nothing is awaited.
  if (draw.approximate && bloodworkSince(draw.from, today)) return null;
  return addContextEvent({
    kind: "life_event",
    title: "Blood draw",
    start_date: draw.from,
    end_date: draw.to,
    // Over from its first day, so it is active on none of them.
    resolved_at: draw.from,
    meta: { blood_draw: true, ...(draw.approximate ? { approximate: true } : {}) },
  });
}

/** The newest stated draw whose results have not arrived, within BLOOD_DRAW_AWAIT_DAYS; else null. */
export function awaitedBloodResults(asOf: string = localDateISO()): AwaitedBloodResults | null {
  const since = addDaysISO(asOf, -BLOOD_DRAW_AWAIT_DAYS) ?? asOf;
  const endOf = (event: any) => String(event.end_date ?? event.start_date);
  const draw = statedDraws()
    .filter((event) => endOf(event) >= since && event.start_date <= asOf)
    .sort((a, b) => endOf(b).localeCompare(endOf(a)) || Number(b.id) - Number(a.id))[0];
  if (!draw || bloodworkSince(String(draw.start_date), asOf)) return null;
  const from = String(draw.start_date);
  const approximate = draw.meta?.approximate === true;
  // An approximate draw is said by the middle of its stretch, and always as "around".
  const drawnOn = approximate ? (addDaysISO(from, Math.floor((daysBetweenISO(endOf(draw), from) ?? 0) / 2)) ?? from) : from;
  const day = approximate
    ? `around ${dateWords(drawnOn, asOf)}`
    : drawnOn === asOf
      ? "today"
      : drawnOn === addDaysISO(asOf, -1)
        ? "yesterday"
        : `on ${dateWords(drawnOn, asOf)}`;
  return {
    event_id: Number(draw.id),
    drawn_on: drawnOn,
    approximate,
    line: pickDayVariant(AWAITED_LINES, asOf, "blood-draw:awaited")(day),
  };
}

/** The same question for a raw attention-schedule row (a doctor-loop signal). */
export function signalCoveredByAwaitedDraw(
  entry: { signal_key?: unknown; reason?: unknown; next_due?: unknown },
  asOf: string
): boolean {
  const key = String(entry.signal_key ?? "");
  if (!isDoctorLoopSignal(key) || key.startsWith("dexa:")) return false;
  const review = key.startsWith("review-followup:");
  return coveredByAwaitedDraw(
    { kind: review ? "review" : "lab", label: `${key} ${review ? String(entry.reason ?? "") : ""}`.replace(/[-:_]+/g, " "), next_due: entry.next_due },
    asOf
  );
}

// A follow-up that far off is another draw, not this one.
const COVERED_AHEAD_DAYS = 45;

/** Is this follow-up the draw that already happened (a blood recheck due now or soon)? */
export function coveredByAwaitedDraw(
  item: { kind?: unknown; label?: unknown; next_due?: unknown; markers?: unknown },
  asOf: string
): boolean {
  const label = String(item.label ?? "");
  // A review follow-up naming lab markers is a draw too; a blood PRESSURE reading is not.
  const named = /\b(?:blood\w*|labs?|draw|panel|retest)\b/i.test(label) || (Array.isArray(item.markers) && item.markers.length > 0);
  const blood = !/\bpressure\b/i.test(label) && (item.kind === "lab" || (item.kind === "review" && named));
  const until = addDaysISO(asOf, COVERED_AHEAD_DAYS) ?? asOf;
  return blood && !!item.next_due && String(item.next_due) <= until;
}
