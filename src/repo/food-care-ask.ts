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
import { type CareStatement, childDaysIn, withoutMonth } from "./food-care-words.js";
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
  /^(?:(?:oh|um|uh|well|haha|lol|ha|omg)[ ,.!]*)*(?:(?:yes+|yeah+|yep|yup|yea|ya|aye|exactly|indeed|sure am|you did|that's right|you're right|affirmative)\b|(?:correct|right|true|i am|i do|i have|it was|it is|she does|he does|they do)(?=[.! ]*$))(.*)$/s;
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

// ---- a yes to "should I take the pregnancy off your record?" -------------------------------

/** An end, a birth or a loss in their own words, however short. */
const SPEAKS_OF_AN_END =
  /\b(?:lost (?:it|her|him|them|(?:the|our|my) (?:baby|babies|twins|pregnancy|little one))|miscarr\w*|still ?born|still ?birth|(?:didn't|did not) make it|(?:was|is|were) born|gave birth|(?:had|delivered) (?:it|her|him|them|(?:the|our|my) (?:baby|twins))|(?:baby|babies|twins|she|he) (?:came|arrived|died|passed)|abortion|terminat(?:ed|ion)|ectopic|no heartbeat|(?:not|isn't) any ?more|no longer|stopped|weaned)\b/;
