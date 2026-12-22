import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { db, legacyDraft, repo, resetTables, seedWeight } from "./_seed.js";
import { isPlanProposalResult } from "../dist/agent-contracts.js";
import { applyDueAnnouncedDecisions, applyProposalWithAutonomy } from "../dist/domain/brain/autonomy-service.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";

beforeEach(() => {
  resetTables(
    "brain_expectations",
    "brain_rollbacks",
    "brain_decisions",
    "movement_tolerance_observations",
    "training_symptom_events",
    "daily_session_outcomes",
    "daily_session_decisions",
    "daily_session_compositions",
    "recovery_cycles",
    "strength_objectives",
    "logged_sets",
    "sessions",
    "activities",
    "plan_proposals",
    "plan_items",
    "plan_days",
    "exercises"
  );
});

function seedPlan(name = "Temporal Bench Press") {
  repo.savePlanDay(1, "Push", "Chest", [{ exercise: name, sets: 3, rep_low: 6, rep_high: 8, target_weight: 100 }]);
}

// The fingerprint gate, which a draft without its own premise still has.
function createFreshnessProposal(instruction = "bounded freshness") {
  return legacyDraft(repo.createProposal("stub", instruction, "", {
    summary: "A bounded target step.",
    changes: [
      {
        day_number: 1,
        exercise: "Temporal Bench Press",
        target_weight: 105,
        reason: "The current picture supports this.",
      },
    ],
  }));
}

test("historical proposal reasons require structured provenance at agent acceptance", () => {
  const base = {
    summary: "A dated adjustment.",
    as_of_date: "2026-07-17",
    changes: [
      {
        day_number: 1,
        exercise: "Temporal Bench Press",
        target_weight: 105,
        reason: "Yesterday's clean sets earned a small step.",
      },
    ],
  };
  assert.equal(isPlanProposalResult(base), false);
  assert.equal(
    isPlanProposalResult({
      ...base,
      changes: [
        {
          ...base.changes[0],
          reason_provenance: {
            reason_code: "top_of_range",
            evidence_date: "2026-07-16",
            as_of_date: "2026-07-17",
            source_ref_type: "session",
            source_ref_key: "2026-07-16",
          },
        },
      ],
    }),
    true
  );
});

test("July 16 evidence stays absolutely anchored through July 17 proposal, July 20 apply, and later render", () => {
  seedPlan();
  const raw = db
    .prepare(
      `INSERT INTO plan_proposals
        (created_at, agent, instruction, raw_output, parsed_json, status)
       VALUES ('2026-07-17 12:00:00', 'legacy', 'dated proposal', '', ?, 'applied')`
    )
    .run(
      JSON.stringify({
        summary: "A small step after yesterday.",
        changes: [
          {
            day_number: 1,
            exercise: "Temporal Bench Press",
            target_weight: 105,
            reason: "Yesterday's clean sets earned a small step.",
          },
        ],
      })
    );
  const proposalId = Number(raw.lastInsertRowid);
  repo.recordDecision({
    effective_date: "2026-07-20",
    kind: "training_target",
    domain: "training",
    summary: "A small step after yesterday.",
    rationale: "Yesterday's clean sets earned a small step.",
    source: "legacy",
    source_ref_type: "plan_proposal",
    source_ref_key: String(proposalId),
    status: "applied",
    autonomy_tier: "quiet_apply",
    risk_class: "low",
    reversible: true,
    input_fingerprint: null,
    context: {},
    action: {
      plan_proposal_id: proposalId,
      changes: [{ day_number: 1, exercise: "Temporal Bench Press", target_weight: 105 }],
    },
    specialist: null,
    applied_at: "2026-07-20T12:00:00Z",
    reverted_at: null,
    superseded_by: null,
    evaluator_version: null,
  });
  // The applied decision's numbers are on the plan — a note is only rendered over the
  // prescription its own decision wrote (decorateAccountablePlan).
  db.prepare(`UPDATE plan_items SET target_weight = 105`).run();

  const proposal = repo.getProposal(proposalId);
  assert.match(proposal.parsed.changes[0].reason, /July 16, 2026/);
  assert.doesNotMatch(proposal.parsed.changes[0].reason, /yesterday/i);
  assert.deepEqual(proposal.parsed.changes[0].reason_provenance, {
    reason_code: "training_evidence",
    evidence_date: "2026-07-16",
    as_of_date: "2026-07-17",
    source_ref_type: "training_evidence_snapshot",
    source_ref_key: "",
  });

  const rendered = repo.getPlanDay(1).items[0];
  assert.match(rendered.brain_change_summary, /July 16, 2026/);
  assert.equal(rendered.brain_change_reason, null, "a change with no per-item reason does not inherit the week's rationale");
  assert.doesNotMatch(`${rendered.brain_change_summary}`, /yesterday/i);
});

test("changed training evidence blocks autonomous apply with a review hold", () => {
  seedPlan();
  const proposal = repo.createProposal("stub", "freshness CAS", "", {
    summary: "A bounded target step.",
    changes: [
      {
        day_number: 1,
        exercise: "Temporal Bench Press",
        target_weight: 105,
        reason: "Two clean exposures support this.",
      },
    ],
  });
  legacyDraft(proposal);
  repo.logSetByName({
    exercise: "Temporal Bench Press",
    weight: 100,
    reps: 8,
    rir: 2,
    date: localDateISO(),
  });

  const result = applyProposalWithAutonomy(proposal.id, { requested_tier: "quiet_apply" });
  assert.equal(result.applied, false);
  assert.equal(result.review_required, true);
  assert.equal(result.review_reason_code, "stale_snapshot");
  assert.equal(result.proposal.status, "draft");
  assert.deepEqual(result.decision.context.proposal_freshness.changed_components, ["training"]);
});

