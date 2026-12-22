// Two rows a person said are different lifts ("swap it for the cable version"), remembered by
// row id, so neither a declined name nor a rename loses it. It binds agents only: a person who
// asks for the merge gets it.
import { getAppState, setAppStateStrict } from "./app-state.js";

const KEY = "exercise_rows_kept_apart";
type Pair = [number, number];

function pairs(): Pair[] {
  try {
    const stored = JSON.parse(getAppState(KEY) ?? "[]");
    return (Array.isArray(stored) ? stored : []).filter(
      (pair: unknown): pair is Pair => Array.isArray(pair) && pair.length === 2 && pair.every((id) => Number.isInteger(id))
    );
  } catch {
    return [];
  }
}

function save(next: Pair[]): void {
  const unique = new Map(next.filter(([a, b]) => a !== b).map(([a, b]) => [`${Math.min(a, b)}-${Math.max(a, b)}`, [a, b] as Pair]));
  setAppStateStrict(KEY, JSON.stringify([...unique.values()]));
}

export function keepApart(a: number, b: number): void {
  if (!areKeptApart(a, b)) save([...pairs(), [Number(a), Number(b)]]);
}

export function areKeptApart(a: number, b: number): boolean {
  return pairs().some(([x, y]) => (x === Number(a) && y === Number(b)) || (x === Number(b) && y === Number(a)));
}

/** A row is gone: its pairs follow the row it was merged into, or go with it (SQLite reuses ids). */
export function rowGone(id: number, into?: number): void {
  const all = pairs();
  if (!all.some((pair) => pair.includes(Number(id)))) return;
  save(
    into == null
      ? all.filter((pair) => !pair.includes(Number(id)))
      : all.map((pair) => pair.map((row) => (row === Number(id) ? Number(into) : row)) as Pair)
  );
}
