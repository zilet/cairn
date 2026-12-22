// Chat provider ordering and per-attempt execution profile — the runtime plumbing around
// one chat attempt, extracted verbatim from chatTurns.ts. Which provider is tried in what
// order (selection, web preference, availability holds), what model/effort that attempt
// is pinned to, how long its leash is, and the key its telemetry is recorded under.
// The adaptive lane itself stays in chatRouting.ts; this is only how a resolved lane
// profile becomes a spawn.
//
// chatTurns.ts re-exports every public name below, so existing importers are unchanged.
import { interactiveTimeoutFor, resolveAgentExecutionProfile, type AgentDef } from "./agents.js";
import type { ChatLane, ChatTalkState, ResolvedChatProfile } from "./chatRouting.js";
import * as repo from "./repo.js";

const TALK_OPEN_MIN = 60;
const QUESTION_OPEN_MIN = 12 * 60;
const FOOD_WRITES = new Set(["log_food", "update_food_note"]);

/**
 * Where the talk stands before a new message, for the router (ChatTalkState). Any question
 * in the coach's last message counts as asked for half a day, wherever in it the question
 * is; a message of theirs still waiting for its reply, or anything unreadable, is `open`.
 */
export function chatTalkState(now: number = Date.now()): ChatTalkState {
  try {
    const last = (repo.listChatMessages(1) as any[])[0];
    if (!last) return "quiet";
    if (last.role !== "assistant") return "open";
    const at = Date.parse(`${String(last.created_at).replace(" ", "T")}Z`);
    const minutes = (now - at) / 60_000;
    if (!Number.isFinite(minutes)) return "open";
    if (String(last.content ?? "").includes("?")) return minutes < QUESTION_OPEN_MIN ? "asked" : "quiet";
    const applied: any[] = Array.isArray(last.meta?.applied) ? last.meta.applied : [];
    const receipt =
      last.meta?.routing?.lane === "capture" &&
      applied.length > 0 &&
      applied.every((entry) => FOOD_WRITES.has(entry?.type) && !entry?.error);
    if (minutes < TALK_OPEN_MIN) return receipt ? "receipt" : "open";
    return "quiet";
  } catch {
    return "open";
  }
}

export function cleanCliLine(value: unknown): string {
  const text = String(value ?? "")
    .replace(/\u2022/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)[0]
      ?.slice(0, 220) || ""
  );
}

export function buildChatProviderOrder(
  chosen: string | null | undefined,
  autoOrder: string[],
  options: {
    preferWeb?: boolean;
    preserveSelectedFirst?: boolean;
    definitions?: Record<string, Pick<AgentDef, "web_access"> | undefined>;
    // The person's class order for the lane's class (settings.agent_class_order): those
    // of the auto order go first, in this order, the rest of the auto order after them.
    // A selected/pinned provider still leads; absent = the auto order unchanged.
    classFirst?: string[];
  } = {}
): string[] {
  const selected = String(chosen ?? "").trim();
  const auto = autoOrder.filter(Boolean);
  const head = (options.classFirst ?? []).filter((name) => auto.includes(name));
  const ordered = head.length ? [...head, ...auto.filter((name) => !head.includes(name))] : auto;
  const base = [...new Set([...(selected && selected !== "auto" ? [selected] : []), ...ordered])];
  if (!options.preferWeb) return base;
  const web = base.filter((name) => options.definitions?.[name]?.web_access === true);
  if (!web.length) return base;
  if (options.preserveSelectedFirst && selected && selected !== "auto") {
    return [...new Set([selected, ...web, ...base])];
  }
  return [...web, ...base.filter((name) => !web.includes(name))];
}

/** Healthy providers first; anything under a live availability hold goes last. */
export function orderChatProvidersByAvailability(order: string[], now: Date = new Date()): string[] {
  if (order.length < 2) return order;
  const heldNames = new Set<string>();
  for (const name of order) {
    try {
      if (repo.getAgentAvailability(name, now)) heldNames.add(name);
    } catch {
      /* availability is advisory — an unreadable hold never reorders anything */
    }
  }
  if (!heldNames.size) return order;
  return [...order.filter((n) => !heldNames.has(n)), ...order.filter((n) => heldNames.has(n))];
}

export type RuntimeChatProfile = {
  requested: ResolvedChatProfile | null;
  effective: ResolvedChatProfile | null;
  execution: ResolvedChatProfile | null;
  unsupported: string | null;
};

