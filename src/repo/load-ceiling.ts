// ============================================================================
// load-ceiling.ts — ONE answer to "what is the heaviest there is for this lift here, and
// which weights exist". They said how heavy their weights go ("dumbbells up to 25 lb",
// load-limit-words.ts); no prescription the server writes asks for more, or for a weight
// between two they have. What a person LOGS is never held: a heavier set is evidence of a
// heavier weight and lifts the limit by itself (equipment.ts `standingEquipment`).
//
// Nobody said how heavy: every function here answers null / returns its input untouched.
// ============================================================================
import {
  type EquipmentCapability,
  type ExerciseNeeds,
  exerciseNeeds,
  EXTERNAL_LOADS,
  hasImplement,
  type SessionEquipment,
} from "./equipment-capability.js";
import { equipmentOn, standingEquipment } from "./equipment.js";
import { findExercise } from "./exercises.js";
import type { LimitedImplement, LoadLimit } from "./load-limit-words.js";

/** Two readings of one weight: 16 kg is 35.27 lb, and people write 35. */
const SAME_WEIGHT_LB = 0.5;
/** The lightest weight there is stands in for a prescription at least this close under it. */
const LIGHTEST_STANDS_IN = 0.8;

const external = (set: readonly SessionEquipment[]): SessionEquipment[] =>
  set.filter((implement) => EXTERNAL_LOADS.includes(implement));

/** The implements this lift's weight could come from, of the ones they have. */
function loadedWith(needs: ExerciseNeeds | null, capability: EquipmentCapability): SessionEquipment[] {
  const have = (implements_: readonly SessionEquipment[]) =>
    implements_.filter((implement) => hasImplement(capability, implement) === "yes");
  const own = needs?.filter((set) => external(set).length) ?? [];
  if (own.length) return [...new Set(have(own.flatMap(external)))];
  // A band's number is its own. A lunge or a pull-up takes whatever weight there is, and a
  // lift nothing is known about is loaded with one of the things they have.
  if (needs?.some((set) => set.includes("bands")) && !needs.some((set) => !set.length)) return [];
  return have(EXTERNAL_LOADS);
}

/** How heavy this lift can go with what they have; null when nothing they said caps it. */
export function loadLimitFor(
  exercise: string,
  capability: EquipmentCapability,
  storedEquipment?: string | null
): LoadLimit | null {
  if (!capability.limits || /\bbackpack\b/i.test(exercise)) return null;
  const candidates = loadedWith(exerciseNeeds(exercise, storedEquipment), capability);
  if (!candidates.length) return null;
  const limits = candidates.map((implement) => capability.limits?.[implement as LimitedImplement]);
  if (limits.some((limit) => !limit)) return null;
  const known = limits as LoadLimit[];
  const max = Math.max(...known.map((limit) => limit.max));
  if (known.some((limit) => !limit.loads)) return { max };
  return { max, loads: [...new Set(known.flatMap((limit) => limit.loads!))].sort((a, b) => a - b) };
}

function limitOf(exercise: string, read: () => EquipmentCapability): LoadLimit | null {
  try {
    const capability = read();
    if (!capability.limits) return null;
    return loadLimitFor(exercise, capability, findExercise(exercise)?.equipment ?? null);
  } catch {
    return null;
  }
}

/** The plan's own answer: what they have as a rule, a trip aside. */
export function standingLoadLimit(exercise: string, date?: string): LoadLimit | null {
  return limitOf(exercise, () => standingEquipment(date));
}

/** One day's answer: a trip that says what is there, else the standing one. */
export function loadLimitOn(exercise: string, date?: string): LoadLimit | null {
  return limitOf(exercise, () => equipmentOn(date));
}

/**
 * The weight this prescription can really be done with: itself, or the heaviest there is
 * under it. Null (their own choice) when even the lightest is far too heavy for it.
 * Bodyweight (null) and assistance (negative) are never touched.
 */
export function holdToLimit(limit: LoadLimit | null, weight: number): number | null;
export function holdToLimit(limit: LoadLimit | null, weight: number | null): number | null;
export function holdToLimit(limit: LoadLimit | null, weight: number | null): number | null {
  if (!limit || weight == null || !(weight > 0)) return weight;
  if (!limit.loads) return Math.min(weight, limit.max);
  const under = limit.loads.filter((load) => load <= weight + SAME_WEIGHT_LB);
  if (under.length) return under[under.length - 1];
  return weight >= limit.loads[0] * LIGHTEST_STANDS_IN ? limit.loads[0] : null;
}

/** Is there anything heavier than this weight to go to? */
export function heavierThan(limit: LoadLimit, weight: number): boolean {
  return limit.max > weight + SAME_WEIGHT_LB;
}

/**
 * The load a step from `from` lands on: `step` itself, capped at the heaviest. Between
 * fixed weights the next one up is often a bigger jump than a step, so it waits until the
 * reps say it is there (`holds`). Null: no step up from here for now.
 */
export function stepWithin(
  limit: LoadLimit | null,
  from: number,
  step: number,
  holds: (load: number) => boolean
): number | null {
  if (!limit || from <= 0) return step;
  if (!heavierThan(limit, from)) return null;
  if (!limit.loads) return Math.min(step, limit.max);
  const next = limit.loads.find((load) => load > from + SAME_WEIGHT_LB) as number;
  return next <= step + SAME_WEIGHT_LB || holds(next) ? next : null;
}

/** An eased load: the nearest one there is under the weight worked, when it is not a different exercise. */
export function easeWithin(limit: LoadLimit | null, from: number, eased: number): number | null {
  if (!limit?.loads) return holdToLimit(limit, eased);
  const lighter = limit.loads.filter((load) => load < from - SAME_WEIGHT_LB && load >= from * 0.7);
  return lighter.filter((load) => load <= eased + SAME_WEIGHT_LB).at(-1) ?? lighter[0] ?? null;
}

/** The same, for a caller that eases one card item: with nothing lighter, the weight it came from. */
export function easedOnTheirs(exercise: unknown, from: unknown, eased: number | null, date?: string): number | null {
  const worked = Number(from);
  if (eased == null || !(eased > 0) || !(worked > 0)) return eased;
  const limit = loadLimitOn(String(exercise ?? ""), date);
  if (!limit) return eased;
  const full = holdToLimit(limit, worked) ?? worked;
  return easeWithin(limit, full, eased) ?? full;
}
