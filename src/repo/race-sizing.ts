// How big a race build is, for this race and this person.
//
// The ramp (run-ramp.ts) is pure arithmetic: it is HANDED the person as a `RaceSizing`. This
// module reads that person once, off what is already on record (their run days, their own
// easy pace, the race's target, their age, the running they said a week has room for), and
// hands it to the ramp beside the last race's lessons. `rampInputsForRace` is the one set
// weeklyRunPlan, the race ladder and the planned-dose read all take, resolved as of the
// week's Monday, so a plan reads the same from every morning of it.
//
// Nothing here asks the athlete anything, and an input that is not known leaves the
// standard build standing. `sized_on` names the facts that shaped the figure, for a surface
// to put into words.

import { db } from "../db.js";
import { mondayOf } from "../lib/dates.js";
import { median, round2 } from "../lib/numbers.js";
import { withoutShadowActivities } from "./activity-shadow.js";
import { rampLeversForRace } from "./build-levers.js";
import { activitySportWhere, RUN_SPORT_PATTERNS } from "./endurance-sports.js";
import { cutReaffirmation } from "./cut-target.js";
import { getHrModel } from "./hr-model.js";
import { getProfile, getStandingEnduranceSchedule } from "./profile.js";
import { raceRunDates } from "./race-recovery.js";
import { copyDeep, requestMemo } from "./request-memo.js";
import { personalRunReadForRow } from "./run-intensity.js";
import {
  fitDemandKm,
  MARATHON_FROM_KM,
  MASTERS_AGE,
  peakLongKm,
  peakWeeklyKm,
  type RaceSizing,
  type RampLevers,
} from "./run-ramp.js";
import { addDaysISO, localDateISO } from "./shared.js";
import { namesQualityRun } from "./stated-effort.js";
import { getTrainingIntent } from "./training-intent.js";

/** The race a build is sized for: any part of an endurance goal. */
export interface RaceSizingGoal {
  distance_km?: number | null;
  target?: string | null;
}

/** The most running they said a week has room for, in minutes or in kilometres. */
export interface WeeklyRunCap {
  minutes?: number | null;
  km?: number | null;
}

/**
 * One fact the build is sized on, for a surface to say. `value` is in the fact's own unit:
 * runs a week, the long run's km inside three hours, the weekly ceiling's km, their age.
 */
export interface RaceSizedOn {
  on: "run_days" | "long_run_time" | "stated_time" | "finish_only" | "weight_cut" | "time_target" | "age";
  value: number | null;
}

export type PersonalRaceSizing = RaceSizing & { sized_on: RaceSizedOn[] };

const EASY_PACE_WINDOW_DAYS = 42;
const EASY_PACE_MIN_RUNS = 3;
const EASY_PACE_MIN_KM = 3;
/** Minutes per km outside this is a mistyped distance or a walk, never an easy run. */
const PACE_BAND = { min: 3, max: 15 } as const;
const RUN_DAY_WEEKS = 6;

const positive = (v: unknown): number | null => {
  const n = Number(v);
  return v != null && Number.isFinite(n) && n > 0 ? n : null;
};

/** Is there a finish TIME (or a pace) in the target's words? "Finish 13.1 miles" has none. */
function namesATime(target: string): boolean {
  return (
    /\d\s*:\s*\d{2}/.test(target) ||
    /\b(?:sub|under|below|faster than|quicker than)[\s-]*\d/i.test(target) ||
    /\d\s*(?:h(?:rs?|ours?)?(?![a-z])|m(?:ins?|inutes?)\b|min\b)/i.test(target)
  );
}

function namesOnlyFinishing(target: string): boolean {
  return /\b(?:finish(?:ing)?|complet(?:e|ing)|(?:get(?:ting)?|make it) (?:a?round|through)|just (?:run|do) it)\b/i.test(
    target
  );
}

interface RunRow {
  date: string;
  type: string;
  distance_km: number;
  duration_min: number | null;
  avg_hr: number | null;
  hr_minutes: number | null;
  g_name: string | null;
  raw_text: string | null;
  notes: string | null;
  source: string | null;
  external_id: string | null;
  zones: string | null;
  structure: string | null;
  laps: string | null;
}

/** The runs of the `days` before `monday`, a hand-typed shadow of a synced one left out. */
function runsBefore(monday: string, days: number): RunRow[] {
  const sport = activitySportWhere("a", RUN_SPORT_PATTERNS);
  const rows = db
    .prepare(
      `SELECT a.date, a.type, a.distance_km, a.duration_min, a.source, a.external_id, a.raw_text, a.notes,
              g.avg_hr, COALESCE(g.moving_min, g.duration_min, a.duration_min) AS hr_minutes, g.name AS g_name,
              g.hr_zones_json AS zones, g.structure_json AS structure, g.laps_json AS laps
         FROM activities a LEFT JOIN garmin_activities g ON g.activity_id = a.id
        WHERE a.date >= ? AND a.date < ? AND a.distance_km > 0 AND (${sport.sql})
        GROUP BY a.id`
    )
    .all(addDaysISO(monday, -days) ?? monday, monday, ...sport.params) as unknown as RunRow[];
  return withoutShadowActivities(rows);
}

/**
 * Their own easy pace: the median minutes per km of the last six weeks' runs that were neither
 * hard nor a race. Null under three of them: then no time cap applies, and nothing is said
 * about one.
 */
