/**
 * What a planned activity does to the week, in sentences. A line is here only for an effect
 * that is built and that this person's plan can feel: with no lifting there is nothing to say.
 */
import type { PlannedActivity, PlannedEffects } from "../../contracts/planned-activity.js";
import { addDaysISO, mondayOf } from "../../lib/dates.js";
import { dateWords } from "../../repo/display-words.js";
import { lastHeavyLegsDay, plannedHardDays } from "../../repo/hard-days.js";
import { isHeavyLowerPlanDay, planDayCandidates, planDayLabel, planDayRole, thisWeekPlanDayMap } from "../../repo/plan-selection.js";
import { isoDow } from "../../repo/profile.js";
import { joinList } from "../../repo/shared.js";

interface HardWindow {
  first: string;
  last: string;
  legs: boolean;
}

/** The hard days of this one still ahead, when there is a lifting plan for them to touch. */
function hardWindow(plan: PlannedActivity, today: string): HardWindow | null {
  if (plan.end_date < today || !planDayCandidates().some((day) => planDayRole(day) === "strength")) return null;
  const days = plannedHardDays(plan.start_date, plan.end_date).filter((day) => day.planned_id === plan.id);
  return days.length ? { first: days[0].first, last: days[0].last, legs: days[0].regions.includes("legs") } : null;
}

/**
 * Said once, when it becomes certain: which lifting days its weeks keep, that the others are
 * not owed, and the last day heavy legs sit well, while that is still ahead.
 */
export function plannedWeekWords(plan: PlannedActivity, today: string): string[] {
  const window = plan.firm ? hardWindow(plan, today) : null;
  if (!window) return [];
  const lines: string[] = [];
  const kept: string[] = [];
  let given = 0;
  for (let monday: string | null = mondayOf(window.first); monday && monday <= window.last; monday = addDaysISO(monday, 7)) {
    const week = thisWeekPlanDayMap(monday > today ? monday : today);
    for (let offset = 0; offset < 7; offset++) {
      const date = addDaysISO(monday, offset)!;
      const dow = isoDow(date);
      if (date >= window.first && date <= window.last && week.set_aside?.some((day) => day.dow === dow)) given++;
      const day = date >= today ? week.map.get(dow) : undefined;
      if (day) kept.push(`${planDayLabel(day)} on ${dateWords(date, today, "weekday")}`);
    }
  }
  if (given) {
    const owed = given === 1 ? "The lift that day would have held isn't owed." : "The lifts those days would have held aren't owed.";
    lines.push(kept.length ? `${owed} ${given === 1 ? "That week" : "Around them"} you still have ${joinList(kept.slice(0, 4))}.` : owed);
  }
  const legsBy = lastHeavyLegsDay(window.first, window.last);
  if (window.legs && legsBy >= today && planDayCandidates().some((day) => isHeavyLowerPlanDay(day)))
    lines.push(`Heavy legs sit best by ${dateWords(legsBy, today, "weekday")}.`);
  return lines;
}

/** The sheet's lines: before it, on the days, after it, and if it falls through. */
export function plannedActivityEffects(plan: PlannedActivity, today: string): PlannedEffects {
  const none: PlannedEffects = { before: null, during: null, after: null, if_not: null };
  if (plan.status === "called_off" || plan.status === "done" || plan.status === "quiet") return none;
  const window = hardWindow(plan, today);
  if (!window) return none;
  const heavy = window.legs ? "heavy leg day" : "heavy pulling day";
  const one = window.first === window.last;
  const when = one ? "that day" : "those days";
  if (!plan.firm) {
    return {
      before: `Your ${heavy} may trade places with another one before it. No set is dropped for it.`,
      during: `Your lift stays on ${when}, next to it. Do whichever the day allows.`,
      after: null,
      if_not: "Nothing to undo: the days are your ordinary days.",
    };
  }
  return {
    before: window.legs
      ? "Your heavy leg day keeps off the day before when another day is free. If it can't move, the small leg lifts that day lose a set."
      : "Your heavy pulling day keeps off the day before when another day is free.",
    during: `No lift is asked for on ${when}, and none counts as missed.`,
    after: "What you log out there sets how the first sessions back are loaded.",
    if_not: `Every day still ahead goes back to what it was, ${one ? "its lift" : "lifts"} included.`,
  };
}
