// THE BRIEF'S QUIET QUESTIONS — one read, one answer path (contract:
// src/contracts/brief-asks.ts). Pull, never push: a question waits on the Brief, and
// each is asked at most once.
//
//   - THE TRIP DAY IS NO LONGER ASKED. A planned lift day inside a trip (a `trip`
//     context event, src/repo/travel-days.ts) gets the lighter trip version laid down by
//     the coach the day before (routeTripVersions): a ONE-DAY plan adaptation (changes
//     carrying `until` = that date and `layer: 'trip'`) — each lift with a bodyweight
//     twin becomes it (in a bodyweight rep range), the rest stay a set lighter, and the
//     day after the plan goes back by itself (plan-adaptations.ts). A LAYER: it lies
//     over whatever the slot holds — a race adaptation stays in force beneath it. It
//     rides the ordinary autonomy path with the server-owned Undo; the Undo is "as
//     planned", remembered on the trip (`meta.lift_defaults`), never offered again.
//     An older client may still answer the retired "Lifting on the trip?" card
//     (`trip_lift:<date>`): yes / skip / easier still write through the paths they always
//     did, and where the coach already laid the trip version down they answer IT (yes
//     and skip undo it first; easier keeps it).
//   - AN ASKED RETURN, ONCE — only where the clinician floor holds it. A race adaptation
//     made around pain comes back by itself once that pain has settled
//     (autonomy-service.ts returnPainAdaptations); one the server marked clinical still
//     asks, and comes back on the one day the daily pass stamped it for
//     (src/repo/plan-adaptation-asks.ts) — "bring it back" applies the held draft,
//     "keep it" discards it; unanswered, it settles to keeping the adaptation.
//
// Never a gate: the day goes on as planned with no answer at all.
import { plannedActivities } from "../../repo/planned-activity.js";
import type {
  BriefAsk,
  BriefAskAnswer,
  BriefAskAnswerKey,
  BriefAskAnswerResult,
  BriefAsks,
} from "../../contracts/brief-asks.js";
import { db } from "../../db.js";
import { addDaysISO, isoDate, isoDay } from "../../lib/dates.js";
import { pickDayVariant } from "../../repo/brain/day-read-rules.js";
import { ageWorkAskOpen, answerAgeWork, balanceWorkWithoutLifting } from "../../repo/age-work-today.js";
import { invalidateDayRead } from "../../repo/day-read-cache.js";
import { addContextEvent, listContextEvents } from "../../repo/health.js";
import {
  askedAdaptationGroups,
  resurfacedAdaptationAsks,
  settleAskedAdaptations,
} from "../../repo/plan-adaptation-asks.js";
import { listWords } from "../../repo/plan-adaptations.js";
import { getPlan } from "../../repo/plan.js";
import { isoDow, WEEKDAY_NAMES } from "../../repo/profile.js";
import {
  applyProposal,
  createProposal,
  getProposal,
  listProposals,
  proposalStatus,
  setProposalStatus,
} from "../../repo/proposals.js";
import { localDateISO } from "../../repo/shared.js";
import { recordTripLiftAnswer, recordTripLiftDefault, tripEventOn } from "../../repo/travel-days.js";
import {
  TRIP_VERSION_AGENT,
  tripIsBounded,
  tripVersionDate,
  tripVersionWrittenFor,
} from "../../repo/trip-version.js";
import { applyAnsweredProposal, applyProposalWithAutonomy, revertDecision } from "../brain/autonomy-service.js";
import { lookAheadWeekAsOf } from "../training/plan-look-ahead.js";
import { planWeek, type PlanWeekPlanDay } from "../training/plan-week.js";

const TRIP_ASK_PREFIX = "trip_lift:";
const RETURN_ASK_PREFIX = "adaptation_return:";
const AGE_WORK_ASK_KEY = "age_work";

function safe<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/** A real day key off anything date-shaped (a timestamp's leading day), or null. */
function dayKey(value: unknown): string | null {
  return isoDate(isoDay(value));
}

function weekdayName(date: string): string {
  return WEEKDAY_NAMES[isoDow(date)] ?? "Tomorrow";
}

