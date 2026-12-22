// ============================================================================
// Program-state engine — the deterministic FLOOR under adaptive program
// intelligence. It reads what's actually been logged and answers, per lift and
// for the program as a whole: is this progressing, stalling, plateaued, or
// regressing — and what's the next adaptation due (overload, deload, rotate a
// variation, probe an alternative)? No agent on this path; this is the trusted,
// tested signal layer the agentic plan-evolution loop (buildProgramEvolutionPrompt
// → coachOps.evolveProgram) reads to PROPOSE plan changes through the usual
// propose→apply flow. Mirrors the dayRead deterministic-floor pattern.
//
// Constitution: this surfaces trajectory and a suggested action in PLAIN words —
// never a 0-100 score, never a gate. "Plateaued ~4 weeks" is information; the
// athlete (and the coach proposal) drive.
// ============================================================================
import { chosenRunVolume, CHOSEN_RUN_WORDS } from "./chosen-run-volume.js";
import { keptRead, type KeptRead } from "./kept-read.js";
import { offTheRecord, recordReads } from "../readTracking.js";
import { db } from "../db.js";
import { daysBetweenISO, localDateISO, stampLocalDay } from "./shared.js";
import { latestLiftExposure, latestWorkingSets, newestSlotByExercise, testedSlotAuthorship } from "./prescription-authorship.js";
import { withoutShadowActivities } from "./activity-shadow.js";
import { getRecoverySummary } from "./coach.js";
import { currentTrainingDataVersion, registerTrainingCacheClear, trainingBackstopSignature } from "./training-cache.js";
import {
  isPlaceholderExerciseName,
  movementKey,
  MUSCLE_LANDMARKS,
  type MuscleGroup,
  normalizeExerciseName,
  resolveExerciseName,
} from "./exercise-canon.js";
import { heavierThan, standingLoadLimit } from "./load-ceiling.js";
import { effectiveVolumeByGroup, type VolumeSet } from "./exercise-variations.js";
import { primaryMuscleGroup } from "./muscle-credit.js";
import { movementRegionKey } from "./movement-region.js";
import {
  dowToDayNumber,
  effectiveGoalMode,
  getEnduranceGoal,
  getEnduranceSchedule,
  getPrimaryDiscipline,
  getProfile,
  statedRunDows,
} from "./profile.js";
import { strengthScheduleRead } from "./strength-schedule.js";
import { activeRecoveryWeek, type ActiveRecoveryWeek } from "./recovery-week.js";
import { pickDayVariant } from "./brain/day-read-rules.js";
// The week-SHAPE read (does the lifting week compose with the running week). A leaf
// module by construction — it takes the run plan as an optional injected value rather
// than importing the builder — so reaching up into domain/ from here adds no cycle.
import { weekLayoutRead } from "../domain/training/week-layout.js";
import { blockEndsInDeload, getActiveBlock, previousCompletedBlock } from "./program-blocks.js";
import { effectiveTrainingDrive } from "./training-drive.js";
import { completedRecoveryWeekLedger, type CompletedRecoveryWeekLedger } from "./recovery-week-ledger.js";
import { completedRecoveryCycleBefore } from "./recovery-cycles.js";

// The most recent finished recovery week, legacy ledger or overlay.
function latestCompletedRecoveryWeek(date: string): CompletedRecoveryWeekLedger | null {
  const legacy = completedRecoveryWeekLedger(date);
  const overlay = completedOverlayWeek(date);
  if (!legacy || !overlay) return legacy ?? overlay;
  return overlay.days_since_completion < legacy.days_since_completion ? overlay : legacy;
}

// A finished recovery overlay week in the legacy ledger's shape (the mesocycle reads only
// its completion count and its presence).
function completedOverlayWeek(date: string): CompletedRecoveryWeekLedger | null {
  const cycle = completedRecoveryCycleBefore(date);
  if (!cycle) return null;
  return {
    applied_on: cycle.effective_on,
    until: cycle.exit_on,
    proposal_id: cycle.source_proposal_id ?? 0,
    stamped_at: null,
    parsed: null,
    days_since_completion: cycle.days_since_completion,
    weeks_since_completion: cycle.weeks_since_completion,
  };
}
import { changeOver, compareStandings, countedEstimates, liftStrength, perWeek, type LiftStrength } from "./lift-strength.js";
import { comparableLiftDates, exposureCounts, steppedBackOn } from "./lift-comparability.js";
import { nobodyAsks, recoveryAskState, weeksSinceAskClosed } from "./recovery-ask.js";
import {
  activitySportWhere,
  canonicalEnduranceSport,
  configuredEnduranceSportKeys,
  enduranceSportPatterns,
  RUN_SPORT_PATTERNS,
  sportPatternsForKey,
} from "./endurance-sports.js";
import { recentEnduranceImpacts, type EnduranceImpact } from "./hybrid-load.js";
import type { HrModel } from "./hr-model.js";
import type { StrengthCapabilityRead } from "../contracts/strength-capability.js";
import { personalRunReadForRow, usablePersonalHrModel } from "./run-intensity.js";
import { isStatedEasyRpe } from "./stated-effort.js";
import { sessionNoteSuggestsFatigue, sessionNoteSuggestsRapidFade } from "./training-fatigue.js";
import { getTrainingIntent } from "./training-intent.js";
import { recoverySignalIsDecisionGrade } from "./sensor-cadence.js";
import { countComparableDoseShortfallSessions } from "./session-dose-log.js";
import { isoDaysAgo } from "../lib/dates.js";
import { copyDeep, copyFlat, memoKey, registerMemoGuard, requestMemo } from "./request-memo.js";
// Progress per movement unit and muscle. Called only at read time (never at module
// load), so the strength-capability -> program-state import cycle is load-order safe.
import { capabilityRead } from "./strength-capability.js";
// The plateau ladder (unit-plateau.ts): the one answer to "which lever next" for a holding
// movement. Read at call time only, inside the capability pass (see there).
import { type UnitPlateauLadder, type UnitPlateauRung, unitPlateauLadder } from "./unit-plateau.js";
import {
  capabilityUsable,
  everyUnitOnPlan,
  FATIGUE_MIN_SLIPPING_UNITS,
  fatigueWitnessUnits,
  inPlanUnitCounts,
  type ProgramCapability,
  summarizeCapability,
  UNAVAILABLE_CAPABILITY,
  unitEvidenceLift,
  unitExplained,
  unitPhrase,
} from "./capability-consumers.js";

// ---- ACWR low-base guards ---------------------------------------------------
// An acute-vs-chronic ratio is only meaningful once there's a real CHRONIC base
// to compare against. A returning/new athlete with a near-zero chronic average
// produces an absurd ratio (the live data shows tonnage ACWR 2.77 and endurance
// ACWR 8.79 off essentially nothing) — that's not "spiking", it's BUILDING a
// base. Below these floors we suppress the scary "spiking" read entirely.
const TONNAGE_CHRONIC_FLOOR = 4000; // lb/wk of chronic tonnage before ACWR means anything
export const ENDURANCE_CHRONIC_FLOOR_KM = 8; // km/wk of chronic running before ACWR means anything
export const NON_TONNAGE_WEEK_FLOOR = 3; // timed/bodyweight/endurance units before a week counts as loaded
// A completed week is LOADED only when its load is at least this fraction of the
// median of the prior loaded weeks. Travel / light weeks used to count as loaded
// the moment tonnage was > 0, which strung a deload-due out of a mixed block.
export const LOADED_WEEK_FRACTION = 0.75;
// How many prior LOADED weeks a week's median may see. Light weeks do not
// occupy a slot — a travel stretch must keep seeing the loaded base behind it,
// and a new heavier base can still reset the reference once it fills this many
// loaded peers.
export const LOADED_WEEK_LOOKBACK = 4;
// A young block suppresses deload-due only while week_index is still 1–2 AND
// the block actually started recently. week_index stays 1 forever when
// background coaching is off — recency is what keeps that from silencing the
// reset indefinitely.
export const FRESH_BLOCK_MAX_AGE_DAYS = 14;
// ---- the COMBINED weekly stress budget --------------------------------------
// The two ACWR guards below are per-lane and blind to each other: tonnage checks
// tonnage, weekly km checks weekly km, and each has its own alarm bar (1.4 → the
// mesocycle reads "intensification"; 1.5 → endurance reads "spiking"). So both lanes
// can ramp hard in the SAME week, each stay under its own bar, and nothing anywhere
// notices that the athlete just took two big steps at once.
//
// The upper CAUTION band is the shared floor beneath each lane's own alarm: clearly
// ramped, not yet loud. Both lanes in it at once is the state neither guard can see.
// Neither number is ever shown — they decide which sentence gets said, nothing else.
const TONNAGE_ACWR_CAUTION = 1.3;
const ENDURANCE_ACWR_CAUTION = 1.3;
export const FATIGUE_DELOAD_MIN_WEEKS = 4; // enough accumulated work that log-confirmed fatigue can bring the reset forward

export type LiftStatus = "progressing" | "plateaued" | "regressing" | "maintaining" | "new";
export type LiftAction = "overload" | "hold" | "deload" | "vary" | "technique" | "introduce" | null;
export type MesoPhase = "accumulation" | "intensification" | "deload-due" | "deload" | null;

export interface LiftState {
  exercise: string;
  muscle_group: string | null;
  mode: "reps" | "timed";
  sessions: number; // logged sessions that included this lift (loaded)
  est_1rm: number | null; // latest best est-1RM (reps lifts); null for timed
  best_seconds: number | null; // latest best hold (timed lifts); null for reps
  trend_per_wk: number | null; // est-1RM lb/wk (or seconds/wk for timed), least-squares
  status: LiftStatus;
  stall_signals: string[]; // plain-language tells ("same load 4 sessions", "grinding")
  weeks_static: number | null; // weeks the top load/hold hasn't moved
  suggested_action: LiftAction;
  why: string; // one plain sentence
  family_key: string; // movementKey — re-implemented siblings ("Barbell/DB Bench Press") share it
  family_label: string; // title-cased family_key, for grouping the read
  last_trained: string | null; // ISO date of the most recent loaded session for this lift
  // On the plan now: the lift's own row, a resolver alias of it, or a sibling sharing its
  // movement key (a gym-floor swap of implement keeps the family on the plan). False when
  // the plan could not be read.
  in_plan: boolean;
  // Its last step back has too little work behind it to ask for another. Omit when idle.
  just_stepped_back?: true;
  /** Read as sliding, but the latest session matched the best of the run (reps lifts). */
  back_at_best?: true;
  /** More reps at the same load lately than ever before at it: a step can be earned on them. */
  reps_climbing?: true;
  // Out of the rotation: not on the plan AND not trained inside LIFT_CURRENT_WINDOW_DAYS.
  // A resting lift keeps its row (history is history) but makes no claim: status "new",
  // a hold, no stall tells. Nothing that counts lifts as evidence counts it.
  resting: boolean;
}

// The grade functions produce everything EXCEPT the family/recency/rotation fields,
// which liftStates stitches on afterward (it holds the source name + last date + the
// plan read). Keeping the split here means the graders never have to know how the
// read is grouped.
type GradedLift = Omit<LiftState, "family_key" | "family_label" | "last_trained" | "in_plan" | "resting">;

// Placeholder exercise names a legacy import once wrote (a Garmin strength set with
// no detected movement landed as "Unknown"; today's importer parks such a set instead).
// The DATA stays — the read just skips these rows so they never pollute the curated list.
const isJunkExerciseName = isPlaceholderExerciseName;

// Title-case a movementKey ("bench press" → "Bench Press") for the family header.
// A bare "s" token straight after another word is a stranded possessive apostrophe
// — family_key strips punctuation, so "Farmer's Carry" keys as "farmer s carry" —
// so it's collapsed back onto the previous word ("Farmer's") instead of being
// title-cased as its own word. This is DISPLAY-only: family_key itself (and
// normalizeExerciseName/movementKey, which produce it) are untouched. A LEADING
// "s" token (no previous word to attach to) is left as its own word.
export function familyLabelFromKey(key: string): string {
  const words = key.split(" ").filter(Boolean);
  const out: string[] = [];
  for (const word of words) {
    if (word.toLowerCase() === "s" && out.length > 0) {
      out[out.length - 1] = `${out[out.length - 1]}'s`;
      continue;
    }
    out.push(word.charAt(0).toUpperCase() + word.slice(1));
  }
  return out.join(" ");
}

export interface MuscleVolumeState {
  muscle_group: string;
  weekly_sets: number; // avg working sets/wk over the window
  band: "low" | "productive" | "high";
  trend: "rising" | "falling" | "stable" | null;
}

export interface MesocycleState {
  weeks_since_deload: number | null;
  phase: MesoPhase;
  acute_chronic_ratio: number | null; // tonnage ACWR (acute 7d vs chronic 28d/wk)
  note: string;
  /**
   * The loaded-weeks evidence for a deload (a long loaded streak, or four loaded weeks
   * plus log-confirmed fatigue plus physiology) holds, whatever the block says about
   * reading it. `phase` never reads deload-due inside a block's own scheduled deload
   * week; this is the evidence underneath, so the progression math can ask whether that
   * scheduled week is also an EARNED one. Omit-when-false.
   */
  deload_evidence?: true;
  /**
   * WHICH evidence earned it, beside `deload_evidence`: a long loaded streak, or four
   * loaded weeks plus a log-confirmed shortfall plus physiology (`fatigue`), with the
   * loaded weeks counted. The earned recovery week (recovery-week-change.ts) says this
   * in words. Omit-when-false, like `deload_evidence`.
   */
  deload_basis?: { arm: "streak" | "fatigue"; loaded_weeks: number };
  /**
   * A lighter week is earned, but the question of having it is not a brake: it waits for
   * their yes, they said no, or it went unasked past its own week (recovery-ask.ts).
   * `phase` then reads as it would without the question. Omit otherwise.
   */
  deload_question?: "waiting" | "declined" | "aged";
}

export interface EnduranceState {
  sport: string;
  sport_label: string;
  last_week_km: number | null;
  acute_chronic_ratio: number | null; // weekly-km ACWR
  longest_km_4wk: number | null;
  has_quality: boolean; // any tempo/interval/Z4+ effort in the window
  pace_trend: "improving" | "declining" | "stable" | null; // easy-pace efficiency
  status: "building" | "maintaining" | "detraining" | "spiking" | null;
  /** A lighter stretch the athlete chose: never read it as fading (chosen-run-volume.ts). */
  by_choice?: boolean;
  suggested_action: "build" | "hold" | "add-quality" | "ease" | null;
  why: string;
  by_sport: Record<string, EnduranceSportVolumeEvidence>;
}

export interface EnduranceSportVolumeEvidence {
  sport: string;
  label: string;
  sessions: number;
  distance_km: number;
  moving_min: number;
  sources: string[];
  last_date: string | null;
  provenance: "activities";
}

export type HybridStatus = "clear" | "watch" | "shift-legs" | "fuel-protect";
export type HybridStrengthAdvice = "ok" | "hold-load" | "swap-or-upper" | "easy-only";

export interface HybridEnduranceImpact {
  date: string;
  days_ago: number;
  type: string;
  label: string;
  duration_min: number | null;
  distance_km: number | null;
  intensity: "easy" | "moderate" | "hard";
  load: "light" | "moderate" | "heavy";
  regions: MuscleGroup[];
  detail: string;
  why: string;
  training_load?: number | null;
}

export interface HybridStrengthConflict {
  day_number: number;
  day_name: string;
  focus: string | null;
  days_until: number;
  groups: MuscleGroup[];
  impacted_groups: MuscleGroup[];
  heavy_leg_day: boolean;
  advice: HybridStrengthAdvice;
  why: string;
}

export interface HybridFuelRead {
  risk: "low" | "watch" | "high";
  why: string;
}

/** Which lane gives its spike back first when both have ramped in the same week. */
export type CombinedLoadYield = "strength" | "run";

export interface CombinedLoadState {
  /** The lane that yields this week under the documented policy. */
  yields: CombinedLoadYield;
  /** Why that lane and not the other — machine register, for the provenance trail. */
  basis: "block-peak" | "race-build" | "strength-led" | "no-deadline";
  /** Plain words for the athlete-facing rationale channel. No numbers, ever. */
  why: string;
}

export interface HybridState {
  status: HybridStatus;
  headline: string;
  affected_groups: MuscleGroup[];
  recent_endurance: HybridEnduranceImpact | null;
  recent_endurance_all?: HybridEnduranceImpact[];
  next_strength: HybridStrengthConflict | null;
  fuel: HybridFuelRead | null;
  /** Null whenever the two lanes are not both ramped — the quiet, common answer. */
  combined_load?: CombinedLoadState | null;
}

