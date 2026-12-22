// Training coaching ops: session suggestion + daily composition, the plan
// proposal / program-evolution drafts, the blank-slate week compose, exercise
// explanation, the week-ahead forward look, and agentic exercise reconciliation.
// Split out of the former single-file src/coachOps.ts — behavior-preserving.

import { getActiveDailySession } from "../repo/adaptive-session.js";
import { fingerprint, getAiCache, getLatestAiCacheByRef, saveAiCache } from "../repo/chat.js";
import type { AiCacheHit } from "../repo/chat.js";
import { listCheckins } from "../repo/coach.js";
import { deterministicComposedSession, normalizeComposedSession } from "../repo/daily-composition.js";
import { decideDailySession } from "../repo/daily-decision.js";
import { todaySetQualityLifts } from "../repo/today-set-quality.js";
import { getDailySessionOutcome } from "../repo/daily-reconciliation.js";
import { dayRead, weekAheadPlan } from "../repo/day-read.js";
import { weekAheadRaceLine } from "../repo/day-read-prose.js";
import { MUSCLE_GROUPS, cleanExerciseName, normalizeExerciseName, normalizedExerciseKey, planExerciseAliases, resolveExerciseName, planExerciseRenames, setExerciseAlias, shouldAutoApplyMerge, validateExerciseMergePlan } from "../repo/exercise-canon.js";
import { areKeptApart } from "../repo/lifts-kept-apart.js";
import { applyAgentMuscleGroup, correctExerciseGroups, distinctExerciseNames, findExercise, findExerciseExact, getExerciseDetail, loggedDayCount, mergeExercises, normalizeExerciseTitles, renameExercise } from "../repo/exercises.js";
import { listContextEvents } from "../repo/health.js";
import { getLocationContext } from "../repo/location-context.js";
import { recordSuggestion } from "../repo/memory.js";
import { getPlan } from "../repo/plan.js";
import { getEnduranceGoal, getProfile } from "../repo/profile.js";
import { getProgramState } from "../repo/program-state.js";
import { AUTO_EVOLUTION_INSTRUCTION, createProposal, getProposal } from "../repo/proposals.js";
import { athleteAskedForLess } from "../repo/volume-floor.js";
import { isAthleteRequestedRestructure, requestFromInstruction } from "../domain/brain/structure-request.js";
import { RECOVERY_WEEK_AGENT, RECOVERY_WEEK_INSTRUCTION_PREFIX, supersedeRecoveryWeekDrafts } from "../repo/recovery-week.js";
import { recoveryWeekProposalPayload } from "../repo/recovery-week-earned.js";
import { recoveryCycleCooldown } from "../repo/recovery-cycles.js";
import { nextNaturalBoundary } from "../brain/autonomy.js";
import { backgroundTimeoutForOp, interactiveTimeoutForOp } from "../repo/settings.js";
import { listTrainingSymptoms } from "../repo/training-symptoms.js";
import { planDraftFloorPrecheck, sessionFloorPrecheck } from "../repo/verify-floors.js";
import { localDateISO, clipProse } from "../repo/shared.js";
import { liftingOnHold } from "../repo/lifting-words.js";
import { clearNoLifting, statesNoLifting } from "../repo/training-intent.js";
import { pickDayVariant } from "../repo/brain/day-read-rules.js";
import { trainingBackstopSignature } from "../repo/training-cache.js";
import {
  WEEK_AHEAD_DRIFT_MIN_MS,
  noteRefreshVerdict,
  noteWeekAheadLegacyComputed,
  noteWeekAheadServedWithoutRun,
  refreshVerdict,
  weekAheadDriftInputs,
  weekAheadMaterialFingerprint,
  type RefreshVerdict,
} from "../repo/refresh-gate.js";
import type { AgentPriority, FallbackResult } from "../agents.js";
import { runChosen, runChosenStreaming } from "../runChosen.js";
import { createStreamedArrayReader } from "../streamedJsonArray.js";
import { buildCoachPrompt, buildProgramEvolutionPrompt, buildWeekComposePrompt, buildSessionPrompt, buildSessionAdditionsPrompt, buildDailyCompositionPrompt, buildExerciseExplanationPrompt, buildWeekAheadPrompt, buildSessionVerifyPrompt, buildPlanDraftVerifyPrompt, buildExerciseReconcilePrompt } from "../prompt.js";
import { applyProposalWithAutonomy } from "../domain/brain/autonomy-service.js";
import { DAILY_SESSION_SUGGESTION_NORMALIZATION, EXERCISE_EXPLANATION_SCHEMA, EXERCISE_RECONCILE_SCHEMA, PLAN_PROPOSAL_SCHEMA, SESSION_ADDITIONS_SCHEMA, SESSION_SUGGESTION_SCHEMA, WEEK_AHEAD_SCHEMA, hasPlanProposalActions, isExerciseExplanationResult, isPlanProposalResult, isReconciliationResult, isSessionSuggestionResult, isWeekAheadResult, normalizeSessionSuggestionResult } from "../agent-contracts.js";
import {
  buildMidSessionSnapshot,
  deterministicSessionAdditions,
  normalizeSessionAdditionsResult,
} from "../repo/session-additions.js";
import { agentFailure, agentStatusFor, runVerify, type VerifyOutcome } from "./shared.js";
import type { OpHooks } from "./shared.js";

// Build ONE session on demand. ok:false is the designed failure signal when the
// agent returns nothing usable. Inputs are the already-typed prompt options.
export async function suggestSession(
  agent: string | undefined,
  opts: { minutes?: number; equipment?: string; focus?: string; constraints?: string; date?: string },
  hooks?: OpHooks
) {
  // Serve-stale-then-revalidate: an identical request inside the freshness window
  // is served instantly (no agent run, no spend). The key folds the normalized
  // constraints with a coarse day-context stamp so a new training day / fresh
  // recovery signal busts it. A stale hit still returns instantly; the background
  // job worker calls again and rewrites the cache.
  const cacheKey = sessionSuggestCacheKey(opts);
  const cached = getAiCache("session_suggest", cacheKey);
  // Exercise mode is durable identity. Re-check even a fresh cache hit against
  // the current database so a suggestion can never render as actionable and then
  // fail preparation because that movement is authoritatively timed/reps work.
  const sessionSane = (s: any) => isSessionSuggestionResult(s);
  const foldTopSets = { foldTopSets: true } as const;
  const cachedSession = normalizeSessionSuggestionResult(cached?.result?.session, foldTopSets);
  const usableCached =
    cached && cachedSession && cached.result && typeof cached.result === "object"
      ? {
          ...cached,
          result: {
            ...cached.result,
            session: cachedSession,
            session_normalization: DAILY_SESSION_SUGGESTION_NORMALIZATION,
          },
        }
      : null;
  if (usableCached && !usableCached.stale) {
    hooks?.onPhase?.("served from cache");
    return usableCached.result;
  }
  hooks?.onPhase?.("drafting your session");
  const prompt = buildSessionPrompt(undefined, opts);
  // Interactive: a user is waiting on the request path — short the leash. Streams the
  // session's "why" prose into the card when the chosen agent is stream-capable;
  // otherwise (no delta sink / non-streaming agent) it gets depth-on-demand reads.
  let run: FallbackResult;
  try {
    run = await runChosenStreaming(agent, prompt, {
      op: "session_suggest",
      timeoutMs: interactiveTimeoutForOp("session_suggest"),
      signal: hooks?.signal,
      onDelta: hooks?.onDelta,
      boundedReads: true,
      acceptParsed: sessionSane,
      // Inert while streaming (agents.ts declares no {schema_args} on the stream
      // args); it binds on the non-streamed fallback and on the bounded read loop,
      // which is why it carries the coach_read protocol.
      schema: SESSION_SUGGESTION_SCHEMA,
    });
  } catch (error) {
    const failure = agentFailure(error, hooks);
    if (usableCached) return { ...usableCached.result, cached: true, stale: true };
    return {
      ok: false as const,
      error: "agent returned no usable session",
      ...failure,
      agent_status: agentStatusFor({ ok: false, ...failure }),
    };
  }
  const { agent: chosen, result, tried } = run;
  const p = normalizeSessionSuggestionResult(result.parsed, foldTopSets);
  if (!p) {
    // Nothing fresh and usable — fall back to a stale cache hit rather than fail.
    if (usableCached) return usableCached.result;
    return {
      ok: false as const,
      error: "agent returned no usable session",
      agent: chosen,
      tried,
      agent_status: agentStatusFor({ ok: false, agent: chosen, tried }),
    };
  }
  // Self-critique: the server checks the time budget deterministically, then an
  // agent turn repairs what it found and judges injury contraindication / encoding.
  // Fail-open — verify down/garbage ⇒ the draft ships exactly as before.
  hooks?.onPhase?.("checking it against your floors", { frac: { done: 1, total: 2 } });
  const { draft, verified } = await runVerify(
    agent,
    p,
    (d) => sessionFloorPrecheck(d, opts),
    (d, violations) => buildSessionVerifyPrompt(d, opts, violations),
    sessionSane,
    "session_verify",
    hooks,
    SESSION_SUGGESTION_SCHEMA
  );
  const session = normalizeSessionSuggestionResult(draft, foldTopSets) ?? p;
  // Outcome learning: record what was suggested so a later pass can compare it to
  // what the athlete actually trained. Best-effort; never blocks the response.
  recordSuggestion("session_suggest", opts.date ?? null, {
    minutes: opts.minutes ?? null,
    focus: opts.focus ?? null,
    est_minutes: Number(session.est_minutes) || null,
    item_count: session.items.length,
  });
  const out = {
    ok: true as const,
    session,
    agent: chosen,
    tried,
    agent_status: "ok" as const,
    session_normalization: DAILY_SESSION_SUGGESTION_NORMALIZATION,
    ...(verified ? { verified } : {}),
  };
  try {
    saveAiCache("session_suggest", cacheKey, {
      result: out,
      chosen_agent: chosen,
      freshForMs: 3 * 60 * 60 * 1000,
    });
  } catch {
    /* cache write never breaks the op */
  }
  return out;
}

