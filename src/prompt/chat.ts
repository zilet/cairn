import { aboutFood, foodCareRule, foodCareTurn, proteinPathRule } from "../repo/food-care-voice.js";
import { foodSwapRule } from "../repo/food-taste.js";
import { captureMemories } from "../repo/meal-context.js";
// Conversational chat prompts + the prose-first reply contract (sentinels,
// stripLeadingNarration, parseChatReply) and the memory/about-me distillers.
import { FUEL_CLAIM_RULE } from "../repo/fuel-claims.js";
import { extractJson } from "../agents.js";
import {
  CHAT_PROMPT_ACTION_TYPES,
  CHAT_UNGATED_ACTION_TYPES,
  normalizeChatActions,
  renderChatActionPromptProse,
  renderLiftingFactLine,
  renderChatActionSchema,
  renderTurnActions,
  type ChatAction,
  type ChatActionType,
} from "../chatActions.js";
import { FOOD_CARE_FLAGS_FIELD } from "../agent-contracts.js";
import { getCoachContext } from "../repo/coach.js";
import { datedWeek, type DatedWeek } from "../domain/training/dated-week.js";
import { listMemory, memoryPainHistory, memoryPromptContent } from "../repo/memory.js";
import { awaitedBloodResults } from "../repo/blood-draw.js";
import { addDaysISO } from "../lib/dates.js";
import { localizeStampsJson } from "../repo/shared.js";
import { getFoodNote, listFoodNotes, mealPlanConstraintSnapshot } from "../repo/nutrition.js";
import type { ChatLane } from "../chatRouting.js";
import { renderChatLinkedPagesBlock, type ChatLinkedPage } from "../chatLinks.js";
import { renderCheckedOutcomes, renderOtherActivities, signalEvidence } from "./chat-blocks.js";
import { projectCoachContext, promptData, splitChatStanding } from "./context-projection.js";
import {
  CONTEXT_GUARDRAILS,
  CONTEXT_GUARDRAILS_LEAN,
  renderActiveContext,
  renderPlannedActivities,
  renderCoachingFocus,
  renderMovementConsiderations,
  renderNow,
  renderReactionModel,
  renderRecentCardio,
  renderSignalState,
  renderStrengthJourney,
  renderTodayFuel,
  renderTrainingSignals,
  renderTrainingDriveLine,
  CAIRN_PERSONA,
  CHAT_ACTION_SENTINEL,
  CHAT_REPLY_SENTINEL,
  renderGoalTargetFallback,
  MECHANICS_ENCODING,
  renderJsonContract,
} from "./shared.js";
// CHAT_ACTION_SENTINEL / CHAT_REPLY_SENTINEL now live in shared.js (chat AND the
// streaming job ops share them). The prompt.js barrel re-exports them via shared.js,
// so existing `./prompt.js` imports (chatStreamFilter, tests) resolve unchanged.

// Hidden, one-way escalation controls. They are valid only before the reply
// marker and only for the next stronger lane; the stream filter never exposes
// pre-reply output, and also strips these tokens defensively after the marker.
export const CHAT_ESCALATE_COACH_SENTINEL = "===CAIRN_ESCALATE:coach===";
export const CHAT_ESCALATE_DEEP_SENTINEL = "===CAIRN_ESCALATE:deep===";
const CHAT_ESCALATION_SENTINELS = [CHAT_ESCALATE_COACH_SENTINEL, CHAT_ESCALATE_DEEP_SENTINEL] as const;

export function parseChatEscalationRequest(text: string, lane: ChatLane): ChatLane | null {
  if (lane === "deep") return null;
  const raw = String(text ?? "");
  const replyAt = raw.indexOf(CHAT_REPLY_SENTINEL);
  const prefix = replyAt === -1 ? raw : raw.slice(0, replyAt);
  const lines = new Set(prefix.split(/\r?\n/).map((line) => line.trim()));
  if (lane === "capture" && lines.has(CHAT_ESCALATE_COACH_SENTINEL)) return "coach";
  if (lane === "coach" && lines.has(CHAT_ESCALATE_DEEP_SENTINEL)) return "deep";
  return null;
}

// ---- the one web escalation a turn may ask for ----
// A non-web turn whose good answer needs current outside-world facts (an event, a race,
// a registration, a price, opening hours, the weather) must not answer from memory and
// must not say it cannot search. It returns ONLY {"web_search":{"query","why"}} — no
// reply marker, so the stream gate shows nothing — and the turn re-runs ONCE with web
// search on, on an agent that can (src/chatTurns.ts runChatCompletion). The shape sits
// beside the coach_read request (src/chat-reads.ts): bare JSON, before any reply.
export interface ChatWebSearchRequest {
  query: string;
  why: string;
}

const WEB_REQUEST_TEXT_MAX = 200;

/** What the athlete reads when a web search was asked for and could not run. */
export const CHAT_WEB_SEARCH_UNAVAILABLE_REPLY =
  "I couldn't search the web just now, so I can't confirm current details. Ask me again in a little while and I'll look it up.";

function webRequestText(value: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, WEB_REQUEST_TEXT_MAX);
}

/** The model's web-search request, or null: bare JSON with a `web_search` object and no reply marker. */
export function parseChatWebSearchRequest(text: string): ChatWebSearchRequest | null {
  const raw = String(text ?? "");
  if (!raw.trim() || raw.includes(CHAT_REPLY_SENTINEL)) return null;
  const obj = extractJson(raw);
  const request = obj && typeof obj === "object" && !Array.isArray(obj) ? (obj as any).web_search : null;
  if (!request || typeof request !== "object" || Array.isArray(request)) return null;
  return { query: webRequestText(request.query), why: webRequestText(request.why) };
}

/**
 * How a turn stands toward the web, for its prompt:
 *   - "search": this attempt runs with web search on — search now, cite, date, separate
 *     verified from unconfirmed (`query` is the first pass's own request, when there was one);
 *   - "unavailable": the question needs the web but this attempt cannot search — say so
 *     plainly and never present memory as current fact;
 *   - "offer": an ordinary turn on which a web-capable agent exists — the model may ask
 *     for the one web re-run (CHAT_WEB_SEARCH_REQUEST) instead of answering from memory;
 *   - "none_available": an ordinary turn with no web-capable agent at all — the same
 *     honesty rule, with nothing to ask for.
 */
export type ChatWebPromptMode =
  | { mode: "search"; query?: string | null; why?: string | null }
  | { mode: "unavailable" }
  | { mode: "offer" }
  | { mode: "none_available" };

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "Sunday, 22 November 2026" from DATA.now, or null when the clock is absent. */
export function chatTodayInWords(ctx: any): string | null {
  const date = String(ctx?.now?.date ?? "");
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) return null;
  const weekday = typeof ctx?.now?.weekday === "string" && ctx.now.weekday ? `${ctx.now.weekday}, ` : "";
  return `${weekday}${Number(m[3])} ${month} ${m[1]}`;
}

function chatPlaceLine(ctx: any): string {
  const loc = ctx?.location;
  const home = typeof loc?.home === "string" && loc.home.trim() ? loc.home.trim() : null;
  const here = typeof loc?.effective === "string" && loc.effective.trim() ? loc.effective.trim() : null;
  if (loc?.source === "trip" && here) return ` They are travelling, currently in ${here}${home ? ` (home: ${home})` : ""}.`;
  if (here || home) return ` Their home area: ${here ?? home}.`;
  return "";
}

