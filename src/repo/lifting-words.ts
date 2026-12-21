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
// What may follow a plain "I don't lift": the end of the clause, or a word that keeps it whole.
const WHOLE = String.raw`(?=\s*(?:$|[.!,;:)\n—–]|\s-\s|\b(?:at\s+all|any\s*more|ever|and|but|or|so|just|only|because|since|though|please|thanks)\b))`;
const SOFT = String.raw`(?:(?:really|just|actually|personally|also|honestly|ever|simply)\s+)*`;

const NONE = [
  // I don't lift / I never do weights / I no longer lift
  String.raw`\bi\s+${SOFT}(?:don['’]?t|do\s+not|never|no\s+longer)\s+${SOFT}(?:do\s+(?:any\s+)?)?${LIFTING}${WHOLE}`,
  // don't lift (the "I" dropped, at the start of a clause)
  String.raw`(?:^|[.!,;\n]\s*)(?:don['’]?t|do\s+not|never)\s+${SOFT}(?:do\s+(?:any\s+)?)?${LIFTING}${WHOLE}`,
  // I'm not a lifter / not into lifting / not interested in lifting
  String.raw`\bi(?:['’]?m|\s+am)\s+${SOFT}not\s+(?:a\s+(?:weight\s*)?lifter|(?:into|interested\s+in|a\s+fan\s+of)\s+${LIFTING})\b`,
  // I don't want to lift / have no interest in lifting
  String.raw`\bi\s+${SOFT}(?:don['’]?t|do\s+not)\s+(?:want|like|plan|care)\s+(?:to\s+)?(?:start\s+|do\s+(?:any\s+)?)?${LIFTING}${WHOLE}`,
  String.raw`\b(?:i\s+have|i['’]ve\s+got|i['’]ve)\s+no\s+interest\s+in\s+${LIFTING}\b`,
  // I quit lifting / I gave up lifting
  String.raw`\bi(?:['’]ve|\s+have)?\s+${SOFT}(?:quit|given\s+up|gave\s+up|stopped)\s+${LIFTING}${WHOLE}`,
  // "I only run, no lifting" — a bare "no lifting" beside something they said they do
  String.raw`\bi\s+(?:only|just|mostly)\s+[^.!?\n]{2,60}?[,;—–-]\s*(?:and\s+)?no\s+${LIFTING}${WHOLE}`,
].map((source) => new RegExp(source, "gi"));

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
  /\b(?:(?:this|next|the\s+(?:next|coming|rest\s+of\s+(?:the|this)))\s+(?:\w+\s+)?(?:week|weeks|month|months|day|days|season|summer|winter|spring|fall|autumn)|for\s+(?:now|a\s+(?:bit|while|few|couple)|the\s+(?:next|moment|time)|\d+|two|three|four|six|eight)|right\s+now|at\s+the\s+moment|currently|today|tonight|tomorrow|these\s+days|until|till|while|temporar\w*|on\s+hold|paus\w+|tak(?:e|ing)\s+a\s+break|sore|injur\w*|hurts?|hurting|pain(?:ful)?|tweaked|strain(?:ed)?|sprain(?:ed)?|recover\w*|surgery|rehab\w*|sick|ill|flu|travel\w*|trip|vacation|holiday)\b/i;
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

