import crypto from "node:crypto";
import { db } from "../db.js";
import { getBuildInfo } from "../build-info.js";
import { telemetryErrorName } from "../telemetry-privacy.js";
import { isAgentJobKind, type AgentJobKind } from "../agentJobKinds.js";
import { addMemory } from "./memory.js";
import { activeTimeZone } from "../tz.js";
import { recordedClientTimeZone } from "./client-tz.js";
import {
  escalateChatRouting,
  normalizeChatRoutingDecision,
  type ChatLane,
  type ChatRoutingDecision,
} from "../chatRouting.js";
import { withSqliteSavepoint } from "./sqlite-savepoint.js";
import { memoNeutralWrite } from "./request-memo.js";
import { FOOD_BASIS_VALUES, FOOD_CONFIDENCE_BANDS } from "../foodCapture.js";

// ---------- chat ----------
function hydrateChat(row: any) {
  if (!row) return row;
  let meta: any = null;
  try {
    meta = row.meta ? JSON.parse(row.meta) : null;
  } catch {
    meta = null;
  }
  // A draft's apply button is rendered from this meta on every load, but the
  // proposal lives on independently — once applied (here or from the proposals
  // list) the chat message must reflect that, not keep offering "Apply". Stamp
  // each draft with its CURRENT proposal status so the UI can show it applied.
  if (meta?.drafts?.length) {
    for (const d of meta.drafts) {
      if (d?.id == null) continue;
      const p = db.prepare(`SELECT status FROM plan_proposals WHERE id = ?`).get(d.id) as any;
      d.status = p?.status ?? "missing"; // 'missing' = proposal was deleted/never persisted
    }
  }
  stampLabConfirms(meta);
  stampCaptureFood(meta);
  return { ...row, meta };
}

// A pasted-lab confirm affordance mirrors the draft one: stamp each with its health
// document's CURRENT enrichment_status so the UI shows an already-confirmed lab as done
// (not a stale "Confirm"), and a deleted/dismissed one as gone. 'pending_confirm' still
// awaits the user; anything else (pending/in_progress/done) has been committed.
function stampLabConfirms(meta: any): void {
  if (!meta?.lab_confirms?.length) return;
  for (const l of meta.lab_confirms) {
    if (l?.id == null) continue;
    const d = db.prepare(`SELECT enrichment_status FROM health_documents WHERE id = ?`).get(l.id) as any;
    l.status = d ? (d.enrichment_status ?? "done") : "missing";
  }
}