// Stage 3 of the adaptive daily training plan — bounded agent composition.
// Compose ONE session strictly inside the deterministic Stage 2 decision
// envelope. The agent proposes; the server VERIFIES: every item is clamped and
// checked against the envelope's exclusions/caps and the safe novel-exercise
// rules (`normalizeComposedSession`). Invalid, empty, over-excluded, timed-out,
// or agent-absent output falls back to a usable deterministic session built from
// the same envelope — a usable session is GUARANTEED. Preview-only: nothing is
// persisted or applied here; the athlete accepts it later via prepare
// (agent_suggest), which snapshots it durably. ok:false is never returned — the
// deterministic fallback always yields ok:true.
export async function composeDailySession(
  agent: string | undefined,
  opts: { date?: string; minutes?: number; equipment?: string; override?: string; train_anyway?: boolean } = {},
  hooks?: OpHooks
) {
  const { envelope } = decideDailySession(opts.date, {
    override: opts.override ?? null,
    train_anyway: opts.train_anyway === true,
    equipment: opts.equipment ?? null,
    minutes: opts.minutes ?? null,
  });

  // A rest read composes deterministically — never spend an agent run to say
  // "take it easy today".
  if (envelope.kind === "rest") {
    const session = deterministicComposedSession(envelope);
    return {
      ok: true as const,
      session,
      envelope,
      fallback: "rest_day",
      validation: null,
      agent_status: "ok" as const,
      session_normalization: DAILY_SESSION_SUGGESTION_NORMALIZATION,
    };
  }

  hooks?.onPhase?.("composing today's session");
  const prompt = buildDailyCompositionPrompt(envelope);
  let run: FallbackResult | null = null;
  let triedFromFailure: { agent: string; error: string }[] = [];
  try {
    run = await runChosenStreaming(agent, prompt, {
      op: "session_compose",
      timeoutMs: interactiveTimeoutForOp("session_compose"),
      signal: hooks?.signal,
      onDelta: hooks?.onDelta,
      boundedReads: true,
      acceptParsed: (s: any) => isSessionSuggestionResult(s),
      schema: SESSION_SUGGESTION_SCHEMA,
    });
  } catch (error) {
    // A user Stop must propagate (agentFailure re-throws on abort); any other
    // agent failure degrades to the deterministic fallback (never fail the
    // composition), preserving the attempted-agent list for observability.
    triedFromFailure = agentFailure(error, hooks).tried;
    run = null;
  }

  let session = null as ReturnType<typeof deterministicComposedSession> | null;
  let fallback: string | null = null;
  let validation: any = null;
  let chosen: string | null = run?.agent ?? null;
  const tried = run?.tried ?? triedFromFailure;

  // The plateau ladder's effort lever for today's card (train reads only; null on any
  // failure, and the card is then composed exactly as without it).
  const setQuality = todaySetQualityLifts(envelope.date, envelope);
  if (run?.result?.parsed) {
    const normalized = normalizeComposedSession(run.result.parsed, envelope, setQuality ? { setQuality } : {});
    validation = normalized.validation;
    if (normalized.session) {
      session = normalized.session;
    } else {
      fallback = normalized.validation.reason ?? "unusable_agent_output";
    }
  } else {
    fallback = run ? "no_parsed_output" : "agent_unavailable";
  }

  if (!session) {
    session = deterministicComposedSession(envelope, setQuality ? { setQuality } : {});
    chosen = chosen ?? "deterministic";
  }

  return {
    ok: true as const,
    session,
    envelope,
    fallback,
    validation,
    agent: chosen,
    tried,
    agent_status: "ok" as const,
    session_normalization: DAILY_SESSION_SUGGESTION_NORMALIZATION,
  };
}

// Fast mid-session exercise ideation ("Ideas to add"). Grounded in what the athlete
// has already logged today, what remains on the card, active exclusions/injuries, and
// tomorrow's run/lift. Single fast turn (no second verify LLM pass); deterministic
// safety checks normalize every item and guarantee a usable fallback if no agent answers.
export async function suggestSessionAdditions(
  agent: string | undefined,
  opts: { date?: string; focus?: string; constraints?: string; exclude?: string[] } = {},
  hooks?: OpHooks
) {
  hooks?.onPhase?.("reading what you've lifted so far");
  const snapshot = buildMidSessionSnapshot(opts.date, {
    focus: opts.focus,
    constraints: opts.constraints,
    exclude: opts.exclude,
  });
  hooks?.onPhase?.("finding exercises that fit");
  const prompt = buildSessionAdditionsPrompt(snapshot, {
    focus: opts.focus,
    constraints: opts.constraints,
  });

  let run: FallbackResult | null = null;
  let triedFromFailure: { agent: string; error: string }[] = [];
  try {
    run = await runChosenStreaming(agent, prompt, {
      op: "session_additions",
      timeoutMs: interactiveTimeoutForOp("session_additions"),
      signal: hooks?.signal,
      onDelta: hooks?.onDelta,
      boundedReads: false,
      acceptParsed: (v: unknown) => normalizeSessionAdditionsResult(v, snapshot) != null,
      schema: SESSION_ADDITIONS_SCHEMA,
    });
  } catch (error) {
    triedFromFailure = agentFailure(error, hooks).tried;
    run = null;
  }

  const chosenFromRun = run?.agent ?? null;
  const tried = run?.tried ?? triedFromFailure;
  const normalized = run?.result?.parsed
    ? normalizeSessionAdditionsResult(run.result.parsed, snapshot)
    : null;

  if (normalized) {
    return {
      ok: true as const,
      date: snapshot.date,
      why: normalized.why,
      suggestions: normalized.suggestions,
      source: "agent" as const,
      agent: chosenFromRun,
      tried,
      agent_status: "ok" as const,
    };
  }

  const fallbackPayload = deterministicSessionAdditions(snapshot, {
    focus: opts.focus,
    constraints: opts.constraints,
  });
  return {
    ok: true as const,
    date: snapshot.date,
    why: fallbackPayload.why,
    suggestions: fallbackPayload.suggestions,
    source: "deterministic" as const,
    fallback: run ? "unusable_agent_output" : "agent_unavailable",
    agent: chosenFromRun ?? "deterministic",
    tried,
    agent_status: "ok" as const,
  };
}

// Fingerprint a session-suggest request: the normalized explicit constraints +
// a coarse day-context stamp (the calendar date + the suggested plan day) plus the
// profile's identity/goal generation. A goal hierarchy or race can change within
// the same day; serving the pre-change session after that write would make the
// coach look oblivious precisely when the athlete clarified what should lead.
// Compact, privacy-preserving cache identity for the material training reality
// shared by same-day session suggestions and the week-ahead read. The aggregate
// backstop covers logged sets/sessions, activities, recovery metrics, plan and
// context writes. Explicit projections cover the same-day state that aggregate
// count/max signals do not fully describe (ordered intent/goals, active symptoms
// and injuries, check-ins, and the accepted composition/outcome). Only the hash
// is persisted in an ai_cache key; none of this athlete context is stored there.
export function coachingCacheFreshnessFingerprint(date = localDateISO()): string {
  let profile: any = null;
  let location: any = null;
  let symptoms: any[] = [];
  let injuries: any[] = [];
  let checkins: any[] = [];
  let composition: any = null;
  let outcome: any = null;
  try {
    const p = getProfile();
    profile = p
      ? {
          primary_discipline: p.primary_discipline ?? null,
          endurance_sport: p.endurance_sport ?? null,
          endurance_goal_json: p.endurance_goal_json ?? null,
          endurance_schedule_json: p.endurance_schedule_json ?? null,
          strength_schedule_json: p.strength_schedule_json ?? null,
          training_intent_json: p.training_intent_json ?? null,
          goal_weight_lb: p.goal_weight_lb ?? null,
          goal_bodyfat_pct: p.goal_bodyfat_pct ?? null,
          goal_date: p.goal_date ?? null,
          goal_mode: p.goal_mode ?? null,
        }
      : null;
  } catch {
    /* a blank profile keeps the cache available on first boot */
  }
  try {
    const effective = getLocationContext({ on: date });
    // Feed only the normalized planning identity into the one-way fingerprint.
    // Raw location text never reaches ai_cache: callers persist only the final
    // hash returned below. trip_title is deliberately excluded because editing
    // prose without changing where the athlete is should not stale a session.
    location = {
      home: effective.home,
      effective: effective.effective,
      source: effective.source,
      trip_id: effective.trip_id,
    };
  } catch {
    /* an interrupted migration may not have location storage yet */
  }
  try {
    symptoms = listTrainingSymptoms({ on: date, include_resolved: false, seed_legacy: false });
  } catch {
    /* symptom storage may be absent during an interrupted migration */
  }
  try {
    injuries = (listContextEvents({ activeOnly: true, on: date }) as any[]).filter(
      (event) => event?.kind === "injury"
    );
  } catch {
    /* context storage may be absent during an interrupted migration */
  }
  try {
    checkins = listCheckins(7) as any[];
  } catch {
    /* a fresh install has no subjective recovery history */
  }
  try {
    composition = getActiveDailySession(date);
  } catch {
    /* no accepted daily composition */
  }
  try {
    outcome = getDailySessionOutcome(date);
  } catch {
    /* no reconciled daily outcome */
  }
  return fingerprint({
    date,
    training: trainingBackstopSignature(),
    profile,
    location,
    symptoms,
    injuries,
    checkins,
    composition,
    outcome,
  });
}

