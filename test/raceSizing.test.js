// Sizing (2026-12-22): how big a race build is follows the race's distance and the person: their run
// days, their own easy pace, a time or only a finish, their age, the running they said a week has
// room for. A marathon used to be built like a half (45 km, longest run 20). Up to the half the
// standard figures are the ones that always stood.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { repo, resetTables } from "./_seed.js";
import { MONDAY as WALK_MONDAY, PEOPLE, seedPerson } from "./_followRacePlan.js";
import { ownEasyPaceMinPerKm, raceSizingFor, rampInputsForRace } from "../dist/repo/race-sizing.js";
import { getEnduranceGoal, raceBuildOpensOn, raceBuildOpensWeeks } from "../dist/repo/profile.js";
import { phaseForWeeks } from "../dist/repo/race-build.js";
import {
  fitDemandKm,
  longPeakTargetKm,
  longStepCeilingKm,
  loweredPeakWeekCapKm,
  peakLongKm,
  peakTargetKm,
  peakWeeklyKm,
  raceRampFitFor,
  rampDownWeekEvery,
  rampTaperWeeks,
} from "../dist/repo/run-ramp.js";

const MARATHON = 42.2;
const HALF = 21.1;
const MONDAY = "2026-09-14";
const shift = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);

beforeEach(() => resetTables("activities", "garmin_activities", "garmin_daily_metrics", "profile"));

// ── the pure table ──────────────────────────────────────────────────────────

test("a marathon's peak week follows the runs it is made of, off a 30 km long run", () => {
  assert.equal(peakLongKm(MARATHON), 30);
  assert.equal(peakWeeklyKm(MARATHON, { run_days: 3 }), 54.5);
  assert.equal(peakWeeklyKm(MARATHON, { run_days: 4 }), 60);
  assert.equal(peakWeeklyKm(MARATHON, { run_days: 5 }), 65);
  assert.equal(peakWeeklyKm(MARATHON, { run_days: 6 }), 65);
  assert.equal(peakWeeklyKm(MARATHON), 60, "unknown run days read as four");
});

test("no build's own long run asks for more than three hours at the athlete's easy pace", () => {
  assert.equal(peakLongKm(MARATHON, { easy_pace_min_per_km: 7.75 }), 23.2);
  assert.equal(peakWeeklyKm(MARATHON, { easy_pace_min_per_km: 7.75, run_days: 4 }), 46.4);
  assert.equal(peakLongKm(MARATHON, { easy_pace_min_per_km: 5.5 }), 30, "a quicker pace changes nothing");
  assert.equal(peakLongKm(HALF, { easy_pace_min_per_km: 11 }), 16.4);
  assert.equal(longPeakTargetKm(MARATHON, 24, { sizing: { easy_pace_min_per_km: 7.75 } }, 24), 24, "never under a run taken well");
});

test("a half with a time on it climbs to 20; without one, and every 10K, stands as it did", () => {
  assert.equal(peakLongKm(HALF, { time_target: true }), 20);
  assert.equal(peakLongKm(HALF, {}), 17.9);
  assert.equal(peakWeeklyKm(HALF, { time_target: true, run_days: 5 }), 42.2);
  for (const run_days of [null, 2, 3, 4, 5, 6]) {
    for (const time_target of [true, false]) {
      assert.equal(peakWeeklyKm(10, { run_days, time_target }), 22);
      assert.equal(peakLongKm(10, { run_days, time_target }), 8.5);
    }
  }
});

test("a race only to be finished asks a little less", () => {
  assert.equal(peakWeeklyKm(10, { finish_only: true }), 17.6);
  assert.equal(peakWeeklyKm(HALF, { finish_only: true }), 33.8);
  assert.equal(peakLongKm(HALF, { finish_only: true }), 16.1);
  assert.equal(peakWeeklyKm(MARATHON, { finish_only: true, run_days: 4 }), 54);
  assert.equal(peakLongKm(MARATHON, { finish_only: true }), 30);
});

test("the fit is read against the week those run days can carry", () => {
  assert.equal(fitDemandKm(HALF, { run_days: 3 }), 37.1);
  assert.equal(fitDemandKm(HALF, { run_days: 2 }), 26.7);
  assert.equal(fitDemandKm(HALF, { run_days: 4 }), 42.2);
  assert.equal(fitDemandKm(MARATHON, { run_days: 3 }), 54.5);
  assert.equal(raceRampFitFor(44.9, 45), "fits");
  assert.equal(raceRampFitFor(43.9, 45), "stretch");
});

test("a longer race never asks for less, 15 to 45 km", () => {
  for (const sizing of [{}, { run_days: 3 }, { run_days: 5 }, { time_target: true }, { finish_only: true }]) {
    let week = 0;
    let long = 0;
    for (let km = 15; km <= 45; km += 0.5) {
      const w = peakWeeklyKm(km, sizing);
      const l = peakLongKm(km, sizing);
      assert.ok(w >= week, `${km} km ${JSON.stringify(sizing)}: week ${w} under ${week}`);
      assert.ok(l >= long, `${km} km ${JSON.stringify(sizing)}: long ${l} under ${long}`);
      week = w;
      long = l;
    }
    assert.ok(week <= 65 && long <= 30);
  }
});

