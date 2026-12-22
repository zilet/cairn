// ============================================================================
// bodyweight-ladder.ts — the rungs a movement climbs when there is no weight to add.
//
// COACHING CONVENTION, not a standard. No body publishes an official bodyweight ladder: the
// order below is the common coaching sequence (easier leverage to harder, two limbs to one),
// and the rep ranges are ordinary hypertrophy / strength ranges. Treat an edit here as a
// coaching call, never as a citation.
//
// Pure: names, needs and order. What the log says about a rung is bodyweight-progress.ts;
// moving one is domain/brain/unit-plateau-change.ts. Every rung is its OWN exercise with its
// own history; the movement unit (strength-capability.ts) carries the trajectory across them.
// Nothing here ever pulls on a table, a door or other furniture.
// ============================================================================
import {
  type EquipmentCapability,
  EXTERNAL_LOADS,
  hasImplement,
  type SessionEquipment,
} from "./equipment-capability.js";
import { normalizedExerciseKey } from "./exercise-canon.js";

/** The claims the ladder leans on (src/coachingEvidence.ts). */
export const LADDER_EVIDENCE_IDS = [
  "bodyweight-progression-rule",
  "bodyweight-ladders",
  "bodyweight-strength-size",
] as const;

/** A general rung whose best set lands under this many reps is too hard for now. */
export const GENERAL_RUNG_FLOOR_REPS = 8;
/** The same line for a strength rung (written for low reps). */
export const STRENGTH_RUNG_FLOOR_REPS = 5;

export type LadderPattern =
  | "horizontal-push"
  | "vertical-push"
  | "squat"
  | "hinge"
  | "horizontal-pull"
  | "vertical-pull";

export interface LadderRung {
  name: string;
  pattern: LadderPattern;
  /** Everything it takes, all of it. Empty: the floor. */
  needs: SessionEquipment[];
  /** `seconds` for a hold: rep_low / rep_high are then seconds. */
  measure: "reps" | "seconds";
  rep_low: number;
  rep_high: number;
  /** Two sessions whose best set is under this go back a rung. Null: nothing easier, or a hold. */
  step_back_under: number | null;
  /** The place a stand-in starts when nothing says where the person is. */
  entry: boolean;
  /** Other names people log the same rung under. */
  also: readonly string[];
  /**
   * Upside down, anchored, hard on a joint at end range, or a fall to take: the person says
   * yes to this one first, whatever the lead mode. Never a stand-in nobody asked for.
   */
  needs_yes: boolean;
  /** Head-down, or a real fall: never offered to someone kept to steady rungs (steadiness.ts). */
  unsteady: boolean;
  /** What a first-timer needs to know to set it up. */
  setup: string | null;
}

type RungSpec = Partial<Omit<LadderRung, "name" | "pattern">>;
const rung = (name: string, spec: RungSpec = {}): Omit<LadderRung, "pattern"> => ({
  name,
  needs: [],
  measure: "reps",
  rep_low: 8,
  rep_high: 12,
  step_back_under: GENERAL_RUNG_FLOOR_REPS,
  entry: false,
  also: [],
  setup: null,
  needs_yes: false,
  unsteady: false,
  ...spec,
});
const strength = (name: string, spec: RungSpec = {}): Omit<LadderRung, "pattern"> =>
  rung(name, { rep_low: 5, rep_high: 8, step_back_under: STRENGTH_RUNG_FLOOR_REPS, ...spec });

