// THE PREMISE OF A DRAFT: what a training draft actually rests on.
//
// A draft used to be judged against a fingerprint of everything (the whole plan, 42 days of
// training, every check-in and watch night), so any logged session or sync made it stale. What
// makes a draft wrong is narrower: the items it edits moved, the person edited their plan, a
// named fact it relies on flipped, or the body said something new about the lifts it touches.
// The SERVER writes that down when the draft is stored (createProposal), from the payload,
// never from the agent's own account; the gates read it back. A draft stored without a premise
// keeps the whole fingerprint (proposal-truth.ts).
//
// Imports of the training reads are call-time only (a cycle through proposals.ts is harmless).
import { db } from "../db.js";
import { attributePain, statedPainOccasions } from "./brain/pain-reports.js";
import { contextEventReadsAsIllness } from "./context-effect.js";
import { normalizedExerciseKey, resolveExerciseName } from "./exercise-canon.js";
import { withSymptomClosures } from "./injury-symptom-link.js";
import { loadIncrement } from "./load-grid.js";
import { painAreaLoadsExercise } from "./pain-relevance.js";
import { personEditedSince, personPlanEdits, type PersonPlanEdits } from "./person-plan-edits.js";
import { getPlan } from "./plan.js";
import { getStandingEnduranceSchedule, getStrengthSchedule } from "./profile.js";
import { getProgramState } from "./program-state.js";
import {
  cutPressureRefusesSetIncrease,
  latestExposureFellShort,
  latestExposureMissed,
  nextAssistStep,
  nextLoadStep,
  readCutPressureStrict,
} from "./progression.js";
import { RECOVERY_WEEK_INSTRUCTION_PREFIX } from "./recovery-week-ledger.js";
import { addDaysISO, localDateISO } from "./shared.js";
import { activeSystemicTrainingSymptoms, trainingSymptomsForMovements } from "./training-symptoms.js";

const VALUE_FIELDS = ["sets", "rep_low", "rep_high", "target_weight", "target_seconds"] as const;
type ValueField = (typeof VALUE_FIELDS)[number];
export type PremiseValues = Record<ValueField, number | null>;

export interface PremiseItem {
  day_number: number;
  exercise: string;
  exercise_id: number | null;
  /** What the slot held when the draft was written; null when the lift was not on that day. */
  before: PremiseValues | null;
  /** What the draft asks of it that the slot did not already hold. Restating a value asks nothing. */
  asks: Partial<PremiseValues>;
  op: "set" | "remove" | "swap";
  /** The lift a swap brings in. */
  to?: string;
}

export type PremiseFactName = "mesocycle.deload_due" | "cut.pressure" | "week.run_days" | "week.lift_days";

export interface PremiseFact {
  name: PremiseFactName;
  value: string;
}

export interface ProposalPremise {
  version: 1;
  as_of_date: string;
  items: PremiseItem[];
  /** The lifts (names) whose body region a new pain report is judged against. */
  lifts: string[];
  facts: PremiseFact[];
  /** Day number to the lifts on it, for a day the draft adds a lift to or a restructure. */
  days: Record<string, string>;
  /** Pain and illness already on record when it was written: known, so never "new". */
  known: { pain: string[]; illness: string[] };
  /** The person's own plan-edit counts at the time (person-plan-edits.ts). */
  person_edits: PersonPlanEdits;
  /** The slot took one ordinary load step under a draft that asks for no load. */
  rebased?: boolean;
}

export type PremiseChange =
  | "pain"
  | "illness"
  | "person_edit"
  | "item"
  | "fulfilled"
  | "missed"
  | "set_bound"
  | "fact"
  // A calorie step's own endings (nutrition-premise.ts).
  | "food_care"
  | "care_number"
  | "own_target"
  | "goal"
  | "target_moved"
  | "settled"
  | "trend"
  | "at_maintenance"
  | "at_floor"
  | "too_soon"
  | "fuel_first";

export interface PremiseRead {
  status: "current" | "rebase" | "changed" | "unverified";
  change: PremiseChange | null;
  /** The person edited their plan since, wherever in it: nothing may land by itself. */
  person_edited: boolean;
  /** With `rebase`: the targeted slots as they stand now, index-aligned with `items`. */
  current_items?: PremiseItem[];
  /** With a change that only some of the draft's items suffered: the items that still stand. */
  keep?: number[];
  /** The named facts as they read now, when one moved toward permission. */
  facts?: PremiseFact[];
}

