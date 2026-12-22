// ============================================================================
// equipment-fit.ts — "they do not have what this takes: what stands in for it?"
//
// ONE answer for every surface: the exercise FITS, or the nearest movement of the same
// pattern stands in, or nothing does and the caller SAYS so. A lift is never dropped in
// silence. Read-only; it knows nothing about the day, so the caller passes what is already
// on the card and what a protective rule keeps out.
// ============================================================================
import {
  climbsByRung,
  ladderPatternOf,
  type LadderRung,
  offeredFreely,
  rungFits,
  rungOf,
  rungsNearest,
} from "./bodyweight-ladder.js";
import {
  type EquipmentCapability,
  exerciseFit,
  exerciseNeeds,
  hasImplement,
  parseEquipmentCapability,
} from "./equipment-capability.js";
import { equipmentOn } from "./equipment.js";
import { classifyMuscleGroup, normalizedExerciseKey, resolveExerciseName } from "./exercise-canon.js";
import { classifyPattern, rankedEquipment, suggestAlternatives } from "./exercise-variations.js";
import { athleteUnits } from "./settings.js";

export interface StandIn {
  exercise: string;
  muscle_group: string | null;
  mode: "reps" | "timed";
  /** The stand-in's own range (or, for a hold, seconds). Null keeps the slot's. */
  rep_low: number | null;
  rep_high: number | null;
  target_seconds: number | null;
}

export type EquipmentFit = { kind: "fits" } | { kind: "stand_in"; stand_in: StandIn } | { kind: "none" };

export interface FitOptions {
  equipment?: string | null;
  muscle_group?: string | null;
  /** The weight on the card. A positive one needs something to load it with. */
  target_weight?: number | null;
  /** Names already on the day: never stood in twice. */
  taken?: readonly string[];
  /**
   * Today's own request binds harder than a standing profile: a lift nothing can place
   * (`unknown`) or a bar the list never mentioned is not assumed to be there.
   */
  strict?: boolean;
  /** False for a movement a protective rule keeps out (an excluded area, reported pain). */
  allowed?: (name: string, muscleGroup: string | null) => boolean;
  /** Kept to steady rungs (steadiness.ts). Unsaid reads as yes: a stand-in is never a dare. */
  steady?: boolean;
  /** The rung this person is on for the pattern, when the log says. */
  near?: (pattern: LadderRung["pattern"]) => LadderRung | null;
}

/**
 * What a day's card is held to: the day's own request when it says anything, else what the
 * decision recorded as on hand (a trip, or the standing profile). `strict` for a request.
 */
export function dayEquipment(day: {
  date?: string;
  request?: { equipment?: string | null } | null;
  on_hand?: { capability: EquipmentCapability } | null;
}): { capability: EquipmentCapability; strict: boolean } {
  const asked = parseEquipmentCapability(day.request?.equipment, athleteUnits().weight);
  // "Just the dumbbells today" are the dumbbells they have, however heavy those go.
  if (asked.recognized && asked.statement !== "gym") {
    const theirs = equipmentOn(day.date).limits;
    if (theirs) return { capability: { ...asked, limits: { ...theirs, ...asked.limits } }, strict: true };
  }
  if (asked.recognized || !day.on_hand) return { capability: asked, strict: true };
  return { capability: day.on_hand.capability, strict: false };
}

/** Why an exercise cannot be done here: what it takes is missing, or nothing says what it takes. */
export function equipmentBar(
  exercise: string,
  capability: EquipmentCapability,
  opts: { equipment?: string | null; target_weight?: number | null; strict?: boolean } = {}
): "missing" | "unknown" | null {
  if (!capability.recognized || !capability.restricted) return null;
  const weight = opts.target_weight == null ? 0 : Number(opts.target_weight);
  const fit = exerciseFit(capability, exercise, opts.equipment, { loaded: weight > 0 });
  if (fit === "missing") return "missing";
  if (!opts.strict) return null;
  if (fit !== "fits") return fit === "unknown" ? "unknown" : "missing";
  // "Bench Press" at a barbell's weight is not the same lift with a pair of dumbbells: for a
  // request, the usual implement has to be there, or the dumbbell version is named instead.
  const usual = exerciseNeeds(exercise, opts.equipment);
  return usual && usual.length > 1 && !usual[0].every((e) => hasImplement(capability, e) === "yes") ? "missing" : null;
}

