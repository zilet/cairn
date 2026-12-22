// Which messages belong to the conversation going on NOW. The live thread never ends, so
// "the message just before" can be days old: a "yes, do it" agrees to an offer made in
// this burst of talk, never to one from the day before yesterday.
//
// Measured between stored messages, never against the clock, so a replay of the same turn
// reads the same burst.
import { parseDbTime } from "./repo/shared.js";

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
