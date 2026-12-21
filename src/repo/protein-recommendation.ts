// THE PROTEIN NUMBER FOR ONE PERSON — a pure calculation: plain facts in, grams out, every
// step said in `reasons`. It reads no database and no clock; the caller gathers the facts.
//
// How it works, in order:
//   1. SIZE. Body weight, capped when much of it is fat to lose (protein-reference.ts). A
//      recent scan replaces it with measured fat-free mass, on the same scale, fading back to
//      body weight as the scan ages, so nothing jumps on the day it gets old.
//   2. RANGE. A low / usual / high rate for what they do: not lifting, lifting, endurance;
//      sliding towards the energy-deficit range as the deficit grows, higher when lean.
//   3. PLACE IN THE RANGE. It rests at the usual rate. A goal of more muscle, lean mass or
//      strength being lost in a cut, or a fast cut move it up, never past the top.
//   4. LIMITS, then rounding to 5 g with a dead band so a weigh-in never flips it.
//
// A signal that is absent is absent: it never counts as low, bad or good.
// UNITS. Rates are per kg of BODY WEIGHT or per kg of FAT-FREE MASS and never mixed: every
// name carries its unit, and PAIRED_RATE is the only bridge between the two.
// Informational, never medical advice.
import { finite, round1, round5 } from "../lib/numbers.js";
import { profileSex } from "./body-fat-estimate.js";
import { LB_PER_KG } from "./display-words.js";
import { LEAN_SAFE_LOSS_SHARE } from "./fuel-guide-why.js";
import { VALIDITY_HORIZONS } from "./marker-validity.js";
import type { ProteinOriginRead } from "./protein-origin.js";
import { proteinReferenceWeightLb } from "./protein-reference.js";

/** Stable ids for the evidence behind each figure; the evidence table joins on these. */
export const PROTEIN_EVIDENCE = {
  /** 1.62 g/kg body weight break point, 95% CI 1.03-2.20; ~2.2 "prudent" to maximise. No energy restriction. */
  lifting: "protein.lifting.morton-2018",
  /** Lean mass gains at >=1.6 under 65 and 1.2-1.59 at 65+, lifting; no 65+ study at >=1.6. */
  lifting_by_age: "protein.lifting-by-age.nunes-2022",
  /** 1.4-2.0 g/kg body weight for most exercising people. */
  exercising: "protein.exercising.issn-2017",
  /** 2.3-3.1 g/kg FAT-FREE mass, lean lifters in a deficit; six studies. */
  lean_deficit: "protein.lean-deficit.helms-2014",
  /** 1.9 g/kg body weight or 2.5 g/kg fat-free mass is where lean loss averages zero; exploratory. */
  lifting_deficit: "protein.lifting-deficit.refalo-2025",
  /** 1.8 g/kg body weight for endurance training, about 2.0 when energy or carbohydrate is short. */
  endurance: "protein.endurance.witard-2025",
  /** 1.2-1.6 g/kg proposed in weight loss; prolonged intake at or above 2 g/kg avoided. */
  glp1: "protein.glp1.joint-advisory-2025",
  /** At least 1.0-1.2 g/kg over 65; severe kidney disease is the exception. */
  older: "protein.older.prot-age-2013",
  /** Older adults keep more lean mass on more protein while losing; about 25% of loss is lean. */
  older_deficit: "protein.older-deficit.kim-2016",
  /** CKD: 0.8 g/kg suggested in G3-G5, above 1.3 avoided when at risk of progression. */
  kidney: "protein.kidney.kdigo-2024",
  /** Published least significant change for whole-body lean mass: 0.73-2.08 kg by protocol. */
  scan_error: "body.dexa-lean-precision.zemski-2019",
} as const;
export type ProteinEvidenceId = (typeof PROTEIN_EVIDENCE)[keyof typeof PROTEIN_EVIDENCE];

interface Range {
  low: number;
  rest: number;
  high: number;
}

/** The same intake written both ways (Refalo 2025), the one bridge between the two units. */
export const PAIRED_RATE = { g_per_kg_body_weight: 1.9, g_per_kg_fat_free_mass: 2.5 } as const;
/** Body-weight-equivalent kg in one kg of fat-free mass. */
const BODY_KG_PER_FAT_FREE_KG = PAIRED_RATE.g_per_kg_fat_free_mass / PAIRED_RATE.g_per_kg_body_weight;

