// WHOSE PROTEIN NUMBER IS IT — read off the target history, for the PROTEIN value alone.
//
// A target row says who wrote the ROW. A person who only asked for new calories still writes
// a "user" row, and the protein Cairn advised earlier rides along in it. So the protein is
// judged by itself:
//   - clinician: a clinician gave it;
//   - stated: their own words changed the number, or plainly insist on it, or they typed one in;
//   - advised: it came from Cairn (formula, check-in, proposal, a suggestion they agreed to).
//     It follows the recommendation as that improves. Words that only carry it along ("keeping
//     140 g protein") leave it Cairn's, and a later "let's do the recommended way" hands it back;
//   - unclear: advised when Cairn had the number first, else stated. A step is small, explained
//     and undoable, so a wrong "advised" costs little; a wrong "stated" stops it for good.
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

const agrees = (words: string): boolean => AGREED.test(words) && !REFUSED.test(words);

/** Leaving a number as it is. */
const CARRIES =
  /\b(?:keep|keeps|keeping|kept|hold|holding|stay|staying|still|same|with|leave|leaving|maintain|maintaining|usual|current|unchanged)\b/i;
const FIRM =
  /\b(?:no matter what|whatever (?:you|cairn|the coach)|non-?negotiable|insist|period|(?<!as )always|never (?:less|lower|below|under))\b/i;
const HANDS_OFF =
  /\b(?:don'?t|do not|never|stop|quit)\s+(?:\w+\s+){0,2}?(?:lower|lowering|drop|dropping|reduce|reducing|cut|cutting|change|changing|touch|touching|move|moving|raise|raising)\s+(?:my |the )?protein\b/i;
const WANTS = /\b(?:i|i'd|i'll)\s+(?:\w+\s+)?(?:want|need|prefer|like|insist)\b/i;

/** Plainly about protein, and theirs: "I want 140 no matter what", "don't lower my protein". */
function demandsProtein(text: string, stored_g: number): boolean {
  return text.split(/[.;!?\n]+/).some((sentence) => {
    // What they say about calories in the same breath is not about protein.
    const rest = sentence
      .split(/,|\b(?:and|but|while)\b/i)
      .filter((part) => !/\b(?:k?cal(?:orie)?s?)\b/i.test(part))
      .join(",");
    if (HANDS_OFF.test(rest)) return true;
    if (!new RegExp(`(?<![\\d.,])${stored_g}(?!\\d|[.,]\\d)`).test(rest)) return false;
    return FIRM.test(rest) || (WANTS.test(rest) && !CARRIES.test(rest));
  });
}

/** The words that make a protein number theirs (statedProtein reads them so). */
export const proteinInsistWords = (grams: number): string => `If you want ${Math.round(grams)} g, say "set my protein to ${Math.round(grams)} g".`;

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
  // Back through every row that carried this same number, to the one that brought it in.
  let first = last;
  while (first > 0 && rows[first - 1].protein === grams) first--;
  const brought = broughtIn(rows, first, grams);
  let read = brought;
  // Then forward: the number was in force already, so only a few words change whose it is.
  for (const row of rows.slice(first + 1, last + 1)) {
    if (CLINICIAN_SOURCES.has(row.source))
      read = { origin: "clinician", protein_g: grams, since: row.date, why: "clinician" };
    if (!PERSON_SOURCES.has(row.source)) continue;
    const words = ownWords(row.note);
    const named = namedProtein(words, grams);
    if (
      agrees(words) &&
      read.origin !== "clinician" &&
      (named === grams || (named == null && brought.origin === "advised"))
    )
      read = { origin: "advised", protein_g: grams, since: row.date, why: "agreed" };
    else if (demandsProtein(words, grams) || (named === grams && read.origin === "stated"))
      read = { origin: "stated", protein_g: grams, since: row.date, why: "own_words" };
  }
  return read.why === "cairn" && last > first ? { ...read, why: "carried_forward" } : read;
}

/** Whose number it was on the row that first wrote it. */
function broughtIn(rows: readonly Row[], first: number, grams: number): ProteinOriginRead {
  const row = rows[first];
  const read = (origin: ProteinOrigin, why: ProteinOriginRead["why"], since = row.date, protein_g = grams) => ({
    origin,
    protein_g,
    since,
    why,
  });
  if (CLINICIAN_SOURCES.has(row.source)) return read("clinician", "clinician");
  if (RESTORE_SOURCES.has(row.source)) {
    for (let i = first - 1; i >= 0; i--)
      if (rows[i].protein === grams) return readFrom(rows, i) ?? read("advised", "cairn");
    return read("advised", "cairn");
  }
  if (!PERSON_SOURCES.has(row.source)) return read("advised", "cairn");

  const words = ownWords(row.note);
  const named = namedProtein(words, grams);
  const fromCairn = rows
    .slice(0, first)
    .find((r) => r.protein === grams && !PERSON_SOURCES.has(r.source) && !RESTORE_SOURCES.has(r.source));
  if (agrees(words) && (named == null || named === grams)) return read("advised", "agreed");
  // Back to a number Cairn gave them earlier, and only in passing.
  const inPassing = fromCairn && CARRIES.test(words) && !demandsProtein(words, grams);
  if (named === grams && !inPassing) return read("stated", "own_words");
  // Another figure in their words counts only where a floor raised it into the stored one.
  // Anywhere else it is talk ("I had 120 g of protein yesterday").
  if (named != null && named < grams && SETS.test(words)) return read("stated", "own_words", row.date, named);
  // A form or a tool wrote it, with no words about protein. Seen earlier from Cairn: carried.
  if (fromCairn) return read("advised", "carried_forward", fromCairn.date);
  return read("stated", row.source === "manual" || row.source === "direct" ? "typed_in" : "unclear");
}
