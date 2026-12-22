// ============================================================================
// bodyweight-progress.ts — where a person stands on a bodyweight ladder, and which way the
// log says to move. Read-only: domain/brain/unit-plateau-change.ts makes the change.
//
// IN FORCE ONLY for someone with no external load at all (`climbsByRung`): unstated
// equipment and a gym never reach any of this.
//
// THE RULE, per plan lift that is a rung (bodyweight-ladder.ts), over the comparable
// sessions logged since the slot was last written:
//   - UP: every prescribed set at the top of the range in RUNG_SESSIONS sessions running.
//     The existing one-time rep-range move comes first (progression.ts writes it); the rung
//     follows once that is spent, does not apply, or has not come after
//     RANGE_MOVE_PATIENCE capped sessions.
//   - BACK: the best set under the rung's floor in RUNG_SESSIONS sessions running.
//   - Pain, an injury or a plan adaptation on the lift or the next rung stops the way up,
//     never the way back.
//   - THEIR YES (`needs_yes`): a riskier rung, or a step up in an area a stated movement
//     consideration names, waits as one question in every lead mode. The consideration
//     holds no load and reduces nothing; it only says who decides.
//   - Someone kept to steady rungs (steadiness.ts) is never offered an unsteady one: the
//     way up ends at the last steady rung, which goes on with reps, tempo and pauses.
//   - An Undo or a no answers for that rung for the block (or NO_BLOCK_RUNG_DAYS without
//     one), and a rung stepped back from waits RUNG_RETRY_DAYS before it is tried again.
//   - Never two writes to the slot in one calendar week.
// ============================================================================
import { db } from "../db.js";
import { mondayOf } from "../lib/dates.js";
import {
  climbsByRung,
  type LadderPattern,
  type LadderRung,
  neighbourRung,
  offeredFreely,
  rungIndex,
  rungOf,
} from "./bodyweight-ladder.js";
import type { EquipmentCapability } from "./equipment-capability.js";
import { standingEquipment } from "./equipment.js";
import { resolveExerciseName } from "./exercise-canon.js";
import { sessionCountsTowardLiftTrajectory } from "./lift-comparability.js";
import { movedRepRangeFor, repRangeMoveSpent } from "./lift-response.js";
import { movementConsiderationsRead } from "./movement-considerations.js";
import { painAreaLoadsExercise } from "./pain-relevance.js";
import { getPlan } from "./plan.js";
import { sinceClause, slotAuthorship } from "./prescription-authorship.js";
import { addDaysISO, localDateISO } from "./shared.js";
import { steadyRungsOnly } from "./steadiness.js";
import { exposureLighterOnPurpose } from "./whole-person-trajectory.js";

/** Sessions in a row that must say the same thing before a rung moves, either way. */
export const RUNG_SESSIONS = 2;
/** Capped sessions after which a rep-range move that never came stops holding the ladder. */
export const RANGE_MOVE_PATIENCE = 4;
/** With no block running, how long a "no" to a rung stands. */
export const NO_BLOCK_RUNG_DAYS = 42;
/** A rung stepped back from is not tried again inside this many days. */
export const RUNG_RETRY_DAYS = 21;
/** A rung trained inside this many days is where the person is. */
const CURRENT_RUNG_DAYS = 42;

/** The movement unit each ladder's rungs share (strength-capability.ts keys). */
const LADDER_UNIT: Readonly<Record<LadderPattern, string>> = {
  "horizontal-push": "horizontal-push:flat",
  "vertical-push": "vertical-push",
  squat: "squat",
  hinge: "hinge",
  "horizontal-pull": "horizontal-pull",
  "vertical-pull": "vertical-pull",
};

