import crypto from "node:crypto";
import { plannedEveOn } from "./hard-days.js";
import { truncateAtWord } from "../brain/contract-utils.js";
import { db } from "../db.js";
import { getCheckinByDate, getRecoverySummary, latestSleep } from "./coach.js";
import { cardioPlanIdentity } from "./cardio-plan-identity.js";
import { dayPlanningSignalState, dayRead, goalRaceOn, supportiveCapacityBacksDay } from "./day-read.js";
import {
  type EquipmentCapability,
  equipmentWords,
  parseEquipmentCapability,
} from "./equipment-capability.js";
import { climbsByRung, LADDER_PATTERNS, type LadderPattern, rungOf } from "./bodyweight-ladder.js";
import { currentRung } from "./bodyweight-progress.js";
import { steadyRungsOnly } from "./steadiness.js";
import { equipmentOn } from "./equipment.js";
import { dayEquipment, equipmentBar, fitOrSubstitute, STAND_IN_REASONS, type StandIn } from "./equipment-fit.js";
import { withMorningReadiness } from "./brain/read-adherence.js";
import { pushStanceHarmFree } from "./push-stance-open.js";
import { canonicalGroup, classifyMuscleGroup, resolveExerciseName } from "./exercise-canon.js";
import { findExercise } from "./exercises.js";
import { flexibleTrainingAgenda } from "./flexible-training-agenda.js";
import { illnessAmong } from "./context-effect.js";
import { getInjuryImpacts, listContextEvents } from "./health.js";
import {
  type AcuteGateReading,
  RUN_PRIME_GROUPS,
  acuteGates,
  recentEnduranceImpacts,
  sameDayEnduranceOutings,
} from "./hybrid-load.js";
import { getPlanDay } from "./plan.js";
import { type SameDayAthleteRequest, sameDayAthleteRequest } from "./plan-adaptations.js";
import { type StatedRhythm, statedRhythmRead } from "./stated-rhythm.js";
import {
  HEAVY_LOWER_GROUPS,
  planDayFocus,
  selectAdaptivePlanDay,
  selectedPlanDayForDate,
  thisWeekPlanDayMap,
  trainAnywayPlanDay,
  weeklyLowerExposure,
} from "./plan-selection.js";
import { sessionWhyRotation } from "./session-why.js";
import { getProgramState } from "./program-state.js";
import { exposureEasing, SPEAKING_LOOKBACK } from "./lift-comparability.js";
import { muscleGroupsForPainArea, painAreaLoadsExercise } from "./pain-relevance.js";
import { planDayProgression, recentAutoregulation, workingWeightUnderPrescription } from "./progression.js";
import { personalResponseModifierFor } from "./reaction-model.js";
import { adaptBasePlanDayForRecovery, recoveryCycleAt } from "./recovery-cycles.js";
import { pickDayVariant } from "./brain/day-read-rules.js";
import {
  PUSH_STANCE_CONSEC_CEILING,
  PUSH_STANCE_REACH_HOSTS,
  trainingDriveState,
} from "./training-drive.js";
import { readsRestGradeReadiness } from "./readiness-bands.js";
import { LAST_NIGHT_MAX_AGE_DAYS, isLastNight, isReadDayReadiness } from "./sensor-freshness.js";
import { sessionLogContradictsLowRating } from "./session-dose-log.js";
import { weekWins } from "./sessions.js";
import { addDaysISO, localDateISO } from "./shared.js";
import { planSlotStamps, sinceClause, slotAuthorship } from "./prescription-authorship.js";
import { MORNING_DOSE_POLICY } from "./morning-dose.js";
import {
  freshDecidingBrakeFields,
  hasFreshBrake,
  hasFreshDecidingBrake,
  type SignalConfidence,
  type SignalDimensionState,
} from "./signal-state.js";
import {
  getTrainingIntent,
  type EnduranceRole,
  type TrainingPriority,
} from "./training-intent.js";
import { listTrainingSymptoms } from "./training-symptoms.js";
import { volumeToleranceRead } from "./volume-tolerance.js";
import { hardCardioDayIntense, longestRunNovelty } from "./training-read.js";
import { stableJson, finite } from "../lib/numbers.js";
import { PLAN_ITEM_EFFECT_TIER, planItemEffectTier } from "../domain/training/plan-item-order.js";
import {
  type DailyDecisionDose,
  type WeeklyDoseDecision,
  type WeeklyDoseSnapshot,
  weeklyDoseDecision,
  weeklyDoseSnapshot,
} from "./weekly-dose-ledger.js";
import {
  type DailyDecisionStress,
  type StressBudgetDecision,
  type StressBudgetSnapshot,
  stressBudgetDecision,
  stressBudgetSnapshot,
  stressBudgetSuspendsWeeklyLower,
  WEEKLY_HEAVY_ANCHOR_KEPT,
} from "./stress-budget.js";
import type { Prescription } from "./progression.js";

// The deterministic daily-decision envelope (Stage 2 of the adaptive daily
// training plan). This is the
// explainable, reproducible default the athlete sees BEFORE any agent is
// involved: a bounded snapshot of the day's signals in, a versioned decision
// envelope out. The same snapshot always yields the same envelope and
// `input_fingerprint`. It never fabricates certainty — missing signals degrade
// to the existing adaptive plan selection rather than failing.
//
// Design note: the train/easy/rest KIND is delegated to the already-tested
// deterministic `dayRead()` (which folds recovery, soreness, consecutive
// training days, illness/travel and endurance volume into that read) rather
// than re-derived here — duplicating that logic would risk it drifting out of
// sync with the Brief. Stage 2 layers the movement/muscle/caps ENVELOPE and the
// reason-coded rationale on top of that kind. See the wave report for this
// intentional deviation from the doc's "re-derive precedence 3" wording.
//
// Soft training-intent bias (v5): ordered priorities and endurance_role shape
// soft preferences and rationale only — never gates, scores, or KIND. Athlete
// override / train_anyway / dayRead kind still win.
//
// Reach (v6): the envelope's UP direction, carried BESIDE the five-value safety
// ladder (`caps.intensity` stays easy/deload/hold/normal). A backed train day
// under `training_drive = "push"` with no fresh brake and unsaturated main lifts
// may reach inside the session; `hold_aggression` keeps the reach flag and trims
// only the challenge item.
//
// Caps (v7): train-anyway duration comes from the plan day's own estimate (capped
// at 40 only when a brake is present); soreness routes instead of softening only
// on an actually-open day; `recovery.readiness` stays raw and the capacity
// deferral happens at read time; reach can also be backed by the same supportive-
// capacity path dayRead uses for the drive rule. Snapshot gained recovery_capacity
// corroboration fields, so identity moves.
//
// Volume (v8, owner ruling 2026-11-12): on a train read the plan's authored sets are the
// default. `caps.volume` reduces only for a named, current reason (see `softenVolume`); a
// standing preference (longevity's calmer double-day dose) no longer trims sets, and a
// precautionary trim (the learned plan-complexity ease) stands down when the athlete's own
// log carried the planned sets at a held-or-rising load (`volume_tolerance`). Ordinary
// days decide differently with no snapshot change, so the version moves.
//
// The key-run eve (v9, 2026-11-25): the stress decision gained `scope:"standing"` with
// `trim_exercises` (an eve with no race build trims named lower ACCESSORIES by one set,
// item-scoped, compounds passed over) and the weekly heavy lower anchor `guard` /
// `guard_groups`. The snapshot is unchanged, so a v8 envelope stored earlier for the same
// inputs would carry the same fingerprint: `recordDailySessionDecision` is idempotent by
// fingerprint and would never store the new decision beside it, and every reader of the
// stored envelope (`getLatestDailySessionDecision`: the plan day's leg-trim focus, the
// training-drive read) would keep the old decision's stress for the rest of that day. The
// version moves so the fingerprint does.

export const DAILY_DECISION_POLICY_VERSION = "daily_decision_v9";

export const DAILY_DECISION_REASONS = [
  "injury_exclusion",
  "injury_recheck",
  "joint_pain_reduce",
  "equipment_limited",
  "low_recovery_rest",
  "low_recovery_easy",
  "high_soreness",
  "recent_underperformance",
  "repeated_underperformance",
  "illness_window",
  "travel_window",
  "consecutive_training_days",
  "endurance_lower_conflict",
  "muscle_saturated",
  "muscle_due",
  "progression_overload",
  "progression_hold",
  "progression_deload",
  "progression_vary",
  "progression_introduce",
  "time_constrained",
  "athlete_override",
  "template_rotation",
  "training_intent",
  "personal_response_ease",
  "backed_day_reach",
  "reach_trimmed_by_fueling",
  "reach_no_room",
  // Yesterday's endurance still owns today's legs, so the quiet day this envelope
  // describes may not be another run (owner ruling, 2026-08-28).
  "run_held_by_endurance_residual",
  // A completed log outranks a soft brake when the athlete chooses to train through
  // a quiet morning: the session gets its own clock back (owner ruling, 2026-09-02).
  "log_backs_open_day",
  // Consecutive days that ARE the athlete's stated week, with nothing in the last three
  // days saying the work cost them and no deciding brake: the stack is a caveat, never
  // an intensity cap of its own.
  "stated_rhythm_clean",
  // A morning run on a lifting weekday: the endurance is in, the lifting is still due.
  "lift_still_due_after_endurance",
  // This morning's run graded hard or was a new longest, and the lift is still to come:
  // the lift's load holds whatever licenses the stack — today's run is not yet evidence
  // either way (review, 2026-10-06).
  "morning_run_holds_load",
  // The same hold for any other sport: today's ride (paddle, ski, …) read as ONE outing
  // was a long or hard one, and the lift is still to come.
  "endurance_outing_holds_load",
  // No genuinely loaded lower session has landed yet this week, and today is the week's
  // next lower day: its leg work keeps its sets and its logged load (owner ruling,
  // 2026-09-23 — "heavy lower once a week").
  "weekly_lower_exposure",
  // A stated run weekday that is not a lifting weekday: the run is the day's work and it
  // lives on the Endurance plan, so the card carries no lifting (plan days hold strength
  // only). Never a brake — the athlete's own week.
  "stated_run_day",
  // The week would end a muscle group short of its floor, so one of today's items takes
  // one extra working set toward it (weekly-dose-ledger.ts / composition-dose.ts).
  "weekly_dose_fill",
  // Tomorrow's placed run is a key one (quality or long) inside a race build: today's
  // lower ACCESSORY work is lighter. Never on a day the weekly lower guarantee holds
  // (stress-budget.ts).
  "key_run_eve",
  // Tomorrow is a hard cross-training day (a long ride, a ski day) and the week could not
  // move the leg day off its eve: the same small trim as the key run's (stress-budget.ts).
  "cross_training_eve",
  // The race build's taper week: the legs keep their lifts at a lighter dose.
  "race_taper_legs",
  // Race week: the heavy leg work sits out; calves and core stay light.
  "race_week_legs",
  // The days after a dated race (race-recovery.ts): every group on the card lighter —
  // fewer sets, an eased load, a hold rather than a step, no reach. Legs stay on.
  "post_race_recovery",
  // The athlete's DATED push stance is in force and widened today (training-drive.ts):
  // a preference hold lifted, a second reach host, a recovering main lift no longer
  // parking the reach. Never fires over a deciding brake or a harmed recent day.
  "push_stance",
  // Train-anyway on a day the athlete themselves asked for today's session in their own
  // words (a today-scoped plan adaptation from an explicit request): the work they set
  // keeps its sets and timed targets; the load still holds (request.same_day_request).
  "athlete_same_day_request",
  // The day read kept a training day through a single low morning, or lifted a
  // readiness-only caution on the athlete's own good check-in (morning-dose.ts): the load
  // holds, and the regions yesterday's work loaded go lighter.
  "held_morning_dose",
  // A precautionary volume trim (soft, non-floor) the athlete's own log answered: recent
  // sessions carried every planned set at a held-or-rising load, so the plan's sets stand
  // (volume-tolerance.ts). Never adds work.
  "log_backs_full_sets",
  // The day read is the athlete's goal race (day-read.ts `goal_race_day`): the race is the
  // day's work, so there is no lifting card and the lifting caps shut (race-strength.ts:
  // race week's heavy leg work sits out, and race day itself carries no lift).
  "goal_race_day",
  // The key-run eve's WEEKLY HEAVY LOWER ANCHOR guard (stress-budget.ts
  // WEEKLY_HEAVY_ANCHOR_KEPT): today is the week's last heavy lower exposure, so the
  // groups holding its squat/hinge work kept every set while the eve trimmed the rest.
  "weekly_heavy_anchor_kept",
] as const;

// The run day's headline line on the envelope. Rotates like every repeating
// athlete-facing sentence — the same weekday lands here every week.
const STATED_RUN_DAY_RATIONALE: readonly string[] = [
  "Today is one of your run days — no lifting on it; the run is on your Endurance plan.",
  "A run day in your week, so there's nothing to lift today.",
  "Your week puts a run here and no lift.",
  "Today belongs to your run; the lifting picks back up on your next lift day.",
];
// Race day's headline line: the race is the day's work, never a lifting card.
const RACE_DAY_RATIONALE: readonly string[] = [
  "Today is your race — no lifting on it; the race is the day's work.",
  "Race day, so there's nothing to lift today.",
  "The race is today's whole job; the lifting picks back up once you've recovered.",
];

export type DailyDecisionReason = (typeof DAILY_DECISION_REASONS)[number];

export type DailyDecisionKind = "train" | "easy" | "rest";

export interface DailyDecisionSnapshot {
  date: string;
  request: {
    override: string | null;
    train_anyway: boolean;
    equipment: string | null;
    minutes: number | null;
    goal: string | null;
    // The session the athlete ASKED for today (plan-adaptations.ts sameDayAthleteRequest),
    // stamped only on a train-anyway request whose plan day carries one. Omit-when-idle,
    // so every other snapshot hashes exactly as before; present, it is in the fingerprint.
    same_day_request?: SameDayAthleteRequest;
  };
  // What they have to train with on this date, when that rules something out and the day's
  // own request says nothing about it, with the rung they are on per bodyweight ladder.
  // Omit-when-idle: absent for a gym and for nobody-said, so those hash as before.
  on_hand?: DayOnHand;
  // Beside anything that rules equipment out: is this person kept to steady bodyweight rungs
  // (steadiness.ts)? Omit-when-idle, like on_hand.
  steady_rungs?: boolean;
  plan: {
    day_number: number | null;
    focus: string | null;
    plan_day_id: number | null;
    // 'rest' / 'run' when the CALENDAR puts no lifting here: a weekday the athlete
    // neither lifts nor runs, or a stated run weekday that is not a lifting weekday
    // (plan days hold strength only — no plan row stands for either). Carried on the
    // snapshot so the envelope can say WHY today carries no session — "your week has a
    // rest day here" is a different sentence from "your readiness is low", and the
    // composition has to be able to tell them apart.
    day_type: "training" | "rest" | "run";
    source: string | null;
    reason: string | null;
    due: string[];
    over: string[];
  };
  day_read: {
    kind: "train" | "easy" | "rest" | "done" | null;
    focus: string | null;
    est_minutes: number | null;
    consecutive_training_days: number | null;
    recovery_week: boolean;
    trained_today: boolean;
    // Omit-when-idle: the read kept the day at a held dose through a single low morning
    // (`morning`), or lifted a readiness-only caution on a good check-in (`checkin`).
    held_dose?: "morning" | "checkin";
    // Omit-when-idle: the read is the athlete's goal race (`goal_race_day`).
    race_day?: true;
  };
  recovery: {
    has_data: boolean;
    readiness: "low" | "moderate" | "high" | null;
    hrv_drift: "down" | "flat" | "up" | null;
    rhr_drift: "down" | "flat" | "up" | null;
    sleep_drift: "down" | "flat" | "up" | null;
  };
  // Compact view of the unified signal state's recovery_capacity. Omit-when-idle
  // so a snapshot with nothing to say serializes as it did before the field
  // existed. `snapshot.recovery.readiness` stays RAW; `effectiveRecoveryReadiness`
  // is the one place the capacity deferral is applied (supportive never reads
  // "low"; constrained reads "low"). Fresh-field flags back a reach the same way
  // they back dayRead's drive rule.
  recovery_capacity?: {
    status: SignalDimensionState["status"];
    confidence: SignalConfidence;
    fresh_hrv?: boolean;
    fresh_resting_hr?: boolean;
    fresh_sleep?: boolean;
    slept_enough?: boolean;
  };
  recovery_cycle: {
    id: number;
    effective_status: "active" | "recheck";
    effective_on: string;
    recheck_on: string;
    exit_on: string;
    working_set_fraction: number;
  } | null;
  // The acute-recovery gate per group, read once from the temporal muscle model
  // (hybrid-load.acuteGates) so the decision is a pure function of the snapshot.
  // `saturated` IS the gate — it already accounts for how long ago the work was
  // done and how fast that group forgets, so no consumer re-applies a days_ago
  // cliff on top of it. `deep` (saturated AND well over its own bar,
  // AcuteGateReading.deep) is spread omit-when-false: a SHALLOW saturation holds the
  // area's load in place, only a deep one (or work done today) REDUCES it.
  muscle_load: Array<{ group: string; days_ago: number; saturated: boolean; source: string; deep?: true }>;
  endurance: Array<{ type: string; days_ago: number; intensity: string; load: string; regions: string[] }>;
  checkin: { soreness: number | null; energy: number | null; sleep_feel: number | null } | null;
  feedback: {
    soreness: number | null;
    performance: number | null;
    joint_pain: string | null;
    low_performance_count?: number;
    // A completed log outranks a felt low rating. Omit-when-false so a snapshot
    // that never asked the question serializes as it did before the key existed.
    log_contradicts_low_rating?: boolean;
  } | null;
  constraints: {
    injuries: Array<{
      title: string;
      constraint_level: "protective" | "soft_recheck";
      areas: string[];
      exercises: string[];
    }>;
    illness: boolean;
    travel: boolean;
  };
  program: {
    mesocycle_phase: string | null;
    adaptations_due: string[];
    volume_low_groups: string[];
    volume_high_groups: string[];
  };
  progression: Array<{
    exercise: string;
    muscle_group: string | null;
    action: string;
    why: string;
    vary_to: string | null;
    current_target?: DailyDecisionTarget | null;
    suggested_target?: DailyDecisionTarget | null;
    // A peak week's heavy single, when this lift has one. Absent on every ordinary
    // day, and spread in rather than written as null so a non-peak snapshot
    // serializes byte-for-byte as it did before this field existed (see the note
    // on personal_response — stableJson walks Object.keys).
    top_set?: DailyDecisionTopSet;
    evidence?: DailyDecisionProgressionEvidence | null;
    // The LOG says this lift has outgrown a shallow hold: two of its last three
    // exposures met the top of the prescribed range with reps in reserve (RIR >= 2, or
    // every working set at the top with no RIR logged). `working_weight` is the lift's
    // own logged working weight — the floor composition keeps it at. Omit-when-idle.
    earned?: { working_weight: number };
  }>;
  plan_items: Array<{
    exercise: string;
    muscle_group: string | null;
    equipment: string | null;
    mode: string;
    kind: string;
    sets?: number | null;
    rep_low?: number | null;
    rep_high?: number | null;
    target_weight?: number | null;
    target_seconds?: number | null;
    target_distance_km?: number | null;
    target_duration_min?: number | null;
    target_zone?: string | null;
    brain_decision_id?: number | null;
    brain_change_summary?: string | null;
    brain_change_reason?: string | null;
    brain_change_reason_provenance?: Record<string, unknown> | null;
    brain_change_reversible?: boolean | null;
  }>;
  // Compact, fingerprint-stable view of durable training direction. Role +
  // ordered priorities only — no free-text scores or capacity prose. Live
  // gather always stamps this; pure unit fixtures may omit it (no soft bias).
  training_intent?: {
    endurance_role: EnduranceRole;
    priorities: TrainingPriority[];
    source: "explicit" | "derived";
  };
  // The soonest actually open, dated key-run intention from the flexible
  // agenda. Completed and undated intentions deliberately collapse to null.
  open_key_run?: {
    intent_id: string;
    kind: "quality" | "long";
    suggested_date: string;
  } | null;
  // The LEARNED plan-complexity default, carried on the snapshot rather than read
  // inside the decision so `buildDailySessionDecision` stays a pure function of its
  // input — and so the fingerprint moves when the learning does instead of two
  // different days silently hashing the same. `gatherDailyDecisionSnapshot` stamps
  // the key ONLY when an easing modifier actually exists, so a snapshot with
  // nothing learned serializes byte-for-byte as it did before this field existed
  // and every historical envelope stays readable.
  personal_response?: { plan_complexity: number };
  // Did yesterday's run go further than anything in the trailing ninety days?
  // Stamped omit-when-idle by gather (a snapshot with no first serializes exactly as
  // it did before the field existed), because the decision must stay a pure function
  // of its snapshot and `longestRunNovelty` is a database read. Every other input this
  // rule needs — hard endurance yesterday, saturated leg groups — is already here.
  longest_run_yesterday?: true;
  // Compact reach inputs. The envelope is a pure function of the snapshot and had
  // neither `settings.training_drive` nor the signal state's `support` / brake /
  // training directive, so gather stamps this slice (omit-when-idle, same as
  // personal_response) rather than reading those stores inside the decision.
  signal_support?: DailyDecisionSignalSupport;
  // What the LOG says about the quiet mornings behind this one. Stamped omit-when-idle
  // (and only on an `easy` day read) for the same reason `personal_response` is: the
  // decision must stay a pure function of its snapshot, and both of these are database
  // reads. See `quietOverrideOpensCaps` in buildDailySessionDecision.
  quiet_override_evidence?: {
    // Easy mornings inside easyOverrideSoftening's window the athlete took above easy
    // with nothing saying it cost them (`easy_outcome_feedback.overridden_and_fine`).
    overridden_mornings: number;
    // New bests on a lift in the trailing seven days.
    prs_7d: number;
  };
  // The athlete's OWN week, read against today. Stamped only when a lifting week
  // (stated, or observed — strengthScheduleRead) or a stated run week exists AND
  // today sits on it, so an athlete with no rhythm serializes exactly as before.
  // `streak_on_rhythm`: every day of the current consecutive streak (last seven at
  // most) was a stated lift or run day — the stack is the plan, not an accident.
  // `recent_harm_free`: nothing in the last three days says the work cost them
  // (harmEvidenceOnDay). Together, with no deciding brake, they are the license that
  // stops a stack of days from holding intensity by itself.
  stated_rhythm?: StatedRhythm;
  // Today is a lifting weekday, endurance is already logged, and the lifting is still
  // undone (dayRead's `lift_day_open_after`). `rest_grade` marks a morning whose quiet
  // read stands on its own: a rest-grade MORNING readiness, a rest posture, or a rule
  // that is the athlete's own word (a claimed or traded day) — see
  // REST_GRADE_READ_RULES. An illness window is read off `constraints`. Omit-when-idle.
  // `run_heavy` marks a morning whose OWN run was graded hard (hardCardioDayIntense, the
  // personal-model grade) or is a new longest (longestRunNovelty): today's run cannot be
  // harm evidence until tomorrow morning, so neither the rhythm license nor a push stance
  // may lift the reopened lift's intensity hold over it.
  // `outing_heavy` is the same fact for every other sport: today's non-run endurance,
  // read as one outing per load family (sameDayEnduranceOutings — the ride out, the
  // trail loop and the ride home are one exposure), was long or hard.
  lift_day_open?: {
    after: string;
    rest_grade?: true;
    run_heavy?: "hard" | "longest";
    outing_heavy?: { label: string; minutes: number };
  };
  // Today is a lifting weekday whose plan day carries squat/hinge work, and no genuinely
  // loaded lower session has been logged yet in this Monday-first week
  // (plan-selection's `weeklyLowerExposure`). `last_chance`: the lifting week lays no
  // further lower day after today. Omit-when-idle — absent on every other morning.
  weekly_lower?: { last_chance: boolean };
  // The week's dose read (weekly-dose-ledger.ts `weeklyDoseSnapshot`): groups the week
  // would leave under their floor and today's items eligible to take a set toward them.
  // Omit-when-idle — an ordinary morning fingerprints exactly as before.
  weekly_dose?: WeeklyDoseSnapshot;
  // The race build / key-run read (stress-budget.ts `stressBudgetSnapshot`). Omit-when-idle.
  stress_budget?: StressBudgetSnapshot;
  // Tomorrow begins a planned hard day of the legs, certain or not (hard-days.ts
  // `plannedEveOn`): no heavier look at a lower lift today. Omit-when-idle.
  planned_legs_tomorrow?: true;
  // The athlete's log carried every planned set at a held-or-rising load over their recent
  // sessions (volume-tolerance.ts `volumeToleranceRead`). Stamped only when it does, so a
  // morning with no such record fingerprints exactly as before. It answers a PRECAUTIONARY
  // volume trim only — never a named current reason, never a raise.
  volume_tolerance?: { sessions: number };
}

