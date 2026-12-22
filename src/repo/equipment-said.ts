// ============================================================================
// equipment-said.ts — is this sentence about what THEY have to train with? "My wife has 10 lb
// dumbbells", "I curled 25s yesterday", "should I get a kettlebell?" and "no dumbbells over 10 lb,
// my doctor says" all name an implement and a weight, and none of them says what is there.
//
// Pure. A clause is dropped for a reason that can be named, and one with a weight in it is kept only
// when it says whose it is or is nothing but the thing and its weight; what is left is still in
// their own words. A statement missed costs one more sentence; one wrongly kept cuts a plan.
// ============================================================================

const IMPLEMENT = "(?:dumb?bells?|db'?s?|kettlebells?|kbs?|barbells?|bb|machines?|cables?|pulleys?)";
const LIFT =
  "(?:bench(?:es|ing)?|press(?:es|ing)?|rows?|rowing|curls?|curling|fl(?:y|ye|yes|ies)|raises?|squats?|squatting|lunges?|deadlifts?|rdls?|swings?|snatch(?:es)?|cleans?|thrusters?|shrugs?|extensions?|pull ?overs?|kickbacks?|step ?ups?|thrusts?|jerks?|get ?ups?|incline)";
const PERSON =
  "(?:wife|husband|partner|girlfriend|boyfriend|gf|bf|room ?mate|flat ?mate|house ?mate|friend|buddy|mate|dad|mom|mum|father|mother|brother|sister|son|daughter|kids?|child|children|cousin|uncle|aunt|parents|neighbou?r|colleague|coworker|boss|girl|guy|lady|man|woman|someone|somebody|everyone|people|client)";

const any = (...sources: string[]): RegExp => new RegExp(sources.map((s) => `(?:${s})`).join("|"));