export function sessionSuggestCacheKey(opts: {
  minutes?: number;
  equipment?: string;
  focus?: string;
  constraints?: string;
  date?: string;
}): string {
  const date = opts.date || localDateISO();
  let dayContext = "";
  try {
    const dr = dayRead(date);
    dayContext = `${dr.kind}|${dr.focus ?? ""}`;
  } catch {
    /* a missing read just yields a coarser key */
  }
  let profileContext: Record<string, unknown> | null = null;
  try {
    const profile = getProfile();
    profileContext = profile
      ? {
          updated_at: profile.updated_at ?? null,
          primary_discipline: profile.primary_discipline ?? null,
          endurance_sport: profile.endurance_sport ?? null,
          endurance_goal_json: profile.endurance_goal_json ?? null,
          endurance_schedule_json: profile.endurance_schedule_json ?? null,
          strength_schedule_json: profile.strength_schedule_json ?? null,
          training_intent_json: profile.training_intent_json ?? null,
        }
      : null;
  } catch {
    /* a missing profile keeps the cache usable on a fresh install */
  }
  return fingerprint({
    minutes: opts.minutes ?? null,
    equipment: (opts.equipment ?? "").trim().toLowerCase(),
    focus: (opts.focus ?? "").trim().toLowerCase(),
    constraints: (opts.constraints ?? "").trim().toLowerCase(),
    date,
    dayContext,
    profileContext,
    trainingReality: coachingCacheFreshnessFingerprint(date),
  });
}

// Draft a plan proposal from a free-text instruction — the agentic "ask the coach"
// op behind the Coach tab's DRAFT PLAN UPDATE and the Plan → Endurance "shape your
// running" composer. Runs ONE agent over buildCoachPrompt, persists the result as a
// `draft` plan_proposals row, routes it through the shared autonomy policy, and
// returns the same stable body plus an additive autonomy sidecar. Lead mode lands
// bounded adaptations at natural boundaries; review posture keeps the draft.
// synchronous /agent/run handler used to return (proposal + ok + agent + tried +
// agent_status + exit/stderr) so both surfaces render unchanged. Backgrounded via
// the agentJobs `proposal` kind (live caption progress + reconnect) or run inline
// when bg ops are off. Degrades like the rest of the loop: no agent → ok:false
// with agent_status and no meaningless empty draft is persisted.
export async function draftCoachProposal(agent: string | undefined, instruction: string | undefined, hooks?: OpHooks) {
  hooks?.onPhase?.("reading your training");
  const prompt = buildCoachPrompt(instruction);
  // No determinate `frac` here: the single draft call IS the long, opaque step, so we
  // let the indeterminate filament keep OSCILLATING throughout rather than pinning a
  // frozen half-full bar (a determinate frac only fits ops with a fast tail phase, like
  // session-suggest's verify pass). The rotating client caption carries "what's happening".
  hooks?.onPhase?.("drafting your plan");
  let run: FallbackResult;
  try {
    run = await runChosen(agent, prompt, {
      op: "proposal",
      signal: hooks?.signal,
      timeoutMs: backgroundTimeoutForOp("proposal"),
      acceptParsed: isPlanProposalResult,
      // The SAME artifact isPlanProposalResult checks. On a CLI that can enforce it, a
      // prose-wrapped or malformed proposal becomes structurally impossible; on one
      // that can't, it is ignored and the prose contract still applies.
      schema: PLAN_PROPOSAL_SCHEMA,
    });
  } catch (error) {
    const failure = agentFailure(error, hooks);
    return {
      proposal: null,
      autonomy: null,
      ok: false as const,
      ...failure,
      agent_status: agentStatusFor({ ok: false, ...failure }),
      exit_code: null,
      stderr: "",
    };
  }
  const { agent: chosen, result, tried } = run;
  const { parsed, verified } = await verifyPlanDraftVolume(agent, result.parsed, instruction, hooks);
  const proposal = createProposal(chosen, instruction ?? "", result.raw, parsed);
  let autonomy: any = null;
  if (parsed && hasPlanProposalActions(parsed)) {
    try {
      autonomy = applyProposalWithAutonomy(Number(proposal.id), volumeFloorAutonomy(verified, instruction));
    } catch {
      autonomy = null;
    }
  }
  return {
    proposal: getProposal(Number(proposal.id)),
    autonomy,
    ...(verified ? { verified } : {}),
    ok: !!result.parsed,
    agent: chosen,
    tried,
    // Honest degradation sidecar (mirrors today-read / session-suggest / mealplan)
    // so callers can distinguish "no agent configured" from "agent failed".
    agent_status: agentStatusFor({ ok: !!result.parsed, agent: chosen, tried }),
    exit_code: result.code,
    stderr: (result.stderr || "").slice(0, 800),
  };
}

// THE REDRAW VOLUME BACKSTOP. An agent-authored week once prescribed 1-2 working sets
// on most items and left chest at half its low landmark while reading clean. So a plan
// draft now passes the same two-stage verify the session and the meal plan do: the
// server computes whether it leaves a priority group under its weekly set floor
// (verify-floors.ts planDraftFloorPrecheck — grandfathered against the current plan,
// exempt in a recovery week), and only then is an agent asked to REPAIR the named
// groups. A clean draft costs no turn. A breach the repair did not clear stays
// `unresolved` on the outcome AND on the stored draft, and the draft is held for the
// athlete's yes rather than landing quietly (volumeFloorAutonomy) — never shipped as
// clean. Fail-open like every verify: a dead repair ships the original draft with the
// server's findings attached, and the same hold.
// The ATHLETE's own words on a plan request, or "" for a system instruction. A chat
// structure request carries them behind its prefix; the scheduler's weekly evolution,
// a recovery week and the "auto:" review are the server talking, never the athlete;
// anything else arrived typed through the evolve/proposal surfaces and is theirs.
function athleteWords(instruction: string | undefined): string {
  const text = String(instruction ?? "").trim();
  if (!text) return "";
  if (isAthleteRequestedRestructure({ instruction: text })) return requestFromInstruction(text);
  if (
    text === AUTO_EVOLUTION_INSTRUCTION ||
    text === "evolve program" ||
    text.startsWith("auto:") ||
    text.startsWith(RECOVERY_WEEK_INSTRUCTION_PREFIX)
  )
    return "";
  return text;
}

async function verifyPlanDraftVolume(
  agent: string | undefined,
  parsed: any,
  instruction: string | undefined,
  hooks?: OpHooks
): Promise<{ parsed: any; verified: VerifyOutcome<any>["verified"] }> {
  if (!parsed || !hasPlanProposalActions(parsed)) return { parsed, verified: null };
  hooks?.onPhase?.("checking the week's volume");
  const athleteRequest = athleteWords(instruction);
  const { draft, verified } = await runVerify(
    agent,
    parsed,
    (d) => planDraftFloorPrecheck(d, { instruction }),
    (d, violations) => buildPlanDraftVerifyPrompt(d, violations, { athlete_request: athleteRequest }),
    isPlanProposalResult,
    "plan_verify",
    hooks,
    PLAN_PROPOSAL_SCHEMA
  );
  // The stored draft carries what the server found still standing, so a later
  // surface (and the ledger's rationale) can say why it is waiting.
  const unresolved = verified?.unresolved ?? [];
  return { parsed: unresolved.length ? { ...draft, volume_floor_unresolved: unresolved } : draft, verified };
}

// An unresolved volume-floor breach is a refused safety floor for autonomy's purposes:
// the draft waits for the athlete rather than landing quietly or announced — EXCEPT a
// reduction the athlete asked for in their own words, which is never held against them
// (the precheck already exempts it; this is the belt to that braces).
function volumeFloorAutonomy(
  verified: VerifyOutcome<any>["verified"],
  instruction: string | undefined
): { clamp_refused?: boolean } {
  if (athleteAskedForLess(athleteWords(instruction))) return {};
  return verified?.unresolved?.length ? { clamp_refused: true } : {};
}

// Adaptive program evolution: read the deterministic program-state (per-lift
// plateau/trend) and draft a plan EVOLUTION — progress what's working, deload/
// rotate what's stalled, introduce novelty, periodize — as a proposal candidate
// that routes through the shared autonomy policy: Lead mode lands bounded changes
// at natural boundaries; explicit review posture keeps a proposal.
// Returns the program-state snapshot alongside so the surface can show "why this".
// The person's one-tap "plan me a lighter week" (the Program surface's recovery lead, or
// any evolve call carrying the recovery-week instruction). No agent: applying a recovery
// week schedules the recovery overlay over the plan as it stands (proposals.ts), so an
// agent-written `days` payload was only ever quality-checked and thrown away. The draft is
// the ONE shared builder's snapshot (recovery-week.ts), marked `asked` — the person's word
// is its premise, so sessions logged before Monday never park it as a question
// (recovery-week-earned.ts) — and it routes through the same autonomy path.
function askedRecoveryWeek(instruction: string, hooks?: OpHooks) {
  hooks?.onPhase?.("laying out your lighter week");
  const state = getProgramState();
  const date = localDateISO();
  const landsOn = nextNaturalBoundary("training_structure", date);
  // Refused at the tap, in words, when the overlay could never land on that Monday (a
  // cycle open over it, or the cooldown after the last) — never a draft that fails later.
  const cooldown = recoveryCycleCooldown(landsOn);
  if (!cooldown.allowed) {
    return {
      proposal: null,
      state,
      autonomy: null,
      ok: false as const,
      agent: RECOVERY_WEEK_AGENT,
      tried: [] as { agent: string; error: string }[],
      agent_status: "ok" as const,
      exit_code: 0,
      stderr: "",
      error:
        cooldown.reason === "cycle_open"
          ? "A lighter week is already running or on its way, so there is nothing to add."
          : "Your last lighter week ended less than three weeks ago, so another one now would come too soon.",
    };
  }
  const payload = recoveryWeekProposalPayload({
    arm: "asked",
    loaded_weeks: null,
    date,
    lands_on: landsOn,
    plan: getPlan() as any[],
  });
  const proposal = payload ? createProposal(RECOVERY_WEEK_AGENT, instruction, "", payload) : null;
  // A fresh tap retires the prior recovery draft (the newest read wins), so repeated taps
  // never stack drafts — and an earned week already on its way is replaced by theirs.
  if (proposal?.id != null) supersedeRecoveryWeekDrafts(Number(proposal.id));
  let autonomy: any = null;
  if (proposal?.id != null) {
    try {
      autonomy = applyProposalWithAutonomy(Number(proposal.id), {});
    } catch {
      autonomy = null;
    }
  }
  return {
    proposal,
    state,
    autonomy,
    ok: proposal != null,
    agent: RECOVERY_WEEK_AGENT,
    tried: [] as { agent: string; error: string }[],
    agent_status: "ok" as const,
    exit_code: 0,
    stderr: "",
    ...(proposal ? {} : { error: "There is no lifting day on the plan to make lighter yet." }),
  };
}

