/**
 * SOMETHING THEY PLAN TO DO BESIDES THE PLAN — said, changed, called off, or made certain.
 * The one place that writes `planned_activities`; chat, REST and MCP all call it. The reads
 * are src/repo/planned-activity.ts.
 *
 *   - A stay is not the activity. The row's dates are the days they expect to be active; the
 *     arriving and leaving days belong to the stay, and the reply says which days it took.
 *   - A MAYBE touches nothing they live by. The stay sits on the row, and the trip that
 *     changes equipment and location is written only once the plan is certain: by their word,
 *     or by the first outing logged in it.
 *   - Nothing is refused for colliding with something. A race is named once, in words.
 *
 * Recorded like every other thing they say about their week (stated-input.ts): one applied,
 * reversible decision with their words, whose Undo acts only while what it wrote is still
 * what is stored. A row is never deleted: called off, it reads as if it was never planned.
 */
import { randomUUID } from "node:crypto";
import type {
  PlannedActivity,
  PlannedActivityInput,
  PlannedActivityMatch,
  PlannedActivityRead,
  PlannedActivityResult,
  PlannedEffort,
  PlannedRegion,
  PlannedShape,
} from "../../contracts/planned-activity.js";
import { db } from "../../db.js";
import { addDaysISO, daysBetweenISO, isoDate } from "../../lib/dates.js";
import { discardDailySession, getActiveDailySession } from "../../repo/adaptive-session.js";
import { calendarDayRead, strengthPlanDayOn } from "../../repo/plan-selection.js";
import { recordDecision, saveBrainRollback } from "../../repo/brain-decisions.js";
import { invalidateDayRead } from "../../repo/day-read-cache.js";
import { dateWords, nearDateWords, nearRangeWords } from "../../repo/display-words.js";
import { activityLoadFamily } from "../../repo/endurance-sports.js";
import { addContextEvent, getContextEvent, updateContextEvent } from "../../repo/health.js";
import {
  getPlannedActivity,
  getPlannedActivityRow,
  maybeWords,
  type PlannedActivityRow,
  plannedActivities,
  plannedFamily,
  plannedName,
  plannedSportName,
} from "../../repo/planned-activity.js";
import { getEnduranceGoal } from "../../repo/profile.js";
import { joinList, localDateISO } from "../../repo/shared.js";
import { withSqliteSavepoint } from "../../repo/sqlite-savepoint.js";
import { bumpTrainingDataVersion } from "../../repo/training-cache.js";
import { tripRows, tripWindowEnd } from "../../repo/trip-window.js";
import { UndoRefusal } from "../brain/undo-refusal.js";
import { plannedActivityEffects, plannedWeekWords } from "./planned-effects.js";
import { lastDayAway, stayTime, stayTimesSaid, stayTimeWords } from "./stay-times.js";

export interface PlannedActivityContext {
  words?: unknown;
  source?: "chat" | "mcp" | "athlete";
  today?: string;
}

/** The columns a statement decides; the rest are bookkeeping. */
type Said = Omit<PlannedActivityRow, "id" | "created_at" | "updated_at" | "trip_event_id" | "words" | "source">;
export interface PlannedActivityRollback {
  version: 1;
  applied: PlannedActivityRow;
  /** Null for one that was new. */
  previous: PlannedActivityRow | null;
}

const refuse = (error: string): PlannedActivityResult => ({ ok: false, error });
const text = (value: unknown, max: number): string | null =>
  String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max) || null;
const oneOf = <T extends string>(value: unknown, options: readonly T[]): T | null =>
  options.find((o) => o === String(value ?? "").toLowerCase()) ?? null;
const count = (value: unknown, max: number): number | null => {
  const n = Math.round(Number(value));
  return value != null && value !== "" && Number.isFinite(n) && n >= 1 ? Math.min(n, max) : null;
};
const spanDays = (from: string, to: string): number => (daysBetweenISO(to, from) ?? 0) + 1;
const shift = (date: string, days: number): string => addDaysISO(date, days) ?? date;

// ---------- the dates ----------

/** A day named without its year is the next one to come, never one long past. */
function aheadOf(date: string, reference: string, today: string): string {
  if ((daysBetweenISO(today, reference) ?? 0) <= 31) return date;
  const next = `${Number(date.slice(0, 4)) + 1}${date.slice(4)}`;
  return isoDate(next) ?? date;
}

