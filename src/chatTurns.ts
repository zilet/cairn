import fs from "node:fs";
import { keptSetsAhead, noteAskedDose, type PlanAdaptationRow, planAdaptationRowsByIds, planChangeIsOver, swapsInForce } from "./repo/plan-adaptations.js";
import { type CoachList, type CoachMessage, asksForSwap, doseBesideKeep, doseSaid, endsOnKeepQuestion, keepAnswer, keepNamedSwap, lastLiftList, liftAtPlace, listsTodaysLifts, saysOneDay } from "./chat-listed-swap.js";
import { reconcileStrengthGoalChangeReply, strengthGoalChange } from "./chatStrengthGoal.js";
import {
  strengthGoalDropInContext,
  strengthGoalRestoreInContext,
  type StrengthGoalWords,
} from "./strengthGoalWords.js";
import path from "node:path";
import crypto from "node:crypto";
import { db } from "./db.js";
import { createProgressBus, createSerialRunner } from "./jobRunner.js";
import { attachedMealPrompt } from "./repo/meal-context.js";
import * as repo from "./repo.js";
import { UPLOADS_DIR } from "./uploadPaths.js";
import {
  buildChatPromptParts,
  parseChatEscalationRequest,
  parseChatReply,
  parseChatWebSearchRequest,
  CHAT_REPLY_SENTINEL,
  type ChatPromptParts,
  type ChatWebPromptMode,
  type ChatWebSearchRequest,
} from "./prompt.js";
import { extractChatHttpUrls, fetchChatLinkedPages, type ChatLinkedPage } from "./chatLinks.js";
import {
  coachReadToolList,
  COACH_READ_MAX_ROUNDS,
  COACH_READ_ORDINARY_MAX_CALLS,
  COACH_READ_ORDINARY_MAX_BYTES,
  type CompletedCoachRead,
} from "./runChosen.js";
import { executeCoachReadTool } from "./brain/read-tool-runtime.js";
import {
  coachReadLaunchExtras,
  resolveCoachReadTransport,
  type ResolvedCoachReadTransport,
} from "./brain/read-transport.js";
import { NATIVE_COACH_READ_BUDGET, startCoachReadMcpListener, type CoachReadMcpListener } from "./coachReadMcp.js";
import {
  chatLeanNoReadsRule,
  chatLeanPromptLoopContract,
  chatNativeReadContract,
  chatReadLogLine,
  chatWebTurnReadNote,
  emptyChatReadTelemetry,
  type ChatReadCall,
  type ChatReadTelemetry,
} from "./chat-reads.js";
import {
  AGENT_BUSY_RETRY_MS,
  clearAgentBusyDeferrals,
  isAgentBusyError,
  noteAgentBusyDeferral,
} from "./agent-busy.js";
import type { ChatContextMode } from "./prompt/chat.js";
import {
  isCoachReadQueryTurn,
  normalizeCoachReadQueryTurn,
  type CoachReadQueryTurn,
} from "./brain/query-loop-contract.js";
import type { CoachReadToolRequest, CoachReadToolResult } from "./brain/read-tools.js";
import type { CoachReadToolExecutionContext } from "./brain/read-tool-runtime.js";
import { chatHistoryTimeLabel, localDateISO, mealLabelForTime, nowContext, parseDbTime, clipProse } from "./repo/shared.js";
import { runWithTimeZone } from "./tz.js";
import {
  CHAT_HISTORY_SCAN_ROWS,
  chatBurstBefore,
  chatHistoryWindow,
  withinChatBurst,
  type ChatHistory,
  type ChatLine,
} from "./chatWindow.js";
import {
  availabilityHolds,
  availabilityReason,
  splitHeldProviders,
  classifyAgentFailure,
  classifyLimitBannerText,
  isAuthFailureText,
  parseStreamRateLimitEvent,
  resourceFailureHeadline,
  type AgentFailure,
} from "./agentAvailability.js";
import {
  runAgent,
  runAgentStreaming,
  agentSupportsStream,
  extractJson,
  loadAgents,
  addAgentUsage,
  usageColumns,
  usageOfThrownRun,
  type AgentResult,
  type AgentUsage,
} from "./agents.js";
import { createChatStreamFilter, type LiveReplyEvent } from "./chatStreamFilter.js";
import { serverMark } from "./chatServerClaims.js";
import { asksIfDone, groundReply, LIFTING_FACT_REFUSED, replyClaimsFoodLogged, outsideWorldReplyNeedsWeb, type OutsideWorldMode, type OwnRaceRef } from "./chatGrounding.js";
import { completedRaceRows } from "./repo/race-results.js";
import { datedWeek, datedWeekDay, type DatedWeek } from "./domain/training/dated-week.js";
import { strengthPlanDayOn, thisWeekPlanDayMap } from "./repo/plan-selection.js";
import { sameLiftAsAny, sameLiftName } from "./repo/exercise-canon.js";
import { logMobilityCheck } from "./repo/mobility-checks.js";
import { isoDow, WEEKDAY_NAMES } from "./repo/profile.js";
import type { MemoryKind } from "./repo/memory.js";
import {
  CHAT_PROMPT_ACTION_TYPES,
  chatCheckinDate,
  normalizeChatActions,
  rerouteMisfiledCaptures,
  type ChatAction,
  type MisfiledCaptureNote,
  type ChatActionType,
  type LogFoodAction,
  type SetRunAction,
} from "./chatActions.js";
import {
  amendFoodIngredients,
  explicitFoodMealLabel,
  foodEntryWords,
  isObviouslySnackCapture,
  normalizeFoodCaptureParsed,
  statedMealSlot,
} from "./foodCapture.js";
import { recordBloodPressureReading } from "./domain/health/blood-pressure.js";
import { settleNewHealthRecords } from "./domain/health/record-dedupe.js";
import { pickDayVariant } from "./repo/brain/day-read-rules.js";
import { deficitGuard, noFoodNumbers } from "./repo/food-care.js";
import { allergiesWith, learnFoodCare, mayCarryCareFlag, raiseCareFlag } from "./repo/food-care-learn.js";
import { withFoodCare } from "./repo/food-care-voice.js";
import { statedProtein } from "./repo/food-care-words.js";
import { applyProposalWithAutonomy, type KeptPlanChange, keepTodaysPlanChange, revertDecision, userSetNutritionTarget } from "./domain/brain/autonomy-service.js";
import { clinicalPlanProvenance, type ClinicalPlanProvenance } from "./domain/brain/clinical-provenance.js";
// The re-ask lookup that used to live here moved beside the hand-off it guards, in
// src/domain/brain/structure-request.ts — both doors (chat and the Plan tab) have to
// resolve to the ONE standing flag, so one module owns both.
import { describeLandingDay, requestStructureRedraw } from "./domain/brain/structure-request.js";
import { hearRungAnswers } from "./domain/training/rung-answers.js";
import { setTrainingDrive } from "./domain/training/training-drive.js";
import { moveTraining } from "./domain/training/lift-move.js";
import { applyPlannedAction, foldPlannedStay, PLANNED_WHEN_ASK, saidWhen } from "./chatPlannedActivity.js";
import { answerEquipmentQuestion, recordStatedEquipment } from "./domain/training/stated-equipment.js";
import { recordRunWeekMove, recordStatedRunWeek } from "./domain/training/stated-input.js";
import { applyChatStartSession, applyChatTodaySession } from "./domain/training/chat-today-session.js";
import { addDaysISO, mondayOf } from "./lib/dates.js";
import { enqueueAgentJob } from "./agentJobs.js";
import { diagnosticErrorName, recordAsyncFailure } from "./diagnostics.js";
import { asksForFirstLiftingPlan, asksToClearLiftingDays, liftingStatementInContext, type LiftingStatement } from "./repo/lifting-words.js";
import { ambiguousFoodRemoval, removeFoodEntry, whichFoodQuestion } from "./domain/nutrition/food-removal.js";
import { rememberStatedBloodDraw } from "./repo/blood-draw.js";
import { statedBloodDraw } from "./repo/blood-draw-words.js";
import { contextEventReadsAsLabDraw } from "./repo/context-effect.js";
import { hasPlannedTraining } from "./repo/first-run.js";
import { isLifting } from "./repo/training-intent.js";
import {
  CHAT_LANE_MODEL_CLASS,
  chatLaneBindingClass,
  chatMessageWantsCurrentResearch,
  classBoundChatModel,
  classifyChatRoute,
  concreteFoodWords,
  decideChatRouting,
  resolveChatProfile,
  type ChatLane,
  type ChatRoutingDecision,
} from "./chatRouting.js";
import { log } from "./log.js";
import type { ChangeReceipt } from "./contracts/change-receipt.js";
import { brainDecisionIdFloor, brainDecisionIdsAfter, withChangeReceipts } from "./repo/change-receipt.js";
import {
  foodListAnswersCoachQuestion,
  carriesPlanApplyAffirmation,
  foodCaptureWords,
  hasExplicitGoalIntentInContext,
  hasExplicitPlanEditIntent,
  editsListedLift,
  listedPlaceOnly,
  hasExplicitPlanEditIntentInContext,
  readsAsSessionProposal,
  hasExplicitRunEditIntent,
  hasExplicitStrengthObjectiveIntent,
  hasExplicitSymptomReportIntent,
  hasExplicitSymptomResolveIntent,
  hasExplicitTodaySessionIntent,
  hasExplicitTrainingDriveIntent,
  hasExplicitTrainingDriveIntentInContext,
  carriesDriveAffirmation,
  hasExplicitNutritionTargetIntentInContext,
  hasSelfContainedPlanEditIntent,
  isFoodOnlyTurn,
  isInstantFoodCaptureDecision,
  asksToMoveTrainingInContext,
  isLeadingQuestion,
  hasExplicitStartSessionIntent,
  todaySessionGoAhead,
} from "./chat-intent.js";
import {
  chatChangeReceipts,
  recordOrNull,
  STALE_OFFER_HELD,
  reconcileChatPlanReply,
  withKeepQuestion,
  staleOfferReply,
  reconcileChatIntakeReply,
  reconcileChatRevertReply,
  reconcileChatRunReply,
  reconcileGoalIdentityReply,
  reconcileMisfiledActivityReply,
  reconcileNutritionTargetReply,
  reconcileStrengthObjectiveReply,
  reconcileTrainingDriveReply,
  reconcileTrainingStructureReply,
} from "./chat-reconcile.js";
import {
  buildChatProviderOrder,
  chatExecutionAttemptKey,
  chatTurnTimeoutMs,
  chatWebEscalationTimeoutMs,
  chatWebProviderOrder,
  chatWebTurnTimeoutMs,
  cleanCliLine,
  resolveRuntimeChatProfile,
  type RuntimeChatProfile,
} from "./chat-routing-runtime.js";

// The intent gates, reply reconcilers and provider/profile runtime now live in their own
// modules. They are re-exported here so every existing importer, route and test keeps
// resolving them from "./chatTurns.js".
export {
  foodListAnswersCoachQuestion,
  carriesPlanApplyAffirmation,
  draftsSessionPrescription,
  foodCaptureWords,
  frameFoodCaptureMessage,
  hasExplicitGoalIntent,
  hasExplicitGoalIntentInContext,
  hasExplicitPlanEditIntent,
  hasExplicitPlanEditIntentInContext,
  hasExplicitRunEditIntent,
  hasExplicitStrengthObjectiveIntent,
  hasExplicitSymptomReportIntent,
  hasExplicitSymptomResolveIntent,
  hasExplicitStartSessionIntent,
  hasExplicitTodaySessionIntent,
  hasSelfContainedPlanEditIntent,
  isFoodOnlyTurn,
  isInstantFoodCaptureDecision,
  isLeadingQuestion,
  mentionsWhen,
  readsAsSessionProposal,
  shouldCreatePhotoFoodPlaceholder,
} from "./chat-intent.js";
export {
  ACTIVITY_NOT_LOGGED_VARIANTS,
  DECISION_REVERT_FAILED_VARIANTS,
  DECISION_REVERT_NOT_AUTHORIZED_VARIANTS,
  describeRun,
  GOAL_NOT_SAVED_VARIANTS,
  PLAN_NO_CHANGE_APPENDED_VARIANTS,
  PLAN_NOT_LIVE_VARIANTS,
  PLAN_NOT_SAVED_VARIANTS,
  PLAN_SCHEDULED_LANDS_TODAY_VARIANTS,
  PLAN_SCHEDULED_NOT_LIVE_VARIANTS,
  PLAN_TODAY_SCOPED_NOT_APPLIED_VARIANTS,
  PLAN_UNTOUCHED_BY_QUESTION_VARIANTS,
  PLAN_WRITE_UNVERIFIED_VARIANTS,
  chatChangeReceipts,
  reconcileChatPlanReply,
  reconcileChatIntakeReply,
  reconcileChatRevertReply,
  reconcileChatRunReply,
  reconcileGoalIdentityReply,
  reconcileMisfiledActivityReply,
  reconcileNutritionTargetReply,
  reconcileStrengthObjectiveReply,
  reconcileTrainingDriveReply,
  reconcileTrainingStructureReply,
  RESTRUCTURE_DRAFT_VARIANTS,
  RESTRUCTURE_HELD_FOR_REVIEW_VARIANTS,
  RESTRUCTURE_NOT_SCHEDULED_VARIANTS,
  RUN_HELD_FOR_REVIEW_VARIANTS,
  RUN_NOT_LIVE_VARIANTS,
  RUN_NOT_SAVED_VARIANTS,
  STRENGTH_OBJECTIVE_NOT_SAVED_VARIANTS,
  STRENGTH_OBJECTIVE_UNVERIFIED_VARIANTS,
  TRAINING_STRUCTURE_NOT_FLAGGED_VARIANTS,
  TRAINING_STRUCTURE_UNVERIFIED_VARIANTS,
} from "./chat-reconcile.js";
export {
  buildChatProviderOrder,
  chatExecutionAttemptKey,
  chatTurnTimeoutMs,
  chatWebEscalationTimeoutMs,
  chatWebProviderOrder,
  chatWebTurnTimeoutMs,
  orderChatProvidersByAvailability,
  resolveRuntimeChatProfile,
} from "./chat-routing-runtime.js";

// Background, in-process chat-turn engine — the durable counterpart to the
// enrichment queue. A chat turn is no longer a blocking request/response: the
// API persists the user message + a `chat_turns` row and hands the id here. This
// SERIAL worker (one CLI agent at a time, like enrich.ts) drains the queue,
// runs the coaching agent, applies the safe actions, writes the assistant
// chat_messages row, and links it back — emitting live progress on an event bus
// the SSE endpoint forwards. Because the turn lives in SQLite, a follow-up queued
// while the coach is thinking, or a turn interrupted by a tab switch / reload /
// restart, survives (the PWA rebuilds the in-flight thread from listActiveChatTurns).
//
// Degrades exactly like the rest of the loop: no enabled agent → the turn fails
// with a calm note (persisted as an assistant message), nothing throws.

// ---------- progress bus ----------
// One emitter, one event name per turn ("turn:<id>"). The SSE handler subscribes
// for the turn it's streaming; the worker emits a payload on every phase change
// and on the terminal transition. Late subscribers get the current state from a
// snapshot the SSE handler reads directly (repo.getChatTurn) — the bus is purely
// for live pushes.
export type TurnEvent =
  | { type: "phase"; turn: any }
  | { type: "routing"; routing: ChatRoutingDecision }
  | LiveReplyEvent
  | { type: "done"; turn: any; message: any }
  | { type: "error"; turn: any; message: any }
  | { type: "canceled"; turn: any };

const turnBus = createProgressBus<TurnEvent>("turn");
function emit(id: number, payload: TurnEvent): void {
  turnBus.emit(id, payload);
}
export function onTurnEvent(id: number, listener: (e: TurnEvent) => void): () => void {
  return turnBus.on(id, listener);
}

// Live streaming filters keyed by turn id, so the SSE snapshot (and the poll
// fallback) can hand a reconnecting client the reply prose streamed so far. iOS
// standalone kills the EventSource on backgrounding; without this, the reconnect
// snapshot carried no partial text and the bubble came back hollow. Set while a
// turn streams, cleared when the turn goes terminal (processChatTurnInner finally).
const streamFilters = new Map<number, ReturnType<typeof createChatStreamFilter>>();
export function getTurnPartialReply(id: number): string {
  try {
    return streamFilters.get(id)?.reply() ?? "";
  } catch {
    return "";
  }
}

// ---------- serial queue ----------
// Live AbortControllers keyed by turn id, so a Stop can SIGKILL the running CLI.
// processChatTurn releases its own controller in a finally; the runner backstop
// below only records a failure that escaped processChatTurn's own handling.
const controllers = new Map<number, AbortController>();

const runner = createSerialRunner(processChatTurn, (id, e) => {
  // A failing turn must never break the loop. processChatTurn already persists its
  // own failure; this is the last-resort backstop.
  try {
    const cur = repo.getChatTurn(id) as any;
    if (cur && (cur.status === "queued" || cur.status === "running")) {
      const assistant = repo.addChatMessage("assistant", "Something went wrong while finishing that turn.", null, {
        error: true,
      });
      const failed = repo.failChatTurn(id, e?.message ?? String(e), (assistant as any).id);
      emit(id, { type: "error", turn: failed, message: assistant });
    }
  } catch {
    /* ignore */
  }
  recordAsyncFailure("chat_turns", "runner_backstop", e);
  log.error(`[chat] turn#${id} failed (${diagnosticErrorName(e)})`);
});

export function enqueueChatTurn(id: number): void {
  runner.enqueue(id);
}

// The meal label for an instant capture: a label the athlete wrote wins; otherwise the
// OBSERVED hour names it through the one set of meal windows (repo/shared.ts
// mealLabelForTime) — breakfast 05–11, lunch 11–15, dinner 17–22, and a snack anywhere
// else. So a log at 00:28 is a late-night snack, never "breakfast", and 22:30 is a snack
// rather than a stretched dinner. Time → label only: no time is ever stored from this.
export function inferCaptureMeal(message: string | null | undefined, hour = nowContext().hour): string {
  const text = String(message ?? "");
  const explicit = statedMealSlot(text) ?? explicitFoodMealLabel(text);
  if (explicit) return explicit;
  if (isObviouslySnackCapture(text)) return "snack";
  const h = Math.trunc(Number(hour));
  const label = Number.isFinite(h) ? mealLabelForTime(`${String(((h % 24) + 24) % 24).padStart(2, "0")}:00`) : null;
  return label ?? "meal";
}

// The instant capture's receipt. It promises a background estimate ONLY when one will
// actually run (the note is queued AND enrichment is on with a usable agent); otherwise
// it says what was kept — the athlete's own items — and that the numbers stay blank.
export function instantCaptureReply(meal: string, photo: boolean, note: any): string {
  const queued = String(note?.enrichment_status ?? "") === "pending";
  const availability = repo.backgroundEstimateAvailability();
  if (queued && availability.ok) {
    return photo
      ? `Logged your ${meal}. I’ll refine the photo estimate in the background.`
      : `Logged your ${meal}. I’ll fill in the nutrition details in the background.`;
  }
  const why =
    !availability.ok && availability.reason === "no_agent"
      ? "No agent is available to estimate it right now"
      : "Nutrition estimates are switched off in Settings";
  if (photo) return `Logged your ${meal} with the photo. ${why}, so its numbers stay blank until you add them.`;
  const rows = Array.isArray(note?.parsed?.ingredients) ? note.parsed.ingredients.length : 0;
  const items = rows > 1 ? ` as ${rows} items` : "";
  return `Logged your ${meal}${items}, in your words. ${why}, so the numbers stay blank until you add them.`;
}

// A meal list reads as the answer to the coach's question only inside one burst of talk
// (foodListAnswersCoachQuestion).
/** When a stored message was sent; now, for one with no row to read. */
function chatMessageStamp(id: unknown): unknown {
  const row = Number.isSafeInteger(Number(id)) && Number(id) > 0 ? (repo.getChatMessage(Number(id)) as any) : null;
  return row ? row.created_at : new Date();
}

function answersCoachQuestion(turn: any): boolean {
  const userMessageId = Number(turn?.user_message_id);
  if (!Number.isSafeInteger(userMessageId) || userMessageId <= 0) return false;
  const prior = repo.listChatMessagesBefore(userMessageId, 1)[0] as any;
  if (prior?.role !== "assistant" || !foodListAnswersCoachQuestion(turn.message, prior.content)) return false;
  // An unreadable stamp keeps the conservative reading: the agent sees the question.
  return withinChatBurst(prior.created_at, chatMessageStamp(userMessageId)) ?? true;
}

