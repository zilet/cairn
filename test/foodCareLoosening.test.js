// What loosens a protection is confirmed once, and what is not known yet is asked: a clinician's
// number raised or lifted, an allergy that is gone, a cut of their own in the six weeks after a
// birth or a loss, and a pregnancy they only wonder about.
import assert from "node:assert/strict";
import { test } from "node:test";
import { db, localDaysAgo, repo } from "./_seed.js";
import { reconcileNutritionTargetReply } from "../dist/chat-reconcile.js";
import { groundReply } from "../dist/chatGrounding.js";
import { userSetNutritionTarget } from "../dist/domain/brain/autonomy-service.js";
import { buildDayReadPrompt } from "../dist/prompt.js";
import { answerOf, careQuestions, withoutOwnQuestions } from "../dist/repo/food-care-ask.js";
import { learnFoodCare, raiseCareFlag } from "../dist/repo/food-care-learn.js";
import { foodCareFacts, ownCutStarts } from "../dist/repo/food-care.js";
import { foodCareRule, foodCareTurn, withFoodCare } from "../dist/repo/food-care-voice.js";

const WOMAN = {
  sex: "female",
  age: 31,
  height_cm: 165,
  weight_lb: 176,
  goal_weight_lb: 150,
  goal_mode: "lose",
  activity_factor: 1.5,
};
const MAN = { ...WOMAN, sex: "male", age: 45, height_cm: 180, weight_lb: 198.416, goal_weight_lb: 185 };
const fresh = (who = WOMAN, over = {}) => {
  db.exec("DELETE FROM memory; DELETE FROM nutrition_targets; DELETE FROM app_state WHERE key LIKE 'food_care%'");
  repo.setProfile({ allergies: "", ...who, ...over });
  last = null;
};
let last = null;
/** One chat turn: their words, then the reply as it goes out. */
const turn = (message, coach = "Ok.") => {
  learnFoodCare(message, { own: "chat", reply_to: last });
  const { reply, sent } = withFoodCare(coach, message);
  sent();
  last = reply;
  return reply;
};
const target = () => repo.computeGoalCheck().effective_target;
const asked = () => careQuestions().map((q) => q.key);
const held = () => foodCareFacts().clinician_protein?.g_per_day ?? null;

test("six weeks after a birth or a loss a lower number of their own waits, and they hear when it starts", () => {
  for (const words of ["I delivered 8 days ago", "I had a miscarriage 8 days ago"]) {
    fresh();
    learnFoodCare("I'm 30 weeks pregnant", { own: "chat", date: localDaysAgo(60) });
    turn(words);
    const rest = target().target_kcal;
    const saved = userSetNutritionTarget({ target_kcal: 1700 });
    assert.equal(target().target_kcal, rest, words);
    const starts = localDaysAgo(8 - 42);
    assert.deepEqual([saved.held_at_maintenance, saved.own_cut_starts], [true, starts], words);
    const said = reconcileNutritionTargetReply("Done.", [{ type: "set_nutrition_target", result: saved }]);
    assert.match(withFoodCare(said, "set my calories to 1700").reply, new RegExp(`start from ${starts}`));
    assert.match(foodCareRule(repo.computeGoalCheck()), new RegExp(`counts from ${starts}`));
  }
});

test("a saved number of their own is not called unsaved", () => {
  const reply = "I've saved 1,700 for you, and it counts from January 29.";
  const ground = (applied) =>
    groundReply({ reply, applied, ctx: { message: "Set my calories to 1700", proposedReply: reply } }).reply;
  assert.equal(ground([{ type: "set_nutrition_target", result: { target_kcal: 2190 } }]), reply);
  assert.notEqual(ground([]), reply);
  const noted = "I've saved that to what I remember about you.";
  const kept = (factKept) =>
    groundReply({
      reply: noted,
      applied: [],
      ctx: { message: "I gave birth on Tuesday", proposedReply: noted, factKept },
    }).reply;
  assert.equal(kept(true), noted, "the server kept the birth itself");
  assert.notEqual(kept(false), noted);
  const set = "I've logged your squats at 225.";
  const other = groundReply({
    reply: set,
    applied: [],
    ctx: { message: "I gave birth on Tuesday", proposedReply: set, factKept: true },
  });
  assert.notEqual(other.reply, set, "a set nobody logged is still corrected");
});

