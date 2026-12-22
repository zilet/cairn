// A SHORT SUPPORT BLOCK for someone 65 or over, or who has stated low bone density or
// falls that speak for their footing: balance, one lower-body lift done with quick intent, and moderate impacts, which wait while falls are the reason.
//
// Pure and deterministic: plain values in, a block or null out. No DB, clock or agent.
// It only ever ADDS. Age is never a brake, so nothing here carries, lowers or caps a
// load, a set count or a readiness read, and nothing may be derived from it that does.
// The profile's sex is deliberately not an input (that column defaults to 'male').
//
// The two directions of error are not the same, so they are read differently:
//   - a condition that ADDS the block must be clearly the athlete's own: not negated,
//     not someone else's, not a worry or a wish to prevent it;
//   - a condition that REMOVES impacts counts unless it is plainly negated or plainly
//     someone else's, and a "maybe" counts.
// Informational, never medical advice; basis in coachingEvidence.ts.

import { namesOtherPerson } from "../chatRouting.js";
import { symptomAreaVocabularyLabels } from "./symptom-area.js";

export const AGE_WORK_MIN_AGE = 65;

export interface Statement {
  text: string;
  /** The day it was said, or the event it describes began. Unknown when absent. */
  on?: string | null;
}

export interface AgeWorkInput {
  age: number | null | undefined;
  /** The athlete's own sentences: profile notes, context events, remembered facts. */
  statements?: ReadonlyArray<Statement | string | null | undefined>;
  /** The day being read, YYYY-MM-DD: what makes a fall recent. */
  today?: string;
  /** Areas with ACTIVE pain, as labels or words; the caller owns what "active" means. */
  active_pain_areas?: ReadonlyArray<string | null | undefined>;
  /** Structured pregnancy or early post-partum state, when the caller holds one. */
  pregnant_or_postpartum?: boolean;
}

export type AgeWorkReason = "age" | "bone" | "falls";
export type AgeWorkImpact = "none" | "heel_drops" | "heel_drops_and_hops";

export interface AgeWorkItem {
  key: "single_leg_stand" | "tandem_walk" | "sit_to_stand" | "quick_intent_lift" | "heel_drops" | "low_hops";
  kind: "balance" | "power" | "impact";
  title: string;
  detail: string;
}

export interface AgeWorkBlock {
  /** Why it is offered. Machine register; never spoken to the athlete. */
  reasons: AgeWorkReason[];
  impact: AgeWorkImpact;
  title: string;
  note: string;
  items: AgeWorkItem[];
}

// ---------- reading statements ----------

const CLAUSE_SPLIT = /[.!?;\n]+|\b(?:but|however|though|although|whereas)\b/i;
const NEGATOR = /\b(?:no|not|never|none|nor|without|denies|denied|negative for|free of|ruled out)\b|n't\b/gi;
// Words that end a negation's reach: "I can't run because of my fracture" negates nothing about it.
const NEGATION_BREAK =
  /\b(?:because|since|due|so|with|after|from|except|yet|new|and i|and now|i have|i had|i've|i do|i am|i'm|my)\b/i;
