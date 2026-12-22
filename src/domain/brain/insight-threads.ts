// Following the team's open questions: which one to look at, and what to tell the agent
// about each. The rows, their bounds and how they close are src/repo/brain/insight-threads.ts.
import { THREAD_FINDINGS, type ThreadFinding } from "../../brain/decision-contract.js";
import type { ProposedExpectation } from "../../brain/expectation-contract.js";
import { getBrainDecision } from "../../repo/brain-decisions.js";
import {
  followInsightThread,
  openInsightThread,
  settleInsightThreads,
  type InsightThread,
} from "../../repo/brain/insight-threads.js";
import { addDaysISO, clipText, localDateISO } from "../../repo/shared.js";
import { evaluateExpectation } from "./evaluation-service.js";
import { describePrediction, settlePrediction, type MeasurablePredictions } from "./measurable-predictions.js";

/** The least time between two looks at one thread that has no answer yet. */
const FOLLOW_REST_DAYS = 3;

// Which metric a signal from each domain can move. A thread measured on it goes first.
const SIGNAL_METRICS: Readonly<Record<string, readonly string[]>> = {
  training: ["exercise_est_1rm_trend", "session_performance_feedback", "joint_pain_or_soreness", "plan_day_adherence"],
  nutrition: ["weight_trend_lb_wk", "body_measurement_direction"],
  health: ["marker_direction", "body_measurement_direction"],
  recovery: ["recovery_hrv_delta", "recovery_rhr_delta", "sleep_duration_delta", "vo2max_trend"],
};

function lastLookedAt(thread: InsightThread): string {
  return thread.follow_ups.at(-1)?.on ?? thread.opened_on;
}

/**
 * The one thread worth a look now: an answer nobody has told yet, then one measured on
 * what just moved, then the one left longest. Null when every open thread was looked at
 * in the last few days, or none is open.
 */
export function pickThreadToFollow(
  opts: { domain?: string | null; asOf?: string; threads?: InsightThread[] } = {}
): InsightThread | null {
  const asOf = opts.asOf ?? localDateISO();
  const rested = addDaysISO(asOf, -FOLLOW_REST_DAYS) ?? asOf;
  const moved = new Set(SIGNAL_METRICS[String(opts.domain ?? "")] ?? []);
  const rank = (thread: InsightThread) =>
    thread.verdict ? 0 : moved.has(String(thread.expectation?.metric_key ?? "")) ? 1 : 2;
  return (
    (opts.threads ?? settleInsightThreads(asOf))
      .filter((thread) => thread.verdict || lastLookedAt(thread) <= rested)
      .sort((a, b) => rank(a) - rank(b) || lastLookedAt(a).localeCompare(lastLookedAt(b)) || a.id - b.id)[0] ?? null
  );
}

/** What the record says about the claim so far, from the evaluator that will settle it. */
function sinceThen(thread: InsightThread, asOf: string): string {
  if (thread.verdict)
    return `ANSWERED: the measurement ${thread.verdict.verdict === "aligned" ? "came out as expected" : "did not come out as expected"} ${JSON.stringify(thread.verdict.actual ?? {})}`;
  const notes = thread.follow_ups.map((entry) => `${entry.on} ${entry.finding}: ${entry.note}`);
  if (thread.expectation && asOf > thread.expectation.window_start) {
    const decision = getBrainDecision(thread.id);
    let soFar: ReturnType<typeof evaluateExpectation> = null;
    try {
      soFar = decision
        ? evaluateExpectation(
            {
              ...thread.expectation,
              window_end: asOf < thread.expectation.window_end ? asOf : thread.expectation.window_end,
            },
            decision,
            asOf
          )
        : null;
    } catch {
      soFar = null;
    }
    notes.push(
      soFar?.actual && soFar.verdict !== "inconclusive"
        ? `so far ${soFar.verdict === "aligned" ? "heading the expected way" : "not heading the expected way"} ${JSON.stringify(soFar.actual)}`
        : "too little measured so far to lean either way"
    );
  }
  return notes.length ? notes.join("; ") : "nothing recorded since; read it from the data below";
}

/** The OPEN THREADS lines for the insight prompt, one per thread, bounded by the open cap. */
export function renderOpenThreads(threads: readonly InsightThread[], asOf: string = localDateISO()): string[] {
  return threads.map(
    (thread) =>
      `#${thread.id}, noticed ${thread.opened_on}: ${JSON.stringify(thread.noticed)}\n    Would settle it: ${
        thread.check ?? "nothing measured; judge it from the data"
      }\n    Since: ${sinceThen(thread, asOf)}`
  );
}

/** The follow-up an agent reported, when it names a thread that is really open. */
export function readThreadFollowUp(
  parsed: unknown,
  threads: readonly InsightThread[]
): { thread: InsightThread; finding: ThreadFinding; note: string } | null {
  const raw = (parsed as { thread?: { id?: unknown; finding?: unknown; reason?: unknown } } | null)?.thread;
  if (!raw || typeof raw !== "object") return null;
  const thread = threads.find((candidate) => candidate.id === Number(raw.id));
  const finding = THREAD_FINDINGS.find((value) => value === raw.finding);
  const note = String(raw.reason ?? "").trim();
  return thread && finding && note ? { thread, finding, note } : null;
}

export { followInsightThread };

/** Hold a connection that was just told, with the check its author proposed if it can conclude. */
export function holdInsight(
  insight: { id?: unknown; text?: unknown; rationale?: unknown; intent_key?: unknown },
  check: unknown,
  measurable: MeasurablePredictions,
  settledBy?: unknown
): InsightThread | null {
  const expectation: ProposedExpectation | null = check ? settlePrediction(check, measurable).expectation : null;
  return openInsightThread({
    insight,
    expectation,
    // Nothing here measures it: what would settle it is still said, in words, and the next
    // look judges by that instead of by whatever it happens to notice.
    check: expectation
      ? describePrediction(expectation)
      : typeof settledBy === "string"
        ? clipText(settledBy, 300, { wordBoundary: true, collapseWhitespace: true }) || null
        : null,
    asOf: measurable.as_of,
  });
}
