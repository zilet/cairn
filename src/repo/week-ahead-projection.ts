// A week still ahead, planned as if the weeks before it had been run.
//
// The engine sizes a week off the closed week behind it. Asked on a Tuesday about next
// Monday it found this week nearly empty and handed back a starter week, while the race
// ladder walked on as if this week were done: one week, two answers. So a read of a later
// week is given what stands between now and then: this week with its logged runs as logged
// and its open runs taken as done, then the ladder's own rungs. Once the week closes, the
// log is all there is and the plan reads that.
//
// Pure. The reads that fill it live in race-build.ts, which owns the ladder.

import { round1 } from "../lib/numbers.js";

/** A week taken as run: this one as it is set to close, or a planned one after it. */
export interface AssumedWeek {
  week_start: string;
  km: number;
  long_km: number | null;
}

export interface WeekAheadProjection {
  /** The weeks between now and the one asked for, oldest first. */
  weeks: AssumedWeek[];
  /** The race ladder's rung for the week; null with no ladder to read. */
  rung: { km: number; long_km: number } | null;
  /** How many weeks ahead it is. What the body says today eases the next week, not later ones. */
  ahead: number;
  /** The peak the ladder shows today, which a later week's plan repeats. */
  peak_km: number | null;
}

interface PlannedRun {
  kind_label: string;
  target_distance_km?: number | null;
}

const kmOf = (run: PlannedRun): number => {
  const km = Number(run.target_distance_km);
  return Number.isFinite(km) && km > 0 ? km : 0;
};

/**
 * This week as it is set to close: logged runs as logged, open ones as planned. A run that no
 * longer has a day left in the week is not assumed; the long run keeps its place first.
 */
export function weekSetToClose(
  weekStart: string,
  planned: readonly PlannedRun[],
  logged: readonly { date: string; km: number }[],
  daysLeft: number
): AssumedWeek {
  const done = logged.map((run) => run.km).filter((km) => km > 0);
  const doneKm = done.reduce((sum, km) => sum + km, 0);
  const plannedKm = planned.reduce((sum, run) => sum + kmOf(run), 0);
  const open = doneKm >= plannedKm ? [] : planned.filter((run) => kmOf(run) > 0);
  // Each logged run answers the open one nearest to it in distance.
  for (const km of [...done].sort((a, b) => b - a)) {
    if (!open.length) break;
    let nearest = 0;
    open.forEach((run, i) => {
      if (Math.abs(kmOf(run) - km) < Math.abs(kmOf(open[nearest]) - km)) nearest = i;
    });
    open.splice(nearest, 1);
  }
  const isLong = (run: PlannedRun) => (run.kind_label === "long" ? 1 : 0);
  const still = open.sort((a, b) => isLong(b) - isLong(a) || kmOf(b) - kmOf(a)).slice(0, Math.max(0, daysLeft));
  const km = round1(doneKm + still.reduce((sum, run) => sum + kmOf(run), 0));
  const long = Math.max(0, ...done, ...still.map(kmOf));
  return { week_start: weekStart, km, long_km: long > 0 ? round1(long) : null };
}
