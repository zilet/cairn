// Token accounting: one normalized usage across providers (src/agents.ts USAGE_SHAPES),
// where null means the provider did not say, and the columns and roll-ups it lands in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  addAgentUsage,
  extractAgentUsage,
  runAgentStreaming,
  runAgentWithFallback,
  setAgentRunSink,
  usageOfThrownRun,
} from "../dist/agents.js";
import { chatPromptSizes, composeChatAttemptPrompt } from "../dist/chatTurns.js";
import { buildChatPromptParts } from "../dist/prompt.js";

const usage = (fields = {}) => ({
  model: null,
  input_tokens: null,
  cache_read_tokens: null,
  cache_write_tokens: null,
  output_tokens: null,
  reasoning_tokens: null,
  api_equivalent_cost_usd: null,
  ...fields,
});
const lines = (...events) => events.map((event) => JSON.stringify(event)).join("\n");

const CLAUDE_RESULT = {
  type: "result",
  subtype: "success",
  total_cost_usd: 0.0142,
  usage: { input_tokens: 2, cache_creation_input_tokens: 49_910, cache_read_input_tokens: 22_454, output_tokens: 310 },
};

test("claude: the cache figures and the cost come from the closing result", () => {
  const out = extractAgentUsage(lines({ type: "system", subtype: "init", model: "claude-opus-4-1" }, CLAUDE_RESULT));
  assert.deepEqual(
    out,
    usage({
      model: "claude-opus-4-1",
      input_tokens: 2,
      cache_write_tokens: 49_910,
      cache_read_tokens: 22_454,
      output_tokens: 310,
      api_equivalent_cost_usd: 0.0142,
    })
  );
});

test("the closing report wins over an earlier partial event, and a partial stands in only when nothing closed", () => {
  const start = {
    type: "message_start",
    message: { model: "claude-opus-4-1", usage: { input_tokens: 9, output_tokens: 1 } },
  };
  const delta = { type: "message_delta", usage: { output_tokens: 44 } };
  assert.equal(extractAgentUsage(lines(start, delta, CLAUDE_RESULT)).output_tokens, 310);
  assert.equal(extractAgentUsage(lines(start, delta, CLAUDE_RESULT)).input_tokens, 2);
  // A partial's running total only grows, so the latest one stands.
  assert.deepEqual(
    extractAgentUsage(lines(start, delta)),
    usage({ model: "claude-opus-4-1", input_tokens: 9, output_tokens: 44, usage_partial: true })
  );
});

test("agy and codex count cached tokens inside their input, so they come off it and never go negative", () => {
  const agy = (figures) =>
    extractAgentUsage(lines({ event: "result", result: { status: "SUCCESS", response: "ok", usage: figures } }));
  assert.deepEqual(
    agy({ input_tokens: 1000, cache_read_tokens: 400, output_tokens: 20, thinking_tokens: 7 }),
    usage({ input_tokens: 600, cache_read_tokens: 400, output_tokens: 20, reasoning_tokens: 7 })
  );
  assert.equal(agy({ input_tokens: 10, cache_read_tokens: 400 }).input_tokens, 0);
  assert.deepEqual(
    extractAgentUsage(
      lines({
        type: "turn.completed",
        usage: { input_tokens: 900, cached_input_tokens: 512, output_tokens: 30, reasoning_output_tokens: 12 },
      })
    ),
    usage({ input_tokens: 388, cache_read_tokens: 512, output_tokens: 30, reasoning_tokens: 12 })
  );
});

test("a figure the provider left out, or sent as null, stays null and never zero", () => {
  const out = extractAgentUsage(
    lines({ type: "result", subtype: "success", usage: { input_tokens: 5, output_tokens: null, novel_tokens: 9 } })
  );
  assert.deepEqual(out, usage({ input_tokens: 5 }));
  assert.deepEqual(addAgentUsage(out, null), usage({ input_tokens: 5 }));
  assert.deepEqual(
    addAgentUsage({ input_tokens: 5 }, { input_tokens: 2, api_equivalent_cost_usd: 0.5 }),
    usage({ input_tokens: 7, api_equivalent_cost_usd: 0.5 })
  );
});

const row = (fields) =>
  repo.recordAgentRun({
    op: "chat",
    agent: "claude",
    ok: true,
    parsed: true,
    latency_ms: 10,
    tried_json: false,
    status: "ok",
    ...fields,
  });

