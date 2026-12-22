// What the chat itself reads back of its own past: the rows the prompt's history window is
// cut from (src/chatWindow.ts), and the lookup behind the coach's `read_chat_history`.
//
// The lookup answers in EXCHANGES, what the person said with what the coach answered, over
// the live conversation and the archived ones, by words, by local dates or around one
// message. It reads chat text only: no image path, no stored meta. A plain scan, not an
// index: years of talk are a few megabytes, and words fold the same way for every script.
import { db } from "../db.js";
import { addDaysISO } from "../lib/dates.js";
import { activeTimeZone } from "../tz.js";
import { recordedClientTimeZone } from "./client-tz.js";
import { localDayStartStamp, stampLocalDay } from "./shared.js";

export interface ChatWindowRow {
  id: number;
  role: string;
  content: string;
  created_at: string;
  /** Parsed `meta`, or null. */
  meta: any;
  /** The message this assistant row answered, when its turn is on file. */
  reply_to: number | null;
}

function parseMeta(value: unknown): any {
  if (typeof value !== "string" || !value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** The live conversation before a message, oldest first, without the screen's hydration. */
export function listChatWindowRows(beforeId: number, limit: number): ChatWindowRow[] {
  const rows = db
    .prepare(
      `SELECT id, role, content, created_at, meta FROM chat_messages
        WHERE archived_at IS NULL AND id < ? ORDER BY id DESC LIMIT ?`
    )
    .all(beforeId, limit) as any[];
  // Turns are stored in the order of their messages, so the newest ones cover these rows.
  const turns = db
    .prepare(`SELECT assistant_message_id AS answer, user_message_id AS said FROM chat_turns ORDER BY id DESC LIMIT ?`)
    .all(limit) as Array<{ answer: number | null; said: number | null }>;
  const saidBy = new Map(turns.map((turn) => [turn.answer, turn.said]));
  return rows.reverse().map((row) => ({ ...row, meta: parseMeta(row.meta), reply_to: saidBy.get(row.id) ?? null }));
}

/**
 * An exchange that only filed something: the quick capture lane saved it and neither side
 * asked anything. What it says is in the logs, so it is the first thing talk makes room over.
 */
export function chatReceiptOnly(said: string | null | undefined, answered: string, meta: any): boolean {
  if (meta?.instant_capture !== true && meta?.routing?.lane !== "capture") return false;
  const landed = Array.isArray(meta?.applied) && meta.applied.some((entry: any) => entry && !entry.error);
  return landed && !/[?？؟]/.test(`${said ?? ""}${answered}`);
}

// ---------- words ----------
// One fold for the question and the message: lower case, no accents. Dashes and curly quotes
// need none, so most of what is stored takes the quick path.
const ACCENTED = /[\u00aa-\u1fff\u2c00-\uffff]/;
function fold(text: string): string {
  return (ACCENTED.test(text) ? text.normalize("NFKD").replace(/\p{M}+/gu, "") : text).toLowerCase();
}

const COMMON_WORDS = new Set(
  "a about after again ago all also am an and any are as ask asked at back be because been before but by can could day days did discuss discussed do does earlier for from get got had has have he her him his how i if in is it its last me mention mentioned month months my of on one or our over remember remind said same say saying she should so some something talk talked tell than that the their them then there they thing things this time to told too us was we week weeks were what when where which who why will with would you your".split(
    " "
  )
);
const MAX_WORDS = 10;
// Scripts written without spaces: a word can start anywhere in the line.
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** The words a question turns on, folded. */
export function chatLookupWords(query: string | null): string[] {
  const all = [...new Set(fold(query ?? "").match(/[\p{L}\p{N}]+/gu) ?? [])];
  const telling = all.filter((word) => !COMMON_WORDS.has(word));
  return (telling.length ? telling : all).slice(0, MAX_WORDS);
}

interface Needle {
  text: string;
  /** Only where a word begins (every script that puts spaces between them). */
  begins: boolean;
  /** Only as a whole word. */
  whole: boolean;
}

function needle(word: string): Needle {
  if (UNSPACED.test(word)) return { text: word, begins: false, whole: false };
  // "knees" finds "knee", and every word finds its longer forms; a very short one or a number only itself.
  const stem = word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
  return { text: stem, begins: true, whole: word.length < 3 || /^\p{N}+$/u.test(word) };
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
function holds(folded: string, { text, begins, whole }: Needle): boolean {
  for (let at = folded.indexOf(text); at >= 0; at = folded.indexOf(text, at + 1))
    if (
      !(begins && WORD_CHAR.test(folded.charAt(at - 1))) &&
      !(whole && WORD_CHAR.test(folded.charAt(at + text.length)))
    )
      return true;
  return false;
}

function wordsFound(folded: string, needles: Needle[]): number {
  let mask = 0;
  for (let i = 0; i < needles.length; i++) if (holds(folded, needles[i])) mask |= 1 << i;
  return mask;
}

function bits(mask: number): number {
  let n = 0;
  for (let rest = mask; rest; rest &= rest - 1) n++;
  return n;
}

// ---------- cutting ----------
/** Move a cut off the middle of a two-unit character. */
function safeCut(text: string, at: number): number {
  const code = text.charCodeAt(at);
  return at > 0 && code >= 0xdc00 && code <= 0xdfff ? at - 1 : at;
}

/** At most `max` characters of `text`, around the first of `needles` when there is one. */
function passage(text: string, needles: Needle[], max: number): string {
  if (text.length <= max) return text;
  let at = 0;
  if (needles.length)
    for (const token of text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
      if (!wordsFound(fold(token[0]), needles)) continue;
      at = token.index;
      break;
    }
  const from = safeCut(text, Math.max(0, Math.min(at - Math.floor(max / 3), text.length - max)));
  const to = safeCut(text, Math.min(text.length, from + max));
  return `${from > 0 ? "… " : ""}${text.slice(from, to).trim()}${to < text.length ? " …" : ""}`;
}

// ---------- exchanges ----------
interface Row {
  id: number;
  role: string;
  created_at: string;
  mask: number;
}
interface Exchange {
  said: Row | null;
  answered: Row | null;
}

const first = (exchange: Exchange): Row => (exchange.said ?? exchange.answered) as Row;

/** Pair each answer with what it answered: its turn when on file, else the message just before it. */
function pair(rows: Row[]): Exchange[] {
  const turns = new Map(
    (
      db
        .prepare(
          `SELECT assistant_message_id AS answer, MAX(user_message_id) AS said FROM chat_turns
            WHERE assistant_message_id >= ? AND user_message_id IS NOT NULL GROUP BY assistant_message_id`
        )
        .all(rows[0]?.id ?? 0) as Array<{ answer: number; said: number }>
    ).map((turn) => [turn.answer, turn.said])
  );
  const out: Exchange[] = [];
  const bySaid = new Map<number, Exchange>();
  for (const row of rows) {
    if (row.role === "user") {
      const exchange = { said: row, answered: null };
      bySaid.set(row.id, exchange);
      out.push(exchange);
      continue;
    }
    const turn = turns.get(row.id);
    const open = turn === undefined ? out.at(-1) : bySaid.get(turn);
    if (open?.said && !open.answered) open.answered = row;
    else out.push({ said: null, answered: row });
  }
  return out;
}

export interface ChatLookupArgs {
  query: string | null;
  from_date: string | null;
  to_date: string | null;
  around_message_id: number | null;
  limit: number;
}

/** Messages read at a time, so a long record is never all in memory. */
const SCAN_PAGE = 2_000;
const PASSAGE = 700;
const OPENED_PASSAGE = 6_000;
/** The longest text a lookup returns: an opened passage and its marks. */
export const CHAT_LOOKUP_TEXT_CHARS = OPENED_PASSAGE + 40;
/** Room for the result's wrapper inside the read's own response cap. */
export const CHAT_LOOKUP_BYTES = 11_500;

const THEN_NOT_NOW =
  "This is what was said then. Targets, loads, plans, pain and lab values may have changed since: DATA and the other reads hold what is true now.";

const dayName = (iso: string): string | null => {
  const at = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(at.getTime()) ? null : at.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
};

function render(exchange: Exchange, needles: Needle[], max: number, opened?: { id: number; max: number }) {
  const load = db.prepare(
    `SELECT content, archived_at, CASE WHEN json_valid(meta) THEN json_extract(meta, '$.image') END AS image FROM chat_messages WHERE id = ?`
  );
  const text = (row: Row | null): string | null => {
    if (!row) return null;
    const stored = load.get(row.id) as any;
    const words = passage(String(stored?.content ?? ""), needles, opened?.id === row.id ? opened.max : max);
    return stored?.image ? `${words} [photo attached]` : words;
  };
  const start = first(exchange);
  return {
    message_id: start.id,
    said_at: start.created_at,
    // Said, not left to be worked out: a bare date came back in a reply as the wrong day.
    weekday: dayName(stampLocalDay(start.created_at)),
    conversation: (load.get(start.id) as any)?.archived_at ? "an earlier one" : "this one",
    athlete: text(exchange.said),
    coach: text(exchange.answered),
  };
}

const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

/** Look something up in this person's own chat. Only what was written before `beforeId` exists for it. */
export function lookUpChat(
  args: ChatLookupArgs,
  beforeId: number
): { data: Record<string, unknown>; exchanges: unknown[]; truncated: boolean } {
  const words = chatLookupWords(args.query);
  const needles = words.map(needle);
  return args.around_message_id
    ? openMessage(args.around_message_id, needles, beforeId)
    : search(args, words, needles, beforeId);
}

function openMessage(id: number, needles: Needle[], beforeId: number) {
  const side = (compare: string, order: string) =>
    db
      .prepare(
        `SELECT id, role, created_at, 0 AS mask FROM chat_messages WHERE id ${compare} ? AND id < ? ORDER BY id ${order} LIMIT 9`
      )
      .all(id, beforeId) as unknown as Row[];
  const all = pair([...side("<=", "DESC").reverse(), ...side(">", "ASC")]);
  const at = all.findIndex((exchange) => exchange.said?.id === id || exchange.answered?.id === id);
  if (at < 0)
    return {
      data: { found: false, note: "There is no such message in the chat. Do not guess what it said.", exchanges: [] },
      exchanges: [],
      truncated: false,
    };
  const near = all.slice(Math.max(0, at - 1), at + 2);
  let open = OPENED_PASSAGE;
  let exchanges = near.map((exchange) => render(exchange, needles, PASSAGE, { id, max: open }));
  while (bytesOf(exchanges) > CHAT_LOOKUP_BYTES && open > PASSAGE) {
    open = Math.floor(open / 2);
    exchanges = near.map((exchange) => render(exchange, needles, Math.min(PASSAGE, open), { id, max: open }));
  }
  return { data: { found: true, note: THEN_NOT_NOW, exchanges }, exchanges, truncated: false };
}

function search(args: ChatLookupArgs, words: string[], needles: Needle[], beforeId: number) {
  const tz = activeTimeZone() ?? recordedClientTimeZone();
  const from = args.from_date ? localDayStartStamp(args.from_date, tz) : "";
  const until = args.to_date ? localDayStartStamp(addDaysISO(args.to_date, 1) as string, tz) : "9999";
  // A day's slack on both sides, so an exchange that crosses midnight keeps both halves; the
  // exchange belongs to the day it began.
  const rows: Row[] = [];
  const page = db.prepare(
    `SELECT id, role, created_at, ${needles.length ? "content" : "'' AS content"} FROM chat_messages
      WHERE id > ? AND id < ? AND created_at >= ? AND created_at < ? ORDER BY id LIMIT ${SCAN_PAGE}`
  );
  const since = args.from_date ? localDayStartStamp(addDaysISO(args.from_date, -1) as string, tz) : "";
  const to = args.to_date ? localDayStartStamp(addDaysISO(args.to_date, 2) as string, tz) : "9999";
  for (let after = 0, full = true; full; ) {
    const some = page.all(after, beforeId, since, to) as any[];
    for (const row of some)
      rows.push({
        id: row.id,
        role: row.role,
        created_at: row.created_at,
        mask: needles.length ? wordsFound(fold(String(row.content ?? "")), needles) : 0,
      });
    full = some.length === SCAN_PAGE;
    after = Number(some.at(-1)?.id);
  }
  const inRange = pair(rows)
    .filter((exchange) => first(exchange).created_at >= from && first(exchange).created_at < until)
    .reverse();
  const asked = args.query !== null;
  const mask = (exchange: Exchange) => (exchange.said?.mask ?? 0) | (exchange.answered?.mask ?? 0);
  let hits = inRange;
  let logsLeftOut = 0;
  if (asked) {
    const best = inRange.reduce((most, exchange) => Math.max(most, bits(mask(exchange))), 0);
    const enough = Math.max(1, Math.ceil(best / 2));
    // Most of the words first, then the newest (the sort is stable over newest-first).
    hits = inRange.filter((e) => bits(mask(e)) >= enough).sort((a, b) => bits(mask(b)) - bits(mask(a)));
  }
  const picked: Exchange[] = [];
  const meta = db.prepare(`SELECT content, meta FROM chat_messages WHERE id = ?`);
  let looked = 0;
  for (const exchange of hits) {
    if (picked.length >= args.limit) break;
    looked++;
    // A day read by date is for what was talked about: what was only logged is in the logs.
    if (!asked && exchange.answered) {
      const answer = meta.get(exchange.answered.id) as any;
      const said = exchange.said ? (meta.get(exchange.said.id) as any)?.content : null;
      if (chatReceiptOnly(said, String(answer?.content ?? ""), parseMeta(answer?.meta))) {
        logsLeftOut++;
        continue;
      }
    }
    picked.push(exchange);
  }
  let left = hits.length - looked;
  const exchanges = picked.map((exchange) => ({
    ...render(exchange, needles, PASSAGE),
    ...(words.length > 1 && asked ? { words_found: words.filter((_, i) => mask(exchange) & (1 << i)) } : {}),
  }));
  while (exchanges.length > 1 && bytesOf(exchanges) > CHAT_LOOKUP_BYTES) {
    exchanges.pop();
    left++;
  }
  const looksFor = {
    ...(asked ? { words } : {}),
    ...(args.from_date ? { from_date: args.from_date } : {}),
    ...(args.to_date ? { to_date: args.to_date } : {}),
  };
  if (!exchanges.length) {
    const oldest = db.prepare(`SELECT MIN(created_at) AS at FROM chat_messages WHERE id < ?`).get(beforeId) as any;
    return {
      data: {
        found: false,
        looked_for: looksFor,
        chat_begins: oldest?.at ? stampLocalDay(oldest.at, tz) : null,
        ...(logsLeftOut ? { only_logging: logsLeftOut } : {}),
        note: "Nothing in the chat matches. Try other words once if they may have said it differently; otherwise say plainly that you find nothing about it. Never guess what was said.",
        exchanges,
      },
      exchanges,
      truncated: false,
    };
  }
  return {
    data: {
      found: true,
      looked_for: looksFor,
      note: THEN_NOT_NOW,
      ...(left > 0 ? { more_not_shown: left } : {}),
      ...(logsLeftOut ? { only_logging: logsLeftOut } : {}),
      exchanges,
    },
    exchanges,
    truncated: left > 0,
  };
}