/** The plan strip's lift on `date` (the same cell the week strip prints), or null. */
function plannedLiftOn(date: string, today: string): PlanWeekPlanDay | null {
  const week = safe(() => planWeek(lookAheadWeekAsOf(date, today)), null);
  const cell = week?.days.find((d) => d.date === date) ?? null;
  const plan = cell?.plan_day ?? null;
  if (!plan || plan.role !== "strength" || plan.day_type === "rest" || cell?.session) return null;
  return plan;
}

/**
 * A context event already holds `date` as rest (a rest trade, an earlier "skip it"). A
 * calendar that cannot be read answers yes: nothing is laid over a day nobody can see.
 */
function dayAlreadyHeld(date: string): boolean {
  return safe(
    () =>
      (listContextEvents({}) as any[]).some(
        (e) =>
          e &&
          !e.archived &&
          e.meta?.claims_day === true &&
          String(e.start_date ?? "").slice(0, 10) <= date &&
          String(e.end_date ?? e.start_date ?? "").slice(0, 10) >= date
      ),
    true
  );
}

const RETURN_ANSWERS: readonly BriefAskAnswer[] = [
  { key: "bring_back", label: "Bring it back" },
  { key: "keep", label: "Keep it as is" },
];

function returnAsks(today: string): BriefAsk[] {
  return safe(() => resurfacedAdaptationAsks(today), []).map((ask) => ({
    key: `${RETURN_ASK_PREFIX}${ask.proposal_id}`,
    kind: "adaptation_return" as const,
    question: ask.question,
    detail: ask.detail,
    date: today,
    answers: [...RETURN_ANSWERS],
  }));
}

const AGE_WORK_QUESTIONS: readonly string[] = [
  "Want a few minutes of balance and bone work beside your training?",
  "Shall I put a short balance and bone block beside your training?",
];

/** One question, once, to someone whose week already stood (age-work-today.ts). */
function ageWorkAsk(today: string): BriefAsk[] {
  if (!safe(() => ageWorkAskOpen(today), false)) return [];
  return [
    {
      key: AGE_WORK_ASK_KEY,
      kind: "age_work",
      question: pickDayVariant(AGE_WORK_QUESTIONS, today, "age_work:ask"),
      detail: "Things like standing on one leg near a wall and getting up from a chair. Optional, and your plan stays as it is.",
      date: today,
      answers: [
        { key: "yes", label: "Add it" },
        { key: "no", label: "No thanks" },
      ],
    },
  ];
}

/**
 * Today's quiet questions. The trip eve no longer asks: the coach lays the lighter trip
 * version down by itself (routeTripVersions), and its Undo is the "as planned". What is
 * left is the asked return of an adaptation the clinician floor holds. `now` is accepted
 * for older callers and no longer read.
 */
export function briefAsks(opts: { date?: string; now?: Date } = {}): BriefAsks {
  const today = dayKey(opts.date) ?? localDateISO();
  const support = safe(() => balanceWorkWithoutLifting(today), null);
  return { date: today, asks: [...returnAsks(today), ...ageWorkAsk(today)], ...(support ? { balance_work: support } : {}) };
}

// ---------- the trip version, laid down by the coach ----------

function tripVersionWords(
  lift: PlanWeekPlanDay,
  date: string,
  changes: readonly any[]
): { summary: string; rationale: string } {
  const day = weekdayName(date);
  const swapped = changes.filter((c) => c?.swap?.from).map((c) => String(c.swap.from));
  const summary = `${lift.name}, lighter on the trip — ${day} only.`;
  const lead = pickDayVariant(TRIP_VERSION_WHY, date, "trip-version:why")(day);
  const what = swapped.length
    ? ` ${listWords(swapped)} ${swapped.length === 1 ? "goes" : "go"} bodyweight; the rest is a set lighter where there's room.`
    : " Each lift is a set lighter where there's room.";
  return { summary, rationale: `${lead}${what} Undo keeps the day as planned.` };
}

const TRIP_VERSION_WHY: readonly ((day: string) => string)[] = [
  (day) => `${day} falls on your trip, so the lifting travels light and the plan comes back the day after.`,
  (day) => `You're away ${day}, so that lift day is the version a hotel room holds; the plan returns the day after.`,
  (day) => `${day} is a trip day: a lighter version of the lift, and the regular plan is back the next day.`,
];

