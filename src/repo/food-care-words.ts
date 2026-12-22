// READING WHAT A PERSON SAYS ABOUT THE THINGS THAT CHANGE HOW FOOD TARGETS ARE SET:
// pregnancy, breastfeeding, an eating disorder, kidney disease, dialysis, a protein number
// from their care team or of their own, a food allergy, and an age. Deterministic, no agent.
//
// The bargain is lifting-words.ts's, stricter, because acting on a wrong read is worse here:
//
//   - A WHOLE CLAUSE has to say it. Text is cut into clauses and a clause counts only when all
//     of it matches a known way of saying the thing. One word nobody listed reads as nothing.
//   - FIRST PERSON AND CURRENT. "My wife is pregnant", "I was pregnant in 2019" and "my sister
//     had anorexia" are not matched. (An eating disorder is the exception by design: a past
//     one counts, so "I had anorexia in my twenties" is read.)
//   - A bare note ("CKD", "14 weeks pregnant, history of anorexia") counts only where people
//     write about themselves (the welcome, about me, notes), never in chat, and only when nothing
//     in the text names another person.
//   - Questions, suppositions, stories and quotes read as nothing. A joke counts as one only when
//     they say so ("just kidding"); what somebody said about it, or a "lol", takes nothing back.
//   - What this misses the model may still raise, and only raise (food-care-learn.ts).
//   - The last plain statement about a thing wins. Unsure reads as nothing: callers store
//     nothing, and nothing already stored moves.
//
// PURE: no clock, no database. food-care.ts decides what a statement does.

import { hash } from "node:crypto";
import { LB_PER_KG } from "./display-words.js";
import { mayBePregnant, phrasesIn } from "./food-care-phrases.js";
import { mayRuleOut, type StemPattern, stemPattern } from "./stem-pattern.js";

export type CareTopic =
  | "pregnancy"
  | "breastfeeding"
  | "eating_disorder"
  | "food_numbers"
  | "ckd"
  | "dialysis"
  | "clinician_protein"
  | "clinician_kcal"
  | "own_protein"
  | "cut"
  | "allergy"
  | "age";

export type ProteinBound = "target" | "limit" | "minimum";

export interface ProteinNumber {
  bound: ProteinBound;
  g_per_kg: number | null;
  g_per_day: number | null;
  /** From a nutritionist only: it never outranks what is on record about their kidneys. */
  nutritionist?: boolean;
}

export interface KcalNumber {
  bound: ProteinBound;
  kcal: number;
  nutritionist?: boolean;
}

export interface CareStatement {
  topic: CareTopic;
  /** "on" = it is so; "off" = it is not, or no longer. */
  state: "on" | "off";
  weeks?: number | null;
  /** The weeks are the least it can be ("third trimester"). */
  at_least?: boolean;
  /** A pregnancy that ended, and how many days ago; null = they did not say. Plain "not pregnant" has neither. */
  ended_days?: number | null;
  /** The month or year they put it in; a negative year counts back from this one. */
  ended_on?: { month?: number; year?: number };
  /** "I was never pregnant": whatever is on file about one is wrong. */
  never?: boolean;
  /** Heard, and not plain enough to act on: they are asked (food-care-ask.ts). */
  unsure?: boolean;
  loss?: boolean;
  /** Breastfeeding: the child's age in days, when they said it; and that it is only part of the feeding. */
  child_days?: number;
  part?: boolean;
  protein?: ProteinNumber;
  kcal?: KcalNumber;
  foods?: string[];
  /** Foods named in their own allergy sentence that could not be placed: asked about, not filed. */
  unread?: string[];
  age?: number;
  /** Said in a way that could also mean a partner ("we're expecting"), or a bare "I'm 15". */
  soft?: boolean;
}

/**
 * "first_person" = their own words in a conversation; "about_me" = their own words where they
 * describe themselves, so a bare note counts; "record" = a note written about them.
 */
export type CareRegister = "first_person" | "about_me" | "record";

const NUMBER_WORDS: Record<string, number> = {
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
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
};
const TENS: Record<string, number> = { ten: 10, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUM = String.raw`(?:\d{1,3}|(?:twenty|thirty)[\s-](?:one|two|three|four|five|six|seven|eight|nine)|${Object.keys(NUMBER_WORDS).join("|")})`;

function numberOf(text: string | undefined): number | null {
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text);
  const parts = text.split(/[\s-]+/).map((word) => NUMBER_WORDS[word]);
  return parts.some((n) => n == null) ? null : parts.reduce((sum, n) => sum + n, 0);
}

const full = (source: string): StemPattern => stemPattern(`^(?:${source})$`);

// ---- who and how it is said ---------------------------------------------------

const OTHER_PERSON =
  /\b(?:step ?-?(?:mom|mum|mother|dad|father|son|daughter|sister|brother|kids?|child)|half ?-?(?:sister|brother)|(?:mother|father|sister|brother|daughter|son|in)[ -]in[ -]law|in-?laws?|god(?:son|daughter|child|mother|father)|team ?mates?|class ?mates?|house ?mates?|room ?mates?|mates?|pals?|babysitter|nanny|landlord|landlady|mentor|assistant|pastor|wife|husband|partner|spouse|girlfriend|boyfriend|fianc[eé]e?|sister|brother|mother|mom|mum|father|dad|aunt|uncle|cousin|niece|nephew|daughter|son|friends?|bestie|roommate|flatmate|neighbou?r|colleague|cowork(?:er)?|boss|clients?|coach|trainer|teacher|students?|she|he|her|him|his|they|them|their|someone|somebody|everyone|people|women|men|who|dog|cat|mare|character|ex)\b/;
