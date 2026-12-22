/**
 * MOVE ONE LIFT OR ONE DAY. "I want squats on Monday, not Tuesday" asks for one small
 * thing, so the server does exactly that: the session that holds the lift trades weekdays
 * with the one it displaces (src/repo/lift-placement.ts), and every session, set and load
 * stays as written. A smaller lift that merely rides along on a day moves alone, its row
 * untouched but for the day it sits on. Nothing here asks an agent, and nothing rebuilds a
 * week.
 *
 * Recorded like every other thing the athlete says about their week (stated-input.ts): one
 * applied, reversible `training_structure` decision with their words, whose Undo acts only
 * while what it wrote is still what is stored.
 */
import { db } from "../../db.js";
import { mondayOf } from "../../lib/dates.js";
import { discardDailySession, getActiveDailySession, refreshPreparedDayForPlanChange } from "../../repo/adaptive-session.js";
import { recordDecision, saveBrainRollback } from "../../repo/brain-decisions.js";
import type { CrossTrainingRegion } from "../../repo/cross-training-day.js";
import { hardDaysOfWeek } from "../../repo/hard-days.js";
import { sameLiftName } from "../../repo/exercise-canon.js";
import { keyRunRelation } from "../../repo/key-run-proximity.js";
import type { LiftPlacement, PlacedSession, WeekPlacement } from "../../repo/lift-placement.js";
import { isCompoundLift } from "../../repo/movement-standing.js";
import {
  isHeavyLowerPlanDay,
  isHeavyPullPlanDay,
  type PlanDayCandidate,
  planDayCandidates,
  planDayLabel,
  statedKeyRunDows,
  thisWeekPlanDayMap,
} from "../../repo/plan-selection.js";
import { getLiftPlacement, getProfile, getStrengthSchedule, setProfile, WEEKDAY_NAMES } from "../../repo/profile.js";
import { addDaysISO, joinList, localDateISO } from "../../repo/shared.js";
import { usualLiftDows } from "../../repo/strength-schedule.js";
import { bumpTrainingDataVersion } from "../../repo/training-cache.js";
import { invalidateDayRead } from "../../repo/day-read-cache.js";
import { UNDO_UNAVAILABLE, UndoRefusal } from "../brain/undo-refusal.js";

export type LiftMoveScope = "standing" | "this_week" | "next_week";
export interface LiftMoveInput {
  /** The lift, or the session by its name; neither when they named only days. */
  what?: string | null;
  from?: number | null;
  to: number;
  scope?: LiftMoveScope;
  words?: unknown;
  today?: string;
}
export type LiftMoveResult =
  | { ok: true; sentence: string; decision_id: number | null; moved: "session" | "lift" }
  | { ok: false; error: string };

interface PlanItemRow {
  id: number;
  plan_day_id: number;
  position: number;
  superset_group: number | null;
}
type LiftMoveRollback =
  | { version: 1; applied: string | null; previous: string | null }
  | { version: 1; item: PlanItemRow; to_plan_day_id: number; unpaired: PlanItemRow[] };

const order = (dow: number) => (dow + 6) % 7;
const day = (dow: number): string => WEEKDAY_NAMES[dow];
const dateOn = (monday: string, dow: number): string => addDaysISO(monday, order(dow)) ?? monday;
const refuse = (error: string): LiftMoveResult => ({ ok: false, error });
const storedSchedule = (): string | null => (getProfile() as any)?.strength_schedule_json ?? null;

function trained(date: string): boolean {
  return !!db
    .prepare(`SELECT 1 FROM sessions s JOIN logged_sets l ON l.session_id = s.id WHERE s.date = ? LIMIT 1`)
    .get(date);
}

const singular = (word: string) => (word.length > 3 ? word.replace(/(?<!s)s$/, "") : word);
const wordsOf = (text: string) =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean).map(singular);

/** The lift on this session the words name: the lift itself, or every word of it ("squats" → Back Squat). */
function liftNamed(session: PlanDayCandidate, what: string): string | null {
  const exact = session.names.find((name) => sameLiftName(name, what));
  if (exact) return exact;
  const said = wordsOf(what);
  return session.names.find((name) => said.length > 0 && said.every((w) => wordsOf(name).includes(w))) ?? null;
}

