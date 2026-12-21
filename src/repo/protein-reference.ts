// WHAT PROTEIN IS COUNTED AGAINST — the one rule behind every protein number Cairn sets.
//
// The rule stays grams per pound of body weight (0.9 holding steady, 1.0 in a cut or a lean
// gain). Body weight is the right yardstick only while most of it is not fat to lose: 1 g
// per lb at 210 lb and 5'10 is 210 g a day, far past where protein helps and 40% of a
// 2,100 kcal day. So the weight is capped, never raised:
//   - losing, with a goal weight: at 10% over it. A cut within 10% of its goal keeps the weight it
//     always used, so an ordinary cut is untouched and the number never jumps at a line;
//   - losing, with none: at a BMI of 27.5 for their height;
//   - not losing: only at a BMI of 30, so holding steady or building keeps the weight they are;
//   - never below a BMI of 25, so nobody lean is lowered, whatever goal they set;
//   - less and less as a real measurement reads leaner, and not at all once it reads lean at
//     that weight (muscle, not fat). A formula estimate is made from the same height and
//     weight, so it is no witness here. Nothing jumps at a line.
// A height outside 120-230 cm is a typo or another unit, so it counts as unknown.
// Someone who said they do not lift gets at most 1.6 g per kg, where gains level off even
// with lifting (fuel-guide-why.ts cites it).
import { profileSex } from "./body-fat-estimate.js";
import { LB_PER_KG } from "./display-words.js";
import { PROTEIN_PLATEAU_G_PER_KG } from "./fuel-guide-why.js";

const GOAL_ALLOWANCE = 1.1;
const LOSING_BMI = 27.5;
const NOT_LOSING_BMI = 30;
const LEAN_BMI = 25;
const HEIGHT_CM = { min: 120, max: 230 } as const;
/** Measured body fat at or under this is lean at any BMI; the cap is whole TAPER points above it. */
const LEAN_BODY_FAT_PCT = { male: 20, female: 28 } as const;
const LEAN_TAPER_PCT = 8;

export interface ProteinReferenceInput {
  weight_lb: number;
  height_cm?: number | null;
  goal_weight_lb?: number | null;
  sex?: string | null;
  /** Their goal is to lose weight (effectiveGoalMode "lose"). */
  losing: boolean;
  /** The leaner end of a MEASURED body-fat estimate (measuredLeanEnd), else null. */
  lean_end_body_fat_pct?: number | null;
}

/** The leaner end of the one body-fat estimate, only when it rests on a real measurement. */
export function measuredLeanEnd(estimate: { measured: boolean; low: number } | null | undefined): number | null {
  return estimate?.measured ? estimate.low : null;
}

const positive = (value: unknown): number | null => {
  const n = Number(value);
  return value != null && value !== "" && Number.isFinite(n) && n > 0 ? n : null;
};

/** The body weight protein is counted against: their own, capped when much of it is to lose. */
export function proteinReferenceWeightLb(p: ProteinReferenceInput): number {
  const weight = positive(p.weight_lb) ?? 0;
  const height = positive(p.height_cm);
  if (!height || height < HEIGHT_CM.min || height > HEIGHT_CM.max) return weight;
  const atBmi = (bmi: number) => bmi * (height / 100) ** 2 * LB_PER_KG;
  const goal = positive(p.goal_weight_lb);
  const cap = !p.losing
    ? atBmi(NOT_LOSING_BMI)
    : goal
      ? Math.max(goal * GOAL_ALLOWANCE, atBmi(LEAN_BMI))
      : atBmi(LOSING_BMI);
  const over = weight - cap;
  if (over <= 0) return weight;
  const fat = positive(p.lean_end_body_fat_pct);
  if (fat == null) return cap;
  const pastLean = (fat - LEAN_BODY_FAT_PCT[profileSex(p) ?? "male"]) / LEAN_TAPER_PCT;
  return weight - over * Math.min(1, Math.max(0, pastLean));
}

/** Daily protein at a rate per lb, against the reference weight; lower for someone who does not lift. */
export function proteinForDay(gPerLb: number, p: ProteinReferenceInput, noLifting: boolean): number {
  const rate = noLifting ? Math.min(gPerLb, PROTEIN_PLATEAU_G_PER_KG / LB_PER_KG) : gPerLb;
  return Math.round(proteinReferenceWeightLb(p) * rate);
}
