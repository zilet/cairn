// THE ONE READ OF A LIFT'S STRENGTH: where it stands now, its best, and which way it is
// going. Every surface, prompt and decision that says any of the three asks here, so two of
// them can no longer say different things about the same lift on the same day.
//
//   - ONE ESTIMATE (`estimateMax`): Epley on the effective reps, the reps done plus at most
//     RESERVE_REPS_CAP of the reserve they rated, held at REP_CAP. Past that many reps the
//     formula is guessing, so the set still counts, at the cap, and reads as rough.
//   - NOW is the MEDIAN of the last three counted exposures inside 42 days: no cliff when an
//     old peak leaves the window, and one outlier never owns the number.
//   - DIRECTION compares that same statistic with itself six weeks earlier. Three counted
//     exposures on each side, or it says it does not know.
//   - WHAT COUNTS: not a warm-up, not work we made lighter or a recovery week's
//     (`exposureEasing`), not an all-easy day, not a session on borrowed equipment, and only
//     ONE way of doing the lift (lift-variant.ts): a deliberate change is not a loss.
//   - LIGHT WORK NEVER LOWERS IT, BUT PROOF STILL COUNTS: a light or eased day whose reps as done,
//     with no reserve credited, reach where the lift stands counts at that reps-done figure.
//
// It is an ESTIMATE of strength. What a load step is judged at is a different question with
// its own owner (`sessionWorkingLoad`, working-load.ts); nothing here prescribes a weight.
//
// A LEAF: the DB, the resolver, the comparability rules and the carry. It must not import
// program-state, coach, sessions or the profile (they read it).
import { runWithBrainSnapshot } from "../brain/snapshot.js";
import { db } from "../db.js";
import { finite, median, plausibleRir, round1 } from "../lib/numbers.js";
import {
  bodyweightLadderKey,
  normalizedExerciseKey,
  progressionLineageIds,
  resolveExerciseName,
} from "./exercise-canon.js";
import { exposureEasing, steppedBackOn } from "./lift-comparability.js";
import { executionTokensFor, joinTokens, sessionNoteTokens } from "./lift-variant.js";
import { epleyLoad, WARMUP_LOAD_FRACTION } from "./outcome-comparability.js";
import { recoveryWeekSpan } from "./recovery-week-ledger.js";
import { requestMemo } from "./request-memo.js";
import { addDaysISO, daysBetweenISO, LB_PER_KG, localDateISO } from "./shared.js";
import { strengthObjectiveCarry } from "./strength-objective-carry.js";
import { tripRows, tripWindowEnd } from "./trip-window.js";
import { sessionWorkingLoad } from "./working-load.js";

// ---------- the knobs ----------

/** Reps past this say little more about a single: the estimate stops climbing there. */
export const REP_CAP = 12;
/** A rating is the athlete's own guess, so a large one ("RIR 6") is trusted only this far. */
export const RESERVE_REPS_CAP = 3;
/** How wide an estimate is, as a share of it, by the reps it was made from. */
export const EST_BAND: ReadonlyArray<{ upTo: number; share: number }> = [
  { upTo: 3, share: 0.02 },
  { upTo: 6, share: 0.04 },
  { upTo: 10, share: 0.07 },
  { upTo: Number.POSITIVE_INFINITY, share: 0.1 },
];
/** ...and this much wider when nobody said how much was left. */
export const UNRATED_BAND = 0.02;
/** Now, and the same statistic then. */
export const NOW_WINDOW_DAYS = 42;
export const NOW_EXPOSURES = 3;
/** A goal's pace is read over this span, so a rebound from a trough is not progress. */
export const LONG_WINDOW_DAYS = 84;
/** Past this the number is said with its date. */
export const FRESH_DAYS = 28;
export const RISING_CHANGE = 0.02;
export const FALLING_CHANGE = -0.03;
/** With no exposures six weeks back, the first three stand in when they are at least this old. */
export const SHORT_HISTORY_DAYS = 21;
/** Under this long from the first exposure to the last, nothing is a direction. */
const EARLY_HISTORY_DAYS = 14;
/** Sets this far from the limit all day are practice, not a test. */
export const LIGHT_RIR = 4;
/** Two loads this close are the same load: more reps there are simply more reps. */
const SAME_LOAD = 0.025;
/** ...so only a good session or a bad one has to be ruled out: more than a rep. */
const SAME_LOAD_ERROR = 0.05;
/** Estimates made this many reps apart are compared no finer than their own band. */
const REP_RANGE_APART = 4;
/** ...when the load moved this much with them. Reps lost at about the same load are just lost. */
const RANGE_LOAD_APART = 0.08;
/** A lighter set rated this near the limit is still a test of where the lift stands. */
const HARD_RIR = 2;
/** Loaded sessions it takes before a lift's zero-load sets stop carrying a bodyweight read. */
export const LOADED_HISTORY_MIN_SESSIONS = 2;
const AMRAP_NOTE = /\bamrap\b|\bto failure\b|\bmax reps\b/i;

// ---------- the shapes ----------

export type StrengthConfidence = "measured" | "good" | "rough" | "stale";
export type StrengthDirection = "rising" | "holding" | "falling" | "unknown";
/** Why the direction or the number is qualified; the first that applies. */
export type StrengthWhy =
  | "recovery_week"
  | "layoff"
  | "variant_changed"
  | "away_equipment"
  | "off_plan"
  | "too_few"
  | "deliberately_light"
  | null;
export type StrengthExcluded = "eased" | "recovery_week" | "away" | "other_variant" | null;
/** What the number is of: the plates, the person (with help taken off), or seconds. */
export type StrengthScale = "load" | "bodyweight" | "timed";

/** One day of the lift, by its best set (warm-ups never stand for a day). */
export interface LiftStrengthPoint {
  date: string;
  /** As logged: negative = assistance, 0 = bodyweight. */
  weight: number;
  reps: number;
  rir: number | null;
  /** Null when there is nothing to estimate from (a bodyweight set, no bodyweight on record). */
  est: number | null;
  /** Give or take, in the estimate's own pounds. */
  band: number | null;
  /** False = left out of now and direction, still on the chart. */
  counts: boolean;
  excluded: StrengthExcluded;
  variant_key: string;
  /** A light or eased day that counts on its reps as done: `est` credits none of `rir`. */
  proven?: true;
}