/** What the words plainly say about lifting: they don't, they do, or nothing readable. */
export function liftingStatement(text: string | null | undefined): LiftingStatement | null {
  let last: LiftingStatement | null = null;
  for (const sentence of sentencesOf(String(text ?? ""))) {
    if (/\?["”')\s]*$/.test(sentence)) continue;
    const found: Array<{ at: number; says: LiftingStatement }> = [];
    const scan = (patterns: readonly RegExp[], says: LiftingStatement) => {
      for (const pattern of patterns) {
        for (const match of sentence.matchAll(pattern)) {
          const at = match.index ?? 0;
          const before = sentence.slice(0, at);
          if (SUPPOSED.test(before)) continue;
          if (says === "lifts" && NEGATED_BEFORE.test(before)) continue;
          if (says === "none" && pausedAt(sentence, at + match[0].length)) continue;
          found.push({ at, says });
        }
      }
    };
    scan(NONE, "none");
    scan(LIFTS, "lifts");
    found.sort((a, b) => a.at - b.at);
    last = found.at(-1)?.says ?? last;
  }
  return last;
}

/** Do the words describe a PAUSE from lifting (an injury, a trip, "this month")? */
export function namesLiftingPause(text: string | null | undefined): boolean {
  return sentencesOf(String(text ?? "")).some((s) => {
    const match = NEGATED_LIFTING.exec(s);
    return !!match && pausedAt(s, match.index + match[0].length);
  });
}

// "I can't lift", with the clause ending there or going on to say how long or why. An
// object or a qualifier ("can't lift heavy", "can't lift overhead", "can't lift my arm",
// "can't lift on Mondays") is a narrower limit, and a week can still be shaped around it.
const PAUSE_TAIL = String.raw`(?=\s*(?:$|[.!,;:)\n—–]|\s-\s|\b(?:at\s+all|anything(?!\s+(?:heavy|heavier|over|above|big))|any\s*more|and|but|so|this|next|for|until|till|right\s+now|at\s+the\s+moment|currently|just\s+now|now|while|because|since|due|after|with\s+(?:(?:a|an|this)|(?:my|the)\s+(?:sore|bad|injured|hurt|broken|torn))|these\s+days|yet)\b))`;
const TRAINING = String.raw`(?:${LIFTING}|train|work\s+out|go\s+to\s+the\s+gym)`;
const CANNOT_LIFT = [
  String.raw`\b(?:can['’]?t|cannot|can\s+not|shouldn['’]?t|(?:not|un)\s*(?:able|allowed)\s+to|won['’]?t\s+be\s+able\s+to)\s+${SOFT}${TRAINING}${PAUSE_TAIL}`,
].map((source) => new RegExp(source, "gi"));
// These say it only beside a pause word: "no lifting this month", "off weights for now".
const HOLDING_OFF = [
  String.raw`\b(?:no|not|off|stopped|pausing|paused|(?:a\s+)?break\s+from)\s+${SOFT}${LIFTING}${PAUSE_TAIL}`,
  String.raw`\b${LIFTING}\s+is\s+(?:on\s+hold|paused|off)\b`,
].map((source) => new RegExp(source, "gi"));
// Sometimes, or once upon a time: not now.
const NOT_NOW = /\b(?:if|unless|when(?:ever)?|sometimes|often|some\s+(?:days|weeks|months)|used\s+to|last\s+(?:week|month|year))\b[^.!?\n]*$/i;
// They want something anyway: work around it, or the parts that are fine.
const WORK_AROUND =
  /\b(?:(?:work(?:ing)?|train(?:ing)?|lift(?:ing)?|plan|build|something)\s+around\b(?!\s+(?:\d|one|two|three|four|five|six|noon|midday))|(?:legs?|lower[\s-]*body|upper[\s-]*body|core|everything\s+else|the\s+rest)\s+(?:is|are|feels?)\s+(?:still\s+)?(?:fine|ok(?:ay)?|good)|(?:can|could)\s+still\s+(?:do|train|lift|squat|work)|only\s+(?:legs|lower|upper|core))\b/i;

/**
 * Did they say they cannot lift AT ALL for now? Then no lifting week starts today. Narrower
 * than namesLiftingPause on purpose (that one only keeps a pause from reading as "I don't
 * lift"): a limited movement, a wish to work around it, or a lifting week asked for
 * anyway reads false, and the week is composed around what they said.
 */
export function liftingOnHold(text: string | null | undefined): boolean {
  const words = String(text ?? "");
  if (WORK_AROUND.test(words)) return false;
  let hold = false;
  for (const sentence of sentencesOf(words)) {
    if (/\?["”')\s]*$/.test(sentence)) continue;
    const says = (patterns: readonly RegExp[], needsPause: boolean) =>
      patterns.some((pattern) =>
        [...sentence.matchAll(pattern)].some(
          (m) => !NOT_NOW.test(sentence.slice(0, m.index)) && (!needsPause || pausedAt(sentence, m.index + m[0].length))
        )
      );
    if (says(CANNOT_LIFT, false) || says(HOLDING_OFF, true)) hold = true;
    // "…but build me a lifting week anyway"
    if (LIFTS.at(-1)!.test(sentence)) hold = false;
    LIFTS.at(-1)!.lastIndex = 0;
  }
  return hold;
}

const ASKED_IF_THEY_LIFT =
  /\b(?:do\s+you\s+(?:currently\s+|ever\s+|also\s+)?(?:lift|do\s+(?:any\s+)?(?:lifting|weights|strength))|any\s+(?:lifting|strength\s+(?:work|training)|weights))\b[^?]*\?/i;
const BARE_NO = /^\s*(?:no|nope|nah|never|not\s+(?:really|at\s+all))(?:[\s,]+(?:i\s+don['’]?t|never|not\s+at\s+all|thanks))?\s*[.!]*\s*$/i;

/**
 * The same read with the coach's preceding message in hand: a bare "no" answers "do you
 * lift?" and nothing else. Their own words always outrank it.
 */
export function liftingStatementInContext(
  message: string | null | undefined,
  coachMessage: () => string | null | undefined
): LiftingStatement | null {
  const own = liftingStatement(message);
  if (own) return own;
  return BARE_NO.test(String(message ?? "")) && ASKED_IF_THEY_LIFT.test(String(coachMessage() ?? "")) ? "none" : null;
}
