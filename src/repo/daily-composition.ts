import { normalizeSessionSuggestionResult, safeAgentWeight } from "./adaptive-session.js";
// Imported explicitly, NOT leaned on as a global: client-globals.d.ts declares a
// `pickDayVariant` for the client bundle's shared scope, so a server module that
// forgets this import still typechecks and then throws at runtime.
import { dayOffName, plannedDayName } from "./hard-days.js";
import { crossDayNoun, PLANNED_DAY_WHY, TEMPLATE_CROSS_DAY_WHY } from "./day-read-prose.js";
import { pickDayVariant } from "./brain/day-read-rules.js";
import { cardioPlanIdentity } from "./cardio-plan-identity.js";
import { canonicalGroup, classifyMuscleGroup, isMobility, isPrepMovement, normalizedExerciseKey } from "./exercise-canon.js";
import { cardioPainRelevance, REACH_NO_ROOM_WHY, type DailyDecisionEnvelope } from "./daily-decision.js";
import { climbsByRung, offeredFreely, rungOf } from "./bodyweight-ladder.js";
import { refusedRungs } from "./rung-refusals.js";
import { steadyRungsOnly } from "./steadiness.js";
import { dayEquipment, equipmentBar, fitOrSubstitute, NO_STAND_IN_NOTES, STAND_IN_REASONS, type StandIn } from "./equipment-fit.js";
import {
  findExercise,
  hasUnloadedWorkingHistory,
  recentLiftEvidence,
  recentWorkingSeconds,
  recentWorkingWeight,
} from "./exercises.js";
import { type LongRunRamp, isQualityRunPrescription, longRunPrescription, longRunRampNote } from "./long-run-ramp.js";
import { painAreaLoadsExercise } from "./pain-relevance.js";
import { getPlanDay } from "./plan.js";
import { focusWithoutAbsentMovements } from "./plan-day-focus.js";
import { planDayDisplayName } from "./plan-day-name.js";
import { classifyPattern } from "./exercise-variations.js";
import {
  collapseRegionDuplicates,
  pairForSession,
  type SupersetUnpaired,
  validSupersetGroup,
} from "./composition-pairing.js";
import { applyWeeklyDose, cardWorkMinutes } from "./composition-dose.js";
import { weeklyDoseSoftLine } from "./weekly-dose-ledger.js";
import { nextLoadStep } from "./progression.js";
import { easedOnTheirs, easeWithin, holdToLimit, loadLimitFor, storedEquipmentOf } from "./load-ceiling.js";
import type { EasedLift } from "./lift-comparability.js";
import { easedLoad } from "./load-grid.js";
import type { LoadLimit } from "./load-limit-words.js";
import { NO_LIGHTER_WEIGHT_EASE } from "./progression-voice.js";
import { stressBudgetItemNotes } from "./stress-budget.js";
import { standingEveSetCap, standingEveTrimKeys } from "./composition-eve.js";
import { type SetQualityLifts, setQualityNoteFor } from "./composition-set-quality.js";
import { isStatedRunDay } from "./profile.js";
import { adaptBasePlanDayForRecovery } from "./recovery-cycles.js";
import { ownDosePhrases } from "./recovery-voice.js";
import { type SaturatedSubstitution, substituteSaturatedPlanItems } from "./saturated-substitution.js";
import { finite } from "../lib/numbers.js";
import { daysBetweenISO } from "../lib/dates.js";
import {
  orderPlanItemsForEffect,
  PLAN_ITEM_EFFECT_TIER,
  planItemEffectTier,
  planItemsOutOfOrder,
} from "../domain/training/plan-item-order.js";
import { clipProse } from "./shared.js";

// Stage 3 of the adaptive daily training plan — bounded agent composition.
// The agent composes INSIDE the deterministic Stage 2 envelope; it never
// redefines safety. This module is the server-side normalizer + deterministic
// fallback that make that boundary real: every agent item is re-verified,
// clamped, and checked against the envelope's exclusions/caps and the
// safe-exercise-introduction rules, and any invalid/empty/over-excluded output
// falls back to a usable deterministic session built from the same envelope.

export interface ComposedSession {
  name: string | null;
  focus: string | null;
  why: string | null;
  est_minutes: number | null;
  items: any[];
  // The plan-day lifts the day's set budget DEFERRED off this card (fitPlanDaySetBudget),
  // omit-when-empty. Persisted on the composition's provenance (`plan_day_deferred`,
  // adaptive-session.ts) so the log never reads a card that left plan lifts behind as
  // having carried the plan (session-dose-log.ts sessionCarriedPlannedVolume).
  deferred?: string[];
  // The lifts the DAY made lighter, each with what it would have asked for on a full one.
  // Persisted as `eased_lifts` beside the card, so no later read takes the lighter work for
  // a weaker athlete (lift-comparability.ts exposureEasing).
  eased?: EasedLift[];
}

export interface CompositionValidation {
  ok: boolean;
  reason: string | null;
  // A dropped item carries only `exercise` + `reason`. A plan-day item the day's set
  // budget trimmed (`day_set_budget`) stays on the card and says what it lost.
  rejected: Array<{ exercise: string; reason: string; sets_from?: number; sets_to?: number }>;
  novel_introduced: number;
  capped: boolean;
  reach_landed: boolean;
  // Slots this composition re-pointed away from a still-recovering group, and the
  // ones it could not (the athlete's own week held nothing for a fresh area, so
  // that work stayed and was lightened as before). Absent on an ordinary day.
  substitutions?: SaturatedSubstitution[];
  substitutions_unavailable?: string[];
  // Groupings the superset rules took apart (composition-pairing.ts enforceSupersetRules):
  // a group of three, a pair on two fixed stations, a fourth pair. Omit-when-empty.
  unpaired?: SupersetUnpaired[];
}

// Opt-in per call site, because the law is about the athlete's OWN template. A
// plan-sourced composition (the adaptive pick, or the day the athlete tapped)
// composes FROM the weekly plan, so re-pointing a slot inside it hands back more
// of the athlete's own work. An agent-authored session is a different contract —
// it was composed against this same envelope and already told which groups are
// reduced — so nothing here rewrites its choices behind its back.
export interface ComposeSessionOptions {
  substituteSaturated?: boolean;
  // `manual_plan`: the athlete snapshotted a day of their OWN plan, and that day is
  // what they get, inside today's safety bounds. Every clamp, easing, hold, exclusion
  // and cap still applies — a brake still LOWERS a load — but nothing is added or
  // raised on top of what they wrote: no reach, no peak single, no earned floor, and a
  // progression target is taken only when it does not ask for more load or time.
  planSnapshot?: boolean;
  // Composed FROM the athlete's own plan day (the adaptive deterministic path; a
  // `planSnapshot` implies it). Such a card never silently loses authored work: the
  // day's item cap drops nothing, and the day's set budget trims sets largest-first
  // down to one each — every trim recorded (`day_set_budget`) and said on the card —
  // never an item. An agent-authored session keeps the plain clamp.
  planSourced?: boolean;
  // The plateau ladder's `set_quality` lever, PRE-COMPUTED by the caller
  // (composition-set-quality.ts `setQualityLiftsFromLadder(unitPlateauLadder(date))`):
  // the plan lifts whose unit's next lever is effort. At most one card item carries one
  // short note for it (take the working sets closer to the limit, inside the rep range) —
  // never a load or set change. Taken as an input, never read here: the ladder reads the
  // capability read and the progression engine, a meaningful cost on the Today path and a
  // call path back into today's composition. Omitted = no note.
  setQuality?: SetQualityLifts | null;
}

function volumeCap(envelope: DailyDecisionEnvelope): number {
  switch (envelope.caps.volume) {
    case "minimal":
      return 4;
    case "reduced":
      return 7;
    default:
      return 12;
  }
}

function workingSetCap(envelope: DailyDecisionEnvelope): number {
  switch (envelope.caps.volume) {
    case "minimal":
      return 6;
    case "reduced":
      return 12;
    default:
      return 24;
  }
}

// The REDUCED areas are a safety decision the server already made — a group that
// is still carrying recent work, or one running above its productive volume.
// Until now `reduced` reached the session as a LINE IN THE PROMPT ("keep light,
// do NOT overload") and NOTHING else, so an agent that ignored it was never
// corrected. That breaks the law the rest of this module exists to enforce:
// safety logic is deterministic, agents only phrase it.
//
// It CLAMPS rather than rejects, because "reduced" means less, not none. The
// envelope deliberately still ALLOWS these areas; dropping their items would
// silently delete work the plan calls for and hand the athlete a thinner session
// than anyone decided on. So sets come down and the target is eased, and both
// compose with (never override) any deeper day-level easing already in force.
const REDUCED_ITEM_SET_CAP = 2;
const REDUCED_INTENSITY_FACTOR = 0.9;

function perItemSetCap(envelope: DailyDecisionEnvelope): number {
  switch (envelope.caps.volume) {
    case "minimal":
      return 2;
    case "reduced":
      return 3;
    default:
      return 6;
  }
}

const ADAPTATION_NOTE_BUDGET = 500;

// The athlete's own note is never truncated. It carries their safety cues — a
// "sharp pain = stop" sits at the END of a long one — so trimming the tail to fit
// a composition sentence would cut exactly the line that must survive. The
// server's sentence is the part that yields: if the prefix will not fit in front
// of the existing note, the note stands alone.
function adaptationNote(note: unknown, text: string): string {
  const existing = String(note ?? "").trim();
  if (!existing) return String(text).slice(0, ADAPTATION_NOTE_BUDGET);
  if (existing.toLowerCase().includes(text.toLowerCase())) return existing;
  const lead = `${String(text).replace(/[.]+$/, "")}. `;
  if (lead.length + existing.length > ADAPTATION_NOTE_BUDGET) return existing;
  return `${lead}${existing}`;
}

// Athlete-facing composition notes. Each branch is a SET rotated by day + exercise
// so two lifts in the same state on one screen do not print the same sentence, and
// one lift stays stable all day. Index 0 is the canonical phrasing.
export const REDUCED_AREA_NOTES: readonly [string, ...string[]] = [
  "Kept light — this area is still carrying recent work",
  "This area is still working through what you did recently, so it stays light today",
  "Keeping this one light; the area hasn't fully come back from the last few days",
  "A lighter look here — this area is still carrying recent work",
  "Still some recent work sitting in this area, so it stays on the lighter side",
];

export const EASED_TODAY_NOTES: readonly [string, ...string[]] = [
  "Eased for today.",
  "Eased for today. This one is set a little easier.",
  "Eased for today. Leave a little more in the tank on this lift.",
  "Eased for today. Keep the effort honest and stop a bit earlier.",
];

export const HOLD_TARGET_NOTES: readonly [string, ...string[]] = [
  "Holding the current target today",
  "Same target as last time — hold here",
  "Keep this one where it is today",
  "No change on the load today; hold what you've been using",
];

// A plan-day card the day's set budget trimmed: the lift stays, with fewer sets.
export const DAY_BUDGET_TRIM_NOTES: readonly [string, ...string[]] = [
  "Fewer sets today so the whole session fits",
  "Trimmed to fewer sets today — every lift stays on, each a little shorter",
  "A shorter look at this one today so the rest of the session keeps its place",
  "Fewer sets here today; the session keeps all its lifts",
];

// A plan-day card whose lowest-priority accessories were DEFERRED to fit the day: one
// plain line on the card naming them (rendered with the lifts' names).
export const DAY_BUDGET_DEFERRED_NOTES: readonly [(names: string) => string, ...((names: string) => string)[]] = [
  (names) => `Left for another day so today fits: ${names}.`,
  (names) => `Today's card is shorter — ${names} left for another day.`,
  (names) => `To keep today inside its budget, ${names} wait for another day.`,
];

// The plan-day budget's floors (fitPlanDaySetBudget). Conservative coaching defaults:
// a compound or anchor lift is worth at least two working sets where the budget allows
// (one working set of a main lift is a token, not a session), every other lift one.
export const PLAN_DAY_BUDGET_POLICY = Object.freeze({
  /** A compound (primary/secondary effect tier) keeps at least this many working sets where the budget allows. */
  compound_min_sets: 2,
  /** Every other lift keeps at least this many while it stays on the card. */
  accessory_min_sets: 1,
});

function planItemIsCompound(item: any): boolean {
  const tier = planItemEffectTier(item);
  return tier === PLAN_ITEM_EFFECT_TIER.primary || tier === PLAN_ITEM_EFFECT_TIER.secondary;
}

function planItemIsDeferrable(item: any): boolean {
  const tier = planItemEffectTier(item);
  return tier === PLAN_ITEM_EFFECT_TIER.isolation || tier === PLAN_ITEM_EFFECT_TIER.core;
}

// The day's working-set budget (and, when the athlete named one, their time) on the
// athlete's OWN plan day — an explicit, recorded rule, never a silent one:
//   1. sets come off the largest item first (a tie goes to the item later in effect
//      order, so the day's lead lifts keep more), down to each lift's floor — two for a
//      compound or anchor, one for anything else (PLAN_DAY_BUDGET_POLICY);
//   2. still over: the lowest-priority ACCESSORIES (isolation and core, latest in effect
//      order first) are DEFERRED — taken off today's card, each one returned so the caller
//      records it and names it on the card — until the day fits;
//   3. still over (compounds alone exceed it): compounds come down to one set each.
// An item `keep` protects (a lift the athlete asked for today) is never trimmed or
// deferred. Mutates `sets`; returns the trims, the deferred items and the strength total
// left. Cardio carries no sets and is untouched; prep is trimmed to one, never deferred.
function fitPlanDaySetBudget(
  items: any[],
  budget: number,
  keep: (item: any) => boolean,
  minutes: number | null = null
): { total: number; trims: Array<{ item: any; from: number; to: number }>; deferred: any[] } {
  const policy = PLAN_DAY_BUDGET_POLICY;
  const strength = items.filter((item) => item?.kind !== "cardio");
  const before = new Map<any, number>(strength.map((item) => [item, Math.max(1, Number(item.sets) || 1)]));
  let total = [...before.values()].reduce((sum, sets) => sum + sets, 0);
  const effectRank = new Map<any, number>(orderPlanItemsForEffect(strength).map((item, index) => [item, index]));
  const deferred = new Set<any>();
  const live = () => items.filter((item) => !deferred.has(item));
  const overTime = () => minutes != null && minutes > 0 && cardWorkMinutes(live()) > minutes;
  const over = () => total > budget || overTime();
  const trimTo = (floorOf: (item: any) => number) => {
    while (over()) {
      let pick: any = null;
      for (const item of strength) {
        if (deferred.has(item) || keep(item)) continue;
        const sets = Number(item.sets) || 1;
        if (sets <= floorOf(item)) continue;
        const pickSets = pick ? Number(pick.sets) || 1 : 0;
        const later = (effectRank.get(item) ?? 0) > (effectRank.get(pick) ?? 0);
        if (!pick || sets > pickSets || (sets === pickSets && later)) pick = item;
      }
      if (!pick) return;
      pick.sets = (Number(pick.sets) || 1) - 1;
      total -= 1;
    }
  };
  // 1. down to the floors.
  trimTo((item) =>
    planItemIsCompound(item)
      ? Math.min(before.get(item) ?? 1, policy.compound_min_sets)
      : Math.min(before.get(item) ?? 1, policy.accessory_min_sets)
  );
  // 2. defer the lowest-priority accessories.
  const deferrable = strength
    .filter((item) => !keep(item) && planItemIsDeferrable(item))
    .sort((a, b) => (effectRank.get(b) ?? 0) - (effectRank.get(a) ?? 0));
  for (const item of deferrable) {
    if (!over()) break;
    deferred.add(item);
    total -= Number(item.sets) || 1;
  }
  // 3. compounds alone still exceed it: down to one set each.
  trimTo(() => policy.accessory_min_sets);
  const trims = strength
    .filter((item) => !deferred.has(item) && (Number(item.sets) || 1) < (before.get(item) ?? 0))
    .map((item) => ({ item, from: before.get(item) as number, to: Number(item.sets) || 1 }));
  return { total, trims, deferred: strength.filter((item) => deferred.has(item)) };
}

