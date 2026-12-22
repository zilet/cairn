// The rest of the year, for someone whose running supports the lifting.
//
// Between builds the ordinary ~10% step had nothing to climb to and nothing to stop it: a
// supporting runner with no race went on growing, then took a "down week" every fourth
// week from a build that was not one. So with no race inside its build window the running
// HOLDS where it is. Endurance holds on about a third to two thirds less volume when the
// hard session stays (coachingEvidence.ts `maintenance-dose`), so after a race the week
// comes back to a share of what the build had reached, not to all of it.
//
// One read for the engine (weeklyRunPlan) and the ladder (raceLadderFor): `buildInputsForRace`
// carries when the build opens beside the sizing and the lessons, so both hold and open on
// the same Monday. Endurance-led running (co-primary, primary) never comes here.

import { addDaysISO, daysBetweenISO } from "../lib/dates.js";
import { round1 } from "../lib/numbers.js";
import { RUN_SPORT_PATTERNS } from "./endurance-sports.js";
import { raceBuildOpensOn, raceBuildOpensWeeks } from "./profile.js";
import { weeklyKm } from "./program-state.js";
import { raceEffortBefore, raceRunDates } from "./race-recovery.js";
import { rampInputsForRace } from "./race-sizing.js";
import { copyFlat, requestMemo } from "./request-memo.js";
import { preRaceRunCapacity } from "./run-capacity.js";
import { peakWeeklyKm, type RampLevers, raceRunwayWeeks } from "./run-ramp.js";
import { getTrainingIntent, isStrengthLedIntent } from "./training-intent.js";

/** After a race the held week is this share of the week the build had reached. */
export const MAINTENANCE_SHARE_OF_PEAK = 0.6;
/** A held week's long run: half the week, or this when half is less. Never past the longest already run. */
export const MAINTENANCE_LONG_MIN_KM = 10;
export const MAINTENANCE_LONG_WEEK_SHARE = 0.5;
/** The held level is the middle of this many closed weeks: one light week is not the new level. */
const HELD_LEVEL_WEEKS = 6;
const HELD_LEVEL_MIN_WEEKS = 3;
/** A base too small for the usual window opens the build this many weeks sooner at most. */
const EARLY_OPENING_MAX_WEEKS = 8;

interface HoldGoal {
  is_race?: boolean;
  date?: string | null;
  distance_km?: number | null;
  target?: string | null;
  weekly_km?: number | null;
}

/** They SAID running supports the rest. A role only guessed from the profile holds nothing. */
export function runningSupportsTheRest(): boolean {
  const intent = getTrainingIntent();
  return isStrengthLedIntent(intent) || (intent.source === "explicit" && intent.endurance_role === "supporting");
}

/** The longest held long run for a week of `weekKm`. */
export function maintenanceLongKm(weekKm: number): number {
  return round1(Math.max(MAINTENANCE_LONG_MIN_KM, weekKm * MAINTENANCE_LONG_WEEK_SHARE));
}

/**
 * The week a hold keeps, read at a Monday from the closed weeks before it: for six weeks
 * after a race, the maintenance share of what the build had reached; otherwise the middle of
 * the last six weeks, races left out. Null with too little running to have a level.
 */
export function heldRunLevelKm(monday: string): number | null {
  return requestMemo(
    `held_run_level:${monday}`,
    () => {
      const from = addDaysISO(monday, -7 * HELD_LEVEL_WEEKS) ?? monday;
      const race = raceEffortBefore(monday);
      if (race && race.run_date >= from && peakWeeklyKm(race.distance_km) != null) {
        const floor = preRaceRunCapacity(race.run_date).floor_km;
        if (floor != null) return round1(floor * MAINTENANCE_SHARE_OF_PEAK);
      }
      const sunday = addDaysISO(monday, -1) ?? monday;
      const races = [...raceRunDates(from, sunday)].map((date) => daysBetweenISO(sunday, date) ?? 0);
      const weeks: number[] = [];
      for (let back = HELD_LEVEL_WEEKS - 1; back >= 0; back--) {
        // A week that held a race says nothing about the ordinary one.
        if (races.some((days) => Math.floor(days / 7) === back)) continue;
        const km = weeklyKm(sunday, back, RUN_SPORT_PATTERNS);
        if (km > 0 || weeks.length) weeks.push(km);
      }
      if (weeks.filter((km) => km > 0).length < HELD_LEVEL_MIN_WEEKS) return null;
      weeks.sort((a, b) => a - b);
      const mid = weeks.length >> 1;
      return round1(weeks.length % 2 ? weeks[mid] : (weeks[mid - 1] + weeks[mid]) / 2);
    },
    copyFlat
  );
}

