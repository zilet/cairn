// The person's own words about dropping a lift goal, or bringing one back. Pure text: which
// goal a phrase means is read against the goals on file by chatStrengthGoal.ts.
//
// Only a clear instruction counts. A question ("is my row goal silly?"), a complaint, a
// "maybe", a "don't", or a new number ("drop my row goal to 180") asks for no drop.

/** What they named: "" is an unnamed goal ("that goal"); `all` is "all my lift goals". */
export interface StrengthGoalWords {
  phrase: string;
  all: boolean;
  /** "Both my goals": all of them, when there are two. */
  both?: boolean;
}

// "Target" is left out: the target on a bench is as often the plan's load for the day.
const GOAL = String.raw`(?:goals?|objectives?)\b`;
const NAME = String.raw`((?:[\w'&/,-]+\s+){0,8}?)`;
// "Kill my row goal" and "end my row goal" count only as the order itself: "I'm going to kill
// my row goal" is a day of lifting, and "by the end my row goal…" is a time.
const ORDER = String.raw`(?<=^\W*(?:(?:hey|hi|coach|please|just|ok(?:ay)?|so|and|also|now|actually|(?:can|could|would|will)\s+(?:you|we))[\s,]+)*)`;
// "Un-drop my row goal" and "undo the drop of my row goal" are the way back.
const DROP = String.raw`(?<!\bun[-\s]|\bundo\s+(?:the|that|my)\s+)(?:${ORDER}(?:kill|end)(?!\s+of)|(?<=\b(?:want|like)\s+to\s+)end|nix|abandon|drop|remove|delete|cancel|clear|scrap|ditch|retire|archive|forget(?:\s+about)?|get\s+rid\s+of|take\s+(?:off|away|out|down)|give\s+up(?:\s+on)?|let\s+go\s+of|stop\s+(?:tracking|chasing|following|counting|working\s+(?:on|towards?)))`;
const DROPPING = String.raw`(?:i'm|i\s+am)\s+(?:dropping|ditching|scrapping|removing|abandoning|giving\s+up(?:\s+on)?|letting\s+go\s+of|done\s+with)`;

const DROP_GOAL = new RegExp(String.raw`(?:\b${DROP}|\b${DROPPING})\s+${NAME}${GOAL}`);
const TAKE_OFF = new RegExp(String.raw`\btake\s+${NAME}${GOAL}\s+(?:off|away|out)\b(?!\s+(?:hold|pause))`);
const NOT_WANTED = new RegExp(
  String.raw`\b(?:(?:don't|do\s+not|no\s+longer)\s+(?:really\s+|even\s+)?(?:want|need|care\s+about)|no\s+more)\s+${NAME}${GOAL}`
);
const GOAL_CAN_GO = new RegExp(
  String.raw`\b(?:my|the|that)\s+${NAME}${GOAL}[\s,:;-]*(?:(?:can|has\s+to|needs\s+to)\s+go\b(?!\s+(?:up|down|higher|lower|to))|(?:drop|remove|delete|scrap|ditch|forget)\s+it\b(?!\s+(?:to|by|down)\b))`
);
const REPLACE_GOAL = new RegExp(
  String.raw`\b(?:replace|swap|switch|trade|change)\s+(?:out\s+)?${NAME}${GOAL}\s+(?:out\s+)?(?:with|for|to)\s+(.+)`
);
/** What a replaced goal becomes: another lift or a race. A number alone is a new target on the same one. */
export const LIFT_WORD =
  /\b(?:bench|squats?|deadlifts?|press(?:es)?|rows?|curls?|pull\w*|chin\w*|push\w*|dips?|lunges?|thrust\w*|raises?|fl(?:y|ies|yes)|extensions?|shrugs?|snatch|cleans?|jerks?|rdls?|ohp|carr(?:y|ies)|swings?)\b/;
