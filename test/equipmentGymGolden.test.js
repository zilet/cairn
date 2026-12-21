// THE GYM LIFTER IS UNTOUCHED BY EQUIPMENT FIT. Someone who trains in a gym (a stated gym
// list, "full gym", or nothing stated) gets the same prescriptions, plateau ladder, goal
// check, cut target and composed day as before equipment became a filter. The expected
// output (test/fixtures/equipment-gym-golden.json) was captured from the commit before that
// change; regenerate only on purpose, with CAIRN_UPDATE_GOLDEN=1.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { runWithBrainSnapshot } from "../dist/brain/snapshot.js";
import { deterministicComposedSession } from "../dist/repo/daily-composition.js";
import { buildDailySessionDecision, gatherDailyDecisionSnapshot } from "../dist/repo/daily-decision.js";
import { cutReaffirmation, deriveCutTarget } from "../dist/repo/cut-target.js";
import { computeGoalCheck } from "../dist/repo/profile.js";
import { createBlock } from "../dist/repo/program-blocks.js";
import { nextPrescription, planDayProgression } from "../dist/repo/progression.js";
import { addDaysISO } from "../dist/repo/shared.js";
import { bumpTrainingDataVersion } from "../dist/repo/training-cache.js";
import { unitPlateauLadder } from "../dist/repo/unit-plateau.js";
import { db, repo, resetTables } from "./_seed.js";

const FIXTURE = new URL("./fixtures/equipment-gym-golden.json", import.meta.url);
const TODAY = "2031-06-18"; // a Wednesday
const day = (n) => addDaysISO(TODAY, -n);

// [name, group, plan day, rep_low, rep_high, target, load per week (newest last), reps per set]
const LIFTS = [
  ["Barbell Bench Press", "chest", 1, 6, 8, 185, (i) => 165 + i * 2.5, [8, 8, 8]],
  ["Barbell Bent Over Row", "back", 1, 8, 10, 155, () => 155, [10, 9, 8]],
  ["Pull-Up", "back", 1, 6, 10, null, () => null, [10, 10, 10]],
  ["Dips", "triceps", 1, 8, 12, null, () => null, [12, 12, 12]],
  ["Rope Pushdown", "triceps", 1, 13, 15, 50, () => 50, [15, 14, 13]],
  ["Dumbbell Lateral Raise", "shoulders", 1, 10, 12, 20, () => 20, [12, 11, 10]],
  ["Barbell Overhead Press", "shoulders", 2, 5, 8, 115, () => 115, [7, 6, 5]],
  ["Back Squat", "quads", 2, 5, 8, 245, (i) => 205 + i * 5, [8, 8, 8]],
  ["Romanian Deadlift", "hamstrings", 2, 8, 10, 205, () => 205, [10, 10, 10]],
  ["Leg Press", "quads", 2, 10, 12, 300, () => 300, [12, 11, 10]],
  ["Bulgarian Split Squat", "quads", 2, 8, 10, 40, () => 40, [10, 10, 9]],
  ["Push-Up", "chest", 2, 12, 20, null, () => null, [20, 20, 20]],
  ["Assisted Pull-Up", "back", 2, 6, 10, -40, () => -40, [10, 10, 10]],
  ["Glute Bridge", "glutes", 2, 12, 15, null, () => null, [15, 15, 15]],
];

// The same lifts, stalled for nine weeks at a range the rep-range move cannot raise and with
// enough weekly sets: the ladder and the engine reach their VARIATION picks, whose order the
// equipment decides.
const STALLED = LIFTS.map(([name, group, d, , , target]) => [
  name,
  group,
  d,
  13,
  15,
  target,
  () => target,
  [13, 12, 12, 12, 12],
]);

