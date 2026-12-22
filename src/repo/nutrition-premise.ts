// THE PREMISE OF A CALORIE DRAFT: a step from the target in force, for one reason.
//
// A hash of the measured maintenance and the weight trend used to stand in for this, so one
// weigh-in could end a draft without a word while a new goal or a number of the person's own
// did not. The server writes down what the step starts from and what it answers when the draft
// is stored, and reads it back at every gate. A step may get smaller as the evidence moves and
// never larger. Rows stored without a premise keep the hash (proposal-truth.ts).
//
// A protein step alone is held by its own rule (domain/brain/protein-step.ts), and a number the
// person named is theirs: neither carries this.
import { db } from "../db.js";
import { cutIntakeFloorAt, cutReaffirmation, deriveCutTarget, LOWERING_SPACING_DAYS } from "./cut-target.js";
import { currentEnergyDeficiencyRead } from "./energy-deficiency-snapshot.js";
import { estimateExpenditure } from "./expenditure.js";
import { deficitGuard, foodCareFacts, heldKcal, noFoodNumbers } from "./food-care.js";
import { nutritionFloorsFor } from "./nutrition-safety.js";
import { getActiveNutritionTarget, getLatestNutritionTarget } from "./nutrition.js";
import { computeGoalCheck, effectiveGoalMode, getProfile } from "./profile.js";
import { illnessKeys, type PremiseChange, type PremiseRead } from "./proposal-premise.js";
import { proteinStepWords } from "./protein-target.js";
import { addDaysISO, localDateISO } from "./shared.js";
import { currentUnderfuelingRead } from "./underfueling-snapshot.js";

/** The smallest calorie move worth calling a change: the floor of the bounded 100-250 step. */
export const MIN_MEANINGFUL_TARGET_STEP_KCAL = 100;
/** The most the team takes off in one step. */
export const MAX_LOWERING_STEP_KCAL = 250;
export const MEASURED_TDEE_BASES = new Set(["outcome_trend", "blended_outcome_prior"]);
/** Maintenance moving by less than this is a weigh-in, not news. */
export const NUTRITION_TDEE_BAND_KCAL = 50;
export const NUTRITION_EVIDENCE_WINDOW_DAYS = 21;
// Targets are shown to a person, so a step lands on a round number.
const ROUND_KCAL = 25;
export const CHECKIN_INSTRUCTION = "nutrition: adaptive check-in";
const PROTECTIVE_INSTRUCTION = "auto: protective fuel";

type Sign = "underfuel" | "deficit";

export interface NutritionPremise {
  version: 1;
  as_of_date: string;
  why: "protect" | "pace" | "hold";
  /**
   * The number in force it steps from, whether that was a stored target or the formula, and the
   * latest target row then: a review window running out changes the number, never the row.
   */
  from: { kcal: number; stored: boolean; row?: number | null };
  /** The step as first asked, with its sign. What it asks now is the payload's own number. */
  step_kcal: number;
  goal: string;
  cut: boolean;
  maintenance: { kcal: number | null; measured: boolean; confidence: number };
  /** The under-fuelling signs that were there; one that never was cannot have settled. */
  signs: Sign[];
  /** Illness already on record: known, so never "new". */
  illness: string[];
  /** The newest target the person set themselves. */
  own_target: number;
}

export interface NutritionPremiseRead extends PremiseRead {
  /** The number the step comes to today, when that is not what the draft says. */
  target_kcal?: number;
  /** What it steps from today, and why it is not the step first asked. */
  from_kcal?: number;
  smaller?: Smaller;
}

type Smaller = "trend" | "maintenance" | "floor" | "bounded" | "in_force";

const CONFIDENCE = ["none", "low", "medium", "high"];

function maintenanceOn(date: string): NutritionPremise["maintenance"] {
  const estimate = estimateExpenditure(NUTRITION_EVIDENCE_WINDOW_DAYS, { asOf: date, syncMeasuredRmr: false });
  return {
    kcal: estimate.tdee ?? null,
    measured: estimate.tdee != null && MEASURED_TDEE_BASES.has(String(estimate.tdee_basis)),
    confidence: CONFIDENCE.indexOf(String(estimate.confidence)),
  };
}

/**
 * The calories in force: the goal check's effective target, which is what the check-in measures
 * its step from (coachOps/nutrition.ts). A target past its review window is not in force and
 * the formula stands in for it, so the stored rows only answer when there is no goal read.
 */
