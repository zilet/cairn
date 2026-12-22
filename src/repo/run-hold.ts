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

import { db } from "../db.js";
import { addDaysISO, daysBetweenISO, mondayOf } from "../lib/dates.js";
import { median, round1 } from "../lib/numbers.js";
import { activitySportWhere, RUN_SPORT_PATTERNS } from "./endurance-sports.js";
import { raceBuildOpensOn, raceBuildOpensWeeks } from "./profile.js";
import { ENDURANCE_CHRONIC_FLOOR_KM, weeklyKm } from "./program-state.js";
import { raceEffortBefore, raceRunDates } from "./race-recovery.js";
import { rampInputsForRace } from "./race-sizing.js";
import { copyFlat, requestMemo } from "./request-memo.js";
import { preRaceRunCapacity } from "./run-capacity.js";
import { capacityResumeKm, longStepCeilingKm, peakWeeklyKm, type RampLevers, raceRunwayWeeks } from "./run-ramp.js";
import { getTrainingIntent, isStrengthLedIntent } from "./training-intent.js";

/** After a race the held week is this share of the week the build had reached. */
export const MAINTENANCE_SHARE_OF_PEAK = 0.6;
/** A held week's long run: half the week, or this when half is less. Never past the longest already run. */
export const MAINTENANCE_LONG_MIN_KM = 10;
export const MAINTENANCE_LONG_WEEK_SHARE = 0.5;
/** The held level is the middle of this many ordinary weeks, found within the last twelve. */
const HELD_LEVEL_WEEKS = 6;
const HELD_LEVEL_LOOK_BACK = 12;
/** Under this share of the best week is time off; back at this one, the return is over. */
const TIME_OFF_SHARE = 0.5;
const BACK_TO_ORDINARY_SHARE = 0.85;
const HELD_RETURN_STEP = 1.1;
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
 * The week a hold keeps after a race its running was built for: the maintenance share of what
 * the build reached, and never under what was already held when it opened. A small build, or a
 * race entered late, was no peak to come down from.
 */
function heldAfterRaceKm(race: { goal_date: string; run_date: string; distance_km: number }): number | null {
  const floor = preRaceRunCapacity(race.run_date).floor_km;
  if (floor == null) return null;
  const goal = { is_race: true, date: race.goal_date, distance_km: race.distance_km };
  const raceMonday = mondayOf(race.run_date);
  const opened = buildOpening(goal, buildInputsForRace(goal, raceMonday))?.opens_on;
  const habit = opened && opened < raceMonday ? heldRunLevelKm(opened) : null;
  return round1(Math.max(floor * MAINTENANCE_SHARE_OF_PEAK, Math.min(floor, habit ?? 0)));
}

/**
 * The week a hold keeps, read at a Monday from the closed weeks before it: the middle of the
 * last six ordinary ones. A race's week, an empty week and the weeks climbing back from one say
 * nothing about the ordinary, so they are passed over, up to twelve weeks back; a race with a
 * build behind it ends the look back (heldAfterRaceKm). Null with too little running to have a level.
 */
export function heldRunLevelKm(monday: string): number | null {
  return requestMemo(
    `held_run_level:${monday}`,
    () => {
      const sunday = addDaysISO(monday, -1) ?? monday;
      const from = addDaysISO(monday, -7 * HELD_LEVEL_LOOK_BACK) ?? monday;
      const race = raceEffortBefore(monday);
      const built = race && race.run_date >= from && peakWeeklyKm(race.distance_km) != null ? race : null;
      const builtBack = built ? Math.floor((daysBetweenISO(sunday, built.run_date) ?? 0) / 7) : null;
      const raceWeeks = new Set(
        [...raceRunDates(from, sunday)].map((date) => Math.floor((daysBetweenISO(sunday, date) ?? 0) / 7))
      );
      const weeks: { back: number; km: number }[] = [];
      for (let back = 0; back < (builtBack ?? HELD_LEVEL_LOOK_BACK); back++) {
        if (!raceWeeks.has(back)) weeks.push({ back, km: weeklyKm(sunday, back, RUN_SPORT_PATTERNS) });
      }
      const ordinary = ordinaryWeeks(weeks);
      if (built && ordinary.length < HELD_LEVEL_WEEKS) {
        const after = heldAfterRaceKm(built);
        if (after != null) return after;
      }
      const level = median(ordinary.slice(0, HELD_LEVEL_WEEKS));
      return ordinary.length < HELD_LEVEL_MIN_WEEKS || level == null ? null : round1(level);
    },
    copyFlat
  );
}

/**
 * The kilometres of the ordinary weeks, most recent first. A week under half the best is time
 * off, and the ones after it are the way back until they are near the best again. The best is
 * the second biggest: one outlier must not make everything else look like time off.
 */
function ordinaryWeeks(weeks: readonly { back: number; km: number }[]): number[] {
  const run = weeks.map((w) => w.km).filter((km) => km > 0);
  if (!run.length) return [];
  const best = [...run].sort((a, b) => b - a)[Math.min(1, run.length - 1)] ?? 0;
  const out: number[] = [];
  let returning = false;
  for (const week of [...weeks].sort((a, b) => b.back - a.back)) {
    if (week.km < best * TIME_OFF_SHARE) returning = true;
    else if (returning && week.km >= best * BACK_TO_ORDINARY_SHARE) returning = false;
    if (!returning) out.unshift(week.km);
  }
  return out.length >= HELD_LEVEL_MIN_WEEKS ? out : run;
}

/** The longest run, races left out, of the weeks a held level is read from: what a held long run may come back to. */
export function heldLongestRunKm(monday: string): number | null {
  return requestMemo(
    `held_longest_run:${monday}`,
    () => {
      const from = addDaysISO(monday, -7 * HELD_LEVEL_LOOK_BACK) ?? monday;
      const races = raceRunDates(from, monday);
      const sport = activitySportWhere("activities", RUN_SPORT_PATTERNS);
      const rows = db
        .prepare(
          `SELECT date, distance_km AS km FROM activities WHERE date >= ? AND date < ? AND distance_km > 0 AND (${sport.sql})`
        )
        .all(from, monday, ...sport.params) as unknown as { date: string; km: number }[];
      const longest = Math.max(0, ...rows.filter((row) => !races.has(row.date)).map((row) => Number(row.km)));
      return longest > 0 ? round1(longest) : null;
    },
    copyFlat
  );
}

/** One week back toward the held level: the mid-build resume, or an ordinary step when the month behind is too thin for one. */
export function heldResumeKm(anchorKm: number, levelKm: number, priorWeeksKm: readonly number[]): number {
  if (!(levelKm > anchorKm)) return anchorKm;
  return Math.max(
    capacityResumeKm(anchorKm, levelKm, priorWeeksKm, ENDURANCE_CHRONIC_FLOOR_KM),
    round1(Math.min(levelKm, anchorKm * HELD_RETURN_STEP))
  );
}

/** A held week's long run: up to its share, one safe step at a time, never past the longest already run. */
export function heldLongRunCapKm(weekKm: number, recentLongestKm: number, monday: string): number {
  const cap = maintenanceLongKm(weekKm);
  if (!(recentLongestKm > 0)) return cap;
  const shown = Math.max(recentLongestKm, heldLongestRunKm(monday) ?? 0);
  return Math.min(cap, shown, longStepCeilingKm(recentLongestKm));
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