export interface StrengthChange {
  lb: number;
  pct: number;
  from: string;
  to: string;
}
export type StrengthGoalState = "moving" | "flat" | "back" | "untrained" | "set_aside" | "unknown";
export interface StrengthGoalRead {
  target: number;
  gap: number;
  pace_lb_wk: number | null;
  state: StrengthGoalState;
}

export interface LiftStrength {
  exercise: string;
  exercise_id: number | null;
  variant_key: string;
  scale: StrengthScale;
  now: {
    est: number;
    low: number;
    high: number;
    date: string;
    confidence: StrengthConfidence;
    /** The exposures behind it. */
    exposures: number;
    /** The latest of them, as logged. */
    top: { weight: number; reps: number };
  } | null;
  /** All time, over every way of doing it on the same scale. */
  best: { est: number; date: string; variant_key: string; away: boolean } | null;
  /** The last 84 days, this way of doing it. */
  best_recent: { est: number; date: string; away: boolean } | null;
  direction: StrengthDirection;
  /** Over six weeks (from `from` to `to`, shorter for a young lift), this way of doing it. */
  change: StrengthChange | null;
  /** Over twelve. */
  change_long: StrengthChange | null;
  why: StrengthWhy;
  exposures_28d: number;
  last_trained: string | null;
  in_plan: boolean;
  points: LiftStrengthPoint[];
  goal: StrengthGoalRead | null;
}

// ---------- the estimate ----------

const effectiveReps = (reps: number, rir: number | null | undefined): number =>
  reps + Math.max(0, Math.min(rir ?? 0, RESERVE_REPS_CAP));

/** The one estimated max of a set: reserve-aware, held at REP_CAP. Unrounded. */
export function estimateMax(load: number, reps: number, rir?: number | null): number {
  return epleyLoad(load, Math.min(effectiveReps(reps, rir), REP_CAP));
}

/** Kept light on purpose or by the week: the exclusions that only ever stop a number falling. */
const isLightness = (excluded: StrengthExcluded | undefined): boolean =>
  excluded === "eased" || excluded === "recovery_week";
/** The reserve a point's `est` rests on: none once it counts on its reps as done. */
const creditedRir = (point: Pick<LiftStrengthPoint, "rir" | "proven">): number | null =>
  point.proven && point.rir != null ? 0 : point.rir;
/** Sets this far from the limit all day: practice. */
const allLight = (work: ReadonlyArray<{ rir: number | null }>): boolean =>
  work.every((set) => set.rir != null && set.rir >= LIGHT_RIR);

/** How far off that estimate may be, as a share of it. */
export function estimateBand(reps: number, rir?: number | null): number {
  const effective = effectiveReps(reps, rir);
  return EST_BAND.find((row) => effective <= row.upTo)!.share + (rir == null ? UNRATED_BAND : 0);
}

// ---------- now and direction, over any series of estimates ----------

/** The least a reader's own series needs to be read by the same rules. */
export interface EstimatePoint {
  date: string;
  /** The effective load the estimate was made from. */
  load: number;
  reps: number;
  rir: number | null;
  est: number;
}

const onOrBefore = <P extends { date: string }>(points: readonly P[], day: string): P[] =>
  points.filter((point) => point.date <= day);
const back = (day: string, days: number): string => addDaysISO(day, -days) ?? day;

/** The exposures a day's "now" rests on: the last three inside 42 days, date order in and out. */
export function standingExposures<P extends { date: string }>(points: readonly P[], asOf: string): P[] {
  const since = back(asOf, NOW_WINDOW_DAYS);
  return onOrBefore(points, asOf)
    .filter((point) => point.date > since)
    .slice(-NOW_EXPOSURES);
}

/** THE "now" of a series on a day: the median of those. */
export function standingEstimate(points: readonly EstimatePoint[], asOf: string): number | null {
  return median(standingExposures(points, asOf).map((point) => point.est));
}

export interface StandingChange extends StrengthChange {
  /** The move as an unrounded share of where it was. */
  share: number;
  /** What it has to pass before a young lift's few sessions say anything. */
  error: number;
  direction: Exclude<StrengthDirection, "unknown">;
}

/**
 * Two standings compared, like with like. Reserve is left out unless every set was rated (a
 * person who starts rating their sets did not get stronger that day); at one load the reps
 * speak for themselves, past REP_CAP too; and across rep ranges a difference inside the
 * estimate's own band is no difference.
 */
export function compareStandings(then: readonly EstimatePoint[], now: readonly EstimatePoint[]): StandingChange | null {
  if (!then.length || !now.length) return null;
  const rated = [...then, ...now].every((point) => point.rir != null);
  const reps = (point: EstimatePoint) => (rated ? effectiveReps(point.reps, point.rir) : point.reps);
  const mid = (points: readonly EstimatePoint[], of: (point: EstimatePoint) => number) => median(points.map(of))!;
  const load = mid(then, (point) => point.load);
  const loadMove = load > 0 ? Math.abs(mid(now, (point) => point.load) / load - 1) : 1;
  const sameLoad = loadMove <= SAME_LOAD;
  const value = (point: EstimatePoint) =>
    epleyLoad(point.load, sameLoad ? reps(point) : Math.min(reps(point), REP_CAP));
  const from = mid(then, value);
  const to = mid(now, value);
  if (!(from > 0)) return null;
  const moved = to / from - 1;
  const more = Math.max(
    mid(now, reps) - mid(then, reps),
    mid(now, (point) => point.reps) - mid(then, (point) => point.reps)
  );
  // Fewer pounds for many more reps is a choice, at any size of step down; more pounds for fewer
  // reps only when the load moved with them, or a slide would hide behind a small step up.
  const lighter = !sameLoad && mid(now, (point) => point.load) < load;
  const apart = lighter
    ? more >= REP_RANGE_APART
    : loadMove >= RANGE_LOAD_APART && Math.abs(mid(now, reps) - mid(then, reps)) >= REP_RANGE_APART;
  const noise = apart ? Math.max(...[...then, ...now].map((point) => estimateBand(point.reps, point.rir))) : 0;
  // Inside the guesswork there is no difference: not a direction, and not a number to add up.
  const share = Math.abs(moved) < noise ? 0 : moved;
  const under = now.filter((point) => value(point) < from).length;
  return {
    lb: share === 0 ? 0 : round1(to - from),
    pct: round1(share * 100),
    share,
    from: then.at(-1)!.date,
    to: now.at(-1)!.date,
    error: sameLoad ? SAME_LOAD_ERROR : Math.max(...[...then, ...now].map((p) => estimateBand(p.reps, p.rir))),
    direction:
      share >= Math.max(RISING_CHANGE, noise) - 1e-9
        ? "rising"
        : share <= Math.min(FALLING_CHANGE, -noise) + 1e-9 && under >= 2
          ? "falling"
          : "holding",
  };
}

