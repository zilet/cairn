/**
 * WHAT THEY PLAN TO DO BESIDES THE PLAN — the reads. A row holds an intention and nothing
 * else: which load family it is, whether it happened and whether it counts are derived here,
 * every time, so a late sync or a new log can never leave a stale answer.
 *
 * ONE FILTER decides what still stands (`standing`): from the day it was called off a row
 * reads exactly as if it had never been planned, while the days lived before then keep
 * reading as they stood. Every consumer goes through `plannedActivities`; none reads the
 * table itself.
 *
 * Writes: src/domain/training/planned-activity.ts.
 */
import type {
  PlannedActivity,
  PlannedEffort,
  PlannedRegion,
  PlannedShape,
  PlannedStatus,
} from "../contracts/planned-activity.js";
import { db } from "../db.js";
import { addDaysISO, daysBetweenISO } from "../lib/dates.js";
import {
  activityLoadFamily,
  familyRegion,
  isStrengthActivityType,
  type LoadFamily,
  loadFamilyNoun,
  walkOrHikeWord,
} from "./endurance-sports.js";
import { copyDeep, requestMemo } from "./request-memo.js";
import { localDateISO } from "./shared.js";

export interface PlannedActivityRow {
  id: number;
  created_at: string | null;
  updated_at: string | null;
  planned_on: string;
  shape: PlannedShape;
  sport: string;
  title: string | null;
  start_date: string;
  end_date: string;
  count_min: number | null;
  count_max: number | null;
  prefer: "weekend" | "weekdays" | null;
  effort: PlannedEffort | null;
  minutes: number | null;
  region: PlannedRegion | null;
  maybe: number;
  maybe_reason: string | null;
  stay_start: string | null;
  stay_end: string | null;
  stay_arrives: string | null;
  stay_leaves: string | null;
  stay_place: string | null;
  stay_equipment: string | null;
  trip_event_id: number | null;
  words: string | null;
  source: string | null;
  cancelled_on: string | null;
}

// ---------- the sport, read off their word ----------

export function plannedFamily(row: Pick<PlannedActivityRow, "sport">): LoadFamily {
  return activityLoadFamily(row.sport).family;
}

const SHORT: Partial<Record<LoadFamily, string>> = { ski: "Ski", ride: "Ride", swim: "Swim", run: "Run", row: "Row" };
const capital = (text: string) => (text ? text[0].toUpperCase() + text.slice(1) : text);

/** The short name a day or a week of it takes: "Ski", "Ride", "Hike"; their own word for any other sport. */
export function plannedSportName(sport: string): string {
  const word = sport.trim();
  const { family } = activityLoadFamily(word);
  if (family === "walk") {
    const own = walkOrHikeWord(word);
    return own ? capital(own) : capital(word.toLowerCase());
  }
  return SHORT[family] ?? capital((loadFamilyNoun(word) ?? word).toLowerCase());
}

const COUNT_WORDS = ["", "a", "two", "three", "four", "five", "six", "seven"];
const countWord = (n: number) => COUNT_WORDS[n] ?? String(n);

/** "if there's snow": the condition in their word, or none named. */
export function maybeWords(reason: string | null | undefined): string {
  const said = String(reason ?? "").toLowerCase();
  if (/\bsnow/.test(said)) return "if there's snow";
  if (/weather|rain|wind|storm|heat|cold|forecast/.test(said)) return "if the weather holds";
  return "if it goes ahead";
}

/** Its name with nothing about certainty: "Ski week with the family", "Ski days", "A ride or two". */
export function plannedName(row: Pick<PlannedActivityRow, "title" | "sport" | "shape" | "start_date" | "end_date" | "count_min" | "count_max">): string {
  if (row.title) return row.title;
  const name = plannedSportName(row.sport);
  if (row.shape === "loose") {
    const min = row.count_min ?? row.count_max;
    const max = row.count_max ?? row.count_min;
    const countable = /^(?:Ride|Swim|Run|Row|Hike|Walk)$/.test(name);
    if (!min || !max || !countable) return name === "Ski" ? "Skiing" : name;
    const noun = name.toLowerCase();
    if (max === 1) return `A ${noun}`;
    if (min === 1 && max === 2) return `A ${noun} or two`;
    return min === max ? `${capital(countWord(min))} ${noun}s` : `${capital(countWord(min))} to ${countWord(max)} ${noun}s`;
  }
  if (row.shape === "day") return `${name} day`;
  const days = (daysBetweenISO(row.end_date, row.start_date) ?? 0) + 1;
  return days >= 5 && days <= 8 ? `${name} week` : `${name} days`;
}

/** A day that may be called off, with what it holds otherwise: "Ski day if there's snow. If not, Upper." */
export function maybeDayLine(plan: { sport: string; maybe_reason: string | null }, otherwise: string | null): string {
  const lead = `${plannedSportName(plan.sport)} day ${maybeWords(plan.maybe_reason)}.`;
  return otherwise ? `${lead} If not, ${otherwise}.` : lead;
}

