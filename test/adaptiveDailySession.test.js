import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import {
  prepareDailySessionUseCase,
  previewAdaptiveDailySessionUseCase,
} from "../dist/domain/training/adaptive-session-use-case.js";
import { REACH_NO_ROOM_WHY } from "../dist/repo/daily-decision.js";
import { db, repo, resetTables } from "./_seed.js";

const DATE = "2031-04-14";

beforeEach(() => {
  resetTables(
    "daily_session_compositions",
    "daily_session_decisions",
    "logged_sets",
    "session_skips",
    "sessions",
    "day_reads",
    "context_events",
    "checkins",
    "plan_items",
    "plan_days"
  );
});

// A run the athlete writes onto a card (plan days hold strength only — a cardio row
// is stripped on save, so the run never rides in on the plan).
const EASY_RUN_ITEM = {
  kind: "cardio",
  exercise: "Easy run",
  target_duration_min: 25,
  target_distance_km: 4.5,
  target_zone: "Z2",
  interval: { finish: "4 strides" },
};

function seedPlan() {
  repo.savePlanDay(1, "Push + hinge", "Chest and posterior chain", [
    { exercise: "Barbell Bench Press", sets: 4, rep_low: 5, rep_high: 7, target_weight: 185, warmup_sets: 2 },
    { exercise: "Barbell Deadlift", sets: 3, rep_low: 3, rep_high: 5, target_weight: 315, note: "Brace first" },
    EASY_RUN_ITEM,
  ]);
  repo.savePlanDay(2, "Pull", "Back and arms", [
    { exercise: "Lat Pulldown", sets: 3, rep_low: 8, rep_high: 12, target_weight: 120 },
  ]);
}

function adaptiveWriteCounts() {
  return Object.fromEntries(
    ["daily_session_decisions", "daily_session_compositions", "sessions"].map((table) => [
      table,
      Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n),
    ])
  );
}

function suggestedSession(name = "Chest + deadlift") {
  return {
    name,
    focus: "Chest and hinge",
    why: "Fits the athlete's requested focus today.",
    est_minutes: 30,
    items: [
      { exercise: "Barbell Deadlift", sets: 3, rep_low: 3, rep_high: 5, target_weight: 315, note: "Crisp reps" },
      { exercise: "Barbell Bench Press", sets: 3, rep_low: 6, rep_high: 8, target_weight: 185 },
      { exercise: "Pallof Press", sets: 3, rep_low: 10, rep_high: 12, target_weight: null },
    ],
  };
}

function prepare(input) {
  const result = repo.prepareDailySession(input);
  return { ...result, session: repo.getSessionDetail(result.session_id) };
}

function completedSuggestionJob(session = suggestedSession(), input = {}) {
  const job = repo.createAgentJob({ kind: "session_suggest", input: { date: DATE, ...input } });
  return repo.finishAgentJob(job.id, {
    chosen_agent: "codex",
    result: { ok: true, session, agent: "codex", tried: [{ agent: "codex" }] },
  });
}

function prepareAgent(session = suggestedSession(), extra = {}) {
  const job = completedSuggestionJob(session, extra.job_input);
  return prepare({
    date: DATE,
    source: "agent_suggest",
    agent_job_id: job.id,
    replace: extra.replace,
    // These are intentionally ignored in favor of canonical job data.
    session: extra.client_session,
    constraints: extra.client_constraints,
    provenance: extra.client_provenance,
  });
}

