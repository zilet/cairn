// "Swap the third one" is about the list the coach just gave them. Whose day that list is,
// the one question the change leaves open, and the answer that settles it.
import { sameLiftAsAny } from "./repo/exercise-canon.js";

export const PERMANENT_QUESTION_VARIANTS = [
  "That's for today. Want me to make it permanent?",
  "That's today's change, and your plan is back as it was after. Want me to make it permanent?",
  "It's in for today only. Want me to make it permanent?",
] as const;

export const CHANGE_KEPT_VARIANTS: ReadonlyArray<(what: string) => string> = [
  (what) => `Kept: ${what}, in your plan from now on.`,
  (what) => `It stays in your plan until you change it: ${what}.`,
];

export const CHANGE_OVER_VARIANTS = [
  "That change ended with the day, so your regular plan is back. Ask for it again if you want it to stay.",
  "Your regular plan is back: that change was for the one day. Ask for it again and say it should stay.",
] as const;

/** A line that prescribes a lift: "3x10", "3 sets", "6 reps with 40 lb", "12 easy reps". */
const DOSE_LINE_RE = /\b\d{1,2}\s*(?:[x×*]\s*\d{1,3}|sets?\b)|\b\d{1,3}\s+(?:[a-z]+\s+)?reps?\b/i;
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
  return withoutSentences(reply, (sentence) => /\?\W*$/.test(sentence) && ASKS_TO_KEEP_RE.test(sentence));
}

/** The reply without a word about the change staying, once it cannot. */
export function withoutKeepClaims(reply: string): string {
  return withoutSentences(reply, (sentence) => ASKS_TO_KEEP_RE.test(sentence) || /\b(?:kept|keeping|stays?|staying)\b/i.test(sentence));
}

function withoutSentences(reply: string, drop: (sentence: string) => boolean): string {
  return reply
    .split("\n")
    .map((line) => {
      const said = line.split(/(?<=[.!?])\s+/);
      const kept = said.filter((sentence) => !drop(sentence));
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

const SWAP_ASK_RE =
  /\b(?:swap|replace|switch|trade|change)\b[^.!?]*\b(?:for|with|to|out)\b|\binstead\s+of\b|\b(?:something|anything)\s+(?:else|different)\b|\bother\s+than\b|\bdifferent\s+(?:lift|exercise|movement|one)\b/i;
const ONE_DAY_RE = /\b(?:today(?:['’]s)?|tonight|this\s+(?:morning|afternoon|evening|once|time)|just\s+once|(?:for|right)\s+now)\b/i;

/** Do their words ask for one lift in place of another? */
export const asksForSwap = (message: string | null | undefined): boolean => SWAP_ASK_RE.test(String(message ?? ""));
/** Did they say themselves that it is for the one day? Then nobody asks whether to keep it. */
export const saysOneDay = (message: string | null | undefined): boolean => ONE_DAY_RE.test(String(message ?? ""));

const YES = String.raw`(?:yes|yep|yeah|yup|sure|ok(?:ay)?\s+yes)`;
const KEEP = String.raw`(?:make\s+(?:it|that|this|(?:the|that|this)\s+(?:swap|change))\s+(?:permanent|stick)|keep\s+(?:it|that|this|(?:the|that|this)\s+(?:swap|change))|permanently|for\s+good|from\s+now\s+on)`;
const KIND = String.raw`(?:please|thanks|thank\s+you)`;
const AFTER = String.raw`(?:${KIND}|permanently|for\s+good|from\s+now\s+on|that\s+way|in\s+(?:my|the)\s+plan)`;
const ASKING_FOR = String.raw`(?:please|actually|and|also|ok(?:ay)?|let'?s|(?:can|could)\s+you|you\s+can|i(?:'d|\s+would)\s+like\s+to|i\s+want\s+(?:you\s+)?to)`;
const YES_RE = new RegExp(String.raw`^${YES}(?:[\s,]+(?:${KIND}|do\s+(?:it|that)|go\s+ahead))*$`);
const KEEP_RE = new RegExp(String.raw`^(?:${YES}[\s,]+)?(?:${ASKING_FOR}[\s,]+)*(?:${KEEP}|do\s+it$|go\s+ahead$)(?:[\s,]+${AFTER})*$`);
/** Words that say themselves that the change is to last, whether or not anybody asked. */
const NAMES_KEEPING_RE = /\b(?:permanent(?:ly)?|make\s.*\bstick|for\s+good|from\s+now\s+on|that\s+way|in\s+(?:my|the)\s+plan|(?:the|that|this)\s+(?:swap|change))\b/;
const NAMES_THE_SWAP_RE = /\b(?:the|that|this)\s+(?:swap|change)\b/;

export interface KeepAnswer {
  /** What else they ask for in the same message; null when keeping is all they say. */
  more: string | null;
  /** They name the keeping themselves; a plain yes only answers the server's question. */
  explicit: boolean;
  /** They say "that swap", so it need not be the one the last message made. */
  namesSwap: boolean;
}

/** Where one thing they say can end and another begin. */
const JOINT_RE = /\s*[,.;!]+\s*(?:(?:and|also|then|plus)\b\s*)*|\s+(?:(?:and|also|then|plus)\b\s*)+/g;
/** What follows takes the yes back, or only says how things were. */
const TAKES_BACK_RE =
  /^(?:no|not|maybe|never|but|only|just|wait|that|it|this|i|we)\b|\b(?:only|just)\s+(?:for\s+)?(?:today|once)\b|\b(?:it|that|this)\s+(?:only\s+|just\s+)?(?:for\s+)?today\b/;
const REQUEST_RE =
  /^(?:(?:please|can\s+you|could\s+you)\s+)*(?:move|swap|change|add|drop|remove|make|set|log|put|switch|skip|take|give|replace|bump|lower|raise|cut)\b/;

/** Do they say to keep a change that was for one day? Null for anything in doubt. */
export function keepAnswer(message: string | null | undefined): KeepAnswer | null {
  const read = (said: string, more: string | null): KeepAnswer => ({
    more,
    explicit: NAMES_KEEPING_RE.test(said),
    namesSwap: NAMES_THE_SWAP_RE.test(said),
  });
  const text = String(message ?? "").replace(/[‘’]/g, "'").toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!\s]+$/, "");
  if (!text || text.length > 400) return null;
  if (YES_RE.test(text) || KEEP_RE.test(text)) return read(text, null);
  // The longest opening that is a yes: "yes, make it permanent | and move Friday's lifts".
  for (const joint of [...text.matchAll(JOINT_RE)].reverse()) {
    const said = text.slice(0, joint.index);
    const more = text.slice(joint.index + joint[0].length);
    const keeps = KEEP_RE.test(said);
    if (!more || (!keeps && !YES_RE.test(said))) continue;
    if (TAKES_BACK_RE.test(more)) return null;
    // After a plain yes, only another request: "yeah, long day" is talk.
    return keeps || /[a-z]/.test(joint[0]) || REQUEST_RE.test(more) ? read(said, more) : null;
  }
  return null;
}