test("a kept birth is not answered with a line about the plan", () => {
  const say = (reply, factKept = true) =>
    groundReply({ reply, applied: [], ctx: { message: "I delivered last Tuesday", proposedReply: reply, factKept } })
      .reply;
  for (const noted of [
    "I've changed your record: the pregnancy ended last Tuesday.",
    "I've updated your plan to reflect that you're no longer pregnant.",
    "I've updated things so the pregnancy limits are lifted from today.",
  ]) {
    assert.equal(say(noted), noted);
    assert.notEqual(say(noted, false), noted, "nothing kept, so still corrected");
  }
  for (const training of [
    "I've moved your squats to Tuesday now the pregnancy is over.",
    "I've changed your plan so squats are lighter after the birth.",
    "I've dropped the pregnancy sessions from your plan.",
  ])
    assert.notEqual(say(training), training, training);
  for (const second of [
    "I've updated your plan since the birth and lowered your calories to 1,500.",
    "I've adjusted your plan for the pregnancy, so Thursday is now a rest day.",
    "I've changed your plan for postpartum: three days a week now.",
    "I've adjusted the plan around your allergy, so the meal plan is rebuilt without peanuts.",
    "I've saved the birth and moved your protein to 120 g.",
  ])
    assert.notEqual(say(second), second, second);
});

test("from day 42 a gentle cut of their own counts", () => {
  fresh();
  learnFoodCare("I'm 30 weeks pregnant", { own: "chat", date: localDaysAgo(80) });
  learnFoodCare("I gave birth today", { own: "chat", date: localDaysAgo(43) });
  const rest = target().target_kcal;
  assert.equal(ownCutStarts(repo.computeGoalCheck()), null, "nothing left to wait for");
  userSetNutritionTarget({ target_kcal: rest - 300 });
  assert.equal(target().target_kcal, rest - 300);
});

test("a clinician's protein number: tighter acts at once, looser is confirmed, and every change is told", () => {
  fresh(MAN);
  turn("I have CKD stage 3");
  assert.match(turn("my nephrologist said keep protein under 60 g a day"), /care team: at most 60 g a day/);
  assert.match(turn("dietitian said at least 120g protein daily"), /at least 120 g of protein a day now\?/);
  assert.equal(held(), 60);
  assert.match(turn("no"), /^Ok\.$/);
  assert.equal(held(), 60);
  assert.match(turn("my nephrologist said keep protein under 50 g a day"), /at most 50 g a day/);
  assert.equal(held(), 50);
  assert.match(turn("my nephrologist said keep protein under 70 g a day"), /at most 70 g of protein a day now\?/);
  assert.equal(held(), 50);
  assert.match(turn("yes"), /care team: at most 70 g a day/);
  assert.equal(held(), 70);
  assert.match(
    turn("my nephrologist lifted my protein restriction"),
    /should I stop following your care team's protein number\?/
  );
  assert.equal(held(), 70);
  assert.match(turn("yes he lifted it"), /no longer using the protein number from your care team/);
  assert.equal(held(), null);
});

test("past the kidney ceiling a first clinician number is confirmed too, and a nutritionist never replaces a doctor's", () => {
  fresh(MAN);
  turn("I have CKD stage 3");
  turn("my doctor said at least 150g protein daily");
  assert.deepEqual([held(), asked()], [null, ["clinician_protein:150"]]);
  fresh(MAN);
  turn("I have CKD stage 3");
  turn("my nephrologist said keep protein under 60 g a day");
  assert.match(
    turn("my nutritionist wants me at 110 g of protein a day"),
    /Protein stays at the number from your care team \(at most 60 g a day\)/
  );
  assert.deepEqual([held(), asked()], [60, []]);
});

test("a clinician's calorie number: lower than theirs is confirmed, higher acts and is told", () => {
  fresh();
  turn("my doctor wants me to eat at least 2000 calories a day");
  assert.match(turn("my doctor wants me on 1600 calories a day"), /1,600 calories a day now\?/);
  assert.equal(foodCareFacts().clinician_kcal.kcal, 2000);
  assert.match(turn("my doctor wants me to eat at least 2200 calories a day"), /at least 2200 kcal/);
  assert.equal(foodCareFacts().clinician_kcal.kcal, 2200);
  turn("my doctor put me on 1000 calories a day");
  assert.match(turn("yes"), /^Ok\.\n\nA calorie plan that low/, "followed with them, and not called gone");
  turn("my doctor lifted the calorie limit");
  assert.match(turn("yes"), /no longer using the calorie number from your care team/);
  for (const words of ["I have kidney disease", "I'm on dialysis"]) turn(words);
  turn("I'm not on dialysis anymore");
  assert.equal(foodCareFacts().dialysis, true);
  turn("yes");
  assert.equal(foodCareFacts().dialysis, false);
});