test("accepted agent session reloads with the same session id and complete prescribed items", () => {
  seedPlan();
  // Trustworthy recent loads let the guard keep the two known working weights;
  // Pallof Press is new, so its load remains null.
  repo.logSetByName({ date: "2031-04-01", exercise: "Barbell Deadlift", weight: 315, reps: 3, day_number: null });
  repo.logSetByName({ date: "2031-04-02", exercise: "Barbell Bench Press", weight: 185, reps: 6, day_number: null });
  const planBefore = repo.getPlan();

  const prepared = prepareAgent(suggestedSession(), {
    job_input: { minutes: 30, focus: "chest + deadlift" },
    client_session: { name: "spoofed", why: "spoofed", items: [] },
    client_provenance: { agent: "spoofed" },
  });
  const reloaded = repo.getSessionByDate(DATE);
  const direct = repo.getActiveDailySession(DATE);

  assert.equal(prepared.session.id, reloaded.id);
  assert.equal(prepared.daily_session.session_id, reloaded.id);
  assert.deepEqual(reloaded.daily_session.items, prepared.daily_session.items);
  assert.deepEqual(direct.items, prepared.daily_session.items);
  assert.deepEqual(
    direct.items.map((item) => item.exercise),
    ["Barbell Deadlift", "Barbell Bench Press", "Pallof Press"]
  );
  assert.deepEqual(
    direct.items.map((item) => item.target_weight),
    [315, 185, null]
  );
  assert.deepEqual(
    direct.items.map(({ exercise, sets, rep_low, rep_high, target_weight, note }) => ({
      exercise,
      sets,
      rep_low,
      rep_high,
      target_weight,
      note,
    })),
    [
      {
        exercise: "Barbell Deadlift",
        sets: 3,
        rep_low: 3,
        rep_high: 5,
        target_weight: 315,
        note: "Crisp reps",
      },
      {
        exercise: "Barbell Bench Press",
        sets: 3,
        rep_low: 6,
        rep_high: 8,
        target_weight: 185,
        note: null,
      },
      {
        exercise: "Pallof Press",
        sets: 3,
        rep_low: 10,
        rep_high: 12,
        target_weight: null,
        note: "NEW — establishing a baseline; keep it light and log the actual load",
      },
    ]
  );
  assert.equal(reloaded.plan_day_id, null);
  assert.equal(direct.constraints.focus, "chest + deadlift");
  assert.equal(direct.constraints.minutes, 30);
  assert.equal(direct.constraints.train_anyway, false);
  assert.match(direct.constraints.daily_decision.input_fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(direct.provenance.verification, "verified_agent_job");
  assert.equal(direct.provenance.agent, "codex");
  assert.deepEqual(repo.getPlan(), planBefore, "custom preparation never mutates the weekly template");
});

test("adaptive prepare snapshots the selected plan day's strength work, a card keeps cardio fields, and prepare is idempotent", () => {
  seedPlan();
  const otherDay = repo.getPlanDay(2);
  db.prepare(`DELETE FROM plan_items WHERE plan_day_id = ?`).run(otherDay.id);
  db.prepare(`DELETE FROM plan_days WHERE id = ?`).run(otherDay.id);
  const selected = repo.selectedPlanDayForDate(DATE);
  const first = prepare({ date: DATE });
  const second = prepare({ date: DATE, source: "agent_suggest", session: suggestedSession() });

  assert.equal(first.daily_session.source, "adaptive_plan");
  assert.equal(first.daily_session.plan_day_id, selected.plan_day_id);
  assert.equal(first.session.plan_day_id, selected.plan_day_id);
  assert.equal(second.reused, true);
  assert.equal(second.daily_session.id, first.daily_session.id);
  assert.equal(second.session.id, first.session.id);
  const bench = first.daily_session.items.find((item) => item.exercise === "Barbell Bench Press");
  assert.deepEqual(
    {
      sets: bench.sets,
      rep_low: bench.rep_low,
      rep_high: bench.rep_high,
      target_weight: bench.target_weight,
      warmup_sets: bench.warmup_sets,
    },
    { sets: 4, rep_low: 5, rep_high: 7, target_weight: 185, warmup_sets: 2 }
  );
  assert.equal(
    first.daily_session.items.some((item) => item.kind === "cardio"),
    false,
    "the plan-day snapshot carries no run — runs are the calendar's"
  );
  repo.logSetByName({ date: DATE, exercise: "Barbell Bench Press", weight: 185, reps: 5, day_number: 1 });
  const replaceRetry = prepare({ date: DATE, source: "adaptive_plan", replace: true });
  assert.equal(replaceRetry.reused, true);
  assert.equal(replaceRetry.daily_session.id, first.daily_session.id);

  // A run the athlete puts on a card keeps every prescription field it was written with.
  const withRun = prepare({
    date: "2031-04-15",
    source: "athlete_override",
    session: { name: "Easy run", why: "Aerobic work.", items: [EASY_RUN_ITEM] },
  });
  const cardio = withRun.daily_session.items.find((item) => item.kind === "cardio");
  assert.deepEqual(
    {
      exercise: cardio.exercise,
      target_duration_min: cardio.target_duration_min,
      target_distance_km: cardio.target_distance_km,
      target_zone: cardio.target_zone,
      interval: cardio.interval,
    },
    {
      exercise: "Easy run",
      target_duration_min: 25,
      target_distance_km: 4.5,
      target_zone: "Z2",
      interval: { finish: "4 strides" },
    }
  );
});

test("adaptive preview is read-only and prepare persists that exact accepted candidate", () => {
  seedPlan();
  const otherDay = repo.getPlanDay(2);
  db.prepare(`DELETE FROM plan_items WHERE plan_day_id = ?`).run(otherDay.id);
  db.prepare(`DELETE FROM plan_days WHERE id = ?`).run(otherDay.id);
  const before = adaptiveWriteCounts();

  const preview = previewAdaptiveDailySessionUseCase({
    date: DATE,
    constraints: { day_read_override: "short on time" },
  });

  assert.deepEqual(adaptiveWriteCounts(), before, "preview creates no decision, composition, or workout rows");
  assert.deepEqual(Object.keys(preview).sort(), [
    "constraints",
    "date",
    "est_minutes",
    "focus",
    "input_fingerprint",
    "item_count",
    "items",
    "kind",
    "plan_day_id",
    "policy_version",
    "primary_rationale",
    "source",
    "title",
    "why",
  ]);
  assert.match(preview.input_fingerprint, /^[a-f0-9]{64}$/);
  assert.ok(preview.primary_rationale);
  assert.ok(preview.constraints.every((value) => typeof value === "string"));

  const accepted = prepareDailySessionUseCase({
    date: DATE,
    source: "adaptive_plan",
    constraints: { day_read_override: "short on time" },
    expected_input_fingerprint: preview.input_fingerprint,
  });
  assert.equal(accepted.daily_session.title, preview.title);
  assert.equal(accepted.daily_session.focus, preview.focus);
  assert.equal(accepted.daily_session.items.length, preview.item_count);
  assert.equal(accepted.daily_session.est_minutes, preview.est_minutes);
  assert.equal(accepted.daily_session.decision.input_fingerprint, preview.input_fingerprint);
  assert.deepEqual(
    accepted.daily_session.decision.training_intent.priorities,
    repo.getTrainingIntent().priorities.slice(0, 5),
    "accepted-session provenance retains the compact ordered training priorities"
  );
  assert.deepEqual(
    accepted.daily_session.provenance.daily_decision.training_intent,
    accepted.daily_session.decision.training_intent
  );
});

test("stale adaptive preview returns fresh truth without writes and succeeds after explicit retry", () => {
  seedPlan();
  const otherDay = repo.getPlanDay(2);
  db.prepare(`DELETE FROM plan_items WHERE plan_day_id = ?`).run(otherDay.id);
  db.prepare(`DELETE FROM plan_days WHERE id = ?`).run(otherDay.id);
  const original = previewAdaptiveDailySessionUseCase({ date: DATE });

  repo.savePlanDay(1, "Changed push", "Updated intent", [
    { exercise: "Barbell Bench Press", sets: 2, rep_low: 8, rep_high: 10, target_weight: 165 },
  ]);
  const beforeReject = adaptiveWriteCounts();
  let stale;
  try {
    prepareDailySessionUseCase({
      date: DATE,
      source: "adaptive_plan",
      expected_input_fingerprint: original.input_fingerprint,
    });
    assert.fail("stale preview must not prepare");
  } catch (error) {
    stale = error;
  }
  assert.equal(stale.code, "daily_session_preview_stale");
  assert.notEqual(stale.preview.input_fingerprint, original.input_fingerprint);
  assert.deepEqual(adaptiveWriteCounts(), beforeReject, "stale compare-and-set performs no writes");

  const accepted = prepareDailySessionUseCase({
    date: DATE,
    source: "adaptive_plan",
    expected_input_fingerprint: stale.preview.input_fingerprint,
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.daily_session.decision.input_fingerprint, stale.preview.input_fingerprint);
  assert.equal(accepted.daily_session.title, stale.preview.title);
});

test("an unstarted persisted v4 adaptive composition is refreshed under v6 instead of reused", () => {
  seedPlan();
  const sessionId = Number(db.prepare(`INSERT INTO sessions (date) VALUES (?)`).run(DATE).lastInsertRowid);
  const legacyFingerprint = "4".repeat(64);
  const legacy = db.prepare(
    `INSERT INTO daily_session_compositions
       (version, session_id, date, source, status, plan_day_id, title, items_json,
        constraints_json, provenance_json, request_fingerprint)
     VALUES (1, ?, ?, 'adaptive_plan', 'active', ?, 'Legacy v4', '[]', '{}', ?, ?)`
  ).run(
    sessionId,
    DATE,
    repo.getPlanDay(1).id,
    JSON.stringify({
      label: "Adapted for today",
      choice: "adapted_for_today",
      daily_decision: {
        policy_version: "daily_decision_v4",
        input_fingerprint: legacyFingerprint,
      },
    }),
    "a".repeat(64)
  );

  const refreshed = prepare({ date: DATE, source: "adaptive_plan" });
  assert.equal(refreshed.reused, false);
  assert.notEqual(refreshed.daily_session.id, Number(legacy.lastInsertRowid));
  assert.equal(refreshed.daily_session.decision.policy_version, "daily_decision_v9");
  assert.notEqual(refreshed.daily_session.decision.input_fingerprint, legacyFingerprint);
  assert.equal(
    db.prepare(`SELECT status FROM daily_session_compositions WHERE id = ?`).get(legacy.lastInsertRowid).status,
    "superseded"
  );
});

test("latest decision lookup ignores historical policy rows until v6 exists", () => {
  const legacyEnvelope = {
    policy_version: "daily_decision_v4",
    input_fingerprint: "4".repeat(64),
    date: DATE,
    kind: "train",
  };
  db.prepare(
    `INSERT INTO daily_session_decisions
       (date, policy_version, input_fingerprint, kind, envelope_json)
     VALUES (?, 'daily_decision_v4', ?, 'train', ?)`
  ).run(DATE, legacyEnvelope.input_fingerprint, JSON.stringify(legacyEnvelope));
  assert.equal(repo.getLatestDailySessionDecision(DATE), null);

  seedPlan();
  const current = repo.decideDailySession(DATE).envelope;
  repo.recordDailySessionDecision(current);
  assert.equal(repo.getLatestDailySessionDecision(DATE).policy_version, "daily_decision_v9");
  assert.equal(repo.getLatestDailySessionDecision(DATE).input_fingerprint, current.input_fingerprint);
});

test("a reviewed preview never opens an unrelated composition accepted in another tab", () => {
  seedPlan();
  const preview = previewAdaptiveDailySessionUseCase({ date: DATE });
  const other = prepare({
    date: DATE,
    source: "athlete_override",
    session: {
      name: "Other accepted session",
      why: "Chosen elsewhere.",
      items: [{ exercise: "Lat Pulldown", sets: 2, rep_low: 8, rep_high: 10 }],
    },
  });
  const beforeReject = adaptiveWriteCounts();

  let changed;
  try {
    prepareDailySessionUseCase({
      date: DATE,
      source: "adaptive_plan",
      expected_input_fingerprint: preview.input_fingerprint,
    });
    assert.fail("the reviewed adaptive preview must not resolve to another active composition");
  } catch (error) {
    changed = error;
  }
  assert.equal(changed.code, "daily_session_active_changed");
  assert.deepEqual(adaptiveWriteCounts(), beforeReject, "the cross-tab conflict performs no writes");
  assert.equal(repo.getActiveDailySession(DATE).id, other.daily_session.id);
});

test("an unstarted adaptive retry recomputes current plan evidence before reusing", () => {
  seedPlan();
  const first = prepare({ date: DATE, source: "adaptive_plan" });
  const firstBench = first.daily_session.items.find((item) => item.exercise === "Barbell Bench Press");
  assert.equal(firstBench.target_weight, 185);

  repo.savePlanDay(1, "Push + hinge", "Chest and posterior chain", [
    { exercise: "Barbell Bench Press", sets: 3, rep_low: 6, rep_high: 8, target_weight: 175 },
    { exercise: "Barbell Deadlift", sets: 2, rep_low: 3, rep_high: 5, target_weight: 295 },
  ]);
  const refreshed = prepare({ date: DATE, source: "adaptive_plan" });
  assert.equal(refreshed.reused, false);
  assert.equal(refreshed.daily_session.version, 2);
  assert.notEqual(
    refreshed.daily_session.decision.input_fingerprint,
    first.daily_session.decision.input_fingerprint
  );
  assert.equal(
    refreshed.daily_session.items.find((item) => item.exercise === "Barbell Bench Press").target_weight,
    175
  );
});

test("an unstarted adaptive retry refreshes when a new injury changes the envelope", () => {
  seedPlan();
  const first = prepare({ date: DATE, source: "adaptive_plan" });
  assert.ok(first.daily_session.items.some((item) => item.exercise === "Barbell Bench Press"));
  repo.addContextEvent({
    kind: "injury",
    title: "Left shoulder",
    start_date: DATE,
    meta: { area: "shoulder", severity: "moderate" },
  });

  const refreshed = prepare({ date: DATE, source: "adaptive_plan" });
  assert.equal(refreshed.reused, false);
  assert.equal(refreshed.daily_session.version, 2);
  assert.ok(!refreshed.daily_session.items.some((item) => item.exercise === "Barbell Bench Press"));
  assert.ok(refreshed.daily_session.decision.hard_constraints.some((item) => item.code === "injury_exclusion"));
});

test("the same adaptive identity remains locked after meaningful work starts", () => {
  seedPlan();
  const first = prepare({ date: DATE, source: "adaptive_plan" });
  repo.logSetByName({
    date: DATE,
    exercise: "Barbell Bench Press",
    weight: 185,
    reps: 6,
    day_number: 1,
  });
  repo.savePlanDay(1, "Push + hinge", "Changed after work began", [
    { exercise: "Barbell Bench Press", sets: 2, rep_low: 8, rep_high: 10, target_weight: 165 },
  ]);
  const retry = prepare({ date: DATE, source: "adaptive_plan", replace: true });
  assert.equal(retry.reused, true);
  assert.equal(retry.daily_session.id, first.daily_session.id);
  assert.equal(
    retry.daily_session.items.find((item) => item.exercise === "Barbell Bench Press").target_weight,
    185
  );
});

test("explicit day override snapshots that day and links its existing session", () => {
  seedPlan();
  const legacy = repo.getOrCreateSession(DATE, repo.getPlanDay(1).id);
  const prepared = prepare({ date: DATE, source: "manual_plan", day_number: 2 });

  assert.equal(prepared.session.id, legacy.id);
  assert.equal(prepared.daily_session.plan_day_id, repo.getPlanDay(2).id);
  assert.equal(prepared.session.plan_day_id, repo.getPlanDay(2).id);
  assert.equal(prepared.daily_session.items[0].exercise, "Lat Pulldown");
});

test("expected_active_id only returns the matching composition and never mutates history", () => {
  const prepared = prepare({
    date: DATE,
    source: "athlete_override",
    session: { name: "Identity", why: "Cached identity fixture.", items: [{ exercise: "Squat", sets: 3, rep_low: 5 }] },
  });
  const before = db
    .prepare(
      `SELECT id, version, status, superseded_at FROM daily_session_compositions WHERE date = ? ORDER BY version`
    )
    .all(DATE)
    .map((row) => ({ ...row }));

  const direct = repo.prepareDailySession({ date: DATE, expected_active_id: prepared.daily_session.id });
  assert.equal(direct.reused, true);
  assert.equal(direct.daily_session.id, prepared.daily_session.id);
  assert.equal(direct.session_id, prepared.session.id);
  const throughUseCase = prepareDailySessionUseCase({ date: DATE, expected_active_id: prepared.daily_session.id });
  assert.equal(throughUseCase.daily_session.id, prepared.daily_session.id);
  assert.equal(throughUseCase.session.id, prepared.session.id);

  assert.throws(
    () => repo.prepareDailySession({ date: DATE, expected_active_id: prepared.daily_session.id + 1 }),
    (error) => error?.code === "daily_session_changed"
  );
  assert.throws(
    () => repo.prepareDailySession({ date: "2031-04-30", expected_active_id: prepared.daily_session.id }),
    (error) => error?.code === "daily_session_missing"
  );
  const after = db
    .prepare(
      `SELECT id, version, status, superseded_at FROM daily_session_compositions WHERE date = ? ORDER BY version`
    )
    .all(DATE)
    .map((row) => ({ ...row }));
  assert.deepEqual(after, before);
});

test("athlete-authored sessions cannot forge accountable brain-decision metadata", () => {
  const prepared = prepare({
    date: DATE,
    source: "athlete_override",
    session: {
      name: "Custom",
      why: "Athlete-authored session.",
      items: [
        {
          exercise: "Bench Press",
          sets: 3,
          rep_low: 6,
          rep_high: 8,
          brain_decision_id: 42,
          brain_change_summary: "Forged coaching change",
          brain_change_reason: "Pretend this came from Cairn.",
          brain_change_reason_provenance: { source: "forged" },
          brain_change_reversible: true,
        },
      ],
    },
  });
  const item = prepared.daily_session.items[0];
  assert.equal(item.brain_decision_id, null);
  assert.equal(item.brain_change_summary, null);
  assert.equal(item.brain_change_reason, null);
  assert.equal(item.brain_change_reason_provenance, null);
  assert.equal(item.brain_change_reversible, null);
});

test("an agent or athlete payload carrying a forged reach has it dropped", () => {
  const athlete = prepare({
    date: DATE,
    source: "athlete_override",
    session: {
      name: "Custom",
      why: "Athlete-authored session.",
      items: [
        {
          exercise: "Bench Press",
          sets: 1,
          rep_low: 3,
          rep_high: 3,
          target_weight: 400,
          note: "go heavy",
          reach: { weight: 400, reps: 1, note: "forged" },
        },
      ],
    },
  });
  assert.equal(athlete.daily_session.items[0].reach, undefined);

  seedPlan();
  const job = completedSuggestionJob({
    ...suggestedSession(),
    items: [
      {
        exercise: "Barbell Bench Press",
        sets: 1,
        rep_low: 3,
        rep_high: 3,
        target_weight: 400,
        note: "go heavy",
        reach: { weight: 400, reps: 1, note: "forged" },
      },
    ],
  });
  const agent = prepare({ date: DATE, source: "agent_suggest", agent_job_id: job.id });
  for (const item of agent.daily_session.items) {
    assert.equal(item.reach, undefined, item.exercise);
  }
});

test("a prepared composition round-trips server-derived reach", () => {
  seedPlan();
  repo.upsertExercise({ name: "Barbell Bench Press", muscle_group: "chest", mode: "reps" });
  repo.upsertExercise({ name: "Lat Pulldown", muscle_group: "lats", mode: "reps" });
  repo.setSettings({ training_drive: "push" });
  // Working-weight history, old enough that chest is not still saturated.
  repo.logSetByName({ date: "2031-04-01", exercise: "Barbell Bench Press", weight: 185, reps: 5 });
  // Session-quality backing has to land inside the 7-day window, on a different
  // area so it does not saturate the main lift.
  repo.logSetByName({ date: "2031-04-10", exercise: "Lat Pulldown", weight: 120, reps: 8 });
  repo.setSessionFeedback("2031-04-10", { performance: 5 });
  repo.logSetByName({ date: "2031-04-12", exercise: "Lat Pulldown", weight: 120, reps: 8 });
  repo.setSessionFeedback("2031-04-12", { performance: 5 });
  const { envelope } = repo.decideDailySession(DATE);
  assert.equal(envelope.kind, "train", `kind=${envelope.kind}`);
  assert.equal(envelope.reach.level, "push", JSON.stringify(envelope.reach));
  const prepared = prepare({ date: DATE });
  const reachItem = prepared.daily_session.items.find((item) => item.reach && item.reach.weight != null);
  assert.ok(reachItem, "server-derived reach survives persist");
  assert.equal(reachItem.exercise, "Barbell Bench Press");
  assert.equal(reachItem.sets, 1);
  repo.setSettings({ training_drive: "steady" });
});

test("manual-plan fallback on a backed push day persists the reconciled no-room envelope", () => {
  repo.savePlanDay(1, "Push", "Chest", [
    { exercise: "Barbell Bench Press", sets: 3, rep_low: 5, rep_high: 7, target_weight: 185 },
  ]);
  repo.upsertExercise({ name: "Barbell Bench Press", muscle_group: "chest", mode: "reps" });
  repo.upsertExercise({ name: "Lat Pulldown", muscle_group: "lats", mode: "reps" });
  db.prepare(`UPDATE exercises SET equipment = 'barbell' WHERE name = 'Barbell Bench Press'`).run();
  repo.setSettings({ training_drive: "push" });
  repo.logSetByName({ date: "2031-04-01", exercise: "Barbell Bench Press", weight: 185, reps: 5 });
  repo.logSetByName({ date: "2031-04-10", exercise: "Lat Pulldown", weight: 120, reps: 8 });
  repo.setSessionFeedback("2031-04-10", { performance: 5 });
  repo.logSetByName({ date: "2031-04-12", exercise: "Lat Pulldown", weight: 120, reps: 8 });
  repo.setSessionFeedback("2031-04-12", { performance: 5 });
  const { envelope } = repo.decideDailySession(DATE, { equipment: "bands" });
  assert.equal(envelope.kind, "train", `kind=${envelope.kind}`);
  assert.equal(envelope.reach.level, "push", JSON.stringify(envelope.reach));
  assert.ok(envelope.precedence.includes("backed_day_reach"));

  const prepared = prepare({
    date: DATE,
    source: "manual_plan",
    day_number: 1,
    constraints: { equipment: "bands" },
  });
  assert.ok(
    !prepared.daily_session.items.some((item) => item.exercise === "Barbell Bench Press"),
    "the barbell payload is rejected, so composition falls back"
  );

  const persisted = repo.getLatestDailySessionDecision(DATE);
  assert.ok(persisted);
  assert.equal(persisted.reach.level, "push");
  assert.ok(REACH_NO_ROOM_WHY.includes(persisted.reach.why), JSON.stringify(persisted.reach.why));
  assert.ok(!persisted.precedence.includes("backed_day_reach"));
  assert.equal(persisted.soft_preferences.filter((entry) => entry.code === "reach_no_room").length, 1);
  assert.ok(persisted.rationale.some((line) => line.code === "reach_no_room" && line.text === persisted.reach.why));
  assert.ok(!persisted.rationale.some((line) => line.code === "backed_day_reach"));
  repo.setSettings({ training_drive: "steady" });
});

test("replacement supersedes history before logging and refuses after logging starts", () => {
  seedPlan();
  const first = prepareAgent(suggestedSession("First"));
  const second = prepare({
    date: DATE,
    source: "athlete_override",
    session: {
      ...suggestedSession("Athlete version"),
      items: [{ exercise: "Overhead Press", sets: 3, rep_low: 5, rep_high: 8 }],
    },
    replace: true,
  });
  const old = db
    .prepare(`SELECT status, superseded_at FROM daily_session_compositions WHERE id = ?`)
    .get(first.daily_session.id);

  assert.equal(second.session.id, first.session.id);
  assert.equal(second.daily_session.version, 2);
  assert.equal(old.status, "superseded");
  assert.ok(old.superseded_at);
  assert.equal(
    db.prepare(`SELECT COUNT(*) AS n FROM daily_session_compositions WHERE date = ? AND status = 'active'`).get(DATE).n,
    1
  );

  repo.logSetByName(repo.resolveImplicitPlanDay({ date: DATE, exercise: "Overhead Press", weight: 95, reps: 5 }));
  assert.equal(repo.getSessionByDate(DATE).plan_day_id, null, "implicit logging preserves custom provenance");
  assert.throws(
    () => prepare({ date: DATE, source: "adaptive_plan", replace: true }),
    (error) => error?.code === "daily_session_locked" && error.owner?.daily_session_id === second.daily_session.id
  );
  assert.equal(repo.getActiveDailySession(DATE).id, second.daily_session.id);
});

test("an explicit stale plan day cannot relink a prepared custom session", () => {
  seedPlan();
  repo.savePlanDay(3, "Inherited card day", "Stale weekly provenance", [
    { exercise: "Hammer Curl", sets: 3, rep_low: 8, rep_high: 12 },
  ]);
  const prepared = prepareAgent();

  const logged = repo.logSetByName({
    date: DATE,
    exercise: "Barbell Deadlift",
    weight: 315,
    reps: 3,
    day_number: 3,
  });
  const reloaded = repo.getSessionByDate(DATE);

  assert.equal(logged.session_id, prepared.session.id);
  assert.equal(reloaded.plan_day_id, null);
  assert.equal(reloaded.daily_session.id, prepared.daily_session.id);
});

test("replace retries reuse an exact normalized request before and after the first set", () => {
  seedPlan();
  const session = {
    name: "Open upper",
    why: "Athlete-authored session.",
    ignored_noise: "first",
    items: [{ exercise: "Barbell Bench Press", sets: 3, rep_high: 8, rep_low: 6 }],
  };
  const first = prepare({
    date: DATE,
    source: "athlete_override",
    session,
    constraints: { equipment: "  barbell   only ", minutes: 30 },
    provenance: { click: 1 },
  });
  const beforeSet = prepare({
    date: DATE,
    source: "athlete_override",
    replace: true,
    session: {
      items: [{ rep_low: 6, rep_high: 8, sets: 3, exercise: "Barbell Bench Press", extra: "ignored" }],
      why: "Athlete-authored session.",
      name: "Open upper",
    },
    constraints: { minutes: 30, equipment: "barbell only" },
    provenance: { click: 999, noise: true },
  });
  assert.equal(beforeSet.reused, true);
  assert.equal(beforeSet.daily_session.id, first.daily_session.id);

  repo.logSetByName({ date: DATE, exercise: "Barbell Bench Press", weight: 185, reps: 6, day_number: 1 });
  const afterSet = prepare({
    date: DATE,
    source: "athlete_override",
    replace: true,
    session: {
      why: "Athlete-authored session.",
      name: "Open upper",
      items: [{ exercise: "Barbell Bench Press", sets: 3, rep_low: 6, rep_high: 8 }],
    },
    constraints: { equipment: "barbell only", minutes: 30 },
  });
  assert.equal(afterSet.reused, true);
  assert.equal(afterSet.daily_session.id, first.daily_session.id);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM daily_session_compositions`).get().n, 1);
  assert.match(
    db.prepare(`SELECT request_fingerprint FROM daily_session_compositions WHERE id = ?`).get(first.daily_session.id)
      .request_fingerprint,
    /^[a-f0-9]{64}$/
  );
});

test("canonical agent-job retry is idempotent after logging starts", () => {
  seedPlan();
  const job = completedSuggestionJob();
  const first = prepare({ date: DATE, source: "agent_suggest", agent_job_id: job.id, replace: true });
  repo.logSetByName({ date: DATE, exercise: "Barbell Deadlift", weight: 315, reps: 3, day_number: 2 });
  const retry = prepare({ date: DATE, source: "agent_suggest", agent_job_id: job.id, replace: true });
  assert.equal(retry.reused, true);
  assert.equal(retry.daily_session.id, first.daily_session.id);
  assert.equal(retry.session.id, first.session.id);
});

test("legacy session suggestions are revalidated against the current rest envelope at acceptance", () => {
  seedPlan();
  repo.addCheckin(DATE, { sleep_feel: 1, energy: 3, mood: 3 });
  // A short night is the objective witness a check-in tap needs to own a rest (2026-09-29).
  db.prepare(`INSERT INTO daily_metrics (source, date, sleep_min) VALUES ('apple', ?, 280)`).run(DATE);
  assert.equal(repo.decideDailySession(DATE).envelope.kind, "rest");
  const job = completedSuggestionJob({
    name: "Unbounded strength",
    why: "Old suggestion from before recovery changed.",
    est_minutes: 60,
    items: [
      {
        exercise: "Barbell Bench Press",
        sets: 6,
        rep_low: 3,
        rep_high: 5,
        target_weight: 185,
      },
    ],
  });

  const accepted = prepare({
    date: DATE,
    source: "agent_suggest",
    agent_job_id: job.id,
  });
  assert.equal(accepted.daily_session.decision.kind, "rest");
  assert.equal(accepted.daily_session.decision.train_anyway, false);
  assert.deepEqual(accepted.daily_session.items, []);
  assert.equal(accepted.daily_session.plan_day_id, null);
});

test("asking for a session on a rest day keeps its movements once accepted", () => {
  // The reported bug: on a rest day the athlete taps "Ask for a session", reads a
  // card full of movements, taps "Use this session" — and every exercise vanishes.
  // /session-suggest composes freely, but acceptance revalidates against the live
  // envelope, and a rest envelope rejects each item as `rest_requires_train_anyway`
  // then falls back to `{name:"Rest day", items:[]}`. The PWA now records the ask
  // itself as the intent (train_anyway on the job), which is what carries through.
  seedPlan();
  repo.addCheckin(DATE, { sleep_feel: 1, energy: 3, mood: 3 });
  // A short night is the objective witness a check-in tap needs to own a rest (2026-09-29).
  db.prepare(`INSERT INTO daily_metrics (source, date, sleep_min) VALUES ('apple', ?, 280)`).run(DATE);
  assert.equal(repo.decideDailySession(DATE).envelope.kind, "rest");

  const asked = completedSuggestionJob(suggestedSession(), { train_anyway: true });
  const accepted = prepare({ date: DATE, source: "agent_suggest", agent_job_id: asked.id });

  assert.equal(accepted.daily_session.decision.baseline_kind, "rest");
  assert.equal(accepted.daily_session.decision.train_anyway, true);
  assert.ok(accepted.daily_session.items.length > 0, "the movements survive acceptance");
  // Still a rest day underneath: the working load holds, the clock stays shorter.
  // Volume stays reduced here because the check-in is itself a recovery brake.
  assert.equal(accepted.daily_session.decision.caps.volume, "reduced");
  assert.equal(accepted.daily_session.decision.caps.intensity, "hold");
});

test("legacy train-intent agent input persists train_anyway and conservative rest-day caps", () => {
  seedPlan();
  repo.addCheckin(DATE, { sleep_feel: 1, energy: 3, mood: 3 });
  // A short night is the objective witness a check-in tap needs to own a rest (2026-09-29).
  db.prepare(`INSERT INTO daily_metrics (source, date, sleep_min) VALUES ('apple', ?, 280)`).run(DATE);
  const job = completedSuggestionJob(suggestedSession(), { override: "push" });
  const accepted = prepare({
    date: DATE,
    source: "agent_suggest",
    agent_job_id: job.id,
  });
  assert.equal(accepted.daily_session.decision.baseline_kind, "rest");
  assert.equal(accepted.daily_session.decision.kind, "train");
  assert.equal(accepted.daily_session.decision.train_anyway, true);
  assert.equal(accepted.daily_session.decision.caps.volume, "reduced");
  assert.equal(accepted.daily_session.decision.caps.intensity, "hold");
  assert.ok(accepted.daily_session.items.every((item) => item.sets == null || item.sets <= 3));
});

test("negated legacy override cannot become train_anyway during adaptive preparation", () => {
  seedPlan();
  repo.addCheckin(DATE, { sleep_feel: 1, energy: 3, mood: 3 });
  // A short night is the objective witness a check-in tap needs to own a rest (2026-09-29).
  db.prepare(`INSERT INTO daily_metrics (source, date, sleep_min) VALUES ('apple', ?, 280)`).run(DATE);
  const accepted = prepare({
    date: DATE,
    source: "adaptive_plan",
    constraints: { day_read_override: "don't train" },
  });
  assert.equal(accepted.daily_session.decision.baseline_kind, "rest");
  assert.equal(accepted.daily_session.decision.kind, "rest");
  assert.equal(accepted.daily_session.decision.train_anyway, false);
});

test("distinct canonical agent jobs create distinct versions even with identical prescriptions", () => {
  seedPlan();
  const firstJob = completedSuggestionJob();
  const secondJob = completedSuggestionJob();
  const first = prepare({ date: DATE, source: "agent_suggest", agent_job_id: firstJob.id });
  const second = prepare({
    date: DATE,
    source: "agent_suggest",
    agent_job_id: secondJob.id,
    replace: true,
  });
  const retry = prepare({
    date: DATE,
    source: "agent_suggest",
    agent_job_id: secondJob.id,
    replace: true,
  });

  assert.equal(first.daily_session.provenance.agent_job_id, firstJob.id);
  assert.equal(second.reused, false);
  assert.equal(second.daily_session.version, 2);
  assert.equal(second.daily_session.provenance.agent_job_id, secondJob.id);
  assert.notEqual(second.daily_session.id, first.daily_session.id);
  assert.equal(retry.reused, true);
  assert.equal(retry.daily_session.id, second.daily_session.id);
});

test("agent suggestions reject noncanonical, unfinished, and wrong-date jobs", () => {
  const queued = repo.createAgentJob({ kind: "session_suggest", input: { date: DATE } });
  assert.throws(
    () => prepare({ date: DATE, source: "agent_suggest", agent_job_id: queued.id }),
    (error) => error?.code === "agent_job_not_ready"
  );

  const wrongKind = repo.createAgentJob({ kind: "day_read_override", input: { date: DATE } });
  assert.throws(
    () => prepare({ date: DATE, source: "agent_suggest", agent_job_id: wrongKind.id }),
    (error) => error?.code === "agent_job_invalid"
  );

  const wrongDate = completedSuggestionJob(suggestedSession(), { date: "2031-04-13" });
  assert.throws(
    () => prepare({ date: DATE, source: "agent_suggest", agent_job_id: wrongDate.id }),
    (error) => error?.code === "agent_job_date_mismatch"
  );
});

test("duplicate same-date sessions cannot hide meaningful state on a different row", () => {
  seedPlan();
  const empty = db.prepare(`INSERT INTO sessions (date) VALUES (?)`).run(DATE).lastInsertRowid;
  const started = db.prepare(`INSERT INTO sessions (date) VALUES (?)`).run(DATE).lastInsertRowid;
  const exercise = repo.findOrCreateExercise("Duplicate Session Squat");
  db.prepare(
    `INSERT INTO logged_sets (session_id, exercise_id, set_number, weight, reps) VALUES (?, ?, 1, 135, 5)`
  ).run(started, exercise.id);
  assert.ok(Number(empty) < Number(started));

  // A replace is refused, naming the row that holds the logged work (no composition yet).
  assert.throws(
    () => prepare({ date: DATE, source: "manual_plan", day_number: 1, replace: true }),
    (error) =>
      error?.code === "daily_session_locked" &&
      error.owner?.session_id === Number(started) &&
      error.owner?.daily_session_id === null &&
      error.owner?.set_count === 1 &&
      !/\d/.test(error.message)
  );
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM daily_session_compositions`).get().n, 0);

  // The plain prepare opens it: the composition binds to the row holding the work, never
  // the empty earlier row, and the logged row's own record is left as it was.
  const opened = prepare({ date: DATE, source: "manual_plan", day_number: 1 });
  assert.equal(opened.ok, true);
  assert.equal(Number(opened.session_id), Number(started));
  assert.equal(opened.session.plan_day_id, null, "an adopted logged session keeps its own plan-day link");
  assert.equal(repo.getActiveDailySession(DATE).session_id, Number(started));
});