const FILLER = new Set(["my", "the", "day", "session", "workout"]);
function sessionNamed(session: PlanDayCandidate, what: string, by: "name" | "focus"): boolean {
  const said = wordsOf(what).filter((w) => !FILLER.has(w));
  const own = new Set(wordsOf(by === "name" ? planDayLabel(session) : (session.focus ?? "")));
  if (said.length > 0 && said.every((w) => own.has(w))) return true;
  return said.length === 1 && said[0] === "leg" && isHeavyLowerPlanDay(session);
}

/** The lift the session is built on: its first compound, whatever warms up before it. */
const mainLift = (session: PlanDayCandidate): string | null => session.names.find((n) => isCompoundLift(n)) ?? null;

interface Source {
  dow: number;
  session: PlanDayCandidate;
  lift: string | null;
}

function findSource(map: Map<number, PlanDayCandidate>, input: LiftMoveInput): Source | string {
  const week = [...map].sort((a, b) => order(a[0]) - order(b[0])).map(([dow, session]) => ({ dow, session }));
  const what = String(input.what ?? "").trim();
  if (!what) {
    const at = week.find((d) => d.dow === input.from);
    return at ? { ...at, lift: null } : "I couldn't tell which session you mean, so nothing moved.";
  }
  const sessions = (by: "name" | "focus") =>
    week.filter((d) => sessionNamed(d.session, what, by)).map((d) => ({ ...d, lift: null }) as Source);
  const lifts = week.flatMap((d) => {
    const lift = liftNamed(d.session, what);
    return lift ? [{ ...d, lift }] : [];
  });
  const byName = sessions("name");
  const named = byName.length || lifts.length ? byName : sessions("focus");
  const found = [...named, ...lifts].filter((d) => d.dow !== input.to || d.dow === input.from);
  const main = (d: Source) => !d.lift || d.lift === mainLift(d.session);
  const pick = found.find((d) => d.dow === input.from) ?? found.find(main) ?? found[0];
  if (pick) return pick;
  const already = [...named, ...lifts].find((d) => d.dow === input.to);
  if (already) return `${day(input.to)} already has ${already.lift ?? planDayLabel(already.session)}, so nothing had to move.`;
  return `I couldn't find ${what} in your lifting week, so nothing moved.`;
}

/** What the new place really costs, in one sentence; null when it costs nothing. */
function sideEffect(map: Map<number, PlanDayCandidate>, moved: readonly number[], asOf: string): string | null {
  const hard = hardDaysOfWeek(mondayOf(asOf), asOf);
  const near = (dow: number, region: CrossTrainingRegion) => {
    const before = hard.find((h) => h.region === region && h.after.includes(dow));
    if (before) return `the day after your ${before.noun}`;
    const after = hard.find((h) => h.region === region && h.eve.includes(dow));
    return after ? `the day before your ${after.noun}` : null;
  };
  for (const dow of moved) {
    const session = map.get(dow);
    if (!session) continue;
    if (isHeavyLowerPlanDay(session)) {
      const run = keyRunRelation(dow, statedKeyRunDows(asOf));
      const beside =
        near(dow, "legs") ??
        (run === "eve"
          ? "the day before a key run"
          : run === "after"
            ? "the day after a key run"
            : run === "on"
              ? "on a key run day"
              : null);
      if (beside) return `That puts heavy legs on ${day(dow)}, ${beside}.`;
      const other = [(dow + 6) % 7, (dow + 1) % 7].find((d) => map.has(d) && isHeavyLowerPlanDay(map.get(d)!));
      if (other != null) return `That puts two leg days back to back, ${joinList([dow, other].sort((a, b) => order(a) - order(b)).map(day))}.`;
    }
    if (isHeavyPullPlanDay(session)) {
      const beside = near(dow, "pull");
      if (beside) return `That puts heavy pulling on ${day(dow)}, ${beside}.`;
    }
  }
  return null;
}

