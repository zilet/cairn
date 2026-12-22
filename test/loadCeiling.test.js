// loadCeiling.test.js — "dumbbells up to 25 lb" is honoured by everything the server writes,
// and by nothing the person logs or types (src/repo/load-ceiling.ts). Invented numbers only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { revertDecision } from "../dist/domain/brain/autonomy-service.js";
import { joinedStatement, recordStatedEquipment, saveEquipmentForm } from "../dist/domain/training/stated-equipment.js";
import { safeAgentWeight } from "../dist/repo/adaptive-session.js";
import { deterministicComposedSession, normalizeComposedSession } from "../dist/repo/daily-composition.js";
import { buildDailySessionDecision, gatherDailyDecisionSnapshot } from "../dist/repo/daily-decision.js";
import { equipmentPromptBlock, parseEquipmentCapability } from "../dist/repo/equipment-capability.js";
import { getEquipmentProfile, setEquipmentProfile, standingEquipment } from "../dist/repo/equipment.js";
import {
  easeWithin,
  easedOnTheirs,
  holdToLimit,
  loadLimitFor,
  loadLimitOn,
  standingLoadLimit,
  stepWithin,
} from "../dist/repo/load-ceiling.js";
import { nextPrescription, planDayProgression } from "../dist/repo/progression.js";
import { recoveryWeekProposalPayload } from "../dist/repo/recovery-week-earned.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { repo } from "./_seed.js";

const TODAY = localDateISO();
const ago = (n) => addDaysISO(TODAY, -n);
const say = (message) => recordStatedEquipment({ message, equipment: message });
const item = (exercise, target_weight, extra = {}) => ({
  exercise,
  sets: 3,
  rep_low: 8,
  rep_high: 12,
  target_weight,
  ...extra,
});
const slot = (name) =>
  repo
    .getPlan()
    .flatMap((d) => d.items)
    .find((i) => i.exercise === name);
const log = (exercise, weight, reps, date, sets = 3) => {
  for (let i = 0; i < sets; i++) repo.logSetByName({ exercise, weight, reps, date, day_number: 1 });
};

test("one function answers how heavy a lift goes, and which weights exist", () => {
  const of = (words, lift) => loadLimitFor(lift, parseEquipmentCapability(words));
  assert.deepEqual(of("dumbbells up to 25 lb", "Dumbbell Row"), { max: 25 });
  assert.equal(of("dumbbells up to 25 lb and a barbell", "Barbell Row"), null, "the barbell was not limited");
  assert.equal(of("dumbbells up to 25 lb and bands", "Band Pull-Apart"), null, "a band has no such number");
  assert.equal(of("dumbbells", "Dumbbell Row"), null);
  assert.deepEqual(of("one 16 kg kettlebell", "Kettlebell Swing"), { max: 35.27, loads: [35.27] });
  assert.deepEqual(of("dumbbells up to 25 lb and one 16 kg kettlebell", "Goblet Squat").max, 35.27);

  const pairs = { max: 25, loads: [10, 15, 25] };
  assert.equal(holdToLimit(pairs, 20), 15);
  assert.equal(holdToLimit(pairs, 40), 25);
  assert.equal(holdToLimit(pairs, 9), 10, "the lightest stands in for one just under it");
  assert.equal(holdToLimit(pairs, 5), null, "far too heavy: their own choice");
  assert.equal(holdToLimit(pairs, null), null);
  assert.equal(holdToLimit(pairs, -30), -30, "assistance is not a load");
  assert.equal(holdToLimit(null, 400), 400);
  assert.equal(
    stepWithin(pairs, 15, 17.5, () => false),
    null,
    "the 25s wait for the reps"
  );
  assert.equal(
    stepWithin(pairs, 15, 17.5, () => true),
    25
  );
  assert.equal(
    stepWithin({ max: 25 }, 22.5, 27.5, () => false),
    25
  );
  assert.equal(
    stepWithin({ max: 25 }, 25, 27.5, () => true),
    null
  );
  assert.equal(easeWithin(pairs, 25, 22.5), null, "15 is another exercise from 25");
  assert.equal(easeWithin({ max: 25, loads: [20, 25] }, 25, 22.5), 20);
});

