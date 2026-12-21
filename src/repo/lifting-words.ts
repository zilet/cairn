// READING WHAT A PERSON SAYS ABOUT LIFTING, deterministically — no agent, and bounded on
// purpose (the same bargain as run-words.ts).
//
// One question about a short piece of their own text: did they say they DON'T lift, or
// that they DO (or are starting to)? The answer is a durable fact about them, so:
//
//   - "I don't lift", "I'm not a lifter", "I only run, no weights" → "none".
//   - "I lift Tuesdays", "I've started lifting", "I want to start strength training",
//     "build me a lifting week" → "lifts".
//   - A PAUSE is neither: "can't lift this month, sore shoulder", "no lifting until I'm
//     home". An injury or a trip is a dated thing, never who someone is.
//   - A narrower statement is neither: "I don't lift on Mondays", "I don't lift heavy".
//   - A question or a supposition is neither: "what if I don't lift?".
//
// The last plain statement wins ("I don't lift, but I want to start lifting"). Unsure
// reads null: callers store nothing, and nothing already stored moves.

export type LiftingStatement = "none" | "lifts";

const LIFTING = String.raw`(?:lift(?:ing)?(?:\s+(?:weights?|at\s+all))?|(?:any\s+|do(?:ing)?\s+(?:any\s+)?)?(?:weights|weight[\s-]*(?:training|lifting)|strength[\s-]*(?:training|work)|resistance[\s-]*training|weightlifting))`;
const SOFT = String.raw`(?:(?:really|actually|personally|also|honestly|ever)\s+)*`;
const OUTER = String.raw`(?:(?:really|just|actually|personally|also|honestly|simply)\s+)*`;
// Only these may trail the statement inside its own clause: anything else narrows it.
const ENDS = String.raw`(?:\s+(?:at\s+all|any\s*more|ever|though|please|thanks))*(?=\s*(?:$|[.!,;:)\n—–]|\s-\s|\b(?:and|but)\s+(?:i|i['’]?m|i['’]ve)\b))`;
const DOES = String.raw`(?:do\s+(?:any\s+)?)?${LIFTING}`;
const SPORT = String.raw`(?:run|walk|swim|cycle|ride|bike|climb|row|hike|jog|ski|dance|play\s+\w+|do\s+(?:yoga|pilates))`;

// Whole statements: their own clause says it outright.
const NONE = [
  String.raw`\bi\s+${OUTER}(?:don['’]?t|do\s+not|never|no\s+longer)\s+${SOFT}${DOES}${ENDS}`,
  String.raw`^(?:don['’]?t|do\s+not|never)\s+${SOFT}${DOES}${ENDS}`,
  String.raw`\bi(?:['’]?m|\s+am)\s+${OUTER}not\s+a\s+(?:weight\s*)?lifter${ENDS}`,
  String.raw`\bi(?:['’]ve|\s+have)?\s+${OUTER}(?:quit|given\s+up|gave\s+up)\s+${LIFTING}${ENDS}`,
  // "I only run, no lifting."
  String.raw`\bi\s+(?:only|just|mostly)\s+${SPORT}(?:(?:,|\s+and|\s+or)\s+${SPORT})*\s*[,;—–-]\s*(?:and\s+)?no\s+${LIFTING}(?=\s*[.!]*\s*$)`,
].map((source) => new RegExp(source, "gi"));
// A wish, not a habit: enough from someone new, never from someone who trains.
const NOT_WANTED = [
  String.raw`\bi\s+${OUTER}(?:don['’]?t|do\s+not)\s+(?:want|plan|care)\s+to\s+(?:start\s+)?${DOES}${ENDS}`,
  String.raw`\bi(?:['’]?m|\s+am)\s+${OUTER}not\s+(?:into|interested\s+in|a\s+fan\s+of)\s+${LIFTING}${ENDS}`,
  String.raw`\b(?:i\s+have|i['’]ve\s+got|i['’]ve)\s+no\s+interest\s+in\s+${LIFTING}${ENDS}`,
].map((source) => new RegExp(source, "gi"));