export interface TripVersionOutcome {
  /** The trip day the pass read (tomorrow), or null when there was none to read. */
  date: string | null;
  /** routed: a trip version went through autonomy (see `tier`); none: nothing to do;
   *  done: the day was already handled (answered, or laid down before); unavailable: a
   *  read failed — nothing changed. */
  status: "routed" | "none" | "done" | "unavailable";
  proposal_id: number | null;
  tier: string | null;
  /** Earlier trip versions whose day has passed, retired quietly. */
  retired: number[];
}

// A trip version whose day has passed has nothing left to shape: a held one (review
// posture) or one that never landed is retired quietly, with its holds.
function retirePassedTripVersions(today: string): number[] {
  const retired: number[] = [];
  for (const proposal of safe(() => listProposals(50) as any[], [])) {
    if (proposal?.status !== "draft" || String(proposal?.agent ?? "") !== TRIP_VERSION_AGENT) continue;
    const date = tripVersionDate(proposal.parsed);
    if (!date || date >= today) continue;
    safe(() => setProposalStatus(Number(proposal.id), "superseded", { recordDecision: false }), null);
    retired.push(Number(proposal.id));
  }
  return retired;
}

/**
 * THE TRIP DEFAULT. Tomorrow is a planned lift day inside a BOUNDED trip (both dates
 * named, at most MAX_TRIP_VERSION_DAYS long — an undated or open-ended trip lays nothing
 * down): the coach lays the lighter trip version over it — the exact one-day layer the
 * "Easier" answer wrote (easierTripChanges) — and routes it through the ordinary autonomy
 * path. It never lands before its own day: lead schedules it (pending) for that morning's
 * boundary with the server-owned Undo once landed (it restores itself the day after),
 * announce_first announces it for that morning, review_everything holds it for a yes.
 * Each trip day is handled ONCE — remembered on the trip (`meta.lift_defaults`) AND by the
 * draft itself (any status), since a trip edit can replace the trip's meta — so an Undo,
 * a Hold or a discard is the athlete's "as planned" and it is never offered again; an
 * athlete who already answered the retired question on an older client keeps their
 * answer. Any read that fails changes nothing. Idempotent; run from the scheduler's tick.
 */
export function routeTripVersions(opts: { date?: string } = {}): TripVersionOutcome {
  const today = dayKey(opts.date) ?? localDateISO();
  const retired = retirePassedTripVersions(today);
  const tomorrow = addDaysISO(today, 1);
  const out = (status: TripVersionOutcome["status"], extra: Partial<TripVersionOutcome> = {}): TripVersionOutcome => ({
    date: tomorrow ?? null,
    status,
    proposal_id: null,
    tier: null,
    retired,
    ...extra,
  });
  if (!tomorrow) return out("none");
  const trip = safe(() => tripEventOn(tomorrow), null);
  if (!trip) return out("none");
  // The trip of a stay that is not certain is nobody's reason to lighten a lift.
  const planned = safe(() => plannedActivities(tomorrow, tomorrow, today).find((p) => p.trip_event_id === trip.id), undefined);
  if (planned && !planned.firm) return out("none");
  // Only a trip that names both its days and is short (repo/trip-version.ts): an undated
  // or open-ended one reads as covering every day, and would lighten every lift day.
  if (!tripIsBounded(trip.start_date, trip.end_date, tomorrow)) return out("none");
  if (trip.lift_answers[tomorrow] || trip.lift_defaults[tomorrow] != null) return out("done");
  const written = tripVersionWrittenFor(tomorrow);
  if (written == null) return out("unavailable");
  if (written) return out("done");
  // The week's cell for that day; a read that fails is not "no lift".
  let lift: PlanWeekPlanDay | null;
  try {
    const week = planWeek(lookAheadWeekAsOf(tomorrow, today));
    const cell = week?.days.find((d) => d.date === tomorrow) ?? null;
    const plan = cell?.plan_day ?? null;
    lift = plan && plan.role === "strength" && plan.day_type !== "rest" && !cell?.session ? plan : null;
  } catch {
    return out("unavailable");
  }
  if (!lift) return out("none");
  if (dayAlreadyHeld(tomorrow)) return out("none");
  let changes: any[];
  try {
    const day = (getPlan() as any[]).find((d) => Number(d?.day_number) === Number(lift!.day_number));
    if (!day) return out("none");
    changes = easierTripChanges(lift.day_number, tomorrow);
  } catch {
    return out("unavailable");
  }
  if (!changes.length) return out("none");
  const words = tripVersionWords(lift, tomorrow, changes);
  const proposal = createProposal(TRIP_VERSION_AGENT, `The trip version of ${lift.name} (${tomorrow})`, "", {
    summary: words.summary,
    rationale: words.rationale,
    changes: changes.map((c) => ({ ...c, reason: TRIP_VERSION_REASON })),
  }) as any;
  const proposalId = Number(proposal?.id);
  if (!(proposalId > 0)) return out("unavailable");
  // Remembered BEFORE routing: whatever the routing does, this day is never offered twice.
  recordTripLiftDefault(trip.id, tomorrow, proposalId);
  let routed: any = null;
  try {
    routed = applyProposalWithAutonomy(proposalId, {});
  } catch {
    routed = null;
  }
  const acted =
    routed?.ok === true &&
    routed?.superseded !== true &&
    (routed?.review_required === true || routed?.decision?.id != null);
  if (!acted && proposalStatus(proposalId) === "draft") {
    // Neither landed, scheduled nor held (a plan refusal, a premise gone in the same
    // breath): nothing is left behind.
    safe(() => setProposalStatus(proposalId, "superseded", { recordDecision: false }), null);
  }
  if (acted) safe(() => invalidateDayRead(tomorrow), undefined);
  return out(acted ? "routed" : "none", {
    proposal_id: proposalId,
    tier: acted ? String(routed?.tier ?? routed?.decision?.autonomy_tier ?? "") || null : null,
  });
}

