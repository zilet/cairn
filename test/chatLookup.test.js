// The coach reading back its own chat (read_chat_history): what it finds, what it must not,
// and both ways a CLI reaches it. Every word, number and date here is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { executeCoachReadTool } from "../dist/brain/read-tool-runtime.js";
import { COACH_READ_TOOL_CATALOG, normalizeCoachReadToolRequest } from "../dist/brain/read-tools.js";
import { chatNativeReadContract } from "../dist/chat-reads.js";
import { chatReadPromptSuffix, newChatReadState, runQueuedChatTurn } from "../dist/chatTurns.js";
import { coachReadToolList } from "../dist/runChosen.js";
import { runWithTimeZone } from "../dist/tz.js";

const read = (args, before = Number.MAX_SAFE_INTEGER) =>
  executeCoachReadTool({ tool: "read_chat_history", args }, { run_id: "lookup", op: "chat", chat_before_id: before });
const say = (role, content, at, meta) => {
  const id = repo.addChatMessage(role, content, role === "assistant" ? "stub" : null, meta).id;
  if (at) db.prepare("UPDATE chat_messages SET created_at = ? WHERE id = ?").run(at, id);
  return id;
};
const exchange = (question, answer, at, meta) => {
  const user = say("user", question, at);
  return [user, say("assistant", answer, at, meta)];
};
const said = (result) => result.data.exchanges.map((e) => e.athlete);

test("words find the exchange, with both halves, in this conversation and in an archived one", () => {
  exchange(
    "My knee clicks on stairs",
    "Clicking without pain is fine. Keep the split squats shallow.",
    "2026-03-02 15:00:00"
  );
  repo.archiveChat();
  exchange("What shoes for the lake race?", "The lighter pair.", "2026-04-10 15:00:00");
  exchange("Knees feel good today", "Good. Hold the load one more week.", "2026-04-11 15:00:00");
  const hit = read({ query: "what did you say about my knee" });
  assert.equal(hit.data.found, true);
  assert.deepEqual(hit.data.looked_for.words, ["knee"]);
  assert.deepEqual(said(hit), ["Knees feel good today", "My knee clicks on stairs"]);
  assert.deepEqual(
    hit.data.exchanges.map((e) => e.conversation),
    ["this one", "an earlier one"]
  );
  assert.match(hit.data.exchanges[1].coach, /split squats shallow/);
  assert.match(hit.data.note, /what was said then/);
  assert.deepEqual(said(read({ query: "shallow" })), ["My knee clicks on stairs"], "a word only the coach used");
});

test("more of the words beats newer, and accents, case and plurals do not hide a hit", () => {
  exchange("Lake race pacing plan?", "Start slow.", "2026-02-01 12:00:00");
  exchange("Another race?", "Maybe.", "2026-05-01 12:00:00");
  assert.equal(said(read({ query: "pacing for the lake race" }))[0], "Lake race pacing plan?");
  exchange("ČAŠA soka posle treninga", "Može.", "2026-05-02 12:00:00");
  assert.equal(said(read({ query: "casa sokova soka" }))[0], "ČAŠA soka posle treninga");
  exchange("膝が少し痛い", "無理しないで。", "2026-05-03 12:00:00");
  assert.equal(said(read({ query: "痛い" }))[0], "膝が少し痛い");
  exchange("I held 100% there", "Fine_", "2026-05-04 12:00:00");
  assert.equal(read({ query: "10" }).data.found, false, "a number is only itself");
});

test("nothing found is said as that, with how far back the chat goes", () => {
  exchange("Hello", "Hi.", "2026-01-05 12:00:00");
  for (const args of [
    { query: "trampoline" },
    { query: "🙂" },
    { from_date: "2026-02-01", to_date: "2026-02-28" },
    { around_message_id: 999_999 },
  ]) {
    const miss = read(args);
    assert.equal(miss.data.found, false, JSON.stringify(args));
    assert.deepEqual(miss.data.exchanges, []);
    assert.match(miss.data.note, /[Nn]ever guess|Do not guess/);
  }
  assert.equal(read({ query: "trampoline" }).data.chat_begins, "2026-01-05");
  db.prepare("DELETE FROM chat_messages").run();
  assert.equal(read({ query: "hello" }).data.chat_begins, null);
});

