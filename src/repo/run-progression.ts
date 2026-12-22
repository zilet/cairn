// ============================================================================
// run-progression.ts — the deterministic RUNNING program engine.
//
// The endurance analogue of progression.ts. It reads the athlete's goal phase,
// their actual logged mileage + trajectory (enduranceState), last week's run
// compliance, recovery, the active periodization block and their real HR-zone
// bpm bands, and emits a PERIODIZED weekly run mix — N easy Z2 runs + 1 long +
// 1 rotated quality session (tempo / threshold / VO2 intervals / hills) — each
// as a RunPrescription (a weekday slot, never a plan day — runs are not plan items),
// with concrete distances/durations, a bpm-bearing zone, and (for interval sessions)
// a populated interval structure. Computed live on every read.
//
// This is the deterministic FLOOR the agentic evolveProgram loop REFINES — never
// reinvents — exactly as program-state.ts floors the strength evolution prompt.
//
// Constitution: everything is PLAIN words + recognized reference reads. Zones are
// concrete prescriptions ("6 × 800m @ Z5 (165–175 bpm)"), never a 0-100 grade.
// Every read is null-safe and quiet by default — {available:false} / null when
// there's nothing to say (no age + no HR → no zones; no running → no plan). The
// plan is a SUGGESTION applied only through the usual propose→apply path, never
// auto-applied; this module computes, it never writes plan rows.
// ============================================================================
import { chosenRunCut, raceShortName, raceWaiting } from "./chosen-run-volume.js";
import { brainSignal } from "../brain/snapshot.js";
import { db } from "../db.js";
import { getRecoverySummary } from "./coach.js";
import { enduranceHoldRecovers, isEnduranceHoldDirective, listActiveDirectives } from "./directives-read.js";
import {
  activitySportWhere,
  configuredEnduranceSportKeys,
  enduranceSportPatterns,
  RUN_SPORT_PATTERNS,
} from "./endurance-sports.js";
import type { RunPrescription } from "./plan.js";
import { getActiveBlock, type ProgramBlock } from "./program-blocks.js";
import {
  ENDURANCE_CHRONIC_FLOOR_KM,
  type EnduranceState,
  type ProgramState,
  type RunWeekState,
  runWeekState,
  strengthBlockPeaking,
  weeklyKm as recordedWeeklyKm,
} from "./program-state.js";
import { crossTrainingDays } from "./cross-training-day.js";
import { legLoadGroupsPhrase, NO_LEG_LOAD, type StrengthLegLoad, strengthLegLoad } from "./hybrid-load.js";
import { optionalRunDows,
  getEnduranceGoal,
  getEnduranceSchedule,
  getStandingEnduranceSchedule,
  getProfile,
  dowToDayNumber,
  formatEnduranceScheduleDays,
  mondayFirst,
  type EnduranceSchedule,
  type EnduranceScheduleQuality,
  type StatedQualityType,
  racePhaseForWeeks,
} from "./profile.js";
import {
  POST_RACE_EASY_CAP_KM,
  raceEffortBefore,
  raceRecoverySpan,
  raceRecoveryWindow,
  raceRunDates,
} from "./race-recovery.js";
import { applyPersonalResponseModifier, personalResponseModifierFor } from "./reaction-model.js";
import {
  acwrCeilingKm,
  capacityResumeKm,
  returnLongKm,
  returnToCapacity,
  capWeekToPeakKm,
  DOWN_WEEK_FRACTION,
  easyRunCapKm,
  HOLD_WEEK_LONG_OF_LONGEST,
  resetLongKm,
  isRampDownWeekOn,
  LONG_RUN_BASE_SHARE,
  loweredLongRunCeilingKm,
  longStepCeilingKm,
  loweredPeakWeekCapKm,
  raceRamp,
  raceRampFitFor,
  rampBuildStep,
  rampLongStep,
  type RampLevers,
  recoveryEasyCapKm,
  loneEasyRunCapKm,
  LONG_RUN_WEEK_SHARE_CAP,
  longRunShareCap,
  peakWeeklyKm,
  RESET_TAKEN_FRACTION,
  type RunWeekShape,
  SHORT_QUALITY_KM,
  SUSTAINABLE_LONG_STEP_FACTOR,
  SUSTAINABLE_WEEKLY_BUILD_FACTOR,
  type RaceRamp,
  type RaceRampFit,
} from "./run-ramp.js";
import {
  buildInputsForRace,
  buildOpening,
  heldRunLevelKm,
  maintenanceHoldOn,
  heldLongRunCapKm,
  heldResumeKm,
  openingDateWords,
  runningSupportsTheRest,
} from "./run-hold.js";
import { pickDayVariant } from "./brain/day-read-rules.js";
import { harmEvidenceOnDay, withMorningReadiness } from "./brain/read-adherence.js";
import { pushStanceHarmFree, pushStanceInForce } from "./push-stance-open.js";
import { losingFasterThanLeanSafe } from "./cut-quality.js";
import { runWithBrainSnapshot } from "../brain/snapshot.js";
import { raceLadderPeak, weekAheadProjection } from "./race-ladder-hook.js";
import type { WeekAheadProjection } from "./week-ahead-projection.js";
// A function-only cycle (the agenda reads this module's weeklyRunPlan at call time):
// the morning read asks the agenda's own observation read whether the week's quality
// is already in, so the two can never disagree about it.
import { longestQualityRunKm, qualityRunLoggedBefore } from "./flexible-training-agenda.js";
import {
  applyRunDayIntensity,
  HRV_DIP_MIN_RELATIVE_DROP,
  recoveryDipRead,
  type RunDayIntensity,
  type RunDayLock,
  runDayIntensity,
} from "./run-day-intensity.js";
import {
  classifyRunEffort,
  easyCeilingFromZ2Top,
  getHrModel,
  type HrModel,
  hrZoneLabel,
  type HrZoneKey,
  isEasyHr,
} from "./hr-model.js";
import { isStatedEasyRpe } from "./stated-effort.js";
import { getRunCompliance, optionalRunsWords, type RunCompliance } from "./sessions.js";
import { owedRuns } from "./owed-runs.js";
import { isReadDayReadiness, sensorIsCurrent } from "./sensor-freshness.js";
import { addDaysISO, daysBetweenISO, localDateISO } from "./shared.js";
import { heavyLowerWeekdaySlots } from "./plan-selection.js";
import { getTrainingIntent, isStrengthLedIntent, type ResolvedTrainingIntent } from "./training-intent.js";
import type { CoachPersonalModifier } from "../brain/coach-context-contract.js";
import { round1 } from "../lib/numbers.js";
import { distanceWords } from "./display-words.js";
import { STAGE_WORD, stageKeyOfRacePhase } from "./stage-words.js";
import { withoutShadowActivities } from "./activity-shadow.js";
import {
  buildOpenCapacity,
  capacitySetAsideLine,
  closedWeekOrdinaryRunHarm,
  closedWeekRunHarm,
  demonstratedLongKm,
  demonstratedRunCapacity,
  preRaceRunCapacity,
  stretchRunDays,
  type DemonstratedRunCapacity,
  usualEasyRunKm,
} from "./run-capacity.js";
import { isoDaysAgo, mondayOf } from "../lib/dates.js";
import { copyDeep, memoKey, requestMemo } from "./request-memo.js";
import { athleteUnits } from "./settings.js";

// The run kilometres logged on one date (the race day's, for the restart above).
function runKmOn(dateISO: string): number {
  try {
    const sport = activitySportWhere("activities", RUN_SPORT_PATTERNS);
    const rows = db
      .prepare(
        `SELECT date, type, source, external_id, duration_min, distance_km FROM activities
          WHERE date = ? AND distance_km > 0 AND (${sport.sql})`
      )
      .all(dateISO, ...sport.params) as any[];
    // A hand log shadowing the watch's row of the same run never counts twice.
    const km = withoutShadowActivities(rows).reduce((sum, row) => sum + (Number(row.distance_km) || 0), 0);
    return Number.isFinite(km) && km > 0 ? km : 0;
  } catch {
    return 0;
  }
}

// The week's day numbers (Mon = 1) that already carry a logged run, `weekStart` through
// `through`, earliest first — the runs a one-week move counts toward the week.
function loggedRunDayNumbers(weekStart: string, through: string): number[] {
  try {
    const sport = activitySportWhere("activities", RUN_SPORT_PATTERNS);
    const rows = db
      .prepare(
        `SELECT date, type, source, external_id, duration_min, distance_km FROM activities
          WHERE date >= ? AND date <= ? AND (distance_km > 0 OR duration_min > 0) AND (${sport.sql})`
      )
      .all(weekStart, through, ...sport.params) as any[];
    const days = withoutShadowActivities(rows)
      .map((row) => (daysBetweenISO(String(row.date).slice(0, 10), weekStart) ?? -1) + 1)
      .filter((n) => n >= 1 && n <= 7);
    return [...new Set(days)].sort((a, b) => a - b);
  } catch {
    return [];
  }
}

function shiftDaysISO(dateISO: string, n: number): string {
  return isoDaysAgo(dateISO, -n);
}
// Cyclic neighbours of a day_number. day_number is a Mon–Sun TEMPLATE that repeats, so
// day 7 and day 1 are neighbours in the athlete's actual life — the same ring
// week-layout.ts judges adjacency on.
function nextDayNumber(n: number): number {
  return n === 7 ? 1 : n + 1;
}
function prevDayNumber(n: number): number {
  return n === 1 ? 7 : n - 1;
}
function cap1(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}
function recentRunDose(dateISO: string): { average_km: number | null; longest_km: number | null } {
  const since = isoDaysAgo(dateISO, 27);
  const sport = activitySportWhere("a", RUN_SPORT_PATTERNS);
  try {
    // Averaged in JS so a hand log shadowing the watch's row of the same run is one
    // run, not two (withoutShadowActivities).
    const kms = withoutShadowActivities(
      db
        .prepare(
          `SELECT a.date, a.type, a.source, a.external_id, a.duration_min, a.distance_km
             FROM activities a
            WHERE a.date >= ? AND a.date <= ?
              AND (${sport.sql})`
        )
        .all(since, dateISO, ...sport.params) as any[]
    )
      .map((r) => Number(r.distance_km))
      .filter((km) => Number.isFinite(km) && km > 0);
    const average = kms.length ? kms.reduce((sum, km) => sum + km, 0) / kms.length : Number.NaN;
    const longest = kms.length ? Math.max(...kms) : Number.NaN;
    return {
      average_km: Number.isFinite(average) && average > 0 ? average : null,
      longest_km: Number.isFinite(longest) && longest > 0 ? longest : null,
    };
  } catch {
    return { average_km: null, longest_km: null };
  }
}
// Was the longest run in the 28 days ending `anchorISO` — the same window the anchored
// longest reads — taken WELL? `harmEvidenceOnDay` is the one answer to that question
// (a poor rating, a run past the build's own ceiling, a bad next morning); a day it
// clears is capacity the athlete has demonstrated, not a one-off to step back under.
// No run on record, or an unreadable table, is not a vouch.
function longestRunTakenWell(anchorISO: string): boolean {
  try {
    const sport = activitySportWhere("activities", RUN_SPORT_PATTERNS);
    const row = db
      .prepare(
        `SELECT date FROM activities
          WHERE date >= ? AND date <= ? AND distance_km > 0 AND (${sport.sql})
          ORDER BY distance_km DESC, date DESC LIMIT 1`
      )
      .get(isoDaysAgo(anchorISO, 27), anchorISO, ...sport.params) as { date?: string } | undefined;
    return row?.date ? harmEvidenceOnDay(String(row.date)) == null : false;
  } catch {
    return false;
  }
}
// The longest MID-WEEK run of the 28 days ending `anchorISO` (the same anchored window
// as the longest above): the longest run that was not its own Mon–Sun week's long
// run. It is what the legs have already carried on a day that is not the long run, so
// it is what a lone easy run on a three-run week may step one step past
// (`easyRunCapKm`). Null with no such run on record — the cap is then the recovery
// band, exactly as before.
function demonstratedMidweekRunKm(anchorISO: string): number | null {
  try {
    const sport = activitySportWhere("activities", RUN_SPORT_PATTERNS);
    // A shadow of the week's long run would otherwise read as a second, "mid-week"
    // run of the same length (withoutShadowActivities).
    const rows = withoutShadowActivities(
      db
        .prepare(
          `SELECT date, type, source, external_id, duration_min, distance_km FROM activities
            WHERE date >= ? AND date <= ? AND (${sport.sql})`
        )
        .all(isoDaysAgo(anchorISO, 27), anchorISO, ...sport.params) as any[]
    )
      .map((r) => ({ date: String(r.date), km: Number(r.distance_km) }))
      .filter((r) => Number.isFinite(r.km) && r.km > 0)
      .sort((a, b) => b.km - a.km);
    const longOfWeek = new Set<string>();
    let best = 0;
    for (const r of rows) {
      const week = mondayOf(String(r.date));
      // Rows arrive longest first, so the first row of each week is that week's long run.
      if (!longOfWeek.has(week)) {
        longOfWeek.add(week);
        continue;
      }
      best = Math.max(best, Number(r.km) || 0);
    }
    return best > 0 ? round1(best) : null;
  } catch {
    return null;
  }
}
// A deterministic week ordinal (no app_state side-effects on a read): epoch weeks
// since the Unix Monday. Used for the ~every-4th down week + quality rotation, so a
// context build never mutates state or rotates differently on each call.
function weekOrdinal(mondayISO: string): number {
  return Math.floor(Date.parse(mondayISO + "T00:00:00Z") / (7 * 864e5));
}

// Under a one-week move (`neverQuality`) a day the athlete named quality is never taken
// for the long run: with no other day to hold it the week has no long run (null).
function longSlotFromSchedule(schedule: EnduranceSchedule): number;
function longSlotFromSchedule(schedule: EnduranceSchedule, neverQuality: true): number | null;
function longSlotFromSchedule(schedule: EnduranceSchedule, neverQuality = false): number | null {
  const slots = schedule.days
    .map((d) => ({ day: dowToDayNumber(d.dow), kind: d.kind }))
    .filter((s) => !neverQuality || s.kind !== "quality");
  if (neverQuality && !slots.length) return null;
  const named = slots.find((s) => s.kind === "long");
  if (named) return named.day;
  const weekend = slots.find((s) => s.day === 6) ?? slots.find((s) => s.day === 7);
  if (weekend) return weekend.day;
  return slots[slots.length - 1]?.day ?? 6;
}

function qualitySlotFromSchedule(schedule: EnduranceSchedule, longSlot: number): number | null {
  const slots = schedule.days.map((d) => ({ day: dowToDayNumber(d.dow), kind: d.kind }));
  const named = slots.find((s) => s.kind === "quality" && s.day !== longSlot);
  if (named) return named.day;
  const any = slots.find((s) => s.kind === "any" && s.day !== longSlot);
  return any?.day ?? null;
}

function easySlotsFromSchedule(schedule: EnduranceSchedule, used: Set<number>, easyCount: number): number[] {
  const remaining = schedule.days
    .map((d) => ({ day: dowToDayNumber(d.dow), kind: d.kind }))
    .filter((s) => !used.has(s.day))
    .sort((a, b) => {
      const rank = (k: string) => (k === "easy" ? 0 : k === "any" ? 1 : 2);
      return rank(a.kind) - rank(b.kind) || a.day - b.day;
    });
  return remaining.slice(0, Math.max(0, easyCount)).map((s) => s.day);
}

// ---------------------------------------------------------------------------
// (1) runZones — HR-zone bpm bands grounded in the athlete's real physiology.
//     "Optimize for pulse" with honest numbers, never an invented score.
// ---------------------------------------------------------------------------
export type ZoneKey = "Z1" | "Z2" | "Z3" | "Z4" | "Z5";

export interface RunZone {
  zone: ZoneKey;
  label: string; // Recovery | Easy | Tempo | Threshold | VO2max
  low_bpm: number;
  high_bpm: number;
  feel: string; // plain-words effort cue
}

export interface RunZones {
  available: boolean;
  max_hr: number | null;
  rest_hr: number | null;
  method:
    | "personal-model" // this athlete's own threshold (hr-model.ts) — the resolved answer
    | "explicit" // a max-HR the athlete set
    | "age" // Tanaka 208 − 0.7·age
    | "garmin-observed" // highest HR Garmin has recorded
    | "garmin-zones" // Garmin's own zone boundaries (low_hr per zone)
    | null;
  reserve: boolean; // true = Karvonen (%HRR, resting HR known); false = %HRmax
  zones: RunZone[];
  note: string;
}

// Standard 5-zone fractional bands. Applied to HRmax, or to heart-rate RESERVE
// (Karvonen) when a resting HR is known — the more personal read.
const ZONE_BANDS: { zone: ZoneKey; label: string; lo: number; hi: number; feel: string }[] = [
  { zone: "Z1", label: "Recovery", lo: 0.5, hi: 0.6, feel: "very easy — fully conversational, almost a shuffle" },
  { zone: "Z2", label: "Easy", lo: 0.6, hi: 0.7, feel: "easy aerobic — relaxed, can hold a full conversation" },
  { zone: "Z3", label: "Tempo", lo: 0.7, hi: 0.8, feel: "comfortably hard — short sentences only" },
  { zone: "Z4", label: "Threshold", lo: 0.8, hi: 0.9, feel: "hard — just a few words at a time" },
  { zone: "Z5", label: "VO2max", lo: 0.9, hi: 1.0, feel: "very hard — near all-out, no talking" },
];

const NO_ZONES: RunZones = {
  available: false,
  max_hr: null,
  rest_hr: null,
  method: null,
  reserve: false,
  zones: [],
  note: "Add your age (or sync a watch with heart-rate) and Cairn can ground your run zones in real bpm bands.",
};

function latestGarminMaxHr(): number | null {
  try {
    const a = db.prepare(`SELECT MAX(max_hr) AS m FROM garmin_activities WHERE max_hr IS NOT NULL`).get() as any;
    const d = db.prepare(`SELECT MAX(max_hr) AS m FROM garmin_daily_metrics WHERE max_hr IS NOT NULL`).get() as any;
    const vals = [Number(a?.m), Number(d?.m)].filter((v) => Number.isFinite(v) && v >= 120 && v <= 230);
    return vals.length ? Math.max(...vals) : null;
  } catch {
    return null;
  }
}

// Newest Garmin rest HR that may still speak for `asOf`. The dangerous shape
// this used to be — "give me the most recent row" with no lower bound — is
// exactly the one sensor-freshness.ts names: a watch that goes quiet would
// keep personalising every easy-run band off a month-old night. Stale rest HR
// behaves as ABSENT (call sensorIsCurrent; never re-derive an age window).
//
// Absence is neutral and matches hr-model.ts: we do not Karvonen
// (`useReserve` stays false) and the formula bands from max HR remain. We do
// not hold the last Karvonen bands, because that would keep a non-current
// pulse as today's reserve. The zone `note` already says whether resting HR
// was used; when it wasn't, the bands are %HRmax.
function latestGarminRestHr(asOf = localDateISO()): number | null {
  try {
    const r = db
      .prepare(
        `SELECT date, resting_hr FROM garmin_daily_metrics WHERE resting_hr IS NOT NULL ORDER BY date DESC LIMIT 1`
      )
      .get() as any;
    if (!sensorIsCurrent("resting_hr", r?.date, asOf)) return null;
    const n = Number(r?.resting_hr);
    return Number.isFinite(n) && n >= 25 && n <= 90 ? Math.round(n) : null;
  } catch {
    return null;
  }
}