// ---------- the plan as the premise reads it ----------

interface Slot {
  day_number: number;
  exercise: string;
  exercise_id: number | null;
  muscle_group: string | null;
  values: PremiseValues;
}

const num = (value: unknown): number | null =>
  value == null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);

function valuesOf(row: any): PremiseValues {
  return Object.fromEntries(VALUE_FIELDS.map((field) => [field, num(row?.[field])])) as PremiseValues;
}

function planDays(): Array<{ day_number: number; slots: Slot[] }> {
  return (getPlan() as any[]).map((day) => ({
    day_number: Number(day.day_number),
    slots: (Array.isArray(day.items) ? day.items : [])
      .filter((item: any) => String(item?.kind ?? "strength").toLowerCase() !== "cardio" && item?.exercise)
      .map((item: any) => ({
        day_number: Number(day.day_number),
        exercise: String(item.exercise),
        exercise_id: exerciseId(String(item.exercise)),
        muscle_group: item.muscle_group == null ? null : String(item.muscle_group),
        values: valuesOf(item),
      })),
  }));
}

function exerciseId(name: string): number | null {
  try {
    return resolveExerciseName(name).exercise_id ?? null;
  } catch {
    return null;
  }
}

function sameLift(
  a: { exercise: string; exercise_id: number | null },
  b: { exercise: string; exercise_id: number | null }
) {
  if (a.exercise_id != null && a.exercise_id === b.exercise_id) return true;
  const key = normalizedExerciseKey(a.exercise);
  return !!key && key === normalizedExerciseKey(b.exercise);
}

/** The slot a change names, on that day: the same ladder applyPlanChange lands it with. */
function slotOn(days: ReturnType<typeof planDays>, dayNumber: number, exercise: string): Slot | null {
  const wanted = { exercise, exercise_id: exerciseId(exercise) };
  return days.find((day) => day.day_number === dayNumber)?.slots.find((slot) => sameLift(slot, wanted)) ?? null;
}

function dayShape(day: ReturnType<typeof planDays>[number] | undefined): string {
  if (!day) return "";
  const lifts = day.slots.map((slot) => slot.exercise_id ?? normalizedExerciseKey(slot.exercise)).map(String);
  return lifts.sort().join("|") || "empty";
}

// ---------- the named facts ----------

const FACT_READS: Record<PremiseFactName, (date: string) => string> = {
  "mesocycle.deload_due": (date) => String((getProgramState(date) as any)?.mesocycle?.phase === "deload-due"),
  // Only what refuses a raise: a held or fast cut never does (progression.ts).
  "cut.pressure": (date) => {
    const cut = readCutPressureStrict(date);
    return cut.sliding ? "sliding" : cutPressureRefusesSetIncrease(cut) ? "reduce" : "none";
  },
  "week.run_days": () => dows(getStandingEnduranceSchedule()?.days),
  "week.lift_days": () => dows(getStrengthSchedule()?.days),
};

function dows(days: unknown): string {
  return (Array.isArray(days) ? days : [])
    .map((day: any) => `${day?.dow}${day?.kind ? `:${day.kind}` : ""}`)
    .sort()
    .join(",");
}

const UNREAD = "unread";

function readFact(name: PremiseFactName, date: string): string {
  try {
    return FACT_READS[name](date);
  } catch {
    return UNREAD;
  }
}

type Raise = "add" | "load" | "sets" | "seconds" | "reps";

// More load (less assistance is more), sets or seconds, a higher rep floor, or a lift the day
// did not have. More reps at a lighter load is a trade: it is how a miss is answered.
function raises(item: PremiseItem): Raise[] {
  if (item.op !== "set") return [];
  const { before, asks } = item;
  if (!before) return ["add"];
  const load = asks.target_weight === undefined ? 0 : (asks.target_weight ?? 0) - (before.target_weight ?? 0);
  const up = (field: ValueField) => asks[field] != null && asks[field]! > (before[field] ?? 0);
  const out: Raise[] = [];
  if (load > 0) out.push("load");
  if (up("sets")) out.push("sets");
  if (up("target_seconds")) out.push("seconds");
  if (up("rep_low") && load >= 0) out.push("reps");
  return out;
}

