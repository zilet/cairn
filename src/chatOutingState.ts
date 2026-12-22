/**
 * What a reply says IS so about something they plan to do ("the ski trip is on", "your ski
 * days are now Tuesday to Thursday", "the ski days are off"), read against the row itself.
 * chatGrounding.ts asks it when nothing landed this turn: a plan on file vouches only for
 * what the plan says, which for a maybe is never that it is certain.
 */
import type { PlannedActivity } from "./contracts/planned-activity.js";
import { addDaysISO } from "./lib/dates.js";
import { crossTrainingDays } from "./repo/cross-training-day.js";
import { nearRangeWords } from "./repo/display-words.js";
import { activityLoadFamily } from "./repo/endurance-sports.js";
import { getPlannedActivityRow, maybeWords, plannedActivities, plannedFamily, plannedName } from "./repo/planned-activity.js";
import { isoDow } from "./repo/profile.js";
import { localDateISO } from "./repo/shared.js";
import { db } from "./db.js";

export const OUTING_NOUN =
  /\b(?:ski(?:ing|s)?|snowboard\w*|snowshoe\w*|hik(?:e|es|ing)|climb(?:ing|s)?|kayak\w*|canoe\w*|paddl\w*|canyoning|surf\w*|rid(?:e|es|ing)|bik(?:e|ing)|swim(?:s|ming)?|outing|planned\s+activit\w+)\b/i;

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAY = String.raw`(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?s?\b`;
const MONTH = String.raw`(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\.?`;
const DAY = String.raw`(?:${WEEKDAY}|${MONTH}\s+\d{1,2}\b|\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}|the\s+\d{1,2}(?:st|nd|rd|th)\b)`;

type Said = "off" | "certain" | "held" | "dated";
const IS = String.raw`(?:\b(?:is|are|has\s+been|have\s+been)|['’]s)\s+(?:(?:now|all|both|officially|definitely|back)\s+)*`;
const CLAUSE_ENDS = String.raw`(?=\s*(?:$|[.,;!:)—–]|(?:now|then|and|so|because)\b))`;
const STATES: ReadonlyArray<readonly [Said, RegExp]> = [
  ["off", new RegExp(String.raw`${IS}(?:cancell?ed\b|called\s+off\b|scrapped\b|off(?:${CLAUSE_ENDS}|(?=\s+(?:the|your)\s+(?:calendar|plan|schedule|table)\b))|not\s+(?:happening|going\s+ahead|on)\b)|\b(?:isn|aren)['’]t\s+(?:happening|going\s+ahead|on)\b`, "gi")],
  ["held", new RegExp(String.raw`${IS}(?:planned|pencill?ed(?:\s+in)?|booked|set|added|marked|down|in|on)\b[^.!?\n]{0,24}\b(?:calendar|plan|week|schedule|horizon)\b`, "gi")],
  ["held", new RegExp(String.raw`${IS}(?:planned|pencill?ed\s+in|booked|down)(?:\s+(?=(?:for\s+|on\s+|from\s+)?${DAY})|${CLAUSE_ENDS})`, "gi")],
  ["certain", new RegExp(String.raw`${IS}(?:confirmed\b|certain\b|definite\b|official\b|locked\s+in\b|settled\b|happening\b|going\s+ahead\b|a\s+go\b|set\b(?!\s+(?:up|aside|back|by|to)\b)|on${CLAUSE_ENDS})`, "gi")],
  ["dated", new RegExp(String.raw`${IS}(?:moved\s+to\s+|on\s+|from\s+|for\s+)?(?=${DAY})`, "gi")],
];

