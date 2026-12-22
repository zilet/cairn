// ============================================================================
// rung-words.ts — did they ASK for a riskier bodyweight rung, or say no to it?
//
// Pure: a sentence in, rung names out. The two errors are not equal. A missed ask costs one
// calm question; a wrong one puts someone on a pistol squat they never wanted. So an ask
// needs a clear request, in their own name, that the rung is the object of: naming it in a
// question, a story, a worry or someone else's training is not one. A refusal is read when
// it is plain, and only ever keeps something from being offered.
// ============================================================================
import { clauseNegates, namesOtherPerson, sessionAskClauses } from "../chatRouting.js";
import { LADDER_PATTERNS, ladderFor, type LadderRung } from "./bodyweight-ladder.js";

const PLAIN = new Set(["bodyweight", "push", "up", "squat", "split", "curl", "leg"]);
/** Words that name a kind of movement by themselves: "no nordics" covers every nordic. */
const FAMILY = new Set(["archer", "pike", "handstand", "pistol", "bulgarian", "nordic"]);

interface NamedRung {
  rung: LadderRung;
  words: string[];
}
let named: NamedRung[] | null = null;
// Read at call time: the ladder is a neighbour in an import cycle.
function riskyRungs(): NamedRung[] {
  named ??= LADDER_PATTERNS.flatMap((p) => ladderFor(p))
    .filter((r) => r.needs_yes || r.unsteady)
    .map((rung) => ({
      rung,
      words: rung.name
        .toLowerCase()
        .split(/[^a-z]+/)
        .filter((w) => w && !PLAIN.has(w)),
    }));
  return named;
}

const at = (text: string, word: string): number => text.search(new RegExp(`\\b${word}`));

/** Their clauses, lower case where a rung's name would read as a person's ("for Archer"). */
function clausesOf(text: unknown) {
  const words = [...new Set(riskyRungs().flatMap((r) => r.words))].join("|");
  const plain = String(text ?? "").replace(new RegExp(`\\b(?:${words})`, "gi"), (w) => w.toLowerCase());
  return { plain, clauses: sessionAskClauses(plain) };
}

const FILLER = String.raw`(?:(?:ok(?:ay)?|so|and|now|alright|right|great|cool|yes|yeah|yep|sure|hey|please|then|also|actually)\b[,!.\s]*)*`;
const VERB = String.raw`(?:add|put|swap|switch|replace|change|make|give\s+me|include|start|try|program|bring\s+in|move\s+(?:me|on)|progress\s+me|go\s+(?:for|with)|use|work\s+in|throw\s+in)`;
const REQUEST = new RegExp(
  String.raw`^${FILLER}(?:i(?:'d|\s+would)\s+(?:like|love)\b|i\s+(?:want|wanna)\b|(?:i'?m\s+)?ready\s+(?:for|to)\b|i'?m\s+(?:up|keen|happy)\s+(?:for|to)\b|let'?s\b|let\s+us\b|(?:can|could|would|will)\s+(?:you|we)\s+(?:please\s+)?${VERB}\b|${VERB}\b)`,
  "i"
);
const POLITE_QUESTION = new RegExp(
  String.raw`^${FILLER}(?:can|could|would|will)\s+(?:you|we)\s+(?:please\s+)?${VERB}\b`,
  "i"
);
const YES_BEFORE = /^(?:yes|yeah|yep|sure|ok(?:ay)?)(?:[,\s]+(?:to|for|the|do|please))*\s*$/i;
/** The rest of the sentence once the name starts: the name, and at most a please. */
const TAIL_WORDS = new Set(["squat", "push", "up", "pushup", "curl", "press", "please", "then", "now", "it", "is"]);
const onlyTheName = (text: string, own: readonly string[]): boolean =>
  text
    .split(/[^a-z]+/)
    .filter(Boolean)
    .every((w) => TAIL_WORDS.has(w) || [w, w.replace(/s$/, "")].some((x) => own.includes(x) || TAIL_WORDS.has(x)));
// Anything that turns a request into a wish, a question, a condition or the opposite of one.
const NOT_AN_ASK =
  /\b(?:hate|remove|drop|skip|stop|quit|avoid|take\s+out|get\s+rid|rather\s+than|less|fewer|easier|lighter|break|know|ask|wonder\w*|whether|if|about|read|watch|explain|show|tell|maybe|perhaps|might|some\s?day|one\s+day|eventually|later|unsure|thinking|able|compare|safe|hurt\w*|scared|afraid)\b/i;