test("proposal freshness covers injury, recovery, goals, and session notes", () => {
  const cases = [
    {
      label: "injury",
      mutate: () =>
        repo.addContextEvent({
          kind: "injury",
          title: "Right knee",
          start_date: localDateISO(),
          meta: { area: "knee" },
        }),
      component: "context",
    },
    {
      label: "recovery",
      mutate: () => repo.addCheckin(localDateISO(), { energy: 2, sleep_feel: 2, soreness: 3 }),
      component: "context",
    },
    {
      label: "goal",
      mutate: () => repo.setProfile({ goal_weight_lb: 180, goal_date: "2026-12-01" }),
      component: "context",
    },
    {
      label: "session note",
      mutate: () =>
        db.prepare(`INSERT INTO sessions (date, notes, kind) VALUES (?, 'Knee felt unstable', 'strength')`).run(
          localDateISO()
        ),
      component: "training",
    },
  ];

  for (const scenario of cases) {
    resetTables(
      "brain_expectations",
      "brain_rollbacks",
      "brain_decisions",
      "movement_tolerance_observations",
      "training_symptom_events",
      "daily_session_outcomes",
      "daily_session_decisions",
      "daily_session_compositions",
      "recovery_cycles",
      "logged_sets",
      "sessions",
      "activities",
      "plan_proposals",
      "plan_items",
      "plan_days",
      "exercises",
      "context_events",
      "checkins"
    );
    seedPlan();
    const proposal = legacyDraft(repo.createProposal("stub", `freshness ${scenario.label}`, "", {
      summary: "A bounded target step.",
      changes: [
        {
          day_number: 1,
          exercise: "Temporal Bench Press",
          target_weight: 105,
          reason: "The current picture supports this.",
        },
      ],
    }));
    scenario.mutate();
    const freshness = repo.verifyProposalEvidenceFreshness(proposal.parsed, localDateISO());
    assert.equal(freshness.status, "changed", scenario.label);
    assert.ok(freshness.changed_components.includes(scenario.component), scenario.label);
  }
});

test("proposal freshness includes symptom lifecycle and movement-tolerance facts", () => {
  const today = localDateISO();
  const cases = [
    {
      label: "symptom creation",
      setup: () => null,
      mutate: () => repo.reportTrainingSymptom({ area_text: "left shoulder", onset_on: today }),
    },
    {
      label: "symptom resolution",
      setup: () => repo.reportTrainingSymptom({ area_text: "left shoulder", onset_on: today }),
      mutate: (symptom) => repo.resolveTrainingSymptom(symptom.id, today),
    },
    {
      label: "symptom recurrence",
      setup: () => {
        const symptom = repo.reportTrainingSymptom({ area_text: "left shoulder", onset_on: today });
        repo.resolveTrainingSymptom(symptom.id, today);
        return symptom;
      },
      mutate: (symptom) => repo.recurTrainingSymptom(symptom.id, { on: today, movement: "Temporal Bench Press" }),
    },
    {
      label: "movement tolerance",
      setup: () => repo.reportTrainingSymptom({ area_text: "left shoulder", onset_on: today }),
      mutate: (symptom) =>
        repo.recordMovementTolerance({
          symptom_event_id: symptom.id,
          movement: "Temporal Bench Press",
          observed_on: today,
          pain_free: true,
        }),
    },
  ];

  for (const scenario of cases) {
    resetTables(
      "movement_tolerance_observations",
      "training_symptom_events",
      "plan_proposals",
      "plan_items",
      "plan_days",
      "exercises"
    );
    seedPlan();
    const subject = scenario.setup();
    const proposal = createFreshnessProposal(`freshness ${scenario.label}`);
    scenario.mutate(subject);
    const freshness = repo.verifyProposalEvidenceFreshness(proposal.parsed, today);
    assert.equal(freshness.status, "changed", scenario.label);
    assert.ok(freshness.changed_components.includes("training"), scenario.label);
  }
});

test("proposal freshness includes recovery-cycle scheduling and lifecycle status", () => {
  const today = localDateISO();
  const schedule = () =>
    repo.scheduleRecoveryCycle({
      effective_on: today,
      recheck_on: addDaysISO(today, 2),
      exit_on: addDaysISO(today, 3),
      overlay: { version: 1, working_set_fraction: 0.5, effort: "easy" },
      reason: "Temporary easy work",
    });

  seedPlan();
  const beforeSchedule = createFreshnessProposal("freshness recovery schedule");
  schedule();
  assert.deepEqual(repo.verifyProposalEvidenceFreshness(beforeSchedule.parsed, today).changed_components, ["training"]);

  resetTables("recovery_cycles", "plan_proposals", "plan_items", "plan_days", "exercises");
  seedPlan();
  const cycle = schedule();
  const beforeActivation = createFreshnessProposal("freshness recovery status");
  repo.activateRecoveryCycle(cycle.id, today);
  assert.deepEqual(repo.verifyProposalEvidenceFreshness(beforeActivation.parsed, today).changed_components, ["training"]);
});

