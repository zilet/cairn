// A connection the team noticed is a question it holds: opened with what would settle it,
// followed instead of re-hunted, and closed quietly. And it is only ever a notebook entry.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { db, repo } from "./_seed.js";
import { generateInsight } from "../dist/coachOps.js";
import { executeBrainReviewAction } from "../dist/agentJobs.js";
import { isInsightResult } from "../dist/agent-contracts.js";
import { buildInsightPrompt } from "../dist/prompt/day.js";
import { holdInsight, pickThreadToFollow, renderOpenThreads } from "../dist/domain/brain/insight-threads.js";
import {
  closeInsightThread,
  followInsightThread,
  getInsightThread,
  listInsightThreads,
  MAX_OPEN_THREADS,
  openInsightThread,
  settleInsightThreads,
} from "../dist/repo/brain/insight-threads.js";
import { insertBrainEvaluation } from "../dist/repo/brain-evaluations.js";
import { awaitingBrainDecisions, getBrainDecision } from "../dist/repo/brain-decisions.js";
import { brainChangesRead } from "../dist/domain/brain/changes-feed.js";
import { whatWorksForYou } from "../dist/repo/reaction-model.js";
import { teamWeekRead } from "../dist/repo/team-week.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";

const today = localDateISO();
const ago = (days) => addDaysISO(today, -days);
const HRV_KEY = "endurance.mileage~recovery.hrv:opposite";

const insightRow = (text, overrides = {}) =>
  repo.addInsight({
    kind: "connection",
    text,
    rationale: "Your recent weeks show it.",
    intent_key: null,
    ...overrides,
  });

const hrvCheck = (start, end) => ({
  metric_key: "recovery_hrv_delta",
  subject_key: null,
  direction: "increase",
  baseline: null,
  target: {},
  window_start: start,
  window_end: end,
  minimum_data: { nights: 6 },
  confounder_policy: "exclude_context_events",
  confidence: "tentative",
  evaluator: "recovery_delta",
  evaluator_version: "agent-prediction-v2",
});

const hold = (text, opts = {}) =>
  openInsightThread({
    insight: insightRow(text, { intent_key: opts.key ?? null }),
    expectation: opts.expectation ?? null,
    check: opts.expectation ? "overnight HRV climbs" : null,
    asOf: opts.asOf ?? today,
  });

const answer = (thread, verdict) =>
  insertBrainEvaluation({
    expectation_id: thread.expectation.id,
    verdict,
    actual: { delta: verdict === "aligned" ? 6 : -4 },
    evidence_keys: ["daily_metrics:x"],
    confounders: [],
    explanation: "Read from the nights in the window.",
    evaluator_version: "test",
  });

