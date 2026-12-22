// A person's swap to the same movement on another implement is a lift of its own; a swap that
// only names the slot's own lift again changed nothing, and is never told as done.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { applyChatActions } from "../dist/chatTurns.js";
import { groundReply } from "../dist/chatGrounding.js";
import { reconcileChatPlanReply } from "../dist/chat-reconcile.js";

const PLAIN_LIST = "1. Overhead Press 3x10\n2. Lateral Raise 3x12";
const swap = (to) => ({
  type: "plan_update",
  summary: "Swap the raise",
  changes: [{ day_number: 1, swap: { from: "Lateral Raise", to }, sets: 3, rep_low: 12, rep_high: 15 }],
});
function seed() {
  repo.setSettings({ lead_mode: "lead" });
  repo.savePlanDay(1, "Upper", "push", [
    { exercise: "Overhead Press", sets: 3, rep_low: 8, rep_high: 10, target_weight: 80 },
    { exercise: "Lateral Raise", sets: 3, rep_low: 10, rep_high: 12, target_weight: 15 },
  ]);
}
const say = (message, prior, action) =>
  applyChatActions({ actions: [structuredClone(action)] }, { agent: "stub", message, priorAssistant: { message: prior } });
const lifts = () => repo.getPlanDay(1).items.map((item) => item.exercise);

test("a person's swap to another implement is its own lift, with its own row", () => {
  seed();
  const before = repo.resolveExerciseName("Lateral Raise").exercise_id;
  const { applied } = say("swap the second one for the cable version", `Here is today:\n${PLAIN_LIST}`, swap("Cable Lateral Raise"));
  assert.equal(applied[0].result.persisted, true, JSON.stringify(applied[0].result).slice(0, 300));
  assert.ok(lifts().includes("Cable Lateral Raise"));
  const row = repo.resolveExerciseName("Cable Lateral Raise").exercise_id;
  assert.ok(row && row !== before);
  assert.equal(repo.resolveExerciseName("Lateral Raise").exercise_id, before);
  // A later agent tidy-up cannot fold the two back together, from either side.
  assert.equal(repo.renameExercise(row, "Lateral Raise", { source: "agent" }).outcome, "refused");
  assert.equal(repo.renameExercise(before, "Cable Lateral Raise", { source: "agent" }).outcome, "refused");
});

test("a tap on 'swap now' is a person's too", () => {
  seed();
  assert.equal(repo.buildAndApplySwap(1, "Lateral Raise", "Cable Lateral Raise").ok, true);
  assert.ok(lifts().includes("Cable Lateral Raise"));
});

test("a spelling the resolver already knows stays the one lift, even when a person asks", () => {
  seed();
  repo.setExerciseAlias("cable lateral raise", "Lateral Raise", "user");
  const { applied } = say("swap the second one", `Here is today:\n${PLAIN_LIST}`, swap("Cable Lateral Raise"));
  assert.equal(applied[0].result.persisted, false);
  assert.ok(lifts().includes("Lateral Raise"));
  assert.match(applied[0].result.error, /Lateral Raise/);
  assert.match(applied[0].result.error, /same lift/);
});

test("an agent's own draft keeps the fold, and says nothing changed", () => {
  seed();
  const proposal = repo.createProposal("stub", "coach", "", { summary: "Rotate", changes: swap("Cable Lateral Raise").changes });
  const result = repo.applyProposal(Number(proposal.id));
  assert.equal(result.ok, false);
  assert.match(result.error, /same lift/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM exercises WHERE name = 'Cable Lateral Raise'").get().n, 0);
});

test("a swap that only renamed the lift is never told as done", () => {
  seed();
  repo.setExerciseAlias("cable lateral raise", "Lateral Raise", "user");
  const action = swap("Cable Lateral Raise");
  const list = `Here is today:\n${PLAIN_LIST}`;
  const told = ({ applied, explicitPlanEdit }) => {
    const reply = "I've swapped the raise for the cable version.";
    const planned = reconcileChatPlanReply(reply, "swap the second one", applied, [], explicitPlanEdit);
    return groundReply({ reply: planned, applied, ctx: { proposedReply: reply, message: "swap the second one" } }).reply;
  };
  const lone = told(say("swap the second one", list, action));
  assert.doesNotMatch(lone, /I've swapped/);
  assert.match(lone, /same lift/);

  const mixed = structuredClone(action);
  mixed.changes.push({ day_number: 1, exercise: "Overhead Press", sets: 4 });
  const both = say("swap the second one", list, mixed);
  assert.equal(both.applied[0].result.persisted, true);
  assert.equal(both.applied[0].result.verified, true, "the part that landed is still verified");
  assert.match(told(both), /same lift/, "and the part that changed nothing is said");
});
