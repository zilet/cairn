// Token accounting: one normalized usage across providers (src/agents.ts USAGE_SHAPES),
// where null means the provider did not say, and the columns and roll-ups it lands in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { addAgentUsage, extractAgentUsage, runAgentWithFallback, setAgentRunSink } from "../dist/agents.js";
import { chatPromptSizes, composeChatAttemptPrompt } from "../dist/chatTurns.js";
import { buildChatPromptParts } from "../dist/prompt.js";

const usage = (fields = {}) => ({
  model: null,
  input_tokens: null,
  cache_read_tokens: null,
  cache_write_tokens: null,
  output_tokens: null,
  reasoning_tokens: null,
  cost_usd: null,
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
      cost_usd: 0.0142,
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
    usage({ model: "claude-opus-4-1", input_tokens: 9, output_tokens: 44 })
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
    addAgentUsage({ input_tokens: 5 }, { input_tokens: 2, cost_usd: 0.5 }),
    usage({ input_tokens: 7, cost_usd: 0.5 })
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
    cost_usd: 0.0102,
    prompt_bytes: 150_000,
    prompt_parts: { prefix: 45_000, data: 85_000, photo: 0, history: "what they said", note: 4 },
  });
  const saved = db.prepare("SELECT * FROM agent_runs ORDER BY id DESC LIMIT 1").get();
  assert.equal(saved.cache_read_tokens, 22_454);
  assert.equal(saved.cache_write_tokens, 49_910);
  assert.equal(saved.reasoning_tokens, null);
  assert.equal(saved.ttft_ms, null, "not reported is not zero");
  assert.equal(saved.cost_usd, 0.0102);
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
      p50_bytes: { prefix: null, reads_contract: null, state: null, history: null, data: 3000 },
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
