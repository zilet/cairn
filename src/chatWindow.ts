// Two questions about a thread that never ends: which messages belong to the conversation
// going on NOW, and how much of the rest a prompt carries (chatHistoryWindow, below).
//
// Which are going on now: the live thread never ends, so
// "the message just before" can be days old: a "yes, do it" agrees to an offer made in
// this burst of talk, never to one from the day before yesterday.
//
// Measured between stored messages, never against the clock, so a replay of the same turn
// reads the same burst.
import { chatReceiptOnly, type ChatWindowRow } from "./repo/chat-lookup.js";
import { chatHistoryTimeLabel, parseDbTime } from "./repo/shared.js";

/** An idle gap longer than this ends the burst. */
const CHAT_BURST_GAP_MS = 3 * 60 * 60_000;

function within(earlier: unknown, later: unknown, gapMs: number): boolean | null {
  const from = parseDbTime(earlier)?.getTime();
  const to = parseDbTime(later)?.getTime();
  return from === undefined || to === undefined ? null : to - from <= gapMs;
}

/** Are two stamps one burst apart? Null when either cannot be read: the caller picks its safe side. */
export function withinChatBurst(earlier: unknown, later: unknown): boolean | null {
  return within(earlier, later, CHAT_BURST_GAP_MS);
}

/** How long the coach's own last message waits for its answer: over a night's sleep, not over a day. */
const OVERNIGHT_ANSWER_MS = 16 * 60 * 60_000;

/**
 * Of `rows` (oldest first, all from before `at`), the ones in the burst `at` belongs to:
 * back from `at` until the first idle gap. "Yes, do it" at seven in the morning answers
 * what the coach asked at ten last night, so the first hop alone may be that long, and
 * only when it lands on the coach's own message. An unreadable stamp ends the burst,
 * because what is read here can authorize a change.
 */
export function chatBurstBefore<T extends { role?: unknown; created_at?: unknown }>(
  rows: readonly T[],
  at: unknown
): T[] {
  const last = rows[rows.length - 1];
  if (!last || !within(last.created_at, at, last.role === "assistant" ? OVERNIGHT_ANSWER_MS : CHAT_BURST_GAP_MS))
    return [];
  let start = rows.length - 1;
  while (start > 0 && withinChatBurst(rows[start - 1].created_at, rows[start].created_at)) start--;
  return rows.slice(start);
}

// ---------- what the coach is shown of the conversation ----------
// The thread may stay open for years, so what travels is budgeted, never "the last N":
// this stretch of talk nearly whole, a little of what came just before it, and always the
// last few messages and the last real exchange, however old. What was only logged leaves
// first (its facts are in the logs) and everything left out can be looked up
// (`read_chat_history`). Consent is not decided here: an offer that is shown may still be
// too old to act on (chatBurstBefore).

/** The most characters the conversation takes in a coach prompt, its time labels included. */
export const CHAT_HISTORY_MAX_CHARS = 9_000;
/** How many stored messages the window is cut from. */
export const CHAT_HISTORY_SCAN_ROWS = 160;

const ALWAYS_MESSAGES = 4;
const NEWEST_REPLY_CHARS = 4_000;
const MESSAGE_CHARS = 2_000;
const ALWAYS_FULL_CHARS = 6_600;
const ALWAYS_FLOOR_CHARS = 450;
const BURST_CHARS = 6_000;
const BURST_LOGS = 6;
const BEFORE_MESSAGES = 8;
const BEFORE_MS = 36 * 60 * 60_000;
const BEFORE_REPLY_CHARS = 500;
const BEFORE_SAID_CHARS = 400;
/** The longest gap line, its line break included. */
const GAP_LINE_CHARS = 26;

export interface ChatLine {
  /** "user", "assistant", or "gap": the line that says how many messages were left out here. */
  role: string;
  content: string;
  at?: string;
}

/** The conversation as one turn's prompts carry it, by lane. */
export interface ChatHistory {
  /** Coach and deep lanes: the budgeted window. */
  coach: ChatLine[];
  /** The capture lane: the last few messages, whatever they are. */
  capture: ChatLine[];
  /** Earlier messages of this conversation exist and are not in `coach`. */
  older: boolean;
}

/** The start and the end of a long message, and how to read the rest. */
function clipMessage(text: string, max: number, id: number): string {
  if (text.length <= max) return text;
  const mark = ` [… cut here; the whole message is number ${id} …] `;
  const room = max - mark.length;
  const low = (at: number) => text.charCodeAt(at) >= 0xdc00 && text.charCodeAt(at) <= 0xdfff;
  let head = Math.ceil(room * 0.7);
  let tail = text.length - (room - head);
  if (low(head)) head--;
  if (low(tail)) tail++;
  return `${text.slice(0, head)}${mark}${text.slice(tail)}`;
}

