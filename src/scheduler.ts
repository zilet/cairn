import * as repo from "./repo.js";
import { runAgentWithFallback, setAgentAvailabilitySink, setAgentDiagnosticSink, setAgentRunSink } from "./agents.js";
import { buildCoachPrompt } from "./prompt.js";
import {
  draftMealPlan,
  evolveProgram,
  generateInsight,
  nutritionCheckin,
  runGoalReviewNightly,
  synthesizeHealth,
  weekAheadServe,
  type GoalReviewNightlyResult,
} from "./coachOps.js";
import { prepareTodaySoon } from "./today-prepare.js";
import { precomputeDayRead, precomputeDayReadFloor, sleepRowExistsFor, localToday, warmToday } from "./dayread.js";
import { checkForUpdate } from "./updateCheck.js";
import { maybeSendUsagePing } from "./usagePing.js";
import { offerPushStanceIfEarned } from "./domain/training/push-offer.js";
import {
  evaluateMatureExpectations,
  queueExpectationRevisions,
  releaseStaleExpectationFollowups,
  surfaceExpectationMisses,
} from "./brainEvaluator.js";
import {
  adoptOrphanedDrafts,
  orphanSweepSignature,
  applyDueAnnouncedDecisions,
  applyProposalWithAutonomy,
  expirePlanAdaptations,
  newRequestTellBudget,
  TEAM_REVIEW_QUESTION_LEAD,
  type RequestTellBudget,
} from "./domain/brain/autonomy-service.js";
import { registerTrainingCacheClear } from "./repo/training-cache.js";
import {
  GARMIN_RAW_RECLAIM_MIN_ROWS,
  compactOldGarminRawPayloads,
  reclaimDatabaseSpace,
} from "./repo/garmin-raw-compaction.js";
import { settleAskedAdaptations } from "./repo/plan-adaptation-asks.js";
import { enqueueAgentJob, ensureWeekAheadJob } from "./agentJobs.js";
import {
  BoundaryApplyError,
  recordAsyncFailure,
  recordProviderUnavailable,
  recordSchedulerFailure,
} from "./diagnostics.js";
import { ProviderUnavailableError, schedulerTaskError } from "./provider-unavailable.js";
import { isAgentBusyError } from "./agent-busy.js";
import { runWithTimeZone } from "./tz.js";
import { addDaysISO, localDayOfStamp, nowContext } from "./repo/shared.js";
import { runUnderfuelingControlLoop } from "./domain/brain/underfueling-service.js";
import { runEnergyDeficiencyWatch } from "./domain/brain/energy-deficiency-service.js";
import { closePlanCoverageGap } from "./domain/brain/coverage-change.js";
import { settleEarnedRecoveryWeek } from "./domain/brain/recovery-week-change.js";
import { holdProteinHeading } from "./domain/brain/protein-step.js";
import { settleVolumeStep } from "./domain/brain/volume-step.js";
import { settleInsightThreads } from "./repo/brain/insight-threads.js";
import { settleUnitPlateau } from "./domain/brain/unit-plateau-change.js";
import { offerAgeWork } from "./repo/age-work-today.js";
import { routeTripVersions } from "./domain/today/brief-asks.js";
import { settlePlannedStays } from "./domain/training/planned-activity.js";
import {
  MEAL_REFRESH_INSTRUCTION_KEY,
  MEAL_REFRESH_REQUEST_KEY,
  mealRefreshRetryDue,
  runOwnedMealRefreshAttempt,
} from "./repo/meal-refresh-retry.js";
import { mealPlanAutoDraftEnabled, retirePendingMealRefresh } from "./repo/meal-plan-auto-draft.js";
import { PLAN_PROPOSAL_SCHEMA, isPlanProposalResult } from "./agent-contracts.js";
import {
  EXERCISE_GUIDE_AUTO_IMPORT_RETRY_MS,
  exerciseGuideAutoImportAllowed,
  exerciseGuideAutoImportPass,
} from "./domain/training/exercise-guide-use-case.js";
import { hasLoggedHistory, isStartingOut } from "./repo/first-run.js";
import { createHash } from "node:crypto";
import { log } from "./log.js";

/** How often the trip-version pass (brief-asks.ts routeTripVersions) reads tomorrow. */
const TRIP_VERSION_EVERY_MS = 15 * 60_000;

// Stream 2 (self-updating memory): quiet nightly memory housekeeping + outcome
// reconciliation. Lazy-imported in the tick so this module stays decoupled.

// Weekly expert-team review + quiet proactivity. Configured in Settings (persisted in
// the DB, editable from the PWA at runtime — no restart needed): coach_day
// (0=Sun..6=Sat), coach_hour (the last-seen device timezone). When the slot arrives it drafts
// ONE proposal using the configured agent rotation (round-robin / random /
// priority, with fallthrough). In lead mode it routes through the same bounded,
// reversible autonomy ledger as every other adaptation; review mode still parks it.
//
// The weekly coach draft is MISS-TOLERANT: rather than firing only on exact
// hour equality (which silently skips the week if the process was asleep at that
// minute), it fires when the most recent scheduled slot has passed and it hasn't
// completed that slot yet. Durable per-operation ownership retries transient
// failure with bounded backoff and recovers expired leases after restart; legacy
// app_state stamps remain a compatibility read.
//
// Proactivity (gated behind settings.proactive_enabled, default on) is PULL,
// NEVER push: it only STORES a waiting read (a quiet nightly insight, a weekly
// read, a drifted-nutrition draft) — no notification, no nag ever fires.
//
// First-run defaults seed from COACH_AGENT/COACH_DAY/COACH_HOUR env vars so
// existing deployments keep working until you change anything in Settings.
//
// Also hosts the Garmin auto-sync (boot + ~6h cadence, only when configured).

const DAY_MS = 24 * 60 * 60 * 1000;

const WEEKDAY_INDEX: Record<string, number> = {
  Sunday: 0,
  Monday: 1,
  Tuesday: 2,
  Wednesday: 3,
  Thursday: 4,
  Friday: 5,
  Saturday: 6,
};

// Calendar stamp of the most recent scheduled weekly slot in `tz`. This is
// intentionally wall-clock math, not Date#getHours/getDay: those getters always
// use the host process timezone and were the reason a Pi could run a New York
// athlete's work at the wrong hour. Date-only subtraction is DST-safe here.
export function weeklySlotStamp(now: Date, day: number, hour: number, tz?: string): string {
  const local = nowContext(now, tz);
  const localDay = WEEKDAY_INDEX[local.weekday] ?? 0;
  const targetDay = Math.max(0, Math.min(6, Math.trunc(Number(day) || 0)));
  const targetHour = Math.max(0, Math.min(23, Math.trunc(Number(hour) || 0)));
  let back = (localDay - targetDay + 7) % 7;
  if (back === 0 && local.hour < targetHour) back = 7;
  return addDaysISO(local.date, -back) ?? local.date;
}

export function brainRevisionSlotStamp(month: string, phaseSig: string, regressionSig: string): string {
  return createHash("sha256")
    .update(JSON.stringify({ month, phase: phaseSig, regression: regressionSig }))
    .digest("hex");
}

// ---------- the weekly team review (owner ruling, 2026-09-22) ----------
//
// On the coach slot (Sunday evening by default) every specialist — strength coach,
// endurance coach, dietitian, physio, and the physician in an informational seat —
// names the next step toward its goal's milestone (road_ahead) and its trade-off; the
// conductor reconciles them in the block's priority order. The result lands through the
// ordinary conference → proposal → autonomy path (decideAutonomyTier, brain_decisions
// with expectations and Undo), so a structural change waits for Monday's boundary and
// nothing is pushed. One call per specialist plus the conductor keeps it to ~6 spawns a
// week, and the durable job defers on a busy spawn permit (agentJobs), never fails.
// It OWNS the weekly evolution slot: two plans for the same week would argue.
export const TEAM_REVIEW_OPERATION = "team_review_conference";
export const TEAM_REVIEW_DOMAINS = ["training", "endurance", "nutrition", "recovery", "health"] as const;
// Only the review's own evening or the morning after: a server that slept through
// Sunday does not hold last week's review on a Wednesday.
const TEAM_REVIEW_GRACE_DAYS = 1;

export function teamReviewSlotStamp(week: string): string {
  return createHash("sha256").update(`team-review:${week}`).digest("hex");
}

export function enqueueTeamReviewIfDue(
  now: Date,
  settings: { proactive_enabled: boolean; coach_day: number; coach_hour: number },
  enqueue: (id: number) => void = enqueueAgentJob
): number | null {
  if (!settings.proactive_enabled) return null;
  const week = weeklySlotStamp(now, settings.coach_day, settings.coach_hour);
  if (repo.getAppState("team_review_last_slot") === week) return null;
  const today = nowContext(now).date;
  const since = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${week}T00:00:00Z`)) / 864e5);
  if (!(since >= 0 && since <= TEAM_REVIEW_GRACE_DAYS)) return null;
  const hasPlan = (repo.getPlan() as any[]).some((d) => Array.isArray(d.items) && d.items.length);
  if (!hasPlan) return null;
  const slot = teamReviewSlotStamp(week);
  if (!repo.schedulerOperationDue(TEAM_REVIEW_OPERATION, slot, now)) return null;
  const { claim } = repo.claimSchedulerOperationWithStatus(TEAM_REVIEW_OPERATION, slot, {
    now,
    maxAttempts: 3,
    leaseMs: 6 * 60 * 60_000,
  });
  if (!claim) return null;
  const order = repo.blockPriority(today).order;
  const job = repo.createAgentJob({
    kind: "case_conference",
    agent: null,
    input: {
      question:
        // The lead sentence is how the premise pass knows this draft's target week.
        `${TEAM_REVIEW_QUESTION_LEAD} Each specialist: the ONE next step toward your goal's milestone in DATA.road_ahead and its trade-off. ` +
        `Conductor: reconcile them in the block's priority order (${order.join(" > ") || "as the data reads"}) into next week's plan — ` +
        `prefer bounded plan_update changes that move the lead goal's milestone and protect the others; a plan_restructure must keep the athlete's stated lifting and run weekdays.`,
      domains: [...TEAM_REVIEW_DOMAINS],
      max_calls_per_specialist: 1,
      scheduler_success: { team_review_last_slot: week },
      scheduler_operation: {
        operation: claim.operation,
        slot_stamp: claim.slot_stamp,
        claim_token: claim.claim_token,
        attempts: claim.attempts,
      },
    },
  }) as any;
  enqueue(Number(job.id));
  // The review has just addressed whatever the data currently says, so the reactive
  // evolution trigger keeps its cooldown exactly as it does after a weekly draft.
  try {
    repo.setAppState("program_evolution_last_draft_date", today);
    repo.setAppState("program_evolution_trigger_sig", repo.programEvolutionTrigger().signature);
  } catch {
    /* trigger read unavailable → leave stamps as-is */
  }
  return Number(job.id);
}

// True when the weekly slot's most recent occurrence has passed and durable
// scheduler ownership says it can be claimed. Legacy app_state stamps remain a
// compatibility read only; new work is acknowledged after success/no-op, never
// before an agent or deterministic operation actually completes.
function weeklySlotDue(now: Date, day: number, hour: number, stateKey: string): boolean {
  const slotStamp = weeklySlotStamp(now, day, hour);
  if (repo.getAppState(stateKey) === slotStamp) return false; // already ran for this slot
  return repo.schedulerOperationDue(stateKey, slotStamp, now);
}

// The local hour past which the week-ahead warm stops waiting for last night to sync
// (a watch left on the charger must not cost the athlete the warm cache all day).
export const WEEK_AHEAD_WARM_NIGHT_CUTOFF_HOUR = 12;

/**
 * Should the day's week-ahead warm wait for the night to sync? Only for an athlete whose
 * watch reported YESTERDAY's night (so one is expected), only while today's has not
 * landed, and only before the cutoff hour. An athlete with no wearable never waits —
 * the same "no sentence about a night that has not synced" posture as the Brief's
 * small-hours precompute, which warms only its floor until the night exists.
 */
export function weekAheadWarmAwaitsNight(
  today: string,
  now: Date,
  hasNight: (date: string) => boolean = sleepRowExistsFor
): boolean {
  try {
    if (nowContext(now).hour >= WEEK_AHEAD_WARM_NIGHT_CUTOFF_HOUR) return false;
    if (hasNight(today)) return false;
    const yesterday = addDaysISO(today, -1);
    return !!yesterday && hasNight(yesterday);
  } catch {
    return false; // never let the wait itself cost the warm
  }
}

function dailySlotDue(now: Date, stateKey: string): boolean {
  const slotStamp = localToday(now);
  if (repo.getAppState(stateKey) === slotStamp) return false;
  return repo.schedulerOperationDue(stateKey, slotStamp, now);
}