/**
 * Is the LIFTING block at its own big ask — its heaviest weeks or its peak?
 *
 * One predicate, two consumers: this decides which lane yields in the combined-budget
 * policy below, and it is what run-progression's race-ramp pull reads to suppress
 * itself. Two copies would let "the run lane yields during a peak" and "the pull
 * suppresses during a peak" drift into contradicting each other.
 */
export function strengthBlockPeaking(block: { phase?: string | null } | null | undefined): boolean {
  const phase = String(block?.phase ?? "");
  return phase === "intensification" || phase === "realization";
}

// The combined read, in the two shapes the policy can take. Variant SETS, like every
// athlete-facing string: both lanes ramped is a WEEK-long state, so this fires on every
// read for days, and one literal would print verbatim the whole time.
export const COMBINED_LOAD_STRENGTH_YIELDS_VARIANTS = [
  "Both sides of your training stepped up this week — the running is building toward a date, so let the lifting hold its loads where they are and take its step next week instead.",
  "Lifting and running both climbed at once this week. The race is the thing with a deadline, so keep the running step and let the weights sit where they are for now.",
  "Two step-ups landed in the same week. With a race on the calendar the running keeps its build; the lifting is the one that can comfortably wait a week.",
  "Your week grew on both fronts at once — hold the strength loads steady and let the running carry the increase, since that's the one with a date on it.",
] as const;

export const COMBINED_LOAD_RUN_YIELDS_VARIANTS = [
  "Both sides of your training stepped up this week, and your lifting block is at its heaviest — let the running hold its usual step so the strength block gets the week it's built for.",
  "Lifting and running both climbed at once. The strength block is at its peak right now, so the mileage is the one to keep ordinary this week.",
  "Two step-ups in one week, with the lifting at the sharp end of its block — keep the running where it is and give the weights the room.",
  "Your week grew on both fronts. The strength block is peaking, so let the running take its normal step rather than stretching it as well.",
] as const;

// The same "the running yields" answer when nothing is peaking and nothing is dated —
// the reason is different, so the words are too.
export const COMBINED_LOAD_RUN_YIELDS_QUIET_VARIANTS = [
  "Both sides of your training stepped up this week. With nothing on the calendar to chase, the easiest one to hold steady is the mileage — keep it where it is and let the week settle.",
  "Lifting and running both climbed at once, and there's no date pulling either of them. Hold the running step where it is this week; the weights can keep their rhythm.",
  "Two step-ups in the same week. Nothing needs to be chased right now, so keep the mileage steady and let the strength work carry on as it is.",
  "Your week grew on both fronts at once — with no race in the picture, the calm move is to leave the running where it is for a week.",
] as const;

// Same "the running yields" answer when the athlete's stated intent is strength
// or muscle first and endurance is only supporting — a race on the calendar is
// not enough to flip the week. The reason is different from a peaking block or
// a quiet week, so the words are too.
export const COMBINED_LOAD_STRENGTH_LED_VARIANTS = [
  "Both sides of your training stepped up this week. Strength is the main work right now, so let the running hold its usual step and give the lifts the room.",
  "Lifting and running both climbed at once. The lifting is what you're building first, so keep the mileage ordinary this week and let the weights take their step.",
  "Two step-ups in one week, with strength as the main work — keep the running where it is and let the lifts have the week.",
  "Your week grew on both fronts. The running is supporting work, so leave it at its usual step and let the lifting carry the increase.",
] as const;

/**
 * The cross-modality read the two per-lane ACWR guards cannot produce.
 *
 * Fires ONLY when both lanes' own ratios exist (each low-base guard still stands — a
 * ratio off a thin base is meaningless in either lane) and both sit in their upper
 * caution band. Then a deterministic, documented policy names ONE lane to yield:
 *
 *   • the lifting block is in its intensification/realization weeks → the RUN lane
 *     yields. That block's peak is the week's fixed point; run-progression already
 *     suppresses the race-ramp pull under exactly this predicate, so the two agree.
 *   • otherwise, a dated race is in the picture AND endurance is co-primary or
 *     primary → the STRENGTH lane yields. The race is the thing with a deadline;
 *     strength volume is the thing that can wait a week.
 *   • otherwise, a dated race is in the picture but endurance is none/supporting
 *     → the RUN lane yields (strength-led). Strength is the main work; the race
 *     does not take the week.
 *   • otherwise, nothing is deadline-bound → the RUN lane yields. Mileage is where a
 *     spike is paid for in bone and tendon rather than a missed rep.
 *
 * Informational, like every read here: it shapes rationale, it gates nothing.
 */
function combinedLoadState(
  date: string,
  meso: MesocycleState,
  endurance: EnduranceState | null
): CombinedLoadState | null {
  const tonnage = meso?.acute_chronic_ratio;
  const km = endurance?.acute_chronic_ratio;
  if (tonnage == null || km == null) return null;
  if (!(tonnage >= TONNAGE_ACWR_CAUTION && km >= ENDURANCE_ACWR_CAUTION)) return null;

  const block = (() => {
    try {
      return getActiveBlock();
    } catch {
      return null;
    }
  })();
  const goal = (() => {
    try {
      return getEnduranceGoal(date);
    } catch {
      return null;
    }
  })();
  const raceBuild = !!(goal?.is_race && goal.phase && goal.phase !== "past");
  const enduranceRole = (() => {
    try {
      return getTrainingIntent()?.endurance_role ?? null;
    } catch {
      return null;
    }
  })();
  const strengthLed = enduranceRole === "none" || enduranceRole === "supporting";

  if (strengthBlockPeaking(block)) {
    return {
      yields: "run",
      basis: "block-peak",
      why: pickDayVariant(COMBINED_LOAD_RUN_YIELDS_VARIANTS, date, "combined-load-run-yields"),
    };
  }
  if (raceBuild && strengthLed) {
    return {
      yields: "run",
      basis: "strength-led",
      why: pickDayVariant(COMBINED_LOAD_STRENGTH_LED_VARIANTS, date, "combined-load-strength-led"),
    };
  }
  if (raceBuild) {
    return {
      yields: "strength",
      basis: "race-build",
      why: pickDayVariant(COMBINED_LOAD_STRENGTH_YIELDS_VARIANTS, date, "combined-load-strength-yields"),
    };
  }
  return {
    yields: "run",
    basis: "no-deadline",
    why: pickDayVariant(COMBINED_LOAD_RUN_YIELDS_QUIET_VARIANTS, date, "combined-load-run-quiet"),
  };
}

export interface ProgramState {
  generated_for: string;
  discipline: string;
  lifts: LiftState[];
  volume: MuscleVolumeState[];
  mesocycle: MesocycleState;
  recovery_week: ActiveRecoveryWeek | null;
  endurance: EnduranceState | null;
  hybrid: HybridState | null;
  headline: string; // one plain sentence, no score
  adaptations_due: string[]; // the plain-language "what to evolve next" list
  /**
   * The capability read (strength-capability.ts) for this date, summarized: progress per
   * movement unit and muscle, the single lift as evidence. The headline's tally,
   * `adaptations_due`, the deload's fatigue arm and every decision that once counted lifts
   * read it. `available:false` when the read failed (those then fall back toward silence).
   * Absent only on the partial state a capability read itself sees while it is computed.
   */
  capability?: ProgramCapability;
}

// ---- small deterministic helpers ----
function lsqSlopePerDay(pts: { x: number; y: number }[]): number | null {
  if (pts.length < 2) return null;
  const n = pts.length;
  const mx = pts.reduce((s, p) => s + p.x, 0) / n;
  const my = pts.reduce((s, p) => s + p.y, 0) / n;
  let num = 0,
    den = 0;
  for (const p of pts) {
    num += (p.x - mx) * (p.y - my);
    den += (p.x - mx) ** 2;
  }
  if (den === 0) return null;
  return num / den;
}

function dayIndex(iso: string, base: string): number {
  return Math.round((new Date(iso + "T00:00:00Z").getTime() - new Date(base + "T00:00:00Z").getTime()) / 864e5);
}

// ---- per-lift progression ----
const REPS_RECENT = 8; // analyze the most recent N sessions (state, not ancient history)
// How many trailing sessions at ONE top load make a stall. Both stall reads use it:
// the plain static-load count, and the grinding read's "the load isn't moving" half.
const STATIC_STALL_SESSIONS = 3;

// The trend is read on the work since the lift last stepped back. Until there is enough of it
// the earlier sessions still say what they said, but never ask for another step back.
const TREND_MIN_SESSIONS = 4;
const TREND_MIN_DAYS = 14;
function sinceStepBack<P extends { date: string }>(
  points: P[],
  name: string,
  through: string
): { recent: P[]; justSteppedBack: boolean } {
  const on = points.length ? steppedBackOn(name, through) : null;
  if (on == null || on < String(points[0].date)) return { recent: points, justSteppedBack: false };
  const since = points.filter((p) => String(p.date) >= on);
  const enough =
    since.length >= TREND_MIN_SESSIONS &&
    dayIndex(String(since[since.length - 1].date), String(since[0].date)) >= TREND_MIN_DAYS;
  return enough ? { recent: since, justSteppedBack: false } : { recent: points, justSteppedBack: true };
}

// The comparable-exposure counter and its recovery-week eligibility rule live in
// the leaf module `lift-comparability.ts` — see the header there for why. Kept
// re-exported from here, where every caller and test has always found it.
export { comparableLiftDates } from "./lift-comparability.js";

// At the heaviest weight they own the days at it are the lift, never the lighter ones between
// nor heavier work from before.
function fullLoadChange(read: LiftStrength, limit: NonNullable<ReturnType<typeof standingLoadLimit>>, through: string) {
  const full = countedEstimates(read).filter((p) => !heavierThan(limit, p.load) && p.load <= limit.max + 0.5);
  return changeOver(full, through, undefined, { shortHistory: true });
}

function gradeRepsLift(name: string, mg: string | null, through: string): GradedLift | null {
  const key = memoKey([name, mg, through]);
  if (key == null) return gradeRepsLiftRead(name, mg, through);
  return requestMemo(`grade_reps_lift:${key}`, () => gradeRepsLiftRead(name, mg, through), copyDeep);
}

function gradeRepsLiftRead(name: string, mg: string | null, through: string): GradedLift | null {
  // The one read of a lift's strength (lift-strength.ts), as of the day being read. Only the
  // days it counts are graded: one way of doing the lift, no lighter-on-purpose work.
  const read = liftStrength(name, through);
  const byDay = new Map(
    read.points.filter((p) => p.counts).map((p) => [p.date, { date: p.date, topWeight: p.weight, est: p.est! }])
  );
  const points = [...byDay.values()];
  const now = read.now ? Math.round(read.now.est) : null;
  if (points.length < 2) {
    return points.length
      ? {
          exercise: name,
          muscle_group: mg,
          mode: "reps",
          sessions: points.length,
          est_1rm: now,
          best_seconds: null,
          trend_per_wk: null,
          status: "new",
          stall_signals: [],
          weeks_static: null,
          suggested_action: "hold",
          why:
            read.why === "variant_changed"
              ? "A new way of doing it — a few more sessions and the trend reads clearly."
              : "Just getting started — a couple more sessions and the trend reads clearly.",
        }
      : null;
  }
  const { recent, justSteppedBack } = sinceStepBack(points.slice(-REPS_RECENT), name, through);
  const base = recent[0].date;
  // At the heaviest weight they have (load-ceiling.ts) the load CANNOT move, so a flat one
  // says nothing about them: the reps carry the lift. An easier day in between was a lighter
  // weight on purpose, so the trend is read on the days at the full one.
  const limit = standingLoadLimit(name, through);
  const full = limit ? recent.filter((p) => p.topWeight > 0 && !heavierThan(limit, p.topWeight)) : [];
  const topWeight = full.length > 0 && recent.slice(-2).some((p) => full.includes(p));
  // …and never against what they lifted with heavier weights than they have now.
  const judged = topWeight && limit ? full.filter((p) => p.topWeight <= limit.max + 0.5) : recent;
  const change = topWeight && limit ? fullLoadChange(read, limit, through) : null;
  const direction = topWeight ? (change?.direction ?? "unknown") : read.direction;
  const trendWk = direction === "unknown" ? null : perWeek(topWeight ? change : read.change);
  const latest = recent[recent.length - 1];
  const spanDays = dayIndex(latest.date, base);

  // Top-load stall: how many trailing sessions sit at (or below) the same top weight.
  let staticCount = 1;
  for (let i = recent.length - 2; i >= 0; i--) {
    if (recent[i].topWeight >= latest.topWeight - 0.01) staticCount++;
    else break;
  }
  const weeksStatic =
    staticCount >= 2
      ? Math.max(1, Math.round(dayIndex(latest.date, recent[recent.length - staticCount].date) / 7))
      : null;

  // Grinding: recent top sets taken at RIR 0-1 WHILE THE LOAD ISN'T MOVING — and that
  // second half has to be CHECKED, not assumed. RIR 0-1 at a load the athlete has just
  // stepped UP to is reaching, not stalling; reading it as a grind flagged a lift that
  // had gone 65 → 75 as plateaued and stepped it back to 70 the day after the athlete
  // pressed 75 for 7/6/6. So the low-RIR sets have to belong to the trailing run of
  // sessions at the SAME top load as the latest one, and that run has to be as long as
  // the static stall's own bar — below three sessions at one load there is not enough
  // at a single weight to call anything stuck. Filtering by those dates also scopes
  // these rows to the day being read, which the raw query does not do on its own.
  const staticDates = new Set(recent.slice(recent.length - staticCount).map((p) => String(p.date)));
  const ex = resolveExerciseName(name);
  let grinding = false;
  if (ex.exercise_id != null && staticCount >= STATIC_STALL_SESSIONS) {
    const rirRows = db
      .prepare(
        `SELECT ls.rir AS rir, s.id AS session_id, s.date AS date FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
       WHERE ls.exercise_id = ? AND ls.rir IS NOT NULL ORDER BY s.date DESC, ls.id DESC LIMIT 24`
      )
      .all(ex.exercise_id) as any[];
    const comparableRirRows = rirRows
      .filter((row) => staticDates.has(String(row.date)))
      .filter((row) => exposureCounts(Number(row.session_id), name))
      .slice(0, 6);
    const lowRir = comparableRirRows.filter((r) => Number(r.rir) <= 1).length;
    grinding = comparableRirRows.length >= 3 && lowRir >= 2;
  }

  // Status — judged on the recent trend, with enough history to be fair. A lift
  // still building its baseline makes NO stall claims (a "grinding" flag on
  // two weeks of data would be a false alarm).
  const enough = recent.length >= TREND_MIN_SESSIONS && spanDays >= TREND_MIN_DAYS;
  const stall_signals: string[] = [];
  if (enough && staticCount >= STATIC_STALL_SESSIONS) stall_signals.push(`same top load ${staticCount} sessions running`);
  if (enough && grinding) stall_signals.push("top sets grinding (RIR 0–1) without the load moving");
  // Up to this load only just, from lighter sessions, with no strength lost on the way: a step
  // being worked in (or a rebuild), not a stall.
  const counted = countedEstimates(read);
  const before = counted.slice(0, -staticCount).slice(-staticCount);
  const newAtThisLoad =
    staticCount < 2 * STATIC_STALL_SESSIONS &&
    before.length > 0 &&
    before.at(-1)!.load < counted.at(-1)!.load &&
    compareStandings(before, counted.slice(-staticCount))?.direction !== "falling";
  // More reps at this load than ever before, inside the last few sessions: it is moving,
  // however long the load has sat, and a stall is counted from that gain. The estimate may be
  // too young to call it a direction.
  const run = counted.slice(-staticCount);
  // A day whose best set was a lighter opener says nothing about reps at this load.
  const done = run.filter((point) => point.load >= Math.max(...run.map((one) => one.load))).map((point) => point.reps);
  const tail = Math.min(STATIC_STALL_SESSIONS, done.length - 1);
  const movedLast = done.length > 1 && Math.max(...done.slice(-tail)) > Math.max(...done.slice(0, -tail));
  if (topWeight || newAtThisLoad || movedLast) stall_signals.length = 0;
  let status: LiftStatus;
  if (!enough) status = "new";
  else if (direction === "rising") status = "progressing";
  else if (direction === "falling") status = "regressing";
  else if (!topWeight && !newAtThisLoad && !movedLast && (staticCount >= STATIC_STALL_SESSIONS || grinding)) status = "plateaued";
  // Too little to know which way it goes is said as that, never as holding.
  else status = direction === "unknown" ? "new" : "maintaining";

  // The trend still points down, yet the latest session matched the best of the run.
  const backAtBest =
    status === "regressing" && judged.length > 1 && latest.est >= Math.max(...judged.map((p) => p.est));

  let suggested_action: LiftAction;
  let why: string;
  switch (status) {
    case "progressing":
      suggested_action = "overload";
      // The estimate climbs on reps as well as load. "Climbing ~7 lb/wk" beside "same
      // top load 6 sessions running" read as a contradiction on one card; say what
      // actually moved and what the next step is.
      why =
        topWeight
          ? "More reps at the heaviest weight you have — that is the progress here."
          : staticCount >= STATIC_STALL_SESSIONS && grinding
          ? "More reps at the same load, but the top sets are grinding — take the weight step, then leave a rep in reserve."
          : staticCount >= STATIC_STALL_SESSIONS
            ? `More reps at the same load (~${trendWk} lb/wk on the estimate) — the next clean session takes the weight step.`
            : `Climbing ~${trendWk} lb/wk — keep the progression going.`;
      break;
    case "regressing":
      suggested_action = backAtBest ? "hold" : "deload";
      why = backAtBest
        ? "The trend dipped, but your last session matched your recent best — see if it holds."
        : "Drifting down — back the load off a touch and let it rebuild.";
      break;
    case "plateaued":
      suggested_action = grinding ? "deload" : weeksStatic && weeksStatic >= 3 ? "vary" : "technique";
      why = grinding
        ? "Stuck and grinding — a light deload, then a fresh run usually breaks it."
        : weeksStatic && weeksStatic >= 3
          ? `Flat ~${weeksStatic} wk — rotating to a close variation tends to unstick it.`
          : "Flat lately — tighten technique / add a rep before chasing load.";
      break;
    case "maintaining":
      suggested_action = "overload";
      why = topWeight
        ? "Steady at the heaviest weight you have — the next step is reps, then a slower, harder version."
        : "Holding steady — a small, deliberate push is in order.";
      break;
    default:
      suggested_action = "hold";
      why = "Building a baseline — keep logging and the trend will show.";
  }

  return {
    ...(justSteppedBack ? { just_stepped_back: true as const } : {}),
    ...(backAtBest ? { back_at_best: true as const } : {}),
    ...(movedLast && direction !== "falling" ? { reps_climbing: true as const } : {}),
    exercise: name,
    muscle_group: mg,
    mode: "reps",
    sessions: points.length,
    est_1rm: now,
    best_seconds: null,
    trend_per_wk: trendWk,
    status,
    stall_signals,
    weeks_static: topWeight ? null : weeksStatic,
    suggested_action,
    why,
  };
}