function seed(equipment, lifts, cutting) {
  repo.setProfile({
    name: "Fixture",
    sex: "male",
    age: 35,
    height_cm: 178,
    weight_lb: 182,
    ...(cutting
      ? { goal_weight_lb: 170, goal_date: "2031-10-01", goal_mode: "lose" }
      : { goal_weight_lb: null, goal_date: null, goal_mode: "maintain" }),
    daily_kcal: 2300,
    protein_g: 170,
  });
  repo.setEquipmentProfile(equipment);
  for (const [name, group] of lifts) repo.upsertExercise({ name, muscle_group: group, mode: "reps" });
  repo.replacePlan(
    [1, 2].map((n) => ({
      day_number: n,
      name: n === 1 ? "Upper" : "Lower",
      items: lifts
        .filter((l) => l[2] === n)
        .map(([exercise, muscle_group, , rep_low, rep_high, target_weight]) => ({
          exercise,
          muscle_group,
          sets: 3,
          rep_low,
          rep_high,
          target_weight,
        })),
    }))
  );
  for (let i = 0; i < 9; i++) {
    for (const n of [1, 2]) {
      const date = day((8 - i) * 7 + (n === 1 ? 5 : 3));
      for (const [exercise, , d, , , , load, reps] of lifts)
        if (d === n)
          for (const r of reps) repo.logSetByName({ exercise, weight: load(i), reps: r, date, day_number: n });
    }
    repo.logWeight(cutting ? 186 - i * 0.5 : 182, day((8 - i) * 7 + 1));
  }
  for (let n = 1; n <= 40; n++)
    for (const [hour, kcal] of [
      ["08:00", 600],
      ["13:00", 800],
      ["19:30", 850],
    ])
      db.prepare(
        `INSERT INTO food_notes (date, meal, parsed_json, enrichment_status, eaten_at, created_at) VALUES (?, 'Meal', ?, 'done', ?, ?)`
      ).run(day(n), JSON.stringify({ kcal, protein_g: 55 }), hour, `${day(n)} ${hour}:00`);
  db.prepare(`UPDATE plan_items SET prescribed_at = ?`).run(day(200));
  createBlock({ goal_mode: "hypertrophy", weeks: 6, started_at: TODAY });
  bumpTrainingDataVersion();
}

// Row ids and wall-clock stamps are not coaching output.
function clean(value) {
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !/(^|_)id$|_at$|fingerprint/.test(k))
        .map(([k, v]) => [k, clean(v)])
    );
  }
  return value;
}

function read() {
  const snapshot = gatherDailyDecisionSnapshot({ date: TODAY, override: "train anyway", train_anyway: true });
  const envelope = buildDailySessionDecision(snapshot);
  const goal = computeGoalCheck();
  return JSON.parse(
    JSON.stringify(
      clean({
        lifts: Object.fromEntries(LIFTS.map(([name]) => [name, nextPrescription(name, undefined, { date: TODAY })])),
        engine_only: Object.fromEntries(
          LIFTS.map(([name]) => [name, nextPrescription(name, undefined, { date: TODAY, ladder: null })])
        ),
        days: [1, 2].map((n) => planDayProgression(n, { readDate: TODAY })),
        ladder: unitPlateauLadder(TODAY),
        goal,
        cut: { reaffirmation: cutReaffirmation(TODAY), target: deriveCutTarget(TODAY) },
        decision: envelope,
        composed: deterministicComposedSession(envelope),
      })
    )
  );
}

const EQUIPMENT = {
  unstated: null,
  full_gym: "full gym",
  gym_list: "barbell, dumbbells, cables, machines",
  gym_list_wide: "Commercial gym setup: barbell, dumbbells, kettlebells, cables, machines, pull-up bar",
};
const SCENARIOS = {
  cutting: [LIFTS, true],
  stalled: [STALLED, false],
};
const TABLES = [
  "profile",
  "logged_sets",
  "sessions",
  "plan_items",
  "plan_days",
  "exercises",
  "bodyweight_log",
  "food_notes",
  "program_blocks",
];

test("a gym lifter's prescriptions, ladder, goal check, cut target and day are unchanged", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${TODAY}T12:00:00Z`) });
  const out = {};
  for (const [scenario, [lifts, cutting]] of Object.entries(SCENARIOS))
    for (const [key, equipment] of Object.entries(EQUIPMENT)) {
      resetTables(...TABLES);
      bumpTrainingDataVersion();
      seed(equipment, lifts, cutting);
      out[`${scenario}/${key}`] = runWithBrainSnapshot(read);
    }
  if (process.env.CAIRN_UPDATE_GOLDEN === "1") writeFileSync(FIXTURE, `${JSON.stringify(out)}\n`);
  const expected = JSON.parse(readFileSync(FIXTURE, "utf8"));
  assert.deepEqual(Object.keys(out), Object.keys(expected));
  for (const key of Object.keys(expected))
    for (const part of Object.keys(expected[key]))
      assert.deepEqual(out[key][part], expected[key][part], `${key}: ${part}`);
});
