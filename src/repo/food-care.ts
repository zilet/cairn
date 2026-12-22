// WHAT A PERSON'S HEALTH AND WORDS CHANGE ABOUT THEIR FOOD TARGETS — one read, for a date.
//
// Two answers, and every site that sets, clamps, checks or shows a target asks here:
//
//   PROTEIN, first match wins:
//     1. a number their clinician gave (said, or in a visit note they added);
//        A nutritionist, or a note about them, never outranks what is on record about their kidneys;
//     2. a number they chose themselves: it stands on write and on read, higher or lower. While
//        kidneys or a rule below hold, only a lower one does (against reduced lab readings with
//        no diagnosis, a higher one stands too);
//     3. dialysis, or kidney disease under 18, with neither: no Cairn number at all, because
//        only the care team can set it (dialysis raises the need);
//     4. kidney function that stayed reduced, or a kidney disease diagnosis: the usual number
//        held at KDIGO's upper bound, never raised by Cairn, and never set to 0.8 on its word;
//     5. the usual number: Cairn's own, the one in force today (protein-target.ts).
//   THE DEFICIT: whether Cairn may set one at all, and why not. An eating disorder goes further:
//     no food numbers, until the person says they are fine with them. After a pregnancy ends it
//     stays off for six weeks, and an older cut stays paused until they ask for it.
//   CALORIES: a clinician's number stands exactly. Pregnancy and breastfeeding add what they cost
//     to maintenance, or "maintenance" would be a deficit.
//
// Where facts live: `memory` rows with source "food_care", one plain dated sentence per topic,
// visible in what Cairn remembers and deletable there. Read beside them, never copied: other
// memories, open context events, profile text, and the documents they added. The newest dated
// statement about a topic wins, so anything can be corrected in words (food-care-learn.ts). A
// note written about them can only add: what ends or loosens anything is their own words.
//
// Nothing here is a diagnosis or advice: it says what was read, and holds Cairn back.

import { db } from "../db.js";
import { getAppState } from "./app-state.js";
import { resolvedCurrentBodyweight } from "./bodyweight.js";
import {
  type CareStatement,
  type CareTopic,
  careStatements,
  type KcalNumber,
  lastCareStatements,
  type ProteinBound,
  type ProteinNumber,
} from "./food-care-words.js";
import { canonicalMarker } from "./marker-canon.js";
import { type KeptRead, keptRead, nothingWritten } from "./kept-read.js";
import { readingAgeDays, readingPastValidity } from "./marker-validity.js";
import { proteinOrigin } from "./protein-origin.js";
import { copyDeep, requestMemo } from "./request-memo.js";
import { addDaysISO, daysBetweenISO, LB_PER_KG, localDateISO, stampLocalDay } from "./shared.js";
import { registerTrainingSignature } from "./training-cache.js";

/**
 * Every number the rules below rest on. `basis: "caution"` is Cairn's own conservative choice,
 * not something a guideline says.
 */
export const FOOD_CARE_EVIDENCE = {
  /** Adults with CKD at risk of progression: avoid protein above this. */
  kidney_ceiling_g_per_kg: { value: 1.3, basis: "guideline", source: "KDIGO 2024 CKD guideline, protein intake" },
  /**
   * The intake KDIGO suggests maintaining in CKD G3-G5 (grade 2C, weak). Only the bottom of
   * what Cairn accepts in a plan, never a target Cairn sets.
   */
  kidney_lowest_g_per_kg: { value: 0.8, basis: "guideline", source: "KDIGO 2024 CKD guideline, protein intake (2C)" },
  /** With kidney disease a care team may go this low; under it, or under 0.8 without, a note is asked about. */
  kidney_supervised_g_per_kg: {
    value: 0.55,
    basis: "guideline",
    source: "KDOQI 2020 nutrition in CKD, 0.55-0.60 g/kg under supervision",
  },
  /** Reduced kidney function, mL/min/1.73 m2, and how long it has to last to be chronic. */
  egfr_reduced_below: { value: 60, basis: "guideline", source: "KDIGO 2024 CKD guideline, definition of CKD" },
  egfr_persistent_days: { value: 90, basis: "guideline", source: "KDIGO 2024 CKD guideline, at least 3 months" },
  /** Raised albumin in urine, mg/g: it needs a repeat sample, and no protein number follows from it. */
  acr_raised_from: { value: 30, basis: "guideline", source: "KDIGO 2024 CKD guideline, albuminuria A2" },
  /** Cairn holds its own protein increases while a raised ACR stands. */
  acr_holds_increases: { value: true, basis: "caution", source: "Cairn" },
  /** Dialysis raises the need (1.0-1.2 g/kg/day), so the kidney rule must not run there. */
  dialysis_reverses_it: { value: true, basis: "guideline", source: "KDOQI 2020 nutrition in CKD" },
  /** Children with CKD: protein is not restricted. */
  kidney_rule_from_age: { value: 18, basis: "guideline", source: "KDIGO 2024 CKD guideline, children" },
  adult_from_age: { value: 18, basis: "caution", source: "Cairn" },
  underweight_bmi: { value: 18.5, basis: "guideline", source: "WHO adult BMI classes" },
  /** Turning off every automatic deficit in these cases, however small. */
  no_automatic_deficit: { value: true, basis: "caution", source: "Cairn" },
  /** A pregnancy nobody said ended is not carried past this many weeks. */
  pregnancy_ends_by_weeks: { value: 42, basis: "caution", source: "Cairn" },
  /** After a birth or a loss: no deficit of Cairn's before the usual postpartum check. */
  after_pregnancy_days: { value: 42, basis: "caution", source: "Cairn; MedlinePlus says wait for the 6-week checkup" },
  /** How long an old cut stays paused after that when nobody asked for it or set a goal. */
  cut_paused_days: { value: 365, basis: "caution", source: "Cairn" },
  /** Extra energy a day by trimester, healthy weight before pregnancy. */
  pregnancy_kcal: {
    value: [0, 340, 452],
    basis: "guideline",
    source: "Dietary Guidelines for Americans 2020-2025, p. 112 (IOM estimated energy requirements)",
  },
  /** Said with no weeks: the second trimester's, so an unknown is never a deficit. */
  pregnancy_unknown_kcal: { value: 340, basis: "caution", source: "Cairn" },
  /**
   * With obesity before pregnancy the 2023 equations add about 250 kcal a day less. Only today's
   * weight is known here, so it takes a BMI clearly past 30.
   */
  pregnancy_less_from_bmi: { value: 33, basis: "caution", source: "Cairn; Health Canada DRI tables, 2023 equations" },
  pregnancy_less_kcal: { value: 250, basis: "guideline", source: "Health Canada DRI tables, 2023 equations" },
  /** Milk costs 540 kcal a day in the first six months, about 140 of it from body stores. */
  breastfeeding_kcal: { value: 400, basis: "guideline", source: "Health Canada DRI tables, 2023 equations" },
  /** From six months to a year. */
  breastfeeding_later_kcal: { value: 380, basis: "guideline", source: "Health Canada DRI tables, 2023 equations" },
  /** Only part of the feeding, or a child past one. */
  breastfeeding_part_kcal: { value: 200, basis: "caution", source: "Cairn, half of the full figure" },
  /** A cut of their own while breastfeeding: not before the milk is established. */
  own_cut_from_child_days: { value: 60, basis: "guideline", source: "MedlinePlus: wait until the baby is 2 months old" },
  breastfeeding_floor_kcal: { value: 1800, basis: "guideline", source: "Academy of Nutrition and Dietetics, eatright.org" },
  own_cut_at_most_kcal: { value: 500, basis: "guideline", source: "Lovelady et al., N Engl J Med 2000" },
  /** Nobody said it ended, but it is not carried for ever. */
  breastfeeding_stands_days: { value: 730, basis: "caution", source: "Cairn" },
} as const;