const LATE = String.raw`(?:late|afternoon|evening|night|after\s+(?:work|dinner|lunch))`;
const EARLY = String.raw`(?:early|morning|breakfast|noon|midday)`;
const ARRIVES_LATE = new RegExp(String.raw`\b(?:arriv\w*|get(?:ting)?\s+(?:in|there)|check(?:ing)?[- ]?in|driv\w+\s+up)\b[^.!?]{0,40}\b${LATE}\b`, "i");
const LEAVES_EARLY = new RegExp(String.raw`\b(?:leav\w*|head(?:ing)?\s+(?:home|back)|check(?:ing)?[- ]?out|driv\w+\s+(?:home|back))\b[^.!?]{0,40}\b${EARLY}\b`, "i");
const A_BOOKING = /\b(?:book(?:ed|ing)|reserv\w*|arriv\w*|check(?:ing)?[- ]?in|staying|hotel|cabin|chalet|lodge|condo|airbnb)\b/i;
const EVERY_DAY = /\b(?:every|each|all\s+(?:the\s+|of\s+the\s+)?)\s*days?\b|\ball\s+(?:three|four|five|six|seven|\d)\s+days\b|\b(?:from|on)\s+the\s+(?:first|day\s+we\s+(?:arrive|get))/i;

interface Dates {
  start: string;
  end: string;
  stay: { start: string; end: string } | null;
  /** The server chose the active days out of the stay, so the reply says which. */
  took: boolean;
}

/**
 * The active days and the stay around them. Given only a booking, the days between arriving
 * and leaving are the active ones; a one-night stay has none between, so all of it is.
 */
function resolveDates(input: PlannedActivityInput, words: string | null, today: string): Dates | string {
  const said = words ?? "";
  let start = isoDate(input.start_date);
  let end = isoDate(input.end_date) ?? start;
  let from = isoDate(input.stay?.from);
  let to = isoDate(input.stay?.to);
  if (from && !to) to = end && end >= from ? end : from;
  if (to && !from) from = start && start <= to ? start : to;
  if (!from && start && end && (input.away || input.stay)) [from, to] = [start, end];
  if (!start && !from) return "Tell me the day, or the first and the last one, and I'll put it down.";
  const last = [end, to].filter(Boolean).sort().at(-1)!;
  [start, end, from, to] = [start, end, from, to].map((d) => (d ? aheadOf(d, last, today) : null));
  if ((start && end && end < start) || (from && to && to < from)) return "Those dates run backwards, so I've left it. Which is the first day, and which is the last?";

  let took = false;
  if (from && to) {
    const whole = !start || !end || (start === from && end === to && !EVERY_DAY.test(said) && (!!input.stay?.from || A_BOOKING.test(said)));
    if (whole) {
      const between = spanDays(from, to) >= 3;
      [start, end] = between ? [shift(from, 1), shift(to, -1)] : [from, to];
      took = true;
    } else {
      if (start === from && end! > start! && ARRIVES_LATE.test(said)) [start, took] = [shift(from, 1), true];
      if (end === to && end! > start! && LEAVES_EARLY.test(said)) [end, took] = [shift(to, -1), true];
    }
    if (start! < from) from = start!;
    if (end! > to) to = end!;
  }
  if (end! < today) return "That day has already passed. Tell me how it went and I'll log it.";
  return { start: start!, end: end!, stay: from && to ? { start: from, end: to } : null, took };
}

// ---------- saying it ----------

function daysWords(start: string, end: string, today: string): string {
  if (start === end) return nearDateWords(start, today);
  if (spanDays(start, end) === 2) return joinList([start, end].map((d) => nearDateWords(d, today)));
  return nearRangeWords(start, end, today);
}

/** A race it lands on or runs up to, said once. */
function raceBeside(row: Said, today: string): string | null {
  if (row.shape === "loose") return null;
  try {
    const goal = getEnduranceGoal(today);
    const race = goal?.is_race && goal.date ? String(goal.date).slice(0, 10) : null;
    if (!race) return null;
    if (race >= row.start_date && race <= row.end_date) return "That is over your race day too; both stay down as you said them.";
    const before = daysBetweenISO(race, row.end_date) ?? -1;
    if (before > 0 && before <= 14)
      return `It ends ${before === 1 ? "the day" : `${before} days`} before your race, so an easy one keeps your legs for it.`;
  } catch {
    /* no race read: nothing to say */
  }
  return null;
}

/** "arrive Sun, Jan 19 in the evening", "leave Thu, Jan 23 in the morning": the days of the stay besides the active ones. */
function stayEnds(row: PlannedActivityRow, today: string): string[] {
  return [
    row.stay_start && row.stay_start < row.start_date ? `arrive ${nearDateWords(row.stay_start, today)}${stayTimeWords(row.stay_arrives)}` : null,
    row.stay_end && row.stay_end > row.end_date ? `leave ${nearDateWords(row.stay_end, today)}${stayTimeWords(row.stay_leaves)}` : null,
  ].filter(Boolean) as string[];
}

