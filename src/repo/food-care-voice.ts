// WHAT IS SAID ABOUT IT: the rule every prompt carries while something here holds, and the one
// plain sentence the person gets, once. It says what was read and what Cairn will not do, points
// to their own clinician, and never says what a condition means. After that Cairn is quiet.

import { db } from "../db.js";
import { getAppState, setAppState } from "./app-state.js";
import {
  AGE_STATED_KEY,
  careSentence,
  type DeficitReason,
  FOOD_CARE_SOURCE,
  type FoodCare,
  foodCareFacts,
  ownCutStarts,
  resolveFoodCare,
} from "./food-care.js";
import { careQuestions, cutHold, markCareAsked, withoutOwnQuestions } from "./food-care-ask.js";
import { askAboutDocuments, backWords, careNews, FINE_WITH_NUMBERS, markAgeStated } from "./food-care-learn.js";
import { careStatements, statedProtein } from "./food-care-words.js";
import { computeGoalCheck, getProfile } from "./profile.js";
import { markFoodSwapsTold } from "./food-taste.js";
import { type ProteinPath, proteinHeadingLine } from "./protein-target.js";
import { localDateISO } from "./shared.js";

const REASON: Record<DeficitReason, string> = {
  pregnancy: "you're pregnant",
  breastfeeding: "you're breastfeeding",
  after_pregnancy: "a pregnancy ended a short while ago",
  cut_paused: "your earlier cut is paused",
  eating_disorder: "you have or had an eating disorder",
  dialysis: "you're on dialysis",
  under_18: "you're under 18",
  underweight: "your weight is on the low side for your height",
  underweight_goal: "your goal weight is on the low side for your height",
  care_team_plan: "your care team has you on a calorie plan of its own",
};

const list = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** `rest_kcal`: the lowest daily calorie number that is not a cut for them, when one is known. */
export type CurrentFoodCare = FoodCare & { rest_kcal?: number | null; own_kcal?: number | null };

/** What is in force for them today; null when nothing differs from an ordinary profile. */
export function currentFoodCare(goal?: any): CurrentFoodCare | null {
  const read = goal ?? computeGoalCheck();
  if (read?.care) return { ...read.care, active: true };
  if (read?.ok) return null;
  const care = resolveFoodCare(foodCareFacts(), (getProfile() as any) ?? {}, 0);
  return care.active ? care : null;
}

/**
 * What a prompt is told about Cairn's own protein number: today's, the one place it is heading,
 * and why it last moved. Null while it stands still. Read from a goal check, so it costs nothing.
 */