test("an ultra is held at the marathon's figures, never grown past them", () => {
  assert.equal(peakWeeklyKm(80), 60);
  assert.equal(peakLongKm(80), 30);
});

test("past 20 km a long run grows by at most 3 km; under it the step is the one that stood", () => {
  assert.equal(longStepCeilingKm(26), 29);
  assert.equal(longStepCeilingKm(20), 23);
  assert.equal(longStepCeilingKm(16), 18.4);
  assert.equal(longStepCeilingKm(16, { long_step: 1.08 }), 17.3);
});

test("two taper weeks only past the half, and a lesson never shortens them", () => {
  assert.equal(rampTaperWeeks({ sizing: { taper_weeks: 2 } }), 2);
  assert.equal(rampTaperWeeks({ taper_weeks: 1, sizing: { taper_weeks: 2 } }), 2);
  assert.equal(rampTaperWeeks({ sizing: {} }), 1);
  assert.equal(rampTaperWeeks(null), 1);
  assert.equal(rampDownWeekEvery({ sizing: { down_week_every: 3 } }), 3);
  assert.equal(rampDownWeekEvery({ down_week_every: 4, sizing: { down_week_every: 3 } }), 3);
  assert.equal(rampDownWeekEvery(null), 4);
});

test("a stated weekly ceiling is a hard one, like a lowered peak; room to spare changes nothing", () => {
  assert.equal(loweredPeakWeekCapKm(HALF, { sizing: { weekly_cap_km: 31 } }), 31);
  assert.equal(peakTargetKm(HALF, 25, { sizing: { weekly_cap_km: 31 } }), 31);
  assert.equal(loweredPeakWeekCapKm(HALF, { sizing: { weekly_cap_km: 60 } }), null);
  assert.equal(loweredPeakWeekCapKm(HALF, { peak_week_cap_km: 35, sizing: { weekly_cap_km: 31 } }), 31);
});

test("a marathon's build opens 18 weeks out, with a longer sharpen and taper", () => {
  assert.equal(raceBuildOpensWeeks(MARATHON), 18);
  assert.equal(raceBuildOpensWeeks(HALF), 14);
  assert.equal(raceBuildOpensWeeks(10), 10);
  assert.deepEqual([19, 18, 7, 6, 4, 3, 0, -1].map((w) => phaseForWeeks(w, MARATHON)), [
    "base", "build", "build", "sharpen", "sharpen", "taper", "taper", "past",
  ]);
  assert.deepEqual([15, 14, 6, 5, 3, 2].map((w) => phaseForWeeks(w, HALF)), [
    "base", "build", "build", "sharpen", "sharpen", "taper",
  ]);
  // The goal's own phase, the opening Monday and the projected weeks are one count.
  const date = shift(MONDAY, 7 * 18 + 6);
  repo.setProfile({ endurance_goal: { mode: "race", event: "Invented Marathon", date, distance_km: MARATHON } });
  const opens = raceBuildOpensOn({ date, distance_km: MARATHON });
  assert.equal(getEnduranceGoal(opens).phase, "build");
  assert.equal(getEnduranceGoal(shift(opens, -7)).phase, "base");
});

// ── the person, off what is on record ───────────────────────────────────────

const run = (date, km, pace, extra = {}) =>
  repo.addActivity({ type: "run", duration_min: Math.round(km * pace), distance_km: km, date, ...extra });
const weeksOf = (weeks, runs) => {
  for (let back = 1; back <= weeks; back++)
    for (const [after, km, pace] of runs) run(shift(MONDAY, -7 * back + after), km, pace);
};
const size = (goal, opts) => raceSizingFor({ distance_km: HALF, ...goal }, MONDAY, opts);
const days = (list) =>
  repo.setProfile({ endurance_schedule: { days: list, source: "athlete", updated_at: MONDAY } });

test("run days are the ones they stated, an optional one left out, else the ones they run", () => {
  assert.equal(size({}).run_days, null, "nothing on record is nothing known");
  weeksOf(6, [[0, 6, 6], [2, 6, 6], [4, 6, 6], [6, 12, 6]]);
  assert.equal(size({}).run_days, 4);
  days([{ dow: 2, kind: "easy" }, { dow: 4, kind: "quality" }, { dow: 6, kind: "easy", optional: true }, { dow: 0, kind: "long" }]);
  assert.equal(size({}).run_days, 3);
});

test("running that supports the lifting is sized on three runs at most", () => {
  repo.setProfile({ training_intent: { priorities: ["strength", "endurance"], endurance_role: "supporting" } });
  days([1, 2, 4, 5, 0].map((dow) => ({ dow, kind: "easy" })));
  assert.equal(size({}).run_days, 3);
});