test("dates are the person's own days, and an exchange over midnight stays whole", () => {
  // 03:30 UTC on the 10th is 22:30 on the 9th in New York and 12:30 on the 10th in Tokyo.
  exchange("Late thought about hills", "Sleep on it.", "2026-01-10 03:30:00");
  const user = say("user", "Just before midnight", "2026-01-12 04:59:00");
  say("assistant", "Just after midnight", "2026-01-12 05:01:00");
  assert.ok(user);
  const on = (zone, date) => runWithTimeZone(zone, () => read({ from_date: date, to_date: date }));
  assert.deepEqual(said(on("America/New_York", "2026-01-09")), ["Late thought about hills"]);
  assert.equal(on("America/New_York", "2026-01-09").data.exchanges[0].said_at, "2026-01-09 22:30");
  assert.equal(on("America/New_York", "2026-01-09").data.exchanges[0].weekday, "Friday", "their day, not UTC's");
  assert.equal(on("America/New_York", "2026-01-10").data.found, false);
  assert.deepEqual(said(on("Asia/Tokyo", "2026-01-10")), ["Late thought about hills"]);
  const eve = on("America/New_York", "2026-01-11");
  assert.equal(eve.data.exchanges[0].coach, "Just after midnight");
  assert.equal(on("America/New_York", "2026-01-12").data.found, false, "it belongs to the day it began");
  assert.deepEqual(said(runWithTimeZone("UTC", () => read({ query: "hills", from_date: "2026-01-10" }))), [
    "Late thought about hills",
  ]);
});

test("a day read by date leaves the logging out and says so; words still find it", () => {
  const LOGGED = { routing: { lane: "capture" }, applied: [{ type: "log_food", result: { id: 1 } }] };
  exchange("Soup and bread", "Logged.", "2026-03-05 17:00:00", LOGGED);
  exchange("Should I rest tomorrow?", "Easy, not rest.", "2026-03-05 18:00:00");
  const day = runWithTimeZone("UTC", () => read({ from_date: "2026-03-05", to_date: "2026-03-05" }));
  assert.deepEqual(said(day), ["Should I rest tomorrow?"]);
  assert.equal(day.data.only_logging, 1);
  assert.deepEqual(said(read({ query: "soup" })), ["Soup and bread"]);
});

test("the answer is bounded: count, passage and bytes, with the word in the passage", () => {
  const long = `${"warm up first, then settle. ".repeat(80)}The ankle is the thing to watch. ${"cool down after. ".repeat(80)}`;
  for (let i = 0; i < 20; i++)
    exchange(`Ankle question ${i}`, long, `2026-03-${String(i + 1).padStart(2, "0")} 12:00:00`);
  const some = read({ query: "ankle" });
  assert.equal(some.data.exchanges.length, 6);
  assert.equal(some.data.more_not_shown, 14);
  assert.equal(some.truncated, true);
  assert.equal(said(some)[0], "Ankle question 19");
  const watch = read({ query: "thing to watch" }).data.exchanges[0].coach;
  assert.match(watch, /ankle is the thing to watch/i);
  assert.ok(watch.length <= 710, String(watch.length));
  const cap = COACH_READ_TOOL_CATALOG.read_chat_history.max_response_bytes;
  for (const args of [{ query: "ankle", limit: 12 }, { limit: 12 }])
    assert.ok(Buffer.byteLength(JSON.stringify(read(args))) <= cap);
});

