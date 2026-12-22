// Golden weeks: what planning a week around the person must NOT change.
//
// Easy runs sized from the person's usual run, and a leg day kept off the eve of a hard
// cross-training day, are changes to two narrow weeks (every run easy; a known non-run
// day that loads the legs). These three people have neither, so their run plan, race
// ladder and lifting week stay exactly as they were. The values in
// test/fixtures/week-plan-golden.json were captured on the build before that change;
// refresh them only for a deliberate change to the engine:
//   UPDATE_WEEK_GOLDEN=1 node test/run.mjs test/weekPlanGolden.test.js
// Synthetic fixtures only.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { repo } from "./_seed.js";
import { raceBuild } from "../dist/repo/race-build.js";
import { strengthPlanDayOn, thisWeekPlanDayMap } from "../dist/repo/plan-selection.js";
import { stressBudgetSnapshot } from "../dist/repo/stress-budget.js";
import { resetLiveWeekTables, run, seedHistory, seedProfile } from "./_liveWeekFixture.js";

const FILE = fileURLToPath(new URL("./fixtures/week-plan-golden.json", import.meta.url));
const UPDATE = process.env.UPDATE_WEEK_GOLDEN === "1";

beforeEach(resetLiveWeekTables);

const lift = (exercise) => ({ exercise, sets: 3, rep_low: 6, rep_high: 8, target_weight: 100 });
const DAYS = [
  ["Push A", ["Barbell Bench Press", "Triceps Pushdown"]],
  ["Squat", ["Back Squat", "Leg Extension", "Standing Calf Raise"]],
  ["Upper", ["Barbell Row", "Barbell Curl"]],
  ["Hinge", ["Deadlift", "Leg Curl"]],
  ["Push B", ["Overhead Press", "Lat Pulldown"]],
];

function seedPlan() {
  for (const [name, muscle_group] of [
    ["Barbell Bench Press", "chest"],
    ["Triceps Pushdown", "triceps"],
    ["Back Squat", "quads"],
    ["Leg Extension", "quads"],
    ["Standing Calf Raise", "calves"],
    ["Barbell Row", "back"],
    ["Barbell Curl", "biceps"],
    ["Deadlift", "hamstrings"],
    ["Leg Curl", "hamstrings"],
    ["Overhead Press", "shoulders"],
    ["Lat Pulldown", "back"],
  ])
    repo.upsertExercise({ name, muscle_group, mode: "reps" });
  DAYS.forEach(([name, names], i) => repo.savePlanDay(i + 1, name, name, names.map(lift)));
  repo.setProfile({
    strength_schedule: { days: [1, 2, 3, 4, 5].map((dow) => ({ dow })), source: "athlete" },
  });
}

function logDay(date, dayNumber) {
  for (let i = 0; i < 3; i++)
    repo.logSetByName({ date, exercise: DAYS[dayNumber - 1][1][0], weight: 100, reps: 7, day_number: dayNumber });
}

function runWeek(date) {
  const plan = repo.weeklyRunPlan(date);
  return {
    runs: (plan.runs ?? []).map((r) => [r.kind_label, r.day_number, r.label, r.target_distance_km, r.target_duration_min]),
    rationale: plan.rationale ?? null,
  };
}

function liftWeek(date) {
  const week = thisWeekPlanDayMap(date);
  return {
    days: [...week.map.entries()].map(([dow, day]) => [dow, day.day_number]),
    swaps: week.key_run_swaps ?? null,
  };
}

// The stress budget's gather half for the day each date's weekday carries.
const budget = (role) => (date) => {
  const day = strengthPlanDayOn(date);
  const items = day ? DAYS[day.day_number - 1][1].map((exercise) => ({ exercise, kind: "strength" })) : [];
  return [date, stressBudgetSnapshot(date, { dayType: "training", planItems: items, enduranceRole: role }) ?? null];
};

function check(name, got) {
  const plain = JSON.parse(JSON.stringify(got));
  const all = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
  if (UPDATE) {
    all[name] = plain;
    writeFileSync(FILE, `${JSON.stringify(all, null, 1)}\n`);
    return;
  }
  assert.deepEqual(plain, all[name]);
}

const LIFT_LOG = [
  ["2026-09-28", 1],
  ["2026-09-29", 2],
  ["2026-09-30", 3],
  ["2026-10-01", 4],
  // Off the order: the hinge day's slot went to Push B, so the ring moves on from there.
  ["2026-10-05", 1],
  ["2026-10-06", 5],
];

test("a runner with a race build plans the same weeks", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-04T20:00:00Z") });
  seedProfile();
  seedHistory();
  // No cross-training: seedHistory's one ride is not a pattern.
  seedPlan();
  run("2026-09-29", 9, { rpe: 3 });
  run("2026-10-01", 7, { rpe: 4 });
  run("2026-10-04", 13.2, { rpe: 3 });
  const build = raceBuild("2026-10-05");
  check("race build", {
    weeks: ["2026-10-05", "2026-10-08", "2026-10-12", "2026-10-19", "2026-10-26"].map((d) => [
      d,
      runWeek(d),
      liftWeek(d),
    ]),
    ladder: (build.weeks ?? []).map((w) => [w.week_start, w.kind, w.km, w.long_km]),
    budget: ["2026-10-07", "2026-10-10", "2026-10-20", "2026-10-28"].map(budget("supporting")),
  });
});

test("a runner with stated quality and long days, no race, plans the same weeks", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-04T20:00:00Z") });
  seedProfile();
  repo.setProfile({ endurance_goal: null });
  seedHistory();
  seedPlan();
  for (const [date, day] of LIFT_LOG.slice(0, 4)) logDay(date, day);
  run("2026-09-29", 9, { rpe: 3 });
  run("2026-10-01", 7, { rpe: 4 });
  run("2026-10-04", 13.2, { rpe: 3 });
  check("quality and long", {
    weeks: ["2026-10-05", "2026-10-08", "2026-10-12", "2026-10-19"].map((d) => [d, runWeek(d), liftWeek(d)]),
    budget: ["2026-10-07", "2026-10-09"].map(budget("supporting")),
  });
});

test("a lifter with no cross-training lays the same weeks", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-06T20:00:00Z") });
  repo.setProfile({
    age: 34,
    sex: "female",
    primary_discipline: "strength",
    training_intent: { priorities: ["strength", "muscle"], endurance_role: "none" },
  });
  seedPlan();
  for (const [date, day] of LIFT_LOG) logDay(date, day);
  check("lifter", {
    weeks: ["2026-09-28", "2026-10-02", "2026-10-05", "2026-10-07", "2026-10-12", "2026-10-19"].map((d) => [
      d,
      liftWeek(d),
    ]),
    budget: ["2026-10-07", "2026-10-09"].map(budget("none")),
  });
});
