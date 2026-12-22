// Shared agent dispatch. Run a prompt with an explicit agent, or "auto"/blank to
// use the configured rotation (round-robin / random / priority) with fallthrough
// on failure. `opts.op` labels the run for agent-stats telemetry; `opts.timeoutMs`
// lets interactive callers shorten the leash. The "auto" path records telemetry
// itself (inside runAgentWithFallback); the explicit-agent path records one row
// here, failure-safe (telemetry never breaks the loop).
//
// This lives in its own leaf module so coachOps / dayread / research can share ONE
// copy: research can't import coachOps (coachOps imports research → a cycle), and
// three drifting hand-rolled copies is exactly what this consolidates.
import { recordAgentRun } from "./repo/agent-telemetry.js";
import { executionProfileForOp, pickAgentOrderForTask, pickResearchAgentOrder, taskForOp } from "./repo/settings.js";
import {
  DEFAULT_TIMEOUT_MS,
  agentAvailabilityHold,
  runAgentWithFallback,
  runAgentStreaming,
  withResolvedProfile,
  agentSupportsStream,
  usageColumns,
  usageOfThrownRun,
  type AgentUsage,
  type RunOpts,
  type StreamRunOpts,
  type AgentResult,
} from "./agents.js";
import { randomUUID } from "node:crypto";
import { executeCoachReadTool, type CoachReadToolExecutionContext } from "./brain/read-tool-runtime.js";
import {
  CHAT_ONLY_READS,
  COACH_READ_TOOL_CATALOG,
  type CoachReadToolName,
  type CoachReadToolRequest,
  type CoachReadToolResult,
} from "./brain/read-tools.js";
import { isCoachReadQueryTurn, normalizeCoachReadQueryTurn } from "./brain/query-loop-contract.js";
import type { OpHooks } from "./coachOps.js";
import { extractMarkedJson } from "./prompt.js";
import { createJobStreamFilter } from "./jobStreamFilter.js";
import { isAgentBusyError } from "./agent-busy.js";
import {
  type ContractRejection,
  describeRejection,
  explainContractRejection,
  noteContractRejection,
  rejectionSlug,
  resetContractRejection,
  takeContractRejection,
} from "./contractRejection.js";

// Pick the agent order for an op left "auto"/blank by the caller — generalized over
// EVERY task class via repo.pickAgentOrderForTask, which itself resolves a pin
// (agent_routes.<task>) before the class's default policy. research is the one
// bespoke case (web-capable-first; deliberately not a routable task, since a pin
// would defeat the point of grounding a claim in a live browse — see
// repo.pickResearchAgentOrder's own doc). Every other op folds to its task class via
// repo.taskForOp (most ops ARE their own class — case_conference/conference_*  →
// brain_review, evolve_program → proposal, marker_reconcile → health) and then to
// that class's policy: accuracy-critical (health/health_review/health_synthesis/
// brain_review) gets the Claude-first order; everything else rotates. Kept
// pure/testable: the injected repo funcs decide the actual order.
export function defaultOrderForOp(op: string): string[] {
  if (op === "research") return pickResearchAgentOrder();
  return pickAgentOrderForTask(taskForOp(op));
}

// Resolve the agent ORDER for an op: an explicitly-named agent (not "auto"/blank) is
// always a one-element order; otherwise defer entirely to defaultOrderForOp, which
// resolves any task pin before falling to the class default. Shared by runChosen and
// runChosenStreaming so "the first agent in the order" means the same thing to both
// (the streaming path only streams when that first agent is stream-capable).
export function resolveOrder(agent: string | undefined, op: string): string[] {
  if (agent && agent !== "auto") return [agent];
  return defaultOrderForOp(op);
}

// The op's server-owned execution profile (which model class, how much thinking —
// repo.TASK_EXECUTION_PROFILES), resolved per agent at spawn time so each provider in
// a rotation gets its OWN model name. Callers may pass their own resolver; an explicit
// model/reasoning on the opts still wins per field. Without this, effort was inherited
// from whatever the CLI's home settings said, so dev and prod ran at different depths.
function profileForRun(opts: { profile?: RunOpts["profile"] }, op: string): RunOpts["profile"] {
  return opts.profile ?? executionProfileForOp(op);
}