export interface DailyDecisionSignalSupport {
  training_drive: "push" | "steady";
  backed: boolean;
  backed_by: string[];
  training_directive: "proceed" | "hold_aggression" | "modify" | "recover";
  fresh_brake: boolean;
  // Is every fresh brake on the board a SOFT one — nothing clinical, nothing carrying
  // a safety override? Stamped omit-when-idle (only on a day that has a fresh brake at
  // all, and only when the answer is yes), so a snapshot with no brake and a snapshot
  // whose brake is clinical both serialize exactly as they did before the field
  // existed. It is the ONE thing that lets the caps distinguish "your easy runs have
  // been hard" from "a health finding is holding today", which is the difference
  // between a brake the athlete's own log may answer and a floor it may not.
  soft_brake_only?: true;
  // Every fresh brake is an ADVISORY one (hasFreshDecidingBrake is false) — the run-
  // intensity caution is the usual case: a finding about runs that may inform a lift
  // day but may not decide it. Omit-when-idle, like soft_brake_only.
  advisory_brake_only?: true;
  // Every fresh DECIDING brake on the board is the composite readiness score (beside, at
  // most, the load-arithmetic brakes a held dose already answers — morning-dose.ts
  // `checkin_lift_tolerated_brakes`). The score is an unvalidated input: alone it never
  // trims whole-session volume (second review, item 2). Omit-when-idle.
  readiness_brake_only?: true;
  // A DATED push stance covers the day (src/repo/training-drive.ts). `harm_free`: no
  // harm evidence on any of the last three days (harmEvidenceOnDay) — the stance widens
  // nothing over a day the body already paid for. Omit-when-idle, so every envelope
  // without a stance fingerprints exactly as before.
  push_stance?: { until: string; harm_free: boolean };
}

export interface DailyDecisionTarget {
  mode: "reps" | "timed";
  sets: number | null;
  rep_low: number | null;
  rep_high: number | null;
  target_weight: number | null;
  target_seconds: number | null;
}

/**
 * A peak week's TOP TIER: the heavy single the athlete works up to before the
 * back-off block.
 *
 * A peak session is two-tier work, and `DailyDecisionTarget` describes exactly one
 * tier. Progression resolves that by putting the back-off block in `suggested` —
 * which is the right default, because a consumer that knows nothing about peak
 * weeks must land on a real, lighter session rather than on one near-maximal
 * single with the rest of the work missing. The cost was that the heavy set
 * survived only as prose inside `why`, so the envelope described a session the
 * athlete was not actually being asked to do.
 *
 * This carries it as data instead. It is a SESSION protocol, never a plan edit:
 * `buildProgressionProposal` deliberately skips a top set (progression.ts), so
 * nothing here reaches `plan_items` and the plan never carries a near-maximal
 * single forward as a target.
 */
export interface DailyDecisionTopSet {
  weight: number;
  reps: number;
}

export interface DailyDecisionProgressionEvidence {
  delta_text: string | null;
  why: string | null;
  reground: boolean;
  autoregulated: boolean;
  movement_response: string | null;
  rep_step: boolean;
  dose_eligibility: {
    linked_outcome: boolean;
    eligible: boolean;
    reason: string;
  } | null;
  // The progression's own HOLD whose latest top set already capped the range at the
  // current load (progression.ts `top_set_earned`): only set completeness holds it, so
  // the lift may host the day's reach. `weight` is the heaviest logged load that capped
  // the range (null for bodyweight). Omit-when-absent (fingerprint-stable).
  top_set_earned?: { weight: number | null };
}

export interface DayOnHand {
  capability: EquipmentCapability;
  rungs?: Partial<Record<LadderPattern, string>>;
}

export interface DailyDecisionCandidate {
  exercise: string;
  muscle_group: string | null;
  action: "overload" | "hold" | "deload" | "vary" | "introduce" | "carry" | "exclude";
  reason_code: DailyDecisionReason | null;
  substitution_for: string | null;
  // The movement stands in because the planned one takes something they do not have
  // (equipment-fit.ts): its own range travels with it, never the replaced lift's target.
  stand_in?: Omit<StandIn, "exercise">;
  note: string | null;
  current_target?: DailyDecisionTarget | null;
  authorized_target?: DailyDecisionTarget | null;
  // The heavy single that comes FIRST on a peak day, with `authorized_target`
  // carrying the back-off block that follows it. Present only when the day is
  // still taking the progression's own action — a day that stepped back to a hold
  // or a deload has withdrawn the peak protocol along with the load, and a
  // near-maximal single must never outlive the decision that authorized it.
  top_set?: DailyDecisionTopSet;
  // The lift's own logged working weight, when its log has earned past a shallow hold
  // (snapshot progression `earned`). Composition never prescribes it below this on a
  // day that is not itself eased. Omit-when-idle.
  earned_floor?: number;
  progression_evidence?: DailyDecisionProgressionEvidence | null;
  brain_decision_id?: number | null;
  brain_change_summary?: string | null;
  brain_change_reason?: string | null;
  brain_change_reason_provenance?: Record<string, unknown> | null;
  brain_change_reversible?: boolean | null;
}

export interface DailyDecisionEnvelope {
  policy_version: string;
  input_fingerprint: string;
  generated_at: string;
  date: string;
  kind: DailyDecisionKind;
  baseline_kind: DailyDecisionKind;
  request: {
    override: string | null;
    train_anyway: boolean;
    equipment: string | null;
    minutes: number | null;
    goal: string | null;
    // Carried from the snapshot (omit-when-idle). Composition reads it: on the athlete's
    // own plan day, the lifts it names keep their authored sets and timed targets under
    // train-anyway's caps; the intensity hold still applies (daily-composition.ts).
    same_day_request?: SameDayAthleteRequest;
  };
  // Carried from the snapshot (omit-when-idle).
  on_hand?: DayOnHand;
  planned_legs_tomorrow?: true;
  template: {
    day_number: number | null;
    plan_day_id: number | null;
    focus: string | null;
    intent: "template" | "custom";
    // Present only when the CALENDAR puts no lifting here: 'rest' (a weekday the
    // athlete neither lifts nor runs) or 'run' (a stated run weekday, or race day).
    // Optional and omit-when-training so an ordinary envelope_json row serializes
    // byte-identically to the ones already stored, and every historical row reads as a
    // training day.
    day_type?: "rest" | "run";
    // Omit-when-idle: the run this day carries is the athlete's goal race.
    race_day?: true;
  };
  muscles: {
    required: string[];
    allowed: string[];
    reduced: string[];
    excluded: string[];
    // Groups the acute gate (or volume-high) marked saturated. Optional so
    // historical envelope_json remains readable; composition treats missing as [].
    saturated?: string[];
    // The saturated groups that are DEEP (AcuteGateReading.deep). Optional for the same
    // reason; composition reads a missing list conservatively (as the old law did).
    deep?: string[];
    // Lower groups the weekly lower guarantee holds ON the card at logged load although
    // a deep residual from an EARLIER day would otherwise reduce or move them — the
    // week's last lower day, still unfulfilled. Substitution leaves these slots in place
    // unless the work landed today. Omit-when-empty.
    week_held?: string[];
  };
  caps: {
    volume: "minimal" | "reduced" | "normal";
    intensity: "easy" | "deload" | "hold" | "normal";
    duration_min: number | null;
  };
  recovery_cycle: DailyDecisionSnapshot["recovery_cycle"];
  candidates: DailyDecisionCandidate[];
  hard_constraints: Array<{ code: DailyDecisionReason; detail: string }>;
  soft_preferences: Array<{ code: DailyDecisionReason; detail: string }>;
  rationale: Array<{ code: DailyDecisionReason; text: string }>;
  precedence: DailyDecisionReason[];
  // Compact provenance for the soft intent bias (role + source; no scores).
  // Optional so historical envelope_json rows remain readable.
  training_intent?: DailyDecisionSnapshot["training_intent"];
  // Structured safety provenance lets Stage 3 certify cardio against the
  // actual protective areas instead of guessing from prose or muscle groups.
  // Optional so historical envelope_json remains readable; an old envelope
  // with injury_exclusion but no structure is treated as uncertifiable.
  protective_exclusions?: Array<{ areas: string[]; exercises: string[] }>;
  // Recent athlete-reported pain is softer than an active injury, but known
  // relevant cardio still must not slip past the movement-level reduction.
  reported_joint_pain?: string | null;
  // The envelope's UP direction. Not a sixth posture/intensity value — the
  // SignalPosture / caps.intensity ladders stay safety ladders. `level: "push"`
  // licenses a within-session reach; `null` is the ordinary train day.
  reach: DailyDecisionReach;
  // The one modality this quiet day may not be. The leg residual has always gated
  // STRENGTH items and never cardio, which is how an easy day the morning after a
  // threshold run kept arriving as "Easy run" with every leg group flagged saturated
  // on the very same envelope. Composition reads this and offers easy movement (or an
  // upper-body-only session) instead. Optional so historical envelope_json rows remain
  // readable, and omit-when-idle so an ordinary day serializes unchanged.
  endurance_hold?: { no_run: true; reasons: string[] };
  // The week's dose for today: the short groups it read and the one-set fills it
  // authorizes (weekly-dose-ledger.ts). Composition lands the fills (composition-dose.ts).
  // Optional so historical envelope_json rows remain readable; omit-when-idle.
  dose?: DailyDecisionDose;
  // Which stress-budget rule spoke and the leg groups it reduced or excluded
  // (stress-budget.ts). Optional and omit-when-idle, like `dose`.
  stress?: DailyDecisionStress;
}

export interface DailyDecisionReach {
  level: "push" | null;
  backed_by: string[];
  why: string;
  // How many challenge top sets composition may seat, each on a different compound
  // pattern. Omitted = one (the ordinary reach); a push stance licenses
  // PUSH_STANCE_REACH_HOSTS. Omit-when-one keeps historical envelope_json identical.
  hosts?: number;
}

const KNEE_GROUPS = ["quads", "hamstrings", "calves", "glutes"];

function text(value: unknown, max = 200): string | null {
  if (value == null) return null;
  const s = String(value).replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
}

// The narration variant of `text`. A label can be clipped anywhere; a sentence the
// athlete reads cannot — a bare slice halved the last word and ran the fragment into
// the next line as though they were one sentence.
function prose(value: unknown, max: number): string | null {
  if (value == null) return null;
  const s = String(value).replace(/\s+/g, " ").trim();
  return s ? truncateAtWord(s, max) : null;
}

function boundedRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 16)) {
    if (!key || key.length > 80) continue;
    if (entry == null || typeof entry === "boolean" || typeof entry === "number") out[key] = entry;
    else if (typeof entry === "string") out[key] = text(entry, 240);
  }
  return Object.keys(out).length ? out : null;
}

function prescriptionTarget(value: any, mode: unknown): DailyDecisionTarget | null {
  if (!value || typeof value !== "object") return null;
  const timed = mode === "timed";
  const target: DailyDecisionTarget = {
    mode: timed ? "timed" : "reps",
    sets: finite(value.sets),
    rep_low: timed ? null : finite(value.rep_low),
    rep_high: timed ? null : finite(value.rep_high),
    // Timed work may carry a load (a carry, a weighted hold) beside its seconds.
    target_weight: finite(value.weight),
    target_seconds: timed ? finite(value.seconds) : null,
  };
  return target;
}

// The heavy single off a progression entry, when it carries one and the numbers
// are real. Reps are the SET's reps (a single, a double, a triple), so a zero or a
// missing load means there is no protocol to describe and the day is an ordinary
// one — the back-off block in `suggested` already stands on its own.
function topSetOf(value: any): DailyDecisionTopSet | null {
  const weight = finite(value?.weight);
  const reps = finite(value?.reps);
  if (weight == null || reps == null || reps <= 0) return null;
  return { weight, reps };
}

