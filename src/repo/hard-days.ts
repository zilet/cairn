/**
 * THE DAYS THAT ASK HARD WORK OF THE BODY BESIDES THE PLAN: the recurring ones
 * (cross-training-day.ts `hardCrossTrainingDays`, a weekday) and the ones they said they plan
 * (planned-activity.ts, a date), merged. The lifting week places its days around this one read,
 * the stress budget eases an eve by it, and a moved session names it.
 *
 * A dated day is never a weekday that wraps: the eve of a planned Monday is the Sunday before
 * it, in the week before, and nothing about the Sunday after.
 */
import type { PlannedActivity } from "../contracts/planned-activity.js";
import { addDaysISO, daysBetweenISO, mondayOf } from "../lib/dates.js";
import { crossTrainingDayName, type CrossTrainingRegion, hardCrossTrainingDays } from "./cross-training-day.js";
import { familyRegion, loadFamilyNoun, walkOrHikeWord } from "./endurance-sports.js";
import { datesOf, plannedActivities, plannedFamily, plannedSportName } from "./planned-activity.js";
import { isoDow } from "./profile.js";

/** A longer stretch than this is a season, not a plan: the days after it read as usual days. */
export const PLANNED_EFFECT_DAYS = 14;
/** From this many days on, heavy legs end two days before the first of them rather than one. */
const LONG_SPAN_DAYS = 3;
/** A walk said to last this long is a hike in all but name. */
const LONG_WALK_MIN = 90;

/** What a hard day means for the weekdays of ONE week (0 = Sunday). */
export interface HardDayPlace {
  region: CrossTrainingRegion;
  noun: string;
  /** The day it was said; null for a habit read off the log. */
  since: string | null;
  planned_id: number | null;
  /** The weekdays it is on. */
  on: number[];
  /** The day before it begins. */
  eve: number[];
  /** Two days before three or more in a row. */
  ahead: number[];
  /** The day after it ends. */
  after: number[];
  /** The day after two or more they counted on: heavy legs keep off it before any weekly habit. */
  held: number[];
  /** The eves the stress budget eases when a heavy day has to stay on one; a maybe eases none. */
  eased: number[];
}

export interface PlannedHardDay {
  date: string;
  regions: CrossTrainingRegion[];
  noun: string;
  since: string;
  planned_id: number;
  /** Counted on. A maybe may move a day, and never takes one or trims one. */
  firm: boolean;
  /** How many of its days they expect to be out. */
  active: number;
  /** The first and last of its days. */
  first: string;
  last: string;
  /** The last day it was laid out with, when it was called off part way. */
  meant: string;
}

function regionsOf(row: PlannedActivity): CrossTrainingRegion[] {
  if (row.region) return row.region === "whole" ? ["legs", "pull"] : [row.region];
  const region = familyRegion(plannedFamily(row));
  return region ? [region] : [];
}

function nounOf(row: PlannedActivity): string {
  const family = plannedFamily(row);
  if (family === "ski") return "ski day";
  if (family === "walk") return walkOrHikeWord(row.sport) ?? "hike";
  return loadFamilyNoun(row.sport) ?? row.sport.toLowerCase();
}

/** Hard work, by the tests a recurring day passes: it loads a region, and it is no stroll. */
function isHard(row: PlannedActivity): boolean {
  if (row.shape === "loose" || row.effort === "easy" || !regionsOf(row).length) return false;
  if (plannedFamily(row) !== "walk" || row.region) return true;
  return walkOrHikeWord(row.sport) === "hike" || (row.minutes ?? 0) >= LONG_WALK_MIN;
}