/** The change of a series over `days` ending `asOf`; null while either side has too few exposures. */
export function changeOver(
  points: readonly EstimatePoint[],
  asOf: string,
  days = NOW_WINDOW_DAYS,
  opts: { shortHistory?: boolean } = {}
): StandingChange | null {
  const now = standingExposures(points, asOf);
  const then = standingExposures(points, back(asOf, days));
  if (now.length >= NOW_EXPOSURES && then.length >= NOW_EXPOSURES) return compareStandings(then, now);
  return opts.shortHistory ? youngChange(points, asOf) : null;
}

// A lift younger than the window is read against its own start: its first exposures against as
// many of its last. Three and three, three weeks apart, are read like any other. With fewer, or
// sooner, only a move past the estimate's own error is a direction; anything less is unknown.
function youngChange(points: readonly EstimatePoint[], asOf: string): StandingChange | null {
  // A gap longer than this means the first ones are another season's, not a start.
  const known = onOrBefore(points, asOf).filter((point) => point.date > back(asOf, LONG_WINDOW_DAYS));
  const side = Math.min(NOW_EXPOSURES, Math.floor(known.length / 2));
  if (side < 2) return null;
  const first = known.slice(0, side);
  const last = known.slice(-side);
  if (last[0].date <= back(asOf, NOW_WINDOW_DAYS)) return null;
  const change = compareStandings(first, last);
  if (!change) return null;
  if (side === NOW_EXPOSURES && (daysBetweenISO(change.to, change.from) ?? 0) >= SHORT_HISTORY_DAYS) return change;
  if ((daysBetweenISO(change.to, first[0].date) ?? 0) < EARLY_HISTORY_DAYS) return null;
  return Math.abs(change.pct) / 100 > change.error && change.direction !== "holding" ? change : null;
}

/**
 * Where a series stood on two days, compared: what a movement or a muscle adds up from several
 * lifts. One exposure a side is enough here, because the caller weighs the evidence.
 */
export function moveBetween(points: readonly EstimatePoint[], from: string, to: string): StandingChange | null {
  return compareStandings(standingExposures(points, from), standingExposures(points, to));
}

/** A change as pounds a week, over the days it really spans. */
export function perWeek(change: StrengthChange | null): number | null {
  const days = change ? (daysBetweenISO(change.to, change.from) ?? 0) : 0;
  return change && days > 0 ? round1((change.lb / days) * 7) : null;
}

/** The counted days of a read, as the series the rules above take; `eased` adds the ones we made lighter. */
export function countedEstimates(read: LiftStrength, opts: { eased?: boolean } = {}): EstimatePoint[] {
  return read.points.flatMap((point) =>
    (point.counts || (opts.eased && point.excluded === "eased")) && point.est != null
      ? [{ date: point.date, load: loadOf(point), reps: point.reps, rir: creditedRir(point), est: point.est }]
      : []
  );
}
/** What the estimate was made from: the plates, or the body with its help taken off. */
const loadOf = (point: Pick<LiftStrengthPoint, "est" | "reps" | "rir" | "weight" | "proven">): number =>
  point.weight > 0 ? point.weight : point.est! / estimateMax(1, point.reps, creditedRir(point));

// ---------- the log ----------

type SetRow = {
  id: number;
  session_id: number;
  date: string;
  weight: number | null;
  reps: number;
  rir: number | null;
  note: string | null;
  variant_key: string | null;
};
type Lift = { id: number; name: string; mode: string | null; ladder: boolean };

/** Shared by reference inside this module and never handed out unfrozen. */
const asIs = <T>(value: T): T => value;
function frozen<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) frozen(inner);
  }
  return value;
}

function theLift(name: string): Lift | null {
  const id = resolveExerciseName(name).exercise_id;
  if (id == null) return null;
  const row = db.prepare(`SELECT id, name, mode FROM exercises WHERE id = ?`).get(id) as
    | { id: number; name: string; mode: string | null }
    | undefined;
  return row
    ? {
        id: Number(row.id),
        name: String(row.name),
        mode: row.mode,
        ladder: bodyweightLadderKey(String(row.name)) != null,
      }
    : null;
}

// Every rep set ever logged for the lift, once: an all-time best is only right over all of
// them. On a bodyweight LADDER the series is the rung lineage (a row that replaced "Assisted
// Pull-Up" keeps that history) and a NULL weight is what bodyweight is; everywhere else a
// null weight is an unrecorded load and says nothing.
function setRows(lift: Lift): readonly SetRow[] {
  return requestMemo(
    `lift_set_rows:${lift.name}`,
    () => {
      const lineage = lift.ladder ? progressionLineageIds(lift.name) : [];
      const ids = lineage.length ? lineage : [lift.id];
      const rows = db
        .prepare(
          `SELECT ls.id AS id, s.id AS session_id, s.date AS date, ls.weight AS weight, ls.reps AS reps, ls.rir AS rir,
                  ls.note AS note, ls.variant_key AS variant_key
             FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
            WHERE ls.exercise_id IN (${ids.map(() => "?").join(",")})
              ${lift.ladder ? "" : "AND ls.weight IS NOT NULL"} AND ls.reps > 0
            ORDER BY s.date, s.id, ls.id`
        )
        .all(...ids) as unknown as SetRow[];
      return rows.map((row) => ({
        ...row,
        date: String(row.date),
        reps: Number(row.reps),
        rir: plausibleRir(row.rir),
      }));
    },
    asIs
  );
}

