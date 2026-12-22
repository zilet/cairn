// The phone keeps the whole day read on disk, so nothing about a pregnancy, an eating disorder,
// kidneys or another protected fact, and no question about one, may be in it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { localDaysAgo, marker, repo, seedHealthDoc } from "./_seed.js";
import { dayReadAgentRejection, dayReadRepairHint } from "../dist/dayread.js";
import { configureDayReadRefresh } from "../dist/dayread-refresh.js";
import { readToday } from "../dist/domain/brain/day-read-use-case.js";
import { careQuestions, markCareAsked } from "../dist/repo/food-care-ask.js";
import { foodCareFacts } from "../dist/repo/food-care.js";
import { learnFoodCare, raiseCareFlag } from "../dist/repo/food-care-learn.js";

const TELLS =
  /pregnan|miscarr|trimester|postpartum|birth|breast.?feed|eating.disorder|anorex|bulimi|kidney|renal|\bckd\b|dialysis|egfr|under.?18|underweight|care.team|allerg|peanut|did i read that|food_care|no_numbers|bun in the oven/i;

const SAID = {
  pregnant: "I'm 20 weeks pregnant",
  breastfeeding: "I'm breastfeeding my 3 month old",
  "after a loss": "I had a miscarriage last week",
  "after a birth": "I gave birth 10 days ago",
  "an eating disorder": "I had anorexia in college",
  "kidney disease": "I have stage 3 kidney disease",
  dialysis: "I'm on dialysis",
  "a clinician's number": "My doctor wants me at 1900 calories a day",
  "a low clinician's number": "My doctor put me on 1000 calories a day",
  "an allergy": "I'm allergic to peanuts",
};
const person = (over = {}) =>
  repo.setProfile({
    sex: "female",
    age: 31,
    height_cm: 168,
    weight_lb: 160,
    goal_weight_lb: 145,
    goal_mode: "lose",
    activity_factor: 1.5,
    ...over,
  });
// Tired mornings and a falling scale, so the under-fuelling reads have something to say.
const morning = async () => {
  const date = localDaysAgo(0);
  configureDayReadRefresh({ today: () => date, setTimer: () => 0, clearTimer: () => {} });
  const lb = Number(repo.getProfile().weight_lb);
  for (let i = 0; i < 21; i++) repo.logWeight(lb + i * 0.3, localDaysAgo(i));
  for (let i = 1; i < 10; i++) repo.addCheckin(localDaysAgo(i), { energy: 2, sleep_feel: 2 });
  return JSON.stringify(await readToday({ date, recordOutcome: true }));
};
const silent = (read, what) => assert.equal(TELLS.exec(read)?.[0], undefined, what);

for (const [state, words] of Object.entries(SAID))
  test(`the day read says nothing about ${state}`, async () => {
    person();
    assert.ok(learnFoodCare(words, { own: "chat" }).length, "it is on record");
    repo.setProfile({ about_me: words });
    repo.addCheckin(localDaysAgo(0), { energy: 3, note: words });
    silent(await morning(), state);
  });

test("the day read says nothing about an age, a low weight, kidney labs or an open question", async () => {
  person({ age: 16 });
  silent(await morning(), "under 18");
  person({ weight_lb: 105, goal_weight_lb: 100 });
  silent(await morning(), "a low BMI");
  person();
  for (const days of [30, 140])
    seedHealthDoc(localDaysAgo(days), [marker("eGFR", 50, { unit: "mL/min/1.73m2", flag: "low" })]);
  repo.deriveDirectives();
  assert.equal(foodCareFacts().kidney_labs, "persistent");
  silent(await morning(), "kidney labs");
  raiseCareFlag({ flag: "pregnant" }, "so there's a bun in the oven");
  assert.equal(careQuestions().length, 1);
  silent(await morning(), "an open question");
});

test("a model's sentence that names a condition is turned back, with a hint for its one repair", () => {
  const read = (why, headline = "Easy day.") =>
    dayReadAgentRejection(
      { kind: "easy", headline, why, focus: null, est_minutes: null },
      { kind: "easy", signals: {} }
    );
  assert.equal(read("With the pregnancy, keep it gentle today."), "names_condition:why");
  assert.equal(read("Keep it gentle.", "Kidney-friendly rest"), "names_condition:headline");
  assert.equal(read("Keep it gentle today and walk if it feels good."), null);
  for (const why of [
    "With a baby on the way, keep it gentle.",
    "You're expecting, so today stays short.",
    "Nursing takes a lot out of you, so go easy.",
    "It's early days after your loss, so go gently.",
    "It's three weeks since the birth, so ease in.",
    "Given your ED history, food stays simple.",
    "You're 16, so keep the load light.",
  ])
    assert.equal(read(why), "names_condition:why", why);
  for (const why of [
    "You've been nursing a sore calf, so ease in.",
    "Your weight loss is on track, and today is easy.",
    "It may feel lighter than you were expecting.",
    "You're 16 days out from the race, so go easy.",
  ])
    assert.equal(read(why), null, why);
  assert.match(dayReadRepairHint("names_condition:why"), /without naming why/);
});

test("the answer to a question shows on the very next read of the food target", () => {
  person();
  const kcal = () => repo.computeGoalCheck().effective_target.target_kcal;
  const cut = kcal();
  raiseCareFlag({ flag: "pregnant" }, "so there's a bun in the oven");
  const { key, line } = careQuestions()[0];
  markCareAsked(key);
  assert.equal(kcal(), cut, "nothing changes while it is open");
  learnFoodCare("yes", { own: "chat", reply_to: line });
  assert.ok(kcal() > cut + 300, "food rests at maintenance at once");
  assert.equal(repo.computeGoalCheck().care.deficit.off, true);
  learnFoodCare("I'm not pregnant", { own: "chat" });
  assert.equal(kcal(), cut);
});
