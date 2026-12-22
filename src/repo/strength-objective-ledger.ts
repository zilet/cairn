// Lightweight persistence helpers for the anchor-lift journey.
//
// This module deliberately depends only on the DB + exercise-name canonicalizer so
// set logging can close an objective without importing the larger coaching /
// progression graph back into sessions.ts.
import { db } from "../db.js";
import { normalizedExerciseKey, sameLiftName } from "./exercise-canon.js";
import { daysLiftedAt, goalLiftStrength, loadedStrength, provesTarget } from "./lift-strength.js";
import { addDaysISO } from "./shared.js";
import { epleyLoad } from "./outcome-comparability.js";
import { strengthObjectiveCarry } from "./strength-objective-carry.js";
import { repsGoalMet, repsGoalOf, repsMeasure, strengthRepsHistory } from "./strength-reps.js";
import { round1 } from "../lib/numbers.js";

/** `stands`: it cleared the target when every rep counted, which keeps a goal reached then reached. */
type LedgerExposure = { date: string; est_1rm: number; proves: boolean; stands: boolean };

/**
 * The days an objective is judged on (one read, lift-strength.ts): its own lift, plus the
 * sets of the lift carrying the goal from the swap day onward while a recorded swap holds it
 * out of the plan. A day the target itself was lifted proves it whatever its best estimate.
 */
function trackedHistory(objective: TrackedObjective): LedgerExposure[] {
  const byDate = new Map<string, LedgerExposure>();
  const add = (exercise: string, since: string) => {
    for (const point of loadedStrength(exercise).points) {
      if (point.date < since || point.est == null) continue;
      const proves = provesTarget(point, objective);
      const stands = Math.max(point.est, epleyLoad(point.weight, point.reps)) >= Number(objective.target_est_1rm);
      const held = byDate.get(point.date);
      if (!held) byDate.set(point.date, { date: point.date, est_1rm: point.est, proves, stands });
      else {
        held.proves ||= proves;
        held.stands ||= stands;
        held.est_1rm = Math.max(held.est_1rm, point.est);
      }
    }
    for (const date of daysLiftedAt(exercise, Number(objective.target_est_1rm), since)) {
      const held = byDate.get(date);
      if (held) held.proves = true;
    }
  };
  add(objective.exercise, "");
  const carry = strengthObjectiveCarry(objective);
  if (carry) add(carry.exercise, carry.since);
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

type TrackedObjective = {
  id: number;
  exercise: string;
  exercise_key: string;
  target_kind: "return_to_personal_best" | "explicit_est_1rm" | "bodyweight_reps";
  // 0 on a bodyweight_reps goal; that kind reads target_reps/target_sets instead.
  target_est_1rm: number;
  baseline_est_1rm: number | null;
  baseline_date: string | null;
  status: "active" | "completed";
  achieved_est_1rm: number | null;
  achieved_date: string | null;
  target_reps: number | null;
  target_sets: number | null;
  baseline_reps: number | null;
  achieved_reps: number | null;
};

const TRACKED_COLUMNS = `id, exercise, exercise_key, target_kind, target_est_1rm, baseline_est_1rm, baseline_date,
                status, achieved_est_1rm, achieved_date, target_reps, target_sets, baseline_reps, achieved_reps`;

// The tracked objective FOR ONE LIFT. Several anchors may be active at once (one
// active row per exercise_key, schema v98), so a logged squat must reconcile the
// squat objective — asking for "the" active objective would hand back whichever
// anchor was chosen last and quietly stop closing every other one.
function currentTrackedObjective(exerciseKey: string): TrackedObjective | null {
  if (!exerciseKey) return null;
  return (
    (db
      .prepare(
        `SELECT ${TRACKED_COLUMNS}
       FROM strength_objectives
      WHERE status='active' AND exercise_key=?
      UNION ALL
     SELECT ${TRACKED_COLUMNS}
       FROM strength_objectives
      WHERE status='completed' AND exercise_key=? AND NOT EXISTS (
        SELECT 1 FROM strength_objectives WHERE status='active' AND exercise_key=?
      )
      ORDER BY id DESC LIMIT 1`
      )
      .get(exerciseKey, exerciseKey, exerciseKey) as TrackedObjective | undefined) ?? null
  );
}

// The objective whose goal this lift CARRIES (the plan swapped the objective's own
// exercise for it): a set on the replacement reconciles the goal it now holds. An
// objective's own lift always wins; a completed row only when no active one shares its lift.
function carriedObjectiveFor(exerciseKey: string): TrackedObjective | null {
  if (!exerciseKey) return null;
  const rows = db
    .prepare(
      `SELECT ${TRACKED_COLUMNS}
         FROM strength_objectives WHERE status IN ('active','completed') ORDER BY id DESC`
    )
    .all() as TrackedObjective[];
  const activeKeys = new Set(rows.filter((row) => row.status === "active").map((row) => row.exercise_key));
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.status === "completed" && (activeKeys.has(row.exercise_key) || seen.has(row.exercise_key))) continue;
    seen.add(row.exercise_key);
    if (strengthObjectiveCarry(row)?.exercise_key === exerciseKey) return row;
  }
  return null;
}