/** Somebody else's, unless it came to them or is there for them to use. */
const OTHERS = any(
  String.raw`(?<!\b(?:at|with|from|for|to|by|and) (?:my |the |a |our )?)\b${PERSON}\b(?:'s)?`,
  String.raw`\b(?:trainer|coach|instructor)\b`,
  String.raw`\b(?:his|her|their|your) (?:[\w.-]+ ){0,3}${IMPLEMENT}\b|\b(?:other|another|next) (?:branch|gym|location)\b`,
  String.raw`\b(?:he|she)(?:'s| has| only| just| got| owns| uses| used| does| can| was)\b`
);
const REACHES_THEM =
  /\b(?:gave (?:me|us)|got me|bought me|lent me|lend me|lets me|let me|i can use|we (?:have|share|own)|i (?:have|share|own|use)|i've got|are mine|is mine)\b/;

/** What they had. "Have had" is still there. */
const PAST =
  /\b(?:used to|once (?:had|rented|owned|lived)|before (?:the|my|we|i)|i owned|my first|before covid|back (?:then|when)|when (?:i|we) (?:first )?(?:was|were|started|began|lived|moved)|i started|started (?:out )?with|(?:old|last|previous|former) (?:gym|flat|place|apartment|house|home|job)|were|was(?! (?:given|gifted))|(?<!(?:have|has|'ve|'s) )had)\b/;

/** A set they did, a lift they are on: how much they lifted, not what there is to lift. */
const DONE = any(
  String.raw`\b(?:curled|pressed|benched|rowed|squatted|lunged|deadlifted|lifted|did|warm(?:ed)? up|hit|managed|repped|grabbed|tried|worked up|finished|failed|dropped (?:to|down)|stuck|plateau\w*|topped out|maxed out|someone took|taken|felt|feels?|feeling)\b`,
  String.raw`\b(?:went|moved|gone|jumped) (?:up |down |back )?(?:from|to \d+ ?\w* on)\b|\bwent back to\b|\bbeen (?:using|doing|lifting|curling|pressing|rowing)\b|\bgot (?:up )?to\b|\b(?:i'm|im|i am)(?: now)? (?:(?:up to|at|on|using|doing) (?:the |about )?\d|(?:lifting|curling|pressing|rowing)\b)`,
  String.raw`\bi (?:just |usually |normally |only |always |mostly )*(?:used|took|use (?:the |my |a |an )?\d|curl|press|bench|row|squat|lift|swing)|^(?:just )?used (?:the|a|an|my|\d)`,
  String.raw`\b(?:pr|pb|1rm|personal (?:best|record)|my max(?:imum)? (?:on|for|in|is)|rpe|rir|deload(?:ing)?)\b|\beach (?:side|way|arm|leg)\b|\bin each hand\b|\bcarry\b|\bwalks?\b|\bwent \d+ ?\w* to \d|^${LIFT}\s*(?:[:\-]|\d)`,
  String.raw`\b\d+ ?(?:x|×) ?\d+ (?:at|with|@)|\b\d+ sets?\b|\b\d+ reps?\b|\b(?:lb|lbs|kg|kgs|pounds|kilos) ?(?:x|×|for) ?\d`,
  String.raw`\b(?:yesterday|last (?:night|week|month|session|time|workout)|this year|earlier today)\b`
);
/** "Dumbbell bench", "cable rows": the lift. "A squat rack" and "a row machine" are things. */
const A_LIFT = new RegExp(`\\b${IMPLEMENT} (?:[a-z]+ )?${LIFT}\\b(?! (?:rack|station|machine|bench))`);
/** The heaviest they CAN lift, not the heaviest there is. */
const THEIR_STRENGTH =
  /\b(?:(?:i|you) can (?:only |just |barely )?(?:press|curl|row|bench|lift|squat|swing|manage|handle|hold|do|move|control)|can only (?:manage|lift|press|curl|handle|do|hold|row|bench|swing)|able to|strong enough|enough (?:to|for)|too (?:heavy|light|easy|hard|much)|challenging|struggl\w+|comfortable)\b/;

/** Their body, or the person who looks after it, sets the number. */
const BODY = any(
  String.raw`\b(?:doctor|doc|dr|gp|\w+ologist|physio\w*|pt|physical therapist|surgeon|chiro\w*|specialist|nurse|midwife|rehab|surgery|op|operation|injur\w+|hurts?|hurting|pain\w*|aches?|sore|flares?|settles?|heals?)\b`,
  String.raw`\b(?:can'?t|cannot|can not|couldn'?t|shouldn'?t|not (?:allowed|supposed) to|allowed|cleared|advised|told|says?|said|claims?)\b(?! (?:fit|find|afford|remember|load|add|weigh|go (?:past|beyond|over) [\d.]+ ?\w* on (?:my|the)))`,
  String.raw`\b(?:with|because of|due to|cos of|for) (?:my|this|a|the) (?:bad |dodgy |sore )?(?:shoulder|elbow|wrist|back|knee|hip|neck|hand|ankle)s?\b`,
  String.raw`\b(?:keep(?:ing)?|kept|stay(?:ing)?|limit(?:ing)?) (?:my|the|to|it|at|under|below|with)\b`
);

/** Not there yet, or not at all. */
const WISHED = any(
  String.raw`\b(?:thinking|think) (?:of|about)\b|\bwish\b|\bhop(?:e|ing) (?:to|for)\b|\bplan(?:ning)? (?:to|on)\b|\bsaving\b|\blooking (?:at|for|to|into)\b|\bconsidering\b|\bshopping\b|\bbuying\b|\border(?:ed|ing)\b|\babout to\b`,
  String.raw`\b(?:want|wanna|'d like|would like|'d love|would love|need)(?! (?:to (?:train|work|lift|build|get (?:strong|fit|lean|back))|no\b))\b`,
  String.raw`\b(?:going to|gonna|will|i'll|might|may|maybe i(?:'ll)?|maybe) (?:buy|get|order|pick up|grab|have|purchase|own)\b|\bto (?:buy|purchase)\b`,
  String.raw`\bif (?:i|we|only|you)\b|^if (?!i\b)|\braffle\b|\bwould\b|\bshould\b|\bgoal\b|\btarget\b|\baim(?:ing)?\b|\bdream\b|\bsomeday\b|\bone day\b`,
  String.raw`\b(?:don'?t|do not|not) (?:want|wanna|like)\b|\bon (?:amazon|ebay|sale|craigslist|marketplace)\b|\bfor (?:christmas|my birthday)\b|\b(?:costs?|auction)\b|\bprices?\b`
);

/** One weight among others: "the 40 lb dumbbells are always taken" says nothing of the rest. */
const ONE_OF_MANY = any(
  String.raw`\b(?:the|those|these) \d[\d.]* ?(?:kgs?|kilos?|lbs?|pounds?|s)?\b(?! (?:limit|max))`,
  String.raw`\bthere(?:'s| is| are| were)\b[^,;]*\bgym\b[^,;]*\b(?:nobody|no one|always|never|too|i)\b`
);
/** Gone, and only that pair of it: the rest is as it was. */
const PART_GONE = any(
  String.raw`\b(?:sold|left|gave away|given away|got rid of|returned|donated|broke|lost|lent|lending|swapped|traded|binned|threw (?:out|away))\b[^,;]*(?:\d|\b(?:pair|one|some|two|light|heavy|heavier|lighter)\b)[^,;]*\b${IMPLEMENT}`
);

/** Said in jest or as a wish list. */
const IN_JEST = /\b(?:santa|jk|kidding|imagine|yeah right|let me (?:just )?grab|burned)\b/;
const PLACE = "(?:gym|home|garage|basement|apartment|flat|house|place|setup|set ?up|room|shed|rack|kit|set)";
/** It says whose it is: "I've got", "my dumbbells", "at home". */
const OWNED = any(
  String.raw`\b(?:i|we)(?:'ve)? (?:(?:only|just|already|also|still|now|currently|actually|really|basically|literally) )*(?:have|got|own|gotta|bought|share|train|work ?out|lift at|can (?:only |just )?(?:load|use))\b`,
  String.raw`^(?:(?:only|just|now|also|still|finally|recently|ok|so|yeah|yep|yes|no|actually|well)[ ,]+)*(?:have|got|bought|own|picked up)\b`,
  String.raw`\b(?:my|our) (?:[\w.'-]+ ){0,3}(?:${IMPLEMENT}|${PLACE})\b|\bmine\b|\bi own\b|\bi(?:'ve)? got\b|\b(?:at|from) home\b|\bhome gym\b|\bhere\b|\bgot me\b|\b(?:bought|gave|lent) me\b`
);
/** Nothing but the thing and how heavy it goes: "dumbbells up to 25 lb, bands". */
const BARE = new RegExp(
  `^(?:${IMPLEMENT}|[\\d.,]+(?:'?s)?|\\d*(?:kgs?|kilos?|kilograms?|lbs?|pounds?)|[^\\p{L}\\d]+|${[
    "a|an|the|and|or|to|of|in|at|with|from|up|out|is|are|it|its|they|that|than|by|for|per|each|every|all|on|but|also|plus|as|x",
    "one|two|three|four|five|six|single|pairs?|sets?|total|both|between|about|around|roughly|like",
    "only|just|no|not|nothing|none|over|under|above|past|beyond|heavier|bigger|more|heaviest|biggest|lightest|light|heavy",
    "max|maxes|maximum|maxing|tops?|stops?|ends?|caps?|goes|go|going|runs?|starts?|starting|ranging|ranges?|limit|ceiling|weights?|weigh|weighing",
    "hands?|side|jumps?|steps?|increments?|intervals?|through|thru|till|now|dont|don't|doesn't|doesnt",
    "adjustable|fixed|hex|rubber|cast|iron|neoprene|vinyl|loadable|selectorized|olympic|standard|cheap|small|new|old|used|little",
    "including|included|bowflex|power ?blocks?|has|have|some|else|vest|basement|work|condo|hand|plates?|bars?|bands?|mat|rack|resistance|pull|chin|rings|worth|loaded|full|big|home|garage|apartment|hotel|office|gym|flat|bench",
    "curls?|rows?|press(?:es)?|squats?|legs?|arms?",
  ].join("|")})+$`,
  "u"
);
const A_WEIGHT = new RegExp(`\\d.*\\b${IMPLEMENT}\\b|\\b${IMPLEMENT}\\b.*\\d|\\d ?(?:kgs?|kilos?|lbs?|pounds?)\\b`);

const QUESTION =
  /^(?:(?:so|and|but|hey|hi|ok|okay|also|well|btw|quick question)[ ,:]+)*(?:should|shall|what|whats|what's|how|which|where|who|why|(?:is|are|was|were) (?:a|an|the|it|its|my|this|that|these|those|there|\d)|(?:do|does|did|can|could|would|will|have) (?:i|you|we|u|it|they|my|the|a|\d))\b/;

/** A reason to leave the clause out that can be named. */
const marked = (clause: string): boolean =>
  (OTHERS.test(clause) && !(REACHES_THEM.test(clause) && !/\b(?:trainer|coach|instructor)\b/.test(clause))) ||
  PAST.test(clause) ||
  DONE.test(clause) ||
  A_LIFT.test(clause) ||
  THEIR_STRENGTH.test(clause) ||
  BODY.test(clause) ||
  WISHED.test(clause) ||
  ONE_OF_MANY.test(clause) ||
  PART_GONE.test(clause) ||
  IN_JEST.test(clause) ||
  QUESTION.test(clause);

const notTheirs = (clause: string): boolean =>
  marked(clause) || (A_WEIGHT.test(clause) && !OWNED.test(clause) && !BARE.test(clause));

/** A clause with a word of having, a limit or a list of its own does not lean on the one before. */
const STANDS_ALONE =
  /\b(?:i|we|i've|we've|my|our|mine|have|has|got|own|only|just|gym|home|garage|here|up to|max|heaviest|no|without|now)\b/;

const plain = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ")
    .trim();

/** Where a new clause starts: a stop, a turn, a comma that is not a list of weights, "and I ...". */
const CLAUSES =
  /(?<=[.!?;](?=\s|$)|\n)|(?<=,)(?!\s*(?:and |or )?\d)|\s(?=(?:but|though|although|because|cause|cos|so|except)\s)|\s(?=and (?:i|i'm|i've|im|we|we've|my wife|my husband|he|she|now)\s)/i;

/** Heard, read or joked, and nothing to ask about. */
const NOT_SERIOUS =
  /\b(?:news|tv|movie|video|listing|brochure|advert|ad|article|(?<!(?:so|don'?t|just|can) )program(?:me)?|record|competition|rumou?r|prefer|rather|rule|this week|tmrw|tomorrow|next year|stolen|slipped|punched|toe|heard|saw|seen|wow|one of the|history|recall\w*|store|shop|body ?weight|traded|yrs?|years?|workouts?)\b|\p{Extended_Pictographic}/u;

const clauseOf = (part: string): string =>
  plain(part).replace(/^(?:but|and|so|though|although|because|cause|cos|except)\s+/, "");

/** Where it is, that it is all there is, or where it ends. */
const SPEAKS_OF_WHAT_THERE_IS =
  /\d ?(?:kgs?|kilos?|lbs?|pounds?)?,? (?:and |& )?\d+ ?(?:kgs?|kilos?|lbs?|pounds?|s\b)|\b(?:(?:from|between|to|thru) \d+|own|mine|kept|whole|just|largest|biggest|highest|no higher|any other|not have|dont have|don't have|last pair|adjust|enough|only|nothing else|nothin else|nothing (?:heavier|bigger|over)|no (?:other|more|bigger|heavier)|that'?s (?:it|all|the lot|every\w*)|thats (?:it|all)|the lot|all (?:in|there is|i have)|full list|end of story|full stop|fully (?:loaded|stacked)|stops?|quits?|dies?|ends?|end|finish(?:es)?|caps?|taps? out|tops?|max(?:es|ed)?|reach(?:es)?|goes?|heaviest|the most|up to|garage|closet|basement|shed|flat|under the bed|couch|den|trunk|roof|lid|lonely|inventory|dial|selectable|loadable|apiece|a (?:hand|side)|each|altogether|all in|counting|run out|quits?|through|until|every (?:last )?plate|with (?:my|the|all my) \w*plates)\b/;

/** Nothing in the message marks a weight in it as somebody else's, past, lifted, wished for or a limit of the body. */
export const nothingSaysOtherwise = (text: string): boolean =>
  !text.includes("?") &&
  (OWNED.test(plain(text)) || SPEAKS_OF_WHAT_THERE_IS.test(plain(text))) &&
  text
    .split(CLAUSES)
    .filter((part) => part?.trim())
    .every((part) => !marked(clauseOf(part)) && !NOT_SERIOUS.test(part.toLowerCase()));

/**
 * The parts of `text` that say what they have, in their words and order; null when none do.
 * Untouched text comes back exactly as it was.
 */
export function whatTheySayTheyHave(text: string): string | null {
  const parts = text.split(CLAUSES).filter((part) => part?.trim());
  const kept: string[] = [];
  let before: "theirs" | "not" = "theirs";
  parts.forEach((part) => {
    const clause = clauseOf(part);
    const asked = /\?\s*$/.test(clause);
    if (asked || notTheirs(clause)) before = "not";
    else if (before === "not" && STANDS_ALONE.test(clause)) before = "theirs";
    if (before === "theirs") kept.push(part);
  });
  if (kept.length === parts.length) return text;
  const said = kept
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/^\s*(?:but|and|so|though|although|because|cause|cos)\s+/i, "")
    .replace(/[\s,;]+$/, "")
    .trim();
  return said || null;
}
