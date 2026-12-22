// THE CROSS-TRAINING DAY — what the athlete SAID, or, failing that, what they DO.
//
// A runner who rides the trails every other Saturday has a week with a ride in it, and
// the brain should plan around that ride rather than read it as a conflict each time it
// lands. Two sources, in the order `strengthScheduleRead` uses for the lifting week:
//
//   1. STATED — `endurance_schedule.cross_training` ({dow, sport, optional: true}), a
//      field of its own so no run-day consumer can ever read it as a run;
//   2. OBSERVED — a non-run, non-light effort of one family (ride, paddle, swim, walk,
//      anything Garmin logs) on the same weekday in at least two of the last six ISO
//      weeks. Every surface says it is a pattern read off the log (`source:"observed"`).
//
// Two weeks is the bar here, not the lifting week's three: a weekend sport is weather-
// and life-dependent, so one in three weeks is already a habit worth planning around,
// and what this read changes is gentle (a known ride stops vetoing the long run the day
// after; it never adds work). This is a READ: nothing here writes a schedule.
import { mondayOf } from "../lib/dates.js";
import { activityLoadFamily, walkOrHikeWord } from "./endurance-sports.js";
import { recentEnduranceImpacts, type EnduranceImpact } from "./hybrid-load.js";
import {
  dowToDayNumber,
  type getEnduranceSchedule,
  getStandingEnduranceSchedule,
  isoDow,
  WEEKDAY_NAMES,
} from "./profile.js";
import { addDaysISO, daysBetweenISO, localDateISO } from "./shared.js";
import { copyDeep, requestMemo } from "./request-memo.js";

// ---------- which sport a STATED day is: the one resolver ----------
//
// The stored sport when they named one. A day stored as "other" takes the sport their own
// schedule words name for it ("weekends are for skiing"): a sentence that names that
// weekday, else one that names no weekday at all. Two sports for the day is no answer
// (`unclear`), and neither is a sport named only for other days. Read-time only: what they
// stored is never rewritten.

// Built on first use: profile.ts sits in an import cycle with this module.
let dayWordList: ReadonlyArray<[RegExp, readonly number[]]> | null = null;
const dayWords = (): ReadonlyArray<[RegExp, readonly number[]]> =>
  (dayWordList ??= [
    [/\bweek[- ]?ends?\b/, [6, 0]],
    ...WEEKDAY_NAMES.map((name, dow): [RegExp, number[]] => [new RegExp(`\\b${name.toLowerCase()}s?\\b`), [dow]]),
  ]);
const NEGATED = /\b(?:no|not|never|stop|stopped|quit|skip|without)\s+(?:\w+\s+)?$/;

// The non-run sports one sentence names. "row" and "snow" alone are left out: "two days in
// a row" is not a sport, and "skiing in the snow" is one.
function sportsIn(sentence: string): string[] {
  const families = new Set<string>();
  for (const match of sentence.matchAll(/[a-z]+/g)) {
    const word = match[0];
    if (word === "row" || word === "snow" || NEGATED.test(sentence.slice(0, match.index))) continue;
    const read = activityLoadFamily(word);
    if (read.known && read.family !== "run") families.add(read.family);
  }
  return [...families];
}

export function statedCrossSport(
  entry: { dow: number; sport: string },
  note: string | null | undefined
): { sport: string; unclear: boolean } {
  if (entry.sport !== "other") return { sport: entry.sport, unclear: false };
  const named = new Set<string>();
  const general = new Set<string>();
  for (const sentence of String(note ?? "").toLowerCase().split(/[.;!?\n]+/)) {
    const days = dayWords().flatMap(([word, dows]) => (word.test(sentence) ? dows : []));
    if (days.length && !days.includes(entry.dow)) continue;
    for (const sport of sportsIn(sentence)) (days.length ? named : general).add(sport);
  }
  const found = [...(named.size ? named : general)];
  return found.length === 1 ? { sport: found[0], unclear: false } : { sport: "other", unclear: found.length > 1 };
}

export const CROSS_TRAINING_WEEKS_WINDOW = 6;
export const CROSS_TRAINING_WEEKS_TO_COUNT = 2;
const MAX_DAYS = 3;