function isPrepCompositionItem(item: { exercise?: unknown; muscle_group?: unknown }): boolean {
  return isMobility(item.muscle_group == null ? null : String(item.muscle_group)) || isPrepMovement(String(item.exercise ?? ""));
}

function compositionNoteFor(
  variants: readonly [string, ...string[]],
  date: string,
  code: string,
  exercise: unknown
): string {
  return pickDayVariant(variants, date, `daily-composition:${code}:${normalizedExerciseKey(String(exercise ?? ""))}`);
}

/**
 * The reduced-area clamp for ONE item whose group only the race build's stress budget
 * reduced (taper / race week: `stressBudgetDecision`, load not held) — the same set cap,
 * the same eased load on the lift's own grid and the same rotated note this module puts
 * on the composed card. For read surfaces that show a day AHEAD (the plan day-detail):
 * they print the card that day will carry, from these numbers, never a second copy of
 * them. Day-level caps (the morning's easy/deload, the session set budget) are that
 * morning's to decide and are not applied here.
 */
export function stressReducedItemDose(
  item: {
    exercise: unknown;
    muscle_group?: unknown;
    mode?: unknown;
    sets?: unknown;
    target_weight?: unknown;
    target_seconds?: unknown;
    note?: unknown;
  },
  date: string,
  code: unknown
): { sets: number | null; target_weight: number | null; target_seconds: number | null; note: string | null } {
  const sets = finite(item.sets);
  const timed = String(item.mode ?? "") === "timed";
  const seconds = finite(item.target_seconds);
  const weight = finite(item.target_weight);
  const group = item.muscle_group == null ? null : String(item.muscle_group);
  const notes = stressBudgetItemNotes(code);
  const prep = isPrepCompositionItem({ exercise: item.exercise, muscle_group: group });
  return {
    sets: sets == null ? null : Math.max(1, Math.min(sets, REDUCED_ITEM_SET_CAP)),
    target_weight:
      timed && seconds != null
        ? weight
        : easedOnTheirs(item.exercise, weight, easedLoad(weight, REDUCED_INTENSITY_FACTOR, item.exercise, group), date),
    target_seconds:
      timed && seconds != null ? Math.max(1, Math.round(seconds * REDUCED_INTENSITY_FACTOR)) : seconds,
    note:
      notes && !prep ? adaptationNote(item.note, compositionNoteFor(notes, date, "stress", item.exercise)) : null,
  };
}

// A hold/deload already has a progression why on the card. Prepending a second
// hold sentence is the double-speak this module used to print every morning.
function itemAlreadyHasProgressionHoldWhy(
  candidate: DailyDecisionEnvelope["candidates"][number] | undefined
): boolean {
  const action = candidate?.action;
  if (action !== "hold" && action !== "deload") return false;
  const why = String(candidate?.progression_evidence?.why ?? "").trim();
  return why.length > 0;
}

function trustedCandidateMetadata(candidate: DailyDecisionEnvelope["candidates"][number] | undefined) {
  if (!candidate) return {};
  return {
    brain_decision_id: candidate.brain_decision_id ?? null,
    brain_change_summary: candidate.brain_change_summary ?? null,
    brain_change_reason: candidate.brain_change_reason ?? null,
    brain_change_reason_provenance: candidate.brain_change_reason_provenance ?? null,
    brain_change_reversible: candidate.brain_change_reversible ?? null,
  };
}

// Would the progression's authorized target ask for MORE than this item already
// prescribes — more load (the larger signed value: less assist is harder too), load
// on a bodyweight card, or more seconds? Only a plan snapshot asks.
function authorizedTargetRaises(
  item: any,
  candidate: DailyDecisionEnvelope["candidates"][number] | undefined
): boolean {
  const target = candidate?.authorized_target;
  if (!target) return false;
  if (target.mode === "timed") {
    const want = finite(target.target_seconds);
    const have = finite(item.target_seconds);
    if (want != null && (have == null || want > have)) return true;
    const wantLoad = finite(target.target_weight);
    const haveLoad = finite(item.target_weight);
    return wantLoad != null && (haveLoad == null ? wantLoad > 0 : wantLoad > haveLoad);
  }
  const want = finite(target.target_weight);
  const have = finite(item.target_weight);
  if (want == null) return false;
  return have == null ? want > 0 : want > have;
}

// The athlete-facing reason for a card's number when composition's own floor set it.
export const EARNED_FLOOR_REASONS: readonly [(w: number) => string, ...((w: number) => string)[]] = [
  (w) => `Your recent sets have already capped the range at ${w} lb, so today starts there rather than below it.`,
  (w) => `Recent work at ${w} lb went clean at the top of the range — the card keeps you there.`,
  (w) => `You've been owning ${w} lb for the full range lately, so this doesn't drop under it.`,
];

// Pounds only: card loads are pounds, so a kilogram figure is never compared (and so
// never read as contradicting the card).
const LOAD_IN_TEXT = /(\d+(?:\.\d+)?)\s*(?:lb|lbs)\b/gi;

function textNamesOtherLoad(text: unknown, weight: number): boolean {
  const named = [...String(text ?? "").matchAll(LOAD_IN_TEXT)].map((m) => Number(m[1]));
  if (!named.length) return false;
  return !named.some((n) => Math.abs(n - Math.abs(weight)) < 0.01);
}

// A plan item's `brain_change_reason` explains the number the plan change wrote
// ("resetting to 75 lb"). Once today's card carries a different number — the
// progression's own step, an easing, a hold — that sentence describes a load nobody
// is being asked to lift, printed right beside the one they are. It goes, with the
// decision link it rode on (the card no longer shows that decision's number). The
// lift's current verdict is NOT promoted into its place: the card's rx line already
// says it, and one sentence twice is noise.
function reconcileLoadReason(item: any): boolean {
  if (item.mode === "timed") return false;
  const weight = finite(item.target_weight);
  if (weight == null || !textNamesOtherLoad(item.brain_change_reason, weight)) return false;
  detachDecisionReason(item, null);
  return true;
}

// Replace (or clear) a card's decision reason and drop every field that pointed it at
// the plan decision it came from, so Undo and provenance never describe a number
// composition itself put on the card.
function detachDecisionReason(item: any, reason: string | null): void {
  item.brain_change_reason = reason;
  item.brain_change_reason_provenance = null;
  item.brain_change_summary = null;
  item.brain_decision_id = null;
  item.brain_change_reversible = null;
}

function applyAuthorizedTarget(item: any, candidate: DailyDecisionEnvelope["candidates"][number] | undefined): boolean {
  const target = candidate?.authorized_target;
  if (!target) return false;
  let changed = false;
  const assign = (key: string, value: number | null) => {
    if (item[key] !== value) {
      item[key] = value;
      changed = true;
    }
  };
  // The progression target owns challenge (rep range, load, or duration), while
  // the accepted daily composition owns volume. Keeping those responsibilities
  // separate lets recovery-cycle fractions and legitimate one-day set changes
  // survive without giving the agent freedom to invent a heavier target.
  assign("rep_low", target.mode === "timed" ? null : target.rep_low);
  assign("rep_high", target.mode === "timed" ? null : target.rep_high);
  assign("target_weight", target.target_weight);
  assign("target_seconds", target.mode === "timed" ? target.target_seconds : null);
  if (item.mode !== target.mode) {
    item.mode = target.mode;
    changed = true;
  }
  return changed;
}

function applyRecoveryCycleTarget(item: any, envelope: DailyDecisionEnvelope): boolean {
  const cycle = envelope.recovery_cycle;
  if (!cycle || (cycle.effective_status !== "active" && cycle.effective_status !== "recheck")) return false;
  const adapted = adaptBasePlanDayForRecovery(
    { items: [item] },
    { working_set_fraction: cycle.working_set_fraction }
  ).items[0];
  if (!adapted) return false;
  Object.assign(item, adapted);
  return true;
}

// The load a HOLD keeps, as the progression engine already decided it: a held lift's
// authorized target, or — when the DAY holds a lift the engine would have stepped —
// its current target, never the step. undefined when there is no such read (an
// agent-authored movement with no candidate), and the logged anchor below answers.
// It is the prescription, not the log: a plan that stepped 35 → 40 off sets finished
// at RIR 4 is held at 40, not dragged back to the older 35.
function candidateHoldWeight(
  candidate: DailyDecisionEnvelope["candidates"][number] | undefined
): number | null | undefined {
  // A rotated-in substitute carries the REPLACED lift's targets; its own load is
  // answered by its own log below, never by a barbell number on a dumbbell card.
  if (!candidate || candidate.substitution_for) return undefined;
  const target =
    candidate.action === "hold" || candidate.action === "deload"
      ? (candidate.authorized_target ?? candidate.current_target)
      : candidate.current_target;
  // Timed work too: a loaded carry/hold holds the progression's own load, never an older log.
  if (!target) return undefined;
  return target.target_weight ?? null;
}

function holdAnchor(
  exercise: string,
  envelope: DailyDecisionEnvelope,
  candidate?: DailyDecisionEnvelope["candidates"][number]
) {
  const planDay = envelope.template.day_number == null ? null : (getPlanDay(envelope.template.day_number) as any);
  const planned = (Array.isArray(planDay?.items) ? planDay.items : []).find(
    (item: any) => String(item?.exercise ?? "").toLowerCase() === exercise.toLowerCase()
  );
  const mode = findExercise(exercise)?.mode === "timed" || planned?.mode === "timed" ? "timed" : "reps";
  const prescribed = candidateHoldWeight(candidate);
  if (mode === "timed") {
    return {
      mode,
      target_seconds: recentWorkingSeconds(exercise) ?? finite(planned?.target_seconds),
      target_weight:
        prescribed !== undefined ? prescribed : (recentWorkingWeight(exercise) ?? finite(planned?.target_weight)),
    };
  }
  return {
    mode,
    target_seconds: null,
    target_weight:
      prescribed !== undefined ? prescribed : (recentWorkingWeight(exercise) ?? finite(planned?.target_weight)),
  };
}

function clampHeldTarget(
  item: any,
  envelope: DailyDecisionEnvelope,
  candidate?: DailyDecisionEnvelope["candidates"][number]
): boolean {
  const anchor = holdAnchor(String(item.exercise ?? ""), envelope, candidate);
  let changed = false;
  if (anchor.mode === "timed") {
    // A held carry/hold never goes heavier than its own anchor (signed: less assist is harder).
    const load = finite(item.target_weight);
    if (load != null && (anchor.target_weight == null || load > anchor.target_weight)) {
      item.target_weight = anchor.target_weight;
      changed = true;
    }
    const requested = finite(item.target_seconds);
    if (anchor.target_seconds != null && requested != null && requested > anchor.target_seconds) {
      item.target_seconds = anchor.target_seconds;
      changed = true;
    }
    return changed;
  }

  const requested = finite(item.target_weight);
  const baseline = anchor.target_weight;
  if (baseline == null) {
    if (item.target_weight != null) {
      item.target_weight = null;
      changed = true;
    }
    return changed;
  }
  // Positive weight is external load, so larger is harder. Negative weight is
  // assistance, so closer to zero is harder. A hold may move easier in either
  // regime, but it may never cross the authoritative working/planned anchor.
  if (requested == null || requested > baseline) {
    item.target_weight = baseline;
    changed = true;
  }
  return changed;
}

// ---- the peak week's top tier ------------------------------------------------
// A peak/realization day is TWO-tier work: one heavy set worked up to, then the
// back-off block. `authorized_target` has only ever described the back-off block —
// correctly, since a consumer that knows nothing about peak weeks must land on a
// real session rather than on one near-maximal single with the rest missing — so
// the heavy set survived only as prose inside the candidate's note, and the
// composed session the athlete actually read was the back-off block alone.
//
// It is inserted HERE, from the envelope — except that a session-suggest item
// may already carry a nested `top_set` (one lift, two tiers). That nested
// object expands into the same two-card shape, and peak/reach insertion is
// skipped on that lift so a re-test is not doubled. Consecutive same-lift
// agent rows are NOT folded here (fold is suggest-only); a heavier load still
// cannot be forged: the expanded card's `target_weight` is clamped by
// safeAgentWeight and the same envelope guards the peak path uses.

const TOP_SET_NOTES: readonly [string, ...string[]] = [
  "Work up to this single, then drop to the block below.",
  "One heavy set first — build up to it, then take the back-off work.",
  "Open with this after your warm-up singles, then the block underneath.",
];

export const REACH_TOP_SET_NOTES: readonly [string, ...string[]] = [
  "If the warm-ups move well, take one heavier single-set reach here — stop with a rep in hand",
  "You've earned a heavier look at this one today — one set, leave a rep in the tank",
  "Recovery's backing you — take the top set if the bar moves fast",
  "If the bar moves fast, take one heavier set here and stop with a rep waiting",
];

export const REACH_AMRAP_NOTES: readonly [string, ...string[]] = [
  "Last set: as many clean reps as you have, one in reserve",
  "On the last set, keep going for clean reps and leave one in the tank",
  "Finish with as many clean reps as you have — stop with one in reserve",
  "Last set is the reach: clean reps, one left in the tank",
];