export const raisesWork = (item: PremiseItem): boolean => raises(item).length > 0;

// Did the last session of the lift fall short of what the draft would build on?
function builtOnMiss(item: PremiseItem, date: string): boolean {
  const how = raises(item);
  const { exercise, before } = item;
  return (
    ((how.includes("load") || how.includes("sets")) && latestExposureMissed(exercise, before!.rep_low, date)) ||
    (how.includes("reps") && latestExposureFellShort(exercise, "reps", before!.rep_low, date)) ||
    ((how.includes("seconds") || how.includes("sets") || how.includes("load")) &&
      latestExposureFellShort(exercise, "seconds", before!.target_seconds, date))
  );
}

/** Which named reads the draft leans on, derived from what it does, never from its prose. */
function factsFor(whole: boolean, items: PremiseItem[]): PremiseFactName[] {
  if (whole) return ["mesocycle.deload_due", "cut.pressure", "week.run_days", "week.lift_days"];
  return items.some(raisesWork) ? ["mesocycle.deload_due", "cut.pressure"] : [];
}

// How much each reading holds back. A flip up this list is a reason not to; a flip down it is
// leave to go on. A reading that is on no list (the days of the week) only ever changes.
const RESTRAINT: Partial<Record<PremiseFactName, readonly string[]>> = {
  "mesocycle.deload_due": ["false", "true"],
  "cut.pressure": ["none", "reduce", "sliding"],
};

function towardPermission(name: PremiseFactName, from: string, to: string): boolean {
  const order = RESTRAINT[name];
  return !!order && order.includes(to) && order.indexOf(to) < order.indexOf(from);
}

// ---------- pain and illness ----------

// A report can be written late; anything older than this is the draft's own history.
const PAIN_LOOKBACK_DAYS = 14;

function painKeys(lifts: string[], since: string, date: string): string[] {
  const keys = trainingSymptomsForMovements(date, lifts, { seed_legacy: false }).map(
    (event: any) => `event:${event.id}:${event.evidence_epoch ?? 0}:${event.recurrence_count ?? 0}`
  );
  const start = addDaysISO(since, -PAIN_LOOKBACK_DAYS) ?? since;
  const occasions = statedPainOccasions(start, date);
  const injuries = withSymptomClosures(
    db
      .prepare(
        `SELECT id, kind, title, detail, start_date, end_date, meta_json, archived, resolved_at FROM context_events
          WHERE kind = 'injury' AND COALESCE(archived, 0) = 0 AND resolved_at IS NULL
            AND (start_date IS NULL OR start_date <= ?) AND (end_date IS NULL OR end_date >= ?)`
      )
      .all(date, since) as any[],
    date
  ).filter((row: any) => !row.resolved_at);
  if (occasions.length || injuries.length) {
    const subjects = lifts.map((name) => ({
      name,
      muscle_group:
        ((db.prepare(`SELECT muscle_group FROM exercises WHERE name = ? COLLATE NOCASE`).get(name) as any)
          ?.muscle_group as string | null) ?? null,
    }));
    for (const injury of injuries) {
      const place = [injury.title, injury.detail, injuryArea(injury.meta_json)].filter(Boolean).join("; ");
      if (subjects.some((exercise) => painAreaLoadsExercise(place, exercise))) keys.push(`injury:${injury.id}`);
    }
    for (const occasion of occasions)
      if (subjects.some((exercise) => attributePain(occasion, { exercise, area: null }) === "attributed"))
        keys.push(`said:${occasion.key}`);
  }
  return keys;
}

function injuryArea(meta: unknown): string {
  try {
    return String(JSON.parse(String(meta ?? "null"))?.area ?? "");
  } catch {
    return "";
  }
}