export function kcalInForce(date: string): number {
  const ladder: Array<() => unknown> = [
    () => (computeGoalCheck() as any)?.effective_target?.target_kcal,
    () => getActiveNutritionTarget(date)?.target_kcal,
    () => getLatestNutritionTarget(date)?.target_kcal,
  ];
  for (const read of ladder) {
    try {
      // A macro-only row stores no calories: absence is NaN here, never 0.
      const value = Number(read() ?? Number.NaN);
      if (Number.isFinite(value)) return value;
    } catch {
      // Each rung is independently fail-soft; a broken read falls to the next.
    }
  }
  return Number.NaN;
}

function goalOf(date: string): Pick<NutritionPremise, "goal" | "cut"> {
  const profile = (getProfile() ?? {}) as any;
  return {
    goal: `${effectiveGoalMode(profile) ?? ""}:${profile.goal_weight_lb ?? ""}`,
    cut: cutReaffirmation(date).reaffirmed,
  };
}

const latestRow = (date: string): number | null => getLatestNutritionTarget(date)?.id ?? null;

/** The lowest the team may take calories on a date: the tighter of the cut's floor and theirs. */
export function loweringFloorKcal(date = localDateISO()): number {
  const lowest = Math.max(cutIntakeFloorAt(date) ?? 0, nutritionFloorsFor(computeGoalCheck()).kcalFloor);
  return Math.ceil(lowest / ROUND_KCAL) * ROUND_KCAL;
}

/** Did the calories in force go down inside the spacing, whoever lowered them? */
function loweredLately(since: string, date: string): boolean {
  const rows = db
    .prepare(
      `SELECT effective_date AS on_date, target_kcal AS kcal FROM nutrition_targets
        WHERE target_kcal IS NOT NULL AND effective_date <= ? ORDER BY effective_date DESC, id DESC`
    )
    .all(date) as Array<{ on_date: string; kcal: number }>;
  // One day, one number: the last one written for it.
  const days = rows.filter((row, i) => row.on_date !== rows[i - 1]?.on_date);
  return days.some((row, i) => row.on_date > since && days[i + 1] != null && row.kcal < days[i + 1].kcal);
}

/** Did a protective raise land inside the spacing? One that was undone has no target row left. */
function protectedLately(since: string, date: string): boolean {
  const rows = db
    .prepare(
      `SELECT p.parsed_json FROM brain_decisions d
         JOIN nutrition_targets t ON d.source_ref_type = 'nutrition_target' AND t.id = CAST(d.source_ref_key AS INTEGER)
         JOIN plan_proposals p ON p.id = json_extract(d.action_json, '$.plan_proposal_id')
        WHERE d.kind = 'nutrition_target' AND t.effective_date > ? AND t.effective_date <= ?`
    )
    .all(since, date) as Array<{ parsed_json: string }>;
  return rows.some((row) => {
    const parsed = JSON.parse(row.parsed_json);
    const { underfueling_signature, energy_deficiency_signature } = parsed.nutrition ?? {};
    return nutritionPremise(parsed)?.why === "protect" || !!(underfueling_signature || energy_deficiency_signature);
  });
}

/**
 * Why a team step down may not be routed today, or null. Two weeks between two of them, and none
 * while they show signs of needing more food or within two weeks of being given more.
 */
export function loweringTooEarly(parsed: any, date = localDateISO()): "fuel_first" | "too_soon" | null {
  const premise = nutritionPremise(parsed);
  if (!premise || calorieWay(premise) >= 0) return null;
  const since = addDaysISO(date, -LOWERING_SPACING_DAYS)!;
  if (protectedLately(since, date)) return "fuel_first";
  if (signShows(date)) return "fuel_first";
  return loweredLately(since, date) ? "too_soon" : null;
}

const ownTarget = (): number =>
  Number((db.prepare(`SELECT MAX(id) AS id FROM nutrition_targets WHERE source = 'user'`).get() as any)?.id) || 0;

const SIGNS: Record<Sign, (date: string) => string> = {
  underfuel: (date) => currentUnderfuelingRead(date).state,
  deficit: (date) => currentEnergyDeficiencyRead(date).state,
};
const SHOWS = ["prescription_strain", "persistent_strain", "sustained_cluster"];
const signShows = (date: string): boolean => Object.values(SIGNS).some((read) => SHOWS.includes(read(date)));
// Only a read that positively finds them well fed. A thin or mixed one is absent evidence.
const SETTLED = ["near_target", "clear"];