// `through` for the same reason as the reps path below — the timed grade was
// equally unbounded, so a historical read could hold up a hold logged after it.
function gradeTimedLift(name: string, mg: string | null, through: string): GradedLift | null {
  const ex = resolveExerciseName(name);
  if (ex.exercise_id == null) return null;
  const rows = db
    .prepare(
      `SELECT s.id AS session_id, s.date AS date, MAX(ls.duration_sec) AS best FROM logged_sets ls
     JOIN sessions s ON s.id = ls.session_id
     WHERE ls.exercise_id = ? AND ls.duration_sec IS NOT NULL AND s.date <= ?
     GROUP BY s.id, s.date ORDER BY s.date, s.id`
    )
    .all(ex.exercise_id, through) as any[];
  const comparableRows = rows.filter((row) => exposureCounts(Number(row.session_id), name));
  const byDate = new Map<string, number>();
  for (const row of comparableRows) {
    const date = String(row.date);
    byDate.set(date, Math.max(byDate.get(date) ?? 0, Number(row.best)));
  }
  const points = [...byDate.entries()].map(([date, best]) => ({ date, best }));
  if (!points.length) return null;
  const { recent, justSteppedBack } = sinceStepBack(points.slice(-REPS_RECENT), name, through);
  const base = recent[0].date;
  const slopeDay = lsqSlopePerDay(recent.map((p) => ({ x: dayIndex(p.date, base), y: Number(p.best) })));
  const trendWk = slopeDay == null ? null : Math.round(slopeDay * 7);
  const latest = recent[recent.length - 1];
  const spanDays = dayIndex(latest.date, base);
  const enough = recent.length >= TREND_MIN_SESSIONS && spanDays >= TREND_MIN_DAYS;
  // A flat-but-established hold reads as 'maintaining' (keep extending), NOT a
  // plateau — for a timed lift the first lever is more seconds, not "rotate to a
  // harder variation". Only a clear decline is 'regressing'. (Was a dead branch
  // that classified every steady hold as plateaued → vary.)
  let status: LiftStatus;
  if (!enough) status = "new";
  else if (trendWk != null && trendWk >= 1) status = "progressing";
  else if (trendWk != null && trendWk <= -2) status = "regressing";
  else status = "maintaining";
  const suggested_action: LiftAction =
    status === "progressing"
      ? "overload"
      : status === "regressing"
        ? "deload"
        : status === "maintaining"
          ? "overload"
          : "hold";
  const why =
    status === "progressing"
      ? `Holds are getting longer (~${trendWk}s/wk) — keep extending.`
      : status === "maintaining"
        ? "Holding steady — add a few seconds when it feels solid (or a harder variation)."
        : status === "regressing"
          ? "Holds shortening — reset and rebuild."
          : "Building a baseline on this hold.";
  return {
    ...(justSteppedBack ? { just_stepped_back: true as const } : {}),
    exercise: name,
    muscle_group: mg,
    mode: "timed",
    sessions: points.length,
    est_1rm: null,
    best_seconds: Number(latest.best),
    trend_per_wk: trendWk,
    status,
    stall_signals: [],
    weeks_static: null,
    suggested_action,
    why,
  };
}

// A lift is CURRENTLY trained when a loaded session of it falls inside this window
// ending on the read day — the same four-week bar the cut-quality read already
// holds its "established lifts" to. Past it the lift is not in the athlete's
// rotation, so its last graded trend is history, not a present decline: a slide
// that ended six weeks ago says nothing about how the body is coping now.
export const LIFT_CURRENT_WINDOW_DAYS = 28;

/** Was this lift trained inside the current window ending `asOf`? Absent date → no. */
export function liftTrainedRecently(lift: { last_trained?: string | null } | null | undefined, asOf: string): boolean {
  const last = typeof lift?.last_trained === "string" ? lift.last_trained : null;
  if (!last) return false;
  const age = daysBetweenISO(asOf, last);
  return age != null && age <= LIFT_CURRENT_WINDOW_DAYS;
}

// The rotation's voice for a lift that makes no present claim — variant sets, rotated by
// calendar day and keyed by lift, so a long-resting lift never prints one literal for weeks.
export const RESTING_LIFT_WHY_VARIANTS = [
  "Not in the rotation now — off the plan and not trained lately, so there is nothing current to read.",
  "Resting: not on the plan and not trained lately. It gets a fresh read if it comes back.",
  "Not part of the current rotation, so no call on it — it reads again once it is back in the work.",
  "Off the plan and not trained lately — a lift you are not doing is not stalling.",
] as const;

export const AWAITING_EXPOSURE_WHY_VARIANTS = [
  "On the plan but not trained lately — its next session sets a fresh starting point before any trend is read.",
  "Not trained lately — no current trend to read; the next session sets where it stands now.",
  "Back in the rotation soon — it reads again from its next session, not the old ones.",
  "On the plan, not trained in a while: the next session is the fresh read, the older ones are history.",
] as const;

interface PlanLiftIndex {
  ids: Set<number>; // plan items' exercise rows, and the rows their names resolve to
  keys: Set<string>; // resolver identity keys (resolveExerciseName(...).key)
  families: Set<string>; // movement keys — the same family the read groups by
}

// What is on the plan NOW, as identities — resolved through the one exercise resolver,
// never compared as raw names. null when the plan cannot be read: the caller then fails
// toward silence (a stale lift rests rather than being graded off old evidence).
function planLiftIndex(): PlanLiftIndex | null {
  try {
    const rows = db
      .prepare(
        `SELECT DISTINCT e.id AS id, e.name AS name
           FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id
          WHERE pi.exercise_id IS NOT NULL AND COALESCE(pi.kind, 'strength') != 'cardio'`
      )
      .all() as Array<{ id: number; name: string }>;
    const index: PlanLiftIndex = { ids: new Set(), keys: new Set(), families: new Set() };
    for (const row of rows) {
      const name = String(row.name ?? "");
      index.ids.add(Number(row.id));
      const resolved = resolveExerciseName(name);
      if (resolved.exercise_id != null) index.ids.add(Number(resolved.exercise_id));
      if (resolved.key) index.keys.add(resolved.key);
      for (const n of [name, resolved.canonical]) {
        const family = movementKey(n) || normalizeExerciseName(n);
        if (family) index.families.add(family);
      }
    }
    return index;
  } catch {
    return null;
  }
}

/**
 * Where a lift sits in the rotation. Not currently trained is never a trend: the lift
 * has no present slope, and its next session is where it stands now (`stale`). Off the
 * plan as well, it is RESTING — out of the rotation, counted by nothing that reads lifts
 * as evidence. On the plan, a stall or slide awaits a fresh exposure. `onPlan` null means the plan
 * could not be read: that fails toward silence — in_plan false, so a stale lift rests.
 */
export function liftRotation(
  lastTrained: string | null,
  onPlan: boolean | null,
  asOf: string
): { in_plan: boolean; resting: boolean; stale: boolean } {
  const in_plan = onPlan === true;
  const stale = !liftTrainedRecently({ last_trained: lastTrained }, asOf);
  return { in_plan, resting: stale && !in_plan, stale };
}

function liftStates(date: string): LiftState[] {
  // Lifts with real logged history (a reps lift needs logged reps; a timed lift
  // needs duration). One row per exercise, newest activity first. A bodyweight rep
  // (weight NULL) counts: a pull-up ladder logged unassisted is still a trained lift,
  // and gradeRepsLift drops any row with no gradable point on its own.
  const exs = db
    .prepare(
      `SELECT e.id AS id, e.name AS name, e.muscle_group AS mg, e.mode AS mode,
            MAX(s.date) AS last_date, COUNT(DISTINCT s.date) AS days
       FROM logged_sets ls JOIN exercises e ON e.id = ls.exercise_id
       JOIN sessions s ON s.id = ls.session_id
      WHERE s.date <= ?
        AND ((e.mode = 'timed' AND ls.duration_sec IS NOT NULL)
             OR (COALESCE(e.mode,'reps') != 'timed' AND ls.reps IS NOT NULL))
      GROUP BY e.id
      HAVING days >= 1
      ORDER BY last_date DESC`
    )
    .all(date) as any[];

  // When each movement's plan slot was prescribed — ONE read (prescription-authorship.ts).
  const slots = newestSlotByExercise();
  // What the athlete is doing now. He substitutes freely at the gym, so a lift that is
  // neither on the plan nor trained lately is out of the rotation — not "stalled".
  const plan = planLiftIndex();
  const out: LiftState[] = [];
  for (const e of exs) {
    const name = String(e.name);
    if (isJunkExerciseName(name)) continue; // non-destructive: the row stays in the DB, the read skips it
    const graded = String(e.mode) === "timed" ? gradeTimedLift(name, e.mg, date) : gradeRepsLift(name, e.mg, date);
    if (!graded) continue;
    const family_key = movementKey(name) || normalizeExerciseName(name);
    const last_trained = e.last_date ? String(e.last_date) : null;
    const resolved = resolveExerciseName(name);
    // A stale lift reads no plateau or slide off old sessions (liftRotation says why).
    const { in_plan, resting, stale } = liftRotation(
      last_trained,
      plan == null
        ? null
        : plan.ids.has(Number(e.id)) ||
            (resolved.exercise_id != null && plan.ids.has(Number(resolved.exercise_id))) ||
            plan.keys.has(resolved.key) ||
            plan.families.has(family_key),
      date
    );
    // A stall or a slide measured across a RE-PRESCRIPTION is not this prescription's
    // trend: a slot written after the lift was last trained has nothing of its own to
    // read yet, and a freshly written one is not "flat" on weeks of the old one. (A
    // slide AFTER a fresh rewrite still reads — only an untested slot hides it.)
    // The same tested-by-log reading the prescription uses (prescription-authorship.ts):
    // a catch-up written onto the load the log just performed is not "untested".
    const slot = slots.get(Number(e.id)) ?? null;
    const authorship = testedSlotAuthorship(
      slot?.prescribed_at ?? null,
      // A day we made lighter tested nothing.
      last_trained && !comparableLiftDates(name, date).has(last_trained)
        ? (latestLiftExposure(name) ?? last_trained)
        : last_trained,
      { weight: slot?.weight, rep_low: slot?.rep_low, sets: slot?.sets },
      () => latestWorkingSets(name, slot?.rep_low),
      date
    );
    const represcribed =
      !stale &&
      ((authorship.untested && (graded.status === "plateaued" || graded.status === "regressing")) ||
        (authorship.fresh && graded.status === "plateaued"));
    // On the plan but stale: a stall or a slide read off old sessions is no present
    // claim, and neither is a climb (lift-strength.ts: a layoff has no direction), so it
    // awaits a fresh exposure. The prescription re-bases it either way (progression.ts).
    const awaiting = stale && !resting && (graded.mode === "reps" || graded.status === "regressing");
    out.push({
      ...graded,
      ...(resting || awaiting
        ? {
            status: "new" as const,
            suggested_action: "hold" as const,
            stall_signals: [],
            weeks_static: null,
            why: resting
              ? pickDayVariant(RESTING_LIFT_WHY_VARIANTS, date, `lift-resting:${family_key}`)
              : pickDayVariant(AWAITING_EXPOSURE_WHY_VARIANTS, date, `lift-awaiting:${family_key}`),
          }
        : {}),
      ...(represcribed
        ? {
            status: "new" as const,
            suggested_action: "hold" as const,
            stall_signals: [],
            why: "Newly prescribed — it gets a fair run as written before its trend is read again.",
          }
        : {}),
      family_key,
      family_label: familyLabelFromKey(family_key),
      last_trained,
      in_plan,
      resting,
    });
  }
  return out;
}

// ---- volume landmarks ----
// Working-set volume per CANONICAL muscle group, banded against the taxonomy's
// per-group MUSCLE_LANDMARKS (RP-style). Sets are folded onto canonical groups
// (so a bench logged with no/legacy group still counts under chest), and
// MOBILITY work is EXCLUDED from the set-count math — it's tracked but must never
// inflate the working-set picture. A group without a landmark falls back to the
// old generic 6/20 band thresholds.
function muscleVolume(date: string, weeks = 3): MuscleVolumeState[] {
  const start = isoDaysAgo(date, weeks * 7 - 1);
  const half = isoDaysAgo(date, Math.floor((weeks * 7) / 2));
  const rows = db
    .prepare(
      `SELECT e.muscle_group AS muscle_group, e.name AS exercise, s.date AS date,
            ls.weight AS weight, ls.reps AS reps, ls.rir AS rir
       FROM logged_sets ls JOIN exercises e ON e.id = ls.exercise_id
       JOIN sessions s ON s.id = ls.session_id
      WHERE s.date >= ? AND s.date <= ?`
    )
    .all(start, date) as any[];

  // ONE honest-volume truth (shared with programBalance / getVolumeByMuscle): warmups
  // excluded, RIR-weighted, indirect credit, canon taxonomy (mobility never counts).
  // Effective volume over the FULL window + the RECENT half → the rising/falling trend.
  const full = effectiveVolumeByGroup(rows as VolumeSet[]);
  const recentMap = effectiveVolumeByGroup((rows as VolumeSet[]).filter((r) => String(r.date) >= half));

  return [...full.entries()]
    .map(([group, v]) => {
      const total = v.sets;
      const recent = recentMap.get(group)?.sets ?? 0;
      const weekly = Math.round((total / weeks) * 10) / 10;
      const firstHalf = total - recent;
      const trend: MuscleVolumeState["trend"] =
        recent > firstHalf * 1.2 ? "rising" : recent < firstHalf * 0.8 ? "falling" : "stable";
      const lm = MUSCLE_LANDMARKS[group];
      const lo = lm?.low ?? 6;
      const hi = lm?.high ?? 20;
      const band: MuscleVolumeState["band"] = weekly < lo ? "low" : weekly > hi ? "high" : "productive";
      return { muscle_group: group, weekly_sets: weekly, band, trend };
    })
    .sort((a, b) => b.weekly_sets - a.weekly_sets);
}