/** Reconcile the current exact-lift objective after an in-place set correction. */
export function reconcileStrengthObjectiveFromLoggedSets(input: { exercise: string; preferred_date?: string | null }): {
  completed: boolean;
  reopened: boolean;
} {
  const key = normalizedExerciseKey(input.exercise);
  const objective = currentTrackedObjective(key) ?? carriedObjectiveFor(key);
  if (!objective) return { completed: false, reopened: false };
  if (objective.target_kind === "bodyweight_reps")
    return reconcileRepsObjective(objective, input.preferred_date ?? null);

  const history = trackedHistory(objective);
  const eligible = !objective.baseline_date
    ? history
    : history.filter(
        (point) =>
          point.date > objective.baseline_date! ||
          (point.date === objective.baseline_date && point.est_1rm > Number(objective.baseline_est_1rm ?? 0)) ||
          (objective.status === "completed" && point.date === objective.achieved_date)
      );
  // A goal already reached keeps the day that reached it, as long as that work still stands.
  const supporting = eligible.filter(
    (point) =>
      point.proves || (objective.status === "completed" && point.date === objective.achieved_date && point.stands)
  );
  if (objective.status === "active") {
    if (!supporting.length) return { completed: false, reopened: false };
    const evidence = supporting.find((point) => point.date === input.preferred_date) ?? supporting.at(-1)!;
    db.prepare(
      `UPDATE strength_objectives
          SET status='completed', completed_at=COALESCE(completed_at, datetime('now')),
              achieved_est_1rm=?, achieved_date=?, updated_at=datetime('now')
        WHERE id=? AND status='active'`
    ).run(evidence.est_1rm, evidence.date, objective.id);
    return { completed: true, reopened: false };
  }

  if (!supporting.length) {
    // There is no active row FOR THIS LIFT when currentTrackedObjective returns a
    // completed objective, so reopening cannot violate the one-active-per-lift invariant.
    db.prepare(
      `UPDATE strength_objectives
          SET status='active', completed_at=NULL, achieved_est_1rm=NULL,
              achieved_date=NULL, updated_at=datetime('now')
        WHERE id=? AND status='completed'`
    ).run(objective.id);
    return { completed: false, reopened: true };
  }

  // Preserve the original milestone when that date still supports it. If a
  // correction removed only that evidence, point the completed row at another
  // verified exact-lift achievement instead of leaving stale provenance.
  const evidence = supporting.find((point) => point.date === objective.achieved_date) ?? supporting[0];
  if (objective.achieved_est_1rm !== evidence.est_1rm || objective.achieved_date !== evidence.date) {
    db.prepare(
      `UPDATE strength_objectives
          SET achieved_est_1rm=?, achieved_date=?, updated_at=datetime('now')
        WHERE id=? AND status='completed'`
    ).run(evidence.est_1rm, evidence.date, objective.id);
  }
  return { completed: false, reopened: false };
}

/**
 * The reps-goal arm of the reconcile (strength-reps.ts): a session that met the goal (N
 * sets at or above the target reps; assisted sets never count) completes it; a
 * correction that removed every such session reopens it. Exposures count from the goal's
 * baseline day on, exactly as the est-1RM arm does: the baseline day only when it beat
 * the measure the goal was set at.
 */