// Initial insight scheduling is small-hours-only; once today's row exists, its
// persisted retry/expired-lease state stays pollable for the rest of the day.
// Crucially, the after-hours read does not create a new row by itself.
export function dailyWindowOperationDue(now: Date, hour: number, stateKey: string): boolean {
  const slotStamp = localToday(now);
  if (repo.getAppState(stateKey) === slotStamp) return false;
  const existing = repo.getSchedulerOperation(stateKey, slotStamp);
  if (existing) return repo.schedulerOperationDue(stateKey, slotStamp, now);
  if (nowContext(now).hour !== hour) return false;
  // In the window with no row yet: OPEN the slot explicitly. `schedulerOperationDue` is a
  // pure read now, so the row it used to create as a side effect is created here instead —
  // and it is load-bearing, because the branch above is what keeps a slot that was opened
  // in its hour pollable after the hour has passed.
  repo.ensureSchedulerOperationRow(stateKey, slotStamp);
  return repo.schedulerOperationDue(stateKey, slotStamp, now);
}

// ---- "Behind you": the nightly finished-goal review (src/coachOps/goal-review.ts) ----
// Snapshot what finished, settle the races whose recovery days are done, then look back
// on AT MOST ONE goal a night. WHETHER a review is due is the goal_reviews rows'
// question, never a clock slot's: a row pending (or failed under its attempt cap), and
// no attempt already made today. The window below only says WHEN in the night to ask —
// from GOAL_REVIEW_HOUR until GOAL_REVIEW_WINDOW_END, so a busy host gets later ticks —
// and the in-process date only spares re-running detection on every tick of that window
// (a restart simply asks the rows again: everything here is idempotent).
export const GOAL_REVIEW_HOUR = (() => {
  const h = Number(process.env.GOAL_REVIEW_HOUR);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 2; // default 2am local, before memory + Brief
})();
const GOAL_REVIEW_WINDOW_END = 6;
let goalReviewPassDate: string | null = null;

/** In the night's goal-review window, and not yet passed today in this process. */
export function goalReviewTickDue(now: Date, hour: number = GOAL_REVIEW_HOUR): boolean {
  const h = nowContext(now).hour;
  if (h < hour || h >= Math.max(hour + 1, GOAL_REVIEW_WINDOW_END)) return false;
  return goalReviewPassDate !== localToday(now);
}

/**
 * One nightly goal-review pass. A busy host (no spawn permit) leaves the date open so a
 * later tick of the window tries again; anything else closes it for the night — the
 * rows already say whether tomorrow has more to do.
 */
export async function runGoalReviewTick(
  now: Date,
  opts: { hour?: number; run?: typeof runGoalReviewNightly; agent?: string } = {}
): Promise<GoalReviewNightlyResult | null> {
  if (!goalReviewTickDue(now, opts.hour)) return null;
  const today = localToday(now);
  const result = await (opts.run ?? runGoalReviewNightly)(opts.agent ?? "auto", { today });
  if (!result.reviewed?.agent_busy) goalReviewPassDate = today;
  return result;
}

/** Tests only: forget tonight's pass. */
export function resetGoalReviewTick(): void {
  goalReviewPassDate = null;
}

// The small-hours hour the quiet nightly memory/learning pass prefers — an hour
// before the Brief precompute so the agent isn't double-booked.
const MEMORY_HOUR = (() => {
  const h = Number(process.env.MEMORY_MAINT_HOUR);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 3; // default 3am local
})();
export const MEMORY_MAINT_STATE_KEY = "memory_maint_last_date";

// The light Garmin arrival check (garmin.ts requestGarminLightCheck): how often the
// minute tick asks, and the owner's local waking hours it asks in (inclusive). 0
// minutes turns the scheduled check off; the PWA's foreground check still works.
const GARMIN_LIGHT_CHECK_MS = (() => {
  const raw = process.env.GARMIN_LIGHT_CHECK_MINUTES;
  const m = Number(raw);
  if (raw != null && raw.trim() !== "" && Number.isInteger(m) && m === 0) return 0;
  return (Number.isInteger(m) && m >= 5 && m <= 360 ? m : 120) * 60_000; // default: every two hours
})();
const GARMIN_LIGHT_START_HOUR = (() => {
  const h = Number(process.env.GARMIN_LIGHT_START_HOUR);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 6; // default 06:00 local
})();
const GARMIN_LIGHT_END_HOUR = (() => {
  const h = Number(process.env.GARMIN_LIGHT_END_HOUR);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 22; // default through 22:59 local
})();

/** Is `hour` (local, 0–23) inside the light check's waking window? A window may wrap midnight. */
export function garminLightCheckHour(
  hour: number,
  start: number = GARMIN_LIGHT_START_HOUR,
  end: number = GARMIN_LIGHT_END_HOUR
): boolean {
  return start <= end ? hour >= start && hour <= end : hour >= start || hour <= end;
}

/** The first retry after a failed full Garmin pass. */
export const GARMIN_RETRY_BASE_MS = 30 * 60_000;

/**
 * How long a failed full Garmin pass waits before the next attempt: 30 minutes after
 * the first failure, doubling per consecutive failure, never longer than the ordinary
 * interval — and never shorter than the base, so a failing connector cannot loop.
 */
export function garminFailureRetryMs(consecutiveFailures: number, capMs = 6 * 60 * 60 * 1000): number {
  const n = Math.max(1, Math.trunc(Number(consecutiveFailures) || 1));
  return Math.min(Math.max(capMs, GARMIN_RETRY_BASE_MS), GARMIN_RETRY_BASE_MS * 2 ** Math.min(n - 1, 16));
}

/**
 * The full pass's clock: when the next attempt is due after a success (the ordinary
 * interval, and the failure count resets) or after a failure (garminFailureRetryMs of
 * the consecutive count). The scheduler holds one; a test drives it with a fake `now`.
 */
export function garminRetryLadder(intervalMs: number) {
  let failures = 0;
  return {
    failed(now = Date.now()): number {
      failures++;
      return now + garminFailureRetryMs(failures, intervalMs);
    },
    succeeded(now = Date.now()): number {
      failures = 0;
      return now + intervalMs;
    },
    get failures(): number {
      return failures;
    },
  };
}

// The nightly learning pass PREFERS MEMORY_HOUR but is owned by the DAY, not by the
// minute the process happened to be alive for. It used to gate on `hour === MEMORY_HOUR`
// with the last-run date held in process memory only, so a restart across the memory
// hour silently dropped a whole day of learning — suggestion reconciliation, expectation
// evaluation, miss follow-ups, step-back drafting, and every model rebuild. An hour FLOOR
// over the same durable daily slot the other daily jobs use means a missed hour is caught
// up on the next tick past it instead of waiting a full day.
export function memoryMaintenanceDue(now: Date): boolean {
  if (nowContext(now).hour < MEMORY_HOUR) return false;
  return dailySlotDue(now, MEMORY_MAINT_STATE_KEY);
}

// A database that has never run a scheduler owes no catch-up: without this, a
// fresh install (or a reset) booted after the memory hour would run the whole
// nightly learning pass — agentic consolidation included — within a minute of
// first paint. Acknowledging today makes the first pass wait for the next
// memory hour, as it always did. An upgraded database has scheduler history,
// so a genuinely missed hour still catches up.
//
// The same holds for the agentic WEEKLY passes and the daily week-ahead warm-up. Their
// slots are miss-tolerant, so on a fresh install the coach slot that already passed
// (last Sunday evening) read as owed: within a minute of first boot — before the person
// had said a word — Cairn spawned the provider for a weekly read, a health synthesis and
// a week ahead over an empty record (a real walk: four agent runs, one an ERROR retry),
// and those runs took the spawn permit the welcome's own hello and first conversation
// wait on. A fresh install meets its first weekly pass at the NEXT coach slot, when
// there is a week to read.
export const FRESH_INSTALL_WEEKLY_SLOTS = [
  "coach_last_slot",
  "weekly_read_last_slot",
  "weekly_health_synthesis_last_slot",
  "nutrition_checkin_last_slot",
  "program_evolution_last_slot",
  "team_review_last_slot",
] as const;
export const FRESH_INSTALL_DAILY_SLOTS = ["week_ahead_warm_date"] as const;

export function seedMemorySlotOnFreshInstall(now = new Date()) {
  if (repo.hasSchedulerHistory()) return;
  const today = localToday(now);
  if (!repo.getAppState(MEMORY_MAINT_STATE_KEY)) repo.setAppState(MEMORY_MAINT_STATE_KEY, today);
  for (const key of FRESH_INSTALL_DAILY_SLOTS) if (!repo.getAppState(key)) repo.setAppState(key, today);
  const s = repo.getSettings();
  // The slot stamp read as if the coach hour were midnight: on any other day it is the
  // slot already passed, as before; on the coach day itself, before the coach hour, it is
  // TONIGHT's — which the real stamp would still call last week's, leaving this evening's
  // weekly passes owed a few hours after install, over a week that has not happened. So
  // the first weekly pass is the coach slot after the install day.
  const week = weeklySlotStamp(now, s.coach_day, 0);
  for (const key of FRESH_INSTALL_WEEKLY_SLOTS) if (!repo.getAppState(key)) repo.setAppState(key, week);
}

// ---- THE ORPHAN-DRAFT SWEEP GATE ----
//
// Adopting orphaned drafts runs ahead of the boundary pass's once-a-day gate: the sweep is
// deterministic, agent-free and idempotent (an adopted draft gains a ledger row and is
// skipped thereafter), so a bounded change parked as a bare draft — demoted by a
// since-fixed policy, or proposed in a since-elapsed budget week — flips to its scheduled
// state promptly rather than at the next calendar-day boundary.
//
// It used to run on EVERY minute tick, which on a quiet Pi meant walking 100 decisions and
// 50 proposals 1440 times a day to reach the same answer, and could re-run a 42-day
// evidence capture each time for a draft that keeps being refused. Now it runs when its
// INPUTS moved — `orphanSweepSignature`: COUNT + MAX(rowid) + a status-transition odometer
// over plan_proposals and brain_decisions, plus lead_mode — so a NEW draft still flips
// within the minute, which is the promise that mattered.
//
// THE CADENCE FLOOR exists because two of the sweep's inputs are the CLOCK, not a row: a
// draft ages out of the 2-hour adoption grace window, and a surprise budget rolls over
// into a new week. Neither moves a signature. Ten minutes is 1/12 of that grace window —
// invisible against a wait the athlete already has — and takes a quiet day from 1440
// sweeps to 144.
const ORPHAN_SWEEP_CADENCE_MS = 10 * 60 * 1000;
let lastOrphanSweepSignature: string | null = null;
let lastOrphanSweepAt = 0;

// Exported so the idle-cost test drives the real gate rather than a restatement of it.
// Isolated so a failure here never blocks the boundary application that follows it.
export function runOrphanSweepIfDue(now = Date.now(), tells?: RequestTellBudget): boolean {
  try {
    const signature = orphanSweepSignature();
    if (signature === lastOrphanSweepSignature && now - lastOrphanSweepAt < ORPHAN_SWEEP_CADENCE_MS) return false;
    lastOrphanSweepSignature = signature;
    lastOrphanSweepAt = now;
    const orphans = adoptOrphanedDrafts({ tells });
    if (orphans.adopted) log.info(`[brain] adopted ${orphans.adopted} orphaned draft(s) into the autonomy ledger.`);
    return true;
  } catch (e: any) {
    recordSchedulerFailure("adopt_orphaned_drafts", e);
    log.error(`[brain] orphaned-draft adoption failed`, { error: e });
    return false;
  }
}

// The gate remembers a signature across calls, and the test harness wipes the DB
// out-of-band between tests — so a fresh test must start from an unswept state.
export function resetOrphanSweepGateForTest(): void {
  lastOrphanSweepSignature = null;
  lastOrphanSweepAt = 0;
}

// …and it is registered with the same reset every other memo in this round uses, so the
// per-test wipe clears it whether or not a test remembers to call the export above. Two
// wiped tests can otherwise land on the same signature and the second one starts with the
// gate already closed — a sweep it needed silently skipped.
registerTrainingCacheClear(resetOrphanSweepGateForTest);

export function acceptsWeeklyCoachProposal(parsed: unknown): boolean {
  return isPlanProposalResult(parsed);
}

function schedulerTerminal(status: repo.SchedulerOperationStatus): boolean {
  return status === "succeeded" || status === "no_op";
}

