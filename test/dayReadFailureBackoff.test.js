// The day-read self-heal's FAILURE BACKOFF (src/dayread-refresh.ts). An open of a floor
// row re-arms ensureDayReadRefresh, so a day whose agent keeps breaking its reply contract
// used to pay a two-spawn retry (reply + its one repair) on every open. After a failed
// agent attempt the self-heal for that date and call stays disarmed for 30 minutes.
// Pinned here, with the real offline `stub` CLI as the failing agent (it answers with a
// proposal, never a day read): the failure disarms the self-heal; a different identity,
// a signal-driven refresh and the expiry of the window all still arm; a success clears
// it; host congestion (AgentBusyError) never counts as a failure.
import { test, beforeEach } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { localDaysAgo, repo, resetTables } from "./_seed.js";
import { computeCanonicalDayRead, dayReadAgentAttemptFailed } from "../dist/dayread.js";
import { readToday } from "../dist/domain/brain/day-read-use-case.js";
import {
  clearDayReadAgentFailure,
  configureDayReadRefresh,
  DAY_READ_FAILURE_BACKOFF_MINUTES,
  dayReadSelfHealCoolingDown,
  ensureDayReadRefresh,
  noteDayReadAgentFailure,
  resetDayReadRefresh,
  scheduleDayReadRefresh,
} from "../dist/dayread-refresh.js";
import { AgentBusyError } from "../dist/agent-busy.js";
import { AgentFallbackError } from "../dist/agents.js";

// Fake timer + clock: a timer is only counted, never fired, so no recompute runs.
function install(date, state) {
  configureDayReadRefresh({
    today: () => date,
    now: () => state.clock,
    setTimer: () => {
      state.armed += 1;
      return state.armed;
    },
    clearTimer: () => {},
  });
}

function harness(date) {
  const state = { armed: 0, clock: Date.parse("2026-11-11T08:00:00Z"), identity: null };
  install(date, state);
  // Drop the pending timer the previous step armed so the next ensure is judged on its
  // own. resetDayReadRefresh also empties the failure ledger, so a failure still inside
  // its window is re-noted (every disarm below happens before the clock moves).
  state.disarm = () => {
    const cooling = dayReadSelfHealCoolingDown(date);
    resetDayReadRefresh();
    install(date, state);
    if (cooling) noteDayReadAgentFailure(date, state.identity);
  };
  return state;
}

beforeEach(() => {
  resetTables("day_reads", "suggestions", "brain_decisions", "agent_runs");
});

test("a failing agent attempt disarms the date's self-heal for the backoff window", async () => {
  const date = localDaysAgo(0);
  const state = harness(date);

  const read = await computeCanonicalDayRead({ date, agent: "stub" });
  assert.equal(read.source, "deterministic", "the stub never writes a day read, so the floor stands");
  state.identity = read.prose_identity;
  assert.equal(dayReadSelfHealCoolingDown(date, read.prose_identity), true, "the failure is on the ledger");

  // Every open of that floor row would have re-armed a two-spawn retry. Now: nothing.
  ensureDayReadRefresh(date, read.prose_identity);
  ensureDayReadRefresh(date);
  assert.equal(state.armed, 0, "no self-heal inside the window");

  // A genuinely different call (a new identity) is a new question and still arms.
  ensureDayReadRefresh(date, `${read.prose_identity}|other`);
  assert.equal(state.armed, 1, "an identity change is never held back");
  state.disarm();

  // A signal-driven refresh (an invalidation) is not the self-heal and still arms.
  scheduleDayReadRefresh(date);
  assert.equal(state.armed, 2, "a signal still reaches the agent");
  state.disarm();

  ensureDayReadRefresh(date, read.prose_identity);
  assert.equal(state.armed, 2, "still held after the disarm");

  // Past the window the self-heal arms again.
  state.clock += DAY_READ_FAILURE_BACKOFF_MINUTES * 60_000;
  ensureDayReadRefresh(date, read.prose_identity);
  assert.equal(state.armed, 3, "after 30 minutes the floor heals again");
});