function describe(row: PlannedActivityRow, today: string, took: boolean): string {
  const name = plannedName(row);
  const when = daysWords(row.start_date, row.end_date, today);
  const parts: string[] = [];
  if (row.shape === "loose") parts.push(`${name}, some time ${nearRangeWords(row.start_date, row.end_date, today)}. It has no fixed day; it lands where you log it.`);
  else if (row.maybe) parts.push(`${name}, ${when}, ${maybeWords(row.maybe_reason)}.`);
  else parts.push(`${name}: ${when}.`);
  if (row.stay_start && row.stay_end) {
    const outside = stayEnds(row, today);
    if (outside.length) parts.push(`You ${joinList(outside)}${took ? `, so I took ${row.start_date === row.end_date ? "the day" : "the days"} between` : ""}.`);
  }
  if (row.shape === "span" && row.count_max) {
    const [min, max] = [row.count_min ?? row.count_max, row.count_max];
    parts.push(`${min === max ? max : `${min} to ${max}`} of those days; the others are free.`);
  }
  const plan = getPlannedActivity(row.id, today);
  if (plan && !plan.firm && plannedActivityEffects(plan, today).during)
    parts.push(`Your lift${row.start_date === row.end_date ? " stays on that day" : "s stay on those days"} until it's certain.`);
  if (plan?.firm) parts.push(...plannedWeekWords(plan, today));
  return parts.join(" ");
}

/** One of them, opened. Null when there is no such row. */
export function readPlannedActivity(id: number, today: string = localDateISO()): PlannedActivityRead | null {
  const planned = getPlannedActivity(id, today);
  const row = planned && getPlannedActivityRow(id);
  if (!planned || !row) return null;
  const outside = stayEnds(row, today);
  return {
    ok: true,
    planned,
    title: planned.label,
    when: `${row.shape === "loose" ? "Some time " : ""}${daysWords(row.start_date, row.end_date, today)}.${outside.length ? ` You ${joinList(outside)}.` : ""}`,
    effects: plannedActivityEffects(planned, today),
  };
}

// ---------- the trip that goes with a stay ----------

/** The days they train away: to the stay's last one, or to the last one lived when it was called off part way. */
function stayWindow(row: PlannedActivityRow): { start: string; end: string } | null {
  const away = lastDayAway(row);
  if (!row.stay_start || !away) return null;
  const last = row.cancelled_on ? shift(row.cancelled_on, -1) : away;
  const end = last < away ? last : away;
  return end < row.stay_start ? null : { start: row.stay_start, end };
}

/** Their own dated trip that already holds every day of the stay, by title. */
function tripHolding(window: { start: string; end: string }): string | null {
  const row = tripRows(window.start, window.end).find((trip) => {
    const end = tripWindowEnd(trip);
    return trip.start_date && String(trip.start_date).slice(0, 10) <= window.start && end != null && end >= window.end;
  });
  return row ? String(row.title) : null;
}

/** Why a certain stay has no trip of its own, when it has none. */
function noTripWords(row: PlannedActivityRow): string | null {
  const window = row.maybe || row.trip_event_id || row.cancelled_on ? null : stayWindow(row);
  const held = window && tripHolding(window);
  return held ? `Those days are already inside your trip "${held}", so I added no second one.` : null;
}

/**
 * Bring the trip into line with the row: written when the stay is certain, moved with it,
 * ended at the last day lived when it is called off part way, set aside when it is called
 * off before it began or is a maybe again. A trip of their own that already holds the whole
 * stay is that trip (`tripHolding`); one that only touches it is another. An owned one they
 * edited keeps their edit until this row's stay itself changes.
 */
