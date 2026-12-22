// How far above their own habit a set count may be raised, by the server's volume step
// (domain/brain/volume-step.ts) and by a team draft (agent-set-bound.ts) alike.
import { db } from "../db.js";
import { effectiveVolumeByGroup, type VolumeSet } from "./exercise-variations.js";
import { addDaysISO, daysBetweenISO } from "./shared.js";
import { habitualSetCount, VOLUME_BOUNDS, weeklyGroupHasRoom } from "./volume-tolerance.js";

// The most working sets of one lift a step may reach, whatever the habit says. A lift's
// ceiling is min(this, habit + 1): ONE set above what the athlete habitually does on that
// lift. perLiftSetCeiling's floor(1.2 x habit) is deliberately NOT used here: at the habits
// that matter (three to five sets) it rounds back down to the habit itself, so a step could
// never rise above it. One set is the smallest possible step; the proportional (~1.2x) bound
// is held at the GROUP (groupHabitBoundHolds), where a single set is a small fraction.
const LIFT_STEP_CAP = 5;

/** The most working sets a raise may give a lift whose habitual count is `habitual`. */
export const liftStepCeiling = (habitual: number): number => Math.min(LIFT_STEP_CAP, Math.floor(habitual + 1e-9) + 1);

/**
 * The group's HABITUAL weekly effective sets: the median of the non-empty seven-day windows
 * in the HABITUAL_WINDOW_DAYS (56) before `date` — the window the per-lift habit reads —
 * counted the ledger's way (effectiveVolumeByGroup: warm-ups out, reserve-weighted, a real
 * second mover's share in). Null below HABITUAL_MIN_SESSIONS such weeks: no habit on record.
 * Throws when the read fails.
 */
export function groupHabitualWeeklySets(group: string, date: string): number | null {
  const from = addDaysISO(date, -VOLUME_BOUNDS.HABITUAL_WINDOW_DAYS);
  if (!from) return null;
  const rows = db
    .prepare(
      `SELECT s.date AS date, e.name AS exercise, e.muscle_group AS muscle_group,
              ls.weight AS weight, ls.reps AS reps, ls.rir AS rir
         FROM logged_sets ls
         JOIN sessions s ON s.id = ls.session_id
         JOIN exercises e ON e.id = ls.exercise_id
        WHERE s.date >= ? AND s.date < ? AND ls.reps IS NOT NULL AND ls.reps > 0`
    )
    .all(from, date) as any[];
  const windows = new Map<number, any[]>();
  for (const row of rows) {
    const back = Math.floor(((daysBetweenISO(date, String(row.date).slice(0, 10)) ?? 1) - 1) / 7);
    const list = windows.get(back) ?? [];
    list.push(row);
    windows.set(back, list);
  }
  const weekly: number[] = [];
  for (const list of windows.values()) {
    const sets = effectiveVolumeByGroup(list as VolumeSet[]).get(group as any)?.sets ?? 0;
    if (sets > 0) weekly.push(sets);
  }
  return weekly.length < VOLUME_BOUNDS.HABITUAL_MIN_SESSIONS ? null : habitualSetCount(weekly);
}

/**
 * The group bound: the group's PLANNED week after the raise (counted sets) may be at most
 * ceil(1.2 x its own habitual weekly effective sets), the proportional bound the per-lift step
 * does not carry, and still within the twenty-set bound. No habit on record: no step.
 */
export function groupHabitBoundHolds(group: string, plannedAfter: number, date: string): boolean {
  const habit = groupHabitualWeeklySets(group, date);
  if (habit == null) return false;
  const bound = Math.ceil(habit * VOLUME_BOUNDS.PER_LIFT_HABITUAL_FACTOR - 1e-9);
  return plannedAfter <= bound + 1e-9 && weeklyGroupHasRoom(plannedAfter, 0);
}