test("proposal freshness includes bounded plan-relevant daily outcome facts", () => {
  const today = localDateISO();
  seedPlan();
  const sessionId = Number(db.prepare(`INSERT INTO sessions (date, kind) VALUES (?, 'strength')`).run(today).lastInsertRowid);
  const compositionId = Number(
    db
      .prepare(
        `INSERT INTO daily_session_compositions
          (version, session_id, date, source, status, title, items_json, request_fingerprint)
         VALUES (1, ?, ?, 'manual_plan', 'active', 'Outcome fixture', '[]', 'outcome-fixture')`
      )
      .run(sessionId, today).lastInsertRowid
  );
  const baseline = {
    schema_version: 2,
    confidence: "moderate",
    reason_codes: ["partial_session"],
    confounders: [],
    completed: [],
    substituted: [],
    skipped: ["Temporal Bench Press"],
    reordered: false,
    dose_context: { comparable: false, partial: true, non_comparable_reasons: ["partial"] },
    feedback: { soreness: null, performance: null, joint_pain: null },
    dose_evidence: [],
  };
  db.prepare(
    `INSERT INTO daily_session_outcomes
      (composition_id, session_id, date, status, facts_json)
     VALUES (?, ?, ?, 'in_progress', ?)`
  ).run(compositionId, sessionId, today, JSON.stringify(baseline));
  const proposal = createFreshnessProposal("freshness daily outcome");

  db.prepare(`UPDATE daily_session_outcomes SET facts_json = ? WHERE composition_id = ?`).run(
    JSON.stringify({
      ...baseline,
      confidence: "high",
      reason_codes: ["completed_as_suggested"],
      completed: ["Temporal Bench Press"],
      skipped: [],
      dose_context: { comparable: true, partial: false, non_comparable_reasons: [] },
    }),
    compositionId
  );
  assert.deepEqual(repo.verifyProposalEvidenceFreshness(proposal.parsed, today).changed_components, ["training"]);
});

test("proposal freshness includes the active user-owned strength objective lifecycle", () => {
  const cases = [
    {
      label: "create",
      setup: () => null,
      mutate: () =>
        repo.setStrengthObjective({
          exercise: "Temporal Bench Press",
          target_kind: "explicit_est_1rm",
          target_est_1rm: 150,
        }),
    },
    {
      label: "change",
      setup: () =>
        repo.setStrengthObjective({
          exercise: "Temporal Bench Press",
          target_kind: "explicit_est_1rm",
          target_est_1rm: 150,
        }),
      mutate: (objective) =>
        db.prepare(`UPDATE strength_objectives SET target_est_1rm = 155 WHERE id = ?`).run(objective.id),
    },
    {
      label: "supersede",
      setup: () =>
        repo.setStrengthObjective({
          exercise: "Temporal Bench Press",
          target_kind: "explicit_est_1rm",
          target_est_1rm: 150,
        }),
      mutate: (objective) => repo.setStrengthObjectiveStatus(objective.id, "archived"),
    },
  ];
  for (const scenario of cases) {
    resetTables("strength_objectives", "plan_proposals", "plan_items", "plan_days", "exercises");
    seedPlan();
    const objective = scenario.setup();
    const proposal = createFreshnessProposal(`objective ${scenario.label}`);
    scenario.mutate(objective);
    const freshness = repo.verifyProposalEvidenceFreshness(proposal.parsed, localDateISO());
    assert.equal(freshness.status, "changed", scenario.label);
    assert.ok(freshness.changed_components.includes("context"), scenario.label);
  }
});

test("proposal plan fingerprint includes item rationale and exercise authority fields", () => {
  const cases = [
    {
      label: "plan item note",
      mutate: () => db.prepare(`UPDATE plan_items SET note = 'Use a controlled pause'`).run(),
    },
    {
      label: "exercise muscle group",
      mutate: () => db.prepare(`UPDATE exercises SET muscle_group = 'shoulders'`).run(),
    },
    {
      label: "exercise equipment",
      mutate: () => db.prepare(`UPDATE exercises SET equipment = 'a cable machine'`).run(),
    },
  ];
  for (const scenario of cases) {
    resetTables("plan_proposals", "plan_items", "plan_days", "exercises");
    seedPlan();
    const proposal = createFreshnessProposal(`plan authority ${scenario.label}`);
    scenario.mutate();
    assert.deepEqual(
      repo.verifyProposalEvidenceFreshness(proposal.parsed, localDateISO()).changed_components,
      ["plan"],
      scenario.label
    );
  }
});

test("new proposal evidence dates are server-owned and strictly calendar-valid", () => {
  seedPlan();
  const payload = {
    summary: "A bounded target step.",
    changes: [
      {
        day_number: 1,
        exercise: "Temporal Bench Press",
        target_weight: 105,
        reason: "The current picture supports this.",
      },
    ],
  };
  assert.throws(
    () => repo.createProposal("stub", "future bypass", "", { ...payload, as_of_date: "2099-01-01" }),
    /server date/
  );
  assert.throws(
    () => repo.createProposal("stub", "stale bypass", "", { ...payload, as_of_date: "2020-01-01" }),
    /server date/
  );
  assert.throws(
    () => repo.createProposal("stub", "invalid calendar", "", { ...payload, as_of_date: "2034-99-99" }),
    /server date/
  );
  assert.throws(
    () =>
      repo.createProposal("stub", "future evidence", "", {
        ...payload,
        changes: [
          {
            ...payload.changes[0],
            reason_provenance: {
              reason_code: "training_evidence",
              evidence_date: "2099-01-01",
              as_of_date: localDateISO(),
            },
          },
        ],
      }),
    /cannot be after/
  );
});