const E = FOOD_CARE_EVIDENCE;
export const FOOD_CARE_SOURCE = "food_care";

export type DeficitReason =
  | "pregnancy"
  | "breastfeeding"
  | "after_pregnancy"
  | "cut_paused"
  | "eating_disorder"
  | "dialysis"
  | "under_18"
  | "underweight"
  | "underweight_goal"
  | "care_team_plan";

export type ProteinSource = "clinician" | "own" | "care_team_only" | "kidney" | "usual";

export interface ProteinCare {
  source: ProteinSource;
  bound: ProteinBound | null;
  /** The number to show and plan around; null = Cairn gives none. */
  target_g: number | null;
  /** The lowest and highest a written target, a plan or a day may carry; null = not bounded. */
  floor_g: number | null;
  ceiling_g: number | null;
  /** Cairn may not raise the number in force by itself. */
  hold_increases: boolean;
  /** What Cairn would say with no clinician's number and no choice of theirs. */
  usual_g: number | null;
  /** Held by lab readings alone, with no diagnosis: worth confirming with their doctor. */
  labs_only?: true;
}

export interface DeficitCare {
  off: boolean;
  reasons: DeficitReason[];
  /** No food numbers at all: the numbers themselves may do harm. */
  no_numbers: boolean;
  /**
   * A gentle cut the person sets themselves still counts when saved on or after this day; null =
   * none does (pregnant, a child, underweight), or there is nothing to say.
   */
  own_cut_from: string | null;
  /** The lowest calorie number such a cut of theirs may carry, beside `own_cut_at_most_kcal`. */
  own_cut_floor_kcal: number | null;
}

export interface FoodCare {
  protein: ProteinCare;
  deficit: DeficitCare;
  /** Their care team's calorie number, which stands exactly. */
  kcal: KcalNumber | null;
  /** Energy a day that pregnancy or breastfeeding adds to maintenance. */
  extra_kcal: number;
  /** One reading that is worth repeating, and nothing more. */
  repeat: "egfr" | "acr" | null;
  /** Anything at all differs from an ordinary profile. */
  active: boolean;
}

export interface FoodCareFacts {
  pregnancy: boolean;
  breastfeeding: boolean;
  eating_disorder: boolean;
  food_numbers_fine: boolean;
  ckd: boolean;
  dialysis: boolean;
  clinician_protein: ProteinNumber | null;
  /** That number was read off a document, and they never said it themselves. */
  clinician_protein_noted?: boolean;
  /** Read off a document and not acted on: they are asked (food-care-learn.ts). */
  document_asks?: {
    protein?: { number: ProteinNumber; date: string };
    pregnancy?: { weeks: number | null; date: string };
  };
  clinician_kcal?: KcalNumber | null;
  own_protein: ProteinNumber | null;
  /** How far along today; null when they did not say. */
  pregnancy_weeks?: number | null;
  /** The day a pregnancy ended, while that still decides something. */
  after_pregnancy?: boolean;
  /** The first day after that rest, while it lasts. */
  rests_until?: string | null;
  /** A pregnancy or breastfeeding ended and nobody has asked for the old cut since. */
  cut_paused?: boolean;
  /** The day breastfeeding or the pause began: a target of theirs saved before it is an old one. */
  own_cut_from?: string | null;
  child_days?: number | null;
  feeding_part?: boolean;
  /** Whole years since an age under 18 was stated. */
  years_since_age?: number;
  /** A number they stated in a target saved before its origin was recorded (protein-origin.ts). */
  stated_target_g?: number | null;
  kidney_labs: "persistent" | "single" | null;
  acr: "raised" | null;
}

// ---- the facts ------------------------------------------------------------------

type FactTopic = Exclude<CareTopic, "allergy" | "age">;
interface Fact {
  /** It was never so, only noted: nothing ended. */
  mistake?: true;
  topic: FactTopic;
  state: "on" | "off";
  /** "" = undated (profile text), which yields to anything dated. */
  date: string;
  /** On the same date, their own words outrank a note about them, and that a document. */
  rank: number;
  id: number;
  weeks?: number | null;
  at_least?: boolean;
  /** The day a pregnancy ended, and the day the child being fed was born. */
  ended?: string;
  born?: string;
  part?: boolean;
  protein?: ProteinNumber;
  kcal?: KcalNumber;
}

const RANK = { said: 3, note: 2, document: 1, undated: 0 } as const;

const boundWords = (bound: ProteinBound): string =>
  bound === "limit" ? "at most " : bound === "minimum" ? "at least " : "";
const amountWords = (p: ProteinNumber): string =>
  `${boundWords(p.bound)}${p.g_per_kg != null ? `${p.g_per_kg} g/kg` : `${p.g_per_day} g`} a day`;

const PLAIN: Partial<Record<FactTopic, { on: string; off: string }>> = {
  pregnancy: { on: "Pregnant", off: "Not pregnant" },
  breastfeeding: { on: "Breastfeeding", off: "Not breastfeeding" },
  eating_disorder: { on: "Has or had an eating disorder", off: "No eating disorder" },
  food_numbers: { on: "Fine with food numbers", off: "No food numbers" },
  ckd: { on: "Has kidney disease", off: "No kidney disease" },
  dialysis: { on: "On dialysis", off: "Not on dialysis" },
  clinician_protein: { on: "Protein from their care team", off: "No protein number from their care team" },
  clinician_kcal: { on: "Calories from their care team", off: "No calorie number from their care team" },
  own_protein: { on: "Chose their own protein", off: "Back to the usual protein" },
  cut: { on: "Asked for the cut again", off: "Not asking for the cut" },
};
const FROM_NUTRITIONIST = { clinician_protein: "Protein from their nutritionist", clinician_kcal: "Calories from their nutritionist" };
const NUMBERED = new Set<string>(["clinician_protein", "clinician_kcal", "own_protein"]);

const BY_MISTAKE = "noted by mistake";

/** The one sentence a fact is stored as; `readCareRow` reads exactly these back. */
export function careSentence(s: CareStatement, date: string): string | null {
  const plain = PLAIN[s.topic as FactTopic];
  if (!plain) return null;
  const said = `(said ${date}).`;
  if (s.topic === "pregnancy" && s.state === "off" && s.ended_days != null)
    return `Pregnancy ended ${addDaysISO(date, -s.ended_days) ?? date} ${said}`;
  // Stopping leaves a cut paused; never having done it does not.
  if (s.state === "off") return `${plain.off}${s.topic === "breastfeeding" && s.never ? `, ${BY_MISTAKE}` : ""} ${said}`;
  const lead =
    (s.protein?.nutritionist || s.kcal?.nutritionist) && FROM_NUTRITIONIST[s.topic as "clinician_kcal"]
      ? FROM_NUTRITIONIST[s.topic as "clinician_kcal"]
      : plain.on;
  const details = [
    s.topic === "pregnancy" && s.weeks != null ? `${s.at_least ? "at least " : ""}${s.weeks} weeks` : null,
    s.topic === "breastfeeding" && s.part ? "part of the time" : null,
    s.topic === "breastfeeding" && s.child_days != null ? `child born ${addDaysISO(date, -s.child_days) ?? date}` : null,
  ].filter(Boolean);
  const amount = s.protein ? amountWords(s.protein) : s.kcal ? `${boundWords(s.kcal.bound)}${s.kcal.kcal} kcal a day` : null;
  return `${[lead, ...details].join(", ")}${amount ? `: ${amount}` : ""} ${said}`;
}