/**
 * How many weeks before the race this person's build opens: the distance's own window, or
 * up to eight weeks more when what they hold is too small to reach the race's week from
 * there. Read at the week it would have opened, so a build once open stays open while the
 * running it is climbing from grows.
 */
function opensWeeksOut(goal: HoldGoal, monday: string, inputs: RampLevers | null): number {
  const usual = raceBuildOpensWeeks(goal.distance_km);
  const usualMonday = raceBuildOpensOn(goal);
  if (!usualMonday) return usual;
  let base: number | null = null;
  let readAt = "";
  for (let early = EARLY_OPENING_MAX_WEEKS; early > 0; early--) {
    const opens = addDaysISO(usualMonday, -7 * early) ?? usualMonday;
    const at = opens < monday ? opens : monday;
    if (at !== readAt) base = heldRunLevelKm(at);
    readAt = at;
    if (base == null) continue;
    const needed = raceRunwayWeeks(Number(goal.distance_km), base, inputs, {
      min: usual,
      max: usual + EARLY_OPENING_MAX_WEEKS,
    });
    if (needed >= usual + early) return usual + early;
  }
  return usual;
}

/**
 * `rampInputsForRace` with the week a held base turns into this build. The set the week and
 * the ladder take. `opens_weeks_out` is there only for running that supports the rest.
 */
export function buildInputsForRace(goal: HoldGoal | null | undefined, monday: string): RampLevers | null {
  const inputs = rampInputsForRace(goal, monday);
  try {
    if (!goal?.date || peakWeeklyKm(Number(goal.distance_km)) == null || !runningSupportsTheRest()) return inputs;
    return { ...inputs, opens_weeks_out: opensWeeksOut(goal, monday, inputs) };
  } catch {
    return inputs;
  }
}

/** Calendar distance in the ramp's own count: ceil(days / 7). */
const weeksUntil = (date: string, monday: string): number => Math.ceil((daysBetweenISO(date, monday) ?? 0) / 7);

/**
 * Is the running of this week held rather than built? True for running that supports the
 * rest, with no race whose build is open: none set, one too short to have a volume ramp, or
 * one still further out than its opening. A weekly distance they set as the goal and have not
 * reached is something to build toward.
 */
export function maintenanceHoldOn(
  goal: HoldGoal | null | undefined,
  monday: string,
  inputs: RampLevers | null,
  weekKm: number
): boolean {
  if (!runningSupportsTheRest()) return false;
  if (goal && !goal.is_race && Number(goal.weekly_km) > weekKm * 1.05) return false;
  if (!goal?.is_race || !goal.date || peakWeeklyKm(Number(goal.distance_km)) == null) return true;
  const weeks = weeksUntil(String(goal.date).slice(0, 10), monday);
  return weeks < 0 || weeks > (inputs?.opens_weeks_out ?? raceBuildOpensWeeks(goal.distance_km));
}

/** The Monday the race's build opens for this person, and how much sooner than usual that is. */
export function buildOpening(
  goal: HoldGoal | null | undefined,
  inputs: RampLevers | null
): { opens_on: string; weeks_early: number } | null {
  const usual = raceBuildOpensOn(goal);
  if (!usual || !goal) return null;
  const weeks_early = Math.max(0, (inputs?.opens_weeks_out ?? 0) - raceBuildOpensWeeks(goal.distance_km));
  return { opens_on: addDaysISO(usual, -7 * weeks_early) ?? usual, weeks_early };
}

/** "March 22", for a sentence. */
export function openingDateWords(opensOn: string): string {
  return new Date(`${opensOn}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}
