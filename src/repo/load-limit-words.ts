// ============================================================================
// load-limit-words.ts — how heavy the weights they have go, read from the words they say
// what they have in ("dumbbells up to 25 lb", "one 16 kg kettlebell").
//
// Pure. An answer only when the words give one: a number that could be a bodyweight, a rep
// count, a set's total or an age says nothing, and neither does a weight that is somebody else's,
// once lifted, wished for or set by a sore shoulder (equipment-said.ts). A limit missed costs a
// sentence; a wrong one cuts a plan, so whatever could be read higher is.
// Loads are in stored pounds and in the way they
// are logged: a dumbbell or a kettlebell by itself, a barbell loaded with everything on it.
// What reads this is equipment-capability.ts; what holds a prescription to it, load-ceiling.ts.
// ============================================================================
import { LB_PER_KG, type WeightUnit } from "./display-words.js";
import { nothingSaysOtherwise, whatTheySayTheyHave } from "./equipment-said.js";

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
  `(?:between\\s+(${NUM})\\s*(${UNIT})?\\s*and|(?:from\\s+)?(${NUM})\\s*(${UNIT})?\\s*(?:-|–|to|through|thru|till|up to))\\s*(${NUM})\\s*(${UNIT})?`
);
/** Words that make a number the top of what there is, never the only weight there is. */
const CEILING = new RegExp(
  [
    "up to",
    "\\b(?:max(?:es|imum)?|ceiling|the most|limit)\\b",
    "\\b(?:heaviest|biggest|largest|highest)\\b",
    "\\b(?:tops?|max(?:es)?) out\\b",
    "\\b(?:stops?|ends?|caps?) (?:out )?at\\b",
    "\\b(?:no|nothing|anything|not|none|don'?t|doesn'?t|can'?t|never)\\b[^,;]*\\b(?:over|above|past|beyond|heavier|bigger|more) ?(?:than)?\\b",
    "\\bas (?:heavy|high) as\\b",
    "\\bto (?=\\d)",
  ].join("|")
);
/** "In 5 lb jumps", "every 5 lb": which weights there are between the two ends. */
const STEPS = new RegExp(
  `(?:\\b(?:in|by|with)\\s+(${NUM})\\s*(${UNIT})?\\s*(?:jumps?|steps?|increments?|intervals?)|\\bevery\\s+(${NUM})\\s*(${UNIT})?)`
);
/** "20 lb for curls and 50 lb for rows": weights by lift, so the lighter one is not the heaviest there is. */
const FOR_A_LIFT =
  /\bfor (?:my |the |doing )?(?:\w+ )?(?:curls?|rows?|rowing|press(?:es|ing)?|bench\w*|squats?|lunges?|raises?|laterals?|swings?|deadlifts?|legs?|arms?|shoulders?|chest|back|biceps|triceps|upper body|lower body)\b/;