/** Lean, trained and in a deficit: published per kg of fat-free mass. */
export const LEAN_DEFICIT_G_PER_KG_FAT_FREE_MASS: Range = { low: 2.3, rest: 2.7, high: 3.1 };

/** Every other range: g per kg of (reference) body weight. */
export const PROTEIN_G_PER_KG_BODY_WEIGHT = {
  no_lifting: { low: 1.0, rest: 1.2, high: 1.6 },
  no_lifting_older: { low: 1.2, rest: 1.4, high: 1.6 },
  no_lifting_deficit: { low: 1.2, rest: 1.4, high: 1.6 },
  lifting: { low: 1.4, rest: 1.6, high: 2.2 },
  lifting_older: { low: 1.4, rest: 1.6, high: 2.0 },
  lifting_deficit: { low: 1.4, rest: 1.6, high: 2.2 },
  endurance: { low: 1.6, rest: 1.8, high: 2.0 },
} as const satisfies Record<string, Range>;
/** The advisory's range, and the intake it says to stay under for long stretches. */
const GLP1_G_PER_KG_BODY_WEIGHT = { low: 1.2, rest: 1.6, limit: 2.0 } as const;
const KIDNEY_G_PER_KG_BODY_WEIGHT = { low: 0.8, limit: 1.3 } as const;
const BALANCE_CEILING_G_PER_KG_BODY_WEIGHT = 2.2;

/** The 65+ evidence phases in across these ages, so a birthday changes nothing. */
const OLDER_AGE = { from: 60, full: 70 } as const;
/** A daily deficit this large counts in full; past it, up to `large`, is pressure on lean mass. */
const DEFICIT_KCAL = { full: 500, large: 1000 } as const;
/** Leaner end of measured body fat: fully lean, and past the studies of lean people. */
const LEAN_PCT = { male: [15, 30], female: [23, 38], unset: [19, 34] } as const;
/** Half-width of the body-fat range, in points: trusted in full, and no better than a formula. */
const BODY_FAT_ERROR_PTS = { trusted: 3, none: 6 } as const;
/** Lean mass a repeat scan has to move by before it means anything (the wider published figure). */
export const SCAN_LEAN_ERROR_KG = 2;
/** The share of weight lost that is ordinarily lean when dieting. */
const USUAL_LEAN_SHARE_OF_LOSS = 0.25;
const MIN_DAYS_BETWEEN_SCANS = 56;

/** How far each reason moves the number from the usual rate (0) towards the top (1). */
const MOVE = { muscle_goal: 1 / 3, strength: 0.5, lean_mass: 0.5, fast_loss: 0.25 } as const;

export const PROTEIN_ROUND_G = 5;
/** The exact figure has to leave the last recommendation by this much before it changes. */
export const PROTEIN_CHANGE_G = 5;
/** The most a target moves in one check-in. */
export const PROTEIN_MAX_STEP_G = 10;
/** Complete days needed before "what they usually eat" is a starting point. */
export const PROTEIN_USUAL_MIN_COMPLETE_DAYS = 7;

export type ProteinGoal = "build" | "keep" | "recomposition" | "lose" | "health";

/** One scan, all masses in kg. `lean_soft_tissue_kg` is what a DEXA prints as "lean": it leaves out bone. */
export interface ProteinScan {
  age_days: number;
  fat_free_mass_kg?: number | null;
  lean_soft_tissue_kg?: number | null;
  bone_mineral_kg?: number | null;
  total_mass_kg?: number | null;
  fat_mass_kg?: number | null;
  body_fat_pct?: number | null;
}