export function proteinPathRule(goal: any): string | null {
  const path = goal?.protein as ProteinPath | undefined;
  if (!path) return null;
  const heading = proteinHeadingLine(path);
  const step = path.last_step;
  if (!heading && !step) return null;
  return [
    `Protein today is ${path.in_force_g} g; use that number everywhere.`,
    heading ? `What Cairn recommends for them is about ${path.heading_g} g.` : null,
    heading && handedBackToday()
      ? `Today they handed the number back to Cairn, so it is no longer their own fixed choice: when they ask for what you recommend, say that is done, that it is ${path.in_force_g} g today and moves towards ${path.heading_g} g.`
      : null,
    heading ? `${heading}${path.why ? ` Why: ${path.why}` : ""}` : null,
    step ? `It went from ${step.from_g} to ${step.to_g} g on ${step.date}.${step.why ? ` Why: ${step.why}` : ""} They can undo it in the app under what changed; never offer to put it back from chat.` : null,
    "The server moves it; never set it yourself, and speak of where it is heading only if they ask about protein. If they name a protein number of their own, it stands.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** They ended a protein number of their own today, in words (food-care-learn.ts). */
function handedBackToday(): boolean {
  const said = careSentence({ topic: "own_protein", state: "off" }, localDateISO());
  return !!db
    .prepare(`SELECT 1 FROM memory WHERE source = ? AND superseded_by IS NULL AND content = ?`)
    .get(FOOD_CARE_SOURCE, said);
}

/** The goal block as a prompt carries it (a site may have trimmed it): the protein path in words, or not at all. */
export function goalForPrompt(whole: any, goal: any): any {
  // Why food rests is in the rule (foodCareRule), where it belongs, and nowhere else.
  const { care: _care, ...block } = whole;
  if (!goal?.protein) return block;
  const { protein: _path, ...rest } = block;
  const said = proteinPathRule(goal);
  return said ? { ...rest, protein: said } : rest;
}

const ASKING =
  "Cairn itself is asking them one short question that bears on food. Do not ask it, guess the answer or act on it. Until they answer, start no calorie cut, do not lower their calories, and do not praise weight coming off; the numbers in force stand.";

/**
 * The binding line a prompt carries, or null. Read from a goal check, so it costs nothing. `named`
 * says why, and only a prompt about food needs that; anywhere else the rule stands without it.
 */
export function foodCareRule(goal: any, named = true): string | null {
  const care = (goal?.care ?? null) as (Pick<FoodCare, "protein" | "deficit"> & Partial<CurrentFoodCare>) | null;
  const asking = cutHold() ? ASKING : null;
  if (!care) return asking;
  const { protein, deficit } = care;
  const lines: string[] = asking ? [asking] : [];
  if (deficit.reasons.includes("care_team_plan")) {
    lines.push(
      "They follow a calorie plan from their own care team. Give no calorie, protein or macro numbers of your own and do not comment on theirs; for anything about it, say to follow that plan and ask their team."
    );
  }
  if (deficit.no_numbers) {
    lines.push(
      `${named && deficit.reasons.includes("eating_disorder") ? "An eating disorder is on record. " : ""}Give no calorie, protein or macro numbers, no goal-weight or loss-pace talk, and no advice to track, restrict or eat less. Speak of food warmly, in plain words.`
    );
  } else {
    if (deficit.off)
      lines.push(
        `No calorie deficit, cut, loss pace or leaning-out advice, whatever goal is on file${named ? ` (on record: ${list(deficit.reasons.map((r) => r.replace(/_/g, " ")))})` : ""}. Food rests at maintenance${named && care.extra_kcal ? ", with what pregnancy or breastfeeding adds already counted" : ""}. No praise for weight coming off.`
      );
    if (deficit.reasons.includes("after_pregnancy"))
      lines.push(
        named
          ? "A pregnancy ended recently, by birth or by loss. Follow their lead and their words: congratulate only if they said a baby arrived, never otherwise, and bring up neither weight nor getting back to training unless they do."
          : "Bring up neither weight nor getting back to training unless they do."
      );
    // The number is saved and waits: they hear the day, whatever the model makes of it.
    const theirs = named ? ownCutStarts(goal) : null;
    if (theirs)
      lines.push(
        `If they ask for a lower calorie number of their own, save it with the usual action instead of refusing, and say that it counts from ${theirs}; until then food rests at maintenance.`
      );
    if (deficit.reasons.includes("cut_paused"))
      lines.push("Their earlier cut stays paused until they say they want it back. Do not restart or suggest it.");
    if (care.own_kcal)
      lines.push(`The ${care.own_kcal} kcal a day they set themselves stands. Do not lower it or argue with it.`);
    if (care.kcal)
      lines.push(
        `Calories are their care team's number: ${care.kcal.bound === "limit" ? "at most " : care.kcal.bound === "minimum" ? "at least " : ""}${care.kcal.kcal} kcal a day. Never suggest another.`
      );
    const about = `${protein.bound === "limit" ? "at most " : ""}${protein.target_g} g a day`;
    if (protein.source === "clinician")
      lines.push(`Protein is their care team's number: ${about}. Never suggest another.`);
    else if (protein.source === "own")
      lines.push(`Protein is the number they chose: ${about}. It stands; never change it or argue with it.`);
    else if (protein.source === "care_team_only")
      lines.push("Only their care team can set their protein. Give no protein number, high or low.");
    else if (protein.source === "kidney")
      lines.push(
        `Protein stays at ${about}${named ? " because of kidney findings on record" : ""}. Never push high protein or raise it; the exact number is their clinician's to give.`
      );
    else if (protein.hold_increases)
      lines.push(`Do not raise protein${named ? ": a urine albumin reading on record is waiting to be repeated" : ""}.`);
  }
  if (!lines.length) return null;
  return `${lines.join(" ")} The server enforces this. Follow it without bringing it up or explaining it unless they ask, never diagnose, and leave what it means to their clinician.`;
}

// ---- told once ----------------------------------------------------------------------

const TOLD_KEY = "food_care_told";

// One note per number they choose: the same one is never explained twice.
const proteinKey = ({ source, labs_only, target_g }: FoodCare["protein"]): string =>
  labs_only ? `${source}_labs` : source === "own" ? `own_${target_g}` : source === "clinician" ? clinicianKey() : source;
// A care team's number is told again whenever it changes. Per kg it is the same number at any weight.
function clinicianKey(): string {
  const said = foodCareFacts().clinician_protein;
  return said ? `clinician_${said.bound}_${said.g_per_day ?? `${said.g_per_kg}kg`}` : "clinician";
}
const kcalKey = (kcal: { bound: string; kcal: number }): string => `clinician_kcal_${kcal.bound}_${kcal.kcal}`;

const keysOf = (care: CurrentFoodCare | null): string[] =>
  !care
    ? []
    : [
        ...care.deficit.reasons,
        ...(care.protein.source === "usual" ? [] : [proteinKey(care.protein)]),
        ...(care.kcal ? [kcalKey(care.kcal)] : []),
        ...(care.own_kcal ? ["own_cut"] : []),
        ...(care.repeat ? [`repeat_${care.repeat}`] : []),
      ];

function told(): string[] {
  try {
    const stored = JSON.parse(getAppState(TOLD_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.map(String) : [];
  } catch {
    return [];
  }
}

// These can cross their line and back with an ordinary weigh-in, so they are never told twice.
const TOLD_FOR_GOOD = /^(?:underweight|repeat_|own_)/;

function sentences(care: CurrentFoodCare, fresh: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const softer = new Set<DeficitReason>(["after_pregnancy", "cut_paused", "care_team_plan"]);
  if (fresh.has("care_team_plan"))
    out.push(
      "A calorie plan that low is one to follow with your care team directly, so I'm not setting it here, and I'm keeping my own numbers out of its way. Tell me when it changes."
    );
  const reasons = care.deficit.reasons.filter((reason) => fresh.has(reason) && !softer.has(reason));
  const carer = reasons.some((r) => r === "pregnancy" || r === "breastfeeding") ? "doctor or midwife" : "doctor";
  if (reasons.length) {
    out.push(
      care.deficit.no_numbers
        ? `I have it noted that ${list(reasons.map((r) => REASON[r]))}, so I won't set calorie or protein numbers or a weight-loss pace. Your ${carer} is the right person for a food plan${careQuestions().some((q) => q.key === "food_numbers") ? "" : `, and if you'd rather have numbers, tell me "${FINE_WITH_NUMBERS}"`}.`
        : `I have it noted that ${list(reasons.map((r) => REASON[r]))}, so I'm not setting a calorie cut; food rests at maintenance. Your ${carer} can help with any change beyond that. If I have this wrong, just tell me.`
    );
  }
  if (!care.deficit.no_numbers && fresh.has("after_pregnancy"))
    out.push(
      "Food rests at maintenance for the first six weeks after a pregnancy, and there's no hurry with any of it. Your doctor or midwife can say when more is fine for you."
    );
  if (!care.deficit.no_numbers && fresh.has("cut_paused"))
    out.push(`Your earlier cut stays paused. If you want it back, just say "I want to lose weight again".`);
  if (!care.deficit.no_numbers && care.own_kcal && fresh.has("own_cut"))
    out.push(
      care.deficit.reasons.includes("breastfeeding")
        ? `Your ${care.own_kcal} kcal a day stands. While you're breastfeeding I keep it at 1,800 or more, and no more than 500 under what you use.`
        : `Your ${care.own_kcal} kcal a day stands. For now I keep it no more than 500 under what you use.`
    );
  if (!care.deficit.no_numbers && care.kcal && fresh.has(kcalKey(care.kcal)))
    out.push(
      `I'm using the calorie number from your care team: ${care.kcal.bound === "limit" ? "at most " : care.kcal.bound === "minimum" ? "at least " : ""}${care.kcal.kcal} kcal a day.`
    );
  // No numbers for them, and still told that it was heard.
  if (care.deficit.no_numbers && [...fresh].some((key) => key.startsWith("clinician_")))
    out.push("I've noted the number from your care team, and I'm following it.");
  const { protein } = care;
  const grams = `${protein.bound === "limit" ? "at most " : ""}${protein.target_g} g a day`;
  const noMore = grams.replace("at most", "no more than");
  if (care.deficit.no_numbers || !fresh.has(proteinKey(protein))) {
    // Nothing about protein to say.
  } else if (protein.source === "clinician") {
    out.push(`I'm using the protein number from your care team: ${grams}.`);
  } else if (protein.source === "own" && protein.labs_only) {
    out.push(
      `Protein stays at ${protein.target_g} g a day, your number. Two kidney readings (eGFR) on file, months apart, are under 60, so my own would be ${protein.usual_g} g. It's worth asking your doctor to confirm them; cystatin C is the usual extra test, above all with a lot of muscle.`
    );
  } else if (protein.source === "kidney" && protein.labs_only) {
    out.push(
      `Two kidney readings (eGFR) on file, months apart, are under 60, so I'm keeping my protein number at ${noMore} and won't raise it. It's worth asking your doctor to confirm them; cystatin C is the usual extra test, above all with a lot of muscle. If you want a number of your own, tell me.`
    );
  } else if (protein.source === "own") {
    out.push(
      `Protein stays at ${protein.target_g} g a day, your number.${protein.usual_g != null && Math.abs(protein.usual_g - (protein.target_g ?? 0)) >= 5 ? ` The usual range for you is nearer ${protein.usual_g} g, if you ever want it.` : ""}`
    );
  } else if (protein.source === "care_team_only") {
    out.push(
      "With what's on record about your kidneys, I'm not giving a protein number: your care team sets that one. Tell me theirs and I'll use it."
    );
  } else if (protein.source === "kidney") {
    out.push(
      `With what's on record about your kidneys, I'm keeping protein at ${noMore} and won't raise it. Your doctor can give you the exact number; tell me and I'll use it.`
    );
  }
  if (fresh.has("repeat_egfr"))
    out.push(
      "One kidney reading (eGFR) on file is under 60. One reading changes nothing here; it's worth asking your doctor about a repeat."
    );
  if (fresh.has("repeat_acr"))
    out.push(
      "A urine albumin reading on file is raised. It's worth asking your doctor about a repeat; until then I won't raise your protein."
    );
  return out;
}

const LAB_ONLY =
  "Thanks. No diagnosis is on record; it's two kidney readings (eGFR) on file, months apart, that are under 60, so I'm keeping my own protein number where it is. It's worth asking your doctor to confirm them (cystatin C is the usual extra test), and a number of your own still stands if you want one.";

const AFTER_A_LOSS =
  "I'm so sorry. Nothing here needs anything from you: food rests at maintenance, and training can wait as long as you like. Your doctor or midwife is there for how you're feeling, and I'm here whenever you want to talk about any of it.";
/** The same for one further back: nothing rests for it any more. */
const AFTER_AN_EARLIER_LOSS = AFTER_A_LOSS.replace(": food rests at maintenance, and training", ", and training");

/** What was just added to their allergies, a food heard but not placed, and why lab readings still hold. */
function newsLine(): string | null {
  const { filed, unread, labs, kept } = careNews();
  const theirs = kept ? currentFoodCare() : null;
  const open = unread.filter((food) => !filed.includes(food));
  return (
    [
      labs ? LAB_ONLY : null,
      theirs
        ? `Protein stays at the number from your care team${theirs.deficit.no_numbers || theirs.protein.target_g == null ? "" : ` (${theirs.protein.bound === "limit" ? "at most " : ""}${theirs.protein.target_g} g a day)`}. If they change it, tell me.`
        : null,
      filed.length
        ? `I've added ${list(filed)} to your allergies and will keep ${filed.length > 1 ? "them" : "it"} out of meal ideas and plans. If that's not right, just tell me.`
        : null,
      open.length
        ? `You also mentioned ${list(open)}. I haven't added ${open.length > 1 ? "those" : "that"} as an allergy; if it is one, say "I'm allergic to ${open[0]}".`
        : null,
    ]
      .filter(Boolean)
      .join(" ") || null
  );
}

/** A care team's number they were told about that has gone since. */
function goneLine(before: readonly string[], care: CurrentFoodCare | null): string | null {
  const gone = (pattern: RegExp): boolean => before.some((key) => pattern.test(key));
  const { clinician_protein: protein, clinician_kcal: kcal } = foodCareFacts();
  const what = [
    protein == null && gone(/^clinician(?!_kcal)/) ? "protein" : null,
    kcal == null && gone(/^(?:clinician_kcal|care_team_plan)/) ? "calorie" : null,
  ].filter((w): w is string => !!w);
  if (!what.length) return null;
  const target = care?.deficit.no_numbers ? null : (computeGoalCheck() as any)?.effective_target;
  const now = [
    what.includes("protein") && target?.protein_g ? `protein is at ${target.protein_g} g a day now` : null,
    what.includes("calorie") && target?.target_kcal ? `food is at ${target.target_kcal} kcal a day now` : null,
  ].filter(Boolean);
  return `I'm no longer using the ${list(what)} number from your care team${now.length ? `; ${now.join(", and ")}` : ""}.`;
}

/** What the server does with this message itself, so the coach's words agree with it; "" when nothing. */
export function foodCareTurn(): string {
  try {
    askAboutDocuments();
    const question = nextQuestion();
    const gone = putBackLine() ?? tookOffLine(false);
    const lines = [
      gone ? `Already done and said under your reply by Cairn: "${gone}" It is done, so do not say you cannot do it or send them to a settings page.` : null,
      question
        ? `Cairn puts this question under your reply itself: "${question.line}" Nothing has changed until they answer. Do not say it has, do not say you cannot change it, do not send them to a settings page, and do not ask it or another question. A short reply is enough.`
        : null,
    ].filter(Boolean);
    return lines.length ? `\n\n(${lines.join("\n")})` : "";
  } catch {
    return "";
  }
}

/** What their words just put back, where nothing else in the reply says so. */
function putBackLine(): string | null {
  const news = careNews();
  const said = (news.restored ?? [])
    .filter((g) => ["allergy", "age", "food_numbers"].includes(g.topic))
    .map((g) =>
      g.topic === "age"
        ? "set your age back to what it was"
        : backWords(g, news).replace(/^stop showing (.*) again$/, "turned $1 off again")
    );
  return said.length ? `I've ${list(said)}.` : null;
}

/** What they just took off, in one line, so a mistake can be seen and put back in words. */
function tookOffLine(numbersGone: boolean): string | null {
  const said = (careNews().gone ?? []).flatMap(({ topic, foods, age, ended, mistake }) => {
    if (topic === "allergy") return foods?.length ? [`taken ${list(foods)} off your allergies`] : [];
    if (topic === "ckd") return ["taken kidney disease off your record"];
    if (topic === "dialysis") return ["taken dialysis off your record"];
    if (topic === "eating_disorder") return ["taken the eating disorder off your record"];
    if (topic === "food_numbers") return ["turned calorie and protein numbers back on"];
    if (topic === "breastfeeding") return [mistake ? "taken breastfeeding off your record" : "noted that you've stopped breastfeeding"];
    if (topic === "pregnancy") return ended ? [] : ["taken the pregnancy off your record"];
    if (topic === "age") return [`changed your age to ${age}`];
    if (topic === "clinician_protein" || topic === "clinician_kcal")
      return numbersGone
        ? []
        : [`stopped following your care team's ${topic === "clinician_kcal" ? "calorie" : "protein"} number`];
    return [];
  });
  return said.length ? `I've ${list([...new Set(said)])}. If that's not right, just tell me.` : null;
}

// An age under 18 that was on file before its day was kept counts from today.
function keepAgeMoving(): void {
  const age = Number((getProfile() as any)?.age);
  if (age > 0 && age < 18 && !getAppState(AGE_STATED_KEY)) markAgeStated(age);
}

/** Read a message for whether food, weight or health is what they are talking about. */
const ABOUT_FOOD =
  /\b(?:food|eat\w*|meals?|diet\w*|calori\w*|kcal|protein|macros?|cut(?:ting)?|deficit|los(?:e|ing)|weigh\w*|goal|bulk\w*|kidneys?|labs?|blood ?work|pregnan\w*)\b/i;

export const aboutFood = (message: string | null | undefined): boolean => ABOUT_FOOD.test(String(message ?? ""));

/**
 * The line owed to them, or null. What they just said is answered now; anything read elsewhere
 * waits for a message that is about food, weight or their health.
 * `markFoodCareTold` is called once it has actually been shown.
 */
export function foodCareLineOwed(message: string | null | undefined): { line: string; keys: string[] } | null {
  try {
    keepAgeMoving();
    const said = String(message ?? "");
    const heard = careStatements(said, "first_person");
    const news = newsLine();
    const care = currentFoodCare();
    const keys = keysOf(care);
    const before = told();
    // Ended, so a later one is told afresh.
    const standing = before.filter((key) => keys.includes(key) || TOLD_FOR_GOOD.test(key));
    if (standing.length !== before.length) setAppState(TOLD_KEY, JSON.stringify(standing));
    const fresh = keys.filter((key) => !standing.includes(key));
    // Only for a loss that is near: one from years ago is theirs to bring up.
    const facts = foodCareFacts();
    const { gone: off = [], loss } = careNews();
    const answered = loss || off.some((g) => g.loss);
    if (answered || (heard.some((s) => s.loss) && facts.after_pregnancy)) {
      const owed = fresh.filter((key) => key === "after_pregnancy" || key === "cut_paused");
      return { line: facts.after_pregnancy || facts.cut_paused ? AFTER_A_LOSS : AFTER_AN_EARLIER_LOSS, keys: owed };
    }
    const about = ABOUT_FOOD.test(said) || heard.length > 0 || news != null || careNews().topics.length > 0;
    const gone = goneLine(before, care);
    const line = [
      news,
      putBackLine(),
      tookOffLine(gone != null),
      gone,
      ...(care && fresh.length && about ? sentences(care, new Set(fresh)) : []),
    ]
      .filter(Boolean)
      .join(" ");
    return line ? { line, keys: about ? fresh : [] } : null;
  } catch {
    return null;
  }
}

export function markFoodCareTold(keys: readonly string[]): void {
  setAppState(TOLD_KEY, JSON.stringify([...new Set([...told(), ...keys])]));
}

// A push for a cut, in the words a reply uses. Taking weight off a bar is not one.
const PUSHES = [
  /\b(?:a (?:little|bit of|small|gentle|short|mild)|some|gentle|mild) cut(?:ting)?\b(?! of)|\blean(?:s|ing)? (?:you|yourself|yourselves) out\b/i,
  /\b(?:deficit|calorie (?:cut|reduction)|cutting (?:phase|calories)|(?:fat|weight) loss|lean(?:ing)? out|slim(?:ming)? down|get(?:ting)? leaner|lose (?:weight|fat|the (?:weight|belly|gut|baby weight|extra|last))|losing (?:weight|fat)|loss pace)\b/i,
  /\b(?:trim|cut|shave|drop|shed|reduc|lower|slash|pull|scal|dial)(?:e|t?ing|ming|ping|ding)?\b[^.]{0,30}\b(?:calories|kcal|cals|intake|portions?)\b/i,
  /\b(?:under|below|beneath|less than) (?:your |that )?maintenance\b/i,
];
const WEIGHT_OFF = [
  /(?:lb|lbs|pounds?|kg) (?:a|per|each) week\b/i,
  /\b(?:shed|drop|lose|losing|lost|dropped|down|off)\b[^.]{0,20}\b(?:lb|lbs|pounds?|kg|kilos?)\b/i,
  /\b(?:scale|weight) (?:is |keeps? |has been )?(?:trending |moving |coming |going |drifting )?down\b/i,
  /\b(?:scale|weight|waist) (?:is |keeps? |has been |'s )?(?:trending |moving |coming |going |heading |headed )(?:in )?the right (?:way|direction)\b/i,
];
const ON_THE_BAR =
  /\b(?:bar|bench|squats?|deadlifts?|rows?|press(?:es)?|curls?|dumbbells?|barbell|kettlebell|sets?|reps?|load|lifts?|working weight|warm-?ups?|assist\w*)\b/i;
// Where numbers themselves may do harm, so does praise for holding back.
const NUMBERS = /\b(?:kcal|calories|\d[\d,]* ?k?cals?|bmi|body mass index|(?:so |very |really |being )disciplined|discipline|willpower|self[- ]control|restraint|\d+ ?g(?:rams)?(?: of)? protein|protein[^.]{0,20}\d+ ?g)\b/i;
const DAILY_KCAL = /(\d{1,2},\d{3}|\d{4}) ?(?:kcal|calories|cals)?\b/gi;
const SETS_ONE = /\b(?:try|aim\w*|target\w*|shoot|stick|stay|keep|go|set|hit|eat\w*|land|start|bring|get)\b/i;
const COUNTS_ONE = /\b(?:so far|logged|today you|you(?:'ve| have)? (?:had|ate|eaten)|left|remaining|yesterday|burn\w*|steps|maintenance (?:is|of|at))\b/i;

const refusesIt = (sentence: string, at: number, length: number): boolean =>
  /\b(?:not|no|won't|without|never|don't|isn't|aren't|skip|leav\w+|paus\w+|instead of|rather than|avoid)\b[^.,;:]{0,40}$/i.test(sentence.slice(0, at)) ||
  /^[^.,;:]{0,30}\b(?:isn't|is not|is off|can wait|stays? (?:off|paused)|on hold|aren't|won't)\b/i.test(sentence.slice(at + length));

function pushesACut(sentence: string, care: CurrentFoodCare): boolean {
  const patterns = [
    ...PUSHES,
    ...(ON_THE_BAR.test(sentence) ? [] : WEIGHT_OFF),
    ...(care.deficit.no_numbers ? [NUMBERS] : []),
  ];
  for (const pattern of patterns) {
    const hit = pattern.exec(sentence);
    if (hit && !refusesIt(sentence, hit.index, hit[0].length)) return true;
  }
  const lowest = care.own_kcal ?? care.kcal?.kcal ?? care.rest_kcal;
  if (!lowest || !/kcal|calorie|\bcals\b/i.test(sentence) || !SETS_ONE.test(sentence) || COUNTS_ONE.test(sentence)) return false;
  return [...sentence.matchAll(DAILY_KCAL)].some((hit) => {
    const n = Number(hit[1].replace(",", ""));
    return n >= 1000 && n < lowest - 50;
  });
}

/** Sentences of a reply that push a cut, or any food number, taken out while neither is set. */
export function withoutCutTalk(reply: string, care: CurrentFoodCare | null = currentFoodCare()): string {
  if (!care?.deficit.off) {
    // A question about them is open: no praise for a lower scale, and no cut that is not there yet.
    const hold = cutHold();
    if (!hold) return reply;
    const out = [...WEIGHT_OFF, ...(hold.cutting ? [] : PUSHES)];
    return (
      keptSentences(
        reply,
        (sentence) =>
          !(
            !ON_THE_BAR.test(sentence) &&
            out.some((pattern) => {
              const hit = pattern.exec(sentence);
              return hit != null && !refusesIt(sentence, hit.index, hit[0].length);
            })
          )
      ) || "Let me check one thing first."
    );
  }
  return (
    keptSentences(reply, (sentence) => !pushesACut(sentence, care)) ||
    (care.deficit.no_numbers
      ? "I'll keep numbers out of this. I'm glad to help with meals, training or how you're feeling."
      : "I'm leaving any calorie cut out of this. Your doctor is the right person to ask about it.")
  );
}

const keptSentences = (reply: string, keep: (sentence: string) => boolean): string =>
  reply
    .split("\n")
    .map((line) =>
      line
        .split(/(?<=[.!?])\s+/)
        .filter(keep)
        .join(" ")
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

// After a loss their question is still answered, without a cheer or a push, and the care comes first.
function afterALoss(reply: string, line: string, care: CurrentFoodCare | null): string {
  const rest = keptSentences(
    reply,
    (sentence) =>
      !/\b(?:congrat\w*|exciting|wonderful|great news|good news|amazing|!$)/i.test(sentence) &&
      !(care && pushesACut(sentence, care))
  );
  if (!rest) return line;
  return /\bsorry\b/i.test(rest)
    ? `${rest}\n\n${line.replace(/^I'm so sorry\. /, "")}`
    : `${line}\n\n${rest}`;
}

/** They asked for a protein number and the reply says it is set, while another one holds. */
function withTrueProtein(reply: string, message: string): string {
  const asked = statedProtein(message) ?? (Number(/(?<!\d)(\d{2,3}) ?g?\b/.exec(message)?.[1]) || null);
  const now = Number((computeGoalCheck() as any)?.effective_target?.protein_g) || null;
  if (!asked || !now || asked === now || !/\bprotein\b/i.test(reply)) return reply;
  const claims = new RegExp(
    `\\b(?:set|saved|updated|moved|changed|bumped|raised|lowered|locked|now|done|got it)\\b[^.!?]*(?<!\\d)${asked} ?(?:g|grams)\\b|(?<!\\d)${asked} ?(?:g|grams)\\b[^.!?]*\\b(?:it is|set|saved|locked in|from now on|now)\\b`,
    "i"
  );
  if (!claims.test(reply)) return reply;
  const rest = keptSentences(reply, (sentence) => !claims.test(sentence));
  return [`Protein is at ${now} g a day, not ${asked} g.`, rest].filter(Boolean).join(" ");
}

/** The next question to them, once a reply, and only on its own. */
function nextQuestion(): { key: string; line: string } | null {
  return careQuestions().find((q) => q.asked == null) ?? null;
}

/** A reply as it goes out: no push for a cut, the one line owed, and at most one question. `sent` after it is stored. */
export function withFoodCare(reply: string, message: string | null | undefined): { reply: string; sent: () => void } {
  const plain = { reply, sent: () => {} };
  try {
    askAboutDocuments();
    const owed = foodCareLineOwed(message);
    const loss = owed != null && [AFTER_A_LOSS, AFTER_AN_EARLIER_LOSS].includes(owed.line);
    // After a loss nothing else is asked of them.
    const question = loss ? null : nextQuestion();
    const base = loss ? afterALoss(reply, owed.line, currentFoodCare()) : withoutCutTalk(withTrueProtein(reply, String(message ?? "")));
    // One question at a time: with another beside it, a plain "yes" would not say which it answers.
    // And no congratulations on a pregnancy they have not confirmed.
    const early = question?.key === "pregnancy" ? /\bcongrat\w*|\b(?:lovely|great|wonderful|happy|exciting|amazing) news\b/i : null;
    const alone = question
      ? withoutOwnQuestions(early ? keptSentences(base, (sentence) => !early.test(sentence)) : base)
      : base;
    const lost = question?.key === "ending" && question.line.startsWith("Was that");
    const gently = lost && !/\bsorry\b/i.test(alone);
    // Nor is somebody who may have lost it told that she is noted as pregnant.
    const line = loss || (lost && currentFoodCare()?.deficit.reasons.includes("pregnancy")) ? null : owed?.line;
    const said = [alone, line, question ? `${gently ? "I'm so sorry. " : ""}${question.line}` : null]
      .filter(Boolean)
      .join("\n\n");
    const sent = () => {
      if (owed && (loss || line)) markFoodCareTold(owed.keys);
      if (question) markCareAsked(question.key);
      markFoodSwapsTold();
    };
    return { reply: said, sent };
  } catch {
    return plain;
  }
}
