// The learning ops: cross-domain insight generation, chat distill, onboarding
// from free text, the grounded research pass, and the self-updating memory
// layer (consolidation, about-me growth, reaction narrative).
// Split out of the former single-file src/coachOps.ts — behavior-preserving.

import { recordStatedEquipment } from "../domain/training/stated-equipment.js";
import { fingerprint, getAiCache, saveAiCache, saveDistilledMemories } from "../repo/chat.js";
import { addContextEvent } from "../repo/health.js";
import { insightIntentCorpus, isDuplicateInsightIntent, resolveInsightIntent } from "../repo/insight-intent.js";
import {
  addInsight,
  insightTheme,
  isDuplicateInsight,
  recentInsightTexts,
  recentInsightThemes,
  upvotedInsightTexts,
} from "../repo/insights.js";
import { planWeeklyRead, storeWeeklyRead, weeklyReadGuardTexts } from "../repo/weekly-read-repeat.js";
import type { WeeklyReadPlan } from "../repo/weekly-read-repeat.js";
import { FOOD_CARE_SOURCE } from "../repo/food-care.js";
import { learnFoodCare, raiseCareFlag, raiseCareFlags } from "../repo/food-care-learn.js";
import { foodCareRule } from "../repo/food-care-voice.js";
import { addMemory, listMemory, supersedeMemory, updateMemory } from "../repo/memory.js";
import {
  computeGoalCheck,
  getStandingEnduranceSchedule,
  getProfile,
  getStrengthSchedule,
  normalizeEnduranceGoal,
  setProfile,
  type EnduranceGoal,
} from "../repo/profile.js";
import { namedWeekdays, statesRunningGoal } from "../repo/run-words.js";
import { liftingStatementFrom, namesLiftingPause } from "../repo/lifting-words.js";
import { clearNoLifting, isLifting } from "../repo/training-intent.js";
import { movementConsiderationsRead } from "../repo/movement-considerations.js";
import { reactionModelForCoach, setReactionNarrative } from "../repo/reaction-model.js";
import { backgroundTimeoutForOp, boundedReadLeashForOp, interactiveTimeoutForOp, setSettings } from "../repo/settings.js";
import { addSupplement, understandSupplements } from "../repo/supplements.js";
import type { FallbackResult } from "../agents.js";
import { runChosen, runChosenStreaming } from "../runChosen.js";
import { buildInsightPrompt, buildWeeklyReadPrompt, buildMemoryConsolidationPrompt, buildAboutMeGrowthPrompt, buildChatDistillPrompt, buildOnboardPrompt, buildReactionNarrativePrompt } from "../prompt.js";
import { researchEvidence } from "../research.js";
import { claimsUnderEating, underEatingSupported } from "../repo/fuel-claims.js";
import { underfuelingRead } from "../repo/underfueling.js";
import { INSIGHT_SCHEMA, ABOUT_ME_GROWTH_SCHEMA, CHAT_DISTILL_SCHEMA, MEMORY_CONSOLIDATION_SCHEMA, ONBOARD_SCHEMA, REACTION_NARRATIVE_SCHEMA, isInsightResult, isReactionNarrativeResult, isChatDistillResult, isMemoryConsolidationResult } from "../agent-contracts.js";
import { log } from "../log.js";
import { getAppState, setAppState } from "../repo/app-state.js";
import {
  INSIGHT_DRIFT_MIN_MS,
  INSIGHT_FAILURE_BACKOFF_MS,
  insightCorpusFingerprint,
  insightDataInputs,
  noteRefreshVerdict,
  refreshVerdict,
  type RefreshAnswer,
  type RefreshInputs,
} from "../repo/refresh-gate.js";
import { localDateISO, clipProse } from "../repo/shared.js";
import { settleInsightThreads, type InsightThread } from "../repo/brain/insight-threads.js";
import {
  followInsightThread,
  holdInsight,
  readThreadFollowUp,
  renderOpenThreads,
} from "../domain/brain/insight-threads.js";
import { measurablePredictions, renderMeasurablePredictions } from "../domain/brain/measurable-predictions.js";
import { agentFailure, agentStatusFor } from "./shared.js";
import type { OpHooks } from "./shared.js";

export type InsightVerdict =
  | { accept: true; text: string; key: string | null }
  // `agent_ran` is the difference between "the agent answered and had nothing" and
  // "no agent answered at all" — the caller turns it into agent_status.
  | { accept: false; agent_ran: boolean };

// The acceptance ladder for a parsed insight, extracted so it can be tested without
// spawning a CLI (no offline e2e exists for this op — the stub agent emits proposal
// JSON that isInsightResult rejects before it ever reaches here). Every rejection is
// the SAME calm silence; an insight that doesn't clear the ladder is not an error the
// athlete ever sees.
//
//   1. the agent named a VALID connection -> dedupe on its key: territory, not words.
//      A valid key that COLLIDES with covered territory is still a rejection: that is
//      the whole point of the key layer.
//   2. it named an INVALID one (unknown facet, same domain, malformed) -> fall through
//      to rung 3 exactly as if it had named none. Silence was the original design here,
//      and preserving the insight won: a vocabulary miss in one optional field must not
//      cost a genuine connection, and corpus safety is identical either way — the
//      invalid key is discarded, never stored, so nothing downstream can be poisoned.
//   3. it named none -> derive the key from the text; ambiguous derivation falls back
//      to the text-only guard with a NULL key (the pre-key status quo, no regression)
//
// The text guard runs regardless, as a second net. `weekly_read` is exempt from the
// key layer entirely: it legitimately recurs on the same territory every week.
export function insightVerdict(opts: {
  parsed: unknown;
  kind: string;
  keyCorpus: string[];
  recentTexts: string[];
  /** Themes still inside their cooldown window (e.g. weekly lifting adherence). */
  recentThemes?: ReadonlySet<string> | string[];
  /** The territory of the open thread this answer follows: its own link is not a repeat. */
  following?: { key: string | null };
  /** false when the fuel read does not back an under-eating claim; undefined skips the check. */
  underEatingSupported?: boolean;
}): InsightVerdict {
  const p: any = opts.parsed;
  if (!p || typeof p !== "object") return { accept: false, agent_ran: false };
  const text = String(p.text ?? "").trim();
  if (p.found === false || !text) return { accept: false, agent_ran: true };
  if (unbackedFuelClaim(p, opts.underEatingSupported)) return { accept: false, agent_ran: true };
  // The answer to a held question is on the same territory by definition. Only the text
  // guard still applies: what it may not do is say the same sentence again.
  if (opts.following) {
    if (isDuplicateInsight(text, opts.recentTexts)) return { accept: false, agent_ran: true };
    return { accept: true, text, key: opts.following.key };
  }
  const keyed = opts.kind === "connection";
  const named = keyed
    ? resolveInsightIntent(p.connection, text, p.rationale)
    : ({ status: "unkeyed", key: null } as const);
  // An unusable `connection` is treated as no connection at all: drop it and derive.
  const intent = named.status === "invalid" ? resolveInsightIntent(undefined, text, p.rationale) : named;
  if (intent.status === "keyed" && isDuplicateInsightIntent(intent.key, opts.keyCorpus)) {
    return { accept: false, agent_ran: true };
  }
  const theme = insightTheme(text);
  if (theme) {
    const cooledThemes =
      opts.recentThemes instanceof Set ? opts.recentThemes : new Set(opts.recentThemes ?? []);
    if (cooledThemes.has(theme)) return { accept: false, agent_ran: true };
  }
  if (isDuplicateInsight(text, opts.recentTexts)) return { accept: false, agent_ran: true };
  return { accept: true, text, key: intent.key };
}

