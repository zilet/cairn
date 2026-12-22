// ============================================================================
// load-limit-words.ts — how heavy the weights they have go, read from the words they say
// what they have in ("dumbbells up to 25 lb", "one 16 kg kettlebell").
//
// Pure. An answer only when the words give one: a number that could be a bodyweight, a rep
// count, a set's total or an age says nothing. Loads are in stored pounds and in the way they
// are logged: a dumbbell or a kettlebell by itself, a barbell loaded with everything on it.
// What reads this is equipment-capability.ts; what holds a prescription to it, load-ceiling.ts.
// ============================================================================
import { LB_PER_KG, type WeightUnit } from "./display-words.js";

export type LimitedImplement = "dumbbell" | "kettlebell" | "barbell" | "machine" | "cable";

export interface LoadLimit {
  /** The heaviest they can load, in lb. */
  max: number;
  /** The only weights there are, lightest first. Absent: anything up to `max`. */
  loads?: number[];
}

export type LoadLimits = Partial<Record<LimitedImplement, LoadLimit>>;

const WORD: Readonly<Record<LimitedImplement, string>> = {
  dumbbell: "dumb?bells?|db'?s?",
  kettlebell: "kettlebells?|kbs?",
  barbell: "barbells?|bb",
  machine: "machines?|smith machine|leg press|lat pulldown",
  cable: "cables?(?: machine)?|pulleys?",
};

const UNIT = "(?:kgs?|kilos?|kilograms?|lbs?|pounds?|#)";
const NUM = "\\d{1,3}(?:\\.\\d{1,2})?";
/** One weight: the number, its unit, and the "s" of "a pair of 25s". */
const Q = `(${NUM})(?:\\s*(${UNIT})\\b|('?s)\\b|(?![\\d.]|\\s*x\\s*\\d))`;
const LIST = new RegExp(`(?:\\d\\s*(?:x|×)\\s*)?${Q}`, "g");
const RANGE = new RegExp(
  `(?:between\\s+(${NUM})\\s*(${UNIT})?\\s*and|(?:from\\s+)?(${NUM})\\s*(${UNIT})?\\s*(?:-|–|to|through))\\s*(${NUM})\\s*(${UNIT})?`
);
const UP_TO =
  "(?:up to|to|max(?:imum)?(?: weight)?(?: of| is)?|no (?:more|heavier) than|heaviest(?: (?:pair|one|ones|set))?(?: is| are| i have is)?|tops? out at|as (?:heavy|high) as)";
const TOP = new RegExp(`\\b${UP_TO}[:\\s]+(${NUM})\\s*(${UNIT})?`);
// A number that is something else.
const NOT_A_WEIGHT =
  /^\s*(?:-|–|to )?\s*\d*\s*(?:reps?|sets?|years?|yrs?|months?|weeks?|days?|minutes?|mins?|times|%|inch|in\b|feet|ft|cm|m\b|km|dollars?|euros?)/;
