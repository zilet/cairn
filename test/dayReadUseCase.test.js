import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { attachDayReadContext, readToday, recordDayReadSuggestion } from "../dist/domain/brain/day-read-use-case.js";
import { dayReadProseConsistencyIssue } from "../dist/dayread.js";
import { configureDayReadRefresh, resetDayReadRefresh } from "../dist/dayread-refresh.js";
import { buildDayReadPrompt } from "../dist/prompt.js";
import { runWithBrainSnapshot } from "../dist/brain/snapshot.js";
import { AFTER_WORK_CAUSE } from "../dist/repo/day-read-after-work.js";
import { DAY_READ_HEADLINE_VARIANTS } from "../dist/repo/day-read.js";
import { db, localDaysAgo, repo, resetTables } from "./_seed.js";

const countDayReads = (date) =>
  db.prepare(`SELECT COUNT(*) AS n FROM suggestions WHERE kind='day_read' AND date=?`).get(date).n;

test("readToday serves cached canonical Brief with context and records it once", async () => {
  resetTables("day_reads", "suggestions", "plan_days", "plan_items", "sessions", "logged_sets");
  const date = localDaysAgo(0);
  configureDayReadRefresh({ today: () => date, setTimer: () => 0, clearTimer: () => {} });
  const baseline = repo.dayRead(date);
  repo.saveDayRead(date, {
    ...baseline,
    headline: baseline.kind === "train" ? "Train today." : "Easy today.",
    source: "deterministic",
    override: null,
  });

  const first = await readToday({ date, recordOutcome: true });
  const second = await readToday({ date, recordOutcome: true });

  assert.equal(first.cached, true);
  assert.equal(first.kind, baseline.kind);
  assert.equal(first.forward, null);
  assert.ok(first.arc === null || typeof first.arc === "string");
  assert.equal(typeof first.agent_status, "string");
  assert.equal(typeof first.input_fingerprint, "string");
  assert.equal(typeof first.decision?.rule_code, "string");
  assert.ok(first.periodization_context);
  assert.deepEqual(second.signals, baseline.signals);
  assert.equal(countDayReads(date), 1);
});

// A cache MISS on a non-today date used to take the same floor-first shortcut as
// today's open (writeAgentlessDayRead + ensureDayReadRefresh), but ensureDayReadRefresh
// is a no-op for any date but today (dayread-refresh.ts), so that floor could never
// self-heal — a past-date Brief opened once would print the deterministic floor
// forever. A non-today miss must compute inline (the canonical lane) instead, the
// same as the reset/override paths: it actually asks an agent rather than parking a
// floor no scheduler will ever revisit.
test("a non-today cache miss computes inline through the canonical lane, not the today-only floor shortcut", async () => {
  resetTables("day_reads", "suggestions", "plan_days", "plan_items", "sessions", "logged_sets");
  const today = localDaysAgo(0);
  const pastDate = localDaysAgo(5);
  configureDayReadRefresh({ today: () => today, setTimer: () => 0, clearTimer: () => {} });
  assert.equal(repo.getCachedDayRead(pastDate), null, "precondition: a genuine cache miss");

  const read = await readToday({ date: pastDate });

  // writeAgentlessDayRead's floor carries none of these — only the full computeDayRead
  // agent attempt (the canonical lane) stamps one: `tried` when an agent was asked, or
  // `error`/`agent_issue` when no agent is usable on this host (a CI runner has no CLI).
  assert.ok(
    Array.isArray(read.tried) || read.agent_issue != null || read.error != null,
    "the canonical lane's agent attempt left its mark"
  );
  assert.notEqual(read.cached, true, "a first compute is not served from cache");

  // The persisted row reflects the same canonical compute, not a bare floor stuck
  // behind a re-warm that will never fire for a non-today date.
  const persisted = repo.getCachedDayRead(pastDate);
  assert.ok(persisted, "the canonical compute still persists the row like any other");
});

test("a legacy cached row self-heals once against the complete decision fingerprint", async () => {
  resetTables("day_reads", "suggestions", "plan_days", "plan_items", "sessions", "logged_sets", "program_blocks");
  const date = localDaysAgo(0);
  configureDayReadRefresh({ today: () => date, setTimer: () => 0, clearTimer: () => {} });
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  db.prepare(
    `INSERT INTO day_reads
      (date, kind, headline, why, focus, est_minutes, signals, source, override, computed_at)
     VALUES (?, 'rest', 'Rest today.', 'Legacy broad-context copy.', NULL, NULL, '{}', 'agent', NULL, datetime('now'))`
  ).run(date);

  const healed = await readToday({ date });
  const stable = await readToday({ date });

  assert.equal(healed.kind, "train");
  assert.equal(healed.cached, undefined);
  assert.equal(healed.decision.basis, "deterministic");
  assert.match(healed.input_fingerprint, /^[a-f0-9]{24}$/);
  assert.equal(stable.cached, true, "the healed metadata prevents endless same-date churn");
  assert.equal(stable.input_fingerprint, healed.input_fingerprint);
});