test("easy pace is the median of recent runs that were neither hard, short nor a race", () => {
  run(shift(MONDAY, -2), 8, 6);
  run(shift(MONDAY, -4), 8, 6.5);
  assert.equal(ownEasyPaceMinPerKm(MONDAY), null, "two runs are not a pace");
  run(shift(MONDAY, -6), 8, 7);
  assert.equal(ownEasyPaceMinPerKm(MONDAY), 6.5);
  run(shift(MONDAY, -7), 8, 4.5, { text: "Threshold intervals" });
  run(shift(MONDAY, -8), 2, 4);
  run(shift(MONDAY, -60), 8, 4);
  run(shift(MONDAY, 1), 8, 4);
  assert.equal(ownEasyPaceMinPerKm(MONDAY), 6.5);
});

test("a target is a time only when it names one", () => {
  const read = (target) => {
    const s = size({ target });
    return s.time_target ? "time" : s.finish_only ? "finish" : "standard";
  };
  for (const t of ["sub-2:00", "1:50", "finish under 2:10", "2h05", "105 min", "sub 2", "4:55/km", "8:30/mi", "under 2 hours"])
    assert.equal(read(t), "time", t);
  for (const t of ["finish", "just finish", "Complete it", "finish 13.1 miles", "get round"]) assert.equal(read(t), "finish", t);
  for (const t of ["", null, "enjoy the day"]) assert.equal(read(t), "standard", String(t));
});

test("from 65 a reset comes every third week; an unknown age changes nothing", () => {
  assert.equal(size({}).down_week_every, null);
  repo.setProfile({ age: 64 });
  assert.equal(size({}).down_week_every, null);
  repo.setProfile({ age: 65 });
  assert.equal(size({}).down_week_every, 3);
});

test("a weekly limit reads in km, or in minutes at their own easy pace, and names itself", () => {
  weeksOf(3, [[1, 6, 6], [3, 6, 6], [6, 10, 6]]);
  const byTime = size({ target: "sub-2:00" }, { weeklyCap: { minutes: 180 } });
  assert.equal(byTime.weekly_cap_km, 30);
  assert.equal(size({}, { weeklyCap: { minutes: 180, km: 25 } }).weekly_cap_km, 25);
  assert.deepEqual(byTime.sized_on, [
    { on: "run_days", value: 3 },
    { on: "stated_time", value: 30 },
    { on: "time_target", value: null },
  ]);
  assert.equal(rampInputsForRace({ distance_km: HALF }, MONDAY, { weeklyCap: { km: 30 } }).sizing.weekly_cap_km, 30);
});

test("the facts a build is sized on are named only when they move it", () => {
  repo.setProfile({ age: 67 });
  weeksOf(6, [[1, 5, 8], [3, 5, 8], [4, 5, 8], [6, 14, 8]]);
  const s = raceSizingFor({ distance_km: MARATHON, target: "finish" }, MONDAY);
  assert.deepEqual(
    s.sized_on.map((f) => f.on),
    ["long_run_time", "finish_only", "age"]
  );
  assert.equal(s.sized_on[0].value, 22.5);
  assert.equal(s.taper_weeks, 2);
});

test("a race with no ramp, or no distance, is not sized", () => {
  assert.equal(raceSizingFor({ distance_km: 5 }, MONDAY), null);
  assert.equal(raceSizingFor({}, MONDAY), null);
  assert.equal(raceSizingFor(null, MONDAY), null);
  assert.equal(rampInputsForRace({ distance_km: 5 }, MONDAY), null);
});

test("the sizing reads the same from every morning of a week", () => {
  weeksOf(6, [[1, 6, 6], [3, 6, 6], [6, 12, 6]]);
  const monday = JSON.stringify(size({}));
  run(shift(MONDAY, 1), 20, 4);
  assert.equal(JSON.stringify(raceSizingFor({ distance_km: HALF }, shift(MONDAY, 4))), monday);
});

test("an affirmed weight cut eases a marathon build only; a half, and anyone out of a cut, is unchanged", () => {
  seedPerson({ ...PEOPLE.marathonFive });
  const goal = { distance_km: 42.2, target: "sub-4:00" };
  const plain = raceSizingFor(goal, WALK_MONDAY);
  assert.equal(plain.finish_only, false);
  const half = { distance_km: 21.1, target: "sub-2:00" };
  const plainHalf = raceSizingFor(half, WALK_MONDAY);
  repo.setProfile({ weight_lb: 190, goal_weight_lb: 170, goal_mode: "lose" });
  const cut = raceSizingFor(goal, WALK_MONDAY);
  assert.deepEqual([cut.weight_cut, cut.finish_only, cut.time_target], [true, false, plain.time_target]);
  const cutHalf = raceSizingFor(half, WALK_MONDAY);
  assert.equal(cutHalf.weight_cut, false);
  assert.deepEqual(cutHalf, plainHalf);
  assert.ok(cut.sized_on.some((f) => f.on === "weight_cut") && !cut.sized_on.some((f) => f.on === "finish_only"));
  assert.ok(peakWeeklyKm(42.2, cut) < peakWeeklyKm(42.2, plain));
  assert.equal(peakLongKm(42.2, cut), 26);
  repo.setProfile({ weight_lb: 170, goal_weight_lb: 170, goal_mode: "maintain" });
  assert.deepEqual(raceSizingFor(goal, WALK_MONDAY), plain);
});