/** The groups a session is felt in the next day; arms, calves and trunk come along with everything. */
const FELT_NEXT_DAY = ["chest", "back", "shoulders", "quads", "hamstrings", "glutes"] as const;

/** The same work now on two days running, where it was not before: one plain sentence, or null. */
function backToBack(
  before: Map<number, PlanDayCandidate>,
  after: Map<number, PlanDayCandidate>,
  moved: readonly number[]
): string | null {
  // [first day, second day, what both hold], each pair inside one Monday to Sunday week.
  const shared = (map: Map<number, PlanDayCandidate>, first: number): { same: string | null; groups: string[] } | null => {
    const [a, b] = [map.get(first), map.get((first + 1) % 7)];
    if (!a || !b || first === 0) return null;
    if (a.day_number === b.day_number) return { same: planDayLabel(a), groups: [] };
    return { same: null, groups: FELT_NEXT_DAY.filter((g) => a.groups.includes(g) && b.groups.includes(g)) };
  };
  const already = new Set([0, 1, 2, 3, 4, 5, 6].flatMap((dow) => shared(before, dow)?.groups ?? []));
  const pairs = [...new Set(moved.flatMap((dow) => [(dow + 6) % 7, dow]))].map((first) => ({ first, both: shared(after, first) }));
  const twice = pairs.find((p) => p.both?.same);
  if (twice) return `That puts ${twice.both!.same} on ${day(twice.first)} and again on ${day((twice.first + 1) % 7)}.`;
  for (const { first, both } of pairs) {
    const groups = (both?.groups ?? []).filter((g) => !already.has(g));
    if (groups.length)
      return `That works your ${joinList(groups.slice(0, 2))} on both ${day(first)} and ${day((first + 1) % 7)}, so the second day may feel heavier.`;
  }
  return null;
}

const placed = (map: Map<number, PlanDayCandidate>): PlacedSession[] =>
  [...map]
    .sort((a, b) => order(a[0]) - order(b[0]))
    .map(([dow, session]) => ({ dow, day_number: session.day_number, name: session.name }));

function record(input: LiftMoveInput, today: string, title: string, explanation: string, payload: LiftMoveRollback): number | null {
  const words = String(input.words ?? "").replace(/\s+/g, " ").trim().slice(0, 240) || null;
  const at = new Date().toISOString();
  const { decision } = recordDecision({
    effective_date: today,
    kind: "training_structure",
    domain: "training",
    summary: title,
    rationale: "Your word, recorded as said. Every other session, set and load stays as it was.",
    source: "chat",
    source_ref_type: null,
    source_ref_key: null,
    status: "applied",
    autonomy_tier: "observe",
    risk_class: "low",
    reversible: true,
    input_fingerprint: null,
    context: { stated_by_athlete: true, stated_kind: "lift_move", words },
    action: { kind: "stated_lift_move", title, user_explanation: explanation, stated_at: at },
    specialist: null,
    applied_at: at,
    reverted_at: null,
    superseded_by: null,
    evaluator_version: null,
  });
  if (decision.id) saveBrainRollback(decision.id, "strength_schedule", payload);
  return decision.id ?? null;
}

/** Today's card follows the week, while nothing has been lived on it. */
function refreshToday(today: string, days: readonly number[] = []): void {
  try {
    invalidateDayRead(today);
    if (trained(today)) return;
    const card = getActiveDailySession(today) as any;
    const holds = thisWeekPlanDayMap(today).map.get(new Date(`${today}T00:00:00Z`).getUTCDay());
    if (days.length) refreshPreparedDayForPlanChange({ date: today, day_numbers: days });
    else if (card?.source === "adaptive_plan" && Number(card.plan_day_id) !== Number(holds?.id ?? 0))
      discardDailySession({ date: today, expected_active_id: Number(card.id) });
  } catch {
    /* the move stands; the next Today read composes from the week as it is now */
  }
}

/**
 * It sits on that weekday the week ahead, but only by its turn: more sessions than lifting
 * days, and it is not fixed there. "I'd rather bench on Monday" asks for it to stay.
 */
