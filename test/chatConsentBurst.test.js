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
const OLD_OFFER = /THEIR YES ANSWERS SOMETHING OLDER/;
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

test("yes in the morning lands what the coach offered the evening before", async () => {
  say("user", "should I eat more?", 9 * HOUR + MINUTE);
  say("assistant", OFFER, 9 * HOUR);
  const { prompt, applied } = await turnWith("yes, do it", { actions: TARGET });
  assert.ok(landed(applied), JSON.stringify(applied));
  assert.doesNotMatch(prompt, OLD_OFFER);
});

const LATE = /^That offer was from a while ago, so I left it as it is\. Say yes again and I'll do it/;
const targets = () => db.prepare("SELECT COUNT(*) AS n FROM nutrition_targets").get().n;

test("a yes twenty hours late is told so and asked again, and the next yes lands it once", async () => {
  say("user", "should I eat more?", 20 * HOUR + MINUTE);
  say("assistant", `Your week looks solid. ${OFFER}`, 20 * HOUR);
  const before = targets();
  const late = await turnWith("yes, do it", { reply: "Done, your target is 2,100.", actions: TARGET });
  const line = late.prompt.split("\n").find((l) => OLD_OFFER.test(l));
  assert.ok(line.includes(OFFER) && !line.includes("Your week looks solid"), line);
  assert.match(late.reply, LATE);
  assert.ok(late.reply.includes(OFFER), "with the offer itself");
  assert.doesNotMatch(late.reply, /Done|own words/);
  assert.equal(targets(), before);

  const now = await turnWith("yes", { reply: "Done, your target is 2,100.", actions: TARGET });
  assert.doesNotMatch(now.prompt, OLD_OFFER);
  assert.ok(landed(now.applied), JSON.stringify(now.applied));
  assert.equal(targets(), before + 1);
  assert.ok(!landed((await turnWith("yes", { actions: TARGET })).applied), "and only once");
  assert.equal(targets(), before + 1);
});

test("the coach's own restatement stands, and the next yes lands that", async () => {
  say("assistant", OFFER, 20 * HOUR);
  const restated = "Yesterday I offered to raise your target a little. Want me to set your daily target to 2,100 kcal?";
  assert.equal((await turnWith("yes, do it", { reply: restated })).reply, restated);
  assert.ok(landed((await turnWith("yes", { actions: TARGET })).applied));
});

for (const reply of ["Done, your target is 2,100.", "Okay, what did you want me to do?"])
  test(`with no action, a reply that neither restates it nor stands gives way: ${reply}`, async () => {
    say("assistant", OFFER, 20 * HOUR);
    assert.match((await turnWith("yes, do it", { reply })).reply, LATE);
  });

const SWAP = [
  {
    type: "plan_update",
    summary: "Heavier bench",
    changes: [{ day_number: 1, exercise: "Barbell Bench Press", sets: 4, rep_low: 6, rep_high: 8, target_weight: 100 }],
  },
];
for (const [name, content, meta] of [
  [
    "laid out",
    "Here is what I'd do on day 1:\nBarbell Bench Press 4x6-8 @ 100\nBarbell Row 3x8 @ 90\nWant me to set it up?",
    undefined,
  ],
  ["held as a draft", "I'd add a set of bench on day 1. Want me to put that in?", { drafts: [{ id: 1 }] }],
])
  test(`a plan change ${name} twenty hours ago waits for the second yes, then lands once`, async () => {
    repo.savePlanDay(1, "Full Body", "strength", [
      { exercise: "Barbell Bench Press", sets: 3, rep_low: 6, rep_high: 8, target_weight: 100 },
    ]);
    const sets = () => repo.getPlanDay(1).items[0].sets;
    const proposals = () => db.prepare("SELECT COUNT(*) AS n FROM plan_proposals").get().n;
    say("assistant", content, 20 * HOUR, meta);
    const late = await turnWith("yes, do it", { reply: "Done, I've updated your plan.", actions: SWAP });
    assert.match(late.reply, LATE);
    assert.equal(sets(), 3);
    assert.equal(proposals(), 0);
    const now = await turnWith("yes", { reply: "Adding the set.", actions: SWAP });
    const [entry] = now.applied.filter((e) => e.type === "plan_update");
    assert.equal(entry.result.explicit_user_request, true, JSON.stringify(entry));
    assert.equal(sets(), 4);
    assert.equal(proposals(), 1);
  });

test("nothing is handed back when their words stand alone, when nothing came before, or when it is no yes", async () => {
  assert.doesNotMatch((await turnWith("yes, do it")).prompt, OLD_OFFER);
  db.prepare("DELETE FROM chat_messages").run();
  say("assistant", OFFER, 48 * HOUR);
  for (const message of ["How did my week go?", "yes, set my daily target to 2,300 kcal"]) {
    assert.doesNotMatch((await turnWith(message)).prompt, OLD_OFFER, message);
    db.prepare("DELETE FROM chat_messages WHERE role = 'user' OR content = 'Ok.'").run();
  }
});

test("a late yes to a question that offered nothing is an ordinary turn", async () => {
  say("assistant", "Nice run. Is the knee still sore?", 20 * HOUR);
  const { prompt, reply } = await turnWith("yes", { reply: "Thanks for telling me." });
  assert.doesNotMatch(prompt, OLD_OFFER);
  assert.equal(reply, "Thanks for telling me.");
});

test("a late yes that brings words of its own keeps what those words say", async () => {
  say("assistant", OFFER, 20 * HOUR);
  const { applied } = await turnWith("yes, and I was 180 this morning", {
    actions: [{ type: "log_weight", weight_lb: 180 }],
  });
  assert.ok(
    applied.some((e) => e.type === "log_weight" && !e.error),
    JSON.stringify(applied)
  );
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
  const row = (id, msAgo, role = "user") => ({ id, role, created_at: msAgo == null ? "?" : stamp(msAgo) });
  const rows = [row(1, 9 * HOUR), row(2, 5 * HOUR), row(3, 2.5 * HOUR), row(4, 5 * MINUTE)];
  assert.deepEqual(
    chatBurstBefore(rows, stamp(0)).map((r) => r.id),
    [2, 3, 4]
  );
  assert.deepEqual(
    chatBurstBefore([row(1, MINUTE), row(2, null), row(3, MINUTE)], stamp(0)).map((r) => r.id),
    [3]
  );
  // Only the first hop, and only onto the coach's own message, reaches over a night.
  const ids = (rows_) => chatBurstBefore(rows_, stamp(0)).map((r) => r.id);
  assert.deepEqual(ids([row(1, 10 * HOUR), row(2, 9 * HOUR, "assistant")]), [1, 2]);
  assert.deepEqual(ids([row(1, 9 * HOUR)]), [], "their own last message does not");
  assert.deepEqual(ids([row(1, 14 * HOUR, "assistant"), row(2, 9 * HOUR, "assistant")]), [2], "nor does a second hop");
  assert.deepEqual(ids([row(1, 17 * HOUR, "assistant")]), []);
  assert.deepEqual(chatBurstBefore([], stamp(0)), []);
  assert.equal(withinChatBurst(stamp(3 * HOUR), stamp(0)), true);
  assert.equal(withinChatBurst(stamp(3 * HOUR + MINUTE), stamp(0)), false);
  assert.equal(withinChatBurst("?", stamp(0)), null);
});
