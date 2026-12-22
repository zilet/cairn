import { createProgressBus, createSerialRunner } from "./jobRunner.js";
import { isAgentJobKind } from "./agentJobKinds.js";
import {
  AGENT_BUSY_RETRY_MS,
  clearAgentBusyDeferrals,
  isAgentBusyError,
  isAgentBusyResult,
  noteAgentBusyDeferral,
} from "./agent-busy.js";
import * as repo from "./repo.js";
import {
  suggestSession,
  composeDailySession,
  suggestSessionAdditions,
  draftCoachProposal,
  evolveProgram,
  composeWeek,
  draftMealPlan,
  swapMealAgentic,
  generateRecipe,
  nutritionCheckin,
  generateInsight,
  runHealthReview,
  synthesizeHealth,
  distillChat,
  weekAheadRead,
  reconcileMarkers,
  checkHealthDuplicates,
  runResearch,
  reconcileExercises,
  consolidateMemory,
  growAboutMe,
  onboardFromText,
  whatIf,
  reviewGoal,
  welcomeCoach,
  welcomeWeekFrom,
  welcomeWeekPreview,
} from "./coachOps.js";
import { recordFirstWeekOutcome } from "./repo/first-week.js";
import { readToday } from "./domain/brain/day-read-use-case.js";
import { runCaseConference } from "./domain/brain/case-conference.js";
import { pickThreadToFollow } from "./domain/brain/insight-threads.js";
import { applyDueAnnouncedDecisions, applyProposalWithAutonomy } from "./domain/brain/autonomy-service.js";
import {
  isAthleteRequestedRestructure,
  recoverStructureBuilds,
  registerStructureBuildEnqueuer,
  settleStructureBuild,
} from "./domain/brain/structure-request.js";
import { SPECIALIST_DOMAINS, type SpecialistDomain } from "./brain/specialist-contract.js";
import { normalizeStrictCaseConferenceDecision } from "./brain/case-conference-contract.js";
import { diagnosticErrorName, recordAsyncFailure } from "./diagnostics.js";
import { addDaysISO, localDateISO } from "./repo/shared.js";
import { runUnderfuelingControlLoop } from "./domain/brain/underfueling-service.js";
import { log } from "./log.js";

// Durable, in-process agent-job engine — the GENERALIZATION of chatTurns.ts for
// the other blocking agentic ops. An op is no longer a request held open for
// 90–300s on a CLI subprocess: the API persists an `agent_jobs` row (status
// 'queued') and hands the id here. This SERIAL worker (one CLI agent at a time,
// like enrich.ts / chatTurns.ts) drains the queue, runs the existing coachOp,
// records a thin pointer to the already-persisted result row + the contract body,
// and emits live progress on an event bus the SSE endpoint forwards. Because the
// job lives in SQLite, an op interrupted by a tab switch / reload / restart
// survives (the PWA rebuilds in-flight + queued jobs from listActiveAgentJobs).
//
// Degrades exactly like the rest of the loop: no enabled agent → the coachOp
// returns its designed ok:false, recorded as the job's `done` result (NOT an
// error — ok:false is a valid outcome the client renders); a real throw → the
// job is marked 'error', nothing escapes the drain loop.

// ---------- progress bus ----------
// One emitter, one event name per job ("job:<id>"). The SSE handler subscribes
// for the job it's streaming; the worker emits on every phase change and on the
// terminal transition. Progress is phase captions (optionally with a determinate
// `frac`), PLUS — for the four prose-bearing ops (health synthesis, session-suggest,
// nutrition check-in, weekly read) — live `delta` events carrying the athlete-facing
// prose token by token, so it paints into the waiting card. Deltas are EPHEMERAL:
// bus-only, never persisted to the agent_jobs row (a reconnecting client rebuilds
// state from the row + gets the final result on `done`).
export type JobEvent =
  | { type: "phase"; job: any }
  | { type: "delta"; delta: string }
  | { type: "done"; job: any; result: any }
  | { type: "error"; job: any; message: string }
  | { type: "canceled"; job: any };

const jobBus = createProgressBus<JobEvent>("job");
function emit(id: number, payload: JobEvent): void {
  jobBus.emit(id, payload);
}
export function onJobEvent(id: number, listener: (e: JobEvent) => void): () => void {
  return jobBus.on(id, listener);
}

// The job kinds whose coachOp writes athlete-facing prose worth streaming. Only these
// wire an `onDelta` hook into the op; every other kind runs prose-free (or is
// JSON-only) and streams nothing. Exported (with the predicate) so the wiring is
// unit-testable and stays in lockstep with the reshaped prompts in prompt.ts.
export const STREAM_DELTA_KINDS = new Set([
  "health_synthesis",
  "session_suggest",
  "session_compose",
  "session_additions",
  "nutrition_checkin",
  "weekly_read",
]);
export function jobStreamsDeltas(kind: string): boolean {
  return STREAM_DELTA_KINDS.has(kind);
}

// Push one live prose chunk onto a job's bus (the onDelta target for the streaming
// kinds). Kept exported + thin so the delta path is exercisable via onJobEvent in tests.
export function emitJobDelta(id: number, delta: string): void {
  if (delta) emit(id, { type: "delta", delta });
}

export interface BrainReviewActionDeps {
  nutritionCheckin?: typeof nutritionCheckin;
  generateInsight?: typeof generateInsight;
  applyProposalWithAutonomy?: typeof applyProposalWithAutonomy;
  buildProgressionProposal?: typeof repo.buildProgressionProposal;
  runUnderfuelingControlLoop?: typeof runUnderfuelingControlLoop;
}