test("every way a load gets into the plan is held; what they type themselves is not", () => {
  setEquipmentProfile("dumbbells up to 25 lb");
  repo.savePlanDay(1, "Full body", null, [item("Dumbbell Bench Press", 45), item("Dumbbell Row", 20)], { by: "brain" });
  assert.equal(slot("Dumbbell Bench Press").target_weight, 25);
  repo.replacePlan([
    { day_number: 1, name: "Redrawn", items: [item("Dumbbell Bench Press", 60), item("Dumbbell Row", 20)] },
  ]);
  assert.equal(slot("Dumbbell Bench Press").target_weight, 25);
  repo.updateTarget(1, "Dumbbell Row", 27.5, undefined, { clamp: true });
  assert.ok(slot("Dumbbell Row").target_weight <= 25);
  const swap = repo.createProposal("stub", "", "", {
    summary: "Swap",
    changes: [{ day_number: 1, exercise: "Dumbbell Row", swap_to: "Chest-Supported Dumbbell Row", target_weight: 50 }],
  });
  repo.applyProposal(swap.id);
  for (const it of repo.getPlan()[0].items) assert.ok(it.target_weight == null || it.target_weight <= 25, it.exercise);
  repo.savePlanDay(1, "Mine", null, [item("Dumbbell Bench Press", 45)], { by: "person" });
  assert.equal(slot("Dumbbell Bench Press").target_weight, 45);
});

test("a starting load, a same-day request and a day's card stay inside it", () => {
  setEquipmentProfile("dumbbells up to 25 lb");
  log("Dumbbell Bench Press", 60, 8, ago(60));
  assert.equal(safeAgentWeight("Dumbbell Bench Press", 60), 25);
  repo.savePlanDay(1, "Push", null, [item("Incline Dumbbell Press", null)], { by: "brain" });
  const start = nextPrescription("Incline Dumbbell Press");
  assert.ok((start.suggested.weight ?? 0) <= 25, JSON.stringify(start.suggested));
  repo.savePlanDay(1, "Full body", null, [item("Dumbbell Bench Press", 60), item("Dumbbell Row", 60)], {
    by: "person",
  });
  const env = buildDailySessionDecision(
    gatherDailyDecisionSnapshot(TODAY, { override: "train anyway", train_anyway: true })
  );
  const { session } = normalizeComposedSession(
    { title: "Yours", items: [{ ...item("Dumbbell Bench Press", 80), kind: "strength" }, item("Dumbbell Row", 55)] },
    env
  );
  for (const it of [...(session?.items ?? []), ...deterministicComposedSession(env).items]) {
    assert.ok(it.target_weight == null || it.target_weight <= 25, `${it.exercise} ${it.target_weight}`);
    assert.ok(!(it.reach?.weight > 25));
  }
});

test("a lighter week and an eased set land on a weight they own", () => {
  setEquipmentProfile("I have one 16 kg kettlebell");
  assert.equal(easedOnTheirs("Kettlebell Swing", 35.27, 30), 35.27, "nothing lighter to go to");
  repo.savePlanDay(1, "Swings", null, [item("Kettlebell Swing", 35.27)], { by: "brain" });
  const week = recoveryWeekProposalPayload({
    arm: "streak",
    loaded_weeks: 6,
    date: TODAY,
    lands_on: addDaysISO(TODAY, 7),
    plan: repo.getPlan(),
    signature: "t",
  });
  assert.equal(week.days[0].items[0].target_weight, 35.27);
  assert.ok(week.days[0].items[0].sets < 3, "the sets do the easing");
});

test("a capped range at the heaviest weight climbs in reps, then in how it is done", () => {
  setEquipmentProfile("dumbbells up to 25 lb");
  repo.savePlanDay(1, "Pull", null, [item("Dumbbell Row", 25)], { by: "brain" });
  for (const d of [21, 14, 7]) log("Dumbbell Row", 25, 12, ago(d));
  const up = planDayProgression(1)[0];
  assert.equal(up.escalated, "rep_range");
  assert.equal(up.suggested.weight, 25);
  assert.ok(up.suggested.rep_high > 12 && up.suggested.rep_low <= 12);
  repo.savePlanDay(1, "Pull", null, [item("Dumbbell Row", 25, { rep_low: 17, rep_high: 25 })], { by: "person" });
  for (const d of [3, 1]) log("Dumbbell Row", 25, 25, ago(d));
  const own = planDayProgression(1)[0];
  assert.equal(own.suggested.weight, 25);
  assert.match(own.why, /slow|pause/i);
  assert.notEqual(own.action, "deload");
});

test("a capped range steps to the next weight they own once the reps are there, not before", () => {
  const next = (words) => {
    setEquipmentProfile(words);
    return planDayProgression(1)[0].suggested;
  };
  setEquipmentProfile("dumbbells: 10, 20 and 35 lb");
  repo.savePlanDay(1, "Pull", null, [item("Dumbbell Row", 20, { rep_low: 8, rep_high: 25 })], { by: "brain" });
  for (const d of [21, 14, 7]) log("Dumbbell Row", 20, 25, ago(d));
  assert.equal(next("dumbbells: 10, 20 and 35 lb").weight, 20);
  assert.equal(next("dumbbells: 10, 20 and 25 lb").weight, 25);
});