// What may stand around the statement in its sentence is a short list, not anything that
// happens to parse: what they do instead, or that they mean it. The rest reads as nothing.
const I_AM = String.raw`i(?:['’]?m|\s+am)`;
const DO_INSTEAD = String.raw`(?:i\s+(?:(?:only|just|mostly|mainly|usually|also)\s+)*${SPORT}|${I_AM}\s+(?:a\s+(?:runner|walker|swimmer|cyclist|climber|hiker)|\d+))\b`;
const BEFORE_IT = new RegExp(
  String.raw`^(?:${DO_INSTEAD}[^.!?\n]*?|i\s+(?:started|tried)\s+lifting[^,.!?\n]*?)(?:[,;—–]|\s-|\s+and|\s+but|\s+so)\s*(?:(?:and|but|so)\s+)?$`,
  "i"
);
const AFTER_IT = new RegExp(
  String.raw`^(?:[\s.!)]*$|\s*(?:[,;:—–]|-\s)?\s*(?:(?:(?:and|but)\s+)?${DO_INSTEAD}|and\s+(?:i\s+(?:have\s+no\s+plans?|never\s+have)|${I_AM}\s+travel\w+)\b|just\s+(?:help|here|want\s+(?:help|to\s+(?:eat|lose|feel|sleep)))\b))`,
  "i"
);
// Even then, a day, a condition or other strength work beside it narrows the statement.
const NARROWED =
  /\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|weekends?|weekdays?|same|before|after|during|when(?:ever)?|while|if|unless|except|without|besides|until|till|(?:days?|weeks?|months?|times)\s+(?:i|we|when|where|that)|said|says?|told|thinks?|thought|assumes?|looks?\s+like|seems?|wish|pretend|deload|block|race|recovery|break)\b/i;
const OTHER_STRENGTH =
  /\b(?:lift\w*|gym|strength|squats?|bench|deadlifts?|barbells?|dumbbells?|kettlebells?|machines?|bands|calisthenics|bodyweight|pull-?ups|push-?ups|crossfit|powerlift\w*|bodybuild\w*|hypertrophy|split|legs?|\d\s*x)\b/i;
const OPENER = /^(?:(?:hi|hey|hello|well|no|nope|yes|oh|ok(?:ay)?|sorry|and|but|so|also|honestly|actually|btw|fyi|to\s+be\s+(?:clear|honest))\b[\s,!:;—–-]*)*/i;

function statedWhole(sentence: string, start: number, end: number): boolean {
  const before = sentence.slice(0, start).replace(OPENER, "");
  const after = sentence.slice(end);
  if ((before && !BEFORE_IT.test(before)) || !AFTER_IT.test(after)) return false;
  return !NARROWED.test(before) && !NARROWED.test(after) && !OTHER_STRENGTH.test(after);
}

const NOT_WEIGHTS = String.raw`(?!\s+(?:my|the|his|her|our|a|an|him|them|it|heavy\s+(?:boxes|things)|boxes|kids?|furniture|weight\s+off)\b)`;
const LIFTS = [
  // I lift (Tuesdays) / I still lift / I do weights
  String.raw`\bi\s+(?:(?:do|also|now|still|usually|mostly|normally|already|only|just)\s+)*lift\b${NOT_WEIGHTS}`,
  String.raw`\bi\s+(?:(?:also|now|still|usually|mostly|normally|already|just)\s+)*do\s+(?:some\s+)?(?:weights|weight\s*(?:training|lifting)|strength\s*(?:training|work)|resistance\s*training)\b`,
  // I've started / got back into lifting, I'm back to lifting, I'm lifting now
  String.raw`\bi(?:['’]ve|['’]m|\s+have|\s+am)?\s+(?:(?:just|recently|now|also|finally)\s+)*(?:started|starting|begun|began|taken\s+up|took\s+up|picked\s+up|got(?:ten)?(?:\s+back)?\s+into|getting(?:\s+back)?\s+into|back\s+to|back)\s+(?:doing\s+)?(?:some\s+)?${LIFTING}\b`,
  String.raw`\bi(?:['’]?m|\s+am)\s+(?:now\s+)?lifting\s+(?:now|again|weights)\b`,
  // I want to lift / I'd like to start strength training
  String.raw`\b(?:i\s+(?:do\s+)?want|i['’]?d\s+(?:like|love)|i\s+would\s+(?:like|love)|i['’]?m\s+(?:ready|going|planning)|i\s+plan|wanna|want)\s+(?:to\s+)?(?:(?:start|try|begin|learn|get(?:\s+back)?\s+into|get\s+back\s+to|add|do)\s+)*(?:some\s+|to\s+)?${LIFTING}\b${NOT_WEIGHTS}`,
  // build me a lifting week / give me a strength plan
  String.raw`\b(?:build|make|give|write|plan|set\s+up|put\s+together|compose|draft|create)\s+(?:me\s+)?(?:up\s+)?(?:a|an|my|some)\s+(?:[\w-]+\s+){0,3}?(?:lifting|strength|weights|weight[\s-]*training|gym)\s+(?:week|plan|program(?:me)?|routine|split|schedule|days?)\b`,
].map((source) => new RegExp(source, "gi"));

