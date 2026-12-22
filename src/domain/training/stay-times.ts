/**
 * When a stay begins and ends within its day, in their words. A day they leave by noon is
 * a day at home: it keeps its own lift and the equipment they have there. Unstated stays
 * unstated, and the day stays a day away.
 */
import { addDaysISO } from "../../lib/dates.js";
import type { PlannedActivityRow } from "../../repo/planned-activity.js";

const PARTS = ["morning", "noon", "afternoon", "evening"] as const;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "morning", "noon", "afternoon", "evening" or "HH:MM"; null for anything else. */
export function stayTime(value: unknown): string | null {
  const said = String(value ?? "").trim().toLowerCase();
  return PARTS.find((part) => part === said) ?? (CLOCK.test(said) ? said : null);
}

const ARRIVE = /\b(?:arriv\w*|get(?:ting)?\s+(?:in|there)|check(?:ing)?[- ]?in|driv\w+\s+up)\b/i;
const LEAVE = /\b(?:leav\w*|head(?:ing)?\s+(?:home|back)|check(?:ing)?[- ]?out|driv\w+\s+(?:home|back)|(?:back|home)\s+(?:on|by))\b/i;
const WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:noon|midday)\b/i, "noon"],
  [/\b(?:afternoon|after\s+lunch)\b/i, "afternoon"],
  [/\b(?:evening|night|after\s+(?:work|dinner))\b/i, "evening"],
  [/\b(?:morning|breakfast|first\s+thing)\b/i, "morning"],
];

/** The hour of the clause that names it: only an am, a pm or a 24-hour time is one. */
function clockIn(clause: string): string | null {
  const half = /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(am|pm|a\.m|p\.m)\b/i.exec(clause);
  if (half) return `${String((Number(half[1]) % 12) + (/^p/i.test(half[3]) ? 12 : 0)).padStart(2, "0")}:${half[2] ?? "00"}`;
  const full = /\b([01]\d|2[0-3]):([0-5]\d)\b/.exec(clause);
  return full ? full[0] : null;
}

function timeAfter(verb: RegExp, other: RegExp, words: string): string | null {
  const at = verb.exec(words);
  if (!at) return null;
  // Their own clause: to the next stop, or to the other end of the stay.
  let clause = words.slice(at.index + at[0].length).split(/[,;.!?](?!\d|m\b)/)[0].slice(0, 60);
  const next = other.exec(clause);
  if (next) clause = clause.slice(0, next.index);
  const clock = clockIn(clause);
  if (clock) return clock;
  const parts = WORDS.filter(([word]) => word.test(clause)).map(([, part]) => part);
  return parts.length === 1 ? parts[0] : null;
}

/** What they said about it, or null for each end they said nothing of. */
export function stayTimesSaid(words: string | null | undefined): { arrives: string | null; leaves: string | null } {
  const said = String(words ?? "");
  return { arrives: timeAfter(ARRIVE, LEAVE, said), leaves: timeAfter(LEAVE, ARRIVE, said) };
}

/** " in the morning", " around noon", " at 14:00". */
export function stayTimeWords(time: string | null | undefined): string {
  if (!time) return "";
  if (time === "noon") return " around noon";
  return CLOCK.test(time) ? ` at ${time}` : ` in the ${time}`;
}

const byNoon = (time: string | null): boolean => time === "morning" || time === "noon" || (!!time && CLOCK.test(time) && time <= "12:00");

/** The last day they train away: the day before a leaving day that starts and ends at home. */
export function lastDayAway(row: Pick<PlannedActivityRow, "stay_start" | "stay_end" | "end_date" | "stay_leaves">): string | null {
  const { stay_start: from, stay_end: to } = row;
  if (!from || !to) return null;
  return byNoon(row.stay_leaves) && to > row.end_date && to > from ? addDaysISO(to, -1)! : to;
}
