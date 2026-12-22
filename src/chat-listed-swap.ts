// "Swap the third one" is about the list the coach just gave them. Whose day that list is,
// the one question the change leaves open, and the answer that settles it.
import { sameLiftAsAny } from "./repo/exercise-canon.js";

export const PERMANENT_QUESTION_VARIANTS = [
  "That's for today. Want me to make it permanent?",
  "That's today's change, and your plan is back as it was after. Want me to make it permanent?",
  "It's in for today only. Want me to make it permanent?",
] as const;

export const CHANGE_KEPT_VARIANTS = [
  "That change now stays in your plan.",
  "It's in your plan for good now, until you change it.",
] as const;

const DOSE_LINE_RE = /\b\d{1,2}\s*(?:[x×*]\s*\d{1,3}|sets?\b)/i;
const TODAY_RE = /\b(?:today|tonight|this\s+(?:morning|afternoon|evening))\b/i;
const OTHER_DAY_RE = /\b(?:tomorrow|yesterday|next\s+\w+|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i;

/**
 * Is the coach's list today's? The words that head it decide. When they name no day, it is
 * today's only if most of what it lists is what today holds.
 */
export function listsTodaysLifts(list: string, todaysLifts: () => readonly string[]): boolean {
  const lines = String(list ?? "").split(/\r?\n/);
  const first = lines.findIndex((line) => DOSE_LINE_RE.test(line));
  if (first < 0) return false;
  const heading = lines.slice(0, first + 1).join(" ");
  if (OTHER_DAY_RE.test(heading)) return false;
  if (TODAY_RE.test(heading)) return true;
  const listed = lines.filter((line) => DOSE_LINE_RE.test(line)).map((line) =>
    line
      .replace(/^[\s*_\-•]*(?:\d{1,2}[.)]\s*)?/, "")
      .replace(/[*_]/g, "")
      .split(/\s*(?:[:,(–—]|\b\d)/)[0]
      .trim()
  );
  const todays = sameLiftAsAny(todaysLifts());
  return listed.filter(todays).length * 2 > listed.length;
}

/** Does the reply already ask whether to keep the change? */
export function asksToKeep(reply: string): boolean {
  return /\b(?:permanent(?:ly)?|for\s+good|from\s+now\s+on|every\s+(?:time|week)|keep\s+(?:it|that|this))\b[^.!?]*\?/i.test(reply);
}

const YES_RE = /^(?:yes|yep|yeah|yup|sure)(?:[\s,]+(?:please|thanks|thank\s+you|do\s+it|do\s+that|go\s+ahead))*$/;
const KEEP_RE = /\b(?:make\s+(?:it|that|this)\s+(?:permanent|stick)|keep\s+(?:it|that|this)|permanently|for\s+good|from\s+now\s+on)\b|^(?:please\s+)?(?:do\s+it|go\s+ahead)$/;
const NOT_KEEP_RE = /\b(?:no|not|don't|never|only|just|today|maybe|later|but|wait)\b|\?/;

/** Their answer to PERMANENT_QUESTION_VARIANTS, when it is a yes. */
export function saysKeepIt(message: string | null | undefined): boolean {
  const text = String(message ?? "").replace(/[‘’]/g, "'").toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!\s]+$/, "");
  if (!text || text.length > 80 || NOT_KEEP_RE.test(text)) return false;
  return YES_RE.test(text) || KEEP_RE.test(text);
}
