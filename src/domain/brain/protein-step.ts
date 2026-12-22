// CAIRN'S PROTEIN NUMBER, ONE STEP AT A TIME. At a nutrition check-in the recommendation is
// worked out with the signals a read never pays for (strength by movement, two scans, the pace of
// the loss), kept, and the number in force moves towards it by at most 10 g: through the
// ordinary autonomy path, with its reason and an Undo.
//
//   - A clinician's number, one they stated, kidneys, or a deficit that is off: nothing here
//     acts (food-care.ts leaves it no path).
//   - An Undo, or a held step, stops the steps for PROTEIN_UNDO_PAUSE_DAYS.
//   - Calories never move with it: the room goes to carbs where the target names them.
import { db } from "../../db.js";
import { log } from "../../log.js";
import { USER_VETO_SQL } from "../../repo/brain-decisions.js";
import { canonicalBodyweightSeries, resolvedCurrentBodyweight } from "../../repo/bodyweight.js";
import { recentWeighIns, weightTrend } from "../../repo/cut-deficit.js";
import { foodCareFacts } from "../../repo/food-care.js";
import { computeGoalCheck, currentBodyFatEstimate, getProfile } from "../../repo/profile.js";
import { createProposal, getProposal, setProposalStatus } from "../../repo/proposals.js";
import {
  PROTEIN_CHANGE_G,
  type ProteinRecommendationInput,
  recommendProtein,
} from "../../repo/protein-recommendation.js";
import {
  keepProteinState,
  nextProtein,
  proteinInput,
  proteinState,
  proteinStepWords,
  proteinWhy,
} from "../../repo/protein-target.js";
import { addDaysISO, daysBetweenISO, LB_PER_KG, localDateISO } from "../../repo/shared.js";
import { capabilityRead } from "../../repo/strength-capability.js";
import { compareDexaScans } from "../health/dexa-compare.js";
import { applyProposalWithAutonomy, registerServerPremise } from "./autonomy-service.js";

export const PROTEIN_STEP_AGENT = "protein-step";
/** Check-ins can come early (a weigh-in, a lab); steps still keep a week apart. */
const MIN_DAYS_BETWEEN_STEPS = 6;
/** After a no, the number they went back to stays about as long as a calorie target does before review. */
export const PROTEIN_UNDO_PAUSE_DAYS = 42;

export interface ProteinStep {
  from_g: number;
  to_g: number;
  heading_g: number;
  why: string | null;
}

const soft = <T>(read: () => T): T | null => {
  try {
    return read();
  } catch {
    return null;
  }
};

function cutSignals(profile: any, date: string): ProteinRecommendationInput["signals"] {
  const units = soft(() => capabilityRead(date).units.filter((u) => u.verdict !== "not_enough")) ?? [];
  const trend = soft(() => weightTrend(recentWeighIns(date)));
  const weight = Number(profile.weight_lb);
  const scans = soft(() => compareDexaScans(null));
  const lean = scans?.available ? scans.deltas.find((m) => m.key === "lean_mass") : null;
  const scanDate = scans?.latest?.date ?? null;
  return {
    strength: { units_judged: units.length, units_slipping: units.filter((u) => u.verdict === "slipping").length },
    // A handful of weigh-ins is no pace.
    loss:
      trend && trend.trust >= 0.5 && trend.lb_week < 0 && weight > 0
        ? { share_per_week: -trend.lb_week / weight, weeks: trend.days / 7 }
        : null,
    lean_change:
      lean?.delta != null && scans?.days_between != null && scanDate
        ? {
            change_kg: /^kg/i.test(String(lean.unit)) ? lean.delta : lean.delta / LB_PER_KG,
            days_between: scans.days_between,
            age_days: daysBetweenISO(date, scanDate) ?? Number.POSITIVE_INFINITY,
          }
        : null,
  };
}

function pausedByThem(): boolean {
  const since = `-${PROTEIN_UNDO_PAUSE_DAYS} days`;
  // An Undo after it landed; a draft carrying a step that they turned down or held.
  return !!db
    .prepare(
      `SELECT 1 FROM brain_decisions
        WHERE kind = 'nutrition_target' AND ${USER_VETO_SQL}
          AND json_extract(action_json, '$.protein_step') IS NOT NULL
          AND COALESCE(reverted_at, created_at) >= datetime('now', ?)
       UNION ALL
       SELECT 1 FROM plan_proposals p
        WHERE json_extract(p.parsed_json, '$.protein_step') IS NOT NULL AND p.created_at >= datetime('now', ?)
          AND (p.status = 'discarded' OR EXISTS (
            SELECT 1 FROM brain_decisions
             WHERE source_ref_type = 'plan_proposal' AND source_ref_key = CAST(p.id AS TEXT) AND ${USER_VETO_SQL}))
        LIMIT 1`
    )
    .get(since, since);
}