function syncTrip(row: PlannedActivityRow, before: PlannedActivityRow | null, today: string): void {
  const firm = !row.maybe || getPlannedActivity(row.id, today)?.firm === true;
  const window = firm ? stayWindow(row) : null;
  const trip = row.trip_event_id ? (getContextEvent(row.trip_event_id) as any) : null;
  // The morning they woke up there and drove home, when the trip itself ends the day before.
  const left = window && row.stay_end && window.end < row.stay_end && !row.cancelled_on ? { left_on: row.stay_end } : { left_on: undefined };
  const facts = {
    title: row.stay_place ? `${plannedSportName(row.sport)} trip, ${row.stay_place}` : `${plannedSportName(row.sport)} trip`,
    detail: row.stay_equipment,
  };
  if (row.trip_event_id) {
    // Theirs to delete: one they removed is not written again.
    if (!trip) return;
    if (!window) {
      if (!trip.archived) updateContextEvent(trip.id, { archived: true });
      return;
    }
    const was = before ? stayWindow(before) : null;
    const moved = !was || was.start !== window.start || was.end !== window.end;
    const reworded = !before || before.stay_place !== row.stay_place || before.stay_equipment !== row.stay_equipment;
    if (moved || reworded || trip.archived)
      updateContextEvent(trip.id, {
        archived: false,
        ...(moved ? { start_date: window.start, end_date: window.end } : {}),
        ...(reworded ? facts : {}),
        ...(moved || reworded ? { meta: { ...(trip.meta ?? {}), ...(reworded ? { location: row.stay_place ?? undefined } : {}), ...left } } : {}),
      });
    return;
  }
  if (!window || row.cancelled_on || tripHolding(window)) return;
  const made = addContextEvent({
    kind: "trip",
    ...facts,
    start_date: window.start,
    end_date: window.end,
    meta: { planned_activity_id: row.id, ...left, ...(row.stay_place ? { location: row.stay_place } : {}) },
  }) as any;
  if (made?.id) db.prepare(`UPDATE planned_activities SET trip_event_id = ? WHERE id = ?`).run(made.id, row.id);
}

/** A watch that syncs this long after the stay still says it happened. */
const LATE_LOG_DAYS = 14;

const liftedIn = (from: string, to: string): boolean =>
  !!db.prepare(`SELECT 1 FROM sessions s JOIN logged_sets l ON l.session_id = s.id WHERE s.date >= ? AND s.date <= ? LIMIT 1`).get(from, to);

/**
 * A maybe settles itself the first time an outing is logged in it: from then on it is
 * certain, so its stay becomes a real trip. Idempotent; run from the scheduler's tick. A log
 * that arrives after they are home settles it too, as it would have on the day: those days
 * then explain a tired week. Unless they lifted in them, when a trip written afterwards would
 * turn lifts done at home into ones done away.
 */
export function settlePlannedStays(today: string = localDateISO()): number {
  const rows = db
    .prepare(
      `SELECT * FROM planned_activities
        WHERE maybe = 1 AND cancelled_on IS NULL AND trip_event_id IS NULL AND stay_start IS NOT NULL
          AND start_date <= ? AND stay_end >= ?`
    )
    .all(today, shift(today, -LATE_LOG_DAYS)) as unknown as PlannedActivityRow[];
  let settled = 0;
  for (const row of rows) {
    if (!getPlannedActivity(row.id, today)?.firm) continue;
    if (row.stay_end! < today && liftedIn(row.stay_start!, row.stay_end!)) continue;
    withSqliteSavepoint("planned_stay", () => syncTrip(row, null, today));
    if (getPlannedActivityRow(row.id)?.trip_event_id) settled++;
  }
  return settled;
}

// ---------- writing ----------

const COLUMNS = [
  "planned_on", "shape", "sport", "title", "start_date", "end_date", "count_min", "count_max", "prefer", "effort",
  "minutes", "region", "maybe", "maybe_reason", "stay_start", "stay_end", "stay_arrives", "stay_leaves", "stay_place", "stay_equipment", "words",
  "source", "cancelled_on",
] as const;

function touchesNow(rows: Array<PlannedActivityRow | null>, today: string): boolean {
  const tomorrow = shift(today, 1);
  return rows.some((row) => {
    if (!row) return false;
    const from = row.stay_start && row.stay_start < row.start_date ? row.stay_start : row.start_date;
    const to = row.stay_end && row.stay_end > row.end_date ? row.stay_end : row.end_date;
    return from <= tomorrow && to >= today;
  });
}

/** The session the week lays on today, or null: a plan for later in the week can move it. */
function laidToday(today: string): number | null {
  try {
    return calendarDayRead(today)?.kind === "lift" ? (strengthPlanDayOn(today)?.day_number ?? null) : null;
  } catch {
    return null;
  }
}

/** A card made for another day of the week goes, while nothing has been lived on it. */
function letGoOfCard(today: string): void {
  try {
    const card = getActiveDailySession(today) as { id: number; source?: string } | null;
    if (card?.source === "adaptive_plan") discardDailySession({ date: today, expected_active_id: Number(card.id) });
  } catch {
    /* a card already begun is theirs */
  }
}