// The one bodyweight an assisted or bodyweight set is read at: today's, for every day of the
// history, so a cut never reads as a weaker pull-up.
function bodyweightLb(): number | null {
  return requestMemo(
    "lift_bodyweight",
    () => {
      const row = db.prepare(`SELECT weight_lb FROM profile WHERE id = 1`).get() as { weight_lb: unknown } | undefined;
      const lb = finite(row?.weight_lb);
      return lb != null && lb > 0 ? lb : null;
    },
    asIs
  );
}

/** The few session notes that name a way of doing something. */
function wayNotes(): ReadonlyMap<number, string> {
  return requestMemo(
    "lift_way_notes",
    () => {
      const like = [
        "%pause%",
        "%tempo%",
        "%depth%",
        "%grass%",
        "%atg%",
        "%lower%",
        "%eccentric%",
        "%negative%",
        "%descent%",
        "%down%",
        "%box%",
        "%pin%",
        "%deficit%",
        "%belt%",
      ];
      const rows = db
        .prepare(
          `SELECT id, notes FROM sessions WHERE notes IS NOT NULL AND (${like.map(() => "notes LIKE ?").join(" OR ")})`
        )
        .all(...like) as Array<{ id: number; notes: string }>;
      return new Map(rows.map((row) => [Number(row.id), String(row.notes)]));
    },
    asIs
  );
}

// ---------- the plan ----------

interface PlanLifts {
  /** Every written way of doing each planned lift, by exercise row. */
  ways: Map<number, string[]>;
  keys: Set<string>;
  names: string[];
}

function planLifts(): PlanLifts {
  return requestMemo(
    "lift_strength_plan",
    () => {
      const rows = db
        .prepare(
          `SELECT e.id AS id, e.name AS name, pi.note AS note
             FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id
             JOIN plan_days d ON d.id = pi.plan_day_id
            WHERE COALESCE(pi.kind, 'strength') != 'cardio' ORDER BY d.day_number, pi.position, pi.id`
        )
        .all() as Array<{ id: number; name: string; note: string | null }>;
      const plan: PlanLifts = { ways: new Map(), keys: new Set(), names: [] };
      for (const row of rows) {
        const resolved = resolveExerciseName(row.name);
        const way = joinTokens(executionTokensFor(row.name, row.note));
        for (const id of new Set([Number(row.id), resolved.exercise_id].filter((one): one is number => one != null))) {
          const ways = plan.ways.get(id) ?? [];
          if (!ways.includes(way)) ways.push(way);
          plan.ways.set(id, ways);
        }
        if (resolved.key) plan.keys.add(resolved.key);
        if (!plan.names.includes(row.name)) plan.names.push(row.name);
      }
      return plan;
    },
    asIs
  );
}

/**
 * The way the plan asks for this lift in the session being logged, for `logged_sets.variant_key`
 * (null = the usual one). The session's own day first, else the first slot that has the lift.
 */
export function plannedWay(exerciseId: number, exercise: string, planDayId: number | null): string | null {
  const row = db
    .prepare(
      `SELECT note FROM plan_items WHERE exercise_id = ? ORDER BY (plan_day_id = ?) DESC, plan_day_id, position LIMIT 1`
    )
    .get(exerciseId, planDayId) as { note: string | null } | undefined;
  return joinTokens(executionTokensFor(exercise, row?.note)) || null;
}

// ---------- away from home ----------

const LB_GRID = 2.5;
const KG_GRID = 1.25 * LB_PER_KG;
const onGrid = (load: number, grid: number): boolean => {
  const steps = Math.abs(load) / grid;
  return Math.abs(steps - Math.round(steps)) * grid < 0.12;
};

/** The dates of trips that say where: the under-fuelling read's own trip detector. */
function awayDates(asOf: string): ReadonlyArray<{ from: string; to: string }> {
  return requestMemo(
    `lift_trips:${asOf}`,
    () =>
      tripRows("0000-01-01", asOf).flatMap((row) => {
        let location = "";
        try {
          location = String(JSON.parse(String(row.meta_json ?? "null"))?.location ?? "").trim();
        } catch {
          location = "";
        }
        return location ? [{ from: String(row.start_date ?? "0000-01-01"), to: tripWindowEnd(row) ?? asOf }] : [];
      }),
    asIs
  );
}

/**
 * On a trip, was this lift done on equipment that is not the usual? Only when the day's card
 * was the trip version of it, or the loads do not exist on the plates they normally use. A
 * session is one or the other as a whole: at least half its loaded sets have to be odd, so a
 * hotel weight that exists at home too stays with its session, and one stray set moves nothing.
 */
function awayReader(lift: Lift, rows: readonly SetRow[], asOf: string): (work: readonly SetRow[]) => boolean {
  const trips = awayDates(asOf);
  const onTrip = (date: string) => trips.some((trip) => date >= trip.from && date <= trip.to);
  if (!trips.length || !rows.some((row) => onTrip(row.date))) return () => false;
  const overlays = db
    .prepare(
      `SELECT date(created_at) AS since, until_date AS until FROM plan_adaptations WHERE layer = 'trip' AND exercise_id = ?`
    )
    .all(lift.id) as Array<{ since: string; until: string }>;
  const home = rows
    .filter((row) => row.weight != null && row.weight !== 0 && !onTrip(row.date))
    .map((row) => Number(row.weight));
  const usual = [LB_GRID, KG_GRID].find(
    (grid) => home.length >= 4 && home.filter((w) => onGrid(w, grid)).length >= home.length * 0.9
  );
  return (work) => {
    const date = work[0]?.date;
    if (!date || !onTrip(date)) return false;
    if (overlays.some((one) => date >= one.since && date <= one.until)) return true;
    const loaded = work.filter((row) => row.weight != null && row.weight !== 0);
    const odd = loaded.filter((row) => usual != null && !onGrid(Number(row.weight), usual));
    return odd.length > 0 && odd.length * 2 >= loaded.length;
  };
}

// ---------- the series ----------