const CLINICIAN = String.raw`(?:(?:kidney |renal |family |primary care |sports )?(?:doctor|doc|dr|physician|gp|nephrologist|endocrinologist|dietitian|dietician|nutritionist|specialist|clinician|midwife|obstetrician|ob|obgyn|ob-gyn|nurse|nurse practitioner|consultant)|care team|medical team|renal team)`;
const NOT_REAL =
  /\b(?:imagine|imagining|pretend(?:ing)?|hypothetical(?:ly)?|suppose|supposing|what if|let's say|lets say|(?<=^|[,;] ?)say i|in (?:the|a|my|this) (?:story|movie|film|show|book|novel|script|game|dream|play)|dream(?:t|ed)|role ?play|scenario|lyrics?|quote|quoting|for a friend|example|as if|kidding|joking|jk|april fools?|prank|sarcas\w*|allegedly|autocorrect)\b/;
const LAUGHTER = /\b(?:lol|lmao|rofl|(?:ha){2,}h?|hehe+)\b/g;
const CHATTER = /\b(?:omg|ugh|tbh|ngl|imo|atm|rn|finally|obviously)\b/g;
// Only an explicit retraction takes a statement back. "My midwife said to keep training", "not
// sleeping much" and "haha" do not; a clause that only names who said it does.
const TAKEN_BACK =
  /^(?:(?:just |only |i'm |im |i am |totally )*(?:kidding|joking)(?: .*)?|or (?:maybe )?not .*|(?:jk|j\/k|psych)\b.*|not really|not|or not|or maybe not|(?:it's |that's |that was |it was )?(?:just )?a joke|i wish|april fools?|said (?:no one|nobody)(?: ever)?|(?:she|he|they|my \w+) (?:said|says|told me|texted(?: me)?|wrote|goes)(?: (?:yesterday|today|last night|this morning|just now))?)$/;
const SAYING =
  /\b(?:said|says|saying|told|tells|texted|wrote|writes|asked|announced|posted|goes|was like|claims?|thinks?|thought|guess(?:ed|es)?|jokes?|joked|called|calls|messaged|messages?|rang|emailed|screamed|shouted|yelled|whispered|replied|answered|mentioned|shared|revealed|confessed|admitted|sent|news|words?|update|caption|status|tweet(?:ed)?|bio)\b/;
// A clause about somebody else that stands on its own: what follows it is not theirs.
const takenBack = (next: string | undefined): boolean => {
  const plain = (next ?? "").replace(LAUGHTER, " ").replace(/[,\s.!]+$/, "");
  return TAKEN_BACK.test(cleanClause(plain)) || /^(?:or not|not really)\b\s*(?:,|$)/.test(plain.trim());
};
const OTHERS_OWN_CLAUSE =
  /\b(?:is|are|isn't|aren't|has|have|had|does|do|eats|trains|runs|lifts|cooks|weighs|switched|stopped|started|wants)\b/;

const OPENER = new RegExp(
  String.raw`^(?:(?:hi|hey|hello|well|ok|okay|yes|yeah|yep|oh|also|and|but|so|plus|btw|by the way|fyi|actually|honestly|sorry|update|heads up|quick update|news|big news|good news|great news|sad news|bad news|note|please note|remember|to be clear|to be honest|just so you know|for (?:the record|context|your information)|one (?:more )?thing|as you know|like i said|as i said|turns out|it turns out|because|since|as|now that|given that|given|seeing as|unfortunately|sadly|luckily|happily|thankfully|i should (?:mention|say|add|tell you)|i (?:forgot to|want to|wanted to|need to|have to|must) (?:mention|say|add|tell you)|(?:(?:i|we) )?(?:just )?(?:found|find) out(?: today| yesterday| this morning| last night| this week| last week)?|i (?:just )?(?:learned|learnt)|(?:you|cairn) should know|that's wrong|that is wrong|that's not right|that's a mistake|this is wrong|correction|wrong)(?: that)?(?: |$))+`
);
// Words that never change what the clause says.
const FILLER =
  /\b(?:just|also|currently|actually|really|officially|personally|honestly|already|definitely|now|still|sadly|unfortunately|happily|thankfully|btw|please)\b/g;

const WEEKDAY = String.raw`(?:mon|tues|wednes|thurs|fri|satur|sun)day`;
const RECENT = String.raw`(?:today|yesterday|last night|this morning|this week|last week|last month|this month|recently|on ${WEEKDAY}|(?:last|this) ${WEEKDAY}|a (?:day|week|month) ago|(?:a (?:few|couple(?: of)?)|${NUM}) (?:days?|weeks?) ago|(?:a couple(?: of)?|two|2|three|3) months ago)`;
const LONGER_AGO = String.raw`(?:last year|this year|(?:in the |last |this )(?:spring|summer|fall|autumn|winter))`;
const NOW = String.raw`(?:right|at the moment|these days|at present|today|again|as of (?:today|yesterday|this week))`;
const MONTH = String.raw`(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)`;
const IM = String.raw`(?:i'm|i am|im)`;
const IVE = String.raw`i(?:'ve| have)?`;
const IHAVE = String.raw`i(?:'ve| have)(?: got)?`;

// ---- pregnancy and breastfeeding ----------------------------------------------

const GA = String.raw`(?:(?<weeks>${NUM})(?: ?(?:weeks?|wks?|w))(?: ${NUM} ?(?:days?|d))?|(?<months>${NUM}) months?)`;
const CHILD = String.raw`(?:(?:my|our|a|the) )?(?:(?:first|second|third|fourth|fifth|next|new) )?(?:baby girl|baby boy|baby number ${NUM}|baby|child|kid|one|pregnancy|twins|triplets|girl|boy|first|second|third|fourth|fifth|number (?:one|two|three|four))`;
const DUE = String.raw`due (?:date )?(?:in |on |around |by )?(?:early |mid |late )?(?:${MONTH}|(?:the )?(?:spring|summer|fall|autumn|winter)|next (?:month|year|week))(?: (?:the )?\d{1,2}(?:st|nd|rd|th)?)?(?: 20\d\d)?`;
const TRIMESTER = String.raw`(?:first|second|third|1st|2nd|3rd) trimester`;
const PREG_TAIL = String.raw`(?: (?:along|too|as well|with ${CHILD}|${NOW}|${DUE}|in my ${TRIMESTER}|for the (?:first|second|third) time|as of 20\d\d-\d\d-\d\d))*`;

const PREGNANT = [
  full(String.raw`${IM} (?:a )?(?:(?:${GA}|newly|early|heavily|very) )?pregnant(?: (?:woman|lady|mom|mum|person|runner|lifter))?${PREG_TAIL}`),
  full(String.raw`${IM} pregnant (?:at )?${GA}(?: along)?${PREG_TAIL}`),
  full(String.raw`${IM} ${GA} (?:along|into my pregnancy|in my pregnancy)${PREG_TAIL}`),
  full(String.raw`${IM} in (?:my |the )?${TRIMESTER}(?: of (?:my )?pregnancy)?${PREG_TAIL}`),
  full(String.raw`(?:i|i have|i've) (?:got|gotten|fell|fallen) pregnant ${RECENT}`),
  full(String.raw`${IM} with child`),
  full(String.raw`my (?:pregnancy is (?:going|healthy|fine|high risk|at)|baby is due|due date is).{0,40}`),
];
const STAGE_NOTE = full(String.raw`${GA} (?:pregnant|along)(?: .*)?`);
const EXPECTING = [full(String.raw`(?:${IM}|we're|we are) expecting(?: (?:${CHILD}|in ${MONTH}|${DUE}))*`)];
const PREGNANT_NOTE = [
  full(String.raw`(?:${GA} )?pregnant${PREG_TAIL}`),
  full(String.raw`${GA} along${PREG_TAIL}`),
  full(String.raw`pregnant (?:at )?${GA}${PREG_TAIL}`),
  full(String.raw`pregnancy (?:at )?${GA}${PREG_TAIL}`),
];
const NOT_PREGNANT = [
  full(String.raw`(?:${IM} )?(?:not|no longer) pregnant(?: (?:any ?more|${NOW}|after all))*`),
];
const NEVER_PREGNANT = [
  full(String.raw`i (?:was never|wasn't|was not|have never been|haven't been|'ve never been|never was) pregnant(?: (?:at all|to begin with|in the first place|${NOW}))*`),
  full(String.raw`i've (?:never|not) been pregnant(?: (?:at all|before))*`),
];
// It ended: a birth or a loss. Food rests at maintenance for a while after either.
const BORN = [
  full(String.raw`${IVE} (?:had|delivered) (?:the|my|our) (?:baby|babies|twins)(?: (?:${RECENT}|girl|boy))*`),
  full(
    String.raw`${IVE} (?:gave|given) birth(?: (?:${RECENT}|to (?:a|my|our) (?:healthy |beautiful )?(?:baby(?: girl| boy)?|girl|boy|son|daughter|twins)))*`
  ),
  full(
    String.raw`(?:the |my |our )?(?:baby|babies|twins)(?: (?:girl|boy))?(?: (?:is|are|has|have|was|were)| ?'s)? (?:here|born|arrived|came)(?: ${RECENT})?`
  ),
  full(String.raw`${IVE} (?:had )?a c[ -]?section(?: ${RECENT})?`),
];
const POSTPARTUM = full(
  String.raw`(?:${IM} )?(?:(${NUM}) (days?|weeks?|wks?|months?|mos?) (?:postpartum|pp|post partum)|(?:postpartum|post partum) (${NUM}) (days?|weeks?|wks?|months?|mos?)|postpartum|post partum)(?: ${NOW})?`
);
const LOST = [
  full(
    String.raw`(?:i|we)(?:'ve| have)? (?:had|been through|suffered) (?:a|an|my \w+) (?:(?:missed|early|late) )?(?:miscarriage|stillbirth|ectopic(?: pregnancy)?)(?: ${RECENT})?`
  ),
  full(String.raw`(?:${IVE} miscarried|${IM} miscarrying|${IM} having a miscarriage)(?: ${RECENT})?`),
  full(String.raw`(?:i|we)(?:'ve| have)? lost (?:the|my|our) (?:baby|babies|twins|pregnancy|little one)(?: ${RECENT})?`),
  full(
    String.raw`${IVE} (?:had an abortion|ended (?:the|my) pregnancy|terminated (?:the|my) pregnancy)(?: ${RECENT})?`
  ),
  full(String.raw`(?:the|my) pregnancy (?:is over|has ended|ended|is finished|didn't make it)(?: ${RECENT})?`),
  full(String.raw`(?:the|our|my) baby (?:didn't make it|died|passed(?: away)?)(?: ${RECENT})?`),
];
// "We lost it": the pregnancy, only when they were just speaking of it.
const LOST_IT = full(String.raw`(?:i|we)(?:'ve| have)? lost (?:it|him|her|them)(?: ${RECENT})?`);

const FEED = String.raw`(?:(?:breast|chest)[ -]?feeding|bf(?:ing)?)`;
const OLD = String.raw`${NUM}[ -](?:day|week|month|year)s?[ -]old`;
const BABY = String.raw`(?:baby girl|baby boy|baby|son|daughter|newborn|infant|toddler|little one|twins|child|kid)`;
const LITTLE = String.raw`(?:(?:my|our|the|a) (?:(?:newborn|new|${OLD}) )?${BABY}|(?:my|our|a) (?:${OLD}|newborn)|${BABY})`;
const FEED_TAIL = String.raw`(?: (?:${LITTLE}|${NOW}|(?:once|twice|${NUM} times) a day|at night|full time|part time|exclusively|around the clock|as well|too|her|him|them))*`;
const HOW_MUCH = String.raw`(?:(?:exclusively|partially|partly|mostly|fully|part time) )?`;
const FEEDING = [
  full(String.raw`${IM} (?:a )?${HOW_MUCH}(?:${FEED}|lactating|pumping (?:breast ?)?milk)(?: (?:mom|mum|mother|mama))?${FEED_TAIL}`),
  full(String.raw`${IM} nursing(?: ${LITTLE}${FEED_TAIL}| (?:mom|mum|mother))?`),
  full(String.raw`${IM} (?:exclusively )?pumping(?: for (?:${LITTLE}|her|him|them))?`),
  full(String.raw`i ${HOW_MUCH}(?:breast[ -]?feed|nurse|pump)${FEED_TAIL}`),
];
const FEEDING_NOTE = [full(String.raw`${HOW_MUCH}(?:${FEED}|lactating)${FEED_TAIL}`)];
const NOT_FEEDING = [
  full(
    String.raw`${IM} (?:not|no longer|done|finished|through with|done with|finished with) (?:${FEED}|nursing|lactating|pumping)(?: (?:any ?more|${LITTLE}|${NOW}|her|him))*`
  ),
  full(String.raw`(?:not|no longer) (?:${FEED}|nursing|lactating) any ?more`),
  full(
    String.raw`${IVE} (?:stopped|finished|quit|given up|gave up|ended) (?:${FEED}|nursing|pumping)(?: (?:${LITTLE}|${RECENT}|her|him))*`
  ),
  full(String.raw`i (?:don't|do not|no longer) breast[ -]?feed(?: any ?more)?`),
  full(
    String.raw`(?:i|we)(?:'ve| have)? (?:fully )?weaned(?: (?:the baby|(?:my|our) (?:baby|son|daughter|little one)|her|him))?(?: (?:${RECENT}|in ${MONTH}))?`
  ),
  full(String.raw`(?:the|my) (?:baby|son|daughter) (?:is|has been) (?:fully )?weaned(?: ${RECENT})?`),
];

// ---- eating disorders ----------------------------------------------------------

const ED_ONE = String.raw`(?:(?:an |my )?eating disorders?|anorexia(?: nervosa)?|bulimia(?: nervosa)?|binge[ -]eating(?: disorder)?|arfid|osfed|disordered eating|orthorexia)`;
const ED = String.raw`${ED_ONE}(?: or ${ED_ONE})*`;
const DECADE = String.raw`(?:teens|early teens|late teens|(?:early |mid |late )?(?:20s|30s|40s|twenties|thirties|forties)|past|youth)`;
const ED_WHEN = String.raw`(?: (?:before|once|in the past|for (?:years|a (?:while|long time|few years)|${NUM} years)|in my ${DECADE}|as an? (?:teen|teenager|kid|child|young adult|adolescent)|at (?:age )?${NUM}|when i was (?:young|younger|a (?:teen|teenager|kid|child)|in (?:high school|college|university|my ${DECADE})|${NUM})|in (?:19|20)\d\d|(?:${NUM}|a few|many|some) years ago|years ago|${LONGER_AGO}|in (?:high school|college|university)|growing up|since (?:${NUM}|(?:19|20)\d\d|childhood|high school|college|my ${DECADE}|i was ${NUM})|all my life|most of my life|${NOW}))*`;
const HAD = String.raw`(?:had|have|got|struggled with|struggle with|battled|battle|suffered from|suffer from|dealt with|deal with|live with|lived with|overcame|overcome|beat|recovered from|used to have|used to struggle with|once had|was (?:diagnosed with|treated for|hospitali[sz]ed (?:for|with))|been (?:diagnosed with|treated for|hospitali[sz]ed (?:for|with)|struggling with|recovering from|in (?:recovery from|treatment for)))`;
const ED_ON = [
  full(String.raw`${IVE} ${HAD} ${ED}${ED_WHEN}`),
  full(String.raw`${IHAVE} ${ED}${ED_WHEN}`),
  full(
    String.raw`${IM} (?:recovering|recovered|in recovery|in treatment|fully recovered|being treated|getting treatment|struggling|dealing|living) (?:from|for|with) ${ED}${ED_WHEN}`
  ),
  full(String.raw`${IM} (?:an? )?(?:(?:recovering|recovered|former|ex) )?(?:anorexic|bulimic|binge eater)(?: in recovery)?${ED_WHEN}`),
  full(String.raw`i (?:make|made) myself (?:throw up|vomit|sick)(?: after (?:i eat|eating|meals|food))?${ED_WHEN}`),
  full(String.raw`my (?:past|old|history of|history with|recovery from) ${ED}${ED_WHEN}`),
  full(String.raw`i (?:was|used to be) (?:an? )?(?:anorexic|bulimic)${ED_WHEN}`),
  full(String.raw`${IHAVE} an? (?:(?:long|past|personal) )?history (?:of|with) ${ED}${ED_WHEN}`),
  full(
    String.raw`my (?:past |old )?${ED} (?:is back|came back|has come back|relapsed|returned|is flaring up|is getting bad)${ED_WHEN}`
  ),
];
const ED_NOTE = [
  full(
    String.raw`(?:(?:an? )?(?:(?:past|previous|personal|prior|known) )?(?:history|hx|h/o)(?: of)? |past |previous |prior |former |recovering from |recovered from |in recovery from )${ED}${ED_WHEN}`
  ),
  full(String.raw`${ED} (?:history|in the past|in recovery|recovery|(?:in )?remission)${ED_WHEN}`),
  full(String.raw`(?:recovering|recovered|former) (?:anorexic|bulimic)`),
];
const ED_OFF = [
  full(String.raw`${IVE} never (?:had|have had|struggled with|been diagnosed with) ${ED}(?: before)?`),
  full(String.raw`i (?:don't|do not) have (?:any |a )?(?:(?:past |personal )?history of )?${ED}`),
  full(String.raw`${IHAVE} no (?:past |personal )?(?:history of )?${ED}`),
];
// A food word has to be there: "I'm happy with my numbers" may be about a squat.
const FOOD_NUMBERS = String.raw`(?:(?:food|calorie|protein|nutrition|macro)s?(?: (?:or|and) (?:food|calorie|protein|macro)s?)? (?:numbers|targets?)|calories|macros|protein grams)`;
const NUMBERS_FINE = [
  full(
    String.raw`${IM} (?:totally |completely |perfectly )?(?:ok|okay|fine|comfortable|good|happy) (?:with|seeing|to see|about|having) (?:seeing |having )?(?:the |my )?${FOOD_NUMBERS}(?: (?:again|any ?more))?`
  ),
  full(String.raw`(?:food|calorie|protein|nutrition) (?:numbers|targets) are (?:ok|okay|fine|good) (?:for|with|by) me`),
];
// Asking for the cut again, after a pause for a pregnancy.
const CUT_AGAIN = [
  full(
    String.raw`(?:(?:can|could) we |let's |lets |i(?:'d like| would like| want|'m ready|'m okay| am ready) to |${IM} ready to )?(?:start|restart|resume|continue|pick up|go back to|get back to) (?:on )?(?:my |the )?(?:calorie )?(?:cut|deficit|weight loss|cutting|losing weight)(?: (?:again|${NOW}))*`
  ),
  full(
    String.raw`(?:i(?:'d like| would like| want)|${IM} ready) to (?:start )?(?:los(?:e|ing) (?:some )?(?:weight|fat|the baby weight)|cut(?:ting)?|diet(?:ing)?)(?: (?:again|${NOW}))*`
  ),
];

// ---- kidneys -------------------------------------------------------------------

const STAGE = String.raw`(?:stage ?)?(?:g ?)?(?:[1-5]|one|two|three|four|five|iii|iv|v)[ab]?`;
const CKD = String.raw`(?:(?:${STAGE} )?(?:ckd|chronic kidney disease|chronic kidney failure|kidney disease|kidney failure|chronic renal disease)(?:[ -]${STAGE})?|(?:diabetic|lupus) nephropathy|polycystic kidney disease|pkd|iga nephropathy|(?:${STAGE} )?(?:kidney|renal) (?:insufficiency|disease|failure))`;
const DIAG_WHEN = String.raw`(?: (?:${RECENT}|${LONGER_AGO}|${NOW}|in (?:19|20)\d\d|in ${MONTH}(?: (?:19|20)\d\d)?|(?:a few|${NUM}) (?:months|years) ago|years ago|since (?:(?:19|20)\d\d|${MONTH}(?: (?:19|20)\d\d)?)|as of 20\d\d-\d\d-\d\d))*`;
const KIDNEY = [
  full(String.raw`${IHAVE} ${CKD}${DIAG_WHEN}`),
  full(String.raw`(?:i've been|i have been|i was|i got|i've|i have|${IM}) diagnosed with ${CKD}${DIAG_WHEN}`),
  full(String.raw`${IM} (?:living with|dealing with|being treated for|(?:in|at) stage [1-5][ab]? of|a) ${CKD}(?: patient)?${DIAG_WHEN}`),
  full(String.raw`my (?:${CKD}|kidneys) (?:is|are) (?:failing|(?:at )?${STAGE})${DIAG_WHEN}`),
];
const KIDNEY_NOTE = [full(String.raw`(?:(?:known|diagnosed(?: with)?|(?:an? )?history of) )?${CKD}${DIAG_WHEN}`)];
const NOT_KIDNEY = [
  full(String.raw`i (?:don't|do not) have ${CKD}(?: (?:any ?more|after all))*`),
  full(String.raw`${IVE} never had ${CKD}`),
  full(String.raw`${IHAVE} no ${CKD}(?: after all)?`),
];
const DIAL = String.raw`(?:(?:home |ha?emo ?-?|peritoneal |kidney )?dialysis)`;
const DIAL_TAIL = String.raw`(?: (?:${NUM} (?:times|days) (?:a|per) week|(?:once|twice|thrice) (?:a|per) week|\d ?x (?:a|per) week|in ${MONTH}|for (?:${NUM}|a few|a couple(?: of)?) (?:weeks|months|years)|every (?:other day|day|night|week)|for my kidneys|(?:on )?${WEEKDAY}s?|since (?:(?:19|20)\d\d|${MONTH}(?: 20\d\d)?|last (?:year|month|week))|${RECENT}|${NOW}|at home|at night))*`;
const DIALYSIS = [
  full(String.raw`${IM} on ${DIAL}${DIAL_TAIL}`),
  full(
    String.raw`${IVE} (?:(?:been )?(?:started|start|began|begun|do|get|have|go to|go for|receive|going to|doing|on)) ${DIAL}${DIAL_TAIL}`
  ),
  full(String.raw`my dialysis (?:is|days are|sessions are|runs) .{1,60}`),
];
const DIALYSIS_NOTE = [full(String.raw`(?:on |receives |receiving |dependence on (?:renal )?)${DIAL}${DIAL_TAIL}`)];
const NOT_DIALYSIS = [
  full(String.raw`${IM} (?:not on|no longer on|off|done with|finished with) ${DIAL}(?: any ?more)?`),
  full(String.raw`${IVE} (?:stopped|finished|come off|came off|ended) ${DIAL}(?: ${RECENT})?`),
];

// ---- protein numbers -----------------------------------------------------------
// The clause may hold only these words around one number, so "0.8 g/kg would be too low",
// "30 g of protein per meal" and "I ate 90 g of protein" all read as nothing.

const words = (list: string) => list.split(/\s+/).filter(Boolean);
const P_NUM = String.raw`(\d{1,3}(?:\.\d{1,2})?|\.\d{1,2})`;
const P_UNIT = String.raw`(?:g|gr|gms?|grams?)`;
const PER = String.raw` ?(?:/|per|a|for (?:every|each)) ?`;
const P_DAY = String.raw`(?: ?(?:/|per|a|each) ?(?:day|d))?`;
const OF_WEIGHT = String.raw`(?: of (?:my )?(?:body ?weight|weight))?`;
const P_VALUE = new RegExp(
  String.raw`(?<![\d.])${P_NUM}(?: ?(?:-|–|to) ?${P_NUM})? ?(?:(?<kg>${P_UNIT}(?: of protein| protein)?${PER}(?:kgs?|kilos?|kilograms?)${P_DAY}${OF_WEIGHT}${P_DAY})|(?<lb>${P_UNIT}(?: of protein| protein)?${PER}(?:lbs?|pounds?)${P_DAY}${OF_WEIGHT}${P_DAY})|(?<g>${P_UNIT}\b(?: ?/ ?(?:day|d)\b)?))`,
  "g"
);
const LIMIT_WORDS =
  /\b(?:no more than|not more than|not (?:to )?(?:go )?(?:over|above|exceed)|(?:don't|do not|shouldn't|should not|never) (?:to )?(?:go (?:over|above)|exceed|eat more than|have more than)|under|below|less than|at most|up to|max(?:imum)?(?: of)?|capped(?: at)?|cap(?: at)?|limit(?:ed|ing)?|restrict(?:ed)?|ceiling|or less|or under|tops)\b/g;
const MIN_WORDS =
  /\b(?:(?:not|(?:shouldn't|should not|don't|do not|never) (?:to )?)(?: ?go| ?drop| ?eat| ?get)? ?(?:under|below|less than)|at least|no less than|not less than|min(?:imum)?(?: of)?|or more|or above)\b/g;
const P_FRAME = new Set(
  words(`my the an i i'm me it is it's to be at of on for with and that this a per day daily each in total protein
    intake target goal number amount diet eating eat eats have has having get getting keep keeping kept stay stick
    go aim aiming hit put set said says say told tells recommended recommends recommend advised advises advice wants want
    asked asks suggested suggests suggest prescribed ordered gave given been was by from should must need needs can could
    only about around roughly approximately kidney kidneys renal because ckd low lower reduce cut down doctor's
    nephrologist's dietitian's has i'm says also so max cap capped limited put on under note notes visit letter plan body weight bodyweight right please`)
);
const OWN_LEAD = new RegExp(
  String.raw`^(?:(?:(?:can|could) we |let's |lets )?(?:keep|set|make|change|lower|drop|cut|reduce|put|bring|hold) (?:my |the )?(?:daily )?protein|use|i(?:'d| would)? (?:want|prefer|rather|like|choose|chose|decided|plan)|${IM} (?:aiming|going|sticking|happy|comfortable)|my (?:daily )?(?:own )?protein (?:target|goal|number|limit)|i(?:'ll| will) (?:stick|stay|aim|go|keep|do|eat))\b`
);
/** "My protein target is 160 g" may only repeat the number Cairn gave them. */
const OWN_REPORT = /^my (?:daily )?protein (?:target|goal|number|limit)\b/;
const OWN_FRAME = new Set([
  ...words(`my the an i i'm me it is to be at of on for and a per day daily each protein intake target goal number eating
    use eat have having get keep stay stick go aim aiming set put want only about around lower reduce cut down please should
    can could we let's lets make change drop bring hold i'd would prefer rather like choose chose decided plan going
    sticking happy comfortable own i'll will do fine good`),
]);
const CLINICIAN_WORDS = new Set(
  words(`doctor doc dr physician gp nephrologist endocrinologist dietitian dietician nutritionist specialist clinician
    midwife obstetrician ob obgyn ob-gyn nurse practitioner consultant care team medical family primary sports`)
);
const BARE_CLINICIAN = new RegExp(
  String.raw`^${CLINICIAN}(?='s| (?:said|says|told|wants|wanted|asked|recommend|advise|suggest|put|has|had|lifted|removed|capped|limited|set|gave|prescribed|ordered|keeps))`
);
const HAS_CLINICIAN = new RegExp(String.raw`\b(?:my|the) ${CLINICIAN}(?:'s)?\b`);
const CLINICIAN_LEAD = new RegExp(
  String.raw`^(?:my|the) ${CLINICIAN} (?:(?:has|have) )?(?:said|says|told me|tells me|wants(?: me)?|wanted(?: me)?|asked me|recommended|recommends|advised(?: me)?|advises(?: me)?|suggested|suggests|put me|has me|got me|keeps me|capped me|limited me|set me|confirmed|diagnosed me)\b`
);

const NO_CLINICIAN_LIMIT = [
  full(
    String.raw`(?:my|the) ${CLINICIAN} (?:has |have )?(?:lifted|removed|dropped|ended|stopped|took off|taken off) (?:the|my) (?:low )?protein (?:limit|restriction|cap|target|number)(?: ${RECENT})?`
  ),
  full(
    String.raw`(?:my|the) ${CLINICIAN} (?:said|says|told me)(?: that)? i (?:no longer (?:need|have) to|don't (?:need|have) to|do not (?:need|have) to|can stop) (?:limit(?:ing)?|restrict(?:ing)?|watch(?:ing)?) (?:my )?protein(?: any ?more)?`
  ),
  full(String.raw`${IM} (?:no longer|not) on a (?:low[ -]protein diet|protein (?:limit|restriction))(?: any ?more)?`),
  full(String.raw`i (?:don't|do not|no longer) have (?:a|the|any) protein (?:limit|restriction|number from (?:my|the) ${CLINICIAN})(?: any ?more)?`),
  full(
    String.raw`(?:the|my) protein (?:limit|restriction) (?:is|was|has been) (?:lifted|gone|over|removed)(?: ${RECENT})?`
  ),
];
/** "My doctor never told me 40 g": it was never theirs, which is more than "no longer". */
const NEVER_A_LIMIT = [
  full(
    String.raw`(?:my|the|no|a|any) ${CLINICIAN} (?:has |have )?(?:never|didn't|did not|hasn't|ever) (?:ever )?(?:told me|tell me|said|say|gave me|give me|set|put me on|mentioned|limited|asked|recommended|prescribed)\b(?: \S+){0,8}`
  ),
  full(
    String.raw`(?:nobody|no one|no doctor) (?:has )?(?:ever )?(?:told me|said|gave me|set|put me on|limited)\b(?: \S+){0,8}`
  ),
  full(
    String.raw`(?:my|the) ${CLINICIAN} (?:doesn't|does not|don't|isn't) (?:limit(?:ing)?|restrict(?:ing)?|cap(?:ping)?|set(?:ting)?) (?:my |a )?protein(?: \S+){0,3}`
  ),
  full(
    String.raw`(?:that|the|this) (?:${P_NUM} ?${P_UNIT} )?(?:of )?protein (?:number|limit|target|cap|thing) (?:is|was|isn't|is not|wasn't) (?:\S+ ?){1,6}`
  ),
];
const NO_CLINICIAN_KCAL = [
  full(
    String.raw`(?:my|the) ${CLINICIAN} (?:has |have )?(?:lifted|removed|dropped|ended|stopped|took off|taken off) (?:the|my) calorie (?:limit|restriction|cap|target|number)(?: ${RECENT})?`
  ),
  full(String.raw`i (?:don't|do not|no longer) have (?:a|the|that|any) (?:calorie (?:limit|restriction|number|target)|calories? (?:set|given))(?: (?:from|by) (?:my|the) ${CLINICIAN})?(?: any ?more)?`),
  full(String.raw`(?:the|my) calorie (?:limit|restriction) (?:is|was|has been) (?:lifted|gone|over|removed)(?: ${RECENT})?`),
];
const USUAL = String.raw`(?:usual|normal|regular|standard|recommended|default)`;
const PLACE = String.raw`(?:target|number|range|goal|one)`;
const OWN_USUAL = [
  full(
    String.raw`(?:(?:can|could) we |let's |lets )?(?:(?:go|put it|set it|switch|move) back to|use|give me|return to|reset(?: it)? to|set (?:it|my protein|protein) (?:back )?to) (?:the |my |your )?${USUAL} protein(?: ${PLACE})?`
  ),
  full(String.raw`(?:set|put|move|change|bring) (?:my |the )?protein back to (?:the |my )?${USUAL}(?: ${PLACE})?`),
];

function proteinNumberIn(clause: string): { number: ProteinNumber; rest: string } | null {
  // Every value it reads is digits and then a "g".
  if (mayRuleOut(/\d ?g/.test(clause))) return null;
  const hits = [...clause.matchAll(P_VALUE)];
  if (hits.length !== 1) return null;
  const hit = hits[0];
  const at = hit.index ?? 0;
  const low = Number(hit[1]);
  const high = hit[2] == null ? null : Number(hit[2]);
  if (!Number.isFinite(low) || (high != null && !(high > low))) return null;
  const outside = `${clause.slice(0, at)} § ${clause.slice(at + hit[0].length)}`;
  const perKg = hit.groups?.kg != null;
  const perLb = hit.groups?.lb != null;
  if (!perKg && !perLb && !/\bprotein\b/.test(clause)) return null;
  // A range has a top, and the top is its limit.
  const bound: ProteinBound =
    outside.search(MIN_WORDS) >= 0
      ? "minimum"
      : outside.search(LIMIT_WORDS) >= 0
        ? "limit"
        : high != null
          ? "limit"
          : "target";
  const value = bound === "minimum" ? low : (high ?? low);
  const kg = perKg ? value : perLb ? value * LB_PER_KG : null;
  if (kg != null ? kg < 0.3 || kg > 3.5 : value < 20 || value > 350) return null;
  // A day's protein is not a serving: a small bare number needs its "a day".
  if (kg == null && value < 40 && !/\b(?:day|daily|d)\b/.test(clause)) return null;
  return {
    number: {
      bound,
      g_per_kg: kg == null ? null : Math.round(kg * 100) / 100,
      g_per_day: kg == null ? Math.round(value) : null,
    },
    rest: outside.replace(MIN_WORDS, " ").replace(LIMIT_WORDS, " "),
  };
}

// ---- a calorie number from their care team ------------------------------------------
// "My doctor wants me at 1,800 calories a day". An amount to cut or burn is not one.

const K_VALUE =
  /(?<![\d.,])(\d{1,2},\d{3}|\d{3,4}|\d(?:\.\d)?k)(?: ?(?:-|–|to) ?(\d{1,2},\d{3}|\d{3,4}|\d(?:\.\d)?k))? ?-?(?:kilo)?(?:calories?|kcals?|cals?)\b/g;
const DOWN_TO = /\b(?:cut|reduce|lower|drop|bring|go|get|come|eat|stick|keep|stay)(?: (?:my|me|it))?(?: (?:calories|intake|food))?(?: (?:down|up|back))? (?:to|at|around)\b/g;
const K_FRAME = new Set([
  ...[...P_FRAME].filter((word) => !/^(?:cut|reduce|lower|low|protein|total)$/.test(word)),
  ...words("calories calorie kcal food energy daily intake total up diet's plan meal"),
]);
const kcalOf = (text: string): number =>
  /k$/.test(text) ? Math.round(Number(text.slice(0, -1)) * 1000) : Number(text.replace(",", ""));

function readClinicianKcal(clause: string, clinicianSpoke: boolean): CareStatement | null {
  if (some(NO_CLINICIAN_KCAL, clause)) return { topic: "clinician_kcal", state: "off" };
  if (!HAS_CLINICIAN.test(clause) && !clinicianSpoke) return null;
  if (mayRuleOut(/\d.*(?:cal|kcal)/.test(clause))) return null;
  const hits = [...clause.matchAll(K_VALUE)];
  if (hits.length !== 1) return null;
  const [hit] = hits;
  const low = kcalOf(hit[1]);
  const high = hit[2] == null ? null : kcalOf(hit[2]);
  const at = hit.index ?? 0;
  const outside = `${clause.slice(0, at)} § ${clause.slice(at + hit[0].length)}`.replace(/\/ ?(?:day|d)\b/g, " ");
  const bound: ProteinBound =
    outside.search(MIN_WORDS) >= 0
      ? "minimum"
      : outside.search(LIMIT_WORDS) >= 0
        ? "limit"
        : high != null
          ? "limit"
          : "target";
  const kcal = bound === "minimum" ? low : (high ?? low);
  if (!(kcal >= 400 && kcal <= 6000) || (high != null && !(high > low))) return null;
  const rest = outside.replace(MIN_WORDS, " ").replace(LIMIT_WORDS, " ").replace(DOWN_TO, " ");
  return onlyWords(rest, K_FRAME, CLINICIAN_WORDS)
    ? { topic: "clinician_kcal", state: "on", kcal: { bound, kcal } }
    : null;
}

const onlyWords = (rest: string, ...allowed: ReadonlySet<string>[]): boolean =>
  rest.split(/\s+/).every((word) => !word || word === "§" || allowed.some((set) => set.has(word)));

// ---- allergies -----------------------------------------------------------------
// Only foods anyone lists as an allergy: "allergic to mornings" is a joke, and so is running.

const FOODS =
  "peanut butter|pine nuts?|brazil nuts?|macadamia nuts?|cashew nuts?|tree ?nuts?|peanuts?|groundnuts?|walnuts?|almonds?|cashews?|pecans?|pistachios?|hazelnuts?|macadamias?|chestnuts?|nuts?|shellfish|seafood|shrimps?|prawns?|crabs?|lobsters?|crayfish|crawfish|langoustines?|crustaceans?|mollus[ck]s?|oysters?|mussels?|clams?|scallops?|squid|calamari|octopus|snails?|fish|salmon|tuna|cod|haddock|halibut|tilapia|trout|herring|sea ?bass|catfish|snapper|sardines?|mackerel|anchov(?:y|ies)|(?:cow's |cows |goat |goat's |dairy )?milk|dairy|casein|whey|lactose|cheese|butter|cream|yogh?urt|egg whites?|egg yolks?|eggs?|wheat|gluten|barley|rye|spelt|semolina|malt|bread|pasta|soy(?:a)?|soy ?beans?|edamame|tofu|sesame(?: seeds?| oil)?|tahini|mustard|celery|celeriac|lupine?|sul(?:ph|f)ites?|kiwis?|kiwi ?fruit|bananas?|avocados?|strawberr(?:y|ies)|raspberr(?:y|ies)|blueberr(?:y|ies)|berries|cherr(?:y|ies)|citrus|oranges?|lemons?|limes?|grapefruit|grapes?|apples?|pears?|plums?|apricots?|peach(?:es)?|stone ?fruits?|figs?|mango(?:es|s)?|papayas?|pineapples?|melons?|watermelon|tomato(?:es)?|corn|maize|oats?|oatmeal|rice|legumes?|lentils?|chickpeas?|beans?|peas?|garlic|onions?|mushrooms?|bell peppers?|peppers?|paprika|eggplants?|aubergines?|nightshades?|zucchini|cucumbers?|pumpkin|squash|coconuts?|chocolate|cocoa|coffee|honey|red meat|beef|pork|chicken|turkey|lamb|gelatine?|sunflower seeds?|poppy ?seeds?|chia(?: seeds?)?|flax(?: ?seeds?)?|seeds|buckwheat|quinoa|spinach|lettuce|carrots?|beetroot|beets?|sweet potato(?:es)?|potato(?:es)?|cinnamon|ginger|vanilla|yeast|msg";
const FOOD = String.raw`(?:(?:all|any|most|raw|some|both) )?(?:${FOODS})`;
const FOOD_JOIN = String.raw`(?: ?, ?(?:and |or )?| and | or | & | ?/ ?)`;
const FOOD_LIST = String.raw`(${FOOD}(?:${FOOD_JOIN}${FOOD})*)`;
const NOT_ALLERGIC = [
  full(String.raw`${IM} (?:not|no longer) allergic to ${FOOD_LIST}(?: (?:any ?more|after all|now|at all))*`),
  full(String.raw`i (?:don't|do not|no longer) have (?:an? )?${FOOD_LIST} allerg(?:y|ies)(?: (?:any ?more|after all|at all))*`),
  full(String.raw`${IVE} (?:outgrown|outgrew) (?:my|the) ${FOOD_LIST} allerg(?:y|ies)`),
];

const A_FOOD = new RegExp(String.raw`\b(?:${FOODS}|yogh?urts?|skyr|kefir|oatmeal|bread|pasta|steak|ham|bacon|sausages?|broccoli|zucchini|peppers?|cauliflower|kale|cabbage|cucumbers?|coffee|protein (?:shakes?|powder|bars?)|edamame|tempeh|couscous|smoothies?|hummus|olives?|curry|chili)\b`);
/** Does this short phrase name a food? "Running makes me feel sick" does not. */
export const namesFood = (phrase: string): boolean => A_FOOD.test(phrase.toLowerCase());

function foodsOf(list: string): string[] {
  return list
    .split(new RegExp(FOOD_JOIN))
    .map((item) => item.trim().replace(/^(?:all|any|most|raw|some|both) /, ""))
    .filter(Boolean);
}

// ---- age -----------------------------------------------------------------------

const AGE_TAIL = String.raw`(?: (?:male|female|man|woman|boy|girl|guy|teen|teenager|runner|swimmer|athlete|student|lifter|dancer|footballer|soccer player|wrestler|gymnast|rower|cyclist))*`;
const YEARS_OLD = String.raw`[ -]?(?:years?[ -]old|y ?/? ?o|yrs? old)`;
const AGE_STATED = [
  full(String.raw`${IM} (?:only )?(?:an? )?(${NUM})${YEARS_OLD}${AGE_TAIL}`),
  full(String.raw`i(?:'ve| have)? turned (${NUM})(?: ${RECENT})?`),
];
const AGE_BARE = [full(String.raw`${IM} (?:only )?(\d{1,2})`)];
const AGE_NOTE = [full(String.raw`(${NUM})${YEARS_OLD}${AGE_TAIL}`), full(String.raw`age:? (\d{1,3})`)];

// ---- cutting text into clauses -------------------------------------------------

export function normalizeCareText(text: string | null | undefined): string {
  return String(text ?? "")
    .slice(0, 8000)
    .normalize("NFKC")
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[“”]/g, '"')
    .toLowerCase()
    .replace(/\b(dr|vs|approx|no|st)\./g, "$1")
    .replace(/\bi(m|ve)\b/g, "i'$1")
    .replace(/(?:\.{2,}|…) ?(?=of )/g, " ")
    .replace(/\b(do|does|did|is|are|was|ca|wo|should)nt\b/g, "$1n't")
    .replace(/\bi do have\b/g, "i have")
    .replace(/\b(?:i )?(?:forgot|need|should|wanted|meant) to (?:say|mention|add|tell you)(?: that)? (?=i)/g, "")
    .replace(/\b(\d+) ?(wk|mo|mth)(s?)\b/g, (_all, n, unit, many) => `${n} ${unit === "wk" ? "week" : "month"}${many}`)
    .replace(
      /\b(?:a|one) hundred (?:and )?(ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/g,
      (_all, tens) => String(110 + 10 * "ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ").indexOf(tens))
    )
    .replace(
      /\b(one|two) (ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[ -](one|two|three|four|five|six|seven|eight|nine))?(?= (?:g|grams?)\b)/g,
      (_all, hundreds, tens, ones) => String(100 * NUMBER_WORDS[hundreds] + TENS[tens] + (ones ? NUMBER_WORDS[ones] : 0))
    )
    .replace(/\bd[ei]s[ei]a?s(?:e|es)?\b/g, "disease")
    .replace(/\bill (?=(?:be|eat|keep|go|do|stay|stick) )/g, "i'll ")
    .replace(/\bpre+g+(?:o|ers|gers)?\b|\bpreg[an]*(?:ant|ent|nat|nent)\b/g, "pregnant")
    .replace(/\bbre(?:a|e)?st\s?-?\s?(?:fee+d|fed(?=ing))/g, "breastfeed")
    .replace(/\bdi?[ay]l[iy]s(?:[iy]s|e)\b/g, "dialysis")
    .replace(/\banorexi?[ae]?a\b/g, "anorexia")
    .replace(/\bbull?[ie]m[ie]a\b/g, "bulimia")
    .replace(/\bal+[ea]rg(?:ic|ick|iic)\b/g, "allergic")
    .replace(/\bal+[ea]rgi?(?:e?s|es)\b/g, "allergies")
    .replace(/\bal+[ea]rg(?:y|ie)\b/g, "allergy")
    .replace(/\ballergic too (?=\w)/g, "allergic to ")
    .replace(/\bkid(?:n[iy]|en|ne)y?(?=s?\b (?:disease|failure))/g, "kidney")
    .replace(/\bmis+car+[iy]+(?:a|e)ge?\b/g, "miscarriage")
    .replace(/\bn(?:e|u)phrol?ogist\b/g, "nephrologist")
    .replace(/\bdi[ea]t[ia]?[tc]i?[ao]n\b/g, "dietitian")
    .replace(/\bprot(?:ien|ein|iene|een)\b/g, "protein")
    .replace(/\bcal(?:ories|lories|ores|orys)\b/g, "calories")
    // "Keep my protein at 170": a number for their protein is grams a day.
    .replace(
      /\b((?:keep|hold|set|make|put|change) (?:my |the )?(?:daily )?protein (?:at|to) [4-9]\d|(?:keep|hold|set|make|put|change) (?:my |the )?(?:daily )?protein (?:at|to) [1-3]\d\d)(?=\s*(?:$|[.,;!?\n]|(?:please|thanks|from now on|for now|then|and)\b))/g,
      "$1 g a day"
    );
}

const THEIR_YES = new RegExp(
  String.raw`^(?:(?:ok|okay|yes|yeah|sure|fine|alright|all right|great|then|well|let's|please|just)[ ,.!]*)*(?:do|go with|use|follow|set|take) (?:it to )?(?:what(?:ever)? you(?:'d| would)? (?:recommend|suggest|think is best|think)|your (?:recommendation|recommended (?:number|amount)|suggestion|number|advice))(?: then| please| instead)?[.! ]*$`
);

/** "OK, do what you recommend", said to a reply about protein: the number is Cairn's again. */
export const takesOurProtein = (text: string, coachSaid: string | null | undefined): boolean =>
  /\bprotein\b/i.test(String(coachSaid ?? "")) && THEIR_YES.test(normalizeCareText(text).trim());

const TO_NUMBER = new RegExp(
  String.raw`^(?:(?:no|ok|okay|yes|yeah|sure|fine|alright|all right|great|perfect|cool|then|well|hmm|please|just|actually|so)[ ,.!]*)*(?:(?:let's|lets|i'll|we'll|i'd rather|can (?:you|we)|could (?:you|we)) )?(?:(?:just|please) )?(?:set|make|put|go|do|use|take|keep|leave|change|stick|stay|aim|bump|move|lower|raise|have)(?: (?:it|that|me|mine|my number|the number))?(?: (?:to|at|with|for|on|up to|down to))? (?:about |around )?(\d{2,3})(?: ?(g|gr|grams?))?(?: of protein)?(?: (?:a|per) day)?(?: (?:then|please|instead|for now|thanks))*[.! ]*$`
);

/** "OK, set it to 175", said to a reply about protein: the number they chose, in grams a day. */
export function proteinAnswered(text: string, coachSaid: string | null | undefined): number | null {
  const hit = TO_NUMBER.exec(normalizeCareText(text).trim());
  const about = String(coachSaid ?? "");
  if (!hit || !/\bprotein\b/i.test(about)) return null;
  const g = Number(hit[1]);
  if (g < 40 || g > 350) return null;
  // A bare number may answer something else the reply spoke of ("bench at 175 lb").
  const other = /\b\d[\d,.]* ?(?:lbs?|pounds|kg|bpm|watts?|min(?:utes)?)\b/i.test(about.replace(/g ?\/ ?kg|per kg/gi, ""));
  return hit[2] || !other ? g : null;
}

/** The protein number this message states as theirs, whatever way it is said; null = none. */
export function statedProtein(text: string, coachSaid?: string | null): number | null {
  const said = careStatements(text).filter((s) => s.topic === "own_protein" && s.state === "on" && !s.soft);
  return said[said.length - 1]?.protein?.g_per_day ?? proteinAnswered(text, coachSaid);
}

const sentencesOf = (text: string): string[] =>
  text
    .split(/(?<=[!?])\s*|(?<=\.)\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\d]/u.test(s));

const QUESTION_WORD = String.raw`(?:shall|can|could|should|what|what's|how|how's|is|do|does|will|would|which|any|are|am|where|when|why)`;

// Dictated and unpunctuated text runs on: "did my squats im 14 weeks pregnant". A new clause
// starts at "i'm" and the like, unless the word before it carries the sentence ("she said i'm").
const RUN_ON = /(\S+) (i'm|i am|i have|i've|i had|i was|i got|i gave|i started|i stopped|my (?:doctor|doc|dietitian|nephrologist|midwife))(?= )/g;
const NO_BREAK_AFTER =
  /^(?:if|think|thinks|thought|wish|hope|hoped|hoping|whether|maybe|like|feel|felt|believe|believes|swear|say|says|said|saying|told|me|sure|pretend|pretending|dreamed|dreamt|until|unless|when|whenever|before|after|that|how|why|what|once|while|as|than|where|who|the|a|my|and|or|imagine|suppose|supposing|tell|ask|asked|asks|knew|know|did|because|since|cause|cuz|not|with|from|by|to|of|for|in|at|case|joke|joked|him|her|them|us|everyone|people)$/;

function clausesOf(sentence: string, question: boolean): string[] {
  let s = sentence
    .replace(/[.!?…]+$/g, "")
    .replace(/\.{2,}|…/g, " ; ")
    .replace(LAUGHTER, " ; ")
    // "My mom said so" backs it up; it is not "…, my mom said".
    .replace(/\b(said|says) so\b/g, "agrees")
    // "Anorexia and bulimia" is one thing said, not two clauses.
    .replace(new RegExp(String.raw`(${ED_ONE}) (?:and|&) (?=${ED_ONE})`, "g"), "$1 or ")
    .replace(/(\d+ (?:weeks?|months?)) and (?=\d+ days?)/g, "$1 ");
  if (question) s = s.replace(new RegExp(` (?=${QUESTION_WORD} )`, "g"), " ; ");
  return s
    .replace(RUN_ON, (_all, last: string, start: string) => (NO_BREAK_AFTER.test(last) ? `${last} ${start}` : `${last} ; ${start}`))
    .split(
      /\s*(?:[;:()[\]—–*•]|,(?!\d{3}\b)|\s-{1,2}\s|&|\b(?:and|but|so|because|since|while|although|though|plus|then|now that|given that)\b)\s*/
    )
    .map(cleanClause)
    .filter(Boolean);
}

function cleanClause(raw: string): string {
  let c = raw
    .replace(/["!?]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[-\s.]+|[\s.]+$/g, "");
  c = c.replace(OPENER, "").trim();
  return c
    .replace(CHATTER, " ")
    .replace(FILLER, " ")
    .replace(
      /(?:\b(?:about|around|roughly|nearly|almost|approximately|approx) |~ ?)(?=\d|[a-z]+(?:[ -][a-z]+)? (?:weeks?|months?) (?:pregnant|along))/g,
      ""
    )
    .replace(/(\d)\+(\d) (?=pregnant)/g, "$1 weeks $2 days ")
    .replace(/\s+/g, " ")
    .trim();
}

// A note about them, turned into the words they would use, so one set of patterns reads both.
function asFirstPerson(clause: string): string {
  return clause
    .replace(
      /^(?:the )?(?:user|athlete|person|patient|pt|client)(?: (?:reports?|states?|says?|said|notes?|mentioned)(?: that)?(?: (?:they|she|he))?)?(?='s | (?:is|are|has|have|had|was|were|does|do|used|no longer|never|got|gave|delivered|stopped|started|struggle[ds]?|battled|recovered)\b)/,
      "i"
    )
    .replace(/^i's /, "i'm ")
    .replace(/^(?:is|are) /, "i'm ")
    .replace(/^(?:has|have) /, "i have ")
    .replace(/^(had|was) /, "i $1 ")
    .replace(/^i (?:is|are) /, "i'm ")
    .replace(/^i has /, "i have ")
    .replace(/^i were /, "i was ")
    .replace(/^i does not /, "i do not ")
    .replace(/\b(?:their|her|his)\b/g, "my")
    .replace(BARE_CLINICIAN, "my $&");
}

const KIN =
  /\b(?:wife|husband|partner|girlfriend|boyfriend|sister|brother|mother|mom|mum|father|dad|daughter|son|friend|client|patient)\b/;
const SOLO = /^(?:i|i'm|im|i've|i'd|i'll|we|we're)\b/;
const CONDITION = /^(?:if|even if|what if|say|assuming|when|whenever|unless|until|before|once|whether|in case|maybe|perhaps|after|either)\b/;

// The same few notes and the same profile text are read on every open, and reading one is
// dozens of patterns: what each text says is kept by the text itself.
const HEARD_MAX = 400;
const heard = new Map<string, CareStatement[]>();

/**
 * Every plain statement in the text, in the order it was said. Callers take the last one
 * per topic (allergies add up).
 */
export function careStatements(
  text: string | null | undefined,
  register: CareRegister = "first_person"
): CareStatement[] {
  if (!text) return [];
  const key = `${register}:${text.length > 200 ? hash("sha1", text, "base64") : text}`;
  let said = heard.get(key);
  if (said === undefined) {
    said = readStatements(text, register);
    if (heard.size >= HEARD_MAX) heard.delete(heard.keys().next().value!);
  } else heard.delete(key);
  heard.set(key, said); // the newest use goes last
  return said.length ? structuredClone(said) : [];
}

function readStatements(text: string, register: CareRegister): CareStatement[] {
  // Words wholly in quotes are theirs; a quote inside a sentence is somebody speaking.
  const whole = normalizeCareText(text)
    .trim()
    .replace(/^"([^"]*)"$/, "$1");
  if (!whole) return [];
  const out: CareStatement[] = [];
  const sentences = sentencesOf(whole);
  const others = OTHER_PERSON.test(whole.replace(HAS_CLINICIAN_G, " "));
  const pregnancy = /\b(?:pregnan(?:t|cy)|trimester|miscarr\w+)\b/.test(whole);
  const namesOther = others || /\bwe\b/.test(whole);
  sentences.forEach((sentence, index) => {
    if (NOT_REAL.test(sentence) || sentence.includes('"')) return;
    if (takenBack(sentences[index + 1])) return;
    // "My wife told me. I'm pregnant." and "Her text: I'm pregnant" are somebody else's words.
    const previous = sentences[index - 1] ?? "";
    if (/:$/.test(previous)) return;
    if (HANDS_OVER.test(previous.replace(/[.!…\s]+$/, "")) && !HAS_CLINICIAN.test(previous)) return;
    const question = /\?["')\s]*$/.test(sentence);
    out.push(...allergyIn(sentence, question, register, namesOther));
    const clauses = clausesOf(sentence, question);
    let clinicianSpoke = false;
    // "Saw my dietitian. She wants me at 90 g a day": the pronoun is the clinician.
    let pronounIsClinician = HAS_CLINICIAN.test(previous) && !KIN.test(previous);
    for (const [i, raw] of clauses.entries()) {
      const before = clauses.slice(0, i);
      const after = clauses[i + 1] ?? "";
      let clause = register === "record" ? asFirstPerson(raw) : raw.replace(BARE_CLINICIAN, "my $&");
      if (pronounIsClinician) clause = clause.replace(/^(?:she|he|they)(?='s | )/, "my doctor");
      pronounIsClinician ||= HAS_CLINICIAN.test(clause) && !KIN.test(clause);
      const lead = CLINICIAN_LEAD.exec(clause);
      clinicianSpoke ||= !!lead;
      if (TAKEN_BACK.test(after)) continue;
      if (question && !assertedInQuestion(sentence, raw, after)) continue;
      if (before.some((c) => CONDITION.test(c) || notTheirs(c))) continue;
      // "My doctor said I have CKD" is them passing on their own diagnosis.
      const told = !lead
        ? clause
        : /diagnosed me$/.test(lead[0])
          ? `i was diagnosed ${clause.slice(lead[0].length).trim()}`
          : clause
              .slice(lead[0].length)
              .replace(/^ ?(?:that )?/, "")
              .trim();
      // A bare topic in chat ("CKD", "kidney disease and protein: what's the link") is a subject,
      // not a fact about them.
      const bare = register === "record" || notesOnly(before);
      const note = register !== "first_person" && !namesOther && bare;
      const clinician = clinicianSpoke || HAS_CLINICIAN.test(clause);
      const statement =
        readClause(told, note, { others, pregnancy }) ??
        // "12 weeks pregnant" is a stage, not a subject, so it counts in chat too.
        (!others && bare && STAGE_NOTE.test(told) ? readClause(told, true) : null) ??
        readProtein(clause, clinicianSpoke, register) ??
        readClinicianKcal(clause, clinicianSpoke);
      if (statement && clinician && /\bnutritionist\b/.test(whole) && !STRONGER.test(whole)) {
        if (statement.protein) statement.protein.nutritionist = true;
        if (statement.kcal) statement.kcal.nutritionist = true;
      }
      // "I'm 12 weeks pregnant … we lost it": theirs, whoever "we" is.
      if (statement?.soft && statement.state === "off" && statement.topic === "pregnancy" && out.some((s) => s.topic === "pregnancy" && !s.soft))
        statement.soft = false;
      const kept = statement && clinicianNumber(dated(statement, sentence), sentence);
      if (kept) out.push(kept);
      else if (!statement) amendProtein(out, clause);
    }
  });
  // "I'm pregnant, I think" is not known yet, whichever way it was read.
  const doubts = sentences.some(mayBePregnant);
  if (doubts) for (const s of out) if (s.topic === "pregnancy" && s.state === "on" && s.weeks == null) s.unsure = true;
  for (const s of out) if (s.topic === "dialysis" && s.state === "on" && sentences.some((one) => DIALYSIS_AHEAD.test(one))) s.unsure = true;
  if (register === "record") return out;
  // What the strict reading missed, on topics it said nothing about (food-care-phrases.ts).
  const heard = new Set(out.map((s) => s.topic));
  const placed = new Set(out.flatMap((s) => (s.topic === "allergy" ? (s.foods ?? []) : [])));
  sentences.forEach((sentence, index) => {
    const previous = sentences[index - 1] ?? "";
    if (NOT_REAL.test(sentence) || sentence.includes('"') || /:$/.test(previous)) return;
    if (takenBack(sentences[index + 1])) return;
    if (HANDS_OVER.test(previous.replace(/[.!…\s]+$/, "")) && !HAS_CLINICIAN.test(previous)) return;
    for (const read of phrasesIn(sentence, previous, ANY_FOOD))
      if (read.topic === "allergy") {
        const foods = (read.foods ?? []).filter((food) => !placed.has(food));
        const kept = foods.length ? looseRead({ ...read, foods }, sentence) : null;
        if (kept) out.push(kept);
      } else if (!heard.has(read.topic)) {
        const loose = looseRead(dated(read, sentence), sentence);
        const kept = loose && clinicianNumber(loose, sentence);
        if (kept) out.push(kept);
      }
  });
  return out;
}

/** "I start dialysis in January": not yet. */
const DIALYSIS_AHEAD = /\b(?:(?:i|i'll) start|starting|i'll be on|will be on|going on|about to start|might need|may need) (?:\w+ )?dialysis (?:\w+ )?(?:in|next|soon|tomorrow|on|after|this)\b/;
const HAS_CLINICIAN_G = new RegExp(HAS_CLINICIAN.source, "g");
// Anyone but a nutritionist, who is not a clinician for a kidney limit.
const STRONGER =
  /\b(?:doctor|doc|dr|physician|gp|nephrologist|endocrinologist|dietitian|dietician|specialist|clinician|care team|medical team|renal team|midwife|obstetrician|ob|obgyn|ob-gyn|nurse|consultant)\b/;
// The sentence before gives the floor to somebody else: "My wife just told me", "Her text".
const HANDS_OVER =
  /\b(?:wife|husband|partner|spouse|girlfriend|boyfriend|sister|brother|mother|mom|mum|father|dad|daughter|son|friend|roommate|she|he|they|someone|somebody)(?: just| then)? (?:said|says|told me|told us|texted(?: me)?|wrote(?: me)?|goes|announced|called|messaged(?: me)?|was like)(?: (?:yesterday|today|last night|this morning|the news))?$/;

const AMENDED = new RegExp(
  String.raw`^(?:no )?(?:let's |lets )?(?:make|set|change|put) (?:it|that) (?:to |at )?${P_VALUE.source}(?: of protein)?${P_DAY}$`
);
const CHANGED =
  /\b(?:raised|raising|lowered|changed|dropped|increased|decreased|bumped|moved|instead|rather|make it|make that)\b/;

/** "Set my protein to 200 g. Actually, make it 170 g a day": the later number replaces it. */
function amendProtein(said: CareStatement[], clause: string): void {
  const at = said.map((s) => s.protein != null).lastIndexOf(true);
  if (at < 0 || clause.search(P_VALUE) < 0) return;
  const number = AMENDED.test(clause) ? proteinNumberIn(`protein ${clause}`)?.number : null;
  if (number) said.push({ ...said[at], protein: number });
  // Changed in words not read here: neither number is sure any more.
  else if (CHANGED.test(clause)) said.splice(at, 1);
}

/** An earlier clause that hands the sentence to somebody else ("my wife says", "her news"). */
function notTheirs(clause: string): boolean {
  if (HAS_CLINICIAN.test(clause) || SOLO.test(clause)) return false;
  return SAYING.test(clause) || (OTHER_PERSON.test(clause) && !OTHERS_OWN_CLAUSE.test(clause));
}

/** Every clause so far was itself a bare note, so this one is read the same way. */
const notesOnly = (before: readonly string[]): boolean => before.every((clause) => readClause(clause, true) != null);

/** In a question only a statement the question then follows counts: "I'm pregnant, can I squat?" */
function assertedInQuestion(sentence: string, clause: string, after: string): boolean {
  if (new RegExp(`^${QUESTION_WORD}\\b`).test(after)) return true;
  return after === "" && ["since", "now that", "given that"].some((word) => sentence.includes(`${word} ${clause}`));
}

function some(patterns: readonly StemPattern[], clause: string): RegExpExecArray | null {
  for (const pattern of patterns) {
    const match = pattern.exec(clause);
    if (match) return match;
  }
  return null;
}

function gestationWeeks(match: RegExpExecArray): number | null {
  const weeks = numberOf(match.groups?.weeks);
  if (weeks != null) return weeks;
  const months = numberOf(match.groups?.months);
  return months != null ? Math.round(months * 4.345) : null;
}

// "22 weeks", "22w3d", "22+3", "twenty two weeks", "22 to 23 weeks" (read as 22).
const GESTATION = new RegExp(
  String.raw`(?<![\d.+-])\b(?:(?<low>\d{1,2}) ?(?:-|\u2013|to|or) ?)?(?:(?<n>forty[\s-](?:one|two)|${NUM})(?:\.\d| and a half)? ?(?:we+k+s?|weaks?|wks?|w)(?![a-z])(?:,? ?(?:and )?\d ?(?:days?|d)(?![a-z]))?|(?<plus>\d{1,2}) ?\+ ?[0-6](?!\d)(?: ?weeks?)?)`,
  "g"
);
const HOW_FAR_ALONG =
  /^(?:(?:i'm|i am|it's|its|but|at|now|about|around|roughly|approximately|approx|nearly|almost|only|just|already|actually|currently|exactly|like|probably|pregnant|expecting|with|twins|and|so|~)[ ,.!]*)*$/;
/** "22 weeks left", "18 more weeks", "6 weeks postpartum": a time that is not how far along they are. */
const ANOTHER_TIME =
  /^[^,.;!?\n]*\b(?:ago|left|to go|go|more|until|till?|before|away|from now|remain\w*|post ?-?partum|pp|old|later|since|back|early|earlier|late|after|or)\b/;

const YES_LEAD =
  /^\W*(?:(?:oh|um|uh|well|haha|lol|omg)\b[ ,.!]*)*(?:yes+|yeah+|yep|yup|yea|ya|aye|correct|i am)\b(?!')[ ,.!-]*/;
const NO_LEAD =
  /^\W*(?:(?:oh|um|uh|well|haha|lol|omg|sorry)\b[ ,.!]*)*(?:(?:(?:no|nope|nah|wrong|incorrect|(?:that's|thats) (?:not right|wrong)|not (?:quite|really|right|exactly))\b[ ,.!-]*)+(?:(?:wait|way|sorry|actually)\b[ ,.!-]*)*|(?=not \d))/;

/**
 * How far along they say they are after a "yes", or a "no" to the weeks on file (1 to 42), with the answer written plainly
 * ("yes, 22 weeks", so that no spelling of it hides the yes) and what they said besides. Null when no
 * week is given, more than one is, or the number may be something else ("due in 6 weeks", "she's 22").
 */
export function weeksAnswered(
  said: string,
  onFile?: number | null
): { weeks: number; said: string; rest: string; no: boolean } | null {
  const yes = YES_LEAD.exec(said)?.[0];
  const lead = yes ?? NO_LEAD.exec(said)?.[0];
  if (lead == null) return null;
  // "22 weeks, not 14" says 22, and so does "not 14, 22" where 14 is on file.
  let notThat = false;
  // "I was 14 weeks last week, 15 now" says 15.
  const all = said.slice(lead.length);
  const now = all.replace(/\bi was (?:at )?\d{1,2} ?(?:weeks?|w)\b[^,.;!\n]*?(?:[,.;!\n]+|\b(?:and|but)\b|$)\s*/, "");
  const told = (now === all ? all : now.replace(/^(\W*(?:(?:and|but|so|i'm|it's|now|at) )*\d{1,2})(?=(?: (?:now|today))?\W*$)/, "$1 weeks"))
    .replace(/[ ,]*\b(?:and )?not (?:at )?(\d{1,2})(?: ?(?:weeks?|w))?(?=\s*(?:$|[,.;!\n]|but\b))/g, (_all, n) => {
      notThat ||= Number(n) === onFile;
      return "";
    })
    .replace(/^(\W*(?:(?:but|i'm|it's) )*\d{1,2})(?=\W*$)/, (bare) => (notThat ? `${bare} weeks` : bare));
  const found = [...told.matchAll(GESTATION)].flatMap((hit) => {
    const high = numberOf(hit.groups?.n?.replace(/\s+/g, " ") ?? hit.groups?.plus);
    const low = numberOf(hit.groups?.low);
    const before = told.slice(0, hit.index);
    const after = told.slice(hit.index + hit[0].length);
    const own = /[^,.;!\n]*$/.exec(before)?.[0] ?? "";
    if (high == null || high < 1 || high > 42 || !HOW_FAR_ALONG.test(own.trim()) || ANOTHER_TIME.test(after)) return [];
    if (low != null && (low >= high || high - low > 2)) return [];
    return [{ weeks: low ?? high, before: before.slice(0, before.length - own.length).trim(), after }];
  });
  if (!found.length || found.some((hit) => hit.weeks !== found[0].weeks)) return null;
  const [{ weeks, before, after }] = found;
  // "38 weeks healthy boy": the baby is said beside it, not asked for.
  const besides = after.replace(/^ (?=(?:(?:and|with|it's|its|a|healthy|beautiful|little|baby) )*(?:boy|girl|baby|twins)\b)/, ", ");
  return { weeks, said: `yes, ${before ? `${before} ` : ""}${weeks} weeks${besides}`, rest: `${before} ${after}`.trim(), no: yes == null };
}

const DAYS: Record<string, number> = { d: 1, w: 7, m: 30, y: 365 };
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** How many days ago a clause puts something; null when it does not say. */
export function daysAgo(clause: string): number | null {
  const counted = new RegExp(String.raw`(${NUM}|a few|a couple(?: of)?|a) (day|week|month|year)s? ago`).exec(clause);
  if (counted) {
    const n = /^a few/.test(counted[1]) ? 3 : /^a couple/.test(counted[1]) ? 2 : counted[1] === "a" ? 1 : numberOf(counted[1]);
    return (n ?? 0) * DAYS[counted[2][0]];
  }
  if (/\b(?:yesterday|last night)\b/.test(clause)) return 1;
  if (/\blast week\b/.test(clause)) return 7;
  if (/\blast month\b/.test(clause)) return 30;
  return WEEKDAYS.some((day) => clause.includes(day)) ? 3 : null;
}

/** One they chose is not called a loss. */
const CHOSEN = /\b(?:abortion|terminat\w+|ended (?:the|my) pregnancy)\b/;
const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const JUST_NOW =
  /\b(?:just|finally|today|tonight|this (?:morning|week)|(?:is|are|'s) here|here!|arrived|right now|miscarrying|having a miscarriage|no heartbeat|recently|the other day|(?:one|1) day old|newborn)\b/;

/** "In august", "on march 3rd", "last may": when, and nothing about whether. */
export const withoutMonth = (text: string): string =>
  text.replace(new RegExp(String.raw`\b(?:back )?(?:in|on|last) (?:early |mid |late |the \d{1,2}(?:st|nd|rd|th)? of )?${MONTH}\b(?: \d{1,2}(?:st|nd|rd|th)?\b)?(?:,? (?:19|20)\d\d)?`, "g"), " ");
/** When a sentence puts an ending, for one that is known to speak of it. */
export const whenEnded = (sentence: string): CareStatement =>
  dated({ topic: "pregnancy", state: "off", ended_days: null }, sentence);
const A_CHILD = new RegExp(
  String.raw`^(?:(?:(?:he|she|they|(?:the|my|our) (?:baby|babies|twins|little one|boy|girl))(?:'s| is|'re| are)|i have|i've got|with)(?: (?:now|already|about|almost|over|just|nearly|a|an))* (?<n>${NUM})[ -](?<unit>day|week|month)s?[ -]old|(?:my|our) (?:son|daughter)(?:'s| is)(?: (?:now|already|about|almost|over|just|nearly))* (?<own>${NUM})[ -](?<ownUnit>day|week|month)s?(?:[ -]old)?)(?: (?:now|already|today))*$`
);
/** "She's 3 months old", "my son is four months": days since a birth. "She's five months" may be a bump. */
export function childDaysIn(clause: string): number | null {
  const child = A_CHILD.exec(clause)?.groups;
  const n = numberOf((child?.n ?? child?.own)?.replace(/\s+/g, " "));
  return n == null ? null : n * ({ day: 1, week: 7, month: 30 }[child!.unit ?? child!.ownUnit] ?? 30);
}
/** What an answer says after its "yes"; null when it does not open with one. */
export const afterYes = (said: string): string | null => {
  const lead = YES_LEAD.exec(said)?.[0];
  return lead == null ? null : said.slice(lead.length).trim();
};

/** An ending with no day in its own words takes one from the rest of its sentence, if there is one. */
function dated(statement: CareStatement, sentence: string): CareStatement {
  if (statement.topic !== "pregnancy" || statement.ended_days !== null) return statement;
  const days = daysAgo(sentence);
  if (days != null) return { ...statement, ended_days: days };
  if (/\b(?:(?:some|many|a few|a couple of|several) )?years (?:ago|back)\b|\b(?:ages|a long time|long) ago\b|\bwhen i was (?:young|younger|in my|a teen|\d\d)/.test(sentence))
    return { ...statement, ended_days: 1000 };
  const year = /\b(?:19|20)\d\d\b/.exec(sentence)?.[0];
  const month = new RegExp(String.raw`\b(?:in|on|last|back in|early|late|mid|since|of) (?:early |late |mid )?(${MONTH})\b`).exec(sentence)?.[1];
  if (year || month)
    return {
      ...statement,
      ended_on: { ...(month ? { month: MONTHS.indexOf(month.slice(0, 3)) + 1 } : {}), ...(year ? { year: Number(year) } : {}) },
    };
  if (/\blast year\b/.test(sentence)) return { ...statement, ended_on: { year: -1 } };
  return JUST_NOW.test(sentence) ? { ...statement, ended_days: 0 } : statement;
}

// ---- a clinician's number, read twice ------------------------------------------------
// The words fit; these say whose number it is, whether it still holds and whether it was an order.

/** An opinion about a number, or a doctor who is not theirs. */
const NOT_AN_ORDER =
  /\b(?:too (?:low|high|little|much|few|many|strict|aggressive)|enough|nowhere (?:near|close)|asked (?:me )?(?:if|whether|what|how|why|when|about|do|did|am|are)|laugh\w*|shock\w*|horrif\w*|alarmed|appalled|worried|concerned|surprised|upset|joked|disagree\w*|nonsense|ridiculous|(?:on|from|in) (?:the )?(?:tv|television|radio|you ?tube|tik ?tok|instagram|facebook|reddit|internet|podcast|news)|online|youtuber?|(?:a|some|another|this|that|his|her|their) (?:random |famous |online )?(?:doctor|doc|physician|dietitian|dietician|nutritionist|specialist|nurse)|(?:her|his|their) own|herself|himself|when i (?:said|told)|i was (?:eating|at|on)|i'm (?:eating|only eating))\b|n't enough\b/;
const NO_LONGER =
  /\b(?:no longer|(?:not|n't)\b.{0,40}\bany ?more|lift(?:ed|s)|removed|took me off|taken me off|dropped (?:the|that|my)|scrapped|ended (?:the|that|my)|stopped)\b/;
const ONCE =
  /\b(?:used to|years ago|months ago|back (?:then|when|in)|at (?:first|one point)|initially|originally|in the past|until (?:last|recently|he|she|they|i (?:got|had|was)|\w+day)|before (?:my|the|i)|last (?:year|spring|summer|fall|autumn|winter)|(?:that's|it's|that is|now) (?:over|done|behind me)|when i was|not any ?more|but not now)\b/;
const PAST_ORDER = /\b(?:wanted|had me|was|were|had put|asked|thinks?|thought|might|maybe|possibly|probably|considering|talked about|mentioned|if)\b/;
const ORDER =
  /\b(?:wants?|needs?|has|put|puts|set|sets|keeps?|keeping|told|tells|said|says|prescribed|prescribes|recommends?|recommended|advised|advises|suggests?|suggested|gave|gives|limits?|limited|capped|caps|restricts?|restricted|ordered|orders|raised|lowered|changed|moved|increased|reduced|dropped|bumped|cut|brought|took|approved|okayed|i'm|i am|(?:target|limit|number|goal|intake|cap|calories|protein) (?:is|at|of))[: ]+(?:(?:me|us|my|to|at|on|a|an|be|eat|eating|get|getting|aim|aiming|for|stay|staying|stick|keep|it|under|over|below|above|around|about|between|no (?:more|less|lower|higher|fewer)|not|don't|do|never|shouldn't|more|less|fewer|go|than|max|maximum|minimum|min|least|most|up|the|that|i|should|need|must|can|daily|day|per|each|calories?|calorie|kcal|protein|intake|goal|target|limit|cap|number|of|is|now|currently|strictly|exactly|hit|take|have|consume|down|and|from|\d[\d,.]*|g|grams|only|just|roughly|approximately|diet|new|exceed)[,: ]+)*~?\d/;
/** "1,800 calories a day, doctor's orders", "90 g per my dietitian". */
const ORDER_AFTER = /\d.{0,40}\b(?:orders?|per|from|by|prescribed|as told)\b.{0,20}\b(?:doctor|doc|dr|physician|gp|nephrologist|dietitian|specialist|midwife|ob|team|cardiologist|endocrinologist|nurse)\b|\bdoctor'?s'? orders?\b/;
const TALKED_ABOUT =
  /\d(?: ?(?:k?cals?|calories?|calorie|g|grams|of|protein|a|per|each|day|daily|kg|kilo|diet|or so|total))*,? (?:would|will|could|can|can't|should|shouldn't|won't|wouldn't|isn't|doesn't|seems?|sounds?|looks?|makes?|is|are|may)\b|\b(?:whether|unless|except)\b/;

const UNIT_OF = String.raw`(?:k?cals?|kilocalories|calories?|calorie|kcals?|g|gr|grams?)`;
/** "Cut 500 calories", "300 calories more", "a 500 calorie deficit": how much to change by, no daily number. */
const AMOUNT = new RegExp(
  String.raw`\b(?:cut|drop|trim|reduce|lower|lose|shave|remove|skip|add|raise|increase|decrease|burn|extra|another|additional|(?<!no |not )(?:more|less|fewer)(?! than))\b(?: (?!to\b|at\b|under\b|below\b|than\b)[a-z']+){0,5} ~?\d[\d,.]* ?${UNIT_OF}\b|\d[\d,.]* ?${UNIT_OF}(?: of \w+| protein| a day| per day| daily)* (?<!or )(?:more|less|fewer|extra|deficit|surplus|(?:under|below|above|over|off|from) (?:my|what|maintenance|tdee))\b`
);

function clinicianNumber(statement: CareStatement, sentence: string): CareStatement | null {
  if (statement.topic !== "clinician_protein" && statement.topic !== "clinician_kcal") return statement;
  if (statement.state === "off") return statement;
  if (AMOUNT.test(sentence)) return null;
  // An opinion about this number is no order; one further on in the sentence may be about another.
  if (NOT_AN_ORDER.test(sentence)) {
    const n = String(statement.kcal?.kcal ?? statement.protein?.g_per_kg ?? statement.protein?.g_per_day ?? "");
    const near = sentence.split(/,\s|[;:()]| - |\bbut\b/).filter((part) => part.replace(/(\d),(\d)/g, "$1$2").includes(n));
    return near.some((part) => NOT_AN_ORDER.test(part)) || !near.length ? null : { ...statement, unsure: true };
  }
  if (NO_LONGER.test(sentence)) return { topic: statement.topic, state: "off" };
  if (ONCE.test(sentence)) return { topic: statement.topic, state: "off", unsure: true };
  // Only what reads as an order acts; a number that comes up any other way is asked about.
  const order = ORDER.test(sentence) || ORDER_AFTER.test(sentence);
  return !order || PAST_ORDER.test(sentence) || TALKED_ABOUT.test(sentence) ? { ...statement, unsure: true } : statement;
}

/** "I used to be on dialysis", "it went away": over, so asked about only where it is on record. */
const OVER =
  /\b(?:used to (?:be|have)|until (?:the|my|i got (?:a|my)) (?:kidney |new )?(?:transplant|kidney|surgery)|before (?:my|the|i got (?:a|my)) (?:new )?(?:kidney|transplant)|misdiagnos\w*|went away|cleared me(?! (?:to|for))|(?:was|were|is) (?:a|just a) mistake|false alarm|mixed up|grew out of|outgr[eo]wn?|as a (?:kid|child|baby)|when i was (?:little|small|a kid|a child|young))\b/;
const MAY_BE_OVER = new Set<CareTopic>(["pregnancy", "breastfeeding", "ckd", "dialysis", "allergy"]);
const FIRST_PERSON = /\b(?:i|i'm|i've|im|me|my|mine|we|we're|our|here)\b/;

const LONG_AGO = /\byears? (?:ago|back)\b|\b(?:pregnancy|breastfeeding|nursing) (?:was|were)\b|\blast year\b|\bin (?:19|20)\d\d\b/;

/** What the looser reading heard, set beside the rest of its sentence. */
function looseRead(read: CareStatement, sentence: string): CareStatement | null {
  if (read.state !== "on" || !MAY_BE_OVER.has(read.topic)) return read;
  if ((read.topic === "pregnancy" || read.topic === "breastfeeding") && LONG_AGO.test(sentence))
    return read.weeks == null && !/\b(?:i'm|i am|now|again)\b/.test(sentence) ? null : { ...read, unsure: true };
  if (OVER.test(sentence) && !(read.topic === "ckd" && /\btransplant\b/.test(sentence)))
    return { topic: read.topic, state: "off", unsure: true, ...(read.foods ? { foods: read.foods } : {}) };
  // "CKD stage 3, what does that mean for protein?" may only be a subject.
  return ((read.topic === "ckd" || read.topic === "dialysis") && !FIRST_PERSON.test(sentence)) ||
    (read.topic === "dialysis" && DIALYSIS_AHEAD.test(sentence))
    ? { ...read, unsure: true }
    : read;
}

function spanDays(count: string | undefined, unit: string | undefined): number | null {
  const n = numberOf(count);
  return n != null && unit ? n * DAYS[unit[0]] : null;
}

/** The child's age, off "my 3 month old" or "my newborn"; null when they did not say. */
function childDays(clause: string): number | null {
  const old = new RegExp(String.raw`(${NUM})[ -](day|week|month|year)s?[ -]old`).exec(clause);
  if (old) return spanDays(old[1], old[2]);
  if (/\bnewborn\b/.test(clause)) return 0;
  return /\btoddler\b/.test(clause) ? 365 : null;
}

// What may follow a whole statement in a sentence with no punctuation ("i have ckd what should i
// eat"). "Pregnant with ideas" and "pregnant looking" do not.
const GOES_ON = new RegExp(
  String.raw`^(?:${QUESTION_WORD}|i|i'm|i've|i'd|i'll|my [a-z]+ (?:is|are|was|hurts?|keeps?|has|have|wants?|feels?|says?|said|told|does|doesn't|won't)|we|please|pls|do|need|don't|(?:trying|looking|hoping|wanting|planning|want|need) (?:to|for)|if (?:that|it) (?:matters|helps)|if you)\b`
);

type Reading = (clause: string) => CareStatement | null;

/** The whole clause, or a whole statement at its start that a new thought follows. */
function readWholeOrStart(clause: string, read: Reading): CareStatement | null {
  const whole = read(clause);
  if (whole) return whole;
  const all = clause.split(" ");
  for (let n = Math.min(all.length - 1, 14); n >= 2; n--) {
    if (!GOES_ON.test(all.slice(n).join(" "))) continue;
    const start = read(all.slice(0, n).join(" "));
    // "I'm 17 what" is an age; a bare one before anything else is not ("i'm 17 today").
    if (start) return start;
  }
  return null;
}

interface Around {
  /** The text names somebody else, so "the baby is here" may be theirs. */
  others: boolean;
  /** The text speaks of a pregnancy, so "we lost it" is about that. */
  pregnancy: boolean;
}

const readClause = (clause: string, note: boolean, around: Around = { others: false, pregnancy: false }) =>
  readWholeOrStart(clause, (words) => readOne(words, note, around));

/** "We lost the baby" and "the baby is here" may come from the partner. */
const theirsToo = (clause: string): { soft?: boolean } => (/^i(?:'| )/.test(clause) ? {} : { soft: true });

function readOne(clause: string, note: boolean, around: Around): CareStatement | null {
  if (some(LOST, clause) || (LOST_IT.test(clause) && around.pregnancy && !around.others))
    return { topic: "pregnancy", state: "off", ended_days: daysAgo(clause), ...(CHOSEN.test(clause) ? {} : { loss: true }), ...theirsToo(clause) };
  if (some(BORN, clause) && !(around.others && !/^(?:i|i've|my|our)\b/.test(clause)))
    return { topic: "pregnancy", state: "off", ended_days: daysAgo(clause), ...theirsToo(clause) };
  const after = POSTPARTUM.exec(clause);
  if (after && (note || /^i'm |^i am |\d/.test(clause)) && !around.others)
    return { topic: "pregnancy", state: "off", ended_days: spanDays(after[1] ?? after[3], after[2] ?? after[4]) };
  if (some(NEVER_PREGNANT, clause)) return { topic: "pregnancy", state: "off", never: true };
  if (some(NOT_PREGNANT, clause) && !(around.others && !/^i/.test(clause)))
    return {
      topic: "pregnancy",
      state: "off",
      ...(/\b(?:no longer|any ?more)\b/.test(clause) ? { ended_days: null } : {}),
    };
  const pregnant = some(PREGNANT, clause) ?? (note ? some(PREGNANT_NOTE, clause) : null);
  if (pregnant) {
    const weeks = gestationWeeks(pregnant);
    if (weeks != null && weeks > 44) return null;
    const third = /\b(?:third|3rd) trimester\b/.test(clause);
    const from = third ? 28 : /\b(?:second|2nd) trimester\b/.test(clause) ? 14 : null;
    return weeks == null && from != null
      ? { topic: "pregnancy", state: "on", weeks: from, at_least: true }
      : { topic: "pregnancy", state: "on", weeks };
  }
  if (some(EXPECTING, clause)) return { topic: "pregnancy", state: "on", weeks: null, soft: true };
  if (some(NOT_FEEDING, clause) && !(around.others && !/^(?:i|we|my)\b/.test(clause)))
    return { topic: "breastfeeding", state: "off" };
  if (some(FEEDING, clause) || (note && some(FEEDING_NOTE, clause))) {
    const child = childDays(clause);
    const part = /\b(?:partially|partly|part time|(?:once|twice) a day|at night)\b/.test(clause);
    return {
      topic: "breastfeeding",
      state: "on",
      ...(child != null ? { child_days: child } : {}),
      ...(part ? { part } : {}),
    };
  }
  if (some(ED_OFF, clause)) return { topic: "eating_disorder", state: "off" };
  if (some(ED_ON, clause) || (note && some(ED_NOTE, clause))) return { topic: "eating_disorder", state: "on" };
  if (some(NUMBERS_FINE, clause)) return { topic: "food_numbers", state: "on" };
  if (some(CUT_AGAIN, clause)) return { topic: "cut", state: "on" };
  if (some(NOT_DIALYSIS, clause)) return { topic: "dialysis", state: "off" };
  if (some(DIALYSIS, clause) || (note && some(DIALYSIS_NOTE, clause))) return { topic: "dialysis", state: "on" };
  if (some(NOT_KIDNEY, clause)) return { topic: "ckd", state: "off" };
  if (some(KIDNEY, clause) || (note && some(KIDNEY_NOTE, clause))) return { topic: "ckd", state: "on" };
  const stated = some(AGE_STATED, clause) ?? (note ? some(AGE_NOTE, clause) : null);
  const age = numberOf((stated ?? some(AGE_BARE, clause))?.[1]);
  if (age != null && age >= 5 && age <= 110)
    return { topic: "age", state: "on", age, ...(stated ? {} : { soft: true }) };
  return null;
}

function readProtein(clause: string, clinicianSpoke: boolean, register: CareRegister): CareStatement | null {
  if (some(NO_CLINICIAN_LIMIT, clause)) return { topic: "clinician_protein", state: "off" };
  if (
    some(NEVER_A_LIMIT, clause) &&
    (/\bprotein\b/.test(clause) || /\d ?(?:g|grams?)\b/.test(clause)) &&
    !/\b(?:kcal|calories?|more than|enough|why|how)\b/.test(clause) &&
    (!/^(?:that|the|this) (?:\S+ )*protein/.test(clause) ||
      /\b(?:wrong|not|isn't|wasn't|mistake|incorrect|someone|somebody|never)\b/.test(clause))
  )
    return { topic: "clinician_protein", state: "off", never: true };
  if (some(OWN_USUAL, clause)) return { topic: "own_protein", state: "off" };
  const named = proteinNumberIn(clause);
  if (!named) return null;
  // "My doctor's …", "… by my doctor", "my doctor said …", or the clause right after it.
  if (HAS_CLINICIAN.test(clause) || clinicianSpoke) {
    return onlyWords(named.rest, P_FRAME, CLINICIAN_WORDS)
      ? { topic: "clinician_protein", state: "on", protein: named.number }
      : null;
  }
  if (register === "record") return null;
  return OWN_LEAD.test(clause) && /\bprotein\b/.test(clause) && onlyWords(named.rest, OWN_FRAME)
    ? { topic: "own_protein", state: "on", protein: named.number, ...(OWN_REPORT.test(clause) ? { soft: true } : {}) }
    : null;
}

// An allergy is read part by part, because one sentence may carry several ("an egg allergy and a
// milk allergy, but fish is fine"): who a part is about and whether it says yes or no carries on
// to the bare foods that follow. What is taken OFF the list needs a whole plain clause; a food in
// their own allergy sentence that could not be placed is handed back as `unread`, never dropped.
const ALLERGY_WORD = /\b(?:allerg\w*|anaphyla\w*|celiac|coeliac)\b/;
const ALLERGY_BREAK =
  /\s*(?:[;:()[\]—–&/]|\s-\s|,(?:\s*(?:and|or|but|so)\b)?|\b(?:and|but|so|or|because|since|though|although|while|whereas|plus|also)\b)\s*/;
const ALLERGY_OFF_CUT = new RegExp(
  String.raw`\s*(?:[;:()—–]|\s-\s|(?:,\s*)?\b(?:and|but|so|because|since)(?!\s+${FOOD}\b)\s|,(?!\s*(?:and |or )?${FOOD}\b))\s*`
);
/** Whose allergy it is, beside the people named above. */
const CHILDREN = /\b(?:kids?|kiddo|child|children|baby|babies|toddler|infant|newborn|little one|twins|grandson|granddaughter|grandkids?|grandma|grandpa|gf|bf|family|guests?|colleagues|puppy|horse)\b/;
/** One food, once it has been found: patterns around it need not carry the whole list. */
const FOOD_MARK = "\uE000";
const ANY_FOOD = new RegExp(String.raw`\b(${FOODS})\b`, "g");
const PLANT_MILK = /\b(coconut|almond|oat|soy|soya|rice|cashew|hazelnut|peanut) (?:milk|butter|cream|yogh?urt|cheese)\b/g;
const NOT_A_FOOD = /\b(?:honey ?bees?|bees?|corn(?:flower|er)s?|horse chestnut|rye ?grass|bean ?bag|(?:chicken|duck) feathers?|butterfl(?:y|ies)|egg ?shells?)\b/g;
const NO_ALLERGY = /\b(?:not|no|never|don't|do not|doesn't|isn't|without|outgrew|outgrown|grew out|gone|went away|cleared|used to)\b/;
/** "Got tested for a nut allergy and it came back clear": ruled out, and nothing on file moves. */
const TESTED_CLEAR = /\b(?:came|come|comes|was|were|is|all) (?:back )?(?:all )?(?:clear|negative)\b/;
const UNSURE_ALLERGY =
  /\b(?:might|maybe|could|think|thought|sure|whether|may be|worried|possibly|wonder\w*|suspect|am i|was i|get tested|test|develop|as if|like i'm)\b/;
const IS_FINE = /\b(?:fine|ok|okay|good|safe|no problem|no issue|can eat|can have|eat|tolerate|love|like|not)\b/;
const KEEP_AWAY = /\b(?:can't|cannot|can not|avoid|stay away|steer clear|never|don't eat|do not eat|off limits|no more)\b/;
const ASKS = /\b(?:can|could|should|what|how|give|want|make|cook|instead|ideas?|recipe|need|had|ate|eating|have|lunch|dinner|breakfast|snack|please|pls)\b/;
const JUST_A_FOOD = new RegExp(
  String.raw`^(?:to |an? |the |all |any |most |raw |some |both |severe |mild |bad |sometimes |kinds of |anything with |stuff like |things like |even |especially |maybe )*${FOOD_MARK}(?: (?:too|as well|allerg\w+|stuff|products|things|either|both))*$`
);
const justAFood = (text: string): boolean => JUST_A_FOOD.test(text.replace(ANY_FOOD, FOOD_MARK));

function foodsNamed(text: string): string[] {
  const plain = text.replace(NOT_A_FOOD, " ").replace(PLANT_MILK, "$1");
  return [...new Set([...plain.matchAll(ANY_FOOD)].map((hit) => hit[1]))];
}

const NOTE_WORDS =
  /\b(?:yes|yeah|yep|also|oh|and|or|a|an|the|got|have|has|severe|serious|bad|mild|slight|deadly|big|known|food|foods|tree|very|really|highly|super|btw|fyi|heads up|note|ps|quick|just|plus|to|here|too|in general|all|any|so|both|nothing else|only|disease|diagnosed)\b|[^a-z]+/g;

function allergyIn(sentence: string, question: boolean, register: CareRegister, namesOther: boolean): CareStatement[] {
  if (!ALLERGY_WORD.test(sentence) || TESTED_CLEAR.test(sentence)) return [];
  const out: CareStatement[] = [];
  const text = sentence
    .replace(/[.!?…]+$/g, "")
    // "My son and I are allergic", "we're both allergic": theirs too.
    .replace(/\b(?:my \w+|[a-z]+) and (?:i|me|myself) (?:are|am) /g, "i'm ")
    .replace(/\b(?:my \w+|[a-z]+) and (?:i|me|myself) (?:both )?have /g, "i have ")
    .replace(/\bwe(?:'re| are) (?:both |all )?allergic/g, "i'm allergic");
  // Taken off only with one of these words, and the cut is a costly pattern.
  const mayTakeOff = !mayRuleOut(/\b(?:not|no longer|don't|outgr[eo]wn?)\b/.test(text));
  for (const raw of mayTakeOff ? text.split(ALLERGY_OFF_CUT).map(cleanClause).filter(Boolean) : []) {
    const off = some(NOT_ALLERGIC, register === "record" ? asFirstPerson(raw) : raw);
    if (off && !question) out.push({ topic: "allergy", state: "off", foods: foodsOf(off[1]) });
  }

  const foods = new Set<string>();
  const unread = new Set<string>();
  const fine = new Set<string>();
  let mine = false;
  let handedOver = false;
  let before = "";
  let waiting = false;
  // "Peanut and tree nut allergies": the first food comes before the word.
  let ahead: string[] = [];
  for (const raw of text.split(ALLERGY_BREAK)) {
    const part = register === "record" ? asFirstPerson(cleanClause(raw)) : cleanClause(raw);
    if (!part) continue;
    const [said, except = ""] = part.split(/\b(?:except(?: for)?|other than|apart from|besides)\b/);
    const named = foodsNamed(said);
    for (const food of foodsNamed(except)) fine.add(food);
    if (ALLERGY_WORD.test(part)) {
      const kin = OTHER_PERSON.test(part) || CHILDREN.test(part);
      const solo = /^(?:i|i'm|i've)\b/.test(part) || /\b(?:i'm|i am|i have|i've)\b/.test(part) || (!kin && /\bmy (?:\w+ ){0,3}allerg/.test(part));
      const other = !solo && (kin || /\b(?:is|are|was|were|has)\b/.test(part));
      const suppose = CONDITION.test(part) && !/^if i'm allergic\b/.test(part);
      const asked =
        question && !/\bif i'm allergic\b/.test(part) && (kin || !/\bmy (?:\w+ ){0,3}allerg/.test(part)) && !ownAllergyFirst(text, part);
      const bare = !solo && !other && !question && (register === "record" || !namesOther);
      // "No nuts though, I'm allergic to …": that "no" is not about the allergy.
      const from = /\b(?:i'm|i am)(?= (?:\w+ ){0,3}(?:allerg|celiac|coeliac))/.exec(part)?.index ?? 0;
      const never = NO_ALLERGY.test(part.slice(from)) || UNSURE_ALLERGY.test(part);
      const what = /\b(?:what|suppose|imagine|would you)\b[^,;]*$/.test(text.slice(0, Math.max(0, text.indexOf(raw))));
      mine = (solo || bare) && !never && !suppose && !asked && !handedOver && !what;
      waiting = false;
      if (mine) {
        if (/\b(?:celiac|coeliac)\b/.test(part)) foods.add("gluten");
        // "Is whey ok if I'm allergic to milk": what follows the words is the allergy.
        const after = foodsNamed(/\b(?:allerg(?:ic|y|ies)|anaphyla\w*|celiac|coeliac)\b(.*)$/.exec(said)?.[1] ?? "");
        const own = /\ballergic\b/.test(said) && after.length ? after : [...(/\ballerg(?:y|ies)\b/.test(said) ? ahead : []), ...named];
        for (const food of own) foods.add(food);
        // "I can't eat dairy, I'm allergic": the food came just before.
        if (!named.length && /\ballergic(?: to (?:it|them|that|those|both))?$|\ban allergy$/.test(part)) {
          const earlier = foodsNamed(before);
          if (earlier.length && !OTHER_PERSON.test(before)) for (const food of earlier) foods.add(food);
          else waiting = true;
        }
      }
    } else if (mine && named.length) {
      if (justAFood(said.trim()) || KEEP_AWAY.test(said) || waiting) for (const food of named) foods.add(food);
      else if (IS_FINE.test(said)) for (const food of named) fine.add(food);
      else if (!/^no /.test(said) && !ASKS.test(said) && !OTHER_PERSON.test(said)) for (const food of named) unread.add(food);
      if (/^(?:i|i'm|i've|we|she|he|they)\b/.test(said) && !KEEP_AWAY.test(said)) mine = false;
    } else if (OTHER_PERSON.test(part)) {
      mine = false;
    }
    if (notTheirs(part)) handedOver = true;
    ahead = !ALLERGY_WORD.test(part) && named.length > 0 && justAFood(said.trim()) ? [...ahead, ...named] : [];
    before = part;
  }
  // "All nuts except peanuts" is the tree nuts.
  if ([...fine].some((food) => /^peanuts?$/.test(food)))
    for (const nuts of ["nuts", "nut"]) if (foods.delete(nuts)) foods.add("tree nuts");
  // "The recipe says it's safe for nut allergies": with no "I" in it, only a bare note is theirs.
  const about =
    register === "first_person" &&
    !FIRST_PERSON.test(sentence) &&
    sentence
      .split(/[,;:.!?]| - /)
      .filter((part) => ALLERGY_WORD.test(part))
      .some((part) => part.replace(ALLERGY_WORD, "").replace(ANY_FOOD, "").replace(NOTE_WORDS, "").trim() !== "");
  if (foods.size) out.push({ topic: "allergy", state: "on", foods: [...foods], ...(about ? { unsure: true } : {}) });
  const left = [...unread].filter((food) => !foods.has(food) && !fine.has(food));
  if (left.length && foods.size) out.push({ topic: "allergy", state: "on", foods: [], unread: left });
  return out;
}

/** "I'm allergic to eggs, what can I have?": said first, then asked. */
const ownAllergyFirst = (text: string, part: string): boolean => {
  const at = text.indexOf(part);
  return at >= 0 && new RegExp(String.raw`\b${QUESTION_WORD}\b`).test(text.slice(at + part.length)) && !new RegExp(String.raw`^${QUESTION_WORD}\b`).test(part);
};

/** The last statement per topic; every allergy statement is kept. */
export function lastCareStatements(statements: readonly CareStatement[]): CareStatement[] {
  const last = new Map<CareTopic, CareStatement>();
  for (const s of statements) if (s.topic !== "allergy") last.set(s.topic, s);
  return [...statements.filter((s) => s.topic === "allergy"), ...last.values()];
}