export function resolveRuntimeChatProfile(
  definition: AgentDef | undefined,
  requested: ResolvedChatProfile | null,
  explicitlyBound = false
): RuntimeChatProfile {
  if (!requested) return { requested: null, effective: null, execution: null, unsupported: null };
  try {
    if (!definition) throw new Error("Unknown agent");
    const resolved = resolveAgentExecutionProfile(definition, requested);
    const effective = {
      ...(resolved.effective.model ? { model: resolved.effective.model } : {}),
      reasoning: resolved.effective.reasoning ?? requested.reasoning,
    };
    return {
      requested,
      effective,
      // Pass only capability-validated values. In particular, a legacy custom
      // provider with no profile flags runs with its own defaults.
      execution: Object.keys(resolved.effective).length ? effective : null,
      unsupported: null,
    };
  } catch (error: any) {
    return {
      requested,
      effective: null,
      execution: null,
      unsupported: explicitlyBound ? cleanCliLine(error?.message ?? error) || "Execution profile unsupported" : null,
    };
  }
}

// The leash for one chat attempt, scaled by how much thinking this turn asked for.
// A deep-lane turn runs at high effort, which a flat 90s cap can kill mid-think —
// the run then reads as a failed agent and the rotation hands a deep question to
// someone else mid-thought, which is the same silent fallthrough the job ops had.
// Waiting is the better failure mode here: chat STREAMS (the athlete watches tokens
// land, so a long turn is visibly working), every pending bubble carries a Stop, the
// turn is durable in SQLite across a reload, and a genuinely dead CLI fails at spawn
// rather than at the 90s mark. Chat's lane profile stays authoritative for
// model/effort — that is why this reads the resolved profile rather than the task
// table, where `chat` deliberately has no entry; only the timeout follows it.
// Falls back to the REQUESTED effort when `execution` is null (a provider that takes
// no profile flags, or a binding it rejected): we could not pin the effort, but the
// question was still a deep one, so the leash tracks the ambition of the turn.
export function chatTurnTimeoutMs(profile: Pick<RuntimeChatProfile, "execution" | "requested">): number {
  // A low-effort turn keeps the leash a slow CLI needs (grok's chat runs ~100 s on a Pi).
  return Math.max(interactiveTimeoutFor(profile.execution?.reasoning ?? profile.requested?.reasoning), CHAT_LEASH_FLOOR_MS);
}

const CHAT_LEASH_FLOOR_MS = 150_000;

// A web turn searches, opens pages and then writes: several network round trips on top
// of the thinking the lane asked for. So its leash is the effort ladder's own "high" rung
// at least (240 s), and the lane's own leash when that is longer (300 s at xhigh/max) —
// never past interactiveTimeoutFor's ceiling. The athlete watches it stream and has Stop.
export function chatWebTurnTimeoutMs(profile: Pick<RuntimeChatProfile, "execution" | "requested">): number {
  return Math.max(chatTurnTimeoutMs(profile), interactiveTimeoutFor("high"));
}

// The ONE web re-run a turn may get after its first attempt asked for the web (or answered
// from memory). The whole turn aims to fit inside the web leash: the re-run gets what is
// left of it, but never less than CHAT_WEB_ESCALATION_FLOOR_MS — a search cut off before
// it can read a page would leave the athlete with nothing at all.
export const CHAT_WEB_ESCALATION_FLOOR_MS = 120_000;
export function chatWebEscalationTimeoutMs(
  profile: Pick<RuntimeChatProfile, "execution" | "requested">,
  elapsedMs: number
): number {
  const leash = chatWebTurnTimeoutMs(profile);
  const left = leash - Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);
  return Math.min(leash, Math.max(CHAT_WEB_ESCALATION_FLOOR_MS, left));
}

/**
 * A web turn's provider order: every agent that declares `web_access` (in the open
 * order's own ranking) ahead of every agent that does not. Only the web-capable ones
 * browse; a non-web agent left behind them runs only when all of them failed, with the
 * "couldn't search just now" prompt and its tools off, so it never presents memory as a
 * search. `webOnly` drops the non-web tail entirely.
 */
export function chatWebProviderOrder(
  order: readonly string[],
  definitions: Record<string, Pick<AgentDef, "web_access"> | undefined>,
  opts: { webOnly?: boolean } = {}
): { web: string[]; fallback: string[] } {
  const web = order.filter((name) => definitions[name]?.web_access === true);
  const fallback = opts.webOnly ? [] : order.filter((name) => !web.includes(name));
  return { web, fallback };
}

export function chatExecutionAttemptKey(
  lane: ChatLane | null,
  agent: string,
  profile: Pick<RuntimeChatProfile, "effective">
): string {
  return `${lane ?? "legacy"}\0${agent}\0${profile.effective?.model ?? ""}\0${profile.effective?.reasoning ?? "default"}`;
}
