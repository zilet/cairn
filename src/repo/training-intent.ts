import { hasPlannedTraining, hasRecentLifting } from "./first-run.js";
import { effectiveGoalMode, getProfile, normalizeDiscipline, setProfile, type GoalMode } from "./profile.js";
import { localDateISO } from "./shared.js";

export const TRAINING_PRIORITIES = ["longevity", "muscle", "leanness", "strength", "endurance"] as const;
export type TrainingPriority = (typeof TRAINING_PRIORITIES)[number];
export type EnduranceRole = "none" | "supporting" | "co_primary" | "primary";

export interface EnduranceCapacityTarget {
  sport: string;
  target_duration_min: number;
  context?: string | null;
}

export interface TrainingIntent {
  priorities: TrainingPriority[];
  endurance_role: EnduranceRole;
  endurance_capacity?: EnduranceCapacityTarget | null;
  /**
   * "none" = the athlete SAID they do not lift. Present only then: an unset key means
   * nothing was said, never "they lift". A pause ("can't lift this month") is not this.
   */
  strength_role?: "none";
}

/**
 * What is actually stored: only what was said. Someone who has stated nothing but "I
 * don't lift" has no priorities and no endurance role on file — `getTrainingIntent`
 * fills those from the derived view, and nothing here invents them.
 */
export type StatedTrainingIntent = Omit<TrainingIntent, "endurance_role"> & { endurance_role?: EnduranceRole };

export interface ResolvedTrainingIntent extends TrainingIntent {
  source: "explicit" | "derived";
}

const PRIORITY_SET = new Set<TrainingPriority>(TRAINING_PRIORITIES);
const ENDURANCE_ROLES = new Set<EnduranceRole>(["none", "supporting", "co_primary", "primary"]);

function capString(value: unknown, max: number): string | null {
  if (value == null) return null;
  const clean = String(value).trim().replace(/\s+/g, " ").slice(0, max);
  return clean || null;
}

function normalizeCapacity(value: unknown): EnduranceCapacityTarget | null {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const sport = capString(raw.sport, 60);
  const duration = Number(raw.target_duration_min);
  if (!sport || !Number.isFinite(duration) || duration <= 0) return null;
  return {
    sport,
    target_duration_min: Math.max(1, Math.min(1_440, Math.round(duration))),
    context: capString(raw.context, 240),
  };
}

