// ============================================================================
// equipment-capability.ts — ONE answer to "what does this person have to train with", and
// "can this exercise be done with it". Pure: no db, no agent.
//
// Three readers used to disagree: the profile's rank list (exercise-variations.ts
// parseEquipment, no bands, "no equipment" read as nothing said), the daily session's
// constraint and the prompts. They all read this type now.
//
// THE STATEMENT decides how hard the list binds:
//   - `unstated`: nothing was said, or nothing was understood. Never a constraint, and
//     never an equipment claim: unknown prose is not enforced.
//   - `none`: they said they have nothing ("no equipment", "bodyweight only").
//   - `partial`: they named what they have (or what they lack). What is not named is not
//     offered. `strict` marks "only ..." / "just ..." / "no ..." wording and `none`: then
//     nothing outside the list may be added, not even by what was logged.
//   - `gym`: a gym in so many words, or a list only a gym has (a barbell beside a machine
//     or a cable stack). Nobody lists every machine in the building, so this is not a
//     filter: what it leaves out is still there.
// This parse is the SESSION reading: one day's request binds to exactly what it names. The
// standing reading of a profile (`standingCapability`) lifts that for a gym list.
// ============================================================================

import { loadWords, type WeightUnit } from "./display-words.js";
import { type LimitedImplement, type LoadLimit, type LoadLimits, loadLimitsIn } from "./load-limit-words.js";

export type SessionEquipment =
  | "barbell"
  | "dumbbell"
  | "kettlebell"
  | "machine"
  | "cable"
  | "bands"
  | "pull_up_bar"
  | "dip_station"
  | "bodyweight";

export type EquipmentStatement = "unstated" | "none" | "partial" | "gym";

export interface EquipmentCapability {
  recognized: boolean;
  restricted: boolean;
  allowed: SessionEquipment[];
  prohibited: SessionEquipment[];
  statement: EquipmentStatement;
  /** "only" / "just" / "no" wording, or nothing at all: the log never adds to it. */
  strict: boolean;
  /** The implements the text itself names, in vocabulary order (bodyweight only when said). */
  named: SessionEquipment[];
  /** How heavy an implement goes, when they said so (load-limit-words.ts). Absent: nobody said. */
  limits?: LoadLimits;
}

const ALL: readonly SessionEquipment[] = [
  "barbell",
  "dumbbell",
  "kettlebell",
  "machine",
  "cable",
  "bands",
  "pull_up_bar",
  "dip_station",
  "bodyweight",
];

/** Implements that put real weight on a lift. Bands and a bar to hang from do not. */
export const EXTERNAL_LOADS: readonly SessionEquipment[] = ["barbell", "dumbbell", "kettlebell", "machine", "cable"];

const IMPLEMENT_WORDS: ReadonlyArray<readonly [SessionEquipment, RegExp]> = [
  ["barbell", /\b(barbells?|bb|squat rack|power rack)\b/],
  ["dumbbell", /\b(dumbbells?|dumbells?|dbs?)\b/],
  ["kettlebell", /\b(kettlebells?|kbs?)\b/],
  ["machine", /\b(machines?|smith|leg press|hack squat|lat pulldown)\b/],
  ["cable", /\b(cables?|pulleys?)\b/],
  ["bands", /\b(bands?|tubing)\b/],
  ["pull_up_bar", /\b(?:(?:pull|chin)[- ]?ups?|door(?:way)?) bars?\b/],
  ["dip_station", /\b(dip (?:station|bars?|stand)s?|dipping bars?|parallel bars|parallettes)\b/],
  ["bodyweight", /\b(body ?weight|bw|calisthenics?)\b/],
];

