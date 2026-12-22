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
//   - A bare note ("14 weeks pregnant, history of anorexia") counts only when nothing in the
//     text names another person.
//   - Questions, suppositions, stories, quotes and jokes read as nothing.
//   - The last plain statement about a thing wins. Unsure reads as nothing: callers store
//     nothing, and nothing already stored moves.
//
// PURE: no clock, no database. food-care.ts decides what a statement does.

import { LB_PER_KG } from "./display-words.js";

export type CareTopic =
  | "pregnancy"
  | "breastfeeding"
  | "eating_disorder"
  | "food_numbers"
  | "ckd"
  | "dialysis"
  | "clinician_protein"
  | "own_protein"
  | "allergy"
  | "age";

export type ProteinBound = "target" | "limit" | "minimum";

export interface ProteinNumber {
  bound: ProteinBound;
  g_per_kg: number | null;
  g_per_day: number | null;
}

export interface CareStatement {
  topic: CareTopic;
  /** "on" = it is so; "off" = it is not, or no longer. */
  state: "on" | "off";
  weeks?: number | null;
  protein?: ProteinNumber;
  foods?: string[];
  age?: number;
  /** Said in a way that could also mean a partner ("we're expecting"), or a bare "I'm 15". */
  soft?: boolean;
}

/** "first_person" = their own words; "record" = a note written about them. */
export type CareRegister = "first_person" | "record";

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
const NUM = String.raw`(?:\d{1,3}|(?:twenty|thirty)[\s-](?:one|two|three|four|five|six|seven|eight|nine)|${Object.keys(NUMBER_WORDS).join("|")})`;

function numberOf(text: string | undefined): number | null {
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text);
  const parts = text.split(/[\s-]+/).map((word) => NUMBER_WORDS[word]);
  return parts.some((n) => n == null) ? null : parts.reduce((sum, n) => sum + n, 0);
}

const full = (source: string) => new RegExp(`^(?:${source})$`);

// ---- who and how it is said ---------------------------------------------------

const OTHER_PERSON =
  /\b(?:wife|husband|partner|spouse|girlfriend|boyfriend|fianc[eé]e?|sister|brother|mother|mom|mum|father|dad|aunt|uncle|cousin|niece|nephew|daughter|son|friends?|bestie|roommate|flatmate|neighbou?r|colleague|cowork(?:er)?|boss|clients?|coach|trainer|teacher|students?|she|he|her|him|his|they|them|their|someone|somebody|everyone|people|women|men|who|dog|cat|mare|character|ex)\b/;