function intentRecord(value: unknown): Record<string, unknown> | null {
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

function normalizePriorities(value: unknown): TrainingPriority[] {
  const priorities: TrainingPriority[] = [];
  for (const item of Array.isArray(value) ? value : []) {
    const priority = String(item ?? "")
      .trim()
      .toLowerCase() as TrainingPriority;
    if (PRIORITY_SET.has(priority) && !priorities.includes(priority)) priorities.push(priority);
    if (priorities.length === 5) break;
  }
  return priorities;
}

function saysNoLifting(obj: Record<string, unknown>): boolean {
  return (
    String(obj.strength_role ?? "")
      .trim()
      .toLowerCase() === "none"
  );
}

/**
 * Normalize the profile-facing intent contract. Invalid values return null so a
 * persisted malformed/unknown shape safely falls back to the legacy-derived read.
 * Priorities and an endurance role are required — except beside `strength_role: "none"`,
 * which stands on its own: only the parts that were stated are kept.
 */
export function normalizeTrainingIntent(value: unknown): StatedTrainingIntent | null {
  const obj = intentRecord(value);
  if (!obj) return null;
  const noLifting = saysNoLifting(obj);
  if (!noLifting && !Array.isArray(obj.priorities)) return null;
  const priorities = normalizePriorities(obj.priorities);
  const role = String(obj.endurance_role ?? "")
    .trim()
    .toLowerCase() as EnduranceRole;
  const roleStated = ENDURANCE_ROLES.has(role);
  if (!noLifting && (!priorities.length || !roleStated)) return null;
  const hasCapacity = Object.hasOwn(obj, "endurance_capacity");
  const capacity = hasCapacity ? normalizeCapacity(obj.endurance_capacity) : null;
  if (hasCapacity && obj.endurance_capacity != null && capacity == null) return null;
  if (!noLifting) return { priorities, endurance_role: role, endurance_capacity: capacity };
  return {
    priorities,
    ...(roleStated ? { endurance_role: role } : {}),
    ...(capacity ? { endurance_capacity: capacity } : {}),
    strength_role: "none",
  };
}

/**
 * Is this a write the intent contract can apply? The full shape, or a change to the
 * lifting fact alone (`{strength_role: "none"}` sets it, `{strength_role: null}` clears it).
 */
export function isTrainingIntentPatch(value: unknown): boolean {
  if (normalizeTrainingIntent(value)) return true;
  const obj = intentRecord(value);
  return !!obj && Object.hasOwn(obj, "strength_role") && obj.strength_role == null && !statesOrder(obj);
}

function statesOrder(obj: Record<string, unknown>): boolean {
  return ["priorities", "endurance_role", "endurance_capacity"].some((key) => obj[key] != null);
}

/**
 * The one write rule for `profile.training_intent_json`, applied by `setProfile`:
 *   - null clears everything back to the derived view;
 *   - a write that says nothing about lifting keeps a stored "none" (a profile form that
 *     saves the goal order must not quietly make them a lifter);
 *   - a write that speaks about lifting keeps every stored part it does not restate;
 *   - an unreadable write changes nothing.
 */
export function mergeTrainingIntent(patch: unknown, stored: string | null | undefined): string | null {
  if (patch == null) return null;
  const kept = stored ?? null;
  const next = intentRecord(patch);
  if (!next) return kept;
  const current = normalizeTrainingIntent(kept);
  if (!Object.hasOwn(next, "strength_role")) {
    const normalized = normalizeTrainingIntent(next);
    if (!normalized) return kept;
    return JSON.stringify(current?.strength_role ? { ...normalized, strength_role: "none" } : normalized);
  }
  const strength_role = saysNoLifting(next) ? "none" : null;
  // The lifting fact alone moves; every stated part of the order stays as it was.
  const factOnly = () =>
    strength_role || current?.strength_role ? serializeTrainingIntent({ ...current, strength_role }) : kept;
  if (!statesOrder(next)) return factOnly();
  const statedPriorities = normalizePriorities(next.priorities);
  const { endurance_capacity: storedCapacity, ...rest } = current ?? {};
  return (
    serializeTrainingIntent({
      ...rest,
      // An empty list is not a stated order, and the stored capability belongs to the stored order.
      priorities: statedPriorities.length ? statedPriorities : (current?.priorities ?? []),
      ...(next.endurance_role != null ? { endurance_role: next.endurance_role } : {}),
      endurance_capacity: next.endurance_capacity ?? (statedPriorities.length ? null : (storedCapacity ?? null)),
      strength_role,
    }) ?? factOnly()
  );
}

export function serializeTrainingIntent(value: unknown): string | null {
  if (value == null) return null;
  const normalized = normalizeTrainingIntent(value);
  return normalized ? JSON.stringify(normalized) : null;
}

function derivedPriorities(discipline: "strength" | "endurance" | "hybrid", mode: GoalMode): TrainingPriority[] {
  const priorities: TrainingPriority[] =
    discipline === "endurance"
      ? ["endurance", "longevity", "strength"]
      : discipline === "hybrid"
        ? ["strength", "endurance", "muscle", "longevity"]
        : ["strength", "muscle", "longevity"];
  if (mode === "lose") {
    const insertAt = discipline === "endurance" ? 1 : 2;
    priorities.splice(insertAt, 0, "leanness");
  } else if (mode === "gain") {
    const withoutMuscle: TrainingPriority[] = priorities.filter((priority) => priority !== "muscle");
    withoutMuscle.unshift("muscle");
    return withoutMuscle.slice(0, 5);
  }
  return [...new Set(priorities)].slice(0, 5);
}

/**
 * Resolve the athlete's durable goal hierarchy. Explicit intent wins; old
 * profiles keep their prior discipline/goal-mode behavior through a derived view.
 */
export function getTrainingIntent(profile?: any): ResolvedTrainingIntent {
  const athlete = profile ?? getProfile() ?? {};
  const onFile = normalizeTrainingIntent(athlete.training_intent_json);
  // A stored "none" beside a lifting plan or recent lifting is outranked by what they do:
  // the intent reads as if it had never been said.
  const explicit =
    onFile?.strength_role === "none" && !doesNotLift(athlete)
      ? normalizeTrainingIntent({ ...onFile, strength_role: null })
      : onFile;
  if (explicit?.priorities.length && explicit.endurance_role) {
    return { ...explicit, endurance_role: explicit.endurance_role, source: "explicit" };
  }
  const discipline = normalizeDiscipline(athlete.primary_discipline, athlete.primary_discipline);
  const endurance_role: EnduranceRole =
    discipline === "endurance" ? "primary" : discipline === "hybrid" ? "co_primary" : "none";
  if (explicit) {
    // They said they do not lift and left the rest unsaid: the unsaid parts stay the
    // derived view, minus the two priorities that only lifting serves.
    const derived = derivedPriorities(discipline, effectiveGoalMode(athlete));
    const stated = explicit.priorities.length > 0;
    return {
      priorities: stated
        ? explicit.priorities
        : derived.filter((priority) => priority !== "strength" && priority !== "muscle"),
      endurance_role: explicit.endurance_role ?? endurance_role,
      endurance_capacity: explicit.endurance_capacity ?? null,
      strength_role: "none",
      source: stated ? "explicit" : "derived",
    };
  }
  return {
    priorities: derivedPriorities(discipline, effectiveGoalMode(athlete)),
    endurance_role,
    endurance_capacity: null,
    source: "derived",
  };
}

/** Did the athlete say they do not lift? False whenever nothing was said. */
export function statesNoLifting(profile?: any): boolean {
  const athlete = profile ?? getProfile() ?? {};
  return normalizeTrainingIntent(athlete.training_intent_json)?.strength_role === "none";
}

/**
 * Do they really not lift? They said so AND nothing they do says otherwise: no lifting plan
 * and no lifting logged lately. The one read behind the intent, the prompts, protein and the
 * screens; `statesNoLifting` is only what is on file.
 */
export function doesNotLift(profile?: any, today: string = localDateISO()): boolean {
  return statesNoLifting(profile) && !isLifting(today);
}

/** A lifting plan, or lifting logged lately. */
export function isLifting(today: string = localDateISO()): boolean {
  return hasPlannedTraining() || hasRecentLifting(today);
}

/** The intent as a settings surface shows it: the resolved read, with the fact on file named. */
export function trainingIntentOnFile(profile?: any): ResolvedTrainingIntent {
  const intent = getTrainingIntent(profile);
  return statesNoLifting(profile) ? { ...intent, strength_role: "none" } : intent;
}

/** They asked for a lifting week themselves: a stated "I don't lift" no longer holds. */
export function clearNoLifting(): void {
  if (statesNoLifting()) setProfile({ training_intent: { strength_role: null } });
}

/**
 * May the server draft lifting on its OWN initiative? Not for someone who said they do
 * not lift and has no plan: an automatic path stands down there. Their own request for a
 * lifting week never asks this, and an existing plan keeps being coached.
 */
export function automaticLiftingStandsDown(profile?: any): boolean {
  return statesNoLifting(profile) && !hasPlannedTraining();
}

function priorityIndex(priorities: readonly string[] | undefined, key: string): number {
  if (!priorities) return -1;
  return priorities.indexOf(key);
}

/**
 * Endurance sits behind both muscle and strength in the athlete's own order
 * (or is absent while both of those are present). Used as a ranking fallback
 * when the stored role is missing or unrecognized — never to override an
 * explicit co_primary / primary role.
 */
export function enduranceRanksBelowMuscleAndStrength(
  priorities: readonly string[] | undefined
): boolean {
  const muscle = priorityIndex(priorities, "muscle");
  const strength = priorityIndex(priorities, "strength");
  if (muscle < 0 || strength < 0) return false;
  const endurance = priorityIndex(priorities, "endurance");
  const endRank = endurance < 0 ? Number.POSITIVE_INFINITY : endurance;
  return muscle < endRank && strength < endRank;
}

/**
 * Strength/muscle is the block's main work only when the athlete actually
 * stated their hierarchy (`source === "explicit"`) AND the role is
 * none/supporting — or, when the role is missing, endurance ranked below both
 * muscle and strength. Derived intent keeps the endurance-led tree, including
 * the default `endurance_role: "none"` every never-set strength athlete gets.
 * co_primary / primary also keep that tree, and so does an athlete who does not lift.
 */
export function isStrengthLedIntent(intent: TrainingIntent | ResolvedTrainingIntent | null | undefined): boolean {
  if (!intent || (intent as { source?: string }).source !== "explicit") return false;
  if (intent.strength_role === "none") return false;
  const role = intent.endurance_role;
  if (role === "none" || role === "supporting") return true;
  if (role === "co_primary" || role === "primary") return false;
  return enduranceRanksBelowMuscleAndStrength(intent.priorities);
}

/**
 * Which of muscle vs strength sits higher in the priority order. Muscle before
 * strength (or muscle present and strength absent) ⇒ hypertrophy; otherwise strength.
 */
export function muscleLeadsStrength(priorities: readonly string[] | undefined): boolean {
  const muscle = priorityIndex(priorities, "muscle");
  const strength = priorityIndex(priorities, "strength");
  if (muscle < 0) return false;
  if (strength < 0) return true;
  return muscle < strength;
}