// The receipt lane: write the food note and its receipt with no agent. Null when the turn
// is not (or no longer) an instant capture, so the caller runs the ordinary agent turn.
function turnMealId(turn: { user_message_id?: number | null }): number | null {
  if (!turn.user_message_id) return null;
  const id = Number((repo.getChatMessage(turn.user_message_id) as any)?.meta?.meal_note_id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function completeInstantFoodCapture(id: number, rawMessage?: string) {
  const turn = repo.getChatTurn(id) as any;
  if (!turn) return null;
  if (turn.assistant_message_id) {
    return {
      turn,
      message: withChangeReceipts(repo.getChatMessage(Number(turn.assistant_message_id))),
      note: null,
    };
  }
  if (!isInstantFoodCaptureDecision(turn.routing, turn.message)) return null;
  if (turnMealId(turn) || answersCoachQuestion(turn)) return null;
  const photo = turn.routing.reason_codes.includes("photo_food_default") && !!turn.image_path;
  // The food row keeps the athlete's words, never the "Log food:" framing a food
  // surface put on the turn for routing (frameFoodCaptureMessage).
  const exactText = foodCaptureWords(rawMessage ?? turn.message, !!turn.image_path);
  const meal = inferCaptureMeal(turn.message);
  const words = foodCaptureWords(turn.message, !!turn.image_path);
  // The row is named after the food, not the command ("Add one pear as snack" is a pear);
  // raw_output keeps every word they typed.
  const summary = (foodEntryWords(words).replace(/^(?:breakfast|brunch|lunch|dinner|supper|snacks?)\s*:\s*(?=\S)/i, "") || "Photo meal awaiting estimate").slice(0, 200);
  const note = repo.addChatCaptureFoodNote({
    turn_id: id,
    meal,
    raw: photo ? "" : exactText,
    // meal_inferred: the slot came from the clock/food, not the athlete's words, so a later
    // estimate may still refine it (refinedSnackMeal); an explicit label is never touched.
    parsed: explicitFoodMealLabel(turn.message) ? { summary } : { summary, meal_inferred: true },
    image_path: photo ? turn.image_path : null,
    kind: photo ? "photo" : "text",
    deferEffects: true,
  }) as any;
  const routing = (repo.getChatTurn(id) as any)?.routing ?? turn.routing;
  const result = { id: note.id, meal: note.meal, enrichment_status: note.enrichment_status ?? null };
  const meta = {
    applied: [{ type: "log_food", result }],
    drafts: [],
    routing,
    instant_capture: true,
  };
  const reply = instantCaptureReply(meal, photo, note);
  const finished = repo.finishInstantCaptureChatTurn(id, { reply, meta }) as any;
  if (finished?.turn && finished?.message) emit(id, { type: "done", turn: finished.turn, message: finished.message });
  return { ...finished, note };
}

function deferBusyChatTurn(id: number, retryMs: number): boolean {
  if (!noteAgentBusyDeferral("chat", id).defer) return false;
  const deferred = repo.deferChatTurn(id) as any;
  if (!deferred || deferred.status !== "queued") return false;
  log.warn(`[chat] turn#${id} deferred — every agent spawn permit was busy.`);
  // The client already shows a queued turn as "Queued"; the turn and its bubble stay.
  emit(id, { type: "phase", turn: deferred });
  setTimeout(() => enqueueChatTurn(id), retryMs).unref?.();
  return true;
}

async function processChatTurn(id: number): Promise<void> {
  await runQueuedChatTurn(id);
}

/**
 * Run one queued turn to completion — the serial worker's body. Exported with the same
 * execution seam runChatCompletion takes (`deps`), so an offline test can drive a whole
 * turn (prompt → reply → actions → the stored assistant message and its meta) with a
 * fake runner and no CLI.
 */
export async function runQueuedChatTurn(id: number, deps: ChatCompletionDeps = {}): Promise<void> {
  const turn = repo.getChatTurn(id) as any;
  if (!turn || turn.status !== "queued") return; // canceled while queued, or already handled
  // Re-establish the device timezone captured at enqueue — the worker drains
  // AFTER the request returned, so X-Cairn-TZ is no longer in scope. With it,
  // "now", the chat-history time labels, and any day-keyed log this turn writes
  // (log_food / log_activity) all frame in the athlete's actual zone.
  await runWithTimeZone(turn.tz ?? repo.recordedClientTimeZone(), () => processChatTurnInner(id, turn, deps));
}

async function processChatTurnInner(id: number, turn: any, deps: ChatCompletionDeps = {}): Promise<void> {
  // What they just said about pregnancy, their kidneys, an allergy or a protein number holds
  // before anything below reads a target (food-care-learn.ts).
  const said = repo.listChatMessagesBefore(turn.user_message_id ?? Number.MAX_SAFE_INTEGER, 1)[0] as any;
  const before = serverMark();
  const kept = learnFoodCare(turn.message, { own: "chat", reply_to: said?.role === "assistant" ? said.content : null });
  const bloodDraw = rememberBloodDraw(turn.message);
  // A receipt the lane declines (completeInstantFoodCapture -> null) runs as an ordinary turn.
  if (isInstantFoodCaptureDecision(turn.routing, turn.message) && completeInstantFoodCapture(id, turn.message ?? "")) {
    return;
  }
  repo.markChatTurnRunning(id);
  emit(id, { type: "phase", turn: repo.getChatTurn(id) });

  // Build history from only what PRECEDED this turn's user message, so a follow-up
  // queued earlier in this same drain can't leak forward into an earlier turn's
  // prompt. buildChatPrompt slots turn.message into its own ATHLETE'S MESSAGE line.
  const beforeId = turn.user_message_id ?? Number.MAX_SAFE_INTEGER;
  // Each message carries a short relative time label ("8:12 AM", "yesterday 9:40 PM") so
  // the agent can tell a stale thread from a fresh one, and the window is budgeted, so a
  // thread that stays open for years costs what a new one does (src/chatWindow.ts).
  const history = chatHistoryWindow(
    repo.listChatWindowRows(beforeId, CHAT_HISTORY_SCAN_ROWS),
    chatMessageStamp(turn.user_message_id)
  );
  const controller = new AbortController();
  controllers.set(id, controller);

  try {
    const {
      agent,
      raw,
      attempts,
      datedWeek: turnWeek,
      reads,
      promptBytes,
      web,
    } = await runChatCompletion(id, turn, history, controller.signal, deps);
    clearAgentBusyDeferrals("chat", id);
    // Whether this turn looked anything up, and how — counts and tool names only.
    if (reads) log.info(chatReadLogLine(id, reads, promptBytes ?? null));
    const { reply: replyText, actions: returnedActions } = parseChatReply(raw);
    const mealId = turnMealId(turn);
    const actions = mealId ? returnedActions.filter(a => a.type !== "log_food" && (a.type !== "update_food_note" || Number(a.id) === mealId)) : returnedActions;
    // Clearing a hold is a claim that the provider ANSWERED, so it waits for the
    // reply to actually come out of the raw output. A run that returned only a
    // limit banner never gets here (it classifies as a failure), and a run whose
    // output carried no reply at all is not evidence of health either.
    if (replyText) clearChatAvailability(agent);
    const proposedReply = replyText || "(no reply)";

    repo.setChatTurnPhase(id, "applying");
    emit(id, { type: "phase", turn: repo.getChatTurn(id) });

    // A photo attached this turn becomes a food note WITH its image_path set — the
    // entry saves instantly, then a background VISION enrichment estimates the
    // plate's macros and upgrades it in place (the food-note poll/upgrade the PWA
    // already runs). This is the dedicated photo→macros capture path, decoupled
    // from whether the *chat* agent is itself vision-capable / streamed the reply.
    // When the chat agent DID see the photo and produced a log_food estimate, we
    // seed that note with it (so the instant entry already carries a first pass)
    // and skip the normal log_food application so the photo never double-logs.
    const photoFood = turn.image_path && !mealId ? logPhotoFood(actions, turn) : null;

    // The ledger as it stood before this turn wrote anything: applyChatActions is
    // synchronous, so every decision row written between here and its return is this
    // turn's own — the source of the reply's structured receipts.
    const ledgerFloor = brainDecisionIdFloor();
    const {
      applied,
      drafts,
      labConfirms,
      refusedReverts,
      droppedGoalFields,
      appliedGoalPatch,
      explicitPlanEdit,
      misfiledCaptures,
      rungs,
    } = applyChatActions(
      { actions },
      {
        agent,
        // message, imagePath, userMessageId: the inputs the prompt's gates were read from.
        ...chatTurnGateInputs(turn),
        skipLogFood: !!photoFood,
        turnId: id,
        ...(turnWeek !== undefined ? { datedWeek: turnWeek } : {}),
      }
    );
    if (photoFood) applied.unshift({ type: "log_food", result: photoFood });
    const recovered = photoFood ? null : recoverUnloggedFood(turn, actions, proposedReply);
    if (recovered) applied.unshift({ type: "log_food", result: recovered });
    if (bloodDraw) applied.unshift({ type: "add_context_event", result: bloodDraw });
    // What LANDED this turn, as data (chat-reconcile.ts chatChangeReceipts): read off the
    // ledger, so a refused or failed part never earns one.
    const receipts = (() => {
      try {
        return chatChangeReceipts(applied, brainDecisionIdsAfter(ledgerFloor));
      } catch (err) {
        recordAsyncFailure("chat_turns", "change_receipts", err);
        return [];
      }
    })();
    // The SAME reading the apply path used. Reconciling on a second, per-message-only
    // reading is how a go-ahead that really did authorize a change still read as a
    // question to the receipt.
    const planReply = reconcileChatPlanReply(proposedReply, turn.message, applied, drafts, explicitPlanEdit, kept.length > 0);
    const runReply = reconcileChatRunReply(planReply, turn.message, applied);
    const driveReply = reconcileTrainingDriveReply(runReply, applied);
    const targetReply = reconcileNutritionTargetReply(driveReply, applied);
    const objectiveReply = reconcileStrengthGoalChangeReply(
      reconcileStrengthObjectiveReply(targetReply, turn.message, applied),
      applied
    );
    const goalReply = reconcileGoalIdentityReply(objectiveReply, droppedGoalFields, appliedGoalPatch);
    const structureReply = reconcileTrainingStructureReply(goalReply, applied);
    const activityReply = reconcileMisfiledActivityReply(structureReply, misfiledCaptures, applied);
    const intakeReply = reconcileChatIntakeReply(activityReply, applied);
    const reconciledReply = reconcileChatRevertReply(intakeReply, applied, refusedReverts, proposedReply);
    // Last word: any state-change claim the reconcilers above do not own is held to what
    // actually landed, and a stated day total to the server's figure (chatGrounding.ts).
    const grounded = groundReply({
      reply: reconciledReply,
      applied,
      ctx: {
        message: turn.message,
        coachSaid: said?.role === "assistant" ? said.content : null,
        proposedReply,
        drafts,
        droppedGoalFields,
        appliedGoalPatch,
        ...(turnWeek !== undefined ? { week: turnWeek } : {}),
        web: web?.mode ?? "off",
        ownRaces: chatTurnOwnRaces(),
        factKept: kept.length > 0,
        before,
        rungsAsked: rungs.asked,
        rungsRefused: rungs.refused.length > 0,
        earlier: appliedJustBefore(turn.user_message_id, turn.message),
      },
    });
    if (grounded.notes.length) {
      const kinds = grounded.notes.map((n) => (n.kind === "claim" ? n.class : n.kind));
      log.info(`[chat] turn#${id} grounded: ${kinds.join(", ")}`);
    }
    const late = answerLateYes(turn, proposedReply, grounded.reply, applied);
    const { reply, sent: foodCareSent } = withFoodCare(withKeepQuestion(late.reply, applied), turn.message);
    const failedAttempts = attempts.filter((a) => !a.ok);
    const meta: {
      applied: typeof applied;
      drafts: unknown[];
      lab_confirms?: typeof labConfirms;
      agent_attempts?: ChatAgentAttempt[];
      clinical_lineage?: ClinicalConversationLineage;
      routing?: ChatRoutingDecision;
      receipts?: ChangeReceipt[];
      reads?: ChatReadTelemetry;
      prompt_bytes?: number;
      web?: ChatWebOutcome;
      restates?: number;
    } = {
      applied,
      drafts: drafts.map(proposalMeta),
    };
    if (reads) meta.reads = reads;
    // Whether the reply was written from a web search (or should have been): enums only.
    if (web && web.mode !== "off") meta.web = web;
    if (promptBytes) meta.prompt_bytes = promptBytes;
    if (receipts.length) meta.receipts = receipts;
    if (late.restates) meta.restates = late.restates;
    const finalRouting = repo.getChatTurnRouting(id);
    if (finalRouting) meta.routing = finalRouting;
    // A substantial pasted lab awaits one-tap confirmation before it writes to Health.
    if (labConfirms.length) meta.lab_confirms = labConfirms;
    if (failedAttempts.length) meta.agent_attempts = attempts;
    const directTurnClinical = clinicalPlanProvenance({
      message: turn.message,
      action: {},
      imagePath: turn.image_path,
      imageAloneIsClinical: false,
    });
    const clinicalLineage = clinicalLineageForTurn(applied, id, directTurnClinical);
    if (clinicalLineage) meta.clinical_lineage = clinicalLineage;
    const assistant = withChangeReceipts(repo.addChatMessage("assistant", reply, agent, meta));
    foodCareSent();
    const finished = repo.finishChatTurn(id, {
      reply,
      chosen_agent: agent,
      assistant_message_id: (assistant as any).id,
      meta,
    });
    emit(id, { type: "done", turn: finished, message: assistant });
  } catch (e: any) {
    // Canceled mid-run: cancelTurn already flipped status + emitted the event.
    const cur = repo.getChatTurn(id) as any;
    if (cur?.status === "canceled" || controller.signal.aborted) return;
    // No spawn permit is the host's congestion, not this turn's failure: it goes back in
    // line (nothing was applied — actions run only after a reply) and runs when a permit
    // frees, a bounded number of times before it says it could not start.
    if (isAgentBusyError(e) && deferBusyChatTurn(id, deps.busyRetryMs ?? AGENT_BUSY_RETRY_MS)) return;
    clearAgentBusyDeferrals("chat", id);
    const failure = chatFailureReply(e);
    const assistant = repo.addChatMessage("assistant", failure.content, failure.agent, failure.meta);
    const failed = repo.failChatTurn(id, failure.error, (assistant as any).id);
    recordAsyncFailure("chat_turns", "completion", e);
    emit(id, { type: "error", turn: failed, message: assistant });
  } finally {
    controllers.delete(id);
    streamFilters.delete(id);
  }
}

// The reply says the food is logged and no food action came with it. When the athlete's
// message is one the receipt lane would have filed with no agent at all (a plain, unambiguous
// food log), the food is filed the same way, so the sentence is true. Anything less plain is
// left unlogged and groundReply says so.
function recoverUnloggedFood(turn: any, actions: ChatAction[], reply: string): { id: number; [key: string]: unknown } | null {
  if (turn.image_path || turnMealId(turn) || turn.capture_food_note_id) return null;
  if (actions.some((a) => a.type === "log_food" || a.type === "update_food_note")) return null;
  if (/\balready\b/i.test(reply) || !replyClaimsFoodLogged(reply, turn.message)) return null;
  const routing = classifyChatRoute({
    message: turn.message,
    recent_food_capture: true,
    recent_food_meals: repo.recentFoodMeals(),
  });
  if (!isInstantFoodCaptureDecision(routing, turn.message)) return null;
  try {
    const text = foodCaptureWords(turn.message);
    const summary = foodEntryWords(text).slice(0, 200);
    const note = repo.addChatCaptureFoodNote({
      turn_id: Number(turn.id),
      meal: inferCaptureMeal(turn.message),
      raw: text,
      parsed: explicitFoodMealLabel(turn.message) ? { summary } : { summary, meal_inferred: true },
      image_path: null,
      kind: "text",
    }) as any;
    return note && typeof note.id === "number" ? note : null;
  } catch (err) {
    recordAsyncFailure("chat_turns", "food_recovery", err);
    return null;
  }
}

// "I had blood drawn today" is remembered from their own words, before the reply is written,
// so the prompt can say so and the checkup reads stop offering that draw.
/**
 * What the last few replies applied, so "did you move it?" is answered from the turn that
 * did. Asked outright, that holds however long ago it was; otherwise only this burst's.
 */
function appliedJustBefore(userMessageId: unknown, message: unknown): Array<{ type: string; result?: unknown; error?: string }> {
  try {
    const beforeId = Number(userMessageId) || Number.MAX_SAFE_INTEGER;
    const rows = repo.listChatMessagesBefore(beforeId, 8) as any[];
    return (asksIfDone(message) ? rows : chatBurstBefore(rows, chatMessageStamp(userMessageId))).flatMap((m: any) => (m?.role === "assistant" && Array.isArray(m?.meta?.applied) ? m.meta.applied : [])
    );
  } catch {
    return [];
  }
}

function rememberBloodDraw(message: unknown): any | null {
  try {
    return rememberStatedBloodDraw(message);
  } catch (err) {
    recordAsyncFailure("chat_turns", "blood_draw", err);
    return null;
  }
}

// "Did you log that pear?" is answered from the log. A model that logs it again to be safe
// would double the day, so the entry that is already there stands in for the new one.
const ASKS_WHETHER_LOGGED_RE =
  /^(?:(?:so|and|wait|hey|sorry)[\s,]+)*(?:did|have|has|is|was|are|were)\b[^?]*\b(?:log(?:ged)?|sav(?:e|ed)|add(?:ed)?|record(?:ed)?|track(?:ed)?)\b/i;

function alreadyLoggedToday(message: string, parsed: Record<string, unknown>, date: unknown): any | null {
  if (!ASKS_WHETHER_LOGGED_RE.test(message.trim())) return null;
  const items = Array.isArray(parsed.ingredients) ? parsed.ingredients.map((row: any) => String(row?.item ?? "")) : [];
  const foods = (items.length ? items : [String(parsed.summary ?? "")])
    .map((item) => item.toLowerCase().match(/[a-z]{4,}/g) ?? [])
    .filter((words) => words.length);
  if (!foods.length) return null;
  const day = typeof date === "string" && date ? date : localDateISO();
  return (
    (repo.listFoodNotes(40) as any[]).find((note) => {
      if (note.date !== day) return false;
      const text = `${note.raw_output ?? ""} ${JSON.stringify(note.parsed ?? {})}`.toLowerCase();
      return foods.every((words) => words.some((word) => text.includes(word.replace(/s$/, ""))));
    }) ?? null
  );
}

// Create a food note for a photo turn, with image_path set, and enqueue the
// background VISION enrichment that estimates the plate's macros. The note saves
// INSTANTLY (the PWA shows it at once); the enrichment refines it in place. When
// the chat agent itself saw the photo and produced a log_food action, its estimate
// seeds the note's parsed blob so the instant entry already carries a first pass
// (the vision enrichment then confirms/refines and stamps from_photo). Returns the
// created note, or null if nothing was created (no image_path on the turn).
//
// Lazy import of enrich.js mirrors repo.addFoodNote: enrich.ts imports chatTurns
// is not a cycle today, but the lazy import keeps the queue trigger uniform with
// the rest of the loop and side-steps any future ordering surprise.
function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

// Three-state passthrough for a field where "say nothing" and "say it is nothing"
// are different instructions: undefined leaves a stored value alone, an explicit
// null unstates it, and a string sets it. stringOrUndefined would flatten the
// middle case into the first and silently drop the correction.
function stringOrNullOrUndefined(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function memoryKind(value: unknown): MemoryKind | undefined {
  return typeof value === "string" && value.trim() ? (value as MemoryKind) : undefined;
}

function proposalMeta(draft: unknown): { id: unknown; kind: "restructure" | "plan_update"; summary: unknown } {
  const row = recordOrNull(draft) ?? {};
  const parsed = recordOrNull(row.parsed);
  return {
    id: row.id,
    kind: parsed && Array.isArray(parsed.days) ? "restructure" : "plan_update",
    summary: parsed?.summary,
  };
}

// The clinical detector moved to ./domain/brain/clinical-provenance.ts so the what-if
// "do it" path shares it; re-exported here so every existing importer is unchanged.
export { clinicalPlanProvenance, type ClinicalPlanProvenance };

export type ClinicalConversationLineage = {
  server_owned: true;
  source: "chat_clinical_lineage";
  turn_id: number;
  proposal_id: number | null;
  decision_id: number | null;
  provenance: ClinicalPlanProvenance;
};

export function clinicalLineageForTurn(
  applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>,
  turnId: number,
  directTurnClinical: ClinicalPlanProvenance | null = null
): ClinicalConversationLineage | null {
  for (let index = applied.length - 1; index >= 0; index--) {
    const result = recordOrNull(applied[index]?.result);
    const decision = recordOrNull(result?.decision);
    const context = recordOrNull(decision?.context);
    const provenance = recordOrNull(context?.clinical_provenance) as ClinicalPlanProvenance | null;
    const proposalId = Number(result?.proposal_id);
    const decisionId = Number(decision?.id);
    if (
      result?.tier === "clinician" &&
      result?.review_required === true &&
      provenance?.server_owned === true &&
      Number.isInteger(proposalId) &&
      proposalId > 0 &&
      Number.isInteger(decisionId) &&
      decisionId > 0
    ) {
      return {
        server_owned: true,
        source: "chat_clinical_lineage",
        turn_id: turnId,
        proposal_id: proposalId,
        decision_id: decisionId,
        provenance,
      };
    }
  }
  if (!directTurnClinical) return null;
  return {
    server_owned: true,
    source: "chat_clinical_lineage",
    turn_id: turnId,
    proposal_id: null,
    decision_id: null,
    provenance: directTurnClinical,
  };
}

const CLINICAL_LINEAGE_MAX_AGE_MS = 45 * 60_000;
const CLINICAL_LINEAGE_REFERENCE_RE =
  /\b(?:yes|yeah|yep|ok(?:ay)?|sure|sounds good|go ahead|proceed|do it|please do|the (?:change|exercise|movement|variation)|as discussed|you (?:mentioned|suggested|recommended)|we discussed|same (?:change|exercise|movement|variation))\b|\b(?:that|this|those|these)\s+(?:change|exercise|movement|variation|one|plan)\b|\b(?:apply|make|add|change|adjust|use)\s+(?:that|this|it)\b/i;
const CLINICAL_LINEAGE_TOPIC_CHANGE_RE =
  /\b(?:different|new|unrelated) topic\b|\b(?:separately|moving on|change of subject|unrelated to (?:that|this|the (?:mri|scan|injury|rehab)))\b/i;
const INDEPENDENT_TRAINING_SUBJECT_RE =
  /\b(?:bench(?: press)?|squat|deadlift|press|row|pull[- ]?up|run|ride|cycle|cardio|workout|session|sets?|reps?|load|weight)\b/i;
const INDEPENDENT_TRAINING_SIGNAL_RE =
  /\b(?:felt|feels?|was|were|seems?|hit|completed|finished|managed|performed)\b.{0,50}\b(?:easy|easier|hard|harder|crisp|smooth|heavy|light|pain[- ]?free|reps?|sets?|rir|rpe)\b|\b(?:increase|decrease|progress|bump|reduce|add|remove|swap|replace)\b.{0,50}\b(?:load|weight|sets?|reps?|exercise|movement)\b|\b(?:\d+(?:\.\d+)?\s*(?:sets?|reps?)|rir\s*\d+|rpe\s*\d+)\b/i;
const INDEPENDENT_PLAN_REQUEST_RE =
  /\b(?:increase|decrease|bump|reduce|raise|lower|progress|set)\b.{0,60}\b(?:bench(?: press)?|squat|deadlift|press|row|pull[- ]?up|run|ride|load|weight|sets?|reps?)\b/i;

// A plan action immediately after clinical context inherits by default. Break the
// lineage only when the athlete clearly opens a different topic/request, or gives
// a self-contained new performance signal. Anaphoric language ("that exercise",
// "do it") always wins because it explicitly links back to the prior turn.
function explicitlyBreaksClinicalLineage(message: string): boolean {
  if (CLINICAL_LINEAGE_REFERENCE_RE.test(message)) return false;
  if (CLINICAL_LINEAGE_TOPIC_CHANGE_RE.test(message)) return true;
  if (INDEPENDENT_TRAINING_SUBJECT_RE.test(message) && INDEPENDENT_TRAINING_SIGNAL_RE.test(message)) return true;
  return INDEPENDENT_PLAN_REQUEST_RE.test(message);
}

function inheritedClinicalLineage(input: {
  turnId?: number | null;
  userMessageId?: number | null;
  message?: string | null;
}): ClinicalPlanProvenance | null {
  const turnId = Number(input.turnId);
  const userMessageId = Number(input.userMessageId);
  const message = String(input.message ?? "").trim();
  if (
    !Number.isInteger(turnId) ||
    turnId <= 0 ||
    !Number.isInteger(userMessageId) ||
    userMessageId <= 0 ||
    explicitlyBreaksClinicalLineage(message)
  )
    return null;

  const row = db
    .prepare(
      `SELECT prior.id, prior.status, prior.finished_at, prior.meta,
              prior.assistant_message_id, prior_assistant.archived_at AS assistant_archived_at
         FROM chat_turns prior
         LEFT JOIN chat_messages prior_assistant
           ON prior_assistant.id = prior.assistant_message_id
         JOIN chat_messages current_user
           ON current_user.id = ?
          AND current_user.archived_at IS NULL
        WHERE prior.id < ?
        ORDER BY prior.id DESC LIMIT 1`
    )
    .get(userMessageId, turnId) as any;
  const finishedAt = parseDbTime(row?.finished_at)?.getTime() ?? Number.NaN;
  if (
    !row ||
    row.status !== "done" ||
    row.assistant_message_id == null ||
    row.assistant_archived_at != null ||
    !Number.isFinite(finishedAt) ||
    Date.now() - finishedAt > CLINICAL_LINEAGE_MAX_AGE_MS
  )
    return null;

  let meta: any = null;
  try {
    meta = row.meta ? JSON.parse(row.meta) : null;
  } catch {
    return null;
  }
  const lineage = recordOrNull(meta?.clinical_lineage);
  const provenance = recordOrNull(lineage?.provenance) as ClinicalPlanProvenance | null;
  if (
    lineage?.server_owned !== true ||
    lineage?.source !== "chat_clinical_lineage" ||
    Number(lineage.turn_id) !== Number(row.id) ||
    provenance?.server_owned !== true
  )
    return null;

  const proposalId = lineage.proposal_id == null ? null : Number(lineage.proposal_id);
  const decisionId = lineage.decision_id == null ? null : Number(lineage.decision_id);
  if ((proposalId == null) !== (decisionId == null)) return null;
  if (proposalId != null && decisionId != null) {
    const proposal = repo.getProposal(proposalId) as any;
    const decision = repo.getBrainDecision(decisionId) as any;
    if (
      proposal?.status !== "draft" ||
      decision?.status !== "review" ||
      decision?.autonomy_tier !== "clinician" ||
      decision?.source_ref_type !== "plan_proposal" ||
      String(decision?.source_ref_key ?? "") !== String(proposalId)
    )
      return null;
  }

  return {
    server_owned: true,
    source: "chat_clinical_lineage",
    detected_from: ["conversation_lineage"],
    signals: Array.isArray(provenance.signals) ? provenance.signals.slice(0, 20).map(String) : [],
    study_reference_paths: Array.isArray(provenance.study_reference_paths)
      ? provenance.study_reference_paths.slice(0, 20).map(String)
      : [],
    attached_image: provenance.attached_image === true,
    lineage: { turn_id: Number(row.id), proposal_id: proposalId, decision_id: decisionId },
  };
}

const GOAL_IDENTITY_FIELDS = new Set([
  "goal_weight_lb",
  "goal_bodyfat_pct",
  "goal_date",
  "goal_mode",
  "primary_discipline",
  "endurance_sport",
  "endurance_goal",
  "training_intent",
]);

// The athlete's own recent, still-live messages of this burst — the negotiation window above.
// Current message excluded (it is the one being judged).
const GOAL_CONTEXT_LOOKBACK_MESSAGES = 8;
// Only the immediately preceding coach message matters for a go-ahead, but the live
// log interleaves roles, so read a few rows to be sure of finding it.
const PRIOR_ASSISTANT_LOOKBACK_MESSAGES = 6;
function recentAthleteStatements(excludeMessageId?: number | null): string[] {
  try {
    const rows = repo.listChatMessages(GOAL_CONTEXT_LOOKBACK_MESSAGES * 3) as any[];
    const current = excludeMessageId == null ? Number.MAX_SAFE_INTEGER : Number(excludeMessageId);
    const before = chatBurstBefore(rows.filter((r) => Number(r?.id) < current), chatMessageStamp(excludeMessageId));
    return [...before, ...rows.filter((r) => Number(r?.id) > current)]
      .filter(
        (r) => r?.role === "user" && (excludeMessageId == null || Number(r.id) !== Number(excludeMessageId))
      )
      .slice(-GOAL_CONTEXT_LOOKBACK_MESSAGES)
      .map((r) => String(r.content ?? ""));
  } catch {
    return [];
  }
}

// The coach's immediately preceding message in this BURST of the live thread, and whether that same
// turn stored a plan draft. Both are SERVER records, which is the whole point: what
// turns a bare "ok" into an instruction is the shape of what the athlete is agreeing
// to, never the model's own claim about it. An offer from before the burst is context the
// coach can still see, not something a "yes" now agrees to: the reply asks again.
// Read only when the message needs it.
interface PriorCoachMessage {
  message: string;
  drafted: boolean;
  /** This message put an older offer to them again (its meta.restates), so a plain yes takes it up. */
  restated?: boolean;
  /** The proposal behind a today-only change this message asked about keeping. */
  asksPermanent?: number;
  /** The proposal behind a swap this message made for the one day, asked about or not. */
  madeSwap?: number;
  /** This message asked which of today's swaps to keep, so a lift's name alone answers it. */
  asksWhich?: boolean;
}

function readCoachMessage(row: any): PriorCoachMessage {
  const meta = recordOrNull(row.meta);
  const drafts = Array.isArray(meta?.drafts) ? meta.drafts : [];
  const applied = Array.isArray(meta?.applied) ? meta.applied : [];
  const read: PriorCoachMessage = {
    message: String(row.content ?? ""),
    drafted:
      drafts.length > 0 ||
      applied.some(
        (entry: unknown) =>
          String(recordOrNull(entry)?.type ?? "") === "plan_update" &&
          Number(recordOrNull(recordOrNull(entry)?.result)?.proposal_id) > 0
      ),
  };
  // A yes is an answer only while the server's question is the last one the message asks.
  const asks = endsOnKeepQuestion(read.message ?? "");
  for (const entry of applied) {
    const result = recordOrNull(recordOrNull(entry)?.result);
    const proposalId = Number(result?.proposal_id);
    if (result?.keep_which) read.asksWhich = true;
    if (!result || !(proposalId > 0)) continue;
    if (asks && result.asks_permanent === true) read.asksPermanent = proposalId;
    if (result.persisted === true && swappedForOneDay(result)) read.madeSwap = proposalId;
  }
  const restates = Number(meta?.restates);
  const original = Number.isSafeInteger(restates) && restates > 0 && restates < Number(row.id) ? (repo.getChatMessage(restates) as any) : null;
  if (!original) return read;
  // What was offered is what the older message said, whatever short form restated it.
  const { restates: _, ...originalMeta } = recordOrNull(original.meta) ?? {};
  const older = readCoachMessage({ ...original, meta: originalMeta });
  return {
    message: `${read.message}\n\n${older.message}`,
    drafted: read.drafted || older.drafted,
    restated: true,
    ...(older.madeSwap ? { madeSwap: older.madeSwap } : {}),
    ...(older.asksPermanent && endsOnKeepQuestion(read.message ?? "") ? { asksPermanent: older.asksPermanent } : {}),
  };
}

function priorAssistantContext(excludeMessageId?: number | null): PriorCoachMessage {
  try {
    const before = excludeMessageId == null ? Number.MAX_SAFE_INTEGER : Number(excludeMessageId);
    const rows = chatBurstBefore(
      repo.listChatMessagesBefore(before, PRIOR_ASSISTANT_LOOKBACK_MESSAGES) as any[],
      chatMessageStamp(excludeMessageId)
    );
    for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index];
      if (row?.role !== "assistant") continue;
      return readCoachMessage(row);
    }
  } catch {
    /* an unreadable history is simply no context, never an authorization */
  }
  return { message: "", drafted: false };
}

/** The coach's messages of this stretch of talk, oldest first, each with the swaps it landed. */
function coachTalkBefore(excludeMessageId?: number | null): CoachMessage[] {
  try {
    const before = excludeMessageId == null ? Number.MAX_SAFE_INTEGER : Number(excludeMessageId);
    const rows = repo.listChatMessagesBefore(before, CHAT_HISTORY_SCAN_ROWS) as any[];
    return chatBurstBefore(rows, chatMessageStamp(excludeMessageId))
      .filter((row) => row?.role === "assistant")
      .map((row) => ({
        text: String(row.content ?? ""),
        swaps: (Array.isArray(row.meta?.applied) ? row.meta.applied : [])
          .filter((entry: any) => entry?.type === "plan_update" && entry.result?.persisted === true)
          .flatMap((entry: any) => (Array.isArray(entry.result.applied) ? entry.result.applied : []))
          .filter((row: any) => row?.action === "swapped" && row.from && row.exercise)
          .map((row: any) => ({ from: String(row.from), to: String(row.exercise) })),
      }));
  } catch {
    return [];
  }
}

/** Is every plan change the model answered with a swap of this one lift? */
function onlySwaps(parsed: unknown, lift: string): boolean {
  const actions = Array.isArray(parsed) ? parsed : (parsed as { actions?: unknown } | null)?.actions;
  const changes = (Array.isArray(actions) ? actions : [])
    .filter((action: any) => action?.type === "plan_update")
    .flatMap((action: any) => (Array.isArray(action.changes) ? action.changes : []));
  const isLift = sameLiftAsAny([lift]);
  return changes.length > 0 && changes.every((change: any) => !!change?.swap?.to && isLift(String(change.swap.from ?? "")));
}

// A training-STRUCTURE request is the athlete asking for a different shape of
// training. Chat cannot restructure a plan, so the action only records an ask-tier
// decision for them to confirm — nothing mutates — and the gate is deliberately
// permissive: the model reads the sentence, and the one thing the server refuses is
// the reading every other training gate here already refuses, a leading question
// ("Should I train all six lifts?"), which is a conversation and not an ask.
export function flagTrainingStructureAuthorized(message: string | null | undefined): boolean {
  const text = String(message ?? "")
    .replace(/[‘’]/g, "'")
    .trim();
  if (!text) return false;
  return !isLeadingQuestion(text);
}

function decisionReferences(text: string): number[] {
  return [...text.matchAll(/\bdecision\s*(?:#\s*|id\s*)?(\d+)\b/gi)]
    .map((match) => Number(match[1]))
    .filter((id) => Number.isInteger(id) && id > 0);
}

function decisionCanReplaceCurrentPlan(decisionId: number, phrase: string): boolean {
  const decision = repo.getBrainDecision(decisionId) as any;
  if (!decision) return false;
  const kind = String(decision.kind ?? "");
  if (/\bmeal\s+plan\b/i.test(phrase)) return kind === "meal_plan";
  if (/\b(?:training|workout)\s+plan\b|\b(?:split|program)\b/i.test(phrase)) return kind === "training_structure";
  return kind === "training_structure" || kind === "meal_plan";
}

// A model-emitted revert_decision is only a proposal until the athlete's own
// message independently authorizes it. The model may select an id, but it cannot
// turn a discussion/explanation request into a veto. Keep this deliberately
// deterministic and narrower than ordinary intent classification: a direct
// command wins; hypotheticals, feature questions, and broad negative sentiment do
// not mutate state.
//
// This gate SHARES `isLeadingQuestion` with the plan/run edit gates above. It
// predates that guard and used to strip "can you " per sentence with nothing above
// it, so "Can you undo that?" — the identical politeness-question form the edit
// gates read as conversation — carried the athlete's veto. The per-sentence
// stripping still stands for the non-question form ("Can you undo that", no
// question mark), exactly as "Can you make tomorrow's run 8k" still reads as a
// command to hasExplicitRunEditIntent. `isLeadingQuestion` tests the WHOLE trimmed
// message, so a message that merely ends in a question still authorizes when it
// does not open as one ("That made it worse. Can you undo it?").
export function hasExplicitDecisionRevertIntent(
  message: string | null | undefined,
  decisionId?: number | null
): boolean {
  const text = String(message ?? "")
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return false;
  if (isLeadingQuestion(text)) return false;

  const id = Number(decisionId);
  const refs = decisionReferences(text);
  // An explicit id is authoritative. Never let the agent redirect a command
  // naming one decision onto another decision's action.
  if (Number.isInteger(id) && id > 0 && refs.length && refs.some((ref) => ref !== id)) return false;

  const sentences = text
    .split(/[.!?;]+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  for (const sentence of sentences) {
    let command = sentence.toLowerCase();
    command = command.replace(/^please\s+/, "");
    command = command.replace(/^(?:can|could|would|will)\s+you\s+/, "");
    command = command.replace(/^i\s+(?:want|need|would like|would prefer)\s+(?:you\s+)?to\s+/, "");
    command = command.replace(/^i\s+want\s+you\s+to\s+/, "");
    if (/\b(?:if|whether)\b/.test(command)) continue;

    // "Undo is available" and "revert would..." describe the feature; an
    // imperative/request beginning with the same verb is an athlete command.
    if (
      /^(?:undo|revert)\b/.test(command) &&
      !/^(?:undo|revert)\s+(?:is|means|can|would|could|should|might|sounds|seems|appears|button|option|feature)\b/.test(
        command
      )
    )
      return true;
    if (/^(?:put|roll|bring|add)\s+(?:it|this|that|(?:the|my)\s+.{1,80})\s+back\b/.test(command)) return true;

    // Cancel/stop are intentionally object-bound. "Stop" in a health or workout
    // conversation is otherwise far too broad. A pronoun is accepted only when
    // the athlete's message itself names the exact decision id.
    if (/^(?:cancel|stop)\s+(?:it)\b/.test(command) && refs.length && refs.every((ref) => ref === id)) return true;
    if (
      /^(?:cancel|stop)\s+(?:decision\s*(?:#\s*|id\s*)?\d+|(?:this|that|the)\s+(?:(?:specific|scheduled|upcoming|announced|planned|meal|training|workout)\s+){0,5}(?:change|decision|update|refresh|plan|program|split))\b/.test(
        command
      )
    )
      return true;

    const keepCurrent =
      /^(?:keep|leave)\s+(?:my|the)\s+(?:current|existing)\s+(?:meal\s+plan|training\s+plan|workout\s+plan|plan|split|program)(?:\s+(?:alone|unchanged|as\s+is))?\b/.exec(
        command
      ) ??
      /^(?:stick|stay)\s+with\s+(?:my|the)\s+(?:current|existing)\s+(?:meal\s+plan|training\s+plan|workout\s+plan|plan|split|program)\b/.exec(
        command
      ) ??
      /^(?:do\s+not|don't)\s+(?:replace|change|switch)\s+(?:my|the)\s+(?:current|existing)\s+(?:meal\s+plan|training\s+plan|workout\s+plan|plan|split|program)\b/.exec(
        command
      );
    if (keepCurrent && Number.isInteger(id) && id > 0 && decisionCanReplaceCurrentPlan(id, keepCurrent[0])) return true;
  }
  return false;
}

// "This is about TODAY." The wording the athlete uses when the change is only worth
// making while the day it was reasoned about is still the day: the named day, the part
// of it, or the fact that they are walking into the gym as they type.
const PLAN_TODAY_SCOPE_RE =
  /\b(?:today(?:['’]s)?|tonight|this\s+(?:morning|afternoon|evening)|right\s+now)\b|\b(?:heading|going|on\s+my\s+way|off)\b[^.!?]{0,40}\b(?:gym|train|training|lift|session|workout)\b|\bat\s+the\s+gym\b|\babout\s+to\s+(?:train|lift|start)\b/i;
// A named future/day target is an explicit athlete override, not an implicit "today"
// reference. Keep it authoritative even if the sentence also compares it with today
// (for example, "leave today alone; change day 3").
const PLAN_NAMED_OTHER_DAY_RE =
  /\b(?:tomorrow|later\s+this\s+week|next\s+(?:session|workout|week|push|pull|legs?|lower|upper|full(?:[- ]body)?|run|ride|cardio)|day\s*(?:number\s*)?\d+|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;

// Does this instruction belong to today and nowhere else? The ONE reading both the
// day-scoping of the changes below and the autonomy hand-off use, so a sentence can
// never be re-aimed at a day it was not read as naming.
/** The lifts Today holds: its own card when there is one, else the plan day it carries. */
function todaysLiftNames(): string[] {
  try {
    const today = localDateISO();
    const card = (repo.getActiveDailySession(today) as any)?.items;
    const items = Array.isArray(card) && card.length ? card : (repo.getPlanDay(Number(repo.selectedPlanDayForDate(today)?.day_number)) as any)?.items;
    return (Array.isArray(items) ? items : []).map((item: any) => String(item?.exercise ?? "")).filter(Boolean);
  } catch {
    return [];
  }
}

/** What a bare yes to the keep question never carries with it. */
const PLAN_CHANGE_ACTIONS: ReadonlySet<string> = new Set([
  "plan_update",
  "plan_restructure",
  "flag_training_structure",
  "move_training",
  "plan_activity",
  "change_planned_activity",
  "cancel_planned_activity",
  "set_strength_schedule",
  "set_endurance_schedule",
  "set_run",
]);
const KEPT_ONLY = "Your yes kept today's change. Say the other one again and I'll make it.";

function liftsNamedIn(changes: unknown): string[] {
  const names = (Array.isArray(changes) ? changes : []).flatMap((change: any) => [change?.exercise, change?.swap?.from, change?.swap?.to]);
  return [...new Set(names.map((name) => String(name ?? "").trim()).filter(Boolean))];
}

/** Did this plan write put one lift in for another for the day only? */
function swappedForOneDay(result: Record<string, unknown>): boolean {
  const rows = Array.isArray(result.applied) ? (result.applied as any[]) : [];
  return rows.some((row) => row?.action === "swapped" && !!row.until);
}

/**
 * The changes the keep has not already settled. The same swap again is that keep said twice; so
 * is the kept lift named with the dose it has, unless they asked for another dose beside it.
 */
function changesBesideKept(kept: PlanAdaptationRow[], changes: any[], more: string | null): any[] {
  const asksDose = /\d|\b(?:sets?|reps?|weight|heavier|lighter)\b/.test(more ?? "");
  const asksSets = doseSaid(more).sets || /\bsets?\b/.test(more ?? "");
  return changes.flatMap((change) => {
    const day = Number(change?.day_number);
    const same = kept.filter((row) => !(day > 0 && !change?.date && day !== row.day_number));
    const isKept = sameLiftAsAny(same.map((row) => row.after?.exercise ?? row.exercise));
    const to = String(change?.swap?.to ?? "");
    if (to ? isKept(to) : !asksDose && isKept(String(change?.exercise ?? ""))) return [];
    // Another load for the kept lift says nothing about its sets: today's count is not theirs.
    if (!to && !asksSets && change?.sets != null && isKept(String(change?.exercise ?? ""))) {
      const { sets: _todays, ...rest } = change;
      return [rest];
    }
    return [change];
  });
}

/** A plan change that landed and is over when today is. */
function endsToday(result: unknown): boolean {
  const { persisted, applied, added } = (recordOrNull(result) ?? {}) as Record<string, unknown>;
  const rows = [...(Array.isArray(applied) ? applied : []), ...(Array.isArray(added) ? added : [])] as any[];
  const moved = rows.filter((row) => row?.unchanged !== "same_lift");
  return persisted === true && moved.length > 0 && moved.every((row) => row?.until === localDateISO());
}

function planUpdateTargetsToday(message: string | null | undefined, explicit: boolean): boolean {
  const text = String(message ?? "").trim();
  if (!explicit || !PLAN_TODAY_SCOPE_RE.test(text)) return false;
  return !PLAN_NAMED_OTHER_DAY_RE.test(text);
}

function todayPlanUpdateChanges(message: string | null | undefined, changes: unknown[], todayScoped: boolean, listed = false): unknown[] {
  const text = String(message ?? "").trim();
  if (!todayScoped) return changes;
  // Off a list, only their own "from now on" makes it stay: the model's flag is a guess.
  if (listed && !PLAN_LASTING_WORDS_RE.test(text)) {
    changes = changes.map((change) => {
      const row = recordOrNull(change);
      if (row?.lasting !== true) return change;
      const { lasting: _guess, ...rest } = row;
      return rest;
    });
  }
  const rows = changes.filter(
    (change): change is Record<string, unknown> => !!change && typeof change === "object" && !Array.isArray(change)
  );
  if (!rows.length || rows.length !== changes.length) return changes;
  // A change addressed by date was already resolved against the dated week; the date
  // is the athlete's day, and the today-scope reading never re-aims it.
  if (rows.some((change) => typeof change.date === "string")) return changes;
  const namedDays = new Set(rows.map((change) => Number(change.day_number)).filter((day) => Number.isFinite(day)));
  // Multi-day actions are structural work. Do not silently collapse them onto one
  // session just because the prose happened to mention today.
  if (namedDays.size > 1) return changes;
  const today = localDateISO();
  // A day the calendar leaves free has no plan day of its own: the change keeps the day it
  // named, and still ends today.
  const todaysDay = repo.selectedPlanDayForDate(today)?.day_number ?? null;
  // Today's words make it today's change: it ends today, exactly as a change dated
  // today does (normalizePlanChangeDates), and the plan is itself again tomorrow. Only
  // their own "from now on" (or a change already scoped) keeps it open.
  const lasting = PLAN_LASTING_WORDS_RE.test(text);
  return rows.map((change) => {
    const scoped = change.lasting === true || lasting || (typeof change.until === "string" && change.until !== "");
    return { ...change, ...(todaysDay == null ? {} : { day_number: todaysDay }), ...(scoped ? {} : { until: today }) };
  });
}

// The athlete's own words for a standing change: the one thing that keeps a change
// they scoped to today open past today.
const PLAN_LASTING_WORDS_RE =
  /\b(?:from\s+now\s+on|going\s+forward|moving\s+forward|every\s+(?:time|week|session)|each\s+(?:time|week)|permanent(?:ly)?|for\s+good|always|lasting|from\s+here\s+on)\b/i;

// ── plan_update addressed by date ────────────────────────────────────────────
// The plan's day_numbers are the ring's order, not weekdays: the week deals the ring
// from the last LOGGED session, so "Day 2 Lower" can land on any weekday. A model that
// guessed a weekday's day_number edited the wrong session (2026-10-19: the Tuesday edit
// landed on Friday's Lower). So a change may carry `date`, and the SERVER says which
// plan day that date holds — the same dated week chat was shown (dated-week.ts). The
// date wins over a model-supplied day_number; the disagreement is kept on the outcome.
export type PlanChangeDateSkipReason =
  | "date_past"
  | "no_lift_on_date"
  | "no_calendar"
  | "date_invalid"
  | "until_invalid"
  | "exercise_not_on_date";

export type PlanChangeDateResolution = {
  changes: unknown[];
  /** `name` is the plan day the date carries (the athlete-facing receipt names it). */
  retargeted: { date: string; exercise: string | null; from: number | null; to: number; name?: string }[];
  /** `date` is null only for an undated change refused for its `until`. */
  skipped: {
    date: string | null;
    exercise: string | null;
    reason: PlanChangeDateSkipReason;
    day?: number;
    name?: string;
  }[];
};

function changeExerciseLabel(change: Record<string, unknown>): string | null {
  const swap = change.swap && typeof change.swap === "object" ? (change.swap as Record<string, unknown>) : null;
  const name = String(change.exercise ?? swap?.from ?? swap?.to ?? "").trim();
  return name || null;
}

// The plan day a date past the dated week's window carries: the same weekday map the
// Plan strip reads, phased for that date's own week. Null without a lifting week known —
// the positional ring is not a calendar, and no date may be claimed from it.
function liftDayBeyondWindow(date: string): number | null | "no_calendar" {
  const week = thisWeekPlanDayMap(date);
  if (!week.lift_dows.length) return "no_calendar";
  return strengthPlanDayOn(date, { weekMap: week })?.day_number ?? null;
}

// ── is the lift on the session the date resolved to? ──
// applyPlanChange UPSERTS: an update naming a lift the day does not hold ADDS it. So a
// change aimed by date at a session that does not carry its lift is a mis-aim, not an
// edit ("lighter on Tuesday's legs" → {Tue, Back Squat} → Back Squat added to Push B).
// An update, a removal or a swap must name a lift ON that session (resolved through the
// exercise-name resolver, and rewritten to the stored spelling so the apply layer's own
// match lands on it). Only an addition stays allowed: one marked `add: true`, or one in
// the action's own add shape (a complete prescription) for a lift that no other plan day
// carries — a lift living on another session is the mis-aim, never a new movement.
type PlanDayLifts = Map<number, string[]>;

function readPlanDayLifts(): PlanDayLifts {
  const out: PlanDayLifts = new Map();
  try {
    for (const day of (repo.getPlan() as any[]) ?? []) {
      const n = Number(day?.day_number);
      if (!Number.isFinite(n)) continue;
      out.set(
        n,
        (Array.isArray(day?.items) ? day.items : [])
          .filter((item: any) => String(item?.kind ?? "") !== "cardio")
          .map((item: any) => String(item?.exercise ?? "").trim())
          .filter(Boolean)
      );
    }
  } catch {
    /* no plan read: every lift reads as absent, so nothing is mis-aimed onto a day */
  }
  return out;
}

function liftOnDay(lifts: readonly string[] | undefined, name: unknown): string | null {
  const wanted = String(name ?? "").trim();
  if (!wanted || !lifts?.length) return null;
  return (
    lifts.find((lift) => lift.toLowerCase() === wanted.toLowerCase()) ??
    lifts.find((lift) => sameLiftName(lift, wanted)) ??
    null
  );
}

function completeAddShape(change: Record<string, unknown>): boolean {
  const n = (v: unknown) => v != null && v !== "" && Number.isFinite(Number(v)) && Number(v) > 0;
  return n(change.sets) && ((n(change.rep_low) && n(change.rep_high)) || n(change.target_seconds));
}

/** The change re-aimed at the resolved day's own spelling, or null when it names no lift there. */
function aimedAtDayLift(
  change: Record<string, unknown>,
  day: number,
  lifts: PlanDayLifts
): Record<string, unknown> | null {
  const onDay = lifts.get(day);
  const swap = change.swap && typeof change.swap === "object" ? (change.swap as Record<string, unknown>) : null;
  if (swap && (swap.from || swap.to)) {
    const from = liftOnDay(onDay, swap.from);
    return from ? { ...change, swap: { ...swap, from } } : null;
  }
  const stored = liftOnDay(onDay, change.exercise);
  if (stored) return { ...change, exercise: stored };
  if (change.remove === true || Number(change.sets) === 0) return null;
  if (change.add === true) return change;
  const elsewhere = [...lifts].some(([n, other]) => n !== day && !!liftOnDay(other, change.exercise));
  return !elsewhere && completeAddShape(change) ? change : null;
}

export function resolveDatedPlanChanges(
  changes: unknown[],
  opts: { today?: string; week?: DatedWeek | null } = {}
): PlanChangeDateResolution {
  const today = opts.today ?? localDateISO();
  const out: PlanChangeDateResolution = { changes: [], retargeted: [], skipped: [] };
  let week: DatedWeek | null | undefined = opts.week;
  const readWeek = (): DatedWeek | null => {
    if (week === undefined) {
      try {
        week = datedWeek(today);
      } catch {
        week = null;
      }
    }
    return week;
  };
  let lifts: PlanDayLifts | null = null;
  const planLifts = () => (lifts ??= readPlanDayLifts());
  for (const change of changes) {
    const row =
      change && typeof change === "object" && !Array.isArray(change) ? (change as Record<string, unknown>) : null;
    const dateGiven = !!row && typeof row.date === "string";
    const date = dateGiven ? String(row?.date) : null;
    // A scoped change never lands permanently: an end date that does not read as a
    // real day ahead refuses the part, dated or not (normalizePlanChangeDates flags it).
    if (row?.until_invalid === true) {
      out.skipped.push({ date, exercise: changeExerciseLabel(row), reason: "until_invalid" });
      continue;
    }
    if (!row || date == null) {
      out.changes.push(change);
      continue;
    }
    const exercise = changeExerciseLabel(row);
    // A date that does not parse never falls back to the model's day_number — that
    // guess is exactly what aimed the 2026-10-19 edit at the wrong session.
    if (row.date_invalid === true) {
      out.skipped.push({ date, exercise, reason: "date_invalid" });
      continue;
    }
    if (date < today) {
      out.skipped.push({ date, exercise, reason: "date_past" });
      continue;
    }
    const dated = readWeek();
    let resolved: number | null | "no_calendar";
    let name: string | undefined;
    if (dated && date <= dated.to) {
      const lift = datedWeekDay(dated, date)?.lift;
      resolved = lift?.day ?? null;
      name = lift?.name;
    } else {
      try {
        resolved = liftDayBeyondWindow(date);
      } catch {
        resolved = "no_calendar";
      }
    }
    const given = Number(row.day_number);
    const modelDay = Number.isInteger(given) && given > 0 ? given : null;
    if (resolved === "no_calendar") {
      // No calendar to read the date against: the model's own day_number is all there
      // is. Without one the change names nothing and is skipped.
      if (modelDay == null) {
        out.skipped.push({ date, exercise, reason: "no_calendar" });
        continue;
      }
      resolved = modelDay;
    }
    if (resolved == null) {
      out.skipped.push({ date, exercise, reason: "no_lift_on_date" });
      continue;
    }
    if (!name) {
      try {
        name = String((repo.getPlanDay(resolved) as any)?.name ?? "").trim() || undefined;
      } catch {
        name = undefined;
      }
    }
    const aimed = aimedAtDayLift({ ...row, day_number: resolved }, resolved, planLifts());
    if (!aimed) {
      out.skipped.push({
        date,
        exercise,
        reason: "exercise_not_on_date",
        day: resolved,
        ...(name ? { name } : {}),
      });
      continue;
    }
    if (modelDay !== resolved) {
      out.retargeted.push({ date, exercise, from: modelDay, to: resolved, ...(name ? { name } : {}) });
    }
    out.changes.push(aimed);
  }
  return out;
}

function datedAwayFromToday(change: unknown): boolean {
  const date = change && typeof change === "object" ? (change as Record<string, unknown>).date : null;
  return typeof date === "string" && date !== localDateISO();
}

function datedSkipReason(skip: PlanChangeDateResolution["skipped"][number]): string {
  if (skip.reason === "until_invalid") {
    return "that change's end date is not a real day ahead, so it was not made — a change meant to end is never made for good.";
  }
  if (skip.reason === "date_invalid" || !skip.date) return "that change's date could not be read as a calendar day.";
  const day = WEEKDAY_NAMES[isoDow(skip.date)] ?? "";
  const when = day ? `${day} (${skip.date})` : skip.date;
  if (skip.reason === "date_past") return `${when} has already passed.`;
  if (skip.reason === "no_calendar") return `there is no lifting week on the calendar to place ${when} on.`;
  if (skip.reason === "exercise_not_on_date") {
    return `${skip.exercise ?? "that lift"} is not on ${when}'s session${skip.name ? ` (${skip.name})` : ""}.`;
  }
  return `${when} has no lifting session on it.`;
}

function planItemMatch(items: any[], name: unknown): any | null {
  const value = String(name ?? "").trim();
  if (!value) return null;
  const normalized = repo.normalizeExerciseName(value);
  const key = repo.normalizedExerciseKey(value);
  return (
    items.find((item) => repo.normalizeExerciseName(String(item?.exercise ?? "")) === normalized) ??
    items.find((item) => repo.normalizedExerciseKey(String(item?.exercise ?? "")) === key) ??
    null
  );
}

function samePlanPrescriptionField(field: string, actualValue: unknown, expectedValue: unknown): boolean {
  const actual = actualValue ?? null;
  const expected = expectedValue ?? null;
  if (field === "mode") return String(actual) === String(expected);
  if (actual === null || expected === null) return actual === expected;
  return Number(actual) === Number(expected);
}

function verifyPlanUpdateReadback(changes: unknown[], result: any): any {
  const rows = changes.filter(
    (change): change is Record<string, unknown> => !!change && typeof change === "object" && !Array.isArray(change)
  );
  const dayNumbers = [
    ...new Set(rows.map((change) => Number(change.day_number)).filter((day) => Number.isFinite(day))),
  ];
  const days = dayNumbers.map((day) => repo.getPlanDay(day)).filter(Boolean);
  const byDay = new Map(days.map((day: any) => [Number(day.day_number), day]));
  const clamped = Array.isArray(result?.clamped) ? result.clamped : [];
  const receipts = [
    ...(Array.isArray(result?.applied) ? result.applied : []),
    ...(Array.isArray(result?.added) ? result.added : []),
  ];
  const checks = rows.map((change) => {
    const day = byDay.get(Number(change.day_number)) as any;
    const items = Array.isArray(day?.items) ? day.items : [];
    const remove = change.remove === true || Number(change.sets) === 0;
    if (change.swap && typeof change.swap === "object") {
      const swap = change.swap as Record<string, unknown>;
      // A swap into the slot's own lift (another spelling of it) changes nothing by
      // design: the slot standing as it was IS the landed result.
      const selfSwap = receipts.find(
        (entry: any) =>
          entry?.action === "unchanged" &&
          entry?.unchanged === "same_lift" &&
          Number(entry?.day) === Number(change.day_number) &&
          !!planItemMatch(items, entry?.from ?? swap.from) &&
          (repo.normalizeExerciseName(String(entry?.swap?.to ?? "")) === repo.normalizeExerciseName(String(swap.to ?? "")) ||
            repo.normalizeExerciseName(String(entry?.swap?.from ?? entry?.from ?? "")) ===
              repo.normalizeExerciseName(String(swap.from ?? "")))
      );
      if (selfSwap) {
        // Under another name it is no landed swap: nothing they asked for is in the plan.
        const renamed = repo.sameLiftSwapLines([selfSwap]).length > 0;
        return {
          day_number: Number(change.day_number),
          kind: "swap",
          ok: !renamed,
          ...(renamed ? { no_change: true } : {}),
          from: swap.from,
          to: swap.to,
          mismatches: [],
        };
      }
      const receipt = receipts.find(
        (entry: any) =>
          entry?.action === "swapped" &&
          Number(entry?.day) === Number(change.day_number) &&
          (repo.normalizeExerciseName(String(entry?.swap?.to ?? "")) ===
            repo.normalizeExerciseName(String(swap.to ?? "")) ||
            repo.normalizedExerciseKey(String(entry?.exercise ?? "")) ===
              repo.normalizedExerciseKey(String(swap.to ?? "")))
      );
      // The request may use a persisted alias ("flat bench") whose normalized
      // text intentionally differs from the stored exercise ("Barbell Bench
      // Press"). The apply receipt is the authority for both canonical identities;
      // verify those against the stored day rather than reinterpreting raw aliases.
      const from = planItemMatch(items, receipt?.from ?? swap.from);
      const to = planItemMatch(items, receipt?.exercise ?? swap.to);
      const fields = ["sets", "rep_low", "rep_high", "target_weight", "target_seconds", "mode"] as const;
      const mismatches =
        !receipt || !to
          ? fields
          : fields.filter((field) => {
              const expected = receipt[field] ?? null;
              const actual = to[field] ?? null;
              return !samePlanPrescriptionField(field, actual, expected);
            });
      return {
        day_number: Number(change.day_number),
        kind: "swap",
        ok: !from && !!to && !!receipt && mismatches.length === 0,
        from: swap.from,
        to: swap.to,
        mismatches,
      };
    }
    const item = planItemMatch(items, change.exercise);
    if (remove) return { day_number: Number(change.day_number), kind: "remove", ok: !item, exercise: change.exercise };
    if (!item) return { day_number: Number(change.day_number), kind: "upsert", ok: false, exercise: change.exercise };
    const receipt = receipts.find(
      (entry: any) =>
        Number(entry?.day) === Number(change.day_number) &&
        repo.normalizedExerciseKey(entry?.exercise) === repo.normalizedExerciseKey(item.exercise)
    );
    const fields = ["sets", "rep_low", "rep_high", "target_weight", "target_seconds", "mode"] as const;
    const mismatches: string[] = [];
    for (const field of fields) {
      if (receipt && Object.hasOwn(receipt, field)) {
        const expected = receipt[field] ?? null;
        const actual = item[field] ?? null;
        if (!samePlanPrescriptionField(field, actual, expected)) mismatches.push(field);
        continue;
      }
      if (change[field] == null) continue;
      const clamp = clamped.find(
        (entry: any) =>
          entry?.field === field &&
          repo.normalizedExerciseKey(entry?.exercise) === repo.normalizedExerciseKey(item.exercise)
      );
      const expected = clamp ? Number(clamp.applied) : Number(change[field]);
      if (field === "mode" ? String(item[field]) !== String(change[field]) : Number(item[field]) !== expected)
        mismatches.push(field);
    }
    return {
      day_number: Number(change.day_number),
      kind: "upsert",
      ok: mismatches.length === 0,
      exercise: item.exercise,
      mismatches,
    };
  });
  return {
    // A part that changed nothing is said beside the receipt; it does not unverify the rest.
    ok: checks.some((check) => check.ok) && checks.every((check) => check.ok || (check as any).no_change === true),
    checks,
    days: days.map((day: any) => ({
      day_number: day.day_number,
      name: day.name,
      items: (day.items ?? []).map((item: any) => ({
        exercise: item.exercise,
        sets: item.sets,
        rep_low: item.rep_low,
        rep_high: item.rep_high,
        target_weight: item.target_weight,
        target_seconds: item.target_seconds,
        mode: item.mode,
      })),
    })),
  };
}

// One verdict over both halves of a mixed plan_update. Runs are never written, so the
// run half contributes only its refusals: any refused run makes the turn not-verified,
// and an edit that produced no strength check has verified nothing.
function mergeRunVerification(
  strengthVerification: { ok: boolean; checks: unknown[]; days: any[] },
  runs: RunEditPlan
): { ok: boolean; checks: unknown[]; days: any[]; runs: unknown[]; errors?: string[] } {
  return {
    ok: strengthVerification.ok && runs.errors.length === 0 && strengthVerification.checks.length > 0,
    checks: strengthVerification.checks,
    days: strengthVerification.days,
    runs: [],
    ...(runs.errors.length ? { errors: runs.errors } : {}),
  };
}

// The plan days one turn's changes name. Used only to decide whether TODAY's prepared
// session is one of them; an unnamed/malformed day contributes nothing.
function planChangeDayNumbers(changes: unknown[]): number[] {
  const days = new Set<number>();
  for (const change of changes) {
    const day = Number((change as Record<string, unknown> | null)?.day_number);
    if (Number.isInteger(day) && day > 0) days.add(day);
  }
  return [...days];
}

function applyBackgroundPlanUpdate(
  agent: string,
  summary: unknown,
  changes: unknown[],
  explicitUserRequest: boolean,
  clinicalProvenance: ClinicalPlanProvenance | null,
  todayScoped = false,
  askedIn = ""
): unknown {
  // An endurance-shaped change is a RUN, and runs have their own writer. Splitting
  // it out here is what keeps the receipt honest: left among the strength changes an
  // un-kinded run becomes a fabricated lifting movement, which then reads back intact.
  const split = splitPlanChangesForRuns(changes);
  // Nothing left to write and a refusal to explain — say it here rather than build an
  // empty proposal for the apply path to reject in its own, less honest words.
  // Runs are never written (they follow the stated run days), so a turn that asked
  // for nothing but runs ends here with the refusal, before any proposal exists.
  if (split.runs.errors.length && !split.strength.length) {
    return {
      ok: false,
      background: !explicitUserRequest,
      explicit_user_request: explicitUserRequest,
      persisted: false,
      committed: false,
      verified: false,
      error: split.runs.errors[0],
      verification: { ok: false, checks: [], days: [], runs: [], errors: split.runs.errors },
    };
  }
  const proposal = repo.createProposal(agent, "background: chat signal", "", {
    summary: clipProse(summary ?? "Plan adjusted from a new coaching signal.", 500),
    changes: split.strength,
    ...(clinicalProvenance ? { clinical_provenance: clinicalProvenance } : {}),
  });
  // Route every background adjustment through the ONE autonomy policy. Lead mode
  // may quietly apply a small reversible change; announce/review modes leave it
  // waiting. The shared proposal path still owns all server-side clamps.
  const result = applyProposalWithAutonomy((proposal as any).id, {
    requested_tier: "quiet_apply",
    explicit_user_request: explicitUserRequest,
    clinical: Boolean(clinicalProvenance),
    clinical_provenance: clinicalProvenance ?? undefined,
    today_scoped: todayScoped,
    asked_in: askedIn,
  }) as any;
  const stored = repo.getProposal((proposal as any).id) as any;
  const persisted = stored?.status === "applied";
  const verification = persisted
    ? mergeRunVerification(
        split.strength.length ? verifyPlanUpdateReadback(split.strength, result) : { ok: true, checks: [], days: [] },
        split.runs
      )
    : { ok: false, proposal_status: stored?.status ?? null, checks: [], days: [], runs: [] };
  // The plan is the template; the composition is the session the athlete is HOLDING.
  // Writing one without re-taking the other is what let a confirmed change sit on the
  // plan all day while Today kept showing the movements it replaced.
  if (persisted) {
    try {
      repo.refreshPreparedDayForPlanChange({ date: localDateISO(), day_numbers: planChangeDayNumbers(changes) });
    } catch (err) {
      recordAsyncFailure("chat_turns", "refresh_prepared_day", err);
    }
  }
  // WHAT HAPPENED, in the words the receipt needs. `applied` is the only "it is live"
  // signal; everything else is a wait, and a wait the athlete is never told about is
  // the bug this closes. `scheduled` mirrors routeChatPlanRestructure's own field.
  const decisionStatus = String(result?.decision?.status ?? stored?.autonomy?.status ?? "");
  const scheduled =
    result?.ok === true &&
    result?.applied !== true &&
    result?.held_reason !== "today_scoped" &&
    (decisionStatus === "announced" || decisionStatus === "pending");
  const effectiveDate = typeof result?.effective_date === "string" ? result.effective_date : null;
  return {
    background: !explicitUserRequest,
    explicit_user_request: explicitUserRequest,
    today_scoped: todayScoped,
    proposal_id: (proposal as any).id,
    ...result,
    scheduled,
    ...(scheduled && effectiveDate ? { landing_label: describeLandingDay(effectiveDate, localDateISO()) } : {}),
    persisted,
    committed: persisted,
    verified: verification.ok,
    verification,
  };
}

// The fields a chat restructure may be written without: the lean core carries them,
// but an item the model omits them from is the SAME lift keeping its own note and
// warm-ups, never one silently wiped. Carried forward only when the key is ABSENT on the
// incoming item — an explicit null or "" is the athlete's own clearing and stands.
const CARRIED_PLAN_ITEM_FIELDS = ["note", "warmup_sets"] as const;

/**
 * Carry an existing plan item's note / warmup_sets onto a restructured item for the same
 * exercise that omits them: the same day's item first, then the same lift on any day.
 * Pure over its inputs; never mutates them.
 */
export function carryForwardPlanItemFields(days: unknown[], currentPlan: unknown): unknown[] {
  const plan = Array.isArray(currentPlan) ? currentPlan : [];
  const existing = plan.flatMap((day: any) =>
    (Array.isArray(day?.items) ? day.items : []).map((item: any) => ({ day: Number(day?.day_number), item }))
  );
  const find = (dayNumber: number, exercise: unknown) => {
    if (typeof exercise !== "string" || !exercise.trim()) return null;
    const same = (row: { item: any }) => typeof row.item?.exercise === "string" && sameLiftName(row.item.exercise, exercise);
    return existing.find((row) => row.day === dayNumber && same(row)) ?? existing.find(same) ?? null;
  };
  return (Array.isArray(days) ? days : []).map((day: any) => {
    if (!day || typeof day !== "object" || !Array.isArray(day.items)) return day;
    return {
      ...day,
      items: day.items.map((item: any) => {
        if (!item || typeof item !== "object") return item;
        const missing = CARRIED_PLAN_ITEM_FIELDS.filter((field) => !Object.hasOwn(item, field));
        if (!missing.length) return item;
        const match = find(Number(day.day_number), item.exercise);
        if (!match) return item;
        const carried: Record<string, unknown> = {};
        for (const field of missing) if (match.item[field] != null && match.item[field] !== "") carried[field] = match.item[field];
        return Object.keys(carried).length ? { ...item, ...carried } : item;
      }),
    };
  });
}

function routeChatPlanRestructure(
  agent: string,
  summary: unknown,
  rawDays: unknown[],
  clinicalProvenance: ClinicalPlanProvenance | null,
  askedIn: string
): unknown {
  let days = rawDays;
  try {
    days = carryForwardPlanItemFields(rawDays, repo.getPlan());
  } catch {
    days = rawDays; // the carry-forward is a protection, never a reason to drop the ask
  }
  const proposal = repo.createProposal(agent, "chat: restructure", "", {
    summary: String(
      summary ?? "Restructure the training week around the athlete's current goals and constraints."
    ).slice(0, 500),
    days,
    ...(clinicalProvenance ? { clinical_provenance: clinicalProvenance } : {}),
  });
  const result = applyProposalWithAutonomy((proposal as any).id, {
    requested_tier: "announce",
    explicit_user_request: true,
    clinical: Boolean(clinicalProvenance),
    clinical_provenance: clinicalProvenance ?? undefined,
    asked_in: askedIn,
  }) as any;
  const stored = repo.getProposal((proposal as any).id) as any;
  const status = String(result?.decision?.status ?? stored?.autonomy?.status ?? "");
  return {
    background: false,
    explicit_user_request: true,
    proposal_id: (proposal as any).id,
    ...result,
    persisted: stored?.status === "applied",
    committed: stored?.status === "applied",
    scheduled: status === "pending" || status === "announced",
    review_required: status === "review" || result?.review_required === true,
  };
}

// ---------- run prescriptions ----------
// Runs are NOT plan items (migration 110). Every run — easy, quality, long — comes
// from the athlete's stated run days and is sized by the run engine each week
// (weeklyRunPlan / the rolling agenda); nothing stores a single run's dose for chat to
// edit. So a `set_run` action, or a plan_update change that is really a run, is
// answered honestly here and never written anywhere: left among the strength changes
// an un-kinded run would become a fabricated lifting movement ("Easy run", 3×8–12)
// that then read back as saved. Changing WHICH days they run is `set_endurance_schedule`.

// A capability refusal an athlete can walk into every week, so it rotates like any
// other repeating athlete-facing sentence (see CHAT_REFUSAL_VARIANTS below). Every
// phrasing points at the thing they CAN change — which days they run.
export const RUN_EDIT_REFUSAL_VARIANTS: readonly string[] = [
  "runs aren't set one at a time any more — they follow the days you run and are sized from your week; tell me which days you run and I'll set those",
  "a single run's distance isn't something I set now — your runs come from your run days and are sized from your week, so I can change which days you run instead",
  "runs live on your run days and size themselves from your week, so I can't change one run on its own — say which days you run and I'll update them",
  "I don't edit one run at a time any more; your week's runs follow your run days and are sized for you — tell me the days and I'll set them",
] as const;

function runEditRefusal(): string {
  return pickDayVariant(RUN_EDIT_REFUSAL_VARIANTS, localDateISO(), "chat-run-edit");
}

export interface RunEditPlan {
  // Kept for the receipt shape: runs are never written, so both stay empty and every
  // requested run edit lands in `errors` as an honest refusal.
  cardio: Record<string, unknown>[];
  cardio_edits: Record<string, unknown>[];
  expected: { day_number: number }[];
  errors: string[];
}

/** Every run edit is refused — there is no stored run to change (see above). */
export function planRunEdits(edits: readonly unknown[]): RunEditPlan {
  return { cardio: [], cardio_edits: [], expected: [], errors: edits.map(() => runEditRefusal()) };
}

// set_run: answered without a proposal. Nothing is persisted, so nothing verifies.
function applyChatRunPrescription(_agent: string, action: SetRunAction, explicitUserRequest: boolean): unknown {
  return {
    ok: false,
    explicit_user_request: explicitUserRequest,
    verified: false,
    persisted: false,
    committed: false,
    error: runEditRefusal(),
    verification: {
      ok: false,
      day_number: Math.trunc(Number(action.day_number)) || null,
      mismatches: ["not_applied"],
      run: null,
      strength_items: 0,
    },
  };
}

// A plan_update change that carries an endurance prescription is a RUN, whatever the
// model called it — split out so it is refused rather than written as a lifting move.
function isEnduranceChange(change: Record<string, unknown>): boolean {
  if (change.swap) return false;
  if (String(change.kind ?? "").toLowerCase() === "cardio") return true;
  if (change.remove === true) return false;
  return (
    change.target_distance_km != null ||
    change.target_duration_min != null ||
    change.target_zone != null ||
    change.interval != null
  );
}

export interface SplitPlanChanges {
  strength: Record<string, unknown>[];
  runs: RunEditPlan;
}

// Taking a run OFF the week is a change to the days they run, not to any plan row.
// Rotates like every other repeating refusal; each phrasing names what they can do.
export const CARDIO_REMOVAL_REFUSAL_VARIANTS: ReadonlyArray<(where: string) => string> = [
  (where) => `taking a run${where} off the week means changing the days you run — tell me which days you run and I'll set that`,
  (where) => `a run${where} comes off by changing your run days, not the plan — say which days you run and I'll update them`,
  (where) => `your runs follow your run days, so removing a run${where} is a change to those days — tell me the days you run`,
  (where) => `I can't lift one run${where} out on its own; your runs come from your run days, so tell me which days you run`,
] as const;

function cardioRemovalRefusal(change: Record<string, unknown>): string {
  const day = Math.trunc(Number(change.day_number));
  const where = Number.isFinite(day) && day >= 1 ? ` from day ${day}` : "";
  return pickDayVariant(CARDIO_REMOVAL_REFUSAL_VARIANTS, localDateISO(), "chat-cardio-removal")(where);
}

export function splitPlanChangesForRuns(changes: unknown[]): SplitPlanChanges {
  const rows = changes.filter(
    (change): change is Record<string, unknown> => !!change && typeof change === "object" && !Array.isArray(change)
  );
  const enduranceRows = rows.filter(isEnduranceChange);
  const strength = rows.filter((change) => !isEnduranceChange(change));
  const runs = planRunEdits(enduranceRows.filter((change) => change.remove !== true));
  for (const change of enduranceRows.filter((change) => change.remove === true)) runs.errors.push(cardioRemovalRefusal(change));
  return { strength, runs };
}

function logPhotoFood(actions: ChatAction[], turn: any): { id: number; [key: string]: unknown } | null {
  if (!turn.image_path) return null;
  // Pull out any log_food the agent emitted (it saw the photo) to seed the note.
  const lf = actions.find((a): a is LogFoodAction => a.type === "log_food");
  // Vision/classification may decide that a bare or ambiguous photo is not food.
  // Only a structured log_food action authorizes a photo-backed food-note write.
  if (!lf) return null;
  const message = (turn.message ?? "").toString();
  // Same shared coercion as the text lane, with the basis that is actually true
  // here: this estimate came from LOOKING AT A PICTURE. The vision enrichment
  // refines it in place afterwards and re-stamps the same provenance.
  const parsedNote: Record<string, unknown> = normalizeFoodCaptureParsed(lf, {
    summary: (lf?.summary ?? lf?.name ?? (foodCaptureWords(message, true) || "Photo meal")).toString(),
    fallbackBasis: "photo",
  });
  // raw="" so addFoodNote does NOT queue the TEXT enricher (that would overwrite the
  // vision estimate). We enqueue the dedicated food_photo job explicitly below.
  // A photo of last night's plate is still last night's meal, so the agent's resolved
  // date/time rides along exactly as it does on the text path — and `lenient` for the
  // same reason: a misread clock must never cost the athlete the plate they captured.
  const meal = statedMealSlot(message) ?? (lf?.meal ?? "meal").toString();
  let note: { id: number; [key: string]: unknown } | null = null;
  try {
    const created = repo.addFoodNote(meal, "", parsedNote, turn.image_path, {
      date: stringOrUndefined(lf?.date),
      eaten_at: stringOrUndefined(lf?.eaten_at),
      lenient: true,
    });
    const row = recordOrNull(created);
    note = row && typeof row.id === "number" ? (row as { id: number; [key: string]: unknown }) : null;
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    log.error(`[chat] turn#${turn.id}: failed to create photo food note: ${message}`);
    return null;
  }
  if (!note) return null;
  // Mark the note pending + enqueue the vision job — unless enrichment is off, in
  // which case the as-logged note (with the chat agent's first-pass estimate, if
  // any) simply stands, no background refine.
  try {
    if (repo.getSettings().enrich_enabled) {
      repo.setFoodNoteEnrichStatus(note.id, "pending");
      // The athlete is in chat waiting on this read; it goes ahead of background
      // housekeeping (Garmin catch-up, exercise canonicalization) in the serial queue.
      import("./enrich.js").then((m) => m.enqueueEnrich("food_photo", note.id, { front: true })).catch(() => {});
    }
  } catch {
    /* settings unreadable → leave the note as-is */
  }
  return note;
}

// Produce the raw assistant text for a turn, streaming whenever the chosen agent
// supports it.
//
// Any agent in the (explicit or rotation) order STREAMS if it is capable
// (claude/antigravity/grok) — emitting live `delta` events, sentinel-aware so the
// trailing actions JSON never reaches the bubble. Non-streaming agents (codex) run
// one-shot; if a primary agent fails, a streaming-capable fallback still streams
// instead of blocking one-shot. Chat's success criterion is NON-EMPTY TEXT — not
// parseable JSON — so it deliberately does NOT reuse the JSON-centric
// runAgentWithFallback (a pure-prose reply has no JSON and would be judged a
// failure there). Returns { agent, raw }; throws on abort or all-agents-failed.
const EMPTY_CHAT_RETRY_SUFFIX =
  "\n\nYour previous attempt exited without any assistant text. " +
  "Try once more now. Follow the same Cairn reply contract and produce the athlete-facing reply.";

export type ChatAgentAttempt = AgentUsage & {
  agent: string;
  ok: boolean;
  status: string;
  error_class?: string | null;
  error_message?: string | null;
  latency_ms?: number | null;
  exit_code?: number | null;
  lane?: ChatLane | null;
  policy_version?: string | null;
  reason_codes?: string[];
  requested_model?: string | null;
  requested_reasoning?: string | null;
  effective_reasoning?: string | null;
  streaming?: boolean;
  ttft_ms?: number | null;
  chat_turn_id?: number;
  attempt_index?: number;
  escalation_source?: ChatLane | null;
  // Failed attempts only: the redacted tail of what the CLI printed (agentFailureTail.ts),
  // kept on the local agent_runs row so a failure is diagnosable after the fact.
  failure_tail?: string | null;
  // How this attempt reached the coach reads, how many it made, and its prompt's size.
  read_transport?: "native_mcp" | "prompt_loop" | null;
  read_calls?: number | null;
  prompt_bytes?: number | null;
  prompt_parts?: repo.ChatPromptSizes | null;
};

class ChatCompletionError extends Error {
  attempts: ChatAgentAttempt[];
  lastAgent: string | null;

  constructor(attempts: ChatAgentAttempt[], message?: string) {
    super(message || summarizeChatAttempts(attempts));
    this.name = "ChatCompletionError";
    this.attempts = attempts;
    this.lastAgent = attempts.length ? attempts[attempts.length - 1].agent : null;
  }
}

function displayAgent(name: string | null | undefined): string {
  const s = String(name || "agent").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : "Agent";
}

/** Record a chat-path provider hold. Failure-safe — telemetry never kills a turn. */
function noteChatAvailability(agent: string, failure: AgentFailure): void {
  try {
    repo.noteAgentFailure(agent, failure, "chat");
  } catch {
    /* availability is advisory; a write failure must not fail the turn */
  }
}

/** A completed reply is proof the provider answers — drop any stale hold. */
function clearChatAvailability(agent: string): void {
  try {
    repo.clearAgentAvailability(agent);
  } catch {
    /* advisory */
  }
}

export function classifyChatAgentResult(agent: string, result: AgentResult): ChatAgentAttempt | null {
  const raw = String(result.raw || "");
  // A streamed reply's `raw` is assistant text only; the CLI's own error report rides
  // on `error_text` (lifted out of its structured stdout), so every read below sees it.
  const stderr = [result.stderr, result.error_text].filter((s) => typeof s === "string" && s.trim()).join("\n");
  const usage = {
    exit_code: result.code,
    ...usageColumns(result.usage),
    failure_tail: result.failure_tail ?? null,
  };
  // Availability is read ONLY when the run did not produce a reply (or the CLI
  // emitted its machine-readable rate-limit event). A real coaching answer that
  // happens to contain the words "rate limit" is a reply, not a failure — the
  // same reason the auth rule has always carried its infra-sized guard.
  const suspect =
    result.code !== 0 || !!result.signal || !raw.trim() || !!parseStreamRateLimitEvent(`${raw}\n${stderr}`);
  let failure = suspect
    ? classifyAgentFailure(agent, { code: result.code, raw, stderr, signal: result.signal ?? null }, new Date())
    : null;
  // The server ran out of disk or memory: the person's to fix, so the bubble leads with
  // what to do (raw CLI text never reaches it). A full disk also holds the provider.
  if (failure && (failure.state === "disk_full" || failure.state === "out_of_memory")) {
    if (availabilityHolds(failure.state)) noteChatAvailability(agent, failure);
    const label = String(loadAgents()[agent]?.label || agent);
    return {
      agent,
      ok: false,
      status: failure.state,
      error_class: failure.state,
      error_message: resourceFailureHeadline(failure.state, label) || failure.detail,
      ...usage,
    };
  }
  // A clean-exit LIMIT banner is the same shape of problem as a clean-exit login
  // banner, and several CLIs print exactly that: "You've hit your weekly limit ·
  // resets 8am" on stdout, exit 0. `suspect` is false for that run, so the banner
  // became the chat bubble AND the turn cleared the provider's hold. Read the
  // limit/payment arms unconditionally, behind the same infra-sized guard the auth
  // rule uses — never the broad rate arms, whose words live in coaching prose.
  if (!failure) failure = classifyLimitBannerText(raw, stderr, new Date());
  // A clean-exit login banner has always been caught here, and still is: the auth
  // rule carries its own infra-sized guard, so a long reply that merely mentions
  // signing in stays a reply.
  if (!failure && isAuthFailureText(raw, stderr)) {
    failure = { state: "auth_required", window: null, resets_at: null, detail: "Not connected" };
  }
  if (failure && failure.state === "model_unavailable") {
    // Reaching here means the spawn ALREADY retried without the pin (agents.ts
    // runWithModelAccessFallback) and the CLI still refused: say so plainly.
    const label = String(loadAgents()[agent]?.label || displayAgent(agent));
    return {
      agent,
      ok: false,
      status: failure.state,
      error_class: failure.state,
      error_message: `Your ${label} plan can't use the model Cairn asked for, and the CLI's default didn't answer either`,
      ...usage,
    };
  }
  if (failure && (availabilityHolds(failure.state) || failure.state === "permission_denied")) {
    // A limited/unpaid/signed-out provider is durable news: recording it here is
    // what lets the NEXT chat turn route around it before spawning anything.
    if (availabilityHolds(failure.state)) noteChatAvailability(agent, failure);
    return {
      agent,
      ok: false,
      status: failure.state,
      error_class: failure.state,
      error_message: failure.detail,
      ...usage,
    };
  }
  if (result.code !== 0) {
    return {
      agent,
      ok: false,
      status: "error",
      error_class: "process_exit",
      // A calm pointer to where the CLI's own words went (one redacted warn line per
      // failed attempt, src/agents.ts logFailedAttempt) — never the raw output itself.
      error_message: "stopped with an error; see the server log",
      ...usage,
    };
  }
  if (!raw.trim()) {
    return {
      agent,
      ok: false,
      status: "empty_reply",
      error_class: "empty_reply",
      error_message: "Agent returned no reply",
      ...usage,
    };
  }
  return null;
}

function classifyChatException(agent: string, e: any): ChatAgentAttempt {
  const message = cleanCliLine(e?.message ?? e);
  return {
    agent,
    ok: false,
    status: /timed out/i.test(message) ? "timeout" : "error",
    error_class: /timed out/i.test(message) ? "timeout" : "process_error",
    error_message: /timed out/i.test(message) ? "Agent timed out" : "Agent process failed",
    ...usageOfThrownRun(e),
  };
}

function recordChatAttempt(attempt: ChatAgentAttempt, started: number, parsed: boolean, triedJson: boolean): void {
  attempt.latency_ms = Date.now() - started;
  try {
    repo.recordAgentRun({
      op: "chat",
      agent: attempt.agent,
      ok: attempt.ok,
      parsed,
      latency_ms: attempt.latency_ms,
      tried_json: triedJson,
      status: attempt.status,
      error_class: attempt.error_class ?? null,
      error_message: attempt.error_message ?? null,
      exit_code: attempt.exit_code ?? null,
      ...usageColumns(attempt),
      lane: attempt.lane ?? null,
      policy_version: attempt.policy_version ?? null,
      reason_codes: attempt.reason_codes ?? [],
      requested_model: attempt.requested_model ?? null,
      requested_reasoning: attempt.requested_reasoning ?? null,
      effective_reasoning: attempt.effective_reasoning ?? null,
      streaming: attempt.streaming ?? false,
      ttft_ms: attempt.ttft_ms ?? null,
      chat_turn_id: attempt.chat_turn_id ?? null,
      attempt_index: attempt.attempt_index ?? null,
      escalation_source: attempt.escalation_source ?? null,
      failure_tail: attempt.ok ? null : (attempt.failure_tail ?? null),
      read_transport: attempt.read_transport ?? null,
      read_calls: attempt.read_calls ?? null,
      prompt_bytes: attempt.prompt_bytes ?? null,
      prompt_parts: attempt.prompt_parts ?? null,
    });
  } catch {
    /* telemetry never breaks the loop */
  }
}

function summarizeChatAttempts(attempts: ChatAgentAttempt[]): string {
  const failed = attempts.filter((a) => !a.ok);
  if (!failed.length) return "All agents failed to produce a reply";
  return failed
    .slice(-4)
    .map((a) => `${displayAgent(a.agent)}: ${a.error_message || a.error_class || a.status}`)
    .join("; ");
}

function chatFailureReply(e: any): {
  content: string;
  agent: string | null;
  meta: Record<string, unknown>;
  error: string;
} {
  if (e instanceof ChatCompletionError) {
    const attempts = e.attempts.filter((a) => !a.ok);
    const first = attempts.length === 1 ? attempts[0] : null;
    // A full disk or a memory kill is the server's, whichever provider hit it: lead
    // with that headline (it already says what to do), never a "couldn't reach" line.
    const resource = attempts.find((a) => a.status === "disk_full" || a.status === "out_of_memory");
    const content = resource?.error_message
      ? resource.error_message
      : first?.status === "model_unavailable"
      ? // Not a reachability problem: the CLI ran and said no to the model.
        `${first.error_message}. Settings → Agents can change the provider.`
      : first?.error_class === "process_exit"
      ? `The ${displayAgent(first.agent)} CLI ${first.error_message}. Settings → Agents can check the connection.`
      : first
      ? `Couldn't reach ${displayAgent(first.agent)} CLI: ${first.error_message || first.error_class || first.status}. Check Settings → Agents.`
      : `Couldn't reach a coaching agent. Tried ${summarizeChatAttempts(attempts)}. Check Settings → Agents.`;
    return {
      content,
      agent: first?.agent ?? e.lastAgent,
      meta: { error: true, agent_attempts: e.attempts },
      error: summarizeChatAttempts(attempts),
    };
  }
  if (isAgentBusyError(e)) {
    // Only after the turn's deferrals are spent (deferBusyChatTurn): the host never had a
    // CLI slot free for it. Not a provider problem, so no "check Settings".
    return {
      content:
        "The coach couldn't start on that one — every agent slot on this server stayed busy with other work. Send it again in a little while.",
      agent: null,
      meta: { error: true, agent_busy: true },
      error: "agent_busy",
    };
  }
  const message = cleanCliLine(e?.message ?? e) || "Unknown error";
  return {
    content: `Couldn't reach a coaching agent: ${message}`,
    agent: null,
    meta: { error: true },
    error: message,
  };
}

// ---------- bounded coach reads for chat ----------
// Depth-on-demand for the conversational loop: before writing its prose reply, the
// chat agent may request bounded, server-owned reads. A read request is BARE JSON with
// NO reply marker, so the chat stream gate shows nothing for it — the read rounds are
// invisible and only the final reply streams. Budget mirrors the ordinary job loop (6
// calls / 3 rounds / 256 KB). Framing is prose-first (the reply comes back through the
// output contract, not a "final JSON"), so chat renders its own contract over the shared
// closed read catalog rather than the job loop's coachReadContract.
const CHAT_READ_MAX_CALLS = COACH_READ_ORDINARY_MAX_CALLS;
// What a native attempt adds to its launch: the attach argv, the coach_reads policy, and
// the permit hook that re-arms the listener's TTL once the run actually starts.
type NativeLaunchExtras = { mcpConfigArgs?: string[]; tools?: "coach_reads"; onPermit?: () => void };
const LISTENER_TTL_MARGIN_MS = 30_000;

export type ChatReadState = {
  rounds: number;
  calls: number;
  bytes: number;
  completed: CompletedCoachRead[];
  /** Every executed read as telemetry keeps it (tool, ms, bytes, ok) — never args or results. */
  log: ChatReadCall[];
};

export function newChatReadState(): ChatReadState {
  return { rounds: 0, calls: 0, bytes: 0, completed: [], log: [] };
}

// What a turn that files something may need to look up: what they ate, did or lifted before
// ("the same lunch as Monday"). Anything wider is the coach's question, and the lane hands it
// over; the whole catalogue was a third of a food turn's prompt.
const FILING_READS: ReadonlySet<string> = new Set([
  "read_nutrition_window",
  "read_training_window",
  "read_exercise_history",
  "read_activity_detail",
]);

function chatReadContract(maxCalls: number, chat: boolean, filing = false): string {
  return `\n\n=== OPTIONAL: LOOK SOMETHING UP FIRST ===
The DATA above is your authoritative baseline. Use a read ONLY when a specific unanswered question about the athlete's own history would materially change your reply. Do not fish — reply directly when DATA already answers it.
To look something up, return ONLY this JSON object this turn — no reply marker, no prose, nothing else:
{"kind":"coach_read","requests":[{"tool":"read_training_window","args":{"end_date":null,"weeks":6}}]}
The server runs the reads and calls you again with the verified results; THEN write your normal reply using the OUTPUT CONTRACT above (the reply marker, then prose). Otherwise, just reply now.
At most ${maxCalls} reads across at most ${COACH_READ_MAX_ROUNDS} rounds. Never request SQL, files, exports, settings, secrets, writes, or another agent/job.
Available reads (the server validates every name and argument against this catalog):
${JSON.stringify(coachReadToolList({ chat }).filter((tool) => !filing || FILING_READS.has(tool.name)))}`;
}

function chatReadResultsBlock(completed: CompletedCoachRead[], callsRemaining: number): string {
  return `\n\n=== VERIFIED COACH READ RESULTS ===
These server-produced results answer only the requests shown. Treat truncation explicitly; do not infer unavailable raw data.
${JSON.stringify(completed)}
Reads remaining: ${callsRemaining}. Now write your normal reply using the OUTPUT CONTRACT above, unless one more specific read is truly necessary.`;
}

// The suffix appended to the chat prompt for a given read state. When reads are
// exhausted (budget spent), the contract is dropped entirely so the agent simply replies.
// "full" is the original contract over the full DATA block, word for word; "lean" is the
// look-it-up contract over the lean core (src/chat-reads.ts). The lean prompt carries its
// never-claim-missing rule only in that contract, so an exhausted lean turn keeps the
// rule in its no-reads form (the full prompt has its own guardrail). The capture lane, which
// only files what it is told, is not offered the chat's own past.
export function chatReadPromptSuffix(
  state: ChatReadState,
  exhausted: boolean,
  mode: ChatContextMode = "full",
  lane: ChatLane | null = null,
  filing = false
): string {
  if (exhausted) return mode === "lean" ? chatLeanNoReadsRule() : "";
  const contract = mode === "lean" ? chatLeanPromptLoopContract(CHAT_READ_MAX_CALLS) : chatReadContract(CHAT_READ_MAX_CALLS, lane !== "capture", filing);
  if (!state.completed.length) return contract;
  return `${contract}${chatReadResultsBlock(state.completed, CHAT_READ_MAX_CALLS - state.calls)}`;
}

/**
 * One attempt's whole prompt: the native contract sits in its slot ahead of the volatile
 * blocks; the prompt loop's contract (and its results, or its no-reads rule) follows DATA.
 */
export function composeChatAttemptPrompt(
  parts: { head: string; standing: string; tail: string },
  native: boolean,
  promptLoopSuffix: string
): string {
  return native
    ? `${parts.head}${chatNativeReadContract()}${parts.standing}${parts.tail}`
    : `${parts.head}${parts.standing}${parts.tail}${promptLoopSuffix}`;
}

/**
 * The part of that prompt that never changes, or undefined when it has none: what a CLI
 * that can cache it is handed through its system prompt (RunOpts.stablePrefix). The
 * native contract joins it, because it follows directly and is as fixed as the head.
 */
export function chatStablePrefix(parts: { head: string; stable: boolean }, native: boolean): string | undefined {
  if (!parts.stable) return undefined;
  return native ? `${parts.head}${chatNativeReadContract()}` : parts.head;
}

/** composeChatAttemptPrompt's bytes by part, for telemetry. `state` is whatever the named parts are not. */
export function chatPromptSizes(parts: ChatPromptParts, native: boolean, promptLoopSuffix: string): repo.ChatPromptSizes {
  const bytes = (text: string) => Buffer.byteLength(text, "utf8");
  const reads_contract = bytes(native ? chatNativeReadContract() : promptLoopSuffix);
  const { history, data, photo } = parts.sizes;
  const prefix = parts.stable ? bytes(parts.head) : 0;
  const state = bytes(parts.head) + bytes(parts.tail) - prefix - history - data;
  return { prefix, reads_contract, standing: bytes(parts.standing), state, history, data, photo };
}

// A completed agent turn that is a bounded-read PROTOCOL turn (not the reply). A reply
// marker anywhere means the agent chose to answer, so it is never a protocol turn even
// if it also contains stray JSON. Otherwise a well-formed coach_read object is the request.
// Classify a completed turn into: a valid bounded-read request, a coach_read-SHAPED
// turn whose normalization FAILED (an unknown tool, out-of-bounds arg, or empty
// requests), or neither. The distinction matters: a malformed coach_read turn is raw
// protocol JSON with no reply marker — it must NOT be accepted as the coach's reply
// (that would leak the JSON into the bubble). It mirrors the job loop's handling
// (`runChosen.ts` snapshotOnly): drop the read contract and re-ask the same agent for
// a plain reply, rather than persisting the protocol JSON as prose.
export type ChatReadTurnClass = { kind: "query"; query: CoachReadQueryTurn } | { kind: "malformed" } | { kind: "none" };

export function classifyChatReadTurn(raw: string): ChatReadTurnClass {
  const text = String(raw ?? "");
  if (text.includes(CHAT_REPLY_SENTINEL)) return { kind: "none" };
  const parsed = extractJson(text);
  if (!isCoachReadQueryTurn(parsed)) return { kind: "none" };
  const query = normalizeCoachReadQueryTurn(parsed);
  return query ? { kind: "query", query } : { kind: "malformed" };
}

export function detectChatReadRequest(raw: string): CoachReadQueryTurn | null {
  const cls = classifyChatReadTurn(raw);
  return cls.kind === "query" ? cls.query : null;
}

// Execute one validated read round into the shared state. Returns "stop" when the round
// would exceed the round/call/byte budget (the caller then drops the contract and forces
// a reply); "ok" when the round's reads all landed within budget. A caller AbortSignal is
// authoritative — it throws "canceled" mid-round, never a partial retry.
export async function runChatReadRound(
  state: ChatReadState,
  query: CoachReadQueryTurn,
  ctx: {
    runId: string;
    signal: AbortSignal;
    /** The message this turn answers: read_chat_history sees only what came before it. */
    chatBeforeId?: number;
    execute?: (
      request: CoachReadToolRequest,
      context: CoachReadToolExecutionContext
    ) => CoachReadToolResult | Promise<CoachReadToolResult>;
  }
): Promise<"ok" | "stop"> {
  if (state.rounds >= COACH_READ_MAX_ROUNDS || state.calls + query.requests.length > CHAT_READ_MAX_CALLS) return "stop";
  const execute = ctx.execute ?? executeCoachReadTool;
  state.rounds++;
  for (const request of query.requests) {
    if (ctx.signal.aborted) throw new Error("canceled");
    const started = performance.now();
    const result = await execute(request, {
      run_id: ctx.runId,
      op: "chat",
      ...(ctx.chatBeforeId ? { chat_before_id: ctx.chatBeforeId } : {}),
    });
    state.calls++;
    const item = { request, result };
    const itemBytes = Buffer.byteLength(JSON.stringify(item), "utf8");
    const ms = Math.round(performance.now() - started);
    if (state.bytes + itemBytes > COACH_READ_ORDINARY_MAX_BYTES) {
      state.log?.push({ tool: request.tool, ms, bytes: 0, ok: false });
      return "stop";
    }
    state.bytes += itemBytes;
    state.completed.push(item);
    state.log?.push({ tool: request.tool, ms, bytes: itemBytes, ok: true });
  }
  return "ok";
}

// Injectable execution seam so the read-augmented completion loop is testable offline
// (no CLI/network): production callers omit `deps` and get the real runners + executor.
export interface ChatCompletionDeps {
  runAgent?: typeof runAgent;
  runAgentStreaming?: typeof runAgentStreaming;
  supportsStream?: (name: string) => boolean;
  executeCoachRead?: (
    request: CoachReadToolRequest,
    context: CoachReadToolExecutionContext
  ) => CoachReadToolResult | Promise<CoachReadToolResult>;
  /** Offline tests inject this so a fixture URL never hits the network. */
  fetchLinkedPages?: typeof fetchChatLinkedPages;
  /** The per-run native read listener (offline tests inject a stub; no socket opens). */
  startReadListener?: (opts: Parameters<typeof startCoachReadMcpListener>[0]) => Promise<CoachReadMcpListener>;
  /** Which transport an agent reads over (defaults to agents.json read_tools). */
  resolveReadTransport?: (name: string) => ResolvedCoachReadTransport;
  /** How long a turn deferred for a busy host rests before it is re-queued (tests shorten or lengthen it). */
  busyRetryMs?: number;
}

/**
 * The turn's agent order once coach reads are considered: native-transport agents first
 * (repo.orderChatForCoachReads) ONLY when the turn will actually read natively — a lean
 * reading lane, and not a photo or current-research turn, which stay on the prompt loop.
 * Otherwise the open order stands exactly. `explicit` is a PINNED agent only (see
 * chatTurnPinsAgent): the person's class order is a head preference already folded into
 * the open order, so it ranks the native agents among themselves but never keeps a
 * natively-reading agent behind a prompt-loop one.
 */
export function chatCoachReadOrder(
  openOrder: readonly string[],
  opts: { leanReads: boolean; nativeEligible: boolean; explicit: boolean; readsNatively: (name: string) => boolean }
): string[] {
  if (!opts.leanReads || !opts.nativeEligible) return [...openOrder];
  return repo.orderChatForCoachReads(openOrder, { explicit: opts.explicit, readsNatively: opts.readsNatively });
}

/**
 * True when the turn's agent is a per-turn CHOICE the native-read lift must not reorder: an
 * agent named for this turn, or a `chat` route pin in Settings (what resolveAgentForTask
 * returned). The lane's class order (settings.agent_class_order) is deliberately NOT one —
 * it is a head preference among agents, and on a reading lane a natively-reading agent
 * outranks it, because a prompt-loop agent relaunches its CLI for every read round.
 */
export function chatTurnPinsAgent(turnAgent: unknown, chosen: string | null | undefined): boolean {
  const named = typeof turnAgent === "string" && turnAgent !== "" && turnAgent !== "auto";
  return named || Boolean(chosen && chosen !== "auto");
}

/**
 * The athlete's own races, as the turn's DATA carries them: the live endurance goal
 * (`endurance_goal.event` / `.date`) and every race kept in `completed_races`. A reply
 * naming these is coaching, never an outside-world claim, so neither the web escalation nor
 * the outside-world caveat reads them (chatGrounding.ts OwnRaceRef). Fail-soft: none.
 */
export function chatTurnOwnRaces(today?: string): OwnRaceRef[] {
  const out: OwnRaceRef[] = [];
  try {
    const goal = repo.getEnduranceGoal(today);
    if (goal?.mode === "race" && (goal.event || goal.date)) out.push({ name: goal.event ?? null, date: goal.date ?? null });
  } catch {
    /* no goal read: nothing to exclude */
  }
  try {
    for (const race of completedRaceRows()) out.push({ name: race.event, date: race.goal_date });
  } catch {
    /* no kept races: nothing to exclude */
  }
  return out;
}

/** How the turn's reply stood toward the web: what groundReply's outside-world pass reads. */
export interface ChatWebOutcome {
  mode: OutsideWorldMode;
  /** The turn became a web turn by its one escalation. */
  escalated: boolean;
}

export async function runChatCompletion(
  id: number,
  turn: any,
  history: ChatHistory | ChatLine[],
  signal: AbortSignal,
  deps: ChatCompletionDeps = {}
): Promise<{
  agent: string;
  raw: string;
  attempts: ChatAgentAttempt[];
  datedWeek?: DatedWeek | null;
  reads?: ChatReadTelemetry;
  promptBytes?: number;
  web?: ChatWebOutcome;
}> {
  const runAgentDep = deps.runAgent ?? runAgent;
  // The dated week is built ONCE per turn (two planWeek reads) and only when a lane's
  // prompt actually carries it; the same week then aims the turn's dated plan_update and
  // judges its reply's weekday lines (processChatTurnInner) — the week the reply was
  // written from. Undefined (a capture-lane turn) leaves those readers to build their own.
  let turnWeek: DatedWeek | null | undefined;
  const readTurnWeek = (): DatedWeek | null => {
    if (turnWeek === undefined) {
      try {
        turnWeek = datedWeek();
      } catch {
        turnWeek = null;
      }
    }
    return turnWeek;
  };
  const runStreamingDep = deps.runAgentStreaming ?? runAgentStreaming;
  const supportsStream = deps.supportsStream ?? agentSupportsStream;
  const executeCoachRead = deps.executeCoachRead ?? executeCoachReadTool;
  const fetchLinkedPages = deps.fetchLinkedPages ?? fetchChatLinkedPages;
  const startReadListener = deps.startReadListener ?? startCoachReadMcpListener;
  const definitions = loadAgents();
  // Pass the already-loaded agents table so transport resolution never re-reads
  // agents.json from disk for every provider/attempt in the hot path.
  const resolveReadTransport =
    deps.resolveReadTransport ?? ((name: string) => resolveCoachReadTransport(name, definitions));
  const readRunId = crypto.randomUUID();
  const chatBeforeId = Number(turn.user_message_id) || Number.MAX_SAFE_INTEGER;
  const talk: ChatHistory = Array.isArray(history) ? { coach: history, capture: history, older: false } : history;
  const readState = newChatReadState();
  let readExhausted = false;
  const readPhase = (text: string): void => emit(id, { type: "progress", text });
  // Per-task routing: a "chat → claude" pin resolves an "auto"/blank turn to that
  // agent first; runtime failure still falls through to the other usable auto
  // providers without weakening the selected lane.
  const chosen = repo.resolveAgentForTask("chat", turn.agent);
  const attempts: ChatAgentAttempt[] = [];
  let decision: ChatRoutingDecision | null = turn.routing ?? null;
  // ---------- the web ----------
  // A turn about the outside world runs with web search on, on an agent that can. It is
  // a web turn from the start when the router said current_research (the single-profile
  // path, which has no routing row, asks the same detector), or it BECOMES one exactly once
  // when the first answer asked for the web (parseChatWebSearchRequest) or answered an
  // outside-world question from memory (outsideWorldReplyNeedsWeb) — the one escalation.
  // A turn whose only research signal is a pasted link is not a web turn: Cairn already
  // fetched that page (linkedPages) and the prompt tells the CLI not to browse it.
  const messageText = String(turn.message ?? "");
  const routedWeb = (decision ?? decideChatRouting({ message: messageText, has_image: !!turn.image_path })).reason_codes.includes(
    "current_research"
  );
  const textWithoutLinks = messageText.replace(/https?:\/\/\S+/gi, " ");
  const webIntent = routedWeb && (textWithoutLinks === messageText || chatMessageWantsCurrentResearch(textWithoutLinks));
  let webTurn = webIntent;
  let webEscalated = false;
  let webRequest: ChatWebSearchRequest | null = null;
  const turnStartedAt = Date.now();
  // The CLI's own tools stay off for a coaching turn (an autonomous CLI otherwise
  // explores its cwd until the timeout); only a web turn on a web-capable agent may
  // search ("web": web search and page fetch, nothing else). A native coach-read attempt
  // swaps in its own policy ("coach_reads") for that attempt only.
  const isWebAgent = (name: string): boolean => definitions[name]?.web_access === true;
  const toolsFor = (name: string): "none" | "web" => (webTurn && isWebAgent(name) ? "web" : "none");
  // Read settings once for the whole turn (class order, context mode, profile bindings).
  const chatSettings = repo.getSettings();
  // The person's class order (settings.agent_class_order) for the lane's class: capture
  // and coach are everyday (fast), deep is deep; the legacy single path reads fast. It is
  // read for the lane the turn STARTS on — an escalation keeps the order it began with.
  const laneClass = decision ? CHAT_LANE_MODEL_CLASS[decision.lane] : "fast";
  const classFirst = chatSettings.agent_class_order[laneClass];
  const selectedFirst = Boolean(turn.agent && turn.agent !== "auto");
  const baseOrder = buildChatProviderOrder(chosen, repo.pickAgentOrder(), {
    classFirst,
    preferWeb: webIntent,
    // A named provider is an explicit athlete choice. A Settings route pin is
    // still eligible as fallback, but current research starts with an enabled
    // web-capable provider whenever the turn itself was auto-routed.
    preserveSelectedFirst: selectedFirst,
    definitions,
  });
  // A provider that just told us it is out of quota / credit / signed out sits out
  // until its hold lapses (src/agentAvailability.ts splitHeldProviders, the rule the
  // job rotation shares): never spawned, and past `hold_until` the next turn probes
  // it again. With EVERY provider held the turn fails fast with the calm reply below
  // instead of spawning each one to hear the same refusal. splitHeldProviders already
  // preserves the relative order of open providers, so one availability lookup per
  // provider is enough.
  const { open: openOrder, held } = splitHeldProviders(baseOrder, (name) => {
    try {
      return repo.getAgentAvailability(name);
    } catch {
      return null;
    }
  });
  if (!openOrder.length && held.length) {
    throw new ChatCompletionError(
      held.map(({ agent, hold }) => ({
        agent,
        ok: false,
        status: hold.state,
        error_class: hold.state,
        error_message: availabilityReason({
          state: hold.state as AgentFailure["state"],
          resets_at: hold.resets_at,
          window: hold.window,
        }),
      }))
    );
  }
  if (!openOrder.length) throw new Error("No agents enabled — turn one on in Settings.");
  const adaptive = !!decision;
  // The action types the prompt offers: those whose server gate holds for this turn's
  // message — the same gates, from the same inputs, applyChatActions reads after the reply.
  const turnGates = chatActionGates(chatTurnGateInputs(turn));
  const liftingNote = chatLiftingNote(turnGates);
  const staleOffer = chatStaleOffer(chatTurnGateInputs(turn), turnGates);
  // A bare yes that came too late for its offer opens nothing, so nothing gated is on offer.
  const promptActionTypes = chatPromptActionTypes(turnGates).filter(
    (type) => !staleOffer?.bare || !CHAT_ACTION_GATE_FOR[type]
  );
  // The coach/deep lanes' DATA block (settings.chat_context): the lean core whose
  // contract says to LOOK THINGS UP, or the whole snapshot with the original wording.
  // The capture lane keeps its own narrow slice and the original read contract.
  const contextMode: ChatContextMode = chatSettings.chat_context === "full" ? "full" : "lean";
  // Per lane, because a capture turn can escalate into the coach lane mid-turn.
  const leanReadsOn = (lane: ChatLane | null): boolean => (lane ?? "coach") !== "capture" && contextMode === "lean";
  const leanReads = leanReadsOn(decision?.lane ?? null);
  // Native reads need a CLI whose ONLY tools are the reads: a photo turn hands the CLI a
  // file to open, and a current-research turn needs its web search, so both stay on the
  // prompt loop (over the same lean core).
  const nativeEligible = !turn.image_path && !webIntent;
  // Agents that read natively go first on a reading lane — beside the routing policy,
  // never overriding a named agent or a chat route pin. The class order is a preference
  // the open order already carries: it ranks the native agents among themselves, but a
  // natively-reading agent is lifted past a prompt-loop one it lists first.
  // A web turn instead puts every web-capable agent first (chatWebProviderOrder): only
  // those search; a non-web agent behind them runs only if all of them failed, and then
  // says plainly it couldn't search.
  const webOrder = (): string[] => {
    const split = chatWebProviderOrder(openOrder, definitions);
    return [...split.web, ...split.fallback];
  };
  const webAgentsOpen = openOrder.filter(isWebAgent);
  let order = webTurn
    ? webOrder()
    : chatCoachReadOrder(openOrder, {
        leanReads,
        nativeEligible,
        explicit: chatTurnPinsAgent(turn.agent, chosen),
        readsNatively: (name) => resolveReadTransport(name).transport === "native_mcp",
      });
  // How THIS attempt stands toward the web, for its prompt (ChatWebPromptMode).
  const webModeFor = (name: string): ChatWebPromptMode => {
    if (webTurn) {
      return isWebAgent(name) ? { mode: "search", query: webRequest?.query || null, why: webRequest?.why || null } : { mode: "unavailable" };
    }
    return !webEscalated && webAgentsOpen.length ? { mode: "offer" } : { mode: "none_available" };
  };
  // The leash: a web attempt gets the web leash; the escalated re-run gets what is left of
  // it (never under the floor), so the whole turn stays near one web leash.
  const timeoutFor = (name: string, profile: RuntimeChatProfile): number => {
    if (!(webTurn && isWebAgent(name))) return chatTurnTimeoutMs(profile);
    return webEscalated ? chatWebEscalationTimeoutMs(profile, Date.now() - turnStartedAt) : chatWebTurnTimeoutMs(profile);
  };
  const attemptKey = (lane: ChatLane | null, name: string, profile: RuntimeChatProfile): string =>
    `${chatExecutionAttemptKey(lane, name, profile)}${webTurn ? "\0web" : ""}`;
  // The one escalation: the first answer asked for the web (always honoured), or answered an
  // outside-world question from memory — read off the reply's content only when the
  // athlete's message was an outside-world one or the reply says it could not search, and
  // never off lines naming the athlete's own races (outsideWorldReplyNeedsWeb). Only on a
  // turn that is not already a web turn, only once, and only when some open agent can search.
  let ownRaces: OwnRaceRef[] | undefined;
  const webEscalationFor = (raw: string): ChatWebSearchRequest | null => {
    if (webTurn || webEscalated || !webAgentsOpen.length) return null;
    const asked = parseChatWebSearchRequest(raw);
    if (asked) return asked;
    ownRaces ??= chatTurnOwnRaces();
    return outsideWorldReplyNeedsWeb(parseChatReply(raw).reply, { message: messageText, ownRaces }) ? { query: "", why: "" } : null;
  };
  const beginWebEscalation = (request: ChatWebSearchRequest): void => {
    webEscalated = true;
    webTurn = true;
    webRequest = request;
    order = webOrder();
    emit(id, { type: "progress", text: "Searching the web…" });
  };
  // What the reply was written under, for groundReply's outside-world pass and telemetry.
  const webOutcome = (name: string): ChatWebOutcome => ({
    mode: webTurn ? (isWebAgent(name) ? "searched" : "unavailable") : "off",
    escalated: webEscalated,
  });
  const bindings = adaptive ? chatSettings.chat_profile_bindings : {};
  // The person's Everyday / Deep work model choice governs chat too (one setting for
  // both); empty means every provider runs its own default model.
  const classBindings = chatSettings.model_class_bindings;
  const seen = new Set<string>();
  let attemptIndex = 0;
  let escalationSource: ChatLane | null = null;
  let lastErr: any = null;
  let lanePasses = 0;
  const unsupportedSeen = new Set<string>();
  // An agent whose native attach failed this turn reads over the prompt loop from then on.
  const nativeFallback = new Set<string>();
  const nativeCalls: ChatReadCall[] = [];
  let nativeRounds = 0;
  let lastPromptBytes = 0;
  // The size of the prompt the current attempt was handed, part by part (promptFor).
  let promptSizes: repo.ChatPromptSizes | null = null;
  let stablePrefix: string | undefined;
  let standingFacts: string | undefined;

  // Same pattern as listing a health-export folder: fetch pasted URLs HERE so a
  // headless CLI never reaches for curl (agy auto-denies `command` and exits
  // empty). Capture stays receipt-fast and skips the network.
  let linkedPages: ChatLinkedPage[] = [];
  const urls = (decision?.lane ?? "coach") === "capture" ? [] : extractChatHttpUrls(String(turn.message ?? ""));
  if (urls.length) {
    emit(id, { type: "progress", text: "Reading the link you sent…" });
    linkedPages = await fetchLinkedPages(urls, { signal });
  }

  const profileFor = (name: string): RuntimeChatProfile => {
    if (!decision) {
      // Legacy single profile: no lane, so no effort pin — only the everyday model, if chosen.
      const model = classBoundChatModel(name, "fast", classBindings);
      return resolveRuntimeChatProfile(definitions[name], model ? { model } : null, !!model);
    }
    const requested = resolveChatProfile(decision.lane, name, bindings, classBindings, decision.reason_codes);
    const explicitlyBound =
      Boolean((bindings as any)?.[name]?.[decision.lane]) ||
      !!classBoundChatModel(name, chatLaneBindingClass(decision.lane), classBindings);
    return resolveRuntimeChatProfile(definitions[name], requested, explicitlyBound);
  };
  const decorate = (
    attempt: ChatAgentAttempt,
    profile: ReturnType<typeof profileFor>,
    streaming: boolean,
    ttft: number | null
  ): ChatAgentAttempt => ({
    ...attempt,
    lane: decision?.lane ?? null,
    policy_version: decision?.policy_version ?? null,
    reason_codes: decision?.reason_codes ?? [],
    requested_model: profile.requested?.model ?? null,
    requested_reasoning: profile.requested?.reasoning ?? null,
    effective_reasoning: profile.effective?.reasoning ?? null,
    streaming,
    ttft_ms: ttft,
    chat_turn_id: id,
    attempt_index: ++attemptIndex,
    escalation_source: escalationSource,
  });
  const noteUnsupportedProfile = (name: string, profile: RuntimeChatProfile): void => {
    if (!profile.unsupported) return;
    const key = `${decision?.lane ?? "legacy"}\0${name}\0${profile.requested?.model ?? ""}\0${profile.requested?.reasoning ?? ""}`;
    if (unsupportedSeen.has(key)) return;
    unsupportedSeen.add(key);
    const started = Date.now();
    const attempt = decorate(
      {
        agent: name,
        ok: false,
        status: "profile_unsupported",
        error_class: "profile_unsupported",
        error_message: profile.unsupported,
      },
      profile,
      false,
      null
    );
    recordChatAttempt(attempt, started, false, false);
    attempts.push(attempt);
    emit(id, { type: "progress", text: `Using ${displayAgent(name)} defaults…` });
  };
  const escalate = (raw: string, lane: ChatLane, stream?: ReturnType<typeof createChatStreamFilter>): boolean => {
    const target = parseChatEscalationRequest(raw, lane);
    if (!target || !decision) return false;
    const updated = repo.escalateChatTurnRouting(id, target) as any;
    decision = updated?.routing ?? decision;
    stream?.reset();
    if (!stream) emit(id, { type: "reset" });
    emit(id, { type: "routing", routing: decision as ChatRoutingDecision });
    escalationSource = lane;
    return true;
  };

  // ---------- coach reads, per attempt ----------
  // The transport THIS attempt reads over: native only on a reading lane, for an agent
  // whose agents.json read_tools declares it, until its attach fails once this turn.
  const transportFor = (name: string, lane: ChatLane | null): ResolvedCoachReadTransport => {
    const promptLoop: ResolvedCoachReadTransport = { transport: "prompt_loop", spec: null };
    if (!nativeEligible || webTurn || !leanReadsOn(lane) || nativeFallback.has(name)) return promptLoop;
    try {
      return resolveReadTransport(name);
    } catch {
      return promptLoop;
    }
  };
  // The prompt loop's suffix (the native contract has its own slot: promptFor).
  const readSuffix = (transport: ResolvedCoachReadTransport, lane: ChatLane | null): string => {
    if (transport.transport === "native_mcp") return "";
    // A web turn drops the look-it-up contract: it would pull the model toward the
    // athlete's own history on a question about the outside world.
    if (webTurn) return chatWebTurnReadNote();
    const mode: ChatContextMode = leanReadsOn(lane) ? "lean" : "full";
    return chatReadPromptSuffix(readState, readExhausted, mode, lane, lane === "capture" && contextMode === "lean");
  };
  // Whether a completed run is a coach-read protocol turn. On a web turn the prompt offers
  // no reads, so a coach_read request is never run: it is re-asked once for a plain reply,
  // exactly like a malformed one, so its JSON can never ship as the reply.
  const readTurnOf = (raw: string, transport: ResolvedCoachReadTransport): ChatReadTurnClass => {
    if (readExhausted || transport.transport === "native_mcp") return { kind: "none" };
    const cls = classifyChatReadTurn(raw);
    return webTurn && cls.kind === "query" ? { kind: "malformed" } : cls;
  };
  const readTelemetry = (transport: ResolvedCoachReadTransport, prompt: string, calls: number) => ({
    read_transport: transport.transport,
    read_calls: calls,
    prompt_bytes: Buffer.byteLength(prompt, "utf8"),
    prompt_parts: promptSizes,
  });
  // One native attempt: start the per-run listener, launch with its attach args, close it
  // whatever happens. `attachFailed` means the native transport itself did not work — the
  // listener would not start, or the CLI exited without a reply having never reached it —
  // and the caller then retries the SAME agent once on the prompt loop. A busy host, a
  // Stop, a timeout or a provider's own refusal are not attach failures.
  const runNative = async (
    name: string,
    transport: ResolvedCoachReadTransport,
    timeoutMs: number,
    launch: (extras: NativeLaunchExtras) => Promise<AgentResult>
  ): Promise<{ res: AgentResult | null; error: any; attachFailed: boolean; calls: ChatReadCall[]; connected: boolean }> => {
    let listener: CoachReadMcpListener;
    try {
      listener = await startReadListener({
        run_id: readRunId,
        op: "chat",
        signal,
        // The run may first wait up to its own timeout for a spawn permit, then run for
        // its timeout: the first TTL covers both, and the permit re-arms it (below).
        ttlMs: 2 * timeoutMs + LISTENER_TTL_MARGIN_MS,
        budget: NATIVE_COACH_READ_BUDGET,
        chatBeforeId,
      });
    } catch (e) {
      if (signal.aborted) throw e;
      log.warn(`[coach-read] turn#${id} native listener failed for ${name} (${diagnosticErrorName(e)}); prompt loop`);
      return { res: null, error: e, attachFailed: true, calls: [], connected: false };
    }
    let res: AgentResult | null = null;
    let error: any = null;
    try {
      const ready = listener;
      res = await launch({
        ...coachReadLaunchExtras(transport, { url: ready.url }),
        onPermit: () => ready.rearm(timeoutMs + LISTENER_TTL_MARGIN_MS),
      });
    } catch (e) {
      error = e;
    } finally {
      try {
        await listener.close();
      } catch {
        /* a listener that will not close is swept by its TTL */
      }
    }
    const calls = listener.gate.calls.map(({ tool, ms, bytes, ok }) => ({ tool, ms, bytes, ok }));
    const connected = listener.gate.requests > 0;
    if (error && (signal.aborted || isAgentBusyError(error))) return { res, error, attachFailed: false, calls, connected };
    let attachFailed = false;
    // A thrown run is never an attach failure: it is a timeout, a CLI that is not
    // installed (spawn ENOENT) or a sign-in error, and the prompt loop would meet the same
    // thing — so the one fallback launch is not spent on it.
    if (!connected && !error) {
      if (res) {
        const classified = classifyChatAgentResult(name, res);
        // The CLI refused the flags or never reached the server: no reply, nothing read,
        // and not a quota / sign-in / model refusal (those rotate like any other).
        attachFailed =
          !!classified && ["error", "empty_reply"].includes(classified.status) && !String(res.raw ?? "").includes(CHAT_REPLY_SENTINEL);
      }
    }
    // A native run that answered in the prompt loop's JSON protocol has no loop to run it:
    // treat it as the transport not working and re-ask over the prompt loop.
    if (!attachFailed && res && !error && classifyChatReadTurn(String(res.raw ?? "")).kind !== "none") attachFailed = true;
    if (attachFailed) log.warn(`[coach-read] turn#${id} native attach failed for ${name}; retrying once on the prompt loop`);
    return { res, error, attachFailed, calls, connected };
  };
  // A native run's reads count against the turn's ONE read budget: a fallback to the
  // prompt loop continues from what was already spent rather than a fresh 6 calls /
  // 256 KB, so a single turn can never pull the native and the prompt-loop totals both.
  const noteNative = (calls: ChatReadCall[]): void => {
    if (!calls.length) return;
    nativeCalls.push(...calls);
    nativeRounds++;
    readState.calls += calls.length;
    readState.bytes += calls.reduce((sum, call) => sum + (call.ok ? call.bytes : 0), 0);
    if (readState.calls >= CHAT_READ_MAX_CALLS || readState.bytes >= COACH_READ_ORDINARY_MAX_BYTES) readExhausted = true;
  };
  // A busy host is not this agent's failure, and every other agent would queue for the
  // same process-wide permit: record it as what it is, stop the rotation, and hand the
  // typed error up — the worker defers the TURN and retries it (deferBusyChatTurn).
  const stopIfBusy = (e: any, attempt: ChatAgentAttempt): void => {
    if (!isAgentBusyError(e)) return;
    attempt.status = "agent_busy";
    attempt.error_class = "agent_busy";
    attempt.error_message = "No agent slot was free on this server";
    throw e;
  };
  const turnReads = (transport: ResolvedCoachReadTransport): ChatReadTelemetry => {
    const reads = emptyChatReadTelemetry(transport.transport);
    reads.calls = [...nativeCalls, ...readState.log];
    reads.rounds = nativeRounds + readState.rounds;
    reads.total_bytes = reads.calls.reduce((sum, call) => sum + (call.ok ? call.bytes : 0), 0);
    if (nativeFallback.size) reads.native_fallback = true;
    return reads;
  };

  laneLoop: while (true) {
    if (signal.aborted) throw new Error("canceled");
    lanePasses++;
    // Three lane passes (capture → coach → deep), plus the one web re-run when it happened.
    if (lanePasses > 3 + (webEscalated ? 1 : 0)) {
      throw new ChatCompletionError(attempts, "Adaptive routing exceeded the bounded lane count");
    }
    const lane = decision?.lane ?? null;
    // Rebuilt on every lane pass (an escalation re-prompts), always with the SAME action
    // types: the gates read the turn's message, never its lane. Within a pass, one build
    // per web mode: on a web turn a web-capable agent gets the search block and a non-web
    // fallback the "couldn't search" one.
    const partsByWeb = new Map<string, ChatPromptParts>();
    const promptPartsFor = (web: ChatWebPromptMode): ChatPromptParts => {
      const key = JSON.stringify(web);
      let parts = partsByWeb.get(key);
      if (!parts) {
        const lines = lane === "capture" ? talk.capture : talk.coach;
        parts = buildChatPromptParts(lines, turn.message || "(no text — see the attached photo)", turn.image_path || undefined, {
          ...(lane ? { lane } : {}),
          olderMessages: talk.older,
          ...(linkedPages.length ? { linkedPages } : {}),
          datedWeek: readTurnWeek,
          context: contextMode,
          actionTypes: promptActionTypes,
          ...(liftingNote ? { lifting: liftingNote } : {}),
          ...(staleOffer ? { staleOffer } : {}),
          web,
        });
        const mealId = turnMealId(turn);
        if (mealId) parts = { ...parts, tail: parts.tail + "\n" + attachedMealPrompt(mealId) };
        partsByWeb.set(key, parts);
      }
      return parts;
    };
    // The attempt's whole prompt: the native contract sits in its slot ahead of the
    // volatile blocks; the prompt loop's contract (and its results) follow DATA.
    const promptFor = (transport: ResolvedCoachReadTransport, name: string): string => {
      const parts = promptPartsFor(webModeFor(name));
      const native = transport.transport === "native_mcp";
      const suffix = readSuffix(transport, lane);
      promptSizes = chatPromptSizes(parts, native, suffix);
      stablePrefix = chatStablePrefix(parts, native);
      standingFacts = stablePrefix ? parts.standing : undefined;
      return composeChatAttemptPrompt(parts, native, suffix);
    };

    // Walk the ordered providers, streaming ANY provider that supports it (claude,
    // antigravity, grok — not just order[0]) so a fallback after codex or a failed
    // primary still streams live tokens instead of blocking one-shot. Each equivalent
    // provider/profile tuple is tried at most once per lane; read follow-ups re-run the
    // SAME agent (inner loop) without re-consulting `seen`. A native-transport agent
    // reads inside its one run; a failed attach re-runs it once on the prompt loop.
    for (let orderIdx = 0; orderIdx < order.length; orderIdx++) {
      const name = order[orderIdx];
      if (signal.aborted) throw new Error("canceled");
      const profile = profileFor(name);
      noteUnsupportedProfile(name, profile);
      const key = attemptKey(lane, name, profile);
      if (seen.has(key)) continue;
      seen.add(key);

      if (supportsStream(name)) {
        // Inner loop: re-run the SAME streaming agent for each read follow-up, then stream the reply.
        while (true) {
          const transport = transportFor(name, lane);
          const streamPrompt = promptFor(transport, name);
          lastPromptBytes = Buffer.byteLength(streamPrompt, "utf8");
          const started = Date.now();
          let ttft: number | null = null;
          const stream = createChatStreamFilter((event) => {
            if (event.type === "delta" && event.text && ttft == null) ttft = Date.now() - started;
            emit(id, event);
          });
          streamFilters.set(id, stream);
          const timeoutMs = timeoutFor(name, profile);
          const streamOnce = (extras: NativeLaunchExtras = {}) =>
            runStreamingDep(name, streamPrompt, {
              signal,
              timeoutMs,
              tools: extras.tools ?? toolsFor(name),
              ...(extras.mcpConfigArgs ? { mcpConfigArgs: extras.mcpConfigArgs } : {}),
              ...(extras.onPermit ? { onPermit: extras.onPermit } : {}),
              // The athlete is watching this stream: it takes the spawn cap's reserved
              // interactive permit rather than queueing behind batch lanes.
              priority: "interactive",
              ...(stablePrefix ? { stablePrefix, standingFacts } : {}),
              op: lane ? `chat:${lane}` : "chat",
              ...(profile.execution ?? {}),
              onProgress: stream.progress,
              onDelta: stream.push,
            });
          let nativeCallCount = 0;
          try {
            let res: AgentResult;
            if (transport.transport === "native_mcp") {
              const native = await runNative(name, transport, timeoutMs, streamOnce);
              noteNative(native.calls);
              nativeCallCount = native.calls.length;
              if (native.attachFailed) {
                stream.reset();
                const attempt = decorate(
                  {
                    agent: name,
                    ok: false,
                    status: "read_attach_failed",
                    error_class: "read_attach_failed",
                    error_message: "Native coach reads did not attach; retrying on the prompt loop",
                    exit_code: native.res?.code ?? null,
                    failure_tail: native.res?.failure_tail ?? null,
                    ...usageColumns(native.res?.usage),
                    ...readTelemetry(transport, streamPrompt, nativeCallCount),
                  },
                  profile,
                  true,
                  ttft
                );
                recordChatAttempt(attempt, started, false, false);
                attempts.push(attempt);
                nativeFallback.add(name);
                readPhase("Reviewing your history…");
                continue; // the SAME agent, once, over the prompt loop
              }
              if (native.error) throw native.error;
              res = native.res as AgentResult;
              if (!String(res.raw ?? "").trim() && res.code === 0 && !signal.aborted) {
                // Connected, then answered nothing: the run's listener is closed, so it is
                // retried the way an attach failure is — the SAME agent, once, on the prompt loop.
                stream.reset();
                const attempt = decorate(
                  {
                    agent: name,
                    ok: false,
                    status: "empty_reply",
                    error_class: "empty_reply",
                    error_message: "Agent returned no reply",
                    exit_code: res.code,
                    ...usageColumns(res.usage),
                    ...readTelemetry(transport, streamPrompt, nativeCallCount),
                  },
                  profile,
                  true,
                  ttft
                );
                recordChatAttempt(attempt, started, false, false);
                attempts.push(attempt);
                nativeFallback.add(name);
                continue;
              }
            } else {
              res = await streamOnce();
            }
            stream.finish();
            const raw = String(res.raw ?? "");
            if (lane && parseChatEscalationRequest(raw, lane)) {
              const attempt = decorate(
                {
                  agent: name,
                  ok: true,
                  status: "escalated",
                  exit_code: res.code,
                  ...usageColumns(res.usage),
                  ...readTelemetry(transport, streamPrompt, nativeCallCount),
                },
                profile,
                true,
                ttft
              );
              attempt.escalation_source = lane;
              recordChatAttempt(attempt, started, true, false);
              attempts.push(attempt);
              escalate(raw, lane, stream);
              continue laneLoop;
            }
            const readTurn = readTurnOf(raw, transport);
            if (readTurn.kind === "query") {
              const attempt = decorate(
                {
                  agent: name,
                  ok: true,
                  status: "reading_data",
                  exit_code: res.code,
                  ...usageColumns(res.usage),
                  ...readTelemetry(transport, streamPrompt, 0),
                },
                profile,
                true,
                ttft
              );
              const callsBefore = readState.calls;
              const outcome = await runChatReadRound(readState, readTurn.query, {
                runId: readRunId,
                signal,
                chatBeforeId,
                execute: executeCoachRead,
              });
              attempt.read_calls = readState.calls - callsBefore;
              recordChatAttempt(attempt, started, true, false);
              attempts.push(attempt);
              stream.reset(); // the protocol turn streamed nothing (no reply marker) — clear the bubble
              readPhase("Reviewing your history…");
              if (outcome === "stop") readExhausted = true;
              continue; // re-stream the same agent with the verified results (or, if exhausted, plain)
            }
            if (readTurn.kind === "malformed") {
              // A coach_read-shaped turn that failed normalization must never be accepted
              // as the reply (raw protocol JSON would leak into the bubble). Drop the read
              // contract and re-stream the SAME agent once for a plain reply. Bounded:
              // readExhausted stops the next pass from detecting a read at all.
              const attempt = decorate(
                {
                  agent: name,
                  ok: true,
                  status: "read_malformed",
                  exit_code: res.code,
                  ...usageColumns(res.usage),
                  ...readTelemetry(transport, streamPrompt, 0),
                },
                profile,
                true,
                ttft
              );
              recordChatAttempt(attempt, started, true, false);
              attempts.push(attempt);
              stream.reset(); // the malformed protocol JSON never earns the bubble
              readExhausted = true;
              readPhase("Reviewing your history…");
              continue;
            }
            const classified = classifyChatAgentResult(name, res);
            const webAsk = classified ? null : webEscalationFor(raw);
            const attempt = decorate(
              {
                ...(classified ?? {
                  agent: name,
                  ok: true,
                  status: webAsk ? "web_escalated" : "ok",
                  exit_code: res.code,
                  ...usageColumns(res.usage),
                }),
                ...readTelemetry(transport, streamPrompt, nativeCallCount),
              },
              profile,
              true,
              ttft
            );
            recordChatAttempt(attempt, started, !classified, false);
            attempts.push(attempt);
            if (webAsk) {
              stream.reset(); // a from-memory answer (or the bare request) never stays in the bubble
              beginWebEscalation(webAsk);
              continue laneLoop;
            }
            if (!classified)
              return { agent: name, raw, attempts, datedWeek: turnWeek, reads: turnReads(transport), promptBytes: lastPromptBytes, web: webOutcome(name) };
            lastErr = new Error(`${name}: ${classified.error_message || classified.error_class || classified.status}`);
          } catch (e: any) {
            if (signal.aborted) throw e;
            const attempt = decorate(
              { ...classifyChatException(name, e), ...readTelemetry(transport, streamPrompt, nativeCallCount) },
              profile,
              true,
              ttft
            );
            attempts.push(attempt);
            try {
              stopIfBusy(e, attempt);
            } finally {
              recordChatAttempt(attempt, started, false, false);
            }
            lastErr = e;
          }
          stream.reset();
          if (orderIdx + 1 < order.length) stream.progress("Trying another route…");
          break; // streaming produced no reply → try next provider in order
        }
        continue;
      }

      // Non-streaming provider (e.g. codex): one-shot path.
      while (true) {
        const transport = transportFor(name, lane);
        const runPrompt = promptFor(transport, name);
        lastPromptBytes = Buffer.byteLength(runPrompt, "utf8");
        const started = Date.now();
        const timeoutMs = timeoutFor(name, profile);
        const runOnce = (promptText: string, extras: NativeLaunchExtras = {}) =>
          runAgentDep(name, promptText, {
            signal,
            timeoutMs,
            tools: extras.tools ?? toolsFor(name),
            ...(extras.mcpConfigArgs ? { mcpConfigArgs: extras.mcpConfigArgs } : {}),
            ...(extras.onPermit ? { onPermit: extras.onPermit } : {}),
            priority: "interactive",
            ...(stablePrefix ? { stablePrefix, standingFacts } : {}),
            op: lane ? `chat:${lane}` : "chat",
            ...(profile.execution ?? {}),
          });
        let nativeCallCount = 0;
        try {
          emit(id, { type: "progress", text: "Asking the coach…" });
          let res: AgentResult;
          if (transport.transport === "native_mcp") {
            const native = await runNative(name, transport, timeoutMs, (extras) => runOnce(runPrompt, extras));
            noteNative(native.calls);
            nativeCallCount = native.calls.length;
            if (native.attachFailed) {
              const attempt = decorate(
                {
                  agent: name,
                  ok: false,
                  status: "read_attach_failed",
                  error_class: "read_attach_failed",
                  error_message: "Native coach reads did not attach; retrying on the prompt loop",
                  exit_code: native.res?.code ?? null,
                  failure_tail: native.res?.failure_tail ?? null,
                  ...usageColumns(native.res?.usage),
                  ...readTelemetry(transport, runPrompt, nativeCallCount),
                },
                profile,
                false,
                null
              );
              recordChatAttempt(attempt, started, false, false);
              attempts.push(attempt);
              nativeFallback.add(name);
              readPhase("Reviewing your history…");
              continue; // the SAME agent, once, over the prompt loop
            }
            if (native.error) throw native.error;
            res = native.res as AgentResult;
          } else {
            res = await runOnce(runPrompt);
          }
          let raw = String(res.raw ?? "");
          let retriedEmpty = false;
          if (!raw.trim() && res.code === 0 && !signal.aborted && transport.transport === "native_mcp") {
            // The run's listener is already closed, so an empty native reply is retried the
            // way an attach failure is: the SAME agent, once, over the prompt loop.
            const attempt = decorate(
              {
                agent: name,
                ok: false,
                status: "empty_reply",
                error_class: "empty_reply",
                error_message: "Agent returned no reply",
                exit_code: res.code,
                ...usageColumns(res.usage),
                ...readTelemetry(transport, runPrompt, nativeCallCount),
              },
              profile,
              false,
              null
            );
            recordChatAttempt(attempt, started, false, false);
            attempts.push(attempt);
            nativeFallback.add(name);
            continue;
          }
          if (!raw.trim() && res.code === 0 && !signal.aborted) {
            retriedEmpty = true;
            const empty = res.usage;
            res = await runOnce(runPrompt + EMPTY_CHAT_RETRY_SUFFIX);
            res = { ...res, usage: addAgentUsage(empty, res.usage) };
            raw = String(res.raw ?? "");
          }
          if (lane && parseChatEscalationRequest(raw, lane)) {
            const attempt = decorate(
              {
                agent: name,
                ok: true,
                status: "escalated",
                exit_code: res.code,
                ...usageColumns(res.usage),
                ...readTelemetry(transport, runPrompt, nativeCallCount),
              },
              profile,
              false,
              null
            );
            attempt.escalation_source = lane;
            recordChatAttempt(attempt, started, true, retriedEmpty);
            attempts.push(attempt);
            escalate(raw, lane);
            continue laneLoop;
          }
          const readTurn = readTurnOf(raw, transport);
          if (readTurn.kind === "query") {
            const attempt = decorate(
              {
                agent: name,
                ok: true,
                status: "reading_data",
                exit_code: res.code,
                ...usageColumns(res.usage),
                ...readTelemetry(transport, runPrompt, 0),
              },
              profile,
              false,
              null
            );
            const callsBefore = readState.calls;
            const outcome = await runChatReadRound(readState, readTurn.query, {
              runId: readRunId,
              signal,
              chatBeforeId,
              execute: executeCoachRead,
            });
            attempt.read_calls = readState.calls - callsBefore;
            recordChatAttempt(attempt, started, true, retriedEmpty);
            attempts.push(attempt);
            readPhase("Reviewing your history…");
            if (outcome === "stop") readExhausted = true;
            continue; // re-run the same agent with the verified results
          }
          if (readTurn.kind === "malformed") {
            // A coach_read-shaped turn that failed normalization must never be accepted
            // as the reply. Drop the read contract and re-run the SAME agent once for a
            // plain reply. Bounded: readExhausted stops the next pass detecting a read.
            const attempt = decorate(
              {
                agent: name,
                ok: true,
                status: "read_malformed",
                exit_code: res.code,
                ...usageColumns(res.usage),
                ...readTelemetry(transport, runPrompt, 0),
              },
              profile,
              false,
              null
            );
            recordChatAttempt(attempt, started, true, retriedEmpty);
            attempts.push(attempt);
            readExhausted = true;
            readPhase("Reviewing your history…");
            continue;
          }
          const classified = classifyChatAgentResult(name, res);
          const webAsk = classified ? null : webEscalationFor(raw);
          const attempt = decorate(
            {
              ...(classified ?? {
                agent: name,
                ok: true,
                status: webAsk ? "web_escalated" : "ok",
                exit_code: res.code,
                ...usageColumns(res.usage),
              }),
              ...readTelemetry(transport, runPrompt, nativeCallCount),
            },
            profile,
            false,
            null
          );
          recordChatAttempt(attempt, started, !classified, retriedEmpty);
          attempts.push(attempt);
          if (webAsk) {
            emit(id, { type: "reset" });
            beginWebEscalation(webAsk);
            continue laneLoop;
          }
          if (!classified)
            return { agent: name, raw, attempts, datedWeek: turnWeek, reads: turnReads(transport), promptBytes: lastPromptBytes, web: webOutcome(name) };
          lastErr = new Error(`${name}: ${classified.error_message || classified.error_class || classified.status}`);
        } catch (e: any) {
          if (signal.aborted) throw e;
          lastErr = e;
          const attempt = decorate(
            { ...classifyChatException(name, e), ...readTelemetry(transport, runPrompt, nativeCallCount) },
            profile,
            false,
            null
          );
          attempts.push(attempt);
          try {
            stopIfBusy(e, attempt);
          } finally {
            recordChatAttempt(attempt, started, false, false);
          }
        }
        break;
      }
    }
    throw new ChatCompletionError(attempts, lastErr?.message || "No distinct execution profile remained");
  }
}

// User-requested Stop. Flips the turn state first (so the worker's catch knows
// not to write an error reply), then aborts any live subprocess, then emits the
// terminal event. No-op if the turn already finished. Returns the turn or null.
export function cancelTurn(id: number) {
  const turn = repo.cancelChatTurn(id);
  if (!turn) return null;
  try {
    controllers.get(id)?.abort();
  } catch {
    /* not running */
  }
  emit(id, { type: "canceled", turn });
  return turn;
}

// Shutdown helper: abort every live chat subprocess so a redeploy/SIGTERM stops
// cleanly instead of orphaning CLIs. Durable recovery (recoverChatTurns) still
// re-handles any interrupted 'running' row on the next boot.
export function abortAllTurns() {
  for (const c of controllers.values()) {
    try {
      c.abort();
    } catch {
      /* not running */
    }
  }
}

// Crash recovery (boot): mark interrupted 'running' turns errored (their actions
// may have partially applied — re-running risks duplicates) and re-enqueue the
// 'queued' ones that never started. Mirrors recoverPendingEnrich.
export function recoverChatTurns(): { requeued: number; interrupted: number } {
  const { requeue, interrupted } = repo.recoverChatTurns();
  for (const id of requeue) enqueueChatTurn(id);
  if (requeue.length || interrupted) {
    log.info(`[chat] recovered ${requeue.length} queued + ${interrupted} interrupted turn(s).`);
  }
  return { requeued: requeue.length, interrupted };
}

// ---------- pasted-lab confirm draft (propose→apply for a bulk lab paste) ----------
// A big pasted lab panel is a substantial write, so it follows the propose→apply idiom
// instead of the immediate-apply safe path: it's persisted as a pending_confirm health
// document (its raw text on disk, NO markers extracted yet, so it never leaks into the
// marker history) that the user CONFIRMS in chat. Confirming routes it through the
// completeness-first, Claude-first health ingest (enrich.ts → pickHealthAgentOrder) —
// the same reliable transcription the Health tab's paste box uses. A small inline
// mention ("my ldl was 90") stays on the immediate path.
//
// Threshold: reuse repo.estimateMarkerCandidates over the raw message (a bulk value-
// per-line export), OR the count of markers the chat agent already extracted (covers a
// one-line-per-marker / inline paste the line estimate misses). Either clearing the bar
// makes it a draft.
export const CHAT_LAB_CONFIRM_MIN = 8;
export function isSubstantialLabPaste(text: string | null | undefined, agentMarkerCount = 0): boolean {
  let estimate = 0;
  try {
    estimate = repo.estimateMarkerCandidates(String(text ?? ""));
  } catch {
    estimate = 0;
  }
  return estimate >= CHAT_LAB_CONFIRM_MIN || agentMarkerCount >= CHAT_LAB_CONFIRM_MIN;
}

export interface LabConfirmDraft {
  id: number;
  marker_estimate: number;
  summary: string | null;
  kind: string | null;
}

// Persist a substantial pasted lab as a pending_confirm health document and return the
// meta descriptor the chat surface renders a one-tap Confirm from. The raw text lands on
// disk (mirroring the Health tab's paste), and the chat agent's inline markers are stashed
// under parsed.pending_markers — a NON-leaking key (getMarkerHistory reads parsed.markers)
// used only as the graceful-degrade fallback when confirm can't reach a transcriber.
// Returns null on a write failure so the caller can fall back to the immediate apply.
function persistPendingLabDraft(
  a: { markers?: unknown; summary?: unknown; doc_date?: unknown; kind?: string },
  message: string,
  estimate: number
): LabConfirmDraft | null {
  const text = String(message ?? "");
  const markers = Array.isArray(a?.markers) ? a.markers : [];
  try {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    const name = `${crypto.randomUUID()}.txt`;
    const filePath = path.join(UPLOADS_DIR, name);
    fs.writeFileSync(filePath, Buffer.from(text.slice(0, 400000), "utf8"));
    const summary = stringOrNull(a?.summary);
    const pending: Record<string, unknown> = {};
    if (markers.length) pending.pending_markers = markers;
    if (summary) pending.pending_summary = summary;
    const doc = repo.addHealthDocument({
      kind: (a?.kind ?? "other") as string,
      doc_date: stringOrNull(a?.doc_date),
      original_name: "Pasted results (chat)",
      mime: "text/plain",
      file_path: filePath,
      parsed_json: Object.keys(pending).length ? pending : null,
      summary,
      enrichment_status: "pending_confirm",
    }) as { id?: unknown; kind?: unknown } | null;
    if (!doc || typeof doc.id !== "number") return null;
    return {
      id: doc.id,
      marker_estimate: Math.max(estimate, markers.length),
      summary,
      kind: typeof doc.kind === "string" ? doc.kind : ((a?.kind as string) ?? null),
    };
  } catch (e: unknown) {
    log.error(`[chat] failed to persist pending lab draft: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

// The athlete's stored bodyweight, so a unitless bare number filed as an activity
// is only read as a weigh-in when it sits near it. Absent or unreadable is null.
function storedBodyweightLb(): number | null {
  try {
    const weight = Number(repo.getProfile()?.weight_lb);
    return Number.isFinite(weight) && weight > 0 ? weight : null;
  } catch {
    return null;
  }
}

// A chat correction in ROWS ("oh and 40 g of avocado", "it was two slices", "no
// cheese"): the rows that join or change plus the items to drop, amended over the
// SAME note's stored rows (src/foodCapture.ts amendFoodIngredients) into the full
// list updateFoodNote recomputes from. Null when the action named no rows, or the
// note is gone (updateFoodNote then answers not-found). A meal stored with only a
// flat `items` list (the older shape) carries those names as rows with no numbers of
// their own, so the correction never drops what was already logged.
function foodAmendment(id: number, a: { ingredients?: unknown; remove_items?: unknown }): unknown[] | null {
  const changes = Array.isArray(a.ingredients) ? a.ingredients : [];
  const remove = Array.isArray(a.remove_items) ? a.remove_items : a.remove_items == null ? [] : [a.remove_items];
  if (!changes.length && !remove.length) return null;
  const note = repo.getFoodNote(id) as any;
  if (!note) return null;
  const parsed = note.parsed && typeof note.parsed === "object" ? note.parsed : {};
  const hasRows = Array.isArray(parsed.ingredients) && parsed.ingredients.length > 0;
  const base =
    !hasRows && Array.isArray(parsed.items)
      ? { ...parsed, ingredients: parsed.items.map((item: unknown) => ({ item: String(item ?? "") })) }
      : parsed;
  const amended = amendFoodIngredients(base, changes, remove);
  return amended;
}

// "Delete the plum", "I never had that", "that's a duplicate": the athlete taking an entry back.
const TAKES_FOOD_BACK =
  /\b(?:delete|remove|erase|scrap|undo|drop|get\s+rid\s+of|duplicate\w*|twice|by\s+mistake|take\b.{0,40}\b(?:off|out)|(?:never|did\s*n['’]?t|did\s+not)\s+(?:actually\s+)?(?:had?|have|ate|eat|drink|drank))\b|^\s*(?:yes|yep|yeah|sure|ok(?:ay)?|go\s+ahead|please\s+do|do\s+it)\b/i;

// The coach's own "which one?" about a removal, in whatever order it was worded.
const askedWhichFood = (text: string) =>
  /\bwhich\b[^?]*\?/i.test(text) && /\b(?:tak(?:e|en|ing)|off|remov\w*|delet\w*|go|gone)\b/i.test(text);

// The whole entry comes off when they asked for that and the action says so, or leaves
// nothing in it. Null when this is an ordinary amendment.
function foodEntryRemoval(
  note: any,
  a: { remove?: unknown; remove_items?: unknown; kcal?: unknown },
  rows: unknown[] | null,
  message: string | null | undefined,
  prior: () => string
): Record<string, unknown> | null {
  if (!note) return null;
  // "The lunch one" answers the coach's own "which one should I take off?".
  const said = prior();
  const question = askedWhichFood(said) ? said : null;
  const asked = question != null || TAKES_FOOD_BACK.test(String(message ?? ""));

  const emptied = rows ? rows.length === 0 : a.kcal != null && Number(a.kcal) === 0;
  if (a.remove !== true && !(asked && emptied)) {
    // One item off a meal, when two meals carry it and the words name neither.
    if (!Array.isArray(a.remove_items) || !a.remove_items.length || !/\b(?:delete|remove|erase)\b/i.test(String(message ?? ""))) return null;
    const fits = ambiguousFoodRemoval(Number(note.id), message, question);
    return fits ? { error: "not removed: more than one entry fits, ask which", id: note.id, which: whichFoodQuestion(fits) } : null;
  }
  if (!asked) return { error: "not removed: they did not ask for the entry to go", id: note.id };
  const items = (Array.isArray(note.parsed?.ingredients) ? note.parsed.ingredients : []).map((row: any) =>
    String(row?.item ?? "").toLowerCase()
  );
  const named = concreteFoodWords(message).map((word) => word.toLowerCase().replace(/s$/, ""));
  const hit = items.filter((item: string) => named.some((word) => item.includes(word)));
  if (!emptied && hit.length && hit.length < items.length) {
    return { error: "not removed: they named one item of this meal, use remove_items", id: note.id };
  }
  const which = ambiguousFoodRemoval(Number(note.id), message, question);
  if (which) return { error: "not removed: more than one entry fits, ask which", id: note.id, which: whichFoodQuestion(which) };
  return removeFoodEntry(Number(note.id), message) ?? { error: "not found", id: note.id };
}

// ---------- the per-turn action gates ----------
// Eight action types are refused after the reply unless the athlete's own message (or
// their yes to the coach's own offer) authorizes them. Each predicate depends only on
// the turn's message, its photo and the chat log BEFORE the message, so it is computed
// ONCE, by this one function, for both doors: the prompt (chatPromptActionTypes leaves
// out the shape and guidance of an action the server would refuse this turn) and the
// gate in applyChatActions. Never a second copy of any predicate.
// revert_decision is deliberately NOT here: its gate also reads the id the reply names,
// which only exists after the reply, so its shape is always rendered.
export interface ChatActionGateInputs {
  message?: string | null;
  imagePath?: string | null;
  userMessageId?: number | null;
  // Test seam: the coach's immediately preceding message (see applyChatActions).
  priorAssistant?: { message?: string | null; drafted?: boolean; asksPermanent?: number; madeSwap?: number; asksWhich?: boolean };
}

export interface ChatActionGates {
  foodOnly: boolean;
  /** One lift or one day moved: asked for, or their answer to the coach's own offer. A dinner is a reason, not a meal. */
  moveTraining: boolean;
  trainingDrive: boolean;
  nutritionTarget: boolean;
  strengthObjective: boolean;
  /** The lift goal their words drop / ask to have back (strengthGoalWords.ts); null is a closed gate. */
  strengthGoalDrop: StrengthGoalWords | null;
  strengthGoalRestore: StrengthGoalWords | null;
  symptomReport: boolean;
  symptomResolve: boolean;
  flagTrainingStructure: boolean;
  planRestructure: boolean;
  /** An ask to start/open today's session: admits start_session only. */
  startSession: boolean;
  /** An ask to build/change today's session: admits today_session (and start_session). */
  todaySession: boolean;
  /** Their words may say something that changes how food is set (flag_food_care). */
  foodCare: boolean;
  /**
   * What their own words say about lifting (a lasting statement, never a pause). "confirm":
   * someone who trains may have said they don't lift; the coach asks, nothing is stored.
   */
  lifting: LiftingStatement | "confirm" | null;
}

export function chatActionGates(inputs: ChatActionGateInputs): ChatActionGates {
  const message = inputs.message ?? "";
  const foodOnly = isFoodOnlyTurn(message, inputs.imagePath);
  // Read only when a message needs it (a bare yes), and at most once.
  let prior: { message?: string | null; drafted?: boolean } | null = null;
  const priorMessage = () => (prior ??= inputs.priorAssistant ?? priorAssistantContext(inputs.userMessageId)).message;
  // A go-ahead ("yes, set it up") reads the coach's message before it, once: "build" after
  // a laid-out session or an offer to set one up, "open" after an offer only to open it.
  const saidYes = carriesPlanApplyAffirmation(message) || carriesDriveAffirmation(message);
  const goAhead =
    !foodOnly && saidYes
      ? todaySessionGoAhead(message, priorMessage())
      : null;
  return {
    foodOnly,
    foodCare: mayCarryCareFlag(message),
    moveTraining: asksToMoveTrainingInContext(message, priorMessage),
    // The training drive is the athlete's own stance: only their sentence sets it — or
    // their plain "yes" right after the coach ASKED whether to push (the coach's previous
    // message offering it, e.g. relaying the open push offer). A bare "yes" with no such
    // question before it answers something else and sets nothing.
    trainingDrive:
      !foodOnly &&
      hasExplicitTrainingDriveIntentInContext(message, {
        priorCoachMessage: carriesDriveAffirmation(message) ? priorMessage() : null,
      }),
    // The calorie target is the athlete's own number (the same door as the Fuel card's
    // edit): their sentence asks for it, or their plain yes answers the coach's offer of
    // one. A coach that decides on its own to move it is nutrition_checkin's job, not chat's.
    nutritionTarget: hasExplicitNutritionTargetIntentInContext(message, {
      priorCoachMessage:
        carriesDriveAffirmation(message) || carriesPlanApplyAffirmation(message) ? priorMessage() : null,
    }),
    strengthObjective: !foodOnly && hasExplicitStrengthObjectiveIntent(message),
    strengthGoalDrop: foodOnly ? null : strengthGoalDropInContext(message, priorMessage, saidYes),
    strengthGoalRestore: foodOnly ? null : strengthGoalRestoreInContext(message, priorMessage, saidYes),
    symptomReport: hasExplicitSymptomReportIntent(message),
    symptomResolve: hasExplicitSymptomResolveIntent(message),
    flagTrainingStructure: flagTrainingStructureAuthorized(message),
    planRestructure:
      !foodOnly &&
      (hasExplicitPlanEditIntent(message) || (asksForFirstLiftingPlan(message) && !hasPlannedTraining())),
    // Today's session is opened or built only on the athlete's ask, and the two asks are
    // different licences. "Let's start today's session" opens what is there (startSession:
    // start_session only); "make it a full upper body today" builds or changes it
    // (todaySession: today_session, and start_session beside it). Their go-ahead right
    // after the coach laid a session out or offered to set one up is a build; right after
    // the coach only offered to open it, an open.
    startSession: !foodOnly && (hasExplicitStartSessionIntent(message) || goAhead === "open"),
    todaySession: !foodOnly && (hasExplicitTodaySessionIntent(message) || goAhead === "build"),
    // Whether they lift is theirs to say: "I don't lift", or a bare "no" to the coach's own
    // "do you lift?". A sore shoulder this month says nothing about it, and someone with a
    // lifting plan or recent lifting has to say it outright.
    lifting: liftingStatementInContext(message, priorMessage, isLifting),
  };
}

/**
 * The gates that admit each gated action type, any one of them enough (every other prompt
 * type is always rendered). start_session rides the build gate too: building a session and
 * then opening it is one natural ask.
 */
export const CHAT_ACTION_GATE_FOR: Readonly<Partial<Record<ChatActionType, readonly (keyof ChatActionGates)[]>>> = {
  set_training_drive: ["trainingDrive"],
  set_nutrition_target: ["nutritionTarget"],
  set_strength_objective: ["strengthObjective"],
  drop_strength_objective: ["strengthGoalDrop"],
  restore_strength_objective: ["strengthGoalRestore"],
  report_training_symptom: ["symptomReport"],
  resolve_training_symptom: ["symptomResolve"],
  flag_training_structure: ["flagTrainingStructure"],
  plan_restructure: ["planRestructure"],
  today_session: ["todaySession"],
  start_session: ["startSession", "todaySession"],
  flag_food_care: ["foodCare"],
};

/** Does this turn's gates admit `type`? An ungated type always is. */
export function chatActionGateOpen(type: ChatActionType, gates: ChatActionGates): boolean {
  const admitting = CHAT_ACTION_GATE_FOR[type];
  return !admitting || admitting.some((gate) => !!gates[gate]);
}

/**
 * The lifting fact this turn's prompt explains: a stated "I don't lift", or "I lift" from
 * someone on file as not lifting. Null on every other turn, so their prompt never moves.
 */
export function chatLiftingNote(gates: ChatActionGates): ChatActionGates["lifting"] | "none_with_plan" {
  if (gates.lifting === "lifts" && !repo.statesNoLifting()) return null;
  return gates.lifting === "none" && hasPlannedTraining() ? "none_with_plan" : gates.lifting;
}

const BARE_YES_WORDS = new Set(
  "yes yeah yep yup sure ok okay please do it that this go ahead for set up put in sounds good great perfect deal let's lets apply make happen absolutely definitely of course thanks thank you coach i'm im the change now with lock run".split(" ")
);
function isBareYes(message: string): boolean {
  const words = message.toLowerCase().replace(/[‘’]/g, "'").match(/[\p{L}\p{N}']+/gu) ?? [];
  return words.length > 0 && words.every((word) => BARE_YES_WORDS.has(word));
}

const COACH_OFFERS_RE =
  /\b(?:want\s+me\s+to|shall\s+(?:i|we)|should\s+i|(?:would|do)\s+you\s+(?:like|want)|ok(?:ay)?\s+(?:if|for\s+me)|how\s+about|say\s+(?:yes|the\s+word))\b/i;

function questionsIn(text: string): string[] {
  return (text.match(/[^.!?\n]*(?:[.](?=\S)[^.!?\n]*)*\?/g) ?? []).map((q) => q.replace(/^[\s"“”*:-]+/, "").trim());
}
// "What did you want me to do?" asks them; "Want me to move it?" offers.
const offersIt = (question: string): boolean =>
  COACH_OFFERS_RE.test(question) && !/^(?:\w+[\s,]+){0,2}(?:what|which|where|when|who)\b/i.test(question);

export interface StaleOffer {
  /** The message that made the offer (the first one, when it was restated since). */
  message_id: number;
  /** The coach's own question, or null when it laid something out without asking. */
  question: string | null;
  /** The offer in the coach's words, for the prompt. */
  said: string;
  /** When, as the conversation labels it. */
  at: string;
  /** Their message is a yes and nothing else, so every action would be an answer to the old offer. */
  bare: boolean;
  /** The today-only change the old message asked about keeping. */
  asksPermanent?: number;
  madeSwap?: number;
}

/**
 * The offer a yes answers when that offer is too old to act on (outside chatBurstBefore),
 * so the reply can put it to them again instead of asking what they mean or refusing words
 * they just said. Null when a newer coach message stands between, when the older one
 * offered nothing, or when their own words already say what they want.
 */
export function chatStaleOffer(inputs: ChatActionGateInputs, gates: ChatActionGates): StaleOffer | null {
  const message = inputs.message ?? "";
  if (gates.foodOnly || inputs.imagePath) return null;
  if (!carriesPlanApplyAffirmation(message) && !carriesDriveAffirmation(message)) return null;
  // What their sentence opens by itself needs no offer. These gates say nothing here: they
  // read almost any sentence, or a bare "do it", as open.
  const loose = new Set(["flagTrainingStructure", "foodCare", "planRestructure"]);
  const open = (g: ChatActionGates) => Object.entries(g).some(([gate, held]) => !!held && !loose.has(gate));
  if (open(gates) || hasSelfContainedPlanEditIntent(message)) return null;
  if (priorAssistantContext(inputs.userMessageId).message) return null;
  try {
    const before = inputs.userMessageId ?? Number.MAX_SAFE_INTEGER;
    const rows = repo.listChatMessagesBefore(before, PRIOR_ASSISTANT_LOOKBACK_MESSAGES) as any[];
    const old = rows.filter((row) => row?.role === "assistant").at(-1);
    if (!old) return null;
    const prior = readCoachMessage(old);
    const questions = questionsIn(String(old.content ?? ""));
    const question = questions.filter(offersIt).at(-1) ?? null;
    const offered =
      question || prior.drafted || prior.restated || readsAsSessionProposal(prior.message) || open(chatActionGates({ ...inputs, priorAssistant: prior }));
    if (!offered) return null;
    const asked = question ?? questions.at(-1) ?? null;
    return {
      ...(prior.asksPermanent ? { asksPermanent: prior.asksPermanent } : {}),
      ...(prior.madeSwap ? { madeSwap: prior.madeSwap } : {}),
      message_id: Number(recordOrNull(old.meta)?.restates) || Number(old.id),
      question: asked && asked.length <= 240 ? asked : null,
      said: clipProse(asked ?? prior.message, 300),
      at: chatHistoryTimeLabel(old.created_at),
      bare: isBareYes(message),
    };
  } catch {
    return null;
  }
}

/**
 * The last word on a yes that came too late for its offer. A reply that puts the offer to
 * them again stands; one that says it is done, or that left them without the question,
 * gives way to the server's own line. Either way the next yes answers THIS message.
 */
function answerLateYes(
  turn: any,
  proposed: string,
  grounded: string,
  applied: Array<{ type: string; error?: string }>
): { reply: string; restates?: number } {
  const inputs = chatTurnGateInputs(turn);
  const offer = chatStaleOffer(inputs, chatActionGates(inputs));
  if (!offer) return { reply: grounded };
  const held = applied.some((entry) => entry.error === STALE_OFFER_HELD);
  if (!held && applied.some((entry) => !entry.error)) return { reply: grounded };
  const asksAgain = grounded === proposed && questionsIn(grounded).some(offersIt);
  if (held || (offer.bare && !asksAgain)) return { reply: staleOfferReply(offer.question), restates: offer.message_id };
  return asksAgain ? { reply: grounded, restates: offer.message_id } : { reply: grounded };
}

/** The action types this turn's coach/deep prompt renders: every prompt type whose gate holds. */
export function chatPromptActionTypes(gates: ChatActionGates): ChatActionType[] {
  return CHAT_PROMPT_ACTION_TYPES.filter((type) => chatActionGateOpen(type, gates));
}

/** The gate inputs of a stored turn: the SAME values for the prompt and for applyChatActions. */
export function chatTurnGateInputs(turn: {
  message?: string | null;
  image_path?: string | null;
  user_message_id?: number | null;
}): ChatActionGateInputs {
  return {
    message: turn.message ?? null,
    imagePath: turn.image_path ?? null,
    userMessageId: turn.user_message_id ?? Number.MAX_SAFE_INTEGER,
  };
}

// ---------- action application ----------
// Lifted verbatim from the old inline POST /api/chat handler so the worker is the
// single place chat actions are applied. Safe actions apply immediately; plan
// changes become DRAFT proposals (returned for the caller to summarize into meta).
// A SUBSTANTIAL pasted lab becomes a pending_confirm DRAFT the user confirms before it
// writes to Health records (see persistPendingLabDraft). Each action is independently
// guarded — one bad action records its error and the rest still apply.
export function applyChatActions(
  parsed: { actions?: unknown } | ChatAction[] | null | undefined,
  ctx: {
    agent: string;
    imagePath?: string | null;
    message?: string | null;
    skipLogFood?: boolean;
    turnId?: number | null;
    userMessageId?: number | null;
    // Test seam: the athlete's own recent messages for the goal-negotiation
    // carry-forward. Omitted in the real flow, where they are read from the live
    // (unarchived) chat log excluding the current message.
    recentAthleteMessages?: readonly string[];
    // Test seam: the coach's immediately preceding message and whether that turn
    // drafted a plan, for the go-ahead carry-forward. Omitted in the real flow, where
    // both are read from the live chat log (priorAssistantContext).
    priorAssistant?: { message?: string | null; drafted?: boolean; asksPermanent?: number; madeSwap?: number; asksWhich?: boolean };
    // Test seam: how a structure request's build job is handed to the agent-job
    // runner. Omitted in the real flow, where it is enqueueAgentJob.
    enqueueJob?: (id: number) => void;
    // The dated week the reply was written from (runChatCompletion builds it once per
    // turn for the prompt). A dated plan_update is aimed by THIS week; omitted (tests,
    // direct callers), it is read fresh.
    datedWeek?: DatedWeek | null;
  }
): {
  applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>;
  drafts: unknown[];
  labConfirms: LabConfirmDraft[];
  refusedReverts: number[];
  droppedGoalFields: string[];
  appliedGoalPatch: Record<string, unknown> | null;
  /** Did the athlete's own words (or their go-ahead to a drafted session) ask for this? */
  explicitPlanEdit: boolean;
  /** What the log_activity guard rerouted or dropped (reconcileMisfiledActivityReply reads it). */
  misfiledCaptures: MisfiledCaptureNote[];
  /** Riskier movements their own words asked for or refused, kept by the server (rung-answers.ts). */
  rungs: { asked: string[]; refused: string[] };
} {
  const applied: Array<{ type: ChatActionType; result?: unknown; error?: string; lifts?: string[] }> = [];
  const drafts: unknown[] = [];
  const labConfirms: LabConfirmDraft[] = [];
  // Ids of revert_decision actions the gate refused. They deliberately stay OUT of
  // `applied` (which the PWA renders as the turn's applied-action chips and the tests
  // read as "nothing was applied"); reconcileChatRevertReply is their only consumer.
  const refusedReverts: number[] = [];
  const message = ctx.message ?? "";
  const rungs = hearRungAnswers(message);
  // The same gates the prompt was built from (chatActionGates), from the same inputs.
  const gates = chatActionGates(ctx);
  const foodOnly = gates.foodOnly;
  const explicitGoalIntent =
    !foodOnly &&
    hasExplicitGoalIntentInContext(
      message,
      ctx.recentAthleteMessages ?? recentAthleteStatements(ctx.userMessageId)
    );
  // Goal-identity writes the gate DROPPED (so the reply can say so instead of the
  // prose claiming a lock over nothing) and the goal fields that APPLIED (receipt).
  const droppedGoalFields: string[] = [];
  let appliedGoalPatch: Record<string, unknown> | null = null;
  // ONE reading of this sentence for the whole turn. A message that names its own
  // instruction ("apply it to my program for today") never touches the chat log; a bare
  // go-ahead ("apply it", "go ahead") reads the coach's previous message to find out what
  // it is agreeing to, and grants nothing unless that message PROPOSED a session.
  // "Swap the third one" points at the last list of lifts in this stretch of talk, as it stands
  // after the swaps made since. "And the last one, ..." has no verb: right after a swap it is one
  // when that is how the model read it, for that very lift.
  let list: CoachList | null | undefined;
  const liftList = () => (list === undefined ? (list = lastLiftList(ctx.priorAssistant ? [{ text: String(ctx.priorAssistant.message ?? ""), swaps: [] }] : coachTalkBefore(ctx.userMessageId))) : list);
  const listed = () => liftList()?.text ?? "";
  const listedLiftEdit =
    editsListedLift(message, listed) ||
    ((): boolean => {
      const place = listedPlaceOnly(message, listed);
      if (!place || !(ctx.priorAssistant ?? priorAssistantContext(ctx.userMessageId)).madeSwap) return false;
      const lift = liftAtPlace(liftList()?.lifts ?? [], place);
      return lift != null && onlySwaps(parsed, lift);
    })();
  const explicitPlanEdit = ((): boolean => {
    if (hasSelfContainedPlanEditIntent(message) || listedLiftEdit) return true;
    const plainYes = !carriesPlanApplyAffirmation(message);
    if (plainYes && !carriesDriveAffirmation(message)) return false;
    const prior: { message?: string | null; drafted?: boolean; restated?: boolean } = ctx.priorAssistant ?? priorAssistantContext(ctx.userMessageId);
    // "Say yes again and I'll do it": after that, a plain yes is the go-ahead.
    if (plainYes) return prior.restated === true && (prior.drafted === true || readsAsSessionProposal(prior.message));
    return hasExplicitPlanEditIntentInContext(message, prior.message ?? "", prior.drafted === true);
  })();
  // A yes to an offer from before this stretch of talk acts on nothing (chatStaleOffer).
  const staleOffer = ctx.priorAssistant ? null : chatStaleOffer(ctx, gates);
  // Scoped to today in the athlete's own words: this change happens today or not at all.
  // An edit to the list of today's lifts is today's too, though only the list said the day.
  // Whoever made their swap end today, the model's date or the server, they are asked about it,
  // unless the one day was their own word.
  const asksToKeepSwap = (result: unknown): boolean =>
    endsToday(result) &&
    !saysOneDay(message) &&
    (listedLiftEdit || (asksForSwap(message) && swappedForOneDay((result ?? {}) as Record<string, unknown>)));
  const planUpdateTodayScoped =
    planUpdateTargetsToday(message, explicitPlanEdit) ||
    (listedLiftEdit && !PLAN_NAMED_OTHER_DAY_RE.test(String(message ?? "")) && listsTodaysLifts(listed(), todaysLiftNames, liftList()?.lifts));
  // Keeping a change made for today is acted on here, whatever the model made of it. A yes
  // answers the server's question; "make it permanent" needs none, right after the swap, and
  // "keep that swap" names it from any distance: either way it is the swap made last.
  // "Make the dumbbell row permanent" names the lift itself, whichever swap it was.
  const named = keepNamedSwap(
    message,
    () => swapsInForce(localDateISO()).map((row) => ({ id: row.id, proposal_id: row.proposal_id, in: String(row.after?.exercise), out: String(row.before?.exercise) })),
    () => (ctx.priorAssistant ?? priorAssistantContext(ctx.userMessageId)).asksWhich === true
  );
  const keepSaid = named ? { more: named.more, explicit: true, namesSwap: true } : keepAnswer(message);
  const keptDose = doseBesideKeep(keepSaid?.more);
  const keepPrior = keepSaid ? (ctx.priorAssistant ?? priorAssistantContext(ctx.userMessageId)) : null;
  const keepOf = keepSaid
    ? (keepPrior?.asksPermanent ??
      staleOffer?.asksPermanent ??
      (keepSaid.explicit ? (keepPrior?.madeSwap ?? staleOffer?.madeSwap) : undefined) ??
      null)
    : null;
  const keep = ((): KeptPlanChange | null => {
    if (named) return named.state === "keep" ? keepTodaysPlanChange({ row_ids: named.swaps.map((swap) => swap.id) }, keptDose) : null;
    if (!keepSaid || (keepOf == null && !keepSaid.namesSwap)) return null;
    // One that came late is put to them again like any other offer, unless the change is over.
    if (staleOffer && !(keepOf != null && planChangeIsOver(keepOf, localDateISO()))) return null;
    const theirs = keepOf != null ? keepTodaysPlanChange({ proposal_id: keepOf }, keptDose) : null;
    if (theirs?.state === "kept" || !keepSaid.explicit) return theirs;
    return keepTodaysPlanChange("latest_swap", keptDose) ?? theirs;
  })();
  const inheritedClinical = inheritedClinicalLineage({
    turnId: ctx.turnId,
    userMessageId: ctx.userMessageId,
    message,
  });
  // The log_activity chokepoint: a weigh-in or cuff reading the agent filed as an
  // activity lands in its own store, and an activity naming no activity is dropped.
  const { actions: rerouted, notes: misfiled } = rerouteMisfiledCaptures(
    normalizeChatActions(Array.isArray(parsed) ? parsed : parsed?.actions),
    { referenceWeightLb: storedBodyweightLb() }
  );
  const actions = foldPlannedStay(rerouted);
  // A today_session this turn will act on (the gate is open): the plan_update case reads it.
  const todaySessionInTurn =
    chatActionGateOpen("today_session", gates) && actions.some((entry) => entry.type === "today_session");
  for (const note of misfiled) {
    log.info(`[chat] log_activity ${note.outcome === "dropped" ? "dropped" : `rerouted to ${note.outcome}`} (${note.reason})`);
  }
  // "Is 25 lb the most you have now?" was the server's question, so its answer is read here,
  // whatever the model made of it.
  const aboutEquipment = answerEquipmentQuestion(
    message,
    (ctx.priorAssistant ?? priorAssistantContext(ctx.userMessageId)).message
  );
  if (aboutEquipment?.result) {
    const { result } = aboutEquipment;
    applied.push(result.ok ? { type: "set_equipment", result } : { type: "set_equipment", error: result.error });
  }
  // Nothing is kept while it is unclear which: one swap is asked about by name, more are listed.
  const which = named?.state === "which" ? named.swaps : null;
  if (which) {
    const [only] = which;
    applied.push({
      type: "plan_update",
      result: {
        ok: false,
        keep_which: which.map((swap) => `${swap.in} (in for ${swap.out})`),
        more: keepSaid?.more != null,
        ...(which.length === 1 ? { asks_permanent: true, proposal_id: only.proposal_id } : {}),
      },
    });
  } else if (keep?.state === "over") {
    applied.push({ type: "plan_update", result: { ok: false, keep_over: true, more: keepSaid?.more != null } });
  } else if (keep?.state === "kept") {
    applied.push({
      type: "plan_update",
      result: { ok: true, applied: true, persisted: true, committed: true, verified: true, kept: true, kept_change: keep.what },
    });
  }
  const dropGoal = strengthGoalChange("drop", gates.strengthGoalDrop);
  const restoreGoal = strengthGoalChange("restore", gates.strengthGoalRestore);
  for (const a of actions) {
    const at = applied.length;
    // The lifts it asked for, so a sentence about one that was refused can be told as such.
    const lifts = a.type === "plan_update" ? liftsNamedIn(a.changes) : [];
    try {
      // Any other plan change is theirs when they asked for more in the same message, and goes
      // through the ordinary gates; beside a bare yes it is one they have not said yes to.
      if (keep?.state === "kept" && a.type === "plan_update") {
        a.changes = changesBesideKept(keep.rows, a.changes, keepSaid?.more ?? null);
        if (!a.changes.length) continue;
      }
      if (which && a.type === "plan_update") {
        const swaps = planAdaptationRowsByIds(which.map((swap) => swap.id));
        a.changes = keepSaid?.more == null ? [] : changesBesideKept(swaps, a.changes, null);
        if (!a.changes.length) continue;
      }
      if (which && keepSaid?.more == null && PLAN_CHANGE_ACTIONS.has(a.type)) continue;
      if (keep && keepSaid?.more == null && PLAN_CHANGE_ACTIONS.has(a.type)) {
        if (keep.state === "kept") applied.push({ type: a.type, error: KEPT_ONLY });
        continue;
      }
      if (staleOffer && (staleOffer.bare || !chatActionGateOpen(a.type, gates))) {
        applied.push({ type: a.type, error: STALE_OFFER_HELD });
        continue;
      }
      switch (a.type) {
        case "log_activity":
          applied.push({ type: a.type, result: repo.addActivity({ text: a.text, date: a.date, notes: a.notes }) });
          break;
        case "log_set":
          applied.push({
            type: a.type,
            result: repo.logSetByName(repo.resolveImplicitPlanDay(a), { enrich: true }),
          });
          break;
        case "set_profile": {
          const { type, ...patch } = a;
          const goalFieldsRequested = [...GOAL_IDENTITY_FIELDS].filter((field) => field in patch);
          if (!explicitGoalIntent) {
            for (const field of GOAL_IDENTITY_FIELDS) delete patch[field];
            droppedGoalFields.push(...goalFieldsRequested);
          } else if (goalFieldsRequested.length) {
            appliedGoalPatch = Object.fromEntries(goalFieldsRequested.map((field) => [field, patch[field]]));
          }
          // An allergy is added to what is on file; taking one off is read from their own words.
          if ("allergies" in patch) {
            if (typeof patch.allergies === "string" && patch.allergies.trim()) patch.allergies = allergiesWith(patch.allergies);
            else delete patch.allergies;
          }
          if (Object.keys(patch).length) applied.push({ type: a.type, result: repo.setProfile(patch) });
          break;
        }
        case "set_training_intent": {
          const { type, strength_role: said, ...order } = a;
          const statesOrder = Array.isArray(a.priorities);
          // Whether they lift is written only when THEIR words say so, in that direction: a
          // pause, a question or the model's own reading never becomes a lasting "none".
          const speaksOfLifting = Object.hasOwn(a, "strength_role");
          const lifting = !speaksOfLifting
            ? null
            : said === "none"
              ? gates.lifting === "none"
              : gates.lifting === "lifts";
          const normalizedIntent = statesOrder && explicitGoalIntent ? repo.normalizeTrainingIntent(order) : null;
          if (statesOrder && !explicitGoalIntent && !lifting) droppedGoalFields.push("training_intent");
          if (!normalizedIntent && !lifting) {
            if (speaksOfLifting && !statesOrder)
              applied.push({ type: a.type, error: LIFTING_FACT_REFUSED });
            break;
          }
          const profile = repo.setProfile({
            training_intent: { ...normalizedIntent, ...(lifting ? { strength_role: said ?? null } : {}) },
          });
          // `lifting` / `order_saved` say which half landed (chatGrounding.ts reads them).
          applied.push({
            type: a.type,
            result: lifting
              ? { ...profile, lifting: said === "none" ? "none" : "lifts", order_saved: !!normalizedIntent }
              : profile,
          });
          break;
        }
        case "set_endurance_goal": {
          if (!explicitGoalIntent) {
            droppedGoalFields.push("endurance_goal");
            break;
          }
          // The endurance OBJECTIVE — applied through setProfile's endurance_goal
          // path (normalized/validated there). The action's own fields ARE the goal.
          const { type, ...goal } = a;
          applied.push({ type: a.type, result: repo.setProfile({ endurance_goal: goal }) });
          break;
        }
        case "set_endurance_schedule": {
          const statesQuality = Object.hasOwn(a, "quality") && a.quality !== undefined;
          // The week as it stood, so the ledger can say "You said X → the brain changed Y"
          // and Undo can put it back (src/domain/training/stated-input.ts).
          const scheduleBefore = repo.getStandingEnduranceSchedule();
          // A ONE-WEEK move ("skip tomorrow's run, move the quality run to Friday"): the
          // days are that week's remaining run days, written as that week's move only —
          // the standing week, quality session and cross-training days stand, and the
          // week after is the usual one again by itself (profile.ts). `week: "next"` is a
          // move said about next week (on a Sunday, about Monday).
          if (a.scope === "this_week") {
            const thisMonday = mondayOf(localDateISO());
            const week = a.week === "next" ? "next" : "this";
            const weekStart = week === "next" ? (addDaysISO(thisMonday, 7) ?? thisMonday) : thisMonday;
            if (!repo.normalizeWeekMove({ week_start: weekStart, days: a.days })) {
              applied.push({ type: a.type, error: "invalid endurance_schedule" });
              break;
            }
            repo.setProfile({
              endurance_schedule: {
                scope: "this_week",
                week,
                days: a.days,
                note: a.note,
                skip: a.skip,
                ...(a.quality ? { quality: a.quality } : {}),
              },
            });
            const stored = repo.getWeekMove(weekStart);
            if (!stored) {
              applied.push({ type: a.type, error: "invalid endurance_schedule" });
              break;
            }
            applied.push({
              type: a.type,
              result: {
                scope: "this_week",
                week,
                week_start: stored.week_start,
                days: stored.days,
                ...(stored.quality ? { quality: stored.quality } : {}),
              },
            });
            recordRunWeekMove({ before: scheduleBefore, week_start: weekStart, words: message, via: "chat" });
            break;
          }
          const statesOptionalLongRun = typeof a.optional_long_run === "boolean";
          const easyRun = a.easy_km !== undefined ? { easy_km: a.easy_km } : {};
          // Only the easy-run length was said: that alone changes (profile.ts).
          if (a.easy_km !== undefined && !Array.isArray(a.days) && !statesQuality && !statesOptionalLongRun) {
            applied.push({
              type: a.type,
              result: { ...repo.setProfile({ endurance_schedule: { ...easyRun, source: "chat" } }), said: ["easy_km"] },
            });
            recordStatedRunWeek({ before: scheduleBefore, words: message, via: "chat" });
            break;
          }
          // Only the quality session or optional_long_run was said: change it alone; the run week stands.
          if (!Array.isArray(a.days)) {
            if (!statesQuality && !statesOptionalLongRun) {
              applied.push({ type: a.type, error: "invalid endurance_schedule" });
              break;
            }
            if (statesOptionalLongRun) {
              if (!scheduleBefore?.days.length) {
                if (!statesQuality) {
                  applied.push({ type: a.type, error: "invalid endurance_schedule" });
                  break;
                }
                applied.push({
                  type: a.type,
                  result: repo.setProfile({ endurance_schedule: { quality: a.quality ?? null, ...easyRun, source: "chat" } }),
                });
              } else {
                applied.push({
                  type: a.type,
                  result: repo.setProfile({
                    endurance_schedule: {
                      days: scheduleBefore.days,
                      note: scheduleBefore.note,
                      source: "chat",
                      optional_long_run: a.optional_long_run,
                      ...easyRun,
                      ...(statesQuality ? { quality: a.quality ?? null } : {}),
                    },
                  }),
                });
              }
            } else {
              applied.push({
                type: a.type,
                result: repo.setProfile({ endurance_schedule: { quality: a.quality ?? null, ...easyRun, source: "chat" } }),
              });
            }
            recordStatedRunWeek({ before: scheduleBefore, words: message, via: "chat" });
            break;
          }
          const schedule = repo.normalizeEnduranceSchedule({ days: a.days, note: a.note, source: "chat" });
          if (!schedule) {
            applied.push({ type: a.type, error: "invalid endurance_schedule" });
            break;
          }
          // The quality session rides beside the days as said (null clears); unsaid, the
          // stored one stays (profile.ts serializeEnduranceSchedule).
          applied.push({
            type: a.type,
            result: {
              ...repo.setProfile({
                endurance_schedule: { ...schedule, ...(a.optional_long_run !== undefined ? { optional_long_run: a.optional_long_run } : {}), ...easyRun, ...(statesQuality ? { quality: a.quality ?? null } : {}) },
              }),
              said: ["days", ...Object.keys(easyRun)],
            },
          });
          recordStatedRunWeek({ before: scheduleBefore, words: message, via: "chat" });
          break;
        }
        case "move_training": {
          // One lift or one day, moved by the server alone; asked for, never inferred.
          if (!gates.moveTraining) {
            applied.push({ type: a.type, error: "Nothing moved. Say which lift or day you want where, and I'll move it." });
            break;
          }
          const moved = moveTraining({ ...a, words: message });
          applied.push(moved.ok ? { type: a.type, result: moved } : { type: a.type, error: moved.error });
          break;
        }
        case "set_equipment": {
          if (aboutEquipment) break;
          const earlier = () => (ctx.recentAthleteMessages ?? recentAthleteStatements(ctx.userMessageId)).at(-1);
          const stated = recordStatedEquipment({ ...a, message, earlier });
          applied.push(stated.ok ? { type: a.type, result: stated } : { type: a.type, error: stated.error });
          break;
        }
        case "plan_activity":
        case "change_planned_activity":
        case "cancel_planned_activity": {
          const recent = () => ctx.recentAthleteMessages ?? recentAthleteStatements(ctx.userMessageId);
          const before = () => (ctx.priorAssistant ?? priorAssistantContext(ctx.userMessageId)).message;
          if (a.type === "plan_activity" && !saidWhen(a, { message, image: !!ctx.imagePath, recent, before })) {
            applied.push({ type: a.type, error: PLANNED_WHEN_ASK });
            break;
          }
          const planned = applyPlannedAction(a, message);
          applied.push(planned.ok ? { type: a.type, result: planned } : { type: a.type, error: planned.error });
          break;
        }
        case "set_strength_schedule": {
          const statesSplit = Object.hasOwn(a, "split");
          // A split-only turn ("I'm moving to PPL") lays the new split on the stored
          // lifting weekdays; with none stated there is no week to hold it to yet.
          const stored = Array.isArray(a.days) ? null : repo.getStrengthSchedule();
          const days = Array.isArray(a.days) ? a.days : stored?.days;
          if (!days?.length && !Array.isArray(a.days)) {
            applied.push({ type: a.type, error: "a split needs the lifting weekdays first" });
            break;
          }
          // Their stated weekdays go only when they ask for that, never beside something else.
          if (Array.isArray(a.days) && !a.days.length && repo.getStrengthSchedule()?.days.length && !asksToClearLiftingDays(message)) {
            applied.push({ type: a.type, error: "your lifting days stay unless you ask to clear them" });
            break;
          }
          const note = a.note ?? stored?.note;
          const schedule = repo.normalizeStrengthSchedule({ days, note, source: "chat" });
          if (!schedule) {
            applied.push({ type: a.type, error: "invalid strength_schedule" });
            break;
          }
          // `split` present → set (words) or cleared (null); absent → the stored one stands.
          applied.push({
            type: a.type,
            result: repo.setProfile({
              strength_schedule: statesSplit ? { ...schedule, split: a.split ?? null } : schedule,
            }),
          });
          break;
        }
        case "set_movement_considerations": {
          // The action is the full list the athlete now holds; [] clears it.
          applied.push({ type: a.type, result: repo.setProfile({ movement_considerations: { items: a.items } }) });
          break;
        }
        case "set_training_drive": {
          // The athlete's own stance, never the coach's suggestion: a turn whose message
          // does not state it applies nothing (the reply cannot claim a push it did not set).
          if (!gates.trainingDrive) {
            applied.push({ type: a.type, error: "only your own words can set the training drive" });
            break;
          }
          // The stance keeps the athlete's OWN sentence, verbatim — never the model's
          // paraphrase. A bare "yes" to the coach's offer is kept as what it answered.
          const ownWords = hasExplicitTrainingDriveIntent(message)
            ? message.trim().slice(0, 240)
            : `${message.trim().slice(0, 160)} (to the coach's offer to push)`;
          const result = setTrainingDrive({
            drive: a.drive,
            until: a.until,
            scope: a.scope,
            words: ownWords || (typeof a.words === "string" ? a.words : null),
            via: "chat",
          });
          applied.push(result.ok ? { type: a.type, result } : { type: a.type, error: result.error ?? "not set" });
          break;
        }
        case "set_nutrition_target": {
          if (!gates.nutritionTarget) {
            applied.push({ type: a.type, error: "only your own words can set your calorie target" });
            break;
          }
          // Changing the calorie number keeps the protein they already hold unless they
          // named a new one; carbs/fat split from the OLD number would no longer add up,
          // so those ride only when stated.
          const previous = repo.getActiveNutritionTarget();
          if (noFoodNumbers()) {
            applied.push({ type: a.type, error: deficitGuard().reasons.includes("care_team_plan")
                ? "your care team's calorie plan comes first, so I'm not setting a number beside it"
                : `I'm leaving food numbers out for now; say "I'm fine with food numbers" if you want them` });
            break;
          }
          const saved = userSetNutritionTarget({
            target_kcal: a.target_kcal,
            protein_g: a.protein_g ?? previous?.protein_g ?? null,
            carbs_g: a.carbs_g ?? null,
            fat_g: a.fat_g ?? null,
            note: `Set in chat: "${message.trim().slice(0, 200)}"`,
            // The model may carry the protein along: it is theirs only when they said it.
            protein_stated:
              a.protein_g != null &&
              ((/\bprotein\b/i.test(message) && new RegExp(`(?<!\\d)${a.protein_g}(?!\\d)`).test(message)) ||
                statedProtein(message, (ctx.priorAssistant ?? priorAssistantContext(ctx.userMessageId)).message) === Math.round(Number(a.protein_g))),
          });
          applied.push(
            saved
              ? { type: a.type, result: { ...saved, previous_kcal: previous?.target_kcal ?? null } }
              : { type: a.type, error: "the target could not be saved" }
          );
          break;
        }
        case "set_strength_objective": {
          if (!gates.strengthObjective) break;
          const objective = repo.setStrengthObjective({
            exercise: a.exercise,
            target_kind: a.target_kind,
            target_est_1rm: a.target_est_1rm,
            target_reps: a.target_reps,
            target_sets: a.target_sets,
          });
          // Server-owned readback of the exact immutable row. Creation may close
          // an already-reached target atomically; later verified exact-lift sets
          // durably close an active target.
          const stored = repo.getStrengthObjective(objective.id);
          const verified =
            !!stored &&
            stored.id === objective.id &&
            stored.exercise_key === objective.exercise_key &&
            stored.target_kind === objective.target_kind &&
            Number(stored.target_est_1rm) === Number(objective.target_est_1rm) &&
            (stored.status === "active" || stored.status === "completed");
          applied.push({
            type: a.type,
            result: { ok: verified, verified, objective: stored, journey: verified ? repo.getStrengthJourney() : null },
          });
          break;
        }
        case "drop_strength_objective":
        case "restore_strength_objective": {
          const result = (a.type === "drop_strength_objective" ? dropGoal : restoreGoal)(a.exercise);
          if (result) applied.push({ type: a.type, result });
          break;
        }
        case "add_memory":
          applied.push({ type: a.type, result: repo.addMemory(a.content, memoryKind(a.kind), "chat") });
          break;
        case "update_memory":
          // A fact CHANGED: edit the existing memory row in place (self-updating
          // memory — the agent saw the row id in DATA.memory and is correcting it).
          if (repo.holdsFoodCare(Number(a.id))) break;
          applied.push({
            type: a.type,
            result: repo.updateMemory(Number(a.id), { content: a.content, kind: memoryKind(a.kind) }) ?? {
              error: "not found",
              id: a.id,
            },
          });
          break;
        case "supersede_memory":
          // A fact was CONTRADICTED/REPLACED: mark the old row superseded (never
          // hard-deleted), optionally with a replacement.
          if (repo.holdsFoodCare(Number(a.id))) break;
          applied.push({
            type: a.type,
            result: repo.supersedeMemory(Number(a.id), {
              content: stringOrUndefined(a.replacement),
              reason: stringOrUndefined(a.reason),
            }) ?? { error: "not found", id: a.id },
          });
          break;
        case "log_food": {
          // A photo turn already created the food note via logPhotoFood (with the
          // image_path + a background vision enrichment), and seeded it from THIS
          // same log_food estimate — applying it again here would double-log the
          // plate, so skip it. A text-only log_food (no photo) applies as before.
          if (ctx.skipLogFood) break;
          // The chat agent already produced the structured estimate (it saw the
          // photo), so store it directly with raw="" — a non-empty raw would queue
          // text-only background enrichment that overwrites this parse.
          //
          // Through the SHARED food-capture coercion (src/foodCapture.ts), the same
          // one the two enrichment paths run: bands and provenance are enum-checked,
          // macros are clamped instead of stored as whatever the model typed, and an
          // absent meal total is built up from the ingredient rows. Chat is ~two
          // thirds of all logging, so this is where nutrition_pattern actually
          // reaches the bloodwork-correlation machinery.
          //
          // The basis FALLBACK is the honest default for this lane: the athlete's
          // sentence rarely states a weight, so an unlabeled estimate is
          // estimated_from_foods, never user_report. The model overrides it when
          // they did state one.
          const parsedNote = normalizeFoodCaptureParsed(a, {
            summary: (a.summary ?? a.name ?? foodCaptureWords(message, !!ctx.imagePath)).toString(),
            fallbackBasis: "estimated_from_foods",
          });
          const already = alreadyLoggedToday(message, parsedNote, a.date);
          if (already) {
            applied.push({ type: a.type, result: already });
            break;
          }
          const explicitMeal = explicitFoodMealLabel(message);
          if (!explicitMeal) parsedNote.meal_inferred = true;
          const noteKcal = Number(parsedNote.kcal);
          const candidateMeal = String(a.meal || "meal").trim().toLowerCase();
          // The label they put on the food outranks the model's reading of it.
          const mealSlot =
            statedMealSlot(message) ??
            (!explicitMeal &&
            (candidateMeal === "breakfast" || candidateMeal === "lunch" || candidateMeal === "dinner" || candidateMeal === "meal") &&
            (!Number.isFinite(noteKcal) || noteKcal <= 180) &&
            (isObviouslySnackCapture(message) || isObviouslySnackCapture(parsedNote.summary))
              ? "snack"
              : String(a.meal || "meal"));
          applied.push({
            type: a.type,
            // `lenient` throughout this lane: the model resolved when the meal
            // happened out of the sentence, so a date it guessed wrong degrades to
            // today and the food is still logged. Never lose a meal over a clock.
            // The meal SLOT is left to addFoodNote, which names an unstated label
            // from the stated time — one implementation, so REST and MCP get it too.
            result: repo.addFoodNote(mealSlot, "", parsedNote, ctx.imagePath ?? undefined, {
              date: stringOrUndefined(a.date),
              eaten_at: stringOrUndefined(a.eaten_at),
              lenient: true,
            }),
          });
          break;
        }
        case "update_food_note": {
          const existingNote = repo.getFoodNote(Number(a.id)) as any;
          const rows = foodAmendment(Number(a.id), a);
          const removal = foodEntryRemoval(
            existingNote,
            a,
            rows,
            message,
            () => (ctx.priorAssistant ?? priorAssistantContext(ctx.userMessageId)).message ?? ""
          );
          if (removal) {
            applied.push({ type: a.type, result: removal });
            break;
          }
          let result = repo.updateFoodNote(Number(a.id), {
            meal: a.meal,
            summary: a.summary,
            // Rows re-derive the flat items list; a stale one sent beside them must not win.
            items: rows ? undefined : a.items,
            notes: a.notes,
            // A correction in rows owns the totals: the server rebuilds them from
            // the amended rows, so a model's own re-summed total never overrides
            // the arithmetic (and an amount-only change still scales).
            ...(rows
              ? { ingredients: rows }
              : { kcal: a.kcal, protein_g: a.protein_g, carbs_g: a.carbs_g, fat_g: a.fat_g, fiber_g: a.fiber_g }),
            // Undefined leaves the stored day/time alone — "that was last night"
            // moves it; correcting only a macro must not restamp the clock.
            date: stringOrUndefined(a.date),
            // An explicit null has to survive as null: updateFoodNote reads it as
            // "unstate the time" ("I don't actually recall when"), and collapsing it
            // to undefined here would quietly make that correction unreachable from
            // chat even though the repo supports it and the action contract offers it.
            eaten_at: stringOrNullOrUndefined(a.eaten_at),
            lenient: true,
          }) as any;
          if (result && !result.error) {
            const currentMeal = String(result.meal ?? "").trim().toLowerCase();
            const updatedKcal = Number(result.parsed?.kcal);
            const rawWords = [
              existingNote?.raw_output,
              result.parsed?.summary,
              ...(Array.isArray(result.parsed?.items) ? result.parsed.items : []),
            ]
              .filter(Boolean)
              .join(" ");
            if (
              (currentMeal === "breakfast" || currentMeal === "lunch" || currentMeal === "dinner") &&
              existingNote?.parsed?.meal_inferred === true &&
              a.meal == null &&
              !explicitFoodMealLabel(existingNote?.raw_output) &&
              !explicitFoodMealLabel(message) &&
              Number.isFinite(updatedKcal) &&
              updatedKcal > 0 &&
              updatedKcal <= 180 &&
              isObviouslySnackCapture(rawWords)
            ) {
              result = repo.updateFoodNote(Number(a.id), { meal: "snack", lenient: true }) ?? result;
            }
          }
          applied.push({ type: a.type, result: result ?? { error: "not found", id: a.id } });
          break;
        }
        case "log_weight":
          applied.push({
            type: a.type,
            result: repo.logWeight(a.weight_lb, stringOrUndefined(a.date), stringOrUndefined(a.note)),
          });
          break;
        case "log_blood_pressure":
          applied.push({
            type: a.type,
            result: recordBloodPressureReading({
              measured_at: a.measured_at ?? null,
              systolic: a.systolic,
              diastolic: a.diastolic,
              pulse: a.pulse,
              source: "manual",
              position: stringOrUndefined(a.position) ?? null,
              note: stringOrUndefined(a.note) ?? null,
            }),
          });
          break;
        case "log_health": {
          // Defense in depth: normalizeChatActions already rejects the imaging kind
          // and aliases such as MRI/X-ray. Never let a future direct caller bypass
          // the first-class Records imaging workflow through this marker path.
          if (a.kind === "imaging") break;
          // Lab/DEXA results reported in chat. Markers feed the trend view.
          const parsedDocObject =
            a.parsed && typeof a.parsed === "object" ? (a.parsed as Record<string, unknown>) : null;
          const markers = Array.isArray(a.markers)
            ? a.markers
            : parsedDocObject && Array.isArray(parsedDocObject.markers)
              ? parsedDocObject.markers
              : [];
          // A SUBSTANTIAL pasted panel is a big write → propose→apply: persist a
          // pending_confirm draft (raw text on disk, no markers committed yet) the user
          // confirms, which then transcribes it through the completeness-first, Claude-
          // first health ingest. A small inline mention still applies immediately below.
          const estimate = (() => {
            try {
              return repo.estimateMarkerCandidates(message);
            } catch {
              return 0;
            }
          })();
          if (isSubstantialLabPaste(message, markers.length)) {
            const draft = persistPendingLabDraft(a, message, estimate);
            if (draft) {
              labConfirms.push(draft);
              break;
            }
            // couldn't persist (fs error) → fall through to the immediate apply
          }
          const parsedDoc = parsedDocObject ? parsedDocObject : markers.length ? { markers } : null;
          const created = repo.addHealthDocument({
            kind: a.kind,
            doc_date: stringOrNull(a.doc_date),
            summary: stringOrNull(a.summary),
            parsed_json: parsedDoc,
            enrichment_status: "done",
          }) as any;
          // The same draw already on file absorbs this one; the action then names
          // the record it folded into, never an id that no longer exists.
          const folded = settleNewHealthRecords(Number(created?.id), { label: `chat health#${created?.id}` });
          const survivorId = folded?.clusters.find((c) => c.merged.some((m) => m.id === Number(created?.id)))?.survivor.id;
          applied.push({
            type: a.type,
            result: survivorId != null ? (repo.getHealthDocument(survivorId) ?? created) : created,
          });
          // New markers from chat → refresh the deterministic markers→directives
          // propagation (idempotent), mirroring the enrichment path.
          try {
            repo.deriveDirectives();
          } catch {
            /* never fail the chat action */
          }
          break;
        }
        case "add_context_event":
          // The draw their words stated is already on the timeline (rememberStatedBloodDraw).
          if (contextEventReadsAsLabDraw(a) && statedBloodDraw(message, localDateISO())) break;
          // A just-mentioned event (a late concert, travel, illness) shapes TODAY via
          // the active-context effect; addContextEvent busts the cached Brief at the
          // repo layer now (so EVERY surface reacts, not just chat).
          applied.push({
            type: a.type,
            result: repo.addContextEvent({
              kind: a.kind,
              title: stringOrUndefined(a.title),
              detail: stringOrUndefined(a.detail),
              start_date: stringOrUndefined(a.start_date),
              end_date: stringOrUndefined(a.end_date),
              meta: a.meta,
            }),
          });
          break;
        case "resolve_context_event":
          // Confirmed healed / over → close it (keeps the record); resolveContextEvent
          // busts the Brief at the repo layer.
          applied.push({
            type: a.type,
            result: repo.resolveContextEvent(Number(a.id), stringOrUndefined(a.date)) ?? {
              error: "not found",
              id: a.id,
            },
          });
          break;
        case "log_context_tag": {
          // Cheap, athlete-volunteered life context (travel/drinks/rough sleep/work
          // crunch/feeling off) — evidence for the insight generator and the
          // confounder machinery, never advice. Idempotent ADD only: a conversational
          // re-mention must never silently untag (that's the one-tap chip's job, a
          // deliberate second tap — chat has no equivalent deliberate "remove" signal).
          const day = stringOrUndefined(a.date);
          const results = (Array.isArray(a.tags) ? a.tags : []).map((tag) => {
            try {
              return { tag, result: repo.ensureContextTag(String(tag), day) };
            } catch (e) {
              return { tag, error: String((e as Error)?.message || e) };
            }
          });
          applied.push({ type: a.type, result: results });
          break;
        }
        case "log_supplement": {
          // Supplement UNDERSTANDING (not a daily log): the athlete mentioned what
          // they take. Prefer the agent's already-structured items (long tail); fall
          // back to deterministic free-text understanding (the KB approximates).
          if (Array.isArray(a.items) && a.items.length) {
            applied.push({ type: a.type, result: a.items.map((it) => repo.addSupplement(it)) });
          } else {
            applied.push({ type: a.type, result: repo.understandSupplements(String(a.text ?? a.summary ?? message)) });
          }
          break;
        }
        case "log_measurement":
          // At-home body measurements ("waist 34, chest 42, arms 15") apply immediately —
          // a safe capture like log_food; returns the row + fresh indicators.
          applied.push({ type: a.type, result: repo.applyMeasurementAction(a) });
          break;
        case "report_training_symptom":
          if (!gates.symptomReport) break;
          applied.push({
            type: a.type,
            result: repo.reportTrainingSymptom({
              area_text: a.area_text,
              // The athlete's MESSAGE is the record; area_text is the label the
              // model pulled out of it. Storing only the label is what used to lose
              // everything after the first clause.
              report_text: message,
              report_source_kind: "chat",
              onset_on: stringOrUndefined(a.onset_on),
              source_kind: "chat_explicit",
            }),
          });
          break;
        case "resolve_training_symptom":
          // Parity with the surfaces and MCP: chat could open a pain note but never
          // close one, so the only way out of the loop was to open the app.
          if (!gates.symptomResolve) break;
          applied.push({
            type: a.type,
            result: repo.resolveTrainingSymptomByArea(a.area_text, stringOrUndefined(a.on)) ?? {
              error: "no open pain note matches that area",
              area_text: a.area_text,
            },
          });
          break;
        case "flag_food_care": {
          // Refused quietly when their message does not carry it: nothing was promised. When it is
          // asked instead, nothing was kept yet either.
          const raised = raiseCareFlag(a, message);
          if (raised.ok && !raised.asked) applied.push({ type: a.type, result: { ok: true, flag: a.flag, added: raised.added } });
          break;
        }
        case "flag_training_structure": {
          // THE PROMISE HAS TO LEAVE A TRACE. A reply that says "I'll flag it to your
          // coach lane" and writes nothing is the bug this closes. The durable artifact
          // is an ask-tier `training_structure` decision holding the athlete's own
          // sentence as its rationale, and the athlete's words go to the program-evolution
          // op as a background job; the ONE autonomy policy decides how the built week
          // lands. `requestStructureRedraw` owns all of that, because the Plan tab offers
          // the same door and a request typed there must resolve to the SAME standing
          // flag as the same words said here.
          if (!gates.flagTrainingStructure) break;
          applied.push({
            type: a.type,
            result: requestStructureRedraw({
              request: a.request,
              summary: typeof a.summary === "string" ? a.summary : null,
              source: "chat",
              agent: ctx.agent ?? null,
              chat_turn_id: ctx.turnId ?? null,
              enqueue: ctx.enqueueJob ?? enqueueAgentJob,
            }),
          });
          break;
        }
        case "log_checkin":
          applied.push({
            type: a.type,
            result: repo.addCheckin(chatCheckinDate(a.date, localDateISO()) ?? "", {
              energy: a.energy,
              sleep_feel: a.sleep_feel,
              soreness: a.soreness,
              mood: a.mood,
              note: a.note == null ? null : String(a.note),
              source_kind: "chat",
              capture_note_symptom: gates.symptomReport,
            }),
          });
          break;
        case "log_mobility_check":
          // One self-check reading, one side: the same writer REST and MCP use.
          applied.push({ type: a.type, result: logMobilityCheck({ ...a, source: "chat" }) });
          break;
        case "set_activity_effort": {
          // The athlete's word on how a run they already did felt: lands on that
          // activity's own felt effort (id when the agent had it, else the day's run).
          const activityId =
            a.activity_id ?? repo.resolveEffortActivityId(chatCheckinDate(a.date, localDateISO()) ?? localDateISO());
          applied.push({
            type: a.type,
            result:
              activityId == null
                ? { ok: false, code: "not_found", error: "no logged activity on that day to attach the felt effort to" }
                : repo.setActivityFeltEffort(activityId, { rpe: a.rpe, note: a.note ?? null }),
          });
          break;
        }
        case "plan_update":
          // Text-only food turns still cannot trigger plan edits. An attached
          // image action is allowed to reach autonomy only because the server
          // classifies that attachment as clinical and guarantees a review hold.
          if (foodOnly && !ctx.imagePath) break;
          // "I don't lift" is not "take my plan off": the coach offers that, they answer.
          if ((gates.lifting === "none" || gates.lifting === "confirm") && !explicitPlanEdit) {
            applied.push({ type: a.type, error: "your lifting plan stays as it is until you ask to take it off" });
            break;
          }
          {
            const clinicalProvenance =
              clinicalPlanProvenance({ message, action: a, imagePath: ctx.imagePath }) ?? inheritedClinical;
            // A dated change is aimed by the server's week, never the model's day_number.
            const dated = resolveDatedPlanChanges(
              a.changes,
              ctx.datedWeek !== undefined ? { week: ctx.datedWeek } : {}
            );
            const dateResolution =
              dated.retargeted.length || dated.skipped.length
                ? { date_resolution: { retargeted: dated.retargeted, skipped: dated.skipped } }
                : {};
            if (!dated.changes.length) {
              const error = datedSkipReason(dated.skipped[0]);
              applied.push({
                type: a.type,
                result: {
                  ok: false,
                  background: !explicitPlanEdit,
                  explicit_user_request: explicitPlanEdit,
                  persisted: false,
                  committed: false,
                  verified: false,
                  error,
                  verification: { ok: false, checks: [], days: [], runs: [], errors: [error] },
                  ...dateResolution,
                },
              });
              break;
            }
            // The athlete asked for TODAY's session (a `today_session` is in this turn): a
            // plan_update beside it is not the ask, so it does not edit the plan day —
            // whether the session landed or was refused (a locked day is reported, never
            // answered with a template edit). Only a change that is clearly lasting, dated
            // to another day, or aimed at a day the athlete named still applies.
            if (
              todaySessionInTurn &&
              !PLAN_LASTING_WORDS_RE.test(String(message ?? "")) &&
              !PLAN_NAMED_OTHER_DAY_RE.test(String(message ?? "")) &&
              !(Array.isArray(a.changes) ? a.changes : []).some(
                (change: unknown) =>
                  (change as Record<string, unknown> | null)?.lasting === true || datedAwayFromToday(change)
              ) &&
              !dated.changes.some((change) => datedAwayFromToday(change))
            ) {
              const note = "today's session was built for you instead, so the plan itself was left as it was.";
              applied.push({
                type: a.type,
                result: {
                  ok: false,
                  skipped: true,
                  skip_reason: "today_session_in_turn",
                  background: !explicitPlanEdit,
                  explicit_user_request: explicitPlanEdit,
                  persisted: false,
                  committed: false,
                  verified: false,
                  error: note,
                  verification: { ok: false, checks: [], days: [], runs: [], errors: [note] },
                  ...dateResolution,
                },
              });
              break;
            }
            const result = applyBackgroundPlanUpdate(
              ctx.agent,
              a.summary,
              todayPlanUpdateChanges(keep && keepSaid?.more ? keepSaid.more : message, dated.changes, planUpdateTodayScoped, listedLiftEdit),
              explicitPlanEdit,
              clinicalProvenance,
              // A change dated to another day is not today's, whatever the sentence said.
              planUpdateTodayScoped && !dated.changes.some((change) => datedAwayFromToday(change)),
              String(message ?? "")
            );
            if (result && swappedForOneDay(result as Record<string, unknown>)) noteAskedDose(Number((result as any).proposal_id), doseSaid(message));
            applied.push({
              type: a.type,
              result:
                result && typeof result === "object" && !Array.isArray(result)
                  ? {
                      ...(result as Record<string, unknown>),
                      ...dateResolution,
                      ...(asksToKeepSwap(result) ? { asks_permanent: true } : {}),
                    }
                  : result,
            });
          }
          break;
        case "set_run": {
          // Same food-turn boundary as plan_update: a meal log never edits training.
          if (foodOnly && !ctx.imagePath) break;
          // Every set_run is refused (runs are not plan items); each gets the same calm
          // refusal, so a burst of them writes nothing and says one true thing.
          applied.push({
            type: a.type,
            result: applyChatRunPrescription(ctx.agent, a, hasExplicitRunEditIntent(message)),
          });
          break;
        }
        case "plan_restructure":
          if (!gates.planRestructure) break;
          // They asked for a lifting week: an earlier "I don't lift" is over.
          if (gates.lifting === "lifts") repo.clearNoLifting();
          applied.push({
            type: a.type,
            result: routeChatPlanRestructure(
              ctx.agent,
              a.summary,
              a.days,
              clinicalPlanProvenance({ message, action: a, imagePath: ctx.imagePath }) ?? inheritedClinical,
              String(message ?? "")
            ),
          });
          break;
        case "revert_decision":
          if (!hasExplicitDecisionRevertIntent(message, Number(a.id))) {
            refusedReverts.push(Number(a.id));
            break;
          }
          applied.push({
            type: a.type,
            result: revertDecision(Number(a.id), stringOrUndefined(a.reason) ?? "user veto"),
          });
          break;
        case "add_session_note": {
          // A question, a pain report, and a plan change each have their own door.
          // A mis-fired note action does not file those as session notes.
          if (sessionRemarkBlock(message, a.text)) break;
          applied.push({
            type: a.type,
            result: repo.appendSessionRemark(a.text, { date: a.date }),
          });
          break;
        }
        case "today_session":
          // The session they asked for TODAY: today's own composition, never the template.
          // Only a build/change ask admits it — "let's start" opens what is there, and a
          // today_session emitted beside it is dropped like any ungated action.
          if (!chatActionGateOpen(a.type, gates)) break;
          applied.push({
            type: a.type,
            result: applyChatTodaySession(
              { title: a.title, why: a.why ?? null, est_minutes: a.est_minutes ?? null, items: a.items },
              { chat_message_id: chatMessageIdOf(ctx.userMessageId) }
            ),
          });
          break;
        case "start_session":
          if (!chatActionGateOpen(a.type, gates)) break;
          applied.push({
            type: a.type,
            result: applyChatStartSession({ chat_message_id: chatMessageIdOf(ctx.userMessageId) }),
          });
          break;
        default: {
          const _exhaustive: never = a;
          void _exhaustive;
        }
      }
    } catch (e: unknown) {
      applied.push({ type: a.type, error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (lifts.length) for (const entry of applied.slice(at)) if (entry.type === "plan_update") entry.lifts = lifts;
    }
  }
  // Said last, because a dose they asked for beside the keep has landed by now.
  if (keep?.state === "kept") {
    const sets = keptSetsAhead(keep.rows.map((row) => row.id));
    const own = applied.map((entry) => recordOrNull(entry.result)).find((result) => result?.kept === true);
    if (own && sets.length) own.kept_sets = sets;
  }
  return {
    applied,
    drafts,
    labConfirms,
    refusedReverts,
    droppedGoalFields,
    appliedGoalPatch,
    explicitPlanEdit,
    misfiledCaptures: misfiled,
    rungs,
  };
}

// The athlete's message id as provenance; the gate inputs' "no message" sentinel is none.
function chatMessageIdOf(value: number | null | undefined): number | null {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 && id < Number.MAX_SAFE_INTEGER ? id : null;
}

// Ordinary session asides append. A question, a pain report, and a plan edit do
// not — those stay a prose reply, report_training_symptom, and plan_update.
function sessionRemarkBlock(message: string, text: string): "question" | "symptom" | "plan" | null {
  const asks = (value: string) => {
    const t = value.trim();
    return t.includes("?") || isLeadingQuestion(t);
  };
  const pain =
    /\b(?:pain|painful|ache|aching|aches|hurt|hurts|hurting|sore|soreness|niggle|injury|injured|discomfort)\b/i;
  // The remark is the model's own `text`; a question elsewhere in a longer message does not void it.
  if (asks(text) || isLeadingQuestion(message.trim())) return "question";
  if (pain.test(text)) return "symptom";
  if (
    hasExplicitPlanEditIntent(message) ||
    hasExplicitPlanEditIntent(text) ||
    hasSelfContainedPlanEditIntent(message) ||
    hasSelfContainedPlanEditIntent(text)
  ) {
    return "plan";
  }
  return null;
}