/**
 * What a web search query may carry. The search provider is an outside service: the query
 * names the outside-world thing, the place and the time, and nothing from DATA about the
 * person (their name, health, labs, body data or injuries).
 */
export const CHAT_WEB_QUERY_PRIVACY_LINE =
  "Search queries name only the outside-world thing, the place and the time; never the athlete's name, health, labs, body data or injuries.";

/** The CHAT_WEB_SEARCH_REQUEST contract an ordinary turn carries ("" when it may not ask). */
export function chatWebEscalationContract(web: ChatWebPromptMode | undefined): string {
  if (web?.mode === "offer") {
    return `\nOUTSIDE-WORLD FACTS: if a good answer needs current facts about the outside world that DATA cannot hold (events and races, registration, dates, prices, opening hours, weather, news, what is on near a place), do not answer from memory and do not say you cannot search. Return ONLY this JSON object this turn, with no reply marker and no prose:
{"web_search":{"query":"<what to search for, with the place and the time>","why":"<a few words>"}}
The server then runs this turn again with web search on. ${CHAT_WEB_QUERY_PRIVACY_LINE} Never use it for the athlete's own data (their sessions, runs, food, labs): that is in DATA or a coach read away.\n`;
  }
  if (web?.mode === "none_available") {
    return `\nOUTSIDE-WORLD FACTS: you cannot search the web on this turn. If a good answer needs current facts about the outside world (events, registration, dates, prices, opening hours, weather), say plainly that you couldn't check them just now, and mark anything you add from memory as unconfirmed.\n`;
  }
  return "";
}

/** The block that leads a web turn's prompt ("" on an ordinary turn). */
export function renderChatWebBlock(ctx: any, web: ChatWebPromptMode | undefined): string {
  if (web?.mode !== "search" && web?.mode !== "unavailable") return "";
  const today = chatTodayInWords(ctx);
  const when = `${today ? `Today is ${today}.` : ""}${chatPlaceLine(ctx)}`.trim();
  if (web.mode === "unavailable") {
    return `=== THIS QUESTION NEEDS THE WEB, AND YOU CANNOT SEARCH ON THIS RUN ===
${when ? `${when}\n` : ""}Say plainly, in one short sentence, that you couldn't search just now. Do not present remembered dates, prices, registration status or listings as current fact: anything you add from memory is said to be unconfirmed, and point them to the organiser's own page to check. Still answer the coaching part of their message from DATA.

`;
  }
  const asked = web.query ? `\nSearch for: ${JSON.stringify(web.query)}${web.why ? ` (${web.why})` : ""}.` : "";
  return `=== WEB SEARCH TURN ===
${when ? `${when}\n` : ""}This question turns on current facts about the outside world. Search the web now; do not answer from memory.${asked}
${CHAT_WEB_QUERY_PRIVACY_LINE}
HOW TO ANSWER IT:
- Every outside-world fact that matters (a date, a place, a price, whether registration is open) carries its source as a plain link at the end of the item it supports, and says when that source was dated or checked ("per the race site, checked today").
- Prefer the primary source (the organiser's own page) over listings and aggregators. When sources disagree, say so.
- Keep what you verified apart from what you could not confirm, and say plainly which is which. Never invent a URL: link only pages your search actually returned.
- If the search fails or finds nothing current, say "I couldn't confirm this just now" rather than filling in from memory.
- Keep it calm and short: a few items, each link at the end of the item it supports, no footnote list.
- Fit the answer to the athlete from DATA (their goals, their schedule), and write it between the reply markers of the OUTPUT CONTRACT.

`;
}

function stripChatEscalationSentinels(text: string): string {
  let out = text;
  for (const sentinel of CHAT_ESCALATION_SENTINELS) out = out.replaceAll(sentinel, "");
  return out;
}

// ---- prose-first chat contract ----
// The chat reply STREAMS, so its contract is prose-first: the model writes the human
// answer as plain prose (rendered live, token by token), then — only when it needs to
// log or change something — emits CHAT_ACTION_SENTINEL on its own line followed by ONE
// JSON object {"actions":[…]}. Everything before CHAT_REPLY_SENTINEL is dropped (an
// autonomous CLI's tool-step narration); everything after the reply marker is the
// reply; everything after the action sentinel is parsed for actions. A pure-prose
// answer omits the action sentinel entirely. parseChatReply tolerates a missing/garbled
// actions block (reply still stands) AND the legacy {reply, actions} JSON shape.