export interface ProteinRecommendationInput {
  weight_kg: number;
  height_cm?: number | null;
  goal_weight_kg?: number | null;
  age?: number | null;
  sex?: string | null;
  goal: ProteinGoal;
  /** They said, in any goal, that they want more muscle. */
  muscle_goal?: boolean;
  /** False only when they said they do not lift and nothing logged says otherwise (doesNotLift). */
  lifts: boolean;
  /** Has lifted for more than about six months; null when unknown. */
  trained?: boolean | null;
  /** Endurance is a main part of their training. */
  endurance?: boolean;
  /** Energy below maintenance, kcal a day; null when unknown (a losing goal then counts as moderate). */
  deficit_kcal?: number | null;
  /** The one body-fat estimate (bodyFatEstimate). Unmeasured says nothing about leanness. */
  body_fat?: { measured: boolean; low: number; value: number; high: number } | null;
  /** The scan the estimate is anchored to. Never a bioimpedance reading. */
  scan?: ProteinScan | null;
  glp1?: boolean;
  /** A KNOWN kidney condition, never inferred from one lab value. */
  kidney_disease?: boolean;
  signals?: {
    /** Movement units with enough sessions to judge (capabilityRead), and how many are slipping. */
    strength?: { units_judged: number; units_slipping: number } | null;
    /** Lean soft tissue between two comparable scans, signed kg. */
    lean_change?: {
      change_kg: number;
      days_between: number;
      age_days: number;
      weight_change_kg?: number | null;
    } | null;
    /** Measured weekly loss as a share of body weight (0.01 = 1%), over at least two weeks. */
    loss?: { share_per_week: number; weeks: number } | null;
    /** Recovery has been poor for a while, not for one night; null when unknown. */
    recovery_strained?: boolean | null;
  } | null;
  /** This function's last recommendation, for the dead band. */
  previous_g?: number | null;
  /** Average protein over COMPLETE logged days only. */
  usual?: { protein_g: number; complete_days: number } | null;
  /** The number in force today (accepted or formula). */
  in_force_g?: number | null;
  /** Who the number in force belongs to (proteinOrigin). */
  protein_origin?: ProteinOriginRead | null;
  /** Explicit numbers whose out-of-range note they have already had. */
  noted_g?: readonly number[];
}

export interface ProteinReason {
  key: string;
  text: string;
  evidence: ProteinEvidenceId[];
}

export interface ProteinRecommendation {
  /** Null when there is nothing sound to count from: no usable weight, or under 18. */
  grams: number | null;
  low: number | null;
  high: number | null;
  basis: {
    size: "body_weight" | "capped_body_weight" | "fat_free_mass" | "none";
    reference_body_weight_kg: number | null;
    fat_free_mass_kg: number | null;
    /** How the scan became fat-free mass. */
    fat_free_mass_from: FatFreeMassSource | null;
    /** 1 = counted wholly on the scan, 0 = wholly on body weight. */
    scan_share: number;
    /** The figure before rounding and the dead band. */
    exact_g: number | null;
    limit_g: number | null;
  };
  reasons: ProteinReason[];
  confidence: "low" | "moderate" | "high";
  /** Whose number stands: clinician, then limits, then the person's own, then the recommendation. */
  decision: {
    grams: number | null;
    source: "clinician" | "safety_limit" | "person" | "recommendation" | "none";
    /** Said once, when their own number sits outside the range or over a limit. */
    note: { key: string; text: string } | null;
  };
  /** The next target on the way to the recommendation; null when the number is not Cairn's to move. */
  next_step: { from_g: number | null; grams: number; reached: boolean; start: "usual" | "in_force" | "none" } | null;
}

export type FatFreeMassSource =
  | "reported"
  | "lean_plus_bone"
  | "total_minus_fat"
  | "body_fat_pct"
  | "lean_without_bone";

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
/** 0 at `from`, 1 at `to`, straight between (either direction). */
const ramp = (n: number, from: number, to: number) => clamp01((n - from) / (to - from));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Range, b: Range, t: number): Range => ({
  low: lerp(a.low, b.low, t),
  rest: lerp(a.rest, b.rest, t),
  high: lerp(a.high, b.high, t),
});
const higher = (a: Range, b: Range): Range => ({
  low: Math.max(a.low, b.low),
  rest: Math.max(a.rest, b.rest),
  high: Math.max(a.high, b.high),
});
const positive = (v: unknown): number | null => {
  const n = finite(v);
  return n != null && n > 0 ? n : null;
};
const floor5 = (n: number) => Math.floor(n / PROTEIN_ROUND_G + 1e-9) * PROTEIN_ROUND_G;

/**
 * Fat-free mass from a scan, in kg. A DEXA's "lean" is soft tissue without bone, so
 * fat-free mass = lean + bone mineral. With no bone figure it is total minus fat; with
 * neither, lean alone, which reads a little low and is said so.
 */