test("the Brief's open of a floor row does not re-arm inside the window", async () => {
  const date = localDaysAgo(0);
  const state = harness(date);
  const read = await computeCanonicalDayRead({ date, agent: "stub" });
  assert.equal(read.source, "deterministic");
  assert.equal(repo.getCachedDayRead(date)?.source, "deterministic", "the floor row is cached");

  await readToday({ date });
  await readToday({ date });
  assert.equal(state.armed, 0, "two opens, zero retries");

  state.clock += DAY_READ_FAILURE_BACKOFF_MINUTES * 60_000 + 1;
  await readToday({ date });
  assert.equal(state.armed, 1, "the first open past the window arms one self-heal");
});

test("a sentence replaced only for contradicting the day waits out the window; new facts do not", async () => {
  const date = localDaysAgo(0);
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  repo.addActivity({ date, type: "run", duration_min: 40, distance_km: 7, rpe: 6 });
  const state = harness(date);
  const floor = await computeCanonicalDayRead({ date, agent: "stub" });
  state.identity = floor.prose_identity;
  assert.equal(dayReadSelfHealCoolingDown(date, floor.prose_identity), true);
  const light = "Today's run was light, so there is room left.";
  repo.saveDayRead(date, { ...repo.getCachedDayRead(date), source: "agent", why: light });
  const replaced = await readToday({ date });
  assert.equal(replaced.why, floor.why, "the contradiction is replaced");
  assert.equal(state.armed, 0, "the facts are the ones the agent just failed on");

  const row = repo.getCachedDayRead(date);
  repo.saveDayRead(date, { ...row, source: "agent", signals: { ...row.signals, today_load: "light" } });
  await readToday({ date });
  assert.equal(state.armed, 1, "a load that moved asks afresh");
});

test("the window is per date, and a success clears it", () => {
  const date = localDaysAgo(0);
  const state = harness(date);
  noteDayReadAgentFailure(localDaysAgo(1), "x");
  ensureDayReadRefresh(date);
  assert.equal(state.armed, 1, "another date's failure never holds today's self-heal");

  noteDayReadAgentFailure(date, "x");
  assert.equal(dayReadSelfHealCoolingDown(date, "x"), true);
  clearDayReadAgentFailure(date);
  assert.equal(dayReadSelfHealCoolingDown(date, "x"), false, "a landed agent read clears the backoff");
});

test("host congestion and an empty rotation are not agent failures", () => {
  assert.equal(dayReadAgentAttemptFailed(new AgentBusyError("claude", 1000)), false, "busy keeps defer-and-retry");
  assert.equal(dayReadAgentAttemptFailed({ code: "agent_busy", message: "busy" }), false, "duck-typed busy too");
  assert.equal(
    dayReadAgentAttemptFailed(new AgentFallbackError([], [], "No agents enabled — turn one on in Settings.")),
    false,
    "no agent was asked"
  );
  assert.equal(dayReadAgentAttemptFailed(new Error("reply was outside the requested contract")), true);
});

test("a cancelled run is not an agent failure", () => {
  // The precompute deadline's own abort (src/scheduler.ts) surfaces as a cancel.
  assert.equal(dayReadAgentAttemptFailed(new Error("canceled")), false, "the loop's own cancel");
  assert.equal(dayReadAgentAttemptFailed(new Error('agent "claude" canceled')), false, "a cancelled spawn");
  const aborted = new AbortController();
  aborted.abort();
  assert.equal(
    dayReadAgentAttemptFailed(new Error("coach read run timed out"), aborted.signal),
    false,
    "whatever it threw, a run the caller aborted is no verdict on the agent"
  );
  assert.equal(
    dayReadAgentAttemptFailed(new Error("coach read run timed out"), new AbortController().signal),
    true,
    "the run's own deadline (the agent ran out of time) still counts"
  );
});

