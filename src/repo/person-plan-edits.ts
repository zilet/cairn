import { getAppState, setAppStateStrict } from "./app-state.js";
import { normalizedExerciseKey, resolveExerciseName } from "./exercise-canon.js";

// How many times the PERSON has changed their own standing plan, and where. A draft remembers
// the counts it was written at (proposal-premise.ts): once the ones that concern it moved,
// nothing the team drafted earlier lands by itself, because the person's own edit always wins.
// Counts, not dates: an edit made the same minute as a draft still reads as later than it.
const PERSON_EDITS_KEY = "plan_person_edits";

export interface PersonPlanEdits {
  /** Every edit, for a draft that rebuilds the whole week. */
  total: number;
  /** The week was replaced, or a day was added or deleted. */
  structure: number;
  days: Record<string, number>;
  lifts: Record<string, number>;
}

/** One lift under any of its spellings. */
export function liftKey(name: unknown): string {
  const text = String(name ?? "").trim();
  if (!text) return "";
  try {
    const id = resolveExerciseName(text).exercise_id;
    if (id != null) return `#${id}`;
  } catch {
    // An unreadable catalog still leaves the name itself.
  }
  return normalizedExerciseKey(text) || text.toLowerCase();
}

export function personPlanEdits(): PersonPlanEdits {
  try {
    const raw = JSON.parse(String(getAppState(PERSON_EDITS_KEY) ?? "null"));
    return {
      total: Number(raw?.total) || 0,
      structure: Number(raw?.structure) || 0,
      days: raw?.days ?? {},
      lifts: raw?.lifts ?? {},
    };
  } catch {
    return { total: 0, structure: 0, days: {}, lifts: {} };
  }
}

/** Called by every write a person makes to the plan that really changed it, inside that write. */
export function notePersonPlanEdit(edit: {
  days?: readonly number[];
  lifts?: readonly unknown[];
  structure?: boolean;
}): void {
  const now = personPlanEdits();
  now.total += 1;
  if (edit.structure) now.structure += 1;
  for (const day of new Set(edit.days ?? [])) now.days[String(day)] = (now.days[String(day)] ?? 0) + 1;
  for (const key of new Set((edit.lifts ?? []).map(liftKey))) if (key) now.lifts[key] = (now.lifts[key] ?? 0) + 1;
  setAppStateStrict(PERSON_EDITS_KEY, JSON.stringify(now));
}

/** Did an edit since `then` touch these lifts, these days, or the shape of the week? */
export function personEditedSince(
  then: PersonPlanEdits,
  scope: { days: readonly number[]; lifts: readonly unknown[]; whole: boolean }
): boolean {
  const now = personPlanEdits();
  if (scope.whole) return now.total !== then.total;
  return (
    now.structure !== then.structure ||
    scope.days.some((day) => (now.days[String(day)] ?? 0) !== (then.days?.[String(day)] ?? 0)) ||
    scope.lifts.map(liftKey).some((key) => (now.lifts[key] ?? 0) !== (then.lifts?.[key] ?? 0))
  );
}
