// The lifting fact beside a real lifter: a true coach sentence stands, a stored "none" next
// to a live plan or recent lifting changes nothing, and their stated weekdays are never
// emptied beside something else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { applyChatActions, chatActionGates, chatLiftingNote } from "../dist/chatTurns.js";
import { groundReply, LIFTING_NONE_UNGROUNDED_VARIANTS } from "../dist/chatGrounding.js";
import { renderLiftingFactLine } from "../dist/chatActions.js";
import { todayStones } from "../dist/domain/today/today-stones.js";
import { renderDiscipline } from "../dist/prompt/shared.js";
import { getTrainingIntent, isStrengthLedIntent, statesNoLifting, trainingIntentOnFile } from "../dist/repo/training-intent.js";
import { localDateISO } from "../dist/repo/shared.js";

const say = (message, actions, extra = {}) => applyChatActions({ actions }, { agent: "stub", message, ...extra });
const ground = (reply, message, applied = []) => groundReply({ reply, applied, ctx: { message, proposedReply: reply } }).reply;
const corrected = (text) => LIFTING_NONE_UNGROUNDED_VARIANTS.some((line) => text.includes(line));
const plan = () => repo.savePlanDay(1, "Push", "Push", [{ exercise: "Barbell Bench Press", sets: 3, rep_low: 6, rep_high: 8 }]);
const NONE = { training_intent: { strength_role: "none" } };

test("a true coach sentence to a lifter is never replaced by the lifting correction", () => {
  for (const message of ["Can you fix my week around the long run?", "I lift Monday, Thursday and Saturday.", "I don't lift fasted."])
    for (const reply of [
      "I've updated Saturday so you don't lift the day after the long run.",
      "Got it, I've changed Thursday so you're not lifting back-to-back.",
      "Noted, you don't lift fasted, so breakfast comes first.",
      "Got it: the plan now has you not lifting the day before your race.",
      "Noted, on days you don't lift, a walk is plenty.",
      "Understood, that leaves Friday as the day you don't lift.",
    ])
      assert.equal(corrected(ground(reply, message)), false, `${message} / ${reply}`);
});

test("a false claim that it was saved is still corrected, on a turn about it", () => {
  const { applied } = say("I ran 5k today.", [{ type: "set_training_intent", strength_role: "none" }]);
  for (const claim of ["Noted, you don't lift.", "I've saved that you don't lift.", "I've marked you as not lifting."])
    assert.equal(corrected(ground(claim, "I ran 5k today.", applied)), true, claim);
});

test("someone with a plan is asked before anything is stored, unless they say it outright", () => {
  plan();
  const gate = (message, coach) => chatActionGates({ message, priorAssistant: { message: coach ?? null } });
  for (const [message, coach] of [["No.", "Do you lift at all?"], ["I don't lift, I mostly run."], ["I don't want to lift."]]) {
    assert.equal(chatLiftingNote(gate(message, coach)), "confirm", message);
    say(message, [{ type: "set_training_intent", strength_role: "none" }], { priorAssistant: { message: coach ?? null } });
    assert.equal(statesNoLifting(), false, message);
  }
  assert.equal(gate("I don't lift anymore.").lifting, "none");
  assert.equal(gate("On days I don't lift, I walk.").lifting, null);
  assert.match(renderLiftingFactLine("confirm"), /save nothing about it/);
});

test("the stated weekdays are never emptied beside it, only when asked", () => {
  const days = [{ dow: 1 }, { dow: 4 }];
  repo.setProfile({ strength_schedule: { days } });
  for (const says of ["none", "confirm", "lifts"]) assert.doesNotMatch(renderLiftingFactLine(says), /"days": \[\]/);
  for (const message of ["I don't lift.", "On days I don't lift, I walk.", "No."]) {
    say(message, [{ type: "set_strength_schedule", days: [] }]);
    assert.equal(repo.getStrengthSchedule().days.length, 2, message);
  }
  say("Clear my lifting days please", [{ type: "set_strength_schedule", days: [] }]);
  assert.equal(repo.getStrengthSchedule().days.length, 0);
});

function reads() {
  const intent = getTrainingIntent();
  return {
    intent,
    prompt: renderDiscipline({ training_intent: intent }, "training"),
    strengthLed: isStrengthLedIntent(intent),
  };
}