// ---- mesocycle / fatigue position ----
// Exported for the reaction-model + next-step engines (they correlate prior-week
// training load against acute markers / leverage). weekBack=0 is the trailing 7 days.
// Keyed by the WINDOW, not (date, weekBack): the program state read at two dates a
// week apart walks the same calendar weeks, and the window is all the read depends on.
export function weeklyTonnage(date: string, weekBack: number): number {
  const end = isoDaysAgo(date, weekBack * 7);
  const start = isoDaysAgo(date, weekBack * 7 + 6);
  return requestMemo(`weekly_tonnage:${start}:${end}`, () => weeklyTonnageRead(start, end), copyFlat);
}

function weeklyTonnageRead(start: string, end: string): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(ls.weight * ls.reps), 0) AS t FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
     WHERE ls.weight > 0 AND ls.reps > 0 AND s.date >= ? AND s.date <= ?`
    )
    .get(start, end) as any;
  return Math.round(Number(row?.t ?? 0));
}

// Consecutive loaded weeks with no reset before a deload reads "about due". A reset
// every ~4-6 weeks is the norm; string 6 loaded weeks together and a deload is due —
// EVEN for an athlete who has NEVER deloaded (the exact case that most needs one).
export const DELOAD_DUE_CONSECUTIVE_WEEKS = 6;

function weeklyNonTonnageLoad(
  date: string,
  weekBack: number
): { units: number; timed_seconds: number; bodyweight_sets: number; endurance_minutes: number } {
  const end = isoDaysAgo(date, weekBack * 7);
  const start = isoDaysAgo(date, weekBack * 7 + 6);
  return requestMemo(`weekly_non_tonnage:${start}:${end}`, () => weeklyNonTonnageLoadRead(start, end), copyFlat);
}

function weeklyNonTonnageLoadRead(
  start: string,
  end: string
): { units: number; timed_seconds: number; bodyweight_sets: number; endurance_minutes: number } {
  let timedSeconds = 0;
  let bodyweightSets = 0;
  try {
    const row = db
      .prepare(
        `SELECT
          COALESCE(SUM(CASE WHEN ls.duration_sec IS NOT NULL AND ls.duration_sec > 0 THEN ls.duration_sec ELSE 0 END), 0) AS timed_seconds,
          COALESCE(SUM(CASE WHEN ls.reps IS NOT NULL AND ls.reps > 0 AND (ls.weight IS NULL OR ls.weight <= 0) THEN 1 ELSE 0 END), 0) AS bodyweight_sets
         FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
        WHERE s.date >= ? AND s.date <= ?`
      )
      .get(start, end) as any;
    timedSeconds = Number(row?.timed_seconds ?? 0) || 0;
    bodyweightSets = Number(row?.bodyweight_sets ?? 0) || 0;
  } catch {
    /* older DB → no non-tonnage load */
  }

  const { minutes: enduranceMinutes, km: enduranceKm } = weeklyEnduranceDose(start, end);

  const units = Math.round((timedSeconds / 60 + bodyweightSets + enduranceMinutes / 25 + enduranceKm / 5) * 10) / 10;
  return {
    units,
    timed_seconds: Math.round(timedSeconds),
    bodyweight_sets: Math.round(bodyweightSets),
    endurance_minutes: Math.round(enduranceMinutes),
  };
}

// The week's outings, apart from its sets: a logged set does not move them.
function weeklyEnduranceDose(start: string, end: string): { minutes: number; km: number } {
  return requestMemo(`weekly_endurance_dose:${start}:${end}`, () => weeklyEnduranceDoseRead(start, end), copyFlat);
}

function weeklyEnduranceDoseRead(start: string, end: string): { minutes: number; km: number } {
  let enduranceMinutes = 0;
  let enduranceKm = 0;
  try {
    const patterns = enduranceSportPatterns(getProfile()?.endurance_sport);
    const sport = activitySportWhere("activities", patterns);
    // A hand-logged shadow of a synced effort is one outing, not two, toward the
    // week's non-tonnage load (which feeds the loaded-week/deload-due classifier).
    const enduranceRows = withoutShadowActivities(
      db
        .prepare(
          `SELECT date, type, source, external_id, duration_min, distance_km
         FROM activities
        WHERE date >= ? AND date <= ? AND (${sport.sql})`
        )
        .all(start, end, ...sport.params) as any[]
    );
    for (const r of enduranceRows) {
      const min = Number(r.duration_min);
      const km = Number(r.distance_km);
      if (Number.isFinite(min) && min > 0) enduranceMinutes += min;
      if (Number.isFinite(km) && km > 0) enduranceKm += km;
    }
  } catch {
    /* no endurance rows */
  }
  return { minutes: enduranceMinutes, km: enduranceKm };
}

function recentFeedbackFatigue(date: string, days = 14): { high: boolean; reasons: string[] } {
  const end = String(date).slice(0, 10);
  const start = isoDaysAgo(end, Math.max(1, days) - 1);
  try {
    const rows = db
      .prepare(
        `SELECT soreness, performance, joint_pain, notes FROM sessions
        WHERE date >= ? AND date <= ?
          AND (soreness IS NOT NULL OR performance IS NOT NULL OR
               (joint_pain IS NOT NULL AND TRIM(joint_pain) != '') OR
               (notes IS NOT NULL AND TRIM(notes) != ''))`
      )
      .all(start, end) as any[];
    if (!rows.length) return { high: false, reasons: [] };
    const highSoreness = rows.filter((r) => Number(r.soreness) >= 4).length;
    const lowPerformance = rows.filter((r) => Number(r.performance) <= 2).length;
    const jointFlags = rows.filter((r) => r.joint_pain != null && String(r.joint_pain).trim()).length;
    const fatigueNotes = rows.filter((r) => sessionNoteSuggestsFatigue(r.notes));
    const rapidFade = fatigueNotes.some((r) => sessionNoteSuggestsRapidFade(r.notes));
    const reasons: string[] = [];
    if (highSoreness >= 2) reasons.push("soreness is staying high");
    if (lowPerformance >= 2) reasons.push("recent sessions are feeling flat");
    if (jointFlags >= 1) reasons.push("joint feedback is still flagged");
    if (fatigueNotes.length >= 2 || rapidFade)
      reasons.push("session notes repeatedly describe strength-endurance fading");
    return { high: reasons.length > 0, reasons };
  } catch {
    return { high: false, reasons: [] };
  }
}

export interface WeekLoadSnapshot {
  tonnage: number;
  units: number;
}

function weekHasTrainingData(week: WeekLoadSnapshot, floor = NON_TONNAGE_WEEK_FLOOR): boolean {
  return week.tonnage > 0 || week.units >= floor;
}

export function medianNumber(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Classify one completed week against the median of prior weeks ALREADY
 * CLASSIFIED LOADED. Pure so tests can drive it with fixtures. Callers that
 * have a sequence must walk oldest→newest (`classifyLoadedWeeks`) so each
 * week's peers are the loaded weeks before it — passing every prior week with
 * data (including travel) as the peer set is the defect this exists to kill.
 *
 * - ≥2 prior loaded weeks: LOADED when this week's tonnage (or, when
 *   tonnage≤0, its non-tonnage units) is ≥ LOADED_WEEK_FRACTION of that median.
 * - exactly 1 prior loaded week: the existing floor (any tonnage, or
 *   non-tonnage units at/above NON_TONNAGE_WEEK_FLOOR).
 * - no prior loaded week: the floor, AND when prior weeks with data exist,
 *   ≥ LOADED_WEEK_FRACTION of the heaviest of those — so a light stretch cannot
 *   bootstrap itself as the baseline against a heavier history that has not
 *   yet been classified loaded.
 */
export function classifyWeekLoad(
  week: WeekLoadSnapshot,
  priorLoadedWeeks: readonly WeekLoadSnapshot[],
  opts?: {
    fraction?: number;
    nonTonnageFloor?: number;
    priorWeeksWithData?: readonly WeekLoadSnapshot[];
  }
): "loaded" | "light" {
  const fraction = opts?.fraction ?? LOADED_WEEK_FRACTION;
  const floor = opts?.nonTonnageFloor ?? NON_TONNAGE_WEEK_FLOOR;
  const fallbackLoaded = weekHasTrainingData(week, floor);
  const useTonnage = week.tonnage > 0;
  const here = useTonnage ? week.tonnage : week.units;
  if (priorLoadedWeeks.length >= 2) {
    const peers = priorLoadedWeeks
      .map((prior) => (useTonnage ? prior.tonnage : prior.units))
      .filter((value) => value > 0);
    if (peers.length < 2) return fallbackLoaded ? "loaded" : "light";
    const med = medianNumber(peers);
    if (med == null || med <= 0) return fallbackLoaded ? "loaded" : "light";
    return here >= fraction * med ? "loaded" : "light";
  }
  if (!fallbackLoaded) return "light";
  if (priorLoadedWeeks.length === 1) return "loaded";
  const priorValues = (opts?.priorWeeksWithData ?? [])
    .map((prior) => (useTonnage ? prior.tonnage : prior.units))
    .filter((value) => value > 0);
  if (!priorValues.length) return "loaded";
  const heaviest = Math.max(...priorValues);
  return here >= fraction * heaviest ? "loaded" : "light";
}

/**
 * Classify a sequence of weeks oldest→newest. Each week's loaded peers are the
 * already-classified loaded weeks in the lookback window before it.
 */
export function classifyLoadedWeeks(
  weeksOldestFirst: readonly WeekLoadSnapshot[],
  opts?: { fraction?: number; nonTonnageFloor?: number; lookback?: number }
): Array<"loaded" | "light"> {
  const lookback = opts?.lookback ?? LOADED_WEEK_LOOKBACK;
  const kinds: Array<"loaded" | "light"> = [];
  for (let i = 0; i < weeksOldestFirst.length; i++) {
    const week = weeksOldestFirst[i]!;
    const priorLoaded: WeekLoadSnapshot[] = [];
    const priorData: WeekLoadSnapshot[] = [];
    // Scan older→newer so the heaviest unlabeled history still reaches the
    // 0-peer bootstrap, and collect up to `lookback` already-loaded weeks
    // (light weeks do not consume a slot).
    for (let j = i - 1; j >= 0; j--) {
      const prior = weeksOldestFirst[j]!;
      if (weekHasTrainingData(prior, opts?.nonTonnageFloor)) priorData.push(prior);
      if (kinds[j] === "loaded" && priorLoaded.length < lookback) priorLoaded.push(prior);
      if (priorLoaded.length >= lookback) break;
    }
    kinds.push(classifyWeekLoad(week, priorLoaded, { ...opts, priorWeeksWithData: priorData }));
  }
  return kinds;
}

// Test hook: cache misses inside the last mesocycle() week-load walk. One Map
// per call is the whole point — without it this path re-queries the same week
// up to 5× on every logged set.
let lastWeekLoadMisses = 0;
export function lastMesocycleWeekLoadMisses(): number {
  return lastWeekLoadMisses;
}

function decisionGradeRecoveryDrifting(recovery: any): boolean {
  const drift = recovery?.delta ?? null;
  const hrvDown =
    drift?.hrv != null && Number(drift.hrv) < 0 && recoverySignalIsDecisionGrade(recovery, "hrv_ms");
  const rhrUp =
    drift?.rhr != null && Number(drift.rhr) > 2 && recoverySignalIsDecisionGrade(recovery, "resting_hr");
  return hrvDown || rhrUp;
}

// How many INDEPENDENT lifts a set of lifts is. Two lifts sharing a movement family
// (family_key — "Cable / Rope Pushdown") or a movement region (movement-region.ts — a rope
// and a bar pushdown, a flat dumbbell and barbell bench) are the same stimulus, so they
// are one witness; the grouping is transitive. A big compound with no region still folds
// with its own family. The deload's fatigue arm counts movement units when the capability
// read is in hand (logConfirmedFatigue) and falls back to this lift grouping when it is not.
export function regressionWitnessCount(
  lifts: ReadonlyArray<Pick<LiftState, "exercise"> & Partial<Pick<LiftState, "family_key" | "muscle_group">>>
): number {
  const parent = lifts.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const owner = new Map<string, number>();
  lifts.forEach((lift, i) => {
    const name = String(lift?.exercise ?? "");
    const family = String(lift?.family_key || movementKey(name) || normalizeExerciseName(name));
    const region = movementRegionKey(name, lift?.muscle_group ?? null);
    for (const key of [family ? `family:${family}` : null, region ? `region:${region}` : null]) {
      if (!key) continue;
      const seen = owner.get(key);
      if (seen == null) owner.set(key, i);
      else parent[find(i)] = find(seen);
    }
  });
  return new Set(lifts.map((_, i) => find(i))).size;
}

function shortfallSessionsOn(date: string): number {
  try {
    return countComparableDoseShortfallSessions(date, 14);
  } catch {
    return 0;
  }
}

// The fatigue arm's movement evidence: slipping movement units when the capability read is
// in hand, else the lift-level rule the units replaced — the regressing lifts he is doing
// (never a resting one), near-variants folded into one witness (regressionWitnessCount).
// A read that cannot be had must never switch protection off, so a failed or missing read
// answers by lifts, not by silence. `null` is the one deliberate "no movement evidence":
// the partial state a capability pass reads while it is itself being finished.
type FatigueEvidence = { units: ProgramCapability } | { lifts: readonly LiftState[] } | null;

function fatigueWitnessCount(evidence: FatigueEvidence): { count: number; byUnits: boolean } {
  if (!evidence) return { count: 0, byUnits: true };
  if ("units" in evidence) return { count: fatigueWitnessUnits(evidence.units).length, byUnits: true };
  const regressing = (Array.isArray(evidence.lifts) ? evidence.lifts : []).filter(
    (lift) => lift?.status === "regressing" && lift?.resting !== true
  );
  return { count: regressionWitnessCount(regressing), byUnits: false };
}

function fatigueFromEvidence(evidence: FatigueEvidence, shortfallSessions: number): { high: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const witnesses = fatigueWitnessCount(evidence);
  if (witnesses.count >= FATIGUE_MIN_SLIPPING_UNITS)
    reasons.push(witnesses.byUnits ? "a couple of your main movements are drifting down" : "a couple of lifts are drifting down");
  if (shortfallSessions >= 2) reasons.push("recent sessions came in short of what was prescribed");
  return { high: reasons.length > 0, reasons };
}

// The capability summary for a date, read through program state's own memo. Null when it
// cannot be read (the lift rule then answers).
function capabilityFor(date: string): ProgramCapability | null {
  try {
    return getProgramState(date).capability ?? null;
  } catch {
    return null;
  }
}

// Exported for the morning read (morning-dose.ts): a sustained HRV decline rests the day
// only beside THIS shortfall — the same log-confirmed one the deload read uses.
//
// The witnesses are MOVEMENT UNITS when the capability read is in hand (capability-
// consumers.ts `fatigueWitnessUnits`): two or more compound units on the plan, each
// slipping with no lighter week or (for the legs) run build to explain it — the cut does
// not explain a slide away here. Variants of one movement are one unit; a resting lift
// belongs to no in-plan unit. `capability` is the summary to judge (program state passes
// its own); omitted, the date's own summary is read. When no usable summary is in hand
// (the read failed, or is missing), `lifts` answer by the lift-level rule: two
// independent regressing lifts he is doing.
export function logConfirmedFatigue(
  date: string,
  lifts?: LiftState[] | null,
  capability?: ProgramCapability | null
): { high: boolean; reasons: string[] } {
  const cap = capability === undefined ? capabilityFor(date) : capability;
  const evidence: FatigueEvidence = capabilityUsable(cap) ? { units: cap } : { lifts: Array.isArray(lifts) ? lifts : [] };
  return fatigueFromEvidence(evidence, shortfallSessionsOn(date));
}

// Athlete-facing mesocycle notes — variant SETS, rotated by calendar day. A
// stable input fires the same branch every morning; one literal would print
// verbatim for weeks.
export const RECOVERY_WEEK_ACTIVE_NOTE_VARIANTS = [
  (until: string) =>
    `Recovery week is active through ${until} — keep the programmed frequency, reduced working-set volume, and easy aerobic continuation.`,
  (until: string) =>
    `Recovery week is active through ${until}: same movements, about half the working volume, crisp easy efforts.`,
  (until: string) =>
    `Recovery week is active through ${until} — let the work absorb, don't chase a new top set.`,
  (until: string) =>
    `Recovery week is active through ${until}. Keep showing up, keep it light, sleep big.`,
] as const;

export const RECOVERY_WEEK_JUST_COMPLETED_NOTE_VARIANTS = [
  "Recovery week completed — resume the build conservatively and let normal progression earn its next step.",
  "Recovery week completed — ease back into the build and let the next step earn itself.",
  "Recovery week completed — start the build again without jumping the dose.",
  "Recovery week completed — pick the build back up from a conservative first step.",
] as const;

