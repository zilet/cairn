// An agent's prediction is only worth recording if the nightly evaluator can answer it.
//
// Live, 13 of 15 expectation metrics had never reached one verdict: agents wrote targets
// under keys nothing reads, on metrics only the server can complete, over windows the
// athlete's own logging could not fill. These hold the whole path: what the menu offers,
// settlePrediction turns into an expectation that evaluateExpectation CONCLUDES.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { AGENT_PREDICTION_METRICS } from "../dist/brain/expectation-contract.js";
import {
  conferenceRepairHint,
  normalizeStrictCaseConferenceDecision,
  readConductorDecision,
  readConferenceRevision,
} from "../dist/brain/case-conference-contract.js";
import {
  measurablePredictions,
  renderMeasurablePredictions,
  settlePrediction,
} from "../dist/domain/brain/measurable-predictions.js";
import { evaluateExpectation } from "../dist/domain/brain/evaluation-service.js";
import { recordDecision } from "../dist/domain/brain/decision-service.js";
import { listBrainExpectations } from "../dist/repo/brain-decisions.js";
import { runCaseConference } from "../dist/domain/brain/case-conference.js";
import { runAgentWithFallback } from "../dist/agents.js";

const AS_OF = "2026-03-02";
const day = (offset) => {
  const [y, m, d] = AS_OF.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
};

/** Someone who logs: four weeks before AS_OF, and the four after it. */
function seedLogger() {
  repo.savePlanDay(1, "Push", "Chest", [{ exercise: "Barbell Bench Press", sets: 3, rep_low: 6, rep_high: 8, target_weight: 135 }]);
  const planDay = db.prepare(`SELECT id FROM plan_days LIMIT 1`).get().id;
  const bench = db.prepare(`SELECT id FROM exercises WHERE name = 'Barbell Bench Press'`).get().id;
  for (let offset = -28; offset <= 30; offset++) {
    const date = day(offset);
    const after = offset > 14;
    db.prepare(
      `INSERT INTO daily_metrics (source, date, sleep_min, resting_hr, hrv_ms, vo2max) VALUES ('test', ?, ?, ?, ?, ?)`
    ).run(date, after ? 450 : 420, after ? 48 : 50, after ? 62 : 58, 48 + (offset + 28) * 0.02);
    if (offset % 2 === 0) db.prepare(`INSERT INTO bodyweight_log (date, weight_lb) VALUES (?, ?)`).run(date, 180 - offset * 0.1);
    if (offset % 7 === 0) db.prepare(`INSERT INTO body_measurements (date, waist_in) VALUES (?, ?)`).run(date, 34 - offset * 0.02);
    if (offset % 4 === 0) {
      const session = db
        .prepare(`INSERT INTO sessions (date, plan_day_id, finished_at, performance, soreness) VALUES (?, ?, ?, 4, 2)`)
        .run(date, planDay, `${date} 18:00:00`);
      for (const set of [1, 2, 3])
        db.prepare(`INSERT INTO logged_sets (session_id, exercise_id, set_number, weight, reps, rir) VALUES (?, ?, ?, ?, 8, 2)`).run(
          session.lastInsertRowid,
          bench,
          set,
          offset > 0 ? 145 : 135
        );
    }
  }
  const draw = (date, name, value) =>
    db
      .prepare(`INSERT INTO health_documents (kind, doc_date, parsed_json, enrichment_status) VALUES ('lab', ?, ?, 'done')`)
      .run(date, JSON.stringify({ markers: [{ name, value, unit: "%" }] }));
  draw(day(-20), "Hemoglobin A1c", 5.8);
  draw(day(20), "HbA1c", 5.4);
}

// One plausible claim per metric, in the words an agent uses.
const CLAIMS = {
  weight_trend_lb_wk: { direction: "within_band", target: { min: -1.1, max: -0.4, unit: "lb/wk" } },
  exercise_est_1rm_trend: { subject_key: "barbell bench press", direction: "increase", target: { est_1rm_lb: 175 } },
  session_performance_feedback: { direction: "at_least", target: { value: 3 } },
  joint_pain_or_soreness: { subject_key: null, direction: "at_most", target: { value: 1 } },
  plan_day_adherence: { direction: "at_least", target: { rate: 0.75 } },
  vo2max_trend: { direction: "increase", target: {} },
  recovery_hrv_delta: { direction: "increase", target: null },
  recovery_rhr_delta: { direction: "decrease", target: null },
  sleep_duration_delta: { direction: "increase", target: { value: 15 } },
  marker_direction: { subject_key: "HbA1c", direction: "decrease", target: { below: 5.8 } },
  body_measurement_direction: { subject_key: "Waist", direction: "decrease", target: null },
};

