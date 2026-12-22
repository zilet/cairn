// What a reply says about things the SERVER holds: an undo, the food target, the recovery week,
// the days things fall on, the lifts in the plan. chatGrounding.ts is the one caller; this file
// only reads a sentence and answers whether the server's own record agrees.
//
// A model says these in ways its verbs do not give away ("Lower is on Friday now", "Lunges are
// out", "Protein's up to 165 g"), so a claim here is judged by the STATE, not by the action:
//   - what the sentence says is so on the server: true, whoever made it so. A food-care fact, a
//     refusal of a movement or an equipment change moves things with no action of the model's;
//   - it is not so, and nothing this turn did it: false;
//   - it cannot be read either way: left alone.
// Never judged: a question, an offer, a condition, a future, a quote, history, what the person
// did themselves, and advice. A false correction is as bad as a missed claim.
import type { DatedWeek, DatedWeekDay } from "./domain/training/dated-week.js";
import { concreteFoodWords, namesConcreteFood } from "./chatRouting.js";
import { flexedDayIntake } from "./repo/day-intake.js";
import { nextWeekScheduledDeloadRuns, resolvedBlockPhase } from "./repo/block-phase.js";
import { classifyMuscleGroup, normalizedExerciseKey } from "./repo/exercise-canon.js";
import { LB_PER_KG } from "./repo/display-words.js";
import { equipmentOn, standingEquipment } from "./repo/equipment.js";
import { deficitOff, foodCareFacts, noFoodNumbers } from "./repo/food-care.js";
import { weightWorthAsking } from "./repo/load-limit-words.js";
import { getActiveNutritionTarget, getDayIntake } from "./repo/nutrition.js";
import { planForReading } from "./repo/plan.js";
import { recoveryWeekStatus } from "./repo/recovery-week.js";
import { athleteUnits } from "./repo/settings.js";
import { localDateISO } from "./repo/shared.js";

export type ServerClaimKind = "undo" | "target" | "recovery" | "move" | "exercise" | "food_gone" | "care" | "allergy" | "meal_plan" | "load_limit";

type AppliedEntry = { type: string; result?: unknown; error?: string };

/** The part of the server's record that is read before the turn as well as after it. */
export interface ServerMark {
  /** The food target in force, its numbers and whether they are shown. */
  target: string;
  /** The recovery week on file. */
  recovery: string;
}

/** What the server holds once the turn's writes are done. */
export interface ServerState {
  /** Every calorie / protein figure the server states as the target today. */
  kcal: readonly number[];
  protein_g: readonly number[];
  numbers_off: boolean;
  deficit_off: boolean;
  /** The food target moved this turn, whatever moved it. */
  target_changed: boolean;
  recovery: { state: "drafted" | "upcoming" | "applied"; starts_on: string | null } | null;
  recovery_changed: boolean;
  /** A limit on their protein for their kidneys, or one somebody medical gave, still stands. */
  protein_limited?: boolean;
  /** The training block's own deload week is running or next. */
  deload_ahead: boolean;
  /** The lifts in the plan, by name. */
  plan: readonly string[];
  /** Riskier movements their own words asked for this turn (rung-answers.ts). */
  rungs_asked: readonly string[];
  /** How heavy the weights they have go, in lb: every limit kept, none when it keeps none. */
  load_limits?: readonly number[];
  /** The server kept something they said this turn: a refusal, a fact about their food. */
  server_heard?: boolean;
}

export interface ServerClaimContext {
  applied: readonly AppliedEntry[];
  landed: (entry: AppliedEntry) => boolean;
  state: () => ServerState | null;
  week: () => DatedWeek | null;
  /** Does today's food log still hold what this sentence names? null = cannot tell. */
  logHolds: (text: string) => boolean | null;
  message: string | null | undefined;
  /** Their allergies on file, in their words. */
  allergies?: () => string | null;
  /** Writes of the turns just before this one: "I moved your run" may speak of them. */
  earlier?: readonly AppliedEntry[];
  today: string;
}

export interface ServerClaim {
  kind: ServerClaimKind;
  /** The clause that says it. */
  text: string;
  /** false = the server's record contradicts it. */
  so: boolean;
  /** True only because a write of the right kind landed: which write is for the caller's own table. */
  by_write?: true;
  /** A recovery week said to be off, not on. */
  off?: boolean;
  /** The food target it named, for the line that says what holds instead. */
  about?: "protein" | "kcal";
  figure?: number;
}

// ── reading the server ───────────────────────────────────────────────────────
function safe<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/** Taken before the turn reads the message, so a change it makes by itself is seen. */
export function serverMark(today: string = localDateISO()): ServerMark | null {
  return safe(() => {
    const target = getActiveNutritionTarget(today);
    return {
      target: JSON.stringify([
        target?.id ?? null,
        target?.target_kcal ?? null,
        target?.protein_g ?? null,
        flexedDayIntake(today)?.target ?? null,
        noFoodNumbers(today),
        deficitOff(today),
      ]),
      recovery: JSON.stringify(recoveryWeekStatus(today)),
    };
  }, null);
}

export function readServerState(
  before: ServerMark | null | undefined,
  rungsAsked: Iterable<string> = [],
  today: string = localDateISO()
): ServerState | null {
  return safe(() => {
    const target = getActiveNutritionTarget(today);
    const shown = flexedDayIntake(today)?.target ?? null;
    const now = before ? serverMark(today) : null;
    const status = recoveryWeekStatus(today);
    const figures = (...values: unknown[]) =>
      values.map((n) => (n == null ? Number.NaN : Number(n))).filter((n) => Number.isFinite(n) && n > 0);
    const off = deficitOff(today);
    return {
      // Today's own number and the week's average it leans on. A saved cut that rests is not in force.
      kcal: figures(off ? null : target?.target_kcal, shown?.kcal, (shown as any)?.average_kcal, getDayIntake(today)?.target?.kcal),
      // The number in force, never the saved one a kidney limit or a pregnancy has moved.
      protein_g: figures(shown ? shown.protein_g : proteinLimited() ? null : target?.protein_g),
      numbers_off: noFoodNumbers(today),
      deficit_off: off,
      target_changed: !!before && !!now && before.target !== now.target,
      recovery: status
        ? {
            state: status.state,
            starts_on:
              status.state === "upcoming" ? status.effective_date : status.state === "applied" ? status.applied_on : null,
          }
        : null,
      recovery_changed: !!before && !!now && before.recovery !== now.recovery,
      protein_limited: proteinLimited(),
      deload_ahead: resolvedBlockPhase(today) === "deload" || nextWeekScheduledDeloadRuns(today),
      plan: planForReading().flatMap((day: any) =>
        (Array.isArray(day?.items) ? day.items : []).map((item: any) => String(item?.exercise ?? item?.name ?? "")).filter(Boolean)
      ),
      rungs_asked: [...rungsAsked],
      load_limits: [standingEquipment(today), equipmentOn(today)].flatMap((has) =>
        Object.values(has.limits ?? {}).map((limit) => limit.max)
      ),
    };
  }, null);
}

/** Nobody here is invited to pick a food number: hidden numbers, no cut, or a limit on protein. */
export const foodNumbersGuarded = (state: Pick<ServerState, "numbers_off" | "deficit_off" | "protein_limited"> | null): boolean =>
  !!state && (state.numbers_off || state.deficit_off || state.protein_limited === true);

const proteinLimited = (): boolean => {
  const care = foodCareFacts();
  return care.ckd || care.dialysis || care.clinician_protein != null || care.kidney_labs != null;
};

/** The same, read off the record. deficitOff() covers pregnancy, an eating disorder and being under 18. */
export const foodNumbersGuardedNow = (today: string = localDateISO()): boolean =>
  safe(() => noFoodNumbers(today) || deficitOff(today) || proteinLimited(), false);