/** A day's best set, with what the comparison needs. */
type Day = LiftStrengthPoint & { load: number; tested: boolean; way: string; scale: "load" | "bodyweight" };

/** A session's sets without its warm-ups. */
function workingSets(sets: readonly SetRow[]): SetRow[] {
  const working = sessionWorkingLoad(sets);
  return sets.filter(
    (set) => !(Number(set.weight) > 0 && working != null && Number(set.weight) < working * WARMUP_LOAD_FRACTION)
  );
}

// Light work is left out so it cannot read as a slide. Weight and reps actually done are no
// guess, so a day of it that reaches the standing number with no reserve credited counts, at that
// figure. In date order, so each day is asked of the number shown on it.
function countProven(days: Map<string, Day>, done: ReadonlyMap<string, Day>): void {
  const inOrder = [...done.entries()].sort((a, b) => a[1].date.localeCompare(b[1].date));
  for (const [key, day] of inOrder) {
    const held = days.get(key)!;
    if (held.counts && !(day.est! > held.est!)) continue;
    const counted = [...days.values()]
      .filter((one) => one.counts && one.date < day.date && sameVariant(one, day))
      .sort((a, b) => a.date.localeCompare(b.date));
    const newest = counted.at(-1);
    // With nothing counted to stand on, the light days already speak for themselves (`onlyLight`).
    if (!newest || newest.date < back(day.date, LONG_WINDOW_DAYS)) continue;
    const stood = newest.date >= back(day.date, FRESH_DAYS) ? day.date : newest.date;
    if (day.est! < round1(standingEstimate(estimates(counted), stood)!)) continue;
    days.set(key, { ...day, tested: held.tested, counts: true, excluded: null, proven: true });
  }
}

const variantKey = (lift: Lift, day: { way: string }): string => `${normalizedExerciseKey(lift.name)}|${day.way}`;

function seriesOf(lift: Lift, asOf: string, loadedOnly: boolean): Day[] {
  const rows = onOrBefore(setRows(lift), asOf).filter((row) => !loadedOnly || Number(row.weight) > 0);
  if (!rows.length) return [];
  const bodyweight = bodyweightLb();
  // A zero-weight set on a LOADED lift is another scale, not a bodyweight single: two loaded
  // sessions make the lift a loaded one, and its zero sets carry no estimate. One loaded try
  // on a bodyweight lift does not strip every bodyweight set of its own.
  const loadedDays = new Set(rows.filter((row) => Number(row.weight) > 0).map((row) => row.date));
  const loadedLift = !lift.ladder && loadedDays.size >= LOADED_HISTORY_MIN_SESSIONS;
  const away = awayReader(lift, rows, asOf);
  const notes = wayNotes();
  const days = new Map<string, Day>();
  // Each light or eased day's best set by its reps as done.
  const done = new Map<string, Day>();
  for (let i = 0; i < rows.length; ) {
    let end = i;
    while (end < rows.length && rows[end].session_id === rows[i].session_id) end++;
    const sets = rows.slice(i, end);
    i = end;
    const { session_id, date } = sets[0];
    const work = workingSets(sets);
    const easing = exposureEasing(session_id, lift.name);
    const light = allLight(work);
    const awaySession = away(work);
    const said = notes.has(session_id) ? sessionNoteTokens(lift.name, notes.get(session_id)) : [];
    for (const set of work) {
      const weight = set.weight == null ? 0 : Number(set.weight);
      const load =
        weight > 0
          ? weight
          : bodyweight == null || (weight === 0 && loadedLift)
            ? null
            : Math.max(0, bodyweight + weight);
      const est = load == null ? null : round1(estimateMax(load, set.reps, set.rir));
      const way = joinTokens([
        ...(set.variant_key ? set.variant_key.split("+") : []),
        ...said,
        ...(set.note ? executionTokensFor(lift.name, set.note) : []),
      ]);
      // Added weight and a whole body are two scales: going from one to the other is no loss.
      const scale = weight > 0 ? "load" : "bodyweight";
      const excluded: StrengthExcluded =
        easing === "recovery" ? "recovery_week" : easing === "eased" || light ? "eased" : awaySession ? "away" : null;
      const tested = set.note != null && AMRAP_NOTE.test(set.note);
      const key = `${date}|${way}|${scale}`;
      const held = days.get(key);
      const day: Day = {
        date,
        weight,
        reps: set.reps,
        rir: set.rir,
        est,
        band: est == null ? null : round1(est * estimateBand(set.reps, set.rir)),
        counts: est != null && excluded == null,
        excluded,
        variant_key: `${normalizedExerciseKey(lift.name)}|${way}`,
        load: load ?? 0,
        tested: tested || held?.tested === true,
        way,
        scale,
      };
      if (load != null && isLightness(excluded) && !awaySession) {
        const asDone = round1(estimateMax(load, set.reps));
        if (!((done.get(key)?.est ?? -1) >= asDone))
          done.set(key, {
            ...day,
            est: asDone,
            band: round1(asDone * estimateBand(set.reps, set.rir == null ? null : 0)),
          });
      }
      const better =
        !held || (day.counts !== held.counts ? day.counts : est != null && (held.est == null || est > held.est));
      if (better) days.set(key, day);
      else held.tested ||= tested;
    }
  }
  countProven(days, done);
  return [...days.values()];
}

// Which way of doing it the read speaks for: the one the plan carries (the most practised of
// them when it carries several), unless it has gone quiet while another was trained since.
function currentVariant(days: readonly Day[], planned: readonly string[] | undefined, asOf: string): Day | null {
  const spoken = days.filter((day) => day.est != null);
  const latest = spoken.at(-1);
  if (!latest) return days.at(-1) ?? null;
  const since = back(asOf, LONG_WINDOW_DAYS);
  const recent = (way: string) => spoken.filter((day) => day.way === way && day.date > since).length;
  const pick = [...(planned ?? [])].sort((a, b) => recent(b) - recent(a))[0];
  const written = pick == null ? undefined : spoken.filter((day) => day.way === pick).at(-1);
  return written && written.date >= back(latest.date, FRESH_DAYS) ? written : latest;
}

const sameVariant = (a: Day, b: Day): boolean => a.way === b.way && a.scale === b.scale;

