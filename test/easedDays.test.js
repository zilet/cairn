// Work WE asked to be lighter is never evidence that someone got weaker, and a question
// nobody answered is never a brake. Invented numbers only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settleEarnedRecoveryWeek } from "../dist/domain/brain/recovery-week-change.js";
import { exposureEasing, fellShortOfStepBack, steppedBackOn } from "../dist/repo/lift-comparability.js";
import { getProgramState } from "../dist/repo/program-state.js";
import { nextPrescription } from "../dist/repo/progression.js";
import { getProposal } from "../dist/repo/proposals.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { bumpTrainingDataVersion } from "../dist/repo/training-cache.js";
import { db, isoDaysAgo, repo } from "./_seed.js";

const LIFT = "Bench Press";
let version = 0;

function plan(weight = 150) {
  repo.upsertExercise({ name: LIFT, muscle_group: "chest", mode: "reps" });
  repo.savePlanDay(1, "Push", "Push", [{ exercise: LIFT, sets: 3, rep_low: 6, rep_high: 10, target_weight: weight }]);
  db.prepare(`UPDATE plan_items SET prescribed_at = ?`).run(isoDaysAgo(120));
}

function log(daysAgo, weight, reps, { card, source = "adaptive_plan", read } = {}) {
  const date = isoDaysAgo(daysAgo);
  const { id } = repo.getOrCreateSession(date, null);
  const exercise = repo.findExercise(LIFT).id;
  for (let set = 1; set <= 3; set++)
    db.prepare(
      `INSERT INTO logged_sets (session_id, exercise_id, set_number, weight, reps, rir, created_at) VALUES (?, ?, ?, ?, ?, 2, ?)`
    ).run(id, exercise, set, weight, reps, `${date} 18:00:00`);
  if (card)
    db.prepare(
      `INSERT INTO daily_session_compositions (version, session_id, date, source, items_json, provenance_json, request_fingerprint)
       VALUES (1, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      date,
      source,
      JSON.stringify([{ exercise: LIFT, sets: 3, rep_low: 6, target_weight: weight }]),
      JSON.stringify(card),
      `eased-${++version}`
    );
  if (read)
    db.prepare(
      `INSERT INTO brain_decisions (kind, domain, status, autonomy_tier, risk_class, source_ref_type, source_ref_key, action_json, summary, input_fingerprint, created_at)
       VALUES ('day_read', 'training', 'observed', 'observe', 'low', 'day_read', ?, ?, 'read', ?, ?)`
    ).run(date, JSON.stringify({ kind: read }), `read-${++version}`, `${date} 08:00:00`);
  bumpTrainingDataVersion();
  return id;
}

const eased = (weight, extra = {}) => ({ eased_lifts: [{ exercise: LIFT, weight, rep_low: 6, ...extra }] });

test("the one answer: what counts as work we made lighter", () => {
  plan();
  log(30, 150, 8);
  const easy = log(20, 120, 8, { card: eased(150) });
  const anyway = log(18, 150, 6, { card: eased(150) });
  const own = log(16, 120, 8, { card: eased(150), source: "athlete_override" });
  const old = log(14, 120, 8, { card: { daily_decision: { caps: { intensity: "easy" } } } });
  const uncarded = log(12, 120, 8, { read: "easy" });
  const lazy = log(10, 120, 8, { read: "train" });
  assert.equal(exposureEasing(easy, LIFT), "eased");
  assert.equal(exposureEasing(anyway, LIFT), null, "the full load on an easy day is a full day");
  assert.equal(exposureEasing(own, LIFT), null, "their own session is their own word");
  assert.equal(exposureEasing(old, LIFT), "eased", "a card from before the stamp");
  assert.equal(exposureEasing(uncarded, LIFT), "eased", "no card, but an easy read that morning");
  assert.equal(exposureEasing(lazy, LIFT), null, "lighter by their own choice on a full day");
});

test("three easy days in a row leave the load, the reps and the read where they were", () => {
  plan();
  for (const day of [28, 25, 21, 18, 14]) log(day, 150, 8);
  const before = nextPrescription(LIFT, null, { day_number: 1 });
  const status = () => getProgramState(localDateISO()).lifts.find((l) => l.exercise === LIFT).status;
  const read = status();
  for (const day of [10, 7, 3]) log(day, 120, 8, { card: eased(150) });
  const after = nextPrescription(LIFT, null, { day_number: 1 });
  assert.equal(after.suggested.weight, before.suggested.weight);
  assert.notEqual(after.action, "deload");
  assert.equal(status(), read);
});

test("reps falling on full days are a real decline", () => {
  plan();
  for (const day of [28, 25, 21, 18, 14]) log(day, 150, 8);
  for (const [day, reps] of [
    [11, 5],
    [9, 4],
    [6, 3],
    [3, 2],
  ])
    log(day, 150, reps);
  const lift = getProgramState(localDateISO()).lifts.find((l) => l.exercise === LIFT);
  assert.equal(lift.status, "regressing");
});

test("a lift's own step back: finished, the full load stands; short, that is the new level", () => {
  plan(120);
  for (const day of [28, 25, 21, 18, 14]) log(day, 150, 8);
  const done = log(7, 135, 10, { card: eased(150, { step_back: 10 }) });
  assert.equal(exposureEasing(done, LIFT), "eased");
  assert.equal(steppedBackOn(LIFT, localDateISO()), isoDaysAgo(7));
  assert.equal(nextPrescription(LIFT, null, { day_number: 1 }).suggested.weight, 150);
  const short = log(3, 135, 7, { card: eased(150, { step_back: 10 }) });
  assert.equal(exposureEasing(short, LIFT), null);
  assert.ok(fellShortOfStepBack(short, LIFT));
  assert.equal(nextPrescription(LIFT, null, { day_number: 1 }).suggested.weight, 135);
});

function earnedWeeks(mode, weeks = 8) {
  repo.setSettings({ lead_mode: mode, training_drive: "steady", coach_day: 0 });
  plan(185);
  for (let w = weeks; w >= 1; w--) log(w * 7 - 2, 185, 8);
}
const meso = (date = localDateISO()) => getProgramState(date).mesocycle;

test("a question waiting for an answer eases nothing, and closes by itself after a week", () => {
  earnedWeeks("review_everything");
  const date = localDateISO();
  assert.equal(meso().phase, "deload-due");
  const asked = settleEarnedRecoveryWeek({ date, act: true });
  assert.equal(asked.status, "asked");
  assert.notEqual(meso().phase, "deload-due", "an open question is not a brake");
  assert.equal(meso().deload_question, "waiting");
  assert.equal(meso().deload_evidence, true, "the evidence is still told");

  const rows = db.prepare(`SELECT status, parsed_json FROM plan_proposals ORDER BY id`).all();
  meso();
  assert.deepEqual(
    db.prepare(`SELECT status, parsed_json FROM plan_proposals ORDER BY id`).all(),
    rows,
    "a read writes nothing"
  );

  // A week without an answer.
  db.prepare(`UPDATE plan_proposals SET created_at = datetime(created_at, '-7 days') WHERE id = ?`).run(
    asked.proposal_id
  );
  const closed = settleEarnedRecoveryWeek({ date, act: true });
  assert.equal(closed.status, "none");
  const draft = getProposal(asked.proposal_id);
  assert.equal(draft.status, "superseded");
  assert.equal(draft.parsed.recovery_week.lapsed_on, date);
  assert.notEqual(meso().phase, "deload-due");
  for (let day = 0; day < 7; day++)
    assert.equal(settleEarnedRecoveryWeek({ date: addDaysISO(date, day), act: true }).status, "none", "never a nag");
});

test("lead: the week set up by itself reads and eases exactly as before", () => {
  earnedWeeks("lead");
  assert.equal(settleEarnedRecoveryWeek({ date: localDateISO(), act: true }).status, "changed");
  assert.equal(meso().phase, "deload-due");
  assert.equal(meso().deload_question ?? null, null);
});
