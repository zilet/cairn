import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { attachedMealPrompt, captureMemories, mealComposerContext } from "../dist/repo/meal-context.js";
import { coerceFoodIngredients, coerceFoodProvenance, FOOD_BASIS_VALUES } from "../dist/foodCapture.js";
import { classifyChatRoute } from "../dist/chatRouting.js";
import { completeInstantFoodCapture, runQueuedChatTurn } from "../dist/chatTurns.js";
import { foodEnrichmentPreparationContext } from "../dist/prompt/enrich.js";
import { buildChatPrompt } from "../dist/prompt.js";

test("capture shares tagged estimate facts and legacy cooking facts with the meal detail", () => {
  repo.addMemory("The blue carton is 90 kcal per serving.", "food_estimate", "chat");
  repo.addMemory("Cooks in stainless pans with a few grams of olive oil.", "observation", "chat");
  repo.addMemory("Prefers evening walks.", "preference", "chat");
  assert.equal(foodEnrichmentPreparationContext().light_oil_allowance, true);
  const facts = captureMemories().map(row => row.content);
  assert.equal(facts.length, 2);
  const prompt = buildChatPrompt([], "log my lunch", undefined, { lane: "capture" });
  for (const fact of facts) assert.ok(prompt.includes(fact));
  assert.deepEqual(facts, mealComposerContext().facts.map(row => row.content));
});

test("recent context expires and staples carry the most often logged portion", () => {
  const log = (amount) => repo.addFoodNote("dinner", "", {
    summary: "Yogurt bowl", ingredients: [{ item: "Yogurt", amount }],
  });
  log("170 g");
  log("145 g");
  const last = log("170 g");
  assert.equal(mealComposerContext().recent.id, last.id);
  assert.deepEqual(mealComposerContext().staples, [{ item: "Yogurt", amount: "170 g" }]);
  assert.match(attachedMealPrompt(last.id), /Yogurt bowl/);
  db.exec("UPDATE food_notes SET created_at = datetime('now','-4 hours')");
  assert.equal(mealComposerContext().recent, null);
});

test("an attached meal cannot turn an addition into an instant second food log", () => {
  repo.setSettings({ enrich_enabled: false, chat_routing_mode: "adaptive" });
  const meal = repo.addFoodNote("dinner", "", { summary: "Rice bowl", kcal: 400 });
  const message = "Log turkey and rice for lunch";
  const user = repo.addChatMessage("user", message, null, { meal_note_id: meal.id });
  const turn = repo.createChatTurn({ message, user_message_id: user.id, routing: classifyChatRoute({ message, has_image: false }) });
  assert.equal(completeInstantFoodCapture(turn.id, message), null);
  assert.equal(repo.listFoodNotes().length, 1);
});

test("an attached dinner amends its own id even when the agent also proposes a duplicate and a wrong target", async () => {
  const dinner = repo.addFoodNote("dinner", "", { summary: "Rice bowl", kcal: 400 });
  const lunch = repo.addFoodNote("lunch", "", { summary: "Toast", kcal: 230 });
  const message = "Add five cherry tomatoes";
  const user = repo.addChatMessage("user", message, null, { meal_note_id: dinner.id });
  const turn = repo.createChatTurn({ message, user_message_id: user.id, agent: "stub" });
  const actions = [
    { type: "log_food", summary: "Cherry tomatoes" },
    { type: "update_food_note", id: lunch.id, kcal: 999 },
    { type: "update_food_note", id: dinner.id, kcal: 415 },
  ];
  const prompts = [];
  await runQueuedChatTurn(turn.id, {
    supportsStream: () => false,
    resolveReadTransport: () => ({ transport: "prompt_loop" }),
    runAgent: async (_name, prompt) => {
      prompts.push(prompt);
      return { code: 0, raw: "===CAIRN_REPLY===\nAdded.\n===CAIRN_ACTIONS===\n" + JSON.stringify({ actions }), stderr: "", usage: {} };
    },
  });
  assert.equal(repo.getChatTurn(turn.id).status, "done");
  assert.ok(prompts.some(prompt => prompt.includes("attached this existing meal")));
  assert.equal(repo.listFoodNotes().length, 2);
  assert.equal(repo.getFoodNote(dinner.id).parsed.kcal, 415);
  assert.equal(repo.getFoodNote(lunch.id).parsed.kcal, 230);
});