const RACE_WORD = /\b(?:run|running|race|marathon|triathlon|\d+k)\b/;
// "Keep the squat goal but drop the row": the goal was named a clause earlier.
const DROP_THE_ONE =
  /^\s*(?:just\s+|please\s+)?(?:drop|remove|delete|scrap|ditch)\s+((?:the|my)\s+(?:[\w'-]+\s+){0,3}[\w'-]+)\s*[.!]?\s*$/;
// "My row goal isn't realistic, drop it." "Row goal: drop it." "Just drop it, the row goal."
const DROP_IT = /^\s*(?:so\s+)?(?:just\s+|please\s+)?(?:drop|remove|delete|scrap|ditch|kill|nix|end)\s+it\s*[.!]?\s*$/;
const MY_GOAL = new RegExp(String.raw`\b(?:my|the|that)\s+${NAME}${GOAL}`);
const JUST_THE_GOAL = new RegExp(String.raw`^\s*${NAME}${GOAL}\s*[.!]?\s*$`);

const RESTORE_GOAL = [
  new RegExp(
    String.raw`\b(?:bring|put|get|give|want|like|have|add|take)\s+(?:me\s+)?${NAME}${GOAL}\s+back\b(?!\s+(?:to|on|up|down|under|into|at)\b)`
  ),
  new RegExp(String.raw`\b(?:bring|put|get|take|add)\s+back\s+${NAME}${GOAL}`),
  new RegExp(String.raw`\b(?:restore|reinstate|un[-\s]?drop|un-?archive|reactivate|revive|resume)\s+${NAME}${GOAL}`),
  new RegExp(String.raw`\bundo\s+(?:dropping|removing|(?:the|that|my)\s+drop\s+of)\s+${NAME}${GOAL}`),
];

const NEGATED = /\b(?:don't|do\s+not|didn't|did\s+not|never|not|won't|wouldn't|can't|cannot|rather\s+not)\b[^,;]*$/;
const HEDGED =
  /\b(?:should|if|unless|whether|might|thinking|considering|wonder(?:ing)?|tempted|almost|why|what|how|when|did|does|says|told|tells)\b/;
const MAYBE = /\b(?:maybe|perhaps|not\s+sure)\b/;
const POLITE_ASK =
  /^\s*(?:(?:hey|hi|ok(?:ay)?|so|and|please|actually|coach)[,\s]+)*(?:(?:can|could|would|will)\s+you\b(?!\s+(?:ever|say|think|recommend|suggest))|(?:can|could)\s+(?:we\b|i\s+(?:please\s+)?(?:have|get)\b))/;
// A goal of another kind, or work on the plan: never this one.
const OTHER_GOAL =
  /\b(?:weight|bodyweight|calori\w*|kcals?|protein|carbs?|fats?|macros?|food|nutrition|fuel|races?|runs?|running|marathon|half|triathlon|\d+k|kms?|miles?|steps?|sleep|waist|water|pace|rides?|cycling|swim\w*|from|session|workout|plan|today's|to)\b/;
const NOT_A_LIFT_GOAL_AFTER = /^\s*(?:(?:weights?|pace|time|race)\b|(?:(?:back|down|up)\s+)?(?:to|by)\b)/;
const FILLER =
  /\b(?:my|the|that|this|those|these|a|an|any|of|for|on|both|all|every|each|current|old|new|whole|active|existing|strength|lifting|lifts?|gym|anchor|big|ones?|your|our|two|three|four|just|please|now|today|good|while|time\s+being|them|it|really|entire|specific|dedicated|separate|estimated|e?1\s*rm|max|pr|pb|personal\s+best|lbs?|kgs?|pounds|reps?|back\s+to|\d+(?:\.\d+)?)\b/g;
const ALL = /\b(?:all|every|both|each)\b/;

function plain(message: unknown): string {
  return String(message ?? "")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/["“”*_]/g, "")
    .replace(/[–—]/g, " - ");
}

/** The lift words left once "my", "that", "goal" and numbers are out of a phrase. */
export function strengthGoalPhrase(raw: string): StrengthGoalWords | null {
  const text = plain(raw);
  if (OTHER_GOAL.test(text)) return null;
  const phrase = text
    .replace(FILLER, " ")
    .replace(/'s\b/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^(?:\s|,|-|and\b|or\b)+|(?:\s|,|-|\band|\bor)+$/g, "")
    .trim();
  return { phrase, all: ALL.test(text), ...(/\bboth\b/.test(text) ? { both: true } : {}) };
}

const MORE_GOALS = new RegExp(String.raw`^\s*(?:,\s*)?(?:and|&|plus)\s+(?:also\s+)?((?:my|the)\s+${NAME})${GOAL}`);
// "a goal for deadlift", "the goal I had on my row", "my goal of a 300 squat"
const GOAL_TAIL = /^[^,;:]*?\b(?:for|on|of|with)\s+([^,;:.!?]+)/;

function namedAt(match: RegExpExecArray | null, text: string): StrengthGoalWords | null {
  if (!match || NEGATED.test(text.slice(0, match.index))) return null;
  let after = text.slice(match.index + match[0].length);
  if (NOT_A_LIFT_GOAL_AFTER.test(after)) return null;
  const first = strengthGoalPhrase(match[1] ?? "");
  if (first && !first.phrase) {
    const tail = GOAL_TAIL.exec(after);
    const named = tail && strengthGoalPhrase(tail[1].replace(/\b(?:any\s?more|either|at\s+all)\b/g, " "));
    return tail ? named && { ...first, phrase: named.phrase } : first;
  }
  const names = first ? [first] : [];
  for (let more = MORE_GOALS.exec(after); more; more = MORE_GOALS.exec(after)) {
    const read = strengthGoalPhrase(more[1]);
    if (read?.phrase) names.push(read);
    after = after.slice(more[0].length);
  }
  return names.length ? { phrase: names.map((one) => one.phrase).join(", "), all: names.some((one) => one.all) } : null;
}

/** Sentences that can carry an instruction: a plain one, or a polite "can you …?". */
function instructions(message: unknown): string[] {
  return plain(message)
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((one) => one.trim() && (!/\?\s*$/.test(one) || POLITE_ASK.test(one)) && !MAYBE.test(one));
}

const CLAUSES =
  /[,;:]|\s-\s|\b(?:but|then)\b|\band\s+(?=(?:please\s+|just\s+)?(?:set|make|keep|start|add|give|i\b|drop|remove|replace|bring|put|restore|leave)\b)/;

/** What they asked to drop, or null when nothing in it plainly asks for that. */
export function strengthGoalDropWords(message: unknown): StrengthGoalWords | null {
  for (const sentence of instructions(message)) {
    const go = GOAL_CAN_GO.exec(sentence);
    const gone =
      go && !HEDGED.test(sentence.slice(0, go.index)) ? namedAt(go, sentence.slice(0, go.index + go[0].length)) : null;
    if (gone) return gone;
    let hedged = false;
    let earlier: StrengthGoalWords | null = null;
    const clauses = sentence.split(CLAUSES).filter((one) => one?.trim());
    for (const [i, clause] of clauses.entries()) {
      const swap = REPLACE_GOAL.exec(clause);
      const match = swap ?? DROP_GOAL.exec(clause) ?? TAKE_OFF.exec(clause) ?? NOT_WANTED.exec(clause);
      hedged ||= HEDGED.test(match ? clause.slice(0, match.index) : clause);
      if (hedged) continue;
      if (swap) {
        const read = NEGATED.test(clause.slice(0, swap.index)) ? null : strengthGoalPhrase(swap[1]);
        if (read && (LIFT_WORD.test(swap[2]) || RACE_WORD.test(swap[2]))) return read;
        continue;
      }
      const read = namedAt(match, clause);
      if (read) return read;
      if (earlier?.phrase && DROP_IT.test(clause)) return earlier;
      const one = earlier ? DROP_THE_ONE.exec(clause) : null;
      const named = one ? strengthGoalPhrase(one[1]) : null;
      if (named?.phrase) return named;
      const alone = JUST_THE_GOAL.exec(clause);
      if (alone && i > 0 && i === clauses.length - 1 && DROP_IT.test(clauses[i - 1]))
        return strengthGoalPhrase(alone[1]);
      const mine = MY_GOAL.exec(clause) ?? alone;
      if (mine) earlier = strengthGoalPhrase(mine[1]) ?? earlier;
    }
  }
  return null;
}

/** What they asked to have back, or null. */
export function strengthGoalRestoreWords(message: unknown): StrengthGoalWords | null {
  for (const sentence of instructions(message)) {
    for (const pattern of RESTORE_GOAL) {
      const match = pattern.exec(sentence);
      if (!match || HEDGED.test(sentence.slice(0, match.index))) continue;
      const read = namedAt(match, sentence);
      if (read) return read;
    }
  }
  return null;
}

// ---- their answer to the coach ----------------------------------------------------

const ASKED_DROP = new RegExp(String.raw`\b${DROP}\b[^?]*\b${GOAL}|\b${GOAL}[^?]*\b${DROP}\b`);
const ASKED_RESTORE = new RegExp(
  String.raw`\bbring\b[^?]*\b${GOAL}[^?]*\bback\b|\b${GOAL}[^?]*\bbring\s+back\b|\brestore\b[^?]*\b${GOAL}`
);
const REVERSAL = /\b(?:no|nope|nah|none|neither|not|never|don't|leave|keep|wait|cancel|later|maybe|hold)\b/;
const UNDO_THAT =
  /^\s*(?:(?:actually|oh|wait|hmm|sorry|no|ok(?:ay)?|please)[,\s]+)*(?:undo(?:\s+(?:that|it|this))?|(?:put|bring|take|get)\s+(?:that|it|this)\s+back)(?:\s+please)?\s*[.!]*\s*$/;
/** The server's own receipt for a drop, which an "undo that" right after it answers. */
const DROP_RECEIPT = /\bDropped your (.+?) goal \(/g;

function question(prior: unknown): string {
  return plain(prior)
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((one) => /\?\s*$/.test(one))
    .join(" ");
}

function answered(message: unknown, prior: () => unknown, affirmed: boolean, asked: RegExp): StrengthGoalWords | null {
  const text = plain(message).trim();
  if (!text || text.length > 60 || text.includes("?") || REVERSAL.test(text)) return null;
  const ask = question(prior());
  if (!asked.test(ask)) return null;
  if (!affirmed) return /\bwhich\b/.test(ask) ? strengthGoalPhrase(text) : null;
  const named = asked === ASKED_DROP ? DROP_GOAL.exec(ask) : RESTORE_GOAL.map((one) => one.exec(ask)).find(Boolean);
  return strengthGoalPhrase(named?.[1] ?? "");
}

/** The coach's last message asked whether to drop a lift goal, so a bare "Dropped." is about that. */
export function askedToDropStrengthGoal(prior: unknown): boolean {
  const named = DROP_GOAL.exec(question(prior))?.[1];
  // "Drop two reps for your row goal?" drops no goal.
  return named != null && !/\b(?:for|towards?|on|in|with)\b/.test(named) && strengthGoalPhrase(named) != null;
}

/** The drop their message asks for: outright, or as the answer to the coach's own question. */
export function strengthGoalDropInContext(
  message: unknown,
  prior: () => unknown,
  affirmed: boolean
): StrengthGoalWords | null {
  return strengthGoalDropWords(message) ?? answered(message, prior, affirmed, ASKED_DROP);
}

/** The restore their message asks for: outright, an "undo that" right after a drop, or an answer. */
export function strengthGoalRestoreInContext(
  message: unknown,
  prior: () => unknown,
  affirmed: boolean
): StrengthGoalWords | null {
  const said = strengthGoalRestoreWords(message);
  if (said) return said;
  if (UNDO_THAT.test(plain(message))) {
    const dropped = [...String(prior() ?? "").matchAll(DROP_RECEIPT)].map((one) => one[1]);
    return dropped.length ? { phrase: dropped.join(", "), all: false } : null;
  }
  return answered(message, prior, affirmed, ASKED_RESTORE);
}
