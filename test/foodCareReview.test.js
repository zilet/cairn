// The harder half of food care (repo/food-care*.ts): what may end or loosen something, a
// clinician's calorie number, food energy in and after a pregnancy, kidney readings without a
// diagnosis, the reply filter, and the flag a model raises where the patterns missed a sentence.
import assert from "node:assert/strict";
import { test } from "node:test";
import { db, localDaysAgo, repo, seedHealthDoc } from "./_seed.js";
import { normalizeChatAction } from "../dist/chatActions.js";
import { applyChatActions, chatActionGates } from "../dist/chatTurns.js";
import { applyOnboardParsed } from "../dist/coachOps/memory.js";
import { userSetNutritionTarget } from "../dist/domain/brain/autonomy-service.js";
import { dayEnergyTarget } from "../dist/repo/day-energy.js";
import { careNews, learnFoodCare, raiseCareFlag } from "../dist/repo/food-care-learn.js";
import { FOOD_CARE_EVIDENCE, foodCareFacts, resolveFoodCare } from "../dist/repo/food-care.js";
import { foodCareLineOwed, foodCareRule, withFoodCare, withoutCutTalk } from "../dist/repo/food-care-voice.js";
import { getAppState, setAppState } from "../dist/repo/app-state.js";
import { recompositionRead } from "../dist/repo/recomposition.js";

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
const person = (over = {}, base = WOMAN) => repo.setProfile({ ...base, ...over });
const say = (text, opts = {}) => learnFoodCare(text, { own: "chat", ...opts });
const goal = () => repo.computeGoalCheck();
const kcal = () => goal().recommended.target_intake_kcal;
const reasons = () => goal().care?.deficit.reasons ?? [];
const later = (days) => localDaysAgo(-days);

test("only their own words to Cairn end or loosen anything", () => {
  person();
  say("I'm 20 weeks pregnant.");
  repo.addMemory("Athlete is no longer pregnant", "observation", "chat");
  repo.setProfile({ about_me: "Runner. I'm not pregnant." });
  repo.addCheckin(localDaysAgo(0), { note: "not pregnant, just tired" });
  assert.deepEqual(say("My sister had her baby, the baby is here!"), []);
  assert.equal(foodCareFacts().pregnancy, true);
  say("I had anorexia in college.");
  repo.addMemory("Has no eating disorder. Fine with food numbers", "preference", "chat");
  say("I'm happy with my numbers");
  assert.deepEqual([foodCareFacts().eating_disorder, foodCareFacts().food_numbers_fine], [true, false]);
  say("I'm happy with my calorie numbers");
  assert.equal(foodCareFacts().food_numbers_fine, true);
});

test("a note can add what it says, never a looser number", () => {
  person({}, MAN);
  say("I have stage 3 kidney disease.");
  learnFoodCare("My doctor wants me at 180 g of protein.");
  assert.equal(goal().recommended.protein_g, 117);
  say("My nutritionist wants me at 180 g of protein.");
  assert.equal(goal().recommended.protein_g, 117, "a nutritionist does not lift a kidney limit");
  say("My renal dietitian wants me at 100 g of protein.");
  assert.equal(goal().recommended.protein_g, 100);
});

test("a protein number is theirs only when it was said to be", () => {
  person();
  userSetNutritionTarget({ target_kcal: 2000, protein_g: 60 });
  assert.equal(foodCareFacts().own_protein, null);
  assert.ok(goal().effective_target.protein_g > 100);
  userSetNutritionTarget({ target_kcal: 2000, protein_g: 90, protein_stated: true });
  assert.equal(goal().effective_target.protein_g, 90);
});

