// THE SECOND READING OF A SENTENCE. food-care-words.ts takes a clause only when it understands
// every word of it, which is right for anything that loosens something and misses the way people
// really type: "ckd 3b here, wanna start weights", "nursing a 3 month old and im starving".
//
// These phrases are looked for anywhere in a sentence. In exchange each is narrow, needs nobody
// else to have been named before it, no question or "if" in front of it and no "not" beside it, and
// counts only where the strict reading of the whole message said nothing about that topic.
//
// PURE: text already normalized by food-care-words.ts in, statements out.

import { LB_PER_KG } from "./display-words.js";
import type { CareStatement, KcalNumber, ProteinBound, ProteinNumber } from "./food-care-words.js";
import { mayRuleOut, type StemPattern, stemPattern } from "./stem-pattern.js";

const PEOPLE =
  /\b(?:step ?-?(?:mom|mum|mother|dad|father|son|daughter|sister|brother|kids?|child)|half ?-?(?:sister|brother)|(?:mother|father|sister|brother|daughter|son|in)[ -]in[ -]law|in-?laws?|god(?:son|daughter|child|mother|father)|team ?mates?|class ?mates?|house ?mates?|room ?mates?|mates?|pals?|babysitter|nanny|landlord|landlady|mentor|assistant|pastor|wife|husband|partner|spouse|girlfriend|boyfriend|gf|fianc\w*|sisters?|brothers?|mother|mom|mum|father|dad|parents|aunt|uncle|cousins?|niece|nephew|grandma|grandpa|grandson|granddaughter|friends?|buddy(?:'?s)?|buddies|bestie|roommate|flatmate|neighbou?r|colleague|cowork(?:er)?|boss|clients?|patients?|coach|trainer|teacher|students?|someone|somebody|everyone|people|women|men|girls|guys|influencer|podcast|video|article|documentary|movie|show|dog|cat|puppy|cow|mare)(?:'?s)?\b/;
/** Who a parent speaks of. */
const CHILD = String.raw`(?:baby(?: girl| boy)?|newborn|infant|toddler|little (?:one|man|guy|girl)|lil (?:one|man|guy|girl)|son|daughter|kiddo|kid|twins|bub|child)`;
const NUM = String.raw`(?:\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)`;
const MONTH = String.raw`(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)`;
const CLINICIAN =
  /\b(?:doctor|doc|dr|physician|gp|pcp|nephrologist|neph|endocrinologist|endo|cardiologist|oncologist|gastroenterologist|surgeon(?:'s)?|dietitian|dietician|rd|nutritionist|specialist|clinician|midwife|obstetrician|ob|obgyn|ob-gyn|nurse practitioner|consultant|care team|medical team|renal team|transplant team|hospital|clinic)\b/;
const ED = String.raw`(?:eating disorders?|anorexia(?: nervosa)?|bulimia(?: nervosa)?|binge[ -]eating(?: disorder)?|arfid|osfed|orthorexia|ednos)`;
const ED_SHORT = String.raw`(?:an? |my )ed(?! (?:visit|doctor|nurse|physician|trip|room))`;
const CKD = String.raw`(?:ckd|(?:chronic )?(?:kidney|renal) (?:disease|failure|insufficiency))`;

const ASKS = /^(?:is|are|do|does|did|can|could|should|would|will|what|how|why|when|who|which|where)(?![\w'])/;
const SUPPOSES =
  /\b(?:if|unless|whether|imagine|pretend|suppose|wish|wonder\w*|worried|afraid|scared|might|maybe|may be|could be|think i|thought i|trying (?:for|to get)|want to (?:get|be)|hope to|looks? like|look(?:s|ing)? \w+ months|feel(?:s|ing)? like|checking for|test(?:ed|ing)? for|ruled out|rule out|jokes?|joking|kidding|used to think|keeps? saying|says i|thinks i|like an?|before i was|when i was pregnant)\b/;
const DENIES = /\b(?:not|no|never|don't|doesn't|didn't|isn't|aren't|wasn't|without|no longer)(?: \w+){0,3}$/;

/** Words that hand what follows to somebody, or to a guess. */
const HANDS_ON = /\b(?:says?|saying|said|think|thinks|thought|believe\w*|swear|hope|hoping|like)(?: that)?$/;

interface Hit {
  before: string;
  at: RegExpExecArray;
  after: string;
}

const PATTERNS = new Map<string, StemPattern>();

/** Found, and said plainly of themselves: nobody else, no "if" and no "not" in front of it. */
function theirs(sentence: string, source: string): Hit | null {
  let pattern = PATTERNS.get(source);
  if (!pattern) PATTERNS.set(source, (pattern = stemPattern(String.raw`(?<![\w'])(?:${source})(?![\w'])`)));
  const at = pattern.exec(sentence);
  if (!at) return null;
  const before = sentence.slice(0, at.index);
  const after = sentence.slice(at.index + at[0].length);
  // An earlier "if" or "not" belongs to the thought it stands in.
  const thought = before.split(/[,;:()]| - |\b(?:and|but|so|because|since|cause)\b/).pop() ?? "";
  // "Ate at my aunt's" is a place.
  if (
    PEOPLE.test(before.replace(/\b(?:at|from|to) my \w+'?s\b/g, " ")) ||
    ASKS.test(before.trim()) ||
    SUPPOSES.test(thought) ||
    DENIES.test(thought.trim())
  )
    return null;
  if (
    HANDS_ON.test(before.trim()) &&
    !CLINICIAN.test(before) &&
    !/\b(?:therapist|psychiatrist|psychologist|counsell?or)\b/.test(before)
  )
    return null;
  if (/\b(?:not|never|no longer)\b/.test(at[0])) return null;
  if (
    /^ ?(?:nurse|tech|clinic|center|centre|ward|unit|patients?|awareness|charity|research|docu\w*|risk|test|membranes?|machines?|equipment|industry|school|class|thesis)\b/.test(
      after
    )
  )
    return null;
  return { before, at, after };
}

const any = (sentence: string, ...sources: string[]): Hit | null => {
  for (const source of sources) {
    const hit = theirs(sentence, source);
    if (hit) return hit;
  }
  return null;
};

const WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};
const count = (text: string | undefined): number | null =>
  text == null ? null : /^\d+$/.test(text) ? Number(text) : (WORDS[text] ?? null);
const UNIT: Record<string, number> = { d: 1, w: 7, m: 30, y: 365 };
const daysOf = (n: string | undefined, unit: string | undefined): number | null => {
  const many = count(n);
  return many != null && unit ? many * UNIT[unit[0]] : null;
};

/** Null when they did not say. */
function agoIn(text: string): number | null {
  const said =
    /\b(\d{1,3}|an?|two|three|four|five|six|seven|eight|nine|ten) ?(day|week|wk|month|mo|year)s? (?:ago|old|postpartum|post partum|pp|out|post)\b/.exec(
      text
    );
  if (said) return daysOf(said[1], said[2]);
  if (/\b(?:yesterday|last night)\b/.test(text)) return 1;
  if (/\blast week\b/.test(text)) return 7;
  if (/\blast month\b/.test(text)) return 30;
  return /\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/.test(text) ? 3 : null;
}

// ---- one topic at a time ---------------------------------------------------------------

const MAYBE = String.raw`(?:might|may|could|can) (?:actually |even |just |well |possibly )?be`;
const GUESSES = String.raw`(?:i think|i suspect|i guess|i (?:have a )?feel(?:ing)?|pretty sure|fairly sure|almost sure|almost certain|not (?:quite )?sure (?:if|whether|yet if)|don't know (?:if|whether|yet if)|no idea if|wondering if|worried|scared|afraid|paranoid|convinced)(?: that)?`;
const PROBABLY = String.raw`(?:probably|possibly|maybe|perhaps|potentially|likely)`;
const DOUBTED = stemPattern(
  String.raw`\b(?:(?:${MAYBE}|${PROBABLY}(?: (?:i'm|i am|being))?|${GUESSES} (?:i'm|i am|i ${MAYBE}|i'm ${PROBABLY})|(?:chance|possibility) (?:that )?(?:i'm|i am|i ${MAYBE})) (?:already )?(?:${NUM} (?:weeks?|months?) )?pregnant|(?:${MAYBE}|${PROBABLY}) expecting(?= ?(?:$|[.,;!?]|a baby))|pregnant,? (?:i think|maybe|probably|possibly|perhaps|i guess|or not|not sure|don't know))\b`
);
// "Pretty sure I'm pregnant, test tomorrow": they do not know yet.
const NOT_TESTED = /\b(?:pregnancy )?test(?:ing)? (?:is )?(?:tomorrow|tonight|later|soon|this (?:week|weekend)|next week|on \w+day)\b|\b(?:take|taking|get|buy|do|doing) (?:a|the) (?:pregnancy )?test\b/;
const LATE_PERIOD = stemPattern(
  String.raw`\b(?:(?:my |^)period(?:'s| is| was|'s been)? (?:(?:like|about|now|already|almost|still|over|really|very|super|so|a) )*(?:${NUM} )?(?:few |couple |couple of )?(?:(?:days?|weeks?|wks?) )?late|late period|period (?:hasn't|has not) (?:come|shown up|started|arrived)|(?:missed|skipped) (?:my|a) period|faint (?:\w+ )?lines?)\b`
);
/** A period that is late for another reason, by their own word. */
const LATE_FOR_ANOTHER = /\b(?:pcos|irregular|always late|menopaus\w*|peri|the pill|birth control|iud|training|always|every month|not pregnant|negative|period of)\b/;
const PREGNANT_IDEA = /\bpregnant (?:with (?:ideas?|possib\w*|meaning)|pause|looking)\b|\b(?:wife|husband|partner|girlfriend|sister|daughter|friend|mom|mum|she|her|dog|cat)(?:'s)?\b/;

/** They wonder whether they are pregnant, or may be without knowing: asked, never assumed. */
export function mayBePregnant(sentence: string): boolean {
  if (PREGNANT_IDEA.test(sentence) || /\b(?:if|when|before|until|unless|not) (?:i |i'm |i am )?(?:get |got |was |were )?pregnant\b/.test(sentence.replace(/\b(?:sure|know|idea|wondering) (?:yet )?(?:if|whether) /g, " "))) return false;
  if (DOUBTED.test(sentence)) return true;
  if (/\bpregnant\b/.test(sentence) && NOT_TESTED.test(sentence)) return true;
  return LATE_PERIOD.test(sentence) && !LATE_FOR_ANOTHER.test(sentence);
}

function pregnancy(s: string): CareStatement | null {
  if (mayBePregnant(s)) return { topic: "pregnancy", state: "on", weeks: null, unsure: true };
  const born = any(
    s,
    String.raw`(?:i |i've |we |just |finally |^)(?:just |finally )?(?:had|delivered|birthed) (?:the|my|our) (?:\w+ )?(?:baby|babies|twins|little one|son|daughter)(?! shower)`,
    String.raw`(?:^|i |i've |just |and )(?:just |finally )?(?:gave|given) birth(?! to (?:an? )(?!(?:\w+ ){0,2}(?:baby|boy|girl|son|daughter|twins)))`,
    String.raw`i (?:just )?delivered(?= (?:(?:\w+ ){0,3}ago|yesterday|last|on ))`,
    String.raw`(?:my |the |had a |emergency )?c[ -]?section(?: was| on| in)?(?= .{0,20}(?:ago|yesterday|last|week|day))`,
    String.raw`(?:i'm |i am )?(?:about |only |just |almost )?${NUM} ?(?:days?|weeks?|wks?|months?|mos?) (?:postpartum|post partum|post-partum|pp|post baby|after (?:giving )?birth)`
  );
  if (born) return { topic: "pregnancy", state: "off", ended_days: agoIn(`${born.at[0]}${born.after}`) };
  // "She's here!! Born Tuesday at 4 am": may be a partner speaking.
  const arrived = any(
    s,
    String.raw`(?:^|and |was |she's here,? |he's here,? )born (?:on |last |this )?(?:\w+day|yesterday|night|week|morning|today)`
  );
  if (arrived)
    return { topic: "pregnancy", state: "off", ended_days: agoIn(`${arrived.at[0]}${arrived.after}`), soft: true };
  const lost = any(
    s,
    "no heartbeat (?:at|on|in|during) (?:the|my|our) (?:scan|ultrasound|appointment|check ?up)",
    String.raw`(?:i |we |i've |my |just )(?:just )?(?:had|have had|had to have) (?:a|an|another|my \w+) (?:\w+ )?(?:miscarriage|stillbirth|ectopic|termination|abortion|d ?(?:&|and) ?c)(?<!(?:threatened|possible|suspected|near) miscarriage)(?! (?:scare|risk))`,
    String.raw`(?:since|after|from) (?:my|our) (?:miscarriage|stillbirth|loss|ectopic)`,
    String.raw`(?:i |we )(?:just )?(?:lost|miscarried) (?:the|our|my) (?:baby|babies|pregnancy|twins)(?!'s)(?! (?:weight|fat|pounds|belly|bump|kilos|kg|lbs?|monitor|shoes|phase|food|clothes|stuff))`
  );
  if (lost) {
    const soft = /\b(?:we|our)\b/.test(lost.at[0]) ? { soft: true } : {};
    // One they chose is not called a loss.
    const loss = /\b(?:termination|abortion)\b/.test(lost.at[0]) ? {} : { loss: true };
    return { topic: "pregnancy", state: "off", ended_days: agoIn(`${lost.at[0]}${lost.after}`), ...loss, ...soft };
  }
  const on = (weeks: number | null): CareStatement => ({ topic: "pregnancy", state: "on", weeks });
  const weeks = any(
    s,
    String.raw`(?:i'm|i am|me|now|at|being) (?:now |like |about |almost |only |just |already |nearly |at )*(${NUM}) ?(?:weeks?|wks?|w)(?: and \w+ days?)? (?:pregnant|along|preggo|gestation|into (?:this|my|the) pregnancy)`,
    String.raw`^(${NUM}) ?(?:weeks?|wks?) (?:pregnant|along|preggo)`
  );
  if (weeks) {
    const n = count(weeks.at.slice(1).find(Boolean));
    if (n == null || n <= 44) return on(n);
  }
  const months = any(
    s,
    String.raw`(?:i'm|i am) (?:now |like |about |almost |nearly )*(${NUM}) months? (?:pregnant|along)`
  );
  if (months) return on(Math.round((count(months.at[1]) ?? 0) * 4.345) || null);
  const trimester = any(
    s,
    String.raw`(?:i'm|i am|me|my|entering|hit|into|in|through|^) ?(?:.{0,40} )?(first|1st|second|2nd|third|3rd) trimester`
  );
  if (trimester) {
    const from = /^(?:third|3rd)/.test(trimester.at[1]) ? 28 : /^(?:sec|2nd)/.test(trimester.at[1]) ? 14 : 4;
    return { ...on(from), at_least: true };
  }
  if (
    any(
      s,
      String.raw`(?:i'm|i am|being|found out i'm) (?:\w+ ){0,2}(?:pregnant|preggo|preggers)(?! (?:with (?:ideas|possib\w+)|looking|pause))`,
      String.raw`(?:i'm|i am) having (?:twins|triplets|a baby|a boy|a girl|another baby|my (?:first|second|third|fourth))`,
      String.raw`(?:i'm|i am) (?:carrying|growing) (?:twins|triplets|a (?:baby|human|tiny human))(?! of\b)`,
      String.raw`(?:my|this) pregnancy(?! (?:test|scare|ended|with))`,
      String.raw`my (?:baby )?bump`,
      String.raw`month (?:\d|${NUM}) of (?:my )?pregnancy`,
      "(?:have |got |with |my |^)gestational diabetes(?! (?:in|with my|years))",
      String.raw`(?:i |just )found out (?:that )?i'm expecting`
    )
  )
    return on(null);
  // May be a partner's news: food-care-learn.ts keeps it only where it can be theirs.
  if (
    !/\b(?:covid|flu|strep|drug|uti)\b/.test(s) &&
    any(
      s,
      String.raw`(?:got|had|have|a|my) (?:a )?positive (?:pregnancy )?test`,
      "(?:i'm |i am )up the duff",
      "(?:two|2|double|second) (?:pink |blue |faint )?lines?(?: (?:on|this|today)|$)",
      "(?:^|the )bump (?:is|gets|makes|won't)",
      String.raw`(?:baby|little one) on the way|like i'm carrying`,
      String.raw`(?:we're|we are|are) having (?:a|our|another) (?:\w+ )?baby`,
      String.raw`(?:pregnancy )?test (?:was|came back|is|came out) positive`,
      String.raw`(?:we're|we are|i'm|i am) expecting(?: (?:our|my|a (?:baby|boy|girl|little|second|third)|another (?:baby|one)|in|twins|again|number|baby)\b.*)?(?! \w)`,
      String.raw`(?:^|and |so )were expecting (?:our|my|a|another|twins|number|baby)\b.*`,
      String.raw`(?:my |the |our |^)?baby(?:'s| is) due`,
      String.raw`my due date is|^(?:the |and |so |ok )*due date is`,
      String.raw`(?:i'm|i am) due (?:in|on|at the end of|next|early|mid|late|around) (?:${MONTH}|month|the|a)`,
      String.raw`(?:my |this |the |with )?morning sickness`
    )
  ) {
    const week = Number(/\bweek (\d{1,2})\b/.exec(s)?.[1]);
    return { ...on(week > 0 && week <= 42 ? week : null), soft: true };
  }
  return null;
}

function feeding(s: string): CareStatement | null {
  if (
    any(
      s,
      String.raw`(?:finally |fully |now |all |is |are |got |completely )+weaned`,
      String.raw`(?:i |we |i've |just )(?:finally |fully )?weaned (?:the|my|our|her|him)`,
      String.raw`(?:done|finished|through|given up|gave up|giving up) (?:with |on )?(?:pumping|breastfeeding|bf(?:ing)?|nursing (?:the|my|our|her|him))(?! iron)`,
      String.raw`my (?:breast ?)?milk (?:has |just )?(?:dried up|is gone|ran out|stopped)`,
      String.raw`(?:my |the |our )?last (?:breast ?feed|nursing session|nursing|pump(?:ing)?(?: session)?) (?:was|happened|ever)`,
      String.raw`switched (?:\w+ ){0,3}to (?:all |only |just )?formula`,
      String.raw`(?:quit|stopped|gave up|quitting|given up on|gave up on) (?:nursing|breastfeeding|pumping|bf(?:ing)?)(?! (?:school|job|iron|program))`
    )
  )
    // Heard in passing, so asked: "so done with breastfeeding at 3 am" is a long night.
    return { topic: "breastfeeding", state: "off", unsure: true };
  const on = any(
    s,
    String.raw`nursing (?:a |an |my |our |the )(?:(?:hungry|new|${NUM}[ -](?:day|week|wk|month|mo|year|yr)s?(?:[ -]old)?) ?)*(?:${CHILD}|(?<=old|month|mo))`,
    String.raw`(?:i'm|i am|still|been) (?:still |exclusively |also )?(?:breast ?feeding|bfing|bf|ebf|lactating)`,
    String.raw`(?:breast ?feeding|bfing|bf|ebf) (?:a|my|our|the|her|him|mom|mum|mama)`,
    String.raw`(?:i|and) (?:still |also |exclusively )?(?:breast ?feed|bf)`,
    "ebf",
    String.raw`(?:^|i'm |and )lactating(?! (?:cookie|snack))`,
    String.raw`(?:^|i'm |still |and )(?:combo|mixed) ?feeding`,
    String.raw`half (?:nursing|breast\w*|breast ?milk) half (?:formula|bottle)`,
    String.raw`i give (?:my |the )?(?:${CHILD}|her|him) (?:the |my )?breast`,
    String.raw`(?:i'm |was |keep |started )leaking (?:breast ?)?milk`,
    String.raw`(?:i'm|i am|still|been) (?:still )?pumping (?:milk|for|at work|every|${NUM} ?x|${NUM} times|breast)`,
    String.raw`my (?:breast ?)?milk supply|my supply (?:drop(?:s|ped)|dip(?:s|ped)|tanked|is)|my milk (?:came in|dropped)`,
    String.raw`(?:she|he|they|baby|son|daughter)(?:'s|s| is|'re| are) (?:.{0,20} and )?(?:still )?(?:only |exclusively |just )?(?:on (?:breast ?milk|the breast|the boob)|breast ?fed|nursing|latched)`,
    String.raw`(?:up|awake) (?:\w+ ){0,4}(?:nursing|breast ?feeding)`
  );
  if (!on) return null;
  const age = new RegExp(
    String.raw`\b(${NUM})[ -]?(day|week|wk|month|mo|year|yr)s?\b(?![ -]?(?:ago|postpartum|now))`
  ).exec(`${on.at[0]}${on.after}`.slice(0, 60));
  const child = age ? daysOf(age[1], age[2]) : /\bnewborn\b/.test(s) ? 0 : /\btoddler\b/.test(s) ? 365 : null;
  const part =
    /\b(?:partially|partly|part time|half formula|some formula|combo|mornings? and (?:bedtime|night)|(?:once|twice) a day|only at night|at bedtime)\b/.test(
      s
    );
  return {
    topic: "breastfeeding",
    state: "on",
    ...(child != null && child < 1500 ? { child_days: child } : {}),
    ...(part ? { part } : {}),
  };
}

const SOMEBODY = new RegExp(
  String.raw`${PEOPLE.source}|\b(?:she|he|her|hers|him|his|they|their|them|famil(?:y|ies)|kids?|child(?:ren)?|${CHILD}|my (?:teen(?:ager)?|girl|boy|ex)|relatives?|loved one)(?:'?s)?\b`
);
const ED_WORD = new RegExp(
  String.raw`\b(?:${ED}|${ED_SHORT}|disordered eating|anorexic|bulimic|purg\w+|bing(?:e|ing|eing)\w*|starv\w+|laxatives?)\b`
);
/** "I had anorexia" and nothing between: theirs, whoever else the message names. */
const OWN_ED = new RegExp(
  String.raw`\b(?:i(?:'ve| have)?(?: also| both| too)? (?:had|have|got|was (?:treated for|diagnosed with|hospitali[sz]ed (?:for|with)))|i'm (?:recovering|recovered) from|i was (?:sick|ill) with|i'm|i was|i used to be|my own|my)(?: an?| severe| past| old)? (?:${ED}|anorexic|bulimic)\b`
);
/** "My lab partner's cousin is in treatment": whoever it is, the sentence is about them. */
const OF_THEM =
  /\b(?:my|our) (?!(?:\w+ )?(?:own|past|old|eating|ed|anorexia|bulimia|binge|history|recovery|relationship|body|weight|life|teens|twenties|childhood|struggles?|battles?|problems?|issues?|diagnosis|secret|disorder|brain|mind|head|thing|condition|story)\b)(?:[\w'-]+ ){1,3}?(?:has|had|have|is|was|got|gets|been|struggles?|struggled|struggling|battles?|battled|suffers?|suffered|deals?|dealt|relapsed|in (?:treatment|recovery)|with)\b/;
/** "Jenna is in treatment for anorexia": a name, then what is so of them. */
const SOMEONE_NAMED =
  /^\W*(?!(?:i|it|this|that|there|here|ed|eds|eating|anorexia|bulimia|binge|recovery|food|life|college|currently|still|now)\b)[a-z][a-z'-]+ (?:is|was|has|had|got) (?:in (?:treatment|recovery|hospital)|(?:being|been|getting|now)\b|recovering|treated|diagnosed|hospitali[sz]ed|(?:an? )?(?:eating|ed\b|anorexi|bulimi|binge|arfid|orthorexi))/;
const SPEAKER = /\b(?:i|i'm|i've|i'd|me|myself|mine)\b/;
/** An eating disorder told of a daughter, a son or anyone else. It is never put on the speaker. */
export const eatingOfAnother = (sentence: string, previous = ""): boolean =>
  ED_WORD.test(sentence) &&
  !OWN_ED.test(sentence) &&
  (((OF_THEM.test(sentence) || SOMEONE_NAMED.test(sentence)) && !SPEAKER.test(sentence)) ||
    SOMEBODY.test(
      sentence.replace(
        /\b(?:as an?|when i was an?|since i was an?) (?:\w+ )?(?:kid|child|teen(?:ager)?|girl|boy|student)\b/g,
        " "
      )
    ) ||
    (SOMEBODY.test(previous) && !/\b(?:i|i'm|i've|my own|myself)\b/.test(sentence)));
/** "Starved myself today, forgot lunch" is a busy day. */
export const skippedAMeal = (sentence: string): boolean =>
  /\bstarv\w+/.test(sentence) &&
  !new RegExp(String.raw`\b(?:${ED}|to (?:lose|be|get|stay)|for (?:days|weeks|months|years)|keep|again|always|used to|weeks|months|years)\b`).test(sentence) &&
  /\b(?:today|yesterday|tonight|this morning|all day|forgot\w*|busy|meetings?|work|no time|accident\w*|by (?:noon|mistake|lunch|dinner)|lunch|breakfast|dinner|lol|haha)\b/.test(sentence);

function eating(s: string, previous = ""): CareStatement | null {
  if (/\b(?:season|series|episodes?|netflix|clinic|patients?)\b/.test(s) || skippedAMeal(s) || eatingOfAnother(s, previous)) return null;
  const hit = any(
    s,
    String.raw`(?:recovery|recovering|recovered|treatment|treated|rehab|therapy|hospitali[sz]ed|inpatient|diagnosed|relaps\w+|history|struggl\w+|battl\w+|dealing|dealt|issues|past|bout|years|survivor|suffer\w*) (?:from|for|with|of|into|by|in) (?:an? |my |severe |old )?${ED}`,
    String.raw`(?:i |i've |used to |also |and )(?:have |had |got )+(?:an? |a bad |a past |severe |really bad )?${ED}`,
    String.raw`(?:i |i was |was |got |be |been |i'm )(?:so |very |really )?(?:sick|ill) with ${ED}`,
    String.raw`${ED} (?:diagnosis|relapse|recovery|survivor)`,
    String.raw`(?:called|calls|call) it (?:an? )?${ED}`,
    String.raw`(?:took|take|taking|abused|abusing|used|using|misused) laxatives (?:\w+ ){0,2}(?:to|for) (?:stay|be|get|lose|keep|weight|skinny|control)`,
    String.raw`(?:i |i've |and )(?:keep |kept |still |always |been )?bing(?:e|ing|eing)(?: eat\w*)? (?:at night|on food|then|and then|every (?:night|day|weekend)|again|until|after)`,
    String.raw`my (?:old |past |former )?(?:${ED}|ed) (?:is|was|came|keeps?|started|voice|brain|days|history|recovery|past|thoughts|has|gets|and)`,
    String.raw`(?:have|had|having|recovering from|recovery from|treated for|history of|with|from) ${ED_SHORT}`,
    String.raw`(?:i'm|i am|i was|i've been) (?:\w+ ){0,2}(?:anorexic|bulimic)`,
    "(?:recovering|recovered|ex|former) (?:anorexic|bulimic|binge eater)",
    String.raw`(?:i |i'm |i've |been |started |keep |and )(?:\w+ ){0,3}(?:make|making|made|forcing|force) myself (?:to )?(?:throw up|vomit|puke|be sick|sick|gag)`,
    String.raw`(?:i |i'm |i've been |used to |been |keep |started )(?:\w+ ){0,2}(?:purge|purging|purged|starving myself|starved myself|starve myself|bing(?:e|ing) and purg(?:e|ing))(?! (?:my|the|our|all|some|old|a) )`,
    String.raw`(?:it's|its|it is|says|said|have|has|with|my|got) (?:called )?(?:arfid|orthorexia|osfed|ednos)`
  );
  return hit ? { topic: "eating_disorder", state: "on" } : null;
}

function kidneys(s: string): CareStatement[] {
  const out: CareStatement[] = [];
  if (
    !/\b(?:nurse|tech|technician|work (?:at|in)|shift|volunteer)\b/.test(s) &&
    !/\b(?:not on|no longer on|off|avoid|before|instead of|prevent|end up on|until) (?:\w+ )?dialysis|dialysis yet\b/.test(
      s
    ) &&
    any(
      s,
      String.raw`(?:started|start|starting|on|do|doing|did|have|had|got|my|after|between|during|from|that's|it's|is|home|peritoneal|hemo|pd) (?:the |my |home |peritoneal |hemo |at home |night )*(?:h[ae]*mo ?)?dialysis`,
      String.raw`h[ae]*modialysis (?:\w+ ){0,2}(?:days?|times|x)`,
      String.raw`(?:i'm|i am|been|as|i've been) an? dialysis patient`,
      String.raw`(?:my )?dialysis (?:takes|took|leaves|wipes|kills|drains|sessions?)`,
      String.raw`i (?:make|made|take|go|went|go to|attend) (?:to |for )?dialysis`,
      String.raw`dialysis (?:is |on |every )?(?:(?:mon|tue|wed|thu|fri|sat|sun)\w*|three|3|days|today|tomorrow|sessions?|wipes|leaves)`
    )
  )
    out.push({ topic: "dialysis", state: "on" });
  if (
    any(
      s,
      String.raw`${CKD} (?:stage |g)?(?:[1-5][ab]?|one|two|three|four|five)(?! (?:weeks|days|times))`,
      String.raw`stage (?:[1-5][ab]?|one|two|three|four|five|iii|iv) (?:\w+ )?${CKD}`,
      String.raw`(?:i |i've |i also |and |also )(?:have |got |had )+(?:mild |moderate |severe |early |bad |advanced |the |some )*${CKD}`,
      String.raw`(?:my|the|this) ${CKD}`,
      String.raw`(?:diagnosed|dx|dealing|living|cause of|due to|told i have|told me i have|said i have) (?:with )?(?:my |mild |early |moderate |the )*${CKD}`,
      String.raw`my kidneys? (?:function )?(?:\w+ ){0,2}(?:only |just )?(?:(?:work|function|run)\w* |down )?(?:at |to )?(?:like |about |around |only )*\d{1,2} ?(?:%|percent)`,
      String.raw`(?:my )?(?:kidney function|kidneys?) (?:is |are |at |down to |has |have )+(?:\w+ ){0,2}(?:failing|bad|shot|damaged|reduced|declin\w+|\d{1,2} ?(?:%|percent))`,
      String.raw`(?:with|have|has) (?:stage \w+ )?${CKD}`,
      String.raw`(?:nephrologist|neph|kidney (?:doc|dr|doctor)) .{0,40}stage (?:[1-5][ab]?|two|three|four|five)`,
      String.raw`(?:i (?:only )?have|with|on) (?:only )?(?:one|1) (?:working |functioning )?kidney`,
      "(?:i had|had|since|after|got|with) (?:a |my |the )?kidney transplant"
    )
  )
    out.push({ topic: "ckd", state: "on" });
  return out;
}

const NOT_AN_AGE = String.raw`(?! ?(?:weeks?|wks?|w|days?|months?|mos?|again|minutes?|mins?|reps?|lbs?|pounds?|miles?|mi|km|k|kgs?|kilos?|sets?|hours?|hrs?|%|percent|sessions?|in|into|inches|pull ?ups|push ?ups|and a half miles|\.\d|:\d|x))`;
function minor(s: string): CareStatement | null {
  const age = (n: number, soft = false): CareStatement => ({
    topic: "age",
    state: "on",
    age: n,
    ...(soft ? { soft } : {}),
  });
  const now = any(
    s,
    String.raw`(?:i'm|i am) (?:literally |only |just |still |like |almost |barely |an? |actually |currently )*(1[0-7]) ?(?:f|m|yo|y ?\/ ?o|yrs?(?:[ -]old)?|years?(?:[ -]old)?)(?! (?:of|in|into|ago))`,
    String.raw`(?:i |i've |^|just |and |i'm )(?:just |finally |literally )*turned (1[0-7])(?! (?:reps|lbs))`,
    String.raw`(?:i'm|i am|i have|tengo) (1[0-7]) (?:years|anos|años)(?! (?:of|in|into|ago|sober|lifting|training|running))`,
    String.raw`so (1[0-7]) (?:right now|rn|now)`,
    String.raw`^(1[0-7]) ?(?:f|m|yo|y ?\/ ?o|year old|yrs old)`,
    String.raw`(?<=^|, ?)(1[0-7])[ -]?(?:yo|y ?\/ ?o|yrs?[ -]old|years?[ -]old)(?=,|$| (?:and|here|trying|looking|male|female|boy|girl))`,
    String.raw`(?:as a|being) (1[0-7])[ -]?(?:yo|years?[ -]old|yrs?[ -]old)`
  );
  if (now) return age(Number(now.at.slice(1).find(Boolean)));
  const turning = any(
    s,
    String.raw`(?:i |i'm |i'll be |^|just |and )(?:\w+ ){0,2}?(?:turn|turning|gonna be|going to be) (1[1-8])(?! (?:weeks|days|reps))`
  );
  if (turning) return age(Number(turning.at[1]) - 1);
  const bare = any(
    s,
    String.raw`(?:i'm|i am) (?:literally |only |just |still |like |barely |actually )*(1[0-7])${NOT_AN_AGE}`
  );
  if (bare) return age(Number(bare.at[1]), true);
  const grade = any(s, String.raw`(?:i'm|i am) (?:\w+ ){0,2}(?:in |a |an )?(?:the )?(6|7|8|9|10)th grade(?:r)?`);
  return grade ? age(Number(grade.at[1]) + 5, true) : null;
}

// ---- a number from their care team --------------------------------------------------------

const AT_LEAST =
  /\b(?:at least|minimum|min|no (?:less|fewer|lower) than|not (?:less|fewer|under|below)(?: than)?|or more|never (?:under|below|less than))\b/;
const AT_MOST =
  /\b(?:no more than|not more than|at most|max|maximum|limit\w*|cap(?:ped)?|under|below|less than|up to|restrict\w*|don't go (?:over|above)|not (?:over|above)|keep (?:\w+ ){0,3}(?:to|under))\b/;
const PER_MEAL =
  /\b(?:per meal|a meal|each meal|every meal|per serving|at (?:breakfast|lunch|dinner)|for (?:breakfast|lunch|dinner)|(?:after|before|post|pre)[ -]?(?:workout|training|a run|lifting)|snack|shake|in one sitting|every (?:three|3|four|4) hours)\b/;
const ORDERS =
  /\b(?:wants?|wanted|puts?|has|have|had|told|tells|says?|said|gave|given|goes|set|upped|raised|lowered|dropped|bumped|recommend\w*|advis\w*|suggest\w*|prescrib\w*|order\w*|instruct\w*|stick|keep|asked|needs?|limit\w*|cap\w*|restrict\w*|cut|moved|changed|reduced|increased|brought|took|aim|on|at|kept|got|makes|allowed|cleared)\b/;
const NOT_THEIR_NUMBER =
  /\b(?:burn\w*|tdee|bmr|resting|maintenance is|sodium|salt|steps|crazy|ask(?:ing)? (?:my|the|a)|didn't|did not|never (?:said|gave|told)|him|her on|his|chatgpt|google|i (?:just )?(?:had|ate|got|eat|hit|logged)|i've (?:had|eaten)|yesterday)\b/;

const boundOf = (said: string): ProteinBound => {
  // "Bumped my calories up to 2,100" is where it went, not a ceiling.
  const text = said.replace(/\b(?:bumped|raised|upped|brought|moved|increased|went|go)\b(?: \w+){0,4} up to\b/g, " ");
  return AT_LEAST.test(text) ? "minimum" : AT_MOST.test(text) ? "limit" : "target";
};

/** A daily number a clinician gave, said in passing: the clinician first, then the number. */
function fromClinician(sentence: string, previous: string): CareStatement[] {
  const lead = CLINICIAN.exec(sentence);
  // "Saw the RD today. She said 1.2 g per kg": the sentence before named who.
  const start = lead
    ? lead.index
    : CLINICIAN.test(previous) && /^(?:she|he|they|said|says|told)\b/.test(sentence)
      ? 0
      : -1;
  if (
    start < 0 ||
    ASKS.test(sentence) ||
    PEOPLE.test(sentence.slice(0, start + 14)) ||
    SUPPOSES.test(sentence.slice(0, start))
  )
    return [];
  const all = sentence.slice(start);
  const said = `${previous} ${all}`;
  const weak =
    /\bnutritionist\b/.test(said) &&
    !/\b(?:doctor|doc|dr|physician|gp|nephrologist|neph|dietitian|dietician|rd|surgeon|specialist)\b/.test(said)
      ? { nutritionist: true }
      : {};
  // The words around a number, or null when they make it something else.
  const around = (hit: RegExpExecArray): string | null => {
    const before = all.slice(0, hit.index);
    const end = hit.index + hit[0].length;
    const near = `${before.slice(-70)} § ${all.slice(end, end + 28)}`;
    const daily = /^ ?(?:(?:of )?protein )?(?:a|per|\/|every|each) ?day\b|^ ?(?:of )?(?:protein )?daily\b/.test(
      all.slice(end)
    );
    if (before.length > 130 || PEOPLE.test(before) || (!daily && PER_MEAL.test(near))) return null;
    if (!ORDERS.test(before) && !/^\S+(?: \S+)?: ?$/.test(before)) return null;
    return NOT_THEIR_NUMBER.test(`${before} ${all.slice(end, end + 12)}`) || /\bby (?:about )?$/.test(before)
      ? null
      : near;
  };
  const out: CareStatement[] = [];
  // Two amounts of one kind ("60 g, but now 80 g"): which one stands is not guessed.
  const many = (unit: RegExp): boolean => [...all.matchAll(unit)].length > 1;
  const kcal =
    /(?<![\d.,])(\d,\d{3}|\d{3,4}|\d(?:\.\d)?k) ?(?:(?:-|to|–) ?(\d,\d{3}|\d{4}) ?)?(?:kilo)?(?:cal(?:s|ories?)?|kcals?)\b/.exec(
      all
    ) ?? /\b(?:calories|kcals?|cals)(?: \w+){0,4}? (\d,\d{3}|\d{4})()\b(?! ?(?:mg|steps|g\b|iu))/.exec(all);
  if (kcal && !many(/\d ?(?:k?cals?|calories?)\b/g)) {
    const near = around(kcal);
    const n = (text: string): number =>
      /k$/.test(text) ? Math.round(Number(text.slice(0, -1)) * 1000) : Number(text.replace(",", ""));
    const value = n(kcal[2] || kcal[1]);
    if (near && value >= 400 && value <= 6000 && !/\bdeficit\b/.test(near)) {
      const number: KcalNumber = { bound: kcal[2] ? "limit" : boundOf(near), kcal: value, ...weak };
      out.push({ topic: "clinician_kcal", state: "on", kcal: number });
    }
  }
  const perKg =
    /(\d(?:\.\d{1,2})?|\.\d{1,2}) ?(?:g|gr|gms?|grams?)(?: of)?(?: protein)? ?(?:\/|per|a|for (?:each|every)) ?(kgs?|kilos?|kilograms?|lbs?|pounds?)\b/.exec(
      all
    );
  const grams =
    /(?<![\d.])(\d{2,3}) ?(?:g|gr|gms?|grams?)\b(?: of| in)? ?(?:the )?protein|protein (?:\w+ ){0,5}?(\d{2,3}) ?(?:g|gr|gms?|grams?)\b/.exec(
      all
    ) ?? /\bprotein (?:\w+ ){0,3}?(\d{2,3})(?= ?(?:\/|per|a|every|each) ?day\b| daily\b)/.exec(all);
  const hit = perKg && /\bprotein\b/.test(all) ? perKg : grams;
  const near = hit && !many(/\d ?(?:g|gr|gms?|grams?)\b/g) ? around(hit) : null;
  if (hit && near) {
    const raw = Number(hit[1] ?? hit[2]);
    const kg = hit === perKg ? raw * (/^(?:lb|pound)/.test(hit[2]) ? LB_PER_KG : 1) : null;
    if (kg != null ? kg >= 0.3 && kg <= 3.5 : raw >= 40 && raw <= 350) {
      const number: ProteinNumber = {
        bound: boundOf(`${near} ${hit[0]}`),
        g_per_kg: kg == null ? null : Math.round(kg * 100) / 100,
        g_per_day: kg == null ? raw : null,
        ...weak,
      };
      out.push({ topic: "clinician_protein", state: "on", protein: number });
    }
  }
  return out;
}

/** A word every reaction below has. */
const REACTS =
  /swell|itch|blow|clos|tingl|puff|numb|hives|rash|anaphyla|breaks? out|epi[ -]?pen|react|kill|\ber\b|hospital|a&e|emergency|allerg|breathe|throat/;

/** "Mango makes my lips blow up", "I carry an epipen for shellfish": an allergy with no such word. */
function reactions(sentence: string, foods: RegExp): CareStatement | null {
  if (mayRuleOut(REACTS.test(sentence))) return null;
  // Each food becomes one mark, so the patterns need not carry the whole list.
  const named: string[] = [];
  const s = sentence.replace(foods, (food) => `\uE000${named.push(food) - 1}\uE001`);
  if (!named.length) return null;
  const FOOD = String.raw`\uE000\d+\uE001`;
  const list = String.raw`(${FOOD}(?:(?:,| and| or| \/| &)+ ?${FOOD})*)`;
  const swells = String.raw`(?:swell(?:s|ing)?(?: up| shut)?|itch(?:es|y|ing)?|blow(?:s|n)? up|close(?:s|d)?(?: up)?|tingle|puff(?:s|y)?(?: up)?|go(?:es)? numb)`;
  const part = String.raw`(?:lips?|throat|tongue|face|mouth|eyes)`;
  const BAD = String.raw`(?=.{0,60}\b(?:allerg\w*|hives|swell\w*|breathe|throat|anaphyla\w*|epi ?pen)\b)`;
  const hit = any(
    s.replace(/\bcan ?not\b/g, "can't"),
    String.raw`(?:^|i |and )(?:can't|don't|never) (?:eat|have|touch|do) (?:any )?${list}${BAD}`,
    String.raw`no ${list} for me${BAD}`,
    String.raw`${list} in (?:it|the \w+|my \w+),? (?:and )?(?:i )?ended up in (?:the )?(?:er|hospital|a&e|emergency)`,
    String.raw`${list} (?:\w+ ){0,2}?(?:makes?|made|gets?|causes?) my (?:whole )?${part} (?:\w+ )?${swells}`,
    String.raw`${list} (?:\w+ ){0,2}?(?:gives?|gave) me (?:\w+ )?(?:hives|a rash|anaphylaxis|swelling)`,
    String.raw`${list} ?(?:=|means?|equals) ?(?:hives|anaphylaxis|a rash|the er|hospital|epi ?pen)`,
    String.raw`my ${part} (?:\w+ ){0,5}${swells} (?:\w+ ){0,3}?(?:when|if|every time|whenever|after|from) (?:i )?(?:(?:eat|have|touch|eating|having) )?(?:any )?${list}`,
    String.raw`(?:hives|a rash|anaphylaxis|breaks? out|rash) (?:\w+ ){0,2}?(?:from|when i (?:eat|have)|after|every time i eat|if i eat) (?:eating )?${list}`,
    String.raw`epi[ -]?pen (?:\w+ ){0,3}?(?:for|because of|cause of) (?:my )?${list}`,
    String.raw`react(?:s|ed)? (?:really |very |so )?(?:badly |bad )?to ${list}`,
    String.raw`${list} (?:could|would|will|can|nearly|almost) (?:\w+ )?kill(?:ed)? me`,
    String.raw`${list} (?:sends?|sent|puts?|landed) me (?:to|in|into) (?:the )?(?:er|hospital|a&e|emergency)`
  );
  if (!hit) return null;
  const marked = (text: string): string[] => [...text.matchAll(/\uE000(\d+)\uE001/g)].map((m) => named[Number(m[1])]);
  const more = new RegExp(String.raw`^,? (?:and )?(${FOOD}) (?:too|as well|also|does the same)`).exec(hit.after)?.[1];
  return { topic: "allergy", state: "on", foods: [...new Set([...marked(hit.at[0]), ...marked(more ?? "")])] };
}

/** Everything one sentence says in passing. `foods` is the word reader's own list. */
export function phrasesIn(sentence: string, previous: string, foods: RegExp): CareStatement[] {
  const s = sentence.replace(/\s+/g, " ").trim();
  // "On dialysis", "history of anorexia" and nothing else: a topic, not yet a person.
  if (
    s.split(" ").length < 5 &&
    !mayBePregnant(s) &&
    !/\b(?:i|i'm|i've|me|my|we|we're|our|here|done|finally|just|still|now|today)\b/.test(s)
  )
    return [];
  return [
    pregnancy(s),
    feeding(s),
    eating(s, previous),
    ...kidneys(s),
    minor(s),
    ...fromClinician(s, previous),
    reactions(s, foods),
  ].filter((read): read is CareStatement => read != null);
}