function nutritionReviewDue(event: any): { due: boolean; reasons: string[] } {
  if (!["session_feedback", "weight_logged"].includes(String(event?.kind))) return { due: false, reasons: [] };
  const today = localDateISO();
  const last = String(repo.getAppState("nutrition_signal_recheck_last_date") ?? "");
  if (last && last >= String(addDaysISO(today, -6) ?? today)) return { due: false, reasons: [] };
  const goal: any = repo.computeGoalCheck();
  if (!goal?.ok || goal.goal_mode !== "lose") return { due: false, reasons: [] };
  const trend = Number(goal.trend_lb_wk);
  const ideal = Number(goal.leanness_rate?.lean_ideal_rate_lb);
  const program: any = repo.getProgramState();
  const reasons: string[] = [];
  if (Number.isFinite(trend) && Number.isFinite(ideal) && trend < -(ideal * 1.1))
    reasons.push("weight trend is faster than the lean-ideal pace");
  if (program?.hybrid?.fuel?.risk === "high") reasons.push("hybrid fuel risk is high");
  if (event?.material === true && event?.kind === "session_feedback")
    reasons.push("session performance fatigue was reported");
  return { due: reasons.length >= 2 || (event?.kind === "session_feedback" && reasons.length >= 1), reasons };
}

async function runSignalNutritionReview(
  event: any,
  agent: string | undefined,
  hooks: any,
  deps: BrainReviewActionDeps
) {
  const due = nutritionReviewDue(event);
  if (!due.due) return null;
  const checkin = await (deps.nutritionCheckin ?? nutritionCheckin)(agent, undefined, hooks, { initiated: "auto" });
  repo.setAppState("nutrition_signal_recheck_last_date", localDateISO());
  const proposalId = Number(checkin?.proposal?.id);
  if (!checkin?.change || !Number.isFinite(proposalId) || proposalId <= 0) {
    return { ...checkin, action: "nutrition_signal_recheck", reasons: due.reasons };
  }
  // nutritionCheckin owns propose -> autonomy exactly once. Re-applying here used
  // to create a second ledger row for the same proposal.
  return { ...checkin, action: "nutrition_signal_recheck", reasons: due.reasons };
}

/**
 * Execute the small set of signal-boundary actions that are safe without another
 * user decision. Training progression is deterministic and runs only after a
 * finished session. A material food correction may refresh nutrition, but its
 * target still goes through autonomy policy and waits for the next food-day
 * boundary. Every other event is read against an open thread, or spends nothing.
 */
export async function executeBrainReviewAction(
  input: any,
  agent: string | undefined,
  hooks?: any,
  deps: BrainReviewActionDeps = {}
): Promise<any> {
  const event = input?.event;
  const insight = deps.generateInsight ?? generateInsight;
  const applyAutonomously = deps.applyProposalWithAutonomy ?? applyProposalWithAutonomy;

  if (
    ["fueling_feedback", "session_feedback", "weight_logged", "food_corrected"].includes(String(event?.kind)) &&
    event?.clinical !== true
  ) {
    const controlled = (deps.runUnderfuelingControlLoop ?? runUnderfuelingControlLoop)(localDateISO());
    const controlOwnsBoundary = ["execution_gap", "prescription_strain", "persistent_strain", "settling"].includes(
      String(controlled.read?.state ?? "")
    );
    if (event?.kind === "fueling_feedback" || controlled.action !== "none" || controlOwnsBoundary) {
      return { ...controlled, action: controlled.action, source: "underfueling_control" };
    }
  }

  if (event?.kind === "session_finished" && event?.domain === "training" && event?.clinical !== true) {
    const sessionId = Number(event.entity_id);
    const session = Number.isFinite(sessionId) && sessionId > 0 ? (repo.getSessionDetail(sessionId) as any) : null;
    if (!session?.finished_at || !session?.plan_day_id) return followOpenThread(event, agent, hooks, insight);
    const day = (repo.getPlan() as any[]).find((item) => Number(item.id) === Number(session.plan_day_id));
    if (!day)
      return {
        ok: true,
        change: false,
        action: "training_progression",
        summary: "The finished session did not map to a current plan day.",
      };
    hooks?.onPhase?.("updating the next session from what you earned");
    const built = (deps.buildProgressionProposal ?? repo.buildProgressionProposal)(Number(day.day_number), {
      forNextSession: true,
    });
    if (!built.ok) return { ok: true, change: false, action: "training_progression", summary: built.error };
    const autonomy = applyAutonomously(Number(built.proposal.id), { requested_tier: "quiet_apply" });
    return { ok: true, change: true, action: "training_progression", proposal: built.proposal, autonomy };
  }

  if (
    event?.kind === "food_corrected" &&
    event?.domain === "nutrition" &&
    event?.material === true &&
    event?.clinical !== true
  ) {
    hooks?.onPhase?.("rechecking the next nutrition target");
    const checkin = await (deps.nutritionCheckin ?? nutritionCheckin)(agent, undefined, hooks, { initiated: "auto" });
    const proposalId = Number(checkin?.proposal?.id);
    if (!checkin?.change || !Number.isFinite(proposalId) || proposalId <= 0) {
      return { ...checkin, action: "nutrition_recheck" };
    }
    // nutritionCheckin already routed this proposal through autonomy. Preserve its
    // returned decision instead of invoking the same transition a second time.
    return { ...checkin, action: "nutrition_recheck" };
  }

  const signalNutrition = await runSignalNutritionReview(event, agent, hooks, deps);
  if (signalNutrition) return signalNutrition;

  return followOpenThread(event, agent, hooks, insight);
}

