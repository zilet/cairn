// Grounded replies — the last word on a chat turn's prose before it is stored.
//
// The reconcilers in chat-reconcile.ts each police ONE write family (a plan_update, a
// run, a goal the gate dropped, a structure hand-off, a revert, the running total
// after a food log). What slipped between them, read off four months of real replies,
// was the CLAIM nobody owned: "I've decoupled that easy run and moved it over to your
// Pull day", "Added it to today as a lighter Push session", "putting this on your
// timeline — Rome, then Belgrade", "Got it — 154 lb, no rush" — each over a turn that
// applied nothing at all. The athlete walked away believing a change that never
// happened; the next turn had to retract it.
//
// So this module reads the model's own sentences once, after every action has been
// applied and every reconciler has spoken, and holds each state-change CLAIM to the
// server's record of what landed:
//   - a claim with a matching applied action stays, untouched;
//   - a claim with none is replaced by a calm, honest sentence (a rotating variant set,
//     never one literal) saying it has not happened yet and offering to do it;
//   - a suggestion, an offer, a question or a future "I'll" is never judged at all;
//   - a sentence the server itself wrote (a receipt) is never judged — only sentences
//     present in the model's original reply are.
// It never invents an action: an honest sentence is the whole remedy.
//
// The same pass is the backstop for a stated day figure on a turn that logged no food
// (reconcileChatIntakeReply owns the turns that did): "you're at roughly 1,090 kcal so
// far" over a day that stands at 596 drops the sentence and appends the server's own.
//
// The same pass holds a reply's SCHEDULE to the server's week: a line that pairs a
// weekday with a session ("Tuesday: Strength — Lower") is read against the dated week
// (dated-week.ts — the Plan strip's own week), and a clear contradiction gets one calm
// correction naming what the plan actually has that day. The chat agent once guessed
// weekdays off the plan's day_numbers and told the athlete Lower was Tuesday when the
// week had it on Friday (2026-10-19).
import { expandExerciseAbbreviations } from "./repo/exercise-canon.js";
import { readStrengthGoalClaim, withoutStrengthGoalClaim } from "./chatStrengthGoal.js";
import {
  ACTIVITY_NOT_LOGGED_VARIANTS,
  GOAL_NOT_SAVED_VARIANTS,
  GOAL_UNCHANGED_LINE,
  PLAN_LIFTING_UNCHANGED_RUN_SAVED_VARIANTS,
  PLAN_NO_CHANGE_APPENDED_VARIANTS,
  SESSION_FINISHED_VARIANTS,
  STRENGTH_OBJECTIVE_NOT_SAVED_VARIANTS,
  TODAY_SESSION_NOT_SET_VARIANTS,
} from "./chat-reconcile.js";
import {
  chatMessageWantsCurrentResearch,
  classifyChatRoute,
  concreteFoodWords,
  hasFoodEvidence,
  namesConcreteFood,
  namesOtherDay,
  namesOtherPerson,
  negatesToday,
} from "./chatRouting.js";
import {
  foodNumbersGuarded,
  foodNumbersGuardedNow,
  readServerClaims,
  readServerState,
  type ServerClaim,
  type ServerClaimContext,
  type ServerClaimKind,
  type ServerMark,
  type ServerState,
  withoutOwnBusiness,
} from "./chatServerClaims.js";
import { datedWeek, type DatedWeek, type DatedWeekDay } from "./domain/training/dated-week.js";
import { foodRowsFromWords } from "./foodCapture.js";
import { addDaysISO, mondayOf } from "./lib/dates.js";
import { pickDayVariant } from "./repo/brain/day-read-rules.js";
import { isPlausibleSourceUrl } from "./evidenceGovernance.js";
import { flexedDayIntake } from "./repo/day-intake.js";
import { OUTING_NOUN, outingAsItStands, outingContradicted, outingIsUsual, outingOnFile, saysOutingState } from "./chatOutingState.js";
import { noFoodNumbers } from "./repo/food-care.js";
import { proteinInsistWords } from "./repo/protein-origin.js";
import { liftingStatement } from "./repo/lifting-words.js";
import { finishedSessionOn, openSessionOn } from "./repo/open-session.js";
import { getProfile } from "./repo/profile.js";
import { localDateISO } from "./repo/shared.js";
import { doesNotLift, statesNoLifting } from "./repo/training-intent.js";

export type ClaimClass =
  | "plan"
  | "session"
  | "session_state"
  | "timeline"
  | "goal"
  | "food"
  | "log"
  | "memory"
  // Something they plan to do besides the plan: put down, moved, called off.
  | "outing"
  // Held to the server's state as well as to the turn's actions (chatServerClaims.ts).
  | "undo"
  | "target"
  | "recovery";

// `type` is a plain string so a capture action this module does not know by name yet
// (another stream's add_session_note) still grounds by the tables below.
type AppliedEntry = { type: string; result?: unknown; error?: string; /** The lifts a plan change named. */ lifts?: string[] };

export type StateClaim = {
  sentence: string;
  classes: ClaimClass[];
  /** The goal figure the sentence acknowledges ("154 lb"), when it names one. */
  goal: string | null;
  /** The sentence says a food was put on the log (foodRecordClaim). */
  foodRecord?: boolean;
};

export type GroundingNote =
  | { kind: "claim"; class: ClaimClass; sentence: string }
  | { kind: "intake"; sentence: string; server_kcal: number }
  | { kind: "schedule"; sentence: string; date: string; said: string; plan: string }
  | { kind: "outside_world"; web: OutsideWorldMode; specifics: number };

/**
 * How the turn stood toward the web when the reply was written: "searched" (a web turn
 * ran on a web-capable agent with its search on), "unavailable" (the question needed the
 * web and no attempt could search), "off" (an ordinary turn). Absent reads "off".
 */
export type OutsideWorldMode = "searched" | "unavailable" | "off";

export type GroundReplyContext = {
  /** The athlete's message this turn (anchors a goal acknowledgement to their number). */
  message?: string | null;
  /** The coach's message right before it: "no" to "want me to drop your row goal?". */
  coachSaid?: string | null;
  /** The model's reply before any reconciler touched it; only its sentences are judged. */
  proposedReply?: string | null;
  drafts?: readonly unknown[];
  droppedGoalFields?: readonly string[];
  appliedGoalPatch?: Record<string, unknown> | null;
  today?: string;
  /** How the turn stood toward the web (runChatCompletion's `web`); absent reads "off". */
  web?: OutsideWorldMode;
  /** The athlete's own races from the turn's DATA (chatTurnOwnRaces); never outside-world items. */
  ownRaces?: readonly OwnRaceRef[];
  /** The server itself kept something they said this turn (food-care-learn.ts), so "noted" is true. */
  factKept?: boolean;
  /** The server's record before it read the message (serverMark), so what it moved by itself is seen. */
  before?: ServerMark | null;
  /** Riskier movements their own words asked for this turn (hearRungAnswers). */
  rungsAsked?: readonly string[];
  /** Their words refused one, and the server kept that. */
  rungsRefused?: boolean;
  /** What the turns just before this one applied: "did you move it?" is answered from there. */
  earlier?: readonly AppliedEntry[];
  /** Test seam: the server's state once the turn's writes are done (readServerState). */
  serverState?: ServerState | null;
  /** Test seam: how that state is read. */
  readState?: typeof readServerState;
  /** Test seam: how the dated week is read (dated-week.ts datedWeek). */
  readWeek?: (date: string) => DatedWeek | null;
  /** Test seam: the day's intake as the server reads it (repo flexedDayIntake). */
  readDay?: (date: string) => any;
  /** Test seam: the dated week (dated-week.ts datedWeek); null = no calendar week. */
  week?: DatedWeek | null;
  /** Test seam: what today's session is as Today serves it (openSessionOn / finishedSessionOn). */
  readTodaySession?: (date: string) => TodaySessionState;
  /** Test seam: does the profile hold their stated "I don't lift" (statesNoLifting)? */
  readNoLifting?: () => boolean;
};

/** Today's session as Today serves it: open (Start/Continue), finished (Log more), or none. */
export type TodaySessionState = "open" | "finished" | "none";

function readTodaySessionState(date: string): TodaySessionState {
  try {
    if (openSessionOn(date)) return "open";
    if (finishedSessionOn(date)) return "finished";
  } catch {
    /* an unreadable day is read as having no session; the honest sentence still holds */
  }
  return "none";
}

// ── the honest sentences ─────────────────────────────────────────────────────
// Athlete voice: no engineering words, no gate language, no blame. Each states the
// FACT that survives rotation (nothing has moved / is logged / is saved yet) and offers
// to do it. A log, meal or timeline claim may sit over something already on the record
// (a watch-synced run, a trip added last week), so those say "not from this" and offer
// only if it is missing, never inviting a duplicate. Index 0 is the canonical phrasing;
// keys are per class so sets never rotate in lockstep.
export const PLAN_CLAIM_UNGROUNDED_VARIANTS = [
  "I haven't changed your plan yet. Say the word and I'll make that change.",
  "Nothing on your plan has moved yet. Ask and I'll make that change.",
  "That change isn't on your plan yet. Tell me to go ahead and I'll put it through.",
  "Your plan is unchanged for now. Say so and I'll make that change.",
] as const;

// A plan change that stays (or is queued for a later day), said to be only for today.
export const PLAN_CHANGE_STAYS_VARIANTS = [
  "This change stays in your plan past today. Tell me if you want it back the way it was.",
  "This is a lasting change to your plan, today included. Say so if you only wanted it for one day.",
  "The plan keeps this change after today. If you meant one day only, tell me and I'll put it back.",
] as const;

// Today's session claimed as built, set up or ready over a turn that built or opened
// nothing (2026-11-12: a template edit and prose, under "I've built your upper session").
export const SESSION_CLAIM_UNGROUNDED_VARIANTS = [
  "Today's session isn't set up yet. Say the word and I'll build it.",
  "Nothing on Today changed yet. Ask and I'll set that up as today's session.",
  "That session isn't on Today yet. Tell me to go ahead and I'll put it there.",
  "I haven't set that session up yet. Say so and I'll build it for today.",
] as const;

// The same false "I've built / changed it" over a day that DOES have a session (one the
// turn opened, or one already standing): the session is there, its content is not what
// the sentence said. Never "nothing on Today" — that would be its own false claim.
export const SESSION_CONTENT_UNCHANGED_VARIANTS = [
  "I haven't changed what's in today's session. Say the word and I'll build the version we talked about.",
  "Today's session is as it was. Ask and I'll set it up the way I described.",
] as const;

// A STATE claim ("your session is ready / waiting on Today") over a day with no open
// session. Said as the state it is — never a promise of something this turn did not do.
export const SESSION_STATE_NONE_VARIANTS = [
  "There's no session open on Today yet. Ask whenever you'd like one set up.",
  "Today doesn't have a session open right now — ask when you want one there.",
] as const;
// …and over a day whose session is already finished: done, and open to add to.
export const SESSION_STATE_FINISHED_VARIANTS = [
  "Today's session is already done — open it from Today and Log more if you want to add to it.",
  "You've already finished today's session; opening it from Today lets you log more.",
] as const;

export const TIMELINE_CLAIM_UNGROUNDED_VARIANTS = [
  "I haven't added that to your timeline. If it's missing, say the word and I'll add it.",
  "Nothing went on your timeline from this message. If it's missing, ask and I'll add it.",
  "I didn't put that on your timeline. If it isn't there already, tell me and I'll add it.",
  "That wasn't added to your timeline here. If you don't see it, say so and I'll put it on.",
] as const;

export const FOOD_CLAIM_UNGROUNDED_VARIANTS = [
  "Your food log didn't change from this. Tell me what to fix and I'll do it.",
  "Nothing in your food log changed from this message. Say what to fix and I will.",
  "I haven't changed your food log yet. Tell me what needs fixing and I'll do it.",
  "Your food log is as it was. Tell me what to add or fix and I'll do it.",
] as const;

export const OUTING_CLAIM_UNGROUNDED_VARIANTS = [
  "I haven't put that down or changed it yet. Tell me the day and I will.",
  "Nothing is planned or changed from this yet. Say what and when, and I'll put it down.",
  "That isn't in your week yet. Give me the day and I'll put it there.",
] as const;

// A food said to be logged that is not on the log, named when the message named one food.
export const FOOD_NOT_LOGGED_VARIANTS: ReadonlyArray<(food: string) => string> = [
  (food) => `I haven't logged the ${food} yet. Say so and I will.`,
  (food) => `The log doesn't have the ${food} yet. Tell me to log that and I will.`,
  (food) => `Nothing is logged for the ${food} yet. Say the word and I'll do it.`,
];

export const LOG_CLAIM_UNGROUNDED_VARIANTS = [
  "I didn't log anything from that. If it's missing, say so and I'll add it.",
  "Nothing new was logged from this message. If it's missing, tell me and I'll add it.",
  "I haven't logged that. If it isn't already on your record, ask and I'll add it.",
  "That wasn't logged from this message. If you don't see it, say the word and I'll add it.",
] as const;

export const MEMORY_CLAIM_UNGROUNDED_VARIANTS = [
  "I haven't kept a note of that yet. Say so and I'll remember it.",
  "That isn't saved to what I remember about you yet. Ask and I'll keep it.",
  "I haven't stored that yet. Tell me and I'll keep a note of it.",
  "That isn't in my notes yet. Say the word and I'll add it.",
] as const;

// An undo, the food target and the recovery week, held to the server's own record.
export const UNDO_CLAIM_UNGROUNDED_VARIANTS = [
  "I haven't undone anything yet. Tell me which change and I'll put it back.",
  "Nothing has been undone yet. Say which change you mean and I'll take it back.",
  "That change still stands. Tell me which one to undo and I will.",
] as const;
export const RECORD_CLAIM_UNGROUNDED_VARIANTS = [
  "I haven't changed your record from this.",
  "Your record is as it was.",
] as const;
export const TARGET_CLAIM_UNGROUNDED_VARIANTS = [
  "Your food targets are as they were.",
  "Your food targets haven't changed.",
] as const;
/** The line for a target that did not move: what holds, and for someone free to choose, how to insist. */
export function targetHoldsLine(claim: Pick<ServerClaim, "about" | "figure">, state: ServerState | null, message: string | null | undefined, today: string, moved = false): string {
  const plain = pickDayVariant(TARGET_CLAIM_UNGROUNDED_VARIANTS, today, "chat-ground-target");
  const guarded = foodNumbersGuarded(state);
  const held = state && !state.numbers_off ? (claim.about === "protein" ? state.protein_g[0] : claim.about === "kcal" ? state.kcal[0] : null) : null;
  if (held == null || !state) return guarded || !state ? plain : `${plain} If you want a change there, tell me.`;
  const amount = claim.about === "protein" ? `${Math.round(held)} g` : `${Math.round(held).toLocaleString("en-US")} a day`;
  const stands = `${claim.about === "protein" ? "Protein" : "Your calorie target"} ${moved ? "is" : "stays at"} ${amount} for now.`;
  // Only a number they said themselves is ever said back to them.
  const own = claim.about === "protein" && claim.figure != null && new RegExp(`(?<!\\d)${claim.figure}(?!\\d)`).test(String(message ?? ""));
  return guarded || !own ? stands : `${stands} ${proteinInsistWords(claim.figure as number)}`;
}
export const ALLERGY_CLAIM_UNGROUNDED = `I haven't added an allergy to your record. If you have one, say "I'm allergic to" and the food, and I'll keep it out of your meals.`;
export const LOAD_LIMIT_CLAIM_UNGROUNDED = `I don't have how heavy your weights go yet. Say it like "my dumbbells go up to 50 lb" and nothing I write goes past it.`;
export const MEAL_PLAN_CLAIM_UNGROUNDED = "Your meal plan is as it was; I haven't changed it.";
export const RECOVERY_WEEK_NONE_VARIANTS = [
  "There's no recovery week on your plan right now. If you want one, say so and we'll look at it.",
  "No recovery week is planned yet. Tell me if you want one and we'll work it out.",
] as const;
export const RECOVERY_WEEK_STANDS_VARIANTS = [
  `Your recovery week still stands as it was. Say "undo the recovery week" if you want it gone.`,
  `The recovery week hasn't changed. If you'd rather not have it, say "undo the recovery week".`,
] as const;

// Whether they lift, held to what is on file. Each line gives the words that save it,
// phrased the way lifting-words.ts reads them.
export const LIFTING_NONE_UNGROUNDED_VARIANTS = [
  `I haven't saved that as "you don't lift", so nothing changes there. If it's a lasting thing, say "I don't lift" and I'll keep to it.`,
  `Just so it's clear: I haven't marked you as someone who doesn't lift. If that's how it is, tell me "I don't lift" and it will stick.`,
] as const;
export const LIFTING_YES_UNGROUNDED_VARIANTS = [
  `I still have you down as not lifting. Say "I've started lifting" and I'll change that.`,
  `That isn't saved yet: you're on file as not lifting. Tell me "I've started lifting" and it will stick.`,
] as const;

// A goal is identity: it always waits on the athlete's own word (Amendment 1). So the
// honest sentence says what is proposed AND the exact words that save it — a phrasing
// the goal gate reads as explicit, so their reply really does stick.
export const GOAL_CLAIM_UNGROUNDED_VARIANTS: ReadonlyArray<(goal: string | null) => string> = [
  (goal) =>
    goal
      ? `${goal} isn't saved as your goal yet — the one on file is unchanged. If that's the one, say "set my goal to ${goal}" and I'll save it.`
      : `Your goal on file hasn't changed yet. If you want a new one, say "set my goal to <weight> by <date>" and I'll save it.`,
  (goal) =>
    goal
      ? `Just so it's clear: your goal on file hasn't changed, and ${goal} is waiting on your word. Say "set my goal to ${goal}" and it will stick.`
      : `Just so it's clear: your goal on file hasn't changed. Say "set my goal to <weight> by <date>" and it will stick.`,
  (goal) =>
    goal
      ? `${goal} is a proposal for now, not your saved goal. Tell me "set my goal to ${goal}" when you're sure and I'll save it.`
      : `That's a proposal for now, not your saved goal. Tell me "set my goal to <weight> by <date>" when you're sure and I'll save it.`,
  (goal) =>
    goal
      ? `Your goal on file is unchanged — ${goal} is waiting on your yes. Say "set my goal to ${goal}" and I'll save it.`
      : `Your goal on file is unchanged and waiting on your yes. Say "set my goal to <weight> by <date>" and I'll save it.`,
];

const INTAKE_SERVER_LINE_VARIANTS: ReadonlyArray<(t: string) => string> = [
  (t) => `Counting what's logged, today stands at ${t}.`,
  (t) => `What's logged today comes to ${t}.`,
];

const INTAKE_NOTHING_LOGGED_VARIANTS = [
  "Nothing is logged for today yet.",
  "Counting what's logged, today is still empty.",
] as const;

// ── claim detection ──────────────────────────────────────────────────────────
// Every pattern is an ASSERTION: a first-person perfect/past ("I've moved", "I moved"),
// a first-person progressive ("I'm putting"), a sentence-initial past participle after
// an optional acknowledgement ("Added it to today…", "Got it — logged."), or a passive
// that says it just happened ("has been moved", "is now saved"). An offer ("I can move
// it"), a conditional ("I'd move it"), a future promise ("I'll add it") and a negation
// ("I haven't moved it") share the verbs but never these shapes.
const MOD = String.raw`(?:(?:now|also|already|just|gone\s+ahead\s+and|went\s+ahead\s+and)\s+)*`;
const I_PERFECT = String.raw`\bi(?:['’]ve|\s+have)?\s+${MOD}`;
const I_PROGRESSIVE = String.raw`\bi(?:['’]m|\s+am)\s+${MOD}`;
const LEAD = String.raw`^[\s*_>"'“(\-–—•]*(?:(?:got\s+it|done|ok(?:ay)?|sure|great|perfect|all\s+set|noted|nice|deal|right|good\s+call)\b[\s,.!:;\-–—]*)?`;

