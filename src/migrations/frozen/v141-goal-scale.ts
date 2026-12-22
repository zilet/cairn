// Frozen snapshot of src/repo/lift-strength.ts's estimate as of 2026-12-22; migrations must
// not track live code. Do not "fix" a bug here: fix it in the live module and, if old rows
// need it, append a NEW migration.
//
// WHAT v141 RESCALES. A strength goal keeps numbers that were read off the log with the old
// estimate (every rep counted, no reserve). The lift is now read with the new one, so a goal
// left on the old scale would be reached by the change of formula alone. A number is
// rewritten only while the log still shows where it came from; a target the person named
// themselves is theirs and never touched. A re-run changes nothing.

import type { DatabaseSync } from "node:sqlite";
import { hasTable } from "../helpers.js";
import { normalizedExerciseKey } from "./v103-exercise-identity-repair.js";

type LoggedSet = { date: string; weight: number; reps: number; rir: number | null };

const oldEstimate = (set: LoggedSet) => set.weight * (1 + set.reps / 30);
const newEstimate = (set: LoggedSet) => {
  const reserve = set.rir != null && set.rir > 0 && set.rir <= 10 ? Math.min(set.rir, 3) : 0;
  return set.weight * (1 + Math.min(set.reps + reserve, 12) / 30);
};
const best = (sets: LoggedSet[], of: (set: LoggedSet) => number) => Math.round(Math.max(0, ...sets.map(of)) * 10) / 10;

/** The number on the new scale when the old one is what these sets read as; else null. */
function rescaled(stored: number | null, sets: LoggedSet[]): number | null {
  if (stored == null || !sets.length || Math.abs(best(sets, oldEstimate) - stored) > 0.15) return null;
  const now = best(sets, newEstimate);
  return now > 0 && now !== stored ? now : null;
}

export function rescaleStrengthGoals(db: DatabaseSync): number {
  if (!["strength_objectives", "logged_sets", "sessions", "exercises"].every((table) => hasTable(db, table))) return 0;
  const goals = db
    .prepare(
      `SELECT id, exercise_key, target_kind, target_est_1rm, baseline_est_1rm, baseline_date,
              achieved_est_1rm, achieved_date, substr(created_at, 1, 10) AS created
         FROM strength_objectives WHERE target_kind <> 'bodyweight_reps'`
    )
    .all() as any[];
  if (!goals.length) return 0;
  const lifts = db.prepare(`SELECT id, name FROM exercises`).all() as Array<{ id: number; name: string }>;
  const setsOf = db.prepare(
    `SELECT s.date AS date, ls.weight AS weight, ls.reps AS reps, ls.rir AS rir
       FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
      WHERE ls.exercise_id = ? AND ls.weight > 0 AND ls.reps > 0`
  );
  let changed = 0;
  for (const goal of goals) {
    const sets = lifts
      .filter((lift) => normalizedExerciseKey(lift.name) === goal.exercise_key)
      .flatMap((lift) => setsOf.all(lift.id) as unknown as LoggedSet[]);
    const on = (date: string | null) => sets.filter((set) => set.date === date);
    const target =
      goal.target_kind === "return_to_personal_best"
        ? rescaled(goal.target_est_1rm, goal.created ? sets.filter((set) => set.date <= goal.created) : [])
        : null;
    const baseline = rescaled(goal.baseline_est_1rm, on(goal.baseline_date));
    const achieved = rescaled(goal.achieved_est_1rm, on(goal.achieved_date));
    const line = target ?? goal.target_est_1rm;
    // A goal already reached stays reached: its number is never written under its own target.
    const reached = achieved != null && achieved >= line ? achieved : goal.achieved_est_1rm;
    if (target == null && baseline == null && reached === goal.achieved_est_1rm) continue;
    db.prepare(
      `UPDATE strength_objectives SET target_est_1rm = ?, baseline_est_1rm = ?, achieved_est_1rm = ? WHERE id = ?`
    ).run(line, baseline ?? goal.baseline_est_1rm, reached, goal.id);
    changed++;
  }
  return changed;
}