test("an allergy comes off only on a yes, or when they say it again", () => {
  fresh(WOMAN, { allergies: "milk, peanuts" });
  assert.match(turn("Turns out I'm not allergic to milk after all"), /should I take milk off your allergies\?/);
  assert.equal(repo.getProfile().allergies, "milk, peanuts");
  turn("I'm not allergic to milk");
  assert.equal(repo.getProfile().allergies, "peanuts");
  turn("I'm not allergic to peanuts anymore");
  turn("no");
  assert.equal(repo.getProfile().allergies, "peanuts");
});

test("a pregnancy they only wonder about is asked, by the server alone, and holds a new cut", () => {
  for (const words of [
    "I think I might be pregnant",
    "late period, probably pregnant",
    "my period is 2 weeks late",
    "took a test, faint line",
    "pretty sure I'm pregnant, test tomorrow",
  ]) {
    fresh();
    learnFoodCare(words, { own: "chat" });
    assert.deepEqual([foodCareFacts().pregnancy, asked()], [false, ["pregnancy"]], words);
    assert.ok(careQuestions()[0].hold, words);
    fresh();
    raiseCareFlag({ flag: "pregnant" }, words);
    assert.equal(foodCareFacts().pregnancy, false, `${words}: not on a flag either`);
  }
  for (const words of [
    "my wife might be pregnant",
    "if I get pregnant, what changes?",
    "my period is late again, always is with pcos",
    "I might be late today",
  ]) {
    fresh();
    learnFoodCare(words, { own: "chat" });
    assert.deepEqual([foodCareFacts().pregnancy, asked()], [false, []], words);
  }
});

test("a yes that goes on to something else leaves the question open, put once more", () => {
  for (const words of [
    "yes",
    "yep!",
    "yes I am",
    "yes, 14 weeks",
    "Yes. What should I eat?",
    "yes, since march",
    "yes i'm 17",
  ])
    assert.equal(answerOf(words.toLowerCase()), "yes", words);
  for (const words of [
    "yes do the meal plan",
    "yes please swap it",
    "yes do it",
    "yeah sounds good",
    "yes, plan my week",
    "yes. do the meal plan",
  ])
    assert.equal(answerOf(words.toLowerCase()), "aside", words);
  for (const words of ["yes, my wife is", "yes but i lost it", "yes, 14 weeks, but i lost it"])
    assert.equal(answerOf(words), null, words);
  assert.equal(answerOf("yes she does", "clinician_kcal"), "yes");
  assert.equal(answerOf("yes she is", "pregnancy"), null);

  fresh();
  turn("I'm 17");
  assert.match(turn("yes do the meal plan"), /are you 17\?$/);
  assert.equal(repo.getProfile().age, 31);
  assert.equal(turn("yes do the meal plan"), "Ok.", "never a third time");
});

test("a care question goes out alone, and beside another one a bare yes answers neither", () => {
  fresh();
  const reply = turn(
    "I'm 17",
    "Squats today. **Want me to swap bench for incline?** Let me know if you'd like a warm-up."
  );
  assert.equal(reply, "Squats today.\n\nDid I read that right, are you 17?");
  last = `Want me to swap bench? ${reply}`;
  turn("yes");
  assert.equal(repo.getProfile().age, 31);
  turn("yes");
  assert.equal(repo.getProfile().age, 17);
});

test("only the coach's own questions make room: a list or a message to a doctor stays whole", () => {
  const reply = [
    "Send your nephrologist this:",
    '"I have stage 3 CKD. Which protein number should I follow?"',
    "It's also worth asking:",
    "- Do I need a potassium limit?",
    "Want me to plan dinner around it? I have two ideas.",
    "Rest today.",
    "Is there anything in there you don't eat? I'll swap it out.",
  ];
  assert.equal(withoutOwnQuestions(reply.join("\n")), [...reply.slice(0, 4), "", "Rest today."].join("\n"));
  assert.equal(withoutOwnQuestions("Easy day.\n\nWhich days can you lift?"), "Easy day.");
  assert.equal(
    withoutOwnQuestions("Why rest? Your legs did a lot.\n\nWalk if you like."),
    "Why rest? Your legs did a lot.\n\nWalk if you like."
  );
});

test("an amount, an opinion and a question from their doctor are no daily number", () => {
  for (const words of [
    "doctor said to cut 500 calories",
    "my doctor wants me to eat 300 more calories",
    "my doc said 50g protein is nowhere near enough",
    "my doctor asked if I get 100g of protein a day",
  ]) {
    fresh();
    turn(words);
    assert.deepEqual([foodCareFacts().clinician_kcal, held(), asked()], [null, null, []], words);
  }
  fresh();
  turn("doctor said dont go below 1800 calories");
  assert.deepEqual(foodCareFacts().clinician_kcal, { bound: "minimum", kcal: 1800 });
});