test("relative comparable-exposure progression prose is dated before plan persistence", () => {
  seedPlan();
  repo.logSetByName({
    date: localDateISO(),
    exercise: "Temporal Bench Press",
    weight: 100,
    reps: 8,
    day_number: null,
  });
  const proposal = repo.createProposal("stub", "relative progression rationale", "", {
    summary: "Hold this dose.",
    changes: [
      {
        day_number: 1,
        exercise: "Temporal Bench Press",
        target_weight: 105,
        reason: "The last two comparable exposures came in under this dose — hold it here and let the movement catch up.",
      },
    ],
  });
  assert.equal(
    applyProposalWithAutonomy(proposal.id, { requested_tier: "quiet_apply", explicit_user_request: true }).applied
      .length,
    1
  );
  const reason = repo.getPlanDay(1).items[0].brain_change_reason;
  assert.doesNotMatch(reason, /\blast two comparable exposures\b/i);
  assert.match(reason, /\btwo comparable exposures through [A-Z][a-z]+ \d{1,2}, \d{4}\b/);
});

test("moving session, recovery, performance, and exposure prose is anchored before plan persistence", () => {
  seedPlan();
  const evidenceDate = addDaysISO(localDateISO(), -1);
  const cases = [
    "The previous session and prior comparable exposure support this step.",
    "Recent soreness, recent recovery, and recent performance support holding here.",
    "The last session followed recent exposures and previous comparable sets.",
    "The last exposure and prior recovery support this dose.",
  ];
  let target = 100;
  for (const reason of cases) {
    target += 5;
    const proposal = repo.createProposal("stub", "durable rationale", "", {
      summary: reason,
      changes: [
        {
          day_number: 1,
          exercise: "Temporal Bench Press",
          target_weight: target,
          reason,
          reason_provenance: {
            reason_code: "training_evidence",
            evidence_date: evidenceDate,
            as_of_date: localDateISO(),
          },
        },
      ],
    });
    assert.equal(
      applyProposalWithAutonomy(proposal.id, { requested_tier: "quiet_apply", explicit_user_request: true }).applied
        .length,
      1
    );
    const stored = repo.getPlanDay(1).items[0].brain_change_reason;
    assert.doesNotMatch(
      stored,
      /\b(?:previous|prior|last) session\b|\b(?:recent|last|previous|prior) (?:soreness|recovery|performance|exposures?)\b|\bprevious comparable sets\b/i
    );
    assert.match(stored, /[A-Z][a-z]+ \d{1,2}, \d{4}/);
  }
});

test("presentation-only rows do not invalidate proposal evidence", () => {
  seedPlan();
  const proposal = repo.createProposal("stub", "presentation stability", "", {
    summary: "A bounded target step.",
    changes: [
      {
        day_number: 1,
        exercise: "Temporal Bench Press",
        target_weight: 105,
        reason: "The current picture supports this.",
      },
    ],
  });
  db.prepare(
    `INSERT INTO insights (kind, text, status) VALUES ('continuity', 'A different rendering sentence.', 'new')`
  ).run();
  db.prepare(
    `INSERT INTO diagnostic_events (source, kind, level, fingerprint, message)
     VALUES ('process', 'test_telemetry', 'warning', 'proposal-noise', 'Regenerable operator telemetry')`
  ).run();
  assert.equal(repo.verifyProposalEvidenceFreshness(proposal.parsed, localDateISO()).status, "current");
});

test("changed PLAN evidence compare-and-set blocks an already announced boundary apply", () => {
  seedPlan();
  const proposal = repo.createProposal("stub", "boundary freshness CAS", "", {
    summary: "A bounded target step.",
    changes: [
      {
        day_number: 1,
        exercise: "Temporal Bench Press",
        target_weight: 105,
        reason: "The recorded exposures support this.",
      },
    ],
  });
  legacyDraft(proposal);
  const scheduled = applyProposalWithAutonomy(proposal.id, { requested_tier: "announce" });
  assert.equal(scheduled.announced, true);
  // The rows this draft edits moved under it — the real premise change.
  repo.savePlanDay(1, "Push", "Chest", [
    { exercise: "Temporal Bench Press", sets: 4, rep_low: 5, rep_high: 6, target_weight: 100 },
  ]);

  const boundary = applyDueAnnouncedDecisions(scheduled.effective_date);
  assert.deepEqual(boundary.applied, []);
  assert.deepEqual(boundary.failed, [scheduled.decision.id]);
  const held = repo.getBrainDecision(scheduled.decision.id);
  assert.equal(held.status, "review");
  assert.equal(held.context.review_reason_code, "stale_snapshot");
  assert.ok(held.context.proposal_freshness.changed_components.includes("plan"));
  assert.equal(repo.getProposal(proposal.id).status, "draft");
});

test("a bounded agent draft stale only by TRAINING drift is rebased once at the boundary, not set aside", () => {
  repo.setSettings({ lead_mode: "lead" });
  seedPlan();
  const proposal = createFreshnessProposal("weekly auto-evolution");
  const scheduled = applyProposalWithAutonomy(proposal.id, { requested_tier: "announce" });
  assert.equal(scheduled.announced, true);
  // A daily trainer logs — the training component moves, the plan does not.
  repo.logSetByName({ exercise: "Temporal Bench Press", weight: 100, reps: 8, rir: 2, date: localDateISO() });

  applyDueAnnouncedDecisions(scheduled.effective_date);
  assert.equal(repo.getProposal(proposal.id).status, "superseded", "the stale draft is retired");
  const [receipt] = regenerationReceipts();
  assert.ok(receipt, "a receipt names why");
  assert.equal(receipt.context.producer_key, "rebase:stub");
  assert.deepEqual(receipt.context.changed_components, ["training"]);
  const replacementId = Number(receipt.action.regenerated_proposal_id);
  const replacement = repo.getProposal(replacementId);
  assert.ok(replacement, "the same change was re-stamped as a fresh draft");
  assert.equal(replacement.parsed.changes[0].target_weight, 105);
  assert.equal(repo.verifyProposalEvidenceFreshness(replacement.parsed, localDateISO()).status, "current");
  assert.notEqual(repo.getBrainDecision(scheduled.decision.id).status, "review", "nothing is asked of the athlete");

});

