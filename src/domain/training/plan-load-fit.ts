/**
 * THE PLAN, BROUGHT TO THE WEIGHTS THEY HAVE. When they say how heavy those go, a slot
 * written past that comes down to the heaviest there is, with the reps that load is worth, so
 * the first session at it is still work. Every slot it touches is kept as it was for the Undo
 * (stated-equipment.ts), and one they changed since is left alone on the way back.
 */
import { db } from "../../db.js";
import { REP_RANGE_CEILING, TOP_WEIGHT_RANGE } from "../../repo/lift-response.js";
import { holdToLimit, standingLoadLimit } from "../../repo/load-ceiling.js";
import { epleyLoad, repsAtLoad } from "../../repo/outcome-comparability.js";
import { stampNow } from "../../repo/prescription-authorship.js";
import { bumpTrainingDataVersion } from "../../repo/training-cache.js";

interface Slot {
  target_weight: number | null;
  rep_low: number | null;
  rep_high: number | null;
  prescribed_at: string | null;
}

export interface FittedLoad {
  plan_item_id: number;
  exercise: string;
  from: Slot;
  to: Slot;
}

/** The range this load is worth at the same effort: the reps already asked for, or more of them. */
function repsAtLighter(slot: Slot, weight: number): Pick<Slot, "rep_low" | "rep_high"> {
  const { rep_low, rep_high, target_weight } = slot;
  if (rep_low == null || rep_high == null || target_weight == null) return { rep_low, rep_high };
  const held = Math.floor(repsAtLoad(epleyLoad(target_weight, rep_low), weight));
  if (held <= rep_high) return { rep_low, rep_high };
  // The estimate runs high at high reps, so it is taken a little under.
  const high = Math.max(rep_high, Math.min(REP_RANGE_CEILING, Math.floor(held * 0.85)));
  return { rep_low: Math.max(rep_low, high - TOP_WEIGHT_RANGE), rep_high: high };
}

const write = (id: number, slot: Slot): void => {
  db.prepare(`UPDATE plan_items SET target_weight = ?, rep_low = ?, rep_high = ?, prescribed_at = ? WHERE id = ?`).run(
    slot.target_weight,
    slot.rep_low,
    slot.rep_high,
    slot.prescribed_at,
    id
  );
};

/** Bring every slot past what they have down to it. Answers what changed; nothing said, nothing changes. */
export function fitPlanToTheirLoads(): FittedLoad[] {
  const rows = db
    .prepare(
      `SELECT pi.id AS id, e.name AS name, pi.target_weight, pi.rep_low, pi.rep_high, pi.prescribed_at
         FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id
        WHERE pi.target_weight > 0 ORDER BY pi.id`
    )
    .all() as unknown as Array<Slot & { id: number; name: string }>;
  const fitted: FittedLoad[] = [];
  for (const { id, name, ...slot } of rows) {
    const weight = holdToLimit(standingLoadLimit(name), slot.target_weight);
    // A weight just off one they own (35 for a 16 kg bell) is that one, not a change.
    if (weight != null && Math.abs(weight - (slot.target_weight as number)) <= 0.5) continue;
    if (weight === slot.target_weight) continue;
    const from = { ...slot };
    const to: Slot = {
      target_weight: weight,
      ...(weight == null ? { rep_low: slot.rep_low, rep_high: slot.rep_high } : repsAtLighter(from, weight)),
      prescribed_at: stampNow("brain"),
    };
    write(id, to);
    fitted.push({ plan_item_id: id, exercise: name, from, to });
  }
  if (fitted.length) bumpTrainingDataVersion();
  return fitted;
}

/** The Undo: each slot still as this left it goes back; a slot changed since keeps the newer number. */
export function unfitPlanLoads(fitted: readonly FittedLoad[]): void {
  for (const change of fitted) {
    const now = db
      .prepare(
        `SELECT e.name AS name, pi.target_weight, pi.rep_low, pi.rep_high FROM plan_items pi
           JOIN exercises e ON e.id = pi.exercise_id WHERE pi.id = ?`
      )
      .get(change.plan_item_id) as (Slot & { name: string }) | undefined;
    const untouched =
      now?.name === change.exercise &&
      now.target_weight === change.to.target_weight &&
      now.rep_low === change.to.rep_low &&
      now.rep_high === change.to.rep_high;
    if (untouched) write(change.plan_item_id, change.from);
  }
  if (fitted.length) bumpTrainingDataVersion();
}
