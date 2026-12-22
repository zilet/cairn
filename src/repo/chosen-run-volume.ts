// Is a lighter stretch of running the athlete's own choice? Read by every surface that
// would otherwise call less running a decline (standing row, whole-person trajectory,
// program state). The comparison is with what they now plan, never with the old peak.
// Only their own words count: the stated calendar and intent, and the decision ledger's
// record of a run week they changed (domain/training/stated-input.ts).
import { db } from "../db.js";
import { addDaysISO, mondayOf } from "../lib/dates.js";
import { getBrainRollback, listBrainDecisions } from "./brain-decisions.js";
import { activitySportWhere, RUN_SPORT_PATTERNS } from "./endurance-sports.js";
import {
  getEnduranceGoal,
  getProfile,
  getStandingEnduranceSchedule,
  goalDecisionMark,
  optionalRunDows,
} from "./profile.js";
import { getTrainingIntent, isStrengthLedIntent } from "./training-intent.js";

/** How long a cut is still news: after it the words quieten, the choice itself stands. */
const RECENT_CUT_DAYS = 90;
const RECENT_DAYS = 14;
/** Share of the planned runs that still reads as doing about what they plan. */
const ABOUT_SHARE = 0.7;
const SMALL_WEEK_RUNS = 3;
/** Closed weeks in a row, each clearly over the smaller plan, that show a new level. */
const NEW_LEVEL_WEEKS = 3;
const NEW_LEVEL_SHARE = 1.5;

/**
 * "lowered": they asked for less running (a shortened or emptied calendar, or running
 * ranked behind strength), so no verdict of decline stands. "calendar": no change is on
 * record and they run about what they plan, so only the volume comparison is answered.
 */
export type ChosenRunBasis = "lowered" | "calendar";

export const CHOSEN_RUN_WORDS: Record<ChosenRunBasis, string> = {
  lowered: "fewer runs, by your choice",
  calendar: "running about what you plan",
};

function runDays(from: string, to: string): number {
  const where = activitySportWhere("activities", RUN_SPORT_PATTERNS);
  const row = db
    .prepare(`SELECT COUNT(DISTINCT date) AS n FROM activities WHERE date >= ? AND date <= ? AND (${where.sql})`)
    .get(from, to, ...where.params) as any;
  return Number(row?.n ?? 0);
}

/**
 * The cut to their run days that they made and have not taken back, with the day they said
 * it; null otherwise. It does not expire: only their latest change to the number of run
 * days speaks (a later raise ends it, an undone change is not their word), and a calendar
 * now holding more days than the cut left, set by any door, ends it too.
 */
function standingCut(today: string, planned: number): { on: string; id: number } | null {
  const changes = listBrainDecisions({ kind: "training_structure", limit: 500 })
    .filter((decision) => decision.id && decision.status !== "reverted")
    .filter((decision) => decision.context?.stated_kind === "run_week")
    .sort((a, b) => Number(b.id) - Number(a.id));
  for (const decision of changes) {
    const on = String(decision.effective_date ?? "").slice(0, 10);
    if (on > today) continue;
    const week = getBrainRollback(Number(decision.id))?.payload;
    const before = week?.previous?.days;
    const after = week?.applied?.days;
    if (!Array.isArray(before) || !Array.isArray(after) || before.length === after.length) continue;
    return after.length < before.length && planned <= after.length ? { on, id: Number(decision.id) } : null;
  }
  return null;
}

/**
 * Whether they have run clearly more than the smaller plan in each of the last closed
 * weeks up to `asOf`, all of them after the cut.
 */
function atNewLevel(asOf: string, planned: number, cutOn: string): boolean {
  const need = Math.max(planned + 1, Math.ceil(planned * NEW_LEVEL_SHARE));
  for (let week = 0; week < NEW_LEVEL_WEEKS; week++) {
    const to = addDaysISO(asOf, -7 * week) ?? asOf;
    const from = addDaysISO(to, -6) ?? to;
    if (from <= cutOn || runDays(from, to) < need) return false;
  }
  return true;
}