const TRIP_VERSION_REASON = "A lighter, bodyweight version for one day on the trip; the plan comes back the day after.";

// ---------- the bodyweight version of a lift ----------

interface BodyweightTwin {
  name: string;
  rep_low: number;
  rep_high: number;
}

// By movement pattern, the version a hotel room holds, in a rep range bodyweight work
// suits (never the loaded lift's 3–5). Most specific first: a calf raise is a calf raise
// whatever machine it names, and an isolation, a carry or a hold has no clean twin — it
// keeps its slot one set lighter, with a note. Whatever the slot's load (positive, null =
// bodyweight, negative = assisted), a lift with a twin takes it: an assisted chin-up
// needs the machine as much as a barbell row needs the bar.
const CALF = /\bcalf\b/i;
const NO_TWIN =
  /\b(extensions?|curls?|fly|flyes?|kickbacks?|push-?downs?|shrugs?|upright rows?|face pulls?|pull-?overs?|lateral raises?|front raises?|rear delt|skull ?crushers?|straight[- ]arm|abduct(?:ion|ors?)?|adduct(?:ion|ors?)?|carry|carries|walks?|holds?|planks?)\b/i;
const BODYWEIGHT_TWINS: readonly [RegExp, BodyweightTwin][] = [
  [/\b(split squat|lunges?|step[- ]?ups?|bulgarian)\b/i, { name: "Reverse Lunge", rep_low: 8, rep_high: 12 }],
  [/\b(squats?|leg press|hack)\b/i, { name: "Bodyweight Squat", rep_low: 12, rep_high: 20 }],
  [
    /\b(deadlifts?|rdl|romanian|good mornings?|hip thrusts?|glute bridges?|hinge)\b/i,
    { name: "Single-Leg Glute Bridge", rep_low: 10, rep_high: 15 },
  ],
  [/\b(overhead|shoulder press|military|ohp|push press|arnold|pike)\b/i, { name: "Pike Push-Up", rep_low: 6, rep_high: 10 }],
  [
    /\b(bench|chest press|floor press|incline press|dumbbell press|press-?ups?|push-?ups?|dips?)\b/i,
    { name: "Push-Up", rep_low: 8, rep_high: 15 },
  ],
  [/\b(rows?|pulldowns?|pull-?ups?|chin-?ups?|pull downs?)\b/i, { name: "Inverted Row", rep_low: 8, rep_high: 12 }],
];
const CALF_TWIN: BodyweightTwin = { name: "Single-Leg Calf Raise", rep_low: 12, rep_high: 20 };

const EASIER_NOTE = "On the trip: one set lighter, with whatever is there — bodyweight is plenty.";
const EASIER_NOTE_SAME_SETS = "On the trip: with whatever is there — bodyweight is plenty.";

export function bodyweightTwin(name: string): BodyweightTwin | null {
  if (CALF.test(name)) return CALF_TWIN;
  if (NO_TWIN.test(name)) return null;
  for (const [pattern, twin] of BODYWEIGHT_TWINS) if (pattern.test(name)) return twin;
  return null;
}

