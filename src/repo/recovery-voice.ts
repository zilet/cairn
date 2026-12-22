// THE RECOVERY WEEK'S VOICE ON A LIFT — what a card says while recovery eases it.
//
// The overlay (recovery-cycles.ts adaptBasePlanDayForRecovery) changes a lift's dose for a
// week and nothing else, so every sentence written for the dose it replaced is wrong beside
// it: "the step up is earned… at the new weight" over 1 × 6–8 @ 55, "stretch it by 6s" over
// a shorter hold. While recovery eases an item its card keeps only the movement's own cues,
// and the week says why once per session (recoverySessionLine).
//
// Also here: the two kinds of stored words a card never repeats — an adaptation that has
// already ended, and an "Undo…" sentence (Undo is a button, drawn only where one works).
// Pure over its inputs.
import { pickDayVariant } from "./brain/day-read-rules.js";
import * as progressionVoice from "./progression-voice.js";

const RECOVERY_SESSION_LINES: readonly [string, ...string[]] = [
  "Recovery week: every lift is eased today, with fewer sets and lighter loads. The steps you've earned wait for next week.",
  "Recovery week, so today is fewer sets at easier loads. What you've earned is still there when it ends.",
  "It's your recovery week: same lifts, less of each, all of it easy. The building picks up again after.",
];

/** The one line a recovery-eased session says, above its lifts. */
export function recoverySessionLine(date: string): string {
  return pickDayVariant(RECOVERY_SESSION_LINES, date, "recovery_voice:session");
}

// The composition's own stock phrases, older wordings included, that no authored set below
// still holds: true of the prescription the overlay replaced.
const STOCK_DOSE_LINE = new RegExp(
  [
    "recovery overlay",
    "eased for today",
    "holding the current target",
    "same target as last time",
    "hold what you'?ve been using",
    "no change on the load",
    "keep this one where it is",
    "leave a little more in the tank",
    "keep the effort honest",
    "this one is set a little easier",
    "\\b(?:step up is earned|stretch it by|solid hold|(?:you )?owned \\d)\\b",
  ].join("|"),
  "i"
);

// An instruction to do more: a verb that raises a load, a count or an effort. The only thing,
// besides the engine's own sentences, that takes words off a note.
const LOAD = "(?:load|weight|lbs?|kgs?|kilos?|pounds?|plates?)";
const COUNT = "(?:reps?|sets?)";
const ASKS_FOR_MORE = new RegExp(
  [
    `\\badd(?:ing)?\\s+(?:(?:a|an|the|one|two|some|more|small|extra|another|clean|little|\\d+(?:\\.\\d+)?)\\s+)*(?:${LOAD}|${COUNT}|s|sec(?:ond)?s?|steps?)\\b`,
    `\\b(?:one|two|an|another|extra|more|\\d+)\\s+(?:more|extra|clean|additional)\\s+${COUNT}\\b`,
    `\\b(?:another|extra|more)\\s+(?:${COUNT}|${LOAD})\\b`,
    `\\d\\s*(?:lbs?|kgs?)\\s+more\\b`,
    `\\b(?:increase|bump|raise|up)\\s+(?:the|it)\\b(?:\\s+(?:${LOAD}|${COUNT}))?`,
    `\\b(?:${LOAD}|${COUNT})\\s+(?:goes|go|moves?|steps?|climbs?|comes?)\\s+up\\b`,
    `\\b(?:step|go|move|bump|nudge)\\s+(?:it\\s+up|(?:the\\s+)?(?:load|weight)\\s+up|up\\s+(?:to\\s+(?:the\\s+next|\\d)|in\\s+(?:load|weight)|the\\s+(?:load|weight)|(?:a|one)\\s+(?:rep|step|plate|size)|\\d))`,
    `\\b(?:go|take|get|aim|reach|jump|move|build|progress|work|try|push|hit)\\b[^.;,]*?\\d+(?:\\.\\d+)?\\s*(?:${LOAD}|${COUNT})\\b`,
    `\\baim\\s+for\\s+\\d+`,
    `\\bput\\b[^.;,]*\\d\\s*${LOAD}\\s+on\\b`,
    `\\bsee\\s+if\\s+you\\s+can\\b`,
    `\\bnext\\s+(?:step|weight|load|jump)\\s+is\\b`,
    `\\bready\\s+for\\s+(?:the\\s+)?(?:\\d|more|next)`,
    `\\bdouble\\s+the\\s+(?:last|first|top)?\\s*(?:set|load|weight)\\b`,
    `\\b(?:extend|stretch|lengthen)\\b[^.;,]*\\d+\\s*(?:s|sec(?:ond)?s?)\\b`,
    `\\b(?:reduce|less|drop|cut|lower)\\b[^.;,]*\\bassist(?:ance)?\\b`,
    `\\bearned\\b`,
    `\\bnew weight\\b`,
    `\\bheavy\\s+(?:single|double|triple|set)\\b`,
    `\\b(?:heavier|harder|top set|chase|to failure|all[- ]out|top of the (?:rep )?range|personal best|new best|overload|load up|nothing in the tank|PR)\\b`,
    `\\bbeat\\s+(?:last|your)\\b`,
    `\\bpush\\s+(?:for|past|hard(?:er)?|the\\s+(?:load|weight|last|top|pace))\\b`,
  ].join("|"),
  "gi"
);
// Said just before the ask, in the same clause: "never add load", "without adding weight".
const SAYS_NOT_TO =
  /(?:\b(?:don['’]?t|do not|never|not|avoid|skip|hold off)(?:\s+[\w'’]+){0,3}|\b(?:no|nothing|without))\s*$/i;

