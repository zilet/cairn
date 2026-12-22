// The follow-the-plan harness: an invented athlete reads the plan every Monday and runs it exactly
// as written, week after week, so what the race ladder SHOWS can be held against what the engine
// ASKS once it is followed. No wellness data unless a case adds some: every brake stays quiet and
// the numbers are the build's own.
import { afterEach, mock } from "node:test";
import { raceBuild } from "../dist/repo/race-build.js";
import { weeklyRunPlan } from "../dist/repo/run-progression.js";
import { repo, resetTables } from "./_seed.js";

export const MONDAY = "2026-09-14";
export const shift = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);
/** The Sunday of the week `weeks` calendar weeks after the first Monday. */
export const raceIn = (weeks) => shift(MONDAY, 7 * weeks + 6);
export const round1 = (n) => Math.round(n * 10) / 10;

afterEach(() => mock.timers.reset());

/** Noon in New York on `iso`: the same calendar day in every zone the suite runs in. */
export function clockAt(iso) {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: Date.parse(`${iso}T16:00:00Z`) });
}

const EASY_TWO_LONG = [
  [2, "easy"],
  [4, "quality"],
  [0, "long"],
];
const FOUR = [
  [2, "easy"],
  [4, "quality"],
  [5, "easy"],
  [0, "long"],
];
const FIVE = [
  [1, "easy"],
  [2, "quality"],
  [4, "easy"],
  [5, "easy"],
  [0, "long"],
];

/** Invented athletes. `runs` is the ordinary week behind them: [days after Monday, km]. */
export const PEOPLE = {
  halfThree: { age: 44, role: "supporting", km: 21.1, weeks: 14, target: "sub-1:55", days: EASY_TWO_LONG, runs: [[1, 6], [3, 6], [6, 11]], pace: 5.9, ride: true, lifts: true },
  halfFour: { age: 35, role: "primary", km: 21.1, weeks: 12, target: "sub-2:00", days: FOUR, runs: [[1, 6], [3, 7], [4, 5], [6, 12]], pace: 6 },
  tenK: { age: 30, role: "primary", km: 10, weeks: 10, target: "sub-55", days: EASY_TWO_LONG, runs: [[1, 4], [3, 4], [6, 7]], pace: 6 },
  marathonFive: { age: 38, role: "primary", km: 42.2, weeks: 18, target: "sub-4:00", days: FIVE, runs: [[0, 6], [1, 7], [3, 5], [4, 4], [6, 18]], pace: 5.9 },
  marathonFirst: { age: 45, role: "co_primary", km: 42.2, weeks: 20, target: "finish", days: EASY_TWO_LONG, runs: [[1, 6], [3, 7], [6, 12]], pace: 6.5 },
  marathonSlow: { age: 52, role: "primary", km: 42.2, weeks: 16, target: "finish", days: [[2, "easy"], [4, "easy"], [5, "easy"], [0, "long"]], runs: [[1, 5], [3, 6], [4, 5], [6, 14]], pace: 7.75 },
  marathonShort: { age: 33, role: "primary", km: 42.2, weeks: 8, target: "finish", days: EASY_TWO_LONG, runs: [[1, 5], [3, 5], [6, 10]], pace: 6.2 },
  beginnerTenK: { age: 29, role: "primary", km: 10, weeks: 12, target: "finish", days: [[2, "easy"], [4, "easy"], [0, "long"]], runs: [[1, 2.5], [3, 2.5], [6, 3]], pace: 7.2, history: 4 },
  olderHalfFinish: { age: 67, role: "primary", km: 21.1, weeks: 16, target: "finish", days: [[2, "easy"], [4, "easy"], [0, "long"]], runs: [[1, 5], [3, 5], [6, 10]], pace: 7 },
  twoRuns: { age: 41, role: "supporting", km: 21.1, weeks: 14, target: "finish", days: [[3, "quality"], [0, "long"]], runs: [[2, 5], [6, 9]], pace: 6.1, ride: true, lifts: true },
  marathonHigh: { age: 36, role: "primary", km: 42.2, weeks: 14, target: "sub-3:15", days: FIVE, runs: [[0, 10], [1, 13], [3, 10], [4, 9], [6, 28]], pace: 4.9 },
  halfFarOff: { age: 44, role: "supporting", km: 21.1, weeks: 40, target: "sub-1:55", days: EASY_TWO_LONG, runs: [[1, 5], [3, 5], [6, 10]], pace: 5.9, ride: true, lifts: true },
  // So little running that the usual 14 weeks cannot reach the half's.
  halfFarSmall: { age: 46, role: "supporting", km: 21.1, weeks: 26, target: "sub-2:20", days: EASY_TWO_LONG, runs: [[1, 2.5], [3, 2.5], [6, 4]], pace: 6.6, lifts: true },
  fiveK: { age: 31, role: "primary", km: 5, weeks: 8, target: "sub-27", days: EASY_TWO_LONG, runs: [[1, 3], [3, 4], [6, 5]], pace: 6 },
  halfCoPrimary: { age: 40, role: "co_primary", km: 21.1, weeks: 10, target: "sub-2:05", days: EASY_TWO_LONG, runs: [[1, 7], [3, 8], [6, 13]], pace: 6.2 },
  marathonFour: { age: 48, role: "primary", km: 42.2, weeks: 16, target: "sub-4:15", days: FOUR, runs: [[1, 8], [3, 10], [4, 7], [6, 20]], pace: 6.1 },
  olderHalfTimed: { age: 67, role: "primary", km: 21.1, weeks: 16, target: "sub-2:30", days: EASY_TWO_LONG, runs: [[1, 5], [3, 5], [6, 10]], pace: 7 },
  // Already running well past what a half leans on.
  halfHigh: { age: 34, role: "primary", km: 21.1, weeks: 12, target: "sub-1:30", days: FIVE, runs: [[0, 12], [1, 14], [3, 13], [4, 11], [6, 20]], pace: 4.9 },
  halfFarLed: { age: 34, role: "primary", km: 21.1, weeks: 40, target: "sub-1:40", days: FOUR, runs: [[1, 10], [3, 10], [4, 10], [6, 15]], pace: 5 },
  // Four runs of one length: no real long run yet.
  halfEven: { age: 36, role: "primary", km: 21.1, weeks: 12, target: "sub-2:00", days: FOUR, runs: [[1, 8], [3, 8], [4, 8], [6, 8.5]], pace: 5.8 },
  // No calendar stated: the engine's own run count, growing with the volume.
  halfUnsaid: { age: 35, role: "primary", km: 21.1, weeks: 12, target: "sub-2:00", days: null, runs: [[1, 6], [3, 7], [6, 12]], pace: 6 },
};