export function ownEasyPaceMinPerKm(monday: string): number | null {
  const races = raceRunDates(addDaysISO(monday, -EASY_PACE_WINDOW_DAYS), monday);
  const model = (() => {
    let read: ReturnType<typeof getHrModel> | null | undefined;
    return () => (read === undefined ? (read = getHrModel(monday)) : read);
  })();
  const paces = runsBefore(monday, EASY_PACE_WINDOW_DAYS)
    .filter((r) => r.distance_km >= EASY_PACE_MIN_KM && positive(r.duration_min) != null && !races.has(r.date))
    .filter((r) => !namesQualityRun(r.g_name) && !namesQualityRun(r.raw_text) && !personalRunReadForRow(r, model)?.hard)
    .map((r) => Number(r.duration_min) / r.distance_km)
    .filter((pace) => pace >= PACE_BAND.min && pace <= PACE_BAND.max);
  return paces.length >= EASY_PACE_MIN_RUNS ? round2(median(paces) ?? 0) || null : null;
}

/** The runs in their ordinary week: the days they stated, else what the last weeks held. */
function ordinaryRunDays(monday: string): number | null {
  const stated = (getStandingEnduranceSchedule()?.days ?? []).filter((day) => !day.optional).length;
  let days: number | null = stated || null;
  if (days == null) {
    const byWeek = new Map<string, Set<string>>();
    for (const r of runsBefore(monday, 7 * RUN_DAY_WEEKS)) {
      const week = mondayOf(r.date);
      byWeek.set(week, (byWeek.get(week) ?? new Set()).add(r.date));
    }
    const counts = [...byWeek.values()].map((dates) => dates.size);
    days = counts.length >= 3 ? Math.round(median(counts) ?? 0) || null : null;
  }
  // Running that supports the lifting is three runs at most, whatever else is stated.
  return days != null && getTrainingIntent().endurance_role === "supporting" ? Math.min(3, days) : days;
}

/**
 * The person, as the race arithmetic reads them, for the week of `asOf`. Null with no race
 * distance to size, or one too short to have a volume ramp at all. `weeklyCap` is the
 * running they said a week has room for; minutes are read at their own easy pace.
 */
export function raceSizingFor(
  goal: RaceSizingGoal | null | undefined,
  asOf?: string,
  opts?: { weeklyCap?: WeeklyRunCap | null }
): PersonalRaceSizing | null {
  const km = positive(goal?.distance_km);
  if (km == null || peakWeeklyKm(km) == null) return null;
  const monday = mondayOf(String(asOf || localDateISO()).slice(0, 10));
  const target = String(goal?.target ?? "").trim();
  const cap = opts?.weeklyCap ?? null;
  return requestMemo(
    `race_sizing:${monday}:${km}:${target}:${cap?.minutes ?? ""}:${cap?.km ?? ""}`,
    () => {
      const pace = safe(() => ownEasyPaceMinPerKm(monday));
      const capKm = [
        positive(cap?.km),
        pace != null && positive(cap?.minutes) != null ? Number(cap?.minutes) / pace : null,
      ]
        .filter((v): v is number => v != null)
        .map((v) => Math.round(v * 10) / 10);
      // Losing weight on purpose is not when a build past the half reaches for its full size.
      const weightCut = km > MARATHON_FROM_KM && safe(() => cutReaffirmation(monday).reaffirmed) === true;
      const timed = namesATime(target);
      const age = safe(() => positive(getProfile()?.age));
      const sizing: RaceSizing = {
        run_days: safe(() => ordinaryRunDays(monday)),
        easy_pace_min_per_km: pace,
        weekly_cap_km: capKm.length ? Math.min(...capKm) : null,
        finish_only: !timed && namesOnlyFinishing(target),
        weight_cut: weightCut,
        time_target: timed,
        down_week_every: age != null && age >= MASTERS_AGE ? 3 : null,
        taper_weeks: km > MARATHON_FROM_KM ? 2 : null,
      };
      return { ...sizing, sized_on: sizedOn(km, sizing, age) };
    },
    copyDeep
  );
}

/** The facts that moved a figure of this build, in the order a sentence would take them. */
function sizedOn(km: number, sizing: RaceSizing, age: number | null): RaceSizedOn[] {
  const out: RaceSizedOn[] = [];
  const without = (key: keyof RaceSizing): RaceSizing => ({ ...sizing, [key]: null });
  if (fitDemandKm(km, sizing) !== fitDemandKm(km, without("run_days")))
    out.push({ on: "run_days", value: sizing.run_days ?? null });
  const long = peakLongKm(km, sizing);
  if (long < peakLongKm(km, without("easy_pace_min_per_km"))) out.push({ on: "long_run_time", value: long });
  const cap = sizing.weekly_cap_km ?? null;
  if (cap != null && cap < (peakWeeklyKm(km, sizing) ?? 0)) out.push({ on: "stated_time", value: cap });
  if (sizing.finish_only) out.push({ on: "finish_only", value: null });
  if (sizing.weight_cut) out.push({ on: "weight_cut", value: null });
  if (long > peakLongKm(km, without("time_target"))) out.push({ on: "time_target", value: null });
  if (sizing.down_week_every === 3) out.push({ on: "age", value: age });
  return out;
}

/**
 * Everything the ramp takes for a race beyond the running itself: the sizing, and the last
 * race's lessons (build-levers.ts) read against the figures that sizing gives. The ONE set
 * for the week, the ladder and the planned dose. Never throws; null with no race to size.
 */
export function rampInputsForRace(
  goal: RaceSizingGoal | null | undefined,
  asOf?: string,
  opts?: { weeklyCap?: WeeklyRunCap | null }
): RampLevers | null {
  const sizing = safe(() => raceSizingFor(goal, asOf, opts));
  const levers = rampLeversForRace(goal?.distance_km, asOf, sizing);
  return levers || sizing ? { ...levers, ...(sizing ? { sizing } : {}) } : null;
}

function safe<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}