// The safety net behind dayReadAfterWork.test.js: should a floor's own sentence ever trip the
// check meant for an agent's, replacing it with the same floor would move "Read at" to every
// open and write a row each time. (It once did, on "today's work stays light" after a hard run.)
test("a floor the live read would say word for word keeps its row and its stamp", async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-19T18:00:00Z") });
  const date = localDaysAgo(0);
  const armed = { heals: 0, cleared: 0 };
  configureDayReadRefresh({
    today: () => date,
    setTimer: () => ++armed.heals,
    clearTimer: () => armed.cleared++, // only a signal (scheduleDayReadRefresh) resets the window
  });
  const { variants } = AFTER_WORK_CAUSE.run_down;
  const honest = variants.splice(0, variants.length, "You're low, so today's work stays light.", "Low, so today's work is light.");
  t.after(() => variants.splice(0, variants.length, ...honest));
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  repo.setProfile({ strength_schedule: { days: [{ dow: 4 }] } }); // today: the run is in, the lift still open
  repo.addCheckin(date, { energy: 2 });
  repo.addActivity({ date, type: "run", duration_min: 40, distance_km: 7, rpe: 6 });
  const row = () => db.prepare(`SELECT * FROM day_reads WHERE date = ?`).get(date);

  const first = await readToday({ date });
  assert.equal(first.source, "deterministic");
  const issue = dayReadProseConsistencyIssue(first, repo.dayRead(date).signals);
  assert.equal(issue?.code, "completed_load_understated", `precondition: the check trips on "${first.why}"`);
  const written = row();
  const { cleared } = armed;

  for (const later of ["2026-11-19T18:30:00Z", "2026-11-19T20:10:00Z"]) {
    mock.timers.setTime(new Date(later).getTime());
    const again = await readToday({ date });
    assert.equal(again.why, first.why);
    assert.equal(again.computed_at, first.computed_at, `read when it was read, not when it was opened (${later})`);
    assert.equal(again.decision.computed_at, first.decision.computed_at);
    assert.equal(again.cached, true);
  }
  assert.deepEqual(row(), written, "nothing was written over it");
  assert.equal(armed.cleared, cleared, "no signal arrived, so none was scheduled");
});

test("an agent's sentence that contradicts the work done is still replaced, once", async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-19T18:00:00Z") });
  const date = localDaysAgo(0);
  configureDayReadRefresh({ today: () => date, setTimer: () => 1, clearTimer: () => {} });
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  repo.setProfile({ strength_schedule: { days: [{ dow: 4 }] } }); // today: the run is in, the lift still open
  repo.addCheckin(date, { energy: 2 });
  repo.addActivity({ date, type: "run", duration_min: 40, distance_km: 7, rpe: 6 });
  await readToday({ date });
  const floor = repo.getCachedDayRead(date);
  repo.saveDayRead(date, { ...floor, source: "agent", why: "Today's run was light, so there is room left." });

  mock.timers.setTime(new Date("2026-11-19T20:10:00Z").getTime());
  const replaced = await readToday({ date });
  assert.equal(replaced.source, "deterministic");
  assert.equal(replaced.why, floor.why);
  mock.timers.setTime(new Date("2026-11-19T21:10:00Z").getTime());
  assert.equal((await readToday({ date })).computed_at, replaced.computed_at);
});

// ONE WORDING PER MORNING. A fingerprint move with the day's call unchanged is not a
// change of what the day IS: it re-stamps the row's evidence and keeps the sentence the
// athlete has already read, instead of overwriting it with floor prose (which is what
// wrote a third Brief paragraph from one set of facts on 2026-09-02).
test("a bare fingerprint drift re-stamps the row and keeps the wording already on screen", async () => {
  resetTables(
    "day_reads",
    "suggestions",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets",
    "activities",
    "profile"
  );
  const date = localDaysAgo(0);
  configureDayReadRefresh({ today: () => date, setTimer: () => 0, clearTimer: () => {} });
  repo.setProfile({ primary_discipline: "hybrid", endurance_sport: "" });
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  const baseline = repo.dayRead(date);
  repo.saveDayRead(date, {
    ...baseline,
    why: "Keep the legs light; the week has been a full one.",
    signals: {
      ...baseline.signals,
      hybrid: {
        cardio_today: false,
        hard_cardio_yesterday: false,
        protect_run_next: true,
      },
    },
    source: "agent",
    input_fingerprint: undefined,
  });
  const stale = repo.getCachedDayRead(date);
  assert.equal(stale.signals.hybrid.protect_run_next, true);

  const served = await readToday({ date });
  const stable = await readToday({ date });
  // The prose survives — same call, same sentence.
  assert.equal(served.source, "agent");
  assert.equal(served.why, "Keep the legs light; the week has been a full one.");
  // …but the evidence under it is the live evidence, and the row is re-stamped so the
  // next open is a plain cache hit rather than another reconciliation.
  assert.notEqual(served.input_fingerprint, stale.input_fingerprint);
  assert.equal(served.signals.hybrid?.protect_run_next ?? false, false);
  assert.equal(stable.cached, true);
  assert.equal(stable.why, served.why);
  assert.equal(stable.input_fingerprint, served.input_fingerprint);
  assert.equal(repo.getCachedDayRead(date).source, "agent", "no floor prose was written over the morning");
});

test("material truth replaces a stale persisted athlete steer once, then remains stable", async () => {
  resetTables(
    "day_reads",
    "suggestions",
    "checkins",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets",
    "program_blocks"
  );
  const date = localDaysAgo(0);
  configureDayReadRefresh({ today: () => date, setTimer: () => 0, clearTimer: () => {} });
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  const baseline = repo.dayRead(date);
  repo.saveDayRead(date, {
    ...baseline,
    kind: "easy",
    headline: "Take it easy.",
    why: "You asked for an easier day.",
    focus: null,
    est_minutes: 20,
    source: "agent",
    override: "give me an easy day",
  });
  const steered = repo.getCachedDayRead(date);
  assert.equal(steered.override, "give me an easy day");

  // Bypass the normal write-side invalidator to exercise readToday's factual
  // compare-and-replace path, matching a late/racing provider write.
  db.prepare(
    `INSERT INTO checkins (date, mood, energy, sleep_feel, soreness, note)
     VALUES (?, 2, 1, 2, 4, 'run down')`
  ).run(date);
  // …on a genuinely short night, the objective witness a tap needs to own a rest.
  db.prepare(`INSERT INTO daily_metrics (source, date, sleep_min) VALUES ('apple', ?, 280)`).run(date);

  const healed = await readToday({ date });
  const persistedAfterHeal = repo.getCachedDayRead(date);
  const stable = await readToday({ date });

  assert.equal(healed.kind, "rest");
  assert.equal(healed.cached, undefined);
  assert.equal(persistedAfterHeal.override, null, "only the now-stale steer is cleared");
  assert.notEqual(healed.input_fingerprint, steered.input_fingerprint);
  assert.equal(stable.cached, true, "the reconciled row does not refresh on every read");
  assert.equal(stable.input_fingerprint, healed.input_fingerprint);
  assert.equal(stable.computed_at, healed.computed_at, "a stable second read does not churn computed_at");
});