export function fatFreeMassKg(scan: ProteinScan | null | undefined): { kg: number; from: FatFreeMassSource } | null {
  if (!scan) return null;
  const lean = positive(scan.lean_soft_tissue_kg);
  const bone = positive(scan.bone_mineral_kg);
  const total = positive(scan.total_mass_kg);
  const fat = positive(scan.fat_mass_kg);
  const pct = positive(scan.body_fat_pct);
  const reported = positive(scan.fat_free_mass_kg);
  if (reported) return { kg: reported, from: "reported" };
  if (lean && bone) return { kg: lean + bone, from: "lean_plus_bone" };
  if (total && fat && fat < total) return { kg: total - fat, from: "total_minus_fat" };
  if (total && pct && pct < 100) return { kg: total * (1 - pct / 100), from: "body_fat_pct" };
  return lean ? { kg: lean, from: "lean_without_bone" } : null;
}

const NO_RECOMMENDATION = {
  size: "none",
  reference_body_weight_kg: null,
  fat_free_mass_kg: null,
  fat_free_mass_from: null,
  scan_share: 0,
  exact_g: null,
  limit_g: null,
} as const;

/** The best-supported daily protein for this person. */
export function recommendProtein(p: ProteinRecommendationInput): ProteinRecommendation {
  const reasons: ProteinReason[] = [];
  const say = (key: string, text: string, ...evidence: ProteinEvidenceId[]) => reasons.push({ key, text, evidence });
  const E = PROTEIN_EVIDENCE;
  const weight = positive(p.weight_kg);
  const age = positive(p.age);
  if (weight == null || weight < 30 || weight > 350 || (age != null && age < 18)) {
    if (age != null && age < 18)
      say("under_18", "These figures come from studies of adults, so there is no number here.");
    else say("no_weight", "A body weight on file is needed before a number means anything.");
    return finish(p, { grams: null, low: null, high: null, basis: NO_RECOMMENDATION, reasons, confidence: "low" });
  }

  // 1. Size.
  const losing = p.goal === "lose";
  const bf = p.body_fat?.measured ? p.body_fat : null;
  const bodyFatTrust = bf ? 1 - ramp((bf.high - bf.low) / 2, BODY_FAT_ERROR_PTS.trusted, BODY_FAT_ERROR_PTS.none) : 0;
  const referenceAt = (leanEnd: number | null) =>
    proteinReferenceWeightLb({
      weight_lb: weight * LB_PER_KG,
      height_cm: p.height_cm,
      goal_weight_lb: positive(p.goal_weight_kg) ? Number(p.goal_weight_kg) * LB_PER_KG : null,
      sex: p.sex,
      losing,
      lean_end_body_fat_pct: leanEnd,
    }) / LB_PER_KG;
  const referenceKg = lerp(referenceAt(null), bf ? referenceAt(bf.low) : 0, bodyFatTrust);
  const scanFfm = fatFreeMassKg(p.scan);
  const ffmShareOfWeight = scanFfm ? scanFfm.kg / weight : 0;
  // Pounds read as kilograms, or another person's scan, land outside any body.
  const ffm = scanFfm && ffmShareOfWeight >= 0.35 && ffmShareOfWeight <= 1 ? scanFfm : null;
  if (scanFfm && !ffm)
    say("scan_unusable", "The scan's lean mass does not fit the current weight, so body weight is used.");
  const scanAge = p.scan ? Math.max(0, finite(p.scan.age_days) ?? Number.POSITIVE_INFINITY) : Number.POSITIVE_INFINITY;
  const scanFresh = (days: number) =>
    1 - ramp(days, VALIDITY_HORIZONS.standard.note_days, VALIDITY_HORIZONS.standard.uncertain_days ?? 365);
  const scanShare = ffm && bf ? Math.min(bodyFatTrust, scanFresh(scanAge)) : 0;
  const sizeKg = lerp(referenceKg, (ffm?.kg ?? 0) * BODY_KG_PER_FAT_FREE_KG, scanShare);
  if (scanShare > 0) {
    say(
      "size_scan",
      ffm!.from === "lean_without_bone"
        ? "Counted on the lean mass your scan measured. The scan gave no bone figure, so this reads slightly low."
        : "Counted on the lean mass your scan measured, bone included, rather than on total weight.",
      E.lifting_deficit
    );
  } else if (referenceKg < weight - 0.5) {
    say("size_capped", "Counted on a weight nearer your build, because body fat does not raise the need for protein.");
  } else say("size_weight", "Counted on your body weight.");

  // 2. Range.
  const older = age == null ? 0 : ramp(age, OLDER_AGE.from, OLDER_AGE.full);
  const deficitKcal = finite(p.deficit_kcal);
  const deficit = deficitKcal != null ? ramp(deficitKcal, 0, DEFICIT_KCAL.full) : losing || p.glp1 ? 1 : 0;
  const [leanAt, notLeanAt] = LEAN_PCT[profileSex(p) ?? "unset"];
  const leanness =
    lerp(0.5, bf ? 1 - ramp(bf.low, leanAt, notLeanAt) : 0.5, bodyFatTrust) * (p.trained === false ? 0.5 : 1);
  const R = PROTEIN_G_PER_KG_BODY_WEIGHT;
  const leanDeficit: Range = {
    low: LEAN_DEFICIT_G_PER_KG_FAT_FREE_MASS.low / BODY_KG_PER_FAT_FREE_KG,
    rest: LEAN_DEFICIT_G_PER_KG_FAT_FREE_MASS.rest / BODY_KG_PER_FAT_FREE_KG,
    high: LEAN_DEFICIT_G_PER_KG_FAT_FREE_MASS.high / BODY_KG_PER_FAT_FREE_KG,
  };
  const settled = p.lifts
    ? between(R.lifting, R.lifting_older, older)
    : between(R.no_lifting, R.no_lifting_older, older);
  const cutting = p.lifts ? between(R.lifting_deficit, leanDeficit, leanness) : R.no_lifting_deficit;
  let range = between(settled, higher(settled, cutting), deficit);
  if (p.endurance) range = higher(range, R.endurance);
  if (p.glp1) {
    const { low, rest } = GLP1_G_PER_KG_BODY_WEIGHT;
    range = { ...range, low: Math.min(range.low, low), rest: Math.min(range.rest, rest) };
  }

  if (p.lifts)
    say(
      "lifting",
      "You lift, and the gain from eating more protein levels off near this point.",
      E.lifting,
      E.lifting_by_age
    );
  else say("no_lifting", "Without lifting, the need is lower.", E.older, E.glp1);
  if (p.endurance) say("endurance", "Endurance training adds to the need.", E.endurance);
  if (deficit > 0) {
    if (p.lifts)
      say(
        "deficit",
        "You are eating below what you burn, and more protein helps hold on to muscle.",
        E.lifting_deficit,
        E.lean_deficit
      );
    else
      say("deficit", "You are eating below what you burn, and more protein helps hold on to muscle.", E.older_deficit);
  }
  if (older > 0)
    say("older", "From about 60 on, the body needs a little more to keep muscle.", E.older, E.lifting_by_age);

  // 3. Place in the range.
  let move = 0;
  if (p.muscle_goal || p.goal === "build" || p.goal === "recomposition") {
    // With energy not short, no trial at 65+ has tested more than the usual lifting rate.
    const share = 1 - older * (1 - deficit);
    move += MOVE.muscle_goal * share;
    if (share > 0) say("muscle_goal", "You want more muscle, so it sits higher in the range.", E.lifting);
  }
  move += cutSignals(p, deficit, deficitKcal, scanFresh, say);
  const rate_g_per_kg_body_weight = lerp(range.rest, range.high, clamp01(move));

  // 4. Limits. With energy in balance nothing supports more than 2.2 g per kg of actual weight.
  const top = lerp(
    Math.min(range.high * sizeKg, BALANCE_CEILING_G_PER_KG_BODY_WEIGHT * weight),
    range.high * sizeKg,
    deficit
  );
  const limits: number[] = [];
  if (p.glp1) {
    // "At or above 2" is what the advisory avoids, so the limit sits just under it.
    limits.push(GLP1_G_PER_KG_BODY_WEIGHT.limit * referenceKg - 0.5);
    say("glp1", "On this medicine, very high protein for long stretches is advised against.", E.glp1);
  }
  if (p.kidney_disease) {
    limits.push(KIDNEY_G_PER_KG_BODY_WEIGHT.limit * referenceKg);
    say("kidney", "With a kidney condition this is held down. The right number is one for your clinician.", E.kidney);
  }
  const limit = limits.length ? floor5(Math.min(...limits)) : null;
  const held = (g: number) => (limit == null ? g : Math.min(g, limit));
  const exact = held(Math.min(rate_g_per_kg_body_weight * sizeKg, top));
  const lowRate = p.kidney_disease ? Math.min(range.low, KIDNEY_G_PER_KG_BODY_WEIGHT.low) : range.low;
  const low = held(floor5(Math.min(lowRate * sizeKg, top)));
  const high = held(Math.ceil(top / PROTEIN_ROUND_G - 1e-9) * PROTEIN_ROUND_G);
  const previous = positive(p.previous_g);
  const keepPrevious =
    previous != null && Math.abs(exact - previous) < PROTEIN_CHANGE_G && previous >= low && previous <= high;
  const grams = keepPrevious ? previous : held(round5(exact));

  return finish(p, {
    grams,
    low,
    high,
    basis: {
      size: scanShare > 0 ? "fat_free_mass" : referenceKg < weight - 0.5 ? "capped_body_weight" : "body_weight",
      reference_body_weight_kg: round1(referenceKg),
      fat_free_mass_kg: ffm ? round1(ffm.kg) : null,
      fat_free_mass_from: ffm?.from ?? null,
      scan_share: Math.round(scanShare * 100) / 100,
      exact_g: round1(exact),
      limit_g: limit,
    },
    reasons,
    confidence: confidenceOf(p, age, scanShare, deficitKcal, losing),
  });
}