test("recent meal context crosses midnight within 3 hours and captureMemories skips superseded context", () => {
  const note = repo.addFoodNote("dinner", "", { summary: "Late dinner", kcal: 610 });
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  db.prepare("UPDATE food_notes SET date = ?, created_at = datetime('now', '-2 hours') WHERE id = ?").run(yesterday, note.id);
  const ctx = mealComposerContext();
  assert.equal(ctx.recent?.id, note.id);
  assert.equal(ctx.recent?.date, yesterday);

  const live = repo.addMemory("Uses 4g olive oil in stainless pan.", "observation", "chat");
  const dead = repo.addMemory("Old meal guess with 2 tbsp oil.", "observation", "chat");
  db.prepare("UPDATE memory SET superseded_by = ? WHERE id = ?").run(live.id, dead.id);
  const filtered = captureMemories([
    { id: live.id, kind: live.kind, source: live.source, content: live.content, superseded_by: null },
    { id: dead.id, kind: dead.kind, source: dead.source, content: dead.content, superseded_by: live.id },
  ]);
  assert.ok(filtered.some((row) => row.id === live.id));
  assert.ok(!filtered.some((row) => row.id === dead.id));
});

test("stampCaptureFood re-stamps update_food_note rows from live food_notes with date and timestamp", async () => {
  const dinner = repo.addFoodNote("dinner", "", { summary: "Rice bowl", kcal: 400, ingredients: [{ item: "Rice", amount: "1 cup", kcal: 200 }] }, undefined, { date: "2026-12-16", eaten_at: "19:30" });
  const user = repo.addChatMessage("user", "Add 40g avocado", null, { meal_note_id: dinner.id });
  const turn = repo.createChatTurn({ message: "Add 40g avocado", user_message_id: user.id, agent: "stub" });
  await runQueuedChatTurn(turn.id, {
    supportsStream: () => false,
    resolveReadTransport: () => ({ transport: "prompt_loop" }),
    runAgent: async () => ({
      code: 0,
      raw: '===CAIRN_REPLY===\nAdded.\n===CAIRN_ACTIONS===\n{"actions":[{"type":"update_food_note","id":' + dinner.id + ',"kcal":464,"ingredients":[{"item":"Rice","amount":"1 cup","kcal":200},{"item":"Avocado","amount":"40 g","kcal":64}]}]}',
      stderr: "",
      usage: {},
    }),
  });
  assert.ok(FOOD_BASIS_VALUES.includes("oil_allowance"));
  assert.equal(coerceFoodProvenance({ basis: "oil_allowance", confidence: "medium" }, "estimated_from_foods").basis, "oil_allowance");
  assert.equal(coerceFoodIngredients([{ item: "Olive oil", amount: "4 g", basis: "oil_allowance" }])[0].basis, "oil_allowance");

  repo.updateFoodNote(dinner.id, {
    summary: "Rice bowl + avocado",
    kcal: 510,
    protein_g: 12,
    ingredients: [
      { item: "Rice", amount: "1 cup", kcal: 200 },
      { item: "Avocado", amount: "60 g", kcal: 96, basis: "oil_allowance" },
    ],
  });
  const msg = repo.getChatMessage(repo.getChatTurn(turn.id).assistant_message_id);
  const amended = msg.meta.applied.find((a) => a.type === "update_food_note");
  assert.equal(amended.result.date, "2026-12-16");
  assert.equal(amended.result.eaten_at, "19:30");
  assert.ok(amended.result.created_at);
  assert.equal(amended.result.parsed.kcal, 510);
  assert.equal(amended.result.food.ingredients[1].amount, "60 g");
});