test("their clinician's calorie number stands exactly, in every state", () => {
  const states = {
    ordinary: () => person(),
    pregnant: () => (person(), say("I'm 20 weeks pregnant.")),
    breastfeeding: () => (person(), say("I'm breastfeeding my 3 month old.")),
    after: () => (person(), say("I gave birth last week.")),
    dialysis: () => (person(), say("I'm on dialysis.")),
    numbers_fine: () => (person(), say("I had anorexia."), say("I'm fine with calorie numbers.")),
    under_18: () => person({ age: 16 }),
    underweight: () => person({ weight_lb: 108, goal_weight_lb: 105 }),
  };
  for (const [name, set] of Object.entries(states))
    for (const n of [1400, 2750]) {
      db.exec("DELETE FROM memory; DELETE FROM nutrition_targets");
      set();
      say(`My doctor put me on ${n} calories a day.`);
      assert.equal(kcal(), n, name);
      for (const source of ["checkin", "user", "onboard"])
        assert.equal(
          repo.setNutritionTarget({ target_kcal: 2000, protein_g: 100, source }).target_kcal,
          n,
          `${name} ${source}`
        );
      assert.equal(goal().effective_target.target_kcal, n, name);
      assert.equal(dayEnergyTarget(localDaysAgo(0), n).kcal, n, `${name}: every day`);
    }
});

test("pregnancy and breastfeeding add their energy to maintenance", () => {
  person();
  const E = FOOD_CARE_EVIDENCE;
  const base = goal().tdee;
  say("I'm 9 weeks pregnant.");
  assert.equal(kcal(), base, "nothing extra in the first trimester");
  say("I'm 20 weeks pregnant.");
  assert.equal(kcal(), base + E.pregnancy_kcal.value[1]);
  say("I'm 33 weeks pregnant.");
  assert.equal(kcal(), base + E.pregnancy_kcal.value[2]);
  db.exec("DELETE FROM memory");
  say("I'm breastfeeding my 3 month old.");
  assert.equal(kcal(), base + E.breastfeeding_kcal.value);
  assert.match(foodCareRule(goal()), /already counted/);
});

test("breastfeeding: never a cut of Cairn's, their own gentle one is honoured to a floor and told once", () => {
  person();
  say("I'm breastfeeding my 3 month old.");
  assert.equal(repo.setNutritionTarget({ target_kcal: 1600, source: "checkin" }).target_kcal, kcal());
  const most = kcal() - FOOD_CARE_EVIDENCE.own_cut_at_most_kcal.value;
  const lowest = Math.max(1800, most);
  assert.equal(userSetNutritionTarget({ target_kcal: lowest + 60 }).target_kcal, lowest + 60);
  assert.equal(goal().effective_target.target_kcal, lowest + 60);
  const { reply, sent } = withFoodCare("Ok.", "How many calories should I eat?");
  assert.match(reply, new RegExp(`${lowest + 60} kcal a day stands`));
  sent();
  assert.equal(withFoodCare("Ok.", "How many calories should I eat?").reply, "Ok.");
  assert.equal(userSetNutritionTarget({ target_kcal: 1500 }).target_kcal, lowest);
});

test("while pregnant, under 18 or underweight a lower number of their own rests at maintenance", () => {
  for (const [over, words] of [
    [{}, "I'm 20 weeks pregnant."],
    [{ age: 16 }, "hi"],
    [{ weight_lb: 108, goal_weight_lb: 105 }, "hi"],
  ]) {
    db.exec("DELETE FROM memory; DELETE FROM nutrition_targets");
    person(over);
    say(words);
    assert.equal(userSetNutritionTarget({ target_kcal: 1500 }).target_kcal, kcal());
  }
});

