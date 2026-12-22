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

test("a no that puts the weeks right is a yes with their weeks", () => {
  for (const words of [
    "no, 22 weeks",
    "no 22 weeks",
    "no I'm 22 weeks",
    "nope, 22w",
    "not 14, 22",
    "not 14 weeks, 22 weeks",
    "no, not 14 weeks but 22",
    "no, it's 22 weeks, not 14",
    "wrong, 22 weeks",
    "no, 22 weeks, it's a boy",
  ]) {
    answered(words);
    assert.deepEqual([state(), asked()], [22, []], words);
  }
  answered("no, 38 weeks, healthy boy");
  assert.deepEqual([state(), asked()], [38, ["ending"]]);
});

test("a no with weeks that are past or somebody else's is no yes, and an unclear one is asked once more", () => {
  for (const words of [
    "no",
    "no, I'm not pregnant",
    "not anymore",
    "no, that ended 22 weeks ago",
    "no, miscarried last year",
    "no, she's 22 weeks",
    "no, my wife is 22 weeks",
    "no, 22 weeks postpartum",
    "no, i'm not pregnant, 22 weeks into training",
    "no, 2 weeks late",
    "no, no baby here",
  ]) {
    answered(words);
    assert.deepEqual([state(), asked()], ["off", []], words);
  }
  for (const words of ["no, I lost it at 22 weeks", "no, 22 weeks, we lost her"]) {
    assert.match(answered(words), /I'm so sorry\. Was that in the last six weeks\?/, words);
    assert.deepEqual([state(), asked()], ["off", ["ending"]], words);
  }
  for (const words of ["no, I was 22 weeks", "no, delivered at 38 weeks", "no, 38 weeks, he's here"]) {
    assert.match(answered(words), /Did your pregnancy end/, words);
    assert.equal(state(), "off", words);
  }
  answered("no more, 22 weeks");
  assert.deepEqual([state(), asked()], OPEN);
  for (const words of ["no, 22", "no, 5 months", "no, due in 6 weeks", "no, I'm not 14 weeks", "no, 22 weeks ago"]) {
    assert.match(answered(words), /Are you pregnant\?$/, words);
    assert.deepEqual([state(), asked()], OPEN, words);
    assert.doesNotMatch(turn(words), /\?/, `${words}: never a third time`);
  }
});

/** One open question, answered in chat. */
const reply = (line, yes, words, more = {}) => {
  askCare({ key: "asked", line, yes, ...more });
  last = null;
  assert.ok(turn("hi").endsWith(line));
  return turn(words);
};
const nobody = () => {
  db.exec("DELETE FROM memory; DELETE FROM nutrition_targets; DELETE FROM app_state WHERE key LIKE 'food_care%'");
  repo.setProfile({ allergies: "", ...WOMAN });
  last = null;
};

test("a pregnancy on record comes off on a no only when the no is plain", () => {
  const did = (words) => {
    nobody();
    learnFoodCare("I'm 14 weeks pregnant", { own: "chat" });
    reply(
      "I'll take the pregnancy off your record. Did it end in the last six weeks?",
      { topic: "pregnancy", state: "off", weeks: 14, ended_days: 0 },
      words,
      { no: { topic: "pregnancy", state: "off" } }
    );
    return state();
  };
  for (const words of ["no, 22 weeks", "no I'm 22 weeks", "not 14, 22"]) assert.equal(did(words), 22, words);
  for (const words of [
    "no, due in march",
    "no, 5 months",
    "no, not 14 weeks",
    "no, baby is fine",
    "no, she's 22 weeks",
    "no, had a scan at 22 weeks",
  ]) {
    assert.equal(did(words), 14, words);
    assert.deepEqual(asked(), ["asked"], words);
  }
  for (const words of [
    "no",
    "no!",
    "no, 3 months ago",
    "no, never was",
    "no, I'm not pregnant",
    "no, it ended last year",
  ])
    assert.equal(did(words), "off", words);

  for (const words of ["no, 22 weeks", "yes im 22 weeks not 14"]) {
    nobody();
    turn("I'm 14 weeks pregnant");
    assert.match(turn("that's not right"), /off your record\?$/);
    turn(words);
    assert.equal(state(), 22, words);
  }
});

const ASKED = {
  allergies: ["Are you allergic to those?", { topic: "allergy", state: "on", foods: ["peanut", "milk"] }],
  ckd: ["Do you have kidney disease?", { topic: "ckd", state: "on" }],
  dialysis: ["Are you on dialysis?", { topic: "dialysis", state: "on" }],
  breastfeeding: ["Are you breastfeeding?", { topic: "breastfeeding", state: "on" }],
  eating_disorder: ["Have you had an eating disorder?", { topic: "eating_disorder", state: "on" }],
  clinician_protein: [
    "Is 60 g theirs?",
    { topic: "clinician_protein", state: "on", protein: { bound: "target", g_per_kg: null, g_per_day: 60 } },
  ],
  clinician_kcal: ["Is 1,800 theirs?", { topic: "clinician_kcal", state: "on", kcal: { bound: "target", kcal: 1800 } }],
  age: ["Are you that old?", { topic: "age", state: "on", age: 17 }],
};
test("a no that corrects any other care question keeps what it corrects to, or is asked once more", () => {
  const protein = (bound, g_per_day) => ({ bound, g_per_kg: null, g_per_day });
  const NO = "no";
  const AGAIN = "asked again";
  for (const [topic, words, want] of [
    ["allergies", "no, just peanuts", "peanuts"],
    ["allergies", "no, peanuts not milk", "peanuts"],
    ["allergies", "no, tree nuts", "tree nuts"],
    ["allergies", "no, milk is fine", AGAIN],
    ["allergies", "no, just kidding", NO],
    ["allergies", "no, chicken tonight", NO],
    ["ckd", "no, stage 3", true],
    ["ckd", "no, it's stage 2 not 3", true],
    ["ckd", "no, early stage", AGAIN],
    ["ckd", "no, my dad is stage 3", NO],
    ["ckd", "no, my kidneys are fine", NO],
    ["dialysis", "no, twice a week", AGAIN],
    ["dialysis", "no, not yet", NO],
    ["breastfeeding", "no, just pumping", AGAIN],
    ["breastfeeding", "no, only at night", AGAIN],
    ["breastfeeding", "no, formula", NO],
    ["breastfeeding", "no i stopped", NO],
    ["eating_disorder", "no, bulimia", AGAIN],
    ["eating_disorder", "no, my sister had anorexia", NO],
    ["clinician_protein", "no, 90 g", protein("target", 90)],
    ["clinician_protein", "not 60, 90", protein("target", 90)],
    ["clinician_protein", "no, at most 90 g", protein("limit", 90)],
    ["clinician_protein", "no, 0.8 g per kg", AGAIN],
    ["clinician_protein", "no, my sister gets 90 g", NO],
    ["clinician_kcal", "no, at least 2000", { bound: "minimum", kcal: 2000 }],
    ["age", "not 17, 16", 16],
    ["age", "no, nearly 17", AGAIN],
    ["age", "no, 18", NO],
    ...Object.keys(ASKED).map((topic) => [topic, "no", NO]),
  ]) {
    nobody();
    reply(ASKED[topic][0], ASKED[topic][1], words);
    const kept = { ...foodCareFacts(), allergies: repo.getProfile().allergies, age: repo.getProfile().age }[topic];
    const label = `${topic}: ${words}`;
    if (want === NO || want === AGAIN) {
      assert.ok(!kept || kept === 31, label);
      assert.deepEqual(asked(), want === AGAIN ? ["asked"] : [], label);
    } else assert.deepEqual([kept, asked()], [want, []], label);
  }
});