/**
 * Everything else a signal can say goes to a question the team is already holding. Looking
 * for a NEW connection is the nightly pass's job; with nothing open to follow this spends
 * no agent run at all.
 */
async function followOpenThread(
  event: any,
  agent: string | undefined,
  hooks: any,
  insight: typeof generateInsight
): Promise<any> {
  const thread = pickThreadToFollow({ domain: event?.domain });
  if (!thread)
    return { ok: true, change: false, action: "thread_follow", summary: "No open question to follow right now." };
  hooks?.onPhase?.("checking back on something noticed earlier");
  const result = await insight(agent, "connection", hooks, { followThread: thread.id });
  return { ...result, action: "thread_follow", thread_id: thread.id };
}

const CONFERENCE_SUCCESS_STATE_KEYS = new Set([
  "brain_revision_last_month",
  "brain_revision_phase_sig",
  "brain_revision_regression_sig",
  "team_review_last_slot",
]);
// The standing revision conference and the Sunday team review share one job kind and
// one claim/retry contract; each owns its own durable scheduler operation.
const CONFERENCE_SCHEDULER_OPERATIONS = new Set(["brain_revision_conference", "team_review_conference"]);
const CONFERENCE_RETRY_MAX_ATTEMPTS = 3;
const CONFERENCE_RETRY_BACKOFF_MS = [12 * 60 * 60_000, 36 * 60 * 60_000];

function conferenceSchedulerClaim(input: any): repo.SchedulerOperationClaim | null {
  const raw = input?.scheduler_operation;
  if (!raw || !CONFERENCE_SCHEDULER_OPERATIONS.has(String(raw.operation))) return null;
  const slot = String(raw.slot_stamp ?? "");
  const token = String(raw.claim_token ?? "");
  const attempts = Math.trunc(Number(raw.attempts));
  if (!/^[a-f0-9]{64}$/.test(slot) || !token || !Number.isInteger(attempts) || attempts < 1) return null;
  return {
    operation: String(raw.operation),
    slot_stamp: slot,
    claim_token: token,
    attempts,
  } as repo.SchedulerOperationClaim;
}

/**
 * Why a conference was not a complete piece of work — `null` when it was.
 *
 * A conference HELD AT THE CLINICAL FLOOR is complete work. `clinical_autonomy`
 * is unresolvable by design (no citation can close it; the server owns that
 * floor), so retrying cannot change the outcome — it would spend the month's
 * whole budget arriving at the same clinician-directed decision, which is already
 * recorded and already waiting for the human. Holding for the clinician IS the
 * conference doing its job. Every OTHER unresolved conflict is a real failure to
 * reconcile and keeps its retry.
 */
function conferenceIncompleteReason(input: any, result: any): string | null {
  if (result?.ok !== true) return "no usable result";
  // Nothing in any seat's domain moved since a conference that concluded: complete work.
  if (result?.skipped === "unchanged_input") return null;
  if (result?.degraded === true) return "degraded conductor envelope";
  if (normalizeStrictCaseConferenceDecision(result?.decision) === null) return "no valid decision";
  if (!Array.isArray(result?.opinions) || !Array.isArray(result?.unavailable)) return "malformed result";
  if (result.unavailable.length > 0) {
    // Each missing seat with its reason code (host_busy / deadline / providers_exhausted /
    // …), so a retry's recorded cause names what actually went wrong.
    const reasons =
      result.unavailable_reasons && typeof result.unavailable_reasons === "object" ? result.unavailable_reasons : {};
    return `unavailable: ${result.unavailable
      .map((domain: unknown) => {
        const reason = reasons[String(domain)];
        return typeof reason === "string" ? `${domain}(${reason})` : String(domain);
      })
      .join(",")}`;
  }
  if (!Array.isArray(result?.unresolved_conflicts)) return "malformed result";
  const blocking = result.unresolved_conflicts.filter((conflict: unknown) => conflict !== "clinical_autonomy");
  if (blocking.length > 0) return `unresolved: ${blocking.join(",")}`;
  const requested = [
    ...new Set<string>(
      (Array.isArray(input.domains) ? input.domains : [])
        .map(String)
        .filter((domain: string) => (SPECIALIST_DOMAINS as readonly string[]).includes(domain))
    ),
  ];
  const delivered = new Set(
    result.opinions
      .map((opinion: any) => String(opinion?.domain ?? ""))
      .filter((domain: string) => requested.includes(domain))
  );
  if (!requested.length) return "no specialist domains requested";
  return delivered.size === requested.length ? null : "no opinion from every requested specialist";
}

export function failCaseConferenceSchedulerOperation(input: any, error: unknown): boolean {
  const claim = conferenceSchedulerClaim(input);
  if (!claim) return false;
  return !!repo.failSchedulerOperation(claim, error, {
    maxAttempts: CONFERENCE_RETRY_MAX_ATTEMPTS,
    backoffMs: CONFERENCE_RETRY_BACKOFF_MS,
  });
}