const A_GYM = /\b(?:my|our|the|this|local|office|work|hotel|apartment|building) (?:\w+ )?gym\b/;
const NEXT_WORDS_OWN = new RegExp(
  `(?:,|\\band\\b|&|\\+|\\bplus\\b|\\bwith\\b)\\s*(?:a |an |one |two |my )?(?:pair of )?${NUM}\\s*(?:${UNIT})\\s*$`
);
/** "Dumbbells: 10, 15 and 25 lb", "are 15 kg each": the weights themselves. After any other verb it is a top. */
const NAMES_THEM =
  /^[\s:;,(\-–]*(?:(?:of|is|are|in|like|just|only|weigh|weighs|at|about|around|both|all|each|a|i have|and)[\s,:]+)*(?:\d\s*(?:x|×)\s*)?\d/;
/** Something else's weight. */
const OTHER_THINGS = new RegExp(
  `${NUM}\\s*(?:${UNIT})?\\s*(?:ankle|wrist|weight(?:ed)? vest|vest|med(?:icine)? ball|slam ball|ball|sandbag|backpack|resistance|bands?)[a-z]*|\\bnot \\d+ ?(?:${UNIT})?|\\b(?:from|starting (?:at|from)|(?:lightest|smallest)(?: is| are)?) ${NUM}(?![\\d.])\\s*(?:${UNIT}(?![a-z]))?(?!\\s*(?:[-–]|to\\b|thru|through|till|up\\b|${UNIT}))|\\b(?:lost|gained|down|dropped|weigh) \\d+ ?(?:${UNIT})?`,
  "g"
);
/** "The smallest kettlebell I own is 18 lb": not how heavy they go. */
const LIGHTEST = new RegExp(
  `(?<=\\b(?:lightest|smallest)\\b[a-z ]{0,30})(?<![\\d.])${NUM}(?![\\d.])\\s*(?:${UNIT}(?![a-z]))?(?!\\s*(?:[-–]|to\\b|thru|through|till|up\\b|${UNIT}))`,
  "g"
);
/** "A 20 kg kettlebell and a 32 kg one": the second is one too. */
const THE_OTHER_ONE = new RegExp(
  `\\b(${WORD.dumbbell}|${WORD.kettlebell})(\\s*(?:,|and|&|\\+|plus)\\s*(?:a |an |one |my )*${NUM}\\s*${UNIT} )ones?\\b`,
  "g"
);
// A number that is something else.
const NOT_A_WEIGHT =
  /^\s*(?:-|–|to )?\s*\d*\s*(?:reps?|sets?|years?|yrs?|months?|weeks?|days?|minutes?|mins?|times|%|inch|in\b(?=\s*(?:$|[.,;)]|long|tall|wide|thick))|feet|ft|cm|m\b|km|dollars?|euros?|k?cals?|calories|bpm|plates?|sides?|handles?|clicks?|notches|settings?|more\b)/;