/** How far the signals of a cut move the number up. Zero with no deficit, and zero when all is absent. */
function cutSignals(
  p: ProteinRecommendationInput,
  deficit: number,
  deficitKcal: number | null,
  scanFresh: (days: number) => number,
  say: (key: string, text: string, ...evidence: ProteinEvidenceId[]) => void
): number {
  const s = p.signals;
  const E = PROTEIN_EVIDENCE;
  if (deficit <= 0) return 0;

  const judged = finite(s?.strength?.units_judged) ?? 0;
  const slipping = finite(s?.strength?.units_slipping) ?? 0;
  // One lift down is a lift; several movements down together is the cut.
  let strength = p.lifts && judged >= 2 && slipping >= 2 ? ramp(slipping / judged, 0.25, 0.5) : 0;
  if (strength > 0 && s?.recovery_strained) {
    strength /= 2;
    say(
      "strength_recovery",
      "Strength has slipped, though poor recovery may explain part of it, so it counts for less."
    );
  } else if (strength > 0)
    say("strength", "Strength is slipping across several movements while you lose weight.", E.lifting_deficit);

  let lean = 0;
  const scans = s?.lean_change;
  const lostKg = -(finite(scans?.change_kg) ?? 0);
  if (scans && scans.days_between >= MIN_DAYS_BETWEEN_SCANS && lostKg > 0) {
    const weightLostKg = Math.max(0, -(finite(scans.weight_change_kg) ?? 0));
    const expected = Math.max(SCAN_LEAN_ERROR_KG, USUAL_LEAN_SHARE_OF_LOSS * weightLostKg);
    lean = ramp(lostKg - expected, 0, 1) * scanFresh(Math.max(0, scans.age_days));
    if (lean > 0)
      say(
        "lean_mass",
        "Your last two scans show more lean mass lost than scan error or an ordinary cut explains.",
        E.scan_error,
        E.older_deficit
      );
  }

  const measuredLoss = s?.loss && s.loss.weeks >= 2 ? finite(s.loss.share_per_week) : null;
  const pace =
    measuredLoss == null ? 0 : ramp(measuredLoss, LEAN_SAFE_LOSS_SHARE.high, LEAN_SAFE_LOSS_SHARE.high * 1.5);
  const size = deficitKcal == null ? 0 : ramp(deficitKcal, DEFICIT_KCAL.full, DEFICIT_KCAL.large);
  let fast = Math.max(pace, size);
  const holdingWell = judged >= 2 && slipping / judged <= 0.25 && lean === 0;
  if (holdingWell) {
    fast = 0;
    say("holding", "Strength is holding while you lose weight, so there is no need to go higher.");
  } else if (fast > 0) say("fast_loss", "The cut is a fast one, which is harder on muscle.", E.lean_deficit);

  return deficit * (MOVE.strength * strength + MOVE.lean_mass * lean + MOVE.fast_loss * fast);
}

