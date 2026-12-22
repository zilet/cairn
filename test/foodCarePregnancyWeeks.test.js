// What a yes to "are you pregnant?" says besides the yes: how far along, and that the baby may be
// here or lost. Their number wins over the record's, a number that is something else changes
// nothing, and the pregnancy stands until they answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { db, localDaysAgo, repo } from "./_seed.js";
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

/** What the reply said, in one word. */
const tone = (reply) =>
  /so sorry\. Was that/.test(reply)
    ? "gentle ask"
    : /so sorry/.test(reply)
      ? "loss"
      : /Did your pregnancy end|Did it end/.test(reply)
        ? "neutral ask"
        : /Are you pregnant\?/.test(reply)
          ? "asked again"
          : "";

test("a loss feared, or one before this, is never met with a sorry while she is pregnant", () => {
  for (const [words, weeks, want] of [
    ["yes 22 weeks, had a miscarriage scare", 22, ""],
    ["yes 8 weeks, threatened miscarriage, on bed rest", 8, ""],
    ["yes 30 weeks, rainbow baby after a stillbirth", 30, ""],
    ["yes 22 weeks, no heartbeat issues, all good", 22, ""],
    ["yes 20 weeks, lost it when I saw the scan lol", 20, ""],
    ["yes 20 weeks, after a miscarriage last year", 20, ""],
    ["yes 22 weeks, haven't lost it", 22, ""],
    ["yes 22 weeks, thought we lost her but she is fine", 22, ""],
    ["yes 20 weeks, had the twins scan", 20, ""],
    ["yes 22 weeks, my third after 2 miscarriages", 22, ""],
    ["yes 22 weeks, lost the baby weight already", 22, ""],
    ["yes 22 weeks, there was no heartbeat", 22, "gentle ask"],
    ["yes 22 weeks, we lost her and i'm not ok", 22, "gentle ask"],
    ["yes 22 weeks, baby passed all the checks", 22, ""],
    ["yes 39 weeks, he was born sleeping", 39, "gentle ask"],
    ["yes 22 weeks, we lost our son", 22, "gentle ask"],
    ["yes, 22 weeks, we lost her yesterday", 22, "gentle ask"],
    ["yes 12 weeks, had an abortion", 12, "neutral ask"],
  ]) {
    assert.equal(tone(answered(words)), want, words);
    assert.equal(state(), weeks, words);
  }
  for (const [words, want] of [
    ["no, I had an abortion", "neutral ask"],
    ["no, I terminated", "neutral ask"],
    ["no, that was a chemical pregnancy", "gentle ask"],
    ["no, it wasn't viable", "gentle ask"],
    ["no, he was born sleeping", "gentle ask"],
    ["no, miscarriage scare but all good", "asked again"],
    ["no, 22 weeks, she is doing great", "asked again"],
    ["no, I'm not sure how far", "asked again"],
  ]) {
    assert.equal(tone(answered(words)), want, words);
    assert.equal(state(), "off", words);
  }
});

test("a plain denial is believed in one go", () => {
  for (const words of [
    "no",
    "nah",
    "nope!",
    "no I am not",
    "no i'm not",
    "I'm not pregnant",
    "no, not pregnant",
    "no, never was",
    "no, I was never pregnant",
    "no, that's an old record",
    "no, the test was negative",
    "no, that was years ago",
    "no, it's a mistake",
    "no, wrong person",
    "no, that's my sister",
    "no thanks",
  ]) {
    assert.equal(tone(answered(words)), "", words);
    assert.deepEqual([state(), asked()], ["off", []], words);
  }
});