export async function runChosen(agent: string | undefined, prompt: string, opts: RunOpts & { op?: string } = {}) {
  const op = opts.op ?? "auto";
  // Per-task routing: when the caller left it "auto"/blank for a known task and the
  // user pinned that task to an enabled agent, run that agent. A no-op when nothing
  // is routed (the common case) — falls through to the op-aware default order.
  // BOTH paths go through runAgentWithFallback so a pinned agent gets the SAME
  // JSON-repair retry, circuit breaker, and telemetry as the rotation — a single
  // pin is just a one-element order. (resolveAgentForTask only returns a pin that's
  // already usable, so the one-element order won't be filtered out from under us.)
  // Unpinned falls to defaultOrderForOp, which routes medical-analysis ops to the
  // faithful health order and research to a web-capable-first order.
  const order = resolveOrder(agent, op);
  // Parse marker-aware by default: the prose-first (reply-marked) op contracts invite
  // free prose whose stray `{` would anchor plain extractJson on a non-JSON span and
  // blank the parse — even though the real JSON sits complete after the data marker.
  // extractMarkedJson slices past the markers first and degrades to EXACTLY extractJson
  // on marker-less text, so this is behavior-identical for every unmarked op contract
  // while making the reshaped ops parse on the one-shot path too (not just streamed).
  const fb = await runAgentWithFallback(order, prompt, {
    ...opts,
    profile: profileForRun(opts, op),
    extract: opts.extract ?? extractMarkedJson,
  });
  return { agent: fb.agent, result: fb.result, tried: fb.tried };
}

export const COACH_READ_MAX_ROUNDS = 3;
export const COACH_READ_ORDINARY_MAX_CALLS = 6;
const COACH_READ_CONFERENCE_MAX_CALLS = 12;
export const COACH_READ_ORDINARY_MAX_BYTES = 256 * 1024;
const COACH_READ_CONFERENCE_MAX_BYTES = 512 * 1024;

const COACH_READ_ARGS_CONTRACT: Readonly<Record<CoachReadToolName, string>> = Object.freeze({
  read_exercise_history:
    '{"exercise":"name","start_date":"YYYY-MM-DD|null","end_date":"YYYY-MM-DD|null","limit":"1..200"} (dates must both be null or both present; max 180 days)',
  read_training_window: '{"end_date":"YYYY-MM-DD|null","weeks":"1..12"}',
  read_marker_history: '{"marker":"canonical or familiar marker name","limit":"1..100"}',
  read_recovery_window: '{"end_date":"YYYY-MM-DD|null","days":"1..90"}',
  read_nutrition_window: '{"end_date":"YYYY-MM-DD|null","days":"1..42"}',
  read_body_composition_history: '{"limit":"1..120"}',
  read_life_context_window: '{"start_date":"YYYY-MM-DD","end_date":"YYYY-MM-DD"} (max 366 days)',
  read_decision_history:
    '{"kind":"day_read|session_suggestion|training_target|training_structure|exercise_rotation|nutrition_target|meal_plan|recovery_adjustment|health_directive|lifestyle_adjustment|goal_change|case_conference|observation|null","subject_key":"specific subject|null","limit":"1..50","before_id":"next_before_id from the last page|null"} (kind and subject_key both null = the most recent decisions of every kind)',
  read_current_plan_detail: '{"scope":"training","day_number":"1..14"} OR {"scope":"meal","day":"day name"}',
  read_activity_detail: '{"activity_id":"integer activity_id from the RECENT RUNS lines or read_training_window"}',
  read_run_week: "{} (no arguments)",
  read_health_summary: "{} (no arguments)",
  read_strength_progress: "{} (no arguments)",
  read_goal_progress: "{} (no arguments)",
  read_team_standing: "{} (no arguments)",
  read_today_session: '{"date":"YYYY-MM-DD|null"} (null = today)',
  read_chat_history:
    '{"query":"a few telling words|null","from_date":"YYYY-MM-DD|null","to_date":"YYYY-MM-DD|null","around_message_id":"message number|null","limit":"1..12"}',
});

export type CoachReadMode = "ordinary" | "conference";