/** Store it, bring its trip along, and let go of what was read from the old row. */
function store(id: number | null, next: Omit<PlannedActivityRow, "id" | "created_at" | "updated_at" | "trip_event_id">, today: string): PlannedActivityRow {
  const before = id ? getPlannedActivityRow(id) : null;
  const laid = laidToday(today);
  const values = COLUMNS.map((c) => (next as any)[c] ?? null);
  let rowId = id ?? 0;
  if (id) db.prepare(`UPDATE planned_activities SET ${COLUMNS.map((c) => `${c} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`).run(...values, id);
  else
    rowId = Number(
      db.prepare(`INSERT INTO planned_activities (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})`).run(...values).lastInsertRowid
    );
  const written = getPlannedActivityRow(rowId)!;
  syncTrip(written, before, today);
  const row = getPlannedActivityRow(rowId)!;
  bumpTrainingDataVersion();
  const moved = laidToday(today) !== laid;
  if (moved) letGoOfCard(today);
  if (moved || touchesNow([before, row], today)) invalidateDayRead(today);
  return row;
}

function record(title: string, explanation: string, ctx: PlannedActivityContext, today: string, payload: PlannedActivityRollback): number | null {
  const at = new Date().toISOString();
  const { decision } = recordDecision({
    effective_date: today,
    kind: "training_structure",
    domain: "training",
    summary: title,
    rationale: "Your word, recorded as said. No lift, set or load is rewritten.",
    source: ctx.source ?? "chat",
    source_ref_type: null,
    source_ref_key: null,
    status: "applied",
    autonomy_tier: "observe",
    risk_class: "low",
    reversible: true,
    // Each thing they say is an entry of its own, the same plan made again after an Undo too.
    input_fingerprint: `planned_activity:${randomUUID()}`,
    context: { stated_by_athlete: true, stated_kind: "planned_activity", words: text(ctx.words, 240) },
    action: { kind: "stated_planned_activity", title, user_explanation: explanation, stated_at: at },
    specialist: null,
    applied_at: at,
    reverted_at: null,
    superseded_by: null,
    evaluator_version: null,
  });
  if (decision.id) saveBrainRollback(decision.id, "planned_activity", payload);
  return decision.id ?? null;
}

const todayOf = (ctx: PlannedActivityContext): string => isoDate(ctx.today) ?? localDateISO();

/** The fields besides the dates, laid over what is already stored. Only what was said moves. */
function fieldsOf(input: PlannedActivityInput, words: string | null, base: Said | null, shape: PlannedShape, days: number): Omit<Said, "planned_on" | "shape" | "sport" | "start_date" | "end_date" | "stay_start" | "stay_end" | "cancelled_on"> {
  const has = (key: keyof PlannedActivityInput) => input[key] !== undefined;
  const keep = <T>(key: keyof PlannedActivityInput, value: T, stored: T | null | undefined): T | null => (has(key) ? value : (stored ?? null));
  const most = shape === "loose" ? 31 : days;
  let max = keep("count_max", count(input.count_max, most), base?.count_max);
  let min = keep("count_min", count(input.count_min, most), base?.count_min);
  if (has("count_min") && !has("count_max") && max != null && min != null && min > max) max = min;
  if (max == null && min != null) max = shape === "loose" ? min : most;
  if (min != null && max != null && min > max) [min, max] = [max, min];
  if (shape === "day" || (shape === "span" && min === days)) [min, max] = [null, null];
  // Read only beside a stay: "leaving work in the morning" says nothing about one.
  const times = input.stay || (!base && input.away) ? stayTimesSaid(words) : { arrives: null, leaves: null };
  const maybe = has("maybe") ? (input.maybe === true ? 1 : 0) : (base?.maybe ?? 0);
  return {
    title: keep("title", text(input.title, 80), base?.title),
    count_min: min,
    count_max: max,
    prefer: shape === "loose" ? keep("prefer", oneOf(input.prefer, ["weekend", "weekdays"] as const), base?.prefer) : null,
    effort: keep("effort", oneOf<PlannedEffort>(input.effort, ["easy", "usual", "hard"]), base?.effort),
    minutes: keep("minutes", count(input.minutes, 1440), base?.minutes),
    region: keep("region", oneOf<PlannedRegion>(input.region, ["legs", "pull", "whole"]), base?.region),
    maybe,
    maybe_reason: maybe ? keep("maybe_reason", text(input.maybe_reason, 60), base?.maybe_reason) : null,
    // Their own words before a reading of them; a time nobody said is never filled in.
    stay_arrives: times.arrives ?? stayTime(input.stay?.arrives) ?? base?.stay_arrives ?? null,
    stay_leaves: times.leaves ?? stayTime(input.stay?.leaves) ?? base?.stay_leaves ?? null,
    stay_place: input.stay?.place !== undefined ? text(input.stay?.place, 80) : (base?.stay_place ?? null),
    stay_equipment: input.stay?.equipment !== undefined ? text(input.stay?.equipment, 240) : (base?.stay_equipment ?? null),
  };
}

const COMPARED = COLUMNS.filter((c) => c !== "words" && c !== "source" && c !== "planned_on");
const same = (a: any, b: any, columns: readonly string[] = COMPARED): boolean => columns.every((c) => (a[c] ?? null) === (b[c] ?? null));

const sameSportWord = (a: string, b: string): boolean => {
  const [fa, fb] = [activityLoadFamily(a), activityLoadFamily(b)];
  return fa.known || fb.known ? fa.family === fb.family : a.trim().toLowerCase() === b.trim().toLowerCase();
};

/** "We're going skiing on the 9th." */
export function planActivity(input: PlannedActivityInput, ctx: PlannedActivityContext = {}): PlannedActivityResult {
  const today = todayOf(ctx);
  const words = text(ctx.words, 500);
  const sport = text(input.sport, 60);
  if (!sport) return refuse("Tell me what it is and which day, and I'll put it down.");
  const dates = resolveDates(input, words, today);
  if (typeof dates === "string") return refuse(dates);
  const shape: PlannedShape = input.shape === "loose" ? "loose" : dates.start === dates.end ? "day" : "span";

  // The same thing said twice is one plan. A single day of a sport already inside a longer
  // stretch of it adds nothing; anything else said about those days is a change to them.
  const overlap = plannedActivities(dates.start, dates.end, today).filter(
    (p) => !p.cancelled_on && (p.shape === "loose") === (shape === "loose") && sameSportWord(p.sport, sport)
  );
  const standing = overlap[0];
  if (standing) {
    if (shape === "day" && standing.shape === "span")
      return {
        ok: true,
        outcome: "inside",
        decision_id: null,
        planned: standing,
        sentence: `${nearDateWords(dates.start, today)} is already inside ${standing.title ? `"${standing.title}"` : `your ${plannedName({ ...standing } as any).toLowerCase()}`} (${daysWords(standing.start_date, standing.end_date, today)}).`,
      };
    return write(standing.id, input, withStay(dates, getPlannedActivityRow(standing.id)!), shape, ctx, today, words);
  }

  return withSqliteSavepoint("plan_activity", () => {
    const row = store(
      null,
      {
        planned_on: today,
        shape,
        sport,
        start_date: dates.start,
        end_date: dates.end,
        stay_start: dates.stay?.start ?? null,
        stay_end: dates.stay?.end ?? null,
        cancelled_on: null,
        words,
        source: ctx.source ?? "chat",
        ...fieldsOf(input, words, null, shape, spanDays(dates.start, dates.end)),
      },
      today
    );
    return done(row, null, "planned", dates.took, ctx, today);
  });
}

function done(row: PlannedActivityRow, previous: PlannedActivityRow | null, outcome: "planned" | "changed", took: boolean, ctx: PlannedActivityContext, today: string): PlannedActivityResult {
  const settledNow = !!previous?.maybe && !row.maybe;
  const lines = settledNow
    ? [`It's on: ${plannedName(row)}, ${daysWords(row.start_date, row.end_date, today)}.`, ...plannedWeekWords(getPlannedActivity(row.id, today)!, today)]
    : [describe(row, today, took)];
  const noTrip = noTripWords(row);
  if (noTrip) lines.push(noTrip);
  const race = raceBeside(row, today);
  if (race) lines.push(race);
  const title = `${plannedName(row)} ${settledNow ? "is on" : outcome === "planned" ? "planned" : "changed"}: ${daysWords(row.start_date, row.end_date, today)}${row.maybe ? `, ${maybeWords(row.maybe_reason)}` : ""}`;
  const decision_id = record(title, lines.join(" "), ctx, today, { version: 1, applied: row, previous });
  return { ok: true, outcome, decision_id, sentence: lines.join(" "), planned: getPlannedActivity(row.id, today)! };
}

