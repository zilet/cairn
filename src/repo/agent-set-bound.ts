// HOW MANY SETS A TEAM DRAFT MAY ADD. The plan's own set catch-up and the coverage pass both
// ask VOLUME_BOUNDS before a lift gains a set; a set raise written by an agent never did, so a
// relative idea ("one more set") that landed every week kept climbing. It is held to the same
// three rules here: about 1.2x the lift's habit in the weeks before, about 20 weekly sets for
// its muscle group, and no added sets inside an affirmed cut. No habit, no raise.
import { normalizedExerciseKey, resolveExerciseName } from "./exercise-canon.js";
import { getExercise } from "./exercises.js";
import { habitualWorkingSetCountBefore } from "./progression.js";
import type { AskedChange } from "./proposal-overlap.js";
import { affirmedCutHoldsSetCount, perLiftSetCeiling, weeklyGroupHasRoom } from "./volume-tolerance.js";
import { weeklyGroupEffectiveSets } from "./weekly-dose-ledger.js";

const raisesSets = ({ item }: AskedChange): boolean =>
  item.op === "set" && !!item.before && item.asks.sets != null && item.asks.sets > (item.before.sets ?? 0);

function muscleGroup(exercise: string): string | null {
  const id = resolveExerciseName(exercise).exercise_id;
  const group = id == null ? null : (getExercise(id) as any)?.muscle_group;
  return group ? String(group) : null;
}

/**
 * The same changes with every set raise brought inside the bounds: lowered, left out of a change
 * that asks for something else too, or gone with a change that asked for nothing else. Null when
 * every raise already fits.
 */
export function boundSetRaises(asks: readonly AskedChange[], date: string): AskedChange[] | null {
  if (!asks.some(raisesSets)) return null;
  const cut = affirmedCutHoldsSetCount(date);
  const added = new Map<string, number>();
  let moved = false;
  const out = asks.flatMap((ask): AskedChange[] => {
    if (!raisesSets(ask)) return [ask];
    const { item, change } = ask;
    const from = item.before!.sets ?? 0;
    const asked = item.asks.sets!;
    const habit = cut ? null : habitualWorkingSetCountBefore(item.exercise, date);
    let to = habit == null ? from : Math.max(from, Math.min(asked, perLiftSetCeiling(habit)));
    const group = to > from ? muscleGroup(item.exercise) : null;
    if (group) {
      const key = normalizedExerciseKey(group);
      const before = added.get(key) ?? 0;
      const week = weeklyGroupEffectiveSets(date, group);
      while (to > from && !weeklyGroupHasRoom(week, before + to - from)) to -= 1;
      added.set(key, before + to - from);
    }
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