test("the columns round-trip, and the parts keep sizes only", () => {
  row({
    lane: "coach",
    input_tokens: 2,
    cache_read_tokens: 22_454,
    cache_write_tokens: 49_910,
    reasoning_tokens: null,
    api_equivalent_cost_usd: 0.0102,
    prompt_bytes: 150_000,
    prompt_parts: { prefix: 45_000, data: 85_000, photo: 0, history: "what they said", note: 4 },
  });
  const saved = db.prepare("SELECT * FROM agent_runs ORDER BY id DESC LIMIT 1").get();
  assert.equal(saved.cache_read_tokens, 22_454);
  assert.equal(saved.cache_write_tokens, 49_910);
  assert.equal(saved.reasoning_tokens, null);
  assert.equal(saved.ttft_ms, null, "not reported is not zero");
  assert.equal(saved.api_equivalent_cost_usd, 0.0102);
  assert.deepEqual(JSON.parse(saved.prompt_parts_json), { prefix: 45_000, data: 85_000, photo: 0 });
});

test("the stats say what was sent, how much came from the cache, and a chat prompt's shape", () => {
  row({
    lane: "coach",
    input_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 1000,
    prompt_bytes: 4000,
    prompt_parts: { data: 3000 },
  });
  row({
    lane: "coach",
    input_tokens: 0,
    cache_read_tokens: 600,
    cache_write_tokens: 400,
    prompt_bytes: 4000,
    prompt_parts: { data: 3000 },
  });
  row({ op: "insight", agent: "antigravity", input_tokens: 700, prompt_bytes: 2000 });
  const stats = repo.getAgentStats();
  const claude = stats.by_agent.find((a) => a.agent === "claude");
  assert.equal(claude.tokens_sent, 2000);
  assert.equal(claude.tokens_cached_share, 0.3);
  assert.equal(claude.p50_prompt_bytes, 4000);
  const agy = stats.by_op.find((o) => o.op === "insight");
  assert.equal(agy.tokens_sent, 700);
  assert.equal(agy.tokens_cached_share, null, "no cache report is not a zero share");
  assert.deepEqual(stats.typical_coach_turn, { turns: 2, p50_tokens_sent: 1000, tokens_cached_share: 0.3 });
  assert.deepEqual(stats.chat_prompt_parts, [
    {
      lane: "coach",
      runs: 2,
      p50_bytes: { prefix: null, reads_contract: null, standing: null, state: null, history: null, data: 3000 },
    },
  ]);
  assert.equal(stats.recent[0].tokens_sent, 700);
});

test("an op outside chat records its prompt's bytes", async () => {
  const seen = [];
  setAgentRunSink((run) => seen.push(run));
  try {
    await runAgentWithFallback(["stub"], "Return JSON — é", { op: "coach" });
  } finally {
    setAgentRunSink(null);
  }
  assert.equal(seen[0].prompt_bytes, Buffer.byteLength("Return JSON — é"));
});

test("a chat prompt's parts add up to its bytes, on every lane and transport", () => {
  const history = [{ role: "user", content: "Did I sleep — well?" }];
  for (const options of [{ lane: "coach" }, { lane: "deep", context: "full" }, { lane: "capture" }]) {
    const parts = buildChatPromptParts(history, "How is my week?", undefined, options);
    for (const [native, suffix] of [
      [true, ""],
      [false, "\n\nREADS"],
    ]) {
      const { photo, ...sizes } = chatPromptSizes(parts, native, suffix);
      const total = Object.values(sizes).reduce((sum, n) => sum + n, 0);
      assert.equal(total, Buffer.byteLength(composeChatAttemptPrompt(parts, native, suffix)), JSON.stringify(options));
      assert.equal(photo, 0);
      assert.ok(sizes.data > 0 && sizes.history > 0);
    }
  }
});