// The weekly read's acceptance ladder (src/repo/weekly-read-repeat.ts), testable
// without a CLI like insightVerdict above:
//   1. no read at all (found:false / no text / unusable) -> the same calm silence
//   2. it says what last week said -> accept ONE calm line ("Same picture as last
//      week."), the one change still standing in its usual slot. The word guard is skipped: repeating is exactly what the line
//      owns up to, and two same weeks in a row would otherwise silence the second.
//   3. otherwise (first week, changed, or last week's read was waved off) -> a full
//      read, through the text guard over weeklyReadGuardTexts(): earlier weeks'
//      reads are left out of it (step 2 answers that question), this week's own and
//      every downvoted text stay in.
export type WeeklyReadVerdict = { accept: true; plan: WeeklyReadPlan } | { accept: false; agent_ran: boolean };

// "You're eating too little" is the fuel read's call (src/repo/fuel-claims.ts): prose that
// claims it while the read does not back it is the same calm silence as any other miss.
function unbackedFuelClaim(p: any, underEatingSupported: boolean | undefined): boolean {
  if (underEatingSupported !== false) return false;
  return [p?.text, p?.rationale, p?.next_step, p?.headline, p?.suggestion].some((field) => claimsUnderEating(field));
}

export function weeklyReadVerdict(opts: {
  parsed: unknown;
  recentTexts?: string[];
  today?: string;
  underEatingSupported?: boolean;
}): WeeklyReadVerdict {
  const p: any = opts.parsed;
  if (!p || typeof p !== "object") return { accept: false, agent_ran: false };
  if (p.found === false || !String(p.text ?? "").trim()) return { accept: false, agent_ran: true };
  if (unbackedFuelClaim(p, opts.underEatingSupported)) return { accept: false, agent_ran: true };
  const plan = planWeeklyRead(p, opts.today);
  if (!plan) return { accept: false, agent_ran: true };
  if (plan.mode === "repeat") return { accept: true, plan };
  if (isDuplicateInsight(plan.text, opts.recentTexts ?? weeklyReadGuardTexts(12, opts.today))) {
    return { accept: false, agent_ran: true };
  }
  return { accept: true, plan };
}

// The fuel read's answer, or undefined when it cannot be read (then nothing is judged).
function fuelReadBacksUnderEating(): boolean | undefined {
  try {
    return underEatingSupported(underfuelingRead());
  } catch {
    return undefined;
  }
}

export interface InsightOpts {
  freshForMs?: number;
  gate?: boolean;
  /** Look at this open thread instead of hunting for a new connection. */
  followThread?: number;
}

// Run ONE agentic pass over the whole picture for a single genuine cross-domain
// connection (or a weekly read), dedupe against what's already been said, and
// store it. ok:false is the designed failure signal — found:false, no text, a
// near-repeat, or an unusable shape. NO push notification ever fires.
export async function generateInsight(
  agent: string | undefined,
  kind?: string,
  hooks?: OpHooks,
  opts?: InsightOpts
) {
  if (kind === "weekly_read") return generateInsightOnce(agent, kind, hooks, opts);
  // Connection asks run one at a time in this process: two signals landing together
  // (a weigh-in and a Garmin pass) would otherwise both pass the gate before either
  // recorded its answer, and spend two runs on one picture. A waiting ask re-reads the
  // gate once the first has answered.
  while (connectionAskInFlight) {
    try {
      await connectionAskInFlight;
    } catch {
      /* the earlier ask's failure is its own; this one still decides for itself */
    }
  }
  const ask = generateInsightOnce(agent, kind, hooks, opts);
  connectionAskInFlight = ask;
  try {
    return await ask;
  } finally {
    if (connectionAskInFlight === ask) connectionAskInFlight = null;
  }
}

function openThreadsFor(asOf: string): InsightThread[] {
  try {
    return settleInsightThreads(asOf);
  } catch {
    return []; // no readable ledger: the pass runs as it did before threads
  }
}

let connectionAskInFlight: Promise<unknown> | null = null;

