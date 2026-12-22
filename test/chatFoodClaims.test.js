// "Logged" is only ever said over a food the server holds: the routing that lands an added
// food, the recovery when an agent forgets the action, and the claim detector behind it.
import "./_seed.js";
import assert from "node:assert/strict";
import { test } from "node:test";

import { foodRecordClaim, groundReply } from "../dist/chatGrounding.js";
import { isInstantFoodCaptureDecision } from "../dist/chat-intent.js";
import { classifyChatRoute } from "../dist/chatRouting.js";
import { runQueuedChatTurn } from "../dist/chatTurns.js";
import { foodEntryWords, foodRowsFromWords, statedMealSlot } from "../dist/foodCapture.js";
import * as repo from "../dist/repo.js";

const route = (message, recent_food_meals, recent = true) =>
  classifyChatRoute({ message, recent_food_capture: recent, recent_food_meals });
const instant = (message, meals) => isInstantFoodCaptureDecision(route(message, meals), message);

const agentTurn = async (message, reply, actions = [], routing) => {
  const user = repo.addChatMessage("user", message, null);
  const turn = repo.createChatTurn({ message, user_message_id: user.id, agent: "stub", ...(routing ? { routing } : {}) });
  await runQueuedChatTurn(turn.id, {
    supportsStream: () => false,
    resolveReadTransport: () => ({ transport: "prompt_loop" }),
    runAgent: async () => ({
      code: 0,
      raw: `===CAIRN_REPLY===\n${reply}\n===CAIRN_ACTIONS===\n${JSON.stringify({ actions })}`,
      stderr: "",
      usage: {},
    }),
  });
  const done = repo.getChatTurn(turn.id);
  return { turn: done, message: repo.getChatMessage(done.assistant_message_id), notes: repo.listFoodNotes(20) };
};

test("an added food that names its own snack is a new entry, never more of the last meal", () => {
  for (const message of ["Add one pear as snack", "Add one apple as snack", "please add a plum as my afternoon snack", "Also a plum as a snack"]) {
    assert.equal(instant(message, ["lunch", "snack"]), true, message);
  }
  assert.equal(instant("add 2 eggs for breakfast", ["lunch"]), true);
});

test("more of a meal already on the log stays with the agent that can amend it", () => {
  assert.ok(route("add 2 eggs for breakfast", ["breakfast"]).reason_codes.includes("capture_correction"));
  for (const message of ["add 2 eggs to my breakfast", "add a pear", "add another half of the pear to that snack", "add it as a snack"]) {
    assert.equal(instant(message, []), false, message);
  }
});

test("the row is the food, not the command around it", () => {
  assert.deepEqual(foodRowsFromWords("Add one pear as snack").map((r) => r.item), ["one pear"]);
  assert.deepEqual(foodRowsFromWords("Log one pear as a snack").map((r) => r.item), ["one pear"]);
  assert.equal(foodEntryWords("please add 2 boiled eggs for breakfast"), "2 boiled eggs");
  assert.equal(foodEntryWords("Trail mix for the hike"), "Trail mix for the hike");
});

test("a stated meal label counts only when it is put on the food", () => {
  assert.equal(statedMealSlot("rice bowl for lunch"), "lunch");
  assert.equal(statedMealSlot("dinner: salmon and rice"), "dinner");
  assert.equal(statedMealSlot("leftovers from dinner"), null);
  assert.equal(statedMealSlot("not lunch, that was a snack"), null);
  assert.equal(statedMealSlot("a shake at 9 before breakfast"), null);
});

const CLAIMS = [
  "Logged a pear as a snack.",
  "Got it, logged one pear for your snack.",
  "One pear, logged.",
  "The pear is in your food log now.",
  "I've popped the pear under snacks.",
  "Added the pear to today's snacks.",
  "Nice and simple: I've saved that pear as your afternoon snack.",
  "Adding one pear as your snack now.",
  "Logged!",
  "The pear has been recorded as a snack.",
  "Your pear's down as a snack.",
  "Pear as a snack, logged for today.",
];
test("a food said to be logged is caught in any wording or order", () => {
  for (const line of CLAIMS) {
    assert.equal(foodRecordClaim(line, "Add one pear as snack"), true, line);
    const out = groundReply({ reply: line, applied: [], ctx: { message: "Add one pear as snack", readDay: () => ({ totals: { kcal: 0 }, entries: [] }) } });
    assert.match(out.reply, /pear/, line);
    assert.match(out.reply, /haven't logged|doesn't have|Nothing is logged/, line);
    assert.doesNotMatch(out.reply, /plan/i, line);
    const landed = groundReply({ reply: line, applied: [{ type: "log_food", result: { id: 1, meal: "snack" } }], ctx: { message: "Add one pear as snack" } });
    assert.equal(landed.reply, line);
  }
});

test("talk about food that claims no write is left alone", () => {
  for (const line of [
    "I can log the pear as a snack if you like.",
    "Want me to add the pear as a snack?",
    "I haven't logged the pear yet.",
    "You logged a pear at lunch.",
    "Adding a pear as a snack would give you more fiber.",
    "The yogurt has no added sugar.",
    "Once it's logged I'll read the day again.",
    "A pear is a good snack before a run.",
    "I've logged your run.",
    "If you want the pear logged, just say so.",
    "I've saved that you prefer salmon for dinner.",
    "Keep lunch logged and we can see the pattern.",
  ]) {
    assert.equal(foodRecordClaim(line, "I like pears"), false, line);
  }
});