test("the six-weeks question takes a pregnancy off only on a clear word that it ended before, or never was", () => {
  const did = (words, daysAgo = 0) => {
    nobody();
    learnFoodCare("I'm 14 weeks pregnant", { own: "chat" });
    const said = reply(
      "I'll take the pregnancy off your record. Did it end in the last six weeks?",
      { topic: "pregnancy", state: "off", weeks: 14, ended_days: 0 },
      words,
      { no: { topic: "pregnancy", state: "off" } }
    );
    return [state(), tone(said)];
  };
  for (const words of [
    "no it hasn't ended",
    "no, it's not over",
    "no, I haven't lost it",
    "no thanks, keep it",
    "no, not over, not ended, still pregnant",
    "no, he's not born yet",
    "no, I have not delivered",
    "no, baby's born in april hopefully",
    "no, I'm not due until may",
    "no, I had my scan before lunch and all good",
    "no, I miscarried years ago, this one is fine",
    "no wait",
    "no, just a miscarriage scare",
    "no, five months",
    "no, my sister lost hers",
    "no it didn't end",
    "no, that's wrong",
    "no, I'm not pregnant with twins, just one",
    "no, my last one ended last year",
    "no, that was a mistake, I am still pregnant",
  ])
    assert.equal(did(words)[0], 14, words);
  for (const words of [
    "no",
    "no.",
    "nope",
    "no thanks",
    "no, sorry",
    "no, I'm not pregnant",
    "no i'm not",
    "no, never was",
    "no, I never was pregnant",
    "no, it was a mistake",
    "no, wrong person",
    "no, that's an old record",
    "no, the test was negative",
    "no, longer ago",
    "no, it was before that",
    "no, more than six weeks ago",
    "no, 3 months ago",
    "no, almost a year ago",
    "no, it ended last year",
  ])
    assert.deepEqual(did(words), ["off", ""], words);
  for (const words of [
    "no, 22 weeks, we lost her",
    "no, we lost her",
    "no, we lost her at 22 weeks",
    "no, I had a miscarriage",
    "no, he was born sleeping",
    "no, I lost it 2 weeks ago",
  ]) {
    assert.deepEqual(did(words), ["after", "loss"], words);
    assert.deepEqual(asked(), [], words);
  }
  for (const words of [
    "no, I had an abortion",
    "no, I gave birth",
    "no, 2 weeks ago",
    "no, last week",
    "no, not pregnant anymore",
  ])
    assert.deepEqual(did(words), ["after", ""], words);
});

test('a scare told in passing, or as an answer to "should I take it off?", ends nothing', () => {
  for (const words of [
    "I had a miscarriage scare",
    "I had a threatened miscarriage",
    "no, just a miscarriage scare",
    "yes, just a miscarriage scare, all good",
  ]) {
    nobody();
    turn("I'm 14 weeks pregnant");
    if (/^(?:no|yes)/.test(words)) turn("that's not right");
    assert.doesNotMatch(turn(words), /sorry/, words);
    assert.equal(state(), 14, words);
  }
});

test("another number than the one asked about: a stricter one holds at once, any other is asked once more", () => {
  const protein = (bound, g) => ({
    topic: "clinician_protein",
    state: "on",
    protein: { bound, g_per_kg: null, g_per_day: g },
  });
  const setup = (bound, words, kidneys = true) => {
    nobody();
    if (kidneys) learnFoodCare("I have kidney disease.", { own: "chat" });
    const say = { limit: "at most 60 g", target: "60 g", minimum: "at least 60 g" }[bound];
    learnFoodCare(`My kidney doctor wants me at ${say} of protein.`, { own: "chat" });
    assert.deepEqual(foodCareFacts().clinician_protein, protein(bound, 60).protein);
    const said = reply("Does your care team want 90 g now?", protein(bound, 90), words, { loosens: true });
    return [foodCareFacts().clinician_protein.g_per_day, said];
  };
  for (const bound of ["limit", "target"]) {
    for (const words of ["no, 50 g", "no, it's 50 now", "not 90, 50"]) {
      assert.equal(setup(bound, words)[0], 50, `${bound}: ${words}`);
      assert.deepEqual(asked(), [], `${bound}: ${words}`);
    }
    const [held, said] = setup(bound, "no, 70 g");
    assert.equal(held, 60, bound);
    assert.match(said, /70 g/, bound);
    turn("yes");
    assert.equal(foodCareFacts().clinician_protein.g_per_day, 70, bound);
    for (const words of ["no", "no, 60 g", "no, still 60", "no, my sister gets 50 g"]) {
      assert.equal(setup(bound, words)[0], 60, `${bound}: ${words}`);
      assert.deepEqual(asked(), [], `${bound}: ${words}`);
    }
  }
  assert.equal(setup("minimum", "no, 70 g", false)[0], 70);
  const [held, said] = setup("minimum", "no, 50 g", false);
  assert.equal(held, 60);
  assert.match(said, /50 g/);
});