export async function evolveProgram(
  agent: string | undefined,
  instruction: string | undefined,
  hooks?: OpHooks,
  opts?: { task?: string }
) {
  if (String(instruction ?? "").startsWith(RECOVERY_WEEK_INSTRUCTION_PREFIX))
    return askedRecoveryWeek(String(instruction), hooks);
  hooks?.onPhase?.("reading how your lifts are trending");
  // Compute the program-state ONCE and thread it into the prompt + the response
  // (it's a few dozen DB queries — don't run it twice).
  const state = getProgramState();
  // opts.task lets a caller focus the agent on a specific trigger ("your bench has
  // stalled + core is under-trained") WITHOUT changing the stored `instruction`
  // (the dedup key the scheduler uses to retire prior auto-evolution drafts).
  const prompt = buildProgramEvolutionPrompt(opts?.task ?? instruction, state);
  hooks?.onPhase?.("drafting how your plan should evolve");
  let run: FallbackResult;
  try {
    run = await runChosen(agent, prompt, {
      op: "evolve_program",
      signal: hooks?.signal,
      timeoutMs: backgroundTimeoutForOp("evolve_program"),
      acceptParsed: isPlanProposalResult,
      schema: PLAN_PROPOSAL_SCHEMA,
    });
  } catch (error) {
    const failure = agentFailure(error, hooks);
    return {
      proposal: null,
      state,
      autonomy: null,
      ok: false as const,
      ...failure,
      agent_status: agentStatusFor({ ok: false, ...failure }),
      exit_code: null,
      stderr: "",
    };
  }
  const { agent: chosen, result, tried } = run;
  const { parsed, verified } = await verifyPlanDraftVolume(agent, result.parsed, instruction, hooks);
  const proposal = createProposal(chosen, instruction ?? "evolve program", result.raw, parsed);
  // Route the fresh draft through the autonomy layer (the same machinery the brain-review
  // and case-conference paths use). Under lead_mode='lead' a bounded, reversible evolution
  // (target/volume nudges → kind 'training_target') quiet-applies at its natural boundary
  // with a decision + one-tap Undo, while a structural restructure (parsed.days → kind
  // 'training_structure') ANNOUNCES first and lands at the boundary pass via repo.applyProposal
  // (so the recovery-week stamp + supersession still fire); under 'announce_first' bounded
  // changes also announce; under 'review_everything' the layer records an explicit review hold
  // and keeps the draft unchanged, so Today can show the real reason without guessing. No
  // requested_tier: decideAutonomyTier derives the default from the proposal shape and never
  // loosens. Only a genuinely parsed proposal has something to apply; a failed/unparsed draft
  // is left as a raw draft. Never throws — a bookkeeping failure never breaks the draft return.
  let autonomy: any = null;
  if (proposal?.id != null && parsed && hasPlanProposalActions(parsed)) {
    try {
      autonomy = applyProposalWithAutonomy(Number(proposal.id), volumeFloorAutonomy(verified, instruction));
    } catch {
      autonomy = null;
    }
  }
  return {
    // The same idea as one already waiting was folded into it: hand back the one that stands.
    proposal: autonomy?.kept_standing ? autonomy.proposal : proposal,
    state,
    autonomy,
    ...(verified ? { verified } : {}),
    ok: !!result.parsed,
    agent: chosen,
    tried,
    agent_status: agentStatusFor({ ok: !!result.parsed, agent: chosen, tried }),
    exit_code: result.code,
    stderr: (result.stderr || "").slice(0, 800),
  };
}

// ---------- the FIRST week (blank slate) ----------
// The stored `instruction` for a composed first week, as a PREFIX contract — the same
// shape RECOVERY_WEEK_INSTRUCTION_PREFIX uses (src/repo/profile.ts), and for the same
// reason: both surfaces invite the athlete to send their own instruction, so a marker
// that only survives an EMPTY one marks nothing on the calls that actually happen.
// The athlete's words are kept and appended, so `startsWith` is the stable key any
// future supersede/dedup pass would use (cf. supersedeAutoEvolutionDrafts, which can
// match on equality only because the scheduler is its sole caller).
// Deliberately readable prose, not a code: `instruction` is the athlete-facing
// fallback for a decision's `reason` when the agent writes no rationale
// (recordAppliedProposalDecision, src/repo/profile.ts), so a machine token here would
// surface as coaching text.
export const COMPOSE_WEEK_INSTRUCTION = "compose the first training week";

// What the athlete reads when they ask for a first week and already have one. It is a
// redirect, not a refusal — so it rotates like every other deterministic sentence
// (src/repo/brain/day-read-rules.ts) instead of printing one literal forever, and it
// names the path that CAN change a running week. Exported so the set itself is
// testable (add a PHRASING here; never call one by name).
export const WEEK_ALREADY_BUILT_VARIANTS = [
  "You already have a training week — this one only writes the first. To change what's there, evolve it.",
  "There's a week on your plan already. Composing starts from nothing; evolving it is how it changes from here.",
  "This builds a first week, and yours already exists. Evolve the week you're running instead of starting over.",
  "Your week is already written. From here it changes by evolving, not by composing a new one.",
] as const;

/**
 * Does a real training week already exist? Deliberately the SAME predicate the
 * scheduler uses to decide there is "no plan to evolve yet" (src/scheduler.ts) — a
 * plan day carrying items. A stray empty shell day is not a week, and treating one as
 * a plan would leave the athlete with the blank page and no way out of it: every other
 * producer would still no-op, and this op would refuse.
 */
function trainingWeekExists(): boolean {
  try {
    return (getPlan() as any[]).some((day) => Array.isArray(day?.items) && day.items.length > 0);
  } catch {
    return false;
  }
}

/**
 * Compose the athlete's FIRST lifting week — strength days placed around the runs the
 * run engine builds on their stated run days — for someone who has no plan at all.
 *
 * This is the blank-slate counterpart to evolveProgram, and the ONLY producer that can
 * write a week from nothing: buildProgressionProposal, buildRunPlanProposal and the
 * scheduler's weekly evolution all require a plan to already exist and degrade to a
 * calm no-op without one. It runs ONE agent over buildWeekComposePrompt, persists the
 * result as a `draft` plan_proposals row carrying a `days` restructure, and hands that
 * draft to the shared autonomy policy — which classifies a whole-week `days` payload as
 * structural, so it ANNOUNCES first and lands at a natural boundary with one-tap Undo.
 * The op itself never applies anything; an agent never applies its own change.
 *
 * GUARD: this is the first week only. With a week already on the plan it returns the
 * designed { ok:false, error } at 200 pointing at the evolve path, and writes nothing.
 */