/** What this lift's ladder is, when a ladder is what moves it. Null for everyone with weight to add. */
export function ladderRungInForce(
  name: string,
  asOf: string = localDateISO()
): { rung: LadderRung; unit_key: string; capability: EquipmentCapability } | null {
  // The name first: almost every lift is not a rung, and then nothing else is read.
  const rung = rungOf(name);
  if (!rung) return null;
  const capability = standingEquipment(asOf);
  return climbsByRung(capability) ? { rung, unit_key: LADDER_UNIT[rung.pattern], capability } : null;
}

/** The unit key alone (strength-capability.ts asks per logged lift). */
export function ladderUnitKey(name: string): string | null {
  return ladderRungInForce(name)?.unit_key ?? null;
}

// Every word that sets this rung apart is in what they said. Short of that, it is asked.
const PLAIN_RUNG_WORDS = new Set(["bodyweight", "push", "pull", "up", "squat", "split", "curl", "single", "leg"]);
function namesRung(words: string, rung: string): boolean {
  const said = words.toLowerCase();
  const own = rung
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w && !PLAIN_RUNG_WORDS.has(w));
  return own.length > 0 && own.every((w) => new RegExp(`\\b${w}`).test(said));
}

/**
 * The rungs a draft would bring in that nobody may add on this person's behalf: a riskier
 * one, or an unsteady one for someone kept to steady rungs. Empty for everyone with weight
 * to add. What is already on the plan is theirs, and so is a rung `words` (what they asked
 * for) names: "harder push work" is not a yes to an archer push-up, "archer push-ups" is.
 * A read that fails names none.
 */
export function riskyRungsBrought(parsed: any, words = ""): string[] {
  try {
    const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
    const names = [
      ...list(parsed?.changes).map((c) => c?.swap?.to ?? c?.exercise),
      ...list(parsed?.days).flatMap((d) => list(d?.items).map((i) => i?.exercise)),
    ]
      .map((n) => rungOf(String(n ?? "")))
      .filter((r): r is LadderRung => r != null && (r.needs_yes || r.unsteady));
    if (!names.length || !climbsByRung(standingEquipment())) return [];
    const steady = steadyRungsOnly();
    const planned = new Set(
      (getPlan() as any[]).flatMap((day) => list(day?.items).map((item) => rungOf(String(item?.exercise ?? ""))))
    );
    const brought = names.filter(
      (r) => !planned.has(r) && !offeredFreely(r.name, { steady }) && !namesRung(words, r.name)
    );
    return [...new Set(brought.map((r) => r.name))];
  } catch {
    return [];
  }
}

/** The rung this person trained last in a pattern, else the one on their plan. */
export function currentRung(pattern: LadderPattern, asOf: string = localDateISO()): LadderRung | null {
  const rows = db
    .prepare(
      `SELECT e.name AS name, MAX(s.date) AS date FROM logged_sets ls
         JOIN sessions s ON s.id = ls.session_id JOIN exercises e ON e.id = ls.exercise_id
        WHERE s.date BETWEEN ? AND ? GROUP BY e.id ORDER BY date DESC, MAX(ls.id) DESC`
    )
    .all(addDaysISO(asOf, -CURRENT_RUNG_DAYS) ?? asOf, asOf) as Array<{ name: string }>;
  for (const row of rows) {
    const r = rungOf(row.name);
    if (r?.pattern === pattern) return r;
  }
  for (const day of getPlan() as any[])
    for (const item of Array.isArray(day?.items) ? day.items : []) {
      const r = rungOf(String(item?.exercise ?? ""));
      if (r?.pattern === pattern) return r;
    }
  return null;
}

export type LadderStepCode =
  | "step"
  | "earning"
  | "range_first"
  | "top"
  | "on_plan"
  | "protected"
  | "constraint_note"
  | "declined"
  | "retry_wait"
  | "changed_this_week";

export interface LadderSlot {
  day_number: number;
  plan_item_id: number;
  sets: number | null;
  rep_low: number | null;
  rep_high: number | null;
  prescribed_at: string | null;
}

