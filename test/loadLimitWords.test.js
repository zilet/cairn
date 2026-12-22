// loadLimitWords.test.js — "dumbbells up to 25 lb" holds a plan, so only words that really say how
// heavy THEIR weights go may do it (load-limit-words.ts, equipment-said.ts), and what the log
// contradicts is asked once before anything changes (equipment-question.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { repo } from "./_seed.js";
import { applyChatActions } from "../dist/chatTurns.js";
import { reconcileChatPlanReply } from "../dist/chat-reconcile.js";
import { revertDecision } from "../dist/domain/brain/autonomy-service.js";
import { answerEquipmentQuestion, recordStatedEquipment } from "../dist/domain/training/stated-equipment.js";
import { equipmentAnswer } from "../dist/domain/training/equipment-question.js";
import { parseEquipmentCapability } from "../dist/repo/equipment-capability.js";
import { getEquipmentProfile, setEquipmentProfile, standingEquipment } from "../dist/repo/equipment.js";
import { standingLoadLimit } from "../dist/repo/load-ceiling.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";

const TODAY = localDateISO();
const ago = (n) => addDaysISO(TODAY, -n);
const say = (message, equipment = message) => recordStatedEquipment({ message, equipment });
const read = (text) => parseEquipmentCapability(text).limits ?? null;
const plan = () => repo.getPlan().flatMap((d) => d.items.map((i) => [i.exercise, i.target_weight, i.rep_low, i.rep_high]));
const LIFTS = [["Barbell Row", 135], ["Back Squat", 205], ["Dumbbell Row", 60], ["Lateral Raise", 15], ["Hammer Curl", 30], ["Kettlebell Swing", 53]];

function gymLifter() {
  repo.savePlanDay(1, "Full", null, LIFTS.map(([exercise, target_weight]) => ({ exercise, sets: 3, rep_low: 6, rep_high: 10, target_weight })));
  for (const n of [9, 5, 2]) for (const [exercise, weight] of LIFTS) repo.logSetByName({ exercise, weight, reps: 8, date: ago(n) });
}

test("a top is a top, a list is a list, and steps are every weight between", () => {
  const dumbbell = (text) => read(text)?.dumbbell;
  for (const [text, max] of [
    ["my heaviest dumbbell is 35 pounds", 35],
    ["dumbbells max out at 40lbs", 40],
    ["heaviest dbs i got are 30s", 30],
    ["my dumbbells dont go past 40 lb", 40],
    ["nothing heavier than 30 lb dumbbells at home", 30],
    ["my bowflex dumbbells go from 5 to 52.5", 52.5],
    ["those spinlock dumbbells i have wont hold more than 45 lb each", 45],
    ["actually my dumbbells go up to 30 not 25", 30],
  ])
    assert.deepEqual(dumbbell(text), { max }, text);
  assert.deepEqual(dumbbell("I've got DBs from 5-25lbs in 5lb jumps"), { max: 25, loads: [5, 10, 15, 20, 25] });
  assert.deepEqual(dumbbell("dumbbells: 10, 15, 20 lb"), { max: 20, loads: [10, 15, 20] });
  assert.deepEqual(dumbbell("a pair of 20 lb dumbbells"), { max: 20, loads: [20] });
  assert.deepEqual(read("dumbbells up to 40 lb and a 24kg kettlebell"), {
    dumbbell: { max: 40 },
    kettlebell: { max: 52.91, loads: [52.91] },
  });
});

test("weights by lift: the higher one, or none", () => {
  assert.deepEqual(read("dumbbells, 20 lb for curls and 50 lb for rows"), { dumbbell: { max: 50 } });
  assert.equal(read("dumbbells, 20 lb for curls"), null);
});

test("a gym whose dumbbells stop somewhere is still a gym", () => {
  for (const text of ["my gym's dumbbells stop at 66 lb", "our gym only has dumbbells up to 66 lb", "nothing over 66 lb in the dumbbell rack at my gym"]) {
    const said = parseEquipmentCapability(text);
    assert.equal(said.statement, "gym", text);
    assert.deepEqual(said.limits, { dumbbell: { max: 66 } }, text);
  }
  assert.notEqual(parseEquipmentCapability("the gym is closed, dumbbells up to 25 lb").statement, "gym");
});

const NOT_A_LIMIT = [
  "my wife has 10 lb dumbbells",
  "her dumbbells stop at 15 lb",
  "my roommate's kettlebell is 50 lb but I can't use it",
  "the airbnb listing claims dumbbells up to 30kg, we'll see",
  "I curled 25 lb dumbbells yesterday",
  "my dumbbell bench is stuck at 25 lb each hand",
  "my dumbbell curls are up to 35 lb now",
  "the heaviest dumbbell i can press is 40 lb",
  "should I get a 20 kg kettlebell?",
  "my doctor said no dumbbells over 10 lb for six weeks",
  "cant go above 20 lb dumbbells with my elbow",
  "I wish I had dumbbells up to 50",
  "used to have dumbbells up to 25",
  "I sold my 25 lb dumbbells",
  "the 40 lb dumbbells at my gym are always taken",
  "lost 25 lb training with dumbbells",
  "news said some dude swung a 90kg kettlebell for a record",
];
test("a weight that is not theirs, or no limit at all, changes nothing for a gym lifter", () => {
  gymLifter();
  const before = plan();
  for (const text of NOT_A_LIMIT) {
    say(text);
    // The model may quote only the part that sounds like equipment.
    const part = /(?:\d+ ?(?:lb|kg) )?(?:dumbbells?|kettlebell)(?: up to \d+ ?\w*)?/.exec(text)?.[0];
    say(text, part);
    assert.equal(read(text), null, text);
    assert.equal(getEquipmentProfile().equipment, null, text);
    assert.deepEqual(plan(), before, text);
  }
});

