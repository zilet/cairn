// Request-scoped memoization for the pure deterministic reads one request asks for
// over and over with the same arguments. A single Today open used to rebuild the same
// profile row thousands of times, the same day's HR model hundreds of times, and the
// same day's harm evidence hundreds of times, because every engine (the run plan, the
// race ladder, the agenda, the program state) re-derives its inputs on its own.
//
// The memo lives in the brain snapshot scope (src/brain/snapshot.ts) that server.ts
// opens around every /api and /mcp request — plus a few seconds' window that lets the
// requests one screen fires together reuse each other's reads (see SHARE_MS) — and
// outside a scope (the scheduler, the tests, a script) every call computes, exactly
// as before.
//
// An entry is served only while it is provably the same answer a recompute would give:
//   • the SQLite connection's total_changes() odometer has not moved since the entry
//     was read. There is one connection in the process and node:sqlite is synchronous,
//     so an unmoved odometer means not one row was inserted, updated or deleted — by
//     this request, a scheduler tick, or anything else — since the value was computed.
//     The odometer is read BEFORE the compute, so a read that itself writes is never
//     served from the memo afterwards;
//   • no ROLLBACK has run on the connection since (sqliteRollbackCount, db.ts). The
//     odometer counts rows a rollback undoes and never goes back down, so a value
//     read after a write inside a savepoint that is then rolled back (an exercise row
//     findOrCreateExercise made for a Garmin import that later threw) would otherwise
//     survive naming rows that no longer exist;
//   • the request's device zone is the one it was read under;
//   • it is younger than MAX_AGE_MS, so work an in-scope background job does long
//     after the request (it inherits the async context) reads its own clock;
//   • a value whose compute consulted a RE-ENTRANCY GUARD (the race ladder's walk, run
//     compliance composing its prescription) — directly, or through a memo it hit — is
//     served only under the same guard state, because those reads deliberately answer
//     differently when asked from inside themselves.
//
// ACROSS WRITES. "Nothing at all was written" is far stricter than "nothing this value was
// read from was written": one check-in used to throw away a year of lift history that never
// looked at check-ins, and a Today opened after any save paid for all of it again. A read
// named in OUTLIVES_WRITES is also kept in `remembered` beside the SELECTs it ran
// (src/readTracking.ts), and served — in this request or a later one — until one of THOSE
// answers something else, the zone or (for a read that asked) the day changes, or a rollback, a
// schema change or another process touches the file. Name a read there only when it is a pure
// function of its key, the database and the calendar day: no clock finer than the day, no
// steer, no module state the tracking does not name, no value handed in that the key only
// half names. test/rememberedReads.test.js recomputes
// every remembered answer the Today screen serves and fails on the first that differs.
//
// Every hit hands back a copy (`copy`), so a caller that mutates what it was given can
// never change what the next caller reads.
import type { StatementSync } from "node:sqlite";
import { db, sqliteRollbackCount } from "../db.js";
import { activeSnapshotMemos, runWithFreshBrainSnapshot } from "../brain/snapshot.js";
import {
  noticeOutsideWrites,
  readTrackingActive,
  recordReads,
  replayReads,
  trackedTotalChanges,
  type ReadRecord,
} from "../readTracking.js";
import { activeTimeZone } from "../tz.js";
import { raceLadderWalkGuard, weekAheadGuard } from "./race-ladder-hook.js";
import { runDaySteerKey } from "./run-day-steer.js";
import { readsStillHold } from "./shared.js";
import { registerTrainingCacheClear } from "./training-cache.js";

const MAX_AGE_MS = 60_000;

type MemoEntry = {
  gen: number;
  rollbacks: number;
  tz: string | undefined;
  at: number;
  guard: string | null;
  /** Which guards it consulted, one bit each. */
  consulted: number;
  value: unknown;
  /** What it was read from: a read that hits this one depends on all of it. */
  reads: ReadRecord;
};

/**
 * The reads kept across writes, by name (the key up to its first ':'). See ACROSS WRITES
 * above for what a read must be to be listed.
 */