export function setRace(person, { km = person.km, weeks = person.weeks, target = person.target, date } = {}) {
  repo.setProfile({
    endurance_goal: { mode: "race", event: "Invented Race", date: date ?? raceIn(weeks), distance_km: km, target },
  });
}

/** Seed the athlete: `history` weeks of their ordinary week behind them (26 unless said). */
export function seedPerson(person) {
  resetTables(
    "logged_sets", "sessions", "activities", "garmin_activities", "garmin_daily_metrics", "context_events",
    "exercises", "plan_items", "plan_days", "program_blocks", "app_state", "profile"
  );
  clockAt(MONDAY);
  const history = person.history ?? 26;
  for (let back = 1; back <= history; back++) {
    const monday = shift(MONDAY, -7 * back);
    for (const [after, km] of person.runs) run(shift(monday, after), km, person.pace);
    if (person.ride) ride(shift(monday, 5));
  }
  if (person.history == null) run(shift(MONDAY, -7 * 70), 5, person.pace);
  const supporting = person.role === "supporting";
  repo.setProfile({
    age: person.age,
    sex: "male",
    primary_discipline: person.lifts ? "hybrid" : "endurance",
    endurance_sport: "running",
    training_intent: {
      priorities: supporting ? ["strength", "muscle", "longevity", "endurance"] : ["endurance", "longevity"],
      endurance_role: person.role,
    },
    ...(person.days
      ? {
          endurance_schedule: {
            days: person.days.map(([dow, kind]) => ({ dow, kind })),
            ...(person.ride ? { cross_training: [{ dow: 6, sport: "ride" }] } : {}),
            source: "athlete",
            updated_at: MONDAY,
          },
        }
      : {}),
  });
  if (person.km) setRace(person);
  if (person.lifts) {
    const lifts = ["Barbell Bench Press", "Seated Cable Row", "Barbell Back Squat", "Overhead Press"];
    repo.replacePlan(
      ["Push", "Pull", "Lower", "Upper"].map((name, i) => ({
        day_number: i + 1,
        name,
        items: [{ exercise: lifts[i], sets: 3, rep_low: 6, rep_high: 8, target_weight: 100 }],
      }))
    );
    repo.setProfile({
      strength_schedule: { days: [1, 3, 5, 6].map((dow) => ({ dow })), source: "athlete", updated_at: MONDAY },
    });
  }
}

