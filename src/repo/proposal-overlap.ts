// Do two training drafts say the same thing, or fight over the same lifts?
//
// A team that keeps reading the same person keeps having the same good idea. Written down again
// it is a reaffirmation, not a new question; and a draft about other lifts replaces nothing.
import { normalizedExerciseKey, resolveExerciseName } from "./exercise-canon.js";
import { loadIncrement } from "./load-grid.js";
import { proposalPremise, type PremiseItem, type PremiseValues } from "./proposal-premise.js";

const FIELDS = ["sets", "rep_low", "rep_high", "target_weight", "target_seconds"] as const;
// How far two askings of one idea may differ and still be the same ask. A load must be less
// than one increment of that lift away: a whole step apart is a different ask.
const SAME_WITHIN: Record<Exclude<(typeof FIELDS)[number], "target_weight">, number> = {
  sets: 0,
  rep_low: 1,
  rep_high: 2,
  target_seconds: 10,
};

function liftKey(name: unknown): string {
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

const num = (value: unknown): number | null =>
  value == null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);

interface Ask {
  key: string;
  exercise: string;
  before: PremiseValues | null;
  after: Partial<Record<(typeof FIELDS)[number], number | null>>;
}

function asks(parsed: any): Ask[] | null {
  const items = proposalPremise(parsed)?.items ?? null;
  if (!items || !Array.isArray(parsed?.changes) || Array.isArray(parsed?.days)) return null;
  return parsed.changes.map((change: any, index: number) => {
    const item: PremiseItem | undefined = items[index];
    const exercise = String(change?.swap?.to ?? change?.exercise ?? "");
    const removes = change?.remove === true || num(change?.sets) === 0;
    const op = change?.swap ? `swap:${liftKey(change.swap.from)}` : removes ? "remove" : "set";
    const after: Ask["after"] = {};
    for (const field of FIELDS) {
      const asked = num(change?.[field]);
      // Restating what the slot already held asks for nothing.
      if (!removes && asked != null && asked !== (item?.before?.[field] ?? null)) after[field] = asked;
    }
    return {
      key: `${Number(change?.day_number)}:${op}:${liftKey(exercise)}`,
      exercise,
      before: item?.before ?? null,
      after,
    };
  });
}

/** The same lifts, the same kind of change, the same direction, less than a step apart. */
export function sameTrainingAsk(a: any, b: any): boolean {
  const left = asks(a);
  const right = asks(b);
  if (!left?.length || left.length !== right?.length) return false;
  return left.every((one) => {
    const matches = right.filter((other) => other.key === one.key);
    if (matches.length !== 1) return false;
    const other = matches[0];
    return FIELDS.every((field) => {
      const x = one.after[field];
      const y = other.after[field];
      if (x == null || y == null) return x == null && y == null;
      const from = one.before?.[field] ?? 0;
      if (Math.sign(x - from) !== Math.sign(y - (other.before?.[field] ?? 0))) return false;
      const gap = Math.abs(x - y);
      return field === "target_weight" ? gap < loadIncrement(one.exercise, null) : gap <= SAME_WITHIN[field];
    });
  });
}

function lifts(parsed: any): Set<string> {
  const out = new Set<string>();
  for (const change of Array.isArray(parsed?.changes) ? parsed.changes : [])
    for (const name of [change?.exercise, change?.swap?.from, change?.swap?.to])
      if (liftKey(name)) out.add(liftKey(name));
  return out;
}

/** A newer draft speaks to the same lifts. A restructure speaks to every lift. */
export function trainingAsksOverlap(a: any, b: any): boolean {
  if (Array.isArray(a?.days) || Array.isArray(b?.days)) return true;
  const left = lifts(a);
  const right = lifts(b);
  // A payload that names nothing readable is never taken as "about something else".
  if (!left.size || !right.size) return true;
  return [...left].some((key) => right.has(key));
}