async function generateInsightOnce(
  agent: string | undefined,
  kind?: string,
  hooks?: OpHooks,
  opts?: InsightOpts
) {
  const k = kind === "weekly_read" ? "weekly_read" : "connection";
  const recent = recentInsightTexts(12);
  const recentThemes = k === "connection" ? recentInsightThemes() : new Set<string>();
  // The territory already covered (facet-pair keys) + the residue of rows whose
  // territory couldn't be derived. Only the connection pass is keyed — a weekly read
  // legitimately recurs on the same territory every week.
  const corpus = k === "connection" ? insightIntentCorpus() : { keys: [], unkeyedTexts: [] };
  // Serve-stale-then-revalidate, keyed on a coarse time bucket + the set of
  // recently-said insight texts AND the covered-territory keys, so cache identity and
  // guard identity are the same model (a new connection can't be masked by a stale
  // hit, and an identical same-window repeat returns instantly with no agent run).
  const cacheKind = k === "weekly_read" ? "weekly_read" : "insight";
  // The questions still open (finished ones close here, quietly), and their state in the
  // cache identity: a thread that was followed or answered is a different ask.
  const today = localDateISO();
  const threads = k === "connection" ? openThreadsFor(today) : [];
  const follow = threads.find((thread) => thread.id === opts?.followThread) ?? null;
  const cacheKey = insightCacheKey(k, recent, corpus.keys, [
    ...recentThemes,
    ...threads.map((thread) => `thread:${thread.id}:${thread.follow_ups.length}:${thread.verdict?.id ?? ""}`),
    ...(follow ? [`follow:${follow.id}`] : []),
  ]);
  const cached = getAiCache(cacheKind, cacheKey);
  if (cached && !cached.stale) {
    hooks?.onPhase?.("served from cache");
    return cached.result;
  }
  // The material-change gate (connection pass only — the weekly read has its own
  // once-a-week slot). The DATA half is read here, before the prompt, so a change that
  // lands while the agent thinks reads as news next time. Automatic callers (a brain
  // signal's review, the nightly slot) are gated; an explicit ask (the PWA's "look for
  // a connection", MCP generate_insight — `gate: false`) always runs, and is recorded
  // like any other answer so the next automatic ask knows the picture was just read.
  const gateDate = localDateISO();
  const data = k === "connection" ? readInsightData(gateDate) : null;
  if (data && opts?.gate !== false) {
    const verdict = refreshVerdict(
      readInsightAnswer(),
      { material: insightMaterial(data, recent, corpus.keys), drift: data.drift },
      { driftMinMs: INSIGHT_DRIFT_MIN_MS, failureBackoffMs: INSIGHT_FAILURE_BACKOFF_MS }
    );
    noteRefreshVerdict("insight", verdict);
    if (!verdict.refresh) {
      // The same calm silence as a found:false — this picture was already read and
      // nothing material has moved since. No agent ran, so nothing was tried.
      return {
        ok: false as const,
        error: "no genuine new insight",
        agent: null,
        tried: [] as { agent: string; error: string }[],
        agent_status: "ok" as const,
        skipped: verdict.reason,
      };
    }
  }
  // Recorded after the run with the corpus as it stands THEN: the generator's own new
  // insight is part of what it has already said, never news to itself.
  const recordAnswer = (outcome: RefreshAnswer["outcome"]) => {
    if (!data) return;
    try {
      const after = k === "connection" ? insightIntentCorpus() : corpus;
      writeInsightAnswer({
        material: insightMaterial(data, recentInsightTexts(12), after.keys),
        drift: data.drift,
        at: Date.now(),
        outcome,
      });
    } catch {
      /* the gate's bookkeeping never fails the op */
    }
  };
  hooks?.onPhase?.(k === "weekly_read" ? "reading your week" : "looking for a connection");
  const measurable = k === "connection" ? measurablePredictions(today) : null;
  const openKeys = new Set(threads.map((thread) => thread.intent_key));
  const prompt =
    k === "weekly_read"
      ? buildWeeklyReadPrompt()
      : buildInsightPrompt(
          undefined,
          corpus.unkeyedTexts.filter((text) => !threads.some((thread) => text.startsWith(thread.noticed.slice(0, 80)))),
          upvotedInsightTexts(),
          corpus.keys.filter((key) => !openKeys.has(key)),
          {
            open: renderOpenThreads(threads, today),
            follow: follow?.id ?? null,
            measurable: measurable ? renderMeasurablePredictions(measurable) : "",
          }
        );
  // Only the weekly read is reshaped to the streaming contract + wired for deltas; a
  // connection insight keeps the bare-JSON prompt and (with no onDelta) delegates
  // straight to the one-shot rotation — unchanged.
  let chosen: string | null = null;
  let result: any = null;
  let tried: { agent: string; error: string }[] = [];
  try {
    const op = k === "weekly_read" ? "weekly_read" : "insight";
    const run = await runChosenStreaming(agent, prompt, {
      op,
      signal: hooks?.signal,
      // A bounded-read run: 300 s across every round, the background leash per turn.
      ...boundedReadLeashForOp(op),
      onDelta: hooks?.onDelta,
      boundedReads: true,
      acceptParsed: isInsightResult,
      schema: INSIGHT_SCHEMA,
    });
    chosen = run.agent;
    result = run.result;
    tried = run.tried;
  } catch (error) {
    const failure = agentFailure(error, hooks); // re-throws an explicit Stop: nothing is recorded
    recordAnswer("failed");
    return {
      ok: false as const,
      error: "no genuine new insight",
      ...failure,
      agent_status: agentStatusFor({ ok: false, ...failure }),
    };
  }
  const p: any = result.parsed;
  const underEating = fuelReadBacksUnderEating();
  // Recorded whether or not there is anything to tell: "it did not hold" with no text is
  // a finished question, and finishing it quietly is the point.
  const followUp = k === "connection" ? readThreadFollowUp(p, threads) : null;
  if (followUp) followInsightThread(followUp.thread.id, followUp, today);
  const verdict =
    k === "weekly_read"
      ? weeklyReadVerdict({ parsed: p, underEatingSupported: underEating })
      : insightVerdict({
          parsed: p,
          kind: k,
          keyCorpus: corpus.keys,
          recentTexts: recent,
          recentThemes,
          following: followUp ? { key: followUp.thread.intent_key } : undefined,
          underEatingSupported: underEating,
        });
  if (!verdict.accept) {
    // Distinguish "no agent configured / every attempt failed" from a legitimate
    // quiet answer (the agent ran and genuinely found nothing new). When the agent
    // DID parse a result, it succeeded — found:false is calm 'ok'.
    const status = verdict.agent_ran ? ("ok" as const) : agentStatusFor({ ok: false, agent: chosen, tried });
    recordAnswer(verdict.agent_ran ? "answered" : "failed");
    return {
      ok: false as const,
      error: "no genuine new insight",
      agent: chosen,
      tried,
      agent_status: status,
      ...(followUp ? { followed_thread: followUp.thread.id } : {}),
    };
  }
  // A weekly read stores through its own path: ONE suggestion per read (a change the
  // week earned wins, else its step toward the nearest milestone), what it said is
  // recorded for next week's repeat check, and its freshness signature is stamped so
  // a later serve can tell when the picture has moved past it (weeklyReadFreshness).
  const insight =
    "plan" in verdict
      ? storeWeeklyRead(verdict.plan)
      : addInsight({
          kind: k,
          text: verdict.text,
          rationale: p.rationale ?? null,
          next_step: p.next_step || null,
          status: "new",
          intent_key: verdict.key,
        });
  // A new connection is held as a question; an answered one was its thread's last word.
  if (measurable && !followUp) {
    try {
      holdInsight(insight as Record<string, unknown>, p.check, measurable, p.settled_by);
    } catch (error) {
      log.warn("[insight] stored without a thread", { error });
    }
  }
  recordAnswer("answered");
  const out = { ok: true as const, insight, agent: chosen, tried, agent_status: "ok" as const };
  // Short freshness by default (a quiet insight should refresh within the hour);
  // the nightly scheduler passes a longer window so the morning open is a fresh hit.
  const freshForMs = Number.isFinite(opts?.freshForMs as number) ? (opts!.freshForMs as number) : 60 * 60 * 1000;
  try {
    saveAiCache(cacheKind, cacheKey, {
      result: out,
      chosen_agent: chosen,
      ref_table: "insights",
      ref_id: (insight as any)?.id ?? null,
      freshForMs,
    });
  } catch {
    /* cache write never breaks the op */
  }
  return out;
}