export interface LadderStep {
  unit_key: string;
  pattern: LadderPattern;
  lift: string;
  muscle_group: string | null;
  slots: LadderSlot[];
  from: LadderRung;
  direction: "up" | "back" | null;
  to: LadderRung | null;
  /** The reps `to` is written at. Null for a hold. */
  range: { rep_low: number; rep_high: number } | null;
  /** `step`: move it. Anything else says why it stays. */
  code: LadderStepCode;
  /** The first of the sessions the step stands on. */
  since: string | null;
  /** The step up is theirs to say yes to: why it asks, or null when it does not. */
  needs_yes: "rung" | "considered" | null;
}

/** What the ladder needs to remember about its own earlier changes. */
export interface LadderMemory {
  to_lift: string | null;
  answer: "open" | "yes" | "no";
  ladder: "up" | "back" | null;
  lift: string;
  block_id: number | null;
  created: string;
}

export interface LadderStepContext {
  rows: readonly LadderMemory[];
  touches: (name: string, group: string | null) => boolean;
  block_id: number | null;
}

interface RungSession {
  date: string;
  /** Reps (or seconds) of each unassisted set, best first. */
  values: number[];
}

// The rung's own comparable sessions since its slot was written, newest first. Its OWN
// exercise only: a rung never reads another rung's history.
function rungSessions(rung: LadderRung, exerciseId: number, stamp: string | null, asOf: string): RungSession[] {
  const since = sinceClause(slotAuthorship(stamp, null, asOf));
  const rows = db
    .prepare(
      `SELECT ls.session_id AS session_id, s.date AS date, ls.reps AS reps, ls.duration_sec AS seconds
         FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
        WHERE ls.exercise_id = ? AND s.date <= ? AND COALESCE(ls.weight, 0) >= 0 AND ${since.sql}
        ORDER BY s.date DESC, ls.session_id DESC`
    )
    .all(exerciseId, asOf, ...since.args) as any[];
  const sessions = new Map<number, RungSession>();
  for (const row of rows) {
    const value = Number(rung.measure === "seconds" ? row.seconds : row.reps);
    if (!(value > 0)) continue;
    const id = Number(row.session_id);
    if (!sessions.has(id)) sessions.set(id, { date: String(row.date).slice(0, 10), values: [] });
    sessions.get(id)!.values.push(value);
  }
  return [...sessions]
    .filter(([id]) => sessionCountsTowardLiftTrajectory(id) && !lighterOnPurpose(id, rung.name))
    .map(([, session]) => ({ ...session, values: session.values.sort((a, b) => b - a) }));
}

function lighterOnPurpose(sessionId: number, name: string): boolean {
  try {
    return exposureLighterOnPurpose(sessionId, name);
  } catch {
    return false;
  }
}

function considered(name: string, group: string | null): boolean {
  return (movementConsiderationsRead()?.items ?? []).some((item) =>
    painAreaLoadsExercise(`${item.label} ${item.detail ?? ""}`, { name, muscle_group: group })
  );
}

/**
 * Is this a rung the person has only just started: fewer than RUNG_SESSIONS comparable
 * sessions since its slot was last written? False for every lift no ladder moves.
 */
export function rungSettling(name: string, asOf: string = localDateISO()): boolean {
  const held = ladderRungInForce(name, asOf);
  if (!held) return false;
  const id = resolveExerciseName(name).exercise_id;
  if (id == null) return true;
  const row = db.prepare(`SELECT MAX(prescribed_at) AS stamp FROM plan_items WHERE exercise_id = ?`).get(Number(id)) as
    | { stamp: string | null }
    | undefined;
  return rungSessions(held.rung, Number(id), row?.stamp ?? null, asOf).length < RUNG_SESSIONS;
}

const num = (v: unknown): number | null => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