const OUTLIVES_WRITES: ReadonlySet<string> = new Set([
  // The log, lift by lift and session by session.
  "lift_strength", "lift_set_rows", "lift_strength_plan", "lift_way_notes", "lift_trips", "lift_bodyweight", "lift_recovery_week", "lift_goals",
  "exercise_catalog", "resolve_exercise_name", "dose_exercise_identity", "progress",
  "grade_reps_lift", "recent_working_weight", "recent_working_seconds", "recent_movement_response",
  "recovery_session_dose", "stored_doses", "dosed_outcomes", "exercise_input", "strength_objective_history", "session_lifts", "session_day_candidates", "open_session",
  // The plan and the week it is laid over.
  "plan_day_progression", "plan_day_candidates", "plan_day_dates", "recent_session_anchors", "this_week_plan_day_map",
  "strength_schedule", "strength_schedule_read", "lift_dates_between", "strength_objective_carry_inputs",
  "program_block", "training_stance", "recovery_week_ledger", "cross_training_days", "program_balance", "volume_restore_rows", "applied_plan_changes",
  // Running and every other sport.
  "endurance_schedule", "endurance_goal", "race_candidates", "build_levers", "race_ladder_peak",
  "run_length_bars", "week_run_harm", "stretch_run_days", "demonstrated_run_capacity", "pre_race_run_capacity",
  "run_compliance", "run_compliance_actuals", "weekly_run_plan", "weekly_km", "weekly_tonnage",
  "weekly_non_tonnage", "weekly_endurance_dose", "week_training_load", "recent_endurance_impacts", "muscle_residual", "longest_run_novelty",
  "hr_model", "endurance_strain_signal",
  // Mornings and what they cost.
  "first_training_instant", "watch_wake_reading", "harm_evidence", "harm_verdict", "recovery_summary",
  "garmin_coach_summary",
  // The states built over all of it.
  "program_state", "run_week_state", "strength_capability", "unit_plateau_ladder", "today_set_quality", "strength_line_day",
  "whole_person_trajectory", "current_underfueling", "expenditure", "goal_check", "what_works_for_you_raw",
  "completed_intake_range", "day_energy_week", "canonical_bodyweight_series",
  // The ledger, the labs, the person.
  "brain_decision", "list_brain_decisions", "seat_opinions", "marker_alias", "marker_history", "prioritize_markers",
  "comparable_lift_dates", "logged_session_day", "week_run_closures", "day_pick_evidence", "adaptive_plan_day", "today_strength_line",
  "body_fat_estimate", "recovery_refusal_standing", "flexible_training_agenda", "hard_cross_training_days", "usual_easy_run",
  "planned_activities", "recent_sessions", "read_adherence_model", "coaching_focus",
  "nutrition_relevant_directives", "health_focus", "food_care_facts", "steady_rungs_only", "cardiovascular_risk", "profile", "settings",
]);

function outlivesWrites(key: string): boolean {
  const colon = key.indexOf(":");
  return OUTLIVES_WRITES.has(colon < 0 ? key : key.slice(0, colon));
}

type ReentrancyGuard = () => { active: boolean; reads: number };
const guards: ReentrancyGuard[] = [raceLadderWalkGuard, weekAheadGuard];
// Guard reads replayed, guard by guard, by hits on guard-dependent values, so an enclosing
// compute that hit one is itself recorded as dependent on the same guards.
const replayedGuardReads: number[] = [];

/** A module with a re-entrancy guard registers it here (see the header). */
export function registerMemoGuard(guard: ReentrancyGuard): void {
  guards.push(guard);
}

function guardReads(): number[] {
  return guards.map((guard, i) => guard().reads + (replayedGuardReads[i] ?? 0));
}

function consultedSince(before: number[]): number {
  let consulted = 0;
  guardReads().forEach((reads, i) => {
    if (reads !== (before[i] ?? 0)) consulted |= 1 << i;
  });
  return consulted;
}

function replayGuards(consulted: number): void {
  for (let i = 0; consulted >>> i; i++) if (consulted & (1 << i)) replayedGuardReads[i] = (replayedGuardReads[i] ?? 0) + 1;
}

/** The guard states a compute answered under, "-" for each guard it never asked. */
function maskedGuards(state: string, consulted: number): string {
  return state.replace(/./g, (active, i: number) => (consulted & (1 << i) ? active : "-"));
}

/** For a cache of its own (kept-read.ts): `compute`, with the guards it consulted. */
export function recordGuards<T>(compute: () => T): { result: T; guard: { consulted: number; state: string } | null } {
  const before = guardReads();
  const state = guardState();
  const result = compute();
  const consulted = consultedSince(before);
  if (!consulted) return { result, guard: null };
  return { result, guard: { consulted, state: maskedGuards(state, consulted) } };
}