// ---------- the insight gate's durable answer ----------
// One app_state row: the inputs the generator last answered for, when, and whether it
// actually answered. Written only from the agent path (a job worker or the scheduler),
// never from a GET, so it never disturbs a request memo; restart-stable by design,
// because the waste it stops spans deploys.
const INSIGHT_GATE_STATE_KEY = "insight_refresh_gate";

function readInsightData(date: string): RefreshInputs | null {
  try {
    return insightDataInputs(date);
  } catch {
    return null; // an unreadable picture never gates — the ask simply runs
  }
}

function insightMaterial(data: RefreshInputs, recent: string[], keys: string[]): string {
  return `${data.material}:${insightCorpusFingerprint(recent, keys)}`;
}

function readInsightAnswer(): RefreshAnswer | null {
  try {
    const raw = getAppState(INSIGHT_GATE_STATE_KEY);
    const v = raw ? JSON.parse(raw) : null;
    if (!v || typeof v.material !== "string" || typeof v.drift !== "string" || !Number.isFinite(v.at)) return null;
    return { material: v.material, drift: v.drift, at: Number(v.at), outcome: v.outcome === "failed" ? "failed" : "answered" };
  } catch {
    return null;
  }
}

function writeInsightAnswer(answer: RefreshAnswer): void {
  setAppState(INSIGHT_GATE_STATE_KEY, JSON.stringify(answer));
}

// Fingerprint an insight pass: the kind + a coarse hour bucket + the dedup floor —
// both halves of it, the recently-said texts AND the covered-territory keys. Keeping
// the keys out would let a newly-covered connection be served from a cache built
// before the guard knew about it. A new said-set, new territory, or a fresh hour
// busts it.
export function insightCacheKey(
  kind: string,
  recent: string[],
  keys: string[] = [],
  themes: string[] = []
): string {
  const hourBucket = new Date().toISOString().slice(0, 13); // YYYY-MM-DDTHH
  return fingerprint({
    kind,
    hourBucket,
    recent: [...recent].map((t) => String(t).trim().toLowerCase()).sort(),
    keys: [...keys].map((k) => String(k).trim()).sort(),
    themes: [...themes].map((t) => String(t).trim()).sort(),
  });
}

// ---------- chat distill (lifted from the inlined api.ts / mcp.ts reset paths) ----------
// Distill durable facts (preferences, constraints, decisions) from a chat history
// into memory via ONE agent call, then return the counts. The caller decides when
// to archive (the durable path archives FIRST, then distills in the background;
// the legacy inline path distilled then archived). Never throws — a dead agent
// yields distilled:0 with note:"agent unavailable". `history` is the pre-archive
// messages (so the worker can distill an already-archived conversation).
export async function distillChat(
  agent: string | undefined,
  history: { role: string; content: string }[],
  hooks?: OpHooks
): Promise<{ ok: true; distilled: number; farewell?: string; note?: string }> {
  if (!Array.isArray(history) || !history.length) return { ok: true as const, distilled: 0 };
  hooks?.onPhase?.("remembering what matters");
  let distilled = 0;
  let farewell: string | undefined;
  let note: string | undefined;
  try {
    const prompt = buildChatDistillPrompt(history.map((m) => ({ role: m.role, content: m.content })));
    const { result } = await runChosen(agent, prompt, {
      op: "chat_distill",
      signal: hooks?.signal,
      timeoutMs: backgroundTimeoutForOp("chat_distill"),
      // Without a contract ANY parseable object stopped the rotation — including
      // another op's payload from a confused CLI.
      acceptParsed: isChatDistillResult,
      schema: CHAT_DISTILL_SCHEMA,
    });
    if (result.parsed) {
      distilled = saveDistilledMemories(result.parsed);
      const f = (result.parsed as any).farewell;
      if (typeof f === "string" && f.trim()) farewell = f.trim().slice(0, 240);
    } else {
      note = "agent unavailable";
    }
  } catch (error) {
    if (hooks?.signal?.aborted) throw error;
    note = "agent unavailable";
  }
  return { ok: true as const, distilled, ...(farewell ? { farewell } : {}), ...(note ? { note } : {}) };
}

// What an onboarding pass put in place. Shared by the plain onboard op and the
// first-run welcome (src/coachOps/welcome.ts), which reports it back to the PWA.
export interface OnboardApplied {
  about_me: boolean;
  profile: boolean;
  goal: string | null;
  /** Present only when they said they do not lift, and it landed. */
  lifting?: "no";
  lift_days: number[];
  /** The split they named for the lifting week ("upper/lower"), when one landed. */
  lift_split: string | null;
  /** What they said they have to train with, when it landed. */
  equipment?: string;
  /** The weekdays they named for running (0 = Sunday), when they landed. */
  run_days: number[];
  supplements: number;
  memories: number;
  context_events: number;
  movement_considerations: number;
  /** The stated running goal's mode, when one landed ("race" | "standing"). */
  endurance_goal: "race" | "standing" | null;
}