// A device did it ("has been recorded on Garmin", "synced from your watch"): a fact about
// the athlete's data, never a claim that the coach wrote something.
const NOT_DEVICE = String.raw`(?![^.!?\n]{0,25}\b(?:garmin|watch|apple\s+health|strava|wearable)\b)`;
// A sentence-initial participle that ends in a colon is a LABEL over a list ("**Updated
// Push session:**"), not a claim.
const NOT_LABEL = String.raw`(?![^\n]*:\s*[*_]*\s*$)`;
// A sentence-initial participle with no "I" in front is only a claim when what follows
// it is something the coach could have changed: "Added it to today…", "Logged your
// lunch", "Moved your run to Thursday". Without that object the opener usually describes
// the ATHLETE's own work — "Moved well today", "Pushed through all five sets", "Swapped
// to dumbbells since the bench was taken" — and a false rewrite of a true reply is worse
// than a missed claim. Naming the record it went into ("Added your coffee to the diary")
// is such an object too.
const LEAD_OBJECT = String.raw`(?:(?:\s+(?:over|up|back|in|out|down))?\s+(?:it|that|this|them|(?:your|the|today['’]s|tomorrow['’]s|this\s+week['’]s)\s+(?:[\w'’-]+\s+){0,3}?(?:plans?|program(?:me)?|sessions?|workouts?|schedule|week|runs?|rides?|entry|entries|log|goal|timeline|target|split|day|breakfast|lunch|dinner|snacks?|meals?|food|notes?|record|sets?|lifts?|weight|weigh-in|effort|check-in))\b|\s+(?:[\w'’-]+\s+){1,4}?(?:to|in|into|onto)\s+(?:your\s+|the\s+|today['’]s\s+)?(?:food\s+|session\s+)?(?:log|diary|journal|record|notes|timeline)\b)`;

type VerbForms = { asserted: RegExp[]; lead: RegExp };

function verbForms(past: string, ing: string | null): VerbForms {
  const asserted = [
    new RegExp(`${I_PERFECT}(?:${past})\\b${NOT_DEVICE}`, "i"),
    new RegExp(
      String.raw`\b(?:(?:is|are)\s+now|(?:has|have|['’]s)\s+(?:now\s+)?been)\s+(?:${past})\b${NOT_DEVICE}`,
      "i"
    ),
  ];
  if (ing) asserted.push(new RegExp(`${I_PROGRESSIVE}(?:${ing})\\b${NOT_DEVICE}`, "i"));
  return { asserted, lead: new RegExp(`${LEAD}(?:${past})\\b${LEAD_OBJECT}${NOT_DEVICE}${NOT_LABEL}`, "i") };
}

const PLAN_PAST = String.raw`locked\s+in|moved|swapped|added|removed|replaced|decoupled|shifted|rescheduled|pushed|updated|changed|adjusted|dropped|lightened|trimmed|scaled\s+(?:back|down)|cut|reshuffled|rearranged|put(?!\s+together)|switched|lowered|bumped|reduced|tweaked|modified|restructured|applied|saved|edited|slotted|deloaded|(?:sent|put)\s+through`;
const PLAN_ING = String.raw`moving|swapping|adding|removing|replacing|decoupling|shifting|rescheduling|pushing|updating|changing|adjusting|dropping|lightening|trimming|putting|switching|lowering|reducing|restructuring|applying|saving|slotting|(?:sending|putting)\s+through`;
const PLAN_NOUN =
  /\b(?:plans?|program(?:me)?|sessions?|workouts?|split|week|today|tomorrow|tonight|calendar|schedule|app|deload|runs?|ride|lifts?|exercises?|sets?|reps?|push|pull|legs|upper|lower|full[- ]body|(?:mon|tues|wednes|thurs|fri|satur|sun)day|day\s+\d)\b/i;