/**
 * Whether a value recorded under `guard` may be served now; serving it consults the same
 * guards. One computed with none of them active is the whole answer and serves anywhere; one
 * computed inside a pass serves only that pass.
 */
export function guardsStillHold(guard: { consulted: number; state: string } | null | undefined): boolean {
  if (!guard) return true;
  if (guard.state.includes("1") && maskedGuards(guardState(), guard.consulted) !== guard.state) return false;
  replayGuards(guard.consulted);
  return true;
}

function guardState(): string {
  let state = "";
  for (const guard of guards) state += guard().active ? "1" : "0";
  return state;
}

let changesStatement: StatementSync | null = null;
// Row changes made inside memoNeutralWrite — subtracted from the odometer (see there).
let neutralChanges = 0;

function totalChanges(): number | null {
  const tracked = trackedTotalChanges();
  if (tracked !== null) return tracked;
  try {
    changesStatement ??= db.prepare(`SELECT total_changes() AS n`) as unknown as StatementSync;
    const n = (changesStatement.get() as { n?: unknown } | undefined)?.n;
    return typeof n === "number" ? n : typeof n === "bigint" ? Number(n) : null;
  } catch {
    changesStatement = null;
    return null;
  }
}

/** Rows written on the connection so far (bookkeeping aside); null when it cannot be read. */
export function writeOdometer(): number | null {
  const n = totalChanges();
  return n == null ? null : n - neutralChanges;
}

/**
 * Run a bookkeeping write that no request-memoized read can see — today exactly two:
 * the coach context stamping `memory.last_referenced_at` on the rows it surfaced
 * (memory.ts), and the week-ahead card queueing its refresh job's `agent_jobs` row
 * (chat.ts createWeekAheadAgentJob). Every row it changes (its triggers included) is
 * left off the odometer, so such a write, landing midway through a Today open, does
 * not throw away every read memoized before it. A write that ANY requestMemo'd read
 * could consult must never run through here.
 */
export function memoNeutralWrite<T>(write: () => T): T {
  const before = totalChanges();
  try {
    return write();
  } finally {
    const after = totalChanges();
    if (before != null && after != null) neutralChanges += after - before;
  }
}

function entryIsFresh(entry: MemoEntry, gen: number, rollbacks: number, tz: string | undefined, now: number): boolean {
  return entry.gen === gen && entry.rollbacks === rollbacks && entry.tz === tz && now - entry.at < MAX_AGE_MS;
}

/**
 * `compute()` once per request for `key` while nothing has been written, handing every
 * caller its own `copy` of the value. `key` must name every argument the read depends on.
 */
export function requestMemo<T>(key: string, compute: () => T, copy: (value: T) => T): T {
  const memos = activeSnapshotMemos();
  if (!memos) return compute();
  noticeOutsideWritesIn(memos);
  const gen = writeOdometer();
  if (gen == null) return compute();
  const rollbacks = sqliteRollbackCount();
  const tz = activeTimeZone();
  const now = Date.now();
  // The common case first, before any per-call allocation: a guard-independent value
  // lives under the key itself. (The guards are plain reads of module state, so asking
  // for their state only after this lookup changes nothing.)
  const plain = memos.get(key) as MemoEntry | undefined;
  if (plain !== undefined && plain.guard === null && entryIsFresh(plain, gen, rollbacks, tz, now)) {
    replayReads(plain.reads);
    return copy(plain.value as T);
  }
  // A guard-dependent value lives under the key plus the guard state it was computed
  // in, so the two states never evict each other.
  const state = guardState();
  const guardedKey = `${key}\u0001${state}`;
  const guarded = memos.get(guardedKey) as MemoEntry | undefined;
  if (guarded !== undefined && entryIsFresh(guarded, gen, rollbacks, tz, now) && guarded.guard === state) {
    replayGuards(guarded.consulted);
    replayReads(guarded.reads);
    return copy(guarded.value as T);
  }
  // Not held by this request yet: the last few seconds' requests may already have read it.
  // A steered Brief read (run-day-steer.ts) answers from its own fresh scope only.
  const shareable = runDaySteerKey() === "" && !auditing;
  const recent = shareable ? recentEntry(key, guardedKey, state, gen, rollbacks, tz, now) : undefined;
  if (recent !== undefined) {
    memos.set(recent.guard === null ? key : guardedKey, recent);
    replayGuards(recent.consulted);
    replayReads(recent.reads);
    return copy(recent.value as T);
  }
  const outlives = shareable && readTrackingActive() && outlivesWrites(key);
  if (outlives) {
    const kept = rememberedEntry(key, guardedKey, state, tz);
    if (kept !== undefined) {
      if (auditRemembered) auditRemembered(key, kept.value, () => recomputeForAudit(compute));
      // As good as read now: the rest of this request treats it as its own.
      const entry: MemoEntry = { ...kept, gen, rollbacks, at: now };
      memos.set(kept.guard === null ? key : guardedKey, entry);
      replayGuards(kept.consulted);
      replayReads(kept.reads);
      return copy(kept.value as T);
    }
  }
  countCompute(memos, key, plain !== undefined || guarded !== undefined);
  const readsBefore = guardReads();
  const { value, reads } = recordReads(compute);
  const consulted = consultedSince(readsBefore);
  const guard = consulted ? state : null;
  const entry: MemoEntry = { gen, rollbacks, tz, at: now, guard, consulted, value, reads };
  memos.set(guard === null ? key : guardedKey, entry);
  if (outlives) remember(guard === null ? key : guardedKey, entry);
  if (shareable) share(guard === null ? key : guardedKey, entry);
  return copy(value);
}

