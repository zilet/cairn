// Dropping a lift goal, and bringing it back.
//
// A goal is the person's: only they set one, and only they drop one. A drop archives the
// row (nothing is deleted, the lift's history and its place in the plan are untouched); a
// restore makes the SAME row active again, so its target and baseline are the ones they
// started from. A completed goal is a milestone and is never re-labelled by either.
import {
  getStrengthObjective,
  latestStrengthObjectiveForLift,
  listActiveStrengthObjectives,
  listArchivedStrengthObjectives,
  setStrengthObjectiveStatus,
  type StrengthObjective,
} from "./strength-objectives.js";
import {
  expandExerciseAbbreviations,
  foldPluralToken,
  normalizedExerciseKey,
  resolveExerciseName,
} from "./exercise-canon.js";
import { strengthObjectiveCarry } from "./strength-objective-carry.js";
import { reconcileStrengthObjectiveFromLoggedSets } from "./strength-objective-ledger.js";

export interface StrengthObjectiveChange {
  /** False when it already stood that way (dropped before, never active, or reached). */
  changed: boolean;
  objective: StrengthObjective;
  /** A restore only: the goal they have set on this lift since, which stays. */
  held_by?: StrengthObjective;
}

export type StrengthObjectiveRef = { id?: unknown; exercise?: unknown };

// ---- which goal a name means ----------------------------------------------------

/** A lift's words, the way a person types them: "pull-ups" = "pull up", "OHP" = "overhead press". */
export function liftWords(text: string): string[] {
  const joined = String(text ?? "")
    .toLowerCase()
    .replace(/\b(pull|chin|push|sit|step)[\s-]?ups?\b/g, "$1up")
    .replace(/\b(dead|bench)[\s-]?(lifts?|press)\b/g, (_, a, b) => (a === "dead" ? "deadlift" : `bench ${b}`));
  return expandExerciseAbbreviations(joined).split(" ").filter(Boolean).map(foldPluralToken);
}

/** Every name a goal answers to: its own lift, and the lift carrying it after a plan swap. */
function goalNames(goal: StrengthObjective): string[] {
  const carry = goal.status === "active" ? strengthObjectiveCarry(goal) : null;
  return carry ? [goal.exercise, carry.exercise] : [goal.exercise];
}

/**
 * The goals one lift phrase means: every word of it is in the goal's own name, so "press"
 * fits an overhead press and a bench press alike (more than one comes back: ask), "bench"
 * only the bench, and "leg press" neither. A phrase that is a whole name is that lift.
 */
export function strengthGoalsNamed(phrase: string, among: readonly StrengthObjective[]): StrengthObjective[] {
  const said = [...new Set(liftWords(phrase))];
  if (!said.length) return [];
  const id = resolveExerciseName(phrase).exercise_id;
  const read = among.map((goal) => {
    const names = goalNames(goal).map((name) => ({ name, words: new Set(liftWords(name)) }));
    const fits = names.filter(({ words }) => said.every((word) => words.has(word)));
    return {
      goal,
      whole:
        fits.some(({ words }) => words.size === said.length) ||
        (id != null && names.some(({ name }) => resolveExerciseName(name).exercise_id === id)),
      fits: fits.length > 0,
    };
  });
  const whole = read.filter((one) => one.whole);
  return (whole.length ? whole : read.filter((one) => one.fits)).map((one) => one.goal);
}

function namedOne(name: string, among: readonly StrengthObjective[]): StrengthObjective | null {
  const goals = strengthGoalsNamed(name, among);
  if (goals.length > 1)
    throw new Error(`more than one goal fits "${name}": ${goals.map((goal) => goal.exercise).join(", ")}. Name one.`);
  return goals[0] ?? null;
}

function reading(ref: StrengthObjectiveRef): { id: number | null; name: string } {
  const id = ref.id == null ? null : Number(ref.id);
  if (id != null && !(Number.isInteger(id) && id > 0)) throw new Error("id must be a positive whole number");
  const name = typeof ref.exercise === "string" ? ref.exercise.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  if (id == null && !normalizedExerciseKey(name)) throw new Error("exercise or id required");
  return { id, name };
}

// ---- the two operations ---------------------------------------------------------

/** Drop a lift goal. Null when there is no such goal; `changed: false` when nothing was active to drop. */
export function dropStrengthObjective(ref: StrengthObjectiveRef): StrengthObjectiveChange | null {
  const { id, name } = reading(ref);
  const goal =
    id != null
      ? getStrengthObjective(id)
      : (namedOne(name, listActiveStrengthObjectives()) ?? latestStrengthObjectiveForLift(name));
  if (!goal) return null;
  if (goal.status !== "active") return { changed: false, objective: goal };
  return { changed: true, objective: setStrengthObjectiveStatus(goal.id, "archived")! };
}

/**
 * Bring a dropped goal back as it was. A goal they set on the lift since then stays
 * (`held_by`); a target their logged sets reached meanwhile closes at once.
 */
export function restoreStrengthObjective(ref: StrengthObjectiveRef): StrengthObjectiveChange | null {
  const { id, name } = reading(ref);
  const goal =
    id != null
      ? getStrengthObjective(id)
      : (namedOne(name, listArchivedStrengthObjectives()) ?? latestStrengthObjectiveForLift(name));
  if (!goal) return null;
  if (goal.status !== "archived") return { changed: false, objective: goal };
  const standing = listActiveStrengthObjectives().find((one) => one.exercise_key === goal.exercise_key);
  if (standing) return { changed: false, objective: goal, held_by: standing };
  setStrengthObjectiveStatus(goal.id, "active");
  reconcileStrengthObjectiveFromLoggedSets({ exercise: goal.exercise });
  return { changed: true, objective: getStrengthObjective(goal.id)! };
}