export function emptyOnboardApplied(): OnboardApplied {
  return {
    about_me: false,
    profile: false,
    goal: null,
    endurance_goal: null,
    lift_days: [],
    lift_split: null,
    run_days: [],
    supplements: 0,
    memories: 0,
    context_events: 0,
    movement_considerations: 0,
  };
}

// The stated goal word onto the profile's goal_mode (lose | maintain | gain). A
// recomposition is maintenance-calorie training with protein held high, so it lands as
// `maintain` and the intent itself is remembered in their words — never dropped.
const ONBOARD_GOAL_MODES: Record<string, "lose" | "maintain" | "gain"> = {
  lose: "lose",
  maintain: "maintain",
  gain: "gain",
  recomp: "maintain",
};

// The deterministic base — never lose what they said. Their own words become about_me
// and the KB-recognized supplements are captured, before any agent is asked anything.
export function applyOnboardBase(raw: string, applied: OnboardApplied): void {
  try {
    setProfile({ about_me: raw.slice(0, 8000) });
    applied.about_me = true;
  } catch (err) { log.warn("[onboard] could not store the athlete's own words", { error: err }); }
  try {
    applied.supplements = understandSupplements(raw, { strict: true }).length;
  } catch (err) { log.debug("[onboard] no supplements understood from the text", { error: err }); }
}

// A running goal already stated, restated in new words: the fields the new words did
// not carry stand. The weekly volume and session count are about the person's running,
// not one race, so they always carry; the race's own details (its distance, target,
// name) carry only when it is the same race (same date or name) or the same standing aim.
function mergeStatedEnduranceGoal(stored: EnduranceGoal, said: EnduranceGoal): EnduranceGoal | null {
  const sameAim =
    stored.mode === said.mode &&
    (said.mode !== "race" ||
      stored.date === said.date ||
      (!!stored.event && !!said.event && stored.event.trim().toLowerCase() === said.event.trim().toLowerCase()));
  const merged: Record<string, unknown> = { ...said };
  const keep = sameAim
    ? (["weekly_km", "weekly_sessions", "distance_km", "target", "event", "label"] as const)
    : (["weekly_km", "weekly_sessions"] as const);
  for (const key of keep) if (merged[key] == null && stored[key] != null) merged[key] = stored[key];
  return normalizeEnduranceGoal(merged);
}

// "I don't lift" → training_intent.strength_role "none", so no lifting week is composed
// for them (welcome.ts). Their own words are the check on the extraction, both ways:
//   - a PAUSE ("can't lift this month, sore shoulder") or a plain "I lift" / "I want to
//     start lifting" beats a wrong "no", and so do lifting weekdays they named;
//   - on an install already training (a plan, recent lifting, or stated lifting weekdays), the text must
//     say it outright — an extraction alone never turns a lifter into a non-lifter.
// Saying they lift clears an earlier "no".
function applyStatedLifting(p: any, applied: OnboardApplied, raw: string): void {
  try {
    const said = liftingStatementFrom(raw, isLifting);
    if (said === "lifts" || applied.lift_days.length) {
      clearNoLifting();
      return;
    }
    const extracted = typeof p.lifting === "string" && p.lifting.trim().toLowerCase() === "no";
    if (!extracted || (said !== "none" && namesLiftingPause(raw))) return;
    if (said !== "none" && (isLifting() || getStrengthSchedule()?.days.length)) return;
    setProfile({ training_intent: { strength_role: "none" } });
    applied.lifting = "no";
  } catch (err) { log.warn("[onboard] could not store whether they lift", { error: err }); }
}