// ACROSS REQUESTS, for a few seconds. The Brief's early fetch (index.html) fires
// /today-read, /daily-session/preview and /today together, and node runs them one after
// another, each in its own scope — so each rebuilt the same harm ledger, HR models and
// program state the one before it had just read, and the athlete waited for all three.
// An entry is exactly as valid in the next request as later in its own (the odometer,
// the rollback count, the zone and the guard state are the whole proof), so the latest
// write generation's entries are kept here and a scope that misses may take one. Kept
// tighter than an in-request hit: younger than SHARE_MS, never from a clock that went
// backwards, and never across a quarter-hour boundary (every zone's midnight is one), so
// a read that frames "today" off the clock is never handed yesterday's. Only scoped
// requests share (outside a scope nothing is memoized at all), and never a steered
// Brief read: its fresh scope hears a steer no key names, so it neither takes nor gives.
const SHARE_MS = 5_000;
const SHARE_BUCKET_MS = 15 * 60_000;
const recentEntries = new Map<string, MemoEntry>();
let recentGen = -1;
let recentRollbacks = -1;
let recentTimer: ReturnType<typeof setTimeout> | null = null;
registerTrainingCacheClear(() => recentEntries.clear());

function sharedIsFresh(entry: MemoEntry, gen: number, rollbacks: number, tz: string | undefined, now: number): boolean {
  return (
    entryIsFresh(entry, gen, rollbacks, tz, now) &&
    now >= entry.at &&
    now - entry.at < SHARE_MS &&
    Math.floor(entry.at / SHARE_BUCKET_MS) === Math.floor(now / SHARE_BUCKET_MS)
  );
}

function recentEntry(
  key: string,
  guardedKey: string,
  state: string,
  gen: number,
  rollbacks: number,
  tz: string | undefined,
  now: number
): MemoEntry | undefined {
  const plain = recentEntries.get(key);
  if (plain !== undefined && plain.guard === null && sharedIsFresh(plain, gen, rollbacks, tz, now)) return plain;
  const guarded = recentEntries.get(guardedKey);
  if (guarded !== undefined && guarded.guard === state && sharedIsFresh(guarded, gen, rollbacks, tz, now))
    return guarded;
  return undefined;
}

// Keep only the newest write generation: an entry from an older one can never be served.
function share(slot: string, entry: MemoEntry): void {
  if (entry.gen !== recentGen || entry.rollbacks !== recentRollbacks) {
    if (entry.gen < recentGen || (entry.gen === recentGen && entry.rollbacks < recentRollbacks)) return;
    recentEntries.clear();
    recentGen = entry.gen;
    recentRollbacks = entry.rollbacks;
  }
  recentEntries.set(slot, entry);
  // Dropped once nothing could use them, so an idle process holds no request's reads.
  if (recentTimer === null) {
    recentTimer = setTimeout(() => {
      recentTimer = null;
      recentEntries.clear();
    }, SHARE_MS);
    recentTimer.unref?.();
  }
}