function recoveryWeekRunning(day: string): boolean {
  return requestMemo(
    `lift_recovery_week:${day}`,
    () => {
      const applied = recoveryWeekSpan();
      if (applied && day >= applied.from && day < applied.until) return true;
      return (
        db
          .prepare(
            `SELECT 1 FROM recovery_cycles WHERE effective_on <= ? AND exit_on > ? AND status <> 'canceled'
               AND (completed_at IS NULL OR completed_at > ?) AND (canceled_at IS NULL OR canceled_at > ?) LIMIT 1`
          )
          .get(day, day, day, day) != null
      );
    },
    asIs
  );
}

const bestDay = (days: readonly Day[]): Day | null =>
  days.reduce<Day | null>((best, day) => (day.est != null && (!best || day.est > best.est!) ? day : best), null);
const plain = ({ lb, pct, from, to }: StrengthChange): StrengthChange => ({ lb, pct, from, to });
const estimates = (days: Day[]): EstimatePoint[] => days as Array<Day & { est: number }>;

const EMPTY = {
  now: null,
  best: null,
  best_recent: null,
  direction: "unknown",
  change: null,
  change_long: null,
} as const;

function read(name: string, asOf: string, loadedOnly: boolean): LiftStrength {
  const lift = theLift(name);
  const plan = planLifts();
  const base = {
    exercise: lift?.name ?? name,
    exercise_id: lift?.id ?? null,
    variant_key: `${normalizedExerciseKey(lift?.name ?? name)}|`,
    in_plan: lift != null && (plan.ways.has(lift.id) || plan.keys.has(resolveExerciseName(lift.name).key)),
    goal: null,
  };
  const all = lift ? seriesOf(lift, asOf, loadedOnly) : [];
  const last_trained = all.at(-1)?.date ?? null;
  const timed = lift?.mode === "timed";
  const current = lift && !timed ? currentVariant(all, plan.ways.get(lift.id), asOf) : null;
  if (!lift || !current)
    return {
      ...base,
      ...EMPTY,
      scale: timed ? "timed" : "load",
      why: "too_few",
      exposures_28d: 0,
      last_trained,
      points: timed ? [] : all.map(pointOf),
    };

  const own = all.filter((day) => sameVariant(day, current) && day.est != null);
  let counted = own.filter((day) => day.counts);
  const dead = back(asOf, LONG_WINDOW_DAYS);
  const fresh = back(asOf, FRESH_DAYS);
  // Someone who always leaves plenty in the tank still stands somewhere: with no other work to
  // go by, the lighter days give a rough number and never a direction.
  const onlyLight =
    !counted.some((day) => day.date >= dead) && own.some((day) => day.excluded === "eased" && day.date >= dead);
  if (onlyLight) counted = own.filter((day) => day.excluded === "eased");
  const newest = counted.at(-1) ?? null;
  const alive = newest != null && newest.date >= dead;
  // Quiet for a month or more: the last three as they stood then, said with their date.
  const standing = alive ? standingExposures(counted, newest.date >= fresh ? asOf : newest.date) : [];
  const stale = !alive || newest.date < fresh;
  const other = all.some((day) => day.est != null && !sameVariant(day, current));

  let now: LiftStrength["now"] = null;
  if (standing.length) {
    const est = round1(median(standing.map((day) => day.est!))!);
    const spread = Math.max(...standing.map((day) => estimateBand(day.reps, creditedRir(day)))) * est;
    const recent = counted.filter((day) => day.date >= fresh);
    const confidence: StrengthConfidence = stale
      ? "stale"
      : onlyLight || (other && counted.length < NOW_EXPOSURES)
        ? "rough"
        : standing.some((day) => day.tested || day.reps <= 3)
          ? "measured"
          : recent.filter((day) => effectiveReps(day.reps, creditedRir(day)) <= 10).length >= 2
            ? "good"
            : "rough";
    now = {
      est,
      low: round1(est - spread),
      high: round1(est + spread),
      date: newest!.date,
      confidence,
      exposures: standing.length,
      top: { weight: newest!.weight, reps: newest!.reps },
    };
  }

  const comparable = estimates(counted);
  const readable = !stale && !onlyLight;
  let change = readable ? changeOver(comparable, asOf, NOW_WINDOW_DAYS, { shortHistory: true }) : null;
  // A step back we asked for answered the work before it: lighter work since is not a slide,
  // so a fall is only one when the work SINCE says so: against its own start, or, taken near
  // the limit and no better than what led to the step back, against where the lift had been.
  let steppedBack = false;
  if (change?.direction === "falling") {
    const on = steppedBackOn(lift.name, asOf);
    if (on != null && change.from < on) {
      const since = changeOver(
        comparable.filter((day) => day.date >= on),
        asOf,
        NOW_WINDOW_DAYS,
        { shortHistory: true }
      );
      const hard = standing.every((day) => day.date >= on && day.rir != null && day.rir <= HARD_RIR);
      const led = standingEstimate(comparable, back(on, 1));
      const stillFalling = standing.length >= NOW_EXPOSURES && hard && led != null && now != null && now.est <= led;
      steppedBack = since == null && !stillFalling;
      if (since || !stillFalling) change = since;
    }
  }
  const direction: StrengthDirection = change?.direction ?? "unknown";
  const long = readable ? (changeOver(comparable, asOf, LONG_WINDOW_DAYS) ?? null) : null;
  const inWindow = own.filter((day) => day.date >= fresh);
  const offPlan = !base.in_plan && plan.names.length > 0;
  const why: StrengthWhy = offPlan
    ? "off_plan"
    : recoveryWeekRunning(asOf)
      ? "recovery_week"
      : !own.some((day) => day.date >= fresh)
        ? "layoff"
        : direction === "unknown" && other && !steppedBack && !onlyLight
          ? "variant_changed"
          : inWindow.length && inWindow.every((day) => day.excluded === "away")
            ? "away_equipment"
            : onlyLight || steppedBack || inWindow.every((day) => day.excluded === "eased")
              ? "deliberately_light"
              : direction === "unknown"
                ? "too_few"
                : null;
  const spoken = (day: Day) => day.counts || day.excluded === "away" || (onlyLight && day.excluded === "eased");
  const best = bestDay(all.filter((day) => day.scale === current.scale && spoken(day)));
  const recentBest = bestDay(own.filter((day) => day.date > dead && spoken(day)));
  return {
    ...base,
    variant_key: variantKey(lift, current),
    scale: current.scale,
    now,
    best: best && { est: best.est!, date: best.date, variant_key: best.variant_key, away: best.excluded === "away" },
    best_recent: recentBest && { est: recentBest.est!, date: recentBest.date, away: recentBest.excluded === "away" },
    direction,
    change: change && plain(change),
    change_long: long && plain(long),
    why,
    exposures_28d: counted.filter((day) => day.date >= fresh).length,
    last_trained,
    points: all.map((day) =>
      pointOf(day.counts && !sameVariant(day, current) ? { ...day, counts: false, excluded: "other_variant" } : day)
    ),
  };
}