// ---- the words ----
export const STAND_IN_REASONS: ReadonlyArray<(lift: string) => string> = [
  (lift) => `Stands in for ${lift} with what you have here.`,
  (lift) => `${lift} takes something you do not have here, so this trains the same movement.`,
  (lift) => `The same movement as ${lift}, done with what is to hand.`,
];
export const NO_STAND_IN_NOTES: ReadonlyArray<(lifts: string) => string> = [
  (lifts) => `Nothing you have here stands in for ${lifts}, so that part sits out today.`,
  (lifts) => `There is no good stand-in here for ${lifts}, so today goes without it.`,
];

const asStandIn = (r: LadderRung): StandIn => ({
  exercise: r.name,
  muscle_group: classifyMuscleGroup(r.name),
  mode: r.measure === "seconds" ? "timed" : "reps",
  rep_low: r.measure === "seconds" ? null : r.rep_low,
  rep_high: r.measure === "seconds" ? null : r.rep_high,
  target_seconds: r.measure === "seconds" ? r.rep_low : null,
});

/** Fits, the nearest same-pattern stand-in, or an explicit none. */
export function fitOrSubstitute(
  exercise: string,
  capability: EquipmentCapability,
  opts: FitOptions = {}
): EquipmentFit {
  const name = String(exercise ?? "").trim();
  if (!name || !capability.recognized || !capability.restricted) return { kind: "fits" };
  if (!equipmentBar(name, capability, opts)) return { kind: "fits" };

  const steady = opts.steady ?? true;
  const taken = new Set((opts.taken ?? []).map((n) => normalizedExerciseKey(n)));
  const own = normalizedExerciseKey(name);
  const free = (candidate: string) => {
    const key = normalizedExerciseKey(candidate);
    return key !== own && !taken.has(key) && (opts.allowed?.(candidate, classifyMuscleGroup(candidate)) ?? true);
  };

  const pattern = classifyPattern(name, opts.muscle_group ?? undefined);
  const ladder = ladderPatternOf(pattern);
  const rungs: StandIn[] = ladder
    ? (() => {
        // The same movement without its weight first ("Bulgarian Split Squat" at a load).
        const itself = rungOf(name);
        const near = itself && rungFits(itself, capability) ? itself : (opts.near?.(ladder) ?? null);
        return (
          rungsNearest(ladder, capability, near)
            // A rung that takes a yes stands in only for the person already on it.
            .filter((r) => free(r.name) && offeredFreely(r.name, { steady, by_choice: r === near }))
            .map(asStandIn)
        );
      })()
    : [];
  const variants = (): StandIn[] =>
    suggestAlternatives(name, {
      limit: 40,
      preferCompound: true,
      availableEquipment: rankedEquipment(capability),
      capability,
      care: { steady },
    })
      .filter((v) => rungOf(v.name) == null && free(v.name))
      .map((v) => {
        const resolved = resolveExerciseName(v.name);
        const stored = resolved.exercise_id != null ? resolved.canonical : v.name;
        return {
          exercise: stored,
          muscle_group: classifyMuscleGroup(stored),
          mode: "reps" as const,
          rep_low: null,
          rep_high: null,
          target_seconds: null,
        };
      });
  // With weight to hand a loaded variant keeps the work what it was; without, the ladder.
  const ranked = climbsByRung(capability) ? [...rungs, ...variants()] : [...variants(), ...rungs];
  return ranked.length ? { kind: "stand_in", stand_in: ranked[0] } : { kind: "none" };
}