const CLAUSE_END = /[,;:]|\s[—–-]\s/;

function asksForMore(text: string): boolean {
  return [...text.matchAll(ASKS_FOR_MORE)].some(
    (ask) => !SAYS_NOT_TO.test(text.slice(0, ask.index).split(CLAUSE_END).pop() ?? "")
  );
}

// A ceiling or a condition of health. Never the dose's business: it stays, numbers and all.
const LIMITS = new RegExp(
  [
    "\\b(?:no|not|nothing|never|don['’]?t|avoid)\\b[^.;,]*\\b(?:more|over|above|past|beyond|heavier|higher|lower|deeper|longer|than)\\b",
    "\\b(?:at most|at the most|or less|limit(?:ed)?|ceiling|cap(?:ped)? (?:at|of|it at)|tops)\\b",
    "\\d[^.;,]*\\bmax(?:imum)?\\b|\\bmax(?:imum)?(?: of)?\\s+\\d",
    "\\b(?:stay|keep|kept|stop)\\b[^.;,]*\\b(?:under|below|at|to)\\s+\\d",
    "\\bonly\\b(?!\\s+\\w+\\s+(?:more|to go))",
    "\\buntil\\b[^.;]*\\b(?:heal\\w*|settl\\w*|clear\\w*|follow-?up|scan|better|calm\\w*|gone|sign\\w*|back)\\b",
  ].join("|"),
  "i"
);
const MEDICAL =
  /\b(?:surg\w*|post-?op\w*|doctor|dr|gp|physio\w*|pt|therapist|chiro\w*|cardiolog\w*|ortho\w*|clinic\w*|nurse|medic\w*|cleared|clears|hernia\w*|stitch\w*|sutures?|fractur\w*|broken|tear|torn|sprain\w*|strain(?:ed)?|tend[io]n\w*|rotator cuff|disc|sciatica|arthrit\w*|scoliosis|pregnan\w*|blood pressure|asthma|heart|dizz\w*|faint\w*|mri|x-?ray|diagnos\w*|injur\w*|sore|hurts? (?:my|the|his|her))\b/i;

const staysWhole = (text: string): boolean => MEDICAL.test(text) || LIMITS.test(text);

// The progression engine's own sentences, recognised by the sets that author them
// (progression-voice.ts), never by their look: every phrasing, with its numbers and names
// left open. The pain and sore-joint sets stay out: those words are about the body.
type DosePhrase = string | ((...args: string[]) => string);
let authored: RegExp[] | null = null;
const composedSets: ReadonlyArray<DosePhrase>[] = [];
/** A module that writes dose sentences onto a card's note says which they are. */
export function ownDosePhrases(...sets: ReadonlyArray<DosePhrase>[]): void {
  composedSets.push(...sets);
  authored = null;
}
function enginePhrases(): RegExp[] {
  if (authored) return authored;
  const slot = "\u0001";
  const texts = Object.entries(progressionVoice)
    .filter(([name, set]) => Array.isArray(set) && !/^(?:PAIN|JOINT)_/.test(name))
    .flatMap(([, set]) => set as unknown as ReadonlyArray<DosePhrase>)
    .concat(...composedSets)
    .map((phrase) => (typeof phrase === "function" ? phrase(...Array(phrase.length).fill(slot)) : phrase));
  // An open slot never runs past its own sentence (a decimal point is not an end).
  const open = "((?:[^.!?]|\\.(?=\\d)){1,60}?)";
  const literal = (part: string) =>
    part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\.(?!\d)/g, "\\.(?!\\d)");
  authored = [...new Set(texts)]
    .filter((text) => text.replace(/[^a-z]/gi, "").length >= 12)
    .sort((a, b) => b.length - a.length)
    .map((text) => new RegExp(text.split(slot).map(literal).join(open), "gi"));
  return authored;
}

// What a sentence that asks for more also says: the clauses that ask for nothing, a cue, a
// position or a ceiling, never a condition or a count left hanging from the ask.
const MOVEMENT_CUE =
  /\b(?:pain|sharp|hurts?|stop if|brace|straps?|tempo|eccentric|pause|slow(?:ly)?|breath\w*|exhale|inhale|seat|pin|feet|foot|heels?|toes|grip|elbows?|stance|handles?|leg first|chin)\b/i;
