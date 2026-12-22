// A blood draw the athlete told Cairn about, and the wait for its results.
//
// Stored as a life event on the timeline (`context_events`, meta.blood_draw) that is already
// over: it was done when they said so, so it claims no part of any day and never reads as a
// commitment or a load. They can see it, and take it off, in You → Life. While results are
// awaited the checkup reads stop offering the draw that already happened.
import { addDaysISO } from "../lib/dates.js";
import { pickDayVariant } from "./brain/day-read-rules.js";
import { BLOOD_DRAW_AWAIT_DAYS, statedBloodDraw } from "./blood-draw-words.js";
import { dateWords } from "./display-words.js";
import { addContextEvent, listContextEvents } from "./health.js";
import { labDraws } from "./lab-draws.js";
import { localDateISO } from "./shared.js";

export interface AwaitedBloodResults {
  event_id: number;
  /** The day the blood was drawn. */
  drawn_on: string;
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

/** Remember the draw this message states; the new event, or null when it states none (or a known one). */
export function rememberStatedBloodDraw(message: unknown, today: string = localDateISO()): any | null {
  const day = statedBloodDraw(message, today);
  if (!day || statedDraws().some((event) => event.start_date === day)) return null;
  return addContextEvent({
    kind: "life_event",
    title: "Blood draw",
    start_date: day,
    end_date: day,
    resolved_at: day,
    meta: { blood_draw: true },
  });
}

/** The newest stated draw whose results have not arrived, within BLOOD_DRAW_AWAIT_DAYS; else null. */
export function awaitedBloodResults(asOf: string = localDateISO()): AwaitedBloodResults | null {
  const since = addDaysISO(asOf, -BLOOD_DRAW_AWAIT_DAYS) ?? asOf;
  const draw = statedDraws()
    .filter((event) => event.start_date >= since && event.start_date <= asOf)
    .sort((a, b) => String(b.start_date).localeCompare(String(a.start_date)) || Number(b.id) - Number(a.id))[0];
  if (!draw) return null;
  const drawnOn = String(draw.start_date);
  if (labDraws({ through: asOf, today: asOf }).some((row) => row.kind === "bloodwork" && row.date >= drawnOn)) return null;
  const day = drawnOn === asOf ? "today" : drawnOn === addDaysISO(asOf, -1) ? "yesterday" : `on ${dateWords(drawnOn, asOf)}`;
  return {
    event_id: Number(draw.id),
    drawn_on: drawnOn,
    line: pickDayVariant(AWAITED_LINES, asOf, "blood-draw:awaited")(day),
  };
}

// A follow-up that far off is another draw, not this one.
const COVERED_AHEAD_DAYS = 45;

/** Is this follow-up the draw that already happened (a blood recheck due now or soon)? */
export function coveredByAwaitedDraw(
  item: { kind?: unknown; label?: unknown; next_due?: unknown },
  asOf: string
): boolean {
  const blood = item.kind === "lab" || (item.kind === "review" && /\b(?:blood\w*|labs?|draw|panel|retest)\b/i.test(String(item.label ?? "")));
  const until = addDaysISO(asOf, COVERED_AHEAD_DAYS) ?? asOf;
  return blood && !!item.next_due && String(item.next_due) <= until;
}
