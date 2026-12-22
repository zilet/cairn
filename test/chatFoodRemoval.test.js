// A food taken off the log in chat: it really goes, Undo brings the same row back, and
// words that fit two entries remove neither.
import { db } from "./_seed.js";
import assert from "node:assert/strict";
import { test } from "node:test";

import { runQueuedChatTurn } from "../dist/chatTurns.js";
import { revertDecision } from "../dist/domain/brain/autonomy-service.js";
import { rollbackEvidenceByKind } from "../dist/repo/brain-decisions.js";
import { withChangeReceipts } from "../dist/repo/change-receipt.js";
import { flexedDayIntake } from "../dist/repo/day-intake.js";
import * as repo from "../dist/repo.js";

const raw = (id) => db.prepare("SELECT * FROM food_notes WHERE id = ?").get(id);
const say = async (message, reply, actions = []) => {
  const user = repo.addChatMessage("user", message, null);
  const turn = repo.createChatTurn({ message, user_message_id: user.id, agent: "stub" });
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
  return repo.getChatMessage(repo.getChatTurn(turn.id).assistant_message_id);
};
// What the thread serves after a reload.
const receipts = (message) => withChangeReceipts(repo.getChatMessage(message.id)).receipts ?? [];

const plumNote = () => {
  const note = repo.addFoodNote("snack", "a ripe plum", { summary: "Plum", ingredients: [{ item: "plum", kcal: 30 }], kcal: 30, protein_g: 1 });
  db.prepare(
    "UPDATE food_notes SET eaten_at='15:20', image_path='/uploads/plum.jpg', enrichment_status='done', created_at='2026-01-02 03:04:05', person_edited_at='2026-01-02 04:00:00' WHERE id=?"
  ).run(note.id);
  return Number(note.id);
};