test("every metric on the menu reaches a verdict for someone who logs", () => {
  seedLogger();
  // The read is made on AS_OF; what follows it is the evidence.
  const read = measurablePredictions(AS_OF);
  const menu = renderMeasurablePredictions(read);
  assert.deepEqual(Object.keys(CLAIMS).sort(), [...AGENT_PREDICTION_METRICS].sort());
  const verdicts = {};
  for (const metric of AGENT_PREDICTION_METRICS) {
    assert.equal(read.metrics[metric].issue, null, `${metric} is offered`);
    assert.match(menu, new RegExp(`^- ${metric}: `, "m"));
    const { expectation, issue } = settlePrediction(
      { metric_key: metric, window_start: AS_OF, window_end: day(28), ...CLAIMS[metric] },
      read
    );
    assert.equal(issue, null, `${metric} settles`);
    const { decision } = recordDecision(
      {
        effective_date: AS_OF,
        kind: "case_conference",
        domain: "cross_domain",
        summary: `Watch ${metric}.`,
        rationale: "Test.",
        source: "test",
        status: "observed",
        autonomy_tier: "observe",
        risk_class: "low",
        reversible: true,
      },
      [expectation]
    );
    const [stored] = listBrainExpectations({ decisionId: decision.id });
    const verdict = evaluateExpectation(stored, decision, day(30));
    verdicts[metric] = `${verdict?.verdict}${verdict?.verdict === "inconclusive" ? ` ${JSON.stringify(verdict.confounders)}` : ""}`;
  }
  assert.deepEqual(verdicts, Object.fromEntries(AGENT_PREDICTION_METRICS.map((metric) => [metric, "aligned"])));
});

test("what cannot be answered is refused, with the reason", () => {
  seedLogger();
  const read = measurablePredictions(AS_OF);
  const refused = (raw) => settlePrediction({ window_start: AS_OF, window_end: day(28), ...raw }, read).issue;
  assert.equal(refused({ metric_key: "exercise_target_completion", direction: "complete" }), "server_owned_metric");
  assert.equal(refused({ metric_key: "run_volume_adherence", direction: "within_band" }), "server_owned_metric");
  assert.equal(refused({ metric_key: "vibes", direction: "increase" }), "unknown_metric");
  // An absolute HRV level where a change is read.
  assert.equal(refused({ metric_key: "recovery_hrv_delta", direction: "at_least", target: { value: 58 } }), "target_unreadable");
  assert.equal(
    refused({ metric_key: "joint_pain_or_soreness", direction: "at_most", target: { pain_0_10: 2 } }),
    "target_unreadable"
  );
  assert.equal(refused({ metric_key: "marker_direction", subject_key: "ApoB", direction: "decrease" }), "subject_unknown");
  assert.equal(
    refused({ metric_key: "plan_day_adherence", direction: "at_least", target: { value: 0.8 }, window_end: day(5) }),
    "window_too_short"
  );
  assert.equal(
    refused({ metric_key: "weight_trend_lb_wk", direction: "decrease", window_start: day(-30), window_end: day(-2) }),
    "window_closed"
  );
});

test("an empty record offers nothing, and an open trip silences the metrics it would confound", () => {
  assert.match(renderMeasurablePredictions(measurablePredictions(AS_OF)), /leave predictions out/);
  seedLogger();
  db.prepare(`INSERT INTO context_events (kind, title, start_date, end_date) VALUES ('trip', 'Lisbon', ?, ?)`).run(day(-1), day(9));
  const read = measurablePredictions(AS_OF);
  assert.equal(read.metrics.weight_trend_lb_wk.issue, "context_event_open");
  assert.equal(read.metrics.recovery_hrv_delta.issue, "context_event_open");
  assert.equal(read.metrics.exercise_est_1rm_trend.issue, null, "a lift is judged on its exposures outside the trip");
});

// ---------- the conductor, part by part ----------