export async function composeWeek(
  agent: string | undefined,
  instruction: string | undefined,
  hooks?: OpHooks,
  // The first-run welcome (src/coachOps/welcome.ts): the person just asked, in their own
  // words, for a first week while sitting in front of the screen. `explicitRequest` lands
  // it at THEIR boundary (today) the way a chat restructure does, instead of the next
  // Monday; `priority` lets the run take the interactive spawn lane. Both default off,
  // so the Plan tab's compose and the MCP tool behave exactly as before.
  // `welcome` runs it as the welcome's own op ("welcome_week": a thinner execution
  // profile, src/repo/settings.ts) and, with `onDays`, STREAMS the reply where the agent
  // can: each `days[i]` is handed over the moment it is complete, as a preview. The
  // applied week is still the final parse of the whole reply (a schema is inert while
  // streaming, so the prose contract + acceptParsed stay the authority); an agent that
  // cannot stream simply runs the ordinary single call.
  opts: {
    explicitRequest?: boolean;
    priority?: AgentPriority;
    welcome?: boolean;
    onDays?: (days: any[]) => void;
  } = {}
) {
  // The one choke point both surfaces share, so the bound is server policy rather
  // than something the route and the MCP tool each remember to do. The athlete's
  // words go into a prompt AND into the stored proposal instruction, so a
  // non-string body value or a pasted essay must be normalized once, here, before
  // either sees it. 240 matches what the PWA field accepts.
  // slice() cuts UTF-16 code units, so the 240 boundary can split an emoji and
  // leave a lone lead surrogate that round-trips as U+FFFD; drop it, don't store it.
  // The welcome hands over the person's whole first message (already bounded at 4000 by
  // its route): cutting it at 240 dropped the split they named whenever a race came
  // first in the same breath, and the composer then wrote a week that ignored it.
  const askedMax = opts.welcome ? 4000 : 240;
  const asked =
    (typeof instruction === "string" ? instruction : "")
      .trim()
      .slice(0, askedMax)
      .replace(/[\uD800-\uDBFF]$/, "") || undefined;
  if (trainingWeekExists()) {
    return {
      proposal: null,
      autonomy: null,
      ok: false as const,
      error: pickDayVariant(WEEK_ALREADY_BUILT_VARIANTS, localDateISO(), "compose-week-already-built"),
      agent: null,
      tried: [] as { agent: string; error: string }[],
    };
  }
  // The welcome composes for everyone who did not say otherwise. Someone who said they do
  // not lift gets no lifting week from it, also when a busy host handed it on or a restart
  // resumed it, and neither does someone who said they cannot lift for now. Every other
  // caller is the person asking for a week, and that always runs.
  const notNow = opts.welcome && !statesNoLifting() && liftingOnHold(asked);
  if (opts.welcome && (statesNoLifting() || notNow)) {
    return {
      proposal: null,
      autonomy: null,
      days: 0,
      ok: true as const,
      skipped: notNow ? ("lifting_on_hold" as const) : ("no_lifting" as const),
      agent: null,
      tried: [] as { agent: string; error: string }[],
    };
  }
  // …and asking for a lifting week IS saying they lift now, so the prompt never argues.
  clearNoLifting();
  hooks?.onPhase?.("reading where you're starting from");
  const prompt = buildWeekComposePrompt(asked);
  hooks?.onPhase?.("composing your first week");
  let run: FallbackResult;
  try {
    const runOpts = {
      op: opts.welcome ? "welcome_week" : "compose_week",
      signal: hooks?.signal,
      acceptParsed: isPlanProposalResult,
      schema: PLAN_PROPOSAL_SCHEMA,
      ...(opts.priority ? { priority: opts.priority } : {}),
    };
    const onDays = opts.onDays;
    if (onDays) {
      const reader = createStreamedArrayReader("days", { maxItems: 14 });
      run = await runChosenStreaming(agent, prompt, {
        ...runOpts,
        rawDeltas: true,
        onDelta: (chunk: string) => {
          if (reader.push(chunk).length) {
            try {
              onDays([...reader.items]);
            } catch {
              /* a preview never breaks the compose */
            }
          }
        },
      });
    } else {
      run = await runChosen(agent, prompt, runOpts);
    }
  } catch (error) {
    const failure = agentFailure(error, hooks);
    return {
      proposal: null,
      autonomy: null,
      ok: false as const,
      ...failure,
      agent_status: agentStatusFor({ ok: false, ...failure }),
      exit_code: null,
      stderr: "",
    };
  }
  const { agent: chosen, result, tried } = run;
  // The marker leads and the athlete's own words follow, so a composed week is
  // recognizable by prefix whether or not they said anything (see the constant).
  const proposal = createProposal(
    chosen,
    asked ? `${COMPOSE_WEEK_INSTRUCTION} — ${asked}` : COMPOSE_WEEK_INSTRUCTION,
    result.raw,
    result.parsed
  );
  // Only a `days` payload is a WEEK. A first-week reply that came back as `changes` is an
  // edit to a plan that does not exist — there is nothing for it to land on, so it stays
  // a plain reviewable draft rather than being pushed at an empty plan.
  const composedDays = Array.isArray((result.parsed as any)?.days) ? (result.parsed as any).days.length : 0;
  let autonomy: any = null;
  if (proposal?.id != null && composedDays > 0 && hasPlanProposalActions(result.parsed)) {
    try {
      autonomy = applyProposalWithAutonomy(
        Number(proposal.id),
        opts.explicitRequest ? { explicit_user_request: true } : undefined
      );
    } catch {
      autonomy = null;
    }
  }
  return {
    proposal: proposal?.id != null ? getProposal(Number(proposal.id)) : proposal,
    autonomy,
    days: composedDays,
    ok: !!result.parsed,
    agent: chosen,
    tried,
    agent_status: agentStatusFor({ ok: !!result.parsed, agent: chosen, tried }),
    exit_code: result.code,
    stderr: (result.stderr || "").slice(0, 800),
  };
}

export interface ExerciseExplanation {
  setup: string;
  move: string;
  feel: string;
  avoid?: string;
}

const EXERCISE_EXPLANATION_KIND = "exercise_explanation";
const EXERCISE_EXPLANATION_FRESH_MS = 90 * 24 * 60 * 60 * 1000; // form cues barely move; a stale row is still served instantly

function cleanExerciseExplanationField(v: any): string {
  const s = String(v ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length <= 140) return s;
  const wordCut = s.slice(0, 140).replace(/\s+\S*$/, "");
  return (wordCut || s.slice(0, 140)).trim();
}

export function normalizeExerciseExplanation(input: any): ExerciseExplanation | null {
  const source = input?.explanation && typeof input.explanation === "object" ? input.explanation : input;
  if (!source || typeof source !== "object") return null;
  const setup = cleanExerciseExplanationField(source.setup);
  const move = cleanExerciseExplanationField(source.move);
  const feel = cleanExerciseExplanationField(source.feel);
  const avoid = cleanExerciseExplanationField(source.avoid ?? source.watch ?? source.caution);
  if (!setup || !move || !feel) return null;
  return { setup, move, feel, ...(avoid ? { avoid } : {}) };
}

/**
 * The movement itself, in one or two sentences, for the art prompt's pose clause
 * (src/art.ts). Setup then move, first sentence of each — enough to place the
 * body without handing the image model the whole guide.
 */
export function exercisePoseFromExplanation(explanation: ExerciseExplanation | null | undefined): string | null {
  const firstSentence = (v: any): string => {
    const s = String(v ?? "").replace(/\s+/g, " ").trim();
    if (!s) return "";
    const m = s.match(/^[^.!?]+[.!?]?/);
    return (m ? m[0] : s).replace(/[.!?]+$/, "").trim();
  };
  const parts = [firstSentence(explanation?.setup), firstSentence(explanation?.move)].filter(Boolean);
  return parts.length ? parts.join(". ") : null;
}

/**
 * What the explanation is ABOUT: the exercise's resolved identity and the inputs that
 * actually change form cues (the movement's name, mode, constraint note, stored cues).
 * Plan appearances (sets, rep range, seconds, day notes) still reach the prompt as
 * context but stay OUT of the key — every auto-progression or reshape moves them, and
 * keying on them regenerated the same how-to after each plan change.
 */
export function exerciseExplanationCacheKey(detail: any): string {
  const name = String(detail?.name ?? "").trim();
  let identity = "";
  try {
    identity = name ? resolveExerciseName(name).key : "";
  } catch {
    identity = "";
  }
  if (!identity && Number(detail?.id)) identity = `exercise:${Number(detail.id)}`;
  return fingerprint({
    v: 2,
    identity,
    name: normalizeExerciseName(name),
    mode: detail?.mode ?? "reps",
    constraint_note: String(detail?.constraint_note ?? "").trim(),
    cues: String(detail?.cues ?? "").trim(),
  });
}

/**
 * The exact-key hit, else the newest explanation stored for this exercise row (an
 * older key shape, or inputs that moved since) served as STALE so the caller
 * revalidates in the background instead of dropping to the generic template.
 */
function lookupExerciseExplanation(detail: any): { cached: AiCacheHit; explanation: ExerciseExplanation; stale: boolean } | null {
  const exact = getAiCache(EXERCISE_EXPLANATION_KIND, exerciseExplanationCacheKey(detail));
  const exactExplanation = normalizeExerciseExplanation(exact?.result);
  if (exact && exactExplanation) return { cached: exact, explanation: exactExplanation, stale: exact.stale };
  const latest = getLatestAiCacheByRef(EXERCISE_EXPLANATION_KIND, "exercises", Number(detail?.id) || null);
  const latestExplanation = normalizeExerciseExplanation(latest?.result);
  if (latest && latestExplanation) return { cached: latest, explanation: latestExplanation, stale: true };
  return null;
}

/** The cached explanation for an already-loaded detail row, for payloads that ride along. */
export function cachedExplanationForDetail(detail: any): { explanation: ExerciseExplanation | null; explanation_stale: boolean } {
  if (!detail?.found) return { explanation: null, explanation_stale: false };
  const hit = lookupExerciseExplanation(detail);
  return hit ? { explanation: hit.explanation, explanation_stale: hit.stale } : { explanation: null, explanation_stale: false };
}

/**
 * The exercise detail the sheet opens on, with its cached explanation already on it,
 * so the first paint shows the real cues (no generic-template flash, no second GET).
 */
export function getExerciseDetailWithExplanation(name: string) {
  const detail: any = getExerciseDetail(name);
  if (!detail?.found) return detail;
  let cached = { explanation: null as ExerciseExplanation | null, explanation_stale: false };
  try {
    cached = cachedExplanationForDetail(detail);
  } catch {
    /* the detail never fails on its how-to cache */
  }
  return { ...detail, ...cached };
}

export function getCachedExerciseExplanation(name: string) {
  const detail: any = getExerciseDetail(name);
  if (!detail?.found) return { ok: false as const, found: false as const, exercise: name, error: "exercise not found" };
  const hit = lookupExerciseExplanation(detail);
  if (!hit) {
    return { ok: true as const, found: true as const, exercise: detail.name, cached: false as const };
  }
  return {
    ok: true as const,
    found: true as const,
    exercise: detail.name,
    explanation: hit.explanation,
    cached: true as const,
    stale: hit.stale,
    agent: hit.cached.chosen_agent,
    computed_at: hit.cached.computed_at,
  };
}

// Exercises whose stale how-to is being rewritten in the background right now, so a
// burst of opens never starts a second concurrent refresh for the same movement.
const explanationRefreshing = new Set<number>();

