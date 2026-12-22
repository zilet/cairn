// THE CARD A PLAN DAY WILL BE — the doses a dated plan-day surface prints.
//
// The plan holds a lift's ordinary prescription; the session the athlete opens is the
// COMPOSED one (adaptive-session.ts), with the day's easing, trims and a running recovery
// week already on it. A page that printed the first beside a Start button that opens the
// second told two stories about one lift. So today's page reads the composition: the open
// session when there is one, else the very candidate Start would persist. A later day has
// no composition yet; inside a recovery week it reads the overlay that morning will carry.
//
// Reads only, and never a number of its own.
import {
  buildAdaptiveDailySessionCandidate,
  getActiveDailySession,
} from "../../repo/adaptive-session.js";
import { easedOnTheirs } from "../../repo/load-ceiling.js";
import { easedLoad } from "../../repo/load-grid.js";
import { getPlan } from "../../repo/plan.js";
import { adaptBasePlanDayForRecovery, recoveryCycleAt } from "../../repo/recovery-cycles.js";
import { recoveryEasedItem, recoverySessionLine } from "../../repo/recovery-voice.js";

export interface DayCardItem {
  exercise: string;
  sets: number | null;
  rep_low: number | null;
  rep_high: number | null;
  target_weight: number | null;
  target_seconds: number | null;
  note: string | null;
  mode?: unknown;
  muscle_group?: unknown;
}

export interface DayCard {
  items: DayCardItem[];
  /** The recovery week's one line when it eases this day, else null. */
  eased_line: string | null;
}

// Composition's own second easing on a recovery day (daily-composition.ts: a "deload"
// intensity cap), applied after the overlay's.
const DELOAD_CAP_FACTOR = 0.9;

function runningCycle(date: string) {
  const cycle = recoveryCycleAt(date);
  return cycle && cycle.id != null && (cycle.effective_status === "active" || cycle.effective_status === "recheck")
    ? cycle
    : null;
}

// A top set and its back-off block are two items under one name; a page lists the lift
// once, at the block's dose (the session card's own header).
function oneRowPerLift(items: readonly any[]): any[] {
  return items.filter((item, index) => {
    if (item?.kind === "cardio" || !String(item?.exercise ?? "").trim()) return false;
    const next = items[index + 1];
    const leads = Number(item.sets) === 1 && (item.reach || item.top_set_of);
    return !(leads && next && String(next.exercise).toLowerCase() === String(item.exercise).toLowerCase());
  });
}

/** Today's composed card for the plan day, or null when today composes something else (or nothing). */
export function composedDayCard(date: string, dayNumber: number): DayCard | null {
  const planDayId = (getPlan() as any[]).find((day) => Number(day?.day_number) === dayNumber)?.id;
  if (planDayId == null) return null;
  const active = getActiveDailySession(date) as any;
  if (active) {
    if (Number(active.plan_day_id) !== Number(planDayId)) return null;
    return { items: oneRowPerLift(active.items ?? []), eased_line: active.eased_line ?? null };
  }
  const candidate = buildAdaptiveDailySessionCandidate({ date });
  if (Number(candidate.prepared.plan_day_id) !== Number(planDayId)) return null;
  const eased = runningCycle(date) != null;
  const items = oneRowPerLift(candidate.prepared.payload.items as any[]);
  return {
    items: eased ? items.map((item) => recoveryEasedItem(item) as unknown as DayCardItem) : items,
    eased_line: eased ? recoverySessionLine(date) : null,
  };
}

/** A later day's prescriptions as a running recovery week will ease them; null outside one. */
export function recoveryDayCard(date: string, items: readonly DayCardItem[]): DayCard | null {
  const cycle = runningCycle(date);
  if (!cycle) return null;
  const adapted = adaptBasePlanDayForRecovery({ items: items.map((item) => ({ ...item })) }, cycle.overlay);
  return {
    items: adapted.items.map((item: any) => ({
      ...item,
      target_seconds:
        item.target_seconds == null ? null : Math.max(1, Math.round(Number(item.target_seconds) * DELOAD_CAP_FACTOR)),
      target_weight:
        item.target_weight == null || (item.mode === "timed" && item.target_seconds != null)
          ? item.target_weight
          : easedOnTheirs(
              item.exercise,
              item.target_weight,
              easedLoad(item.target_weight, DELOAD_CAP_FACTOR, item.exercise, item.muscle_group ?? null),
              date
            ),
    })),
    eased_line: recoverySessionLine(date),
  };
}