/** Stamp scheduler success only after a conference returned a valid result. */
export function applyCaseConferenceSchedulerSuccess(input: any, result: any): boolean {
  // The recorded reason is the REAL one. It used to report `unavailable=` for
  // every kind of incompleteness, so an unresolved conflict was logged as an
  // empty list of missing specialists — a message that named the one thing that
  // had not gone wrong.
  const incomplete = conferenceIncompleteReason(input, result);
  if (incomplete) {
    failCaseConferenceSchedulerOperation(input, new Error(`case conference incomplete; ${incomplete}`));
    return false;
  }
  if (!input?.scheduler_success || typeof input.scheduler_success !== "object") return false;
  const claim = conferenceSchedulerClaim(input);
  if (claim && !repo.completeSchedulerOperation(claim, result?.skipped ? "no_op" : "succeeded")) return false;
  let stamped = false;
  for (const [key, raw] of Object.entries(input.scheduler_success)) {
    if (!CONFERENCE_SUCCESS_STATE_KEYS.has(key) || typeof raw !== "string") continue;
    repo.setAppState(key, raw.slice(0, 2_000));
    stamped = true;
  }
  return stamped;
}

// ---------- serial queue ----------
// Live AbortControllers keyed by job id, so a Stop can SIGKILL the running CLI.
// processAgentJob releases its own controller in a finally; the runner backstop
// below only records a failure that escaped processAgentJob's own handling.
const controllers = new Map<number, AbortController>();

/**
 * A job the host had no spawn permit for. Returns true when it was put back in the
 * queue (and re-kicked after a rest), false when it has used its deferral budget and
 * must now fail like anything else — a job deferred forever is a job nobody is told
 * about. Shared by the thrown form and the `{ok:false, agent_busy:true}` envelope.
 */
function deferBusyAgentJob(id: number): boolean {
  if (!noteAgentBusyDeferral("agent_jobs", id).defer) return false;
  const deferred = repo.deferAgentJob(id);
  if (!deferred || deferred.status !== "queued") return false;
  log.warn(`[jobs] job#${id} deferred — every agent spawn permit was busy.`);
  emit(id, { type: "phase", job: deferred });
  setTimeout(() => enqueueAgentJob(id), AGENT_BUSY_RETRY_MS).unref?.();
  return true;
}

function agentJobBackstop(id: number, e: any): void {
  // A failing job must never break the loop. processAgentJob already persists its
  // own failure; this is the last-resort backstop.
  if (isAgentBusyError(e) && deferBusyAgentJob(id)) return;
  try {
    const cur = repo.getAgentJob(id) as any;
    if (cur && (cur.status === "queued" || cur.status === "running")) {
      const failed = repo.failAgentJob(id, e?.message ?? String(e));
      emit(id, { type: "error", job: failed, message: "Background job failed" });
    }
  } catch {
    /* ignore */
  }
  recordAsyncFailure("agent_jobs", "runner_backstop", e);
  log.error(`[jobs] job#${id} failed (${diagnosticErrorName(e)})`);
}

const runner = createSerialRunner(processAgentJob, agentJobBackstop);

// The jobs that spawn no CLI agent drain on a lane of their own. The agent lane is
// one-at-a-time and its jobs run for minutes, so a Garmin pull queued behind a health
// review would make "Sync now" wait for the review. Same processor, same row
// lifecycle, same bus — only the queue differs.
const IO_LANE_KINDS = new Set<string>(["garmin_sync"]);
const ioRunner = createSerialRunner(processAgentJob, agentJobBackstop);

// The welcome's week, finished by the compose job a busy host handed it to: the same
// one-shot "ready" notice the welcome itself records (src/repo/first-week.ts).
function recordHandedOffWeek(id: number, result: any): void {
  try {
    const landed = (repo.getPlan() as any[]).some((d) => Array.isArray(d?.items) && d.items.length > 0);
    const composed = !!result?.ok && Number(result?.days) > 0;
    const announced = !!result?.autonomy?.announced;
    const weekState =
      result?.skipped === "no_lifting"
        ? "none"
        : result?.skipped === "lifting_on_hold"
          ? "on_hold"
          : !composed
            ? "failed"
            : landed
              ? "applied"
              : announced
                ? "announced"
                : "draft";
    const week = landed ? welcomeWeekFrom(repo.getPlan() as any[]) : welcomeWeekFrom(result?.proposal?.parsed?.days);
    recordFirstWeekOutcome(id, weekState, week);
  } catch (err) {
    recordAsyncFailure("agent_jobs", "welcome_week_notice", err);
  }
}

// Boot recovery's per-kind resume hook. A `welcome` cut short during its WEEK (the reply,
// fuel and exchange already landed — the phase meta says step "week") is put back in the
// queue to finish only the week; composeWeek refuses a second week, so a week that landed
// just before the restart reads as the welcome's own. Bounded, so a job that keeps taking
// the server down with it is not resumed forever. Every other kind stays interrupted.
export const WELCOME_RESUME_LIMIT = 2;
export function interruptedJobResume(job: { kind?: string; meta?: any; input?: any }): any | null {
  if (job?.kind !== "welcome" || job?.meta?.step !== "week") return null;
  const input = job.input && typeof job.input === "object" ? job.input : {};
  const resumes = Number(input.resume_count) || 0;
  if (!String(input.text ?? "").trim() || resumes >= WELCOME_RESUME_LIMIT) return null;
  return { ...input, resume_week: true, resume_count: resumes + 1 };
}

export function enqueueAgentJob(id: number): void {
  const kind = String((repo.getAgentJob(id) as any)?.kind ?? "");
  (IO_LANE_KINDS.has(kind) ? ioRunner : runner).enqueue(id);
}

// The boundary pass (domain/brain/autonomy-service.ts) cannot import this module without
// a cycle, so it hands a stale athlete-requested restructure's rebuild job back through
// this registration instead.
registerStructureBuildEnqueuer(enqueueAgentJob);