// Said under a condition, or as words for them to say: not a claim that it is so.
const NOT_SAID_AS_SO = /\b(?:if|unless|once|when|whenever|until|till|whether|in\s+case|as\s+soon\s+as|assuming|should|would|could|might|may|say|says|saying|tell\s+me|let\s+me\s+know|sounds\s+like|looks\s+like|want)\b/i;
const CONDITION_AFTER = /\b(?:if|unless|as\s+long\s+as|provided|depending|weather\s+permitting|maybe|tentative\w*)\b/i;
const QUOTED = /["“][^"”\n]{1,80}["”]|(?<![\w])['‘][^'’\n]{1,40}(?:['’]s\s+[^'’\n]{1,40})?['’](?!\w)/g;

interface OutingSaid {
  said: Said;
  /** Its own clause, from the verb on: where its dates are. */
  clause: string;
  conditional: boolean;
  now: boolean;
}

/** Every state one sentence asserts about an outing it names. */
export function outingStatesSaid(sentence: string): OutingSaid[] {
  const text = sentence.replace(QUOTED, " ");
  if (!OUTING_NOUN.test(text)) return [];
  const taken = new Set<number>();
  const out: OutingSaid[] = [];
  for (const [said, pattern] of STATES)
    for (const match of text.matchAll(pattern)) {
      const at = match.index ?? 0;
      if (taken.has(at)) continue;
      taken.add(at);
      const before = text.slice(0, at).split(/;|\bbut\b/i).at(-1)!;
      if (NOT_SAID_AS_SO.test(before)) continue;
      const rest = text.slice(at);
      const clause = rest.split(/[,;!?\n]|\.(?:\s|$)|\b(?:so|but|because|which|while)\b/i)[0];
      out.push({ said, clause, conditional: CONDITION_AFTER.test(rest), now: /^\S+\s+now\b/i.test(match[0].trim()) });
    }
  return out;
}

// ---------- the dates in the clause ----------

type DayTest = (date: string) => boolean;
interface DaysSaid {
  tests: DayTest[];
  /** "Tuesday to Thursday": the first and the last, not two days. */
  range: boolean;
}

function dayTest(word: string): DayTest {
  const text = word.toLowerCase();
  const month = MONTHS.findIndex((m) => new RegExp(String.raw`\b${m}`).test(text));
  const number = Number(/\d{1,2}/.exec(text)?.[0] ?? 0);
  if (number) return (date) => Number(date.slice(8)) === number && (month < 0 || Number(date.slice(5, 7)) === month + 1);
  const dow = WEEKDAYS.indexOf(text.slice(0, 3));
  return (date) => isoDow(date) === dow;
}

function daysIn(clause: string): DaysSaid {
  const found = [...clause.matchAll(new RegExp(DAY, "gi"))];
  const tests = found.map((m) => dayTest(m[0]));
  if (!found.length) return { tests, range: false };
  const after = clause.slice((found[0].index ?? 0) + found[0][0].length);
  // "Jan 20 – 22": the second end borrows the month.
  const short = /^\s*(?:to|through|until|till|[-–—])\s*(\d{1,2})\b/i.exec(after);
  if (short && found.length === 1) tests.push((date) => Number(date.slice(8)) === Number(short[1]));
  return { tests, range: tests.length === 2 && /^\s*(?:to|through|thru|until|till|[-–—])/i.test(after) };
}

function datesHold(days: DaysSaid, plan: PlannedActivity): boolean {
  if (!days.tests.length) return true;
  const windows = [{ start: plan.start_date, end: plan.end_date }, ...(plan.stay ? [plan.stay] : [])];
  return windows.some(({ start, end }) => {
    if (days.range) return days.tests[0](start) && days.tests[1](end);
    return days.tests.every((test) => {
      for (let date = start; date <= end; date = addDaysISO(date, 1)!) if (test(date)) return true;
      return false;
    });
  });
}

// ---------- the row ----------

const familyOf = (text: string) => activityLoadFamily(OUTING_NOUN.exec(text)?.[0]).family;

function onFile(text: string): PlannedActivity[] {
  const today = localDateISO();
  const family = familyOf(text);
  return plannedActivities(today, addDaysISO(today, 400) ?? today, today).filter((p) => plannedFamily(p) === family);
}

function calledOffLately(text: string): boolean {
  const family = familyOf(text);
  const rows = db.prepare(`SELECT sport FROM planned_activities WHERE cancelled_on IS NOT NULL AND end_date >= ?`).all(localDateISO()) as Array<{ sport: string }>;
  return rows.some((row) => plannedFamily(row) === family);
}

/** A weekday they usually do it on holds its own days: "your Saturday ride is on". */
function usualHolds(text: string, days: DaysSaid): boolean {
  const usual = crossTrainingDays().filter((day) => day.sport_family === familyOf(text) || activityLoadFamily(day.sport_family).family === familyOf(text));
  const on = (test: DayTest) => usual.some((day) => test(addDaysISO("2023-01-01", day.dow)!));
  return usual.length > 0 && (days.tests.length ? days.tests.every(on) : true);
}

/** Is every state this sentence asserts what the record says? With none asserted, nothing is wrong. */
export function outingStateHolds(text: string): boolean {
  try {
    const plans = onFile(text);
    return outingStatesSaid(text).every(({ said, clause, conditional }) => {
      const days = daysIn(clause);
      if (said === "off") return !plans.length && calledOffLately(text);
      if (plans.some((p) => datesHold(days, p) && (said !== "certain" || p.firm || conditional))) return true;
      // Their usual day of it, when the sentence is not about the planned one.
      return (!plans.length || days.tests.length > 0) && usualHolds(text, days);
    });
  } catch {
    return false;
  }
}

/** How the plan it speaks of really stands, for the sentence that replaces a wrong one. */
export function outingAsItStands(text: string): string | null {
  try {
    const today = localDateISO();
    const plan = onFile(text)[0];
    const row = plan && getPlannedActivityRow(plan.id);
    if (!plan || !row) return null;
    const when = plan.start_date === plan.end_date ? nearRangeWords(plan.start_date, plan.end_date, today).split(" – ")[0] : nearRangeWords(plan.start_date, plan.end_date, today);
    return plan.firm
      ? `I still have it as you said it: ${plannedName(row)}, ${when}. Tell me what changes and I'll change it.`
      : `I still have it as a maybe: ${plannedName(row)}, ${when}, ${maybeWords(plan.maybe_reason)}. Tell me it's on, it's off or the new dates, and I'll change it.`;
  } catch {
    return null;
  }
}