/** Today's own line for a day that may be called off, beside what it holds. Null when nothing hangs open on it. */
export function maybeDayNote(date: string, otherwise: string | null): { id: number; text: string } | null {
  try {
    const open = plannedActivities(date, date, date).find((p) => p.shape !== "loose" && !p.firm);
    return open ? { id: open.id, text: maybeDayLine(open, otherwise) } : null;
  } catch {
    return null;
  }
}

// ---------- what the log says about it ----------

interface LoggedOuting {
  id: number;
  date: string;
  family: LoadFamily;
  known: boolean;
  text: string;
  stroll: boolean;
}

/** The outings logged on [from, to]. A lift is a session, never one of these. */
function outingsIn(from: string, to: string): LoggedOuting[] {
  const rows = db
    .prepare(`SELECT id, date, type, raw_text FROM activities WHERE date >= ? AND date <= ? ORDER BY date, id`)
    .all(from, to) as Array<{ id: number; date: string; type: string | null; raw_text: string | null }>;
  return rows
    .filter((r) => !isStrengthActivityType(r.type, r.raw_text))
    .map((r) => {
      const read = activityLoadFamily(r.type, r.raw_text);
      const stroll = read.family === "walk" && walkOrHikeWord(r.type, r.raw_text) !== "hike";
      return { id: Number(r.id), date: r.date, family: read.family, known: read.known, text: `${r.type ?? ""} ${r.raw_text ?? ""}`.toLowerCase(), stroll };
    });
}

const ON_SNOW: ReadonlySet<string> = new Set(["ski", "snow"]);

/** Is this outing the planned sport itself? Skis and boards are one day on snow. */
function sameSport(row: Pick<PlannedActivityRow, "sport">, outing: LoggedOuting): boolean {
  const own = activityLoadFamily(row.sport);
  if (own.known) {
    if (outing.family === own.family) return own.family !== "walk" || walkOrHikeWord(row.sport) !== "hike" || !outing.stroll;
    return ON_SNOW.has(own.family) && ON_SNOW.has(outing.family);
  }
  return !outing.known || outing.text.includes(row.sport.trim().toLowerCase());
}

/** Another sport that asks the same of the body: the day happened, differently. */
function sameRegion(row: PlannedActivityRow, outing: LoggedOuting): boolean {
  const region = row.region ?? familyRegion(plannedFamily(row));
  return !!region && !outing.stroll && familyRegion(outing.family) === region;
}

/** Was `date` seen at all: a wearable's day, or anything else on the record? */
function daySeen(date: string): boolean {
  return !!db
    .prepare(
      `SELECT 1 WHERE EXISTS (SELECT 1 FROM garmin_daily_metrics WHERE date = ?1)
          OR EXISTS (SELECT 1 FROM daily_metrics WHERE date = ?1)
          OR EXISTS (SELECT 1 FROM activities WHERE date = ?1)
          OR EXISTS (SELECT 1 FROM food_notes WHERE date = ?1)
          OR EXISTS (SELECT 1 FROM checkins WHERE date = ?1)
          OR EXISTS (SELECT 1 FROM bodyweight_log WHERE date = ?1)
          OR EXISTS (SELECT 1 FROM sessions s JOIN logged_sets l ON l.session_id = s.id WHERE s.date = ?1)`
    )
    .get(date);
}

export function datesOf(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d: string | null = from; d && d <= to; d = addDaysISO(d, 1)) out.push(d);
  return out;
}

const uniqueDates = (outings: LoggedOuting[]) => [...new Set(outings.map((o) => o.date))].sort();

/** The status and what settled it. Pure over the rows it is handed and the log. */
function settle(row: PlannedActivityRow, today: string, siblings: readonly PlannedActivityRow[]): { status: PlannedStatus; logged: string[] } {
  const near = outingsIn(addDaysISO(row.start_date, -2)!, addDaysISO(row.end_date, 2)!);
  const inside = near.filter((o) => o.date >= row.start_date && o.date <= row.end_date);
  const logged = uniqueDates(inside.filter((o) => sameSport(row, o)));
  const settled = logged.length ? logged : uniqueDates(inside.filter((o) => sameRegion(row, o)));
  const answer = (status: PlannedStatus) => ({ status, logged });
  if (row.cancelled_on) return answer("called_off");
  const over = today > row.end_date;
  if (row.shape === "loose") {
    if (settled.length >= Math.max(1, row.count_min ?? 1)) return answer("done");
  } else if (settled.length && (over || row.shape === "day" || settled.includes(row.end_date))) return answer("done");
  if (today < row.start_date) return answer("ahead");
  if (!over) return answer("on");
  if (row.shape === "day") {
    // A day of the same sport that is planned in its own right is not this one, moved.
    const taken = (date: string) =>
      siblings.some((s) => s.id !== row.id && plannedFamily(s) === plannedFamily(row) && s.start_date <= date && s.end_date >= date);
    if (near.some((o) => sameSport(row, o) && !taken(o.date))) return answer("moved");
  }
  if (settled.length) return answer("done");
  return answer(datesOf(row.start_date, row.end_date).every(daySeen) ? "quiet" : "on");
}