// Kick (or join) the background job that fills/refreshes the week-ahead cache
// for `cacheKey`. Used by GET /api/week-ahead on a cold/stale cache and by the
// scheduler's day-rollover warm — repo.createWeekAheadAgentJob dedupes so a
// burst of callers coalesces onto one queued/running job per cacheKey.
export function ensureWeekAheadJob(agent: string | undefined, cacheKey: string): { job: any; created: boolean } {
  const { job, created } = repo.createWeekAheadAgentJob({ cacheKey, agent: agent ?? null });
  if (created) enqueueAgentJob(Number(job.id));
  return { job, created };
}

// Start (or join) the background Garmin sync for this window. POST /api/garmin/sync
// answers with the job at once; a second tap while one is queued or running gets the
// SAME job back rather than a second pull (syncGarmin itself is single-flight too, so
// the scheduler's pass and MCP sync_garmin join the same work). A finished job — done
// or failed — never blocks: the next ask starts fresh, which is the retry.
export function ensureGarminSyncJob(window: { days: number; limit: number; daily: boolean }): {
  job: any;
  created: boolean;
} {
  const input = { days: window.days, limit: window.limit, daily: window.daily };
  for (const job of repo.listActiveAgentJobs() as any[]) {
    if (job?.kind !== "garmin_sync") continue;
    const at = job.input ?? {};
    if (at.days === input.days && at.limit === input.limit && at.daily === input.daily) return { job, created: false };
  }
  const job = repo.createAgentJob({ kind: "garmin_sync", phase: "queued to sync with Garmin", input }) as any;
  enqueueAgentJob(Number(job.id));
  return { job, created: true };
}