// Streaming-aware bounded reads (Option C): when present, the loop's per-turn dispatch
// streams token-by-token through a marker-aware gate instead of the one-shot rotation.
// A coach_read PROTOCOL turn is bare JSON with no reply marker, so the gate emits nothing
// for it — the read rounds are effectively non-streamed and only the operation's final
// prose/JSON turn streams to the surface. `first` is the already-resolved stream-capable
// agent (the loop must NOT re-resolve the rotation order — cursor discipline). Any
// streaming failure for a turn falls back to the non-streaming rotation for that turn.
export interface CoachReadStreamConfig {
  onDelta: (chunk: string) => void;
  first: string;
  runStreaming?: (name: string, prompt: string, opts: StreamRunOpts) => Promise<AgentResult>;
  supportsStream?: (name: string) => boolean;
  /** Marker-aware gate factory (defaults to the job gate). Fresh instance per turn. */
  makeGate?: (onDelta: (chunk: string) => void) => { push: (piece: string) => void; finish: () => void };
}

export interface CoachReadRunOptions extends RunOpts {
  op?: string;
  mode?: CoachReadMode;
  /** Correlates the runtime's existing brain_tool_calls telemetry. */
  runId?: string;
  /** Integrator-owned sub-budget; never raises the mode ceiling. */
  maxCalls?: number;
  /**
   * Cap on ONE turn's CLI leash (and so on its spawn-permit wait). Without it every turn
   * may spend whatever is left of `timeoutMs`, so a wedged first turn burns the whole run
   * and no fallback agent ever gets a turn. Never raises `timeoutMs`.
   */
  turnTimeoutMs?: number;
  /** Opts the run into streaming its final turn through the bounded loop. */
  stream?: CoachReadStreamConfig;
}

// Wrap the loop's non-streaming `run` so each turn streams through a marker-aware gate,
// re-parses with the caller's extractor, and validates against the loop's own combined
// acceptParsed (which admits a coach_read protocol turn OR the op's final contract). A
// coach_read turn has no reply marker → the gate emits nothing, so read rounds stay
// invisible while the final turn streams. Any streaming miss (unparseable, contract
// miss, transport error) falls back to the non-streaming rotation for that turn, exactly
// preserving the loop's budget/rotation/fallback semantics.
function streamingCoachRun(
  config: CoachReadStreamConfig,
  fallback: NonNullable<CoachReadRunDeps["run"]>
): NonNullable<CoachReadRunDeps["run"]> {
  const runStreaming = config.runStreaming ?? runAgentStreaming;
  const supportsStream = config.supportsStream ?? agentSupportsStream;
  const makeGate = config.makeGate ?? createJobStreamFilter;
  return async (agent, prompt, opts) => {
    const streamAgent = agent && agent !== "auto" ? agent : config.first;
    // A held provider is never spawned, streamed or not: the rotation below skips it.
    if (streamAgent && supportsStream(streamAgent) && !agentAvailabilityHold(streamAgent)) {
      const op = opts.op ?? "auto";
      const started = Date.now();
      const gate = makeGate(config.onDelta);
      const requested = withResolvedProfile(streamAgent, {
        model: opts.model,
        reasoning: opts.reasoning,
        profile: profileForRun(opts, op),
      });
      try {
        const res = await runStreaming(streamAgent, prompt, {
          signal: opts.signal,
          timeoutMs: opts.timeoutMs,
          mcpConfigArgs: opts.mcpConfigArgs,
          model: opts.model,
          reasoning: opts.reasoning,
          profile: profileForRun(opts, op),
          priority: opts.priority,
          op,
          onDelta: gate.push,
        });
        gate.finish();
        const parsed = (opts.extract ?? extractMarkedJson)(res.raw);
        let accepted = !!parsed && typeof parsed === "object";
        let refusal: ContractRejection | null = null;
        if (accepted && opts.acceptParsed) {
          resetContractRejection();
          try {
            accepted = opts.acceptParsed(parsed) === true;
          } catch {
            accepted = false;
          }
          const noted = takeContractRejection();
          if (!accepted) refusal = explainContractRejection(noted, opts.schema, parsed);
        }
        if (accepted) {
          recordStreamedRun(op, streamAgent, started, true, true, res, undefined, requested);
          return { agent: streamAgent, result: { ...res, parsed }, tried: [] };
        }
        // Missing JSON / contract miss → the non-streaming rotation owns repair + fallthrough.
        recordStreamedRun(op, streamAgent, started, !!parsed, false, res, undefined, requested, refusal);
      } catch (e: any) {
        if (opts.signal?.aborted) throw e; // a deliberate Stop — never retry elsewhere
        // No spawn permit is a fact about the HOST, not about this agent or streaming:
        // the one-shot rotation below would queue for the same process-wide permit and
        // wait just as long. Hand the caller the typed busy error to defer on.
        if (isAgentBusyError(e)) throw e;
        recordStreamedRun(op, streamAgent, started, false, false, null, e?.message ?? String(e), requested);
      }
    }
    return fallback(agent, prompt, opts);
  };
}