export async function explainExercise(
  agent: string | undefined,
  name: string,
  hooks?: OpHooks,
  opts?: { serveStale?: boolean }
) {
  const detail: any = getExerciseDetail(name);
  if (!detail?.found) return { ok: false as const, found: false as const, exercise: name, error: "exercise not found" };
  const cacheKey = exerciseExplanationCacheKey(detail);
  const hit = lookupExerciseExplanation(detail);
  const cached = hit?.cached ?? null;
  const cachedExplanation = hit?.explanation ?? null;
  if (hit && !hit.stale) {
    hooks?.onPhase?.("served from cache");
    return {
      ok: true as const,
      found: true as const,
      exercise: detail.name,
      explanation: hit.explanation,
      cached: true as const,
      stale: false as const,
      agent: hit.cached.chosen_agent,
      computed_at: hit.cached.computed_at,
    };
  }

  // A stale how-to is still the right cues: hand it back now and rewrite it off the
  // request (serve-stale-then-revalidate). A busy host just leaves it for the next open.
  if (hit && opts?.serveStale) {
    const id = Number(detail.id) || 0;
    if (!explanationRefreshing.has(id)) {
      explanationRefreshing.add(id);
      void explainExercise(agent, name)
        .catch(() => undefined)
        .finally(() => explanationRefreshing.delete(id));
    }
    return {
      ok: true as const,
      found: true as const,
      exercise: detail.name,
      explanation: hit.explanation,
      cached: true as const,
      stale: true as const,
      agent: cached?.chosen_agent ?? null,
      computed_at: cached?.computed_at ?? null,
    };
  }

  hooks?.onPhase?.("writing exercise cues");
  const prompt = buildExerciseExplanationPrompt(detail);
  let run: FallbackResult;
  try {
    run = await runChosen(agent, prompt, {
      op: EXERCISE_EXPLANATION_KIND,
      timeoutMs: interactiveTimeoutForOp(EXERCISE_EXPLANATION_KIND),
      signal: hooks?.signal,
      acceptParsed: isExerciseExplanationResult,
      schema: EXERCISE_EXPLANATION_SCHEMA,
    });
  } catch (error) {
    const failure = agentFailure(error, hooks);
    if (cachedExplanation) {
      return {
        ok: true as const,
        found: true as const,
        exercise: detail.name,
        explanation: cachedExplanation,
        cached: true as const,
        stale: true as const,
        agent: cached?.chosen_agent ?? null,
        computed_at: cached?.computed_at ?? null,
      };
    }
    return {
      ok: false as const,
      found: true as const,
      exercise: detail.name,
      error: "agent returned no usable exercise explanation",
      ...failure,
    };
  }
  const { agent: chosen, result, tried } = run;
  const explanation = normalizeExerciseExplanation(result.parsed);
  if (!explanation) {
    if (cachedExplanation) {
      return {
        ok: true as const,
        found: true as const,
        exercise: detail.name,
        explanation: cachedExplanation,
        cached: true as const,
        stale: true as const,
        agent: cached?.chosen_agent ?? null,
        computed_at: cached?.computed_at ?? null,
      };
    }
    return {
      ok: false as const,
      found: true as const,
      exercise: detail.name,
      error: "agent returned no usable exercise explanation",
      agent: chosen,
      tried,
    };
  }

  const out = {
    ok: true as const,
    found: true as const,
    exercise: detail.name,
    explanation,
    cached: false as const,
    agent: chosen,
    tried,
  };
  try {
    saveAiCache(EXERCISE_EXPLANATION_KIND, cacheKey, {
      result: out,
      chosen_agent: chosen,
      ref_table: "exercises",
      ref_id: Number(detail.id) || null,
      freshForMs: EXERCISE_EXPLANATION_FRESH_MS,
    });
  } catch {
    /* cache write never breaks the op */
  }
  return out;
}

// ---------- the week ahead (forward look) ----------
const WEEK_AHEAD_KIND = "week_ahead";
const WEEK_AHEAD_FRESH_MS = 18 * 60 * 60 * 1000; // a day's shape — recompute ~daily
const WEEK_AHEAD_DAY_KINDS = new Set(["lift", "run", "mixed", "rest"]);

function sanitizeWeekAhead(input: any): { days: any[]; summary: string } | null {
  const rawDays = Array.isArray(input?.days) ? input.days : null;
  if (!rawDays || !rawDays.length) return null;
  const days = rawDays
    .slice(0, 7)
    .map((d: any) => ({
      day: d?.day == null ? null : String(d.day).replace(/\s+/g, " ").trim().slice(0, 16) || null,
      kind: WEEK_AHEAD_DAY_KINDS.has(String(d?.kind)) ? String(d.kind) : "lift",
      label: String(d?.label ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60),
      ...(d?.note != null && String(d.note).trim()
        ? { note: clipProse(String(d.note).replace(/\s+/g, " "), 90) }
        : {}),
    }))
    .filter((d: any) => d.label);
  if (!days.length) return null;
  return {
    days,
    summary: String(input?.summary ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 240),
  };
}

// A calm sketch of the next several days (lift / run / mixed / rest), the day-read
// projected forward. Agentic with the deterministic plan-rotation floor as the
// always-available fallback; cached per day + plan + MATERIAL inputs
// (serve-stale-then-revalidate).
//
// When it asks the coach again is the material-change gate (src/repo/refresh-gate.ts):
//   • a MATERIAL move (a finished session, a logged run, a new night, a check-in, a
//     symptom or life-context change, a plan/target/goal/schedule edit, a new lab, a
//     new day) changes the cache KEY, so the next open serves the deterministic floor
//     and kicks a run at once — the athlete never reads yesterday's sketch of a picture
//     that has since moved;
//   • a DRIFT-only move (a weigh-in, Garmin's training-status label, today's session
//     still in progress) keeps the key and refreshes once the answer on hand is older
//     than WEEK_AHEAD_DRIFT_MIN_MS;
//   • nothing material and no drift: the answer on hand stands until its TTL.
// The drift fingerprint the answer was computed from rides inside the cached blob
// (`gate.drift`); the serve and the background read decide with the SAME verdict, so a
// kicked job never finds "fresh" and returns without the run the serve asked for.
//
// `cacheKey` is passed by the background job runner, which was handed the key the
// enqueue deduped on. It must be the SAME slot: re-deriving it here off today's
// localDateISO() would let a run started before a midnight rollover fill a key
// nothing is waiting for, leaving the guarded one permanently cold.
export async function weekAheadRead(agent: string | undefined, hooks?: OpHooks, cacheKeyOverride?: string) {
  const date = localDateISO();
  const floor = weekAheadPlan();
  const floorResult: {
    ok: true;
    days: ReturnType<typeof weekAheadPlan>["days"];
    summary: string;
    source: "deterministic";
    cached: false;
    refresh_failed?: true;
  } = {
    ok: true,
    days: floor.days,
    summary: floor.summary,
    source: "deterministic",
    cached: false,
  };
  const cacheKey = cacheKeyOverride?.trim() || weekAheadCacheKey(floor);
  const cached = getAiCache(WEEK_AHEAD_KIND, cacheKey);
  const cachedSane = sanitizeWeekAhead(cached?.result);
  // What this run will have seen, read BEFORE the prompt is built: a drift input that
  // moves while the agent is thinking reads as a difference next time, never as covered.
  const drift = weekAheadDriftFingerprint(date);
  const verdict = weekAheadCacheVerdict(cached, cachedSane, drift);
  if (cached && cachedSane && !verdict.refresh) {
    hooks?.onPhase?.("served from cache");
    return {
      ok: true as const,
      ...cachedSane,
      source: "agent" as const,
      cached: true as const,
      agent: cached.chosen_agent,
    };
  }

  noteRefreshVerdict(WEEK_AHEAD_KIND, verdict);
  hooks?.onPhase?.("sketching your week");
  try {
    const prompt = buildWeekAheadPrompt();
    const { agent: chosen, result } = await runChosen(agent, prompt, {
      op: WEEK_AHEAD_KIND,
      timeoutMs: interactiveTimeoutForOp(WEEK_AHEAD_KIND),
      signal: hooks?.signal,
      acceptParsed: isWeekAheadResult,
      schema: WEEK_AHEAD_SCHEMA,
    });
    const sane = sanitizeWeekAhead(result.parsed);
    if (sane) {
      const out = { ok: true as const, ...sane, source: "agent" as const, cached: false as const, agent: chosen };
      try {
        saveAiCache(WEEK_AHEAD_KIND, cacheKey, {
          result: { ...out, gate: { drift } },
          chosen_agent: chosen,
          freshForMs: WEEK_AHEAD_FRESH_MS,
        });
      } catch {
        /* cache write never breaks the op */
      }
      try {
        noteWeekAheadLegacyComputed(weekAheadLegacyKey(floor, date));
      } catch {
        /* observability never breaks the op */
      }
      return out;
    }
  } catch (error) {
    // Stale/deterministic fallback is correct for an unavailable coach, not for
    // an explicit Stop. Cancellation must remain observable to the caller.
    if (hooks?.signal?.aborted) throw error;
    /* fall through to a stale-cache or the deterministic floor */
  }
  // No usable answer. `refresh_failed` is what lets createWeekAheadAgentJob hold the
  // door on this key for its backoff: the job itself still finishes `done` (MCP callers
  // read the stale/floor body), so without the marker every Today open re-enqueued the
  // same doomed run as soon as it landed.
  if (cachedSane)
    return {
      ok: true as const,
      ...cachedSane,
      source: "agent" as const,
      cached: true as const,
      stale: true as const,
      agent: cached?.chosen_agent ?? null,
      refresh_failed: true as const,
    };
  return { ...floorResult, refresh_failed: true as const };
}

// The cache slot: the read day, the floor's plan shape, and the MATERIAL fingerprint.
// No process counter, no sync bookkeeping — a restart or a Garmin pass that rewrites
// the same numbers lands on the same key.
export function weekAheadCacheKey(floor: ReturnType<typeof weekAheadPlan>, date = localDateISO()): string {
  return fingerprint({
    op: WEEK_AHEAD_KIND,
    v: 2,
    date,
    plan: floor.days.map((d) => `${d.kind}:${d.label}`),
    material: weekAheadMaterialFingerprint(date),
  });
}

function weekAheadDriftFingerprint(date: string): string {
  try {
    return weekAheadDriftInputs(date);
  } catch {
    return `unreadable:${Date.now()}`; // never-matching: a refresh rather than a hidden change
  }
}