// A chat food capture (instant lane or an agent log_food) links a food_notes row
// whose macros fill in later via background enrichment. The applied action's stored
// result is a snapshot from the moment of capture ('pending', no macros). Re-stamp
// each log_food result with the note's CURRENT enrichment_status + a compact
// {meal,summary,kcal,protein_g} so every read path (turn snapshot, turns list, the
// message log) renders the live "filling in details…" / enriched state without a
// schema change. A deleted note is flagged so the chip settles quietly. Mirrors the
// draft/lab-confirm stamping above; meta is freshly parsed per call, so mutation is safe.
function foodNoteMacro(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// The review that settles under an enriched capture chip: the ingredient rows the
// estimate was actually built from, plus how many there were in total, so the chip
// can say "and 3 more" instead of growing a wall inside a chat bubble. Derived at
// READ time from the note's CURRENT parsed blob, exactly like the macros above —
// nothing is written back onto the message, so a re-enrichment or a Garmin-style
// re-sync REVISES the review in place rather than appending a second one, and the
// idempotency question never arises. Mirrors the client's foodIngredients()
// normalization (src/client/food-note-client.ts): structured `ingredients` rows
// first, the flat `items` list as the fallback for an older/thinner estimate.
const CAPTURE_REVIEW_MAX_ROWS = 6;
const CAPTURE_REVIEW_TEXT_CAP = 90;

// Every macro the row carries rides along: the chat review prints a food's
// SIGNATURE macros (what it meaningfully brings), which needs the whole split.
type CaptureReviewRow = {
  item: string;
  amount: string | null;
  kcal: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
};

function captureReviewText(value: unknown): string {
  return String(value ?? "").trim().slice(0, CAPTURE_REVIEW_TEXT_CAP);
}

function captureReviewRow(raw: unknown): CaptureReviewRow | null {
  if (typeof raw === "string") {
    const item = captureReviewText(raw);
    return item
      ? { item, amount: null, kcal: null, protein_g: null, carbs_g: null, fat_g: null, fiber_g: null }
      : null;
  }
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const item = captureReviewText(row.item ?? row.name ?? row.food);
  if (!item) return null;
  return {
    item,
    amount: captureReviewText(row.amount ?? row.qty ?? row.quantity ?? row.portion) || null,
    kcal: foodNoteMacro(row.kcal),
    protein_g: foodNoteMacro(row.protein_g),
    carbs_g: foodNoteMacro(row.carbs_g),
    fat_g: foodNoteMacro(row.fat_g),
    fiber_g: foodNoteMacro(row.fiber_g),
  };
}

function captureReviewRows(parsed: any): { rows: CaptureReviewRow[]; total: number } {
  const source = Array.isArray(parsed?.ingredients)
    ? parsed.ingredients
    : Array.isArray(parsed?.items)
      ? parsed.items
      : null;
  if (!source) return { rows: [], total: 0 };
  const all = source.map(captureReviewRow).filter((row: CaptureReviewRow | null): row is CaptureReviewRow => !!row);
  return { rows: all.slice(0, CAPTURE_REVIEW_MAX_ROWS), total: all.length };
}

// Provenance is passed through ONLY when the stored value is one the food-capture
// contract actually defines. An estimate must never be made to look like a
// measurement (src/foodCapture.ts), so an unrecognized band reads as absent — the
// chip then says nothing about how the numbers were obtained rather than implying
// a basis nobody claimed.
function captureReviewBand(value: unknown, allowed: readonly string[]): string | null {
  const band = String(value ?? "").toLowerCase();
  return allowed.includes(band) ? band : null;
}

function stampCaptureFood(meta: any): void {
  const applied = Array.isArray(meta?.applied) ? meta.applied : null;
  if (!applied) return;
  for (const a of applied) {
    if (!a || (a.type !== "log_food" && a.type !== "update_food_note")) continue;
    const result = a.result;
    if (!result || typeof result !== "object") continue;
    if (a.type === "update_food_note" && (result as any).error) continue;
    const id = Number((result as any).id);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const row = db
      .prepare(`SELECT date, eaten_at, created_at, meal, enrichment_status, parsed_json FROM food_notes WHERE id = ?`)
      .get(id) as any;
    if (!row) {
      (result as any).food_note_missing = true;
      continue;
    }
    (result as any).enrichment_status = row.enrichment_status ?? null;
    let parsed: any = null;
    try {
      parsed = row.parsed_json ? JSON.parse(row.parsed_json) : null;
    } catch {
      parsed = null;
    }
    const review = captureReviewRows(parsed);
    const liveMeal = row.meal ?? (result as any).meal ?? null;
    (result as any).meal = liveMeal;
    (result as any).date = row.date ?? (result as any).date ?? null;
    (result as any).eaten_at = row.eaten_at ?? (result as any).eaten_at ?? null;
    (result as any).created_at = row.created_at ?? (result as any).created_at ?? null;
    if (a.type === "update_food_note") {
      if (parsed) (result as any).parsed = parsed;
      if (row.parsed_json != null) (result as any).parsed_json = row.parsed_json;
    }
    (result as any).food = {
      meal: liveMeal,
      date: row.date ?? null,
      eaten_at: row.eaten_at ?? null,
      created_at: row.created_at ?? null,
      summary: parsed && typeof parsed.summary === "string" ? parsed.summary : null,
      kcal: foodNoteMacro(parsed?.kcal),
      protein_g: foodNoteMacro(parsed?.protein_g),
      ingredients: review.rows,
      ingredient_count: review.total,
      confidence: captureReviewBand(parsed?.confidence, FOOD_CONFIDENCE_BANDS),
      basis: captureReviewBand(parsed?.basis, FOOD_BASIS_VALUES),
    };
  }
}

export function addChatMessage(role: string, content: string, agent?: string | null, meta?: any) {
  const info = db
    .prepare(`INSERT INTO chat_messages (role, content, agent, meta) VALUES (?, ?, ?, ?)`)
    .run(role, content, agent ?? null, meta ? JSON.stringify(meta) : null);
  return hydrateChat(db.prepare(`SELECT * FROM chat_messages WHERE id = ?`).get(info.lastInsertRowid));
}

// One chat message by id, hydrated (drafts stamped with current proposal status).
// Used by the chat-turn SSE snapshot to deliver a finished turn's assistant row.
export function getChatMessage(id: number) {
  return hydrateChat(db.prepare(`SELECT * FROM chat_messages WHERE id = ?`).get(id));
}

// The live conversation: archived turns are excluded (they stay in the DB and
// in /api/export, but a "fresh start" or clear removes them from view).
export function listChatMessages(limit = 50) {
  const rows = db
    .prepare(`SELECT * FROM chat_messages WHERE archived_at IS NULL ORDER BY id DESC LIMIT ?`)
    .all(limit) as any[];
  return rows.reverse().map(hydrateChat);
}

// "Fresh start" / clear both archive rather than delete: chat turns are part of
// the athlete's history and exports, so nothing is ever hard-deleted anymore.
export function archiveChat() {
  const row = db
    .prepare(`SELECT MIN(id) AS first_id, COUNT(*) AS count FROM chat_messages WHERE archived_at IS NULL`)
    .get() as any;
  const count = Number(row?.count ?? 0);
  if (count <= 0 || row?.first_id == null) return { archived: 0, session_id: null };
  const sessionId = `chat_${Number(row.first_id)}`;
  const changes = db
    .prepare(`UPDATE chat_messages SET archived_at = datetime('now'), session_id = ? WHERE archived_at IS NULL`)
    .run(sessionId).changes;
  return { archived: changes, session_id: sessionId };
}

export interface ArchivedChatSession {
  session_id: string;
  archived_at: string;
  count: number;
  started_at: string;
  ended_at: string;
  preview: string;
}

export interface ChatSearchHit {
  id: number;
  role: string;
  created_at: string;
  session_id: string | null;
  archived_at: string | null;
  snippet: string;
}

// Kept for the existing DELETE /api/chat surface; same archive semantics,
// same `{ cleared }` response shape callers already expect.
export function clearChat() {
  return { cleared: archiveChat().archived };
}

// Persist the durable facts an agent distilled out of a conversation being
// archived (chat reset). Type-coerced and clamped before write; addMemory
// dedupes exact repeats, so re-distilling the same fact is a no-op.
export function saveDistilledMemories(parsed: any) {
  const KINDS = new Set(["observation", "preference", "constraint", "decision", "injury", "milestone"]);
  const items = Array.isArray(parsed?.memories) ? parsed.memories : [];
  let saved = 0;
  for (const m of items.slice(0, 12)) {
    const content = (m?.content ?? "").toString().trim().slice(0, 300);
    if (!content) continue;
    const kind = KINDS.has(String(m?.kind)) ? String(m.kind) : "observation";
    addMemory(content, kind, "chat-distill");
    saved++;
  }
  return saved;
}

// Live conversation up to (and excluding) a given message id. The chat worker
// builds each turn's prompt from only what PRECEDED its user message, so a
// follow-up queued while the coach was still thinking can't leak backward into
// an earlier turn's context (turns drain serially, newest-queued last).
export function listChatMessagesBefore(beforeId: number, limit = 20) {
  const rows = db
    .prepare(`SELECT * FROM chat_messages WHERE archived_at IS NULL AND id < ? ORDER BY id DESC LIMIT ?`)
    .all(beforeId, limit) as any[];
  return rows.reverse().map(hydrateChat);
}

// ---------- chat turns (durable outbox + worker job state) ----------
// A chat turn is the unit the serial worker (src/chatTurns.ts) drains. Persisting
// it (not just holding the request open) is what makes a queued follow-up — or a
// turn interrupted by a tab switch / reload / restart — survive: the PWA rebuilds
// the in-flight + queued thread from listActiveChatTurns() on every (re)load.
function hydrateChatTurn(row: any) {
  if (!row) return row;
  let meta: any = null;
  try {
    meta = row.meta ? JSON.parse(row.meta) : null;
  } catch {
    meta = null;
  }
  let routing: ChatRoutingDecision | null = null;
  try {
    routing = row.routing_json ? normalizeChatRoutingDecision(JSON.parse(row.routing_json)) : null;
  } catch {
    routing = null;
  }
  // Stamp each draft with its CURRENT proposal status (mirrors hydrateChat) so a
  // turn snapshot reflects an applied/missing proposal, never a stale "Apply".
  if (meta?.drafts?.length) {
    for (const d of meta.drafts) {
      if (d?.id == null) continue;
      const p = db.prepare(`SELECT status FROM plan_proposals WHERE id = ?`).get(d.id) as any;
      d.status = p?.status ?? "missing";
    }
  }
  stampLabConfirms(meta);
  stampCaptureFood(meta);
  return { ...row, meta, routing };
}

export function createChatTurn(t: {
  message?: string | null;
  image_path?: string | null;
  image_url?: string | null;
  agent?: string | null;
  user_message_id?: number | null;
  routing?: unknown;
  capture_food_note_id?: number | null;
  request_id?: string | null;
}) {
  // Capture the device timezone NOW, while we're still inside the request (the
  // X-Cairn-TZ middleware set it). The worker drains later, with no request in
  // scope, so it re-establishes this zone from the row to frame "now"/day-keys.
  // A turn sent with no zone (another client) uses the device's last known one: the person's
  // clock, never the server's, which is UTC in a container.
  const tz = activeTimeZone() ?? recordedClientTimeZone() ?? null;
  const routing = t.routing === undefined ? null : normalizeChatRoutingDecision(t.routing);
  if (t.routing !== undefined && !routing) throw new Error("invalid chat routing decision");
  const captureFoodNoteId = normalizeCaptureFoodNoteId(t.capture_food_note_id);
  const info = db
    .prepare(`INSERT INTO chat_turns
                (status, phase, created_at, message, image_path, image_url, agent, user_message_id, tz,
                 routing_json, capture_food_note_id, request_id, build_id)
              VALUES ('queued', 'queued', strftime('%Y-%m-%d %H:%M:%f','now'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      t.message ?? null,
      t.image_path ?? null,
      t.image_url ?? null,
      t.agent ?? null,
      t.user_message_id ?? null,
      tz,
      routing ? JSON.stringify(routing) : null,
      captureFoodNoteId,
      t.request_id ?? null,
      getBuildInfo().build_id
    );
  return getChatTurn(Number(info.lastInsertRowid));
}

export function getChatTurnByRequestId(requestId: string) {
  return hydrateChatTurn(db.prepare(`SELECT * FROM chat_turns WHERE request_id = ?`).get(requestId));
}

// Count and return a durable retry receipt without repeating any side effect.
// The request key is operational metadata only; no content hash/fingerprint is
// stored. The increment is synchronous on the shared SQLite connection.
export function replayChatRequest(requestId: string) {
  const changed = db
    .prepare(`UPDATE chat_turns SET idempotent_replays = idempotent_replays + 1 WHERE request_id = ?`)
    .run(requestId);
  if (Number(changed.changes) !== 1) return null;
  const turn = getChatTurnByRequestId(requestId) as any;
  return {
    turn,
    user_message: turn?.user_message_id ? getChatMessage(Number(turn.user_message_id)) : null,
  };
}

// Persist the user bubble and its durable turn as one unit. request_id is unique
// when present, so even a future multi-process deployment cannot commit two
// messages for the same retry key.
export function createChatRequest(
  t: Parameters<typeof createChatTurn>[0] & {
    user_content: string;
    user_meta?: any;
  }
) {
  return withSqliteSavepoint("create_chat_request", () => {
    const userMessage = addChatMessage("user", t.user_content, null, t.user_meta);
    const turn = createChatTurn({ ...t, user_message_id: (userMessage as any).id });
    return { turn, user_message: userMessage };
  });
}

function normalizeCaptureFoodNoteId(value: unknown): number | null {
  if (value == null) return null;
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("invalid capture food note id");
  return id;
}

// First-write-wins: recovery reads and reuses the persisted decision instead of
// silently reclassifying a queued turn under a newer process/policy invocation.
export function setChatTurnRouting(id: number, decision: unknown) {
  const normalized = normalizeChatRoutingDecision(decision);
  if (!normalized) throw new Error("invalid chat routing decision");
  const current = getChatTurn(id) as any;
  if (!current) return null;
  if (current.routing) return current;
  db.prepare(
    `UPDATE chat_turns SET routing_json = ?
       WHERE id = ? AND status = 'queued' AND (routing_json IS NULL OR routing_json = '')`
  ).run(JSON.stringify(normalized), id);
  return getChatTurn(id);
}

export function getChatTurnRouting(id: number): ChatRoutingDecision | null {
  return (getChatTurn(id) as any)?.routing ?? null;
}

// Monotonic model-requested escalation. Only the taxonomy decision is updated;
// source text, prompts, replies and image paths never enter routing_json.
export function escalateChatTurnRouting(id: number, lane: ChatLane) {
  const current = getChatTurn(id) as any;
  if (!current?.routing) throw new Error("chat turn has no adaptive routing decision");
  const next = escalateChatRouting(current.routing, lane);
  db.prepare(`UPDATE chat_turns SET routing_json = ? WHERE id = ? AND status = 'running'`).run(
    JSON.stringify(next),
    id
  );
  return getChatTurn(id);
}

// First-write-wins link used by instant food capture and crash recovery.
export function setChatTurnCaptureFoodNoteId(id: number, foodNoteId: unknown) {
  const normalized = normalizeCaptureFoodNoteId(foodNoteId);
  if (normalized == null) throw new Error("invalid capture food note id");
  db.prepare(
    `UPDATE chat_turns SET capture_food_note_id = ?
       WHERE id = ? AND status IN ('queued','running') AND capture_food_note_id IS NULL`
  ).run(normalized, id);
  return getChatTurn(id);
}

// The instant path must be terminal before POST /chat returns, and recovery must
// not duplicate its confirmation. Insert the assistant row and finish the turn in
// one SQLite unit; a repeated call simply returns the already-linked message.
export function finishInstantCaptureChatTurn(id: number, fields: { reply: string; meta: any }) {
  return withSqliteSavepoint(`finish_instant_chat_${id}`, () => {
    const current = getChatTurn(id) as any;
    if (!current) return null;
    if (current.assistant_message_id) {
      return { turn: current, message: getChatMessage(Number(current.assistant_message_id)) };
    }
    if (!["queued", "running"].includes(String(current.status))) return { turn: current, message: null };
    const info = db
      .prepare(`INSERT INTO chat_messages (role, content, agent, meta) VALUES ('assistant', ?, NULL, ?)`)
      .run(String(fields.reply ?? ""), fields.meta ? JSON.stringify(fields.meta) : null);
    const assistantId = Number(info.lastInsertRowid);
    db.prepare(`UPDATE chat_turns
                   SET status='done', phase='done', finished_at=strftime('%Y-%m-%d %H:%M:%f','now'),
                       reply=?, chosen_agent=NULL, assistant_message_id=?, meta=?
                 WHERE id=? AND status IN ('queued','running') AND assistant_message_id IS NULL`).run(
      String(fields.reply ?? ""),
      assistantId,
      fields.meta ? JSON.stringify(fields.meta) : null,
      id
    );
    return { turn: getChatTurn(id), message: getChatMessage(assistantId) };
  });
}

export function getChatTurn(id: number) {
  return hydrateChatTurn(db.prepare(`SELECT * FROM chat_turns WHERE id = ?`).get(id));
}

// Active = not yet terminal, oldest-first. The worker drains in this order and
// the PWA reconstructs the live in-flight + queued thread from it.
export function listActiveChatTurns() {
  const rows = db
    .prepare(`SELECT * FROM chat_turns WHERE status IN ('queued','running') ORDER BY id ASC`)
    .all() as any[];
  return rows.map(hydrateChatTurn);
}

// queued → running (guarded so a canceled-while-queued turn is never picked up).
export function markChatTurnRunning(id: number) {
  db.prepare(`UPDATE chat_turns SET status='running', phase='running', started_at=strftime('%Y-%m-%d %H:%M:%f','now')
              WHERE id=? AND status='queued'`).run(id);
  return getChatTurn(id);
}

// running → queued: the host had no CLI spawn permit for this turn (AgentBusyError), so it
// goes back in line untouched — nothing was applied (actions run only after a reply) — and
// the worker re-drains it after a rest. Guarded so a Stop in the meantime stands.
export function deferChatTurn(id: number) {
  db.prepare(`UPDATE chat_turns SET status='queued', phase='queued', started_at=NULL
              WHERE id=? AND status='running'`).run(id);
  return getChatTurn(id);
}

export function setChatTurnPhase(id: number, phase: string) {
  db.prepare(`UPDATE chat_turns SET phase=? WHERE id=? AND status='running'`).run(phase, id);
  return getChatTurn(id);
}

export function finishChatTurn(
  id: number,
  fields: { reply: string; chosen_agent?: string | null; assistant_message_id?: number | null; meta?: any }
) {
  db.prepare(`UPDATE chat_turns
                 SET status='done', phase='done', finished_at=strftime('%Y-%m-%d %H:%M:%f','now'),
                     reply=?, chosen_agent=?, assistant_message_id=?, meta=?
               WHERE id=?`).run(
    (fields.reply ?? "").toString(),
    fields.chosen_agent ?? null,
    fields.assistant_message_id ?? null,
    fields.meta ? JSON.stringify(fields.meta) : null,
    id
  );
  return getChatTurn(id);
}

function safeTerminalError(error: unknown): string {
  if (error === "interrupted by a restart") return "interrupted by a restart";
  return `${telemetryErrorName(error)}: background operation failed`;
}

export function failChatTurn(id: number, error: unknown, assistantMessageId?: number | null) {
  db.prepare(`UPDATE chat_turns
                 SET status='error', phase='error', finished_at=strftime('%Y-%m-%d %H:%M:%f','now'), error=?, assistant_message_id=?
               WHERE id=?`).run(safeTerminalError(error), assistantMessageId ?? null, id);
  return getChatTurn(id);
}

// User-requested Stop. A queued turn just drops; a running turn is flipped here
// AND its live subprocess aborted by the worker (it polls status / holds the
// AbortController). Returns the turn, or null if it was already terminal.
export function cancelChatTurn(id: number) {
  const row = getChatTurn(id) as any;
  if (!row || !["queued", "running"].includes(row.status)) return null;
  db.prepare(
    `UPDATE chat_turns SET status='canceled', phase='canceled', finished_at=strftime('%Y-%m-%d %H:%M:%f','now') WHERE id=?`
  ).run(id);
  return getChatTurn(id);
}

// Crash recovery (boot): a 'running' turn was interrupted mid-flight — its actions
// may have PARTIALLY applied, so re-running risks duplicate logs/proposals; mark
// it 'error' and drop a calm note into the thread so the orphaned question isn't
// silent. A 'queued' turn never started → safe to re-enqueue. Returns the queued
// ids for the worker to re-drain.
export function recoverChatTurns(): { requeue: number[]; interrupted: number } {
  const interrupted = db.prepare(`SELECT id FROM chat_turns WHERE status='running'`).all() as any[];
  for (const r of interrupted) {
    let amid: number | null = null;
    try {
      const msg = addChatMessage(
        "assistant",
        "That turn was interrupted by a restart — ask again if you still need it.",
        null,
        { error: true }
      );
      amid = (msg as any)?.id ?? null;
    } catch {
      /* never block recovery on the note */
    }
    failChatTurn(r.id, "interrupted by a restart", amid);
  }
  const queued = db.prepare(`SELECT id FROM chat_turns WHERE status='queued' ORDER BY id ASC`).all() as any[];
  return { requeue: queued.map((r) => r.id), interrupted: interrupted.length };
}

// ---------- durable agent jobs (the generalized chat-turn spine) ----------
// One agent_jobs row tracks status/phase for a backgrounded agentic op. On done
// the worker records a thin pointer to the ALREADY-persisted result row
// (ref_table / ref_id) plus a thin result_json snapshot (the exact body the
// synchronous endpoint returned), never duplicating the heavy payload. Mirrors
// the chat-turn CRUD above.

// Resolve a job row's ref pointer to the live result. A `done` job carries the
// snapshot the sync endpoint returned in result_json; if it also points at a row
// (ref_table / ref_id) we return the snapshot as-is (it IS the contract body) —
// the pointer is there for provenance / future re-hydration, never overwriting
// the wire shape the client renders against.
function hydrateAgentJob(row: any): any {
  if (!row) return null;
  let input: any = null;
  try {
    input = row.input_json ? JSON.parse(row.input_json) : null;
  } catch {
    input = null;
  }
  let result: any = null;
  try {
    result = row.result_json ? JSON.parse(row.result_json) : null;
  } catch {
    result = null;
  }
  let meta: any = null;
  try {
    meta = row.meta ? JSON.parse(row.meta) : null;
  } catch {
    meta = null;
  }
  const out: any = { ...row, input, meta };
  delete out.input_json;
  delete out.result_json;
  // chat_distill carries the full pre-archive conversation in input_json so the
  // worker can distill it — the CLIENT never needs it, so don't echo that blob
  // back through the active-jobs list or the SSE snapshot. The worker reads the
  // untrimmed history via getAgentJobRawInput().
  if (out.input && out.input.history) delete out.input.history;
  // The hydrated `result` is only present on a terminal job (done carries the
  // contract body; error/canceled carry whatever was recorded, usually null).
  if (result !== null) out.result = result;
  return out;
}

export function createAgentJob(j: { kind: AgentJobKind; input?: any; agent?: string | null; phase?: string | null }) {
  if (!isAgentJobKind(j.kind)) throw new Error(`unknown job kind: ${j.kind}`);
  const info = db
    .prepare(`INSERT INTO agent_jobs (status, kind, phase, input_json, agent)
              VALUES ('queued', ?, ?, ?, ?)`)
    .run(String(j.kind), j.phase ?? "queued", j.input != null ? JSON.stringify(j.input) : null, j.agent ?? null);
  return getAgentJob(Number(info.lastInsertRowid));
}

// Event-driven brain reviews are durable, but the event bus itself is in-memory.
// Deduplicate at the durable boundary too so a restart/re-subscribe or repeated
// equivalent signal cannot spend twice inside the calm cooldown window. The
// fingerprint is generated by brainEvents.ts; this helper validates it again and
// scans only a small recent slice rather than exposing arbitrary JSON/SQL lookup.
export function createBrainReviewAgentJob(
  input: {
    fingerprint: string;
    event: {
      kind: string;
      domain: string;
      date: string;
      entity_id?: string | number | null;
      subject_key?: string | null;
      reason?: string | null;
      material?: boolean;
      clinical?: boolean;
      emitted_at?: string | null;
    };
  },
  cooldownMs = 10 * 60_000
): { job: any; created: boolean } {
  const fingerprint = String(input?.fingerprint ?? "")
    .trim()
    .toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error("invalid brain review fingerprint");
  const event = input?.event;
  if (!event || typeof event !== "object") throw new Error("invalid brain review event");
  const date = String(event.date ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("invalid brain review date");
  const boundedCooldown = Math.max(1_000, Math.min(24 * 60 * 60_000, Math.trunc(Number(cooldownMs) || 0)));
  const modifier = `-${Math.ceil(boundedCooldown / 1_000)} seconds`;
  const recent = db
    .prepare(
      `SELECT id, input_json FROM agent_jobs
        WHERE kind = 'brain_review' AND created_at >= datetime('now', ?)
        ORDER BY id DESC LIMIT 200`
    )
    .all(modifier) as any[];
  for (const row of recent) {
    try {
      const parsed = row.input_json ? JSON.parse(row.input_json) : null;
      if (parsed?.fingerprint === fingerprint) return { job: getAgentJob(Number(row.id)), created: false };
    } catch {
      // A malformed old telemetry row is ignored; it must not block a valid review.
    }
  }

  const clean = (value: unknown, max: number): string | null => {
    if (value == null) return null;
    const text = String(value).trim().replace(/\s+/g, " ").slice(0, max);
    return text || null;
  };
  const entityId =
    typeof event.entity_id === "number" && Number.isFinite(event.entity_id)
      ? Math.trunc(event.entity_id)
      : clean(event.entity_id, 120);
  const job = createAgentJob({
    kind: "brain_review",
    phase: "queued for a quiet review",
    input: {
      fingerprint,
      event: {
        kind: clean(event.kind, 80),
        domain: clean(event.domain, 40),
        date,
        entity_id: entityId,
        subject_key: clean(event.subject_key, 160),
        reason: clean(event.reason, 300),
        material: event.material === true,
        clinical: event.clinical === true,
        emitted_at: clean(event.emitted_at, 40),
      },
    },
  });
  return { job, created: true };
}

// How long a FAILED week-ahead run holds the door shut for its own cacheKey. A
// dead or unlogged coaching CLI fails in seconds, and the cache is only written
// on a successful parse, so without a backoff every Today open re-enqueues the
// same doomed run forever. Half an hour is long enough that a broken login costs
// a couple of attempts a day rather than one per app open, and short enough that
// fixing the login is felt on the next open but one.
const WEEK_AHEAD_FAILURE_BACKOFF_MINUTES = 30;

// The week-ahead cache warm/refresh is fired from two independent callers (a
// user-facing GET on a cold/stale cache, and the scheduler's day-rollover
// warm) that can race. Deduplicate against any 'week_ahead' job for the exact
// same cacheKey (day + plan + material-input fingerprint, repo/refresh-gate.ts) still
// queued or running, so a burst never spawns more than one coaching CLI —
// and, on the same match, against one that FAILED inside the backoff window
// above, so a coach that cannot run is not asked again on every open. "Failed"
// includes a job that finished `done` carrying `refresh_failed` — weekAheadRead
// never throws on an unavailable coach (it answers the stale cache or the floor,
// which MCP callers read), so the job row alone would otherwise always look clean
// and the backoff would never engage. A job that finished cleanly with a real
// answer is NOT a match, nor is an older failure: the caller
// only asks when the cache is missing or stale, so the next miss/staleness
// starts a fresh dedup window.
export function createWeekAheadAgentJob(input: { cacheKey: string; agent?: string | null }): {
  job: any;
  created: boolean;
} {
  const cacheKey = String(input?.cacheKey ?? "").trim();
  if (!cacheKey) throw new Error("invalid week-ahead cache key");
  const blocking = db
    .prepare(
      `SELECT id, input_json FROM agent_jobs
        WHERE kind = 'week_ahead'
          AND (status IN ('queued','running')
               OR ((status = 'error'
                    OR (status = 'done' AND json_valid(result_json)
                        AND json_extract(result_json, '$.refresh_failed') = 1))
                   AND COALESCE(finished_at, created_at) >= datetime('now', ?)))
        ORDER BY id DESC LIMIT 50`
    )
    .all(`-${WEEK_AHEAD_FAILURE_BACKOFF_MINUTES} minutes`) as any[];
  for (const row of blocking) {
    try {
      const parsed = row.input_json ? JSON.parse(row.input_json) : null;
      if (parsed?.cacheKey === cacheKey) return { job: getAgentJob(Number(row.id)), created: false };
    } catch {
      // A malformed in-flight row is ignored rather than blocking a valid warm.
    }
  }
  // The queued row is a job's own bookkeeping, which no request-memoized read consults
  // (the same reason response-freshness.ts leaves agent_jobs off its key; the job's
  // result lands in ai_cache, which is a real write). A Today open kicks this midway
  // through, so on the odometer it would throw away every read memoized before it.
  const job = memoNeutralWrite(() =>
    createAgentJob({
      kind: "week_ahead",
      phase: "queued to sketch the week ahead",
      input: { cacheKey, agent: input.agent ?? null },
      agent: input.agent ?? null,
    })
  );
  return { job, created: true };
}

export function getAgentJob(id: number) {
  return hydrateAgentJob(db.prepare(`SELECT * FROM agent_jobs WHERE id = ?`).get(id));
}

// The worker's full, un-sanitized input — hydrateAgentJob strips heavy
// client-irrelevant fields (chat_distill's `history`), so the worker reads the
// raw input_json here instead. Internal use only.
export function getAgentJobRawInput(id: number): any {
  const row = db.prepare(`SELECT input_json FROM agent_jobs WHERE id = ?`).get(id) as any;
  if (!row || !row.input_json) return null;
  try {
    return JSON.parse(row.input_json);
  } catch {
    return null;
  }
}

// Active = not yet terminal, oldest-first — the worker drains in this order and
// the PWA reconstructs the live in-flight + queued jobs from it on (re)load.
export function listActiveAgentJobs() {
  const rows = db
    .prepare(`SELECT * FROM agent_jobs WHERE status IN ('queued','running') ORDER BY id ASC`)
    .all() as any[];
  return rows.map(hydrateAgentJob);
}

// queued → running (guarded so a canceled-while-queued job is never picked up).
export function markAgentJobRunning(id: number) {
  db.prepare(`UPDATE agent_jobs SET status='running', phase='running', started_at=datetime('now')
              WHERE id=? AND status='queued'`).run(id);
  return getAgentJob(id);
}

// Update the live progress phase (+ optional determinate meta) of a running job.
export function setAgentJobPhase(id: number, phase: string, meta?: any) {
  if (meta !== undefined) {
    db.prepare(`UPDATE agent_jobs SET phase=?, meta=? WHERE id=? AND status='running'`).run(
      phase,
      meta != null ? JSON.stringify(meta) : null,
      id
    );
  } else {
    db.prepare(`UPDATE agent_jobs SET phase=? WHERE id=? AND status='running'`).run(phase, id);
  }
  return getAgentJob(id);
}

export function finishAgentJob(
  id: number,
  fields: {
    result?: any;
    chosen_agent?: string | null;
    ref_table?: string | null;
    ref_id?: number | null;
    cache_key?: string | null;
  }
) {
  db.prepare(`UPDATE agent_jobs
                 SET status='done', phase='done', finished_at=datetime('now'),
                     result_json=?, chosen_agent=?, ref_table=?, ref_id=?, cache_key=?
               WHERE id=?`).run(
    fields.result !== undefined ? JSON.stringify(fields.result) : null,
    fields.chosen_agent ?? null,
    fields.ref_table ?? null,
    fields.ref_id ?? null,
    fields.cache_key ?? null,
    id
  );
  return getAgentJob(id);
}

// Point a DONE job at the row a later hand-off persisted from it (the what-if's
// "Do it" draft), so a second tap on the same answer finds the first draft instead
// of writing another. Only a done job with no pointer yet is linked; the result
// snapshot is untouched.
export function linkAgentJobRef(id: number, refTable: string, refId: number): boolean {
  const info = db
    .prepare(`UPDATE agent_jobs SET ref_table=?, ref_id=? WHERE id=? AND status='done' AND ref_id IS NULL`)
    .run(refTable, refId, id);
  return Number(info.changes) > 0;
}

export function failAgentJob(id: number, error: unknown) {
  db.prepare(`UPDATE agent_jobs
                 SET status='error', phase='error', finished_at=datetime('now'), error=?
               WHERE id=?`).run(safeTerminalError(error), id);
  return getAgentJob(id);
}

// Congestion, not failure: the host had no agent spawn permit for this job, so no CLI
// ever started and nothing about the job is wrong. Put it back in the queue for the
// worker to pick up again — the inverse of markAgentJobRunning, guarded the same way,
// and deliberately NOT a status the surface renders as an ending. See src/agent-busy.ts.
export function deferAgentJob(id: number) {
  db.prepare(`UPDATE agent_jobs SET status='queued', phase='queued', started_at=NULL, error=NULL
              WHERE id=? AND status='running'`).run(id);
  return getAgentJob(id);
}

// User-requested Stop. A queued job just drops; a running job is flipped here AND
// its live subprocess aborted by the worker (which holds the AbortController).
// Returns the job, or null if it was already terminal.
export function cancelAgentJob(id: number) {
  const row = getAgentJob(id) as any;
  if (!row || !["queued", "running"].includes(row.status)) return null;
  db.prepare(`UPDATE agent_jobs SET status='canceled', phase='canceled', finished_at=datetime('now') WHERE id=?`).run(
    id
  );
  return getAgentJob(id);
}

// Retention: terminal job rows are pure telemetry once read — prune anything
// finished >30 days ago so agent_jobs never grows unbounded (mirrors the
// ai_cache 30-day discipline; the rows are ephemeral + regenerable). Run at boot
// (recoverAgentJobs) AND nightly (the scheduler's memory maintenance), so a process
// that stays up for months still keeps the table bounded. Returns the rows removed.
export function pruneFinishedAgentJobs(): number {
  return Number(
    db
      .prepare(
        `DELETE FROM agent_jobs WHERE status IN ('done','error','canceled')
            AND finished_at IS NOT NULL AND finished_at < datetime('now','-30 days')`
      )
      .run().changes
  );
}

// Crash recovery (boot): a 'running' job was interrupted mid-flight — its coachOp
// may have PARTIALLY persisted a draft, so re-running risks a duplicate; mark it
// 'error'. A 'queued' job never started → safe to re-enqueue. Returns the queued
// ids for the worker to re-drain. Mirrors recoverChatTurns.
//
// `resume` is the per-kind exception (src/agentJobs.ts interruptedJobResume): handed each
// interrupted job (its raw input and last meta), it returns the input to re-queue it with
// — the job stays the SAME row, so a client watching it simply sees it run again — or
// null to mark it interrupted as before. Resumed ids are part of `requeue`, not counted
// as interrupted.
export function recoverAgentJobs(
  resume?: (job: { id: number; kind: string; input: any; meta: any }) => any | null
): { requeue: number[]; interrupted: number; resumed: number[] } {
  pruneFinishedAgentJobs();
  const running = db
    .prepare(`SELECT id, kind, input_json, meta FROM agent_jobs WHERE status='running'`)
    .all() as any[];
  const resumed: number[] = [];
  for (const r of running) {
    let input: any = null;
    try {
      const parse = (v: any) => (v ? JSON.parse(v) : null);
      const next = resume?.({ id: r.id, kind: String(r.kind), input: parse(r.input_json), meta: parse(r.meta) });
      input = next && typeof next === "object" ? next : null;
    } catch {
      input = null;
    }
    if (input) {
      db.prepare(`UPDATE agent_jobs SET status='queued', phase='queued', started_at=NULL, error=NULL, input_json=?
                  WHERE id=? AND status='running'`).run(JSON.stringify(input), r.id);
      resumed.push(Number(r.id));
    } else failAgentJob(r.id, "interrupted by a restart");
  }
  const queued = db.prepare(`SELECT id FROM agent_jobs WHERE status='queued' ORDER BY id ASC`).all() as any[];
  return { requeue: queued.map((r) => r.id), interrupted: running.length - resumed.length, resumed };
}

// ---------- AI result cache (serve-stale-then-revalidate) ----------
// A stable fingerprint over an idempotent op's normalized inputs (+ a coarse
// context stamp) keyed to the parsed result it produced. sha1 like art.ts's
// cacheKey; key inputs are JSON-canonicalized so equal inputs always fingerprint
// the same. Regenerable — safe to drop.
export function fingerprint(parts: any): string {
  const canonical = (v: any): any => {
    if (v == null) return null;
    if (Array.isArray(v)) return v.map(canonical);
    if (typeof v === "object") {
      const out: any = {};
      for (const k of Object.keys(v).sort()) out[k] = canonical(v[k]);
      return out;
    }
    return v;
  };
  return crypto
    .createHash("sha1")
    .update(JSON.stringify(canonical(parts)))
    .digest("hex");
}

export interface AiCacheHit {
  result: any;
  chosen_agent: string | null;
  ref_table: string | null;
  ref_id: number | null;
  computed_at: string;
  stale: boolean; // true → still served, but a fresh compute should run in the background
}

export function getAiCache(kind: string, cacheKey: string): AiCacheHit | null {
  const row = db.prepare(`SELECT * FROM ai_cache WHERE kind = ? AND cache_key = ?`).get(kind, cacheKey) as any;
  if (!row) return null;
  let result: any = null;
  try {
    result = row.result_json ? JSON.parse(row.result_json) : null;
  } catch {
    result = null;
  }
  if (result == null) return null;
  // Stale boundary: stale_after is a UTC "now"-comparable stamp; past it the hit
  // is still served (instant) but flagged so the caller can revalidate.
  const staleRow = db
    .prepare(
      `SELECT (stale_after IS NOT NULL AND stale_after < datetime('now')) AS stale FROM ai_cache WHERE kind=? AND cache_key=?`
    )
    .get(kind, cacheKey) as any;
  return {
    result,
    chosen_agent: row.chosen_agent ?? null,
    ref_table: row.ref_table ?? null,
    ref_id: row.ref_id ?? null,
    computed_at: row.computed_at,
    stale: !!staleRow?.stale,
  };
}

/**
 * The newest cache row of `kind` that points at one persisted record, whatever its
 * cache_key. For ops whose key shape can drift (an input moved, or the key itself was
 * narrowed) while the result is still about the same record — the caller serves it as
 * stale and revalidates rather than falling back to nothing.
 */
export function getLatestAiCacheByRef(kind: string, refTable: string, refId: number | null | undefined): AiCacheHit | null {
  if (!kind || !refTable || refId == null || !Number.isFinite(Number(refId))) return null;
  const row = db
    .prepare(
      `SELECT cache_key FROM ai_cache WHERE kind = ? AND ref_table = ? AND ref_id = ?
        ORDER BY computed_at DESC, rowid DESC LIMIT 1`
    )
    .get(kind, refTable, Number(refId)) as any;
  return row?.cache_key ? getAiCache(kind, String(row.cache_key)) : null;
}

export function saveAiCache(
  kind: string,
  cacheKey: string,
  fields: {
    result: any;
    chosen_agent?: string | null;
    ref_table?: string | null;
    ref_id?: number | null;
    freshForMs?: number;
  }
): void {
  if (!kind || !cacheKey || fields.result == null) return;
  const freshForMs = Number.isFinite(fields.freshForMs as number) ? (fields.freshForMs as number) : 6 * 60 * 60 * 1000;
  const staleAfter = new Date(Date.now() + freshForMs).toISOString().slice(0, 19).replace("T", " ");
  db.prepare(
    `INSERT INTO ai_cache (kind, cache_key, ref_table, ref_id, result_json, chosen_agent, computed_at, stale_after)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'), ?)
     ON CONFLICT(kind, cache_key) DO UPDATE SET
       ref_table=excluded.ref_table, ref_id=excluded.ref_id, result_json=excluded.result_json,
       chosen_agent=excluded.chosen_agent, computed_at=excluded.computed_at, stale_after=excluded.stale_after`
  ).run(
    kind,
    cacheKey,
    fields.ref_table ?? null,
    fields.ref_id ?? null,
    JSON.stringify(fields.result),
    fields.chosen_agent ?? null,
    staleAfter
  );
  // Keep the cache bounded — old rows are never served past their staleness.
  try {
    // An exercise's newest explanation is its only copy of the cues, so it is kept
    // however old; only the rows it superseded age out.
    db.prepare(
      `DELETE FROM ai_cache WHERE computed_at < datetime('now','-30 days')
         AND NOT (kind = 'exercise_explanation' AND ref_id IS NOT NULL AND computed_at = (
           SELECT MAX(b.computed_at) FROM ai_cache b
            WHERE b.kind = 'exercise_explanation' AND b.ref_table IS ai_cache.ref_table AND b.ref_id = ai_cache.ref_id))`
    ).run();
  } catch { /* bounding the cache is housekeeping — never fail the write it rode in on */ }
}

// ---------- chat history (read-only browse + search over archived turns) ----------
// Each "fresh start" stamps the live turns with one shared session_id +
// archived_at. Group them into browsable sessions, newest first, each with a
// one-line preview. `archived_at` stays in the payload for older clients/MCP.
export function listArchivedSessions(limit = 50): ArchivedChatSession[] {
  const rows = db
    .prepare(`
    SELECT COALESCE(m.session_id, 'chat_' || MIN(m.id)) AS session_id,
           MAX(m.archived_at) AS archived_at,
           COUNT(*)          AS count,
           MIN(m.created_at) AS started_at,
           MAX(m.created_at) AS ended_at,
           (SELECT content FROM chat_messages p
             WHERE COALESCE(p.session_id, p.archived_at) = COALESCE(m.session_id, m.archived_at) AND p.role = 'user'
               AND p.content <> '' AND p.content <> '(photo)'
             ORDER BY p.id ASC LIMIT 1) AS preview
    FROM chat_messages m
    WHERE m.archived_at IS NOT NULL
    GROUP BY COALESCE(m.session_id, m.archived_at)
    ORDER BY archived_at DESC
    LIMIT ?`)
    .all(Math.min(200, Math.max(1, limit))) as any[];
  return rows.map((r) => ({
    session_id: r.session_id,
    archived_at: r.archived_at,
    count: r.count,
    started_at: r.started_at,
    ended_at: r.ended_at,
    preview: (r.preview ?? "").toString().replace(/\s+/g, " ").trim().slice(0, 120),
  }));
}

// One archived conversation, chronological, hydrated like the live list. Accepts
// the stable session_id first, with archived_at as a legacy fallback.
export function getArchivedConversation(sessionIdOrArchivedAt: string) {
  const key = String(sessionIdOrArchivedAt ?? "");
  const rows = db
    .prepare(
      `SELECT * FROM chat_messages
      WHERE archived_at IS NOT NULL
        AND (session_id = ? OR archived_at = ?)
      ORDER BY id ASC`
    )
    .all(key, key) as any[];
  return rows.map(hydrateChat);
}

// Keyword search across the whole history (live + archived). Each hit carries
// its session key (archived_at, or null for the live thread) and a short
// snippet centered on the match, so the UI can jump straight to the source.
export function searchChatMessages(q: string, limit = 40): ChatSearchHit[] {
  const query = (q ?? "").toString().trim();
  if (!query) return [];
  const like = "%" + query.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
  const rows = db
    .prepare(`
    SELECT * FROM chat_messages
    WHERE content LIKE ? ESCAPE '\\'
    ORDER BY id DESC LIMIT ?`)
    .all(like, Math.min(200, Math.max(1, limit))) as any[];
  const lower = query.toLowerCase();
  return rows.map((r) => {
    const m = hydrateChat(r);
    const content = (m.content ?? "").toString();
    const idx = content.toLowerCase().indexOf(lower);
    let snippet = content.replace(/\s+/g, " ").trim();
    if (idx > 60)
      snippet =
        "…" +
        content
          .slice(Math.max(0, idx - 40))
          .replace(/\s+/g, " ")
          .trim();
    return {
      id: m.id,
      role: m.role,
      created_at: m.created_at,
      session_id: m.session_id ?? null,
      archived_at: m.archived_at ?? null,
      snippet: snippet.slice(0, 160),
    };
  });
}
