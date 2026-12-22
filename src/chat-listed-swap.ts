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

export const CHANGE_OVER_VARIANTS = [
  "That change ended with the day, so your regular plan is back. Ask for it again if you want it to stay.",
  "Your regular plan is back: that change was for the one day. Ask for it again and say it should stay.",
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

// "Keep it at 15 lb?" is about the load: only words that reach past today ask what the server asks.
const ASKS_TO_KEEP_RE =
  /\b(?:permanent(?:ly)?|for\s+good|from\s+(?:now|here)\s+on|going\s+forward|every\s+(?:time|week)|next\s+(?:time|week)|in\s+(?:your|the)\s+(?:regular\s+)?plan)\b|\bkeep\s+(?:it|that|this)(?:\s+that\s+way)?\s*\?/i;

/** The reply without a question of the model's own about keeping the change; its other questions stay. */
export function withoutKeepQuestions(reply: string): string {
  return reply
    .split("\n")
    .map((line) => {
      const said = line.split(/(?<=[.!?])\s+/);
      const kept = said.filter((sentence) => !(/\?\W*$/.test(sentence) && ASKS_TO_KEEP_RE.test(sentence)));
      return kept.length === said.length ? line : kept.join(" ");
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const KEEP_QUESTION = "Want me to make it permanent?";

/** Is the server's question the last one this message asks? Only then does a bare yes answer it. */
export function endsOnKeepQuestion(message: string): boolean {
  const at = message.lastIndexOf(KEEP_QUESTION);
  return at >= 0 && !message.slice(at + KEEP_QUESTION.length).includes("?");
}

const YES_RE = /^(?:yes|yep|yeah|yup|sure)(?:[\s,]+(?:please|thanks|thank\s+you|do\s+it|do\s+that|go\s+ahead))*$/;
const KEEP_RE = /\b(?:make\s+(?:it|that|this)\s+(?:permanent|stick)|permanently|for\s+good|from\s+now\s+on)\b|\bkeep\s+(?:it|that|this)(?:\s+(?:that\s+way|in\s+(?:my|the)\s+plan|please))*$|^(?:please\s+)?(?:do\s+it|go\s+ahead)$/;
const NOT_KEEP_RE = /\b(?:no|not|don't|never|only|just|today|maybe|later|but|wait)\b|\?/;

/** Their answer to PERMANENT_QUESTION_VARIANTS, when it is a yes. */
export function saysKeepIt(message: string | null | undefined): boolean {
  const text = String(message ?? "").replace(/[‘’]/g, "'").toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!\s]+$/, "");
  if (!text || text.length > 80 || NOT_KEEP_RE.test(text)) return false;
  return YES_RE.test(text) || KEEP_RE.test(text);
}