// True of the dose a recovery week replaces, so a card it eases drops them (recovery-voice.ts).
ownDosePhrases(EASED_TODAY_NOTES, HOLD_TARGET_NOTES, DAY_BUDGET_TRIM_NOTES, TOP_SET_NOTES, REACH_TOP_SET_NOTES, REACH_AMRAP_NOTES);

// A peak single is a near-maximal effort, and every day-level brake in this file
// exists because near-maximal is exactly what those days are not for. The
// candidate gate in daily-decision already withdraws the top set when the LIFT
// steps back; this is the same question asked of the DAY, which can be eased by a
// cap the lift never saw.
function dayAllowsTopSet(envelope: DailyDecisionEnvelope): boolean {
  if (envelope.caps.intensity !== "normal") return false;
  if (envelope.caps.volume === "minimal") return false;
  const cycle = envelope.recovery_cycle;
  if (cycle && (cycle.effective_status === "active" || cycle.effective_status === "recheck")) return false;
  if (envelope.request.train_anyway === true) return false;
  return true;
}

function reachChallengeOpen(envelope: DailyDecisionEnvelope): boolean {
  if (envelope.reach?.level !== "push") return false;
  if (envelope.precedence.includes("reach_trimmed_by_fueling")) return false;
  if (envelope.soft_preferences.some((entry) => entry.code === "reach_trimmed_by_fueling")) return false;
  if (envelope.soft_preferences.some((entry) => entry.code === "reach_no_room")) return false;
  return dayAllowsTopSet(envelope);
}

function itemMuscleGroup(item: any): string | null {
  const stored = findExercise(item?.exercise);
  const raw = stored?.muscle_group ?? item?.muscle_group;
  if (!raw) return null;
  const group = String(raw).toLowerCase();
  return canonicalGroup(group) ?? group;
}

// A reach is a heavier look at a lift the progression engine is MOVING. A held,
// deloading, re-grounding or rotating lift has been read as not ready for more, and a
// top set above it contradicts the card's own verdict ("hold — holding this weight
// counts as progress" under "you've earned a heavier look"). `carry` is a lift the
// engine has no verdict on; it may host. No candidate at all (an agent's custom day)
// leaves the question to the evidence gates below. The one hold that may host is a
// top-set-earned hold (reachHostCandidateAllows): its hold is about the sets, not the load.
const REACH_HOST_ACTIONS: ReadonlySet<string> = new Set(["overload", "carry"]);

// The heavier look is priced off RECENT work. A lift last done five weeks ago has no
// current working weight to reach from, whatever its old log says — the engine's own
// "current" window is four weeks, and a near-top single asks for tighter than that.
export const REACH_EXPOSURE_WINDOW_DAYS = 21;

// The reach belongs on a COMPOUND — a curl or a pushdown is never the day's heavier look.
const REACH_COMPOUND_PATTERNS: ReadonlySet<string> = new Set([
  "squat",
  "hinge",
  "lunge",
  "horizontal-push",
  "vertical-push",
  "horizontal-pull",
  "vertical-pull",
]);

// The most challenge top sets one card may carry, whatever an envelope asks for.
const MAX_REACH_HOSTS = 2;

// Reps the reach leaves in hand against the recent best estimate.
const REACH_RESERVE_REPS = 1;

function reachCandidateAllows(candidate: DailyDecisionEnvelope["candidates"][number] | undefined): boolean {
  if (!candidate) return true;
  if (!REACH_HOST_ACTIONS.has(candidate.action)) return false;
  return candidate.progression_evidence?.reground !== true;
}

// …with ONE hold that is not a "not ready": the progression's own hold whose latest top
// set already capped the range at the current load (`top_set_earned`, progression.ts), so
// only set completeness keeps the block's load. Intensity earns the load, the set count
// earns volume — the top set has answered, the sets have not. Such a lift may host the
// server's reach: the block keeps the held target (the plan never moves), and the one
// heavier set is priced off the log like any other. A day-level hold (saturation,
// recheck, underperformance — any reason code but the progression's own) never does, nor
// a braked or re-grounded one. The agent's nested single keeps the strict gate above.
function reachHostCandidateAllows(candidate: DailyDecisionEnvelope["candidates"][number] | undefined): boolean {
  if (reachCandidateAllows(candidate)) return true;
  const evidence = candidate?.progression_evidence;
  return (
    candidate?.action === "hold" &&
    candidate.reason_code === "progression_hold" &&
    !!evidence?.top_set_earned &&
    typeof evidence.top_set_earned === "object" &&
    evidence.reground !== true &&
    evidence.autoregulated !== true
  );
}

// The logged load a top-set-earned hold capped the range at. recentWorkingWeight reads each
// session's WORKING load (working-load.ts), which is the load this set was taken at, so the
// two agree on ordinary logs; this keeps the reach's anchor on the capped load wherever the
// windows differ (a lighter load read off another session) — one step above a lighter load
// is the held block itself, not a heavier look. Still the log, never the plan.
function topSetEarnedLoad(candidate: DailyDecisionEnvelope["candidates"][number] | undefined): number | null {
  if (!reachHostCandidateAllows(candidate) || reachCandidateAllows(candidate)) return null;
  const weight = Number(candidate?.progression_evidence?.top_set_earned?.weight);
  return Number.isFinite(weight) && weight > 0 ? weight : null;
}

// The groups a planned hard day of the legs tomorrow keeps off today's heavier look.
const LOWER_LIFT_GROUPS: ReadonlySet<string> = new Set(["quads", "hamstrings", "glutes", "calves"]);

function reachEvidence(exercise: string, dateISO: string): { best_e1rm: number | null } | null {
  const evidence = recentLiftEvidence(exercise, dateISO, REACH_EXPOSURE_WINDOW_DAYS);
  if (!evidence) return null;
  const age = daysBetweenISO(dateISO, evidence.last_date);
  if (age == null || age < 0 || age > REACH_EXPOSURE_WINDOW_DAYS) return null;
  return { best_e1rm: evidence.best_e1rm };
}

function reachHostLoad(
  exercise: string,
  candidate?: DailyDecisionEnvelope["candidates"][number]
): { kind: "loaded"; weight: number } | { kind: "unloaded" } | null {
  const working = recentWorkingWeight(exercise);
  const capped = topSetEarnedLoad(candidate);
  if (working != null && working > 0)
    return { kind: "loaded", weight: capped != null && capped > working ? capped : working };
  if (working != null && working < 0) return { kind: "unloaded" };
  if (hasUnloadedWorkingHistory(exercise)) return { kind: "unloaded" };
  return null;
}

function isReachHostItem(
  item: any,
  reducedExercises: Set<string>,
  saturatedGroups: Set<string>,
  excludedGroups: Set<string>,
  candidate: DailyDecisionEnvelope["candidates"][number] | undefined,
  dateISO: string
): boolean {
  if (!item) return false;
  if (item.kind === "cardio" || item.mode === "timed") return false;
  const exercise = String(item.exercise ?? "");
  if (!exercise) return false;
  if (reducedExercises.has(exercise.toLowerCase())) return false;
  const group = itemMuscleGroup(item);
  // Unknown area is not "safe" — skip rather than host a reach we cannot certify.
  if (!group) return false;
  // Mobility prep is a warm-up, never the day's challenge: the reach belongs on the
  // first eligible COMPOUND, and a day with none reads "no room" honestly.
  if (isMobility(group) || isPrepMovement(exercise)) return false;
  if (excludedGroups.has(group) || excludedGroups.has(String(group).toLowerCase())) return false;
  if (saturatedGroups.has(group) || saturatedGroups.has(String(group).toLowerCase())) return false;
  if (!REACH_COMPOUND_PATTERNS.has(String(classifyPattern(exercise, group) ?? ""))) return false;
  if (!reachHostCandidateAllows(candidate)) return false;
  if (!reachEvidence(exercise, dateISO)) return false;
  return reachHostLoad(exercise, candidate) != null;
}

function reconcileEnvelopeReach(envelope: DailyDecisionEnvelope, landed: boolean): void {
  if (envelope.reach?.level !== "push") return;
  if (landed) return;
  if (envelope.soft_preferences.some((entry) => entry.code === "reach_trimmed_by_fueling")) return;
  if (envelope.soft_preferences.some((entry) => entry.code === "reach_no_room")) return;
  const why = pickDayVariant(REACH_NO_ROOM_WHY, envelope.date, "daily_decision:reach_no_room");
  // Mutate nested fields in place. Assigning `envelope.reach =` / `envelope.precedence =`
  // would miss a shallow-copied caller, while push/splice land on the original.
  envelope.reach.level = "push";
  envelope.reach.why = why;
  if (!Array.isArray(envelope.reach.backed_by)) envelope.reach.backed_by = [];
  // Soft-only: composition already treats a precedence entry as a constraint
  // (`reach_trimmed_by_fueling`), so a no-room code must not join that list.
  envelope.soft_preferences.push({ code: "reach_no_room", detail: why });
  for (let i = envelope.precedence.length - 1; i >= 0; i--) {
    if (envelope.precedence[i] === "backed_day_reach") envelope.precedence.splice(i, 1);
  }
  let replaced = false;
  for (const line of envelope.rationale) {
    if (line.code === "backed_day_reach") {
      line.code = "reach_no_room";
      line.text = why;
      replaced = true;
    }
  }
  if (!replaced) envelope.rationale.push({ code: "reach_no_room", text: why });
}

// The WEEK'S DOSE on the persisted envelope, reconciled against the card the same way
// the reach is: the decision authorizes fills, composition decides which land (budget,
// clock, per-item cap, the plan snapshot, a card whose set count moved). The envelope
// then names only the fills the card carries — none landed, and `dose` goes, with its
// precedence entry, soft line and rationale line; some landed, and `fills` and the soft
// line name only those. Mutates in place for the same reason reconcileEnvelopeReach
// does (the caller persists this same object). `landed` holds normalizedExerciseKey
// values (applyWeeklyDose's `landed`).
export function reconcileEnvelopeDose(envelope: DailyDecisionEnvelope, landed: ReadonlySet<string>): void {
  const dose = envelope.dose;
  if (!dose) return;
  const fills = Array.isArray(dose.fills) ? dose.fills : [];
  const keys = new Set([...landed].map((key) => normalizedExerciseKey(String(key ?? ""))));
  const kept = fills.filter((fill) => keys.has(normalizedExerciseKey(String(fill?.exercise ?? ""))));
  if (kept.length === fills.length && kept.length > 0) return;
  if (kept.length) {
    fills.splice(0, fills.length, ...kept);
    for (const entry of envelope.soft_preferences) {
      if (entry.code === "weekly_dose_fill") entry.detail = weeklyDoseSoftLine(kept);
    }
    return;
  }
  delete envelope.dose;
  for (let i = envelope.precedence.length - 1; i >= 0; i--) {
    if (envelope.precedence[i] === "weekly_dose_fill") envelope.precedence.splice(i, 1);
  }
  for (let i = envelope.soft_preferences.length - 1; i >= 0; i--) {
    if (envelope.soft_preferences[i].code === "weekly_dose_fill") envelope.soft_preferences.splice(i, 1);
  }
  for (let i = envelope.rationale.length - 1; i >= 0; i--) {
    if (envelope.rationale[i].code === "weekly_dose_fill") envelope.rationale.splice(i, 1);
  }
}

// The heavy single as an item, shaped exactly like every other normalized reps
// item so no renderer needs to learn a second shape. Null when this back-off item
// cannot honestly carry one.
function topSetItemFor(backoff: any, candidate: any, dateISO: string): Record<string, unknown> | null {
  const top = candidate?.top_set;
  if (!top) return null;
  if (backoff?.kind === "cardio" || backoff?.mode === "timed") return null;
  const weight = finite(top.weight);
  const reps = finite(top.reps);
  if (weight == null || reps == null || reps <= 0) return null;
  // A "top set" at or under the block it leads into is a broken payload rather
  // than a protocol — and every clamp above may have moved the block down.
  const blockWeight = finite(backoff?.target_weight);
  if (blockWeight == null || weight <= blockWeight) return null;
  const note = pickDayVariant(TOP_SET_NOTES, dateISO, "daily-composition:top-set");
  return {
    position: 0, // renumbered with the rest once the insertion is done
    kind: "strength",
    exercise: backoff.exercise,
    sets: 1,
    rep_low: reps,
    rep_high: reps,
    target_weight: weight,
    target_seconds: null,
    warmup_sets: null,
    mode: "reps",
    note,
    target_distance_km: null,
    target_duration_min: null,
    target_zone: null,
    interval: null,
    superset_group: null,
    reach: { weight, reps, note },
  };
}

// The reach, priced off the log. The load is ONE ordinary earned step above the logged
// working weight (the engine's own step, so a reach is never a bigger jump than an
// overload), and the reps are what the recent best reserve-aware Epley estimate says
// that load holds with a rep left in hand, never more than the block's own floor. A
// flat ×1.075 at 3–5 turned 55 × 10 into 60 × 3–5 — under the lift's own estimate, so
// not a heavier look at all — while nothing stopped a step the log could not carry.
// Null when there is no estimate, when the step does not sit above the block, or when
// the estimate leaves no rep at that load.
function reachTopSetItemFor(backoff: any, working: number, dateISO: string): Record<string, unknown> | null {
  if (backoff?.kind === "cardio" || backoff?.mode === "timed") return null;
  if (working == null || working <= 0) return null;
  const exercise = String(backoff?.exercise ?? "");
  const e1rm = reachEvidence(exercise, dateISO)?.best_e1rm ?? null;
  if (e1rm == null || e1rm <= 0) return null;
  const weight = nextLoadStep(working, itemMuscleGroup(backoff));
  if (!(weight > working)) return null;
  // A "heavier look" that does not sit above the block the athlete will actually
  // work is not a reach — skip rather than print a same-or-lighter top set.
  const blockWeight = finite(backoff?.target_weight);
  if (blockWeight != null && weight <= blockWeight) return null;
  const repFloor = finite(backoff?.rep_low);
  const heldReps = Math.floor(30 * (e1rm / weight - 1) - REACH_RESERVE_REPS + 1e-9);
  const reps = repFloor != null && repFloor > 0 ? Math.min(repFloor, heldReps) : heldReps;
  if (!(reps >= 1)) return null;
  const note = pickDayVariant(REACH_TOP_SET_NOTES, dateISO, "daily-composition:reach-top-set");
  return {
    position: 0,
    kind: "strength",
    exercise: backoff.exercise,
    sets: 1,
    rep_low: reps,
    rep_high: reps,
    target_weight: weight,
    target_seconds: null,
    warmup_sets: null,
    mode: "reps",
    note,
    target_distance_km: null,
    target_duration_min: null,
    target_zone: null,
    interval: null,
    superset_group: null,
    reach: { weight, reps, note },
  };
}

