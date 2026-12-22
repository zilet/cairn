// A lift's strength in words (lift-strength.ts): one phrasing for every surface that says it.
// The number is never bare when it is rough or old, and a direction nobody can know is said
// as the reason, never as a direction.
import { pickDayVariant } from "./brain/day-read-rules.js";
import { dateWords, type WeightUnit } from "./display-words.js";
import { type LiftStrength, liftStrengths } from "./lift-strength.js";
import { executionWords } from "./lift-variant.js";
import { athleteUnits } from "./settings.js";
import { LB_PER_KG } from "./shared.js";

export interface StrengthWords {
  now: string;
  best: string;
  direction: string;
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
  if (confidence === "stale") return `${number}, last trained ${dateWords(read.now.date, date)}.`;
  if (read.scale === "bodyweight") return `${number}, last done ${dateWords(read.now.date, date)}.`;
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
  if (read.direction === "rising") return `${pick(["Moving up", "Going up"], "rising")} ${overWords(read)}`;
  if (read.direction === "falling") return `Down ${overWords(read)}`;
  if (read.direction === "holding") return pick(["Holding", "Holding steady"], "holding");
  return pick(UNKNOWN[read.why ?? "too_few"] ?? UNKNOWN.too_few, read.why ?? "too_few");
}

/** A lift's now, best and direction as a person reads them, in their own unit. */
export function strengthWords(read: LiftStrength, date: string): StrengthWords {
  const units = athleteUnits().weight;
  return {
    now: nowWords(read, date, units),
    best: bestWords(read, date, units),
    direction: directionWords(read, date),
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
