// THE RECOVERY WEEK'S VOICE ON A LIFT — what a card says while recovery eases it.
//
// The overlay (recovery-cycles.ts adaptBasePlanDayForRecovery) changes a lift's dose for a
// week and nothing else, so every sentence written for the dose it replaced is wrong beside
// it: "the step up is earned… at the new weight" over 1 × 6–8 @ 55, "stretch it by 6s" over
// a shorter hold. While recovery eases an item its card keeps only the movement's own cues,
// and the week says why once per session (recoverySessionLine).
//
// Also here: the two kinds of stored words a card never repeats — an adaptation that has
// already ended, and an "Undo…" sentence (Undo is a button, drawn only where one works).
// Pure over its inputs.
import { pickDayVariant } from "./brain/day-read-rules.js";

const RECOVERY_SESSION_LINES: readonly [string, ...string[]] = [
  "Recovery week: every lift is eased today, with fewer sets and lighter loads. The steps you've earned wait for next week.",
  "Recovery week, so today is fewer sets at easier loads. What you've earned is still there when it ends.",
  "It's your recovery week: same lifts, less of each, all of it easy. The building picks up again after.",
];

/** The one line a recovery-eased session says, above its lifts. */
export function recoverySessionLine(date: string): string {
  return pickDayVariant(RECOVERY_SESSION_LINES, date, "recovery_voice:session");
}

// A cue about the movement always survives, whatever number it names ("stop at pain
// 3/10", "3 s down, pause at the bottom").
const MOVEMENT_CUE =
  /\b(?:pain|sharp|hurts?|stop if|brace|straps?|injur\w*|physio|doctor|tempo|eccentric|pause|slow(?:ly)?|breath\w*|exhale|inhale)\b/i;

// Words about a dose, a step or a hold: true of the prescription the overlay replaced.
const DOSE_TALK = new RegExp(
  [
    "recovery overlay",
    "eased for today",
    "holding the current target",
    "same target as last time",
    "hold what you'?ve been using",
    "no change on the load",
    "keep this one where it is",
    "leave a little more in the tank",
    "keep the effort honest",
    "this one is set a little easier",
    "\\b(?:step(?:ped|ping)?|bump|progress\\w*|overload|deload\\w*|reset\\w*|earned|capped|climb\\w*|catch up|owned|to own|stretch it|solid hold|top set|heavier|baseline)\\b",
    "\\b(?:reduce|cut|add|drop|raise|increase|lower|move|build|go|take)\\b[^.]*\\d",
    "\\bfrom -?\\d[^.]*\\bto -?\\d",
    "\\d\\s*(?:lbs?|kgs?|s|sec|seconds|reps?|sets?)\\b",
    "\\d\\s*[x×]\\s*\\d",
    "new weight",
  ].join("|"),
  "i"
);

function sentences(text: string): string[] {
  // Never inside a decimal ("37.5 lb").
  return text
    .split(/(?<=[.!?;])\s+/)
    .map((part) => part.trim())
    .filter((part) => /[a-z0-9]/i.test(part));
}

/** The movement's own cues out of a stored note, without the words about the dose recovery replaced. */
export function recoveryItemNote(note: unknown): string | null {
  const text = String(note ?? "")
    // The clause older composed cards carry, whole: its second half names no dose.
    .replace(/\brecovery overlay:[^.]*\.?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  const kept = sentences(text).filter((part) => MOVEMENT_CUE.test(part) || !DOSE_TALK.test(part));
  return kept.join(" ") || null;
}

const ENDED_ADAPTATION =
  /\b(?:adaptation|trip version) ran (?:until|on)\b[^.]*\bhas ended\b|\b(?:race )?adaptation has ended\b|^back to the (?:regular )?plan after the (?:race|trip)\b/i;

/** Words about an adaptation that is already over: news for the changes feed, never a card's. */
export function speaksOfEndedAdaptation(text: unknown): boolean {
  return ENDED_ADAPTATION.test(String(text ?? "").trim());
}

/** The text without its "Undo…" clause; null when nothing else was said. */
export function withoutUndoWords(text: unknown): string | null {
  const value = String(text ?? "").trim();
  if (!/\bundo\b/i.test(value)) return value || null;
  const stripped = value
    .replace(/(?:[;,]\s*(?:and\s+)?|\s+and\s+|\s*)\bundo\b[^.;!?]*(?=[.;!?]|$)/gi, "")
    .replace(/([.;!?])(?:\s*[.;!?])+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return /[a-z0-9]/i.test(stripped) ? stripped : null;
}

type CardItem = Record<string, unknown>;

/** A card item with its decision link and words removed: nothing on the card claims it any more. */
export function withoutDecisionWords<T extends CardItem>(item: T): T {
  return {
    ...item,
    brain_decision_id: null,
    brain_change_summary: null,
    brain_change_reason: null,
    brain_change_reason_provenance: null,
    brain_change_reversible: null,
  };
}

/** A composed item as its card reads it while recovery eases it (display only; the dose is untouched). */
export function recoveryEasedItem<T extends CardItem>(item: T): T {
  // A stand-in keeps the words for why it is here; those are about the swap, not the dose.
  const swapped = typeof item.substitution_for === "string" && item.substitution_for.trim().length > 0;
  const base = swapped ? item : withoutDecisionWords(item);
  return { ...base, note: recoveryItemNote(item.note), eased: "recovery" };
}