/** The planned days on [from, to] that ask hard work of the body, one entry per row and date. */
export function plannedHardDays(from: string, to: string): PlannedHardDay[] {
  let rows: PlannedActivity[] = [];
  try {
    rows = plannedActivities(from, to);
  } catch {
    return []; // a plan we cannot read is a plan we do not have
  }
  return rows.filter(isHard).flatMap((row) => {
    const longest = addDaysISO(row.start_date, PLANNED_EFFECT_DAYS - 1)!;
    const last = row.end_date < longest ? row.end_date : longest;
    const meant = row.meant_end ?? row.end_date;
    const entry = { regions: regionsOf(row), noun: nounOf(row), since: row.since, planned_id: row.id, firm: row.firm, active: row.count_max ?? Number.POSITIVE_INFINITY, first: row.start_date, last, meant: meant < longest ? meant : longest };
    return datesOf(row.start_date > from ? row.start_date : from, last < to ? last : to).map((date) => ({ date, ...entry }));
  });
}

/** The planned hard day on `date`, a certain one before a maybe; null when it is an ordinary day. */
export function plannedHardDayOn(date: string): PlannedHardDay | null {
  const days = plannedHardDays(date, date);
  return days.find((day) => day.firm) ?? days[0] ?? null;
}

/** The planned activity a date belongs to: certain, and hard. No lift is asked for on it. */
export function plannedDayTaken(date: string): PlannedHardDay | null {
  const day = plannedHardDayOn(date);
  return day?.firm ? day : null;
}

/** "Ski day": a date they are counting on being out on, by its own name; null on any other. */
export function plannedDayName(date: string): string | null {
  const row = plannedActivities(date, date).find((p) => p.firm && p.shape !== "loose" && p.status !== "quiet");
  return row ? `${plannedSportName(row.sport)} day` : null;
}

/** What a date with no lift and no run is called: the planned day first, then the usual one; null for a rest day. */
export function dayOffName(date: string): string | null {
  try {
    return plannedDayName(date) ?? crossTrainingDayName(date);
  } catch {
    return null;
  }
}

/** Days in a row on the legs after which the first heavy leg day waits. */
const HELD_SPAN_DAYS = 2;

/** Two or more days they counted on, loading the legs, that end inside `date`'s week before it. */
function afterLongSpan(date: string): boolean {
  const monday = mondayOf(date);
  return (
    !!monday &&
    monday < date &&
    plannedHardDays(monday, addDaysISO(date, -1)!).some((day) => day.last < date && holdsLegsAfter(day))
  );
}

function holdsLegsAfter(day: PlannedHardDay): boolean {
  const days = (daysBetweenISO(day.last, day.first) ?? 0) + 1;
  return day.firm && day.regions.includes("legs") && Math.min(days, day.active) >= HELD_SPAN_DAYS;
}

/** The planned hard days whose first day is tomorrow, certain or not. */
export function plannedEveOn(date: string): PlannedHardDay[] {
  const tomorrow = addDaysISO(date, 1);
  return tomorrow ? plannedHardDays(tomorrow, tomorrow).filter((day) => day.first === tomorrow) : [];
}

/**
 * Tomorrow, when it is a hard day for `region` that may ease today: a planned one that is
 * certain, else the recurring one. A maybe on that date answers for it and eases nothing. Nor
 * does the recurring one in the days right after two or more on the legs: the heavy day was
 * put there to keep off those, and the habit may not even happen (`HardDayPlace.held`).
 */
export function hardDayTomorrow(date: string, region: CrossTrainingRegion): { noun: string } | null {
  const tomorrow = addDaysISO(date, 1);
  if (!tomorrow) return null;
  const planned = plannedHardDays(tomorrow, tomorrow);
  if (planned.length) return planned.find((day) => day.firm && day.first === tomorrow && day.regions.includes(region)) ?? null;
  if (region === "legs" && afterLongSpan(date)) return null;
  return hardCrossTrainingDays(date).find((day) => day.region === region && day.dow === isoDow(tomorrow)) ?? null;
}