export interface CrossTrainingDay {
  dow: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  /** Mon = 1 … Sun = 7, the run engine's ring. */
  day_number: number;
  weekday: string;
  /** The load family: ride, swim, walk, row, paddle, ski, snow, court, whole_body, other. */
  sport_family: string;
  /** How a sentence names it: the log's own label ("trail MTB") when one recurs, else the family. */
  label: string;
  source: "stated" | "observed";
  optional: boolean;
  /** Weeks of the window with this family on this weekday (null only when nothing was read). */
  weeks_seen: number | null;
  weeks_window: number;
  typical_min: number | null;
  typical_load: "light" | "moderate" | "heavy" | null;
}

// The impact's load family, as the load read stamped it (endurance-sports
// activityLoadFamily). A sport of no known family speaks as "other" here.
export function impactFamily(impact: Pick<EnduranceImpact, "family">): string {
  return impact.family === "whole_body" ? "other" : impact.family;
}

const FAMILY_NOUN: Record<string, string> = {
  ride: "ride",
  swim: "swim",
  walk: "walk",
  row: "row",
  paddle: "paddle",
  ski: "ski",
  snow: "snow day",
  court: "game",
  climb: "climb",
};

/**
 * The plain noun for a family: "ride", "swim", "paddle"; "session" for anything else.
 * The walk family speaks as its own log does (`label`: "walk", "hike", "golf").
 */
export function crossTrainingNoun(family: string, label?: string | null): string {
  if (family === "walk" && label) return label;
  return FAMILY_NOUN[family] ?? "session";
}

/** How a week surface names a day that holds a cross-training slot: the one label. */
export interface CrossTrainingLabel {
  /** "Ride", "Ski", "Climb"; "Cross-training" when no sport is known. */
  label: string;
  /** The column-width form ("Ride", "Cross"). */
  short: string;
}

const FAMILY_LABEL: Record<string, string> = {
  ride: "Ride",
  swim: "Swim",
  walk: "Walk",
  row: "Row",
  paddle: "Paddle",
  ski: "Ski",
  snow: "Snow",
  climb: "Climb",
  court: "Game",
  combat: "Combat",
};

export function crossTrainingLabel(day: { sport_family: string; label?: string | null }): CrossTrainingLabel {
  // The walk family speaks as its own log does (a hike, golf).
  const own = day.sport_family === "walk" ? /\b(hike|golf)/i.exec(String(day.label ?? ""))?.[1] : null;
  const label = own ? own[0].toUpperCase() + own.slice(1).toLowerCase() : FAMILY_LABEL[day.sport_family];
  return label ? { label, short: label } : { label: "Cross-training", short: "Cross" };
}

/**
 * What a date off the lifting and running calendar is called when it is cross-training
 * ("Ski day", "Cross-training"); null for a real rest day. The same weekdays the week
 * read draws from, so no two screens name one day differently.
 */
export function crossTrainingDayName(date: string): string | null {
  try {
    const day = crossTrainingDayOn(date);
    if (!day) return null;
    return crossDayName(crossTrainingLabel(day).label);
  } catch {
    return null;
  }
}

export function crossDayName(label: string): string {
  return label === "Cross-training" ? label : `${label} day`;
}

export function crossTrainingDayOn(date: string): CrossTrainingDay | null {
  const day = String(date).slice(0, 10);
  const asOf = addDaysISO(mondayOf(day), -1) ?? day;
  return crossTrainingDays(asOf).find((d) => d.dow === isoDow(day)) ?? null;
}

// Families whose usual outing loads the run's prime movers. Upper-body days
// (swim, paddle, row) and an unnamed session do not.
const LEG_LOAD_FAMILIES = new Set(["ride", "walk", "snow", "court", "ski"]);

export function crossTrainingLoadsLegs(family: string): boolean {
  return LEG_LOAD_FAMILIES.has(family);
}

const LOAD_RANK = { light: 0, moderate: 1, heavy: 2 } as const;

interface DowFamilyGroup {
  dow: number;
  family: string;
  impacts: EnduranceImpact[];
  weeks: Set<string>;
}