export function illnessKeys(since: string, date: string): string[] {
  // An illness is stored as an ordinary life event in the person's words, so it is read by
  // the shared words probe (context-effect.ts). A relative's is not theirs.
  const events = db
    .prepare(
      `SELECT id, kind, title, detail, meta_json FROM context_events
        WHERE kind NOT IN ('injury','family_event') AND COALESCE(archived, 0) = 0
          AND (start_date IS NULL OR start_date <= ?)
          AND (end_date IS NULL OR end_date >= ?)
          AND (resolved_at IS NULL OR substr(resolved_at, 1, 10) >= ?)`
    )
    .all(date, since, since) as any[];
  return [
    ...events
      .filter((row) => ["illness", "sick"].includes(row.kind) || contextEventReadsAsIllness(row))
      .map((row) => `event:${row.id}`),
    ...activeSystemicTrainingSymptoms(date, { seed_legacy: false }).map(
      (event: any) => `body:${event.id}:${event.recurrence_count ?? 0}`
    ),
  ];
}

// ---------- writing it ----------

function asksOf(change: any, before: PremiseValues | null): Partial<PremiseValues> {
  const asks: Partial<PremiseValues> = {};
  for (const field of VALUE_FIELDS) {
    if (!change || change[field] === undefined) continue;
    const asked = num(change[field]);
    // Only a load may be asked to be nothing at all: that is bodyweight.
    if (asked == null && field !== "target_weight") continue;
    if (asked !== (before?.[field] ?? null)) asks[field] = asked;
  }
  return asks;
}

interface RestructureRow {
  owner: any;
  day_number: number;
  exercise: string;
  exercise_id: number | null;
}

function restructureRows(parsed: any): RestructureRow[] {
  return parsed.days.flatMap((day: any) =>
    (Array.isArray(day?.items) ? day.items : []).map((owner: any) => ({
      owner,
      day_number: Number(day?.day_number),
      exercise: String(owner?.exercise ?? ""),
      exercise_id: exerciseId(String(owner?.exercise ?? "")),
    }))
  );
}

/** The row of a rebuilt week that carries this slot: same day, or the lift's only place in both. */
function rowFor(rows: RestructureRow[], slot: Slot, plan: ReturnType<typeof planDays>): RestructureRow | null {
  const same = rows.filter((row) => sameLift(row, slot));
  const here = same.find((row) => row.day_number === slot.day_number);
  if (here) return here;
  const places = plan.flatMap((day) => day.slots).filter((other) => sameLift(other, slot)).length;
  return same.length === 1 && places === 1 ? same[0] : null;
}

/** The premise of a training payload, or null when there is nothing on the lifting plan to hold it to. */
export function captureProposalPremise(parsed: any, instruction = "", asOf = localDateISO()): ProposalPremise | null {
  // A recovery week is held to its own evidence (recovery-week-earned.ts), never to the items.
  if (String(instruction).startsWith(RECOVERY_WEEK_INSTRUCTION_PREFIX)) return null;
  const plan = planDays();
  const items: PremiseItem[] = [];
  const lifts = new Set<string>();
  const days: Record<string, string> = {};
  const whole = Array.isArray(parsed?.days);
  const add = (dayNumber: number, exercise: string, change: any) => {
    const slot = slotOn(plan, dayNumber, exercise);
    const op = change?.swap ? "swap" : change?.remove === true || num(change?.sets) === 0 ? "remove" : "set";
    items.push({
      day_number: dayNumber,
      exercise: slot?.exercise ?? exercise,
      exercise_id: slot?.exercise_id ?? exerciseId(exercise),
      before: slot?.values ?? null,
      asks: op === "set" ? asksOf(change, slot?.values ?? null) : {},
      op,
      ...(op === "swap" ? { to: String(change.swap.to ?? "").trim() } : {}),
    });
    lifts.add(slot?.exercise ?? exercise);
    if (!slot) days[String(dayNumber)] = dayShape(plan.find((day) => day.day_number === dayNumber));
  };
  if (whole) {
    const rows = restructureRows(parsed);
    for (const day of plan) {
      days[String(day.day_number)] = dayShape(day);
      for (const slot of day.slots) add(day.day_number, slot.exercise, rowFor(rows, slot, plan)?.owner);
    }
    for (const day of parsed.days)
      for (const item of Array.isArray(day?.items) ? day.items : [])
        if (String(item?.exercise ?? "").trim()) lifts.add(String(item.exercise).trim());
  } else if (Array.isArray(parsed?.changes) && parsed.changes.length) {
    for (const change of parsed.changes) {
      const dayNumber = Number(change?.day_number);
      const exercise = String(change?.swap?.from ?? change?.exercise ?? "").trim();
      // A change that names no slot (a run, a malformed row) has no premise to check: the
      // whole draft keeps the ordinary gate rather than half of a narrower one.
      if (!Number.isFinite(dayNumber) || !exercise || String(change?.kind ?? "").toLowerCase() === "cardio")
        return null;
      add(dayNumber, exercise, change);
      if (change?.swap?.to) lifts.add(String(change.swap.to).trim());
    }
  } else return null;
  if (Array.isArray(parsed.cardio) && parsed.cardio.length) return null;
  const names = [...lifts];
  const facts = factsFor(whole, items).map((name) => ({ name, value: readFact(name, asOf) }));
  // A fact nobody could read cannot be compared later: such a draft keeps the whole fingerprint.
  if (facts.some((fact) => fact.value === UNREAD)) return null;
  return {
    version: 1,
    as_of_date: asOf,
    items,
    lifts: names,
    facts,
    days,
    known: { pain: painKeys(names, asOf, asOf), illness: illnessKeys(asOf, asOf) },
    person_edits: personPlanEdits(),
  };
}