export const BUILDING_BASE_NOTE_VARIANTS = [
  "You're rebuilding your training base — keep volume steady and conservative; the load will feel like a jump only because the base is still thin, not because you're overreaching.",
  "This is a base-building stretch — keep the dose steady rather than stacking jumps on a thin history.",
  "You're rebuilding your training base. Hold volume where it is; a thin recent history makes any week feel bigger than it is.",
  "The training base is still thin — keep volume steady and conservative while it fills in.",
] as const;

export const INTENSIFICATION_NOTE_VARIANTS = [
  "Load's ramped this block — hold the line, don't pile on.",
  "This week's load stepped up — hold it here rather than adding more.",
  "The block has ramped — keep the dose where it is and let it land.",
  "Load climbed this stretch — stay with it instead of stacking another jump.",
] as const;

export const NO_DELOAD_ACCUMULATION_NOTE_VARIANTS = [
  "No recent lighter week on record — keep building, plan a reset every 4–6 weeks.",
  "There's no recent reset on the log — keep building, and pencil in a lighter week every 4–6 weeks.",
  "No recent lighter week on record. Keep stacking the work, and plan a reset every 4–6 weeks.",
  "Keep building — a lighter week every 4–6 weeks is the usual rhythm when nothing has reset lately.",
] as const;

export const FATIGUE_DELOAD_NOTE_VARIANTS = [
  (n: number, fatigue: string, loadText: string) =>
    `About ${n} loaded weeks plus ${fatigue} ${loadText} — a reset week is about due.`,
  (n: number, fatigue: string, loadText: string) =>
    `You've stacked about ${n} loaded weeks, and ${fatigue} ${loadText} — a lighter week would pay off now.`,
  (n: number, fatigue: string, loadText: string) =>
    `That's about ${n} loaded weeks with ${fatigue} ${loadText} — a reset week is about due.`,
  (n: number, fatigue: string, loadText: string) =>
    `A stretch of about ${n} loaded weeks, ${fatigue} ${loadText} — time for a lighter week.`,
] as const;

export const STREAK_DELOAD_NOTE_VARIANTS = [
  (n: number) =>
    `You've strung about ${n} loaded weeks together with no reset — a lighter week is about due, even though there's no prior reset on record.`,
  (n: number) =>
    `That's about ${n} loaded weeks without a pause — a reset week would pay off now, even without one on the log.`,
  (n: number) => `A long stretch of loaded weeks (~${n}) with no reset — a lighter week is about due.`,
  (n: number) =>
    `You've been loading for about ${n} weeks straight — a recovery week is about due, even without one on record.`,
] as const;

export const STREAK_DELOAD_NONTONNAGE_NOTE_VARIANTS = [
  (n: number) =>
    `You've strung about ${n} loaded weeks together with no reset — timed/bodyweight/endurance work counts here even when tonnage is low. A lighter week is about due.`,
  (n: number) =>
    `About ${n} loaded weeks of timed/bodyweight/endurance work with no reset — that work counts here even when tonnage is low. A reset week is about due.`,
  (n: number) =>
    `That's about ${n} loaded weeks without a pause. Timed/bodyweight/endurance work counts here even when tonnage is low — a lighter week is about due.`,
  (n: number) =>
    `You've been loading for about ${n} weeks on timed/bodyweight/endurance work, which counts here even when tonnage is low. A reset week is about due.`,
] as const;

export const MESO_FEEL_SUPPORT_VARIANTS = [
  (feel: string) => `Sessions have also been reading that way — ${feel}.`,
  (feel: string) => `The ratings line up with that: ${feel}.`,
  (feel: string) => `That's showing up in how sessions have felt, too (${feel}).`,
  (feel: string) => `How the sessions have felt agrees (${feel}).`,
] as const;

export const SINCE_RECOVERY_NOTE_VARIANTS = [
  (n: number) => `${n} week${n === 1 ? "" : "s"} since the completed recovery week — building.`,
  (n: number) => `${n} week${n === 1 ? "" : "s"} out of the recovery week — back to building.`,
  (n: number) => `Building again — ${n} week${n === 1 ? "" : "s"} since the completed recovery week.`,
  (n: number) => `${n} week${n === 1 ? "" : "s"} since the recovery week wrapped — keep building.`,
] as const;

export const SINCE_DELOAD_NOTE_VARIANTS = [
  (n: number) => `${n} week${n === 1 ? "" : "s"} since your last lighter week — building.`,
  (n: number) => `${n} week${n === 1 ? "" : "s"} since the last reset — keep building.`,
  (n: number) => `Building — ${n} week${n === 1 ? "" : "s"} on from the last lighter week.`,
  (n: number) => `${n} week${n === 1 ? "" : "s"} since your last reset — stacking the work.`,
] as const;

function underChronicDeloadDetector(
  weekBack: number,
  week: WeekLoadSnapshot,
  loadAt: (back: number) => WeekLoadSnapshot
): boolean {
  const base = [weekBack + 1, weekBack + 2, weekBack + 3].map((b) => loadAt(b).tonnage);
  const chronic = base.reduce((a, b) => a + b, 0) / base.length;
  return chronic > 0 && week.tonnage > 0 && week.tonnage < chronic * 0.6;
}

function appendSupportingFeel(note: string, reasons: string[], date: string): string {
  if (!reasons.length) return note;
  const feel = reasons.join(" and ");
  const support = pickDayVariant(MESO_FEEL_SUPPORT_VARIANTS, date, "meso-feel-support")(feel);
  return `${note} ${support}`;
}

// Everything the mesocycle read MEASURES — the loaded-weeks streak, the reset, the tonnage
// ACWR, physiology, the block — apart from the log-confirmed fatigue, which needs the
// capability read (and the capability read needs program state). Measured once; decided
// by `mesocycleDecide` with whatever fatigue evidence is in hand.
interface MesoMeasure {
  weeksSince: number | null;
  loadedStreak: number;
  acwr: number | null;
  buildingBase: boolean;
  recoveryDrifting: boolean;
  recentHybridHeavy: boolean;
  feedbackReasons: string[];
  shortfallSessions: number;
  blockSuppressesDeloadDue: boolean;
  lastWeekTonnage: number;
}

function mesocycleMeasure(
  date: string,
  recovery?: any,
  recoveryWeek?: ActiveRecoveryWeek | null,
  completedRecoveryWeek?: CompletedRecoveryWeekLedger | null
): MesoMeasure {
  // A LIGHT week breaks the loaded streak. It is the detected reset (weeksSince)
  // only when it is ALSO under the existing 0.6× chronic detector — travel-light
  // weeks must not keep the streak alive, and they must not mint deload-due on
  // their own. Start at w=1 (the current week is in-progress).
  const loadCache = new Map<number, WeekLoadSnapshot>();
  lastWeekLoadMisses = 0;
  const weekLoadAt = (weekBack: number): WeekLoadSnapshot => {
    const hit = loadCache.get(weekBack);
    if (hit) return hit;
    lastWeekLoadMisses++;
    const snap = {
      tonnage: weeklyTonnage(date, weekBack),
      units: weeklyNonTonnageLoad(date, weekBack).units,
    };
    loadCache.set(weekBack, snap);
    return snap;
  };
  // Oldest→newest, with extra history so week 12 still has loaded peers behind it.
  // A streak still unbroken there is counted on, up to a year.
  const classifyWeeks = (through: number) => {
    const oldestBack = through + LOADED_WEEK_LOOKBACK;
    const oldestFirst: WeekLoadSnapshot[] = [];
    for (let w = oldestBack; w >= 1; w--) oldestFirst.push(weekLoadAt(w));
    const kindsOldestFirst = classifyLoadedWeeks(oldestFirst);
    const weeks: { weekBack: number; load: WeekLoadSnapshot; kind: "loaded" | "light" }[] = [];
    for (let w = 1; w <= through; w++) {
      const idx = oldestBack - w;
      weeks.push({ weekBack: w, load: oldestFirst[idx]!, kind: kindsOldestFirst[idx]! });
    }
    return weeks;
  };
  let classified = classifyWeeks(12);
  while (classified.length < 48 && classified.every((week) => week.kind === "loaded"))
    classified = classifyWeeks(classified.length + 12);
  let weeksSince: number | null = null;
  for (const week of classified) {
    if (week.weekBack > 8) break;
    if (week.kind === "light" && underChronicDeloadDetector(week.weekBack, week.load, weekLoadAt)) {
      weeksSince = week.weekBack;
      break;
    }
  }
  // The applied/completed recovery ledger RESETS weeksSince (and therefore the
  // streak below). It never mints deload-due on its own — that is why this merge
  // happens before the streak is counted, not after.
  if (!recoveryWeek && completedRecoveryWeek) {
    weeksSince =
      weeksSince == null
        ? completedRecoveryWeek.weeks_since_completion
        : Math.min(weeksSince, completedRecoveryWeek.weeks_since_completion);
  }
  // Consecutive COMPLETED loaded weeks from w=1. A LIGHT week (travel, untrained,
  // or a detected reset) breaks the streak; the streak restarts after it.
  let loadedStreak = 0;
  for (const week of classified) {
    if (weeksSince != null && week.weekBack >= weeksSince) break;
    if (week.kind !== "loaded") break;
    loadedStreak++;
  }
  // ACWR: this week's load vs the chronic base of the FOUR PRIOR weeks (the chronic
  // window must EXCLUDE the acute week, or the ratio is biased toward 1 and a real
  // spike never crosses the threshold). Mirrors the endurance ACWR below.
  const acute = weekLoadAt(0).tonnage;
  const chronicWeeks = [1, 2, 3, 4].map((b) => weekLoadAt(b).tonnage);
  const chronic4 = chronicWeeks.reduce((a, b) => a + b, 0) / 4;
  // LOW-BASE GUARD: a ratio off a near-zero / barely-logged chronic base is
  // meaningless (a returning athlete logging their first couple of weeks reads as
  // a huge "spike"). Two gates: enough WEEKS of real history (≥3 of the prior 4
  // weeks actually trained — otherwise the chronic average is mostly pre-logging
  // zeros, which the absolute floor alone won't catch) AND a chronic average above
  // the floor. Below either we don't trust an ACWR — they're BUILDING a base, not
  // spiking. Above both the ratio is honest.
  const chronicWeeksWithData = chronicWeeks.filter((t) => t > 0).length;
  const hasChronicBase = chronicWeeksWithData >= 3 && chronic4 >= TONNAGE_CHRONIC_FLOOR;
  const acwr = hasChronicBase ? Math.round((acute / chronic4) * 100) / 100 : null;
  const buildingBase = acute > 0 && !hasChronicBase;

  const rec = recovery ?? getRecoverySummary(14);
  const recoveryDrifting = decisionGradeRecoveryDrifting(rec);
  const feedbackFatigue = recentFeedbackFatigue(date);
  const recentHybridHeavy = recentEnduranceImpacts(7, date).some((i) => i.load === "heavy");

  const block = (() => {
    try {
      return getActiveBlock();
    } catch {
      return null;
    }
  })();
  // Active recovery week already forces phase=deload below, so block.phase here
  // is the effective phase. A young block, or a programmed deload/realization,
  // never reads deload-due — the block is the plan. Fresh only suppresses
  // deload-due; intensification / base-building / accumulation notes still run.
  const startedOn = stampLocalDay(block?.started_at);
  const startedAgeDays = /^\d{4}-\d{2}-\d{2}$/.test(startedOn) ? daysBetweenISO(date, startedOn) : null;
  // …unless the loaded streak runs straight THROUGH the previous block's scheduled
  // deload into this one: a push athlete runs that week as intensification
  // (block-phase.ts), so no reset happened, and a fresh block must not hide the
  // deload the loaded weeks now call for for two more weeks.
  const carriedPastSkippedDeload = (): boolean => {
    try {
      if (!block || startedAgeDays == null || loadedStreak * 7 <= startedAgeDays) return false;
      if (effectiveTrainingDrive(date) !== "push") return false;
      const previous = previousCompletedBlock(block);
      return !!previous && blockEndsInDeload(previous);
    } catch {
      return false;
    }
  };
  const freshBlock =
    !!block &&
    Number(block.week_index) <= 2 &&
    startedAgeDays != null &&
    startedAgeDays >= 0 &&
    startedAgeDays <= FRESH_BLOCK_MAX_AGE_DAYS &&
    !carriedPastSkippedDeload();
  const blockPhase = String(block?.phase ?? "");
  const blockSuppressesDeloadDue = freshBlock || blockPhase === "deload" || blockPhase === "realization";

  return {
    weeksSince,
    loadedStreak,
    acwr,
    buildingBase,
    recoveryDrifting,
    recentHybridHeavy,
    feedbackReasons: feedbackFatigue.reasons,
    shortfallSessions: shortfallSessionsOn(date),
    blockSuppressesDeloadDue,
    lastWeekTonnage: weekLoadAt(1).tonnage,
  };
}

// The mesocycle read, decided from its measurements and the fatigue arm's movement
// evidence (FatigueEvidence: the capability summary, the lift rule when the read failed,
// or null for the partial state a capability pass reads).
function mesocycleDecide(
  date: string,
  m: MesoMeasure,
  recoveryWeek: ActiveRecoveryWeek | null | undefined,
  completedRecoveryWeek: CompletedRecoveryWeekLedger | null | undefined,
  fatigueEvidence: FatigueEvidence
): MesocycleState {
  let weeksSince = m.weeksSince;
  const { loadedStreak, acwr, buildingBase, recentHybridHeavy, blockSuppressesDeloadDue } = m;
  const feedbackFatigue = { reasons: m.feedbackReasons };
  // Movement units when the read is in hand, lifts when it failed (logConfirmedFatigue).
  const logFatigue = fatigueFromEvidence(fatigueEvidence, m.shortfallSessions);
  // deload-due may come ONLY from a long loaded streak, or from a 4-week loaded
  // streak plus log-confirmed fatigue plus physiology. Felt ratings never trigger.
  // An ask that was closed, unanswered or refused, spent the weeks behind it (recovery-ask.ts).
  const sinceClosed = loadedStreak >= FATIGUE_DELOAD_MIN_WEEKS ? weeksSinceAskClosed(date, loadedStreak) : null;
  const freshStreak = sinceClosed == null ? loadedStreak : Math.min(loadedStreak, sinceClosed);
  const deloadDueByStreak = freshStreak >= DELOAD_DUE_CONSECUTIVE_WEEKS;
  const fatigueDeload =
    freshStreak >= FATIGUE_DELOAD_MIN_WEEKS && logFatigue.high && (m.recoveryDrifting || recentHybridHeavy);
  let question: MesocycleState["deload_question"];

  let phase: MesoPhase;
  let note: string;
  if (recoveryWeek) {
    phase = "deload";
    note = pickDayVariant(RECOVERY_WEEK_ACTIVE_NOTE_VARIANTS, date, "meso-recovery-active")(recoveryWeek.until);
    weeksSince = 0;
  } else {
    const earned = !blockSuppressesDeloadDue && (fatigueDeload || (deloadDueByStreak && !buildingBase));
    if (earned) {
      const ask = recoveryAskState(date);
      if (ask === "waiting" || ask === "declined") question = ask;
      else if (ask === "open" && freshStreak % DELOAD_DUE_CONSECUTIVE_WEEKS !== 0 && nobodyAsks()) question = "aged";
    }
    const due = earned && question == null;
    if (due && fatigueDeload) {
      phase = "deload-due";
      const fatigue = logFatigue.reasons.join(" and ");
      const loadText = recentHybridHeavy
        ? "with hard endurance layered onto the block"
        : "with recovery drifting";
      note = appendSupportingFeel(
        pickDayVariant(FATIGUE_DELOAD_NOTE_VARIANTS, date, "meso-fatigue-deload")(
          loadedStreak,
          fatigue,
          loadText
        ),
        feedbackFatigue.reasons,
        date
      );
    } else if (buildingBase) {
      phase = "accumulation";
      note = pickDayVariant(BUILDING_BASE_NOTE_VARIANTS, date, "meso-building-base");
    } else if (due && deloadDueByStreak) {
      phase = "deload-due";
      const nonTonnageStreak = m.lastWeekTonnage <= 0;
      note = appendSupportingFeel(
        pickDayVariant(
          nonTonnageStreak ? STREAK_DELOAD_NONTONNAGE_NOTE_VARIANTS : STREAK_DELOAD_NOTE_VARIANTS,
          date,
          nonTonnageStreak ? "meso-streak-deload-nontonnage" : "meso-streak-deload"
        )(loadedStreak),
        feedbackFatigue.reasons,
        date
      );
    } else if (acwr != null && acwr >= 1.4) {
      phase = "intensification";
      note = pickDayVariant(INTENSIFICATION_NOTE_VARIANTS, date, "meso-intensification");
    } else if (completedRecoveryWeek && weeksSince === 0) {
      phase = "accumulation";
      note = pickDayVariant(RECOVERY_WEEK_JUST_COMPLETED_NOTE_VARIANTS, date, "meso-recovery-just-done");
    } else if (weeksSince == null) {
      phase = "accumulation";
      note = pickDayVariant(NO_DELOAD_ACCUMULATION_NOTE_VARIANTS, date, "meso-no-deload");
    } else {
      phase = "accumulation";
      note = pickDayVariant(
        completedRecoveryWeek ? SINCE_RECOVERY_NOTE_VARIANTS : SINCE_DELOAD_NOTE_VARIANTS,
        date,
        completedRecoveryWeek ? "meso-since-recovery" : "meso-since-deload"
      )(weeksSince);
    }
  }

  return {
    weeks_since_deload: weeksSince,
    phase,
    acute_chronic_ratio: acwr,
    note,
    ...(fatigueDeload || deloadDueByStreak
      ? {
          deload_evidence: true as const,
          deload_basis: { arm: fatigueDeload ? ("fatigue" as const) : ("streak" as const), loaded_weeks: loadedStreak },
        }
      : {}),
    ...(question ? { deload_question: question } : {}),
  };
}

