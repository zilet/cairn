// optionalRunDay.test.js — "Friday only if I feel like it": the day stays theirs, is kept as
// optional, and the receipt says so (chat set_endurance_schedule).
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { reconcileChatPlanReply } from "../dist/chat-reconcile.js";
import { CHAT_ACTION_PROMPT_SPECS, normalizeChatAction } from "../dist/chatActions.js";
import { applyChatActions } from "../dist/chatTurns.js";
import { revertDecision } from "../dist/domain/brain/autonomy-service.js";

const say = (message, days) => {
  const action = normalizeChatAction({ type: "set_endurance_schedule", days });
  const { applied } = applyChatActions([action], { agent: "stub", message });
  return reconcileChatPlanReply("Done.", message, applied, []);
};
const flags = () => repo.getStandingEnduranceSchedule().days.map((d) => !!d.optional);

test("a run they may leave is kept as optional, said in the receipt, and undone on its own", () => {
  const firm = [{ dow: 2, kind: "easy" }, { dow: 5, kind: "easy" }];
  assert.doesNotMatch(say("I run Tuesdays and Fridays", firm), /optional/);
  const reply = say("Friday only if I feel like it", [firm[0], { ...firm[1], optional: true }]);
  assert.match(reply, /Tuesday easy and Friday easy \(optional\)/);
  assert.deepEqual(flags(), [false, true]);
  const made = db.prepare("SELECT id, summary FROM brain_decisions ORDER BY id DESC LIMIT 1").get();
  assert.equal(made.summary, "Your Friday run is optional");
  assert.equal(revertDecision(made.id).ok, true);
  assert.deepEqual(flags(), [false, false]);
});

test("the prompt teaches the flag", () => {
  assert.match(CHAT_ACTION_PROMPT_SPECS.set_endurance_schedule.guidance.join(" "), /one or two easy runs.*"optional": true/);
});