/** The one-day changes that make plan day `dayNumber` its bodyweight version on `date`. */
export function easierTripChanges(dayNumber: number, date: string): any[] {
  const day = safe(() => (getPlan() as any[]).find((d) => Number(d?.day_number) === Number(dayNumber)), null);
  const items = (Array.isArray(day?.items) ? day.items : []).filter((it: any) => String(it?.kind ?? "") !== "cardio");
  const onDay = new Set(items.map((it: any) => String(it?.exercise ?? "").toLowerCase()));
  const used = new Set<string>();
  const reason = "A lighter, bodyweight version for one day on the trip, at your answer.";
  const changes: any[] = [];
  for (const it of items) {
    const name = String(it?.exercise ?? "").trim();
    if (!name) continue;
    const twin = bodyweightTwin(name);
    const sets = Number(it?.sets);
    const lighter = Number.isFinite(sets) && sets >= 3 ? sets - 1 : null;
    const key = twin?.name.toLowerCase() ?? "";
    if (twin && key !== name.toLowerCase() && !used.has(key) && !onDay.has(key)) {
      used.add(key);
      changes.push({
        day_number: dayNumber,
        swap: { from: name, to: twin.name },
        ...(lighter ? { sets: lighter } : {}),
        rep_low: twin.rep_low,
        rep_high: twin.rep_high,
        until: date,
        layer: "trip",
        reason,
      });
      continue;
    }
    // No twin (or it is the twin already, or the twin is on the day): the lift stays,
    // a set lighter where there is room, with the note.
    changes.push({
      day_number: dayNumber,
      exercise: name,
      ...(lighter ? { sets: lighter } : {}),
      note: lighter ? EASIER_NOTE : EASIER_NOTE_SAME_SETS,
      until: date,
      layer: "trip",
      reason,
    });
  }
  return changes;
}

/** What the answer says landed: the lifts that went bodyweight by name, and what stayed. */
export function easierTripMessage(day: string, changes: readonly any[]): string {
  const swapped = changes.filter((c) => c?.swap?.from).map((c) => String(c.swap.from));
  const stayed = changes.filter((c) => !c?.swap && c?.exercise);
  const stayedNames = stayed.map((c) => String(c.exercise));
  const lighter = stayed.filter((c) => c.sets != null).length;
  const how =
    lighter === stayed.length ? "a set lighter" : lighter === 0 ? "as written" : "a set lighter where there's room";
  const verb = (names: string[], one: string, many: string) => (names.length === 1 ? one : many);
  const parts: string[] = [];
  if (swapped.length) parts.push(`${day}: ${listWords(swapped)} ${verb(swapped, "goes", "go")} bodyweight`);
  if (stayedNames.length) {
    const lead = swapped.length ? listWords(stayedNames) : `${day}: ${listWords(stayedNames)}`;
    parts.push(`${lead} ${verb(stayedNames, "stays", "stay")}, ${how}`);
  }
  return `${parts.join("; ")}. Your plan is back the day after.`;
}

// ---------- answers ----------

const ASK_GONE = "That question has already been answered, so nothing changed.";

function appliedDecisionFor(proposalId: number): number | null {
  const row = safe(
    () =>
      db
        .prepare(
          `SELECT id FROM brain_decisions
            WHERE source_ref_type = 'plan_proposal' AND source_ref_key = ? AND status = 'applied'
            ORDER BY id DESC LIMIT 1`
        )
        .get(String(proposalId)) as { id?: unknown } | undefined,
    undefined
  );
  const id = Number(row?.id);
  return id > 0 ? id : null;
}

/**
 * An older client answered the retired trip question for a day the coach already laid
 * the trip version over (`proposalId`). "easier" keeps (or lands) that version; "yes" and
 * "skip" first take it back — its Undo when it landed, a discard while it waits — and
 * then return null so the ordinary answer runs on the plan as planned. A take-back that
 * fails changes nothing and says so. Null too when the version is already gone.
 */