// ACROSS WRITES (see the header). Bounded by count and by rough size (a Pi's container has
// little to spare): past either, what no longer holds goes first, then the least recently used.
const REMEMBERED_MAX = 6_000;
const REMEMBERED_MAX_BYTES = 24 * 1024 * 1024;
type RememberedEntry = MemoEntry & { bytes: number };
const remembered = new Map<string, RememberedEntry>();
let rememberedBytes = 0;
// When each request scope last looked for writes made outside this process: once is enough for
// a request, while a job that inherited one works on for minutes.
const checkedScopes = new WeakMap<Map<string, unknown>, number>();
const LOOK_AGAIN_MS = 2_000;

/** Look for another process's writes: once per request, and on every ask outside one. */
export function noticeOutsideWritesIn(memos: Map<string, unknown> | null): void {
  if (memos) {
    const looked = checkedScopes.get(memos);
    const now = performance.now();
    if (looked !== undefined && now - looked < LOOK_AGAIN_MS) return;
    checkedScopes.set(memos, now);
  }
  noticeOutsideWrites();
}
registerTrainingCacheClear(() => {
  remembered.clear();
  rememberedBytes = 0;
});

function forget(slot: string): void {
  const entry = remembered.get(slot);
  if (entry === undefined) return;
  rememberedBytes -= entry.bytes;
  remembered.delete(slot);
}

/** About what a value takes on the heap: near enough to bound it by, cheap enough to ask. */
function roughBytes(value: unknown): number {
  if (typeof value === "string") return 16 + value.length;
  if (value === null || typeof value !== "object") return 8;
  let bytes = 48;
  if (Array.isArray(value)) for (const item of value) bytes += 8 + roughBytes(item);
  else if (value instanceof Map) for (const [key, item] of value) bytes += 32 + roughBytes(key) + roughBytes(item);
  else if (value instanceof Set) for (const item of value) bytes += 24 + roughBytes(item);
  else for (const key in value) bytes += 8 + roughBytes((value as Record<string, unknown>)[key]);
  return bytes;
}

const overBound = (share = 1): boolean =>
  remembered.size > REMEMBERED_MAX * share || rememberedBytes > REMEMBERED_MAX_BYTES * share;

// Down to nine tenths at once, so a full memo is not swept again at the very next read.
function makeRoom(): void {
  if (!overBound()) return;
  for (const [slot, entry] of remembered) if (!readsStillHold(entry.reads)) forget(slot);
  for (const slot of remembered.keys()) {
    if (!overBound(0.9)) return;
    forget(slot);
  }
}

/** What is remembered across writes now, for diagnostics and the bound's own test. */
export function rememberedSize(): { entries: number; bytes: number } {
  return { entries: remembered.size, bytes: rememberedBytes };
}

function rememberedEntry(
  key: string,
  guardedKey: string,
  state: string,
  tz: string | undefined
): MemoEntry | undefined {
  for (const slot of [key, guardedKey]) {
    const entry = remembered.get(slot);
    if (entry === undefined || entry.guard !== (slot === key ? null : state)) continue;
    if (entry.tz === tz && readsStillHold(entry.reads)) {
      remembered.delete(slot);
      remembered.set(slot, entry); // the newest use goes last
      return entry;
    }
    forget(slot);
  }
  return undefined;
}

function remember(slot: string, entry: MemoEntry): void {
  forget(slot);
  // Written to while it was being read (or it read something no table names): not worth keeping.
  if (!readsStillHold(entry.reads)) return;
  const bytes = 400 + 2 * slot.length + roughBytes(entry.value); // the entry, its record and its key
  // One answer that would crowd out most of the rest is not kept.
  if (bytes > REMEMBERED_MAX_BYTES / 4) return;
  remembered.set(slot, { ...entry, bytes });
  rememberedBytes += bytes;
  makeRoom();
}

type RememberedAudit = (key: string, kept: unknown, recompute: () => unknown) => void;
let auditRemembered: RememberedAudit | null = null;
let auditing = false;

function recomputeForAudit<T>(compute: () => T): T {
  auditing = true;
  try {
    return runWithFreshBrainSnapshot(compute);
  } finally {
    auditing = false;
  }
}

/** Test hook: called for every remembered answer served, with a way to compute it afresh. */
export function auditRememberedReads(audit: RememberedAudit | null): void {
  auditRemembered = audit;
}

// How many times each read was COMPUTED inside one scope (a hit is not counted), keyed
// by the read's name — the key up to its first ':' — and how many of those computes
// replaced an entry a write had made stale. One counter per compute, never per hit.
type MemoComputeStats = { computes: Map<string, number>; stale: number };
const scopeStats = new WeakMap<Map<string, unknown>, MemoComputeStats>();