// ---- endurance state ----
// Exported for the reaction-model + next-step engines (prior-week endurance load).
export function weeklyKm(date: string, weekBack: number, patterns: string[]): number {
  const end = isoDaysAgo(date, weekBack * 7);
  const start = isoDaysAgo(date, weekBack * 7 + 6);
  const key = memoKey(patterns);
  if (key == null) return weeklyKmRead(start, end, patterns);
  return requestMemo(`weekly_km:${start}:${end}:${key}`, () => weeklyKmRead(start, end, patterns), copyFlat);
}

function weeklyKmRead(start: string, end: string, patterns: string[]): number {
  const sport = activitySportWhere("activities", patterns);
  // Summed in JS, not SQL, so a hand log shadowing the watch's row of the same run
  // (withoutShadowActivities) never counts its kilometres twice.
  const rows = db
    .prepare(
      `SELECT date, type, source, external_id, duration_min, distance_km FROM activities
      WHERE date >= ? AND date <= ? AND (${sport.sql})`
    )
    .all(start, end, ...sport.params) as any[];
  const km = withoutShadowActivities(rows).reduce((sum, row) => {
    const value = Number(row.distance_km);
    return Number.isFinite(value) && value > 0 ? sum + value : sum;
  }, 0);
  return Math.round(km * 10) / 10;
}

// ---- the running-volume spike (the Brief's `endurance_volume_spike`) ----
// ONE definition, read by the Brief (day-read.ts) and by the run morning read
// (run-day-intensity.ts), so the two can never disagree about a spiking week: the seven
// days ending YESTERDAY (today is still being lived) against the average of the three
// weeks before, and a real amount of running so a near-zero base cannot trip it.
export const RUN_VOLUME_SPIKE_MIN_KM = 25;
export const RUN_VOLUME_SPIKE_RATIO = 1.5;
export function runVolumeSpikeRead(date: string): { last_week_km: number; chronic_km: number; volume_spike: boolean } {
  const acuteWeekEnd = isoDaysAgo(date, 1);
  const lastWeekKm = acuteWeekEnd ? weeklyKm(acuteWeekEnd, 0, RUN_SPORT_PATTERNS) : 0;
  const priorKm = [1, 2, 3].map((weekBack) => weeklyKm(date, weekBack, RUN_SPORT_PATTERNS));
  const chronic = priorKm.reduce((a, b) => a + b, 0) / priorKm.length;
  return {
    last_week_km: lastWeekKm,
    chronic_km: chronic,
    volume_spike: lastWeekKm >= RUN_VOLUME_SPIKE_MIN_KM && chronic > 0 && lastWeekKm > chronic * RUN_VOLUME_SPIKE_RATIO,
  };
}

function weeklySportEvidence(date: string): Record<string, EnduranceSportVolumeEvidence> {
  const start = isoDaysAgo(date, 6);
  const rows = withoutShadowActivities(
    db
      .prepare(
        `SELECT date, type, duration_min, distance_km, source, external_id FROM activities WHERE date >= ? AND date <= ?`
      )
      .all(start, date) as any[]
  );
  const grouped = new Map<string, EnduranceSportVolumeEvidence & { sourceSet: Set<string> }>();
  for (const activity of rows) {
    const sport = canonicalEnduranceSport(activity.type);
    let row = grouped.get(sport.key);
    if (!row) {
      row = {
        sport: sport.key,
        label: sport.label,
        sessions: 0,
        distance_km: 0,
        moving_min: 0,
        sources: [],
        sourceSet: new Set(),
        last_date: null,
        provenance: "activities",
      };
      grouped.set(sport.key, row);
    }
    row.sessions++;
    const km = Number(activity.distance_km);
    const min = Number(activity.duration_min);
    if (Number.isFinite(km) && km > 0) row.distance_km += km;
    if (Number.isFinite(min) && min > 0) row.moving_min += min;
    const activityDate = String(activity.date ?? "").slice(0, 10);
    if (activityDate && (!row.last_date || activityDate > row.last_date)) row.last_date = activityDate;
    row.sourceSet.add(String(activity.source || "manual"));
  }
  const out: Record<string, EnduranceSportVolumeEvidence> = {};
  for (const [key, row] of grouped) {
    const { sourceSet, ...publicRow } = row;
    out[key] = {
      ...publicRow,
      distance_km: Math.round(row.distance_km * 10) / 10,
      moving_min: Math.round(row.moving_min),
      sources: [...sourceSet].sort(),
    };
  }
  return out;
}

function enduranceState(date: string): EnduranceState {
  const profile = getProfile();
  const configuredSports = configuredEnduranceSportKeys(profile?.endurance_sport);
  const primarySport = configuredSports[0] ?? "run";
  const patterns = sportPatternsForKey(primarySport);
  const primaryDescriptor = canonicalEnduranceSport(primarySport);
  const bySport = weeklySportEvidence(date);
  const lastWeek = weeklyKm(date, 0, patterns);
  const chronicWeeksKm = [1, 2, 3, 4].map((b) => weeklyKm(date, b, patterns));
  const chronic = chronicWeeksKm.reduce((a, b) => a + b, 0) / 4;
  // LOW-BASE GUARD (mirrors the tonnage one): a weekly-km ratio off a near-zero
  // chronic base reads as a huge spike for a returning runner logging their first
  // real week. Below the floor we don't trust the ACWR — they're rebuilding aerobic
  // base, not spiking dangerous mileage.
  const chronicWeeksWithData = chronicWeeksKm.filter((k) => k > 0).length;
  const hasEnduranceBase = chronicWeeksWithData >= 3 && chronic >= ENDURANCE_CHRONIC_FLOOR_KM;
  const acwr = hasEnduranceBase ? Math.round((lastWeek / chronic) * 100) / 100 : null;
  const buildingBase = lastWeek > 0 && !hasEnduranceBase;
  const start4 = isoDaysAgo(date, 27);
  const activitySport = activitySportWhere("activities", patterns);
  const aSport = activitySportWhere("a", patterns);

  const longest = db
    .prepare(
      `SELECT MAX(distance_km) AS km FROM activities
      WHERE date >= ? AND date <= ? AND (${activitySport.sql})`
    )
    .get(start4, date, ...activitySport.params) as any;

  // Quality = a synced effort that was genuinely hard. A RUN with heart rate and a usable
  // personal model is judged by that model and his own session title (run-intensity.ts,
  // owner law 2026-09-25 — never the watch's te_label or anaerobic effect), and one he
  // stated easy never counts; anything else keeps the watch's label / anaerobic-effect bar.
  const qualityRows = db
    .prepare(
      `SELECT a.date AS date, a.type AS type, a.rpe AS rpe, a.raw_text AS raw_text,
              g.te_label AS te_label, g.anaerobic_te AS anaerobic_te, g.avg_hr AS avg_hr,
              COALESCE(g.moving_min, g.duration_min, a.duration_min) AS hr_minutes,
              g.name AS g_name, g.hr_zones_json AS zones,
              g.structure_json AS structure, g.laps_json AS laps
         FROM activities a JOIN garmin_activities g ON g.activity_id = a.id
        WHERE a.date >= ? AND a.date <= ?
          AND (${aSport.sql})`
    )
    .all(start4, date, ...aSport.params) as any[];
  const qualityModels = new Map<string, HrModel | null>();
  const hasQuality = qualityRows.some((r) => {
    if (isStatedEasyRpe(r.rpe)) return false;
    const day = String(r.date).slice(0, 10);
    const personal = personalRunReadForRow(r, () => {
      if (!qualityModels.has(day)) qualityModels.set(day, usablePersonalHrModel(day));
      return qualityModels.get(day) ?? null;
    });
    if (personal) return personal.hard;
    return (
      ["TEMPO", "THRESHOLD", "VO2MAX", "ANAEROBIC", "LACTATE_THRESHOLD"].includes(String(r.te_label ?? "").toUpperCase()) ||
      Number(r.anaerobic_te ?? 0) >= 2
    );
  });

  // Easy-pace efficiency: avg pace (min/km) of the chosen endurance sport, recent half vs older half.
  // Shadows are dropped against the day's FULL sport set (a shadow's watch row may
  // itself lack a pace), then the pace filter applies.
  const paceRows = withoutShadowActivities(
    db
      .prepare(
        `SELECT a.date AS date, a.type AS type, a.source AS source, a.external_id AS external_id,
              a.duration_min AS duration_min, a.distance_km AS distance_km FROM activities a
       WHERE a.date >= ? AND a.date <= ? AND (${aSport.sql}) ORDER BY a.date, a.id`
      )
      .all(isoDaysAgo(date, 41), date, ...aSport.params) as any[]
  )
    .filter((r) => Number(r.distance_km) > 1 && Number(r.duration_min) > 0)
    .map((r) => ({ date: r.date, dur: r.duration_min, km: r.distance_km }));
  let paceTrend: EnduranceState["pace_trend"] = null;
  if (paceRows.length >= 4) {
    const paces = paceRows.map((r) => ({ date: r.date, pace: Number(r.dur) / Number(r.km) }));
    const mid = Math.floor(paces.length / 2);
    const older = paces.slice(0, mid).reduce((a, b) => a + b.pace, 0) / mid;
    const newer = paces.slice(mid).reduce((a, b) => a + b.pace, 0) / (paces.length - mid);
    paceTrend = newer < older * 0.98 ? "improving" : newer > older * 1.02 ? "declining" : "stable";
  }

  // Status reads the load trajectory; the action is the single most useful nudge —
  // decoupled so "all one pace, add a quality session" (the ceiling-raiser) isn't
  // masked by a mild base build. Established volume = the larger of this week and
  // the chronic average, so a quiet week doesn't hide a real base.
  const base = Math.max(lastWeek, chronic);
  // buildingBase (returning runner, thin chronic base, ACWR suppressed) reads as
  // "building" — NEVER "spiking" — so the action is a calm conservative build, not
  // a scary "ease off". A real ACWR only kicks in once the base clears the floor.
  const status: EnduranceState["status"] = buildingBase
    ? "building"
    : acwr != null && acwr >= 1.5
      ? "spiking"
      : acwr != null && acwr < 0.7 && chronic > 0
        ? "detraining"
        : acwr != null && acwr >= 1.1
          ? "building"
          : "maintaining";
  // `status` stays the load trajectory the run engine reads; a chosen step down changes
  // what is said and suggested about it, never the figure.
  const byChoice = status === "detraining" && primarySport === "run" ? chosenRunVolume(date) : null;
  let action: EnduranceState["suggested_action"];
  let why: string;
  const volumeWord = primarySport === "run" ? "Mileage" : `${primaryDescriptor.label} distance`;
  if (status === "spiking") {
    action = "ease";
    why = `${volumeWord} jumped this week — hold it here and let it absorb before adding more.`;
  } else if (status === "detraining" && byChoice) {
    action = "hold";
    why = `${CHOSEN_RUN_WORDS[byChoice].charAt(0).toUpperCase()}${CHOSEN_RUN_WORDS[byChoice].slice(1)} — holding here.`;
  } else if (status === "detraining") {
    action = "build";
    why = `${primaryDescriptor.label} has tapered off — a gentle, steady rebuild will bring the base back.`;
  } else if (buildingBase) {
    action = "build";
    why = `You're rebuilding your aerobic base — keep ${primaryDescriptor.label.toLowerCase()} easy and conservative; this is base-building, not overreaching.`;
  } else if (!hasQuality && base >= 10) {
    action = "add-quality";
    why = "Solid easy base, but it's all one pace — one tempo or interval session a week would lift your ceiling.";
  } else if (status === "building") {
    action = "build";
    why = "Base is building nicely — keep the weekly step conservative (~10%).";
  } else {
    action = "hold";
    why = "Endurance is ticking over steadily.";
  }

  return {
    sport: primarySport,
    sport_label: primaryDescriptor.label,
    last_week_km: lastWeek,
    acute_chronic_ratio: acwr,
    longest_km_4wk: longest?.km != null ? Math.round(Number(longest.km) * 10) / 10 : null,
    has_quality: hasQuality,
    pace_trend: paceTrend,
    status,
    ...(byChoice ? { by_choice: true } : {}),
    suggested_action: action,
    why,
    by_sport: bySport,
  };
}

// ---- hybrid interference: endurance load x strength plan x fat-loss context ----
const LOWER_GROUPS = new Set<MuscleGroup>(["quads", "hamstrings", "glutes", "calves"]);

function weekDayNumber(iso: string): number {
  const day = new Date(iso + "T00:00:00Z").getUTCDay();
  return day === 0 ? 7 : day;
}

