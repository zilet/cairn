// "DID I READ THAT RIGHT?" Anything that would change how food is set and was not said plainly is
// asked, once, in the next chat reply, and nothing changes until they answer.
//
//   - One question at a time; the rest wait their turn.
//   - A yes counts only right after the question, and then it is their own statement.
//   - A no is remembered, and so is no answer: the same thing is not asked again for a good while.
//     Said plainly later, it still acts at once: this only holds back the asking.
//   - While a question about pregnancy, an eating disorder or being under 18 waits, nobody is
//     started on a cut (`cutHold`). What was already in force stays as it is.
//
// Keeps the question; food-care-learn.ts raises them and acts on the answer, food-care-voice.ts
// says them. Nothing here is logged.

import { getAppState, setAppState } from "./app-state.js";
import type { CareStatement } from "./food-care-words.js";
import { daysBetweenISO, localDateISO } from "./shared.js";

export const CARE_QUESTION_KEY = "food_care_question";

export interface CareQuestion {
  /** What it is about: the same key is not asked twice. */
  key: string;
  line: string;
  /** What a yes says, and what a no says where a no also says something. */
  yes: CareStatement;
  no?: CareStatement;
  /** The day it was said to them; null while it still waits. */
  asked: string | null;
  since: string;
  /** Set when no cut may start until it is answered: the calories in force when it was raised. */
  hold?: { kcal: number | null; cutting: boolean };
}

interface Kept {
  open: CareQuestion[];
  /** Key to the day it was answered with a no, or lapsed. */
  closed: Record<string, string>;
}

/** Asked and not answered for this long, it is let go. */
const LAPSES_AFTER_DAYS = 14;
/** A pregnancy can come later; the rest stays settled for longer. */
const CLOSED_FOR_DAYS = (key: string): number => (/^(?:pregnancy|breastfeeding|ending)/.test(key) ? 60 : 365);
const MOST_WAITING = 3;

function read(): Kept {
  try {
    const kept = JSON.parse(getAppState(CARE_QUESTION_KEY) ?? "null");
    return { open: Array.isArray(kept?.open) ? kept.open : [], closed: kept?.closed ?? {} };
  } catch {
    return { open: [], closed: {} };
  }
}

const write = (kept: Kept): void => setAppState(CARE_QUESTION_KEY, JSON.stringify(kept));
const age = (from: string, date: string): number => daysBetweenISO(date, from) ?? 0;
const lapsed = (q: CareQuestion, date: string): boolean => age(q.asked ?? q.since, date) > LAPSES_AFTER_DAYS;

/** The questions still waiting, the one to say first. */
export const careQuestions = (date: string = localDateISO()): CareQuestion[] =>
  read().open.filter((q) => !lapsed(q, date));

/** Raise a question. False when the same one waits already, or was settled. */
export function askCare(question: Omit<CareQuestion, "asked" | "since">, date: string = localDateISO()): boolean {
  const kept = read();
  const closed = { ...kept.closed };
  for (const q of kept.open) if (lapsed(q, date)) closed[q.key] = date;
  const open = kept.open.filter((q) => !lapsed(q, date));
  const settled = closed[question.key];
  const again = settled != null && age(settled, date) <= CLOSED_FOR_DAYS(question.key);
  const added = !again && open.length < MOST_WAITING && !open.some((q) => q.key === question.key);
  if (added) open.push({ ...question, asked: null, since: date });
  if (added || open.length !== kept.open.length) write({ open, closed });
  return added;
}

/** It has been said to them. */
export function markCareAsked(key: string, date: string = localDateISO()): void {
  const kept = read();
  write({ ...kept, open: kept.open.map((q) => (q.key === key ? { ...q, asked: q.asked ?? date } : q)) });
}

/** Answered, or settled by something they said plainly. A no keeps it from being asked again. */
export function closeCareQuestions(
  match: (q: CareQuestion) => boolean,
  no: boolean,
  date: string = localDateISO()
): void {
  const kept = read();
  const gone = kept.open.filter(match);
  if (!gone.length) return;
  const closed = { ...kept.closed };
  if (no) for (const q of gone) closed[q.key] = date;
  write({ open: kept.open.filter((q) => !match(q)), closed });
}

/** The question the coach's last message asked, if it is still open. */
export const questionJustAsked = (coachSaid: string | null | undefined): CareQuestion | null =>
  coachSaid ? (careQuestions().find((q) => q.asked != null && coachSaid.includes(q.line)) ?? null) : null;

/**
 * No cut starts while a question about pregnancy, an eating disorder or an age is open. `kcal` is
 * the number that was in force: it stays, and nothing goes under it. Null = no such question.
 */
export const cutHold = (date: string = localDateISO()): { kcal: number | null; cutting: boolean } | null =>
  careQuestions(date).find((q) => q.hold)?.hold ?? null;

const YES =
  /^(?:(?:oh|um|uh|well|haha|lol|ha|omg)[ ,.!]*)*(?:(?:yes|yeah|yep|yup|yea|ya|aye|exactly|indeed|sure am|you did|that's right|you're right|affirmative)\b|(?:correct|right|true|i am|i do|i have|it was|it is|she does|he does|they do)(?=[.! ]*$))(.*)$/s;
const NO =
  /^(?:(?:oh|um|uh|well|haha|lol|ha|omg|sorry)[ ,.!]*)*(?:no|nope|nah|not|never|wrong|incorrect|negative|god no|hell no|of course not|you didn't|that's not|thats not|that's wrong|i'm not|im not|i am not|i don't|i do not|i haven't|i didn't|neither)\b/;
/** A yes that goes on to take it back, or to put it in the past, is not one. */
const YES_BUT =
  /\b(?:not|no|never|but|used to|was|were|wasn't|years? ago|long ago|back (?:then|when)|kidding|joking|jk|wish|maybe|might|think|guess|sort of|kind of|if|please|go ahead|do it|let's|swap|sister|wife|partner|friend|girlfriend|brother|mom|mum|dad|daughter|son|she|he)\b|n't\b|\?/;

/** What their message answers: yes, no, or neither. `text` is lower case, one kind of quote. */
export function answerOf(text: string): "yes" | "no" | null {
  const said = text.trim();
  const yes = YES.exec(said);
  // Past the first sentence they may be on to something else.
  if (yes) return YES_BUT.test(yes[1].split(/(?<=[.!\n])\s/)[0]) ? null : "yes";
  return NO.test(said) && !/^no(?:t)? (?:sure|idea|problem|worries|comment)\b/.test(said) ? "no" : null;
}
