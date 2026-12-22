// "Swap the third one" is about the list the coach just gave them. Whose day that list is,
// the one question the change leaves open, and the answer that settles it.
import { expandedExerciseKey, resolveExerciseName, sameLiftAsAny } from "./repo/exercise-canon.js";

export const PERMANENT_QUESTION_VARIANTS = [
  "That's for today. Want me to make it permanent?",
  "That's today's change, and your plan is back as it was after. Want me to make it permanent?",
  "It's in for today only. Want me to make it permanent?",
] as const;

export const CHANGE_KEPT_VARIANTS: ReadonlyArray<(what: string) => string> = [
  (what) => `Kept: ${what}, in your plan from now on.`,
  (what) => `It stays in your plan until you change it: ${what}.`,
];

/** A light day's set count ends with the day; the slot's own comes back. */
export const KEPT_SETS_VARIANTS: ReadonlyArray<(of: { exercise: string; today: number | null; next: number }) => string> = [
  ({ exercise, next }) => `${exercise} is ${setsWords(next)} from next time.`,
  ({ exercise, today, next }) => `${exercise}: ${today == null ? "" : `${setsWords(today)} today, `}${setsWords(next)} from next time.`,
];
const setsWords = (count: number): string => `${count} ${count === 1 ? "set" : "sets"}`;

/** Which of today's swaps they mean. Each option reads "Cable Row (in for Barbell Row)". */
export const WHICH_SWAP_VARIANTS: ReadonlyArray<(options: string) => string> = [
  (options) => `Which of today's swaps should stay: ${options}?`,
  (options) => `Which one do you want to keep: ${options}?`,
];

export const CHANGE_OVER_VARIANTS = [
  "That change ended with the day, so your regular plan is back. Ask for it again if you want it to stay.",
  "Your regular plan is back: that change was for the one day. Ask for it again and say it should stay.",
] as const;