test("a heavier set they logged after saying it lifts the limit; the log itself is never touched", () => {
  setEquipmentProfile("dumbbells up to 25 lb", ago(1));
  assert.equal(repo.logSetByName({ exercise: "Dumbbell Row", weight: 30, reps: 10, date: TODAY }).weight, 30);
  assert.deepEqual(standingLoadLimit("Dumbbell Row"), { max: 30 });
  assert.deepEqual(loadLimitOn("Dumbbell Bench Press"), { max: 30 });
});

test("a limit said again today is not undone by an older, heavier set", () => {
  setEquipmentProfile("dumbbells and bands", ago(60));
  log("Dumbbell Row", 50, 10, ago(20));
  assert.match(say("my dumbbells only go up to 25 lb").error, /lifting 50 lb on Dumbbell Row\. Is 25 lb the most you have now\?$/);
  assert.equal(say("from now on my dumbbells only go up to 25 lb").ok, true);
  assert.deepEqual(standingLoadLimit("Dumbbell Row"), { max: 25 });
  assert.ok(standingEquipment().allowed.includes("bands"), "the rest of the list stays");
});

test("saying it brings the plan down with the reps to match, and Undo puts it back", () => {
  repo.savePlanDay(1, "Full body", null, [
    item("Dumbbell Bench Press", 45),
    item("Dumbbell Row", 20),
    item("Goblet Squat", 35),
  ]);
  const before = slot("Dumbbell Bench Press");
  const out = say("I only have dumbbells up to 25 lb");
  assert.match(out.sentence, /dumbbells up to 25 lb/);
  assert.match(
    out.sentence,
    /Dumbbell Bench Press and Goblet Squat come down to the weight you have, with the reps to match\./
  );
  const now = slot("Dumbbell Bench Press");
  assert.equal(now.target_weight, 25);
  assert.ok(now.rep_high > 12 && now.rep_high <= 25);
  assert.equal(slot("Dumbbell Row").target_weight, 20);
  repo.updateTarget(1, "Goblet Squat", 22.5, undefined, { by: "person" });
  assert.equal(revertDecision(out.decision_id).ok, true);
  const back = slot("Dumbbell Bench Press");
  assert.deepEqual(
    [back.target_weight, back.rep_low, back.rep_high, back.prescribed_at],
    [before.target_weight, before.rep_low, before.rep_high, before.prescribed_at]
  );
  assert.equal(slot("Goblet Squat").target_weight, 22.5, "their newer number stands");
  assert.equal(getEquipmentProfile().equipment, null);
});

test("the equipment form does the same, and says nothing when nothing changes", () => {
  repo.savePlanDay(1, "Full body", null, [item("Dumbbell Bench Press", 45)]);
  const count = () => repo.listBrainDecisions({ limit: 50 }).length;
  const start = count();
  saveEquipmentForm("dumbbells");
  assert.equal(count(), start);
  saveEquipmentForm("dumbbells up to 25 lb");
  assert.equal(slot("Dumbbell Bench Press").target_weight, 25);
  assert.equal(count(), start + 1);
  assert.equal(revertDecision(repo.listBrainDecisions({ limit: 1 })[0].id).ok, true);
  assert.equal(slot("Dumbbell Bench Press").target_weight, 45);
  assert.equal(getEquipmentProfile().equipment, "dumbbells");
});

test("how heavy it goes, said again: the newer word stands and the rest of the list stays", () => {
  const read = (a, b) => parseEquipmentCapability(joinedStatement(a, b));
  const only = read("I only have dumbbells up to 25 lb and bands", "my dumbbells go up to 40 lb");
  assert.deepEqual([only.strict, only.limits.dumbbell.max, only.allowed.includes("bands")], [true, 40, true]);
  assert.equal(read("just dumbbells up to 40 lb", "my dumbbells only go up to 20 lb").limits.dumbbell.max, 20);
  const both = read("dumbbells up to 25 lb, one 16 kg kettlebell", "my dumbbells go up to 20 lb");
  assert.equal(both.limits.dumbbell.max, 20);
  assert.ok(Math.abs(both.limits.kettlebell.max - 35.27) < 0.1);
  assert.equal(read("full gym", "my dumbbells only go up to 30 lb").statement, "gym");
  assert.equal(read("dumbbells up to 25 lb", "I bought a pair of 40 lb dumbbells").limits.dumbbell.max, 40);
});

test("the coach is told how heavy, only when they said", () => {
  const block = (words) => equipmentPromptBlock(parseEquipmentCapability(words));
  assert.match(block("dumbbells up to 25 lb"), /dumbbells: nothing over 25 lb in each hand/);
  assert.match(block("full gym but my dumbbells only go up to 30 lb"), /nothing over 30 lb/);
  assert.doesNotMatch(block("dumbbells and bands"), /HOW HEAVY/);
});