function typicalOf(impacts: EnduranceImpact[]): {
  label: string | null;
  typical_min: number | null;
  typical_load: CrossTrainingDay["typical_load"];
} {
  if (!impacts.length) return { label: null, typical_min: null, typical_load: null };
  const mins = impacts
    .map((i) => i.duration_min ?? 0)
    .filter((m) => m > 0)
    .sort((a, b) => a - b);
  const typical_min = mins.length ? mins[Math.floor(mins.length / 2)] : null;
  const loads = impacts.map((i) => i.load);
  const typical_load: CrossTrainingDay["typical_load"] =
    loads.filter((l) => l === "heavy").length * 2 >= loads.length
      ? "heavy"
      : loads.filter((l) => l !== "light").length * 2 >= loads.length
        ? "moderate"
        : "light";
  const labelCounts = new Map<string, number>();
  for (const i of impacts) labelCounts.set(i.label, (labelCounts.get(i.label) ?? 0) + 1);
  const label = [...labelCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
  return { label, typical_min, typical_load };
}

// Non-run, non-light efforts of the six ISO weeks ending the week of `asOf`, grouped by
// (weekday, family).
function observedGroups(asOf: string): DowFamilyGroup[] {
  const firstMonday = addDaysISO(mondayOf(asOf), -7 * (CROSS_TRAINING_WEEKS_WINDOW - 1)) ?? asOf;
  let impacts: EnduranceImpact[] = [];
  try {
    impacts = recentEnduranceImpacts(CROSS_TRAINING_WEEKS_WINDOW * 7, asOf);
  } catch {
    impacts = [];
  }
  const groups = new Map<string, DowFamilyGroup>();
  for (const impact of impacts) {
    if (impact.date < firstMonday || impact.date > asOf) continue;
    const family = impactFamily(impact);
    if (family === "run") continue;
    if (impact.load === "light") continue;
    const dow = isoDow(impact.date);
    const key = `${dow}:${family}`;
    const group = groups.get(key) ?? { dow, family, impacts: [], weeks: new Set<string>() };
    group.impacts.push(impact);
    group.weeks.add(mondayOf(impact.date));
    groups.set(key, group);
  }
  return [...groups.values()];
}

function heaviest(group: DowFamilyGroup): number {
  return Math.max(...group.impacts.map((i) => LOAD_RANK[i.load] ?? 0));
}

function dayFrom(
  dow: number,
  family: string,
  source: CrossTrainingDay["source"],
  optional: boolean,
  group: DowFamilyGroup | null
): CrossTrainingDay {
  const typical = typicalOf(group?.impacts ?? []);
  const day_number = dowToDayNumber(dow);
  return {
    dow: dow as CrossTrainingDay["dow"],
    day_number,
    weekday: WEEKDAY_NAMES[dow],
    sport_family: family,
    label: typical.label ?? crossTrainingNoun(family),
    source,
    optional,
    weeks_seen: group ? group.weeks.size : source === "stated" ? 0 : null,
    weeks_window: CROSS_TRAINING_WEEKS_WINDOW,
    typical_min: typical.typical_min,
    typical_load: typical.typical_load,
  };
}

/**
 * The recurring cross-training days, best first: the STATED ones when the athlete named
 * any (each carrying what the log shows of it on that weekday), otherwise the OBSERVED
 * pattern, ranked by weeks seen, then the heaviest typical load. One per weekday, at
 * most three. [] when neither.
 */
export function crossTrainingDays(asOf?: string): CrossTrainingDay[] {
  const date = asOf || localDateISO();
  return requestMemo(`cross_training_days:${date}`, () => crossTrainingDaysRead(date), copyDeep);
}

function crossTrainingDaysRead(asOf: string): CrossTrainingDay[] {
  const groups = observedGroups(asOf);
  let stated: NonNullable<ReturnType<typeof getEnduranceSchedule>>["cross_training"] = [];
  let note: string | null = null;
  try {
    // Cross-training days are never part of a one-week run move: the standing week holds them.
    const schedule = getStandingEnduranceSchedule();
    stated = schedule?.cross_training ?? [];
    note = schedule?.note ?? null;
  } catch {
    stated = [];
  }
  if (stated.length) {
    return stated.slice(0, MAX_DAYS).map((entry) => {
      const sameDow = groups.filter((g) => g.dow === entry.dow);
      // The log's own read of that weekday: the sport they named when it shows, else (no
      // sport in their words at all) whatever recurs there most.
      const { sport, unclear } = statedCrossSport(entry, note);
      const open = sport === "other" && !unclear;
      const match =
        sameDow.find((g) => g.family === sport) ??
        (open ? sameDow.sort((a, b) => b.weeks.size - a.weeks.size)[0] : undefined) ??
        null;
      return dayFrom(entry.dow, match && open ? match.family : sport, "stated", true, match);
    });
  }
  return observedDaysFrom(groups);
}

function observedDaysFrom(groups: DowFamilyGroup[]): CrossTrainingDay[] {
  const ranked = groups
    .filter((g) => g.weeks.size >= CROSS_TRAINING_WEEKS_TO_COUNT)
    .sort((a, b) => b.weeks.size - a.weeks.size || heaviest(b) - heaviest(a) || a.dow - b.dow);
  const out: CrossTrainingDay[] = [];
  const seen = new Set<number>();
  for (const group of ranked) {
    if (seen.has(group.dow)) continue;
    seen.add(group.dow);
    out.push(dayFrom(group.dow, group.family, "observed", true, group));
    if (out.length >= MAX_DAYS) break;
  }
  return out;
}

// ---------- the days the LIFTING week plans around ----------
//
// A hard ride, hike or ski day asks of the legs what a long run asks, so the leg day keeps
// off its eve the way it keeps off a key run's (plan-selection.ts); a climbing or paddling
// day asks it of the pulling muscles. Which days those are is decided here, once:
//
//   • the sport must load the region (LEG_LOAD_FAMILIES / PULL_LOAD_FAMILIES). Which
//     sport a stated day is comes from statedCrossSport, above;
//   • it must be hard work, not a stroll: a walk counts only as a hike or when the log
//     shows it at moderate load, and a sport the log shows only as light never counts;
//   • it must be IN SEASON. A stated day is live while the log has shown it in the last
//     six weeks, or for CROSS_TRAINING_SEASON_WEEKS after it was said. Skiing stated in
//     December says nothing about July, and it is live again with the first logged day of
//     the next winter. An observed pattern expires by itself.
export const CROSS_TRAINING_SEASON_WEEKS = 12;
const PULL_LOAD_FAMILIES = new Set(["climb", "paddle", "row"]);

export type CrossTrainingRegion = "legs" | "pull";

export interface HardCrossTrainingDay {
  dow: CrossTrainingDay["dow"];
  region: CrossTrainingRegion;
  sport_family: string;
  /** How a sentence names the day: "ride", "ski day", "hike". */
  noun: string;
  source: CrossTrainingDay["source"];
  /** The day a stated one was last said; null for an observed pattern. */
  since: string | null;
}

const regionOf = (family: string): CrossTrainingRegion | null =>
  crossTrainingLoadsLegs(family) ? "legs" : PULL_LOAD_FAMILIES.has(family) ? "pull" : null;

const dayNoun = (day: CrossTrainingDay, family: string): string =>
  family === "ski" ? "ski day" : family === "walk" ? "hike" : crossTrainingNoun(family, day.label);

/**
 * The recurring non-run days that load the legs or the pulling muscles hard and are in
 * season as of `asOf`, stated and observed together, one per weekday. A date ahead of
 * today reads the log as it stands today: weeks not yet lived are not weeks without it.
 */
export function hardCrossTrainingDays(asOf?: string): HardCrossTrainingDay[] {
  const date = String(asOf || localDateISO()).slice(0, 10);
  return requestMemo(`hard_cross_training_days:${date}`, () => hardCrossTrainingDaysRead(date), copyDeep);
}

function hardCrossTrainingDaysRead(asOf: string): HardCrossTrainingDay[] {
  const today = localDateISO();
  const read = asOf < today ? asOf : today;
  const schedule = (() => {
    try {
      return getStandingEnduranceSchedule();
    } catch {
      return null;
    }
  })();
  const saidOn = schedule?.cross_training_stated_on ?? String(schedule?.updated_at ?? "").slice(0, 10);
  const recentlySaid = (daysBetweenISO(asOf, saidOn) ?? Number.POSITIVE_INFINITY) <= CROSS_TRAINING_SEASON_WEEKS * 7;
  const out: HardCrossTrainingDay[] = [];
  const add = (day: CrossTrainingDay, family: string) => {
    const region = regionOf(family);
    if (!region || out.some((d) => d.dow === day.dow)) return;
    out.push({ dow: day.dow, region, sport_family: family, noun: dayNoun(day, family), source: day.source, since: day.source === "stated" ? saidOn : null });
  };
  for (const day of crossTrainingDays(read)) {
    if (day.source !== "stated") continue;
    const seen = (day.weeks_seen ?? 0) > 0;
    if (!seen && !recentlySaid) continue;
    const family = day.sport_family;
    if (!seen && family === "walk" && walkOrHikeWord("", schedule?.note) !== "hike") continue;
    if (!seen && loggedLightOn(read, day.dow, family)) continue;
    add(day, family);
  }
  for (const day of observedDaysFrom(observedGroups(read))) add(day, day.sport_family);
  return out;
}

// The log shows this sport on this weekday, and only ever as a light outing.
function loggedLightOn(asOf: string, dow: number, family: string): boolean {
  try {
    return recentEnduranceImpacts(CROSS_TRAINING_WEEKS_WINDOW * 7, asOf).some(
      (impact) => impact.load === "light" && isoDow(impact.date) === dow && impactFamily(impact) === family
    );
  } catch {
    return false;
  }
}

// ---------- was THIS outing the habit, or more than it? ----------
//
// A recurring ride is the athlete's week only at the dose the week usually carries. The
// readers that let the cross-training day stand as "the plan" rather than as news
// (stated-rhythm.ts) ask this first: an outing heavier than his usual on that weekday,
// or clearly longer than it, is a new stimulus — the habit does not cover it.
//
// RELATIVE to his own history of that sport on that weekday (the window crossTrainingDays
// reads), the outing itself excluded:
//   • HEAVIER — its load band (light / moderate / heavy, hybrid-load's own grade) sits
//     above his typical band there;
//   • LONGER — past CROSS_TRAINING_LONGER_MULTIPLE × his median minutes there (the same
//     1.5× the run engine's "long for him" bar uses, run-intensity.ts).
// With no other outing of that sport on that weekday to compare against (a stated day
// he has not yet ridden), only a heavy outing counts as past the habit: there is no
// habit to cover it. Intensity alone never decides it — a habitually hard MTB is the
// habit (read-adherence's knownCrossTrainingDose says the same about harm).
export const CROSS_TRAINING_LONGER_MULTIPLE = 1.5;

export interface CrossTrainingDose {
  date: string;
  sport_family: string;
  minutes: number | null;
  load: "light" | "moderate" | "heavy";
  /** The day's outing graded hard on intensity (hybrid-load's grade). */
  intensity_hard: boolean;
  typical_min: number | null;
  typical_load: CrossTrainingDay["typical_load"];
  /** How many earlier outings the habit is read from. */
  history: number;
  within_habit: boolean;
  /** Why it is past the habit; null when within it. */
  beyond: "heavier" | "longer" | "no_history" | null;
}

/**
 * The cross-training outing logged on `date` for `day`'s sport, read against his own
 * earlier outings of that sport on that weekday. Null when no such outing is logged.
 */
export function crossTrainingDoseOn(date: string, day: Pick<CrossTrainingDay, "dow" | "sport_family">): CrossTrainingDose | null {
  const iso = String(date).slice(0, 10);
  if (isoDow(iso) !== day.dow) return null;
  let impacts: EnduranceImpact[] = [];
  try {
    impacts = recentEnduranceImpacts(CROSS_TRAINING_WEEKS_WINDOW * 7, iso);
  } catch {
    return null;
  }
  const same = impacts.filter(
    (impact) => impact.family !== "run" && impactFamily(impact) === day.sport_family && isoDow(impact.date) === day.dow
  );
  const onDay = same.filter((impact) => impact.date === iso);
  if (!onDay.length) return null;
  // The day's biggest outing of that sport speaks for it.
  const outing = [...onDay].sort(
    (a, b) => (LOAD_RANK[b.load] ?? 0) - (LOAD_RANK[a.load] ?? 0) || (b.duration_min ?? 0) - (a.duration_min ?? 0)
  )[0];
  const history = same.filter((impact) => impact.date < iso);
  const typical = typicalOf(history);
  const minutes = outing.duration_min ?? null;
  let beyond: CrossTrainingDose["beyond"] = null;
  if (!history.length) {
    if (outing.load === "heavy") beyond = "no_history";
  } else if (typical.typical_load != null && (LOAD_RANK[outing.load] ?? 0) > LOAD_RANK[typical.typical_load]) {
    beyond = "heavier";
  } else if (
    minutes != null &&
    typical.typical_min != null &&
    typical.typical_min > 0 &&
    minutes > typical.typical_min * CROSS_TRAINING_LONGER_MULTIPLE
  ) {
    beyond = "longer";
  }
  return {
    date: iso,
    sport_family: day.sport_family,
    minutes,
    load: outing.load,
    intensity_hard: onDay.some((impact) => impact.intensity === "hard"),
    typical_min: typical.typical_min,
    typical_load: typical.typical_load,
    history: history.length,
    within_habit: beyond == null,
    beyond,
  };
}

/**
 * The cross-training day `date` falls on, read as of `asOf` (default: `date` itself, so a
 * logged day counts toward its own pattern), or null.
 */
export function isKnownCrossTrainingDate(date: string, asOf?: string): CrossTrainingDay | null {
  const day = String(date).slice(0, 10);
  const dow = isoDow(day);
  return crossTrainingDays(asOf || day).find((d) => d.dow === dow) ?? null;
}