function keepThere(input: LiftMoveInput, week: Map<number, PlanDayCandidate>, today: string): LiftMoveResult | null {
  const session = week.get(input.to);
  const what = String(input.what ?? "").trim();
  if (!session || !what || !(sessionNamed(session, what, "name") || liftNamed(session, what))) return null;
  const pool = planDayCandidates().filter((d) => d.names.length > 0);
  const standing = getLiftPlacement()?.standing;
  const fixed = standing?.days.some((d) => d.dow === input.to && d.day_number === session.day_number);
  if (fixed || pool.length <= usualLiftDows(today).length) return null;
  const previous = storedSchedule();
  const one = { dow: input.to, day_number: session.day_number, name: session.name };
  const kept = (standing && !standing.full ? standing.days : []).filter((d) => d.dow !== one.dow && d.day_number !== one.day_number);
  const weeks = getLiftPlacement()?.weeks;
  setProfile({
    strength_schedule: {
      placement: {
        standing: { from: addDaysISO(mondayOf(today), 7)!, at: new Date().toISOString(), full: false, days: [...kept, one] },
        ...(weeks?.length ? { weeks } : {}),
      },
    } as any,
  });
  bumpTrainingDataVersion();
  const name = planDayLabel(session);
  const title = `${name} stays on ${day(input.to)}, from next week on`;
  const decision_id = record(input, today, title, "The other sessions keep taking turns on your other lifting days.", {
    version: 1,
    applied: storedSchedule(),
    previous,
  });
  const lift = liftNamed(session, what);
  return {
    ok: true,
    moved: "session",
    decision_id,
    sentence: `${name}${lift ? ` (${lift})` : ""} is on ${day(input.to)} every week from next week on; the other sessions keep taking turns on your other lifting days, and nothing else changes.`,
  };
}