// Apply one parsed onboarding extraction (ONBOARD_SCHEMA) through the existing repo
// writers. Each field is best-effort on its own: one bad row never costs the rest.
//
// `raw` is the person's own text. On an install that already holds a stated running goal
// or run week (the MCP `onboard` tool and POST /api/onboard run on existing installs too),
// the extraction may change them only where the words EXPLICITLY state them: a race or
// event distance for the goal (run-words.ts statesRunningGoal), and every run weekday
// named in the text for the run week. Otherwise the stated facts stand; nothing is ever
// wiped by an extraction that carried nothing. Without `raw`, a stored one always stands.
export function applyOnboardParsed(p: any, applied: OnboardApplied, opts: { raw?: string } = {}): void {
  if (!p || typeof p !== "object") return;
  // What the patterns missed in their words (food-care-learn.ts); it can only add protection.
  if (opts.raw && Array.isArray(p.food_care_flags)) for (const flag of p.food_care_flags.slice(0, 6)) raiseCareFlag(flag ?? {}, opts.raw);
  if (typeof p.about_me === "string" && p.about_me.trim()) {
    try {
      setProfile({ about_me: p.about_me.trim().slice(0, 8000) }, { about_me_by: "agent" });
      applied.about_me = true;
    } catch (err) { log.warn("[onboard] could not store the agent's about_me", { error: err }); }
  }
  const pr = p.profile && typeof p.profile === "object" ? p.profile : {};
  const patch: any = {};
  for (const k of ["sex", "age", "height_cm", "weight_lb", "goal_weight_lb", "goal_date"])
    if (pr[k] != null && pr[k] !== "") patch[k] = pr[k];
  if (Object.keys(patch).length) {
    try {
      setProfile(patch);
      applied.profile = true;
    } catch (err) { log.warn("[onboard] could not apply the agent's profile patch", { error: err }); }
  }
  // The goal they named sets the journey's shape (profile.goal_mode, read through
  // effectiveGoalMode). An unrecognized word changes nothing.
  const goalWord = typeof p.goal === "string" ? p.goal.trim().toLowerCase() : "";
  const goalMode = ONBOARD_GOAL_MODES[goalWord];
  if (goalMode) {
    try {
      setProfile({ goal_mode: goalMode });
      applied.goal = goalWord;
      applied.profile = true;
    } catch (err) { log.warn("[onboard] could not apply the stated goal", { error: err }); }
    if (goalWord === "recomp") {
      try {
        addMemory("Wants a body recomposition: lose fat while building muscle", "goal", "onboard");
        applied.memories++;
      } catch (err) { log.debug("[onboard] could not remember the recomposition goal", { error: err }); }
    }
  }
  // Weekdays they NAMED for lifting are the stated strength schedule — the same fact chat
  // records — so the first week lands on real weekdays. A bare count stays a memory below.
  // A split they NAMED rides on the same schedule, in their words, so the first week is
  // held to it (the composer's STATED SPLIT line, the plan-quality stated_split check).
  const split = typeof p.lift_split === "string" ? p.lift_split.replace(/\s+/g, " ").trim().slice(0, 60) : "";
  if (Array.isArray(p.lift_days) && p.lift_days.length) {
    const days = [...new Set(p.lift_days.map((d: any) => Number(d)).filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6))] as number[];
    if (days.length && days.length < 7) {
      try {
        setProfile({
          strength_schedule: { days: days.map((dow) => ({ dow })), source: "chat", ...(split ? { split } : {}) },
        });
        applied.lift_days = days.sort((a, b) => a - b);
        if (split) applied.lift_split = split;
      } catch (err) { log.warn("[onboard] could not store the stated lifting weekdays", { error: err }); }
    }
  }
  if (split && !applied.lift_split) {
    // No weekdays named this time: a stored lifting week carries the split; with none,
    // it is remembered in their words (the composer reads memory) rather than inventing
    // a week of weekdays to hang it on.
    try {
      const stored = getStrengthSchedule();
      if (stored?.days.length) setProfile({ strength_schedule: { ...stored, split } });
      else {
        addMemory(`Lifts a ${split} split`, "preference", "onboard");
        applied.memories++;
      }
      applied.lift_split = split;
    } catch (err) { log.warn("[onboard] could not store the stated split", { error: err }); }
  }
  applyStatedLifting(p, applied, opts.raw ?? "");
  // What they have to train with, in their words, so the first week is built for it.
  let awaySaved = false;
  if (typeof p.equipment === "string" && p.equipment.trim() && opts.raw) {
    try {
      const stated = recordStatedEquipment({ equipment: p.equipment, message: opts.raw, quoted_only: true });
      if (stated.ok) applied.equipment = p.equipment.trim().slice(0, 200);
      awaySaved = stated.ok && stated.until != null;
    } catch (err) { log.warn("[onboard] could not store the stated equipment", { error: err }); }
  }
  // Weekdays they NAMED for running are the stated endurance schedule — the same fact
  // chat's set_endurance_schedule records — so the run engine places the runs where they
  // said. Without it the engine fits the runs around the lifting week, and a first week
  // that said "quality run Wednesday" showed intervals on a lifting Tuesday.
  const runDays = Array.isArray(p.endurance_schedule?.days) ? p.endurance_schedule.days : [];
  if (runDays.length) {
    try {
      const days = runDays
        .map((d: any) => ({ dow: Number(d?.dow), kind: typeof d?.kind === "string" ? d.kind : "any" }))
        .filter((d: { dow: number }) => Number.isInteger(d.dow) && d.dow >= 0 && d.dow <= 6);
      // A run week already stated changes only when the text names EVERY day the
      // extraction read; one it cannot see in their words keeps the stored week whole.
      const stored = getStandingEnduranceSchedule();
      const named = new Set(namedWeekdays(opts.raw ?? "").days.map((d) => d.dow));
      const explicit = days.every((d: { dow: number }) => named.has(d.dow));
      if (days.length && days.length < 7 && (!stored?.days.length || explicit)) {
        setProfile({ endurance_schedule: { days, source: "chat" } });
        applied.run_days = getStandingEnduranceSchedule()?.days.map((d) => d.dow) ?? [];
      }
    } catch (err) { log.warn("[onboard] could not store the stated run days", { error: err }); }
  }
  // A running goal they STATED is the profile's endurance goal — the same fact chat's
  // set_endurance_goal records — so the run engine and the race build plan from it. A
  // first-run walk said "half marathon on Nov 15, under 1:50": without this it landed
  // only as a dated life event, and the first week talked about a quality run the
  // calendar never showed. An unusable shape (a race with no date) changes nothing.
  // A goal already stated is replaced only when the words state a running goal, and then
  // merged so what the new words left out stands (mergeStatedEnduranceGoal).
  const enduranceGoal = p.endurance_goal ? normalizeEnduranceGoal(p.endurance_goal) : null;
  if (enduranceGoal) {
    try {
      const stored = normalizeEnduranceGoal(getProfile()?.endurance_goal_json);
      const next = !stored
        ? enduranceGoal
        : statesRunningGoal(opts.raw ?? "")
          ? mergeStatedEnduranceGoal(stored, enduranceGoal)
          : null;
      if (next) {
        setProfile({ endurance_goal: next });
        applied.endurance_goal = next.mode;
        applied.profile = true;
      }
    } catch (err) { log.warn("[onboard] could not store the stated running goal", { error: err }); }
  }
  if (Array.isArray(p.supplements) && p.supplements.length) {
    let n = 0;
    for (const it of p.supplements) {
      if (it?.name) {
        try {
          addSupplement(it);
          n++;
        } catch (err) { log.debug("[onboard] skipped one supplement", { error: err }); }
      }
    }
    if (n) applied.supplements = n; // the agent's structured set supersedes the deterministic count
  }
  if (Array.isArray(p.memories))
    for (const m of p.memories) {
      if (m?.content) {
        try {
          addMemory(String(m.content), m.kind, "onboard");
          applied.memories++;
        } catch (err) { log.debug("[onboard] skipped one memory", { error: err }); }
      }
    }
  if (Array.isArray(p.context_events))
    for (const ev of p.context_events) {
      // The same time away, already kept above with its dates.
      if (awaySaved && ev?.kind === "trip" && !ev.start_date) continue;
      if (ev?.title || ev?.kind) {
        try {
          addContextEvent({
            kind: ev.kind,
            title: ev.title,
            detail: ev.detail,
            start_date: ev.start_date,
            end_date: ev.end_date,
            meta: ev.meta,
          });
          applied.context_events++;
        } catch (err) { log.debug("[onboard] skipped one context event", { error: err }); }
      }
    }
  // A lasting, painless condition goes onto the profile — never a context event,
  // because an injury event would hard-gate the very lifts they want kept.
  if (Array.isArray(p.movement_considerations) && p.movement_considerations.length) {
    try {
      const items = p.movement_considerations.map((item: any) => ({ ...item, source: "onboard" }));
      setProfile({ movement_considerations: { items } });
      applied.movement_considerations = movementConsiderationsRead()?.items.length ?? 0;
    } catch (err) { log.warn("[onboard] could not store the stated movement considerations", { error: err }); }
  }
  // days_per_week stays a soft signal (remembered), not an auto plan rewrite — the
  // week composer reads it from memory when it builds the first week.
  if (pr.days_per_week != null && Number(pr.days_per_week) > 0) {
    try {
      addMemory(`Trains about ${Number(pr.days_per_week)} days/week`, "preference", "onboard");
      applied.memories++;
    } catch (err) { log.debug("[onboard] could not remember the weekly training cadence", { error: err }); }
  }
}