const DANGLING = /^(?:if|when|once|after|as|and|but|so|then|or)\b/i;
function besideTheAsk(sentence: string): string | null {
  const kept = sentence
    .replace(/[.!?;]+$/, "")
    .split(/[,;]\s+|\s+[—–-]\s+/)
    .map((clause) => clause.trim())
    .filter((clause) => clause && !DANGLING.test(clause) && !asksForMore(clause))
    .filter((clause) => MOVEMENT_CUE.test(clause) || LIMITS.test(clause));
  if (!kept.length) return null;
  const text = kept.join(", ");
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}

/** Is the ask itself bounded ("add no more than 5 lb")? Then it is a limit and stays. */
function boundedAsk(sentence: string): boolean {
  return sentence.split(/[,;]\s+|\s+[—–-]\s+/).some((clause) => asksForMore(clause) && LIMITS.test(clause));
}

function sentences(text: string): string[] {
  // Never inside a decimal ("37.5 lb").
  return text
    .split(/(?<=[.!?;])\s+/)
    .map((part) => part.trim())
    .filter((part) => /[a-z0-9]/i.test(part));
}

/**
 * A stored note while recovery eases its lift. A sentence goes only when the engine wrote it
 * about the replaced dose or it asks for more; everything else, a limit or a medical word
 * above all, stays as written, numbers included.
 */
export function recoveryItemNote(note: unknown): string | null {
  let text = String(note ?? "")
    // The clause older composed cards carry, whole: its second half names no dose.
    .replace(/\brecovery overlay:[^.]*\.?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  // A phrase whose open slot would take a limit or a medical word with it is not the engine's.
  for (const phrase of enginePhrases())
    text = text.replace(phrase, (whole, ...rest) =>
      rest.some((slot) => typeof slot === "string" && slot !== text && staysWhole(slot)) ? whole : " "
    );
  const kept = sentences(text).flatMap((part) => {
    if (!/[a-z]{2}/i.test(part)) return [];
    if (MEDICAL.test(part)) return [part];
    if (STOCK_DOSE_LINE.test(part) && !LIMITS.test(part)) return [];
    if (!asksForMore(part) || boundedAsk(part)) return [part];
    return besideTheAsk(part) ?? [];
  });
  return kept.join(" ").replace(/;$/, ".") || null;
}

const ENDED_ADAPTATION =
  /\b(?:adaptation|trip version) ran (?:until|on)\b[^.]*\bhas ended\b|\b(?:race )?adaptation has ended\b|^back to the (?:regular )?plan after the (?:race|trip)\b/i;

/** Words about an adaptation that is already over: news for the changes feed, never a card's. */
export function speaksOfEndedAdaptation(text: unknown): boolean {
  return ENDED_ADAPTATION.test(String(text ?? "").trim());
}

/** The text without its "Undo…" clause; null when nothing else was said. */
export function withoutUndoWords(text: unknown): string | null {
  const value = String(text ?? "").trim();
  if (!/\bundo\b/i.test(value)) return value || null;
  const stripped = value
    .replace(/(?:[;,]\s*(?:and\s+)?|\s+and\s+|\s*)\bundo\b[^.;!?]*(?=[.;!?]|$)/gi, "")
    .replace(/([.;!?])(?:\s*[.;!?])+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return /[a-z0-9]/i.test(stripped) ? stripped : null;
}

/** A swap's own reason without any sentence that asks for more. */
function withoutTheAsk(text: unknown): string | null {
  const kept = sentences(String(text ?? "").replace(/\s+/g, " ").trim()).filter((part) => MEDICAL.test(part) || !asksForMore(part) || boundedAsk(part));
  return kept.join(" ") || null;
}

type CardItem = Record<string, unknown>;

/** A card item with its decision link and words removed: nothing on the card claims it any more. */
export function withoutDecisionWords<T extends CardItem>(item: T): T {
  return {
    ...item,
    brain_decision_id: null,
    brain_change_summary: null,
    brain_change_reason: null,
    brain_change_reason_provenance: null,
    brain_change_reversible: null,
  };
}

/** A composed item as its card reads it while recovery eases it (display only; the dose is untouched). */
export function recoveryEasedItem<T extends CardItem>(item: T): T {
  // A stand-in keeps the words for why it is here; those are about the swap, not the dose.
  const swapped = typeof item.substitution_for === "string" && item.substitution_for.trim().length > 0;
  const base = swapped
    ? { ...item, ...(item.brain_change_reason ? { brain_change_reason: withoutTheAsk(item.brain_change_reason) } : {}) }
    : withoutDecisionWords(item);
  return { ...base, note: recoveryItemNote(item.note), eased: "recovery" };
}