export function run(date, km, pace) {
  repo.addActivity({ type: "run", duration_min: Math.round(km * pace), distance_km: km, date });
}
export function ride(date) {
  repo.addActivity({ type: "ride", duration_min: 90, distance_km: 30, date });
}

/** One Monday's plan, in the figures the cases compare. */
export function readWeek(monday) {
  const plan = weeklyRunPlan(monday);
  const runs = plan.runs.map((r) => ({
    day: r.day_number,
    kind: r.kind_label,
    race: !!r.race,
    km: Number(r.target_distance_km) || 0,
  }));
  const training = runs.filter((r) => !r.race);
  return {
    monday,
    runs,
    km: round1(training.reduce((sum, r) => sum + r.km, 0)),
    long: Math.max(0, ...training.filter((r) => r.kind === "long").map((r) => r.km)),
    race: runs.some((r) => r.race),
    rationale: plan.rationale ?? [],
    feasibility: plan.goal_feasibility ?? null,
  };
}

/** The ladder as shown on `monday`: [{week_start, kind, km, long_km}]. */
export function readLadder(monday) {
  const build = raceBuild(monday);
  return (build.weeks ?? []).map(({ week_start, kind, km, long_km, phase, focus, opens_on }) => ({
    week_start, kind, km, long_km, phase, focus, opens_on,
  }));
}

/**
 * Follow the plan for `weeks` weeks from the first Monday. `live(week, index)` may return the runs
 * really done instead (a missed week, extra running); `before(index, monday)` runs ahead of that
 * Monday's read (a goal moved, an illness logged). `ladders: false` skips the race build reads.
 */
export function follow(person, { weeks = person.weeks + 1, live, before, ladders = true } = {}) {
  seedPerson(person);
  const out = [];
  for (let i = 0; i < weeks; i++) {
    const monday = shift(MONDAY, 7 * i);
    clockAt(monday);
    before?.(i, monday);
    const week = readWeek(monday);
    if (ladders === true || (Array.isArray(ladders) && ladders.includes(i))) week.ladder = readLadder(monday);
    const done = live?.(week, i) ?? week.runs;
    for (const r of done) if (r.km > 0) run(shift(monday, r.day - 1), r.km, r.race ? person.pace * 0.92 : person.pace);
    if (person.ride) ride(shift(monday, 5));
    out.push(week);
  }
  return out;
}

/** The rung `ladder` drew for the week of `monday`, or null. */
export const rungFor = (ladder, monday) => ladder?.find((w) => w.week_start === monday) ?? null;

/** Every fourth Monday reads the ladder too: enough to hold the walk against, cheap enough to run. */
export const LADDER_MONDAYS = [0, 4, 8, 12, 16];

/**
 * Where the week asked for left the week shown: every followed week against the newest ladder read
 * before it. Race week is the race's own (its rung counts a long run the race stands in for).
 * `braked`: the log gave a brake something to read, so only a week ABOVE the shown one is a gap.
 */
export function walkGaps(weeks, { tolerance = 1.5, braked = false } = {}) {
  const gaps = [];
  let shown = null;
  for (const week of weeks) {
    const rung = rungFor(shown, week.monday);
    if (rung && !week.race) {
      const km = round1(week.km - rung.km);
      const long = round1(week.long - rung.long_km);
      const off = (gap) => (braked ? gap : Math.abs(gap)) > tolerance;
      if (off(km) || off(long))
        gaps.push(`${week.monday} ${rung.kind}: asked ${week.km}/${week.long}, shown ${rung.km}/${rung.long_km}`);
    }
    shown = week.ladder ?? shown;
  }
  return gaps;
}

export const biggest = (weeks) => Math.max(...weeks.map((w) => w.km));
export const longest = (weeks) => Math.max(...weeks.map((w) => w.long));
export const shownPeak = (ladder) => Math.max(...ladder.filter((r) => r.kind !== "race").map((r) => r.km));
export const shownLong = (ladder) => Math.max(...ladder.filter((r) => r.kind !== "race").map((r) => r.long_km));