// The tried entries exactly as runAgentWithFallback (src/agents.ts) writes them: every
// attempt that RAN and failed carries an `availability` classification (invalid output, a
// crash, a quota error that only now creates a hold) with hold_until null; only a provider
// skipped BEFORE any spawn on a live hold is marked skipped_on_hold.
const ran = (agent, state, error) => ({
  agent,
  error,
  availability: { state, resets_at: null, hold_until: null, detail: null },
});
const skipped = (agent, state) => ({
  agent,
  error: `${agent} is held`,
  availability: { state, resets_at: null, hold_until: "2026-11-11T09:00:00Z", detail: null },
  skipped_on_hold: true,
});
const fallback = (...tried) =>
  new AgentFallbackError(
    tried.map((t) => t.agent),
    tried
  );

test("a real attempt that ran and failed starts the backoff; a rotation that only sat out does not", () => {
  assert.equal(
    dayReadAgentAttemptFailed(fallback(ran("claude", "invalid_output", "no valid JSON"))),
    true,
    "junk output"
  );
  assert.equal(dayReadAgentAttemptFailed(fallback(ran("claude", "process_error", "exited 1"))), true, "a crash");
  assert.equal(
    dayReadAgentAttemptFailed(fallback(ran("claude", "timeout", "timed out"))),
    true,
    "the CLI's own timeout"
  );
  assert.equal(
    dayReadAgentAttemptFailed(fallback(ran("codex", "quota_exhausted", "usage limit reached"))),
    true,
    "a quota error from a CLI that DID spawn is a real attempt (its new hold governs the provider separately)"
  );
  assert.equal(
    dayReadAgentAttemptFailed(fallback(skipped("claude", "rate_limited"), skipped("codex", "out_of_credit"))),
    false,
    "every provider skipped on a live hold: nothing spawned"
  );
  assert.equal(
    dayReadAgentAttemptFailed(
      fallback(skipped("claude", "rate_limited"), ran("codex", "invalid_output", "no valid JSON"))
    ),
    true,
    "one provider sat out, another really ran and failed"
  );
  const aborted = new AbortController();
  aborted.abort();
  assert.equal(
    dayReadAgentAttemptFailed(fallback(ran("claude", "process_error", 'agent "claude" canceled')), aborted.signal),
    false,
    "an aborted run"
  );
});

test("end to end: a CLI that prints non-JSON and exits 0 starts the backoff", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-dayread-junk-"));
  const script = path.join(dir, "junk.cjs");
  fs.writeFileSync(
    script,
    `process.stdin.resume();process.stdin.on("end",()=>{process.stdout.write("Sure! Here is your day.");});`
  );
  const config = path.join(dir, "agents.json");
  fs.writeFileSync(config, JSON.stringify({ junk: { command: "node", args: [script], input: "stdin" } }));
  const previous = process.env.AGENTS_CONFIG;
  process.env.AGENTS_CONFIG = config;
  try {
    const date = localDaysAgo(0);
    harness(date);
    const read = await computeCanonicalDayRead({ date, agent: "junk" });
    assert.equal(read.source, "deterministic", "the floor stands");
    assert.equal(dayReadSelfHealCoolingDown(date, read.prose_identity), true, "junk output is a failed attempt");
  } finally {
    process.env.AGENTS_CONFIG = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an aborted compute leaves the self-heal armed", async () => {
  const date = localDaysAgo(0);
  const state = harness(date);
  const bail = new AbortController();
  bail.abort();
  const read = await computeCanonicalDayRead({ date, agent: "stub", signal: bail.signal });
  assert.equal(read.source, "deterministic");
  assert.equal(dayReadSelfHealCoolingDown(date, read.prose_identity), false, "a cancel is not on the ledger");
  ensureDayReadRefresh(date, read.prose_identity);
  assert.equal(state.armed, 1, "the next open still heals");
});