export function moveTraining(input: LiftMoveInput): LiftMoveResult {
  const today = String(input.today || localDateISO()).slice(0, 10);
  const scope = input.scope ?? "standing";
  const thisMonday = mondayOf(today);
  const nextMonday = addDaysISO(thisMonday, 7)!;
  const { to } = input;
  if (input.from === to) return refuse("Both days are the same one, so nothing moved.");

  // This week while both days are still ahead; otherwise the first week it can be true.
  const open = (dow: number) => dateOn(thisMonday, dow) >= today && !trained(dateOn(thisMonday, dow));
  const thisWeek = thisWeekPlanDayMap(today).map;
  const here = scope === "next_week" ? "" : findSource(thisWeek, input);
  const nowOpen = typeof here !== "string" && open(here.dow) && open(to);
  if (scope === "this_week" && typeof here !== "string" && !nowOpen) {
    const gone = open(here.dow) ? to : here.dow;
    return refuse(`${day(gone)} is already behind you this week, so nothing moved. I can do it for next week if you like.`);
  }
  if (scope === "this_week" && typeof here === "string") return refuse(here);
  const asOf = nowOpen ? today : nextMonday;
  const base = nowOpen ? thisWeek : thisWeekPlanDayMap(nextMonday).map;
  const source = nowOpen ? here : findSource(base, input);
  if (typeof source === "string") return (scope === "standing" && keepThere(input, base, today)) || refuse(source);
  if (source.dow === to) return refuse(`${day(to)} already has ${source.lift ?? planDayLabel(source.session)}, so nothing had to move.`);

  const alone = !!source.lift && source.lift !== mainLift(source.session) && source.session.names.length > 1;
  if (alone) return moveOneLift({ ...input, today }, source, base.get(to) ?? null, scope, dateOn(mondayOf(asOf), to));

  const after = new Map(base);
  const displaced = base.get(to) ?? null;
  after.set(to, source.session);
  if (displaced) after.set(source.dow, displaced);
  else after.delete(source.dow);

  const previous = storedSchedule();
  const placement: LiftPlacement = getLiftPlacement() ?? {};
  const weekOf = (monday: string, days: Map<number, PlanDayCandidate>, usual: Map<number, PlanDayCandidate>): WeekPlacement => ({
    week_start: monday,
    days: placed(days),
    // A second move of the same week still goes back to the week it started from.
    usual: placement.weeks?.find((w) => w.week_start === monday)?.usual ?? placed(usual),
  });
  const weeks = [...(placement.weeks ?? [])];
  const putWeek = (week: WeekPlacement) => {
    const at = weeks.findIndex((w) => w.week_start === week.week_start);
    if (at >= 0) weeks.splice(at, 1);
    weeks.push(week);
  };
  let standing = placement.standing;
  const usualDows = usualLiftDows(today);
  let dows = usualDows;
  if (scope !== "standing") putWeek(weekOf(mondayOf(asOf), after, base));
  else {
    const pool = planDayCandidates().filter((d) => d.names.length > 0);
    if (!displaced) dows = [...usualDows.filter((d) => d !== source.dow), to].sort((a, b) => a - b);
    const full = pool.length <= dows.length;
    // More sessions than lifting days: the rest keep taking turns, so only this one is fixed.
    const from = full && nowOpen ? thisMonday : nextMonday;
    const one = { dow: to, day_number: source.session.day_number, name: source.session.name };
    const kept = (standing && !standing.full ? standing.days : []).filter(
      (d) => d.dow !== to && d.day_number !== one.day_number && dows.includes(d.dow)
    );
    standing = { from, at: new Date().toISOString(), full, days: full ? placed(after) : [...kept, one] };
    if (from !== thisMonday) {
      // This week is either moved by itself, or left exactly as it stands.
      if (nowOpen) putWeek(weekOf(thisMonday, after, base));
      else if (!displaced) putWeek(weekOf(thisMonday, thisWeek, thisWeek));
    } else {
      // The lasting word replaces a one-week one for the same week.
      const at = weeks.findIndex((w) => w.week_start === thisMonday);
      if (at >= 0) weeks.splice(at, 1);
    }
  }
  const stated = getStrengthSchedule();
  setProfile({
    strength_schedule: {
      ...(scope === "standing" && !displaced
        ? { ...(stated ?? {}), days: dows.map((dow) => ({ dow })), source: "chat" }
        : {}),
      placement: { ...(standing ? { standing } : {}), ...(weeks.length ? { weeks } : {}) },
    } as any,
  });
  bumpTrainingDataVersion();

  const name = planDayLabel(source.session);
  const lift = source.lift && !wordsOf(name).includes(wordsOf(source.lift).at(-1)!) ? ` (${source.lift})` : "";
  const when =
    scope === "standing"
      ? nowOpen
        ? "from this week on"
        : "from next week on"
      : `for ${asOf === today ? "this" : "next"} week only`;
  const trade = displaced
    ? `${planDayLabel(displaced)} takes ${day(source.dow)}`
    : `${day(source.dow)} has no lifting${scope === "standing" ? " now" : ""}`;
  const title = `${name} moved to ${day(to)}, ${when}`;
  const movedDows = displaced ? [to, source.dow] : [to];
  const cost = sideEffect(after, movedDows, asOf) ?? backToBack(base, after, movedDows);
  const explanation = `${trade}. Everything else stays as it was.${cost ? ` ${cost}` : ""}`;
  const decision_id = record(input, today, title, explanation, { version: 1, applied: storedSchedule(), previous });
  refreshToday(today);
  return {
    ok: true,
    moved: "session",
    decision_id,
    sentence: `${name}${lift} is on ${day(to)} ${when}, and ${trade}; everything else stays as it was.${cost ? ` ${cost}` : ""}`,
  };
}