// The key the week-ahead used BEFORE the gate (the in-process training counter plus the
// whole training backstop). Kept only so the gate can count, honestly, the runs it no
// longer spends — see refresh-gate.ts noteWeekAheadServedWithoutRun. Never a cache key.
let lastLegacyNoteAt = 0;
// Read per call so a test (or an operator) can set CAIRN_REFRESH_NOTE_GAP_MS=0 to count every serve.
const legacyNoteGapMs = (): number => Number(process.env.CAIRN_REFRESH_NOTE_GAP_MS ?? 60_000);

function weekAheadLegacyKey(floor: ReturnType<typeof weekAheadPlan>, date: string): string {
  const profile: any = getProfile();
  return fingerprint({
    op: WEEK_AHEAD_KIND,
    date,
    plan: floor.days.map((d) => `${d.kind}:${d.label}`),
    goal: { gw: profile?.goal_weight_lb ?? null, gd: profile?.goal_date ?? null },
    trainingReality: coachingCacheFreshnessFingerprint(date),
  });
}

function sqliteUtcMs(value: unknown): number {
  const s = typeof value === "string" ? value.trim() : "";
  if (!s) return Number.NaN;
  const iso = s.includes("T") ? s : s.replace(" ", "T");
  return Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(iso) ? iso : `${iso}Z`);
}

/**
 * Should the answer on hand under this key be served, or refreshed? ONE decision for
 * the serve and the background read. A missing/unusable row or a past-TTL row always
 * refreshes; otherwise refreshVerdict decides on the drift fingerprint the row was
 * computed from (a row written before the gate carries none and reads as drifted, so it
 * is replaced once it is older than the drift interval — never sooner).
 */
export function weekAheadCacheVerdict(
  cached: AiCacheHit | null,
  cachedSane: ReturnType<typeof sanitizeWeekAhead>,
  drift: string,
  now = Date.now()
): RefreshVerdict {
  if (!cached || !cachedSane) return { refresh: true, reason: "material" };
  if (cached.stale) return { refresh: true, reason: "expired" };
  const storedDrift = typeof cached.result?.gate?.drift === "string" ? cached.result.gate.drift : "";
  return refreshVerdict(
    { material: "key", drift: storedDrift, at: sqliteUtcMs(cached.computed_at), outcome: "answered" },
    { material: "key", drift },
    { driftMinMs: WEEK_AHEAD_DRIFT_MIN_MS, now }
  );
}

// Synchronous, agent-free counterpart to weekAheadRead for the HTTP GET: a cold
// or stale cache must never spawn a coaching CLI inline on a user-facing
// request. This returns the best answer already on hand (fresh cache / stale
// cache / the deterministic floor) instantly and reports `needsRefresh` so the
// caller (the route, or the scheduler's day-rollover warm) can kick a
// background job — agentJobs.ensureWeekAheadJob — that runs the real
// weekAheadRead computation and fills the cache for next time. `computing:
// true` marks a floor/stale answer a background read is already chasing; the
// PWA's today-week-ahead-client only reads ok/days/summary and ignores it.
// Read-only: the gate's verdict and counters never write a row (a Today open stays
// memo-neutral).
export function weekAheadServe(date = localDateISO()): {
  response: (
    | Awaited<ReturnType<typeof weekAheadRead>>
    | { ok: true; days: ReturnType<typeof weekAheadPlan>["days"]; summary: string; source: "deterministic"; cached: false }
  ) & {
    computing?: true;
    race?: ReturnType<typeof weekAheadRaceLine>;
  };
  needsRefresh: boolean;
  cacheKey: string;
} {
  const floor = weekAheadPlan(date);
  const cacheKey = weekAheadCacheKey(floor, date);
  const cached = getAiCache(WEEK_AHEAD_KIND, cacheKey);
  const cachedSane = sanitizeWeekAhead(cached?.result);
  // Composed fresh at serve time, never stored inside the AI cache blob: the
  // race line must reflect TODAY's days-to-race even when a day-old cached
  // week-ahead is served, and it must ride on the deterministic floor too.
  let race: ReturnType<typeof weekAheadRaceLine> = null;
  try {
    race = weekAheadRaceLine(getEnduranceGoal(date), date);
  } catch {
    race = null;
  }
  const verdict = weekAheadCacheVerdict(cached, cachedSane, weekAheadDriftFingerprint(date));
  if (cached && cachedSane && !verdict.refresh) {
    // The "skipped" counter prices a counterfactual (the old counter-keyed rule), which costs a
    // multi-table fingerprint. It is observability only, so it is sampled: at most once a minute
    // per process, never on every Today open.
    if (verdict.reason !== "failure_backoff" && Date.now() - lastLegacyNoteAt >= legacyNoteGapMs()) {
      lastLegacyNoteAt = Date.now();
      try {
        noteWeekAheadServedWithoutRun(weekAheadLegacyKey(floor, date), verdict.reason);
      } catch {
        /* observability never breaks the serve */
      }
    }
    return {
      response: { ok: true, ...cachedSane, source: "agent", cached: true, agent: cached.chosen_agent, race },
      needsRefresh: false,
      cacheKey,
    };
  }
  if (cachedSane) {
    return {
      response: {
        ok: true,
        ...cachedSane,
        source: "agent",
        cached: true,
        stale: true,
        agent: cached?.chosen_agent ?? null,
        computing: true,
        race,
      },
      needsRefresh: true,
      cacheKey,
    };
  }
  return {
    response: {
      ok: true,
      days: floor.days,
      summary: floor.summary,
      source: "deterministic",
      cached: false,
      computing: true,
      race,
    },
    needsRefresh: true,
    cacheKey,
  };
}