const ROW =
  /^([^,:(]+?)((?:, [^,:(]+)*)(?:: (at most |at least )?(\d+(?:\.\d+)?) (g|g\/kg|kcal) a day)? \(said (\d{4}-\d{2}-\d{2})\)\.$/;

export function readCareRow(content: string): Omit<Fact, "rank" | "id"> | null {
  const row = ROW.exec(content.trim());
  if (!row) return null;
  const [, sentence, details, boundWord, amount, unit, date] = row;
  const ended = /^Pregnancy ended (\d{4}-\d{2}-\d{2})$/.exec(sentence)?.[1];
  if (ended) return { topic: "pregnancy", state: "off", date, ended };
  const bound: ProteinBound =
    boundWord === "at most " ? "limit" : boundWord === "at least " ? "minimum" : "target";
  for (const [topic, plain] of Object.entries(PLAIN) as [FactTopic, { on: string; off: string }][]) {
    const nutritionist = sentence === FROM_NUTRITIONIST[topic as "clinician_kcal"];
    const state = sentence === plain.on || nutritionist ? "on" : sentence === plain.off ? "off" : null;
    if (!state) continue;
    if (NUMBERED.has(topic) && state === "on" && (!amount || (topic === "clinician_kcal") !== (unit === "kcal"))) return null;
    const weeks = /(at least )?(\d{1,2}) weeks/.exec(details);
    const born = /child born (\d{4}-\d{2}-\d{2})/.exec(details)?.[1];
    return {
      topic,
      state,
      date,
      ...(weeks ? { weeks: Number(weeks[2]) } : {}),
      ...(weeks?.[1] ? { at_least: true } : {}),
      ...(born ? { born } : {}),
      ...(details.includes(BY_MISTAKE) ? { mistake: true as const } : {}),
      ...(/part of the time/.test(details) ? { part: true } : {}),
      ...(amount && unit === "kcal"
        ? { kcal: { bound, kcal: Number(amount), ...(nutritionist ? { nutritionist } : {}) } }
        : amount
          ? {
              protein: {
                bound,
                g_per_kg: unit === "g/kg" ? Number(amount) : null,
                g_per_day: unit === "g/kg" ? null : Number(amount),
                ...(nutritionist ? { nutritionist } : {}),
              },
            }
          : {}),
    };
  }
  return null;
}

// Only what adds protection is read off a note about them: a model may have written it.
const LOOSENS = new Set<CareTopic>(["food_numbers", "own_protein", "cut", "allergy", "age"]);

function factsFrom(
  text: string,
  register: "about_me" | "record",
  at: { date: string; rank: number; id: number }
): Fact[] {
  return lastCareStatements(careStatements(text, register))
    .filter((s) => s.state === "on" && !LOOSENS.has(s.topic) && !s.soft)
    .map((s) => ({
      topic: s.topic as FactTopic,
      state: s.state,
      weeks: s.weeks,
      ...(s.at_least ? { at_least: true } : {}),
      ...(s.child_days != null && at.date ? { born: addDaysISO(at.date, -s.child_days) ?? undefined } : {}),
      ...(s.part ? { part: true } : {}),
      // A number in a note is somebody's retelling, so it ranks as a nutritionist's does.
      ...(s.protein ? { protein: { ...s.protein, nutritionist: true } } : {}),
      ...(s.kcal ? { kcal: { ...s.kcal, nutritionist: true } } : {}),
      ...at,
    }));
}

// A cheap gate in SQL, so an ordinary record costs one scan and no reading.
const MAY_CARE =
  "pregnan trimester birth miscarr breast nursing weaned anorexi bulimi eating% binge arfid osfed orthorexi ckd kidney nephropathy renal dialysis protein calorie kcal".split(
    " "
  );
// The same gate for a document, in one pass: its text is long, and a dozen LIKEs over it are not cheap.
const DOC_MAY_CARE = new RegExp(
  [...MAY_CARE.filter((word) => word !== "eating%"), "eating", "gfr", "glomerular", "albumin", "acr"].join("|"),
  "i"
);
const mayCare = (column: string) => `(${MAY_CARE.map((word) => `${column} LIKE '%${word}%'`).join(" OR ")})`;

function rows(sql: string, ...args: string[]): any[] {
  try {
    return db.prepare(sql).all(...args) as any[];
  } catch {
    return [];
  }
}

function memoryFacts(date: string): Fact[] {
  const out: Fact[] = [];
  for (const row of rows(
    `SELECT id, content, source, created_at FROM memory
     WHERE superseded_by IS NULL AND COALESCE(source, '') <> 'reaction-model'
       AND (source = '${FOOD_CARE_SOURCE}' OR ${mayCare("content")})`
  )) {
    const id = Number(row.id);
    const content = String(row.content ?? "");
    const said = row.source === FOOD_CARE_SOURCE ? readCareRow(content) : null;
    if (said) out.push({ ...said, rank: RANK.said, id });
    // One of these rows that no longer reads is not read as a loose note.
    else if (row.source !== FOOD_CARE_SOURCE)
      out.push(...factsFrom(content, "record", { date: stampLocalDay(row.created_at) || date, rank: RANK.note, id }));
  }
  return out;
}

function contextFacts(date: string): Fact[] {
  return rows(
    `SELECT id, title, detail, start_date, created_at FROM context_events
     WHERE archived = 0 AND (start_date IS NULL OR start_date <= ?) AND (end_date IS NULL OR end_date >= ?)
       AND (resolved_at IS NULL OR resolved_at > ?) AND (${mayCare("title")} OR ${mayCare("detail")})`,
    date,
    date,
    date
  ).flatMap((row) =>
    factsFrom([row.title, row.detail].filter(Boolean).join(". "), "record", {
      date: String(row.start_date || stampLocalDay(row.created_at) || date).slice(0, 10),
      rank: RANK.note,
      id: Number(row.id),
    })
  );
}

/** Profile text carries no date, so it answers only what does not pass. */
function profileFacts(): Fact[] {
  const row = rows(`SELECT about_me, notes FROM profile WHERE id = 1`)[0];
  const text = [row?.about_me, row?.notes].filter(Boolean).join("\n");
  return factsFrom(text, "about_me", { date: "", rank: RANK.undated, id: 0 }).filter(
    (fact) => fact.topic !== "pregnancy" && fact.topic !== "breastfeeding"
  );
}

// ---- documents: a clinician's record, in a clinician's words -----------------------

const CLINICAL_NOTES = new Set(["visit_note", "after_visit_summary", "clinical_summary"]);
const NOT_ESTABLISHED =
  /\b(?:family|mother|father|sister|brother|parent|maternal|paternal|screen(?:ing|ed)?|risk (?:of|for)|at risk|rule[sd]? out|r\/o|no (?:evidence|history|known|sign|current)|denies|denied|negative|without|not|possible|probable|suspected|query|unlikely|education)\b/i;
/** Whose number it is when it is not the patient's, and a number only talked about. */
const SOMEONE_ELSE =
  /\b(?:wife|husband|spouse|partner|son|daughter|child(?:ren)?|baby|infant|newborn|grand\w+|aunt|uncle|cousin|niece|nephew|sibling|twin|relatives?|caregiver|carer|friend|roommate|mom|mum|dad|mothers|fathers)\b(?!-)/i;
const RELATIVE = /\b(?:mother|father|sister|brother|parent|maternal|paternal|family)\b/i;
const THEIR = /\b(?:her|his|their|she|he|they|hers)\b/i;
const PATIENT =
  /\b(?:patient|pt|you|your)\b(?!'s? (?:\w+ )?(?:mother|father|sister|brother|parent|wife|husband|son|daughter|partner))/i;
const ONLY_DISCUSSED =
  /\b(?:discuss\w*|consider\w*|whether|would|could|might|may (?:be|benefit|need|want)|options?|alternativ\w*|declin\w+|refus\w+|deferred?|wonder\w*|asks?|asked|asking|question\w*|interested|hesitant|no change|not (?:started|changed|ordered)|versus|vs|instead of|studies|study|evidence|general(?:ly)?|average|population|guidelines?|typical)\b/i;
const NEVER_WAS = /\b(?:ruled out|refuted|denied|error|negative|absent|family)\b/i;
const CLOSED = /\b(?:resolved|inactive|past|historical|completed)\b/i;
const DOC_KIDNEY =
  /\b(?:ckd|chronic kidney disease|chronic renal (?:disease|failure|insufficiency)|end[- ]stage (?:renal|kidney) disease|esrd|diabetic nephropathy|polycystic kidney disease|iga nephropathy)\b/i;
const DOC_DIALYSIS =
  /\b(?:(?:dependence on|on|receiv(?:es|ing)) (?:renal |hemo|haemo|peritoneal )?dialysis|ha?emodialysis|peritoneal dialysis)\b/i;
// A bare "anorexia" on a problem list is a loss of appetite, so the disorder has to be named.
const DOC_EATING =
  /\b(?:anorexia nervosa|bulimia(?: nervosa)?|binge[- ]eating disorder|eating disorder|arfid|avoidant[ /-]+restrictive food intake disorder)\b/i;
const DOC_PREGNANT =
  /^(?:(?:intrauterine |current |normal |high[- ]risk |supervision of (?:[\w-]+ ){0,4})?pregnan(?:cy|t)(?:,? (?:state|incidental|(?:first|second|third|unspecified) trimester|\d{1,2} weeks(?: gestation)?))*|\d{1,2} weeks(?:'? gestation| pregnant)(?: of pregnancy)?)$/i;

const DOC_PROTEIN_NUMBER =
  /(?<![\d.])(\d{1,3}(?:\.\d{1,2})?)(?:\s*(?:-|–|to)\s*(\d{1,3}(?:\.\d{1,2})?))?\s*(?:gm?|grams?)\s*(?:((?:\/|per)\s*kg)(?:\s*(?:\/|per)\s*(?:day|d)\b)?|(?:\/|per|a)\s*(?:day|d)\b|daily)/gi;
const NOT_AN_ORDER =
  /\b(?:urine|urinary|serum|plasma|total protein|c-reactive|creatine|supplement|powder|shake|(?:per|each) meal|reports?|reported|states?|currently|eating|consum\w+|was|were|had been|previous(?:ly)?|prior|usual(?:ly)?|typical(?:ly)?|estimated|no (?:protein )?(?:restriction|limit)|no need|discontinue\w*|stop)\b/i;
const NEGATED_ORDER = /\b(?:not|avoid|without|unless|if)\b(?! (?:to )?(?:exceed|more than|over|above))/i;
const DOC_LIMIT =
  /\b(?:limit\w*|restrict\w*|no more than|not (?:to )?exceed|avoid (?:more than|over|above)|at most|under|below|less than|max(?:imum)?|up to|low[- ]protein)\b|[≤<]/i;
const DOC_MINIMUM = /\b(?:at least|minimum|no less than)\b|[≥>]/i;

/** The one protein number a clinical note gives; none plain, or two that disagree, is null. */
export function proteinNumberInNote(text: string): ProteinNumber | null {
  const found: ProteinNumber[] = [];
  let aboutOther = false;
  let carries = false;
  for (const sentence of String(text ?? "").split(/(?<=[.!?;])\s+|\n+/)) {
    // "Her mother attends clinic; her protein is limited to 40 g" is still the mother's.
    const other = SOMEONE_ELSE.test(sentence) || RELATIVE.test(sentence);
    aboutOther = other || (aboutOther && (carries || THEIR.test(sentence)) && !PATIENT.test(sentence));
    carries = sentence.trimEnd().endsWith(";");
    if (aboutOther || ONLY_DISCUSSED.test(sentence)) continue;
    if (!/\bprotein\b/i.test(sentence) || NOT_AN_ORDER.test(sentence) || NEGATED_ORDER.test(sentence)) continue;
    if (NOT_ESTABLISHED.test(sentence.replace(/\bnot (?=(?:to )?exceed)/gi, ""))) continue;
    for (const match of sentence.matchAll(DOC_PROTEIN_NUMBER)) {
      const perKg = match[3] != null;
      const low = Number(match[1]);
      const high = match[2] == null ? null : Number(match[2]);
      const bound: ProteinBound = DOC_LIMIT.test(sentence)
        ? "limit"
        : DOC_MINIMUM.test(sentence)
          ? "minimum"
          : high != null
            ? "limit"
            : "target";
      const n = bound === "minimum" ? low : (high ?? low);
      if (perKg ? n < 0.3 || n > 3.5 : n < 20 || n > 350) continue;
      found.push({ bound, g_per_kg: perKg ? n : null, g_per_day: perKg ? null : Math.round(n) });
    }
  }
  // "0.8 g/kg (76 g a day)" is one number said twice: the one that follows their weight is kept.
  const perKg = found.filter((n) => n.g_per_kg != null);
  const kept = perKg.length ? perKg : found;
  return kept.length && kept.every((n) => n.g_per_kg === kept[0].g_per_kg && n.g_per_day === kept[0].g_per_day)
    ? kept[0]
    : null;
}

interface CareDocument {
  id: number;
  kind: string;
  date: string;
  summary: string;
  parsed: any;
}

function careDocuments(date: string): CareDocument[] {
  return rows(`SELECT id, kind, doc_date, created_at, summary, parsed_json FROM health_documents ORDER BY id`)
    .filter((row) => DOC_MAY_CARE.test(`${row.parsed_json ?? ""}\n${row.summary ?? ""}`))
    .map((row) => {
      let parsed: any = null;
      try {
        parsed = row.parsed_json ? JSON.parse(row.parsed_json) : null;
      } catch {
        parsed = null;
      }
      return {
        id: Number(row.id),
        kind: String(row.kind ?? ""),
        date: String(row.doc_date || stampLocalDay(row.created_at)).slice(0, 10),
        summary: String(row.summary ?? ""),
        parsed,
      };
    })
    .filter((doc) => /^\d{4}-\d{2}-\d{2}$/.test(doc.date) && doc.date <= date);
}

function documentFacts(docs: readonly CareDocument[]): Fact[] {
  const out: Fact[] = [];
  for (const doc of docs) {
    const at = { date: doc.date, rank: RANK.document, id: doc.id };
    const facts: any[] = Array.isArray(doc.parsed?.clinical_facts) ? doc.parsed.clinical_facts : [];
    for (const fact of facts) {
      if (!["condition", "procedure", "other"].includes(fact?.kind)) continue;
      const name = String(fact.name ?? "").trim();
      const status = String(fact.status ?? "");
      if (!name || NOT_ESTABLISHED.test(name) || NEVER_WAS.test(status)) continue;
      // An eating disorder in the past still counts; nothing else does once it is closed.
      if (DOC_EATING.test(name)) out.push({ topic: "eating_disorder", state: "on", ...at });
      if (CLOSED.test(status)) continue;
      if (DOC_DIALYSIS.test(name)) out.push({ topic: "dialysis", state: "on", ...at });
      if (fact.kind !== "condition") continue;
      if (DOC_KIDNEY.test(name)) out.push({ topic: "ckd", state: "on", ...at });
      if (DOC_PREGNANT.test(name)) {
        const weeks = /(\d{1,2}) weeks/i.exec(name)?.[1];
        out.push({ topic: "pregnancy", state: "on", weeks: weeks ? Number(weeks) : null, ...at });
      }
    }
    if (!CLINICAL_NOTES.has(doc.kind)) continue;
    const notes = facts
      .filter((fact) => fact?.kind !== "family_history")
      .map((fact) => [fact?.name, fact?.detail].filter(Boolean).join(": "));
    const protein = proteinNumberInNote([doc.summary, ...notes].join("\n"));
    if (protein) out.push({ topic: "clinician_protein", state: "on", protein, ...at });
  }
  return out;
}

const E_KG = (weightLb: unknown): number => (Number(weightLb) > 0 ? Number(weightLb) / LB_PER_KG : 80);
const gramsAt = (n: ProteinNumber, kg: number): number => n.g_per_day ?? (n.g_per_kg ?? 0) * kg;

/**
 * PURE. Whether a clinician's protein number would loosen what holds: past the kidney ceiling, or
 * past the number already there. One that was given holds them under it, unless it was a minimum.
 */
export function looserProtein(protein: ProteinNumber, facts: FoodCareFacts, weightLb: unknown): boolean {
  const kg = E_KG(weightLb);
  const kidneys = facts.ckd || facts.kidney_labs === "persistent";
  if (kidneys && !facts.dialysis && gramsAt(protein, kg) > E.kidney_ceiling_g_per_kg.value * kg) return true;
  const held = facts.clinician_protein;
  if (!held) return false;
  if (held.bound === "minimum" && !kidneys)
    return protein.bound === "limit" || gramsAt(protein, kg) < gramsAt(held, kg);
  return (protein.bound === "minimum" && held.bound !== "minimum") || gramsAt(protein, kg) > gramsAt(held, kg);
}

/**
 * PURE. Nobody but their care team sets a protein number: on dialysis, where too little harms as
 * much as too much, and with a kidney diagnosis under 18 or with no weight to count a limit from.
 */
export function careTeamSetsProtein(
  facts: FoodCareFacts,
  body: { age?: unknown; weight_lb?: unknown } | null
): boolean {
  const age = ageNow(facts, body?.age);
  return facts.dialysis || (facts.ckd && ((age != null && age < 18) || !(E_KG(body?.weight_lb) > 0)));
}

/** PURE. Under what anybody their size needs; with kidney disease a supervised low number is ordinary. */
function unusuallyLow(
  protein: ProteinNumber,
  facts: FoodCareFacts,
  body: { weight_lb?: unknown; height_cm?: unknown }
): boolean {
  if (protein.bound === "minimum") return false;
  const kg = E_KG(body.weight_lb);
  const height = Number(body.height_cm);
  const lean = height >= 120 && height <= 230 ? Math.min(kg, 25 * (height / 100) ** 2) : kg;
  const least =
    facts.ckd || facts.kidney_labs === "persistent"
      ? E.kidney_supervised_g_per_kg.value
      : E.kidney_lowest_g_per_kg.value;
  return Math.round(gramsAt(protein, kg)) < Math.floor(least * lean);
}

/** A lab value as a number; "<15" and ">60" land just past their bound. */
function labNumber(value: unknown): number | null {
  const m = /^\s*([<>≤≥])?=?\s*(\d+(?:\.\d+)?)/.exec(String(value ?? ""));
  if (!m) return null;
  const n = Number(m[2]);
  return m[1] === "<" ? n - 0.01 : m[1] === ">" || m[1] === "≥" ? n + 0.01 : n;
}

const newestFirst = (readings: Map<string, number>): [string, number][] =>
  [...readings.entries()].sort(([a], [b]) => (a < b ? 1 : -1));

/** A report that prints just "GFR", in the unit an estimate comes in. */
const plainGfr = (name: string, unit: unknown): boolean =>
  /^(?:gfr|glomerular filtration(?: rate)?)$/i.test(name.trim()) && /^ml\s*\/?\s*(?:min|m)\b/i.test(String(unit ?? "").trim());

// Read off the documents rather than getMarkerHistory: its numeric series drops a printed
// ">60", which is exactly the reading that ends a run of low ones.
function kidneyLabs(docs: readonly CareDocument[], date: string): Pick<FoodCareFacts, "kidney_labs" | "acr"> {
  // One value a day: a report printing two estimates for one sample is read at its higher one.
  const egfr = new Map<string, number>();
  const acr = new Map<string, number>();
  for (const doc of docs) {
    for (const marker of Array.isArray(doc.parsed?.markers) ? doc.parsed.markers : []) {
      const name = String(marker?.name ?? "");
      const n = labNumber(marker?.value);
      if (n == null) continue;
      if (/gfr|glomerular/i.test(name) && (canonicalMarker(name).key.includes("egfr") || plainGfr(name, marker?.unit))) {
        if (n <= 250) egfr.set(doc.date, Math.max(n, egfr.get(doc.date) ?? 0));
      } else if (/albumin.{0,20}creat|\bu?acr\b/i.test(name)) {
        const mgPerG = /mmol/i.test(String(marker.unit ?? "")) ? n * 8.84 : n;
        acr.set(doc.date, Math.max(mgPerG, acr.get(doc.date) ?? 0));
      }
    }
  }
  const readings = newestFirst(egfr);
  const recovered = readings.findIndex(([, value]) => value >= E.egfr_reduced_below.value);
  const low = recovered < 0 ? readings : readings.slice(0, recovered);
  const span = low.length ? (daysBetweenISO(low[0][0], low[low.length - 1][0]) ?? 0) : 0;
  const lastAcr = newestFirst(acr)[0];
  // An old run of low readings does not hold for ever (marker-validity.ts).
  const stale = low.length > 0 && readingPastValidity("eGFR", readingAgeDays(low[0][0], date));
  return {
    kidney_labs: !low.length || stale ? null : span >= E.egfr_persistent_days.value ? "persistent" : "single",
    acr: lastAcr && lastAcr[1] >= E.acr_raised_from.value ? "raised" : null,
  };
}

// ---- one answer per topic -----------------------------------------------------------

// A number their clinician gave them is never replaced by somebody's retelling of one.
const RETOLD_LOSES = new Set<FactTopic>(["clinician_protein", "clinician_kcal"]);
const newer = (a: Fact, b: Fact): boolean => {
  if (RETOLD_LOSES.has(a.topic) && a.state === "on" && b.state === "on") {
    const weak = (f: Fact) => f.rank === RANK.note || f.rank === RANK.undated;
    if (weak(a) !== weak(b)) return weak(b);
  }
  return a.date !== b.date ? a.date > b.date : a.rank !== b.rank ? a.rank > b.rank : a.id >= b.id;
};
/** Days after their own "no longer" during which a note about them does not bring it back. */
const OWN_WORD_HOLDS_DAYS = 60;

/** The day a pregnancy nobody said ended is over by. */
function pregnancyOverBy(fact: Fact): string {
  // Nobody knows before about week four, so an unnumbered one is read as at least that far along.
  const weeksLeft = E.pregnancy_ends_by_weeks.value - Math.max(4, fact.weeks ?? 4);
  return addDaysISO(fact.date, Math.max(0, weeksLeft) * 7) ?? fact.date;
}

const daysSince = (day: string, date: string): number => daysBetweenISO(date, day) ?? 0;

interface DocumentRead {
  facts: Fact[];
  labs: Pick<FoodCareFacts, "kidney_labs" | "acr">;
}
let documentsKept: KeptRead<DocumentRead> | null = null;

// Every goal read asks, inside a request or not, and documents rarely change.
function documentsRead(date: string): DocumentRead {
  documentsKept = keptRead(documentsKept, date, nothingWritten, () => {
    const docs = careDocuments(date);
    return { facts: documentFacts(docs), labs: kidneyLabs(docs, date) };
  });
  return documentsKept.value;
}

/**
 * The number they stated in a target written before origins were recorded, or null. Rows since
 * then carry `protein_origin`, and what they said is a memory row above, deletable there; so an
 * inferred one yields to anything said about it on that day or later.
 */
function statedInTargets(date: string, said: Fact | undefined): number | null {
  const history = rows(
    `SELECT id, effective_date AS date, source, note, protein_g, protein_origin FROM nutrition_targets
      WHERE effective_date <= ? AND protein_g > 0 ORDER BY effective_date, id`,
    date
  );
  if (!history.length || history[history.length - 1].protein_origin != null) return null;
  const read = proteinOrigin(history);
  return read?.origin === "stated" && !(said && said.date >= read.since) ? read.protein_g : null;
}

// The day an age under 18 was stated is kept beside it (food-care-learn.ts), so nobody stays 17.
export const AGE_STATED_KEY = "food_care_age_stated";

function yearsSinceAge(date: string): number {
  try {
    const kept = JSON.parse(getAppState(AGE_STATED_KEY) ?? "null");
    if (!kept || Number(kept.age) !== Number(rows(`SELECT age FROM profile WHERE id = 1`)[0]?.age)) return 0;
    return Math.max(0, Math.floor(daysSince(String(kept.date), date) / 365.25)) || 0;
  } catch {
    return 0;
  }
}

function readFacts(date: string): FoodCareFacts {
  const docs = documentsRead(date);
  const last = new Map<FactTopic, Fact>();
  const body = rows(`SELECT sex, weight_lb, height_cm FROM profile WHERE id = 1`)[0] ?? {};
  const man = /^\s*m/i.test(String(body.sex ?? ""));
  const read = [...profileFacts(), ...docs.facts, ...contextFacts(date), ...memoryFacts(date)];
  // Two things in a document are weighed before they count: a pregnancy where a man is on file, and
  // a protein number, once the rest is known.
  const waits = (f: Fact): boolean =>
    f.rank === RANK.document && (f.topic === "clinician_protein" || (f.topic === "pregnancy" && man));
  const all = read.filter((f) => !waits(f));
  const saidOff = (topic: FactTopic, before: string): boolean =>
    all.some(
      (f) =>
        f.topic === topic &&
        f.rank === RANK.said &&
        f.state === "off" &&
        f.date <= date &&
        daysSince(f.date, before) <= OWN_WORD_HOLDS_DAYS
    );
  for (const fact of all) {
    if (fact.date > date || (fact.rank === RANK.note && saidOff(fact.topic, fact.date))) continue;
    const held = last.get(fact.topic);
    if (!held || newer(fact, held)) last.set(fact.topic, fact);
  }
  const on = (topic: FactTopic): Fact | null => {
    const fact = last.get(topic);
    return fact?.state === "on" ? fact : null;
  };
  const expecting = on("pregnancy");
  const pregnancy = expecting && date <= pregnancyOverBy(expecting) ? expecting : null;
  const fed = on("breastfeeding");
  const feeding = fed && (!fed.date || daysSince(fed.date, date) <= E.breastfeeding_stands_days.value) ? fed : null;
  const disorder = on("eating_disorder");
  const fine = on("food_numbers");

  // What ended: a pregnancy they said ended, or one that is over by its dates; and breastfeeding.
  const pregnancyEnded = pregnancy ? null : expecting ? pregnancyOverBy(expecting) : (last.get("pregnancy")?.ended ?? null);
  const fedLast = last.get("breastfeeding");
  const fedUntil = fedLast?.state === "off" && !fedLast.mistake ? (fedLast.date ?? null) : null;
  const ended = [pregnancyEnded, fedUntil].filter((day): day is string => !!day && day <= date).sort().pop() ?? null;
  const asked = on("cut");
  const paused =
    ended != null && daysSince(ended, date) <= E.cut_paused_days.value && !(asked != null && asked.date >= ended);

  const resting = pregnancyEnded != null && daysSince(pregnancyEnded, date) < E.after_pregnancy_days.value;
  // Breastfeeding with no age given: the birth on record tells it.
  const born = feeding?.born ?? (feeding ? pregnancyEnded : null);

  const facts: FoodCareFacts = {
    pregnancy: !!pregnancy,
    pregnancy_weeks:
      pregnancy?.weeks != null ? pregnancy.weeks + Math.floor(daysSince(pregnancy.date, date) / 7) : null,
    breastfeeding: !!feeding,
    child_days: born ? daysSince(born, date) : null,
    feeding_part: feeding?.part === true,
    after_pregnancy: resting,
    rests_until: resting && pregnancyEnded ? addDaysISO(pregnancyEnded, E.after_pregnancy_days.value) : null,
    cut_paused: paused,
    own_cut_from: feeding?.date || ended,
    eating_disorder: !!disorder,
    // Said after the disorder was, not before it.
    food_numbers_fine: !!fine && !!disorder && fine.date >= disorder.date,
    ckd: !!on("ckd"),
    dialysis: !!on("dialysis"),
    clinician_protein: on("clinician_protein")?.protein ?? null,
    clinician_kcal: on("clinician_kcal")?.kcal ?? null,
    own_protein: on("own_protein")?.protein ?? null,
    years_since_age: yearsSinceAge(date),
    stated_target_g: statedInTargets(date, last.get("own_protein")),
    ...docs.labs,
  };

  const asks: NonNullable<FoodCareFacts["document_asks"]> = {};
  const recent = (f: Fact): boolean => daysSince(f.date, date) <= DOCUMENT_ASKED_DAYS;
  for (const fact of read.filter(waits).sort((a, b) => (newer(a, b) ? 1 : -1))) {
    const held = last.get(fact.topic);
    if (fact.date > date || (held && !newer(fact, held))) continue;
    if (fact.topic === "pregnancy") {
      if (recent(fact) && date <= pregnancyOverBy(fact))
        asks.pregnancy = { weeks: fact.weeks ?? null, date: fact.date };
    } else if (looserProtein(fact.protein!, facts, body.weight_lb) || unusuallyLow(fact.protein!, facts, body)) {
      if (recent(fact)) asks.protein = { number: fact.protein!, date: fact.date };
    } else {
      last.set(fact.topic, fact);
      facts.clinician_protein = fact.protein!;
      facts.clinician_protein_noted = true;
      delete asks.protein;
    }
  }
  return asks.protein || asks.pregnancy ? { ...facts, document_asks: asks } : facts;
}
/** An older document is not brought up. */
const DOCUMENT_ASKED_DAYS = 365;

/** What is on record as of a date: kept until something it was read from is written. */
export function foodCareFacts(date: string = localDateISO()): FoodCareFacts {
  return requestMemo(`food_care_facts:${date}`, () => readFacts(date), copyDeep);
}

// ---- what the facts do ----------------------------------------------------------------

export interface FoodCareBody {
  age?: number | null;
  height_cm?: number | null;
  weight_lb?: number | null;
  goal_weight_lb?: number | null;
  goal_mode?: string | null;
}

const positive = (value: unknown): number | null => {
  const n = Number(value);
  return value != null && value !== "" && Number.isFinite(n) && n > 0 ? n : null;
};

function bmiOf(weightLb: unknown, heightCm: unknown): number | null {
  const weight = positive(weightLb);
  const height = positive(heightCm);
  // Outside this a height is a typo or another unit (protein-reference.ts reads it the same way).
  if (!weight || !height || height < 120 || height > 230) return null;
  return weight / LB_PER_KG / (height / 100) ** 2;
}

/** Their age today: one stated under 18 moves with the years since it was stated. */
export const ageNow = (facts: FoodCareFacts, age: unknown): number | null => {
  const stated = positive(age);
  return stated != null && stated < E.adult_from_age.value ? stated + (facts.years_since_age ?? 0) : stated;
};

const isChild = (facts: FoodCareFacts, body: FoodCareBody): boolean => {
  const age = ageNow(facts, body.age);
  return age != null && age < E.adult_from_age.value;
};

/** Under this a calorie number is a plan to follow with their care team: Cairn never sets it, nor its own beside it. */
const CARE_TEAM_PLAN_BELOW_KCAL = 1200;
export const careTeamPlan = (kcal: KcalNumber | null | undefined): boolean =>
  kcal != null && kcal.bound !== "minimum" && kcal.kcal < CARE_TEAM_PLAN_BELOW_KCAL;

/** PURE. Whether Cairn may set a deficit for this person at all, and why not. */
export function deficitCare(facts: FoodCareFacts, body: FoodCareBody): DeficitCare {
  const reasons: DeficitReason[] = [];
  if (facts.pregnancy) reasons.push("pregnancy");
  if (facts.breastfeeding) reasons.push("breastfeeding");
  if (facts.after_pregnancy) reasons.push("after_pregnancy");
  // Only somebody whose goal is to lose has a cut to pause.
  const goalLb = positive(body.goal_weight_lb);
  const losing = body.goal_mode ? body.goal_mode === "lose" : goalLb != null && goalLb < (positive(body.weight_lb) ?? 0);
  if (facts.cut_paused && !reasons.length && losing) reasons.push("cut_paused");
  if (facts.eating_disorder) reasons.push("eating_disorder");
  if (facts.dialysis) reasons.push("dialysis");
  const plan = careTeamPlan(facts.clinician_kcal);
  if (plan) reasons.push("care_team_plan");
  if (isChild(facts, body)) {
    // The adult BMI line says nothing about a child, who is already covered.
    reasons.push("under_18");
  } else {
    const now = bmiOf(body.weight_lb, body.height_cm);
    const goal = bmiOf(body.goal_weight_lb, body.height_cm);
    if (now != null && now < E.underweight_bmi.value) reasons.push("underweight");
    if (goal != null && goal < E.underweight_bmi.value) reasons.push("underweight_goal");
  }
  // A gentle cut of their own: once the milk is established, after the six weeks that follow a
  // pregnancy, and only when nothing else holds.
  const established = !facts.breastfeeding || (facts.child_days ?? 0) >= E.own_cut_from_child_days.value;
  const theirs =
    established && reasons.length > 0 && reasons.every((r) => r === "breastfeeding" || r === "cut_paused");
  return {
    off: reasons.length > 0,
    reasons,
    no_numbers: plan || (facts.eating_disorder && !facts.food_numbers_fine),
    own_cut_from: theirs ? (facts.own_cut_from ?? null) : null,
    own_cut_floor_kcal: theirs && facts.breastfeeding ? E.breastfeeding_floor_kcal.value : null,
  };
}

/**
 * PURE. The energy a day pregnancy or breastfeeding adds to maintenance. `measured` is how much of
 * that maintenance was read off what they ate and weighed: milk is already in that part.
 */
export function extraKcal(facts: FoodCareFacts, body: FoodCareBody, measured = 0): number {
  let extra = 0;
  if (facts.pregnancy) {
    const weeks = facts.pregnancy_weeks;
    extra =
      weeks == null
        ? E.pregnancy_unknown_kcal.value
        : E.pregnancy_kcal.value[weeks < 14 ? 0 : weeks < 28 ? 1 : 2];
    if (extra && (bmiOf(body.weight_lb, body.height_cm) ?? 0) >= E.pregnancy_less_from_bmi.value)
      extra = Math.max(0, extra - E.pregnancy_less_kcal.value);
  }
  if (facts.breastfeeding) {
    const child = facts.child_days;
    const milk =
      facts.feeding_part || (child != null && child > 365)
        ? E.breastfeeding_part_kcal.value
        : child != null && child > 182
          ? E.breastfeeding_later_kcal.value
          : E.breastfeeding_kcal.value;
    extra += milk * (1 - Math.min(1, Math.max(0, measured)));
  }
  return Math.round(extra);
}

/** PURE. A calorie number held to their clinician's: exact, or on the right side of it. */
export function heldKcal(kcal: KcalNumber | null | undefined, value: number): number {
  if (!kcal) return value;
  return kcal.bound === "limit" ? Math.min(value, kcal.kcal) : kcal.bound === "minimum" ? Math.max(value, kcal.kcal) : kcal.kcal;
}

/** PURE. The protein in force, from the usual formula number and the person's weight. */
export function proteinCare(facts: FoodCareFacts, body: FoodCareBody, usualG: number): ProteinCare {
  const kg = (positive(body.weight_lb) ?? 0) / LB_PER_KG;
  const grams = (n: ProteinNumber | null): number | null =>
    n?.g_per_day != null ? n.g_per_day : n?.g_per_kg != null && kg > 0 ? Math.round(n.g_per_kg * kg) : null;
  const child = isChild(facts, body);
  const labsOnly = facts.kidney_labs === "persistent" && !facts.ckd && !facts.dialysis;
  const kidneys = facts.ckd || facts.kidney_labs === "persistent";
  // With no weight on file there is nothing to count the kidney bound from either.
  const careTeamOnly = facts.dialysis || (kidneys && (child || !(kg > 0)));
  const kidneyRule = kidneys && !careTeamOnly;
  const usual = usualG > 0 ? usualG : null;
  const ceiling = Math.round(E.kidney_ceiling_g_per_kg.value * kg);
  const lowest = Math.round(E.kidney_lowest_g_per_kg.value * kg);
  // What Cairn would say with no clinician and no choice of theirs; null = nothing.
  const base = careTeamOnly ? null : kidneyRule ? Math.max(lowest, Math.min(usual ?? ceiling, ceiling)) : usual;

  const theirs = grams(facts.clinician_protein);
  // A nutritionist, or a retelling, does not lift what a kidney finding holds.
  const over = facts.clinician_protein?.nutritionist && (careTeamOnly || (kidneyRule && (theirs ?? 0) > ceiling));
  const given = over ? null : theirs;
  // Their own number stands, higher or lower. Where kidneys, a clinician or a deficit that is
  // off speak too, it counts only when it is lower than what those give; held down by lab
  // readings alone, a higher one stands as well.
  const plain = !kidneys && !facts.dialysis && given == null && !deficitCare(facts, body).off;
  const chosen =
    careTeamOnly && !labsOnly ? null : (grams(facts.own_protein) ?? (plain ? (facts.stated_target_g ?? null) : null));
  const own = chosen != null && (plain || base == null || chosen < base || (labsOnly && kidneyRule)) ? chosen : null;
  const labs = labsOnly ? ({ labs_only: true } as const) : {};

  if (given != null) {
    const bound = facts.clinician_protein?.bound ?? "target";
    if (bound === "limit") {
      const target = Math.min(given, own ?? base ?? given);
      // Under a limit, eating less than it is fine, down to the ordinary adult minimum.
      return {
        source: "clinician",
        bound,
        target_g: target,
        floor_g: Math.min(target, lowest || target),
        ceiling_g: own != null ? Math.min(given, own) : given,
        hold_increases: true,
        usual_g: base,
      };
    }
    const target = bound === "minimum" ? Math.max(given, own ?? base ?? given) : given;
    return {
      source: "clinician",
      bound,
      target_g: target,
      floor_g: given,
      ceiling_g: target,
      hold_increases: true,
      usual_g: base,
    };
  }
  if (own != null)
    return {
      source: "own",
      bound: "target",
      target_g: own,
      floor_g: own,
      ceiling_g: own,
      hold_increases: true,
      usual_g: base,
      ...(base != null && own > base ? labs : {}),
    };
  if (careTeamOnly)
    return {
      source: "care_team_only",
      bound: null,
      target_g: null,
      floor_g: null,
      ceiling_g: null,
      hold_increases: true,
      usual_g: base,
    };
  if (kidneyRule && base != null)
    return {
      source: "kidney",
      bound: "limit",
      target_g: base,
      floor_g: Math.min(lowest, base),
      ceiling_g: ceiling,
      hold_increases: true,
      usual_g: base,
      ...labs,
    };
  return {
    source: "usual",
    bound: null,
    target_g: usualG,
    floor_g: usualG,
    ceiling_g: null,
    hold_increases: facts.acr === "raised",
    usual_g: usualG,
  };
}

/** PURE. A stored or proposed protein number held inside what is in force; null = none given. */
export function heldProtein(protein: ProteinCare, value: number | null | undefined): number | null {
  if (protein.source === "care_team_only") return null;
  const n = positive(value) ?? protein.target_g;
  if (n == null) return null;
  const raised = protein.floor_g != null ? Math.max(n, protein.floor_g) : n;
  return Math.round(protein.ceiling_g != null ? Math.min(raised, protein.ceiling_g) : raised);
}

/**
 * The resolved read for a date: the protein in force and where it comes from, and whether an
 * automatic deficit is off and why. `body` is the person as the caller already holds them.
 */
export const foodCare = (usualG: number, body: FoodCareBody, date: string = localDateISO()): FoodCare =>
  resolveFoodCare(foodCareFacts(date), body, usualG);

/** PURE. The same read over facts already in hand. */
export function resolveFoodCare(facts: FoodCareFacts, body: FoodCareBody, usualG: number, measured = 0): FoodCare {
  const protein = proteinCare(facts, body, usualG);
  const deficit = deficitCare(facts, body);
  const known = facts.ckd || facts.dialysis || facts.kidney_labs === "persistent";
  const repeat = known ? null : facts.kidney_labs === "single" ? "egfr" : facts.acr === "raised" ? "acr" : null;
  const kcal = careTeamPlan(facts.clinician_kcal) ? null : (facts.clinician_kcal ?? null);
  return {
    protein,
    deficit,
    kcal,
    extra_kcal: extraKcal(facts, body, measured),
    repeat,
    active: protein.source !== "usual" || deficit.off || kcal != null || repeat != null,
  };
}

/** Whether an automatic deficit is off, filling in from the stored person what `body` leaves out. */
export function deficitGuard(body?: FoodCareBody | null, date: string = localDateISO()): DeficitCare {
  const stored = rows(`SELECT age, height_cm, weight_lb, goal_weight_lb, goal_mode FROM profile WHERE id = 1`)[0] ?? {};
  return deficitCare(foodCareFacts(date), {
    age: body?.age ?? stored.age,
    height_cm: body?.height_cm ?? stored.height_cm,
    weight_lb: body?.weight_lb ?? resolvedCurrentBodyweight(stored, date)?.weight_lb,
    goal_weight_lb: body?.goal_weight_lb !== undefined ? body.goal_weight_lb : stored.goal_weight_lb,
    goal_mode: body?.goal_mode !== undefined ? body.goal_mode : stored.goal_mode,
  });
}

/** The first day a gentle cut of their own counts, when only a recent birth or loss, or a young baby, holds it back; else null. */
export function ownCutStarts(goal: any, date: string = localDateISO()): string | null {
  const reasons: string[] = goal?.care?.deficit.reasons ?? [];
  const { breastfeeding, child_days: child, rests_until: rested } = foodCareFacts(date);
  if (goal?.care?.deficit.own_cut_from != null || !reasons.length || (breastfeeding && child == null)) return null;
  if (!reasons.every((r) => ["breastfeeding", "after_pregnancy", "cut_paused"].includes(r))) return null;
  const milk = breastfeeding ? addDaysISO(date, Math.max(0, E.own_cut_from_child_days.value - (child ?? 0))) : null;
  return [milk, rested].filter((day): day is string => !!day).sort().pop() ?? null;
}

/** Fail-soft `deficitGuard().off`, for a surface choosing its words. */
export function deficitOff(date: string = localDateISO()): boolean {
  try {
    return deficitGuard(null, date).off;
  } catch {
    return false;
  }
}

// Program state, weekly stats and maintenance are cached on the profile they personalize on,
// and none of those tables shows this.
registerTrainingSignature(() => (deficitOffKept() ? "no_deficit" : null));

// Those caches ask on every hit, so it is kept until something it was read from is written.
let offKept: KeptRead<boolean> | null = null;
function deficitOffKept(): boolean {
  offKept = keptRead(offKept, localDateISO(), nothingWritten, () => deficitOff());
  return offKept.value;
}

/** Their clinician gave a daily calorie number: it stands as said, on every day. */
export const kcalGiven = (date: string = localDateISO()): boolean => foodCareFacts(date).clinician_kcal != null;

/** No calorie or protein numbers at all for this person, as of a date. */
export const noFoodNumbers = (date: string = localDateISO()): boolean =>
  deficitCare(foodCareFacts(date), {}).no_numbers;

/**
 * The protein number a person themselves stated in a target they are saving, or null.
 * A target row with source "user" is no proof: often only calories were spoken of and Cairn's
 * own earlier protein was carried along. So the caller says whether THIS number was stated, and
 * one equal to the number already in force reads as carried.
 */
export function statedOwnProtein(input: {
  protein_g?: number | null;
  stated: boolean;
  in_force_g: number | null;
}): number | null {
  const n = positive(input.protein_g);
  if (!input.stated || n == null || n < 20) return null;
  return input.in_force_g != null && Math.round(n) === Math.round(input.in_force_g) ? null : Math.round(n);
}