async function processAgentJob(id: number): Promise<void> {
  const job = repo.getAgentJob(id) as any;
  if (!job || job.status !== "queued") return; // canceled while queued, or already handled

  repo.markAgentJobRunning(id);
  emit(id, { type: "phase", job: repo.getAgentJob(id) });

  const controller = new AbortController();
  controllers.set(id, controller);

  const onPhase = (phase: string, meta?: any) => {
    if (controller.signal.aborted) return;
    repo.setAgentJobPhase(id, phase, meta);
    emit(id, { type: "phase", job: repo.getAgentJob(id) });
  };
  // Prose-bearing kinds stream their reading into the card token by token; every other
  // kind leaves onDelta undefined, so its op runs prose-free exactly as before.
  const onDelta = jobStreamsDeltas(job.kind)
    ? (delta: string) => {
        if (!controller.signal.aborted) emitJobDelta(id, delta);
      }
    : undefined;
  const hooks = { signal: controller.signal, onPhase, onDelta };
  const input = job.input ?? {};
  const agent: string | undefined = job.agent ?? input.agent ?? undefined;

  try {
    if (!isAgentJobKind(job.kind)) throw new Error(`unknown job kind: ${job.kind}`);

    // Each kind runs the existing coachOp threading the hooks. The op's RETURN
    // VALUE is the contract body — byte-for-byte what the sync endpoint returned
    // before this change — so the client's done-handler reuses its old rendering.
    let result: any;
    let ref: { ref_table?: string | null; ref_id?: number | null } = {};
    let chosen: string | null = null;

    switch (job.kind) {
      case "session_suggest": {
        result = await suggestSession(
          agent,
          {
            minutes: input.minutes != null ? Number(input.minutes) : undefined,
            equipment: input.equipment != null ? String(input.equipment) : undefined,
            focus: input.focus != null ? String(input.focus) : undefined,
            constraints: input.constraints != null ? String(input.constraints) : undefined,
            date: input.date != null ? String(input.date) : undefined,
          },
          hooks
        );
        chosen = result?.agent ?? null;
        break;
      }
      case "session_compose": {
        result = await composeDailySession(
          agent,
          {
            date: input.date != null ? String(input.date) : undefined,
            minutes: input.minutes != null ? Number(input.minutes) : undefined,
            equipment: input.equipment != null ? String(input.equipment) : undefined,
            override: input.override != null ? String(input.override) : undefined,
            train_anyway: input.train_anyway === true,
          },
          hooks
        );
        chosen = result?.agent ?? null;
        break;
      }
      case "session_additions": {
        result = await suggestSessionAdditions(
          agent,
          {
            date: input.date != null ? String(input.date) : undefined,
            focus: input.focus != null ? String(input.focus) : undefined,
            constraints: input.constraints != null ? String(input.constraints) : undefined,
            exclude: Array.isArray(input.exclude) ? input.exclude.map(String) : undefined,
          },
          hooks
        );
        chosen = result?.agent ?? null;
        break;
      }
      case "proposal": {
        result = await draftCoachProposal(
          agent,
          input.instruction != null ? String(input.instruction) : undefined,
          hooks
        );
        chosen = result?.agent ?? null;
        if (result?.proposal?.id) ref = { ref_table: "plan_proposals", ref_id: result.proposal.id };
        break;
      }
      case "evolve_program": {
        // `task` focuses the agent (a chat structure request's framing) WITHOUT changing
        // the stored `instruction` — the same split the scheduler's data-triggered path uses.
        result = await evolveProgram(
          agent,
          input.instruction != null ? String(input.instruction) : undefined,
          hooks,
          input.task != null && String(input.task).trim() ? { task: String(input.task) } : undefined
        );
        chosen = result?.agent ?? null;
        if (result?.proposal?.id) ref = { ref_table: "plan_proposals", ref_id: result.proposal.id };
        // A chat structure request rode in on this job: the built change supersedes the
        // request row, or the row's sentence says plainly that the build did not happen.
        if (Number(input.structure_flag_decision_id) > 0) {
          try {
            settleStructureBuild(Number(input.structure_flag_decision_id), result);
          } catch (err) {
            recordAsyncFailure("agent_jobs", "structure_flag_settle", err);
          }
        }
        // A restructure the athlete asked for is announced for THEIR boundary — today,
        // or tomorrow if they already trained today — and the scheduler's boundary tick
        // has usually already run for today by the time the agent finishes. So the
        // deterministic pass is run here as well; it is idempotent, applies only what is
        // due, and this is what turns "built" into "landed" without waiting a day.
        if (result?.autonomy?.announced && isAthleteRequestedRestructure(result?.proposal)) {
          try {
            const landed = applyDueAnnouncedDecisions(localDateISO());
            if (landed.applied.length)
              log.info(`[jobs] landed the athlete's requested restructure (${landed.applied.length} change(s)).`);
          } catch (err) {
            recordAsyncFailure("agent_jobs", "structure_land_now", err);
          }
        }
        break;
      }
      case "compose_week": {
        // `explicit_request` is set only by the first-run welcome handing its week here when
        // the host was too busy to compose it inline: the person asked for this week in
        // their own words, so it lands at their boundary (today) like their other asks.
        // It is still the welcome's week, so it runs as the welcome's op (the thinner
        // profile) and streams its days into this job's meta for Today's card.
        const explicitRequest = input.explicit_request === true;
        result = await composeWeek(
          agent,
          input.instruction != null ? String(input.instruction) : undefined,
          hooks,
          explicitRequest
            ? {
                explicitRequest: true,
                welcome: true,
                onDays: (days) =>
                  onPhase("composing your first week", { step: "week", days_so_far: welcomeWeekPreview(days) }),
              }
            : undefined
        );
        chosen = result?.agent ?? null;
        if (result?.proposal?.id) ref = { ref_table: "plan_proposals", ref_id: result.proposal.id };
        if (explicitRequest && result?.autonomy?.announced) {
          try {
            applyDueAnnouncedDecisions(localDateISO());
          } catch (err) {
            recordAsyncFailure("agent_jobs", "welcome_week_land_now", err);
          }
        }
        if (explicitRequest && !isAgentBusyResult(result)) recordHandedOffWeek(id, result);
        break;
      }
      case "meal_plan": {
        result = await draftMealPlan(agent, input.instruction, hooks);
        chosen = result?.agent ?? null;
        ref = { ref_table: "meal_plans", ref_id: result?.plan?.id ?? null };
        break;
      }
      case "meal_swap": {
        // The plan must be resolved here (the API only did a pre-check before
        // enqueue) so a long queue still swaps against the current plan state.
        const plan = repo.getMealPlan(Number(input.id));
        if (!plan) {
          result = { ok: false, error: "not found" };
          break;
        }
        result = await swapMealAgentic(
          agent,
          {
            plan,
            id: Number(input.id),
            day: String(input.day ?? ""),
            mealIndex: Number(input.meal_index),
            hint: input.hint,
          },
          hooks
        );
        chosen = result?.agent ?? null;
        ref = { ref_table: "meal_plans", ref_id: Number(input.id) };
        break;
      }
      case "recipe": {
        const plan = repo.getMealPlan(Number(input.id));
        if (!plan) {
          result = { ok: false, error: "not found" };
          break;
        }
        result = await generateRecipe(
          agent,
          {
            plan,
            id: Number(input.id),
            day: String(input.day ?? ""),
            mealIndex: Number(input.meal_index),
          },
          hooks
        );
        chosen = result?.agent ?? null;
        ref = { ref_table: "meal_plans", ref_id: Number(input.id) };
        break;
      }
      case "nutrition_checkin": {
        result = await nutritionCheckin(agent, input.window != null ? Number(input.window) : undefined, hooks);
        chosen = result?.agent ?? null;
        if (result?.proposal?.id) ref = { ref_table: "plan_proposals", ref_id: result.proposal.id };
        break;
      }
      case "insight":
      case "weekly_read": {
        // An explicit ask (the PWA button, MCP generate_insight) always runs; the
        // material-change gate is for the automatic callers (brain reviews, the nightly slot).
        result = await generateInsight(agent, job.kind === "weekly_read" ? "weekly_read" : "connection", hooks, {
          gate: false,
        });
        chosen = result?.agent ?? null;
        if (result?.insight?.id) ref = { ref_table: "insights", ref_id: result.insight.id };
        break;
      }
      case "brain_review": {
        result = await executeBrainReviewAction(input, agent, hooks);
        chosen = result?.agent ?? null;
        if (result?.proposal?.id) ref = { ref_table: "plan_proposals", ref_id: result.proposal.id };
        else if (result?.insight?.id) ref = { ref_table: "insights", ref_id: result.insight.id };
        break;
      }
      case "case_conference": {
        // The conference itself owns persistence. Advice-only output is held for
        // review; a typed plan revision becomes a real proposal and runs through
        // the shared autonomy/clamp/rollback path before this job can finish.
        const domains: SpecialistDomain[] = Array.isArray(input.domains)
          ? input.domains
              .map(String)
              .filter((domain: string): domain is SpecialistDomain =>
                (SPECIALIST_DOMAINS as readonly string[]).includes(domain)
              )
          : [];
        result = await runCaseConference(
          agent,
          {
            question: String(input.question ?? "Review the current whole-person plan at this phase boundary."),
            domains,
            trajectory: input.trajectory,
            optimizes: Array.isArray(input.optimizes) ? input.optimizes.map(String) : undefined,
            parks: Array.isArray(input.parks) ? input.parks.map(String) : undefined,
            maxCallsPerSpecialist: Number(input.max_calls_per_specialist) || undefined,
          },
          { jobId: id, signal: controller.signal }
        );
        if (result?.proposal_id) ref = { ref_table: "plan_proposals", ref_id: Number(result.proposal_id) };
        break;
      }
      case "week_ahead": {
        // The stored key, not a fresh derivation: this run must fill the exact slot
        // createWeekAheadAgentJob deduped on, or the guard protects a cache entry
        // that never gets written.
        const cacheKey = typeof input?.cacheKey === "string" ? input.cacheKey : undefined;
        result = await weekAheadRead(agent, hooks, cacheKey);
        chosen = result?.agent ?? null;
        break;
      }
      case "marker_reconcile": {
        result = await reconcileMarkers(agent, hooks);
        chosen = result?.agent ?? null;
        break;
      }
      case "health_dedupe_check": {
        result = await checkHealthDuplicates(agent, hooks);
        chosen = result?.agent ?? null;
        break;
      }
      case "evidence_research": {
        result = await runResearch(String(input.question ?? ""), {
          markers: Array.isArray(input.markers) ? input.markers.map(String) : undefined,
          agent,
          force: input.force === true,
        });
        chosen = result?.agent ?? null;
        break;
      }
      case "exercise_reconcile": {
        // User-initiated (MCP reconcile_exercise_names / the PWA "Tidy" button) — may
        // override a clearly-wrong non-null group, since the user asked for the cleanup.
        result = await reconcileExercises(agent, hooks, { authoritativeGroups: true });
        chosen = result?.agent ?? null;
        break;
      }
      case "memory_consolidate": {
        onPhase("tidying what I remember");
        result = await consolidateMemory(agent);
        chosen = result?.agent ?? null;
        break;
      }
      case "about_me_grow": {
        onPhase("updating the person model");
        result = await growAboutMe(agent);
        chosen = result?.agent ?? null;
        break;
      }
      case "onboard": {
        result = await onboardFromText(agent, String(input.text ?? ""), hooks);
        break;
      }
      case "welcome": {
        // The coach's first conversation (src/coachOps/welcome.ts). A week the busy host
        // could not compose inline becomes its own durable compose job, which defers and
        // retries on congestion like every other job instead of being dropped.
        // A welcome a restart cut short during its week resumes with only the week
        // (recoverAgentJobs re-queued it with `resume_week`; job.meta holds what landed).
        result = await welcomeCoach(
          agent,
          String(input.text ?? ""),
          hooks,
          input.resume_week === true ? { resume: job.meta ?? {} } : undefined
        );
        chosen = result?.agent ?? null;
        if (result?.ok && result.week_state === "queued") {
          try {
            const weekJob = repo.createAgentJob({
              kind: "compose_week",
              agent: chosen,
              input: { instruction: String(input.text ?? "").slice(0, 240), explicit_request: true },
            }) as any;
            enqueueAgentJob(Number(weekJob.id));
            result = { ...result, week_job_id: Number(weekJob.id) };
          } catch (err) {
            recordAsyncFailure("agent_jobs", "welcome_week_queue", err);
            result = { ...result, week_state: "failed" };
          }
        }
        if (result?.ok) {
          try {
            recordFirstWeekOutcome(id, result.week_state, result.week);
          } catch (err) {
            recordAsyncFailure("agent_jobs", "welcome_week_notice", err);
          }
        }
        break;
      }
      case "what_if": {
        // A READ: the op persists nothing, so there is no ref row — the job's own
        // result snapshot is the answer the Ask ripple card renders.
        result = await whatIf(agent, { text: input.text, hint: input.hint }, hooks);
        chosen = result?.agent ?? null;
        break;
      }
      case "goal_review": {
        // One finished goal looked back on (src/coachOps/goal-review.ts). The row itself
        // carries the result; a busy host arrives as agent_busy and defers below.
        result = await reviewGoal(Number(input.id), agent, hooks);
        chosen = result?.agent ?? null;
        if (result?.ok) ref = { ref_table: "goal_reviews", ref_id: Number(input.id) };
        break;
      }
      case "health_review": {
        result = await runHealthReview(agent, hooks);
        chosen = result?.agent ?? null;
        if (result?.review?.id) ref = { ref_table: "health_reviews", ref_id: result.review.id };
        break;
      }
      case "health_synthesis": {
        result = await synthesizeHealth(agent, hooks);
        chosen = result?.agent ?? null;
        break;
      }
      case "day_read_override": {
        const date = input.date != null ? String(input.date) : undefined;
        const override = input.override != null ? String(input.override) : undefined;
        onPhase("rereading your day");
        // The `done` result MUST be byte-for-byte what GET /api/today-read?override=
        // returns, so the PWA reuses its Brief-from-read render unchanged.
        result = await readToday({ date, override, agent, recordOutcome: true });
        chosen = result?.agent ?? null;
        ref = { ref_table: "day_reads", ref_id: null };
        break;
      }
      case "garmin_sync": {
        // Not agentic. syncGarmin never throws for a Garmin-side failure: it records
        // the status the sync line reads and answers {ok:false}, which lands as this
        // job's `done` result like any other op's designed failure. A pass that ran
        // past its deadline THROWS, so the job ends as an ordinary failed job — never
        // left running, and the next ask is a fresh job. Stop reaches the pass through
        // the job's signal, which frees this lane and the sync behind it.
        onPhase("syncing with Garmin");
        const { syncGarmin } = await import("./garmin.js");
        result = await syncGarmin(
          {
            days: input.days != null ? Number(input.days) : undefined,
            limit: input.limit != null ? Number(input.limit) : undefined,
            daily: input.daily !== false,
          },
          { signal: controller.signal }
        );
        break;
      }
      case "chat_distill": {
        // The conversation was archived BEFORE this job was enqueued; the
        // pre-archive history rides in input_json so the distill still sees it.
        // Read it RAW — the hydrated `input` strips `history` from client echoes.
        const hist = repo.getAgentJobRawInput(id)?.history;
        result = await distillChat(agent, Array.isArray(hist) ? hist : [], hooks);
        break;
      }
      default:
        throw new Error(`unknown job kind: ${job.kind}`);
    }

    // Canceled mid-run: cancelAgentJob already flipped status + emitted the event.
    const cur = repo.getAgentJob(id) as any;
    if (cur?.status === "canceled" || controller.signal.aborted) return;

    // A coachOp answers 200 with `{ok:false}` rather than throwing, so congestion
    // arrives as a FIELD on that envelope (src/agent-busy.ts). It is the same
    // non-event as the thrown form: defer, never persist it as this job's answer.
    if (isAgentBusyResult(result) && deferBusyAgentJob(id)) return;

    const finished = repo.finishAgentJob(id, {
      result,
      chosen_agent: chosen,
      ref_table: ref.ref_table ?? null,
      ref_id: ref.ref_id ?? null,
    });
    if (job.kind === "case_conference" && finished?.status === "done") {
      applyCaseConferenceSchedulerSuccess(input, result);
    }
    clearAgentBusyDeferrals("agent_jobs", id);
    emit(id, { type: "done", job: finished, result });
  } catch (e: any) {
    const cur = repo.getAgentJob(id) as any;
    if (cur?.status === "canceled" || controller.signal.aborted) return; // Stop, not a failure
    // Congestion, not a failure: no CLI was ever started, so the job has not been tried
    // yet. Put it back in the queue rather than writing an ending its kind hasn't
    // earned — and leave the conference's scheduler claim and a structure build's
    // pending flag alone, since neither has been answered.
    if (isAgentBusyError(e) && deferBusyAgentJob(id)) return;
    if (job.kind === "case_conference") failCaseConferenceSchedulerOperation(input, e);
    if (job.kind === "evolve_program" && Number(input.structure_flag_decision_id) > 0) {
      try {
        settleStructureBuild(Number(input.structure_flag_decision_id), { ok: false, error: e?.message ?? String(e) });
      } catch (err) {
        recordAsyncFailure("agent_jobs", "structure_flag_settle", err);
      }
    }
    const failed = repo.failAgentJob(id, e?.message ?? String(e));
    clearAgentBusyDeferrals("agent_jobs", id);
    recordAsyncFailure("agent_jobs", job.kind, e);
    emit(id, { type: "error", job: failed, message: "Background job failed" });
  } finally {
    controllers.delete(id);
  }
}

