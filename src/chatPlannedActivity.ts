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
import { activityLoadFamily } from "./repo/endurance-sports.js";
import { plannedActivities, plannedFamily } from "./repo/planned-activity.js";
import { tripRows } from "./repo/trip-window.js";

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

const SAYS_WHEN = new RegExp(
  [
    String.raw`\b(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:days?)?\b`,
    String.raw`\b(?:january|february|march|april|june|july|august|september|october|november|december|jan|feb|apr|jun|jul|aug|sept?|oct|nov|dec)\b`,
    String.raw`\b(?:mar|may)\.?\s+\d|\d(?:st|nd|rd|th)?\s+(?:of\s+)?(?:mar|may)\b|\b(?:in|this|next|early|mid|late)[\s-]+may\b`,
    String.raw`\b\d{1,2}(?:st|nd|rd|th)\b|\bthe\s+\d{1,2}\b|\b\d{1,4}[/.-]\d{1,2}(?:[/.-]\d{1,4})?\b`,
    String.raw`\b(?:today|tonight|tomorrow|tmrw|week-?ends?|mid-?week)\b`,
    String.raw`\b(?:this|next|coming|following|same|rest\s+of\s+the)\s+(?:morning|afternoon|evening|week|month|winter|spring|summer|autumn|fall|season|year)\b`,
    String.raw`\b(?:in|within|for\s+the\s+next)\s+(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|a\s+couple\s+of|a\s+few|\d+)\s+(?:days?|weeks?|months?)\b`,
    String.raw`\b(?:christmas|new\s+year|easter|thanksgiving|boxing\s+day|half[\s-]?term|labou?r\s+day|memorial\s+day|spring\s+break)\b`,
  ].join("|"),
  "i"
);
// The coach has just asked for the day, so what they answer is the day, in whatever words.
const ASKED_WHEN = /\b(?:which|what) (?:day|date|weekend|week)s?\b|\btell me the day\b|\bwhen\b[^.!?]*\?/i;
const ON_THE_TRIP = /\b(?:trip|holiday|vacation|away|there|while\s+(?:we|i)['’]?(?:re|m)?)\b/i;

export const PLANNED_WHEN_ASK = "Tell me the day, or the first and the last one, and I'll put it down.";

/**
 * Did they say when? A date the model supplied alone is a guess: the words have to come from
 * them, from what was just said, or from something already dated (a picture of the booking,
 * the same plan, their own trip). Otherwise the coach asks.
 */
export function saidWhen(
  action: PlanActivityAction,
  said: { message?: string | null; image?: boolean; recent: () => readonly (string | null | undefined)[]; before: () => string | null | undefined }
): boolean {
  if (said.image || SAYS_WHEN.test(String(said.message ?? ""))) return true;
  const before = String(said.before() ?? "");
  if (SAYS_WHEN.test(before) || ASKED_WHEN.test(before)) return true;
  if (said.recent().some((line) => SAYS_WHEN.test(String(line ?? "")))) return true;
  const window = windowOf(action);
  if (!window) return false;
  const family = activityLoadFamily(action.sport).family;
  if (plannedActivities(window.from, window.to).some((p) => !p.cancelled_on && plannedFamily(p) === family)) return true;
  return ON_THE_TRIP.test(String(said.message ?? "")) && tripRows(window.from, window.to).some((trip) => trip.start_date);
}

export function applyPlannedAction(action: PlannedAction, words: string | null | undefined): PlannedActivityResult {
  const ctx = { source: "chat" as const, words };
  if (action.type === "plan_activity") return planActivity(action, ctx);
  const which = { id: action.id, sport: action.match };
  return action.type === "cancel_planned_activity"
    ? cancelPlannedActivity(which, action.date, ctx)
    : changePlannedActivity(which, action, ctx);
}