test("a stored none beside a live plan or recent lifting changes nothing they are coached by", () => {
  const order = { priorities: ["muscle", "strength", "longevity"], endurance_role: "supporting" };
  const setups = {
    plan,
    "recent lifting": () => repo.logSetByName({ date: localDateISO(), exercise: "Back Squat", weight: 185, reps: 5 }),
  };
  for (const [name, setup] of Object.entries(setups)) {
    db.exec("DELETE FROM plan_items; DELETE FROM logged_sets; DELETE FROM sessions;");
    setup();
    for (const training_intent of [null, order]) {
      repo.setProfile({ sex: "male", age: 40, height_cm: 180, weight_lb: 180, training_intent });
      const before = reads();
      repo.setProfile(NONE);
      assert.equal(statesNoLifting(), true);
      assert.deepEqual(reads(), before, name);
      assert.equal(trainingIntentOnFile().strength_role, "none", "settings still show what is on file");
    }
  }
  db.exec("DELETE FROM plan_items; DELETE FROM logged_sets; DELETE FROM sessions;");
  assert.match(reads().prompt, /DO NOT LIFT/);
  assert.equal(reads().strengthLed, false);
});

test("a sore morning still speaks on the strength stone of someone who does not lift", () => {
  const strength = () => todayStones(localDateISO()).stones.find((s) => s.key === "strength");
  repo.setProfile(NONE);
  const quiet = strength();
  repo.addCheckin(localDateISO(), { soreness: 5 });
  const sore = strength();
  assert.notEqual(sore.word, quiet.word);
  assert.equal(sore.tone, "watch");
  assert.ok(sore.line);
  assert.doesNotMatch(sore.line, /session|lift|sets?\b/i);
});

test("a plan beside a stored flag: \"you're lifting Monday\" is true and stands, so does \"you don't lift\"", () => {
  plan();
  repo.setProfile(NONE);
  for (const reply of ["Noted, you're lifting Monday, Wednesday and Friday.", "Noted, you don't lift."])
    assert.equal(ground(reply, "How is my week?"), reply);
});

test("chat: asking for a first plan after \"I don't lift\" opens the plan and saves nothing", () => {
  const message = "I don't lift. Can you build me a beginner plan?";
  const gates = chatActionGates({ message });
  assert.equal(gates.planRestructure, true);
  assert.equal(chatLiftingNote(gates), null, "no save-it line");
  say(message, [{ type: "set_training_intent", strength_role: "none" }]);
  assert.equal(statesNoLifting(), false);
  const items = [{ exercise: "Goblet Squat", sets: 3, rep_low: 8, rep_high: 10 }];
  const { applied } = say(message, [{ type: "plan_restructure", summary: "First plan", days: [{ day_number: 1, name: "Full body", items }] }]);
  assert.equal(applied[0].result.announced, true, "the same path an outright ask takes");
  plan();
  assert.equal(chatActionGates({ message }).planRestructure, false, "a question never replaces a plan they have");
  assert.equal(chatActionGates({ message: "I don't lift. I want a walking plan." }).lifting, "none");
});

test("\"I don't lift\" beside a plan offers to take it off, and only their yes does", () => {
  plan();
  const message = "I don't lift anymore.";
  assert.equal(chatLiftingNote(chatActionGates({ message })), "none_with_plan");
  const line = renderLiftingFactLine("none_with_plan");
  assert.match(line, /still there/);
  assert.doesNotMatch(line, /you'll leave lifting out/);
  const remove = { type: "plan_update", summary: "Take the lifting off", changes: [{ day_number: 1, exercise: "Barbell Bench Press", remove: true, reason: "they don't lift" }] };
  const refused = say(message, [{ type: "set_training_intent", strength_role: "none" }, remove]);
  assert.match(refused.applied.find((a) => a.type === "plan_update").error, /stays as it is/);
  assert.equal(repo.getPlanDay(1).items.length, 1);
  assert.equal(statesNoLifting(), true);
  say(line.match(/"(remove my lifting plan)"/)[1], [remove]);
  assert.equal(repo.getPlanDay(1).items.length, 0);
});
