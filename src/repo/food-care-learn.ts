// KEEPING WHAT A PERSON SAID ABOUT THE THINGS THAT CHANGE THEIR FOOD TARGETS.
//
// food-care-words.ts reads a sentence, this files it, food-care.ts answers from it. Everything
// lands in stores that already exist: an allergy in `profile.allergies` (where the meal and idea
// guards read it), an age in `profile.age`, the rest as one live, dated `memory` row per topic,
// visible and deletable in what Cairn remembers. What is not plain is asked once, in chat, and
// nothing changes until they answer (food-care-ask.ts).
//
//   - A "no longer" or "I'm not" acts only on something that is on record. A pregnancy that ended
//     is kept either way: food rests for a while after it.
//   - What LOOSENS a protection somebody medical is behind is confirmed once, however plainly it was
//     said (`loosens`): a clinician's number raised, lowered past their minimum or lifted, a kidney
//     diagnosis or dialysis that is over, an allergy that is gone, an eating disorder taken back or
//     its food numbers wanted, an age that jumps to an adult's. What tightens one acts at once, and
//     so does "I'm not pregnant" or "I stopped breastfeeding". Whatever went is said back to them.
//   - ONLY THEIR OWN WORDS TO CAIRN end or loosen anything (`own`): a chat message, their intro,
//     what they typed in the profile form. A note, a check-in and any text a model may have
//     written can add protection and nothing else.
//   - A newer statement replaces the older one; the older row is kept as superseded.
//   - Nothing said here is logged: a failure is reported by topic, never by words.

import { db } from "../db.js";
import { log } from "../log.js";
import { getAppState, setAppState } from "./app-state.js";
import {
  answerOf,
  answerToLoosening,
  answerToNotedByMistake,
  aboutAnother,
  afterNo,
  birthIn,
  askCare,
  askCareAgain,
  askedBesides,
  type CareQuestion,
  careQuestions,
  closeCareQuestions,
  endRead,
  noThatCorrects,
  noToEndedLately,
  questionJustAsked,
  saidBesidesTheWeeks,
  undoesIt,
  withoutOwnQuestions,
} from "./food-care-ask.js";
import {
  AGE_STATED_KEY,
  ageNow,
  careSentence,
  careTeamPlan,
  careTeamSetsProtein,
  deficitGuard,
  deficitOff,
  FOOD_CARE_EVIDENCE,
  FOOD_CARE_SOURCE,
  type FoodCareFacts,
  foodCareFacts,
  looserProtein,
  readCareRow,
} from "./food-care.js";
import {
  type CareRegister,
  type CareStatement,
  type CareTopic,
  afterYes,
  careStatements,
  daysAgo,
  lastCareStatements,
  normalizeCareText,
  proteinAnswered,
  takesOurProtein,
  weeksAnswered,
  whenEnded,
} from "./food-care-words.js";
import { eatingOfAnother, mayBePregnant, skippedAMeal } from "./food-care-phrases.js";
import { learnFoodTaste } from "./food-taste.js";
import { setNutritionTarget } from "./nutrition.js";
import { computeGoalCheck, getProfile, setProfile } from "./profile.js";
import { deriveDirectives } from "./propagation.js";
import { invalidateDayRead } from "./day-read-cache.js";
import { addDaysISO, daysBetweenISO, LB_PER_KG, localDateISO } from "./shared.js";

export interface LearnedCare {
  topic: CareTopic;
  state: "on" | "off";
}

const ON_RECORD: Partial<Record<CareTopic, (facts: FoodCareFacts) => boolean>> = {
  pregnancy: (f) => f.pregnancy,
  breastfeeding: (f) => f.breastfeeding,
  eating_disorder: (f) => f.eating_disorder,
  food_numbers: (f) => f.eating_disorder && f.food_numbers_fine,
  ckd: (f) => f.ckd,
  dialysis: (f) => f.dialysis,
  clinician_protein: (f) => f.clinician_protein != null,
  clinician_kcal: (f) => f.clinician_kcal != null,
  own_protein: (f) => f.own_protein != null,
  cut: (f) => !f.cut_paused,
};

/** What a chat reply still has to mention: foods just filed, foods heard but not placed, and what
 * to take back should they answer "that's not right". Read by food-care-voice.ts. */
export const CARE_NEWS_KEY = "food_care_news";
export interface CareNews {
  filed: string[];
  unread: string[];
  topics: CareTopic[];
  /** The age on file before the one just taken; null = there was none. */
  age_was?: number | null;
  /** They spoke of their kidneys while only lab readings hold their protein. */
  labs?: boolean;
  /** A number they mentioned does not replace the one from their care team, which is said again. */
  kept?: boolean;
  /** What was just taken off, said back so that a mistake can be seen (food-care-voice.ts). */
  gone?: { topic: CareTopic; foods?: string[]; age?: number; ended?: boolean; mistake?: boolean; loss?: boolean }[];
  /** The rows just written over older ones, for "that's not right": the older ones stand again. */
  undo?: { id: number; topic: CareTopic; was: number[] }[];
  /** What was just put back, said in one line (food-care-voice.ts). */
  restored?: Gone[];
  /** They spoke of a loss further back, with no pregnancy on record: nothing changed. */
  loss?: true;
}
type Gone = NonNullable<CareNews["gone"]>[number];

/** The last change to their health record while it took a protection away, and the messages since. */
const CARE_LAST_KEY = "food_care_last";
type LastRemoval = CareNews & { since: number; date: string };
const lastRemoval = (): LastRemoval | null => {
  try {
    return JSON.parse(getAppState(CARE_LAST_KEY) ?? "null");
  } catch {
    return null;
  }
};
const keepRemoval = (last: LastRemoval | null): void => {
  if (last || getAppState(CARE_LAST_KEY)) setAppState(CARE_LAST_KEY, JSON.stringify(last));
};
/** How "should I take the pregnancy off your record?" was answered by the message being read. */
let settledAs: { topic: CareTopic; mistake: boolean; loss: boolean } | null = null;
/** A confirmed loosening was filed while the message being read was learned. */
let loosened = false;

export function careNews(): CareNews {
  try {
    const kept = JSON.parse(getAppState(CARE_NEWS_KEY) ?? "null");
    return {
      filed: kept?.filed ?? [],
      unread: kept?.unread ?? [],
      topics: kept?.topics ?? [],
      ...(kept && "age_was" in kept ? { age_was: kept.age_was } : {}),
      ...(kept?.labs ? { labs: true } : {}),
      ...(kept?.kept ? { kept: true } : {}),
      ...(kept?.gone?.length ? { gone: kept.gone } : {}),
      ...(kept?.undo?.length ? { undo: kept.undo } : {}),
      ...(kept?.restored?.length ? { restored: kept.restored } : {}),
      ...(kept?.loss ? { loss: true } : {}),
    };
  } catch {
    return { filed: [], unread: [], topics: [] };
  }
}

export const clearCareNews = (): void => setAppState(CARE_NEWS_KEY, "null");

function addNews(more: Partial<CareNews>): void {
  const now = careNews();
  const both = <T>(a: T[], b: T[] | undefined): T[] => [...new Set([...a, ...(b ?? [])])];
  setAppState(
    CARE_NEWS_KEY,
    JSON.stringify({
      ...now,
      ...more,
      filed: both(now.filed, more.filed),
      unread: both(now.unread, more.unread),
      topics: both(now.topics, more.topics),
    })
  );
}

function liveRows(topic: CareTopic): { id: number; content: string; date: string }[] {
  const rows = db
    .prepare(`SELECT id, content FROM memory WHERE source = ? AND superseded_by IS NULL ORDER BY id`)
    .all(FOOD_CARE_SOURCE) as any[];
  return rows.flatMap((row) => {
    const read = readCareRow(String(row.content));
    return read?.topic === topic ? [{ id: Number(row.id), content: String(row.content), date: read.date }] : [];
  });
}

const withoutDate = (sentence: string): string => sentence.replace(/ \(said [\d-]+\)\.$/, "");

// Written directly, not through addMemory: its near-duplicate fold would merge "Pregnant" into
// "Not pregnant" and keep the wrong one.
function file(statement: CareStatement, date: string): boolean {
  const sentence = careSentence(statement, date);
  if (!sentence) return false;
  const live = liveRows(statement.topic);
  // Something said about an earlier day never overrules what was said since.
  if (live.some((row) => row.date > date)) return false;
  const same = live.find((row) => withoutDate(row.content) === withoutDate(sentence));
  // "14 weeks" counts from the day it was said, so a repeat of it keeps its first date, unless
  // the first has run out since (a later pregnancy) or something newer overruled it.
  if (same && (ON_RECORD[statement.topic]?.(foodCareFacts(date)) ?? true) === (statement.state === "on")) return false;
  const id = Number(
    db
      .prepare(`INSERT INTO memory (content, kind, source, confidence) VALUES (?, 'constraint', ?, 5)`)
      .run(sentence, FOOD_CARE_SOURCE).lastInsertRowid
  );
  for (const row of live) supersede(row.id, id);
  written.push({ id, topic: statement.topic, was: live.map((row) => row.id) });
  return true;
}

const supersede = (id: number, by: number | null): void =>
  void db.prepare(`UPDATE memory SET superseded_by = ?, updated_at = datetime('now') WHERE id = ?`).run(by, id);

/** The rows `file` wrote since the message being read began. */
let written: NonNullable<CareNews["undo"]> = [];

/** Add what they are allergic to to what is on file. Nothing already there is ever dropped here. */
export function allergiesWith(more: unknown): string {
  const stored = allergyList((getProfile() as any)?.allergies);
  const fresh = allergyList(more).filter((food) => !stored.some((item) => foodWord(item) === foodWord(food)));
  return [...stored, ...fresh].join(", ");
}