/**
 * Work the recommendation out with everything known and keep it. Returns the step this check-in
 * may take, or null: already there, paused, taken this week, or not Cairn's number to move.
 */
export function readProteinStep(date: string = localDateISO()): ProteinStep | null {
  const goal = computeGoalCheck() as any;
  const path = goal?.ok ? goal.protein : null;
  if (!path) return null;
  const stored = getProfile() as any;
  const profile = { ...stored, weight_lb: resolvedCurrentBodyweight(stored, date)?.weight_lb ?? stored.weight_lb };
  const rec = recommendProtein({
    ...proteinInput({
      person: profile,
      mode: goal.goal_mode,
      facts: foodCareFacts(date),
      body_fat: currentBodyFatEstimate(profile),
      date,
    }),
    signals: cutSignals(profile, date),
  });
  if (rec.grams == null) return null;
  const why = proteinWhy(rec, path.in_force_g, goal.goal_mode);
  const before = proteinState();
  // The number they are eating to stays what it was until a step lands, target on file or not.
  keepProteinState({ in_force_g: path.in_force_g, recommended_g: rec.grams, recommended_on: date, why });

  const to = nextProtein(path, rec.grams);
  if (to == null) return null;
  // A urine albumin reading waits to be repeated: nothing goes up until it is.
  if (to > path.in_force_g && goal.care?.protein?.hold_increases) return null;
  const since = before.stepped_on ? daysBetweenISO(date, before.stepped_on) : null;
  if ((since != null && since >= 0 && since < MIN_DAYS_BETWEEN_STEPS) || pausedByThem()) return null;
  return { from_g: path.in_force_g, to_g: to, heading_g: rec.grams, why };
}

/**
 * Before the first check-in, keep the destination a person on their way has been shown, so it does
 * not follow a day's rounding. From then on each check-in keeps its own.
 */
export function holdProteinHeading(date: string = localDateISO()): void {
  if (proteinState().recommended_g != null) return;
  // Until a day has opened with a weigh-in there is no daily rounding to hold it against, and
  // today's first one would decide it by the minute it landed.
  const opened = addDaysISO(date, -1);
  if (!opened || !canonicalBodyweightSeries({ through: opened }).length) return;
  const path = soft(() => (computeGoalCheck() as any)?.protein);
  if (!path || Math.abs(path.heading_g - path.in_force_g) < PROTEIN_CHANGE_G) return;
  keepProteinState({ recommended_g: path.heading_g, recommended_on: date, why: path.why });
}

export const markProteinStep = (date: string = localDateISO()): void => keepProteinState({ stepped_on: date });

export const proteinStepSentence = (s: ProteinStep): string => proteinStepWords(s.from_g, s.to_g, s.heading_g, s.why);

/** Put this check-in's step on its own card. Never throws: a check-in is not lost over it. */
export function routeProteinStep(step: ProteinStep, date: string = localDateISO()): any {
  try {
    const words = proteinStepSentence(step);
    const proposal = createProposal(PROTEIN_STEP_AGENT, "nutrition: protein step", "", {
      kind: "nutrition_target",
      summary: `Protein goes from ${step.from_g} to ${step.to_g} g a day.`,
      rationale: words.replace(/^.*? g a day\. ?/, "") || words,
      // No calorie number: the one in force when this lands is kept.
      nutrition: { target_kcal: null, protein_g: step.to_g, reason: words },
      protein_step: step,
    }) as any;
    const id = Number(proposal?.id);
    const routed = applyProposalWithAutonomy(id, { requested_tier: "quiet_apply" }) as any;
    if (routed?.ok === true && routed.superseded !== true) markProteinStep(date);
    else if ((getProposal(id) as any)?.status === "draft" && routed?.review_required !== true)
      setProposalStatus(id, "superseded", { recordDecision: false });
    else markProteinStep(date);
    return routed;
  } catch (error) {
    log.warn("[protein] a step could not be routed", { error });
    return null;
  }
}

// A step stands while it still starts from the number in force and still goes towards where
// that number is heading; anything else withdraws it without a question.
registerServerPremise({
  // Its own card, or the half of a check-in that outlived its calorie change (keepProteinHalf).
  owns: (proposal) => !!proposal?.parsed?.protein_step && proposal.parsed.nutrition?.target_kcal == null,
  premise: (proposal) => {
    const step = proposal.parsed.protein_step as ProteinStep;
    const path = (computeGoalCheck() as any)?.protein;
    if (!path || path.in_force_g !== step.from_g) return "gone";
    return (path.heading_g - path.in_force_g) * (step.to_g - step.from_g) > 0 ? "fits" : "gone";
  },
  explanation: (proposal) => proposal?.parsed?.rationale,
});