const NOT_MINE =
  /\b(?:i weigh|i am|i'm|weigh(?:ing|t)?(?: is)?|i (?:bench|squat|deadlift|press|curl|lift|row)|used to|total|altogether|combined|worth|for (?:curls?|rows?|presses|pressing|squats?|legs|arms))\b/;

const inLb = (value: string | number, unit: string | undefined, fallback: WeightUnit): number => {
  const kg = unit ? unit.startsWith("k") : fallback === "kg";
  const n = Number(value);
  return kg ? Math.round(n * LB_PER_KG * 100) / 100 : n;
};
const sane = (lb: number) => lb >= 1 && lb <= 1000;
const upTo = (max: number): LoadLimit | null => (sane(max) ? { max } : null);
const exactly = (loads: number[]): LoadLimit | null => {
  const each = [...new Set(loads)].sort((a, b) => a - b);
  return each.length && each.every(sane) ? { max: each[each.length - 1], loads: each } : null;
};

/** Said twice ("up to 25 lb. I bought a pair of 40s"): they have both. */
const both = (a: LoadLimit, b: LoadLimit): LoadLimit =>
  a.loads && b.loads ? exactly([...a.loads, ...b.loads])! : { max: Math.max(a.max, b.max) };

interface Read {
  limit: LoadLimit;
  /** Where in the text the words that said it end. */
  end: number;
}
const read = (limit: LoadLimit | null, end: number): Read | null => (limit ? { limit, end } : null);

/** "10s, 15s and 25s" / "5, 10 and 15 lb": the last unit said covers the ones before it. */
function listed(text: string, unit: WeightUnit, keep?: number): Read | null {
  const found = [...text.matchAll(LIST)].slice(0, keep);
  const last = found[found.length - 1];
  if (!last || !found.some((m) => m[2] || m[3])) return null;
  const loads: number[] = [];
  let said: string | undefined;
  for (const m of [...found].reverse()) {
    said = m[2] ?? said;
    loads.push(inLb(m[1], said, unit));
  }
  return read(exactly(loads), last.index + last[0].length);
}

function topOf(text: string, unit: WeightUnit): Read | null {
  const range = RANGE.exec(text);
  const rangeEnd = range ? range.index + range[0].length : 0;
  if (range && !NOT_A_WEIGHT.test(text.slice(rangeEnd)) && Number(range[5]) > Number(range[1] ?? range[3]))
    return read(upTo(inLb(range[5], range[6] ?? range[2] ?? range[4], unit)), rangeEnd);
  const top = TOP.exec(text);
  const topEnd = top ? top.index + top[0].length : 0;
  return top && !NOT_A_WEIGHT.test(text.slice(topEnd)) ? read(upTo(inLb(top[1], top[2], unit)), topEnd) : null;
}

/** A barbell goes by its plates; the bar counts when its weight, or that it is included, was said. */
function platesOn(clause: string, unit: WeightUnit): LoadLimit | null {
  const bar = new RegExp(`(${NUM})\\s*(${UNIT})\\s+(?:olympic\\s+)?(?:${WORD.barbell}|bar)\\b`).exec(clause);
  const rest = bar ? clause.replace(bar[0], " ") : clause;
  let sum = 0;
  for (const m of rest.matchAll(new RegExp(`(?:(\\d{1,2})\\s*(?:x|×)\\s*)?(${NUM})\\s*(${UNIT})\\b`, "g")))
    sum += (m[1] ? Number(m[1]) : 1) * inLb(m[2], m[3], unit);
  if (!sum) return null;
  if (bar) sum += inLb(bar[1], bar[2], unit);
  return upTo(Math.round(sum * 100) / 100);
}

/** The limits a statement puts on what they can load. Null when it says none. */
export function loadLimitsIn(words: string, unit: WeightUnit = "lb"): LoadLimits | null {
  const text = words.toLowerCase().replace(/[\u2018\u2019]/g, "'");
  if (!/\d/.test(text)) return null;
  const limits: LoadLimits = {};
  for (const sentence of text.split(/[;!?\n]|\.(?!\d)/)) {
    const mentions = (Object.keys(WORD) as LimitedImplement[])
      .flatMap((implement) =>
        [...sentence.matchAll(new RegExp(`\\b(?:${WORD[implement]})(?![a-z])`, "g"))].map((m) => ({
          implement,
          from: m.index,
          to: m.index + m[0].length,
        }))
      )
      .sort((a, b) => a.from - b.from || b.to - a.to)
      // "cable machine" is one thing.
      .filter((m, i, all) => !all.slice(0, i).some((other) => m.from < other.to));
    let used = 0;
    mentions.forEach((m, i) => {
      const next = mentions[i + 1]?.from ?? sentence.length;
      const before = sentence.slice(Math.max(used, i ? mentions[i - 1].to : 0), m.from);
      const after = sentence.slice(m.to, next);
      let found: LoadLimit | null = null;
      if (m.implement === "barbell" && /\bplates?\b/.test(after)) {
        found = platesOn(before + sentence.slice(m.from, m.to) + after, unit);
        used = next;
      } else {
        const mine = (part: string) => /\d/.test(part) && !NOT_MINE.test(part);
        // Weights by the piece are dumbbells and kettlebells; a bar or a machine has a top.
        const pieces = m.implement === "dumbbell" || m.implement === "kettlebell";
        const say = (part: string, keep?: number) =>
          (keep == null ? topOf(part, unit) : null) ?? (pieces ? listed(part, unit, keep) : null);
        // The weight right before the word is its own; a set's weight is every piece of it.
        const own = mine(before) && !/^\s*sets?\b/.test(after) ? say(before) : null;
        const beside = own && /^[\sa-z-]*$/.test(before.slice(own.end)) ? own : null;
        const later = beside || !mine(after) ? null : say(after);
        // "a kettlebell and 10 lb dumbbells": a weight right before the next word is that
        // word's, unless this one was only just named ("dumbbells 10 kg and a 16 kg kettlebell").
        const shared = later?.limit.loads && mentions[i + 1] && /^\s*$/.test(after.slice(later.end));
        const kept = !shared ? later : /^\s*(?:,|and\b|&|\+|plus\b)/.test(after) ? null : say(after, -1);
        found = beside?.limit ?? kept?.limit ?? null;
        if (kept) used = m.to + kept.end;
      }
      const already = limits[m.implement];
      if (found) limits[m.implement] = already ? both(already, found) : found;
    });
  }
  return Object.keys(limits).length ? limits : null;
}