test("remove, undo, remove again, undo twice", async () => {
  const id = plumNote();
  const before = raw(id);
  const total = flexedDayIntake().totals.kcal;

  const first = await say("delete the plum", "Took the plum off.", [{ type: "update_food_note", id, remove: true }]);
  assert.equal(first.content, "Took the plum off.");
  assert.equal(raw(id), undefined);
  assert.equal(flexedDayIntake().totals.kcal, total - 30);
  const [receipt] = receipts(first);
  assert.match(receipt.what, /^Removed Plum from today's log$/);
  assert.equal(receipt.undo.kind, "brain_decision");

  assert.equal(revertDecision(receipt.undo.id).ok, true);
  assert.deepEqual(raw(id), before, "every column as it was");
  assert.equal(flexedDayIntake().totals.kcal, total);
  assert.equal(receipts(first)[0].status, "undone");
  assert.equal(receipts(first)[0].undo, null);

  const second = await say("delete the plum", "Took the plum off.", [{ type: "update_food_note", id, remove: true }]);
  const again = receipts(second)[0].undo.id;
  assert.equal(raw(id), undefined);
  assert.equal(revertDecision(receipt.undo.id).ok, false, "the first Undo is spent");
  assert.equal(raw(id), undefined);
  assert.equal(revertDecision(again).ok, true);
  assert.equal(revertDecision(again).ok, false);
  assert.deepEqual(raw(id), before);
  assert.equal(repo.listFoodNotes(20).length, 1, "never twice on the log");
  assert.deepEqual(rollbackEvidenceByKind(), [], "taking back their own word is no verdict on the coach");
});

test("undo works in words, and the reply may say so", async () => {
  const id = plumNote();
  await say("delete the plum", "Took the plum off.", [{ type: "update_food_note", id, remove: true }]);
  const decision = db.prepare("SELECT id FROM brain_decisions WHERE kind='food_log_edit'").get().id;
  const reply = "The plum is back on today's log.";
  const claimed = await say("put the plum back", reply);
  assert.notEqual(claimed.content, reply, "not without the undo");
  const done = await say("put the plum back", reply, [{ type: "revert_decision", id: decision, reason: "asked" }]);
  assert.equal(done.content, reply);
  assert.ok(raw(id));
});

test("a pending estimate comes back pending", async () => {
  const id = plumNote();
  db.prepare("UPDATE food_notes SET enrichment_status='pending' WHERE id=?").run(id);
  const out = await say("delete the plum", "Took the plum off.", [{ type: "update_food_note", id, remove: true }]);
  revertDecision(receipts(out)[0].undo.id);
  assert.ok(raw(id));
  assert.notEqual(raw(id).enrichment_status, null);
});

const add = (meal, summary) => Number(repo.addFoodNote(meal, summary, { summary, kcal: 400 }).id);

test("words that fit two entries remove neither, and ask which", async () => {
  const lunch = add("lunch", "Chicken wrap");
  const dinner = add("dinner", "Chicken soup");
  const rice = add("lunch", "Rice bowl");
  const act = [{ type: "update_food_note", id: lunch, remove: true }];

  const asked = await say("delete the chicken", "Took the chicken off.", act);
  assert.equal(repo.listFoodNotes(20).length, 3);
  assert.equal(asked.content, "Which one should I take off: Chicken wrap (lunch) or Chicken soup (dinner)?");
  assert.deepEqual(receipts(asked), []);

  const answered = await say("the lunch one", "Took the wrap off.", act);
  assert.equal(answered.content, "Took the wrap off.");
  assert.deepEqual(repo.listFoodNotes(20).map((n) => Number(n.id)), [rice, dinner]);
});

test("a word that tells two entries apart is enough, and the wrong pick is refused", async () => {
  const lunch = add("lunch", "Chicken wrap");
  const dinner = add("dinner", "Chicken soup");
  await say("delete the chicken soup", "Took it off.", [{ type: "update_food_note", id: lunch, remove: true }]);
  assert.equal(repo.listFoodNotes(20).length, 2, "the model picked the other one");
  await say("delete the chicken soup", "Took it off.", [{ type: "update_food_note", id: dinner, remove: true }]);
  assert.deepEqual(repo.listFoodNotes(20).map((n) => Number(n.id)), [lunch]);
});

test("the same food logged twice: either copy may go", async () => {
  const one = add("snack", "Plum");
  add("snack", "Plum");
  await say("I logged the plum twice, delete one", "Took one off.", [{ type: "update_food_note", id: one, remove: true }]);
  assert.equal(repo.listFoodNotes(20).length, 1);
});

test("the answer counts however the coach worded its question, and a false 'taking it off' never stands", async () => {
  const soup = Number(repo.addFoodNote("lunch", "had chicken soup for lunch").id);
  add("dinner", "Chicken wrap");
  const question = 'Which one: the chicken soup from lunch or the chicken wrap from dinner? Say "the soup" and I\'ll take it off.';
  await say("delete the chicken", question);
  const claim = "Taking the chicken soup off your lunch.";
  const empty = await say("the lunch one", claim);
  assert.notEqual(empty.content, claim);
  await say("delete the chicken", question);
  const done = await say("the lunch one", claim, [{ type: "update_food_note", id: soup, remove: true }]);
  assert.equal(done.content, claim);
  assert.equal(raw(soup), undefined);
  assert.equal(receipts(done)[0].what, "Removed chicken soup from today's log");
});

test("advice about a plate is not a claim about the log", async () => {
  const advice = "Taking the cheese off your lunch would save about 100 kcal.";
  assert.equal((await say("how do I trim lunch?", advice)).content, advice);
});

test("an easy-run length says what this week really holds, and never that run days were cleared", async () => {
  const day = (back) => new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
  for (const back of [3, 6, 10, 13, 17, 20, 24, 27]) repo.addActivity({ date: day(back), type: "run", distance_km: 4, duration_min: 26 });
  const out = await say("make my easy runs 8 km", "Setting your easy runs to 8 km.", [{ type: "set_endurance_schedule", easy_km: 8 }]);
  assert.equal(repo.getStandingEnduranceSchedule().easy_km, 8);
  assert.doesNotMatch(out.content, /cleared/);
  assert.match(out.content, /aim for about 8 km from here on\. This week they stay near \d/);
});