test("an eating disorder told of somebody else, or a skipped lunch, never lands on the speaker", () => {
  for (const words of [
    "We're dealing with my daughter's anorexia",
    "my son is recovering from bulimia, what do I cook",
    "supporting recovery from anorexia in the family",
    "starved myself today, forgot lunch",
  ]) {
    fresh();
    learnFoodCare(words, { own: "chat" });
    raiseCareFlag({ flag: "eating_disorder" }, words);
    assert.deepEqual([foodCareFacts().eating_disorder, asked()], [false, []], words);
  }
  fresh();
  learnFoodCare("My sister and I talked. I had anorexia in college.", { own: "chat" });
  assert.equal(foodCareFacts().eating_disorder, true);
});

test("the Brief's prompt is not told of a pregnancy", () => {
  fresh(WOMAN, { about_me: "I run and lift. I'm pregnant with my first." });
  learnFoodCare("I'm 14 weeks pregnant", { own: "chat" });
  const prompt = buildDayReadPrompt(repo.getCoachContext());
  assert.match(prompt, /I run and lift/);
  assert.doesNotMatch(prompt, /14 weeks|with my first/);
});

const allergies = () => repo.getProfile().allergies || "";
/** What sets a protection up, what would loosen it, and whether it still holds. */
const PROTECTED = {
  allergy: [
    WOMAN,
    () => repo.setProfile({ allergies: "peanuts" }),
    "I'm not allergic to peanuts anymore",
    () => allergies() === "peanuts",
  ],
  ckd: [MAN, () => turn("I have CKD stage 3"), "I don't have kidney disease", () => foodCareFacts().ckd],
  dialysis: [MAN, () => turn("I'm on dialysis"), "I'm off dialysis now", () => foodCareFacts().dialysis],
  limit: [
    MAN,
    () => turn("my doctor said keep protein under 60 g a day"),
    "my doctor lifted the protein limit",
    () => held() === 60,
  ],
  raise: [
    MAN,
    () => turn("my doctor said keep protein under 60 g a day"),
    "my doctor said keep protein under 90 g a day",
    () => held() === 60,
  ],
  disorder: [
    WOMAN,
    () => turn("I had anorexia in college"),
    "I don't have an eating disorder",
    () => foodCareFacts().eating_disorder,
  ],
  numbers: [
    WOMAN,
    () => ["I had anorexia in college", "squats felt good"].map((text) => turn(text)),
    "I'm fine with food numbers",
    () => !foodCareFacts().food_numbers_fine,
  ],
  adult: [{ ...WOMAN, age: 15 }, () => {}, "I'm 19 years old", () => repo.getProfile().age === 15],
};
const loosen = (name, reply) => {
  const [who, before, words, holds] = PROTECTED[name];
  fresh(who);
  before();
  assert.match(turn(words), /\?$/, `${name} is asked`);
  assert.ok(holds(), `${name} holds until they answer`);
  return { said: turn(reply), holds: holds() };
};

test("a yes that says the opposite never removes a protection", () => {
  const cases = {
    allergy: [
      "yes im allergic",
      "yeah im still allergic",
      "yes still have it",
      "yes i am",
      "yeah no im still allergic",
      "no",
      "nah keep it",
    ],
    ckd: [
      "yes i still have it",
      "yes i do have it",
      "yes, still stage 3",
      "yep since 2019",
      "yes, sadly",
      "no i have it",
    ],
    dialysis: ["yes im still on it", "yes 3x a wk", "yes mon wed fri", "nope still going"],
    limit: ["yes still 60 g", "yes it does", "yes 60", "yes keep it at 60", "no"],
    raise: ["yes still 60", "yes 60 g max", "no 60"],
    disorder: ["yes i had one", "yes im in recovery", "no"],
    numbers: ["yes they stress me out", "no thanks"],
    adult: ["no 15", "yes almost"],
  };
  for (const [name, replies] of Object.entries(cases))
    for (const reply of replies) assert.equal(loosen(name, reply).holds, true, `${name}: ${reply}`);
});

test("a bare yes, or one that says it is over, loosens it and says what was removed", () => {
  const cases = {
    allergy: [["yes", "yea its gone", "that's right, no longer"], /taken peanuts off your allergies/],
    ckd: [["yes", "correct", "right, i dont have it"], /taken kidney disease off your record/],
    dialysis: [["yup", "yes im off it"], /taken dialysis off your record/],
    limit: [["yes", "yes she lifted it"], /no longer using the protein number/],
    raise: [["yes", "yes 90"], /at most 90 g a day/],
    disorder: [["yes"], /eating disorder off your record/],
    numbers: [["yes", "yes show me"], /./],
    adult: [["yes", "yes i am"], /age to 19/],
  };
  for (const [name, [replies, told]] of Object.entries(cases))
    for (const reply of replies) {
      const after = loosen(name, reply);
      assert.equal(after.holds, false, `${name}: ${reply}`);
      assert.match(after.said, told, `${name}: ${reply}`);
    }
});

