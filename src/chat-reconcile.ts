// Reply reconcilers — the athlete-facing truth about what did and did not happen on a
// chat turn, extracted verbatim from chatTurns.ts. Each one takes the model's prose plus
// the server's own record of what was applied, and returns the reply the athlete actually
// sees: a receipt appended under truthful prose, or an honest correction replacing a
// false claim. The refusal VARIANT sets they rotate through live here too.
//
// chatTurns.ts re-exports every public name below, so existing importers are unchanged.
import type { KeptSets } from "./repo/plan-adaptations.js";
import { CHANGE_KEPT_VARIANTS, CHANGE_OVER_VARIANTS, KEPT_SETS_VARIANTS, PERMANENT_QUESTION_VARIANTS, WHICH_SWAP_VARIANTS, withoutKeepClaims, withoutKeepQuestions } from "./chat-listed-swap.js";
import * as repo from "./repo.js";
import type { ChatActionType, MisfiledCaptureNote } from "./chatActions.js";
import {
  hasExplicitPlanEditIntent,
  hasExplicitRunEditIntent,
  hasExplicitStrengthObjectiveIntent,
  messageAsksForAnswer,
} from "./chat-intent.js";
import { hasFoodEvidence } from "./chatRouting.js";
import { withoutStrengthGoalClaim } from "./chatStrengthGoal.js";
import { foodNumbersGuardedNow, withoutOwnBusiness } from "./chatServerClaims.js";
import { pickDayVariant } from "./repo/brain/day-read-rules.js";
import { withoutOwnQuestions } from "./repo/food-care-ask.js";
import type { StoredRun } from "./repo/run-edit.js";
import { proteinInsistWords } from "./repo/protein-origin.js";
import { flexedDayIntake } from "./repo/day-intake.js";
import { distanceUnitSaid, distanceWords } from "./repo/display-words.js";
import { weeklyRunPlan } from "./repo/run-progression.js";
import { athleteUnits } from "./repo/settings.js";
import { localDateISO } from "./repo/shared.js";
import { isoDow, runDayWords, WEEKDAY_NAMES } from "./repo/profile.js";
import { describeLandingDay } from "./domain/brain/structure-request.js";
import { brainChangeReceipt, isBrainChangeKind } from "./domain/brain/changes-feed.js";
import { qualityWords } from "./domain/training/stated-input.js";
import { getBrainDecision } from "./repo/brain-decisions.js";
import { receiptFromDailySession } from "./repo/change-receipt.js";
import type { ChangeReceipt } from "./contracts/change-receipt.js";

