// The few big lifts beside the muscle groups (src/repo/lift-strength-words.ts): which lift
// stands for a pattern, what it may claim, and who gets none. Every number here is invented.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bigLifts, strengthSummary } from "../dist/repo/lift-strength-words.js";
import { liftStrength } from "../dist/repo/lift-strength.js";
import { muscleTrajectoryRead } from "../dist/domain/training/muscle-trajectory-read.js";
import { db, isoDaysAgo, repo } from "./_seed.js";

const log = (exercise, day, weight, reps = 5) =>
  repo.logSetByName({ exercise, weight, reps, rir: 2, date: isoDaysAgo(day) });
const weekly = (exercise, weight, reps, from = 70, to = 0) => {
  for (let day = from; day >= to; day -= 7) log(exercise, day, weight, reps);
};
const plan = (...names) =>
  repo.replacePlan([
    {
      day_number: 1,
      name: "Day one",
      focus: "Day one",
      items: names.map((exercise) => ({ exercise, sets: 3, rep_low: 5, rep_high: 8, target_weight: 100 })),
    },
  ]);
const tiles = () => bigLifts().map((one) => [one.pattern, one.exercise, one.kind]);

test("one lift a pattern: the planned one, else the goal's, else the last trained", () => {
  plan("Back Squat", "Barbell Bench Press");
  weekly("Back Squat", 200);
  weekly("Front Squat", 150);
  weekly("Barbell Bench Press", 140);
  weekly("Romanian Deadlift", 180);
  weekly("Trap Bar Deadlift", 250, 5, 70, 14);
  weekly("Barbell Deadlift", 240, 5, 70, 7);
  weekly("Barbell Overhead Press", 90, 5, 70, 7);
  weekly("Dumbbell Shoulder Press", 40, 8);
  assert.deepEqual(tiles(), [
    ["squat", "Back Squat", "benchmark"],
    ["deadlift", "Barbell Deadlift", "benchmark"],
    ["bench", "Barbell Bench Press", "benchmark"],
    ["overhead_press", "Barbell Overhead Press", "benchmark"],
  ]);
  repo.setStrengthObjective({ exercise: "Trap Bar Deadlift", target_kind: "explicit_est_1rm", target_est_1rm: 400 });
  const deadlift = bigLifts().find((one) => one.pattern === "deadlift");
  assert.equal(deadlift.exercise, "Trap Bar Deadlift");
  assert.equal(deadlift.goal.target, 400);
});

test("each tile is the one strength read, and rides the overview's body", () => {
  plan("Back Squat", "Barbell Bench Press");
  weekly("Back Squat", 200);
  weekly("Barbell Bench Press", 140);
  const [squat, bench] = bigLifts();
  assert.deepEqual(squat.strength, strengthSummary(liftStrength("Back Squat"), isoDaysAgo(0)));
  assert.deepEqual([squat.state, squat.goal, squat.reps, bench.state], ["ok", null, null, "ok"]);
  assert.deepEqual(muscleTrajectoryRead().big_lifts, bigLifts());
});

test("what may be claimed: too early, a lighter week, a new way, away, off the plan", () => {
  plan("Back Squat", "Barbell Bench Press");
  weekly("Back Squat", 200, 5, 7);
  weekly("Barbell Bench Press", 140);
  const state = (pattern) => bigLifts().find((one) => one.pattern === pattern).state;
  assert.equal(state("squat"), "too_early");
  weekly("Barbell Overhead Press", 90);
  assert.equal(state("overhead_press"), "off_plan");
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO recovery_cycles (status, effective_on, recheck_on, exit_on, overlay_json) VALUES ('active', ?, ?, ?, '{}')`
    )
    .run(isoDaysAgo(3), isoDaysAgo(-3), isoDaysAgo(-4));
  assert.equal(state("bench"), "lighter_week");
  assert.equal(state("overhead_press"), "off_plan", "a lighter week does not hide that the week left it out");
  db.prepare("DELETE FROM recovery_cycles WHERE id = ?").run(lastInsertRowid);
  db.exec("DELETE FROM logged_sets");
  weekly("Back Squat", 200);
  for (const day of [70, 63, 56, 49]) log("Barbell Bench Press", day, 140);
  for (const day of [7, 0])
    repo.logSetByName({
      exercise: "Barbell Bench Press",
      weight: 110,
      reps: 5,
      rir: 2,
      date: isoDaysAgo(day),
      note: "paused",
    });
  assert.equal(state("bench"), "new_variant");
  db.exec("DELETE FROM logged_sets");
  weekly("Back Squat", 200);
  weekly("Barbell Bench Press", 140, 5, 70, 35);
  repo.addContextEvent({
    kind: "trip",
    title: "A week away",
    start_date: isoDaysAgo(6),
    end_date: isoDaysAgo(0),
    meta: { location: "Somewhere" },
  });
  log("Barbell Bench Press", 3, 121.3);
  assert.equal(state("bench"), "away");
});

test("machines only: their own lifts under their own names", () => {
  plan("Leg Press", "Machine Chest Press", "Machine Shoulder Press", "Leg Extension");
  for (const name of ["Leg Press", "Machine Chest Press", "Machine Shoulder Press", "Leg Extension"])
    weekly(name, 120, 8);
  assert.deepEqual(tiles(), [
    ["squat", "Leg Press", "machine"],
    ["bench", "Machine Chest Press", "machine"],
    ["overhead_press", "Machine Shoulder Press", "machine"],
  ]);
});

test("nothing heavy: reps on the bodyweight ladders", () => {
  repo.setProfile({ weight_lb: 160 });
  plan("Push-Up", "Pull-Up");
  weekly("Push-Up", null, 14);
  weekly("Pull-Up", -20, 6);
  assert.deepEqual(tiles(), [
    ["pull_up", "Pull-Up", "bodyweight"],
    ["push_up", "Push-Up", "bodyweight"],
  ]);
  const [pull, push] = bigLifts();
  assert.deepEqual(pull.reps, { now: 6, weight: -20, date: isoDaysAgo(0) });
  assert.deepEqual(push.reps, { now: 14, weight: 0, date: isoDaysAgo(0) });
});

test("fewer than two, nothing logged, or someone who does not lift: none", () => {
  assert.deepEqual(bigLifts(), []);
  plan("Back Squat");
  weekly("Back Squat", 200);
  assert.deepEqual(bigLifts(), []);
  db.exec("DELETE FROM logged_sets; DELETE FROM plan_items; DELETE FROM plan_days");
  repo.setProfile({ training_intent: { strength_role: "none" } });
  weekly("Back Squat", 200, 5, 200, 120);
  weekly("Barbell Bench Press", 140, 5, 200, 120);
  assert.deepEqual(bigLifts(), []);
});