const askedKcal = (parsed: any): number => Number(parsed?.nutrition?.target_kcal ?? Number.NaN);
/** Which way a premised draft moves calories: 1 up, -1 down, 0 for one that holds them. */
export const calorieWay = (premise: NutritionPremise): number =>
  premise.why === "hold" ? 0 : Math.sign(premise.step_kcal);
/** How far the draft asks to move them now. */
export const calorieStep = (parsed: any, premise: NutritionPremise): number =>
  Math.abs(askedKcal(parsed) - premise.from.kcal);

/** Theirs already: a number from chat, or the answer to a question they put. */
const theirWords = (instruction: string): boolean => /^(?:chat\b|background: chat|what[ -]?if\b)/i.test(instruction);

/**
 * The premise of a calorie payload, or null when there is no step here to hold it to. A step down
 * past the most the team takes off at once is stored at that size, in words said from the number.
 */
export function captureNutritionPremise(parsed: any, instruction = "", asOf = localDateISO()): NutritionPremise | null {
  const to = askedKcal(parsed);
  const from = kcalInForce(asOf);
  if (!Number.isFinite(to) || !Number.isFinite(from) || theirWords(instruction)) return null;
  const step = Math.max(-MAX_LOWERING_STEP_KCAL, Math.round(to - from));
  if (to - from < -MAX_LOWERING_STEP_KCAL) rewrite(parsed, () => sayStep(parsed, from, from + step, "bounded"));
  const signs = step > 0 ? (Object.keys(SIGNS) as Sign[]).filter((sign) => SHOWS.includes(SIGNS[sign](asOf))) : [];
  const protects =
    signs.length > 0 ||
    instruction.startsWith(PROTECTIVE_INSTRUCTION) ||
    (instruction === CHECKIN_INSTRUCTION && parsed.protective === true);
  return {
    version: 1,
    as_of_date: asOf,
    why: Math.abs(step) < ROUND_KCAL ? "hold" : step > 0 && protects ? "protect" : "pace",
    from: { kcal: from, stored: getActiveNutritionTarget(asOf)?.target_kcal != null, row: latestRow(asOf) },
    step_kcal: step,
    ...goalOf(asOf),
    maintenance: maintenanceOn(asOf),
    signs,
    illness: illnessKeys(asOf, asOf),
    own_target: ownTarget(),
  };
}

export function nutritionPremise(parsed: any): NutritionPremise | null {
  const premise = parsed?.kind === "nutrition_target" ? parsed.proposal_truth?.premise : null;
  return premise?.version === 1 && premise.from && premise.maintenance ? premise : null;
}

/**
 * The maintenance a raise may not pass: the cut's own anchor while the cut is affirmed, and the
 * record's measured one for a protective raise whose cut was put in question since. Null: this
 * raise is not a cut's, so nothing here bounds it.
 */
export function raiseCeiling(parsed: any, date: string): { kcal: number; measured: boolean } | null {
  if (cutReaffirmation(date).reaffirmed) {
    const anchor = deriveCutTarget(date);
    return anchor ? { kcal: anchor.tdee_kcal, measured: anchor.tdee_basis === "logged_reality" } : null;
  }
  const premise = nutritionPremise(parsed);
  if (premise?.why !== "protect" || !premise.cut) return null;
  const { kcal, measured } = maintenanceOn(date);
  return kcal == null ? null : { kcal, measured };
}

/**
 * Is the step still about something true, and how big is it today? `cap` also holds a raise to
 * maintenance: for an ask on screen and for a yes. One that lands by itself is capped at its
 * boundary, which has its own receipt for it.
 */
