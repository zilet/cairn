// A card done in full is never followed by a lighter one: every set at the top of its range
// with reps to spare answers a downward trend drawn over older, higher-rep work. Invented numbers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareDailySessionUseCase } from "../dist/domain/training/adaptive-session-use-case.js";
import { getProgramState } from "../dist/repo/program-state.js";
import { nextPrescription } from "../dist/repo/progression.js";
import { localDateISO } from "../dist/repo/shared.js";
import { bumpTrainingDataVersion } from "../dist/repo/training-cache.js";
import { db, isoDaysAgo, repo } from "./_seed.js";

function setUp(name, group, low, high, target) {
  repo.setProfile({ sex: "male", age: 36, weight_lb: 185, height_cm: 182, goal_mode: "maintain" });
  repo.setSettings({ lead_mode: "lead", training_drive: "steady" });
  repo.upsertExercise({ name, muscle_group: group, mode: "reps" });
  repo.savePlanDay(1, "Lower", "Lower", [
    { exercise: name, sets: 3, rep_low: low, rep_high: high, target_weight: target },
  ]);
  db.prepare(`UPDATE plan_items SET prescribed_at = ?`).run(isoDaysAgo(120));
}

function did(name, ago, weight, reps, rir) {
  const date = isoDaysAgo(ago);
  const { id } = repo.getOrCreateSession(date, null);
  for (let set = 1; set <= 3; set++)
    db.prepare(
      `INSERT INTO logged_sets (session_id, exercise_id, set_number, weight, reps, rir, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, repo.findExercise(name).id, set, weight, reps, rir, `${date} 18:00:00`);
  bumpTrainingDataVersion();
}

// Six weeks sliding from high reps, a lighter recovery week, then the card's own target.
function season(name, load, high) {
  [6, 5, 4, 3, 2, 1, 0].forEach((extra, i) => did(name, 63 - i * 7, load, high + extra - 2, 2));
  const [from, to] = [isoDaysAgo(16), isoDaysAgo(9)];
  db.prepare(
    `INSERT INTO recovery_cycles (status, effective_on, recheck_on, exit_on, overlay_json, created_at, completed_at)
     VALUES ('completed', ?, ?, ?, '{}', ?, ?)`
  ).run(from, isoDaysAgo(12), to, `${from} 04:00:00`, to);
  did(name, 13, load * 0.85, high, 4);
}

for (const [name, group, low, high, before, target] of [
  ["Front Squat", "quads", 5, 6, 194, 207],
  ["Walking Lunge", "quads", 8, 10, 46, 49],
  ["Leg Press", "quads", 10, 15, 233, 241],
])
  test(`${name}: ${target} done in full is not followed by less`, () => {
    setUp(name, group, low, high, target);
    season(name, before, high);
    let load = target;
    for (const ago of [7, 3]) {
      did(name, ago, load, high, 2);
      const next = nextPrescription(name, null, { day_number: 1 });
      assert.ok(next.suggested.weight >= load, `${ago} days ago ${load}, now ${next.suggested.weight}: ${next.why}`);
      load = Math.max(load, next.suggested.weight);
    }
    const item = prepareDailySessionUseCase({ date: localDateISO(), day_number: 1 }).session;
    const card = JSON.parse(
      db
        .prepare(`SELECT items_json FROM daily_session_compositions WHERE session_id = ? ORDER BY version DESC`)
        .get(item.id).items_json
    );
    assert.ok(card[0].target_weight >= target, `the card asks ${card[0].target_weight}`);
  });

test("a slide the latest session did not answer still takes a step back", () => {
  setUp("Front Squat", "quads", 5, 6, 207);
  [6, 5, 4, 3, 2, 1, 0].forEach((extra, i) => did("Front Squat", 49 - i * 7, 207, extra + 1, 1));
  const state = getProgramState(localDateISO()).lifts.find((lift) => lift.exercise === "Front Squat");
  assert.equal(state.status, "regressing");
  assert.ok(nextPrescription("Front Squat", null, { day_number: 1 }).suggested.weight < 207);
});

test("a hold done to its full time is not cut, whatever the longer holds before it say", () => {
  const name = "Plank";
  repo.setSettings({ lead_mode: "lead", training_drive: "steady" });
  repo.upsertExercise({ name, muscle_group: "core", mode: "timed" });
  repo.savePlanDay(1, "Core", "Core", [{ exercise: name, sets: 3, target_seconds: 60 }]);
  db.prepare(`UPDATE plan_items SET prescribed_at = ?`).run(isoDaysAgo(120));
  const hold = (ago, seconds) => {
    const date = isoDaysAgo(ago);
    const { id } = repo.getOrCreateSession(date, null);
    for (let set = 1; set <= 3; set++)
      db.prepare(
        `INSERT INTO logged_sets (session_id, exercise_id, set_number, duration_sec, created_at) VALUES (?, ?, ?, ?, ?)`
      ).run(id, repo.findExercise(name).id, set, seconds, `${date} 18:00:00`);
    bumpTrainingDataVersion();
  };
  const read = () => ({
    status: getProgramState(localDateISO()).lifts.find((lift) => lift.exercise === name).status,
    seconds: nextPrescription(name, null, { day_number: 1 }).suggested.seconds,
  });
  [120, 110, 100, 90, 80, 70].forEach((seconds, i) => hold(45 - i * 7, seconds));
  hold(3, 60);
  const done = read();
  assert.equal(done.status, "regressing");
  assert.ok(done.seconds >= 60, `now asks ${done.seconds} seconds`);
  hold(1, 45);
  const short = read();
  assert.equal(short.status, "regressing");
  assert.ok(short.seconds < 60, "a hold that fell short still steps back");
});