test("replacement stays on the active composition session even with duplicate empty rows", () => {
  seedPlan();
  const first = prepare({ date: DATE, source: "manual_plan", day_number: 1 });
  db.prepare(`INSERT INTO sessions (date) VALUES (?)`).run(DATE);
  // An itemful session the athlete writes replaces their own plan pick (an EMPTY one
  // would not: it authors nothing — test/_dailySessionMatrix.mjs).
  const replacement = prepare({
    date: DATE,
    source: "athlete_override",
    replace: true,
    session: {
      name: "Open",
      why: "User chose something else.",
      items: [{ exercise: "Chest-Supported Row", sets: 3, rep_low: 8, rep_high: 12 }],
    },
  });
  assert.equal(replacement.session.id, first.session.id);
  assert.equal(replacement.daily_session.session_id, first.session.id);
});

test("date reads and logging prefer the active composition's session over an earlier duplicate", () => {
  seedPlan();
  const earlier = Number(db.prepare(`INSERT INTO sessions (date) VALUES (?)`).run(DATE).lastInsertRowid);
  const owned = Number(db.prepare(`INSERT INTO sessions (date) VALUES (?)`).run(DATE).lastInsertRowid);
  db.prepare(
    `INSERT INTO daily_session_compositions
       (version, session_id, date, source, status, title, items_json, request_fingerprint)
     VALUES (1, ?, ?, 'athlete_override', 'active', 'Owned session', '[]', ?)`
  ).run(owned, DATE, "a".repeat(64));

  assert.equal(repo.getSessionByDate(DATE).id, owned);
  const logged = repo.logSetByName({
    date: DATE,
    exercise: "Barbell Bench Press",
    weight: 185,
    reps: 6,
    day_number: 1,
  });
  assert.equal(logged.session_id, owned);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM logged_sets WHERE session_id = ?`).get(earlier).n, 0);
  assert.equal(repo.getSessionByDate(DATE).plan_day_id, null);
});

test("skip and undo target the active composition session across duplicate legacy rows", () => {
  seedPlan();
  const earlier = Number(db.prepare(`INSERT INTO sessions (date) VALUES (?)`).run(DATE).lastInsertRowid);
  const owned = Number(db.prepare(`INSERT INTO sessions (date) VALUES (?)`).run(DATE).lastInsertRowid);
  db.prepare(
    `INSERT INTO daily_session_compositions
       (version, session_id, date, source, status, title, items_json, request_fingerprint)
     VALUES (1, ?, ?, 'athlete_override', 'active', 'Owned session', '[]', ?)`
  ).run(owned, DATE, "b".repeat(64));
  db.prepare(`INSERT INTO session_skips (session_id, exercise) VALUES (?, 'Earlier-row decoy')`).run(earlier);

  const skipped = repo.skipExercise("Barbell Bench Press", DATE);
  const undone = repo.unskipExercise("Barbell Bench Press", DATE);

  assert.equal(skipped.session_id, owned);
  assert.equal(undone.session_id, owned);
  assert.equal(undone.removed, 1);
  assert.deepEqual(undone.skips, []);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM session_skips WHERE session_id = ?`).get(owned).n, 0);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM session_skips WHERE session_id = ?`).get(earlier).n, 1);
});

test("a finished or all-skipped session with no logged sets can still be replaced, and opens clean", () => {
  seedPlan();
  const finished = prepare({ date: DATE, source: "manual_plan", day_number: 1 });
  repo.skipExercise("Barbell Bench Press", DATE);
  repo.finishSession(finished.session.id, null);
  assert.ok(db.prepare(`SELECT finished_at FROM sessions WHERE id = ?`).get(finished.session.id).finished_at);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM session_skips WHERE session_id = ?`).get(finished.session.id).n, 1);

  // Walking away from a day you never lifted on and picking another is allowed —
  // the abandoned prescription's skips and finish stamp go with it.
  const replaced = prepare({ date: DATE, source: "manual_plan", day_number: 2, replace: true });
  assert.equal(replaced.reused, false);
  assert.equal(replaced.daily_session.version, 2);
  assert.equal(replaced.session_id, finished.session.id);
  assert.equal(db.prepare(`SELECT finished_at FROM sessions WHERE id = ?`).get(finished.session.id).finished_at, null);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM session_skips WHERE session_id = ?`).get(finished.session.id).n, 0);
  assert.equal(db.prepare(`SELECT plan_day_id FROM sessions WHERE id = ?`).get(finished.session.id).plan_day_id, replaced.daily_session.plan_day_id);

  // Athlete-authored words about the session still lock it.
  repo.finishSession(finished.session.id, "Shoulder felt off, stopped early.");
  assert.throws(
    () =>
      prepare({
        date: DATE,
        source: "athlete_override",
        replace: true,
        session: { name: "Different", why: "Changed", items: [] },
      }),
    (error) => error?.code === "daily_session_locked" && error.owner?.started === true && error.owner?.set_count === 0
  );
});

test("a cardio activity never locks the day, even when it matches the prescribed run", () => {
  seedPlan();
  prepare({
    date: DATE,
    source: "athlete_override",
    session: {
      name: "Strength",
      why: "Lift today.",
      items: [{ exercise: "Barbell Bench Press", sets: 3, rep_low: 6 }],
    },
  });
  repo.addActivity({ date: DATE, type: "run", duration_min: 25, distance_km: 4.5, text: "Easy run" });
  const changed = prepare({
    date: DATE,
    source: "athlete_override",
    replace: true,
    session: {
      name: "Other strength",
      why: "Changed before lifting.",
      items: [{ exercise: "Lat Pulldown", sets: 3, rep_low: 8 }],
    },
  });
  assert.equal(changed.daily_session.version, 2);

  // A synced run that matches the day's prescribed run is a completed activity in
  // its own row — it must not pin the athlete to the strength day it rode in on.
  const cardioDate = "2031-04-16";
  prepare({
    date: cardioDate,
    source: "athlete_override",
    session: {
      name: "Push + run",
      why: "Aerobic work.",
      items: [
        { exercise: "Barbell Bench Press", sets: 3, rep_low: 6 },
        { kind: "cardio", exercise: "Easy run", target_duration_min: 30, target_distance_km: 5 },
      ],
    },
  });
  repo.addActivity({ date: cardioDate, type: "run", duration_min: 31, distance_km: 5.1, text: "Easy run" });
  const switched = prepare({ date: cardioDate, source: "manual_plan", day_number: 2, replace: true });
  assert.equal(switched.reused, false);
  assert.equal(switched.daily_session.version, 2);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM activities WHERE date = ?`).get(cardioDate).n, 1);
});

