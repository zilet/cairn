// A QUESTION THE TEAM IS HOLDING.
//
// A connection the insight pass notices used to be said once and then listed as "spent":
// nothing ever went back to see whether it held. Each one now opens a THREAD, an
// observe-tier row in the decision ledger (kind `observation`) that carries what was
// noticed and, where this athlete's record can answer it, one falsifiable expectation the
// ordinary nightly evaluator matures.
//
// The row is a notebook entry, never a change:
//   - its status is `observed` from birth to the end; opening, following and closing it
//     only edit `context.thread`, so no transition, Undo, announcement or review can fire;
//   - its verdict is about the observation, so the readers that learn from or report on
//     CHANGES (the response model, "what landed", the morning win) leave the kind out.
//
// It closes quietly: answered and told, refuted, stale, or waved off by the athlete.
import { db } from "../../db.js";
import { normalizeJsonObject, type JsonObject } from "../../brain/contract-utils.js";
import type { BrainDecision, ThreadFinding } from "../../brain/decision-contract.js";
import type { BrainEvaluation } from "../../brain/evaluation-contract.js";
import type { BrainExpectation, ProposedExpectation } from "../../brain/expectation-contract.js";
import { getBrainDecision, listBrainExpectations, patchBrainDecision, recordDecision } from "../brain-decisions.js";
import { latestBrainEvaluation } from "../brain-evaluations.js";
import { splitInsightIntentKey } from "../insight-intent.js";
import { addDaysISO, clipText, localDateISO, localDayOfStamp } from "../shared.js";

export const INSIGHT_THREAD_KIND = "observation";
/** The most questions held at once. A sixth closes the oldest one nothing is measuring. */
export const MAX_OPEN_THREADS = 5;
/** A thread nothing can settle is let go after this long. */
const UNMEASURED_STALE_DAYS = 35;
/** After its window closes, how long an unanswered or untold thread is kept. */
const AFTER_WINDOW_DAYS = 14;
const MAX_FOLLOW_UPS = 4;

export type ThreadCloseReason = "supported" | "refuted" | "stale" | "waved_off" | "made_room";

export interface ThreadFollowUp {
  on: string;
  finding: ThreadFinding;
  note: string;
}

export interface InsightThread {
  id: number;
  state: "open" | "closed";
  insight_id: number | null;
  intent_key: string | null;
  noticed: string;
  /** What would confirm or refute it, in words; null when nothing on record can. */
  check: string | null;
  opened_on: string;
  follow_ups: ThreadFollowUp[];
  closed_on: string | null;
  closed_reason: ThreadCloseReason | null;
  expectation: BrainExpectation | null;
  /** The newest verdict, when the evaluator has concluded one way or the other. */
  verdict: BrainEvaluation | null;
}

function hydrate(decision: BrainDecision | null): InsightThread | null {
  const thread = (decision?.context as { thread?: Record<string, unknown> } | null)?.thread;
  if (!decision?.id || decision.kind !== INSIGHT_THREAD_KIND || !thread) return null;
  const expectation = listBrainExpectations({ decisionId: decision.id, limit: 1 })[0] ?? null;
  const latest = expectation?.id ? latestBrainEvaluation(expectation.id) : null;
  return {
    id: Number(decision.id),
    state: thread.state === "closed" ? "closed" : "open",
    insight_id: Number(thread.insight_id) || null,
    intent_key: typeof thread.intent_key === "string" ? thread.intent_key : null,
    noticed: decision.summary,
    check: typeof thread.check === "string" ? thread.check : null,
    opened_on: decision.effective_date ?? localDayOfStamp(decision.created_at) ?? "",
    follow_ups: Array.isArray(thread.follow_ups) ? (thread.follow_ups as ThreadFollowUp[]) : [],
    closed_on: typeof thread.closed_on === "string" ? thread.closed_on : null,
    closed_reason: (thread.closed_reason as ThreadCloseReason | undefined) ?? null,
    expectation,
    verdict: latest && (latest.verdict === "aligned" || latest.verdict === "not_aligned") ? latest : null,
  };
}

/** Threads newest first. Bounded: the open ones are capped, closed ones are history. */
export function listInsightThreads(opts: { state?: "open" | "closed"; limit?: number } = {}): InsightThread[] {
  const rows = db
    .prepare(
      `SELECT id FROM brain_decisions
        WHERE kind = ? AND (? IS NULL OR json_extract(context_json, '$.thread.state') = ?)
        ORDER BY id DESC LIMIT ?`
    )
    .all(
      INSIGHT_THREAD_KIND,
      opts.state ?? null,
      opts.state ?? null,
      Math.max(1, Math.min(50, opts.limit ?? 20))
    ) as Array<{ id: number }>;
  return rows.flatMap(({ id }) => hydrate(getBrainDecision(Number(id))) ?? []);
}

export function getInsightThread(id: number): InsightThread | null {
  return hydrate(getBrainDecision(id));
}

function writeThread(id: number, patch: JsonObject): InsightThread | null {
  const decision = getBrainDecision(id);
  if (!hydrate(decision)) return null;
  const context = (decision!.context ?? {}) as { thread?: JsonObject };
  return hydrate(
    patchBrainDecision(id, {
      context: normalizeJsonObject({ ...context, thread: { ...(context.thread ?? {}), ...patch } }) ?? {},
    })
  );
}

