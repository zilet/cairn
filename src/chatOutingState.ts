/**
 * What a reply says about something they plan to do ("the ski trip is on", "your ski days are
 * now Tuesday to Thursday", "I've locked in your ski days"), held to the plan itself.
 *
 * A STATE is wrong only when a planned row it is about says otherwise. With no such row it is
 * their usual day, their own sport, somebody's event or advice, and none of those is touched:
 * a false rewrite of a true sentence is worse than a missed claim. An ACT ("I've moved …") is
 * wrong when nothing did it, and what landed vouches only for what it changed.
 */
import type { PlannedActivity } from "./contracts/planned-activity.js";
import { db } from "./db.js";
import { addDaysISO } from "./lib/dates.js";
import { DAY_SAID, type DaysSaid, daysSaid } from "./lib/said-days.js";
import { crossTrainingDays } from "./repo/cross-training-day.js";
import { nearRangeWords } from "./repo/display-words.js";
import { activityLoadFamily } from "./repo/endurance-sports.js";
import { getPlannedActivityRow, maybeWords, plannedActivities, plannedFamily, plannedName } from "./repo/planned-activity.js";
import { localDateISO } from "./repo/shared.js";

const NOUN = String.raw`(?:ski(?:ing|s)?|snowboard\w*|snowshoe\w*|hik(?:e|es|ing)|climb(?:ing|s)?|kayak\w*|canoe\w*|paddl\w*|canyoning|surf\w*|rid(?:e|es|ing)|bik(?:e|ing)|swim(?:s|ming)?|outing|planned\s+activit\w+)`;
export const OUTING_NOUN = new RegExp(String.raw`\b${NOUN}\b`, "i");
/** What makes it a plan of its own rather than the sport: "ski trip", "ski days". */
const TRIP = "(?:trip|days?|weeks?|weekend|holiday|vacation|getaway|outing|stay|plans?)";