// ---------- agentic exercise reconciliation ----------
// The movement-name counterpart to reconcileMarkers: different logging passes name
// the same lift differently ("Dead hang"/"Dead hang timed", "DB bench"/"Dumbbell
// bench press"), splitting one movement's history into parallel series and muddying
// the volume/progression read. The deterministic canonicalizer (exercise-canon) is
// the offline FLOOR; this learns the harder synonyms a human would catch. The agent
// clusters same-movement names; repo.planExerciseAliases validates each member→
// canonical decision (pure guards) and we persist them as exercise_aliases rows
// (source 'agent'), so findOrCreateExercise / the canon resolve them from then on.
// A cluster's group lands only under the one agent rule (repo agentMayWriteGroup): it
// fills a missing group or corrects the classifier's guess, never a person's group.
// Fail-open: no agent / bad shape → nothing persisted, the deterministic floor stands.
export async function reconcileExercises(
  agent?: string,
  hooks?: OpHooks,
  opts: { authoritativeGroups?: boolean } = {}
) {
  // ---- 0. DETERMINISTIC casing: "Dead hang" → "Dead Hang", no agent, no question ----
  const retitled = normalizeExerciseTitles().retitled.map((r) => ({ from: r.from, into: r.into }));
  let items = distinctExerciseNames();
  if (items.length < 2) {
    return {
      ok: true as const,
      aligned: 0,
      applied: 0,
      candidates: items.length,
      aliased: 0,
      groups_fixed: 0,
      retitled,
      renamed: [] as Array<{ from: string; into: string }>,
      rename_suggested: [] as Array<{ id: number; from: string; into: string }>,
      merged: [] as Array<{ from: string; into: string }>,
      suggested: [] as Array<{ from: string; into: string; why: string; confidence: string }>,
      skipped: [] as Array<{ from: string; into: string; reason: string }>,
    };
  }
  hooks?.onPhase?.("tidying exercise names");

  const merged: Array<{ from: string; into: string }> = [];
  const skipped: Array<{ from: string; into: string; reason: string }> = [];
  const suggested: Array<{ from: string; into: string; why: string; confidence: string }> = [];
  const mergedFrom = new Set<string>(); // normalized from-names already merged
  let groups_fixed = 0;

  // ---- 1. DETERMINISTIC auto-merge: exact-key clusters are one movement ----
  // Rows sharing normalizedExerciseKey ("Leg Extensions" / "Leg Extension", "Dead hang
  // timed" / "Dead hang") are the same lift — fold them with no agent. Survivor = most
  // distinct logged days; tie → the cleaner display name. A mode-incompatible pair
  // (a rare mis-tag) is refused by mergeExercises and lands in `skipped`.
  const clusters = new Map<string, typeof items>();
  for (const it of items) {
    const key = normalizedExerciseKey(it.name);
    if (!key) continue;
    const bucket = clusters.get(key);
    if (bucket) bucket.push(it);
    else clusters.set(key, [it]);
  }
  const cleaner = (a: string, b: string): number => {
    const ca = cleanExerciseName(a) === a ? 0 : 1;
    const cb = cleanExerciseName(b) === b ? 0 : 1;
    return ca - cb || a.length - b.length || a.localeCompare(b);
  };
  for (const bucket of clusters.values()) {
    const distinct = [...new Map(bucket.map((m) => [m.name, m])).values()];
    if (distinct.length < 2) continue;
    distinct.sort((a, b) => b.days - a.days || cleaner(a.name, b.name));
    const into = distinct[0].name;
    for (const m of distinct.slice(1)) {
      const res = mergeExercises(m.name, into);
      if (res.ok) {
        merged.push({ from: m.name, into });
        mergedFrom.add(normalizeExerciseName(m.name));
      } else {
        skipped.push({ from: m.name, into, reason: res.error ?? "merge refused" });
      }
    }
  }

  // ---- 2. DETERMINISTIC group correction (repo correctExerciseGroups) ----
  // Where the curated tables settle a lift unanimously, a classifier guess follows them and
  // a group the lift does not train at all ("Close-Grip Bench Press" under forearms) is
  // corrected. The high-precision override table always fills an empty group; it REPLACES a
  // stored one only when the caller opts in (`authoritativeGroups`, the person's own Tidy),
  // so the nightly pass never re-litigates a defensible group. A person's group is never
  // touched by either.
  try {
    groups_fixed += correctExerciseGroups({ override: opts.authoritativeGroups === true }).updated;
  } catch {
    /* the deterministic pass never stops the name tidy */
  }

  // Re-read after the deterministic merges/corrections so the agent sees the tidied
  // list (no folded-away ghost names, corrected groups).
  items = distinctExerciseNames();
  const prompt = buildExerciseReconcilePrompt(items);

  let run: FallbackResult;
  try {
    run = await runChosen(agent, prompt, {
      op: "exercise_reconcile",
      signal: hooks?.signal,
      timeoutMs: backgroundTimeoutForOp("exercise_reconcile"),
      acceptParsed: isReconciliationResult,
      schema: EXERCISE_RECONCILE_SCHEMA,
    });
  } catch (error) {
    const failure = agentFailure(error, hooks);
    // The deterministic pass already did real work — report it even when the agent is
    // unavailable (ok:false still signals the agentic reconcile didn't complete).
    return {
      ok: false as const,
      error: "no usable reconciliation",
      candidates: items.length,
      retitled,
      renamed: [] as Array<{ from: string; into: string }>,
      rename_suggested: [] as Array<{ id: number; from: string; into: string }>,
      merged,
      suggested,
      skipped,
      groups_fixed,
      ...failure,
      agent_status: agentStatusFor({ ok: false, ...failure }),
    };
  }
  const { agent: chosen, result, tried } = run;
  const p: any = result?.parsed;
  if (!p || typeof p !== "object" || !Array.isArray(p.groups)) {
    return {
      ok: false as const,
      error: "no usable reconciliation",
      agent: chosen,
      tried,
      candidates: items.length,
      retitled,
      renamed: [] as Array<{ from: string; into: string }>,
      rename_suggested: [] as Array<{ id: number; from: string; into: string }>,
      merged,
      suggested,
      skipped,
      groups_fixed,
      agent_status: agentStatusFor({ ok: false, agent: chosen, tried }),
    };
  }
  // Validate the agent's clusters into concrete alias rows (pure guards: verbatim
  // members, ≥2 distinct names, a real merge) and persist each one.
  const aliases = planExerciseAliases(
    items.map((i) => ({ name: i.name })),
    p.groups
  );
  for (const a of aliases) setExerciseAlias(a.rawNorm, a.canonical, "agent");

  // ---- AGENTIC renames — a single-member cluster whose canonical is a different
  // spelling is the agent naming the lift ("Seated Leg Press - Machine" is a "Seated
  // Leg Press"). repo.renameExercise's guards decide: a same-lift respelling lands
  // (the old spelling keeps resolving as an alias); a rewording the guard cannot vouch
  // for is PARKED on the row for a one-tap yes/no, never dropped, never forced. ----
  const renamed: Array<{ from: string; into: string }> = [];
  const rename_suggested: Array<{ id: number; from: string; into: string }> = [];
  // planExerciseRenames hands back only VERBATIM stored names, so the exact lookup is the
  // row the agent named; the receipts echo the stored spelling, never the agent's.
  // The planner collapses whitespace, so its name is mapped back to the stored spelling
  // (a stored "Seated  Row" with a double space would otherwise miss the exact lookup).
  const storedByNorm = new Map<string, string>();
  for (const it of items) {
    const norm = normalizeExerciseName(String(it.name));
    if (norm && !storedByNorm.has(norm)) storedByNorm.set(norm, String(it.name));
  }
  const listedRow = (spelled: string): any =>
    findExerciseExact(storedByNorm.get(normalizeExerciseName(spelled)) ?? spelled);
  for (const r of planExerciseRenames(items.map((i) => ({ name: i.name })), p.groups)) {
    const row: any = listedRow(r.from);
    if (!row) continue;
    try {
      const res = renameExercise(Number(row.id), r.into, { source: "agent" });
      if (res.ok && res.outcome !== "unchanged") renamed.push({ from: String(row.name), into: res.name });
      else if (res.outcome === "suggested") rename_suggested.push({ id: Number(row.id), from: String(row.name), into: r.into });
    } catch {
      /* one bad row never stops the pass */
    }
  }

  // The agent's group for a cluster's canonical movement lands under the one agent rule
  // (repo agentMayWriteGroup): it fills an empty group and corrects the classifier's guess,
  // never a person's group, a unanimous table answer, or an earlier agent answer. Only an
  // exact taxonomy value counts; never throw on a bad row.
  // The group lands on a row the cluster actually NAMED: the canonical must resolve to
  // one of the cluster's verbatim members (or what a member was just renamed to, through
  // its alias). A canonical that resolves to some other stored lift is the agent naming
  // a row it was not talking about, and is skipped.
  const validGroups = new Set<string>([...MUSCLE_GROUPS]);
  const listedNorms = new Set(items.map((i) => normalizeExerciseName(i.name)));
  for (const g of p.groups) {
    const canonical = String(g?.canonical ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const suggestedGroup = String(g?.group ?? g?.muscle_group ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (!canonical || !validGroups.has(suggestedGroup)) continue;
    try {
      const memberIds = new Set<number>();
      for (const member of Array.isArray(g?.members) ? g.members : []) {
        const spelled = String(member ?? "").replace(/\s+/g, " ").trim();
        if (!spelled || !listedNorms.has(normalizeExerciseName(spelled))) continue;
        const row: any = findExercise(spelled);
        if (row) memberIds.add(Number(row.id));
      }
      const ex: any = findExercise(canonical);
      if (ex && memberIds.has(Number(ex.id)) && applyAgentMuscleGroup(Number(ex.id), suggestedGroup)) groups_fixed++;
    } catch {
      /* skip a bad row, keep going */
    }
  }

  // ---- AGENTIC merges — the same lift under two names. Each is validated by the pure
  // guard (repo.validateExerciseMergePlan). A merge is AUTO-APPLIED only when it's
  // confidence:"high" AND structurally related (same key / token subset) — a pass that
  // rests only on a shared muscle group is irreversible and ambiguous, so it's demoted
  // to a suggestion for one-tap confirmation. Everything else (medium/low, group-only)
  // returns as a suggestion; a validator rejection is skipped. ----
  // Every agent-supplied name is only a POINTER to a stored row: the bookkeeping below is
  // keyed by the row (its id, its stored name), never by the agent's spelling. A merge
  // deletes a row and cannot be undone, so it is AUTO-applied only when the agent quoted
  // both stored names (the list it was handed); a pair it reached through the resolver
  // (an alias, a key) is offered as a suggestion under the stored names instead, and a
  // pair whose resolved row this pass already merged is not offered at all.
  // Each row's OWN logged days, read now: a row renamed earlier in this pass is no longer
  // under the name the pre-pass list carried.
  const daysOf = (row: any): number => loggedDayCount(Number(row?.id));
  const touched = new Set<number>(); // rows this pass already merged, either side
  const seenPair = new Set<string>();
  for (const m of Array.isArray(p.merges) ? p.merges : []) {
    const from = String(m?.from ?? "").trim();
    const into = String(m?.into ?? "").trim();
    const confidence = String(m?.confidence ?? "").toLowerCase();
    const fromNorm = normalizeExerciseName(from);
    const intoNorm = normalizeExerciseName(into);
    if (!fromNorm || !intoNorm || fromNorm === intoNorm) continue;
    if (mergedFrom.has(fromNorm)) continue; // already folded deterministically
    const fromExact: any = listedRow(from);
    const intoExact: any = listedRow(into);
    const fromRow: any = fromExact ?? findExercise(from);
    const intoRow: any = intoExact ?? findExercise(into);
    if (!fromRow || !intoRow) {
      skipped.push({ from, into, reason: "exercise not found" });
      continue;
    }
    // Both spellings already name one stored lift (an alias resolved): nothing to merge.
    if (Number(fromRow.id) === Number(intoRow.id)) continue;
    const quoted = !!fromExact && !!intoExact;
    if (!quoted && (touched.has(Number(fromRow.id)) || touched.has(Number(intoRow.id)))) continue;
    const pairKey = `${Number(fromRow.id)}=>${Number(intoRow.id)}`;
    if (seenPair.has(pairKey)) continue;
    seenPair.add(pairKey);
    if (areKeptApart(Number(fromRow.id), Number(intoRow.id))) {
      skipped.push({ from: String(fromRow.name), into: String(intoRow.name), reason: "kept as two lifts" });
      continue;
    }
    const verdict = validateExerciseMergePlan(
      { name: fromRow.name, group: fromRow.muscle_group, mode: fromRow.mode, days: daysOf(fromRow) },
      { name: intoRow.name, group: intoRow.muscle_group, mode: intoRow.mode, days: daysOf(intoRow) }
    );
    if (!verdict.ok) {
      skipped.push({ from: String(fromRow.name), into: String(intoRow.name), reason: verdict.reason ?? "rejected" });
      continue;
    }
    if (quoted && shouldAutoApplyMerge(verdict, confidence)) {
      const res = mergeExercises(fromRow.name, intoRow.name);
      if (res.ok) {
        merged.push({ from: fromRow.name, into: intoRow.name });
        mergedFrom.add(normalizeExerciseName(String(fromRow.name)));
        touched.add(Number(fromRow.id));
        touched.add(Number(intoRow.id));
      } else {
        skipped.push({ from: String(fromRow.name), into: String(intoRow.name), reason: res.error ?? "merge refused" });
      }
    } else {
      suggested.push({
        from: fromRow.name,
        into: intoRow.name,
        why: clipProse(m?.why, 200),
        confidence: confidence || "medium",
      });
    }
  }

  const aligned = new Set(aliases.map((a) => a.canonical)).size;
  return {
    ok: true as const,
    aligned,
    applied: aliases.length,
    candidates: items.length,
    aliased: aliases.length,
    groups_fixed,
    retitled,
    renamed,
    rename_suggested,
    merged,
    suggested,
    skipped,
    agent: chosen,
    tried,
    agent_status: "ok" as const,
  };
}