function confidenceOf(
  p: ProteinRecommendationInput,
  age: number | null,
  scanShare: number,
  deficitKcal: number | null,
  losing: boolean
): ProteinRecommendation["confidence"] {
  if (p.kidney_disease || age == null || positive(p.height_cm) == null) return "low";
  // The trials left out people of 65+ above 1.6 g/kg, and GLP-1 users who lift are barely studied.
  const thinEvidence = p.glp1 || age >= 65;
  const deficitKnown = deficitKcal != null || !losing;
  return scanShare >= 0.5 && deficitKnown && !thinEvidence ? "high" : "moderate";
}

/** Precedence, the one-time note and the next step. */
function finish(
  p: ProteinRecommendationInput,
  rec: Omit<ProteinRecommendation, "decision" | "next_step">
): ProteinRecommendation {
  const origin = p.protein_origin;
  const own = positive(origin?.protein_g);
  const limit = rec.basis.limit_g;
  if (own != null && origin?.origin === "clinician")
    return { ...rec, decision: { grams: own, source: "clinician", note: null }, next_step: null };
  if (own != null && origin?.origin === "stated") {
    const over = limit != null && own > limit;
    const outside = rec.low != null && rec.high != null && (own < rec.low || own > rec.high);
    const alreadySaid = (p.noted_g ?? []).some((g) => g === own);
    let note: ProteinRecommendation["decision"]["note"] = null;
    if (over && !alreadySaid) {
      const why = p.kidney_disease ? "with a kidney condition" : "on this medicine";
      note = {
        key: `protein-own:${own}`,
        text: `You chose ${own} g. More than about ${limit} g a day is advised against ${why}, so Cairn works to ${limit} g. If your clinician gave you ${own} g, say so and it stands.`,
      };
    } else if (outside && !alreadySaid) {
      const why =
        own > rec.high! ? "the case for going above that is thin" : "less than that makes muscle harder to keep";
      note = {
        key: `protein-own:${own}`,
        text: `Your ${own} g stays. For you Cairn would suggest about ${rec.grams} g, because ${why}.`,
      };
    }
    return {
      ...rec,
      decision: { grams: over ? limit : own, source: over ? "safety_limit" : "person", note },
      next_step: null,
    };
  }
  if (rec.grams == null) return { ...rec, decision: { grams: null, source: "none", note: null }, next_step: null };
  return {
    ...rec,
    decision: { grams: rec.grams, source: "recommendation", note: null },
    next_step: nextProteinStep({ recommended_g: rec.grams, limit_g: limit, usual: p.usual, in_force_g: p.in_force_g }),
  };
}