type ChosenRun = Awaited<ReturnType<typeof runChosen>>;

export interface CoachReadRunDeps {
  run?: (agent: string | undefined, prompt: string, opts: RunOpts & { op?: string }) => Promise<ChosenRun>;
  execute?: (
    request: CoachReadToolRequest,
    context: CoachReadToolExecutionContext
  ) => CoachReadToolResult | Promise<CoachReadToolResult>;
  now?: () => number;
  createRunId?: () => string;
}

export type CompletedCoachRead = {
  request: CoachReadToolRequest;
  result: CoachReadToolResult;
};

function byteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

// The read catalog as prompt-ready rows (name + bounds + arg contract). Shared so the
// chat read loop (chatTurns.ts) can render its own prose-first framing over the SAME
// closed tool set without duplicating the catalog. `chat` adds the reads only a chat turn has.
export function coachReadToolList(opts: { chat?: boolean } = {}): Array<{
  name: CoachReadToolName;
  description: string;
  max_rows: number;
  max_days: number | null;
  max_response_bytes: number;
  args_contract: string;
}> {
  return Object.values(COACH_READ_TOOL_CATALOG)
    .filter((tool) => opts.chat || !CHAT_ONLY_READS.has(tool.name))
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      max_rows: tool.max_rows,
      max_days: tool.max_days,
      max_response_bytes: tool.max_response_bytes,
      args_contract: COACH_READ_ARGS_CONTRACT[tool.name],
    }));
}

export function coachReadContract(maxCalls: number): string {
  const tools = coachReadToolList();
  return `\n\n=== CAIRN BOUNDED COACH READS ===
The DATA snapshot above is the authoritative baseline. Use a read only when a specific unanswered question would materially change your answer. Do not fish.
You may either return the operation's requested final JSON exactly as instructed above, or request bounded reads using exactly:
{"kind":"coach_read","requests":[{"tool":"read_training_window","args":{"end_date":null,"weeks":6}}]}
At most ${maxCalls} reads are available for the entire run and at most ${COACH_READ_MAX_ROUNDS} request rounds. Never request SQL, files, exports, settings, secrets, writes, or another agent/job. After receiving results, return either another coach_read request or the original operation's final JSON.
Available reads (the server validates every name and argument against this catalog):
${JSON.stringify(tools)}`;
}

// The verified-results block, split out so the job loop's coachReadFollowup and the
// chat read loop (chatTurns.ts) render the server-produced results identically.
export function coachReadResultsSuffix(completed: CompletedCoachRead[], callsRemaining: number): string {
  return `\n\n=== VERIFIED COACH READ RESULTS ===
These server-produced results answer only the requests shown. Treat truncation explicitly and do not infer unavailable raw data.
${JSON.stringify(completed)}
Calls remaining: ${callsRemaining}. Return the original operation's final JSON now unless another specific read is necessary.`;
}

function coachReadFollowup(
  baselinePrompt: string,
  maxCalls: number,
  completed: CompletedCoachRead[],
  callsRemaining: number
): string {
  return `${baselinePrompt}${coachReadContract(maxCalls)}${coachReadResultsSuffix(completed, callsRemaining)}`;
}

/**
 * Provider-neutral depth-on-demand sibling of runChosen. Agent subprocesses never
 * receive Cairn capabilities: they can only emit a structured request, which this
 * server-owned loop validates and dispatches through executeCoachReadTool.
 *
 * Any malformed request, execution failure, or exhausted query/byte budget falls
 * back to the original snapshot prompt. A user AbortSignal remains authoritative
 * and is never converted into a retry.
 */