export function plannedStatus(row: PlannedActivityRow, today: string = localDateISO()): PlannedStatus {
  return settle(row, today, []).status;
}

// ---------- the rows ----------

export function getPlannedActivityRow(id: number): PlannedActivityRow | null {
  return (db.prepare(`SELECT * FROM planned_activities WHERE id = ?`).get(Number(id)) as unknown as PlannedActivityRow) ?? null;
}

/**
 * THE FILTER. A row called off keeps only the days lived before then; one called off before
 * its first day is not there at all.
 */
function standing(row: PlannedActivityRow): (PlannedActivityRow & { meant_end?: string }) | null {
  if (!row.cancelled_on) return row;
  if (row.cancelled_on <= row.start_date) return null;
  const last = addDaysISO(row.cancelled_on, -1)!;
  return last < row.end_date ? { ...row, end_date: last, meant_end: row.end_date } : row;
}

function hydrate(row: PlannedActivityRow & { meant_end?: string }, today: string, siblings: readonly PlannedActivityRow[]): PlannedActivity {
  const { status, logged } = settle(row, today, siblings);
  const firm = !row.maybe || logged.length > 0;
  const name = plannedName(row);
  return {
    id: row.id,
    shape: row.shape,
    sport: row.sport,
    label: firm ? name : `${name.replace(/^(\S+) (?:days?|week)$/, "$1")}, ${maybeWords(row.maybe_reason)}`,
    title: row.title,
    start_date: row.start_date,
    end_date: row.end_date,
    ...(row.meant_end ? { meant_end: row.meant_end } : {}),
    count_min: row.count_min,
    count_max: row.count_max,
    prefer: row.prefer,
    effort: row.effort,
    minutes: row.minutes,
    region: row.region,
    maybe: !!row.maybe,
    maybe_reason: row.maybe_reason,
    firm,
    status,
    logged_dates: logged,
    stay: row.stay_start && row.stay_end ? { start: row.stay_start, end: row.stay_end, arrives: row.stay_arrives, leaves: row.stay_leaves, place: row.stay_place, equipment: row.stay_equipment } : null,
    trip_event_id: row.trip_event_id,
    since: row.planned_on,
    words: row.words,
    source: row.source,
    cancelled_on: row.cancelled_on,
  };
}

export function getPlannedActivity(id: number, today: string = localDateISO()): PlannedActivity | null {
  const row = getPlannedActivityRow(id);
  return row ? hydrate(row, today, []) : null;
}

/** Everything planned that still stands on any day of [from, to], soonest first. */
export function plannedActivities(from: string, to: string, today: string = localDateISO()): PlannedActivity[] {
  return requestMemo(
    `planned_activities:${from}:${to}:${today}`,
    () => {
      const rows = (
        db
          .prepare(`SELECT * FROM planned_activities WHERE start_date <= ? AND end_date >= ? ORDER BY start_date, id`)
          .all(addDaysISO(to, 2)!, addDaysISO(from, -2)!) as unknown as PlannedActivityRow[]
      ).flatMap((row) => standing(row) ?? []);
      return rows
        .filter((row) => row.start_date <= to && row.end_date >= from)
        .map((row) => ({ ...hydrate({ ...row, cancelled_on: null }, today, rows), cancelled_on: row.cancelled_on }));
    },
    copyDeep
  );
}

export const PLANNED_AHEAD_DAYS = 56;
const PLANNED_FOR_COACH_MAX = 6;

/** What the coach is told: the next eight weeks, at most six. Null when nothing is planned. */
export function plannedActivitiesForCoach(today: string = localDateISO()): Array<Record<string, unknown>> | null {
  const rows = plannedActivities(today, addDaysISO(today, PLANNED_AHEAD_DAYS)!, today).slice(0, PLANNED_FOR_COACH_MAX);
  if (!rows.length) return null;
  return rows.map((row) => ({
    id: row.id,
    what: row.label,
    sport: row.sport,
    shape: row.shape,
    from: row.start_date,
    to: row.end_date,
    status: row.status,
    firm: row.firm,
    ...(row.maybe && !row.firm ? { may_be_called_off: row.maybe_reason ?? true } : {}),
    ...(row.count_max ? { days_or_outings: [row.count_min ?? row.count_max, row.count_max] } : {}),
    ...(row.effort ? { effort: row.effort } : {}),
    ...(row.minutes ? { minutes: row.minutes } : {}),
    ...(row.prefer ? { prefer: row.prefer } : {}),
    ...(row.stay ? { away: row.stay } : {}),
    ...(row.logged_dates.length ? { logged_on: row.logged_dates } : {}),
  }));
}

/** The outings logged on `date` that are the sport they had planned for it. A run is judged as a run. */
export function plannedOutingIds(date: string): number[] {
  try {
    const rows = plannedActivities(date, date);
    if (!rows.length) return [];
    return outingsIn(date, date)
      .filter((o) => o.family !== "run" && rows.some((row) => sameSport(row, o)))
      .map((o) => o.id);
  } catch {
    return [];
  }
}