const reply = (overrides = {}) => ({
  kind: "case_conference",
  domain: "training",
  summary: "Hold the row this week.",
  rationale: "Six loaded weeks and a sore knee.",
  risk_class: "moderate",
  reversible: true,
  autonomy_tier: "announce",
  parallel_actions: ["Keep the easy run easy."],
  resolved_conflicts: [],
  deferred: [],
  expectations: [],
  review_window: "Two weeks.",
  user_explanation: "Hold the row this week and let the knee settle.",
  revision: null,
  ...overrides,
});
const change = { day_number: 1, exercise: "Barbell Bench Press", target_weight: 130 };

test("empty slots from the other revision shapes do not void the change", () => {
  const filled = {
    type: "plan_update",
    summary: "One step down.",
    changes: [{ ...change, kind: "strength", swap: null, note: "", target_seconds: null }],
    days: [],
    nutrition: { target_kcal: null, protein_g: null, carbs_g: null, fat_g: null, delta_kcal: null },
    notes: null,
  };
  const read = readConductorDecision(reply({ revision: filled }));
  assert.equal(read.issue, null);
  assert.deepEqual(read.dropped, []);
  assert.deepEqual(read.decision.revision.changes, [change]);
  assert.ok(normalizeStrictCaseConferenceDecision(reply({ revision: filled })), "and the stored gate agrees");
  // Two REAL shapes are two revisions: refused whole, never half-applied.
  const both = { ...filled, days: [{ day_number: 1, name: "Push", items: [] }] };
  assert.equal(readConferenceRevision(both).revision, null);
  assert.equal(readConferenceRevision(both).issue, "revision_mixed_shapes");
  assert.ok(conferenceRepairHint("revision_mixed_shapes"));
});

test("a bad row costs the row, and a missing bookkeeping field reads cautiously", () => {
  const partial = reply({
    resolved_conflicts: ["injury_load"],
    expectations: [{ metric_key: "nonsense" }],
    risk_class: "low-ish",
  });
  delete partial.autonomy_tier;
  delete partial.review_window;
  const read = readConductorDecision(partial);
  assert.equal(read.issue, null);
  assert.equal(read.decision.autonomy_tier, "ask");
  assert.equal(read.decision.risk_class, "moderate");
  assert.equal(read.decision.summary, "Hold the row this week.");
  assert.deepEqual(read.dropped.sort(), ["autonomy_tier", "resolved_conflicts:1", "risk_class"]);
  assert.equal(readConductorDecision({ kind: "case_conference" }).issue, "decision_words");
  assert.equal(readConductorDecision("prose").issue, "decision_shape");
});

test("one good change beside one unreadable one is never part-applied", () => {
  const read = readConductorDecision(
    reply({ revision: { type: "plan_update", summary: null, changes: [change, { ...change, target_weight: -20 }] } }),
    { assistance: () => null }
  );
  assert.equal(read.issue, "change_assisted_weight");
  assert.equal(read.decision.revision, null);
});

test("the reading in hand survives a repair that dies and a rotation with nobody left", async () => {
  const opinion = (domain) => ({
    domain,
    recommendation: "Hold.",
    rationale: "Cautious.",
    evidence_keys: ["e"],
    risks: [],
    contraindications: [],
    uncertainties: [],
    expected_outcomes: [],
    autonomy_ceiling: "announce",
  });
  let calls = 0;
  const prompts = [];
  const result = await runCaseConference(
    "auto",
    { question: "This week?", domains: ["training", "recovery"] },
    {
      context: () => ({}),
      specialistRun: async (_agent, _prompt, domain) => opinion(domain),
      chosen: async (_agent, prompt, opts) =>
        runAgentWithFallback(["stub"], prompt, {
          ...opts,
          contractRepairHint: (reason) => {
            prompts.push(reason);
            return opts.contractRepairHint(reason);
          },
          extract: () => {
            calls += 1;
            // The repair comes back as nothing usable at all.
            return calls === 1 ? reply({ revision: { type: "plan_update", changes: [{ day_number: 99 }] } }) : { oops: true };
          },
        }),
    }
  );
  assert.deepEqual(prompts, ["change_no_lift"], "one repair, told which rule it broke");
  assert.equal(result.ok, true);
  assert.equal(result.degraded, undefined);
  assert.equal(result.decision.summary, "Hold the row this week.");
  assert.equal(result.decision.revision, null);
  assert.match(result.decision.user_explanation, /nothing in your plan or targets was changed\.$/);
  assert.deepEqual(result.dropped_parts, ["revision:change_no_lift"]);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM plan_proposals`).get().n, 0);
});
