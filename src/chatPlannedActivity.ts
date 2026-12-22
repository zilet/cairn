/**
 * Planned activities said in chat: the seam between the reply's actions and the use-case
 * (src/domain/training/planned-activity.ts), which holds every rule.
 *
 * A stay is said once and must be written once. "We're booked there the 3rd to the 7th, no
 * gym, if there's snow" may come back as a planned activity AND a trip AND a dated statement
 * about equipment; the last two would change the plan today for a stay that may never
 * happen. So whatever else the turn says about the same stay is folded into it here.
 */
import type { CancelPlannedActivityAction, ChangePlannedActivityAction, ChatAction, PlanActivityAction } from "./chatActions.js";
import type { PlannedActivityResult } from "./contracts/planned-activity.js";
import { cancelPlannedActivity, changePlannedActivity, planActivity } from "./domain/training/planned-activity.js";
import { isoDate } from "./lib/dates.js";

export type PlannedAction = PlanActivityAction | ChangePlannedActivityAction | CancelPlannedActivityAction;
export const PLANNED_ACTION_TYPES: ReadonlySet<string> = new Set(["plan_activity", "change_planned_activity", "cancel_planned_activity"]);

interface Window {
  from: string;
  to: string;
}
function windowOf(a: PlanActivityAction | ChangePlannedActivityAction): Window | null {
  const dates = [a.stay?.from, a.stay?.to, a.start_date, a.end_date].flatMap((d) => isoDate(d) ?? []).sort();
  return dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null;
}
const touches = (w: Window, start: unknown, end: unknown): boolean => {
  const from = isoDate(start) ?? isoDate(end);
  const to = isoDate(end) ?? from;
  return !!from && !!to && from <= w.to && to >= w.from;
};

/** The turn's actions with everything about a planned stay said once, on the plan itself. */
export function foldPlannedStay(actions: readonly ChatAction[]): ChatAction[] {
  const at = actions.findIndex((a) => a.type === "plan_activity" || a.type === "change_planned_activity");
  const planned = actions[at] as PlanActivityAction | ChangePlannedActivityAction | undefined;
  const window = planned ? windowOf(planned) : null;
  if (!planned || !window) return [...actions];
  let stay = planned.stay ?? null;
  const rest = actions.filter((a) => {
    if (a.type === "add_context_event" && (a.kind === "trip" || a.kind === "life_event") && touches(window, a.start_date, a.end_date)) {
      if (a.kind === "trip") {
        const place = String((a.meta as Record<string, unknown> | undefined)?.location ?? "").trim();
        stay = { from: isoDate(a.start_date), to: isoDate(a.end_date) ?? isoDate(a.start_date), ...(place ? { place } : {}), ...stay };
      }
      return false;
    }
    if (a.type === "set_equipment" && touches(window, a.from, a.until)) {
      stay = { ...stay, equipment: stay?.equipment ?? a.equipment };
      return false;
    }
    return true;
  });
  return rest.map((a) => (a === planned && stay ? ({ ...planned, stay } as ChatAction) : a));
}

export function applyPlannedAction(action: PlannedAction, words: string | null | undefined): PlannedActivityResult {
  const ctx = { source: "chat" as const, words };
  if (action.type === "plan_activity") return planActivity(action, ctx);
  const which = { id: action.id, sport: action.match };
  return action.type === "cancel_planned_activity"
    ? cancelPlannedActivity(which, action.date, ctx)
    : changePlannedActivity(which, action, ctx);
}
