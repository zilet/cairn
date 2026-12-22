// A FOOD ENTRY THE ATHLETE TOOK OFF THE LOG IN CHAT, and the way back.
//
// The row leaves `food_notes` for real, so no total, average or prompt can still count it.
// What it held is kept as the rollback snapshot of an observe-tier `food_log_edit`
// decision: the same record, receipt and Undo every other chat change uses. Undo writes
// the row back under its own id with every column as it was.
import { UNDO_UNAVAILABLE, UndoRefusal } from "../brain/undo-refusal.js";
import { concreteFoodWords } from "../../chatRouting.js";
import { statedMealSlot } from "../../foodCapture.js";
import { dateWords } from "../../repo/display-words.js";
import { recordDecision, saveBrainRollback } from "../../repo/brain-decisions.js";
import {
  deleteFoodNote,
  foodNoteSnapshot,
  getFoodNote,
  listFoodNotesOn,
  restoreFoodNote,
  type FoodNoteSnapshot,
} from "../../repo/nutrition.js";
import { addDaysISO, localDateISO } from "../../repo/shared.js";
import { withSqliteSavepoint } from "../../repo/sqlite-savepoint.js";

interface FoodRemovalRollback {
  version: 1;
  row: FoodNoteSnapshot;
}

const label = (note: any): string =>
  String(note?.parsed?.summary || note?.raw_output || note?.meal || "that food")
    // A note not estimated yet is still their sentence: "ate a ripe pear just now" → "ripe pear".
    .replace(/^\s*(?:i\s+)?(?:just\s+)?(?:had|ate|drank|having|eating)\s+/i, "")
    .replace(/^\s*(?:an?|some|the)\s+/i, "")
    .replace(/\s+(?:just\s+now|(?:for|at)\s+(?:breakfast|lunch|dinner|a\s+snack))\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);

const logWords = (date: string, today: string): string =>
  date === today ? "today's log" : date === addDaysISO(today, -1) ? "yesterday's log" : `the log for ${dateWords(date, today)}`;

/** Take one entry off the log, with its Undo. Throws, and removes nothing, when no Undo can be kept. */
export function removeFoodEntry(id: number, words?: unknown, today: string = localDateISO()) {
  const note = getFoodNote(id) as any;
  const row = foodNoteSnapshot(id);
  if (!note || !row) return null;
  const date = String(note.date ?? today);
  const title = `Removed ${label(note)} from ${logWords(date, today)}`;
  const now = new Date().toISOString();
  return withSqliteSavepoint(`remove_food_${Math.trunc(id)}`, () => {
    const { decision } = recordDecision({
      effective_date: today,
      kind: "food_log_edit",
      domain: "nutrition",
      summary: title,
      rationale: "Your ask, recorded as said. Undo puts the entry back as it was.",
      source: "chat",
      source_ref_type: null,
      source_ref_key: null,
      status: "applied",
      autonomy_tier: "observe",
      risk_class: "low",
      reversible: true,
      input_fingerprint: null,
      context: {
        stated_by_athlete: true,
        stated_kind: "food_removal",
        words: String(words ?? "").replace(/\s+/g, " ").trim().slice(0, 240) || null,
      },
      // `removed_at` keeps a second removal of the same entry its own decision, with its own Undo.
      action: { kind: "food_removal", title, food_note_id: id, date, removed_at: now },
      specialist: null,
      applied_at: now,
      reverted_at: null,
      superseded_by: null,
      evaluator_version: null,
    });
    const rollback: FoodRemovalRollback = { version: 1, row };
    if (!decision.id || !saveBrainRollback(decision.id, "food_note", rollback)) throw new Error("no undo could be kept");
    deleteFoodNote(id);
    return { id, date, meal: note.meal ?? null, removed: true as const, decision_id: decision.id };
  });
}

/** Undo: the entry back as it was. Called inside the autonomy service's revert savepoint. */
export function revertFoodRemoval(payload: unknown): void {
  const row = (payload as FoodRemovalRollback | null)?.row;
  if (!row || !restoreFoodNote(row)) throw new UndoRefusal(UNDO_UNAVAILABLE);
}