/** New days keep the stay they had: still inside it, or moved along with it. */
function withStay(dates: Dates, row: PlannedActivityRow): Dates {
  if (dates.stay || !row.stay_start || !row.stay_end) return dates;
  const by = dates.start >= row.stay_start && dates.end <= row.stay_end ? 0 : (daysBetweenISO(dates.start, row.start_date) ?? 0);
  const [from, to] = [shift(row.stay_start, by), shift(row.stay_end, by)];
  return { ...dates, stay: { start: from < dates.start ? from : dates.start, end: to > dates.end ? to : dates.end } };
}

/** One change to a stored row, with its ledger entry. */
function write(id: number, input: PlannedActivityInput, dates: Dates, shape: PlannedShape, ctx: PlannedActivityContext, today: string, words: string | null): PlannedActivityResult {
  const previous = getPlannedActivityRow(id)!;
  const moved = dates.start !== previous.start_date || dates.end !== previous.end_date;
  const sport = text(input.sport, 60) ?? previous.sport;
  const next = {
    ...previous,
    ...fieldsOf(input, words, previous, shape, spanDays(dates.start, dates.end)),
    // Knowing it is on is not new information about when it is.
    planned_on: moved || !sameSportWord(sport, previous.sport) ? today : previous.planned_on,
    shape,
    sport,
    start_date: dates.start,
    end_date: dates.end,
    stay_start: dates.stay?.start ?? null,
    stay_end: dates.stay?.end ?? null,
    // The sentence that made the plan stays; what they said later is in the ledger.
    words: previous.words ?? words,
    source: ctx.source ?? previous.source,
  };
  if (same(previous, next))
    return { ok: true, outcome: "unchanged", decision_id: null, planned: getPlannedActivity(id, today)!, sentence: `That is how I have it: ${describe(previous, today, false)}` };
  return withSqliteSavepoint("change_planned_activity", () => done(store(id, next, today), previous, "changed", dates.took, ctx, today));
}