function dedupe(values: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const v = raw == null ? "" : String(raw).trim().toLowerCase();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

export function dailyDecisionFingerprint(snapshot: DailyDecisionSnapshot): string {
  return crypto
    .createHash("sha256")
    .update(stableJson({ policy_version: DAILY_DECISION_POLICY_VERSION, snapshot }))
    .digest("hex");
}

function driftOf(value: unknown): "down" | "flat" | "up" | null {
  const n = finite(value);
  if (n == null) return null;
  if (n <= -0.5) return "down";
  if (n >= 0.5) return "up";
  return "flat";
}

// Readiness is a CURRENT decision signal only when its reading is dated the day
// being read (isReadDayReadiness, sensor-freshness.ts — matches day-read.ts's own
// readiness gate; a `d-1` row is yesterday's post-workout last sync). A stale reading behaves exactly
// as absent: it must not silently fall through to the 14-day average, which
// would let an old datum keep driving the volume clamp under a different name.
function recoveryReadiness(recovery: any, asOf: string): "low" | "moderate" | "high" | null {
  const r = recovery?.recovery ?? recovery ?? {};
  const readinessDate = recovery?.quality?.training_readiness?.latest_date ?? null;
  if (!isReadDayReadiness(readinessDate, asOf)) return null;
  const n = finite(r.training_readiness);
  if (n == null) return null;
  if (n >= 66) return "high";
  if (n >= 40) return "moderate";
  return "low";
}

function effectiveRecoveryReadiness(
  snapshot: DailyDecisionSnapshot
): "low" | "moderate" | "high" | null {
  const capacity = snapshot.recovery_capacity;
  const raw = snapshot.recovery.readiness;
  if (capacity?.status === "constrained") return "low";
  if (capacity?.status === "supportive") return raw === "low" ? "moderate" : raw;
  return raw;
}

const TRAIN_INTENT_RE =
  /^(?:(?:i|we)\s+(?:still\s+)?(?:(?:want|choose|plan|intend)\s+to|(?:am|are)\s+going\s+to|will|can)\s+)?(?:train anyway|train|lift|push|do (?:the )?full (?:session|workout)|full (?:session|workout))(?:\s+(?:today|now|anyway))?[.!]?$/i;
const NEGATED_TRAIN_INTENT_RE =
  /\b(?:do not|don't|cannot|can't|won't|shouldn't|mustn't|not going to|unable to|skip|avoid|no)\b[\s\S]{0,40}\b(?:train|lift|push|session|workout)\b/i;

export function isTrainIntentOverride(value: unknown): boolean {
  const input = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return !!input && !NEGATED_TRAIN_INTENT_RE.test(input) && TRAIN_INTENT_RE.test(input);
}

function recentLowPerformanceCount(date: string): number {
  const since = addDaysISO(date, -42) ?? date;
  try {
    const rows = db
      .prepare(
        `SELECT s.id AS id, s.date AS date
           FROM sessions s
           LEFT JOIN daily_session_compositions d
             ON d.session_id = s.id AND d.status = 'active'
          WHERE s.date >= ? AND s.date <= ?
            AND COALESCE(s.kind, 'strength') = 'strength'
            AND s.performance <= 2
            AND (
              d.id IS NULL
              OR json_extract(d.provenance_json, '$.daily_decision.caps.intensity') IS NULL
              OR json_extract(d.provenance_json, '$.daily_decision.caps.intensity') = 'normal'
            )
          ORDER BY s.date DESC`
      )
      .all(since, date) as any[];
    const dates = new Set<string>();
    for (const row of rows) {
      if (sessionLogContradictsLowRating(Number(row.id))) continue;
      dates.add(String(row.date));
      if (dates.size >= 2) break;
    }
    return dates.size;
  } catch {
    return 0;
  }
}

function latestPerformanceContradictedByLog(date: string): boolean {
  const today = String(date).slice(0, 10);
  const since = addDaysISO(today, -2) ?? today;
  try {
    const row = db
      .prepare(
        `SELECT id, performance FROM sessions
          WHERE date >= ? AND date <= ? AND performance IS NOT NULL
          ORDER BY date DESC, id DESC LIMIT 1`
      )
      .get(since, today) as any;
    if (!row || Number(row.performance) > 2) return false;
    return sessionLogContradictsLowRating(Number(row.id));
  } catch {
    return false;
  }
}

// Gather the bounded, serializable decision snapshot for a date. Every source is
// read defensively: an absent optional signal degrades to null/empty rather than
// throwing, so the policy always has SOMETHING to decide from (at minimum the
// adaptive plan selection). No raw health payloads are captured — only bounded,
// render-safe derived facts (per docs §4 / §11 observability).
// Omitted unless the standing profile or a trip rules something out and today's request
// does not speak for itself.
function dayOnHand(request: unknown, date: string): DayOnHand | undefined {
  if (parseEquipmentCapability(request).recognized) return undefined;
  const capability = equipmentOn(date);
  if (!capability.recognized || !(capability.restricted || capability.limits)) return undefined;
  const rungs: NonNullable<DayOnHand["rungs"]> = {};
  if (climbsByRung(capability))
    for (const pattern of LADDER_PATTERNS) {
      const at = safe(() => currentRung(pattern, date), null);
      if (at) rungs[pattern] = at.name;
    }
  return { capability, ...(Object.keys(rungs).length ? { rungs } : {}) };
}

export function gatherDailyDecisionSnapshot(
  date?: string,
  opts: {
    override?: string | null;
    train_anyway?: boolean;
    equipment?: string | null;
    minutes?: number | null;
    goal?: string | null;
  } = {}
): DailyDecisionSnapshot {
  const d = String(date || localDateISO()).slice(0, 10);

  let selected = safe(() => selectedPlanDayForDate(d), null);
  // Preparing an adaptive session creates and links an otherwise-empty session
  // row. That row is persistence plumbing, not new coaching evidence. Re-run the
  // original adaptive selector while the composition is unstarted so an exact
  // lost-response retry does not refresh solely because its own row now says
  // source=existing-session.
  if (selected?.source === "existing-session" && hasUnstartedAdaptiveComposition(d)) {
    const adaptive = safe(() => selectAdaptivePlanDay(d), null);
    const adaptiveNumber = adaptive?.day_number ?? null;
    const adaptiveDay = adaptiveNumber != null ? safe(() => getPlanDay(adaptiveNumber), null) : null;
    if (adaptive && adaptiveNumber != null && adaptiveDay) {
      selected = {
        date: d,
        plan_day_id: Number(adaptiveDay.id),
        day_number: adaptiveNumber,
        focus: adaptive.focus,
        day_type: "training",
        selection: adaptive.selection,
        source: "adaptive" as const,
      };
    }
  }
  // ---- no plan day today: the CALENDAR says why ----
  // Plan days hold strength only, so a weekday the athlete does not lift resolves to no
  // plan day at all. The selector names which kind of day it is — a stated run day or a
  // rest day — and that is carried below so the envelope and the card can say so.
  const calendarPick = selected ? null : safe(() => selectAdaptivePlanDay(d), null);
  const calendarDay: "rest" | "run" | null =
    calendarPick && calendarPick.day_number == null && calendarPick.day_type !== "training"
      ? calendarPick.day_type
      : null;
  const selectedDayNumber = selected?.day_number ?? null;
  let basePlanDay = selectedDayNumber != null ? safe(() => getPlanDay(selectedDayNumber), null) : null;

  // ---- train-anyway from a calendar REST or RUN morning ----
  // There is no plan day to compose FROM, and a generic 25-minute "Easy movement" card
  // is not the athlete's plan, nor what "train anyway" asked for. The envelope takes
  // the strength day their own week was about to hand them on its next lifting weekday
  // (trainAnywayPlanDay). The train-anyway load rules are unchanged and still apply on
  // top: `baseKind` is read from the day-read, which sees the quiet day independently,
  // so the session still lands at held intensity on a bounded clock. A plan with no
  // strength day at all keeps the old fallback.
  const overrideText = prose(opts.override, 200);
  const trainAnywayRequested = opts.train_anyway === true || isTrainIntentOverride(overrideText);
  let planDayType: "training" | "rest" | "run" =
    calendarDay ?? (selected?.day_type === "rest" || String(basePlanDay?.day_type ?? "") === "rest" ? "rest" : "training");
  if (planDayType !== "training" && trainAnywayRequested) {
    const fallthrough = safe(() => trainAnywayPlanDay(d), null);
    const fallthroughDay = fallthrough ? safe(() => getPlanDay(fallthrough.day_number), null) : null;
    if (fallthrough && fallthroughDay) {
      selected = {
        date: d,
        plan_day_id: Number(fallthroughDay.id),
        day_number: fallthrough.day_number,
        focus: planDayFocus(fallthrough),
        day_type: "training",
        selection: (calendarPick?.selection ?? selected?.selection ?? {}) as Record<string, any>,
        source: "adaptive",
      };
      basePlanDay = fallthroughDay;
      planDayType = "training";
    }
  }

  const recoveryCycle = safe(() => recoveryCycleAt(d), null);
  const activeCycle =
    recoveryCycle &&
    recoveryCycle.id != null &&
    (recoveryCycle.effective_status === "active" || recoveryCycle.effective_status === "recheck")
      ? recoveryCycle
      : null;
  const planDay =
    basePlanDay && activeCycle ? adaptBasePlanDayForRecovery(basePlanDay, activeCycle.overlay) : basePlanDay;
  const selection = (selected?.selection ?? calendarPick?.selection ?? {}) as Record<string, any>;

  // Once today has work on it, readiness is the MORNING's (withMorningReadiness) — the
  // same summary the Brief's own dayRead builds for itself. Handing dayRead the raw
  // summary here bypassed that law: an early run synced a post-run readiness near zero,
  // and the envelope read it as a rest-grade morning on a day the lifting was still due.
  const recoverySummary = safe(() => withMorningReadiness(getRecoverySummary(14, undefined, d), d), null);
  const state = safe(() => dayPlanningSignalState(d), null);
  const supportSlice = compactSignalSupport(d, state);
  const read = safe(() => dayRead(d, recoverySummary, state ?? undefined), null);
  const signals = (read?.signals ?? {}) as Record<string, any>;
  // A stated run weekday the week's runs did not land on (a "Saturday or Sunday" long
  // run placed on Sunday) is the calendar's rest day — the read says which (its
  // `calendar_day` signal, published whatever rule spoke), so the card agrees with it.
  if (planDayType === "run" && signals.calendar_day === "rest") planDayType = "rest";
  const statedRhythm = statedRhythmRead(d, finite(signals?.consecutive_training_days));
  const liftDayOpen: DailyDecisionSnapshot["lift_day_open"] = (() => {
    const open = signals?.lift_day_open_after;
    if (!open || typeof open !== "object") return undefined;
    const ruleCode = String(read?.decision?.rule_code ?? "");
    // Rest-grade is a fact about the MORNING, not about which rule won: the outcome
    // ladder can soften a rest-grade-readiness read to easy (new rule code), and that
    // softened read must still never be reopened into a full lifting day.
    const morningReadiness = (() => {
      const r = (recoverySummary as any)?.recovery ?? recoverySummary ?? {};
      const date = (recoverySummary as any)?.quality?.training_readiness?.latest_date ?? null;
      return isReadDayReadiness(date, d) ? r.training_readiness : null;
    })();
    const restGrade =
      supportSlice.posture_rest ||
      readsRestGradeReadiness(morningReadiness) ||
      REST_GRADE_READ_RULES.has(ruleCode);
    // This morning's run, graded by the one source each question has: the personal-model
    // intensity grade the harm read uses (hardCardioDayIntense, runs only) and the
    // longest-run first (longestRunNovelty). Never re-derived here.
    const runHeavy: "hard" | "longest" | null = safe(() => longestRunNovelty(d), null)
      ? "longest"
      : safe(() => hardCardioDayIntense(d, undefined, { sport: "run" }), false)
        ? "hard"
        : null;
    const outingHeavy = safe(() => sameDayEnduranceOutings(d).find((outing) => outing.heavy) ?? null, null);
    return {
      after: text((open as { activity?: unknown }).activity, 40) ?? "activity",
      ...(restGrade ? { rest_grade: true as const } : {}),
      ...(runHeavy ? { run_heavy: runHeavy } : {}),
      ...(outingHeavy ? { outing_heavy: { label: outingHeavy.label, minutes: outingHeavy.minutes } } : {}),
    };
  })();

  const injuryImpacts = safe(() => getInjuryImpacts(d), { injuries: [], count: 0 }) as any;
  const contextEvents = safe(() => listContextEvents({ activeOnly: true, on: d }), []) as any[];
  const symptomEvents = (
    safe(() => listTrainingSymptoms({ on: d, seed_legacy: false }), []) as any[]
  ).filter((event) => event.legacy_unconfirmed !== true);

  const autoreg = safe(() => recentAutoregulation(undefined, d), {
    soreness: null,
    performance: null,
    joint_pain: null,
    date: null,
    soreness_groups: [],
    performance_groups: [],
  });
  const checkinRow = safe(() => getCheckinByDate(d), null) as any;

  // The gate reads the decaying residual over its own lookback, NOT a 2-day
  // window: a big hamstring day three mornings back is still a gate, and
  // yesterday's rear-delt work is not. Clipping to 2 days here would have hidden
  // the first case from the envelope entirely.
  const muscleLoad = safe(() => acuteGates(d), new Map()) as Map<string, AcuteGateReading>;
  const endurance = safe(() => recentEnduranceImpacts(3, d), []) as any[];
  // A FIRST yesterday — the longest run in the trailing ninety days. Read here rather
  // than inside the decision so `buildDailySessionDecision` stays a pure function of
  // its snapshot; every other input the endurance hold needs (hard endurance yesterday,
  // saturated leg groups) is already on the snapshot.
  const yesterdayIso = addDaysISO(d, -1);
  const longestRunYesterday = yesterdayIso ? safe(() => longestRunNovelty(yesterdayIso) != null, false) : false;

  // What the LOG says about the quiet mornings behind this one — read only on an
  // `easy` day read, which is the one baseline whose caps this evidence may open (see
  // `quietOverrideOpensCaps`). Two independent shapes of the same claim: the athlete
  // has been outrunning the quiet read without it costing them, or their lifts have
  // been setting new bests. Both are already-computed facts (the easy softening signal
  // dayRead publishes, and the week's new bests) rather than a new judgement here.
  const quietOverrideEvidence: DailyDecisionSnapshot["quiet_override_evidence"] = (() => {
    if (read?.kind !== "easy") return undefined;
    const easyFeedback = (signals?.easy_outcome_feedback ?? null) as { overridden_and_fine?: unknown } | null;
    const overriddenMornings = Array.isArray(easyFeedback?.overridden_and_fine)
      ? easyFeedback.overridden_and_fine.length
      : 0;
    const prs7d = safe(() => (weekWins(d).prs ?? []).length, 0);
    if (!overriddenMornings && !prs7d) return undefined;
    return { overridden_mornings: overriddenMornings, prs_7d: prs7d };
  })();

  const programState = safe(() => getProgramState(d, recoverySummary), null) as any;
  const progression =
    selected?.day_number != null
      ? (safe(() => planDayProgression(selected.day_number, { readDate: d }), []) as any[])
      : [];
  const earned = safe(() => earnedLifts(d, Array.isArray(planDay?.items) ? planDay.items : [], progression), new Map());
  // This week's weekday → plan-day map, read at most once for the whole snapshot (the
  // weekly-lower read and the weekly dose both ask it). Lazy: most mornings need neither.
  let weekMapRead: ReturnType<typeof thisWeekPlanDayMap> | undefined;
  const thisWeekMap = (): ReturnType<typeof thisWeekPlanDayMap> => {
    weekMapRead ??= thisWeekPlanDayMap(d);
    return weekMapRead;
  };
  // The week's lower-body question, asked only on a morning whose plan day carries
  // squat/hinge work — every other morning serializes exactly as before. Strength items
  // only: a cardio row never makes a day a lower day.
  const weeklyLower: DailyDecisionSnapshot["weekly_lower"] = (() => {
    const items = Array.isArray(planDay?.items) ? planDay.items : [];
    const lowerDay =
      planDayType === "training" &&
      items.some((it: any) => {
        if (String(it?.kind ?? "").toLowerCase() === "cardio") return false;
        const group = canonicalGroup(it?.muscle_group ?? null) ?? classifyMuscleGroup(String(it?.exercise ?? ""));
        return group != null && HEAVY_LOWER_GROUPS.has(group);
      });
    if (!lowerDay) return undefined;
    const week = safe(() => weeklyLowerExposure(d, { week: thisWeekMap() }), null);
    if (!week || !week.lift_day || week.fulfilled_on != null) return undefined;
    return { last_chance: week.later_lower_dates.length === 0 };
  })();

  // One intent read for the whole snapshot — fingerprint-stable role + priorities.
  const resolvedIntent = safe(() => getTrainingIntent(), {
    priorities: ["strength", "muscle", "longevity"] as TrainingPriority[],
    endurance_role: "none" as EnduranceRole,
    endurance_capacity: null,
    source: "derived" as const,
  });

  const contextInjuries = (Array.isArray(injuryImpacts?.injuries) ? injuryImpacts.injuries : []).map((inj: any) => ({
    title: text(inj?.title ?? inj?.text, 120) ?? "injury",
    constraint_level: inj?.constraint_level === "soft_recheck" ? ("soft_recheck" as const) : ("protective" as const),
    areas: dedupe([...(Array.isArray(inj?.areas) ? inj.areas : []), inj?.area]),
    exercises: dedupe((Array.isArray(inj?.affected) ? inj.affected : []).map((a: any) => a?.exercise)).slice(0, 12),
  }));
  const symptomInjuries = symptomEvents.slice(0, 8).map((event) => {
    const area = text(event.area_text, 300) ?? "reported discomfort";
    const affected = (Array.isArray(planDay?.items) ? planDay.items : [])
      .filter((item: any) =>
        painAreaLoadsExercise(area, {
          name: planItemLabel(item),
          muscle_group: item?.muscle_group,
        })
      )
      .map((item: any) => planItemLabel(item));
    return {
      title: `Reported ${area}`.slice(0, 120),
      // Acuity is a claim about the athlete's own account, so it reads STATED
      // freshness. A watch kept live by quiet training stays visible as a
      // soft recheck rather than hardening into a protective constraint that
      // nobody has restated in weeks.
      constraint_level:
        event.stated_freshness === "acute_movement_brake" ? ("protective" as const) : ("soft_recheck" as const),
      areas: [area.toLowerCase()],
      exercises: dedupe(affected).slice(0, 12),
    };
  });
  const agenda = safe(() => flexibleTrainingAgenda(d), null);
  const openKeyRun =
    agenda?.available === true && Array.isArray(agenda.intents)
      ? agenda.intents
          .filter(
            (intent: any) =>
              intent?.status === "open" &&
              (intent?.kind === "quality" || intent?.kind === "long") &&
              /^\d{4}-\d{2}-\d{2}$/.test(String(intent?.suggested_date ?? ""))
          )
          .sort(
            (a: any, b: any) =>
              String(a.suggested_date).localeCompare(String(b.suggested_date)) ||
              String(a.intent_id ?? a.id ?? "").localeCompare(String(b.intent_id ?? b.id ?? ""))
          )[0] ?? null
      : null;
  // The learned plan-complexity default, read fail-soft (a problem in the learning
  // layer must never cost the athlete their day's decision) and stamped ONLY in the
  // easing direction. `plan_complexity` is declared with `max: 1`, so the producer
  // can hold at 1 or ease below it and never push above — this narrows that to the
  // one case the snapshot has any use for, which is also what keeps an unlearned
  // snapshot hashing exactly as it did before the field existed. The floor rejects
  // an implausible scale outright rather than passing it on.
  const planComplexityScale = safe(() => {
    const scale = Number(personalResponseModifierFor("plan_complexity")?.scale);
    return Number.isFinite(scale) && scale >= 0.5 && scale < 1 ? scale : null;
  }, null);
  // The week's dose and the race build's stress budget, each read fail-soft and stamped
  // only when it has something to say (weekly-dose-ledger.ts, stress-budget.ts).
  const todayPlanItems: readonly any[] = Array.isArray(planDay?.items) ? planDay.items : [];
  const weeklyDose = safe(
    () =>
      weeklyDoseSnapshot(d, {
        dayType: planDayType,
        dayNumber: selected?.day_number ?? null,
        planItems: todayPlanItems,
        progression: progression as Prescription[],
        programState: programState ?? null,
        muscleLoad,
        readKind: read?.kind ?? null,
        recoveryWeek: signals?.recovery_week != null && signals.recovery_week !== false,
        weekMap: thisWeekMap,
      }),
    undefined
  );
  const stressBudget = safe(
    () =>
      stressBudgetSnapshot(d, {
        dayType: planDayType,
        planItems: todayPlanItems,
        enduranceRole: resolvedIntent.endurance_role,
      }),
    undefined
  );
  const plannedLegsTomorrow =
    planDayType === "training" && safe(() => plannedEveOn(d).some((day) => day.regions.includes("legs")), false);
  // The session the athlete asked for today, on the day this snapshot actually carries
  // (after any train-anyway fall-through). Carried whenever one exists, train-anyway or not
  // (second review, item 5): every composition honours it, so it belongs in the
  // fingerprint. Fail-soft: a ledger problem never costs the day.
  const requestDayNumber = selected?.day_number ?? null;
  const sameDayRequest =
    planDayType === "training" && requestDayNumber != null
      ? safe(() => sameDayAthleteRequest(requestDayNumber, d), null)
      : null;
  const onHand = safe(() => dayOnHand(opts.equipment, d), undefined);
  const restricted = onHand?.capability.restricted === true || parseEquipmentCapability(opts.equipment).restricted;
  // What the log says about carrying the planned sets (volume-tolerance.ts), read only on
  // a lifting day that carries a PRECAUTIONARY trim for it to answer — today that is the
  // learned plan-complexity ease alone (a new precautionary trim must widen this gate).
  // Fail-soft to no record; every other morning serializes exactly as before.
  const volumeTolerance =
    planDayType === "training" && planComplexityScale != null ? safe(() => volumeToleranceRead(d), null) : null;
  return {
    date: d,
    request: {
      override: overrideText,
      // `train_anyway` is a first-class request bit. Recognizing the legacy
      // phrase keeps cached/offline requests from older clients replayable
      // without letting arbitrary "train" prose silently become an override.
      train_anyway: trainAnywayRequested,
      equipment: text(opts.equipment, 200),
      minutes: opts.minutes != null ? finite(opts.minutes) : null,
      goal: text(opts.goal, 120),
      ...(sameDayRequest ? { same_day_request: sameDayRequest } : {}),
    },
    ...(onHand ? { on_hand: onHand } : {}),
    ...(restricted ? { steady_rungs: safe(() => steadyRungsOnly(d), true) } : {}),
    plan: {
      day_number: selected?.day_number ?? null,
      focus: text(selected?.focus ?? planDay?.focus ?? null, 160),
      plan_day_id: selected?.plan_day_id ?? planDay?.id ?? null,
      // The selector's answer first, the raw plan row as the fallback — the two agree,
      // but a snapshot taken from a cached selection still has to read the live day.
      // Resolved above, because train-anyway may have already walked the rotation on
      // past this seam; this field describes the day the snapshot actually carries.
      day_type: planDayType,
      source: text(selected?.source ?? null, 40),
      reason: prose(selection?.reason ?? null, 300),
      due: dedupe(Array.isArray(selection?.due) ? selection.due : []),
      over: dedupe(Array.isArray(selection?.over) ? selection.over : []),
    },
    day_read: {
      kind: (read?.kind as any) ?? null,
      focus: text(read?.focus ?? null, 160),
      est_minutes: finite(read?.est_minutes),
      consecutive_training_days: finite(signals?.consecutive_training_days),
      recovery_week: signals?.recovery_week != null && signals.recovery_week !== false,
      trained_today: signals?.trained_today === true || signals?.logged_today === true,
      ...(signals?.morning_dose?.applied === true
        ? { held_dose: "morning" as const }
        : signals?.checkin_lift?.applied === true
          ? { held_dose: "checkin" as const }
          : {}),
      // The race DATE, never which read rule fired (second review, item 3): a floor on race
      // morning (the athlete's word, pain, a clinical finding, an illness) changes what the
      // read says, never that the day is the race — no lifting card, no substitute run.
      ...(safe(() => goalRaceOn(d), null) != null ? { race_day: true as const } : {}),
    },
    recovery: {
      has_data: recoverySummary?.has_data === true,
      readiness: recoveryReadiness(recoverySummary, d),
      hrv_drift: driftOf(recoverySummary?.delta?.hrv),
      rhr_drift: driftOf(recoverySummary?.delta?.rhr),
      sleep_drift: driftOf(recoverySummary?.delta?.sleep),
    },
    recovery_cycle: activeCycle
      ? {
          id: Number(activeCycle.id),
          effective_status: activeCycle.effective_status as "active" | "recheck",
          effective_on: activeCycle.effective_on,
          recheck_on: activeCycle.recheck_on,
          exit_on: activeCycle.exit_on,
          working_set_fraction: Number(activeCycle.overlay?.working_set_fraction ?? 0.5),
        }
      : null,
    muscle_load: [...muscleLoad.values()]
      .map((rl: any) => ({
        group: String(rl?.group ?? "").toLowerCase(),
        days_ago: finite(rl?.days_ago) ?? 0,
        saturated: rl?.saturated === true,
        source: text(rl?.source, 20) ?? "strength",
        ...(rl?.saturated === true && rl?.deep === true ? { deep: true as const } : {}),
      }))
      .filter((rl) => rl.group)
      .sort((a, b) => a.group.localeCompare(b.group)),
    endurance: endurance
      .map((e: any) => ({
        type: text(e?.type, 40) ?? "cardio",
        days_ago: finite(e?.days_ago) ?? 0,
        intensity: text(e?.intensity, 20) ?? "moderate",
        load: text(e?.load, 20) ?? "moderate",
        regions: dedupe(Array.isArray(e?.regions) ? e.regions : []),
      }))
      .sort((a, b) => a.days_ago - b.days_ago || a.type.localeCompare(b.type)),
    checkin: checkinRow
      ? {
          soreness: finite(checkinRow.soreness),
          energy: finite(checkinRow.energy),
          sleep_feel: finite(checkinRow.sleep_feel),
        }
      : null,
    feedback:
      autoreg.soreness != null || autoreg.performance != null || autoreg.joint_pain
        ? {
            soreness: finite(autoreg.soreness),
            performance: finite(autoreg.performance),
            joint_pain: prose(autoreg.joint_pain, 300),
            low_performance_count: recentLowPerformanceCount(d),
            ...(latestPerformanceContradictedByLog(d) ? { log_contradicts_low_rating: true } : {}),
          }
        : null,
    constraints: {
      injuries: [...contextInjuries, ...symptomInjuries].slice(0, 16),
      illness: illnessAmong(d, contextEvents),
      travel: contextEvents.some((e) => e?.kind === "trip"),
    },
    program: {
      mesocycle_phase: text(programState?.mesocycle?.phase, 40),
      adaptations_due: dedupe(Array.isArray(programState?.adaptations_due) ? programState.adaptations_due : []).slice(
        0,
        12
      ),
      volume_low_groups: dedupe(
        (Array.isArray(programState?.volume) ? programState.volume : [])
          .filter((v: any) => v?.band === "low")
          .map((v: any) => v?.muscle_group)
      ),
      volume_high_groups: dedupe(
        (Array.isArray(programState?.volume) ? programState.volume : [])
          .filter((v: any) => v?.band === "high")
          .map((v: any) => v?.muscle_group)
      ),
    },
    progression: progression
      .map((p: any) => ({
        exercise: text(p?.exercise, 120) ?? "",
        muscle_group: null as string | null,
        action: text(p?.action, 20) ?? "hold",
        why: prose(p?.why, 240) ?? "",
        vary_to: text(p?.vary_to ?? p?.vary_options?.[0]?.name, 120),
        current_target: prescriptionTarget(p?.current, p?.mode),
        suggested_target: prescriptionTarget(p?.suggested, p?.mode),
        // Spread, not a null field: `stableJson` walks Object.keys, so writing the
        // key on every ordinary day would move every fingerprint in existence.
        ...(topSetOf(p?.top_set) ? { top_set: topSetOf(p?.top_set) as DailyDecisionTopSet } : {}),
        evidence: {
          delta_text: text(p?.delta_text, 80),
          why: prose(p?.why, 240),
          reground: p?.reground === true,
          autoregulated: p?.autoregulated === true,
          movement_response: text(p?.movement_response, 40),
          rep_step: p?.rep_step === true,
          dose_eligibility:
            p?.dose_eligibility && typeof p.dose_eligibility === "object"
              ? {
                  linked_outcome: p.dose_eligibility.linked_outcome === true,
                  eligible: p.dose_eligibility.eligible === true,
                  reason: text(p.dose_eligibility.reason, 80) ?? "unknown",
                }
              : null,
          // Spread for the same reason as `top_set`: the key exists only when it is set.
          ...(p?.top_set_earned && typeof p.top_set_earned === "object" && p?.action === "hold" && p?.autoregulated !== true
            ? {
                top_set_earned: {
                  weight: Number.isFinite(Number(p.top_set_earned.weight)) && p.top_set_earned.weight != null
                    ? Number(p.top_set_earned.weight)
                    : null,
                },
              }
            : {}),
        },
        ...(earned.has(String(p?.exercise ?? "").toLowerCase())
          ? { earned: earned.get(String(p?.exercise ?? "").toLowerCase()) as { working_weight: number } }
          : {}),
      }))
      .filter((p) => p.exercise)
      .slice(0, 24),
    plan_items: (Array.isArray(planDay?.items) ? planDay.items : [])
      .map((it: any) => {
        const isCardio = String(it?.kind ?? "").toLowerCase() === "cardio";
        // Cardio plan rows store the athlete-facing label in `note` (no exercise_id).
        const exercise = planItemLabel(it);
        return {
          exercise,
          muscle_group: text(it?.muscle_group, 40),
          equipment: isCardio ? null : text(findExercise(String(it?.exercise ?? ""))?.equipment, 40),
          mode: text(it?.mode, 20) ?? "reps",
          kind: isCardio ? "cardio" : (text(it?.kind, 20) ?? "strength"),
          sets: finite(it?.sets),
          rep_low: finite(it?.rep_low),
          rep_high: finite(it?.rep_high),
          target_weight: finite(it?.target_weight),
          target_seconds: finite(it?.target_seconds),
          target_distance_km: finite(it?.target_distance_km),
          target_duration_min: finite(it?.target_duration_min),
          target_zone: text(it?.target_zone, 40),
          brain_decision_id: finite(it?.brain_decision_id),
          brain_change_summary: prose(it?.brain_change_summary, 500),
          brain_change_reason: prose(it?.brain_change_reason, 600),
          brain_change_reason_provenance: boundedRecord(it?.brain_change_reason_provenance),
          brain_change_reversible:
            it?.brain_change_reversible == null ? null : it.brain_change_reversible === true,
        };
      })
      .filter((it: any) => it.exercise)
      .slice(0, 24),
    training_intent: {
      endurance_role: resolvedIntent.endurance_role,
      priorities: Array.isArray(resolvedIntent.priorities)
        ? (resolvedIntent.priorities.slice(0, 5) as TrainingPriority[])
        : (["strength", "muscle", "longevity"] as TrainingPriority[]),
      source: resolvedIntent.source === "explicit" ? "explicit" : "derived",
    },
    open_key_run: openKeyRun
      ? {
          intent_id: text(openKeyRun.id, 160) ?? `${d}:${openKeyRun.kind}`,
          kind: openKeyRun.kind as "quality" | "long",
          suggested_date: String(openKeyRun.suggested_date),
        }
      : null,
    // Spread rather than a `null` field on purpose: stableJson walks Object.keys,
    // so writing the key with a null value would change every fingerprint on the
    // planet the day this shipped. Absent means absent.
    ...(planComplexityScale == null ? {} : { personal_response: { plan_complexity: planComplexityScale } }),
    // Same spread-not-null discipline: absent means absent, and an ordinary morning
    // fingerprints exactly as it did before this field existed.
    ...(longestRunYesterday ? { longest_run_yesterday: true as const } : {}),
    ...(supportSlice.signal_support ? { signal_support: supportSlice.signal_support } : {}),
    ...(supportSlice.recovery_capacity ? { recovery_capacity: supportSlice.recovery_capacity } : {}),
    ...(quietOverrideEvidence ? { quiet_override_evidence: quietOverrideEvidence } : {}),
    ...(statedRhythm ? { stated_rhythm: statedRhythm } : {}),
    ...(liftDayOpen ? { lift_day_open: liftDayOpen } : {}),
    ...(weeklyLower ? { weekly_lower: weeklyLower } : {}),
    ...(weeklyDose ? { weekly_dose: weeklyDose } : {}),
    ...(stressBudget ? { stress_budget: stressBudget } : {}),
    ...(plannedLegsTomorrow ? { planned_legs_tomorrow: true as const } : {}),
    ...(volumeTolerance ? { volume_tolerance: { sessions: volumeTolerance.sessions } } : {}),
  };
}

// The quiet reads that stand on their own even on a lifting weekday whose run is
// already in: a rest-grade MORNING reading (the summary is morning-patched, so a post-
// run sync can no longer reach this rule), a corroborated short night, the athlete's
// own word (a claimed or traded day, a felt run-down check-in), the recovery week's
// dose, and the week's own rest seam. Every other quiet read on such a morning was
// about the run itself or the stack of days, and the lifting is still due.
const REST_GRADE_READ_RULES: ReadonlySet<string> = new Set([
  "rest_grade_readiness",
  // The morning's body readings (morning-dose.ts): the illness pattern, a sustained HRV
  // decline beside a shortfall, and the easy persistence patterns stand on their own too.
  "resting_hr_illness_pattern",
  "hrv_decline_with_shortfall",
  "low_mornings_easy",
  "acute_sleep_corroborated",
  "day_claimed_rest",
  "day_traded_rest",
  "felt_run_down_rest",
  "recovery_dose_overrun",
  "template_rest_day",
  // A lab draw is a hold on the work itself (CK, AST, creatinine), not a quiet read.
  "lab_draw_morning",
]);

// ---- a lift that has outgrown a shallow hold (owner ruling, 2026-09-23) ----
// Two of its last three exposures met the TOP of the prescribed rep range on every
// working set, with reps in reserve wherever RIR was logged (>= 2) — "RIR is optional,
// and its absence is not weakness", so an unlogged RIR at the top of the range counts.
// Working sets are the session's loads within 10% of its heaviest; loaded work only
// (assisted and timed lifts progress by other rules). The floor is the lift's own
// logged working weight, never a plan target.
const EARNED_EXPOSURES = 3;
const EARNED_MIN_QUALIFYING = 2;
const EARNED_MIN_RIR = 2;
const WORKING_SET_FRACTION = 0.9;

function earnedLifts(date: string, planItems: any[], progression: any[]): Map<string, { working_weight: number }> {
  const out = new Map<string, { working_weight: number }>();
  const progressionByName = new Map(
    progression.map((p: any) => [String(p?.exercise ?? "").toLowerCase(), p] as const)
  );
  const stamps = planSlotStamps();
  for (const item of planItems) {
    if (String(item?.kind ?? "").toLowerCase() === "cardio" || item?.mode === "timed") continue;
    const name = String(item?.exercise ?? "").trim();
    if (!name) continue;
    const prog = progressionByName.get(name.toLowerCase());
    const repHigh = finite(item?.rep_high) ?? finite(prog?.current?.rep_high);
    if (repHigh == null || repHigh <= 0) continue;
    const resolved = resolveExerciseName(name);
    if (resolved.exercise_id == null) continue;
    // Only work done under the slot's CURRENT prescription can earn its floor
    // (prescription-authorship.ts): a fresh slot has none, so it earns nothing, and a
    // slot trained once since a cut is not floored back up by the heavier sets before it.
    const authorship = slotAuthorship(stamps.get(Number(item?.id)) ?? null, null, date);
    const since = sinceClause(authorship);
    // …and only on days that asked for the full load (lift-comparability.ts).
    const dates = [
      ...new Set(
        (
          db
            .prepare(
              `SELECT DISTINCT s.id AS id, s.date AS d FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
                WHERE ls.exercise_id = ? AND ls.weight > 0 AND ls.reps IS NOT NULL AND s.date < ? AND ${since.sql}
                ORDER BY s.date DESC LIMIT ?`
            )
            .all(resolved.exercise_id, date, ...since.args, SPEAKING_LOOKBACK) as Array<{ id: number; d: string }>
        )
          .filter((row) => safe(() => exposureEasing(row.id, name), null) !== "eased")
          .map((row) => String(row.d))
      ),
    ].slice(0, EARNED_EXPOSURES);
    if (dates.length < EARNED_MIN_QUALIFYING) continue;
    let qualifying = 0;
    // The floor is the load the range was actually CAPPED at — the heaviest top among
    // the qualifying exposures — never simply the heaviest recent set. A lone 80 × 10 among 70s
    // that fell short of a 12-rep ceiling earned nothing at 80, and flooring the card
    // there raised it above a plan the engine had just reset to 75.
    let earnedAt: number | null = null;
    for (const day of dates) {
      const sets = db
        .prepare(
          `SELECT ls.weight AS weight, ls.reps AS reps, ls.rir AS rir FROM logged_sets ls
             JOIN sessions s ON s.id = ls.session_id
            WHERE ls.exercise_id = ? AND s.date = ? AND ls.weight > 0 AND ls.reps IS NOT NULL AND ${since.sql}`
        )
        .all(resolved.exercise_id, day, ...since.args) as Array<{ weight: number; reps: number; rir: number | null }>;
      const top = Math.max(...sets.map((set) => Number(set.weight)));
      const working = sets.filter((set) => Number(set.weight) >= top * WORKING_SET_FRACTION);
      const met =
        working.length > 0 &&
        working.every(
          (set) => Number(set.reps) >= repHigh && (set.rir == null || Number(set.rir) >= EARNED_MIN_RIR)
        );
      if (met) {
        qualifying++;
        if (earnedAt == null || top > earnedAt) earnedAt = top;
      }
    }
    if (qualifying < EARNED_MIN_QUALIFYING) continue;
    const workingWeight = workingWeightUnderPrescription(name, authorship, {
      sessionsBack: EARNED_EXPOSURES,
      before: date,
      repLow: finite(item?.rep_low) ?? finite(prog?.current?.rep_low),
    });
    if (workingWeight == null || workingWeight <= 0 || earnedAt == null || earnedAt <= 0) continue;
    out.set(name.toLowerCase(), { working_weight: Math.min(workingWeight, earnedAt) });
  }
  return out;
}

// Same one-night question day-read's push-drive path asks, so the fingerprint and
// the read cannot disagree about whether last night backed the day. Sleep is dated
// by its WAKE day, so only a night dated `date` itself is last night; an older one
// reads as absent (LAST_NIGHT_MAX_AGE_DAYS).
function lastNightSleepsEnough(date: string): boolean {
  const lastNight = safe(() => latestSleep(LAST_NIGHT_MAX_AGE_DAYS, date), null);
  return (
    isLastNight(lastNight?.date ?? null, date) && lastNight?.total_min != null && Number(lastNight.total_min) >= 360
  );
}

function compactRecoveryCapacity(
  state: ReturnType<typeof dayPlanningSignalState> | null,
  date: string
): DailyDecisionSnapshot["recovery_capacity"] | null {
  const dim = state?.dimensions.recovery_capacity;
  if (!dim) return null;
  if (dim.status === "unknown" && dim.confidence === "none") return null;
  const fresh = (field: string) =>
    dim.evidence.some((item) => item.field === field && item.freshness !== "stale");
  return {
    status: dim.status,
    confidence: dim.confidence,
    fresh_hrv: fresh("hrv"),
    fresh_resting_hr: fresh("resting_hr"),
    fresh_sleep: fresh("sleep"),
    slept_enough: lastNightSleepsEnough(date),
  };
}

function compactSignalSupport(
  date: string,
  state: ReturnType<typeof dayPlanningSignalState> | null
): {
  signal_support?: DailyDecisionSignalSupport;
  recovery_capacity?: DailyDecisionSnapshot["recovery_capacity"];
  // Not a snapshot field — gather folds it into `lift_day_open.rest_grade`.
  posture_rest: boolean;
} {
  const driveState = safe(() => trainingDriveState(date), null);
  const drive: "push" | "steady" = driveState?.drive === "push" ? "push" : "steady";
  // The dated stance, with its own harm read: three clean days or it widens nothing.
  const pushStance: DailyDecisionSignalSupport["push_stance"] | undefined =
    drive === "push" && driveState?.stance
      ? {
          until: driveState.stance.until,
          // One source (push-stance-open.ts): the progression engine asks the same.
          harm_free: pushStanceHarmFree(date),
        }
      : undefined;
  const recovery_capacity = compactRecoveryCapacity(state, date) ?? undefined;
  const posture_rest = state?.action?.posture === "rest";
  if (!state) {
    if (drive === "steady") return { recovery_capacity, posture_rest };
    return {
      recovery_capacity,
      posture_rest,
      // The state BUILD failed — that is unknown, not benign. Fail closed: a
      // stamped fresh_brake keeps the caps conservative and the reach shut until
      // the signal state can actually be read again.
      signal_support: {
        training_drive: drive,
        backed: false,
        backed_by: [],
        training_directive: "proceed",
        fresh_brake: true,
        ...(pushStance ? { push_stance: pushStance } : {}),
      },
    };
  }
  const backed = state.action.support?.level === "backed";
  const backed_by = backed
    ? (Array.isArray(state.action.support?.fields) ? state.action.support.fields : [])
        .map((field) => text(field, 40))
        .filter((field): field is string => !!field)
        .slice(0, 8)
    : [];
  const rawDirective = state.action.directives?.training;
  const training_directive: DailyDecisionSignalSupport["training_directive"] =
    rawDirective === "hold_aggression" || rawDirective === "modify" || rawDirective === "recover"
      ? rawDirective
      : "proceed";
  const fresh_brake = hasFreshBrake(state.dimensions);
  if (drive === "steady" && !backed && training_directive === "proceed" && !fresh_brake) {
    return { recovery_capacity, posture_rest };
  }
  const advisoryOnly = fresh_brake && !safe(() => hasFreshDecidingBrake(state.dimensions), true);
  const decidingFields = safe(() => freshDecidingBrakeFields(state.dimensions), null);
  const readinessBrakeOnly =
    decidingFields != null &&
    decidingFields.includes("training_readiness") &&
    decidingFields.every(
      (field) =>
        field === "training_readiness" || MORNING_DOSE_POLICY.checkin_lift_tolerated_brakes.includes(field)
    );
  return {
    recovery_capacity,
    posture_rest,
    signal_support: {
      training_drive: drive,
      backed,
      backed_by,
      training_directive,
      fresh_brake,
      ...(fresh_brake && freshBrakesAreSoft(state) ? { soft_brake_only: true as const } : {}),
      ...(advisoryOnly ? { advisory_brake_only: true as const } : {}),
      ...(readinessBrakeOnly ? { readiness_brake_only: true as const } : {}),
      ...(pushStance ? { push_stance: pushStance } : {}),
    },
  };
}

// A fresh brake that may DECIDE a lifting day. An advisory-only board (the run-
// intensity caution) informs, never decides: it neither holds intensity through the
// rhythm license nor parks a reach. Missing support is no brake at all.
function decidingBrake(snapshot: DailyDecisionSnapshot): boolean {
  const support = snapshot.signal_support;
  return support?.fresh_brake === true && support.advisory_brake_only !== true;
}

// Is every fresh brake on the board one the athlete's own log may answer?
//
// Deliberately conservative in both directions. A brake carrying `safety_override`
// is a floor by construction, and ANY fresh caution or constraint on
// `health_constraints` — a symptom they reported, an injury window, a clinical hold
// — is the dimension whose whole job is to say "not this, not today". Neither is a
// rhythm the log can outvote, so one of either answers no for the whole board. What
// is left is the soft shape this exists for: the run-intensity caution, a
// consecutive-load caution, a schedule squeeze.
function freshBrakesAreSoft(state: ReturnType<typeof dayPlanningSignalState>): boolean {
  try {
    for (const dimension of Object.values(state.dimensions)) {
      for (const item of dimension.evidence) {
        if (item.freshness === "stale") continue;
        if (item.direction !== "caution" && item.direction !== "constraint") continue;
        if (item.safety_override === true) return false;
        if (item.dimension === "health_constraints") return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function hasUnstartedAdaptiveComposition(date: string): boolean {
  try {
    return !!db
      .prepare(
        `SELECT d.id
           FROM daily_session_compositions d
           JOIN sessions s ON s.id = d.session_id
          WHERE d.date = ? AND d.status = 'active' AND d.source = 'adaptive_plan'
            AND NOT EXISTS (SELECT 1 FROM logged_sets ls WHERE ls.session_id = s.id)
            AND NOT EXISTS (SELECT 1 FROM session_skips ss WHERE ss.session_id = s.id)
            AND s.finished_at IS NULL
            AND s.duration_min IS NULL
            AND NULLIF(TRIM(COALESCE(s.notes, '')), '') IS NULL
            AND s.soreness IS NULL
            AND s.performance IS NULL
            AND NULLIF(TRIM(COALESCE(s.joint_pain, '')), '') IS NULL
            AND NULLIF(TRIM(COALESCE(s.garmin_json, '')), '') IS NULL
          LIMIT 1`
      )
      .get(date);
  } catch {
    return false;
  }
}

const EMPTY_STRESS_DECISION: StressBudgetDecision = {
  code: null,
  reduced: [],
  excluded: [],
  rationale: null,
  soft: null,
  excluded_note: null,
};
const EMPTY_DOSE_DECISION: WeeklyDoseDecision = { dose: null, soft: null, rationale: null };

// The groups the stress budget reduced and no other rule did (stress-budget.ts
// `sole_reduced`), whether its rule holds their load, and — under a held load — the
// anchor lift the trim passes over, while its group is one only this rule reduced.
function stressSoleReduced(
  reduced: readonly string[],
  stressReduced: readonly string[],
  baseReduced: readonly string[],
  loadHeld: boolean,
  hold: { exercise: string; group: string | null } | null,
  // The standing eve's item scope (stress-budget.ts `scope` / `trim_exercises`), with each
  // named item's group so only the ones still in a sole group ride along.
  standingTrim: Array<{ exercise: string; group: string | null }> | null = null
): Pick<DailyDecisionStress, "sole_reduced" | "load_held" | "hold_exercise" | "scope" | "trim_exercises"> {
  const sole = stressReduced.filter((g) => reduced.includes(g) && !baseReduced.includes(g));
  if (!sole.length) return {};
  const trims = standingTrim
    ? [...new Set(standingTrim.filter((t) => t.group && sole.includes(t.group)).map((t) => t.exercise))]
    : null;
  return {
    sole_reduced: sole,
    ...(loadHeld ? { load_held: true as const } : {}),
    ...(loadHeld && hold && hold.group && sole.includes(hold.group) ? { hold_exercise: hold.exercise } : {}),
    ...(loadHeld && trims ? { scope: "standing" as const, trim_exercises: trims } : {}),
  };
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    const v = fn();
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

const CARDIO_LOAD_GROUPS: Array<{ re: RegExp; groups: string[] }> = [
  {
    re: /\b(?:run|running|jog|jogging|sprint|treadmill|trail run)\b/i,
    groups: ["quads", "hamstrings", "glutes", "calves"],
  },
  {
    re: /\b(?:ride|riding|bike|biking|cycle|cycling|spin)\b/i,
    groups: ["quads", "hamstrings", "glutes", "calves"],
  },
  { re: /\b(?:walk|walking|hike|hiking|ruck|rucking)\b/i, groups: ["quads", "hamstrings", "glutes", "calves"] },
  { re: /\b(?:elliptical|stair|stepper)\b/i, groups: ["quads", "hamstrings", "glutes", "calves"] },
  { re: /\b(?:row|rowing|erg)\b/i, groups: ["back", "hamstrings", "glutes"] },
  { re: /\b(?:swim|swimming)\b/i, groups: ["shoulders", "back", "chest"] },
];

// `true` means the named cardio mode loads a protected area, `false` means its
// canonical load groups certify it clear, and `null` means the label or area is
// too vague to certify. Stage 2 and Stage 3 share this exact conservative seam.
export function cardioPainRelevance(
  exercise: string | null | undefined,
  painAreas: Array<string | null | undefined>
): boolean | null {
  const label = String(exercise ?? "").trim();
  const areas = painAreas.map((area) => String(area ?? "").trim()).filter(Boolean);
  if (!label || !areas.length) return null;
  const load = CARDIO_LOAD_GROUPS.find((entry) => entry.re.test(label));
  if (!load) return null;
  for (const area of areas) {
    // An unclassified protective area makes certification impossible. Known
    // upper-body areas can still certify lower-body cardio safe (and vice versa).
    if (!muscleGroupsForPainArea(area).length) return null;
    if (
      load.groups.some((group) =>
        painAreaLoadsExercise(area, {
          name: label,
          muscle_group: group,
        })
      )
    ) {
      return true;
    }
  }
  return false;
}

function planItemLabel(item: any): string {
  const isCardio = String(item?.kind ?? "").toLowerCase() === "cardio";
  if (isCardio) return text(cardioPlanIdentity(item).movement_label, 120) ?? "Run";
  return text(item?.exercise, 120) ?? "";
}

// Groups an active/joint-pain injury excludes from loaded work today. Injury
// `areas` are body areas; joint pain maps through the shared JOINT_GROUP_MAP so
// "left knee" reduces quads/hams/calves the same way every other consumer sees.
function excludedGroups(snapshot: DailyDecisionSnapshot): { groups: string[]; jointGroups: string[] } {
  const injuryGroups: string[] = [];
  for (const inj of snapshot.constraints.injuries) {
    if ((inj.constraint_level ?? "protective") !== "protective") continue;
    for (const area of inj.areas) injuryGroups.push(...muscleGroupsForPainArea(area));
  }
  const jointText = snapshot.feedback?.joint_pain ?? null;
  const jointGroups: string[] = [];
  if (jointText) {
    // Reuse the movement-level relevance test on the plan items to find groups the
    // sore joint loads. Deterministic and conservative (unmapped text → nothing).
    for (const it of snapshot.plan_items) {
      if (it.muscle_group && painAreaLoadsExercise(jointText, { name: it.exercise, muscle_group: it.muscle_group })) {
        jointGroups.push(it.muscle_group);
      }
    }
    if (/knee/i.test(jointText)) jointGroups.push(...KNEE_GROUPS);
  }
  return { groups: dedupe(injuryGroups), jointGroups: dedupe(jointGroups) };
}

const PROGRESSION_REASON: Record<string, DailyDecisionReason> = {
  overload: "progression_overload",
  hold: "progression_hold",
  deload: "progression_deload",
  vary: "progression_vary",
  introduce: "progression_introduce",
};

const LOWER_BODY_GROUPS = new Set(["quads", "hamstrings", "glutes", "calves"]);

// Below this, the learned plan-complexity default prefers the simpler shape. The
// producer emits only 1 (hold) or 0.9 (ease) for this target and declares `max: 1`,
// so the threshold sits between those two rather than inventing a third position.
const PLAN_COMPLEXITY_SIMPLER_BELOW = 0.95;

// What a below-1 plan-complexity modifier MEANS: plan days kept going unfinished,
// and the athlete's own record is the evidence that the standard ask is more than
// the day holds. It joins `softenVolume` below, which is a cap on what Stage 3
// OFFERS (movements, working sets, sets per movement) — never a limit on what the
// athlete may then do. Nothing else about the day changes: not the kind, not the
// intensity cap, not a single hard constraint.
// Deliberately un-coerced: `Number.isFinite` on the raw value, so a stored envelope
// carrying a string where a number belongs reads as "nothing learned" rather than
// quietly steering the day.
function earnedSimplerDay(snapshot: DailyDecisionSnapshot): boolean {
  const scale = snapshot.personal_response?.plan_complexity;
  return Number.isFinite(scale) && (scale as number) < PLAN_COMPLEXITY_SIMPLER_BELOW;
}

// Athlete-facing (soft preferences surface in the session preview), so a set rather
// than one literal — a stable learning would otherwise print the same sentence every
// morning for weeks. Worded about the DAY rather than the person: adherence evidence
// lowers the ask, it never blames.
const PLAN_COMPLEXITY_EASE_DETAILS: readonly string[] = [
  "Recent fuller days haven't been fitting — keeping today simpler",
  "Keeping today's list short, the way recent weeks have actually run",
  "A simpler shape today; the longer days haven't been fitting lately",
];

// Train-anyway on a rest morning: keep the working load, leave the extra top set
// off, keep the clock shorter. Several phrasings because a stable input used to
// print one sentence every time they chose to train.
export const TRAIN_ANYWAY_REST_RATIONALE: readonly string[] = [
  "Training by choice — keep the working load, leave the extra top set off, and keep the session shorter.",
  "Training by choice — same working sets, no extra top set, and a shorter window.",
  "Training by choice — hold the working load, skip the extra top set, and keep it compact.",
  "Training by choice — keep what you usually lift, leave the extra top set off, and keep it shorter.",
];

// The sentence for a quiet morning the athlete's own log opened back up. It names
// what the day keeps (the plan's clock, the usual sets) AND what it still holds
// (the load, the extra top set), because a cap the athlete cannot see a reason for
// is the defect this arm exists to fix. Never a score, never a verdict on the run —
// the running caution keeps its own voice on the Brief.
export const LOG_BACKS_OPEN_DAY_RATIONALE: readonly string[] = [
  "Your recent sessions have backed this up, so today gets the plan's own length — same working load, no extra top set.",
  "The log says you've been handling this, so the clock stays the plan's rather than a short one; the load itself holds where it is.",
  "You've earned the full window here — today runs the plan's length at the usual working load, with the extra top set left off.",
  "Nothing in your recent sessions asks for a shorter day, so today keeps the plan's length; the weights stay where they were.",
];

// A precautionary trim the athlete's own log answered (volume-tolerance.ts): recent
// sessions carried every planned set at a held-or-rising load, so today keeps the plan's
// sets. Says what the log showed, never a number, never a promise of more work.
export const LOG_BACKS_FULL_SETS_DETAILS: readonly string[] = [
  "Your recent sessions carried every planned set, so that is no reason to trim today",
  "The full sets have been landing lately at a steady load, so they stay",
  "Recent sessions finished their planned sets without the weights slipping — the sets stay",
];

export const LOG_BACKS_FULL_SETS_RATIONALE: readonly string[] = [
  "Your recent sessions carried every planned set with the load holding, so today keeps the plan's full sets.",
  "The log shows the planned sets landing lately at a steady or rising load — today's card keeps all of them.",
  "You've been finishing the planned sets without the weights slipping, so nothing is trimmed from today's plan.",
];

// Train-anyway on a day the athlete asked for this session today: their sets stay, the
// load holds. A preview constraint line, so a set rather than one literal.
// The held dose's soft preference (`held_morning_dose`), one set per fact it asserts: the
// athlete's check-in over the readiness number; a morning dose that lightened the areas
// yesterday loaded; one that only holds the loads (nothing loaded yesterday is due).
export const HELD_DOSE_DETAILS: Readonly<Record<"checkin" | "morning_lighter" | "morning_held", readonly string[]>> = {
  checkin: [
    "Your check-in and the readiness number disagree — the session goes ahead with the loads held",
    "You feel better than the readiness number says, so the session stays on, loads held",
    "Your own report outweighs the readiness number today — the session goes ahead, held back",
  ],
  morning_lighter: [
    "This morning's readings ask for a held dose — loads stay put, yesterday's areas go lighter",
    "A held dose for this morning's readings: the loads hold and what yesterday worked goes lighter",
    "Loads held for this morning's readings, with the areas yesterday loaded kept lighter",
  ],
  morning_held: [
    "This morning's readings ask for a held dose — the loads stay put",
    "A held dose for this morning's readings: the loads hold where they are",
    "Loads held for this morning's readings; the plan's sets otherwise stand",
  ],
};

export const SAME_DAY_REQUEST_DETAILS: readonly string[] = [
  "You asked for this session today — your sets stay as you set them; the load holds",
  "Today's session is the one you asked for: every set you set stays, at the current load",
  "Built the way you asked today — the sets are yours, the weights stay where they are",
];
// …on a day whose intensity is open: the sets stand, and nothing claims the load holds.
export const SAME_DAY_REQUEST_OPEN_DETAILS: readonly string[] = [
  "You asked for these lifts today — they stay on, with the sets you set",
  "The lifts you asked for today keep their place and their sets",
  "Built around what you asked for today — those lifts and their sets stand",
];

// A lifting weekday whose morning run is already in. Names what is done and what is
// still due — never a verdict on the run, never a gate on the lifting.
export const LIFT_STILL_DUE_RATIONALE: readonly string[] = [
  "This morning's endurance is in; the lifting on today's plan is still yours to do.",
  "The endurance part of today is done — the strength session is still on the plan.",
  "The cardio is logged. Today's lifting is still waiting whenever you get to it.",
  "One half of the day is in — the lifting is still due.",
];

// The weekly lower exposure (owner ruling, 2026-09-23). The race build's own strength
// law is "heavy lower once a week"; these name the week, never a verdict on a morning.
export const WEEKLY_LOWER_EXPOSURE_RATIONALE: readonly [string, ...string[]] = [
  "Your legs haven't had a full session yet this week, so today's lower work keeps its sets and your usual weights.",
  "Heavy lower once a week is the plan, and this is the week's leg day — the squats and hinges stay whole.",
  "No full leg session has landed yet this week; today's lower lifts keep every set at the weights you've been using.",
  "This is where the week's heavy leg work lives, so the lower lifts stay on the card in full.",
];

// The week's LAST lower day, holding legs that are still carrying an earlier day's work
// at the weights they already move rather than dropping or moving them.
export const WEEKLY_LOWER_HELD_RATIONALE: readonly [string, ...string[]] = [
  "The legs are still carrying some earlier work, but this is the week's last leg day — keep every set, hold your usual weights.",
  "It's the only lower day left this week, so the leg work stays on the card: full sets, no heavier than you've been lifting.",
  "Legs are a little tired, and the week has no other leg day — the lifts hold at your working weights instead of dropping away.",
  "Last leg session of the week: hold the weights you know and keep the sets, rather than skipping the legs altogether.",
];

// Athlete-facing reach lines. A backed push morning is a reason to go after a
// little more inside the session, never a gate and never a score. Rotated so a
// stable input does not print one sentence for weeks.
export const REACH_PUSH_WHY: readonly [string, ...string[]] = [
  "You've earned a heavier look at this one today",
  "Recovery's backing you — take the top set if the bar moves fast",
  "Recent sessions have come back clean — today's a good day to reach a little",
  "You're carrying the work well — a heavier look fits today",
];
export const REACH_TRIMMED_WHY: readonly [string, ...string[]] = [
  "Fueling keeps today's reach to the working sets",
  "Eat a bit more and the heavier look can wait — the working sets still stand",
  "Today's reach stays with the working sets while fueling catches up",
  "The working sets are the reach today — fueling is still settling",
];

// A reach the athlete's own log backs (the rhythm license) rather than a wearable
// read. Worded about the sessions, never about a recovery the watch did not vouch for.
export const REACH_LOG_BACKED_WHY: readonly [string, ...string[]] = [
  "Your recent sessions have come back clean — today's a good day to reach a little",
  "The week's been landing well — a heavier look fits today",
  "You've been handling this rhythm — take the top set if the bar moves fast",
  "The last few days went in clean, so there's room to reach today",
];

// A reach the athlete's DATED push stance backs (no rated session or wearable read
// vouched, but the last three days came back clean and they asked to be pushed).
export const REACH_STANCE_WHY: readonly [string, ...string[]] = [
  "You asked to push, and the last few days came back clean — take the heavier look if the bar moves well",
  "Your call to push stands, and nothing from the last three days argues with it — a heavier top set fits",
  "You said there's more in you; the recent days agree — reach today if the warm-ups feel quick",
];

// Said on the card when the stance actually widened the day. `until` is plain words.
export const PUSH_STANCE_RATIONALE: ReadonlyArray<(until: string) => string> = [
  (until) => `You asked to be pushed through ${until} — today keeps its load and room to reach.`,
  (until) => `Your push runs through ${until}, so the stacked days stay a caveat and the load stays on.`,
  (until) => `Pushing until ${until}, as you asked — the same safety floors still stand under it.`,
];

const MONTH_WORDS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "90 minutes", "2 hours", "2½ hours" — a duration said the way a person says it.
function hoursWords(minutes: number): string {
  if (!(minutes >= 105)) return `${Math.round(minutes / 5) * 5} minutes`;
  const halves = Math.round(minutes / 30);
  const whole = Math.floor(halves / 2);
  return `${whole}${halves % 2 ? "½" : ""} hours`;
}

function monthDayWords(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  return `${MONTH_WORDS[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}`;
}

// Composition could not seat a distinct top set (the day is already at its
// item cap, the heavier look does not exceed the working weight, or no
// eligible host remains). The day is still a reach day — the working sets
// carry it. Athlete-facing, so a set rather than one literal.
export const REACH_NO_ROOM_WHY: readonly [string, ...string[]] = [
  "Today's reach lives in the working sets",
  "The working sets are the reach today",
  "Reach stays with the working sets today",
  "No extra top set today — the working sets still stand",
];

const EMPTY_REACH: DailyDecisionReach = { level: null, backed_by: [], why: "" };

const TRAIN_DAY_DEFAULT_MINUTES = 60;

function planDayDurationEstimate(snapshot: DailyDecisionSnapshot): number {
  const cardioMins = snapshot.plan_items
    .map((it) => (String(it.kind ?? "").toLowerCase() === "cardio" ? finite(it.target_duration_min) : null))
    .filter((n): n is number => n != null && n > 0);
  const hasStrength = snapshot.plan_items.some((it) => String(it.kind ?? "").toLowerCase() !== "cardio");
  if (hasStrength) return TRAIN_DAY_DEFAULT_MINUTES;
  if (cardioMins.length) return Math.round(cardioMins.reduce((a, b) => a + b, 0));
  return TRAIN_DAY_DEFAULT_MINUTES;
}

// Early-out only: if the first plan item's group is already saturated, do not
// license a reach. Composition re-checks the ACTUAL surviving host (the first
// plan item may have been excluded) and refuses a host with no group.
function mainLiftGroup(snapshot: DailyDecisionSnapshot): string | null {
  for (const item of snapshot.plan_items) {
    if (String(item.kind ?? "").toLowerCase() === "cardio") continue;
    if (String(item.mode ?? "").toLowerCase() === "timed") continue;
    const group = item.muscle_group ? String(item.muscle_group).toLowerCase() : "";
    if (group) return group;
  }
  return null;
}

// `deep` is the deeply saturated groups only. A SHALLOW saturation on the main lift's
// group does not park the whole day's reach: that lift holds, and composition seats
// the challenge on the first eligible compound that is not carrying work. `logBacked`
// is the rhythm license — the athlete's own week, clean for three days, no deciding
// brake — which backs a reach the way a supportive wearable read does.
function resolveReach(
  snapshot: DailyDecisionSnapshot,
  kind: DailyDecisionKind,
  deep: ReadonlySet<string>,
  logBacked: boolean,
  // A dated push stance in force with three clean days and no deciding brake (the
  // caller's `stanceOpen`). It backs a reach like the rhythm license does, lets the
  // challenge seat on the next moving compound when the main lift's group is still
  // deeply recovering (composition still refuses every saturated host), and licenses
  // PUSH_STANCE_REACH_HOSTS top sets.
  stanceOpen = false
): { reach: DailyDecisionReach; trimmed: boolean } {
  const support = snapshot.signal_support;
  if (!support || kind !== "train") return { reach: EMPTY_REACH, trimmed: false };
  if (support.training_drive !== "push") return { reach: EMPTY_REACH, trimmed: false };
  // A held morning dose (morning-dose.ts) never carries a reach.
  if (snapshot.day_read.held_dose != null) return { reach: EMPTY_REACH, trimmed: false };
  // An advisory-only board (a finding about RUNS) informs a lifting day; it does not
  // park its reach. A deciding brake still does.
  if (decidingBrake(snapshot)) return { reach: EMPTY_REACH, trimmed: false };
  const capacity = snapshot.recovery_capacity;
  const capacityBacked = supportiveCapacityBacksDay({
    status: capacity?.status,
    confidence: capacity?.confidence,
    freshHrv: capacity?.fresh_hrv === true,
    freshRestingHr: capacity?.fresh_resting_hr === true,
    freshSleep: capacity?.fresh_sleep === true,
    sleptEnough: capacity?.slept_enough === true,
    freshBrake: support.fresh_brake,
    trainingDirective: support.training_directive,
  });
  if (!support.backed && !capacityBacked && !logBacked && !stanceOpen) return { reach: EMPTY_REACH, trimmed: false };
  const directive = support.training_directive;
  if (support.backed) {
    if (directive !== "proceed" && directive !== "hold_aggression") return { reach: EMPTY_REACH, trimmed: false };
  } else if (directive !== "proceed") {
    return { reach: EMPTY_REACH, trimmed: false };
  }
  const mainGroup = mainLiftGroup(snapshot);
  if (mainGroup && deep.has(mainGroup) && !stanceOpen) return { reach: EMPTY_REACH, trimmed: false };
  const byLog = !support.backed && !capacityBacked;
  // Only the stance backs it: the athlete's word over three clean days, said as such.
  const byStance = byLog && !logBacked && stanceOpen;
  const backed_by = support.backed
    ? Array.isArray(support.backed_by)
      ? support.backed_by.filter((field) => typeof field === "string" && field.trim()).slice(0, 8)
      : []
    : byStance
      ? ["push_stance", "training_log"]
      : byLog
        ? ["training_log"]
        : ["recovery_capacity"];
  const trimmed = support.backed && directive === "hold_aggression";
  return {
    reach: {
      level: "push",
      backed_by,
      why: trimmed
        ? pickDayVariant(REACH_TRIMMED_WHY, snapshot.date, "daily_decision:reach_trimmed")
        : byStance
          ? pickDayVariant(REACH_STANCE_WHY, snapshot.date, "daily_decision:reach_stance")
          : byLog
            ? pickDayVariant(REACH_LOG_BACKED_WHY, snapshot.date, "daily_decision:reach_log")
            : pickDayVariant(REACH_PUSH_WHY, snapshot.date, "daily_decision:reach"),
      // A fueling-trimmed reach keeps the working sets only; a second host would be a
      // second thing fueling just said to wait on.
      ...(stanceOpen && !trimmed ? { hosts: PUSH_STANCE_REACH_HOSTS } : {}),
    },
    trimmed,
  };
}

type CompactTrainingIntent = {
  endurance_role: EnduranceRole;
  priorities: TrainingPriority[];
  source: "explicit" | "derived";
};

function compactTrainingIntent(
  value: DailyDecisionSnapshot["training_intent"] | null | undefined
): CompactTrainingIntent {
  // Absent field (pure unit fixtures): no soft intent bias. Live gather always
  // stamps a full view via getTrainingIntent().
  if (!value || typeof value !== "object") {
    return { endurance_role: "none", priorities: [], source: "derived" };
  }
  const role = String(value.endurance_role ?? "none").toLowerCase() as EnduranceRole;
  const endurance_role: EnduranceRole =
    role === "supporting" || role === "co_primary" || role === "primary" || role === "none" ? role : "none";
  const priorities: TrainingPriority[] = [];
  for (const raw of Array.isArray(value.priorities) ? value.priorities : []) {
    const p = String(raw ?? "")
      .trim()
      .toLowerCase() as TrainingPriority;
    if (
      (p === "longevity" || p === "muscle" || p === "leanness" || p === "strength" || p === "endurance") &&
      !priorities.includes(p)
    ) {
      priorities.push(p);
    }
    if (priorities.length >= 5) break;
  }
  return {
    endurance_role,
    priorities,
    source: value.source === "explicit" ? "explicit" : "derived",
  };
}

// The caveat's words for the stacked-days count. The count (day-read.ts, `consec`) is of
// LOADING days — a day dayLoad grades hard or moderate (a strength-led week also counts
// moderate lifting and genuinely hard cardio); an easy or recovery day, including a short
// easy run, breaks it BY DESIGN, one rule for every day. The lookback is bounded at ten
// days, so a count that reached the bound is "at least" that many, never exactly it.
const STACKED_DAYS_LOOKBACK = 10; // = the `back <= 10` walk in day-read.ts
function consecutiveDaysDetail(days: number): string {
  return days >= STACKED_DAYS_LOOKBACK
    ? `${STACKED_DAYS_LOOKBACK} or more hard or moderate training days in a row`
    : `${days} hard or moderate training days in a row`;
}

// The pure decision. A bounded snapshot in, a versioned reason-coded envelope
// out. Deterministic apart from `generated_at` (which is excluded from the
// fingerprint), so the same snapshot always produces the same fingerprint AND
// the same decision content.
export function buildDailySessionDecision(
  snapshot: DailyDecisionSnapshot,
  opts: { now?: string } = {}
): DailyDecisionEnvelope {
  const fingerprint = dailyDecisionFingerprint(snapshot);
  const precedence: DailyDecisionReason[] = [];
  const hard: Array<{ code: DailyDecisionReason; detail: string }> = [];
  const soft: Array<{ code: DailyDecisionReason; detail: string }> = [];
  const rationale: Array<{ code: DailyDecisionReason; text: string }> = [];
  const fire = (list: DailyDecisionReason[], code: DailyDecisionReason) => {
    if (!list.includes(code)) list.push(code);
  };

  // ---- Precedence 2: injury / joint pain / equipment (hard exclusions) ----
  const { groups: injuryGroups, jointGroups } = excludedGroups(snapshot);
  const protectiveExclusions = snapshot.constraints.injuries
    .filter((injury) => (injury.constraint_level ?? "protective") === "protective")
    .map((injury) => ({
      areas: dedupe(injury.areas).slice(0, 12),
      exercises: dedupe(injury.exercises).slice(0, 12),
    }));
  for (const inj of snapshot.constraints.injuries) {
    if ((inj.constraint_level ?? "protective") === "protective") {
      hard.push({ code: "injury_exclusion", detail: `Working around ${inj.title}` });
      fire(precedence, "injury_exclusion");
    } else {
      soft.push({ code: "injury_recheck", detail: `Recheck ${inj.title} on the affected movement` });
      fire(precedence, "injury_recheck");
    }
  }
  if (snapshot.feedback?.joint_pain) {
    soft.push({ code: "joint_pain_reduce", detail: `Reported ${snapshot.feedback.joint_pain}` });
    fire(precedence, "joint_pain_reduce");
  }
  if (snapshot.request.equipment) {
    const capability = parseEquipmentCapability(snapshot.request.equipment);
    if (capability.recognized) {
      hard.push({ code: "equipment_limited", detail: `Only what ${snapshot.request.equipment} allows` });
      fire(precedence, "equipment_limited");
    }
  } else if (snapshot.on_hand?.capability.restricted) {
    const { capability } = snapshot.on_hand;
    hard.push({
      code: "equipment_limited",
      detail: capability.allowed.length
        ? `Built on ${equipmentWords(capability.allowed)}`
        : `Built without ${equipmentWords(capability.prohibited)}`,
    });
    fire(precedence, "equipment_limited");
  }

  // ---- Precedence 3: recovery / soreness / illness / travel / consecutive ----
  // KIND itself comes from the already-tested dayRead; here we record WHY and set
  // caps. An explicit "train anyway" override still wins the kind below.
  //
  // ONE exception (owner ruling, 2026-09-23): a morning run on a lifting weekday. The
  // endurance is in and the lifting is still undone, so the quiet read that followed
  // the run — "something's already on the board", the stack of days — is about the
  // run, and the plan day is still due. Only a read that stands on its own (a rest-
  // grade morning, a rest posture, the athlete's own word; `lift_day_open.rest_grade`)
  // or an illness window keeps the day quiet. The reopened day is still bounded: its
  // intensity holds unless the rhythm license below opens it.
  const liftStillDue =
    snapshot.lift_day_open != null &&
    snapshot.lift_day_open.rest_grade !== true &&
    !snapshot.constraints.illness &&
    snapshot.day_read.kind !== "train";
  const baseKind: DailyDecisionKind = (() => {
    if (liftStillDue) return "train";
    const k = snapshot.day_read.kind;
    if (k === "rest") return "rest";
    if (k === "easy") return "easy";
    if (k === "done") return "rest";
    return "train";
  })();
  if (liftStillDue) {
    fire(precedence, "lift_still_due_after_endurance");
    soft.push({
      code: "lift_still_due_after_endurance",
      detail: `Today's ${snapshot.lift_day_open?.after ?? "endurance"} is in — the lifting is still due`,
    });
  }
  const highSoreness =
    (snapshot.feedback?.soreness != null && snapshot.feedback.soreness >= 4) ||
    (snapshot.checkin?.soreness != null && snapshot.checkin.soreness >= 4);
  const readiness = effectiveRecoveryReadiness(snapshot);
  // Caps may open (soreness routes rather than softens; train-anyway volume
  // stays normal) only on a day that is actually open: no fresh brake, training
  // still `proceed`, and — for soreness — recovery_capacity already supportive.
  // A missing signal_support is treated as open so pure unit fixtures that
  // never stamped one keep their existing answers.
  const capsMayOpen =
    snapshot.signal_support?.fresh_brake !== true &&
    (snapshot.signal_support?.training_directive == null ||
      snapshot.signal_support.training_directive === "proceed");
  // Soreness is a ROUTING signal: the muscle envelope already rotates away from
  // the sore groups. It only skips the whole-day ease when the morning is
  // actually open AND recovery_capacity is supportive. A fresh brake or a
  // non-proceed directive keeps volume reduced even if capacity reads well.
  const sorenessRoutes =
    highSoreness && capsMayOpen && snapshot.recovery_capacity?.status === "supportive";
  const sorenessSoftensDay = highSoreness && !sorenessRoutes;
  const lowPerformance =
    snapshot.feedback?.performance != null &&
    snapshot.feedback.performance <= 2 &&
    snapshot.feedback.log_contradicts_low_rating !== true;
  const repeatedUnder = lowPerformance && Number(snapshot.feedback?.low_performance_count ?? 1) >= 2;
  if (readiness === "low") {
    fire(precedence, baseKind === "rest" ? "low_recovery_rest" : "low_recovery_easy");
    soft.push({
      code: baseKind === "rest" ? "low_recovery_rest" : "low_recovery_easy",
      detail: "Recovery is running low",
    });
  }
  if (highSoreness) {
    fire(precedence, "high_soreness");
    soft.push({ code: "high_soreness", detail: "Elevated soreness reported" });
  }
  if (repeatedUnder) {
    fire(precedence, "repeated_underperformance");
    soft.push({ code: "repeated_underperformance", detail: "Recent sessions felt underpowered" });
  } else if (lowPerformance) {
    fire(precedence, "recent_underperformance");
    soft.push({ code: "recent_underperformance", detail: "The latest session felt underpowered" });
  }
  if (snapshot.constraints.illness) {
    fire(precedence, "illness_window");
    soft.push({ code: "illness_window", detail: "Feeling-under-the-weather window" });
  }
  if (snapshot.constraints.travel) {
    fire(precedence, "travel_window");
    soft.push({ code: "travel_window", detail: "Traveling — keep it portable" });
  }
  const consecutive = snapshot.day_read.consecutive_training_days ?? 0;
  if (consecutive >= 3) {
    fire(precedence, "consecutive_training_days");
    soft.push({ code: "consecutive_training_days", detail: consecutiveDaysDetail(consecutive) });
  }
  // ---- the stack IS the week (owner ruling, 2026-09-23) ----
  // An athlete who lifts Monday to Friday and runs the weekend is "consecutive" every
  // single morning, so a count of days in a row held intensity on almost every day of
  // their plan. When the stack is their own stated (or observed) week, nothing in the
  // last three days says it cost them, and no deciding brake is on the board, the count
  // stays a caveat. It never opens anything a genuine signal holds — readiness, soreness,
  // an underpowered session, a deload, a recovery cycle each keep their own cap below.
  const rhythm = snapshot.stated_rhythm;
  const rhythmLicensed =
    rhythm != null && rhythm.streak_on_rhythm === true && rhythm.recent_harm_free === true && !decidingBrake(snapshot);
  // ---- the athlete's DATED push stance (training-drive.ts) ----
  // "I can push harder than this" is the athlete's word, and it is bounded the way the
  // rhythm license is: three harm-free days, no deciding brake, and a run of days under
  // the stance's own ceiling (seven, not five). Inside those it plays the rhythm
  // license's part — a stack is not double-day pressure, a soft preference (longevity's
  // calmer dose, the reopened lift after a morning run) no longer holds the load — and
  // it widens the reach below. Every signal hold (readiness, soreness, an underpowered
  // session, a deload, a recovery cycle, train-anyway from rest) keeps its own cap.
  const stance = snapshot.signal_support?.training_drive === "push" ? snapshot.signal_support.push_stance : undefined;
  // Inside the post-race recovery window (stress-budget.ts `race_recovery`) the stance
  // never widens anything: the days after a race are a deliberately lighter dose.
  const postRaceRecovery = snapshot.stress_budget?.race_recovery != null;
  const stanceOpen =
    !postRaceRecovery &&
    stance != null &&
    stance.harm_free === true &&
    !decidingBrake(snapshot) &&
    consecutive < PUSH_STANCE_CONSEC_CEILING;
  const stackLicensed = rhythmLicensed || stanceOpen;
  // ---- …but never over today's own hard or longest run (review, 2026-10-06) ----
  // Both licenses read harm off CLOSED days (three harm-free days, a stance's harm read),
  // and this morning's run cannot be harm evidence until tomorrow morning says what it
  // cost. So a run graded hard on the personal model, or a new longest, keeps the lift
  // reopened after it at a held load whatever licenses the stack. The leg reduction
  // lists (today's loaded groups, the acute gate) stand exactly as before; this adds the
  // load hold on top of them, never in place of them.
  // The hold belongs to the open lift, not to how the read got there: an ordinary
  // morning leaves the read at `train` with the lift still open (liftStillDue is only
  // the quiet read REOPENED), and the hard run or long ride before it is the same fact.
  const liftOpenAfterEndurance =
    snapshot.lift_day_open != null &&
    snapshot.lift_day_open.rest_grade !== true &&
    !snapshot.constraints.illness &&
    (liftStillDue || snapshot.day_read.kind === "train");
  const outingHeavy = liftOpenAfterEndurance ? (snapshot.lift_day_open?.outing_heavy ?? null) : null;
  const morningRunHeavy =
    liftOpenAfterEndurance && (snapshot.lift_day_open?.run_heavy != null || outingHeavy != null);
  if (outingHeavy) {
    fire(precedence, "endurance_outing_holds_load");
    soft.push({
      code: "endurance_outing_holds_load",
      // A hand log with a distance and no time has no minutes to say.
      detail:
        outingHeavy.minutes >= 20
          ? `About ${hoursWords(outingHeavy.minutes)} of ${outingHeavy.label} is already in today — the lifting holds its load`
          : `A long ${outingHeavy.label} is already in today — the lifting holds its load`,
    });
  }
  if (liftOpenAfterEndurance && snapshot.lift_day_open?.run_heavy != null) {
    fire(precedence, "morning_run_holds_load");
    soft.push({
      code: "morning_run_holds_load",
      detail:
        snapshot.lift_day_open?.run_heavy === "longest"
          ? "This morning's run was your longest in months — the lifting holds its load today"
          : "This morning's run was a hard one — the lifting holds its load today",
    });
  }
  if (rhythmLicensed && consecutive >= 2) {
    fire(precedence, "stated_rhythm_clean");
    soft.push({
      code: "stated_rhythm_clean",
      detail: "These days in a row are your own week, and they've come back clean",
    });
  }

  // ---- THE LOG ANSWERS A SOFT BRAKE (owner ruling, 2026-09-02) ----
  //
  // `capsMayOpen` treats every training directive alike, so the run-intensity
  // caution — a finding about RUNS — capped a lifting session at forty minutes with
  // reduced volume on an athlete who had trained through four straight quiet
  // mornings and set five new bests doing it. The repo's own law is that a completed
  // log outranks a felt rating (sessionLogContradictsLowRating); this is that law
  // reaching the envelope's clock.
  //
  // It opens exactly one thing — the DURATION and the volume — and only from an EASY
  // baseline, only when the brake is soft (nothing clinical, nothing carrying a
  // safety override, no symptom or injury on the board), and only when the athlete's
  // own log backs it: two mornings already trained through without cost, or a new
  // best inside the week. Intensity stays held, the reach stays parked, and every
  // safety floor in this file is checked FIRST rather than exempted — a rest
  // baseline, a rest-grade readiness reading, illness, travel, a symptom or injury, a
  // recovery cycle or reduced week, high soreness, an underpowered session all keep
  // the cap exactly as they had it.
  const brakeIsSoft =
    snapshot.signal_support?.soft_brake_only === true &&
    snapshot.signal_support?.training_directive !== "modify" &&
    snapshot.signal_support?.training_directive !== "recover";
  const logBacksTheDay =
    Number(snapshot.quiet_override_evidence?.overridden_mornings ?? 0) >= 2 ||
    Number(snapshot.quiet_override_evidence?.prs_7d ?? 0) >= 1;
  const quietDayOpensOnEvidence =
    baseKind === "easy" &&
    !capsMayOpen &&
    brakeIsSoft &&
    logBacksTheDay &&
    // BOTH readings, not just the effective one: `effectiveRecoveryReadiness` lets a
    // supportive capacity read a low number as moderate, and a rest-grade reading is
    // a floor no amount of corroboration downgrades.
    readiness !== "low" &&
    snapshot.recovery.readiness !== "low" &&
    !highSoreness &&
    !lowPerformance &&
    !snapshot.constraints.illness &&
    !snapshot.constraints.travel &&
    snapshot.constraints.injuries.length === 0 &&
    !snapshot.feedback?.joint_pain &&
    snapshot.recovery_cycle == null &&
    snapshot.day_read.recovery_week !== true;

  // ---- Athlete override (docs §7: wins unless a hard safety bound) ----
  let kind = baseKind;
  const override = (snapshot.request.override ?? "").toLowerCase();
  const trainAnyway = snapshot.request.train_anyway === true || isTrainIntentOverride(override);
  let durationOverrideOnly = false;
  // The evidence arm above only ever applies to an athlete who actually chose to train.
  const quietDayOpened = trainAnyway && quietDayOpensOnEvidence;
  if (trainAnyway) {
    kind = "train";
    fire(precedence, "athlete_override");
    soft.push({ code: "athlete_override", detail: "You chose to train — recovery bounds still apply" });
    rationale.push({
      code: "athlete_override",
      text:
        baseKind === "rest"
          ? pickDayVariant(TRAIN_ANYWAY_REST_RATIONALE, snapshot.date, "daily_decision:train_anyway_rest")
          : "Training by choice — today's safety context still shapes the session.",
    });
    if (quietDayOpened) {
      fire(precedence, "log_backs_open_day");
      soft.push({ code: "log_backs_open_day", detail: "Your recent sessions back the full clock" });
      rationale.push({
        code: "log_backs_open_day",
        text: pickDayVariant(LOG_BACKS_OPEN_DAY_RATIONALE, snapshot.date, "daily_decision:log_backs_open_day"),
      });
    }
    // (The session they asked for today is said below, once the caps are known — on any
    // card, train-anyway or not.)
  } else if (override) {
    if (isTrainIntentOverride(override)) {
      kind = "train";
      fire(precedence, "athlete_override");
      soft.push({ code: "athlete_override", detail: "You asked to train — kept it conservative" });
    } else if (/\b(rest|off|skip|recover)\b/.test(override)) {
      kind = "rest";
      fire(precedence, "athlete_override");
      soft.push({ code: "athlete_override", detail: "You asked to rest today" });
    } else if (/\b(easy|light|tired|rough|short|quick|busy)\b/.test(override)) {
      if (/\b(short|quick|busy|time)\b/.test(override) && !/\b(easy|light|tired|rough)\b/.test(override)) {
        durationOverrideOnly = true;
      } else if (kind === "train") {
        kind = "easy";
      }
      fire(precedence, "athlete_override");
      soft.push({ code: "athlete_override", detail: "You flagged less capacity today" });
    }
  }

  // ---- Soft training-intent view (never overrides hard recovery / injury / rest) ----
  const trainingIntent = compactTrainingIntent(snapshot.training_intent);
  const priorities = trainingIntent.priorities;
  const earlyPriorities = priorities.slice(0, 2);
  const strengthHighPriority =
    earlyPriorities.includes("muscle") ||
    earlyPriorities.includes("strength") ||
    priorities[0] === "muscle" ||
    priorities[0] === "strength";
  const longevityLeads = priorities[0] === "longevity";
  const enduranceLeads =
    trainingIntent.endurance_role === "primary" || trainingIntent.endurance_role === "co_primary";
  const enduranceSupporting = trainingIntent.endurance_role === "supporting";
  const enduranceNone = trainingIntent.endurance_role === "none";
  const openKeyRun =
    snapshot.open_key_run &&
    (snapshot.open_key_run.kind === "quality" || snapshot.open_key_run.kind === "long") &&
    /^\d{4}-\d{2}-\d{2}$/.test(snapshot.open_key_run.suggested_date)
      ? snapshot.open_key_run
      : null;
  const tomorrow = addDaysISO(snapshot.date, 1);
  const hasRelevantOpenKeyRun =
    openKeyRun != null &&
    (openKeyRun.suggested_date === snapshot.date ||
      (tomorrow != null && openKeyRun.suggested_date === tomorrow));
  const hardLowerOnPlan = snapshot.plan_items.some(
    (it) =>
      String(it.kind ?? "").toLowerCase() !== "cardio" &&
      !!it.muscle_group &&
      LOWER_BODY_GROUPS.has(String(it.muscle_group).toLowerCase())
  );

  // ---- one genuinely loaded lower exposure a week (owner ruling, 2026-09-23) ----
  // "Heavy lower once a week" (the race build's strength law). A hybrid week lands every
  // lower day the morning after a run, and each morning alone had a reason to lighten
  // or move the legs, so a whole week could pass with no full leg session. On the week's
  // next lower day, while none has landed (`weekly_lower`), the leg items are not reduced
  // and not moved for an EARLIER day's shallow residual or a key-run conflict. What still
  // applies is everything that is news about the body: a deep residual (except on the
  // last chance, below), work done THIS morning, and — standing the guarantee down
  // entirely — a deciding fresh brake, low or rest-grade readiness, high soreness,
  // illness, a lower-body injury, symptom or joint pain, a deload or recovery cycle.
  //
  // On the week's LAST lower day the guarantee also covers a deep residual from an
  // earlier day: those groups HOLD (logged load, full sets) instead of being reduced or
  // moved (`muscles.week_held`), because the alternative is a week with no legs at all.
  const heavyLowerOnPlan = snapshot.plan_items.some(
    (it) =>
      String(it.kind ?? "").toLowerCase() !== "cardio" &&
      !!it.muscle_group &&
      HEAVY_LOWER_GROUPS.has(String(it.muscle_group).toLowerCase())
  );
  const lowerPlanItems = snapshot.plan_items.filter(
    (it) =>
      String(it.kind ?? "").toLowerCase() !== "cardio" &&
      !!it.muscle_group &&
      LOWER_BODY_GROUPS.has(String(it.muscle_group).toLowerCase())
  );
  const lowerHurts =
    [...injuryGroups, ...jointGroups].some((g) => LOWER_BODY_GROUPS.has(String(g).toLowerCase())) ||
    snapshot.constraints.injuries.some((injury) =>
      injury.exercises.some((exercise) =>
        lowerPlanItems.some((it) => it.exercise.toLowerCase() === String(exercise).toLowerCase())
      )
    );
  const lowerSafetyFloor =
    decidingBrake(snapshot) ||
    readiness === "low" ||
    snapshot.recovery.readiness === "low" ||
    highSoreness ||
    snapshot.constraints.illness ||
    lowerHurts ||
    snapshot.recovery_cycle != null ||
    snapshot.day_read.recovery_week ||
    snapshot.program.mesocycle_phase === "deload" ||
    snapshot.program.mesocycle_phase === "recovery";
  // Taper and race week stand the guarantee down: the race build's own law for those
  // weeks is light legs, then legs off (stress-budget.ts).
  const lowerWeekHolds =
    snapshot.weekly_lower != null &&
    kind === "train" &&
    heavyLowerOnPlan &&
    !lowerSafetyFloor &&
    !stressBudgetSuspendsWeeklyLower(snapshot.stress_budget);
  const loadedTodayGroup = (group: string) =>
    snapshot.muscle_load.some((m) => m.group === group && m.saturated && m.days_ago === 0);
  // The groups held rather than reduced on the last chance: the day's lower groups,
  // never one loaded this morning (the run-morning law keeps its authority).
  const weekHeldGroups = new Set<string>(
    lowerWeekHolds && snapshot.weekly_lower?.last_chance === true
      ? lowerPlanItems.map((it) => String(it.muscle_group).toLowerCase()).filter((g) => !loadedTodayGroup(g))
      : []
  );

  // ---- Precedence 4: recent endurance load vs conflicting lower-body work ----
  // Physiological soft reduction always applies when recent heavy cardio loaded
  // the legs. Role only changes narrative and whether an open quality-run
  // opening soft-protects legs (primary/co_primary) vs yielding to strength
  // (supporting). Role "none" never invents co-primary quality-run obligations.
  // Physiologically, "loaded the legs" is the acute gate's question, not a second
  // one: a heavy MUSCULAR dose whose leg region the gate still reads saturated. Any
  // hard effort in three days used to fire this, which for an athlete who runs most
  // days stripped every Lower card of its lower lifts.
  //
  // And "loaded" means DEEP (owner ruling, 2026-09-23): a leg group just over its own
  // bar from an earlier day's run is the ordinary hybrid week, and it holds load in
  // place rather than losing sets. Two shapes still reduce: a deep residual, and heavy
  // endurance done THIS morning (the run-morning law) — unless today is the athlete's
  // own stated stack (a run day AND a lift day of their week), where the legs hold at
  // load instead.
  const enduranceReduced: string[] = [];
  const saturatedGroups = new Set(snapshot.muscle_load.filter((m) => m.saturated).map((m) => m.group));
  const deepGroups = new Set(snapshot.muscle_load.filter((m) => m.saturated && m.deep === true).map((m) => m.group));
  const statedStack = rhythm?.run_day === true && rhythm?.lift_day === true;
  const heavyEndurance = snapshot.endurance.filter((e) => e.load === "heavy");
  for (const e of heavyEndurance) {
    for (const region of e.regions) {
      const group = region.toLowerCase();
      if (!LOWER_BODY_GROUPS.has(group) || !saturatedGroups.has(group)) continue;
      if (weekHeldGroups.has(group)) continue;
      if (deepGroups.has(group) || (e.days_ago === 0 && !statedStack)) enduranceReduced.push(group);
    }
  }
  // Soft key-run protect: primary/co_primary with an open quality cardio opening
  // and hard lower on the same template — prefer protecting the key-run slot.
  // Never on the week's protected lower day: a run that has not happened yet does not
  // take the week's only full leg session from it.
  let keyRunProtect = false;
  if (enduranceLeads && hasRelevantOpenKeyRun && hardLowerOnPlan && kind !== "rest" && !lowerWeekHolds) {
    keyRunProtect = true;
    for (const it of snapshot.plan_items) {
      const group = it.muscle_group ? String(it.muscle_group).toLowerCase() : "";
      if (String(it.kind ?? "").toLowerCase() !== "cardio" && group && LOWER_BODY_GROUPS.has(group)) {
        enduranceReduced.push(group);
      }
    }
  }
  // Intent athlete-facing lines are buffered so primary_rationale (rationale[0])
  // stays the template / kind read — soft bias must not steal the headline.
  const intentRationale: Array<{ code: DailyDecisionReason; text: string }> = [];

  // ---- the week's stress budget for the legs (stress-budget.ts) ----
  // A race build's taper and race week, and the eve of a placed key run, speak through
  // the same muscle lists every other rule does: the groups it names join `reduced` or
  // `excluded` below. It is handed the weekly lower guarantee and the lower safety floor
  // so it can stand aside for both. Fail-soft: a problem in the rule never costs the
  // day its decision.
  const stressAnchorItem = snapshot.plan_items.find(
    (it) =>
      String(it.kind ?? "").toLowerCase() !== "cardio" &&
      planItemEffectTier(it) === PLAN_ITEM_EFFECT_TIER.primary
  );
  const stress = safe(
    () =>
      stressBudgetDecision(snapshot.stress_budget, {
        date: snapshot.date,
        kind,
        baseKind,
        trainAnyway,
        lowerWeekHolds,
        weekHeldGroups,
        lowerSafetyFloor,
        anchor: stressAnchorItem
          ? { exercise: stressAnchorItem.exercise, muscle_group: stressAnchorItem.muscle_group }
          : null,
        planItems: snapshot.plan_items,
        injuryExcluded: dedupe([...injuryGroups, ...jointGroups]),
        enduranceRole: trainingIntent.endurance_role,
        snapshot,
      }),
    EMPTY_STRESS_DECISION
  );
  // The anchor lift a key-run eve's trim passes over (stress-budget.ts `hold_exercise`):
  // it keeps its own progression, while its group reads reduced only for the others.
  const stressHold =
    stress.code && stress.hold_exercise && stressAnchorItem
      ? {
          exercise: stress.hold_exercise,
          group: stressAnchorItem.muscle_group ? String(stressAnchorItem.muscle_group).toLowerCase() : null,
        }
      : null;
  const stressReduced = dedupe(stress.code ? stress.reduced.map((g) => String(g).toLowerCase()) : []);
  const stressExcluded = dedupe(stress.code ? stress.excluded.map((g) => String(g).toLowerCase()) : []);
  // The STANDING eve is item-scoped (stress-budget.ts `trim_exercises`): only the named
  // accessories lose a set; every other item in a group only this rule reduced — an RDL
  // beside the leg curl — is passed over exactly like the anchor (`stressHold`).
  const stressStandingTrim =
    stress.code && stress.scope === "standing" && Array.isArray(stress.trim_exercises)
      ? stress.trim_exercises.map((name) => {
          const item = snapshot.plan_items.find((it) => it.exercise.toLowerCase() === String(name).toLowerCase());
          return {
            exercise: String(name),
            group: item?.muscle_group ? String(item.muscle_group).toLowerCase() : null,
          };
        })
      : null;
  const stressTrimNames = stressStandingTrim ? new Set(stressStandingTrim.map((t) => t.exercise.toLowerCase())) : null;
  if (stress.code && (stressReduced.length || stressExcluded.length)) {
    fire(precedence, stress.code);
    if (stress.soft) soft.push({ code: stress.code, detail: stress.soft });
    if (stress.rationale) intentRationale.push({ code: stress.code, text: stress.rationale });
  }
  // The weekly heavy lower anchor guard is a reason of its own: the eve spoke, and these
  // groups kept every set because today is the week's last heavy lower exposure.
  const stressGuardGroups =
    stress.code && stress.guard && Array.isArray(stress.guard_groups) && stress.guard_groups.length
      ? dedupe(stress.guard_groups.map((g) => String(g).toLowerCase()))
      : [];
  if (stressGuardGroups.length && (stressReduced.length || stressExcluded.length)) {
    fire(precedence, "weekly_heavy_anchor_kept");
    soft.push({
      code: "weekly_heavy_anchor_kept",
      detail: `The week's last heavy lower exposure keeps every set (${stressGuardGroups.join(", ")}) on the eve of the key run`,
    });
  }

  if (enduranceReduced.length) {
    fire(precedence, "endurance_lower_conflict");
    let detail = `Recent ${heavyEndurance[0]?.type ?? "endurance"} already loaded the legs`;
    if (keyRunProtect) {
      detail =
        openKeyRun?.suggested_date === snapshot.date
          ? "Keeping today's key-run opening clear — lower-body loading stays light"
          : "Keeping the next key-run opening clear — lower-body loading stays light today";
    } else if (enduranceSupporting) {
      detail = "Recent cardio already loaded the legs — strength recovery comes first";
    } else if (enduranceNone) {
      detail = "Recent cardio already loaded the legs";
    }
    soft.push({ code: "endurance_lower_conflict", detail });
    if (keyRunProtect) {
      intentRationale.push({
        code: "endurance_lower_conflict",
        text:
          openKeyRun?.suggested_date === snapshot.date
            ? "A key endurance session has today's opening — legs stay lighter so it can land well."
            : "A key endurance session has the next opening — legs stay lighter today so it can land well.",
      });
    } else if (enduranceSupporting && heavyEndurance.length) {
      intentRationale.push({
        code: "endurance_lower_conflict",
        text: "Supporting cardio already worked the legs — today's strength work stays a little kinder there.",
      });
    }
  }

  // Supporting endurance + open key work on a hard-lower template: the run is
  // optional context, not a plan failure. Name quality and long work accurately.
  // Not on a key-run eve the stress budget has already trimmed for: that read puts the
  // run first ("fewer sets so the run lands"), and a second line calling the same run
  // optional so the lifting lands would say the opposite on the same card.
  const keyRunEveTrimmed = stress.code === "key_run_eve" && (stressReduced.length > 0 || stressExcluded.length > 0);
  if (enduranceSupporting && hasRelevantOpenKeyRun && hardLowerOnPlan && kind === "train" && !keyRunEveTrimmed) {
    const supportingKeyDetail =
      openKeyRun?.kind === "long"
        ? "Supporting cardio context — the long run is optional after strength"
        : "Supporting cardio context — quality is optional after strength";
    const supportingKeyRationale =
      openKeyRun?.kind === "long"
        ? "Cardio supports the higher goals today — the long run stays optional so the strength session can land cleanly."
        : "Cardio supports the higher goals today — any quality work stays optional so the strength session can land cleanly.";
    fire(precedence, "training_intent");
    soft.push({
      code: "training_intent",
      detail: supportingKeyDetail,
    });
    intentRationale.push({
      code: "training_intent",
      text: supportingKeyRationale,
    });
  }

  // ---- Precedence 5: balance due vs saturated muscle exposures ----
  // No days_ago cliff here: `saturated` is already the time-aware gate, and the
  // old `<= 1` re-imposed a flat one-day window on top of it — which is how a
  // group could read recovering to the plan-day picker (2 days) and fresh here
  // (1 day) on the very same morning.
  const saturated = dedupe([
    ...snapshot.muscle_load.filter((m) => m.saturated).map((m) => m.group),
    ...snapshot.program.volume_high_groups,
  ]);
  // Only the groups TODAY's plan day actually trains speak as a saturation note: a
  // Push day's chest and triceps are not news about a Pull morning (owner ruling,
  // 2026-09-29). The full list still routes composition (`muscles.saturated`) and the
  // leg residual below; with no plan day to scope against, every group speaks.
  const planGroups = new Set(
    snapshot.plan_items
      .filter((item) => item.kind !== "cardio")
      .map((item) => canonicalGroup(item.muscle_group ?? null) ?? classifyMuscleGroup(item.exercise))
      .filter((group): group is NonNullable<typeof group> => group != null)
  );
  const saturatedToday = planGroups.size ? saturated.filter((group) => planGroups.has(group as any)) : saturated;
  if (saturatedToday.length) {
    fire(precedence, "muscle_saturated");
    soft.push({ code: "muscle_saturated", detail: `Recently saturated: ${saturatedToday.join(", ")}` });
  }
  // ---- the leg residual finally gates CARDIO too (owner ruling, 2026-08-28) ----
  // Every one of these inputs was already on the snapshot and none of them reached a
  // cardio item: the muscle model gated strength items and cardio walked straight
  // past it, which is how a quiet day the morning after a threshold run arrived as
  // "Easy run" on an envelope whose every leg group was flagged saturated.
  //
  // Narrow on purpose. It applies only to a day that is ALREADY quiet (easy, or a
  // rest day the athlete is training through anyway) — a training day is a different
  // question and keeps whatever the plan says. It changes the MODALITY, never the
  // kind, never the caps, and it is a suggestion like everything else here: the
  // athlete can still go for a run, the app just stops proposing one.
  const hardEnduranceYesterday = snapshot.endurance.some(
    (e) => e.days_ago === 1 && (e.intensity === "hard" || e.load === "hard")
  );
  const legsSaturated = RUN_PRIME_GROUPS.some((group) => saturated.includes(group));
  const enduranceHoldReasons: string[] = [];
  // "Quiet" is the READ, not just the resulting kind: a rest morning the athlete is
  // training through anyway resolves to `kind: "train"`, and that is precisely the
  // live case this rule exists for. An ordinary training day — quiet by neither
  // measure — is untouched.
  if (kind !== "train" || baseKind !== "train") {
    if (snapshot.longest_run_yesterday === true) enduranceHoldReasons.push("longest_run_yesterday");
    if (hardEnduranceYesterday) enduranceHoldReasons.push("hard_endurance_yesterday");
    if (legsSaturated) enduranceHoldReasons.push("legs_saturated");
  }
  // A lifting day reopened after its morning run: the run it would otherwise offer
  // is already on the board. Composition words this one as done, not as held.
  if (liftStillDue) enduranceHoldReasons.push("endurance_done_today");
  // `reasons` is not telemetry — composition reads it to pick WHICH note the held
  // cardio item carries (running language only when endurance evidence is what fired
  // the hold; `legs_saturated` alone can come from a pure squat day). Keep the codes
  // stable; `daily-composition.ts` matches on them.
  const enduranceHold: DailyDecisionEnvelope["endurance_hold"] = enduranceHoldReasons.length
    ? { no_run: true, reasons: enduranceHoldReasons }
    : undefined;
  if (enduranceHold) {
    fire(precedence, "run_held_by_endurance_residual");
    soft.push({
      code: "run_held_by_endurance_residual",
      detail: `Quiet day keeps off the legs: ${enduranceHoldReasons.join(", ")}`,
    });
  }
  const due = dedupe([...snapshot.plan.due, ...snapshot.program.volume_low_groups]);
  if (due.length) {
    fire(precedence, "muscle_due");
    soft.push({
      code: "muscle_due",
      detail: strengthHighPriority
        ? `Due for strength/muscle work: ${due.join(", ")}`
        : `Due for work: ${due.join(", ")}`,
    });
  }
  // Strength/muscle high priorities: when recovery already allows train, bias
  // soft rationale toward due groups / template strength exposure (no invented work).
  // Soft narrative fires when due groups exist, or when intent is explicit so a
  // derived strength label does not narrate on every quiet template day.
  if (strengthHighPriority && kind === "train") {
    if (due.length) {
      fire(precedence, "training_intent");
      intentRationale.push({
        code: "muscle_due",
        text: "Strength and muscle sit high on your list — the due work fits that direction today.",
      });
    } else if (
      trainingIntent.source === "explicit" &&
      snapshot.plan_items.some((it) => String(it.kind ?? "").toLowerCase() !== "cardio")
    ) {
      fire(precedence, "training_intent");
      soft.push({
        code: "training_intent",
        detail: "Strength/muscle priority — template strength exposure preferred",
      });
      intentRationale.push({
        code: "training_intent",
        text: "Strength and muscle sit high on your list — today's session keeps that exposure in view.",
      });
    }
  }

  // ---- Muscle envelope ----
  const excluded = dedupe([...injuryGroups, ...jointGroups, ...stressExcluded]);
  const injuredExercises = new Set(
    snapshot.constraints.injuries
      .filter((injury) => (injury.constraint_level ?? "protective") === "protective")
      .flatMap((injury) => injury.exercises)
      .map((exercise) => exercise.toLowerCase())
  );
  const recheckExercises = new Set(
    snapshot.constraints.injuries
      .filter((injury) => injury.constraint_level === "soft_recheck")
      .flatMap((injury) => injury.exercises)
      .map((exercise) => exercise.toLowerCase())
  );
  // REDUCED (fewer sets, an eased target in composition) is the deep residual, work
  // done today (the same-day law — except the legs on a stated stack), weekly volume
  // running high, and the plan's own over list. A SHALLOW saturation from an earlier
  // day is not here: that area stays `saturated`, its lifts HOLD at the logged working
  // weight below, and it is neither reduced nor a reach host. It is also still never
  // `allowed` — a group carrying work is not a stand-in target.
  // A held morning dose (the read kept the day through a single low morning): the regions
  // yesterday's work loaded — the acute gate's own `saturated`, never a second window — go
  // lighter too, while everything else trains at the plan's dose.
  const heldDose = snapshot.day_read.held_dose != null && baseKind === "train";
  const acuteReduced = snapshot.muscle_load
    .filter(
      (m) =>
        m.saturated &&
        !weekHeldGroups.has(m.group) &&
        (m.deep === true ||
          (m.days_ago === 0 && !(statedStack && LOWER_BODY_GROUPS.has(m.group))) ||
          (heldDose && m.days_ago <= 1))
    )
    .map((m) => m.group);
  if (heldDose) {
    fire(precedence, "held_morning_dose");
    // Each phrasing true of its morning (second review, item 4): "yesterday's areas go
    // lighter" only when the held dose actually lightened one.
    const lightened = snapshot.muscle_load.some(
      (m) => m.saturated && !weekHeldGroups.has(m.group) && m.days_ago <= 1
    );
    const key =
      snapshot.day_read.held_dose === "checkin" ? "checkin" : lightened ? "morning_lighter" : "morning_held";
    soft.push({
      code: "held_morning_dose",
      detail: pickDayVariant(HELD_DOSE_DETAILS[key], snapshot.date, `daily_decision:held_morning_dose:${key}`),
    });
  }
  const baseReduced = dedupe([
    ...enduranceReduced,
    ...acuteReduced,
    ...snapshot.program.volume_high_groups,
    ...snapshot.plan.over,
  ]);
  const reduced = dedupe([...baseReduced, ...stressReduced]).filter((g) => !excluded.includes(g));
  const required = dedupe(snapshot.plan_items.map((it) => it.muscle_group).filter((g): g is string => !!g)).filter(
    (g) => !excluded.includes(g)
  );
  const allowed = dedupe([...required, ...due]).filter(
    (g) => !excluded.includes(g) && !reduced.includes(g) && !saturated.includes(g)
  );
  // Only the groups the guarantee actually held back from a reduce are named on the
  // envelope; a fresh or shallow group was never going to move.
  const weekHeld = [...weekHeldGroups].filter((g) => deepGroups.has(g) && !excluded.includes(g)).sort();
  if (lowerWeekHolds) {
    fire(precedence, "weekly_lower_exposure");
    soft.push({
      code: "weekly_lower_exposure",
      detail: weekHeld.length
        ? `The week's last lower day, still without a full leg session — ${weekHeld.join(", ")} hold at logged load`
        : "No full leg session yet this week — today's lower work keeps its sets and load",
    });
    intentRationale.push({
      code: "weekly_lower_exposure",
      text: weekHeld.length
        ? pickDayVariant(WEEKLY_LOWER_HELD_RATIONALE, snapshot.date, "daily_decision:weekly_lower_held")
        : pickDayVariant(WEEKLY_LOWER_EXPOSURE_RATIONALE, snapshot.date, "daily_decision:weekly_lower"),
    });
  }

  // ---- Precedence 6: progression only where recent performance supports it ----
  const progByExercise = new Map<
    string,
    {
      action: string;
      why: string;
      vary_to: string | null;
      current_target: DailyDecisionTarget | null;
      suggested_target: DailyDecisionTarget | null;
      top_set: DailyDecisionTopSet | null;
      evidence: DailyDecisionProgressionEvidence | null;
      earned: { working_weight: number } | null;
    }
  >();
  for (const p of snapshot.progression) {
    progByExercise.set(p.exercise.toLowerCase(), {
      action: p.action,
      why: p.why,
      vary_to: p.vary_to ?? null,
      current_target: p.current_target ?? null,
      suggested_target: p.suggested_target ?? null,
      // Normalized again here, not just at gather time: a snapshot can also arrive
      // hand-built or replayed off a stored row, and the ENVELOPE is the contract
      // every consumer reads. Whatever shape came in, what leaves is a heavy single
      // or nothing.
      top_set: topSetOf(p.top_set),
      evidence: p.evidence ?? null,
      // Same re-normalization as the top set: a hand-built or replayed snapshot must
      // not smuggle a floor in that is not a real, positive logged load.
      earned:
        p.earned && Number.isFinite(p.earned.working_weight) && p.earned.working_weight > 0
          ? { working_weight: p.earned.working_weight }
          : null,
    });
  }

  // ---- Precedence 7: time / life fit ----
  const requestMinutes = snapshot.request.minutes;
  if (requestMinutes != null && requestMinutes > 0) {
    fire(precedence, "time_constrained");
    hard.push({ code: "time_constrained", detail: `About ${Math.round(requestMinutes)} minutes` });
  }

  // ---- Precedence 8: template rotation as the stable fallback ----
  const planIntent: "template" | "custom" =
    snapshot.plan.day_number != null && snapshot.plan_items.length ? "template" : "custom";
  const intent: "template" | "custom" = kind === "rest" ? "custom" : planIntent;
  if (intent === "template") {
    fire(precedence, "template_rotation");
    // With no selection reason the day's place in the rotation IS the why, said calmly:
    // every surface that prints this line (the Session header, the launch card, the cap
    // line) already names the day right above it, and a bare "Day 3" explains nothing.
    rationale.push({
      code: "template_rotation",
      text: snapshot.plan.reason ?? sessionWhyRotation(snapshot.date),
    });
  }

  // ---- Caps ----
  const deloadPhase =
    snapshot.program.mesocycle_phase === "deload" || snapshot.program.mesocycle_phase === "recovery";
  // Longevity-leading soft ease under double-day pressure — never forces rest when
  // dayRead already says train. It is a standing PREFERENCE, so it holds intensity and
  // never trims sets (owner ruling, 2026-11-12: the plan's sets are the default; the dated
  // evidence behind the pressure — a deep or same-day leg residual, a key run's legs —
  // already reduces its own groups through `muscles.reduced`). A licensed stack (see
  // `rhythmLicensed`) is not double-day pressure by its count alone, and under a license
  // the ease has nothing left to shape, so it says nothing.
  const doubleDayPressure =
    kind === "train" &&
    ((heavyEndurance.length > 0 && hardLowerOnPlan) ||
      keyRunProtect ||
      (enduranceReduced.length > 0 && hardLowerOnPlan) ||
      (hasRelevantOpenKeyRun && hardLowerOnPlan) ||
      (consecutive >= 2 && !stackLicensed));
  const longevityEase = longevityLeads && doubleDayPressure && kind === "train";
  const longevityHoldsIntensity = longevityEase && !stackLicensed;
  if (longevityHoldsIntensity) {
    fire(precedence, "training_intent");
    soft.push({
      code: "training_intent",
      detail: "Longevity-leading intent — prefer a calmer double-day dose",
    });
    intentRationale.push({
      code: "training_intent",
      text: "Longevity leads your priorities — today's work stays a little easier rather than stacking hard on hard.",
    });
  }
  // Is a low recovery read more than the composite score alone? Only a deciding brake of
  // another kind corroborates it (signal_support.readiness_brake_only says the board holds
  // nothing else); with no brake on the board at all, the raw score is alone.
  const lowRecoveryCorroborated = decidingBrake(snapshot) && snapshot.signal_support?.readiness_brake_only !== true;
  const trainAnywayFromRest = trainAnyway && baseKind === "rest";
  const trainAnywayLiftsQuiet = trainAnyway && (baseKind === "rest" || baseKind === "easy");
  const trainAnywayKeepsReduced = trainAnywayFromRest && !capsMayOpen;
  // ---- VOLUME: the plan's sets are the default (owner ruling, 2026-11-12) ----
  // On a train read the sets come down only for a NAMED, CURRENT reason — each of these
  // is dated evidence about today, never a standing preference:
  const namedVolumeReason =
    kind === "easy" || // the read itself is a quiet one
    // A fresh low-recovery brake — unless the read already answered it with a held dose
    // (`day_read.held_dose`): that dose IS the answer (intensity held, the regions
    // yesterday loaded reduced), and everything else trains at the plan's sets, exactly
    // as the read said. One source of truth. And the composite readiness score is an
    // unvalidated input: in EITHER band it trims the whole session only beside a
    // corroborating named reason — a deciding brake of another kind on the board (a short
    // night, resting HR or HRV past the band, the athlete's own low word, soreness, acute
    // load…); the others below (soreness, a recovery week) stand on their own (second
    // review, item 2: a worse score must never buy more volume than a milder one).
    (readiness === "low" && !heldDose && lowRecoveryCorroborated) ||
    sorenessSoftensDay || // soreness reported today, not routed
    trainAnywayKeepsReduced || // train-anyway over a rest read, caps shut
    snapshot.day_read.recovery_week || // a recovery week in force
    postRaceRecovery || // the days after a race
    // A lifting day reopened after its morning run is bounded while a genuine fresh
    // brake stands: the run is in, the brake still speaks, so the sets stay trimmed.
    (liftStillDue && decidingBrake(snapshot));
  // A PRECAUTIONARY trim (soft, non-floor): the learned plan-complexity default, the
  // softest input here — it can only ever join the others in preferring the reduced
  // shape, and on a rest day (volume already `minimal`) it stays silent. The athlete's
  // own log answers it (`volume_tolerance`): recent sessions that carried every planned
  // set at a held-or-rising load outvote it, and the composition says so. Learning only
  // stops the trim; it never adds a set.
  const planComplexityEase = earnedSimplerDay(snapshot) && kind !== "rest";
  const logBacksFullSets =
    planComplexityEase && !namedVolumeReason && kind === "train" && snapshot.volume_tolerance != null;
  if (planComplexityEase && !logBacksFullSets) {
    fire(precedence, "personal_response_ease");
    soft.push({
      code: "personal_response_ease",
      detail: pickDayVariant(PLAN_COMPLEXITY_EASE_DETAILS, snapshot.date, "plan_complexity_ease"),
    });
  }
  if (logBacksFullSets) {
    fire(precedence, "log_backs_full_sets");
    soft.push({
      code: "log_backs_full_sets",
      detail: pickDayVariant(LOG_BACKS_FULL_SETS_DETAILS, snapshot.date, "daily_decision:log_backs_full_sets"),
    });
    intentRationale.push({
      code: "log_backs_full_sets",
      text: pickDayVariant(LOG_BACKS_FULL_SETS_RATIONALE, snapshot.date, "daily_decision:log_backs_full_sets"),
    });
  }
  const softenVolume = namedVolumeReason || (planComplexityEase && !logBacksFullSets);
  // The quiet-day evidence arm keeps the sets: every input that would have softened them
  // here is already excluded by `quietDayOpensOnEvidence` except the learned plan
  // complexity, a preference the athlete's own log has just outvoted for this one day.
  const volume: DailyDecisionEnvelope["caps"]["volume"] =
    kind === "rest" ? "minimal" : quietDayOpened ? "normal" : softenVolume ? "reduced" : "normal";
  const intensity: DailyDecisionEnvelope["caps"]["intensity"] =
    kind === "rest" || kind === "easy"
      ? "easy"
      : deloadPhase || repeatedUnder
        ? "deload"
        : trainAnywayFromRest ||
            readiness === "low" ||
            sorenessSoftensDay ||
            lowPerformance ||
            longevityHoldsIntensity ||
            // A lifting day reopened after its morning run holds its load unless the
            // same rhythm license that stops a stack from capping the day backs it —
            // and holds it regardless when that run was hard or a new longest.
            (liftStillDue && !stackLicensed) ||
            morningRunHeavy ||
            // The clock opens; the LOAD does not. A brake the log answered still holds
            // aggression for the day it was answered on.
            quietDayOpened ||
            // The days after a race: never a load step, never a challenge set.
            postRaceRecovery
          ? "hold"
          : "normal";
  let duration: number | null;
  if (trainAnywayLiftsQuiet) {
    // When train-anyway lifts a rest/easy read, duration comes from the plan
    // day's own estimate (or the ordinary train-day default) — never from the
    // quiet read's 20-minute clock. Capped at 40 only when a brake is present.
    const lifted = requestMinutes ?? planDayDurationEstimate(snapshot) ?? TRAIN_DAY_DEFAULT_MINUTES;
    // A REST read the athlete overrides keeps the 40-minute clock even on an
    // otherwise-open morning: the read said none, so the override buys a bounded
    // session, never an unbounded one. Only an EASY read opens to the plan day's
    // own clock — either because nothing brakes, or because the brake is soft and
    // the athlete's own log has answered it (`quietDayOpened`).
    const opensToPlanClock = baseKind !== "rest" && (capsMayOpen || quietDayOpened);
    duration = Math.round(opensToPlanClock ? lifted : Math.min(lifted, 40));
  } else if (liftStillDue) {
    // The quiet read's clock was written for the run, not for the lifting still due —
    // bounded to 40 minutes while a genuine fresh brake stands.
    const planned = requestMinutes ?? planDayDurationEstimate(snapshot);
    duration = Math.round(decidingBrake(snapshot) ? Math.min(planned, 40) : planned);
  } else {
    duration = requestMinutes ?? snapshot.day_read.est_minutes ?? null;
    if (duration != null) {
      if (kind === "rest") duration = Math.min(duration, 20);
      else if (kind === "easy") duration = Math.min(duration, 40);
      duration = Math.round(duration);
    }
  }
  if (durationOverrideOnly && duration != null) duration = Math.min(duration, 35);

  // ---- Candidates (template intent only; custom leaves composition to Stage 3) ----
  const candidates: DailyDecisionCandidate[] = [];
  if (intent === "template" && kind !== "rest") {
    for (const it of snapshot.plan_items) {
      const group = it.muscle_group ? it.muscle_group.toLowerCase() : null;
      const isCardio = String(it.kind ?? "").toLowerCase() === "cardio";
      const cardioProtectiveRelevance = isCardio
        ? cardioPainRelevance(
            it.exercise,
            protectiveExclusions.flatMap((exclusion) => exclusion.areas)
          )
        : false;
      const cardioJointPainRelevance =
        isCardio && snapshot.feedback?.joint_pain
          ? cardioPainRelevance(it.exercise, [snapshot.feedback.joint_pain])
          : false;
      if (
        injuredExercises.has(it.exercise.toLowerCase()) ||
        (group && excluded.includes(group)) ||
        (isCardio && protectiveExclusions.length > 0 && cardioProtectiveRelevance !== false) ||
        cardioJointPainRelevance === true
      ) {
        const injuryExcludes =
          injuredExercises.has(it.exercise.toLowerCase()) ||
          (group != null && injuryGroups.includes(group)) ||
          (isCardio && protectiveExclusions.length > 0 && cardioProtectiveRelevance !== false);
        // A group ONLY the stress budget excluded is sitting out for the race, not for pain.
        const stressOnly =
          !injuryExcludes &&
          stress.code != null &&
          group != null &&
          stressExcluded.includes(group) &&
          !jointGroups.includes(group) &&
          cardioJointPainRelevance !== true;
        candidates.push({
          exercise: it.exercise,
          muscle_group: it.muscle_group,
          action: "exclude",
          reason_code: injuryExcludes
            ? "injury_exclusion"
            : stressOnly && stress.code
              ? stress.code
              : "joint_pain_reduce",
          substitution_for: null,
          note:
            stressOnly && stress.excluded_note
              ? stress.excluded_note
              : "Swap for a pattern that spares the flagged area",
          current_target: null,
          authorized_target: null,
          progression_evidence: null,
        });
        continue;
      }
      const prog = progByExercise.get(it.exercise.toLowerCase());
      let action: DailyDecisionCandidate["action"] = "carry";
      let reason: DailyDecisionReason | null = null;
      if (prog && PROGRESSION_REASON[prog.action]) {
        action = prog.action as DailyDecisionCandidate["action"];
        reason = PROGRESSION_REASON[prog.action];
      }
      if (recheckExercises.has(it.exercise.toLowerCase())) {
        action = "hold";
        reason = "injury_recheck";
      }
      // A saturated/reduced group holds load rather than advancing today. A SHALLOW
      // saturation (saturated, not reduced) holds too — except on a lift whose own log
      // has earned past it (`earned`): that lift keeps its progression's step, and
      // composition keeps it at or above its logged working weight.
      // …but never past work done TODAY: the run-morning law holds a group loaded this
      // morning whatever the lift has earned.
      const loadedToday =
        !!group && snapshot.muscle_load.some((m) => m.group === group && m.saturated && m.days_ago === 0);
      // A deep residual the weekly guarantee holds on the card is a HOLD, full stop — an
      // earned step does not ride past it.
      const weekHeldDeep = !!group && weekHeldGroups.has(group) && deepGroups.has(group);
      const earned = loadedToday || weekHeldDeep ? undefined : prog?.earned;
      const shallowHold = !!group && saturated.includes(group) && !reduced.includes(group) && !earned;
      // The key-run eve's anchor stays as written: its group reads reduced for the other
      // items in it, never for the anchor itself, unless another rule reduced it too.
      // The standing eve passes over every item it did not name (a compound beside the
      // trimmed accessory) the same way, while the group is one only the eve reduced.
      const stressSoleGroup = !!group && stressReduced.includes(group) && !baseReduced.includes(group);
      const stressHeldAnchor =
        stressSoleGroup &&
        ((stressHold != null && it.exercise.toLowerCase() === stressHold.exercise.toLowerCase()) ||
          (stressTrimNames != null && !stressTrimNames.has(it.exercise.toLowerCase())));
      if (
        group &&
        ((reduced.includes(group) && !stressHeldAnchor) || shallowHold) &&
        (action === "overload" || action === "carry")
      ) {
        action = "hold";
        reason = weekHeldDeep
          ? "weekly_lower_exposure"
          : saturated.includes(group)
            ? "muscle_saturated"
            : stress.code && stressReduced.includes(group) && !baseReduced.includes(group)
              ? stress.code
              : "endurance_lower_conflict";
      }
      if (lowPerformance && !repeatedUnder && (action === "overload" || action === "carry")) {
        action = "hold";
        reason = "recent_underperformance";
      }
      if (intensity === "deload" && (action === "overload" || action === "carry")) {
        action = "deload";
        reason = reason ?? "progression_deload";
      }
      const substitution =
        prog?.vary_to && (action === "vary" || action === "introduce") ? prog.vary_to : null;
      candidates.push({
        exercise: substitution ?? it.exercise,
        muscle_group: it.muscle_group,
        action,
        reason_code: reason,
        substitution_for: substitution ? it.exercise : null,
        note: prog?.why ?? null,
        current_target: prog?.current_target ?? null,
        authorized_target:
          !substitution && prog
            ? action === prog.action
              ? prog.suggested_target
              : action === "hold"
                ? prog.current_target
                : null
            : null,
        // The peak protocol rides ONLY with its own authorized back-off block.
        // Every branch above that hands back something other than
        // `prog.suggested_target` — a recheck, a saturated group, an underperforming
        // week, a deload day — has stepped the day back on purpose, and a
        // near-maximal single is the last thing that should survive that.
        ...(!substitution && prog && action === prog.action && prog.top_set ? { top_set: prog.top_set } : {}),
        // The floor rides ONLY on the progression's own verdict. Every protective hold
        // above — an injury recheck, recent underperformance, a deload, a saturated or
        // today-loaded group — stepped the lift back on purpose, and the floor must not
        // lift it back up to the logged working weight.
        ...(!substitution && earned && prog && action === prog.action && (action === "overload" || action === "hold" || action === "carry")
          ? { earned_floor: earned.working_weight }
          : {}),
        progression_evidence: prog?.evidence ?? null,
        brain_decision_id: it.brain_decision_id ?? null,
        brain_change_summary: it.brain_change_summary ?? null,
        brain_change_reason: it.brain_change_reason ?? null,
        brain_change_reason_provenance: it.brain_change_reason_provenance ?? null,
        brain_change_reversible: it.brain_change_reversible ?? null,
      });
      if (recheckExercises.has(it.exercise.toLowerCase())) {
        candidates[candidates.length - 1]!.note = "Recheck the affected movement before loading";
      }
    }
  }

  // ---- Equipment: what cannot be done here is stood in for, or said (equipment-fit.ts) ----
  const day = dayEquipment(snapshot);
  if (day.capability.recognized && day.capability.restricted) {
    const planned = new Map(snapshot.plan_items.map((item) => [item.exercise.toLowerCase(), item]));
    const taken = snapshot.plan_items.map((item) => item.exercise);
    const sore = [
      ...protectiveExclusions.flatMap((exclusion) => exclusion.areas),
      ...(snapshot.feedback?.joint_pain ? [snapshot.feedback.joint_pain] : []),
    ];
    const allowed = (name: string, group: string | null) =>
      !injuredExercises.has(name.toLowerCase()) &&
      !(group != null && excluded.includes(group)) &&
      !sore.some((area) => painAreaLoadsExercise(area, { name, muscle_group: group }));
    for (const candidate of candidates) {
      if (candidate.action === "exclude") continue;
      // A rotation the day suggests is judged as the planned lift it would replace.
      const original = candidate.substitution_for ?? candidate.exercise;
      const item = planned.get(original.toLowerCase());
      if (!item || String(item.kind).toLowerCase() === "cardio") continue;
      const rotation = candidate.substitution_for != null;
      if (
        rotation &&
        !equipmentBar(candidate.exercise, day.capability, {
          equipment: findExercise(candidate.exercise)?.equipment ?? null,
          strict: day.strict,
        })
      )
        continue;
      const answer = fitOrSubstitute(original, day.capability, {
        equipment: item.equipment,
        muscle_group: item.muscle_group,
        target_weight: item.target_weight,
        taken,
        strict: day.strict,
        allowed,
        steady: snapshot.steady_rungs !== false,
        near: (pattern) => rungOf(snapshot.on_hand?.rungs?.[pattern] ?? ""),
      });
      if (answer.kind === "fits") {
        // Only the suggested rotation takes something they do not have: the plan's lift stands.
        if (rotation) {
          candidate.exercise = original;
          candidate.substitution_for = null;
          candidate.action = "hold";
          candidate.reason_code = "equipment_limited";
          candidate.note = null;
        }
        continue;
      }
      delete candidate.top_set;
      delete candidate.earned_floor;
      candidate.current_target = null;
      candidate.authorized_target = null;
      candidate.progression_evidence = null;
      candidate.reason_code = "equipment_limited";
      candidate.exercise = original;
      if (answer.kind === "none") {
        candidate.action = "exclude";
        candidate.substitution_for = null;
        candidate.note = "Nothing you have here stands in for this one";
        continue;
      }
      const { exercise, ...standIn } = answer.stand_in;
      taken.push(exercise);
      candidate.exercise = exercise;
      candidate.muscle_group = standIn.muscle_group ?? candidate.muscle_group;
      candidate.action = "carry";
      candidate.substitution_for = original;
      candidate.stand_in = standIn;
      candidate.note = pickDayVariant(STAND_IN_REASONS, snapshot.date, `equipment_stand_in:${original}`)(original);
      // The change it was carrying (a load step, a rotation) was about the lift it replaces.
      candidate.brain_decision_id = null;
      candidate.brain_change_summary = null;
      candidate.brain_change_reason = null;
      candidate.brain_change_reason_provenance = null;
      candidate.brain_change_reversible = null;
    }
  }

  // ---- Reach (up direction, beside the safety ladder) ----
  // Reason codes fire here; the athlete-facing line trails the kind/template
  // headline so primary_rationale stays the day's read, same as intent bias.
  // A day whose clock was opened by the log keeps its reach PARKED: the brake it
  // answered is still on the board, and opening the window is not the same as
  // licensing more inside it. (`resolveReach` already refuses on `fresh_brake`; this
  // covers the directive-only shape, where nothing fresh brakes but aggression is
  // being held.)
  // A stated run day has no lifting card for a reach to land on — and neither does race
  // day: the goal race is the day's work, whatever weekday it falls on.
  const raceDay = snapshot.day_read.race_day === true && !trainAnyway;
  const runDay = (snapshot.plan.day_type === "run" || raceDay) && !trainAnyway;
  // …and a lift held after this morning's hard or longest run parks its reach too: a
  // challenge top set is the opposite of the held load the card just promised.
  const { reach, trimmed: reachTrimmed } =
    quietDayOpened || runDay || morningRunHeavy || postRaceRecovery
      ? { reach: EMPTY_REACH, trimmed: false }
      : resolveReach(snapshot, kind, deepGroups, rhythmLicensed, stanceOpen);
  if (reach.level === "push") {
    const reachCode: DailyDecisionReason = reachTrimmed ? "reach_trimmed_by_fueling" : "backed_day_reach";
    fire(precedence, reachCode);
    soft.push({ code: reachCode, detail: reach.why });
  }
  // The stance said out loud on a training card it actually shaped — never on a quiet
  // day, a run day, or one it could not open.
  const stanceWidened =
    stanceOpen &&
    kind === "train" &&
    !runDay &&
    ((reach.level === "push" && (reach.hosts ?? 1) > 1) ||
      (longevityEase && !rhythmLicensed) ||
      (liftStillDue && !rhythmLicensed && !morningRunHeavy) ||
      (consecutive >= 2 && !rhythmLicensed));
  if (stanceWidened && stance) {
    fire(precedence, "push_stance");
    intentRationale.push({
      code: "push_stance",
      text: pickDayVariant(PUSH_STANCE_RATIONALE, snapshot.date, "daily_decision:push_stance")(
        monthDayWords(stance.until)
      ),
    });
  }

  const muscles: DailyDecisionEnvelope["muscles"] = {
    required,
    allowed,
    reduced,
    excluded,
    saturated,
    deep: [...deepGroups],
    ...(weekHeld.length ? { week_held: weekHeld } : {}),
  };
  // A held morning dose never raises a load (morning-dose.ts): the intensity holds at least.
  // Race day carries no lifting at all: the lifting caps shut (the race itself is not a
  // lifting cap's to describe — its dose lives on the Endurance plan).
  const caps: DailyDecisionEnvelope["caps"] = raceDay
    ? { volume: "minimal", intensity: "easy", duration_min: null }
    : {
        volume,
        intensity: heldDose && kind === "train" && intensity === "normal" ? "hold" : intensity,
        duration_min: duration,
      };
  // The session they asked for today keeps the work they set, on any card for the date
  // (second review, item 5). Visible, so the card's full set count is never a mystery —
  // and "the load holds" only when the day's intensity really does (item 4).
  if (snapshot.request.same_day_request && kind !== "rest" && !raceDay) {
    fire(precedence, "athlete_same_day_request");
    const held = caps.intensity !== "normal";
    soft.push({
      code: "athlete_same_day_request",
      detail: pickDayVariant(
        held ? SAME_DAY_REQUEST_DETAILS : SAME_DAY_REQUEST_OPEN_DETAILS,
        snapshot.date,
        held ? "daily_decision:same_day_request" : "daily_decision:same_day_request:open"
      ),
    });
  }

  // ---- the week's dose (weekly-dose-ledger.ts) ----
  // Asked last, once the day's caps, muscle lists, candidates and reach are final, so a
  // fill can never contradict any of them. Composition lands the fills. Fail-soft.
  const doseDecision = safe(
    () =>
      weeklyDoseDecision(snapshot.weekly_dose, {
        date: snapshot.date,
        kind,
        dayType: snapshot.plan.day_type,
        runDay,
        trainAnyway,
        caps,
        muscles,
        candidates,
        // The days after a race fill nothing extra, exactly as a recovery week does.
        recoveryWeek: snapshot.day_read.recovery_week || postRaceRecovery,
        mesocyclePhase: snapshot.program.mesocycle_phase,
        stanceOpen,
        snapshot,
      }),
    EMPTY_DOSE_DECISION
  );
  const dose = doseDecision.dose && doseDecision.dose.fills.length ? doseDecision.dose : null;
  if (dose) {
    fire(precedence, "weekly_dose_fill");
    if (doseDecision.soft) soft.push({ code: "weekly_dose_fill", detail: doseDecision.soft });
    if (doseDecision.rationale) intentRationale.push({ code: "weekly_dose_fill", text: doseDecision.rationale });
  }
  const stressEnvelope: DailyDecisionStress | null =
    stress.code && (stressReduced.length || stressExcluded.length)
      ? {
          code: stress.code,
          groups: dedupe([...stressReduced, ...stressExcluded]),
          ...stressSoleReduced(
            reduced,
            stressReduced,
            baseReduced,
            stress.load_held === true,
            stressHold,
            stressStandingTrim
          ),
          ...(stressGuardGroups.length ? { guard: WEEKLY_HEAVY_ANCHOR_KEPT, guard_groups: stressGuardGroups } : {}),
        }
      : null;

  // ---- Render-safe rationale ----
  if (raceDay && kind !== "rest") {
    fire(precedence, "goal_race_day");
    rationale.push({
      code: "goal_race_day",
      text: pickDayVariant(RACE_DAY_RATIONALE, snapshot.date, "daily_decision:goal_race_day"),
    });
  } else if (runDay && kind !== "rest") {
    fire(precedence, "stated_run_day");
    rationale.push({
      code: "stated_run_day",
      text: pickDayVariant(STATED_RUN_DAY_RATIONALE, snapshot.date, "daily_decision:stated_run_day"),
    });
  }
  rationale.push({
    code:
      kind === "rest"
        ? snapshot.constraints.illness
          ? "illness_window"
          : "low_recovery_rest"
        : kind === "easy"
          ? "low_recovery_easy"
          : "template_rotation",
    text:
      kind === "rest"
        ? "Today reads as a rest day — recovery earns tomorrow's work."
        : kind === "easy"
          ? "Today reads as an easy day — keep it light and short."
          : `Today reads as a training day${snapshot.plan.focus ? ` · ${String(snapshot.plan.focus).replace(/[.\s]+$/, "")}` : ""}.`,
  });
  if (liftStillDue) {
    rationale.push({
      code: "lift_still_due_after_endurance",
      text: pickDayVariant(LIFT_STILL_DUE_RATIONALE, snapshot.date, "daily_decision:lift_still_due"),
    });
  }
  // Soft intent lines trail the kind/template headline so primary_rationale stays calm.
  for (const line of intentRationale) rationale.push(line);
  if (reach.level === "push") {
    rationale.push({
      code: reachTrimmed ? "reach_trimmed_by_fueling" : "backed_day_reach",
      text: reach.why,
    });
  }

  return {
    policy_version: DAILY_DECISION_POLICY_VERSION,
    input_fingerprint: fingerprint,
    generated_at: opts.now ?? new Date().toISOString(),
    date: snapshot.date,
    kind,
    baseline_kind: baseKind,
    request: { ...snapshot.request, train_anyway: trainAnyway },
    template: {
      day_number: kind === "rest" ? null : snapshot.plan.day_number,
      plan_day_id: kind === "rest" ? null : snapshot.plan.plan_day_id,
      focus: kind === "rest" ? "Recovery" : snapshot.plan.focus,
      intent,
      // Survives the rest-day nulling above on purpose: the day_number is cleared
      // because there is no session to compose FROM, and this field is the reason
      // there isn't one.
      ...(raceDay && kind !== "rest"
        ? { day_type: "run" as const, race_day: true as const }
        : snapshot.plan.day_type === "rest" || snapshot.plan.day_type === "run"
          ? { day_type: snapshot.plan.day_type }
          : {}),
    },
    muscles,
    caps,
    recovery_cycle: snapshot.recovery_cycle,
    ...(snapshot.on_hand ? { on_hand: snapshot.on_hand } : {}),
    candidates,
    hard_constraints: hard,
    soft_preferences: soft,
    rationale,
    precedence,
    training_intent: trainingIntent,
    protective_exclusions: protectiveExclusions,
    reported_joint_pain: snapshot.feedback?.joint_pain ?? null,
    reach,
    ...(enduranceHold ? { endurance_hold: enduranceHold } : {}),
    ...(dose ? { dose } : {}),
    ...(stressEnvelope ? { stress: stressEnvelope } : {}),
    ...(snapshot.planned_legs_tomorrow ? { planned_legs_tomorrow: true as const } : {}),
  };
}

// Convenience: gather + decide in one call for the surfaces. Pure-per-DB-state:
// two calls against the same database and date return equivalent envelopes (bar
// `generated_at`).
export function decideDailySession(
  date?: string,
  opts: {
    override?: string | null;
    train_anyway?: boolean;
    equipment?: string | null;
    minutes?: number | null;
    goal?: string | null;
  } = {},
  buildOpts: { now?: string } = {}
): { envelope: DailyDecisionEnvelope; snapshot: DailyDecisionSnapshot } {
  const snapshot = gatherDailyDecisionSnapshot(date, opts);
  return { envelope: buildDailySessionDecision(snapshot, buildOpts), snapshot };
}

// Persist the decision envelope (docs §4: "Stage 2 preparation persists enough
// decision metadata to explain why it was chosen"). Idempotent by fingerprint:
// re-recording the same decision for a date is a no-op, so a repeated prepare or
// diagnostic read never floods the table. Best-effort at the call site — a write
// failure must never break a prepare. Only render-safe envelope facts are stored.
export function recordDailySessionDecision(
  envelope: DailyDecisionEnvelope,
  opts: { composition_id?: number | null } = {}
): void {
  const existing = db
    .prepare(`SELECT id FROM daily_session_decisions WHERE date = ? AND input_fingerprint = ? LIMIT 1`)
    .get(envelope.date, envelope.input_fingerprint) as any;
  if (existing?.id) {
    if (opts.composition_id != null) {
      db.prepare(`UPDATE daily_session_decisions SET composition_id = ? WHERE id = ?`).run(
        Number(opts.composition_id),
        existing.id
      );
    }
    return;
  }
  db.prepare(
    `INSERT INTO daily_session_decisions (date, composition_id, policy_version, input_fingerprint, kind, envelope_json)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    envelope.date,
    opts.composition_id != null ? Number(opts.composition_id) : null,
    envelope.policy_version,
    envelope.input_fingerprint,
    envelope.kind,
    JSON.stringify(envelope)
  );
}

export function getLatestDailySessionDecision(date?: string): DailyDecisionEnvelope | null {
  const d = String(date || localDateISO()).slice(0, 10);
  const row = db
    .prepare(
      `SELECT envelope_json
         FROM daily_session_decisions
        WHERE date = ? AND policy_version = ?
        ORDER BY id DESC LIMIT 1`
    )
    .get(d, DAILY_DECISION_POLICY_VERSION) as any;
  if (!row?.envelope_json) return null;
  try {
    return JSON.parse(row.envelope_json) as DailyDecisionEnvelope;
  } catch {
    return null;
  }
}