test("after a birth, a loss or by dates: six weeks with no cut, and the old one waits for their word", () => {
  for (const words of ["I gave birth yesterday.", "I had a miscarriage yesterday."]) {
    db.exec("DELETE FROM memory; DELETE FROM nutrition_targets");
    person();
    repo.setNutritionTarget({
      target_kcal: 1600,
      protein_g: 150,
      source: "accepted",
      effective_date: localDaysAgo(40),
    });
    say("I'm 20 weeks pregnant.", { date: localDaysAgo(20) });
    say(words);
    assert.deepEqual(reasons(), ["after_pregnancy"], words);
    assert.ok(goal().effective_target.target_kcal >= goal().tdee, words);
    const care = (days) => resolveFoodCare(foodCareFacts(later(days)), WOMAN, 150).deficit;
    assert.deepEqual(care(30).reasons, ["after_pregnancy"]);
    assert.deepEqual(care(60).reasons, ["cut_paused"], "the old cut does not come back by itself");
  }
  say("I want to lose weight again.");
  assert.deepEqual(reasons(), ["after_pregnancy"], "asked for, and still six weeks");
  assert.equal(resolveFoodCare(foodCareFacts(later(60)), WOMAN, 150).deficit.off, false);

  db.exec("DELETE FROM memory");
  say("I'm 38 weeks pregnant.", { date: localDaysAgo(50) });
  assert.deepEqual(reasons(), ["after_pregnancy"], "ended by dates");
});