// ---------- which one they mean ----------

type Found = { row: PlannedActivity } | { error: string; not_found?: true };

function find(match: PlannedActivityMatch, today: string, prefer: (p: PlannedActivity) => boolean = () => true): Found {
  if (match.id != null) {
    const row = getPlannedActivity(Number(match.id), today);
    if (row && !row.cancelled_on) return { row };
    return { error: row ? "That one is already called off." : "I don't have that one planned.", not_found: true };
  }
  const date = isoDate(match.date);
  const sport = text(match.sport, 60);
  const holds = (p: PlannedActivity, d: string) => (p.start_date <= d && p.end_date >= d) || (!!p.stay && p.stay.start <= d && p.stay.end >= d);
  const said = (p: PlannedActivity) =>
    !sport || sameSportWord(p.sport, sport) || `${p.title ?? ""} ${p.sport} ${p.stay?.place ?? ""}`.toLowerCase().includes(sport.toLowerCase());
  const open = plannedActivities(today, shift(today, 400), today).filter((p) => !p.cancelled_on);
  let found = open.filter((p) => said(p) && (!date || holds(p, date)));
  if (!found.length) return { error: sport || date ? `I don't have ${sport ? `any ${sport}` : "anything"} planned${date ? ` on ${nearDateWords(date, today)}` : ""}.` : "Nothing like that is planned.", not_found: true };
  // "The ski week" is the week, not the single ski day before it.
  const named = sport ? found.filter((p) => `${p.title ?? ""} ${plannedName(p)} ${p.sport}`.toLowerCase().includes(sport.toLowerCase())) : [];
  for (const some of [named, found.filter(prefer)]) {
    const kept = found.filter((p) => some.includes(p));
    if (kept.length) found = kept;
  }
  const nearest = found.filter((p) => p.start_date === found[0].start_date);
  if (nearest.length > 1)
    return { error: `Which one do you mean: ${nearest.map((p) => p.label.toLowerCase()).join(" or ")}?` };
  return { row: nearest[0] };
}

/** "Move the ski week to the 22nd", "three to five of those days", "it's on". */
export function changePlannedActivity(match: PlannedActivityMatch, input: PlannedActivityInput, ctx: PlannedActivityContext = {}): PlannedActivityResult {
  const today = todayOf(ctx);
  const words = text(ctx.words, 500);
  const found = find(match, today, (p) => input.maybe !== false || !p.firm);
  if ("error" in found) return { ok: false, ...found };
  const row = getPlannedActivityRow(found.row.id)!;
  const stored: Dates = {
    start: row.start_date,
    end: row.end_date,
    stay: row.stay_start && row.stay_end ? { start: row.stay_start, end: row.stay_end } : null,
    took: false,
  };
  let dates = stored;
  const start = isoDate(input.start_date);
  const end = isoDate(input.end_date);
  if (start || end || input.stay?.from || input.stay?.to) {
    const length = spanDays(row.start_date, row.end_date) - 1;
    const asked: PlannedActivityInput =
      start || end
        ? {
            ...input,
            start_date: start ?? row.start_date,
            end_date: end ?? (start ? shift(start, length) : row.end_date),
            away: false,
            stay: input.stay?.from || input.stay?.to ? input.stay : null,
          }
        : { ...input, start_date: null, end_date: null };
    const resolved = resolveDates(asked, words, today);
    if (typeof resolved === "string") return refuse(resolved);
    dates = withStay(resolved, row);
  }
  if (input.away === false) dates = { ...dates, stay: null };
  else if ((input.away || input.stay) && !dates.stay) dates = { ...dates, stay: { start: dates.start, end: dates.end } };
  const loose = input.shape ? input.shape === "loose" : row.shape === "loose" && !(start && (!end || end === start));
  const shape: PlannedShape = loose ? "loose" : dates.start === dates.end ? "day" : "span";
  return write(row.id, input, dates, shape, ctx, today, words);
}