const SPEAKS_OF_A_LOSS =
  /\b(?:lost (?:it|her|him|them|(?:the|our|my) (?:baby|babies|twins|pregnancy|little one))|miscarr\w*|still ?born|still ?birth|(?:didn't|did not) make it|died|passed away|(?:she|he|baby|babies|twins) passed|ectopic|no heartbeat)\b/;
const BIRTH_OR_LOSS = new RegExp(
  String.raw`${SPEAKS_OF_A_LOSS.source}|\b(?:gave birth|(?:was|were) born|delivered (?:her|him|them)|baby (?:came|arrived))\b`
);
const NOT_NOW = /^(?:no[ ,.]+)?(?:(?:i'm |i am )?not any ?more|it(?:'s| is| has)? (?:ended|over))\b/;
const SOMEBODY_ELSE = /\b(?:sister|wife|partner|friend|girlfriend|cousin|daughter|colleague|neighbou?r|dog|cat)\b/;
const NOT_LOST = /\b(?:haven't|hasn't|have not|has not|never|didn't|did not) (?:lost|lose|miscarr\w*|stopped|weaned|had)\b/;
/** Words that belong to the pregnancy or the baby, so what holds them is no separate request. */
const ABOUT_IT =
  /\b(?:lost|loss|losing|lose (?:it|her|him|them)|her|him|baby|babies|twins?|born|birth|deliver\w*|miscarr\w*|still ?born|pregnan\w*|section|heartbeat|terminat\w*|abortion|ended|gone|any ?more|no longer|passed|died|sad\w*|bleed\w*|bled|cope|griev\w*|wean\w*|stopped|breast ?feed\w*|nursing)\b/;
const A_REQUEST =
  /^(?:(?:and|also|but|then|now|ok|okay|so|please|hey|btw)\b[ ,]*)*(?:(?:can|could|would|will) (?:you|we|i)|log|add|show|plan|swap|update|draft|suggest|remind|build|track|check|skip|tell me|make (?:me|my|a)|give me (?!a (?:min|sec|mo))|let's|what(?:'s| should| can| do| does| is| are| about)|how (?:do|does|did|much|many|is|are|should|about|was)|which|should i|when (?:should|do|can|is))\b/;
const COURTESY = String.raw`(?: (?:sorry|lol|haha|please|thanks|thank you|at all|after all|actually|to begin with|in the first place))*`;
const TAKE_IT_OFF = one(
  String.raw`(?:please |just )*(?:take|remove|delete|drop|clear) (?:it|that|this|(?:the |my )?(?:pregnancy|breast ?feeding))(?: (?:off|out|away|back))?(?: (?:from |of )?(?:my |the )?(?:record|file|profile))?${COURTESY}`
);
const NEVER_SO = one(
  String.raw`(?:sorry |oops |no |lol )*(?:i |it |that |this )?never (?:was|were|have been|am)(?: (?:so|true|pregnant|expecting|breast ?feeding|nursing))?${COURTESY}`,
  String.raw`(?:i |i've )?(?:was never|wasn't|was not|have never been|haven't been|never been|never) (?:pregnant|expecting|breast ?feeding|breast ?fed|nursing)${COURTESY}`,
  String.raw`(?:sorry |oops |no |lol )*(?:(?:it|that|this) (?:was|is) |it's |that's |its |thats |just |you(?:'ve got| have|'ve) )*(?:a |the |my )?(?:wrong person|typo|mistake|mix[ -]?up|misunderstanding|false alarm|autocorrect|wrong|not me|not true|not right|not correct|(?:someone|somebody) else)${COURTESY}`,
  String.raw`(?:sorry |oops )*(?:it was (?:about )?|it's |i meant |i was talking about |that was |that's )my (?:sister|wife|partner|friend|girlfriend)${COURTESY}`,
  String.raw`(?:sorry |oops )*i (?:mistyped|misspoke|never said (?:that|it|so))${COURTESY}`
);
const NOT_PREGNANT = one(String.raw`(?:(?:i'm|i am) not|(?:(?:i'm|i am) )?not (?:actually )?(?:pregnant|expecting))${COURTESY}`);
const PLAIN_YES = one("yes+", "yeah", "yep", "yup", "sorry", "oops", "lol", "haha");
const UNSURE = one("(?:i (?:think|guess|suppose)|maybe|probably|perhaps|not sure|i'm not sure|i don't know|idk)(?: so)?");
/** A yes taken straight back, or one about the weeks or the number: the condition itself stands. */
const NOT_THE_CONDITION = one(
  String.raw`(?:(?:i mean|i meant|wait|actually|well|oh|hold on|sorry) )*(?:no|nope|nah)(?: (?:no|wait))*`,
  String.raw`(?:(?:the|my|your|those|these) )?(?:weeks?|dates?|due date|numbers?|calories|protein|target)(?:(?:'s| is| are| was| were|'re) )(?:all )?(?:wrong|off|not right|too (?:high|low))`,
  String.raw`(?:wrong|not the right) (?:weeks?|dates?|due date|numbers?)`,
  String.raw`(?:(?:i'?m|i am|it's|its|actually|only|now|about|more like) )*\d{1,2}(?: weeks?|w)(?: (?:along|pregnant|in|now))*(?: (?:and )?not \d{1,2}(?: weeks?)?)?`,
  String.raw`(?:i'?m |i am |it's |its )?due (?:in|on|by) .+`
);
const STILL_SO =
  /\bstill (?:am|pregnant|expecting|so|is|do|true|there|breast ?feeding|nursing|feeding|pumping)\b|\bstill$|^(?:please )?(?:keep|leave) (?:it|that|them)\b|^(?:it|that) (?:stays|stands|holds)\b/;

/**
 * The answer to "should I take the pregnancy (or breastfeeding) off your record?", asked after
 * "that's not right". Only a bare yes, "take it off" or words that say it never was so are a
 * mistake. A yes with anything else about it may be a birth or a loss: it is an ending and keeps its
 * protection. "aside": the yes went on to something plainly separate.
 */
export function answerToNotedByMistake(
  text: string,
  topic: CareStatement["topic"]
): { is: "mistake" | "ended" | "aside" | "no" | null; yes: boolean; loss: boolean } {
  const said = text.trim();
  const lead = YES_WORD.exec(said);
  const rest = lead ? said.slice(lead[0].length) : said;
  const parts = rest
    .split(/(?:[.!?;:,]|\s[-\u2013\u2014]\s?)\s*|\n+|\s(?=and (?:can|could|log|add|show|what|how|plan|swap|make|give|tell|then|also)\b)/)
    .map((part) =>
      part
        .replace(/[^\p{L}\p{N}' -]+/gu, " ")
        .replace(/\b(?:pls|plz|plss)\b/g, "please")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter((part) => /[\p{L}\d]/u.test(part));
  // With no yes before it, only a birth or a loss of their own, in a few words, answers the question.
  const about = endRead(rest);
  const goesOn = about?.is === "goes_on" && topic === "pregnancy";
  const end =
    !goesOn &&
    !NOT_LOST.test(said) &&
    (lead
      ? SPEAKS_OF_AN_END.test(said)
      : topic === "pregnancy" &&
        said.split(/\s+/).length <= 8 &&
        (NOT_NOW.test(said) || (BIRTH_OR_LOSS.test(said) && !SOMEBODY_ELSE.test(said))));
  const is = (answer: "mistake" | "ended" | "aside" | "no" | null) => ({
    is: answer,
    yes: lead != null,
    loss: answer === "ended" && SPEAKS_OF_A_LOSS.test(said) && !NOT_LOST.test(said),
  });
  const never = (part: string): boolean =>
    TAKE_IT_OFF.test(part) || NEVER_SO.test(part) || (topic === "pregnancy" && NOT_PREGNANT.test(part));
  if (end) return is("ended");
  // "A miscarriage scare, all good": nothing ended.
  if (goesOn) return is(lead ? "aside" : "no");
  if (parts.some((part) => STILL_SO.test(part)) && !/\b(?:not|no longer|never)\b|n't\b/.test(said)) return is("no");
  if (lead && parts.some((part) => NOT_THE_CONDITION.test(part))) return is("no");
  if (!lead) {
    if (parts.length && !/\?/.test(said) && parts.every(never)) return is("mistake");
    if (parts.length && parts.every((part) => OVER.test(part))) return is("ended");
    if (!NO.test(said) || NOT_SURE.test(said)) return is(null);
    // "No, take it off" says two things.
    return is(/^(?:no|nope|nah)\b/.test(said) && parts.slice(1).some((part) => never(part) || OVER.test(part)) ? "aside" : "no");
  }
  const agrees = (part: string): boolean => LEAVE.test(part) || never(part);
  const separate = (part: string): boolean => (A_REQUEST.test(part) || UNSURE.test(part)) && !ABOUT_IT.test(part);
  // "Yes, sorry" alone is not taken for a mistake: it may be the hardest thing to say.
  if (!/\?/.test(rest) && parts.every((part) => agrees(part) || PLAIN_YES.test(part)))
    return is(parts.some((part) => /^(?:sorry|oops)$/.test(part)) && !parts.some(never) ? "ended" : "mistake");
  if (parts.every((part) => agrees(part) || PLAIN_YES.test(part) || separate(part))) return is("aside");
  return is("ended");
}

// ---- a yes to "are you pregnant?" that says more ------------------------------------------

const BABY = /\b(?:boy|girl|baby|babies|he|she)\b/;
const ARRIVED =
  /\b(?:(?:he|she|they|baby|twins|boy|girl)(?:'s| is|'re| are| has| have)? (?:(?:now|just|finally|already|both|all) )*(?:here|arrived|came)|(?:finally|now) here|born|gave birth|delivered|arrived)\b/;
/** On the way, or somebody else's. */
const NOT_YET =
  /\b(?:due|expecting|having|kick\w*|mov(?:es|ing)|grow\w*|any (?:day|time|minute)|on the way|coming|yet|soon|wait\w*|until|till|still(?! ?(?:born|birth))|not|no|never|maybe|might|if|think|guess|wish|kidding|joking|jk)\b|n't\b/;
const ANOTHERS =
  /\b(?:sister|wife|partner|friend|girlfriend|cousin|daughter|son|colleague|neighbou?r|mom|mum|mother|dad|father|grand\w+|gran|nan|uncle|aunt|brother|husband|dog|cat|doctor|doc|midwife|nurse)(?:'s)?\b/;
/** "We lost our son" is theirs. */
const LOST_A_CHILD = /\b(lost (?:our|my)) (?:son|daughter)\b/g;
export const aboutAnother = (said: string): boolean => ANOTHERS.test(said.replace(LOST_A_CHILD, "$1 baby"));

/**
 * How a sentence speaks of a pregnancy that is over: the one place that tells one that ended from
 * one that did not, may not, or ended before this. "over" counts only where a part of it says that
 * and nothing else ("we lost her at 22 weeks"): with a word in it that is not known the end is
 * "unclear", since "no heartbeat issues" and "a miscarriage scare" hold the same words.
 */
export interface EndRead {
  is: "over" | "unclear" | "earlier" | "another" | "not" | "goes_on";
  loss: boolean;
}
const LOST =
  /\b(?:lost (?:it|her|him|them|(?:the|our|my) (?:baby|babies|twins|pregnancy|little one|boy|girl)(?! (?:weight|bump|belly)))|miscarr\w+|still ?born|still ?birth|born (?:sleeping|asleep|still)|(?:didn't|did not) make it|(?:she|he|baby|babies|twins|they) (?:died|passed)(?: away)?|no heart ?beat|ectopic(?: pregnancy)?|chemical pregnancy|blighted ovum|(?:wasn't|isn't|not) viable)\b/;
const OVER_NOW =
  /\b(?:(?:not|no longer) pregnant any ?more|no longer pregnant|ended|over(?! \d)|terminat\w+|abortion|gave birth|delivered|born|arrived|(?:he|she|they|baby|twins|boy|girl)(?:'s| is|'re| are| has| have)? (?:(?:now|just|finally|already|both|all) )*(?:here|came)|(?:finally|now) here|had (?:it|him|her|them|(?:the|our|my) (?:baby|twins))|i was \d{1,2} ?(?:weeks?|w)|stopped at \d{1,2} ?(?:weeks?|w))\b/;
/** What may stand beside it and leave it as plain as it was. */
const BESIDE_IT = words(`
  i i've we we've he she it it's they that that's this he's she's was were is are am have has had been a an the our my
  and so then but just sadly unfortunately sorry yes baby babies twins little one boy girl healthy pregnancy pregnant at in
  on about around almost of by week weeks day days month months year years ago yesterday today tonight last this night
  morning early late already now finally monday tuesday wednesday thursday friday saturday sunday away both here him her
  them emergency section there i'm scan appointment ultrasound checkup two three four five six seven eight nine ten few couple`);
const ENDED_BEFORE = /\b(?:last year|years?|in (?:19|20)\d\d)\b/;
/** Another pregnancy than the one on record. */
const ANOTHER_ONE =
  /\b(?:after|before(?= (?:this|that|her|him)\b|$)|previous\w*|earlier (?:one|pregnancy|loss)|first|another|once|last (?:time|pregnancy|one)|two|three|several)\b(?! (?:days?|weeks?|months?|years?)\b)/;
/** "Delivered a presentation", "delivered packages": a thing, and no word of a child or a time. */
const DELIVERED = /\bdelivered (?:(?:an?|the|my|our|some|this|that) (\w+)|(\w+s)\b)/;
const A_CHILD_OR_ORDER = /^(?:\d+\w*|child\w*|kids?|sons?|daughters?|first(?:born)?|second|third|fourth|fifth)$/;
const deliveredSomethingElse = (part: string): boolean => {
  const what = DELIVERED.exec(part);
  const word = what?.[1] ?? what?.[2];
  return word != null && !BESIDE_IT.has(word) && !A_CHILD_OR_ORDER.test(word) && !/\b(?:baby|babies|boys?|girls?|twins|triplets|child|son|daughter)\b/.test(part);
};
const NEGATED = /\b(?:not|no|never|neither|nor|without)\b|n't\b/;
/** It goes on, or was only feared, wherever in the sentence that is said. */
const GOES_ON =
  /\b(?:scares?|scared|threatened|worr\w+|afraid|fear\w*|risks?|might|may be|if|avoid\w*|nearly|hopefully|hoping|all (?:good|fine|well|okay|ok|clear)|(?:is|are|was|were|'s|'re|doing|looks?|looking|feel\w*|and|but|growing) (?:(?:all|now|doing|so|very|really) )*(?:good|great|fine|well|ok|okay|healthy|perfect|strong|amazing)|still (?:pregnant|expecting|am|here|going|on|moving|kicking|there)|kick\w*|growing|due|keep(?: it)?|(?:this|current) (?:one|pregnancy)|rainbow|bed ?rest|issues?|problems?|yet|any day|on the way|coming soon|passed (?:the|all|his|her|my)|lol|haha)\b/;

export function endRead(text: string): EndRead | null {
  const parts = text
    .replace(LOST_A_CHILD, "$1 baby")
    .split(/[.,;:!?\n]+|\s[-\u2013\u2014]\s|\b(?:but|although|and)\b/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  let read: EndRead | null = null;
  for (const part of parts) {
    const loss = LOST.test(part);
    const said = (loss ? LOST : OVER_NOW).exec(part)?.[0];
    if (!said || (said === "delivered" && deliveredSomethingElse(part))) continue;
    const beside = part.replace(said, " ");
    const plain = beside.split(/\s+/).every((word) => !word || BESIDE_IT.has(word) || A_NUMBER.test(word));
    const is = GOES_ON.test(text) ? "goes_on" : NEGATED.test(beside) ? "not" : ANOTHER_ONE.test(beside.trim()) ? "another" : ENDED_BEFORE.test(beside) ? "earlier" : plain ? "over" : "unclear";
    // What it says did not happen, or goes on, outweighs the rest, and a loss outweighs a birth.
    if (is === "goes_on" || is === "not") return { is, loss };
    if (!read || (loss && !read.loss) || (loss === read.loss && is === "over")) read = { is, loss };
  }
  return read;
}

/**
 * What a yes with the weeks in it says besides: a loss (or what may be one), a baby that is here or
 * a pregnancy that ended, or a baby that may be here ("38 weeks, healthy boy"). Any of them is asked about; the pregnancy stands until they answer.
 */
export function saidBesidesTheWeeks(rest: string, weeks: number): "loss" | "unclear" | "arrived" | "baby" | null {
  if (aboutAnother(rest)) return null;
  const end = endRead(rest);
  if (end?.loss) return end.is === "over" ? "loss" : end.is === "unclear" ? "unclear" : null;
  if (end?.is === "over" && /\b(?:ended|over|terminat\w+|abortion|gave birth|born|delivered)\b/.test(rest)) return "arrived";
  // Before this a boy is most likely news from a scan.
  if (weeks < BORN_FROM_WEEK || NOT_YET.test(rest)) return null;
  return ARRIVED.test(rest) ? "arrived" : BABY.test(rest) ? "baby" : null;
}
const BORN_FROM_WEEK = 34;

// ---- a no that puts something right ---------------------------------------------------------

/** What an answer says after its "no". */
export const afterNo = (said: string): string =>
  said.replace(/^\W*(?:(?:oh|um|uh|well|sorry|no|nope|nah|wrong|incorrect|actually|wait)\b[ ,.!-]*)+/, "").trim();
/** It is a no after all, or it is over. */
const REALLY_NOT =
  /\b(?:not|no|never|none|stopped|weaned|finished|done|fine|healthy|normal|she|he|her|his|they|if)\b|n't\b/;
/** Words that belong to a yes, beside a "no": which of the two, only they can say. */
const PUTS_RIGHT: Partial<Record<CareStatement["topic"], RegExp>> = {
  pregnancy:
    /\b(?:\d{1,2} ?(?:weeks?|w|months?)|(?:one|two|three|four|five|six|seven|eight|nine) months?|trimester|along|due)\b|^\d{1,2}\W*$/,
  breastfeeding: /\b(?:pump\w*|express\w*|at night|combo|mixed|(?:half|some|part\w*) |sometimes|(?:weeks?|months?) old)/,
  ckd: /\b(?:stage|early|mild|moderate|e?gfr)\b/,
  dialysis: /\b(?:peritoneal|h[ae]+mo\w*|at home|(?:once|twice|\d|two|three|four) ?(?:x|times)? ?(?:a|per) week)\b/,
  eating_disorder:
    /\b(?:anorexi\w*|bulimi\w*|bing\w*|purg\w*|arfid|orthorexi\w*|disordered|recover\w*|(?:years?|long time) ago|as a (?:teen\w*|kid))\b/,
};
const A_STAGE = /^(?:(?:it's|i'm|i have|only|just|at|now|ckd|kidney disease|at) )*stage (?:[1-5][ab]?|one|two|three|four|five)(?: (?:now|ckd|kidney disease))*\W*$/;

/**
 * What a "no" to a question about something that protects them says besides: "yes" (the thing holds,
 * a detail was wrong), "aside" (that, or a real no: asked once more), a pregnancy that is over
 * ("ended", "loss", or "earlier loss" where the words themselves put it years back), or a plain "no".
 */
export function noThatCorrects(said: string, topic: CareStatement["topic"]): "yes" | "aside" | "ended" | "loss" | "earlier loss" | "no" {
  // "It's stage 2, not 3."
  const rest = afterNo(said).replace(/[ ,]*\bnot \d(?=\W*$)/, "");
  if (!rest || aboutAnother(rest) || /\b(?:no longer|not any ?more|no (?:baby|pregnan\w+|birth|loss))\b/.test(said)) return "no";
  if (topic === "pregnancy") {
    if (NOT_PREGNANT_AT_ALL.test(rest)) return "no";
    // The month is only its date.
    const end = endRead(withoutMonth(rest));
    if (end?.is === "earlier" && end.loss) return "earlier loss";
    if (end) return end.is === "earlier" || end.is === "another" ? "no" : end.is === "not" || end.is === "goes_on" ? "aside" : end.loss && end.is === "over" ? "loss" : "ended";
    // "No, 22 weeks, she is doing great", "no, I'm not sure how far".
    if (/^(?:it's |i'm |about )*\d{1,2} ?(?:weeks?|w)\b/.test(rest) && GOES_ON.test(rest)) return "aside";
    if (/\b(?:not sure|don't know|no idea|unsure) (?:exactly )?(?:how (?:far|many)|when|what week|of the (?:weeks|date))/.test(said)) return "aside";
    // "I'm not 14 weeks" says the number is wrong, "I'm not pregnant" says it all.
    if (/\bnot (?:\w+ )?\d/.test(said) && !/\bpregnant\b/.test(rest)) return "aside";
    if (/\b(?:period|late|post ?-?partum|pp)\b/.test(rest)) return "no";
  }
  if (REALLY_NOT.test(rest)) return "no";
  if (topic === "ckd" && A_STAGE.test(rest)) return "yes";
  return PUTS_RIGHT[topic]?.test(rest) ? "aside" : "no";
}
const NOT_PREGNANT_AT_ALL = /\b(?:not|never|wasn't|isn't) (?:(?:actually|even|currently|been|was) )?(?:pregnant|expecting)\b(?! with\b)/;
/** "That's wrong" may be about taking it off. */
const WRONG = /\b(?:wrong(?! person)|not (?:true|right|correct))\b/;
const BARE_NO = /^\W*(?:(?:oh|um|uh|well|sorry|no|nope|nah|thanks|thank you)\b\W*)+$/;
const LONGER_AGO = one(
  String.raw`(?:(?:it|that)(?:'s| was| has| is)? |it's been |been |more like |about |over |almost |nearly |at least |(?:way |much |a lot )?more than )*(?:(?:\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|a few|a couple(?: of)?|several|many) (?:days?|weeks?|months?|years?)(?: ago| now| back)?|(?:way |much |a lot |a while )?(?:longer|earlier|before|long)(?: (?:ago|than that|that|then))?|(?:ages|a while|a long time)(?: ago)?|last (?:week|month|year|spring|summer|fall|autumn|winter))`
);
const NEVER_IT_WAS = one(
  "(?:i'm|i am) not",
  "i never was",
  String.raw`(?:(?:that|it)(?:'s| was| is) )?(?:an? |the )?(?:very )?(?:old|wrong|outdated) (?:record|note|entry|file|one)`,
  "(?:the |my )?test (?:was|came back|is) negative"
);

/**
 * What a "no" to "I'll take the pregnancy off your record. Did it end in the last six weeks?" says:
 * bare, "longer ago" and "I never was" take it off, an end with no date or a near one is an ending
 * ("over", with its rest), and with anything else the pregnancy stands.
 */
export function noToEndedLately(said: string): { says: "off" | "over" | "stands"; end: EndRead | null } {
  const says = (what: "off" | "over" | "stands", end: EndRead | null = null) => ({ says: what, end });
  if (BARE_NO.test(said)) return says("off");
  const rest = said.replace(/^\W*(?:(?:oh|um|uh|well|sorry|no|nope|nah)\b[ ,.!-]*)+/, "");
  // How far along they were is no end by itself, and the month of a loss is only its date.
  const bare = rest.replace(/\bi was (?:at )?\d{1,2} ?(?:weeks?|w)\b/g, "then");
  const end = LOST.test(bare) ? endRead(withoutMonth(bare)) : endRead(bare);
  if (GOES_ON.test(rest) || aboutAnother(rest) || (end && end.is !== "over" && end.is !== "earlier")) return says("stands");
  if (end) return says(end.is === "earlier" ? "off" : "over", end);
  const parts = bare
    .split(/[.,;:!?\n]+|\s[-\u2013\u2014]\s|\b(?:and|but)\b/)
    .map((part) => part.replace(/[^\p{L}\p{N}' -]+/gu, " ").trim())
    .filter(Boolean);
  // "5 months" may be how far along they are.
  if (parts.some((part) => LONGER_AGO.test(part) && !/^(?:about |over )*(?!last )\S+ (?:weeks?|months?)(?: now)?$/.test(part))) return says("over");
  const never = parts.some((part) => (NEVER_SO.test(part) && !WRONG.test(part)) || NEVER_IT_WAS.test(part)) || NOT_PREGNANT_AT_ALL.test(rest);
  return says(never ? "off" : "stands");
}
const BORN = /\b(?:(?:was|were) born|gave birth|had (?:him|her|them|the baby|the twins|my baby|our baby)|delivered|arrived)\b/;
/** A pregnancy that is on now, whatever child they speak of. */
const PREGNANT_NOW = /\b(?:pregnan\w*|expecting|again|along|trimester|due|yet|hopefully|keep|this one|another|\d{1,2} ?(?:weeks?|w)(?! (?:ago|old)))\b/;

/**
 * The clause that dates a birth in an answer to "did it end in the last six weeks?", with the days
 * where it is a child's age. Null when it speaks of none, of somebody else's, or of a loss.
 */
export function birthIn(said: string): { clause: string; days: number | null } | null {
  const own = afterNo(said);
  const text = own.replace(/\b(?:my|our) (?:son|daughter)\b/g, "the baby");
  if (ANOTHERS.test(text) || LOST.test(own) || PREGNANT_NOW.test(own)) return null;
  for (const part of own.split(/[.,;:!?\n]+|\s[-\u2013\u2014]\s|\b(?:and|but)\b/).map((p) => p.trim())) {
    const days = childDaysIn(part);
    if (days != null) return { clause: part, days };
    const birth = withoutMonth(part.replace(/\b(?:my|our) (?:son|daughter)\b/g, "the baby"));
    if (!BORN.test(birth)) continue;
    const end = endRead(birth);
    if (end?.is === "over" || end?.is === "earlier") return { clause: part, days: null };
  }
  return null;
}
/** Whether a yes with the weeks in it goes on to take it back, or to speak of somebody else. */
export const undoesIt = (rest: string): boolean => YES_BUT.test(rest) || aboutAnother(rest);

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
