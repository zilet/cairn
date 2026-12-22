// Foods they leave out and what they have instead (src/repo/food-taste.ts). Everyone is invented.
import assert from "node:assert/strict";
import { test } from "node:test";
import { learnFoodCare } from "../dist/repo/food-care-learn.js";
import { withFoodCare } from "../dist/repo/food-care-voice.js";
import { foodIdeaGuard, mealsTheyLeaveOut } from "../dist/repo/food-guard.js";
import { alternativesFor, foodSwapRule, learnFoodTaste, noteMealSwap } from "../dist/repo/food-taste.js";
import { db, localDaysAgo, repo } from "./_seed.js";

const kept = () =>
  db
    .prepare("SELECT content FROM memory WHERE source = 'food_taste' ORDER BY id")
    .all()
    .map((r) => r.content);
const ate = (item, daysAgo) =>
  repo.addFoodNote(
    "lunch",
    "",
    { summary: item, kcal: 200, protein_g: 20, ingredients: [{ item, kcal: 200, protein_g: 20 }] },
    undefined,
    {
      date: localDaysAgo(daysAgo),
    }
  );

test("a food that sits badly, or that they dislike, is kept once and left out of ideas and plans", () => {
  repo.setProfile({ sex: "male", age: 41, weight_lb: 176, height_cm: 180, allergies: "eggs" });
  learnFoodCare("Cottage cheese makes me feel sick");
  learnFoodCare("cottage cheese makes me feel sick.");
  learnFoodCare("I hate salmon and I can't stand kale");
  assert.deepEqual(kept(), [
    "Leaves out cottage cheese: it sits badly with them.",
    "Dislikes salmon.",
    "Dislikes kale.",
  ]);
  const may = foodIdeaGuard();
  assert.equal(may(["Cottage cheese with berries"]), false);
  assert.equal(may(["Baked salmon"]), false);
  assert.equal(may(["Scrambled eggs"]), false, "the allergy guard still comes first");
  assert.equal(may(["Chicken and rice"]), true);
  const week = {
    days: [
      {
        day: "Monday",
        meals: [{ name: "Cottage cheese bowl" }, { name: "Chicken", items: "chicken, kale" }, { name: "Rice" }],
      },
    ],
  };
  assert.deepEqual(mealsTheyLeaveOut(week), ["Monday: Cottage cheese bowl", "Monday: Chicken"]);
});

test("other people, questions, one bad meal and things that are not food say nothing", () => {
  for (const said of [
    "My wife hates salmon.",
    "Does cottage cheese make people sick?",
    "The tuna made me sick on Tuesday.",
    "Running makes me feel sick.",
    "I hate Mondays.",
    "I like cottage cheese.",
    "This week makes me feel awful.",
  ])
    learnFoodTaste(said);
  assert.deepEqual(kept(), []);
  assert.equal(foodSwapRule(), null);
});

test("two or three alternatives, what they already eat first, offered once and without numbers", () => {
  for (const d of [1, 3, 5]) ate("skyr", d);
  ate("Greek yogurt", 2);
  learnFoodCare("Cottage cheese doesn't agree with me.");
  assert.deepEqual(alternativesFor("cottage cheese"), ["skyr", "Greek yogurt", "eggs"]);
  const rule = foodSwapRule();
  assert.match(rule, /skyr, Greek yogurt, eggs instead/);
  assert.doesNotMatch(rule, /\d/);
  withFoodCare("Skyr would do the same job.", "Cottage cheese doesn't agree with me.").sent();
  assert.equal(foodSwapRule(), null, "never a second time");
});

test("an alternative never names an allergy, a diet's food or another food they leave out", () => {
  repo.setProfile({ allergies: "eggs, fish", dietary_restrictions: "" });
  learnFoodTaste("I hate skyr");
  assert.deepEqual(
    alternativesFor("cottage cheese").filter((f) => /egg|skyr/.test(f)),
    []
  );
  assert.deepEqual(
    alternativesFor("beef").filter((f) => /salmon|tuna/.test(f)),
    []
  );
});

test("the one they have on two days is kept, and one day is not enough", () => {
  learnFoodTaste("Cottage cheese upsets my stomach.", localDaysAgo(6));
  ate("Greek yogurt", 4);
  learnFoodTaste("hello");
  assert.equal(kept().length, 1);
  ate("Greek yogurt", 2);
  learnFoodTaste("hello");
  learnFoodTaste("hello again");
  assert.deepEqual(kept().slice(1), ["Has Greek yogurt in place of cottage cheese."]);
  assert.equal(foodSwapRule(), null);
});

test("a swapped meal is watched the same way, and the words of the swap count", () => {
  noteMealSwap("Cottage cheese bowl", "Turkey wrap", "I hate cottage cheese");
  assert.deepEqual(kept(), ["Dislikes cottage cheese."]);
  ate("Turkey wrap", 0);
  learnFoodTaste("");
  assert.equal(kept().length, 1);
});

test("they can take it back", () => {
  learnFoodTaste("Cottage cheese makes me bloated");
  assert.equal(foodIdeaGuard()(["Cottage cheese"]), false);
  learnFoodTaste("Cottage cheese is fine again");
  assert.equal(foodIdeaGuard()(["Cottage cheese"]), true);
  assert.equal(foodSwapRule(), null);
});