// Expand an agent-authored nested top_set into the same two-card shape peak/reach
// already produce: a leading top-set card, then the back-off block, same name.
//
// It deliberately carries NO `reach` field. `reach` is the envelope's own promise
// that the day earned a heavier look, and it persists only for items the server
// derived: this card's load came through safeAgentWeight, which falls back to the
// lift's PLAN target when nothing is logged, and a prescription has never proved
// anything about what the athlete can move. Whether this single is the day's reach
// is decided at the insertion site, against the LOGGED working weight.
function agentTopSetItemFor(backoff: any, top: any, dateISO: string): Record<string, unknown> | null {
  if (!top || typeof top !== "object") return null;
  if (backoff?.kind === "cardio" || backoff?.mode === "timed") return null;
  const sets = Math.max(1, Number(top.sets) || 1);
  const reps = finite(top.reps);
  if (reps == null || reps <= 0) return null;
  const requested = finite(top.target_weight);
  const weight = requested == null ? null : safeAgentWeight(String(backoff.exercise ?? ""), requested);
  const seconds = finite(top.target_seconds);
  const blockWeight = finite(backoff?.target_weight);
  if (weight != null && blockWeight != null && weight <= blockWeight) return null;
  const note =
    typeof top.note === "string" && top.note.trim()
      ? top.note.trim()
      : pickDayVariant(TOP_SET_NOTES, dateISO, "daily-composition:top-set");
  return {
    position: 0,
    kind: "strength",
    exercise: backoff.exercise,
    sets,
    rep_low: reps,
    rep_high: reps,
    target_weight: weight,
    target_seconds: seconds,
    warmup_sets: null,
    mode: "reps",
    note,
    target_distance_km: null,
    target_duration_min: null,
    target_zone: null,
    interval: null,
    superset_group: null,
    load_basis:
      weight != null && weight < 0 ? "assisted" : weight != null && weight > 0 ? "loaded" : (backoff.load_basis ?? null),
    // Which block this single leads, so the card list can fold the two into one card.
    // Deliberately not `reach`: see above.
    top_set_of: backoff.exercise,
  };
}

// Is an agent-authored top set ALSO the day's reach? Only when it sits above the
// weight the athlete has actually moved on an eligible host. Anything else is a
// heavy single the agent composed — still one per session, still paid for out of
// the budget, but not evidence the envelope's promised reach reached a card.
function agentTopSetIsReach(
  top: Record<string, unknown>,
  hostLoad: { kind: "loaded"; weight: number } | { kind: "unloaded" } | null
): boolean {
  if (!hostLoad || hostLoad.kind !== "loaded") return false;
  const weight = finite(top.target_weight);
  return weight != null && weight > hostLoad.weight;
}

function applyReachAmrap(item: any, dateISO: string): boolean {
  const note = pickDayVariant(REACH_AMRAP_NOTES, dateISO, "daily-composition:reach-amrap");
  const next = adaptationNote(item.note, note);
  item.note = next;
  item.reach = { note, amrap: true };
  return true;
}

const HARD_CARDIO_LANGUAGE =
  /\b(?:all[- ]?out|anaerobic|fast|hard|hill repeats?|intervals?|race pace|sprints?|tempo|threshold|vo2(?:\s*max)?|z(?:one\s*)?[3-5])\b/i;

function easyCardioName(exercise: unknown): string {
  const text = String(exercise ?? "").toLowerCase();
  if (/\b(?:run|running|jog|jogging)\b/.test(text)) return "Easy run";
  if (/\b(?:ride|riding|bike|biking|cycle|cycling)\b/.test(text)) return "Easy ride";
  if (/\b(?:row|rowing|erg)\b/.test(text)) return "Easy row";
  if (/\b(?:swim|swimming)\b/.test(text)) return "Easy swim";
  if (/\b(?:hike|hiking)\b/.test(text)) return "Easy hike";
  if (/\b(?:walk|walking)\b/.test(text)) return "Easy walk";
  return "Easy cardio";
}

function safeEasySessionText(value: string | null, fallback: string): string {
  return value && !HARD_CARDIO_LANGUAGE.test(value) ? value : fallback;
}

// ---- the modality hold: a quiet day after a hard run is not another run ----
// The envelope decides WHETHER (daily-decision's `endurance_hold`, off yesterday's
// endurance and the same acute leg residual that gates strength items); this decides
// WHAT INSTEAD. Leg-driven endurance — run, ride, row, hike, stairs — becomes an easy
// walk, which is movement the residual does not care about. Swimming and anything
// already a walk are left alone, and the strength half of the day is untouched: it is
// gated by the muscle model, so what survives is exactly the upper-body-only session
// the ruling asks for.
const LEG_DRIVEN_CARDIO =
  /\b(?:run|running|jog|jogging|ride|riding|bike|biking|cycle|cycling|spin|row|rowing|erg|hike|hiking|stair|stairs|elliptical|treadmill)\b/i;

// The hold fires for two DIFFERENT reasons and the words have to match which one
// applied. `longest_run_yesterday` / `hard_endurance_yesterday` are endurance
// evidence — yesterday's RUN is the thing in the legs, and saying so is true. But
// `legs_saturated` alone is the muscle model talking: it can be saturated purely by
// a heavy squat day with no running anywhere in the week, and telling that athlete
// "yesterday's running is still in your legs" is a sentence outrunning its evidence.
// So the note is chosen from the envelope's OWN `endurance_hold.reasons` — never
// re-derived here — and the lifting-only set names leg work without claiming a run.
const RUN_HELD_NOTE_ENDURANCE: readonly string[] = [
  "Yesterday's running is still in your legs — keep today's movement off them",
  "Your legs are still carrying yesterday's run, so this stays a walk today",
  "Today's easy movement stays off the legs while yesterday's running settles",
  "Walking rather than running today — yesterday's endurance work is still there",
];

const RUN_HELD_NOTE_LEGS: readonly string[] = [
  "Your legs are still carrying yesterday's work — walking today instead of running",
  "Recent leg work is still settling, so today's movement stays a walk",
  "Keeping today off the legs while the last leg session clears",
  "Walking rather than running — your legs have had enough load lately",
];

// Which reasons make the running language TRUE. Anything else (today: legs_saturated)
// falls through to the leg-work wording.
const ENDURANCE_HOLD_RUN_REASONS: ReadonlySet<string> = new Set([
  "longest_run_yesterday",
  "hard_endurance_yesterday",
]);

// The lifting day reopened after its morning run (daily-decision's
// `endurance_done_today`): nothing is being held — the day's endurance is simply in.
const RUN_DONE_TODAY_NOTE: readonly string[] = [
  "Today's endurance is already in — an easy walk is plenty on top of the lifting",
  "You've already done today's cardio, so this stays an easy walk",
  "Today's cardio is already logged; keep any extra movement to an easy walk",
  "Cardio's covered for today — a walk is all this slot asks",
];

function runHeldNote(envelope: DailyDecisionEnvelope): string {
  const reasons = envelope.endurance_hold?.reasons ?? [];
  if (reasons.includes("endurance_done_today") && !reasons.some((r) => ENDURANCE_HOLD_RUN_REASONS.has(String(r)))) {
    return pickDayVariant(RUN_DONE_TODAY_NOTE, envelope.date, "daily_composition:run_held:done_today");
  }
  const enduranceCaused = reasons.some((r) => ENDURANCE_HOLD_RUN_REASONS.has(String(r)));
  return enduranceCaused
    ? pickDayVariant(RUN_HELD_NOTE_ENDURANCE, envelope.date, "daily_composition:run_held:endurance")
    : pickDayVariant(RUN_HELD_NOTE_LEGS, envelope.date, "daily_composition:run_held:legs");
}

// Returns whether the hold APPLIED (so the easy clamp downstream knows not to
// overwrite the note it just wrote) alongside whether anything changed.
function holdLegDrivenCardio(item: any, envelope: DailyDecisionEnvelope): { held: boolean; changed: boolean } {
  if (envelope.endurance_hold?.no_run !== true) return { held: false, changed: false };
  const label = String(item?.exercise ?? "");
  if (!LEG_DRIVEN_CARDIO.test(label)) return { held: false, changed: false };
  let changed = false;
  if (item.exercise !== "Easy walk") {
    item.exercise = "Easy walk";
    changed = true;
  }
  if (item.target_zone !== "easy") {
    item.target_zone = "easy";
    changed = true;
  }
  if (item.interval != null) {
    item.interval = null;
    changed = true;
  }
  // A distance target written for a run is meaningless once the movement changed.
  if (item.target_distance_km != null) {
    item.target_distance_km = null;
    changed = true;
  }
  const note = runHeldNote(envelope);
  if (item.note !== note) {
    item.note = note;
    changed = true;
  }
  return { held: true, changed };
}

// ---------- the week's long run, shaped to what the legs have earned ----------
// Runs BEFORE the easy clamp and only when the day is genuinely offering a run:
// an endurance hold has already turned this item into a walk with no distance on
// it, and a forced-easy day drops the distance target entirely, so a ramp applied
// there would be arithmetic over a number about to be deleted.
//
// The note it writes is preserved through the clamp for the same reason the hold's
// note is: the generic easy-clamp sentence is the weaker of the two, and it was
// built to fill a silence rather than to overwrite an explanation.
function rampedNote(ramp: LongRunRamp, authored: string, date: string): string {
  const sentence = longRunRampNote(ramp, date);
  // The athlete's own coaching detail ("negative split the back half") is the part of
  // this card nobody else could have written. The ramp explains the NUMBER; it was
  // never entitled to delete the instruction sitting beside it.
  return (authored ? `${authored} — ${sentence}` : sentence).slice(0, 500);
}

function applyLongRunRamp(
  item: any,
  envelope: DailyDecisionEnvelope
): { applied: boolean; changed: boolean; ramp?: LongRunRamp; authored?: string } {
  const distance = finite(item?.target_distance_km);
  if (distance == null || distance <= 0) return { applied: false, changed: false };
  // Distance history is RUN history. A 40 km ride is not a step on the same ladder,
  // and the identity read is the one place that question is already answered.
  if (cardioPlanIdentity(item).sport !== "run") return { applied: false, changed: false };
  // A quality session — intervals, or a hard zone — is never the long run, whatever
  // its distance: its structure IS the prescription. Same predicate detection uses.
  if (isQualityRunPrescription(item)) return { applied: false, changed: false };
  const ramp = longRunPrescription(envelope.date, distance);
  if (!ramp || !ramp.building) return { applied: false, changed: false };
  item.target_distance_km = ramp.prescribed_km;
  // A duration written for the template distance would now prescribe the same clock
  // for a shorter run, which is a pace instruction nobody gave. Scaled with the
  // distance so the effort stays the effort the plan asked for.
  const duration = finite(item.target_duration_min);
  if (duration != null && duration > 0) {
    item.target_duration_min = Math.round(duration * (ramp.prescribed_km / ramp.template_km));
  }
  const authored = String(item.note ?? "").trim();
  item.note = rampedNote(ramp, authored, envelope.date);
  return { applied: true, changed: true, ramp, authored };
}

/**
 * The clamp downstream may rescale the distance against the day's duration cap, and
 * `preserveNote` protects the ramp's WORDS without protecting its number — so a 9 km
 * card clamped to 40 minutes could end up reading "9 km today" above a 5.2 km
 * prescription. Re-say the same sentence (same variant, same date pick) about the
 * distance that actually landed. Only when the two genuinely disagree: half-kilometre
 * rounding is not a contradiction worth rewriting a note over.
 */
const RAMP_NOTE_DRIFT_KM = 0.25;

function resyncRampNote(item: any, ramp: LongRunRamp, authored: string, envelope: DailyDecisionEnvelope): boolean {
  const finalKm = finite(item?.target_distance_km);
  if (finalKm == null || finalKm <= 0) return false;
  if (Math.abs(finalKm - ramp.prescribed_km) <= RAMP_NOTE_DRIFT_KM) return false;
  const note = rampedNote({ ...ramp, prescribed_km: finalKm }, authored, envelope.date);
  if (item.note === note) return false;
  item.note = note;
  return true;
}

function clampCardioItem(
  item: any,
  envelope: DailyDecisionEnvelope,
  forceEasy: boolean,
  // The endurance hold already wrote the note that explains WHY this is a walk.
  // The generic easy-clamp note below is the weaker sentence of the two, and it was
  // silently replacing it on every quiet day (which is every day the hold can fire).
  preserveNote = false
): boolean {
  let changed = false;
  const durationCap = envelope.caps.duration_min;
  const requestedDuration = finite(item.target_duration_min);
  const requestedDistance = finite(item.target_distance_km);

  if (durationCap != null) {
    if (requestedDuration == null || requestedDuration > durationCap) {
      item.target_duration_min = durationCap;
      changed = true;
    }
    if (requestedDistance != null && requestedDuration != null && requestedDuration > durationCap) {
      const scaledDistance = Math.round(requestedDistance * (durationCap / requestedDuration) * 100) / 100;
      if (scaledDistance !== requestedDistance) {
        item.target_distance_km = scaledDistance;
        changed = true;
      }
    }
  }

  if (forceEasy) {
    const easyName = easyCardioName(item.exercise);
    if (item.exercise !== easyName) {
      item.exercise = easyName;
      changed = true;
    }
    if (item.target_zone !== "easy") {
      item.target_zone = "easy";
      changed = true;
    }
    if (item.interval != null) {
      item.interval = null;
      changed = true;
    }
    // A distance target can silently preserve the hard pace after duration is
    // shortened. The envelope has no pace anchor, so a restrictive day remains
    // time-based and conversational instead of inventing a "safe" distance.
    if (item.target_distance_km != null) {
      item.target_distance_km = null;
      changed = true;
    }
    const note = "Easy conversational effort; no intervals today";
    if (!preserveNote && item.note !== note) {
      item.note = note;
      changed = true;
    }
  }
  return changed;
}

function baselineNote(note: string | null): string {
  const base = "NEW — establishing a baseline; keep it light and log the actual load";
  const trimmed = (note ?? "").trim();
  if (!trimmed) return base;
  if (/baseline/i.test(trimmed)) return clipProse(trimmed, 500);
  return `${base}. ${trimmed}`.slice(0, 500);
}