function moveOneLift(input: LiftMoveInput & { today: string }, source: Source, target: PlanDayCandidate | null, scope: LiftMoveScope, next: string): LiftMoveResult {
  const lift = source.lift!;
  if (!target) return refuse(`${day(input.to)} has no lifting session to put ${lift} on, so nothing moved.`);
  if (target.names.some((name) => sameLiftName(name, lift)))
    return refuse(`${day(input.to)}'s session already has ${lift}, so nothing moved.`);
  if (scope !== "standing")
    return refuse(
      `${lift} is a smaller part of ${planDayLabel(source.session)}, and I can only move it for good, not for one week. Nothing moved; say so if you want that.`
    );
  const rows = db
    .prepare(
      `SELECT pi.id, pi.plan_day_id, pi.position, pi.superset_group, e.name AS name
         FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id WHERE pi.plan_day_id = ? ORDER BY pi.position`
    )
    .all(source.session.id) as unknown as Array<PlanItemRow & { name: string }>;
  const bare = ({ id, plan_day_id, position, superset_group }: PlanItemRow): PlanItemRow => ({ id, plan_day_id, position, superset_group });
  const item = rows.find((row) => row.name === lift);
  if (!item) return refuse(`I couldn't find ${lift} in your lifting week, so nothing moved.`);
  // A pair needs two: the partner left behind is an ordinary lift again.
  const partners = item.superset_group == null ? [] : rows.filter((r) => r.id !== item.id && r.superset_group === item.superset_group);
  const unpaired = partners.length === 1 ? partners.map(bare) : [];
  db.prepare(
    `UPDATE plan_items SET plan_day_id = ?, superset_group = NULL,
            position = (SELECT COALESCE(MAX(position), -1) + 1 FROM plan_items WHERE plan_day_id = ?) WHERE id = ?`
  ).run(target.id, target.id, item.id);
  for (const row of unpaired) db.prepare(`UPDATE plan_items SET superset_group = NULL WHERE id = ?`).run(row.id);
  bumpTrainingDataVersion();
  // With more sessions than lifting days a session's weekday turns, so the lift goes where its session goes.
  const turns = planDayCandidates().filter((d) => d.names.length > 0).length > usualLiftDows(input.today).length;
  const title = `${lift} moved to ${turns ? planDayLabel(target) : day(input.to)}`;
  const explanation = `It is on ${planDayLabel(target)} now instead of ${planDayLabel(source.session)}, with the same sets, reps and load.`;
  const decision_id = record(input, input.today, title, explanation, {
    version: 1,
    item: bare(item),
    to_plan_day_id: target.id,
    unpaired,
  });
  refreshToday(input.today, [source.session.day_number, target.day_number]);
  return {
    ok: true,
    moved: "lift",
    decision_id,
    sentence: `${lift} is ${turns ? `part of ${planDayLabel(target)} now` : `on ${day(input.to)} now, with ${planDayLabel(target)}`} instead of ${planDayLabel(source.session)}${turns ? `, next on ${day(input.to)} ${next.slice(5).replace("-", "/")}` : ""}; same sets, reps and load, and everything else stays as it was.`,
  };
}

/** Undo a move (inside the autonomy service's revert savepoint). A newer word always stands. */
export function revertLiftMove(payload: unknown, today: string = localDateISO()): void {
  const p = payload as LiftMoveRollback | null;
  if (!p || p.version !== 1) throw new UndoRefusal(UNDO_UNAVAILABLE);
  if ("item" in p) {
    const now = db.prepare(`SELECT plan_day_id FROM plan_items WHERE id = ?`).get(p.item.id) as any;
    const home = db.prepare(`SELECT day_number FROM plan_days WHERE id = ?`).get(p.item.plan_day_id) as any;
    const away = db.prepare(`SELECT day_number FROM plan_days WHERE id = ?`).get(p.to_plan_day_id) as any;
    if (Number(now?.plan_day_id) !== p.to_plan_day_id || !home)
      throw new UndoRefusal("Your plan has changed since, so it stays as it is now.");
    for (const row of [p.item, ...p.unpaired])
      db.prepare(`UPDATE plan_items SET plan_day_id = ?, position = ?, superset_group = ? WHERE id = ?`).run(
        row.plan_day_id,
        row.position,
        row.superset_group,
        row.id
      );
    bumpTrainingDataVersion();
    refreshToday(today, [Number(home.day_number), Number(away?.day_number)].filter(Number.isFinite));
    return;
  }
  if (storedSchedule() !== p.applied)
    throw new UndoRefusal("Your lifting week has changed since, so your newer word stands.");
  db.prepare(`UPDATE profile SET strength_schedule_json = ? WHERE id = 1`).run(p.previous);
  bumpTrainingDataVersion();
  refreshToday(today);
}