// Two model rounds as claude streams them, the second cut off before it finished.
const event = (body) => ({ type: "stream_event", event: body });
const FIRST_ROUND = [
  { type: "system", subtype: "init", model: "claude-opus-4-1" },
  event({
    type: "message_start",
    message: {
      usage: {
        input_tokens: 2,
        cache_creation_input_tokens: 20_964,
        cache_read_input_tokens: 28_289,
        output_tokens: 3,
      },
    },
  }),
  event({
    type: "message_delta",
    usage: {
      input_tokens: 2,
      cache_creation_input_tokens: 20_964,
      cache_read_input_tokens: 28_289,
      output_tokens: 149,
    },
  }),
  event({ type: "message_stop" }),
];
const SECOND_START = event({
  type: "message_start",
  message: {
    usage: { input_tokens: 2, cache_creation_input_tokens: 248, cache_read_input_tokens: 49_253, output_tokens: 8 },
  },
});
const CUT = usage({
  model: "claude-opus-4-1",
  input_tokens: 4,
  cache_write_tokens: 21_212,
  cache_read_tokens: 77_542,
  output_tokens: 157,
  usage_partial: true,
});

test("a run cut off before its closing report adds up the rounds it began, and says it is partial", () => {
  assert.deepEqual(extractAgentUsage(lines(...FIRST_ROUND, SECOND_START)), CUT);
  const closed = extractAgentUsage(lines(...FIRST_ROUND, SECOND_START, CLAUDE_RESULT));
  assert.equal(closed.cache_read_tokens, 22_454, "the closing report stands alone");
  assert.equal("usage_partial" in closed, false);
  assert.equal(addAgentUsage(closed, CUT).usage_partial, true, "a sum with a partial in it is partial");
});

test("a run Cairn times out keeps what it had used, on the row too", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-cut-"));
  const cli = path.join(dir, "cli.cjs");
  fs.writeFileSync(
    cli,
    `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(`${lines(...FIRST_ROUND, SECOND_START)}\n`)}); setInterval(() => {}, 1000);\n`,
    { mode: 0o755 }
  );
  const before = process.env.AGENTS_CONFIG;
  process.env.AGENTS_CONFIG = path.join(dir, "agents.json");
  fs.writeFileSync(
    process.env.AGENTS_CONFIG,
    JSON.stringify({
      slow: {
        command: cli,
        args: ["{prompt}"],
        input: "arg",
        env_required: [],
        stream: { format: "claude", args: ["{prompt}"] },
      },
    })
  );
  const seen = [];
  setAgentRunSink((run) => seen.push(run));
  try {
    const thrown = await runAgentStreaming("slow", "hi", { timeoutMs: 1500, onDelta: () => {} }).catch((e) => e);
    assert.match(thrown.message, /timed out/);
    assert.deepEqual(usageOfThrownRun(thrown), CUT);
    await runAgentWithFallback(["slow"], "hi", { op: "coach", timeoutMs: 1500 }).catch(() => {});
    assert.equal(seen[0].status, "timeout");
    assert.equal(seen[0].cache_read_tokens, 77_542);
    assert.equal(seen[0].usage_partial, true);
  } finally {
    setAgentRunSink(null);
    process.env.AGENTS_CONFIG = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(usageOfThrownRun(new Error("failed to launch")), usage());
});

test("a partial figure is stored and shown as one", () => {
  row({ lane: "coach", status: "timeout", ok: false, input_tokens: 4, cache_read_tokens: 6, usage_partial: true });
  row({ lane: "coach", input_tokens: 4 });
  const stats = repo.getAgentStats();
  assert.deepEqual(
    stats.recent.map((r) => r.usage_partial),
    [false, true]
  );
  assert.equal(stats.by_agent[0].tokens_partial, true, "a total holding a partial is a floor");
  assert.equal(stats.by_op[0].tokens_partial, true);
});

test("a typical turn is the whole turn: its failed, escalated and re-launched runs count toward it", () => {
  const run = (chat_turn_id, status, sent, extra = {}) =>
    row({ lane: "coach", status, ok: status === "ok", chat_turn_id, input_tokens: sent, ...extra });
  run(1, "timeout", 100);
  run(1, "reading_data", 100);
  run(1, "ok", 100);
  run(2, "ok", 500);
  run(3, "escalated", 40, { lane: "capture" });
  run(3, "ok", 260);
  run(4, "timeout", 9000);
  const { turns, p50_tokens_sent } = repo.getAgentStats().typical_coach_turn;
  assert.equal(turns, 3, "a turn nobody answered is not a typical one");
  assert.equal(p50_tokens_sent, 300);
});