// Verify + clamp an agent composition against the envelope. Returns a normalized
// session (identical in shape to a session suggestion) or null when nothing
// usable survives. Enforced here, never trusted from the agent:
//   - every item re-runs the agent-source normalization (load clamps, shape);
//   - items loading an EXCLUDED muscle group are dropped;
//   - at most ONE novel (not-yet-known) movement family is admitted, with no
//     falsely precise load and a baseline label;
//   - item count and duration are clamped to the envelope caps.
export function normalizeComposedSession(
  raw: unknown,
  envelope: DailyDecisionEnvelope,
  opts: ComposeSessionOptions = {}
): { session: ComposedSession | null; validation: CompositionValidation } {
  // The substitution law runs on the RAW payload, ahead of normalization, so a
  // stand-in movement passes through exactly the same per-item gates (equipment,
  // exclusions, load clamping, caps) as any other item on the card. Identity when
  // nothing applies, so an ordinary morning composes byte-for-byte as before.
  const substitutionApplies =
    opts.substituteSaturated === true && !(envelope.kind === "rest" && envelope.request?.train_anyway !== true);
  const substituted = substitutionApplies
    ? substituteSaturatedPlanItems(raw, envelope)
    : { raw, substitutions: [], unresolved: [], why: null, unresolved_note: null };
  // Fold is suggest-only. Two consecutive same-lift rows stay two rows here so
  // the per-item authorized-target clamp can hold every card to the envelope.
  const base = normalizeSessionSuggestionResult(substituted.raw);
  const rejected: CompositionValidation["rejected"] = [];
  const substitutionMeta = new Map<string, SaturatedSubstitution>(
    substituted.substitutions.map((entry) => [normalizedExerciseKey(entry.exercise), entry])
  );
  const substitutionExtras = substituted.substitutions.length
    ? { substitutions: substituted.substitutions, substitutions_unavailable: substituted.unresolved }
    : substituted.unresolved.length
      ? { substitutions: [], substitutions_unavailable: substituted.unresolved }
      : {};
  if (!base) {
    return {
      session: null,
      validation: {
        ok: false,
        reason: "unparseable",
        rejected,
        novel_introduced: 0,
        capped: false,
        reach_landed: false,
        ...substitutionExtras,
      },
    };
  }
  if (envelope.kind === "rest" && envelope.request.train_anyway !== true) {
    for (const item of base.items) {
      rejected.push({ exercise: String(item.exercise), reason: "rest_requires_train_anyway" });
    }
    return {
      session: null,
      validation: {
        ok: false,
        reason: "rest_requires_train_anyway",
        rejected,
        novel_introduced: 0,
        capped: false,
        reach_landed: false,
      },
    };
  }
  const excluded = new Set(envelope.muscles.excluded.map((g) => g.toLowerCase()));
  const reducedGroups = new Set(
    (Array.isArray(envelope.muscles.reduced) ? envelope.muscles.reduced : []).map(
      (g) => canonicalGroup(g) ?? String(g).toLowerCase()
    )
  );
  // Resolved on the way past, while the stored exercise (and so its group) is in
  // hand — the clamping pass below works on item names alone.
  const reducedExercises = new Set<string>();
  // Reduced groups whose LOAD holds (the stress budget's key-run eve): sets come down to
  // the reduced cap, the weight stays the prescription's — still no reach.
  const loadHeldGroups = new Set(
    (envelope.stress?.load_held === true && Array.isArray(envelope.stress.sole_reduced)
      ? envelope.stress.sole_reduced
      : []
    ).map(
      (g) => canonicalGroup(g) ?? String(g).toLowerCase()
    )
  );
  const loadHeldExercises = new Set<string>();
  // Reduced ONLY by the stress budget (`stress.sole_reduced`): a calendar trim on fresh
  // legs, so the card says the race build's reason, never "still carrying recent work".
  const stressSoleGroups = new Set(
    (Array.isArray(envelope.stress?.sole_reduced) ? envelope.stress.sole_reduced : []).map(
      (g) => canonicalGroup(g) ?? String(g).toLowerCase()
    )
  );
  const stressSoleExercises = new Set<string>();
  // Each loaded item's stored group, for the load grid an eased target rounds onto.
  const groupByExercise = new Map<string, string>();
  // …except the day's anchor lift the eve names (`hold_exercise`): the trim is
  // item-scoped, so while its group is reduced only by the eve, the anchor keeps its
  // sets, its load and its reach eligibility, whatever the other items in its group take.
  const stressHoldExercise =
    envelope.stress?.load_held === true && typeof envelope.stress.hold_exercise === "string"
      ? envelope.stress.hold_exercise.trim().toLowerCase()
      : null;
  // The STANDING eve is item-scoped (stress-budget.ts `trim_exercises`): inside a group
  // only it reduced, only the named accessories lose a set; every other item there (the
  // RDL beside the leg curl) is passed over like the anchor. null = group-level (in-build).
  const standingEveTrim = standingEveTrimKeys(envelope.stress);
  const saturatedGroups = new Set(
    (Array.isArray(envelope.muscles.saturated) ? envelope.muscles.saturated : []).map(
      (g) => canonicalGroup(g) ?? String(g).toLowerCase()
    )
  );
  const hasProtectiveExclusion = envelope.hard_constraints.some((entry) => entry.code === "injury_exclusion");
  const protectiveExclusions = Array.isArray(envelope.protective_exclusions)
    ? envelope.protective_exclusions
    : null;
  const candidates = new Map(envelope.candidates.map((candidate) => [candidate.exercise.toLowerCase(), candidate]));
  const day = dayEquipment(envelope);
  const climbsWithoutLoad = climbsByRung(day.capability);
  // How heavy the weights here go (load-ceiling.ts), for whatever ends up on the card.
  const limitFor = (exercise: unknown): LoadLimit | null =>
    day.capability.limits
      ? loadLimitFor(String(exercise ?? ""), day.capability, storedEquipmentOf(String(exercise ?? "")))
      : null;
  const ownPlan = opts.planSnapshot === true || opts.planSourced === true;
  // Slots a stand-in serves, by the planned lift and by the stand-in itself: the decision's
  // own first, and one found here for a lift the decision never saw (another plan day).
  const standIns = new Map(
    envelope.candidates
      .filter((candidate) => candidate.stand_in && candidate.substitution_for)
      .map((candidate) => [String(candidate.substitution_for).toLowerCase(), candidate])
  );
  const standInFor = new Map<string, string>(
    [...standIns].map(([planned, candidate]) => [candidate.exercise.toLowerCase(), String(candidate.substitution_for)])
  );
  const unserved = envelope.candidates
    .filter((candidate) => candidate.action === "exclude" && candidate.reason_code === "equipment_limited")
    .map((candidate) => candidate.exercise);
  // The athlete's stated run days anchor every run — weeklyRunPlan and
  // flexibleTrainingAgenda never spill a run onto a weekday nobody named, and plan days
  // carry no runs at all (migration 110). So a run a composed card carries on a weekday
  // the athlete did not name for running is dropped here, whoever authored it.
  let novelCount = 0;
  const kept: any[] = [];
  for (const item of base.items) {
    const isCardio = item.kind === "cardio";
    let exercise = isCardio
      ? cardioPlanIdentity(item).movement_label
      : String(item.exercise ?? "");
    if (isCardio) item.exercise = exercise;
    const candidate = candidates.get(exercise.toLowerCase());
    if (
      isCardio &&
      cardioPlanIdentity(item).sport === "run" &&
      isStatedRunDay(envelope.date) === false
    ) {
      rejected.push({ exercise, reason: "not_scheduled_run_day" });
      continue;
    }
    if (envelope.kind === "rest" && item.kind !== "cardio" && envelope.request.train_anyway !== true) {
      rejected.push({ exercise, reason: "rest_requires_train_anyway" });
      continue;
    }
    if (candidate?.action === "exclude") {
      rejected.push({ exercise, reason: "excluded_candidate" });
      continue;
    }
    if (
      isCardio &&
      envelope.reported_joint_pain &&
      cardioPainRelevance(exercise, [envelope.reported_joint_pain]) === true
    ) {
      rejected.push({ exercise, reason: "cardio_pain_relevant" });
      continue;
    }
    if (isCardio && hasProtectiveExclusion) {
      // Historical envelopes did not retain structured areas. Under a live hard
      // exclusion, absence of that evidence is uncertifiable rather than safe.
      if (protectiveExclusions == null) {
        rejected.push({ exercise, reason: "cardio_uncertified_under_exclusions" });
        continue;
      }
      const exactExcluded = protectiveExclusions.some((exclusion) =>
        exclusion.exercises.some(
          (excludedExercise) => excludedExercise.trim().toLowerCase() === exercise.trim().toLowerCase()
        )
      );
      const painRelevance = cardioPainRelevance(
        exercise,
        protectiveExclusions.flatMap((exclusion) => exclusion.areas)
      );
      if (exactExcluded || painRelevance !== false) {
        rejected.push({
          exercise,
          reason: exactExcluded ? "excluded_candidate" : "cardio_uncertified_under_exclusions",
        });
        continue;
      }
    }
    let stored = isCardio ? null : findExercise(exercise);
    // An agent's own idea of a riskier bodyweight rung waits for the person's yes (the ladder
    // asks); what the plan holds or they asked for today is theirs already.
    if (
      climbsWithoutLoad &&
      !isCardio &&
      !candidate &&
      !ownPlan &&
      !envelope.request?.same_day_request &&
      (!offeredFreely(exercise, { steady: steadyRungsOnly(envelope.date) }) ||
        refusedRungs(envelope.date).has(rungOf(exercise)?.name ?? ""))
    ) {
      rejected.push({ exercise, reason: "needs_their_yes" });
      continue;
    }
    if (!isCardio && !standInFor.has(exercise.toLowerCase())) {
      const bar = equipmentBar(exercise, day.capability, {
        equipment: stored?.equipment ?? null,
        target_weight: finite(item.target_weight),
        strict: day.strict,
      });
      if (bar) {
        const served = standIns.get(exercise.toLowerCase());
        const answer = served?.stand_in
          ? { kind: "stand_in" as const, stand_in: { exercise: served.exercise, ...served.stand_in } }
          : ownPlan
            ? fitOrSubstitute(exercise, day.capability, {
                equipment: stored?.equipment ?? null,
                muscle_group: stored?.muscle_group ?? null,
                target_weight: finite(item.target_weight),
                strict: day.strict,
                steady: steadyRungsOnly(envelope.date),
                taken: [...base.items.map((entry) => String(entry.exercise ?? "")), ...standInFor.keys()],
                allowed: (name, group) =>
                  !(group != null && excluded.has(group)) &&
                  !(protectiveExclusions ?? []).some(
                    (exclusion) =>
                      exclusion.exercises.some((entry) => entry.trim().toLowerCase() === name.toLowerCase()) ||
                      exclusion.areas.some((area) => painAreaLoadsExercise(area, { name, muscle_group: group }))
                  ),
              })
            : null;
        if (answer?.kind === "stand_in") {
          standInFor.set(answer.stand_in.exercise.toLowerCase(), exercise);
          exercise = answer.stand_in.exercise;
          applyStandIn(item, answer.stand_in);
          stored = findExercise(exercise);
        } else {
          // The athlete's own lift is named on the card; an agent's own idea is just not taken.
          if (answer?.kind === "none") unserved.push(exercise);
          rejected.push({ exercise, reason: bar === "missing" ? "equipment_incompatible" : "equipment_unverified" });
          continue;
        }
      }
    }
    const standsInFor = isCardio ? undefined : standInFor.get(exercise.toLowerCase());
    const storedGroup = stored?.muscle_group ?? (standsInFor ? classifyMuscleGroup(exercise) : null);
    const group = storedGroup ? String(storedGroup).toLowerCase() : null;
    if (group && excluded.has(group)) {
      rejected.push({ exercise, reason: "excluded_group" });
      continue;
    }
    const stressHeldAnchor =
      !!group &&
      loadHeldGroups.has(canonicalGroup(group) ?? group) &&
      ((stressHoldExercise != null && exercise.trim().toLowerCase() === stressHoldExercise) ||
        (standingEveTrim != null && !standingEveTrim.has(normalizedExerciseKey(exercise))));
    if (group) groupByExercise.set(exercise.toLowerCase(), group);
    if (group && !stressHeldAnchor && reducedGroups.has(canonicalGroup(group) ?? group)) {
      reducedExercises.add(exercise.toLowerCase());
      if (stressSoleGroups.has(canonicalGroup(group) ?? group)) stressSoleExercises.add(exercise.toLowerCase());
    }
    if (group && !stressHeldAnchor && loadHeldGroups.has(canonicalGroup(group) ?? group))
      loadHeldExercises.add(exercise.toLowerCase());
    // A stand-in is the server's own answer to missing equipment, its area already checked:
    // never the one new movement an agent may introduce.
    const novel = !isCardio && !stored && !standsInFor;
    if (novel) {
      // A novel movement is not in the canon, so it carries no muscle_group and the
      // excluded-group filter above cannot verify what area it loads. When the envelope
      // excludes ANY muscle group, refuse novel introductions entirely — the server
      // cannot certify an unknown movement avoids the excluded area — and keep the rest
      // of the composition (the agent is told to compose from the canon in this case).
      if (excluded.size) {
        rejected.push({ exercise, reason: "novel_blocked_by_exclusions" });
        continue;
      }
      if (novelCount >= 1) {
        rejected.push({ exercise, reason: "extra_novel_movement" });
        continue;
      }
      novelCount++;
      // No performance baseline exists — never prescribe a falsely precise load.
      item.target_weight = null;
      item.note = baselineNote(item.note == null ? null : String(item.note));
    }
    kept.push(item);
  }

  // One loaded movement per region (composition-pairing.ts) — the weekly plan already
  // refuses a second flat press at write time, but a composed session can still pile
  // two (agent output, or a saturated-group stand-in stealing the other day's bench).
  // Drop the extra here so Today's card cannot serve Dumbbell Bench then Barbell Bench.
  // On the athlete's own snapshotted day only the press-angle rule applies.
  const pressCollapsed = collapseRegionDuplicates(
    kept,
    new Set(
      envelope.candidates
        .map((candidate) => String(candidate.exercise ?? "").toLowerCase())
        .filter(Boolean)
    ),
    { pressOnly: opts.planSnapshot === true }
  );
  if (pressCollapsed.rejected.length) {
    rejected.push(...pressCollapsed.rejected);
    kept.length = 0;
    kept.push(...pressCollapsed.items);
  }

  if (!kept.length) {
    return {
      session: null,
      validation: {
        ok: false,
        reason: "all_items_excluded",
        rejected,
        novel_introduced: novelCount,
        capped: false,
        reach_landed: false,
        ...substitutionExtras,
      },
    };
  }
  const cap = volumeCap(envelope);
  const itemSetCap = perItemSetCap(envelope);
  let remainingSets = workingSetCap(envelope);
  // The athlete's own plan day never silently loses authored work (see
  // ComposeSessionOptions.planSourced): no item-count cut, and the set budget is fitted
  // after the per-item clamps below rather than spent in plan order.
  const planSourced = opts.planSnapshot === true || opts.planSourced === true;
  // …and the session they ASKED for today (daily-decision.ts `request.same_day_request`)
  // keeps its authored sets and timed targets on the lifts the request wrote — on ANY card
  // composed for that date, train-anyway or not, plan-sourced or an agent's (second review,
  // item 5): a lift the athlete explicitly asked for is never deferred, dropped by the item
  // cap or trimmed by the day's set budget. Only on the plan day the request wrote, and only
  // that day; an agent's other lifts are clamped as ever. Area safety (excluded, reduced,
  // substituted groups) and the day's intensity hold still apply.
  const sameDayRequest = envelope.request?.same_day_request ?? null;
  const requestedKeys = new Set<string>(
    sameDayRequest &&
      (envelope.template.day_number == null ||
        Number(sameDayRequest.day_number) === Number(envelope.template.day_number))
      ? sameDayRequest.exercises.map((name) => normalizedExerciseKey(String(name)))
      : []
  );
  const isRequestedItem = (item: any): boolean =>
    requestedKeys.size > 0 &&
    item?.kind !== "cardio" &&
    requestedKeys.has(normalizedExerciseKey(String(item?.exercise ?? "")));
  // The timed targets the request wrote, read off the plan day it wrote them on.
  const requestedSeconds = new Map<string, number>();
  if (sameDayRequest && requestedKeys.size) {
    const day = getPlanDay(Number(sameDayRequest.day_number)) as any;
    for (const it of Array.isArray(day?.items) ? day.items : []) {
      const key = normalizedExerciseKey(String(it?.exercise ?? ""));
      const seconds = finite(it?.target_seconds);
      if (requestedKeys.has(key) && it?.mode === "timed" && seconds != null && seconds > 0)
        requestedSeconds.set(key, seconds);
    }
  }
  // An agent's card is cut to the item cap — never through a lift asked for today: those
  // stay, and the rest fill what is left of the cap in the agent's order.
  const requestedCount = kept.filter(isRequestedItem).length;
  let othersLeft = Math.max(0, cap - requestedCount);
  const admitted = planSourced
    ? kept
    : kept.filter((item) => {
        if (isRequestedItem(item)) return true;
        if (othersLeft <= 0) return false;
        othersLeft -= 1;
        return true;
      });
  let changed = admitted.length < kept.length;
  const forceEasyCardio =
    envelope.request.train_anyway === true ||
    envelope.caps.intensity === "easy" ||
    envelope.caps.intensity === "deload";
  let hasEasyCardio = false;
  const capped: any[] = [];
  const eased: EasedLift[] = [];
  for (const item of admitted) {
    const next = { ...item };
    const candidate = candidates.get(String(next.exercise ?? "").toLowerCase());
    if (next.kind === "cardio") {
      if (applyRecoveryCycleTarget(next, envelope)) changed = true;
      // Before the easy clamp, not after: the clamp renames by MODALITY
      // (easyCardioName), so a run reaching it first is only ever an "Easy run".
      const hold = holdLegDrivenCardio(next, envelope);
      if (hold.changed) changed = true;
      // A held day still holds, and a forced-easy day still has no distance target:
      // the ramp only ever shapes a run that is actually being offered.
      const ramp =
        hold.held || forceEasyCardio
          ? ({ applied: false } as ReturnType<typeof applyLongRunRamp>)
          : applyLongRunRamp(next, envelope);
      if (ramp.applied) changed = true;
      if (clampCardioItem(next, envelope, forceEasyCardio, hold.held || ramp.applied)) changed = true;
      // The clamp may have rescaled the distance the note just named.
      if (ramp.applied && ramp.ramp && resyncRampNote(next, ramp.ramp, ramp.authored ?? "", envelope)) changed = true;
      Object.assign(next, trustedCandidateMetadata(candidate));
      if (forceEasyCardio) hasEasyCardio = true;
      capped.push(next);
      continue;
    }
    const requestedSets = Math.max(1, Number(next.sets) || 1);
    const requestedToday = isRequestedItem(next);
    if (
      !((opts.planSnapshot || requestedToday) && authorizedTargetRaises(next, candidate)) &&
      applyAuthorizedTarget(next, candidate)
    ) {
      changed = true;
    }
    const beforeEasing = finite(next.target_weight);
    const secondsBeforeEasing = finite(next.target_seconds);
    const recoveryEased = applyRecoveryCycleTarget(next, envelope);
    if (recoveryEased) changed = true;
    Object.assign(next, trustedCandidateMetadata(candidate));
    // After trustedCandidateMetadata, never before: a stand-in has no candidate of
    // its own (it was never on today's template), and the blanket metadata assign
    // would otherwise null the reason this card exists to carry.
    const substitution = substitutionMeta.get(normalizedExerciseKey(String(next.exercise ?? "")));
    if (substitution) {
      next.substitution_for = substitution.replaced;
      next.brain_change_reason = substitution.reason;
      changed = true;
    }
    const stoodInFor = substitution ? undefined : standInFor.get(String(next.exercise ?? "").toLowerCase());
    if (stoodInFor) {
      next.substitution_for = stoodInFor;
      next.brain_change_reason = pickDayVariant(
        STAND_IN_REASONS,
        envelope.date,
        `equipment_stand_in:${stoodInFor}`
      )(stoodInFor);
      changed = true;
    }
    const isReduced = reducedExercises.has(String(next.exercise ?? "").toLowerCase());
    const stressOnly = isReduced && stressSoleExercises.has(String(next.exercise ?? "").toLowerCase());
    const authorizedSets = Math.max(1, Number(next.sets) || requestedSets);
    // A load-held area (the key-run eve) loses sets only; its weight stays.
    const loadHeld = loadHeldExercises.has(String(next.exercise ?? "").toLowerCase());
    // The STANDING eve takes exactly one set off each accessory it named (never the
    // reduced cap's two-set clamp), and never off a lift the athlete asked for today.
    const standingEveItem = standingEveTrim != null && isReduced && stressOnly && loadHeld && !requestedToday;
    // A lift the athlete asked for today is not held to the day's per-item cap; a
    // reduced AREA still is — that is the body's answer, not the day's posture.
    const setCapForItem = standingEveItem
      ? Math.min(itemSetCap, standingEveSetCap(authorizedSets))
      : isReduced
        ? Math.min(itemSetCap, REDUCED_ITEM_SET_CAP)
        : requestedToday
          ? authorizedSets
          : itemSetCap;
    // Plan-sourced: the day budget is fitted after this loop (fitPlanDaySetBudget). A lift
    // asked for today is never trimmed by the running budget either (it still spends it).
    const boundedSets =
      planSourced || requestedToday
        ? Math.min(authorizedSets, setCapForItem)
        : Math.min(authorizedSets, setCapForItem, remainingSets);
    if (boundedSets < 1) {
      changed = true;
      continue;
    }
    if (boundedSets !== requestedSets || boundedSets !== authorizedSets) changed = true;
    // Recorded like every other trim (`day_set_budget`): what the standing eve took off.
    if (standingEveItem && boundedSets < authorizedSets)
      rejected.push({ exercise: String(next.exercise ?? ""), reason: envelope.stress?.code ?? "key_run_eve", sets_from: authorizedSets, sets_to: boundedSets });
    next.sets = boundedSets;
    if (!planSourced) remainingSets = Math.max(0, remainingSets - boundedSets);

    let intensityFactor = 1;
    if (envelope.caps.intensity === "easy") intensityFactor = 0.8;
    else if (envelope.caps.intensity === "deload") intensityFactor = 0.9;
    const dayEases = intensityFactor < 1 || (isReduced && !loadHeld);
    // An authoritative progression deload target is already reduced by the
    // progression engine. Apply the legacy 10% fallback only when no exact
    // target crossed the decision boundary; independent day-level safety caps
    // (easy/recovery) may still reduce the exact target further.
    if (candidate?.action === "deload" && !candidate.authorized_target) {
      intensityFactor = Math.min(intensityFactor, 0.9);
    }
    // A reduced area never gets a heavier target than the day already allows. A
    // load-held area (the key-run eve) loses sets only; its weight stays.
    if (isReduced && !loadHeld) intensityFactor = Math.min(intensityFactor, REDUCED_INTENSITY_FACTOR);
    const hold = candidate?.action === "hold" || envelope.caps.intensity === "hold";
    // A stand-in is exempt from the hold clamp ONLY when its load is proven —
    // `load_basis === "logged"`, the movement's own recent WORKING weight.
    // `clampHeldTarget` anchors on TODAY's template day, which by definition does
    // not contain this movement, so the clamp would otherwise read "no anchor"
    // and strip a load that is already the honest one. But a substitution whose
    // load fell back to the athlete's PLAN target (nobody has proven that number
    // on this movement) carries no such proof, so it goes through the normal hold
    // clamp like any other item — which, finding no anchor for a movement absent
    // from today's template, correctly clears it rather than shipping an unproven
    // number.
    const substitutionProven = substitution?.load_basis === "logged";
    if (hold && !substitutionProven && clampHeldTarget(next, envelope, candidate)) changed = true;
    // The hold keeps the load where it is; it never shortens a hold the athlete set for
    // today's session themselves (a 70 s plank is not clamped to last week's 68). A
    // progression deload still lowers it, and so does any easing below.
    if (requestedToday && next.mode === "timed" && candidate?.action !== "deload") {
      const authoredSeconds = requestedSeconds.get(normalizedExerciseKey(String(next.exercise ?? "")));
      const current = finite(next.target_seconds);
      if (authoredSeconds != null && (current == null || current < authoredSeconds))
        next.target_seconds = authoredSeconds;
    }
    // A lift whose own log has earned past a shallow hold (`earned_floor`, the logged
    // working weight) is never prescribed under it on a day that is not itself eased —
    // an eased day (easy, deload, a deep or same-day reduced area) keeps its easing.
    // The floor is a logged load, so it can only ever restore what the athlete already
    // moves; it never invents a heavier one.
    const earnedFloor = finite(candidate?.earned_floor);
    if (
      intensityFactor === 1 &&
      !opts.planSnapshot &&
      earnedFloor != null &&
      earnedFloor > 0 &&
      next.mode !== "timed" &&
      !substitution &&
      (finite(next.target_weight) == null || (finite(next.target_weight) as number) < earnedFloor)
    ) {
      next.target_weight = earnedFloor;
      // The card says why its number sits above the plan's: the plan-history reason
      // it carried ("resetting to 75") describes a number no longer on it.
      detachDecisionReason(
        next,
        pickDayVariant(
          EARNED_FLOOR_REASONS,
          envelope.date,
          `daily-composition:earned-floor:${normalizedExerciseKey(String(next.exercise ?? ""))}`
        )(earnedFloor)
      );
      changed = true;
    }
    const fullWeight = recoveryEased ? beforeEasing : finite(next.target_weight);
    const fullSeconds = recoveryEased ? secondsBeforeEasing : finite(next.target_seconds);
    if (intensityFactor < 1) {
      if (next.mode === "timed" && next.target_seconds != null) {
        const seconds = Math.max(1, Math.round(Number(next.target_seconds) * intensityFactor));
        if (seconds !== next.target_seconds) changed = true;
        next.target_seconds = seconds;
      } else if (next.target_weight != null) {
        const exerciseKey = String(next.exercise ?? "").toLowerCase();
        // Onto the lift's own load grid (load-grid.ts): a 185 squat eases to 165, never
        // 166.5. Assistance is never multiplied toward harder.
        const weight = easedLoad(
          next.target_weight,
          intensityFactor,
          next.exercise,
          groupByExercise.get(exerciseKey) ?? (next.muscle_group == null ? null : String(next.muscle_group))
        );
        if (weight !== next.target_weight) changed = true;
        next.target_weight = weight;
      }
      // Reduced-area and day-level easing say something the progression why does
      // not (this area is still carrying work; today's cap came down). Always add
      // on loaded work. Prep/mobility is not a lift — don't stamp a load story on it.
      // An area only the stress budget reduced is fresh — the race build eases it — so it
      // says that rule's reason instead; a load-held one (the key-run eve) eased here only
      // by the day's own cap takes the day's wording, its weight no longer "the same".
      if (!isPrepCompositionItem(next)) {
        const stressNotes = stressOnly && !loadHeld ? stressBudgetItemNotes(envelope.stress?.code) : null;
        next.note = adaptationNote(
          next.note,
          stressNotes
            ? compositionNoteFor(stressNotes, envelope.date, "stress", next.exercise)
            : isReduced && !stressOnly
              ? compositionNoteFor(REDUCED_AREA_NOTES, envelope.date, "reduced", next.exercise)
              : compositionNoteFor(EASED_TODAY_NOTES, envelope.date, "eased", next.exercise)
        );
      }
    } else if (loadHeld && stressOnly && boundedSets < authorizedSets && !isPrepCompositionItem(next)) {
      // The key-run eve's trim: fewer sets, the prescription's weight — said as such,
      // in place of the plain hold line the candidate's reduced-group hold would print.
      const eveNotes = stressBudgetItemNotes(envelope.stress?.code, standingEveItem ? "standing" : undefined);
      if (eveNotes)
        next.note = adaptationNote(next.note, compositionNoteFor(eveNotes, envelope.date, "stress", next.exercise));
    } else if (hold && !itemAlreadyHasProgressionHoldWhy(candidate) && !isPrepCompositionItem(next)) {
      next.note = adaptationNote(
        next.note,
        compositionNoteFor(HOLD_TARGET_NOTES, envelope.date, "hold", next.exercise)
      );
    }
    // After every step, floor and ease above: a weight that is here to pick up.
    const limit = limitFor(next.exercise);
    const asked = finite(next.target_weight);
    if (limit && asked != null && asked > 0) {
      const full = holdToLimit(limit, beforeEasing);
      const there =
        full != null && asked < full ? (easeWithin(limit, full, asked) ?? full) : holdToLimit(limit, asked);
      if (there !== asked) {
        next.target_weight = there;
        changed = true;
      }
      // Easier, with nothing lighter to pick up: the reps are what comes down.
      if (full != null && there === full && asked < full * 0.95)
        next.note = adaptationNote(next.note, compositionNoteFor(NO_LIGHTER_WEIGHT_EASE, envelope.date, "no_lighter", next.exercise));
    }
    if (reconcileLoadReason(next)) changed = true;
    const weight = finite(next.target_weight);
    const seconds = finite(next.target_seconds);
    // The lift's own step back is stamped too, with the load it stepped back from.
    const own = candidate?.action === "deload" && candidate.authorized_target ? candidate.current_target : null;
    if (!dayEases && !recoveryEased && own) {
      const from = finite(own.target_weight);
      const fromSeconds = finite(own.target_seconds);
      const lift = { exercise: String(next.exercise ?? ""), ...(finite(next.rep_low) != null ? { rep_low: Number(next.rep_low) } : {}) };
      const reps = finite(next.rep_high) ?? finite(next.rep_low);
      if (next.mode === "timed" && fromSeconds != null && seconds != null && seconds < fromSeconds)
        eased.push({ ...lift, seconds: fromSeconds, step_back: seconds });
      else if (from != null && from > 0 && weight != null && weight < from && reps != null)
        eased.push({ ...lift, weight: from, step_back: reps });
    } else if (dayEases || recoveryEased) {
      const lift = { exercise: String(next.exercise ?? ""), ...(finite(next.rep_low) != null ? { rep_low: Number(next.rep_low) } : {}) };
      if (next.mode === "timed" && fullSeconds != null && seconds != null && seconds < fullSeconds)
        eased.push({ ...lift, seconds: fullSeconds });
      else if (fullWeight != null && weight != null && weight < fullWeight) eased.push({ ...lift, weight: fullWeight });
    }
    capped.push(next);
  }
  // ---- the day's set budget on the athlete's own plan day ----
  // Spent in plan order, the budget used to starve the tail: a reduced day's twelve sets
  // went to the first few lifts and the last four were deleted without a word
  // (2026-11-12). Fitted here instead, across every item at once, to the set budget and
  // to an explicit time request: largest first down to two sets a compound and one an
  // accessory, then the lowest-priority accessories DEFERRED, then compounds to one —
  // never off a lift the athlete asked for today (fitPlanDaySetBudget). Every trim and
  // every deferral is recorded, each trim said on its card and the deferrals named in one
  // line on the card. The budget still binds what follows (top sets, the dose).
  let deferredLine: string | null = null;
  let deferredNames: string[] = [];
  if (planSourced) {
    const budget = workingSetCap(envelope);
    const requestMinutes = finite(envelope.request?.minutes);
    const fit = fitPlanDaySetBudget(
      capped,
      budget,
      isRequestedItem,
      requestMinutes != null && requestMinutes > 0 ? requestMinutes : null
    );
    if (fit.deferred.length) {
      const gone = new Set(fit.deferred);
      for (let index = capped.length - 1; index >= 0; index--) if (gone.has(capped[index])) capped.splice(index, 1);
      for (const item of fit.deferred)
        rejected.push({ exercise: String(item.exercise ?? ""), reason: "day_set_budget_deferred" });
      const names = fit.deferred.map((item) => String(item.exercise ?? "")).filter(Boolean);
      deferredNames = names;
      const listed =
        names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? "");
      deferredLine = pickDayVariant(DAY_BUDGET_DEFERRED_NOTES, envelope.date, "daily-composition:budget_deferred")(
        listed
      );
      changed = true;
    }
    for (const trim of fit.trims) {
      rejected.push({
        exercise: String(trim.item.exercise ?? ""),
        reason: "day_set_budget",
        sets_from: trim.from,
        sets_to: trim.to,
      });
      if (!isPrepCompositionItem(trim.item)) {
        trim.item.note = adaptationNote(
          trim.item.note,
          compositionNoteFor(DAY_BUDGET_TRIM_NOTES, envelope.date, "budget", trim.item.exercise)
        );
      }
    }
    if (fit.trims.length) changed = true;
    remainingSets = Math.max(0, budget - fit.total);
  }
  // ---- the peak week's heavy single, ahead of its own back-off block ----
  // Last, so it reads every clamp above rather than racing them: the block's
  // weight here is the one the athlete will actually be shown, and a single that
  // no longer sits above it is not a top set. The budget is honoured too — the
  // heavy set is one working set like any other, and it never displaces work by
  // pushing the day past its own cap. The guard is against the FINAL list, not a
  // per-insertion snapshot: `capped` is already at most `cap` items, so every top
  // set inserted grows the final count past it unless something is checked against
  // the running total, not `withTopSets.length` (which counts BOTH the top sets
  // already inserted AND the back-off items already copied over, so re-checking it
  // per item silently rearms the budget on every iteration and can seat several top
  // sets in one day). Once the final list would land at `cap`, no further top set is
  // inserted — dropped, never displacing back-off work to make room. By design, a
  // fully-budgeted day (`capped.length === cap`) renders NO top set at all: there is
  // no slack left in the budget for the extra single.
  const withTopSets: any[] = [];
  let insertedTopSet = false;
  let topSetsInserted = 0;
  const topSetsAllowed = dayAllowsTopSet(envelope) && !opts.planSnapshot;
  // A day that had to move work off a recovering group is not a day to reach on.
  // The stand-in itself sits on an allowed group and would otherwise qualify as a
  // host, but the reason it is on the card at all is that the body is still
  // catching up somewhere else. `reconcileEnvelopeReach` below then says so.
  // "Catching up" is a DEEP residual (owner ruling, 2026-09-23): a stabilizer the
  // morning run brushed past its bar moves its slot, and that alone no longer parks
  // the whole day's reach. An envelope without the `deep` list (historical rows) keeps
  // the old reading — every substitution parks it.
  const deepList = Array.isArray(envelope.muscles.deep) ? envelope.muscles.deep : null;
  const deepGroups = new Set((deepList ?? []).map((g) => canonicalGroup(g) ?? String(g).toLowerCase()));
  const substitutionParksReach = substituted.substitutions.some((entry) => {
    if (deepList == null) return true;
    const group = itemMuscleGroup({ exercise: entry.replaced });
    return group == null || deepGroups.has(group);
  });
  const reachOpen = reachChallengeOpen(envelope) && !substitutionParksReach && !opts.planSnapshot;
  // ONE challenge a session, unless the athlete's dated push stance licensed more
  // (`reach.hosts`, daily-decision.ts) — and then never two on the same movement
  // pattern: a second top set belongs on a different lift, not a heavier double of the
  // first. Every host still passes isReachHostItem's gates, and every top set still
  // spends the set and item budget below.
  const reachHosts = Math.max(1, Math.min(MAX_REACH_HOSTS, Math.trunc(Number(envelope.reach?.hosts) || 1)));
  let reachHostsUsed = 0;
  const reachPatterns = new Set<string>();
  const reachPattern = (item: any): string =>
    String(classifyPattern(String(item?.exercise ?? ""), itemMuscleGroup(item) ?? undefined) ?? "");
  const consumeReachHost = (item: any): void => {
    reachHostsUsed += 1;
    reachPatterns.add(reachPattern(item));
  };
  let reachLanded = false;
  for (const item of capped) {
    delete item.reach;
    const nestedTop = item.top_set;
    delete item.top_set;
    const isHost =
      reachHostsUsed < reachHosts &&
      !(envelope.planned_legs_tomorrow && LOWER_LIFT_GROUPS.has(String(itemMuscleGroup(item) ?? "").toLowerCase())) &&
      isReachHostItem(
        item,
        reducedExercises,
        saturatedGroups,
        excluded,
        candidates.get(String(item.exercise ?? "").toLowerCase()),
        envelope.date
      ) &&
      (reachHostsUsed === 0 || !reachPatterns.has(reachPattern(item)));
    const limit = limitFor(item.exercise);
    let hostLoad = isHost
      ? reachHostLoad(String(item.exercise ?? ""), candidates.get(String(item.exercise ?? "").toLowerCase()))
      : null;
    if (limit && hostLoad?.kind === "loaded") {
      // No heavier weight to look at: the reach is reps on the last set, as at bodyweight.
      const heavier = nextLoadStep(hostLoad.weight, itemMuscleGroup(item));
      if (holdToLimit(limit, heavier) !== heavier) hostLoad = { kind: "unloaded" };
    }
    // An agent's single is held to the same verdict as the server's reach: never above a
    // lift the engine is holding, deloading, re-grounding or rotating.
    const nestedAllowed = reachCandidateAllows(candidates.get(String(item.exercise ?? "").toLowerCase()));
    if (nestedTop && !nestedAllowed) changed = true;
    if (
      nestedTop &&
      nestedAllowed &&
      !insertedTopSet &&
      topSetsAllowed &&
      remainingSets >= 1 &&
      capped.length + topSetsInserted + 1 <= cap
    ) {
      const top = agentTopSetItemFor(item, nestedTop, envelope.date);
      if (top && holdToLimit(limit, finite(top.target_weight)) === finite(top.target_weight)) {
        withTopSets.push(top);
        remainingSets = Math.max(0, remainingSets - 1);
        insertedTopSet = true;
        topSetsInserted += 1;
        changed = true;
        // This lift just took a challenge top set, so it spends a host — without this
        // the day could render an agent single here AND a server-derived reach further
        // down the card list beyond what the envelope licensed.
        consumeReachHost(item);
        if (reachOpen && agentTopSetIsReach(top, hostLoad)) reachLanded = true;
        withTopSets.push(item);
        continue;
      }
    }
    if (topSetsAllowed && remainingSets >= 1 && capped.length + topSetsInserted + 1 <= cap) {
      const candidate = candidates.get(String(item.exercise ?? "").toLowerCase());
      let top = topSetItemFor(item, candidate, envelope.date);
      if (top && holdToLimit(limit, finite(top.target_weight)) !== finite(top.target_weight)) top = null;
      if (!top && reachOpen && isHost && hostLoad) {
        if (hostLoad.kind === "unloaded") {
          if (applyReachAmrap(item, envelope.date)) {
            changed = true;
            reachLanded = true;
            consumeReachHost(item);
          }
        } else {
          top = reachTopSetItemFor(item, hostLoad.weight, envelope.date);
        }
      }
      if (top) {
        withTopSets.push(top);
        remainingSets -= 1;
        insertedTopSet = true;
        topSetsInserted += 1;
        changed = true;
        if (top.reach) {
          reachLanded = true;
          consumeReachHost(item);
        }
      }
    } else if (reachOpen && isHost && hostLoad?.kind === "unloaded") {
      if (applyReachAmrap(item, envelope.date)) {
        changed = true;
        reachLanded = true;
        consumeReachHost(item);
      }
    }
    withTopSets.push(item);
  }
  // Positions are only rewritten when something was actually inserted, so an
  // ordinary day's items come out of here byte-for-byte as they always have.
  if (insertedTopSet) withTopSets.forEach((item, index) => (item.position = index));
  const withTopSetsOrCapped = insertedTopSet ? withTopSets : capped;
  // ---- the week's dose: one extra set toward a group the week would leave short ----
  // After the top set, so a reach always keeps its budget first; before ordering, so
  // the card is ordered once. Never on the athlete's own snapshotted day. Identity when
  // the envelope authorizes no fill (composition-dose.ts).
  const dosed = opts.planSnapshot
    ? { items: withTopSetsOrCapped, changed: false, estAddMin: 0, landed: [] as string[] }
    : applyWeeklyDose(withTopSetsOrCapped, {
        envelope,
        date: envelope.date,
        budget: {
          remainingSets,
          itemSetCap,
          cap,
          minutesCap: envelope.caps.duration_min,
          estMinutes: base.est_minutes,
        },
        reducedExercises,
        saturatedGroups,
        excludedGroups: excluded,
        candidates,
      });
  if (dosed.changed) changed = true;
  const assembled = dosed.items;
  // Session order is a coaching fact: prep → compounds → accessories → core →
  // cardio. Agentic restructures already persist this; today's composition must
  // too, so the athlete is not asked to tap "Order for effect" before they train.
  let finalItems = orderPlanItemsForEffect(assembled);
  if (planItemsOutOfOrder(assembled)) {
    finalItems.forEach((item, index) => (item.position = index));
    changed = true;
  }
  // Antagonist pairs seated as supersets, inside each effect tier (composition-pairing.ts).
  // Identity when nothing pairs; positions are only rewritten when it changed the card.
  const paired = pairForSession(finalItems, {
    envelope,
    date: envelope.date,
    planSnapshot: opts.planSnapshot === true,
  });
  // A pairing reseats items (positions renumbered) but caps nothing: it never sets
  // `changed`, which the validation reports as `capped`.
  if (paired.changed) {
    finalItems = paired.items;
    finalItems.forEach((item, index) => (item.position = index));
  }
  // A peak single on a reach-open day is still a top set on a card, and it says so
  // itself: every server-derived top set carries `reach`, and the loop above reads
  // that field. Nothing here may blanket-claim a landing for the one card shape
  // that does NOT carry it — an agent-authored single whose load can come from a
  // plan target. That one is judged against the logged working weight at insertion.
  reconcileEnvelopeReach(envelope, reachLanded);
  // …and the dose the same way: after pairing, which still seats today's gap groups off
  // `dose.gaps`, the envelope keeps only the fills this card carries.
  reconcileEnvelopeDose(envelope, new Set(dosed.landed));
  // The plateau ladder's effort lever (composition-set-quality.ts): one short note on at
  // most one item, never a load or a set change — so it never marks the card `capped`.
  const setQuality = setQualityNoteFor(finalItems, { envelope, lifts: opts.setQuality, reducedExercises });
  if (setQuality) setQuality.item.note = adaptationNote(setQuality.item.note, setQuality.text);
  // What the superset rules took apart: at the payload boundary (an author's grouping)
  // and on the final card (a grouping today's clamps reshaped), in that order.
  const unpaired = [...(base.unpaired ?? []), ...(paired.unpaired ?? [])];

  // The card's clock is the work actually on it (second review, item 12): every card, at
  // the composition's per-set figure plus any cardio's stated minutes (cardWorkMinutes) —
  // never the duration cap echoed back (a reduced card of six to twelve sets used to say
  // 60). The dose's added sets are already on the card. A card with nothing to count (an
  // easy-movement card with no stated minutes) keeps its own estimate.
  const work = Math.round(cardWorkMinutes(finalItems));
  let est = work > 0 ? work : base.est_minutes;
  if (work <= 0 && dosed.estAddMin > 0 && est != null) est += dosed.estAddMin;
  // …bounded by the day's own duration cap.
  if (envelope.caps.duration_min != null && (est == null || est > envelope.caps.duration_min)) {
    est = envelope.caps.duration_min;
    changed = true;
  }
  // The clamp bounds what composition may ADD; it is not the length of the athlete's own
  // day. When every authored lift stays on and their work runs longer than the clock,
  // the card says the work's own length rather than a number it cannot keep.
  if (planSourced && est != null && work > est) est = work;
  // A plan day's card speaks the day's NAME and a focus that names only lifts it carries
  // (plan-day-focus.ts): the stored focus is free text no swap or rotation re-syncs.
  const composedName = planSourced && base.name ? planDayDisplayName(base.name) || base.name : base.name;
  const composedFocus = planSourced
    ? focusWithoutAbsentMovements(
        base.focus,
        finalItems.map((item) => String(item?.exercise ?? "")).filter(Boolean)
      )
    : base.focus;
  const fallbackWhy = envelope.rationale[0]?.text ?? "Keep today's work light and conversational.";
  // The session's own sentence names the cause once a slot actually moved. The
  // plan-pick phrasing ("Switched by you, not the usual order.") is still true of
  // WHICH day this is, but it is no longer the interesting thing about the card —
  // and it would leave the athlete to work out for themselves why their leg day
  // came back with chest work on it. A day where nothing moved keeps its own why.
  let composedWhy = substituted.why ?? base.why;
  if (substituted.unresolved_note) {
    composedWhy = composedWhy
      ? `${String(composedWhy).replace(/\s+$/, "")} ${substituted.unresolved_note}`
      : substituted.unresolved_note;
  }
  // …and so is what they have nothing here to do it with.
  if (unserved.length) {
    const names = [...new Set(unserved)];
    const listed = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
    const line = pickDayVariant(NO_STAND_IN_NOTES, envelope.date, "daily-composition:no_stand_in")(listed);
    composedWhy = composedWhy ? `${String(composedWhy).replace(/\s+$/, "")} ${line}` : line;
  }
  // What the day's budget deferred is said on the card, never dropped in silence.
  if (deferredLine) {
    composedWhy = composedWhy ? `${String(composedWhy).replace(/\s+$/, "")} ${deferredLine}` : deferredLine;
  }
  return {
    session: {
      name: hasEasyCardio ? safeEasySessionText(composedName, "Easy session") : composedName,
      focus: hasEasyCardio ? safeEasySessionText(composedFocus, "Easy movement") : composedFocus,
      why: hasEasyCardio ? safeEasySessionText(composedWhy, fallbackWhy) : composedWhy,
      est_minutes: est,
      items: finalItems,
      ...(deferredNames.length ? { deferred: deferredNames } : {}),
      ...(eased.length ? { eased } : {}),
    },
    validation: {
      ok: true,
      reason: null,
      rejected,
      novel_introduced: novelCount,
      capped: changed,
      reach_landed: reachLanded,
      ...substitutionExtras,
      ...(unpaired.length ? { unpaired } : {}),
    },
  };
}