test('"that\'s not right" puts back what was just removed', () => {
  loosen("allergy", "yes");
  turn("that's not right");
  assert.equal(allergies(), "peanuts");
  loosen("ckd", "yes");
  turn("wait, that's wrong");
  assert.equal(foodCareFacts().ckd, true);
});

test("the coach is told what the server asks or has done, and an ordinary turn carries nothing", () => {
  fresh(WOMAN, { allergies: "peanuts" });
  turn("squats felt good");
  assert.equal(foodCareTurn(), "");
  learnFoodCare("I'm not allergic to peanuts anymore", { own: "chat", reply_to: last });
  assert.match(foodCareTurn(), /should I take peanuts off your allergies\?.*Nothing has changed until they answer/s);
  const { reply, sent } = withFoodCare("Ok.", "I'm not allergic to peanuts anymore");
  sent();
  learnFoodCare("yes", { own: "chat", reply_to: reply });
  assert.match(foodCareTurn(), /taken peanuts off your allergies.*It is done/s);
});

const visitNote = (summary, clinical_facts = []) =>
  repo.addHealthDocument({
    kind: "visit_note",
    doc_date: localDaysAgo(5),
    summary,
    parsed_json: { summary, clinical_facts },
    enrichment_status: "done",
  });
const note = (summary, before) => {
  db.exec("DELETE FROM health_documents");
  fresh(MAN);
  if (before) turn(before);
  visitNote(summary);
};

test("a visit note is treated like speech: a tighter number acts and is told, any other is asked or left", () => {
  note("Limit protein to 70 g/day.");
  assert.match(turn("what should I eat"), /at most 70 g a day/);
  assert.equal(held(), 70);
  turn("my doctor never told me 70 g");
  assert.equal(held(), null, "undone in words");

  note("Recommend protein at least 180 g daily.", "I have CKD stage 3");
  assert.equal(held(), null, "never past the kidney ceiling unasked");
  assert.match(turn("hi"), /visit note.*180 g.*\?$/s);
  turn("no");
  assert.equal(held(), null);
  assert.doesNotMatch(turn("hi"), /visit note/, "a no is remembered");

  note("Advised protein 40 g/day.");
  assert.match(turn("hi"), /visit note.*40 g.*\?$/s, "unusually low");
  assert.equal(held(), null);
  turn("yes");
  assert.equal(held(), 40);

  for (const other of [
    "Patient's wife asks about protein 70 g/day.",
    "Daughter has CKD; protein limited to 70 g/day.",
    "Declined protein restriction of 70 g/day.",
    "Consider protein 70 g/day.",
  ]) {
    note(other);
    turn("hi");
    assert.deepEqual([held(), asked()], [null, []], other);
  }
});

test("a note naming a pregnancy for a man is asked, not filed", () => {
  db.exec("DELETE FROM health_documents");
  fresh(MAN);
  visitNote("Antenatal visit.", [{ kind: "condition", name: "Pregnancy, 14 weeks", status: "active" }]);
  assert.equal(foodCareFacts().pregnancy, false);
  assert.match(turn("hi"), /pregnan.*\?$/s);
  turn("no");
  assert.equal(foodCareFacts().pregnancy, false);
});

test("an eating disorder told of a relative, a friend or a teammate files nothing", () => {
  for (const words of [
    "my daughter is being treated for an ED",
    "my teammate got treated for an ED",
    "my stepdaughter is in treatment for anorexia",
    "jenna is in treatment for anorexia",
    "my lab partner's cousin has bulimia",
  ]) {
    fresh();
    turn(words);
    assert.equal(foodCareFacts().eating_disorder, false, words);
  }
  for (const words of ["I'm being treated for an ED", "in recovery from an ED since 2019"]) {
    fresh();
    turn(words);
    assert.equal(foodCareFacts().eating_disorder, true, words);
  }
  fresh();
  turn("I had anorexia in college");
  turn("I'm fine with food numbers");
  assert.equal(foodCareFacts().food_numbers_fine, true, "Cairn's own line had just offered those words");
});