export function proposalPremise(parsed: any): ProposalPremise | null {
  const premise = parsed?.proposal_truth?.premise;
  return premise?.version === 1 && Array.isArray(premise.items) && Array.isArray(premise.lifts) ? premise : null;
}

// ---------- reading it back ----------

function oneStepUp(before: PremiseValues, now: Slot): boolean {
  if (VALUE_FIELDS.some((field) => field !== "target_weight" && before[field] !== now.values[field])) return false;
  const from = before.target_weight;
  const to = now.values.target_weight;
  if (from == null || from === to) return from === to;
  const step = loadIncrement(now.exercise, now.muscle_group);
  if (from < 0)
    return (to ?? 0) > from && (to ?? 0) <= Math.max(nextAssistStep(from, now.muscle_group) ?? 0, from + step);
  return to != null && to > from && to <= Math.max(nextLoadStep(from, now.muscle_group), from + step);
}

// The slot already holds everything the draft asked of it, or has gone past it the same way.
function reached(item: PremiseItem, now: PremiseValues): boolean {
  const asked = Object.entries(item.asks) as Array<[ValueField, number | null]>;
  return (
    asked.length > 0 &&
    asked.every(([field, to]) => {
      if (field === "rep_low" || field === "rep_high") return now[field] === to;
      const way = Math.sign((to ?? 0) - (item.before?.[field] ?? 0));
      return ((now[field] ?? 0) - (to ?? 0)) * way >= 0;
    })
  );
}

type ItemState = "same" | "step" | "fulfilled" | "missed" | "moved";

interface ItemRead {
  state: ItemState;
  /** Nothing but one ordinary load step happened to the slot. */
  one_step: boolean;
  now: PremiseValues | null;
}

function readItem(
  premise: ProposalPremise,
  item: PremiseItem,
  plan: ReturnType<typeof planDays>,
  date: string,
  whole: boolean
): ItemRead {
  const day = plan.find((entry) => entry.day_number === item.day_number);
  const on = (lift: { exercise: string; exercise_id: number | null }) =>
    day?.slots.find((slot) => sameLift(slot, lift)) ?? null;
  const now = on(item);
  const at = now?.values ?? null;
  const read = (state: ItemState, one_step = false): ItemRead => ({ state, one_step, now: at });
  if (!whole && item.op === "remove" && item.before && !now) return read("fulfilled");
  if (!whole && item.op === "swap" && !now && item.to && on({ exercise: item.to, exercise_id: exerciseId(item.to) }))
    return read("fulfilled");
  if (!item.before) {
    if (now) return read("fulfilled");
    if (dayShape(day) !== premise.days?.[String(item.day_number)]) return read("moved");
    return read("same");
  }
  if (!now) return read("moved");
  const same = VALUE_FIELDS.every((field) => item.before![field] === now.values[field]);
  if (!same) {
    if (reached(item, now.values)) return read("fulfilled", oneStepUp(item.before, now));
    // A named load is a number worked out from the old one. It is never moved along: added to
    // a step the plan already took, it would ask for more than anybody decided.
    if (!oneStepUp(item.before, now)) return read("moved");
    if (item.asks.target_weight !== undefined) return read("moved", true);
  }
  if (builtOnMiss(item, date)) return read("missed", !same);
  return same ? read("same") : read("step", true);
}