test("a message is opened at length by its number, whatever its size or script", () => {
  exchange("Before", "Before too", "2026-03-01 12:00:00");
  const [paste] = exchange(`Start. ${"plain filler ".repeat(300)}`, "Read it.", "2026-03-02 12:00:00");
  const [wide] = exchange("歩".repeat(9_000), "Read it.", "2026-03-03 12:00:00");
  const opened = read({ around_message_id: paste });
  assert.equal(opened.data.exchanges.length, 3);
  assert.equal(opened.data.exchanges[1].athlete.length, `Start. ${"plain filler ".repeat(300)}`.length);
  const big = read({ around_message_id: wide });
  assert.ok(Buffer.byteLength(JSON.stringify(big)) <= COACH_READ_TOOL_CATALOG.read_chat_history.max_response_bytes);
  assert.ok(big.data.exchanges.at(-1).athlete.length > 700);
  assert.equal(read({ around_message_id: paste }, paste).data.found, false);
});

test("it holds chat words only: no image path, no stored meta, and nothing said after the question", () => {
  const user = say("user", "(photo) of the ridge", null, { image: "/api/chat-images/invented.jpg", secret: "meta" });
  say("assistant", "A ridge.", null, { agent_attempts: [{ agent: "private" }] });
  db.prepare("UPDATE chat_messages SET meta = 'not json' WHERE role = 'assistant'").run();
  const question = say("user", "What was the ridge?");
  say("user", "And the ridge tomorrow?");
  const result = read({ query: "ridge" }, question);
  assert.deepEqual(
    result.data.exchanges.map((e) => e.message_id),
    [user]
  );
  assert.match(said(result)[0], /\[photo attached\]/);
  assert.doesNotMatch(JSON.stringify(result), /invented|secret|private|image_path/);
});

test("answers sent out of turn stay with their own questions", () => {
  const one = say("user", "First about cadence");
  const two = say("user", "Second about creatine");
  const answers = [say("assistant", "Cadence answer"), say("assistant", "Creatine answer")];
  for (const [i, id] of [one, two].entries()) {
    const turn = repo.createChatTurn({ message: "x", user_message_id: id });
    repo.finishChatTurn(turn.id, { reply: "x", chosen_agent: "stub", assistant_message_id: answers[i], meta: {} });
  }
  assert.equal(read({ query: "first" }).data.exchanges[0].coach, "Cadence answer");
  assert.equal(read({ query: "second" }).data.exchanges[0].coach, "Creatine answer");
});

test("bad arguments are refused, and the ledger never keeps the words", () => {
  const ask = (args) => normalizeCoachReadToolRequest({ tool: "read_chat_history", args });
  for (const args of [
    { query: 7 },
    { limit: 0 },
    { limit: 13 },
    { from_date: "last week" },
    { from_date: "2026-03-02", to_date: "2026-03-01" },
    { around_message_id: "12" },
  ])
    assert.equal(ask(args), null, JSON.stringify(args));
  assert.deepEqual(ask({ query: "  " }).args, {
    query: null,
    from_date: null,
    to_date: null,
    around_message_id: null,
    limit: 6,
  });
  read({ query: "embarrassing subject" });
  const kept = db.prepare("SELECT * FROM brain_tool_calls WHERE run_id = 'lookup'").all();
  assert.doesNotMatch(JSON.stringify(kept), /embarrassing/);
});