function answerLaidTripVersion(
  tripId: number,
  date: string,
  proposalId: number,
  answer: BriefAskAnswerKey,
  key: string
): BriefAskAnswerResult | null {
  const status = proposalStatus(proposalId);
  if (status === "applied") {
    if (answer === "easier") {
      recordTripLiftAnswer(tripId, date, "easier");
      return {
        ok: true,
        key,
        answer,
        proposal_id: proposalId,
        message: `The lighter trip version is already in place for ${weekdayName(date)}. Your plan is back the day after.`,
      };
    }
    const decisionId = appliedDecisionFor(proposalId);
    const undone = decisionId ? revertDecision(decisionId, "answered: as planned") : { ok: false, error: undefined };
    if (!undone.ok) {
      return {
        ok: false,
        key,
        error: undone.error || "The lighter trip version couldn't be taken back just now, so nothing changed.",
      };
    }
    return null;
  }
  if (status === "draft") {
    if (answer === "easier") {
      // Held for a yes (review_everything): this tap IS the yes, landed the way the
      // "Easier" answer always landed.
      if ((getProposal(proposalId) as any)?.autonomy?.status === "review") {
        let landed = false;
        try {
          applyAnsweredProposal(proposalId);
          landed = proposalStatus(proposalId) === "applied";
        } catch {
          landed = false;
        }
        if (!landed) return { ok: false, key, error: "The lighter day couldn't be written, so nothing changed." };
        recordTripLiftAnswer(tripId, date, "easier");
        const changes = (getProposal(proposalId) as any)?.parsed?.changes ?? [];
        return { ok: true, key, answer, proposal_id: proposalId, message: easierTripMessage(weekdayName(date), changes) };
      }
      // Already on its way: it lands the morning of the trip day, never the eve.
      const onItsWay = ["pending", "announced"].includes(String((getProposal(proposalId) as any)?.autonomy?.status));
      if (!onItsWay) return { ok: false, key, error: "The lighter day couldn't be written, so nothing changed." };
      recordTripLiftAnswer(tripId, date, "easier");
      return {
        ok: true,
        key,
        answer,
        proposal_id: proposalId,
        message: `The lighter trip version is set for ${weekdayName(date)}. Your plan is back the day after.`,
      };
    }
    // Waiting for its boundary or held for a yes: set aside, its decisions with it.
    setProposalStatus(proposalId, "discarded");
    return null;
  }
  return null;
}

function answerTrip(date: string, answer: BriefAskAnswerKey, today: string): BriefAskAnswerResult {
  const key = `${TRIP_ASK_PREFIX}${date}`;
  if (answer !== "yes" && answer !== "skip" && answer !== "easier") {
    return { ok: false, key, error: "That isn't one of the answers to this question." };
  }
  const trip = safe(() => tripEventOn(date), null);
  if (!trip) return { ok: false, key, error: "There's no trip on that day any more, so nothing changed." };
  if (trip.lift_answers[date]) return { ok: false, key, error: ASK_GONE };
  // The coach already laid the trip version down for this day: an older client's answer
  // answers THAT change rather than writing a second one beside it.
  const laid = trip.lift_defaults[date];
  if (laid != null && laid > 0) {
    const settled = answerLaidTripVersion(trip.id, date, laid, answer, key);
    if (settled) return settled;
  }
  const lift = plannedLiftOn(date, today);
  if (answer === "yes") {
    recordTripLiftAnswer(trip.id, date, "yes");
    return { ok: true, key, answer, message: "Noted — the lift stays as planned." };
  }
  if (!lift) return { ok: false, key, error: "There's no lift planned that day any more, so nothing changed." };
  if (answer === "skip") {
    const event = addContextEvent({
      kind: "life_event",
      title: "Rest day — on the trip",
      detail: `You chose to skip ${lift.name} on the trip.`,
      start_date: date,
      end_date: date,
      meta: { claims_day: true, trip_skip: true, trip_id: trip.id },
    } as any) as any;
    recordTripLiftAnswer(trip.id, date, "skip");
    safe(() => invalidateDayRead(date), undefined);
    return {
      ok: true,
      key,
      answer,
      event_id: event?.id != null ? Number(event.id) : null,
      message: `Noted — ${weekdayName(date)} is a rest day. Nothing is owed for it.`,
    };
  }
  const changes = easierTripChanges(lift.day_number, date);
  if (!changes.length) return { ok: false, key, error: "There was nothing on that day to make lighter." };
  const proposal = createProposal("trip-ask", `A lighter ${lift.name} on the trip (${date})`, "", {
    summary: `${lift.name}, lighter on the trip — ${weekdayName(date)} only.`,
    rationale: "You asked for an easier day on the trip; the plan as it stood comes back the day after.",
    changes,
  }) as any;
  const proposalId = Number(proposal?.id);
  if (!(proposalId > 0)) return { ok: false, key, error: "The lighter day couldn't be written, so nothing changed." };
  try {
    // The ordinary apply, plus the server-owned Undo every plan change carries.
    applyAnsweredProposal(proposalId);
  } catch (error: any) {
    safe(() => setProposalStatus(proposalId, "discarded", { recordDecision: false }), null);
    return {
      ok: false,
      key,
      error: `The lighter day couldn't be written, so nothing changed. ${String(error?.message ?? "")}`.trim(),
    };
  }
  if (proposalStatus(proposalId) !== "applied") {
    safe(() => setProposalStatus(proposalId, "discarded", { recordDecision: false }), null);
    return { ok: false, key, error: "The lighter day couldn't be written, so nothing changed." };
  }
  recordTripLiftAnswer(trip.id, date, "easier");
  return {
    ok: true,
    key,
    answer,
    proposal_id: proposalId,
    message: easierTripMessage(weekdayName(date), changes),
  };
}