// A harder rung starts at its own range. An easier one they had already taken past its first
// range goes back to the range they left it at: fewer reps than they own is no way to build,
// and the smaller numbers would read as strength lost.
function rangeFor(to: LadderRung, toId: number | null, direction: "up" | "back", asOf: string): LadderStep["range"] {
  if (to.measure === "seconds") return null;
  const own = { rep_low: to.rep_low, rep_high: to.rep_high };
  const moved = direction === "back" ? movedRepRangeFor(own.rep_low, own.rep_high, { compound: true }) : null;
  if (!moved || toId == null) return own;
  const last = rungSessions(to, toId, null, asOf).slice(0, RUNG_SESSIONS);
  const owned = last.length === RUNG_SESSIONS && last.every((s) => s.values.every((v) => v >= moved.rep_low));
  return owned ? { rep_low: moved.rep_low, rep_high: moved.rep_high } : own;
}

function readStep(
  lift: string,
  group: string | null,
  slots: LadderSlot[],
  asOf: string,
  ctx: LadderStepContext
): LadderStep | null {
  const held = ladderRungInForce(lift, asOf);
  if (!held) return null;
  const { rung: from, unit_key, capability } = held;
  const base: LadderStep = {
    unit_key,
    pattern: from.pattern,
    lift,
    muscle_group: group,
    slots,
    from,
    direction: null,
    to: null,
    range: null,
    code: "earning",
    since: null,
    needs_yes: null,
  };
  const id = resolveExerciseName(lift).exercise_id;
  if (id == null) return base;
  const stamp =
    slots
      .map((s) => s.prescribed_at)
      .filter((s): s is string => !!s)
      .sort()
      .pop() ?? null;
  const sessions = rungSessions(from, Number(id), stamp, asOf);
  const latest = sessions.slice(0, RUNG_SESSIONS);
  if (latest.length < RUNG_SESSIONS) return base;

  const wantSets = Math.max(1, ...slots.map((s) => s.sets ?? 1));
  const top = from.measure === "seconds" ? from.rep_high : Math.max(...slots.map((s) => s.rep_high ?? from.rep_high));
  const capped = (s: RungSession) => s.values.length >= wantSets && s.values.slice(0, wantSets).every((v) => v >= top);
  const under = (s: RungSession) => from.step_back_under != null && s.values[0] < from.step_back_under;

  const direction = latest.every(capped) ? "up" : latest.every(under) ? "back" : null;
  if (!direction) return base;
  const to = neighbourRung(from, direction, capability, steadyRungsOnly(asOf));
  const step: LadderStep = { ...base, direction, to, since: latest[latest.length - 1].date };
  const say = (code: LadderStepCode): LadderStep => ({ ...step, code });
  if (!to) return say("top");
  const toId = resolveExerciseName(to.name).exercise_id;
  step.range = rangeFor(to, toId == null ? null : Number(toId), direction, asOf);

  if (slots.some((s) => (slotAuthorship(s.prescribed_at, null, asOf).since ?? "") >= mondayOf(asOf)))
    return say("changed_this_week");
  const planned = (getPlan() as any[]).flatMap((day) => (Array.isArray(day?.items) ? day.items : []));
  if (
    planned.some(
      (item) =>
        rungOf(String(item?.exercise ?? "")) === to || (toId != null && Number(item?.exercise_id) === Number(toId))
    )
  )
    return say("on_plan");

  const toward = (name: string | null) => name != null && rungOf(name) === to;
  const from42 = addDaysISO(asOf, -NO_BLOCK_RUNG_DAYS) ?? asOf;
  if (
    ctx.rows.some(
      (r) =>
        r.answer === "no" &&
        toward(r.to_lift) &&
        (ctx.block_id != null ? r.block_id === ctx.block_id : r.created >= from42)
    )
  )
    return say("declined");

  if (direction === "up") {
    if (ctx.touches(lift, group) || ctx.touches(to.name, group)) return say("protected");
    const retryFrom = addDaysISO(asOf, -RUNG_RETRY_DAYS) ?? asOf;
    if (
      ctx.rows.some((r) => r.answer === "yes" && r.ladder === "back" && r.created >= retryFrom && rungOf(r.lift) === to)
    )
      return say("retry_wait");
    // The one rep-range move comes before the rung (a hold moves by its seconds, not here).
    if (from.measure === "reps") {
      const low = slots[0].rep_low ?? from.rep_low;
      const high = slots[0].rep_high ?? from.rep_high;
      const moved = movedRepRangeFor(low, high, { compound: true });
      const running = sessions.findIndex((s) => !capped(s));
      const streak = running < 0 ? sessions.length : running;
      if (moved && streak < RANGE_MOVE_PATIENCE && !repRangeMoveSpent(lift, low, step.since, asOf))
        return say("range_first");
    }
    if (to.needs_yes || considered(to.name, group))
      return { ...step, code: "step", needs_yes: to.needs_yes ? "rung" : "considered" };
  }
  return say("step");
}