// Isolate every operation so one provider outage never suppresses its siblings.
// Effect-producing tasks still rely on their existing proposal/decision/dedup
// ledgers; this wrapper provides at-least-once retry ownership, not a false claim
// of exactly-once execution across a process crash after the effect commits.
async function runScheduled<T>(
  operation: string,
  slotStamp: string,
  legacyStateKey: string,
  task: () => Promise<repo.SchedulerTaskCompletion<T>> | repo.SchedulerTaskCompletion<T>
): Promise<repo.SchedulerRunResult<T> | null> {
  try {
    const result = await repo.runSchedulerOperation(operation, slotStamp, task);
    if (schedulerTerminal(result.status)) repo.setAppState(legacyStateKey, slotStamp);
    if (result.attempted && result.error) {
      // The CAUSE, not a re-wrap of the sanitized line. Re-wrapping was the last step of
      // the chain that turned "every CLI is rate-limited" into `task_failure:…:Error`.
      const cause = result.cause ?? new Error(result.error);
      if (cause instanceof ProviderUnavailableError) recordProviderUnavailable(operation, cause);
      else recordSchedulerFailure(operation, cause);
      // Host congestion is a deferral, not a defect: the row is in retry_wait and the
      // next slot tries again, so it must not shout in the log the way a failure does.
      if (isAgentBusyError(cause)) log.warn(`[scheduler] ${operation} deferred — every agent spawn permit was busy.`);
      else log.error(`[scheduler] ${operation} ${result.status}`, { error: cause });
    }
    return result;
  } catch (error: any) {
    recordSchedulerFailure(operation, error);
    log.error(`[scheduler] ${operation} ownership failed`, { error });
    return null;
  }
}

// Whole-day gap between two YYYY-MM-DD stamps (both produced by localToday). Used
// to enforce a calm minimum spacing between data-triggered evolution drafts.
function daysBetweenStamps(a: string, b: string): number {
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / DAY_MS) : Number.POSITIVE_INFINITY;
}

// ---- (retired) Weekly run-plan apply ----
// There was a Monday tick here that re-wrote the week's runs onto the plan as cardio
// rows. Runs are never plan items now (migration 110): weeklyRunPlan computes each
// week live from the stated run days, so there is nothing to keep current.

/**
 * A once-per-day latch that remembers the day the work FINISHED, not the day it
 * was attempted. Stamping up front meant one throw burned the whole day: the
 * gate said "already ran" until local midnight and the morning never got its
 * cached read. Stamping on success gives the tick its hour back, and the attempt
 * cap keeps that from becoming a retry storm — a run that times out every time
 * costs two attempts, not one per minute for the rest of the hour.
 *
 * `busy` is released on both paths, so a latch can never be left stuck by a
 * rejection (or by a promise that never settles, as long as the caller bounds
 * its own await).
 */
export interface DailyOnceGate {
  /** Reserve this day's run. False when busy, already done, or out of attempts. */
  claim(stamp: string): boolean;
  /** The work landed: this day is finished and will not be attempted again. */
  succeed(stamp: string): void;
  /** The work failed: release the latch so a remaining attempt can run. */
  release(): void;
  state(): { done: string; busy: boolean; attempts: number };
}

export function createDailyOnceGate(maxAttempts = 2): DailyOnceGate {
  let done = "";
  let busy = false;
  let attemptDay = "";
  let attempts = 0;
  return {
    claim(stamp: string): boolean {
      if (busy || !stamp || stamp === done) return false;
      if (stamp !== attemptDay) {
        attemptDay = stamp;
        attempts = 0;
      }
      if (attempts >= maxAttempts) return false;
      attempts++;
      busy = true;
      return true;
    },
    succeed(stamp: string): void {
      done = stamp;
      busy = false;
    },
    release(): void {
      busy = false;
    },
    state() {
      return { done, busy, attempts };
    },
  };
}

/**
 * Bound an await that has no timeout of its own. A scheduler tick that awaits a
 * promise which never settles holds its busy latch forever — the stream stops
 * for the life of the process, silently. The timer is cleared on both paths and
 * unref'd so it can never hold the process open.
 */
export async function withDeadline<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} did not settle within ${Math.round(ms / 1000)}s`)), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ---- Automatic meal plans (opt-in) ----
// Meal plans are ideation, drafted when the athlete asks. `settings.meal_plan_auto_draft`
// (default OFF) is the one switch over the scheduler's two automatic paths: the weekly
// slot and the owned protective reshape (MEAL_REFRESH_REQUEST_KEY) that the fuel loop,
// a landed nutrition target and a new nutrition directive write into. Explicit drafts
// (chat, REST/MCP, the PWA button) never come through here.
export interface ScheduledMealPlanWork {
  enabled: boolean;
  /** The owned protective request, when one is parked and automatic drafts are on. */
  request: string | null;
  /** The owned request's retry window is open. */
  refreshDue: boolean;
  /** A meal-plan draft (owned reshape or weekly slot) should run this tick. */
  due: boolean;
}

/**
 * A pure read: what meal-plan work this tick owes. Off, nothing is due (the parked
 * request is retired separately by `retireMealRefreshWhileOff`). On, the weekly slot
 * is miss-tolerant like every other weekly slot, so an athlete who opts in after this
 * week's coach day/hour gets this week's plan on the next tick rather than a week later.
 */
export function scheduledMealPlanDue(
  now: Date,
  s: Pick<repo.Settings, "meal_plan_auto_draft" | "coach_day" | "coach_hour">
): ScheduledMealPlanWork {
  if (!s.meal_plan_auto_draft) return { enabled: false, request: null, refreshDue: false, due: false };
  const request = repo.getAppState(MEAL_REFRESH_REQUEST_KEY);
  const refreshDue = mealRefreshRetryDue(request, now, localToday(now));
  // An owned protective reshape has priority. While its retry backoff is active,
  // the ordinary weekly cadence must not bypass the owner or duplicate the work.
  const weeklyDue = !request && weeklySlotDue(now, s.coach_day, s.coach_hour, "meal_plan_refresh_last_slot");
  return { enabled: true, request: request || null, refreshDue, due: refreshDue || weeklyDue };
}

/**
 * While automatic meal plans are off, retire a request parked before the switch
 * existed (or while it was on): it would never run, and no retry backoff should keep
 * spinning over work nobody will do. The tick calls this every minute ahead of the
 * `proactive_enabled` gate, so an install with proactivity off is cleaned up too; it
 * writes only when a request is actually parked. Returns true when one was retired.
 */
export function retireMealRefreshWhileOff(s: Pick<repo.Settings, "meal_plan_auto_draft">): boolean {
  if (s.meal_plan_auto_draft) return false;
  if (!retirePendingMealRefresh()) return false;
  log.info(`[proactive] automatic meal plans are off; retired a parked meal refresh request.`);
  return true;
}

/**
 * Draft the scheduled meal plan the tick found due: the owned protective reshape when
 * its retry window is open, otherwise this week's slot. Rebuilt from the whole-person
 * context and activated at tomorrow's food-day boundary. The switch is re-read here —
 * the nutrition check-in awaited before this can take minutes, and an athlete who
 * turned automatic plans off in the meantime must not get one.
 */
export async function runScheduledMealPlanDraft(
  now: Date,
  s: Pick<repo.Settings, "coach_day" | "coach_hour">,
  work: ScheduledMealPlanWork,
  opts: { instruction: string; nutritionChanged: boolean; draft?: typeof draftMealPlan }
): Promise<{ drafted: boolean; ok: boolean }> {
  if (!work.enabled || !work.due) return { drafted: false, ok: false };
  if (!mealPlanAutoDraftEnabled()) {
    retirePendingMealRefresh();
    return { drafted: false, ok: false };
  }
  const draft = opts.draft ?? draftMealPlan;
  if (work.refreshDue && work.request) {
    try {
      const attempt = await runOwnedMealRefreshAttempt(
        work.request,
        () => draft("auto", opts.instruction, undefined, { coordinated_update: true }),
        { today: localToday(now) }
      );
      const r: any = attempt.result ?? { ok: false, error: attempt.error };
      if (attempt.ok) {
        // The owned protective reshape fulfills this week's ordinary meal
        // refresh too; acknowledging that slot prevents a second plan from
        // being drafted on the next minute after ownership clears.
        const weeklySlot = weeklySlotStamp(now, s.coach_day, s.coach_hour);
        repo.supersedeSchedulerOperation("meal_plan_refresh_last_slot", weeklySlot);
        repo.setAppState("meal_plan_refresh_last_slot", weeklySlot);
      }
      log.info(
        r.ok && (r.autonomy?.announced || r.autonomy?.pending)
          ? `[proactive] prepared the owned meal reshape; it lands at tomorrow's food-day boundary.`
          : r.ok
            ? `[proactive] prepared the owned meal reshape under the configured review posture.`
            : `[proactive] owned meal reshape remains queued for retry.`
      );
      return { drafted: attempt.attempted, ok: attempt.ok };
    } catch (e: any) {
      recordSchedulerFailure("meal_plan_refresh_owned", e);
      log.error(`[proactive] owned meal reshape failed`, { error: e });
      return { drafted: true, ok: false };
    }
  }
  const weeklySlot = weeklySlotStamp(now, s.coach_day, s.coach_hour);
  let drafted = false;
  const run = await runScheduled("meal_plan_refresh_last_slot", weeklySlot, "meal_plan_refresh_last_slot", async () => {
    drafted = true;
    const r: any = await draft("auto", opts.instruction, undefined, { coordinated_update: opts.nutritionChanged });
    if (!r.ok) throw schedulerTaskError("meal_plan_refresh_last_slot", r, "meal-plan provider unavailable");
    log.info(
      r.autonomy?.announced || r.autonomy?.pending
        ? `[proactive] prepared the next meal plan; it lands at tomorrow's food-day boundary.`
        : `[proactive] prepared the next meal plan under the configured review posture.`
    );
    return { outcome: "succeeded", value: r };
  });
  return { drafted, ok: run?.status === "succeeded" };
}

