// "What does the team think?" is answered from what the team recorded, and only that.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { runCaseConference } from "../dist/domain/brain/case-conference.js";
import { executeCoachReadTool } from "../dist/brain/read-tool-runtime.js";
import { COACH_READ_TOOL_CATALOG } from "../dist/brain/read-tools.js";
import { recordDecision } from "../dist/domain/brain/decision-service.js";
import { buildChatPrompt } from "../dist/prompt.js";
import { openInsightThread } from "../dist/repo/brain/insight-threads.js";
import { seatOpinions } from "../dist/repo/brain/seat-opinions.js";
import { teamStanding, teamStandingCore } from "../dist/repo/team-standing.js";
import { localDateISO } from "../dist/repo/shared.js";

const today = localDateISO();
const opinion = (domain, overrides = {}) => ({
  domain,
  recommendation: `Hold ${domain} steady.`,
  rationale: "The recent weeks support it.",
  evidence_keys: [`${domain}:evidence`],
  risks: ["Rushing back."],
  contraindications: [],
  uncertainties: ["How the knee feels on stairs."],
  expected_outcomes: [],
  autonomy_ceiling: "announce",
  ...overrides,
});
const decision = () => ({
  kind: "case_conference",
  domain: "training",
  summary: "Hold the lower body work this week.",
  rationale: "The knee is unresolved.",
  risk_class: "low",
  reversible: true,
  autonomy_tier: "announce",
  parallel_actions: [],
  resolved_conflicts: [],
  deferred: [],
  expectations: [],
  review_window: "Two weeks.",
  user_explanation: "Hold the lower body work this week.",
  revision: null,
});
const confer = (domains, answer, extra = {}) =>
  runCaseConference(
    "stub",
    { question: "Review the week and the right knee.", domains },
    {
      context: () => ({}),
      specialistRun: async (_agent, prompt, domain) => answer(domain, prompt),
      conductorRun: async () => decision(),
      ...extra,
    }
  );
const read = (tool, args = {}) => executeCoachReadTool({ tool, args }, { run_id: "team", op: "chat" });

test("with nothing on record it says so, seat by seat", () => {
  const standing = teamStanding(today);
  assert.equal(standing.last_review, null);
  assert.deepEqual(standing.opinions, []);
  assert.equal(standing.no_opinion_on_file.length, 6);
  assert.deepEqual(teamStandingCore(), { last_review: null, opinions_on_file: {}, open_questions: [] });
});

test("each seat's last words come back dated, and the seats that never spoke are named", async () => {
  await confer(["training", "recovery"], (domain) =>
    domain === "training"
      ? opinion(domain, { recommendation: "Keep split squats out until the right knee is quiet." })
      : opinion(domain)
  );
  const { data } = read("read_team_standing");
  assert.equal(data.last_review.on, today);
  assert.equal(data.last_review.asked, "Review the week and the right knee.");
  const strength = data.opinions.find((row) => row.seat === "Strength");
  assert.equal(strength.recommendation, "Keep split squats out until the right knee is quiet.");
  assert.equal(strength.on, today);
  assert.deepEqual(strength.unsure_about, ["How the knee feels on stairs."]);
  assert.ok(data.no_opinion_on_file.includes("food and the weight goal"));
  assert.ok(!data.no_opinion_on_file.includes("lifting"));
});

test("the next conference hands each seat its own last opinion, and records what it did with it", async () => {
  await confer(["training", "recovery"], (domain) => opinion(domain));
  const prompts = {};
  const second = await confer(
    ["training", "nutrition"],
    (domain, prompt) => {
      prompts[domain] = prompt;
      return opinion(
        domain,
        domain === "training" ? { on_prior: { stance: "change", reason: "Three clean sessions since." } } : {}
      );
    },
    {
      priorConference: () => null,
      conductorRun: async () => ({ ...decision(), user_explanation: "Ease back in this week." }),
    }
  );
  assert.match(prompts.training, new RegExp(`YOUR OWN LAST OPINION, ${today}: .*Hold training steady`));
  assert.doesNotMatch(prompts.training, /Hold recovery steady/, "never another seat's");
  assert.match(prompts.nutrition, /first opinion on record for your seat/);
  assert.deepEqual(second.opinions[0].on_prior, { stance: "change", reason: "Three clean sessions since." });
  // The seat the second conference did not ask keeps the opinion it gave in the first.
  const seats = Object.fromEntries(seatOpinions().opinions.map((row) => [row.domain, row]));
  assert.deepEqual(Object.keys(seats).sort(), ["nutrition", "recovery", "training"]);
  assert.equal(seats.training.on_prior.stance, "change");
});

test("chat always carries the pointer, small, and the rule that goes with it", async () => {
  await confer(["training", "endurance", "nutrition", "health", "recovery", "lifestyle"], (domain) => opinion(domain));
  for (let i = 0; i < 4; i++)
    openInsightThread({
      insight: repo.addInsight({
        kind: "connection",
        text: `Question ${i}: ${"your sleep and your easy runs ".repeat(6)}`,
      }),
      expectation: null,
      check: null,
    });
  assert.ok(Buffer.byteLength(JSON.stringify(teamStandingCore())) <= 700, "a pointer, not a copy");
  const prompt = buildChatPrompt([], "What does the team think about my knee?", undefined, { lane: "coach" });
  const data = JSON.parse(prompt.slice(prompt.lastIndexOf("\nDATA:\n") + 7));
  assert.equal(data.team_standing.opinions_on_file.training, today);
  assert.match(prompt, /say plainly that the team has not looked at it yet/);
  assert.match(prompt, /Never put words in a specialist's mouth/);
});

test("the decision ledger is paged: every row is reachable and each page fits", () => {
  const big = "A long reason that fills the row. ".repeat(60);
  for (let i = 0; i < 45; i++)
    recordDecision({
      effective_date: today,
      kind: "case_conference",
      domain: "training",
      summary: `Review ${i}`,
      rationale: big,
      source: "test",
      status: "observed",
      autonomy_tier: "observe",
      risk_class: "low",
      reversible: true,
      context: { note: big.slice(0, 1_500), n: i },
      action: { user_explanation: `Said ${i}`, detail: Array.from({ length: 40 }, () => big.slice(0, 400)) },
      specialist: { opinions: [opinion("training", { rationale: big })] },
    });
  const total = db.prepare(`SELECT COUNT(*) AS n FROM brain_decisions`).get().n;
  const seen = [];
  let before = null;
  for (let page = 0; page < 10; page++) {
    const result = read("read_decision_history", { limit: 50, before_id: before });
    assert.ok(
      Buffer.byteLength(JSON.stringify(result)) <= COACH_READ_TOOL_CATALOG.read_decision_history.max_response_bytes
    );
    seen.push(...result.data.decisions.map((row) => row.id));
    assert.equal(result.truncated, result.data.next_before_id != null);
    if (page === 0) {
      assert.ok(result.data.next_before_id, "45 full rows are more than one page");
      assert.equal(result.data.decisions[0].user_explanation, "Said 44", "a shed action keeps its words");
      assert.deepEqual(result.data.decisions[0].omitted, ["action"]);
    }
    before = result.data.next_before_id;
    if (!before) break;
  }
  assert.equal(before, null);
  assert.equal(seen.length, total);
  assert.equal(new Set(seen).size, total);
  assert.deepEqual(
    seen,
    [...seen].sort((a, b) => b - a)
  );
});