let agentN = 0;
async function withAnswer(payload, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-threads-"));
  const seen = path.join(dir, "prompt.txt");
  const name = `threads-${++agentN}`;
  const config = path.join(dir, "agents.json");
  fs.writeFileSync(path.join(dir, "answer.json"), JSON.stringify(payload));
  fs.writeFileSync(
    config,
    JSON.stringify({
      [name]: {
        command: "sh",
        args: ["-c", `cat >> '${seen}'; cat '${path.join(dir, "answer.json")}'`],
        input: "stdin",
        description: "threads test double",
        env_required: [],
        capabilities: { model: false, reasoning: [], execution_profile_noop: true },
      },
    })
  );
  const previous = process.env.AGENTS_CONFIG;
  process.env.AGENTS_CONFIG = config;
  try {
    return await run(name, () => (fs.existsSync(seen) ? fs.readFileSync(seen, "utf8") : ""));
  } finally {
    if (previous === undefined) delete process.env.AGENTS_CONFIG;
    else process.env.AGENTS_CONFIG = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test.beforeEach(() => {
  repo.setSettings({ enrich_enabled: false });
});

test("a new connection opens a thread, with a check only when this record can settle it", async () => {
  for (let offset = 27; offset >= 0; offset--)
    db.prepare(`INSERT INTO daily_metrics (source, date, hrv_ms, sleep_min) VALUES ('test', ?, 58, 420)`).run(
      ago(offset)
    );
  const payload = {
    found: true,
    connection: { a: { facet: "endurance.mileage", direction: "up" }, b: { facet: "recovery.hrv", direction: "down" } },
    text: "Your HRV has slipped in the weeks your running climbed.",
    rationale: "The bigger running weeks are the lower ones.",
    next_step: null,
    check: {
      metric_key: "recovery_hrv_delta",
      direction: "increase",
      target: { value: 3 },
      window_end: addDaysISO(today, 21),
    },
    thread: null,
  };
  await withAnswer(payload, async (agent, prompt) => {
    const out = await generateInsight(agent, "connection");
    assert.equal(out.ok, true);
    assert.match(prompt(), /MEASURABLE HERE:/);
    assert.match(prompt(), /- recovery_hrv_delta: /);
  });
  const [thread] = listInsightThreads({ state: "open" });
  assert.equal(thread.noticed, payload.text);
  assert.equal(thread.expectation.metric_key, "recovery_hrv_delta");
  assert.match(thread.check, /overnight HRV/);
  const row = getBrainDecision(thread.id);
  assert.equal(row.kind, "observation");
  assert.equal(row.status, "observed");
  assert.equal(row.autonomy_tier, "observe");

  // The same territory is not opened twice.
  assert.equal(
    openInsightThread({
      insight: insightRow("HRV down, miles up.", { intent_key: HRV_KEY }),
      expectation: null,
      check: null,
    }),
    null
  );
});

test("a mistyped check costs the check, never the connection", () => {
  const p = { found: true, text: "Something real.", check: { metric_key: "vibes" }, thread: "none" };
  assert.equal(isInsightResult(p), true);
});

test("a signal follows the open question, and 'it did not hold' closes it without a word", async () => {
  const thread = hold("Short nights and slower easy runs look linked.", { asOf: ago(6) });
  const payload = {
    found: false,
    thread: {
      id: thread.id,
      finding: "not_supported",
      reason: "The last three easy runs were quicker after short nights.",
    },
  };
  const before = db.prepare(`SELECT COUNT(*) AS n FROM insights`).get().n;
  await withAnswer(payload, async (agent, prompt) => {
    const review = await executeBrainReviewAction(
      { event: { kind: "recovery_metrics_changed", domain: "recovery" } },
      agent
    );
    assert.equal(review.action, "thread_follow");
    assert.equal(review.thread_id, thread.id);
    assert.match(prompt(), new RegExp(`THIS PASS IS FOR THREAD #${thread.id}\\.`));
    assert.match(prompt(), /Short nights and slower easy runs look linked/);
  });
  const closed = getInsightThread(thread.id);
  assert.equal(closed.state, "closed");
  assert.equal(closed.closed_reason, "refuted");
  assert.match(closed.follow_ups[0].note, /quicker after short nights/);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM insights`).get().n, before, "nothing new was said");
});

test("an answer worth telling is told on the same territory, and does not open another thread", async () => {
  const thread = hold("Your HRV slips when your running climbs.", { key: HRV_KEY, asOf: ago(9) });
  const payload = {
    found: true,
    connection: { a: { facet: "endurance.mileage", direction: "up" }, b: { facet: "recovery.hrv", direction: "down" } },
    text: "Two easier running weeks in, your overnight recovery has come back up, so the link looks real.",
    rationale: "It rose in both lighter weeks.",
    thread: { id: thread.id, finding: "supported", reason: "It rose in both lighter weeks." },
  };
  await withAnswer(payload, async (agent) => {
    const out = await generateInsight(agent, "connection", undefined, { followThread: thread.id });
    assert.equal(out.ok, true, "its own territory is not a repeat");
    assert.equal(out.insight.intent_key, HRV_KEY);
  });
  assert.equal(getInsightThread(thread.id).closed_reason, "supported");
  assert.equal(listInsightThreads({ state: "open" }).length, 0);
});

test("the measurement outranks the words", () => {
  const running = hold("HRV follows your running.", {
    expectation: hrvCheck(ago(5), addDaysISO(today, 16)),
    asOf: ago(5),
  });
  const noted = followInsightThread(running.id, { finding: "supported", note: "Looks like it already." });
  assert.equal(noted.state, "open", "its own window is still running");
  assert.equal(noted.follow_ups.length, 1);

  answer(running, "not_aligned");
  assert.match(
    renderOpenThreads([getInsightThread(running.id)])[0],
    /ANSWERED: the measurement did not come out as expected/
  );
  const closed = followInsightThread(running.id, { finding: "supported", note: "I still think so." });
  assert.equal(closed.closed_reason, "refuted");
  assert.equal(closed.follow_ups.at(-1).finding, "not_supported");
});

test("threads are bounded and finish by themselves", () => {
  const first = hold("Unmeasured question zero.", { asOf: ago(20) });
  for (let i = 1; i < MAX_OPEN_THREADS; i++) assert.ok(hold(`Unmeasured question number ${i}.`, { asOf: ago(10) }));
  const extra = hold("One question more than there is room for.");
  assert.ok(extra);
  assert.equal(listInsightThreads({ state: "open" }).length, MAX_OPEN_THREADS);
  assert.equal(getInsightThread(first.id).closed_reason, "made_room", "the oldest unmeasured one makes room");

  // Waved off by the athlete; then stale.
  repo.updateInsight(extra.insight_id, { feedback: "down" });
  settleInsightThreads(today);
  assert.equal(getInsightThread(extra.id).closed_reason, "waved_off");
  assert.equal(settleInsightThreads(addDaysISO(today, 40)).length, 0);
  assert.ok(listInsightThreads({ state: "closed" }).some((thread) => thread.closed_reason === "stale"));
});

test("which thread is looked at: an untold answer, then what just moved, then the oldest look", () => {
  const plain = hold("An older question.", { asOf: ago(12) });
  const measured = hold("HRV follows your running.", {
    expectation: hrvCheck(ago(8), addDaysISO(today, 13)),
    asOf: ago(8),
  });
  assert.equal(pickThreadToFollow({ domain: "training" }).id, plain.id);
  assert.equal(pickThreadToFollow({ domain: "recovery" }).id, measured.id);
  followInsightThread(measured.id, { finding: "unclear", note: "Too early." });
  assert.equal(pickThreadToFollow({ domain: "recovery" }).id, plain.id, "a thread looked at today rests");
  answer(measured, "aligned");
  assert.equal(pickThreadToFollow({ domain: "training" }).id, measured.id);
  closeInsightThread(plain.id, "stale");
  closeInsightThread(measured.id, "supported");
  assert.equal(pickThreadToFollow(), null);
});

test("an observation is never a change: nothing waits, lands, teaches or moves because of it", () => {
  repo.savePlanDay(1, "Push", "Chest", [
    { exercise: "Barbell Bench Press", sets: 3, rep_low: 6, rep_high: 8, target_weight: 135 },
  ]);
  const plan = JSON.stringify(repo.getPlan());
  const week = teamWeekRead({ asOf: today, drainBacklog: false });
  const works = JSON.stringify(whatWorksForYou());
  const thread = hold("HRV follows your running.", { expectation: hrvCheck(ago(25), ago(1)), asOf: ago(25) });
  answer(thread, "aligned");
  settleInsightThreads(today);
  assert.equal(awaitingBrainDecisions().length, 0);
  assert.equal(JSON.stringify(brainChangesRead({})).includes("HRV follows"), false);
  const after = teamWeekRead({ asOf: today, drainBacklog: false });
  assert.deepEqual(after.landed, week.landed);
  assert.deepEqual(after.did, week.did);
  assert.equal(JSON.stringify(whatWorksForYou()), works);
  assert.equal(JSON.stringify(repo.getPlan()), plan);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM plan_proposals`).get().n, 0);
  assert.equal(getBrainDecision(thread.id).status, "observed");
});