export function readNutritionPremise(
  parsed: any,
  date = localDateISO(),
  opts: { cap?: boolean } = {}
): NutritionPremiseRead {
  const premise = nutritionPremise(parsed)!;
  const ends = (change: PremiseChange): NutritionPremiseRead => ({ status: "changed", change, person_edited: false });
  const unread: NutritionPremiseRead = { status: "unverified", change: null, person_edited: false };
  try {
    const { why } = premise;
    const way = calorieWay(premise);
    const to = askedKcal(parsed);
    if (noFoodNumbers(date) || (way < 0 && deficitGuard(null, date).off)) return ends("food_care");
    const given = foodCareFacts(date).clinician_kcal;
    if (given && heldKcal(given, to) !== to) return ends("care_number");
    if (ownTarget() !== premise.own_target) return ends("own_target");
    const { goal, cut } = goalOf(date);
    if (why !== "protect" && (goal !== premise.goal || cut !== premise.cut)) return ends("goal");
    if (way < 0 && illnessKeys(premise.as_of_date, date).some((key) => !premise.illness.includes(key)))
      return ends("illness");
    const inForce = kcalInForce(date);
    if (!Number.isFinite(inForce)) return unread;
    const stored = getActiveNutritionTarget(date)?.target_kcal != null;
    // Between two readings of the formula nobody moved anything. Nor did anybody when the review
    // window of the same target ran out: protection is read against what is in force now.
    const rowStands = premise.from.row != null && premise.from.row === latestRow(date);
    if (inForce !== premise.from.kcal && (stored || premise.from.stored) && !(why === "protect" && rowStands))
      return ends(way && (inForce - to) * way >= 0 ? "fulfilled" : "target_moved");
    const now = maintenanceOn(date);
    if (premise.maintenance.measured && !now.measured) return unread;
    if (premise.signs.length && premise.signs.every((sign) => SETTLED.includes(SIGNS[sign](date))))
      return ends("settled");

    // The same plan from today's maintenance. A thinner record than the one it was written on
    // is absent evidence: it never shrinks a step and never ends one.
    const thinner = now.confidence < premise.maintenance.confidence;
    const drift = premise.maintenance.measured && !thinner ? now.kcal! - premise.maintenance.kcal! : 0;
    const news = Math.abs(drift) >= NUTRITION_TDEE_BAND_KCAL ? drift : 0;
    if (why === "hold")
      return Math.abs(news) >= MIN_MEANINGFUL_TARGET_STEP_KCAL
        ? ends("trend")
        : { status: "current", change: null, person_edited: false };
    const first = Math.abs(premise.step_kcal);
    const shown = (to - inForce) * way;
    if (shown <= 0) return ends("fulfilled");
    let step = Math.min(shown, first);
    let smaller: Smaller = "in_force";
    if (why === "pace" && news * way < 0) {
      const today = first + news * way;
      if (today < Math.min(first, MIN_MEANINGFUL_TARGET_STEP_KCAL)) return ends("trend");
      if (today < step) {
        step = Math.floor(today / ROUND_KCAL) * ROUND_KCAL;
        smaller = "trend";
      }
    }
    let floored = false;
    if (way < 0) {
      // Whoever says yes, and however long it waited: less food never lands on a sign of too little.
      if (signShows(date)) return ends("fuel_first");
      const room = inForce - loweringFloorKcal(date);
      if (room < step) {
        if (room < Math.min(first, MIN_MEANINGFUL_TARGET_STEP_KCAL)) return ends("at_floor");
        step = room;
        smaller = "floor";
        floored = true;
      }
    }
    const ceiling = opts.cap && way > 0 ? raiseCeiling(parsed, date) : null;
    if (ceiling && inForce + step > ceiling.kcal) {
      if (!ceiling.measured) return unread;
      step = Math.round(ceiling.kcal - inForce);
      smaller = "maintenance";
      if (step < Math.min(first, MIN_MEANINGFUL_TARGET_STEP_KCAL)) return ends("at_maintenance");
    }
    return {
      status: "current",
      change: null,
      person_edited: false,
      // A drift of the formula alone is not worth new words. A floor is exact, and a raise that
      // starts somewhere else now is said from there.
      ...(shown - step >= ROUND_KCAL || floored || (why === "protect" && stored !== premise.from.stored)
        ? { target_kcal: Math.round(inForce + step * way), from_kcal: inForce, smaller }
        : {}),
    };
  } catch {
    return unread;
  }
}

export interface AskWords {
  summary: string;
  rationale: string | null;
}

const proteinSaid = ({ protein_step: step }: any): string =>
  step ? proteinStepWords(step.from_g, step.to_g, step.heading_g, step.why) : "";

function rewrite(parsed: any, change: (parsed: any) => AskWords): AskWords {
  const words = change(parsed);
  // The notes spoke for the number as it was first written.
  delete parsed.notes;
  delete parsed.rationale_provenance;
  Object.assign(parsed, words);
  parsed.proposal_truth = { ...parsed.proposal_truth, recomposed: true };
  return words;
}