/** The recurring days alone, as places in a week: a weekday pattern wraps from week to week. */
export function recurringHardPlaces(asOf?: string): HardDayPlace[] {
  return hardCrossTrainingDays(asOf).map((day) => ({
    region: day.region,
    noun: day.noun,
    since: day.since,
    planned_id: null,
    on: [day.dow],
    eve: [(day.dow + 6) % 7],
    ahead: [],
    after: [(day.dow + 1) % 7],
    held: [],
    eased: [(day.dow + 6) % 7],
  }));
}

/**
 * What the week opening `monday` places its lifting around. A planned day wins its date over
 * the recurring one. A day planned for the start of next week shows here as its eve alone.
 */
export function hardDaysOfWeek(monday: string, recurringAsOf: string = addDaysISO(monday, -1) ?? monday): HardDayPlace[] {
  const sunday = addDaysISO(monday, 6)!;
  const planned = plannedHardDays(addDaysISO(monday, -1)!, addDaysISO(sunday, 2)!);
  const taken = new Set<number>(planned.filter((d) => d.date >= monday && d.date <= sunday).map((d) => isoDow(d.date)));
  const recurring = recurringHardPlaces(recurringAsOf).flatMap((usual) => {
    const place = { ...usual, eased: usual.eased.filter((dow) => usual.region !== "legs" || !afterLongSpan(addDaysISO(monday, (dow + 6) % 7)!)) };
    if (!taken.has(place.on[0])) return [place];
    // This Monday's is the planned one; next Monday's usual day still has its Sunday.
    return place.on[0] === 1 ? [{ ...place, on: [], after: [] }] : [];
  });
  const inWeek = (date: string | null) => (date && date >= monday && date <= sunday ? [isoDow(date)] : []);
  const seen = new Set<number>();
  const dated = planned.flatMap((day): HardDayPlace[] => {
    if (seen.has(day.planned_id)) return [];
    seen.add(day.planned_id);
    const long = (daysBetweenISO(day.meant, day.first) ?? 0) + 1 >= LONG_SPAN_DAYS;
    const eve = inWeek(addDaysISO(day.first, -1));
    const after = day.firm ? inWeek(addDaysISO(day.last, 1)) : [];
    return day.regions.map((region) => ({
      region,
      noun: day.noun,
      since: day.since,
      planned_id: day.planned_id,
      on: planned.filter((d) => d.planned_id === day.planned_id).flatMap((d) => inWeek(d.date)),
      eve,
      ahead: long && region === "legs" ? inWeek(addDaysISO(day.first, -2)) : [],
      after,
      held: region === "legs" && holdsLegsAfter(day) ? after : [],
      eased: day.firm ? eve : [],
    }));
  });
  return [...recurring, ...dated];
}

/** The weekdays of `monday`'s week a planned hard day is on: `taken` when certain, `maybe` when not. Neither takes part in a trade. */
export function plannedWeekdays(monday: string): { taken: Map<number, PlannedHardDay>; maybe: Map<number, PlannedHardDay> } {
  const taken = new Map<number, PlannedHardDay>();
  const maybe = new Map<number, PlannedHardDay>();
  const sunday = addDaysISO(monday, 6)!;
  for (const day of plannedHardDays(monday, sunday)) {
    (day.firm ? taken : maybe).set(isoDow(day.date), day);
    // Called off part way: the days left hold their own sessions again, the ones they were
    // promised, and nothing trades onto them because of the days that were lived.
    if (day.date === day.last && day.meant > day.last)
      for (const date of datesOf(addDaysISO(day.last, 1)!, day.meant < sunday ? day.meant : sunday)) maybe.set(isoDow(date), day);
  }
  for (const dow of taken.keys()) maybe.delete(dow);
  return { taken, maybe };
}

/** The last day heavy legs sit well before it: three days clear of a long stretch, two of a short one. */
export function lastHeavyLegsDay(start: string, end: string): string {
  const long = (daysBetweenISO(end, start) ?? 0) + 1 >= LONG_SPAN_DAYS;
  return addDaysISO(start, long ? -3 : -2)!;
}