test("only a chat turn has it: no other job is offered it or may call it, nor is the capture lane", () => {
  assert.throws(
    () => executeCoachReadTool({ tool: "read_chat_history", args: {} }, { run_id: "job", op: "day_read" }),
    (error) => error.code === "invalid_request"
  );
  const named = (text) => text.includes("read_chat_history");
  assert.equal(
    coachReadToolList().some((tool) => tool.name === "read_chat_history"),
    false
  );
  const state = newChatReadState();
  assert.ok(named(chatReadPromptSuffix(state, false, "lean", "coach")));
  assert.ok(named(chatReadPromptSuffix(state, false, "full", "coach")));
  assert.ok(named(chatNativeReadContract()));
  assert.ok(!named(chatReadPromptSuffix(state, false, "full", "capture")));
  // A filing turn keeps the reads that file ("same lunch as Monday"), not the whole catalogue.
  const filing = chatReadPromptSuffix(state, false, "full", "capture", true);
  for (const tool of ["read_nutrition_window", "read_training_window", "read_exercise_history", "read_activity_detail"])
    assert.ok(filing.includes(`"name":"${tool}"`), tool);
  for (const tool of ["read_marker_history", "read_decision_history", "read_chat_history"])
    assert.ok(!filing.includes(`"name":"${tool}"`), tool);
  assert.ok(filing.length < 5_000, `${filing.length}`);
});

// ---------- whole turns, both transports ----------
const QUESTION = "What did you say about my knee last week?";
function ask() {
  exchange("My knee aches after hills", "Two easy weeks, then try the hill again.", "2026-03-02 15:00:00");
  for (let i = 0; i < 12; i++) exchange(`Filler ${i}`, "Fine.");
  const user = repo.addChatMessage("user", QUESTION);
  return repo.createChatTurn({ message: QUESTION, user_message_id: user.id, agent: "stub" });
}
const metaOf = (turn) => repo.getChatMessage(repo.getChatTurn(turn.id).assistant_message_id).meta;
const REPLY = "===CAIRN_REPLY===\nTwo easy weeks, I said.";

test("prompt loop: the question is not its own answer, and the old exchange comes back", async () => {
  const turn = ask();
  const prompts = [];
  const fake = async (_name, prompt, opts) => {
    prompts.push([prompt, opts.stablePrefix]);
    const raw =
      prompts.length === 1
        ? JSON.stringify({ kind: "coach_read", requests: [{ tool: "read_chat_history", args: { query: "knee" } }] })
        : REPLY;
    return { code: 0, raw, stderr: "" };
  };
  await runQueuedChatTurn(turn.id, {
    runAgent: fake,
    supportsStream: () => false,
    resolveReadTransport: () => ({ transport: "prompt_loop" }),
  });
  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[0][0], /Two easy weeks, then/, "not in the window");
  const results = prompts[1][0].slice(prompts[1][0].indexOf("VERIFIED COACH READ RESULTS"));
  assert.match(results, /Two easy weeks, then try the hill again/);
  assert.doesNotMatch(results, /last week\?/);
  assert.equal(prompts[0][1], prompts[1][1], "the results travel after the cached prefix");
  assert.deepEqual(
    metaOf(turn).reads.calls.map((c) => [c.tool, c.ok]),
    [["read_chat_history", true]]
  );
});

test("native: a real client finds it through the turn's own listener, in the person's zone", async (t) => {
  const turn = ask();
  db.prepare("UPDATE chat_turns SET tz = 'Asia/Tokyo' WHERE id = ?").run(turn.id);
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  let found;
  const fake = async (_name, _prompt, opts) => {
    const client = new Client({ name: "fake-cli", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(opts.mcpConfigArgs[0])));
    const out = await client.callTool({ name: "read_chat_history", arguments: { query: "knee", limit: null } });
    found = JSON.parse(out.content[0].text);
    await client.close();
    return { code: 0, raw: REPLY, stderr: "" };
  };
  await runQueuedChatTurn(turn.id, {
    runAgent: fake,
    supportsStream: () => false,
    resolveReadTransport: () => ({
      transport: "native_mcp",
      spec: { transport: "native_mcp", attach_args: ["{mcp_url}", "{allowed_tools}"] },
    }),
  });
  if (!found) return t.skip("this sandbox denies listen(2)");
  assert.equal(found.data.exchanges.length, 1);
  assert.equal(found.data.exchanges[0].said_at, "2026-03-03 00:00");
  assert.match(found.data.exchanges[0].coach, /Two easy weeks, then/);
  assert.equal(metaOf(turn).reads.transport, "native_mcp");
});