test("strength item mode and target normalization is coherent", () => {
  repo.upsertExercise({ name: "Known Timer", mode: "timed" });
  repo.upsertExercise({ name: "Known Reps", mode: "reps" });
  const prepared = prepare({
    date: DATE,
    source: "athlete_override",
    session: {
      name: "Modes",
      why: "Test prescriptions.",
      items: [
        { exercise: "Known Timer", sets: 2, target_seconds: 45 },
        { exercise: "Unknown Timer", sets: 2, target_seconds: 30 },
        { exercise: "Target reps", sets: 2, target_reps: 8 },
      ],
    },
  });
  assert.deepEqual(
    prepared.daily_session.items.map(({ mode, rep_low, rep_high, target_seconds }) => ({
      mode,
      rep_low,
      rep_high,
      target_seconds,
    })),
    [
      { mode: "timed", rep_low: null, rep_high: null, target_seconds: 45 },
      { mode: "timed", rep_low: null, rep_high: null, target_seconds: 30 },
      { mode: "reps", rep_low: 8, rep_high: 8, target_seconds: null },
    ]
  );

  for (const session of [
    { items: [{ exercise: "Known Reps", mode: "timed", sets: 2, target_seconds: 30 }] },
    { items: [{ exercise: "No reps", sets: 2 }] },
    { items: [{ exercise: "No seconds", mode: "timed", sets: 2 }] },
  ]) {
    assert.throws(
      () =>
        prepare({
          date: "2031-04-17",
          source: "athlete_override",
          session: { name: "Invalid", why: "Invalid prescription.", ...session },
        }),
      /mode conflicts|positive rep target|target_seconds must be positive/
    );
  }
});