function cap(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function impactSummary(impact: EnduranceImpact): HybridEnduranceImpact {
  return {
    date: impact.date,
    days_ago: impact.days_ago,
    type: impact.type,
    label: impact.label,
    duration_min: impact.duration_min,
    distance_km: impact.distance_km,
    intensity: impact.intensity,
    load: impact.load,
    regions: impact.regions,
    detail: impact.detail,
    why: impact.why,
    training_load: impact.training_load,
  };
}

interface PlannedStrengthDay {
  plan_day_id: number;
  day_number: number;
  day_name: string;
  focus: string | null;
  groups: MuscleGroup[];
  heavy_leg_day: boolean;
}

function plannedStrengthDays(): PlannedStrengthDay[] {
  const rows = db
    .prepare(
      `SELECT pd.id AS plan_day_id, pd.day_number AS day_number, pd.name AS day_name, pd.focus AS focus,
            e.name AS exercise, e.muscle_group AS muscle_group,
            pi.sets AS sets, pi.target_weight AS target_weight
       FROM plan_days pd
       JOIN plan_items pi ON pi.plan_day_id = pd.id
       LEFT JOIN exercises e ON e.id = pi.exercise_id
      WHERE COALESCE(pi.kind, 'strength') != 'cardio'
      ORDER BY pd.day_number, pi.position`
    )
    .all() as any[];
  const byDay = new Map<number, PlannedStrengthDay>();
  for (const row of rows) {
    const group = primaryMuscleGroup(String(row.exercise || ""), row.muscle_group);
    if (!group) continue;
    const dayNumber = Number(row.day_number);
    if (!Number.isFinite(dayNumber)) continue;
    const cur = byDay.get(dayNumber) ?? {
      plan_day_id: Number(row.plan_day_id),
      day_number: dayNumber,
      day_name: String(row.day_name || `Day ${dayNumber}`),
      focus: row.focus == null ? null : String(row.focus),
      groups: [],
      heavy_leg_day: false,
    };
    if (!cur.groups.includes(group)) cur.groups.push(group);
    const lower = LOWER_GROUPS.has(group);
    const loaded = Number(row.target_weight ?? 0) > 0 || Number(row.sets ?? 0) >= 3;
    const heavyName = /\b(squat|deadlift|hinge|leg press|lunge|split squat|step up|hack|rdl)\b/i.test(
      String(row.exercise || "")
    );
    if (lower && (loaded || heavyName || /leg|lower|squat|hinge/i.test(`${row.day_name || ""} ${row.focus || ""}`))) {
      cur.heavy_leg_day = true;
    }
    byDay.set(dayNumber, cur);
  }
  return [...byDay.values()].sort((a, b) => a.day_number - b.day_number);
}

function completedPlanDayOnDate(planDayId: number, date: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS yes FROM sessions s
        WHERE s.plan_day_id = ? AND s.date = ?
          AND (s.finished_at IS NOT NULL OR EXISTS (SELECT 1 FROM logged_sets ls WHERE ls.session_id = s.id))
        LIMIT 1`
    )
    .get(planDayId, date) as any;
  return !!row?.yes;
}

function nextStrengthConflict(
  date: string,
  affectedGroups: MuscleGroup[],
  impacts: EnduranceImpact[]
): HybridStrengthConflict | null {
  const days = plannedStrengthDays();
  if (!days.length) return null;
  const today = weekDayNumber(date);
  const ordered = days
    .map((d) => {
      let daysUntil = (d.day_number - today + 7) % 7;
      // Today's plan day is no longer "next" once its real session is complete;
      // the next occurrence is a week away.
      if (daysUntil === 0 && completedPlanDayOnDate(d.plan_day_id, date)) daysUntil = 7;
      return { ...d, days_until: daysUntil };
    })
    .sort((a, b) => a.days_until - b.days_until || a.day_number - b.day_number);
  const next = ordered[0];
  const affected = new Set(affectedGroups);
  const impacted = next.groups.filter((g) => affected.has(g));
  const impactedLower = impacted.some((g) => LOWER_GROUPS.has(g));
  const overlappingImpacts = impacts.filter((impact) => impact.regions.some((group) => impacted.includes(group)));
  const leadImpact = overlappingImpacts[0] ?? impacts[0] ?? null;
  let advice: HybridStrengthAdvice = "ok";
  let why = "The next strength day does not meaningfully overlap the recent endurance load.";
  if (leadImpact && impacted.length) {
    const labels = [...new Set(overlappingImpacts.map((impact) => impact.label))];
    const what =
      labels.length > 1 ? labels.join(" + ") : `${leadImpact.detail ? `${leadImpact.detail} ` : ""}${leadImpact.label}`;
    const anyHeavy = overlappingImpacts.some((impact) => impact.load === "heavy");
    if (anyHeavy && next.heavy_leg_day && impactedLower && next.days_until <= 1) {
      advice = "swap-or-upper";
      why = `${cap(impacted.join(", "))} just took a ${what} dose — make the next lower-body session upper/core, technique-only, or keep legs easy.`;
    } else if (overlappingImpacts.some((impact) => impact.load !== "light") && next.days_until <= 2) {
      advice = "hold-load";
      why = `${cap(impacted.join(", "))} overlaps the recent ${what}; hold lower-body load or trim sets until it absorbs.`;
    } else {
      why = `${cap(impacted.join(", "))} overlaps the recent endurance work, but there is enough space before this day to keep it as planned if recovery is normal.`;
    }
  }
  return {
    day_number: next.day_number,
    day_name: next.day_name,
    focus: next.focus,
    days_until: next.days_until,
    groups: next.groups,
    impacted_groups: impacted,
    heavy_leg_day: next.heavy_leg_day,
    advice,
    why,
  };
}

function hybridFuelRead(
  profile: any,
  impact: EnduranceImpact | null,
  endurance: EnduranceState | null
): HybridFuelRead | null {
  const mode = effectiveGoalMode(profile);
  if (mode !== "lose") return null;
  if (!impact) {
    return {
      risk: "low",
      why: "Fat-loss mode is active, but there is no recent endurance load competing for recovery right now.",
    };
  }
  if (impact.load === "heavy" || endurance?.status === "spiking") {
    return {
      risk: "high",
      why: "Fat-loss mode plus a hard/long endurance dose raises the cost of adding more load — protect protein, carbs around the session, sleep, and lean-safe pace before pushing volume.",
    };
  }
  if (impact.load === "moderate") {
    return {
      risk: "watch",
      why: "Fat-loss mode and endurance work can coexist, but do not deepen the deficit on quality or long-run days.",
    };
  }
  return { risk: "low", why: "Keep the deficit lean-safe and protein anchored; today's endurance load is light." };
}

function hybridState(
  date: string,
  endurance: EnduranceState | null,
  enduranceConfigured: boolean,
  meso: MesocycleState
): HybridState | null {
  const impacts = recentEnduranceImpacts(3, date);
  const materialImpacts = impacts.filter((impact) => impact.load !== "light");
  const lead = materialImpacts[0] ?? impacts[0] ?? null;
  const affectedGroups = [...new Set(materialImpacts.flatMap((impact) => impact.regions))];
  const conflict = nextStrengthConflict(date, affectedGroups, materialImpacts);
  const profile = getProfile();
  const fuel = hybridFuelRead(profile, lead, endurance);
  const shouldShow = enduranceConfigured || !!lead || fuel?.risk !== "low";
  if (!shouldShow) return null;

  let status: HybridStatus = "clear";
  if (fuel?.risk === "high") status = "fuel-protect";
  else if (conflict?.advice === "swap-or-upper" || conflict?.advice === "easy-only") status = "shift-legs";
  else if (conflict?.advice === "hold-load" || fuel?.risk === "watch" || lead?.load === "heavy") status = "watch";

  let headline: string;
  if (!lead) {
    headline = "No recent endurance load is competing with strength right now.";
  } else if (status === "fuel-protect") {
    headline = "Endurance plus fat loss is the limiter today — protect fuel and recovery before adding load.";
  } else if (status === "shift-legs") {
    const labels = [...new Set(materialImpacts.map((impact) => impact.label))];
    headline = `${cap(labels.join(" + ") || lead.label)} loaded the legs hard; move heavy lower-body work or keep it easy.`;
  } else if (status === "watch") {
    const labels = [...new Set(materialImpacts.map((impact) => impact.label))];
    headline = `${cap(labels.join(" + ") || lead.label)} is in the worked regions; keep overlapping strength conservative until it absorbs.`;
  } else {
    headline = "Endurance and strength are not meaningfully competing today.";
  }

  return {
    status,
    headline,
    affected_groups: affectedGroups,
    recent_endurance: lead ? impactSummary(lead) : null,
    recent_endurance_all: materialImpacts.map(impactSummary).slice(0, 6),
    next_strength: conflict,
    fuel,
    // The cross-modality budget rides here rather than on its own surface: this IS the
    // object that already answers "are these two competing this week". It reaches the
    // athlete only through adaptations_due, the same channel the per-lane guards use.
    combined_load: combinedLoadState(date, meso, endurance),
  };
}

// ---- the aggregate ----
// MEMOIZED (repo/training-cache.ts): a single page render fans this heavy read
// (~100–200 synchronous queries — an N+1 over every distinct exercise, each an
// unbounded est-1RM history scan) out several times. It's a pure function of the
// logged training + recovery data for a given date, so memoize on (date, training
// version + SQL backstop) and serve a structuredClone (callers sort/mutate lifts).
//
// A program state takes ONE answer from a recovery view: is recovery drifting? A view that
// answers as this morning's own summary does is that state, whoever read it. One that answers
// differently (the day-energy read hands in an earlier evening's) is another state, and the
// slot's key says so: it is never served to a caller who brought none.
//
// A few slots (bounded, least-recently-read dropped first): one page render reads
// `today` AND the run engine's week dates (next Monday, last week's anchor), and a
// single slot thrashed between them — every alternation recomputed the whole state.
// A slot whose version/backstop has moved simply never matches again and ages out,
// and every slot is keyed to the wall-clock day it was read on, so a historical or
// future date's state is never carried across midnight.
// Registered for the test-isolate reset.
const PROGRAM_STATE_SLOTS = 12;
interface ProgramStateSlot extends KeptRead<ProgramState> {
  /** What the finished state's pass computed (see `finishedPass`); null on a partial one. */
  pass: { read: StrengthCapabilityRead; ladder: UnitPlateauLadder | null } | null;
}
const programStateCache = new Map<string, ProgramStateSlot>();
registerTrainingCacheClear(() => {
  programStateCache.clear();
});

// THE CAPABILITY PASS. A program state is finished by the capability read for its date
// (the headline's tally, `adaptations_due`, the deload's fatigue arm). That read itself
// reads program state (its endurance and hybrid reads, and — through the race build, the
// run engine, the cut and the block phase — program state for this and neighbouring
// dates). So the read is handed this date's BASE state (everything but the capability's
// own contribution), and while any capability pass is in flight every program state read
// is a PARTIAL one: computed without a pass of its own, cached under its own key, never
// served to a finished read. That keeps the recursion to one level (a pass never starts a
// pass) and the base visible to the pass's own reads, without a finished read ever
// returning a half-built state. A partial state differs from the finished one only in what
// the capability decides: no `capability`, the lift-by-lift headline and adaptations, and
// a deload fatigue arm with no movement witnesses.
let capabilityPassDepth = 0;
let capabilityPassReads = 0;
/** Which program state a read gets now; a cache over one keys on it. */
export const stateFlavor = (): "full" | "partial" => {
  capabilityPassReads++;
  return capabilityPassDepth > 0 ? "partial" : "full";
};
// A read that asked for program state from inside a pass answered from the partial one, so
// the request memo keeps its answer apart from a finished reader's.
registerMemoGuard(() => ({ active: capabilityPassDepth > 0, reads: capabilityPassReads }));

/**
 * The brain-snapshot signal key a request shares one date's program state under
 * (`brainSignal(programStateSignalKey(d), () => getProgramState(d))`, coach.ts and
 * day-read.ts). The snapshot spans the whole request, and `brainSignal` values are not
 * keyed by anything but this string, so a state read while a capability pass is in flight
 * — the PARTIAL one, with no capability and no movement evidence for the deload's fatigue
 * arm — gets a key of its own and is never served to a finished reader later in the same
 * request. (No path from the pass to those sites is known — the read asks cut, recovery,
 * race and session reads, the ladder asks the progression engine, and neither imports
 * coach.ts's context or day-read.ts — but nothing pins that, and a request-wide memo is
 * the wrong place to depend on it.) The
 * `:partial` suffix stays under the `program_state` prefix, so `invalidateBrainSnapshot`
 * clears both.
 */
export function programStateSignalKey(date: string = localDateISO()): string {
  const base = date === localDateISO() ? "program_state" : `program_state:${date}`;
  return capabilityPassDepth > 0 ? `${base}:partial` : base;
}

/** Test seam: run `fn` as if a capability pass were in flight (every program state read inside is the partial one). */
export function withinCapabilityPassForTest<T>(fn: () => T): T {
  capabilityPassDepth++;
  try {
    return fn();
  } finally {
    capabilityPassDepth--;
  }
}

// What each FINISHED state's pass computed (`pass` on its slot) — its capability read and, when a holding
// movement asked for it, its plateau ladder — kept beside the state under the same key
// (and dropped with it). A bare `capabilityRead(d)` asked after program state is served
// the very read program state was finished with instead of computing it a second time
// (strength-capability.ts), and today's card reads the ladder's effort lever from here
// (today-set-quality.ts) rather than paying for a ladder of its own. Only an available
// read is kept: a failed one is asked again, as the read's own memo never remembers one.
function finishedPass(date: string): { read: StrengthCapabilityRead; ladder: UnitPlateauLadder | null } | null {
  if (capabilityPassDepth > 0) return null;
  try {
    // The slot itself, not the request memo's copy of its state: the pass lives beside it.
    return programStateSlot(date).pass;
  } catch {
    return null;
  }
}

/**
 * The capability read program state was finished with for `date`, or null (inside a pass,
 * or when the pass's read was unavailable). Reads program state (memoized) so the pass has
 * run; a copy every time.
 */
export function finishedCapabilityRead(date: string): StrengthCapabilityRead | null {
  const hit = finishedPass(date);
  return hit ? structuredClone(hit.read) : null;
}

/**
 * The plateau ladder program state's pass computed for `date` over that same read, or
 * null: inside a pass, a failed read or ladder, or no in-plan movement holding with nothing
 * to explain it (`needsLadder` — the only units the ladder gives a lever to). A copy.
 */
export function finishedPlateauLadder(date: string): UnitPlateauLadder | null {
  const hit = finishedPass(date);
  return hit?.ladder ? structuredClone(hit.ladder) : null;
}

export function getProgramState(date?: string, recovery?: any): ProgramState {
  // Request-memoized over the process memo below for the bare form (one Today open asks
  // for today's program state ~50 times, each a backstop query and a structuredClone).
  // A recovery view of somebody's own goes straight to the process memo, under its own key.
  if (recovery == null || !driftsUnlikeNow(recovery)) {
    const d = date || localDateISO();
    if (typeof d === "string")
      return requestMemo(
        `program_state:${stateFlavor()}:${d}`,
        () => getProgramStateCached(d, undefined),
        copyDeep
      );
  }
  return getProgramStateCached(date, recovery);
}

const driftsUnlikeNow = (recovery: any): boolean =>
  decisionGradeRecoveryDrifting(recovery) !== decisionGradeRecoveryDrifting(getRecoverySummary(14));

/** `ownDrift`: the answer of a recovery view that is not this morning's (see above). */
function programStateArgs(d: string, flavor: "full" | "partial", ownDrift: boolean | null = null): string {
  const wallDay = localDateISO();
  return `${flavor}|${d}|${wallDay === d ? "" : wallDay}${ownDrift === null ? "" : `|drifting:${ownDrift}`}`;
}

const programStateVersion = (): string => `${currentTrainingDataVersion()}|${trainingBackstopSignature()}`;

function rememberProgramState(slot: ProgramStateSlot): void {
  programStateCache.delete(slot.args);
  programStateCache.set(slot.args, slot);
  while (programStateCache.size > PROGRAM_STATE_SLOTS) {
    const oldest = programStateCache.keys().next().value;
    if (oldest === undefined) break;
    programStateCache.delete(oldest);
  }
}

function getProgramStateCached(date?: string, recovery?: any): ProgramState {
  return structuredClone(programStateSlot(date || localDateISO(), recovery).value);
}

function programStateSlot(d: string, recovery?: any): ProgramStateSlot {
  const flavor = stateFlavor();
  const ownDrift = recovery == null ? null : decisionGradeRecoveryDrifting(recovery);
  const args = programStateArgs(d, flavor, ownDrift);
  const held = programStateCache.get(args);
  let pass: ProgramStateSlot["pass"] = null;
  const kept = keptRead(held, args, programStateVersion, () => {
    const { value: parts, reads } = recordReads(() => computeProgramParts(d, recovery));
    const base = assembleProgramState(parts, null);
    if (flavor === "partial") return base;
    // The pass's own reads of this date are served the base.
    const version = offTheRecord(programStateVersion);
    rememberProgramState({ args: programStateArgs(d, "partial"), version, value: base, reads, pass: null });
    const computed = capabilityPass(d, base);
    if (ownDrift !== null) programStateCache.delete(programStateArgs(d, "partial")); // nobody else's base
    if (computed.read?.available)
      pass = { read: computed.read, ladder: computed.ladder?.available ? computed.ladder : null };
    return assembleProgramState(parts, computed.capability, computed.ladder);
  });
  const slot = held !== undefined && kept === held ? held : { ...kept, pass };
  rememberProgramState(slot);
  return slot;
}

// Does the plan carry any lift at all? With none, every unit he trains is his program
// (everyUnitOnPlan). A read that fails answers yes: off-plan units then decide nothing.
function planCarriesStrength(): boolean {
  try {
    return !!db
      .prepare(
        `SELECT 1 FROM plan_items WHERE exercise_id IS NOT NULL AND COALESCE(kind, 'strength') != 'cardio' LIMIT 1`
      )
      .get();
  } catch {
    return true;
  }
}

// Does any in-plan movement hold with nothing to explain it? Only such a unit asks the
// plateau ladder for its lever (unitCalls), so a program with none never pays for the read.
function needsLadder(cap: ProgramCapability): boolean {
  return cap.available === true && cap.units.some((u) => u.in_plan && u.verdict === "holding" && !unitExplained(u));
}

// The capability read for `d`, handed the base state, and — when a holding movement asks
// for it — the plateau ladder over that same read. Both run INSIDE the pass, so every
// program state they reach (the ladder asks the progression engine whether it is already
// moving a plan lift, and the engine reads program state) is the partial one: the ladder
// never starts a pass of its own, and the recursion stays one level deep. Any failure is an
// unavailable read, and a ladder that fails is null: everything they would have decided
// falls back toward silence.
function capabilityPass(
  d: string,
  base: ProgramState
): { capability: ProgramCapability; ladder: UnitPlateauLadder | null; read: StrengthCapabilityRead | null } {
  capabilityPassDepth++;
  try {
    const read = capabilityRead(d, { programState: structuredClone(base) });
    const summary = summarizeCapability(read);
    const cap = planCarriesStrength() ? summary : everyUnitOnPlan(summary);
    let ladder: UnitPlateauLadder | null = null;
    if (read.available && needsLadder(cap)) {
      try {
        ladder = unitPlateauLadder(d, { capability: read });
      } catch {
        ladder = null;
      }
    }
    return { capability: cap, ladder, read: read.available ? read : null };
  } catch {
    return { capability: { ...UNAVAILABLE_CAPABILITY, units: [], muscles: [] }, ladder: null, read: null };
  } finally {
    capabilityPassDepth--;
  }
}

// The headline when lifts are on record but none was trained inside the current window:
// there is no present trend to tally, and "everything's holding steady" would be a claim.
export const NOTHING_CURRENT_HEADLINE_VARIANTS = [
  "Nothing has been trained lately — the next sessions set where each lift stands now.",
  "No lift has been trained lately, so there is no current trend to read yet.",
  "The lifts read again from their next sessions — nothing recent to go on right now.",
  "Nothing current on the log — the read picks up as soon as training does.",
] as const;

// Everything a program state is computed from, measured once. `assembleProgramState`
// decides the rest — the deload, the headline, the adaptations — with or without the
// capability read.
interface ProgramParts {
  d: string;
  discipline: string;
  lifts: LiftState[];
  volume: MuscleVolumeState[];
  recoveryWeek: ActiveRecoveryWeek | null;
  completedRecoveryWeek: CompletedRecoveryWeekLedger | null;
  measure: MesoMeasure;
  endurance: EnduranceState | null;
  hybrid: HybridState | null;
  weekLayoutSuggestion: string | null;
}

/** What the run engine takes from the program state, and nothing about any lift. */
export interface RunWeekState {
  endurance: EnduranceState | null;
  recovery_week: ActiveRecoveryWeek | null;
}

/**
 * `getProgramState(date)`'s endurance read and recovery week on their own. The run engine
 * reads them as of the plan date and the closed week's anchor, for this week and the last
 * two; through the whole program state each of those dates graded every lift ever logged.
 */
export function runWeekState(date: string): RunWeekState {
  return requestMemo(
    `run_week_state:${date}`,
    () => ({
      endurance: enduranceConfiguredNow() ? enduranceState(date) : null,
      recovery_week: activeRecoveryWeek(date),
    }),
    copyDeep
  );
}

const enduranceConfiguredNow = (): boolean => getTrainingIntent().endurance_role !== "none";

/** The lift's trend as read, without its next step: a recovery week takes none. Words only. */
function liftInRecoveryWeek(lift: LiftState): LiftState {
  if (lift.suggested_action !== "overload" && lift.suggested_action !== "vary" && lift.suggested_action !== "technique") return lift;
  const trend = lift.why.split(" — ")[0].replace(/[.\s]+$/, "");
  return { ...lift, why: `${trend} — whatever comes next waits until the recovery week ends.` };
}

function computeProgramParts(d: string, recovery?: any): ProgramParts {
  const discipline = getPrimaryDiscipline();
  const enduranceConfigured = enduranceConfiguredNow();
  const recoveryWeek = activeRecoveryWeek(d);
  const lifts = recoveryWeek ? liftStates(d).map(liftInRecoveryWeek) : liftStates(d);
  const volume = muscleVolume(d);
  // The finished recovery week resets the loaded-weeks count: the legacy ledger's, or a
  // finished overlay week (recovery-cycles.ts) — the overlay is how every recovery week
  // lands now, and an over-performed lighter week must not let the old streak stand.
  const completedRecoveryWeek = recoveryWeek ? null : latestCompletedRecoveryWeek(d);
  const measure = mesocycleMeasure(d, recovery, recoveryWeek, completedRecoveryWeek);
  const endurance = enduranceConfigured ? enduranceState(d) : null;
  // The hybrid read takes the mesocycle only for its tonnage ACWR, which the capability
  // read never moves, so the base decision is the one it reads.
  const hybrid = hybridState(
    d,
    endurance,
    enduranceConfigured,
    mesocycleDecide(d, measure, recoveryWeek, completedRecoveryWeek, null)
  );
  return {
    d,
    discipline,
    lifts,
    volume,
    recoveryWeek,
    completedRecoveryWeek,
    measure,
    endurance,
    hybrid,
    weekLayoutSuggestion: weekLayoutSuggestionOn(d),
  };
}

// The headline's lift-by-lift tally and per-lift calls: what a program state says when no
// capability read is in hand (a failed read, or the partial state a pass itself reads).
// Only lifts in the rotation speak: a resting lift (off the plan, not trained lately) is
// neither a stall to rotate nor a slide to back off.
function liftByLiftCalls(lifts: LiftState[]): { lines: string[]; push: string[] } {
  const active = lifts.filter((l) => !l.resting);
  const lines: string[] = [];
  for (const l of active.filter((x) => x.status === "plateaued")) {
    lines.push(
      l.suggested_action === "vary"
        ? `Rotate a variation for ${l.exercise} — it's been flat${l.weeks_static ? ` ~${l.weeks_static} wk` : ""}.`
        : l.suggested_action === "deload"
          ? `Deload ${l.exercise}, then re-run — it's grinding without moving.`
          : `Unstick ${l.exercise}: tighten technique / add a rep before chasing load.`
    );
  }
  for (const l of active.filter((x) => x.status === "regressing" && !x.back_at_best)) lines.push(`Back off ${l.exercise} and let it rebuild.`);
  return { lines, push: active.filter((l) => l.status === "progressing").map((l) => l.exercise) };
}