test("less than their log shows is asked once; a yes acts with an Undo, a no is remembered", () => {
  gymLifter();
  const before = plan();
  const first = say("my heaviest dumbbell is 35 pounds");
  assert.equal(first.ok, false);
  assert.match(first.error, /stays as it is\. You've been lifting 205 lb on Back Squat\. Is this all you have to train with now: dumbbells up to 35 lb and bodyweight\?$/);
  assert.deepEqual(plan(), before);
  assert.equal(answerEquipmentQuestion("yes", "Something else?"), null, "only right after the question");
  assert.equal(answerEquipmentQuestion("no, I still go to the gym", first.error).answer, "no");
  assert.match(say("my heaviest dumbbell is 35 pounds").error, /You told me that is not all you have/);
  assert.deepEqual(plan(), before);

  setEquipmentProfile("full gym");
  const asked = say("the dumbbells here only go to 50 lb");
  assert.match(asked.error, /You've been lifting 60 lb on Dumbbell Row\. Is 50 lb the most you have now\?$/);
  const { answer, result } = answerEquipmentQuestion("yeah thats the most they go", asked.error);
  assert.equal(answer, "yes");
  assert.equal(standingEquipment().statement, "gym");
  assert.equal(plan().find(([name]) => name === "Dumbbell Row")[1], 50);
  assert.equal(revertDecision(result.decision_id).ok, true);
  assert.deepEqual(plan(), before);
});

test("said over again after being asked is an answer; the same message twice is not", () => {
  gymLifter();
  assert.equal(say("I have dumbbells up to 25 lb").ok, false);
  assert.equal(say("I have dumbbells up to 25 lb").ok, false);
  assert.equal(say("like I said, I have dumbbells up to 25 lb").ok, true);
});

test("how they train from now on acts at once", () => {
  for (const text of ["I train at home now with dumbbells up to 25", "quit the gym, just dumbbells up to 25 lb", "I only have dumbbells up to 25 lb now"]) {
    setEquipmentProfile(null);
    gymLifter();
    const before = plan();
    const out = say(text);
    assert.equal(out.ok, true, text);
    assert.equal(plan().find(([name]) => name === "Dumbbell Row")[1], 25);
    assert.equal(revertDecision(out.decision_id).ok, true);
    assert.deepEqual(plan(), before);
  }
  for (const text of ["on weekends I train at home with dumbbells up to 25", "when I train at home I have dumbbells up to 25 lb"])
    assert.equal(say(text).ok, false, text);
});

test("one more pair is not the most there is", () => {
  setEquipmentProfile("dumbbells up to 50 lb");
  say("I have a pair of 20 lb dumbbells");
  assert.deepEqual(standingEquipment().limits, { dumbbell: { max: 50 } });
  say("my dumbbells only go up to 20 lb");
  assert.deepEqual(standingEquipment().limits, { dumbbell: { max: 20 } });
});

test("any lift done with the thing raises its limit; on the same day only a set logged after", () => {
  repo.logSetByName({ exercise: "Dumbbell Row", weight: 40, reps: 8, date: TODAY });
  setEquipmentProfile("dumbbells up to 25 lb");
  assert.deepEqual(standingLoadLimit("Dumbbell Row"), { max: 25 }, "logged before it was said");
  repo.logSetByName({ exercise: "Hammer Curl", weight: 30, reps: 8, date: TODAY });
  assert.deepEqual(standingLoadLimit("Dumbbell Row"), { max: 30 });
  setEquipmentProfile("a pair of 25 lb dumbbells", ago(3));
  repo.logSetByName({ exercise: "Lateral Raise", weight: 10, reps: 12, date: ago(1) });
  assert.deepEqual(standingLoadLimit("Dumbbell Row").loads.slice(0, 2), [10, 25], "a lighter one is one they have");
  setEquipmentProfile("dumbbells up to 25 lb", ago(3));
  repo.logSetByName({ exercise: "Weighted Pull-Up", weight: 45, reps: 5, date: ago(1) });
  assert.equal(standingLoadLimit("Dumbbell Row").max, 40, "a belt is not a dumbbell");
});

test("in chat the yes is read by the server, whatever the model did with it", () => {
  gymLifter();
  const asked = say("I have dumbbells up to 25 lb").error;
  const reply = reconcileChatPlanReply("Got it. Want me to swap your rows?", "I have dumbbells up to 25 lb", [{ type: "set_equipment", error: asked }], []);
  assert.ok(reply.endsWith(asked));
  assert.doesNotMatch(reply, /swap your rows/);
  const { applied } = applyChatActions({ actions: [] }, { message: "yep thats all i have", priorAssistant: { message: reply } });
  assert.deepEqual(applied.map((a) => [a.type, a.result?.ok]), [["set_equipment", true]]);
  assert.deepEqual(standingEquipment().limits, { dumbbell: { max: 25 } });
});

test("which answers are a yes", () => {
  for (const text of ["yes", "Yep", "yeah thats all i have now", "correct", "yes, home gym only", "yes. what should i do today?"])
    assert.equal(equipmentAnswer(text), "yes", text);
  for (const text of ["no", "nope, they go to 50", "no i still have the gym"]) assert.equal(equipmentAnswer(text), "no", text);
  for (const text of ["yes but the gym has more", "maybe", "why do you ask", "yes and i still use the gym"])
    assert.equal(equipmentAnswer(text), null, text);
});