type Said = "off" | "certain" | "dated";
const IS = String.raw`(?:\b(?:is|are|has\s+been|have\s+been)|['’]s)\s+(?:(?:now|all|both|officially|definitely|back)\s+)*`;
const ENDS = String.raw`(?=\s*(?:$|[.,;!:)—–]|(?:now|then|and|so|because)\b))`;
const CERTAIN = String.raw`(?:confirmed\b|certain\b(?!\s+to\b)|definite\b|official\b|firm\b|locked\s+in\b|settled\b|a\s+(?:go|definite|certainty|sure\s+thing|done\s+deal)\b)`;
const CALLED_OFF = String.raw`(?:cancell?ed\b|called\s+off\b|scrapped\b)`;
const CALENDAR = String.raw`(?:your|the)\s+(?:calendar|plan|schedule)\b`;
const MOVED_TO = String.raw`(?:moved|shifted|pushed(?:\s+back)?|rescheduled|changed)\s+(?:to|for)\s+`;
const STATES: ReadonlyArray<readonly [Said, RegExp]> = [
  ["off", new RegExp(String.raw`${IS}(?:${CALLED_OFF}|off(?:${ENDS}|(?=\s+${CALENDAR}))|not\s+(?:happening|going\s+ahead)\b)|\b(?:isn|aren)['’]t\s+(?:happening|going\s+ahead)\b`, "gi")],
  ["certain", new RegExp(String.raw`${IS}(?:${CERTAIN}|happening\b|going\s+ahead\b|set${ENDS}|on${ENDS})|\bno\s+longer\s+depends\b`, "gi")],
  ["dated", new RegExp(String.raw`${IS}(?:${MOVED_TO}|(?:set|planned|booked|down|on|from|for)\s+(?:for\s+|on\s+|from\s+)?)?(?=${DAY_SAID})`, "gi")],
  ["dated", new RegExp(String.raw`\b(?:now\s+)?(?:runs?|goes|go|starts?|begins?)\s+(?:now\s+)?(?:from\s+|on\s+)?(?=${DAY_SAID})`, "gi")],
];
// With no verb of its own: "Ski trip confirmed.", "Consider the ski trip confirmed."
const BARE: ReadonlyArray<readonly [Said, RegExp]> = [
  ["off", new RegExp(String.raw`(?<=\w)\s*[:—–-]?\s*${CALLED_OFF}${ENDS}`, "gi")],
  ["certain", new RegExp(String.raw`(?<=\w)\s*[:—–-]?\s*(?:confirmed|locked\s+in)${ENDS}`, "gi")],
  ["dated", new RegExp(String.raw`(?<=\w)\s*[:—–-]?\s*${MOVED_TO}(?=${DAY_SAID})`, "gi")],
];
const BARE_LEAD = /^[\s*_>"'“(]*(?:consider\s+)?(?:(?:your|the)\s+)?$/i;

// Said under a condition, by somebody else, or as words for them to say: not a claim that it is so.
const NOT_SAID_AS_SO =
  /\b(?:if|unless|once|when|whenever|until|till|whether|in\s+case|as\s+soon\s+as|assuming|should|would|could|might|may|says?|said|saying|told|tells?|mentioned|heard|let\s+me\s+know|sounds\s+like|looks\s+like|seems|hope|want|not|never|n['’]t)\b/i;
const HEDGED_AFTER = /\b(?:if|unless|as\s+long\s+as|provided|(?<!no\s+longer\s)depend(?:s|ing)\s+on|weather\s+permitting|maybe|tentative\w*|you\s+(?:said|say|told|mentioned)|i\s+take\s+it|by\s+the\s+sound)\b/i;
// Their usual day of it, and a run plan's own ride or swim.
const USUAL = /\b(?:usual|usually|as\s+always|always|every|each|regular|regularly|weekly|standing|normal|routine)\b/i;
const SESSION_WORD = /\b(?:long|easy|quality|tempo|recovery|endurance|interval|threshold|base|spin|zone)\b/i;
const NOT_NOW = /\b(?:today|tonight|tomorrow|this\s+\w+|for\s+now|yet)\b/i;
const QUOTED = /["“][^"”\n]{1,80}["”]|(?<![\w])['‘][^'’\n]{1,40}(?:['’]s\s+[^'’\n]{1,40})?['’](?!\w)/g;
// "Your lifts on the ski days are off": the days are where, not what.
const PLACED = /\b(?:on|for|from|of|with|during|before|after|around|over|between|near|into|to|by|about|since|no)\s+(?:(?:your|the|this|that|these|those|our)\s+)?(?:[\w'’-]+\s+){0,2}$/i;
const SUBJECT = new RegExp(String.raw`\b(${NOUN})(\s+${TRIP})?(\s+(?:at|in|to|with)\s+[\w'’ -]{1,30}?)?(\s+(?:on\s+)?${DAY_SAID})?$`, "i");

interface OutingSaid {
  said: Said;
  noun: string;
  /** Named as a plan of its own, or said to have just become so. */
  own: boolean;
  hedged: boolean;
  /** Its own words, from what it is about to the end of the clause: where its days are. */
  phrase: string;
}

/** Every state one sentence asserts of an outing it is about. */
function outingStatesSaid(sentence: string): OutingSaid[] {
  const text = sentence.replace(QUOTED, " ");
  if (!OUTING_NOUN.test(text)) return [];
  const taken = new Set<number>();
  const out: OutingSaid[] = [];
  const add = (said: Said, at: number, bare: boolean) => {
    if (taken.has(at)) return;
    const left = text.slice(0, at).trimEnd();
    const subject = SUBJECT.exec(left);
    if (!subject) return;
    const lead = left.slice(0, subject.index);
    if (bare && !BARE_LEAD.test(lead.split(/[,;:.!—–]/).at(-1)!)) return;
    if (PLACED.test(lead) || NOT_SAID_AS_SO.test(lead.split(/;|\bbut\b/i).at(-1)!)) return;
    taken.add(at);
    const rest = text.slice(at);
    const clause = rest.split(/[,;!?\n]|\.(?:\s|$)|\b(?:so|but|because|which|while)\b/i)[0];
    const named = /(?:[\w'’-]+\s+){0,3}$/.exec(lead)?.[0] ?? "";
    out.push({ said, noun: subject[1], own: !!subject[2] || /\bnow\b/i.test(clause), hedged: HEDGED_AFTER.test(rest), phrase: `${named}${subject[0]} ${clause}` });
  };
  for (const [said, pattern] of STATES) for (const match of text.matchAll(pattern)) add(said, match.index ?? 0, false);
  for (const [said, pattern] of BARE) for (const match of text.matchAll(pattern)) add(said, match.index ?? 0, true);
  return out;
}

/** Does it say how an outing stands? Only the shape; whether it is wrong is `outingContradicted`. */
export const saysOutingState = (text: string): boolean => outingStatesSaid(text).length > 0;

// ---------- the record ----------

const familyOf = (noun: string | undefined) => activityLoadFamily(noun).family;
const familyIn = (text: string) => familyOf(OUTING_NOUN.exec(text)?.[0]);

function onFile(family: string): PlannedActivity[] {
  const today = localDateISO();
  return plannedActivities(today, addDaysISO(today, 400) ?? today, today).filter((p) => plannedFamily(p) === family);
}

function calledOffLately(family: string): boolean {
  const rows = db.prepare(`SELECT sport FROM planned_activities WHERE cancelled_on IS NOT NULL AND end_date >= ?`).all(localDateISO()) as Array<{ sport: string }>;
  return rows.some((row) => plannedFamily(row) === family);
}

function within(start: string, end: string, days: DaysSaid): boolean {
  return days.tests.every((test) => {
    for (let date = start; date <= end; date = addDaysISO(date, 1)!) if (test(date)) return true;
    return false;
  });
}

function daysHold(days: DaysSaid, plan: PlannedActivity): boolean {
  if (plan.shape === "loose") return true;
  const starts = [plan.start_date, plan.stay?.start, localDateISO()].filter((d): d is string => !!d && d >= (plan.stay?.start ?? plan.start_date));
  const ends = [plan.end_date, plan.stay?.end].filter((d): d is string => !!d);
  if (days.range) return starts.some(days.tests[0]) && ends.some(days.tests[1]);
  return within(plan.stay?.start ?? plan.start_date, plan.stay?.end ?? plan.end_date, days);
}

const usualDays = (family: string) =>
  crossTrainingDays().filter((day) => day.sport_family === family || familyOf(day.sport_family) === family);

/** A weekday they usually do it on, or something else dated that names it, holds the days it says. */
function heldElsewhere(days: DaysSaid, family: string): boolean {
  const usual = usualDays(family);
  if (usual.length && days.tests.every((test) => usual.some((day) => test(addDaysISO("2023-01-01", day.dow)!)))) return true;
  const today = localDateISO();
  const events = db
    .prepare(`SELECT title, detail, start_date AS start, COALESCE(end_date, start_date) AS end, meta_json AS meta FROM context_events WHERE archived = 0 AND start_date IS NOT NULL AND COALESCE(end_date, start_date) >= ?`)
    .all(today) as Array<{ title: string | null; detail: string | null; start: string; end: string; meta: string | null }>;
  return events.some(
    (e) => !String(e.meta ?? "").includes("planned_activity_id") && familyIn(`${e.title ?? ""} ${e.detail ?? ""}`) === family && within(e.start, e.end, days)
  );
}

export interface OutingLanded {
  /** An outing was put down or changed this turn. */
  changed: boolean;
  /** One was called off (or a trip closed, or a change taken back). */
  calledOff: boolean;
  /** Something else that can put one in their week: a usual weekday, a dated event. */
  elsewhere: boolean;
}

function stateWrong(state: OutingSaid, sentence: string, landed: OutingLanded): boolean {
  const { said, phrase } = state;
  if (USUAL.test(sentence) || SESSION_WORD.test(phrase)) return false;
  const family = familyOf(state.noun);
  const plans = onFile(family);
  if (!plans.length) return false;
  const days = daysSaid(phrase);
  const meant = days.tests.length ? plans.filter((p) => daysHold(days, p)) : plans;
  if (!meant.length) return said !== "off" && state.own && !/\bwith\b/i.test(phrase) && !heldElsewhere(days, family);
  if (said === "dated") return false;
  // "Skiing is on", with a usual day of it too, may be about that one.
  if (!state.own && !days.tests.length && usualDays(family).length) return false;
  if (said === "off") return !landed.calledOff && !state.hedged && !NOT_NOW.test(phrase);
  return !state.hedged && meant.every((p) => !p.firm);
}

const ACT_CONFIRMS = /\b(?:confirm(?:ed|ing)|locked\s+in|locking\s+in|(?:made|making|marked|marking|set|setting|have|put)\b[^.!?\n]{0,40}\b(?:certain|definite|official|firm|(?:down\s+)?as\s+(?:on|confirmed|certain|definite|firm)))\b/i;
const ACT_CALLS_OFF = /\b(?:cancell?(?:ed|ing)|scrapped|removed|removing|cleared|call(?:ed|ing)\b[^.!?\n]{0,40}\boff|(?:taken|took|taking)\b[^.!?\n]{0,40}\b(?:off|out))\b/i;
const ACT_CHANGES = /\b(?:moved|moving|shifted|shifting|rescheduled|pushed|changed|updated)\b/i;

function actWrong(text: string, landed: OutingLanded): boolean {
  const family = familyIn(text);
  const plans = onFile(family);
  if (ACT_CONFIRMS.test(text) && !/\bmaybe\b|\btentative/i.test(text))
    return plans.length ? !plans.some((p) => p.firm) : !landed.changed && !landed.elsewhere;
  if (ACT_CALLS_OFF.test(text)) return !landed.calledOff && !(landed.elsewhere && !plans.length) && (plans.length > 0 || !calledOffLately(family));
  const days = daysSaid(text);
  const holds = !days.tests.length || plans.some((p) => daysHold(days, p));
  if (landed.elsewhere) return false;
  if (landed.changed) return ACT_CHANGES.test(text) && days.range && !holds;
  // Put down on an earlier turn, and still there as it says.
  return ACT_CHANGES.test(text) || !plans.length || !holds;
}

/** Is anything this sentence says about an outing not so? `act`: it says the coach did it. */
export function outingContradicted(text: string, act: boolean, landed: OutingLanded): boolean {
  try {
    return (act && actWrong(text, landed)) || outingStatesSaid(text).some((state) => stateWrong(state, text, landed));
  } catch {
    return act && !landed.changed && !landed.calledOff && !landed.elsewhere;
  }
}

/** Is there a plan of theirs the sentence could be about? */
export function outingOnFile(text: string): boolean {
  try {
    return onFile(familyIn(text)).length > 0;
  } catch {
    return false;
  }
}

/** Their own sport or a usual day of it: "your Saturday ride is now on your calendar". */
export function outingIsUsual(text: string): boolean {
  try {
    return USUAL.test(text) || SESSION_WORD.test(text) || usualDays(familyIn(text)).length > 0;
  } catch {
    return true;
  }
}

/** How the plan it speaks of really stands, for the sentence that replaces a wrong one. */
export function outingAsItStands(text: string): string | null {
  try {
    const today = localDateISO();
    const plan = onFile(familyIn(text))[0];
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