const RUNGS: Readonly<Record<LadderPattern, ReadonlyArray<Omit<LadderRung, "pattern">>>> = {
  "horizontal-push": [
    rung("Incline Push-Up", { setup: "Hands on a sturdy step or a low wall." }),
    rung("Knee Push-Up", { also: ["Kneeling Push-Up"] }),
    rung("Push-Up", { entry: true }),
    rung("Feet-Elevated Push-Up", { also: ["Decline Push-Up"], setup: "Feet on a sturdy step.", unsteady: true }),
    strength("Archer Push-Up", { needs_yes: true }),
  ],
  "vertical-push": [
    rung("Backpack Overhead Press", { setup: "Load the pack until the last reps are work." }),
    rung("Pike Push-Up", { entry: true, unsteady: true }),
    rung("Feet-Elevated Pike Push-Up", {
      also: ["Elevated Pike Push-Up"],
      setup: "Feet on a sturdy step.",
      needs_yes: true,
      unsteady: true,
    }),
    strength("Handstand Wall Negative", {
      also: ["Wall Handstand Negative"],
      setup: "Lower slowly with your heels against the wall, then come down and reset.",
      needs_yes: true,
      unsteady: true,
    }),
  ],
  squat: [
    rung("Sit-to-Stand"),
    rung("Bodyweight Squat", { rep_low: 10, rep_high: 15, also: ["Air Squat"] }),
    rung("Bodyweight Split Squat", { also: ["Split Squat"], entry: true }),
    rung("Bodyweight Bulgarian Split Squat", {
      also: ["Bulgarian Split Squat"],
      setup: "Back foot on a sturdy step.",
      unsteady: true,
    }),
    strength("Box Pistol Squat", {
      setup: "Sit back to a sturdy box or step, one leg at a time.",
      needs_yes: true,
      unsteady: true,
    }),
    strength("Pistol Squat", { needs_yes: true, unsteady: true }),
  ],
  hinge: [
    rung("Glute Bridge", { rep_low: 10, rep_high: 15 }),
    rung("Single-Leg Glute Bridge", { entry: true }),
    rung("Bodyweight Single-Leg RDL", {
      also: ["Single-Leg RDL", "Single-Leg Romanian Deadlift"],
      unsteady: true,
    }),
    strength("Nordic Curl Negative", {
      also: ["Nordic Negative"],
      setup: "Someone holds your ankles, or a strap that is truly fixed. Lower slowly, push back up with your hands.",
      needs_yes: true,
      unsteady: true,
    }),
    strength("Nordic Curl", {
      setup: "Someone holds your ankles, or a strap that is truly fixed.",
      needs_yes: true,
      unsteady: true,
    }),
  ],
  "horizontal-pull": [
    rung("Prone Y-T Raise", { also: ["Prone Y Raise", "Prone T Raise"] }),
    rung("Band Row", { needs: ["bands"], also: ["Resistance Band Row"], entry: true }),
    rung("Backpack Row", {
      also: ["Loaded Backpack Row"],
      entry: true,
      setup: "Load the pack until the last reps are work.",
    }),
  ],
  "vertical-pull": [
    rung("Band Pulldown", { needs: ["bands"], also: ["Band Lat Pulldown"], entry: true }),
    rung("Dead Hang", {
      needs: ["pull_up_bar"],
      measure: "seconds",
      rep_low: 15,
      rep_high: 30,
      step_back_under: null,
      also: ["Hang", "Bar Hang"],
    }),
    rung("Scapular Pull-Up", { needs: ["pull_up_bar"], also: ["Scap Pull", "Scap Pull-Up"], entry: true }),
    // Stepped up to and lowered from the top: a drop to take, and the elbow under load at length.
    strength("Pull-Up Negative", {
      needs: ["pull_up_bar"],
      also: ["Negative Pull-Up"],
      needs_yes: true,
      unsteady: true,
    }),
    strength("Band-Assisted Pull-Up", { needs: ["pull_up_bar", "bands"] }),
    // The top: from here the ordinary assisted, unassisted, weighted path owns the lift.
    strength("Pull-Up", { needs: ["pull_up_bar"] }),
  ],
};

export const LADDER_PATTERNS = Object.keys(RUNGS) as LadderPattern[];