const NOT_MINE =
  /\b(?:i weigh|i am|i'm|weigh(?:ing|t)?(?: is)?|i (?:bench|squat|deadlift|press|curl|lift|row)|used to|altogether|combined|worth)\b/;

const inLb = (value: string | number, unit: string | undefined, fallback: WeightUnit): number => {
  const kg = unit ? unit.startsWith("k") : fallback === "kg";
  const n = Number(value);
  return kg ? Math.round(n * LB_PER_KG * 100) / 100 : n;
};
/** Their unit, or the one they named apart from the numbers ("smallest 8, biggest 20, kg of course"). */
function unitOf(text: string, theirs: WeightUnit): WeightUnit {
  if (new RegExp(`\\d\\s*${UNIT}(?![a-z])`).test(text)) return theirs;
  const named = /\b(?:(kgs?|kilos?|kilograms?)|(lbs?|pounds?))\b/.exec(text);
  return named ? (named[1] ? "kg" : "lb") : theirs;
}
const sane = (lb: number) => lb >= 1 && lb <= 1000;
const upTo = (max: number): LoadLimit | null => (sane(max) ? { max } : null);
const exactly = (loads: number[]): LoadLimit | null => {
  const each = [...new Set(loads)].sort((a, b) => a - b);
  return each.length && each.every(sane) ? { max: each[each.length - 1], loads: each } : null;
};

/** Heavier than any made: a slip or a joke. */
const HEAVIEST_MADE: Readonly<Partial<Record<LimitedImplement, number>>> = { dumbbell: 200, kettlebell: 205 };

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
  const found = [...text.matchAll(LIST)]
    // "7.5 kg x2" is two of them.
    .filter((m) => m[2] || !/(?:x|×)\s*$/.test(text.slice(0, m.index)))
    .filter((m) => m[2] || !NOT_A_WEIGHT.test(text.slice(m.index + m[0].length)))
    .slice(0, keep);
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

/** "From 5 to 25 lb": the top of it, and each weight between when they said how far apart. */
function rangeIn(text: string, unit: WeightUnit): Read | null {
  const range = RANGE.exec(text);
  if (!range) return null;
  const end = range.index + range[0].length;
  const [from, to] = [Number(range[1] ?? range[3]), Number(range[5])];
  if (!(to > from) || NOT_A_WEIGHT.test(text.slice(end))) return null;
  const said = range[6] ?? range[2] ?? range[4];
  const steps = STEPS.exec(text.slice(end));
  const top = inLb(to, said ?? steps?.[2] ?? steps?.[4], unit);
  if (!steps) return read(upTo(top), end);
  const by = Number(steps[1] ?? steps[3]);
  const stepUnit = steps[2] ?? steps[4];
  const count = Math.round((to - from) / by);
  const even = (!stepUnit || !said || stepUnit[0] === said[0]) && count >= 1 && count <= 60 && from + count * by === to;
  const all = even
    ? exactly(Array.from({ length: count + 1 }, (_, i) => inLb(from + i * by, said ?? stepUnit, unit)))
    : upTo(top);
  return read(all, end + steps.index + steps[0].length);
}

/** The highest weight in words that name a top: "my heaviest dumbbell is 35", "they stop at 30 kg". */
function topOf(text: string, unit: WeightUnit): Read | null {
  const weights = [...text.matchAll(LIST)].filter((m) => !NOT_A_WEIGHT.test(text.slice(m.index + m[0].length)));
  const last = weights[weights.length - 1];
  if (!last) return null;
  const said = weights.map((m) => m[2]).find(Boolean);
  return read(upTo(Math.max(...weights.map((m) => inLb(m[1], m[2] ?? said, unit)))), last.index + last[0].length);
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

/** Every weight named for a lift: the highest, and nothing when only one lift was named. */
function byLift(text: string, unit: WeightUnit): LoadLimit | null {
  const weights = [...text.matchAll(new RegExp(`(${NUM})\\s*(${UNIT})?`, "g"))];
  if (weights.length < 2) return null;
  const said = weights.map((m) => m[2]).find(Boolean);
  return said || CEILING.test(text) ? upTo(Math.max(...weights.map((m) => inLb(m[1], m[2] ?? said, unit)))) : null;
}

/** The limits a statement puts on what they can load. Null when it says none. */
export function loadLimitsIn(words: string, theirs: WeightUnit = "lb"): LoadLimits | null {
  if (!/\d/.test(words)) return null;
  const text = whatTheySayTheyHave(words)
    ?.toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(OTHER_THINGS, " ")
    .replace(LIGHTEST, " ")
    .replace(THE_OTHER_ONE, "$1$2$1");
  if (!text) return null;
  const unit = unitOf(text, theirs);
  const limits: LoadLimits = {};
  for (const sentence of text.split(/[;!?\n]|\.(?!\d)/)) {
    const gym = A_GYM.test(sentence);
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
      } else if (FOR_A_LIFT.test(before + after)) {
        found = byLift(before + after, unit);
        used = next;
      } else {
        // Weights by the piece are dumbbells and kettlebells; a bar or a machine has a top.
        const pieces = m.implement === "dumbbell" || m.implement === "kettlebell";
        const mine = (part: string) =>
          /\d/.test(part) && !NOT_MINE.test(part) && !(pieces && /\btotal\b/.test(part));
        // "My heaviest dumbbell is 35": the word that makes it a top may stand on either side.
        const lead = /\b(?:heaviest|biggest|largest|highest|max(?:imum)?)\b[^\d]*$/.test(before);
        const isTop = (part: string) => lead || CEILING.test(part) || (part !== before && !NAMES_THEM.test(part));
        const top = (part: string) => rangeIn(part, unit) ?? (isTop(part) ? topOf(part, unit) : null);
        const say = (part: string, keep?: number) =>
          (keep == null ? top(part) : null) ?? (pieces ? listed(part, unit, keep) : null);
        // The weight right before the word is its own; a set's weight is every piece of it.
        const own = mine(before) && !/^\s*sets?\b/.test(after) ? say(before) : null;
        const beside = own && /^(?:[\s-]*[a-z]+){0,2}[\s-]*$/.test(before.slice(own.end)) ? own : null;
        // "Dumbbells up to 40 lb and a 24 kg kettlebell": the second weight is the next word's.
        const next_own = mentions[i + 1] && NEXT_WORDS_OWN.exec(after);
        const rest = next_own && /\d/.test(after.slice(0, next_own.index)) ? after.slice(0, next_own.index) : after;
        const later = beside || !mine(rest) ? null : say(rest);
        // "a kettlebell and 10 lb dumbbells": a weight right before the next word is that
        // word's, unless this one was only just named ("dumbbells 10 kg and a 16 kg kettlebell").
        const shared = later?.limit.loads && mentions[i + 1] && /^\s*$/.test(after.slice(later.end));
        const kept = !shared ? later : /^\s*(?:,|and\b|&|\+|plus\b)/.test(after) ? null : say(after, -1);
        found = beside?.limit ?? kept?.limit ?? null;
        if (kept) used = m.to + kept.end;
        // A gym has more than the pair they name; only a top speaks for all of it.
        if (gym && found?.loads && !/\bonly\b/.test(before + after)) found = null;
      }
      if (found && found.max > (HEAVIEST_MADE[m.implement] ?? 1000)) found = null;
      const already = limits[m.implement];
      if (found) limits[m.implement] = already ? both(already, found) : found;
    });
  }
  return Object.keys(limits).length ? limits : null;
}