const isWhole = (premise: ProposalPremise): boolean => premise.facts.some((fact) => fact.name === "week.run_days");

/** New since the draft was written, and about the lifts it touches. */
function newBodyNews(premise: ProposalPremise, date: string): "pain" | "illness" | null {
  const pain = new Set(premise.known?.pain ?? []);
  if (painKeys(premise.lifts, premise.as_of_date, date).some((key) => !pain.has(key))) return "pain";
  const illness = new Set(premise.known?.illness ?? []);
  return illnessKeys(premise.as_of_date, date).some((key) => !illness.has(key)) ? "illness" : null;
}

/** Does the draft's own reason still hold? Another lift's log or a sync is never asked about. */
export function readProposalPremise(premise: ProposalPremise, date = localDateISO()): PremiseRead {
  const whole = isWhole(premise);
  const person_edited = personEditedSince(premise.person_edits, {
    days: premise.items.map((item) => item.day_number),
    lifts: premise.lifts,
    whole,
  });
  const changed = (change: PremiseChange, keep?: number[]): PremiseRead => ({
    status: "changed",
    change,
    person_edited,
    ...(keep?.length ? { keep } : {}),
  });
  const body = newBodyNews(premise, date);
  if (body) return changed(body);

  const plan = planDays();
  if (whole)
    for (const [dayNumber, shape] of Object.entries(premise.days ?? {}))
      if (dayShape(plan.find((day) => day.day_number === Number(dayNumber))) !== shape) return changed("item");
  const reads = premise.items.map((item) => readItem(premise, item, plan, date, whole));
  // In a rebuilt week a lift that already got where the week wanted it is simply carried over.
  const stands = (read: ItemRead) =>
    read.state === "same" || read.state === "step" || (whole && read.state === "fulfilled");
  // The person's own number is never read as the engine's step.
  const theirs = (read: ItemRead) => person_edited && read.state === "step";
  const lost = reads.filter((read) => !stands(read) || theirs(read));
  if (lost.length) {
    const why: PremiseChange = lost.every((read) => read.state === "fulfilled")
      ? "fulfilled"
      : lost.some((read) => read.state === "missed")
        ? "missed"
        : "item";
    return changed(why, whole ? undefined : reads.flatMap((read, i) => (lost.includes(read) ? [] : [i])));
  }

  let eased = false;
  const facts: PremiseFact[] = [];
  for (const fact of premise.facts ?? []) {
    const value = readFact(fact.name, date);
    if (value === UNREAD) return { status: "unverified", change: null, person_edited };
    if (value !== fact.value && !towardPermission(fact.name, fact.value, value)) return changed("fact");
    if (value !== fact.value) eased = true;
    facts.push({ name: fact.name, value });
  }
  if (person_edited) return changed("person_edit");
  const extra = eased ? { facts } : {};
  if (!reads.some((read) => read.state === "step" || read.state === "fulfilled"))
    return { status: "current", change: null, person_edited, ...extra };
  const current_items = premise.items.map((item, i) => ({ ...item, before: reads[i].now ?? item.before }));
  return { status: "rebase", change: null, person_edited, current_items, ...extra };
}

/**
 * Has what the item at `index` rested on changed enough to raise the idea again? New pain,
 * injury or illness, a missed session, a named fact, or a slot that is somewhere else now.
 * One ordinary load step is the engine's day job and no news about the idea.
 */
export function premiseMateriallyChanged(premise: ProposalPremise, index: number, date = localDateISO()): boolean {
  if (newBodyNews(premise, date)) return true;
  if (premise.facts.some((fact) => readFact(fact.name, date) !== fact.value)) return true;
  const item = premise.items[index];
  if (!item) return false;
  const read = readItem(premise, item, planDays(), date, isWhole(premise));
  return read.state === "missed" || (read.state === "moved" && !read.one_step);
}

// ---------- following one ordinary step ----------

type NumberSwap = Map<number, number>;