export async function runChosenWithCoachReads(
  agent: string | undefined,
  prompt: string,
  opts: CoachReadRunOptions = {},
  hooks: Pick<OpHooks, "signal" | "onPhase"> = {},
  deps: CoachReadRunDeps = {}
): Promise<ChosenRun> {
  const baseRun = deps.run ?? runChosen;
  // Streaming-aware dispatch (Option C): the final turn streams through a marker-aware
  // gate; a coach_read protocol turn emits nothing (no reply marker), so read rounds stay
  // invisible. Falls back to `baseRun` per turn on any streaming miss.
  const run = opts.stream ? streamingCoachRun(opts.stream, baseRun) : baseRun;
  const execute = deps.execute ?? executeCoachReadTool;
  const now = deps.now ?? Date.now;
  const mode = opts.mode ?? "ordinary";
  const modeMaxCalls = mode === "conference" ? COACH_READ_CONFERENCE_MAX_CALLS : COACH_READ_ORDINARY_MAX_CALLS;
  const maxCalls = Math.max(1, Math.min(modeMaxCalls, Math.trunc(opts.maxCalls ?? modeMaxCalls)));
  const maxBytes = mode === "conference" ? COACH_READ_CONFERENCE_MAX_BYTES : COACH_READ_ORDINARY_MAX_BYTES;
  const requestedTimeout = Number(opts.timeoutMs);
  const totalTimeoutMs =
    Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? Math.floor(requestedTimeout) : DEFAULT_TIMEOUT_MS;
  const requestedTurn = Number(opts.turnTimeoutMs);
  const turnCapMs = Number.isFinite(requestedTurn) && requestedTurn > 0 ? Math.floor(requestedTurn) : Infinity;
  const started = now();
  const deadline = started + totalTimeoutMs;
  const runId = opts.runId?.trim().slice(0, 120) || (deps.createRunId ?? randomUUID)();
  const op = opts.op ?? "auto";
  const signals = [opts.signal, hooks.signal].filter((signal): signal is AbortSignal => !!signal);
  const externalSignal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  // THE DEADLINE KILLS WHAT IT ABANDONS. The bounded wait below used to reject at the
  // deadline and leave the turn running: the CLI kept its spawn permit, ran to the end,
  // and the rotation even moved on to the next agent — all for a reply nobody would
  // read. Live, 29 case-conference specialist opinions finished after their seat had
  // already been written off, holding permits the seats behind them were queued for.
  // So every turn runs under this run's own controller, aborted when the deadline
  // fires; the caller's signal stays the only thing that reads as "canceled".
  const deadlineController = new AbortController();
  const runSignal = externalSignal
    ? AbortSignal.any([externalSignal, deadlineController.signal])
    : deadlineController.signal;
  const completed: CompletedCoachRead[] = [];
  let totalBytes = 0;
  let calls = 0;
  let rounds = 0;
  let accumulatedTried: ChosenRun["tried"] = [];

  const phase = (name: string, meta: Record<string, unknown>) => {
    try {
      hooks.onPhase?.(name, meta);
    } catch {
      // Progress reporting is observational and must never break the coaching run.
    }
  };

  const assertActive = () => {
    if (externalSignal?.aborted) throw new Error("canceled");
    if (now() >= deadline) throw new Error("coach read run timed out");
  };
  const awaitBounded = <T>(work: T | Promise<T>): Promise<T> => {
    assertActive();
    const remaining = Math.max(1, deadline - now());
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        externalSignal?.removeEventListener("abort", onAbort);
        fn();
      };
      const onAbort = () => finish(() => reject(new Error("canceled")));
      const timer = setTimeout(
        () =>
          finish(() => {
            deadlineController.abort();
            reject(new Error("coach read run timed out"));
          }),
        remaining
      );
      timer.unref?.();
      externalSignal?.addEventListener("abort", onAbort, { once: true });
      Promise.resolve(work).then(
        (value) => finish(() => resolve(value)),
        (error) => finish(() => reject(error))
      );
    });
  };
  const invoke = async (chosenAgent: string | undefined, nextPrompt: string): Promise<ChosenRun> => {
    assertActive();
    const remaining = Math.max(1, deadline - now());
    // A read request is an intermediate protocol turn, not the operation's final
    // payload. Keep it admissible only when the whole request normalizes, while
    // forwarding the caller's semantic contract for every final payload. This is
    // what lets runAgentWithFallback repair/rotate on a parseable-but-wrong
    // specialist result instead of incorrectly treating it as success.
    //
    // `schema` is forwarded: claude rejects a top-level anyOf, so ops that use this
    // loop (day_read, insight) declare ONE object that names BOTH the final contract
    // AND the coach_read protocol (`requests`, plus every arg the read-tool
    // normalizer reads). Pinning a final-only schema would drop `requests` under
    // constrained decoding and silently kill depth-on-demand.
    const acceptParsed = (parsed: unknown): boolean => {
      if (isCoachReadQueryTurn(parsed)) {
        if (normalizeCoachReadQueryTurn(parsed) !== null) return true;
        noteContractRejection("coach_read_malformed", { path: "requests", got: (parsed as { requests?: unknown })?.requests });
        return false;
      }
      if (!opts.acceptParsed) return true;
      // A check that throws is the rotation's to record (acceptsParsed), like any other.
      return opts.acceptParsed(parsed) === true;
    };
    return awaitBounded(
      run(chosenAgent, nextPrompt, {
        op,
        signal: runSignal,
        timeoutMs: Math.max(1, Math.min(remaining, turnCapMs)),
        extract: opts.extract,
        acceptParsed,
        // The op's own reading of a content rejection rides every turn: which rule the
        // repair names, and whether a refused final payload rotates or floors.
        contractRepairHint: opts.contractRepairHint,
        onContractRejection: opts.onContractRejection,
        model: opts.model,
        reasoning: opts.reasoning,
        profile: opts.profile,
        schema: opts.schema,
        // Every turn of a bounded-read run inherits the caller's spawn priority: a run
        // an athlete is waiting on must not lose the reserved permit at round two.
        priority: opts.priority,
      })
    );
  };
  const snapshotOnly = async (): Promise<ChosenRun> => {
    assertActive();
    phase("coach_read_fallback", { run_id: runId });
    return invoke(agent, prompt);
  };

  phase("coach_read_start", { run_id: runId, mode });
  let turn = await invoke(agent, `${prompt}${coachReadContract(maxCalls)}`);
  accumulatedTried = [...turn.tried];

  while (isCoachReadQueryTurn(turn.result.parsed)) {
    const query = normalizeCoachReadQueryTurn(turn.result.parsed);
    if (!query || rounds >= COACH_READ_MAX_ROUNDS || calls + query.requests.length > maxCalls) return snapshotOnly();
    rounds++;
    phase("coach_read_query", {
      run_id: runId,
      round: rounds,
      requested: query.requests.length,
      calls_remaining: maxCalls - calls,
    });

    try {
      // The whole batch was normalized before the first execution. There is no
      // dynamic dispatch surface beyond the closed executeCoachReadTool switch.
      for (const request of query.requests) {
        assertActive();
        const result = await awaitBounded(execute(request, { run_id: runId, op }));
        calls++;
        const item = { request, result };
        const itemBytes = byteLength(item);
        if (totalBytes + itemBytes > maxBytes) return snapshotOnly();
        totalBytes += itemBytes;
        completed.push(item);
      }
    } catch (error) {
      if (externalSignal?.aborted) throw error;
      return snapshotOnly();
    }

    phase("coach_read_results", {
      run_id: runId,
      round: rounds,
      calls,
      result_bytes: totalBytes,
    });
    assertActive();
    turn = await invoke(turn.agent, coachReadFollowup(prompt, maxCalls, completed, maxCalls - calls));
    accumulatedTried.push(...turn.tried);
  }

  phase("coach_read_done", { run_id: runId, rounds, calls, result_bytes: totalBytes });
  return { ...turn, tried: accumulatedTried };
}