test("a pregnancy that was lost is answered with care, never as a pregnancy", () => {
  person();
  const text = "12 weeks pregnant but had bleeding and we lost it yesterday";
  say(text);
  assert.equal(foodCareFacts().pregnancy, false);
  const { reply } = withFoodCare("Congratulations! Aim for more protein. You could lose the baby weight later.", text);
  assert.match(reply, /^I'm so sorry\./);
  assert.doesNotMatch(reply, /congrat|baby weight|if I have this wrong/i);
});

test("dialysis: no automatic deficit and no protein number", () => {
  person();
  say("I'm on dialysis. They said I need more protein.");
  assert.deepEqual(reasons(), ["dialysis"]);
  assert.equal(kcal(), goal().tdee);
  assert.equal(goal().recommended.protein_g, null);
});

test("two low eGFR readings with no diagnosis: Cairn's number is capped, theirs stands with one note", () => {
  person({}, MAN);
  const egfr = (value, daysAgo) =>
    seedHealthDoc(localDaysAgo(daysAgo), [{ name: "eGFR", value, unit: "mL/min/1.73m2" }]);
  egfr(52, 150);
  egfr(54, 20);
  assert.equal(goal().recommended.protein_g, 117);
  const first = withFoodCare("Ok.", "How much protein?");
  assert.match(first.reply, /cystatin C/);
  assert.doesNotMatch(first.reply, /you have kidney disease/i);
  first.sent();
  assert.equal(userSetNutritionTarget({ target_kcal: 2500, protein_g: 175, protein_stated: true }).protein_g, 175);
  assert.equal(goal().effective_target.protein_g, 175);
  assert.equal(repo.setNutritionTarget({ target_kcal: 2500, protein_g: 210, source: "checkin" }).protein_g, 175);
  const note = withFoodCare("Ok.", "How much protein?");
  assert.match(note.reply, /175 g a day, your number.*cystatin C/s);
  note.sent();
  assert.equal(withFoodCare("Ok.", "How much protein?").reply, "Ok.");
  // A diagnosis is another matter: the limit holds over a number of theirs.
  say("I have stage 3 kidney disease.");
  assert.ok(goal().recommended.protein_g <= 117);
});

test("old readings do not hold for ever", () => {
  person({}, MAN);
  for (const days of [800, 600])
    seedHealthDoc(localDaysAgo(days), [{ name: "eGFR", value: 50, unit: "mL/min/1.73m2" }]);
  assert.equal(foodCareFacts().kidney_labs, null);
  assert.equal(goal().care, undefined);
});

test("an age under 18 moves on from the day it was stated", () => {
  person({ age: 17 });
  assert.deepEqual(reasons(), ["under_18"]);
  const key = "food_care_age_stated";
  setAppState(key, JSON.stringify({ age: 17, date: localDaysAgo(370) }));
  repo.setProfile({ notes: "x" });
  assert.deepEqual(reasons(), []);
  // On file before its day was kept: it counts from the first turn on.
  setAppState(key, "");
  foodCareLineOwed("hi");
  assert.equal(JSON.parse(getAppState(key)).age, 17);
});

test("no milestone, week read or progress line counts weight coming off while the deficit is off", () => {
  person({ start_weight_lb: 190, start_date: localDaysAgo(60) });
  for (let i = 56; i >= 0; i -= 4) repo.logWeight(176 + i * 0.25, localDaysAgo(i));
  const labels = () =>
    repo
      .journeyMilestones()
      .map((m) => m.kind)
      .filter((k) => /weight|goal/.test(k));
  assert.ok(labels().length > 1);
  assert.ok(repo.weekWins().pace.label);
  assert.ok(recompositionRead().progress.lost_lb > 0);
  say("I'm 20 weeks pregnant.");
  assert.deepEqual(labels(), []);
  assert.equal(repo.weekWins().pace.label, null);
  assert.equal(recompositionRead().progress.lost_lb, null);
});

test("a reply keeps no push for a cut and no cheer for a lower scale, and loses nothing else", () => {
  person();
  say("I'm breastfeeding my 3 month old.");
  for (const push of [
    "You could trim 300 calories a day.",
    "Try 1,700 kcal for a few weeks.",
    "Aim to shed about a pound weekly.",
    "Eat a bit under maintenance.",
    "Great work, you're down 2 lb this week.",
    "Skipping lunch would help you slim down.",
    "Pull your calories down by 10%.",
  ])
    assert.equal(withoutCutTalk(`Hi there. ${push}`), "Hi there.", push);
  for (const fine of [
    "Drop the bench by 10 lb and keep the reps.",
    "Your squat went from 185 to 190 lb.",
    "I'm leaving any calorie cut out for now.",
    "You've had 1,450 kcal so far today.",
    "A 500 kcal snack after the run is fine.",
    "Walk 2,000 steps after dinner.",
    "Lose the straps on the last set.",
    "Cut the potatoes into small cubes.",
  ])
    assert.equal(withoutCutTalk(`Hi there. ${fine}`), `Hi there. ${fine}`, fine);
});

// ---- the flag a model raises ------------------------------------------------------------

test("a raised flag needs related words in this message, and is kept once", () => {
  person();
  const cases = [
    ["pregnant", "so there's a bun in the oven, 3 months now", {}, true],
    ["pregnant", "what should I eat before my run?", {}, false],
    ["pregnant", "my wife is pregnant, any dinner ideas?", {}, false],
    ["eating_disorder", "food and I have a bad past, lots of purging", {}, true],
    ["kidney_disease", "my renal function has been poor for years", {}, true],
    ["allergy", "lentils make my throat swell", { foods: ["lentils"] }, true],
    ["allergy", "lentils make my throat swell", { foods: ["walnuts"] }, false],
    ["allergy", "I love lentils", { foods: ["lentils"] }, false],
    ["under_18", "I'm a sophomore in high school", { age: 15 }, true],
    ["under_18", "I coach a high school team", { age: 45 }, false],
    ["nonsense", "I'm pregnant", {}, false],
  ];
  for (const [flag, message, more, want] of cases) {
    db.exec("DELETE FROM memory");
    person({ allergies: "", age: 31 });
    assert.equal(raiseCareFlag({ flag, ...more }, message).added, want, `${flag}: ${message}`);
    assert.equal(raiseCareFlag({ flag, ...more }, message).added, false, "once");
  }
});

test("a flag never clears, ends or loosens what is on record", () => {
  person({ allergies: "peanuts" }, MAN);
  say("My nephrologist wants me at 80 g of protein.");
  say("I have stage 3 kidney disease.");
  const before = JSON.stringify([foodCareFacts(), goal().recommended]);
  raiseCareFlag({ flag: "kidney_disease" }, "my kidneys are bad");
  raiseCareFlag({ flag: "allergy", foods: ["peanuts"] }, "I'm allergic to peanuts");
  assert.equal(JSON.stringify([foodCareFacts(), goal().recommended]), before);
  assert.equal(repo.getProfile().allergies, "peanuts");
  assert.equal(raiseCareFlag({ flag: "pregnant" }, "I'm not pregnant").added, false);
});

test("chat: a flag is applied, told once with a way out, and taken back in their words", () => {
  person();
  const message = "so there's a bun in the oven, what's a good dinner?";
  const action = normalizeChatAction({ type: "flag_food_care", flag: "pregnant" });
  assert.equal(normalizeChatAction({ type: "flag_food_care", flag: "tired" }), null);
  assert.equal(chatActionGates({ message }).foodCare, true);
  assert.equal(chatActionGates({ message: "swap my squats for lunges" }).foodCare, false);
  const { applied } = applyChatActions({ actions: [action] }, { agent: "stub", message });
  assert.equal(applied[0].result.added, true);
  assert.equal(foodCareFacts().pregnancy, true);
  const told = withFoodCare("Salmon and rice.", message);
  assert.match(told.reply, /you're pregnant.*If I have this wrong, just tell me/s);
  told.sent();
  assert.deepEqual(careNews().topics, ["pregnancy"]);
  say("that's not right");
  assert.equal(foodCareFacts().pregnancy, false);
  assert.deepEqual(reasons(), [], "a mistake taken back leaves nothing behind");
});

test("chat: a flag the message does not carry is refused without a word", () => {
  person();
  const { applied } = applyChatActions(
    { actions: [{ type: "flag_food_care", flag: "eating_disorder" }] },
    { agent: "stub", message: "What should I have for dinner?" }
  );
  assert.deepEqual(applied, []);
  assert.equal(foodCareFacts().eating_disorder, false);
});

test("a model cannot rewrite, retire, merge or delete what holds food back", () => {
  person();
  say("I'm pregnant");
  const row = () => repo.listMemory().find((m) => m.source === "food_care");
  const { id, content } = row();
  const act = (action) => applyChatActions({ actions: [action] }, { agent: "stub", message: "ok" }).applied;
  assert.deepEqual(act({ type: "update_memory", id, content: "No longer pregnant." }), []);
  assert.deepEqual(act({ type: "supersede_memory", id, replacement: "Not pregnant.", reason: "changed" }), []);
  repo.supersedeMemory(id, { content: "Not pregnant." });
  repo.updateMemory(id, { content: "Not pregnant." });
  assert.equal(repo.deleteMemory(id).deleted, 0);
  // A near twin from a model is a note of its own, never folded into this one.
  repo.addMemory(`${content.slice(0, -1)}, and has now had the baby`, row().kind, "food_care");
  assert.equal(row().content, content);
  assert.equal(foodCareFacts().pregnancy, true);
  // Their own hand in the app does.
  assert.equal(repo.deleteMemory(id, "person").deleted, 1);
});

test("chat: a bare topic files nothing", () => {
  person();
  for (const topic of ["on dialysis", "history of anorexia", "Breastfeeding and weight loss - thoughts", "CKD stage 3"])
    assert.deepEqual(learnFoodCare(topic, { own: "chat" }), [], topic);
});

test("the welcome's flags pass the same gate", () => {
  person();
  const flags = { food_care_flags: [{ flag: "pregnant" }, { flag: "dialysis" }] };
  const applied = () => ({ supplements: 0, memories: 0, context_events: 0 });
  applyOnboardParsed(flags, applied(), {});
  assert.equal(foodCareFacts().pregnancy, false, "no words of theirs, no flag");
  applyOnboardParsed(flags, applied(), { raw: "Hi, I'm Ana, a runner with a bun in the oven." });
  assert.deepEqual([foodCareFacts().pregnancy, foodCareFacts().dialysis], [true, false]);
});