// Frictionless onboarding: ONE free-text intro → understood + applied, then onboarded.
// "Get me started and let me go." The deterministic base ALWAYS runs first (the
// athlete's words are never lost — about_me is saved, KB-recognized supplements are
// captured), then an agent enriches it (profile numbers, goal, stated lifting days,
// memories, injuries, the long-tail supplements). Fail-open: no agent → the
// deterministic base stands. Marks onboarded at the end regardless, so a flaky agent
// never traps the user on setup.
export async function onboardFromText(
  agent: string | undefined,
  text: string,
  hooks?: OpHooks
): Promise<{
  ok: true;
  source: "agent" | "deterministic" | "empty";
  applied: OnboardApplied;
}> {
  const raw = String(text ?? "").trim();
  const applied = emptyOnboardApplied();
  if (!raw) {
    try {
      setSettings({ onboarded: true });
    } catch (err) { log.warn("[onboard] could not mark the profile onboarded", { error: err }); }
    return { ok: true as const, source: "empty", applied };
  }

  learnFoodCare(raw, { own: "about_me" });
  applyOnboardBase(raw, applied);

  let source: "agent" | "deterministic" = "deterministic";
  try {
    hooks?.onPhase?.("getting to know you");
    const { result } = await runChosen(agent, buildOnboardPrompt(raw, { care: foodCareRule(computeGoalCheck()) }), {
      op: "onboard",
      timeoutMs: interactiveTimeoutForOp("onboard"),
      signal: hooks?.signal,
      schema: ONBOARD_SCHEMA,
    });
    const p: any = result.parsed;
    if (p && typeof p === "object") {
      source = "agent";
      applyOnboardParsed(p, applied, { raw });
    }
  } catch (error) {
    if (hooks?.signal?.aborted) throw error;
    // Fail-open: the deterministic base already applied.
  }

  try {
    setSettings({ onboarded: true });
  } catch (err) { log.warn("[onboard] could not mark the profile onboarded", { error: err }); }
  return { ok: true as const, source, applied };
}

// Host-side research for the optional POST /api/research + MCP `research` tool.
// Runs a cited, web-grounded evidence pass and returns the cached rows. Gated by
// settings.research_enabled — when off it serves only what's already cached and
// reports ok:false (never reaches the network). INFORMATIONAL, not medical advice.
export async function runResearch(
  question: string,
  opts: { markers?: string[]; agent?: string; force?: boolean } = {}
) {
  return researchEvidence(String(question ?? ""), opts.markers ?? [], { agent: opts.agent, force: opts.force });
}

// ---------- self-updating memory ops (Stream 2) ----------

/**
 * Apply one librarian plan to the live memory store, through the repo functions
 * (which MARK, never hard-delete). Exported so the protection floor below is
 * testable without an agent in the loop; `consolidateMemory` is the only caller in
 * production.
 */
export function applyMemoryConsolidation(plan: any): { merged: number; superseded: number; promoted: number } {
  const p: any = plan;
  const rows = listMemory(200, { includeSuperseded: true, raw: true }) as any[];
  // What they said about their health and food targets is kept word for word: a merged or
  // reworded row could no longer be read back (food-care.ts), so the librarian never sees one move.
  const idSet = new Set(rows.filter((m: any) => m.source !== FOOD_CARE_SOURCE).map((m: any) => Number(m.id)));
  const byId = new Map<number, any>(rows.map((m: any) => [Number(m.id), m]));
  let merged = 0,
    superseded = 0,
    promoted = 0;

  // The floor under the librarian. The consolidation prompt is TOLD not to supersede a
  // goal or constraint the user stated themselves, but an instruction is not an
  // enforcement: one hallucinated id and a nightly unattended pass would quietly retire
  // the athlete's own words in favour of something Cairn merely inferred. So the server
  // refuses it. Deliberately narrow — only a USER-stated goal/constraint is protected,
  // and only from being replaced by something that is not also user-stated (a user
  // correcting their own goal still lands). A refusal is a quiet skip, never an error:
  // the rest of the pass is good work and must still apply.
  const PROTECTED_KINDS = new Set(["goal", "constraint"]);
  const userStated = (row: any): boolean => String(row?.source ?? "").toLowerCase() === "user";
  const isProtected = (id: number): boolean => {
    const row = byId.get(Number(id));
    return !!row && userStated(row) && PROTECTED_KINDS.has(String(row.kind ?? "").toLowerCase());
  };

  // MERGES: fold every other id into the first, with one combined sentence.
  for (const m of Array.isArray(p.merges) ? p.merges : []) {
    const ids = (Array.isArray(m?.ids) ? m.ids : []).map(Number).filter((n: number) => idSet.has(n));
    if (ids.length < 2 || !m?.content) continue;
    const [keep, ...rest] = ids;
    try {
      updateMemory(keep, { content: String(m.content), kind: m.kind });
      for (const dup of rest) {
        // Folding a user-stated goal into a row the user did not state is a supersede
        // wearing a merge's clothes — the surviving row is the other one.
        if (isProtected(dup) && !userStated(byId.get(Number(keep)))) continue;
        supersedeMemory(dup, { replacementId: keep, reason: "merged duplicate" });
        merged++;
      }
    } catch {
      /* skip a bad row, keep going */
    }
  }
  // SUPERSEDES: a later fact contradicts an older one.
  for (const s of Array.isArray(p.supersedes) ? p.supersedes : []) {
    const id = Number(s?.id);
    if (!idSet.has(id)) continue;
    // A supersede writes its replacement through addMemory, which sources it
    // "supersede" — never "user". So a protected row can never be retired down this
    // path, which is exactly the intent: the athlete changes their own goal by saying
    // so, not by a consolidation pass deciding they have.
    if (isProtected(id)) continue;
    try {
      supersedeMemory(id, { content: s?.replacement, reason: s?.reason || "superseded" });
      superseded++;
    } catch (err) { log.debug("[memory] one supersede did not apply", { error: err }); }
  }
  // PROMOTIONS: a recurring observation has become a stable trait.
  for (const pr of Array.isArray(p.promotions) ? p.promotions : []) {
    const id = Number(pr?.id);
    if (!idSet.has(id) || !pr?.kind) continue;
    try {
      updateMemory(id, { content: pr?.content, kind: String(pr.kind) });
      promoted++;
    } catch (err) { log.debug("[memory] one promotion did not apply", { error: err }); }
  }
  return { merged, superseded, promoted };
}