test("the prompt holds the open threads and stays bounded", () => {
  for (let i = 0; i < MAX_OPEN_THREADS; i++)
    hold(`A question worth holding number ${i}, ${"with words ".repeat(30)}`, { asOf: ago(9) });
  const threads = listInsightThreads({ state: "open" });
  const open = renderOpenThreads(threads);
  assert.equal(open.length, MAX_OPEN_THREADS);
  const block = open.join("\n");
  assert.ok(Buffer.byteLength(block) < 4_000, `${Buffer.byteLength(block)} bytes`);
  const prompt = buildInsightPrompt(undefined, [], [], [], { open, follow: null, measurable: "" });
  assert.match(prompt, /OPEN THREADS \(what you noticed before and are still holding\)/);
  assert.match(prompt, /as ready to find that it did NOT hold/);
});

test("a link nothing here can measure still says what would settle it", () => {
  const thread = holdInsight(
    insightRow("Your iron and your long runs are on the same clock.", {
      intent_key: "endurance.mileage~labs.iron:same",
    }),
    null,
    { as_of: today, metrics: [] },
    "The January ferritin draw, read against how the long runs felt."
  );
  assert.equal(thread.expectation, null);
  assert.equal(thread.check, "The January ferritin draw, read against how the long runs felt.");
  assert.match(renderOpenThreads([thread], today)[0], /Would settle it: The January ferritin draw/);
});