export function startScheduler() {
  const heartbeatTick = () => repo.setAppState("scheduler_heartbeat", new Date().toISOString());
  // Synchronous first stamp makes readiness meaningful immediately after start.
  heartbeatTick();
  seedMemorySlotOnFreshInstall();
  // Wire agent-run telemetry: agents.ts can't import repo.ts (circular), so it
  // emits through a registered sink. recordAgentRun is itself failure-safe.
  setAgentRunSink((r) => repo.recordAgentRun(r));
  // Same reason, same shape: the rotation needs the durable provider holds
  // (a weekly quota outlives a restart, unlike the process-local breaker) and a
  // place to file ONE warning when every provider is unavailable.
  setAgentAvailabilitySink({
    held: (name, now) => {
      const row = repo.getAgentAvailability(name, now);
      return row
        ? {
            state: row.state as any,
            detail: row.detail,
            hold_until: row.hold_until,
            resets_at: row.resets_at,
          }
        : null;
    },
    noteFailure: (name, failure, op) => {
      repo.noteAgentFailure(name, failure, op);
    },
    clear: (name) => repo.clearAgentAvailability(name),
  });
  setAgentDiagnosticSink((e) =>
    repo.recordDiagnosticEvent({
      source: e.source,
      kind: e.kind,
      level: e.level,
      operation: e.operation,
      fingerprint: e.fingerprint,
      message: e.message,
    })
  );

  // Announced structural changes land only when their stated natural boundary
  // arrives. This is deterministic, fast, and idempotent; it never calls an
  // agent and every applied change already carries an exact undo snapshot.
  let boundaryApplyDate = "";
  let tripVersionAt = 0;
  const boundaryApplyTick = () => {
    const today = localToday();
    // ONE tell budget for the tick: the thaw (inside the orphan sweep) and the boundary
    // pass together write at most two "your request didn't land" lines.
    const tells = newRequestTellBudget();
    runOrphanSweepIfDue(Date.now(), tells);
    // The trip version of tomorrow's lift day, laid down by the coach instead of asked
    // (brief-asks.ts routeTripVersions). Every quarter hour rather than once a day, so a
    // trip added during the day still gets its day; idempotent per trip day.
    if (Date.now() - tripVersionAt >= TRIP_VERSION_EVERY_MS) {
      tripVersionAt = Date.now();
      try {
        // A maybe that an outing has settled becomes a real trip before its days are read.
        settlePlannedStays(today);
        const trip = routeTripVersions({ date: today });
        if (trip.status === "routed")
          log.info(`[brain] the trip version of ${trip.date} was routed (${trip.tier ?? "?"}).`);
      } catch (e: any) {
        recordSchedulerFailure("trip_version", e);
        log.error(`[brain] the trip version pass failed`, { error: e });
      }
    }
    if (boundaryApplyDate === today) return;
    boundaryApplyDate = today;
    // First, the plan changes scoped to a date that has passed go back to the regular
    // plan, so anything landing at today's boundary lands on the plan as it now stands.
    // Its own try: a failed restore keeps its rows active for tomorrow's pass and never
    // holds up the announced changes below.
    try {
      const expired = expirePlanAdaptations(today);
      if (expired.restored.length)
        log.info(`[brain] ${expired.restored.length} race-scoped plan adaptation(s) returned to the regular plan.`);
      if (expired.skipped.length)
        log.info(`[brain] ${expired.skipped.length} plan adaptation(s) ended without a restore (a newer edit stands).`);
      if (expired.returned?.routed.length)
        log.info(
          `[brain] the pain behind ${expired.returned.routed.length} adaptation(s) has settled; the return was routed (${expired.returned.tier ?? "?"}).`
        );
    } catch (e: any) {
      recordSchedulerFailure("plan_adaptation_expiry", e);
      log.error(`[brain] plan adaptation expiry failed`, { error: e });
    }
    // An asked return (a race adaptation on the clinician floor) never re-asks: answered asks
    // settle their rows, an unanswered one comes back ONCE on the Brief, and one past its
    // window settles to keeping the adaptation (plan-adaptation-asks.ts). Its own try.
    try {
      const asks = settleAskedAdaptations(today);
      if (asks.settled.length)
        log.info(`[brain] ${asks.settled.length} unanswered adaptation return(s) settled — the adaptation stays.`);
    } catch (e: any) {
      recordSchedulerFailure("plan_adaptation_asks", e);
      log.error(`[brain] plan adaptation ask settle failed`, { error: e });
    }
    try {
      const result = applyDueAnnouncedDecisions(today, { tells });
      if (result.applied.length)
        log.info(`[brain] applied ${result.applied.length} announced change(s) at their natural boundary.`);
      // Also not a failure: the draft's evidence had moved, so the producing op was
      // re-run against the current picture and the replacement is in the ledger under
      // its own freshly earned tier. Nobody was asked to adjudicate a diff.
      if (result.regenerated.length)
        log.info(`[brain] regenerated ${result.regenerated.length} stale draft(s) against current evidence.`);
      // A refusal, not a failure: the change was judged against the evidence in force
      // on the day it came due, declined, and given a receipt. It never reaches the
      // async-failure counter, which exists to say something is broken.
      if (result.set_aside.length)
        log.info(`[brain] set aside ${result.set_aside.length} change(s) the record had outrun by their boundary.`);
      if (result.failed.length) {
        // ONE EVENT PER TAXONOMY CLASS, AND ONLY FOR THE ENDINGS THAT ARE DEFECTS.
        //
        // This used to record a single `Error` for the whole pass, so the fingerprint was
        // `worker:final_failure:apply:announced_boundary:Error` no matter which of six
        // very different things happened — and four of those six are the system working
        // as designed (the athlete moved the goal date; the plan was applied elsewhere;
        // an age ceiling retired a draft; the evidence moved before the boundary). The
        // result was one operator error a day that nothing could ever act on.
        //
        // Calm endings stay in the ledger and the log, where the athlete and the operator
        // can read the actual per-decision reason. Only a broken reference or a throwing
        // payload reaches the error counter, which exists to say something is wrong.
        const counts = new Map<string, number>();
        for (const outcome of result.failed_outcomes) {
          if (outcome.calm) continue;
          counts.set(outcome.class, (counts.get(outcome.class) ?? 0) + 1);
        }
        for (const [outcomeClass, count] of counts) {
          recordAsyncFailure("apply", `announced_boundary:${outcomeClass}`, new BoundaryApplyError(outcomeClass));
          log.error(`[brain] ${count} announced change(s) could not be applied (${outcomeClass}).`);
        }
        const calm = result.failed_outcomes.filter((outcome) => outcome.calm);
        if (calm.length)
          log.info(
            `[brain] ${calm.length} announced change(s) ended without applying, as designed ` +
              `(${[...new Set(calm.map((outcome) => outcome.class))].join(", ")}); they remain reviewable.`
          );
      }
    } catch (e: any) {
      // Keep today's stamp: per-decision failures are isolated inside
      // applyDueAnnouncedDecisions, so a pass-level throw is an anomaly —
      // retrying it every 60s would just repeat the same failure all day.
      recordSchedulerFailure("announced_change_boundary", e);
      log.error(`[brain] announced-change boundary pass failed`, { error: e });
    }
  };

  // Standing whole-person revision: once per month, at a detected phase change,
  // or when a non-parked domain regresses. Persist the conference as a durable
  // job; the request path never waits and a restart can recover it.
  let revisionBusy = false;
  const revisionTick = () => {
    if (revisionBusy) return;
    // Before the day is stamped, so turning it on later still runs the check that day.
    if (!repo.getSettings().proactive_enabled) return;
    const today = localToday();
    if (repo.getAppState("brain_revision_check_date") === today) return;
    revisionBusy = true;
    // This is an attempt stamp, not a success stamp: it prevents an unavailable
    // specialist pool from being retried every minute. Successful phase/month
    // signatures are written by the completed case-conference job only.
    repo.setAppState("brain_revision_check_date", today);
    // A fresh install has nothing to revise: with no logged training or food yet, the
    // conference would convene five specialists over an empty record (it used to fire
    // ~15 s after first boot). The monthly slot stays unclaimed, so it runs on the first
    // daily check after the record exists.
    if (!hasLoggedHistory()) {
      revisionBusy = false;
      return;
    }
    let revisionClaim: repo.SchedulerOperationClaim | null = null;
    try {
      const trajectory = repo.wholePersonTrajectory({ end: today, days: 56 });
      const month = today.slice(0, 7);
      const phaseSig = JSON.stringify(trajectory.phase);
      const regressionSig = trajectory.unexplained_worse.slice().sort().join("|");
      const monthlyDue = repo.getAppState("brain_revision_last_month") !== month;
      const previousPhase = repo.getAppState("brain_revision_phase_sig");
      const phaseDue = !!previousPhase && previousPhase !== phaseSig;
      const previousRegression = repo.getAppState("brain_revision_regression_sig");
      const regressionDue = !!regressionSig && regressionSig !== previousRegression;
      if (!monthlyDue && !phaseDue && !regressionDue) return;
      const revisionSlot = brainRevisionSlotStamp(month, phaseSig, regressionSig);
      if (!repo.schedulerOperationDue("brain_revision_conference", revisionSlot)) return;
      const revisionClaimResult = repo.claimSchedulerOperationWithStatus("brain_revision_conference", revisionSlot, {
        maxAttempts: 3,
        leaseMs: 6 * 60 * 60_000,
      });
      revisionClaim = revisionClaimResult.claim;
      if (revisionClaimResult.terminalized_expired_lease) {
        const terminalError = new Error(
          revisionClaimResult.operation.last_error || "revision conference lease exhausted"
        );
        recordSchedulerFailure("brain_revision_conference", terminalError);
        log.error(`[brain] revision conference exhausted after an expired final lease.`);
      }
      if (!revisionClaim) return;
      const reason = regressionDue
        ? `Unexplained regression requires a revision: ${trajectory.unexplained_worse.join(", ")}.`
        : phaseDue
          ? "The training or goal phase changed."
          : "Standing monthly whole-person review.";
      const job = repo.createAgentJob({
        kind: "case_conference",
        agent: null,
        input: {
          question: `${reason} Reconcile the next bounded revision against the standing objective: everything better. ${trajectory.line}`,
          domains: ["training", "nutrition", "health", "recovery", "lifestyle"],
          trajectory,
          optimizes: trajectory.phase.optimizes,
          parks: trajectory.phase.parks,
          scheduler_success: {
            brain_revision_last_month: month,
            brain_revision_phase_sig: phaseSig,
            brain_revision_regression_sig: regressionSig,
          },
          scheduler_operation: {
            operation: revisionClaim.operation,
            slot_stamp: revisionClaim.slot_stamp,
            claim_token: revisionClaim.claim_token,
            attempts: revisionClaim.attempts,
          },
        },
      }) as any;
      enqueueAgentJob(Number(job.id));
      log.info(
        `[brain] queued a whole-person revision conference (${regressionDue ? "regression" : phaseDue ? "phase" : "monthly"}).`
      );
    } catch (e: any) {
      if (revisionClaim) {
        repo.failSchedulerOperation(revisionClaim, e, {
          maxAttempts: 3,
          backoffMs: [12 * 60 * 60_000, 36 * 60 * 60_000],
        });
      }
      repo.setAppState("brain_revision_check_date", "");
      recordSchedulerFailure("brain_revision_check", e);
      log.error(`[brain] revision conference check failed`, { error: e });
    } finally {
      revisionBusy = false;
    }
  };

  // The small-hours hour the nightly Brief precompute + quiet insight run at.
  // Declared up front so both the proactive tick and the precompute tick share it.
  const PRECOMPUTE_HOUR = (() => {
    const h = Number(process.env.DAYREAD_PRECOMPUTE_HOUR);
    return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 4; // default 4am local
  })();
  // Generous relative to the day-read agent's own budget — this is a stuck-promise
  // backstop, not a second timeout, and it still leaves the hour a retry.
  const PRECOMPUTE_MAX_MS = 10 * 60 * 1_000;

  // ---- Weekly coach draft (miss-tolerant) ----
  let coachBusy = false;
  const tick = async () => {
    if (coachBusy) return;
    // No cheaper pre-check exists for this one (nor for proactiveTick below): the slot
    // stamp these compare against app_state is built from settings.coach_day/coach_hour,
    // so the settings row has to be read before there is a stamp to compare. Both are a
    // single SELECT on a one-row table.
    const s = repo.getSettings();
    if (!s.coach_enabled) return;
    // The proactive evolution pass below is the richer whole-team review. Do not
    // create a second legacy draft for the same weekly slot.
    if (s.proactive_enabled) return;
    const now = new Date();
    if (!weeklySlotDue(now, s.coach_day, s.coach_hour, "coach_last_slot")) return;
    // Unlike the evolution pass, this review can write a plan from nothing. Someone who said
    // they do not lift and has no plan is not sent one; the slot stays open for the week.
    if (repo.automaticLiftingStandsDown()) return;
    const slot = weeklySlotStamp(now, s.coach_day, s.coach_hour);
    coachBusy = true;
    try {
      await runScheduled("coach_last_slot", slot, "coach_last_slot", async () => {
        const prompt = buildCoachPrompt("Weekly automatic review.");
        // Same "proposal" task the interactive draftCoachProposal/evolveProgram ops
        // route through (see runChosen.ts taskForOp) — an agent_routes.proposal pin
        // applies here too, even though this legacy tick bypasses runChosen.
        const { agent, result } = await runAgentWithFallback(repo.pickAgentOrderForTask("proposal"), prompt, {
          op: "coach_draft",
          // …and the same server-owned execution profile (deep model, xhigh effort):
          // a structural plan change is the most consequential thing Cairn drafts.
          profile: repo.executionProfileForOp("coach_draft"),
          acceptParsed: acceptsWeeklyCoachProposal,
          // The same artifact acceptsWeeklyCoachProposal checks: this legacy tick
          // bypasses runChosen, so it has to attach the schema itself.
          schema: PLAN_PROPOSAL_SCHEMA,
        });
        const proposal = repo.createProposal(agent, "auto: weekly review", result.raw, result.parsed);
        const autonomy = applyProposalWithAutonomy(Number(proposal.id), { requested_tier: "quiet_apply" });
        log.info(
          autonomy?.pending || autonomy?.announced
            ? `Auto-coach scheduled a proposal via ${agent} for its natural boundary.`
            : autonomy?.tier === "quiet_apply"
              ? `Auto-coach applied a bounded proposal via ${agent}.`
              : `Auto-coach stored a review-only proposal via ${agent}.`
        );
        return { outcome: "succeeded", value: { proposal, autonomy } };
      });
    } finally {
      coachBusy = false;
    }
  };

  // ---- Quiet proactivity (pull-never-push): the expert team reads continuously;
  //      bounded changes land through the autonomy ledger, never an Apply ritual. ----
  let proactiveBusy = false;
  const proactiveTick = async () => {
    if (proactiveBusy) return;
    const s = repo.getSettings();
    retireMealRefreshWhileOff(s);
    if (!s.proactive_enabled) return;
    const now = new Date();

    // (a) Nightly quiet insight — once per day, in the small hours alongside the
    //     Brief precompute. generateInsight emits ONE genuine connection or
    //     ok:false (dedup-guarded); a near-repeat / nothing-real is a calm no-op.
    const insightDue = dailyWindowOperationDue(now, PRECOMPUTE_HOUR, "insight_last_date");
    // (b) Weekly read — on the configured coach day/hour (miss-tolerant). A
    //     standing "how the week went + the one change", stored as a weekly_read
    //     insight. Reuses the coach slot so it lands on the same cadence.
    const weeklyDue = weeklySlotDue(now, s.coach_day, s.coach_hour, "weekly_read_last_slot");
    const weeklyHealthDue = weeklySlotDue(now, s.coach_day, s.coach_hour, "weekly_health_synthesis_last_slot");
    // (c) Weekly nutrition check-in — on the coach day/hour too (miss-tolerant).
    //     Drafts a nutrition_target proposal ONLY on meaningful drift; the calm,
    //     common answer is change:false (no draft).
    const nutritionDue = weeklySlotDue(now, s.coach_day, s.coach_hour, "nutrition_checkin_last_slot");
    // (c2) Weekly meals — only when the athlete opted into automatic meal plans
    //      (settings.meal_plan_auto_draft, default off). See scheduledMealPlanDue.
    const mealWork = scheduledMealPlanDue(now, s);
    const mealRefreshDue = mealWork.refreshDue;
    const mealPlanDue = mealWork.due;
    // (d) Weekly plan EVOLUTION — the continuous-coach cadence (miss-tolerant). Drafts
    //     a plan-evolution proposal (progress what's working, deload/rotate what's
    //     stalled, ground targets in logged reality, rebalance toward weak points) and
    //     leaves it WAITING for review — pull, never push. Only when there's a plan to
    //     evolve; a fresh weekly draft retires the prior unreviewed auto one (no pile-up).
    const evolutionDue = weeklySlotDue(now, s.coach_day, s.coach_hour, "program_evolution_last_slot");
    // (e') Keep PERIODIZATION LIVE (miss-tolerant, on the coach slot): ensure ONE
    //      active block exists for a training athlete, and advance an established
    //      block a week on cadence so its phase actually moves accumulation →
    //      intensification → deload/realization (the block model was cosmetic before —
    //      nothing ever advanced the week). Deterministic, no agent.
    const blockAdvanceDue = weeklySlotDue(now, s.coach_day, s.coach_hour, "block_advance_last_slot");
    // (e) Data-TRIGGERED plan evolution — the reactive half of "both". Checked at
    //     most once/day (cheap deterministic read); skipped on a tick where the
    //     weekly slot is already drafting (that path owns this evolution). The
    //     firing decision (signature changed + cooldown) is made inside the block.
    const triggerCheckDue = !evolutionDue && dailySlotDue(now, "program_evolution_trigger_date");
    // (f) Keep the TRAINING BENCHMARK attention (K5) fresh — a cheap, deterministic,
    //     no-agent pass (≤1×/day) that writes each tracked lift's + the test-week's
    //     re-test cadence onto the shared attention engine. This is what lets
    //     testWeekDue / the benchmark reads DEFER to the tier machine (active on a
    //     plateau/block checkpoint, released on clean progress) instead of a fixed
    //     interval — rule 2a. Without this pass the entries never exist and the reads
    //     fall back to the legacy cadence.
    const benchmarkAttnDue = dailySlotDue(now, "benchmark_attention_date");
    // (f2) Keep the LAB/MARKER attention (the doctor-loop half of K5) fresh — the
    //      counterpart of the training-benchmark pass. A cheap, deterministic,
    //      no-agent refresh (≤1×/day) that re-runs refreshDoctorLoopAttention() so
    //      each marker's recheck cadence advances (a released signal reactivates on a
    //      fresh off-optimal reading; a clean one converges to quiet) WITHOUT anyone
    //      opening the doctor-loop / next-checkup endpoint. The next-checkup read then
    //      reflects the same persisted attention state on the very next open.
    const checkupAttnDue = dailySlotDue(now, "checkup_attention_date");
    // (g) The EARNED recovery week (≤1×/day, deterministic, no agent). When the loaded
    //     weeks earn a deload (mesocycle deload-due) or the block's own deload week will
    //     really run next week, the coach sets the lighter week up itself
    //     (recovery-week-change.ts) through the ordinary autonomy path: lead and
    //     announce_first announce it for next Monday with Undo, review_everything holds
    //     one draft. Its premise is its own read, so sessions logged before Monday never
    //     park it. This is the mechanism behind the conductor's "your coach sets this up
    //     automatically" line. The stored slot key keeps its historical name.
    const recoveryAutoDue = dailySlotDue(now, "recovery_auto_draft_date");
    // The fuel-protection read is deterministic and cheap enough for one daily
    // pass. It normally holds; only multi-channel agreement schedules a bounded
    // target/meal/recovery action through the existing autonomy ledger.
    const underfuelDue = dailySlotDue(now, "underfuel_control_last_date");
    // The low-energy-availability watch reads the same kind of deterministic
    // evidence, and answers "no cluster" on almost every pass. It runs on its own
    // daily slot rather than inside the fuel loop because the two ask different
    // questions: that one reads the plate against the scale, this one reads five
    // independent channels for a pattern neither of them can see alone.
    const deficitWatchDue = dailySlotDue(now, "energy_deficiency_watch_date");
    // (i) The plan's COVERAGE, read once a day (deterministic, no agent): a floored group
    //     left under its floor or a movement family left out of the plan as written is
    //     closed by the smallest change that covers it, routed through the ordinary
    //     autonomy path (coverage-change.ts): policy picks quiet, announced or (only when
    //     the lead mode says so) asked, with Undo. This is the only caller that acts; a
    //     person's save never edits the plan back. One change at a time, never doubled.
    const coverageCheckDue = dailySlotDue(now, "plan_coverage_check_date");
    // The volume step: one earned set on one group a week, never during a cut or beside
    // a recovery week (its own holds decide; volume-step.ts).
    const volumeStepDue = dailySlotDue(now, "volume_step_check_date");
    // ---- the plateau ladder (unit-plateau-change.ts) ----
    // One bounded lever a day for a movement that has stopped progressing: a higher rep
    // range at the held load, or an accessory's rotation at a block boundary. Deterministic,
    // no agent; its own holds decide, after the recovery week and the volume step.
    const unitPlateauDue = dailySlotDue(now, "unit_plateau_check_date");
    // ---- end plateau ladder ----
    // (h) "Behind you": one finished goal looked back on a night (gated on its rows).
    const goalReviewDue = goalReviewTickDue(now);

    if (
      !goalReviewDue &&
      !insightDue &&
      !weeklyDue &&
      !weeklyHealthDue &&
      !nutritionDue &&
      !mealPlanDue &&
      !evolutionDue &&
      !blockAdvanceDue &&
      !triggerCheckDue &&
      !benchmarkAttnDue &&
      !checkupAttnDue &&
      !recoveryAutoDue &&
      !underfuelDue &&
      !deficitWatchDue &&
      !coverageCheckDue &&
      !volumeStepDue &&
      !unitPlateauDue
    )
      return;
    proactiveBusy = true;
    try {
      if (underfuelDue) {
        await runScheduled("underfuel_control_last_date", localToday(now), "underfuel_control_last_date", () => {
          const result = runUnderfuelingControlLoop(localToday(now));
          if (result.action !== "none") log.info(`[proactive] fuel-protection loop scheduled ${result.action}.`);
          return { outcome: result.action === "none" ? "no_op" : "succeeded", value: result };
        });
      }
      if (deficitWatchDue) {
        await runScheduled("energy_deficiency_watch_date", localToday(now), "energy_deficiency_watch_date", () => {
          const result = runEnergyDeficiencyWatch(localToday(now));
          if (result.action !== "none")
            log.info(`[proactive] low-energy-availability watch scheduled ${result.action}.`);
          return { outcome: result.action === "none" ? "no_op" : "succeeded", value: result };
        });
      }
      if (coverageCheckDue) {
        await runScheduled("plan_coverage_check_date", localToday(now), "plan_coverage_check_date", () => {
          const result = closePlanCoverageGap({ date: localToday(now), act: true });
          if (result.status === "changed")
            log.info(`[proactive] the plan left a gap; a coverage change was routed (${result.tier ?? "?"}).`);
          if (result.status === "asked")
            log.info(`[proactive] the plan leaves a gap; policy holds the change for a yes.`);
          const acted = result.status === "changed" || result.status === "asked";
          return { outcome: acted ? "succeeded" : "no_op", value: result };
        });
      }
      if (benchmarkAttnDue) {
        await runScheduled("benchmark_attention_date", localToday(now), "benchmark_attention_date", () => {
          const hasPlan = (repo.getPlan() as any[]).some((d) => Array.isArray(d.items) && d.items.length);
          if (hasPlan) {
            const entries = repo.refreshTrainingBenchmarkAttention();
            log.info(`[proactive] refreshed training benchmark attention (${entries.length} signal(s)).`);
            return { outcome: "succeeded", value: entries };
          }
          return { outcome: "no_op" };
        });
      }
      if (checkupAttnDue) {
        await runScheduled("checkup_attention_date", localToday(now), "checkup_attention_date", () => {
          // Only when there are markers on file — a fresh user with no labs has
          // nothing to schedule a recheck for (calm no-op, no churn).
          const hasMarkers = ((repo.getMarkerHistory() as any).markers || []).length > 0;
          if (hasMarkers) {
            const entries = repo.refreshDoctorLoopAttention();
            log.info(`[proactive] refreshed lab/marker recheck attention (${entries.length} signal(s)).`);
            return { outcome: "succeeded", value: entries };
          }
          return { outcome: "no_op" };
        });
      }
      if (blockAdvanceDue) {
        const blockSlot = weeklySlotStamp(now, s.coach_day, s.coach_hour);
        await runScheduled("block_advance_last_slot", blockSlot, "block_advance_last_slot", () => {
          const hasPlan = (repo.getPlan() as any[]).some((d) => Array.isArray(d.items) && d.items.length);
          if (hasPlan) {
            // Auto-create a sensible block when none is running (idempotent — never
            // resets one the athlete is mid-way through), then advance it a week —
            // but NOT a block that was only just created this slot (give it its week).
            const block = repo.ensureActiveBlock();
            // started_at is a UTC ISO instant; the age below is measured against a
            // LOCAL day, so slicing it aged an evening-created block by a day.
            const startedStamp = localDayOfStamp(block.started_at) ?? "";
            const ageDays = startedStamp ? daysBetweenStamps(startedStamp, localToday(now)) : 0;
            if (ageDays >= 6) {
              const advanced = repo.advanceBlockWeek();
              log.info(
                advanced
                  ? `[proactive] advanced the training block to ${advanced.phase} (week ${advanced.week_index} of ${advanced.total_weeks}).`
                  : `[proactive] no block to advance (calm no-op).`
              );
            } else {
              log.info(`[proactive] ensured an active training block (${block.focus}, week ${block.week_index}).`);
            }
            return { outcome: "succeeded", value: block };
          }
          return { outcome: "no_op" };
        });
      }
      if (goalReviewDue) {
        try {
          const pass = await runGoalReviewTick(now);
          if (pass?.reviewed)
            log.info(
              pass.reviewed.ok
                ? `[proactive] looked back on a finished goal (review ${pass.reviewed.id}).`
                : pass.reviewed.agent_busy
                  ? `[proactive] goal review deferred — every agent spawn permit was busy.`
                  : `[proactive] no usable goal review tonight (review ${pass.reviewed.id}); retried on a later night.`
            );
        } catch (error) {
          log.error(`[proactive] goal review pass failed`, { error });
        }
      }
      if (insightDue) {
        await runScheduled("insight_last_date", localToday(now), "insight_last_date", async () => {
          // Warm the ai_cache with a 12h freshness so the morning open is a
          // guaranteed instant hit (no agent wait on the request path), like the
          // nightly Brief precompute → saveDayRead.
          const r = await generateInsight("auto", "connection", undefined, { freshForMs: 12 * 60 * 60 * 1000 });
          if (!r.ok && r.agent_status !== "ok")
            throw schedulerTaskError("insight_last_date", r, "insight provider unavailable");
          log.info(
            r.ok ? `[proactive] stored a quiet insight.` : `[proactive] no genuine insight tonight (calm no-op).`
          );
          return { outcome: r.ok ? "succeeded" : "no_op", value: r };
        });
      }
      if (weeklyDue) {
        const weeklySlot = weeklySlotStamp(now, s.coach_day, s.coach_hour);
        await runScheduled("weekly_read_last_slot", weeklySlot, "weekly_read_last_slot", async () => {
          const r = await generateInsight("auto", "weekly_read", undefined, { freshForMs: 12 * 60 * 60 * 1000 });
          if (!r.ok && r.agent_status !== "ok")
            throw schedulerTaskError("weekly_read_last_slot", r, "weekly read provider unavailable");
          log.info(r.ok ? `[proactive] stored the weekly read.` : `[proactive] no weekly read this week (calm no-op).`);
          return { outcome: r.ok ? "succeeded" : "no_op", value: r };
        });
      }
      if (weeklyHealthDue) {
        // Refresh the whole-picture health synthesis weekly too, so it absorbs
        // training/recovery drift (new labs already refresh it immediately via the
        // enrich review pass). Pull artifact — cached, never pushed.
        const weeklySlot = weeklySlotStamp(now, s.coach_day, s.coach_hour);
        await runScheduled(
          "weekly_health_synthesis_last_slot",
          weeklySlot,
          "weekly_health_synthesis_last_slot",
          async () => {
            const r = await synthesizeHealth("auto");
            if (!r.ok)
              throw schedulerTaskError("weekly_health_synthesis_last_slot", r, "health synthesis provider unavailable");
            log.info(`[proactive] refreshed the health synthesis.`);
            return { outcome: "succeeded", value: r };
          }
        );
      }
      let mealPlanInstruction =
        "Refresh the upcoming week of meals against the athlete's current training, recovery, health directives, preferences, schedule, and accepted nutrition target.";
      let nutritionChanged = false;
      if (mealRefreshDue) {
        const protectiveInstruction = repo.getAppState(MEAL_REFRESH_INSTRUCTION_KEY);
        if (protectiveInstruction) mealPlanInstruction = protectiveInstruction;
      }
      if (nutritionDue) {
        const weeklySlot = weeklySlotStamp(now, s.coach_day, s.coach_hour);
        const nutritionRun = await runScheduled(
          "nutrition_checkin_last_slot",
          weeklySlot,
          "nutrition_checkin_last_slot",
          async () => {
            const r: any = await nutritionCheckin("auto", undefined, undefined, { initiated: "auto" });
            if (!r.ok)
              throw schedulerTaskError("nutrition_checkin_last_slot", r, "nutrition check-in provider unavailable");
            const autonomy: any = r.autonomy;
            log.info(
              r.change
                ? autonomy?.pending || autonomy?.announced
                  ? `[proactive] scheduled an adaptive nutrition change for its natural boundary.`
                  : autonomy?.tier === "quiet_apply"
                    ? `[proactive] applied a bounded adaptive nutrition change.`
                    : `[proactive] nutrition change is review-only under the configured posture.`
                : `[proactive] nutrition steady — no change (calm no-op).`
            );
            return { outcome: r.change ? "succeeded" : "no_op", value: r };
          }
        );
        const nutritionResult: any = nutritionRun?.value;
        nutritionChanged = nutritionResult?.ok === true && nutritionResult.change === true;
        if (nutritionResult?.ok && nutritionResult.change && nutritionResult.proposal?.id) {
          const target = nutritionResult.proposal?.parsed?.nutrition;
          if (Number.isFinite(Number(target?.target_kcal))) {
            mealPlanInstruction =
              `Refresh the upcoming week of meals around the coordinated nutrition target that takes effect next: ` +
              `${Math.round(Number(target.target_kcal))} kcal, ` +
              (Number(target.protein_g) > 0 ? `${Math.round(Number(target.protein_g))} g protein, ` : "") +
              `${Math.round(Number(target.carbs_g) || 0)} g carbs, and ` +
              `${Math.round(Number(target.fat_g) || 0)} g fat. Keep it aligned with training, recovery, health directives, preferences, and schedule.`;
          }
        }
      }
      if (mealPlanDue) {
        await runScheduledMealPlanDraft(now, s, mealWork, {
          instruction: mealPlanInstruction,
          nutritionChanged,
        });
      }
      if (evolutionDue) {
        const weeklySlot = weeklySlotStamp(now, s.coach_day, s.coach_hour);
        await runScheduled("program_evolution_last_slot", weeklySlot, "program_evolution_last_slot", async () => {
          // Nothing to evolve for a brand-new user with no plan — skip the agent call.
          //
          // And the scheduler deliberately does NOT compose one either, now that
          // composeWeek (src/coachOps.ts) can write a first week from nothing. That is
          // a DECISION, not a gap: a first week is the athlete's whole training shape,
          // and arriving with one they never asked for is exactly the push the
          // constitution rules out (VISION.md — pull-never-push, suggestion-not-a-gate).
          // They ask for it from the Plan tab's empty state, which enqueues the same
          // compose_week job; the draft then travels the ordinary review path. So this
          // stays a calm no-op forever, and the blank slate is answered on request.
          const hasPlan = (repo.getPlan() as any[]).some((d) => Array.isArray(d.items) && d.items.length);
          if (!hasPlan) {
            log.debug(`[proactive] no plan to evolve yet (calm no-op).`);
            return { outcome: "no_op" };
          } else if (
            enqueueTeamReviewIfDue(now, s) != null ||
            repo.getSchedulerOperation(TEAM_REVIEW_OPERATION, teamReviewSlotStamp(weeklySlot)) != null
          ) {
            // The weekly team review owns this slot's plan (see enqueueTeamReviewIfDue).
            log.info(`[proactive] the weekly team review is drafting this week's plan.`);
            return { outcome: "succeeded", value: { team_review: true } };
          } else {
            const r: any = await evolveProgram("auto", repo.AUTO_EVOLUTION_INSTRUCTION);
            if (!r.ok)
              throw schedulerTaskError("program_evolution_last_slot", r, "program evolution provider unavailable");
            // A successful fresh draft retires the prior unreviewed auto one (no pile-up).
            if (r.proposal?.id) {
              repo.supersedeAutoEvolutionDrafts(r.proposal.id);
              // Coordinate with the data-triggered path: the weekly draft has just
              // addressed whatever the data currently says, so reset the trigger's
              // cooldown + remember the condition it covered (the trigger only fires
              // again on a NEW shift, never a day after this for the same one).
              try {
                const trig = repo.programEvolutionTrigger();
                repo.setAppState("program_evolution_last_draft_date", localToday(now));
                repo.setAppState("program_evolution_trigger_sig", trig.signature);
              } catch {
                /* trigger read unavailable → leave stamps as-is */
              }
            }
            log.info(
              r.autonomy?.pending || r.autonomy?.announced
                ? `[proactive] scheduled a plan evolution for its natural boundary.`
                : r.autonomy?.tier === "quiet_apply"
                  ? `[proactive] applied a bounded plan evolution.`
                  : `[proactive] plan evolution is review-only under the configured posture.`
            );
            return { outcome: "succeeded", value: r };
          }
        });
      }
      if (recoveryAutoDue) {
        await runScheduled("recovery_auto_draft_date", localToday(now), "recovery_auto_draft_date", () => {
          const result = settleEarnedRecoveryWeek({ date: localToday(now), act: true });
          if (result.status === "changed")
            log.info(
              `[proactive] an earned recovery week (${result.arm ?? "?"}) was set up for ${result.lands_on ?? "?"} (${result.tier ?? "?"}).`
            );
          if (result.status === "asked") log.info(`[proactive] an earned recovery week is held for a yes.`);
          const acted = result.status === "changed" || result.status === "asked" || result.withdrawn.length > 0;
          return { outcome: acted ? "succeeded" : "no_op", value: result };
        });
      }
      // (g') The daily volume step runs after the recovery week it must never stack on;
      //      a week drafted, coming or running is one of its own holds.
      if (volumeStepDue) {
        await runScheduled("volume_step_check_date", localToday(now), "volume_step_check_date", () => {
          const result = settleVolumeStep({ date: localToday(now), act: true });
          if (result.status === "routed")
            log.info(`[proactive] the log earned a set; a volume step was routed (${result.tier ?? "?"}).`);
          return { outcome: result.status === "routed" ? "succeeded" : "no_op", value: result };
        });
      }
      // ---- the plateau ladder (unit-plateau-change.ts): after the volume step ----
      if (unitPlateauDue) {
        await runScheduled("unit_plateau_check_date", localToday(now), "unit_plateau_check_date", () => {
          const result = settleUnitPlateau({ date: localToday(now), act: true });
          if (result.status === "routed")
            log.info(`[proactive] a plateau lever (${result.lever ?? "?"}) was routed (${result.tier ?? "?"}).`);
          // One quiet question for whoever the balance and bone block is for (age-work-today.ts).
          const offered = offerAgeWork(localToday(now));
          const acted = result.status === "routed" || result.withdrawn.length > 0 || offered;
          return { outcome: acted ? "succeeded" : "no_op", value: result };
        });
      }
      // ---- end plateau ladder ----
      if (triggerCheckDue) {
        await runScheduled(
          "program_evolution_trigger_date",
          localToday(now),
          "program_evolution_trigger_date",
          async () => {
            const hasPlan = (repo.getPlan() as any[]).some((d) => Array.isArray(d.items) && d.items.length);
            const trig = hasPlan
              ? repo.programEvolutionTrigger()
              : { due: false, reasons: [] as string[], signature: "" };
            // Fire ONLY on a genuine shift: the condition signature changed since the
            // last auto-evolution draft (a standing weak point drafts once, not daily)
            // AND a calm minimum spacing has elapsed (never two drafts within 5 days).
            const MIN_GAP_DAYS = 5;
            const lastSig = repo.getAppState("program_evolution_trigger_sig");
            const lastDraft = repo.getAppState("program_evolution_last_draft_date");
            const gapOk = !lastDraft || daysBetweenStamps(lastDraft, localToday(now)) >= MIN_GAP_DAYS;
            const sigChanged = !!trig.signature && trig.signature !== lastSig;
            if (trig.due && sigChanged && gapOk) {
              const task = `The athlete's logged training data has materially shifted: ${trig.reasons.join(" ")} Evolve the plan to address this NOW — rotate a close variation into what has stalled (don't just add load), build toward the under-trained groups (core / grip / a lagging pattern), and keep it fresh. Prefer 1-3 focused, well-justified changes. Explain each in plain words.`;
              const r: any = await evolveProgram("auto", repo.AUTO_EVOLUTION_INSTRUCTION, undefined, { task });
              if (!r.ok)
                throw schedulerTaskError(
                  "program_evolution_trigger_date",
                  r,
                  "triggered evolution provider unavailable"
                );
              if (r.proposal?.id) {
                // Shares the weekly draft's single-slot dedup AND records the condition
                // it covered + resets the cooldown clock.
                repo.supersedeAutoEvolutionDrafts(r.proposal.id);
                repo.setAppState("program_evolution_trigger_sig", trig.signature);
                repo.setAppState("program_evolution_last_draft_date", localToday(now));
              }
              log.info(
                r.autonomy?.pending || r.autonomy?.announced
                  ? `[proactive] data-triggered plan evolution scheduled (${trig.reasons.length} reason(s)).`
                  : r.autonomy?.tier === "quiet_apply"
                    ? `[proactive] data-triggered plan evolution applied (${trig.reasons.length} reason(s)).`
                    : `[proactive] data-triggered plan evolution is review-only under the configured posture.`
              );
              return { outcome: "succeeded", value: r };
            } else if (trig.due) {
              log.debug(`[proactive] training shifted but already drafted / within cooldown (calm no-op).`);
            }
            return { outcome: "no_op" };
          }
        );
      }
    } finally {
      proactiveBusy = false;
    }
  };

  // Garmin auto-sync: first attempt ~45s after boot, then roughly every 6 hours.
  // Configuration (saved/env credentials or exported token files) is re-checked
  // on every pass — same live-settings pattern as the coach tick — so saving
  // Garmin credentials in Settings starts syncing within a minute, no restart.
  // The 6h clock only advances when a sync actually runs; unconfigured passes
  // are a cheap settings read + two fs.existsSync calls.
  //
  // A FAILED pass does not wait the full six hours: it retries after
  // garminFailureRetryMs (30 min, doubling per consecutive failure, capped at the
  // interval); a success resets the ladder. Between full passes, during the owner's
  // waking hours, the minute tick also asks the light arrival question (garmin.ts
  // requestGarminLightCheck) every GARMIN_LIGHT_CHECK_MINUTES: one list call, and a
  // two-day pass only when it names an activity Cairn has not stored.
  const GARMIN_INTERVAL_MS = 6 * 60 * 60 * 1000;
  let garminDueAt = Date.now() + 44_000; // gate opens just before the 45s boot pass fires
  let garminBusy = false;
  const garminLadder = garminRetryLadder(GARMIN_INTERVAL_MS);
  const garminFailed = (error: unknown) => {
    garminDueAt = garminLadder.failed();
    recordSchedulerFailure("garmin_auto_sync", error);
    log.error(`[garmin] auto-sync failed; retrying in ${Math.round((garminDueAt - Date.now()) / 60_000)} min`, {
      error,
    });
  };
  const garminTick = async () => {
    if (garminBusy) return;
    if (Date.now() < garminDueAt) {
      void garminLightTick();
      return;
    }
    try {
      const { isGarminConfigured, syncGarmin } = await import("./garmin.js");
      if (!isGarminConfigured()) return;
      garminBusy = true;
      garminDueAt = Date.now() + GARMIN_INTERVAL_MS;
      const r = await syncGarmin(); // records garmin_last_sync_at/status itself
      if (r.ok) {
        garminLadder.succeeded();
        log.info(`[garmin] auto-sync ok: ${r.activities} activities, ${r.daily_metrics} daily metric days.`);
        // A sync that brought news moves the coach context's key; rebuild it here
        // and Today's own parts rather than on the next open (after a quiet pass, a no-op).
        prepareTodaySoon({ context: true });
      } else {
        garminFailed(new Error(String(r.error || "sync failed")));
      }
    } catch (e: any) {
      garminFailed(e);
    } finally {
      garminBusy = false;
    }
  };
  let garminLightBusy = false;
  const garminLightTick = async () => {
    if (garminLightBusy || GARMIN_LIGHT_CHECK_MS <= 0) return;
    if (!garminLightCheckHour(nowContext(new Date()).hour)) return;
    garminLightBusy = true;
    try {
      const { isGarminConfigured, requestGarminLightCheck } = await import("./garmin.js");
      if (!isGarminConfigured()) return;
      const r = await requestGarminLightCheck({ minIntervalMs: GARMIN_LIGHT_CHECK_MS });
      if (r.result?.ok) {
        log.info(`[garmin] light check landed ${r.result.activities} activities (${r.news}).`);
        prepareTodaySoon({ context: true });
      }
    } catch (e: any) {
      // requestGarminLightCheck never throws; this is the import failing. Calm: the
      // full pass still runs on its own clock.
      log.warn(`[garmin] light check skipped: ${e?.message ?? e}`);
    } finally {
      garminLightBusy = false;
    }
  };

  // Nightly Brief precompute: once per day in the small hours, compute & cache
  // today's canonical day-read so the morning open is instant (no agent wait on
  // the request path). Runs against the configured rotation; a failed compute
  // still caches the deterministic floor. PRECOMPUTE_HOUR is declared up top.
  // A precompute that throws must not cost the day: the gate stamps the date only
  // once the read (or the floor) is actually cached, and caps the day at two
  // attempts so a repeatedly failing run cannot retry every minute of the hour.
  // The await is bounded because precomputeDayRead ends in an external agent —
  // one that never settles would otherwise hold the latch for the life of the
  // process and stop the nightly warm silently, forever. The deadline also ABORTS
  // the run it gave up on, so the remaining attempt starts a fresh one instead of
  // re-joining the dead lane (see the tick body).
  const precomputeGate = createDailyOnceGate();
  const precomputeTick = async () => {
    const now = new Date();
    if (nowContext(now).hour !== PRECOMPUTE_HOUR) return;
    // Warm the DEVICE's calendar date (recorded client zone), not the server's, so
    // a traveling owner's morning open still lands on a cached read.
    const stamp = warmToday(now);
    if (!precomputeGate.claim(stamp)) return; // already done, running, or out of attempts
    try {
      // The watch has its own sync clock, so at 04:00 last night is routinely still
      // on the device. Asking the agent for the day's sentence then writes it BLIND —
      // and with one wording per identity that blind sentence is the one the morning
      // keeps. So warm only the deterministic floor until the night exists; the first
      // agent run happens after the first morning sync or the first open, whichever
      // lands first (a floor row self-heals via ensureDayReadRefresh on open).
      if (sleepRowExistsFor(stamp)) {
        // The deadline ABORTS the run it bounds. Releasing the latch alone left the
        // abandoned precompute running, and computeCanonicalDayRead holds one lane
        // per date — so the second attempt joined the same never-settling promise
        // and the "retry" was no retry at all, while the dead CLI went on holding an
        // agent permit. Aborting drops it out of the spawn queue or SIGKILLs the
        // subprocess, retires the lane, and lets the retry be a real one.
        const bail = new AbortController();
        try {
          await withDeadline(
            precomputeDayRead(stamp, { signal: bail.signal }),
            PRECOMPUTE_MAX_MS,
            "day-read precompute"
          );
        } catch (e) {
          bail.abort();
          throw e;
        }
        log.info(`[brief] precomputed today's day-read for ${stamp}.`);
      } else {
        precomputeDayReadFloor(stamp);
        log.info(`[brief] warmed the deterministic floor for ${stamp} (last night has not synced yet).`);
      }
      precomputeGate.succeed(stamp);
      prepareTodaySoon({ context: true });
    } catch (e: any) {
      precomputeGate.release(); // the day is NOT spent — the hour keeps its retry
      recordSchedulerFailure("day_read_precompute", e);
      log.error(`[brief] nightly precompute failed`, { error: e });
    }
  };

  // Stream 2 — quiet nightly memory housekeeping (once per day, at or after
  // MEMORY_HOUR; see memoryMaintenanceDue for the durable ownership). Each pass:
  // reconcile passed suggestions → durable learnings (deterministic, always), then
  // consolidate the memory store and grow about_me (agentic, best-effort — a failed
  // agent is a calm no-op). NEVER notifies; this is pure background curation the
  // user never has to think about.
  let memoryBusy = false;
  const memoryTick = async () => {
    if (memoryBusy) return;
    const now = new Date();
    if (!memoryMaintenanceDue(now)) return;
    const stamp = localToday(now);
    memoryBusy = true;
    try {
      await runScheduled(MEMORY_MAINT_STATE_KEY, stamp, MEMORY_MAINT_STATE_KEY, async () => {
        // 1. Deterministic outcome reconciliation — no agent, never fails the pass.
        try {
          const rec = repo.reconcileSuggestions();
          if (rec.learnings > 0)
            log.info(`[memory] reconciled ${rec.reconciled} suggestions → ${rec.learnings} learnings.`);
        } catch (e: any) {
          recordSchedulerFailure("memory_reconcile", e);
          log.error(`[memory] reconcile failed`, { error: e });
        }
        // 1a. Mature generalized expectations before rebuilding the response model,
        // so the same nightly pass can learn from any newly authoritative verdict.
        try {
          const evaluated = evaluateMatureExpectations(stamp, { limit: 200 });
          if (evaluated.evaluated > 0) {
            log.info(`[brain] evaluated ${evaluated.evaluated}/${evaluated.scanned} matured expectation(s).`);
          }
          // Held questions whose time is up close here too, without an agent or a word.
          settleInsightThreads(stamp);
          // A change that missed its prediction used to stay applied forever with
          // nobody told. File ONE quiet in-app note per such change on the
          // attention schedule, and retire the notes that have had their say.
          // Nothing is reverted and nothing is pushed — it waits to be read.
          const noted = surfaceExpectationMisses(evaluated.evaluations, stamp);
          const quieted = releaseStaleExpectationFollowups(stamp);
          if (noted.length || quieted) {
            log.info(`[brain] change follow-ups: ${noted.length} noted, ${quieted} released.`);
          }
          // …and the second half of the same fact: where the miss says the CHANGE
          // made the work worse, draft the step back and hand it to the autonomy
          // layer. Same evaluation set as the note above, so the two can never
          // disagree about which changes failed. Nothing is applied here — policy
          // decides whether the draft lands quietly, announces, or waits for review.
          const revisions = queueExpectationRevisions(evaluated.evaluations, stamp);
          const queued = revisions.filter((entry: { status: string }) => entry.status === "queued");
          if (revisions.length) {
            log.info(
              `[brain] step-backs: ${queued.length} queued (${queued.map((entry: { tier?: string | null }) => entry.tier ?? "?").join(", ") || "-"}), ` +
                `${revisions.length - queued.length} skipped.`
            );
          }
        } catch (e: any) {
          recordSchedulerFailure("maturity_evaluation", e);
          log.error(`[brain] maturity evaluation failed`, { error: e });
        }
        // 1b. Rebuild the PERSONAL-RESPONSE model (deterministic) from the freshly
        //     reconciled history + latest logs — cache it + promote the load-bearing
        //     patterns into memory so the coach voice personalizes. Pull, never push.
        try {
          repo.saveReactionModel();
        } catch (e: any) {
          recordSchedulerFailure("reaction_model_rebuild", e);
          log.error(`[memory] reaction-model rebuild failed`, { error: e });
        }
        // 1b′. Rebuild the FELT-SIGNALS model (deterministic) — what the athlete's own
        //      subjective steers / check-ins / fueling reads reveal — and cache it so
        //      getCoachContext + the Brief read it cheaply. Pull, never push; sparse
        //      data yields nothing. Isolated so it never sinks the nightly pass.
        try {
          repo.saveFeltSignals();
        } catch (e: any) {
          recordSchedulerFailure("felt_signals_rebuild", e);
          log.error(`[memory] felt-signals rebuild failed`, { error: e });
        }
        // 1b‴. The PUSH OFFER (deterministic, src/repo/push-offer.ts): when the log says
        //      the athlete is carrying the program with room to spare and no floor holds,
        //      file ONE ask-tier "want to open the throttle?" with falsifiable
        //      expectations. It never changes the drive — only the athlete's yes does —
        //      and it waits on the training-drive read. Pull, never push.
        try {
          const offer = offerPushStanceIfEarned(stamp);
          if (offer.filed || offer.lapsed) {
            log.info(
              `[brain] push offer: ${offer.filed ? "filed" : offer.reason}${offer.lapsed ? `, ${offer.lapsed} lapsed` : ""}.`
            );
          }
        } catch (e: any) {
          recordSchedulerFailure("push_offer", e);
          log.error(`[brain] push offer evaluation failed`, { error: e });
        }
        // 1b″. Rebuild the LEARNED CROSS-DOMAIN models (deterministic) — endurance→
        //      strength interference + short-sleep→fueling — and cache them so
        //      getCoachContext + the Brief read them cheaply. Pull, never push; sparse
        //      data yields nothing. Isolated so it never sinks the nightly pass.
        try {
          repo.saveLearnedModels();
        } catch (e: any) {
          recordSchedulerFailure("learned_models_rebuild", e);
          log.error(`[memory] learned-models rebuild failed`, { error: e });
        }
        // 1c. Write the plain-language NARRATIVE over the freshly rebuilt patterns
        //     (agentic, best-effort). A quiet/failed agent leaves the prior narrative,
        //     and an emptied model already cleared it in saveReactionModel. Pull, never push.
        try {
          const { refreshReactionNarrative } = await import("./coachOps.js");
          const rn: any = await refreshReactionNarrative("auto");
          if (rn.ok && rn.narrative) log.info(`[memory] refreshed the reaction-model narrative.`);
        } catch (e: any) {
          recordSchedulerFailure("reaction_narrative_refresh", e);
          log.error(`[memory] reaction-model narrative refresh failed`, { error: e });
        }
        // 2. Agentic consolidation + about-me growth — best-effort, lazy-imported.
        try {
          const { consolidateMemory, growAboutMe } = await import("./coachOps.js");
          const c = await consolidateMemory("auto");
          if (c.ok && (c.merged || c.superseded || c.promoted))
            log.info(`[memory] consolidated: ${c.merged} merged, ${c.superseded} superseded, ${c.promoted} promoted.`);
          const g = await growAboutMe("auto");
          if (g.ok && (g as any).changed) log.info(`[memory] grew about_me from memory.`);
        } catch (e: any) {
          recordSchedulerFailure("memory_consolidation", e);
          log.error(`[memory] nightly consolidation failed`, { error: e });
        }
        // 3. Agentic exercise-name tidy — best-effort, pull-never-push. Messy /
        //    duplicate movement titles self-align over time so the volume +
        //    progression read stays clean (never touches logged numbers).
        try {
          const { reconcileExercises } = await import("./coachOps.js");
          // Nightly, background: fill only empty groups — never override a group the
          // athlete may have set (that override is reserved for the user-initiated "Tidy").
          const x: any = await reconcileExercises("auto", undefined, { authoritativeGroups: false });
          if (x.ok && x.applied)
            log.info(`[memory] tidied exercise names: ${x.applied} alias(es) across ${x.aligned} movement(s).`);
        } catch (e: any) {
          recordSchedulerFailure("exercise_reconciliation", e);
          log.error(`[memory] nightly exercise tidy failed`, { error: e });
        }
        // 3b. The exercise-profile backfill takes its next few lifts (capped, idempotent, and
        //     it never queues ahead of other enrichment work).
        try {
          const { enqueueExerciseProfileBackfill } = await import("./enrich.js");
          enqueueExerciseProfileBackfill();
        } catch (e: any) {
          log.error(`[memory] nightly exercise-profile backfill failed to queue`, { error: e });
        }
        // 4. Storage housekeeping (deterministic). Old Garmin payloads lose the
        //    per-minute series nothing reads back (repo/garmin-raw-compaction.ts), and
        //    finished agent-job rows past retention go — boot used to be the only prune,
        //    so a process up for months never ran it. A compaction that freed real
        //    space checkpoints the WAL and VACUUMs; a failure there is logged, never
        //    thrown into the pass.
        try {
          const pruned = repo.pruneFinishedAgentJobs();
          if (pruned) log.info(`[memory] pruned ${pruned} finished agent job(s) past retention.`);
        } catch (e: any) {
          recordSchedulerFailure("agent_jobs_prune", e);
          log.error(`[memory] agent-job prune failed`, { error: e });
        }
        try {
          const { compacted } = compactOldGarminRawPayloads({ today: stamp });
          if (compacted) log.info(`[memory] compacted ${compacted} old Garmin day payload(s).`);
          if (compacted > GARMIN_RAW_RECLAIM_MIN_ROWS) {
            const reclaimed = reclaimDatabaseSpace();
            if (reclaimed.ok) log.info(`[memory] reclaimed database space (WAL checkpoint + VACUUM).`);
            else log.warn(`[memory] could not reclaim database space: ${reclaimed.error}`);
          }
        } catch (e: any) {
          recordSchedulerFailure("garmin_raw_compaction", e);
          log.error(`[memory] Garmin payload compaction failed`, { error: e });
        }
        // Every step above isolates its own failure, so reaching here means the pass
        // ran. Acknowledging the day is what makes the next tick skip it — and what a
        // process restarted later today reads instead of running it all again.
        return { outcome: "succeeded" as const };
      });
    } finally {
      memoryBusy = false;
    }
  };

  // ---- Self-hosted update check (pull-never-push). Once per day at most, gated
  //      on settings.update_check_enabled. Reaches the GitHub Releases API and
  //      STORES the result in app_state; nothing notifies — the Settings → Data
  //      card reads it. Provider failures use the same bounded durable retry
  //      contract as coaching work; a legitimate successful check acknowledges
  //      the day while the last good cache remains available throughout. ----
  let updateCheckBusy = false;
  const updateCheckTick = async () => {
    if (updateCheckBusy) return;
    const today = localToday();
    const now = new Date();
    // The day's stamp FIRST. Both reads are one statement, but the slot is acknowledged
    // for all but one minute of the day, so asking the cheaper, more selective question
    // first drops a settings read (and its JSON parsing) from every other idle minute.
    if (!dailySlotDue(now, "update_check_last_date")) return;
    if (!repo.getSettings().update_check_enabled) return;
    updateCheckBusy = true;
    try {
      await runScheduled("update_check_last_date", today, "update_check_last_date", async () => {
        const r = await checkForUpdate();
        if (r.error) throw new Error(String(r.error));
        if (r.update_available)
          log.info(`[update] a newer Cairn is available: ${r.latest} (running ${r.current}) — see Settings → Data.`);
        else log.debug(`[update] up to date (${r.current}).`);
        return { outcome: "succeeded", value: r };
      });
    } finally {
      updateCheckBusy = false;
    }
  };

  // ---- Opt-in usage ping (src/usagePing.ts). OFF unless settings.usage_ping_enabled
  //      AND a feedback service is configured; at most weekly, failures silent and not
  //      recorded as scheduler failures (a missing ping is not a defect). ----
  let usagePingBusy = false;
  const usagePingTick = async () => {
    if (usagePingBusy) return;
    usagePingBusy = true;
    try {
      await maybeSendUsagePing();
    } finally {
      usagePingBusy = false;
    }
  };

  // ---- Connected-brain propagation (labs → nutrition / training / watch). ----
  //      deriveDirectives() is diff-based, idempotent and feedback-suppressing, and folds a
  //      coarse monthly reading-AGE bucket into its signature — so the PASSAGE OF TIME alone
  //      moves a directive (an aging finding picks up its age note, then softens to
  //      uncertain past a year). Nothing ever ran it on a timer, though: it only fired when
  //      a lab landed or someone hit /api/directives/derive, so on a quiet month the
  //      propagation engine was dormant and directives aged silently.
  //
  //      Deliberately its OWN tick and NOT a step inside proactiveTick: this is
  //      deterministic, spawns no agent and pushes nothing, so the connected brain must not
  //      be tied to the settings.proactive_enabled toggle.
  //
  //      The daily slot flips at LOCAL MIDNIGHT — hours before PRECOMPUTE_HOUR — so the
  //      nightly Brief precompute warms against fresh directives, instead of a derive
  //      invalidating the cached read moments after it was computed.
  let propagationBusy = false;
  const propagationTick = async () => {
    if (propagationBusy) return;
    const now = new Date();
    if (!dailySlotDue(now, "directive_derive_date")) return;
    propagationBusy = true;
    holdProteinHeading(localToday(now));
    try {
      await runScheduled("directive_derive_date", localToday(now), "directive_derive_date", () => {
        // No markers on file → nothing to propagate. Calm no-op (mirrors the
        // checkup-attention guard), and it still acknowledges the day.
        const hasMarkers = ((repo.getMarkerHistory() as any).markers || []).length > 0;
        if (!hasMarkers) return { outcome: "no_op" };
        const out = repo.deriveDirectives();
        // Log only when something actually moved — an unchanged pass is the common case
        // and must stay silent.
        if (out.derived > 0) log.info(`[brain] re-derived the connected brain (${out.derived} directive(s) moved).`);
        return { outcome: "succeeded", value: out };
      });
    } finally {
      propagationBusy = false;
    }
  };

  // ---- The personal HR model (observed max, threshold, zone bands). ----
  //      Derived, never a population formula, and a pure function of logged
  //      activity plus the calibration ledger — so it is re-derived on a daily
  //      slot for exactly the reason directives are: the PASSAGE OF TIME alone
  //      moves it. A field test ages out of its 120-day window; the 183-day
  //      observation window slides off an old peak; a resting-HR reading goes
  //      stale and stops counting. Nothing here spawns an agent or pushes
  //      anything, so like the propagation tick it is independent of the
  //      proactive toggle. The sync path re-derives too (fresh runs land there
  //      first); this is the floor that runs on a week with no sync at all.
  let hrModelBusy = false;
  const hrModelTick = async () => {
    if (hrModelBusy) return;
    const now = new Date();
    if (!dailySlotDue(now, "hr_model_derive_date")) return;
    hrModelBusy = true;
    try {
      await runScheduled("hr_model_derive_date", localToday(now), "hr_model_derive_date", () => {
        const model = repo.deriveHrModel(localToday(now));
        // A model with nothing to read is a calm no-op — an athlete who logs no
        // heart rate is not a failure, and the day is still acknowledged.
        if (model.confidence === "insufficient") return { outcome: "no_op" };
        return { outcome: "succeeded", value: model };
      });
    } finally {
      hrModelBusy = false;
    }
  };

  // ---- Week-ahead cache warm (day rollover). ----
  //      GET /api/week-ahead never spawns a coaching CLI inline — a cold or
  //      stale cache is served the deterministic floor/stale-cache answer, and a
  //      background job fills the cache for the NEXT open. This tick makes that
  //      next-open case rare: once per local day it checks the fresh cacheKey
  //      and kicks (or joins, via ensureWeekAheadJob's dedup) the same job, so
  //      the forward look is usually already warm before the athlete's first
  //      open. Enqueue-only — the task body never awaits the agent computation
  //      itself (ensureWeekAheadJob just creates/joins the durable job row and
  //      returns), so a slow or hung CLI can never hold up this tick.
  //      For an athlete whose watch reports nights, the warm waits for the night it
  //      would otherwise be sketched without (weekAheadWarmAwaitsNight): a new night
  //      is MATERIAL to the week-ahead gate, so a midnight warm was always followed by
  //      a second run the moment the morning sync landed. The slot is left untouched
  //      while it waits, so the minute tick picks it up as soon as the night is in.
  let weekAheadWarmBusy = false;
  const weekAheadWarmTick = async () => {
    if (weekAheadWarmBusy) return;
    const now = new Date();
    if (!dailySlotDue(now, "week_ahead_warm_date")) return;
    if (weekAheadWarmAwaitsNight(localToday(now), now)) return;
    weekAheadWarmBusy = true;
    try {
      await runScheduled("week_ahead_warm_date", localToday(now), "week_ahead_warm_date", () => {
        const { needsRefresh, cacheKey } = weekAheadServe(localToday(now));
        if (needsRefresh) ensureWeekAheadJob(undefined, cacheKey);
        return { outcome: "succeeded", value: { needsRefresh } };
      });
    } finally {
      weekAheadWarmBusy = false;
    }
  };

  const s = repo.getSettings(); // also lazily creates the row (seeding env defaults)
  const schedulerZone = repo.recordedClientTimeZone() ?? "server local time until a device reports its zone";
  log.info(
    `Background coaching cadence: day=${s.coach_day}, hour=${s.coach_hour}, timezone=${schedulerZone}, strategy=${s.agent_strategy}.`
  );
  log.info(
    s.proactive_enabled
      ? "Quiet proactivity enabled (insights wait in-app; never pushed)."
      : "Quiet proactivity disabled (enable it in Settings)."
  );
  // Scheduler work has no request header, so re-establish the most recently
  // observed PWA timezone for every pass. The lookup happens per tick: travel or
  // daylight-saving changes take effect without a restart.
  const inOwnerTimeZone =
    <T>(fn: () => T) =>
    () =>
      runWithTimeZone(repo.recordedClientTimeZone(), fn);
  setInterval(inOwnerTimeZone(tick), 60_000); // check every minute
  setInterval(inOwnerTimeZone(boundaryApplyTick), 60_000);
  setInterval(inOwnerTimeZone(revisionTick), 60_000);
  // The weekly team review's own poll, so a failed attempt retries on its backoff
  // inside the review's grace window (the evolution slot enqueues the first one).
  setInterval(
    inOwnerTimeZone(() => {
      try {
        enqueueTeamReviewIfDue(new Date(), repo.getSettings());
      } catch (e: any) {
        recordSchedulerFailure("team_review_conference", e);
      }
    }),
    60_000
  );
  setInterval(inOwnerTimeZone(proactiveTick), 60_000);
  setInterval(inOwnerTimeZone(garminTick), 60_000);
  setInterval(inOwnerTimeZone(precomputeTick), 60_000);
  setInterval(inOwnerTimeZone(memoryTick), 60_000); // Stream 2: nightly memory maintenance
  setInterval(inOwnerTimeZone(updateCheckTick), 60_000); // self-hosted update check (≤ once/day)
  setInterval(usagePingTick, 60 * 60_000); // opt-in usage ping (≤ once/week; inert by default)
  setInterval(inOwnerTimeZone(propagationTick), 60_000); // connected-brain re-derivation (≤ once/day)
  setInterval(inOwnerTimeZone(hrModelTick), 60_000); // personal HR model re-derivation (≤ once/day)
  setInterval(inOwnerTimeZone(weekAheadWarmTick), 60_000); // week-ahead cache warm (≤ once/day)
  setInterval(heartbeatTick, 60_000); // readiness evidence; no agent/provider dependency
  setTimeout(inOwnerTimeZone(garminTick), 45_000); // the boot-time pass; later passes ride the minute tick
  setTimeout(inOwnerTimeZone(updateCheckTick), 30_000); // first update check shortly after boot (then daily)
  setTimeout(usagePingTick, 90_000); // first usage-ping consideration well after boot, never in its path
  setTimeout(inOwnerTimeZone(propagationTick), 20_000); // catch up a day the process slept through
  setTimeout(inOwnerTimeZone(hrModelTick), 25_000); // same catch-up for the HR model
  setTimeout(inOwnerTimeZone(weekAheadWarmTick), 30_000); // catch up a day the process slept through
  setTimeout(inOwnerTimeZone(boundaryApplyTick), 5_000);
  setTimeout(inOwnerTimeZone(revisionTick), 15_000);

  // Boot warm: if today's read isn't cached yet (e.g. a mid-day restart), compute
  // it in the background so the very next open is instant too. Safe no-op when an
  // agent is unreachable — it caches the deterministic floor.
  setTimeout(
    inOwnerTimeZone(() => {
      const today = warmToday();
      // Day one (no week, nothing logged — a fresh install before its welcome) reads by
      // its own deterministic rule; there is nothing for an agent to write about yet,
      // so the boot warm is the floor and spends no provider run.
      // With background coaching off no agent is asked either: opening the day still is.
      const quiet = !repo.getSettings().proactive_enabled;
      if (!repo.getCachedDayRead(today) && (quiet || isStartingOut())) {
        precomputeDayReadFloor(today);
        log.info(`[brief] warmed the deterministic floor for ${today} (${quiet ? "background coaching off" : "day one"}).`);
      } else if (!repo.getCachedDayRead(today)) {
        precomputeDayRead(today)
          .then(() => log.info(`[brief] warmed today's day-read for ${today}.`))
          .catch((error) => recordSchedulerFailure("day_read_boot_warm", error));
      }
    }),
    15_000
  );

  // Round W2.2: the exercise-guide library used to wait on a manual tap in Settings
  // before any how-to section existed at all — a bounded (~1 MB), idempotent
  // download that never overwrites a hand-confirmed link or refusal (both survive
  // re-import). Run it in the background, only while the table is genuinely empty
  // and there are exercises to match (metadata only — photos stay lazy). A failure
  // (offline, upstream down) retries every few hours instead of waiting for the next
  // boot; the outcome is recorded in app_state. Never in the test harness or the
  // smoke server (exerciseGuideAutoImportAllowed). The Settings button remains the
  // explicit re-import.
  if (exerciseGuideAutoImportAllowed()) {
    const guidePass = () => {
      exerciseGuideAutoImportPass()
        .then((outcome) => {
          if (outcome === "imported")
            log.info("[exercise-guide] auto-imported the movement library in the background.");
          if (outcome === "failed" || outcome === "no_exercises") {
            setTimeout(inOwnerTimeZone(guidePass), EXERCISE_GUIDE_AUTO_IMPORT_RETRY_MS).unref?.();
          }
        })
        .catch((error) => recordSchedulerFailure("exercise_guide_auto_import", error));
    };
    setTimeout(inOwnerTimeZone(guidePass), 10_000).unref?.();
  }
}