test("athlete override may deliberately open an empty session but adaptive plan may not", () => {
  const open = prepare({ date: DATE, source: "athlete_override", session: { items: [] } });
  assert.equal(open.daily_session.title, "Open session");
  assert.deepEqual(open.daily_session.items, []);

  const otherDate = "2031-04-18";
  repo.savePlanDay(1, "Empty template", null, []);
  // An empty template day is an ABSENCE ("nothing to build for this date"), not a
  // malformed request — it carries the code the preview surfaces answer with null.
  assert.throws(() => prepare({ date: otherDate, source: "adaptive_plan" }), (error) => {
    assert.equal(error.code, "daily_session_no_template");
    assert.match(error.message, /no weekly template day is available/);
    return true;
  });
});

test("trust boundary rejects malformed payloads and bounds untrusted fields", () => {
  seedPlan();
  assert.throws(() => repo.prepareDailySession({ date: "2031-02-31" }), /valid calendar date/);
  assert.throws(
    () =>
      repo.prepareDailySession({
        date: DATE,
        source: "athlete_override",
        session: { name: "Bad", items: [{ exercise: "Run", kind: "cardio" }] },
      }),
    /needs a duration or distance/
  );
  assert.throws(
    () => repo.prepareDailySession({ date: DATE, source: "unknown", session: suggestedSession() }),
    /unsupported/
  );

  assert.throws(
    () => repo.prepareDailySession({ date: DATE, source: "agent_suggest", session: suggestedSession() }),
    /requires a completed session-suggest agent_job_id.*athlete_override/
  );

  const result = prepare({
    date: DATE,
    source: "athlete_override",
    provenance: JSON.parse('{"safe":"yes","__proto__":"drop","prototype":"drop","constructor":"drop"}'),
    session: {
      name: "x".repeat(500),
      focus: "y".repeat(500),
      why: "z".repeat(2000),
      est_minutes: 99999,
      items: [
        {
          exercise: "Brand New Lift",
          sets: 999,
          rep_low: 500,
          rep_high: 5,
          target_weight: null,
          note: "n".repeat(2000),
        },
        { kind: "cardio", exercise: "Long outing", target_duration_min: 999 },
      ],
    },
  });
  const item = result.daily_session.items[0];
  assert.equal(result.daily_session.title.length, 120);
  assert.equal(result.daily_session.focus.length, 160);
  assert.equal(result.daily_session.why.length, 600);
  assert.equal(result.daily_session.est_minutes, 360);
  assert.equal(item.sets, 20);
  assert.deepEqual([item.rep_low, item.rep_high], [5, 100]);
  assert.equal(item.target_weight, null);
  assert.equal(item.note.length, 500);
  assert.equal(result.daily_session.items[1].target_duration_min, 360);
  assert.deepEqual(result.daily_session.provenance, { safe: "yes" });
});