function reconcileRepsObjective(
  objective: TrackedObjective,
  preferredDate: string | null
): { completed: boolean; reopened: boolean } {
  const goal = repsGoalOf(objective);
  if (!goal) return { completed: false, reopened: false };
  const history = strengthRepsHistory(objective.exercise);
  const eligible = !objective.baseline_date
    ? history
    : history.filter(
        (point) =>
          point.date > objective.baseline_date! ||
          (point.date === objective.baseline_date && repsMeasure(point, goal) > Number(objective.baseline_reps ?? 0)) ||
          (objective.status === "completed" && point.date === objective.achieved_date)
      );
  const supporting = eligible.filter((point) => repsGoalMet(point, goal));
  if (objective.status === "active") {
    if (!supporting.length) return { completed: false, reopened: false };
    const evidence = supporting.find((point) => point.date === preferredDate) ?? supporting.at(-1)!;
    db.prepare(
      `UPDATE strength_objectives
          SET status='completed', completed_at=COALESCE(completed_at, datetime('now')),
              achieved_reps=?, achieved_date=?, updated_at=datetime('now')
        WHERE id=? AND status='active'`
    ).run(repsMeasure(evidence, goal), evidence.date, objective.id);
    return { completed: true, reopened: false };
  }
  if (!supporting.length) {
    db.prepare(
      `UPDATE strength_objectives
          SET status='active', completed_at=NULL, achieved_reps=NULL,
              achieved_date=NULL, updated_at=datetime('now')
        WHERE id=? AND status='completed'`
    ).run(objective.id);
    return { completed: false, reopened: true };
  }
  const evidence = supporting.find((point) => point.date === objective.achieved_date) ?? supporting[0];
  const value = repsMeasure(evidence, goal);
  if (objective.achieved_reps !== value || objective.achieved_date !== evidence.date) {
    db.prepare(
      `UPDATE strength_objectives SET achieved_reps=?, achieved_date=?, updated_at=datetime('now')
        WHERE id=? AND status='completed'`
    ).run(value, evidence.date, objective.id);
  }
  return { completed: false, reopened: false };
}

/** Mark the one active exact-lift objective complete after a verified set write. */
export function completeStrengthObjectiveFromLoggedSet(input: {
  exercise: string;
  est_1rm: number | null;
  date: string;
}): boolean {
  if (!(Number(input.est_1rm) > 0)) return false;
  return reconcileStrengthObjectiveFromLoggedSets({
    exercise: input.exercise,
    preferred_date: input.date,
  }).completed;
}

/**
 * A set logged WITHOUT added load (bodyweight, or assisted) can close only a reps goal:
 * reconcile the lift's objective when it is one, and touch nothing otherwise.
 */
export function completeRepsObjectiveFromLoggedSet(input: { exercise: string; date: string }): boolean {
  const objective = currentTrackedObjective(normalizedExerciseKey(input.exercise));
  if (objective?.target_kind !== "bodyweight_reps" || objective.status !== "active") return false;
  return reconcileRepsObjective(objective, input.date).completed;
}

export interface StrengthJourneySessionMovement {
  exercise: string;
  current_est_1rm: number;
  current_date: string;
  capacity_delta_lb: number;
  gap_closed_lb: number;
}

/** A bounded positive movement read for a finished session containing the anchor. */
export function strengthJourneySessionMovement(sessionId: number): StrengthJourneySessionMovement | null {
  const session = db.prepare(`SELECT date FROM sessions WHERE id=?`).get(sessionId) as { date: string } | undefined;
  if (!session) return null;
  const setsOfSession = (
    db
      .prepare(
        `SELECT DISTINCT e.name AS name FROM logged_sets ls JOIN exercises e ON e.id = ls.exercise_id WHERE ls.session_id = ?`
      )
      .all(sessionId) as Array<{ name: string }>
  ).map((row) => row.name);
  // Every anchor the athlete holds, newest first. With several active at once the
  // session's own sets decide which one this read is about — taking the newest row
  // unconditionally would report silence on a session that moved a different anchor.
  const objectives = db
    .prepare(
      `SELECT exercise, exercise_key, target_kind, target_est_1rm FROM strength_objectives
      WHERE status IN ('active','completed') ORDER BY id DESC`
    )
    .all() as Array<{ exercise: string; exercise_key: string; target_kind: string; target_est_1rm: number }>;
  for (const objective of objectives) {
    // This read is in estimated-1RM pounds; a reps goal has no such movement to report.
    if (objective.target_kind === "bodyweight_reps") continue;
    const carry = strengthObjectiveCarry(objective);
    const names = carry ? [objective.exercise, carry.exercise] : [objective.exercise];
    const hit = setsOfSession.some((name) => names.some((one) => sameLiftName(one, name)));
    if (!hit) continue;
    // Where the lift stands with this session and as it stood the day before it.
    const current = goalLiftStrength(objective, session.date).now;
    const before = goalLiftStrength(objective, addDaysISO(session.date, -1) ?? session.date).now;
    if (!current || !before || before.confidence === "stale") continue;
    const delta = round1(current.est - before.est);
    if (!(delta > 0)) continue;
    const priorGap = Math.max(0, Number(objective.target_est_1rm) - before.est);
    const currentGap = Math.max(0, Number(objective.target_est_1rm) - current.est);
    return {
      exercise: carry?.exercise ?? objective.exercise,
      current_est_1rm: current.est,
      current_date: current.date,
      capacity_delta_lb: delta,
      gap_closed_lb: round1(Math.max(0, priorGap - currentGap)),
    };
  }
  return null;
}