// Turn a slot into its equipment stand-in: the stand-in's own range (never the replaced
// lift's), its own logged load when it has one, no pairing. A bodyweight rung has no load.
function applyStandIn(item: any, standIn: StandIn): void {
  const timed = standIn.mode === "timed";
  item.exercise = standIn.exercise;
  item.mode = standIn.mode;
  item.superset_group = null;
  item.note = null;
  item.target_weight = standIn.rep_low == null && !timed ? recentWorkingWeight(standIn.exercise) : null;
  item.target_seconds = timed ? (recentWorkingSeconds(standIn.exercise) ?? standIn.target_seconds) : null;
  if (timed) {
    item.rep_low = null;
    item.rep_high = null;
  } else if (standIn.rep_low != null && standIn.rep_high != null) {
    item.rep_low = standIn.rep_low;
    item.rep_high = standIn.rep_high;
  }
}

function planItemToRaw(it: any): Record<string, unknown> {
  if (it?.kind === "cardio") {
    const identity = cardioPlanIdentity(it);
    return {
      kind: "cardio",
      exercise: identity.movement_label,
      target_distance_km: it.target_distance_km ?? null,
      target_duration_min: it.target_duration_min ?? null,
      target_zone: it.target_zone ?? null,
      interval: it.interval ?? it.interval_json ?? null,
      note: it.note ?? null,
      brain_decision_id: it.brain_decision_id ?? null,
      brain_change_summary: it.brain_change_summary ?? null,
      brain_change_reason: it.brain_change_reason ?? null,
      brain_change_reason_provenance: it.brain_change_reason_provenance ?? null,
      brain_change_reversible: it.brain_change_reversible ?? null,
    };
  }
  return {
    exercise: it.exercise,
    sets: it.sets ?? 3,
    rep_low: it.rep_low ?? null,
    rep_high: it.rep_high ?? null,
    target_weight: it.target_weight ?? null,
    target_seconds: it.mode === "timed" ? (it.target_seconds ?? null) : null,
    mode: it.mode ?? "reps",
    warmup_sets: it.warmup_sets ?? null,
    note: it.note ?? null,
    // A pairing the athlete (or an applied plan) saved on the day rides onto the card;
    // pairForSession leaves an existing group alone and clears one left alone. A group
    // the card cannot hold (outside 1..50) is no grouping: clamped later, two such groups
    // would merge into one, and a 0 would collide with the first new pair.
    superset_group: validSupersetGroup(it.superset_group),
    brain_decision_id: it.brain_decision_id ?? null,
    brain_change_summary: it.brain_change_summary ?? null,
    brain_change_reason: it.brain_change_reason ?? null,
    brain_change_reason_provenance: it.brain_change_reason_provenance ?? null,
    brain_change_reversible: it.brain_change_reversible ?? null,
  };
}