// ── what an "I changed…" is not about ────────────────────────────────────────
// Their mind, their own estimate, nothing at all, a draft, or a change dated in the past.
const OWN_BUSINESS =
  /\b(?:i|we)(?:['’]ve|\s+have)?\s+(?:(?:now|also|already|just)\s+)*(?:moved\s+on\b|[a-z]+(?:ed|t|pt|ut)\s+(?:my\b|how\b|what\s+i\b|nothing\b|none\b|no\b)|(?:put|added|left|saved|posted|sent)\s+(?:up\s+)?(?:a|an|the|one|two|some)\s+(?:new\s+)?(?:draft|proposal|request|question|card|suggestion)s?\b)/gi;
const PAST_DAY = String.raw`(?:last\s+(?:week|month|year|time|night|spring|summer|autumn|fall|winter|block|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|yesterday|(?:days?|weeks?|months?|years?|while)\s+ago|in\s+(?:january|february|march|april|may|june|july|august|september|october|november|december|20\d\d|the\s+(?:spring|summer|autumn|fall|winter)))\b(?!['’])`;
const DATED_PAST = new RegExp(String.raw`^[^,;:]{0,30}\b${PAST_DAY}[^.!?]{0,20}?\b(?:i|we)\s+(?:(?:also|just)\s+)?[a-z]+|\b(?:i|we)\s+(?!have\b)[a-z]+(?:ed|t|ok|ut)\b(?=[^.!?]*\b${PAST_DAY})|\b${PAST_DAY}[^.!?]*\b(?:i|we)\s+(?!have\b)[a-z]+(?:ed|t|ok|ut)\b[^.!?]*\b(?:then|because)\b`, "i");

/** The sentence without what it says about something other than a change made now. */
export function withoutOwnBusiness(sentence: string): string {
  if (!/\b(?:i|we)\b/i.test(sentence)) return sentence;
  const text = sentence.replace(OWN_BUSINESS, " ");
  return DATED_PAST.test(text) ? text.replace(/\b(?:i|we)\s+(?!have\b)[a-z]+/gi, " ") : text;
}

// ── the frames a claim comes in ──────────────────────────────────────────────
const ACK = String.raw`(?:got\s+it|done(?:\s+deal)?|set|ok(?:ay)?|sure(?:\s+thing)?|great|perfect|all\s+(?:set|done|sorted)|you['’]re\s+all\s+set|noted|nice|deal|right|good\s+call|absolutely|of\s+course|sounds\s+good|no\s+(?:problem|worries|stress|sweat|trouble)|say\s+no\s+more|it['’]s\s+done|yes|yep|yeah|understood|sorted|consider\s+it\s+done|done\s+and\s+dusted|(?:totally\s+)?fair(?:\s+enough)?|makes\s+sense|you\s+got\s+it|copy\s+that|alright)`;
const ACK_HEAD = new RegExp(String.raw`^[\s*_>"'“(\-–—•]*(?:${ACK}\b[\s,.!:;*_\-–—]*)+`, "i");
const DONE_HEAD = /^[\s*_>"'“(\-–—•]*(?:done|all\s+(?:set|done|sorted)|you['’]re\s+all\s+set|it['’]s\s+done|set|sorted)\b/i;
// "No worries" and "say no more" take nothing back.
const KIND_NO = /\b(?:no\s+(?:problem|worries|stress|sweat|trouble|need\s+to\s+worry)|say\s+no\s+more|not\s+to\s+worry|will\s+thank\s+you)\b/gi;
const HEAD_PUNCT = /^[\s*_>"'“(\-–—•]+/;
const MOD = String.raw`(?:(?:now|also|already|just|gone\s+ahead\s+and|went\s+ahead\s+and|officially)\s+)*`;

// Before the claim, any of these makes it something that has not happened, or not said of now.
const NOT_NOW =
  /\b(?:if|unless|once|when|whenever|after|before|until|while|whether|would|could|might|may|should|can|cannot|will|shall|i['’]ll|i['’]d|we['’]ll|we['’]d|it['’]d|it['’]ll|that['’]d|want|going\s+to|gonna|plan\s+to|planning|let\s+me|let['’]s|suggest|recommend|consider|imagine|say|tell|ask|not|never|nothing|none|no|nobody|isn['’]t|aren['’]t|wasn['’]t|weren['’]t|haven['’]t|hasn['’]t|hadn['’]t|didn['’]t|don['’]t|doesn['’]t|can['’]t|won['’]t|you['’]ve|you\s+(?:have|had|just|already|said|told|asked|mentioned|moved|swapped|cut|raised|added|removed|dropped|took|put|set|undid|changed|lowered|cancell?ed|skipped|shifted|switched|pushed|bumped)|(?:many|most|some|other)\s+(?:people|athletes|lifters|runners)|athletes|people|they|he|she|who|example|e\.g\.)\b/i;
const HISTORY =
  /\b(?:last\s+(?:week|month|year|time|night|spring|summer|autumn|fall|winter|block|cycle|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|yesterday|(?:days?|weeks?|months?|years?|while)\s+ago|(?:back\s+)?in\s+(?:january|february|march|april|june|july|august|september|october|november|december|20\d\d)|used\s+to|previously|previous\s+(?:week|block|month)|earlier\s+(?:this|in)|at\s+the\s+time|back\s+then|had\s+been|was|were)\b/i;
// "…and that would help": what reads as done is the subject of advice.
const ADVICE_AFTER = /\b(?:would|could|can|might|may|should|helps?|means|makes?|takes?|gives?|often|usually|typically|is\s+(?:a|an|the|one|fine|ok|good|usually))\b/i;

const QUOTED = /["“][^"”\n]{1,200}["”]/g;
const CLAUSE = /(?:(?<=\w{2}[.!])\s+|\s*\p{Extended_Pictographic}[\ufe0f\u200d]*\s*|,\s+|;\s*|:\s+|\s*[—–]\s*|\s+-\s+)(?:and\s+|so\s+|but\s+)?|\s+and\s+(?=(?:raised|lowered|dropped|moved|shifted|swapped|removed|added|cut|bumped|scheduled|cancell?ed|reduced|lightened|replaced|undid|undone)\b)|\s+(?:and|but|so)\s+(?=(?:i|i['’]ve|i['’]m|your|the|it|it['’]s|that|you['’]re|you|we)\b)/giu;

interface Clause {
  text: string;
  /** Everything said before it in the sentence. */
  before: string;
  /** The clause without its "Done," / "Great,". */
  body: string;
  /** What follows it in the sentence. */
  after: string;
  /** Said as something just done ("Done, next week is…"). */
  done: boolean;
}

const NEARBY = 400;
function clausesOf(unit: string): Clause[] {
  const text = unit.replace(QUOTED, (q) => " ".repeat(q.length)).replace(/[*_]/g, "\u200b").replace(/([.!])(\u200b+)(?=\s)/g, "$2$1");
  const out: Clause[] = [];
  let start = 0;
  let sentence = 0;
  const push = (end: number) => {
    const raw = text.slice(start, end);
    if (!raw.trim()) return;
    const said = unit.slice(start, end).trim();
    const plain = (v: string) => v.replace(/\u200b/g, "").replace(KIND_NO, (no) => " ".repeat(no.length));
    const own = raw.replace(/\u200b/g, "").trim().replace(ACK_HEAD, "").replace(HEAD_PUNCT, "");
    // "I've adjusted your notes and dropped heavy squats": the same "I" did both.
    const shared = /^(?:raised|lowered|dropped|moved|shifted|swapped|removed|added|cut|bumped|scheduled|cancell?ed|reduced|lightened|replaced|undid|undone)\b/i;
    const body = out.length && shared.test(own) && /^\s*i\b/i.test(out[out.length - 1].body) && /\band\s+$/i.test(text.slice(0, start)) ? `I ${own}` : own;
    // A sentence that runs on for pages is read near the clause, so a long reply stays cheap.
    const after = plain(text.slice(end, end + NEARBY)).split(/(?<=\w{2}[.!])\s/)[0];
    const before = plain(text.slice(Math.max(sentence, start - NEARBY), start));
    out.push({ text: said, after, before, body, done: DONE_HEAD.test(plain(text.slice(sentence, Math.min(end, sentence + NEARBY)))) });
  };
  for (const m of text.matchAll(CLAUSE)) {
    push(m.index ?? 0);
    start = (m.index ?? 0) + m[0].length;
    if ((/[.!]$/.test(text.slice(0, m.index)) && /^\s+$/.test(m[0])) || /\p{Extended_Pictographic}/u.test(m[0])) sentence = start;
  }
  push(text.length);
  return out;
}

/** Where in the clause a frame matches, when nothing before it takes the claim back. */
function asserted(clause: Clause, frame: RegExp): RegExpExecArray | null {
  const m = frame.exec(clause.body);
  if (!m) return null;
  if (NOT_NOW.test(clause.body.slice(0, m.index)) || NOT_NOW.test(clause.before)) return null;
  return m;
}

// Built once per verb list: a long reply asks for them clause after clause.
const built = new Map<string, RegExp>();
const once = (key: string, make: () => RegExp): RegExp => {
  let re = built.get(key);
  if (!re) built.set(key, (re = make()));
  return re;
};
const iDid = (past: string, ing: string) =>
  once(`i:${past}:${ing}`, () => new RegExp(String.raw`\bi(?:(?:['’]ve|\s+have)?\s+${MOD}(?:${past})|(?:['’]m|\s+am)\s+${MOD}(?:${ing}))\b`, "i"));
const leadDid = (past: string, ing: string) =>
  once(`lead:${past}:${ing}`, () => new RegExp(String.raw`^(?:all\s+)?${MOD}(?:${past}|${ing})\b`, "i"));
/** "has been moved", "is moved", "are now swapped", "'s been rolled back". */
const wasDone = (past: string) =>
  new RegExp(
    String.raw`\b(?:(?:has|have|['’]s|['’]ve)\s+(?:now\s+|already\s+|just\s+|officially\s+)*been|is|are|['’]s|['’]re)\s+(?:now\s+|all\s+|already\s+|just\s+|officially\s+|both\s+|being\s+)*(?:${past})\b`,
    "i"
  );

const echoes = (text: string, message: string | null | undefined): boolean => {
  const words = (v: string) => v.toLowerCase().replace(/[^a-z0-9'’\s]/g, " ").split(/\s+/).filter(Boolean);
  const head = words(text).slice(0, 3);
  return head.length >= 2 && ` ${words(String(message ?? "")).join(" ")} `.includes(` ${head.join(" ")} `);
};

/** "I've raised…" or, with no "I", a sentence that opens on the verb. */
function acted(clause: Clause, past: string, ing: string, message: string | null | undefined): RegExpExecArray | null {
  const own = asserted(clause, iDid(past, ing));
  if (own) return own;
  const lead = asserted(clause, leadDid(past, ing));
  if (!lead || lead.index !== 0 || echoes(clause.body, message)) return null;
  const rest = clause.body.slice(lead[0].length);
  // "Cut the distance by a third", "Put protein at every meal": advice, in the same letters.
  if (/^(?:all\s+)?(?:cut|put|set|reset)\b/i.test(lead[0]) && /^\s+(?!(?:to|at|for|in)\b)\w/i.test(rest)) return null;
  // "Moving sessions around your week" in a list is a topic; "Raising your protein to 170 g from here on" is not.
  if (/ing$/i.test(lead[0]) && (ADVICE_AFTER.test(rest) || !(/\d/.test(rest) || FROM_NOW.test(rest) || /\bfor\s+you\b/i.test(rest)))) return null;
  return lead;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DAY = String.raw`(?:mon|tues|wednes|thurs|fri|satur|sun)day`;
const dowOf = (iso: string): number => new Date(`${iso}T12:00:00Z`).getUTCDay();

function dowSaid(word: string, today: string): number | null {
  const w = word.toLowerCase();
  if (/^today|^tonight/.test(w)) return dowOf(today);
  if (/^tomorrow/.test(w)) return (dowOf(today) + 1) % 7;
  const i = WEEKDAYS.indexOf(w.replace(/s$/, ""));
  return i < 0 ? null : i;
}

// ── undo ─────────────────────────────────────────────────────────────────────
const UNDO_PAST = String.raw`(?:switched|moved|set|changed|brought|took|taken)\b[^.!?\n]{0,30}?\bback\s+to\s+(?:the|your)\s+(?:old|previous|original|earlier|prior)|undone|undid|reverted|reversed|unwound|rolled\b[^.!?\n]{0,30}?\bback|put\b[^.!?\n]{0,40}?\bback\s+(?:(?:to\s+)?(?:the\s+way|how|where|as)|in\s+place|like)|(?:taken|took)\s+(?:that|this|it|the\s+(?:change|edit|update|move|swap))\b[^.!?\n]{0,30}?\bback(?:\s+out)?|restored\b(?=[^.!?\n]{0,40}\b(?:plan|week|split|target|session|setup|set-up|version|schedule|original|it|that))`;
const UNDO_ING = String.raw`undoing|reverting|reversing|rolling\b[^.!?\n]{0,30}?\bback`;
const UNDO_SUBJECT = String.raw`(?:that|it|this|everything|(?:the|your|that|this|my)\s+(?:[\w'’-]+\s+){0,3}?(?:changes?|edits?|updates?|moves?|swaps?|switch|tweaks?|adjustments?|decisions?|plan|week|split|target|setup|schedule|version|log|one))`;
const UNDO_PASSIVE = new RegExp(
  String.raw`^(?:all\s+)?${UNDO_SUBJECT}(?:\s+(?:has|have)\s+(?:now\s+)?been|\s+is|\s+are|['’]s(?:\s+been)?)\s+(?:now\s+|all\s+|already\s+|just\s+|officially\s+)*(?:undone|reverted|reversed|rolled\s+back|unwound|cancell?ed\s+out|taken\s+back(?:\s+out)?|backed\s+out|put\s+back|restored|back\s+(?:to\s+)?(?:the\s+way|how|where|as)\s+(?:it|they|you))\b`,
  "i"
);
const UNDO_BACK_ON =
  /^(?:(?:your|the)\s+)?(?:old|previous|original|earlier|prior)\s+(?:[\w'’-]+\s+){1,3}(?:restored|reinstated|(?:is\s+)?back)\b|^consider\s+(?:it|that)\s+(?:undone|reverted|reversed)\b|^back\s+to\s+(?:the|your)\s+(?:original|old|previous|earlier)\b|^back\s+(?:to\s+)?(?:how|the\s+way)\s+(?:it|things|they)\s+(?:was|were)\b|\byou['’]re\s+(?:now\s+)?back\s+(?:on|to|with)\s+(?:your|the)\s+(?:old|previous|original|earlier|prior)\b/i;
/** Writes that only put something on the record: none of them takes a change back. */
const ONLY_ADDS = /^(?:log_|add_|report_|flag_|start_session)/;

function undoClaim(clause: Clause, ctx: ServerClaimContext): ServerClaim | null {
  if (HISTORY.test(clause.body.replace(/\bprevious\s+(?:week|plan)\b(?=[^.!?]*\b(?:restored|back)\b)|\bhow\s+(?:it|they|things)\s+(?:was|were)\b|\bas\s+(?:it|they)\s+(?:was|were)\b|\b(?:the\s+way|where|as\s+if)\s+(?:it|they|things)\s+(?:was|were)\b/gi, "")))
    return null;
  const said =
    acted(clause, UNDO_PAST, UNDO_ING, ctx.message) ?? asserted(clause, UNDO_PASSIVE) ?? asserted(clause, UNDO_BACK_ON);
  if (!said) return null;
  // Food put back on, or taken off, the log is the log's own claim.
  const did = ctx.applied.some((e) => ctx.landed(e) && !ONLY_ADDS.test(e.type));
  if (did) return { kind: "undo", text: clause.text, so: true };
  const state = ctx.state();
  if (!state) return null;
  return { kind: "undo", text: clause.text, so: state.target_changed || state.recovery_changed };
}

// ── the food target ──────────────────────────────────────────────────────────
const TARGET_NOUN = String.raw`(?:protein|calories?|kcals?|cals|macros|carbs?|(?:calorie|food|daily|nutrition|protein|eating|intake|macro)s?\s+(?:targets?|numbers?|goals?|budget|intake)|targets?|deficit|surplus|maintenance|cut)`;
const YOUR_TARGET = new RegExp(
  String.raw`\b(?:your|the)\s+(?:(?:daily|current|new|overall|calorie|kcal)\s+)*${TARGET_NOUN}\b|\bdaily\s+(?:protein|calories|target|macros)\b|\byou\s+(?:up\s+)?(?:to|at|on)\s+(?:maintenance|(?:a\s+)?(?:\w+\s+)?(?:deficit|surplus)|(?:about\s+|around\s+)?\d[\d,]*\s*(?:k?cals?|calories|g\b))|\b(?:calories|kcals?|protein)\s+(?:a|per|each)\s+day\b`,
  "i"
);
const PLATE =
  /\b(?:meals?|breakfast|lunch|dinner|snacks?|recipe|soup|bowl|plate|shake|smoothie|idea|log|entry|portion|serving|dish|sauce|sandwich|salad|this\s+one)\b/i;
const TARGET_PAST = String.raw`raised|lowered|cut|increased|decreased|reduced|upped|dropped|bumped|set|reset|changed|adjusted|updated|moved|brought|put|taken|took|removed|cleared|paused|stopped|ended|switched|nudged|trimmed|added|shaved|lifted|boosted|locked\s+in|made|turned\s+off|given\s+you|gave\s+you|dialed|dialled|eased|recalculated`;
const TARGET_ING = String.raw`raising|lowering|cutting|increasing|decreasing|reducing|upping|dropping|bumping|setting|changing|adjusting|updating|moving|bringing|putting|taking|pausing|switching|nudging|trimming|adding`;
const TARGET_NOW = new RegExp(
  String.raw`\b(?:${TARGET_NOUN})(?:\s+targets?|\s+goals?)?(?:\s+(?:is|are|has|have)|['’]s|\s+(?:goes|sits?|stands?))\s+(?:now\s+|been\s+|just\s+|officially\s+|gone\s+)*(?:up|down|now|at|${TARGET_PAST})\b(?!\s+(?:around|about)\b)`,
  "i"
);
/** "Daily food target lowered to 1,900 kcal": the verb with no "is". */
const TARGET_SET_TO = new RegExp(
  String.raw`\b${TARGET_NOUN}\s+(?:now\s+)?(?:raised|lowered|cut|increased|decreased|reduced|upped|dropped|bumped|set|changed|adjusted|updated|moved)(?:\s+(?:up|down))?\s+to\s+(?:about\s+)?\d`,
  "i"
);
const TARGET_FIGURE_NOW =
  /\b(?:\d[\d,]*\s*(?:k?cals?\b|calories\b|g\b|grams\b)(?:\s+(?:of\s+)?protein)?)\s*(?:a|per|each)\s+day\b/i;
// "180 g it is", "150 g is your new protein goal", "You're on 120 g from here on", "Locked in at 2,400".
const FIGURE = String.raw`\d[\d,]*\s*(?:k?cals?\b|calories\b|g\b|grams\b)?`;
const TARGET_FIGURE_SET = new RegExp(
  String.raw`^${FIGURE}(?:\s*(?:of\s+)?protein)?\s+(?:it\s+is\b|is\s+(?:now\s+)?your\s+new\b)|\byour\s+new\s+(?:${TARGET_NOUN}|daily|target|number|goal)\b[^.!?\n]{0,20}(?:\bis\b|$)|\byou['’]re\s+now\s+on\s+${FIGURE}|\byou['’]re\s+(?:now\s+)?(?:on|at)\s+${FIGURE}[^.!?\n]{0,20}\b(?:from|starting|going\s+forward)\b|^(?:locked\s+in|set|saved|updated)\s+(?:at|to)\s+${FIGURE}`,
  "i"
);
// "Done, your protein is 175 g now.", "Your protein target is 175 g."
const TARGET_IS = new RegExp(
  String.raw`\b(?:your|the)\s+(?:(?:daily|new)\s+)?(?:(?:protein|calorie|calories|kcal|food)\s+(?:target|goal|number)|(protein|calories))\s+(?:is|are|sits?\s+at|stands?\s+at)\s+(?:now\s+)?(?:at\s+)?${FIGURE}`,
  "i"
);
const EATEN = /\b(?:so\s+far|today|yesterday|logged|eaten|had|left|average|averaging|this\s+week)\b/i;
const TARGET_TALK = /\b(?:protein|calories?|k?cals?|macros|targets?|deficit|maintenance)\b/i;
const FROM_NOW = /\b(?:now|(?:from|starting|as\s+of|beginning)\s+(?:here|now|today|tomorrow|this|next|monday)|going\s+forward)\b/i;

function figuresSaid(text: string): { kcal: number[]; protein: number[]; other: boolean } {
  const plain = text
    .replace(/\bfrom\s+\d[\d,]*(?:\s*(?:k?cals?|calories|g|grams))?(?=[^.!?]{0,20}\bto\b)/gi, " ")
    .replace(/\bby\s+(?:about\s+|around\s+|roughly\s+)?\d[\d,]*(?:\s*(?:k?cals?|calories|g|grams))?/gi, " ")
    .replace(/\b(?:added|add|adding|shaved|trimmed|cut|dropped)\s+(?:about\s+|around\s+|another\s+|an\s+extra\s+)?\d[\d,]*\s*(?:k?cals?|calories|g|grams)\b/gi, " ")
    .replace(/\b\d[\d,]*\s*(?:g|grams|k?cals?|calories)?\s+(?:more|extra|less|fewer|lower|higher)\b/gi, " ");
  const kcal: number[] = [];
  const protein: number[] = [];
  let other = false;
  for (const m of plain.matchAll(/(?<![\d.:])(\d[\d,]*(?:\.\d+)?)(k\b)?\s*(k?cals?\b|calories\b|grams\b|g\b)?/gi)) {
    const n = Number(m[1].replace(/,/g, "")) * (m[2] ? 1000 : 1);
    const unit = (m[3] ?? "").toLowerCase();
    if (/^g/.test(unit)) {
      const near = plain.slice(Math.max(0, (m.index ?? 0) - 20), (m.index ?? 0) + m[0].length + 18);
      if (/\b(?:carbs?|fats?|fib(?:re|er))\b/i.test(near) && !/\bprotein\b/i.test(near)) other = true;
      else protein.push(n);
    } else if (/cal/.test(unit) || n >= 1000) {
      if (n >= 800) kcal.push(n);
    } else if (/\bprotein\b/i.test(plain) && n >= 40 && n <= 400) protein.push(n);
  }
  return { kcal, protein, other };
}

const near = (said: number, held: readonly number[], slack: number) => held.some((h) => Math.abs(h - said) <= slack);

const STARTS_ON_TARGET = new RegExp(`^${TARGET_NOUN}\\b`, "i");
const TARGET_VERB = new RegExp(String.raw`\b(?:${TARGET_PAST})\b`, "i");

function targetClaim(clause: Clause, ctx: ServerClaimContext): ServerClaim | null {
  const text = clause.body;
  if (HISTORY.test(text)) return null;
  const big = figuresSaid(text);
  const dayFigure = big.kcal.some((n) => n >= 1000) || big.protein.some((n) => n >= 80);
  // "…to 2,250 so there's room for a snack" is the day's number; a plate has no such figure.
  if (PLATE.test(text) && !(dayFigure && YOUR_TARGET.test(text))) return null;
  const about =
    YOUR_TARGET.test(text) ||
    (STARTS_ON_TARGET.test(text) && !/^cut\b/i.test(text)) ||
    (dayFigure && /\b(?:the|your)\s+(?:goal|number|target)\b/i.test(text)) ||
    (dayFigure && TARGET_TALK.test(String(ctx.message ?? "")) && /\b(?:it|that|you)\b/i.test(text));
  const did = about ? acted(clause, TARGET_PAST, TARGET_ING, ctx.message) : null;
  const said =
    did ??
    (about ? asserted(clause, TARGET_NOW) : null) ??
    asserted(clause, TARGET_SET_TO) ??
    ((clause.done || FROM_NOW.test(`${clause.before} ${text} ${clause.after}`)) ? asserted(clause, TARGET_FIGURE_NOW) : null) ??
    (TARGET_TALK.test(`${ctx.message ?? ""} ${text}`) && !PLATE.test(String(ctx.message ?? "")) ? asserted(clause, TARGET_FIGURE_SET) : null);
  // "Your protein is 90 g" may be what they ate: without the word target it repeats the number asked for.
  const is = said || EATEN.test(text) ? null : asserted(clause, TARGET_IS);
  const named = figuresSaid(text);
  const asked = [...named.protein, ...named.kcal].some((n) => String(ctx.message ?? "").replace(/,/g, "").includes(String(n)));
  if (!said && !(is && (!is[1] || clause.done || asked))) return null;
  let figures = figuresSaid(text);
  // "Your targets have been updated — 2,500 kcal and 160 g protein."
  if (!figures.kcal.length && !figures.protein.length && clause.after) figures = figuresSaid(clause.after);
  // "Your protein is up this week" is what they ate.
  if (!did && !figures.kcal.length && !figures.protein.length && !TARGET_VERB.test((said ?? is)?.[0] ?? ""))
    return null;
  if (!did && /\b(?:this|the\s+past|these)\s+(?:week|month|days|few)\b|\b(?:average|averaging|eaten|had|logged)\b/i.test(text)) return null;
  const state = ctx.state();
  if (!state) return null;
  const wrong = figures.protein.find((n) => !near(n, state.protein_g, 1.5));
  const off = wrong ?? figures.kcal.find((n) => !near(n, state.kcal, 10));
  const holds = wrong != null || (off == null && /\bprotein\b/i.test(text)) ? "protein" : off != null || /\b(?:calories?|k?cals?)\b/i.test(text) ? "kcal" : undefined;
  const claim = (so: boolean): ServerClaim => ({ kind: "target", text: clause.text, so, about: holds, figure: off });
  if (figures.kcal.length || figures.protein.length) {
    // "About 2,400" for 2,417 is the server's figure, spoken.
    const loose = /\b(?:about|around|roughly|approximately|close\s+to|near(?:ly)?|just\s+(?:over|under))\b|~|\d\s*(?:[-–—]|to)\s*\d/i.test(text);
    const so =
      figures.kcal.every((n) => near(n, state.kcal, loose ? n * 0.03 : 10)) &&
      figures.protein.every((n) => near(n, state.protein_g, loose ? 6 : 1.5));
    // Asked what it is, a figure we cannot match is an answer to look at, not a change that was claimed.
    if (!so && !did && /^\s*(?:what|how\s+(?:much|many)|where|which|remind|show|tell)\b/i.test(String(ctx.message ?? ""))) return null;
    return claim(so);
  }
  const landedHere = ctx.applied.some((e) => e.type === "set_nutrition_target" && ctx.landed(e));
  const rested = state.deficit_off && /\b(?:cut|deficit|maintenance)\b/i.test(text);
  const hidden = state.numbers_off && /\b(?:off|away|out|removed|cleared|stopped|number)/i.test(text);
  return claim(landedHere || state.target_changed || rested || hidden);
}

// ── the recovery week ────────────────────────────────────────────────────────
const RW_STRONG = String.raw`(?:recovery|deload)(?:ing)?\s+weeks?|deloads?`;
const RW_ANY = String.raw`(?:${RW_STRONG}|(?:easy|easier|rest|light|lighter|down)\s+week)`;
const RW_NAMED = new RegExp(String.raw`\b(?:${RW_STRONG})\b`, "i");
const RW_NOUN = new RegExp(String.raw`\b(?:${RW_ANY})\b`, "i");
const RW_ON = String.raw`scheduled|booked|set(?:\s+up)?|planned|added|put|locked\s+in|lined\s+up|arranged|started|made|built|slotted|pencill?ed|dropped\s+in|given\s+you|turned`;
const RW_MOVED = String.raw`pulled\s+forward|moved|pushed|shifted|brought|postponed|delayed|rescheduled|bumped|extended|shortened|cut\s+short`;
const RW_OFF = String.raw`cancell?ed|called\s+off|scrapped|dropped|removed|taken|took|ended|stopped|skipped|cleared|finished|wrapped|pulled(?!\s+forward)|lifted`;
const RW_ING = String.raw`scheduling|booking|setting|planning|adding|putting|locking|starting|moving|pushing|shifting|cancell?ing|calling\s+off|dropping|removing|ending|skipping`;
const RW_STATE_ON = new RegExp(
  String.raw`\bthere(?:['’]s|\s+is)\s+now\s+an?\s+(?:${RW_ANY})\b|\b(?:${RW_ANY})(?:(?:\s+is|['’]s)\s+(?:now\s+|all\s+|officially\s+)*(?:on\s+(?:the|your)\s+(?:calendar|plan|schedule|books)|in\s+(?:the|your)\s+(?:calendar|plan|schedule)|in\s+place|set|ready\s+for|coming\s+up|live|on\s+for)|\s+(?:now\s+)?(?:starts|begins|kicks\s+off|lands|sits|runs)\s+(?:on\s+|from\s+|in\s+|next\s+|this\s+|the\s+first\s+)*(?:${DAY}|today|tomorrow|week|the\s+\d))|^with\s+(?:a|your)\s+(?:${RW_ANY})\s+(?:beginning|starting|from)\b|\byou['’]re\s+now\s+(?:in|on)\s+(?:a|your)\s+(?:${RW_ANY})\b|\b(?:this|next)\s+week\s+(?:is|['’]s|becomes)\s+(?:now\s+|officially\s+)*(?:a|an|your)\s+(?:\w+\s+)?(?:${RW_ANY})\b`,
  "i"
);
const RW_STATE_OFF = new RegExp(
  String.raw`\b(?:${RW_ANY})(?:\s+(?:is|has)|['’]s)\s+(?:now\s+|all\s+|officially\s+)*(?:off\b(?!\s+to\b)|over\b|gone\b|out\b|no\s+longer)`,
  "i"
);
const RW_WAS_OFF = wasDone(RW_OFF);
const RW_WAS_MOVED = wasDone(RW_MOVED);
const RW_WAS_ON = wasDone(RW_ON);
const RW_LED_ON = new RegExp(String.raw`^(?:${RW_ANY})\s+(?:${RW_ON})\b`, "i");
const MAKES_WEEK: ReadonlySet<string> = new Set(["plan_restructure", "plan_update", "flag_training_structure"]);
const IT_THERE = /\b(?:it|that|this|one)\b/i;

function recoveryClaim(clause: Clause, ctx: ServerClaimContext, topic: ServerClaimKind | null): ServerClaim | null {
  const text = clause.body;
  const named = RW_NOUN.test(text);
  if (!named && /\b(?:notes?|timeline|log|record|memory)\b/i.test(text)) return null;
  if ((!named && !(topic === "recovery" && IT_THERE.test(text))) || HISTORY.test(text)) return null;
  if (/\b(?:runs?|running|mileage|km)\b/i.test(text) && !RW_NAMED.test(text)) return null;
  const strong = RW_NAMED.test(text) || !named;
  const did = (types: ReadonlySet<string>) => ctx.applied.some((e) => types.has(e.type) && ctx.landed(e));
  const claim = (so: boolean, off = false): ServerClaim => ({ kind: "recovery", text: clause.text, so, off });
  // The record is read only once the sentence turns out to claim something.
  const judge = (read: (state: ServerState, held: ServerState["recovery"]) => ServerClaim): ServerClaim | null => {
    const state = ctx.state();
    return state && read(state, state.recovery && state.recovery.state !== "drafted" ? state.recovery : null);
  };
  // The noun must be what the verb is about, not the day a set was dropped in.
  const offAct = acted(clause, RW_OFF, RW_ING, ctx.message);
  const offSaid = offAct && !/ing$/i.test(offAct[0]) ? offAct : null;
  const ingOff = offAct && /(?:cancell?|call|dropp|remov|end|skipp)ing/i.test(offAct[0]) ? offAct : null;
  const did_off = did(new Set(["revert_decision", "set_training_drive", ...MAKES_WEEK]));
  if (offSaid && /\b(?:taken|took|pulled|dropped|lifted)\b/i.test(offSaid[0]) && !/\b(?:off|out|away|the|your|that)\b/i.test(text.slice(offSaid.index + offSaid[0].length))) {
    /* "Dropped in a deload" puts one on */
  } else if (offSaid || ingOff) return judge((state, held) => claim(did_off || (state.recovery_changed && !held), true));
  const offNow = asserted(clause, RW_WAS_OFF) ?? asserted(clause, RW_STATE_OFF);
  if (offNow && (strong || clause.done)) return judge((_, held) => claim(did_off || !held, true));
  const moved = acted(clause, RW_MOVED, RW_ING, ctx.message) ?? asserted(clause, RW_WAS_MOVED);
  if (moved && !/^\s*(?:you|us)\b/i.test(text.slice(moved.index + moved[0].length)))
    return judge((state, held) => claim(did(MAKES_WEEK) || state.recovery_changed, !!held));
  const onAct = acted(clause, RW_ON, RW_ING, ctx.message);
  const onNow = asserted(clause, RW_WAS_ON) ?? (strong || clause.done ? asserted(clause, RW_STATE_ON) : null);
  if (!onAct && !onNow && !RW_LED_ON.test(text)) return null;
  if (did(MAKES_WEEK)) return claim(true);
  return judge((state, held) => claim(held != null || (!onAct && state.deload_ahead)));
}

// ── the days things fall on ──────────────────────────────────────────────────
const SESSION_THING = String.raw`(?:(?:long|easy|tempo|interval|quality|threshold|recovery|morning|evening|midweek|key|short)\s+)*(?:runs?|intervals|tempo|strides|ride|leg\s+(?:day|session)|legs|lower(?:\s+body)?|upper(?:\s+body)?|pull|push|full[- ]body|sessions?|workouts?|lift(?:ing)?|strength|rest\s+day|squats?|deadlifts?|bench(?:\s+press)?)(?:\s+(?:day|session|workout|one))?`;
const MOVE_SUBJECT = String.raw`(?:(?:your|the|that|this\s+week['’]s|(?:${DAY}|tomorrow|today)['’]s)\s+)?(?:(?:${DAY}|tomorrow|today)['’]?s?\s+)?${SESSION_THING}|it`;
const MOVE_VERB = String.raw`moved|shifted|pushed(?:\s+back)?|bumped|rescheduled|brought\s+forward|pulled\s+forward|switched|slid|swapped|changed|slotted|flipped|traded|placed|set|locked\s+in`;
const TO_DAY = String.raw`(?:\s+(?:over|up|back|out|forward))?\s+(?:to|for|until|onto|on|in\s+on)\s+(?:(?:this|next)\s+)?(${DAY}|tomorrow|today|tonight)`;
const MOVED_TO = new RegExp(
  String.raw`^(?:so\s+)?(${MOVE_SUBJECT})(?:\s+(?:has|have|is|are|got|gets)|['’]s|['’]ve)?\s+(?:now\s+|just\s+|already\s+|been\s+|both\s+)*(?:${MOVE_VERB})\b[^.!?\n]{0,30}?${TO_DAY}\b`,
  "i"
);
const NOW_ON = new RegExp(
  String.raw`^(?:so\s+)?(${MOVE_SUBJECT})(?:(?:\s+(?:is|are)|['’]s)\s+(?:now\s+)?(?:on\s+|(?:happening|sitting|down\s+for)\s+(?:on\s+)?)?|\s+(?:now\s+)?(?:lands|falls|sits|lives|shares|happens|goes|takes\s+place)\s+(?:on\s+)?)(?:(?:this|next)\s+)?(${DAY}|tomorrow)\b`,
  "i"
);
const RUNNING_ON = new RegExp(
  String.raw`\byou['’]re\s+(?:now\s+)?(running|lifting|squatting|training|doing\s+[\w ]{3,20}?)\s+(?:on\s+)?(${DAY}|tomorrow)\s+(?:instead|now|from\s+(?:now|here))`,
  "i"
);
const DAYS_SWAPPED = new RegExp(
  String.raw`^(?:so\s+)?(?:(?:your|the)\s+)?(?:${DAY}|${SESSION_THING})\s+and\s+(?:(?:your|the)\s+)?(?:${DAY}|${SESSION_THING})\s+(?:are|have\s+been|have)\s+(?:now\s+|both\s+|been\s+)*(?:swapped|switched|flipped|traded)\b`,
  "i"
);
const OFF_CALENDAR = new RegExp(
  String.raw`^(?:so\s+)?(?:(?:your|the)\s+)?(${DAY}|tomorrow|today)['’]s\s+(${SESSION_THING})\s+(?:is|has\s+been)\s+(?:now\s+)?(?:off\b|gone\b|cancell?ed\b|removed\b|dropped\b|skipped\b|taken\s+off\b|out\b)`,
  "i"
);
const I_MOVED = /\b(?:moved|shifted|pushed|bumped|rescheduled|switched|swapped|flipped|traded)\b[^.!?\n]{0,40}\b(?:sessions?|days?|runs?|workouts?|it|that|them)\b/i;
const RUN_WRITES: ReadonlySet<string> = new Set(["set_run", "set_endurance_schedule"]);
const RUN_WORDS = /\b(?:runs?|running|intervals|tempo|strides|ride)\b/i;
const MOVES_WEEK: ReadonlySet<string> = new Set([
  "plan_restructure",
  "plan_update",
  "set_strength_schedule",
  "set_endurance_schedule",
  "move_training",
  "plan_activity",
  "change_planned_activity",
  "cancel_planned_activity",
  "trade_rest_day",
  "set_run",
  "revert_decision",
]);

function holdsOn(week: DatedWeek, dow: number, thing: string): boolean | null {
  const said = thing.toLowerCase();
  const days = week.days.filter((d) => dowOf(d.date) === dow);
  if (!days.length) return null;
  const has = (d: DatedWeekDay): boolean => {
    if (/\brest\b/.test(said)) return !d.lift && !d.run;
    if (/\b(?:run|runs|running|intervals|tempo|strides)\b/.test(said)) return !!d.run && (!/\blong\b/.test(said) || /long/i.test(d.run.kind));
    if (/\bride\b/.test(said)) return false;
    if (!d.lift) return /^(?:it|the session|your session|sessions?)$/.test(said) ? !!d.run : false;
    const name = d.lift.name.toLowerCase();
    if (/\b(?:legs?|lower|squat\w*|deadlift\w*)\b/.test(said)) return d.lift.heavy_lower === true || /\b(?:legs?|lower|full)\b/.test(name);
    const word = /\b(?:upper|pull|push|full)\b/.exec(said)?.[0];
    return word ? name.includes(word) || (word !== "full" && /\b(?:upper|full)\b/.test(name)) : true;
  };
  return days.some(has);
}

function moveClaim(clause: Clause, ctx: ServerClaimContext): ServerClaim | null {
  const text = clause.body;
  if (HISTORY.test(text)) return null;
  const claim = (so: boolean): ServerClaim => ({ kind: "move", text: clause.text, so });
  const byWrite = (): ServerClaim => ({ ...claim(true), by_write: true });
  // A run write moves runs, never a lift.
  const landedMove = (thing = "") =>
    ctx.applied.some((e) => MOVES_WEEK.has(e.type) && ctx.landed(e) && (!RUN_WRITES.has(e.type) || !thing || RUN_WORDS.test(thing) || thing === "it"));
  // Today's own session was built this turn: a move of today's work is that.
  if (/\btoday\b|\btoday['’]s\b/i.test(text) && ctx.applied.some((e) => e.type === "today_session" && ctx.landed(e))) return null;
  const judge = (thing: string, day: string): ServerClaim | null => {
    if (landedMove(thing.toLowerCase())) return byWrite();
    const dow = dowSaid(day, ctx.today);
    const week = dow == null ? null : ctx.week();
    if (!week || dow == null) return null;
    const holds = holdsOn(week, dow, thing);
    return holds == null ? null : claim(holds);
  };
  const to = asserted(clause, MOVED_TO);
  if (to) return judge(to[1], to[2]);
  const on = asserted(clause, NOW_ON);
  // A plain "Lower is on Friday" is the week being read out: groundSchedule holds that to the plan.
  if (on && (clause.done || /\bnow\b|\bfrom\s+(?:this|next|now|here)\b|\bthis\s+week\b|\binstead\b/i.test(`${clause.before} ${text}`))) return judge(on[1], on[2]);
  const run = asserted(clause, RUNNING_ON);
  if (run) return judge(run[1], run[2]);
  if (asserted(clause, DAYS_SWAPPED)) return landedMove() ? byWrite() : claim(false);
  const off = asserted(clause, OFF_CALENDAR);
  if (off && !(dowSaid(off[1], ctx.today) === dowOf(ctx.today))) {
    const held = judge(off[2], off[1]);
    return held && !held.by_write ? claim(!held.so) : held;
  }
  const did = acted(clause, "moved|shifted|pushed|bumped|rescheduled|switched|swapped|flipped|traded", "moving|shifting|pushing|switching|swapping", ctx.message);
  if (did && /^i\b/i.test(did[0].trim()) && I_MOVED.test(text)) {
    const day = new RegExp(TO_DAY, "i").exec(text)?.[1];
    const thing = new RegExp(String.raw`\b${SESSION_THING}\b`, "i").exec(text.slice(did.index + did[0].length))?.[0];
    if (day && thing) return judge(thing, day);
    return landedMove() ? byWrite() : claim(false);
  }
  return null;
}

// ── the lifts in the plan ────────────────────────────────────────────────────
const LIFT = String.raw`([a-z][\w'’-]*(?:\s+[a-z][\w'’-]*){0,3}?)`;
const DET = String.raw`(?:(?:the|your|some|those|all|a\s+few|a|an|in|out)\s+)*`;
const FROM_PLAN = String.raw`(?:of|from|off)\s+(?:your|the)\s+(?:plan|program(?:me)?|week|split|routine|rotation|leg\s+day|(?:push|pull|upper|lower)\s+day)`;
const IN_PLAN = String.raw`(?:in|on|to|into)\s+(?:your|the)\s+(?:plan|program(?:me)?|week|split|routine|rotation|leg\s+day|(?:push|pull|upper|lower)\s+day)`;
const END = String.raw`(?=\s*(?:$|[.!,;:)*]|\b(?:from|as\s+of|for\s+(?:now|good|you)|now|starting|on\s+${DAY}|on\s+(?:your|leg|push|pull)|instead|until|completely|entirely|and)\b))`;
const LIFT_IN = new RegExp(
  String.raw`^${DET}${LIFT}(?:\s+(?:is|are|was|were|has\s+been|have\s+been|have\s+both\s+been)|['’]s(?:\s+been)?)\s+(?:now\s+|back\s+|officially\s+)*(?:in${END}|(?:added|included|slotted\s+in|worked\s+in|locked\s+in|programmed)\b|${IN_PLAN}\s+(?:now|from|starting)\b|part\s+of\s+your\s+(?:plan|program(?:me)?|week)\s+(?:now|as\s+of|from|starting)\b|part\s+of\s+your\s+(?:[\w'’-]+\s+){1,2}(?:session|day|workout)\b|(?:the|your)\s+(?:first|second|third|last|final|opening|closing)\s+(?:exercise|lift|movement)\b)`,
  "i"
);
const LIFT_OUT = new RegExp(
  String.raw`^${DET}${LIFT}(?:\s+(?:is|are|was|were|has\s+been|have\s+been|have\s+both\s+been)|['’]s(?:\s+been)?)\s+(?:now\s+|officially\s+|both\s+|all\s+)*(?:(?:out|gone|off)(?:${END}|\s+(?:of\s+)?(?:your|the)\s+(?:plan|program(?:me)?|week|split|routine|rotation)\b|\s+${FROM_PLAN})|history\b|(?:removed|dropped|taken\s+out|cut|deleted|pulled)\b|(?:swapped|switched|replaced|traded)(?:\s+out)?\s+(?:for|with|by)\b)`,
  "i"
);
/** "Your pull day now includes band pull-aparts". */
const DAY_NOW_HAS =
  /^(?:your|the)\s+(?:[\w'’-]+\s+){0,2}?(?:day|session|plan|week|program(?:me)?)\s+now\s+(?:includes?|has|have|features?|starts\s+with|opens\s+with|ends\s+with|finishes\s+with)\b/i;
/** "Pull-ups added to Friday", "Lunges dropped from Wednesday". */
const LIFT_VERBED = new RegExp(
  String.raw`^(?![^.!?]*\b(?:is|are|was|were|been|i|i['’]ve|you|you['’]ve)\b)${DET}${LIFT}\s+(added|slotted\s+in|removed|dropped|taken\s+out|swapped\s+out)\b(?:\s*$|\s+(?:to|from|on|for|starting)\b)`,
  "i"
);
/** "Swap made: Split Squat in, Walking Lunge out." */
const LIFT_BARE = new RegExp(String.raw`^(?![^.!?]*\b(?:is|are|was|were|been|stays?|goes|comes|your|my)\b)${DET}${LIFT}\s+(in|out)[.!]*$`, "i");
const LIFT_THERE_NOW = new RegExp(
  String.raw`^there(?:['’]s|\s+(?:is|are))\s+(?:now\s+)${DET}${LIFT}\s+(?:in|on)\s+(?:your|the)\b`,
  "i"
);
const LIFT_NO_MORE = new RegExp(
  String.raw`^${DET}${LIFT}\s+(?:won['’]t|will\s+not|no\s+longer)\s+(?:show(?:s)?\s+up|appears?|come\s+up|be\s+(?:in|on)\s+your)\b`,
  "i"
);
const LIFT_REPLACES = new RegExp(
  String.raw`^${DET}${LIFT}\s+(?:now\s+)?(?:replaces?|(?:has|have)\s+(?:now\s+)?replaced|takes?\s+(?:the\s+)?(?:place|spot|slot)\s+of|steps?\s+in\s+for)\s+${DET}${LIFT}${END}`,
  "i"
);
const PUT_IN = "added|put|included|slotted|worked|programmed|brought|given\\s+you|gave\\s+you|mixed|threw|thrown|swapped|switched|replaced|traded";
const TOOK_OUT = "removed|dropped|taken|took|cut|deleted|pulled|scrapped|swapped|switched|replaced|traded";
const NOT_PLAN_TALK = /\b(?:log(?:ged)?|notes?|record|weight|reps?|sets?|kg|lbs?|rir|rest\s+time|seconds?)\b/i;
const CHANGES_LIFTS: ReadonlySet<string> = new Set([
  "plan_update",
  "plan_restructure",
  "set_equipment",
  "flag_training_structure",
  "revert_decision",
  "set_movement_considerations",
  "today_session",
  "report_training_symptom",
  "set_training_drive",
]);

const LEADING_DET = new RegExp(`^${DET}`, "i");
const SIZE = /^(?:(?:heavy|heavier|light|hard|any|more|extra|both)\s+)+/i;
const isLift = (name: string): boolean =>
  !/^(?:it|that|this|they|these|those|everything|pull|push|legs?|lower|upper|core|we|you)$/i.test(name.trim()) &&
  !namesConcreteFood(name) &&
  (classifyMuscleGroup(name) != null || /\brows?$/i.test(name.trim()));

const keyWords = (name: string): string[] => normalizedExerciseKey(name).split(/[^a-z0-9]+/).filter(Boolean);
/** Is one of these the lift named, or a more exact name of it ("lunges" → Walking Lunge)? */
export function namesOneOf(said: string, names: readonly string[]): boolean {
  const own = keyWords(said);
  if (!own.length) return false;
  return names.some((name) => {
    const held = new Set(keyWords(name));
    return own.every((w) => held.has(w)) || (held.size > 1 && [...held].every((w) => own.includes(w)));
  });
}

function exerciseClaim(clause: Clause, ctx: ServerClaimContext): ServerClaim | null {
  const text = clause.body;
  if (HISTORY.test(text.replace(/\b(?:was|were)\b/gi, "")) || NOT_PLAN_TALK.test(text)) return null;
  // Today's card is composed fresh and may leave a lift out by itself.
  if (/\b(?:today(?:['’]s)?|tonight)\b/i.test(text.replace(/\b(?:starting|from|as\s+of)\s+today\b/gi, ""))) return null;
  const judge = (said: string, wanted: "in" | "out"): ServerClaim | null => {
    const name = said.replace(SIZE, "");
    if (!isLift(name)) return null;
    const claim = (so: boolean): ServerClaim => ({ kind: "exercise", text: clause.text, so });
    if (ctx.applied.some((e) => CHANGES_LIFTS.has(e.type) && ctx.landed(e))) return { ...claim(true), by_write: true };
    const state = ctx.state();
    if (!state) return null;
    if (wanted === "in") return claim(namesOneOf(name, state.plan) || namesOneOf(name, state.rungs_asked));
    return claim(!namesOneOf(name, state.plan));
  };
  const bare = asserted(clause, LIFT_BARE);
  if (bare && (clause.done || /\b(?:in|out)\b\s*[.!,;]?$/i.test((clause.before.trim() || clause.after.trim()).replace(/[.!]+$/, "")))) return judge(bare[1], bare[2].toLowerCase() === "in" ? "in" : "out");
  const verbed = asserted(clause, LIFT_VERBED);
  if (verbed) return judge(verbed[1], /^(?:added|slotted)/i.test(verbed[2]) ? "in" : "out");
  const into = asserted(clause, LIFT_IN) ?? asserted(clause, LIFT_THERE_NOW) ?? asserted(clause, LIFT_REPLACES);
  if (into) return judge(into[1], "in");
  const out = asserted(clause, LIFT_OUT) ?? asserted(clause, LIFT_NO_MORE);
  if (out) return judge(out[1], "out");
  const object = (m: RegExpExecArray): string | null => {
    const rest = text.slice(m.index + m[0].length).trim().replace(new RegExp(`^${DET}`, "i"), "");
    const words = rest.split(/\s+/).slice(0, 4);
    for (let n = words.length; n > 0; n--) {
      const name = words.slice(0, n).join(" ").replace(/[.,!;:*]+$/, "");
      if (!/\b(?:from|to|at|on|out|off|for|after|with|before|instead|and|into|in)\b/i.test(name) && isLift(name)) return name;
    }
    return null;
  };
  const has = asserted(clause, DAY_NOW_HAS);
  if (has) {
    const name = object(has);
    return name ? judge(name, "in") : null;
  }
  // "I've swapped bench for incline": done when the one is in the plan and the other is not.
  const swapped = acted(clause, "swapped|switched|replaced|traded", "swapping|switching|replacing|trading", ctx.message);
  const pair = swapped && /^(?:\s+out)?\s+(.{3,40}?)\s+(?:for|with|to)\s+(.{3,40}?)(?=\s+(?:in|on|from|starting|so|and|for|until)\b|[.,!;:]|$)/i.exec(text.slice(swapped.index + swapped[0].length));
  if (pair && isLift(pair[1].replace(LEADING_DET, ""))) {
    const lift = (raw: string) => raw.replace(LEADING_DET, "").replace(SIZE, "");
    const out = judge(lift(pair[1]), "out");
    if (!out || out.by_write || !out.so) return out;
    const state = ctx.state();
    return state && { ...out, so: namesOneOf(lift(pair[2]), state.plan) || namesOneOf(lift(pair[2]), state.rungs_asked) };
  }
  const swap = /\b(?:swapped|switched|replaced|traded)\b/i;
  const took = acted(clause, TOOK_OUT, "removing|dropping|taking|cutting|swapping|replacing", ctx.message);
  const taken = took ? object(took) : null;
  if (took && taken) {
    const rest = text.slice(took.index);
    const whole = swap.test(took[0]) || /\b(?:for\s+you|out|off|from|removed|scrapped|deleted)\b/i.test(rest) || /^i\b/i.test(took[0].trim());
    if (whole) return judge(taken, "out");
  }
  const put = acted(clause, PUT_IN, "adding|putting|including|slotting|bringing", ctx.message);
  const added = put && !swap.test(put[0]) ? object(put) : null;
  return added ? judge(added, "in") : null;
}

// ── a food said to be off the log ────────────────────────────────────────────
const FOOD_GONE = new RegExp(
  String.raw`^(?:(?:the|your|that|this|those|both|her|his|their)\s+)?([\w'’ -]{1,40}?)(?:\s+(?:is|are|was|were|has\s+been|have\s+been|have\s+both\s+been)|['’]s(?:\s+been)?)\s+(?:now\s+|both\s+|all\s+)*(?:been\s+)?(?:off|gone\s+from|out\s+of|deleted|removed|erased|wiped|cleared|taken\s+(?:off|out\s+of))\b(?:\s+(?:from|off))?[^.!?\n]{0,25}\b(?:log|diary|today(?:['’]s)?|your\s+day|record|entries)\b`,
  "i"
);
const FOOD_NOT_COUNTED =
  /^((?:the|your|that|this)\s+[\w'’ -]{1,40}?|it|that)(?:\s+(?:is|are)|['’]s)\s+(?:no\s+longer\s+(?:counted|counting|(?:on|in)\s+(?:your|the|today['’]s)\s+(?:food\s+)?(?:log|diary))|not\s+counted\s+any\s*more)/i;
const FOOD_HISTORY = /^(?:the\s+|your\s+)?([\w'’ -]{1,30}?)\s+(?:is|are)\s+history\b/i;
const LOG_EMPTY =
  /^(?:your|the|today['’]s)\s+(?:food\s+)?(?:log|diary)(?:\s+for\s+today)?(?:\s+is|['’]s)\s+(?:now\s+|all\s+)*(?:empty|clear|cleared|blank|wiped)\b/i;
const FOOD_BARE = /^(?:the\s+|your\s+)?([\w'’ -]{1,30}?)(?:\s+(?:is|are)|['’]s)\s+(?:now\s+)?(?:off|gone|out|removed|deleted)[.!]*$/i;
const LOG_ROW = /\b(?:entry|entries|meal|breakfast|lunch|dinner|snack|it|that|one|duplicate|row)\b/i;

function foodGoneClaim(clause: Clause, ctx: ServerClaimContext): ServerClaim | null {
  if (HISTORY.test(clause.body)) return null;
  const claim = (so: boolean): ServerClaim => ({ kind: "food_gone", text: clause.text, so });
  if (asserted(clause, LOG_EMPTY)) {
    const any = ctx.logHolds("");
    return any == null ? null : claim(!any);
  }
  const m = asserted(clause, FOOD_GONE) ?? asserted(clause, FOOD_NOT_COUNTED) ?? asserted(clause, FOOD_HISTORY) ??
    (/\b(?:log|remove|delete|take|off)\b/i.test(String(ctx.message ?? "")) ? asserted(clause, FOOD_BARE) : null);
  if (!m || !(namesConcreteFood(m[1]) || LOG_ROW.test(m[0]))) return null;
  if (ctx.applied.some((e) => /^(?:update_food_note|revert_decision|log_food)$/.test(e.type) && ctx.landed(e))) return claim(true);
  if (!concreteFoodWords(m[1]).length) return claim(false);
  const holds = ctx.logHolds(m[1]);
  return holds == null ? null : claim(!holds);
}

// ── their record, and a limit held for their health ──────────────────────────
const RECORD_CHANGED = /^i(?:['’]ve|\s+have)?\s+(?:now\s+|just\s+|also\s+)*(?:updated|changed|adjusted|edited|corrected|amended|fixed)\s+(?:your|the)\s+(?:\w+\s+)?(?:record|profile|file|details|notes?)\b/i;
const LIMIT_LIFTED =
  /\b(?:kidney|protein|clinician['’]?s?|doctor['’]?s?|dietitian['’]?s?)\s+(?:protein\s+)?(?:limit|cap|ceiling|number|restriction)(?:\s+(?:is|has\s+been)|['’]s)\s+(?:now\s+)?(?:lifted|off|gone|removed|cleared|dropped)\b|\bi(?:['’]ve|\s+have)?\s+(?:lifted|removed|cleared|dropped)\s+(?:your|the)\s+(?:kidney|protein|doctor['’]?s?|clinician['’]?s?)\s+(?:protein\s+)?(?:limit|cap|ceiling|restriction)\b/i;

// Matters for their safety: an allergy said to be kept is on file, or it is not true.
const ALLERGY_KEPT =
  /^(?:i(?:['’]ve|\s+have)?\s+(?:now\s+|just\s+|also\s+)*)?(?:added|saved|noted|recorded|logged|put(?:\s+down)?|marked)\s+(?:(?:your|a|an|the|that)\s+)?((?:[\w'’-]+\s+){0,3}?)(?:allerg(?:y|ies))\b(?:\s+to\s+([\w'’ -]{2,30}))?/i;

function allergyClaim(clause: Clause, ctx: ServerClaimContext): ServerClaim | null {
  const m = ALLERGY_KEPT.test(clause.body) && !HISTORY.test(clause.body) ? asserted(clause, ALLERGY_KEPT) : null;
  if (!m || !ctx.allergies) return null;
  const claim = (so: boolean): ServerClaim => ({ kind: "allergy", text: clause.text, so });
  if (ctx.applied.some((e) => ctx.landed(e) && ALLERGY_WRITES.has(e.type))) return claim(true);
  const words = `${m[1]} ${m[2] ?? ""}`.toLowerCase().match(/[a-z]{3,}/g)?.filter((w) => !/^(?:food|new|and|the|your)$/.test(w)) ?? [];
  const held = String(ctx.allergies() ?? "").toLowerCase();
  if (words.length ? words.some((w) => held.includes(w.replace(/s$/, ""))) : held.trim()) return claim(true);
  return ctx.state()?.server_heard ? claim(true) : claim(false);
}
const ALLERGY_WRITES: ReadonlySet<string> = new Set(["set_profile", "flag_food_care", "add_memory", "update_memory", "add_context_event", "log_health"]);

// ── the meal plan ────────────────────────────────────────────────────────────
const MEAL_PLAN_MADE =
  /^i(?:['’]ve|\s+have)?\s+(?:now\s+|just\s+|also\s+)*(?:rebuilt|redone|rewritten|rewrote|reworked|redrawn|remade|updated|changed|adjusted|built|swapped)\s+(?:your|the)\s+(?:whole\s+|weekly\s+)?(?:meal\s+plan|menu)\b/i;

/** Keeping a fact about their food is not a new meal plan. */
function mealPlanClaim(clause: Clause, ctx: ServerClaimContext): ServerClaim | null {
  if (!MEAL_PLAN_MADE.test(clause.body) || HISTORY.test(clause.body) || !asserted(clause, MEAL_PLAN_MADE)) return null;
  const so = [...ctx.applied, ...(ctx.earlier ?? [])].some((e) => ctx.landed(e) && !ONLY_ADDS.test(e.type) && e.type !== "flag_food_care");
  return { kind: "meal_plan", text: clause.text, so };
}

function careClaim(clause: Clause, ctx: ServerClaimContext): ServerClaim | null {
  if (HISTORY.test(clause.body)) return null;
  const claim = (so: boolean): ServerClaim => ({ kind: "care", text: clause.text, so });
  const lifted = asserted(clause, LIMIT_LIFTED);
  if (!lifted && !asserted(clause, RECORD_CHANGED)) return null;
  const state = ctx.state();
  if (!state) return null;
  const heard = state.server_heard === true || state.target_changed;
  if (lifted) return claim(heard && !state.protein_limited);
  return claim(heard || ctx.applied.some((e) => ctx.landed(e)));
}

// ── how heavy their weights go ───────────────────────────────────────────────
const AT_MOST = String.raw`(?:at(?: or (?:under|below))?|under|below|to|within|past|over|above|beyond|than)\s+(?:the\s+|your\s+|that\s+)?(\d{1,3}(?:\.\d+)?)\s*(kgs?|kilos?|lbs?|pounds?)?\b`;
const LOADS_CAPPED = new RegExp(
  [
    String.raw`\b(?:i|we)(?:['’]ll|['’]ve|['’]m|\s+will|\s+have|\s+am)?\s+(?:now\s+|also\s+|always\s+|just\s+)*(?:cap|capped|capping|keep|kept|keeping|hold|held|holding|limit|limited|limiting)\b(?!\s+(?:in\s+mind|protein|calories))[^.\d]{0,60}?\b${AT_MOST}`,
    String.raw`\b(?:loads?|weights?|dumbbells?|kettlebells?|barbell|lifts?|everything|plan|sessions?)\b[^.\d]{0,40}\b(?:capped|(?:stays?|kept|held)|(?:won['’]t|will not|will never) (?:go|exceed))\b[^.\d]{0,20}?\b${AT_MOST}`,
    String.raw`\b(?:nothing|no (?:loads?|weights?|lifts?))\b[^.\d]{0,40}\b(?:past|over|above|beyond|heavier than)\s+(\d{1,3}(?:\.\d+)?)\s*(kgs?|kilos?|lbs?|pounds?)?\b`,
    // "Everything now tops out at 25 lb". "Your dumbbells top out at 25 lb" only says what they said.
    String.raw`\b(?:everything|(?:your|all)\s+(?:loads?|lifts?|plan|sessions?))\s+(?:now\s+)?(?:tops?|max(?:es)?)\s+out\s+${AT_MOST}`,
  ].join("|"),
  "i"
);
/** "I'll work with that as your dumbbell ceiling": the same, with no number. */
const TAKEN_AS_TOP =
  /\b(?:i|we)(?:['’]ll|['’]ve|['’]m|\s+will|\s+have|\s+am)\s+(?:now\s+|just\s+)*(?:noting|saving|setting|using|treating|taking|keeping|work with|work to|use|used|treat|treated|take|taken|set|keep|kept|hold|save|saved|note|noted)\b[^.\d]{0,40}(?:\d[\d.]*\s*(?:kg|lb)s?\s+)?\bas\s+(?:your|the|a)\s+(?:hard\s+|new\s+)?(?:(?:dumbbells?|kettlebells?|barbell|weights?|loads?)\s+)?(?:ceiling|limit|max(?:imum)?|cap|top|heaviest)\b/i;
/** "I'll keep loads under that": the number is the one just said. */
const UNDER_THAT =
  /\b(?:i|we)(?:['’]ll|['’]ve|['’]m|\s+will|\s+have|\s+am)\s+(?:now\s+|also\s+|just\s+)*(?:cap|capped|capping|keep|kept|keeping|hold|held|holding|limit|limited|limiting)\s+(?:all\s+)?(?:your\s+|the\s+)?(?:dumbbell\s+|kettlebell\s+|barbell\s+)?(?:loads?|weights?|lifts?|work|everything)\s+(?:at(?:\s+or\s+(?:under|below))?|under|below|within|to)\s+that\b/i;
const COND = /\b(?:if|unless|once|when|would|could|might|may|should|can|want|let me|last|yesterday|was|were|today|tonight|this (?:session|week)|for now|kcal|calories|protein|reps?|rir|rpe)\b/i;

/** "I'll cap your loads at 25 lb", said to somebody naming what they have, when no such limit is kept. */
function loadLimitClaim(clause: Clause, ctx: ServerClaimContext): ServerClaim | null {
  const m = LOADS_CAPPED.exec(clause.body);
  const top = !m && (TAKEN_AS_TOP.test(clause.body) || UNDER_THAT.test(clause.body));
  if ((!m && !top) || COND.test(clause.body) || COND.test(clause.before)) return null;
  const message = String(ctx.message ?? "");
  const unit = safe(() => athleteUnits().weight, "lb" as const);
  // Only a statement about their weights: a cap for a sore shoulder is the plan's own business.
  if (!ctx.applied.some((e) => e.type === "set_equipment") && !weightWorthAsking(message, unit)) return null;
  if (ctx.applied.some((e) => e.type === "plan_update" && ctx.landed(e))) return null;
  const limits = ctx.state()?.load_limits;
  if (!limits) return null;
  if (!m) return { kind: "load_limit", text: clause.text, so: limits.length > 0 };
  const at = [1, 3, 5, 7].find((i) => m[i]);
  if (!at) return null;
  const said = Number(m[at]) * ((m[at + 1]?.toLowerCase().startsWith("k") ?? unit === "kg") ? LB_PER_KG : 1);
  return { kind: "load_limit", text: clause.text, so: limits.some((max) => max <= said + 1) };
}

// ── "Removed." ───────────────────────────────────────────────────────────────
// A sentence that is only the verb. It names nothing, so it is false only when the turn moved
// nothing at all, and what it was about is read off their message.
const BARE_DONE =
  /^(?:all\s+)?(?:removed|moved|swapped|switched|cancell?ed|scheduled|rescheduled|updated|changed|dropped|added|deleted|adjusted|shifted|fixed|gone)(?:\s+(?:it|that|them))?(?:\s+for\s+you)?[.!]*$/i;
function bareClaim(clause: Clause, ctx: ServerClaimContext): ServerClaim | null {
  if (!asserted(clause, BARE_DONE) || clause.before.trim()) return null;
  const message = String(ctx.message ?? "");
  const verb = clause.body.toLowerCase().replace(/^all\s+/, "").match(/[a-z]+/)?.[0] ?? "";
  if (new RegExp(`\\b${verb}\\b`, "i").test(message) || !message.trim() || /^(?:yes|yep|ok(?:ay)?|sure)\b/i.test(message)) return null;
  if (ctx.applied.some((e) => ctx.landed(e))) return null;
  const state = ctx.state();
  if (!state || state.target_changed || state.recovery_changed || state.rungs_asked.length || state.server_heard) return null;
  const kind: ServerClaimKind = RW_NOUN.test(message)
    ? "recovery"
    : TARGET_TALK.test(message)
      ? "target"
      : namesConcreteFood(message) || /\b(?:log(?:ged)?|breakfast|lunch|dinner|snack)\b/i.test(message)
        ? "food_gone"
        : "move";
  return { kind, text: clause.text, so: false, off: state.recovery != null };
}

// ── the read ─────────────────────────────────────────────────────────────────
export interface ServerClaimRead {
  claims: ServerClaim[];
  /** What the sentence was about, for the "I've scheduled it" that follows. */
  topic: ServerClaimKind | null;
  /** The clauses to keep when one is false: those said before it that carry something. */
  clauses: string[];
}

export function readServerClaims(
  unit: string,
  ctx: ServerClaimContext,
  before: ServerClaimKind | null = null
): ServerClaimRead {
  const topic = before ?? (RW_NOUN.test(String(ctx.message ?? "")) ? "recovery" : null);
  const text = unit.trim();
  const none: ServerClaimRead = { claims: [], topic: RW_NOUN.test(text) ? "recovery" : null, clauses: [] };
  if (!text || /\?\s*["'”)*]*\s*$/.test(text)) return none;
  const clauses = clausesOf(text).map((clause) => ({ ...clause, body: withoutOwnBusiness(clause.body) }));
  const claims: ServerClaim[] = [];
  for (const clause of clauses) {
    const found =
      careClaim(clause, ctx) ??
      allergyClaim(clause, ctx) ??
      foodGoneClaim(clause, ctx) ??
      recoveryClaim(clause, ctx, topic) ??
      undoClaim(clause, ctx) ??
      targetClaim(clause, ctx) ??
      moveClaim(clause, ctx) ??
      exerciseClaim(clause, ctx) ??
      mealPlanClaim(clause, ctx) ??
      loadLimitClaim(clause, ctx) ??
      bareClaim(clause, ctx);
    if (found) claims.push(found);
  }
  return { ...none, claims, clauses: clauses.map((c) => c.text) };
}
