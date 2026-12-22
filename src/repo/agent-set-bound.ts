// HOW MANY SETS A TEAM DRAFT MAY ADD. A set raise written by an agent used to be asked nothing,
// so a relative idea ("one more set") that landed every week kept climbing. It is held to what
// the server's own volume step is (volume-habit.ts): one set above the lift's habit, five at
// most; the group's planned week within about 1.2x its habit and twenty sets; none in an
// affirmed cut, and none for a lift or a group with no habit on record.
import { liftKey } from "./person-plan-edits.js";
import { primaryMuscleGroup } from "./muscle-credit.js";
import { getPlan } from "./plan.js";
import { type PlanQualityDay, plannedWeeklyGroupSets } from "./plan-quality.js";
import { habitualWorkingSetCountBefore } from "./progression.js";
import type { AskedChange } from "./proposal-overlap.js";
import { groupHabitBoundHolds, liftStepCeiling } from "./volume-habit.js";
import { affirmedCutHoldsSetCount, weeklyGroupHasRoom } from "./volume-tolerance.js";
import { weeklyGroupEffectiveSets } from "./weekly-dose-ledger.js";

const raisesSets = ({ item }: AskedChange): boolean =>
  item.op === "set" && !!item.before && item.asks.sets != null && item.asks.sets > (item.before.sets ?? 0);

/**
 * The same changes with every set raise brought inside the bounds: lowered, left out of a change
 * that asks for something else too, or gone with a change that asked for nothing else. Null when
 * every raise already fits.
 */
export function boundSetRaises(asks: readonly AskedChange[], date: string): AskedChange[] | null {
  if (!asks.some(raisesSets)) return null;
  const cut = affirmedCutHoldsSetCount(date);
  // The plan as it would stand, each raise of this draft counted before the next is read.
  const plan = getPlan() as any[];
  const slotOf = ({ item }: AskedChange) =>
    plan
      .find((day) => Number(day.day_number) === item.day_number)
      ?.items?.find((row: any) => liftKey(row?.exercise) === liftKey(item.exercise));
  let moved = false;
  const out = asks.flatMap((ask): AskedChange[] => {
    if (!raisesSets(ask)) return [ask];
    const { item, change } = ask;
    const from = item.before!.sets ?? 0;
    const asked = item.asks.sets!;
    const habit = cut ? null : habitualWorkingSetCountBefore(item.exercise, date);
    const slot = slotOf(ask);
    const group = slot ? primaryMuscleGroup(item.exercise, slot.muscle_group ?? null) : null;
    let to = habit == null || !group ? from : Math.max(from, Math.min(asked, liftStepCeiling(habit)));
    const fits = () => {
      slot.sets = to;
      return (
        groupHabitBoundHolds(group!, plannedWeeklyGroupSets(plan as PlanQualityDay[]).get(group!) ?? 0, date) &&
        weeklyGroupHasRoom(weeklyGroupEffectiveSets(date, group!), to - from)
      );
    };
    while (to > from && !fits()) to -= 1;
    if (slot) slot.sets = to;
    if (to === asked) return [ask];
    moved = true;
    // Its reason was written about the number it asked for.
    const { sets: _asked, reason: _reason, ...others } = change;
    const { sets: _sets, ...rest } = item.asks;
    if (to > from) return [{ ...ask, change: { ...others, sets: to }, item: { ...item, asks: { ...rest, sets: to } } }];
    return Object.keys(rest).length ? [{ ...ask, change: others, item: { ...item, asks: rest } }] : [];
  });
  return moved ? out : null;
}