/**
 * `adaptations_due` per MOVEMENT UNIT (capability-consumers.ts): one entry per in-plan unit
 * that needs a call, naming the unit and, as evidence, the lift on the plan. A climbing
 * unit offers its plan lift to the push list. A unit holding or easing through the cut, a
 * run build or a lighter week needs no call (holding strength in a deficit is the win;
 * legs easing under a run build is the interference effect), so it says nothing here — its
 * own line already says why. A slipping unit is always a call (back off). A HOLDING unit's
 * lever is the plateau ladder's (unit-plateau.ts), never a second opinion from the lift's
 * own stall tell, so the two can never disagree: a unit the ladder says `wait` for (too
 * young, a fresh prescription, the engine already moving it, pain, a variation waiting
 * for the next block…), or does not cover, or a ladder that could not be read, says
 * nothing here; otherwise the entry names the ladder's lever. A resting lift or an
 * off-plan unit never speaks.
 */
function unitCalls(
  cap: ProgramCapability,
  ladder: UnitPlateauLadder | null,
  backAtBest: ReadonlySet<string>
): { lines: string[]; push: string[] } {
  const rungs = new Map<string, UnitPlateauRung>();
  if (ladder?.available) for (const r of ladder.units) rungs.set(r.unit_key, r);
  const lines: string[] = [];
  const push: string[] = [];
  for (const unit of cap.units) {
    if (!unit.in_plan) continue;
    const evidence = unitEvidenceLift(unit);
    if (!evidence) continue;
    if (unit.verdict === "climbing") {
      push.push(evidence);
      continue;
    }
    if ((unit.verdict !== "holding" && unit.verdict !== "slipping") || unitExplained(unit)) continue;
    const phrase = unitPhrase(unit);
    if (unit.verdict === "slipping") {
      // Its lift matched its recent best last time: the card holds, so nothing says back off.
      if (backAtBest.has(evidence)) continue;
      lines.push(`Back off your ${phrase} work and let it rebuild (${evidence}).`);
      continue;
    }
    // Holding: the ladder's lever, or nothing.
    const line = ladderCallLine(rungs.get(unit.key) ?? null, phrase, evidence);
    if (line) lines.push(line);
  }
  return { lines, push };
}

/**
 * The `adaptations_due` entry for a holding movement, worded from the plateau ladder's
 * lever. Null for `none` / `wait` / no rung: the ladder has nothing to pull, so neither does
 * this list. The lift named is the ladder's own plan lift (the one it judged), else the
 * unit's evidence lift. Plain words, no numbers.
 */
export function ladderCallLine(rung: UnitPlateauRung | null, phrase: string, evidence: string): string | null {
  if (!rung) return null;
  const lift = rung.plan_lift?.exercise ?? evidence;
  switch (rung.lever) {
    case "rep_scheme":
      return `Move your ${phrase} work up a rep range at the same weight — ${lift} has held one weight and one rep count for weeks.`;
    case "set_quality":
      return `Take your ${phrase} sets a little closer to failure before adding anything — the sets on ${lift} have been ending with plenty left.`;
    case "volume":
      return `Add one set to your ${phrase} work — ${lift} has stalled while its muscle sits under its usual weekly work.`;
    case "variation":
      return `Rotate a variation for your ${phrase} work — ${rung.candidate?.exercise ?? "a close variation"} in for ${lift}, which has stalled through the other levers.`;
    default:
      return null;
  }
}

// The headline from the capability read: its overall line, then the in-plan units by
// verdict ("On the plan: two climbing, one holding" in digits, as the tally always was).
function capabilityHeadline(
  cap: ProgramCapability,
  hybridPart: string | null,
  deloadDue: boolean,
  lifts: LiftState[],
  d: string
): string {
  const counts = inPlanUnitCounts(cap);
  const unitParts: string[] = [];
  if (counts.climbing) unitParts.push(`${counts.climbing} movement${counts.climbing === 1 ? "" : "s"} climbing`);
  if (counts.holding) unitParts.push(`${counts.holding} holding`);
  if (counts.slipping) unitParts.push(`${counts.slipping} slipping`);
  const overall = cap.overall && cap.overall.verdict !== "not_enough" ? cap.overall.line : null;
  const segments: string[] = [];
  if (unitParts.length) segments.push(`On the plan: ${unitParts.join(", ")}`);
  if (hybridPart) segments.push(segments.length ? hybridPart : hybridPart.charAt(0).toUpperCase() + hybridPart.slice(1));
  let tally = segments.join("; ");
  if (deloadDue) tally = tally ? `${tally}; a deload's about due` : "A deload's about due";
  const sentence = tally ? `${tally}.` : "";
  if (overall || unitParts.length) return [overall, sentence].filter(Boolean).join(" ");
  if (sentence) return sentence;
  return lifts.length
    ? pickDayVariant(NOTHING_CURRENT_HEADLINE_VARIANTS, d, "program-nothing-current")
    : "Not enough logged yet to read your program — keep training and it'll come into focus.";
}

function assembleProgramState(
  parts: ProgramParts,
  capability: ProgramCapability | null,
  ladder: UnitPlateauLadder | null = null
): ProgramState {
  const { d, discipline, lifts, volume, recoveryWeek, completedRecoveryWeek, endurance, hybrid } = parts;
  const cap = capabilityUsable(capability) ? capability : null;
  // The fatigue arm's movement evidence. A FINISHED state whose capability read failed
  // (`capability` present, unavailable) answers by the lift rule — a thrown read never
  // switches protection off. Only the partial state a pass reads (`capability` null) has
  // none: it is never served to a finished reader.
  const fatigueEvidence: FatigueEvidence = cap ? { units: cap } : capability ? { lifts } : null;
  const meso = mesocycleDecide(d, parts.measure, recoveryWeek, completedRecoveryWeek, fatigueEvidence);

  // The "what to evolve next" list — plain language, deduped, most actionable first.
  const adaptations: string[] = [];
  if (recoveryWeek)
    adaptations.push("Continue the reduced recovery-week sessions; resume progression after the week has absorbed.");
  // Per movement unit when the capability read is in hand; lift by lift otherwise.
  const calls = cap ? unitCalls(cap, ladder, new Set(lifts.filter((l) => l.back_at_best).map((l) => l.exercise))) : liftByLiftCalls(lifts);
  adaptations.push(...calls.lines);
  if (meso.phase === "deload-due") adaptations.push(meso.note);
  if (
    endurance &&
    endurance.suggested_action &&
    endurance.suggested_action !== "hold" &&
    (!recoveryWeek || endurance.suggested_action === "ease")
  )
    adaptations.push(endurance.why);
  if (hybrid?.next_strength?.advice === "swap-or-upper" || hybrid?.next_strength?.advice === "hold-load") {
    adaptations.push(hybrid.next_strength.why);
  }
  // Ahead of the per-lift push list below on purpose: when both lanes have ramped in
  // the same week, "which lane yields" is the shape of the week, and the individual
  // load steps are decided inside that shape.
  if (hybrid?.combined_load) adaptations.push(hybrid.combined_load.why);
  if (parts.weekLayoutSuggestion) adaptations.push(parts.weekLayoutSuggestion);
  if (hybrid?.fuel?.risk === "high") adaptations.push(hybrid.fuel.why);
  if (calls.push.length && !recoveryWeek) adaptations.push(`Push the next load step on ${calls.push.slice(0, 3).join(", ")}.`);

  // Headline — one calm sentence, no score.
  const hybridPart =
    hybrid?.status === "shift-legs"
      ? "legs absorbing endurance"
      : hybrid?.status === "fuel-protect"
        ? "fuel/recovery is the limiter"
        : null;
  const headline = recoveryWeek
    ? "Recovery week is active — keep the training rhythm and let the reduced dose absorb."
    : cap
      ? capabilityHeadline(cap, hybridPart, meso.phase === "deload-due", lifts, d)
      : liftByLiftHeadline(lifts, hybridPart, meso.phase === "deload-due", d);

  return {
    generated_for: d,
    discipline,
    lifts,
    volume,
    mesocycle: meso,
    recovery_week: recoveryWeek,
    endurance,
    hybrid,
    headline,
    adaptations_due: adaptations,
    ...(capability ? { capability } : {}),
  };
}

function liftByLiftHeadline(lifts: LiftState[], hybridPart: string | null, deloadDue: boolean, d: string): string {
  const active = lifts.filter((l) => !l.resting);
  const progressing = active.filter((l) => l.status === "progressing").length;
  const plateaued = active.filter((l) => l.status === "plateaued").length;
  const regressing = active.filter((l) => l.status === "regressing").length;
  const parts: string[] = [];
  if (progressing) parts.push(`${progressing} lift${progressing === 1 ? "" : "s"} climbing`);
  if (plateaued) parts.push(`${plateaued} stalled`);
  if (regressing) parts.push(`${regressing} slipping`);
  if (hybridPart) parts.push(hybridPart);
  return parts.length
    ? `${parts.join(", ")}${deloadDue ? "; a deload's about due" : ""}.`
    : active.some((l) => liftTrainedRecently(l, d) || l.status !== "new")
      ? "Everything's holding steady — room for a deliberate push."
      : lifts.length
        ? pickDayVariant(NOTHING_CURRENT_HEADLINE_VARIANTS, d, "program-nothing-current")
        : "Not enough logged yet to read your program — keep training and it'll come into focus.";
}

// The other week-shape question, beside "which lane yields": do the two lanes' big
// days sit on top of each other? At most ONE line, only when the week genuinely
// collides, and it moves nothing — the athlete owns the shape of their week.
// Template space only, and only for an athlete with NO lifting week: with a stated
// week the honest read is on the calendar, and the weekday map lives in
// plan-selection, which this module cannot import (plan-selection → progression →
// here). The coach context, the Plan strip and the race build all carry the
// calendar read for that athlete; this line stays quiet rather than say a ring
// sentence beside a calendar one.
function weekLayoutSuggestionOn(d: string): string | null {
  const weekLayout = (() => {
    try {
      const lifting = strengthScheduleRead(d);
      if (lifting.days.length) return null;
      // Runs are never plan items (migration 110), so the read needs the week's runs
      // handed in. The engine's own week cannot be asked from here — weeklyRunPlan reads
      // getProgramState, which is this function — so the athlete's STATED run days stand
      // in for it, as weekday slots (Mon = 1): the days the engine lays its long and
      // quality runs on. With no run days stated there is nothing to collide with.
      const stated = (getEnduranceSchedule(d)?.days ?? []).filter((day) => day.kind === "long" || day.kind === "quality");
      return weekLayoutRead(d, {
        strengthDows: lifting.days.map((day) => day.dow),
        liftDaysSource: lifting.source,
        enduranceDows: statedRunDows(d),
        runPlan: stated.length
          ? ({
              available: true,
              week_start: d,
              runs: stated.map((day) => ({ day_number: dowToDayNumber(day.dow), kind_label: day.kind, label: day.kind })),
              rationale: [],
              quality_focus: null,
              mix_summary: "",
              why: "",
            } as any)
          : null,
      });
    } catch {
      return null;
    }
  })();
  return weekLayout && !weekLayout.clean && weekLayout.suggestion ? weekLayout.suggestion : null;
}
