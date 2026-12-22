// A lift's strength in words (lift-strength.ts): one phrasing for every surface that says it.
// The number is never bare when it is rough or old, and a direction nobody can know is said
// as the reason, never as a direction.
import { pickDayVariant } from "./brain/day-read-rules.js";
import { dateWords, type WeightUnit } from "./display-words.js";
import { db } from "../db.js";
import { bodyweightLadderKey } from "./exercise-canon.js";
import { classifyPattern, inferEquipment } from "./exercise-variations.js";
import { LONG_WINDOW_DAYS, type LiftStrength, liftStrength, liftStrengths, regaining } from "./lift-strength.js";
import { executionWords } from "./lift-variant.js";
import { isCompoundLift, liftLeadTier } from "./movement-standing.js";
import { athleteUnits } from "./settings.js";
import { addDaysISO, LB_PER_KG, localDateISO } from "./shared.js";
import { doesNotLift } from "./training-intent.js";

export interface StrengthWords {
  now: string;
  best: string;
  direction: string;
  /** The direction in one line of a Train tile on a phone: the same meaning, never clipped. */
  short: string;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** An estimate is good to about a plate: the nearest 5 lb, or 2.5 kg. */
export function estimateWords(lb: number, units: WeightUnit): string {
  if (units !== "kg") return `${Math.round(lb / 5) * 5} lb`;
  return `${Math.round(lb / LB_PER_KG / 2.5) * 2.5} kg`;
}

function monthWords(iso: string, today: string): string {
  const month = MONTHS[Number(iso.slice(5, 7)) - 1] ?? "";
  return iso.slice(0, 4) === today.slice(0, 4) ? month : `${month} ${iso.slice(0, 4)}`;
}

const COUNT = ["", "one recent session", "two recent sessions", "three recent sessions"];

/** What a set at or under bodyweight was, in reps: an estimated max means nothing there. */
function bodyweightWords(top: { weight: number; reps: number }, units: WeightUnit): string {
  const reps = `${top.reps} ${top.reps === 1 ? "rep" : "reps"}`;
  if (!(top.weight < 0)) return `${reps} at bodyweight`;
  const help = units === "kg" ? Math.round((-top.weight / LB_PER_KG) * 2) / 2 : -top.weight;
  return `${reps} with ${help} ${units} of help`;
}

function nowWords(read: LiftStrength, date: string, units: WeightUnit): string {
  if (read.scale === "timed") return "Held for time, so there is no estimated max.";
  if (!read.now)
    return read.last_trained ? `Last trained ${dateWords(read.last_trained, date)}.` : "Nothing logged yet.";
  const { est, confidence, exposures, top } = read.now;
  const number =
    read.scale === "bodyweight" ? capital(bodyweightWords(top, units)) : `About ${estimateWords(est, units)}`;
  if (confidence === "stale") return `${number}, last tested ${dateWords(read.now.date, date)}.`;
  if (read.scale === "bodyweight") return `${number}, last tested ${dateWords(read.now.date, date)}.`;
  if (confidence === "rough")
    return exposures === 1 ? `${number}, a rough read from one session.` : `${number}, a rough read for now.`;
  return `${number}, from ${COUNT[Math.min(exposures, 3)]}.`;
}

const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

function bestWords(read: LiftStrength, date: string, units: WeightUnit): string {
  if (!read.best || read.scale !== "load") return "";
  const way =
    read.best.variant_key === read.variant_key
      ? null
      : (executionWords(read.best.variant_key.split("|")[1] ?? "") ?? "the usual way");
  const tail = [way, read.best.away ? "away from home" : null].filter(Boolean).join(", ");
  return `Best: ${estimateWords(read.best.est, units)}, ${monthWords(read.best.date, date)}${tail ? ` (${tail})` : ""}.`;
}

function overWords(read: LiftStrength): string {
  const { from, to } = read.change!;
  const weeks = Math.round((Date.parse(to) - Date.parse(from)) / 6048e5);
  return weeks >= 5 && weeks <= 7
    ? "over six weeks"
    : `over ${["", "a week", "two weeks", "three weeks", "four weeks"][weeks] ?? `${weeks} weeks`}`;
}

const UNKNOWN: Record<string, readonly string[]> = {
  recovery_week: ["A lighter week is running", "A lighter week right now"],
  layoff: ["Not trained lately", "Not trained in the last few weeks"],
  variant_changed: ["A new way of doing it, still settling", "Done a new way now, so it is finding its level"],
  away_equipment: ["Lately on other equipment", "Lately done away from the usual equipment"],
  off_plan: ["Not on your week right now", "Not in your week at the moment"],
  deliberately_light: ["Kept light lately", "Lighter on purpose lately"],
  too_few: ["Too few sessions to tell yet", "A few more sessions and the direction shows"],
};

function directionWords(read: LiftStrength, date: string): string {
  if (read.scale === "timed") return "";
  const pick = (set: readonly string[], key: string) =>
    pickDayVariant(set, date, `lift-strength:${read.exercise}:${key}`);
  const old = read.direction === "rising" && read.scale === "load" ? regaining(read, date) : null;
  if (old) {
    const best = `your ${monthWords(old.date, date)} best`;
    return old.back
      ? pick([`Back at ${best}`, `Back to ${best}`], "back-at-best")
      : pick([`On the way back to ${best}`, `Climbing back toward ${best}`], "regaining");
  }
  if (read.direction === "rising") return `${pick(["Moving up", "Going up"], "rising")} ${overWords(read)}`;
  if (read.direction === "falling") return `Down ${overWords(read)}`;
  if (read.direction === "holding") return pick(["Holding", "Holding steady"], "holding");
  return pick(UNKNOWN[read.why ?? "too_few"] ?? UNKNOWN.too_few, read.why ?? "too_few");
}

/** What one line of a tile holds on a 390px phone. */
const TILE_FIT = 26;
const SHORT: Record<string, string> = {
  recovery_week: "A lighter week is running",
  layoff: "Not trained lately",
  variant_changed: "A new way, settling",
  away_equipment: "Lately on other equipment",
  off_plan: "Not on your week now",
  deliberately_light: "Kept light lately",
  too_few: "A few more sessions",
};

// Only the old-best and the reason phrasings ever run past a line; the rest are said as they are.
function shortDirection(read: LiftStrength, date: string, long: string): string {
  if (long.length <= TILE_FIT) return long;
  const old = read.direction === "rising" && read.scale === "load" ? regaining(read, date) : null;
  if (!old) return SHORT[read.why ?? "too_few"] ?? SHORT.too_few;
  if (old.back) return "Back at your best";
  const named = `Back toward ${monthWords(old.date, date)} best`;
  return named.length <= TILE_FIT ? named : "Back toward your best";
}

/** A lift's now, best and direction as a person reads them, in their own unit. */
export function strengthWords(read: LiftStrength, date: string): StrengthWords {
  const units = athleteUnits().weight;
  const direction = directionWords(read, date);
  return {
    now: nowWords(read, date, units),
    best: bestWords(read, date, units),
    direction,
    short: shortDirection(read, date, direction),
  };
}

/** The read as every surface, tool and prompt carries it: the values, why, and the words. No points. */
export interface StrengthSummary extends Omit<LiftStrength, "points" | "exercise_id" | "goal"> {
  words: StrengthWords;
}

/** One lift as the coach's prompts carry it: the words with the numbers they stand on. */
export interface CoachLiftStrength {
  lift: string;
  est_1rm: number | null;
  now: string;
  best: string;
  direction: LiftStrength["direction"];
  going: string;
  goal?: LiftStrength["goal"];
}

const COACH_LIFTS_MAX = 16;

/** The planned and goal lifts with anything to say, plan order first. */
export function liftStrengthForCoach(date: string): CoachLiftStrength[] {
  return liftStrengths(date)
    .filter((read) => read.now)
    .slice(0, COACH_LIFTS_MAX)
    .map((read) => {
      const words = strengthWords(read, date);
      return {
        lift: read.exercise,
        est_1rm: read.now!.est,
        now: words.now,
        best: words.best,
        direction: read.direction,
        going: words.direction,
        ...(read.goal && read.goal.state !== "set_aside" ? { goal: read.goal } : {}),
      };
    });
}

export function strengthSummary(read: LiftStrength, date: string): StrengthSummary {
  const { points: _points, exercise_id: _id, goal: _goal, ...rest } = read;
  return { ...rest, words: strengthWords(read, date) };
}

// ---------- the big lifts ----------

export type BigLiftPattern =
  | "squat"
  | "deadlift"
  | "bench"
  | "overhead_press"
  // Someone with nothing heavy: the bodyweight ladders.
  | "pull_up"
  | "chin_up"
  | "push_up"
  | "dip";

/** What a tile may claim. Only `ok` stands behind a direction. */
export type BigLiftState = "too_early" | "new_variant" | "off_plan" | "away" | "lighter_week" | "ok";

export interface BigLift {
  /** Which of the lifts this one stands for. A key, never a name to print: the name is `exercise`. */
  pattern: BigLiftPattern;
  exercise: string;
  /** `benchmark` the free-weight standard, `machine` their own top lift for it, `bodyweight` a ladder. */
  kind: "benchmark" | "machine" | "bodyweight";
  state: BigLiftState;
  strength: StrengthSummary;
  /** Null with no goal, or one set aside. */
  goal: LiftStrength["goal"];
  /** Bodyweight lifts only: reps at `weight` (0 bodyweight, negative help). Then print these, not pounds. */
  reps: { now: number; weight: number; date: string } | null;
}

const BIG_PATTERNS: ReadonlyArray<{ pattern: BigLiftPattern; movement: string }> = [
  { pattern: "squat", movement: "squat" },
  { pattern: "deadlift", movement: "hinge" },
  { pattern: "bench", movement: "horizontal-push" },
  { pattern: "overhead_press", movement: "vertical-push" },
];
const LADDER_PATTERNS: Readonly<Record<string, BigLiftPattern>> = {
  "pull up": "pull_up",
  "chin up": "chin_up",
  "push up": "push_up",
  dip: "dip",
};
/** One tile is no picture of someone's strength. */
const BIG_LIFTS_MIN = 2;

const STATE_BY_WHY: Readonly<Record<NonNullable<LiftStrength["why"]>, BigLiftState>> = {
  too_few: "too_early",
  variant_changed: "new_variant",
  off_plan: "off_plan",
  away_equipment: "away",
  recovery_week: "lighter_week",
  deliberately_light: "lighter_week",
  // The number stands with its date, and the words say it has not been trained lately.
  layoff: "ok",
};

interface BigCandidate {
  read: LiftStrength;
  group: string | null;
}

/** Every lift that could stand for a pattern: planned, a goal's, or trained inside twelve weeks. */
function bigCandidates(asOf: string): BigCandidate[] {
  const since = addDaysISO(asOf, -LONG_WINDOW_DAYS) ?? asOf;
  const reads = new Map(liftStrengths(asOf).map((read) => [read.exercise, read]));
  const groups = new Map(
    (
      db.prepare(`SELECT name, muscle_group FROM exercises`).all() as Array<{
        name: string;
        muscle_group: string | null;
      }>
    ).map((row) => [row.name, row.muscle_group])
  );
  const recent = db
    .prepare(
      `SELECT DISTINCT e.name AS name FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
         JOIN exercises e ON e.id = ls.exercise_id WHERE s.date > ? AND s.date <= ? AND ls.reps > 0`
    )
    .all(since, asOf) as Array<{ name: string }>;
  for (const { name } of recent) {
    if (reads.has(name) || !(bodyweightLadderKey(name) || isCompoundLift(name, groups.get(name)))) continue;
    const read = liftStrength(name, asOf);
    if (!reads.has(read.exercise)) reads.set(read.exercise, read);
  }
  return [...reads.values()].map((read) => ({ read, group: groups.get(read.exercise) ?? null }));
}

const liveGoal = (read: LiftStrength) => (read.goal && read.goal.state !== "set_aside" ? read.goal : null);

/** The plan first, then a goal, then the lift trained last. Between two of a kind, the barbell. */
function leads(a: LiftStrength, b: LiftStrength): number {
  return (
    Number(b.in_plan) - Number(a.in_plan) ||
    Number(liveGoal(b) != null) - Number(liveGoal(a) != null) ||
    Number(inferEquipment(b.exercise) === "barbell") - Number(inferEquipment(a.exercise) === "barbell") ||
    (b.last_trained ?? "").localeCompare(a.last_trained ?? "") ||
    a.exercise.localeCompare(b.exercise)
  );
}

function bigLift(pattern: BigLiftPattern, kind: BigLift["kind"], read: LiftStrength, asOf: string): BigLift {
  const top = read.now?.top;
  return {
    pattern,
    exercise: read.exercise,
    kind,
    state: !read.now && read.why !== "off_plan" ? "too_early" : read.why ? STATE_BY_WHY[read.why] : "ok",
    strength: strengthSummary(read, asOf),
    goal: liveGoal(read),
    reps:
      kind === "bodyweight" && read.scale === "bodyweight" && top && read.now
        ? { now: top.reps, weight: top.weight, date: read.now.date }
        : null,
  };
}

/**
 * The few lifts that say how strong someone is: at most one each for the squat, the deadlift,
 * the bench and the overhead press. Someone without them gets the top machine or cable lift on
 * their plan under its own name; someone with nothing heavy gets reps on the bodyweight ladders.
 * Empty when they do not lift, or with fewer than two to show.
 */
export function bigLifts(asOf?: string): BigLift[] {
  const day = asOf && /^\d{4}-\d{2}-\d{2}/.test(asOf) ? asOf.slice(0, 10) : localDateISO();
  if (doesNotLift(undefined, day)) return [];
  const candidates = bigCandidates(day);
  const loaded: BigLift[] = [];
  for (const { pattern, movement } of BIG_PATTERNS) {
    const own = candidates.filter(
      ({ read, group }) => read.scale === "load" && classifyPattern(read.exercise, group ?? undefined) === movement
    );
    const pick = (list: BigCandidate[]) => list.map((one) => one.read).sort(leads)[0];
    const benchmark = pick(own.filter((one) => liftLeadTier(one.read.exercise, one.group) === 0));
    const machine = benchmark
      ? undefined
      : pick(own.filter((one) => one.read.in_plan && isCompoundLift(one.read.exercise, one.group)));
    if (benchmark) loaded.push(bigLift(pattern, "benchmark", benchmark, day));
    else if (machine) loaded.push(bigLift(pattern, "machine", machine, day));
  }
  if (loaded.length >= BIG_LIFTS_MIN) return loaded;
  const ladders = new Map<BigLiftPattern, LiftStrength>();
  for (const { read } of candidates.sort((a, b) => leads(a.read, b.read))) {
    const pattern = LADDER_PATTERNS[bodyweightLadderKey(read.exercise) ?? ""];
    if (pattern && !ladders.has(pattern)) ladders.set(pattern, read);
  }
  const reps = Object.values(LADDER_PATTERNS)
    .filter((pattern) => ladders.has(pattern))
    .map((pattern) => bigLift(pattern, "bodyweight", ladders.get(pattern)!, day));
  return reps.length >= BIG_LIFTS_MIN ? reps : [];
}