test("legacy proposals remain explicitly applicable and report unverified freshness", () => {
  seedPlan();
  const raw = db
    .prepare(`INSERT INTO plan_proposals (agent, instruction, raw_output, parsed_json) VALUES ('legacy', '', '', ?)`)
    .run(
      JSON.stringify({
        summary: "Legacy target.",
        changes: [
          { day_number: 1, exercise: "Temporal Bench Press", target_weight: 105, reason: "A conservative step." },
        ],
      })
    );
  const result = repo.applyProposal(Number(raw.lastInsertRowid));
  assert.equal(result.ok, true);
  assert.equal(result.proposal_freshness.status, "unverified");
  assert.equal(repo.getPlanDay(1).items[0].target_weight, 105);
});

test("an explicitly scheduled legacy proposal compares its scheduling snapshot and applies at the boundary", () => {
  seedPlan();
  const rawParsed = {
    summary: "Legacy target.",
    changes: [
      {
        day_number: 1,
        exercise: "Temporal Bench Press",
        target_weight: 105,
        reason: "A conservative step.",
      },
    ],
  };
  const raw = db
    .prepare(`INSERT INTO plan_proposals (agent, instruction, raw_output, parsed_json) VALUES ('legacy', '', '', ?)`)
    .run(JSON.stringify(rawParsed));
  const proposalId = Number(raw.lastInsertRowid);
  const scheduled = applyProposalWithAutonomy(proposalId, {
    requested_tier: "announce",
    explicit_user_request: true,
  });
  assert.equal(scheduled.announced, true);
  assert.match(scheduled.decision.context.proposal_evidence.fingerprint, /^[a-f0-9]{64}$/);
  assert.deepEqual(
    JSON.parse(db.prepare(`SELECT parsed_json FROM plan_proposals WHERE id = ?`).get(proposalId).parsed_json),
    rawParsed,
    "scheduling does not rewrite the immutable legacy payload"
  );

  const boundary = applyDueAnnouncedDecisions(scheduled.effective_date);
  assert.deepEqual(boundary.failed, []);
  assert.deepEqual(boundary.applied, [scheduled.decision.id]);
  assert.equal(repo.getProposal(proposalId).status, "applied");
  assert.equal(repo.getPlanDay(1).items[0].target_weight, 105);
});

test("a new-exercise baseline cue is persisted exactly once", () => {
  seedPlan("Temporal Back Squat");
  const proposal = repo.createProposal("stub", "rotate", "", {
    summary: "A close variation.",
    changes: [
      {
        day_number: 1,
        swap: { from: "Temporal Back Squat", to: "Temporal Front Squat" },
        reason: "Rotate the pattern; start light and log your actual working value.",
      },
    ],
  });
  assert.equal(repo.applyProposal(proposal.id).ok, true);
  const note = String(repo.getPlanDay(1).items[0].note);
  assert.equal((note.match(/start light/gi) ?? []).length, 1);
  assert.equal((note.match(/log your actual/gi) ?? []).length, 1);
  const decision = repo.listBrainDecisions({ limit: 10 }).find((item) => item.source_ref_key === String(proposal.id));
  assert.equal(decision.action.changes[0].reason_provenance.reason_code, "training_evidence");
  assert.equal(decision.action.proposal_evidence.fingerprint, proposal.parsed.proposal_truth.evidence.fingerprint);
});