const PLAN_CLAIM = verbForms(PLAN_PAST, PLAN_ING);
// "Your long run is now Sunday" / "…is now on Friday": a session's day stated as just
// changed. Only a weekday after "is/are now" — "your squat is now 100 kg" stays a figure.
const PLAN_NOW_DAY =
  /\b(?:is|are)\s+now\s+(?:on\s+)?(?:(?:this|next)\s+)?(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/i;

// Today's session, two kinds of sentence (2026-11-12):
//   - an ACT on its content — "I've built today's upper session", "Set it up as today's
//     workout", "your session is built": class `session`. Only a landed, NEW
//     today_session makes it true (a reused or refused one changed nothing, and a
//     start_session only opens what the day already had);
//   - its STATE — "your session is ready", "today's workout is waiting on Today", "I've
//     opened it": class `session_state`. A statement about Today, true whenever today
//     has an open session (openSessionOn), whether or not this turn did anything.
const SESSION_PAST = String.raw`built|created|set\s+up|put\s+together|combined|merged|designed|set|made|rebuilt|reworked`;
const SESSION_ING = String.raw`building|creating|setting\s+up|putting\s+together|combining|merging|designing|making|rebuilding|reworking`;
const SESSION_NOUN = /\b(?:sessions?|workouts?|training\s+day)\b/i;
const SESSION_CLAIM = verbForms(SESSION_PAST, SESSION_ING);
// "Your session is built / saved": the passive of the act.
const SESSION_BUILT =
  /\b(?:sessions?|workouts?|training\s+day)\b[^.!?\n]{0,40}?\b(?:is|['’]s|are)\s+(?:now\s+|all\s+)?(?:saved|built)\b/i;
const SESSION_OPEN_PAST = String.raw`opened|loaded|queued|prepared|prepped|pulled\s+up|brought\s+up`;
const SESSION_OPEN_ING = String.raw`opening|loading|queuing|preparing|pulling\s+up|bringing\s+up`;
const SESSION_OPEN_CLAIM = verbForms(SESSION_OPEN_PAST, SESSION_OPEN_ING);
const SESSION_READY =
  /\b(?:sessions?|workouts?|training\s+day)\b[^.!?\n]{0,40}?\b(?:is|['’]s|are)\s+(?:now\s+|all\s+)?(?:ready|set(?:\s+up)?|live|loaded|open|waiting(?:\s+(?:for\s+you|on\s+today))?|on\s+today|good\s+to\s+go|here)\b/i;
// "Today's session now has curls at the end", "…now includes a finisher", "…has lost
// the squats", "…is now shorter": its CONTENT asserted as changed — an act, true only
// over a landed, new today_session (opening the day changes nothing in it).
const SESSION_CONTENT_CHANGED =
  /\b(?:sessions?|workouts?|training\s+day)\b[^.!?\n]{0,40}?(?:\bnow\s+(?:has|have|includes?|contains?|features?|ends?|starts?|finishes?|opens?|gets?|carries|holds?)\b|\b(?:has|have|['’]s)\s+(?:now\s+)?(?:gained|lost|picked\s+up|dropped|added|got)\b|\b(?:gained|lost)\b|\b(?:is|are|['’]s)\s+now\s+(?!(?:ready|set|live|loaded|open|waiting|on\s+today|good\s+to\s+go|here)\b)(?:a|an|the|shorter|longer|lighter|heavier|easier|harder|\w+er)\b)/i;

// Whether a session sentence is about TODAY's session of the ATHLETE (the only one the
// session classes judge). Read clause by clause around the session noun: a clause that
// names another day ("Tomorrow's session is all set", "your Thursday workout") is about
// the plan, and one that names another person ("Your wife's session is ready") is about
// someone else — neither is a today-session claim. Quoted text (a label, a button) is
// not the coach's claim at all.
type SessionScope = "today" | "other_day" | "other_person";
const SCOPE_CLAUSE_BREAK = /[,;:]|\s[-–—]\s|[–—]|\s+(?:and|but)\s+/;
function sessionScope(text: string): SessionScope {
  const clause = text.split(SCOPE_CLAUSE_BREAK).find((part) => SESSION_NOUN.test(part)) ?? text;
  if (namesOtherPerson(clause)) return "other_person";
  if (namesOtherDay(clause) || negatesToday(clause)) return "other_day";
  return "today";
}
const QUOTED = /["“][^"”\n]{1,80}["”]/g;

// No bare "noted": "Noted — salmon dinner sounds great" is an acknowledgement, not a log.
const FOOD_PAST = String.raw`logged|recorded|saved|tracked|captured|added|entered|filed|stored|updated|changed|corrected|amended|fixed|swapped|removed|deleted|(?:took|taken)(?=[^.!?\n]{0,30}\b(?:off|out)\b)|adjusted|bumped|made|scaled|edited|replaced|dropped`;
const FOOD_ING = String.raw`logging|recording|saving|tracking|adding|updating|changing|correcting|amending|fixing|removing|deleting|taking|adjusting`;
const FOOD_NOUN =
  /\b(?:meals?|breakfast|lunch|dinner|snacks?|food|plate|bowl|shake|smoothie|coffee|drink|serving|portion|entry|ingredients?|macros|food\s+log)\b/i;
const FOOD_CLAIM = verbForms(FOOD_PAST, FOOD_ING);
const FOOD_REMOVED_CLAIM = verbForms(
  String.raw`removed|deleted|erased|(?:took|taken)(?=[^.!?\n]{0,40}\b(?:off|out)\b)`,
  "removing|deleting|erasing"
);
// "Taking the soup off your lunch.", "Putting the pear back on today's log.": said as it
// happens, with no "I'm". Advice about a plate ("taking it off your lunch would…") is not one.
const FOOD_LOG_MOVE = new RegExp(
  String.raw`${LEAD}(?:taking|removing|deleting|putting|bringing)\b[^.!?\n]{0,60}\b(?:off|from|out\s+of|back\s+(?:on|in|to|into))\s+(?:your|the|today['’]s|yesterday['’]s)\s+(?:food\s+)?(?:log|diary|breakfast|lunch|dinner|snacks?)\b`,
  "i"
);
const FOOD_ADVICE = /\b(?:would|could|can|might|may|if|saves?|helps?|keeps?|makes?|means|is|isn['’]t)\b/i;
// The food itself is the object here ("Removed the plum."), so the opener needs no log noun.
FOOD_REMOVED_CLAIM.lead = new RegExp(
  `${LEAD}(?:removed|deleted|erased|(?:took|taken)(?=[^.!?\\n]{0,40}\\b(?:off|out)\\b))\\b${NOT_LABEL}`,
  "i"
);

// ── "it's on your log" ────────────────────────────────────────────────────────
// Any sentence that says a food was PUT on the log, whatever the verb, the word order or the
// meal: "Logged a pear as a snack", "One pear, logged", "The pear is in your food log", "I've
// popped that under lunch", "Adding the pear to your snacks now". Read by its parts, never by
// a list of phrasings: a recording verb standing in an asserting position, and a food (or a
// meal it goes to) in the same clause.
const MEAL_WORD = String.raw`(?:breakfast|brunch|lunch|dinner|supper|snacks?)`;
const RECORD_VERB = new RegExp(
  String.raw`\b(?:logged|recorded|saved|tracked|captured|entered|added|filed|counted|noted\s+down|popped|put(?:\s+(?:down|in))?|(?<ing>logging|recording|saving|tracking|entering|adding|filing|popping|putting))\b`,
  "gi"
);
const FOOD_DESTINATION = new RegExp(
  String.raw`\b(?:as|for|to|under|in|into|on|with)\s+(?:(?:a|an|your|the|today['’]?s|this)\s+)?(?:[a-z-]+\s+){0,2}?${MEAL_WORD}\b|\b(?:to|in|into|on)\s+(?:your\s+|the\s+|today['’]?s\s+)?food\s+(?:log|diary|record)\b`,
  "i"
);
const ON_THE_LOG = new RegExp(
  String.raw`(?:\b(?:is|are)|['’](?:s|re))\s+(?:now\s+|already\s+|all\s+|both\s+|back\s+)*(?:(?:in|on)\s+(?:your\s+|the\s+|today['’]?s\s+)?(?:food\s+)?(?:log|diary)\b|(?:in|down)\s+(?:as|for|under)\s+(?:(?:a|an|your|the|today['’]?s)\s+)?(?:[a-z-]+\s+)?${MEAL_WORD}\b)`,
  "i"
);
const SAYS_I_DID = /\b(?:i|we)(?:['’](?:ve|m|re)|\s+(?:have|am|are))?(?:\s+(?:now|also|already|just|gone\s+ahead\s+and|went\s+ahead\s+and|got))*\s*$/i;
const ONLY_INTERJECTIONS = /^[\s*_>"'“(\-–—•]*(?:(?:[\w'’]+(?:\s+[\w'’]+){0,2})\s*[,.!:;–—-]+\s*)*(?:and\s+|also\s+|just\s+|all\s+)?$/i;
const SAYS_IT_WAS = /(?:\b(?:is|are|was|were|been|got)|['’](?:s|re))(?:\s+(?:now|all|already|safely|both|just|been))*\s*$/i;
const FOOD_CLAIM_HYPOTHETICAL =
  /\b(?:once|when|after|until|till|whether|make\s+sure|before|keep|get(?:ting)?|want|need|should|must|try|to\s+be|worth|easier|as\s+soon\s+as)\b/i;
const CLAUSE_NEGATED = /\b(?:not|never|no|nothing|none|without|hardly|cannot)\b|n['’]t\b/i;
const ADDED_IS_FOOD_FACT =
  /^\s+(?:sugars?|salt|sodium|fats?|oils?|bonus|benefit|weight|(?:about|roughly|around|~|another)?\s*\d[\d,]*\s*(?:k?cals?|calories|g\s+(?:of\s+)?(?:protein|carbs?|fat|fib(?:er|re))))\b/i;
const NOT_THE_FOOD_LOG =
  /\b(?:plan|menu|shopping|recipe|ideas?|options?|suggestions?|timeline|calendar|goal|target|reminder)\b|\b(?:that|the\s+fact)\s+you\b|\b(?:prefer\w*|allerg\w*|dislike|avoid)\b/i;
const OTHER_RECORD =
  /\b(?:runs?|ride|walk|hike|swim|sets?|reps?|sessions?|workouts?|weigh-?ins?|weight|activity|check-?in|blood|labs?|steps|sleep)\b/i;
const DEVICE_DID_IT = /^[^.!?\n]{0,25}\b(?:garmin|watch|apple\s+health|strava|wearable)\b/i;
const CLAUSE_EDGE = /[;.!]|\s[–—-]\s|[–—]|,?\s+(?:but|so|which|while|because)\b/;

function clauseAround(text: string, at: number, length: number): { before: string; after: string } {
  const head = text.slice(0, at).split(CLAUSE_EDGE).at(-1) ?? "";
  const tail = text.slice(at + length).split(CLAUSE_EDGE)[0] ?? "";
  return { before: head, after: tail };
}

/** Does this sentence say a food was put on the log? Pure; `message` is what the athlete wrote. */
export function foodRecordClaim(sentence: string, message?: string | null): boolean {
  const text = sentence.trim();
  if (!text || /\?\s*["'”)*_]*\s*$/.test(text)) return false;
  const messageFoods = concreteFoodWords(message);
  const messageHasFood = messageFoods.length > 0 || hasFoodEvidence(message);
  const namesFood = (part: string) =>
    namesConcreteFood(part) ||
    FOOD_NOUN.test(part) ||
    FOOD_DESTINATION.test(part) ||
    (messageHasFood &&
      foodRowsFromWords(message).some((row) =>
        (String(row.item).toLowerCase().match(/[a-z]{4,}/g) ?? []).some((word) => part.toLowerCase().includes(word))
      ));
  const onLog = ON_THE_LOG.exec(text);
  if (onLog) {
    const before = text.slice(0, onLog.index);
    if (
      !NOT_YET_FRAME.test(before) &&
      !FOOD_CLAIM_HYPOTHETICAL.test(before) &&
      !/\bwhat\s*$/i.test(before) &&
      (namesFood(text) || (messageHasFood && /\b(?:it|that|this|they|both)\s*$/i.test(before)))
    )
      return true;
  }
  for (const m of text.matchAll(RECORD_VERB)) {
    const at = m.index ?? 0;
    const whole = text.slice(0, at);
    const { before, after } = clauseAround(text, at, m[0].length);
    if (NOT_YET_FRAME.test(whole) || FOOD_CLAIM_HYPOTHETICAL.test(before)) continue;
    if (CLAUSE_NEGATED.test(before) || DEVICE_DID_IT.test(after)) continue;
    // "Put protein at every meal", "Put the fork down": telling them, not saying what was logged.
    if (/^put$/i.test(m[0]) && !/\w/.test(whole) && !/\b(?:log|diary)\b/i.test(after)) continue;
    if (/^added$/i.test(m[0]) && ADDED_IS_FOOD_FACT.test(after)) continue;
    if (/\byou(?:['’](?:ve|d)|\s+(?:have|had))?(?:\s+\w+){0,2}\s*$/i.test(before)) continue;
    if (/\b(?:the|your|what['’]s|what\s+(?:is|was)|whatever|everything|as)\s*$/i.test(before)) continue;
    const clause = `${before} ${after}`;
    if (NOT_THE_FOOD_LOG.test(clause)) continue;
    const ing = !!m.groups?.ing;
    if (ing && /\b(?:would|could|can|helps?|is|are|gives?|gets?|will|might|may|makes?|puts?|adds?|brings?)\b/i.test(after)) continue;
    const bare = /^\s*(?:(?:it|that|this|them|those|both|all|everything)\b)?\s*(?:now|for\s+you|too)?\s*[,.!:*_]*\s*$/i.test(after);
    const byMe = SAYS_I_DID.test(before);
    const leads = ONLY_INTERJECTIONS.test(whole);
    const passive = !ing && SAYS_IT_WAS.test(before);
    const trailing =
      !ing && !byMe && !leads && !passive && namesFood(before) && /^\s*(?:$|[,.!:)*_]|(?:as|for|to|in|under|on|and|too|now)\b)/i.test(after);
    if (!byMe && !leads && !passive && !trailing) continue;
    if (leads && !byMe && messageStartsSame(text, message)) continue;
    const food = trailing || passive ? namesFood(clause) : namesFood(after);
    if (!food && !(messageHasFood && bare)) continue;
    // "Logged your run" beside a food word is about the run unless a food itself is named.
    if (OTHER_RECORD.test(clause) && !namesConcreteFood(clause) && !FOOD_DESTINATION.test(after)) continue;
    return true;
  }
  return false;
}

// "Added two eggs to breakfast" said back word for word to someone who wrote exactly that.
function messageStartsSame(text: string, message: string | null | undefined): boolean {
  return /^\W*(?:logged|added|recorded|saved|tracked|entered|put)\b/i.test(String(message ?? "")) && echoesMessage(text, message);
}

/** Does any sentence of the reply say a food was put on the log? */
export function replyClaimsFoodLogged(reply: string, message?: string | null): boolean {
  return String(reply ?? "")
    .split("\n")
    .some((line) => unitsOf(line).some((unit) => foodRecordClaim(unit, message)));
}

// Did the athlete's message ask for food to be logged now (not "did you log it?")? Then only
// an entry this turn wrote makes "logged" true; an older entry for the same food does not.
function messageLogsFood(message: string | null | undefined): boolean {
  const text = String(message ?? "").trim();
  if (!text || text.includes("?") || /^(?:did|have|has|is|was|are|were|do|does|what|which|how|when)\b/i.test(text)) return false;
  if (/^(?:please\s+)?(?:take|remove|delete|drop|erase|swap|change|move|fix)\b/i.test(text)) return false;
  return classifyChatRoute({ message: text, recent_food_capture: true }).reason_codes.includes("explicit_food_log");
}

// "blueberry" is in "oatmeal with blueberries".
const holdsFood = (logged: string, food: string) => logged.includes(food.replace(/y$/, ""));
const singular = (word: string) => word.replace(/(?:ies)$/, "y").replace(/(?<=[^s])s$/, "");

// Is the food (or, with no food named, the meal) this sentence speaks of on that day's log?
// This turn's own Undo put a removed entry back.
function foodPutBack(applied: readonly AppliedEntry[]): boolean {
  return applied.some(
    (entry) => entry.type === "revert_decision" && landed(entry) && (entry.result as any)?.decision?.kind === "food_log_edit"
  );
}

function dayHoldsFood(text: string, message: string | null | undefined, day: any): boolean {
  const entries: any[] = Array.isArray(day?.entries) ? day.entries : [];
  if (!entries.length) return false;
  const named = concreteFoodWords(text);
  const foods = (named.length ? named : FOOD_DESTINATION.test(text) || FOOD_NOUN.test(text) ? [] : concreteFoodWords(message)).map(singular);
  if (foods.length) {
    const logged = JSON.stringify(entries).toLowerCase();
    return foods.every((food) => holdsFood(logged, food));
  }
  const meal = new RegExp(MEAL_WORD, "i").exec(text)?.[0].toLowerCase().replace(/^snacks$/, "snack");
  return meal ? entries.some((entry) => String(entry?.meal ?? "").toLowerCase() === meal) : true;
}

// A food the message AND the sentence name that no entry of this turn carries. Read only when
// fewer rows landed than foods were named, so a food filed under another word is never doubted.
function foodsMissedByLanding(text: string, message: string | null | undefined, applied: readonly AppliedEntry[]): string[] {
  const asked = [...new Set(concreteFoodWords(message).map(singular))];
  if (asked.length < 2) return [];
  let rows = 0;
  let landedText = "";
  for (const entry of applied) {
    if (!FOOD_TYPES.has(entry.type) || !landed(entry)) continue;
    const parsed = (entry.result as any)?.parsed;
    if (!Array.isArray(parsed?.ingredients) || !parsed.ingredients.length) return [];
    rows += parsed.ingredients.length;
    landedText += JSON.stringify([parsed, (entry.result as any)?.raw_output ?? ""]).toLowerCase();
  }
  if (!rows || rows >= asked.length) return [];
  const said = concreteFoodWords(text).map(singular);
  return asked.filter((food) => said.includes(food) && !holdsFood(landedText, food));
}

// The one food the message named, in their words ("Add one pear as snack" → "pear").
function namedFood(message: string | null | undefined): string {
  const rows = foodRowsFromWords(message);
  const item = rows.length === 1 ? String(rows[0].item).trim().replace(/^(?:i|we)\s+(?:just\s+|also\s+)?[a-z]+\s+/i, "").replace(/^(?:an?|the|one|two|three|four|some|my)\s+/i, "") : "";
  return item && item.split(/\s+/).length <= 3 && namesConcreteFood(item) && !/\d/.test(item) ? item.toLowerCase() : "food";
}

const LOG_PAST = String.raw`logged|recorded|saved|tracked|captured|entered|noted\s+down|filed|stored`;
const LOG_ING = String.raw`logging|recording|saving|tracking`;
const LOG_CLAIM = verbForms(LOG_PAST, LOG_ING);
// "Saved your blood pressure.", "Your weigh-in is saved." to someone who just gave the reading.
const READING = String.raw`(?:weigh-?in|(?:body\s*)?weight|blood\s+pressure|bp)`;
const READING_SAVED = new RegExp(
  String.raw`${LEAD}(?:${LOG_PAST})\s+(?:your|the|that|today['’]s)\s+${READING}\b|\b(?:your|the|today['’]s)\s+${READING}\s+(?:is|has\s+been)\s+(?:now\s+)?(?:${LOG_PAST})\b`,
  "i"
);

// "I've added that to today's session notes": a note is a capture, never a plan change,
// even though it names the session.
const NOTES_NOUN = /\bnotes?\b/i;
// A sentence about the RECORD — "added it to today's log", "your food log", "the diary" —
// is a capture claim, never a plan change, even though "today" is in it.
const RECORD_DEST =
  /\b(?:to|in|into|on|onto)\s+(?:your\s+|the\s+|today['’]s\s+)?(?:food\s+)?(?:log|diary|journal|record)\b/i;
// A body-weight reading ("176 lb", "your weigh-in") is a weight log, never a plan change —
// unless the sentence is about a lift ("bumped your squat to 225 lb").
const BODYWEIGHT_REF = /\b(?:weigh-?ins?|body\s*weight|bodyweight|the\s+scale|your\s+weight|weight\s+for\s+today)\b/i;
const WEIGHT_FIGURE = /\b\d{2,3}(?:\.\d)?\s*(?:lb|lbs|pounds|kg)\b/i;
const LIFT_REF =
  /\b(?:sets?|reps?|squats?|bench|deadlifts?|press(?:es)?|rows?|curls?|lifts?|exercises?|dumbbells?|barbell|kettlebell|load|working\s+weight)\b/i;

function aboutBodyweight(text: string): boolean {
  return !LIFT_REF.test(text) && (BODYWEIGHT_REF.test(text) || WEIGHT_FIGURE.test(text));
}
// Whether a plan claim CHANGES the lifting side, for a turn whose only plan write was a run.
// The verb "set" ("I've set your run days") and a run's training "load" are not lifts, so
// they are read out first. A lift then counts only when the claim asserts something NEW
// about it — "…and Thursday's squats are lighter too", "…and swapped your bench", "…and
// your leg day with it", "…after cutting your squat sets", "…so your squats now have fewer
// sets" — never when it only names the lift's existing place as the run move's reason or
// timing ("off your bench day", "so it doesn't sit on top of Thursday's squats", "after
// your deadlift session"). A clause saying lifting did NOT change ("your squat and deadlift
// days are unchanged", "your lifts haven't moved") is no claim at all. Read clause by
// clause; when unsure it is a lifting claim. Its wider lift nouns (leg day, lifting,
// strength session…) live here only, so no other grounding outcome moves.
const SET_VERB =
  /\b(?:i(?:['’]ve|\s+have)?|is|are|been|be|now|all|get|got)\s+(?:(?:now|also|just|already)\s+)?set\b|\bset\s+(?:up|your|the|it|that|this|them|to|for|as)\b/gi;
const RUN_ONLY_LIFT = new RegExp(
  String.raw`${LIFT_REF.source}|\blifting\b|\b(?:leg|lift|strength|upper|lower|push|pull|gym)(?:[- ]body)?\s+(?:days?|sessions?|work|training)\b`,
  "i"
);
const CHANGE_PRED = new RegExp(
  String.raw`\b(?:${PLAN_PAST}|${PLAN_ING}|took|taken|taking|made|making|(?:is|are|['’]s|['’]re|been|be)\s+(?:now\s+|also\s+|a\s+(?:bit|touch|little)\s+)*(?:lighter|heavier|easier|harder|shorter|longer|gone|out|off|down|up|lower|higher|fewer|less|more|smaller|bigger|capped|halved)|lighter|heavier)\b`,
  "i"
);
// A change verb under a negation ("nothing changed", "haven't moved", "no change on").
const NEGATED_CHANGE = new RegExp(
  String.raw`(?:\b(?:nothing|not|never|no)|n['’]t)\s+(?:(?:been|be|really|yet|actually|got|get|have|has)\s+)*(?:${PLAN_PAST}|change|move|touch(?:ed)?)\b`,
  "gi"
);
const LIFT_UNCHANGED =
  /\b(?:unchanged|untouched|intact|stays?|staying|remains?|as\s+(?:is|it\s+was|they\s+were|planned)|the\s+same|in\s+place)\b/i;
const LIFT_RELATION =
  /\b(?:so(?:\s+that)?|after|before|on\s+top\s+of|off|away\s+from|clear\s+of|around|follow(?:s|ing|ed)?|from|since|because|which|where|while|ahead\s+of|next\s+to|beside|between|alongside|to\s+(?:keep|avoid|protect|spare|leave|give|free|clear|stay))\b/gi;
const RUN_OBJECT =
  /\b(?:runs?|running|long|tempo|intervals?|quality|easy|strides|fartlek|hills?|track|jogs?|mileage|miles?|km|\d+(?:\.\d+)?\s*k|half(?:\s+marathon)?|marathon|race|it|them|that|this)\b/i;
// " and " starts a new clause only before a subject ("and your squats…", "and Thursday's
// squats…"), never between two nouns ("your squat and deadlift days", "sets and reps").
const LIFT_CLAUSE_BREAK =
  /,\s+|;\s*|\s*[—–]\s*|\s+-\s+|\s+and\s+(?=(?:your|the|my|i|i['’]ve|it|it['’]s|they|that|this|then|now|also|[\w]+['’]s)\b)/i;
// A verb-less clause riding on the main verb ("…and your leg day with it") shares its
// change; one with a plain verb of its own ("…and your squats get the day to themselves")
// is a description.
const NEUTRAL_VERB =
  /\b(?:get|gets|got|getting|have|has|had|keep|keeps|kept|stay|stays|stayed|remain|remains|is|are|was|were|sit|sits|land|lands|come|comes|go|goes|look|looks|feel|feels|need|needs|stand|stands|lead|leads|start|starts|can|will|should|would)\b/i;
// What a relation tail says that is NEW about a lift: a first-person change, a change verb
// governing it ("cutting your squat sets", "dialing back your deadlifts"), a passive change,
// "now" attached to it, or a comparative / quantity change.
const NOT_VERB_ING =
  /^(?:during|following|preceding|including|regarding|morning|evening|nothing|something|anything|everything|training|running|lifting|thing|spring|string|ceiling)$/i;
function tailChangesLift(tail: string): boolean {
  if (CHANGE_PRED.test(tail)) return true;
  if (
    /\bi(?:['’](?:ve|d)|\s+have|\s+had)?\s+(?:(?:also|just|then|already)\s+)?(?:\w+ed|cut|put|set|took|made|gave)\b/i.test(
      tail
    )
  )
    return true;
  if (/\b(?:has|have|had)\s+been\s+\w+ed\b/i.test(tail)) return true;
  for (const m of tail.matchAll(
    /\b(\w+ing)\s+(?:(?:back|down|up|off|out|in)\s+)?(?:your|the|my|those|these|\w+['’]s)\s+(.{0,40})/gi
  )) {
    if (!NOT_VERB_ING.test(m[1]) && RUN_ONLY_LIFT.test(m[2])) return true;
  }
  if (liftHasNow(tail)) return true;
  return /\b(?:fewer|more|less|lighter|heavier|shorter|longer|extra)\s+(?:\w+\s+)?(?:sets?|reps?|load|weight|volume|work)\b/i.test(
    tail
  );
}
function liftHasNow(text: string): boolean {
  const lift = new RegExp(RUN_ONLY_LIFT.source, "gi");
  for (const m of text.matchAll(lift)) {
    if (/^(?:\s+[\w'’]+){0,2}?\s+now\b/i.test(text.slice((m.index ?? 0) + m[0].length))) return true;
  }
  return false;
}
// A clause's own part (before its relation word) and the relation tail after it; the
// relation word counts only after the clause's change verb.
function splitAtRelation(clause: string): { verb: RegExpExecArray | null; own: string; tail: string | null } {
  const verb = CHANGE_PRED.exec(clause);
  const relation = new RegExp(LIFT_RELATION.source, LIFT_RELATION.flags);
  relation.lastIndex = verb ? verb.index + verb[0].length : 0;
  const rel = relation.exec(clause);
  return rel
    ? { verb, own: clause.slice(0, rel.index), tail: clause.slice(rel.index + rel[0].length) }
    : { verb, own: clause, tail: null };
}
function namesLifting(text: string): boolean {
  const clauses = text
    .replace(SET_VERB, " ")
    .replace(/\bload\b/gi, " ")
    .split(LIFT_CLAUSE_BREAK)
    .map((clause) => clause.trim().replace(/^(?:and|but)\s+/i, ""))
    .filter(Boolean)
    // "…your lift days are unchanged", "…nothing changed on your squats": no claim at all.
    .filter((clause) => {
      if (!RUN_ONLY_LIFT.test(clause)) return true;
      const negated = new RegExp(NEGATED_CHANGE.source, NEGATED_CHANGE.flags).test(clause);
      if (!negated && !LIFT_UNCHANGED.test(clause)) return true;
      return CHANGE_PRED.test(clause.replace(new RegExp(NEGATED_CHANGE.source, NEGATED_CHANGE.flags), " "));
    });
  if (!clauses.some((clause) => RUN_ONLY_LIFT.test(clause))) return false;
  // The run object test reads the claim's main change: the first clause with a change verb.
  const main = clauses.map(splitAtRelation).find((part) => part.verb) ?? splitAtRelation(clauses[0]);
  const mainMovesRun = RUN_OBJECT.test(main.own.slice(main.verb ? main.verb.index : 0));
  for (const clause of clauses) {
    if (!RUN_ONLY_LIFT.test(clause)) continue;
    const { verb, own, tail } = splitAtRelation(clause);
    if (RUN_ONLY_LIFT.test(own)) {
      // The change verb governs it, or it rides on the main verb with none of its own.
      if (verb || liftHasNow(own) || tailChangesLift(own) || !NEUTRAL_VERB.test(own)) return true;
      continue;
    }
    if (tail && tailChangesLift(tail)) return true;
    const movesRun = verb ? RUN_OBJECT.test(own.slice(verb.index)) : mainMovesRun;
    if (!movesRun) return true;
  }
  return false;
}
const NOTE_CLAIM = verbForms(
  String.raw`added|put|noted|saved|logged|jotted|written|wrote|appended`,
  String.raw`adding|putting|noting|saving|logging|jotting|writing`
);

const TIMELINE_CLAIM =
  /\b(?:put|putting|added|adding|logged|logging|noted|noting|marked|marking|saved|saving|pinned|pinning|placed|placing|dropped|dropping)\b[^.!?\n]{0,60}?\b(?:on|to|onto|in)\s+(?:your\s+|the\s+)?timeline\b|\b(?:is|are)\s+now\s+on\s+(?:your\s+|the\s+)?timeline\b/i;

// Something they plan to do besides the plan, said to be put down, moved or called off. The
// outing itself must be named; a lift or a run keeps its own class.
const OUTING_CLAIM = verbForms(
  String.raw`planned|pencill?ed(?:\s+in)?|booked|put|added|marked|blocked(?:\s+(?:off|out))?|set|saved|noted|moved|shifted|rescheduled|pushed|changed|updated|locked\s+in|cancell?ed|took(?=[^.!?\n]{0,40}\b(?:off|out)\b)|called(?=[^.!?\n]{0,40}\boff\b)|scrapped|cleared|removed|taken|confirmed|made(?=[^.!?\n]{0,30}\b(?:certain|definite|official|firm)\b)`,
  String.raw`planning|pencill?ing|putting|adding|marking|blocking|moving|shifting|cancell?ing|calling|removing|confirming`
);
const NOT_AN_OUTING = /\b(?:sets|(?:an?|one|another|extra|last|top|each|every|per|working|\d+)\s+set|reps?|squats?|bench|deadlifts?|rows?|log(?:ged)?|timeline)\b/i;

// "Done, your ski trip is confirmed", "… is now on your calendar": said as just done.
const OUTING_DONE = /^[\s*_>"'“(]*(?:done|all\s+(?:set|done))\b[\s,.!:;–—-]+(?=[^.!?\n]*\b(?:confirmed|locked\s+in|booked|added|planned|moved|shifted|cancell?ed|called\s+off|removed|on\s+(?:your|the)\s+(?:calendar|plan))\b)/i;
const OUTING_NOW_DOWN = /\b(?:(?:is|are)\s+now|(?:has|have)\s+(?:now\s+)?been\s+(?:added|put|moved|pencill?ed\s+in|marked))\s+(?:down\s+)?(?:on|in|to|onto)\s+(?:your|the)\s+(?:calendar|plan|week|schedule)\b/i;

/** It says the coach put it down, moved it or called it off. */
function outingAct(text: string, message: string | null | undefined): boolean {
  const [perfect, passive, progressive] = OUTING_CLAIM.asserted;
  if (assertedAt(text, firstMatchIndex(text, [perfect, progressive, OUTING_DONE]))) return true;
  if (OUTING_CLAIM.lead.test(text) && !echoesMessage(text, message)) return true;
  if (assertedAt(text, firstMatchIndex(text, [OUTING_NOW_DOWN]))) return !outingIsUsual(text);
  // "Your ski week has been moved": theirs to have moved, unless it is a plan held here.
  return assertedAt(text, firstMatchIndex(text, [passive])) && !saysOutingState(text) && outingOnFile(text);
}

/** An act of putting it down, moving it or calling it off; or how it says one stands (chatOutingState.ts). */
function outingClaim(text: string, message: string | null | undefined): boolean {
  if (!OUTING_NOUN.test(text) || NOT_AN_OUTING.test(text)) return false;
  return outingAct(text, message) || saysOutingState(text);
}

const MEMORY_CLAIM = new RegExp(
  String.raw`${I_PERFECT}(?:made\s+a\s+note|noted\s+(?:that|it|this|down)|saved\s+(?:that|it|this)\s+(?:to|in)\s+(?:memory|your\s+profile)|added\s+(?:that|it|this)\s+to\s+(?:memory|your\s+profile|my\s+notes))\b|\b(?:noted|saved)\s+(?:that\s+|it\s+)?for\s+later\b`,
  "i"
);

const GOAL_NOUN = String.raw`(?:goal|goal\s+weight|target\s+weight)`;
const GOAL_WEIGHT = String.raw`\d{2,3}(?:\.\d)?\s*(?:lb|lbs|pounds|kg)`;
const GOAL_CLAIM = [
  new RegExp(
    String.raw`${I_PERFECT}(?:set|saved|updated|changed|locked(?:\s+in)?|made)\s+(?:(?:your|the|a)\s+)?(?:new\s+)?${GOAL_NOUN}\b|${I_PERFECT}(?:set|saved|locked(?:\s+in)?|made)\b[^.!?\n]{0,20}\bas\s+(?:your\s+)?(?:new\s+)?goal\b`,
    "i"
  ),
  // "Your goal is now set" / "has been updated" — never a bare "your goal is set at 165
  // lb", which describes the goal already on file.
  new RegExp(
    String.raw`\b${GOAL_NOUN}\b[^.!?\n]{0,30}\b(?:(?:is|['’]s)\s+now|(?:has|['’]s)\s+been)\s+(?:set|saved|updated|changed|locked(?:\s+in)?|live)\b|\bnew\s+goal\s*(?:is\b(?!\s+(?:yours|up\s+to|a\b|something))|['’]s\b|:)`,
    "i"
  ),
  // "Locking in 154 lb" — the lock is a goal claim only beside a goal or a body weight.
  new RegExp(
    String.raw`\block(?:ing|ed)\s+(?:it\s+|that\s+|this\s+)?in\b[^.!?\n]{0,40}\b(?:goal|${GOAL_WEIGHT})|\b(?:goal|${GOAL_WEIGHT})\b[^.!?\n]{0,40}\block(?:ing|ed)\s+(?:it\s+|that\s+)?in\b`,
    "i"
  ),
  new RegExp(String.raw`\b${GOAL_WEIGHT}\s+it\s+is\b`, "i"),
];
const GOAL_FIGURE = /\b(\d{2,3}(?:\.\d)?)\s*(lb|lbs|pounds|kg)\b/i;
// "Got it — 154 lb, no rush": an acknowledgement whose first content is a body-weight
// figure. Judged only when the athlete's own message carries the same number AND reads as
// reaching for a goal, so a read-back of a weigh-in ("176 this morning") or a figure from
// DATA is never mistaken for one.
const GOAL_CUE =
  /\b(?:goal|go(?:ing)?\s+for|aim(?:ing)?|target|get(?:ting)?\s+(?:down\s+)?to|reach|abs|leaner|drop\s+to|cut\s+to|end\s+up)\b/i;
const GOAL_ACK =
  /^[\s*_>"'“(\-–—•]*(?:got\s+it|noted|perfect|great|love\s+(?:it|that)|deal|done|ok(?:ay)?|sounds\s+good|good\s+call|nice|understood)\b[\s,.!:;\-–—]*(?:so\s+)?(\d{2,3}(?:\.\d)?)\s*(?:lb|lbs|pounds|kg)\b/i;

// What governs the claim, read only from the text BEFORE it: a conditional, an offer,
// or a future promise frames everything after it as not-yet.
const NOT_YET_FRAME =
  /\b(?:if|unless|once\s+you|when\s+you|after\s+you|want\s+me\s+to|would\s+you\s+like|shall\s+i|should\s+i|can\s+i|could\s+i|i\s+can|i\s+could|i['’]d|i\s+would|i\s+might|i\s+may|would|could|might|happy\s+to|let\s+me\s+know|say\s+the\s+word|just\s+say|tell\s+me|ask\s+me|do\s+you\s+want|you\s+can|you\s+could|i['’]ll|i\s+will|going\s+to|gonna|plan\s+to|suggest|recommend)\b/i;

function firstMatchIndex(sentence: string, patterns: readonly RegExp[]): number {
  let best = -1;
  for (const re of patterns) {
    const m = re.exec(sentence);
    if (m && (best === -1 || m.index < best)) best = m.index;
  }
  return best;
}

// A claim at `index` counts only when nothing before it frames it as not-yet.
function assertedAt(sentence: string, index: number): boolean {
  return index !== -1 && !NOT_YET_FRAME.test(sentence.slice(0, index));
}

function goalFigure(sentence: string): string | null {
  const m = GOAL_FIGURE.exec(sentence);
  if (!m) return null;
  const unit = m[2].toLowerCase() === "kg" ? "kg" : "lb";
  return `${m[1]} ${unit}`;
}

// The opener repeats the athlete's own words ("Swapped to dumbbells…" after they said
// they swapped): an echo of what THEY did, never the coach's claim.
function echoesMessage(text: string, message: string | null | undefined): boolean {
  const words = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9'’\s]/g, " ")
      .split(/\s+/)
      .filter(Boolean);
  const head = words(text).slice(0, 3);
  if (head.length < 2) return false;
  return ` ${words(String(message ?? "")).join(" ")} `.includes(` ${head.join(" ")} `);
}

function claimAt(text: string, forms: VerbForms, message: string | null | undefined): boolean {
  if (assertedAt(text, firstMatchIndex(text, forms.asserted))) return true;
  return forms.lead.test(text) && !echoesMessage(text, message);
}

function messageCarriesNumber(message: string | null | undefined, n: string): boolean {
  return new RegExp(`(?:^|[^\\d.])${n.replace(".", "\\.")}(?![\\d])`).test(String(message ?? ""));
}

/** Which state-change claims (if any) one sentence makes. Questions are never claims. */
export function classifySentence(sentence: string, message?: string | null): StateClaim | null {
  // "I added it up" is arithmetic.
  const text = withoutOwnBusiness(sentence.trim()).replace(/\badded\s+(?:(?:it|that|them|those|this|everything)\s+(?:all\s+)?)?up\b/gi, "summed");
  if (!text || /\?\s*["'”)]*\s*$/.test(text)) return null;
  const classes: ClaimClass[] = [];
  let goal: string | null = null;

  if (assertedAt(text, firstMatchIndex(text, [TIMELINE_CLAIM]))) classes.push("timeline");

  const goalAt = firstMatchIndex(text, GOAL_CLAIM);
  const ack = GOAL_ACK.exec(text);
  const ackedGoal = !!ack && GOAL_CUE.test(String(message ?? "")) && messageCarriesNumber(message, ack[1]);
  if (assertedAt(text, goalAt) || ackedGoal) {
    classes.push("goal");
    goal = goalFigure(text);
  }

  const aboutRecord = NOTES_NOUN.test(text) || RECORD_DEST.test(text) || aboutBodyweight(text);
  const foodRecord = foodRecordClaim(text, message) && !(namesOtherDay(text) && !messageLogsFood(message));
  if (
    foodRecord ||
    (FOOD_NOUN.test(text) && claimAt(text, FOOD_CLAIM, message)) ||
    // "Took the chicken off.": the food is its own noun.
    (namesConcreteFood(text) && !NOT_THE_FOOD_LOG.test(text) && claimAt(text, FOOD_REMOVED_CLAIM, message)) ||
    (FOOD_LOG_MOVE.test(text) && !FOOD_ADVICE.test(text))
  )
    classes.push("food");
  // A built session on ANOTHER day ("I've built tomorrow's session as a lower day") is a
  // plan claim, held to a landed plan change like any other.
  let otherDayBuilt = false;
  const unquoted = text.replace(QUOTED, " ");
  if (!aboutRecord && SESSION_NOUN.test(unquoted)) {
    const scope = sessionScope(unquoted);
    const act =
      claimAt(unquoted, SESSION_CLAIM, message) ||
      assertedAt(unquoted, firstMatchIndex(unquoted, [SESSION_BUILT, SESSION_CONTENT_CHANGED]));
    if (scope === "today") {
      if (act) classes.push("session");
      else if (
        claimAt(unquoted, SESSION_OPEN_CLAIM, message) ||
        assertedAt(unquoted, firstMatchIndex(unquoted, [SESSION_READY]))
      ) {
        classes.push("session_state");
      }
    } else if (scope === "other_day" && act) {
      otherDayBuilt = true;
    }
  }
  if (
    !aboutRecord &&
    // "Added a pear for today" is about the food log, not today's plan.
    !(foodRecord && !/\b(?:plan|program(?:me)?|sessions?|workouts?)\b/i.test(text)) &&
    (otherDayBuilt ||
      (PLAN_NOUN.test(text) &&
        (claimAt(text, PLAN_CLAIM, message) || assertedAt(text, firstMatchIndex(text, [PLAN_NOW_DAY])))))
  )
    classes.push("plan");
  if ((/\d/.test(String(message ?? "")) && assertedAt(text, firstMatchIndex(text, [READING_SAVED]))) || claimAt(text, LOG_CLAIM, message) || (aboutRecord && claimAt(text, NOTE_CLAIM, message))) classes.push("log");
  if (assertedAt(text, firstMatchIndex(text, [MEMORY_CLAIM]))) classes.push("memory");
  // "I've put the ski week on your calendar" is about the ski week, not the plan.
  if (!aboutRecord && !classes.includes("food") && outingClaim(text, message)) {
    const plan = classes.indexOf("plan");
    if (plan >= 0) classes.splice(plan, 1);
    classes.push("outing");
  }

  return classes.length ? { sentence: text, classes, goal, ...(foodRecord ? { foodRecord } : {}) } : null;
}

// ── splitting a reply into judgeable units ───────────────────────────────────
// Same shape as the intake reconciler: a list item, heading or table row is one unit;
// prose lines split at a sentence end after a real word (so "5.5k" and "e.g." hold), and after "175 g."
const BLOCK_LINE = /^\s*(?:[-*•>]|\d+[.)]|#{1,6}\s|\|)/;
const SENTENCE_BREAK = /(?<=(?:\b\w{2,}|\d ?g)[.!?])\s+(?=[A-Z"'“(])/;

function unitsOf(line: string): string[] {
  return BLOCK_LINE.test(line) ? [line] : line.split(SENTENCE_BREAK);
}

/** Every state-change claim the reply makes, sentence by sentence. */
export function detectStateClaims(reply: string, message?: string | null): StateClaim[] {
  const claims: StateClaim[] = [];
  for (const line of String(reply ?? "").split("\n")) {
    for (const unit of unitsOf(line)) {
      const claim = classifySentence(unit, message);
      if (claim) claims.push(claim);
    }
  }
  return claims;
}

// ── what grounds a claim ─────────────────────────────────────────────────────
// Plan-shaped writes. Their presence at all — landed, scheduled, held or refused —
// means reconcileChatPlanReply / reconcileChatRunReply / the structure and drive
// reconcilers already gave the truthful receipt, so this pass stays out of their way.
// A run write grounds a run claim only: "I've moved your easy run to Wednesday" stands
// over a run-days write, "…and Thursday's squats are lighter too" does not.
const RUN_PLAN_TYPES: ReadonlySet<string> = new Set<string>(["set_run", "set_endurance_schedule"]);
const PLAN_TYPES: ReadonlySet<string> = new Set<string>([
  "plan_update",
  "plan_restructure",
  "set_run",
  "set_endurance_schedule",
  "set_strength_schedule",
  "move_training",
  "set_equipment",
  "flag_training_structure",
  "set_training_drive",
  "revert_decision",
  "set_movement_considerations",
]);
const LIFT_PLAN_TYPES: ReadonlySet<string> = new Set<string>([...PLAN_TYPES].filter((t) => !RUN_PLAN_TYPES.has(t)));
// The plan writes that ground a claim only when they LANDED. A refused plan_update (every
// part refused by its date, a run-only change, a write the server would not own) changed
// nothing, so "I've updated your plan" over it is a false claim like any other.
const LANDED_LIFT_PLAN_TYPES: ReadonlySet<string> = new Set<string>(["plan_update", "move_training"]);
const PRESENCE_LIFT_PLAN_TYPES: ReadonlySet<string> = new Set<string>(
  [...LIFT_PLAN_TYPES].filter((t) => !LANDED_LIFT_PLAN_TYPES.has(t))
);
// Today's session, built (today_session) or opened (start_session) — only when it landed.
const SESSION_TYPES: ReadonlySet<string> = new Set<string>(["today_session", "start_session"]);

// Did this turn CHANGE today's session's content? Only a today_session that landed and
// wrote a new composition (not `reused` — the same card already stood).
function todaySessionBuilt(applied: readonly AppliedEntry[]): boolean {
  return applied.some(
    (entry) =>
      entry.type === "today_session" &&
      landed(entry) &&
      (entry.result as Record<string, unknown> | undefined)?.reused !== true
  );
}

// The session this turn put in front of the athlete — opened, built, or a refusal that
// still points at the session standing on the day (its `open`) — and whether it is
// FINISHED. A finished day is shown as done ("Log more on …"), never as ready to start or
// continue, so "your session is ready" over it is false (2026-11-12 review).
function todaySessionsShown(applied: readonly AppliedEntry[]): Array<{ finished: boolean }> {
  return applied.flatMap((entry) => {
    if (!SESSION_TYPES.has(entry.type)) return [];
    const result = entry.result as Record<string, unknown> | undefined;
    const open = result?.open;
    if (!landed(entry) && !(open && typeof open === "object")) return [];
    return [{ finished: result?.finished === true }];
  });
}

/** The turn showed a session at all (open or finished): its content is what an act claim misstates. */
function todaySessionShown(applied: readonly AppliedEntry[]): boolean {
  return todaySessionsShown(applied).length > 0;
}

/** The turn showed an OPEN, unfinished session: the only one a ready/start/continue claim is true of. */
function todaySessionShownOpen(applied: readonly AppliedEntry[]): boolean {
  return todaySessionsShown(applied).some((shown) => !shown.finished);
}

/** The turn showed today's session as finished. */
function todaySessionShownFinished(applied: readonly AppliedEntry[]): boolean {
  return todaySessionsShown(applied).some((shown) => shown.finished);
}
const TODAY_WORDS = /\b(?:today(?:['’]?s)?|todays|tonight|this\s+(?:morning|afternoon|evening))\b/i;
const OUTING_TYPES: ReadonlySet<string> = new Set<string>(["plan_activity", "change_planned_activity", "cancel_planned_activity"]);
const RUN_NAMED = /\b(?:runs?|running|tempo|intervals?|strides|fartlek|jogs?)\b/i;
// What else can truly put an outing in their week: a weekday they keep, a dated event.
const OUTING_CALLS_OFF: ReadonlySet<string> = new Set<string>(["cancel_planned_activity", "resolve_context_event", "revert_decision"]);
const OUTING_ELSEWHERE: ReadonlySet<string> = new Set<string>([...[...PLAN_TYPES].filter((type) => type !== "set_equipment"), "add_context_event", "resolve_context_event", "log_activity", "set_activity_effort"]);
const TIMELINE_TYPES: ReadonlySet<string> = new Set<string>(["add_context_event", "resolve_context_event"]);
const FOOD_TYPES: ReadonlySet<string> = new Set<string>(["log_food", "update_food_note"]);
// Food-shaped captures filed elsewhere: whey as a supplement, wine as a day tag.
const FOOD_SIDE_TYPES: ReadonlySet<string> = new Set<string>(["log_supplement", "log_context_tag"]);
const MEMORY_TYPES: ReadonlySet<string> = new Set<string>(["add_memory", "update_memory", "supersede_memory"]);
// Anything that puts a fact on the record. "Logged" without a noun is satisfied by any.
const CAPTURE_TYPES: ReadonlySet<string> = new Set<string>([
  "log_activity",
  "log_set",
  "log_food",
  "update_food_note",
  "log_weight",
  "log_blood_pressure",
  "log_health",
  "log_supplement",
  "log_measurement",
  "log_checkin",
  "log_mobility_check",
  "log_context_tag",
  "set_activity_effort",
  "flag_food_care",
  "report_training_symptom",
  "resolve_training_symptom",
  "add_context_event",
  "resolve_context_event",
  "add_memory",
  "update_memory",
  "supersede_memory",
  "add_session_note",
  "update_session_notes",
]);
const GOAL_TYPES: ReadonlySet<string> = new Set<string>([
  "set_endurance_goal",
  "set_training_intent",
  "set_strength_objective",
  "set_nutrition_target",
]);

// "I've changed your record: the pregnancy ended last Tuesday" says what was noted, not that
// training moved. True when the server kept a fact this turn; naming any training work is not it.
const FACT_NOTED =
  /\b(?:updated|changed|adjusted|saved|added|removed|edited)\s+(?:(?:your|the|my|this|that|a|an)\s+)?(?:record|notes?|profile|file|things|plan|pregnan\w*|birth|allerg\w*)\b/i;
const CARE_FACT = /\b(?:pregnan\w*|birth|deliver(?:y|ed)|postpartum|breastfeeding|nursing|baby|allerg\w*|kidneys?|dialysis)\b/i;
const TRAINING_WORK =
  /\b(?:sessions?|workouts?|split|calendar|schedule|deload|runs?|rides?|lift(?:s|ing)?|exercises?|sets?|reps?|push|pull|legs|squats?|deadlifts?|bench|press(?:es)?|rows?|training|load|weights?)\b/i;
// Anything a fact alone does not change: a number, a day, food or its targets.
const FOOD_WORK =
  /\d|\b(?:calori\w*|kcal|protein|carbs?|fats?|macros?|targets?|goals?|numbers?|deficit|cut|maintenance|meals?|menu|recipes?|breakfasts?|lunch(?:es)?|dinners?|snacks?|rest days?|easy days?|days? a week|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|tomorrow|(?:one|two|three|four|five|six|seven) (?:days?|times|weeks?))\b/i;
/** The day something happened, which is part of the fact: "ended last Tuesday". */
const WHEN_IT_WAS =
  /\b(?:ended|born|arrived|delivered|birth|here)\s+(?:on\s+|last\s+|this\s+)?(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/gi;
/** A second thing said to be done beside the note: "…and lowered", "…so it is rebuilt". */
const ALSO_DONE =
  /(?:[,;:]|\b(?:and|so|then|plus|also|which)\b)[^.!?]*\b(?:lowered|raised|dropped|moved|shifted|swapped|rebuilt|reworked|redone|replaced|removed|added|set|cut|trimmed|bumped|increased|reduced|lightened|eased|cancell?ed|scheduled|switched|changed|adjusted|updated|built|made|(?:is|are)\s+now|now\s+(?:is|are|at|an?))\b/i;
const oneClaim = (text: string) => !ALSO_DONE.test(text.replace(FACT_NOTED, " "));
const notesKeptFact = (text: string) =>
  FACT_NOTED.test(text) &&
  CARE_FACT.test(text) &&
  !TRAINING_WORK.test(text) &&
  !FOOD_WORK.test(text.replace(WHEN_IT_WAS, " ")) &&
  oneClaim(text);

// What a sentence NAMES decides which capture grounds it, whatever verb it uses: "Added
// your 4th set of squats at 225" is a set log, "Updated that run's effort to hard" a felt
// effort, "Added your 5k run from this morning" an activity log — each true when its own
// capture landed, though every one of them also reads as plan-shaped.
const EQUIPMENT_TYPES: ReadonlySet<string> = new Set<string>(["set_equipment"]);
const THEIR_EQUIPMENT =
  /\b(?:dumbbells?|kettlebells?|barbell|power\s?blocks?|equipment|setup|ceiling|heaviest)\b/i;
const SUBJECT_TYPES: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/\bnotes?\b/i, ["add_session_note", "update_session_notes", "add_memory", "update_memory"]],
  [
    /\b(?:sets?|reps?|squats?|bench|deadlifts?|press(?:es)?|rows?|curls?|pull-?ups?|chin-?ups?|dips?|lunges?|lifts?)\b/i,
    ["log_set", "add_session_note"],
  ],
  [
    /\b(?:runs?|ride|walk|hike|swim|activity|cardio|\d+(?:\.\d+)?\s*k|km|miles?)\b/i,
    ["log_activity", "set_activity_effort", "add_session_note"],
  ],
  [/\b(?:effort|rpe|felt|hard|easy|brutal|tough)\b/i, ["set_activity_effort", "log_checkin"]],
  [/\b(?:weigh-?ins?|bodyweight|body\s*weight|scale)\b/i, ["log_weight", "log_measurement"]],
  [/\b(?:check-?in|energy|sleep|soreness|sore|mood)\b/i, ["log_checkin"]],
  [/\b(?:sessions?|workouts?)\b/i, ["add_session_note", "log_set"]],
  [/\b(?:blood\s+pressure|bp)\b/i, ["log_blood_pressure"]],
  [/\b(?:waist|chest|hips?|measurements?)\b/i, ["log_measurement"]],
  [
    /\b(?:mobility|knee[- ]to[- ]wall|toe[- ]touch|back[- ]scratch|deep\s+squat|ankles?|hamstrings?|shoulders?)\b/i,
    ["log_mobility_check"],
  ],
  [THEIR_EQUIPMENT, [...EQUIPMENT_TYPES]],
  [/\b(?:supplements?|creatine|vitamin|omega|whey)\b/i, ["log_supplement"]],
  // "I've saved 1,700 as your number": a target, not a log entry.
  [/\b(?:calories?|kcal|your (?:own )?number|\d,\d{3})\b/i, ["set_nutrition_target"]],
  [/\b(?:labs?|markers?|bloodwork|panel|results)\b/i, ["log_health"]],
  [
    /\b(?:pain|ache|niggle|knee|shoulder|elbow|back|hip|ankle|wrist|symptom)\b/i,
    ["report_training_symptom", "resolve_training_symptom", "add_context_event"],
  ],
];

function subjectGrounded(sentence: string, applied: readonly AppliedEntry[]): boolean {
  const landedOf = (types: readonly string[]) => applied.some((entry) => types.includes(entry.type) && landed(entry));
  // A body-weight figure ("176 lb") names a weigh-in only when no lift is in the sentence.
  if (aboutBodyweight(sentence) && landedOf(["log_weight", "log_measurement"])) return true;
  return SUBJECT_TYPES.some(([names, types]) => names.test(sentence) && landedOf(types));
}

function landed(entry: AppliedEntry): boolean {
  if (entry.error) return false;
  const result = entry.result;
  if (!result || typeof result !== "object") return true;
  const { ok, error } = result as Record<string, unknown>;
  return ok !== false && !(typeof error === "string" && error);
}

// ── a lift's change that did not land ─────────────────────────────────────────
// A plan claim is grounded by the turn's plan writes as a whole, because their receipts say
// what happened. One refused part beside a landed one still leaves "I'm making the row your
// opener" standing over its own refusal (2026-12-22). So a sentence that says a NAMED lift was
// changed is held to that lift: refused, it goes; in for the day only, it cannot say "for good".
// Only a done or doing form is a claim: "I keep an eye on", "I'll add a set once …" are not.
const LIFT_ADV = String.raw`(?:(?:now|also|just|already|then)\s+)*`;
const LIFT_ACT_ASIDE = String.raw`(?!\s+(?:an\s+eye|in\s+mind|track|(?:a\s+)?notes?|sure|sense)\b)`;
const SAYS_CHANGED = new RegExp(
  [
    String.raw`\bI(?:['’]ve|\s+have)\s+${LIFT_ADV}(?:${PLAN_PAST}|made|kept|set|gave|given)\b${LIFT_ACT_ASIDE}`,
    String.raw`\bI\s+${LIFT_ADV}(?!(?:cut|put)\b)(?:${PLAN_PAST}|made|kept|gave)\b${LIFT_ACT_ASIDE}`,
    String.raw`\bI(?:['’]m|\s+am)\s+${LIFT_ADV}(?:${PLAN_ING}|making|keeping|setting|giving|cutting|bumping)\b${LIFT_ACT_ASIDE}`,
    String.raw`(?:\b(?:is|are)|['’]s)\s+now\b.*\b(?:opener|first|in\s+(?:your|the)\s+(?:\w+\s+)?plan|in\s+for|swapped|on\s+(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\b`,
    String.raw`\b(?:replaces|takes\s+(?:the\s+place\s+of|over\s+from))\b`,
  ].join("|"),
  "i"
);
const LIFT_LATER = /\b(?:once|if|when|unless|until|next\s+step)\b/i;
const LIFT_NOT_THE_PLAN = /\b(?:goals?|logs?|logged|(?:above|below|than)\s+(?:your\s+)?last)\b/i;
const LONG_QUOTE = /["“][^"”\n]*["”]/g;

/** Does this sentence say, as done, that something in the plan was changed? */
function saysLiftChanged(sentence: string): boolean {
  const text = sentence.replace(/[*_]/g, "").replace(LONG_QUOTE, " ").trim();
  // A condition that opens the sentence governs all of it; a later one only its own clause.
  if (/^(?:once|if|when|unless|until|next\s+step)\b/i.test(text)) return false;
  return text.split(/[,;](?=\s)/).some((clause) => SAYS_CHANGED.test(clause) && !LIFT_LATER.test(clause) && !LIFT_NOT_THE_PLAN.test(clause));
}
const SAYS_LASTING =
  /\b(?:regular|permanent(?:ly)?|for\s+good|from\s+(?:now|here|this\s+week)\s+on|going\s+forward|standing|every\s+(?:week|time|\w+day))\b/i;
export const LIFT_CHANGE_REFUSED_VARIANTS: ReadonlyArray<(lift: string) => string> = [
  (lift) => `The change to ${lift} didn't go through, so that part of your plan is as it was.`,
  (lift) => `${lift} is as it was in your plan: that change didn't go through.`,
];
export const LIFT_CHANGE_ONE_DAY_VARIANTS: ReadonlyArray<(lift: string) => string> = [
  (lift) => `${lift} is in for today only so far. Say "make it permanent" and it stays.`,
  (lift) => `For now ${lift} is only today's change. Say "make it permanent" to keep it.`,
];

const liftKey = (text: string) => ` ${expandExerciseAbbreviations(text.replace(/[*_]/g, "")).replace(/[^a-z0-9]+/gi, " ").toLowerCase().trim()} `;

function liftsByOutcome(applied: readonly AppliedEntry[]): { refused: string[]; oneDay: string[] } {
  const refused = new Set<string>();
  const oneDay = new Set<string>();
  const lasting: string[] = [];
  for (const entry of applied) {
    if (entry.type !== "plan_update") continue;
    const result = (entry.result ?? {}) as Record<string, any>;
    if (!landed(entry)) {
      for (const lift of entry.lifts ?? []) refused.add(lift);
      continue;
    }
    if (typeof result.kept_change === "string") lasting.push(liftKey(result.kept_change));
    for (const row of Array.isArray(result.applied) ? result.applied : []) {
      const names = [row?.exercise, row?.from].filter((name) => typeof name === "string" && name);
      if (row?.unchanged === "same_lift") continue;
      if (row?.until) for (const name of names) oneDay.add(name);
      else lasting.push(...names.map(liftKey));
    }
    for (const skip of result.date_resolution?.skipped ?? []) if (skip?.exercise) refused.add(String(skip.exercise));
  }
  const stands = (lift: string) => lasting.some((said) => said.includes(liftKey(lift)));
  return {
    refused: [...refused].filter((lift) => !stands(lift) && !oneDay.has(lift)),
    oneDay: [...oneDay].filter((lift) => !stands(lift)),
  };
}

// ── whether they lift ────────────────────────────────────────────────────────
// "Noted, you don't lift" / "Got it, you've started lifting": a sentence that acknowledges
// the lasting fact. Judged against the PROFILE, not the turn's actions — repeating a fact
// already on file is true. A sentence about a pause or one day says nothing lasting.
/** The refusal chatTurns.ts records when their words do not carry the lifting fact. */
export const LIFTING_FACT_REFUSED = "whether you lift is saved only when you say so";
const LIFTING_ACK =
  /\b(?:noted|got\s+it|understood|saved|recorded|updated|marked|changed|(?:i['’]ll|i\s+will)\s+(?:remember|keep\s+in\s+mind)|from\s+(?:here|now)\s+on|on\s+file|down\s+as)\b/i;
const LIFTING_SAID_NONE =
  /(?:^\W*|[,;:.!—–-]\s*|\b(?:noted|understood|remember|got\s+it)\s+|\b(?:noted|saved|recorded|remember|updated|note|fact|file|down|mind)\s+that\s+)(?:you\s+(?:do\s+not|don['’]t|never)\s+lift(?:\s+(?:weights|at\s+all|any\s*more))*|you(?:['’]re|\s+are)\s+not\s+(?:a\s+lifter|someone\s+who\s+lifts))(?=\s*(?:$|[.!,;:)"”—–]|\s-\s|\band\s+i['’]))|\bas\s+(?:not\s+lifting|(?:a\s+)?non-?lifter|someone\s+who\s+doesn['’]t\s+lift)(?=\s*(?:$|[.!,;:)"”—–]))/i;
const LIFTING_SAID_YES =
  /\byou(?:['’]re|\s+are)\s+(?:now\s+)?lifting\b|\byou\s+(?:now\s+)?lift\b|\byou(?:['’]ve|\s+have)\s+(?:just\s+)?started\s+lifting\b/i;
// "I'll leave lifting out", said back to someone who just told us they don't lift.
const LIFTING_LEFT_OUT =
  /\b(?:leav(?:e|ing)|keep(?:ing)?)\s+(?:the\s+)?(?:lifting|weights|strength\s+work)\s+out\b|\b(?:won['’]t|will\s+not)\s+(?:plan|suggest|build|add|put|give|schedule)\b[^.!?\n]{0,20}\b(?:lifting|weights|strength)\b/i;

const LIFTING_UNSAID =
  /\b(?:no\s+longer|stop(?:ped)?|clear(?:ed)?|remov(?:e|ed)|dropp?(?:ed)?|took|instead\s+of|haven['’]t|hasn['’]t|had|was|previous(?:ly)?|old)\b/i;

/**
 * Is this turn about whether they lift: their words say so, the write was tried, or the fact
 * is on file? On any other turn "you don't lift …" is ordinary coaching about their week.
 */
function liftingIsTheSubject(applied: readonly AppliedEntry[], ctx: GroundReplyContext, onFile: () => boolean): boolean {
  return (
    liftingStatement(ctx.message) != null ||
    applied.some(
      (entry) =>
        entry.type === "set_training_intent" &&
        (entry.error === LIFTING_FACT_REFUSED || (entry.result as Record<string, unknown> | undefined)?.lifting != null)
    ) ||
    onFile()
  );
}

function liftingFactSaid(text: string, message: string | null | undefined): "none" | "lifts" | null {
  if (/\?\s*["'”)]*\s*$/.test(text) || /\b(?:today|tonight|tomorrow|this\s+week|this\s+month|for\s+now|until|while|if)\b/i.test(text))
    return null;
  const none = LIFTING_SAID_NONE.exec(text);
  // "I've cleared the note that you don't lift" says the opposite of what it quotes.
  if (none && LIFTING_UNSAID.test(text.slice(0, none.index))) return null;
  if (none) return LIFTING_ACK.test(text) ? "none" : null;
  if (LIFTING_LEFT_OUT.test(text) && liftingStatement(message) === "none") return "none";
  return LIFTING_SAID_YES.test(text) && LIFTING_ACK.test(text) ? "lifts" : null;
}

/** The lifting half of a set_training_intent that landed this turn ("none" | "lifts" | null). */
function liftingFactLanded(applied: readonly AppliedEntry[]): "none" | "lifts" | null {
  for (const entry of applied) {
    if (!landed(entry)) continue;
    const said = (entry.result as Record<string, unknown> | undefined)?.lifting;
    if (entry.type === "set_training_intent" && (said === "none" || said === "lifts")) return said;
  }
  return null;
}
const SAVED_THAT = /\b(?:saved|noted|recorded|updated)\s+(?:that|it|this)\b/i;
const LOGGED_THAT =
  /\b(?:logged|locked\s+in|logging|saving|noting|recording)\s+(?:that|it|this)\b|\b(?:that['’]?s|it['’]?s|got\s+(?:that|it))\s+(?:all\s+|now\s+)?(?:logged|saved|locked\s+in|noted|recorded)\b/i;

function runWriteLanded(applied: readonly AppliedEntry[]): boolean {
  return applied.some((entry) => RUN_PLAN_TYPES.has(entry.type) && landed(entry));
}

function outingWrong(text: string, applied: readonly AppliedEntry[], message: string | null | undefined): boolean {
  const did = (types: ReadonlySet<string>) => applied.some((entry) => types.has(entry.type) && landed(entry));
  return outingContradicted(text, outingAct(text, message), {
    changed: did(OUTING_TYPES),
    calledOff: did(OUTING_CALLS_OFF),
    elsewhere: did(OUTING_ELSEWHERE),
  });
}

function classGrounded(
  cls: ClaimClass,
  applied: readonly AppliedEntry[],
  ctx: GroundReplyContext,
  text: string,
  todayState: () => TodaySessionState = () => "none"
): boolean {
  const any = (types: ReadonlySet<string>, needLanded = true) =>
    applied.some((entry) => types.has(entry.type) && (!needLanded || landed(entry)));
  switch (cls) {
    case "plan":
      return (
        any(PRESENCE_LIFT_PLAN_TYPES, false) ||
        any(LANDED_LIFT_PLAN_TYPES) ||
        // The session they asked for today IS the change a "today" plan claim describes —
        // when one was BUILT. Opening the day's session changes none of its content.
        (todaySessionBuilt(applied) && TODAY_WORDS.test(text)) ||
        (ctx.drafts?.length ?? 0) > 0 ||
        (any(RUN_PLAN_TYPES, false) && !namesLifting(text)) ||
        // A ski day put down IS a change to their plan; a lift or a run named beside it is not.
        (any(OUTING_TYPES) && !namesLifting(text) && !RUN_NAMED.test(text))
      );
    case "session":
      return todaySessionBuilt(applied);
    case "session_state":
      // A statement that today's session is ready / open / waiting: true only of an open,
      // UNFINISHED session — one the turn put in front of the athlete, or one Today holds
      // anyway. Over a finished day the only true state is that it is done.
      return (
        todaySessionShownOpen(applied) || (!todaySessionShownFinished(applied) && todayState() === "open")
      );
    case "outing":
      return !outingWrong(text, applied, ctx.message);
    case "timeline":
      return any(TIMELINE_TYPES) || any(OUTING_TYPES);
    case "food":
      return any(FOOD_TYPES) || foodPutBack(applied);
    case "log":
      return (
        any(CAPTURE_TYPES) ||
        (any(OUTING_TYPES) && (SAVED_THAT.test(text) || LOGGED_THAT.test(text))) ||
        (liftingFactLanded(applied) !== null && SAVED_THAT.test(text)) ||
        (any(EQUIPMENT_TYPES) && (SAVED_THAT.test(text) || LOGGED_THAT.test(text)))
      );
    case "memory":
      return any(MEMORY_TYPES) || any(CAPTURE_TYPES) || any(OUTING_TYPES) || liftingFactLanded(applied) !== null;
    case "goal":
      return (
        (!!ctx.appliedGoalPatch && Object.keys(ctx.appliedGoalPatch).length > 0) ||
        // A set_training_intent that saved only whether they lift saved no goal.
        applied.some(
          (entry) =>
            GOAL_TYPES.has(entry.type) &&
            landed(entry) &&
            (entry.result as Record<string, unknown> | undefined)?.order_saved !== false
        ) ||
        // An acknowledged weigh-in is a log, not a goal.
        applied.some((entry) => entry.type === "log_weight" && landed(entry)) ||
        // "I've updated your goals" after a lift goal was dropped or brought back.
        (/\b(?:updated|changed)\b/i.test(text) &&
          applied.some((entry) => /^(?:drop|restore)_strength_objective$/.test(entry.type) && landed(entry)))
      );
    // Judged with the server's state in hand, before this table is asked.
    case "undo":
    case "target":
    case "recovery":
      return true;
  }
}

// A reconciler upstream already said the truthful thing for this class; a second
// honest sentence beside it would only repeat it.
function classAlreadySpoken(
  cls: ClaimClass,
  reply: string,
  ctx: GroundReplyContext,
  applied: readonly AppliedEntry[] = []
): boolean {
  const has = (set: readonly string[]) => set.some((line) => reply.includes(line));
  switch (cls) {
    case "session":
    case "session_state":
      // The session reconciler already said why it did not land (a started day, no plan
      // day to open, a payload that would not save).
      return (
        has(TODAY_SESSION_NOT_SET_VARIANTS) ||
        applied.some((entry) => {
          if (!SESSION_TYPES.has(entry.type)) return false;
          const result = entry.result as Record<string, unknown> | undefined;
          // …or already said the day is finished ("You've finished Pull today — …").
          if (result?.finished === true) {
            const title = typeof result.title === "string" && result.title.trim() ? result.title.trim() : "Today's session";
            if (SESSION_FINISHED_VARIANTS.some((line) => reply.includes(line(title)))) return true;
          }
          if (landed(entry)) return false;
          const error = result?.error;
          return typeof error === "string" && error !== "" && reply.includes(error);
        })
      );
    case "plan":
      return has(PLAN_NO_CHANGE_APPENDED_VARIANTS) || has(PLAN_LIFTING_UNCHANGED_RUN_SAVED_VARIANTS);
    case "goal":
      return (
        has(GOAL_NOT_SAVED_VARIANTS) ||
        has(STRENGTH_OBJECTIVE_NOT_SAVED_VARIANTS)
      );
    // reconcileNutritionTargetReply said what holds.
    case "target":
      return applied.some((entry) => entry.type === "set_nutrition_target") && /\bYour daily target is now \d|\bcalorie target (?:did not change|is unchanged):/.test(reply);
    case "log":
    case "food":
      return has(ACTIVITY_NOT_LOGGED_VARIANTS);
    default:
      return false;
  }
}

function honestSentence(
  cls: ClaimClass,
  claim: StateClaim,
  today: string,
  applied: readonly AppliedEntry[],
  todayState: () => TodaySessionState = () => "none",
  message?: string | null
): string {
  switch (cls) {
    case "session":
      // A session stands (opened this turn, or already on Today): its content is what
      // did not change. With none at all, Today itself is as it was.
      return todaySessionShown(applied) || todayState() !== "none"
        ? pickDayVariant(SESSION_CONTENT_UNCHANGED_VARIANTS, today, "chat-ground-session-content")
        : pickDayVariant(SESSION_CLAIM_UNGROUNDED_VARIANTS, today, "chat-ground-session");
    case "session_state":
      return todaySessionShownFinished(applied) || todayState() === "finished"
        ? pickDayVariant(SESSION_STATE_FINISHED_VARIANTS, today, "chat-ground-session-finished")
        : pickDayVariant(SESSION_STATE_NONE_VARIANTS, today, "chat-ground-session-none");
    case "plan":
      // An ungrounded plan claim beside a landed run write names the lifting side; the
      // run receipt is true, so the honest sentence must not say nothing moved.
      return runWriteLanded(applied)
        ? pickDayVariant(PLAN_LIFTING_UNCHANGED_RUN_SAVED_VARIANTS, today, "chat-ground-plan-lifting")
        : pickDayVariant(PLAN_CLAIM_UNGROUNDED_VARIANTS, today, "chat-ground-plan");
    case "outing":
      return outingAsItStands(claim.sentence) ?? pickDayVariant(OUTING_CLAIM_UNGROUNDED_VARIANTS, today, "chat-ground-outing");
    case "timeline":
      return pickDayVariant(TIMELINE_CLAIM_UNGROUNDED_VARIANTS, today, "chat-ground-timeline");
    case "food":
      return claim.foodRecord
        ? pickDayVariant(FOOD_NOT_LOGGED_VARIANTS, today, "chat-ground-food-logged")(namedFood(message))
        : pickDayVariant(FOOD_CLAIM_UNGROUNDED_VARIANTS, today, "chat-ground-food");
    case "log":
      return pickDayVariant(LOG_CLAIM_UNGROUNDED_VARIANTS, today, "chat-ground-log");
    case "memory":
      return pickDayVariant(MEMORY_CLAIM_UNGROUNDED_VARIANTS, today, "chat-ground-memory");
    case "goal":
      if (foodNumbersGuardedNow(today)) return GOAL_UNCHANGED_LINE;
      return pickDayVariant(GOAL_CLAIM_UNGROUNDED_VARIANTS, today, "chat-ground-goal")(claim.goal);
    case "undo":
      return pickDayVariant(UNDO_CLAIM_UNGROUNDED_VARIANTS, today, "chat-ground-undo");
    case "target":
      return pickDayVariant(TARGET_CLAIM_UNGROUNDED_VARIANTS, today, "chat-ground-target");
    case "recovery":
      return pickDayVariant(RECOVERY_WEEK_NONE_VARIANTS, today, "chat-ground-recovery");
  }
}

const SERVER_CLAIM_CLASS: Readonly<Record<ServerClaimKind, ClaimClass>> = {
  undo: "undo",
  target: "target",
  recovery: "recovery",
  move: "plan",
  exercise: "plan",
  food_gone: "food",
  care: "memory",
  allergy: "memory",
  meal_plan: "plan",
  load_limit: "plan",
};
// The readings a true server claim also settles: "I've taken Nordic curls out of your plan"
// reads as a plan change, and is so when their own no took them out.
const SETTLED_BY_STATE: ReadonlySet<ClaimClass> = new Set<ClaimClass>(["plan", "goal", "memory"]);
const withHeard = (state: ServerState | null, heard: boolean): ServerState | null =>
  state && heard ? { ...state, server_heard: true } : state;
// "Did you move it?" asks about an earlier turn; "can you move it?" does not.
const ASKS_IF_DONE =
  /(?:^|[.!?]\s+)(?:(?:so|and|wait|hey|ok(?:ay)?|but)[,\s]+)*(?:did|have|has|is|was|are|were|didn['’]t|haven['’]t|isn['’]t)\b(?!\s+(?:it\s+(?:possible|ok|okay)|you\s+able|there\s+(?:a|any)\s+way))/i;
export function asksIfDone(message: unknown): boolean {
  return ASKS_IF_DONE.test(String(message ?? "").trim());
}
// "Thanks!" asks for nothing new: what the reply says it did is what it just did.
const ONLY_THANKS =
  /^(?:(?:ok(?:ay)?|thanks?|thank\s+you|thx|ty|cool|great|perfect|nice|awesome|got\s+it|good|sweet|love\s+it|sounds\s+good|cheers|so\s+much|a\s+lot|you|coach|will\s+do|appreciate\s+it)[\s,.!]*)+$/i;
const SPEAKS_OF_EARLIER = /\b(?:already|earlier|a\s+(?:moment|minute)\s+ago|just\s+before)\b/i;

// Priority when one sentence claims several things and none landed: the most specific
// honest sentence wins.
const CLASS_ORDER: readonly ClaimClass[] = [
  "undo",
  "target",
  "recovery",
  "goal",
  "timeline",
  "outing",
  "food",
  "session",
  "session_state",
  "plan",
  "log",
  "memory",
];

// ── the stated day figure, when no food was logged this turn ─────────────────
// Only a sentence that states where the day STANDS (so far, or what is left) is judged.
// "Your total" and "for the day" also introduce advice ("…and you'll hit your total"),
// so they are not cues on their own.
const INTAKE_STRONG_CUE =
  /\b(?:so\s+far|today\s+so\s+far|(?:day|daily|running)\s+total\s+(?:is|stands|sits)|(?:kcal|calories|cals|protein)\s+(?:left|remaining|to\s+go)|(?:left|remaining)\s+(?:for|to|today))\b/i;
const INTAKE_WEAK_CUE =
  /\b(?:you(?:['’]re|\s+are)\s+(?:now\s+)?(?:at|around|roughly|about|sitting\s+at)|you(?:['’]ve|\s+have)\s+(?:had|eaten|logged)|puts?\s+you\s+at)\b/i;
const INTAKE_MEAL_REF =
  /\b(?:this|that|the|your|a)\s+(?:\w+\s+){0,2}(?:meal|lunch|dinner|breakfast|snack|plate|steak|bowl|shake|serving|portion|sandwich|burger)\b/i;
// A figure about another day, a week, an average or a what-if is not today's standing.
const INTAKE_NOT_TODAY =
  /\b(?:yesterday|last\s+night|tomorrow|this\s+week|last\s+week|per\s+day|a\s+day|averag(?:e|es|ed|ing)|weekly|would|could|if|once|after\s+(?:dinner|lunch|that|this))\b/i;
// Advice and the future are not a statement of the day: "Get 40 g protein at dinner and
// you'll hit your total" names a figure the day does not (and need not) hold.
const INTAKE_ADVICE =
  /^[\s*_>"'“(\-–—•]*(?:get|have|eat|add|grab|aim|hit|try|go|save|keep|make|finish|top)\b|\b(?:you['’]ll|you\s+will|will|should|need\s+to|aim\s+for|at\s+(?:dinner|lunch|breakfast)|tonight|later\s+today|before\s+bed)\b/i;
const KCAL_FIGURE = /(\d[\d,]*(?:\.\d+)?)\s*(?:k?cals?\b|calories\b)/gi;
const PROTEIN_FIGURE = /(\d[\d,]*(?:\.\d+)?)\s*g\s*(?:of\s+)?protein\b/gi;

// ~10%: a model rounding the server's own figure ("about 1,100" for 1,064) is honest;
// one adding a meal in its head ("1,090" for 596) is not.
function within(value: number, truth: number, floor: number): boolean {
  return Math.abs(value - truth) <= Math.max(floor, Math.abs(truth) * 0.1);
}

// Each figure is judged against the ONE quantity its own cue names — never accepted
// because it happens to match a different one. "You're at roughly 2,400 kcal so far" over
// a 596 kcal day is wrong even when 2,400 is the target: "so far" names what is eaten.
type Quantity = "consumed" | "remaining" | "target";
const QUANTITY_CUES: ReadonlyArray<readonly [Quantity, RegExp]> = [
  [
    "consumed",
    /\b(?:so\s+far|you(?:['’]re|\s+are)\s+(?:now\s+)?(?:at|around|roughly|about|sitting\s+at)|you(?:['’]ve|\s+have)\s+(?:had|eaten|logged)|puts?\s+you\s+at|(?:day|daily|running)\s+total)\b/gi,
  ],
  ["remaining", /\b(?:left|remaining|to\s+go)\b/gi],
  ["target", /\b(?:target|goal|budget)\b/gi],
];
const CLAUSE_BREAK = /,\s+|;\s*|\s*[—–]\s*|\s+-\s+|\s+and\s+/gi;
// A figure that sizes a meal ("that 700 kcal steak", "a 500 kcal dinner") is about the
// plate, not the day.
const MEAL_AFTER_FIGURE =
  /^\s*(?:[a-z-]+\s+)?(?:meal|lunch|dinner|breakfast|snack|plate|steak|bowl|shake|serving|portion|sandwich|burger|salad)\b/i;

export type DayTruth = {
  kcal: number;
  protein_g: number;
  remaining_kcal: number | null;
  remaining_protein_g: number | null;
  target_kcal: number | null;
  target_protein_g: number | null;
};

type Located = { index: number; end: number };

function clauseRanges(sentence: string): Located[] {
  const ranges: Located[] = [];
  let start = 0;
  for (const m of sentence.matchAll(new RegExp(CLAUSE_BREAK.source, CLAUSE_BREAK.flags))) {
    ranges.push({ index: start, end: m.index ?? 0 });
    start = (m.index ?? 0) + m[0].length;
  }
  ranges.push({ index: start, end: sentence.length });
  return ranges;
}

function truthFor(day: DayTruth, quantity: Quantity, unit: "kcal" | "protein"): number | null {
  if (quantity === "consumed") return unit === "kcal" ? day.kcal : day.protein_g;
  if (quantity === "remaining") return unit === "kcal" ? day.remaining_kcal : day.remaining_protein_g;
  return unit === "kcal" ? day.target_kcal : day.target_protein_g;
}

function statesTarget(sentence: string, day: DayTruth): boolean {
  const said = (re: RegExp) => [...sentence.matchAll(new RegExp(re.source, re.flags))].map((m) => Number(m[1].replace(/,/g, "")));
  const kcal = said(KCAL_FIGURE);
  const protein = said(PROTEIN_FIGURE);
  return (
    kcal.length + protein.length > 0 &&
    kcal.every((n) => day.target_kcal != null && Math.abs(n - day.target_kcal) <= 10) &&
    protein.every((n) => day.target_protein_g != null && Math.abs(n - day.target_protein_g) <= 1)
  );
}

/** Does this sentence state today's standing in figures the server's day contradicts? */
export function sentenceMisstatesDay(sentence: string, day: DayTruth): boolean {
  const dayCue =
    INTAKE_STRONG_CUE.test(sentence) || (INTAKE_WEAK_CUE.test(sentence) && !INTAKE_MEAL_REF.test(sentence));
  if (!dayCue || INTAKE_NOT_TODAY.test(sentence) || INTAKE_ADVICE.test(sentence)) return false;
  const cues = QUANTITY_CUES.flatMap(([quantity, re]) =>
    [...sentence.matchAll(new RegExp(re.source, re.flags))].map((m) => ({ quantity, index: m.index ?? 0 }))
  );
  const clauses = clauseRanges(sentence);
  const clauseOf = (index: number) => clauses.find((c) => index >= c.index && index <= c.end) ?? clauses[0];
  const nearest = (index: number, pool: typeof cues) =>
    pool.reduce<(typeof cues)[number] | null>(
      (best, cue) => (!best || Math.abs(cue.index - index) < Math.abs(best.index - index) ? cue : best),
      null
    );
  let judged = 0;
  let wrong = 0;
  for (const [unit, re, min, floor] of [
    ["kcal", KCAL_FIGURE, 100, 50],
    ["protein", PROTEIN_FIGURE, 20, 5],
  ] as const) {
    for (const m of sentence.matchAll(new RegExp(re.source, re.flags))) {
      const value = Number(m[1].replace(/,/g, ""));
      const at = m.index ?? 0;
      if (!Number.isFinite(value) || value < min) continue;
      if (MEAL_AFTER_FIGURE.test(sentence.slice(at + m[0].length))) continue;
      const clause = clauseOf(at);
      const own = cues.filter((cue) => cue.index >= clause.index && cue.index <= clause.end);
      if (!own.length && INTAKE_MEAL_REF.test(sentence.slice(clause.index, clause.end))) continue;
      const cue = nearest(at, own.length ? own : cues);
      if (!cue) continue;
      const truth = truthFor(day, cue.quantity, unit);
      if (truth == null) continue;
      judged++;
      if (!within(value, truth, floor)) wrong++;
    }
  }
  // "You're at 2,100 kcal and 140 g protein" over a day that is not there yet is the target read out.
  if (wrong > 0 && !INTAKE_STRONG_CUE.test(sentence) && !/\b(?:already|today)\b/i.test(sentence) && statesTarget(sentence, day))
    return false;
  return judged > 0 && wrong > 0;
}

function readDayTruth(ctx: GroundReplyContext, today: string): (DayTruth & { line: string }) | null {
  let day: any;
  try {
    day = (ctx.readDay ?? ((date: string) => flexedDayIntake(date)))(today);
  } catch {
    return null;
  }
  const totals = day?.totals;
  if (!totals || !Number.isFinite(Number(totals.kcal))) return null;
  const entries: any[] = Array.isArray(day?.entries) ? day.entries : [];
  // A meal still waiting on its estimate makes "what's logged" a moving figure; the
  // model is not contradicted by a number the server cannot state yet.
  if (entries.some((entry) => ["pending", "in_progress"].includes(entry?.enrichment_status))) return null;
  const num = (v: unknown) => (v != null && Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
  const kcal = Math.round(Number(totals.kcal));
  const protein = Math.round(Number(totals.protein_g) || 0);
  const remainingKcal = num(day?.remaining?.kcal);
  const remainingProtein = num(day?.remaining?.protein_g);
  const targetKcal = num(day?.target?.kcal);
  const targetProtein = num(day?.target?.protein_g);
  let line: string;
  if (noFoodNumbers(today)) {
    line = "What you've logged today is in Intake.";
  } else if (!entries.length && kcal === 0) {
    line = pickDayVariant(INTAKE_NOTHING_LOGGED_VARIANTS, today, "chat-ground-intake-empty");
  } else {
    const fmt = (n: number) => n.toLocaleString("en-US");
    const parts = [`${fmt(kcal)} kcal and ${protein} g protein`];
    if (remainingKcal != null && targetKcal != null) {
      const left = [`${fmt(Math.max(0, remainingKcal))} kcal`];
      if (remainingProtein != null) left.push(`${Math.max(0, remainingProtein)} g protein`);
      parts.push(`about ${left.join(" and ")} left of ${fmt(targetKcal)}`);
    }
    line = pickDayVariant(INTAKE_SERVER_LINE_VARIANTS, today, "chat-ground-intake")(parts.join(", "));
  }
  return {
    kcal,
    protein_g: protein,
    remaining_kcal: remainingKcal,
    remaining_protein_g: remainingProtein,
    target_kcal: targetKcal,
    target_protein_g: targetProtein,
    line,
  };
}

// ── a sentence with more than one claim ───────────────────────────────────────
const CLAIM_CLAUSE_BREAK = /(?:,\s+|;\s*|\s*[—–]\s*|\s+-\s+)(?:and\s+)?|\s+and\s+/i;

function splitClaims(
  unit: string,
  message: string | null | undefined
): Array<{ text: string; claim: StateClaim | null }> {
  return unit
    .trim()
    .split(CLAIM_CLAUSE_BREAK)
    .map((text) => text.trim())
    .filter(Boolean)
    .map((text) => ({ text, claim: classifySentence(text, message) }));
}

// The grounded clauses, rejoined as one plain sentence.
function joinClauses(clauses: readonly string[]): string {
  if (!clauses.length) return "";
  const body = clauses
    .map((c) => c.replace(/[.!;:,]+$/, ""))
    .join(", ")
    .trim();
  return body ? `${body.charAt(0).toUpperCase()}${body.slice(1)}.` : "";
}

// ── the schedule a reply states ──────────────────────────────────────────────
// Conservative by construction: only a line that PAIRS a weekday with a session in a
// list or "is" form ("Tuesday: Strength — Lower", "**Fri** — easy run + Upper Pull",
// "Wednesday is Pull") is read, only for a weekday whose date is unambiguous (this week
// from today on, or "next <weekday>"), and only a clear contradiction is corrected: a
// lower day said where the plan has an upper one, an upper day where it has the leg day,
// another plan day's own name, or a lift on a date the plan holds none. A suggestion, a
// what-if, a past day and a negation are never judged — those are not claims about
// what the week holds.
export const SCHEDULE_CORRECTION_VARIANTS: ReadonlyArray<(when: string, plan: string) => string> = [
  (when, plan) => `One correction from your plan: ${when} is ${plan}.`,
  (when, plan) => `To keep the week straight — on your plan, ${when} is ${plan}.`,
  (when, plan) => `Checking that against your plan: ${when} is actually ${plan}.`,
  (when, plan) => `A quick fix on the days: your plan has ${when} as ${plan}.`,
];

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const WEEKDAY_ABBR: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  tues: 2,
  wed: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  fri: 5,
  sat: 6,
};
// The weekday, its optional "next", a date aside, and the separator that makes the rest
// of the segment the day's session: a list colon/dash, "is", or "'s session is". The date
// aside is CAPTURED — "(Oct 30)" in group 3, ", Oct 30" / "10/30" in group 4 — because a
// line that names its date is a claim about THAT date, not about this week's weekday.
const SCHEDULE_HEAD = new RegExp(
  String.raw`(?:^|[\s*_>(•\-–—|])(next\s+|this\s+)?[*_]*(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)\b[*_]*\.?(?:\s*\(([^)]{0,24})\)|,?\s+((?:oct|nov|dec|jan|feb|mar|apr|may|jun|jul|aug|sep)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}\/\d{1,2}))?[*_]*\s*(?:[:—–]|-\s|=|\s+is\s+|['’]s\s+(?:session|lift|workout|lifting|strength(?:\s+day)?)\s+is\s+)`,
  "gi"
);
// A heading that opens a week's section ("Next week:", "**Next week**", "### This week
// (Oct 19–25)"): the weekday lines under it belong to that week until the next heading.
const WEEK_SECTION_HEADING = /^[\s#>*_•\-–—]*(next|this)\s+week\b[\s*_]*(?:\([^)]{0,40}\))?[\s*_]*(?::|$)/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] as const;

// The month and day a date aside names ("Oct 30", "October 30th", "10/30", "2026-10-30"),
// or null when the aside is not a date ("(travel day)").
function asideMonthDay(aside: string | undefined): { md: string; iso: string | null } | null {
  const text = String(aside ?? "")
    .trim()
    .toLowerCase();
  if (!text) return null;
  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return { md: `${iso[2]}-${iso[3]}`, iso: `${iso[1]}-${iso[2]}-${iso[3]}` };
  const pad = (n: number) => String(n).padStart(2, "0");
  const named = text.match(/\b([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/);
  if (named) {
    const month = MONTHS.indexOf(named[1] as (typeof MONTHS)[number]);
    const day = Number(named[2]);
    if (month >= 0 && day >= 1 && day <= 31) return { md: `${pad(month + 1)}-${pad(day)}`, iso: null };
  }
  const slashed = text.match(/\b(\d{1,2})\/(\d{1,2})\b/);
  if (slashed) {
    const month = Number(slashed[1]);
    const day = Number(slashed[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return { md: `${pad(month)}-${pad(day)}`, iso: null };
  }
  return null;
}
const SCHEDULE_SKIP_LINE =
  /\b(?:if|could|would|might|instead|rather|move|moving|moved|swap|swapping|swapped|shift|shifting|switch|switching|option|options|consider|prefer|suggest|suggests|maybe|perhaps|did|was|were|last|yesterday|logged|trained|done|completed|went|alternatively)\b|\?\s*$/i;
const SCHEDULE_CLAIM_END =
  /[.;!?(]|\b(?:keep|keeps|so|to|for|because|since|after|before|then|but|while|with|ahead|leaving|which|that|and\s+then|plus\s+recovery)\b/i;
const SCHEDULE_NEGATION = /\b(?:no|not|without|skip|skipping|off|nothing|zero)\b/i;
// The claim is read as PARTS ("Strength — Lower", "easy run + Upper Pull"), and a part
// names a session only as a whole: "lower" or "Lower B" is a day, "lower intensity" and
// "legs stay fresh" are not.
const CLAIM_PART_BREAK = /\s*(?:\+|&|\/|—|–|\s-\s|,|\band\b)\s*/i;
const LOWER_PART = /^(?:(?:heavy\s+)?lower(?:\s+(?:body|day|session|[ab12]))?|legs?(?:\s+day)?)$/;
const UPPER_PART =
  /^(?:upper(?:\s+(?:body|day|session|push|pull|back|[ab12]))?|push(?:\s+(?:day|[ab12]))?|pull(?:\s+(?:day|[ab12]))?)$/;
const LIFT_PART = /^(?:strength(?:\s+(?:day|session))?|lift(?:ing)?(?:\s+(?:day|session))?)$/;

function lowerName(name: string): boolean {
  return /\b(?:lower|legs?)\b/i.test(name);
}

function norm(text: string): string {
  return text.toLowerCase().replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
}

// The date a stated weekday names in this window, or null when it is ambiguous: a
// weekday already past this week (did they mean the one gone or next week's?) is never
// judged unless it says "next".
function weekdayDate(week: DatedWeek, dow: number, next: boolean): DatedWeekDay | null {
  const today = week.from;
  const nextMonday = addDaysISO(mondayOf(today), 7) ?? today;
  const pool = week.days.filter((d) => new Date(`${d.date}T00:00:00Z`).getUTCDay() === dow);
  if (next) return pool.find((d) => d.date >= nextMonday) ?? null;
  const first = pool[0] ?? null;
  return first && first.date < nextMonday ? first : null;
}

// The row a dated line names: exactly that date inside the dated window, and only when
// the weekday it is paired with is that date's own ("Fri Oct 30" over a Friday). A date
// outside the window, or a weekday that disagrees with its date, is not judged.
function statedDate(week: DatedWeek, dow: number, aside: { md: string; iso: string | null }): DatedWeekDay | null {
  const hits = week.days.filter((d) => (aside.iso ? d.date === aside.iso : d.date.slice(5) === aside.md));
  if (hits.length !== 1) return null;
  const day = hits[0];
  return new Date(`${day.date}T00:00:00Z`).getUTCDay() === dow ? day : null;
}

function datedWhenWords(date: string, weekday: string): string {
  const month = MONTHS[Number(date.slice(5, 7)) - 1] ?? "";
  return month ? `${weekday}, ${month.charAt(0).toUpperCase()}${month.slice(1)} ${Number(date.slice(8, 10))}` : weekday;
}

type ScheduleContradiction = { date: string; when: string; said: string; plan: string; sentence: string };

function planWords(day: DatedWeekDay): string {
  if (!day.lift) return "a day with no lifting session";
  return lowerName(day.lift.name) || day.lift.heavy_lower
    ? lowerName(day.lift.name)
      ? `${day.lift.name}, your leg day`
      : `${day.lift.name} (the leg day)`
    : day.lift.name;
}

/** Does the session this line pairs with `day` contradict what the plan holds then? */
function claimContradicts(claim: string, day: DatedWeekDay, names: readonly string[]): boolean {
  const said = norm(claim);
  if (!said || SCHEDULE_NEGATION.test(said)) return false;
  const parts = said
    .split(CLAIM_PART_BREAK)
    .map((part) => part.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ""))
    .filter(Boolean);
  const lift = day.lift;
  if (!lift) {
    // A lift said on a date the plan holds none — only when a part plainly names one.
    return parts.some(
      (part) => LIFT_PART.test(part) || LOWER_PART.test(part) || UPPER_PART.test(part) || names.includes(part)
    );
  }
  const actual = norm(lift.name);
  if (actual && (said.includes(actual) || parts.some((part) => part.includes(actual)))) return false;
  const actualLower = !!lift.heavy_lower || lowerName(lift.name);
  const saysLower = parts.some((part) => LOWER_PART.test(part));
  const saysUpper = parts.some((part) => UPPER_PART.test(part));
  if (saysLower && !saysUpper && !actualLower) return true;
  if (saysUpper && !saysLower && actualLower) return true;
  // Another plan day's own name, whole ("Push A" over Push B), never a fragment of this one's.
  return parts.some((part) => part !== actual && names.includes(part) && !actual.includes(part));
}

export function scheduleContradictions(
  reply: string,
  week: DatedWeek,
  isModelAuthored: (line: string) => boolean = () => true
): ScheduleContradiction[] {
  const names = [...new Set(week.days.map((d) => (d.lift ? norm(d.lift.name) : "")).filter((n) => n.length >= 3))];
  type Head = {
    line: string;
    dow: number;
    next: boolean;
    aside: { md: string; iso: string | null } | null;
    claim: string;
  };
  const heads: Head[] = [];
  // Which week the lines under a heading belong to ("Next week:" → next).
  let section: "this" | "next" | null = null;
  for (const line of String(reply ?? "").split("\n")) {
    const heading = line.match(WEEK_SECTION_HEADING);
    if (heading) section = heading[1].toLowerCase() === "next" ? "next" : "this";
    if (!line.trim() || !isModelAuthored(line) || SCHEDULE_SKIP_LINE.test(line)) continue;
    const found = [...line.matchAll(new RegExp(SCHEDULE_HEAD.source, SCHEDULE_HEAD.flags))];
    for (let i = 0; i < found.length; i++) {
      const head = found[i];
      const word = String(head[2] ?? "").toLowerCase();
      const full = WEEKDAYS.indexOf(word as (typeof WEEKDAYS)[number]);
      const dow = full >= 0 ? full : WEEKDAY_ABBR[word];
      if (dow == null) continue;
      // An abbreviation reads as a weekday only as a list head ("Tue:"), never in prose.
      if (full < 0 && !/[:—–=]|-\s/.test(head[0].slice(head[0].toLowerCase().lastIndexOf(word)))) continue;
      const start = (head.index ?? 0) + head[0].length;
      const end = i + 1 < found.length ? (found[i + 1].index ?? line.length) : line.length;
      const segment = line.slice(start, end);
      const cut = segment.search(SCHEDULE_CLAIM_END);
      const claim = (cut >= 0 ? segment.slice(0, cut) : segment).replace(/[,\s—–-]+$/, "");
      // "next Tuesday", "**Next Tuesday**:" — read off the words just before the weekday;
      // "this Tuesday" overrides a "Next week" section.
      const at = (head.index ?? 0) + head[0].toLowerCase().indexOf(word);
      const before = line.slice(Math.max(0, at - 10), at);
      const next = /\bnext[\s*_]*$/i.test(before) || (section === "next" && !/\bthis[\s*_]*$/i.test(before));
      heads.push({ line, dow, next, aside: asideMonthDay(head[3] ?? head[4]), claim });
    }
  }
  // The same weekday stated twice with no date to tell them apart (two Fridays in a
  // fortnight's list) — which one each means is a guess, so neither is judged.
  const undatedCount = new Map<string, number>();
  for (const h of heads) {
    if (h.aside) continue;
    const key = `${h.dow}:${h.next}`;
    undatedCount.set(key, (undatedCount.get(key) ?? 0) + 1);
  }
  const out: ScheduleContradiction[] = [];
  const seen = new Set<string>();
  for (const h of heads) {
    if (!h.aside && (undatedCount.get(`${h.dow}:${h.next}`) ?? 0) > 1) continue;
    const day = h.aside ? statedDate(week, h.dow, h.aside) : weekdayDate(week, h.dow, h.next);
    if (!day || seen.has(day.date) || !claimContradicts(h.claim, day, names)) continue;
    seen.add(day.date);
    const weekday = WEEKDAYS[h.dow].charAt(0).toUpperCase() + WEEKDAYS[h.dow].slice(1);
    out.push({
      date: day.date,
      when: h.aside ? datedWhenWords(day.date, weekday) : h.next ? `next ${weekday}` : weekday,
      said: h.claim.trim(),
      plan: planWords(day),
      sentence: h.line.trim(),
    });
  }
  return out;
}

// Plan-shaped writes that can move what a weekday holds: the reply may describe the
// week they make, so it is not held to the week as it stood.
const WEEK_MOVING_TYPES: ReadonlySet<string> = new Set<string>([
  "plan_restructure",
  "set_strength_schedule",
  "move_training",
  "set_endurance_schedule",
  "plan_activity",
  "change_planned_activity",
  "cancel_planned_activity",
  "trade_rest_day",
]);

function readWeek(ctx: GroundReplyContext, today: string): DatedWeek | null {
  if (ctx.week !== undefined) return ctx.week;
  try {
    return (ctx.readWeek ?? datedWeek)(today);
  } catch {
    return null;
  }
}

const MAX_SCHEDULE_CORRECTIONS = 3;

// ── outside-world claims ─────────────────────────────────────────────────────
// The chat can now be asked about the world beyond the athlete's data ("is there a cool
// spring half around Boston?"). A reply that names dated real-world specifics — events
// with dates, a registration status, an entry price — is only as good as where those came
// from. So the same last-word pass reads the reply for them, cheaply and conservatively:
//   - an ITEM is one line that pairs a named event ("B.A.A. Half Marathon", "Cape Cod
//     Marathon") with a calendar date, or names a registration status or an entry price
//     beside a named event;
//   - specifics need two items, or one carrying registration/price — a single named race
//     with its date is most often the athlete's own goal race, from DATA;
//   - sourced = at least one plausible http(s) link in the reply (isPlausibleSourceUrl,
//     the evidence firewall's own check: no placeholder domains, no localhost).
// A reply with specifics and no source gets ONE calm line under it saying the details were
// not verified — on a web turn because it did not cite, off one because it is memory. An
// ordinary coaching reply (the athlete's sessions, runs, food) has no named outside event
// and is never touched. The runtime asks the same question BEFORE shipping a non-web
// reply (outsideWorldReplyNeedsWeb) and prefers the one web re-run over the caveat.
const MONTH_WORD =
  "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const OUTSIDE_DATE_RE = new RegExp(
  [
    String.raw`\b${MONTH_WORD}\.?\s+\d{1,2}(?:st|nd|rd|th)?\b`,
    String.raw`\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH_WORD}\b`,
    String.raw`\b(?:early|mid|late)[- ]${MONTH_WORD}\b`,
    String.raw`\b${MONTH_WORD}\s+20\d\d\b`,
    String.raw`\b20\d\d-\d{2}-\d{2}\b`,
  ].join("|")
);
// Case-sensitive: one to five capitalized words before an event noun.
const NAMED_EVENT_RE =
  /\b((?:[A-Z][\w'.&-]*\s+){1,5})(Half[- ]Marathon|Marathon|Half|10K|5K|10k|5k|15K|Race|Run|Classic|Challenge|Festival|Triathlon|Ultra|Relay|Expo|Championships?)\b/g;
// Names that are training, not an event: "Long Run", "Easy Run", "Tempo Run", "Your Race".
const TRAINING_NAME_WORD =
  /^(?:long|easy|tempo|recovery|quality|key|upper|lower|push|pull|legs?|day|session|workout|your|my|our|the|a|an|this|next|last|interval|threshold|shakeout|steady|progression|fartlek|hill|base|zone|goal|race|weekend|morning|evening|sunday|monday|tuesday|wednesday|thursday|friday|saturday|today'?s?|tomorrow'?s?|easy-pace|aerobic|strides?)$/i;
const REGISTRATION_OR_PRICE_RE =
  /\bregistration\s+(?:is\s+|was\s+)?(?:open|opens?|closes?|closed|sold\s+out|fills?|filled|full)\b|\bsold\s+out\b|\b(?:entry|registration)\s+fees?\b|[$€£]\s?\d{2,4}\b/i;
const MEMORY_DISCLAIMER_RE = new RegExp(
  [
    String.raw`\bfrom\s+(?:my\s+)?memory\b`,
    String.raw`\b(?:can(?:no|['’])t|cannot|unable\s+to|not\s+able\s+to|no\s+way\s+to|don['’]?t\s+have\s+(?:a\s+way|the\s+ability|access)\s+to)\b[^.!?\n]{0,48}\b(?:web\s+search|search\s+(?:the\s+web|online|the\s+internet)|browse|the\s+internet|online|live\s+search|look\s+up\s+(?:\S+\s+){0,2}listings|current\s+listings)\b`,
    String.raw`\b(?:i\s+)?(?:don['’]?t|do\s+not)\s+have\s+(?:live|real[- ]time|internet|web|current)\s+access\b`,
    String.raw`\bas\s+of\s+my\s+(?:last\s+)?(?:knowledge|training|update)\b`,
    String.raw`\bmy\s+(?:training\s+data|knowledge\s+cutoff)\b`,
  ].join("|"),
  "i"
);
const LINK_RE = /https?:\/\/[^\s<>()\]]+/gi;

/**
 * A race the athlete already owns, from the turn's DATA: the live endurance goal
 * (`endurance_goal.event` / `.date`) and every race kept in `completed_races`. A reply
 * naming THESE ("Nice work closing out the Hartford Marathon on Nov 1… then we build toward
 * the Boston Half on Apr 12") is coaching, never an outside-world claim. The caller passes
 * them in (chatTurns.ts chatTurnOwnRaces) so this module stays a pure read of the reply.
 */
export interface OwnRaceRef {
  name?: string | null;
  /** YYYY-MM-DD. */
  date?: string | null;
}

// Generic words carry no identity: "Boston Half Marathon" and "the Boston Half" are one race.
const EVENT_GENERIC_WORD =
  /^(?:the|a|an|of|and|marathon|race|run|classic|challenge|festival|championships?|series|annual|presented|by|official|road|city|international|intl)$/;
// Distance words that must agree: the Boston Half is not the Boston Marathon.
const EVENT_DISTANCE_WORD = /^(?:half|5k|10k|15k|ultra|relay|triathlon|50k|100k|mile)$/;

function eventTokens(name: string): { key: string[]; distance: string[] } {
  const words = name
    .toLowerCase()
    .replace(/[.'’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return {
    key: words.filter((w) => !EVENT_GENERIC_WORD.test(w) && !EVENT_DISTANCE_WORD.test(w)),
    distance: words.filter((w) => EVENT_DISTANCE_WORD.test(w)).sort(),
  };
}

function sameEventName(replyName: string, ownName: string): boolean {
  const a = eventTokens(replyName);
  const b = eventTokens(ownName);
  if (!a.key.length || !b.key.length) return false;
  if (a.distance.join(" ") !== b.distance.join(" ")) return false;
  // The reply may shorten the name ("Hartford Marathon" for "Eversource Hartford Marathon").
  return a.key.every((w) => b.key.includes(w));
}

const MONTH_INDEX: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
// Month/day pairs a line names ("Nov 1", "12 April", "2027-04-12"), as "M-D".
function lineMonthDays(line: string): string[] {
  const out: string[] = [];
  const monthOf = (word: string) => MONTH_INDEX[word.slice(0, 3).toLowerCase()];
  for (const m of line.matchAll(new RegExp(String.raw`\b(${MONTH_WORD})\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b`, "g"))) {
    const month = monthOf(m[1] ?? "");
    if (month) out.push(`${month}-${Number(m[2])}`);
  }
  for (const m of line.matchAll(new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(${MONTH_WORD})\b`, "g"))) {
    const month = monthOf(m[2] ?? "");
    if (month) out.push(`${month}-${Number(m[1])}`);
  }
  for (const m of line.matchAll(/\b20\d\d-(\d{2})-(\d{2})\b/g)) out.push(`${Number(m[1])}-${Number(m[2])}`);
  return out;
}

function ownMonthDay(date: string | null | undefined): string | null {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(String(date ?? ""));
  return m ? `${Number(m[1])}-${Number(m[2])}` : null;
}

function outsideEventNames(line: string): string[] {
  const names: string[] = [];
  for (const match of line.matchAll(NAMED_EVENT_RE)) {
    const words = String(match[1] ?? "").trim().split(/\s+/);
    if (words.some((word) => !TRAINING_NAME_WORD.test(word.replace(/[^\w'-]/g, "")))) names.push(match[0]);
  }
  return names;
}

/**
 * The line names an outside event that is not one of the athlete's own races. A line whose
 * every named event is an own race by name, or whose every date is an own race's date, is
 * the athlete's own calendar.
 */
function namesOutsideEvent(line: string, ownRaces: readonly OwnRaceRef[] = []): boolean {
  const names = outsideEventNames(line);
  if (!names.length) return false;
  if (!ownRaces.length) return true;
  const ownNames = ownRaces.map((race) => String(race.name ?? "").trim()).filter(Boolean);
  if (names.every((name) => ownNames.some((own) => sameEventName(name, own)))) return false;
  const ownDays = new Set(ownRaces.map((race) => ownMonthDay(race.date)).filter((d): d is string => d != null));
  const days = lineMonthDays(line);
  if (ownDays.size && days.length && days.every((day) => ownDays.has(day))) return false;
  return true;
}

export interface OutsideWorldReplyRead {
  /** Lines pairing a named outside event with a date, a registration status or a price. */
  items: number;
  /** The reply makes dated outside-world claims (two items, or one with registration/price). */
  specifics: boolean;
  /** At least one plausible http(s) source link. */
  sourced: boolean;
  /** The reply says it answered from memory or could not search ("I can't run a live web search"). */
  memory_disclaimer: boolean;
}

/** What the outside-world reads know about the turn beyond the reply itself. */
export interface OutsideWorldTurn {
  /** The athlete's message this turn: an outside-world one (the routing detector) licenses a content read. */
  message?: unknown;
  /** The athlete's own races from the turn's DATA: never counted as outside-world items. */
  ownRaces?: readonly OwnRaceRef[];
}

/**
 * Read a reply for dated outside-world claims, their sources, and a from-memory disclaimer.
 * Lines naming only the athlete's own races (`ownRaces`) are not items.
 */
export function readOutsideWorldReply(reply: unknown, turn: OutsideWorldTurn = {}): OutsideWorldReplyRead {
  const text = String(reply ?? "");
  const ownRaces = turn.ownRaces ?? [];
  let items = 0;
  let priced = false;
  for (const line of text.split("\n")) {
    if (!line.trim() || !namesOutsideEvent(line, ownRaces)) continue;
    const reg = REGISTRATION_OR_PRICE_RE.test(line);
    if (OUTSIDE_DATE_RE.test(line) || reg) items++;
    if (reg) priced = true;
  }
  const links = [...text.matchAll(LINK_RE)].map((m) => m[0].replace(/[.,;:!?'"]+$/, ""));
  return {
    items,
    specifics: items >= 2 || (items >= 1 && priced),
    sourced: links.some((url) => isPlausibleSourceUrl(url)),
    memory_disclaimer: MEMORY_DISCLAIMER_RE.test(text),
  };
}

/**
 * The athlete's message asked about the outside world: the routing detector
 * (chatMessageWantsCurrentResearch), read over the text without its links, since a pasted
 * link alone is a page Cairn already fetched.
 */
function messageAsksOutsideWorld(message: unknown): boolean {
  const text = String(message ?? "").replace(/https?:\/\/\S+/gi, " ");
  return chatMessageWantsCurrentResearch(text);
}

/**
 * On a turn that did NOT search: does this reply want the one web re-run instead of being
 * shipped? It said it answered from memory / could not search, or, on a turn whose MESSAGE
 * was about the outside world, it states dated outside-world specifics with no source. A
 * coaching reply that names the athlete's own races ("closing out the Hartford Marathon on
 * Nov 1, then the Boston Half on Apr 12") is never re-run: the message gate keeps an
 * ordinary turn's reply content out of it, and `ownRaces` keeps those lines from counting.
 * (The model's explicit `{"web_search":…}` request is read separately and always honoured.)
 */
export function outsideWorldReplyNeedsWeb(reply: unknown, turn: OutsideWorldTurn = {}): boolean {
  const read = readOutsideWorldReply(reply, turn);
  if (read.memory_disclaimer) return true;
  return read.specifics && !read.sourced && messageAsksOutsideWorld(turn.message);
}

export const OUTSIDE_WORLD_UNSOURCED_VARIANTS: readonly string[] = [
  "I couldn't attach sources to these details, so treat the dates and details as unconfirmed until you check the organiser's own page.",
  "These details came without a source, so please confirm the dates and registration on the organiser's own page before you plan around them.",
  "I couldn't link a source for these, so take the dates as unconfirmed and check the organiser's own page first.",
];
export const OUTSIDE_WORLD_UNVERIFIED_VARIANTS: readonly string[] = [
  "I couldn't check these details online just now, so treat the dates and names as unconfirmed until you see them on the organiser's own page.",
  "These details are from memory, not a live search, so please confirm them on the organiser's own page before you plan around them.",
  "I couldn't verify these online just now, so take the dates and details as unconfirmed and check the organiser's own page first.",
];

/**
 * One calm line under a reply that states dated outside-world specifics with no source; null
 * when none is owed. Owed only where the turn was about the outside world: it ran (or
 * wanted to run) on the web, the athlete's message asked about the world, or the reply
 * itself says it answered from memory. Lines naming the athlete's own races never count.
 */
export function outsideWorldCaveat(
  reply: unknown,
  web: OutsideWorldMode = "off",
  today: string = localDateISO(),
  turn: OutsideWorldTurn = {}
): { line: string; note: GroundingNote } | null {
  const read = readOutsideWorldReply(reply, turn);
  if (!read.specifics || read.sourced) return null;
  if (web === "off" && !read.memory_disclaimer && !messageAsksOutsideWorld(turn.message)) return null;
  const set = web === "searched" ? OUTSIDE_WORLD_UNSOURCED_VARIANTS : OUTSIDE_WORLD_UNVERIFIED_VARIANTS;
  // Said once: a reply that already carries one of the lines is not told twice.
  const text = String(reply ?? "");
  if ([...OUTSIDE_WORLD_UNSOURCED_VARIANTS, ...OUTSIDE_WORLD_UNVERIFIED_VARIANTS].some((line) => text.includes(line))) return null;
  return {
    line: pickDayVariant(set, today, "chat-ground-outside-world"),
    note: { kind: "outside_world", web, specifics: read.items },
  };
}

// ── "only for today" ─────────────────────────────────────────────────────────
// A change ends today only when its rows carry an end date (`until`). One that landed
// without it stays, and one queued for a later day was never today's. Any change of the
// day itself, or any row that does end, leaves the sentence alone: it may mean that one.
function planChangeStays(applied: readonly AppliedEntry[]): boolean {
  if (applied.some((entry) => entry.type === "today_session" && landed(entry))) return false;
  const changes = applied.filter((entry) => entry.type === "plan_update" && landed(entry));
  return (
    changes.length > 0 &&
    changes.every((entry) => {
      const result = (entry.result ?? {}) as Record<string, unknown>;
      if (result.scheduled === true) return true;
      const rows = Array.isArray(result.applied) ? result.applied : [];
      return result.persisted === true && rows.length > 0 && rows.every((row) => !row?.until);
    })
  );
}
const FOR_TODAY = String.raw`(?:(?:only|just)\s+(?:for\s+)?today|(?:for\s+)?today\s+only)\b`;
const CHANGE_IS_FOR_TODAY = new RegExp(
  String.raw`(?<!\bif\s)\b(?:this|that|it|(?:the|this|that)\s+(?:swap|change|edit))(?:['’]s|\s+(?:is|applies|counts|lasts|holds|stays))\s+${FOR_TODAY}`,
  "i"
);
const CHANGED_FOR_TODAY = new RegExp(String.raw`(?<!\bnot)[\s,]+${FOR_TODAY}`, "i");
const GOES_BACK = /\b(?:goes|go|returns?|is|be)\s+back\s+to\b|\breturns?\s+to\b/i;

// ── the pass ─────────────────────────────────────────────────────────────────
const RECEIPT_JOIN = "\n\n";

export function groundReply(input: { reply: string; applied: readonly AppliedEntry[]; ctx?: GroundReplyContext }): {
  reply: string;
  notes: GroundingNote[];
} {
  const reply = String(input.reply ?? "");
  const applied = input.applied ?? [];
  const ctx = input.ctx ?? {};
  const today = ctx.today ?? localDateISO();
  const proposed = ctx.proposedReply == null ? null : String(ctx.proposedReply);
  const notes: GroundingNote[] = [];
  // Only the model's own words are judged; a receipt a reconciler wrote is the server's.
  const modelAuthored = (unit: string) => proposed == null || proposed.includes(unit.trim());

  // The intake backstop runs only where the food reconciler did not: no food landed.
  const foodLanded = applied.some((entry) => FOOD_TYPES.has(entry.type) && !entry.error);
  let dayTruth: ReturnType<typeof readDayTruth> | undefined;
  const truth = () => {
    if (dayTruth === undefined) dayTruth = foodLanded ? null : readDayTruth(ctx, today);
    return dayTruth;
  };
  const mentionsFigures = /\d[\d,]*\s*(?:k?cals?\b|calories\b|g\s*(?:of\s+)?protein\b)/i.test(reply);

  // Within ONE clause the classes are readings of a single claim ("Logged your lunch" is
  // both a food and a log claim), so any landed reading — or a landed capture of what the
  // clause names — grounds it.
  // Today's session as Today serves it, read once and only when a sentence asks.
  let sessionState: TodaySessionState | undefined;
  const todayState = (): TodaySessionState => (sessionState ??= (ctx.readTodaySession ?? readTodaySessionState)(today));
  let noLifting: boolean | undefined;
  const onFileAsNotLifting = () => (noLifting ??= (ctx.readNoLifting ?? statesNoLifting)());
  // "You're lifting Monday" is true of someone with a plan, whatever an old note says.
  const knownNotToLift = () => onFileAsNotLifting() && (ctx.readNoLifting != null || doesNotLift());
  const liftingLanded = liftingFactLanded(applied);
  const liftingSubject = liftingIsTheSubject(applied, ctx, onFileAsNotLifting);
  const factSaid = (text: string) => (liftingSubject ? liftingFactSaid(text, ctx.message) : null);
  // A clause that states the lifting fact as it now stands on file, saved or repeated.
  const liftingTrue = (text: string) => {
    const said = factSaid(text);
    return said === "none" ? onFileAsNotLifting() : said === "lifts" && liftingLanded === "lifts";
  };
  let liftingCorrected = false;
  let foodRead: any;
  const foodGrounded = (text: string) => {
    if (foodPutBack(applied)) return true;
    if (applied.some((entry) => (FOOD_TYPES.has(entry.type) || FOOD_SIDE_TYPES.has(entry.type)) && landed(entry))) return true;
    // An entry from earlier answers "did you log it?", "it's already in" and a sentence that
    // describes the log to someone who was not logging food; it never makes a fresh "logged" true.
    const asked = /\?|^\s*(?:did|have|has|is|was|are|were)\b/i.test(String(ctx.message ?? ""));
    const describesLog =
      ON_THE_LOG.test(text) ||
      /\byou(?:['’]ve|\s+have)\s+(?:got\s+)?(?:[\w'’,-]+\s+){1,8}logged\b/i.test(text) || /\b(?:is|are)\s+(?:still\s+)?(?:logged|recorded|saved)\b/i.test(text);
    const speaksOfEarlier = /\b(?:already|earlier)\b/i.test(text) || (describesLog && !messageLogsFood(ctx.message));
    if (!asked && !speaksOfEarlier) return false;
    try {
      foodRead ??= (ctx.readDay ?? ((date: string) => flexedDayIntake(date)))(today);
    } catch {
      return true; // an unreadable day contradicts nobody
    }
    return dayHoldsFood(text, ctx.message, foodRead);
  };
  // What the server holds, read once and only when a sentence speaks of it.
  let heldState: ServerState | null | undefined;
  const serverState = (): ServerState | null => {
    if (heldState === undefined)
      heldState =
        ctx.serverState !== undefined
          ? ctx.serverState
          : withHeard((ctx.readState ?? readServerState)(ctx.before, ctx.rungsAsked ?? [], today), ctx.factKept === true || ctx.rungsRefused === true);
    return heldState;
  };
  let heldWeek: DatedWeek | null | undefined;
  const week = (): DatedWeek | null => {
    if (heldWeek === undefined) heldWeek = readWeek(ctx, today);
    return heldWeek;
  };
  let heldAllergies: string | null | undefined;
  const allergies = (): string | null => {
    if (heldAllergies === undefined) {
      try {
        heldAllergies = getProfile()?.allergies ?? null;
      } catch {
        heldAllergies = null;
      }
    }
    return heldAllergies ?? null;
  };
  const looksBack = asksIfDone(ctx.message) || ONLY_THANKS.test(String(ctx.message ?? "").trim());
  const appliedFor = (text: string): readonly AppliedEntry[] =>
    ctx.earlier?.length && (looksBack || SPEAKS_OF_EARLIER.test(text)) ? [...applied, ...ctx.earlier] : applied;
  const serverClaims = (text: string, topic: ServerClaimKind | null = null) => {
    const read: ServerClaimContext = {
      applied: appliedFor(text),
      landed,
      state: serverState,
      week,
      allergies,
      logHolds: (named) => {
        try {
          foodRead ??= (ctx.readDay ?? ((date: string) => flexedDayIntake(date)))(today);
          return foodRead ? dayHoldsFood(named, null, foodRead) : null;
        } catch {
          return null;
        }
      },
      message: ctx.message,
      earlier: ctx.earlier,
      today,
    };
    return readServerClaims(text, read, topic);
  };
  const soOnTheServer = (c: StateClaim, text: string) => {
    if (!c.classes.every((cls) => SETTLED_BY_STATE.has(cls))) return false;
    const { claims: said, clauses } = serverClaims(text);
    if (!said.length || !said.every((one) => one.so && !one.by_write)) return false;
    // One true part never vouches for another: "I've lightened today's session and dropped the squats."
    return clauses.every((part) => said.some((one) => one.text === part) || !classifySentence(part, ctx.message));
  };
  const missedFoods = new Set<string>();
  const claimGrounded = (c: StateClaim, text: string) => {
    if (c.foodRecord) {
      if (!foodGrounded(text)) return false;
      for (const food of foodsMissedByLanding(text, ctx.message, applied)) missedFoods.add(food);
      return true;
    }
    return otherClaimGrounded(c, text);
  };
  const otherClaimGrounded = (c: StateClaim, text: string) =>
    liftingTrue(text) ||
    (ctx.factKept === true &&
      ((c.classes.includes("memory") && oneClaim(text)) ||
        (c.classes.includes("plan") && notesKeptFact(text)) ||
        (c.classes.includes("log") && oneClaim(text) && !SUBJECT_TYPES.some(([names]) => names.test(text))))) ||
    // What else the sentence says does not make its outing so.
    (!(c.classes.includes("outing") && outingWrong(text, appliedFor(text), ctx.message)) &&
      (c.classes.some((cls) => classGrounded(cls, appliedFor(text), ctx, text, todayState)) ||
        subjectGrounded(text, applied) ||
        soOnTheServer(c, text)));
  const corrected = new Set<ClaimClass>();
  let intakeDropped = false;
  let changed = false;
  let topic: ServerClaimKind | null = null;
  const targetMoved = () =>
    serverState()?.target_changed === true && !applied.some((entry) => (entry.result as Record<string, unknown> | undefined)?.protein_held === true);
  const untrueLine = (one: ServerClaim, cls: ClaimClass, sentence: string): string =>
    one.kind === "allergy"
      ? ALLERGY_CLAIM_UNGROUNDED
      : one.kind === "meal_plan"
      ? MEAL_PLAN_CLAIM_UNGROUNDED
      : one.kind === "load_limit"
      ? LOAD_LIMIT_CLAIM_UNGROUNDED
      : one.kind === "target"
      ? targetHoldsLine(one, serverState(), ctx.message, today, targetMoved())
      : one.kind === "care"
      ? pickDayVariant(RECORD_CLAIM_UNGROUNDED_VARIANTS, today, "chat-ground-record")
      : one.kind === "recovery" && one.off
      ? pickDayVariant(RECOVERY_WEEK_STANDS_VARIANTS, today, "chat-ground-recovery-stands")
      : honestSentence(cls, { sentence, classes: [cls], goal: null }, today, applied, todayState, ctx.message);
  const stays = planChangeStays(applied);
  let saidStays = false;
  const outcome = liftsByOutcome(applied);
  const liftCorrected = new Set<string>();
  // The server's own lines already in the reply: a refusal said there is not said twice.
  const serverSaid = liftKey(reply.split("\n").filter((line) => line.trim() && !modelAuthored(line)).join(" "));
  const liftClaim = (unit: string): { lift: string; line: string } | null => {
    if (unit.trim().endsWith("?") || !saysLiftChanged(unit)) return null;
    const said = liftKey(unit);
    const first = (lifts: string[]) =>
      lifts.filter((lift) => said.includes(liftKey(lift))).sort((a, b) => said.indexOf(liftKey(a)) - said.indexOf(liftKey(b)))[0];
    const refused = first(outcome.refused);
    if (refused) {
      const told = outcome.refused.some((lift) => serverSaid.includes(liftKey(lift)));
      return { lift: refused, line: told ? "" : pickDayVariant(LIFT_CHANGE_REFUSED_VARIANTS, today, "chat-ground-lift-refused")(refused) };
    }
    const oneDay = SAYS_LASTING.test(unit) && !TODAY_WORDS.test(unit) ? first(outcome.oneDay) : undefined;
    return oneDay ? { lift: oneDay, line: pickDayVariant(LIFT_CHANGE_ONE_DAY_VARIANTS, today, "chat-ground-lift-one-day")(oneDay) } : null;
  };
  const equipmentUnsettled = applied.some(
    (entry) => entry.type === "set_equipment" && (!!entry.error || /\?$/.test(String((entry.result as any)?.sentence ?? "")))
  );
  const lines = reply.split("\n").map((line) => {
    if (!line.trim()) return line;
    const kept: string[] = [];
    let touched = false;
    for (const unit of unitsOf(line)) {
      if (!modelAuthored(unit)) {
        kept.push(unit);
        continue;
      }
      if (stays && !unit.trim().endsWith("?")) {
        const whole = CHANGE_IS_FOR_TODAY.test(unit) || (saidStays && GOES_BACK.test(unit));
        const act = !whole && CHANGED_FOR_TODAY.test(unit) && classifySentence(unit, ctx.message)?.classes.includes("plan");
        if (whole || act) {
          notes.push({ kind: "claim", class: "plan", sentence: unit.trim() });
          touched = true;
          if (act) kept.push(unit.replace(CHANGED_FOR_TODAY, "").trim());
          if (!saidStays) kept.push(pickDayVariant(PLAN_CHANGE_STAYS_VARIANTS, today, "chat-ground-plan-stays"));
          saidStays = true;
          continue;
        }
      }
      const ofLift = liftClaim(unit);
      if (ofLift) {
        notes.push({ kind: "claim", class: "plan", sentence: unit.trim() });
        touched = true;
        if (ofLift.line && !liftCorrected.has(ofLift.lift)) kept.push(ofLift.line);
        liftCorrected.add(ofLift.lift);
        continue;
      }
      // "I've dropped your row goal" is judged against the goals on file (chatStrengthGoal.ts);
      // a true one never vouches for what else its sentence claims.
      const liftGoal = readStrengthGoalClaim(unit, appliedFor(unit), ctx.message, ctx.factKept ? null : ctx.coachSaid);
      if (liftGoal && !liftGoal.so) {
        notes.push({ kind: "claim", class: "goal", sentence: unit.trim() });
        touched = true;
        if (liftGoal.line && !kept.includes(liftGoal.line)) kept.push(liftGoal.line);
        continue;
      }
      if (liftGoal && !classifySentence(withoutStrengthGoalClaim(unit), ctx.message)) {
        kept.push(unit);
        continue;
      }
      const lifting = factSaid(unit);
      if (lifting && (lifting === "none" ? !onFileAsNotLifting() : knownNotToLift())) {
        notes.push({ kind: "claim", class: "memory", sentence: unit.trim() });
        touched = true;
        if (!liftingCorrected) {
          liftingCorrected = true;
          kept.push(
            pickDayVariant(
              lifting === "none" ? LIFTING_NONE_UNGROUNDED_VARIANTS : LIFTING_YES_UNGROUNDED_VARIANTS,
              today,
              `chat-ground-lifting-${lifting}`
            )
          );
        }
        continue;
      }
      const held = serverClaims(unit, topic);
      topic = held.topic;
      const untrue = held.claims.filter((one) => !one.so);
      if (untrue.length) {
        touched = true;
        // "Done." over a line that says it isn't would argue with itself.
        while (kept.length && /^[\s*_]*(?:done|all\s+(?:set|done|sorted)|sorted|set|you['’]re\s+all\s+set|consider\s+it\s+done|it['’]s\s+done)[.!*_\s]*$/i.test(kept[kept.length - 1])) kept.pop();
        const firstFalse = held.clauses.indexOf(untrue[0].text);
        // What else the sentence says stays when it is true: a landed claim anywhere in it,
        // or words of their own before the false part.
        const keep = held.clauses.filter((text, i) => {
          if (untrue.some((one) => one.text === text)) return false;
          if (held.claims.some((one) => one.text === text)) return true;
          const own = classifySentence(text, ctx.message);
          return own ? claimGrounded(own, text) : i < firstFalse && text.split(/\s+/).length >= 4 && !/^(?:done|sorted|you['’]re\s+all\s+set)\b/i.test(text);
        });
        const head = joinClauses(keep);
        if (head) kept.push(head);
        for (const one of untrue) {
          const cls = SERVER_CLAIM_CLASS[one.kind];
          notes.push({ kind: "claim", class: cls, sentence: unit.trim() });
          // The server's own sentence already asks about it, or says nothing was kept.
          if (one.kind === "load_limit" && equipmentUnsettled) continue;
          if (corrected.has(cls) || classAlreadySpoken(cls, reply, ctx, applied)) continue;
          corrected.add(cls);
          kept.push(untrueLine(one, cls, unit.trim()));
        }
        continue;
      }
      const claim = classifySentence(unit, ctx.message);
      // Two or more separable claims in one sentence are judged clause by clause: the
      // grounded one stays word for word, the ungrounded one gets its honest sentence.
      // "I've updated today's session and logged your lunch" over a lone log_food keeps
      // "Logged your lunch." and says the plan has not changed.
      const split = claim ? splitClaims(unit, ctx.message) : null;
      if (split && split.filter((c) => c.claim).length >= 2) {
        const judged = split.map((c) => ({ ...c, grounded: !c.claim || claimGrounded(c.claim, c.text) }));
        if (judged.some((c) => !c.grounded)) {
          const keptClauses: string[] = [];
          const honest: string[] = [];
          let lastClaimGrounded = true;
          for (const c of judged) {
            if (!c.claim) {
              // A clause with no claim of its own rides with the claim before it.
              if (lastClaimGrounded) keptClauses.push(c.text);
              continue;
            }
            const cls = c.grounded
              ? undefined
              : CLASS_ORDER.find(
                  (candidate) =>
                    c.claim?.classes.includes(candidate) && !classAlreadySpoken(candidate, reply, ctx, applied)
                );
            lastClaimGrounded = c.grounded || !cls;
            if (!cls || !c.claim) {
              keptClauses.push(c.text);
              continue;
            }
            notes.push({ kind: "claim", class: cls, sentence: c.claim.sentence });
            if (!corrected.has(cls)) {
              corrected.add(cls);
              honest.push(honestSentence(cls, c.claim, today, applied, todayState, ctx.message));
            }
          }
          if (honest.length || keptClauses.length < judged.length) {
            touched = true;
            const head = joinClauses(keptClauses);
            kept.push(...[head, ...honest].filter(Boolean));
            continue;
          }
        }
      } else if (claim && !claimGrounded(claim, claim.sentence)) {
        // "I'm saving that with your equipment", over the server's own sentence that nothing is
        // kept until they answer: that sentence stands alone.
        if (
          equipmentUnsettled &&
          claim.classes.every((c) => c === "log" || c === "memory") &&
          (THEIR_EQUIPMENT.test(unit) || SAVED_THAT.test(unit) || LOGGED_THAT.test(unit))
        ) {
          notes.push({ kind: "claim", class: claim.classes[0], sentence: claim.sentence });
          touched = true;
          continue;
        }
        const cls = CLASS_ORDER.find(
          (candidate) => claim.classes.includes(candidate) && !classAlreadySpoken(candidate, reply, ctx, applied)
        );
        if (cls) {
          notes.push({ kind: "claim", class: cls, sentence: claim.sentence });
          touched = true;
          // One honest sentence per class; a second false claim of the same class goes.
          if (!corrected.has(cls)) {
            corrected.add(cls);
            kept.push(honestSentence(cls, claim, today, applied, todayState, ctx.message));
          }
          continue;
        }
        // The session receipt already says why today's session did not land (a started
        // day, no plan day to open): the false "it's built" goes, with no second line.
        const sessionCls = claim.classes.find((c) => c === "session" || c === "session_state");
        if (sessionCls && classAlreadySpoken(sessionCls, reply, ctx, applied)) {
          notes.push({ kind: "claim", class: sessionCls, sentence: claim.sentence });
          touched = true;
          continue;
        }
      }
      if (mentionsFigures && !foodLanded) {
        const day = truth();
        if (day && sentenceMisstatesDay(unit, day)) {
          notes.push({ kind: "intake", sentence: unit.trim(), server_kcal: day.kcal });
          intakeDropped = true;
          touched = true;
          continue;
        }
      }
      kept.push(unit);
    }
    if (!touched) return line;
    changed = true;
    return kept.length ? kept.join(" ") : null;
  });
  let out = changed
    ? lines
        .filter((line): line is string => line !== null)
        .join("\n")
        .replace(/\n{3,}/g, RECEIPT_JOIN)
        .trim()
    : reply;
  // A removal that fits two entries: nothing was removed, and the reply asks which one.
  const which = applied.map((entry) => (entry.result as any)?.which).find((ask) => typeof ask === "string");
  if (which) {
    const said = notes.some((note) => note.kind === "claim" && note.class === "food");
    if (said || !/\?/.test(out)) {
      notes.push({ kind: "claim", class: "food", sentence: which });
      const honest = said ? FOOD_CLAIM_UNGROUNDED_VARIANTS.find((line) => out.includes(line)) : undefined;
      out = honest ? out.replace(honest, which) : out ? `${out}${RECEIPT_JOIN}${which}` : which;
      changed = true;
    }
  }
  if (missedFoods.size) {
    const line = pickDayVariant(FOOD_NOT_LOGGED_VARIANTS, today, "chat-ground-food-missed")([...missedFoods].join(" or the "));
    notes.push({ kind: "claim", class: "food", sentence: line });
    out = `${out}${RECEIPT_JOIN}${line}`;
    changed = true;
  }
  const day = intakeDropped ? truth() : null;
  if (day) out = out ? `${out}${RECEIPT_JOIN}${day.line}` : day.line;
  const schedule = groundSchedule(out, applied, ctx, today, modelAuthored, week);
  if (schedule.notes.length) {
    notes.push(...schedule.notes);
    out = out ? `${out}${RECEIPT_JOIN}${schedule.line}` : schedule.line;
    changed = true;
  }
  // Dated outside-world specifics with no source: one calm line under the prose.
  const outside = out
    ? outsideWorldCaveat(out, ctx.web ?? "off", today, { message: ctx.message, ownRaces: ctx.ownRaces ?? [] })
    : null;
  if (outside) {
    notes.push(outside.note);
    out = `${out}${RECEIPT_JOIN}${outside.line}`;
    changed = true;
  }
  return changed ? { reply: out, notes } : { reply, notes };
}

// The weekday→session lines of a reply held to the dated week: one calm sentence per
// contradicted day, appended after the prose (the line itself is the model's and stays,
// so the correction reads as a correction rather than a silent rewrite).
function groundSchedule(
  reply: string,
  applied: readonly AppliedEntry[],
  ctx: GroundReplyContext,
  today: string,
  modelAuthored: (unit: string) => boolean,
  readTheWeek: () => DatedWeek | null
): { notes: GroundingNote[]; line: string } {
  const none = { notes: [] as GroundingNote[], line: "" };
  // The week is read only for a reply that actually pairs a weekday with something.
  if (!new RegExp(SCHEDULE_HEAD.source, "i").test(reply)) return none;
  if (applied.some((entry) => WEEK_MOVING_TYPES.has(entry.type) && landed(entry))) return none;
  if ((ctx.drafts ?? []).some((draft: any) => Array.isArray(draft?.parsed?.days))) return none;
  const week = readTheWeek();
  if (!week?.days.length) return none;
  const found = scheduleContradictions(reply, week, modelAuthored).slice(0, MAX_SCHEDULE_CORRECTIONS);
  if (!found.length) return none;
  const lines = found.map((c, i) =>
    pickDayVariant(SCHEDULE_CORRECTION_VARIANTS, today, `chat-ground-schedule:${i}`)(c.when, c.plan)
  );
  return {
    notes: found.map((c) => ({
      kind: "schedule" as const,
      sentence: c.sentence,
      date: c.date,
      said: c.said,
      plan: c.plan,
    })),
    line: lines.join(" "),
  };
}
