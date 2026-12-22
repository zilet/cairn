// A no to a riskier rung said in chat, remembered the way a no on the question is: for the
// block it was said in, or NO_BLOCK_RUNG_DAYS without one. One app_state row, no table.
import { getAppState, setAppState } from "./app-state.js";
import { getActiveBlock } from "./program-blocks.js";
import { addDaysISO, localDateISO } from "./shared.js";

/** With no block running, how long a "no" to a rung stands. */
export const NO_BLOCK_RUNG_DAYS = 42;
const KEY = "rung_refusals";

interface Refusal {
  on: string;
  block_id: number | null;
}

function stored(): Record<string, Refusal> {
  try {
    const parsed = JSON.parse(getAppState(KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** The rungs a chat no still stands for on a date. */
export function refusedRungs(asOf: string = localDateISO()): Set<string> {
  const entries = Object.entries(stored());
  if (!entries.length) return new Set();
  const block = getActiveBlock()?.id ?? null;
  const from = addDaysISO(asOf, -NO_BLOCK_RUNG_DAYS) ?? asOf;
  return new Set(
    entries
      .filter(([, r]) => (block != null && r?.block_id != null ? r.block_id === block : String(r?.on ?? "") >= from))
      .map(([name]) => name)
  );
}

/** Remember these as refused, and forget any no to what they have since asked for. */
export function saveRungAnswers(
  answers: { refused: Iterable<string>; asked: Iterable<string> },
  date: string = localDateISO()
): void {
  const rows = stored();
  const before = JSON.stringify(rows);
  for (const name of answers.refused) rows[name] = { on: date, block_id: getActiveBlock()?.id ?? null };
  for (const name of answers.asked) delete rows[name];
  if (JSON.stringify(rows) !== before) setAppState(KEY, JSON.stringify(rows));
}
