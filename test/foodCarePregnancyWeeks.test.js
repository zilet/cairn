// What a yes to "are you pregnant?" says besides the yes: how far along, and that the baby may be
// here or lost. Their number wins over the record's, a number that is something else changes
// nothing, and the pregnancy stands until they answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { db, repo } from "./_seed.js";
import { askCare, careQuestions } from "../dist/repo/food-care-ask.js";
import { learnFoodCare } from "../dist/repo/food-care-learn.js";
import { foodCareFacts } from "../dist/repo/food-care.js";
import { withFoodCare } from "../dist/repo/food-care-voice.js";

const WOMAN = {
  sex: "female",
  age: 31,
  height_cm: 165,
  weight_lb: 176,
  goal_weight_lb: 150,
  goal_mode: "lose",
  activity_factor: 1.5,
};
let last = null;
const turn = (message) => {
  learnFoodCare(message, { own: "chat", reply_to: last });
  const { reply, sent } = withFoodCare("Ok.", message);
  sent();
  last = reply;
  return reply;
};
/** A record says 14 weeks and they are asked; this is their answer. */
const answered = (words, weeks = 14) => {
  db.exec("DELETE FROM memory; DELETE FROM nutrition_targets; DELETE FROM app_state WHERE key LIKE 'food_care%'");
  repo.setProfile({ allergies: "", ...WOMAN });
  const line = "A health record on file mentions a pregnancy. Are you pregnant?";
  askCare({ key: "document_pregnancy", line, yes: { topic: "pregnancy", state: "on", weeks } });
  last = null;
  assert.ok(turn("hi").endsWith(line));
  return turn(words);
};
const asked = () => careQuestions().map((q) => q.key);
const state = () => {
  const { pregnancy, pregnancy_weeks, after_pregnancy } = foodCareFacts();
  return pregnancy ? pregnancy_weeks : after_pregnancy ? "after" : "off";
};
/** Not taken as their answer: nothing is filed and the question stays. */
const OPEN = ["off", ["document_pregnancy"]];

test("a yes with the weeks in it files their weeks", () => {
  for (const [words, weeks] of [
    ["yes", 14],
    ["yes 22 weeks", 22],
    ["Yes, 22 weeks!", 22],
    ["yess 22 weeks", 22],
    ["yes 22w", 22],
    ["yes 22w3d", 22],
    ["yes 22+3", 22],
    ["yes, 22 wks 3 days", 22],
    ["yes 22 weeeks", 22],
    ["yes twenty two weeks", 22],
    ["yes forty-one weeks", 41],
    ["yes 22 to 23 weeks", 22],
    ["yes about 22 weeks now", 22],
    ["yes, I'm 22 weeks", 22],
    ["yes but 22 weeks", 22],
    ["yes, 22 weeks not 14", 22],
    ["yes, not 14 weeks, 22 weeks", 22],
    ["yes, twins, 22 weeks", 22],
    ["yes 22 weeks, due in 18 weeks", 22],
    ["yes 9 weeks", 9],
    ["yes 20 weeks, it's a boy", 20],
    ["yes 20 weeks it's a boy", 20],
    ["yes 12 weeks, lost my first baby last year", 12],
    ["yes 12 weeks, scared I'll miscarry", 12],
    ["yes 38 weeks, due any day now", 38],
    ["yes 38 weeks, baby is kicking", 38],
    ["yes, 38 weeks with twins", 38],
  ]) {
    answered(words);
    assert.deepEqual([state(), asked()], [weeks, []], words);
  }
  answered("yes 22 weeks", null);
  assert.equal(state(), 22, "none on record before");
});

test("a number that is not how far along they are leaves the record's weeks", () => {
  for (const words of [
    "yes, 22 weeks ago",
    "yes, 18 more weeks",
    "yes, due in 6 weeks",
    "yes in 6 weeks",
    "yes, 6 weeks until I'm due",
    "yes, for 3 weeks now",
    "yes, for the last 5 weeks",
    "yes, 45 weeks",
    "yes 0 weeks",
    "yes, 22 weeks, 24 weeks",
  ]) {
    answered(words);
    assert.deepEqual([state(), asked()], [14, []], words);
  }
});

test("words that may be about something or somebody else keep the question open", () => {
  for (const words of [
    "yes, 22 weeks left",
    "yes 18 weeks to go",
    "yes, she's 22 weeks",
    "yes, my wife is 22 weeks",
    "yes, my sister, 22 weeks",
    "yes, 22 weeks, my sister's baby is here",
    "yes 12 week plan sounds good",
    "yes 36 weeks, wait no",
    "yes, 22 weeks, just kidding",
    "yes 22 weeks, not anymore",
    "yes, my last scan was at 20 weeks",
    "22 weeks",
  ]) {
    answered(words);
    assert.deepEqual([state(), asked()], OPEN, words);
  }
});

test("near term a baby in the yes keeps the pregnancy on and asks once whether it ended", () => {
  for (const words of [
    "yes 38 weeks, healthy boy",
    "yes 38 weeks healthy boy",
    "yes 38 weeks, it's a girl",
    "yes, 38 weeks. he's here",
    "yes 38 weeks, he arrived yesterday",
    "yes 38 weeks but he's here now",
    "yes 38 weeks, gave birth yesterday",
  ]) {
    assert.match(answered(words), /Did your pregnancy end in the last six weeks\?/, words);
    assert.deepEqual([state(), asked()], [38, ["ending"]], words);
    assert.doesNotMatch(turn("no"), /\?/, words);
    assert.deepEqual([state(), asked()], [38, []], `${words}, then no`);
    answered(words);
    turn("yes");
    assert.deepEqual([state(), asked()], ["after", []], `${words}, then yes`);
  }
  answered("yes 33 weeks, healthy boy");
  assert.deepEqual([state(), asked()], [33, []]);
});

test("a birth they say plainly needs no question", () => {
  for (const words of ["yes, 38 weeks, she was born yesterday", "yes, 38 weeks, baby is here"]) {
    answered(words);
    assert.deepEqual([state(), asked()], ["after", []], words);
  }
});

test("a loss in the yes is asked about gently at any week, and is never a mistake", () => {
  for (const [words, weeks] of [
    ["yes, 22 weeks, we lost her", 22],
    ["yes 22 weeks, but I lost it", 22],
    ["yes 22 weeks, miscarried", 22],
    ["yes, 38 weeks, stillborn", 38],
    ["yes, 38 weeks, no heartbeat", 38],
  ]) {
    const reply = answered(words);
    assert.match(reply, /I'm so sorry\. Was that in the last six weeks\?/, words);
    assert.doesNotMatch(reply, /pregnant/, words);
    assert.deepEqual([state(), asked()], [weeks, ["ending"]], words);
    assert.doesNotMatch(turn("yes"), /mistake|taken the pregnancy|congrat/i, words);
    assert.equal(state(), "after", words);
  }
});