/** Names a person uses for the thing without saying what it is. */
const BY_NAME: ReadonlyArray<readonly [LimitedImplement, RegExp]> = [
  [
    "dumbbell",
    /\b(?:dumb?bells?|db'?s?|power ?blocks?|bowflex|nuobells?|iron ?masters?|select ?techs?|spin ?locks?|adjustables)\b/,
  ],
  ["kettlebell", /\b(?:kettle ?bells?|kb'?s?|kbells?)\b/],
  ["barbell", /\b(?:barbells?|(?:olympic|straight|rogue|garage) bar|(?<!(?:up|chin|dip|ab|protein|snack) )bar(?=.*\b(?:plates?|bumpers|iron)\b)|(?<=\b(?:plates?|bumpers|iron)\b.* )bar)\b/],
];

/**
 * A weight said beside one thing they lift with, in words nothing marks as somebody else's, past, lifted
 * or wished for, that `loadLimitsIn` could not read as a limit: worth asking about, never acting on.
 */
export function weightWorthAsking(
  message: string,
  theirs: WeightUnit = "lb"
): { implement: LimitedImplement; max: number; said: string } | null {
  if (!/\d/.test(message) || !nothingSaysOtherwise(message)) return null;
  const text = message
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(OTHER_THINGS, " ")
    .replace(LIGHTEST, " ");
  const unit = unitOf(text, theirs);
  const named = BY_NAME.filter(([, words]) => words.test(text));
  if (named.length !== 1 || FOR_A_LIFT.test(text)) return null;
  const [implement] = named[0];
  const weights = [...text.matchAll(new RegExp(Q, "g"))].filter(
    // "I'm 71 and…" is an age.
    (m) => m[2] || (!/\b(?:i'?m|i am|aged?)\s*$/.test(text.slice(0, m.index)) && !NOT_A_WEIGHT.test(text.slice(m.index + m[0].length)))
  );
  const said = weights.map((m) => m[2]).find(Boolean);
  // A bare number is a weight only as "25s", beside words that make it a top, or in a rising list.
  const rising = weights.length > 2 && weights.every((m, i) => !i || Number(m[1]) > Number(weights[i - 1][1]));
  const read = weights.filter((m) => m[2] || m[3] || said || rising || CEILING.test(text));
  // Plate by plate is a sum, not a top.
  if (!read.length || (implement === "barbell" && read.length > 1)) return null;
  const top = read
    .map((m) => ({ m, lb: inLb(m[1], m[2] ?? said, unit) }))
    .reduce((a, b) => (b.lb > a.lb ? b : a));
  if (top.lb < 2 || top.lb > (HEAVIEST_MADE[implement] ?? 1000)) return null;
  const kg = (top.m[2] ?? said)?.startsWith("k") ?? unit === "kg";
  return { implement, max: top.lb, said: `${Number(top.m[1])} ${kg ? "kg" : "lb"}` };
}