const WHY_SMALLER: Record<Smaller, string> = {
  trend: "Your recent weigh-ins ask for a smaller step than first suggested.",
  maintenance: "It stops at your measured maintenance, so the step is smaller than first suggested.",
  floor: "It stops at the lowest this cut goes, so the step is smaller than first suggested.",
  bounded: `Calories come down by ${MAX_LOWERING_STEP_KCAL} a day at most in one step.`,
  in_force: "It is counted from the calories you have now.",
};

/** The step said from its two numbers, with the rest of the payload brought to them. */
function sayStep(parsed: any, from: number, kcal: number, smaller: Smaller): AskWords {
  const nutrition = parsed.nutrition;
  const less = askedKcal(parsed) - kcal;
  const said = [proteinSaid(parsed), WHY_SMALLER[smaller]].filter(Boolean).join(" ");
  const carbs = Number(nutrition.carbs_g ?? Number.NaN);
  if (Number.isFinite(carbs)) nutrition.carbs_g = Math.max(0, Math.round(carbs - less / 4));
  Object.assign(nutrition, { target_kcal: kcal, prev_target_kcal: from, delta_kcal: kcal - from, reason: said });
  const verb = kcal > from ? "Raise" : "Lower";
  return {
    summary: `${verb} calories by ${Math.abs(kcal - from)} a day, from ${from} to ${kcal} kcal.`,
    rationale: said,
  };
}

function writeDraft(id: number, change: (parsed: any) => AskWords): AskWords | null {
  const row = db.prepare(`SELECT parsed_json FROM plan_proposals WHERE id = ? AND status = 'draft'`).get(id) as any;
  const parsed = row?.parsed_json ? JSON.parse(String(row.parsed_json)) : null;
  if (!parsed) return null;
  const words = rewrite(parsed, change);
  db.prepare(`UPDATE plan_proposals SET parsed_json = ? WHERE id = ?`).run(JSON.stringify(parsed), id);
  return words;
}

/** The same ask at the number it comes to today, said from that number. */
export function shrinkCalorieDraft(id: number, read: NutritionPremiseRead): AskWords | null {
  const { target_kcal, from_kcal, smaller = "in_force" } = read;
  if (target_kcal == null || from_kcal == null) return null;
  return writeDraft(id, (parsed) => {
    const premise = nutritionPremise(parsed)!;
    if (from_kcal !== premise.from.kcal) premise.from = { ...premise.from, kcal: from_kcal, stored: false };
    return sayStep(parsed, from_kcal, target_kcal, smaller);
  });
}

/** A newer draft's smaller number and words, on the ask they are already looking at. */
export function takeCalorieDraft(id: number, newer: any): AskWords | null {
  return writeDraft(id, (parsed) => {
    // A protein step already on this ask stays on it: the check-in takes one only once a week.
    const carried = newer.protein_step ? "" : proteinSaid(parsed);
    parsed.nutrition = { ...newer.nutrition, ...(carried ? { protein_g: parsed.protein_step.to_g } : {}) };
    if (newer.protein_step) parsed.protein_step = newer.protein_step;
    parsed.as_of_date = newer.as_of_date;
    Object.assign(parsed.proposal_truth, {
      premise: newer.proposal_truth.premise,
      evidence: newer.proposal_truth.evidence,
    });
    return {
      summary: String(newer.summary ?? ""),
      rationale: [carried, newer.rationale || newer.nutrition?.reason || newer.notes].filter(Boolean).join(" ") || null,
    };
  });
}

/**
 * The calorie half lost its reason and a protein step rode with it: the step stands alone while
 * it still starts from the protein in force. A weigh-in never ends that one.
 */
export function keepProteinHalf(id: number, parsed: any): AskWords | null {
  const step = parsed?.protein_step;
  const path = (computeGoalCheck() as any)?.protein;
  if (!step || !path || path.in_force_g !== Number(step.from_g)) return null;
  if ((path.heading_g - path.in_force_g) * (step.to_g - step.from_g) <= 0) return null;
  return writeDraft(id, (stored) => {
    const words = proteinSaid(stored);
    stored.nutrition = { target_kcal: null, protein_g: step.to_g, reason: words };
    delete stored.proposal_truth.premise;
    return { summary: `Protein goes from ${step.from_g} to ${step.to_g} g a day.`, rationale: words };
  });
}