/** A line that prescribes a lift: "3x10", "3 sets", "6 reps with 40 lb", "12 easy reps". */
const DOSE_LINE_RE = /\b\d{1,2}\s*(?:[x×*]\s*\d{1,3}|sets?\b)|\b\d{1,3}\s+(?:[a-z]+\s+)?reps?\b/i;
const TODAY_RE = /\b(?:today|tonight|this\s+(?:morning|afternoon|evening))\b/i;
const OTHER_DAY_RE = /\b(?:tomorrow|yesterday|next\s+\w+|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i;

/** The lift a list line prescribes: what stands before its dose. */
const liftOnLine = (line: string): string =>
  line
    .replace(/^[\s*_\-•]*(?:\d{1,2}[.)]\s*)?/, "")
    .replace(/[*_]/g, "")
    .split(/\s*(?:[:,(–—]|\b\d)/)[0]
    .trim();

const LIST_MARK_RE = /^\s*(?:[-*•]\s|\d{1,2}[.)]\s)/;
/** The list's entries, not a sentence with a dose in it: the marked ones, else a name and then its dose. */
function listEntries(lines: readonly string[]): string[] {
  const doses = lines.filter((line) => DOSE_LINE_RE.test(line));
  const marked = doses.filter((line) => LIST_MARK_RE.test(line));
  return marked.length >= 2 ? marked : doses.filter((line) => /^[\s*_]*(?:[A-Za-z][\w'-]*[\s:*_]+){1,5}\d/.test(line));
}

export interface CoachMessage {
  text: string;
  /** The swaps that landed with this message, in order. */
  swaps: ReadonlyArray<{ from: string; to: string }>;
}

export interface CoachList {
  text: string;
  /** Its lifts in order, with the swaps made since already in their places. */
  lifts: string[];
}

/**
 * The list a place points to: the last one of lifts in this stretch of talk (`talk`, oldest
 * first). A later list of something else is the one they mean, so it ends the search.
 */
export function lastLiftList(talk: readonly CoachMessage[]): CoachList | null {
  for (let at = talk.length - 1; at >= 0; at--) {
    const lines = talk[at].text.split(/\r?\n/);
    const entries = listEntries(lines);
    if (entries.length < 2) {
      // Bullets under a swap are cues for the lift, not a list to count in.
      if (!talk[at].swaps.length && lines.filter((line) => LIST_MARK_RE.test(line)).length >= 2) return null;
      continue;
    }
    const lifts = entries.map(liftOnLine);
    for (const { from, to } of talk.slice(at).flatMap((said) => said.swaps)) {
      if (lifts.some(sameLiftAsAny([to]))) continue;
      const place = lifts.findIndex(sameLiftAsAny([from]));
      if (place >= 0) lifts[place] = to;
    }
    return { text: talk[at].text, lifts };
  }
  return null;
}

const PLACES = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
/** The lift at "last", "third", "3rd", "#3" or "number 3". */
export function liftAtPlace(lifts: readonly string[], place: string): string | null {
  const word = PLACES.indexOf(place);
  return (place === "last" ? lifts.at(-1) : lifts[word >= 0 ? word : Number(/\d+/.exec(place)?.[0] ?? 0) - 1]) ?? null;
}

/**
 * Is the coach's list today's? The words that head it decide. When they name no day, it is
 * today's only if most of what it lists is what today holds. `lifts` is the list as it stands now.
 */
export function listsTodaysLifts(list: string, todaysLifts: () => readonly string[], lifts?: readonly string[]): boolean {
  const lines = String(list ?? "").split(/\r?\n/);
  const first = lines.findIndex((line) => DOSE_LINE_RE.test(line));
  if (first < 0) return false;
  const heading = lines.slice(0, first + 1).join(" ");
  if (OTHER_DAY_RE.test(heading)) return false;
  if (TODAY_RE.test(heading)) return true;
  const listed = lifts ?? lines.filter((line) => DOSE_LINE_RE.test(line)).map(liftOnLine);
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

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const COUNT = String.raw`(\d{1,2}|${Object.keys(NUMBER_WORDS).join("|")})`;
const SETS_SAID_RE = new RegExp(String.raw`\b${COUNT}\s*(?:sets?\b|[x×]\s*\d)`, "i");
const TARGET_SAID_RE =
  /\b\d+(?:\.\d+)?\s*(?:lbs?|kgs?|pounds?|kilos?|reps?|sec(?:ond)?s?)\b|\b\d{1,2}\s*[x×]\s*\d|\b(?:at|with|of)\s+\d+\b|\b(?:light(?:er)?|heav(?:y|ier)|easier)\b/i;
/** "do 4 sets", "3 sets of 10": all they say is the dose of the lift they are keeping. */
const ONLY_A_DOSE_RE = new RegExp(
  String.raw`^(?:(?:please|just|do|make\s+it|with|at|for|use|go\s+with)\s+)*${COUNT}\s*(?:sets?\b|[x×]\s*\d{1,3}\b)[\s,]*(?:(?:of\s+)?\d{1,3}(?:\s*[-–]\s*\d{1,3})?(?:\s+reps?)?)?(?:\s+(?:(?:per|a|each)\s+side|each|instead|please|of\s+(?:it|them)|next\s+time|every\s+time))*$`,
  "i"
);

/** Which parts of the dose are their own words? */
export function doseSaid(message: string | null | undefined): { sets: boolean; target: boolean } {
  const text = String(message ?? "");
  return { sets: SETS_SAID_RE.test(text), target: TARGET_SAID_RE.test(text) };
}

/** The dose they gave the lift they are keeping, in what they said beside the keep. */
export function doseBesideKeep(more: string | null | undefined): { sets: number | null; target: boolean } {
  const text = String(more ?? "").trim();
  const said = ONLY_A_DOSE_RE.exec(text)?.[1]?.toLowerCase();
  if (!said) return { sets: null, target: false };
  return { sets: NUMBER_WORDS[said] ?? Number(said), target: TARGET_SAID_RE.test(text) };
}

const LIFT = String.raw`([a-z0-9][a-z0-9 '/&-]{1,80}?)`;
const LEAD = String.raw`^(?:${YES}[\s,]+)?(?:${ASKING_FOR}[\s,]+)*`;
const MAKE_LIFT_RE = new RegExp(String.raw`${LEAD}make\s+(?:(?:the|my|that|this)\s+)?${LIFT}\s+(?:permanent|stick)(?:[\s,]+${AFTER})*$`);
const KEEP_LIFT_RE = new RegExp(String.raw`${LEAD}keep\s+(?:(?:the|my|that|this)\s+)?${LIFT}(?:[\s,]+${AFTER})*$`);
const BARE_LIFT_RE = new RegExp(String.raw`^(?:(?:just|only)\s+)?(?:(?:the|my|that|this)\s+)?${LIFT}(?:[\s,]+${KIND})?$`);

export interface NamedKeep<T> {
  /** `keep` these; or the name fits more than one, or none, of today's swaps: ask about these. */
  state: "keep" | "which";
  swaps: T[];
  more: string | null;
}

/**
 * "Make the dumbbell row permanent": they name the lift that came in for today. It is read
 * against today's swaps only. `answering` is a reply to the server's own "which one?", where
 * the name alone is enough. Null when their words are about something else.
 */
export function keepNamedSwap<T extends { in: string; out: string }>(
  message: string | null | undefined,
  todaysSwaps: () => readonly T[],
  answering: () => boolean = () => false
): NamedKeep<T> | null {
  const text = String(message ?? "").replace(/[‘’]/g, "'").toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!\s]+$/, "");
  if (!text || text.length > 400) return null;
  let swaps: readonly T[] | null = null;
  let ask: NamedKeep<T> | null = null;
  const openings = [
    { said: text, more: null as string | null },
    ...[...text.matchAll(JOINT_RE)].reverse().map((joint) => ({ said: text.slice(0, joint.index), more: text.slice(joint.index + joint[0].length) || null })),
  ];
  for (const { said, more } of openings) {
    const made = MAKE_LIFT_RE.exec(said);
    const name = (made ?? KEEP_LIFT_RE.exec(said) ?? (!more && BARE_LIFT_RE.test(said) && answering() ? BARE_LIFT_RE.exec(said) : null))?.[1];
    if (!name || (more && TAKES_BACK_RE.test(more))) continue;
    swaps ??= todaysSwaps();
    if (!swaps.length) return null;
    if (/^both(?:\s+(?:of\s+(?:them|those)|swaps))?$/.test(name) && swaps.length === 2) return { state: "keep", swaps: [...swaps], more };
    const parts = name.split(/\s*(?:&|\band\b)\s*(?:(?:the|my|that|this)\s+)?/).filter(Boolean);
    const fits = parts.map((part) => swapsNamed(part, swaps as readonly T[]));
    if (fits.length && fits.every((fit) => fit.length === 1)) return { state: "keep", swaps: [...new Set(fits.flat())], more };
    if (parts.length !== 1 || ask) continue;
    if (fits[0].length > 1) ask = { state: "which", swaps: fits[0], more };
    else if (made && resolveExerciseName(name).exercise_id != null) ask = { state: "which", swaps: [...swaps], more };
  }
  return ask;
}

/** Today's swaps whose new lift this names: by identity, else by words of its name. */
function swapsNamed<T extends { in: string; out: string }>(name: string, swaps: readonly T[]): T[] {
  const said = name.replace(/^new\s+|\s+(?:swap|change|one|exercise|lift)$/g, "").trim();
  const same = sameLiftAsAny([said]);
  const exact = swaps.filter((swap) => same(swap.in));
  // The full name of the lift that went out is a wish to have it back.
  if (exact.length || swaps.some((swap) => same(swap.out))) return exact;
  const words = expandedExerciseKey(said).split(" ").filter(Boolean);
  if (!words.length) return [];
  return swaps.filter((swap) => {
    const own = expandedExerciseKey(swap.in).split(" ");
    const tail = words.join("");
    return words.every((word) => own.includes(word)) || (tail.length > 4 && own.join("").endsWith(tail));
  });
}