const NEGATED_AFTER = /^\s*(?:[:\-–]\s*|(?:was |is |has been )?)(?:ruled out|negative|none\b|no(?=\s*(?:$|,)))/i;
const UNCERTAIN = /\b(?:not sure|unsure|don't know|do not know|might|maybe|possible|possibly|suspected|may have)\b/i;
const OTHER_PRONOUN = /\b(?:he|she|they)(?:'s|'ve)?\b|\b(?:his|her|their)\b/i;
const SELF = /\b(?:i|i'm|i've|i'd|me|my own|myself)\b/gi;
const FAMILY_HISTORY = /\bfamily history\b|\bruns in (?:my |the )?family\b|\bhereditary\b/i;
// Reasons to ADD nothing: the condition is feared or checked for, not held.
const NOT_HELD =
  /\b(?:prevent(?:ing)?|avoid(?:ing)?|worried|worry|afraid|concerned|risk of|screen(?:ing|ed)? for|check(?:ed|ing)? for|test(?:ed|ing)? for|in case|if i)\b/i;

const BONE =
  /\b(?:osteoporosis|osteoporotic|osteopenia|osteopenic|low bone (?:density|mass)|bone (?:density|mass) (?:is )?(?:low|below \w+)|thin(?:ning)? bones)\b/i;
const FALL_IDIOM = String.raw`(?!\s+(?:asleep|behind|off the wagon|in love|short|ill|sick|into))`;
const UNSTEADY = String.raw`\b(?:unsteady|wobbly) on my feet\b`;
const FALLS = new RegExp(
  [
    String.raw`\bhistory of (?:\w+ )?fall(?:s|ing)\b`,
    String.raw`\bi(?:'ve| have| had)?\s+(?:(?:not|never|haven't|hadn't|recently|actually|also)\s+)*(?:fell|fallen)\b${FALL_IDIOM}`,
    String.raw`\b(?:had|have had|having|recent|took|taken|repeated|frequent)\s+(?:(?:a|an|any|two|three|several|some|a few|a couple of|\d+|another|bad|recent)\s+)*falls?\b(?!\s+(?:race|marathon|half|season|semester|block|goal))`,
    String.raw`\bkeep (?:on )?falling\b${FALL_IDIOM}`,
    String.raw`^\s*(?:recent )?falls\b(?!\s+(?:asleep|behind))`,
    String.raw`\b(?:no|two|three|several|\d+) falls\b`,
    String.raw`(?:\bi(?: \w+){1,5}|^\s*(?:got |felt )?(?:dizzy|faint\w*|light-?headed)) and (?:then )?fell\b(?! to\b)${FALL_IDIOM}`,
    String.raw`\bi (?:\w+ )?fall (?:over |down )?(?:a lot|often|all the time|every \w+)\b`,
    String.raw`\b(?:my|repeated|frequent|multiple) falls\b`,
    // An event's own title: "Fall on the stairs", "Fell in the kitchen".
    String.raw`^\s*(?:(?:a|bad|recent) )*(?:fall|(?:(?:slipped|tripped) and )?fell) (?:on|down|off|over|from|at|in|twice|again|while)\b(?! love)`,
    UNSTEADY,
  ].join("|"),
  "i"
);
// Under 65 a fall says something about footing only when the words do. Coming off a bike does not.
const OUTSIDE_CAUSE =
  /\b(?:bik(?:e|es|ing)|bicycle|cycling|mtb|rid(?:e|ing)|horse|ski|skis|skiing|snowboard\w*|skat(?:e|es|ing|eboard\w*)|scooter|surf\w*|climb\w*|boulder\w*|football|soccer|rugby|basketball|volleyball|hockey|tennis|padel|judo|bjj|jiu|wrestling|sparring|gymnastics|parkour|trails?|hik(?:e|ing)|run|running|race|game|match|practice|training|playing|sports?|ice|icy|snow\w*|wet|slipp(?:ed|ery|ing)|slip|trip(?:ped|ping)? (?:on|over)|ladder|roof|tree|pushed|knocked|tackled)\b/i;
const REPEATED =
  /\bfalls\b|\bhistory of (?:\w+ )?falling\b|\bkeep (?:on )?falling\b|\b(?:fell|fall|fallen)\b.*\b(?:twice|again|often|a lot|repeatedly|all the time|every \w+|(?:two|three|four|five|several|many|a few|\d+) times)\b/i;
const UNEXPLAINED =
  /\b(?:for no (?:\w+ )?reason|out of nowhere|out of the blue|(?:don't|do not|not sure|no idea|can't say) (?:know )?why|without (?:any )?warning|just walking|just standing)\b/i;
const UNWELL_OR_UNSTEADY =
  /\b(?:dizz\w*|light[- ]?headed\w*|faint\w*|black(?:ed|ing)? ?out|blackouts?|passed out|vertigo|unsteady|wobbly|los(?:t|e|ing) my balance|(?:bad|poor|terrible|worse) balance|balance (?:is |has been |was )?(?:bad|poor|off|worse|terrible)|(?:legs?|knees?) (?:gave|give|gives|giving) (?:way|out))\b/i;
const CLINICIAN = String.raw`(?:doctor|dr|gp|physio\w*|physical therapist|nurse|specialist|geriatrician|neurologist|clinician|consultant)`;
/** A clinician raising it, with or without a fall of their own yet. */
const CLINICIAN_RAISED = new RegExp(
  String.raw`\b${CLINICIAN}\b.*\b(?:falls|falling|falls? risk|my balance|unsteady)\b|\b(?:falls clinic|falls prevention)\b`,
  "i"
);
/** Words that say how they are, not what once happened: these do not go out of date. */
const ONGOING = new RegExp(String.raw`${UNSTEADY}|\bkeep (?:on )?falling\b|\bhistory of (?:\w+ )?fall`, "i");
const LONG_PAST =
  /\b(?:years ago|decades ago|as a (?:kid|child|teen\w*)|in my (?:teens|twenties|thirties|forties|fifties)|when i was (?:a |an )?(?:kid|child|teen\w*|younger|little|\d+)|in (?:school|college|childhood))\b/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const VERTEBRAL =
  /\b(?:vertebra\w*\s+(?:(?:compression|wedge|crush)\s+)?fractures?|(?:compression|wedge|crush|spinal|spine)\s+fractures?|fractured?\s+(?:a |my |one of my )?(?:vertebra\w*|spine|back|[tl]\d{1,2})|(?:broke|broken|crushed|cracked|collapsed)\s+(?:a |my |one of my )?(?:vertebra\w*|spine|back)|(?:cracked|crushed|collapsed)\s+vertebra\w*|fractures?\s+(?:in|of)\s+(?:a |my |the )?(?:spine|vertebra\w*|[tl]\d{1,2}))\b/i;
const FRAGILITY =
  /\b(?:fragility|low[- ]trauma|osteoporotic|hip) fractures?\b|\b(?:broke|broken|fractured) (?:a |my )?hip\b/i;
const ANY_FRACTURE =
  /\b(?:fractur(?:e|es|ed)|(?:broke|broken) (?:a |my )(?:\w+ )?(?:wrist|arm|ankle|leg|rib|bone|shoulder|pelvis|foot))\b/i;
const JOINT_REPLACEMENT = /\b(?:(?:hip|knee|ankle) replacement|(?:replaced|new|artificial) (?:hip|knee|ankle))\b/i;
const PREGNANCY =
  /\b(?:pregnant|pregnancy|expecting a (?:baby|child)|trimester|post[- ]?partum|postnatal|gave birth|had (?:a|my) baby|c-section|cesarean|caesarean)\b/i;
const LONG_AGO =
  /\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten|many|several) years? (?:ago|back)\b|\byears ago\b|\bdecades ago\b/i;

interface Mention {
  found: boolean;
  clause: string;
}

/** The last person the text puts ahead of the condition is someone other than the athlete. */
function aboutSomeoneElse(clause: string, start: number): boolean {
  if (FAMILY_HISTORY.test(clause)) return true;
  const before = clause.slice(0, start);
  if (!namesOtherPerson(before) && !OTHER_PRONOUN.test(before)) return false;
  // "while playing with my kids I fell" / "my mother and I both have …": the athlete comes back in.
  const selves = [...`${before}${clause.slice(start, start + 2)}`.matchAll(SELF)];
  const lastSelf = selves.at(-1)?.index ?? -1;
  if (lastSelf < 0) return true;
  const after = clause.slice(lastSelf, start);
  return namesOtherPerson(after) || OTHER_PRONOUN.test(after);
}

function negated(clause: string, start: number, end: number): boolean {
  if (NEGATED_AFTER.test(clause.slice(end))) return true;
  const upTo = clause.slice(0, end);
  for (const match of upTo.matchAll(NEGATOR)) {
    const between = upTo.slice((match.index ?? 0) + match[0].length, start);
    if (/^\s*sure\b/i.test(between)) continue; // "not sure" is doubt, not a no
    if (!NEGATION_BREAK.test(between) && between.trim().split(/\s+/).length <= 8) return true;
  }
  return false;
}

/** The first clause in which the athlete says this of themselves. */
function mention(statements: string[], pattern: RegExp, opts: { adds: boolean }): Mention {
  for (const statement of statements)
    for (const clause of statement.split(CLAUSE_SPLIT)) if (says(clause, pattern, opts)) return { found: true, clause };
  return { found: false, clause: "" };
}

function says(clause: string, pattern: RegExp, opts: { adds: boolean }): boolean {
  const match = pattern.exec(clause);
  if (!match) return false;
  const start = match.index;
  const end = start + match[0].length;
  if (aboutSomeoneElse(clause, start)) return false;
  if (!UNCERTAIN.test(clause) && negated(clause, start, end)) return false;
  return !(opts.adds && NOT_HELD.test(clause.slice(0, start)));
}

// ---------- falls ----------

/** Did the fall this clause tells of happen in the last year? Undated words are taken as recent. */
function lastYear(clause: string, on: string | null, today: string | null): boolean {
  if (ONGOING.test(clause)) return true;
  if (LONG_PAST.test(clause)) return false;
  if (!today) return true;
  const yearAgo = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
  const year = /\b(?:19|20)\d{2}\b/.exec(clause);
  if (year) {
    // The latest day the words allow: the end of the month they name, else of the year.
    const month = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,? (?:of )?(?:19|20)\d{2}\b/i.exec(
      clause
    );
    const mm = month ? String(MONTHS.indexOf(month[1].toLowerCase()) + 1).padStart(2, "0") : "12";
    return `${year[0]}-${mm}-31` >= yearAgo;
  }
  return !on || on >= yearAgo;
}

/**
 * Does a fall they told of say something about their footing? From 65 any fall in the last
 * year does. Under 65 the words must make it so: repeated, unexplained, dizzy or faint,
 * unsteady, or raised by a clinician. Sport, ice, a bike or a trip over the dog is not that,
 * and neither is a single fall with nothing said about why.
 */
function fallsRead(statements: Statement[], age: number | null, today: string | null): boolean {
  const adds = { adds: true };
  for (const { text, on } of statements) {
    const clauses = text.split(CLAUSE_SPLIT);
    const unwell = clauses.some((c) => says(c, UNWELL_OR_UNSTEADY, { adds: false }));
    for (const [i, clause] of clauses.entries()) {
      const raised = says(clause, CLINICIAN_RAISED, { adds: false });
      if (!raised && !says(clause, FALLS, adds)) continue;
      if (!lastYear(clause, on ?? null, today)) continue;
      if (age == null || age >= AGE_WORK_MIN_AGE || unwell) return true;
      const next = clauses[i + 1] ?? "";
      const told = /^\s*(?:it|that|both|all|they|one)\b/i.test(next) ? `${clause} ${next}` : clause;
      if (OUTSIDE_CAUSE.test(told)) continue;
      if (raised || REPEATED.test(clause) || UNEXPLAINED.test(text)) return true;
    }
  }
  return false;
}

function pregnancyStated(statements: string[]): boolean {
  return statements.some((statement) => {
    const hit = mention([statement], PREGNANCY, { adds: false });
    return hit.found && !LONG_AGO.test(hit.clause);
  });
}

// ---------- pain ----------

const LOWER_OR_SPINE = new Set([
  "lower back",
  "upper back",
  "mid back",
  "back",
  "SI joint",
  "knee",
  "hip",
  "groin",
  "glute",
  "Achilles",
  "ankle",
  "calf",
  "plantar fascia",
  "foot",
  "shin",
]);
const LOWER_OR_SPINE_WORDS =
  /\b(?:hamstrings?|quads?|thighs?|legs?|neck|thoracic|pelvi[cs]|heels?|toes?|tail ?bone|coccyx|sciatic\w*)\b/i;

function painRead(areas: ReadonlyArray<string | null | undefined>): { lowerOrSpine: boolean; unplaced: boolean } {
  let lowerOrSpine = false;
  let unplaced = false;
  for (const raw of areas) {
    const text = String(raw ?? "").trim();
    if (!text) continue;
    const labels = symptomAreaVocabularyLabels(text).map((label) =>
      label.replace(/^(?:left|right|both|bilateral) /, "")
    );
    if (LOWER_OR_SPINE_WORDS.test(text) || labels.some((label) => LOWER_OR_SPINE.has(label))) lowerOrSpine = true;
    else if (!labels.length) unplaced = true;
  }
  return { lowerOrSpine, unplaced };
}

// ---------- the block ----------

const BALANCE: AgeWorkItem[] = [
  {
    key: "single_leg_stand",
    kind: "balance",
    title: "Single-leg stand",
    detail: "Stand on one leg next to a wall or counter you can touch. About 20 to 30 seconds a side, twice.",
  },
  {
    key: "tandem_walk",
    kind: "balance",
    title: "Heel-to-toe walk",
    detail: "Walk heel to toe alongside a wall or counter, within reach of it. A few short lengths.",
  },
  {
    key: "sit_to_stand",
    kind: "balance",
    title: "Sit-to-stand",
    detail: "Stand up from a sturdy chair and sit back down with control. A set or two of about 8.",
  },
];

const QUICK_INTENT: AgeWorkItem = {
  key: "quick_intent_lift",
  kind: "power",
  title: "Quick intent on a lower-body lift",
  detail:
    "On one lower-body lift you already have, drive up briskly and lower slowly. The weight and sets stay as they are.",
};

const HEEL_DROPS: AgeWorkItem = {
  key: "heel_drops",
  kind: "impact",
  title: "Heel drops",
  detail: "Hold a counter, rise onto your toes and drop onto your heels. Short sets, building toward about 50.",
};

const LOW_HOPS: AgeWorkItem = {
  key: "low_hops",
  kind: "impact",
  title: "Low hops",
  detail: "Small two-foot hops beside a support, landing softly. A few short sets, if they feel good.",
};

const clean = (statements: AgeWorkInput["statements"]): Statement[] =>
  (statements ?? [])
    .map((s) => (s && typeof s === "object" ? s : { text: String(s ?? "") }))
    .map(({ text, on }) => ({
      text: String(text ?? "")
        .replace(/[’‘]/g, "'")
        .trim(),
      on: on ?? null,
    }))
    .filter((s) => s.text);

const knownAge = (age: unknown): number | null =>
  typeof age === "number" && Number.isFinite(age) && age > 0 ? age : null;

/**
 * What the athlete's own sentences say about their footing (fallsRead) and their bones. A
 * cracked vertebra or a fragility fracture speaks for the bones as plainly as the word
 * osteoporosis does. False means nothing said, never a clean bill.
 */
export function statedFooting(input: Pick<AgeWorkInput, "age" | "statements" | "today">): {
  falls: boolean;
  low_bone_density: boolean;
} {
  const statements = clean(input.statements);
  const said = statements.map((s) => s.text);
  return {
    falls: fallsRead(statements, knownAge(input.age), input.today ?? null),
    low_bone_density:
      mention(said, BONE, { adds: true }).found ||
      mention(said, VERTEBRAL, { adds: false }).found ||
      mention(said, FRAGILITY, { adds: false }).found,
  };
}

export function ageWork(input: AgeWorkInput): AgeWorkBlock | null {
  const age = knownAge(input.age);
  if (age == null) return null;

  const said = clean(input.statements);
  const statements = said.map((s) => s.text);
  const bone = mention(statements, BONE, { adds: true }).found;
  const falls = fallsRead(said, age, input.today ?? null);
  const reasons: AgeWorkReason[] = [];
  if (age >= AGE_WORK_MIN_AGE) reasons.push("age");
  if (bone) reasons.push("bone");
  if (falls) reasons.push("falls");
  if (!reasons.length) return null;

  const pain = painRead(input.active_pain_areas ?? []);
  const has = (pattern: RegExp) => mention(statements, pattern, { adds: false }).found;
  const pregnancy = input.pregnant_or_postpartum === true || pregnancyStated(statements);
  const fracture = has(ANY_FRACTURE);
  // Balance and strength come first for someone at risk of falling (falls-balance-before-impact).
  const noImpact =
    falls || pregnancy || pain.lowerOrSpine || has(VERTEBRAL) || has(FRAGILITY) || (fracture && has(BONE));
  // Anything that raises a question about hopping leaves the heel drops alone.
  const unsure = bone || fracture || has(JOINT_REPLACEMENT) || pain.unplaced;
  const impact: AgeWorkImpact = noImpact ? "none" : unsure ? "heel_drops" : "heel_drops_and_hops";

  const items = [...BALANCE];
  if (!pregnancy && !pain.lowerOrSpine) items.push(QUICK_INTENT);
  if (impact !== "none") items.push(HEEL_DROPS);
  if (impact === "heel_drops_and_hops") items.push(LOW_HOPS);

  return {
    reasons,
    impact,
    title: "Balance and bone",
    note: "A short add-on if you like it. Keep something solid within reach for the balance work.",
    items: items.map((item) => ({ ...item })),
  };
}