// Quiet memory consolidation: ask an agent to propose merges / supersessions /
// promotions over the live store, then apply them through the repo functions
// (which MARK, never hard-delete). Calm by default — an empty result is a clean
// no-op. Scheduled nightly; also callable on demand. NEVER notifies.
export async function consolidateMemory(agent: string | undefined) {
  const prompt = buildMemoryConsolidationPrompt();
  let run: FallbackResult;
  try {
    run = await runChosen(agent, prompt, {
      op: "memory_consolidation",
      timeoutMs: backgroundTimeoutForOp("memory_consolidation"),
      acceptParsed: isMemoryConsolidationResult,
      schema: MEMORY_CONSOLIDATION_SCHEMA,
    });
  } catch (error) {
    return { ok: false as const, error: "agent returned no usable plan", ...agentFailure(error) };
  }
  const { agent: chosen, result, tried } = run;
  const p: any = result.parsed;
  if (!p || typeof p !== "object")
    return { ok: false as const, error: "agent returned no usable plan", agent: chosen, tried };
  return { ok: true as const, ...applyMemoryConsolidation(p), agent: chosen, tried };
}

// Grow profile.about_me into a coherent person-model from typed memory + family +
// check-ins. AUGMENTS, never overwrites blindly — the prompt preserves existing
// (user-authored) content, and we only write when the agent reports a real change.
export async function growAboutMe(agent: string | undefined) {
  const prompt = buildAboutMeGrowthPrompt();
  let run: FallbackResult;
  try {
    run = await runChosen(agent, prompt, {
      op: "about_me_growth",
      timeoutMs: backgroundTimeoutForOp("about_me_growth"),
      schema: ABOUT_ME_GROWTH_SCHEMA,
    });
  } catch (error) {
    return {
      ok: false as const,
      changed: false as const,
      error: "agent returned no usable profile growth",
      ...agentFailure(error),
    };
  }
  const { agent: chosen, result, tried } = run;
  const p: any = result.parsed;
  const text = p && typeof p === "object" ? String(p.about_me ?? "").trim() : "";
  // An agent may have written part of that text, so nothing here is kept without asking them.
  raiseCareFlags(p?.food_care_flags, String((getProfile() || {}).about_me ?? ""), { ask: true });
  if (!p || typeof p !== "object" || p.changed === false || !text) {
    return { ok: true as const, changed: false, agent: chosen, tried };
  }
  const before = String((getProfile() || {}).about_me ?? "").trim();
  if (text === before) return { ok: true as const, changed: false, agent: chosen, tried };
  const profile = setProfile({ about_me: text }, { about_me_by: "agent" });
  return { ok: true as const, changed: true, profile, agent: chosen, tried };
}

// Write the plain-language NARRATIVE over the DETERMINISTIC reaction-model patterns
// — the warm "how your body responds" read that reactionModelForCoach() / GET
// /api/reaction-model / the coach context surface (the slot was dangling: nothing
// wrote it). Reads the cached model via the repo; with ZERO patterns there's nothing
// to narrate, so it SKIPS the agent entirely (a cheap, calm no-op that never touches
// an existing narrative). Otherwise ONE agent turn writes 2-3 grounded sentences,
// validated to a non-empty string and clamped before persist. Fail-open: no agent /
// a wrong-shape reply / any throw is a no-op; deterministic rebuilds already clear
// prose tied to the prior evidence set.
// The `run` dep is injectable so tests can drive the success path offline without a
// CLI; production callers (the nightly scheduler) omit it and get the real rotation.
export async function refreshReactionNarrative(
  agent: string | undefined,
  hooks?: OpHooks,
  deps?: { run?: typeof runChosen }
) {
  const run = deps?.run ?? runChosen;
  const model = reactionModelForCoach();
  const patterns = Array.isArray(model?.patterns) ? model.patterns : [];
  // No patterns → nothing to say. Skip the agent call; saveReactionModel already
  // cleared prose tied to the prior evidence set.
  if (!patterns.length) return { ok: true as const, skipped: true as const };
  hooks?.onPhase?.("summarizing how your body responds");
  try {
    const prompt = buildReactionNarrativePrompt(patterns);
    const {
      agent: chosen,
      result,
      tried,
    } = await run(agent, prompt, {
      op: "reaction_narrative",
      signal: hooks?.signal,
      acceptParsed: isReactionNarrativeResult,
      schema: REACTION_NARRATIVE_SCHEMA,
    });
    const p: any = result?.parsed;
    const text = p && typeof p === "object" ? String(p.narrative ?? "").trim() : "";
    if (!text) {
      // Wrong-shape / empty reply → keep the prior narrative untouched.
      return {
        ok: false as const,
        error: "agent returned no usable narrative",
        agent: chosen,
        tried,
        agent_status: agentStatusFor({ ok: false, agent: chosen, tried }),
      };
    }
    setReactionNarrative(text);
    return { ok: true as const, narrative: clipProse(text, 600), agent: chosen, tried, agent_status: "ok" as const };
  } catch (error) {
    // Any failure degrades to a no-op; the existing narrative stands.
    return { ok: false as const, error: "agent returned no usable narrative", ...agentFailure(error, hooks) };
  }
}