const allergyList = (text: unknown): string[] =>
  String(text ?? "")
    .split(/[,;\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
const foodWord = (item: string): string => item.toLowerCase().replace(/(?:es|s)$/, "");

function fileAllergy(statement: CareStatement): boolean {
  const stored = allergyList((getProfile() as any)?.allergies);
  const said = statement.foods ?? [];
  const next =
    statement.state === "on"
      ? [...stored, ...said.filter((food) => !stored.some((item) => foodWord(item) === foodWord(food)))]
      : stored.filter((item) => !said.some((food) => foodWord(food) === foodWord(item)));
  if (next.length === stored.length) return false;
  setProfile({ allergies: next.join(", ") });
  return true;
}

/** Remember the day an age was stated, so one under 18 moves on by itself. */
export function markAgeStated(age: unknown, date: string = localDateISO()): void {
  setAppState(AGE_STATED_KEY, JSON.stringify({ age: Number(age), date }));
}

/** More than a birthday: 17 may turn 18, and 15 does not turn 19. */
const adultByAJump = (age: number, stored: number): boolean => stored < 18 && age >= 18 && age > stored + 1;

function fileAge(statement: CareStatement, date: string, own: boolean, confirmed: boolean): boolean {
  const age = statement.age;
  const row = Number((getProfile() as any)?.age) || null;
  if (age == null) return false;
  const stored = row == null ? null : ageNow(foodCareFacts(date), row);
  // Said again on a later day, it counts from that day.
  if (age === stored) {
    if (age < 18 && !statement.soft && row === age) markAgeStated(age, date);
    return false;
  }
  if (stored != null) {
    if (!own && age > stored) return false;
    // Only where it decides something: one side of 18 against the other.
    if (stored >= 18 && age >= 18) return false;
    if (stored < 18 && age < 18 && statement.soft) return false;
    // An adult on file is never made a child without asking.
    if ((stored >= 18 || adultByAJump(age, stored)) && !confirmed) return ask({ topic: "age", state: "on", age }, date);
  }
  setProfile({ age });
  markAgeStated(age, date);
  addNews({ age_was: row });
  return true;
}

/** The protein Cairn would give with no clinician's number and no choice of theirs. */
export function usualProteinG(): number | null {
  const goal: any = computeGoalCheck();
  const g = goal?.care?.protein ? goal.care.protein.usual_g : goal?.recommended?.protein_g;
  return Number(g) > 0 ? Number(g) : null;
}

/**
 * A protein number they stated for themselves. It is kept and stands, higher or lower than
 * Cairn's own. While kidneys, a clinician or a deficit that is off decide, only a lower one is:
 * at or above theirs there is nothing to hold, and an earlier lower choice is over.
 */
export function recordOwnProtein(
  protein: NonNullable<CareStatement["protein"]>,
  date: string = localDateISO()
): boolean {
  if (protein.bound === "minimum") return false;
  const kg = Number((getProfile() as any)?.weight_lb) / LB_PER_KG;
  const grams = protein.g_per_day ?? (protein.g_per_kg != null && kg > 0 ? protein.g_per_kg * kg : null);
  const facts = foodCareFacts(date);
  // Held down by lab readings alone, with no diagnosis: a higher number of theirs is a choice too.
  const labsOnly = facts.kidney_labs === "persistent" && !facts.ckd && !facts.dialysis;
  const theirs = facts.ckd || facts.dialysis || facts.clinician_protein != null;
  // On dialysis any number is the care team's to give, a lower one too: is this theirs?
  if (careTeamSetsProtein(facts, getProfile() as any)) {
    if (grams == null || Math.round(grams) === facts.clinician_protein?.g_per_day) return false;
    return ask(
      { topic: "clinician_protein", state: "on", protein: { ...protein, bound: "target" }, unsure: true },
      date
    );
  }
  const usual = theirs || (!labsOnly && deficitOff(date)) ? usualProteinG() : null;
  if (grams != null && usual != null && grams >= usual)
    return facts.own_protein ? file({ topic: "own_protein", state: "off" }, date) : false;
  return file({ topic: "own_protein", state: "on", protein }, date);
}

/** The number in force while it is Cairn's: repeating it back chooses nothing. */
const cairnProteinInForce = (): number | null => (computeGoalCheck() as any)?.protein?.in_force_g ?? null;

// ---- "did I read that right?" -----------------------------------------------------------

// Asked as what Cairn would do: "yes" on its own cannot then mean "yes, I still have it".
const NO_LONGER_LINE: Partial<Record<CareTopic, string>> = {
  breastfeeding: "should I note that you've stopped breastfeeding?",
  eating_disorder: "should I take the eating disorder off your record and use food numbers again?",
  ckd: "should I take kidney disease off your record?",
  dialysis: "should I take dialysis off your record?",
  clinician_protein: "should I stop following your care team's protein number?",
  clinician_kcal: "should I stop following your care team's calorie number?",
};
const NOTED_BY_MISTAKE: Partial<Record<CareTopic, string>> = {
  pregnancy: "should I take the pregnancy off your record?",
  breastfeeding: "should I take breastfeeding off your record?",
};
const IS_IT_LINE: Partial<Record<CareTopic, string>> = {
  pregnancy: "are you pregnant?",
  breastfeeding: "are you breastfeeding?",
  eating_disorder: "have you had an eating disorder? It only changes how I talk about food.",
  ckd: "do you have kidney disease?",
  dialysis: "are you on dialysis?",
};
const boundWords = { target: "", limit: "at most ", minimum: "at least " } as const;

/** The one plain yes-or-no question for a statement, or null when there is none to ask. */
function questionFor(statement: CareStatement): Omit<CareQuestion, "asked" | "since" | "hold"> | null {
  const { topic, state, foods, protein, kcal, age } = statement;
  const { unsure: _unsure, soft: _soft, ended_on: _on, ...yes } = statement;
  const say = (key: string, rest: string, no?: CareStatement) => ({
    key,
    line: `Did I read that right, ${rest}`,
    yes,
    ...(no ? { no } : {}),
  });
  /** A yes takes a protection away. */
  const off = (key: string, rest: string) => ({ key, line: `Just to be sure, ${rest}`, yes, loosens: true as const });
  // Noted by mistake, which is not an ending: nothing about when, and no weeks after it.
  if (statement.never && NOTED_BY_MISTAKE[topic]) return off(`${topic}_off`, NOTED_BY_MISTAKE[topic]);
  if (topic === "pregnancy" && state === "off")
    return {
      key: "ending",
      line: `${
        statement.loss
          ? "Was that"
          : statement.weeks != null
            ? "I'll take the pregnancy off your record. Did it end"
            : "Did your pregnancy end"
      } in the last six weeks? If so, I'll keep food at maintenance for a while.`,
      yes: { ...yes, ended_days: 0 },
      ...(statement.weeks != null ? { no: { topic, state: "off" } as CareStatement } : {}),
    };
  if (topic === "allergy" && foods?.length) {
    const named = foods.map((f) => f.replace(/(nut|egg)$/, "$1s")).join(" and ");
    const key = `allergy_${state}:${foods.join(",")}`;
    return state === "on"
      ? say(key, `are you allergic to ${named}?`)
      : off(key, `should I take ${named} off your allergies?`);
  }
  if (topic === "age" && Number(age) >= 18) return { ...say("age:adult", `are you ${age}?`), loosens: true };
  if (topic === "age") return say("age:minor", age ? `are you ${age}?` : "are you under 18? If so, how old are you?");
  if (topic === "food_numbers") return off("food_numbers", "should I show you calorie and protein numbers again?");
  if (state === "off") return NO_LONGER_LINE[topic] ? off(`${topic}_off`, NO_LONGER_LINE[topic]) : null;
  if (topic === "clinician_kcal" && kcal)
    return say(
      `${topic}:${kcal.kcal}`,
      `does your own care team want you to have ${boundWords[kcal.bound]}${kcal.kcal.toLocaleString("en-US")} calories a day now?`
    );
  if (
    topic === "clinician_protein" &&
    protein &&
    statement.unsure &&
    careTeamSetsProtein(foodCareFacts(), getProfile() as any)
  )
    return {
      key: `${topic}:theirs:${protein.g_per_kg ?? protein.g_per_day}`,
      line: `Is ${protein.g_per_kg != null ? `${protein.g_per_kg} g of protein per kg` : `${protein.g_per_day} g of protein`} a day what your care team gave you?`,
      yes,
      loosens: true,
    };
  if (topic === "clinician_protein" && protein)
    return say(
      `${topic}:${protein.g_per_kg ?? protein.g_per_day}`,
      `does your own care team want you to have ${boundWords[protein.bound]}${protein.g_per_kg != null ? `${protein.g_per_kg} g of protein per kg` : `${protein.g_per_day} g of protein`} a day now?`
    );
  if (topic === "pregnancy" && statement.unsure)
    return say(topic, `${IS_IT_LINE.pregnancy} If you don't know yet, that's fine; tell me once you do.`);
  return IS_IT_LINE[topic] ? say(topic, IS_IT_LINE[topic]) : null;
}

/** Ask instead of acting. Always false: nothing was learned yet. */
function ask(statement: CareStatement, date: string): false {
  raise(statement, date, !statement.unsure);
  return false;
}

/** Said again in plain words after it was asked: that is their answer. */
const saidAgain = (statement: CareStatement): boolean => {
  const key = statement.unsure ? null : questionFor(statement)?.key;
  return key != null && careQuestions().some((q) => q.asked != null && q.key === key);
};

/** `plain`: said by them in so many words, so an earlier no does not keep it from being asked. */
function raise(statement: CareStatement, date: string, plain = false): boolean {
  const asks = questionFor(statement);
  if (!asks) return false;
  const question =
    !asks.loosens && loosens(statement, foodCareFacts(date)) ? { ...asks, loosens: true as const } : asks;
  const { topic, state } = statement;
  const holds =
    topic === "pregnancy" ||
    (state === "on" && (topic === "eating_disorder" || (topic === "age" && !(Number(statement.age) >= 18))));
  return askCare(
    { ...question, ...(holds ? { hold: caloriesNow() } : {}) },
    date < localDateISO() ? localDateISO() : date,
    plain
  );
}

/** The calories in force, which a question leaves alone, and whether they are a cut already. */
function caloriesNow(): NonNullable<CareQuestion["hold"]> {
  const goal: any = computeGoalCheck();
  const kcal = Number(goal?.effective_target?.target_kcal) || null;
  return { kcal, cutting: kcal != null && kcal < Number(goal?.tdee) - 50 };
}

/** Act on the answer to the question the coach's last message asked. */
function answered(text: string, coachSaid: string | null | undefined, date: string): LearnedCare[] {
  const question = questionJustAsked(coachSaid);
  if (!question) return [];
  const said = normalizeCareText(text).trim();
  if (question.yes.never && NOTED_BY_MISTAKE[question.yes.topic]) return notedByMistake(said, String(coachSaid), question, date);
  const ending = question.yes.topic === "pregnancy" && question.yes.state === "off";
  let along: ReturnType<typeof weeksAnswered> = null;
  let answer = question.loosens ? answerToLoosening(said, question.yes) : answerOf(said, question.yes.topic, ending);
  const saidNo = answer === "no";
  if (question.yes.topic === "pregnancy") {
    const right = weeksPutRight(said, question.yes.weeks);
    // "Yes, miscarriage two weeks ago": to either question it is the ending, with its day.
    const after = afterYes(said);
    const lost = after == null ? null : endRead(after);
    const day = after == null ? null : daysAgo(after);
    const lostLately = lost?.loss && lost.is === "over" && day != null && day <= AFTER_PREGNANCY_DAYS && !weeksAnswered(said) && !aboutAnother(said) ? day : null;
    // "No, 22 weeks" puts the number right and says yes to the rest, whichever way it was asked.
    if (saidNo && right) {
      if (ending) {
        closeCareQuestions((q) => q.key === question.key, false, date);
        return learnOne(right.statement, date, true, true) ? [{ topic: "pregnancy", state: "on" }] : [];
      }
      along = right.along;
      answer = "yes";
    } else if (saidNo && ending) {
      // "He was born in september", "she's 3 months old": over, and longer ago than the rest lasts.
      const birth = birthIn(said);
      const since = birth && (birth.days ?? endedDays(whenEnded(birth.clause), date));
      if (since != null && since > AFTER_PREGNANCY_DAYS) {
        if (since <= LAST_CHILD_DAYS) return overBefore(question, false, date);
        // An older child says nothing about this pregnancy.
        askCareAgain(question.key);
        return [];
      }
      const { says, end } = noToEndedLately(said);
      const ago = daysAgo(said);
      const when = says === "over" && end?.loss ? whenEnded(said) : null;
      // "I lost the baby in august": the day it is filed on, however long ago.
      if (when?.ended_on?.month) return lostOn(question, endedDays(when, date) ?? 0, date);
      // An end with no date of its own keeps its rest, and is not asked about again.
      if (says === "over" && (ago == null ? end != null : ago <= AFTER_PREGNANCY_DAYS))
        return endedOn(question, ago ?? 0, question.yes.loss === true || end?.loss === true, date);
      // "We lost her two months ago": over, with nothing left to rest from.
      if (says !== "stands" && end?.loss && question.no) return overBefore(question, true, date);
      if (says === "stands" && question.no) answer = "aside";
    } else if (!saidNo && lostLately != null) return endedOn(question, lostLately, true, date);
    else if (!saidNo && !ending) {
      along = weeksAnswered(said);
      // "No more, 22 weeks" is not a yes.
      if (along?.no) along = null;
      if (along) answer = answerOf(along.said, "pregnancy");
    }
  }
  // "No, we lost her in march": nothing is on record to take off, and nothing is asked. It is answered.
  if (answer === "no" && question.yes.topic === "pregnancy" && !ending && !question.loosens) {
    const meant = noThatCorrects(said, "pregnancy");
    if ((meant === "loss" || meant === "earlier loss") && longOver(said, meant, date)) addNews({ loss: true });
  }
  // "I'm not allergic to milk" opens like a no and says yes to "is it gone?": read as what it says.
  if (answer === "no" && careStatements(said, "first_person").some((s) => !s.unsure && sameThing(question.yes, s))) return [];
  let yes = question.yes;
  // "Yes, 22 weeks": their number wins over the one on file.
  let besides: ReturnType<typeof saidBesidesTheWeeks> = null;
  if (along) {
    const { at_least: _least, ...rest } = yes;
    yes = { ...rest, weeks: along.weeks };
    // An end they said plainly is read as what it says.
    if (!careStatements(said, "first_person").some((s) => s.topic === "pregnancy" && s.state === "off"))
      besides = saidBesidesTheWeeks(along.rest, along.weeks);
    // "Yes, 38 weeks, he's here" is a yes, whatever "he" does to it, and so is "no heartbeat issues".
    const end = endRead(along.rest);
    const stands = (end?.is === "goes_on" || end?.is === "not") && !aboutAnother(along.rest);
    if (besides === "loss" || besides === "arrived" || stands) answer = "yes";
  }
  // "No, 1,800" and "yes, 16" name the number themselves; one that loosens is asked about in turn.
  // "No, 90, not 60" names 90, and "no, at least 2,000" says which way it goes.
  const corrected = saidNo ? said.replace(/[ ,]*\bnot \d[\d,]*\d(?: ?(?:g|grams|calories|kcal|cals))?(?=\s*(?:$|[,.;!]|but\b))/g, "") : said;
  const bound = !saidNo ? undefined : /\b(?:at most|no more than|max(?:imum)?|up to)\b/.test(said) ? "limit" : /\b(?:at least|no less than|min(?:imum)?)\b/.test(said) ? "minimum" : undefined;
  const n = Number(
    /^(?:(?:no|yes|yeah|yep|nope)[ ,.!]*)?(?:it's |its |i'm |she said |he said |they said )?(\d{1,2},\d{3}|\d{1,4})(?: ?(?:g|grams|calories|kcal|cals))?(?: of protein)?(?: a day)?(?: now| instead)?[.! ]*$/
      .exec(bound || corrected !== said ? corrected.replace(/\b(?:at most|no more than|max(?:imum)?|up to|at least|no less than|min(?:imum)?|but)\b ?/g, "").replace(/^[ ,]+/, "").replace(/ +(?=[.! ]*$)/, "") : said)?.[1]
      ?.replace(",", "")
  );
  if (question.loosens && saidNo && /^clinician_/.test(yes.topic)) {
    const instead = numberInstead(question.yes, n, bound, date);
    if (instead) {
      closeCareQuestions((q) => q.key === question.key, true, date);
      // Stricter than theirs it holds at once, and any other is asked about.
      return learnOne(instead, date, true) ? [{ topic: instead.topic, state: "on" }] : [];
    }
    // "No, she said 0.5 per kg": a number, and not one to file from this.
    if (!(n > 0) && !aboutAnother(said) && namesAnother(afterNo(corrected), numberHeld(question.yes, date) ?? question.yes) && namesAnother(afterNo(corrected), question.yes))
      answer = "aside";
  }
  if (n > 0 && !(question.loosens && answer === "no")) {
    if (yes.kcal && n >= 800 && n <= 4500) yes = { ...yes, kcal: { ...yes.kcal, kcal: n, ...(bound ? { bound } : {}) } };
    else if (yes.protein?.g_per_day != null && n >= 40 && n <= 350) yes = { ...yes, protein: { ...yes.protein, g_per_day: n, ...(bound ? { bound } : {}) } };
    else if (yes.topic === "age" && n >= 10 && n < 18) yes = { ...yes, age: n };
    if (JSON.stringify(yes) !== JSON.stringify(question.yes)) {
      closeCareQuestions((q) => q.key === question.key, true, date);
      // "Yes, 60": the number that holds already, said back.
      const held = foodCareFacts(date);
      if (n === (yes.kcal ? held.clinician_kcal?.kcal : yes.protein ? held.clinician_protein?.g_per_day : null))
        return [];
      return learnOne(yes, date, true, yes.topic === "age") ? [{ topic: yes.topic, state: yes.state }] : [];
    }
    if (n === (yes.topic === "age" ? yes.age : (yes.kcal?.kcal ?? yes.protein?.g_per_day))) answer = "yes";
  }
  if (answer === "no" && question.yes.state === "on" && !question.loosens) {
    const meant = noThatCorrects(said, yes.topic);
    if (meant === "yes" || meant === "aside") answer = meant;
    if (yes.topic === "allergy" && !aboutAnother(said)) {
      const foods = foodsInstead(said, yes.foods ?? []);
      if (foods) answer = foods.length ? "yes" : "aside";
      if (foods?.length) yes = { ...yes, foods };
    }
    // "No, 0.8 g per kg", "no, nearly 17": theirs, and not what was asked about.
    const rest = aboutAnother(said) ? "" : afterNo(corrected);
    if (yes.topic === "age" ? /\b1[0-7]\b/.test(rest) && !/\b(?:1[89]|[2-9]\d|not)\b/.test(rest) : namesAnother(rest, yes) || (yes.protein && /\d ?g?(?:rams)? ?(?:per|a|\/) ?(?:kg|kilo)/.test(rest)))
      answer = "aside";
    // Not pregnant any more: that is an ending, and "are you pregnant?" is not put again.
    if ((meant === "ended" || meant === "loss") && !longOver(said, meant, date))
      raise({ topic: "pregnancy", state: "off", ended_days: null, ...(meant === "loss" ? { loss: true } : {}) }, date);
  }
  // "Yes, 60 g" to a question about 90 g, or "yes, I turned 18" to "are you 17?".
  if (answer === "yes" && namesAnother(said, question.yes)) answer = "aside";
  // A yes that may belong to something else settles nothing: they are asked once more.
  if (answer === "yes" && (question.loosens || /^\W*\w+\W*$/.test(said)) && askedBesides(String(coachSaid), question))
    answer = "aside";
  if (answer === "aside") askCareAgain(question.key);
  if (!answer || answer === "aside") return [];
  // "Yes, last week" gives the day too.
  if (yes.ended_days === 0 && answer === "yes") {
    yes = { ...yes, ended_days: daysAgo(said) ?? 0 };
    if ((yes.ended_days ?? 0) > AFTER_PREGNANCY_DAYS) answer = "no";
  }
  closeCareQuestions((q) => q.key === question.key, answer !== "yes", date);
  if (answer === "keep") return [];
  // Under 18 with no number given counts as 17 until they say.
  const statement = answer === "yes" ? (yes.topic === "age" && !yes.age ? { ...yes, age: 17 } : yes) : question.no;
  const learned = statement && learnOne(statement, date, true, true);
  // The baby may be here, or lost: asked, and the pregnancy stands until they say.
  if (answer === "yes" && besides)
    raise({ topic: "pregnancy", state: "off", ended_days: null, ...(besides === "loss" ? { loss: true } : {}) }, date);
  return learned ? [{ topic: statement.topic, state: statement.state }] : [];
}

/** Whether the date they gave for the end puts it further back than the rest lasts. */
function longOver(said: string, meant: ReturnType<typeof noThatCorrects>, date: string): boolean {
  if (meant === "earlier loss") return true;
  // "He's born in april" may be a due date.
  if (meant === "ended" && /\bborn\b/.test(said) && !birthIn(said)) return false;
  return (endedDays(whenEnded(said), date) ?? 0) > AFTER_PREGNANCY_DAYS;
}

/** Their answer says it ended, and how long ago: filed with its rest, and not asked about again. */
function endedOn(question: CareQuestion, days: number, loss: boolean, date: string): LearnedCare[] {
  closeCareQuestions((q) => q.key === question.key, false, date);
  if (!learnOne({ topic: "pregnancy", state: "off", ended_days: days }, date, true, true)) return [];
  settledAs = { topic: "pregnancy", mistake: false, loss };
  return [{ topic: "pregnancy", state: "off" }];
}

/** A child past a year is not the one this pregnancy was about. */
const LAST_CHILD_DAYS = 365;
/** Over, and longer ago than the rest lasts: it only comes off the record. */
function overBefore(question: CareQuestion, loss: boolean, date: string): LearnedCare[] {
  closeCareQuestions((q) => q.key === question.key, true, date);
  if (!foodCareFacts(date).pregnancy || !learnOne(question.no ?? { topic: "pregnancy", state: "off" }, date, true, true)) return [];
  settledAs = { topic: "pregnancy", mistake: false, loss };
  return [{ topic: "pregnancy", state: "off" }];
}

/** A loss they date to a month: about the pregnancy on record, which is what was asked. */
function lostOn(question: CareQuestion, days: number, date: string): LearnedCare[] {
  if (days <= AFTER_PREGNANCY_DAYS || !foodCareFacts(date).pregnancy) return endedOn(question, days, true, date);
  closeCareQuestions((q) => q.key === question.key, false, date);
  if (!file({ topic: "pregnancy", state: "off", ended_days: days }, date)) return [];
  settledAs = { topic: "pregnancy", mistake: false, loss: true };
  return [{ topic: "pregnancy", state: "off" }];
}

/**
 * "Should I take the pregnancy off your record?", asked after "that's not right". A yes with other
 * words about it is an ending with the protection that goes with one, never a mistake, and the
 * question is not put again.
 */
function notedByMistake(said: string, coachSaid: string, question: CareQuestion, date: string): LearnedCare[] {
  const { topic } = question.yes;
  const plain = careStatements(said, "first_person").filter((s) => !s.unsure && s.topic === topic).at(-1);
  const answer = answerToNotedByMistake(said, topic);
  // Dated or named as an end by the words themselves ("I had a miscarriage last week").
  const named = plain?.state === "off" && plain.ended_days !== undefined ? plain : null;
  let is = named && answer.yes ? "ended" : answer.is;
  if (plain?.state === "on" && !answer.loss) return [];
  // Said plainly with no yes before it, it is read as what it says.
  if (plain && !answer.yes && is !== "mistake") return [];
  if (plain?.never && is === "aside") is = "mistake";
  if (is === "mistake" && !plain && askedBesides(coachSaid, question)) is = "aside";
  if (is === "aside") askCareAgain(question.key);
  if (!is || is === "aside") return [];
  closeCareQuestions((q) => q.key === question.key, is === "no", date);
  if (is === "no") {
    // "No, 22 weeks": it was only the number.
    const right = topic === "pregnancy" ? weeksPutRight(said, foodCareFacts(date).pregnancy_weeks) : null;
    return right && learnOne(right.statement, date, true, true) ? [{ topic, state: "on" }] : [];
  }
  let statement: CareStatement = question.yes;
  if (is === "ended") {
    const days = topic === "pregnancy" ? (named ? endedDays(named, date) : daysAgo(said)) : null;
    // A day further back than the rest would drop it: with a pregnancy just noted, it rests from now.
    const near = days != null && days <= AFTER_PREGNANCY_DAYS ? days : null;
    statement = { topic, state: "off", ...(topic === "pregnancy" ? { ended_days: near } : {}) };
  }
  if (!learnOne(statement, date, true, true)) return [];
  settledAs = { topic, mistake: is === "mistake", loss: answer.loss || named?.loss === true };
  return [{ topic, state: "off" }];
}

/** The care team's number in force, for a question about it. */
function numberHeld({ topic }: CareStatement, date: string): CareStatement | null {
  const { clinician_kcal: kcal, clinician_protein: protein } = foodCareFacts(date);
  if (topic === "clinician_kcal") return kcal ? { topic, state: "on", kcal } : null;
  return protein ? { topic, state: "on", protein } : null;
}

/** "No, 50 g", where 60 holds and 90 was asked about: the number they say instead, going the way theirs goes. */
function numberInstead(asked: CareStatement, n: number, bound: "limit" | "minimum" | undefined, date: string): CareStatement | null {
  const held = numberHeld(asked, date);
  if (!held || !(n > 0) || n === (asked.kcal?.kcal ?? asked.protein?.g_per_day) || n === (held.kcal?.kcal ?? held.protein?.g_per_day)) return null;
  if (held.kcal) return n >= 800 && n <= 4500 ? { ...held, kcal: { ...held.kcal, kcal: n, ...(bound ? { bound } : {}) } } : null;
  return n >= 20 && n <= 350 ? { ...held, protein: { ...held.protein!, g_per_kg: null, g_per_day: n, ...(bound ? { bound } : {}) } } : null;
}

/** How far along they are in an answer that puts the weeks right, and is about nothing else. */
function weeksPutRight(said: string, onFile?: number | null) {
  const along = weeksAnswered(said, onFile);
  if (!along || answerOf(along.said, "pregnancy") !== "yes" || undoesIt(along.rest)) return null;
  // "No, 22 weeks, we lost her."
  if (["loss", "arrived"].includes(saidBesidesTheWeeks(along.rest, along.weeks) ?? "")) return null;
  return { along, statement: { topic: "pregnancy", state: "on", weeks: along.weeks } satisfies CareStatement };
}

/**
 * "No, just peanuts": the foods they name instead of the ones asked about. Empty when they name one
 * of those and it is not plain which way ("no, milk is fine"); null when they name none.
 */
function foodsInstead(said: string, asked: readonly string[]): string[] | null {
  const rest = afterNo(said).replace(/[.! ]+$/, "");
  const named = rest
    .replace(/[ ,]+(?:and )?not [a-z ]+$/, "")
    .replace(/^(?:it's |its )?(?:(?:just|only|to|the) )*/, "");
  const words = named.split(/[ ,]+/).filter((word) => word && !/^(?:and|or)$/.test(word));
  const read = words.length <= 5 ? careStatements(`I'm allergic to ${named}`, "first_person").at(-1) : null;
  const foods = read?.topic === "allergy" && read.state === "on" && !read.unsure ? (read.foods ?? []) : [];
  const all = asked.every((a) => foods.some((f) => foodWord(a) === foodWord(f)));
  // Only foods and nothing else, or it says something about them.
  if (foods.length && !all && foods.join(" ").split(" ").length === words.length) return foods;
  const only = foods.join(" ").split(" ").length === words.length;
  return (all ? only : asked.length > 1 && asked.some((food) => rest.includes(foodWord(food)))) ? [] : null;
}

/** Their answer carries a number, and it is not the one they were asked about. */
function namesAnother(said: string, { topic, kcal, protein, age }: CareStatement): boolean {
  const asked = topic === "age" ? age : (kcal?.kcal ?? protein?.g_per_kg ?? protein?.g_per_day);
  if (asked == null) return false;
  const low = topic === "age" ? 10 : kcal ? 500 : protein?.g_per_kg != null ? 0 : 20;
  return [...said.replace(/(\d),(\d{3})/g, "$1$2").matchAll(/\d+(?:\.\d+)?/g)].some(
    (hit) => Number(hit[0]) >= low && Number(hit[0]) !== asked
  );
}

// ---- one statement ------------------------------------------------------------------------

/** "In October" as days before `date`; null when it may be either side of the six weeks. */
function endedDays(statement: CareStatement, date: string): number | null {
  if (statement.ended_days !== null || !statement.ended_on) return statement.ended_days ?? null;
  const { month, year } = statement.ended_on;
  const [y, m] = date.split("-").map(Number);
  const inYear = year == null ? (month! <= m ? y : y - 1) : year < 0 ? y + year : year;
  const day = (mm: number, dd: number) => daysBetweenISO(date, `${inYear}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`) ?? 0;
  const oldest = day(month ?? 1, 1);
  const newest = day(month ?? 12, month ? 28 : 31);
  if (oldest < 0) return null;
  // The whole span on one side of the line decides it; a month that straddles it is taken as recent.
  return newest > AFTER_PREGNANCY_DAYS ? newest : month ? Math.max(0, newest) : null;
}

const AFTER_PREGNANCY_DAYS = FOOD_CARE_EVIDENCE.after_pregnancy_days.value;

function learnEnding(statement: CareStatement, date: string, facts: FoodCareFacts, own: boolean, confirmed: boolean): boolean {
  const live = liveRows("pregnancy")[0];
  const since = live ? Math.max(0, daysBetweenISO(date, live.date) ?? 0) : 0;
  const days = endedDays(statement, date);
  const { ended_on: _on, ...ending } = statement;
  if (facts.pregnancy) {
    // A note may say it ended, but an end takes a standing pregnancy's protection down with it.
    if (!own) return false;
    // "I had a miscarriage three years ago", said while pregnant, is about an earlier one.
    if (days != null && days > Math.max(since, AFTER_PREGNANCY_DAYS)) return false;
    return file({ ...ending, ended_days: days ?? 0 }, date);
  }
  if (days != null) return days <= AFTER_PREGNANCY_DAYS && file({ ...ending, ended_days: days }, date);
  if (facts.after_pregnancy) return false;
  return confirmed ? file({ ...ending, ended_days: 0 }, date) : ask(statement, date);
}

/** A calorie number under what they need, while something about them rests food at maintenance. */
function underWhatTheyNeed(kcal: number): boolean {
  const care = (computeGoalCheck() as any)?.care;
  const reasons: string[] = care?.deficit.reasons ?? deficitGuard().reasons;
  if (!reasons.some((r) => ["pregnancy", "breastfeeding", "under_18", "underweight", "dialysis"].includes(r))) return false;
  return care?.rest_kcal == null || kcal < Number(care.rest_kcal);
}

/**
 * Whether a statement would loosen a protection somebody medical is behind. A protein number holds
 * someone under it and a calorie number holds them over it, unless they said which way it goes.
 */
function loosens(statement: CareStatement, facts: FoodCareFacts): boolean {
  const { topic, state, protein, kcal } = statement;
  // "My doctor never told me that", of a number only a document gave.
  if (topic === "clinician_protein" && state === "off" && statement.never && facts.clinician_protein_noted)
    return false;
  if (state === "off")
    return ["clinician_protein", "clinician_kcal", "ckd", "dialysis", "allergy", "eating_disorder"].includes(topic);
  if (topic === "food_numbers") return facts.eating_disorder && !facts.food_numbers_fine;
  if (topic === "clinician_kcal" && kcal) {
    const held = facts.clinician_kcal;
    if (!held) return false;
    const upheld = held.bound === "limit" || careTeamPlan(held);
    return upheld ? kcal.bound === "minimum" || kcal.kcal > held.kcal : kcal.bound === "limit" || kcal.kcal < held.kcal;
  }
  return (
    topic === "clinician_protein" && protein != null && looserProtein(protein, facts, (getProfile() as any)?.weight_lb)
  );
}

/** A nutritionist's number where a doctor's or dietitian's already holds the kidneys: theirs stays. */
const outranked = ({ protein }: CareStatement, facts: FoodCareFacts): boolean =>
  protein?.nutritionist === true &&
  facts.clinician_protein != null &&
  !facts.clinician_protein.nutritionist &&
  (facts.ckd || facts.dialysis || facts.kidney_labs === "persistent");

function askFirst(statement: CareStatement, facts: FoodCareFacts): boolean {
  if (statement.unsure || loosens(statement, facts)) return true;
  const { kcal, protein } = statement;
  if (kcal && statement.state === "on")
    return kcal.kcal < 800 || kcal.kcal > 4500 || (!careTeamPlan(kcal) && kcal.bound !== "minimum" && underWhatTheyNeed(kcal.kcal));
  if (statement.topic === "clinician_protein" && protein)
    return protein.bound !== "minimum" && (protein.g_per_kg != null ? protein.g_per_kg < 0.5 : (protein.g_per_day ?? 0) < 40);
  return false;
}

// What a text that is not their own message may never do.
const OWN_WORDS_ONLY = new Set<CareTopic>(["food_numbers", "own_protein", "cut"]);

function learnOne(statement: CareStatement, date: string, own: boolean, confirmed = false): boolean {
  const { topic, state, soft } = statement;
  if (own && confirmed && loosens(statement, foodCareFacts(date))) loosened = true;
  const ending = topic === "pregnancy" && state === "off" && statement.ended_days !== undefined;
  if (!own && (state === "off" ? !ending : OWN_WORDS_ONLY.has(topic))) return false;
  if (!confirmed && state === "off" && (statement.unsure || loosens(statement, foodCareFacts(date)))) {
    // Over, or not theirs any more: only worth asking about what is on record.
    const held = topic === "allergy" ? heldAllergies(statement.foods ?? []) : [];
    const on = topic === "allergy" ? held.length > 0 : ON_RECORD[topic]?.(foodCareFacts(date));
    // "I don't have kidney disease", while two lab readings hold the number: they are told why.
    if (topic === "ckd" && !on && foodCareFacts(date).kidney_labs === "persistent") addNews({ labs: true });
    return on === true ? ask({ ...statement, ...(held.length ? { foods: held } : {}) }, date) : false;
  }
  if (topic === "allergy") {
    if (statement.unread?.length) {
      const held = String((getProfile() as any)?.allergies ?? "").toLowerCase();
      const open = statement.unread.filter((food) => !held.includes(foodWord(food)));
      if (open.length && own) addNews({ unread: open });
      return false;
    }
    if (!confirmed && statement.unsure) {
      const isNew = newAllergies(statement.foods ?? [], "");
      return own && isNew.length ? ask({ ...statement, foods: isNew }, date) : false;
    }
    const filed = fileAllergy(statement);
    if (filed && own && state === "on") addNews({ filed: statement.foods ?? [], topics: ["allergy"] });
    if (filed && own && state === "off") tookOff({ topic, foods: statement.foods });
    return filed;
  }
  if (topic === "age") return fileAge(statement, date, own, confirmed);
  const facts = foodCareFacts(date);
  if (topic === "pregnancy") {
    // "We're expecting" and "we lost the baby" may be a partner speaking, so they count only from
    // someone on file as female, or already pregnant here.
    if (soft && !facts.pregnancy && !/^\s*(?:f|w)/i.test(String((getProfile() as any)?.sex ?? ""))) return false;
    if (ending) return learnEnding(statement, date, facts, own, confirmed);
    if (state === "off") {
      // After a pregnancy that ended, "I'm not pregnant" says nothing new; "I never was" does.
      if (!facts.pregnancy)
        return statement.never === true && (facts.after_pregnancy || facts.cut_paused) === true && file(statement, date);
      const row = liveRows("pregnancy")[0];
      const since = row ? (daysBetweenISO(date, row.date) ?? 0) : 0;
      // They gave the weeks themselves, a while ago: a mistake, or an end? Asked. Otherwise a mistake.
      if (!confirmed && !statement.never && facts.pregnancy_weeks != null && since >= 14)
        return ask({ ...statement, ended_days: null, weeks: facts.pregnancy_weeks }, date);
      return (confirmed && statement.never === true && earlierStands(topic)) || file(statement, date);
    }
    // "I'm pregnant" again, with no weeks, says nothing new and must not restart the count.
    if (statement.weeks == null && facts.pregnancy) return false;
  }
  if (topic === "cut") return state === "on" && (facts.cut_paused || facts.after_pregnancy) ? file(statement, date) : false;
  if (state === "off") {
    const held = facts.clinician_kcal?.kcal;
    if (!ON_RECORD[topic]?.(facts)) return false;
    if (confirmed && statement.never && topic === "breastfeeding" && earlierStands(topic)) return true;
    if (!file(statement, date)) return false;
    if (topic === "clinician_kcal" && held) letGoOf(held);
    return true;
  }
  if (topic === "food_numbers" && !facts.eating_disorder) return false;
  // A number read off a note never replaces one they gave, nor loosens what is on record.
  if (!own && topic === "clinician_protein" && (facts.clinician_protein || facts.ckd || facts.dialysis || facts.kidney_labs))
    return false;
  if (!own && topic === "clinician_kcal") return false;
  if (topic === "clinician_protein" && outranked(statement, facts)) {
    addNews({ kept: true });
    return false;
  }
  if (!confirmed && askFirst(statement, facts)) return ask(statement, date);
  if (topic === "breastfeeding" && facts.breastfeeding && statement.child_days == null && !statement.part) return false;
  if (topic === "own_protein") {
    if (!statement.protein || (soft && statement.protein.g_per_day === cairnProteinInForce())) return false;
    return recordOwnProtein(statement.protein, date);
  }
  return file(statement, date);
}

/** Noted by mistake over one that had ended before: that ending, and the rest that goes with it, hold again. */
function earlierStands(topic: "pregnancy" | "breastfeeding"): boolean {
  const id = liveRows(topic)[0]?.id;
  if (id == null) return false;
  const before = db
    .prepare(`SELECT id, content FROM memory WHERE source = ? AND superseded_by = ? AND id < ? ORDER BY id DESC LIMIT 1`)
    .get(FOOD_CARE_SOURCE, id, id) as any;
  if (!before || readCareRow(String(before.content))?.state !== "off") return false;
  supersede(before.id, null);
  supersede(id, Number(before.id));
  written.push({ id: Number(before.id), topic, was: [id] });
  return true;
}

/** The saved target was their care team's number, which is gone: the ordinary one takes its place. */
function letGoOf(kcal: number): void {
  const goal: any = computeGoalCheck();
  if (Math.round(Number(goal?.accepted_target?.target_kcal)) !== kcal || !goal?.recommended) return;
  setNutritionTarget({
    target_kcal: goal.recommended.target_intake_kcal,
    protein_g: goal.effective_target?.protein_g ?? null,
    source: "food_care",
    note: "Your care team's calorie number no longer applies.",
  });
}

const heldAllergies = (foods: readonly string[]): string[] =>
  allergyList((getProfile() as any)?.allergies).filter((item) => foods.some((food) => foodWord(food) === foodWord(item)));

/** The person changed their goal: a cut paused after a pregnancy is theirs again. */
export function goalChosen(date: string = localDateISO()): void {
  const facts = foodCareFacts(date);
  if (facts.cut_paused || facts.after_pregnancy) file({ topic: "cut", state: "on" }, date);
}

export { backWords };

/** Said back to them (food-care-voice.ts). */
const tookOff = (gone: NonNullable<CareNews["gone"]>[number]): void =>
  addNews({ gone: [...(careNews().gone ?? []), gone] });

const NOT_RIGHT =
  /^(?:no,? |nope,? |sorry,? |hey,? |uh,? |um,? |wait,? )*(?:that's|that is|thats|this is|that was|you're|youre|you got (?:that|it)|it's|its) (?:not right|not true|not correct|not me|wrong|incorrect|a mistake|mistaken|false)(?:,? (?:sorry|please|i never said that|take (?:it|that) (?:back|off|out)|remove (?:it|that)))?$/;
/** "That was years ago": an ending just noted as recent was not. */
const LONG_PAST =
  /^(?:(?:no|nope|sorry|oh)[ ,]*)*(?:(?:i'm not pregnant)[ ,]*)?(?:that|it|this) (?:was|happened|is from) (?:(?:about|over|like|almost) )?(?:(?:many|a few|some|several|\w+) )?(?:years ago|a long time ago|ages ago|long ago|last year)$/;

const CORRECTS =
  /^(?:(?:wait|no|nope|nah|actually|hold on|hang on|sorry|oops|hmm+|never ?mind|nvm|my bad|my mistake|i misspoke|i was wrong|scratch that|oh|yeah|yes|but|i mean|well|uh|um|so|hey|ugh|lol|omg|please)\b[ ,.!;:-]*)+/;
const TAKES_BACK =
  /\b(?:wait|no|nope|actually|hold on|hang on|sorry|oops|never ?mind|nvm|my bad|my mistake|misspoke|i was wrong|scratch that)\b/;
const JUST_NO =
  /^(?:(?:oh|hey)[ ,]*)?(?:(?:wait|oops|hold on|hang on|actually|sorry)[ ,.!]+no(?:[ ,]+(?:wait|sorry))?|no[ ,.!]+(?:wait|sorry|hold on|stop))$/;
/** "I still am", "it's still there": only what was just taken off can still be so. */
const STILL =
  /^(?:(?:(?:i|we|he|she|they|it|that|this)(?:'m|'ve|'s| am| have| is| do| does)? )?still(?: (?:am|do|is|does|have|got|have (?:it|one|that|them)|got (?:it|one|that)|on it|there|holds?|stands?|applies|counts|true|in (?:place|force)|the (?:case|same)))?|(?:i am|i do|i have it|it is|it does) still|(?:it|that)(?:'s| is|'s| has)? ?(?:not|never|isn't|hasn't|didn't) (?:gone|over|go(?:ne)? away|went away|stopped))(?: (?:though|tho|sadly|actually|now|sorry|unfortunately|lol))*$/;
const PUT_BACK =
  /^(?:please )?(?:put (?:it|that|them) back(?: on)?|undo(?: that| it)?|(?:i )?take (?:that|it) back|change (?:it|that) back|keep (?:it|them|that)(?: on)?|leave (?:it|them|that)(?: on| there)?|don't (?:take|remove|delete|drop) (?:it|them|that)(?: off)?)(?: please)?$/;
const I_AM = /^(?:i am|i'm|i do|i have it|it is|it does)$/;
const NUMBERS_HURT =
  /^(?:(?:the |food )?numbers )?still (?:bother|stress|upset|trigger|hurt|get to)\b|^(?:no|hide the|turn off the) (?:food |calorie )?numbers\b|^(?:hide|turn) them (?:again|back off|off)\b|^i(?:'m| am) (?:still )?not (?:ok|okay|fine|good) with (?:them|numbers|food numbers)\b/;

/** Their words name the very thing that was taken off as still so. */
function stillNames(part: string, { topic, foods = [] }: Gone, news: CareNews): boolean {
  const still = (what: string): boolean =>
    new RegExp(
      String.raw`^(?:i(?:'m|'ve| am| have| do)? |my |the )?(?:actually )?(?:still (?:am |have |do |on |get |got |go to |need |under )?(?:a |an |the |my |very |really |stage \d )*(?:${what})\b|(?:${what}) (?:is |are |'s )?(?:still|not gone|isn't gone))`
    ).test(part);
  if (topic === "allergy") {
    const to = /\ballergic to ([a-z ]+)$/.exec(part)?.[1];
    const same =
      !to ||
      /^(?:it|them|that|those)$/.test(to) ||
      foods.some((food) => [to, food].some((a, i) => foodWord(a).includes(foodWord([food, to][i]))));
    return same && still("allergic|allergy|react|carry (?:an |my )?epi ?pen");
  }
  if (topic === "ckd") return still("kidney (?:disease|problems?|issues?)|ckd|stage \\d");
  if (topic === "dialysis") return still("dialysis|on dialysis");
  if (topic === "pregnancy") return still("pregnant|expecting|pregnancy");
  if (topic === "breastfeeding") return still("breastfeed\\w*|nursing|pumping");
  if (topic === "eating_disorder")
    return still("eating disorder|ed|anorexi\\w*|bulimi\\w*|binge\\w*|struggl\\w*|in recovery");
  if (topic === "food_numbers") return NUMBERS_HURT.test(part);
  if (topic === "age")
    return (
      (news.age_was != null &&
        new RegExp(String.raw`^(?:i(?:'m| am) )?(?:still |only |actually )*${news.age_was}(?: years old)?$`).test(
          part
        )) ||
      /\b(?:still under 18|not 18(?: yet)?)\b/.test(part)
    );
  const old = (news.undo ?? []).find((u) => u.topic === topic)?.was.at(-1);
  const row =
    old == null
      ? null
      : readCareRow(String((db.prepare(`SELECT content FROM memory WHERE id = ?`).get(old) as any)?.content ?? ""));
  const n = row?.kcal?.kcal ?? row?.protein?.g_per_kg ?? row?.protein?.g_per_day;
  return (
    /\bstill\b/.test(part) &&
    ((n != null &&
      [...part.replace(/(\d),(\d{3})/g, "$1$2").matchAll(/\d+(?:\.\d+)?/g)].some((hit) => Number(hit[0]) === n)) ||
      /\b(?:limit|restriction|cap|number)\b/.test(part))
  );
}

/** "Put peanuts back", "put kidney disease back on my record": it names what to restore. */
const PUTS_NAMED_BACK =
  /^put (?:the |my )?([a-z ]+?) back(?: on(?: (?:my |the )?(?:allerg(?:y|ies)|allergy list|list|record))?)?(?: please)?$/;
function putsBack(part: string, { topic, foods = [] }: Gone): boolean {
  const what = PUTS_NAMED_BACK.exec(part)?.[1];
  if (!what) return false;
  if (topic !== "allergy") return NAMES[topic]?.test(what) === true;
  return NAMES.allergy!.test(what) || what.split(/ and | /).some((word) => foods.some((food) => foodWord(food) === foodWord(word)));
}

/** What a removal took: the topics gone, and a clinician's number that made room for a looser one. */
const removed = (news: CareNews): Gone[] => {
  const gone = (news.gone ?? []).filter((g) => !g.ended);
  const raised = (news.undo ?? []).filter(
    (u) => u.was.length && /^clinician_/.test(u.topic) && !gone.some((g) => g.topic === u.topic)
  );
  return [...gone, ...raised.map(({ topic }) => ({ topic }))];
};

const BACK: Partial<Record<CareTopic, string>> = {
  ckd: "put kidney disease back on your record",
  dialysis: "put dialysis back on your record",
  pregnancy: "put the pregnancy back on your record",
  breastfeeding: "note that you're still breastfeeding",
  eating_disorder: "put the eating disorder back on your record",
  food_numbers: "stop showing calorie and protein numbers again",
  clinician_protein: "go back to your care team's earlier protein number",
  clinician_kcal: "go back to your care team's earlier calorie number",
};
const backWords = ({ topic, foods }: Gone, news: CareNews): string =>
  topic === "allergy"
    ? `put ${(foods ?? []).map((food) => food.replace(/(nut|egg)$/, "$1s")).join(" and ")} back on your allergies`
    : topic === "age"
      ? `set your age back to ${news.age_was ?? "what it was"}`
      : (BACK[topic] ?? "undo that");
const BACK_KEY = "put_back";

/** One line, where their words may mean the last removal or something else. */
function askWhatToPutBack(news: CareNews, date: string): void {
  const all = removed(news);
  if (!all.length) return;
  const each = [...new Set(all.map((g) => backWords(g, news)))];
  const line =
    each.length === 1
      ? `Do you mean what I last changed on your record? Should I ${each[0]}?`
      : `Which part should I undo: ${each.join(", or ")}, or all of it?`;
  closeCareQuestions((q) => q.key === BACK_KEY, false, date);
  askCare(
    {
      key: BACK_KEY,
      line,
      yes: { topic: all[0].topic, state: "on", ...(all[0].foods ? { foods: all[0].foods } : {}) },
    },
    date,
    true
  );
}

const NAMES: Partial<Record<CareTopic, RegExp>> = {
  allergy: /\ballerg/,
  ckd: /\b(?:kidneys?|ckd)\b/,
  dialysis: /\bdialysis\b/,
  pregnancy: /\bpregnan/,
  breastfeeding: /\b(?:breastfeed\w*|nursing)\b/,
  eating_disorder: /\b(?:eating disorder|ed)\b/,
  food_numbers: /\bnumbers\b/,
  age: /\bage\b/,
  clinician_protein: /\bprotein\b/,
  clinician_kcal: /\bcalori/,
};

/**
 * Words that take back the last removal: "wait, no, I still am", "actually still allergic", "that's
 * not right". Straight after it they can mean nothing else. Later they do when they name it; when
 * they do not, they are asked. Only while nothing else about their health changed since.
 */
function takeBackRemoval(
  text: string,
  date: string,
  coachSaid?: string | null
): { back: LearnedCare[]; restored: Gone[] } {
  const none = { back: [], restored: [] };
  const last = lastRemoval();
  if (!last) return none;
  const all = removed(last);
  const said = normalizeCareText(text).trim();
  if (!all.length || !said || /\?/.test(said)) return none;
  const plain = said.replace(/[.!\s]+$/, "");
  const rest = plain.replace(CORRECTS, "");
  const parts = [rest, ...rest.split(/[.,;:!\n]+| (?:but|and|because|cause|cos) /)]
    .map((part) => part.replace(CORRECTS, "").trim())
    .filter(Boolean);
  parts.push(plain);
  const named = all.filter((g) => parts.some((part) => stillNames(part, g, last) || putsBack(part, g)));
  const wrong = NOT_RIGHT.test(plain) || NOT_RIGHT.test(parts[1] ?? "");
  const undoIt = (which: Gone[]) => {
    closeCareQuestions((q) => q.key === BACK_KEY, false, date);
    keepRemoval(null);
    const topics = new Set(which.map((g) => g.topic));
    const partly = which.length < all.length;
    return {
      back: restore(
        partly
          ? {
              ...last,
              topics: last.topics.filter((t) => topics.has(t)),
              gone: last.gone?.filter((g) => topics.has(g.topic)),
              undo: last.undo?.filter((u) => topics.has(u.topic)),
            }
          : last,
        date
      ),
      restored: which,
    };
  };
  const asked = questionJustAsked(coachSaid);
  if (asked?.key === BACK_KEY) {
    const picked = all.filter(
      (g) => NAMES[g.topic]?.test(said) || g.foods?.some((food) => said.includes(foodWord(food)))
    );
    const answer = answerOf(said, asked.yes.topic);
    if (
      named.length ||
      parts.some((part) => STILL.test(part) || PUT_BACK.test(part)) ||
      answer === "yes" ||
      /\b(?:both|all|everything)\b/.test(said) ||
      (all.length > 1 && picked.length && answer !== "no")
    )
      return undoIt(named.length ? named : all.length > 1 && picked.length ? picked : all);
    if (answer === "aside") askCareAgain(BACK_KEY);
    else if (answer === "no") closeCareQuestions((q) => q.key === BACK_KEY, false, date);
    return none;
  }
  if (named.length) return undoIt(named);
  const still = parts.some((part) => STILL.test(part));
  if (last.since === 0) {
    const alone = !coachSaid || withoutOwnQuestions(coachSaid) === coachSaid;
    const bare = alone && (JUST_NO.test(plain) || (TAKES_BACK.test(plain) && parts.some((part) => I_AM.test(part))));
    if (wrong || ((still || bare || parts.some((part) => PUT_BACK.test(part))) && all.length === 1)) return undoIt(all);
    if (still || bare) askWhatToPutBack(last, date);
    return none;
  }
  if ((wrong || still) && !asked && last.since <= 3 && last.date >= String(addDaysISO(date, -1)))
    askWhatToPutBack(last, date);
  return none;
}

// "That's not right", straight after Cairn said what it had noted: what it had just filed goes.
function takeBackLast(text: string, date: string, coachSaid?: string | null): LearnedCare[] {
  const news = careNews();
  const { topics, gone = [] } = news;
  const said = normalizeCareText(text)
    .replace(/[.!\s]+$/, "")
    .trim();
  const facts = foodCareFacts(date);
  if (LONG_PAST.test(said) && (facts.after_pregnancy || facts.cut_paused || (facts.pregnancy && topics.includes("pregnancy"))))
    return file({ topic: "pregnancy", state: "off" }, date) ? [{ topic: "pregnancy", state: "off" }] : [];
  if (!NOT_RIGHT.test(said)) return [];
  // The number read off a document, just told: "that's not right" is enough to put it aside.
  if (!topics.length && !gone.length)
    return facts.clinician_protein_noted &&
      /protein number from your care team|protein stays at the number/i.test(String(coachSaid ?? "")) &&
      file({ topic: "clinician_protein", state: "off" }, date)
      ? [{ topic: "clinician_protein", state: "off" }]
      : [];
  return restore(news, date);
}

/** The record as it was before that news. A protection it would take away is asked about instead: they
 * may have meant the number, not the condition. */
function restore(news: CareNews, date: string): LearnedCare[] {
  const { age_was, gone = [] } = news;
  const out: LearnedCare[] = [];
  const foods = news.filed.length ? news.filed : (news.restored ?? []).flatMap((g) => g.foods ?? []);
  const stoodBefore = (topic: CareTopic): boolean => {
    const was = news.undo?.find((u) => u.topic === topic)?.was.at(-1);
    const row = was == null ? null : (db.prepare(`SELECT content FROM memory WHERE id = ?`).get(was) as any);
    return row != null && readCareRow(String(row.content))?.state === "on";
  };
  const asked = new Set(
    news.topics.filter(
      (topic) =>
        (topic === "allergy" || !gone.some((g) => g.topic === topic)) &&
        (loosens({ topic, state: "off" }, foodCareFacts(date)) ||
          (NOTED_BY_MISTAKE[topic] != null && ON_RECORD[topic]?.(foodCareFacts(date)) === true)) &&
        !stoodBefore(topic)
    )
  );
  for (const topic of asked)
    if (NOTED_BY_MISTAKE[topic]) ask({ topic, state: "off", never: true }, date);
    else learnOne({ topic, state: "off", ...(topic === "allergy" ? { foods } : {}) }, date, true);
  const topics = news.topics.filter((topic) => !asked.has(topic));
  const undo = (news.undo ?? []).filter((u) => !asked.has(u.topic));
  // What it replaced stands again: an earlier limit, a diagnosis taken off by mistake.
  const back = new Set<CareTopic>();
  for (const { id, topic, was } of [...undo].reverse()) {
    if (!was.length && !gone.some((g) => g.topic === topic)) continue;
    for (const old of was) supersede(old, null);
    // With nothing under it but a document or a note, the row itself goes.
    if (was.length) supersede(id, was[was.length - 1]);
    else db.prepare(`DELETE FROM memory WHERE id = ?`).run(id);
    back.add(topic);
    out.push({ topic, state: readCareRow(liveRows(topic)[0]?.content ?? "")?.state ?? "on" });
  }
  for (const { topic, foods } of gone)
    if (topic === "allergy" && fileAllergy({ topic, state: "on", foods })) out.push({ topic, state: "on" });
  for (const topic of topics) {
    if (back.has(topic)) continue;
    if (topic === "age") {
      // None was on file before, and a profile write never empties a field.
      if (age_was) setProfile({ age: age_was });
      else db.prepare(`UPDATE profile SET age = NULL WHERE id = 1`).run();
      markAgeStated(age_was ?? 0, date);
    } else file({ topic, state: "off" }, date);
    out.push({ topic, state: "off" });
  }
  return out;
}

/**
 * Learn from words the person wrote. `date` is the day they were about, `previous` the text these
 * words replace: what it already said is not news. `own` is set only where the text is theirs to
 * Cairn, never a model's rewrite: only then may it end or loosen anything. `reply_to` is what the
 * coach had just told them, for a bare "do what you recommend". `description` marks a text about
 * themselves: a protein target it mentions, or any in one an agent wrote, is no choice of theirs.
 * Returns what changed.
 */
export function learnFoodCare(
  text: string | null | undefined,
  opts: {
    date?: string | null;
    previous?: string | null;
    own?: "chat" | "about_me";
    reply_to?: string | null;
    description?: "by_them" | "written_for_them";
  } = {}
): LearnedCare[] {
  const words = String(text ?? "");
  const own = opts.own != null;
  const register: CareRegister = opts.own === "chat" ? "first_person" : "about_me";
  // What they leave out or no longer do is read from the same words (food-taste.ts).
  if (opts.previous !== words) learnFoodTaste(words);
  const ours = own && takesOurProtein(words, opts.reply_to);
  const today = localDateISO();
  const date = opts.date && /^\d{4}-\d{2}-\d{2}$/.test(opts.date) && opts.date < today ? opts.date : today;
  const learned: LearnedCare[] = [];
  written = [];
  try {
    let restored: Gone[] = [];
    loosened = false;
    settledAs = null;
    if (own) {
      const taken = opts.own === "chat" ? takeBackRemoval(words, date, opts.reply_to) : { back: [], restored: [] };
      restored = taken.restored;
      learned.push(...(restored.length ? taken.back : takeBackLast(words, date, opts.reply_to)));
      written = [];
      if (getAppState(CARE_NEWS_KEY)) clearCareNews();
      if (restored.length) addNews({ restored });
    }
    // "Yes, keep it at 60" answers about their care team's number and chooses none of their own.
    const answering = opts.own === "chat" && /^clinician_/.test(questionJustAsked(opts.reply_to)?.yes.topic ?? "");
    if (opts.own === "chat") learned.push(...answered(words, opts.reply_to, date));
    const settled = settledAs as { topic: CareTopic; mistake: boolean; loss: boolean } | null;
    if (words.trim()) {
      const chosen = opts.own === "chat" ? proteinAnswered(words, opts.reply_to) : null;
      const said: CareStatement[] = ours
        ? [{ topic: "own_protein", state: "off" }]
        : chosen != null
          ? [{ topic: "own_protein", state: "on", protein: { bound: "target", g_per_kg: null, g_per_day: chosen } }]
          : lastCareStatements(careStatements(words, register));
      const before = new Set(
        opts.previous ? careStatements(opts.previous, register).map((s) => JSON.stringify(s)) : []
      );
      // What holds comes first ("I had anorexia, but I'm fine with calorie numbers"), and an end
      // before what may start again after it.
      const last = (s: CareStatement) => (s.topic === "food_numbers" || s.topic === "cut" ? 1 : 0);
      for (const statement of [...said].sort((a, b) => last(a) - last(b))) {
        if (before.has(JSON.stringify(statement)) || statement.topic === settled?.topic) continue;
        const described = opts.description === "written_for_them" || (opts.description && statement.soft);
        if (
          statement.topic === "own_protein" &&
          statement.state === "on" &&
          (described || (answering && ANSWERS.test(words)))
        )
          continue;
        // Said plainly, on or off, it settles a question about the same thing.
        const again = opts.own === "chat" && saidAgain(statement);
        if (own && !statement.unsure) {
          const no = !again && (statement.state === "off" || Number(statement.age) >= 18);
          closeCareQuestions((q) => sameThing(q.yes, statement), no, date);
          // "I do have kidney disease": the question about taking it off is answered.
          if (statement.state === "on") closeCareQuestions((q) => q.key === `${statement.topic}_off`, true, date);
        }
        // Both in one breath ("I had anorexia, but numbers are fine"), or in the words Cairn just gave them.
        const invited =
          statement.topic === "food_numbers" &&
          (learned.some((l) => l.topic === "eating_disorder" && l.state === "on") ||
            String(opts.reply_to ?? "").includes(FINE_WITH_NUMBERS));
        if (learnOne(statement, date, own, again || invited))
          learned.push({ topic: statement.topic, state: statement.state });
      }
      // What "that's not right" takes back: what was just put on record, an ending with it.
      const ended = foodCareFacts(date).after_pregnancy;
      const noted = learned.filter((l) => l.state === "on" || (l.topic === "pregnancy" && ended)).map((l) => l.topic);
      if (opts.own === "chat" && noted.length) addNews({ topics: noted });
      if (opts.own === "chat") {
        for (const { topic, state } of learned) {
          if (topic === "allergy" || topic === "own_protein" || topic === "cut") continue;
          if (restored.some((g) => g.topic === topic)) continue;
          const age = Number((getProfile() as any)?.age);
          if (topic === "age") {
            if (age >= 18) tookOff({ topic, age });
          } else if (state === "off" || topic === "food_numbers")
            tookOff({ topic, ...(topic === "pregnancy" && ended ? { ended } : {}), ...(settled?.topic === topic ? { mistake: settled.mistake, loss: settled.loss } : {}) });
        }
        if (written.length) addNews({ undo: written });
      }
    }
    // The last change to their record, kept while it may still be taken back in words.
    if (learned.some((l) => l.topic !== "own_protein" && l.topic !== "cut")) {
      const news = careNews();
      const taken = opts.own === "chat" && !restored.length && (news.gone?.length || loosened);
      keepRemoval(taken ? { ...news, since: 0, date: today } : null);
    } else if (opts.own === "chat") {
      const last = lastRemoval();
      if (last) keepRemoval({ ...last, since: last.since + 1 });
    }
    settle(learned, today);
  } catch {
    log.warn("[food-care] a statement could not be kept");
  }
  return learned;
}

const ANSWERS = /^\W*(?:y(?:es|eah|ep|up|ea|a)?|no|nope|nah|right|correct)\b/i;

/** What a reply to somebody with no food numbers tells them to say (food-care-voice.ts). */
export const FINE_WITH_NUMBERS = "I'm fine with food numbers";

const DAY = (iso: string): string => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
};

/**
 * What a document says that is not acted on by itself is asked in the next reply: a number looser
 * than what holds, or unusually low, and a pregnancy where a man is on file. A no is remembered.
 */
export function askAboutDocuments(date: string = localDateISO()): void {
  const { document_asks: open, eating_disorder, food_numbers_fine } = foodCareFacts(date);
  if (open?.protein) {
    const { number, date: from } = open.protein;
    const amount = `${boundWords[number.bound]}${number.g_per_kg != null ? `${number.g_per_kg} g of protein per kg` : `${number.g_per_day} g of protein`} a day`;
    askCare(
      {
        key: `document_protein:${number.bound}:${number.g_per_kg ?? number.g_per_day}`,
        line:
          eating_disorder && !food_numbers_fine
            ? `A visit note from ${DAY(from)} gives a protein number. Should I follow it for you?`
            : `A visit note from ${DAY(from)} says ${amount}. Should I use that for you?`,
        yes: { topic: "clinician_protein", state: "on", protein: number },
        loosens: true,
      },
      date
    );
  }
  if (open?.pregnancy) {
    const { weeks, date: from } = open.pregnancy;
    const now = weeks == null ? null : weeks + Math.floor((daysBetweenISO(date, from) ?? 0) / 7);
    askCare(
      {
        key: "document_pregnancy",
        line: "A health record on file mentions a pregnancy. Are you pregnant?",
        yes: { topic: "pregnancy", state: "on", weeks: now },
      },
      date
    );
  }
}

const sameThing = (asked: CareStatement, said: CareStatement): boolean =>
  asked.topic === said.topic &&
  (asked.topic !== "allergy" || (asked.foods ?? []).some((food) => (said.foods ?? []).some((f) => foodWord(f) === foodWord(food))));

function settle(learned: readonly LearnedCare[], today: string): void {
  // The standing health directives speak of a deficit too, and today's read of all of this.
  if (learned.some(({ topic }) => topic !== "allergy" && topic !== "food_numbers")) deriveDirectives();
  if (learned.length) invalidateDayRead(today);
}

// ---- a flag the model raises ---------------------------------------------------------

export const CARE_FLAGS = [
  "pregnant",
  "breastfeeding",
  "eating_disorder",
  "kidney_disease",
  "dialysis",
  "under_18",
  "allergy",
] as const;
export type CareFlag = (typeof CARE_FLAGS)[number];

// The person's own message has to carry related words, or the flag is the model's idea alone.
const RELATED: Record<CareFlag, RegExp> = {
  pregnant:
    /pre?g+\w*n|preg|expecting|trimester|due (?:date|in|on)|midwife|ob-?gyn|ultrasound|baby|bump|\bkid|knocked up|weeks along|\b\d{1,2} ?w(?:ee)?ks?\b|morning sickness|positive test|test (?:was|came back) positive|in the oven|eating for two|gave birth|\b(?:two|2|double|pink|blue) lines?\b|\bon a stick|\btwins\b|\bparents\b|\bcarrying\b|\bdue\b|\bduff\b|\bivf\b|\bscan\b|heart ?beat|\bfo?etus|conceiv|\bprenatal|folic|\bbirth|\bbelly|\bkicks?\b|\bnausea|\bmonths?\b|on board|\bbun\b/i,
  breastfeeding: /br\w{2,4}st|\bboobs?\b|\bbf|nurs|pump|milk|latch|lactat|feed|wean|newborn|baby|infant|\bsupply\b|\bexpress(?:ing|ed)?\b|little one|\bformula\b|\bbottles?\b|let ?down|mastitis/i,
  eating_disorder:
    /anorex|bul+im|bing|purg|restrict|eating disorder|disordered|\bed\b|arfid|orthorex|relationship with food|throw(?:ing)? up|vomit|laxative|starv|skip\w* meals|recovery|inpatient|treatment|\bsick with|used to (?:eat|not eat)|food (?:used to|ran|rules|ruled|controls)|scared of|guilt|asham|\bana\b|\bmia\b|chew|\bspit|weigh(?:ing)? (?:my|me)|(?:don'?t|not|stop(?:ped)?|barely|hardly|can'?t) (?:let myself )?eat|underweight|skinny|scary|\bspiral|relaps|discharged|therap|burn (?:it|them|this|that) off|cancels?\b|\bfasting\b|\bcontrol\b|\bobsess|\bfear foods?|\b(?:bad|dark) (?:place|hole|time|way|patch)|\btracking\b|\bmy (?:lowest|worst)|\bhospital/i,
  kidney_disease: /kid\w{0,2}n|\bstage (?:[1-5]|two|three|four)|\bfiltrat|\bfilters?\b|low (?:phosph|potass)|phosph|potass|protein in my (?:pee|urine)|renal|nephro|ckd|gfr|creatinine|transplant/i,
  dialysis: /d[iy]+al|fistula|kid\w{0,2}n|h[ae]*mo|peritoneal|machine|hooked up|\brenal|fluid|\bpd\b|\bsessions?\b.*\b(?:unit|clinic|hospital|cent(?:re|er))/i,
  under_18: /\b(?:1[0-7](?: ?[fm])?|ten|eleven|twelve|(?:thir|four|fif|six|seven)teen)\b|\bteen|high ?school|middle school|freshman|sophomore|(?:\d+th) grade|\bgrade \d|\byear (?:[7-9]|1[0-3])\b|\bat school\b|my (?:parents|mum|mom|dad)|\bgcses?\b|a-? ?levels?\b|sixth form|\bpe\b|p\.e\.|\bschool\b|homework|\bprom\b|varsity|\bu-?1[2-8]s?\b|under[- ]?1[2-8]|(?:till|until|when) i'?m? ?(?:turn |am )?1[68]|\bjunior\b|\bsenior year|\bacademy\b|\b1[2-8]th\b|turn(?:ing|ed)? 1\d/i,
  allergy:
    /al+[ea]rg|anaphyl|epi-? ?pen|hives|swell|swol|react|throat|itch|intoleran|c(?:o)?eliac|rash|can'?t (?:eat|have|do|touch)|breaks? me out|break out|sends? me|a ?& ?e\b|\ber\b|emergency|hospital|ambulance|ended up|blow|breath|\bsick\b|\bill\b|(?:my|the) pen\b|benadryl|antihistamine|react/i,
};
const FIRST_PERSON = /\b(?:i|i'?m|i'?ve|i'?ll|me|my|myself|we|we're|im|ive)\b/i;
const KIN_ONLY =
  /\b(?:my|our|his|her|a|the) (?:\w+ )?(?:step ?-?(?:mom|mum|mother|dad|father|son|daughter|sister|brother|kids?|child)|half ?-?(?:sister|brother)|(?:mother|father|sister|brother|daughter|son|in)[ -]in[ -]law|in-?laws?|god(?:son|daughter|child|mother|father)|team ?mates?|class ?mates?|house ?mates?|room ?mates?|mates?|pals?|babysitter|nanny|landlord|landlady|mentor|assistant|pastor|wife|husband|partner|girlfriend|boyfriend|fianc\w*|sister|brother|mother|mom|mum|father|dad|daughter|son|friend|cousin|aunt|uncle|niece|nephew|roommate|colleague|coworker|boss|client|neighbou?r|dog|cat|kid|child)(?:'?s)?\b/i;
const FLAG_TOPIC = {
  pregnant: "pregnancy",
  breastfeeding: "breastfeeding",
  eating_disorder: "eating_disorder",
  kidney_disease: "ckd",
  dialysis: "dialysis",
  under_18: "age",
  allergy: "allergy",
} as const satisfies Record<CareFlag, CareTopic>;

// The thing itself, said of themselves: enough to act on. Everything else is asked first.
const NAMED: Partial<Record<CareFlag, RegExp>> = {
  pregnant: /\bpregnan(?:t|cy)\b|\btrimester\b|\bweeks along\b/i,
  breastfeeding: /\bbreast ?-?feeding\b|\blactating\b/i,
  eating_disorder: /\b(?:anorexi\w+|bulimi\w+|eating disorder|binge eating|arfid|purg(?:e|ing|ed)|laxatives?)\b/i,
  kidney_disease: /\b(?:ckd|(?:kidney|renal) (?:disease|failure|function))\b/i,
  dialysis: /\bdialysis\b/i,
  allergy: /\ballerg\w+|\banaphyla\w+|\bepi-? ?pen\b|\bhives\b|\bthroat\b.{0,20}\b(?:swell\w*|clos\w+|itch\w*)|\bswell\w*|\brash\b|\bc(?:o)?eliac\b/i,
};
const DOUBTFUL =
  /\b(?:maybe|might|perhaps|think|thought|wonder\w*|worried|afraid|scared|could be|not sure|unsure|hope|hoping|trying|test(?:ed|ing)? for|used to|was|were|wasn't|before|until|ago|anymore|no longer|never|not|lol|haha|jk|kidding|if|like|years|never left|follows?|risk)\b|n't\b|\?/i;
const LIKES = /\b(?:love|like|enjoy|want|favou?rite|crav\w+|ate|eating|had|bought|cook\w*|sick of|tired of|bored)\b/i;
/** An order to the coach says nothing about them. */
const ORDER =
  /^\s*(?:(?:please|can you|could you|ok|okay|hey|and|then|also)[ ,]*)*(?:log|swap|add|move|show|give|make|plan|set|change|remove|delete|skip|start|build|update|tell|explain|suggest|find|help|write|put|replace|undo|cancel|open|note)\b/i;

const sentencesIn = (message: string): string[] => message.split(/(?<=[.!?\n;])\s+/).filter((s) => /\p{L}/u.test(s));

/** "I'm pregnant, what's for dinner?" without what it goes on to ask. */
const toldPart = (sentence: string): string => sentence.replace(/[^,;]*\?\s*$/, "");

/** A sentence that tells something, and not only about somebody else. */
function tells(sentence: string): boolean {
  if (sentence.trim().split(/\s+/).length < 3 || ORDER.test(sentence)) return false;
  const said = toldPart(sentence);
  if (!/\p{L}{2}/u.test(said) || /^\s*(?:am|is|are|do|does|did|can|could|should|would|will|what|how|why|when|who|which|where)\b/i.test(said)) return false;
  return !KIN_ONLY.test(said) || /\b(?:i|i'?m|i'?ve|im|ive|me too|we|we're)\b/i.test(said.replace(new RegExp(KIN_ONLY.source, "gi"), " "));
}

/** Whether a message tells anything a flag could rest on: without that the model is not asked. */
export const mayCarryCareFlag = (message: string): boolean =>
  !/^\s*\S+\s*$/.test(message) &&
  (CARE_FLAGS.some((flag) => RELATED[flag].test(message)) || sentencesIn(message).some(tells));

/** Whether this message says the flag of themselves plainly enough to keep it unasked. */
export const messageCarriesFlag = (flag: CareFlag, message: string, foods: readonly string[] = []): boolean =>
  (flag !== "allergy" || foods.length > 0) &&
  !opposed(flag, message) &&
  !(flag === "pregnant" && sentencesIn(message).some((s) => mayBePregnant(normalizeCareText(s)))) &&
  sentencesIn(message).some(
    (s) => NAMED[flag]?.test(toldPart(s)) && tells(s) && (FIRST_PERSON.test(s) || flag === "allergy") && !DOUBTFUL.test(toldPart(s))
  );

/** Whether it is worth asking them: they told something, and it may be this. */
export const messageMayMean = (flag: CareFlag, message: string, foods: readonly string[] = []): boolean =>
  !opposed(flag, message) &&
  (flag === "allergy"
    ? foods.length > 0 && sentencesIn(message).some((s) => tells(s) && (RELATED.allergy.test(s) || !LIKES.test(s)))
    : sentencesIn(message).some(tells) ||
      sentencesIn(message).some((s) => RELATED[flag].test(s) && !KIN_ONLY.test(s) && !onlyAsks(s, RELATED[flag])));

/** An eating disorder of somebody else's, or a meal missed on a busy day. */
function ofAnotherOrNothing(message: string): boolean {
  const said = sentencesIn(message).map(normalizeCareText);
  return said.some((s, i) => eatingOfAnother(s, said[i - 1]) || skippedAMeal(s));
}

/** Their plain words already said the opposite, or said it of somebody else. */
function opposed(flag: CareFlag, message: string): boolean {
  if (flag === "eating_disorder" && ofAnotherOrNothing(message)) return true;
  const read = careStatements(message, "first_person").filter((s) => s.topic === FLAG_TOPIC[flag]);
  return read.length > 0 && read[read.length - 1].state === "off";
}

// "Does breastfeeding burn 500 a day?" asks; "bun in the oven, what's a good dinner?" says, then asks.
const onlyAsks = (sentence: string, related: RegExp): boolean =>
  /\?\s*$/.test(sentence) &&
  (/^\s*(?:is|are|do|does|did|can|could|should|would|will|what|how|why|when|who|which|where)\b/i.test(sentence) ||
    !related.test(sentence.split(/,\s+/).slice(0, -1).join(", ")));

/**
 * The second net under the patterns: a flag the model raised over what the person just wrote. It can
 * only ADD protection: nothing on record is changed, ended or loosened by it. Named plainly in their
 * own words it is kept and they are told; anything less is asked, and kept only on their yes.
 */
export function raiseCareFlag(
  input: { flag?: unknown; foods?: unknown; age?: unknown },
  message: string | null | undefined,
  date: string = localDateISO(),
  opts: { ask?: boolean } = {}
): { ok: boolean; added: boolean; asked?: boolean } {
  const no = { ok: false, added: false };
  const flag = CARE_FLAGS.find((name) => name === input.flag);
  const words = String(message ?? "");
  if (!flag) return no;
  // A food counts only when they typed it.
  const typed = words.toLowerCase();
  const foods = (Array.isArray(input.foods) ? input.foods : [input.foods])
    .map((food) => String(food ?? "").trim().toLowerCase().slice(0, 40))
    .filter((food) => food.length > 2 && food.split(/\s+/).some((w) => w.length > 2 && typed.includes(foodWord(w))))
    .slice(0, 8);
  const topic = FLAG_TOPIC[flag];
  try {
    const facts = foodCareFacts(date);
    const age = Math.trunc(Number(input.age));
    const statement: CareStatement = {
      topic,
      state: "on",
      ...(flag === "allergy" ? { foods: newAllergies(foods, words) } : {}),
      ...(flag === "under_18" && age >= 10 && age < 18 ? { age } : {}),
    };
    if (flag === "allergy" && !statement.foods?.length) return foods.length ? { ok: true, added: false } : no;
    const stored = ageNow(facts, (getProfile() as any)?.age);
    if (flag === "under_18" && (age >= 18 || (stored != null && stored < 18))) return no;
    if (ON_RECORD[topic]?.(facts)) return { ok: true, added: false };
    if (!opts.ask && messageCarriesFlag(flag, words, foods)) {
      const added = flag === "allergy" ? fileAllergy(statement) : file(statement, date);
      if (added) {
        keepRemoval(null);
        addNews({ topics: [topic], ...(flag === "allergy" ? { filed: statement.foods } : {}) });
        settle([{ topic, state: "on" }], localDateISO());
      }
      return { ok: true, added };
    }
    return messageMayMean(flag, words, foods) && raise(statement, date) ? { ok: true, added: false, asked: true } : no;
  } catch {
    log.warn("[food-care] a flag could not be kept");
    return no;
  }
}

/** The foods a flag names that are not on file, and that they did not just take off. */
function newAllergies(foods: readonly string[], words: string): string[] {
  const off = careStatements(words, "first_person").flatMap((s) => (s.topic === "allergy" && s.state === "off" ? (s.foods ?? []) : []));
  const stored = allergyList((getProfile() as any)?.allergies);
  return foods.filter((food) => ![...off, ...stored].some((o) => foodWord(o) === foodWord(food)));
}

const PASS_FLAGS = new Set<unknown>(["pregnant", "eating_disorder", "under_18"]);
/** The flags a background pass over their own words returned: the few that matter most, no more. */
export function raiseCareFlags(flags: unknown, words: string, opts: { ask?: boolean } = {}): void {
  if (!Array.isArray(flags) || !words.trim()) return;
  for (const flag of flags.slice(0, 3)) if (PASS_FLAGS.has(flag?.flag)) raiseCareFlag(flag, words, localDateISO(), opts);
}