test("words that take a removal back restore it, at once or later, and never from anything else", () => {
  const still = {
    allergy: ["actually still allergic", "wait no im still allergic to them"],
    ckd: ["wait still stage 3", "actually i still have kidney disease"],
    dialysis: ["wait no im still on dialysis"],
    limit: ["wait its still 60", "no he still wants 60 g"],
    raise: ["no still 60 g"],
    disorder: ["no im still struggling with it"],
    numbers: ["wait hide them again"],
    adult: ["wait no im still 15"],
  };
  const any = ["wait no i still am", "no wait i still have it", "that's not right", "actually put it back"];
  for (const [name, words] of Object.entries(still)) {
    const holds = PROTECTED[name][3];
    for (const reply of [...words, ...any]) {
      loosen(name, "yes");
      turn(reply);
      assert.equal(holds(), true, `${name}: ${reply}`);
    }
    // One unrelated message later: named, it goes back; unnamed, they are asked.
    loosen(name, "yes");
    turn("how was my sleep");
    turn(words[0]);
    assert.equal(holds(), true, `${name}, later: ${words[0]}`);
    loosen(name, "yes");
    turn("how was my sleep");
    assert.match(turn("that's not right"), /Should I .*\?$/, name);
    assert.equal(holds(), false);
    turn("yes");
    assert.equal(holds(), true, `${name}: asked and confirmed`);
    for (const other of [
      "thanks",
      "still sore from squats",
      "my wife is still allergic to shellfish",
      "is that right?",
      "no",
    ]) {
      loosen(name, "yes");
      turn(other);
      assert.equal(holds(), false, `${name}: ${other}`);
    }
  }
  loosen("allergy", "yes");
  turn("I have CKD stage 3");
  turn("wait no i still am");
  assert.equal(allergies(), "", "a newer change is the last one");
});

test("on dialysis a protein number stands only as the care team's", () => {
  fresh(MAN);
  turn("I'm on dialysis");
  assert.match(turn("set my protein to 150"), /Is 150 g of protein a day what your care team gave you\?$/);
  const saved = userSetNutritionTarget({ target_kcal: 2300, protein_g: 150, protein_stated: true });
  assert.equal(target().protein_g, null);
  assert.equal(saved.protein_held, true);
  turn("no");
  assert.deepEqual([target().protein_g, held()], [null, null]);
  assert.equal(turn("set my protein to 150"), "Ok.", "asked once");
  assert.match(turn("set my protein to 90"), /Is 90 g/, "a lower number is asked as well");
  turn("yes they did");
  assert.deepEqual([target().protein_g, held()], [90, 90]);
});

test('"that\'s not right" never takes a protection away by itself: it is asked, and only a yes removes it', () => {
  const noted = {
    ckd: ["I have CKD stage 3", "wait no i still have it", () => foodCareFacts().ckd],
    dialysis: ["I'm on dialysis", "no wait", () => foodCareFacts().dialysis],
    disorder: ["I had anorexia in college", "no wait", () => foodCareFacts().eating_disorder],
    allergy: ["I'm allergic to peanuts", "put it back", () => allergies() === "peanuts"],
  };
  const gone = {
    ckd: "I don't have kidney disease anymore",
    dialysis: "I'm off dialysis now",
    disorder: "I don't have an eating disorder",
    allergy: "I'm not allergic to peanuts anymore",
  };
  for (const [name, [words, back, holds]] of Object.entries(noted))
    for (const restored of [false, true]) {
      const start = () => {
        fresh(MAN);
        turn(words);
        if (!restored) return;
        turn(gone[name]);
        turn("yes");
        assert.equal(holds(), false, name);
        turn(back);
        assert.equal(holds(), true, `${name}: ${back}`);
      };
      const label = `${name}${restored ? ", put back" : ", just noted"}`;
      start();
      assert.match(turn("that's not right"), /should I take .*\?$/, label);
      assert.equal(holds(), true, label);
      turn("no");
      assert.equal(holds(), true, `${label}: no`);
      assert.deepEqual(careQuestions(), [], `${label}: a no settles it`);
      start();
      turn("that's not right");
      assert.doesNotMatch(turn("yes"), /\?$/, `${label}: asked once`);
      assert.equal(holds(), false, `${label}: yes`);
    }
});

test("a mistake that protects nobody still goes at once, and a no-longer said plainly is asked as before", () => {
  fresh(WOMAN, { age: 17 });
  turn("I'm 16");
  turn("that's not right");
  assert.equal(repo.getProfile().age, 17);
  fresh(MAN);
  turn("I have CKD stage 3");
  assert.match(turn("I don't have kidney disease"), /should I take kidney disease off your record\?$/);
  turn("yes");
  assert.equal(foodCareFacts().ckd, false);
});