// The deterministic session used when the agent is absent, times out, or returns
// nothing usable (docs §5: agent absence never blocks a usable session). Built
// from the envelope's own template day (exclusions applied) so it always honors
// the same safety bounds. Falls back to a short easy-movement session when there
// is no plan day (custom/rest intent). Returned as a RAW payload so it flows back
// through `normalizeComposedSession` and shares the agent path's exact shape.
export function deterministicSessionRawFromEnvelope(envelope: DailyDecisionEnvelope): Record<string, unknown> {
  const excluded = new Set(envelope.muscles.excluded.map((g) => g.toLowerCase()));
  const items: Array<Record<string, unknown>> = [];
  // The plan day's own name titles its card — never the free-text focus, which no swap,
  // rotation or removal re-syncs and so can name lifts the day no longer carries.
  let planDayName: string | null = null;
  if (envelope.template.day_number != null && envelope.kind !== "rest") {
    const baseDay = getPlanDay(envelope.template.day_number) as any;
    planDayName = baseDay?.name ? planDayDisplayName(baseDay.name) || null : null;
    // Recovery adaptation is centralized in normalizeComposedSession after the
    // progression target is applied, so it has the final safety precedence for
    // both deterministic and agent-authored compositions.
    const day = baseDay;
    const candidates = new Map(envelope.candidates.map((candidate) => [candidate.exercise.toLowerCase(), candidate]));
    const substitutions = new Map(
      envelope.candidates
        .filter((candidate) => candidate.substitution_for)
        .map((candidate) => [String(candidate.substitution_for).toLowerCase(), candidate])
    );
    for (const it of Array.isArray(day?.items) ? day.items : []) {
      const group = String(it?.muscle_group ?? "").toLowerCase();
      if (group && excluded.has(group)) continue;
      const itemExercise =
        it?.kind === "cardio" ? cardioPlanIdentity(it).movement_label : String(it?.exercise ?? "");
      const direct = candidates.get(itemExercise.toLowerCase());
      if (direct?.action === "exclude") continue;
      const substitution = substitutions.get(String(it?.exercise ?? "").toLowerCase());
      if (substitution) {
        const stored = findExercise(substitution.exercise);
        const raw = planItemToRaw({
          ...it,
          exercise: substitution.exercise,
          mode: stored?.mode ?? it?.mode,
        });
        // A stand-in is not the movement its slot was paired for.
        raw.superset_group = null;
        if (substitution.stand_in) applyStandIn(raw, { exercise: substitution.exercise, ...substitution.stand_in });
        // A substitution never inherits the replaced movement's target. Reuse a
        // real working anchor only when this exact exercise has one; otherwise
        // establish the baseline without fabricated load/seconds.
        if (substitution.stand_in) {
          // applyStandIn wrote its range and, for a lift trained before, its own load.
        } else if (stored?.mode === "timed") {
          raw.target_weight = recentWorkingWeight(substitution.exercise);
          raw.target_seconds = recentWorkingSeconds(substitution.exercise);
        } else {
          raw.target_weight = recentWorkingWeight(substitution.exercise);
          raw.target_seconds = null;
        }
        if (!substitution.stand_in && raw.target_weight == null && raw.target_seconds == null) {
          raw.note = baselineNote(substitution.note);
        }
        items.push(raw);
      } else {
        const raw = planItemToRaw(it);
        applyAuthorizedTarget(raw, direct);
        Object.assign(raw, trustedCandidateMetadata(direct));
        items.push(raw);
      }
    }
  }
  if (!items.length && !(envelope.kind === "rest" && envelope.request.train_anyway !== true)) {
    // Custom intent, or every template item was excluded: a calm, safe, low-load
    // default that always survives normalization. A true rest decision stays
    // itemless; only the explicit train-anyway decision may produce a workout.
    items.push({
      kind: "cardio",
      exercise: "Easy movement",
      target_duration_min: Math.min(envelope.caps.duration_min ?? 25, 25),
      target_zone: "easy",
      note: "Deterministic fallback — keep it light",
    });
  }
  const why = envelope.rationale[0]?.text ?? "Today's deterministic session.";
  const name =
    envelope.kind === "rest"
      ? "Easy recovery"
      : items.length && planDayName
        ? planDayName
        : envelope.template.focus
          ? String(envelope.template.focus)
          : "Today's session";
  return {
    name,
    focus: envelope.kind === "rest" ? "Recovery" : envelope.template.focus,
    why,
    est_minutes: envelope.caps.duration_min,
    items,
  };
}

