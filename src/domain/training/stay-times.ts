/**
 * When a stay begins and ends within its day, in their words. A day they leave by noon is
 * a day at home: it keeps its own lift and the equipment they have there. Unstated stays
 * unstated, and the day stays a day away.
 */
import { addDaysISO } from "../../lib/dates.js";
import { DAY_SAID, daysSaid } from "../../lib/said-days.js";
import type { PlannedActivityRow } from "../../repo/planned-activity.js";

const PARTS = ["morning", "noon", "afternoon", "evening"] as const;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "morning", "noon", "afternoon", "evening" or "HH:MM"; null for anything else. */
export function stayTime(value: unknown): string | null {
  const said = String(value ?? "").trim().toLowerCase();
  return PARTS.find((part) => part === said) ?? (CLOCK.test(said) ? said : null);
}

const ARRIVE = /\b(?:arriv\w*|get(?:ting)?\s+(?:in|there)|check(?:ing)?[- ]?in|driv\w+\s+up)\b/i;
const HOME = String.raw`(?:head|driv|fly|com|gett?|travel)\w*\s+(?:back|home)|(?:back|home)\s+(?:on|by|for|in\s+time|${DAY_SAID})`;
/** It ends the stay, whatever day it names or does not. */
const LEAVES_THERE = new RegExp(String.raw`\b(?:check(?:ing)?[- ]?out|leav(?:e|es|ing)\s+(?:there|for\s+home|to\s+(?:come|go|head)\s+home|the\s+(?:hotel|resort|lodge|cabin|mountains?|place))|(?:there|stay\w*)\s+(?:until|till|through)|${HOME})`, "i");
/** From home or from work: the way out, never the way back. */
const LEAVES_HOME = /\bleav(?:e|es|ing)\s+(?:home|work|the\s+(?:house|office)|here)\b/i;
const LEAVE = /\b(?:leav(?:e|es|ing)|departs?|departing|fly(?:ing)?\s+out)\b/i;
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

function timeIn(clause: string): string | null {
  const clock = clockIn(clause);
  if (clock) return clock;
  const parts = WORDS.filter(([word]) => word.test(clause)).map(([, part]) => part);
  return parts.length === 1 ? parts[0] : null;
}

/** What one end of the stay was said to be: sure of it, perhaps it, or a time that is something else's. */
interface EndSaid {
  sure: string[];
  perhaps: string[];
  other: boolean;
}

/** One clause for each thing they say; an "and" starts one only before its own verb. */
const CLAUSES = /[,;!?]+|\.(?!\d|m\b)|\b(?:then|but|and(?=\s+(?:(?:we|i)\s+)?(?:leav|head|driv|fly|com|gett?|check|arriv|depart|are|back)\w*))\b/i;

function endsSaid(words: string, stay: { start: string; end: string } | null): { arrives: EndSaid; leaves: EndSaid } {
  const arrives: EndSaid = { sure: [], perhaps: [], other: false };
  const leaves: EndSaid = { sure: [], perhaps: [], other: false };
  const pieces = words.split(CLAUSES);
  let at = 0;
  for (const clause of pieces) {
    at += clause.length;
    const asked = /^\s*\?/.test(words.slice(at));
    at += CLAUSES.exec(words.slice(at))?.[0].length ?? 0;
    const time = timeIn(clause);
    if (!time) continue;
    const days = daysSaid(clause).tests;
    const on = (date: string) => days.every((test) => test(date));
    const put = (end: EndSaid, sure: boolean) => (sure && !asked ? end.sure : end.perhaps).push(time);
    const [there, out] = [LEAVES_THERE.test(clause), LEAVES_HOME.test(clause)];
    if (there && !out) {
      if (!days.length || !stay || on(stay.end)) put(leaves, true);
      else leaves.other = true;
    } else if (out) leaves.other = true;
    else if (ARRIVE.test(clause)) {
      if (!days.length || !stay || on(stay.start)) put(arrives, true);
      else arrives.other = true;
    } else if (LEAVE.test(clause)) {
      if (days.length && stay && !on(stay.end)) leaves.other = true;
      else put(leaves, days.length > 0 && !!stay && !on(stay.start));
    }
  }
  return { arrives, leaves };
}

const settle = (end: EndSaid, modelled: string | null): string | null => {
  const sure = [...new Set(end.sure)];
  if (sure.length === 1 && !end.perhaps.some((time) => time !== sure[0])) return sure[0];
  if (sure.length > 1) return null;
  // Not plain whose time it is: only where the reading of the message agrees with the words.
  if (end.perhaps.length) return new Set(end.perhaps).size === 1 && end.perhaps[0] === modelled ? modelled : null;
  return end.other || sure.length ? null : modelled;
};

/**
 * When they arrive and leave, or null for an end nobody plainly said. `modelled` is the chat
 * model's reading, taken where their words say nothing about that end at all. A leaving time
 * is the end of the stay on the stay's last day, or where they say it is the way home.
 */
export function stayTimesSaid(
  words: string | null | undefined,
  stay: { start: string; end: string } | null = null,
  modelled: { arrives?: unknown; leaves?: unknown } | null = null
): { arrives: string | null; leaves: string | null } {
  const said = endsSaid(String(words ?? ""), stay);
  return { arrives: settle(said.arrives, stayTime(modelled?.arrives)), leaves: settle(said.leaves, stayTime(modelled?.leaves)) };
}

/** " in the morning", " around noon", " at 2 PM". */
export function stayTimeWords(time: string | null | undefined): string {
  if (!time) return "";
  if (time === "noon") return " around noon";
  const clock = CLOCK.exec(time);
  if (!clock) return ` in the ${time}`;
  const hour = Number(clock[1]);
  return ` at ${hour % 12 || 12}${clock[2] === "00" ? "" : `:${clock[2]}`} ${hour < 12 ? "AM" : "PM"}`;
}

const byNoon = (time: string | null): boolean => time === "morning" || time === "noon" || (!!time && CLOCK.test(time) && time <= "12:00");

/** The last day they train away: the day before a leaving day that starts and ends at home. */
export function lastDayAway(row: Pick<PlannedActivityRow, "stay_start" | "stay_end" | "end_date" | "stay_leaves">): string | null {
  const { stay_start: from, stay_end: to } = row;
  if (!from || !to) return null;
  return byNoon(row.stay_leaves) && to > row.end_date && to > from ? addDaysISO(to, -1)! : to;
}