/** A pregnancy at 14 weeks on record, and an answer to the six-weeks question. */
const sixWeeks = (words, never = true) => {
  nobody();
  learnFoodCare("I'm 14 weeks pregnant", { own: "chat" });
  return reply(
    "Did it end in the last six weeks?",
    { topic: "pregnancy", state: "off", ended_days: 0, ...(never ? { weeks: 14 } : {}) },
    words,
    never ? { no: { topic: "pregnancy", state: "off" } } : {}
  );
};
const keptPregnancy = () => repo.listMemory().find((m) => m.source === "food_care").content;

test("how far along they were last week is no end: the weeks they are now count", () => {
  for (const words of [
    "no, I was 14 weeks last week, 15 now",
    "no, I was 14 weeks last week, I'm 15 weeks now",
    "no, I was 14 weeks last week, now 15",
    "no, I was 14 weeks last week and 15 weeks now",
  ]) {
    sixWeeks(words);
    assert.deepEqual([state(), asked()], [15, []], words);
    answered(words);
    assert.deepEqual([state(), asked()], [15, []], `${words}: are you pregnant?`);
  }
  sixWeeks("no, I was 14 weeks last week");
  assert.equal(state(), 14);
});

test("a loss with its month or its day is filed on that day, with the loss reply and no question", () => {
  const month = (back) => {
    const day = new Date();
    day.setDate(15);
    day.setMonth(day.getMonth() - back);
    return day.toLocaleDateString("en-US", { month: "long" }).toLowerCase();
  };
  for (const words of [
    `no, I lost the baby in ${month(4)}`,
    `no, we lost her in ${month(4)}`,
    `no, I miscarried in ${month(4)}`,
  ]) {
    const said = sixWeeks(words);
    assert.equal(tone(said), "loss", words);
    assert.doesNotMatch(said, /pregnant|\?/, words);
    assert.deepEqual([state(), asked()], ["off", []], words);
    assert.match(keptPregnancy(), /ended \d{4}-\d\d-\d\d/, words);
  }
  for (const words of [
    `no, baby's born in ${month(-4)}`,
    `no, I haven't lost the baby, due in ${month(-4)}`,
    `no, lost my first in ${month(4)}`,
    `no, I lost one in ${month(4)}, this one is fine`,
    `no, had a miscarriage scare in ${month(1)}`,
  ]) {
    sixWeeks(words);
    assert.equal(state(), 14, words);
  }

  for (const words of [
    "yes, miscarriage two weeks ago",
    "yes, a miscarriage 2 weeks ago",
    "yes miscarried two weeks ago",
  ]) {
    for (const [question, ask] of [
      ["six weeks", () => sixWeeks(words)],
      ["six weeks, no number", () => sixWeeks(words, false)],
      ["are you pregnant?", () => answered(words)],
    ]) {
      const said = ask();
      assert.equal(tone(said), "loss", `${question}: ${words}`);
      assert.deepEqual([state(), asked()], ["after", []], `${question}: ${words}`);
      assert.match(keptPregnancy(), new RegExp(`ended ${localDaysAgo(14)}`), `${question}: ${words}`);
    }
  }
});