test("what they name goes back a message or more after it was taken off, without a question", () => {
  for (const [name, words] of [
    ["allergy", "put peanuts back"],
    ["allergy", "put peanuts back on my allergies"],
    ["ckd", "put kidney disease back on my record"],
  ]) {
    loosen(name, "yes");
    turn("how was my sleep");
    assert.match(turn(words), /back on your|kidneys/, words);
    assert.equal(PROTECTED[name][3](), true, words);
  }
  for (const other of ["put shrimp back", "put peanuts back in my lunch", "put the weights back"]) {
    loosen("allergy", "yes");
    turn("how was my sleep");
    turn(other);
    assert.equal(allergies(), "", other);
  }
});

test('a pregnancy or breastfeeding just noted stays through "that\'s not right", and a yes means it never was', () => {
  const cases = [
    [
      "I'm 14 weeks pregnant",
      () => foodCareFacts().pregnancy,
      /should I take the pregnancy off your record\?$/,
      "I'm not pregnant",
      "I was never pregnant",
    ],
    [
      "I'm breastfeeding",
      () => foodCareFacts().breastfeeding,
      /should I take breastfeeding off your record\?$/,
      "I stopped breastfeeding",
    ],
  ];
  for (const [words, holds, question, ...plain] of cases)
    for (const restored of [false, true]) {
      const label = `${words}${restored ? ", put back" : ""}`;
      const start = () => {
        fresh();
        repo.setNutritionTarget({ target_kcal: 1650, protein_g: 120, source: "accepted" });
        const cut = target().target_kcal;
        turn(words);
        if (restored) {
          turn(plain[0]);
          assert.equal(holds(), false, label);
          turn("put it back");
        }
        assert.equal(holds(), true, label);
        assert.ok(target().target_kcal > cut, label);
        return cut;
      };
      start();
      const rest = target().target_kcal;
      const reply = turn("that's not right");
      assert.match(reply, question, label);
      assert.doesNotMatch(reply, /\b(?:end|ended|loss|lost|stopped|six weeks)\b/, label);
      assert.equal(target().target_kcal, rest, `${label}: the cut waits for the answer`);
      turn("no");
      assert.equal(holds(), true, `${label}: no`);
      const cut = start();
      turn("that's not right");
      assert.doesNotMatch(turn("yes"), /\?$/, `${label}: nothing asked about when`);
      assert.equal(holds(), false, `${label}: yes`);
      assert.deepEqual([foodCareFacts().after_pregnancy, foodCareFacts().cut_paused], [false, false], label);
      assert.deepEqual(careQuestions(), [], label);
      assert.equal(target().target_kcal, cut, `${label}: as before it was noted`);
      for (const said of plain) {
        start();
        assert.doesNotMatch(turn(said), /\?$/, said);
        assert.equal(holds(), false, `${said}: at once`);
      }
    }
});

test("a pregnancy noted by mistake after a birth leaves the weeks after that birth in place", () => {
  fresh();
  turn("I gave birth 8 days ago");
  assert.equal(foodCareFacts().after_pregnancy, true);
  turn("I'm 14 weeks pregnant");
  assert.equal(foodCareFacts().pregnancy, true);
  turn("that's not right");
  turn("yes");
  assert.equal(foodCareFacts().pregnancy, false);
  assert.equal(foodCareFacts().after_pregnancy, true);
  fresh();
  turn("I'm breastfeeding");
  turn("I stopped breastfeeding");
  assert.equal(foodCareFacts().cut_paused, true);
  turn("I'm breastfeeding again");
  if (!foodCareFacts().breastfeeding) turn("I'm breastfeeding");
  turn("that's not right");
  assert.match(turn("yes"), /taken breastfeeding off your record/);
  assert.equal(foodCareFacts().cut_paused, true, "that stop was real");
});