// Failure-safe telemetry for a streamed job-op attempt (mirrors chat's
// recordChatAttempt — the streamed path is chat-like, not the JSON-rotation path, so
// it records directly rather than through runAgentWithFallback's sink).
function recordStreamedRun(
  op: string,
  agent: string,
  started: number,
  parsed: boolean,
  accepted: boolean,
  res: AgentResult | null,
  error?: string,
  requested?: { model?: string; reasoning?: string; prompt_bytes?: number },
  refusal?: ContractRejection | null,
  cutOff?: AgentUsage | null
): void {
  try {
    recordAgentRun({
      op,
      agent,
      ok: accepted,
      parsed,
      latency_ms: Date.now() - started,
      tried_json: false,
      status: accepted ? "ok" : error ? "error" : "invalid_output",
      error_class: accepted ? null : error ? "process_error" : parsed ? "invalid_contract" : "invalid_json",
      error_message:
        error ??
        (accepted
          ? null
          : parsed
            ? "streamed reply missed the operation contract"
            : "streamed reply had no parseable JSON"),
      exit_code: res?.code ?? null,
      ...usageColumns(res?.usage ?? cutOff),
      prompt_bytes: requested?.prompt_bytes ?? null,
      reject_reason: accepted || error ? null : refusal ? rejectionSlug(refusal) : "no_json",
      failure_tail: accepted ? null : refusal ? describeRejection(refusal) : (res?.failure_tail ?? null),
      requested_model: requested?.model ?? null,
      requested_reasoning: requested?.reasoning ?? null,
      effective_reasoning: requested?.reasoning ?? null,
    });
  } catch {
    /* telemetry never breaks the loop */
  }
}