test("Today context keeps the calendar block and recovery overlay as separate clocks", async () => {
  resetTables(
    "day_reads",
    "suggestions",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets",
    "program_blocks",
    "plan_proposals",
    "app_state"
  );
  const date = localDaysAgo(0);
  const appliedOn = localDaysAgo(2);
  const block = repo.createBlock({
    goal: "Build squat + aerobic durability",
    focus: "strength",
    phase: "accumulation",
    week_index: 3,
    total_weeks: 6,
    started_at: `${localDaysAgo(14)}T08:00:00.000Z`,
  });
  const proposal = repo.createProposal("stub", repo.RECOVERY_WEEK_INSTRUCTION, "", {
    summary: "Reduced recovery prescription.",
    days: [],
  });
  repo.setProposalStatus(proposal.id, "applied");
  repo.setAppState("recovery_week_applied", JSON.stringify({ applied_on: appliedOn, proposal_id: proposal.id }));
  configureDayReadRefresh({ today: () => date, setTimer: () => 0, clearTimer: () => {} });
  const baseline = repo.dayRead(date);
  repo.saveDayRead(date, {
    ...baseline,
    headline: baseline.focus ? `${baseline.focus}.` : "Today.",
    source: "deterministic",
    override: null,
  });

  const read = await readToday({ date });
  const context = read.periodization_context;

  assert.deepEqual(context.program_block, {
    goal: block.goal,
    focus: "strength",
    stored_phase: "accumulation",
    effective_phase: "deload",
    week_index: 3,
    total_weeks: 6,
    started_at: block.started_at,
    counter_basis: "calendar_program_block",
  });
  assert.deepEqual(context.recovery_overlay, {
    applied_on: appliedOn,
    until: repo.activeRecoveryWeek(date).until,
    day_index: 3,
    total_days: 7,
    proposal_id: proposal.id,
    label: "reduced volume",
  });
  assert.equal("parsed" in context.recovery_overlay, false, "raw proposal JSON never crosses the read boundary");
  assert.equal(typeof read.arc === "string" || read.arc === null, true, "the old arc remains additive compatibility");
});

test("a recovery_cycles-only row drives both Today context and the reduced Session prescription", async (t) => {
  resetTables(
    "day_reads",
    "suggestions",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets",
    "exercises",
    "program_blocks",
    "plan_proposals",
    "app_state",
    "daily_session_compositions",
    "recovery_cycles",
    "daily_metrics",
    "garmin_daily_metrics",
    "checkins",
    "activities",
    "garmin_activities",
    "context_events"
  );
  t.after(() => {
    resetDayReadRefresh();
    resetTables("day_reads", "daily_session_compositions", "recovery_cycles", "app_state");
  });
  const date = localDaysAgo(0);
  repo.upsertExercise({ name: "Back Squat", muscle_group: "quads" });
  repo.savePlanDay(1, "Lower", "Lower body", [
    { exercise: "Back Squat", sets: 4, rep_low: 5, rep_high: 5, target_weight: 200 },
  ]);
  const cycle = repo.scheduleRecoveryCycle({
    effective_on: localDaysAgo(1),
    recheck_on: localDaysAgo(-5),
    exit_on: localDaysAgo(-6),
    overlay: { working_set_fraction: 0.5 },
    reason: "A planned lighter week.",
  });
  repo.activateRecoveryCycle(cycle.id, date);
  assert.equal(
    db.prepare(`SELECT value FROM app_state WHERE key = 'recovery_week_applied'`).get(),
    undefined,
    "the fixture has no legacy recovery-week stamp"
  );

  configureDayReadRefresh({ today: () => date, setTimer: () => 0, clearTimer: () => {} });
  const baseline = repo.dayRead(date);
  repo.saveDayRead(date, {
    ...baseline,
    headline: baseline.focus ? `${baseline.focus}.` : "Today.",
    source: "deterministic",
    override: null,
  });
  const read = await readToday({ date });
  assert.equal(read.signals.recovery_week.cycle_id, cycle.id, "Today reads the canonical recovery cycle");
  assert.equal(read.periodization_context.recovery_overlay.cycle_id, cycle.id);
  assert.equal(read.periodization_context.recovery_overlay.proposal_id, null);
  assert.match(read.why, /lighter|recovery|reduced/i, "the Brief voices the planned reduced shape");

  const prepared = repo.prepareDailySession({ date, source: "adaptive_plan", train_anyway: true });
  assert.equal(prepared.daily_session.decision.recovery_cycle.id, cycle.id);
  assert.equal(prepared.daily_session.items[0].sets, 2, "the Session applies the same cycle's set fraction");
  assert.ok(
    prepared.daily_session.items[0].target_weight < 200,
    "the same cycle eases the prescribed load without coupling the test to the exact conservative clamp"
  );
});

test("a cached deterministic Brief arms one self-healing re-warm without extending it on every read", async () => {
  resetTables("day_reads", "suggestions", "plan_days", "plan_items", "sessions", "logged_sets");
  const date = localDaysAgo(0);
  let armed = 0;
  configureDayReadRefresh({
    today: () => date,
    setTimer: () => {
      armed += 1;
      return 0;
    },
    clearTimer: () => {},
  });
  const baseline = repo.dayRead(date);
  repo.saveDayRead(date, {
    ...baseline,
    headline: baseline.kind === "train" ? "Train today." : "Cairn's safe baseline.",
    why: baseline.why,
    source: "deterministic",
    override: null,
  });

  const first = await readToday({ date });
  const second = await readToday({ date });

  assert.equal(first.cached, true);
  assert.equal(second.cached, true);
  assert.equal(armed, 1, "screen re-renders must not keep pushing the recovery retry farther away");
});

