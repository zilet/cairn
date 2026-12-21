// WHOSE PROTEIN NUMBER IS IT — read off the target history, for the PROTEIN value alone.
//
// A target row says who wrote the ROW. A person who only asked for new calories still writes
// a "user" row, and the protein Cairn advised earlier rides along in it. So the protein is
// judged by itself:
//   - clinician: a clinician gave it;
//   - stated: the person's own words name a protein number, or they typed one in;
//   - advised: it came from Cairn (formula, check-in, proposal, a suggestion they agreed to),
//     or was carried through a calorie edit. It follows the recommendation as that improves;
//   - unclear: advised when the same number appears earlier in a Cairn row, else stated.
// Pure: rows in, answer out. Rows written before the origin is recorded are all this is for.
import { finite } from "../lib/numbers.js";

export type ProteinOrigin = "clinician" | "stated" | "advised";

export interface ProteinTargetRow {
  id?: number | null;
  /** effective_date, YYYY-MM-DD. */
  date: string;
  source: string | null;
  note: string | null;
  protein_g: number | null;
}

export interface ProteinOriginRead {
  origin: ProteinOrigin;
  /** The number the origin speaks for: their own figure even where a floor stored another. */
  protein_g: number;
  /** The date that decided it. */
  since: string;
  why: "clinician" | "own_words" | "typed_in" | "agreed" | "cairn" | "carried_forward" | "unclear";
}

const PERSON_SOURCES = new Set(["user", "manual", "direct", "chat"]);
const CLINICIAN_SOURCES = new Set(["clinician", "doctor", "dietitian"]);
/** An undo puts an earlier number back; that number keeps the origin it had. */
const RESTORE_SOURCES = new Set(["undo"]);

const NOT_PROTEIN = "(?!\\s*(?:g|grams?)?\\s*(?:of\\s+)?(?:carb|fat|fib|kcal|cal))";
const WHOLE = "(?<![\\d.,])(\\d{2,3})(?![\\d]|[.,]\\d)";
const PROTEIN_NUMBERS = [
  // "160 g of protein", "160 protein"
  new RegExp(`${WHOLE}\\s*(?:g|grams?)?\\s*(?:of\\s+|a day of\\s+)?protein\\b`, "gi"),
  // "protein at 160", "protein to 160 g"
  new RegExp(`\\bprotein\\b[^\\d.;]{0,25}${WHOLE}${NOT_PROTEIN}`, "gi"),
];
// "set 160 g" with no nutrient named; used only to recognise the number that was stored.
const BARE_GRAMS = new RegExp(`${WHOLE}\\s*(?:g|grams?)\\b(?!\\s*(?:of\\s+)?(?:carb|fat|fib))`, "gi");
// Agreeing to Cairn's figure, even when the figure is repeated.
const AGREED =
  /\b(?:as|like|what|way|number|one|figure)\s+(?:you|cairn|the coach)\s+(?:suggest|recommend|advis|said|propos)|\b(?:your|cairn'?s|the coach'?s|the)\s+(?:suggest|recommend|advice|advis|propos)|\brecommended\b|\b(?:consult|check-?in)\b[^.]{0,30}\bcairn\b/i;
const REFUSED =
  /\b(?:not|don'?t|instead of|rather than|ignore|but)\b[^.]{0,40}\b(?:suggest|recommend|advi[cs]|propos)/i;

/** They are setting a number, not reporting one. */
const SETS = /\b(?:set|make|put|change|lower|drop|raise|keep|want|target|goal)\b/i;

/** The words the person actually wrote: the quoted part of a chat note, else the whole note. */
function ownWords(note: string | null): string {
  const text = String(note ?? "");
  const quoted = /^Set in chat:\s*"([\s\S]*?)"(?:\s+Basis:|\s*$)/.exec(text);
  return (quoted ? quoted[1] : text).replace(/\s*Basis: [\s\S]*$/, "");
}

const numbersIn = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => Number(m[1]));

/** The protein number this text names, preferring the stored one when several appear. */
export function namedProtein(text: string, stored_g: number | null = null): number | null {
  const named = PROTEIN_NUMBERS.flatMap((re) => numbersIn(text, re)).filter((n) => n >= 30 && n <= 400);
  if (stored_g != null && (named.includes(stored_g) || numbersIn(text, BARE_GRAMS).includes(stored_g))) return stored_g;
  return named[0] ?? null;
}

/** Whose number the protein in force is, or null when no row carries one. */
export function proteinOrigin(history: readonly ProteinTargetRow[]): ProteinOriginRead | null {
  const rows = history
    .map((row, i) => ({ ...row, i, protein: finite(row.protein_g), source: String(row.source ?? "").toLowerCase() }))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.id ?? a.i) - (b.id ?? b.i));
  // A row with no protein says nothing about protein; the newest one that has it is in force.
  const withProtein = rows.filter((r) => r.protein != null && r.protein > 0);
  return readFrom(withProtein, withProtein.length - 1);
}

type Row = ProteinTargetRow & { protein: number | null; source: string };

function readFrom(rows: readonly Row[], last: number): ProteinOriginRead | null {
  const current = rows[last];
  if (!current || current.protein == null) return null;
  const grams = current.protein;
  const read = (origin: ProteinOrigin, why: ProteinOriginRead["why"], since: string, protein_g = grams) => ({
    origin,
    protein_g,
    since,
    why,
  });

  // Back through every row that carried this same number, to the one that brought it in. The
  // newest row with the person's own word on protein decides.
  let first = last;
  while (first > 0 && rows[first - 1].protein === grams) first--;
  for (let i = last; i >= first; i--) {
    const row = rows[i];
    if (CLINICIAN_SOURCES.has(row.source)) return read("clinician", "clinician", row.date);
    if (!PERSON_SOURCES.has(row.source)) continue;
    const words = ownWords(row.note);
    const named = namedProtein(words, grams);
    if (named == null) continue;
    // Another figure in their words counts only where a floor raised it into the stored one.
    // Anywhere else it is talk ("I had 120 g of protein yesterday").
    if (named !== grams && !(i === first && named < grams && SETS.test(words))) continue;
    if (AGREED.test(words) && !REFUSED.test(words)) return read("advised", "agreed", row.date);
    return read("stated", "own_words", row.date, named);
  }

  const start = rows[first];
  if (RESTORE_SOURCES.has(start.source)) {
    for (let i = first - 1; i >= 0; i--) if (rows[i].protein === grams) return readFrom(rows, i);
    return read("advised", "cairn", start.date);
  }
  if (!PERSON_SOURCES.has(start.source))
    return read("advised", first === last ? "cairn" : "carried_forward", start.date);
  // A form or a tool wrote it, with no words about protein. Seen earlier from Cairn: carried.
  const fromCairn = rows
    .slice(0, first)
    .find((r) => r.protein === grams && !PERSON_SOURCES.has(r.source) && !RESTORE_SOURCES.has(r.source));
  if (fromCairn) return read("advised", "carried_forward", fromCairn.date);
  return read("stated", start.source === "manual" || start.source === "direct" ? "typed_in" : "unclear", start.date);
}