const pointOf = ({
  date,
  weight,
  reps,
  rir,
  est,
  band,
  counts,
  excluded,
  variant_key,
  proven,
}: Day): LiftStrengthPoint => ({
  date,
  weight,
  reps,
  rir,
  est,
  band,
  counts,
  excluded,
  variant_key,
  ...(proven ? { proven } : {}),
});

const dayOf = (asOf?: string): string => {
  const day = String(asOf ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : localDateISO();
};

function strengthOf(name: string, asOf: string, loadedOnly: boolean): LiftStrength {
  // In a scope of its own when no request is around it: a history asks one question per session.
  return runWithBrainSnapshot(() =>
    requestMemo(
      `lift_strength:${asOf}:${loadedOnly ? "load" : "all"}:${name}`,
      () => frozen(read(name, asOf, loadedOnly)),
      asIs
    )
  );
}

/** One lift's strength on a day. Frozen: read it, never write to it. */
export function liftStrength(exercise: string, asOf?: string): LiftStrength {
  const day = dayOf(asOf);
  const own = strengthOf(String(exercise ?? ""), day, false);
  const goal = own.exercise_id == null ? null : liftGoal(own, day);
  return goal ? Object.freeze({ ...own, goal: Object.freeze(goal) }) : own;
}

/** Every lift the plan carries or a live goal names, plan order first. */
export function liftStrengths(asOf?: string): LiftStrength[] {
  const goals = [...liftGoals().values()].filter((row) => row.status === "active").reverse();
  const out = new Map<string, LiftStrength>();
  for (const name of [...planLifts().names, ...goals.map((row) => row.exercise)]) {
    const one = liftStrength(name, asOf);
    if (!out.has(one.exercise)) out.set(one.exercise, one);
  }
  return [...out.values()];
}

// ---------- the goal ----------

export interface GoalObjective {
  exercise: string;
  exercise_key: string;
  target_kind?: string | null;
  target_est_1rm: number;
  status?: string | null;
}

/** A lift read on its added weight alone: what a goal in pounds is a goal of. */
export const loadedStrength = (exercise: string, asOf?: string): LiftStrength =>
  strengthOf(String(exercise ?? ""), dayOf(asOf), true);

/** The days from `since` on that a set of this lift was done at `load` or more. */
export function daysLiftedAt(exercise: string, load: number, since = ""): string[] {
  const lift = theLift(exercise);
  const rows = lift ? setRows(lift).filter((row) => Number(row.weight) >= load && row.date >= since) : [];
  return [...new Set(rows.map((row) => row.date))];
}

/** The lift a goal is read on: its own, or the one a recorded swap put in its place. In pounds on the bar. */
export function goalLiftStrength(objective: GoalObjective, asOf?: string): LiftStrength {
  return loadedStrength(strengthObjectiveCarry(objective)?.exercise ?? objective.exercise, asOf);
}

/** This close under an old best is back at it. */
const BACK_AT = 0.02;

/**
 * The old best a climbing lift has not passed yet: work regained is not progress. Their usual
 * equipment only, done the same way, older than the six weeks a "now" is read from. Null when
 * the best is recent, or passed.
 */
export function regaining(lift: LiftStrength, asOf: string): { date: string; back: boolean } | null {
  if (!lift.now) return null;
  const counted = lift.points.filter((point) => point.counts && point.est != null);
  const best = counted.reduce<LiftStrengthPoint | null>((top, one) => (!top || one.est! > top.est! ? one : top), null);
  if (!best || best.date >= back(asOf, NOW_WINDOW_DAYS) || lift.now.est > best.est!) return null;
  return { date: best.date, back: lift.now.est >= best.est! * (1 - BACK_AT) };
}

/** Under this many exposures of a lift the week does not carry, its goal is not being trained. */
const OFF_PLAN_MIN_EXPOSURES = 2;
const FLAT_CHANGE_PCT = 2;
const BACK_CHANGE_PCT = -3;
const FLAT_MIN_EXPOSURES = 6;

/** How a goal is going, on the lift that carries it: over twelve weeks where there are twelve. */
export function goalStanding(objective: GoalObjective, asOf?: string): StrengthGoalRead {
  const day = dayOf(asOf);
  const lift = goalLiftStrength(objective, day);
  const target = Number(objective.target_est_1rm);
  const over = lift.change_long ?? lift.change;
  const span = over
    ? lift.points.filter((point) => point.counts && point.date >= over.from && point.date <= over.to).length
    : 0;
  let state: StrengthGoalState;
  if (objective.status === "archived") state = "set_aside";
  else if (
    (lift.last_trained ?? "") < back(day, FRESH_DAYS) ||
    (!lift.in_plan && lift.exposures_28d < OFF_PLAN_MIN_EXPOSURES)
  )
    state = "untrained";
  else if (!over) state = "unknown";
  else if (over.pct <= BACK_CHANGE_PCT || lift.direction === "falling") state = "back";
  else if (regaining(lift, day)) state = "flat";
  else if (over.pct >= FLAT_CHANGE_PCT) state = "moving";
  else state = span >= FLAT_MIN_EXPOSURES ? "flat" : "unknown";
  return {
    target,
    gap: lift.now ? round1(Math.max(0, target - lift.now.est)) : target,
    pace_lb_wk: state === "moving" ? perWeek(over) : null,
    state,
  };
}

/** The newest standing goal per lift that is a weight, by the lift's key. */
function liftGoals(): ReadonlyMap<string, GoalObjective> {
  return requestMemo(
    "lift_goals",
    () => {
      const rows = db
        .prepare(
          `SELECT exercise, exercise_key, target_kind, target_est_1rm, status FROM strength_objectives
            WHERE status <> 'superseded' ORDER BY id`
        )
        .all() as unknown as GoalObjective[];
      const newest = new Map(rows.map((row) => [row.exercise_key, row]));
      for (const [key, row] of newest)
        if (row.status === "completed" || row.target_kind === "bodyweight_reps") newest.delete(key);
      return newest;
    },
    asIs
  );
}

function liftGoal(lift: LiftStrength, asOf: string): StrengthGoalRead | null {
  const goal = liftGoals().get(normalizedExerciseKey(lift.exercise));
  return goal ? goalStanding(goal, asOf) : null;
}

/**
 * Does this day prove the goal? The weight itself was lifted, or the estimate clears it with
 * room to spare. A return to their own best is matched by doing it again: that target was an
 * estimate to begin with. A light or eased day proves only by its reps as done.
 */
export function provesTarget(
  point: Pick<LiftStrengthPoint, "weight" | "est" | "band"> & Partial<Pick<LiftStrengthPoint, "reps" | "excluded">>,
  objective: Pick<GoalObjective, "target_est_1rm" | "target_kind">
): boolean {
  const target = Number(objective.target_est_1rm);
  if (point.weight >= target) return true;
  const room = objective.target_kind === "return_to_personal_best" ? 0 : (point.band ?? 0);
  const est =
    isLightness(point.excluded) && point.weight > 0 && point.reps != null
      ? round1(estimateMax(point.weight, point.reps))
      : point.est;
  return est != null && est - room >= target;
}

// ---------- a new best ----------

/**
 * Is this logged set a new best of the lift, done the way it was done? Loaded work only. It
 * has to clear the best before it by more than half its own band, or simply be more: as heavy
 * for more reps, or heavier for as many. `against` keeps it to earlier days (a session read);
 * by default every set logged before it does. Null when the lift has nothing before it at all.
 * A set of a light or eased session stands on its reps as done, on both sides of the question.
 */
export function isNewBest(setId: number, opts: { against?: "earlier_days" | "earlier_sets" } = {}): boolean | null {
  const mine = db
    .prepare(
      `SELECT ls.id AS id, ls.weight AS weight, ls.reps AS reps, ls.rir AS rir, s.date AS date, e.name AS name
         FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id JOIN exercises e ON e.id = ls.exercise_id WHERE ls.id = ?`
    )
    .get(setId) as
    | { id: number; weight: number | null; reps: number | null; rir: number | null; date: string; name: string }
    | undefined;
  const lift = mine && theLift(mine.name);
  if (!mine || !lift || !(Number(mine.weight) > 0) || !(Number(mine.reps) > 0)) return false;
  const rows = setRows(lift).filter((row) => Number(row.weight) > 0);
  const notes = wayNotes();
  const wayOf = (row: SetRow) =>
    joinTokens([
      ...(row.variant_key ? row.variant_key.split("+") : []),
      ...(notes.has(row.session_id) ? sessionNoteTokens(lift.name, notes.get(row.session_id)) : []),
      ...executionTokensFor(lift.name, row.note),
    ]);
  const own = rows.find((row) => Number(row.id) === Number(setId));
  if (!own) return false;
  const way = wayOf(own);
  const others = rows.filter((row) => (opts.against === "earlier_days" ? row.date < own.date : row.id < own.id));
  if (!others.length) return null;
  const before = others.filter((row) => wayOf(row) === way);
  if (!before.length) return false;
  // Whether a day was eased is a read of its own, and this runs at every set logged: it is
  // asked only when the answer could turn the result.
  const bare = (row: SetRow): Effort => (row.rir ? { ...row, rir: 0 } : row);
  if (!beats(own, before.map(bare))) return false;
  if (beats(bare(own), before)) return true;
  const isEasy = (session: number): boolean =>
    allLight(workingSets(rows.filter((row) => row.session_id === session))) ||
    exposureEasing(session, lift.name) != null;
  const asCounted = (row: SetRow): Effort => (row.rir && isEasy(row.session_id) ? bare(row) : row);
  // Highest first, and only until no set left could raise the bar.
  const raw = (set: Effort) => estimateMax(Number(set.weight), set.reps, set.rir);
  let bar = 0;
  const counted = [...before]
    .sort((a, b) => raw(b) - raw(a))
    .map((row) => {
      if (raw(row) <= bar) return row;
      const set = asCounted(row);
      bar = Math.max(bar, raw(set));
      return set;
    });
  return beats(asCounted(own), counted);
}

type Effort = { weight: number | null; reps: number; rir: number | null };
function beats(own: Effort, before: readonly Effort[]): boolean {
  const est = (set: Effort) => estimateMax(Number(set.weight), set.reps, set.rir);
  const top = before.reduce((best, set) => (est(set) > est(best) ? set : best));
  const more = before.every(
    (set) =>
      Number(set.weight) < Number(own.weight) || (Number(set.weight) === Number(own.weight) && set.reps < own.reps)
  );
  if (more && own.reps >= top.reps && Number(own.weight) >= Number(top.weight)) return true;
  return est(own) - est(top) > (est(own) * estimateBand(own.reps, own.rir)) / 2;
}

/** The days a loaded lift set a new best by that rule, oldest first; its first day is none. */
export function newBestDays(read: LiftStrength): string[] {
  const loaded = read.points.flatMap((point) => {
    if (!(point.weight > 0) || point.est == null) return [];
    if (!point.proven && !isLightness(point.excluded)) return [point];
    return [{ ...point, rir: point.rir == null ? null : 0 }];
  });
  return loaded
    .filter((point, i) => {
      const before = loaded.slice(0, i).filter((one) => one.variant_key === point.variant_key && one.date < point.date);
      return before.length > 0 && beats(point, before);
    })
    .map((point) => point.date);
}