test("recordDayReadSuggestion dedupes canonical reads but keeps override reads distinct", () => {
  resetTables("suggestions");
  const date = localDaysAgo(0);

  recordDayReadSuggestion(date, { kind: "train", focus: "Lower body", est_minutes: 60 }, null);
  recordDayReadSuggestion(date, { kind: "train", focus: "Lower body", est_minutes: 60 }, null);
  assert.equal(countDayReads(date), 1);

  recordDayReadSuggestion(date, { kind: "easy", focus: null, est_minutes: 25 }, "rough night");
  recordDayReadSuggestion(date, { kind: "easy", focus: null, est_minutes: 25 }, "short on time");
  assert.equal(countDayReads(date), 3);
});

test("recordDayReadSuggestion's dedup guard recognizes a canonical row even with a different JSON key order", () => {
  // The guard now checks json_extract(payload_json, '$.override') IS NULL instead
  // of a payload_json LIKE '%"override":null%' substring match, precisely so a
  // differently-serialized (but semantically identical) canonical payload still
  // dedupes — a legacy row, or one written by a future caller that assembles the
  // payload object with a different key order, must not silently defeat the guard.
  resetTables("suggestions");
  const date = localDaysAgo(0);
  db.prepare(`INSERT INTO suggestions (kind, date, payload_json) VALUES ('day_read', ?, ?)`).run(
    date,
    JSON.stringify({ override: null, est_minutes: 60, kind: "train", focus: "Lower body" })
  );
  assert.equal(countDayReads(date), 1);
  recordDayReadSuggestion(date, { kind: "train", focus: "Lower body", est_minutes: 60 }, null);
  assert.equal(countDayReads(date), 1, "reordered keys still dedupe — no duplicate row inserted");
});

test("recordDayReadSuggestion's dedup guard survives a pretty-printed (whitespace-formatted) canonical payload", () => {
  // The old payload_json LIKE '%"override":null%' substring guard was silently
  // defeated by ANY whitespace change in the serialized payload — a pretty-printed
  // JSON.stringify(x, null, 2) never contains the literal substring '"override":null'
  // with no space after the colon, so the old guard would have re-inserted a
  // duplicate canonical row here. json_extract(payload_json, '$.override') has no
  // such fragility. This is the sharpest evidence for the swap; pin it as a
  // permanent regression rather than leaving it as a one-off proof.
  resetTables("suggestions");
  const date = localDaysAgo(0);
  db.prepare(`INSERT INTO suggestions (kind, date, payload_json) VALUES ('day_read', ?, ?)`).run(
    date,
    JSON.stringify({ kind: "train", focus: "Lower body", est_minutes: 60, override: null }, null, 2)
  );
  assert.equal(countDayReads(date), 1);
  recordDayReadSuggestion(date, { kind: "train", focus: "Lower body", est_minutes: 60 }, null);
  assert.equal(countDayReads(date), 1, "a pretty-printed canonical payload still dedupes — no duplicate row inserted");
});

test("a live completed run overrides stale cached prospective copy immediately", async () => {
  resetTables(
    "day_reads",
    "suggestions",
    "activities",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets",
    "profile"
  );
  const date = localDaysAgo(0);
  repo.setProfile({ primary_discipline: "hybrid" });
  repo.saveDayRead(date, {
    kind: "train",
    headline: "Easy long run.",
    why: "A conversational run fits today.",
    focus: "Long",
    est_minutes: 25,
    signals: { logged_today: { sets: 0, activities: [] } },
    source: "agent",
    override: null,
  });
  // Simulate a late provider write racing an older warm: the row exists while the
  // prospective cache is still present. readToday must let the activity fact win.
  db.prepare(
    `INSERT INTO activities (date, type, duration_min, distance_km, source) VALUES (?, 'run', 30, 5, 'garmin')`
  ).run(date);

  const read = await readToday({ date, recordOutcome: true });

  assert.equal(read.kind, "done");
  // The headline rotates by calendar day like the rest of the Brief's vocabulary (it
  // was the last unrotated literal, and the most prominent string on the card), so this
  // pins the whole registered set rather than the phrasing that lands today.
  assert.ok(
    DAY_READ_HEADLINE_VARIANTS.done.includes(read.headline),
    `unexpected done headline ${JSON.stringify(read.headline)}`
  );
  assert.equal(read.focus, null);
  assert.equal(read.est_minutes, null);
  assert.equal(read.cached, undefined);
  assert.match(read.why, /\brun\b/i);
});

test("a materially harder live run replaces stale done copy that still calls it easy", async () => {
  resetTables(
    "day_reads",
    "suggestions",
    "activities",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets",
    "profile"
  );
  const date = localDaysAgo(0);
  repo.setProfile({ primary_discipline: "hybrid" });
  db.prepare(
    `INSERT INTO activities (date, type, duration_min, distance_km, source) VALUES (?, 'run', 30, 5, 'garmin')`
  ).run(date);
  repo.saveDayRead(date, {
    kind: "done",
    headline: "Run complete.",
    why: "That run keeps your easy rhythm ticking along.",
    focus: null,
    est_minutes: null,
    signals: {
      logged_today: { sets: 0, activities: [{ type: "run" }] },
      trained_today: true,
      today_load: "moderate",
    },
    source: "agent",
    override: null,
  });

  const read = await readToday({ date });

  assert.equal(read.kind, "done");
  assert.equal(read.signals.today_load, "moderate");
  assert.equal(read.source, "deterministic");
  assert.equal(read.cached, undefined);
  assert.match(read.why, /\brun\b/i);
  assert.doesNotMatch(read.why, /easy rhythm/i);
  assert.equal(repo.getCachedDayRead(date)?.signals?.today_load, "moderate");
});