// "add 5 lb, 135 to 140" after the plan reached 140 itself reads "140 to 145": only a load
// standing alone as a number is touched, never a rep, a set, a second or a percentage.
function requote(text: unknown, swaps: NumberSwap): unknown {
  if (typeof text !== "string" || !swaps.size) return text;
  return text.replace(
    /(?<![\d.,/-])\d+(?:\.\d+)?(?![\d.,/%-]?\d|\s?(?:%|reps?\b|sets?\b|s\b|sec|min|days?\b|weeks?\b|km\b|g\b|kcal))/gi,
    (token) => {
      const to = swaps.get(Number(token));
      return to == null ? token : String(to);
    }
  );
}

/**
 * Carry a stored draft that asks for no load across one ordinary load step the plan took under
 * it: the same change, quoting the load the slot holds now. A load it merely restated becomes
 * that load; a load it ASKED for never reaches here. Returns the words' number swaps so a
 * decision that quotes the draft can follow, or null when nothing was written.
 */
export function rebaseProposalPremise(proposalId: number, read: PremiseRead): ((text: unknown) => unknown) | null {
  if (read.status !== "rebase" || !read.current_items) return null;
  const row = db
    .prepare(`SELECT parsed_json FROM plan_proposals WHERE id = ? AND status = 'draft'`)
    .get(proposalId) as any;
  const parsed = row?.parsed_json ? JSON.parse(String(row.parsed_json)) : null;
  const premise = proposalPremise(parsed);
  if (!premise) return null;
  const all: NumberSwap = new Map();
  const collide = new Set<number>();
  const follow = (owner: any, index: number) => {
    const from = premise.items[index]?.before?.target_weight ?? null;
    const now = read.current_items![index]?.before?.target_weight ?? null;
    if (from === now) {
      // This lift did not move: a number it quotes is not another lift's to rewrite.
      for (const n of [from, num(owner?.target_weight)]) if (n != null) collide.add(Math.abs(n));
      return;
    }
    const swaps: NumberSwap = new Map();
    if (from != null && now != null) swaps.set(Math.abs(from), Math.abs(now));
    if (owner && num(owner.target_weight) != null && !owner.swap) owner.target_weight = now;
    for (const field of ["reason", "note"]) if (owner?.[field]) owner[field] = requote(owner[field], swaps);
    for (const [a, b] of swaps) {
      if (all.has(a) && all.get(a) !== b) collide.add(a);
      all.set(a, b);
    }
  };
  if (Array.isArray(parsed.days)) {
    const rows = restructureRows(parsed);
    const places = [{ day_number: 0, slots: premise.items as unknown as Slot[] }];
    premise.items.forEach((item, index) => {
      const row = rowFor(rows, item as unknown as Slot, places);
      if (row) follow(row.owner, index);
    });
  } else parsed.changes.forEach((change: any, index: number) => follow(change, index));
  for (const n of collide) all.delete(n);
  for (const field of ["summary", "rationale", "notes"]) if (parsed[field]) parsed[field] = requote(parsed[field], all);
  parsed.proposal_truth.premise = { ...premise, items: read.current_items, rebased: true };
  db.prepare(`UPDATE plan_proposals SET parsed_json = ? WHERE id = ?`).run(JSON.stringify(parsed), proposalId);
  return (text) => requote(text, all);
}

/** Write one field of a stored draft's truth record (never its content). */
export function stampProposalTruth(proposalId: number, fields: Record<string, unknown>): void {
  const row = db.prepare(`SELECT parsed_json FROM plan_proposals WHERE id = ?`).get(proposalId) as any;
  const parsed = row?.parsed_json ? JSON.parse(String(row.parsed_json)) : null;
  if (!parsed?.proposal_truth) return;
  Object.assign(parsed.proposal_truth, fields);
  db.prepare(`UPDATE plan_proposals SET parsed_json = ? WHERE id = ?`).run(JSON.stringify(parsed), proposalId);
}

/** A named fact moved toward permission: the draft stands, and remembers how it reads now. */
export function refreshPremiseFacts(proposalId: number, premise: ProposalPremise, facts: PremiseFact[]): void {
  stampProposalTruth(proposalId, { premise: { ...premise, facts } });
}