export function recordOrNull(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function describeRun(run: StoredRun | null | undefined): string {
  if (!run) return "that run";
  const trim = (value: number) => String(Math.round(value * 100) / 100);
  const dose =
    run.target_distance_km != null
      ? `${trim(run.target_distance_km)} km`
      : run.target_duration_min != null
        ? `${trim(run.target_duration_min)} min`
        : null;
  return [run.label, dose, run.target_zone].filter(Boolean).join(" · ");
}

function replyClaimsPlanSuccess(reply: string): boolean {
  // "I've changed my view", "I added a day back in October": no claim about the plan now.
  return String(reply ?? "").split(CLAIM_SENTENCE_BREAK).some((sentence) => claimsPlanSuccess(withoutStrengthGoalClaim(withoutOwnBusiness(sentence))));
}

function claimsPlanSuccess(reply: string): boolean {
  return /\b(?:i(?:['’]ve| have)?\s+(?:now\s+)?(?:updated|adjusted|saved|applied|pushed|changed|removed|added)|(?:updated|adjusted|saved|applied|pushed|changed)\s+(?:your|today['’]?s|the)\s+(?:live\s+)?(?:plan|program|session|workout)|(?:plan|program|session|workout)\s+is\s+(?:now\s+)?(?:updated|saved|live))\b/i.test(
    reply
  );
}

// Is this one sentence a claim that the PLAN moved? "I've saved your note to your health
// record" matches the objectless "I've saved" shape, but on a turn whose non-plan write
// (a health record, a food log, a weigh-in) landed, a sentence that never names the plan
// is about that write and is true. Read as a plan claim, it once replaced a whole answer
// to a lab-note question with "Nothing from that response reached the plan" (2026-11-12).
function sentenceClaimsPlanSuccess(sentence: string, nonPlanWriteLanded: boolean): boolean {
  if (!replyClaimsPlanSuccess(sentence)) return false;
  // "I've added a pear as a snack" is a food claim whether or not the food landed; whether it
  // is true is groundReply's to say, never a line about the plan.
  return REPLY_NAMES_THE_PLAN.test(sentence) || (!nonPlanWriteLanded && !hasFoodEvidence(sentence));
}

// The reply with every sentence that claims a plan write removed, everything else word
// for word. Judged sentence by sentence inside each line, so a bulleted answer keeps its
// shape; a line left empty goes with its claim.
const CLAIM_SENTENCE_BREAK = /(?<=[.!?])\s+(?=\S)/;

function replyClaimsPlanSuccessGiven(reply: string, nonPlanWriteLanded: boolean): boolean {
  return String(reply ?? "")
    .split("\n")
    .some((line) => line.split(CLAIM_SENTENCE_BREAK).some((sentence) => sentenceClaimsPlanSuccess(sentence, nonPlanWriteLanded)));
}

export function withoutPlanSuccessClaims(reply: string, nonPlanWriteLanded = false): string {
  return String(reply ?? "")
    .split("\n")
    .map((line) => {
      if (!replyClaimsPlanSuccess(line)) return line;
      const kept = line
        .split(CLAIM_SENTENCE_BREAK)
        .filter((sentence) => !sentenceClaimsPlanSuccess(sentence, nonPlanWriteLanded));
      const text = kept.join(" ");
      // A list marker or heading left with nothing after it is not a line.
      return /^[\s*_>#\-–—•\d.)]*$/.test(text) ? null : text;
    })
    .filter((line): line is string => line !== null)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ── CHAT_REFUSAL_VARIANTS ────────────────────────────────────────────────────
// The reconcilers below are the athlete-facing truth about what did NOT happen,
// and their inputs are deterministic: the same guard, the same review posture, the
// same off-contract model response produces the same branch. A single literal there
// prints the identical sentence in the chat bubble every time the athlete walks into
// it — the same failure the day read had before its prose became a variant set
// (`src/repo/brain/day-read-rules.ts`). Add a PHRASING to a set here; never add a
// literal at the call site.
//
// Every set carries a stable invariant phrase — "your current plan is unchanged",
// "held for review", "this week's runs are unchanged", "your existing objective is
// unchanged" — because the thing that must survive rotation is the FACT, not the
// wording. Index 0 is the canonical phrasing. Keys are per-site so two sets never
// rotate in lockstep.
export const RESTRUCTURE_HELD_FOR_REVIEW_VARIANTS = [
  "That structural plan change is held for review under the current policy; it is not live yet.",
  "That reshape is held for review, so your week is still exactly as it was.",
  "That structural plan change sits held for review for now; nothing about your week has moved.",
  "A change to the shape of your week is held for review under your current setting, so it isn't live.",
] as const;

export const RESTRUCTURE_NOT_SCHEDULED_VARIANTS: ReadonlyArray<(reason: string) => string> = [
  (reason) => `That structural plan change was not scheduled, so your current plan is unchanged: ${reason}`,
  (reason) => `Nothing went on the calendar from that reshape — your current plan is unchanged: ${reason}`,
  (reason) => `The structural change never got a date, so your current plan is unchanged: ${reason}`,
  (reason) => `That reshape didn't take, and your current plan is unchanged: ${reason}`,
] as const;

export const RESTRUCTURE_DRAFT_VARIANTS = [
  "That structural plan change is a draft for review; it is not live yet.",
  "What came back is a draft for review rather than a live change — your week is untouched.",
  "That reshape landed as a draft for review, so nothing has moved on your plan.",
  "It's a draft for review at this point; the structural change isn't live.",
] as const;

export const PLAN_NOT_SAVED_VARIANTS = [
  "I didn't save a plan change from that response, so your current plan is unchanged.",
  "Nothing from that response reached the plan — your current plan is unchanged.",
  "No plan write came out of that, so your current plan is unchanged.",
  "I stopped short of writing anything there; your current plan is unchanged.",
] as const;

export const PLAN_NO_CHANGE_APPENDED_VARIANTS = [
  "No plan change was saved.",
  "No plan change was saved there.",
  "No plan change was saved yet.",
  "That one didn't go through; no plan change was saved.",
] as const;

// A run write landed but the reply also claimed a lifting change: the run receipt beside
// it ("Saved for this week only…") is true, so this says only what did NOT move.
export const PLAN_LIFTING_UNCHANGED_RUN_SAVED_VARIANTS = [
  "Your lifting plan didn't change; only the run change was saved.",
  "To be clear, your lifting sessions are as they were — only your runs changed.",
  "Nothing on your lifting plan moved; the running change is the only one saved.",
  "Only your runs changed here — your lifting plan is as it was.",
] as const;

export const PLAN_UNTOUCHED_BY_QUESTION_VARIANTS = [
  "I haven't changed your plan; your current training split is unchanged.",
  "That was a question, not a change, so your current training split is unchanged.",
  "Nothing moved on your plan; your current training split is unchanged.",
  "I only answered there, so your current training split is unchanged.",
] as const;

export const PLAN_WRITE_UNVERIFIED_VARIANTS = [
  "The plan write completed, but I couldn't verify the full stored prescription. Reopen Today before training; I won't claim the displayed plan is confirmed.",
  "The write went through, but I couldn't read the whole stored prescription back. Reopen Today before training rather than taking my word for it.",
  "That change was written, though the full stored prescription didn't confirm. Reopen Today before training — I'd rather you see the real thing.",
  "The plan write landed but didn't fully confirm on readback. Reopen Today before training; I won't call the displayed plan confirmed.",
] as const;

// A change that is real but NOT YET LIVE. The athlete asked, the server agreed, and it
// lands on a later day — which is a perfectly good answer as long as somebody says so.
// Nothing did: the bubble kept the model's "here's what's queued for today's slot" and
// the chip read a plain "✓ plan_update". The invariant across the rotation is the two
// facts that were missing: WHEN it lands, and that today is unchanged until then.
// `when` comes from describeLandingDay, so it reads "today" / "tomorrow" / "on 2026-09-18".
// NEVER for `when === "today"` — that reading day is PLAN_SCHEDULED_LANDS_TODAY_VARIANTS
// below, because "unchanged until then" is a lie when "then" already happened.
export const PLAN_SCHEDULED_NOT_LIVE_VARIANTS: ReadonlyArray<(when: string) => string> = [
  (when) => `That lands ${when} — today's plan is unchanged until then, and one Undo before it keeps it that way.`,
  (when) => `Nothing has moved yet: the change takes effect ${when}, and your plan stays as it is until then.`,
  (when) =>
    `Your plan is unchanged for now — that change is queued to land ${when}, and an Undo before then cancels it.`,
  (when) => `Not live yet: it takes effect ${when}. Today's plan is unchanged, and you can Undo before it lands.`,
] as const;

// The athlete-requested restructure whose own landing day IS today. By the time this
// reply reaches them the boundary pass has already been re-run for today's date (the
// explicit-request build turns "built" into "landed" the same turn, never waiting for
// tomorrow's tick) — so "today's plan is unchanged until then" would describe a moment
// that has already passed. The change is in today's plan now.
export const PLAN_SCHEDULED_LANDS_TODAY_VARIANTS: readonly string[] = [
  "That's in today's plan now, with a one-tap Undo if you'd rather have it back the way it was.",
  "Today's plan already carries that change — Undo is right there if you change your mind.",
  "That change is live in today's plan. One tap on Undo puts it back if you need to.",
  "It's already part of today's plan. Undo is available if you'd rather it stayed as it was.",
] as const;

// The athlete asked for TODAY and it could not happen today. The one thing they must
// never have to discover for themselves is that it did not quietly become a change to
// some other day: the premise they gave ("my legs are saturated from this morning's
// run") belonged to the day they said it on. Invariant: "today's plan is unchanged".
export const PLAN_TODAY_SCOPED_NOT_APPLIED_VARIANTS = [
  "Today's plan is unchanged — you asked for today, so I didn't move that change onto another day instead.",
  "That one didn't land: today's plan is unchanged, and I left it there rather than pushing it onto a different day.",
  "Today's plan is unchanged. You asked for today, so I haven't rescheduled that change for another day.",
  "Today's plan is unchanged. That change was for today or not at all, so it isn't waiting on another day either.",
] as const;

export const PLAN_NOT_LIVE_VARIANTS: ReadonlyArray<(reason: string) => string> = [
  (reason) => `That plan change is not live. Your current plan is unchanged: ${reason}`,
  (reason) => `That one didn't land — it is not live, and your current plan is unchanged: ${reason}`,
  (reason) => `That change is not live, so your current plan is unchanged: ${reason}`,
  (reason) => `Your current plan is unchanged, because that change is not live: ${reason}`,
] as const;

export const RUN_NOT_SAVED_VARIANTS = [
  "I didn't save a run change from that response, so this week's runs are unchanged.",
  "Nothing from that response reached your running — this week's runs are unchanged.",
  "No run write came out of that, so this week's runs are unchanged.",
  "I stopped short of writing a run there; this week's runs are unchanged.",
] as const;

export const RUN_HELD_FOR_REVIEW_VARIANTS = [
  "That run change is held for review under the current policy; it is not live yet.",
  "That run change is held for review, so it isn't live yet.",
  "Your review setting keeps that run change held for review rather than live.",
  "The run edit is held for review for now; nothing has moved on the week.",
] as const;

export const RUN_NOT_LIVE_VARIANTS: ReadonlyArray<(reason: string) => string> = [
  (reason) => `That run change is not live, so this week's runs are unchanged: ${reason}.`,
  (reason) => `That run change didn't land, so this week's runs are unchanged: ${reason}.`,
  (reason) => `This week's runs are unchanged — the run change is not live: ${reason}.`,
  (reason) => `Nothing moved on the running side; this week's runs are unchanged: ${reason}.`,
] as const;

export const STRENGTH_OBJECTIVE_NOT_SAVED_VARIANTS = [
  "I didn't save a strength goal, so your existing objective is unchanged.",
  "No strength goal was saved; your existing objective is unchanged.",
  "That strength goal isn't saved yet, so your existing objective is unchanged.",
  "I haven't saved that goal; your existing objective is unchanged.",
] as const;

export const GOAL_NOT_SAVED_VARIANTS = [
  `Your saved goal hasn't changed yet. Say "set my goal to 165 lb by June 1", or set it in You → Profile, and it will stick.`,
  `The goal on file is unchanged. Tell me "set my goal to X lb by DATE", or use You → Profile, and it will save.`,
  `That didn't reach your saved goal, so it is unchanged. "Set my goal to X lb by DATE" or You → Profile will save it.`,
  `I haven't changed your goal, so the one on file is unchanged. Say "set my goal to X lb by DATE" or use You → Profile.`,
] as const;

// For someone food numbers are kept from, or whose cut rests: the fact, with no number asked for.
export const GOAL_UNCHANGED_LINE = "Your goal on file is unchanged.";

export const TRAINING_STRUCTURE_NOT_FLAGGED_VARIANTS = [
  "Nothing was actually flagged to the coach lane there, so your plan and its structure are unchanged.",
  "No request reached the coach lane, so your training structure is unchanged.",
  "I didn't get that hand-off recorded, so nothing is waiting on the coach lane and your plan is unchanged.",
  "No structure request was saved from this — your plan and split stay exactly as they are.",
] as const;

export const ACTIVITY_NOT_LOGGED_VARIANTS = [
  "No activity was logged from that. Tell me what you did and for how long, and I'll add it.",
  "That didn't read as a finished session, so no activity was logged.",
  "No activity was logged. If you did train, say what and how long and I'll add it.",
  "It read as a plan rather than a finished session, so no activity was logged.",
] as const;

export const TRAINING_STRUCTURE_UNVERIFIED_VARIANTS: ReadonlyArray<(reason: string) => string> = [
  (reason) => `I couldn't verify that hand-off, so I won't claim it's waiting: ${reason}.`,
  (reason) => `That request didn't read back cleanly, so I won't claim the coach lane has it: ${reason}.`,
  (reason) => `I can't confirm that reached the coach lane, so I won't say it did: ${reason}.`,
  (reason) => `That hand-off isn't confirmed on my side, so I won't claim it's queued: ${reason}.`,
] as const;

export const DECISION_REVERT_NOT_AUTHORIZED_VARIANTS: ReadonlyArray<(how: string) => string> = [
  (how) =>
    `I read that as a question rather than a go-ahead, so nothing was reverted. Say “${how}” and I'll roll it back.`,
  (how) =>
    `Nothing was reverted, and that decision is still standing. Say “${how}” to put it back.`,
  (how) => `Nothing was reverted here — I wait for the direct ask on an Undo. Say “${how}” and it goes back.`,
  (how) => `That one is still live: nothing was reverted. When you want it undone for real, say “${how}”.`,
] as const;

export const DECISION_REVERT_FAILED_VARIANTS: ReadonlyArray<(reason: string) => string> = [
  (reason) => `The Undo didn't go through, so nothing was reverted: ${reason}.`,
  (reason) => `That rollback didn't land — nothing was reverted: ${reason}.`,
  (reason) => `Nothing was reverted; the Undo couldn't complete: ${reason}.`,
  (reason) => `I couldn't put that one back, so nothing was reverted: ${reason}.`,
] as const;

// The structure hand-off receipts (structureHandOffReceipt below) are printed on
// EVERY athlete request that hands a restructure to the coach — a stable input
// (same posture, same built/not-built state) fires the same branch every time,
// so these three literals used to print the identical sentence for weeks. Rotated
// the same way as the refusal sets above: the invariant fact per branch — "lands…
// with a one-tap Undo" / "waiting for you to confirm" / "nothing in your plan has
// changed yet" — survives rotation, only the wording varies.
export const STRUCTURE_HANDOFF_LANDS_VARIANTS: ReadonlyArray<(when: string, built: boolean) => string> = [
  (when, built) =>
    built
      ? `Already in hand — your coach built that change and it lands${when} with a one-tap Undo. Nothing in your plan has changed yet.`
      : `Handed to your coach — it's rebuilding your week around this now, and the change lands${when} with a one-tap Undo. Nothing in your plan has changed yet.`,
  (when, built) =>
    built
      ? `That change is already built — it lands${when} with a one-tap Undo, and nothing in your plan has changed yet.`
      : `Your coach has this and is rebuilding the week now — the change lands${when} with a one-tap Undo. Nothing in your plan has changed yet.`,
  (when, built) =>
    built
      ? `Done on my end: the change is built and lands${when} with a one-tap Undo. Nothing in your plan has changed yet.`
      : `Passed to your coach, who's reshaping the week around it now — it lands${when} with a one-tap Undo. Nothing in your plan has changed yet.`,
  (when, built) =>
    built
      ? `Already sorted — your coach built that change and it lands${when} with a one-tap Undo. Nothing in your plan has changed yet.`
      : `Your coach is on it and rebuilding the week now — it lands${when} with a one-tap Undo. Nothing in your plan has changed yet.`,
];

export const STRUCTURE_HANDOFF_ASKS_VARIANTS: ReadonlyArray<(built: boolean) => string> = [
  (built) =>
    built
      ? "Already in hand — your coach drafted that change and it's waiting for you to confirm. Nothing in your plan has changed yet."
      : "Handed to your coach — it's drafting the change now, and because you review everything it will wait for you to confirm. Nothing in your plan has changed yet.",
  (built) =>
    built
      ? "Your coach already drafted that change — it's waiting on your confirm. Nothing in your plan has changed yet."
      : "Passed to your coach, who's drafting it now; since you review everything, it'll wait for your confirm. Nothing in your plan has changed yet.",
  (built) =>
    built
      ? "That draft's ready and waiting for your confirm. Nothing in your plan has changed yet."
      : "Your coach is drafting that now — it'll sit waiting for your confirm, since you review everything. Nothing in your plan has changed yet.",
  (built) =>
    built
      ? "Already drafted on your coach's end, waiting on you to confirm. Nothing in your plan has changed yet."
      : "Handed off and being drafted now; it'll wait for your confirm since you review everything. Nothing in your plan has changed yet.",
];

export const STRUCTURE_HANDOFF_FLAGGED_VARIANTS = [
  "Flagged to your coach lane — it's waiting for you to confirm, and nothing in your plan has changed yet.",
  "Sent to your coach lane and waiting on your confirm — nothing in your plan has changed yet.",
  "That's flagged for your coach lane now, waiting for your go-ahead. Nothing in your plan has changed yet.",
  "Your coach lane has it and is waiting for your confirm. Nothing in your plan has changed yet.",
] as const;

export const STRENGTH_OBJECTIVE_UNVERIFIED_VARIANTS: ReadonlyArray<(reason: string) => string> = [
  (reason) => `I couldn't verify that strength objective, so I won't claim it was saved: ${reason}.`,
  (reason) => `That strength objective didn't read back cleanly, so I won't claim it was saved: ${reason}.`,
  (reason) =>
    `I couldn't match that strength objective against what's stored, so I won't claim it was saved: ${reason}.`,
  (reason) => `That objective isn't confirmed on my side, so I won't claim it was saved: ${reason}.`,
] as const;

// ── the appended-receipt shape ───────────────────────────────────────────────
// A reconciler that keeps the model's prose puts its receipt UNDER it, and the last
// reconciler in the chain (reconcileChatRevertReply) has to take that reply apart
// again to drop a false sentence without dropping the receipts below it. Join and
// split are therefore one contract: every append goes through `appendReceipt`, every
// split through `splitAppendedReceipts`, and neither may hand-roll the separator.
// When these two drifted apart the split silently stopped matching and a verified
// plan receipt vanished from the bubble for a change that had really landed.
const RECEIPT_JOIN = "\n\n";

function appendReceipt(reply: string, receipt: string): string {
  return `${reply.trim()}${RECEIPT_JOIN}${receipt}`.trim();
}

// The inverse. `null` means this reply was not built by appendReceipt from that head
// — an earlier reconciler replaced the prose outright — and the caller must not treat
// any part of it as a receipt it can keep.
function splitAppendedReceipts(reply: string, head: string): { head: string; receipts: string } | null {
  const prose = head.trim();
  const body = reply.trim();
  if (!prose || !body.startsWith(prose)) return null;
  const rest = body.slice(prose.length);
  if (!rest) return { head: prose, receipts: "" };
  if (!rest.startsWith(RECEIPT_JOIN)) return null;
  return { head: prose, receipts: rest.slice(RECEIPT_JOIN.length).trim() };
}

// Writes that are not a plan change. A successful one means "I've added/updated…" in the
// reply is about THAT write, never a claim the plan moved.
const NON_PLAN_WRITE_ACTIONS: ReadonlySet<ChatActionType> = new Set<ChatActionType>([
  "log_food",
  "update_food_note",
  "log_weight",
  "log_blood_pressure",
  "log_supplement",
  "log_measurement",
  "log_checkin",
  "log_mobility_check",
  "flag_food_care",
  "log_health",
  "add_memory",
  "update_memory",
  "supersede_memory",
]);

const SCHEDULE_ACTION_TYPES: ReadonlySet<ChatActionType> = new Set<ChatActionType>([
  "set_endurance_schedule",
  "set_strength_schedule",
  "set_movement_considerations",
]);

const REPLY_NAMES_THE_PLAN =
  /\b(?:plan|program|programme|session|workout|split|schedule|template|routine|week|lift|exercise|run|ride|bench|squat|deadlift|press|row|sets?|reps?)\b/i;

// ── what a DATED plan_update did with each part ─────────────────────────────
// A change addressed by date is aimed by the server's dated week (chatTurns.ts
// resolveDatedPlanChanges): a part may land on another session than the model guessed
// (retargeted), or not land at all (skipped — a liftless or past date, a lift that is
// not on that date's session, an unreadable date or end date). Those outcomes lived only
// on result.date_resolution, so a reply could say "done" over a part that never happened.
// Each such part now gets ONE calm receipt line under the reply, in the athlete's terms;
// a skipped part is never described as done, and a retarget is said as where it landed.
type DateWords = (when: string) => string;

export const DATED_SKIP_NO_LIFT_VARIANTS: ReadonlyArray<DateWords> = [
  (when) => `${when} has no lifting session, so nothing changed there.`,
  (when) => `There's no lifting session on ${when}, so that part didn't change anything.`,
  (when) => `${when} isn't a lifting day on your plan, so nothing changed for it.`,
  (when) => `Nothing changed for ${when} — there's no lifting session on it.`,
];

export const DATED_SKIP_PAST_VARIANTS: ReadonlyArray<DateWords> = [
  (when) => `${when} has already passed, so nothing changed for it.`,
  (when) => `${when} is already behind us, so that part didn't change anything.`,
  (when) => `Nothing changed for ${when} — that day has already gone by.`,
  (when) => `${when} is in the past, so I left that part as it was.`,
];

export const DATED_SKIP_NO_CALENDAR_VARIANTS: ReadonlyArray<DateWords> = [
  (when) => `There's no lifting week on your calendar to place ${when} on, so nothing changed there.`,
  (when) =>
    `Your plan has no weekdays set for lifting, so I couldn't tell which session ${when} is — nothing changed there.`,
  (when) => `Nothing changed for ${when}: without lifting days on your calendar, no session is tied to that date.`,
  (when) =>
    `I couldn't place ${when} on a session — your lifting days aren't on the calendar — so that part didn't change.`,
];

export const DATED_SKIP_LIFT_NOT_THERE_VARIANTS: ReadonlyArray<(lift: string, session: string) => string> = [
  (lift, session) => `${lift} isn't part of ${session}, so nothing changed there.`,
  (lift, session) => `${session} doesn't have ${lift} in it, so I left that part alone.`,
  (lift, session) => `Nothing changed for ${lift}: it isn't on ${session}.`,
  (lift, session) => `${lift} isn't in ${session}, so that part didn't change anything.`,
];

export const DATED_SKIP_DATE_UNREADABLE_VARIANTS = [
  "I couldn't tell which day one of those changes was for, so that part didn't change anything.",
  "One change didn't name a day I could read, so I left it out.",
  "Nothing changed for one part — I couldn't tell which day it was meant for.",
  "One of those changes had a day I couldn't place, so it didn't go through.",
] as const;

export const DATED_SKIP_END_UNREADABLE_VARIANTS = [
  "One change had an end date that isn't a day ahead, so I left it out rather than make it permanent.",
  "I didn't make one of those changes: its end date isn't a day still to come, and it shouldn't stay for good.",
  "One part was meant to end on a date that isn't ahead of us, so I left it out instead of making it permanent.",
  "Nothing changed for one part — its end date didn't read as a day ahead, and I won't make a temporary change permanent.",
] as const;

export const DATED_RETARGET_LANDED_VARIANTS: ReadonlyArray<(when: string, session: string) => string> = [
  (when, session) => `That change landed on ${when}'s session, ${session} — the session that day carries.`,
  (when, session) => `${when} carries ${session}, so that's the session the change landed on.`,
  (when, session) => `The change went onto ${session}, the session on ${when}.`,
  (when, session) => `On your plan ${when} is ${session}, and that's where the change landed.`,
];

export const DATED_RETARGET_AIMED_VARIANTS: ReadonlyArray<(when: string, session: string) => string> = [
  (when, session) => `That change is aimed at ${when}'s session, ${session} — the session that day carries.`,
  (when, session) => `${when} carries ${session}, so that's the session the change is for.`,
  (when, session) => `The change is for ${session}, the session on ${when}.`,
  (when, session) => `On your plan ${when} is ${session}, and that's the session the change goes to.`,
];

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MAX_DATED_RECEIPTS = 4;

function datedWhen(date: unknown): string | null {
  const iso = String(date ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const weekday = WEEKDAY_NAMES[isoDow(iso)];
  const month = MONTH_SHORT[Number(iso.slice(5, 7)) - 1];
  return weekday && month ? `${weekday}, ${month} ${Number(iso.slice(8, 10))}` : null;
}

function datedSkipLine(skip: Record<string, unknown>, today: string, i: number): string | null {
  const reason = String(skip.reason ?? "");
  const key = `chat-dated-${reason}:${i}`;
  if (reason === "until_invalid") return pickDayVariant(DATED_SKIP_END_UNREADABLE_VARIANTS, today, key);
  const when = datedWhen(skip.date);
  if (reason === "date_invalid" || !when) return pickDayVariant(DATED_SKIP_DATE_UNREADABLE_VARIANTS, today, key);
  if (reason === "date_past") return pickDayVariant(DATED_SKIP_PAST_VARIANTS, today, key)(when);
  if (reason === "no_calendar") return pickDayVariant(DATED_SKIP_NO_CALENDAR_VARIANTS, today, key)(when);
  if (reason === "exercise_not_on_date") {
    const lift = String(skip.exercise ?? "").trim() || "That lift";
    const name = String(skip.name ?? "").trim();
    const session = name ? `${when}'s session, ${name}` : `${when}'s session`;
    return pickDayVariant(DATED_SKIP_LIFT_NOT_THERE_VARIANTS, today, key)(lift, session);
  }
  return pickDayVariant(DATED_SKIP_NO_LIFT_VARIANTS, today, key)(when);
}

/** One receipt line per skipped or retargeted dated part, in the order the parts came. */
export function datedPlanChangeReceipts(
  applied: ReadonlyArray<{ type: ChatActionType; result?: unknown }>,
  today: string = localDateISO()
): string[] {
  const lines: string[] = [];
  let i = 0;
  for (const entry of applied) {
    if (entry.type !== "plan_update") continue;
    const result = recordOrNull(entry.result);
    const resolution = recordOrNull(result?.date_resolution);
    if (!result || !resolution) continue;
    // A retarget is said only for a part the server took: where it landed, or where it
    // is aimed while it waits. A failed write's own receipt says what happened instead.
    const retargetWords =
      result.ok === true
        ? result.verified === true
          ? DATED_RETARGET_LANDED_VARIANTS
          : DATED_RETARGET_AIMED_VARIANTS
        : null;
    for (const raw of Array.isArray(resolution.retargeted) ? resolution.retargeted : []) {
      const retarget = recordOrNull(raw);
      const when = datedWhen(retarget?.date);
      const name = String(retarget?.name ?? "").trim();
      // A change the model gave no day_number for was not re-aimed; nothing to say.
      if (!retargetWords || !retarget || retarget.from == null || !when || !name) continue;
      lines.push(pickDayVariant(retargetWords, today, `chat-dated-retarget:${i++}`)(when, name));
    }
    for (const raw of Array.isArray(resolution.skipped) ? resolution.skipped : []) {
      const skip = recordOrNull(raw);
      const line = skip ? datedSkipLine(skip, today, i++) : null;
      if (line) lines.push(line);
    }
  }
  return [...new Set(lines)].slice(0, MAX_DATED_RECEIPTS);
}

// ---------- structured receipts: the changes that LANDED this turn ----------
//
// The prose receipts above (datedPlanChangeReceipts and the reconcilers) stay the one
// voice of the reply; this is the same turn's outcome as data — one ChangeReceipt
// (src/contracts/change-receipt.ts) per ledger decision the turn landed, scheduled, or put
// back — so the bubble can end on a uniform "what changed, until when, Undo" block.
// Built from the LEDGER, never from the model's words: a part the server refused, failed
// or held for review leaves no applied/announced decision and so no receipt (and
// groundReply, chatGrounding.ts, still owns every claim the prose makes).

const MAX_CHAT_RECEIPTS = 6;

function decisionIdOf(result: Record<string, unknown> | null): number | null {
  if (!result) return null;
  const decision = recordOrNull(result.decision);
  const id = Number(decision?.id ?? result.decision_id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * The receipts for one chat turn: every coaching-change decision the turn's writes left
 * (`createdDecisionIds` — the ledger rows written while the actions ran — plus any
 * decision an action result names), as it stands after the turn. A change put back by
 * this turn's own Undo reads `undone`; anything not applied or waiting is left out.
 */
export function chatChangeReceipts(
  applied: ReadonlyArray<{ type: ChatActionType; result?: unknown; error?: string }>,
  createdDecisionIds: readonly number[] = [],
  today: string = localDateISO()
): ChangeReceipt[] {
  const landed = new Set<number>(createdDecisionIds.filter((id) => Number.isSafeInteger(id) && id > 0));
  const undone = new Set<number>();
  for (const entry of applied) {
    if (entry.error) continue;
    const result = recordOrNull(entry.result);
    if (!result || result.ok === false) continue;
    const id = decisionIdOf(result);
    if (id == null) continue;
    if (entry.type === "revert_decision") undone.add(id);
    else landed.add(id);
  }
  // The session the turn built or opened leads: it is where the athlete goes next.
  const sessions = new Map<number, ChangeReceipt>();
  for (const entry of applied) {
    if (entry.error || !SESSION_ACTION_TYPES.has(entry.type)) continue;
    const result = recordOrNull(entry.result);
    const compositionId = Number(result?.daily_session_id);
    if (!result || result.ok !== true || !Number.isSafeInteger(compositionId) || compositionId <= 0) continue;
    try {
      // A chat session that replaced the athlete's own chosen card names that card, so the
      // receipt says what its Undo puts back (the stored `what` survives every re-read).
      const title = typeof result.title === "string" && result.title.trim() ? result.title.trim() : null;
      const replaced =
        entry.type === "today_session" && typeof result.replaced_title === "string" && result.replaced_title.trim()
          ? result.replaced_title.trim()
          : null;
      const receipt = receiptFromDailySession(compositionId, {
        decisionId: Number(result.decision_id) || null,
        what: replaced && title ? `Today's session: ${title}, in place of ${replaced}` : null,
      });
      if (receipt) sessions.set(compositionId, receipt);
    } catch {
      /* a receipt that cannot be read is left out; the reply's own words still stand */
    }
  }
  const out: ChangeReceipt[] = [...sessions.values()];
  for (const id of [...new Set([...landed, ...undone])].sort((a, b) => a - b)) {
    let decision: ReturnType<typeof getBrainDecision> = null;
    try {
      decision = getBrainDecision(id);
    } catch {
      decision = null;
    }
    if (!decision || !(isBrainChangeKind(decision.kind) || decision.kind === "food_log_edit")) continue;
    const receipt = brainChangeReceipt(decision, today);
    if (!receipt) continue;
    // "undone" only for this turn's own Undo — a row something else cancelled is not news here.
    if (receipt.status === "undone" && !undone.has(id)) continue;
    if (receipt.status !== "undone" && undone.has(id) && !landed.has(id)) continue;
    out.push(receipt);
  }
  return out.slice(0, MAX_CHAT_RECEIPTS);
}

// Every plan_update part was refused by its date before anything was proposed.
function everyDatedPartSkipped(results: ReadonlyArray<Record<string, unknown>>): boolean {
  return (
    results.length > 0 &&
    results.every((result) => {
      const skipped = recordOrNull(result.date_resolution)?.skipped;
      return result.ok === false && result.persisted === false && Array.isArray(skipped) && skipped.length > 0;
    })
  );
}

export function reconcileChatPlanReply(
  reply: string,
  message: string | null | undefined,
  applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>,
  drafts: unknown[],
  explicitPlanEdit?: boolean,
  /** The server kept something they said about themselves: "I've changed your record" is about that. */
  factKept = false
): string {
  const plans = applied.filter((entry) => entry.type === "plan_update").map((entry) => recordOrNull(entry.result) ?? {});
  // Their yes came after the change had ended: nothing the reply says about it can be true.
  const over = plans.find((result) => result.keep_over === true);
  if (over) {
    const line = pickDayVariant(CHANGE_OVER_VARIANTS, localDateISO(), "chat-listed-swap-over");
    if (over.more !== true) return line;
    // What else they asked for keeps its own account.
    const others = applied.filter((entry) => recordOrNull(entry.result)?.keep_over !== true);
    return appendReceipt(
      reconcileChatPlanReply(withoutKeepClaims(withoutPlanSuccessClaims(reply)), message, others, drafts, explicitPlanEdit, factKept),
      line
    );
  }
  // The name they gave fits none, or more than one, of today's swaps: nothing was kept yet.
  const which = plans.find((result) => Array.isArray(result.keep_which));
  if (which) {
    const options = which.keep_which as string[];
    const line =
      options.length === 1
        ? `Today's only swap is ${options[0]}.`
        : pickDayVariant(WHICH_SWAP_VARIANTS, localDateISO(), "chat-listed-swap-which")(orList(options));
    if (which.more !== true) return line;
    const others = applied.filter((entry) => !Array.isArray(recordOrNull(entry.result)?.keep_which));
    return appendReceipt(
      reconcileChatPlanReply(withoutKeepClaims(withoutPlanSuccessClaims(reply)), message, others, drafts, explicitPlanEdit, factKept),
      line
    );
  }
  const out = reconcilePlanReplyCore(reply, message, applied, drafts, explicitPlanEdit, factKept);
  const receipts = [
    ...datedPlanChangeReceipts(applied),
    ...todaySessionReceipts(applied),
    ...plans.filter((result) => result.persisted === true).flatMap((result) => repo.sameLiftSwapLines(result.applied)),
    ...plans
      .filter((result) => result.kept === true)
      .map((result) => pickDayVariant(CHANGE_KEPT_VARIANTS, localDateISO(), "chat-listed-swap-kept")(String(result.kept_change))),
    ...plans
      .flatMap((result) => (Array.isArray(result.kept_sets) ? (result.kept_sets as KeptSets[]) : []))
      .map((sets) => pickDayVariant(KEPT_SETS_VARIANTS, localDateISO(), "chat-listed-swap-sets")(sets)),
  ].filter((line) => !out.includes(line));
  return receipts.length ? appendReceipt(out, receipts.join(" ")) : out;
}

const orList = (items: string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`);

/**
 * A place in today's list was changed for today: the server asks whether to keep it, as the
 * reply's LAST question, so a bare yes answers this one. The coach's other questions stay.
 */
export function withKeepQuestion(reply: string, applied: Array<{ type: string; result?: unknown }>): string {
  const asks = applied.some((entry) => entry.type === "plan_update" && recordOrNull(entry.result)?.asks_permanent === true);
  if (!asks) return reply;
  const question = pickDayVariant(PERMANENT_QUESTION_VARIANTS, localDateISO(), "chat-listed-swap-keep");
  const own = withoutKeepQuestions(reply);
  return own ? appendReceipt(own, question) : question;
}

// ── today's session (today_session / start_session) ──────────────────────────
// Its own sentence, never "Saved and verified plan day N": the session is TODAY's, and
// the weekly plan did not move. A refusal says so in the athlete's words.
export const SESSION_ACTION_TYPES: ReadonlySet<ChatActionType> = new Set<ChatActionType>([
  "today_session",
  "start_session",
]);

export const TODAY_SESSION_SET_VARIANTS: ReadonlyArray<(title: string) => string> = [
  (title) => `Today's session is set: ${title}. It's on Today, ready to start — your weekly plan is unchanged.`,
  (title) => `${title} is now today's session, waiting on Today — the weekly plan stays as it was.`,
];
export const SESSION_OPENED_VARIANTS: ReadonlyArray<(title: string) => string> = [
  (title) => `Today's session is ready: ${title}. Start it from the button below.`,
  (title) => `${title} is open for today — the button below takes you in.`,
];
// The athlete's own chosen card (picked or written in the app or another client) was
// replaced because they asked: the sentence names it, and what Undo puts back.
export const TODAY_SESSION_REPLACED_VARIANTS: ReadonlyArray<(title: string, replaced: string) => string> = [
  (title, replaced) =>
    `Today's session is set: ${title}, in place of ${replaced}. Undo puts ${replaced} back while nothing is logged — your weekly plan is unchanged.`,
  (title, replaced) =>
    `${title} is now today's session, in place of ${replaced} — Undo brings ${replaced} back until you log something. The weekly plan stays as it was.`,
];
// A finished day is shown as done and offered to add to — never "ready to start".
export const SESSION_FINISHED_VARIANTS: ReadonlyArray<(title: string) => string> = [
  (title) => `${title} is already done for today. Open it and Log more if you want to add to it.`,
  (title) => `You've finished ${title} today — the button below opens it if you'd like to log more.`,
];
export const SESSION_CONTINUE_VARIANTS: ReadonlyArray<(title: string) => string> = [
  (title) => `${title} is already underway today — pick up where you left off.`,
  (title) => `You've started ${title} today; the button below takes you back in.`,
];
export const TODAY_SESSION_NOT_SET_VARIANTS = [
  "That session didn't save, so Today is unchanged. Say the word and I'll try it again.",
  "I couldn't set that up as today's session, so Today is as it was. Ask again and I'll retry.",
] as const;

function todaySessionReceipts(applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>): string[] {
  const today = localDateISO();
  const lines: string[] = [];
  for (const entry of applied) {
    if (!SESSION_ACTION_TYPES.has(entry.type)) continue;
    const result = recordOrNull(entry.result) ?? {};
    const title = typeof result.title === "string" && result.title.trim() ? result.title.trim() : "Today's session";
    let line: string;
    if (entry.error || result.ok !== true) {
      const code = String(result.code ?? "");
      line =
        (code === "daily_session_locked" || code === "daily_session_no_template") && typeof result.error === "string"
          ? result.error
          : pickDayVariant(TODAY_SESSION_NOT_SET_VARIANTS, today, "chat-today-session-not-set");
    } else if (result.finished === true) {
      line = pickDayVariant(SESSION_FINISHED_VARIANTS, today, "chat-session-finished")(title);
    } else if (result.started === true) {
      line = pickDayVariant(SESSION_CONTINUE_VARIANTS, today, "chat-session-continue")(title);
    } else if (entry.type === "today_session") {
      const replaced =
        typeof result.replaced_title === "string" && result.replaced_title.trim() ? result.replaced_title.trim() : null;
      line = replaced
        ? pickDayVariant(TODAY_SESSION_REPLACED_VARIANTS, today, "chat-today-session-replaced")(title, replaced)
        : pickDayVariant(TODAY_SESSION_SET_VARIANTS, today, "chat-today-session-set")(title);
    } else {
      line = pickDayVariant(SESSION_OPENED_VARIANTS, today, "chat-session-opened")(title);
    }
    if (!lines.includes(line)) lines.push(line);
  }
  return lines;
}

function reconcilePlanReplyCore(
  reply: string,
  message: string | null | undefined,
  applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>,
  drafts: unknown[],
  // The apply path's OWN reading of this sentence, including the go-ahead that only
  // means something beside the coach's previous message. Omitted (tests, older callers)
  // falls back to the per-message gate, which is what this module always used.
  explicitPlanEdit?: boolean,
  factKept = false
): string {
  const explicit = explicitPlanEdit ?? hasExplicitPlanEditIntent(message);
  const today = localDateISO();
  const restructureEntries = applied.filter((entry) => entry.type === "plan_restructure");
  const planEntries = applied.filter((entry) => entry.type === "plan_update");
  // A move and a statement about equipment carry the server's own sentence: what the reply
  // claimed about it goes, and that sentence stands.
  const told = applied.filter((entry) => entry.type === "move_training" || entry.type === "set_equipment");
  if (told.length) {
    const lines = told.map((entry) => String(entry.error ?? recordOrNull(entry.result)?.sentence ?? "")).filter(Boolean);
    const others = applied.filter((entry) => !told.includes(entry));
    const rest = reconcilePlanReplyCore(withoutPlanSuccessClaims(reply), message, others, drafts, false);
    // A question of the server's own is the one a "yes" answers, so the reply asks nothing beside it.
    const asks = lines.some((line) => line.endsWith("?"));
    return lines.reduce((out, line) => (out.trim() ? appendReceipt(out, line) : line), asks ? withoutOwnQuestions(rest) : rest);
  }
  const restructureDraft = drafts.some((draft: any) => Array.isArray(draft?.parsed?.days));

  if (restructureEntries.length) {
    const result = recordOrNull(restructureEntries[0].result) ?? {};
    const decision = recordOrNull(result.decision);
    const status = String(decision?.status ?? "");
    if (result.scheduled === true || status === "announced" || status === "pending") {
      const boundary = String(result.effective_date ?? decision?.effective_date ?? "the next training boundary");
      const receipt = `Scheduled for ${boundary}; Cairn will adapt the structural plan automatically. Use Discuss with coach on Today to work through it, or say Undo before it lands.`;
      return replyClaimsPlanSuccess(reply) ? receipt : appendReceipt(reply, receipt);
    }
    if (result.review_required === true || status === "review") {
      const receipt = pickDayVariant(RESTRUCTURE_HELD_FOR_REVIEW_VARIANTS, today, "chat-restructure-held");
      return replyClaimsPlanSuccess(reply) ? receipt : appendReceipt(reply, receipt);
    }
    if (result.persisted === true || status === "applied") {
      return "The structural plan change is live and recorded with its Undo history.";
    }
    const reason = String(result.error ?? restructureEntries[0].error ?? "the server could not own the change");
    return pickDayVariant(RESTRUCTURE_NOT_SCHEDULED_VARIANTS, today, "chat-restructure-not-scheduled")(reason);
  }

  if (!planEntries.length) {
    // A turn that logged or amended food, weight, a supplement or the like and never asked
    // for a plan edit has no plan claim to police: its "I've added…" is about that write.
    // The guard holds only while the reply says nothing about the plan itself: "Logged. I've
    // updated your plan so tomorrow is lighter" beside a lone food write is still a false claim.
    const nonPlanWriteLanded = factKept || applied.some((entry) => NON_PLAN_WRITE_ACTIONS.has(entry.type) && !entry.error);
    if (!explicit && !restructureDraft && !REPLY_NAMES_THE_PLAN.test(reply) && nonPlanWriteLanded) {
      return reply;
    }
    // Past that guard, a claim is judged sentence by sentence, so the true "I've saved your
    // note" beside a landed health log never counts as a plan claim.
    const claimsPlan = replyClaimsPlanSuccessGiven(reply, nonPlanWriteLanded);
    // Today's session IS this turn's change, and it is not a plan change: its own
    // receipt (todaySessionReceipts) says what happened. "No plan change was saved"
    // above it would read as the session failing.
    if (applied.some((entry) => SESSION_ACTION_TYPES.has(entry.type))) return reply;
    // A run edit IS this turn's plan change; reconcileChatRunReply owns its receipt.
    // Without this the athlete would read "No plan change was saved" directly above
    // the verified run receipt.
    if (applied.some((entry) => entry.type === "set_run")) return reply;
    // A stated run week that LANDED is this turn's change too. Saying "no plan change
    // was saved" under it was false (2026-11-11), and it hid the one thing the athlete
    // needed to hear: the write is their STANDING week, not a one-week move.
    if (runWeekLanded(applied)) return appendReceipt(reply, runWeekReceipt(applied, message));
    if (restructureDraft && (explicit || claimsPlan)) {
      return pickDayVariant(RESTRUCTURE_DRAFT_VARIANTS, today, "chat-restructure-draft");
    }
    if (explicit && claimsPlan) {
      // The athlete also ASKED something: the answer is what they came for, so only the
      // false claim goes and the honest note follows (the same rule as a plain question
      // below). A bare edit request answered with a false "done" is still replaced whole.
      if (messageAsksForAnswer(message)) {
        const kept = withoutPlanSuccessClaims(reply, nonPlanWriteLanded);
        if (kept) {
          return appendReceipt(
            kept,
            pickDayVariant(PLAN_NO_CHANGE_APPENDED_VARIANTS, today, "chat-plan-no-change-note")
          );
        }
      }
      return pickDayVariant(PLAN_NOT_SAVED_VARIANTS, today, "chat-plan-not-saved");
    }
    // A schedule write that was tried and refused has no receipt of its own.
    if (applied.some((entry) => SCHEDULE_ACTION_TYPES.has(entry.type) && entry.error)) {
      const note = pickDayVariant(PLAN_NO_CHANGE_APPENDED_VARIANTS, today, "chat-plan-no-change-note");
      const kept = withoutPlanSuccessClaims(reply, nonPlanWriteLanded);
      return kept ? appendReceipt(kept, note) : note;
    }
    // A reply that claimed no change owes no note about one, whatever the message asked.
    if (claimsPlan) {
      // A question answered is still an answer. Only the sentence that claims a write is
      // false; the rest of the prose is what the athlete asked for, so it stays and the
      // honest note follows it. (Replacing the whole reply threw away a first-turn
      // answer and left the athlete with one canned line, 2026-10-19.)
      const note = pickDayVariant(PLAN_UNTOUCHED_BY_QUESTION_VARIANTS, today, "chat-plan-question-no-op");
      const kept = withoutPlanSuccessClaims(reply, nonPlanWriteLanded);
      return kept ? appendReceipt(kept, note) : note;
    }
    return reply;
  }

  const results = planEntries.map((entry) => recordOrNull(entry.result) ?? {});
  // Nothing was proposed: every part was refused by its date. The answer stays, minus any
  // sentence claiming the change was made; the per-part receipts (above) say why.
  if (everyDatedPartSkipped(results)) return withoutPlanSuccessClaims(reply);
  const verifiedResults = results.filter((result) => result.ok === true && result.verified === true);
  const verified = results.length > 0 && verifiedResults.length === results.length;
  // Nothing landed, but nothing FAILED either — the server accepted the change and it
  // is either waiting for a later day or was refused a later day on purpose. Both used
  // to fall through to the generic "not live" branch (or, when the sentence read as a
  // background signal, to no receipt at all), which is how a scheduled template rewrite
  // shipped under prose describing today's session.
  if (!verifiedResults.length) {
    const heldToday = results.find((result) => result.ok === true && result.held_reason === "today_scoped");
    if (heldToday) {
      const receipt = pickDayVariant(PLAN_TODAY_SCOPED_NOT_APPLIED_VARIANTS, today, "chat-plan-today-scoped");
      return replyClaimsPlanSuccess(reply) ? receipt : appendReceipt(reply, receipt);
    }
    const scheduled = results.find(
      (result) => result.ok === true && result.applied !== true && result.scheduled === true
    );
    if (scheduled) {
      const landing = String(scheduled.effective_date ?? "");
      const landsToday = landing !== "" && landing === today;
      const when =
        typeof scheduled.landing_label === "string" && scheduled.landing_label
          ? scheduled.landing_label
          : landing
            ? describeLandingDay(landing, today)
            : "at the next natural point in your week";
      // `landing === today` means the boundary this decision was announced for has
      // already been re-run for today's date (see PLAN_SCHEDULED_LANDS_TODAY_VARIANTS)
      // — "unchanged until then" would describe a moment that has already passed.
      const receipt = landsToday
        ? pickDayVariant(PLAN_SCHEDULED_LANDS_TODAY_VARIANTS, today, "chat-plan-scheduled-today")
        : pickDayVariant(PLAN_SCHEDULED_NOT_LIVE_VARIANTS, today, "chat-plan-scheduled")(when);
      return replyClaimsPlanSuccess(reply) ? receipt : appendReceipt(reply, receipt);
    }
  }
  if (verified) {
    if (!explicit && !replyClaimsPlanSuccess(reply)) return reply;
    const days = [
      ...new Set(
        results.flatMap((result: any) =>
          Array.isArray(result.verification?.days)
            ? result.verification.days.map((day: any) => Number(day?.day_number)).filter(Number.isFinite)
            : []
        )
      ),
    ];
    const receipt = `Saved and verified${days.length ? ` plan day${days.length > 1 ? "s" : ""} ${days.join(", ")}` : " the plan change"}.`;
    const adjustments = results.flatMap((result: any) => (Array.isArray(result.clamped) ? result.clamped : []));
    const clampReceipt = adjustments.length
      ? ` Adjusted ${adjustments
          .slice(0, 3)
          .map(
            (entry: any) =>
              `${String(entry.field).replaceAll("_", " ")} from ${entry.requested} to ${entry.applied == null ? "no prescribed load" : entry.applied}`
          )
          .join("; ")} to supported safe bounds.`
      : "";
    return appendReceipt(reply, `${receipt}${clampReceipt}`);
  }

  // Although the chat contract asks the model for one atomic plan_update, remain
  // truthful when an off-contract response emits several. Each proposal is atomic,
  // but a later one may commit after an earlier one failed. Never collapse that
  // mixed outcome into "your plan is unchanged" (the exact failure that makes the
  // live Today screen and coach prose disagree).
  if (verifiedResults.length) {
    repo.invalidateDayRead();
    const days = [
      ...new Set(
        verifiedResults.flatMap((result: any) =>
          Array.isArray(result.verification?.days)
            ? result.verification.days.map((day: any) => Number(day?.day_number)).filter(Number.isFinite)
            : []
        )
      ),
    ];
    const failed = results.filter((result) => !(result.ok === true && result.verified === true));
    const firstFailed = failed[0] as any;
    const failedEntry = planEntries[results.indexOf(firstFailed)];
    const reason =
      Array.isArray(firstFailed?.reasons) && firstFailed.reasons.length
        ? String(firstFailed.reasons[0])
        : String(firstFailed?.error ?? failedEntry?.error ?? "that part did not verify against the stored plan");
    return `Part of that request is live: saved and verified${days.length ? ` plan day${days.length > 1 ? "s" : ""} ${days.join(", ")}` : " the successful plan change"}. Another requested plan change was not saved: ${reason} The stored plan reflects only the verified change${verifiedResults.length > 1 ? "s" : ""}.`;
  }

  const first = results[0] as any;
  const reason =
    Array.isArray(first?.reasons) && first.reasons.length
      ? String(first.reasons[0])
      : String(first?.error ?? planEntries[0]?.error ?? "the stored plan did not verify the requested final state");
  // Do not retain model prose that claimed a write succeeded. The server receipt is
  // authoritative and is what gets persisted/displayed after the streamed draft.
  if (first?.ok === true && (Array.isArray(first?.applied) || first?.restructured === true)) {
    return pickDayVariant(PLAN_WRITE_UNVERIFIED_VARIANTS, today, "chat-plan-write-unverified");
  }
  if (explicit || replyClaimsPlanSuccess(reply)) {
    return pickDayVariant(PLAN_NOT_LIVE_VARIANTS, today, "chat-plan-not-live")(reason);
  }
  return reply;
}

function replyClaimsRunSuccess(reply: string): boolean {
  if (!/\b(?:runs?|running|mileage|tempo|intervals?)\b/i.test(reply)) return false;
  return /\b(?:i(?:['’]ve| have)?\s+(?:now\s+)?(?:set|saved|updated|changed|adjusted|moved|shortened|lengthened|scheduled|swapped|added)|(?:is|are)\s+(?:now\s+)?(?:set|saved|updated|changed|on\s+the\s+plan|live|scheduled))\b/i.test(
    reply
  );
}

function runWeekLanded(applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>): boolean {
  return applied.some((entry) => entry.type === "set_endurance_schedule" && !entry.error);
}

// The easy-run length they asked for, beside what this week's easy runs really are: the
// engine may hold a week under it, and "your runs are 8 km now" over a 4 km card is false.
function easyRunLengthReceipt(message?: string | null): string {
  const stated = repo.getStandingEnduranceSchedule()?.easy_km ?? null;
  if (stated == null) return "Saved: the coach sizes your easy runs again.";
  const units = distanceUnitSaid(message) ?? athleteUnits().distance;
  const saved = `Saved: your easy runs aim for about ${distanceWords(stated, units)} from here on.`;
  const runs = ((weeklyRunPlan() as any)?.runs ?? [])
    .filter((run: any) => run.kind_label === "easy" && Number(run.target_distance_km) > 0)
    .map((run: any) => Number(run.target_distance_km));
  if (!runs.length) return saved;
  const now = Math.max(...runs);
  return now < stated * 0.95
    ? `${saved} This week they stay near ${distanceWords(now, units)}, because your recent running or recovery calls for less.`
    : `${saved} This week's are already there.`;
}

// The stored run week read back, in words, with its reach in time said plainly: a
// one-week move says it is this week only and names the usual days next week returns
// to; a standing write says it holds every week.
function runWeekReceipt(
  applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>,
  message?: string | null
): string {
  const words = (days: ReadonlyArray<{ dow: number; kind: string }>) => runDayWords(days, { and: true });
  const moved = applied.find(
    (entry) =>
      entry.type === "set_endurance_schedule" && !entry.error && (entry.result as any)?.scope === "this_week"
  );
  if (moved) {
    const result = moved.result as { week?: string; week_start?: string };
    const next = result.week === "next";
    const week = repo.getEnduranceSchedule(result.week_start);
    const usual = repo.getStandingEnduranceSchedule()?.days ?? [];
    const session = week?.week_move?.quality_stated && week.quality ? qualityWords(week.quality) : null;
    const moveDays = week?.week_move ? runDayWords(week.days, { and: true, quality: session }) : "";
    const after = next ? "The week after" : "Next week";
    const back = usual.length
      ? `${after} goes back to your usual days (${words(usual)}).`
      : `${after} the coach places your runs by its own spacing again.`;
    const saved = `Saved for ${next ? "next" : "this"} week only`;
    return moveDays ? `${saved}: ${moveDays}. ${back}` : `${saved}. ${back}`;
  }
  const said = new Set(
    applied.flatMap((entry) =>
      entry.type === "set_endurance_schedule" && !entry.error ? ((entry.result as any)?.said ?? []) : []
    )
  );
  const length = said.has("easy_km") ? easyRunLengthReceipt(message) : "";
  if (length && !said.has("days")) return length;
  const schedule = repo.getStandingEnduranceSchedule();
  const days = schedule?.days ?? [];
  // Only a turn that spoke of run days can have cleared them.
  if (!days.length && !said.has("days")) return "";
  if (!days.length) return "Your stated run days are cleared; the coach places your runs by its own spacing again.";
  return `Saved as your standing run week: ${runDayWords(days, { and: true, optional: repo.optionalRunDows(schedule) })}. That holds every week until you change it, not just this one.${length ? ` ${length}` : ""}`;
}

// The run counterpart to reconcileChatPlanReply: whatever the model said it would do,
// the athlete-facing receipt is composed from the stored run READ BACK after the
// apply. A run that did not land — refused as ambiguous, held for review, or verified
// against the store and found missing — says so in plain words.
export function reconcileChatRunReply(
  reply: string,
  message: string | null | undefined,
  applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>
): string {
  const today = localDateISO();
  const entries = applied.filter((entry) => entry.type === "set_run");
  if (!entries.length) {
    // A landed run-week change is a run change; its receipt is already on the reply.
    if (runWeekLanded(applied)) return reply;
    if (hasExplicitRunEditIntent(message) && replyClaimsRunSuccess(reply)) {
      return pickDayVariant(RUN_NOT_SAVED_VARIANTS, today, "chat-run-not-saved");
    }
    return reply;
  }
  const results = entries.map((entry) => recordOrNull(entry.result) ?? {});
  const verified = results.filter((result) => result.verified === true);
  const scheduled = results.filter((result) => result.verified !== true && result.scheduled === true);
  const held = results.filter(
    (result) => result.verified !== true && result.scheduled !== true && result.review_required === true
  );
  const failed = results.filter(
    (result) => result.verified !== true && result.scheduled !== true && result.review_required !== true
  );

  const lines: string[] = [];
  if (verified.length) {
    const receipts = verified.map((result: any) => {
      const check = recordOrNull(result.verification) as any;
      return `day ${check?.day_number}: ${describeRun(check?.run)}`;
    });
    lines.push(
      `Saved and verified — ${receipts.join("; ")}. Your lifting on ${verified.length > 1 ? "those days" : "that day"} is untouched.`
    );
  }
  for (const result of scheduled) {
    const decision = recordOrNull((result as any).decision);
    const boundary = String((result as any).effective_date ?? decision?.effective_date ?? "the next training boundary");
    lines.push(
      `That run change is scheduled for ${boundary}; say Undo before it lands if you'd rather keep this week as it is.`
    );
  }
  if (held.length) {
    lines.push(pickDayVariant(RUN_HELD_FOR_REVIEW_VARIANTS, today, "chat-run-held"));
  }
  for (const result of failed) {
    const check = recordOrNull((result as any).verification) as any;
    const mismatches = Array.isArray(check?.mismatches) ? check.mismatches : [];
    const reason = String(
      (result as any).error ??
        (mismatches.length && !mismatches.includes("not_applied")
          ? `the stored run doesn't match what you asked for (${mismatches.join(", ")})`
          : "the run write did not land")
    );
    lines.push(pickDayVariant(RUN_NOT_LIVE_VARIANTS, today, "chat-run-not-live")(reason));
  }
  const receipt = lines.join(" ");
  // Model prose that claimed the write already happened is replaced, not decorated —
  // the server receipt is the only truthful account of what is stored.
  if (!verified.length && replyClaimsRunSuccess(reply)) return receipt;
  return appendReceipt(reply, receipt);
}

// Prose asserting the drive / push changed ("I've set you to push", "push is on").
function replyClaimsDriveSet(reply: string): boolean {
  return /\b(?:i(?:['’]ve| have)?\s+(?:now\s+)?(?:set|switched|turned|put|opened)\b[\s\S]{0,40}\b(?:push|steady|drive|throttle)|(?:push|your drive)\s+is\s+(?:now\s+)?(?:on|set|live|active))\b/i.test(
    reply
  );
}

const DRIVE_NOT_SET_VARIANTS = [
  (reason: string) => `Your training drive did not change: ${reason}.`,
  (reason: string) => `The drive is unchanged: ${reason}.`,
] as const;

/** Why an action was not taken when a yes answered an offer from before this stretch of talk. */
export const STALE_OFFER_HELD = "that offer was from a while ago";

/**
 * The whole reply to a yes that came too late for its offer. It never says their words
 * were missing (they just said yes), and it repeats the question so the next yes is
 * plainly an answer to it. `offer` is the coach's own question, when it asked one.
 */
export function staleOfferReply(offer: string | null): string {
  const line = "That offer was from a while ago, so I left it as it is. Say yes again and I'll do it";
  return offer ? `${line}: “${offer}”` : `${line}.`;
}

/**
 * The truthful receipt for a training-drive statement: what was recorded (and until when),
 * what today still gives way to when something holds — the athlete's word stands and the
 * floors are said, never silently obeyed or overridden — or that nothing changed.
 */
export function reconcileTrainingDriveReply(
  reply: string,
  applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>
): string {
  const entries = applied.filter((entry) => entry.type === "set_training_drive");
  if (!entries.length) return reply;
  const today = localDateISO();
  const last = entries[entries.length - 1];
  if (last.error || recordOrNull(last.result)?.ok !== true) {
    const reason = String(last.error ?? recordOrNull(last.result)?.error ?? "it was not stored").replace(/\.$/, "");
    const line = pickDayVariant(DRIVE_NOT_SET_VARIANTS, today, "chat-drive-not-set")(reason);
    return replyClaimsDriveSet(reply) ? line : appendReceipt(reply, line);
  }
  const result = recordOrNull(last.result) ?? {};
  const read = recordOrNull(result.read) as any;
  const parts: string[] = [];
  if (read?.drive === "push" && read?.stance?.line) parts.push(String(read.stance.line));
  else if (read?.drive === "steady") parts.push("Your drive is back to steady.");
  const notes: unknown[] = Array.isArray(result.notes) ? result.notes : [];
  for (const note of notes) parts.push(String(note));
  if (read?.today?.line) parts.push(String(read.today.line));
  if (read?.drive === "push") parts.push("It's in Changes with a one-tap Undo.");
  return parts.length ? appendReceipt(reply, parts.join(" ")) : reply;
}

function replyClaimsNutritionTargetSet(reply: string): boolean {
  return /\b(?:i(?:['’]ve| have)?\s+(?:now\s+)?(?:set|updated|changed|adjusted|lowered|raised|moved|locked(?:\s+in)?)\b[^.!?\n]{0,60}\b(?:calori\w*|kcal|target|goal)|(?:calorie|kcal|daily|nutrition)\s+(?:target|goal)\s+is\s+now\b)/i.test(
    reply
  );
}

const NUTRITION_TARGET_NOT_SET_VARIANTS = [
  (reason: string) => `Your calorie target did not change: ${reason}.`,
  (reason: string) => `The calorie target is unchanged: ${reason}.`,
] as const;

const kcalWords = (n: number): string => `${Math.round(n).toLocaleString("en-US")} kcal`;

/**
 * The truthful receipt for a chat-set calorie target: the number that LANDED (the
 * lean-safe floor may have raised it above what was asked), or that nothing changed —
 * replacing a reply that claimed a target it did not set.
 */
export function reconcileNutritionTargetReply(
  reply: string,
  applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>
): string {
  const entries = applied.filter((entry) => entry.type === "set_nutrition_target");
  if (!entries.length) return reply;
  const last = entries[entries.length - 1];
  const result = recordOrNull(last.result);
  const landedKcal = Number(result?.target_kcal);
  if (last.error || !result || !Number.isFinite(landedKcal)) {
    const reason = String(last.error ?? "it was not stored").replace(/\.$/, "");
    const line = pickDayVariant(NUTRITION_TARGET_NOT_SET_VARIANTS, localDateISO(), "chat-nutrition-target-not-set")(reason);
    return replyClaimsNutritionTargetSet(reply) ? line : appendReceipt(reply, line);
  }
  const requested = Number(result.requested_kcal);
  const inForce = Number(result.in_force_kcal) > 0 ? Number(result.in_force_kcal) : landedKcal;
  const protein = Number(result.in_force_protein_g ?? result.protein_g);
  const proteinBit = Number.isFinite(protein) && protein > 0 ? ` with ${Math.round(protein)} g protein` : "";
  const why = result.held_for_question
    ? "I have one question open with you first, so it stays at"
    : result.held_at_maintenance
      ? "food rests at maintenance for now, so it stays at"
      : "the lean-safe floor for your goal holds it at";
  const starts = result.own_cut_starts ? ` A number of your own under that can start from ${result.own_cut_starts}.` : "";
  const raised =
    Number.isFinite(requested) && inForce > requested
      ? ` You asked for ${kcalWords(requested)}; ${why} ${kcalWords(inForce)}.${starts}`
      : "";
  // The number asked for is never left standing in the reply beside another that landed.
  const asked = Math.round(Number(result.requested_protein_g));
  const held = result.protein_held === true && asked > 0;
  const claim = new RegExp(`(?<!\\d)${asked} ?(?:g|grams)\\b`, "i");
  const said = held
    ? reply
        .split("\n")
        .map((line) => line.split(/(?<=[.!?])\s+/).filter((sentence) => !claim.test(sentence)).join(" "))
        .join("\n")
        .trim()
    : reply;
  const proteinHeld =
    held && !(protein > 0)
      ? ` I haven't set ${asked} g of protein: that number is your care team's to give.`
      : held && Number.isFinite(protein)
        ? foodNumbersGuardedNow()
          ? ` Protein stays at ${Math.round(protein)} g, not ${asked} g.`
          : ` Protein stays at ${Math.round(protein)} g for now. ${proteinInsistWords(asked)}`
        : "";
  return appendReceipt(
    said,
    `Your daily target is now ${kcalWords(inForce)}${proteinBit}, from today.${raised}${proteinHeld}`
  );
}

export function reconcileStrengthObjectiveReply(
  reply: string,
  message: string | null | undefined,
  applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>
): string {
  if (!hasExplicitStrengthObjectiveIntent(message)) return reply;
  const today = localDateISO();
  const entries = applied.filter((entry) => entry.type === "set_strength_objective");
  if (!entries.length) {
    if (
      /\b(?:i(?:['’]ve| have)?\s+(?:saved|set|updated|created)|(?:strength\s+)?(?:goal|target|objective)\s+is\s+(?:now\s+)?(?:saved|set|active|live))\b/i.test(
        reply
      )
    ) {
      return pickDayVariant(STRENGTH_OBJECTIVE_NOT_SAVED_VARIANTS, today, "chat-objective-not-saved");
    }
    return reply;
  }
  const results = entries.map((entry) => recordOrNull(entry.result) ?? {});
  const verified = results.length > 0 && results.every((result) => result.ok === true && result.verified === true);
  if (!verified) {
    const reason = String(entries.find((entry) => entry.error)?.error ?? "the stored objective did not verify");
    return pickDayVariant(STRENGTH_OBJECTIVE_UNVERIFIED_VARIANTS, today, "chat-objective-unverified")(reason);
  }
  const objective = results.at(-1)?.objective as any;
  const exercise = String(objective?.exercise ?? "the anchor lift");
  const target = Number(objective?.target_est_1rm);
  // A reps goal stores 0 in target_est_1rm: say its reps, never "0 lb".
  const repsTarget = Number(objective?.target_reps);
  const repsSets = Number(objective?.target_sets);
  const receipt =
    objective?.target_kind === "bodyweight_reps" && repsTarget > 0
      ? `Strength objective saved and verified: ${exercise}, ${repsSets > 1 ? `${repsSets} × ${repsTarget}` : `${repsTarget} reps`} at bodyweight.`
      : Number.isFinite(target) && target > 0
        ? `Strength objective saved and verified: ${exercise} to ${target} lb estimated 1RM.`
        : `Strength objective saved and verified: ${exercise}.`;
  return appendReceipt(reply, receipt);
}

// Prose claiming the structure request was handed off. Subject-anchored the same way
// replyClaimsRunSuccess is: an honest sentence ("I can't change your split from here")
// shares vocabulary with the false claim, so only the hand-off ASSERTION counts.
function replyClaimsStructureFlagged(reply: string): boolean {
  return /\b(?:i(?:['’]ve| have| will|['’]ll)?\s+(?:now\s+)?(?:flagged|flag|pass(?:ed)?|sen[dt]|rout(?:ed|e)|hand(?:ed)?\s+(?:it|that|this)\s+(?:off|over))\b[\s\S]{0,60}\b(?:coach|coaching)\s+lane\b|\b(?:coach|coaching)\s+lane\b[\s\S]{0,40}\b(?:has|got|will get|picks? (?:it|that) up)\b)/i.test(
    reply
  );
}

// Prose asserting a goal is locked/saved. Subject-anchored like replyClaimsRunSuccess:
// the honest corrections above share vocabulary ("goal", "unchanged", "will save"), so
// only the positive ASSERTION counts — "locking in", "your goal is now set".
function replyClaimsGoalSaved(reply: string): boolean {
  return /\block(?:ing|ed)?\s+(?:it\s+|that\s+)?in\b|\bgoal\b.{0,30}\b(?:is\s+)?(?:now\s+)?(?:set|saved|updated|locked|active|live)\b|\b(?:i(?:['’]ve| have)?\s+)?(?:set|saved|updated|locked)\b.{0,25}\bgoal\b/i.test(
    reply
  );
}

// The goal-identity counterpart to reconcileStrengthObjectiveReply. The failure this
// closes is real and quiet: the athlete negotiates a goal over several messages, the
// per-message gate strips the fields, and the model's prose says "locking it in" over
// a write that never happened — the athlete walks away believing a goal the brain
// cannot see. When goal fields APPLIED, a receipt states exactly what was saved; when
// they were DROPPED, a lock-claiming reply is replaced with the honest correction; a
// reply that claimed nothing is left alone.
export function reconcileGoalIdentityReply(
  reply: string,
  droppedGoalFields: readonly string[],
  appliedGoalPatch: Record<string, unknown> | null
): string {
  const today = localDateISO();
  if (appliedGoalPatch && Object.keys(appliedGoalPatch).length) {
    const weight = Number(appliedGoalPatch.goal_weight_lb);
    const date = String(appliedGoalPatch.goal_date ?? "").trim();
    const mode = String(appliedGoalPatch.goal_mode ?? "").trim();
    const parts = [
      Number.isFinite(weight) ? `${weight} lb` : null,
      date ? `by ${date}` : null,
      mode ? `(${mode})` : null,
    ].filter(Boolean);
    const receipt = parts.length ? `Goal saved: ${parts.join(" ")}.` : "Goal saved.";
    return appendReceipt(reply, receipt);
  }
  if (!droppedGoalFields.length) return reply;
  if (replyClaimsGoalSaved(reply) && foodNumbersGuardedNow(today)) return GOAL_UNCHANGED_LINE;
  return replyClaimsGoalSaved(reply) ? pickDayVariant(GOAL_NOT_SAVED_VARIANTS, today, "chat-goal-not-saved") : reply;
}

// The counterpart to reconcileStrengthObjectiveReply for the structure hand-off. Chat
// promising to "flag it to your coach lane" and writing nothing is exactly the failure
// flag_training_structure exists to close, so the reply may only make that claim when
// the hand-off genuinely happened — and when it did, the receipt says what the SERVER
// will do with it, not what the model guessed: under lead / announce_first the coach is
// building the change and it lands at the named boundary with an Undo; under
// review_everything it will wait to be confirmed. Either way nothing has changed yet.
function structureHandOffReceipt(result: Record<string, unknown>): string {
  const today = localDateISO();
  const posture = String(result.posture ?? "");
  const built = result.built_decision as Record<string, unknown> | null | undefined;
  if (posture === "lands") {
    const landsOn = String(built?.effective_date ?? result.lands_on ?? "").trim();
    const when = landsOn ? ` ${describeLandingDay(landsOn)}` : " when the week next turns over";
    return pickDayVariant(STRUCTURE_HANDOFF_LANDS_VARIANTS, today, "chat-structure-handoff-lands")(when, !!built);
  }
  if (posture === "asks") {
    return pickDayVariant(STRUCTURE_HANDOFF_ASKS_VARIANTS, today, "chat-structure-handoff-asks")(!!built);
  }
  return pickDayVariant(STRUCTURE_HANDOFF_FLAGGED_VARIANTS, today, "chat-structure-handoff-flagged");
}

export function reconcileTrainingStructureReply(
  reply: string,
  applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>
): string {
  const today = localDateISO();
  const entries = applied.filter((entry) => entry.type === "flag_training_structure");
  if (!entries.length) {
    if (replyClaimsStructureFlagged(reply)) {
      return pickDayVariant(TRAINING_STRUCTURE_NOT_FLAGGED_VARIANTS, today, "chat-structure-not-flagged");
    }
    return reply;
  }
  const results = entries.map((entry) => recordOrNull(entry.result) ?? {});
  const verified = results.length > 0 && results.every((result) => result.ok === true && result.verified === true);
  if (!verified) {
    const reason = String(entries.find((entry) => entry.error)?.error ?? "the request did not read back");
    return pickDayVariant(TRAINING_STRUCTURE_UNVERIFIED_VARIANTS, today, "chat-structure-unverified")(reason);
  }
  return appendReceipt(reply, structureHandOffReceipt(results.at(-1) ?? {}));
}

// Prose claiming a session was logged. Only consulted when the log_activity guard
// dropped something and nothing else landed as an activity, so a negated sentence
// that also matches ("I haven't logged that session") earns a line that is true anyway.
const ACTIVITY_CLAIM_NOUN = "(?:activity|session|workout|run|ride|walk|hike|swim|class|yoga|training|cardio)";
const ACTIVITY_CLAIM = new RegExp(
  `\\b(?:logged|recorded|saved|added)\\b[^.!?\\n]{0,60}?\\b${ACTIVITY_CLAIM_NOUN}\\b|\\b${ACTIVITY_CLAIM_NOUN}\\s+(?:is\\s+|was\\s+|has\\s+been\\s+)?(?:now\\s+)?(?:logged|recorded|saved)\\b`,
  "i"
);

// The log_activity guard's counterpart. The guard drops an activity that names no
// finished session (an intention, a truncated message) — the pills stay honest, but
// the model's prose may still say "Logged your session". When the guard dropped
// something, no activity landed this turn, and the prose claims one did, a truthful
// line goes under it. A reroute (weight / BP) is not a drop: that reading landed,
// and its own pill says where.
export function reconcileMisfiledActivityReply(
  reply: string,
  misfiled: readonly MisfiledCaptureNote[],
  applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>
): string {
  const dropped = misfiled.some((note) => note.outcome === "dropped" && note.reason !== "duplicate");
  if (!dropped) return reply;
  if (applied.some((entry) => entry.type === "log_activity" && !entry.error)) return reply;
  if (!ACTIVITY_CLAIM.test(reply)) return reply;
  return appendReceipt(reply, pickDayVariant(ACTIVITY_NOT_LOGGED_VARIANTS, localDateISO(), "chat-activity-not-logged"));
}

// Prose claiming the Undo already happened. Subject-anchored on purpose, exactly as
// replyClaimsRunSuccess is topic-anchored: an honest sentence ("nothing was reverted",
// "I couldn't put that back") shares every verb with the false claim and differs only
// in who is doing what, so a bare verb match would correct the truthful reply too.
function replyClaimsRevertSuccess(reply: string): boolean {
  return /\b(?:i(?:['’]ve| have)?\s+(?:now\s+|already\s+)?(?:reverted|undone|undid|restored|cancell?ed|rolled\s+(?:it|that|this|them|the\s+\S+|your\s+\S+)\s+back|put\s+(?:it|that|this|them|the\s+\S+|your\s+\S+)\s+back)|(?:it|that|this|the\s+(?:change|decision|update|plan|split|program)|your\s+(?:plan|split|program))(?:['’]s)?\s+(?:has\s+been|have\s+been|been|is|was|are|were)\s+(?:now\s+)?(?:reverted|rolled\s+back|undone|cancell?ed|put\s+back|restored))\b/i.test(
    reply
  );
}

// The Undo counterpart to reconcileChatPlanReply / reconcileChatRunReply. A
// revert_decision the athlete never authorized (the shared question guard) leaves no
// trace in `applied` — a refused action is not an applied one, and `applied` is the
// chat bubble's own receipt ledger — so the refused decision ids ride their own
// channel out of applyChatActions. Either way the decision is still live, so the false
// sentence never survives — the same rule reconcileChatRunReply applies to a run write
// that did not land, for the same reason: leaving it at the top of the bubble makes
// the server's account argue with itself. A reply that never claimed the Undo happened
// is returned untouched.
//
// This reconciler runs LAST, so what it reads is rarely what the model wrote: one
// bubble can claim both a plan/run change and an Undo, and the earlier reconcilers
// either REPLACE the whole prose (their write did not land) or APPEND a receipt under
// it (their write did). Both shapes used to lose something.
//
//   - Replaced: the revert claim went with the discarded prose, and a claim-only guard
//     reading the rewritten text then said nothing about a decision the athlete asked
//     to undo and that is still live. So the claim is judged against the ORIGINAL model
//     reply, and the correction is APPENDED under the receipt — that receipt is
//     truthful and must not be thrown away.
//   - Appended: the reply is the model's prose followed by receipts, so replacing the
//     whole thing deleted a verified plan/objective receipt along with the false
//     sentence — the athlete's bench really did change and the bubble no longer said
//     so. Every append goes through `appendReceipt`, so `splitAppendedReceipts` can
//     take the same reply apart on the same shape: the correction takes the top and
//     the receipts keep their place below it.
//
// Both arms therefore keep every truthful receipt and drop only the false claim.
export function reconcileChatRevertReply(
  reply: string,
  applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>,
  refusedReverts: readonly number[],
  proposedReply: string
): string {
  const today = localDateISO();
  const failed = applied.filter(
    (entry) => entry.type === "revert_decision" && (recordOrNull(entry.result)?.ok !== true || !!entry.error)
  );
  // Nothing to correct: a true claim about a revert that really applied passes through.
  if (!failed.length && !refusedReverts.length) return reply;
  const claimsNow = replyClaimsRevertSuccess(reply);
  // Judged on the model's own words, not on the data alone: a reply that never claimed
  // the Undo happened stays untouched, deliberately.
  if (!claimsNow && !replyClaimsRevertSuccess(proposedReply)) return reply;
  let correction: string;
  if (failed.length) {
    const reason = String(
      recordOrNull(failed[0].result)?.error ?? failed[0].error ?? "the decision could not be rolled back"
    );
    correction = pickDayVariant(DECISION_REVERT_FAILED_VARIANTS, today, "chat-revert-failed")(reason);
  } else {
    const id = refusedReverts.find((value) => Number.isInteger(value) && value > 0);
    const how = id ? `undo decision ${id}` : "undo that decision";
    correction = pickDayVariant(DECISION_REVERT_NOT_AUTHORIZED_VARIANTS, today, "chat-revert-not-authorized")(how);
  }
  if (!claimsNow) return appendReceipt(reply, correction);
  return withoutLeadingProse(reply, proposedReply, correction);
}

// The claim is still standing, so the model's prose is still the head of the reply and
// anything appendReceipt put after it is a receipt to keep. Swap the head for the
// correction and re-append the rest. No receipts — or a reply this head did not build
// (no receipt variant reads as a revert claim, so a standing claim means the prose
// survived and that cannot happen today) — collapses to a plain replace.
function withoutLeadingProse(reply: string, proposedReply: string, correction: string): string {
  const split = splitAppendedReceipts(reply, proposedReply);
  if (!split?.receipts) return correction;
  return appendReceipt(correction, split.receipts);
}

// ── the day's running total is the server's arithmetic, never the model's ───────
// A food log is written AFTER the reply is generated, so a coach turn that says "that
// brings you to about 1,180 kcal" is adding this meal's estimate to the context's
// total in its head. Measured live (2026-10-16): it was wrong twice in one afternoon
// (said 1,090 when the day stood at 596; said 1,180 / 100 g when it was 1,324 / 132 g),
// and the athlete had to catch it. So once a food log has landed, a sentence that
// states a DAY-level figure is kept when ANY figure in it matches the day as the server
// reads it (today's total, what is left, the target, or the pre-meal total) and dropped
// only when it states day figures and none of them match; the server's own line then
// follows. A per-meal figure ("the steak was about 700 kcal") carries no day cue and is
// never judged. A reply that claims no total is returned untouched.
// STRONG cues are about the DAY and are judged wherever they appear. WEAK cues ("brings you
// to", "you're at") also introduce per-meal figures ("that brings you 55 g of protein"), so they
// count only when the sentence does not point at a meal.
const INTAKE_STRONG_CUE =
  /\b(?:so far|for the day|today so far|(?:day|daily|running) total|your total|(?:kcal|calories|protein)\s+(?:left|remaining|to go)|(?:left|remaining|room)\s+(?:for|to)|to go for the day)\b/i;
const INTAKE_WEAK_CUE =
  /\b(?:brings? you to|bring(?:s|ing)? (?:it|that|the day) to|you(?:['’]re| are)\s+(?:now\s+)?(?:at|around|roughly|about)|leav(?:es|ing)\s+you)\b/i;
const INTAKE_MEAL_REF =
  /\b(?:this|that|the|your|a)\s+(?:\w+\s+){0,2}(?:meal|lunch|dinner|breakfast|snack|plate|steak|bowl|shake|serving|portion|sandwich|burger)\b/i;
const INTAKE_KCAL_FIGURE = /(\d[\d,]*(?:\.\d+)?)\s*(?:k?cals?\b|calories\b)/gi;
const INTAKE_PROTEIN_FIGURE = /(\d[\d,]*(?:\.\d+)?)\s*g\s*(?:of\s+)?protein\b/gi;
const INTAKE_LINE_VARIANTS: ((t: string) => string)[] = [
  (t) => `The day stands at ${t}.`,
  (t) => `Counting what is logged, today stands at ${t}.`,
];
// A list item, heading or table row is one unit: never split into "sentences".
const INTAKE_BLOCK_LINE = /^\s*(?:[-*•>]|\d+[.)]|#{1,6}\s|\|)/;
// A sentence ends at . ! ? after a real word (two+ letters, so "1." and "e.g." never split).
const INTAKE_SENTENCE_BREAK = /(?<=\b\w{2,}[.!?])\s+(?=[A-Z"'“(])/;

type IntakeTruth = {
  kcal: number;
  protein_g: number;
  before_kcal?: number | null;
  before_protein_g?: number | null;
  remaining_kcal?: number | null;
  remaining_protein_g?: number | null;
  target_kcal?: number | null;
  target_protein_g?: number | null;
};

function figures(sentence: string, re: RegExp): number[] {
  return [...sentence.matchAll(new RegExp(re.source, re.flags))]
    .map((m) => Number(m[1].replace(/,/g, "")))
    .filter((n) => Number.isFinite(n));
}

function near(value: number, truths: number[], tolerance: number): boolean {
  return truths.some((t) => Math.abs(value - t) <= tolerance);
}

/** Does this sentence state day-level figures that the server's day contradicts (none match)? */
export function sentenceContradictsIntake(sentence: string, intake: IntakeTruth): boolean {
  if (!(INTAKE_STRONG_CUE.test(sentence) || (INTAKE_WEAK_CUE.test(sentence) && !INTAKE_MEAL_REF.test(sentence)))) return false;
  const kcal = figures(sentence, INTAKE_KCAL_FIGURE).filter((n) => n >= 100);
  const protein = figures(sentence, INTAKE_PROTEIN_FIGURE).filter((n) => n >= 20);
  if (!kcal.length && !protein.length) return false;
  const nums = (...v: Array<number | null | undefined>) => v.filter((n): n is number => typeof n === "number");
  const kcalTruths = nums(intake.kcal, intake.before_kcal, intake.remaining_kcal, intake.target_kcal);
  const proteinTruths = nums(intake.protein_g, intake.before_protein_g, intake.remaining_protein_g, intake.target_protein_g);
  const kcalOk = kcal.some((n) => near(n, kcalTruths, Math.max(25, n * 0.03)));
  const proteinOk = protein.some((n) => near(n, proteinTruths, Math.max(3, n * 0.04)));
  // Any matching day figure means the sentence is about the day and got it right; a
  // stray meal figure beside it is not a contradiction.
  return !kcalOk && !proteinOk;
}

function filterIntakeLine(line: string, intake: IntakeTruth): { text: string; dropped: boolean } {
  const units = INTAKE_BLOCK_LINE.test(line) ? [line] : line.split(INTAKE_SENTENCE_BREAK);
  let dropped = false;
  const kept = units.filter((unit) => {
    if (!sentenceContradictsIntake(unit, intake)) return true;
    dropped = true;
    return false;
  });
  return { text: kept.join(" "), dropped };
}

export function reconcileChatIntakeReply(
  reply: string,
  applied: Array<{ type: ChatActionType; result?: unknown; error?: string }>,
  readDay: (date?: string) => any = (date) => flexedDayIntake(date)
): string {
  // A new log AND an amendment both move the day's total after the reply was written.
  const logs = applied.filter((entry) => (entry.type === "log_food" || entry.type === "update_food_note") && !entry.error);
  if (!logs.length) return reply;
  // The day the meal was logged on. getDayIntake() reads TODAY by default, so a meal
  // remembered for another day is never judged against today's figures.
  const today = localDateISO();
  let loggedKcal = 0;
  let knownBefore = true;
  for (const entry of logs) {
    const result = recordOrNull(entry.result);
    const date = typeof result?.date === "string" ? result.date : null;
    if (date && date !== today) return reply;
    // Only a NEW log has a knowable "before" (the total minus the meal); an amendment's delta is unknown.
    // The in-memory result is the hydrated food_notes row (`parsed.kcal`); `food` is only
    // stamped onto the STORED message after the reconcilers run (repo/chat.ts stampCaptureFood).
    const kcal = Number(recordOrNull(result?.parsed)?.kcal ?? recordOrNull(result?.food)?.kcal);
    if (entry.type === "log_food" && Number.isFinite(kcal)) loggedKcal += kcal;
    else if (entry.type === "update_food_note") knownBefore = false;
  }
  let day: any;
  try {
    day = readDay(today);
  } catch {
    return reply;
  }
  const totals = day?.totals;
  if (!totals || !Number.isFinite(Number(totals.kcal))) return reply;
  const round = (v: unknown) => (v != null && Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
  const intake: IntakeTruth = {
    kcal: Math.round(Number(totals.kcal)),
    protein_g: Math.round(Number(totals.protein_g) || 0),
    // The day as the model saw it, before this turn's meal landed.
    before_kcal: knownBefore ? Math.round(Number(totals.kcal) - loggedKcal) : null,
    remaining_kcal: round(day?.remaining?.kcal),
    remaining_protein_g: round(day?.remaining?.protein_g),
    target_kcal: round(day?.target?.kcal),
    target_protein_g: round(day?.target?.protein_g),
  };
  let dropped = false;
  const lines = reply.split("\n").map((line) => {
    const out = filterIntakeLine(line, intake);
    if (out.dropped) dropped = true;
    return out.dropped && !out.text.trim() ? null : out.text;
  });
  if (!dropped) return reply;
  const prose = lines
    .filter((line): line is string => line !== null)
    .join("\n")
    .replace(/\n{3,}/g, RECEIPT_JOIN)
    .trim();
  // A meal still waiting for its estimate leaves no total to state.
  if (Number(day?.pending) > 0) return appendReceipt(prose, "The day's total follows once that food is estimated.");
  const fmt = (n: number) => n.toLocaleString("en-US");
  const parts = [`${fmt(intake.kcal)} kcal and ${intake.protein_g} g protein`];
  if (intake.remaining_kcal != null && intake.target_kcal != null) {
    const left = [`${fmt(Math.max(0, intake.remaining_kcal))} kcal`];
    if (intake.remaining_protein_g != null) left.push(`${Math.max(0, intake.remaining_protein_g)} g protein`);
    parts.push(`about ${left.join(" and ")} left of ${fmt(intake.target_kcal)}`);
  }
  const line = pickDayVariant(INTAKE_LINE_VARIANTS, today, "chat-intake-total")(parts.join(", "));
  return appendReceipt(prose, line);
}