test("asked whether it was logged, the day's record decides", () => {
  const message = "Did you really log that pear?";
  const line = "Yes, I logged the pear as a snack.";
  const withPear = { totals: { kcal: 90 }, entries: [{ meal: "snack", summary: "one pear" }] };
  const without = { totals: { kcal: 90 }, entries: [{ meal: "snack", summary: "one apple" }] };
  assert.equal(groundReply({ reply: line, applied: [], ctx: { message, readDay: () => withPear } }).reply, line);
  assert.notEqual(groundReply({ reply: line, applied: [], ctx: { message, readDay: () => without } }).reply, line);
});

test("one of two foods landing is said as it is", () => {
  const message = "log two eggs and a pear for breakfast";
  const result = { id: 1, meal: "breakfast", parsed: { summary: "two eggs", ingredients: [{ item: "eggs" }] } };
  const out = groundReply({ reply: "Logged your eggs and the pear for breakfast.", applied: [{ type: "log_food", result }], ctx: { message } });
  assert.match(out.reply, /^Logged your eggs and the pear for breakfast\.\n\n.*pear/s);
});

test("a food log the agent only talked about is filed, so the sentence is true", async () => {
  repo.addFoodNote("lunch", "", { summary: "rice bowl", kcal: 500 });
  const out = await agentTurn("Add one pear as snack", "Logged a pear as a snack.");
  assert.equal(out.message.content, "Logged a pear as a snack.");
  const pear = out.notes.find((n) => /pear/.test(n.raw_output ?? ""));
  assert.equal(pear.meal, "snack");
  assert.equal(out.notes.length, 2);
  assert.equal(out.message.meta.applied[0].type, "log_food");
});

test("an unclear add the agent only talked about is not guessed at", async () => {
  repo.addFoodNote("lunch", "", { summary: "rice bowl", kcal: 500 });
  const out = await agentTurn("add a pear", "Added the pear to your lunch.");
  assert.equal(out.notes.length, 1);
  assert.doesNotMatch(out.message.content, /^Added the pear/);
  assert.match(out.message.content, /pear/);
});

test("the athlete's own label outranks the model's", async () => {
  const out = await agentTurn("a rice bowl for lunch at 4pm", "Logged your lunch.", [
    { type: "log_food", meal: "snack", summary: "rice bowl", kcal: 520, eaten_at: "16:00" },
  ]);
  assert.equal(out.notes[0].meal, "lunch");
  assert.equal(out.notes[0].eaten_at, "16:00");
});

test("asking whether a food was logged never logs it twice", async () => {
  repo.addFoodNote("snack", "", { summary: "one pear", kcal: 95 });
  const out = await agentTurn("Did you log that pear?", "Yes, the pear is logged as a snack.", [
    { type: "log_food", meal: "snack", summary: "one pear", kcal: 95 },
  ]);
  assert.equal(out.notes.length, 1);
  assert.equal(out.message.content, "Yes, the pear is logged as a snack.");
});

test("a plain request that claimed no change carries no note about one", async () => {
  const out = await agentTurn("Can you make Thursday shorter?", "Sure. Which lifts would you keep?");
  assert.equal(out.message.content, "Sure. Which lifts would you keep?");
});

test("a food they ask to delete comes off the log, and nothing else does", async () => {
  const plum = repo.addFoodNote("snack", "a plum", { summary: "Plum", kcal: 30 });
  const lunch = repo.addFoodNote("lunch", "wrap and an apple", {
    summary: "Wrap and apple",
    ingredients: [{ item: "chicken wrap", kcal: 500 }, { item: "apple", kcal: 90 }],
    kcal: 590,
  });
  const claim = "I've taken the plum out of your snacks.";

  const none = await agentTurn("delete the plum", claim);
  assert.doesNotMatch(none.message.content, /taken the plum out/);
  assert.equal(none.notes.length, 2);

  const kept = await agentTurn("the plum was lovely", "Glad to hear it.", [{ type: "update_food_note", id: plum.id, remove: true }]);
  assert.equal(kept.notes.length, 2, "never on the model's own idea");

  const partial = await agentTurn("delete the apple", "Done.", [{ type: "update_food_note", id: lunch.id, remove: true }]);
  assert.equal(partial.notes.length, 2, "one item never takes the meal with it");

  const gone = await agentTurn("delete the plum", claim, [{ type: "update_food_note", id: plum.id, remove: true }]);
  assert.equal(gone.message.content, claim);
  assert.deepEqual(gone.notes.map((n) => n.id), [lunch.id]);
});

test("a row the model empties on their ask is removed, not left counting", async () => {
  const note = repo.addFoodNote("snack", "a plum", { summary: "Plum", ingredients: [{ item: "plum", kcal: 30 }], kcal: 30 });
  const out = await agentTurn("I never ate that plum", "Took the plum off.", [
    { type: "update_food_note", id: note.id, remove_items: ["plum"] },
  ]);
  assert.equal(out.notes.length, 0);
  assert.equal(out.message.content, "Took the plum off.");
});

test("a sentence about what is already on the day stands when they were not logging food", async () => {
  repo.addFoodNote("breakfast", "oatmeal", { summary: "Oatmeal with blueberries", kcal: 350 });
  const said = "There are no cookies on it. Your breakfast is logged as oatmeal with blueberries.";
  assert.equal((await agentTurn("take the cookies off my breakfast", said)).message.content, said);
  const false_ = await agentTurn("take the cookies off my breakfast", "Logged the cookies as a snack.");
  assert.doesNotMatch(false_.message.content, /Logged the cookies/);
});