test("athlete-facing decision rationale and Undo identifiers remain escaped", () => {
  const source = readFileSync(new URL("../src/client/today-cards-client.ts", import.meta.url), "utf8");
  // `note` is item.note after the card retires a fossilized "start light" clause;
  // a card never prints the decision-level essay or a copied Undo.
  assert.match(source, /const note = todayCardsCleanNote\(item\.note,/);
  assert.match(source, /todayCardsItemCue\(item, note\)/);
  assert.doesNotMatch(source, /data-decision-undo/);
  assert.doesNotMatch(source, /class="ex-flag"\$\{escHtml\(item\.brain_change/);

  const surface = readFileSync(new URL("../src/client/today-plan-surface-renderer.ts", import.meta.url), "utf8");
  assert.match(surface, /item\.brain_change_summary/);
  assert.match(surface, /\besc\(line\.summary\)/);
  // The Undo button is the shared decision-undo component, which escapes the id
  // (test/decisionUndo.test.js renders a hostile id).
  assert.match(surface, /CairnDecisionUndo\.buttonHtml\(\{ id: line\.decision_id \}\)/);
});

// ---- accountable provenance: what the athlete can actually SEE about a change ----
// The plan surface decorates items from `action.changes` on the ledger. A targeted
// apply always wrote that array; a RESTRUCTURE (parsed.days -> replacePlan) recorded
// only `action.days`, so the one change big enough to halve someone's sets arrived
// with no per-movement provenance anywhere in the app.

test("a restructure records per-movement before/after changes in the shape the plan surface reads", () => {
  seedPlan();
  repo.savePlanDay(1, "Push", "Chest", [
    { exercise: "Temporal Bench Press", sets: 4, rep_low: 6, rep_high: 8, target_weight: 100 },
    { exercise: "Temporal Overhead Press", sets: 3, rep_low: 8, rep_high: 10, target_weight: 60 },
  ]);

  const proposal = repo.createProposal("stub", "pull the volume back", "", {
    summary: "Volume comes down while sleep recovers.",
    rationale: "Two short nights in a row, so the block gets lighter before it gets heavier.",
    days: [
      {
        day_number: 1,
        name: "Push",
        focus: "Chest",
        items: [
          {
            exercise: "Temporal Bench Press",
            sets: 2,
            rep_low: 6,
            rep_high: 8,
            target_weight: 100,
            reason: "Half the sets while sleep catches up.",
          },
          { exercise: "Temporal Overhead Press", sets: 3, rep_low: 8, rep_high: 10, target_weight: 60 },
        ],
      },
    ],
  });
  assert.equal(repo.applyProposal(proposal.id).ok, true);

  const decision = repo.listBrainDecisions({ limit: 10 }).find((d) => d.source_ref_key === String(proposal.id));
  assert.ok(decision, "the restructure recorded a decision");
  const changes = decision.action.changes;
  assert.ok(Array.isArray(changes), "a restructure now records action.changes");
  assert.deepEqual(
    changes.map((c) => c.exercise),
    ["Temporal Bench Press"],
    "only the movement that actually moved is recorded"
  );
  const bench = changes[0];
  assert.equal(bench.day_number, 1);
  assert.equal(bench.change, "updated");
  assert.equal(bench.sets, 2, "after-values stay at the top level");
  assert.equal(bench.before.sets, 4, "the prescription it overwrote rides in `before`");
  assert.equal(bench.before.target_weight, 100);
  assert.match(bench.reason, /Half the sets/);
});

test("a restructure's provenance reaches the plan item the athlete is looking at", () => {
  seedPlan();
  const proposal = repo.createProposal("stub", "pull the volume back", "", {
    summary: "Volume comes down while sleep recovers.",
    rationale: "Two short nights in a row.",
    days: [
      {
        day_number: 1,
        name: "Push",
        focus: "Chest",
        items: [
          {
            exercise: "Temporal Bench Press",
            sets: 1,
            rep_low: 6,
            rep_high: 8,
            target_weight: 100,
            reason: "One working set while sleep catches up.",
          },
        ],
      },
    ],
  });
  assert.equal(repo.applyProposal(proposal.id).ok, true);
  const decision = repo.listBrainDecisions({ limit: 10 }).find((d) => d.source_ref_key === String(proposal.id));
  // decorateAccountablePlan only speaks for changes the BRAIN made on its own.
  repo.patchBrainDecision(decision.id, { autonomy_tier: "quiet_apply" });

  const item = repo.getPlanDay(1).items[0];
  assert.equal(item.sets, 1);
  assert.equal(item.brain_decision_id, decision.id);
  assert.match(item.brain_change_summary, /Volume comes down/);
  assert.match(item.brain_change_reason, /One working set/);
  assert.equal(item.brain_change_before.sets, 3, "the surface can say what it used to be");
});

test("a targeted target step records the prescription it overwrote", () => {
  seedPlan();
  const proposal = createFreshnessProposal();
  assert.equal(repo.applyProposal(proposal.id).ok, true);
  const decision = repo.listBrainDecisions({ limit: 10 }).find((d) => d.source_ref_key === String(proposal.id));
  const change = decision.action.changes[0];
  assert.equal(change.exercise, "Temporal Bench Press");
  assert.equal(change.target_weight, 105, "the value written");
  assert.equal(change.before.target_weight, 100, "the value it replaced");
  assert.equal(change.before.sets, 3);
  assert.equal(change.change, "updated");
});

function nutritionTargetProposal(kcal = 2400) {
  return repo.createProposal("stub", "nutrition: adaptive check-in", "", {
    kind: "nutrition_target",
    summary: `Hold the target at ${kcal} kcal.`,
    nutrition: { target_kcal: kcal, protein_g: 170, reason: "The current picture supports this." },
  });
}

test("nutrition_target proposals capture a bodyweight/maintenance evidence snapshot", () => {
  resetTables("bodyweight_log", "food_notes", "plan_proposals", "profile");
  const proposal = nutritionTargetProposal();
  const evidence = proposal.parsed.proposal_truth.evidence;
  assert.equal(evidence.version, 1);
  assert.equal(typeof evidence.nutrition_fingerprint, "string");
  assert.ok(evidence.nutrition_fingerprint);
  assert.equal(repo.verifyProposalEvidenceFreshness(proposal.parsed, localDateISO()).status, "current");
});

test("a bodyweight trend move stales a nutrition_target proposal", () => {
  resetTables("bodyweight_log", "food_notes", "plan_proposals", "profile", "brain_decisions");
  const today = localDateISO();
  const ago = (n) => addDaysISO(today, -n) ?? today;
  const proposal = nutritionTargetProposal();
  assert.equal(repo.verifyProposalEvidenceFreshness(proposal.parsed, today).status, "current");

  seedWeight(ago(14), 180);
  seedWeight(ago(7), 176);
  seedWeight(ago(1), 172);
  const freshness = repo.verifyProposalEvidenceFreshness(proposal.parsed, today);
  assert.equal(freshness.status, "changed");
  assert.deepEqual(freshness.changed_components, ["nutrition"]);
});

test("a stale nutrition_target is held for review rather than quiet-applied", () => {
  resetTables("bodyweight_log", "food_notes", "plan_proposals", "profile", "brain_decisions", "nutrition_targets");
  repo.setSettings({ lead_mode: "lead" });
  const today = localDateISO();
  const ago = (n) => addDaysISO(today, -n) ?? today;
  const proposal = nutritionTargetProposal();
  seedWeight(ago(14), 180);
  seedWeight(ago(7), 176);
  seedWeight(ago(1), 172);

  const result = applyProposalWithAutonomy(Number(proposal.id), { requested_tier: "quiet_apply" });
  assert.equal(result.review_required, true);
  assert.equal(result.review_reason_code, "stale_snapshot");
  assert.deepEqual(result.decision.context.proposal_freshness.changed_components, ["nutrition"]);
  assert.equal(repo.getProposal(Number(proposal.id)).status, "draft");
});

// ---- REGENERATE, DON'T ASK ---------------------------------------------------
//
// The two evidence-staleness holds above (compare-and-set at apply time, and the
// same gate at the apply boundary) used to hand the athlete a fingerprint diff and
// ask them to adjudicate it. When the producing op is deterministic and its inputs
// are still on the row, the draft is REGENERATED against current evidence instead —
// once, and never in a loop. The floors that belong to the athlete are untouched.

// A plan item with NO target and real logged work: nextPrescription reads it as a
// re-grounding hold, which buildProgressionProposal emits as a genuine change. It is
// the smallest stable auto-progression fixture that produces a draft every time.
function seedRegroundableDay(name = "Regen Bench Press") {
  repo.savePlanDay(1, "Push", "Chest", [
    { exercise: name, sets: 3, rep_low: 8, rep_high: 10, target_weight: null },
  ]);
  // The slot predates the logs (an established prescription): a slot written AFTER
  // its lift was last logged is a fresh one and holds at the plan instead.
  db.prepare(`UPDATE plan_items SET prescribed_at = ?`).run(addDaysISO(localDateISO(), -30));
  for (const back of [8, 2])
    for (let setNum = 1; setNum <= 3; setNum++)
      repo.logSetByName({
        exercise: name,
        weight: 95,
        reps: 9,
        rir: 1,
        set_number: setNum,
        date: addDaysISO(localDateISO(), -back),
      });
  return name;
}

function regenerationReceipts() {
  return repo
    .listBrainDecisions({ limit: 200 })
    .filter((decision) => decision.context?.regeneration_receipt === true);
}

test("a stale auto-progression draft is regenerated against current evidence, not turned into an ask", () => {
  repo.setSettings({ lead_mode: "lead" });
  const exercise = seedRegroundableDay();
  const draft = repo.buildProgressionProposal(1);
  assert.equal(draft.ok, true, "the fixture produces a real auto-progression draft");
  draft.proposal = legacyDraft(draft.proposal);

  // The picture moves under the waiting draft — exactly the situation that used to ask.
  repo.logSetByName({
    exercise,
    weight: 95,
    reps: 9,
    rir: 1,
    set_number: 1,
    date: addDaysISO(localDateISO(), -1),
  });
  assert.equal(repo.verifyProposalEvidenceFreshness(draft.proposal.parsed, localDateISO()).status, "changed");

  const result = applyProposalWithAutonomy(Number(draft.proposal.id), { requested_tier: "quiet_apply" });
  assert.equal(result.regenerated, true, "the producer was re-run instead of the athlete being asked");
  assert.equal(result.review_required, undefined, "no ask was created");
  assert.ok(result.regenerated_proposal_id > 0);
  assert.notEqual(result.regenerated_proposal_id, Number(draft.proposal.id));
  assert.equal(repo.getProposal(Number(draft.proposal.id)).status, "superseded");

  // The replacement was written against the picture as it stands, so it LANDS — at a
  // tier earned by policy at that moment, never inherited from the draft it replaced.
  assert.equal(result.ok, true);
  assert.equal(result.tier, "quiet_apply");
  assert.equal(repo.getProposal(result.regenerated_proposal_id).status, "applied");
  assert.equal(repo.getPlanDay(1).items[0].target_weight, 95, "the fresh read reached the plan");

  // …and the receipt says why, naming the components that moved.
  const receipts = regenerationReceipts();
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].status, "superseded");
  assert.equal(receipts[0].action.proposal_id, Number(draft.proposal.id));
  assert.equal(receipts[0].action.regenerated_proposal_id, result.regenerated_proposal_id);
  assert.deepEqual(receipts[0].context.changed_components, ["training"]);
  assert.equal(receipts[0].context.regenerated_reason, "evidence_moved");
  assert.match(receipts[0].rationale, /training/i);
  assert.equal(
    repo.listBrainDecisions({ status: "review", limit: 50 }).length,
    0,
    "nothing was left for the athlete to adjudicate"
  );
});

test("a stale draft at the apply boundary regenerates, and the retired decision points at its replacement", () => {
  repo.setSettings({ lead_mode: "lead" });
  const exercise = seedRegroundableDay();
  const draft = repo.buildProgressionProposal(1);
  assert.equal(draft.ok, true);
  draft.proposal = legacyDraft(draft.proposal);
  const scheduled = applyProposalWithAutonomy(Number(draft.proposal.id), { requested_tier: "announce" });
  assert.equal(scheduled.announced, true);

  repo.logSetByName({
    exercise,
    weight: 95,
    reps: 9,
    rir: 1,
    set_number: 1,
    date: addDaysISO(localDateISO(), -1),
  });

  const boundary = applyDueAnnouncedDecisions(scheduled.effective_date);
  assert.deepEqual(boundary.regenerated, [scheduled.decision.id], "the boundary rewrote it rather than parking it");
  assert.deepEqual(boundary.failed, []);
  const retired = repo.getBrainDecision(scheduled.decision.id);
  assert.equal(retired.status, "superseded");
  assert.equal(repo.getProposal(Number(draft.proposal.id)).status, "superseded");

  const receipt = regenerationReceipts()[0];
  assert.ok(receipt, "the boundary regeneration left a receipt");
  const replacementDecisionId = receipt.action.regenerated_decision_id;
  assert.ok(replacementDecisionId > 0, "the replacement earned its own ledger row");
  assert.equal(retired.superseded_by, replacementDecisionId, "the retired row points at what replaced it");
  assert.equal(receipt.superseded_by, replacementDecisionId);
  assert.equal(
    repo.listBrainDecisions({ status: "review", limit: 50 }).length,
    0,
    "no ask row was created at the boundary"
  );
});

test("churning evidence falls back to the hold: exactly one regeneration per draft, never a loop", () => {
  repo.setSettings({ lead_mode: "lead" });
  const exercise = seedRegroundableDay();
  const draft = repo.buildProgressionProposal(1);
  assert.equal(draft.ok, true);
  draft.proposal = legacyDraft(draft.proposal);

  // A live session today with logged work is what makes a quiet apply WAIT for the
  // next boundary — which is how the replacement stays a live draft to go stale again.
  repo.logSetByName({ exercise, weight: 95, reps: 9, rir: 1, set_number: 1, date: localDateISO() });

  const first = applyProposalWithAutonomy(Number(draft.proposal.id), { requested_tier: "quiet_apply" });
  assert.equal(first.regenerated, true);
  assert.equal(first.pending, true, "the replacement waits for the next boundary");
  const replacementId = first.regenerated_proposal_id;

  legacyDraft({ id: replacementId });

  // The picture moves AGAIN, under the replacement this time.
  repo.logSetByName({ exercise, weight: 95, reps: 9, rir: 1, set_number: 2, date: localDateISO() });

  const boundary = applyDueAnnouncedDecisions(first.effective_date);
  assert.deepEqual(boundary.regenerated, [], "a replacement that goes stale is held, never regenerated again");
  assert.deepEqual(boundary.failed, [first.decision.id]);
  const held = repo.getBrainDecision(first.decision.id);
  assert.equal(held.status, "review");
  assert.equal(held.context.review_reason_code, "stale_snapshot");
  assert.equal(repo.getProposal(replacementId).status, "draft");
  assert.equal(regenerationReceipts().length, 1, "exactly one regeneration attempt was recorded");
});

test("a clinical stale draft still asks — regeneration never crosses the clinician floor", () => {
  repo.setSettings({ lead_mode: "lead" });
  const exercise = seedRegroundableDay();
  const draft = repo.buildProgressionProposal(1);
  assert.equal(draft.ok, true);
  draft.proposal = legacyDraft(draft.proposal);
  repo.logSetByName({
    exercise,
    weight: 95,
    reps: 9,
    rir: 1,
    set_number: 1,
    date: addDaysISO(localDateISO(), -1),
  });

  const result = applyProposalWithAutonomy(Number(draft.proposal.id), { clinical: true });
  assert.equal(result.regenerated, undefined, "a clinical decision is the athlete's, not the system's to rewrite");
  assert.equal(result.review_required, true);
  assert.equal(result.tier, "clinician");
  assert.equal(result.review_reason_code, "stale_snapshot");
  assert.equal(repo.getProposal(Number(draft.proposal.id)).status, "draft");
  assert.equal(regenerationReceipts().length, 0);
});

test("a user-locked stale draft still asks, and review_everything regenerates nothing", () => {
  repo.setSettings({ lead_mode: "lead" });
  const exercise = seedRegroundableDay();
  const locked = repo.buildProgressionProposal(1);
  assert.equal(locked.ok, true);
  repo.logSetByName({
    exercise,
    weight: 95,
    reps: 9,
    rir: 1,
    set_number: 1,
    date: addDaysISO(localDateISO(), -1),
  });
  const lockedResult = applyProposalWithAutonomy(Number(locked.proposal.id), { user_locked: true });
  assert.equal(lockedResult.regenerated, undefined);
  assert.equal(lockedResult.review_required, true);
  assert.equal(repo.getProposal(Number(locked.proposal.id)).status, "draft");

  repo.setSettings({ lead_mode: "review_everything" });
  const posture = applyProposalWithAutonomy(Number(locked.proposal.id), {});
  assert.equal(posture.regenerated, undefined, "the athlete asked to see everything; nothing is rewritten for them");
  assert.equal(posture.review_required, true);
  assert.equal(regenerationReceipts().length, 0);
  repo.setSettings({ lead_mode: "lead" });
});

test("an agent-authored stale draft has no mechanical producer, so its hold is unchanged", () => {
  repo.setSettings({ lead_mode: "lead" });
  seedPlan();
  const proposal = createFreshnessProposal("agent authored");
  repo.logSetByName({ exercise: "Temporal Bench Press", weight: 100, reps: 8, rir: 2, date: localDateISO() });

  const result = applyProposalWithAutonomy(Number(proposal.id), { requested_tier: "quiet_apply" });
  assert.equal(result.regenerated, undefined, "nothing is invented for a producer that cannot be re-run");
  assert.equal(result.review_required, true);
  assert.equal(result.review_reason_code, "stale_snapshot");
  assert.equal(repo.getProposal(Number(proposal.id)).status, "draft");
  assert.equal(regenerationReceipts().length, 0);
});
