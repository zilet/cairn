// Is a lighter stretch of running the athlete's own choice? Read by every surface that
// would otherwise call less running a decline (standing row, whole-person trajectory,
// program state). The comparison is with what they now plan, never with the old peak.
// Only their own words count: the stated calendar and intent, and the decision ledger's
// record of a run week they changed (domain/training/stated-input.ts).
import { db } from "../db.js";
import { addDaysISO } from "../lib/dates.js";
import { getBrainRollback, listBrainDecisions } from "./brain-decisions.js";
import { activitySportWhere, RUN_SPORT_PATTERNS } from "./endurance-sports.js";
import { getEnduranceGoal, getStandingEnduranceSchedule } from "./profile.js";
import { getTrainingIntent, isStrengthLedIntent } from "./training-intent.js";

/** A run week lowered this long ago still explains the comparison with the weeks before it. */
const LOWERED_WINDOW_DAYS = 90;
const RECENT_DAYS = 14;
/** Share of the planned runs that still reads as doing about what they plan. */
const ABOUT_SHARE = 0.7;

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

/** Whether a stated run week recorded lately had more run days than the one in force. */
function loweredLately(today: string, planned: number): boolean {
  const since = addDaysISO(today, -LOWERED_WINDOW_DAYS) ?? today;
  return listBrainDecisions({ kind: "training_structure", limit: 200 }).some((decision) => {
    if (!decision.id || decision.status === "reverted") return false;
    if (decision.context?.stated_kind !== "run_week") return false;
    const on = String(decision.effective_date ?? "").slice(0, 10);
    if (on < since || on > today) return false;
    const before = getBrainRollback(decision.id)?.payload?.previous?.days;
    return Array.isArray(before) && before.length > planned;
  });
}

/** Null when less running is not their choice, or they are well short of the smaller plan. */
export function chosenRunVolume(today: string): ChosenRunBasis | null {
  try {
    // A race ahead makes running the point again, so its build is what is judged.
    const goal = getEnduranceGoal(today);
    if (goal?.is_race && goal.date && String(goal.date).slice(0, 10) >= today) return null;
    const schedule = getStandingEnduranceSchedule();
    const strengthLed = isStrengthLedIntent(getTrainingIntent());
    if (!schedule) return strengthLed ? "lowered" : null;
    const planned = schedule.days.length;
    if (!planned) return "lowered";
    const need = Math.max(1, Math.round((planned * RECENT_DAYS * ABOUT_SHARE) / 7));
    if (runDays(addDaysISO(today, 1 - RECENT_DAYS) ?? today, today) < need) return null;
    return strengthLed || loweredLately(today, planned) ? "lowered" : "calendar";
  } catch {
    return null;
  }
}