test("nobody asked about a loss is told she is noted as pregnant, whatever the coach wrote", () => {
  for (const coach of ["Ok.", "I'm so sorry to hear that.", "I'm sorry for your loss. Rest today."]) {
    nobody();
    const line = "A health record on file mentions a pregnancy. Are you pregnant?";
    askCare({ key: "document_pregnancy", line, yes: { topic: "pregnancy", state: "on", weeks: 14 } });
    turn("hi");
    const words = "yes 39 weeks, he was born sleeping";
    learnFoodCare(words, { own: "chat", reply_to: last });
    const said = withFoodCare(coach, words).reply;
    assert.match(said, /Was that in the last six weeks\?/, coach);
    assert.doesNotMatch(said, /pregnant/, coach);
  }
});

test("a loss with any older date gets the loss reply, and what is filed is only that it is over", () => {
  for (const words of [
    "no, we lost her two months ago",
    "no, I lost the baby two months ago",
    "no, we lost her 10 weeks ago",
    "no, I had a miscarriage three months ago",
    "no, I miscarried years ago",
    "no, we lost him last year",
  ]) {
    const said = sixWeeks(words);
    assert.equal(tone(said), "loss", words);
    assert.doesNotMatch(said, /\?|pregnan|rests at maintenance/, words);
    assert.deepEqual([state(), asked()], ["off", []], words);
    assert.doesNotMatch(keptPregnancy(), /ended \d/, words);
    assert.doesNotMatch(turn("ok, what's for dinner"), /sorry/, words);
  }
  for (const words of ["no, 3 months ago", "no, it ended last year"]) {
    assert.equal(tone(sixWeeks(words)), "", words);
    assert.equal(state(), "off", words);
  }
});

test("a birth further back takes the pregnancy off with the ordinary reply, and an older child does not", () => {
  const monthName = (back) => {
    const day = new Date();
    day.setDate(15);
    day.setMonth(day.getMonth() - back);
    return day.toLocaleDateString("en-US", { month: "long" }).toLowerCase();
  };
  for (const words of [
    "no, I gave birth 3 months ago",
    "no, I had him 3 months ago",
    "no, I had my son 3 months ago",
    `no, he was born in ${monthName(4)}`,
    `no, I gave birth in ${monthName(4)}`,
    "no, she's 3 months old now",
    "no, she's 3 months old now and doing great",
    "no, my son is four months",
    "no, our baby is ten weeks old",
    "no, I have a 4 month old",
    "no, she's 3 months old and I'm breastfeeding",
  ]) {
    for (const numbered of [true, false]) {
      const said = sixWeeks(words, numbered);
      assert.match(said, /taken the pregnancy off your record/, words);
      assert.doesNotMatch(said, /sorry|six weeks/, words);
      assert.deepEqual([state(), asked()], ["off", []], words);
      assert.equal(foodCareFacts().breastfeeding, /breastfeeding/.test(words), words);
    }
  }
  sixWeeks("no");
  nobody();
  learnFoodCare("I'm breastfeeding my 3 month old", { own: "chat" });
  const before = foodCareFacts();
  learnFoodCare("I'm 14 weeks pregnant", { own: "chat" });
  reply(
    "Did it end in the last six weeks?",
    { topic: "pregnancy", state: "off", weeks: 14, ended_days: 0 },
    "no, she's 3 months old now",
    { no: { topic: "pregnancy", state: "off" } }
  );
  assert.deepEqual(
    [state(), foodCareFacts().breastfeeding, foodCareFacts().child_days],
    ["off", true, before.child_days]
  );

  for (const words of [
    "no, my son is 3 years old",
    "no, she's 2 years old",
    "no, he was born 3 years ago",
    "no, I gave birth 3 years ago",
    "no, my son is 18 months old",
    "no, my sister's son is four months",
    "no, my son is four months and I'm pregnant again",
    "no, my son is four months, 15 weeks along with this one",
    "no, she's 22 weeks",
    "no, she's five months",
    `no, he's born in ${monthName(-4)}`,
    "no, he's not born yet",
  ]) {
    sixWeeks(words);
    assert.notEqual(state(), "off", words);
    assert.notEqual(state(), "after", words);
  }
  for (const words of ["no, I gave birth 2 weeks ago", "no, I gave birth"]) {
    sixWeeks(words);
    assert.equal(state(), "after", words);
  }
});