/** Is the rung what a swap brings IN, not what it takes out? */
function comesIn(clause: string, index: number): boolean {
  const before = clause.slice(0, index);
  if (/\b(?:instead\s+of|from)\s+(?:[\w-]+\s+){0,2}$/i.test(before)) return false;
  if (!/\b(?:swap|switch|replace|change)\b/i.test(before)) return true;
  const turn = /\b(?:for|to|with|into)\b/i.exec(before);
  return turn != null || (/\bin\s/i.test(before) && !/\b(?:for|to|with|into)\b/i.test(clause.slice(index)));
}

/** The riskier rungs this text clearly asks for, by name. */
export function rungsAskedFor(text: unknown): Set<string> {
  const out = new Set<string>();
  const { plain, clauses } = clausesOf(text);
  if (!plain.trim() || namesOtherPerson(plain)) return out;
  for (const clause of clauses) {
    const said = clause.text.toLowerCase();
    if (clauseNegates(said) || NOT_AN_ASK.test(said)) continue;
    if (clause.question && !POLITE_QUESTION.test(said)) continue;
    const hits = riskyRungs().filter((r) => r.words.every((w) => at(said, w) >= 0));
    // The most exact name only: "box pistols" is no yes to a full pistol.
    const exact = hits.filter(
      (r) => !hits.some((o) => o.words.length > r.words.length && r.words.every((w) => o.words.includes(w)))
    );
    for (const { rung, words } of exact) {
      const index = Math.min(...words.map((w) => at(said, w)));
      const asked =
        (REQUEST.test(said) && comesIn(said, index)) ||
        (YES_BEFORE.test(said.slice(0, index)) && onlyTheName(said.slice(index), words));
      if (asked) out.add(rung.name);
    }
  }
  for (const name of rungsRefused(text)) out.delete(name);
  return out;
}

const REFUSED_BEFORE = new RegExp(
  [
    String.raw`\bno(?:\s+more)?\s+(?!problem|issue|trouble|idea|clue|pain)(?:[\w-]+\s+){0,1}$`,
    String.raw`\bnot\s+(?:yet\s+)?(?:ready|doing|into|keen|comfortable|interested|up|a\s+fan|a\s+big\s+fan|going\s+to\s+do)\b(?:\s+[\w-]+){0,3}\s*$`,
    String.raw`\b(?:hate|loathe|detest|dislike|can'?t\s+stand|scared\s+of|afraid\s+of|terrified\s+of|sick\s+of)\s+(?:[\w-]+\s+){0,2}$`,
    String.raw`\b(?:don'?t|do\s+not|won'?t|will\s+not|can'?t|cannot)\s+(?:ever\s+|really\s+)?(?:want|like|do|try|add|give|put|include|program|enjoy|need|swap|switch)\b(?:\s+[\w-]+){0,3}\s*$`,
    String.raw`\bnever\s+(?:want|add|give|put|include|program)\b(?:\s+[\w-]+){0,3}\s*$`,
    String.raw`\b(?:skip|drop|remove|avoid|stop|quit|without|leave\s+out|keep\s+me\s+off|get\s+rid\s+of)\s+(?:[\w-]+\s+){0,2}$`,
  ].join("|"),
  "i"
);
const REFUSED_AFTER =
  /^[\w-]*(?:\s+(?:push-?ups?|squats?|curls?|negatives?))*\s+(?:(?:are|is)(?:n'?t|\s+not)\s+(?:for\s+me|happening|my\s+thing)|(?:are|is)\s+a\s+(?:hard\s+)?no\b|not\s+for\s+me|no\s+thanks|scare\s+me)/i;
const FOR_NOW = /\b(?:today|tonight|tomorrow|this\s+(?:week|morning|afternoon|evening|time))\b/i;
const INTERROGATIVE = /^(?:why|what|how|when|are|is|does|do|did|should|which|who)\b/i;

/** The riskier rungs this text plainly says no to. "Not today" is about today, and is left out. */
export function rungsRefused(text: unknown): Set<string> {
  const out = new Set<string>();
  const vocabulary = [...new Set(riskyRungs().flatMap((r) => r.words))].filter((w) => w !== "single" && w !== "pull");
  for (const clause of clausesOf(text).clauses) {
    const words = clause.text.toLowerCase();
    if (clause.question || INTERROGATIVE.test(words) || FOR_NOW.test(words) || namesOtherPerson(clause.text)) continue;
    const said = vocabulary.filter((w) => at(words, w) >= 0);
    if (!said.length) continue;
    const index = Math.min(...said.map((w) => at(words, w)));
    if (!REFUSED_BEFORE.test(words.slice(0, index)) && !REFUSED_AFTER.test(words.slice(index))) continue;
    for (const { rung, words: own } of riskyRungs())
      if (said.every((w) => own.includes(w)) && (said.some((w) => FAMILY.has(w)) || own.every((w) => said.includes(w))))
        out.add(rung.name);
  }
  return out;
}