function raceAhead(today: string): boolean {
  const goal = getEnduranceGoal(today);
  return !!(goal?.is_race && goal.date && String(goal.date).slice(0, 10) >= today);
}

/**
 * The race a standing cut was made in front of, while its preparation has not begun: the
 * race was already set when they cut, and the week's Monday is still before its build.
 * Until then the cut holds and the race is only context. Null otherwise.
 */
export function raceWaiting(today: string): { event: string | null; date: string; distance_km: number | null } | null {
  try {
    if (!raceAhead(today)) return null;
    // The window is a property of the week, so every morning of it answers alike.
    const goal = getEnduranceGoal(mondayOf(today));
    if (goal?.phase !== "base" || !goal.date) return null;
    const cut = standingCut(today, getStandingEnduranceSchedule()?.days.length ?? 0);
    if (!cut || goalDecisionMark(getProfile()?.endurance_goal_json) >= cut.id) return null;
    return { event: goal.event ?? null, date: String(goal.date).slice(0, 10), distance_km: goal.distance_km ?? null };
  } catch {
    return null;
  }
}

/** "the 5K", "the half marathon": the race as calm context calls it. */
export function raceShortName(race: { event: string | null; distance_km: number | null }): string {
  const km = Number(race.distance_km);
  const by = (to: number) => Math.abs(km - to) <= to * 0.03;
  if (by(5)) return "the 5K";
  if (by(10)) return "the 10K";
  if (by(21.1)) return "the half marathon";
  if (by(42.2)) return "the marathon";
  return String(race.event ?? "").trim().slice(0, 60) || "your race";
}

/** A race ahead makes running the point again, unless their cut is waiting it out. */
function raceTakesOver(today: string): boolean {
  return raceAhead(today) && !raceWaiting(today);
}

// A small run week (three or fewer) is kept at one run fewer a week, never under one; a
// day they called optional is never owed.
function doingAboutPlan(today: string, planned: number, optional: number): boolean {
  let need = Math.max(1, Math.round((planned * RECENT_DAYS * ABOUT_SHARE) / 7));
  const weeks = RECENT_DAYS / 7;
  if (planned <= SMALL_WEEK_RUNS) need = Math.min(need, weeks * Math.max(1, planned - Math.max(1, optional)));
  return runDays(addDaysISO(today, 1 - RECENT_DAYS) ?? today, today) >= need;
}

/**
 * Their cut as the run engine reads it, over the runs up to `asOf`. "holds": the week keeps
 * what they chose. "outrun": they now run clearly more, so the plan follows the log, and
 * that is not a rebuild. Null: no cut on record, or a race that has taken over. Ranking running behind
 * strength, with no cut made, changes no plan.
 */
export function chosenRunCut(asOf: string, today: string): "holds" | "outrun" | null {
  try {
    if (raceTakesOver(today)) return null;
    const planned = getStandingEnduranceSchedule()?.days.length ?? 0;
    const cut = planned > 0 ? standingCut(today, planned) : null;
    if (!cut) return null;
    return atNewLevel(asOf, planned, cut.on) ? "outrun" : "holds";
  } catch {
    return null;
  }
}

/** Null when less running is not their choice, or they are well short of the smaller plan. */
export function chosenRunVolume(today: string): ChosenRunBasis | null {
  try {
    if (raceTakesOver(today)) return null;
    const schedule = getStandingEnduranceSchedule();
    const strengthLed = isStrengthLedIntent(getTrainingIntent());
    if (!schedule) return strengthLed ? "lowered" : null;
    const planned = schedule.days.length;
    if (!planned) return "lowered";
    if (!doingAboutPlan(today, planned, optionalRunDows(schedule).length)) return null;
    if (strengthLed) return "lowered";
    const cut = standingCut(today, planned);
    const news = !!cut && cut.on >= (addDaysISO(today, -RECENT_CUT_DAYS) ?? today);
    return news && !atNewLevel(today, planned, cut.on) ? "lowered" : "calendar";
  } catch {
    return null;
  }
}