// User-requested Stop. Flips the job state first (so the worker's catch knows not
// to write an error), then aborts any live subprocess, then emits the terminal
// event. No-op if the job already finished. Returns the job or null.
export function cancelAgentJob(id: number) {
  const job = repo.cancelAgentJob(id);
  if (!job) return null;
  try {
    controllers.get(id)?.abort();
  } catch {
    /* not running */
  }
  emit(id, { type: "canceled", job });
  return job;
}

// Shutdown helper: abort every live agent-job subprocess (see chatTurns.abortAllTurns).
export function abortAllJobs() {
  for (const c of controllers.values()) {
    try {
      c.abort();
    } catch {
      /* not running */
    }
  }
}

// Crash recovery (boot): mark interrupted 'running' jobs errored (their coachOp
// may have partially persisted a draft — re-running risks duplicates) and
// re-enqueue the 'queued' ones that never started. Mirrors recoverChatTurns. The one
// exception is a kind with a resume hook (interruptedJobResume: a welcome cut short
// during its week), which goes back in the queue to finish idempotently.
export function recoverAgentJobs(): {
  requeued: number;
  interrupted: number;
  structure_resumed: number;
  structure_settled: number;
  resumed: number;
} {
  const { requeue, interrupted, resumed } = repo.recoverAgentJobs(interruptedJobResume);
  if (interrupted) recordAsyncFailure("agent_jobs", "restart_interruption", new Error("interrupted"));
  for (const id of requeue) enqueueAgentJob(id);
  if (requeue.length || interrupted) {
    log.info(`[jobs] recovered ${requeue.length} queued + ${interrupted} interrupted job(s).`);
  }
  if (resumed.length) log.info(`[jobs] resuming ${resumed.length} interrupted welcome week(s).`);
  // A chat structure request rides on one of those jobs, and the flag it wrote is only
  // ever settled by the worker. An interruption therefore left the ask holding a dead
  // job id and no outcome — invisible, unbuildable, and re-asking those exact words
  // resolved straight back onto it. Reconcile the flags against real job state now that
  // interrupted jobs are terminal and queued ones are back with the runner.
  let structure = { resumed: [] as number[], settled: [] as number[] };
  try {
    structure = recoverStructureBuilds();
  } catch (err) {
    recordAsyncFailure("agent_jobs", "structure_build_recovery", err);
  }
  if (structure.resumed.length || structure.settled.length) {
    log.info(
      `[jobs] structure requests: ${structure.resumed.length} rebuilt, ${structure.settled.length} settled after a restart.`
    );
  }
  return {
    requeued: requeue.length,
    interrupted,
    structure_resumed: structure.resumed.length,
    structure_settled: structure.settled.length,
    resumed: resumed.length,
  };
}

// Re-export so the scheduler / boot can stamp the local date consistently.
export { localToday } from "./dayread.js";