export function deterministicComposedSession(
  envelope: DailyDecisionEnvelope,
  opts: Pick<ComposeSessionOptions, "planSnapshot" | "setQuality"> = {}
): ComposedSession {
  // ---- a stated run day carries no lifting card ----
  // The run is the day's work and it lives on the Endurance plan (weeklyRunPlan /
  // the agenda), never on a strength card. With no plan day to compose from, the
  // honest card is an empty one that names the run day — not the generic 25-minute
  // "Easy movement" filler. A rest read still reads as rest, below; train-anyway takes
  // the strength day the week was about to give them (the envelope already swapped it
  // in, so template.day_type is gone by then).
  if (envelope.template.day_type === "run" && envelope.kind !== "rest" && envelope.request.train_anyway !== true) {
    const race = envelope.template.race_day === true;
    return {
      name: race ? "Race day" : "Run day",
      focus: race ? "Race" : "Endurance",
      why: race
        ? pickDayVariant(RACE_DAY_CARD_NOTE, envelope.date, "daily_composition:race_day")
        : pickDayVariant(RUN_DAY_CARD_NOTE, envelope.date, "daily_composition:run_day"),
      est_minutes: null,
      items: [],
    };
  }
  if (envelope.kind === "rest" && envelope.request.train_anyway !== true) {
    const crossName = envelope.template.day_type === "rest" ? dayOffName(envelope.date) : null;
    return {
      name: crossName ?? "Rest day",
      focus: "Recovery",
      // A rest day the WEEK programmed explains itself differently from one a signal
      // earned: the first is structure the athlete built, and the card should sound
      // like their own plan rather than like a brake. The rationale still leads on
      // every other rest morning.
      why:
        crossName
          ? pickDayVariant(plannedDayName(envelope.date) ? PLANNED_DAY_WHY : TEMPLATE_CROSS_DAY_WHY, envelope.date, "daily_composition:template_cross")(crossDayNoun(crossName))
          : envelope.template.day_type === "rest"
          ? pickDayVariant(TEMPLATE_REST_DAY_NOTE, envelope.date, "daily_composition:template_rest")
          : (envelope.rationale[0]?.text ?? "Today is for recovery."),
      est_minutes: null,
      items: [],
    };
  }
  const raw = deterministicSessionRawFromEnvelope(envelope);
  // Plan-sourced by construction — every item above came off the athlete's own
  // weekly template — so the saturated-group substitution law applies.
  const { session } = normalizeComposedSession(raw, envelope, {
    substituteSaturated: true,
    planSnapshot: opts.planSnapshot === true,
    planSourced: true,
    ...(opts.setQuality ? { setQuality: opts.setQuality } : {}),
  });
  // The raw payload is built from safe template/plan items, so it always
  // normalizes; this null-guard is defensive only.
  return (
    session ?? {
      name: "Easy movement",
      focus: envelope.template.focus,
      why: "Deterministic fallback session.",
      est_minutes: envelope.caps.duration_min ?? 25,
      items: [],
    }
  );
}

// The calendar rest day's own card — a weekday the athlete neither lifts nor runs.
// Never a brake and never a gate — the athlete built this day into their week, so it
// offers what a rest day is actually for. Its own set, several phrasings, because it
// lands on the same weekday every week and one literal would print verbatim for as long
// as the week stands.
export const TEMPLATE_REST_DAY_NOTE: readonly string[] = [
  "Your week has a rest day here. An easy walk or a few minutes of mobility is plenty, and doing nothing counts too.",
  "This is the rest day in your week. Move gently if you feel like it — a walk, some stretching — or leave it alone.",
  "The week keeps today clear. Easy mobility or a walk fits it well; nothing at all fits it just as well.",
  "Today is yours. Your week puts a rest day here, so a gentle walk is the whole ask, and even that is optional.",
  "Rest is what the week holds for today. Some easy movement is welcome; a real day off is too.",
];

// The stated run day's card: no lifting on it, and the run itself is on the Endurance
// plan. Several phrasings for the same weekly-repeat reason as the rest card above.
export const RUN_DAY_CARD_NOTE: readonly string[] = [
  "No lifting today — it's one of your run days. The run is on your Endurance plan.",
  "Today belongs to the run; your Endurance plan has it. The lifting picks up on your next lift day.",
  "A run day in your week, so there's nothing to lift. Find today's run on the Endurance plan.",
  "Your week puts a run here and no lift. The run's distance and effort are on the Endurance plan.",
];
// Race day (envelope.template.race_day): the race is the day's work, never a lifting card.
export const RACE_DAY_CARD_NOTE: readonly string[] = [
  "No lifting today — it's race day. The race is the whole job.",
  "Race day, so there's nothing to lift. Everything today goes into the race.",
  "Today belongs to the race; the lifting picks back up once you've recovered.",
];