/**
 * The next target on the way to the recommendation: at most PROTEIN_MAX_STEP_G from where they
 * are. Where they are is what they usually eat (complete days only) or the number in force,
 * whichever is nearer the recommendation, so a step never undoes the last one.
 * A limit is not approached in steps: the target never sits above it.
 */
export function nextProteinStep(args: {
  recommended_g: number;
  limit_g?: number | null;
  usual?: { protein_g: number; complete_days: number } | null;
  in_force_g?: number | null;
}): NonNullable<ProteinRecommendation["next_step"]> {
  const goal = args.recommended_g;
  const usual =
    args.usual && args.usual.complete_days >= PROTEIN_USUAL_MIN_COMPLETE_DAYS ? positive(args.usual.protein_g) : null;
  const inForce = positive(args.in_force_g);
  const useUsual = usual != null && (inForce == null || Math.abs(usual - goal) <= Math.abs(inForce - goal));
  const from = useUsual ? usual : inForce;
  if (from == null) return { from_g: null, grams: goal, reached: true, start: "none" };
  let grams = goal;
  if (Math.abs(goal - from) > PROTEIN_MAX_STEP_G) {
    // Rounded towards where they are, so a step is never more than the maximum.
    grams = goal > from ? floor5(from + PROTEIN_MAX_STEP_G) : -floor5(-(from - PROTEIN_MAX_STEP_G));
  }
  if (args.limit_g != null) grams = Math.min(grams, args.limit_g);
  return { from_g: Math.round(from), grams, reached: grams === goal, start: useUsual ? "usual" : "in_force" };
}
