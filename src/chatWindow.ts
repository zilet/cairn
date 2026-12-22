// Which messages belong to the conversation going on NOW. The live thread never ends, so
// "the message just before" can be days old: a "yes, do it" agrees to an offer made in
// this burst of talk, never to one from the day before yesterday.
//
// Measured between stored messages, never against the clock, so a replay of the same turn
// reads the same burst.
import { parseDbTime } from "./repo/shared.js";

/** An idle gap longer than this ends the burst. */
const CHAT_BURST_GAP_MS = 3 * 60 * 60_000;

/** Are two stamps one burst apart? Null when either cannot be read: the caller picks its safe side. */
export function withinChatBurst(earlier: unknown, later: unknown): boolean | null {
  const from = parseDbTime(earlier)?.getTime();
  const to = parseDbTime(later)?.getTime();
  return from === undefined || to === undefined ? null : to - from <= CHAT_BURST_GAP_MS;
}

/**
 * Of `rows` (oldest first, all from before `at`), the ones in the burst `at` belongs to:
 * back from `at` until the first idle gap. An unreadable stamp ends it, because what is
 * read here can authorize a change.
 */
export function chatBurstBefore<T extends { created_at?: unknown }>(rows: readonly T[], at: unknown): T[] {
  let next = at;
  let start = rows.length;
  while (start > 0 && withinChatBurst(rows[start - 1].created_at, next)) {
    start--;
    next = rows[start].created_at;
  }
  return rows.slice(start);
}
