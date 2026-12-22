// "DID I READ THAT RIGHT?" Anything that would change how food is set and was not said plainly is
// asked, once, in the next chat reply, and nothing changes until they answer.
//
//   - One question at a time; the rest wait their turn.
//   - A yes counts only right after the question, and then it is their own statement.
//   - A yes that goes straight on to something else may be a yes to that: the question is put once
//     more, in that same reply, and never a third time.
//   - Where a yes takes a protection away (`loosens`), only a bare yes counts, or one that says the
//     same again ("yes, it's gone"). "Yes, I still have it" is a no, and those questions are worded
//     as "should I take it off?", so that a yes on its own cannot mean the opposite.
//   - A no is remembered, and so is no answer: the same thing is not asked again for a good while,
//     unless they say it plainly again themselves.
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
  /** A yes takes a protection away, so nothing but a plain one counts (`answerToLoosening`). */
  loosens?: true;
  /** Put a second time already, after a "yes" that went on to something else. */
  again?: true;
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

/** Raise a question. False when the same one waits already, or was settled and is not `plain` news. */
export function askCare(
  question: Omit<CareQuestion, "asked" | "since">,
  date: string = localDateISO(),
  plain = false
): boolean {
  const kept = read();
  const closed = { ...kept.closed };
  for (const q of kept.open) if (lapsed(q, date)) closed[q.key] = date;
  const open = kept.open.filter((q) => !lapsed(q, date));
  const settled = closed[question.key];
  const again = !plain && settled != null && age(settled, date) <= CLOSED_FOR_DAYS(question.key);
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

/** Their "yes" went on to something else, so it is put to them once more. */
export function askCareAgain(key: string): void {
  const kept = read();
  write({ ...kept, open: kept.open.map((q) => (q.key === key && !q.again ? { ...q, asked: null, again: true } : q)) });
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

/** That message asked them something else as well, so a bare "yes" says nothing about this. */
export function askedBesides(coachSaid: string, question: CareQuestion): boolean {
  const rest = coachSaid.replace(question.line, " ").trim();
  return withoutOwnQuestions(rest) !== rest;
}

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
  /\b(?:not|no|never|but|used to|was|were|wasn't|years? ago|long ago|back (?:then|when)|kidding|joking|jk|wish|maybe|might|think|guess|sort of|kind of|if|sister|wife|partner|friend|girlfriend|brother|mom|mum|dad|daughter|son|she|he)\b|n't\b/;
// What may follow a yes and still be the answer: saying it again, when, how far along, how much.
// Anything else ("do the meal plan", "swap it", "sounds good") may be a yes to something else.
const words = (list: string): ReadonlySet<string> => new Set(list.trim().split(/\s+/));
const SAYS_IT_AGAIN = words(`
  i i'm im am is it it's its that that's thats this right correct true yes yeah yep yup exactly indeed definitely sure
  totally absolutely confirmed unfortunately sadly happily thanks thank you lol haha really actually just only now currently
  still again already today tonight yesterday day days week weeks month months year ago last night morning since for about
  around almost nearly roughly on in at from until the a an of and or so too also me my mine we we're have has had i've got
  do did does been be due expecting pregnant along trimester baby twins test positive old turned turn turning allergic
  allergy both kidney disease stage dialysis eating disorder anorexia bulimia breastfeeding nursing under
  over once first second third early late mid few couple one two three four five six seven eight nine ten eleven
  twelve january february march april may june july august september october november december monday tuesday wednesday
  thursday friday saturday sunday g grams calories kcal protein per each kg daily most least more less than with`);
/** "Did it end?" may be answered with how. */
const ENDED = words(
  "we lost it's over ended finished born delivered had miscarried gave birth him her them she he came arrived"
);
/** For a number from their care team, who said so is part of the answer. */
const WHO_SAID = words(
  "she he they doctor doc dr dietitian nephrologist midwife gp ob team care nurse said says told wants wanted recommended set to eat"
);
const A_NUMBER = /^\d[\d,.]*(?:g|w|wks?|th|st|nd|rd)?$/;
/** Words from that list that open a request: "yes do it", "yes turn it on". */
const REQUEST = /^(?:do|have|set|eat|turn|test|stage)\b/;
const ASKS_WHAT = /^(?:what|how|why|when|which|where|who)\b/;

/** "No, I am pregnant" takes its own no back. */
const NO_BUT_YES =
  /^(?:no|nope|nah)[ ,.!-]+(?:(?:i am|i do|i have|it is|yes|yeah)[.! ]*$|(?:yes|yeah|actually yes)\b|(?:i'm|i am|i do|i have|i've got)(?: still)? (?:pregnant|allergic|breast ?feeding|nursing|on dialysis|have it|kidney|ckd|an eating))/;
const STILL_PREGNANT =
  /\b(?:still (?:pregnant|expecting|am)|i'm (?:still )?(?:pregnant|expecting)|i am (?:still )?(?:pregnant|expecting))\b/;
const NOT_SURE = /^no(?:t)? (?:sure|idea|clue|problem|worries|comment|more)\b/;

/**
 * What their message answers: yes, no, neither, "aside" (a yes that went on to something else and
 * may belong to that), or "keep": it stays as it was. `text` is lower case, one kind of quote;
 * `topic` is what was asked about, and `ending` whether that was "did it end?". `also`: words that
 * say it again where the question was about something else (equipment-question.ts).
 */
export function answerOf(
  text: string,
  topic?: CareStatement["topic"],
  ending = false,
  also?: ReadonlySet<string>
): "yes" | "no" | "aside" | "keep" | null {
  const said = text.trim();
  if (ending && STILL_PREGNANT.test(said) && !/\b(?:not|no longer|never)\b|n't\b/.test(said)) return "keep";
  const yes = YES.exec(said);
  if (!yes) return NO.test(said) && !NOT_SURE.test(said) && !NO_BUT_YES.test(said) ? "no" : null;
  const clinician = topic?.startsWith("clinician_") === true;
  // "She does" may be a wife, and may be the dietitian the question was about.
  const rest = clinician ? yes[1].replace(/\b(?:she|he)\b/g, "they") : yes[1];
  const [next = "", ...more] = rest
    .split(/(?:[.!?;]|,(?!\d)|\s-\s)\s*|\n+/)
    .map((part) => part.trim())
    .filter((part) => /[\p{L}\d]/u.test(part));
  if (!next) return "yes";
  // "Yes. What should I eat?": nobody says yes to a question of their own.
  if (ASKS_WHAT.test(next)) return /^\s*[.!\n]/.test(rest) ? "yes" : "aside";
  if (
    !(ending && next.split(/\s+/).every((word) => ENDED.has(word) || SAYS_IT_AGAIN.has(word) || A_NUMBER.test(word))) &&
    YES_BUT.test(next)
  )
    return null;
  const again = next
    .split(/\s+/)
    .every(
      (word) =>
        A_NUMBER.test(word) ||
        SAYS_IT_AGAIN.has(word) ||
        also?.has(word) ||
        (clinician && WHO_SAID.has(word)) ||
        (ending && ENDED.has(word))
    );
  if (!again || REQUEST.test(next)) return "aside";
  // "Yes, 14 weeks, but I lost it."
  return more.length && YES_BUT.test(more[0]) && !ASKS_WHAT.test(more[0]) ? null : "yes";
}

// ---- a yes that takes a protection away --------------------------------------------------

const one = (...sources: string[]): RegExp => new RegExp(`^(?:${sources.join("|")})$`);
const YES_WORD =
  /^(?:(?:oh|um|uh|well|haha|lol|ha|omg)[ ,.!]*)*(?:yes+|yeah+|yea|yeh|yep|yup|ya|ye|yh|y|aye|sure|correct|right|true|exactly|indeed|affirmative|definitely|absolutely|that's right|thats right|you're right)\b(?!')/;
const WHEN = String.raw`(?: (?:now|today|yesterday|already|finally|for good|completely|please|thanks|thank you|last (?:night|week|month|year)|(?:a|an|\d+|a few|two|three|some) (?:days?|weeks?|months?|years?|while) ago|since (?:\w+|last \w+)))*`;
const THING = String.raw`(?:it|that|them|this|those|one|(?:the |my |an? |any )?(?:\w+ ){0,2}(?:allerg(?:y|ies)|disease|ckd|disorder|dialysis|limit|cap|number|restriction))`;
const CARER = String.raw`(?:she|he|they|(?:my|the) (?:kidney |renal )?(?:doctor|doc|dr|gp|nephrologist|dietitian|nurse|midwife|ob|specialist|consultant|care team|team))`;
/** Yes, and a word of leave. */
const LEAVE = one(
  "please",
  "thanks",
  "thank you",
  "definitely",
  "absolutely",
  "correct",
  "right",
  "exactly",
  "sure",
  "for sure",
  "100%?",
  "(?:that's|thats|you're|that is) (?:right|correct)",
  "(?:i'm|i am) sure",
  "(?:please )?(?:go ahead|do|do it|do that|do so)(?: please)?",
  "you (?:can|should|may)(?: (?:do it|do that|take it off|remove it))?"
);
/** It is over, said in so many words. */
const OVER = one(
  String.raw`(?:it's|its|it is|that's|they're|${THING} (?:is|are)) (?:all |totally |completely |fully |definitely )?(?:gone|over|done|finished|ended|lifted|removed|cleared|off)${WHEN}`,
  "(?:no longer|not any ?more)",
  String.raw`(?:i |we )?(?:don't|do not|no longer) have ${THING}(?: any ?more| after all)?${WHEN}`,
  String.raw`(?:i |i've )?never had ${THING}`,
  String.raw`(?:i'm |i am )?(?:not|no longer) allergic(?: to \w+(?: \w+)?)?(?: any ?more| after all)?${WHEN}`,
  String.raw`(?:i'm |i am )?(?:not|no longer) on (?:it|dialysis)(?: any ?more)?${WHEN}`,
  String.raw`(?:i'm |i am )?off (?:it|dialysis)${WHEN}`,
  String.raw`(?:i |i've |we |we've )?(?:stopped|finished|quit|outgrew|outgrown|grew out of)(?: (?:it|dialysis|breast ?feeding|nursing))?${WHEN}`,
  String.raw`(?:i'm |i am )?done(?: with (?:it|dialysis|breast ?feeding|nursing))?${WHEN}`,
  String.raw`(?:please )?(?:take|remove|delete|drop|clear|lift|stop)(?: (?:it|them|that|using it|following it|the \w+(?: allergy)?))(?: off)?(?: please)?${WHEN}`,
  String.raw`${CARER} (?:has |have )?(?:lifted|removed|dropped|stopped|ended|cancelled|took off) (?:it|that|the (?:\w+ )?(?:limit|number|cap))(?: off)?${WHEN}`
);
const NUMBERS_ARE_FINE = one(
  String.raw`(?:i'm |i am )?(?:fine|ok|okay|good|comfortable) with (?:it|them|that|numbers|food numbers|the numbers)${WHEN}`,
  "show me",
  "(?:show (?:me )?)?(?:them|numbers|the numbers)(?: again)?(?: please)?"
);
/** "She does", for a number their care team changed; the number itself is checked apart. */
const THEY_DO = one(
  "(?:please )?use (?:it|that|that one|that number)(?: please)?",
  String.raw`${CARER} (?:do|does|did|said so|says so|told me(?: so| that)?|said that|changed it|raised it|lowered it|confirmed it|wants? (?:that|it)|set (?:it|that))${WHEN}`
);
const ITS_THE_AGE = one(
  "i am",
  "i'm",
  "just turned",
  "last (?:week|month|year)",
  "today",
  "(?:i'm|i am|i turned|just turned|turned) \\d{1,2}(?: now| today| years old| already)*"
);
/** It stands. */
const STANDS =
  /\b(?:still|stil|keep|leave (?:it|them|that)|stays?|remains?|holds?|stands?|allergic|allergy|have it|have (?:kidney|ckd|one)|do have|on it|on dialysis|stage|epi ?pen|same|as before)\b/;
const NOT_ANY_MORE =
  /\b(?:not|no longer|never|any ?more|gone|off|stopped|outgr\w+|over|lifted|used to|don't|isn't|doesn't|cleared|cured|remove|delete)\b/;

/**
 * The answer to a question whose yes takes a protection away: "yes" only when bare or saying the
 * same again, "no" when it says the thing still stands, else "aside" (asked once more) or null.
 */
export function answerToLoosening(text: string, asked: CareStatement): "yes" | "no" | "aside" | null {
  const said = text.trim();
  const plain = (part: string): string =>
    part
      .replace(/[^\p{L}\p{N}'%, ]+/gu, " ")
      .replace(/\b(?:pls|plz|plss)\b/g, "please")
      .replace(/\s+/g, " ")
      .trim();
  const theirs = asked.state === "on" && asked.topic.startsWith("clinician_");
  const n = asked.kcal?.kcal ?? asked.protein?.g_per_kg ?? asked.protein?.g_per_day ?? asked.age;
  const again = (part: string): boolean => {
    // The number they were asked about, or none: any other is not a yes to it.
    const other = [...part.replace(/(\d),(\d{3})/g, "$1$2").matchAll(/\d+(?:\.\d+)?/g)].some(
      (hit) => Number(hit[0]) !== n
    );
    if (other && (theirs || asked.topic === "age")) return false;
    if (LEAVE.test(part)) return true;
    if (asked.topic === "age") return ITS_THE_AGE.test(part);
    if (theirs)
      return (
        THEY_DO.test(part) ||
        /^(?:(?:it's|its|at least|at most|up to|now) )*\d[\d.,]* ?(?:g|grams?|k?cals?|calories)?(?: (?:of protein|a day|per day|per kg|daily|now))*$/.test(
          part
        )
      );
    return asked.topic === "food_numbers" ? NUMBERS_ARE_FINE.test(part) : OVER.test(part);
  };
  const lead = YES_WORD.exec(said);
  const rest = lead ? said.slice(lead[0].length) : said;
  const parts = rest
    .split(/(?:[.!;:]|,(?!\d)|\s[-\u2013\u2014]\s?)\s*|\n+/)
    .map(plain)
    .filter((part) => /[\p{L}\d]/u.test(part));
  if (lead && !/\?/.test(rest) && parts.every(again)) return "yes";
  if (!lead && parts.length > 0 && !/\?/.test(said) && !theirs && parts.every((part) => OVER.test(part))) return "yes";
  if (STANDS.test(said) && !NOT_ANY_MORE.test(said)) return "no";
  if (lead) return "aside";
  if (!NO.test(said) || NOT_SURE.test(said)) return null;
  // "No, it's gone" says two things.
  return /^(?:no|nope|nah)\b[ ,.!-]*\S/.test(said) &&
    parts.some((part) => OVER.test(plain(part.replace(/^(?:no|nope|nah)\b/, ""))))
    ? "aside"
    : "no";
}

/** An offer a "yes" would take up, wherever in the reply it stands. */
const OFFERS =
  /\b(?:(?:do you |would you )?(?:want|like) me to|(?:shall|should|can|could) i|would you like|do you want|let me know if|say the word|just say (?:yes|so|go)|if you(?:'d| would)? (?:like|want|prefer)\b[^.!?]*\b(?:i can|i could|i'll|we can|i will)|(?:i can|i could|i'll|we can|happy to|glad to)\b[^.!?]*\bif you(?:'d| would)? (?:like|want|prefer))\b/i;
const ASKING = /\?[^\p{L}\d]*$/u;
/** A list or a quote holds questions for somebody else, to put to a doctor say. */
const NOT_TO_THEM = /^\s*(?:[-*\u2022>]|\d+[.)])\s|["\u201c\u201d]/;

/**
 * A reply without what it asks or offers them itself, so the one care question is the one a "yes"
 * answers: an offer anywhere, and any question it ends on together with what hangs on its answer.
 */
export function withoutOwnQuestions(reply: string): string {
  const lines = reply.split("\n");
  let last = lines.length - 1;
  while (last >= 0 && !lines[last].trim()) last--;
  for (let at = last; at >= 0; at--) {
    if (NOT_TO_THEM.test(lines[at])) {
      if (at === last) last = -1;
      continue;
    }
    const kept: string[] = [];
    for (const sentence of lines[at].split(/(?<=[.!?])\s+/)) {
      const offer = OFFERS.test(sentence.replace(/\u2019/g, "'"));
      if (ASKING.test(sentence) && (offer || at === last)) break;
      if (!offer) kept.push(sentence);
    }
    lines[at] = kept.join(" ");
    // It was all question: the reply now ends on the line before.
    if (at === last && !lines[at].trim()) do last--; while (last >= 0 && !lines[last].trim());
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