test("legacy sessions still read and log with an additive null daily_session", () => {
  seedPlan();
  const logged = repo.logSetByName({
    date: DATE,
    exercise: "Barbell Bench Press",
    weight: 175,
    reps: 6,
    day_number: 1,
  });
  const session = repo.getSessionDetail(logged.session_id);
  assert.equal(session.daily_session, null);
  assert.equal(session.sets.length, 1);
  assert.equal(session.plan_day_id, repo.getPlanDay(1).id);
});

// A composition is a SNAPSHOT of the plan day taken when the athlete opened the session.
// Nothing re-took it, so a plan change applied later (chat, the boundary pass) landed on
// the template while Today kept showing the movements already handed over — the athlete
// read a confirmation and then trained the old session.
test("a plan change to an unstarted prepared day is re-taken into that day's session", () => {
  seedPlan();
  const prepared = prepareDailySessionUseCase({ date: DATE, source: "manual_plan", day_number: 1 });
  const before = repo.getActiveDailySession(DATE);
  assert.ok(before.items.some((item) => item.exercise === "Barbell Bench Press"));

  repo.savePlanDay(1, "Push + hinge", "Chest and posterior chain", [
    { exercise: "Barbell Deadlift", sets: 3, rep_low: 3, rep_high: 5, target_weight: 315 },
  ]);
  assert.ok(
    repo.getActiveDailySession(DATE).items.some((item) => item.exercise === "Barbell Bench Press"),
    "the snapshot is stale until something re-takes it"
  );

  const refreshed = repo.refreshPreparedDayForPlanChange({ date: DATE, day_numbers: [1] });
  assert.equal(refreshed.refreshed, true);
  assert.equal(refreshed.day_number, 1);

  const after = repo.getActiveDailySession(DATE);
  assert.notEqual(Number(after.id), Number(before.id), "a new version supersedes the stale one");
  assert.equal(Number(after.session_id), Number(prepared.session.id), "the same workout session is carried forward");
  assert.ok(after.items.every((item) => item.exercise !== "Barbell Bench Press"));
  assert.ok(after.items.some((item) => item.exercise === "Barbell Deadlift"));
  assert.equal(
    db.prepare(`SELECT status FROM daily_session_compositions WHERE id = ?`).get(before.id).status,
    "superseded"
  );
});