const LADDERS: Readonly<Record<LadderPattern, readonly LadderRung[]>> = Object.fromEntries(
  LADDER_PATTERNS.map((pattern) => [
    pattern,
    // The bottom rung has nowhere to go back to.
    RUNGS[pattern].map((r, i) => ({ ...r, pattern, step_back_under: i === 0 ? null : r.step_back_under })),
  ])
) as unknown as Record<LadderPattern, readonly LadderRung[]>;

/** One pattern's rungs, easiest first. */
export function ladderFor(pattern: LadderPattern): readonly LadderRung[] {
  return LADDERS[pattern];
}

/** The ladder a movement pattern is served by: a lunge is squat work, a hip thrust hinge work. */
export function ladderPatternOf(pattern: string | null): LadderPattern | null {
  if (pattern === "lunge") return "squat";
  if (pattern === "hip-extension") return "hinge";
  return pattern != null && pattern in LADDERS ? (pattern as LadderPattern) : null;
}

let byKey: Map<string, LadderRung> | null = null;

/** The rung an exercise name is, or null. A name only: whether the ladder is in force is `climbsByRung`. */
export function rungOf(name: string): LadderRung | null {
  if (!byKey) {
    byKey = new Map();
    for (const pattern of LADDER_PATTERNS)
      for (const r of LADDERS[pattern])
        for (const spelling of [r.name, ...r.also]) byKey.set(normalizedExerciseKey(spelling), r);
  }
  return byKey.get(normalizedExerciseKey(String(name ?? ""))) ?? null;
}

/** Does this person have nothing heavy to train with? Unstated and a gym always answer no. */
export function climbsByRung(capability: EquipmentCapability): boolean {
  return (
    capability.recognized &&
    capability.restricted &&
    !EXTERNAL_LOADS.some((implement) => hasImplement(capability, implement) === "yes")
  );
}

export function rungFits(r: LadderRung, capability: EquipmentCapability): boolean {
  return r.needs.every((implement) => hasImplement(capability, implement) === "yes");
}

/**
 * The next rung up (or back) this person can do with what they have. `steady`: someone kept
 * to steady rungs. The way up then ENDS at the first unsteady one (never past it to a harder
 * rung), and the way back passes over it.
 */
export function neighbourRung(
  from: LadderRung,
  direction: "up" | "back",
  capability: EquipmentCapability,
  steady: boolean
): LadderRung | null {
  const rungs = LADDERS[from.pattern];
  const step = direction === "up" ? 1 : -1;
  for (let i = rungs.findIndex((r) => r.name === from.name) + step; i >= 0 && i < rungs.length; i += step) {
    if (!rungFits(rungs[i], capability)) continue;
    if (!steady || !rungs[i].unsteady) return rungs[i];
    if (direction === "up") return null;
  }
  return null;
}

/** Where on its ladder a rung sits, 0 the easiest. */
export function rungIndex(r: LadderRung): number {
  return LADDERS[r.pattern].findIndex((other) => other.name === r.name);
}

/** May this name be put in front of someone nobody asked? Any movement that is no rung may. */
export function offeredFreely(name: string, opts: { steady: boolean; by_choice?: boolean }): boolean {
  const r = rungOf(name);
  return r == null || ((opts.by_choice === true || !r.needs_yes) && !(opts.steady && r.unsteady));
}

/** The rungs of a pattern this person can do, nearest to `near` (else the usual entry) first. */
export function rungsNearest(
  pattern: LadderPattern,
  capability: EquipmentCapability,
  near: LadderRung | null = null
): LadderRung[] {
  const fitting = LADDERS[pattern].filter((r) => rungFits(r, capability));
  const start = near && near.pattern === pattern ? near : (fitting.find((r) => r.entry) ?? fitting[0]);
  if (!start) return [];
  const at = rungIndex(start);
  // Nearest first; at the same distance the easier one.
  return fitting.sort(
    (a, b) => Math.abs(rungIndex(a) - at) - Math.abs(rungIndex(b) - at) || rungIndex(a) - rungIndex(b)
  );
}