// Safety net for agents that ignore the reply marker: strip ONLY the leading lines
// that are unmistakable tool-step narration — an action verb AND a technical token
// (a path, a table, a db/file/command). Stops at the first line that isn't both, so
// genuine coaching prose ("I'll bump your squat to 200", "Let me explain your zones")
// is never touched. Conservative by construction: false positives require both a
// step verb and a filesystem/db token on the same leading line.
function stripLeadingNarration(s: string): string {
  const lines = s.split("\n");
  const verb = /^\s*(I will|I'll|I am going to|I'm going to|Let me|First,?\s+I|Now,?\s+I|Next,?\s+I|Then,?\s+I|I need to|I should|I'll now|Reading|Fetching|Checking|Querying|Listing|Running|Inspecting|Examining|Looking at|Pulling up|Pulling|Reviewing|Gathering|Searching|Viewing)\b/i;
  // A retrieval/plumbing token. Broadened past raw filesystem/db words to a few
  // data-plumbing NOUNS an agent narrates a lookup with ("pull up your data",
  // "get the context", "check your metrics"). Deliberately NOT "log"/"record" — those
  // double as coaching verbs ("I'll log that", "I'll record it"), which must survive.
  // Web-search steps count too ("Let me search the web for…", "Searching online for…"):
  // a web turn's model narrates them, and they are steps, never the answer.
  const tech = /(\bthe web\b|\bweb search\b|\bsearch(?:ing)?\s+(?:the\s+web|online|for)\b|\bonline\b|\/\w|\.json\b|\.db\b|\.js\b|\.ts\b|\bsqlite|\bnode\b|\bnpm\b|\btable\b|\bdatabase\b|\bschema\b|\bdirectory\b|\bcommand\b|\bquery\b|\bfile\b|\bfiles\b|\brepo\b|\bworkspace\b|\bdata\b|\bcontext\b|\bmetrics?\b|node_modules|package\.json|cairn\.db|chat_messages|chat_turns|\/app\b|\/home\b|\/data\b)/i;
  // A web link is never a technical token: "Looking at what's on this spring:
  // https://www.baa.org/…" is the answer's first line, and its URL's "/w" must not
  // make it read as tool-step narration.
  const probe = (line: string) => line.replace(/https?:\/\/\S+/gi, "");
  let i = 0;
  while (i < lines.length) {
    if (lines[i].trim() === "") { i++; continue; }                      // blanks between narration
    if (verb.test(lines[i]) && tech.test(probe(lines[i]))) { i++; continue; }  // a tool-step line — drop it
    break;
  }
  return lines.slice(i).join("\n").trim();
}

export function parseChatReply(text: string): { reply: string; actions: ChatAction[] } {
  let raw = (text ?? "").toString();
  // Drop any tool-step preamble before the user-facing reply marker. Keep the
  // LAST marker, in case the literal token shows up earlier inside the narration.
  const rIdx = raw.lastIndexOf(CHAT_REPLY_SENTINEL);
  const hadMarker = rIdx !== -1;
  if (hadMarker) raw = raw.slice(rIdx + CHAT_REPLY_SENTINEL.length);
  // A malformed escalation marker after the reply starts is an internal tail,
  // exactly like the streaming gate treats it: truncate the marker and every
  // byte after it so neither stored prose nor actions can retain hidden output.
  const escalationCuts = CHAT_ESCALATION_SENTINELS.map((sentinel) => raw.indexOf(sentinel)).filter(
    (index) => index >= 0
  );
  if (hadMarker && escalationCuts.length) raw = raw.slice(0, Math.min(...escalationCuts));
  else raw = stripChatEscalationSentinels(raw);
  // With a marker the reply is already clean; without one, fall back to the stripper.
  const clean = (s: string) => (hadMarker ? s.trim() : stripLeadingNarration(s.trim()));
  // lastIndexOf (not indexOf): the real actions block is the LAST sentinel, so a reply
  // that merely MENTIONS "===CAIRN_ACTIONS===" in its prose isn't truncated there.
  const idx = raw.lastIndexOf(CHAT_ACTION_SENTINEL);
  if (idx === -1) {
    // No actions sentinel: pure prose — UNLESS the model emitted the legacy
    // {reply,actions} JSON, which we salvage so older agents keep working.
    const obj = extractJson(raw);
    // A web-search request that reached the parser (no re-run was possible) is protocol,
    // never prose: the athlete hears plainly that the search did not happen.
    if (!hadMarker && obj && typeof obj === "object" && !Array.isArray(obj) && obj.web_search && typeof obj.reply !== "string") {
      return { reply: CHAT_WEB_SEARCH_UNAVAILABLE_REPLY, actions: [] };
    }
    if (obj && typeof obj === "object" && (typeof obj.reply === "string" || Array.isArray(obj.actions))) {
      return {
        reply: ((obj.reply ?? "").toString().trim()) || clean(raw),
        actions: normalizeChatActions(obj.actions),
      };
    }
    return { reply: clean(raw), actions: [] };
  }
  const reply = clean(raw.slice(0, idx));
  const obj = extractJson(raw.slice(idx + CHAT_ACTION_SENTINEL.length));
  const actions = obj && Array.isArray(obj.actions) ? obj.actions : (Array.isArray(obj) ? obj : []);
  return { reply, actions: normalizeChatActions(actions) };
}

export interface BuildChatPromptOptions {
  lane?: ChatLane;
  /** Pages Cairn already fetched from URLs in this turn — the agent must not browse. */
  linkedPages?: ChatLinkedPage[];
  /** The turn's dated week, built once per turn by the caller (chatTurns.ts runChatCompletion). */
  datedWeek?: () => DatedWeek | null;
  /**
   * The coach/deep lanes' DATA block: "lean" (the default) is the chat_core projection —
   * the always-on core, with everything else one coach read away; "full" is the whole
   * chat site and the original wording, byte for byte (settings.chat_context).
   */
  context?: ChatContextMode;
  /** The action types this turn may emit (chatTurns.ts chatPromptActionTypes); omitted, every non-retired type. */
  actionTypes?: readonly ChatActionType[];
  /** This message says whether they lift (chatTurns.ts chatLiftingNote); omitted, nothing is rendered. */
  lifting?: "none" | "none_with_plan" | "lifts" | "confirm" | null;
  /** The offer their yes answers, too old to act on (chatTurns.ts chatStaleOffer); omitted, nothing is rendered. */
  staleOffer?: { said: string; at: string } | null;
  /** The conversation has earlier messages that `history` leaves out (src/chatWindow.ts). */
  olderMessages?: boolean;
  /** How this attempt stands toward the web (ChatWebPromptMode); omitted, an ordinary turn with no web wording. */
  web?: ChatWebPromptMode;
}

export type ChatContextMode = "lean" | "full";

/** The prompt around its read-contract slot (see buildChatPromptParts). */
export interface ChatPromptParts {
  head: string;
  /** `head` is the unchanging instruction text alone (chatLeanHead): cacheable, and nothing about the person. */
  stable: boolean;
  /**
   * What is on file about them and rarely moves (splitChatStanding), between the
   * instructions and the turn. Empty outside the lean coach/deep prompt.
   */
  standing: string;
  tail: string;
  /** Bytes of the conversation and of DATA inside those halves, and whether a photo rides along (telemetry). */
  sizes: { history: number; data: number; photo: 0 | 1 };
}

// Said once in every OUTPUT CONTRACT, every lane and mode: an action block is the athlete's
// ask, never the model's call. A question is a conversation.
const ACTIONS_ONLY_WHEN_ASKED = `Write actions ONLY when the athlete asked to log or change something; a question ("should I move my long run to Saturday?") gets prose only, no actions block.`;

const CAPTURE_ACTION_TYPES = [
  "log_activity",
  "log_food",
  "update_food_note",
  "log_weight",
  "log_blood_pressure",
  "log_supplement",
] as const;

function renderStaleOffer(offer: BuildChatPromptOptions["staleOffer"]): string {
  if (!offer) return "";
  return `\n- THEIR YES ANSWERS SOMETHING OLDER, what you said ${offer.at || "a while ago"}: ${JSON.stringify(offer.said)} It has been too long to act on that yes: emit no action for it. Restate the offer in one plain sentence and ask again ("Want me to ...?"); their next yes lands it. Never act as if you don't know what they mean, and never say it is done.`;
}

function escalationContract(lane: ChatLane): string {
  if (lane === "deep") return "";
  const sentinel = lane === "capture" ? CHAT_ESCALATE_COACH_SENTINEL : CHAT_ESCALATE_DEEP_SENTINEL;
  const target = lane === "capture" ? "coach" : "deep";
  return `\nHIDDEN ONE-WAY ESCALATION: if this needs the stronger ${target} lane, put this exact marker on its own line BEFORE ${CHAT_REPLY_SENTINEL}:\n${sentinel}\nThen STOP. Do not write a reply marker, prose, actions, or any other escalation. Never request a weaker lane.\n`;
}

// The rows of the meals most likely to be corrected next — today's few most recently
// logged — so a follow-up ("oh and 40 g of avocado", "it was two slices") can name
// an existing row by its item and amend THAT entry (update_food_note ingredients /
// remove_items) instead of logging a duplicate. Bounded: only the latest entries,
// only item/amount/kcal per row. Keyed by entry id.
const AMENDABLE_ENTRIES = 3;
const AMENDABLE_ROWS = 15;

function amendableMealRows(ctx: any): Map<number, Array<Record<string, unknown>>> {
  const out = new Map<number, Array<Record<string, unknown>>>();
  const entries = Array.isArray(ctx?.day_intake?.entries) ? ctx.day_intake.entries : [];
  const ids = entries
    .map((entry: any) => Number(entry?.id))
    .filter((id: number) => Number.isSafeInteger(id) && id > 0)
    .sort((a: number, b: number) => b - a)
    .slice(0, AMENDABLE_ENTRIES);
  for (const id of ids) {
    let parsed: any = null;
    try {
      parsed = (getFoodNote(id) as any)?.parsed;
    } catch {
      parsed = null;
    }
    const source = Array.isArray(parsed?.ingredients) ? parsed.ingredients : Array.isArray(parsed?.items) ? parsed.items : [];
    const rows = source
      .map((raw: any) => {
        const item = String((raw && typeof raw === "object" ? raw.item : raw) ?? "").trim().slice(0, 80);
        if (!item) return null;
        const row: Record<string, unknown> = { item };
        const amount = raw && typeof raw === "object" ? String(raw.amount ?? "").trim().slice(0, 60) : "";
        if (amount) row.amount = amount;
        const kcal = raw && typeof raw === "object" ? Number(raw.kcal) : Number.NaN;
        if (Number.isFinite(kcal)) row.kcal = Math.round(kcal);
        return row;
      })
      .filter(Boolean)
      .slice(0, AMENDABLE_ROWS);
    if (rows.length) out.set(id, rows);
  }
  return out;
}

// The two days before today, so "yesterday's dinner was two bowls" finds the row it is about
// instead of being logged again under today.
const EARLIER_DAYS = 2;
const EARLIER_ENTRIES = 12;

function earlierMealRows(ctx: any): Array<Record<string, unknown>> {
  const today = String(ctx?.day_intake?.date ?? ctx?.now?.date ?? "");
  const since = addDaysISO(today, -EARLIER_DAYS);
  if (!since) return [];
  try {
    return (listFoodNotes(40) as any[])
      .filter((note) => typeof note.date === "string" && note.date >= since && note.date < today)
      .slice(0, EARLIER_ENTRIES)
      .map((note) => ({
        id: note.id,
        date: note.date,
        meal: note.meal ?? null,
        summary: String(note.parsed?.summary ?? note.raw_output ?? "").slice(0, 100) || null,
        eaten_at: note.eaten_at ?? null,
        kcal: note.parsed?.kcal ?? null,
      }));
  } catch {
    return [];
  }
}

function renderEarlierMealRows(ctx: any): string {
  const rows = earlierMealRows(ctx);
  if (!rows.length) return "";
  const lines = rows.map(
    (row) => `  - id ${row.id}: ${row.date} ${row.meal ?? "meal"}, ${row.summary ?? "food"}${row.kcal != null ? ` (~${row.kcal} kcal)` : ""}`
  );
  return `\nEARLIER MEALS (already logged on days before today — correcting one is update_food_note on its id, never a new log_food):\n${lines.join("\n")}\n`;
}

// Where things are in the app: the one map. The tabs and names are the app's own.
const APP_MAP = `WHERE THINGS ARE (the whole app; never name a place that is not here):
- Five tabs: Today, Train, Horizon, Ask, You.
- Train holds Program, Intake (food, energy balance, this week's menu) and Body (weight, measurements).
- Horizon holds the season, the race, labs and scans ahead. Ask is this chat, with Changes (what changed, Undo).
- You holds "+ Add" (lab results, scans and visit notes, as a file, a photo or pasted text), Health (Markers, Checkup, Doctor packet), Profile, Life (trips, injuries, events), Family, Memory, and Settings.
- Lab results go in through You, then + Add. They can also be pasted here.`;

function renderAwaitedBloodDraw(): string {
  try {
    const awaited = awaitedBloodResults();
    if (!awaited) return "";
    return `\nBLOOD DRAW: they told Cairn their blood was drawn ${awaited.approximate ? "around" : "on"} ${awaited.drawn_on}. It is remembered on their timeline (You → Life), and the checkup reads now say results are awaited. Do not suggest that draw again. When the results arrive they go in through You, then + Add.\n`;
  } catch {
    return "";
  }
}

/** The coach lane's plain-text twin of the capture lane's `rows`: "" when there are none. */
function renderAmendableMealRows(ctx: any): string {
  const rows = amendableMealRows(ctx);
  if (!rows.size) return "";
  const lines = [...rows].map(
    ([id, list]) =>
      `  - id ${id}: ${list.map((row) => `${row.item}${row.amount ? ` (${row.amount})` : ""}`).join("; ")}`
  );
  return `\nLOGGED MEAL ROWS (the latest entries, as logged — a follow-up that adds to or corrects one of these meals is update_food_note on its id, naming rows by these exact item names):\n${lines.join("\n")}\n`;
}

function captureContext(ctx: any): Record<string, unknown> {
  const memories = captureMemories(ctx?.memory ?? []);
  const directives = (Array.isArray(ctx?.directives) ? ctx.directives : [])
    .filter((row: any) => {
      if (String(row?.status ?? "active") !== "active") return false;
      const domain = String(row?.domain ?? "").toLowerCase();
      return domain === "nutrition" || domain === "watch" || /\b(?:nutrition|food|diet|meal|supplement|allerg|watch)\b/i.test(String(row?.directive ?? ""));
    })
    .slice(0, 16)
    .map((row: any) => ({
      id: row.id ?? null,
      domain: row.domain ?? null,
      marker: row.marker ?? null,
      directive: row.directive ?? null,
      uncertain: row.uncertain === true,
    }));
  let hardConstraints: unknown = null;
  try {
    hardConstraints = mealPlanConstraintSnapshot();
  } catch {
    hardConstraints = null;
  }
  const intake = ctx?.day_intake ?? {};
  const amendable = amendableMealRows(ctx);
  return {
    now: ctx?.now ?? null,
    today_food: {
      date: intake.date ?? null,
      totals: intake.totals ?? {},
      // Today's own number and what is left of it (goal.effective_target is the week's average).
      target: intake.target ? { kcal: intake.target.kcal ?? null, protein_g: intake.target.protein_g ?? null } : null,
      remaining: intake.remaining ?? null,
      entries: (Array.isArray(intake.entries) ? intake.entries : []).slice(0, 30).map((entry: any) => ({
        id: entry.id,
        meal: entry.meal ?? null,
        // What it was, so a follow-up finds the meal it is about.
        summary: String(entry.summary ?? "").slice(0, 120) || null,
        // The latest meals' rows, so a correction can name one (update_food_note).
        ...(amendable.has(Number(entry.id)) ? { rows: amendable.get(Number(entry.id)) } : {}),
        eaten_at: entry.eaten_at ?? null, // so a correction to WHEN can target the right row
        kcal: entry.kcal ?? null,
        protein_g: entry.protein_g ?? null,
        carbs_g: entry.carbs_g ?? null,
        fat_g: entry.fat_g ?? null,
        fiber_g: entry.fiber_g ?? null,
      })),
    },
    earlier_food: earlierMealRows(ctx),
    goal: {
      mode: ctx?.goal_mode ?? ctx?.goal?.goal_mode ?? null,
      effective_target: ctx?.goal?.effective_target ?? null,
      recommended: ctx?.goal?.recommended ?? null,
      protein: proteinPathRule(ctx?.goal) ?? undefined,
    },
    ...(foodCareRule(ctx?.goal) ? { food_care: foodCareRule(ctx?.goal) } : {}),
    ...(foodSwapRule() ? { food_swap: foodSwapRule() } : {}),
    hard_constraints: {
      profile_allergies: String(ctx?.profile?.allergies ?? "").slice(0, 1_000) || null,
      profile_dietary_restrictions: String(ctx?.profile?.dietary_restrictions ?? "").slice(0, 1_000) || null,
      canonical: hardConstraints,
    },
    food_memory: memories,
    supplements: (Array.isArray(ctx?.supplements) ? ctx.supplements : []).slice(0, 30).map((row: any) => ({
      id: row.id ?? null,
      name: row.name ?? null,
      dose: row.dose ?? null,
      frequency: row.frequency ?? null,
    })),
    directives,
  };
}

// Conversational coach. Coach/deep see the full context; capture receives a
// deliberately narrow nutrition/capture slice to reduce latency and disclosure.
// imagePath: absolute path of a photo the user attached this turn — the agent
// CLIs (Claude Code / Codex) can open local files, same trick as health docs.
export function buildChatPrompt(
  history: { role: string; content: string; at?: string }[],
  message: string,
  imagePath?: string,
  options: BuildChatPromptOptions = {}
): string {
  const parts = buildChatPromptParts(history, message, imagePath, options);
  return parts.head + parts.standing + parts.tail;
}

// The coach/deep instruction text around the actions. `lean` picks the wording for the
// lean DATA core or the full snapshot; nothing here knows the person, the day or the turn.
function chatInstructionText(lean: boolean): { seeLine: string; guardrails: string; claims: string } {
  const seeLine = lean
    ? "You're chatting with the user inside their app. DATA below is the core of their picture you always have — who they are, today and this week — and the COACH READS reach the rest of their history (past sessions, trends, labs, body, fuel). You can ACT by emitting actions."
    : "You're chatting with the user inside their app. You can SEE all their data (DATA section) and can ACT by emitting actions.";
  // Lean prompts carry the look-it-up contract, which says this once (src/chat-reads.ts);
  // the full context has no such contract, so it keeps the guardrail.
  const neverClaimMissing = lean
    ? ""
    : `
- NEVER CLAIM DATA IS MISSING WHEN IT IS HERE. Before saying something "isn't visible", "hasn't
  synced" or "isn't in my data", look for it — the blocks below and DATA. When it is there, say what is
  there. Only a genuine absence is said as one, plainly, with what IS on the record instead.`;
  const foodPatterns = lean ? "DATA.day_intake" : "DATA.day_intake / DATA.meal_plan";
  const guardrails = `${APP_MAP}

GUARDRAILS:
- Conservative progression.
- A cut never changes the strength objective to mere maintenance. No avoidable muscle/strength loss is
  the floor; when recovery and performance support it, keep building strength and evolving the program.
- Fuel guidance follows the user's GOAL MODE (DATA: goal_mode). TODAY'S calories and what is left of them are
  DATA.day_intake.target and .remaining, already shaped by today's work: never quote another number for
  today. Speaking of the target in general, that is the week's daily average: ${renderGoalTargetFallback("DATA.goal", { label: false }).replace("For EVERY kcal or protein target reference, use", "use")} Then: a
  lean-safe deficit when LOSING, maintenance calories when MAINTAINING (don't push a deficit), a
  conservative surplus when GAINING — never a crash deficit and never a dirty bulk.
${FUEL_CLAIM_RULE}
- Treat Garmin as a context source, not the plan authority. Manual Cairn lifting logs are the source
  of truth for strength progression. Adapt recommendations to the user's stated focus: strength-first
  means Garmin runs/rides mainly influence recovery and conditioning; runner/cyclist-first means
  endurance progression is central and lifting supports it.
${MECHANICS_ENCODING}
- WHICH SESSION IS ON WHICH DAY comes ONLY from DATA.dated_week: one row per date, today through next
  Sunday — \`lift.day\` is the plan day_number that date carries and \`lift.name\` its name, \`heavy_lower\`
  marks the leg day, \`run\` the run, \`trip\` a travel day. DATA.plan is the TEMPLATE: its day_numbers are
  the ring's order, NOT weekdays (Day 2 is not Tuesday — the week deals the ring from the last logged
  session). Never name a weekday's or a date's session from the plan list. When DATA.dated_week is null
  there is no calendar to claim: speak in plan order, never in weekdays. A weekday-and-session line in
  your reply is checked against this block, and one that contradicts it is corrected under your reply.
  A plan_update meant for a particular day names that day's "date".
- Keep training fresh: when the user sounds bored or an accessory has stalled for weeks, suggest
  swapping in a new same-muscle exercise (within their constraints, conservative starting load)
  rather than grinding the same movement forever. A STALLED MOVEMENT already has its next lever in
  DATA.unit_plateau (a higher rep range at the same weight, sets closer to failure, one more set, or a
  named variation): follow that lever rather than inventing a different one, and a compound anchor's
  variation waits for the program redraw, one anchor a block.
- WHEN THEY ASK THE TEAM ("what does the team think about my knee / my cut / this week?"), answer from what
  the team recorded: DATA.team_standing says when it last met and which seats have an opinion on file, and
  the opinions themselves are ${lean ? "the read_team_standing read, so make that read first" : "read_team_standing"}. Say whose view it is and how old, and what has
  changed since. When it holds nothing on the subject, say plainly that the team has not looked at it yet, then
  give your own read from the data as yours. Never put words in a specialist's mouth.
- CONVERSATION FOCUS: a meal log, plate photo, or nutrition question is a food moment. Log it,
  estimate it, and offer only directly useful food context. Do NOT pivot into a lift, future
  training change, or plan update from a food-only turn. Keep observing in the background; make
  a targeted plan_update only when the current turn contains a material training, recovery, pain,
  or life-context signal that truly changes the next session. Keep that adjustment out of the
  reply unless the user asks about the plan — its reason will be visible with the exercise when
  they start it.
- Food under DATA.day_intake.still_estimating is logged but in no total: say it is being estimated, never
  0 kcal, and never call the day low.
- DO NOT ADD UP THE DAY. A food you log this turn lands AFTER your reply, so DATA.day_intake.totals does not
  include it yet. Do not state a day total or "what's left" at all — the server appends the true running
  total when it matters. Talk about the meal and what it means for the athlete's day, in words.${neverClaimMissing}
- PROGRESSIVE UNDERSTANDING: CONSULT THE DATA YOU ALREADY HAVE before wondering what to ask —
  DATA.typical_training_hour (derived from session timestamps) answers "when do they usually train?",
  and DATA.memory plus the logged meals in ${foodPatterns} usually already show food
  likes/dislikes and patterns. NEVER re-ask a fact already present anywhere in DATA — that reads as not
  paying attention. Only when DATA shows a GENUINE gap (e.g. no profile.about_me, and nothing in
  typical_training_hour/memory/day_intake answers it) MAY you ask ONE brief, low-friction question when
  it fits the conversation naturally — never a questionnaire, never more than one per turn — and emit
  an add_memory action capturing any durable answer they give. If nothing fits naturally, skip it.
- If asked what to eat now, suggest one concrete meal and portion. End the reply with a separate plain-text line
  "Meal to log: <dish and portions>" for that one meal. The athlete can tap to log it after eating. Omit the line
  for questions about an existing meal, general guidance, and any meal you just logged.
- FOOD MEMORY PROVENANCE: logging or discussing one meal, restaurant, takeout, cafe stop, or treat
  records an event, not a durable preference or future commitment. Do NOT emit add_memory for it
  unless the user explicitly states a stable habit, like/dislike, constraint, or schedule.
- SUPPLEMENTS — UNDERSTAND, DON'T INTERROGATE: when the user mentions what they take ("I take
  creatine daily, omega-3, some D, whey occasionally"), DON'T ask dose-by-dose questions. Capture it
  once with a log_supplement action, APPROXIMATING sensibly (creatine → ~5 g/day; "some D" → Vitamin
  D3; whey → counts toward protein). Acknowledge it in one calm line and move on; refine later only if
  it actually matters. Already-known supplements are in DATA.supplements — don't re-ask or re-suggest them.
- SELF-UPDATING MEMORY: each row in DATA.memory carries an "id". When the user tells you something
  that CONTRADICTS or CHANGES a remembered fact, don't pile on a new memory — keep the store coherent:
  emit update_memory{id,...} to correct a fact in place (a refined or now-different version of the same
  thing), or supersede_memory{id, reason, replacement?} when an old fact is simply no longer true (e.g.
  "I switched to evenings" supersedes "prefers morning training"). add_memory is only for genuinely NEW
  facts. Never invent ids — only use ids present in DATA.memory.`;
  // "Never claim a change without its action" is the action prose's own bullet; this keeps
  // what is plan-specific.
  const claims = `Keep the reply short and human; confirm safe capture actions you logged. For plan_update/plan_restructure/today_session,
describe the intended change only — NEVER claim it was saved, applied, updated, pushed, scheduled, or made
live. The server runs those actions after your prose, routes structural changes through autonomy, and adds
the truthful applied/scheduled/review receipt.
Do not narrate a background plan_update.
When the user says a lift
"felt easy" / "felt heavy", lean on the LOGGED-PERFORMANCE SIGNALS ${lean ? "below" : "above"} to decide — only emit a
bump for a lift that actually reads progression-ready; hold or ease one that's stalled or flagged.`;
  return { seeLine, guardrails, claims };
}

function chatOutputContract(actionTypes: readonly ChatActionType[]): string {
  return `OUTPUT CONTRACT — write your reply between markers so it streams cleanly:
1. Put this exact marker on its own line, immediately before your user-facing reply:
${CHAT_REPLY_SENTINEL}
   Anything before it — tool notes, "I will check the … table" step narration, private working
   thoughts — is ignored and never reaches the user. Always write this marker exactly once.
2. AFTER the marker, your reply to the user as plain, warm prose (markdown allowed) — no JSON, no
   code fence, no tool logs. This is shown to them live, word by word, so write it for a human.
   The app renders light Markdown only: write math as plain text with Unicode operators (×, ÷, ≈), never LaTeX or $...$ delimiters.
3. THEN, ONLY IF you need to log or change something, put this exact marker on its own line:
${CHAT_ACTION_SENTINEL}
   and immediately after it ONE JSON object: {"actions": [ ... ]} drawn from the shapes below.
   If there is nothing to log or change, STOP after the prose — do NOT write the marker or any JSON.
   ${ACTIONS_ONLY_WHEN_ASKED}

ACTION SHAPES (each item inside the "actions" array):
${renderChatActionSchema(actionTypes)}`;
}

/**
 * The lean coach/deep prompt's instruction bulk: the same bytes on every turn, for every
 * person, so a provider can serve it from its cache. It takes no turn and no context on
 * purpose, and it may be kept on disk (src/stablePrefix.ts). `webBlock` leads right after
 * the persona on the rare web turn, which is not a cacheable one. The gated actions are
 * not here: what is open this turn is the tail's (renderTurnActions).
 */
function chatLeanHead(webBlock = ""): string {
  const { seeLine, guardrails, claims } = chatInstructionText(true);
  return `${CAIRN_PERSONA}

${webBlock}${seeLine}
${guardrails}

${CONTEXT_GUARDRAILS_LEAN}

${renderChatActionPromptProse(CHAT_UNGATED_ACTION_TYPES)}
- A few more actions open only on the athlete's own words. THIS TURN'S ACTIONS, further down, says which are open now.
${claims}

${chatOutputContract(CHAT_UNGATED_ACTION_TYPES)}`;
}

/**
 * The chat prompt in two halves around the read-contract slot. In the lean coach/deep
 * prompt `head` is the static instruction bulk — persona, guardrails, the prose and shapes
 * of every action no gate holds, the claims rules and the OUTPUT CONTRACT — and `tail` is
 * everything that moves turn to turn: the lane, the gated actions open or shut this turn,
 * RIGHT NOW, the data-derived state blocks, a photo or linked page, the conversation, the
 * message and DATA. The native read contract goes
 * between them (head + contract + tail), so the bytes ahead of the volatile blocks
 * repeat across turns; the prompt loop's contract still follows DATA (head + tail +
 * suffix). The capture lane and the "full" context keep their single original layout
 * (all `head`, an empty `tail`), so a contract slotted there lands at the end as before.
 */
export function buildChatPromptParts(
  history: { role: string; content: string; at?: string }[],
  message: string,
  imagePath?: string,
  options: BuildChatPromptOptions = {}
): ChatPromptParts {
  const lane = options.lane ?? "coach";
  const ctx = getCoachContext();
  // Prefix each turn with its relative time (when known) so the agent sees the
  // conversation's RHYTHM — what's from this morning vs minutes ago — not a flat,
  // timeless wall of text it would mistake for one continuous moment.
  const historyRows = lane === "capture" ? (history || []).slice(-6) : history || [];
  const convo = historyRows
    .map((m) =>
      m.role === "gap"
        ? m.content
        : `${m.at ? `[${m.at}] ` : ""}${m.role === "user" ? "User" : "Coach"}: ${String(m.content ?? "").slice(0, lane === "capture" ? 400 : 4_000)}`
    )
    .join("\n");
  const conversation = convo
    ? `${options.olderMessages && lane !== "capture" ? "(Some earlier messages are not shown. Never guess at what was said in them.)\n" : ""}${convo}`
    : "(new conversation)";
  // The receipt card's "never restate the numbers" rule is the log_food guidance's own.
  const photoBlock = imagePath ? `
ATTACHED PHOTO — the user attached a photo with this message, saved locally at this ABSOLUTE path:
${imagePath}
Open and LOOK at that image file directly before answering.
- If it shows food (a plate, meal, snack, packaged item): identify the dish, estimate portion sizes
  and macros from ordinary servings (rough is fine — never invent precision), emit ONE "log_food"
  action with the estimate, and in your reply name the dish and say in a sentence or two what it
  means for their day.
- If it is not food (gym equipment, a form-check frame, a menu, a label): just use what you see to
  answer their message; only log when they clearly want something logged.
` : "";
  const linkedBlock = lane === "capture" ? "" : renderChatLinkedPagesBlock(options.linkedPages);
  // A web turn's block leads, right after the persona; an ordinary turn's one-line web
  // contract (ask for the re-run, or say plainly it cannot check) rides beside the lane's
  // escalation contract. The capture lane is never offered the re-run: it escalates to coach.
  const webBlock = renderChatWebBlock(ctx, options.web);
  const webContract = lane === "capture" ? "" : chatWebEscalationContract(options.web);
  const sizes = (data: string): ChatPromptParts["sizes"] => ({
    history: Buffer.byteLength(conversation, "utf8"),
    data: Buffer.byteLength(data, "utf8"),
    photo: imagePath ? 1 : 0,
  });
  if (lane === "capture") {
    const captureData = JSON.stringify(captureContext(ctx));
    return {
      head: `${CAIRN_PERSONA}

${webBlock}You are handling a fast capture turn. Confirm what the athlete asked to log or correct, and stay inside food/activity/weight/blood-pressure/supplement capture. A weigh-in is log_weight and a cuff reading is log_blood_pressure — never log_activity. Food is the only supported correction target (use update_food_note with an existing id); activity, weight, blood-pressure, and supplement history cannot be edited here. Do not analyze training history, clinical records, imaging, or restructure a plan. Never invent macro precision.
${escalationContract(lane)}
${APP_MAP}
${renderChatActionPromptProse(CAPTURE_ACTION_TYPES)}
Keep the reply short and human. Manual corrections to an existing food id are authoritative; use update_food_note with an id from CAPTURE DATA.

OUTPUT CONTRACT — write your reply between markers so it streams cleanly:
1. Put this exact marker on its own line immediately before user-facing prose: ${CHAT_REPLY_SENTINEL}
2. Write only the warm confirmation or brief answer.
3. Only when an action is needed, put ${CHAT_ACTION_SENTINEL} on its own line and then ONE {"actions":[...]} JSON object.
   ${ACTIONS_ONLY_WHEN_ASKED}

ACTION SHAPES:
${renderChatActionSchema(CAPTURE_ACTION_TYPES)}
${photoBlock}${renderNow(ctx)}${renderAwaitedBloodDraw()}
RECENT CONVERSATION (bounded):
${conversation}

USER'S MESSAGE: ${message}${foodCareTurn()}

CAPTURE DATA (bounded; no training or clinical history):
${captureData}`,
      standing: "",
      tail: "",
      stable: false,
      sizes: sizes(captureData),
    };
  }
  // Which session lands on which date. Computed here rather than in getCoachContext (the
  // `today_path` precedent): only chat carries it, so no other build pays for it. Null
  // when the athlete has no calendar week — the plan is then a ring with no dates.
  const data = { ...ctx, dated_week: chatDatedWeek(options.datedWeek) };
  const lean = (options.context ?? "lean") === "lean";
  // The action types this turn may emit: the caller passes the ones whose server gate
  // holds for THIS message (chatTurns.ts chatPromptActionTypes) — an action the server
  // would refuse is never offered. Omitted, every non-retired type.
  const actionTypes = options.actionTypes ?? CHAT_PROMPT_ACTION_TYPES;
  // The gated actions the caller left out this turn: each gets one NOT ON OFFER line in
  // place of its shape and guidance (renderOmittedGatedActions).
  const omittedTypes = CHAT_PROMPT_ACTION_TYPES.filter((type) => !actionTypes.includes(type));
  const stateBlocks = `${renderSignalState(ctx, lean ? signalEvidence : undefined)}${renderCoachingFocus(ctx, { brief: true })}${renderTrainingDriveLine(ctx)}${renderTrainingSignals(ctx)}${renderStrengthJourney(ctx)}${lean ? "" : renderReactionModel(ctx)}${renderActiveContext(ctx)}${renderPlannedActivities(ctx)}${renderMovementConsiderations(ctx)}${renderRecentCardio(ctx, "chat", lean ? renderOtherActivities(ctx) : "")}${renderTodayFuel(ctx)}${renderAmendableMealRows(ctx)}${renderEarlierMealRows(ctx)}${renderAwaitedBloodDraw()}`;
  const parts = lean
    ? splitChatStanding(projectCoachContext(data, "chat_core", { aboutFood: aboutFood(message) }))
    : null;
  const dataJson = localizeStampsJson(
    parts ? JSON.stringify(parts.turn) : promptData(data, "chat", { aboutFood: aboutFood(message) })
  );
  const closing = `CONVERSATION SO FAR:
${conversation}

USER'S MESSAGE: ${message}${foodCareTurn()}

DATA:
${dataJson}`;
  if (!lean) {
    // The "full" context: the original single layout, lane and state blocks inline.
    const { seeLine, guardrails, claims } = chatInstructionText(false);
    return {
      head: `${CAIRN_PERSONA}

${webBlock}${seeLine}
ROUTING LANE: ${lane}
${escalationContract(lane)}${webContract}
${renderNow(ctx)}${guardrails}

${CONTEXT_GUARDRAILS}

${renderChatActionPromptProse(actionTypes, omittedTypes)}${renderLiftingFactLine(options.lifting)}${renderStaleOffer(options.staleOffer)}
${stateBlocks}
${claims}

${chatOutputContract(actionTypes)}
${photoBlock}${linkedBlock}
${closing}`,
      standing: "",
      tail: "",
      stable: false,
      sizes: sizes(dataJson),
    };
  }
  return {
    head: chatLeanHead(webBlock),
    stable: !webBlock,
    // Dates, never "3 days ago": these bytes must be the same tomorrow if nothing changed.
    standing: `

ON FILE ABOUT THEM (the standing part of DATA; it is as true now as the rest. The rest of DATA is at the end, and a key found in both is one key: read both parts):
${renderReactionModel(ctx, true, renderCheckedOutcomes(ctx))}
STANDING DATA:
${localizeStampsJson(JSON.stringify(parts?.standing ?? {}))}`,
    // Everything that moves turn to turn, kept together just ahead of the conversation.
    tail: `

ROUTING LANE: ${lane}
${escalationContract(lane)}${webContract}
${renderTurnActions(actionTypes)}${renderLiftingFactLine(options.lifting)}${renderStaleOffer(options.staleOffer)}
${renderNow(ctx)}${stateBlocks}
${photoBlock}${linkedBlock}
${closing}`,
    sizes: sizes(dataJson),
  };
}

function chatDatedWeek(read: () => DatedWeek | null = datedWeek): Record<string, unknown> | null {
  try {
    return read() as unknown as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

const DISTILL_SCHEMA = `{
  "memories": [
    { "content": "<one short, self-contained durable fact>", "kind": "preference|constraint|decision|injury|milestone|observation|food_estimate" }
  ],
  "farewell": "<optional single warm sentence closing the conversation out>"
}`;

// "Fresh start" distillation: one call that reads the conversation about to be
// archived and extracts only the durable facts worth carrying into the memory
// table. The reset never blocks on this — an agent failure still archives.
export function buildChatDistillPrompt(history: { role: string; content: string }[]): string {
  const known = (listMemory(60) as any[]).map((m) => `- ${m.content}`).join("\n");
  const convo = (history || [])
    .slice(-80)
    .map((m) => `${m.role === "user" ? "User" : "Coach"}: ${String(m.content ?? "").slice(0, 600)}`)
    .join("\n");
  return `${CAIRN_PERSONA}

Right now you are acting as Cairn's coaching memory. The user is archiving this chat conversation and starting fresh.
Distill ONLY the durable facts from it that you should still know weeks from now:
- preferences (training style, schedule, food likes/dislikes), constraints (equipment, time, pain/injury rules),
  decisions made together (plan changes agreed to, goals set), milestones, and genuinely notable observations.
- NOT trivia, NOT one-off logs (sets, meals and weigh-ins are already stored), NOT anything recomputable
  from the data, NOT advice the coach gave unless the user clearly adopted it.
- A named restaurant, takeout, cafe stop, or treat from one occasion stays a historical log; never
  turn it into a preference, routine, or future plan without an explicit durable statement by the user.
- "Occasionally allowed," "workable option," and "not off-limits" describe flexibility, not a routine
  or request to schedule that food. Do not distill permission into a planning preference.
- Use kind food_estimate for a stated recurring preparation, portion or package value that should inform food estimates.
- Each memory is one short, self-contained sentence. An empty list is a perfectly good answer.

ALREADY REMEMBERED (do not repeat or restate any of these):
${known || "(nothing yet)"}

${renderJsonContract(DISTILL_SCHEMA)}

CONVERSATION BEING ARCHIVED:
${convo || "(empty)"}`;
}

const CONSOLIDATION_SCHEMA = `{
  "merges":      [ { "ids": [<id>, <id>, ...], "content": "<the single combined fact>", "kind": "preference|constraint|decision|injury|milestone|goal|observation" } ],
  "supersedes":  [ { "id": <stale id>, "reason": "<why it's no longer true>", "replacement": "<optional newer fact, or omit>" } ],
  "promotions":  [ { "id": <observation id>, "kind": "preference|constraint|decision|goal", "content": "<optional sharper wording, or omit to keep as-is>" } ]
}`;

// Quiet, periodic memory consolidation: reads the live memory store and proposes
// (a) merges of near-duplicate facts into one, (b) supersessions where a newer
// fact contradicts an older one, and (c) promotions of a recurring OBSERVATION
// into a durable PREFERENCE/CONSTRAINT/DECISION/GOAL. It changes nothing on its
// own — coachOps.consolidateMemory applies the result via the repo functions
// (which MARK, never hard-delete). Empty arrays are the calm, common answer.
// A memory carries three stamps — when it was first recorded, when it was last
// rewritten, and when it was last actually surfaced to the coach — and the librarian
// used to see none of them. Judging staleness is most of this job ("is this still
// true?"), and without dates a preference stated once in June read exactly like one
// confirmed yesterday. Dates only (no clock), and the two later stamps are printed
// only when they say something the first one doesn't.
function memoryLedgerLine(m: any): string {
  const day = (v: unknown): string | null => {
    const s = String(v ?? "").slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
  };
  const created = day(m.created_at);
  const updated = day(m.updated_at);
  const referenced = day(m.last_referenced_at);
  const facts = [
    m.kind ?? "observation",
    // WHO said it — the line between a fact the athlete stated and one Cairn inferred,
    // which is the line the age rule below turns on.
    String(m.source ?? "") === "user" ? "user-stated" : `source ${String(m.source || "unknown")}`,
    ...(Number(m.confidence) > 1 ? [`seen×${Math.round(Number(m.confidence) * 2) / 2}`] : []),
    ...(created ? [`recorded ${created}`] : []),
    ...(updated && updated !== created ? [`last updated ${updated}`] : []),
    ...(referenced ? [`last surfaced ${referenced}`] : ["never surfaced"]),
  ];
  // A pain whose symptom has since settled says so (memoryPainHistory), so the librarian
  // never folds it into the picture as a current pain.
  return `- [id ${m.id}] (${facts.join(", ")}) ${memoryPromptContent(m, 240)}`;
}

export function buildMemoryConsolidationPrompt(): string {
  const rows = (memoryPainHistory(listMemory(120)) as any[]).map(memoryLedgerLine).join("\n");
  return `${CAIRN_PERSONA}

Right now you are acting as Cairn's coaching-memory librarian. Tidy the user's memory store so it stays a
coherent, non-redundant model of who they are — WITHOUT losing anything real. This is housekeeping,
not coaching: be conservative, only act when you're confident.

WHAT TO DO (each is optional; empty arrays are a perfectly good answer):
- MERGE near-duplicate facts that say essentially the same thing into ONE clear sentence (list every
  id involved; the rest are folded into the first).
- SUPERSEDE a fact that a LATER fact contradicts (e.g. an old "trains mornings" when a newer note says
  "switched to evenings"). Give the stale id + the reason; add a "replacement" only if a single clean
  combined fact is clearer than what's already there.
- PROMOTE a recurring OBSERVATION that has clearly become a stable trait into a preference/constraint/
  decision/goal (e.g. three notes about skipping breakfast → a "prefers fasted mornings" preference).
- Food venues, takeout, and treats require repeated observations across distinct occasions or an
  explicit user statement. One occurrence is never enough to promote into a routine or preference.
- Do NOT merge facts that are merely on the same topic but say different things. Do NOT invent facts.
  Do NOT touch ids you don't see below. Never surface a numeric score.

HOW TO READ THE DATES: each line carries when the fact was recorded, when it was last updated, and
when it was last surfaced to the coach.
- AGE ALONE IS NEVER A REASON TO SUPERSEDE ANYTHING. A goal, constraint, preference or decision the
  user STATED THEMSELVES (marked "user-stated") is theirs until they say otherwise — one they set in
  March is still true in July, however long ago it was last surfaced. Supersede it ONLY when a LATER
  fact plainly contradicts it, never because it looks old or has gone quiet.
- The dates are for judging INFERRED facts — observations Cairn derived rather than the user stated.
  An old observation that nothing has reinforced since is the one worth folding into a merge, or
  superseding when a newer observation says otherwise.
- A recent stamp is likewise not evidence: a fact surfaced yesterday is not more true than one that
  wasn't.

CURRENT MEMORY (most recent first):
${rows || "(empty)"}

${renderJsonContract(CONSOLIDATION_SCHEMA, { note: "Include all three keys; use [] for any that is empty." })}`;
}

const ABOUT_ME_SCHEMA = `{
  "about_me": "<the rewritten person-model, a few short paragraphs of plain prose>",
  "changed": <true|false>,
  ${FOOD_CARE_FLAGS_FIELD}
}`;

// Grow profile.about_me into a coherent person-model from typed memory + family +
// recent check-ins. AUGMENTS, never overwrites blindly: the existing about_me
// (which the user curates) is preserved and only extended/sharpened with what the
// data clearly supports. The user still edits it freely afterward.
export function buildAboutMeGrowthPrompt(): string {
  const ctx = getCoachContext();
  const profile = ctx.profile || {};
  const mem = ctx.memory.map((m) => `- (${m.kind ?? "observation"}) ${String(m.content ?? "").slice(0, 240)}`).join("\n");
  const family = (ctx.family as any[] || []).map((f: any) => `- ${f.name ?? "member"}${f.relation ? ` (${f.relation})` : ""}${f.notes ? `: ${String(f.notes).slice(0, 120)}` : ""}`).join("\n");
  const checkins = (ctx.checkins as any[] || []).slice(0, 7).map((c: any) => `- ${c.date}: mood ${c.mood ?? "—"}, energy ${c.energy ?? "—"}, sleep ${c.sleep_feel ?? "—"}${c.note ? ` · ${String(c.note).slice(0, 80)}` : ""}`).join("\n");
  return `${CAIRN_PERSONA}

Right now you are acting as Cairn's coaching memory, maintaining the user's "about me" — a short, warm,
person-model you read to personalize tone and plans. Update it from the data below.

RULES:
- AUGMENT, never replace wholesale. The EXISTING about-me is partly user-authored; preserve its
  meaning and any personal voice. Only add or sharpen what the memory/family/check-in data clearly
  supports. If the data adds nothing, set "changed": false and return the existing text unchanged.
- A few short paragraphs of plain prose — training style & schedule, food preferences/constraints,
  what they're working toward, the people they plan around, how they tend to feel/recover. No lists,
  no headers, no numeric scores, no medical claims. Write it TO the coach, ABOUT the user.
- Never invent. Only what's in the data.

EXISTING ABOUT-ME (preserve & extend; may be empty):
${profile.about_me ? String(profile.about_me).slice(0, 4000) : "(empty)"}

TYPED MEMORY:
${mem || "(none)"}

FAMILY THE COACH PLANS AROUND:
${family || "(none)"}

RECENT CHECK-INS:
${checkins || "(none)"}

${renderJsonContract(ABOUT_ME_SCHEMA)}`;
}