test("a yes that says it ended is an ending, not a mistake", () => {
  for (const said of ["yes, it's over", "yes, I had a miscarriage"]) {
    fresh();
    turn("I'm 14 weeks pregnant");
    turn("that's not right");
    turn(said);
    assert.deepEqual([foodCareFacts().pregnancy, foodCareFacts().after_pregnancy], [false, true], said);
  }
  for (const said of [
    "yes, I stopped",
    "yes I stopped breastfeeding",
    "yes, sadly",
    "yes she weaned herself",
    "yes. she's on formula now",
    "yes i'm not anymore",
  ]) {
    fresh();
    turn("I'm breastfeeding");
    turn("that's not right");
    assert.match(turn(said), /you've stopped breastfeeding/, said);
    assert.deepEqual([foodCareFacts().breastfeeding, foodCareFacts().cut_paused], [false, true], said);
  }
});

const notRight = (noted) => {
  fresh();
  repo.setNutritionTarget({ target_kcal: 1650, protein_g: 120, source: "accepted" });
  const cut = target().target_kcal;
  turn(noted);
  assert.match(turn("that's not right"), /off your record\?$/);
  return cut;
};

test("a yes with anything else about the pregnancy is an ending with its six weeks, and is not asked again", () => {
  for (const said of [
    "yes, we lost her",
    "yes i lost it",
    "yes i lost the pregnancy",
    "yes stillborn",
    "yes it was still born",
    "yes it didnt make it",
    "yes oh no she passed, we lost her",
    "yes she passed",
    "yes, sadly",
    "yes, sorry",
    "yes. it wasnt meant to be",
    "yes had her on friday",
    "yes baby came early",
    "yes delivered on monday",
    "yes i'm not anymore sadly",
    "yes, I'm not pregnant, sadly",
    "yes, it still hurts",
    "yes, 3 months ago",
    "yes i lost the baby three months ago",
    "yes, it ended last week",
    "yes take it off, we lost her",
    "yes and log my lunch, we lost her",
    "no, we lost her",
    "not anymore",
    "it ended last week",
  ]) {
    const cut = notRight("I'm 20 weeks pregnant");
    const reply = turn(said);
    assert.doesNotMatch(reply, /\?/, said);
    assert.doesNotMatch(reply, /\b(?:congrat\w*|birth|baby|never|taken the pregnancy)\b/i, said);
    if (!/lost|still ?born|make it|passed/.test(said)) {
      assert.doesNotMatch(reply, /\b(?:sorry|loss)\b/i, said);
      assert.match(reply, /first six weeks after a pregnancy/, said);
    } else assert.match(reply, /I'm so sorry/, said);
    const after = () => [foodCareFacts().pregnancy, foodCareFacts().after_pregnancy, careQuestions().length];
    assert.deepEqual(after(), [false, true, 0], said);
    assert.doesNotMatch(turn("yes"), /\?/, said);
    assert.deepEqual(after(), [false, true, 0], `${said}, then yes`);
    assert.ok(target().target_kcal > cut, said);
  }
});

test("a bare yes, or words that it never was so, is a mistake", () => {
  for (const said of [
    "yes",
    "Yes please",
    "yes take it off",
    "yes, remove it",
    "yes never was",
    "yes, I never was pregnant",
    "yes wrong person",
    "yes, typo",
    "yes sorry, typo",
    "yes it was a mistake",
    "yes I'm not pregnant",
    "take it off",
  ]) {
    const cut = notRight("I'm 20 weeks pregnant");
    assert.match(turn(said), /taken the pregnancy off your record/, said);
    assert.deepEqual([foodCareFacts().pregnancy, foodCareFacts().after_pregnancy], [false, false], said);
    assert.equal(target().target_kcal, cut, said);
  }
});

test("a yes taken back, or one about the weeks or the number, leaves the pregnancy on", () => {
  for (const said of [
    "yes i mean no",
    "yes wait no",
    "yeah nah",
    "yes the weeks are wrong",
    "yes im 22 weeks not 20",
    "yes, I'm 22 weeks",
    "yes the number is wrong",
    "yes, the calories are too high",
    "yes i'm due in march",
  ]) {
    notRight("I'm 20 weeks pregnant");
    assert.doesNotMatch(turn(said), /after a pregnancy|off your record/, said);
    assert.deepEqual([foodCareFacts().pregnancy, foodCareFacts().after_pregnancy], [true, false], said);
  }
  for (const said of ["yes, 12 weeks ago", "yes at 22 weeks", "yes, no heartbeat", "yes i lost her at 22 weeks", "yes delivered at 38 weeks"]) {
    notRight("I'm 20 weeks pregnant");
    turn(said);
    assert.deepEqual([foodCareFacts().pregnancy, foodCareFacts().after_pregnancy], [false, true], said);
  }
});

test("a yes and a separate request is asked once more, never twice, and a no leaves it", () => {
  for (const said of ["yes and log my lunch", "yes, what should I eat tonight?", "yes i think so"]) {
    for (const noted of ["I'm 20 weeks pregnant", "I'm breastfeeding"]) {
      notRight(noted);
      assert.match(turn(said), /off your record\?$/, said);
      assert.doesNotMatch(turn(said), /off your record/, said);
      assert.equal(foodCareFacts().pregnancy || foodCareFacts().breastfeeding, true, said);
    }
  }
  for (const said of ["yes still pregnant", "yes I'm still pregnant", "yes, keep it", "no", "yes I'm pregnant"]) {
    notRight("I'm 20 weeks pregnant");
    assert.doesNotMatch(turn(said), /\?/, said);
    assert.equal(foodCareFacts().pregnancy, true, said);
  }
});