// Garmin's own zone boundaries from the most recent activity that carries them.
// hr_zones_json = [{zone, secs, low_hr}] — each zone's low_hr is its lower bound.
function garminZoneBoundaries(): { zone: ZoneKey; low_bpm: number; high_bpm: number }[] | null {
  try {
    const rows = db
      .prepare(`SELECT hr_zones_json FROM garmin_activities WHERE hr_zones_json IS NOT NULL ORDER BY date DESC LIMIT 8`)
      .all() as any[];
    for (const r of rows) {
      let zones: any = null;
      try {
        zones = r.hr_zones_json ? JSON.parse(r.hr_zones_json) : null;
      } catch {
        zones = null;
      }
      if (!Array.isArray(zones)) continue;
      const lows: { z: number; low: number }[] = [];
      for (const z of zones) {
        const zn = Number(z?.zone);
        const low = Number(z?.low_hr ?? z?.lowHr ?? z?.low);
        if (Number.isFinite(zn) && zn >= 1 && zn <= 5 && Number.isFinite(low) && low > 60 && low < 230) {
          lows.push({ z: zn, low: Math.round(low) });
        }
      }
      if (lows.length < 3) continue;
      lows.sort((a, b) => a.z - b.z);
      const out: { zone: ZoneKey; low_bpm: number; high_bpm: number }[] = [];
      for (let i = 0; i < lows.length; i++) {
        const next = lows[i + 1]?.low;
        const high = next != null ? next - 1 : lows[i].low + 15;
        out.push({ zone: `Z${lows[i].z}` as ZoneKey, low_bpm: lows[i].low, high_bpm: high });
      }
      return out;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * ONE resolved zone view, so no consumer can be handed two answers to the same
 * question.
 *
 * Everything above this line is a POPULATION formula wearing a personal label:
 * Tanaka off an age, Karvonen off a resting HR, fractions of a max nobody
 * measured. hr-model.ts is the athlete's OWN threshold, read off what they have
 * actually run. Both used to arrive in the same prompt side by side — `run_zones`
 * saying easy is one band and `hr_model` saying it is another — and a coach given
 * two bpm for "easy" has no way to pick.
 *
 * So the personal model speaks whenever it can speak at all, exactly as zoneTag
 * already decided for the prescription tags, and the formula survives only as the
 * fallback that keeps a new runner's zones from going quiet.
 *
 * The BOUNDARIES between zones all come from the model. The outer floor and
 * ceiling stay observations — the resting heart rate and the top of the observed
 * distribution — rather than an extrapolation of the model's own bands, because a
 * zone edge nobody has ever been near is a made-up number.
 */
export function resolveRunZones(zones: RunZones, model: HrModel | null | undefined): RunZones {
  if (!model?.zones || model.confidence === "insufficient") return zones;
  const m = model.zones;
  const formulaBand = (key: ZoneKey) => zones.zones.find((b) => b.zone === key) ?? null;
  const floor = Math.min(model.resting ?? formulaBand("Z1")?.low_bpm ?? m.z1_top - 25, m.z1_top);
  const ceiling = Math.max(m.z4_top + 1, model.observed_max ?? formulaBand("Z5")?.high_bpm ?? m.z4_top + 15);
  const edges: Record<ZoneKey, [number, number]> = {
    Z1: [Math.max(1, floor), m.z1_top],
    Z2: [m.z1_top + 1, m.z2_top],
    Z3: [m.z2_top + 1, m.z3_top],
    Z4: [m.z3_top + 1, m.z4_top],
    Z5: [m.z4_top + 1, ceiling],
  };
  const resolvedBands = ZONE_BANDS.map((b) => ({
    zone: b.zone,
    label: b.label,
    low_bpm: edges[b.zone][0],
    high_bpm: edges[b.zone][1],
    feel: b.feel,
  }));
  // A degenerate model (e.g. thresholds that don't actually order z1 < z2 < z3 < z4)
  // can turn the edges above into an inverted or overlapping band — a Z3 that reads
  // LOWER than Z2, or a band whose high sits under its own low. That is never a
  // heart-rate zone anyone should train against, so the whole personal read is
  // discarded in favor of the formula zones rather than handing back nonsense.
  const monotonic = resolvedBands.every((band, i) => {
    if (band.high_bpm < band.low_bpm) return false;
    if (i === 0) return true;
    return band.low_bpm > resolvedBands[i - 1].high_bpm;
  });
  if (!monotonic) return zones;
  const basis =
    model.lthr_basis === "field_test"
      ? "anchored by a steady test effort you actually ran"
      : model.lthr_basis === "sustained_effort"
        ? "read off your steadiest sustained running"
        : "read off the heart rates your own running has shown";
  return {
    available: true,
    max_hr: model.observed_max ?? zones.max_hr,
    rest_hr: model.resting,
    method: "personal-model",
    // Not Karvonen: these bands are shares of a threshold, not of a reserve.
    reserve: false,
    zones: resolvedBands,
    note: `Zones built from your own threshold${model.lthr != null ? ` (${model.lthr} bpm)` : ""}, ${basis}.`,
  };
}

/**
 * The athlete's zone bands. The formula below is the FALLBACK; the returned view
 * is always run through resolveRunZones, so the personal HR model is what every
 * caller sees the moment it has enough running to speak.
 *
 * `model` is read here rather than passed by every call site — a route and an MCP
 * tool ask this question with nothing in hand. A caller that already holds the
 * model (weeklyRunPlan, which resolves it once for a whole week) passes it in so
 * nothing derives twice; pass `null` to read the raw formula.
 */
export function runZones(opts?: {
  profile?: any;
  recovery?: any;
  maxHr?: number | null;
  restHr?: number | null;
  model?: HrModel | null;
}): RunZones {
  const model =
    opts && "model" in opts
      ? opts.model
      : (() => {
          try {
            return getHrModel();
          } catch {
            return null;
          }
        })();
  const resolve = (view: RunZones): RunZones => resolveRunZones(view, model);
  const profile = opts?.profile ?? getProfile();
  // Resting HR (for Karvonen) — explicit, else recovery aggregate, else latest Garmin night.
  //
  // The recovery aggregate is read HERE when the caller hands none, exactly like the model
  // above (2026-10-06). It used to be skipped, so a caller with nothing in hand (the day
  // detail, GET /run-zones, MCP get_run_zones) drew plain max-HR bands while the run
  // engine — which passes the same morning summary weeklyRunPlan reads — drew Karvonen
  // bands off the athlete's resting HR: one "Z2" printed as 129–141 bpm in the session
  // text and 107–125 in the structured band beside it. One resting HR, one set of bands.
  const recovery =
    opts && "recovery" in opts
      ? opts.recovery
      : (() => {
          try {
            return withMorningReadiness(getRecoverySummary(14), localDateISO());
          } catch {
            return null;
          }
        })();
  // The aggregate speaks only while its newest resting-HR reading is current — the same
  // sensor-age law the Garmin fallback below keeps (sensor-freshness.ts): a 14-day mean
  // whose last night is ten days old is a stale reading wearing an average's name, and
  // it must not draw Karvonen bands any more than the stale night itself may. A recovery
  // snapshot with no per-field quality (a hand-built one) is taken as given.
  const aggregateQuality = recovery?.quality?.resting_hr;
  const aggregateCurrent =
    aggregateQuality == null || sensorIsCurrent("resting_hr", aggregateQuality.latest_date ?? null, localDateISO());
  const restHr =
    (Number.isFinite(Number(opts?.restHr)) ? Number(opts?.restHr) : null) ??
    (Number.isFinite(Number(profile?.resting_hr)) ? Number(profile?.resting_hr) : null) ??
    (aggregateCurrent && Number.isFinite(Number(recovery?.recovery?.avg_resting_hr))
      ? Math.round(Number(recovery.recovery.avg_resting_hr))
      : null) ??
    latestGarminRestHr();

  // Max HR: explicit (a set value) → Tanaka from age → Garmin observed → Garmin's
  // own zone boundaries (used directly when there's no age to model from).
  const explicitMax =
    (Number.isFinite(Number(opts?.maxHr)) ? Number(opts?.maxHr) : null) ??
    (Number.isFinite(Number(profile?.max_hr)) ? Number(profile?.max_hr) : null);
  const age = Number(profile?.age);
  let maxHr: number | null = null;
  let method: RunZones["method"] = null;
  if (explicitMax != null && explicitMax >= 120 && explicitMax <= 230) {
    maxHr = Math.round(explicitMax);
    method = "explicit";
  } else if (Number.isFinite(age) && age > 0 && age < 110) {
    maxHr = Math.round(208 - 0.7 * age);
    method = "age";
  } else {
    const observed = latestGarminMaxHr();
    if (observed != null) {
      maxHr = observed;
      method = "garmin-observed";
    }
  }

  // No modellable max HR → fall to Garmin's own zone boundaries if present.
  if (maxHr == null) {
    const gz = garminZoneBoundaries();
    if (gz) {
      return resolve({
        available: true,
        max_hr: gz[gz.length - 1]?.high_bpm ?? null,
        rest_hr: restHr,
        method: "garmin-zones",
        reserve: false,
        zones: gz.map((z) => {
          const band = ZONE_BANDS.find((b) => b.zone === z.zone);
          return {
            zone: z.zone,
            label: band?.label ?? z.zone,
            low_bpm: z.low_bpm,
            high_bpm: z.high_bpm,
            feel: band?.feel ?? "",
          };
        }),
        note: "Run zones read straight from your watch's recorded HR zones.",
      });
    }
    return resolve(NO_ZONES);
  }

  const useReserve = restHr != null && restHr < maxHr - 30; // Karvonen only with a credible resting HR
  const bpm = (frac: number): number =>
    useReserve ? Math.round(restHr! + frac * (maxHr! - restHr!)) : Math.round(frac * maxHr!);
  const zones: RunZone[] = ZONE_BANDS.map((b) => ({
    zone: b.zone,
    label: b.label,
    low_bpm: bpm(b.lo),
    high_bpm: bpm(b.hi),
    feel: b.feel,
  }));
  const note =
    method === "explicit"
      ? `Zones from your max HR (${maxHr})${useReserve ? ` and resting HR (${restHr}), Karvonen` : ""}.`
      : method === "age"
        ? `Zones estimated from your age (max HR ≈ ${maxHr})${useReserve ? `, personalised with resting HR ${restHr}` : ""}.`
        : `Zones from your watch's highest recorded HR (${maxHr})${useReserve ? `, resting HR ${restHr}` : ""}.`;

  return resolve({
    available: true,
    max_hr: maxHr,
    rest_hr: useReserve ? restHr : null,
    method,
    reserve: useReserve,
    zones,
    note,
  });
}

// A "Z2 (135–145 bpm)" tag for a prescription's target_zone, falling back to the
// bare zone key when no bands are available. This is what carries the bpm into the
// applied plan + every prompt/PWA render.
//
// The PERSONAL model (hr-model.ts) speaks first whenever it has enough observed
// data to speak at all: a band built from this athlete's own threshold estimate is
// the honest one, and the age-modelled ZONE_BANDS below are a population formula
// wearing a personal label. runZones stays the fallback (and the only source when
// the athlete has no HR history yet), so nothing goes quiet while the model fills in.
//
// The model is READ AND PASSED IN, never fetched here: a plan built for another
// date must carry that date's bands, and the caller resolves it once for the whole
// week rather than re-deriving it up to three times (five queries a derive) per plan.
function zoneTag(zoneKey: ZoneKey, zones: RunZones, model: HrModel | null): string {
  if (model?.zones && model.confidence !== "insufficient") {
    return hrZoneLabel(zoneKey.toLowerCase() as HrZoneKey, model);
  }
  if (!zones.available) return zoneKey;
  const z = zones.zones.find((x) => x.zone === zoneKey);
  return z ? `${zoneKey} (${z.low_bpm}–${z.high_bpm} bpm)` : zoneKey;
}

// ---------------------------------------------------------------------------
// (2) weeklyRunPlan — the keystone periodized weekly run mix.
// ---------------------------------------------------------------------------
export interface IntervalRep {
  reps: number;
  on: string; // e.g. "800m" / "3 min" / "45s uphill"
  off: string; // recovery, e.g. "90s jog" / "jog down"
  zone: ZoneKey;
}

// A RunPrescription extended with interval STRUCTURE. Computed live every read — runs
// are never stored on the plan — and rendered by the Endurance tab and the agenda.
export interface RunPlanPrescription extends RunPrescription {
  kind_label: "easy" | "long" | "quality"; // internal mix bucket (plain, never a score)
  interval?: IntervalRep[] | null;
  /**
   * Present (true) only on race day: the week's long slot IS the race — its weekday,
   * its distance, the event's name. Additive; omitted on every ordinary run.
   */
  race?: true;
  /**
   * "short" on a trimmed week's quality session (a reset, a spike brake, a recovery
   * dip): the week keeps a SHORT stimulus on the quality day, and that morning decides
   * whether it runs (run-day-intensity.ts). Omitted on every ordinary run.
   */
  dose?: "short";
  /** Set only on the run the morning moved: the kind the WEEK put on this day. */
  planned_kind_label?: "easy" | "long" | "quality";
  /**
   * Present only on a quality run that is the athlete's STATED session
   * (`endurance_schedule.quality`): warm-up / work / cool-down km, the stated work, and
   * — when this week holds the work below it — the sentence that says why. Additive.
   */
  stated_quality?: StatedQualityRx;
  /** A run day they called optional: never owed, never missed. */
  optional?: true;
}

export interface WeeklyRunPlan {
  available: boolean;
  week_start: string;
  runs: RunPlanPrescription[];
  rationale: string[]; // the per-decision plain-words "why this week looks like this"
  /** Every per-decision line, when `rationale` says a chosen small week briefly. For prompts. */
  rationale_facts?: string[];
  quality_focus: string | null; // e.g. "Threshold intervals" (null on an all-easy/taper week)
  mix_summary: string; // e.g. "3 easy + 1 long + 1 threshold"
  why: string; // one calm headline sentence
  /** `why` with the week's distance in miles — the twin an imperial athlete reads (settings.run_units). */
  why_mi?: string;
  // Where this week sits against a dated race — the machine register beside the
  // rationale's plain words. Additive and null whenever there is no race to arrive
  // at (a standing goal, no distance, or a short race where mileage is not the
  // limiter).
  //
  // `week_km` is this week's ask, and it always comes from the REACHABLE
  // trajectory. `constrained_peak_km` is where the fastest safe build from today's
  // running actually lands by race week; `ideal_peak_km` is what the distance
  // usually leans on. The status compares the two and nothing else — it is a fit,
  // not a grade, and "beyond_horizon" describes a calendar, never an athlete.
  //
  // `capacity` is the ordinary run week the peak was read in when the athlete's run
  // count is fixed (a supporting role, a stated calendar, a set session count) — the
  // race ladder projects its weeks in the same runs, so the two cannot disagree about
  // what a week holds. Null when the run count grows with the volume.
  goal_feasibility?: {
    status: RaceRampFit;
    week_km: number;
    constrained_peak_km: number;
    ideal_peak_km: number;
    capacity?: (RunWeekShape & { demonstrated_midweek_km: number | null }) | null;
  } | null;
  // TODAY's quality or long run, re-decided from this morning's own signals
  // (runDayIntensity). Present only when the plan is read for today and today holds a
  // quality or long run; the run in `runs` already carries the answer, this is the why.
  // Additive — null on every other read.
  today_adjustment?: RunDayIntensity | null;
  // The week's structure a morning never re-decides (race day, taper, recovery week,
  // health hold) and whether the week is trimmed — handed to the agenda so a run it
  // moves onto today is decided under the same locks. `dip`: the week's trim is the
  // answer to a recovery dip (the morning must not brake on it again). Machine register.
  adapt?: { locks: RunDayLock[]; trimmed: boolean; dip?: boolean; today: boolean };
  // The week AS PLANNED, present only when this morning moved today's run. Readers that
  // sum or shape the week read it through weekAsPlanned(), never `runs`.
  planned_runs?: RunPlanPrescription[];
}

/**
 * The week's runs as the WEEK planned them — before this morning re-decided today's run.
 * Every reader that sums or shapes the week (race-build volume and long run, run
 * compliance's prescription, the long-run ramp, the week layout) reads this, so a
 * shortened long run or a rest morning never moves the week's own numbers.
 */
export function weekAsPlanned(
  plan: Pick<WeeklyRunPlan, "runs" | "planned_runs"> | null | undefined
): RunPlanPrescription[] {
  if (!plan) return [];
  return Array.isArray(plan.planned_runs) ? plan.planned_runs : Array.isArray(plan.runs) ? plan.runs : [];
}

const NO_RUN_PLAN = (week_start: string): WeeklyRunPlan => ({
  available: false,
  week_start,
  runs: [],
  rationale: [],
  quality_focus: null,
  mix_summary: "",
  why: "No running in the picture yet — set a running goal or log a few runs and Cairn will shape a week.",
  goal_feasibility: null,
});

// Where the athlete's OWN trajectory lands against what the race distance usually
// leans on. Deliberately a fit statement and two real options — never a demand,
// never "behind schedule", never a number to fail against. The plan follows the
// athlete's demonstrated pace; the only thing these sentences add is knowing what
// that pace supports, so the athlete can decide which of the two they want.
//
// A variant SET rather than one literal, and rendered from the live numbers: a
// stable situation fires this same branch every week, and one sentence printed
// verbatim for a month reads as a broken app rather than a coach.
//
// Both figures are weekly distances in the athlete's own units ("28 km", "17 mi").
export const TIMELINE_FIT_VARIANTS: ReadonlyArray<(supported: string, wanted: string) => string> = [
  (supported, wanted) =>
    `Where this is heading: about ${supported} a week by race day, where that finish time usually leans on weeks nearer ${wanted}. Nothing to fix — you can run the day off this build, or give the time more room. Your call.`,
  (supported, wanted) =>
    `Running the way you're running now, race day arrives on roughly ${supported} a week; a time like that usually goes with weeks near ${wanted}. Both are good options — take the day as it comes, or move the target.`,
  (supported, wanted) =>
    `This trajectory supports something near ${supported} a week come race day, and that time tends to want weeks around ${wanted}. Worth knowing rather than chasing — keep going as you are, or pick a softer number to aim at.`,
  (supported, wanted) =>
    `By race day this build lands near ${supported} a week, against the ${wanted} a week or so that time usually asks for. Two honest paths: run the race off what you've built, or reset the goal to match it.`,
];

/** From the marathon up, a build reaching under this share of what the distance leans on is not a matter of taste. */
const SHORT_RUNWAY_SHARE = 0.75;
const SHORT_RUNWAY_FROM_KM = 40;

// A marathon the weeks left cannot reach: running it off the build is not one of two good
// options, and saying so is what a coach is for. Still theirs to decide.
export const TIMELINE_SHORT_RUNWAY_VARIANTS: ReadonlyArray<
  (supported: string, wanted: string, race: string) => string
> = [
  (supported, wanted, race) =>
    `The weeks left take this build to about ${supported} a week, and ${race} usually leans on weeks near ${wanted}. That is a long way to ask of legs on this little running; a later date, or a shorter race on this date, would suit them better.`,
  (supported, wanted, race) =>
    `By race day this lands near ${supported} a week, well short of the ${wanted} or so ${race} usually takes. A later date or a shorter race would be kinder to the legs. If you run it, walk breaks from the start make it a gentler day.`,
  (supported, wanted, race) =>
    `There isn't room before race day to build past about ${supported} a week, where ${race} tends to want about ${wanted}. More time or a shorter distance is the sounder choice here.`,
];

// The same read when the gap is small enough that it may simply close. Lighter
// still: there is nothing to decide yet, and saying so is the whole point.
export const TIMELINE_CLOSE_VARIANTS: ReadonlyArray<(supported: string, wanted: string) => string> = [
  (supported, wanted) =>
    `This is tracking close to what that time usually leans on — about ${supported} a week by race day against weeks of roughly ${wanted}. Close enough that the next few weeks will tell you more than any decision today would.`,
  (supported, wanted) =>
    `You're near the mileage that time tends to want: this build heads toward about ${supported} a week, and that time usually goes with weeks near ${wanted}. Small enough gap to leave open.`,
  (supported, wanted) =>
    `Race day is shaping up around ${supported} a week, a touch under the ${wanted} a week that time usually asks. Worth knowing; nothing to change today.`,
  (supported, wanted) =>
    `Not far off — this trajectory lands near ${supported} a week where that time usually wants about ${wanted} a week. Let the coming weeks answer it.`,
];

// The RATE story, which the two sets above cannot tell.
//
// TIMELINE_FIT/CLOSE_VARIANTS compare DESTINATIONS: where the reachable build
// lands by race day against the volume that distance leans on. `feasible` and
// `needed_build_factor` answer a different question — how fast the weeks would
// have to climb to arrive on the ideal curve at all — and the two come apart
// exactly where it matters. Two athletes can face the same volume gap and be in
// completely different situations: one is nine months out and needs a step barely
// past the sustainable one, the other is six weeks out and would have to add a
// third of their week every week. The destination sentence reads identically for
// both; only this one separates them.
//
// So it speaks only when the RATE is the thing that is off, and only in two
// bands — a little past what a body absorbs, or well past it. No numbers: a
// weekly build factor is exactly the kind of figure the athlete is never handed,
// and the honest content is "quicker than a body reliably absorbs", not 1.31.
export const RAMP_RATE_NEAR_VARIANTS: readonly [string, ...string[]] = [
  "Arriving on the usual curve by race day would mean adding a little more mileage each week than a body reliably absorbs, so the week builds at the pace that actually sticks.",
  "Hitting that curve on time would ask for slightly quicker weekly growth than legs adapt to, and the steady step is the one that gets you to the start line whole.",
  "The build would have to run a touch hotter each week than is worth risking — this week takes the step that holds up instead.",
];

export const RAMP_RATE_STEEP_VARIANTS: readonly [string, ...string[]] = [
  "Arriving on the usual curve by race day would take far quicker weekly growth than a body absorbs, so the plan builds at a pace that keeps you running rather than chasing the calendar.",
  "There are fewer weeks left than that kind of build usually takes, so the week steps at the rate legs actually adapt to and the day comes as it comes.",
  "Getting to that mileage in the weeks left would mean climbing much faster than tissue rebuilds, so this week takes the honest step and leaves the rush alone.",
];

// How far past the sustainable weekly step the ideal curve would have to run
// before the rate is worth a sentence of its own. Inside this margin the required
// step IS effectively the sustainable one, and the destination sentence has
// already said everything there is to say.
const RAMP_RATE_SPEAK_MARGIN = 1.03;
// And how far past it before "a little quicker" stops being an honest description.
const RAMP_RATE_STEEP_MARGIN = 1.15;

// A dated race with a time target, next to an explicit choice to keep running in
// a supporting role. Both are the athlete's own settings; the plan follows the
// role they set and says plainly that it did. No nudge to change either one —
// the athlete chose the lighter running, and that choice is respected, not argued
// with.
export const RACE_VS_SUPPORTING_VARIANTS = [
  // "behind" is deliberately absent from this whole vocabulary: in a page about a
  // race it reads as "behind schedule" however it was meant.
  "You've set running to support your other priorities, and there's a race time on the calendar — this week follows the supporting role, so the run count stays where you put it.",
  "Running sits under your other priorities by your own choice, race time or not; the plan keeps that setting and shapes the week inside it.",
  "The race time is on the calendar and running is still in a supporting role — this week honours the role, and the number of runs is unchanged.",
  "Two things you've told Cairn: a time to chase, and running kept light. The week follows the lighter setting and leaves the run days where they are.",
] as const;

// ---- the other direction of the hybrid read ---------------------------------
// Endurance load has always reached strength decisions in real time (hybrid-load's
// muscleResidual / acuteGate feed progression's autoregulation brake). The reverse
// was a calendar lookup: the run builder read the plan's fixed leg-day WEEKDAY slots
// and never asked what the legs were actually carrying — so a long-run step-up and a
// race-ramp pull could both land on top of a leg day that had already happened.
//
// These sentences say the deferral out loud. Variant SETS, like every athlete-facing
// string here: a stable situation fires the same branch every Monday, and one literal
// printed for a month reads as a broken app rather than a coach.
export const LEG_LOAD_LONG_DEFER_VARIANTS: ReadonlyArray<(what: string) => string> = [
  (what) =>
    `Holding the long run at the distance it's already at — ${what} are still carrying your recent lifting, and the extra distance lands better once that's cleared.`,
  (what) =>
    `${cap1(what)} haven't let go of the lifting yet, so the long run keeps its current distance this week rather than stepping up.`,
  (what) =>
    `The long run stays where it is: the last lower-body session is still in ${what}, and a longer day stacked on top of it costs more than it gives.`,
  (what) =>
    `Leaving the long run as it is this week — ${what} are still working through the weights, and they'll take a step up better once they have.`,
];

export const LEG_LOAD_PULL_DEFER_VARIANTS: ReadonlyArray<(what: string) => string> = [
  (what) =>
    `Keeping the weekly step at the usual size rather than stretching it for the race — ${what} are still carrying your recent lifting, and absorbing that is what makes the next step count.`,
  (what) =>
    `The race would take a slightly bigger week, but the last lower-body session is still sitting in ${what} — this week takes the ordinary step and adds nothing on top.`,
  (what) =>
    `Not reaching for extra mileage this week: ${what} haven't cleared the weights yet, and a bigger step off tired legs is the one that gets paid for later.`,
  (what) =>
    `Ordinary step this week instead of the race-sized one — ${what} are still working through your lifting, and the build keeps better when it waits for them.`,
];

// The same deferral, when the LIFTING block is the reason. A strength block at its
// heaviest or in its peak week is already the week's big ask; a mileage step on top
// is two peaks in one week.
export const STRENGTH_PEAK_PULL_DEFER_VARIANTS: ReadonlyArray<(phase: string) => string> = [
  (phase) =>
    `Your lifting block is in its ${phase} weeks, so the mileage takes its ordinary step rather than a race-sized one — two big asks in one week is one too many.`,
  (phase) =>
    `The race would take a bigger week, but the strength block is at its ${phase} right now — the running holds its usual step and lets the lifting have the week.`,
  (phase) =>
    `Keeping the weekly running step ordinary while the lifting block works through its ${phase} — the race build picks the extra back up once that's behind you.`,
  (phase) =>
    `Strength is at its ${phase} this block, so the run build doesn't stretch this week; it steps as usual and waits for a quieter one.`,
];

// When the week's step is trimmed to what the last month of running supports (see
// acwrCeilingKm). Plain words, no ratio: the athlete is never handed the number.
export const RUN_ACWR_CEILING_VARIANTS: readonly [string, ...string[]] = [
  "Keeping this week's step inside what the last month of running supports — a bigger jump off a lighter stretch is the kind that gets paid for later.",
  "The step this week is sized to the last few weeks as a whole, not just the last one, so the build keeps climbing without a jump the legs haven't earned.",
  "A little less than the full step this week: the month behind it had a lighter stretch in it, and the build holds up better when the weeks climb evenly.",
];

// The week follows the race build's own rung (raceRamp): a smaller step than the usual 10%,
// or none at all when the running already is what the build asks for. The first opens on the
// words WEEK_TOTAL_LINES drops when the runs, not the total, size the week.
export const RUN_RACE_RUNG_VARIANTS: readonly [string, ...string[]] = [
  "Building toward the race in even steps — this week adds only what the climb to the peak still needs.",
  "Building toward the race: a smaller step than usual, because the weeks left need no more than that.",
  "Building toward the race at the pace the calendar allows, so the biggest week lands before the taper and not sooner.",
];
export const RUN_RACE_HOLD_VARIANTS: readonly ((week: string) => string)[] = [
  (week) => `Building toward the race from here means holding near ${week}: you already run what this build asks for.`,
  (week) => `Building toward the race needs no more volume than you have, so the week stays near ${week}.`,
  (week) => `Building toward the race on the running you already do: about ${week}, held rather than raised.`,
];

// Easy runs sized from the athlete's usual run.
export const EASY_RUN_USUAL_VARIANTS: readonly [string, ...string[]] = [
  "Each easy run is sized to the distance you usually run, however many of them the week holds.",
  "A shorter list of runs doesn't make the runs shorter: each one stays near your usual distance.",
  "The easy runs sit near the distance you ordinarily cover, so a week of one or two keeps them whole.",
];
export const EASY_RUN_USUAL_EASED_VARIANTS: readonly [string, ...string[]] = [
  "The easy runs sit a little under your usual distance this week, and come back to it as the running settles.",
  "A touch shorter than your usual easy run for now; the distance returns as the weeks behind it fill in.",
  "Easy runs start under your usual distance this week and lengthen again from there.",
];
// The athlete said how long an easy run should be (endurance_schedule.easy_km).
export const EASY_RUN_STATED_VARIANTS: readonly [string, ...string[]] = [
  "The easy runs are set to the distance you asked for.",
  "Easy runs follow the length you named.",
  "Your easy runs are as long as you said you want them.",
];
export const EASY_RUN_STATED_HELD_VARIANTS: readonly [string, ...string[]] = [
  "The easy runs are on their way to the distance you asked for, one step from what the last weeks carried.",
  "Not quite the easy distance you named yet: this week holds as much of it as the recent running supports.",
  "The easy distance you asked for is where these runs are heading; this week takes the part of it your running is ready for.",
];
// Lines about the weekly total that say nothing true once the easy runs are sized from
// the usual run: the week no longer steps off a total, and a thin week is a choice.
const WEEK_TOTAL_LINES = /^(?:No mileage logged yet|Building toward the race|Building conservatively|Building gently|Base is still thin)/;
/** Back from a gap too long to compare weeks: a usual run comes back at this share. */
const EASY_RUN_REENTRY_SHARE = 0.7;

const ORDINARY_BUILD_LINE = "Building conservatively — about a 10% step on last week.";

// Running held between builds (run-hold.ts): what the week is for, and what opens the next build.
const RUN_HOLD_VARIANTS: readonly ((week: string, lifting: boolean) => string)[] = [
  (week, lifting) =>
    `Holding about ${week} a week${lifting ? " while the lifting leads" : ""}: enough to keep the running you have.`,
  (week, lifting) =>
    `About ${week} this week, with nothing added${lifting ? ", so the lifting can lead" : ""}; that keeps the running you have.`,
  (week, lifting) =>
    `The running stays near ${week} a week${lifting ? " while the lifting leads" : ""}, with no climb and nothing to make up.`,
];
const RUN_HOLD_AFTER_RACE_VARIANTS: readonly ((week: string, race: string) => string)[] = [
  (week, race) => `After ${race}, the week settles near ${week}: enough to keep most of what that build gave you.`,
  (week, race) => `${race} is done, so the running comes down to about ${week} a week and stays there for now.`,
];
const RUN_HOLD_BEFORE_BUILD_VARIANTS: readonly ((week: string, race: string, day: string) => string)[] = [
  (week, race, day) => `The build for ${race} opens the week of ${day}. Until then about ${week} a week keeps the base.`,
  (week, race, day) => `About ${week} a week holds the base until the build for ${race} opens, the week of ${day}.`,
];
const RUN_HOLD_EARLY_OPENING_LINE = "It opens sooner than usual, so the climb from here has room.";

const RUN_CHOSEN_CUT_VARIANTS: readonly string[] = [
  "Fewer runs, by your choice: the week holds the days you picked, with nothing to climb back to.",
  "You chose fewer runs, so this week keeps to those days and adds nothing.",
  "The smaller run week is yours by choice; it holds as it is.",
];

/** Is a day of other endurance part of this person's ordinary week? */
function hasRecurringCrossTraining(asOf: string): boolean {
  try {
    return crossTrainingDays(asOf).length > 0;
  } catch {
    return false;
  }
}

// The same, when a race they cut in front of is still waiting for its build.
const RUN_RACE_WAITS_VARIANTS: readonly ((race: string, month: string) => string)[] = [
  (race, month) => `Fewer runs, as you chose; ${race} in ${month} is still far off.`,
  (race, month) => `The smaller week is your choice, and ${race} in ${month} is a long way off yet.`,
  (race, month) => `Your days hold as you set them; ${race} is not until ${month}, with plenty of time.`,
];

const CHOSEN_WHY_RECOVERY_WEEK: readonly [string, ...string[]] = [
  "It is a recovery week, so they stay short and easy.",
  "A recovery week is on: keep them short and relaxed.",
];
const CHOSEN_WHY_RECOVERY_DOWN: readonly [string, ...string[]] = [
  "Recovery reads down, so keep them gentle.",
  "Your recovery is low just now; take them easy.",
];
const CHOSEN_WHY_SPIKE: readonly [string, ...string[]] = [
  "Your running jumped lately, so nothing is added.",
  "Mileage rose quickly, so this week adds none.",
];
const CHOSEN_WHY_HELD: readonly [string, ...string[]] = [
  "They sit a little under your usual distance for now.",
  "Each is a touch shorter than usual while the running settles.",
];
const CHOSEN_WHY_STATED: readonly [string, ...string[]] = [
  "Each is the length you asked for.",
  "They run to the distance you set.",
];
const CHOSEN_WHY_USUAL: readonly [string, ...string[]] = [
  "Each one is your usual distance.",
  "Fewer days does not mean shorter runs: each stays as you usually run it.",
];
const OPTIONAL_RUN_NOTES: readonly [string, ...string[]] = [
  "Optional: take it if you feel like it.",
  "Yours to take or leave.",
  "Optional, so skipping it costs nothing.",
];

// The week after a reset taken as a lighter week steps off the level it paused.
export const RESET_RESUME_LINE =
  "Picking the build back up from where it paused — last week's reset was recovery, not lost ground.";

// The week after ANY lighter week resumes toward the best week already run well
// (capacityResumeKm, run-ramp.ts). Plain words; the number is the athlete's own week.
// The days after a dated race (race-recovery.ts). Rotated per week / run date.
export const POST_RACE_WINDOW_VARIANTS: readonly string[] = [
  "The days right after the race are easy and short — no quality session or long run until the legs have settled.",
  "Recovering from the race: every run in the next few days stays easy and short, and the hard sessions wait.",
  "Easy, short running while the race settles — the quality and long runs come back once the recovery days are done.",
];
export const POST_RACE_EASY_RUN_NOTES: ReadonlyArray<(zone: string) => string> = [
  (zone) => `Easy and short at ${zone} — the race is still settling, so keep it relaxed.`,
  (zone) => `A short, easy shake-out at ${zone} while you recover from the race.`,
  (zone) => `Recovery running at ${zone}: short, conversational, nothing more.`,
];
export const POST_RACE_RESTART_VARIANTS: ReadonlyArray<(race: string) => string> = [
  (race) =>
    `After ${race}, the week picks up from the running you'd already built — the race itself doesn't set the volume.`,
  (race) =>
    `${race} is done; this week restarts from your recent training weeks rather than the race's distance, held there for now.`,
  (race) =>
    `Back from ${race}: the volume restarts where your training had it, a steady week before the build moves again.`,
];
export const RUN_CAPACITY_RESUME_VARIANTS: ReadonlyArray<(week: string) => string> = [
  (week) =>
    `Picking the build up from the ~${week} week you've already run well — a lighter week since doesn't take that ground away.`,
  (week) =>
    `You've already carried ~${week} in a week without it costing you, so the build resumes from there rather than climbing back from the lighter week.`,
  (week) =>
    `The lighter week was a pause, not lost ground: the build steps back toward the ~${week} you've already run well.`,
];

// Reflecting the athlete's OWN stated run days back at them — never "anchored"/
// "engine" language, which reads as Cairn narrating its own machinery rather than
// noticing a fact the athlete already told it.
export const RUN_SCHEDULE_STATED_VARIANTS: ReadonlyArray<(days: string) => string> = [
  (days) => `Kept the runs on the days you named — ${days}.`,
  (days) => `The runs stay on your usual days: ${days}.`,
  (days) => `Placed the runs on the days you run — ${days}.`,
  (days) => `Your run days are set — ${days} — so the week follows them.`,
];

// A ONE-WEEK move the athlete made: this week's runs on the days they moved them to,
// and the plain promise that next week is the usual week again.
// With no standing days to go back to (`usual` null), next week is the coach's spacing again.
export const RUN_WEEK_MOVED_VARIANTS: ReadonlyArray<(moved: string, usual: string | null) => string> = [
  (moved, usual) =>
    `This week's runs follow the days you moved them to — ${moved}. ${
      usual ? `Next week goes back to your usual days: ${usual}.` : "Next week the coach spaces the runs again."
    }`,
  (moved, usual) =>
    `For this week only, the runs sit where you put them: ${moved}. ${
      usual ? `Next week returns to ${usual}.` : "Next week they go back to the coach's spacing."
    }`,
  (moved, usual) =>
    `You moved this week's runs, so the week follows them — ${moved}. ${
      usual ? `Your usual days (${usual}) come back next week.` : "Next week the coach places them again."
    }`,
];

// Placement, when the fatigue read (not the calendar) is what moved a day.
export const LEG_LOAD_PLACEMENT_VARIANTS: ReadonlyArray<(what: string) => string> = [
  (what) => `Pushed the hard running later into the week — ${what} open it still carrying the weights.`,
  (what) => `The week starts with lifting still in ${what}, so the demanding runs sit further down it.`,
  (what) => `Moved the harder running days back a little: ${what} haven't cleared the last lower-body session.`,
  (what) => `The quality running lands later this week, since ${what} begin it still loaded from the weights.`,
];

// Quality-session candidates per periodization phase (rotated deterministically by
// week ordinal so it cycles without app_state side-effects on a read).
const QUALITY_BY_PHASE: Record<string, ("tempo" | "threshold" | "vo2" | "hills")[]> = {
  // Threshold belongs in the base phase too. Leaving it out meant an athlete with a
  // long runway rotated tempo and hills for months and never touched the one
  // stimulus that moves a half-marathon time most — and then met threshold work for
  // the first time in the build, which is exactly when a new hard stimulus is least
  // welcome.
  base: ["tempo", "hills", "threshold"],
  build: ["threshold", "vo2", "tempo"],
  sharpen: ["vo2", "threshold"],
  taper: ["vo2"],
  standing: ["tempo", "threshold", "hills"],
};

function qualitySpec(
  type: "tempo" | "threshold" | "vo2" | "hills",
  phase: string,
  zones: RunZones,
  workKm: number,
  hrModel: HrModel | null
): {
  label: string;
  zoneKey: ZoneKey;
  interval: IntervalRep[] | null;
  distance: number | null;
  duration: number | null;
  note: string;
} {
  switch (type) {
    case "tempo":
      // Continuous comfortably-hard effort — no rep structure, a sustained block.
      return {
        label: "Tempo run",
        zoneKey: "Z3",
        interval: null,
        distance: round1(Math.max(4, workKm)),
        duration: null,
        note: `Continuous tempo at ${zoneTag("Z3", zones, hrModel)} after an easy warm-up.`,
      };
    case "threshold": {
      const reps = phase === "sharpen" ? 4 : 5;
      return {
        label: "Threshold intervals",
        zoneKey: "Z4",
        interval: [{ reps, on: "1km", off: "60s jog", zone: "Z4" }],
        distance: round1(Math.max(5, workKm)),
        duration: null,
        note: `${reps} × 1km at ${zoneTag("Z4", zones, hrModel)}, 60s easy jog between, with warm-up + cool-down.`,
      };
    }
    case "vo2": {
      const reps = phase === "taper" ? 4 : phase === "sharpen" ? 5 : 6;
      return {
        label: "VO2 intervals",
        zoneKey: "Z5",
        interval: [{ reps, on: "800m", off: "90s jog", zone: "Z5" }],
        distance: round1(Math.max(5, workKm)),
        duration: null,
        note: `${reps} × 800m hard at ${zoneTag("Z5", zones, hrModel)}, 90s jog recovery, bookended by easy running.`,
      };
    }
    default: {
      // hills
      const reps = phase === "base" ? 8 : 10;
      return {
        label: "Hill repeats",
        zoneKey: "Z4",
        interval: [{ reps, on: "45s uphill", off: "jog down", zone: "Z4" }],
        distance: round1(Math.max(4, workKm)),
        duration: null,
        note: `${reps} × 45s uphill at ${zoneTag("Z4", zones, hrModel)} effort, jog down to recover — strength + economy.`,
      };
    }
  }
}

// The SHORT version of the week's quality session, for a trimmed week (a reset, a
// spike brake, a recovery dip). The week steps back in VOLUME; the stimulus stays, at
// roughly half the work and a fixed small distance, so it sits inside the lighter week
// rather than on top of it. Whether it runs at all is that morning's call
// (runDayIntensity) — green keeps it, anything less makes the day easy.
function shortQualitySpec(
  type: "tempo" | "threshold" | "vo2" | "hills",
  zones: RunZones,
  hrModel: HrModel | null
): ReturnType<typeof qualitySpec> {
  switch (type) {
    case "tempo":
      return {
        label: "Short tempo",
        zoneKey: "Z3",
        interval: null,
        distance: SHORT_QUALITY_KM,
        duration: null,
        note: `A short tempo block — about 10 minutes at ${zoneTag("Z3", zones, hrModel)} inside an easy run.`,
      };
    case "threshold":
      return {
        label: "Short threshold",
        zoneKey: "Z4",
        interval: [{ reps: 3, on: "1km", off: "60s jog", zone: "Z4" }],
        distance: SHORT_QUALITY_KM,
        duration: null,
        note: `3 × 1km at ${zoneTag("Z4", zones, hrModel)}, 60s easy jog between — a short set inside a lighter week.`,
      };
    case "vo2":
      return {
        label: "Short intervals",
        zoneKey: "Z5",
        interval: [{ reps: 4, on: "400m", off: "90s jog", zone: "Z5" }],
        distance: SHORT_QUALITY_KM,
        duration: null,
        note: `4 × 400m brisk at ${zoneTag("Z5", zones, hrModel)}, 90s jog recovery — a short set inside a lighter week.`,
      };
    default:
      return {
        label: "Short hills",
        zoneKey: "Z4",
        interval: [{ reps: 6, on: "30s uphill", off: "jog down", zone: "Z4" }],
        distance: SHORT_QUALITY_KM,
        duration: null,
        note: `6 × 30s uphill at ${zoneTag("Z4", zones, hrModel)} effort, jog down — a short set inside a lighter week.`,
      };
  }
}

// Said when a trimmed week keeps its quality day. A variant set, rotated per week.
export const SHORT_QUALITY_KEPT_VARIANTS: ReadonlyArray<(session: string) => string> = [
  (session) =>
    `A lighter week trims the volume, not the edge — a short ${session} set stays on the quality day, and that morning decides it.`,
  (session) =>
    `The week steps back in distance, so the ${session} session shrinks to a short set rather than disappearing — it runs if the morning reads well.`,
  (session) =>
    `Less running this week, but a short ${session} stimulus stays on the quality day when the morning is green; otherwise that day goes easy.`,
];

// ---- the STATED quality session (endurance_schedule.quality) ----
// The athlete said what their quality day is ("hard threshold 5k, a few km around it").
// The engine runs THAT type instead of its phase rotation and sizes it as warm-up + the
// stated work + cool-down, with the total as the run's distance. Everything protective
// still decides WHETHER quality runs (weeklyRunPlanRead's includeQuality); this only
// decides what the session is and how much of the stated work this week can carry.
//
// Threshold structure. "Hard threshold 5k" reads, the way most coaches use it, as ~5 km
// OF threshold work — not a 5 km race. Up to 6 km that is run CONTINUOUS at threshold
// (a 20–30 minute effort is the classic threshold run, and it is what the athlete asked
// for); the note offers the cruise-interval split (N × 1 km, 60 s jog) as the fallback
// when the pace slips. Past 6 km of work the session becomes cruise intervals of 2 km
// with 90 s jogs — continuous threshold that long stops being threshold.
export type StatedQualityHeldReason = "short" | "taper" | "first" | "capacity" | "room";
export interface StatedQualityRx {
  source: "stated";
  type: StatedQualityType;
  /** Continuous work or reps (cruise intervals, VO2 reps, hill repeats). */
  form: "continuous" | "intervals";
  warm_up_km: number;
  /** The work this week carries, km (hill repeats: the reps and their jog-downs, approximate). */
  work_km: number;
  cool_down_km: number;
  /** warm-up + work + cool-down — the run's distance. */
  total_km: number;
  /** The work the athlete stated; null when they named only the type (the engine sized it). */
  stated_work_km: number | null;
  /** True when the warm-up/cool-down are the engine's default, not the athlete's numbers. */
  warm_cool_default: boolean;
  /** `short` a trimmed week's set, `taper` the taper's smaller dose, else `full`. */
  dose: "full" | "short" | "taper";
  /**
   * Set when this week holds the work below what was stated, with the sentence that says
   * why: `line` in km (the engine's register), `line_mi` the same sentence in miles — the
   * twin an imperial athlete reads (settings.run_units), never a restated `line`.
   */
  held: { reason: StatedQualityHeldReason; line: string; line_mi: string } | null;
  /**
   * True when the athlete's stated session ran on its own authority this week (an open,
   * harm-free push stance, or stated work within one step of a hard run on record): the
   * evidence holds (first-in-a-while, capacity) and a spike-only trim gave way to it.
   */
  authoritative?: boolean;
}

/** The stated session could not fit this week at all: even its floor (the least work worth
 * running, 1 km easy either side) — or the session after its final rounding — runs past
 * what the athlete has shown (`capacity`) or what the week has room for (`room`). The
 * engine's own quality (or easy) answer stands, and `line` says so. */
export interface StatedQualityUnfit {
  unfit: true;
  reason: "capacity" | "room";
  line: string;
}

// Said when the stated session cannot fit this week at all and the engine's own answer
// stands — each reason its own small set.
export const STATED_QUALITY_UNFIT_VARIANTS: Record<
  StatedQualityUnfit["reason"],
  ReadonlyArray<(session: string) => string>
> = {
  capacity: [
    (session) =>
      `Your ${session} session is still a step past what your recent running has carried, so this week runs a smaller quality session toward it.`,
    (session) =>
      `Even a short ${session} session runs past the hard running on record, so the week keeps its own lighter quality day for now.`,
  ],
  room: [
    (session) =>
      `This week's distance can't hold your ${session} session even at its smallest, so the quality day runs the week's own session.`,
    (session) => `There isn't room in this week for your ${session} session yet — the week's own quality day stands.`,
  ],
};

const STATED_QUALITY_DEFAULT_WARM_KM = 2;
const STATED_QUALITY_DEFAULT_COOL_KM = 2;
// A trimmed week's short set keeps the warm-up/cool-down shorter by default.
const STATED_QUALITY_SHORT_WARM_COOL_KM = 1.5;
// The least work a session is worth running at all.
const STATED_QUALITY_MIN_WORK_KM = 2;
// The fewest 800 m reps a VO2 session runs.
const STATED_QUALITY_VO2_MIN_REPS = 3;
// A trimmed week runs about half the stated work; a taper week about 60% of it; a
// first hard session after weeks without one starts at about 60% of it.
const STATED_QUALITY_SHORT_FRACTION = 0.5;
const STATED_QUALITY_TAPER_FRACTION = 0.6;
const STATED_QUALITY_FIRST_FRACTION = 0.6;
// The session (warm-up included) may take at most this share of the week; the long run
// keeps at least a quarter of it and each easy run its 3 km floor.
const STATED_QUALITY_WEEK_SHARE_MAX = 0.4;
const STATED_QUALITY_LONG_FLOOR_SHARE = 0.25;
// One step past the longest quality-graded run on record — never a leap past it.
const STATED_QUALITY_CAPACITY_STEP = 1.15;
// How far back "a quality run on record" reaches.
export const STATED_QUALITY_EVIDENCE_DAYS = 42;
const THRESHOLD_CONTINUOUS_MAX_KM = 6;

const STATED_QUALITY_WORDS: Record<StatedQualityType, string> = {
  threshold: "threshold",
  tempo: "tempo",
  vo2: "VO2 intervals",
  hills: "hill repeats",
};

// Said once a week when the stated session runs as stated. A variant set, per week.
export const STATED_QUALITY_KEPT_VARIANTS: ReadonlyArray<(session: string) => string> = [
  (session) => `The quality day runs the session you set: ${session}.`,
  (session) => `Your own quality session stays on the card — ${session}.`,
  (session) => `Quality this week is the one you chose: ${session}.`,
];
// A lighter week whose quality session the athlete stated for THIS week: the volume
// steps back, the session they asked for stays whole.
export const WEEK_STATED_QUALITY_WHOLE_VARIANTS: ReadonlyArray<(session: string) => string> = [
  (session) =>
    `This is a lighter week, but you asked for this session this week, so it stays whole: ${session}. The rest of the week carries the step back.`,
  (session) =>
    `The week steps back in distance; the quality session you set for this week keeps its full size — ${session}.`,
  (session) =>
    `A lighter week around it, and your session for this week as you asked for it: ${session}. The easy running takes the trim.`,
];
// The warm-up/cool-down the athlete did not give a number for.
export const STATED_QUALITY_DEFAULT_AROUND_VARIANTS: ReadonlyArray<(km: string) => string> = [
  (km) => `You didn't give a warm-up or cool-down distance, so it's ${km} easy either side.`,
  (km) => `The easy running around it is ${km} each side — change it whenever you like.`,
  (km) => `With no warm-up distance stated, ${km} easy either side is the default.`,
];
// Held below the stated work — each reason its own small set, the numbers always said.
export const STATED_QUALITY_HELD_VARIANTS: Record<
  StatedQualityHeldReason,
  ReadonlyArray<(session: string, stated: string, held: string) => string>
> = {
  short: [
    (session, stated, held) =>
      `A lighter week keeps your ${session} session but at ${held} of its ${stated} — that morning decides whether it runs.`,
    (session, stated, held) =>
      `Your ${stated} of ${session} is the target; this lighter week holds ${held} of it, and the morning has the final say.`,
  ],
  taper: [
    (session, stated, held) =>
      `Tapering: your ${session} session stays, trimmed to ${held} of its ${stated} so the legs arrive fresh.`,
    (session, stated, held) =>
      `The taper keeps the ${session} feel but not the volume — ${held} of your ${stated} this week.`,
  ],
  first: [
    (session, stated, held) =>
      `Your ${session} ${stated} is the target; this week holds ${held} of it — the first hard session in a while starts below it.`,
    (session, stated, held) =>
      `No hard running on record lately, so the ${session} work opens at ${held} and steps toward your ${stated}.`,
  ],
  capacity: [
    (session, stated, held) =>
      `Your ${session} ${stated} is the target; this week holds ${held} of it — one step past what your recent running has carried, not a leap.`,
    (session, stated, held) =>
      `Stepping toward your ${stated} of ${session}: ${held} this week, a step past the sessions you've already run.`,
  ],
  room: [
    (session, stated, held) =>
      `Your ${session} ${stated} is the target; this week holds ${held} of it so the session fits inside the week's volume.`,
    (session, stated, held) =>
      `The week's distance can't carry the full ${stated} of ${session} yet — ${held} this week, building toward it.`,
  ],
};

/**
 * A distance in a sentence, in the athlete's run units: "5 km", "2.5 km", "3.1 mi". The
 * engine sizes in km; `units` only changes how the number is SAID (one decimal at most).
 * Delegates to the one server formatter (display-words.ts distanceWords).
 */
export function kmWords(km: number, units: "km" | "mi" = "km"): string {
  return distanceWords(km, units);
}

/** The held-below sentence, in either unit (one variant pick, so both twins say the same thing). */
function statedHeldLine(
  reason: StatedQualityHeldReason,
  type: StatedQualityType,
  statedKm: number,
  workKm: number,
  date: string,
  units: "km" | "mi"
): string {
  return pickDayVariant(STATED_QUALITY_HELD_VARIANTS[reason], date, `run-stated-quality-held:${reason}`)(
    STATED_QUALITY_WORDS[type],
    kmWords(statedKm, units),
    kmWords(workKm, units)
  );
}

const floorHalf = (km: number): number => Math.floor(km * 2 + 1e-9) / 2;

/**
 * What the athlete's running has shown a hard session can hold, at `anchor` (the closed
 * week): one step past the longest quality-graded run of the evidence window, else —
 * with no quality run on record — one step past the longest mid-week run, the session
 * being a mid-week run too. `firstInAWhile` when no quality run is on record at all.
 */
function statedQualityEvidence(
  anchor: string,
  hasQuality: boolean
): { capacityKm: number | null; firstInAWhile: boolean; longestQualityKm: number | null } {
  let longest: number | null = null;
  try {
    longest = longestQualityRunKm(isoDaysAgo(anchor, STATED_QUALITY_EVIDENCE_DAYS - 1), anchor);
  } catch {
    longest = null;
  }
  if (longest != null)
    return {
      capacityKm: round1(longest * STATED_QUALITY_CAPACITY_STEP),
      firstInAWhile: false,
      longestQualityKm: longest,
    };
  const midweek = demonstratedMidweekRunKm(anchor);
  return {
    capacityKm: midweek != null ? round1(midweek * STATED_QUALITY_CAPACITY_STEP) : null,
    firstInAWhile: !hasQuality,
    longestQualityKm: null,
  };
}

/**
 * Whether the athlete's STATED session runs on its own authority on `date` — the
 * athlete's word outranks the engine's evidence holds. Two ways in, both only while
 * the last three days carry no harm evidence (`pushStanceHarmFree`, the stance's own
 * floor): an open push stance (`pushStanceInForce`, the one source), or stated work
 * within one ordinary step (STATED_QUALITY_CAPACITY_STEP) of the longest run the
 * athlete's own model graded QUALITY in the evidence window (`longestQualityRunKm`, the
 * agenda's observation read — his model and title, not a "quality" label). Authority
 * lifts only the evidence holds (first-in-a-while, capacity) and a spike-only trim;
 * every protective hold — a reset or dip week's short set, the taper, race week, a
 * recovery week, a health hold, the week's room, the morning's own read — still stands.
 */
function statedQualityAuthority(
  stated: EnduranceScheduleQuality,
  phase: string,
  evidence: { longestQualityKm: number | null } | null,
  date: string
): boolean {
  if (!pushStanceHarmFree(date)) return false;
  if (pushStanceInForce(date)) return true;
  const work = stated.work_km ?? statedQualityDefaultWorkKm(stated.type, phase);
  const shown = evidence?.longestQualityKm ?? null;
  return shown != null && work <= shown * STATED_QUALITY_CAPACITY_STEP + 0.05;
}

/** The stated session in a phrase: "5 km of threshold with 2 km easy either side (9 km in all)". */
function statedSessionWords(sq: StatedQualityRx): string {
  const work =
    sq.type === "hills" || sq.type === "vo2"
      ? STATED_QUALITY_WORDS[sq.type]
      : `${kmWords(sq.work_km)} of ${STATED_QUALITY_WORDS[sq.type]}`;
  const around =
    sq.warm_up_km === sq.cool_down_km
      ? `${kmWords(sq.warm_up_km)} easy either side`
      : `${kmWords(sq.warm_up_km)} easy before and ${kmWords(sq.cool_down_km)} after`;
  return `${work} with ${around} (${kmWords(sq.total_km)} in all)`;
}

/** The work the engine sizes for a type the athlete named without a distance. */
function statedQualityDefaultWorkKm(type: StatedQualityType, phase: string): number {
  if (type === "threshold") return phase === "sharpen" || phase === "taper" ? 4 : 5;
  if (type === "vo2") return phase === "taper" ? 3.2 : phase === "sharpen" ? 4 : 4.8;
  if (type === "hills") return 3;
  return 4;
}

/**
 * The stated quality session as this week can run it. Pure: the caller hands in the
 * week's ceilings. `ceilingKm` is the most the run may total (the week's room, or the
 * easy distance a morning opened a set inside); `capacityKm` one step past the longest
 * quality-graded run on record (null when there is none); `firstInAWhile` no quality
 * session at all in the evidence window. `authoritative` (statedQualityAuthority): the
 * athlete's word outranks the evidence, so `capacityKm` and `firstInAWhile` are not
 * applied — the dose and the week's room still are.
 */
export function statedQualitySession(args: {
  stated: EnduranceScheduleQuality;
  phase: string;
  dose: "full" | "short" | "taper";
  zones: RunZones;
  hrModel: HrModel | null;
  ceilingKm: number | null;
  capacityKm: number | null;
  firstInAWhile: boolean;
  date: string;
  authoritative?: boolean;
}): (ReturnType<typeof qualitySpec> & { stated: StatedQualityRx }) | StatedQualityUnfit {
  const { stated, phase, dose, zones, hrModel, date } = args;
  const authoritative = args.authoritative === true;
  // The evidence holds give way to the athlete's own word; the week's room never does.
  const capacityKm = authoritative ? null : args.capacityKm;
  const firstInAWhile = !authoritative && args.firstInAWhile;
  // A ceiling the whole run must stay inside (0.05 km of rounding slack); the first one
  // the session overruns is the reason it cannot run as stated this week.
  const overrun = (total: number): StatedQualityUnfit["reason"] | null => {
    const past = (ceiling: number | null) => ceiling != null && Number.isFinite(ceiling) && total > ceiling + 0.05;
    return past(capacityKm) ? "capacity" : past(args.ceilingKm) ? "room" : null;
  };
  const unfit = (reason: StatedQualityUnfit["reason"]): StatedQualityUnfit => ({
    unfit: true,
    reason,
    line: pickDayVariant(
      STATED_QUALITY_UNFIT_VARIANTS[reason],
      date,
      `run-stated-quality-unfit:${reason}`
    )(STATED_QUALITY_WORDS[stated.type]),
  });
  const type = stated.type;
  const statedWork = stated.work_km ?? null;
  const target = statedWork ?? statedQualityDefaultWorkKm(type, phase);
  const aroundDefault = dose === "short" ? STATED_QUALITY_SHORT_WARM_COOL_KM : null;
  const warmDefault = stated.warm_up_km == null;
  const coolDefault = stated.cool_down_km == null;
  let warm = stated.warm_up_km ?? aroundDefault ?? STATED_QUALITY_DEFAULT_WARM_KM;
  let cool = stated.cool_down_km ?? aroundDefault ?? STATED_QUALITY_DEFAULT_COOL_KM;
  // VO2 work runs as 800 m reps, three at the least: its floor is 2.4 km, so the fit
  // below sizes the session the structure will actually run (never 2 km that the rep
  // count then rounds back up past the ceiling).
  const structureMin = type === "vo2" ? STATED_QUALITY_VO2_MIN_REPS * 0.8 : 0;
  const minWork = Math.max(structureMin, Math.min(target, STATED_QUALITY_MIN_WORK_KM));
  let work = Math.max(target, structureMin);
  let reason: StatedQualityHeldReason | null = null;
  const holdTo = (km: number, why: StatedQualityHeldReason) => {
    const next = Math.max(minWork, floorHalf(km));
    if (next < work - 0.05) {
      work = next;
      reason ??= why;
    }
  };
  if (dose === "short") holdTo(target * STATED_QUALITY_SHORT_FRACTION, "short");
  else if (dose === "taper") holdTo(target * STATED_QUALITY_TAPER_FRACTION, "taper");
  if (firstInAWhile) holdTo(target * STATED_QUALITY_FIRST_FRACTION, "first");
  // The two ceilings on the whole run: what one step past the shown hard sessions allows,
  // then what the week has room for. The work gives way first; the warm-up and cool-down
  // shrink (never below 1 km each) only when the work is already at its floor.
  const fit = (ceiling: number | null, why: StatedQualityHeldReason) => {
    if (ceiling == null || !Number.isFinite(ceiling)) return;
    if (warm + work + cool <= ceiling + 0.05) return;
    holdTo(ceiling - warm - cool, why);
    let over = round1(warm + work + cool - ceiling);
    if (over > 0.05) {
      // Half the overrun from the warm-up, rounded UP to the 0.1 km grid, then whatever is
      // still over (re-measured, so a rounding tenth never slips through) from the cool-down.
      const trimWarm = Math.min(Math.ceil((over / 2) * 10 - 1e-9) / 10, Math.max(0, warm - 1));
      warm = round1(warm - trimWarm);
      over = round1(warm + work + cool - ceiling);
      if (over > 0.05) cool = round1(cool - Math.min(over, Math.max(0, cool - 1)));
    }
  };
  fit(capacityKm, "capacity");
  fit(args.ceilingKm, "room");
  // Even the floor (the least work worth running, 1 km easy either side) can run past a
  // ceiling: then the stated session does not run this week at all — the engine's own
  // answer stands — rather than a session past what the week or the legs can hold.
  const floorOverrun = overrun(round1(warm + work + cool));
  if (floorOverrun) return unfit(floorOverrun);

  // The structure the work runs as.
  const z4 = zoneTag("Z4", zones, hrModel);
  let label: string;
  let zoneKey: ZoneKey;
  let interval: IntervalRep[] | null = null;
  let form: StatedQualityRx["form"] = "intervals";
  let main: string;
  const short = dose === "short";
  switch (type) {
    case "threshold": {
      zoneKey = "Z4";
      if (work <= THRESHOLD_CONTINUOUS_MAX_KM) {
        form = "continuous";
        label = short ? "Short threshold" : "Threshold run";
        const split = Number.isInteger(work) && work >= 2 ? `${work} × 1 km` : "1 km reps";
        main = `${kmWords(work)} continuous at ${z4}, threshold effort (if the pace slips, split it into ${split} with a 60s jog between)`;
      } else {
        // 2 km cruise reps when the work divides into them, else 1 km reps.
        const whole = Math.floor(work + 1e-9);
        const repKm = whole % 2 === 0 ? 2 : 1;
        const reps = whole / repKm;
        const off = repKm === 2 ? "90s jog" : "60s jog";
        work = whole;
        label = short ? "Short threshold" : "Threshold intervals";
        interval = [{ reps, on: `${repKm}km`, off, zone: "Z4" }];
        main = `${reps} × ${repKm} km at ${z4}, threshold effort, ${off.replace("s ", "s easy ")} between`;
      }
      break;
    }
    case "tempo": {
      zoneKey = "Z3";
      form = "continuous";
      label = short ? "Short tempo" : "Tempo run";
      main = `${kmWords(work)} continuous at ${zoneTag("Z3", zones, hrModel)}, comfortably hard`;
      break;
    }
    case "vo2": {
      zoneKey = "Z5";
      const reps = Math.min(10, Math.max(STATED_QUALITY_VO2_MIN_REPS, Math.floor(work / 0.8 + 0.01)));
      work = round1(reps * 0.8);
      label = short ? "Short intervals" : "VO2 intervals";
      interval = [{ reps, on: "800m", off: "90s jog", zone: "Z5" }];
      main = `${reps} × 800m hard at ${zoneTag("Z5", zones, hrModel)}, 90s jog recovery`;
      break;
    }
    default: {
      zoneKey = "Z4";
      const reps = short ? 6 : phase === "base" ? 8 : 10;
      const on = short ? "30s uphill" : "45s uphill";
      label = short ? "Short hills" : "Hill repeats";
      interval = [{ reps, on, off: "jog down", zone: "Z4" }];
      main = `${reps} × ${on.replace("s ", " s ")} at ${z4} effort, jog down to recover (about ${kmWords(work)} with the jogs)`;
      break;
    }
  }
  warm = round1(warm);
  cool = round1(cool);
  work = round1(work);
  const total = round1(warm + work + cool);
  // The structure's own rounding (VO2's three-rep minimum) can add work back after the
  // fit; a session that now overruns a ceiling does not run as stated either.
  const roundedOverrun = overrun(total);
  if (roundedOverrun) return unfit(roundedOverrun);
  const note = `${kmWords(warm)} easy, then ${main}, then ${kmWords(cool)} easy — ${kmWords(total)} in all.`;
  // Said only against a number the athlete GAVE: "your 5 km is the target" about a
  // distance the engine picked would put words in their mouth. A type-only preference
  // held for a lighter week reads through the week's own short-set sentence instead.
  // (Assigned inside the hold closures, so read through a cast: flow analysis still has
  // it at its initial null here.)
  const heldBy = reason as StatedQualityHeldReason | null;
  const held =
    heldBy && statedWork != null && work < target - 0.05
      ? {
          reason: heldBy,
          line: statedHeldLine(heldBy, type, target, work, date, "km"),
          line_mi: statedHeldLine(heldBy, type, target, work, date, "mi"),
        }
      : null;
  return {
    label,
    zoneKey,
    interval,
    distance: total,
    duration: null,
    note,
    stated: {
      source: "stated",
      type,
      form,
      warm_up_km: warm,
      work_km: work,
      cool_down_km: cool,
      total_km: total,
      stated_work_km: statedWork,
      warm_cool_default: warmDefault || coolDefault,
      dose,
      held,
      ...(authoritative ? { authoritative: true } : {}),
    },
  };
}

// ---- the connected brain: endurance-limiting health directives shape the week ----
// `isEnduranceHoldDirective` and the marker derivation behind it now live in
// directives-read.ts (the leaf that already owns "what is the athlete acting on right
// now?"), because the day-planning signal state raises its brake off the SAME
// predicate. Two copies is how the run builder came to cap the week while the same
// morning's Brief spoke room the cap denied.

// A plain-words citation of the hold, for the plan's why/notes ("holding running
// volume while your iron stores recover"). Derived from the directive's markers.
function holdMarkerPhrase(d: any): string {
  return `holding running volume while ${enduranceHoldRecovers(d)}`;
}

const DIRECTIVE_HOLD_FACTOR = 0.9; // a firm endurance-limiting directive caps the weekly build
// The hard ceiling on ONE week's volume step, whatever the learned personal default says.
// The standard build is ~10%. Composed, the levers can ask for more than that (a 1.1 base
// times a 1.05 earned acceleration is +15.5%), and this ceiling deliberately refuses most
// of it: mileage acceleration is capped TIGHTER than the arithmetic allows, because
// connective tissue pays for optimism on a slower clock than the aerobic system that
// earned the acceleration. +12% is still a genuine step above the standard build; it just
// never compounds into the mileage spike the spike guard would then have to catch.
//
// The number itself lives in run-ramp.ts, because the ramp measures a race timeline
// against exactly this ceiling to decide whether arriving on time is reachable — two
// copies of it would let the plan's ceiling and the ramp's feasibility read drift.
const MAX_WEEKLY_BUILD_FACTOR = SUSTAINABLE_WEEKLY_BUILD_FACTOR;

// ---------------------------------------------------------------------------
// What counts as HRV being DOWN (owner ruling, 2026-08-17).
//
// `recovery.delta.hrv` is a difference of two MEDIANS in milliseconds — the recent
// window's median hrv_ms minus the baseline window's (see getRecoverySummary in
// coach.ts) — and it used to be read on its SIGN alone: any negative number at all
// put the week on the 0.9 recovery-down factor. The sign of a difference of noisy
// medians is close to a coin flip, so the brake fired on roughly half of all weeks,
// including weeks whose HRV had moved by a single millisecond. Structurally that
// outran everything pushing the other way: the learned acceleration is capped at
// 1.05 and only applies on a standard build week, which `recoveryDown` is not, so a
// coin-flip brake was quietly winning against every earned acceleration the athlete
// could produce.
//
// So the term now needs a BAND rather than a sign. Relative to the athlete's own
// baseline median where there is one (7% is comfortably outside ordinary
// night-to-night median wobble while still catching a real suppression), and an
// absolute floor in milliseconds for the case where the baseline median is missing
// even though the delta is not. Direction is unchanged — only a DROP counts, and
// every other recoveryDown term (rhr / sleep / readiness / status) is untouched.
//
// The weekly dip itself is now read night by night (recoveryDipRead in
// run-day-intensity.ts), and this same 7% is the floor on that per-night line — one
// number (HRV_DIP_MIN_RELATIVE_DROP, read at call time), so the pinned band and the
// live read cannot drift apart.
const HRV_DOWN_ABSOLUTE_DROP_MS = 5;

/** The shortest an easy run is drawn when a small week's runs are fitted to its figure. */
const EASY_RUN_SHORTEST_KM = 1.8;

// ---------------------------------------------------------------------------
// THE EARN PATH (owner ruling, 2026-08-17).
//
// A brake that never says what clears it reads as a verdict, and the two run-volume
// brakes that hold a build week — recovery reading down, and the learned "you aren't
// absorbing this" ease — both used to stop at the finding. So each now carries the
// condition that opens the build back up, in the same calm suggestion register as
// everything else the athlete reads: no number about them, no date as a deadline,
// nothing they have to do. Variant sets rather than literals, rotated per WEEK (the
// week start, not the day) because these lines belong to a weekly prescription and
// should read the same every morning of the week they describe.
export const RUN_VOLUME_RECOVERY_UNLOCK: readonly string[] = [
  "A week where those readings come back to your usual is all the build needs to carry on.",
  "Once they settle back toward your own normal, the weekly build picks up where it left off.",
  "Give it a stretch of steadier readings and the mileage starts climbing again on its own.",
  "The build carries on from here as soon as those come back to where they usually sit for you.",
];
export const RUN_FAST_LOSS_VARIANTS: ReadonlyArray<(week: string) => string> = [
  (week) =>
    `Your weight is coming down quickly, so this week stays near ${week}, the most you've run lately, rather than past it.`,
  (week) =>
    `About ${week}, your biggest week lately, is enough while the weight is dropping this fast; the climb carries on when it slows.`,
  (week) =>
    `Bones and tendons rebuild slower on this little fuel, so the week holds at ${week}, ground you've already covered.`,
];
export const RUN_VOLUME_LEARNED_EASE_UNLOCK: readonly string[] = [
  "A couple of weeks landing cleanly at this mileage and the step opens back up.",
  "Once these weeks are going down comfortably again, the step widens on its own.",
  "String a few clean weeks together and there's room to build a little faster again.",
  "As the weeks start landing the way they used to, the build widens again.",
];

// Does a 7-vs-30-day HRV median delta clear the pinned 7% band? Exported for the pin in
// test/brainRebalanceEarnPath.test.js — the band is a product decision, not an
// implementation detail, and it should be testable without staging a whole week. The
// week no longer brakes on the median delta itself (recoveryDipRead reads the nights);
// this stays the band's one pinned statement.
export function hrvReadsDown(delta: unknown, baselineMedian?: unknown): boolean {
  const drop = Number(delta);
  if (!Number.isFinite(drop) || drop >= 0) return false;
  const baseline = Number(baselineMedian);
  return Number.isFinite(baseline) && baseline > 0
    ? Math.abs(drop) >= baseline * HRV_DIP_MIN_RELATIVE_DROP
    : Math.abs(drop) >= HRV_DOWN_ABSOLUTE_DROP_MS;
}

// One request asks the engine for the same week many times over (the coach context,
// the agenda, the race ladder, compliance, the plan strip): a call with no injected
// inputs — or only plain flags — is memoized for the request (request-memo.ts).
// Injected objects (a program state, a compliance read) always compute.
export function weeklyRunPlan(date?: string, opts?: Parameters<typeof weeklyRunPlanRead>[1]): WeeklyRunPlan {
  const plain =
    opts == null ||
    Object.entries(opts).every(
      ([k, v]) =>
        k === "projection" || v == null || typeof v === "string" || typeof v === "number" || typeof v === "boolean"
    );
  const key = plain ? memoKey(opts ?? null) : null;
  // One read for its whole duration: the plan walks the race ladder, which asks for the next
  // two weeks, and outside a request each of those would rebuild the same signals.
  if (key == null) return runWithBrainSnapshot(() => weeklyRunPlanRead(date, opts));
  return requestMemo(
    `weekly_run_plan:${date || localDateISO()}:${key}`,
    () => runWithBrainSnapshot(() => weeklyRunPlanRead(date, opts)),
    copyDeep
  );
}

function weeklyRunPlanRead(
  date?: string,
  opts?: {
    programState?: ProgramState;
    recovery?: any;
    goal?: ReturnType<typeof getEnduranceGoal>;
    compliance?: RunCompliance;
    block?: ProgramBlock | null;
    zones?: RunZones;
    directives?: any[];
    responseModifier?: CoachPersonalModifier | null;
    trainingIntent?: ResolvedTrainingIntent;
    // The date the trailing-7-day VOLUME anchor is read at. DEFAULTS to the day
    // before this week's Monday — i.e. the previous full Mon–Sun week — so a plan is
    // a property of the WEEK and reads the same from every morning of it. Pass this
    // only to anchor on some other week entirely; passing the plan date restores the
    // self-anchoring the default exists to prevent (the week counts its own runs as
    // base fitness and the prescription grows as it is run).
    //
    // It governs the whole ANCHORED FAMILY — every read that says what the week is
    // built from: the trailing seven days ending here, the logged actuals of the Mon–Sun
    // week this date falls in, the 28-day longest run that floors the long run, the
    // 28-day dose that caps the easy runs, and whether a "detraining" status is allowed
    // to shrink the week at all. (They must all name the SAME week, or the max() between
    // the first two compares nothing and the rest describe another week.)
    // The actuals half yields to an injected `compliance`, and the longest to an
    // injected `programState` PROVIDED this date is passed too — a caller that hands in
    // both has said which week it means; the one that does, runComplianceRead, hands in
    // last week's. An injected state on its own is read as economy, not as scoping.
    //
    // The race COUNTDOWN is anchored too, but to this week's Monday rather than to this
    // date — see the raceRamp call. A race timeline advancing on the week rollover is
    // the natural reading; advancing on the Sunday before would be a week out.
    //
    // It deliberately does NOT govern the safety reads (the mileage-spike brake, the
    // leg-load placement): those describe the load as it is now, and they only pull down.
    volumeAnchorDate?: string;
    // What the LIFTING has left in the running legs, as of the PLAN date (deliberately
    // NOT the volume anchor — this is a physiological read of now, not a volume ledger).
    // Omit and it is derived; pass null to read the week as if nothing were logged.
    // Absence is neutral by construction: no lower-body strength residual → NO_LEG_LOAD
    // → every branch below behaves exactly as it did before this existed.
    //
    // Supplying it explicitly overrides BOTH reads (see legLoadAtLong below) — an
    // injected load is "read the week as if the legs were like this", not a claim
    // about one particular day of it.
    legLoad?: StrengthLegLoad | null;
    // Re-decide TODAY's quality or long run from this morning's signals
    // (runDayIntensity) and carry the answer on that run. Defaults to on exactly when
    // the plan date is today: a past week is history and a future day has no morning
    // yet, so neither is re-decided. Pass false to read the week as planned.
    adjustToday?: boolean;
    // What stands between now and a week still ahead (week-ahead-projection.ts). Omit and a
    // later week reads it for itself; pass null to plan off the log alone.
    projection?: WeekAheadProjection | null;
  }
): WeeklyRunPlan {
  const d = date || localDateISO();
  const week_start = mondayOf(d);
  // A caller that names its own closed week has said what the week steps off.
  const projection =
    opts?.projection !== undefined
      ? opts.projection
      : week_start > mondayOf(localDateISO()) && !opts?.compliance && !opts?.volumeAnchorDate
        ? weekAheadProjection(week_start)
        : null;
  const assumedWeeks = new Map((projection?.weeks ?? []).map((w) => [w.week_start, w]));
  /** The running of the week `back` weeks before the one ending `sunday`: the log's, or as assumed. */
  const weekKmBack = (sunday: string, back: number): number =>
    assumedWeeks.get(mondayOf(shiftDaysISO(sunday, -7 * back)))?.km ??
    recordedWeeklyKm(sunday, back, RUN_SPORT_PATTERNS);
  // How the body reads today says something about next week, nothing about the ones after it.
  // A health flag stands a week longer; past that the ladder's rung is the plan.
  const bodySpeaks = !projection || projection.ahead <= 1;
  const flagsStand = !projection || projection.ahead <= 2;

  const profile = getProfile();
  // The run days in force for THIS week: the standing week, or a one-week move the
  // athlete made ("move the quality run to Friday") — `week_move` then carries the
  // standing days the next week returns to.
  const statedSchedule = getEnduranceSchedule(d);
  const weekMove = statedSchedule?.week_move ?? null;
  const trainingIntent = opts?.trainingIntent ?? getTrainingIntent(profile);
  const statedGoal = opts?.goal ?? getEnduranceGoal(d);
  // Today's readiness is the MORNING's (withMorningReadiness), never the day's last
  // sync: on a day the athlete has already trained, the stored value is the
  // post-workout recompute, and read as "readiness low" it turned the whole week
  // constrained on the strength of the session it was describing. The coach context
  // already hands its recovery in this way; the routes and the race build now read the
  // same morning.
  const recovery =
    opts?.recovery ??
    (() => {
      try {
        return withMorningReadiness(getRecoverySummary(14), localDateISO());
      } catch {
        return null;
      }
    })();
  const programState: RunWeekState = opts?.programState ?? runWeekState(d);
  const es: EnduranceState | null = programState.endurance;
  const runState: EnduranceState | null = es?.sport === "run" ? es : null;
  const compliance =
    opts?.compliance ??
    (() => {
      try {
        return getRunCompliance(week_start);
      } catch {
        return null;
      }
    })();

  // Gate: only shape a week for a RUNNER. Endurance/hybrid alone is not enough:
  // a cycling-only or hiking-only athlete must never receive an invented run plan.
  // Real running history or an explicit running goal/configuration supplies intent.
  // Logged run kilometres for the compliance read above — THIS week's when it was
  // defaulted. It answers "is this person a runner at all", where a first-ever run
  // logged on Tuesday genuinely is the evidence, so it deliberately keeps the live
  // read. It is NOT what the volume anchor uses; see anchorActualKm further down.
  const lastActualKm = compliance?.actual_km ?? 0;
  // The trailing-window half of the volume anchor, read at the day BEFORE this week's
  // Monday, not at the plan date. recordedWeeklyKm(anchor, 0, …) is the inclusive seven
  // days ENDING at the anchor, so the Sunday before Monday is exactly the previous
  // Mon–Sun week: the mileage that was already in the bank when this week opened.
  //
  // Self-anchoring on `d` made the week chase itself. A plan rebuilt on Wednesday
  // counted Monday's and Tuesday's runs as base fitness, so the prescription grew as
  // the athlete ran it — the target moved day to day and the shortfall it is judged
  // against could never appear. runComplianceRead had already refused this for its own
  // read; it is a property of the week, so it belongs in the default for every caller.
  // `opts.volumeAnchorDate` still overrides, for a caller that means some other week.
  //
  // The anchor's OTHER half (anchorActualKm) reads the closed week too — moving only
  // this one left the max() still pulling in this week's actuals, and the week went on
  // chasing itself through that door. The demonstrated-longest read (anchorLongestKm,
  // further down) is the third member of the family and reads the same day.
  const volumeAnchor = opts?.volumeAnchorDate ?? shiftDaysISO(week_start, -1);
  const baseKm = weekKmBack(volumeAnchor, 0);
  const configuredSports = configuredEnduranceSportKeys(profile?.endurance_sport, false);
  // A cut to their run days that stands (chosen-run-volume.ts): nothing here rebuilds
  // toward what they ran before it, rests a build that is not happening, or shortens a run.
  // Once they clearly outrun it the week follows the log, still with no rebuild. A race
  // they cut in front of is not planned toward until its preparation begins.
  const lastSunday = shiftDaysISO(mondayOf(localDateISO()), -1);
  const weekSunday = shiftDaysISO(week_start, 6);
  const nowOrWeekEnd = localDateISO() < weekSunday ? localDateISO() : weekSunday;
  const cutToday = d > nowOrWeekEnd ? d : nowOrWeekEnd;
  const runCut = chosenRunCut(volumeAnchor < lastSunday ? volumeAnchor : lastSunday, cutToday);
  const chosenCut = runCut === "holds";
  const waitingRace = chosenCut ? raceWaiting(cutToday) : null;
  const goal = waitingRace ? null : statedGoal;
  const goalText = `${statedGoal?.event || ""} ${statedGoal?.label || ""}`;
  const explicitRunningGoal =
    configuredSports.includes("run") || (!!statedGoal && /\b(run|running|5k|10k|half|marathon|trail)\b/i.test(goalText));
  const isRunner = lastActualKm > 0 || baseKm > 0 || explicitRunningGoal;
  if (!isRunner) return NO_RUN_PLAN(week_start);

  // The personal HR model for THIS plan's date, resolved once for the whole week —
  // every zone tag below reads it, and deriving it is five queries when the nightly
  // tick has not run. A model that cannot be read is not a reason to lose the tags.
  // Resolved BEFORE the zones so runZones is handed the same model rather than
  // deriving its own: one date, one model, one set of bands.
  const hrModel: HrModel | null = (() => {
    try {
      return getHrModel(d);
    } catch {
      return null;
    }
  })();
  const zones = opts?.zones ?? runZones({ profile, recovery, model: hrModel });
  const block = opts?.block ?? getActiveBlock();
  // The phase belongs to the week: read at its Monday, or the Sunday before a build opens, one
  // day short of a whole week, turned the phase and redrew a week already run.
  const daysFromMonday = goal?.is_race && goal.date ? daysBetweenISO(String(goal.date).slice(0, 10), week_start) : null;
  const phase =
    goal?.is_race && goal.phase && goal.phase !== "past"
      ? daysFromMonday != null
        ? racePhaseForWeeks(Math.ceil(daysFromMonday / 7), goal.distance_km)
        : goal.phase
      : "standing";
  const ord = block?.week_index ?? weekOrdinal(week_start);

  const rationale: string[] = [];
  // The engine sizes in km; every distance a sentence says is in the athlete's own units.
  const units = athleteUnits().distance;
  const weekWords = (km: number) => distanceWords(km, units, { whole: true });

  // Connected brain: an active endurance-limiting health directive (e.g. an anemia /
  // low-iron pattern → "hold endurance volume until iron/hemoglobin recover") shapes the
  // SUGGESTED week. A FIRM directive caps the weekly build AND drops the quality session;
  // an UNCERTAIN/uncited one softens only (drops quality, leaves volume). Informational —
  // it shapes the suggestion, never gates. Null-safe: no directive → no change.
  const enduranceHolds = (
    !flagsStand
      ? []
      : (opts?.directives ??
        (() => {
          try {
            return listActiveDirectives();
          } catch {
            return [];
          }
        })())
  ).filter(isEnduranceHoldDirective);
  const firmHold = enduranceHolds.find((d: any) => !d.uncertain) ?? null;
  const softHold = enduranceHolds[0] ?? null;

  // Which weekday the long run is destined for. Read here, before anything sizes the
  // week, because the leg-load read below is anchored on it — and it is derived from
  // the lifting week's lower-body WEEKDAYS alone (the strength ring laid onto the
  // athlete's lifting weekdays), so it is a property of the WEEK rather than of the day
  // the question is asked. (The fatigue-aware slot preference further down
  // may still move the run within the week; that one is allowed to change day to day,
  // and it changes only WHICH day, never how far.)
  let lowerDays: Set<number>;
  try {
    // The lifting weekdays as of the day BEFORE the week: an observed pattern read on the
    // Monday itself would count that Monday's own session and re-place the week's runs.
    lowerDays = heavyLowerWeekdaySlots(week_start, { liftAsOf: addDaysISO(week_start, -1) ?? week_start });
  } catch {
    lowerDays = new Set();
  }
  // Where the long run may go, best first. The preference is TIERED, and the tiers are
  // the honest statement of what the engine can promise:
  //   1. a slot that is neither a lower day NOR cyclically beside one — the legs get a
  //      clear day on each side, and the week-layout read comes back clean;
  //   2. a slot that merely isn't a lower day — the old rule, kept as the fallback;
  //   3. slot 6, when the plan leaves nothing at all.
  // Tier 1 exists because tier 2 alone was placing the run onto exactly the day the
  // week-layout read would then flag: lower days on Mon/Fri/Sat sent the long run to
  // Sunday, cyclically adjacent to Monday's heavy lower work, and the read fed the
  // engine's OWN choice back to the athlete as a weekly nudge nobody could act on.
  // When no tier-1 slot exists the week genuinely cannot be separated; the run is
  // placed as it always was and the read still says so truthfully.
  const LONG_SLOT_CANDIDATES = [6, 5, 7, 4] as const;
  const ringClearOfLower = (s: number): boolean =>
    !lowerDays.has(s) && !lowerDays.has(prevDayNumber(s)) && !lowerDays.has(nextDayNumber(s));
  const movedLongSlot = weekMove && statedSchedule?.days.length ? longSlotFromSchedule(statedSchedule, true) : null;
  // A moved week whose days hold no long run (only a quality day, say) places none: the
  // engine never invents one on a day the athlete did not name.
  const optionalLong = !!statedSchedule?.optional_long_run && !statedSchedule.days.some((day) => day.kind === "long");
  // When a stated schedule has <= 2 weekday runs and no weekend or explicit `kind: "long"`
  // day, an ordinary weekday easy run must never be labelled "Long run".
  const weekdayOnlyNoLong =
    !!statedSchedule?.days.length &&
    !statedSchedule.days.some((day) => day.kind === "long") &&
    !statedSchedule.days.some((day) => {
      const n = dowToDayNumber(day.dow);
      return n === 6 || n === 7;
    }) &&
    statedSchedule.days.length <= 2;
  const noLongScheduled = optionalLong || weekdayOnlyNoLong;
  const placesLong = !noLongScheduled && !(weekMove && statedSchedule?.days.length && movedLongSlot == null);
  const statedLongSlot = statedSchedule?.days.length
    ? weekMove
      ? movedLongSlot
      : longSlotFromSchedule(statedSchedule)
    : null;
  const staticLongSlot =
    statedLongSlot ??
    LONG_SLOT_CANDIDATES.find(ringClearOfLower) ?? LONG_SLOT_CANDIDATES.find((s) => !lowerDays.has(s)) ??
    6;
  const longRunDate = shiftDaysISO(week_start, staticLongSlot - 1);

  // What the running legs are carrying, and whether the LIFTING block is at its own
  // peak. Read once here and consulted by the three decisions that can add running
  // stress: the race pull, the long-run floor-raise, and where the hard days land.
  //
  // TWO reads, because the three decisions are asking two different questions.
  //
  // SIZE and the race pull are decisions about the whole WEEK, and they must not
  // wobble inside it. The residual decays continuously and the saturated band has an
  // edge, so a Monday leg day reads saturated on Monday and Tuesday, fresh on
  // Wednesday, and saturated again after Thursday's session — and since this plan is
  // rebuilt on every read, the same week's long-run distance and its stated reason
  // changed between Tuesday and Wednesday with nothing logged in between. So those
  // two decisions evaluate the residual DECAYED FORWARD to the day the long run
  // actually lands on. A Monday leg day is four or five half-lives from a Saturday
  // long run; it has no business shrinking it, and the answer now comes out the same
  // whenever in the week you ask.
  //
  // PLACEMENT is a decision about today's legs — "the week OPENS still loaded, so the
  // hard days sit further down it" — and that one SHOULD move day to day. It keeps
  // the live read.
  const legLoad: StrengthLegLoad =
    opts?.legLoad === undefined
      ? (() => {
          try {
            return strengthLegLoad(d);
          } catch {
            return NO_LEG_LOAD;
          }
        })()
      : (opts.legLoad ?? NO_LEG_LOAD);
  const legLoadAtLong: StrengthLegLoad =
    opts?.legLoad === undefined
      ? (() => {
          try {
            return strengthLegLoad(longRunDate);
          } catch {
            return NO_LEG_LOAD;
          }
        })()
      : (opts.legLoad ?? NO_LEG_LOAD);
  const legsSaturated = legLoadAtLong.saturated;
  const legLoadPhrase = legLoadGroupsPhrase(legLoadAtLong);
  const legLoadPlacementPhrase = legLoadGroupsPhrase(legLoad);
  // Three decisions below can turn on this one cause, and three consecutive sentences
  // opening "your quads and glutes…" is the kind of rationale a person stops reading.
  // The two that change what the week ASKS FOR (the race pull, the long-run raise) each
  // say their own piece — a held-back step the athlete can't see explained is worse than
  // a repetitive paragraph. The placement nudge only moves WHICH day, so it stays quiet
  // once either of those has already named the cause.
  let legLoadSaid = false;
  // A strength block in its heaviest or peak weeks is already the week's big ask.
  const strengthPeaking = strengthBlockPeaking(block);

  // --- weekly volume target (periodized, conservative ~10% caps) ---
  // Anchor to what actually happened last week (or the chronic base), seed a gentle
  // starter when there's no history.
  //
  // Both terms are the CLOSED week. `compliance` when injected is already last week's
  // (runComplianceRead hands in getRunCompliance(weekStart - 7) for exactly this
  // reason), so it is used as given; when it was defaulted above it is THIS week's, and
  // feeding that to the anchor is what let a 40 km Monday–Wednesday block raise the same
  // week's own prescription from 33 to 40.2 km. So the default reads the closed week's
  // compliance for itself instead, and leaves the live read to the runner gate.
  //
  // Which closed week is `volumeAnchorDate`'s to say, exactly as it is for baseKm —
  // the two halves must name the SAME week or the max() between them is meaningless.
  // Defaulted, that is the Sunday before this Monday, whose week is the previous one.
  const anchorActualKm = opts?.compliance
    ? lastActualKm
    : assumedWeeks.has(mondayOf(volumeAnchor))
      ? baseKm
      : (() => {
          try {
            return getRunCompliance(mondayOf(volumeAnchor))?.actual_km ?? 0;
          } catch {
            return 0;
          }
        })();
  // What the CLOSED week actually carried, kept before the starter default below
  // overwrites it — this is evidence, and the default is a guess. The detraining gate
  // reads it further down to tell a real drop-off from an empty trailing window.
  //
  // The RACE is not training volume (race-recovery.ts): a week planned after a closed
  // week that held a race — or any day of its recovery window — steps off that week
  // WITHOUT the race's own kilometres (a 21 km race on top of a taper is not the base the
  // next build grows from) and resumes toward the running demonstrated going INTO the
  // race (below). The race is its logged effort, read from race-recovery.ts — never the
  // goal slot, which the athlete resets to the next race the morning after.
  const lastRace = (() => {
    try {
      return raceEffortBefore(d);
    } catch {
      return null;
    }
  })();
  const raceSpan = lastRace ? raceRecoverySpan(lastRace) : null;
  const anchorWeekStart = mondayOf(volumeAnchor);
  // Every week whose closed week touched the race or its window: the restart week, and —
  // for a window that ran on past that week's Monday — the week after it too, so a
  // window-capped week never becomes the next base.
  const postRaceResume =
    !!lastRace && !!raceSpan && lastRace.run_date <= volumeAnchor && raceSpan.to >= anchorWeekStart;
  // The race day whose running never sets the long-run ladder or a week's volume. A
  // provisional race (nothing race-like synced yet) has no running of its own to remove.
  const raceDateDone = lastRace && !lastRace.provisional ? lastRace.run_date : null;
  const raceKmTotal = raceDateDone ? runKmOn(raceDateDone) : 0;
  const raceWeeksBack = raceDateDone
    ? Math.round((daysBetweenISO(anchorWeekStart, mondayOf(raceDateDone)) ?? -1) / 7)
    : -1;
  const raceDayKm = postRaceResume && raceWeeksBack === 0 ? raceKmTotal : 0;
  const closedWeekKm = Math.max(0, Math.max(anchorActualKm, baseKm) - raceDayKm);
  let anchorKm = closedWeekKm;
  // …and resumes toward what he had built going INTO the race (preRaceRunCapacity: the
  // harm-free floor of the closed weeks up to it, race excluded) inside the ACWR ceiling
  // of the month — the same resume a light week takes mid-build. Held there for the week
  // (the factor below), never a step on top of it. Read for EVERY week the window
  // touched, so a marathon's capped recovery week (or the capped days of a half's) is
  // never treated as delivered.
  const raceStillAhead = !(goal?.date && String(goal.date).slice(0, 10) < d);
  // A finished race's lessons for this build (build-levers.ts), resolved ONCE for the
  // week — as of its Monday, so a plan reads the same from every morning of it — and
  // handed to every ramp read below with how the build is sized to this race and person
  // (race-sizing.ts) and, for running that supports the lifting, when it opens
  // (run-hold.ts); the race ladder resolves the same set. Only a dated race still ahead
  // takes them; with none, every key is the engine's own constant.
  const buildLevers: RampLevers | null =
    goal?.is_race && goal.date && raceStillAhead ? buildInputsForRace(goal, week_start) : null;
  // Running that supports the lifting is HELD where it is until a race's build opens
  // (run-hold.ts): nothing to climb to, nothing to reset from, no more asked than is run.
  const maintenanceHold =
    !chosenCut && maintenanceHoldOn(raceStillAhead ? goal : null, week_start, buildLevers, closedWeekKm);
  const preRace =
    postRaceResume && lastRace && !chosenCut
      ? (() => {
          try {
            return preRaceRunCapacity(lastRace.run_date);
          } catch {
            return null;
          }
        })()
      : null;
  if (postRaceResume && lastRace) {
    // Held running comes back to its maintenance share of that, not to all of it.
    const raceHadRamp = peakWeeklyKm(lastRace.distance_km) != null;
    const resumeTo = (maintenanceHold && raceHadRamp ? heldRunLevelKm(week_start) : preRace?.floor_km) ?? 0;
    if (resumeTo > anchorKm + 0.05) {
      anchorKm = capacityResumeKm(
        anchorKm,
        resumeTo,
        [3, 2, 1, 0].map((b) => Math.max(0, weekKmBack(volumeAnchor, b) - (b === raceWeeksBack ? raceKmTotal : 0))),
        ENDURANCE_CHRONIC_FLOOR_KM
      );
    }
    if (!maintenanceHold)
      rationale.push(
        pickDayVariant(
          POST_RACE_RESTART_VARIANTS,
          week_start,
          "run-post-race-restart"
        )(
          String(lastRace.event ?? "")
            .trim()
            .slice(0, 60) || "the race"
        )
      );
  }
  if (anchorKm <= 0) {
    anchorKm = goal?.weekly_km && goal.weekly_km > 0 ? Math.min(goal.weekly_km, 20) : 15;
    // Back from an empty week, held running never starts past the level it held.
    if (maintenanceHold) anchorKm = Math.min(anchorKm, heldRunLevelKm(week_start) ?? anchorKm);
    rationale.push(`No mileage logged yet — starting conservatively around ${weekWords(anchorKm)}.`);
  }
  // A scheduled reset is recovery, not lost ground. When the closed week was the race
  // ramp's own reset week and it was genuinely run as a lighter week, the build picks
  // up from the level the reset PAUSED — the week before it — rather than stepping
  // ~10% off the reset itself. Stepping off the reset threw the paused week away: the
  // week after it asked ~10% less and the ladder re-climbed ground already covered. A reset
  // run so light it reads as an absence (under RESET_TAKEN_FRACTION of the paused level)
  // keeps the ordinary reactive anchor. Same closed-week family as above: both halves
  // of the paused week are read one week before `volumeAnchor`.
  const buildStepCeiling = rampBuildStep(buildLevers);
  const raceDistanceKm = Number(goal?.distance_km);
  const leverPeakCapKm = buildLevers ? loweredPeakWeekCapKm(raceDistanceKm, buildLevers) : null;
  const leverLongCeilingKm = buildLevers ? loweredLongRunCeilingKm(raceDistanceKm, buildLevers) : null;
  if (raceStillAhead && closedWeekKm > 0 && isRampDownWeekOn(goal, mondayOf(volumeAnchor), buildLevers)) {
    const pausedAnchor = shiftDaysISO(volumeAnchor, -7);
    const pausedKm = Math.max(
      weekKmBack(pausedAnchor, 0),
      (() => {
        try {
          return getRunCompliance(mondayOf(pausedAnchor))?.actual_km ?? 0;
        } catch {
          return 0;
        }
      })()
    );
    // …and only through a reset the body answered: when the reset week's own running
    // carried harm (its long run followed by a meaningful overnight miss, a rest-grade
    // morning), the build steps off the reset rather than jumping back to the paused
    // level — the same "never pushed through harm" guard the capacity resume below
    // takes (closedWeekRunHarm, running harm only).
    if (
      pausedKm > closedWeekKm &&
      closedWeekKm >= pausedKm * RESET_TAKEN_FRACTION &&
      closedWeekRunHarm(volumeAnchor) == null
    ) {
      anchorKm = pausedKm;
      rationale.push(RESET_RESUME_LINE);
    }
  }

  // The anchor's THIRD read: the longest run the athlete has demonstrated recently,
  // which raises the long-run floor and widens its step ceiling down in the mix.
  // `runState.longest_km_4wk` is a rolling 28-day max ending at the PLAN date, so a
  // 15 km Monday raised the same week's long run from Tuesday morning onward — the
  // week chasing itself again, arriving through the mix rather than through the
  // factor, exactly what the two reads above exist to stop. Same 28-day window,
  // ending at the same anchor day, so all three name one closed week.
  //
  // Injection alone does NOT hold this read out, and that distinction is load-bearing:
  // most callers inject a programState purely to avoid computing it twice (coach.ts's
  // run_plan view hands in the one it already built), and they never meant to name a
  // week by doing so. Keying off `programState` alone gave the Brief, renderRunPlan and
  // every coaching prompt the LIVE longest while the default path held the anchored one
  // — the two surfaces then described the same week differently, a divergence this
  // read created rather than inherited. So the anchored figure is derived either way,
  // and an injected state is honoured only when the caller ALSO named the week with
  // volumeAnchorDate. runComplianceRead is that caller: it computed its state AT the
  // anchor, so the two agree, and callers that genuinely scope a week keep their say.
  // Null when there's no running state to read a longest FROM, so a non-running
  // endurance athlete is left exactly as absent as they were.
  const loggedLongestKm: number | null =
    runState && !(opts?.programState && opts?.volumeAnchorDate)
      ? (() => {
          try {
            const sport = activitySportWhere("activities", RUN_SPORT_PATTERNS);
            // The race is not a training long run: a 21 km race day never sets the
            // ladder the next weeks climb from (race-recovery.ts, the logged efforts).
            const from = isoDaysAgo(volumeAnchor, 27);
            const races = [...raceRunDates(from, volumeAnchor)];
            const row = db
              .prepare(
                `SELECT MAX(distance_km) AS km FROM activities
                  WHERE date >= ? AND date <= ?${races.length ? ` AND date NOT IN (${races.map(() => "?").join(", ")})` : ""}
                    AND (${sport.sql})`
              )
              .get(from, volumeAnchor, ...races, ...sport.params) as any;
            const longest = row?.km != null ? round1(Number(row.km)) : null;
            // Across a race's recovery window the ladder steps off the long run built
            // going INTO the race (eight weeks of it, taken well), never a taper long or
            // a capped shake-out that happens to be the month's longest.
            const built = preRace?.long_km ?? null;
            return built != null && built > (longest ?? 0) ? built : longest;
          } catch {
            return null;
          }
        })()
      : (runState?.longest_km_4wk ?? null);
  // …and the longest the assumed weeks of the same four hold.
  const assumedLongKm = Math.max(
    0,
    ...[0, 1, 2, 3].map((back) => assumedWeeks.get(mondayOf(shiftDaysISO(volumeAnchor, -7 * back)))?.long_km ?? 0)
  );
  const anchorLongestKm = assumedLongKm > (loggedLongestKm ?? 0) ? assumedLongKm : loggedLongestKm;

  // A DIP is a stretch of NIGHTS past the athlete's own line (recoveryDipRead), not the
  // 7-vs-30-day median delta: a median over whatever nights synced moved with one late
  // sync, and a missing night read as a low one. Now a night that never landed neither
  // starts nor ends a dip, a stale series is absent, and the band is their own (never
  // narrower than the 7% HRV band hrvReadsDown pins). Read as of the plan date, capped
  // at today — there are no nights after today to read.
  const nowDate = localDateISO();
  const dip = recoveryDipRead(bodySpeaks ? recovery : null, d <= nowDate ? d : nowDate);
  const hrvDown = dip.hrv;
  const rhrUp = dip.rhr;
  const sleepDown = dip.sleep;
  // Wearable readiness/status weigh in ONLY when present and clearly low/strained — a
  // stale or missing reading changes nothing (absence never gates). Readiness is banded
  // to plain words upstream (readiness_band); a strained/overreaching/unproductive
  // training status is a fatigue tell (detraining is undertraining, not fatigue, so it
  // is deliberately excluded). Both behave like the existing recoveryDown path.
  // Readiness is one reading, so it must be dated the plan day (isReadDayReadiness).
  const readinessFresh = isReadDayReadiness(recovery?.quality?.training_readiness?.latest_date ?? null, d);
  const readinessLow = readinessFresh && (recovery?.recovery?.readiness_band ?? null) === "low";
  const statusFresh = ["fresh", "recent"].includes(String(recovery?.quality?.training_status?.freshness ?? ""));
  const statusWord = String(recovery?.recovery?.training_status ?? "").toLowerCase();
  const statusStrained = bodySpeaks && statusFresh && /strain|overreach|unproductive/.test(statusWord);
  const recoveryDown = hrvDown || rhrUp || sleepDown || readinessLow || statusStrained;
  // (An active recovery week IS the mesocycle's "deload" phase, and nothing else is.)
  const recoveryWeek = programState.recovery_week?.state === "applied";
  // A spike is read TWICE, and either one holds the week (2026-10-04). The live status is
  // a trailing-7-day ratio with no week boundary, so on the week's Monday its window IS
  // the closed week, and by Wednesday it has slid off it: a 35.8 km week after ~21 km
  // ones read "spiking" on Monday (a held week, a short threshold) and "maintaining" on
  // Tuesday (a full build, the whole threshold) with nothing logged in between — one
  // week, two prescriptions, so get_race_build and get_run_plan disagreed by the as-of
  // date alone. The CLOSED week's own spike (the same status, read at the volume anchor)
  // is a property of the week and holds it from every morning; the live read stays as
  // the downward-only brake for a block run inside this week. A caller that injected an
  // anchored programState (with volumeAnchorDate) already reads the anchor.
  const spiking =
    bodySpeaks &&
    (runState?.status === "spiking" ||
      (!!runState &&
        !(opts?.programState && opts?.volumeAnchorDate) &&
        (() => {
          try {
            return runWeekState(volumeAnchor).endurance?.status === "spiking";
          } catch {
            return false;
          }
        })()));
  // The two live status reads are NOT symmetrical, and this is where that is decided.
  //
  // `spiking` is an EVENT — the athlete ran a big block, and the evidence for it is the
  // block itself. It must read current, and it only pulls down, so it stays live.
  //
  // `detraining` is an ABSENCE, and an absence is not evidence until the week that
  // could have contained it has closed. The status comes off a trailing seven days with
  // no week boundary, so on a week whose runs sat late in the PREVIOUS one the window
  // simply empties as the week goes on: nothing logged, nothing changed, and the ask
  // slid 33.3 → 30.1 km from Wednesday. That is the window sliding, not the athlete
  // detraining. So the reduction is gated on what the CLOSED week shows — below the
  // floor where a ratio means anything at all, the drop-off is real and, being read off
  // a week that cannot change, it says the same thing every morning. Above it, the live
  // status is left to every other consumer and simply does not shrink this week.
  const detrainingSag = runState?.status === "detraining" && closedWeekKm < ENDURANCE_CHRONIC_FLOOR_KM;
  // Deliberately the LIVE 28-day longest, not the anchored figure prevLong reads below,
  // and safe here because of where it can reach — not because it doesn't move.
  // raceRamp routes prevLongKm to exactly ONE output, required_long_km; the volume ask
  // (required_km, and so the pull on the factor) is a pure function of the anchored
  // anchorKm and weeks_to_race. That one output reaches the mix only as rampLongCeiling,
  // an UPPER bound, and every bound around it is anchored: the Math.min it sits inside
  // carries prevLong, and the `prevLong * step` cap runs after the raise regardless.
  // That cap is the one that actually binds — route this live read into it and the
  // week grows from its own Monday. So a bigger live longest only loosens something
  // already held tighter, and a smaller one (an old long run aged out of the window)
  // only tightens it: downward-only, exactly like the spike brake.
  const prevLongForRamp = (() => {
    const stateLongest = Number(runState?.longest_km_4wk);
    return Math.max(assumedLongKm, Number.isFinite(stateLongest) && stateLongest > 0 ? stateLongest : 0);
  })();
  // What the running has already DEMONSTRATED (run-capacity.ts): the best closed week of
  // the last few that carried no harm evidence, and the longest recent run taken well.
  // Read only for a dated race still ahead — it shapes the ramp's peak (a new high past
  // it, never a peak below it) and the resume below. Anchored like the volume reads.
  const shownCapacity: DemonstratedRunCapacity | null =
    goal?.is_race && goal.date && raceStillAhead
      ? (() => {
          try {
            return demonstratedRunCapacity(volumeAnchor);
          } catch {
            return null;
          }
        })()
      : null;
  // The build's one new high is stepped off what stood when it OPENED, so a week run as
  // written is never the base of another one (buildOpenCapacity, the ladder's read too).
  const openCapacity =
    shownCapacity && goal
      ? (() => {
          try {
            return buildOpenCapacity(goal, volumeAnchor);
          } catch {
            return null;
          }
        })()
      : null;
  const rampDemonstrated = shownCapacity
    ? {
        week_km: shownCapacity.floor_km,
        long_km: shownCapacity.long_km,
        open_week_km: openCapacity?.week_km ?? null,
        open_long_km: openCapacity?.long_km ?? null,
      }
    : null;
  const rampAt = (anchor: number): RaceRamp | null => {
    try {
      // Whether the race has already HAPPENED is a question about today, and it stays
      // on the live plan date. raceRamp answers it against whatever date it is handed,
      // so anchoring the countdown moved this guard along with it: a race run on the
      // Wednesday still sat after the week's Monday, and for the rest of that week the
      // plan went on publishing a feasibility read and speaking a timeline toward an
      // event the athlete had already run. The countdown belongs to the week; the
      // question of whether there is still a countdown at all belongs to the day.
      if (goal?.date && String(goal.date).slice(0, 10) < d) return null;
      // The ramp reads the calendar as of this week's MONDAY, not the plan date.
      // weeksBetween is Math.ceil(days / 7), so a race that is not a whole number of
      // weeks from Monday ticks DOWN inside the week: 78 days out, needed_build_factor
      // went 1.107 → 1.121 between Monday and Tuesday and the prescribed week grew
      // 33.3 → 33.7 km with nothing logged. The week is planned as a unit, so its
      // countdown belongs to the week too — the tick now lands on the Monday rollover,
      // where a race genuinely does get one week closer, and the ask reads the same from
      // every morning in between. Deliberately mondayOf(d) and NOT volumeAnchorDate:
      // that one is the Sunday BEFORE, which would put the whole timeline a week out.
      return raceRamp(goal, week_start, anchor, prevLongForRamp, null, rampDemonstrated, buildLevers);
    } catch {
      return null;
    }
  };
  let ramp: RaceRamp | null = rampAt(anchorKm);
  // Ground already covered is not lost to one light week. When the closed week ran under
  // the demonstrated floor — a recovery dip, a trip, a cold — the build resumes toward
  // that floor instead of re-climbing from the light week, inside the ACWR ceiling of the
  // last month (capacityResumeKm), so the resumed week never reads as a spike. Not in
  // the taper (it steps down from what was run), not off an empty week, and not when
  // the closed week itself carried harm evidence: capacity is never pushed through harm.
  // The return rule (returnToCapacity): a week that comes back to that floor holds there.
  let returning = false;
  if (maintenanceHold) {
    // Held running has a level of its own: the middle of its last weeks, so one light week
    // is made good, one outlier is not kept up, and a build's old peak is not climbed back to.
    const level = closedWeekKm > 0 ? heldRunLevelKm(week_start) : null;
    if (level != null && anchorKm > level) {
      anchorKm = level;
      ramp = rampAt(anchorKm);
    }
    if (!postRaceResume && level != null && level > anchorKm + 0.05) {
      const resumed = heldResumeKm(
        anchorKm,
        level,
        [3, 2, 1, 0].map((b) => weekKmBack(volumeAnchor, b))
      );
      if (resumed > anchorKm + 0.05 && closedWeekRunHarm(volumeAnchor) == null) {
        anchorKm = resumed;
        ramp = rampAt(anchorKm);
      }
    }
  } else if (
    ramp &&
    !ramp.taper_week &&
    closedWeekKm > 0 &&
    shownCapacity?.floor_km != null &&
    shownCapacity.floor_km > anchorKm + 0.05
  ) {
    const back = returnToCapacity(
      anchorKm,
      shownCapacity.floor_km,
      [3, 2, 1, 0].map((b) => weekKmBack(volumeAnchor, b)),
      ENDURANCE_CHRONIC_FLOOR_KM
    );
    const resumed = back.km;
    const closedWeekHarm = resumed > anchorKm + 0.05 ? closedWeekRunHarm(volumeAnchor) : null;
    if (resumed > anchorKm + 0.05 && closedWeekHarm == null) {
      anchorKm = resumed;
      returning = back.returns;
      ramp = rampAt(anchorKm);
      const resetLine = rationale.indexOf(RESET_RESUME_LINE);
      if (resetLine >= 0) rationale.splice(resetLine, 1);
      rationale.push(
        pickDayVariant(RUN_CAPACITY_RESUME_VARIANTS, week_start, "run-capacity-resume")(weekWords(shownCapacity.floor_km))
      );
    }
  }
  // A bigger recent week the capacity read set aside is said in plain words: which one,
  // why, and the week the build climbs from instead (run-capacity.ts). Not in the taper,
  // where the build no longer climbs from anything.
  if (ramp && !ramp.taper_week && !maintenanceHold && shownCapacity?.set_aside.length) {
    const setAside = capacitySetAsideLine(shownCapacity, week_start, units);
    if (setAside) rationale.push(setAside);
  }
  // A reset week roughly every 4th. With a dated race the ramp owns the cadence — it
  // counts down to the start line, and the race ladder labels its weeks from the same
  // count, so the plan never calls "build" the week the ladder calls "down". The
  // lifting block's week index is the fallback only when there is no race to count to.
  const downWeek = !chosenCut && !maintenanceHold && (ramp ? ramp.down_week : ord % 4 === 0);
  // The taper belongs to the WEEK too, and with a dated race the ramp owns it: the
  // final taper week and race week, counted in calendar weeks to the race's own
  // Monday. The goal's phase is ceil(days/7) off the plan DATE, so for a Sunday race
  // it flipped the peak week to "taper" on its own Sunday — the peak long run's day —
  // and tapered the week before race week at the race-week depth. The phase stays the
  // fallback with no ramp to count to (a short race).
  const taper = ramp ? ramp.taper_week : phase === "taper";

  let factor = 1.1; // default ~10% build
  // Whether this week's factor came from the ORDINARY build path. Every other branch
  // below is a protective reduction (taper, deload, recovery-down, a mileage spike, a
  // scheduled down week) or a deliberate hold while the base rebuilds, and a learned
  // personal default must never be able to undo one of those. Only the plain build is
  // eligible to be nudged upward.
  let standardBuild = false;
  // The week is held running (run-hold.ts) and no brake owns the sentence.
  let holdSays = false;
  if (taper) {
    // The ramp's taper shape when there is one (the final taper week ~0.7 of the peak,
    // race week ~0.45 of the week before it); the flat race-week cut otherwise.
    factor = ramp && anchorKm > 0 ? ramp.required_km / anchorKm : 0.55;
    rationale.push(
      ramp && ramp.weeks_to_race_week >= 2
        ? // Only a two-week taper (a marathon's own, or a lesson from the last race) reaches here.
          "Two weeks out — the taper starts here, easing volume a touch so the legs arrive fresh; the long run comes down with it."
        : ramp && ramp.weeks_to_race_week === 1
          ? "The week before race week — trimming volume by about a third so the legs arrive fresh; the long run comes down with it."
          : "Race week — tapering volume right down so you arrive fresh."
    );
  } else if (recoveryWeek) {
    factor = 0.8;
    rationale.push("Recovery week is active — keeping the running rhythm with less volume and easy aerobic work.");
  } else if (recoveryDown) {
    // A dip EASES the week (~10%). It never makes a scheduled reset week bigger — the
    // reset's own 0.8 stands when both apply — and it never re-shapes the week beyond
    // that trim (see supportingConstrained and the long-run hold below).
    factor = downWeek ? 0.8 : 0.9;
    const bits: string[] = [];
    if (hrvDown || rhrUp || sleepDown) bits.push("sleep / HRV / resting HR");
    if (readinessLow) bits.push("this week's readiness is reading low");
    if (statusStrained) bits.push(`your watch reads training as ${statusWord}`);
    rationale.push(
      `Recovery's down this week (${bits.join("; ")}) — easing volume and keeping it gentle. ` +
        pickDayVariant(RUN_VOLUME_RECOVERY_UNLOCK, week_start, "run_volume:recovery_unlock")
    );
  } else if (downWeek) {
    factor = DOWN_WEEK_FRACTION;
    rationale.push("Scheduled down week — a lighter reset before the next build.");
  } else if (postRaceResume) {
    // A week after the race holds the resumed level (said above), no step on top of it.
    holdSays = maintenanceHold;
    factor = 1.0;
  } else if (spiking) {
    // The one input allowed to move a week from inside it, and only DOWNWARD: the live
    // arm of `spiking` is a trailing-7-day acute read with no week boundary, so a big
    // block run on Monday flips it on Tuesday and this week's ask shrinks. That is a
    // safety brake reading the load as it is NOW: 1.0 is the smallest build factor an
    // unprotected week can take, so it can only ever hold the week where it is or hand
    // off to a protective branch above. Its anchored arm (the closed week's own spike,
    // see `spiking` above) is what keeps the window sliding off last week from LIFTING
    // the hold mid-week. (Its opposite number, the detraining sag, is anchored too —
    // see detrainingSag above.)
    factor = 1.0;
    rationale.push("Mileage jumped recently — holding it here to let it absorb before adding more.");
  } else if (chosenCut) {
    factor = 1.0;
    rationale.push(pickDayVariant(RUN_CHOSEN_CUT_VARIANTS, week_start, "run-chosen-cut"));
  } else if (maintenanceHold) {
    // Said once the week has its size (below).
    holdSays = closedWeekKm > 0;
    factor = 1.0;
    if (!holdSays) rationale.push("Rebuilding the base back gently — steady, not a jump.");
  } else if (returning) {
    // Back at the level already run well (said above); the next step is next week's.
    factor = 1.0;
  } else if (detrainingSag && !runCut) {
    factor = 1.0;
    rationale.push("Rebuilding the base back gently — steady, not a jump.");
  } else {
    standardBuild = true;
    // A gentler weekly climb learned from the last race (build_step) caps the ordinary
    // ~10% step too, not only the race's pull.
    if (buildStepCeiling < factor) {
      factor = buildStepCeiling;
      rationale.push(
        "Building gently — a smaller step on last week than the usual 10%, the climb your last race build showed suits you."
      );
    } else {
      rationale.push(ORDINARY_BUILD_LINE);
    }
  }

  // --- the race, pulling ---
  // Everything above is REACTIVE: it reads what happened and steps off it. That is
  // the right floor and a poor ceiling — a dated race with a distance has a
  // destination, and a 10% step off a thin week arrives at race day nowhere near it.
  // The ramp offers the next reachable step; the blend below lets it PULL the factor
  // up, and only that.
  //
  // Three hard rules, all about not turning a goal into a quota:
  //   • only on an ordinary build week. Every other branch above is a protective
  //     reduction or a deliberate hold, and a race on the calendar is never a reason
  //     to undo one — safety states are final, exactly as they are for the learned
  //     modifier below.
  //   • the ask comes from the ramp's CONSTRAINED trajectory, so it is by
  //     construction one safe step from what the athlete is already doing. The ideal
  //     arrival curve never reaches the prescription; it only informs the sentence.
  //   • never past the sustainable ceiling. Belt and braces — the constrained ask
  //     already cannot exceed it.
  // A dated race the athlete put a TIME on — the difference between "I'd like to do
  // this event" and "I'd like to run it in 1:50". The time is what makes the mileage
  // a requirement rather than a preference, so it is what unlocks the ramp's pull,
  // the lower quality bar, and the honest word when the two disagree.
  const raceTarget = !!(goal?.is_race && goal.phase !== "past" && String(goal.target ?? "").trim());
  // Safety states are final, exactly as for the learned modifier below: an
  // endurance-limiting health flag stands whether or not it is certain. firmHold is
  // caught by the 0.9 cap afterwards, but softHold caps nothing — without this an
  // uncertain hold would be contradicted in the same breath by a race pull stepping
  // the build 1.10 → 1.12.
  //
  // Two more states suppress the pull the same way, and for the same reason a taper or
  // a health hold does — the week already has as much on it as it should:
  //   • the running legs are still SATURATED with recent work (E). The reactive floor
  //     stands; the race simply doesn't get to add to it this week.
  //   • the LIFTING block is in its intensification or realization weeks (F). The base
  //     plan is untouched, exactly as on a non-standard-build week; only the extra
  //     stretch is withheld.
  // Leg load speaks first when both apply: it's the one that describes tissue rather
  // than a calendar, and one sentence is enough.
  let raceStepLine: string | null = null;
  if (ramp && standardBuild && anchorKm > 0 && !softHold) {
    const pull = ramp.required_km / anchorKm;
    if (pull > factor && legsSaturated) {
      rationale.push(pickDayVariant(LEG_LOAD_PULL_DEFER_VARIANTS, d, "run-pull-leg-load")(legLoadPhrase));
      legLoadSaid = true;
    } else if (pull > factor && strengthPeaking) {
      rationale.push(
        pickDayVariant(
          STRENGTH_PEAK_PULL_DEFER_VARIANTS,
          d,
          "run-pull-strength-peak"
        )(block?.phase === "realization" ? "peak" : "heaviest")
      );
    } else if (pull > factor) {
      factor = Math.min(buildStepCeiling, pull);
      raceStepLine = `Stepping up a touch more than the usual 10% — ${goal?.event ? String(goal.event).slice(0, 60) : "your race"} is ${ramp.weeks_to_race} week${ramp.weeks_to_race === 1 ? "" : "s"} out, and this is the biggest step that still sits inside a safe build.`;
      rationale.push(raceStepLine);
    }
  }

  // Personal response: a LEARNED run-volume step bends the weekly build multiplicatively.
  // never_overrides (injury/clinical/lean_safe) are untouched. Injectable for tests;
  // otherwise read from what_works_for_you.
  //
  // EASING is unconditional — a learned "you aren't absorbing this" applies on any kind
  // of week, and is capped at the current factor so it can only ever reduce.
  //
  // ACCELERATING composes with, and never bypasses, the gating above: it applies ONLY on
  // an ordinary build week (`standardBuild` — so a taper, deload, recovery-down week,
  // mileage spike, scheduled down week or detraining rebuild is untouchable), and only
  // when no endurance-limiting health flag is standing. The firm-hold cap below still
  // runs afterwards and still takes the minimum, so the health path remains the final
  // word either way. The absolute ceiling keeps even a fully earned acceleration inside
  // one conservative weekly step: 1.1 × 1.05 would be a ~15.5% jump, and the whole
  // reason this lever is capped at 1.05 upstream is that mileage is where a jump costs
  // bone and tendon rather than a missed rep.
  const runModifier =
    opts?.responseModifier === undefined
      ? (() => {
          try {
            return personalResponseModifierFor("run_volume_step");
          } catch {
            return null;
          }
        })()
      : opts.responseModifier;
  // Held running takes no step, so there is none to ease: easing it week after week would
  // walk the hold down to nothing.
  if (runModifier && runModifier.scale < 1 && !maintenanceHold) {
    const eased = applyPersonalResponseModifier({
      base: factor,
      modifier: runModifier,
      min: Math.min(0.5, factor),
      max: factor,
    });
    if (eased < factor) {
      factor = eased;
      rationale.push(
        "Easing the weekly build a touch — your own recent results point to a more conservative volume step. " +
          pickDayVariant(RUN_VOLUME_LEARNED_EASE_UNLOCK, week_start, "run_volume:learned_ease_unlock")
      );
    }
  } else if (runModifier && runModifier.scale > 1 && standardBuild && !firmHold && !softHold) {
    const accelerated = applyPersonalResponseModifier({
      base: factor,
      modifier: runModifier,
      min: factor,
      // A gentler climb learned from the last race (build_step) is the ceiling here too,
      // or the week would out-climb the ladder that walks at that step.
      max: Math.min(MAX_WEEKLY_BUILD_FACTOR, buildStepCeiling),
    });
    if (accelerated > factor) {
      factor = accelerated;
      rationale.push(
        "Nudging the weekly build up a little — you've been absorbing the prescribed mileage cleanly for a while now."
      );
    }
  }

  // A firm endurance-limiting directive caps the build (never below an already-lower
  // taper/recovery factor); an uncertain one only softens the quality decision below.
  if (firmHold) {
    factor = Math.min(factor, DIRECTIVE_HOLD_FACTOR);
    rationale.push(
      `${cap1(holdMarkerPhrase(firmHold))} — easing volume and keeping every run easy (from your health flags).`
    );
  } else if (softHold) {
    rationale.push(
      `A health flag is worth respecting for now (${holdMarkerPhrase(softHold)}) — keeping the hard session out while it settles.`
    );
  }

  let weeklyKm = Math.max(6, round1(anchorKm * factor));
  // The step must also sit inside what the last month of running supports: a week the
  // engine prescribes never reads as a spike to the engine's own brake the Monday
  // after (`acwrCeilingKm` — the four closed weeks before this one, the same weeks
  // next Monday's spike read will divide by). Downward-only, and never below the level
  // the week steps off, so it can trim a build but never turn it into a reduction.
  // Anchored like the volume reads: the closed weeks ending `volumeAnchor`.
  const acwrCeiling = acwrCeilingKm(
    [3, 2, 1, 0].map((b) => weekKmBack(volumeAnchor, b)),
    ENDURANCE_CHRONIC_FLOOR_KM
  );
  if (acwrCeiling != null && weeklyKm > Math.max(anchorKm, acwrCeiling) + 0.05) {
    weeklyKm = Math.max(6, round1(Math.max(anchorKm, acwrCeiling)));
    if (raceStepLine) rationale.splice(rationale.indexOf(raceStepLine), 1);
    if (!chosenCut && !maintenanceHold) rationale.push(pickDayVariant(RUN_ACWR_CEILING_VARIANTS, week_start, "run-acwr-ceiling"));
  }
  // ONE WALK: with a race to count to, an ordinary build week IS the ladder's rung. The race
  // used only to pull the week up; nothing stopped a ~10% step every week, so a plan run as
  // written climbed far past the peak it showed. The rung is raceRamp's own ask, already
  // held to the peak target, and never under the level the week steps off. Only down.
  if (ramp && standardBuild && !taper) {
    const rung = Math.max(anchorKm, Math.min(ramp.required_km, ramp.peak_target_km));
    if (weeklyKm > rung + 0.05) {
      weeklyKm = Math.max(6, round1(rung));
      if (raceStepLine && rationale.includes(raceStepLine)) rationale.splice(rationale.indexOf(raceStepLine), 1);
      // Said in place of "about a 10% step" once the rung is clearly smaller than that.
      const ordinary = rationale.indexOf(ORDINARY_BUILD_LINE);
      if (ordinary >= 0 && rung < anchorKm * 1.08) {
        rationale[ordinary] =
          rung <= anchorKm * 1.01
            ? pickDayVariant(RUN_RACE_HOLD_VARIANTS, week_start, "run-race-hold")(weekWords(rung))
            : pickDayVariant(RUN_RACE_RUNG_VARIANTS, week_start, "run-race-rung");
      }
    }
  }
  // A peak-week ceiling learned from the last race (build-levers.ts) stops the climb
  // there — the same ceiling the ramp and the ladder hold (capWeekToPeakKm): never past
  // it, and never a cut under the week it steps off. Not in the taper (it steps down).
  if (leverPeakCapKm != null && !taper && weeklyKm > leverPeakCapKm + 0.05) {
    const capped = Math.max(6, capWeekToPeakKm(anchorKm, weeklyKm, leverPeakCapKm));
    if (capped < weeklyKm - 0.05) {
      weeklyKm = capped;
      if (raceStepLine && rationale.includes(raceStepLine)) rationale.splice(rationale.indexOf(raceStepLine), 1);
      rationale.push(
        leverPeakCapKm === round1(buildLevers?.sizing?.weekly_cap_km ?? 0)
          ? `Holding the week near ${weekWords(leverPeakCapKm)} — the room you said your week has for running.`
          : `Holding the week near ${weekWords(leverPeakCapKm)} — the biggest week your last race build showed suits you.`
      );
    }
  }

  // A week still ahead IS its rung on the ladder, whoever asks. What eases a week (a recovery
  // week, a dip, a flag, the days after a race) still does, and never lifts it past the rung.
  let rungEased = recoveryWeek || recoveryDown || spiking || !!firmHold || postRaceResume;
  const rung = projection?.rung ?? null;
  if (rung) weeklyKm = rungEased ? Math.min(weeklyKm, rung.km) : rung.km;
  // Weight coming off faster than the lean-safe pace is no time for the biggest week yet: the
  // week stops at the biggest one already run. Read at the week's own Monday, like its volume.
  let fastLossLongKm: number | null = null;
  if (bodySpeaks && !taper) {
    const covered = demonstratedRunCapacity(volumeAnchor);
    const assumed = [...assumedWeeks.values()];
    const biggestKm = Math.max(covered.best_week_km ?? 0, ...assumed.map((w) => w.km));
    const readAt = volumeAnchor < nowDate ? volumeAnchor : nowDate;
    if (biggestKm > 0 && weeklyKm > biggestKm + 0.05 && losingFasterThanLeanSafe(readAt)) {
      weeklyKm = Math.max(6, round1(biggestKm));
      rungEased = true;
      fastLossLongKm = Math.max(covered.long_km ?? 0, ...assumed.map((w) => w.long_km ?? 0)) || null;
      for (const line of [raceStepLine, ORDINARY_BUILD_LINE, ...RUN_RACE_RUNG_VARIANTS]) {
        const at = line ? rationale.indexOf(line) : -1;
        if (at >= 0) rationale.splice(at, 1);
      }
      rationale.push(pickDayVariant(RUN_FAST_LOSS_VARIANTS, week_start, "run-fast-loss")(weekWords(weeklyKm)));
    }
  }

  // --- run-day count ---
  let runDays =
    goal?.weekly_sessions && goal.weekly_sessions > 0
      ? Math.min(6, Math.max(2, Math.round(goal.weekly_sessions)))
      : weeklyKm >= 35
        ? 5
        : weeklyKm >= 20
          ? 4
          : 3;
  if (recoveryDown && runDays > 3) runDays -= 1; // one fewer run when run-down
  // A supporting race is deliberately minimum-effective-dose: it may add a
  // temporary easy + quality + long shape, but it cannot silently turn a
  // strength/muscle-first athlete into a high-frequency runner. The time target
  // itself never earns extra sessions. Recovery/deload/health-constrained weeks
  // fall to two intentions rather than creating catch-up work — unless the
  // athlete named the weekdays. A stated run day stays on the calendar and the
  // hard session becomes easy; dropping it would erase a day they asked to keep.
  //
  // A recovery DIP is not one of those weeks. It already eases the volume through its
  // own factor and keeps a short quality set on the quality day (trimmedWeek below);
  // folding it in here as well stacked a two-thirds volume cut on top of that and
  // collapsed the long run — a dip must stay a bounded trim, never a second structure.
  // FRESH STRAIN is: a low readiness reading dated the plan day, or the watch reading
  // the training as strained/overreaching while that status is current. Those are real,
  // present signals — not a median over whatever nights synced — so they keep the
  // supporting role's constrained week (the hard session sits out). The long run under
  // them stays bounded (see freshStrainLongFloor below), never a collapse.
  const freshStrain = readinessLow || statusStrained;
  const supportingConstrained =
    trainingIntent.endurance_role === "supporting" && (recoveryWeek || !!firmHold || !!softHold || freshStrain);
  const namedRunCalendar = !!statedSchedule?.days.length;
  if (trainingIntent.endurance_role === "supporting") {
    // A stated calendar's ordinary week is the days it names: a two-run week is never
    // charged for a third run it does not have.
    const normalSupportingDays = Math.min(
      runDays,
      3,
      namedRunCalendar ? (weekMove?.standing_days.length || statedSchedule?.days.length || 3) : 3
    );
    runDays = Math.min(runDays, supportingConstrained && !namedRunCalendar ? 2 : 3);
    // Named days stay, but the missing quality session must not restore its
    // mileage. Ease volume as a two-run week whether or not Thursday remains.
    const constrainedVolumeDays = supportingConstrained
      ? Math.min(namedRunCalendar ? 2 : runDays, normalSupportingDays)
      : runDays;
    if (supportingConstrained && normalSupportingDays > constrainedVolumeDays) {
      weeklyKm = Math.max(6, round1(weeklyKm * (constrainedVolumeDays / normalSupportingDays)));
    }
    rationale.push(
      supportingConstrained
        ? namedRunCalendar
          ? "Running is supporting the higher durable priorities, so this constrained week keeps the days you named and eases them — the hard session sits out, nothing extra gets piled on."
          : "Running is supporting the higher durable priorities, so this constrained week stays at two useful runs with volume reduced too — nothing gets concentrated into catch-up mileage."
        : maintenanceHold
          ? "Running is supporting the higher durable priorities, so the week stays at three runs at most."
          : "Running is supporting the higher durable priorities, so the race build stays at a minimum-effective three runs."
    );
    // Two of the athlete's own settings disagreeing, said out loud. A dated race with
    // a TIME on it wants more running than a supporting role allows, and the caps
    // above have just followed the role. Naming which one won is the whole point —
    // silently honouring one of two contradictory asks is how a plan stops making
    // sense to the person reading it. The caps themselves are untouched.
    if (raceTarget && !maintenanceHold) rationale.push(pickDayVariant(RACE_VS_SUPPORTING_VARIANTS, d, "run-race-vs-supporting"));
  }

  if (statedSchedule?.days.length) {
    // A one-week move does not shrink the week: a run already done on another day still
    // counts toward it, so the count is the STANDING week's (or the moved one's, when the
    // athlete named more days this week). Every protective cap above still stands.
    runDays = Math.min(
      runDays,
      weekMove ? Math.max(weekMove.standing_days.length, statedSchedule.days.length) : statedSchedule.days.length
    );
  }
  // A quality day the athlete named in this week's move is their word that the week
  // carries one — it answers the three-run arm below, never the protective ones.
  const movedQualityNamed = !!weekMove && !!statedSchedule?.days.some((day) => day.kind === "quality");

  // --- quality session: include unless we're protecting recovery / tapering hard / very thin base ---
  // The thin-base bar drops for a runner with a dated race and a time on it: at 10–12
  // km/wk a single quality session is the difference between arriving trained and
  // arriving merely rested, and holding it back until 12 km/wk was a rule written for
  // an athlete with nowhere in particular to be.
  const baseTooThin = weeklyKm < (raceTarget ? 10 : 12);
  // A TRIMMED week — the ramp's reset, the spike brake, a recovery dip — trims VOLUME,
  // not necessarily intensity. It used to drop the quality session outright (a spike or
  // a dip) or keep it whole (a reset), both decided on Monday. Now the quality day keeps
  // a SHORT stimulus (shortQualitySpec) and that morning decides whether it runs
  // (runDayIntensity): green keeps it, anything less makes the day easy. The protective
  // structure stays whole: an applied recovery week, a health flag, a thin base, fewer
  // than three runs, and a taper that is also spiking or dipping keep no quality at all.
  const trimmedWeek = downWeek || spiking || recoveryDown;
  // A constrained supporting week keeps the hard session out (its stated days stay, eased).
  // A race week on a stated calendar with no day to put a hard session on has none to size:
  // sized and then left off the card, it took its kilometres from a small week and handed a
  // bigger one an easy run too many, so the week run was never the week the build asked for.
  const qualityHasDay =
    !ramp ||
    !statedSchedule?.days.length ||
    qualitySlotFromSchedule(statedSchedule, placesLong ? staticLongSlot : 0) != null;
  const includeQuality =
    qualityHasDay &&
    !recoveryWeek &&
    !baseTooThin &&
    (runDays >= 3 || movedQualityNamed) &&
    !softHold &&
    !supportingConstrained &&
    !(taper && (recoveryDown || spiking));
  const shortQuality = includeQuality && trimmedWeek && !taper;
  // The athlete's STATED quality session (endurance_schedule.quality) replaces the phase
  // rotation — everything above still decides whether quality runs at all. Race week
  // keeps the engine's own light touch: the stated session is training, and race week
  // has none left to do.
  const statedQuality = statedSchedule?.quality ?? null;
  const raceDateAhead = goal?.is_race && goal.date ? String(goal.date).slice(0, 10) : null;
  const raceSlotAhead = raceDateAhead ? daysBetweenISO(raceDateAhead, week_start) : null;
  const raceWeekAhead = raceSlotAhead != null && raceSlotAhead >= 0 && raceSlotAhead <= 6;
  const statedQualityApplies = !!statedQuality && !raceWeekAhead;
  let qualityType: "tempo" | "threshold" | "vo2" | "hills" | null = null;
  if (includeQuality && statedQualityApplies && statedQuality) {
    // Said once the session is sized (below), with its numbers.
    qualityType = statedQuality.type;
  } else if (includeQuality) {
    const pool = QUALITY_BY_PHASE[phase] ?? QUALITY_BY_PHASE.standing;
    qualityType = pool[ord % pool.length];
    // Base with no quality at all yet → make sure the first quality is gentle (tempo).
    if (!runState?.has_quality && phase !== "sharpen" && phase !== "build")
      qualityType = pool.includes("tempo") ? "tempo" : qualityType;
    rationale.push(
      shortQuality
        ? pickDayVariant(SHORT_QUALITY_KEPT_VARIANTS, week_start, "run-short-quality")(qualityType)
        : runState?.has_quality
          ? `Rotating in a ${qualityType} session — varying the hard stimulus keeps progress honest.`
          : "It's been all one pace lately — adding a single quality session to lift your ceiling."
    );
  } else if (recoveryWeek) {
    rationale.push("Skipping quality during the recovery week — keep every run in easy Z2.");
  } else if (recoveryDown) {
    rationale.push("Skipping the hard session this week — all easy aerobic while you recover.");
  } else if (baseTooThin) {
    rationale.push("Base is still thin — keeping every run easy until aerobic volume is established.");
  }

  // --- distance distribution ---
  // A lone easy day with no quality beside it is recovery: 5–7 km, never a second long
  // run (recoveryEasyCapKm). Beside a quality session it carries the week's aerobic
  // volume instead, and its cap scales (easyRunCapKm) — see the easy caps below.
  const easyCount = Math.max(1, runDays - (noLongScheduled ? 0 : 1) - (qualityType ? 1 : 0));
  // Long run ~32–38% of weekly volume, but never a >10% jump on the recent longest.
  // Read at the anchor, not the plan date — the fourth member of the same family. Its
  // average_km caps the easy runs on the supporting-constrained arm, so read live it
  // let a 15 km Monday lift Wednesday's easy run and the week's total with it: the same
  // self-anchoring as the volume halves, just arriving through the easy end of the mix.
  const recentDose = supportingConstrained ? recentRunDose(volumeAnchor) : null;
  const stateLongest = Number(anchorLongestKm);
  const recentLongest = Number(recentDose?.longest_km);
  const prevLong =
    Number.isFinite(stateLongest) && stateLongest > 0
      ? stateLongest
      : Number.isFinite(recentLongest) && recentLongest > 0
        ? recentLongest
        : 0;
  // A demonstrated long run is a FLOOR, not just a ceiling.
  //
  // The share-of-the-week rule alone reads an athlete's capacity off their weekly
  // total, which is exactly wrong for someone whose weeks are thin but whose legs
  // have already carried 9 km comfortably: 0.35 × 14 km prescribes a 4.9 km "long
  // run" to a person who ran nearly twice that last Sunday, and then the plan looks
  // like it was not watching. What the athlete has actually done is the better
  // evidence, so it sets the floor — bounded above by the race's own curve, so this
  // never turns one big day into a standing demand.
  //
  // The raise applies only when nothing protective is standing: a recovery/deload/
  // taper week or a health hold owns the long run outright, and a past long run is
  // not a reason to spend one during any of them.
  //
  // A recovery DIP is not on that list. It holds the long run a clear step UNDER the
  // demonstrated longest (the down-week / spike hold below), never collapses it to a
  // share of an eased week: sized off the week, a dip turned a demonstrated long run
  // into an easy-run-length one, and one late sync was enough to do it.
  //
  // Saturated running legs suppress it too, and for exactly the same reason: what the
  // athlete has demonstrated is still true, it just isn't a good week to spend it. The
  // deferral is honest and temporary — the floor comes back the moment the legs do.
  // Fresh strain (readinessLow / statusStrained) suppresses the raise too — not the week
  // to reach for the demonstrated longest — but, unlike a recovery week or a hold, it
  // keeps a bounded floor under the long run (freshStrainLongFloor, below).
  const protectiveSuppression = taper || recoveryWeek || !!firmHold || !!softHold || freshStrain;
  const longSuppressed = protectiveSuppression || legsSaturated;
  if (legsSaturated && !protectiveSuppression && prevLong > 0) {
    rationale.push(pickDayVariant(LEG_LOAD_LONG_DEFER_VARIANTS, d, "run-long-leg-load")(legLoadPhrase));
    legLoadSaid = true;
  }
  // The ramp's long-run curve is usable as a ceiling only when the ramp could see
  // the same demonstrated long the plan can. Seeded blind (no 4-week longest in the
  // endurance state) it would cap a real long run against an invented one.
  const rampLongCeiling = ramp && (prevLongForRamp > 0 || prevLong <= 0) ? ramp.required_long_km : null;
  // What the athlete has already shown a hard session can hold, read at the volume
  // anchor (the closed week) so the stated session is sized the same every morning.
  const statedEvidence =
    qualityType && statedQualityApplies ? statedQualityEvidence(volumeAnchor, !!runState?.has_quality) : null;
  // The athlete's word outranks the evidence holds (statedQualityAuthority): an open,
  // harm-free push stance, or stated work within a step of a hard run on record.
  //
  // The authority is read AT THE QUALITY DAY'S OWN DATE (its three days before it), never
  // at the as-of morning: a week's prescription is a property of the week, so a harm day
  // that falls outside Thursday's own window must not hold Thursday's session on a Monday
  // read and release it on a Wednesday one. Days not yet lived carry no harm evidence and
  // are re-read once they are; a quality day already behind `d` keeps today's read; the
  // morning's own runDayIntensity read still has the final say on the day itself.
  const statedQualitySlot = statedSchedule?.days.length
    ? (() => {
        const named = statedSchedule.days.find((day) => day.kind === "quality");
        return named ? dowToDayNumber(named.dow) : qualitySlotFromSchedule(statedSchedule, staticLongSlot);
      })()
    : null;
  const statedQualityDate = statedQualitySlot != null ? shiftDaysISO(week_start, statedQualitySlot - 1) : null;
  const authorityDate = statedQualityDate && statedQualityDate > d ? statedQualityDate : d;
  const statedAuthority =
    !!qualityType && statedQualityApplies && !!statedQuality
      ? statedQualityAuthority(statedQuality, phase, statedEvidence, authorityDate)
      : false;
  // A week trimmed ONLY by the spike brake (no reset, no recovery dip) trims its VOLUME —
  // the ACWR ceiling stands in the week's km and the session must still fit its room —
  // but its short set is an evidence hold, not a protective one: under the stated
  // session's authority the session runs whole, and the morning still has its say.
  //
  // A session the athlete stated FOR THIS WEEK (a one-week move's `quality`) runs whole
  // through a down/reset week and through the spike brake alike: they asked for it this
  // week. A recovery dip still shortens it, the protective weeks still drop it
  // (includeQuality), the evidence hold inside statedQualitySession still applies, and the
  // morning still decides. Through a spike the week's room still bounds it (the ACWR
  // ceiling is in the week's km); through a down week only, the room is the session's own
  // — the trim lands on the other runs.
  const weekStatedQuality = !!weekMove?.quality_stated && statedQualityApplies;
  const weekStatedThroughTrim = shortQuality && (downWeek || spiking) && !recoveryDown && weekStatedQuality;
  const statedThroughSpike =
    (shortQuality && spiking && !downWeek && !recoveryDown && statedAuthority) || weekStatedThroughTrim;
  const roomBounds = !(weekStatedThroughTrim && !spiking);
  const sizeStated = (dose: "full" | "short" | "taper") =>
    qualityType && statedQualityApplies && statedQuality && statedEvidence
      ? statedQualitySession({
          stated: statedQuality,
          phase,
          dose,
          zones,
          hrModel,
          // Inside the week like any quality session: at most its share of the week,
          // with the long run's floor and each easy run's 3 km left standing.
          ceilingKm: roomBounds
            ? round1(
                Math.min(
                  weeklyKm * STATED_QUALITY_WEEK_SHARE_MAX,
                  weeklyKm - easyCount * 3 - (noLongScheduled ? 0 : weeklyKm * STATED_QUALITY_LONG_FLOOR_SHARE)
                )
              )
            : null,
          capacityKm: statedEvidence.capacityKm,
          firstInAWhile: statedEvidence.firstInAWhile,
          date: week_start,
          authoritative: statedAuthority,
        })
      : null;
  let statedSession = sizeStated(statedThroughSpike ? "full" : shortQuality ? "short" : taper ? "taper" : "full");
  // Whole, it cannot fit the trimmed week's room: the week's own short set, as before.
  if (statedThroughSpike && statedSession && "unfit" in statedSession) statedSession = sizeStated("short");
  // The quality day's dose as it will run: the week's trim, unless the stated session
  // ran whole through a spike-only trim above.
  const qualityShort =
    shortQuality && !(statedSession && !("unfit" in statedSession) && statedSession.stated.dose === "full");
  // A stated session that cannot fit this week at all leaves the engine's own answer.
  const statedUnfit = statedSession && "unfit" in statedSession ? statedSession : null;
  const q: (ReturnType<typeof qualitySpec> & { stated?: StatedQualityRx }) | null = qualityType
    ? statedSession && !("unfit" in statedSession)
      ? statedSession
      : shortQuality
        ? shortQualitySpec(qualityType, zones, hrModel)
        : qualitySpec(qualityType, phase, zones, round1(weeklyKm * 0.18), hrModel)
    : null;
  if (statedUnfit) rationale.push(statedUnfit.line);
  if (q?.stated) {
    const sq = q.stated;
    if (sq.held) rationale.push(sq.held.line);
    else if (sq.dose === "short")
      rationale.push(
        pickDayVariant(SHORT_QUALITY_KEPT_VARIANTS, week_start, "run-short-quality")(STATED_QUALITY_WORDS[sq.type])
      );
    else if (weekStatedThroughTrim)
      rationale.push(
        pickDayVariant(
          WEEK_STATED_QUALITY_WHOLE_VARIANTS,
          week_start,
          "run-week-stated-quality"
        )(statedSessionWords(sq))
      );
    else
      rationale.push(
        pickDayVariant(STATED_QUALITY_KEPT_VARIANTS, week_start, "run-stated-quality")(statedSessionWords(sq))
      );
    if (sq.warm_cool_default && sq.warm_up_km === sq.cool_down_km)
      rationale.push(
        pickDayVariant(
          STATED_QUALITY_DEFAULT_AROUND_VARIANTS,
          week_start,
          "run-stated-quality-around"
        )(kmWords(sq.warm_up_km))
      );
  }
  const qualityKm = q?.distance ?? 0;
  // What the week has left for a long run once the other runs have taken their
  // minimum useful distance. The raise must fit INSIDE the weekly step, not on top
  // of it: an easy run has a floor of 3 km, so a long run that eats the whole week
  // pushes the prescribed total past the ceiling the build factor just enforced —
  // which would be the mileage spike the whole cap exists to prevent, arriving
  // through the mix instead of through the factor.
  const longRoomKm = round1(weeklyKm - qualityKm - easyCount * 3);
  // A taper with a race to count to takes the race curve's own taper long run (the
  // final taper week ~55% of the long-run peak, race week ~30%) — the rung the ladder
  // shows — rather than a share of a week that is itself shrinking.
  const rampTaperLong = taper && ramp ? ramp.required_long_km : null;
  let longKm = rampTaperLong ?? round1(weeklyKm * (taper ? 0.3 : LONG_RUN_BASE_SHARE));
  // Whether the demonstrated longest was taken WELL (harmEvidenceOnDay clears its day)
  // — asked at most once, and only by the two branches below that can use it.
  let longestTakenWell: boolean | null = null;
  const shownLongTakenWell = (): boolean => (longestTakenWell ??= longestRunTakenWell(volumeAnchor));
  if (prevLong > 0 && !longSuppressed) {
    // The raise reaches the race curve's own next long run — one safe step past the
    // demonstrated longest — on an ordinary build week when that longest was taken
    // well. Holding it at the longest already run left the ladder's long-run rung a
    // number the engine never prescribed. A reset or a spike week, or a longest the
    // body paid for, keeps the old ceiling: the demonstrated distance itself.
    const stepsPastShown =
      rampLongCeiling != null &&
      rampLongCeiling > prevLong &&
      !downWeek &&
      !spiking &&
      !recoveryDown &&
      shownLongTakenWell();
    const raiseCeiling = stepsPastShown ? (rampLongCeiling as number) : Math.min(prevLong, rampLongCeiling ?? prevLong);
    const raised = Math.min(raiseCeiling, Math.max(longKm, longRoomKm));
    longKm = round1(Math.max(longKm, raised));
  }
  // A single step above the demonstrated longest, and never more than a bit over half
  // the week — the raise must not manufacture a week that is one enormous day. The
  // step widens to 1.15 only on the weeks the raise can happen at all; a protected
  // week keeps the tighter 1.1 it always had.
  if (prevLong > 0) {
    longKm = round1(
      Math.min(longKm, longSuppressed ? prevLong * 1.1 : Number.POSITIVE_INFINITY, longStepCeilingKm(prevLong, buildLevers))
    );
  }
  // A spike week is not the week to repeat the new longest: the absorb-before-adding
  // hold held a new longest at that same distance a week after it was first run. The long
  // run sits a clear step under the demonstrated longest there, and comes back to it
  // on the next build. A scheduled down week does the same UNLESS that longest was
  // taken well (`longestRunTakenWell` — harmEvidenceOnDay clears its day): then it is
  // demonstrated capacity, and the reset HOLDS it — never steps under it, never steps
  // past it — and takes its lighter week out of the easy days instead. A reset that
  // cut a well-absorbed longest by a fifth left the ladder re-climbing to it for weeks.
  // A recovery DIP takes the spike's step under the longest, well taken or not: the
  // body is saying something this week, so the long run eases with it — by that one
  // bounded step, never by more.
  const holdsDemonstratedLong =
    downWeek && !spiking && !recoveryDown && !taper && !longSuppressed && prevLong > 0 && shownLongTakenWell();
  // The held long run's ceiling, kept for the longest-run swap below: a hold week's
  // long run stays a step under the demonstrated longest however much the easy days
  // are left holding.
  let heldLongCeilingKm: number | null = null;
  if ((downWeek || spiking || recoveryDown) && !taper && prevLong > 0 && !holdsDemonstratedLong) {
    heldLongCeilingKm = round1(prevLong * HOLD_WEEK_LONG_OF_LONGEST);
    longKm = round1(Math.min(longKm, heldLongCeilingKm));
  }
  // Fresh strain's bounded floor: its suppression skips the raise, but the long run
  // still holds the same one step under the demonstrated longest a dip or spike takes
  // (as far as the week has room once the other runs take their minimum) — never sized
  // down to a share of the eased week. Only when strain is the sole protective cause:
  // a recovery week, a taper or a health flag owns the long run outright.
  const freshStrainOnly = freshStrain && !taper && !recoveryWeek && !firmHold && !softHold;
  const freshStrainLongFloor =
    freshStrainOnly && prevLong > 0
      ? round1(Math.min(prevLong * HOLD_WEEK_LONG_OF_LONGEST, Math.max(0, longRoomKm)))
      : 0;
  if (freshStrainLongFloor > 0) longKm = round1(Math.max(longKm, freshStrainLongFloor));
  // Two runs a week lean on the long one harder, in a build (longRunShareCap, the ladder's too).
  const twoRunShape: RunWeekShape | null =
    ramp && runDays === 2 && !qualityType && !noLongScheduled && !supportingConstrained
      ? {
          easy_runs: 1,
          quality: false,
          ...(hasRecurringCrossTraining(volumeAnchor) ? { cross_training: true } : {}),
        }
      : null;
  const longShareCap = twoRunShape ? longRunShareCap(twoRunShape) : LONG_RUN_WEEK_SHARE_CAP;
  // Past 20 km the reset eases the long run too.
  if (holdsDemonstratedLong && prevLong > resetLongKm(prevLong)) {
    heldLongCeilingKm = resetLongKm(prevLong);
    longKm = round1(Math.min(longKm, heldLongCeilingKm));
  }
  // The share cap yields to that hold only as far as the demonstrated distance and the
  // room the week has left once the other runs take their minimum — never further.
  const longShareCapKm = holdsDemonstratedLong
    ? Math.max(weeklyKm * longShareCap, Math.min(prevLong, longRoomKm))
    : Math.max(weeklyKm * longShareCap, freshStrainLongFloor);
  longKm = round1(Math.min(longKm, longShareCapKm));
  if (!noLongScheduled && holdsDemonstratedLong && longKm >= prevLong - 0.05) {
    rationale.push(
      `The long run holds at the ${distanceWords(prevLong, units)} you've already run well — the reset comes out of the easy days, not the capacity you've shown.`
    );
  }
  longKm = Math.max(longKm, round1(weeklyKm * 0.25));
  if (supportingConstrained && prevLong > 0) longKm = round1(Math.min(longKm, prevLong * 1.1));
  if (taper) longKm = round1(Math.min(longKm, Math.max(6, prevLong * 0.6)));
  // A long-run ceiling learned from the last race (build-levers.ts): no long run of the
  // build passes it — the ramp's own curve stops there too.
  if (leverLongCeilingKm != null) longKm = round1(Math.min(longKm, leverLongCeilingKm));
  // …and no long run of any build passes the build's own long-run peak, or on an ordinary
  // week the curve's next step toward it — unless a longer one is already run.
  const buildLongCeilingKm =
    ramp && !taper
      ? Math.max(
          prevLong,
          standardBuild && rampLongCeiling != null ? Math.min(rampLongCeiling, ramp.peak_long_km) : ramp.peak_long_km
        )
      : null;
  if (buildLongCeilingKm != null) longKm = round1(Math.min(longKm, buildLongCeilingKm));
  // Held running keeps its long run at half the week or 10 km, and never past one already run.
  if (maintenanceHold && !taper && !recoveryWeek) {
    const cap = heldLongRunCapKm(weeklyKm, prevLong, week_start);
    // Back from weeks off, the long run steps toward the one it held.
    if (prevLong > 0 && !longSuppressed && !spiking && !recoveryDown) longKm = Math.max(longKm, Math.min(cap, longRoomKm, longShareCapKm));
    heldLongCeilingKm = Math.min(heldLongCeilingKm ?? Number.POSITIVE_INFINITY, cap);
    longKm = round1(Math.min(longKm, heldLongCeilingKm));
  }

  if (returning && !taper && !downWeek) {
    longKm = returnLongKm(longKm, shownCapacity?.long_km, prevLong);
    // …nor does it grow past that distance to take what the easy days cannot carry.
    const shownLong = returnLongKm(Number.POSITIVE_INFINITY, shownCapacity?.long_km, prevLong);
    if (Number.isFinite(shownLong)) heldLongCeilingKm = Math.min(heldLongCeilingKm ?? shownLong, shownLong);
  }
  if (rung) longKm = rungEased ? Math.min(longKm, rung.long_km) : rung.long_km;
  if (fastLossLongKm != null) longKm = round1(Math.min(longKm, Math.max(fastLossLongKm, weeklyKm * 0.25)));

  let easyTotal = Math.max(easyCount * 3, round1(weeklyKm - (noLongScheduled ? 0 : longKm) - qualityKm));
  let easyEach = round1(easyTotal / easyCount);
  if (supportingConstrained && recentDose?.average_km != null) {
    easyEach = round1(Math.min(easyEach, Math.max(3, recentDose.average_km * 1.1)));
  }
  // The long run is the week's longest run — that is what the word means. A
  // protective cut sizes the long run off the week's share (35% of 13 km is 4.6 km)
  // and then hands the easy run everything left over (8.2 km), and the athlete reads
  // a "long run" shorter than the "easy run". Same weekly total, same ceilings: the
  // long run takes the larger dose and the easy run(s) the remainder.
  //
  // Not in a race taper, though: there the long run is the race curve's taper long run
  // on purpose, and growing it back to absorb the remainder undid the taper (a "long
  // run" the week before race week well over the ladder's taper long run). The easy runs come
  // down to meet it instead, and what they cannot carry stays off the card.
  if (!noLongScheduled && easyCount > 0 && longKm < easyEach && rampTaperLong != null) {
    easyEach = longKm;
  } else if (!noLongScheduled && easyCount > 0 && longKm < easyEach) {
    // A HELD week's long run never grows past its hold to absorb the remainder (a spike
    // week once handed a 13.5 km runner a 19.7 km "long run" this way): the easy runs
    // come down to meet it, and what they cannot carry stays off the card.
    longKm = round1(
      Math.min(
        easyEach,
        weeklyKm * longShareCap,
        heldLongCeilingKm ?? Number.POSITIVE_INFINITY,
        leverLongCeilingKm ?? Number.POSITIVE_INFINITY,
        buildLongCeilingKm ?? Number.POSITIVE_INFINITY
      )
    );
    easyTotal = Math.max(easyCount * 3, round1(weeklyKm - longKm - qualityKm));
    easyEach = round1(Math.min(easyTotal / easyCount, longKm));
  }
  // Easy days on a week with no quality session are recovery, not a second long.
  // Remainder-filling a two-day week otherwise sizes it to match the long
  // (~19 km → 9.4 + 9.4); keeping a named quality day as easy would do the same
  // to both easies. Cap each in the 5–7 km recovery band (never above 70% of
  // the long). Extra kilometres stay unspent rather than piling onto the long.
  //
  // The one exception is a lone easy run on a week that DOES carry a quality session
  // (the three-run easy + quality + long week). There it is not recovery; it is the
  // aerobic volume day, and pinning it at 7 km left such a week unable to hold what
  // the build asked: a 38 km week prescribed 34 and the rest was simply dropped. Its
  // cap scales with the week and with the longest mid-week run already run, one step
  // at a time (`easyRunCapKm`, the same numbers the race ladder projects with). Its
  // intensity is untouched — still easy, still Z2.
  const demonstratedMidweekKm = demonstratedMidweekRunKm(volumeAnchor);
  if (easyCount === 1 || (supportingConstrained && !qualityType)) {
    const easyCap =
      easyCount === 1 && qualityType && !supportingConstrained
        ? easyRunCapKm(weeklyKm, longKm, demonstratedMidweekKm)
        : twoRunShape
          ? loneEasyRunCapKm(weeklyKm, longKm, twoRunShape, demonstratedMidweekKm)
          : recoveryEasyCapKm(longKm);
    if (easyEach > easyCap) easyEach = easyCap;
  }

  // --- the easy run itself: what they usually run, or what they asked for ---
  // Everything above splits a weekly TOTAL. On a week whose runs are all easy that is the
  // wrong way round: someone who cuts from four runs to one or two on purpose still runs
  // the same distance on the day, and a share of a shrinking week (a protective cut, a
  // cut for a third run they never had, a cap off a long run they do not run) prescribed
  // 3 km to a person who runs 7. So there the run comes first (`usualEasyRunKm`) and the
  // total follows. A stated length (endurance_schedule.easy_km) sizes the easy runs of any
  // week. What still wins: the week's own protective factor eases the run; the total
  // stays inside the ACWR ceiling; a closed week whose running did harm gets no more than
  // the week above; a race build's volume is its own; the taper, race week and the days
  // after a race are untouched.
  const statedEasyKm = statedSchedule?.easy_km ?? null;
  let easyHeld = false;
  let easySizedByPerson = false;
  const shortEasyWeek =
    namedRunCalendar && !qualityType && (chosenCut || noLongScheduled || (statedSchedule?.days.length ?? 0) <= 2);
  if (!taper && !postRaceResume && !raceWeekAhead && (statedEasyKm != null || shortEasyWeek)) {
    // A week still ahead has no closed week behind it yet: the last lived one speaks.
    const lastLived = shiftDaysISO(mondayOf(nowDate), -1);
    const asOf = volumeAnchor < lastLived ? volumeAnchor : lastLived;
    const usual = usualEasyRunKm(asOf);
    const shownLong = demonstratedLongKm(asOf, stretchRunDays(isoDaysAgo(asOf, 28), asOf));
    const reach = round1(Math.max(usual?.km ?? 0, shownLong ?? 0) * SUSTAINABLE_LONG_STEP_FACTOR);
    const builds = !chosenCut && (!!ramp || trainingIntent.endurance_role !== "supporting");
    // The scheduled every-fourth-week reset rests a build. Runs held at their usual length
    // are not one, so there is nothing to step down from.
    const nothingToReset =
      noLongScheduled && !builds && downWeek && !recoveryWeek && !recoveryDown && !spiking && !firmHold;
    const ease = Math.min(1, nothingToReset ? factor / 0.8 : factor);
    const wanted = statedEasyKm != null ? Math.min(statedEasyKm, reach || easyEach) : (usual?.km ?? null);
    if (wanted != null) {
      easySizedByPerson = noLongScheduled || statedEasyKm != null;
      const target = wanted * ease;
      const others = (noLongScheduled ? 0 : longKm) + qualityKm;
      const priors = [3, 2, 1, 0].map((b) => recordedWeeklyKm(asOf, b, RUN_SPORT_PATTERNS));
      const ownRoom = (closedWeekKm > 0 ? weeklyKm : priors[3] * ease) - others;
      let room = ownRoom;
      if (!ramp && !spiking && (noLongScheduled || statedEasyKm != null) && !closedWeekOrdinaryRunHarm(asOf)) {
        const ceiling = acwrCeilingKm(priors, ENDURANCE_CHRONIC_FLOOR_KM);
        if (ceiling != null) room = Math.max(room, ceiling - others);
        else if (usual) {
          // No month to compare against: a small steady habit keeps its own week, and a
          // return from a gap starts under it.
          const share = priors.filter((km) => km > 0).length >= 3 ? 1 : EASY_RUN_REENTRY_SHARE;
          room = Math.max(room, Math.min(easyCount, usual.week_runs) * Math.min(target, usual.km) * share);
        }
      }
      let each = Math.max(Math.min(3, target), Math.min(target, room / easyCount));
      // A build (a race ahead, or running that leads) still climbs through its easy runs,
      // one safe step past the longest already run well at most.
      if (noLongScheduled && statedEasyKm == null && builds)
        each = Math.max(each, Math.min(ownRoom / easyCount, reach || easyEach));
      if (!noLongScheduled) each = Math.min(each, longKm);
      each = round1(each);
      if (noLongScheduled || statedEasyKm != null) {
        easyEach = each;
        if (noLongScheduled)
          for (let i = rationale.length - 1; i >= 0; i--)
            if (
              WEEK_TOTAL_LINES.test(rationale[i]) ||
              (nothingToReset && rationale[i].startsWith("Scheduled down week"))
            )
              rationale.splice(i, 1);
        const held = each < (statedEasyKm ?? usual?.km ?? each) * 0.95;
        easyHeld = held;
        const [lines, key] =
          statedEasyKm != null
            ? held
              ? ([EASY_RUN_STATED_HELD_VARIANTS, "run-easy-stated-held"] as const)
              : ([EASY_RUN_STATED_VARIANTS, "run-easy-stated"] as const)
            : held
              ? ([EASY_RUN_USUAL_EASED_VARIANTS, "run-easy-usual-eased"] as const)
              : ([EASY_RUN_USUAL_VARIANTS, "run-easy-usual"] as const);
        rationale.push(pickDayVariant(lines, week_start, key));
      } else {
        // In a build the two runs' own split stands (the ladder's), not a usual run whose
        // middle climbs with every long one.
        const cap = twoRunShape
          ? loneEasyRunCapKm(weeklyKm, longKm, twoRunShape, demonstratedMidweekKm)
          : Number.POSITIVE_INFINITY;
        easyEach = Math.max(easyEach, Math.min(each, cap));
      }
    }
  }

  // --- slot assignment (day_number 1–7): quality mid-week, long late, easy spread —
  //     never two hard days back-to-back (defaults: quality on 2, long on 6). ---
  // HYBRID PLACEMENT (runner + lifter): read the plan's heavy-lower (squat/hinge) days and
  // keep BOTH hard runs clear of them — so the two big leg stimuli don't stack. Best-effort:
  // on a packed week we place anyway and note it. This only moves WHICH slot; it never
  // reorders or weakens the recovery gating / directive caps above (those stay final).
  // `lowerDays` and the LONG run's default slot (late, and off a planned lower day)
  // were both read above — the leg-load read is anchored on the day that slot lands.
  // Wraps: the Mon–Sun template REPEATS, so Sunday's leg day is what Monday opens on —
  // the same cyclic model week-layout.ts's `adjacent` judges the finished week on, and
  // the quality slot now reaches Monday and Sunday, so nothing here measures on a line.
  //
  // The contract between this engine and that read, stated exactly: BOTH hard runs
  // prefer a slot with no lower day on either side of them ON THE RING, and take one
  // merely free of lower work only when no such slot exists. So the read never flags a
  // placement the engine could have avoided — and on a week that genuinely cannot be
  // separated, the read still tells the truth about it rather than being talked out of
  // it. The two halves agreeing means agreeing about which weeks are separable, not
  // that a collision can never be reported.
  const dayAfterLower = new Set<number>();
  for (const n of lowerDays) dayAfterLower.add(nextDayNumber(n));

  // How far apart two day_numbers are ON THE RING — Sunday and Monday are one day
  // apart, not six. Every "the hard days don't stack" check below measures this way.
  // A line measure was only ever safe while the quality candidates stayed inside 2–5.
  const ringDistance = (a: number, b: number): number => Math.min(Math.abs(a - b), 7 - Math.abs(a - b));

  // QUALITY run: default mid-week (2) and never within a day of the long run on the
  // ring. What it avoids is ranked, and THE RANKING IS THE CONTRACT — the week-layout
  // read is judged against this order, so it is written as an explicit ladder rather
  // than a chain of ?? that has to be read backwards to see what outranks what:
  //   1. ring-clear — no lower day on either side, the long run's own first tier;
  //   2. clear of the day AFTER a leg day — the old first tier, one side instead of two;
  //   3. merely not a leg day itself;
  //   4. a leg day, and only when nothing above it exists on this week.
  // Every level is searched over the WHOLE ring, mid-week first and then Monday and
  // Sunday. Restricting the lower levels to 2–5 (as the first pass of this did) meant
  // that once the ring-clear level missed, days 1 and 7 became unreachable and level 4
  // fired — putting the hard run on the squat day while a free Monday sat there. 55
  // layouts did exactly that, every one of them flagged by the read this ladder is
  // supposed to agree with.
  //
  // The freshness floor is a preference WITHIN a level, never above one: each level is
  // tried floored, then unfloored, before the next level is considered. Fatigue decides
  // between two acceptable days; it does not get to buy a leg day. (Floored first
  // outside the level loop was the other half of the same bug — heavy Wednesday plus
  // saturated legs put the quality run on Wednesday while Tuesday was open.) The floor
  // is a TEMPLATE-day comparison — days from the week's start, for the leg-load fade —
  // not ring arithmetic: day 1 is genuinely below a floor of 3 and day 7 is above it.
  const QUALITY_CANDIDATES = [2, 3, 4, 5, 1, 7, 6] as const;
  const QUALITY_AVOIDANCE_LADDER: ((s: number) => boolean)[] = [
    (s) => ringClearOfLower(s),
    (s) => !lowerDays.has(s) && !dayAfterLower.has(s),
    (s) => !lowerDays.has(s),
    () => true,
  ];
  const qualitySlotFor = (long: number, floor = 0): number => {
    const open = (s: number, f: number) => ringDistance(s, long) >= 2 && s >= f;
    for (const acceptable of QUALITY_AVOIDANCE_LADDER) {
      for (const f of floor > 0 ? [floor, 0] : [0]) {
        const hit = QUALITY_CANDIDATES.find((s) => open(s, f) && acceptable(s));
        if (hit) return hit;
      }
    }
    return 2;
  };
  const staticQualitySlot = qualitySlotFor(staticLongSlot);

  // FATIGUE-AWARE preference on top of that calendar: the slots above answer "which day
  // has no leg session PLANNED", which says nothing about what the legs are actually
  // carrying into the week. When they open it still loaded from the weights, the
  // demanding runs prefer to sit far enough down the week for that to have faded — one
  // day per band, since the bands are roughly a half-life apart.
  //
  // Measured from day 1, not from the plan date: day_number is a Mon–Sun TEMPLATE for
  // the whole week, not a countdown from today, so a plan rebuilt on Thursday must not
  // shove every run into the weekend. Strictly a PREFERENCE — the static slot is the
  // fallback, so a week with nowhere to move to is placed exactly as it always was, and
  // a week with no lower-body lifting behind it never enters this branch at all (the
  // floor is 0 and the filter is skipped).
  const legRecoveryDays = legLoad.band === "saturated" ? 2 : legLoad.band === "loaded" ? 1 : 0;
  const freshFloor = legRecoveryDays > 0 ? Math.min(7, 1 + legRecoveryDays) : 0;
  // Same three tiers as staticLongSlot, with the freshness floor applied inside each:
  // a ring-clear slot still leads, a merely-free one is the fallback, and the static
  // slot catches a week where the floor rules everything out. The quality run does the
  // same by handing the floor to qualitySlotFor, which applies it inside its own tiers
  // rather than keeping a second copy of them here.
  const scheduled = !!statedSchedule?.days.length;
  // A stated schedule owns the calendar: freshness/lower-adjacency may NOTE a
  // collision but never move a run off a day the athlete named.
  const longSlot = scheduled
    ? staticLongSlot
    : freshFloor > 0
      ? (LONG_SLOT_CANDIDATES.find((s) => ringClearOfLower(s) && s >= freshFloor) ??
        LONG_SLOT_CANDIDATES.find((s) => !lowerDays.has(s) && s >= freshFloor) ??
        staticLongSlot)
      : staticLongSlot;
  const scheduledQualitySlot =
    scheduled && statedSchedule ? qualitySlotFromSchedule(statedSchedule, placesLong ? longSlot : 0) : null;
  let qualityRun = q;
  if (scheduled && q && scheduledQualitySlot == null) qualityRun = null;
  const qualitySlot = scheduled
    ? (scheduledQualitySlot ?? staticQualitySlot)
    : freshFloor > 0
      ? qualitySlotFor(longSlot, freshFloor)
      : staticQualitySlot;

  const qualityMovedByLegLoad = !scheduled && qualitySlot !== staticQualitySlot;
  const longMovedByLegLoad = !scheduled && longSlot !== staticLongSlot;
  if (((qualityRun && qualityMovedByLegLoad) || longMovedByLegLoad) && !legLoadSaid) {
    rationale.push(pickDayVariant(LEG_LOAD_PLACEMENT_VARIANTS, d, "run-placement-leg-load")(legLoadPlacementPhrase));
  }
  if (qualityRun && !qualityMovedByLegLoad) {
    // Only claim the shift the athlete can check against their own week: the default
    // slot really was the day after a leg day, and the run really is clear of one now.
    // The ring pass moves the slot for other reasons too — a leg day the day BEFORE
    // it, the long run's own separation — and this sentence would then be describing
    // a week that isn't theirs. A quiet placement says nothing at all.
    const stillNearLegs = lowerDays.has(qualitySlot) || dayAfterLower.has(qualitySlot);
    if (!scheduled && qualitySlot !== 2 && dayAfterLower.has(2) && !stillNearLegs) {
      rationale.push("Shifted the quality run off the day after your leg day so the hard efforts don't stack.");
    } else if (stillNearLegs) {
      rationale.push(
        "The week's packed enough that the quality run still lands near a leg day — keep it controlled and well fuelled."
      );
    }
  }
  if (!longMovedByLegLoad) {
    if (!scheduled && longSlot !== 6) {
      rationale.push("Placed the long run clear of your planned leg days so the legs are fresh for it.");
    } else if (
      placesLong &&
      (lowerDays.has(longSlot) || (scheduled && (lowerDays.has(longSlot) || dayAfterLower.has(longSlot))))
    ) {
      rationale.push(
        "Couldn't fully separate the long run from a leg day this week — keep it easy so the legs stay honest."
      );
    }
  }
  if (scheduled && statedSchedule) {
    rationale.push(
      weekMove
        ? pickDayVariant(RUN_WEEK_MOVED_VARIANTS, d, "run-week-moved")(
            formatEnduranceScheduleDays({ ...statedSchedule, days: mondayFirst(statedSchedule.days) }),
            weekMove.standing_days.length
              ? formatEnduranceScheduleDays({ ...statedSchedule, days: mondayFirst(weekMove.standing_days) })
              : null
          )
        : pickDayVariant(
            RUN_SCHEDULE_STATED_VARIANTS,
            d,
            "run-schedule-stated"
          )(formatEnduranceScheduleDays(statedSchedule))
    );
  }

  const runs: RunPlanPrescription[] = [];
  const z2 = zoneTag("Z2", zones, hrModel);
  // Easy slots, prefer non-adjacent to the hard days — unless a stated schedule
  // already named the days, in which case remaining scheduled dows are the only ones.
  const scheduledUsed = new Set<number>([...(placesLong ? [longSlot] : []), ...(qualityRun ? [qualitySlot] : [])]);
  const easyWanted = noLongScheduled ? Math.max(0, runDays - (qualityRun ? 1 : 0)) : easyCount + (q && !qualityRun ? 1 : 0);
  const easySlots =
    scheduled && statedSchedule
      ? easySlotsFromSchedule(statedSchedule, scheduledUsed, easyWanted)
      : [1, 4, 7, 3, 5].slice(0, easyCount);
  // Under a one-week move the easy runs come from the moved days. One they cannot hold
  // is not invented on another weekday (a day the move dropped stays empty); it is the
  // run already done on another day this week, which still counts toward it — so it
  // stands on that day, and the agenda closes it with that run.
  if (weekMove && scheduled && easySlots.length < easyWanted) {
    const taken = new Set<number>([...scheduledUsed, ...easySlots]);
    for (const slot of loggedRunDayNumbers(week_start, d)) {
      if (easySlots.length >= easyWanted) break;
      if (taken.has(slot)) continue;
      taken.add(slot);
      easySlots.push(slot);
    }
  }
  for (const slot of easySlots) {
    runs.push({
      day_number: slot,
      label: "Easy run",
      kind_label: "easy",
      target_distance_km: easyEach,
      target_duration_min: null,
      target_zone: z2,
      note: `Easy aerobic at ${z2} — relaxed and conversational.`,
      day_name: "Easy run",
      focus: "Endurance",
      interval: null,
    });
  }
  if (qualityRun) {
    runs.push({
      day_number: qualitySlot,
      label: qualityRun.label,
      kind_label: "quality",
      target_distance_km: qualityRun.distance,
      target_duration_min: qualityRun.duration,
      target_zone: zoneTag(qualityRun.zoneKey, zones, hrModel),
      note: qualityRun.note,
      day_name: qualityRun.label,
      focus: "Endurance · quality",
      interval: qualityRun.interval,
      ...(qualityShort ? { dose: "short" as const } : {}),
      ...(qualityRun.stated ? { stated_quality: qualityRun.stated } : {}),
    });
  }
  if (placesLong)
    runs.push({
      day_number: longSlot,
      label: "Long run",
      kind_label: "long",
      target_distance_km: longKm,
      target_duration_min: null,
      target_zone: z2,
      note: `Long, steady at ${z2} — build aerobic durability, keep it easy throughout.`,
      day_name: "Long run",
      focus: "Endurance · long",
      interval: null,
    });

  // Next to a rung, the parts sum to the figure the ladder prints: the rung already
  // keeps every run's own cap, so what is left over sits in the easy runs. A length they asked for stays their own.
  if (rung && !rungEased && !easySizedByPerson) {
    const easy = runs.filter((r) => r.kind_label === "easy");
    const left = round1(rung.km - runs.reduce((sum, r) => sum + (Number(r.target_distance_km) || 0), 0));
    const total = round1(easy.length * easyEach + left);
    const each = Math.floor((total / easy.length) * 10 + 1e-6) / 10;
    // A run too short to be one, or longer than the long run, is no way to make a sum.
    if (easy.length && left && each >= EASY_RUN_SHORTEST_KM && (noLongScheduled || each <= longKm)) {
      easy.forEach((r, i) => {
        r.target_distance_km = i === 0 ? round1(total - each * (easy.length - 1)) : each;
      });
    }
  }

  // ---- race day IS the week's long run ----
  // With the race inside this Mon–Sun week, the engine must not prescribe a separate
  // long run beside it: the run that week's long slot stands for is the race. It moves
  // to the race's own weekday, carries the race distance, and names the event; any
  // other run the week had put on race day steps off it. The week's other runs already
  // follow the taper (the ramp's race-week factor sized them above).
  const raceDate = goal?.is_race && goal.date ? String(goal.date).slice(0, 10) : null;
  const raceSlot = raceDate ? daysBetweenISO(raceDate, week_start) : null;
  const raceThisWeek = raceSlot != null && raceSlot >= 0 && raceSlot <= 6;
  if (raceThisWeek && raceDate) {
    const slot = (raceSlot as number) + 1;
    const raceKm = Number(goal?.distance_km);
    const event = String(goal?.event ?? "").trim();
    for (let i = runs.length - 1; i >= 0; i--) {
      if (runs[i].day_number === slot && runs[i].kind_label !== "long") runs.splice(i, 1);
    }
    const long = runs.find((r) => r.kind_label === "long");
    const label = event ? `Race day — ${event}` : "Race day";
    const raceRun: RunPlanPrescription = {
      day_number: slot,
      label,
      kind_label: "long",
      race: true,
      target_distance_km: Number.isFinite(raceKm) && raceKm > 0 ? round1(raceKm) : (long?.target_distance_km ?? null),
      target_duration_min: null,
      target_zone: null,
      note: "Race day — the run this whole build was for. Settle in early and run your own race.",
      day_name: label,
      focus: "Endurance · race",
      interval: null,
    };
    if (long) Object.assign(long, raceRun);
    else runs.push(raceRun);
    rationale.push("Race day is this week's long run — no separate long run, and the other runs stay light around it.");
  }

  // ---- the days after the race: easy and short only (race-recovery.ts) ----
  // Every run this week that lands inside the post-race recovery window becomes an easy
  // one, capped short — no quality session, no long run. A run after the window ends is
  // the week's own again. The race itself is never touched.
  let recoveryBackOn: string | null = null;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r.race) continue;
    const runDate = shiftDaysISO(week_start, r.day_number - 1);
    let win: ReturnType<typeof raceRecoveryWindow> = null;
    try {
      win = raceRecoveryWindow(runDate);
    } catch {
      win = null;
    }
    if (!win) continue;
    recoveryBackOn = win.back_on;
    const planned = r.target_distance_km != null ? Number(r.target_distance_km) : null;
    if (r.kind_label === "easy" && planned != null && planned <= POST_RACE_EASY_CAP_KM) continue;
    const km = planned != null ? Math.min(planned, POST_RACE_EASY_CAP_KM) : POST_RACE_EASY_CAP_KM;
    runs[i] = {
      day_number: r.day_number,
      label: "Easy run",
      kind_label: "easy",
      target_distance_km: round1(km),
      target_duration_min: null,
      target_zone: z2,
      note: pickDayVariant(POST_RACE_EASY_RUN_NOTES, runDate, "run-post-race-easy")(z2),
      day_name: "Easy run",
      focus: "Endurance",
      interval: null,
    };
  }
  if (recoveryBackOn) rationale.push(pickDayVariant(POST_RACE_WINDOW_VARIANTS, week_start, "run-post-race-window"));

  // De-dupe day slots (an easy slot must never collide with the quality/long days).
  // On a stated schedule the remaining days are already exclusive — never spill
  // onto an unscheduled weekday to resolve a collision.
  const used = new Set<number>([...(qualityRun ? [qualitySlot] : []), ...(placesLong ? [longSlot] : [])]);
  for (const r of runs) {
    if (r.kind_label !== "easy") continue;
    if (used.has(r.day_number)) {
      if (!scheduled) {
        const free = [1, 4, 7, 3, 5, 2, 6].find((s) => !used.has(s));
        if (free) r.day_number = free;
      }
    }
    used.add(r.day_number);
  }
  runs.sort((a, b) => a.day_number - b.day_number);

  const quality_focus = qualityRun && runs.some((r) => r.kind_label === "quality") ? qualityRun.label : null;
  const placedEasyCount = runs.filter((r) => r.kind_label === "easy").length;
  // A moved week with no easy run left in it does not announce "0 easy".
  const easyLabel = placedEasyCount || !weekMove ? `${placedEasyCount} easy` : "";
  const qualityPlaced = !!qualityRun && runs.some((r) => r.kind_label === "quality");
  const longPlaced = runs.some((r) => r.kind_label === "long");
  const mix_summary = [
    easyLabel,
    raceThisWeek ? "race" : longPlaced ? "1 long" : "",
    qualityPlaced ? `1 ${qualityShort ? "short " : ""}${qualityType}` : "",
  ]
    .filter(Boolean)
    .join(" + ");
  // The race phase in the ONE stage vocabulary (stage-words.ts), never the raw key.
  const stageKey = goal?.is_race ? stageKeyOfRacePhase(phase === "standing" ? goal.phase : phase) : null;
  const phaseWord = stageKey ? STAGE_WORD[stageKey].toLowerCase() : "steady";
  const holdClause = firmHold
    ? `, ${holdMarkerPhrase(firmHold)}`
    : softHold
      ? ", going easy on hard running while a health flag settles"
      : "";
  const prescribedKm = round1(
    runs.reduce((sum, run) => sum + (run.target_distance_km != null ? Number(run.target_distance_km) : 0), 0)
  );
  // A quality run that stepped off race day is not this week's quality work, and a race
  // week is never "all easy aerobic" — the race is the week's hard effort.
  const qualityTail =
    qualityRun && qualityPlaced
      ? `, with ${qualityRun.label.toLowerCase()} as the quality work`
      : raceThisWeek
        ? ", easy running around race day"
        : ", all easy aerobic";
  // The days they called optional (profile.ts optionalRunDows). What the week SAYS it holds is
  // what it owes (owed-runs.ts); what the engine carries forward is the whole week.
  const optionalDows = new Set(optionalRunDows(statedSchedule));
  const isOptional = (run: RunPlanPrescription) => run.kind_label === "easy" && optionalDows.has(run.day_number % 7);
  const owedWeek = runs.some(isOptional)
    ? owedRuns(
        runs.map((run) => (isOptional(run) ? { ...run, optional: true as const } : run)),
        getRunCompliance(week_start).actual_sessions
      )
    : null;
  // A week with nothing owed is said whole, as optional.
  const saidKm = owedWeek?.km || prescribedKm || weeklyKm;
  const saidOptional = !owedWeek ? "" : owedWeek.km ? optionalRunsWords(owedWeek.optional_open) : ", all optional";
  // The held week, said with the size it came to, first: it is what the week is.
  if (holdSays) {
    const week = weekWords(saidKm);
    const opening = goal?.is_race && raceStillAhead && buildLevers ? buildOpening(goal, buildLevers) : null;
    const raceName = (event: unknown, fallback: string) => String(event ?? "").trim().slice(0, 60) || fallback;
    if (postRaceResume && lastRace)
      rationale.unshift(
        pickDayVariant(RUN_HOLD_AFTER_RACE_VARIANTS, week_start, "run-hold-after")(week, raceName(lastRace.event, "the race"))
      );
    else if (opening && goal) {
      if (opening.weeks_early) rationale.unshift(RUN_HOLD_EARLY_OPENING_LINE);
      rationale.unshift(
        pickDayVariant(RUN_HOLD_BEFORE_BUILD_VARIANTS, week_start, "run-hold-before")(
          week,
          raceName(goal.event, "your race"),
          openingDateWords(opening.opens_on)
        )
      );
    } else
      rationale.unshift(
        pickDayVariant(RUN_HOLD_VARIANTS, week_start, "run-hold")(week, isStrengthLedIntent(trainingIntent))
      );
    if (owedWeek?.km && owedWeek.optional_open)
      rationale[0] += owedWeek.optional_open === 1 ? " The optional run sits on top of that." : " The optional runs sit on top of that.";
  }
  const weekWhy = (units: "km" | "mi") => {
    return `${distanceWords(saidKm, units, { approx: true, whole: true })} this week${saidOptional} (${phaseWord}): ${mix_summary}${qualityTail}${holdClause}.`;
  };
  const why = weekWhy(units);

  // The fit, said plainly and only when it has something to say. A trajectory that
  // reaches what the distance leans on needs no sentence at all; one that does not
  // gets the two options and no verdict. The numbers come from the athlete's OWN
  // reachable trajectory, so the sentence describes their running rather than
  // measuring them against someone else's.
  //
  // Where the build lands is read in the runs the athlete's week is actually made of,
  // when that count is FIXED — a supporting role (three runs at most), a stated run
  // calendar, or a set number of sessions. A three-run week holds only what its runs'
  // caps let it hold, so a volume-only walk would promise a peak the engine never
  // prescribes. The shape is the ORDINARY week's (quality in), not a protective week's.
  // With no fixed count the runs grow with the volume and the walk stays volume only.
  const fixedRunCount =
    trainingIntent.endurance_role === "supporting" || namedRunCalendar || Number(goal?.weekly_sessions) > 0;
  const capacityShape: RunWeekShape | null = (() => {
    if (!ramp || !fixedRunCount) return null;
    let n = Number(goal?.weekly_sessions) > 0 ? Math.min(6, Math.max(2, Math.round(Number(goal?.weekly_sessions)))) : 5;
    if (trainingIntent.endurance_role === "supporting") n = Math.min(n, 3);
    // The ORDINARY week's count: a one-week move is this week only, never the build's shape.
    if (statedSchedule?.days.length) n = Math.min(n, weekMove?.standing_days.length || statedSchedule.days.length);
    const quality = n >= 3 && !(scheduled && scheduledQualitySlot == null);
    const easy_runs = Math.max(1, n - (noLongScheduled ? 0 : 1) - (quality ? 1 : 0));
    const cross = n === 2 && !quality && !noLongScheduled && hasRecurringCrossTraining(volumeAnchor);
    return { easy_runs, quality, ...(cross ? { cross_training: true } : {}) };
  })();
  const fitRamp =
    ramp && capacityShape
      ? ((() => {
          try {
            return raceRamp(
              goal,
              week_start,
              anchorKm,
              prevLongForRamp,
              {
                shape: capacityShape,
                demonstratedMidweekKm,
                priorWeeksKm: [3, 2, 1, 0].map((b) => weekKmBack(volumeAnchor, b)),
                chronicFloorKm: ENDURANCE_CHRONIC_FLOOR_KM,
              },
              rampDemonstrated,
              buildLevers
            );
          } catch {
            return null;
          }
        })() ?? ramp)
      : ramp;
  // Where the build LANDS is the race ladder's peak — the same walk the race build
  // prints (raceLadderFor, read through race-ladder-hook.ts), so the sentence below
  // and the ladder can never name two different peaks. raceRamp's own walk stands in
  // only where there is no ladder peak to read (the taper, a nested next-week read).
  const ladderPeakKm = projection
    ? projection.peak_km
    : ramp && !ramp.taper_week
      ? raceLadderPeak(d, {
          available: true,
          runs,
          goal_feasibility: capacityShape
            ? { capacity: { ...capacityShape, demonstrated_midweek_km: demonstratedMidweekKm } }
            : null,
        })
      : null;
  const reachablePeakKm = ladderPeakKm ?? fitRamp?.constrained_peak_km ?? null;
  const feasibilityFit =
    ramp && fitRamp
      ? ladderPeakKm != null
        ? raceRampFitFor(ladderPeakKm, ramp.ideal_peak_km)
        : fitRamp.fit
      : null;
  const goal_feasibility =
    ramp && fitRamp && feasibilityFit && reachablePeakKm != null
      ? {
          status: feasibilityFit,
          week_km: ramp.required_km,
          constrained_peak_km: reachablePeakKm,
          ideal_peak_km: ramp.ideal_peak_km,
          capacity: capacityShape
            ? { ...capacityShape, demonstrated_midweek_km: demonstratedMidweekKm }
            : null,
        }
      : null;
  // Silent in the taper: the build is behind the athlete by then, and "run the day off
  // what you've built, or move the target" said in race week is not a choice anyone
  // can act on. The machine register above still carries the fit.
  if (ramp && feasibilityFit && reachablePeakKm != null && feasibilityFit !== "fits" && !ramp.taper_week) {
    const shortRunway =
      raceDistanceKm > SHORT_RUNWAY_FROM_KM && reachablePeakKm < ramp.ideal_peak_km * SHORT_RUNWAY_SHARE;
    const variants = shortRunway
      ? TIMELINE_SHORT_RUNWAY_VARIANTS
      : feasibilityFit === "stretch"
        ? TIMELINE_CLOSE_VARIANTS
        : TIMELINE_FIT_VARIANTS;
    const say = pickDayVariant(variants, d, "run-ramp-timeline");
    // Two figures that round to the same whole number are said to a decimal.
    const near = weekWords(reachablePeakKm) === weekWords(ramp.ideal_peak_km);
    const said = (km: number) => (near ? distanceWords(km, units) : weekWords(km));
    rationale.push(
      say(said(reachablePeakKm), said(ramp.ideal_peak_km), raceDistanceKm < 43 ? "a marathon" : "a race this long")
    );
    // …and the RATE, when the rate is what the calendar broke rather than the
    // volume. Silent inside the margin, where the required step is the sustainable
    // one and the sentence above has already covered it.
    const overshoot = ramp.needed_build_factor / buildStepCeiling;
    if (!ramp.feasible && overshoot >= RAMP_RATE_SPEAK_MARGIN) {
      rationale.push(
        pickDayVariant(
          overshoot >= RAMP_RATE_STEEP_MARGIN ? RAMP_RATE_STEEP_VARIANTS : RAMP_RATE_NEAR_VARIANTS,
          d,
          "run-ramp-rate"
        )
      );
    }
  }

  // ---- today's run, re-decided this morning ----
  // The week above is the SHAPE. Whether today's quality session runs (and how long
  // today's long run is) is this morning's call, from this morning's evidence
  // (runDayIntensity) — so a trimmed week's short set runs on a green morning and a
  // normal week's session goes easy on a poor one. The week's own structure is handed
  // over as locks and never re-decided. The summary lines above keep describing the
  // WEEK; the run itself carries the morning's answer, and `today_adjustment` its why.
  const locks: RunDayLock[] = [];
  if (taper) locks.push("taper");
  if (recoveryWeek) locks.push("recovery_week");
  if (firmHold || softHold) locks.push("health_hold");
  const adjustToday = opts?.adjustToday ?? d === localDateISO();
  // The week's own trim IS the answer to a recovery dip (the eased volume, the short
  // set, the long run a step under the longest) — handed to the morning so the same
  // nights never brake it twice.
  const dipTrim = (hrvDown || rhrUp || sleepDown) && !recoveryWeek && !taper;
  let today_adjustment: RunDayIntensity | null = null;
  // The week as planned, kept only when the morning moved a run: every reader that sums
  // or shapes the WEEK (race build, compliance, the long-run ramp, the week layout)
  // reads this, never the morning's answer (weekAsPlanned).
  let planned_runs: RunPlanPrescription[] | null = null;
  if (adjustToday) {
    const todayNumber = (daysBetweenISO(d, week_start) ?? -1) + 1;
    // Today's quality or long run first; else today's easy run — a hard floor takes any
    // run day, and an easy run on the stated QUALITY weekday of a week with no quality
    // session may open to a short set (below).
    let index = runs.findIndex((r) => r.day_number === todayNumber && r.kind_label !== "easy");
    if (index < 0) index = runs.findIndex((r) => r.day_number === todayNumber);
    if (index >= 0) {
      try {
        const run = runs[index];
        const weekQualityDone = run.kind_label === "quality" && qualityRunLoggedBefore(week_start, d);
        // The stated quality weekday, left easy because the week holds no quality (a thin
        // base, fewer than three runs). Not in a race week or a constrained supporting
        // week (the hard session sits out there by design); the locks cover the rest.
        const statedQualityDow = (statedSchedule?.days ?? []).find(
          (day) => day.kind === "quality" && dowToDayNumber(day.dow) === todayNumber
        );
        const statedQualityDay =
          run.kind_label === "easy" &&
          !!statedQualityDow &&
          !runs.some((r) => r.kind_label === "quality") &&
          !raceThisWeek &&
          !supportingConstrained &&
          // The days after a race open nothing (race-recovery.ts).
          !raceRecoveryWindow(d);
        let qualityRunForDay: Partial<RunPlanPrescription> | null = null;
        // The athlete's own session, as a short set sized INSIDE today's easy distance —
        // or, when even its floor cannot fit there, the engine's own short set below.
        const statedForDay =
          statedQualityDay && statedQualityApplies && statedQuality
            ? (() => {
                const evidence = statedQualityEvidence(volumeAnchor, !!runState?.has_quality);
                return statedQualitySession({
                  stated: statedQuality,
                  phase,
                  dose: "short",
                  zones,
                  hrModel,
                  ceilingKm: run.target_distance_km ?? null,
                  capacityKm: evidence.capacityKm,
                  firstInAWhile: evidence.firstInAWhile,
                  date: d,
                  authoritative: statedQualityAuthority(statedQuality, phase, evidence, d),
                });
              })()
            : null;
        if (statedForDay && !("unfit" in statedForDay)) {
          const spec = statedForDay;
          qualityRunForDay = {
            label: spec.label,
            day_name: spec.label,
            focus: "Endurance · quality",
            interval: spec.interval,
            target_zone: zoneTag(spec.zoneKey, zones, hrModel),
            target_distance_km: spec.distance,
            note: spec.note,
            stated_quality: spec.stated,
          };
        } else if (statedQualityDay) {
          const pool = QUALITY_BY_PHASE[phase] ?? QUALITY_BY_PHASE.standing;
          let type = pool[ord % pool.length];
          if (!runState?.has_quality && phase !== "sharpen" && phase !== "build")
            type = pool.includes("tempo") ? "tempo" : type;
          const spec = shortQualitySpec(type, zones, hrModel);
          qualityRunForDay = {
            label: spec.label,
            day_name: spec.label,
            focus: "Endurance · quality",
            interval: spec.interval,
            target_zone: zoneTag(spec.zoneKey, zones, hrModel),
            // The week's own volume: the short set sits inside today's easy distance.
            target_distance_km: run.target_distance_km ?? spec.distance,
            note: spec.note,
          };
        }
        const adj = runDayIntensity(d, run, {
          locks,
          weekQualityDone,
          weekAnswersDip: dipTrim,
          ...(statedQualityDay && qualityRunForDay
            ? {
                statedQualityDay: true,
                quality: {
                  label: qualityRunForDay.label,
                  dose: "short" as const,
                  target_distance_km: qualityRunForDay.target_distance_km ?? null,
                },
              }
            : {}),
        });
        // An easy day the morning left alone carries no adjustment at all.
        if (run.kind_label !== "easy" || adj.changed || adj.why) {
          today_adjustment = adj;
          if (adj.changed) {
            planned_runs = runs.slice();
            let moved = applyRunDayIntensity(run, adj, z2, qualityRunForDay);
            if (adj.kind === "quality" && adj.dose === "short") moved = { ...moved, dose: "short" as const };
            // The stated session's structure travels only on a run that IS that session:
            // opened onto an easy day it comes with it, and a quality day the morning made
            // easy (or rest) drops it.
            if (moved.kind_label === "quality" && qualityRunForDay?.stated_quality && !moved.stated_quality)
              moved = { ...moved, stated_quality: qualityRunForDay.stated_quality };
            else if (moved.kind_label !== "quality" && moved.stated_quality) {
              const { stated_quality: _dropped, ...rest } = moved;
              moved = rest;
            }
            runs[index] = moved;
          }
        }
      } catch {
        today_adjustment = null;
      }
    }
  }

  // The days they called optional say so on the run itself.
  if (optionalDows.size) {
    const mark = (run: RunPlanPrescription): RunPlanPrescription =>
      isOptional(run)
        ? { ...run, optional: true as const, note: pickDayVariant(OPTIONAL_RUN_NOTES, week_start, "run-optional") }
        : run;
    runs.forEach((run, i) => (runs[i] = mark(run)));
    planned_runs = planned_runs?.map(mark) ?? null;
  }

  const choiceLine = waitingRace
    ? pickDayVariant(
        RUN_RACE_WAITS_VARIANTS,
        week_start,
        "run-race-waits"
      )(
        raceShortName(waitingRace),
        new Date(`${waitingRace.date}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" })
      )
    : null;

  // A chosen week of a few easy runs says three things: what it is, why it is that size,
  // and whose choice. Every line the engine weighed stays in `rationale_facts`.
  let said = choiceLine ? [...rationale, choiceLine] : rationale;
  if (
    chosenCut &&
    !taper &&
    !postRaceResume &&
    !raceWeekAhead &&
    !weekMove &&
    runs.length >= 1 &&
    runs.length <= 3 &&
    runs.every((run) => run.kind_label === "easy" && run.target_distance_km != null)
  ) {
    const kms = runs.map((run) => Number(run.target_distance_km));
    const each = distanceWords(kms[0], athleteUnits().distance, { approx: true });
    const size = kms.every((km) => km === kms[0]) ? `, ${each}${runs.length > 1 ? " each" : ""}` : "";
    const optional = runs.some((run) => run.optional) && runs.length > 1 ? ", one of them optional" : "";
    const what = `${["One easy run", "Two easy runs", "Three easy runs"][runs.length - 1]} this week${size}${optional}.`;
    const health = firmHold || softHold ? rationale.find((line) => line.includes(holdMarkerPhrase(firmHold ?? softHold))) : null;
    const [lines, key] = recoveryWeek
      ? ([CHOSEN_WHY_RECOVERY_WEEK, "run-chosen-why-recovery-week"] as const)
      : recoveryDown
        ? ([CHOSEN_WHY_RECOVERY_DOWN, "run-chosen-why-recovery-down"] as const)
        : spiking
          ? ([CHOSEN_WHY_SPIKE, "run-chosen-why-spike"] as const)
          : easyHeld
            ? ([CHOSEN_WHY_HELD, "run-chosen-why-held"] as const)
            : statedEasyKm != null
              ? ([CHOSEN_WHY_STATED, "run-chosen-why-stated"] as const)
              : ([CHOSEN_WHY_USUAL, "run-chosen-why-usual"] as const);
    said = [
      what,
      health ?? pickDayVariant(lines, week_start, key),
      choiceLine ?? pickDayVariant(RUN_CHOSEN_CUT_VARIANTS, week_start, "run-chosen-cut"),
    ];
  }

  return {
    available: true,
    week_start,
    runs,
    rationale: said,
    ...(said !== rationale ? { rationale_facts: rationale } : {}),
    quality_focus,
    mix_summary,
    why,
    why_mi: weekWhy("mi"),
    goal_feasibility,
    today_adjustment,
    ...(planned_runs ? { planned_runs } : {}),
    adapt: { locks, trimmed: qualityShort, dip: dipTrim, today: adjustToday },
  };
}

// ---------------------------------------------------------------------------
// (3) runIntensityDiscipline — is the easy running actually easy?
//
// runVarietyRead below asks whether anything HARD is happening. This asks the
// opposite question, and it is the one that goes unasked: a runner whose every
// outing finishes a handful of beats under threshold has plenty of hard work and
// no easy work at all, so the hard days never land and the easy days never
// recover. Nothing in the app said so, because "easy" was a LABEL on the plan
// rather than a reading of what the run actually cost.
//
// The whole judgement comes from the PERSONAL model (classifyRunEffort against
// getHrModel's own bands) — never a population band, never a second zone opinion.
// When the model cannot speak the read returns null and the surfaces stay quiet:
// absence is neutral here, exactly as it is in hr-model itself. A caution
// manufactured out of a thin model would be the worst possible version of this
// feature, since it would fire hardest on the athlete Cairn knows least.
// ---------------------------------------------------------------------------
const RUN_INTENSITY_WINDOW_DAYS = 14;
// Three classified runs is where a DISTRIBUTION starts. Below it, "none of them
// were easy" describes a fortnight with two runs in it, not a training habit.
const RUN_INTENSITY_MIN_CLASSIFIED = 3;
// With the current classifier, easy ⟺ at-or-under the ceiling, so zero easy runs
// among three classified already forces three above it and this guard cannot bind.
// It stays as a belt: if classifyRunEffort ever grows a band that is neither easy
// nor above the ceiling, a single hard run must still not read as a pattern.
const RUN_INTENSITY_MIN_ABOVE_EASY = 2;

// ---- the CHRONIC read (round W3.4, rule 3) ----
// `compressed` above is an ACUTE, absolute finding: a fortnight in which NOTHING
// read easy. That is the right shape for an athlete who has stopped running easy
// altogether, and it says nothing at all about the far commoner one — who still
// logs the occasional genuine easy run while the majority of their easy days creep
// above the ceiling. That is intensity compression too, and it is the version that
// actually costs the hard days.
//
// So a second, wider window asks the proportional question: over ~3 weeks, did MOST
// classified runs finish above this athlete's own easy ceiling? Deliberately a
// MAJORITY rather than a count, because a count is what turns "three hot runs in a
// twenty-run block" into a caution — a block like that is a normal polarized month,
// not a compressed one.
//
// The floor is higher than the acute read's for the same reason the window is wider:
// six classified runs is where "most of them" starts describing a habit.
const RUN_INTENSITY_CHRONIC_WINDOW_DAYS = 21;
const RUN_INTENSITY_CHRONIC_MIN_CLASSIFIED = 6;

/** The proportional, multi-week counterpart to `compressed`. Null below its floor. */
export interface RunIntensityChronic {
  window_days: number;
  runs_classified: number;
  easy_count: number;
  above_easy_count: number;
  /** Strictly MORE than half of the classified runs finished above the easy ceiling. */
  drifting: boolean;
}

export interface RunIntensityDiscipline {
  /** `compressed` is the finding: hard work everywhere, easy work nowhere. */
  status: "polarized" | "compressed" | "insufficient";
  window_days: number;
  runs_classified: number;
  easy_count: number;
  above_easy_count: number;
  /** The personal model's raw Z2 top, bpm — the zone edge, not the spoken ceiling. */
  z2_top: number;
  /** The athlete's OWN easy ceiling, bpm (`easyCeiling`: Z2 top + the noise tolerance).
   * THE number every athlete-facing and prompt surface names. A measurement, never a grade. */
  easy_ceiling_bpm: number;
  lthr: number;
  /** Whether the plan actually asks for easy running (see easyRunningIsPrescribed). */
  easy_prescribed: boolean;
  /**
   * The wider PROPORTIONAL read beside the acute one. Null below its own sample
   * floor — absence is neutral here exactly as it is for the acute status.
   */
  chronic: RunIntensityChronic | null;
  /** MACHINE register — third-person evidence prose. The athlete hears SIGNAL_VOICE. */
  summary: string;
  /**
   * MACHINE register for the CHRONIC finding, when there is one. Separate from
   * `summary` because they are different claims about different windows, and the
   * observation that speaks one must never be able to pick up the other's numbers.
   */
  chronic_summary: string | null;
}

/** The compact form that rides in `run_variety` for the weekly read + insight sites. */
export interface RunIntensityBalance {
  status: "polarized" | "compressed";
  window_days: number;
  runs_classified: number;
  easy_count: number;
  above_easy_count: number;
  /** The athlete's own easy ceiling (`easyCeiling`) — the one number a prompt sees. */
  easy_ceiling_bpm: number;
}

// Does the athlete's week ask for easy running at all? Read off the STATED run days
// (an easy or long day is easy running asked for) rather than off weeklyRunPlan: the
// deterministic engine prescribes easy mileage for essentially every runner, so
// consulting it would answer "yes" unconditionally and the field would carry no
// information. The stated calendar is what the athlete is actually working from, so a
// "yes" here means the easy runs the read is missing were genuinely asked for.
function easyRunningIsPrescribed(): boolean {
  try {
    // The athlete's usual week: this read spans weeks, so a one-week move is not its question.
    return (getStandingEnduranceSchedule()?.days ?? []).some((day) => day.kind === "easy" || day.kind === "long");
  } catch {
    return false;
  }
}

export function runIntensityDiscipline(date?: string): RunIntensityDiscipline | null {
  const d = String(date || localDateISO()).slice(0, 10);
  const model = getHrModel(d);
  // No model, no reading. Not a caution — silence.
  if (model.confidence === "insufficient" || model.lthr == null || !model.zones) return null;
  const z2Top = model.zones.z2_top;
  const lthr = model.lthr;
  // A ceiling this low is corrupt strap data, not a small athlete: the field-test
  // path floors LTHR at 100 bpm, but the fallback path has no floor, so a few
  // garbage max-HR rows can put "easy" at single digits — and this surface would
  // then speak that number to the athlete with confidence. Implausible model,
  // same answer as no model.
  if (!Number.isFinite(z2Top) || z2Top < 100) return null;
  // The line "above the easy ceiling" is drawn at, and the number every sentence names.
  const ceilingBpm = easyCeilingFromZ2Top(z2Top);
  // −1: the SQL range is inclusive of both `since` and the read date, so a span of
  // WINDOW−1 back is what makes the window actually hold fourteen days, not fifteen.
  const since = isoDaysAgo(d, RUN_INTENSITY_WINDOW_DAYS - 1);
  // ONE bounded pass over the WIDER of the two windows, sliced by date for the
  // narrower — the same shape getRecoverySummary uses for its 7/30-day pair, and one
  // query rather than two against the same table for the same rows.
  const chronicSince = isoDaysAgo(d, RUN_INTENSITY_CHRONIC_WINDOW_DAYS - 1);

  // `rpe` is the athlete's own stated effort on the linked activity row: a run they
  // SAID was easy (the talk-test band, stated-effort.ts) is easy running whatever its
  // average — the athlete's word outranks a line drawn from a model.
  type IntensityRow = { date: string; avg_hr: number | null; minutes: number | null; rpe: number | null };
  let rows: IntensityRow[] = [];
  try {
    rows = db
      .prepare(
        `SELECT g.date AS date, g.avg_hr AS avg_hr, COALESCE(g.moving_min, g.duration_min) AS minutes, a.rpe AS rpe
           FROM garmin_activities g LEFT JOIN activities a ON a.id = g.activity_id
          WHERE LOWER(COALESCE(g.type,'')) LIKE '%run%' AND g.avg_hr IS NOT NULL AND g.avg_hr > 0
            AND g.date >= ? AND g.date <= ?
          ORDER BY g.date`
      )
      .all(chronicSince, d) as IntensityRow[];
  } catch {
    return null;
  }

  const tally = (list: typeof rows) => {
    let runs_classified = 0;
    let easy_count = 0;
    let above_easy_count = 0;
    for (const row of list) {
      const hr = Number(row.avg_hr);
      if (!Number.isFinite(hr)) continue;
      const minutes = row.minutes == null ? null : Number(row.minutes);
      const effort = classifyRunEffort(hr, minutes, model);
      if (effort === "unknown") continue;
      runs_classified += 1;
      if (isStatedEasyRpe(row.rpe)) {
        easy_count += 1;
        continue;
      }
      if (effort === "easy") easy_count += 1;
      if (!isEasyHr(hr, model)) above_easy_count += 1;
    }
    return { runs_classified, easy_count, above_easy_count };
  };

  const acute = tally(rows.filter((row) => String(row.date) >= String(since)));
  const { runs_classified, easy_count, above_easy_count } = acute;
  const chronicTally = tally(rows);
  const chronic: RunIntensityChronic | null =
    chronicTally.runs_classified >= RUN_INTENSITY_CHRONIC_MIN_CLASSIFIED
      ? {
          window_days: RUN_INTENSITY_CHRONIC_WINDOW_DAYS,
          ...chronicTally,
          // STRICTLY more than half. An even split is not a majority, and on the
          // small counts this read runs on that boundary is one run wide.
          drifting: chronicTally.above_easy_count * 2 > chronicTally.runs_classified,
        }
      : null;

  const easy_prescribed = easyRunningIsPrescribed();
  const status: RunIntensityDiscipline["status"] =
    runs_classified < RUN_INTENSITY_MIN_CLASSIFIED
      ? "insufficient"
      : easy_count === 0 && above_easy_count >= RUN_INTENSITY_MIN_ABOVE_EASY
        ? "compressed"
        : "polarized";

  const plural = (n: number) => (n === 1 ? "run" : "runs");
  const prescribed = easy_prescribed ? ", and the plan does ask for easy running" : "";
  const summary =
    status === "compressed"
      ? `Across the last ${RUN_INTENSITY_WINDOW_DAYS} days, ${above_easy_count} of ${runs_classified} classified ${plural(runs_classified)} finished above this athlete's own easy ceiling of ${ceilingBpm} bpm (threshold around ${lthr} bpm) and none read easy${prescribed}.`
      : status === "polarized"
        ? `Across the last ${RUN_INTENSITY_WINDOW_DAYS} days, ${easy_count} of ${runs_classified} classified ${plural(runs_classified)} read easy and ${above_easy_count} sat above the ${ceilingBpm} bpm easy ceiling.`
        : `Only ${runs_classified} ${plural(runs_classified)} in the last ${RUN_INTENSITY_WINDOW_DAYS} days can be read against this athlete's heart-rate model — too thin to describe the easy/hard split.`;

  const chronic_summary = chronic?.drifting
    ? `Across the last ${RUN_INTENSITY_CHRONIC_WINDOW_DAYS} days, ${chronic.above_easy_count} of ${chronic.runs_classified} classified ${plural(chronic.runs_classified)} finished above this athlete's own easy ceiling of ${ceilingBpm} bpm — most of the easy running has drifted up${prescribed}.`
    : null;

  return {
    status,
    window_days: RUN_INTENSITY_WINDOW_DAYS,
    runs_classified,
    easy_count,
    above_easy_count,
    z2_top: z2Top,
    easy_ceiling_bpm: ceilingBpm,
    lthr,
    easy_prescribed,
    chronic,
    summary,
    chronic_summary,
  };
}

// The compact sub-object that travels with `run_variety`. Deliberately silent on
// the "insufficient" read: a bundle that says "there is not enough here to say"
// is noise in every prompt that carries it, and the absence says the same thing.
function intensityBalance(date: string): RunIntensityBalance | null {
  // The SAME memo key dayPlanningSignalState uses, so the signal state and this
  // compact form are two views of ONE computation per snapshot. Unwrapped, a run
  // logged mid-request could hand the weekly read a different fortnight than the
  // Brief just spoke about — the exact divergence dayRead()'s unifiedState exists
  // to prevent, one layer down.
  const read = brainSignal(`run_intensity:${date}`, () => runIntensityDiscipline(date));
  if (!read || read.status === "insufficient") return null;
  return {
    status: read.status,
    window_days: read.window_days,
    runs_classified: read.runs_classified,
    easy_count: read.easy_count,
    above_easy_count: read.above_easy_count,
    easy_ceiling_bpm: read.easy_ceiling_bpm,
  };
}

// ---------------------------------------------------------------------------
// (3b) runVarietyRead — the endurance mirror of performance.varietyRead.
//     Flags mono-stimulus running and names the missing stimulus.
//
// It also CARRIES the intensity balance above, which is how that read reaches the
// weekly read and the insight generator: `run_variety` is already in the ENDURANCE
// projection bundle, and a second context key would be a second thing to keep in
// sync for one sub-object. The variety NOTE is unchanged — an intensity finding
// alone returns a note-less row, so nothing renders a nudge that was never earned
// (renderRunPlan gates its variety line on `note`).
// ---------------------------------------------------------------------------
const RUN_VARIETY_WINDOW_DAYS = 42; // ~6 weeks
const RUN_VARIETY_MIN_RUNS = 6;

export interface RunVarietyRead {
  note: string;
  suggestions: string[];
  intensity_balance?: RunIntensityBalance | null;
}

export function runVarietyRead(date?: string): RunVarietyRead | null {
  const d = date || localDateISO();
  const intensity = intensityBalance(d);
  // A variety finding carries the balance; a bare compressed balance still ships,
  // with no note, so the finding reaches the prompt payload without inventing a
  // variety nudge. A merely-polarized balance rides along and never travels alone.
  const withIntensity = (finding: { note: string; suggestions: string[] } | null): RunVarietyRead | null => {
    if (finding) return { ...finding, intensity_balance: intensity };
    if (intensity?.status === "compressed") return { note: "", suggestions: [], intensity_balance: intensity };
    return null;
  };
  const since = isoDaysAgo(d, RUN_VARIETY_WINDOW_DAYS);
  const patterns = enduranceSportPatterns(getProfile()?.endurance_sport);
  const aSport = activitySportWhere("a", patterns);

  let rows: any[] = [];
  try {
    rows = db
      .prepare(
        `SELECT a.date AS date, a.type AS type, a.source AS source, a.external_id AS external_id,
              a.duration_min AS duration_min, a.distance_km AS distance_km, a.distance_km AS km,
              g.te_label AS te_label, g.anaerobic_te AS anaerobic_te, g.hr_zones_json AS hr_zones_json
         FROM activities a LEFT JOIN garmin_activities g ON g.activity_id = a.id
        WHERE a.date >= ? AND a.date <= ? AND (${aSport.sql})
        ORDER BY a.date`
      )
      .all(since, d, ...aSport.params) as any[];
    // One run, one row: a hand log shadowing the watch's row would double the count
    // and fake a "same distance on repeat" read.
    rows = withoutShadowActivities(rows);
  } catch {
    return null;
  }

  if (rows.length < RUN_VARIETY_MIN_RUNS) return withIntensity(null); // not enough runs to read variety honestly

  const HARD = new Set(["TEMPO", "THRESHOLD", "VO2MAX", "ANAEROBIC", "LACTATE_THRESHOLD"]);
  let hardRuns = 0;
  let longest = 0;
  const distances: number[] = [];
  for (const r of rows) {
    const label = String(r.te_label ?? "").toUpperCase();
    const anaerobic = Number(r.anaerobic_te ?? 0);
    let z45 = 0;
    try {
      const z = r.hr_zones_json ? JSON.parse(r.hr_zones_json) : null;
      if (Array.isArray(z))
        for (const it of z) {
          if (Number(it?.zone) >= 4) z45 += Number(it?.secs ?? it?.seconds ?? 0) || 0;
        }
    } catch {
      /* ignore */
    }
    if (HARD.has(label) || anaerobic >= 2 || z45 >= 240) hardRuns++;
    const km = Number(r.km);
    if (Number.isFinite(km) && km > 0) {
      distances.push(km);
      if (km > longest) longest = km;
    }
  }

  // Mono-stimulus tells, most useful first.
  if (hardRuns === 0) {
    return withIntensity({
      note: `All ${rows.length} of your last runs have been easy aerobic — no faster work in 6 weeks. A weekly tempo, threshold or interval session would lift your ceiling without adding much mileage.`,
      suggestions: [
        "A tempo run (sustained comfortably-hard)",
        "Threshold intervals (e.g. 5 × 1km)",
        "VO2 intervals (e.g. 6 × 800m)",
      ],
    });
  }
  // Same distance over and over (low spread) → missing a long run / variety.
  if (distances.length >= RUN_VARIETY_MIN_RUNS) {
    const mean = distances.reduce((a, b) => a + b, 0) / distances.length;
    const spread = Math.sqrt(distances.reduce((a, b) => a + (b - mean) ** 2, 0) / distances.length);
    if (mean > 0 && spread / mean < 0.15) {
      return withIntensity({
        note: `Almost every run is the same ${distanceWords(mean, athleteUnits().distance, { approx: true })} — your training is one distance on repeat. Mixing in a genuinely long run and a shorter, faster session would round it out.`,
        suggestions: [
          "A longer easy run (build aerobic durability)",
          "A short quality session (tempo or intervals)",
          "A recovery-paced shakeout",
        ],
      });
    }
  }
  return withIntensity(null);
}

// ---------------------------------------------------------------------------
// (4) enduranceTestsDue — running fitness re-tests (the endurance mirror of
//     performance.testsDue). Plain-words "why", kind:'endurance'.
// ---------------------------------------------------------------------------
const HARD_EFFORT_STALE_DAYS = 28; // no quality effort in ~4 weeks → time-trial worth it
const VO2_STALE_DAYS = 90; // VO2max reading older than ~3 months → refresh it

export function enduranceTestsDue(date?: string): { exercise: string; kind: "endurance"; why: string }[] {
  const d = date || localDateISO();
  const profile = getProfile();
  const goal = getEnduranceGoal(d);

  // Gate on RUNNING intent or history, not merely on being an endurance athlete.
  // Cycling, swimming and hiking remain first-class training signals, but must
  // never trigger a one-mile/5k or max-effort running test.
  const patterns = RUN_SPORT_PATTERNS;
  const aSport = activitySportWhere("a", patterns);
  let runCount = 0;
  try {
    const c = db
      .prepare(`SELECT COUNT(*) AS n FROM activities a WHERE a.date >= ? AND (${aSport.sql})`)
      .get(isoDaysAgo(d, 90), ...aSport.params) as any;
    runCount = Number(c?.n ?? 0);
  } catch {
    /* keep 0 */
  }
  const configuredSports = configuredEnduranceSportKeys(profile?.endurance_sport, false);
  const goalText = `${goal?.event || ""} ${goal?.label || ""}`;
  const explicitRunningGoal =
    !!goal && (configuredSports.includes("run") || /\b(run|running|5k|10k|half|marathon|trail)\b/i.test(goalText));
  const isRunner = explicitRunningGoal || runCount > 0;
  if (!isRunner) return [];

  const out: { exercise: string; kind: "endurance"; why: string }[] = [];

  // (a) No hard/quality effort in N weeks → a time-trial re-reads pace + estimates fitness.
  let lastHard: string | null = null;
  try {
    const r = db
      .prepare(
        `SELECT MAX(a.date) AS last FROM activities a JOIN garmin_activities g ON g.activity_id = a.id
        WHERE (${aSport.sql})
          AND (UPPER(COALESCE(g.te_label,'')) IN ('TEMPO','THRESHOLD','VO2MAX','ANAEROBIC','LACTATE_THRESHOLD')
               OR COALESCE(g.anaerobic_te,0) >= 2)`
      )
      .get(...aSport.params) as any;
    lastHard = r?.last ?? null;
  } catch {
    /* keep null */
  }
  const hardDays = lastHard
    ? Math.round((Date.parse(d + "T00:00:00Z") - Date.parse(lastHard + "T00:00:00Z")) / 864e5)
    : null;
  if (runCount >= 3 && (hardDays == null || hardDays > HARD_EFFORT_STALE_DAYS)) {
    out.push({
      exercise: "1-mile or 5k time-trial",
      kind: "endurance",
      why:
        hardDays == null
          ? "You've been running all easy — a 1-mile or 5k time-trial would re-read your real pace and estimate your current fitness."
          : `It's been ~${Math.round(hardDays / 7)} weeks since a hard effort — a 1-mile or 5k time-trial re-anchors your pace and fitness.`,
    });
  }

  // (b) VO2max reading older than ~90 days → a max-effort Garmin run refreshes it.
  let lastVo2: string | null = null;
  try {
    const a = db.prepare(`SELECT MAX(date) AS last FROM garmin_daily_metrics WHERE vo2max IS NOT NULL`).get() as any;
    const b = db.prepare(`SELECT MAX(date) AS last FROM garmin_activities WHERE vo2max IS NOT NULL`).get() as any;
    const cands = [a?.last, b?.last].filter((x) => typeof x === "string" && x);
    lastVo2 = cands.length ? cands.sort().slice(-1)[0] : null;
  } catch {
    /* keep null */
  }
  if (lastVo2) {
    const vo2Days = Math.round((Date.parse(d + "T00:00:00Z") - Date.parse(lastVo2 + "T00:00:00Z")) / 864e5);
    if (vo2Days > VO2_STALE_DAYS) {
      out.push({
        exercise: "Max-effort outdoor run (VO2max refresh)",
        kind: "endurance",
        why: `Your VO2max estimate is ~${Math.round(vo2Days / 30)} months old — a hard, sustained outdoor run lets your watch refresh it.`,
      });
    }
  }

  return out.slice(0, 3);
}

// ---------------------------------------------------------------------------
// The old apply path — retired. A week of runs used to be written onto plan days as
// cardio items (setWeeklyRuns); runs now come from the stated run days and this engine,
// computed live on every read, so there is nothing to apply. Shared by REST
// (`POST /api/program/run-plan/apply`) and MCP (`apply_run_plan`), which keep their
// shapes and answer with the designed {ok:false} signal.
// ---------------------------------------------------------------------------
export const RUN_PLAN_IS_LIVE =
  "Runs aren't applied to the plan any more — this week's runs follow your stated run days and update on their own.";

export function buildRunPlanProposal(_date?: string): { ok: false; error: string } | { ok: true; proposal: any } {
  return { ok: false, error: RUN_PLAN_IS_LIVE };
}