function countCompute(memos: Map<string, unknown>, key: string, stale: boolean): void {
  let stats = scopeStats.get(memos);
  if (!stats) scopeStats.set(memos, (stats = { computes: new Map(), stale: 0 }));
  const colon = key.indexOf(":");
  const name = colon < 0 ? key : key.slice(0, colon);
  stats.computes.set(name, (stats.computes.get(name) ?? 0) + 1);
  if (stale) stats.stale++;
}

/**
 * The active scope's compute counts (see countCompute), or null outside a scope. For the
 * guard tests that pin how often a request recomputes its hot reads.
 */
export function activeRequestMemoStats(): { computes: Record<string, number>; stale: number } | null {
  const memos = activeSnapshotMemos();
  if (!memos) return null;
  const stats = scopeStats.get(memos);
  return { computes: Object.fromEntries(stats?.computes ?? []), stale: stats?.stale ?? 0 };
}

/**
 * Copy for a value that is a flat row (primitives only) or null. A row node:sqlite
 * returns has a null prototype, and its copy keeps it.
 */
export function copyFlat<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  return (
    Object.getPrototypeOf(value) === null ? Object.assign(Object.create(null), value) : { ...(value as object) }
  ) as T;
}

/** Copy for an array of flat rows. */
export function copyRows<T>(value: T): T {
  return Array.isArray(value) ? (value.map((row) => copyFlat(row)) as T) : value;
}

/**
 * Copy for any structured-cloneable value — the same result structuredClone gives
 * (shared and cyclic references preserved, Maps/Sets/Dates rebuilt), walked directly
 * for the plain objects and arrays these reads return, which is several times cheaper
 * than structuredClone's serialize-and-revive on a hot memo hit. Anything else
 * (a typed array, a class instance) is handed to structuredClone itself.
 */
export function copyDeep<T>(value: T): T {
  return value && typeof value === "object" ? (cloneValue(value, new Map()) as T) : value;
}

function cloneValue(value: unknown, seen: Map<object, unknown>): unknown {
  if (value === null || typeof value !== "object") return value;
  const known = seen.get(value);
  if (known !== undefined) return known;
  if (Array.isArray(value)) {
    const out: unknown[] = new Array(value.length);
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) if (i in value) out[i] = cloneValue(value[i], seen);
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    const out: Record<string, unknown> = proto === null ? Object.create(null) : {};
    seen.set(value, out);
    for (const key of Object.keys(value)) {
      const copied = cloneValue((value as Record<string, unknown>)[key], seen);
      // An own "__proto__" key (JSON.parse makes them) must stay a key, not a prototype.
      if (key === "__proto__")
        Object.defineProperty(out, key, { value: copied, enumerable: true, writable: true, configurable: true });
      else out[key] = copied;
    }
    return out;
  }
  if (value instanceof Map) {
    const out = new Map();
    seen.set(value, out);
    for (const [k, v] of value) out.set(cloneValue(k, seen), cloneValue(v, seen));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set();
    seen.set(value, out);
    for (const v of value) out.add(cloneValue(v, seen));
    return out;
  }
  if (value instanceof Date) {
    const out = new Date(value.getTime());
    seen.set(value, out);
    return out;
  }
  const out = structuredClone(value);
  seen.set(value, out);
  return out;
}

/**
 * A memo key for structured arguments: plain objects, arrays and primitives only.
 * Every value is tagged by type (a string can never pass for `undefined`, NaN or an
 * infinity, which JSON would otherwise fold into null), and anything else — a Map, a
 * Date, a class instance, a function — returns null: the caller then computes without
 * the memo rather than risk two different inputs sharing a key.
 */
export function memoKey(value: unknown): string | null {
  try {
    return JSON.stringify(value, function (this: Record<string, unknown>, key: string) {
      // The holder's own value, before any toJSON() has rewritten it.
      const raw = this[key];
      if (raw === undefined) return "u";
      if (raw === null) return null;
      switch (typeof raw) {
        case "string":
          return `s${raw}`;
        case "number":
          return Number.isFinite(raw) ? raw : `n${raw}`;
        case "boolean":
          return raw;
        case "object": {
          if (Array.isArray(raw)) return raw;
          const proto = Object.getPrototypeOf(raw);
          if (proto === Object.prototype || proto === null) return raw;
          throw new Error("unkeyable");
        }
        default:
          throw new Error("unkeyable");
      }
    });
  } catch {
    return null;
  }
}
