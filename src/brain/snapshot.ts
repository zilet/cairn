import { AsyncLocalStorage } from "node:async_hooks";
import { settleDayReadChecks } from "../repo/day-read-owed.js";
import { type OwnScope, noteScopedRead, noticeOutsideWrites, recordReads, reuseAnswersWhile } from "../readTracking.js";

type SignalKey = string;

interface BrainSnapshotScope {
  values: Map<SignalKey, unknown>;
  computes: Map<SignalKey, number>;
  /** Request-scoped read memos (src/repo/request-memo.ts), each stamped with what it was read under. */
  memos: Map<string, unknown>;
}

const als = new AsyncLocalStorage<BrainSnapshotScope>();
reuseAnswersWhile(() => als.getStore() !== undefined);

function createScope(): BrainSnapshotScope {
  noticeOutsideWrites();
  return { values: new Map(), computes: new Map(), memos: new Map() };
}

export function runWithBrainSnapshot<T>(fn: () => T): T {
  const existing = als.getStore();
  if (existing) return fn();
  settleDayReadChecks(); // nothing kept may be served over a check still owed
  return als.run(createScope(), fn);
}

// A NEW scope for `fn`, even inside an existing one. For a computation whose inputs
// differ from the surrounding request's (a steered Brief read — see run-day-steer.ts),
// so none of its memoized signals leak out into, or in from, the canonical read.
// It sees each of its signals being built, so what it answers can be watched as a whole. (An
// async `fn` is not one read: what follows its first await belongs to nobody's record.)
export function runWithFreshBrainSnapshot<T>(fn: () => T, own: OwnScope = {}): T {
  return recordReads(() => als.run(createScope(), fn), own).value;
}

/** A scope to come back to: work cut into steps, each run inside it, shares its signals. */
export function openBrainSnapshot(): <T>(step: () => T) => T {
  settleDayReadChecks();
  const scope = createScope();
  return (step) => als.run(scope, step);
}

export function brainSignal<T>(key: SignalKey, compute: () => T): T {
  const scope = als.getStore();
  if (!scope) return compute();
  noteScopedRead();
  if (scope.values.has(key)) return scope.values.get(key) as T;
  scope.computes.set(key, (scope.computes.get(key) ?? 0) + 1);
  const value = compute();
  scope.values.set(key, value);
  return value;
}

/** The active scope's read-memo map, or null outside any snapshot (no memoization then). */
export function activeSnapshotMemos(): Map<string, unknown> | null {
  return als.getStore()?.memos ?? null;
}

export function invalidateBrainSnapshot(key?: SignalKey): void {
  const scope = als.getStore();
  if (!scope) return;
  if (!key) {
    scope.values.clear();
    return;
  }
  for (const existing of [...scope.values.keys()]) {
    if (existing === key || existing.startsWith(`${key}:`)) scope.values.delete(existing);
  }
}

export function activeBrainSnapshotStats(): { active: boolean; computes: Record<string, number>; keys: string[] } {
  const scope = als.getStore();
  if (!scope) return { active: false, computes: {}, keys: [] };
  return {
    active: true,
    computes: Object.fromEntries(scope.computes.entries()),
    keys: [...scope.values.keys()].sort(),
  };
}