test("future easy-work advice survives the completed-load consistency guard", async () => {
  resetTables(
    "day_reads",
    "suggestions",
    "activities",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets",
    "profile"
  );
  const date = localDaysAgo(0);
  repo.setProfile({ primary_discipline: "hybrid" });
  db.prepare(
    `INSERT INTO activities (date, type, duration_min, distance_km, source) VALUES (?, 'run', 30, 5, 'garmin')`
  ).run(date);
  const baseline = repo.dayRead(date);
  repo.saveDayRead(date, {
    ...baseline,
    headline: "Tempo work complete.",
    why: "That run was a solid moderate effort. Keep tomorrow's run easy so it can settle.",
    source: "agent",
    override: null,
  });

  const read = await readToday({ date });

  assert.equal(read.cached, true);
  assert.equal(read.source, "agent");
  assert.match(read.why, /tomorrow's run easy/i);
});

test("the factual race-fix save arms a background agentic re-warm (never pins floor prose)", async () => {
  resetTables(
    "day_reads",
    "suggestions",
    "activities",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets",
    "profile"
  );
  const date = localDaysAgo(0);
  repo.setProfile({ primary_discipline: "hybrid" });
  let armed = 0;
  configureDayReadRefresh({
    today: () => date,
    setTimer: () => {
      armed += 1;
      return 0;
    },
    clearTimer: () => {},
  });
  repo.saveDayRead(date, {
    kind: "train",
    headline: "Easy long run.",
    why: "A conversational run fits today.",
    focus: "Long",
    est_minutes: 25,
    signals: { logged_today: { sets: 0, activities: [] } },
    source: "agent",
    override: null,
  });
  db.prepare(
    `INSERT INTO activities (date, type, duration_min, distance_km, source) VALUES (?, 'run', 30, 5, 'garmin')`
  ).run(date);

  const read = await readToday({ date });

  assert.equal(read.kind, "done");
  assert.equal(read.source, "deterministic");
  assert.ok(armed >= 1, "the debounced background re-warm must be armed so the warm DONE debrief still arrives");
});

test("an unchanged Garmin re-sync leaves the cached day read alone; a material change retires it", () => {
  resetTables("day_reads", "suggestions", "activities", "garmin_activities", "garmin_sources");
  const date = localDaysAgo(0);
  const input = { external_id: "act-1", date, type: "running", name: "Morning run", duration_min: 40, distance_km: 8 };

  repo.upsertGarminActivity(input); // first sight — a new fact, invalidation is correct
  repo.saveDayRead(date, {
    kind: "done",
    headline: "You're done for today.",
    why: "Solid run in — recover well.",
    focus: null,
    est_minutes: null,
    signals: { logged_today: { sets: 0, activities: ["run"] } },
    source: "agent",
    override: null,
  });

  repo.upsertGarminActivity(input); // the 6-hour auto-sync re-upserting the same effort
  assert.ok(repo.getCachedDayRead(date), "an unchanged re-sync must not clear the cached Brief");

  repo.upsertGarminActivity({ ...input, duration_min: 55 }); // provider enriched the effort
  assert.equal(repo.getCachedDayRead(date), null, "a materially changed effort must retire the cached read");
});

test("a lunch that meets the protein target heals a cached 'behind' fuel read", async () => {
  resetTables(
    "day_reads",
    "suggestions",
    "food_notes",
    "profile",
    "bodyweight_log",
    "nutrition_targets",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets"
  );
  const date = localDaysAgo(0);
  let armed = 0;
  configureDayReadRefresh({
    today: () => date,
    setTimer: () => {
      armed += 1;
      return 0;
    },
    clearTimer: () => {},
  });
  // A complete-enough profile so a protein target derives (maintain → ~162 g).
  repo.setProfile({
    age: 40,
    height_cm: 178,
    weight_lb: 180,
    sex: "male",
    activity_factor: 1.5,
    goal_mode: "maintain",
  });
  // This morning's cached read said protein was light. Nothing else has moved.
  repo.saveDayRead(date, {
    kind: "train",
    headline: "Train today.",
    why: "You're recovered and due.",
    focus: "Lower body",
    est_minutes: 60,
    signals: {
      fuel: { bucket: "behind", protein_so_far_g: 20, target_g: 162 },
      logged_today: { sets: 0, activities: [] },
    },
    source: "agent",
    override: null,
  });
  // A protein-dense lunch lands — the live fuel bucket is now 'met' (target-independent
  // of the clock), so the cached 'behind' must no longer pin.
  db.prepare(
    `INSERT INTO food_notes (date, meal, raw_output, parsed_json, enrichment_status) VALUES (?, 'lunch', '', ?, 'done')`
  ).run(date, JSON.stringify({ summary: "chicken & rice", protein_g: 170, kcal: 700 }));

  const read = await readToday({ date });

  assert.equal(read.source, "deterministic", "a fuel-bucket flip retires the stale cached prose");
  assert.equal(read.cached, undefined);
  assert.equal(read.signals.fuel.bucket, "met", "the healed factual row carries the fresh bucket");
  assert.equal(repo.getCachedDayRead(date)?.signals?.fuel?.bucket, "met");
  assert.ok(armed >= 1, "a background agentic re-warm is armed so the DONE/updated prose still arrives");
});

test("a pre-deploy cached read with no fuel signal is never churned by the fuel recheck", async () => {
  resetTables(
    "day_reads",
    "suggestions",
    "food_notes",
    "profile",
    "bodyweight_log",
    "nutrition_targets",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets"
  );
  const date = localDaysAgo(0);
  configureDayReadRefresh({ today: () => date, setTimer: () => 0, clearTimer: () => {} });
  repo.setProfile({
    age: 40,
    height_cm: 178,
    weight_lb: 180,
    sex: "male",
    activity_factor: 1.5,
    goal_mode: "maintain",
  });
  // A row cached before this feature existed: signals carry NO fuel key.
  const liveShape = repo.dayRead(date);
  const { fuel: _liveFuel, ...signalsWithoutFuel } = liveShape.signals;
  repo.saveDayRead(date, {
    ...liveShape,
    headline: liveShape.kind === "train" ? "Train today." : "Easy today.",
    why: "The visible cached read predates fuel context.",
    signals: signalsWithoutFuel,
    source: "agent",
    override: null,
    input_fingerprint: undefined,
  });
  const saved = repo.getCachedDayRead(date);
  db.prepare(
    `INSERT INTO food_notes (date, meal, raw_output, parsed_json, enrichment_status) VALUES (?, 'lunch', '', ?, 'done')`
  ).run(date, JSON.stringify({ summary: "chicken & rice", protein_g: 170, kcal: 700 }));

  const first = await readToday({ date });
  const second = await readToday({ date });

  assert.equal(first.cached, true, "a missing cached fuel signal must read as no-change, not a flip");
  assert.equal(first.source, "agent");
  assert.equal(first.input_fingerprint, saved.input_fingerprint);
  assert.equal(second.cached, true, "the compatibility read remains stable on the next open");
  assert.equal(second.input_fingerprint, saved.input_fingerprint);
  assert.equal(second.computed_at, saved.computed_at, "live fuel does not churn the legacy row's timestamp");
});

test("a run-only done read names the still-open lift through the today strength line", async () => {
  resetTables(
    "day_reads",
    "suggestions",
    "activities",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets",
    "profile"
  );
  const date = localDaysAgo(0);
  repo.setProfile({ primary_discipline: "hybrid" });
  repo.savePlanDay(1, "Push", "Chest", [
    { exercise: "Bench Press", sets: 3, rep_low: 5, rep_high: 8, target_weight: 185 },
  ]);
  repo.savePlanDay(2, "Pull", "Back", [{ exercise: "Row", sets: 3, rep_low: 8, rep_high: 12, target_weight: 135 }]);
  db.prepare(
    `INSERT INTO activities (date, type, duration_min, distance_km, source) VALUES (?, 'run', 30, 5, 'garmin')`
  ).run(date);

  const read = await readToday({ date });

  assert.equal(read.kind, "done");
  assert.equal(read.focus, null, "done never carries a same-day prescription");
  // The lift the run did not do is still today's, and the today strength line says so;
  // the forward line no longer repeats it as "Next".
  assert.match(
    String(read.strength_line?.text || ""),
    /^(?:Your run's in\. |Run done\. |The run's in; )(Push|Pull) is still (?:there if you want it|on for today, whenever you're ready)\.$/
  );
  assert.doesNotMatch(String(read.forward || ""), /Next: /);
});

test("a curated Brief survives the first open instead of being overwritten by the floor", async () => {
  resetTables("day_reads", "suggestions", "plan_days", "plan_items", "sessions", "logged_sets", "profile");
  const date = localDaysAgo(0);
  configureDayReadRefresh({ today: () => date, setTimer: () => 0, clearTimer: () => {} });
  // A real plan exists, so the live deterministic read is a plain "train" floor.
  repo.savePlanDay(1, "Pull", "Pull — back, rear delts, biceps", [
    { exercise: "Row", sets: 3, rep_low: 8, rep_high: 12, target_weight: 135 },
  ]);
  // The demo seed's hand-authored Brief: warm prose over ILLUSTRATIVE signals, so
  // no live recompute can ever reproduce its fingerprint.
  const curated = {
    kind: "train",
    headline: "A strong, controlled Pull day.",
    why: "You slept just under 7 hours and your HRV's back in range — recovered and due.",
    focus: "Pull — back, rear delts, biceps",
    est_minutes: 55,
    signals: { consecutive_training_days: 0, has_recovery_data: true },
    source: "agent",
    agent: "claude",
    curated: true,
  };
  assert.equal(repo.saveDayRead(date, curated), true);

  const first = await readToday({ date });
  const second = await readToday({ date });

  for (const read of [first, second]) {
    assert.equal(read.cached, true, "a curated read is served as written");
    assert.equal(read.source, "agent");
    assert.equal(read.headline, curated.headline);
    assert.equal(read.why, curated.why);
    assert.equal(read.est_minutes, 55);
  }
  assert.equal(repo.getCachedDayRead(date).headline, curated.headline, "and it is still curated in the cache");

  // A canonical recompute cannot quietly clobber it either...
  assert.equal(repo.saveDayRead(date, { ...repo.dayRead(date), source: "deterministic", override: null }), false);
  assert.equal(repo.getCachedDayRead(date).headline, curated.headline);
  // ...but the explicit retire path still works.
  repo.invalidateDayRead(date);
  assert.equal(repo.getCachedDayRead(date), null);
});

test("a recovery-metrics-only sync does not churn a warm agentic read", async () => {
  resetTables(
    "day_reads",
    "suggestions",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets",
    "daily_metrics",
    "profile"
  );
  const date = localDaysAgo(0);
  let armed = 0;
  configureDayReadRefresh({
    today: () => date,
    setTimer: () => {
      armed += 1;
      return 0;
    },
    clearTimer: () => {},
  });
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  // Last night already synced: a perfectly ordinary 7h20m night.
  repo.recordDailyMetrics("apple", localDaysAgo(1), { sleep_min: 440, hrv: 62, resting_hr: 52 });

  const baseline = repo.dayRead(date);
  repo.saveDayRead(date, {
    ...baseline,
    headline: "Lower body.",
    // No recovery claim: a d-1 row is the night before last, so nothing current is on
    // the board and a sentence vouching for recovery would be refused on its own.
    why: "Lower body is due — bar speed honest, stop a rep shy.",
    source: "agent",
    agent: "claude",
    override: null,
  });
  const warm = await readToday({ date });
  assert.equal(warm.cached, true);
  assert.equal(warm.source, "agent");
  armed = 0; // ignore the arming that plan/metric seeding above already did

  // The 6-hourly watch sync lands: sleep, HRV and resting HR all move a little.
  // Nothing crosses a threshold the day-read branches on. Through the REAL write
  // path — recordDailyMetrics used to DELETE the cached row outright, so the warm
  // agentic read was gone long before the serve-time fingerprint comparison could
  // protect it. Both halves have to hold for the athlete to keep their sentence.
  repo.recordDailyMetrics("apple", localDaysAgo(1), { sleep_min: 452, hrv_ms: 58, resting_hr: 54 });

  assert.ok(repo.getCachedDayRead(date), "the write itself must not retire the read");

  const after = await readToday({ date });

  assert.equal(after.cached, true, "telemetry noise must not retire a warm agentic read");
  assert.equal(after.source, "agent");
  assert.equal(after.why, warm.why);
  assert.equal(after.input_fingerprint, warm.input_fingerprint);
  assert.equal(armed, 0, "and nothing needed re-warming");
  assert.equal(repo.getCachedDayRead(date).source, "agent");
});

test("recovery data that DOES move the decision still retires the cached read", async () => {
  resetTables(
    "day_reads",
    "suggestions",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets",
    "daily_metrics",
    "profile"
  );
  const date = localDaysAgo(0);
  let armed = 0;
  configureDayReadRefresh({
    today: () => date,
    setTimer: () => {
      armed += 1;
      return 0;
    },
    clearTimer: () => {},
  });
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  // A 14-day mean needs the sample floor before it can speak. Two already-short
  // nights plus last night at 7h20m is a chronic watch, not a rest — the plan
  // day still stands. n=1 of five hours is absence, never a corroborating night.
  // Wake-day dating: last night is dated the read day itself.
  repo.recordDailyMetrics("apple", localDaysAgo(2), { sleep_min: 300 });
  repo.recordDailyMetrics("apple", localDaysAgo(1), { sleep_min: 300 });
  repo.recordDailyMetrics("apple", localDaysAgo(0), { sleep_min: 440 });
  const baseline = repo.dayRead(date);
  assert.equal(baseline.kind, "train");
  repo.saveDayRead(date, {
    ...baseline,
    headline: "Lower body.",
    why: "You're recovered and due.",
    source: "agent",
    agent: "claude",
    override: null,
  });
  armed = 0;

  // Last night comes in at five hours — a predicate the rules genuinely branch
  // on once the chronic mean is already established.
  repo.recordDailyMetrics("apple", localDaysAgo(0), { sleep_min: 300 });

  assert.equal(repo.getCachedDayRead(date), null, "a real change must still bust the Brief");
  assert.equal(armed, 1, "and arm the background re-warm");
  const after = await readToday({ date });
  // Three short nights in a row: an easy day, never rest (2026-11-12, morning-dose.ts, D).
  assert.equal(after.kind, "easy");
});

// ---------------------------------------------------------------------------
// The rich/thin seam. buildDayReadPrompt used to compute its OWN baseline from
// the coach context's signal state, while computeDayRead clamped, persisted and
// fingerprinted a DIFFERENT baseline it had computed itself — so on a divergent
// day the agent was shown one state and the server acted on another. Two things
// close it, and both are pinned here: the caller threads its baseline in
// (the only thing that works on the scheduler's warm, which runs outside any
// request scope), and inside a request there is ONE memoized signal state per
// date, so every consumer that recomputes still lands on the same one.
// ---------------------------------------------------------------------------

test("the prompt's baseline is the caller's baseline, not a second one", () => {
  resetTables("day_reads", "plan_days", "plan_items", "sessions", "logged_sets", "daily_metrics", "profile");
  const date = localDaysAgo(0);
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  repo.recordDailyMetrics("apple", localDaysAgo(1), { sleep_min: 440 });

  const live = repo.dayRead(date);
  assert.equal(live.kind, "train");

  // A baseline that deliberately disagrees with anything the prompt could derive
  // on its own. If the prompt still re-derives, this string can never appear.
  const threaded = { ...live, kind: "rest", focus: null };
  const prompt = buildDayReadPrompt(undefined, { date, baseline: threaded });
  assert.match(prompt, /A rules-only baseline suggested: kind="rest"/);
  assert.ok(
    !/A rules-only baseline suggested: kind="train"/.test(prompt),
    "the prompt must not describe a baseline the server will never clamp or persist"
  );
});

test("one signal state per date per request — the Brief and the coach share it", () => {
  resetTables("day_reads", "plan_days", "plan_items", "sessions", "logged_sets", "daily_metrics", "profile");
  const date = localDaysAgo(0);
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  repo.recordDailyMetrics("apple", localDaysAgo(1), { sleep_min: 440 });

  runWithBrainSnapshot(() => {
    const first = repo.dayRead(date);
    const context = repo.getCoachContext();
    const second = repo.dayRead(date);
    assert.equal(
      first.signals.signal_state,
      context.signal_state,
      "the athlete-facing read and the coach context must be the same object, not two builds"
    );
    assert.equal(second.signals.signal_state, first.signals.signal_state);
    assert.equal(second.input_fingerprint, first.input_fingerprint);
  });
});

// The prompt tells the agent "today has ALREADY been eased" so it does not spend the
// read re-arguing the softening. That claim was keyed on `active`, which says only
// that the divergence pattern EXISTS — just as true on a train morning, or one where
// a clinical constraint held the rest in place. It must key on `applied`: the fact.
test("the prompt claims today was already eased only when it actually was", () => {
  resetTables("day_reads", "plan_days", "plan_items", "sessions", "logged_sets", "daily_metrics", "profile");
  const date = localDaysAgo(0);
  // Enough of a rest-divergence pattern for the outcomes block to render at all.
  const ctx = {
    ...repo.getCoachContext(),
    read_adherence: {
      by_read: [{ read: "rest", measures: "no training was logged", days: 5, followed: 1, diverged: 4, unclear: 0 }],
      recent: [],
    },
  };
  const live = repo.dayRead(date);
  const evidence = { active: true, window_days: 10, overridden_and_fine: ["a", "b", "c"], last_honored_rest: null };
  const promptFor = (kind, applied) =>
    buildDayReadPrompt(ctx, {
      date,
      baseline: { ...live, kind, signals: { ...live.signals, outcome_feedback: { ...evidence, applied } } },
    });

  const untouched = promptFor("train", false);
  assert.match(untouched, /HOW YOUR READS HAVE ACTUALLY LANDED/, "the pattern itself still reaches the agent");
  assert.ok(!/ALREADY been eased/.test(untouched), "nothing was eased on a morning that reads train");

  assert.match(promptFor("easy", true), /ALREADY been eased/);
});

// ---------- W4.2: the week-wins reassurance carried on rest/easy reads ----------
test("attachDayReadContext attaches a week-wins rollup on rest/easy reads with real training this week, and nothing on a zero-training week", () => {
  resetTables("day_reads", "suggestions", "plan_days", "plan_items", "sessions", "logged_sets");
  const date = localDaysAgo(0);
  repo.logSetByName({ date: localDaysAgo(1), exercise: "Test Squat", weight: 185, reps: 5, rir: 2 });
  repo.logSetByName({ date: localDaysAgo(3), exercise: "Test Squat", weight: 190, reps: 5, rir: 2 });

  const rest = attachDayReadContext(date, { kind: "rest" });
  assert.ok(rest.week, "a rest read with real trained days this week carries a week rollup");
  assert.equal(typeof rest.week.trained_days_7, "number");
  assert.ok(rest.week.trained_days_7 > 0);

  const easy = attachDayReadContext(date, { kind: "easy" });
  assert.ok(easy.week, "an easy read carries the same rollup");

  const train = attachDayReadContext(date, { kind: "train" });
  assert.equal(train.week, undefined, "a train read never carries the week-wins line");

  const done = attachDayReadContext(date, { kind: "done" });
  assert.equal(done.week, undefined, "a done read never carries the week-wins line");
});

test("attachDayReadContext attaches no week-wins key for a zero-training week — absence is not failure", () => {
  resetTables("day_reads", "suggestions", "plan_days", "plan_items", "sessions", "logged_sets");
  const date = localDaysAgo(0);
  const rest = attachDayReadContext(date, { kind: "rest" });
  assert.equal(rest.week, undefined, "no invented '0 of 7' — the key is simply absent");
});

// ---------- W4.7: the morning wake-up review threaded onto the Brief ----------
test("attachDayReadContext threads a look_back block when yesterday's morning read has something to say", () => {
  resetTables(
    "day_reads",
    "suggestions",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets",
    "brain_decisions",
    "brain_expectations",
    "brain_evaluations"
  );
  const date = localDaysAgo(0);
  const yesterday = localDaysAgo(1);
  repo.saveDayRead(yesterday, {
    kind: "rest",
    headline: "Rest.",
    why: "A calm sentence.",
    focus: null,
    est_minutes: null,
    signals: {},
    source: "deterministic",
    override: null,
  });

  const read = attachDayReadContext(date, { kind: "easy" });
  assert.ok(read.look_back, "a kept rest yesterday is speakable");
  assert.equal(Array.isArray(read.look_back.passages), true);
  assert.equal(read.look_back.passages.length, 1);
  // The concept, not one literal: the kept-rest phrasing rotates by date and one
  // variant says "quiet day" instead of "rest".
  assert.match(read.look_back.passages[0], /rest|quiet day/i);
});

test("attachDayReadContext carries no look_back key when yesterday was genuinely unremarkable", () => {
  resetTables(
    "day_reads",
    "suggestions",
    "plan_days",
    "plan_items",
    "sessions",
    "logged_sets",
    "brain_decisions",
    "brain_expectations",
    "brain_evaluations"
  );
  const date = localDaysAgo(0);
  const read = attachDayReadContext(date, { kind: "train" });
  assert.equal(read.look_back, undefined, "no invented passage — the key is simply absent");
});

// ---------- the two facts behind one stamp ----------
// `computed_at` is when the sentence was written; `evidence_as_of` is when the data
// it leaned on last landed. The client has long rendered both ("As of 7:39 sync" over
// "Read at 4:00 AM") and the server emitted only the second, so the midnight-rollover
// recompute's own clock read as the age of the athlete's data.

test("evidence_as_of names when the freshest evidence landed, as a UTC instant", () => {
  resetTables("day_reads", "suggestions", "sessions", "logged_sets", "garmin_daily_metrics", "garmin_sources");
  const date = localDaysAgo(0);
  repo.upsertGarminDailyMetric({ date, training_readiness: 62, sleep_min: 430 });
  db.prepare(`UPDATE garmin_daily_metrics SET updated_at = ? WHERE date = ?`).run(`${date} 11:39:00`, date);

  const read = attachDayReadContext(date, repo.dayRead(date));
  assert.equal(read.evidence_as_of, `${date}T11:39:00Z`);
  // It is a separate fact from the sentence's own clock, which is what the client's
  // two-line stamp exists to say.
  assert.notEqual(read.evidence_as_of, read.computed_at);
});

test("with no sync row behind the evidence the key is simply absent", () => {
  resetTables("day_reads", "suggestions", "sessions", "logged_sets", "garmin_daily_metrics", "garmin_sources");
  const date = localDaysAgo(0);
  const read = attachDayReadContext(date, repo.dayRead(date));
  assert.equal(read.evidence_as_of, undefined, "no invented stamp — the client falls back to computed_at");
});

test("stale evidence never dates the Brief", () => {
  resetTables("day_reads", "suggestions", "sessions", "logged_sets", "garmin_daily_metrics", "garmin_sources");
  const date = localDaysAgo(0);
  // A sync that landed a week ago is absent everywhere else in the read; it must not
  // be allowed to say when the athlete's data is "as of" either.
  const old = localDaysAgo(9);
  repo.upsertGarminDailyMetric({ date: old, training_readiness: 62, sleep_min: 430 });
  db.prepare(`UPDATE garmin_daily_metrics SET updated_at = ? WHERE date = ?`).run(`${old} 06:00:00`, old);

  const read = attachDayReadContext(date, repo.dayRead(date));
  assert.equal(read.evidence_as_of, undefined);
});