/**
 * "It's off." Everything from today on reads as if it had never been planned; the days
 * already lived keep reading as they were. `date` calls off one day of a longer stretch.
 */
export function cancelPlannedActivity(match: PlannedActivityMatch, one: string | null | undefined, ctx: PlannedActivityContext = {}): PlannedActivityResult {
  const today = todayOf(ctx);
  const day = isoDate(one);
  if (one && !day) return refuse("I couldn't read that date, so nothing is called off. Which day is it?");
  const found = find(match.id != null || match.sport || match.date || !day ? match : { date: day }, today);
  if ("error" in found) return { ok: false, ...found };
  const previous = getPlannedActivityRow(found.row.id)!;
  if (previous.end_date < today && !(previous.stay_end && previous.stay_end >= today)) return refuse("That is already behind you, so there is nothing to call off.");
  if (day && previous.shape === "span") return cancelOneDay(previous, day, ctx, today);

  // A day already spent on it stays theirs; the calling off begins after it.
  const from = found.row.logged_dates.includes(today) ? shift(today, 1) : today;
  return withSqliteSavepoint("cancel_planned_activity", () => {
    const row = store(previous.id, { ...previous, cancelled_on: from }, today);
    const name = plannedName(previous);
    const be = /days$/i.test(name) ? "are" : "is";
    const partWay = from > previous.start_date;
    const sentence = partWay
      ? `${name} ${be} off from ${dateWords(from, today, "relative")}. The days ahead are your ordinary ones again.`
      : `${name} ${be} off. ${previous.start_date === previous.end_date ? `${nearDateWords(previous.start_date, today)} is an ordinary day again.` : "Those days are your ordinary ones again."}`;
    const decision_id = record(`${name} called off: ${daysWords(previous.start_date, previous.end_date, today)}`, sentence, ctx, today, { version: 1, applied: row, previous });
    return { ok: true, outcome: "called_off", decision_id, sentence, planned: getPlannedActivity(row.id, today)! };
  });
}

function cancelOneDay(previous: PlannedActivityRow, day: string, ctx: PlannedActivityContext, today: string): PlannedActivityResult {
  if (day < previous.start_date || day > previous.end_date) return refuse(`${nearDateWords(day, today)} isn't one of those days, so nothing changed.`);
  if (day < today) return refuse(`${nearDateWords(day, today)} is already behind you, so nothing changed.`);
  const days = spanDays(previous.start_date, previous.end_date);
  const next = { ...previous };
  if (day === previous.start_date) next.start_date = shift(day, 1);
  else if (day === previous.end_date) next.end_date = shift(day, -1);
  else {
    next.count_max = Math.max(1, (previous.count_max ?? days) - 1);
    next.count_min = Math.min(previous.count_min ?? next.count_max, next.count_max);
  }
  if (next.start_date === next.end_date) next.shape = "day";
  const left = spanDays(next.start_date, next.end_date);
  if (next.shape === "day" || (next.count_min ?? 0) > left) [next.count_min, next.count_max] = [null, null];
  else if (next.count_max != null && next.count_max > left) next.count_max = left;
  return withSqliteSavepoint("cancel_planned_day", () => {
    const row = store(previous.id, next, today);
    const sentence = `Not ${nearDateWords(day, today)}, then. ${describe(row, today, false)}`;
    const decision_id = record(`${plannedName(row)}: not ${nearDateWords(day, today)}`, sentence, ctx, today, { version: 1, applied: row, previous });
    return { ok: true, outcome: "changed", decision_id, sentence, planned: getPlannedActivity(row.id, today)! };
  });
}

/** Take one statement back. A newer one about the same plan wins. */
export function revertPlannedActivity(payload: PlannedActivityRollback, today: string = localDateISO()): void {
  const { applied, previous } = payload;
  const stored = applied?.id ? getPlannedActivityRow(applied.id) : null;
  if (!stored || !same(stored, applied, COLUMNS)) throw new UndoRefusal("You've said something newer about that since, so it stays as it is.");
  const back = previous ?? { ...applied, cancelled_on: today < applied.start_date ? today : applied.start_date };
  store(stored.id, back, today);
}
