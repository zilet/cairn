// HOW a lift was done, where that changes what its numbers mean. A squat to full depth with
// a pause is not the half squat before it: they share one exercise row, and reading the new
// one against the old one's numbers calls a deliberate change a loss.
//
// The way is DERIVED from words already written (the plan item's note, a set's note, a session
// note that names the lift), against a small closed vocabulary. Never a form field: correcting
// the note corrects the read. Pure; the vocabulary is strict on purpose, because a coaching
// cue read as a new variant would quietly restart a lift's trend ("pause if it hurts", "pin at
// plate 7" and "in a deficit" are none of them).
//
// `logged_sets.variant_key` keeps the plan's part as it stood when the set was logged, since a
// plan note moves on; the notes themselves are read live (lift-strength.ts).
import { movementKey, normalizeExerciseName } from "./exercise-canon.js";

const VOCABULARY: ReadonlyArray<{ token: string; words: string; pattern: RegExp }> = [
  { token: "beltless", words: "without a belt", pattern: /\bbeltless\b|\b(?:no|without a) belt\b/gi },
  {
    token: "box",
    words: "to a box",
    pattern: /\bbox squats?\b|\bto (?:a|the) (?:\w+[- ])?box\b/gi,
  },
  {
    token: "deficit",
    words: "from a deficit",
    pattern:
      /\b(?:from|off|on) a (?:small |\d[\w.-]*[- ]?(?:inch|in|cm)? ?)?deficit\b|\bdeficit (?:deadlifts?|lunges?|pulls?|push|split|reverse|rdl|romanian)\b/gi,
  },
  { token: "full-depth", words: "to full depth", pattern: /\bfull[- ]depth\b|\bass[- ]to[- ]grass\b|\batg\b/gi },
  {
    token: "paused",
    words: "paused",
    pattern:
      /(?<!rest[- ])\bpaused\b|(?<!rest[- ])\bpause\b(?! (?:if|when|between|before|after|the set|your|training|work|this|for (?:breath|a (?:few )?(?:breaths?|minutes?))))/gi,
  },
  {
    token: "pin",
    words: "from the pins",
    pattern: /\bpin (?:squats?|press(?:es)?|pulls?|bench)\b|\b(?:from|off) (?:the )?(?:safety )?pins\b/gi,
  },
  {
    token: "tempo",
    words: "at a slow tempo",
    pattern:
      /(?<!controlled |normal |same |smooth |steady |usual |easy |your )\btempo\b(?! runs?\b)|\b(?:\d+|two|three|four|five)[- ]?(?:s|sec|second)s? (?:lower(?:ing)?|eccentrics?|negatives?|descents?|down)\b|\bslow(?:er)? (?:lower(?:ing)?|eccentrics?|negatives?)\b/gi,
  },
];

const NEGATED =
  /\b(?:no|not|without|skip|skipping|drop|dropping|don'?t|do not|never|stop|instead of|rather than)(?: (?:a|an|the|any|to|use|do|doing|more))*[\s-]*$/i;

/** The sorted ways a note names; empty when it names none. */
export function executionTokens(text: unknown): string[] {
  const words = String(text ?? "");
  if (!words) return [];
  const out: string[] = [];
  for (const { token, pattern } of VOCABULARY) {
    for (const hit of words.matchAll(pattern)) {
      if (NEGATED.test(words.slice(0, hit.index))) continue;
      out.push(token);
      break;
    }
  }
  return out;
}

/** The ways a note adds to a lift, without the ones its own name already says. */
export function executionTokensFor(exercise: string, text: unknown): string[] {
  const tokens = executionTokens(text);
  if (!tokens.length) return tokens;
  const own = new Set(ownTokens(exercise));
  return tokens.filter((token) => !own.has(token));
}

function ownTokens(exercise: string): string[] {
  const own = executionTokens(exercise);
  if (/\bbox\b/i.test(exercise)) own.push("box");
  if (/\bpins?\b/i.test(exercise)) own.push("pin");
  if (/\bdeficit\b/i.test(exercise)) own.push("deficit");
  return own;
}

export const joinTokens = (tokens: Iterable<string>): string => [...new Set(tokens)].filter(Boolean).sort().join("+");

/** "to full depth, paused": a variant's ways in words, or null for the usual one. */
export function executionWords(execution: string): string | null {
  const words = execution
    .split("+")
    .map((token) => VOCABULARY.find((one) => one.token === token)?.words)
    .filter(Boolean);
  return words.length ? words.join(", ") : null;
}

// What a clause can be about: enough to tell "bench was fine, paused squats were hard" apart.
const ABOUT =
  /\b(?:squat|bench|press|deadlift|rdl|row|pull[- ]?up|chin[- ]?up|push[- ]?up|pulldown|pushdown|dip|curl|lunge|raise|thrust|extension|shrug|step[- ]?up|bridge|plank|carry|front|back|split|goblet|hack|overhead|incline|decline|romanian|sumo|seated|standing|hammer)(?:e?s)?\b/gi;
const stemOf = (word: string): string =>
  word
    .toLowerCase()
    .replace(/[- ]/g, "")
    .replace(/(?<=ss|sh|ch)es$|(?<!s)s$/, "");

/** Does a session note name one of the ways at all? (the cheap test before the parsing) */
export const namesAWay = (note: unknown): boolean => executionTokens(note).length > 0;

/**
 * The ways a SESSION note says this lift was done: only from the clauses about it. A clause
 * naming no movement carries on from the one before; one naming another lift is that lift's.
 */
export function sessionNoteTokens(exercise: string, note: unknown): string[] {
  const text = String(note ?? "");
  if (!namesAWay(text)) return [];
  const own = new Set(
    [...(movementKey(exercise) || normalizeExerciseName(exercise)).matchAll(ABOUT)].map((hit) => stemOf(hit[0]))
  );
  if (!own.size) return [];
  const out: string[] = [];
  for (const sentence of text.split(/[.;!?\n]+/)) {
    let mine = false;
    for (const clause of sentence.split(/,| and | but | then /i)) {
      const named = [...clause.matchAll(ABOUT)].map((hit) => stemOf(hit[0]));
      if (named.length) mine = named.every((word) => own.has(word));
      if (mine) out.push(...executionTokensFor(exercise, clause));
    }
  }
  return out;
}
