// What a running week OWES, the one planned distance every surface says: the runs they did not call
// optional, plus an optional one once more runs are logged than owed. Words only — the engine, the
// race ladder and every load read count the whole week.

export interface OwedRuns<T> {
  km: number;
  counted: T[];
  /** Optional runs not taken yet: named beside the figure, never inside it. */
  optional_open: number;
}

export function owedRuns<T extends { target_distance_km?: number | null; optional?: boolean }>(
  runs: readonly T[],
  loggedRuns: number
): OwedRuns<T> {
  const owed = runs.filter((run) => !run.optional);
  const taken = runs.filter((run) => run.optional).slice(0, Math.max(0, loggedRuns - owed.length));
  const counted = [...owed, ...taken];
  const km = counted.reduce((sum, run) => {
    const value = Number(run.target_distance_km);
    return Number.isFinite(value) && value > 0 ? sum + value : sum;
  }, 0);
  return { km: Math.round(km * 10) / 10, counted, optional_open: runs.length - counted.length };
}