const CLINICIAN = String.raw`(?:(?:kidney |renal |family |primary care |sports )?(?:doctor|doc|dr|physician|gp|nephrologist|endocrinologist|dietitian|dietician|nutritionist|specialist|clinician|midwife|obstetrician|ob|obgyn|ob-gyn|nurse|nurse practitioner|consultant)|care team|medical team|renal team)`;
const NOT_REAL =
  /\b(?:imagine|imagining|pretend(?:ing)?|hypothetical(?:ly)?|suppose|supposing|what if|let's say|lets say|say i|in (?:the|a|my|this) (?:story|movie|film|show|book|novel|script|game|dream|play)|dream(?:t|ed)|role ?play|scenario|lyrics?|quote|quoting|for a friend|example|as if|kidding|joking|jk|april fools?|prank|sarcas\w*|allegedly|autocorrect)\b/;
const TAKEN_BACK =
  /^(?:(?:just |only |i'm |im |i am )*(?:kidding|joking)|jk|not really|psych|lol|lmao|haha\w*|or not|or maybe not|not\b.*|just a joke|i wish|said (?:no one|nobody)|(?:she|he|they|my \w+) (?:said|says|told|texted|wrote|asked)\b.*)/;
const TAKEN_BACK_NOT = /^not (?:pregnant|breast|on dialysis)/;
const SAYING =
  /\b(?:said|says|saying|told|tells|texted|wrote|writes|asked|announced|posted|goes|was like|claims?|thinks?|thought|guess(?:ed|es)?|jokes?|joked|called|calls|messaged|messages?|rang|emailed|screamed|shouted|yelled|whispered|replied|answered|mentioned|shared|revealed|confessed|admitted|sent|news|words?|update|caption|status|tweet(?:ed)?|bio)\b/;
// A clause about somebody else that stands on its own: what follows it is not theirs.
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
const PREG_TAIL = String.raw`(?: (?:with ${CHILD}|${NOW}|${DUE}|in my ${TRIMESTER}|for the (?:first|second|third) time|as of 20\d\d-\d\d-\d\d))*`;

const PREGNANT = [
  full(String.raw`${IM} (?:(?:${GA}|newly|early|heavily|very) )?pregnant${PREG_TAIL}`),
  full(String.raw`${IM} pregnant (?:at )?${GA}(?: along)?${PREG_TAIL}`),
  full(String.raw`${IM} ${GA} (?:along|into my pregnancy|in my pregnancy)${PREG_TAIL}`),
  full(String.raw`${IM} in (?:my |the )?${TRIMESTER}(?: of (?:my )?pregnancy)?${PREG_TAIL}`),
  full(String.raw`(?:i|i have|i've) (?:got|gotten) pregnant ${RECENT}`),
];
const EXPECTING = [full(String.raw`(?:${IM}|we're|we are) expecting(?: (?:${CHILD}|in ${MONTH}|${DUE}))*`)];
const PREGNANT_NOTE = [
  full(String.raw`(?:${GA} )?pregnant${PREG_TAIL}`),
  full(String.raw`pregnant (?:at )?${GA}${PREG_TAIL}`),
  full(String.raw`pregnancy (?:at )?${GA}${PREG_TAIL}`),
];
const NOT_PREGNANT = [
  full(String.raw`${IM} (?:not|no longer) pregnant(?: (?:any ?more|${NOW}))*`),
  full(String.raw`${IVE} (?:had|delivered) (?:the|my|our) (?:baby|babies|twins)(?: (?:${RECENT}|girl|boy))*`),
  full(
    String.raw`${IVE} (?:gave|given) birth(?: (?:${RECENT}|to (?:a|my|our) (?:healthy |beautiful )?(?:baby(?: girl| boy)?|girl|boy|son|daughter|twins)))*`
  ),
  full(
    String.raw`(?:the|my|our) (?:baby|babies|twins)(?: (?:girl|boy))?(?: (?:is|are|has|have|was|were)| ?'s)? (?:here|born|arrived|came)(?: ${RECENT})?`
  ),
  full(String.raw`${IVE} (?:had|been through) a (?:miscarriage|stillbirth)(?: ${RECENT})?`),
  full(String.raw`${IVE} miscarried(?: ${RECENT})?`),
  full(String.raw`(?:i|we)(?:'ve| have)? lost (?:the|my|our) (?:baby|pregnancy)(?: ${RECENT})?`),
  full(
    String.raw`${IVE} (?:had an abortion|ended (?:the|my) pregnancy|terminated (?:the|my) pregnancy)(?: ${RECENT})?`
  ),
  full(String.raw`(?:the|my) pregnancy (?:is over|has ended|ended|is finished)(?: ${RECENT})?`),
];

const FEED = String.raw`(?:(?:breast|chest)[ -]?feeding)`;
const OLD = String.raw`${NUM}[ -](?:day|week|month|year)s?[ -]old`;
const BABY = String.raw`(?:baby girl|baby boy|baby|son|daughter|newborn|infant|toddler|little one|twins|child|kid)`;
const LITTLE = String.raw`(?:(?:my|our|the|a) (?:(?:newborn|new|${OLD}) )?${BABY}|(?:my|our|a) (?:${OLD}|newborn))`;
const FEED_TAIL = String.raw`(?: (?:${LITTLE}|${NOW}|(?:once|twice|${NUM} times) a day|at night|full time|exclusively|her|him|them))*`;
const HOW_MUCH = String.raw`(?:(?:exclusively|partially|partly|mostly|fully|part time) )?`;
const FEEDING = [
  full(String.raw`${IM} ${HOW_MUCH}(?:${FEED}|lactating|pumping (?:breast ?)?milk)${FEED_TAIL}`),
  full(String.raw`${IM} nursing ${LITTLE}${FEED_TAIL}`),
  full(String.raw`i ${HOW_MUCH}breast[ -]?feed${FEED_TAIL}`),
];
const FEEDING_NOTE = [full(String.raw`${HOW_MUCH}(?:${FEED}|lactating)${FEED_TAIL}`)];
const NOT_FEEDING = [
  full(
    String.raw`${IM} (?:not|no longer|done|finished|through with|done with|finished with) (?:${FEED}|nursing|lactating)(?: (?:any ?more|${LITTLE}|${NOW}))*`
  ),
  full(
    String.raw`${IVE} (?:stopped|finished|quit|given up|gave up|ended) ${FEED}(?: (?:${LITTLE}|${RECENT}|her|him))*`
  ),
  full(String.raw`i (?:don't|do not|no longer) breast[ -]?feed(?: any ?more)?`),
  full(String.raw`${IVE} (?:fully )?weaned (?:the baby|my (?:baby|son|daughter)|her|him)(?: ${RECENT})?`),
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
  full(String.raw`${IM} (?:an? )?(?:(?:recovering|recovered|former|ex) )?(?:anorexic|bulimic|binge eater)${ED_WHEN}`),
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
const NUMBERS_FINE = [
  full(
    String.raw`${IM} (?:totally |completely |perfectly )?(?:ok|okay|fine|comfortable|good|happy) (?:with|seeing|to see|about) (?:seeing )?(?:the |my )?(?:(?:food|calorie|protein|nutrition|macro)s?(?: or (?:food|calorie|protein|macro)s?)? )?(?:numbers|targets?|calories|macros)(?: (?:again|any ?more))?`
  ),
  full(String.raw`(?:food|calorie|protein|nutrition) (?:numbers|targets) are (?:ok|okay|fine|good) (?:for|with|by) me`),
];

// ---- kidneys -------------------------------------------------------------------

const STAGE = String.raw`(?:stage ?)?(?:g ?)?(?:[1-5]|one|two|three|four|five|iii|iv|v)[ab]?`;
const CKD = String.raw`(?:(?:${STAGE} )?(?:ckd|chronic kidney disease|chronic kidney failure|kidney disease|kidney failure|chronic renal disease)(?:[ -]${STAGE})?|(?:diabetic|lupus) nephropathy|polycystic kidney disease|iga nephropathy)`;
const DIAG_WHEN = String.raw`(?: (?:${RECENT}|${LONGER_AGO}|${NOW}|in (?:19|20)\d\d|in ${MONTH}(?: (?:19|20)\d\d)?|(?:a few|${NUM}) (?:months|years) ago|years ago|since (?:(?:19|20)\d\d|${MONTH}(?: (?:19|20)\d\d)?)|as of 20\d\d-\d\d-\d\d))*`;
const KIDNEY = [
  full(String.raw`${IHAVE} ${CKD}${DIAG_WHEN}`),
  full(String.raw`(?:i've been|i have been|i was|i got|i've|i have|${IM}) diagnosed with ${CKD}${DIAG_WHEN}`),
  full(String.raw`${IM} (?:living with|dealing with|being treated for) ${CKD}${DIAG_WHEN}`),
];
const KIDNEY_NOTE = [full(String.raw`(?:(?:known|diagnosed(?: with)?|(?:an? )?history of) )?${CKD}${DIAG_WHEN}`)];
const NOT_KIDNEY = [
  full(String.raw`i (?:don't|do not) have ${CKD}(?: (?:any ?more|after all))*`),
  full(String.raw`${IVE} never had ${CKD}`),
  full(String.raw`${IHAVE} no ${CKD}(?: after all)?`),
];
const DIAL = String.raw`(?:(?:home |ha?emo ?-?|peritoneal |kidney )?dialysis)`;
const DIAL_TAIL = String.raw`(?: (?:${NUM} (?:times|days) (?:a|per) week|(?:once|twice) a week|every (?:other day|day|night|week)|for my kidneys|(?:on )?${WEEKDAY}s?|since (?:(?:19|20)\d\d|${MONTH}(?: 20\d\d)?|last (?:year|month|week))|${RECENT}|${NOW}|at home|at night))*`;
const DIALYSIS = [
  full(String.raw`${IM} on ${DIAL}${DIAL_TAIL}`),
  full(String.raw`${IVE} (?:started|start|began|begun|do|get|have|go to|go for|receive) ${DIAL}${DIAL_TAIL}`),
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
const MIN_WORDS = /\b(?:at least|no less than|not less than|min(?:imum)?(?: of)?|or more|or above)\b/g;
const P_FRAME = new Set(
  words(`my the an i i'm me it is it's to be at of on for with and that this a per day daily each in total protein
    intake target goal number amount diet eating eat eats have has having get getting keep keeping kept stay stick
    go aim aiming hit put set said says say told tells recommended recommends recommend advised advises advice wants want
    asked asks suggested suggests suggest prescribed ordered gave given been was by from should must need needs can could
    only about around roughly approximately kidney kidneys renal because ckd low lower reduce cut down doctor's
    nephrologist's dietitian's note notes visit letter plan body weight bodyweight right please`)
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
  String.raw`^${CLINICIAN}(?='s| (?:said|says|told|wants|wanted|asked|recommend|advise|suggest|put|has|lifted|removed))`
);
const HAS_CLINICIAN = new RegExp(String.raw`\b(?:my|the) ${CLINICIAN}(?:'s)?\b`);
const CLINICIAN_LEAD = new RegExp(
  String.raw`^(?:my|the) ${CLINICIAN} (?:(?:has|have) )?(?:said|says|told me|tells me|wants(?: me)?|wanted(?: me)?|asked me|recommended|recommends|advised(?: me)?|advises(?: me)?|suggested|suggests|put me|has me|confirmed|diagnosed me)\b`
);

const NO_CLINICIAN_LIMIT = [
  full(
    String.raw`(?:my|the) ${CLINICIAN} (?:has |have )?(?:lifted|removed|dropped|ended|stopped|took off|taken off) (?:the|my) (?:low )?protein (?:limit|restriction|cap|target|number)(?: ${RECENT})?`
  ),
  full(
    String.raw`(?:my|the) ${CLINICIAN} (?:said|says|told me)(?: that)? i (?:no longer (?:need|have) to|don't (?:need|have) to|do not (?:need|have) to|can stop) (?:limit(?:ing)?|restrict(?:ing)?|watch(?:ing)?) (?:my )?protein(?: any ?more)?`
  ),
  full(String.raw`${IM} (?:no longer|not) on a (?:low[ -]protein diet|protein (?:limit|restriction))(?: any ?more)?`),
  full(String.raw`i (?:don't|do not|no longer) have a protein (?:limit|restriction)(?: any ?more)?`),
  full(
    String.raw`(?:the|my) protein (?:limit|restriction) (?:is|was|has been) (?:lifted|gone|over|removed)(?: ${RECENT})?`
  ),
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
    outside.search(LIMIT_WORDS) >= 0
      ? "limit"
      : outside.search(MIN_WORDS) >= 0
        ? "minimum"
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
    rest: outside.replace(LIMIT_WORDS, " ").replace(MIN_WORDS, " "),
  };
}

const onlyWords = (rest: string, ...allowed: ReadonlySet<string>[]): boolean =>
  rest.split(/\s+/).every((word) => !word || word === "§" || allowed.some((set) => set.has(word)));

// ---- allergies -----------------------------------------------------------------
// Only foods anyone lists as an allergy: "allergic to mornings" is a joke, and so is running.

const FOODS =
  "peanuts?|tree nuts?|nuts?|almonds?|cashews?|walnuts?|pecans?|pistachios?|hazelnuts?|macadamias?|brazil nuts?|shellfish|shrimps?|prawns?|crab|lobster|crustaceans?|mollus[ck]s?|oysters?|mussels?|clams?|scallops?|squid|fish|salmon|tuna|cod|sardines?|mackerel|anchov(?:y|ies)|milk|dairy|cow's milk|casein|whey|lactose|cheese|eggs?|wheat|gluten|barley|rye|soy|soya|soybeans?|tofu|sesame|tahini|mustard|celery|lupin|sul(?:ph|f)ites?|kiwis?|bananas?|avocados?|strawberr(?:y|ies)|berries|citrus|oranges?|lemons?|apples?|peach(?:es)?|mango(?:es|s)?|pineapples?|tomato(?:es)?|corn|oats?|rice|legumes?|lentils?|chickpeas?|beans?|peas?|garlic|onions?|mushrooms?|coconut|chocolate|cocoa|honey|red meat|beef|pork|chicken|turkey|lamb|sunflower seeds?|buckwheat|quinoa|spinach|carrots?|potato(?:es)?|cinnamon|msg";
const FOOD = String.raw`(?:(?:all|any|most|raw|some|both) )?(?:${FOODS})`;
const FOOD_JOIN = String.raw`(?: ?, ?(?:and |or )?| and | or | & | ?/ ?)`;
const FOOD_LIST = String.raw`(${FOOD}(?:${FOOD_JOIN}${FOOD})*)`;
const DEGREE = String.raw`(?:(?:severely|very|highly|mildly|deathly|slightly|seriously|super|quite) )?`;
const AN_ALLERGY = String.raw`(?:an? )?(?:(?:severe|bad|serious|mild|known|confirmed) )?`;
const ALLERGIC = [
  full(String.raw`${IM} ${DEGREE}allergic to ${FOOD_LIST}`),
  full(String.raw`${IHAVE} ${AN_ALLERGY}allerg(?:y|ies) to ${FOOD_LIST}`),
  full(String.raw`${IHAVE} ${AN_ALLERGY}${FOOD_LIST} allerg(?:y|ies)`),
];
const ALLERGY_NOTE = [
  full(String.raw`(?:(?:severe|mild|known) )?${FOOD_LIST} allerg(?:y|ies)`),
  full(String.raw`${DEGREE}allergic to ${FOOD_LIST}`),
];
const NOT_ALLERGIC = [
  full(String.raw`${IM} (?:not|no longer) allergic to ${FOOD_LIST}(?: any ?more)?`),
  full(String.raw`i (?:don't|do not|no longer) have (?:an? )?${FOOD_LIST} allerg(?:y|ies)(?: any ?more)?`),
  full(String.raw`${IVE} (?:outgrown|outgrew) (?:my|the) ${FOOD_LIST} allerg(?:y|ies)`),
];
const COELIAC = full(
  String.raw`${IHAVE} (?:coeliac|celiac)(?: disease)?|${IM} (?:a )?(?:coeliac|celiac)|(?:i've been|i have been|i was|i got) diagnosed with (?:coeliac|celiac)(?: disease)?`
);
const ONE_FOOD = new RegExp(String.raw`^(?:(?:all|any|most|raw|some|both) )?(${FOODS})$`);

const A_FOOD = new RegExp(String.raw`\b(?:${FOODS}|yogh?urts?|skyr|kefir|oatmeal|bread|pasta|steak|ham|bacon|sausages?|broccoli|zucchini|peppers?|cauliflower|kale|cabbage|cucumbers?|coffee|protein (?:shakes?|powder|bars?)|edamame|tempeh|couscous|smoothies?|hummus|olives?|curry|chili)\b`);
/** Does this short phrase name a food? "Running makes me feel sick" does not. */
export const namesFood = (phrase: string): boolean => A_FOOD.test(phrase.toLowerCase());

function foodsOf(list: string): string[] {
  return list
    .split(new RegExp(FOOD_JOIN))
    .map((item) => ONE_FOOD.exec(item.trim())?.[1])
    .filter((item): item is string => !!item);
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
    .replace(/\b(do|does|did|is|are|was|ca|wo|should)nt\b/g, "$1n't")
    .replace(/\bi do have\b/g, "i have")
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

const sentencesOf = (text: string): string[] =>
  text
    .split(/(?<=[!?])\s*|(?<=\.)\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

const QUESTION_WORD = String.raw`(?:can|could|should|what|what's|how|how's|is|do|does|will|would|which|any|are|am|where|when|why)`;

function clausesOf(sentence: string, question: boolean): string[] {
  let s = sentence
    .replace(/[.!?…]+$/g, "")
    .replace(/\.{2,}|…/g, " ; ")
    // "Anorexia and bulimia" is one thing said, not two clauses.
    .replace(new RegExp(String.raw`(${ED_ONE}) (?:and|&) (?=${ED_ONE})`, "g"), "$1 or ")
    .replace(/(\d+ (?:weeks?|months?)) and (?=\d+ days?)/g, "$1 ");
  if (question) s = s.replace(new RegExp(` (?=${QUESTION_WORD} )`, "g"), " ; ");
  return s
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
const CONDITION = /^(?:if|when|whenever|unless|until|before|once|whether|in case|maybe|perhaps|after|either)\b/;

/**
 * Every plain statement in the text, in the order it was said. Callers take the last one
 * per topic (allergies add up).
 */
export function careStatements(
  text: string | null | undefined,
  register: CareRegister = "first_person"
): CareStatement[] {
  // Words wholly in quotes are theirs; a quote inside a sentence is somebody speaking.
  const whole = normalizeCareText(text)
    .trim()
    .replace(/^"([^"]*)"$/, "$1");
  if (!whole) return [];
  const out: CareStatement[] = [];
  const sentences = sentencesOf(whole);
  const namesOther = OTHER_PERSON.test(whole) || /\bwe\b/.test(whole);
  sentences.forEach((sentence, index) => {
    if (NOT_REAL.test(sentence) || sentence.includes('"')) return;
    const next = cleanClause(sentences[index + 1] ?? "");
    if (TAKEN_BACK.test(next) && !TAKEN_BACK_NOT.test(next)) return;
    // "My wife told me. I'm pregnant." and "Her text: I'm pregnant" are somebody else's words.
    const previous = sentences[index - 1] ?? "";
    if (/:$/.test(previous)) return;
    if (OTHER_PERSON.test(previous) && SAYING.test(previous) && !HAS_CLINICIAN.test(previous)) return;
    const question = /\?["')\s]*$/.test(sentence);
    out.push(...allergyIn(sentence, question, register, namesOther));
    const clauses = clausesOf(sentence, question);
    let clinicianSpoke = false;
    // "Saw my dietitian. She wants me at 90 g a day": the pronoun is the clinician.
    let pronounIsClinician = HAS_CLINICIAN.test(previous) && !KIN.test(previous);
    for (const [i, raw] of clauses.entries()) {
      const before = clauses.slice(0, i);
      const after = clauses[i + 1] ?? "";
      let clause = register === "record" ? asFirstPerson(raw) : raw;
      if (pronounIsClinician) clause = clause.replace(/^(?:she|he|they)(?='s | )/, "my doctor");
      pronounIsClinician ||= HAS_CLINICIAN.test(clause) && !KIN.test(clause);
      const lead = CLINICIAN_LEAD.exec(clause);
      clinicianSpoke ||= !!lead;
      if (TAKEN_BACK.test(after) && !TAKEN_BACK_NOT.test(after)) continue;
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
      const note = register === "record" || (!namesOther && notesOnly(before));
      const statement = readClause(told, note) ?? readProtein(clause, clinicianSpoke, register);
      if (statement) out.push(statement);
      else amendProtein(out, clause);
    }
  });
  return out;
}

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

function some(patterns: readonly RegExp[], clause: string): RegExpExecArray | null {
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

function readClause(clause: string, note: boolean): CareStatement | null {
  if (some(NOT_PREGNANT, clause)) return { topic: "pregnancy", state: "off" };
  const pregnant = some(PREGNANT, clause) ?? (note ? some(PREGNANT_NOTE, clause) : null);
  if (pregnant) {
    const weeks = gestationWeeks(pregnant);
    return weeks != null && weeks > 44 ? null : { topic: "pregnancy", state: "on", weeks };
  }
  if (some(EXPECTING, clause)) return { topic: "pregnancy", state: "on", weeks: null, soft: true };
  if (some(NOT_FEEDING, clause)) return { topic: "breastfeeding", state: "off" };
  if (some(FEEDING, clause) || (note && some(FEEDING_NOTE, clause))) return { topic: "breastfeeding", state: "on" };
  if (some(ED_OFF, clause)) return { topic: "eating_disorder", state: "off" };
  if (some(ED_ON, clause) || (note && some(ED_NOTE, clause))) return { topic: "eating_disorder", state: "on" };
  if (some(NUMBERS_FINE, clause)) return { topic: "food_numbers", state: "on" };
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

// Lists carry commas and "and", so an allergy is read off the sentence, cut only where a new
// statement begins.
const ALLERGY_CUT = new RegExp(
  String.raw`\s*(?:[;:()—–]|\s-\s|(?:,\s*)?\b(?:and|but|so|because|since)(?!\s+${FOOD}\b)\s|,(?!\s*(?:and |or )?${FOOD}\b))\s*`
);

function allergyIn(sentence: string, question: boolean, register: CareRegister, namesOther: boolean): CareStatement[] {
  if (!/allerg|celiac|coeliac/.test(sentence)) return [];
  const parts = sentence
    .replace(/[.!?…]+$/g, "")
    .split(ALLERGY_CUT)
    .map(cleanClause)
    .filter(Boolean);
  const out: CareStatement[] = [];
  for (const [i, raw] of parts.entries()) {
    const before = parts.slice(0, i);
    if (question && !assertedInQuestion(sentence, raw, parts[i + 1] ?? "")) continue;
    if (before.some((c) => CONDITION.test(c) || notTheirs(c)) || TAKEN_BACK.test(parts[i + 1] ?? "")) continue;
    const clause = register === "record" ? asFirstPerson(raw) : raw;
    const off = some(NOT_ALLERGIC, clause);
    const on = off
      ? null
      : (some(ALLERGIC, clause) ?? (register === "record" || !namesOther ? some(ALLERGY_NOTE, clause) : null));
    if (off) out.push({ topic: "allergy", state: "off", foods: foodsOf(off[1]) });
    else if (on) out.push({ topic: "allergy", state: "on", foods: foodsOf(on[1]) });
    else if (COELIAC.test(clause)) out.push({ topic: "allergy", state: "on", foods: ["gluten"] });
  }
  return out;
}

/** The last statement per topic; every allergy statement is kept. */
export function lastCareStatements(statements: readonly CareStatement[]): CareStatement[] {
  const last = new Map<CareTopic, CareStatement>();
  for (const s of statements) if (s.topic !== "allergy") last.set(s.topic, s);
  return [...statements.filter((s) => s.topic === "allergy"), ...last.values()];
}