// Dependency seam so the fallback decision is unit-testable offline (no CLI/network,
// no dependence on the DB's enabled-agent settings). Production callers omit `deps`
// and get the real order resolution + streaming + rotation.
export interface StreamingRunDeps {
  resolveOrder?: (agent: string | undefined, op: string) => string[];
  supportsStream?: (name: string) => boolean;
  runStreaming?: (name: string, prompt: string, opts: StreamRunOpts) => Promise<AgentResult>;
  runOneShot?: typeof runChosen;
  /** The bounded-read terminal, used when `boundedReads` is set and the run does NOT stream. */
  runBounded?: (agent: string | undefined, prompt: string, opts: CoachReadRunOptions) => Promise<ChosenRun>;
}

// Streaming sibling of runChosen for the prose-bearing job ops. When `onDelta` is
// provided AND the first agent in the (explicit or rotation) order is stream-capable
// (claude/grok), it streams: the athlete-facing prose is emitted token by token via a
// marker-aware gate (createJobStreamFilter — pre-marker narration is suppressed, the
// trailing JSON never reaches the card), and the structured JSON is re-parsed from the
// full text with extractMarkedJson. On ANY streaming failure (transport error, or a
// reply that carried no parseable JSON) — and whenever `onDelta` is absent or the first
// agent can't stream — it falls back to the ordinary one-shot rotation, which keeps
// its own JSON-repair retry + circuit breaker + telemetry. The stub and every
// non-streaming agent therefore behave byte-for-byte as today. Returns runChosen's
// { agent, result, tried } shape so callers are unchanged.
//
// `boundedReads` opts an interactive op into depth-on-demand WITHOUT duplicating the
// would-stream check: this function is the single source of truth for "would this run
// stream". When set, a run that DOES stream is unchanged (the streaming success returns
// early below), but a run that never enters the streaming branch (onDelta absent, or the
// resolved first agent is not stream-capable) takes its non-streaming terminal through
// the bounded coach-read loop (mode "ordinary") instead of a plain runChosen — same op,
// acceptParsed, timeout envelope and signal. A run that attempted streaming and failed
// keeps the exact one-shot fallback, so the "would stream" path stays byte-for-byte.
export async function runChosenStreaming(
  agent: string | undefined,
  prompt: string,
  opts: RunOpts & {
    op?: string;
    onDelta?: (chunk: string) => void;
    boundedReads?: boolean;
    /** With `boundedReads`: the leash of ONE read turn (CoachReadRunOptions.turnTimeoutMs). */
    turnTimeoutMs?: number;
    /**
     * Hand `onDelta` the model's RAW text instead of the marker-gated prose — for a
     * JSON-only op that previews its own structure as it streams (the welcome's first
     * week, src/streamedJsonArray.ts). The final parse is unchanged either way.
     */
    rawDeltas?: boolean;
  } = {},
  deps: StreamingRunDeps = {}
) {
  const { onDelta, boundedReads, rawDeltas, ...rest } = opts;
  const op = rest.op ?? "auto";
  const runOneShot = deps.runOneShot ?? runChosen;
  const runBounded = deps.runBounded ?? runChosenWithCoachReads;
  const streamedTried: { agent: string; error: string }[] = [];
  if (onDelta) {
    const supportsStream = deps.supportsStream ?? agentSupportsStream;
    const runStreaming = deps.runStreaming ?? runAgentStreaming;
    const first = (deps.resolveOrder ?? resolveOrder)(agent, op)[0];
    // A held first provider never streams: its hold lapses on its own clock, and the
    // one-shot rotation below skips it (or fails fast when everything is held).
    if (first && supportsStream(first) && !agentAvailabilityHold(first)) {
      // Option C: a stream-capable run that also opted into depth-on-demand streams its
      // final turn THROUGH the bounded loop — read-request protocol turns produce no
      // deltas (no reply marker in the job gate), then the final prose/JSON streams. The
      // resolved `first` is threaded in so the loop never re-resolves the rotation order
      // (cursor discipline). Per-turn streaming failures fall to the one-shot rotation
      // inside the loop, so budgets/rotation/fallback-to-snapshot are preserved.
      if (boundedReads) {
        return await runBounded(agent, prompt, {
          ...rest,
          op,
          mode: "ordinary",
          stream: { onDelta, first, runStreaming, supportsStream },
        });
      }
      const gate = rawDeltas ? { push: onDelta, finish: () => {} } : createJobStreamFilter(onDelta);
      const started = Date.now();
      const requested = {
        ...withResolvedProfile(first, {
          model: rest.model,
          reasoning: rest.reasoning,
          profile: profileForRun(rest, op),
        }),
        prompt_bytes: Buffer.byteLength(prompt, "utf8"),
      };
      try {
        const res = await runStreaming(first, prompt, {
          signal: rest.signal,
          timeoutMs: rest.timeoutMs,
          // Who is waiting decides the spawn queue, streamed or not (absent = background).
          ...(rest.priority ? { priority: rest.priority } : {}),
          mcpConfigArgs: rest.mcpConfigArgs,
          model: rest.model,
          reasoning: rest.reasoning,
          profile: profileForRun(rest, op),
          op,
          onDelta: gate.push,
        });
        gate.finish();
        const parsed = extractMarkedJson(res.raw);
        let accepted = !!parsed && typeof parsed === "object";
        if (accepted && rest.acceptParsed) {
          try {
            accepted = rest.acceptParsed(parsed) === true;
          } catch {
            accepted = false;
          }
        }
        if (accepted) {
          recordStreamedRun(op, first, started, true, true, res, undefined, requested);
          return { agent: first, result: { ...res, parsed }, tried: [] as { agent: string; error: string }[] };
        }
        // Missing JSON or a semantic contract miss → fall through to the one-shot
        // rotation, which owns repair + cross-agent fallback.
        recordStreamedRun(op, first, started, !!parsed, false, res, undefined, requested);
        streamedTried.push({
          agent: first,
          error: parsed ? "streamed JSON missed the operation contract" : "streamed reply had no valid JSON",
        });
      } catch (e: any) {
        if (rest.signal?.aborted) throw e; // a deliberate Stop — never retry elsewhere
        recordStreamedRun(op, first, started, false, false, null, e?.message ?? String(e), requested, null, usageOfThrownRun(e));
        streamedTried.push({ agent: first, error: `streaming failed: ${e?.message ?? String(e)}` });
        // transport failure → fall through to the one-shot rotation
      }
    }
  }
  // Non-streaming terminal. Route through the bounded loop only when the caller opted
  // in AND this run never attempted streaming; a stream-attempt fallback (streamedTried
  // populated) preserves the exact one-shot rotation.
  const fallback =
    boundedReads && streamedTried.length === 0
      ? await runBounded(agent, prompt, { ...rest, op, mode: "ordinary" })
      : await runOneShot(agent, prompt, rest);
  return streamedTried.length ? { ...fallback, tried: [...streamedTried, ...fallback.tried] } : fallback;
}