const OTHER_DAY =
  /\b(?:yesterday|last\s+night|(?:\w+\s+)?days?\s+ago|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d{4}-\d{2}-\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2})\b/i;
const ALL_OF_THEM = /\b(?:both|all|every(?:thing)?|each)\b/i;
const ONE_OF_A_PAIR = /\b(?:duplicate\w*|twice|double|second|extra|one\s+of)\b/i;
const FILLER = new Set(
  "delete remove erase scrap undo drop take off out the that this my your from log logged please entry food meal today yesterday last night for and with was had never ate one breakfast lunch dinner snack".split(" ")
);

const singular = (word: string) => word.toLowerCase().replace(/ies$/, "").replace(/s$/, "");
const textOf = (note: any) =>
  [note.parsed?.summary, note.raw_output, ...(note.parsed?.ingredients ?? []).map((row: any) => row?.item)]
    .join(" ")
    .toLowerCase();

const POSITION = /\b(?:first|second|third|last|latest|newest|oldest|earlier|later|other)\b/i;
const wordsOf = (text: string) =>
  (text.toLowerCase().match(/\d{1,2}:\d{2}|[a-z]{3,}/g) ?? []).filter((word) => !FILLER.has(word));

/**
 * The entries these words fit, when they fit more than one and nothing in them says which:
 * the chosen note is then a guess, and the coach asks. Null when the words are clear.
 * `question` is the coach's own "which one?" these words answer: only entries it named count.
 * PURE read.
 */
export function ambiguousFoodRemoval(
  noteId: number,
  words: unknown,
  question: string | null = null,
  today: string = localDateISO()
): any[] | null {
  const note = getFoodNote(noteId) as any;
  const text = String(words ?? "");
  const foods = concreteFoodWords(text).map(singular);
  const slot = statedMealSlot(text) ?? /\b(breakfast|lunch|dinner|snack)s?\b/i.exec(text)?.[1]?.toLowerCase() ?? null;
  if (!note || ALL_OF_THEM.test(text) || (!foods.length && !slot && !question)) return null;
  const date = String(note.date ?? today);
  const days = date === today || OTHER_DAY.test(text) ? [date] : [today, date];
  let fits = days
    .flatMap((day) => listFoodNotesOn(day) as any[])
    .filter((entry) => foods.every((food) => textOf(entry).includes(food)));
  if (question) {
    const named = fits.filter((entry) => wordsOf(label(entry)).some((word) => question.toLowerCase().includes(word)));
    if (named.length) fits = named;
  }
  if (slot) fits = fits.filter((entry) => String(entry.meal ?? "").toLowerCase() === slot);
  if (!fits.some((entry) => entry.id === note.id)) return fits.length ? [note, ...fits] : null;
  // Any other word of theirs that only some of them carry ("the chicken soup", "the 13:00 one").
  for (const word of wordsOf(text)) {
    const only = fits.filter((entry) => `${textOf(entry)} ${entry.eaten_at ?? ""}`.includes(singular(word)));
    if (only.length) fits = only;
  }
  if (fits.length < 2) return fits.length && fits[0].id !== note.id ? [note, ...fits] : null;
  // "The second one" answers a question whose order the model wrote.
  if (question && POSITION.test(text)) return null;
  // Two of the same thing: "I logged it twice" means either one.
  const same = new Set(fits.map((entry) => `${entry.date}|${entry.meal}|${textOf(entry)}`));
  return same.size === 1 && ONE_OF_A_PAIR.test(text) ? null : fits;
}

/** "Which one should I take off: Chicken wrap (lunch) or Chicken soup (dinner)?" */
export function whichFoodQuestion(entries: readonly any[], today: string = localDateISO()): string {
  const names = entries.slice(0, 4).map((entry) => {
    const when = [entry.meal, entry.eaten_at || null, entry.date !== today ? dateWords(entry.date, today) : null];
    return `${label(entry)} (${when.filter(Boolean).join(", ")})`;
  });
  return `Which one should I take off: ${names.slice(0, -1).join(", ")} or ${names.at(-1)}?`;
}