// A pause: dated, or caused by something that passes.
const PAUSE =
  /\b(?:(?:this|next|the\s+(?:next|coming|rest\s+of\s+(?:the|this)))\s+(?:\w+\s+)?(?:week|weeks|month|months|day|days|season|summer|winter|spring|fall|autumn)|for\s+(?:now|a\s+(?:bit|while|few|couple)|the\s+(?:next|moment|time)|\d+|two|three|four|six|eight)|right\s+now|at\s+the\s+moment|currently|today|tonight|tomorrow|these\s+days|until|till|while|temporar\w*|on\s+hold|paus\w+|tak(?:e|ing)\s+a\s+break|sore|injur\w*|hurts?|hurting|pain(?:ful)?|tweaked|strain(?:ed)?|sprain(?:ed)?|recover\w*|surgery|rehab\w*|sick|ill|flu|travel\w*|trip|vacation|holiday|tired|exhausted|wiped|drained)\b/i;
const NEGATED_LIFTING = new RegExp(
  String.raw`\b(?:can['’]?t|cannot|can\s+not|couldn['’]?t|not|no|never|don['’]?t|won['’]?t|shouldn['’]?t|stop(?:ped)?|skip(?:ping)?|off)\b[^.!?\n]{0,30}\b(?:lift|lifting|weights|strength|gym)\b`,
  "i"
);
// "if I don't lift", "when I lift", "what happens if…": supposing, not stating.
const SUPPOSED = /\b(?:if|unless|whether|suppose|supposing|in\s+case|pretend|say(?:s|ing)?|said|thinks?|told)\s+(?:that\s+)?["“'‘]?$/i;
const NEGATED_BEFORE = /\b(?:don['’]?t|do\s+not|not|never|didn['’]?t|used\s+to)\s*$/i;

// "I don't lift and I'm travelling this week" is two statements: a pause word in the
// second says nothing about the first.
const NEXT_STATEMENT = /[,;]?\s+(?:and|but)\s+(?=(?:i|i['’]?m|i['’]ve|we|my)\b)/i;
function pausedAt(sentence: string, end: number): boolean {
  const rest = sentence.slice(end);
  const next = rest.search(NEXT_STATEMENT);
  return PAUSE.test(next < 0 ? sentence : sentence.slice(0, end + next));
}

function sentencesOf(text: string): string[] {
  return String(text ?? "")
    .slice(0, 6000)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// "I don't lift. Sore shoulder." / "I don't lift. Kidding.": the next words take it back.
const TAKEN_BACK = /^(?:just\s+)?(?:kidding|joking|well|not|only|except|unless|at\s+least|for\s+now)\b/i;
const PAUSE_FRAGMENT = /^(?:a\s+|my\s+)?(?:sore|bad|injured|hurt|broken|torn|tweaked|pulled|recovering|travelling|traveling)\b/i;

// "I don't lift. Help me start.": an ask to begin, after saying they don't, is the opposite
// of "leave lifting out". It counts only when nothing else is what they want to start.
const SAYS_NOT_YET = /\b(?:not|no|never|don['’]?t|haven['’]?t)\b[^.!?\n]{0,30}?\b(?:lift(?:ing|ed|er)?|weights|strength|gym)\b/i;
const COUNT = String.raw`(?:\d|one|two|three|four|five|six)`;
const ASK_ENDS = String.raw`(?:\s+(?:now|soon|today|slowly|please|from\s+scratch|lifting|weights|strength\s+(?:training|work)))*(?=\s*(?:$|[.!?,;:)—–]|\s-\s))`;
const ASKS_TO_START = new RegExp(
  [
    String.raw`\b(?:teach|show)\s+me(?:\s+(?:how|the\s+basics|the\s+ropes|how\s+to\s+lift|to\s+lift))?${ASK_ENDS}`,
    String.raw`\b(?:want|like|love|need|ready|help\s+me|(?:how|where)\s+(?:do|can|should)\s+i)\s+(?:to\s+)?(?:get\s+)?(?:start(?:ed)?|begin|learn|try(?:\s+it)?)${ASK_ENDS}`,
  ].join("|"),
  "i"
);
const ASKS_FOR_A_PLAN = new RegExp(
  String.raw`\b(?:want|need|give|build|make|create|write|design|like|love|get|set\s+up)\s+(?:me\s+)?(?:up\s+)?(?:with\s+)?(?:a|an|my|some)\s+(?:[\w-]+\s+){0,3}?(?:beginner(?:['’]?s)?|starter|${COUNT}[\s-]*days?|strength|lifting|weights?|gym|workout|full[\s-]*body)\s+(?:[\w-]+\s+){0,3}?(?:plan|program(?:me)?|routine|split|week)\b`,
  "i"
);
const ANOTHER_THING =
  /\b(?:runn?(?:ing|er)?|walk\w*|jog\w*|swim\w*|cycl\w*|bik(?:e|ing)|rid(?:e|ing)|hik\w*|row(?:ing)?|climb\w*|boulder\w*|danc\w*|tennis|ski\w*|yoga|pilates|stretch\w*|mobility|cardio|couch|race|marathon|triathlon|\d+\s*k|meals?|food|eat\w*|diet\w*|nutrition|protein|calories|cook\w*|fast(?:ing)?|sleep\w*|meditat\w*|app|logging|tracking)\b/i;
const NOT_ASKED = /\b(?:don['’]?t|do\s+not|not|never|no|if|maybe|someday|one\s+day)\b[^.!?,;\n]*$/i;

function asks(pattern: RegExp, words: string): boolean {
  const match = pattern.exec(words);
  if (!match || NOT_ASKED.test(words.slice(0, match.index)) || LATER.test(words)) return false;
  return !ANOTHER_THING.test(words) || new RegExp(String.raw`\b${LIFTING}\b`, "i").test(words.slice(match.index));
}

/** After they said they don't lift, do the words that follow ask to begin, or for a plan? */
function asksAfterNot(sentences: readonly string[], patterns: readonly RegExp[]): number {
  let said = false;
  let at = -1;
  for (const [i, sentence] of sentences.entries()) {
    const not = /\?["”')\s]*$/.test(sentence) ? null : SAYS_NOT_YET.exec(sentence);
    const rest = not ? sentence.slice(not.index + not[0].length) : sentence;
    if ((said || not) && patterns.some((pattern) => asks(pattern, rest))) at = i;
    said ||= !!not;
  }
  return at;
}

/** "I don't lift. Can you build me a beginner plan?": a first lifting plan, asked for outright. */
export function asksForFirstLiftingPlan(text: string | null | undefined): boolean {
  return asksAfterNot(sentencesOf(String(text ?? "")), [ASKS_FOR_A_PLAN]) >= 0;
}

interface LiftingRead {
  says: LiftingStatement;
  /** "none" said outright, with nothing after it in the sentence. */
  final: boolean;
}

function readLifting(text: string | null | undefined): LiftingRead | null {
  let last: LiftingRead | null = null;
  const sentences = sentencesOf(String(text ?? ""));
  const askedAt = asksAfterNot(sentences, [ASKS_TO_START, ASKS_FOR_A_PLAN]);
  for (const [i, sentence] of sentences.entries()) {
    if (i === askedAt) {
      last = { says: "lifts", final: false };
      continue;
    }
    if (/\?["”')\s]*$/.test(sentence)) continue;
    const found: Array<LiftingRead & { at: number; stands: boolean }> = [];
    const scan = (patterns: readonly RegExp[], says: LiftingStatement, outright = true) => {
      for (const pattern of patterns) {
        for (const match of sentence.matchAll(pattern)) {
          const at = match.index ?? 0;
          const end = at + match[0].length;
          const before = sentence.slice(0, at);
          // A narrowed "I don't lift" still takes back an "I lift" said before it.
          let stands = true;
          if (says === "lifts") {
            if (SUPPOSED.test(before) || NEGATED_BEFORE.test(before)) continue;
          } else {
            const next = sentences[i + 1] ?? "";
            stands =
              statedWhole(sentence, at, end) &&
              !pausedAt(sentence, end) &&
              !PAUSE_FRAGMENT.test(next) &&
              !TAKEN_BACK.test(next);
          }
          found.push({ at, stands, says, final: outright && /^[\s.!)]*$/.test(sentence.slice(end)) });
        }
      }
    };
    scan(NONE, "none");
    scan(NOT_WANTED, "none", false);
    scan(LIFTS, "lifts");
    found.sort((a, b) => a.at - b.at);
    const spoken = found.at(-1);
    if (spoken?.stands) last = spoken;
  }
  return last;
}

/** What the words plainly say about lifting: they don't, they do, or nothing readable. */
export function liftingStatement(text: string | null | undefined): LiftingStatement | null {
  return readLifting(text)?.says ?? null;
}

/**
 * The same read for someone who may be training (a lifting plan, or lifting logged lately).
 * From them "none" has to be said outright, as the last thing in its sentence; anything
 * softer is "confirm": ask, store nothing.
 */
export function liftingStatementFrom(
  text: string | null | undefined,
  trains: () => boolean
): LiftingStatement | "confirm" | null {
  const read = readLifting(text);
  return read?.says === "none" && !read.final && trains() ? "confirm" : (read?.says ?? null);
}

/** Do the words describe a PAUSE from lifting (an injury, a trip, "this month")? */
export function namesLiftingPause(text: string | null | undefined): boolean {
  return sentencesOf(String(text ?? "")).some((s) => {
    const match = NEGATED_LIFTING.exec(s);
    return !!match && pausedAt(s, match.index + match[0].length);
  });
}

// "I can't lift" + how long, or + the clause ending where a hurting body explains it.
// Anything else ("can't lift heavy", "can't lift with a barbell", "can't lift and run on the
// same day", "can't train because of work") is a limit a week can be shaped around.
const FOR_WEEKS = String.raw`(?:(?:this|next|the\s+(?:next|rest\s+of\s+(?:the|this)))\s+(?:\w+\s+)?(?:weeks?|months?|season|summer|winter|spring|fall|autumn)|for\s+(?:now|a\s+(?:bit|while)|the\s+(?:moment|time\s+being)|(?:(?:a|the\s+next|at\s+least)\s+)?(?:\w+\s+)?(?:weeks?|months?))|right\s+now|at\s+the\s+moment|currently|(?:until|till)\s+(?:(?:early|mid|late|next)\s+)?(?:(?:jan|feb|mar|apr|aug|sep|sept|oct|nov|dec)(?:[a-z]*)|may|june?|july?|spring|summer|fall|autumn|winter|week|month|year|i['’]?m\s+(?:home|back|better|healed|cleared)|it\s+heals|surgery))\b(?=\s*(?:$|[.!,;:)\n—–]|\s-\s|\b(?:and|but|so|because|due|since|from|with\s+(?:my|this))\b))`;
const HURT = /\b(?:sore(?!\s+(?:from|after)\b)|injur\w*|hurts?|hurting|pain(?:ful)?|tweaked|strain(?:ed)?|sprain(?:ed)?|broken?|torn|recover\w*|surgery|rehab\w*|sick|flu|bad\s+(?:back|knee|shoulder|hip|elbow|wrist|ankle))\b/i;
const CLAUSE_ENDS = String.raw`(?=\s*(?:$|[.!,;:)\n—–]|\s-\s|\b(?:because|due\s+to|after|with\s+(?:a|an|this|my|the)\s+(?:sore|bad|injured|hurt|broken|torn))\b))(?![^.!?\n]*\b(?:if\b|whenever\b|when\s+(?!i['’]?m\b|it\b)))`;
const TRAINING = String.raw`(?:${LIFTING}|train|work\s+out|go\s+to\s+the\s+gym)(?:\s+(?:at\s+all|any\s*more))?`;
// Theirs: "I can't lift", or the "I" dropped where a clause starts. "My wife can't" is neither.
const MINE = String.raw`(?:\bi(?:['’]?m|\s+am)?\s+|(?:^|[,;—–.]\s*|\b(?:and|but|so)\s+))`;
const HOLDS = [
  String.raw`${MINE}${SOFT}(?:can['’]?t|cannot|can\s+not|shouldn['’]?t|(?:not|un)\s*(?:able|allowed)\s+to|won['’]?t\s+be\s+able\s+to)\s+${SOFT}${TRAINING}`,
  String.raw`${MINE}(?:no|not|off|pausing|(?:taking\s+)?a\s+break\s+from)\s+${SOFT}${LIFTING}`,
];
const HOLDS_FOR_WEEKS = HOLDS.map((source) => new RegExp(String.raw`${source}\s+${FOR_WEEKS}`, "gi"));
const HOLDS_WHILE_HURT = HOLDS.map((source) => new RegExp(source + CLAUSE_ENDS, "gi"));
// Sometimes, or once upon a time: not now.
const NOT_NOW = /\b(?:if|unless|when(?:ever)?|sometimes|often|some\s+(?:days|weeks|months)|used\s+to|last\s+(?:week|month|year))\b[^.!?\n]*$/i;
// They want something anyway: work around it, the parts that are fine, or the kit they have.
const WORK_AROUND =
  /\b(?:(?:work(?:ing)?|train(?:ing)?|lift(?:ing)?|plan|build|something)\s+around\b(?!\s+(?:\d|one|two|three|four|five|six|noon|midday))|(?:legs?|lower[\s-]*body|upper[\s-]*body|core|everything\s+else|the\s+rest)\s+(?:is|are|feels?)\s+(?:still\s+)?(?:fine|ok(?:ay)?|good)|(?:can|could)\s+still\s+(?:do|train|lift|squat|work)|only\s+(?:legs|lower|upper|core)|bodyweight|dumbbells?|kettlebells?|bands)\b/i;
// A lifting week they ask for, or lifting days they name for it, unless it is for later.
const WANTS_A_WEEK = new RegExp(
  [
    String.raw`\b(?:want|need|give|build|make|like|love|looking\s+for)\s+(?:me\s+)?(?:a|an|my)\s+(?:(?!meal|food|run|running|eating|diet|nutrition|cardio|walking|swim)[\w/-]+\s+){0,4}?(?:plan|split|program(?:me)?|routine)\b`,
    String.raw`\b${COUNT}\s*(?:x|times|days?)(?:\s+(?:a|per)\s+week)?\s+(?:works?|is\s+(?:fine|good|ideal)|suits?)\b`,
    String.raw`\b(?:plan|start|give|build)\s+me\b[^.!?\n]{0,30}\b${COUNT}\s*(?:x|times|days|sessions)\b`,
  ].join("|"),
  "i"
);
const LATER = /\b(?:once|when|after|later|next\s+(?:week|month|year)|as\s+soon\s+as)\b/i;

/**
 * Did they say they cannot lift AT ALL for now? Then no lifting week starts today. It takes
 * their own "I can't lift" AND a real pause; a limit, someone else's injury, a wish to work
 * around it, or a lifting week asked for anyway reads false, and the week is composed
 * around what they said.
 */
export function liftingOnHold(text: string | null | undefined): boolean {
  const words = String(text ?? "");
  if (WORK_AROUND.test(words)) return false;
  const sentences = sentencesOf(words);
  let hold = false;
  for (const [i, sentence] of sentences.entries()) {
    if (/\?["”')\s]*$/.test(sentence)) continue;
    if (!LATER.test(sentence) && (WANTS_A_WEEK.test(sentence) || [...sentence.matchAll(LIFTS.at(-1)!)].length)) return false;
    const says = (patterns: readonly RegExp[]) =>
      patterns.some((pattern) => [...sentence.matchAll(pattern)].some((m) => !NOT_NOW.test(sentence.slice(0, m.index))));
    const hurt = () => HURT.test(sentence) || PAUSE_FRAGMENT.test(sentences[i + 1] ?? "");
    hold ||= says(HOLDS_FOR_WEEKS) || (hurt() && says(HOLDS_WHILE_HURT));
  }
  return hold;
}

// The coach's last question, asking only whether they lift: no day, session or symptom in it.
const ASKED_IF_THEY_LIFT = new RegExp(
  String.raw`\bdo\s+you\s+(?:(?:currently|ever|also|still)\s+)?(?:lift(?:\s+weights)?|do\s+(?:any\s+)?(?:lifting|weights|strength\s+(?:work|training)))(?:\s+(?:at\s+all|these\s+days|currently|right\s+now|as\s+well|too))?\s*\?[^?]*$`,
  "i"
);
const BARE_NO = /^\s*(?:no|nope|nah|never|not\s+at\s+all)(?:[\s,]+(?:i\s+don['’]?t|never|not\s+at\s+all))?\s*[.!]*\s*$/i;

/**
 * The same read with the coach's preceding message in hand: a bare "no" answers "do you
 * lift?" and nothing else. From someone who trains it only earns the question back.
 */
export function liftingStatementInContext(
  message: string | null | undefined,
  coachMessage: () => string | null | undefined,
  trains: () => boolean = () => false
): LiftingStatement | "confirm" | null {
  const own = liftingStatementFrom(message, trains);
  if (own) return own;
  if (!BARE_NO.test(String(message ?? "")) || !ASKED_IF_THEY_LIFT.test(String(coachMessage() ?? ""))) return null;
  return trains() ? "confirm" : "none";
}

// The standing weekdays, plural: "cancel my lifting day tomorrow" is one day, not the week.
const CLEARS_DAYS = new RegExp(
  [
    String.raw`\b(?:clear|remove|drop|delete|erase|wipe|forget|empty|unset|scrap|cancel|get\s+rid\s+of)\s+(?:about\s+)?(?:all\s+)?(?:of\s+)?(?:my\s+|the\s+|those\s+|these\s+)?(?:(?:set|fixed|stated|usual)\s+)?(?:(?:lifting|strength|gym|training|workout)\s+)?(?:days|weekdays|schedule)\b`,
    String.raw`\b(?:no|not|don['’]?t|without)\b[^.!?\n]{0,20}\b(?:set|fixed|particular|specific)\s+(?:(?:lifting|strength|gym|training|workout)\s+)?(?:days|weekdays|schedule)\b`,
    String.raw`\b(?:lifting|strength|gym|training|workout)\s+(?:days|weekdays|schedule)\s+(?:are|is)(?:n['’]?t|\s+not|\s+no\s+longer)\s+(?:set|fixed)\b`,
  ].join("|"),
  "i"
);
const LOOSENS_DAYS = /\b(?:any\s+day|whenever|flexible|(?:you|coach)\s+(?:can\s+)?(?:pick|choose|decide))\b/i;
const LIFTING_DAYS = /\b(?:lift(?:ing)?|strength|gym|weights|(?:pick|choose|decide)\s+(?:the|my)\s+days)\b/i;
const ONE_OFF = /\b(?:today|tonight|tomorrow|(?:this|next)\s+(?:week|month|\w+day)|run\w*|ride|meal)\b/i;

/** "Forget my lifting days", "no set days, you pick": the weekdays themselves are the subject. */
export function asksToClearLiftingDays(text: string | null | undefined): boolean {
  return sentencesOf(String(text ?? "")).some(
    (s) => !ONE_OFF.test(s) && (CLEARS_DAYS.test(s) || (LOOSENS_DAYS.test(s) && LIFTING_DAYS.test(s)))
  );
}