/**
 * Every rung on the plan and what the log says to do with it, in plan order. Empty for
 * anyone with weight to add. Throws when a read fails (the caller fails closed).
 */
export function bodyweightLadderSteps(asOf: string, ctx: LadderStepContext): LadderStep[] {
  if (!climbsByRung(standingEquipment(asOf))) return [];
  const lifts = new Map<string, { lift: string; group: string | null; slots: LadderSlot[]; constrained: boolean }>();
  const stamps = new Map(
    (db.prepare(`SELECT id, prescribed_at FROM plan_items`).all() as any[]).map((r) => [
      Number(r.id),
      r.prescribed_at == null ? null : String(r.prescribed_at),
    ])
  );
  for (const day of getPlan() as any[]) {
    for (const item of Array.isArray(day?.items) ? day.items : []) {
      const name = String(item?.exercise ?? "").trim();
      if (!name || String(item?.kind ?? "strength").toLowerCase() === "cardio" || !rungOf(name)) continue;
      const key = rungOf(name)!.name;
      const entry = lifts.get(key) ?? {
        lift: name,
        group: item.muscle_group == null ? null : String(item.muscle_group),
        slots: [],
        constrained: false,
      };
      entry.slots.push({
        day_number: Number(day.day_number),
        plan_item_id: Number(item.id),
        sets: num(item.sets),
        rep_low: num(item.rep_low),
        rep_high: num(item.rep_high),
        prescribed_at: stamps.get(Number(item.id)) ?? null,
      });
      if (String(item.constraint_note ?? "").trim()) entry.constrained = true;
      lifts.set(key, entry);
    }
  }
  const steps: LadderStep[] = [];
  for (const { lift, group, slots, constrained } of lifts.values()) {
    const step = readStep(lift, group, slots, asOf, ctx);
    if (!step) continue;
    const fenced = constrained && step.code === "step" && step.direction === "up";
    steps.push(fenced ? { ...step, code: "constraint_note" } : step);
  }
  return steps;
}

/**
 * Of the rungs one unit was trained on, did the person move UP to the newest one inside the
 * window? A harder rung starts at fewer reps, so its numbers alone would read as a slide.
 */
export function movedUpALadder(
  lifts: ReadonlyArray<{ name: string; first: string; last: string }>,
  since: string
): string | null {
  const rungs = lifts
    .map((l) => ({ ...l, rung: rungOf(l.name) }))
    .filter((l): l is typeof l & { rung: LadderRung } => l.rung != null && !!l.last);
  if (rungs.length < 2) return null;
  rungs.sort((a, b) => b.last.localeCompare(a.last) || b.first.localeCompare(a.first));
  const now = rungs[0];
  if (now.first < since) return null;
  const before = rungs.filter((l) => l !== now && l.first < now.first);
  return before.length && before.every((l) => rungIndex(l.rung) < rungIndex(now.rung)) ? now.name : null;
}
