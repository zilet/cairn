// READ ADHERENCE — the falsifiable half of the Brief.
//
// The morning read is the highest-frequency decision the brain makes, and until
// this module existed it predicted NOTHING: every `day_read` row in
// `brain_decisions` carried zero expectations, so it could never be wrong, so it
// could never teach anything. Two things live here.
//
// 1. The DECISION FINGERPRINT. The ledger used to compare the whole `signals`
//    blob to decide whether a read had changed, and `signals` moves all day (a
//    watch sync, a fuel bucket, a readiness field arriving). So one calendar day
//    produced ~19 immutable decision rows, 18 of them immediately superseded, and
//    `recent_decisions` in the coach context was nothing but day-read churn. The
//    fingerprint answers the narrower question the ledger actually asks — could
//    the RECOMMENDATION have changed? — off the read's own kind/focus/steer plus
//    the day-read input fingerprint (`dayReadInputFingerprint`, which is already
//    tuned to exactly that question).
//
// 2. The EXPECTATION. Same-day window, matures the next morning — unlike every
//    other expectation in the ledger, which waits one to four weeks, which is
//    precisely why this one is worth having: the loop finally produces conclusive
//    verdicts on a daily cadence instead of never.
//
// Nothing here changes a rest/easy/train threshold. Adherence is MEASURED and
// surfaced (operator diagnostics + coach context); the tuning decision it informs
// belongs to the athlete, not to this file. It is not a score and must never be
// rendered as one — VISION.md bans graded numbers about the person.
import { restsOn } from "../../readTracking.js";
import { keptRead, type KeptRead } from "../kept-read.js";
import { db } from "../../db.js";
import type { ProposedExpectation } from "../../brain/expectation-contract.js";
import {
  brainDecisionFingerprint,
  findBrainDecisionByFingerprint,
  recordDecision,
  setBrainExpectationStatus,
  transitionBrainDecision,
} from "../brain-decisions.js";
import {
  type ConclusiveDayReadCall,
  dayReadCall,
  dayReadCallNeedsHarm,
  dayReadCallRestsOnHarm,
  isConclusiveDayReadCall,
} from "./day-read-call.js";
import { getEnduranceGoal, getEnduranceSchedule, isoDow } from "../profile.js";
import { closedRunIntentOn, type FlexibleRunKind, weekRunClosures } from "../flexible-training-agenda.js";
import { withoutShadowActivities } from "../activity-shadow.js";
import { activeRecoveryWeek } from "../recovery-week.js";
import { plannedOutingIds } from "../planned-activity.js";
import { impactFamily, isKnownCrossTrainingDate } from "../cross-training-day.js";
import { recentEnduranceImpacts } from "../hybrid-load.js";
import { isEnduranceHoldDirective, listActiveDirectives } from "../directives-read.js";
import { longPeakTargetKm } from "../run-ramp.js";
import { rampInputsForRace } from "../race-sizing.js";
import { mondayOf } from "../../lib/dates.js";
import { readinessBand, readsRestGradeReadiness, SUPPORTIVE_READINESS } from "../readiness-bands.js";
import {
  nightPastBand,
  overnightBrakes,
  personalBand,
  restingHrContradictedByFloor,
  restingHrReadingVerified,
  type NightPast,
  type PersonalBand,
} from "../overnight-band.js";
import { SENSOR_MAX_AGE_DAYS, isReadDayReadiness, sensorIsCurrent } from "../sensor-freshness.js";
import { addDaysISO, daysBetweenISO, localDateISO } from "../shared.js";
import { currentTrainingDataVersion, registerTrainingCacheClear } from "../training-cache.js";
import { getTrainingIntent } from "../training-intent.js";
import {
  dayLoad,
  hardCardioDay,
  hardCardioDayIntense,
  longestRunNovelty,
  recentCardioLoadMedian,
  type TrainingLoad,
} from "../training-read.js";
import { isRaceDay } from "../race-recovery.js";
import { copyDeep, copyFlat, requestMemo } from "../request-memo.js";
import type { HrModel } from "../hr-model.js";
import { personalRunReadForRow, usablePersonalHrModel } from "../run-intensity.js";
import { isStatedEasyRpe } from "../stated-effort.js";

export const DAY_READ_ADHERENCE_METRIC = "day_read_adherence";
// ---------- TWO ERAS OF ONE METRIC (2026-10-16) ----------
// v1 verdicts written before the 2026-09-25 owner ruling (day-read-call.ts) judged the
// ATHLETE's behaviour — "did more than the read said" was `not_aligned` — and carry no
// `read_call`. Verdicts since judge the READ. Both shipped under one version string, so
// an operator could not tell a legacy behavioural miss from a read that was off. v2 is
// the judge-the-read era with the measurement fixes of this round (the true morning
// read, harm that can be UNKNOWN and looks 48 hours out, the stated week's own dose).
// Legacy rows are labelled `legacy_behavioural` wherever they are counted
// (brain-diagnostics-use-case.ts), never as an unrecorded call.
export const DAY_READ_ADHERENCE_EVALUATOR_VERSION = "day-read-adherence-v2";
export const DAY_READ_ADHERENCE_LEGACY_EVALUATOR_VERSION = "day-read-adherence-v1";
// The era tag stored on every v2 verdict's `actual` (`evaluator_era`).
export const DAY_READ_JUDGED_ERA = "judged_read";
export const DAY_READ_LEGACY_ERA = "legacy_behavioural";

// The reads that make a claim about the day. `done` is an acknowledgement of work
// that ALREADY happened, so it predicts nothing and never earns an expectation.
export type PredictiveDayReadKind = "train" | "easy" | "rest";
export type DayReadKind = PredictiveDayReadKind | "done";

const PREDICTIVE_KINDS = new Set<string>(["train", "easy", "rest"]);

export function isPredictiveDayReadKind(value: unknown): value is PredictiveDayReadKind {
  return typeof value === "string" && PREDICTIVE_KINDS.has(value);
}

// ---------- THE SUPERSESSION INVARIANT ----------
//
// ONLY A NEW PREDICTION MAY CLOSE AN OLD ONE.
//
// A day's ledger holds every materially different read of that day, and the older
// ones are closed against the current one — which is right when the current one is
// itself a claim about the day: a morning that read rest and re-read train because
// the signals moved genuinely retires the rest call, and the expectation riding on it
// is honestly canceled rather than judged against a day it stopped describing.
//
// `done` is not that. It is an acknowledgement written AFTER the work, it predicts
// nothing (dayReadAdherenceExpectation returns null for it), and every training day
// ends in one. Letting it supersede meant the morning's train/easy read was retired
// by the very evidence that would have confirmed it: a live audit found 13 of 13
// train/easy reads over ten days closed this way, their expectations stamped
// `canceled` without the day ever being looked at. The loop could record divergence —
// a rest read stands, because a rest day writes no `done` — and essentially never
// compliance, which is the one asymmetry a learning loop must not have.
//
// The rule is enforced at the WRITE (recordDayReadDecision does not supersede for a
// non-predictive read) and read back at EVALUATION (dayReadExpectationSurvivesSupersession,
// which is what lets rows written before this heal). Both spellings are here so they
// cannot drift.
export function dayReadSupersedesPriorReads(kind: unknown): boolean {
  return isPredictiveDayReadKind(kind);
}

interface SupersessionCandidate {
  kind?: unknown;
  source_ref_type?: unknown;
  superseded_by?: unknown;
}

function isDayReadDecision(row: SupersessionCandidate): boolean {
  return String(row.kind ?? "") === "day_read" && String(row.source_ref_type ?? "") === "day_read";
}

function decisionActionKind(row: { action?: unknown; action_json?: unknown }): unknown {
  const action = row.action;
  if (action && typeof action === "object") return (action as Record<string, unknown>).kind;
  try {
    return JSON.parse(String(row.action_json ?? "null"))?.kind;
  } catch {
    return null;
  }
}

/**
 * Does this day-read decision's expectation SURVIVE the chain that closed it out?
 *
 * Two successors leave the claim standing, and both for the same reason — neither
 * takes the claim away from it:
 *
 *   • a NON-PREDICTIVE successor (`done`), which acknowledges work that already
 *     happened and predicts nothing; and
 *   • a successor making the SAME claim, which is the same read restated. A mid-day
 *     recompute that lands on the same kind is not a change of call, and retiring the
 *     morning's expectation for it was cancelling a prediction nothing had replaced.
 *
 * Anything else — a newer read of a DIFFERENT kind — is a genuine change of call and
 * still cancels, because the day it predicted stopped being the day it describes.
 *
 * Walks the whole chain, because a train → done → rest sequence IS a genuine
 * replacement. Returns false for anything that is not a day-read decision, and for any
 * decision terminal for its own reasons (reverted, rejected, canceled).
 */
export function dayReadExpectationSurvivesSupersession(decision: {
  id?: unknown;
  kind?: unknown;
  status?: unknown;
  source_ref_type?: unknown;
  superseded_by?: unknown;
  action?: unknown;
  action_json?: unknown;
}): boolean {
  if (!isDayReadDecision(decision)) return false;
  const status = String(decision.status ?? "");
  if (status !== "observed" && status !== "superseded") return false;
  // The claim this decision's own expectation rides on. Unknown (an old row with no
  // action) degrades to the narrower original rule: only acknowledgements survive.
  const ownKind = decisionActionKind(decision);
  let next = Number(decision.superseded_by);
  if (!Number.isInteger(next) || next <= 0) return false;
  const seen = new Set<number>();
  for (let hops = 0; hops < MAX_FINGERPRINT_HOPS; hops++) {
    if (seen.has(next)) return false;
    seen.add(next);
    let row: (SupersessionCandidate & { action_json?: unknown }) | undefined;
    try {
      row = db
        .prepare(`SELECT kind, source_ref_type, action_json, superseded_by FROM brain_decisions WHERE id = ?`)
        .get(next) as (SupersessionCandidate & { action_json?: unknown }) | undefined;
    } catch {
      return false;
    }
    if (!row || !isDayReadDecision(row)) return false;
    const kind = decisionActionKind(row);
    // A newer, DIFFERENT prediction about the day took ownership: the genuine cancel path.
    if (isPredictiveDayReadKind(kind) && kind !== ownKind) return false;
    const following = Number(row.superseded_by);
    if (!Number.isInteger(following) || following <= 0) return true;
    next = following;
  }
  return false;
}

// What a calendar day's training log actually says, graded the SAME way dayRead()
// grades it (discipline-aware `dayLoad`, plus the hard-cardio bump that makes a
// lifter's genuinely hard run count). Deliberately a separate small read rather
// than a peek at the cached `day_reads.signals`: that row holds END-of-day state
// and is rewritten all day, so it can silently answer a different question.
export interface DayTrainingTruth {
  date: string;
  sets: number;
  // Every logged activity that day, and the subset clearing dayRead's own "real
  // activity" bar (≥20 min or any logged distance) — an incidental ten-minute walk
  // is not the athlete defying a rest read.
  activities: number;
  real_activities: number;
  load: TrainingLoad | "none";
  // Any training at all was logged (a lifting set or a real activity). Same fact
  // dayRead publishes as `signals.trained_today`, computed the same way.
  trained: boolean;
  // The day graded hard or moderate — a genuinely LOADING day.
  above_easy: boolean;
  // Work was logged but nothing in it could be graded, so "did it stay easy?"
  // has no honest answer. Never treated as adherence OR divergence.
  ungraded_work: boolean;
  // ---- THE WEEK'S OWN DOSE (2026-10-16) ----
  // What part of the day was the athlete's STATED week executed as planned: the run
  // that closed a stated run day (`closedRunIntentOn`) taken at the effort its slot asks
  // for — graded by his personal HR model or his own stated effort, never raw watch
  // zones — or the habitual cross-training outing on its habitual weekday
  // (knownCrossTrainingDose). Null when none. Optional so a hand-built truth (tests,
  // older callers) reads as "no own dose".
  own_dose?: OwnDose | null;
  // `above_easy` with the own-dose outing(s) taken out: the day still graded above easy
  // on everything ELSE that was logged (a heavy lift on top, a second hard run). Equal
  // to `above_easy` when there is no own dose.
  above_easy_beyond_own_dose?: boolean;
  // Everything trained was the outing they had said they planned for the day, on a morning no
  // floor made quiet: a day the calendar left to it is a day that went as planned.
  as_planned?: true;
}

export type OwnDoseKind = "stated_long_run" | "stated_quality_run" | "stated_easy_run" | "habitual_cross_training" | "planned_activity";

export interface OwnDose {
  kinds: OwnDoseKind[];
  activity_ids: number[];
}

export interface DayTrainingTruthOptions {
  countsCardio?: boolean;
  cardioLoadMedian?: number | null;
  // The morning read's own signals, when the caller holds them: they say whether that
  // morning's run engine had already eased the stated quality session (a stated quality
  // day run hard against an eased morning is not the plan, so it is not exempt).
  morningSignals?: Record<string, unknown> | null;
}

function configuredEnduranceCountsAsTraining(): boolean {
  try {
    return getTrainingIntent().endurance_role !== "none";
  } catch {
    return false;
  }
}

export function dayTrainingTruth(date: string, opts: DayTrainingTruthOptions = {}): DayTrainingTruth {
  const countsCardio = opts.countsCardio ?? configuredEnduranceCountsAsTraining();
  const recoveryWeekActive = !!activeRecoveryWeek(date);
  const setRow = db
    .prepare(`SELECT COUNT(*) AS n FROM logged_sets l JOIN sessions s ON s.id = l.session_id WHERE s.date = ?`)
    .get(date) as { n?: number } | undefined;
  // A hand-logged shadow of a synced effort is one activity, not two, toward the
  // day's activity count (compared against a stored fingerprint downstream).
  const activityRows = withoutShadowActivities(
    db
      .prepare(
        `SELECT id, date, type, source, external_id, duration_min, distance_km FROM activities WHERE date = ? LIMIT 100`
      )
      .all(date) as Array<{
      id: number;
      date: string;
      type: string | null;
      source: string | null;
      external_id: string | null;
      duration_min: number | null;
      distance_km: number | null;
    }>
  );
  const sets = Number(setRow?.n ?? 0);
  const realActivities = activityRows.filter(
    (row) => (row.duration_min != null && Number(row.duration_min) >= 20) || row.distance_km != null
  ).length;
  let load = dayLoad(date, { countsCardio, recoveryWeekActive });
  if (load !== "hard" && !countsCardio) {
    const median = opts.cardioLoadMedian !== undefined ? opts.cardioLoadMedian : recentCardioLoadMedian(date);
    if (hardCardioDay(date, median)) load = "moderate";
  }
  const trained = sets > 0 || realActivities > 0;
  const aboveEasy = load === "hard" || load === "moderate";
  // The own-dose question is asked only of a day that graded above easy — a day that
  // stayed easy has nothing to exempt.
  // Every caller sees the SAME morning: a caller that holds the morning read's signals
  // passes them, every other one (the waiting check, the outcome lock, the re-open test)
  // reads them off the judged morning read here, so none of them judges a different day.
  const ownDose =
    aboveEasy && realActivities > 0
      ? safeOwnDoseOn(date, opts.morningSignals !== undefined ? opts.morningSignals : morningSignalsFor(date))
      : null;
  let aboveEasyBeyondOwnDose = aboveEasy;
  if (ownDose) {
    const excluded = new Set(ownDose.activity_ids);
    let rest = dayLoad(date, { countsCardio, recoveryWeekActive, excludeActivityIds: excluded });
    // The strength-led bump asks the whole day's cardio; it may only speak for what is
    // left once the own dose is out — an outing that is not part of the week.
    if (rest !== "hard" && !countsCardio) {
      const others = activityRows.filter((row) => !excluded.has(Number(row.id)));
      if (others.length) {
        const median = opts.cardioLoadMedian !== undefined ? opts.cardioLoadMedian : recentCardioLoadMedian(date);
        if (hardCardioDay(date, median)) rest = "moderate";
      }
    }
    aboveEasyBeyondOwnDose = rest === "hard" || rest === "moderate";
  }
  const asPlanned = trained && sets === 0 && wentAsPlanned(date, activityRows, opts.morningSignals);
  return {
    date,
    sets,
    activities: activityRows.length,
    real_activities: realActivities,
    load,
    trained,
    above_easy: aboveEasy,
    ungraded_work: trained && load === "none",
    own_dose: ownDose,
    above_easy_beyond_own_dose: aboveEasyBeyondOwnDose,
    ...(asPlanned ? { as_planned: true as const } : {}),
  };
}

// ---------- THE STATED WEEK'S OWN DOSE IS NOT A DIVERGENCE (2026-10-16) ----------
//
// An easy read on the Sunday the athlete's own week puts its long run, followed by that
// long run taken conversationally, is not the athlete going past the read: it is the
// week happening as he wrote it. The grade alone cannot see that — a long run is a heavy
// dose BY LENGTH (cardioEffort's own-length bar), so a conversational 18 km reads `hard`
// and the morning's easy read was scored as overridden. Live, that is most of the
// "too cautious" evidence on run days.
//
// So the run that closed a STATED run day (closedRunIntentOn — the week's own matcher,
// so a moved key run is still the planned run) is exempt when it was taken at the effort
// its slot asks for, judged the one way CLAUDE.md allows: his personal HR model
// (personalRunReadForRow) or his own stated effort (activities.rpe ≤ 4), never training
// effect, te_label or watch zones. Per slot:
//   • long    — the run that closed the long slot, exempt unless his model read it hard. Unknown
//               effort (no HR, no model, no stated word) is NOT exempt: silence never
//               vouches.
//   • quality — hard is what the slot is for, so it is exempt — unless the morning read
//               recorded that the run engine had already eased it (a threshold run
//               against an eased morning is not the plan).
//   • easy    — exempt only when it read easy.
// And the habitual cross-training outing on its habitual weekday (stated, else observed
// 2 of 6 weeks — knownCrossTrainingDose) is the week's own dose the same way the harm
// law already treats it; a hard RUN on that day is never excused by it.
//
// What is NOT exempt: anything else logged that day. `above_easy_beyond_own_dose` asks
// the grade again with the own dose taken out, so a heavy lift on top still counts.
function safeOwnDoseOn(date: string, morningSignals: Record<string, unknown> | null): OwnDose | null {
  try {
    return ownDoseOn(date, morningSignals);
  } catch {
    return null;
  }
}

/** Was every outing on `date` one they had planned, on a morning nothing protective held quiet? */
function wentAsPlanned(
  date: string,
  rows: ReadonlyArray<{ id: number }>,
  signals: Record<string, unknown> | null | undefined
): boolean {
  const planned = plannedOutingIds(date);
  if (!planned.length || !rows.every((row) => planned.includes(Number(row.id)))) return false;
  return !morningQuietWasFloor(signals !== undefined ? signals : morningSignalsFor(date));
}

type OwnDoseRunRow = {
  id: number;
  date: string;
  type: string | null;
  source: string | null;
  external_id: string | null;
  duration_min: number | null;
  distance_km: number | null;
  rpe: number | null;
  raw_text: string | null;
  avg_hr: number | null;
  hr_minutes: number | null;
  g_name: string | null;
  zones: string | null;
  structure: string | null;
  laps: string | null;
};