const RETURN_FAILED = "It couldn't be brought back just now, so nothing changed.";

function answerReturn(proposalId: number, answer: BriefAskAnswerKey): BriefAskAnswerResult {
  const key = `${RETURN_ASK_PREFIX}${proposalId}`;
  if (answer !== "bring_back" && answer !== "keep") {
    return { ok: false, key, error: "That isn't one of the answers to this question." };
  }
  // Only an asked return answers here — never any other draft by its id.
  const asked = safe(() => askedAdaptationGroups(), []).some((group) => group.proposal_id === proposalId);
  if (!asked || proposalStatus(proposalId) !== "draft") return { ok: false, key, error: ASK_GONE };
  // The asks settle on the server's own day, never the caller's.
  const today = localDateISO();
  if (answer === "keep") {
    setProposalStatus(proposalId, "discarded");
    settleAskedAdaptations(today);
    return {
      ok: true,
      key,
      answer,
      proposal_id: proposalId,
      message: "Kept as it is — ask whenever you want the regular plan back.",
    };
  }
  let applied: any = null;
  try {
    applied = applyProposal(proposalId);
  } catch (error: any) {
    return { ok: false, key, error: String(error?.message ?? "").trim() || RETURN_FAILED };
  }
  // A refusal comes back as {ok:false} with nothing saved: the ask stays as it was.
  if (applied?.ok === false || proposalStatus(proposalId) !== "applied") {
    const reason = typeof applied?.error === "string" && applied.error.trim() ? applied.error.trim() : RETURN_FAILED;
    return { ok: false, key, error: reason };
  }
  settleAskedAdaptations(today);
  return { ok: true, key, answer, proposal_id: proposalId, message: "Back to the regular plan." };
}

/** Answer one Brief question by its key. `{ok:false, error}` is the designed failure signal. */
export function answerBriefAsk(input: { key?: unknown; answer?: unknown; date?: unknown }): BriefAskAnswerResult {
  const key = String(input.key ?? "").trim();
  const answer = String(input.answer ?? "").trim() as BriefAskAnswerKey;
  const today = dayKey(input.date) ?? localDateISO();
  if (key === AGE_WORK_ASK_KEY) {
    if (answer !== "yes" && answer !== "no") return { ok: false, key, error: "That isn't one of the answers." };
    answerAgeWork(answer);
    const message = answer === "yes" ? "Added beside your training. Use it when you like." : "Left out. It won't come up again.";
    return { ok: true, key, answer, message };
  }
  if (key.startsWith(TRIP_ASK_PREFIX)) {
    const date = dayKey(key.slice(TRIP_ASK_PREFIX.length));
    if (!date) return { ok: false, key, error: "That question names no day I can read." };
    return answerTrip(date, answer, today);
  }
  if (key.startsWith(RETURN_ASK_PREFIX)) {
    const id = Math.trunc(Number(key.slice(RETURN_ASK_PREFIX.length)));
    if (!(id > 0)) return { ok: false, key, error: "That question names nothing I can find." };
    return answerReturn(id, answer);
  }
  return { ok: false, key, error: "That isn't a question the Brief asked." };
}