/** Of `rows` (oldest first, all from before `at`), what the prompt carries. */
export function chatHistoryWindow(rows: readonly ChatWindowRow[], at: unknown): ChatHistory {
  const said = (row: ChatWindowRow) => `${row.content}${row.meta?.image ? " [photo attached]" : ""}`;
  const line = (row: ChatWindowRow, content: string): ChatLine => ({
    role: row.role,
    content,
    at: chatHistoryTimeLabel(row.created_at),
  });
  const capture = rows.slice(-6).map((row) => line(row, said(row)));

  const indexOf = new Map(rows.map((row, index) => [row.id, index]));
  const logged = new Set<number>();
  rows.forEach((row, index) => {
    if (row.role !== "assistant") return;
    const asked = row.reply_to === null ? index - 1 : indexOf.get(row.reply_to);
    const question = asked === undefined ? undefined : rows[asked];
    const user = question?.role === "user" ? question : undefined;
    if (!chatReceiptOnly(user?.content, row.content, row.meta)) return;
    logged.add(index);
    if (user) logged.add(asked as number);
  });

  const kept = new Map<number, string>();
  let used = 0;
  // How many messages are missing just before each kept one, the first excepted (`older` says those).
  const gapsBefore = (indexes: Iterable<number>): Map<number, number> => {
    const sorted = [...indexes].sort((a, b) => a - b);
    return new Map(
      sorted.map((index, i): [number, number] => [index, i ? index - sorted[i - 1] - 1 : 0]).filter(([, n]) => n > 0)
    );
  };
  const keep = (index: number, max: number, within: number): boolean => {
    if (kept.has(index)) return true;
    const row = rows[index];
    const text = clipMessage(said(row), max, row.id);
    // The time label, the speaker and the line break around it.
    const cost = text.length + 34;
    if (used + cost + GAP_LINE_CHARS * gapsBefore([...kept.keys(), index]).size > within) return false;
    kept.set(index, text);
    used += cost;
    return true;
  };

  const last = rows.length - 1;
  const talk = rows.map((_, index) => index).filter((index) => !logged.has(index));
  const newestReply = talk.filter((index) => rows[index].role === "assistant").at(-1);
  const always = [...rows.keys()].slice(-ALWAYS_MESSAGES).reverse();
  for (const index of [...always, ...talk.slice(-2).reverse()])
    if (!keep(index, index === newestReply ? NEWEST_REPLY_CHARS : MESSAGE_CHARS, ALWAYS_FULL_CHARS))
      keep(index, ALWAYS_FLOOR_CHARS, CHAT_HISTORY_MAX_CHARS);

  let start = rows.length;
  while (start > 0 && withinChatBurst(rows[start - 1].created_at, start > last ? at : rows[start].created_at)) start--;

  // Newest first, and never past a message that did not fit: no holes in the talk.
  const burstTalk = talk.filter((index) => index >= start).reverse();
  const whole = burstTalk.every((index) => keep(index, MESSAGE_CHARS, BURST_CHARS));
  const oldestTalk = burstTalk.filter((index) => kept.has(index)).at(-1) ?? -1;
  for (const index of [...logged]
    .filter((i) => i >= start && i > oldestTalk)
    .sort((a, b) => b - a)
    .slice(0, BURST_LOGS))
    keep(index, MESSAGE_CHARS, BURST_CHARS);
  if (whole)
    talk
      .filter((index) => index < start && within(rows[index].created_at, at, BEFORE_MS))
      .slice(-BEFORE_MESSAGES)
      .reverse()
      .every((index) =>
        keep(index, rows[index].role === "assistant" ? BEFORE_REPLY_CHARS : BEFORE_SAID_CHARS, CHAT_HISTORY_MAX_CHARS)
      );

  const gaps = gapsBefore(kept.keys());
  return {
    coach: [...kept.keys()]
      .sort((a, b) => a - b)
      .flatMap((index) => {
        const missing = gaps.get(index);
        const shown = line(rows[index], kept.get(index) as string);
        return missing
          ? [{ role: "gap", content: `[${missing} message${missing === 1 ? "" : "s"} not shown]` }, shown]
          : [shown];
      }),
    capture,
    older: kept.size < rows.length,
  };
}
