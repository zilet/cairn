// ============================================================================
// age-work-today.ts — the balance and bone block (age-work.ts) for one person on one day.
//
// It sits BESIDE a card that is already composed and is never written into one: no item, no
// set, no session row. So no budget, volume, dose, readiness, harm or progression read can
// meet it, and no planned lift can lose its place to it.
//
// WHO GETS IT. A week the coach lays down carries it by itself. A plan that already stood
// gets one question on the Brief, once (domain/today/brief-asks.ts), and it follows a yes.
// A no, there or on the block, ends it for good. Someone who does not lift gets the balance
// and bone part on the Brief, without the lift. One app_state row remembers the answer.
// Under 65 with nothing stated, every read here is null and nothing is ever written.
// ============================================================================
import { type AgeWorkBlock, ageWork } from "./age-work.js";
import { getAppState, setAppState } from "./app-state.js";
import { rungOf } from "./bodyweight-ladder.js";
import { canonicalGroup, classifyMuscleGroup } from "./exercise-canon.js";
import { listContextEvents } from "./health.js";
import { ownStatements } from "./own-words.js";
import { getPlan } from "./plan.js";
import { getProfile } from "./profile.js";
import { requestMemo } from "./request-memo.js";
import { addDaysISO, localDateISO } from "./shared.js";
import { doesNotLift } from "./training-intent.js";
import { listTrainingSymptoms } from "./training-symptoms.js";

/** The claims this work rests on (src/coachingEvidence.ts). */
export const AGE_WORK_EVIDENCE_IDS = [
  "falls-exercise",
  "falls-balance-before-impact",
  "bone-strength-and-impact",
  "bone-vertebral-fracture-impact",
] as const;
/** An unanswered question stops showing after this many days, and is not asked again. */
export const AGE_WORK_ASK_DAYS = 14;
const KEY = "age_work";

export type BalanceWork = Pick<AgeWorkBlock, "title" | "note" | "items"> & { optional: true };

interface AgeWorkState {
  offered_on?: string;
  answer?: "yes" | "no";
  /** A week the coach laid down while this was theirs. */
  week_on?: string;
}

function state(): AgeWorkState {
  try {
    const parsed = JSON.parse(getAppState(KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
const save = (next: AgeWorkState): void => setAppState(KEY, JSON.stringify(next));

/** Areas that hurt on this date: open symptoms, and injuries still open. */
function activePainAreas(date: string): string[] {
  const symptoms = listTrainingSymptoms({ on: date, seed_legacy: false })
    .filter((s) => s.status === "active" && s.scope !== "systemic")
    .map((s) => String(s.area_text ?? ""));
  const injuries = (listContextEvents({ activeOnly: true, on: date }) as any[])
    .filter((e) => e?.kind === "injury")
    .map((e) => `${e.title ?? ""} ${e.detail ?? ""}`);
  return [...symptoms, ...injuries];
}

/** The block this person would get, whoever has or has not said yes. Null for most. */
function blockFor(date: string): AgeWorkBlock | null {
  return requestMemo(
    `ageWorkBlock|${date}`,
    () => {
      try {
        return ageWork({
          age: Number((getProfile() as any)?.age) || null,
          statements: ownStatements(date),
          today: date,
          active_pain_areas: activePainAreas(date),
        });
      } catch {
        // What cannot be read cannot be called safe: no block.
        return null;
      }
    },
    (block) => (block ? { ...block, items: block.items.map((item) => ({ ...item })) } : null)
  );
}

const included = (s: AgeWorkState): boolean => s.answer === "yes" || (s.answer !== "no" && s.week_on != null);

const LOWER = new Set(["quads", "hamstrings", "glutes"]);
function hasLowerLift(lifts: readonly string[]): boolean {
  return lifts.some((name) => LOWER.has(canonicalGroup(classifyMuscleGroup(name)) ?? ""));
}

/**
 * The optional block for a day, given the lifts on the card as composed. Null when it is not
 * theirs, was declined, or there is no card to stand beside.
 */
export function balanceWorkBeside(lifts: readonly string[], date: string = localDateISO()): BalanceWork | null {
  if (!lifts.length) return null;
  return balanceWork(date, lifts);
}

/** The same block for someone who does not lift: balance and bone, no lift in it. */
export function balanceWorkWithoutLifting(date: string = localDateISO()): BalanceWork | null {
  return doesNotLift(undefined, date) ? balanceWork(date, []) : null;
}

function balanceWork(date: string, lifts: readonly string[]): BalanceWork | null {
  if (!included(state())) return null;
  const block = blockFor(date);
  if (!block) return null;
  const items = block.items.filter((item) => {
    // "One lower-body lift you already have" needs one on the card.
    if (item.key === "quick_intent_lift") return hasLowerLift(lifts);
    // The card already asks for it, with sets of its own.
    if (item.key === "sit_to_stand") return !lifts.some((name) => rungOf(name)?.name === "Sit-to-Stand");
    return true;
  });
  return { optional: true, title: block.title, note: block.note, items };
}

/** The coach laid a new week down: for someone this is for, it comes with it. */
export function noteWeekLaidDown(date: string = localDateISO()): void {
  const s = state();
  if (s.answer === "no" || s.week_on != null || !blockFor(date)) return;
  save({ ...s, week_on: date });
}

/** The daily pass: put the one question to someone whose week was already standing. */
export function offerAgeWork(date: string = localDateISO()): boolean {
  const s = state();
  if (s.offered_on || s.answer || s.week_on || !blockFor(date)) return false;
  if (!doesNotLift(undefined, date) && !getPlan().length) return false;
  save({ ...s, offered_on: date });
  return true;
}

/** Is the question waiting on the Brief today? */
export function ageWorkAskOpen(date: string = localDateISO()): boolean {
  const s = state();
  if (!s.offered_on || s.answer || s.week_on) return false;
  const until = addDaysISO(s.offered_on, AGE_WORK_ASK_DAYS) ?? s.offered_on;
  return date >= s.offered_on && date < until && blockFor(date) != null;
}

/** Their answer, from the question or from the block itself. */
export function answerAgeWork(answer: "yes" | "no"): void {
  save({ ...state(), answer });
}