test("a session the athlete has already logged against is left exactly as it is", () => {
  seedPlan();
  prepareDailySessionUseCase({ date: DATE, source: "manual_plan", day_number: 1 });
  const before = repo.getActiveDailySession(DATE);
  repo.logSetByName({ date: DATE, exercise: "Barbell Bench Press", weight: 185, reps: 5, day_number: 1 });

  repo.savePlanDay(1, "Push + hinge", "Chest and posterior chain", [
    { exercise: "Barbell Deadlift", sets: 3, rep_low: 3, rep_high: 5, target_weight: 315 },
  ]);
  const refreshed = repo.refreshPreparedDayForPlanChange({ date: DATE, day_numbers: [1] });
  assert.equal(refreshed.refreshed, false);
  assert.equal(refreshed.reason, "session_started");
  assert.equal(Number(repo.getActiveDailySession(DATE).id), Number(before.id), "the card never changes mid-session");
});

test("a plan change never reopens a day the athlete already finished, even with no logged sets", () => {
  seedPlan();
  const prepared = prepareDailySessionUseCase({ date: DATE, source: "manual_plan", day_number: 1 });
  repo.skipExercise("Barbell Bench Press", DATE);
  repo.finishSession(prepared.session.id, null);
  const before = repo.getActiveDailySession(DATE);
  assert.ok(db.prepare(`SELECT finished_at FROM sessions WHERE id = ?`).get(prepared.session.id).finished_at);

  repo.savePlanDay(1, "Push + hinge", "Chest and posterior chain", [
    { exercise: "Barbell Deadlift", sets: 3, rep_low: 3, rep_high: 5, target_weight: 315 },
  ]);
  const refreshed = repo.refreshPreparedDayForPlanChange({ date: DATE, day_numbers: [1] });
  assert.equal(refreshed.refreshed, false);
  assert.equal(refreshed.reason, "session_finished");
  assert.equal(Number(repo.getActiveDailySession(DATE).id), Number(before.id), "the finished card never changes");
  assert.ok(
    db.prepare(`SELECT finished_at FROM sessions WHERE id = ?`).get(prepared.session.id).finished_at,
    "the finish stamp survives — this caller is a plan edit, never the athlete asking to redo the day"
  );
  assert.equal(
    db.prepare(`SELECT COUNT(*) AS n FROM session_skips WHERE session_id = ?`).get(prepared.session.id).n,
    1,
    "skips survive too — nothing about the finished day is cleared"
  );
});

test("a plan change on a day this date does not hold leaves the prepared session alone", () => {
  seedPlan();
  prepareDailySessionUseCase({ date: DATE, source: "manual_plan", day_number: 1 });
  const before = repo.getActiveDailySession(DATE);
  const refreshed = repo.refreshPreparedDayForPlanChange({ date: DATE, day_numbers: [2] });
  assert.equal(refreshed.refreshed, false);
  assert.equal(refreshed.reason, "day_not_changed");
  assert.equal(Number(repo.getActiveDailySession(DATE).id), Number(before.id));
});
