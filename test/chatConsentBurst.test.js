// A yes agrees to what the coach offered in this burst of talk, never to an offer from
// days ago (src/chatWindow.ts). The live thread has no end, so "the message just before"
// says nothing about when. Whole stored turns, with a fake agent that always tries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { runQueuedChatTurn } from "../dist/chatTurns.js";
import { chatBurstBefore, withinChatBurst } from "../dist/chatWindow.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.now();
const stamp = (msAgo) => new Date(NOW - msAgo).toISOString().slice(0, 19).replace("T", " ");

function say(role, content, msAgo, meta) {
  const row = repo.addChatMessage(role, content, role === "assistant" ? "stub" : undefined, meta);
  db.prepare("UPDATE chat_messages SET created_at = ? WHERE id = ?").run(stamp(msAgo), row.id);
  return row;
}

async function turnWith(message, { reply = "Ok.", actions } = {}) {
  repo.setSettings({ chat_context: "lean" });
  const user = say("user", message, 0);
  const turn = repo.createChatTurn({ message, user_message_id: user.id, agent: "stub" });
  const prompts = [];
  const raw = `===CAIRN_REPLY===\n${reply}${actions ? `\n===CAIRN_ACTIONS===\n${JSON.stringify({ actions })}` : ""}`;
  const fake = async (_name, prompt) => {
    prompts.push(prompt);
    return { code: 0, raw, stderr: "" };
  };
  await runQueuedChatTurn(turn.id, {
    runAgent: fake,
    runAgentStreaming: fake,
    supportsStream: () => false,
    resolveReadTransport: () => ({ transport: "prompt_loop" }),
  });
  const done = repo.getChatTurn(turn.id);
  assert.equal(done.status, "done");
  const message_ = repo.getChatMessage(done.assistant_message_id);
  return { prompt: prompts[0], reply: message_.content, applied: message_.meta?.applied ?? [] };
}

const OFFER = "Want me to set your daily target to 2,100 kcal?";
const TARGET = [{ type: "set_nutrition_target", target_kcal: 2100 }];
const landed = (applied) =>
  applied.some((e) => e.type === "set_nutrition_target" && !e.error && e.result?.ok !== false);

test("yes, ten minutes after the offer, lands it", async () => {
  say("user", "should I eat more?", 11 * MINUTE);
  say("assistant", OFFER, 10 * MINUTE);
  const { prompt, applied } = await turnWith("yes, do it", { actions: TARGET });
  assert.match(prompt, /"type": "set_nutrition_target"/);
  assert.ok(landed(applied), JSON.stringify(applied));
});

test("the same words two days later do not, and the coach is told to offer again", async () => {
  say("user", "should I eat more?", 48 * HOUR + MINUTE);
  say("assistant", OFFER, 48 * HOUR);
  const { prompt, applied } = await turnWith("yes, do it", { actions: TARGET });
  assert.doesNotMatch(prompt, /"type": "set_nutrition_target"/);
  assert.match(prompt, /^- set_nutrition_target: only their own words set it/m);
  assert.ok(prompt.includes(OFFER), "the old offer is still there to read");
  assert.ok(!landed(applied), JSON.stringify(applied));
});

test("an old offer is not carried along by a new burst", async () => {
  say("assistant", OFFER, 30 * HOUR);
  say("user", "morning coach", 5 * MINUTE);
  assert.ok(!landed((await turnWith("yes, do it", { actions: TARGET })).applied));
});

test("asked outright whether it was done, yesterday's change still answers; an unasked claim it vouches for does not", async () => {
  const applied = [{ type: "move_training", result: { ok: true } }];
  say("assistant", "Your leg day moves to Saturday.", 20 * HOUR, { applied });
  const claim = "I've already moved your leg day to Saturday.";
  assert.equal((await turnWith("Did you move it?", { reply: claim })).reply, claim);
  assert.notEqual((await turnWith("How is my week looking?", { reply: claim })).reply, claim);
});

test("the burst runs back to the first gap over three hours, and an unreadable stamp ends it", () => {
  const row = (id, msAgo) => ({ id, created_at: msAgo == null ? "?" : stamp(msAgo) });
  const rows = [row(1, 9 * HOUR), row(2, 5 * HOUR), row(3, 2.5 * HOUR), row(4, 5 * MINUTE)];
  assert.deepEqual(
    chatBurstBefore(rows, stamp(0)).map((r) => r.id),
    [2, 3, 4]
  );
  assert.deepEqual(
    chatBurstBefore([row(1, MINUTE), row(2, null), row(3, MINUTE)], stamp(0)).map((r) => r.id),
    [3]
  );
  assert.deepEqual(chatBurstBefore([], stamp(0)), []);
  assert.equal(withinChatBurst(stamp(3 * HOUR), stamp(0)), true);
  assert.equal(withinChatBurst(stamp(3 * HOUR + MINUTE), stamp(0)), false);
  assert.equal(withinChatBurst("?", stamp(0)), null);
});