const GYM_WORDS =
  /\b(full(?:y)? equipped|(?:full|commercial|regular|normal|big|proper|well[- ]equipped) gym|everything(?! (?:i|we)(?:'ve| have| own| got)\b(?! need))|globo|gym member(?:ship)?|(?:joined|joining|signed up (?:to|for|at)|have access to|back (?:at|in|to)) (?:a|the|my)(?: new| local)? gym)\b/;
// A gym they had and have no more is not a gym they have.
const LOST_GYM =
  /\b(?:cancell?ed|quit|left|lost|ended|dropped|stopped (?:paying for|going to)|gave up|no longer (?:have|go to)|don'?t (?:have|go to)) (?:a|the|my|our)?\s?(?:\w+ )?gym(?: member(?:ship)?)?\b|\bgym(?: member(?:ship)?)?(?:'s| is| has| was| ran)? (?:gone|over|ended|expired|out|cancell?ed|been cancell?ed|closed (?:down|for good))\b/g;
const NOTHING_WORDS =
  /\b(?:no|without|zero|don'?t have(?: any)?|do not have(?: any)?|haven'?t(?: got)?(?: any)?) (?:any )?(?:equipment|gear|kit|weights?|gym)\b|\bequipment[- ]?free\b|^(?:none|nothing)\b(?! (?:but|except|else|over|above|past|heavier|bigger|more))|^(?:no|n\/a)\.?$|\bnothing at all\b|\bnothing (?:here )?to (?:train|lift|work ?out) with\b/;
// "My gym's dumbbells stop at 50 lb": how heavy one thing goes in a gym that has the rest too.
const THEIR_GYM =
  "(?:my|our|the|this) (?!home|hotel|garage|apartment|building|condo|hostel|office|work|old|last)(?:\\w+ )?gym";
const GYM_WITH_A_TOP = new RegExp(
  `\\b(?:at|in) ${THEIR_GYM}\\b|\\b${THEIR_GYM}(?:'s| (?:only |just )?(?:has|have|goes|stops|tops)\\b)`
);
const NOT_THERE =
  /\b(?:closed|shut|instead of|not (?:at|in|going)|no longer|don'?t|without)\b[^.;]*\bgym\b|\bgym\b[^.;,]*\b(?:closed|shut|gone)\b/;
const PORTABLE_WORDS = /\b(hotel|travel|travelling|traveling|minimal(?: equipment| setup)?)\b/;
const ONLY_WORDS = /\b(only|just|nothing (?:but|except)|nothing else|that'?s (?:it|all))\b/;
// "no barbell or machines": the refusal covers the words joined to it, up to a comma, a stop
// or a turn of the sentence.
const REFUSAL =
  /\b(?:no|not|without|avoid|lack|don'?t have|do not have)\b(?:(?!\b(?:but|just|only|except|have)\b)[^,;.:])*/g;

const unique = (values: SessionEquipment[]): SessionEquipment[] => ALL.filter((e) => values.includes(e));
const wordsIn = (text: string): SessionEquipment[] =>
  // A leg press or a Smith machine named alone is a machine; "cable machine" is a cable stack too.
  unique(IMPLEMENT_WORDS.filter(([, re]) => re.test(text)).map(([eq]) => eq));

const UNSTATED: Readonly<EquipmentCapability> = Object.freeze({
  recognized: false,
  restricted: false,
  allowed: [],
  prohibited: [],
  statement: "unstated",
  strict: false,
  named: [],
});

/** `unit`: what a weight said without one is in. */
export function parseEquipmentCapability(value: unknown, unit: WeightUnit = "lb"): EquipmentCapability {
  const text = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ")
    // "no dumbbells over 30 lb" has dumbbells.
    .replace(
      /\bno (dumb?bells?|db'?s?|kettlebells?|kbs?) (?:over|above|heavier than|bigger than|past) (?=\d)/g,
      "$1 up to "
    )
    // "I sold my barbell" has none.
    .replace(
      /\b(?:sold|gave away|got rid of|returned|donated|broke|lost) (?:my|the|our|both|all)(?: my| the| our)? (?=(?:dumb?bells?|kettlebells?|barbells?|cables?|machines?|bands?)\b)/g,
      "no "
    );
  const capability = readCapability(text);
  const limits = capability.recognized ? loadLimitsIn(text, unit) : null;
  if (!limits) return capability;
  const held = Object.entries(limits).filter(
    ([implement]) => !capability.prohibited.includes(implement as SessionEquipment)
  );
  return held.length ? { ...capability, limits: Object.fromEntries(held) } : capability;
}

function readCapability(text: string): EquipmentCapability {
  if (!text) return { ...UNSTATED, allowed: [], prohibited: [], named: [] };

  const nothing = NOTHING_WORDS.test(text);
  const refused = (text.match(REFUSAL) ?? []).filter(
    (clause) => !NOTHING_WORDS.test(clause) && !/\bsmith\b/.test(clause)
  );
  const prohibited = unique(refused.flatMap(wordsIn).filter((e) => e !== "bodyweight"));
  const said = text.replace(REFUSAL, " ");
  const named = unique(wordsIn(said).filter((e) => !prohibited.includes(e)));
  // "My dumbbells only go up to 40" says how heavy they go, not that there is nothing else.
  const only = ONLY_WORDS.test(text.replace(/\bonly (?:go(?:es)?|reach(?:es)?|have (?:them|one|it))(?: up)? to (?=\d)/g, " "));

  const topped = /\d/.test(text) && GYM_WITH_A_TOP.test(text.replace(LOST_GYM, " ")) && !NOT_THERE.test(text);
  if (!nothing && (topped || GYM_WORDS.test(said.replace(LOST_GYM, " ")))) {
    return {
      recognized: true,
      restricted: prohibited.length > 0,
      allowed: unique(ALL.filter((e) => !prohibited.includes(e))),
      prohibited,
      statement: "gym",
      strict: false,
      named: [...ALL],
    };
  }

  const kit: SessionEquipment[] = named.filter((e) => e !== "bodyweight");
  if (!kit.length && !prohibited.length && (nothing || named.includes("bodyweight"))) {
    return {
      recognized: true,
      restricted: true,
      allowed: ["bodyweight"],
      prohibited: [],
      statement: "none",
      strict: true,
      named,
    };
  }

  let allowed: SessionEquipment[] = kit;
  // A hotel or a travel kit: the usual portable things beside whatever is named.
  if (!nothing && !only && PORTABLE_WORDS.test(said)) allowed = unique([...kit, "dumbbell", "bands"]);
  allowed = allowed.filter((e) => !prohibited.includes(e));
  // Bodyweight work is always there beside a named implement.
  if (allowed.length || nothing) allowed = unique([...allowed, "bodyweight"]);
  const recognized = allowed.length > 0 || prohibited.length > 0;
  if (!recognized) return { ...UNSTATED, allowed: [], prohibited: [], named: [] };
  const gymList = !only && !nothing && kit.includes("barbell") && (kit.includes("machine") || kit.includes("cable"));
  return {
    recognized,
    restricted: true,
    allowed,
    prohibited,
    statement: gymList ? "gym" : "partial",
    strict: !gymList && (only || nothing),
    named,
  };
}

/**
 * A capability as a STANDING fact. A gym's list is what the person thinks of first, not an
 * inventory, so it restricts nothing but what they said they do not have.
 */
export function standingCapability(capability: EquipmentCapability): EquipmentCapability {
  if (capability.statement !== "gym") return capability;
  return {
    ...capability,
    restricted: capability.prohibited.length > 0,
    allowed: ALL.filter((e) => !capability.prohibited.includes(e)),
  };
}

/** An open list plus the implements the log shows in use. A closed one, or a gym, is returned as it stands. */
export function withLoggedEquipment(
  capability: EquipmentCapability,
  logged: readonly SessionEquipment[]
): EquipmentCapability {
  if (capability.statement !== "partial" || capability.strict || !capability.allowed.length) return capability;
  const added = logged.filter((e) => !capability.prohibited.includes(e));
  return added.length ? { ...capability, allowed: unique([...capability.allowed, ...added]) } : capability;
}

/** Is this implement there to use? `unmentioned`: a list that does not say either way about a bar or a dip station. */
export function hasImplement(
  capability: EquipmentCapability,
  implement: SessionEquipment
): "yes" | "no" | "unmentioned" {
  if (capability.prohibited.includes(implement)) return "no";
  if (!capability.recognized || !capability.restricted || implement === "bodyweight") return "yes";
  if (!capability.allowed.length || capability.allowed.includes(implement)) return "yes";
  // People list weights and forget the bar over the door. Leaving it out is not a "no"
  // unless the wording closes the list.
  if (!capability.strict && (implement === "pull_up_bar" || implement === "dip_station")) return "unmentioned";
  return "no";
}

/** What an exercise takes: any ONE of these sets, each needed whole. `[[]]` needs nothing. */
export type ExerciseNeeds = SessionEquipment[][];

const STATION_NEEDS: ReadonlyArray<readonly [RegExp, ExerciseNeeds]> = [
  [/\bband(?:ed)?[- ]assisted (?:neutral[- ]grip )?(?:pull|chin)[- ]?ups?\b/, [["pull_up_bar", "bands"]]],
  [/\bassisted (?:[a-z]+[- ])*(?:pull|chin)[- ]?ups?\b/, [["machine"], ["pull_up_bar", "bands"]]],
  [/\bassisted (?:[a-z]+[- ])*dips?\b/, [["machine"], ["dip_station", "bands"]]],
  [
    /\b(?:pull|chin)[- ]?ups?\b|\bmuscle[- ]?ups?\b|\b(?:dead|active|bar) hangs?\b|\bhanging\b|\btoes[- ]to[- ]bar\b/,
    [["pull_up_bar"]],
  ],
  [/\b(?:bench|chair) dips?\b/, [[]]],
  [/\bdips?\b/, [["dip_station"]]],
  [/\binverted rows?\b/, [["barbell"], ["machine"]]],
];

// Names that say what they take without naming it. First match wins.
const NAME_NEEDS: ReadonlyArray<readonly [RegExp, ExerciseNeeds]> = [
  [/\bbackpack\b/, [[]]],
  [/\b(?:dumbbells?|dumbells?|db)\b|\barnold press\b/, [["dumbbell"]]],
  [/\b(?:kettlebells?|kb)\b/, [["kettlebell"]]],
  [/\b(?:bands?|banded)\b/, [["bands"]]],
  [
    /\b(?:cables?|pulley|rope|face pulls?|pushdowns?|push downs?|pressdowns?|pallof|crossovers?|straight[- ]arm)\b/,
    [["cable"], ["bands"]],
  ],
  [
    /\b(?:machine|smith|hack squat|leg press|leg extensions?|(?:leg|hamstring|lying|seated) curls?|pec deck|(?:lat )?pulldowns?|preacher)\b/,
    [["machine"], ["cable"]],
  ],
  [
    /\b(?:barbell|bb|back squat|front squat|zercher|safety bar|box squat|trap bar|landmine|t[- ]?bar|pendlay|meadows|ez[- ]?bar)\b/,
    [["barbell"]],
  ],
  [/\b(?:chest|seal)[- ]supported\b/, [["dumbbell"], ["machine"], ["barbell"]]],
  [/\bseated rows?\b/, [["cable"], ["machine"]]],
  [
    /\b(?:push[- ]?ups?|planks?|dead bugs?|bird dogs?|crunch(?:es)?|sit[- ]?ups?|russian twists?|ab wheel|rollouts?|leg raises?|hollow|side[- ]lying|clamshells?|donkey kicks?|mountain climbers?|burpees?|easy (?:walk|movement))\b/,
    [[]],
  ],
  [
    /\b(?:body ?weight|air) squats?\b|\bpistol\b|\bsit[- ]to[- ]stands?\b|\bnordic\b|\bhandstand\b|\bwall sits?\b|\bprone (?:y|t)\b/,
    [[]],
  ],
  [
    /\b(?:glute|hip) bridges?\b|\bsingle[- ]leg (?:hip thrusts?|calf raises?|glute bridges?)\b|\btibialis raises?\b/,
    [[]],
  ],
  // Done with or without weight: the load on the card decides (exerciseFit `loaded`).
  [/\b(?:split squats?|lunges?|step[- ]?ups?|single[- ]leg (?:rdl|romanian deadlift|deadlift))\b/, [[]]],
  [
    /\b(?:bench press|incline press|decline press|chest press|overhead press|shoulder press|military press|ohp|shrugs?|upright rows?|skull crushers?|close[- ]grip bench)\b/,
    [["barbell"], ["dumbbell"], ["machine"]],
  ],
  [
    /\b(?:deadlifts?|rdls?|romanian|good mornings?|hip thrusts?|bent[- ]?over rows?)\b/,
    [["barbell"], ["dumbbell"], ["kettlebell"]],
  ],
  [/\b(?:goblet|farmer'?s?|suitcase|carry|carries|swings?)\b/, [["dumbbell"], ["kettlebell"]]],
  [
    /\b(?:lateral raises?|front raises?|rear delt|reverse fl(?:y|ye|ies)|fl(?:y|ye|yes|ies)|curls?|tricep\w* extensions?|kickbacks?)\b/,
    [["dumbbell"], ["cable"], ["machine"]],
  ],
];

const STORED_WORDS: ReadonlyArray<readonly [RegExp, SessionEquipment]> = [
  [/\b(dumbbells?|dumbells?|db)\b/, "dumbbell"],
  [/\b(barbell|bb)\b/, "barbell"],
  [/\b(kettlebells?|kb)\b/, "kettlebell"],
  [/\b(resistance bands?|banded|bands?)\b/, "bands"],
  [/\b(cables?|pulley)\b/, "cable"],
  [/\b(machine|smith)\b/, "machine"],
];

/**
 * What an exercise takes to do, or null when neither its stored field nor its name says. A
 * bar or a dip station is a station the NAME gives away even where a field calls the lift
 * "bodyweight". Otherwise the stored field is authoritative.
 */
export function exerciseNeeds(exercise: unknown, storedEquipment?: unknown): ExerciseNeeds | null {
  const stored = String(storedEquipment ?? "").toLowerCase();
  const name = String(exercise ?? "").toLowerCase();
  for (const [re, needs] of STATION_NEEDS) if (re.test(name)) return needs;
  for (const [re, implement] of STORED_WORDS) if (re.test(stored)) return [[implement]];
  if (/\b(bodyweight|body ?only|calisthenics?|none)\b/.test(stored))
    return /\bband(?:s|ed)?\b/.test(name) ? [["bands"]] : [[]];
  for (const [re, needs] of NAME_NEEDS) if (re.test(name)) return needs;
  return null;
}

/**
 * The implements a lift's weight could come from, of the ones they have: what names the lift, else
 * whatever puts weight on. The one rule for which limit holds a lift and which one a set raises.
 */
export function loadImplements(needs: ExerciseNeeds | null, capability: EquipmentCapability): SessionEquipment[] {
  const external = (set: readonly SessionEquipment[]) => set.filter((one) => EXTERNAL_LOADS.includes(one));
  const have = (all: readonly SessionEquipment[]) =>
    [...new Set(all)].filter((one) => hasImplement(capability, one) === "yes");
  const own = needs?.filter((set) => external(set).length) ?? [];
  if (own.length) return have(own.flatMap(external));
  // A band's number is its own. A lunge takes whatever weight there is, and a lift nothing is
  // known about is loaded with one of the things they have.
  if (needs?.some((set) => set.includes("bands")) && !needs.some((set) => !set.length)) return [];
  return have(EXTERNAL_LOADS);
}

export type ExerciseFit = "fits" | "unmentioned" | "missing" | "unknown";

/**
 * Can this exercise be done with what there is? `unmentioned`: it takes a bar or a dip
 * station an open list never spoke about (the person's own lift stays, a new one is not
 * offered). `unknown`: nothing says what the lift takes. `loaded`: the card puts weight on
 * it, so a lift that could go unloaded still needs something to load it with.
 */
export function exerciseFit(
  capability: EquipmentCapability,
  exercise: unknown,
  storedEquipment?: unknown,
  opts: { loaded?: boolean } = {}
): ExerciseFit {
  if (!capability.recognized || !capability.restricted) return "fits";
  let needs = exerciseNeeds(exercise, storedEquipment);
  if (!needs) return "unknown";
  // A weight on the card needs something to load it with: the lift's own implement, or, for
  // one that could go unloaded, any. A band's or a pack's number is its own, and weight added
  // on a bar or a dip station is the person's business.
  if (opts.loaded && !/\b(?:band(?:s|ed)?|backpack)\b/i.test(String(exercise ?? ""))) {
    if (needs.some((set) => !set.length))
      return EXTERNAL_LOADS.some((e) => hasImplement(capability, e) === "yes") ? "fits" : "missing";
    needs = needs.filter((set) => !set.includes("bands") || set.includes("pull_up_bar") || set.includes("dip_station"));
  }
  let unmentioned = false;
  for (const set of needs) {
    const answers = set.map((e) => hasImplement(capability, e));
    if (answers.every((a) => a === "yes")) return "fits";
    if (answers.every((a) => a !== "no")) unmentioned = true;
  }
  return unmentioned ? "unmentioned" : "missing";
}

export function inferExerciseEquipment(exercise: unknown, storedEquipment?: unknown): SessionEquipment | null {
  const stored = String(storedEquipment ?? "").toLowerCase();
  const name = String(exercise ?? "").toLowerCase();
  // A classified exercise row is authoritative. Consult name heuristics only
  // when that explicit field is absent/unrecognized; otherwise "DB Hip Thrust"
  // or "DB Deadlift" would be mislabeled barbell by its movement-family noun.
  if (/\b(dumbbells?|dumbells?|\bdb\b)\b/.test(stored)) return "dumbbell";
  if (/\b(barbell|\bbb\b)\b/.test(stored)) return "barbell";
  if (/\b(kettlebells?|\bkb\b)\b/.test(stored)) return "kettlebell";
  if (/\b(resistance bands?|banded)\b/.test(stored)) return "bands";
  if (/\b(cables?|pulley)\b/.test(stored)) return "cable";
  if (/\b(machine|smith)\b/.test(stored)) return "machine";
  if (/\b(bodyweight|calisthenics?)\b/.test(stored)) return "bodyweight";

  if (/\b(dumbbells?|dumbells?|\bdb\b)\b/.test(name)) return "dumbbell";
  if (/\b(kettlebells?|\bkb\b)\b/.test(name)) return "kettlebell";
  if (/\b(resistance bands?|banded)\b/.test(name)) return "bands";
  if (/\b(cables?|pulley|rope pushdown)\b/.test(name)) return "cable";
  if (/\b(machine|smith|hack squat|leg press|lat pulldown|assisted pull[ -]?up)\b/.test(name)) return "machine";
  if (/\b(barbell|\bbb\b|back squat|front squat|deadlift|good morning|hip thrust)\b/.test(name)) return "barbell";
  if (
    /\b(bodyweight|push[ -]?up|pull[ -]?up|chin[ -]?up|plank|dead bug|glute bridge|inverted row|pike push[ -]?up|easy walk|easy movement)\b/.test(
      name
    )
  )
    return "bodyweight";
  return null;
}

export function equipmentCompatibility(
  capability: EquipmentCapability,
  equipment: SessionEquipment | null
): "compatible" | "incompatible" | "unknown" {
  if (!capability.recognized || !capability.restricted) return "unknown";
  if (equipment == null) return capability.allowed.length ? "unknown" : "compatible";
  if (capability.prohibited.includes(equipment)) return "incompatible";
  if (capability.allowed.length && !capability.allowed.includes(equipment)) return "incompatible";
  return "compatible";
}

// ---- the words ----------------------------------------------------------------------

const PLAIN: Readonly<Record<SessionEquipment, string>> = {
  barbell: "a barbell",
  dumbbell: "dumbbells",
  kettlebell: "kettlebells",
  machine: "machines",
  cable: "cables",
  bands: "bands",
  pull_up_bar: "a pull-up bar",
  dip_station: "a dip station",
  bodyweight: "bodyweight",
};

/** "dumbbells, bands and a pull-up bar". */
export function equipmentWords(equipment: readonly SessionEquipment[]): string {
  const words = equipment.map((e) => PLAIN[e]);
  return words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : (words[0] ?? "");
}

/** "up to 25 lb" / "10 lb, 15 lb and 25 lb": how heavy one implement goes, as they would say it. */
export function limitWords(limit: LoadLimit, unit: WeightUnit = "lb"): string {
  if (!limit.loads) return `up to ${loadWords(limit.max, unit)}`;
  const each = limit.loads.map((load) => loadWords(load, unit));
  return each.length > 1 ? `${each.slice(0, -1).join(", ")} and ${each[each.length - 1]}` : `of ${each[0]}`;
}

/** What they have, with how heavy it goes where they said: "dumbbells up to 25 lb and bands". */
export function equipmentWithLimits(capability: EquipmentCapability, unit: WeightUnit = "lb"): string {
  const words = capability.allowed.map((implement) => {
    const limit = capability.limits?.[implement as LimitedImplement];
    return limit ? `${PLAIN[implement]} ${limitWords(limit, unit)}` : PLAIN[implement];
  });
  return words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : (words[0] ?? "");
}

// What every prompt that writes a load is told. Pounds, as stored.
function limitsPrompt(capability: EquipmentCapability): string {
  const limits = Object.entries(capability.limits ?? {}) as Array<[LimitedImplement, LoadLimit]>;
  if (!limits.length) return "";
  const each = limits.map(([implement, limit]) => {
    const what = limit.loads
      ? `${PLAIN[implement]}: only ${limit.loads.join(", ")} lb`
      : `${PLAIN[implement]}: nothing over ${limit.max} lb`;
    return implement === "barbell" ? `${what} in all, bar included` : implement === "dumbbell" ? `${what} in each hand` : what;
  });
  return ` HOW HEAVY THEIR WEIGHTS GO (${each.join("; ")}). Never write a target_weight past that or between two weights they have: at the top, progress by reps (up to about 25), then a slow lowering or a pause, then a harder variation.`;
}

/** What a coach prompt is told about the equipment. One paragraph, no data dump. */
export function equipmentPromptBlock(
  capability: EquipmentCapability,
  opts: { steady?: boolean; refused?: readonly string[] } = {}
): string {
  const lacks = capability.prohibited.length ? ` They do NOT have ${equipmentWords(capability.prohibited)}.` : "";
  const load = EXTERNAL_LOADS.some((e) => hasImplement(capability, e) === "yes");
  // The riskier rungs are asked about one at a time (bodyweight-progress.ts), never planned in.
  const rungs =
    " Never add an inverted or feet-high pike press, a nordic, an archer push-up, a pistol or a pull-up negative yourself: Cairn asks them about those." +
    (opts.steady
      ? " Keep to steady movements: nothing head-down, nothing balanced on one leg under load. Progress those with reps, a slower tempo and pauses."
      : "") +
    (opts.refused?.length ? ` They have said no to: ${opts.refused.join(", ")}. Leave those out.` : "");
  if (capability.statement === "unstated")
    return "NO EQUIPMENT PROFILE ON RECORD: prefer movements that work in a normal gym, and keep at least one option per pattern that needs nothing but bodyweight.";
  if (capability.statement === "none")
    return "EQUIPMENT: NONE, by their own word. Every movement must need nothing but bodyweight and the floor (a sturdy step or a loaded backpack is fine). Never program a barbell, dumbbell, cable, machine, band or bar, and never pulling on a table, a door or other furniture. Progress by reps, then a harder variation."  + rungs;
  if (capability.statement === "gym")
    return `AVAILABLE EQUIPMENT: a gym (${equipmentWords(capability.named)}).${lacks} Bias the main lifts toward heavier compound options they can progress on.${limitsPrompt(capability)}`;
  const list = capability.allowed.length ? ` ${equipmentWords(capability.allowed)}, and nothing else.` : "";
  return `AVAILABLE EQUIPMENT:${list}${lacks} Every movement must be one they can do with this.${
    load
      ? " Bias the main lifts toward heavier compound options they can progress on."
      : " There is no real weight to add, so progress by reps, then a harder variation, and never by pulling on a table, a door or other furniture." + rungs
  }${limitsPrompt(capability)}`;
}