export function closeInsightThread(id: number, reason: ThreadCloseReason, on: string = localDateISO()) {
  return writeThread(id, { state: "closed", closed_reason: reason, closed_on: on });
}

/**
 * Open a thread for a connection that was just stored. One thread per territory: a link
 * already being held is not opened twice. Returns null when it adds nothing to hold.
 */
export function openInsightThread(input: {
  insight: { id?: unknown; text?: unknown; rationale?: unknown; intent_key?: unknown };
  expectation: ProposedExpectation | null;
  check: string | null;
  asOf?: string;
}): InsightThread | null {
  const asOf = input.asOf ?? localDateISO();
  const insightId = Number(input.insight.id);
  const noticed = String(input.insight.text ?? "").trim();
  if (!insightId || !noticed) return null;
  const key = typeof input.insight.intent_key === "string" ? input.insight.intent_key : null;
  const open = settleInsightThreads(asOf);
  if (open.some((thread) => thread.insight_id === insightId || (key && samePair(thread.intent_key, key)))) return null;
  if (open.length >= MAX_OPEN_THREADS) {
    const oldestUnmeasured = [...open].reverse().find((thread) => !thread.expectation);
    // Every slot is waiting on a measurement: the new link is still told, just not held.
    if (!oldestUnmeasured) return null;
    closeInsightThread(oldestUnmeasured.id, "made_room", asOf);
  }
  const { decision } = recordDecision(
    {
      effective_date: asOf,
      kind: INSIGHT_THREAD_KIND,
      domain: "cross_domain",
      summary: clipText(noticed, 300, { wordBoundary: true }),
      rationale: String(input.insight.rationale ?? "").trim() || noticed,
      source: "insight_thread",
      source_ref_type: null,
      source_ref_key: null,
      status: "observed",
      autonomy_tier: "observe",
      risk_class: "low",
      reversible: true,
      context: {
        thread: {
          state: "open",
          insight_id: insightId,
          ...(key ? { intent_key: key } : {}),
          ...(input.check ? { check: clipText(input.check, 240, { wordBoundary: true }) } : {}),
          follow_ups: [],
        },
      },
      action: { insight_id: insightId },
    },
    input.expectation ? [input.expectation] : []
  );
  return hydrate(getBrainDecision(Number(decision.id)));
}

function samePair(a: string | null, b: string | null): boolean {
  const left = splitInsightIntentKey(a);
  const right = splitInsightIntentKey(b);
  return !!left && !!right && left.pair === right.pair;
}

/**
 * What a follow-up found. The evaluator outranks the words: while a thread's own
 * measurement is still running, a finding is noted and the thread stays open, and once it
 * has a verdict that verdict is the answer whatever the follow-up called it. A thread
 * nothing measures is answered by the finding itself.
 */
export function followInsightThread(
  id: number,
  input: { finding: ThreadFinding; note: string },
  asOf: string = localDateISO()
): InsightThread | null {
  const thread = getInsightThread(id);
  if (!thread || thread.state !== "open") return null;
  const answered: ThreadFinding | null = thread.verdict
    ? thread.verdict.verdict === "aligned"
      ? "supported"
      : "not_supported"
    : thread.expectation || input.finding === "unclear"
      ? null
      : input.finding;
  const followUps = [
    ...thread.follow_ups,
    { on: asOf, finding: answered ?? input.finding, note: clipText(input.note, 240, { wordBoundary: true }) },
  ].slice(-MAX_FOLLOW_UPS);
  return writeThread(id, {
    follow_ups: followUps as unknown as JsonObject[],
    ...(answered
      ? { state: "closed", closed_on: asOf, closed_reason: answered === "supported" ? "supported" : "refuted" }
      : {}),
  });
}

/**
 * Close what is finished, deterministically and without a word: the athlete waved the
 * insight off, its window closed a while ago, or nothing could ever settle it. Returns
 * the threads still open, newest first.
 */
export function settleInsightThreads(asOf: string = localDateISO()): InsightThread[] {
  const open = listInsightThreads({ state: "open", limit: 50 });
  return open.filter((thread) => {
    const reason = finishedBecause(thread, asOf);
    if (reason) closeInsightThread(thread.id, reason, asOf);
    return !reason;
  });
}

function finishedBecause(thread: InsightThread, asOf: string): ThreadCloseReason | null {
  const insight = thread.insight_id
    ? (db.prepare(`SELECT status, feedback FROM insights WHERE id = ?`).get(thread.insight_id) as
        | { status?: string; feedback?: string | null }
        | undefined)
    : undefined;
  if (!insight || insight.status === "dismissed" || insight.feedback === "down") return "waved_off";
  const lastDay = thread.expectation
    ? addDaysISO(thread.expectation.window_end, AFTER_WINDOW_DAYS)
    : addDaysISO(thread.opened_on, UNMEASURED_STALE_DAYS);
  if (!lastDay || asOf <= lastDay) return null;
  if (!thread.verdict) return "stale";
  return thread.verdict.verdict === "aligned" ? "supported" : "refuted";
}