// The judged morning read's own signals (first-write state, see recordDayReadDecision),
// or null when the date has no morning read.
function morningSignalsFor(date: string): Record<string, unknown> | null {
  try {
    const decision = morningDecisionsByDate(date, date).get(date);
    if (!decision || decision.commentaryOnly) return null;
    const signals = (decision.context as Record<string, unknown> | null)?.signals;
    return signals && typeof signals === "object" ? (signals as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// WAS THE MORNING QUIET FOR A FLOOR? The own-dose exemption is about a quiet read the
// stated week outranks — never about one a floor produced. A morning whose own signals
// carry a health work-around (an injury, an illness, a painful joint), the athlete's
// run-down or very sore tap, a short night, a rest-grade reading, an applied recovery
// week, or the run engine's no-run floor is a morning the week's dose was NOT the plan:
// running it is a real divergence and is asked the harm test like any other.
// (Unknown signals — a legacy row with none — exempt nothing either way: the stated
// slot's own effort test above still applies.)
function morningQuietWasFloor(signals: Record<string, unknown> | null): boolean {
  if (!signals) return false;
  const s = signals as any;
  if (s.health_workaround) return true;
  const checkin = s.checkin;
  if (checkin && typeof checkin === "object") {
    if (checkin.energy != null && Number(checkin.energy) <= 2) return true;
    if (checkin.sleep_feel != null && Number(checkin.sleep_feel) <= 2) return true;
    if (checkin.soreness != null && Number(checkin.soreness) >= 4) return true;
  }
  const lastNight = Number(s.last_night?.total_min);
  if (Number.isFinite(lastNight) && lastNight > 0 && lastNight < 360) return true;
  const readiness = s.fatigue?.readiness;
  if (readiness?.freshness === "fresh" && readsRestGradeReadiness(readingNumber(readiness.current))) return true;
  if (s.recovery_week && typeof s.recovery_week === "object" && s.recovery_week.state === "applied") return true;
  if (s.stated_run_day?.dose === "rest") return true;
  if (s.signal_state?.action?.posture === "rest") return true;
  return false;
}

function morningEasedQuality(signals: Record<string, unknown> | null): boolean {
  const stated = (signals as any)?.stated_run_day;
  if (!stated || typeof stated !== "object") return false;
  if (stated.planned_kind !== "quality") return false;
  return stated.run_kind === "easy" || stated.dose === "rest";
}

function ownDoseOn(date: string, morningSignals: Record<string, unknown> | null): OwnDose | null {
  const kinds: OwnDoseKind[] = [];
  const ids: number[] = [];
  if (morningQuietWasFloor(morningSignals)) return null;
  const schedule = (() => {
    try {
      return getEnduranceSchedule(date);
    } catch {
      return null;
    }
  })();
  if (schedule?.days?.length) {
    // WHICH run closed WHICH stated slot is the week's own matcher (weekRunClosures, the
    // read closedRunIntentOn and the agenda share — cycle-free), so a moved key run is
    // still the planned run and an extra run on the day closes nothing.
    let closures: Array<{ activity_id: number; closed: FlexibleRunKind }> = [];
    try {
      const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
      const monday = addDaysISO(date, -((dow + 6) % 7)) ?? date;
      const sunday = addDaysISO(monday, 6) ?? date;
      closures = weekRunClosures(monday, sunday)
        .filter((closure) => closure.date === date && closure.closed != null)
        .map((closure) => ({ activity_id: Number(closure.activity_id), closed: closure.closed as FlexibleRunKind }));
    } catch {
      closures = [];
    }
    if (closures.length) {
      const rows = new Map(
        (
          db
            .prepare(
              `SELECT a.id AS id, a.date, a.type, a.source, a.external_id, a.duration_min, a.distance_km, a.rpe, a.raw_text,
                      MAX(ga.avg_hr) AS avg_hr,
                      MAX(COALESCE(ga.moving_min, ga.duration_min)) AS hr_minutes,
                      MAX(ga.name) AS g_name,
                      MAX(ga.hr_zones_json) AS zones,
                      MAX(ga.structure_json) AS structure,
                      MAX(ga.laps_json) AS laps
                 FROM activities a LEFT JOIN garmin_activities ga ON ga.activity_id = a.id
                WHERE a.date = ?
                GROUP BY a.id`
            )
            .all(date) as OwnDoseRunRow[]
        ).map((row) => [Number(row.id), row] as const)
      );
      let model: HrModel | null | undefined;
      const personalModel = (): HrModel | null => (model === undefined ? (model = usablePersonalHrModel(date)) : model);
      // His effort on one run, by his model or his word; null when neither speaks.
      const effortOf = (row: OwnDoseRunRow): "easy" | "steady" | "hard" | null => {
        if (isStatedEasyRpe(row.rpe)) return "easy";
        const personal = personalRunReadForRow(row, personalModel);
        if (!personal) return null;
        if (personal.hard) return "hard";
        return personal.effort === "easy" ? "easy" : "steady";
      };
      for (const closure of closures) {
        const row = rows.get(closure.activity_id);
        if (!row) continue;
        const effort = effortOf(row);
        const kind: OwnDoseKind | null =
          closure.closed === "long"
            ? effort != null && effort !== "hard"
              ? "stated_long_run"
              : null
            : closure.closed === "quality"
              ? morningEasedQuality(morningSignals)
                ? null
                : "stated_quality_run"
              : effort === "easy"
                ? "stated_easy_run"
                : null;
        if (!kind) continue;
        ids.push(Number(row.id));
        if (!kinds.includes(kind)) kinds.push(kind);
      }
    }
  }
  if (knownCrossTrainingDose(date)) {
    try {
      const known = isKnownCrossTrainingDate(date);
      if (known) {
        for (const impact of recentEnduranceImpacts(1, date)) {
          if (impact.date !== date || impact.family === "run" || impact.activity_id == null) continue;
          if (impactFamily(impact) !== known.sport_family) continue;
          ids.push(Number(impact.activity_id));
          if (!kinds.includes("habitual_cross_training")) kinds.push("habitual_cross_training");
        }
      }
    } catch {
      /* an unreadable cross-training read exempts nothing */
    }
  }
  // What they said they would do is their own dose however hard it was; the next morning
  // still has its say. (planned-activity.ts)
  const planned = plannedOutingIds(date);
  if (planned.length) {
    ids.push(...planned);
    kinds.push("planned_activity");
  }
  return ids.length ? { kinds, activity_ids: [...new Set(ids)] } : null;
}

// The training truth, or null if it could not be read. A ledger write must never fail
// because a truth query did — the caller degrades to "nothing is locked", which is the
// pre-existing behavior.
function safeDayTrainingTruth(date: string): DayTrainingTruth | null {
  try {
    return dayTrainingTruth(date);
  } catch {
    return null;
  }
}

export type ReadAdherenceOutcome = "followed" | "diverged" | "unclear";

// The exact test each read is held to, in plain words. Published alongside every
// count this module emits so the number can never travel without the sentence that
// says what it means.
export const READ_ADHERENCE_MEASURES: Readonly<Record<PredictiveDayReadKind, string>> = Object.freeze({
  train: "any training was logged",
  easy: "nothing above an easy day was logged",
  rest: "no training was logged",
});

// The prediction each read makes, in one place, so the evaluator and the rolling
// model can never disagree about what "followed" means:
//   rest  → no training session is logged that day
//   train → one is
//   easy  → training stays at or below easy
//
// WHAT THIS DOES NOT MEASURE. "Followed a train read" means training was LOGGED —
// not that it was hard, or long, or the session that was suggested. A twenty-minute
// mobility flush satisfies it. That asymmetry is deliberate and must stay: any bar
// separating "real training" from "not really training" would be an invented number
// and a graded judgment about the person, which VISION.md forbids. The signal this
// metric exists to make measurable is the REST read — mornings the Brief reads rest
// and the athlete trains anyway — and there "no training was logged" is exactly the
// right test. Read the train counts as engagement with the read, never as a verdict
// on effort.
export function readAdherenceOutcome(kind: string, truth: DayTrainingTruth): ReadAdherenceOutcome {
  switch (kind) {
    case "rest":
      return truth.trained && !truth.as_planned ? "diverged" : "followed";
    case "train":
      return truth.trained ? "followed" : "diverged";
    case "easy":
      // The stated week's own dose, executed as planned, is not a divergence: only
      // what was logged BEYOND it can take the day past the easy read (see ownDoseOn).
      if (easyReadPassed(truth)) return "diverged";
      if (truth.ungraded_work) return "unclear";
      return "followed";
    default:
      return "unclear";
  }
}

// ---------- THE READ'S CALL (day-read-call.ts) ----------
//
// The verdict on a day-read expectation judges the READ, never the athlete: the call
// vocabulary (held / vindicated / too_cautious / not_taken / unclear) and the words
// every surface speaks it in live in day-read-call.ts. What stays here is the part that
// needs the ledger: reading a stored verdict back as a call.

// The read's call as a stored verdict records it. Verdicts written before the call was
// recorded (`actual.read_call` absent) are read back through the same rule: a
// not_aligned quiet read is asked the harm test NOW, because its old verdict was only
// ever the behavioural fact and must not be rendered as the athlete's miss. Null when
// the row is not a conclusive day-read verdict.
export function dayReadCallFromVerdict(verdict: unknown, actual: unknown): ConclusiveDayReadCall | null {
  if (verdict !== "aligned" && verdict !== "not_aligned") return null;
  const stored = actual && typeof actual === "object" ? (actual as Record<string, unknown>) : null;
  if (isConclusiveDayReadCall(stored?.read_call)) return stored.read_call;
  const kind = String(stored?.read_kind ?? "");
  if (!isPredictiveDayReadKind(kind)) return null;
  if (verdict === "aligned") return "held";
  if (kind === "train") return "not_taken";
  // A legacy quiet read the day went past is asked the harm test NOW — and only an
  // ANSWERED test may name its call: an unmeasured day (harm `unknown`) derives nothing,
  // rather than inventing a "too cautious" out of silence.
  const date = String(stored?.read_date ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const harm = harmVerdictOnDay(date);
  if (harm.status === "unknown") return null;
  const call = dayReadCall(kind, "diverged", harm.evidence);
  return isConclusiveDayReadCall(call) ? call : null;
}

// ---------- an outcome the day has already decided ----------
//
// Within one calendar day the two facts these outcomes turn on only ever go TRUE:
// `trained` once a set or a real activity is logged, `above_easy` once the day grades
// moderate or hard. Nothing later in the day can take either back. So some outcomes
// LOCK the moment they happen and are no longer open questions:
//
//   rest  + trained    → diverged, and stays diverged
//   train + trained    → followed, and stays followed
//   easy  + above_easy → diverged, and stays diverged
//
// Everything else is still open (a train read with nothing logged yet may still be
// followed at 21:00), and an open claim is one a newer read may honestly take over.
//
// A SUPERSESSION MAY NOT ERASE A CLAIM THE DAY HAS ALREADY DECIDED. A morning that
// read rest and was re-read as train after the athlete had already trained is not a
// read whose day stopped describing it — it is a read the day answered. Cancelling it
// is how 13 of 22 predictions were being thrown away: the loop kept the evidence only
// on the days nothing happened.
export function dayReadOutcomeLocked(kind: unknown, truth: DayTrainingTruth): boolean {
  if (!isPredictiveDayReadKind(kind)) return false;
  if (kind === "rest" && truth.as_planned) return false;
  return kind === "easy" ? easyReadPassed(truth) : truth.trained;
}

// Did the day go past an EASY read? Above easy on what was logged beyond the stated
// week's own dose (ownDoseOn) — identical to `above_easy` on a day without one.
export function easyReadPassed(truth: DayTrainingTruth): boolean {
  if (!truth.above_easy) return false;
  return truth.own_dose ? truth.above_easy_beyond_own_dose !== false : true;
}

// The same question asked of a stored expectation, for the ONE evaluator branch that
// needs it. Kept here so the domain knowledge (which read predicts what, and when the
// day has settled it) stays in this module rather than leaking into the evaluator.
// Answers false for any other metric, so the caller needs no metric test of its own.
export function dayReadExpectationOutcomeLocked(expectation: {
  metric_key?: unknown;
  subject_key?: unknown;
  baseline?: unknown;
}): boolean {
  if (String(expectation.metric_key ?? "") !== DAY_READ_ADHERENCE_METRIC) return false;
  const date = String(expectation.subject_key ?? "");
  if (!date) return false;
  const baseline = expectation.baseline;
  const kind = baseline && typeof baseline === "object" ? (baseline as Record<string, unknown>).read_kind : null;
  if (!isPredictiveDayReadKind(kind)) return false;
  try {
    return dayReadOutcomeLocked(kind, dayTrainingTruth(date));
  } catch {
    return false;
  }
}

function dayReadExpectationSubject(expectation: {
  metric_key?: unknown;
  subject_key?: unknown;
  baseline?: unknown;
}): { date: string; kind: PredictiveDayReadKind } | null {
  if (String(expectation.metric_key ?? "") !== DAY_READ_ADHERENCE_METRIC) return null;
  const date = String(expectation.subject_key ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const baseline = expectation.baseline;
  const kind = baseline && typeof baseline === "object" ? (baseline as Record<string, unknown>).read_kind : null;
  return isPredictiveDayReadKind(kind) ? { date, kind } : null;
}

// Is this expectation still WAITING for the morning after its day? A quiet read the
// day went past is judged by harmEvidenceOnDay, whose strongest arms are the NEXT
// morning's — the rating entered then, that night's HRV / resting HR, the readiness the
// next read recorded. The nightly pass runs in the small hours, before that morning has
// synced, so judging at the first pass would read "no harm" off an absence and call the
// read too cautious on a day the body was about to answer. It waits until the morning
// after has CLOSED too (the same "a closed day" bar the evaluator already holds the
// read's own day to), which costs one night and only on these days. Answers false for
// every other metric and every other shape, so the caller needs no metric test.
export function dayReadExpectationAwaitingMorning(
  expectation: { metric_key?: unknown; subject_key?: unknown; baseline?: unknown },
  asOf: string
): boolean {
  const subject = dayReadExpectationSubject(expectation);
  if (!subject) return false;
  const morningAfter = addDaysISO(subject.date, 1);
  const secondMorning = addDaysISO(subject.date, 2);
  if (!morningAfter || !secondMorning || asOf > secondMorning) return false;
  try {
    if (!dayReadCallNeedsHarm(subject.kind, readAdherenceOutcome(subject.kind, dayTrainingTruth(subject.date))))
      return false;
    // Until the morning after has closed, always wait. Once it has, wait one more night
    // only while the answer is still UNKNOWN — the 48-hour arm and a late-synced night
    // can still speak (harmVerdictOnDay). Past the second morning, an unknown stays
    // unknown and the verdict says so (inconclusive), never "no harm".
    if (asOf <= morningAfter) return true;
    return harmVerdictOnDay(subject.date).status === "unknown";
  } catch {
    return false;
  }
}

// ---------- ONE READ PER DAY IS JUDGED ----------
//
// A date can carry more than one live question: a prior read whose outcome the day had
// already decided keeps its expectation when a later read replaces it (the lock above),
// and the evaluator re-judged any superseded read the day went on to decide. Both were
// written to stop evidence being thrown away — and together they judged two reads for
// one day. Live, 2026-09-23: an early `easy` read and the `train` read the athlete
// actually opened to were both judged, the easy one `not_aligned` — a read nobody
// trained against, scored as the day's miss.
//
// The judged read is the one the athlete was GIVEN: the last predictive read before the
// first logged set, or the date's last predictive read when nothing was lifted — exactly
// morningDecisionsByDate, the same row the rolling model and the ladders read, so the
// verdict and the calibration can never be about different reads.
//
//   "morning"      this expectation's decision IS that read — judge it, whatever
//                  superseded it later (a post-training recompute is commentary).
//   "not_morning"  another read was the one given — close this one as canceled.
//   "commentary_only"  every predictive read of the date was written after training
//                  had started (or itself records work already logged) — there was no
//                  morning read, so nothing of this date is judged (2026-10-16).
//   null           not a day-read question, the day's read cannot be determined, or
//                  the given read carries no question of its own (a legacy row) — the
//                  caller keeps its pre-existing rule.
export type DayReadExpectationRole = "morning" | "not_morning" | "commentary_only";

export function dayReadExpectationRole(
  expectation: { metric_key?: unknown; subject_key?: unknown; baseline?: unknown },
  decisionId: unknown
): DayReadExpectationRole | null {
  const subject = dayReadExpectationSubject(expectation);
  if (!subject) return null;
  try {
    if (morningDecisionsByDate(subject.date, subject.date).get(subject.date)?.commentaryOnly) return "commentary_only";
  } catch {
    return null;
  }
  const judged = judgedDayReadDecisionId(subject.date);
  if (judged == null) return null;
  return judged === Number(decisionId) ? "morning" : "not_morning";
}

// The decision whose question stands for `date`, or null when there is none to name.
//
// Normally that is simply the given read (morningDecisionsByDate). One legacy shape
// needs a step back: before the fingerprint hashed the claim, a recompute that reached
// the SAME kind wrote its own row, so a date can hold a run of identical claims ending
// at the given read. That is one claim restated, and it is judged once — on the row
// that first made it, which is where migration 91 put its question back. Null when the
// judged row carries no expectation of its own (a pre-ledger read), so the caller keeps
// its older rule rather than cancelling every question of that day.
//
// Only a LIVE question can stand for the day (pending, mature, or already evaluated). A
// predecessor whose question was canceled — closed as not-the-morning by an older rule —
// is stepped over, never chosen: choosing it would cancel the given read's live question
// as "not the morning" while the chosen one never reaches a verdict, and the date would
// end with none at all.
function judgedDayReadDecisionId(date: string): number | null {
  let given: MorningDecision | undefined;
  try {
    given = morningDecisionsByDate(date, date).get(date);
  } catch {
    return null;
  }
  if (!given || given.commentaryOnly) return null;
  let judged = Number(given.id);
  try {
    const rows = db
      .prepare(
        `SELECT id, created_at, action_json FROM brain_decisions
          WHERE kind = 'day_read' AND source_ref_type = 'day_read' AND source_ref_key = ?
          ORDER BY created_at, id`
      )
      .all(date) as Array<{ id: number; created_at: string | null; action_json: string | null }>;
    const liveQuestion = db.prepare(
      `SELECT 1 FROM brain_expectations
        WHERE decision_id = ? AND metric_key = ? AND status IN ('pending', 'mature', 'evaluated')
        LIMIT 1`
    );
    const hasLiveQuestion = (id: number): boolean => !!liveQuestion.get(id, DAY_READ_ADHERENCE_METRIC);
    const predictive = rows.filter((row) => isPredictiveDayReadKind(decisionActionKind(row)));
    const at = predictive.findIndex((row) => Number(row.id) === judged);
    let earliestLive: number | null = hasLiveQuestion(judged) ? judged : null;
    for (let i = at - 1; i >= 0 && decisionActionKind(predictive[i]!) === given.kind; i--) {
      judged = Number(predictive[i]!.id);
      if (hasLiveQuestion(judged)) earliestLive = judged;
    }
    if (earliestLive != null) return earliestLive;
    // No live question anywhere in the run: the earlier rule — the row that first made
    // the claim, when it carries a question at all (a closed one may still be re-opened).
    const own = db
      .prepare(`SELECT 1 FROM brain_expectations WHERE decision_id = ? AND metric_key = ? LIMIT 1`)
      .get(judged, DAY_READ_ADHERENCE_METRIC);
    return own ? judged : null;
  } catch {
    return null;
  }
}

// ---------- the expectation ----------

export interface DayReadForLedger {
  kind?: unknown;
  focus?: unknown;
  est_minutes?: unknown;
  why?: unknown;
  headline?: unknown;
  source?: unknown;
  signals?: Record<string, unknown> | null;
  // The read's own decision record (day-read.ts / dayread.ts). Only its call — the rule,
  // the deterministic kind under it, and the brake an agent named — reaches the ledger.
  decision?: { rule_code?: unknown; baseline_kind?: unknown; brake?: unknown } | null;
}

// A same-day window that matures the NEXT morning: window_start is the read's own
// date, window_end one day later, so `evaluateExpectation` refuses to conclude
// while the day is still open and the nightly pass picks it up the moment it
// closes. `subject_key` is the read date — unique per day, which also keeps
// `overlappingDecisionConfounders` from matching consecutive days against each
// other, and it is what the evaluator observes (never the two-day window span).
export function dayReadAdherenceExpectation(date: string, read: DayReadForLedger): ProposedExpectation | null {
  const kind = read.kind;
  if (!isPredictiveDayReadKind(kind)) return null;
  const windowEnd = addDaysISO(date, 1) ?? date;
  const baseline = {
    read_kind: kind,
    focus: typeof read.focus === "string" && read.focus.trim() ? read.focus.trim() : null,
    est_minutes: Number.isFinite(Number(read.est_minutes)) ? Number(read.est_minutes) : null,
    // The READ's call, which is what the verdict judges (see dayReadCall).
    prediction:
      kind === "train"
        ? "a training session is logged on this day, however it is shaped"
        : kind === "rest"
          ? "no training session is logged on this day, or training through it shows a cost"
          : "training on this day stays at or below easy, or going past it shows a cost",
  };
  const shared = {
    metric_key: DAY_READ_ADHERENCE_METRIC,
    subject_key: date,
    baseline,
    window_start: date,
    window_end: windowEnd,
    // One CLOSED day is the whole evidence requirement; without it the verdict is
    // honestly inconclusive rather than a guess off a day still in progress.
    minimum_data: { closed_days: 1 },
    // THE ONE METRIC THAT MUST OPT OUT OF CONTEXT CONFOUNDERS.
    //
    // Every other expectation here asks a CAUSAL question over weeks — did the
    // deficit move the weight, did the protocol move the marker — and for those a
    // trip or an illness genuinely muddies the answer, which is why the default is
    // `standard` and must stay that way. This one asks a FACTUAL question about a
    // single finished day: was training logged? Nothing about a life event makes
    // that fact less true, and the injury is arguably the very thing worth
    // measuring, not a reason to discard the measurement.
    //
    // `standard` here was not merely imprecise, it was FATAL. contextEventConfounders
    // treats an open-ended row (end_date NULL) as overlapping every window forever,
    // and any confounder forces `inconclusive` — which, because this metric is
    // terminal once evaluated, is never revisited. The live deployment carries one
    // open-ended `injury` row, so every adherence verdict would have come back
    // inconclusive for good, and expectation_health.never_conclusive would have read
    // true: the instrument built to detect a dead loop reporting a cause an operator
    // would misread as a stopped scheduler. Note the regex also matches `supplement`
    // and `medicat`, so an ongoing supplement regimen would have done the same.
    confounder_policy: "none",
    confidence: "tentative",
    evaluator: DAY_READ_ADHERENCE_METRIC,
    evaluator_version: DAY_READ_ADHERENCE_EVALUATOR_VERSION,
  } as const;
  return kind === "train"
    ? { ...shared, direction: "at_least", target: { value: 1 } }
    : { ...shared, direction: "avoid", target: { max: 0 } };
}

// ---------- the ledger write ----------

export interface DayReadLedgerEntry {
  decision_id: number;
  expectation_ids: number[];
  superseded: number[];
}

const MAX_FINGERPRINT_HOPS = 20;

function ledgerDecision(decision: DayReadForLedger["decision"]): { decision?: Record<string, string> } {
  if (!decision || typeof decision !== "object") return {};
  const out: Record<string, string> = {};
  for (const key of ["rule_code", "baseline_kind", "brake"] as const) {
    const value = decision[key];
    if (typeof value === "string" && value.trim()) out[key] = value.trim();
  }
  return Object.keys(out).length ? { decision: out } : {};
}

// Persist the read as a bounded, outcome-addressable decision, idempotent for an
// unchanged read. Returns null when the write could not be made addressable — the
// caller treats that as "skip the ledger", never as a failure of the Brief.
export function recordDayReadDecision(
  date: string,
  read: DayReadForLedger,
  opts: { override?: string | null } = {}
): DayReadLedgerEntry | null {
  const kind = String(read.kind ?? "").trim();
  if (!date || !kind) return null;
  const override = opts.override ?? null;
  const focus = typeof read.focus === "string" && read.focus.trim() ? read.focus.trim() : null;
  // THE FINGERPRINT HASHES THE CLAIM, NOT THE INPUTS.
  //
  // What the ledger asks of a day-read row is "what did the brain claim about this
  // day, and was it right?" — and the claim is the KIND (plus whether the athlete
  // overrode it). Everything else the read carries is presentation or provenance.
  //
  // Hashing `dayReadInputFingerprint` here instead meant every input that could move
  // a recommendation opened a new decision row even when the recommendation did not
  // move: a watch sync, a fuel bucket, an evening's first set. A live audit found 13
  // of 22 predictions cancelled that way — the day's own expectation retired by a
  // recompute that reached the SAME conclusion. `focus` goes for the same reason: a
  // train read that re-picks Upper over Lower is the same claim about the day, and
  // adherence measures whether training was logged, never which muscles.
  //
  // So a mid-day recompute landing on the same kind is a pure INSERT OR IGNORE: no
  // new row, no supersession, no cancel, and the morning's expectation goes on asking.
  const root = brainDecisionFingerprint({
    scope: "day_read",
    date,
    read_kind: kind,
    override,
  });
  // A read that flips away and back within one day (train → rest → train) finds
  // its own earlier row already SUPERSEDED. That row is immutable history, not
  // ownership of the new observation, so walk to a free fingerprint exactly the
  // way recordDecision walks a lifecycle chain.
  let fingerprint = root;
  let existing = findBrainDecisionByFingerprint(fingerprint);
  let hops = 0;
  while (existing && existing.status !== "observed" && hops < MAX_FINGERPRINT_HOPS) {
    fingerprint = brainDecisionFingerprint({ root_fingerprint: root, lifecycle_after: Number(existing.id) });
    existing = findBrainDecisionByFingerprint(fingerprint);
    hops++;
  }
  if (existing && existing.status !== "observed") return null;

  const expectation = dayReadAdherenceExpectation(date, read);
  // Held in consts because the same two values are compared against the stored row
  // below, when a same-claim recompute reuses it (see "the ledger must say what the
  // athlete read").
  const ledgerSummary = String(read.headline || `${kind} day`).slice(0, 300);
  const ledgerRationale: string | null = typeof read.why === "string" ? read.why : null;
  const recorded = recordDecision(
    {
      effective_date: date,
      kind: "day_read",
      domain: "cross_domain",
      summary: ledgerSummary,
      rationale: ledgerRationale,
      source: read.source ?? "deterministic",
      source_ref_type: "day_read",
      source_ref_key: date,
      status: "observed",
      autonomy_tier: "observe",
      risk_class: "low",
      reversible: false,
      input_fingerprint: fingerprint,
      // MORNING STATE, NOT END-OF-DAY STATE. Because the fingerprint above no
      // longer depends on `signals`, a repeat write for an unchanged read is an
      // INSERT OR IGNORE — so this column keeps the signals from the FIRST write
      // of the day and later recomputes never overwrite it. That is deliberate and
      // is the whole difference from the `day_reads` cache, which holds one mutable
      // row per date and therefore reads back as end-of-day state (a rest morning
      // that ended in a session reads back as `done` there). Anything asking "what
      // did the brain see when it made this call?" wants this column; anything
      // asking "how did the day end?" must not use it.
      // `decision` is the CALL's provenance (rule, the deterministic kind under it, the
      // brake an agent named): what the per-signal calibration keys a quiet morning on
      // (quietReadKeys) and what tells an agent's quieter read from the server's own.
      context: { signals: read.signals ?? {}, override, ...ledgerDecision(read.decision) },
      action: {
        kind,
        focus,
        est_minutes: read.est_minutes ?? null,
        why: read.why ?? null,
      },
      specialist: null,
      applied_at: null,
      reverted_at: null,
      superseded_by: null,
      evaluator_version: expectation ? DAY_READ_ADHERENCE_EVALUATOR_VERSION : null,
    },
    expectation ? [expectation] : []
  );

  // The cache has one mutable row per date; the accountability ledger does not.
  // Every materially different observation stays as its own immutable entry, and the
  // older ones for the same date are closed against the current read — but only when
  // the current read is itself a claim about the day. See dayReadSupersedesPriorReads:
  // a `done` acknowledgement leaves the morning's prediction standing, so the day it
  // predicted can still be judged against it.
  const currentId = Number(recorded.decision.id);

  // THE LEDGER MUST SAY WHAT THE ATHLETE READ.
  //
  // A same-claim recompute is an INSERT OR IGNORE above (deliberately — the day's
  // prediction must keep asking its question rather than being retired by a recompute
  // that reached the same conclusion). But the row then kept the FIRST wording of the
  // day while the day_reads cache kept the last, so provenance showed a sentence the
  // athlete never saw. The claim, the expectation and the morning `context` are all
  // untouched here: only the prose is brought up to what is on screen. No new row, no
  // supersede.
  if (recorded.decision.summary !== ledgerSummary || (recorded.decision.rationale ?? null) !== ledgerRationale) {
    try {
      db.prepare(`UPDATE brain_decisions SET summary = ?, rationale = ? WHERE id = ? AND status = 'observed'`).run(
        ledgerSummary,
        ledgerRationale,
        currentId
      );
    } catch {
      // Provenance polish is best-effort; the claim itself is already recorded.
    }
  }

  const priors = dayReadSupersedesPriorReads(kind)
    ? (db
        .prepare(
          `SELECT id, action_json FROM brain_decisions
        WHERE kind = 'day_read' AND source_ref_type = 'day_read' AND source_ref_key = ?
          AND status = 'observed' AND id <> ?
        ORDER BY id`
        )
        .all(date, currentId) as Array<{ id: number; action_json: string | null }>)
    : [];
  // A prior read whose outcome the day has ALREADY DECIDED keeps its expectation.
  // Being replaced retires the read; it does not un-happen the training that answered
  // it (see dayReadOutcomeLocked). The decision itself is still marked superseded, so
  // the lineage and `recent_decisions` read exactly as before — only the pending
  // question survives.
  //
  // INVARIANT, and the one place it is visible: a date may now hold two LIVE
  // expectations — a locked prior plus the new claim — so `expectation_health` counts
  // two while `readAdherenceModel` (which reads the MORNING read only) counts one.
  // Only ONE of them is ever judged: the read the athlete was given
  // (dayReadExpectationRole); the other closes as canceled at evaluation.
  const truth = priors.length ? safeDayTrainingTruth(date) : null;
  for (const prior of priors) {
    const locked = !!truth && dayReadOutcomeLocked(decisionActionKind(prior), truth);
    transitionBrainDecision(Number(prior.id), "superseded", {
      supersededBy: currentId,
      keepExpectations: locked,
    });
  }

  return {
    decision_id: currentId,
    expectation_ids: recorded.expectations.map((item) => Number(item.id)).filter((id) => Number.isInteger(id)),
    superseded: priors.map((row) => Number(row.id)),
  };
}

// ---------- re-opening a closed day ----------

// The facts a stored verdict was reached from. If any of them has moved, the
// verdict was reached against a log that no longer exists and must be re-asked.
// A stored `actual` from before a field existed compares as changed, which costs
// exactly one extra evaluation and then settles.
function adherenceFactsChanged(actual: unknown, truth: DayTrainingTruth): boolean {
  if (!actual || typeof actual !== "object") return true;
  const stored = actual as Record<string, unknown>;
  const count = (value: unknown): number | null => (Number.isFinite(Number(value)) ? Number(value) : null);
  if (
    count(stored.logged_sets) !== truth.sets ||
    count(stored.logged_activities) !== truth.activities ||
    count(stored.real_activities) !== truth.real_activities ||
    String(stored.load ?? "") !== truth.load
  )
    return true;
  // The read's call also rests on the harm test for a quiet read the day went past — a
  // session rated poorly after the fact moves it just as surely as a late set does.
  // Only verdicts that recorded a call carry this fact, so older rows are untouched.
  // An `unclear` call that rested on an UNKNOWN harm answer is re-asked too: a night
  // that synced late can still turn it into a real verdict.
  const restedOnUnknown = stored.read_call === "unclear" && stored.harm_status === "unknown";
  if (!dayReadCallRestsOnHarm(stored.read_call) && !restedOnUnknown) return false;
  const verdict = harmVerdictOnDay(truth.date);
  return (
    (stored.harm_kind ?? null) !== (verdict.evidence?.kind ?? null) || (stored.harm_status ?? null) !== verdict.status
  );
}

// Work logged for a day that has ALREADY been judged re-opens that judgement.
//
// Same-day expectations are terminal once evaluated, which is what stops the
// nightly sweep re-asking closed questions forever. But training genuinely arrives
// after the fact here — a Garmin activity syncs late, strength reconciliation
// attaches work to a day well after it closed — and the error that creates is not
// symmetric: a missed re-judgement always turns a `diverged` into a stale
// `aligned`, never the reverse. Left alone, the loop would quietly overstate how
// often its own reads are followed, on the one metric built to measure that
// honestly. A learning loop whose failure mode flatters itself is worse than none.
//
// Deliberately narrow, so it cannot undo the terminality it sits beside:
//   • only the same-day adherence metric, never a long-window expectation;
//   • only the affected date;
//   • only while the decision it belongs to is still the read that STOOD, or is the
//     read the athlete was given (dayReadExpectationRole — a read a post-training
//     recompute superseded is still the one judged); any other superseded read's
//     verdict is `canceled` and re-judging it is meaningless;
//   • and only when the day's logged facts actually moved, so an unrelated write
//     for a past date (a backfilled meal, a weigh-in) re-opens nothing.
// evaluateMatureExpectations closes any re-opened row again the moment it produces
// an unchanged answer, so a re-open can never become a standing re-probe.
export function reopenDayReadAdherence(date: string): number[] {
  if (!date) return [];
  const rows = db
    .prepare(
      `SELECT expectation.id AS id, latest.actual_json AS actual_json
         FROM brain_expectations expectation
         JOIN brain_decisions decision ON decision.id = expectation.decision_id
         LEFT JOIN brain_evaluations latest
           ON latest.id = (
             SELECT evaluation.id FROM brain_evaluations evaluation
              WHERE evaluation.expectation_id = expectation.id
              ORDER BY evaluation.evaluated_at DESC, evaluation.id DESC LIMIT 1
           )
        WHERE expectation.metric_key = ?
          AND expectation.subject_key = ?
          AND expectation.status IN ('evaluated', 'canceled')
          AND ((decision.status = 'observed' AND decision.superseded_by IS NULL) OR decision.id = ?)
        ORDER BY expectation.id LIMIT 20`
    )
    .all(DAY_READ_ADHERENCE_METRIC, date, judgedDayReadDecisionId(date) ?? 0) as Array<{
    id: number;
    actual_json: string | null;
  }>;
  if (!rows.length) return [];

  const truth = dayTrainingTruth(date);
  const reopened: number[] = [];
  for (const row of rows) {
    let actual: unknown = null;
    try {
      actual = row.actual_json ? JSON.parse(row.actual_json) : null;
    } catch {
      actual = null;
    }
    if (!adherenceFactsChanged(actual, truth)) continue;
    setBrainExpectationStatus(Number(row.id), "pending");
    reopened.push(Number(row.id));
  }
  return reopened;
}

// ---------- the rolling model ----------

export interface ReadAdherenceKindStat {
  read: PredictiveDayReadKind;
  // The plain-words test behind these counts (READ_ADHERENCE_MEASURES). Carried on
  // every row so an operator reading the JSON cannot mistake a followed `train`
  // day for a hard one.
  measures: string;
  days: number;
  followed: number;
  diverged: number;
  unclear: number;
}

export interface ReadAdherenceDay {
  date: string;
  read: PredictiveDayReadKind;
  outcome: ReadAdherenceOutcome;
  load: TrainingLoad | "none";
  trained: boolean;
  // Was this morning's read itself the product of the softening below — an easy day
  // that would otherwise have been a rest? Only ever true on an `easy` read. It is
  // what lets the softening tell its OWN easy mornings apart from ordinary ones, and
  // therefore what lets the evidence keep accumulating after it activates (see
  // restOverrideSoftening).
  softened: boolean;
  // The same fact for the rung above: was this morning's read the product of
  // easyOverrideSoftening — a train day that would otherwise have been easy? Only ever
  // true on a `train` read, and it does exactly the same job there (see
  // easyOverrideSoftening). Two separate flags rather than one, because the two ladders
  // must never read each other's evidence: a rest this loop eased to easy is the REST
  // ladder's day, and counting it as an ordinary easy morning would chain the two into
  // a single rest → train step.
  easy_softened: boolean;
  // Was this morning's read moved by the LONG loop (trainsAnywayWithoutHarm) — opened
  // to train, or eased from rest to easy? Keeps that loop's own mornings in its
  // evidence once it acts (see learnedQuietMorning). Optional: absent reads as false.
  learned_opened?: boolean;
  // The day went past the EASY bar on what was logged beyond the stated week's own dose
  // (easyReadPassed). Optional: absent falls back to the load grade, as before.
  passed_easy?: boolean;
  // An easy read whose day graded above easy ONLY on the stated week's own dose,
  // executed as planned (ownDoseOn). Followed, by the measurement — and evidence for
  // neither direction of any ladder: the week happening as written says nothing about
  // whether the quiet reads are too cautious, and it is not the athlete taking a quiet
  // day either.
  own_dose?: boolean;
  // The morning read was a stated day the calendar kept as training with a dose
  // (day-read.ts, `signals.calendar_dose.applied`) — the evidence calendarDoseTolerance
  // reads. Optional: absent reads as false.
  calendar_dosed?: boolean;
  // The SIGNAL a quiet read stood on (quietReadKeys) — the brake the agent named, else
  // the fresh deciding brakes the read published — and whether the per-signal
  // calibration itself opened this train morning (quiet-read-calibration.ts). ABSENT keys
  // mean a morning written before reads published their brakes (signal unknown), which
  // is not the same fact as `[]` (no brake under the read).
  quiet_keys?: string[];
  calibrated?: boolean;
}

export interface ReadAdherenceModel {
  as_of: string;
  window_days: number;
  days_observed: number;
  by_read: ReadAdherenceKindStat[];
  recent: ReadAdherenceDay[];
}

const READ_ORDER: PredictiveDayReadKind[] = ["train", "easy", "rest"];

export interface MorningRead {
  kind: PredictiveDayReadKind;
  softened: boolean;
  easySoftened: boolean;
  learnedOpened: boolean;
  // The pieces of the morning's signals the own-dose read needs (ownDoseOn: the
  // stated-run-day call and the floor fields morningQuietWasFloor reads).
  ownDoseSignals?: Record<string, unknown> | null;
  // The calendar dose this morning applied (signals.calendar_dose), read back by the
  // stated-week tolerance (calendarDoseTolerance).
  calendarDose?: unknown;
  // What the per-signal calibration reads back (see ReadAdherenceDay.quiet_keys); null
  // when the morning predates published brakes.
  quietKeys?: string[] | null;
  calibrated?: boolean;
}

// A train morning is evidence for a retired brake ONLY when the calibration itself opened
// it (`quiet_read_calibration.applied` — the learned open the calibration drove). A train
// read some other law decided — the calendar's dose on a stated day, the plan, the long
// loop — with the retired brake merely still on its board is NOT: counting it let a run
// of stated dosed days keep a brake retired with no quiet read ever being outrun
// (review, 2026-10-17). Such a morning carries no calibration key at all. Every other
// morning is keyed on what its read stood on.
function calibrationEvidence(
  kind: PredictiveDayReadKind,
  context: Record<string, unknown> | null
): { quietKeys: string[] | null; calibrated: boolean } {
  if (kind === "train") {
    const signals = (context as any)?.signals;
    const calibration = signals?.quiet_read_calibration;
    const retired = calibration?.retired;
    const calibrationOpened =
      calibration?.applied === true && signals?.calendar_dose?.applied !== true && Array.isArray(retired) && retired.length > 0;
    return calibrationOpened
      ? { quietKeys: retired.filter((key: unknown) => typeof key === "string" && key), calibrated: true }
      : { quietKeys: [], calibrated: false };
  }
  return { quietKeys: quietReadKeys(context), calibrated: false };
}

// The signal a morning's read stood on, for the per-signal calibration
// (quiet-read-calibration.ts). The brake an agent NAMED when it read a train day quieter
// is the most specific answer (the ledger row's `decision.brake`); otherwise the fresh
// DECIDING brakes the read published (`signals.deciding_brakes`, day-read.ts — the one
// predicate the posture ladder and the agent's citable list use). Published flat on
// purpose: the ledger's context is depth-bounded (contract-utils normalizeJsonObject),
// so the signal state's own evidence lists never survive into it. Null when the morning
// carries neither (written before either was recorded): its signal is unknown.
export function quietReadKeys(context: Record<string, unknown> | null): string[] | null {
  const cited = (context as any)?.decision?.brake;
  if (typeof cited === "string" && cited.trim()) return [cited.trim()];
  const published = (context as any)?.signals?.deciding_brakes;
  if (!Array.isArray(published)) return null;
  return published.filter((field: unknown): field is string => typeof field === "string" && !!field);
}

// ---------- WHICH READ THE ATHLETE ACTUALLY OPENED TO ----------
//
// THE LAST PREDICTIVE READ BEFORE THEY TRAINED — not the first read of the date.
//
// This used to take MIN(id): first write wins, on the reasoning that the earliest
// entry is the morning one. It is not. The scheduler recomputes the day at the
// midnight rollover, which lands at 04:00 UTC for an eastern athlete — hours before
// the morning's wearable sync, before last night's sleep is on the board, before any
// check-in. That first row is routinely superseded by the 08:xx recompute, and it is
// the LATTER the athlete opened the Brief to.
//
// Example case: decision 4102 written 04:01 UTC read `rest` and was
// superseded; decision 4104 written 08:16 UTC read `easy`; the session was created
// at 11:54 UTC. First-write-wins scored the day as a REST override, so it accrued to
// the rest ladder's evidence instead of the easy ladder's — and the easy ladder,
// the only thing allowed to open a stacked-days ceiling morning, stayed empty while
// the athlete overrode easy three mornings running.
//
// So the rule is: the last PREDICTIVE read written before the athlete's first
// training of that date, and if they never trained, the last predictive read of the
// date. The cutoff is training rather than a clock hour because that is the moment
// the read stopped being advice and became history — every recompute after it is
// commentary on work already done, and `done` (which most of them are) is not
// predictive anyway. Both timestamps are UTC 'YYYY-MM-DD HH:MM:SS' strings, so
// string order IS instant order.
//
// `context_json` still comes back off the CHOSEN row, and still for the reason it
// always did: that column is the state as of the write that created the row (an
// unchanged read is INSERT OR IGNORE — see recordDayReadDecision), so
// `signals.outcome_feedback.applied` on it is a faithful record of whether the read
// the athlete opened to had been softened. Reading the softening off the read
// itself, rather than recomputing it, is what keeps this free of a recursion back
// into restOverrideSoftening.

interface MorningDecisionRow {
  id: number;
  date: string;
  created_at: string;
  kind: PredictiveDayReadKind;
  // The read's own signals say training was already logged when it was written
  // (`signals.trained_today`): commentary on work done, whatever its timestamp says.
  saw_training: boolean;
}

export interface MorningDecision extends MorningRead {
  id: number;
  // The chosen read was written at or before the date's first logged training (or the
  // date carries no set/session instant at all). False when every predictive read of
  // the date came after the work — commentary on it, whose readiness may be the
  // post-workout sync.
  beforeTraining: boolean;
  // Every predictive read of the date was COMMENTARY — written after the first
  // training, or itself recording that work was already logged. The date then has no
  // morning read at all: the chosen row is kept only as the ledger's closest snapshot
  // of the morning (ledgerMorningSnapshot), never judged and never counted by the
  // rolling model (2026-10-16).
  commentaryOnly: boolean;
  // The read's own context blob, already parsed. `null` when the column was empty or
  // unparseable — never a partial object.
  context: Record<string, unknown> | null;
}

// The instant the athlete first TRAINED on each date in the range.
//
// A LOGGED SET is the primary source, and the session row is only a fallback —
// which is the opposite of how this read first shipped, and the reason it is
// worth the comment. `sessions.created_at` is when the ROW was created, and a
// session row exists long before any work does: accepting a composed session from
// the Brief creates one (repo/adaptive-session.ts), so does rating soreness or
// performance, so does skipping an exercise (repo/sessions.ts). The live shape
// this misreads is the ordinary one — open the Brief at 06:30, tap "ask for a
// session", lift at 11:54. Taking the row's stamp put the cutoff at 06:30, threw
// away the 08:16 recompute the athlete actually opened to, and handed the ladder
// back the superseded 04:01 rest read: exactly the bug the cutoff exists to fix.
//
// The fallback is narrow on purpose: a date whose session carries NO sets at all
// (they rated it, or skipped their way through it) has no set instant to use, and
// the row's own stamp is then the closest thing to a training instant that exists.
//
// A RUN counts too (2026-10-16), but only by an instant that is unambiguous: the
// watch payload's own `beginTimestamp` (epoch ms) or `startTimeGMT`. The other cardio
// stamps stay untrusted exactly as before — `activities.created_at` is when the sync
// IMPORTED the run (the rollover backfills yesterday's), and
// `garmin_activities.start_time` is local-or-GMT depending on what the watch sent
// (src/garmin.ts). Before this, a morning run followed by a lift put the cutoff at the
// first SET, so the read judged was the post-run recompute ("you've moved today — let
// the rest stay easy"): commentary on the run, scored as the morning's call. A run
// whose start cannot be placed (a hand-logged one carries only a date) adds no cutoff
// here; the read's OWN record of having seen training (`signals.trained_today`,
// morningDecisionsByDate) is what keeps a recompute after it from standing as the
// morning read.
function firstTrainingInstantByDate(from: string, to: string): Map<string, string> {
  const out = new Map<string, string>();
  const take = (date: string, at: string | null) => {
    if (!at) return;
    const prior = out.get(date);
    if (!prior || at < prior) out.set(date, at);
  };
  try {
    // A real outing only. A run, ride or other session counts at twenty minutes or with a
    // logged distance; a WALK or HIKE counts only from an hour (every watch walk carries a
    // distance and a 25-minute stroll at 07:00 is not training the read lost to — it used to
    // cancel that morning's read as "written after training").
    const rows = db
      .prepare(
        `SELECT a.date AS date,
                CASE WHEN json_valid(ga.raw_json) THEN json_extract(ga.raw_json, '$.beginTimestamp') END AS begin_ms,
                CASE WHEN json_valid(ga.raw_json) THEN json_extract(ga.raw_json, '$.startTimeGMT') END AS start_gmt
           FROM activities a JOIN garmin_activities ga ON ga.activity_id = a.id
          WHERE a.date >= ? AND a.date <= ?
            AND ((a.duration_min IS NOT NULL AND a.duration_min >= 60)
                 OR (lower(COALESCE(a.type, '')) NOT LIKE '%walk%'
                     AND lower(COALESCE(a.type, '')) NOT LIKE '%hike%'
                     AND ((a.duration_min IS NOT NULL AND a.duration_min >= 20) OR a.distance_km IS NOT NULL)))`
      )
      .all(from, to) as Array<{ date: string; begin_ms: unknown; start_gmt: unknown }>;
    for (const row of rows) {
      const begin = Number(row.begin_ms);
      const ms = Number.isFinite(begin) && begin > 0 ? begin : parseUtcInstant(row.start_gmt);
      if (ms == null) continue;
      take(String(row.date), sqliteUtcStamp(ms));
    }
  } catch {
    /* an unreadable activity table adds no cutoff, never a wrong one */
  }
  try {
    const rows = db
      .prepare(
        `SELECT s.date AS date, MIN(ls.created_at) AS first_at
           FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
          WHERE s.date >= ? AND s.date <= ? AND ls.created_at IS NOT NULL
          GROUP BY s.date`
      )
      .all(from, to) as Array<{ date: string; first_at: string | null }>;
    for (const row of rows) if (row.first_at) take(String(row.date), String(row.first_at));
  } catch {
    /* an unreadable logged_sets table means no cutoff, not a wrong one */
  }
  try {
    const rows = db
      .prepare(
        `SELECT s.date AS date, MIN(s.created_at) AS first_at
           FROM sessions s
          WHERE s.date >= ? AND s.date <= ? AND s.created_at IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM logged_sets ls WHERE ls.session_id = s.id)
          GROUP BY s.date`
      )
      .all(from, to) as Array<{ date: string; first_at: string | null }>;
    for (const row of rows) {
      if (!row.first_at) continue;
      const date = String(row.date);
      // Still a fallback for a set-less session: it never moves a cutoff another
      // source already placed (a run's start, or the date's sets on another session).
      if (!out.has(date)) out.set(date, String(row.first_at));
    }
  } catch {
    /* same contract */
  }
  return out;
}

// The chosen decision per date, context parsed. Deliberately two queries: the first
// scans only the small `action_json`/`created_at` columns to pick a row per date, and
// only the winners' `context_json` (a large signals blob, and there can be a dozen
// rows per date on a churny day) is ever read or parsed.
function morningDecisionsByDate(from: string, to: string): Map<string, MorningDecision> {
  const rows = db
    .prepare(
      `SELECT id, source_ref_key AS date, created_at, action_json,
              CASE WHEN json_valid(context_json) THEN json_extract(context_json, '$.signals.trained_today') END AS saw_training
         FROM brain_decisions
        WHERE kind = 'day_read' AND source_ref_type = 'day_read'
          AND source_ref_key >= ? AND source_ref_key <= ?
        ORDER BY source_ref_key, created_at, id`
    )
    .all(from, to) as Array<{
    id: number;
    date: string;
    created_at: string | null;
    action_json: string | null;
    saw_training: unknown;
  }>;
  const byDate = new Map<string, MorningDecisionRow[]>();
  for (const row of rows) {
    let kind: unknown = null;
    try {
      kind = JSON.parse(String(row.action_json ?? "null"))?.kind;
    } catch {
      kind = null;
    }
    if (!isPredictiveDayReadKind(kind)) continue;
    const date = String(row.date);
    const list = byDate.get(date) ?? [];
    list.push({
      id: Number(row.id),
      date,
      created_at: String(row.created_at ?? ""),
      kind,
      saw_training: row.saw_training === 1 || row.saw_training === true || row.saw_training === "true",
    });
    byDate.set(date, list);
  }

  const trained = firstTrainingInstantByDate(from, to);
  const chosen = new Map<string, MorningDecisionRow>();
  const chosenBeforeTraining = new Set<string>();
  const commentaryOnly = new Set<string>();
  for (const [date, list] of byDate) {
    const cutoff = trained.get(date) ?? null;
    // `<=`, not `<`: these stamps are second-granular, so a read and a set written in
    // the same second cannot be ordered, and the morning read is overwhelmingly the
    // earlier writer of the two.
    const before = cutoff ? list.filter((row) => row.created_at <= cutoff) : list;
    // ONLY A TRUE MORNING READ MAY STAND FOR THE DAY (2026-10-16). A read that itself
    // records training already logged ("you've moved today — let the rest stay easy")
    // is commentary however its timestamp falls: a hand-logged run carries no instant,
    // and a sync can land before the stamp a cutoff could see.
    const morning = before.filter((row) => !row.saw_training);
    // Nothing before the first training means every predictive read of the day is
    // commentary on finished work. The earliest of them is then the closest thing to
    // a morning read that exists — kept for the readiness snapshot only; the date is
    // marked so neither the verdict nor the rolling model treats it as the morning's.
    chosen.set(date, morning.at(-1) ?? before.at(-1) ?? list[0]!);
    if (before.length) chosenBeforeTraining.add(date);
    if (!morning.length) commentaryOnly.add(date);
  }

  const out = new Map<string, MorningDecision>();
  if (chosen.size === 0) return out;
  const ids = [...chosen.values()].map((row) => row.id);
  const contexts = new Map<number, Record<string, unknown> | null>();
  const contextRows = db
    .prepare(
      `SELECT id, context_json FROM brain_decisions WHERE id IN (${ids.map(() => "?").join(",")})`
    )
    .all(...ids) as Array<{ id: number; context_json: string | null }>;
  for (const row of contextRows) {
    let context: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(String(row.context_json ?? "null"));
      context = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      context = null;
    }
    contexts.set(Number(row.id), context);
  }
  for (const [date, row] of chosen) {
    const context = contexts.get(row.id) ?? null;
    const signals = (context as any)?.signals;
    out.set(date, {
      id: row.id,
      beforeTraining: chosenBeforeTraining.has(date),
      commentaryOnly: commentaryOnly.has(date),
      kind: row.kind,
      softened: signals?.outcome_feedback?.applied === true,
      easySoftened: signals?.easy_outcome_feedback?.applied === true,
      learnedOpened: signals?.learned_train_anyway?.applied === true,
      ownDoseSignals: signals
        ? {
            stated_run_day: signals.stated_run_day ?? null,
            health_workaround: signals.health_workaround ?? null,
            checkin: signals.checkin ?? null,
            last_night: signals.last_night ? { total_min: signals.last_night.total_min ?? null } : null,
            fatigue: signals.fatigue?.readiness ? { readiness: signals.fatigue.readiness } : null,
            recovery_week: signals.recovery_week ?? null,
            signal_state: signals.signal_state?.action ? { action: { posture: signals.signal_state.action.posture } } : null,
          }
        : null,
      calendarDose: signals?.calendar_dose ?? null,
      ...calibrationEvidence(row.kind, context),
      context,
    });
  }
  return out;
}

// The MORNING reads only: a date whose every predictive read was commentary on work
// already done has no morning read, so the rolling model, the ladders and the morning
// review never count it (it predicted nothing the day could answer).
function morningReadsByDate(from: string, to: string): Map<string, MorningRead> {
  const out = new Map<string, MorningRead>();
  for (const [date, decision] of morningDecisionsByDate(from, to)) {
    if (decision.commentaryOnly) continue;
    out.set(date, {
      kind: decision.kind,
      softened: decision.softened,
      easySoftened: decision.easySoftened,
      learnedOpened: decision.learnedOpened,
      ownDoseSignals: decision.ownDoseSignals,
      calendarDose: decision.calendarDose,
      quietKeys: decision.quietKeys,
      calibrated: decision.calibrated,
    });
  }
  return out;
}

// The single morning read for one date, off the same source the rolling model reads.
// Exported for callers that only need one day (morningReview,
// src/repo/brain/morning-review.ts) so they consume this module's own read of "what
// was the athlete actually told" rather than re-deriving it against `day_reads` or
// `suggestions` (see the comment above for why both of those answer a different
// question).
export function morningReadForDate(date: string): MorningRead | null {
  if (!date) return null;
  try {
    return morningReadsByDate(date, date).get(date) ?? null;
  } catch {
    return null;
  }
}

// How often each kind of read is followed, over a rolling window of CLOSED days.
// Counts only — no rate, no grade, no score. It exists so the disagreement between
// what the Brief suggests and what the athlete does becomes measurable; it changes
// no rule and no threshold on its own.
// `recentDays` bounds the per-day list the model hands back (the Brief and the prompt
// read the last fortnight); the long loop asks for its whole window.
export function readAdherenceModel(
  asOf: string = localDateISO(),
  windowDays = 42,
  recentDays = 14
): ReadAdherenceModel {
  const days = Math.max(1, Math.min(180, Math.trunc(Number(windowDays) || 42)));
  return requestMemo(
    `read_adherence_model:${asOf}:${days}:${recentDays}`,
    () => readAdherenceModelRead(asOf, days, recentDays),
    copyDeep
  );
}

function readAdherenceModelRead(asOf: string, days: number, recentDays: number): ReadAdherenceModel {
  const lastClosed = addDaysISO(asOf, -1) ?? asOf;
  const from = addDaysISO(lastClosed, -(days - 1)) ?? lastClosed;
  const stats = new Map<PredictiveDayReadKind, ReadAdherenceKindStat>(
    READ_ORDER.map((read) => [
      read,
      { read, measures: READ_ADHERENCE_MEASURES[read], days: 0, followed: 0, diverged: 0, unclear: 0 },
    ])
  );
  const recent: ReadAdherenceDay[] = [];
  let reads = new Map<string, MorningRead>();
  try {
    reads = morningReadsByDate(from, lastClosed);
  } catch {
    reads = new Map();
  }
  // Discipline and the cardio-load median are properties of the athlete NOW, not
  // of each day, so they are resolved once instead of per day (42 days × a 42-day
  // median query is what made a naive version too heavy for the coach context).
  const countsCardio = configuredEnduranceCountsAsTraining();
  const cardioLoadMedian = countsCardio
    ? null
    : (() => {
        try {
          return recentCardioLoadMedian(lastClosed);
        } catch {
          return null;
        }
      })();

  for (const date of [...reads.keys()].sort()) {
    const morning = reads.get(date)!;
    const read = morning.kind;
    let truth: DayTrainingTruth | null = null;
    try {
      truth = dayTrainingTruth(date, {
        countsCardio,
        cardioLoadMedian,
        morningSignals: morning.ownDoseSignals ?? null,
      });
    } catch {
      truth = null;
    }
    if (!truth) continue;
    const outcome = readAdherenceOutcome(read, truth);
    const passedEasy = easyReadPassed(truth);
    const stat = stats.get(read)!;
    stat.days++;
    if (outcome === "followed") stat.followed++;
    else if (outcome === "diverged") stat.diverged++;
    else stat.unclear++;
    recent.push({
      date,
      read,
      outcome,
      load: truth.load,
      trained: truth.trained,
      softened: morning.softened,
      easy_softened: morning.easySoftened,
      learned_opened: morning.learnedOpened,
      passed_easy: passedEasy,
      own_dose: read === "easy" && truth.above_easy && !passedEasy,
      calendar_dosed: (morning.calendarDose as { applied?: unknown } | null | undefined)?.applied === true,
      ...(Array.isArray(morning.quietKeys) ? { quiet_keys: morning.quietKeys } : {}),
      ...(morning.calibrated ? { calibrated: true } : {}),
    });
  }

  return {
    as_of: asOf,
    window_days: days,
    days_observed: recent.length,
    by_read: READ_ORDER.map((read) => stats.get(read)!).filter((stat) => stat.days > 0),
    recent: recent.slice(-Math.max(1, Math.trunc(recentDays) || 14)),
  };
}

// ---------- reading the outcomes back ----------
//
// Everything above MEASURES. This is the one derivation that a decision path is
// allowed to consult, and it is deliberately narrow: it answers a single question
// about a single read kind — has the athlete been training through REST mornings,
// and did those days go fine? Nothing else here may grow a consumer without the
// same care, because the module's whole premise is that adherence is evidence, not
// a verdict on the person.
//
// It can only ever make a read SOFTER (dayRead turns a rest into an easy day, never
// into a train day), and every clinical path is excluded by the caller before this
// is consulted at all.

// How far back a divergence still says something about today. Ten closed days is
// about a training block's worth of mornings: long enough that three of them is a
// pattern rather than a bad week, short enough that a stretch the athlete has since
// moved on from falls out on its own.
export const OUTCOME_SOFTENING_WINDOW_DAYS = 10;
// Three, not two: two is a coincidence in a ten-day window, and the cost of being
// wrong here is asymmetric — softening a genuinely-earned rest is worse than being
// slow to soften one the athlete has already overruled six times.
export const OUTCOME_SOFTENING_MIN_DIVERGENCES = 3;
// Session feedback at or above this reads as "that went fine". An UNRATED session
// counts the same way: the athlete not answering is not evidence of harm, and
// treating silence as a bad day would quietly make the common case unreachable.
const NO_HARM_PERFORMANCE = 3;

export interface RestOverrideSoftening {
  active: boolean;
  window_days: number;
  // The mornings inside the window the athlete trained through with nothing saying it
  // cost them — not their session rating, not the day's own cardio grade, not the next
  // morning's physiology (see harmEvidenceOnDay). Newest last. Both kinds count — see
  // restOverrideSoftening.
  overridden_and_fine: string[];
  // The most recent morning they actually TOOK the quiet day it offered: a rest read
  // they rested on, or a softened easy read they did not train through. Everything on
  // or before it is discarded — honoring the read is the athlete agreeing with it,
  // which starts the count over rather than leaving old disagreements standing.
  last_honored_rest: string | null;
}

// What dayRead publishes on `signals.outcome_feedback`: the evidence above PLUS
// whether the read actually MOVED because of it. The two are genuinely different
// facts — the pattern can be established on a morning that reads train, or one where
// a clinical constraint or a fresh short night holds the rest in place — and every
// consumer that says "today has already been eased" must key on `applied`. It is
// also what tomorrow's window reads back off the ledger to tell a softened easy
// morning from an ordinary one.
export interface OutcomeFeedbackSignal extends RestOverrideSoftening {
  applied: boolean;
}

const NO_SOFTENING: RestOverrideSoftening = Object.freeze({
  active: false,
  window_days: OUTCOME_SOFTENING_WINDOW_DAYS,
  overridden_and_fine: [],
  last_honored_rest: null,
});

// ---------- HARM INCLUDES THE BODY'S RESPONSE (owner ruling, 2026-08-28) ----------
//
// This question used to have exactly one answer: `sessions.performance`, the
// athlete's own 1-5 read of how a lifted session went. That made a whole shape of
// day invisible. A RUN has no session row, so a run-only divergence arrived
// unrated — and unrated reads as fine, on purpose, because silence about a lifted
// session is not evidence of harm. The live consequence: the athlete's longest run
// ever, 51 of 59 minutes at threshold, followed by a readiness reading of 1/100,
// counted as three-for-three "overrode it and was fine" and softened the next
// morning's read into another run.
//
// So harm now has four faces, and the physiological ones do not need a rating:
//   • RATED POORLY   — the old test, unchanged. The WORST session of the day decides,
//                      so one good lift cannot paper over a second that went badly.
//   • HARD CARDIO    — the day's cardio graded hard ON INTENSITY EVIDENCE
//                      (`hardCardioDayIntense`: a hard training-effect/label, real
//                      time at Z4+, or a training load well above their own median),
//                      UNLESS the next morning positively vouches that the body
//                      absorbed it (see nextMorningAbsorbedIt). A threshold effort is
//                      a cost whether or not anything asked them to rate it, but not
//                      when the morning after says otherwise out loud. The plain
//                      `hardCardioDay` duration bar is deliberately NOT harm here —
//                      an ordinary 45-minute easy run is a loading day, not an injury.
//   • A FIRST        — the longest run in months (`longestRunNovelty`). Novel stimulus.
//   • THE NEXT MORNING — a FRESH rest-grade readiness reading, or that night's HRV or
//                      resting HR past the athlete's OWN band, charged once per
//                      episode (see PERSONAL_BAND_DAYS below). This is the body
//                      answering; it outranks the absence of a rating.
//
// What has NOT changed is the direction of absence. No rating, no wearable, no run
// — no harm. Every arm here needs POSITIVE evidence, freshness included, and every
// failure path returns "no harm found" rather than manufacturing one.

// ---------- THE BODY'S ANSWER IS READ AGAINST THIS ATHLETE, ONCE PER EPISODE ----------
// (2026-09-23.) The overnight arms used to read two stand-ins: Garmin's `hrv_status`
// word, and resting HR five beats over the row's own `hr_7d_avg`. The status word is a
// SEVEN-DAY verdict, so one dip read LOW three mornings running
// and was charged as three separate harms to three different training days; and the
// 7-day HR column is not even always a resting figure (it can read near 70 bpm against
// a resting HR in the low fifties).
//
// So each overnight reading is now judged against the athlete's OWN nights: the
// readings in the PERSONAL_BAND_DAYS before that morning, needing
// RECOVERY_BASELINE_MIN_POINTS of them (the same floor their visible "usual range"
// uses). One night is judged by one of THEIR standard deviations — never narrower than
// recoveryTrendBars, the one answer to "is this drift meaningful for this person" —
// because a single night is noisier than the medians those bars were written for. And a
// night must MISS that line meaningfully to brake (2026-09-29, overnight-band.ts): past
// it by the smallest worthwhile change, or past it on two consecutive readings. A lone
// hair-past night is a caveat — never harm, never a vouch. Only
// the night dated the morning itself may speak for it — the one-night law isLastNight
// states for sleep: the training day's own morning is not its answer.
//
// And a brake is charged only at its ONSET. When the reading before it (the training
// day's own morning, or the newest one within the signal's age bound) already braked
// against the same band, the dip was there before the work and the work did not cause it — the
// episode is charged once, to the day it began after.
//
// With too few nights for a band, the watch's own personal-baseline verdicts stand in,
// under the same onset rule: its status word, and resting HR over its 7-day figure.
const PERSONAL_BAND_DAYS = 28;
// Fallback only (no personal band yet). Five beats is the conventional "something is
// going on" step and is well clear of night-to-night noise.
const RESTING_HR_BRAKE_DELTA_BPM = 5;
// Fallback only: the HRV verdicts the watch itself calls bad, read as a WORD.
const HRV_BRAKE_STATUSES: ReadonlySet<string> = new Set(["low", "poor"]);

export type HarmEvidenceKind =
  | "rated_poorly"
  | "hard_cardio"
  | "longest_run"
  | "readiness_rest_grade"
  | "physiology_brake";

export interface HarmEvidence {
  // The day the work happened on.
  date: string;
  kind: HarmEvidenceKind;
  // Machine register — provenance for the ledger and the coach context, never
  // rendered to the athlete as-is.
  detail: string;
}

// ---------- WHAT "READINESS ON A MORNING" MEANS ----------
//
// `garmin_daily_metrics.training_readiness` is the LAST value synced for that date,
// not a morning one. The watch recomputes readiness through the day, so on any date
// the athlete trains, the stored number is a POST-WORKOUT reading: it says what the
// session cost, not what the morning offered.
//
// Example case: a row holds training_readiness 11, synced after that day's
// 10.4 km run — and read as "the morning after" the previous day it marked a Full
// Body session the athlete rated 5/5 as harmful.
//
// So the morning value is taken from the LEDGER first: the day's own morning read
// (chosen exactly as morningDecisionsByDate chooses it) recorded the readiness the
// brain actually saw when it made the call, in `signals.fatigue.readiness`. That
// snapshot is used only when it is about the right date and the read itself called
// it fresh. Failing a read from before the work, the watch's own wake-up reading from
// the raw payload is the morning (watchWakeReadiness, below). Failing both, the Garmin
// row is honest ONLY on a date carrying no training at all; on a training date the morning value is simply unknowable, and
// unknowable is absent, never a brake and never reassurance.
// `Number(null)` is 0, not NaN — the trap that has already read an unrated session as
// the worst possible one elsewhere in this file. A readiness column is null far more
// often than it is zero, and 0 is inside the rest-grade band, so absence must be
// tested before the coercion, never after it.
function readingNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

type LedgerMorning = { value: number; beforeTraining: boolean } | null;

// Every open that reaches a new decision writes one for today, and its readiness is all a
// reader of this morning takes from it: the same reading leaves what was built on it standing.
function ledgerMorningSnapshot(morning: string): LedgerMorning {
  return JSON.parse(restsOn(`ledger_morning:${morning}`, () => JSON.stringify(ledgerMorningSnapshotRead(morning))));
}

function ledgerMorningSnapshotRead(morning: string): LedgerMorning {
  let decision: MorningDecision | undefined;
  try {
    decision = morningDecisionsByDate(morning, morning).get(morning);
  } catch {
    return null;
  }
  const readiness = (decision?.context as any)?.signals?.fatigue?.readiness;
  if (!readiness || typeof readiness !== "object") return null;
  if (String(readiness.current_date ?? "") !== morning) return null;
  if (String(readiness.freshness ?? "") !== "fresh") return null;
  const value = readingNumber(readiness.current);
  return value == null ? null : { value, beforeTraining: decision?.beforeTraining !== false };
}

// ---------- THE WATCH'S OWN WAKE-UP READING (2026-09-29) ----------
//
// Garmin keeps every readiness recompute of the day in the raw payload
// (`raw_json.trainingReadiness`, newest first), each stamped (`timestamp`, GMT) and
// tagged with what triggered it (`inputContext`): AFTER_WAKEUP_RESET is the reading
// the watch takes when the athlete wakes; AFTER_POST_EXERCISE_RESET and
// UPDATE_REALTIME_VARIABLES are the day's later recomputes. The stored column keeps
// only the newest, which on a training day is the post-workout number.
//
// Example case: a Tuesday run graded hard, and the Wednesday it was judged by carried a
// 06:17 wake-up readiness of 64 — a lift at 10:10, then a 72 at 16:20 — while Cairn's
// only read of that date was its midnight precompute, with no fresh readiness in it.
// The morning was "unknowable", so the hard day stayed harm.
//
// So when Cairn has no morning read of its own from before the first training, the
// watch's wake-up reading is the morning's readiness — the LATEST wake-up reset stamped
// strictly before the date's first training instant (a lifted set, a set-less session,
// a synced activity's own start), or the latest of the date when nothing was trained.
// Never a post-exercise or real-time recompute, and never a reading at or after the
// work. An activity whose start cannot be placed in time (a hand-logged run carries only
// a date) makes the ordering unknowable, and unknowable is absent.
// Epoch ms as the 'YYYY-MM-DD HH:MM:SS' UTC stamp SQLite's datetime('now') writes, so
// a watch instant compares as a string against `created_at` columns.
function sqliteUtcStamp(ms: number): string | null {
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 19).replace("T", " ") : null;
}

function parseUtcInstant(value: unknown): number | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const iso = text.includes("T") ? text : text.replace(" ", "T");
  const ms = Date.parse(/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}Z`);
  return Number.isFinite(ms) ? ms : null;
}

// The first instant anything was trained on `date`, UTC ms: `null` when nothing was,
// `NaN` when something was but its start cannot be placed.
function firstTrainingInstantMs(date: string): number | null {
  return requestMemo(`first_training_instant:${date}`, () => firstTrainingInstantMsRead(date), copyFlat);
}

function firstTrainingInstantMsRead(date: string): number | null {
  let first: number | null = null;
  const take = (ms: number | null) => {
    if (ms != null && (first == null || ms < first)) first = ms;
  };
  const lifted = firstTrainingInstantByDate(date, date).get(date);
  if (lifted) take(parseUtcInstant(lifted));
  let unplaceable = false;
  try {
    const rows = db
      .prepare(
        `SELECT a.id AS id, ga.raw_json AS raw
           FROM activities a LEFT JOIN garmin_activities ga ON ga.activity_id = a.id
          WHERE a.date = ?`
      )
      .all(date) as Array<{ id: number; raw: string | null }>;
    for (const row of rows) {
      let raw: any = null;
      try {
        raw = row.raw ? JSON.parse(row.raw) : null;
      } catch {
        raw = null;
      }
      const begin = Number(raw?.beginTimestamp);
      const ms = Number.isFinite(begin) && begin > 0 ? begin : parseUtcInstant(raw?.startTimeGMT);
      if (ms == null) unplaceable = true;
      else take(ms);
    }
  } catch {
    unplaceable = true;
  }
  // The watch's own sessions too (a synced strength workout is a session, never an
  // activities row, and its imported sets are stamped when the sync landed them).
  try {
    const rows = db.prepare(`SELECT raw_json AS raw FROM garmin_activities WHERE date = ?`).all(date) as Array<{
      raw: string | null;
    }>;
    for (const row of rows) {
      try {
        const raw = row.raw ? JSON.parse(row.raw) : null;
        const begin = Number(raw?.beginTimestamp);
        take(Number.isFinite(begin) && begin > 0 ? begin : parseUtcInstant(raw?.startTimeGMT));
      } catch {
        /* an unreadable payload adds no instant; the activities pass above owns placeability */
      }
    }
  } catch {
    /* same contract */
  }
  if (unplaceable) return Number.NaN;
  return first;
}

// ---------- A READING THAT ONLY RESTATES THE WORKOUT IS NOT EVIDENCE ABOUT IT ----------
// (owner ruling, 2026-09-29.) Garmin's readiness is a blend of factors, and one of them
// — recovery time — is computed from the PREVIOUS workout's own load (its EPOC). On a
// night the watch recorded no valid sleep, the wake-up score has little else to go on,
// so a low score driven by that factor is the workout's load restated as a number: it
// is not the body answering the workout, and charging it as harm against that same
// workout is circular. Example case: a 17.7 km long run, then a no-sleep wake-up score
// of 17 whose lowest factor was recovery time (50 h, POOR) — sleep absent, HRV
// moderate, load balance good.
//
// So a wake-up reading RESTATES LOAD when (`wakeReadingRestatesLoad`):
//   • the watch says the night had no valid sleep (`validSleep === false`, stated, not
//     inferred from absence), AND
//   • its recovery-time factor is the lowest of the factors it actually read
//     (`READINESS_FACTOR_PERCENT_KEYS`; a factor with feedback NONE reports 0 and is
//     not a factor), AND
//   • that factor's own feedback is POOR / VERY_POOR (`RECOVERY_TIME_DRIVEN_FEEDBACK`).
// Such a reading below SUPPORTIVE_READINESS is ABSENT as evidence about the day before —
// never rest-grade harm, never the low morning that keeps a hard day from being vouched
// for (absence still never vouches). At or above it, it stays a genuine vouch: a good
// score despite a recovery-time penalty is conservative evidence. A no-sleep reading
// whose lowest factor is something else (HRV status, stress history, load balance), and
// every reading with a valid sleep, count exactly as before. The day's OWN plan still
// reads the plain score (withMorningReadiness): recovery time is real advice about today.
export const RECOVERY_TIME_DRIVEN_FEEDBACK: ReadonlySet<string> = new Set(["POOR", "VERY_POOR"]);
export const READINESS_FACTOR_PERCENT_KEYS = [
  "sleepScoreFactorPercent",
  "recoveryTimeFactorPercent",
  "acwrFactorPercent",
  "stressHistoryFactorPercent",
  "hrvFactorPercent",
  "sleepHistoryFactorPercent",
] as const;

export function wakeReadingRestatesLoad(entry: any): boolean {
  if (entry?.validSleep !== false) return false;
  const recovery = readingNumber(entry?.recoveryTimeFactorPercent);
  if (recovery == null) return false;
  if (!RECOVERY_TIME_DRIVEN_FEEDBACK.has(String(entry?.recoveryTimeFactorFeedback ?? "").toUpperCase())) return false;
  for (const key of READINESS_FACTOR_PERCENT_KEYS) {
    // A factor the watch could not read reports percent 0 with feedback NONE: not a
    // factor at all (no sleep, no stress history), so it never outranks recovery time.
    const feedback = String(entry?.[key.replace("Percent", "Feedback")] ?? "").toUpperCase();
    if (!feedback || feedback === "NONE") continue;
    const value = readingNumber(entry?.[key]);
    if (value != null && value < recovery) return false;
  }
  return true;
}

export interface WatchWakeReading {
  score: number;
  /** The low score restates the prior workout's load (see above). */
  restates_load: boolean;
}

export function watchWakeReading(morning: string): WatchWakeReading | null {
  return requestMemo(`watch_wake_reading:${morning}`, () => watchWakeReadingRead(morning), copyFlat);
}

function watchWakeReadingRead(morning: string): WatchWakeReading | null {
  let rows: Array<{ raw_json: string | null }> = [];
  try {
    rows = db
      .prepare(`SELECT raw_json FROM garmin_daily_metrics WHERE date = ? AND raw_json IS NOT NULL ORDER BY id DESC`)
      .all(morning) as Array<{ raw_json: string | null }>;
  } catch {
    return null;
  }
  const wakes: Array<{ at: number; score: number; restates_load: boolean }> = [];
  for (const row of rows) {
    let raw: any = null;
    try {
      raw = JSON.parse(String(row.raw_json));
    } catch {
      continue;
    }
    const entries = raw?.trainingReadiness;
    for (const entry of Array.isArray(entries) ? entries : entries ? [entries] : []) {
      if (String(entry?.inputContext ?? "") !== "AFTER_WAKEUP_RESET") continue;
      if (entry?.calendarDate != null && String(entry.calendarDate).slice(0, 10) !== morning) continue;
      const at = parseUtcInstant(entry?.timestamp);
      const score = readingNumber(entry?.score);
      if (at == null || score == null || score < 0) continue;
      wakes.push({ at, score, restates_load: wakeReadingRestatesLoad(entry) });
    }
  }
  if (!wakes.length) return null;
  const firstTraining = firstTrainingInstantMs(morning);
  if (firstTraining != null && Number.isNaN(firstTraining)) return null;
  const usable = wakes.filter((wake) => firstTraining == null || wake.at < firstTraining).sort((a, b) => a.at - b.at);
  const latest = usable.at(-1);
  return latest ? { score: latest.score, restates_load: latest.restates_load } : null;
}

export function watchWakeReadiness(morning: string): number | null {
  return watchWakeReading(morning)?.score ?? null;
}

// The morning's readiness, in one ladder: Cairn's own read from before the first
// training; else the watch's wake-up reading before it; else Cairn's read written after
// the work (the closest thing to a morning read the ledger holds). Null when none speaks.
function ladderMorningReadiness(morning: string): number | null {
  const ledger = ledgerMorningSnapshot(morning);
  if (ledger?.beforeTraining) return ledger.value;
  const wake = watchWakeReadiness(morning);
  if (wake != null) return wake;
  return ledger?.value ?? null;
}

// ---------- A RECOMPUTE AFTER TRAINING READS THE MORNING'S READINESS ----------
//
// The watch keeps recomputing readiness through the day and the row keeps the LAST
// sync, so once the athlete has trained, today's row is the post-workout number: the
// ~16:00 recompute read "readiness is low" off the session it was describing. The
// morning is the ledger's own snapshot of it, else the watch's own wake-up reading
// (ladderMorningReadiness — the last predictive read before the first logged set, then
// the wake-up reset stamped before the work). So when `date` has training on it and
// the summary's readiness is dated `date`, that morning value replaces it; with neither
// the reading is ABSENT, never the afternoon value. Anything else passes through
// untouched — a d-1 row is already refused by isReadDayReadiness downstream.
// "Trained" is WORK logged — a set or an activity — never a bare session row, which
// accepting the Brief's session creates before a single rep (see
// firstTrainingInstantByDate) and which would hide a genuine 07:00 reading.
export function withMorningReadiness<T>(rec: T, date: string): T {
  const summary = rec as any;
  const quality = summary?.quality?.training_readiness ?? summary?.recovery?.quality?.training_readiness;
  if (!summary?.recovery || String(quality?.latest_date ?? "") !== date || !workLoggedOn(date)) return rec;
  const morning = ladderMorningReadiness(date);
  const patchedQuality = {
    ...quality,
    latest_value: morning,
    latest_date: morning == null ? null : date,
    freshness: morning == null ? "missing" : quality.freshness,
  };
  const qualityMap = (map: any) => (map ? { ...map, training_readiness: patchedQuality } : map);
  return {
    ...summary,
    quality: qualityMap(summary.quality),
    recovery: {
      ...summary.recovery,
      training_readiness: morning,
      readiness_band: readinessBand(morning),
      quality: qualityMap(summary.recovery.quality),
    },
  } as T;
}

function workLoggedOn(date: string): boolean {
  const exists = (sql: string): boolean => {
    try {
      return !!db.prepare(sql).get(date);
    } catch {
      return false;
    }
  };
  return (
    exists(`SELECT 1 FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id WHERE s.date = ? LIMIT 1`) ||
    exists(`SELECT 1 FROM activities WHERE date = ? LIMIT 1`) ||
    exists(`SELECT 1 FROM garmin_activities WHERE date = ? LIMIT 1`)
  );
}

// Did the athlete train on this date at all — lifted, or logged any activity? The
// question is only ever "may the stored Garmin readiness be read as a morning value",
// so any training of any shape disqualifies it.
function trainedOnDate(date: string): boolean {
  const exists = (sql: string): boolean => {
    try {
      return !!db.prepare(sql).get(date);
    } catch {
      // An unreadable table cannot vouch that the day was quiet.
      return true;
    }
  };
  return (
    exists(`SELECT 1 FROM sessions WHERE date = ? LIMIT 1`) ||
    exists(`SELECT 1 FROM activities WHERE date = ? LIMIT 1`) ||
    exists(`SELECT 1 FROM garmin_activities WHERE date = ? LIMIT 1`)
  );
}

// ---------- ONE ANSWER PER MORNING, NOT TEN ----------
//
// `trainedWithoutHarm` is asked per day across a ten-day window by BOTH softening
// ladders and again by morning-review's streak walk, and each ask used to rebuild the
// same three lookups from scratch: `nextMorningAbsorbedIt` read the morning's
// readiness, then called `nextMorningPhysiologyBrake`, which read it again, and
// `harmEvidenceOnDay` then called that brake a third time — with every readiness read
// running the ledger decision query, the three trained-on-date probes and the wearable
// row underneath it. Same date, same database, same answer, ~10x the statements.
//
// So the three pure per-date reads memoize. They are keyed on the training-data
// version every production write bumps (the sibling memos in lift-comparability and
// program-state fold in the same counter), and the registered clear is the backstop
// for the test isolate, which wipes tables out of band and resets the counter to zero
// so a version match alone cannot be trusted there.
//
// A morning that is not yet CLOSED is never cached. The one input this counter does
// not see is a fresh `brain_decisions` row, and the only morning whose ledger read
// realistically moves inside one process is today's — the scheduler recomputing the
// current day. Bounding the memo to past mornings makes that unreachable, and past
// mornings are the entire hot path (both ladders and the streak walk look backwards).
const readinessMemo = new Map<string, KeptRead<number | null>>();
const metricsRowMemo = new Map<string, KeptRead<any>>();
const brakeMemo = new Map<string, KeptRead<HarmEvidence | null>>();
const physiologyMemo = new Map<string, KeptRead<OvernightPhysiology>>();
registerTrainingCacheClear(() => {
  readinessMemo.clear();
  metricsRowMemo.clear();
  brakeMemo.clear();
  physiologyMemo.clear();
});

function memoFor<T>(map: Map<string, KeptRead<T>>, morning: string, compute: () => T): T {
  // Only closed mornings are cacheable — see above.
  if (morning >= localDateISO()) return compute();
  const slot = keptRead(map.get(morning), morning, () => String(currentTrainingDataVersion()), compute);
  map.set(morning, slot);
  return slot.value;
}

// The newest wearable row that may speak for `morning`. Per-field freshness is still
// asked individually by each caller.
function morningMetricsRow(morning: string): any {
  return memoFor(metricsRowMemo, morning, () => morningMetricsRowUncached(morning));
}

function morningMetricsRowUncached(morning: string): any {
  // Reach back only as far as the loosest bound any field here uses.
  const floor = addDaysISO(morning, -Math.max(SENSOR_MAX_AGE_DAYS.hrv, SENSOR_MAX_AGE_DAYS.resting_hr));
  if (!floor) return null;
  try {
    return (
      db
        .prepare(
          `SELECT date, training_readiness, hrv_status, resting_hr, hr_7d_avg
           FROM garmin_daily_metrics
          WHERE date >= ? AND date <= ?
            AND (training_readiness IS NOT NULL OR hrv_status IS NOT NULL OR resting_hr IS NOT NULL)
          ORDER BY date DESC, id DESC LIMIT 1`
        )
        .get(floor, morning) ?? null
    );
  } catch {
    return null;
  }
}

// The readiness `morning` actually opened with, or null when that is unknowable.
// The ONE lookup both the physiology brake and the hard-cardio absorption test use,
// so the two cannot disagree about what the body said.
function morningReadiness(morning: string): number | null {
  return memoFor(readinessMemo, morning, () => morningReadinessUncached(morning));
}

function morningReadinessUncached(morning: string): number | null {
  // As EVIDENCE about the day before, a low wake-up reading that only restates that
  // day's load is absent — and so is every other rung's copy of the same morning (a
  // ledger read that morning saw the same penalised number). See wakeReadingRestatesLoad.
  const wake = watchWakeReading(morning);
  if (wake?.restates_load && wake.score < SUPPORTIVE_READINESS) return null;
  const fromLadder = ladderMorningReadiness(morning);
  if (fromLadder != null) return fromLadder;
  if (trainedOnDate(morning)) return null;
  const row = morningMetricsRow(morning);
  if (!row) return null;
  const readingDate = row.date == null ? null : String(row.date);
  // Only the morning's OWN row: an earlier one is that day's post-workout last sync.
  if (!isReadDayReadiness(readingDate, morning)) return null;
  return readingNumber(row.training_readiness);
}

// The morning after `date`, read for the body's answer. Returns the first brake it
// finds, or null. Freshness is asked through sensor-freshness (a reading that is too
// old to speak for that morning behaves as absent, never as reassurance and never as
// a brake), and a morning that has not happened yet simply has no row. The HRV and
// resting-HR arms read the wearable row directly and always have: both are OVERNIGHT
// measurements, so unlike readiness they do not drift with the next day's training.
export function nextMorningPhysiologyBrake(date: string): HarmEvidence | null {
  const morning = addDaysISO(date, 1);
  if (!morning) return null;
  // Keyed by the MORNING, which is what the answer is about — `date` only names the
  // day the brake is being attributed to, and the returned evidence carries it.
  const found = memoFor(brakeMemo, morning, () => nextMorningPhysiologyBrakeUncached(date, morning));
  return found ? { ...found, date } : null;
}

function nextMorningPhysiologyBrakeUncached(date: string, morning: string): HarmEvidence | null {
  const readiness = morningReadiness(morning);
  if (readiness != null && readsRestGradeReadiness(readiness)) {
    return {
      date,
      kind: "readiness_rest_grade",
      detail: `readiness ${readiness} on ${morning}`,
    };
  }
  // The overnight arms charge only a BRAKE, and only at its ONSET (see
  // PERSONAL_BAND_DAYS above and overnight-band.ts): a lone marginal night is a caveat.
  const overnight = overnightPhysiology(morning);
  const charged = (arm: OvernightArm | null): boolean => !!arm && arm.brake && arm.onset;
  const onset = charged(overnight.hrv) ? overnight.hrv : charged(overnight.rhr) ? overnight.rhr : null;
  return onset ? { date, kind: "physiology_brake", detail: onset.detail } : null;
}

// ---------- the same mornings, asked by the morning-dose read (morning-dose.ts) ----------
// Two read-only views over the readings the harm arms already use, so the question "is
// this low morning corroborated, or persistent?" is answered from exactly the numbers
// the harm test judges by — never a second band, never a second freshness rule.

/** Bound on the walk back along consecutive past-the-line readings (persistence asks for a small count). */
const OVERNIGHT_RUN_WALK_CAP = 7;

export interface OvernightFieldRead {
  /** Last night against the athlete's own line: meaningfully past, marginally past, or not. */
  past: NightPast;
  /** Consecutive readings past the line, last night's included. */
  consecutive: number;
  /**
   * Consecutive CALENDAR mornings past the line, last night's included — a reading a day
   * or more apart from the next breaks it ("twice running" means two mornings in a row).
   */
  consecutive_days: number;
  /** Last night was judged against the athlete's own established band (not a fallback). */
  established_band: boolean;
  /** Last night's reading is one its own source vouches for (overnight-band.ts restingHrReadingVerified; HRV: true). */
  verified: boolean;
}

/**
 * Last night's HRV and resting HR against the athlete's own band (the night dated
 * `morning` only). Null per field when last night has no reading of it or sits inside
 * the band. Absent data reads absent — it never corroborates and never persists.
 */
export function overnightReadOn(morning: string): { hrv: OvernightFieldRead | null; rhr: OvernightFieldRead | null } {
  const read = overnightPhysiology(morning);
  const view = (arm: OvernightArm | null): OvernightFieldRead | null =>
    arm && arm.past != null
      ? {
          past: arm.past,
          consecutive: arm.consecutive,
          consecutive_days: arm.consecutive_days,
          established_band: arm.established_band,
          verified: arm.verified,
        }
      : null;
  return { hrv: view(read.hrv), rhr: view(read.rhr) };
}

/**
 * The readiness a morning opened with, by the same ladder the harm test reads
 * (Cairn's own read from before the work, else the watch's wake-up reading, else the
 * morning's own row on a day with no training) — WITHOUT the harm test's exemption for
 * a wake-up reading that restates the prior workout's load. That exemption answers
 * "is this evidence about the day before"; persistence asks the plainer question "was
 * that morning low", and a low morning is low whatever explains it. Null when unknowable.
 */
export function morningReadinessReading(morning: string): number | null {
  const fromLadder = ladderMorningReadiness(morning);
  if (fromLadder != null) return fromLadder;
  if (trainedOnDate(morning)) return null;
  const row = morningMetricsRow(morning);
  if (!row) return null;
  const readingDate = row.date == null ? null : String(row.date);
  if (!isReadDayReadiness(readingDate, morning)) return null;
  return readingNumber(row.training_readiness);
}

/**
 * One overnight field's readings between two dates (inclusive), Garmin preferred per
 * date and a floor-contradicted resting HR dropped — the same nights the harm arms
 * read (overnightNights), as a plain series for the rolling read (overnight-band.ts).
 */
export function overnightSeries(field: "hrv_ms" | "resting_hr", from: string, to: string): Array<{ date: string; value: number }> {
  const out: Array<{ date: string; value: number }> = [];
  for (const [date, night] of overnightNights(from, to)) {
    const value = night[field];
    if (value != null) out.push({ date, value });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// ---------- the overnight arms, per morning ----------
interface OvernightArm {
  // Machine register provenance ("hrv 38 below own band 41 on …").
  detail: string;
  // The night is a brake: a meaningful miss, or a miss the reading before it
  // corroborates (overnight-band.ts). False for a lone marginal night — a caveat that
  // is neither harm nor a vouch.
  brake: boolean;
  // True only on the morning the episode first reads as a brake. False when the
  // reading before it already braked: the episode started earlier, so this morning is
  // its continuation, not news about yesterday.
  onset: boolean;
  // How far last night sits past the athlete's own line (overnight-band.ts), and how
  // many consecutive readings — last night's included — sit past it. Read by the
  // morning-dose question (morning-dose.ts: corroboration and persistence), never by
  // the harm arms above, which keep `brake`/`onset` exactly as they were.
  past: NightPast;
  consecutive: number;
  // The same run counted by CALENDAR morning (a gap breaks it), whether the line was the
  // athlete's own established band, and whether last night's own row vouches for the
  // reading — read only by the morning-dose question.
  consecutive_days: number;
  established_band: boolean;
  verified: boolean;
}

interface OvernightPhysiology {
  hrv: OvernightArm | null;
  rhr: OvernightArm | null;
}

interface OvernightNight {
  hrv_ms: number | null;
  resting_hr: number | null;
  hrv_status: string | null;
  hr_7d_avg: number | null;
  // Whether the resting HR kept above is one its own row vouches for (a coherent same-row
  // floor or a same-row night; overnight-band.ts restingHrReadingVerified).
  resting_hr_verified: boolean;
}

function overnightPhysiology(morning: string): OvernightPhysiology {
  return memoFor(physiologyMemo, morning, () => overnightPhysiologyUncached(morning));
}

// The athlete's nights up to `morning`, Garmin preferred per field per date (the same
// precedence getRecoveryBaselineRead uses), in ONE statement — this runs inside the
// harm test every softening ladder asks per day, so it is kept to a single read.
function overnightNights(from: string, to: string): Map<string, OvernightNight> {
  const byDate = new Map<string, OvernightNight>();
  let rows: any[] = [];
  try {
    rows = db
      .prepare(
        `SELECT 0 AS pref, date, hrv_ms, resting_hr, min_hr, sleep_min, hrv_status, hr_7d_avg FROM garmin_daily_metrics
          WHERE date >= ? AND date <= ?
         UNION ALL
         SELECT 1 AS pref, date, hrv_ms, resting_hr, NULL AS min_hr, sleep_min, NULL AS hrv_status, NULL AS hr_7d_avg FROM daily_metrics
          WHERE date >= ? AND date <= ?
         ORDER BY pref`
      )
      .all(from, to, from, to) as any[];
  } catch {
    return byDate;
  }
  const positive = (value: unknown): number | null => {
    const n = readingNumber(value);
    return n != null && n > 0 ? n : null;
  };
  for (const row of rows) {
    const date = String(row.date ?? "").slice(0, 10);
    if (!date) continue;
    const night = byDate.get(date) ?? {
      hrv_ms: null,
      resting_hr: null,
      hrv_status: null,
      hr_7d_avg: null,
      resting_hr_verified: false,
    };
    night.hrv_ms ??= positive(row.hrv_ms);
    // A resting HR its own row's floor contradicts (a provisional daytime estimate on an
    // unworn night, below or far above that day's `min_hr`) is not a reading: dropped
    // both as last night and from the band, so the field falls through to the next
    // source. The one coherence rule (overnight-band.ts), shared with READING_TRUST.
    const resting = positive(row.resting_hr);
    if (night.resting_hr == null && resting != null && !restingHrContradictedByFloor(resting, positive(row.min_hr))) {
      night.resting_hr = resting;
      night.resting_hr_verified = restingHrReadingVerified(resting, positive(row.min_hr), positive(row.sleep_min));
    }
    night.hrv_status ??= row.hrv_status == null || row.hrv_status === "" ? null : String(row.hrv_status).toLowerCase();
    night.hr_7d_avg ??= positive(row.hr_7d_avg);
    byDate.set(date, night);
  }
  return byDate;
}

// The athlete's own band for one overnight field off their nights before `morning`,
// inside the band window (PERSONAL_BAND_DAYS plus the signal's age bound). Null below
// the band's floor. `personalBand` (overnight-band.ts) is the one formula.
function bandBefore(
  nights: Map<string, OvernightNight>,
  field: "hrv_ms" | "resting_hr",
  morning: string,
  from: string
): PersonalBand | null {
  const values: number[] = [];
  for (const [date, night] of nights) {
    const value = night[field];
    if (date < morning && date >= from && value != null) values.push(value);
  }
  return personalBand(values, field);
}

function overnightPhysiologyUncached(morning: string): OvernightPhysiology {
  const none: OvernightPhysiology = { hrv: null, rhr: null };
  const lookback = Math.max(SENSOR_MAX_AGE_DAYS.hrv, SENSOR_MAX_AGE_DAYS.resting_hr);
  const bandFrom = addDaysISO(morning, -(PERSONAL_BAND_DAYS + lookback));
  // Two readings further back than the band window: the episode test walks the reading
  // before last night's and the one before that (see overnightArm).
  const from = addDaysISO(morning, -(PERSONAL_BAND_DAYS + 3 * lookback));
  if (!from || !bandFrom) return none;
  const nights = overnightNights(from, morning);
  // Only the night dated the morning itself answers for the day before it.
  const tonight = nights.get(morning);
  if (!tonight) return none;
  // The newest reading of a field before `at` that may still speak for `at` — one step
  // back along the chain of consecutive readings.
  const before = (
    field: keyof OvernightNight,
    signal: "hrv" | "resting_hr",
    at: string
  ): { date: string; night: OvernightNight } | null => {
    let found: { date: string; night: OvernightNight } | null = null;
    for (const [date, night] of nights) {
      if (date >= at || night[field] == null || !sensorIsCurrent(signal, date, at)) continue;
      if (!found || date > found.date) found = { date, night };
    }
    return found;
  };

  // One banded arm: last night against the athlete's own band (overnight-band.ts). A
  // meaningful miss brakes alone; a marginal one brakes only when the reading before it
  // also sat past the line — two consecutive readings, sustained suppression. Each
  // reading is judged against the band as it stood on ITS morning (a dip night pulls the
  // next night's band down with it, so one shared line would hide the second reading).
  // The episode is charged ONCE, at its onset: the morning it first reads as a brake.
  // When the reading before already braked (its own miss meaningful, or corroborated by
  // the one before it), the dip was there before the work and this morning continues it.
  const pastOwnBand = (field: "hrv_ms" | "resting_hr", at: { date: string; night: OvernightNight } | null) => {
    if (!at) return null;
    const atFrom = addDaysISO(at.date, -(PERSONAL_BAND_DAYS + lookback));
    return atFrom ? nightPastBand(at.night[field], bandBefore(nights, field, at.date, atFrom), field) : null;
  };
  const bandedArm = (
    field: "hrv_ms" | "resting_hr",
    signal: "hrv" | "resting_hr",
    band: PersonalBand,
    detail: (value: number, line: number) => string
  ): OvernightArm | null => {
    const value = tonight[field];
    const past = nightPastBand(value, band, field);
    if (value == null || past == null) return null;
    const prior = before(field, signal, morning);
    const priorPast = pastOwnBand(field, prior);
    const priorPrior = prior && priorPast ? before(field, signal, prior.date) : null;
    const priorPriorPast = pastOwnBand(field, priorPrior);
    const brake = overnightBrakes(past, priorPast);
    // The run of consecutive readings past the line, walked back reading by reading
    // (each judged against its own morning's band), bounded — persistence asks only
    // whether it reaches a small count.
    let consecutive = 1;
    // …and the same run by CALENDAR morning: it stops at the first gap between readings.
    let consecutiveDays = 1;
    let daysContiguous = true;
    let previousDate = morning;
    let cursor = prior;
    let cursorPast = priorPast;
    while (cursor && cursorPast != null && consecutive < OVERNIGHT_RUN_WALK_CAP) {
      consecutive++;
      if (daysContiguous && cursor.date === addDaysISO(previousDate, -1)) consecutiveDays++;
      else daysContiguous = false;
      previousDate = cursor.date;
      cursor = before(field, signal, cursor.date);
      cursorPast = pastOwnBand(field, cursor);
    }
    return {
      detail: detail(value, band.line),
      brake,
      onset: brake && !overnightBrakes(priorPast, priorPriorPast),
      past,
      consecutive,
      consecutive_days: consecutiveDays,
      established_band: true,
      verified: field === "resting_hr" ? tonight.resting_hr_verified : true,
    };
  };

  let hrv: OvernightArm | null = null;
  const hrvBand = bandBefore(nights, "hrv_ms", morning, bandFrom);
  if (hrvBand) {
    hrv = bandedArm(
      "hrv_ms",
      "hrv",
      hrvBand,
      (value, line) => `hrv ${Math.round(value)} below own band ${line.toFixed(1)} on ${morning}`
    );
  } else if (tonight.hrv_status && HRV_BRAKE_STATUSES.has(tonight.hrv_status)) {
    // The watch's own verdict word is already a seven-day read, so it stands as a brake.
    const priorReading = before("hrv_status", "hrv", morning);
    const prior = priorReading?.night.hrv_status ?? null;
    const priorDate = priorReading?.date ?? null;
    const continuing = prior != null && HRV_BRAKE_STATUSES.has(prior);
    hrv = {
      detail: `hrv status ${tonight.hrv_status} on ${morning}`,
      brake: true,
      onset: !continuing,
      // The watch's own verdict word stands in for the band: a brake word is a
      // meaningful miss, and the word the night before continues the run.
      past: "meaningful",
      consecutive: continuing ? 2 : 1,
      consecutive_days: continuing && priorDate === addDaysISO(morning, -1) ? 2 : 1,
      // The watch's own seven-day word is its band, not the athlete's own.
      established_band: false,
      verified: true,
    };
  }

  let rhr: OvernightArm | null = null;
  const rhrBand = bandBefore(nights, "resting_hr", morning, bandFrom);
  if (rhrBand) {
    rhr = bandedArm(
      "resting_hr",
      "resting_hr",
      rhrBand,
      (value, line) => `resting hr ${Math.round(value)} above own band ${line.toFixed(1)} on ${morning}`
    );
  } else if (
    tonight.resting_hr != null &&
    tonight.hr_7d_avg != null &&
    tonight.resting_hr >= tonight.hr_7d_avg + RESTING_HR_BRAKE_DELTA_BPM
  ) {
    const earlierReading = before("resting_hr", "resting_hr", morning);
    const earlier = earlierReading?.night ?? null;
    const continuing =
      earlier?.resting_hr != null &&
      earlier.hr_7d_avg != null &&
      earlier.resting_hr >= earlier.hr_7d_avg + RESTING_HR_BRAKE_DELTA_BPM;
    rhr = {
      detail: `resting hr ${Math.round(tonight.resting_hr)} vs 7-day ${Math.round(tonight.hr_7d_avg)} on ${morning}`,
      brake: true,
      onset: !continuing,
      past: "meaningful",
      consecutive: continuing ? 2 : 1,
      consecutive_days: continuing && earlierReading?.date === addDaysISO(morning, -1) ? 2 : 1,
      // The watch's own seven-day average stands in for a band the athlete does not have
      // yet: a fixed delta over it is a caution, never the athlete's own band.
      established_band: false,
      verified: tonight.resting_hr_verified,
    };
  }
  return { hrv, rhr };
}

// ---------- A HARD EFFORT THE BODY ABSORBED IS NOT A COST ----------
//
// The hard-cardio arm reads INTENSITY BARS ONLY — a hard training-effect label, real
// time at Z4+, a load above the athlete's own median. Those describe the stimulus,
// and a stimulus is not by itself an injury: the whole point of a fit athlete is that
// some hard days cost them nothing.
//
// Example case: a Push session (13 sets, soreness 2) plus a 4.5 km run carrying
// 13.6 minutes in Z4. The next morning readiness read 75-78, HRV sat 49 ms above the
// athlete's own norm and resting HR came in at 53 against a seven-day 55 — every
// available signal saying the body took it. Counted as harm anyway, it was one of
// the three days keeping the easy ladder shut.
//
// So the day is retired ONLY on POSITIVE next-morning evidence, both halves required:
// a morning readiness that is knowable, fresh and at or above SUPPORTIVE_READINESS,
// AND no physiology brake firing for that morning at all. Absent or stale data is not
// a vouch — silence never speaks for the body, in either direction, so an unknowable
// morning leaves the day as harm exactly as before. That is what keeps the two
// counter-cases counting: one day's 9.85 km at 164 bpm avg into a readiness of 26 the
// next morning, and another day's 10.4 km into a 38.
//
// The other arms are untouched and keep their precedence. A poorly rated session and
// a novel longest run are both facts about the day itself, and no next morning can
// argue either of them away.
function nextMorningAbsorbedIt(date: string): boolean {
  const morning = addDaysISO(date, 1);
  if (!morning) return false;
  const readiness = morningReadiness(morning);
  if (readiness == null || readiness < SUPPORTIVE_READINESS) return false;
  // "No brake at all" means the RAW overnight read, not the onset-only charge: a dip
  // that began before the work is not news about the day, but it is not a vouch either
  // — and neither is a lone marginal night (a caveat, overnight-band.ts).
  const overnight = overnightPhysiology(morning);
  return nextMorningPhysiologyBrake(date) == null && !overnight.hrv && !overnight.rhr;
}

// Did the morning after `date` speak, and speak clean? It spoke when the ladder can
// place a readiness on it or a night of HRV or resting HR is dated it; it is clean when
// that readiness is not rest-grade and no overnight arm BRAKES — whether or not the
// brake is an onset (a dip carried over from before the work is still not a clean
// answer), while a lone marginal night stays the caveat it is everywhere else. The
// run-capacity read (run-capacity.ts) asks it before letting a key run clear an earlier
// harm day: a key run with no morning after it has not been answered yet, and silence
// never vouches.
export function nextMorningClean(date: string): boolean {
  const morning = addDaysISO(date, 1);
  if (!morning) return false;
  const readiness = morningReadiness(morning);
  const night = overnightNights(morning, morning).get(morning);
  const spoke = readiness != null || (!!night && (night.hrv_ms != null || night.resting_hr != null));
  if (!spoke) return false;
  if (readiness != null && readsRestGradeReadiness(readiness)) return false;
  const overnight = overnightPhysiology(morning);
  return !overnight.hrv?.brake && !overnight.rhr?.brake;
}

// ---------- THE BUILD'S OWN PRESCRIPTION IS NOT HARM ----------
//
// Of 19 days trained against the read (08-20..09-20), 8 were flagged by the race build's
// own prescription: the Saturday/Sunday longest run a half-marathon build exists to
// grow, and the stated quality day's hard effort. Counting those as cost kept the easy
// ladder shut on the plan working as written. What the athlete stated
// (`endurance_schedule`) says which weekday carries which dose; the race build's
// long-run ceiling (`longPeakTargetKm` — the longest run the build climbs to: the race's
// own long-run peak, or one step past the longest run before this one, up to 20 km)
// bounds a planned long run. The step is read off the raw previous longest, not the
// harm-filtered one, so this law never asks itself. Outside a dated race build there is
// no build ceiling, so the arm stands.
//
// WHICH run was the planned quality or long run is the week's own completion, never the
// raw weekday (2026-10-04): a quality session moved from Thursday to Friday on purpose
// ("Hill Sprints", to leave room before Sunday) is still the quality session, and a long
// run taken on Saturday is still the long run. `closedRunIntentOn` reads it off the same
// matcher the agenda runs (weekRunClosures, cycle-free — this law sits under
// weeklyRunPlan, so it can never ask for the live week). The stated weekday is the
// fallback only when that read fails. A watch-hard EXTRA run that closed nothing stays
// eligible as harm: only the athlete's stated effort and the completion excuse a run.
// weeklyRunPlan drops the quality slot in an applied recovery week and under an
// endurance-limiting directive. The stated shape still holds the slot (it must stay
// cycle-free, so it cannot ask the plan), and the exemption has to drop it too —
// otherwise a hard run in a week that planned no quality is "the build's own dose".
function qualityDropped(date: string): boolean {
  try {
    if (activeRecoveryWeek(date)) return true;
  } catch {
    /* an unreadable recovery stamp is not a hold */
  }
  try {
    if (listActiveDirectives().some(isEnduranceHoldDirective)) return true;
  } catch {
    /* an unreadable directive set is not a hold */
  }
  return false;
}

// The athlete's own recurring cross-training day (stated, else observed 2 of 6 weeks —
// crossTrainingDays) is part of the week the same way a planned key run is (2026-10-04):
// a hard Saturday MTB on the MTB Saturday is the habitual dose, not news about the body,
// so it never reaches the next morning as `harm_yesterday` by its intensity alone. Only
// that sport is excused (a hard run, or another sport, on that weekday still counts), and
// the next-morning physiology arm below still judges what it cost.
function knownCrossTrainingDose(date: string): boolean {
  try {
    const known = isKnownCrossTrainingDate(date);
    if (!known) return false;
    if (hardCardioDayIntense(date, undefined, { sport: "run" })) return false;
    return recentEnduranceImpacts(1, date).some(
      (impact) => impact.date === date && impact.family !== "run" && impactFamily(impact) === known.sport_family
    );
  } catch {
    return false;
  }
}

function plannedDoseOn(
  date: string,
  previousLongestKm?: number | null
): { long: boolean; quality: boolean; long_ceiling_km: number | null } {
  const none = { long: false, quality: false, long_ceiling_km: null };
  try {
    const days = getEnduranceSchedule(date)?.days ?? [];
    if (!days.length) return none;
    let kinds: Set<string>;
    try {
      kinds = new Set<FlexibleRunKind>(closedRunIntentOn(date));
    } catch {
      const dow = isoDow(date);
      kinds = new Set(days.filter((day) => day.dow === dow).map((day) => day.kind));
    }
    const goal = getEnduranceGoal(date);
    const distance = Number(goal?.distance_km);
    const building = goal?.is_race === true && goal.phase !== "past" && distance > 0;
    return {
      long: kinds.has("long"),
      quality: kinds.has("quality") && !qualityDropped(date),
      // The build's ceiling as the week and the ladder plan toward it: sized to the race
      // and the person, with the last race's lessons on it (race-sizing.ts).
      long_ceiling_km: building
        ? longPeakTargetKm(distance, previousLongestKm, rampInputsForRace(goal, mondayOf(date)))
        : null,
    };
  } catch {
    return none;
  }
}

// Did the work logged on `date` show any sign of having cost them, and if so which
// evidence says so? Null means "nothing says it cost them" — which includes an
// unrated lifting day, deliberately. Exported so the reads that consult it can carry
// the provenance instead of a bare boolean.
//
// `opts.domain: "running"` asks the question about the RUNNING alone (2026-09-29): the
// run-capacity read (run-capacity.ts) must not let a lifting session rated under par
// void a running week. A session rating is a fact about the lifting, so that arm is
// skipped; the hard-effort arm asks only whether a RUN graded hard; the longest-run arm
// is running already, and the next-morning arms read the whole body, which the running
// is part of. Every other caller keeps the whole-day question.
export interface HarmEvidenceOptions {
  domain?: "running";
}

export function harmEvidenceOnDay(date: string, opts: HarmEvidenceOptions = {}): HarmEvidence | null {
  const running = opts.domain === "running";
  return requestMemo(
    `harm_evidence:${date}:${running ? "running" : ""}`,
    () => harmEvidenceOnDayRead(date, running),
    copyDeep
  );
}

function harmEvidenceOnDayRead(date: string, running: boolean): HarmEvidence | null {
  if (!running) {
    try {
      const row = db
        .prepare(`SELECT MIN(performance) AS worst FROM sessions WHERE date = ? AND performance IS NOT NULL`)
        .get(date) as { worst?: number | null } | undefined;
      // An aggregate ALWAYS returns a row, so an unrated day arrives as `worst: null`
      // — and `Number(null)` is 0, not NaN, which read every unrated session as the
      // worst possible one and made the common case (they log the work, they don't
      // rate it) permanently unreachable. Test the absence before coercing.
      if (row?.worst != null) {
        const worst = Number(row.worst);
        if (Number.isFinite(worst) && worst < NO_HARM_PERFORMANCE) {
          return { date, kind: "rated_poorly", detail: `performance ${worst}` };
        }
      }
    } catch {
      /* an unreadable sessions table is not evidence of harm */
    }
  }
  try {
    const novelty = longestRunNovelty(date);
    const planned = plannedDoseOn(date, novelty?.previous_longest_km ?? null);
    // A longest run the race build is climbing toward, on the athlete's own long-run
    // day, is the build's DOSE, not news about the body: only the next morning below
    // can say it cost them. A run past the build's ceiling, or on another day, stays.
    // The RACE is the build's own dose too, and the biggest: a race-day longest (or a
    // race graded hard) is what the build was for. Only the next morning can say it
    // cost them, and the post-race recovery window (race-recovery.ts) is the answer to
    // the days after — never a race week set aside as harm.
    const raceDay = isRaceDay(date);
    const plannedLong =
      raceDay ||
      (planned.long &&
        planned.long_ceiling_km != null &&
        (novelty == null || novelty.distance_km <= planned.long_ceiling_km));
    if (novelty && !plannedLong) {
      return {
        date,
        kind: "longest_run",
        detail: `${novelty.distance_km} km vs ${novelty.previous_longest_km} km best`,
      };
    }
    // Intensity-evidenced hard ONLY (bars a-c). `hardCardioDay`'s duration bar (d)
    // grades any run ≥ 40 min as hard, so a routine 45-minute easy Z2 jog would count
    // as harm and this ladder would never activate for someone who simply runs. A
    // duration-only hard grade is not harm by itself; if the body disagreed, the
    // next-morning physiology arm below says so.
    //
    // And a hard effort the body ABSORBED is not a cost either (see below): a
    // vouching next morning retires this arm, and only this arm.
    // Hard on the stated QUALITY day is what that day is for, and a planned long run
    // grades hard on load by being long — same rule, judged by the next morning only.
    if (
      !planned.quality &&
      !plannedLong &&
      hardCardioDayIntense(date, undefined, running ? { sport: "run" } : undefined) &&
      !nextMorningAbsorbedIt(date) &&
      !(!running && knownCrossTrainingDose(date))
    )
      return { date, kind: "hard_cardio", detail: "cardio graded hard on intensity" };
  } catch {
    /* same contract: a failed read finds no harm, it does not invent one */
  }
  try {
    return nextMorningPhysiologyBrake(date);
  } catch {
    return null;
  }
}

// ---------- HARM CAN BE UNKNOWN, AND THE BODY CAN ANSWER LATE (2026-10-16) ----------
//
// harmEvidenceOnDay answers "did anything say it cost them?" and, by the law it was
// written under, silence is no harm. That is right for the questions its many callers
// ask (may a license widen, may a key run clear an earlier harm day) and it stays
// exactly as it is. But the LEARNING loops and the read's verdict ask a different
// question — "was this day positively fine?" — and there silence is not an answer.
// Live: 2026-10-08..11 carried no overnight HRV or resting HR at all, and every day of
// it read as "trained without harm", calibrating the quiet reads looser off four days
// nobody measured. And a dip that lands two mornings after a big effort (2026-10-12,
// HRV 34 after the weekend) was invisible to a test that only reads the next morning.
//
// So the verdict has three answers:
//   harm     — harmEvidenceOnDay found a cost (unchanged), or the 48-HOUR arm below did;
//   clean    — the first morning after that SPOKE (a placeable readiness, or a night of
//              HRV / resting HR dated it) spoke clean: no rest-grade reading and no
//              overnight arm braking, onset or carried over (nextMorningClean's bar);
//   unknown  — nothing after the day spoke, for an athlete who normally wears the
//              sensor (OVERNIGHT_HABIT_*), or the morning that spoke was still inside a
//              dip that began before the work.
// `unknown` is NEITHER: it never counts as a clean day (so it can never ease a quiet
// read) and never as a cost (so it never vindicates one or tightens anything). For an
// athlete with no wearing habit the old law stands — absence is clean — because there
// is no answer that was missed. Deterministic, and the exclusion set is the one
// harmEvidenceOnDay already applies; nothing here can soften a floor.
//
// THE 48-HOUR ARM charges an overnight brake that first reads on the SECOND morning
// after the day (onset, the same per-athlete band and meaningful-miss rule as the next
// morning's arm) to the day — but only when the morning between cannot claim it: that
// morning carried no overnight reading of its own (the dip may already have begun
// there, unseen), or the day between carried no training of its own (nothing else it
// could be about). When the day between trained and was measured, its own next-morning
// test owns the brake, so one episode is never charged twice to two measured days.
export type HarmStatus = "harm" | "clean" | "unknown";

export interface HarmVerdict {
  date: string;
  status: HarmStatus;
  evidence: HarmEvidence | null;
  // Which morning answered: "same_day" for the facts about the day itself (a rating, a
  // novel longest run, an unabsorbed hard effort), "24h"/"48h" for the body's answer,
  // null when nothing answered.
  window: "same_day" | "24h" | "48h" | null;
  // Machine register: why an unknown is unknown ("no_overnight_reading" | "carried_dip").
  unknown_reason?: "no_overnight_reading" | "carried_dip";
}

// A wearing HABIT: overnight HRV or resting HR on at least this many of the nights in
// the window before the day. Below it the athlete does not wear the sensor at night,
// and a missing night is not a missed answer.
export const OVERNIGHT_HABIT_WINDOW_DAYS = 14;
export const OVERNIGHT_HABIT_MIN_NIGHTS = 4;

function overnightHabit(date: string): boolean {
  const from = addDaysISO(date, -OVERNIGHT_HABIT_WINDOW_DAYS);
  const to = addDaysISO(date, -1);
  if (!from || !to) return false;
  let nights = 0;
  for (const night of overnightNights(from, to).values()) {
    if (night.hrv_ms != null || night.resting_hr != null) nights++;
  }
  return nights >= OVERNIGHT_HABIT_MIN_NIGHTS;
}

// Did `morning` speak at all — a placeable readiness, or a night of HRV / resting HR
// dated it?
function morningSpoke(morning: string): boolean {
  const night = overnightNights(morning, morning).get(morning);
  return morningReadiness(morning) != null || (!!night && (night.hrv_ms != null || night.resting_hr != null));
}

function nightHasOvernightReading(morning: string): boolean {
  const night = overnightNights(morning, morning).get(morning);
  return !!night && (night.hrv_ms != null || night.resting_hr != null);
}

// The 48-hour arm (see above). Null when the second morning does not brake at onset,
// or the morning between can claim it.
function delayedPhysiologyBrake(date: string): HarmEvidence | null {
  const between = addDaysISO(date, 1);
  const second = addDaysISO(date, 2);
  if (!between || !second) return null;
  const overnight = overnightPhysiology(second);
  const charged = (arm: OvernightArm | null): boolean => !!arm && arm.brake && arm.onset;
  const onset = charged(overnight.hrv) ? overnight.hrv : charged(overnight.rhr) ? overnight.rhr : null;
  if (!onset) return null;
  const betweenMeasured = nightHasOvernightReading(between);
  if (betweenMeasured && workLoggedOn(between)) return null;
  return { date, kind: "physiology_brake", detail: `${onset.detail} (second morning after)` };
}

export function harmVerdictOnDay(date: string, opts: HarmEvidenceOptions = {}): HarmVerdict {
  const running = opts.domain === "running";
  return requestMemo(
    `harm_verdict:${date}:${running ? "running" : ""}`,
    () => harmVerdictOnDayRead(date, opts),
    copyDeep
  );
}

function harmVerdictOnDayRead(date: string, opts: HarmEvidenceOptions): HarmVerdict {
  const base = harmEvidenceOnDay(date, opts);
  if (base) {
    const bodyAnswer = base.kind === "physiology_brake" || base.kind === "readiness_rest_grade";
    return { date, status: "harm", evidence: base, window: bodyAnswer ? "24h" : "same_day" };
  }
  try {
    const delayed = delayedPhysiologyBrake(date);
    if (delayed) return { date, status: "harm", evidence: delayed, window: "48h" };
  } catch {
    /* a failed read finds no harm — and then cannot vouch either (below) */
  }
  const first = addDaysISO(date, 1);
  const second = addDaysISO(date, 2);
  let habit = false;
  try {
    habit = overnightHabit(date);
  } catch {
    habit = false;
  }
  // No wearing habit: there was no answer to miss, and absence is the old "no harm".
  if (!habit) return { date, status: "clean", evidence: null, window: null };
  for (const morning of [first, second]) {
    if (!morning) continue;
    let spoke = false;
    try {
      spoke = morningSpoke(morning);
    } catch {
      spoke = false;
    }
    if (!spoke) continue;
    // The first morning that spoke decides: clean only on nextMorningClean's bar (no
    // rest-grade reading, no overnight arm braking, onset or carried over).
    const day = addDaysISO(morning, -1);
    let clean = false;
    try {
      clean = !!day && nextMorningClean(day);
    } catch {
      clean = false;
    }
    return clean
      ? { date, status: "clean", evidence: null, window: morning === first ? "24h" : "48h" }
      : { date, status: "unknown", evidence: null, window: null, unknown_reason: "carried_dip" };
  }
  return { date, status: "unknown", evidence: null, window: null, unknown_reason: "no_overnight_reading" };
}

// The boolean form, kept as the name the ladders use (restOverrideSoftening,
// easyOverrideSoftening, trainsAnywayWithoutHarm). It now asks for a POSITIVELY fine
// day (harmVerdictOnDay: `clean`) — an unmeasured day can no longer ease a quiet read.
export function trainedWithoutHarm(date: string): boolean {
  return harmVerdictOnDay(date).status === "clean";
}

// Which mornings this signal is allowed to reason about at all. Two kinds, and the
// second is what makes the softening a standing adaptation rather than a ten-day
// oscillation:
//
//   • a REST morning — the read the athlete has been overruling; and
//   • a SOFTENED EASY morning — a rest this very signal already eased.
//
// Counting only the first was self-extinguishing. Once active, no new rest mornings
// could accrue (the read had stopped saying rest), the qualifying days aged out of
// the ten-day window, and the read relapsed to rest — a periodic cycle straight back
// to the defect the softening exists to fix. A softened easy morning the athlete
// trains through without harm is the SAME evidence, restated under the new read: the
// quiet day is still not what their body is asking for.
//
// A plain, unsoftened easy morning is neither evidence nor a reset. It was never a
// rest the read had to argue for, so training through it says nothing about whether
// the athlete disagrees with the quiet reads, and taking it easy says nothing either.
// (An easy morning the LONG loop eased from rest — `learned_opened` on an easy read —
// is the same fact as a softened one and is counted the same way, here and below.)
function softeningRelevant(day: ReadAdherenceDay): boolean {
  if (day.own_dose === true) return false;
  return day.read === "rest" || (day.read === "easy" && (day.softened || day.learned_opened === true));
}

// The bounded softening signal for `asOf`, read off a model the caller already
// holds. Pure with respect to the model plus the sessions table; safe to call with
// null (a caller whose model read failed gets "no softening", never an exception).
export function restOverrideSoftening(model: ReadAdherenceModel | null, asOf: string): RestOverrideSoftening {
  if (!model || !Array.isArray(model.recent)) return NO_SOFTENING;
  const lastClosed = addDaysISO(asOf, -1);
  const from = addDaysISO(asOf, -OUTCOME_SOFTENING_WINDOW_DAYS);
  if (!lastClosed || !from) return NO_SOFTENING;
  const quietMornings = model.recent
    .filter((day) => day.date >= from && day.date <= lastClosed && softeningRelevant(day))
    .sort((a, b) => a.date.localeCompare(b.date));
  // Honoring EITHER kind resets. A softened easy day they simply took is the athlete
  // agreeing that a quiet day was right, which is the same answer as resting on a
  // rest read and starts the count over the same way.
  const lastHonoredRest = quietMornings.filter((day) => !day.trained).at(-1)?.date ?? null;
  const overriddenAndFine = quietMornings
    .filter((day) => day.trained && (lastHonoredRest == null || day.date > lastHonoredRest))
    .map((day) => day.date)
    .filter(trainedWithoutHarm);
  return {
    active: overriddenAndFine.length >= OUTCOME_SOFTENING_MIN_DIVERGENCES,
    window_days: OUTCOME_SOFTENING_WINDOW_DAYS,
    overridden_and_fine: overriddenAndFine,
    last_honored_rest: lastHonoredRest,
  };
}

// ---------- the same question, one rung up ----------
//
// The rule above closes the loop on the REST read. This one closes it on the EASY
// read, and it exists because closing only half of it left a new floor in place of the
// old one: an athlete whose easy mornings kept turning into real sessions, week after
// week, was still handed an easy morning, and the disagreement was
// recorded and never read back — the exact defect the rest rule was written to fix,
// displaced by one rung (owner ruling, 2026-08-17).
//
// The evidence bar is deliberately IDENTICAL, constant for constant: the same ten-day
// window, the same three divergences, the same "nothing in the session feedback says it
// cost them" test, the same reset on the first morning they agree with the read. Two
// rules that answer the same question about neighbouring reads must not be able to
// disagree about what counts as evidence.
//
// It can only ever make a read one step LOUDER — easy → train, never past it — and
// every clinical path, and the reduced week, are excluded by the caller before this is
// consulted at all, exactly as they are for the rest ladder.

export interface EasyOverrideSoftening {
  active: boolean;
  window_days: number;
  // The easy mornings inside the window the athlete took ABOVE easy with nothing saying
  // it cost them — the same four-faced test the rest ladder uses
  // (harmEvidenceOnDay). Newest last.
  overridden_and_fine: string[];
  // The most recent morning they actually kept at or under easy when a quiet-ish read
  // asked them to. Everything on or before it is discarded — agreeing with the read
  // starts the count over.
  last_honored_easy: string | null;
}

export interface EasyOutcomeFeedbackSignal extends EasyOverrideSoftening {
  applied: boolean;
  // The athlete said something about THIS morning — a run-down or sore check-in, a
  // symptom they reported today — and that newer word held the softening shut. Written
  // only when the pattern would otherwise have opened the day, so it reads as "what
  // stopped this", never as a standing note about the check-in.
  held_by_statement?: FreshStatementField;
}

// Which same-day statement held a softening. Their own words, by kind — the four
// shapes the athlete can put on record about the morning being read.
export type FreshStatementField = "felt_energy" | "felt_soreness" | "sleep_feel" | "symptom_report";

const NO_EASY_SOFTENING: EasyOverrideSoftening = Object.freeze({
  active: false,
  window_days: OUTCOME_SOFTENING_WINDOW_DAYS,
  overridden_and_fine: [],
  last_honored_easy: null,
});

// Which mornings THIS signal may reason about. The mirror of softeningRelevant, and
// the same two kinds for the same reason:
//
//   • an ORDINARY easy morning — the read the athlete has been outrunning; and
//   • a morning this rule itself opened to train, which is the same evidence restated
//     under the new read and is what keeps it from self-extinguishing (once active, no
//     new easy mornings can accrue, so without this the window empties in ten days and
//     the read relapses on a cycle).
//
// A SOFTENED easy morning — a rest the rest-ladder already eased — is deliberately
// neither. It belongs to that ladder's evidence, and counting it here would compose the
// two into a single rest → train step that neither rule is allowed to take.
function easySofteningRelevant(day: ReadAdherenceDay): boolean {
  // The stated week's own dose executed as planned is evidence for neither direction.
  if (day.own_dose === true) return false;
  return (
    (day.read === "easy" && !day.softened && day.learned_opened !== true) ||
    (day.read === "train" && day.easy_softened)
  );
}

// Did the day go ABOVE easy? The same test readAdherenceOutcome holds an easy read to
// (`above_easy`), re-derived from the load the model already carries rather than
// re-queried — so "diverged from the easy read" and "counts as evidence here" cannot
// come apart. `trained` alone is deliberately not enough: a twenty-minute mobility
// flush satisfies "trained" and is exactly what an easy read asks for.
function wentAboveEasy(day: ReadAdherenceDay): boolean {
  if (typeof day.passed_easy === "boolean") return day.passed_easy;
  return day.load === "hard" || day.load === "moderate";
}

// The bounded signal for `asOf`, read off a model the caller already holds. Pure with
// respect to the model plus the sessions table; safe to call with null.
export function easyOverrideSoftening(model: ReadAdherenceModel | null, asOf: string): EasyOverrideSoftening {
  if (!model || !Array.isArray(model.recent)) return NO_EASY_SOFTENING;
  const lastClosed = addDaysISO(asOf, -1);
  const from = addDaysISO(asOf, -OUTCOME_SOFTENING_WINDOW_DAYS);
  if (!lastClosed || !from) return NO_EASY_SOFTENING;
  const easyMornings = model.recent
    .filter((day) => day.date >= from && day.date <= lastClosed && easySofteningRelevant(day))
    .sort((a, b) => a.date.localeCompare(b.date));
  const lastHonoredEasy = easyMornings.filter((day) => !wentAboveEasy(day)).at(-1)?.date ?? null;
  const overriddenAndFine = easyMornings
    .filter((day) => wentAboveEasy(day) && (lastHonoredEasy == null || day.date > lastHonoredEasy))
    .map((day) => day.date)
    .filter(trainedWithoutHarm);
  return {
    active: overriddenAndFine.length >= OUTCOME_SOFTENING_MIN_DIVERGENCES,
    window_days: OUTCOME_SOFTENING_WINDOW_DAYS,
    overridden_and_fine: overriddenAndFine,
    last_honored_easy: lastHonoredEasy,
  };
}

// ---------- the LONG learning: "you train anyway, and it costs you nothing" ----------
//
// The two ladders above each move a read ONE rung on ten days of evidence. They are the
// short loop. This is the long one (owner ruling, 2026-09-22): over six weeks the
// athlete trained through 17 of 22 rest reads and 31 of 38 easy reads, and the learning
// that said so was prose only — "never what it's allowed to say". Which reads are
// non-floor is the caller's question (day-read.ts keeps every health, safety,
// rest-grade, injury and acute-gate floor out of it); this only answers how much the
// evidence weighs.
//
// ---- a WEIGHT, not a cliff (2026-09-23) ----
// It shipped as one conjunction — two thirds trained through AND three in four clean
// AND the newest clean — and could miss by a single day (14 × 4 = 56 < 57): nineteen
// overrides, fourteen of them at no cost, counted exactly as much as none. So the evidence is now a continuous weight:
//
//     weight = (trained through ÷ (quiet mornings + PRIOR)) × (clean ÷ (trained through + PRIOR))
//
// every morning weighted by recency (half-life LEARNED_TRAIN_HALF_LIFE_DAYS, so last
// week's cost counts about twice what a month-old one does — which is what the old
// "newest clean" clause was reaching for, without the cliff). PRIOR is a pair of
// imagined mornings the athlete honored, so a thin record is pulled toward zero rather
// than read at face value. More harm-free overrides → a heavier weight → a quieter read
// moves further (learnedQuietStep). Below the small-sample floor — fewer than
// LEARNED_TRAIN_MIN_MORNINGS quiet mornings, or fewer than LEARNED_TRAIN_MIN_CLEAN
// clean overrides — the weight is zero: two overrides can never move anything.
export const LEARNED_TRAIN_WINDOW_DAYS = 42;
export const LEARNED_TRAIN_MIN_MORNINGS = 10;
// The short ladders' own "three is a pattern" bar, so neither loop can be moved by less.
export const LEARNED_TRAIN_MIN_CLEAN = OUTCOME_SOFTENING_MIN_DIVERGENCES;
export const LEARNED_TRAIN_HALF_LIFE_DAYS = 21;
const LEARNED_TRAIN_PRIOR = 2;
// How far a quiet read moves at a given weight. An easy read needs less evidence to
// open than a rest read, and a rest read eases one rung (to easy) before it opens.
// The rest → train bar sits inside the band the old conjunction's own floor spanned
// once the prior is applied (⅔ trained through × ¾ clean reads 0.39–0.5 here,
// depending on how many mornings carried it), so a record that used to open a rest
// still does, and a record just short of it now moves one rung instead of none.
export const LEARNED_EASE_REST_WEIGHT = 0.25;
export const LEARNED_OPEN_EASY_WEIGHT = 0.35;
export const LEARNED_OPEN_REST_WEIGHT = 0.45;

export interface TrainAnywayLearning {
  // The weight can open at least an easy read to train (weight ≥ LEARNED_OPEN_EASY_WEIGHT).
  mature: boolean;
  // 0..1, two decimals. MACHINE register: a measure of the evidence about the READS,
  // never a grade of the athlete, and never rendered as a number to them.
  weight: number;
  window_days: number;
  quiet_mornings: number;
  trained_through: number;
  trained_without_harm: string[];
}

const NO_TRAIN_ANYWAY: TrainAnywayLearning = Object.freeze({
  mature: false,
  weight: 0,
  window_days: LEARNED_TRAIN_WINDOW_DAYS,
  quiet_mornings: 0,
  trained_through: 0,
  trained_without_harm: [],
});

// Which read the learning moves a quiet read to at `weight`, or null for "stays". One
// function so the caller and the tests cannot disagree about the rungs.
export function learnedQuietStep(kind: unknown, weight: number): "train" | "easy" | null {
  if (!Number.isFinite(weight)) return null;
  if (kind === "easy") return weight >= LEARNED_OPEN_EASY_WEIGHT ? "train" : null;
  if (kind === "rest")
    return weight >= LEARNED_OPEN_REST_WEIGHT ? "train" : weight >= LEARNED_EASE_REST_WEIGHT ? "easy" : null;
  return null;
}

// A quiet morning for this learning: a rest or easy read — or a train read THIS loop
// opened. Counting only the first two was self-extinguishing: once the learning opens
// days, they stop reading quiet, the window empties and the read relapses on a cycle —
// the defect the short ladders' `softened` flags were written to fix.
function learnedQuietMorning(day: ReadAdherenceDay): boolean {
  if (day.own_dose === true) return false;
  return day.read === "rest" || day.read === "easy" || (day.read === "train" && day.learned_opened === true);
}

// Diverged from the quiet read by the SAME test each ladder holds its own read to: a
// rest read is diverged by any training, an easy read (or one this loop opened) only
// by going above easy.
function divergedFromQuietRead(day: ReadAdherenceDay): boolean {
  return day.read === "rest" ? day.trained : wentAboveEasy(day);
}

export function trainsAnywayWithoutHarm(model: ReadAdherenceModel | null, asOf: string): TrainAnywayLearning {
  if (!model || !Array.isArray(model.recent)) return NO_TRAIN_ANYWAY;
  const lastClosed = addDaysISO(asOf, -1);
  const from = addDaysISO(asOf, -LEARNED_TRAIN_WINDOW_DAYS);
  if (!lastClosed || !from) return NO_TRAIN_ANYWAY;
  const quiet = model.recent
    .filter((day) => day.date >= from && day.date <= lastClosed && learnedQuietMorning(day))
    .sort((a, b) => a.date.localeCompare(b.date));
  const diverged = quiet.filter(divergedFromQuietRead).map((day) => day.date);
  // Each trained-through morning's answer, once (harmVerdictOnDay is memoized per
  // request too). An UNKNOWN day — nothing after it spoke — is neither clean nor a
  // cost: it leaves the second factor's denominator rather than counting against the
  // read or for it (2026-10-16).
  const verdicts = new Map(diverged.map((date) => [date, harmVerdictOnDay(date).status] as const));
  const clean = diverged.filter((date) => verdicts.get(date) === "clean");
  const answered = diverged.filter((date) => verdicts.get(date) !== "unknown");
  const recency = (date: string): number => {
    const age = daysBetweenISO(asOf, date);
    return age == null ? 0 : 0.5 ** (Math.max(0, age) / LEARNED_TRAIN_HALF_LIFE_DAYS);
  };
  const mass = (dates: string[]): number => dates.reduce((sum, date) => sum + recency(date), 0);
  const floorMet = quiet.length >= LEARNED_TRAIN_MIN_MORNINGS && clean.length >= LEARNED_TRAIN_MIN_CLEAN;
  const quietMass = mass(quiet.map((day) => day.date));
  const divergedMass = mass(diverged);
  const raw = floorMet
    ? (divergedMass / (quietMass + LEARNED_TRAIN_PRIOR)) * (mass(clean) / (mass(answered) + LEARNED_TRAIN_PRIOR))
    : 0;
  const weight = Math.round(Math.max(0, Math.min(1, raw)) * 100) / 100;
  return {
    mature: weight >= LEARNED_OPEN_EASY_WEIGHT,
    weight,
    window_days: LEARNED_TRAIN_WINDOW_DAYS,
    quiet_mornings: quiet.length,
    trained_through: diverged.length,
    trained_without_harm: clean,
  };
}

// ---------- the stated week's own tolerance (2026-10-16) ----------
//
// The calendar keeps a stated key run or lifting day as training and turns a soft brake
// into the DOSE (day-read.ts, THE CALENDAR OWNS WHAT THE DAY IS FOR). Whether that is
// the right call for THIS athlete is an outcome question, and the answer moves the rule
// in both directions — bounded, decaying, and never near a floor:
//
//   • every dosed morning the athlete trained on is asked harmVerdictOnDay (24 AND 48
//     hours): `clean` widens, `harm` tightens — a cost counting TWICE what a clean day
//     does, because a wrong quiet read is cheaper than a wrong loud one — and `unknown`
//     counts for neither;
//   • each morning weighs by recency (half-life CALENDAR_DOSE_HALF_LIFE_DAYS) inside
//     CALENDAR_DOSE_WINDOW_DAYS, with a PRIOR of imagined neutral mornings, so a thin
//     record sits at neutral and an old cost fades out on its own;
//   • three levels only. TIGHT (two or more costly mornings and the weight at or under
//     CALENDAR_DOSE_TIGHT_WEIGHT): the calendar stops dosing and the quiet read returns.
//     WIDE (CALENDAR_DOSE_WIDE_MIN_CLEAN clean mornings, no cost, weight at or over
//     CALENDAR_DOSE_WIDE_WEIGHT): the calendar may also dose a stacked-days rest that
//     only soft signals corroborate. NEUTRAL otherwise — the default, and where a new
//     athlete starts.
// The floors never reach this: day-read checks every one of them before the tolerance
// is consulted, and no level can open a day a floor holds. MACHINE register — never
// rendered to the athlete as a number.
export const CALENDAR_DOSE_WINDOW_DAYS = 42;
export const CALENDAR_DOSE_HALF_LIFE_DAYS = 21;
const CALENDAR_DOSE_PRIOR = 2;
export const CALENDAR_DOSE_TIGHT_WEIGHT = -0.25;
export const CALENDAR_DOSE_WIDE_WEIGHT = 0.5;
export const CALENDAR_DOSE_WIDE_MIN_CLEAN = 4;

export type CalendarDoseLevel = "tight" | "neutral" | "wide";

export interface CalendarDoseTolerance {
  level: CalendarDoseLevel;
  // -1..1, two decimals. Machine register only.
  weight: number;
  window_days: number;
  dosed_mornings: number;
  clean: string[];
  costly: string[];
  unknown: string[];
}

const NEUTRAL_CALENDAR_TOLERANCE: CalendarDoseTolerance = Object.freeze({
  level: "neutral",
  weight: 0,
  window_days: CALENDAR_DOSE_WINDOW_DAYS,
  dosed_mornings: 0,
  clean: [],
  costly: [],
  unknown: [],
}) as CalendarDoseTolerance;

export function calendarDoseTolerance(model: ReadAdherenceModel | null, asOf: string): CalendarDoseTolerance {
  if (!model || !Array.isArray(model.recent)) return NEUTRAL_CALENDAR_TOLERANCE;
  const lastClosed = addDaysISO(asOf, -1);
  const from = addDaysISO(asOf, -CALENDAR_DOSE_WINDOW_DAYS);
  if (!lastClosed || !from) return NEUTRAL_CALENDAR_TOLERANCE;
  const dosed = model.recent.filter((day) => day.date >= from && day.date <= lastClosed && day.calendar_dosed === true);
  const clean: string[] = [];
  const costly: string[] = [];
  const unknown: string[] = [];
  for (const day of dosed) {
    if (!day.trained) continue;
    let status: HarmStatus = "unknown";
    try {
      status = harmVerdictOnDay(day.date).status;
    } catch {
      status = "unknown";
    }
    if (status === "clean") clean.push(day.date);
    else if (status === "harm") costly.push(day.date);
    else unknown.push(day.date);
  }
  const recency = (date: string): number => {
    const age = daysBetweenISO(asOf, date);
    return age == null ? 0 : 0.5 ** (Math.max(0, age) / CALENDAR_DOSE_HALF_LIFE_DAYS);
  };
  const mass = (dates: string[]) => dates.reduce((sum, date) => sum + recency(date), 0);
  const cleanMass = mass(clean);
  const costMass = mass(costly);
  const raw = (cleanMass - 2 * costMass) / (cleanMass + costMass + CALENDAR_DOSE_PRIOR);
  const weight = Math.round(Math.max(-1, Math.min(1, raw)) * 100) / 100;
  const level: CalendarDoseLevel =
    costly.length >= 2 && weight <= CALENDAR_DOSE_TIGHT_WEIGHT
      ? "tight"
      : !costly.length && clean.length >= CALENDAR_DOSE_WIDE_MIN_CLEAN && weight >= CALENDAR_DOSE_WIDE_WEIGHT
        ? "wide"
        : "neutral";
  return {
    level,
    weight,
    window_days: CALENDAR_DOSE_WINDOW_DAYS,
    dosed_mornings: dosed.length,
    clean,
    costly,
    unknown,
  };
}