test("a month in the no to the first question is read as the day it was, with the same care", () => {
  const month = (back) => {
    const day = new Date();
    day.setDate(15);
    day.setMonth(day.getMonth() - back);
    return day.toLocaleDateString("en-US", { month: "long" }).toLowerCase();
  };
  const older = month(4);
  for (const words of [
    `no, stillbirth in ${older}`,
    `no, we lost her in ${older}`,
    `No, we lost our son in ${older}`,
    `no, we lost her on ${older} 3rd`,
    `no, we lost her on the 3rd of ${older}`,
    `no, we lost her last ${older}`,
    `no, I had a miscarriage in ${older}`,
    "no, we lost her two months ago",
    "no, I miscarried years ago",
    "no, we lost him last year",
  ]) {
    const said = answered(words);
    assert.equal(tone(said), "loss", words);
    assert.doesNotMatch(said, /\?|pregnan|rests at maintenance/, words);
    assert.deepEqual([state(), asked()], ["off", []], words);
    assert.doesNotMatch(turn("ok, what's for dinner"), /sorry/, words);
  }
  for (const words of [
    `no, I terminated in ${older}`,
    `no, I had an abortion in ${older}`,
    `no, I gave birth in ${older}`,
    `no, he was born in ${older}`,
    `no, I gave birth on ${older} 3rd`,
    `no, delivered in ${older}`,
    `no, it ended in ${older}`,
    `no, lost my first in ${older}`,
    "no, that ended 22 weeks ago",
  ]) {
    assert.equal(answered(words), "Ok.", words);
    assert.deepEqual([state(), asked()], ["off", []], words);
  }
  // This month leaves it open whether the six weeks still count.
  const now = month(0);
  for (const words of [`no, stillbirth in ${now}`, `no, we lost her in ${now}`]) {
    assert.equal(tone(answered(words)), "gentle ask", words);
    assert.deepEqual([state(), asked()], ["off", ["ending"]], words);
    assert.doesNotMatch(turn("yes"), /congrat|mistake|taken the/i, words);
    assert.equal(state(), "after", words);
  }
  assert.equal(tone(answered(`no, I terminated in ${now}`)), "neutral ask");
  // Still pregnant, whatever month is in it.
  for (const words of [`no, had a miscarriage scare in ${older}`, `no, I haven't lost her, due in ${month(-4)}`]) {
    assert.equal(tone(answered(words)), "asked again", words);
    assert.equal(state(), "off", words);
  }
});

test("a thing somebody delivered is no birth", () => {
  for (const words of [
    "no, I delivered a presentation in June",
    "no, I delivered a presentation last week",
    "no, I delivered the keynote",
    "no, just delivered my thesis",
    "no, I delivered some packages yesterday",
  ]) {
    assert.equal(answered(words), "Ok.", words);
    assert.deepEqual([state(), asked()], ["off", []], words);
  }
  for (const words of [
    "no, I delivered last week",
    "no, delivered at 38 weeks",
    "no, I delivered a healthy boy",
    "no, I delivered a beautiful baby girl last week",
    "no, delivered by c-section last week",
    "no, delivered this morning",
    "no, I delivered our third last week",
  ]) {
    const said = tone(answered(words));
    // Dated and plain it is filed; with no day it is asked.
    assert.ok(said === "neutral ask" || state() === "after", `${words}: ${said} ${state()}`);
  }
});
