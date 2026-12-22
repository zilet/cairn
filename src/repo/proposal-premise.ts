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
import { personPlanEdits } from "./person-plan-edits.js";
import { getPlan } from "./plan.js";
import { getStandingEnduranceSchedule, getStrengthSchedule } from "./profile.js";
import { getProgramState } from "./program-state.js";
import { cutPressureRefusesSetIncrease, nextAssistStep, nextLoadStep, readCutPressureStrict } from "./progression.js";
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
  /** The person's own plan-edit count at the time (person-plan-edits.ts). */
  person_edits: number;
  /** The load followed one ordinary step the plan took under the draft. */
  rebased?: boolean;
  /** Re-checked once in place after a fact flipped; a second flip retires the draft. */
  rechecked?: boolean;
}

export type PremiseChange = "pain" | "illness" | "person_edit" | "item" | "fact";

export interface PremiseRead {
  status: "current" | "rebase" | "changed";
  change: PremiseChange | null;
  /** The person edited their plan since, wherever in it: nothing may land by itself. */
  person_edited: boolean;
  /** With `rebase`: the targeted slots as they stand now, index-aligned with `items`. */
  current_items?: PremiseItem[];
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

function readFact(name: PremiseFactName, date: string): string {
  try {
    return FACT_READS[name](date);
  } catch {
    return "unread";
  }
}

/** Which named reads the draft leans on, derived from what it does, never from its prose. */
function factsFor(parsed: any, items: PremiseItem[]): PremiseFactName[] {
  if (Array.isArray(parsed.days)) return ["mesocycle.deload_due", "cut.pressure", "week.run_days", "week.lift_days"];
  const raises = parsed.changes.some((change: any, i: number) => {
    if (change?.swap || change?.remove === true || Number(change?.sets) === 0) return false;
    const before = items[i]?.before;
    if (!before) return true;
    const weight = num(change.target_weight);
    const sets = num(change.sets);
    return (weight != null && weight > (before.target_weight ?? 0)) || (sets != null && sets > (before.sets ?? 0));
  });
  return raises ? ["mesocycle.deload_due", "cut.pressure"] : [];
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

function illnessKeys(since: string, date: string): string[] {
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

/** The premise of a training payload, or null when there is nothing on the lifting plan to hold it to. */
export function captureProposalPremise(parsed: any, instruction = "", asOf = localDateISO()): ProposalPremise | null {
  // A recovery week is held to its own evidence (recovery-week-earned.ts), never to the items.
  if (String(instruction).startsWith(RECOVERY_WEEK_INSTRUCTION_PREFIX)) return null;
  const plan = planDays();
  const items: PremiseItem[] = [];
  const lifts = new Set<string>();
  const days: Record<string, string> = {};
  const add = (dayNumber: number, exercise: string) => {
    const slot = slotOn(plan, dayNumber, exercise);
    items.push({
      day_number: dayNumber,
      exercise: slot?.exercise ?? exercise,
      exercise_id: slot?.exercise_id ?? exerciseId(exercise),
      before: slot?.values ?? null,
    });
    lifts.add(slot?.exercise ?? exercise);
    if (!slot) days[String(dayNumber)] = dayShape(plan.find((day) => day.day_number === dayNumber));
  };
  if (Array.isArray(parsed?.days)) {
    for (const day of plan) {
      days[String(day.day_number)] = dayShape(day);
      for (const slot of day.slots) add(day.day_number, slot.exercise);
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
      add(dayNumber, exercise);
      if (change?.swap?.to) lifts.add(String(change.swap.to).trim());
    }
  } else return null;
  if (Array.isArray(parsed.cardio) && parsed.cardio.length) return null;
  const names = [...lifts];
  return {
    version: 1,
    as_of_date: asOf,
    items,
    lifts: names,
    facts: factsFor(parsed, items).map((name) => ({ name, value: readFact(name, asOf) })),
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

function oneStepUp(item: PremiseItem, now: Slot): boolean {
  const before = item.before!;
  if (VALUE_FIELDS.some((field) => field !== "target_weight" && before[field] !== now.values[field])) return false;
  const from = before.target_weight;
  const to = now.values.target_weight;
  if (from == null || from === to) return from === to;
  const step = loadIncrement(now.exercise, now.muscle_group);
  if (from < 0)
    return (to ?? 0) > from && (to ?? 0) <= Math.max(nextAssistStep(from, now.muscle_group) ?? 0, from + step);
  return to != null && to > from && to <= Math.max(nextLoadStep(from, now.muscle_group), from + step);
}

/** Does the draft's own reason still hold? A logged session or a sync is never asked about. */
export function readProposalPremise(premise: ProposalPremise, date = localDateISO()): PremiseRead {
  const person_edited = personPlanEdits() !== premise.person_edits;
  const changed = (change: PremiseChange): PremiseRead => ({ status: "changed", change, person_edited });
  const knownPain = new Set(premise.known?.pain ?? []);
  if (painKeys(premise.lifts, premise.as_of_date, date).some((key) => !knownPain.has(key))) return changed("pain");
  const knownIllness = new Set(premise.known?.illness ?? []);
  if (illnessKeys(premise.as_of_date, date).some((key) => !knownIllness.has(key))) return changed("illness");

  const plan = planDays();
  for (const [dayNumber, shape] of Object.entries(premise.days ?? {}))
    if (dayShape(plan.find((day) => day.day_number === Number(dayNumber))) !== shape) return changed("item");
  let moved = false;
  const current_items: PremiseItem[] = [];
  for (const item of premise.items) {
    const now =
      plan.find((day) => day.day_number === item.day_number)?.slots.find((slot) => sameLift(slot, item)) ?? null;
    if (!now !== !item.before) return changed("item");
    current_items.push({ ...item, before: now?.values ?? null });
    if (!now || !item.before || VALUE_FIELDS.every((field) => item.before![field] === now.values[field])) continue;
    // The person's own save is never read as the engine's step.
    if (person_edited || !oneStepUp(item, now)) return changed("item");
    moved = true;
  }
  for (const fact of premise.facts ?? [])
    if (fact.value !== "unread" && readFact(fact.name, date) !== fact.value) return changed("fact");
  if (person_edited) return changed("person_edit");
  return moved
    ? { status: "rebase", change: null, person_edited, current_items }
    : { status: "current", change: null, person_edited };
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

function rebaseLoad(owner: any, from: number | null, now: number | null, swaps: NumberSwap): void {
  if (from != null && now != null) swaps.set(Math.abs(from), Math.abs(now));
  const asked = num(owner?.target_weight);
  if (asked == null) return;
  const next = Math.round((asked + (now ?? 0) - (from ?? 0)) * 100) / 100;
  // Assist that steps off entirely is bodyweight, never an added load by accident.
  owner.target_weight = asked < 0 && next >= 0 ? null : next;
  swaps.set(Math.abs(asked), Math.abs(next));
}

/**
 * Move a stored draft onto a plan that took one ordinary load step under it: the same change
 * asked from the new load. Apply still runs every clamp on the result. Returns the words'
 * number swaps so a decision that quotes the draft can follow, or null when nothing was written.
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
    if (!owner?.swap && owner?.remove !== true) rebaseLoad(owner, from, now, swaps);
    for (const field of ["reason", "note"]) if (owner?.[field]) owner[field] = requote(owner[field], swaps);
    for (const [a, b] of swaps) {
      if (all.has(a) && all.get(a) !== b) collide.add(a);
      all.set(a, b);
    }
  };
  if (Array.isArray(parsed.days)) {
    const rows = parsed.days.flatMap((day: any) =>
      (Array.isArray(day?.items) ? day.items : []).map((owner: any) => ({
        owner,
        day_number: Number(day?.day_number),
        exercise: String(owner?.exercise ?? ""),
        exercise_id: exerciseId(String(owner?.exercise ?? "")),
      }))
    );
    premise.items.forEach((item, index) => {
      const same = rows.filter((row: any) => sameLift(row, item));
      const alone = same.length === 1 && premise.items.filter((other) => sameLift(other, item)).length === 1;
      const hit = same.find((row: any) => row.day_number === item.day_number) ?? (alone ? same[0] : null);
      if (hit) follow(hit.owner, index);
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

/** A standing draft whose fact flipped is weighed again once, in place: its other reasons all
 * held, so the same question stays on the table against today's facts. False the second time. */
export function recheckPremiseOnce(proposalId: number, premise: ProposalPremise, date = localDateISO()): boolean {
  if (premise.rechecked) return false;
  const facts = premise.facts.map(({ name }) => ({ name, value: readFact(name, date) }));
  stampProposalTruth(proposalId, { premise: { ...premise, facts, rechecked: true } });
  return true;
}
