// Exercise canonicalization — the strength brain's movement de-duplication and
// muscle-group classification. The deterministic FLOOR under elite program
// intelligence (mirrors src/repo/marker-canon.ts for labs and src/art.ts's
// resolveConcept for artwork).
//
// Two problems it solves:
//  1. CLASSIFICATION. Exercises arrive with a free-form (or missing) muscle_group,
//     so the volume picture is wrong: a bench press with no group lands in "other",
//     and there's no `core`/`forearms`/`mobility` concept at all. classifyMuscleGroup
//     maps a name → ONE canonical primary group from the taxonomy below; canonicalGroup
//     folds legacy/free-form values onto it.
//  2. DUPLICATION. "Dead hang" and "Dead hang timed" are the same movement logged
//     under two names, splitting one lift's history into parallel series.
//     normalizedExerciseKey folds the non-distinguishing variants; planExerciseMerges
//     proposes the concrete merges (the write lives in repo/exercises.mergeExercises).
//
// Constitution: this only ever surfaces a canonical GROUP and plain-words bands —
// never a 0-100 score. Classification MERGES/labels for analysis; it never changes
// what the athlete typed as the exercise name on a logged set.

import { keptRead, type KeptRead } from "./kept-read.js";
import { db } from "../db.js";
import { createAliasStore } from "./canon-aliases.js";
import { copyFlat, copyRows, requestMemo } from "./request-memo.js";

// ---- THE CANONICAL MUSCLE-GROUP TAXONOMY (authoritative) --------------------
// Every exercise resolves to exactly one of these. `core`, `forearms`, `mobility`
// are first-class groups (they were missing — which is why core/grip/stretch work
// was invisible). Order is a sensible display order (push → pull → legs → trunk).
export const MUSCLE_GROUPS = [
  "chest",
  "shoulders",
  "rear delts",
  "triceps",
  "back",
  "biceps",
  "forearms",
  "quads",
  "hamstrings",
  "glutes",
  "calves",
  "core",
  "mobility",
] as const;

export type MuscleGroup = (typeof MUSCLE_GROUPS)[number];

// Groups trained by single-joint work — the smaller plate jump in progression, and
// the slot a stand-in must match when composition re-points an isolation exercise.
export const ISOLATION_GROUPS: ReadonlySet<MuscleGroup> = new Set<MuscleGroup>([
  "biceps",
  "triceps",
  "rear delts",
  "calves",
  "forearms",
]);

const LOWER_BODY: ReadonlySet<MuscleGroup> = new Set<MuscleGroup>(["quads", "hamstrings", "glutes", "calves"]);

export function bodyRegion(group: MuscleGroup): "upper" | "lower" | "trunk" | "mobility" {
  if (group === "core") return "trunk";
  if (group === "mobility") return "mobility";
  return LOWER_BODY.has(group) ? "lower" : "upper";
}

// Weekly working-set landmarks per group — the band thresholds (RP-style volume
// landmarks, adapted). PLAIN-WORDS framing only: consumers report "low / productive
// / high", NEVER the raw numbers as a score. mobility is non-counting (null).
export const MUSCLE_LANDMARKS: Record<string, { low: number; high: number } | null> = {
  chest: { low: 10, high: 22 },
  back: { low: 10, high: 25 },
  shoulders: { low: 8, high: 22 },
  "rear delts": { low: 6, high: 16 },
  biceps: { low: 6, high: 20 },
  triceps: { low: 6, high: 20 },
  quads: { low: 8, high: 20 },
  hamstrings: { low: 6, high: 16 },
  glutes: { low: 6, high: 16 },
  calves: { low: 6, high: 16 },
  core: { low: 6, high: 20 },
  forearms: { low: 4, high: 16 },
  mobility: null,
};

// ---- per-group recovery half-lives (the muscle model's TIME axis) -----------
// How long a dose of work on a group stays materially present, expressed as the
// hours in which HALF of it has dissipated. Fatigue is not a boolean with a cliff
// — a group is loaded by an amount that fades — and it does not fade at one rate
// for every group. Consumed by repo/hybrid-load.muscleResidual; MOBILITY is
// non-loading (null), exactly as it is non-counting in MUSCLE_LANDMARKS.
//
// RATIONALE (why these numbers, in bands rather than false precision):
//  - LARGE, ECCENTRICALLY-LOADED groups sit at ~48–72 h. They carry the most
//    contractile tissue per session, take the most eccentric damage, and are the
//    ones whose soreness is still obvious two days out: quads/glutes (squat and
//    lunge braking), hamstrings (the slowest of all — hinge and sprint eccentrics
//    are the classic multi-day DOMS), `back` (lats AND spinal erectors fold here,
//    and erectors are loaded axially by nearly every compound), chest.
//  - MID groups (~36–48 h): shoulders and triceps see high weekly frequency as
//    secondary movers on every press, so they are given a middling constant;
//    core and calves recover briskly but are hit by nearly everything.
//  - SMALL ISOLATION groups sit at ~24–36 h: biceps, rear delts, forearms. Little
//    tissue, short lever, mostly single-joint work — genuinely fresh the next day,
//    which is the single biggest correction over the old flat 2-day cliff.
// These are coaching constants, not measurements. They set how fast an INTERNAL
// residual falls; no number here is ever shown to the athlete.
export const MUSCLE_RECOVERY_HALF_LIFE_H: Record<string, number | null> = {
  hamstrings: 66,
  quads: 60,
  glutes: 60,
  back: 60,
  chest: 54,
  shoulders: 42,
  triceps: 36,
  calves: 36,
  core: 36,
  forearms: 30,
  biceps: 30,
  "rear delts": 24,
  mobility: null,
};

// The default for a group with no entry — the mid-band constant, so an unknown
// group behaves like an ordinary one rather than never decaying.
export const DEFAULT_RECOVERY_HALF_LIFE_H = 42;

export function recoveryHalfLifeHours(group: string | null | undefined): number | null {
  const g = canonicalGroup(group ?? null);
  if (!g) return null;
  const configured = MUSCLE_RECOVERY_HALF_LIFE_H[g];
  if (configured === null) return null; // explicitly non-loading (mobility)
  return configured ?? DEFAULT_RECOVERY_HALF_LIFE_H;
}

// ---- friendly muscle words (the athlete-facing name of a canonical group) ----
// Canonical keys are an ANALYSIS taxonomy — "rear delts" and "forearms" are gym
// shorthand, not how a calm sentence names a body part. Every surface a person
// reads goes through here; the canonical key stays the machine register. Groups
// whose canonical key already reads naturally map to themselves, so this is a
// complete mapping rather than a partial override with a silent fallback.
const FRIENDLY_GROUP_WORDS: Record<MuscleGroup, string> = {
  chest: "chest",
  shoulders: "shoulders",
  "rear delts": "rear shoulders",
  triceps: "triceps",
  back: "back",
  biceps: "biceps",
  forearms: "grip and forearms",
  quads: "quads",
  hamstrings: "hamstrings",
  glutes: "glutes",
  calves: "calves",
  core: "core",
  mobility: "mobility",
};

// One canonical group in athlete-facing words. Unknown/free-form input is folded
// through canonicalGroup first; anything that still will not resolve comes back
// as trimmed lowercase text rather than an underscore key or a raw column value.
export function friendlyGroupWords(group: string | null | undefined): string {
  const canonical = canonicalGroup(group ?? null);
  if (canonical) return FRIENDLY_GROUP_WORDS[canonical];
  return String(group ?? "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// A short list of groups as one plain phrase ("quads and hamstrings"). Caps at
// two by default — a calm sentence names what matters, not an inventory.
export function plainGroupWords(groups: Array<string | null | undefined>, max = 2): string | null {
  const words: string[] = [];
  for (const g of groups) {
    const word = friendlyGroupWords(g);
    if (!word || words.includes(word)) continue;
    words.push(word);
    if (words.length >= Math.max(1, max)) break;
  }
  if (!words.length) return null;
  if (words.length === 1) return words[0];
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

export function isMobility(group: string | null | undefined): boolean {
  return canonicalGroup(group ?? null) === "mobility";
}

// Prep / activation / stretching is not a loaded lift. Name-first so an agent-minted
// "Ankle Rocker" with no stored group still cannot pick up progressive overload.
const PREP_MOVEMENT_NAME =
  /\b(?:rocker|mobility|activation|warm[- ]?up|stretch|prep|90\/90|hip switch|foam roll|pull[- ]?aparts?|openers?)\b/i;

export function isPrepMovement(name: string | null | undefined): boolean {
  const raw = String(name ?? "").trim();
  if (!raw) return false;
  if (PREP_MOVEMENT_NAME.test(raw)) return true;
  return classifyMuscleGroup(raw) === "mobility";
}

// ---- name normalization -----------------------------------------------------
// Lowercase, fold non-alphanumerics to spaces, collapse + trim. Used for matching.
// Pure string → string, asked ~100k times by one Today open over a few hundred distinct
// names: answered from a bounded process-wide table (pure, so it never goes stale).
const PURE_NAME_CACHE_MAX = 4096;
const normalizedNames = new Map<string, string>();
const normalizedKeys = new Map<string, string>();
function remembered(cache: Map<string, string>, input: string, value: string): string {
  if (cache.size >= PURE_NAME_CACHE_MAX) cache.clear();
  cache.set(input, value);
  return value;
}

export function normalizeExerciseName(raw: string): string {
  if (typeof raw === "string") {
    const hit = normalizedNames.get(raw);
    if (hit !== undefined) return hit;
  }
  const value = String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return typeof raw === "string" ? remembered(normalizedNames, raw, value) : value;
}

// Placeholder names a faithful importer sometimes carries in place of a movement — a
// Garmin strength set whose movement the watch could not classify arrives as
// "UNKNOWN". There is nothing for the resolver to fold such a name onto, so the
// importer parks the set for naming instead of minting a row, and every read that
// still meets one (legacy rows) skips it.
const PLACEHOLDER_EXERCISE_NAMES = new Set(["unknown", "other", "misc", "exercise", "workout"]);
export function isPlaceholderExerciseName(name: string | null | undefined): boolean {
  return PLACEHOLDER_EXERCISE_NAMES.has(normalizeExerciseName(String(name ?? "")));
}

// Fold a simple English plural to its singular for KEYING only (never for display).
// Strip a single trailing "s" only when the token is long enough to be a real word
// (>3 chars) and doesn't already end in "ss" — so "extensions" → "extension",
// "pulldowns" → "pulldown", "raises" → "raise", "curls" → "curl", "triceps" →
// "tricep", while "press"/"abs" (ss / too short) stay intact. Conservative: it only
// ever removes ONE trailing "s", so it can't collapse two genuinely different words.
export function foldPluralToken(t: string): string {
  return t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t;
}

// The MERGE key for duplicate detection. CONSERVATIVE: we only drop tokens that do
// NOT distinguish a movement — "timed" (a mode, not a different lift) and a trailing
// "machine"/"-machine" qualifier when it's just describing the same station — and we
// singularize each token (a plural is the same movement: "Leg Extensions" ≡ "Leg
// Extension"). We do NOT strip implement words (barbell vs dumbbell ARE different
// lifts), so the key stays tight. "Dead hang" / "Dead hang timed" → "dead hang".
const NON_DISTINGUISHING = new Set(["timed"]);
export function normalizedExerciseKey(name: string): string {
  if (typeof name === "string") {
    const hit = normalizedKeys.get(name);
    if (hit !== undefined) return hit;
  }
  const tokens = normalizeExerciseName(name).split(" ").filter(Boolean);
  const kept = tokens.filter((t) => !NON_DISTINGUISHING.has(t)).map(foldPluralToken);
  const value = (kept.length ? kept : tokens.map(foldPluralToken)).join(" ");
  return typeof name === "string" ? remembered(normalizedKeys, name, value) : value;
}

// Cairn's own vocabulary is abbreviated the way a lifter writes on a phone
// ("Incline DB Press"); catalog names and the exercise-guide dataset spell
// implements out. Expanding before keying lets those meet WITHOUT loosening the
// key — "DB" becomes "dumbbell", so a dumbbell press still cannot collapse onto
// a barbell one. Shared with the guide matcher so the two never drift.
export const EXERCISE_ABBREVIATIONS: Record<string, string> = {
  db: "dumbbell",
  dbs: "dumbbell",
  bb: "barbell",
  kb: "kettlebell",
  kbs: "kettlebell",
  ohp: "overhead press",
  rdl: "romanian deadlift",
  bw: "bodyweight",
};

export function expandExerciseAbbreviations(name: string): string {
  const tokens = normalizeExerciseName(name).split(" ").filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const expansion = EXERCISE_ABBREVIATIONS[tokens[i]];
    if (expansion) {
      const parts = expansion.split(" ").filter(Boolean);
      out.push(...parts);
      // Multi-word expansions ("ohp" → "overhead press") are re-tokenized; a
      // following token already covered by the expansion ("OHP Press") is not
      // keyed twice.
      while (i + 1 < tokens.length && parts.includes(tokens[i + 1])) i += 1;
    } else {
      out.push(tokens[i]);
    }
  }
  return out.join(" ");
}

/** Merge key with abbreviations spelled out first. Identity keys stay on normalizedExerciseKey. */
export function expandedExerciseKey(name: string): string {
  return normalizedExerciseKey(expandExerciseAbbreviations(name));
}

// The SWAP-SLOT key: additionally strips implement/equipment tokens so a lift and its
// re-implemented sibling ("Barbell Bench Press" ↔ "DB Bench Press") resolve to the
// same PLAN SLOT — the plan often names one implement while the athlete logs another,
// and a rotate-in must still find where that movement lives. Deliberately looser than
// normalizedExerciseKey and used ONLY for swap-target resolution, never for
// dedup/merges (barbell vs dumbbell stay distinct lifts everywhere else).
const IMPLEMENT_TOKENS = new Set([
  "barbell", "bb", "dumbbell", "dumbbells", "db", "kettlebell", "kb",
  "machine", "smith", "cable", "ez", "trap", "hex", "bar", "landmine", "band", "banded",
]);
export function movementKey(name: string): string {
  const tokens = normalizeExerciseName(name).split(" ").filter(Boolean);
  const kept = tokens.filter((t) => !IMPLEMENT_TOKENS.has(t) && !NON_DISTINGUISHING.has(t));
  return (kept.length ? kept : tokens).join(" ");
}

// Deterministic implement phrase for art prompts when the exercise row has no
// equipment tag yet. First matching token wins; "bar" is skipped (too generic).
// LOADED_IMPLEMENT_RE is derived from these keys so `db`/`bb` cannot drift.
const IMPLEMENT_PHRASE: Record<string, string> = {
  barbell: "a barbell",
  bb: "a barbell",
  dumbbell: "dumbbells",
  dumbbells: "dumbbells",
  db: "dumbbells",
  kettlebell: "a kettlebell",
  kb: "a kettlebell",
  machine: "a machine",
  smith: "a smith machine",
  cable: "a cable machine",
  ez: "an EZ bar",
  trap: "a trap bar",
  hex: "a hex bar",
  landmine: "a landmine",
  band: "a band",
  banded: "a band",
};
const LOADED_IMPLEMENT_EXTRA = ["rope", "ropes", "plate", "plates"] as const;

function escapeImplementToken(token: string): string {
  return token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function loadedImplementAlternation(): string {
  const forms = new Set<string>(LOADED_IMPLEMENT_EXTRA);
  for (const key of Object.keys(IMPLEMENT_PHRASE)) {
    forms.add(key);
    if (key.length > 2 && !key.endsWith("s")) forms.add(`${key}s`);
  }
  return [...forms]
    .sort((a, b) => b.length - a.length)
    .map(escapeImplementToken)
    .join("|");
}

const LOADED_IMPLEMENT_RE = new RegExp(`\\b(?:${loadedImplementAlternation()})\\b`);
const WEIGHTED_OR_ASSISTED_RE = /\b(weighted|assisted)\b/;
// Classic unloaded gymnastics / calisthenics names. Match the movement key so
// "Neutral-Grip Pull-Up" still counts, and require the name not to say weighted
// or assisted (those are a loaded/assisted variant of the same pattern).
const BODYWEIGHT_MOVE_RE = /\b(pull[- ]?ups?|chin[- ]?ups?|push[- ]?ups?|dips?|planks?)\b/;
// Hangs are bodyweight only as dead-hang / hanging holds — never Olympic
// "hang clean" / "hang snatch" / "hang power clean".
const HANG_HOLD_RE =
  /\bdead\s+hangs?\b|\bhanging\b|\bbar\s+hangs?\b|\bhangs?\s+(?:holds?|time|for\s+time)\b|\bhangs?$/;

function equipmentSignalsBodyweight(equipment: string): boolean {
  return (
    /\bbody\s*only\b/.test(equipment) ||
    /\bbodyweight\b/.test(equipment) ||
    equipment === "none" ||
    equipment === "body"
  );
}

function isHangHoldName(text: string): boolean {
  return HANG_HOLD_RE.test(text);
}

// True when a null target_weight on this movement should render as BW. False
// for barbell/cable/machine names (null there is an unanchored load — open).
export function isKnownBodyweightMovement(name: string, equipment?: string | null): boolean {
  const norm = expandExerciseAbbreviations(name);
  if (!norm) return false;
  if (WEIGHTED_OR_ASSISTED_RE.test(norm)) return false;
  const equip = expandExerciseAbbreviations(equipment ?? "");
  if (equip && LOADED_IMPLEMENT_RE.test(equip)) return false;
  if (LOADED_IMPLEMENT_RE.test(norm)) return false;
  if (equip && equipmentSignalsBodyweight(equip)) return true;
  const key = movementKey(expandExerciseAbbreviations(name));
  return (
    BODYWEIGHT_MOVE_RE.test(key) ||
    BODYWEIGHT_MOVE_RE.test(norm) ||
    isHangHoldName(key) ||
    isHangHoldName(norm)
  );
}

export function detectImplement(name: string): string | null {
  const tokens = normalizeExerciseName(name).split(" ").filter(Boolean);
  for (const token of tokens) {
    const phrase = IMPLEMENT_PHRASE[token];
    if (phrase) return phrase;
  }
  return null;
}

// ---- legacy / free-form group → canonical group -----------------------------
// Folds the inconsistent values already in the DB onto the taxonomy. legs→quads
// (knee-dominant default), posterior→hamstrings, abs→core, grip→forearms, etc.
const GROUP_ALIASES: Record<string, MuscleGroup> = {
  legs: "quads",
  leg: "quads",
  quad: "quads",
  quadriceps: "quads",
  posterior: "hamstrings",
  "posterior chain": "hamstrings",
  hams: "hamstrings",
  hamstring: "hamstrings",
  hammies: "hamstrings",
  glute: "glutes",
  butt: "glutes",
  abs: "core",
  ab: "core",
  abdominals: "core",
  abdominal: "core",
  trunk: "core",
  obliques: "core",
  grip: "forearms",
  forearm: "forearms",
  wrist: "forearms",
  "rear delt": "rear delts",
  "rear deltoid": "rear delts",
  "rear deltoids": "rear delts",
  delts: "shoulders",
  deltoid: "shoulders",
  deltoids: "shoulders",
  shoulder: "shoulders",
  pecs: "chest",
  pec: "chest",
  lats: "back",
  lat: "back",
  bicep: "biceps",
  tricep: "triceps",
  triceps: "triceps",
  calf: "calves",
  calve: "calves",
  mobility: "mobility",
  stretch: "mobility",
  stretching: "mobility",
  cardio: "mobility", // a misfiled cardio tag → non-counting (never a strength group)
};

const VALID = new Set<string>(MUSCLE_GROUPS);

export function canonicalGroup(rawGroup: string | null | undefined): MuscleGroup | null {
  if (rawGroup == null) return null;
  const norm = normalizeExerciseName(rawGroup);
  if (!norm) return null;
  if (VALID.has(norm)) return norm as MuscleGroup;
  if (GROUP_ALIASES[norm]) return GROUP_ALIASES[norm];
  return null;
}

// ---- classification KB ------------------------------------------------------
// Ordered [group, matchers]. FIRST match wins, so list more-specific patterns
// before general ones (e.g. "rear delt"/"face pull" before generic shoulder/row;
// "leg curl" before "curl"; "leg extension" before "extension"). Matchers run
// against the normalized name (spaces between words). Conservative on purpose —
// returns null when nothing matches, and the caller leaves the group unset.
const CLASSIFY_RULES: Array<[MuscleGroup, RegExp[]]> = [
  // --- mobility / activation (non-counting) — match before anything loaded ---
  [
    "mobility",
    [
      /\b90 90\b/,
      /hip switch/,
      /\bstretch/,
      /mobility/,
      /cat cow/,
      /\bcars\b/,
      /world s greatest/,
      /\bopener\b/,
      /\bdrill\b/,
      /thoracic rotation/,
      /\bfoam roll/,
      /\brocker\b/,
      /\bwarm ?up\b/,
      /\bactivation\b/,
      /\bpull ?aparts?\b/,
    ],
  ],
  // --- core / trunk ---
  ["core", [/\bplank/, /\bcrunch/, /\bsit up/, /\bab\b/, /\babs\b/, /\bab /, /dead bug/, /hollow/, /\bpallof/, /\bl sit/, /hanging (leg|knee) raise/, /leg raise/, /knee raise/, /russian twist/, /\bwoodchop/, /\bcable rotation/, /\boblique/, /\bbird dog/, /\bbicycle\b/, /toe touch/, /\bv up/, /\brollout/, /ab wheel/, /\bsuitcase/]],
  // --- forearms / grip / carries ---
  // ("grip" as a hand position — close/wide/neutral grip — names a variant of another
  //  lift, never grip work: "Close-Grip Bench Press" is triceps, "Wide-Grip Pulldown" back.)
  ["forearms", [/dead hang/, /\bhang\b/, /farmer/, /\bcarry\b/, /\bcarries\b/, /^(?!.*\b(?:close|wide|narrow|neutral|reverse|mixed|underhand|overhand|pronated|supinated|parallel|hammer|medium|snatch|v|single|double) grip\b).*\bgrip/, /wrist (curl|roller|extension)/, /\bplate pinch/, /\bgripper/, /finger/]],
  // --- calves + anterior tibialis (before generic legs) ---
  ["calves", [/calf/, /\bcalves/, /\btib(ialis)?\b/, /\btib raise/, /dorsiflex/, /\btoe raise/, /seated calf/, /standing calf/]],
  // --- lifts whose NAME also reads as another group: matched before glutes ("kickback"),
  //     chest ("bench", "dip") and the rest, so the group agrees with classifyPattern's
  //     family. A chest dip leans forward onto the chest; every other dip, a triceps
  //     kickback with a dumbbell, a bench dip and a close-grip bench are triceps work.
  ["chest", [/\bchest dips?\b/, /\b(?:lean|leaning|forward) dips?\b/]],
  ["triceps", [/\btriceps? (?:kickbacks?|dips?)\b/, /\b(?:db|dumbbells?) kickbacks?\b/, /\bdips?\b/, /close grip bench/, /\bcgbp\b/]],
  // --- hamstrings / hinge / posterior ---
  ["hamstrings", [/leg curl/, /lying curl/, /seated curl/, /\bham(string)?\b/, /\brdl\b/, /romanian/, /stiff leg/, /stiff legged/, /good morning/, /nordic/, /\bdeadlift/, /\bglute ham/, /\bghr\b/, /\b(?:kettlebell|kb) swings?\b/]],
  // --- glutes (incl. hip abduction) ---
  ["glutes", [/hip thrust/, /glute bridge/, /\bbridge\b/, /\bglute/, /\bkickback/, /abduction/, /abductor/, /lateral (band )?walk/, /monster walk/, /clamshell/, /\bbird dog\b/]],
  // --- quads / knee-dominant ---
  ["quads", [/squat/, /leg press/, /leg extension/, /\blunge/, /split squat/, /\bstep up/, /\bhack\b/, /\bsissy/, /\bwall sit/, /\bquad/, /goblet/, /pistol/, /\bsit to stands?\b/]],
  // --- rear delts (before shoulders + back) ---
  ["rear delts", [/face pull/, /rear delt/, /reverse (fly|pec|flye|delt)/, /rear (fly|flye|raise)/, /\bband pull apart/, /\bypt\b/, /\bprone y\b/, /\bprone t\b/]],
  // --- shoulders / vertical & lateral pressing ---
  ["shoulders", [/overhead press/, /\bohp\b/, /shoulder press/, /military press/, /\barnold/, /lateral raise/, /side raise/, /front raise/, /\bdelt/, /\bshoulder\b/, /\bpike push/, /\bhandstand/, /upright row/, /\bshrug/, /\blandmine press/]],
  // --- a SUPPORTED row is a row: the pad ("chest-supported", "incline bench row") must
  //     not read as chest work ---
  ["back", [/\bchest supported\b/, /\bsupported rows?\b/, /\bseal rows?\b/, /\bbench rows?\b/, /\bincline (?:db |dumbbell |bench )?rows?\b/]],
  // --- chest / horizontal pressing ---
  ["chest", [/bench press/, /\bbench\b/, /incline (db|dumbbell|barbell|press|bench)/, /decline (press|bench)/, /chest press/, /chest fly/, /\bpec(toral)? (fly|deck)/, /\bpec deck/, /\bpush up/, /\bpushup/, /\bcable (fly|crossover)/, /\bflye?\b/, /\bchest\b/]],
  // --- triceps (before generic press/pushdown) ---
  ["triceps", [/triceps/, /\btricep/, /pushdown/, /push down/, /skull crusher/, /\bskullcrusher/, /overhead extension/, /jm press/]],
  // --- back / horizontal & vertical pulling ---
  ["back", [/pull up/, /pullup/, /chin up/, /chinup/, /pulldown/, /pull down/, /\blat\b/, /\blats\b/, /\brow\b/, /seated row/, /cable row/, /bent over row/, /\bt bar/, /\bpullover/, /\bback extension/, /hyperextension/, /\bpull/, /\bback\b/]],
  // --- biceps ---
  ["biceps", [/\bcurl\b/, /\bcurls\b/, /\bbicep/, /\bchin\b/, /\bpreacher/, /\bhammer/, /\bconcentration curl/, /\bspider curl/, /\bez bar curl/]],
];

// Classify an exercise NAME → a canonical primary group, or null when unknown.
// Pure name → group over a fixed rule table, asked for the same few hundred names again
// and again by every read that groups a plan or a log: remembered like the names above.
const classifiedGroups = new Map<string, MuscleGroup | null>();

export function classifyMuscleGroup(name: string): MuscleGroup | null {
  const norm = normalizeExerciseName(name);
  if (!norm) return null;
  const hit = classifiedGroups.get(norm);
  if (hit !== undefined) return hit;
  let found: MuscleGroup | null = null;
  outer: for (const [group, regexes] of CLASSIFY_RULES) {
    for (const re of regexes)
      if (re.test(norm)) {
        found = group;
        break outer;
      }
  }
  if (classifiedGroups.size >= PURE_NAME_CACHE_MAX) classifiedGroups.clear();
  classifiedGroups.set(norm, found);
  return found;
}

// Resolve the best group for an exercise given its raw name AND any stored group:
// a stored (canonicalized) group wins; else classify by name. The PRIMARY rule: reconcile
// and merge planning read it here, and muscle-credit.ts (`muscleCreditFor` /
// `primaryMuscleGroup`) builds every set's credit on it. Never re-derive it inline.
export function resolveGroup(name: string, storedGroup: string | null | undefined): MuscleGroup | null {
  return canonicalGroup(storedGroup ?? null) ?? classifyMuscleGroup(name);
}

// A HIGH-PRECISION subset of the classifier: it returns a group ONLY for names whose
// PRIMARY MOVER is unambiguous, so it's safe to OVERRIDE a clearly-wrong stored group
// (the corruption case: a "Wide-Grip Pulldown" imported as muscle_group "forearms").
// It deliberately EXCLUDES the contested single-token matches a program legitimately
// files differently (a bare "curl"/"press"/"fly", "dip", "pullover", or a plain
// "deadlift" some file under back) — those stay the agent's / the user's call. Returns
// null when the name isn't unambiguous, so the caller leaves the stored group alone.
const AUTHORITATIVE_GROUP_RULES: Array<[MuscleGroup, RegExp[]]> = [
  ["core", [/\bplank/, /\bcrunch/, /\bsit up/, /dead bug/, /hanging (leg|knee) raise/, /ab wheel/, /\bpallof/]],
  ["forearms", [/dead hang/, /farmer.*(carry|carries|walk)/, /wrist (curl|roller|extension)/]],
  ["calves", [/calf raise/, /calf press/]],
  ["hamstrings", [/leg curl/, /lying (leg )?curl/, /seated (leg )?curl/, /romanian deadlift/, /\brdl\b/, /good morning/]],
  ["glutes", [/hip thrust/, /glute bridge/]],
  ["quads", [/\bsquat\b/, /leg press/, /leg extension/, /hack squat/, /split squat/]],
  ["back", [/pulldown/, /pull down/, /pull up/, /pullup/, /chin up/, /chinup/, /lat pulldown/]],
  // A close-grip bench is triceps work: it never overrides a stored triceps group.
  ["chest", [/^(?!.*\bclose grip\b).*bench press/, /chest press/]],
  ["shoulders", [/overhead press/, /\bohp\b/, /shoulder press/, /military press/, /lateral raise/]],
];
export function authoritativeGroup(name: string): MuscleGroup | null {
  const norm = normalizeExerciseName(name);
  if (!norm) return null;
  for (const [group, regexes] of AUTHORITATIVE_GROUP_RULES) {
    for (const re of regexes) if (re.test(norm)) return group;
  }
  return null;
}

// ---- exercise_aliases (the persisted dedup decisions) -----------------------
// Mirrors marker_aliases on the shared canon-alias store. Defensive (guarded): never
// throws if the table isn't present yet (it's created in db.ts as CREATE TABLE IF NOT
// EXISTS on boot).
const aliasStore = createAliasStore({
  table: "exercise_aliases",
  keyColumn: "alias",
  valueColumns: ["canonical"],
  listOrderBy: "canonical, alias",
  guarded: true,
});

export function getExerciseAlias(alias: string): { canonical: string } | null {
  return aliasStore.get(normalizeExerciseName(alias)) as { canonical: string } | null;
}

export function setExerciseAlias(alias: string, canonical: string, source = "agent"): void {
  const a = normalizeExerciseName(alias);
  const c = String(canonical ?? "").replace(/\s+/g, " ").trim();
  if (!a || !c) return;
  aliasStore.set(a, [c], source);
}

export function listExerciseAliases(): Array<{ alias: string; canonical: string; source: string }> {
  return aliasStore.list();
}

// ---- THE name → stored exercise resolver ------------------------------------
// Exercise names arrive from everywhere — a composed session item, an agent's
// proposal, a chat message, a Garmin import — and the catalog stores exactly ONE
// spelling per movement. Comparing raw `exercises.name` is what let a composed
// "Incline DB Press" and the logged "Incline Dumbbell Press" read as two different
// lifts on the same morning, even though an alias row already joined them: the
// aliases were being WRITTEN and never READ. Every reader that compares a name
// against the catalog goes through here instead of its own COLLATE NOCASE.
//
// The ladder, strongest tier first (it stops at the first hit):
//   1. the exact stored name (COLLATE NOCASE) — the previous behavior, unchanged;
//   2. ONE alias hop (`exercise_aliases`) onto a stored canonical;
//   3. `normalizedExerciseKey` equality against the catalog — and when the hop in
//      (2) landed on a canonical that no longer exists (a broken or misspelled
//      alias row, which the live catalog has), the hop target is keyed too, so a
//      dead alias still resolves instead of falling off the end;
//   4. `expandedExerciseKey` equality ("DB" → "dumbbell"), UNIQUE hit only — an
//      input whose expanded key also PREFIXES a longer name ("DB Bench Press" vs
//      "DB Bench Press Incline") is ambiguous and deliberately resolves to nothing.
// Ties inside tiers 3 and 4 go to the row with the most logged sets (then the
// lowest id) — the same survivor rule planExerciseMerges uses, so a catalog that
// still holds duplicates resolves to the row a merge would have kept.
//
// It never writes: resolving is a read. The write-side self-alignment (recording
// the typed spelling as an alias) stays in findOrCreateExercise.
export interface ResolvedExerciseName {
  /** The stored `exercises.name` when the input resolves to a row; else the cleaned input. */
  canonical: string;
  /** The stored row's id, or null when nothing in the catalog matches. */
  exercise_id: number | null;
  /**
   * The identity key two names can be compared on: `exercise:<id>` when the name
   * resolves to a stored row, else `movement:<normalizedExerciseKey>`. That shape is
   * the one `movement_key` has always been persisted in — never widen it, or stored
   * outcome rows stop matching freshly computed ones.
   */
  key: string;
}

function exerciseCatalog(): Array<{ id: number; name: string }> {
  return requestMemo("exercise_catalog", exerciseCatalogRead, copyRows);
}

function exerciseCatalogRead(): Array<{ id: number; name: string }> {
  try {
    return (db.prepare(`SELECT id, name FROM exercises ORDER BY id`).all() as any[]).map((r) => ({
      id: Number(r.id),
      name: String(r.name),
    }));
  } catch {
    return [];
  }
}

// The most logged of them. Their sets are counted only when there are two to choose between, so
// one more set never makes every name in the catalog resolve again.
function bestCatalogRow<T extends { id: number }>(rows: T[]): T | null {
  if (rows.length < 2) return rows[0] ?? null;
  const count = db.prepare(`SELECT COUNT(*) AS n FROM logged_sets WHERE exercise_id = ?`);
  const sets = new Map(rows.map((row) => [row.id, Number((count.get(row.id) as { n: number }).n)]));
  return [...rows].sort((a, b) => sets.get(b.id)! - sets.get(a.id)! || a.id - b.id)[0];
}

function storedExerciseRow(name: string): { id: number; name: string } | null {
  try {
    const row = db.prepare(`SELECT id, name FROM exercises WHERE name = ? COLLATE NOCASE LIMIT 1`).get(name) as any;
    return row ? { id: Number(row.id), name: String(row.name) } : null;
  } catch {
    return null;
  }
}

export function resolveExerciseName(name: string): ResolvedExerciseName {
  if (typeof name !== "string") return resolveExerciseNameRead(name);
  return requestMemo(`resolve_exercise_name:${name}`, () => resolveExerciseNameRead(name), copyFlat);
}

/**
 * Do two spellings name the same lift? Equal resolver keys (the same stored row, or
 * the same movement key when neither is stored), or equal conservative keys. For a
 * reader matching a STORED subject — an expectation's `subject_key`, a learned
 * modifier's — against today's exercise name, where a lowercase literal compare left
 * every alias-spelled subject ("Incline DB Press") permanently unmatched.
 */
export function sameLiftName(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = String(a ?? "").trim();
  const right = String(b ?? "").trim();
  if (!left || !right) return false;
  if (left.toLowerCase() === right.toLowerCase()) return true;
  const leftKey = resolveExerciseName(left).key;
  if (leftKey && leftKey === resolveExerciseName(right).key) return true;
  const leftNorm = normalizedExerciseKey(left);
  return !!leftNorm && leftNorm === normalizedExerciseKey(right);
}

/** `sameLiftName` against any of `names`, resolving each of them once however many are asked. */
export function sameLiftAsAny(names: readonly string[]): (name: string) => boolean {
  const spellings = new Set<string>();
  const keys = new Set<string>();
  const norms = new Set<string>();
  for (const raw of names) {
    const name = String(raw ?? "").trim();
    if (!name) continue;
    spellings.add(name.toLowerCase());
    keys.add(resolveExerciseName(name).key);
    norms.add(normalizedExerciseKey(name));
  }
  keys.delete("");
  norms.delete("");
  return (raw) => {
    const name = String(raw ?? "").trim();
    if (!name) return false;
    return (
      spellings.has(name.toLowerCase()) ||
      keys.has(resolveExerciseName(name).key) ||
      norms.has(normalizedExerciseKey(name))
    );
  };
}

function resolveExerciseNameRead(name: string): ResolvedExerciseName {
  const raw = String(name ?? "").trim();
  const norm = normalizeExerciseName(raw);
  if (!norm) return { canonical: "", exercise_id: null, key: "" };
  const hit = (row: { id: number; name: string }): ResolvedExerciseName => ({
    canonical: row.name,
    exercise_id: row.id,
    key: `exercise:${row.id}`,
  });
  const miss = (): ResolvedExerciseName => ({
    canonical: cleanExerciseName(raw) || raw,
    exercise_id: null,
    key: `movement:${normalizedExerciseKey(raw) || norm}`,
  });

  // (1) exact stored name.
  const exact = storedExerciseRow(raw);
  if (exact) return hit(exact);

  // (2) one alias hop. A hop onto a canonical that no longer exists is not a dead
  //     end — the target becomes a second search text for the key tiers below.
  const searchTexts = [raw];
  const alias = getExerciseAlias(norm);
  if (alias?.canonical) {
    const canonical = String(alias.canonical).trim();
    if (canonical) {
      const aliased = storedExerciseRow(canonical);
      if (aliased) return hit(aliased);
      if (normalizeExerciseName(canonical) !== norm) searchTexts.push(canonical);
    }
  }

  const catalog = exerciseCatalog();
  if (!catalog.length) return miss();

  // (3) conservative key equality (plurals + "timed" folded, implements intact).
  for (const text of searchTexts) {
    const key = normalizedExerciseKey(text);
    if (!key) continue;
    const best = bestCatalogRow(catalog.filter((e) => normalizedExerciseKey(e.name) === key));
    if (best) return hit(best);
  }

  // (4) abbreviation-aware equality, UNIQUE hit only.
  for (const text of searchTexts) {
    const expanded = expandedExerciseKey(text);
    if (!expanded) continue;
    const matches: Array<{ id: number; name: string }> = [];
    let ambiguous = false;
    for (const row of catalog) {
      const rowKey = expandedExerciseKey(row.name);
      if (rowKey === expanded) matches.push(row);
      else if (rowKey.startsWith(`${expanded} `)) ambiguous = true;
    }
    if (ambiguous) continue;
    const best = bestCatalogRow(matches);
    if (best) return hit(best);
  }

  return miss();
}

/** The identity key two names can be compared on. Thin sugar over resolveExerciseName. */
export function exerciseIdentityKey(name: string): string {
  return resolveExerciseName(name).key;
}

// ---- the bodyweight LADDER: one progression across assist / bodyweight / load ----
// On a bodyweight pattern the load is a SIGN (negative = assist, null = bodyweight,
// positive = added load), so "Assisted Pull-Up", "Band-Assisted Pull-Up",
// "Neutral-Grip Pull-Up" and "Weighted Pull-Up" are rungs of ONE ladder, not four
// lifts. The name is never the sign — only the history is. The catalog still keeps
// them as separate rows (the resolver above is deliberately strict, and a merge is
// the athlete's call); this key only lets PROGRESSION read the ladder as one series.
//
// Deliberately tight: after the assist/load/grip qualifiers come off, what remains
// must be EXACTLY one bare bodyweight pattern. "Incline Push-Up" or "Ring Dip" keep
// their own history; a chin-up (supinated) is its own ladder, never a pull-up's.
const LADDER_QUALIFIERS = new Set([
  "assisted", "assist", "weighted", "band", "banded", "machine", "bodyweight", "bw",
  "neutral", "wide", "close", "narrow", "grip",
]);
// ("ups" is too short for foldPluralToken, so the spaced plurals are listed.)
const LADDER_PATTERNS: Record<string, string> = {
  "pull up": "pull up",
  "pull ups": "pull up",
  pullup: "pull up",
  "chin up": "chin up",
  "chin ups": "chin up",
  chinup: "chin up",
  "push up": "push up",
  "push ups": "push up",
  pushup: "push up",
  dip: "dip",
};
export function bodyweightLadderKey(name: string): string | null {
  const tokens = normalizeExerciseName(name)
    .split(" ")
    .filter(Boolean)
    .map(foldPluralToken)
    .filter((t) => !LADDER_QUALIFIERS.has(t));
  return LADDER_PATTERNS[tokens.join(" ")] ?? null;
}

// The stored rows whose logged history is THIS lift's progression series: its own
// resolved row, plus — on a bodyweight ladder only — the rows it REPLACED. A
// predecessor is a same-ladder row whose last logged set predates this row's first
// one (a swap that minted a new row: "Assisted Pull-Up" rotated out, "Neutral-Grip
// Pull-Up" rotated in). Variants trained side by side overlap in time and keep their
// own series. A row with nothing logged yet inherits every same-ladder row with
// history. Own row first; empty when the name resolves to nothing.
// A light change key over exactly what the lineage read touches — logged sets,
// sessions and exercise rows (a name checksum, since a rename edits in place) — so the
// per-row history aggregate is read once per data change, not once per call. Every
// prescription, working-weight and progress read of a ladder lift lands here.
export function trainingRowsSignature(): string {
  try {
    const r = db
      .prepare(
        `SELECT (SELECT COUNT(*) || ':' || COALESCE(MAX(id),0) FROM logged_sets) AS ls,
                (SELECT COUNT(*) || ':' || COALESCE(MAX(id),0) FROM sessions) AS s,
                (SELECT COUNT(*) || ':' || COALESCE(MAX(id),0) || ':' || COALESCE(SUM(LENGTH(name) * id),0) FROM exercises) AS e`
      )
      .get() as { ls?: string; s?: string; e?: string } | undefined;
    return `${r?.ls}|${r?.s}|${r?.e}`;
  } catch {
    return `nocache:${Math.random()}`;
  }
}

type LineageRow = { id: number; name: string; first_date: string | null; last_date: string | null };
let lineageRowsMemo: KeptRead<LineageRow[]> | null = null;

function lineageRows(): LineageRow[] {
  lineageRowsMemo = keptRead(lineageRowsMemo, "", trainingRowsSignature, readLineageRows);
  return lineageRowsMemo.value;
}

function readLineageRows(): LineageRow[] {
  return db
    .prepare(
      `SELECT e.id AS id, e.name AS name, MIN(s.date) AS first_date, MAX(s.date) AS last_date
         FROM exercises e
         LEFT JOIN logged_sets ls ON ls.exercise_id = e.id
         LEFT JOIN sessions s ON s.id = ls.session_id
        GROUP BY e.id`
    )
    .all() as LineageRow[];
}

export function progressionLineageIds(name: string): number[] {
  const own = resolveExerciseName(name);
  if (own.exercise_id == null) return [];
  const ownId = own.exercise_id;
  const ladder = bodyweightLadderKey(own.canonical);
  if (!ladder) return [ownId];
  try {
    const rows = lineageRows();
    const ownFirst = rows.find((r) => Number(r.id) === ownId)?.first_date ?? null;
    const predecessors = rows
      .filter((r) => Number(r.id) !== ownId && r.last_date != null)
      .filter((r) => bodyweightLadderKey(String(r.name)) === ladder)
      .filter((r) => ownFirst == null || String(r.last_date) < String(ownFirst))
      .map((r) => Number(r.id));
    return [ownId, ...predecessors];
  } catch {
    return [ownId];
  }
}

// The LAST-RESORT WRITE key. On top of the abbreviation expansion it drops the
// three STATION words that say where a movement is loaded rather than what it is —
// "cable", "machine", "bar". A rope hammer curl IS a cable movement, so "Cable Rope
// Hammer Curl" and "Rope Hammer Curl" are one lift the athlete typed twice; the
// live catalog carried both.
//
// Used ONLY by findOrCreateExercise, only for EQUALITY, and only after every
// stronger tier has missed — never for reads, merges or plan-slot matching. It is
// deliberately narrower than movementKey, which also drops dumbbell/barbell/
// kettlebell (those ARE different lifts). The cost is documented and accepted: a
// station qualifier is the ONLY difference this tier forgives, so a newly typed
// "<movement> machine" reuses an existing "<movement>" row rather than opening a
// second series. It only ever affects a name being written for the FIRST time — it
// never merges rows that already exist, and the athlete can still split them.
const RELAXABLE_STATION_TOKENS = new Set(["cable", "machine", "bar"]);
export function implementRelaxedExerciseKey(name: string): string {
  const tokens = expandExerciseAbbreviations(name).split(" ").filter(Boolean);
  const kept = tokens
    .filter((t) => !RELAXABLE_STATION_TOKENS.has(t) && !NON_DISTINGUISHING.has(t))
    .map(foldPluralToken);
  return (kept.length ? kept : tokens.map(foldPluralToken)).join(" ");
}

// ---- agentic exercise understanding (messy input → canonical name + profile) -
// When a user types a descriptive/messy exercise title ("incline db bench 3x10 lol")
// it must normalize to a clean, reusable display name AND profile its muscle group +
// mode, so the next time a variant of the same input arrives it self-aligns. Mirrors
// the marker-canon flow (a deterministic FLOOR + a PURE validator for the agentic
// reconciliation). Constitution: no scores; this only ever cleans a label and
// resolves a canonical GROUP.

// Known acronyms / implement abbreviations that should NOT be Title-Cased into
// "Db"/"Bb". Keyed by normalized (lowercase) token → the canonical casing.
const ACRONYM_CASING: Record<string, string> = {
  db: "DB",
  bb: "BB",
  kb: "KB",
  rdl: "RDL",
  ohp: "OHP",
  cgbp: "CGBP",
  ez: "EZ",
  ghr: "GHR",
  ghd: "GHD",
  jm: "JM",
  ttb: "TTB",
  bw: "BW",
  ssb: "SSB",
  amrap: "AMRAP",
};

// Title-case connectors that look deliberate when left lowercase. Used both to
// detect intentional casing and to keep them lower when we retitle a messy name.
const TITLE_CONNECTORS = new Set(["of", "on", "to", "the", "and", "with", "a", "for"]);

function isShortAllCaps(token: string): boolean {
  return /^[A-Z]{1,4}$/.test(token);
}

function isParenthetical(token: string): boolean {
  return /^\(.*\)$/.test(token);
}

// A WORD is intentionally cased (preserve verbatim) when:
//   - its FIRST character is uppercase — including mixed internals and hyphen
//     tails ("ZTest", "McGill", "Push-up", "Bent-over"). Do not re-case hyphen
//     sub-parts of a word that already starts uppercase.
//   - OR it is all-caps ≤4 chars (DB, RDL, OHP)
//   - OR it is a lowercase connector and not the first word
//   - OR it is a parenthetical ("(cable)")
// A word starting lowercase (and not a connector/parenthetical) is messy and
// triggers title-casing of the whole name.
function isIntentionallyCasedWord(token: string, isFirst: boolean): boolean {
  if (!token) return false;
  if (isParenthetical(token)) return true;
  if (isShortAllCaps(token)) return true;
  if (/^[A-Z]/.test(token)) return true;
  const lower = token.toLowerCase();
  if (ACRONYM_CASING[lower] && token === ACRONYM_CASING[lower]) return true;
  if (!isFirst && TITLE_CONNECTORS.has(lower) && token === lower) return true;
  return false;
}

function looksIntentionallyCased(tokens: string[]): boolean {
  return tokens.length > 0 && tokens.every((t, i) => isIntentionallyCasedWord(t, i === 0));
}

// Filler / noise tokens to strip from a messy title before cleaning.
const FILLER_TOKENS = new Set([
  "lol",
  "thingy",
  "thing",
  "ish",
  "heavyish",
  "lightish",
  "easyish",
  "hardish",
  "kinda",
  "sorta",
  "idk",
  "today",
  "again",
  "stuff",
]);

// Trailing set/rep/load notation to strip: "3x10", "3×10", "x12", "@ 55",
// "for time", "for reps", "amrap", a bare trailing "@55". CONSERVATIVE — only
// strips at the END of the string, so an in-name token is left alone.
function stripSetRepNotation(s: string): string {
  let out = s;
  // Run a few passes so chained trailing notation ("3x10 @ 55") all comes off.
  for (let i = 0; i < 4; i++) {
    const before = out;
    out = out
      .replace(/\s+for\s+(time|reps|distance)\s*$/i, "")
      .replace(/\s+amrap\s*$/i, "")
      // sets x reps:  3x10, 3 x 10, 4×8, 5x5
      .replace(/\s+\d+\s*[x×]\s*\d+\s*$/i, "")
      // bare rep count with x:  x12, ×8
      .replace(/\s+[x×]\s*\d+\s*$/i, "")
      // load:  @ 55, @55, @ 55lb, @135 lbs
      .replace(/\s+@\s*\d+(\.\d+)?\s*(lb|lbs|kg|kgs)?\s*$/i, "")
      // a trailing bare set count:  "3 sets", "for 3 sets"
      .replace(/\s+(for\s+)?\d+\s*sets?\s*$/i, "")
      .trim();
    if (out === before) break;
  }
  return out;
}

// Strip emoji and other symbol pictographs (kept ASCII-conservative — we already
// fold to spaces via normalizeExerciseName for matching, but cleanExerciseName
// preserves casing so it does its own light scrub).
function stripEmoji(s: string): string {
  // Remove anything outside the basic printable Latin/symbol range we care about.
  // This drops emoji + pictographs without touching letters, digits, common punctuation.
  return s
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}]/gu, "")
    // Variation selector (FE0F) + zero-width joiner (200D) stripped separately — a
    // combining/format char inside the range class above trips a lint rule.
    .replace(/\u{FE0F}/gu, "")
    .replace(/\u{200D}/gu, "");
}

// Produce a clean, reusable canonical DISPLAY name from a messy raw title.
// Never returns empty — falls back to a trimmed version of the raw input.
export function cleanExerciseName(raw: string): string {
  const original = String(raw ?? "");
  let s = stripEmoji(original).replace(/\s+/g, " ").trim();
  s = stripSetRepNotation(s);
  // Drop filler tokens (case-insensitive). NB: we do NOT blanket-strip a trailing
  // "ish" — that mangled real movements ("Finish"/"Spanish"/"Swish"); the few
  // intensity-ish words ("heavyish") are listed in FILLER_TOKENS instead.
  const tokens = s
    .split(/\s+/)
    .filter(Boolean)
    .filter((t) => !FILLER_TOKENS.has(t.toLowerCase()))
    .filter(Boolean);
  // Preserve verbatim only when every word looks INTENTIONALLY cased: first
  // character uppercase (ZTest, McGill, Push-up — hyphen tails stay as typed),
  // a short all-caps token (DB, KB, RDL, OHP, SSB, EZ), a lowercase connector
  // that is not the first word (of/on/to/the/and/with/a/for), or a parenthetical.
  // Mixed-mess ("Bench press", "bEnch Press") is retitled. Snake_case always
  // retitles. Parentheticals may stay lowercase ("Face Pull (cable)").
  const joined = tokens.join(" ").trim();
  if (joined && !/_/.test(joined) && looksIntentionallyCased(tokens)) {
    return joined.length > 80 ? joined.slice(0, 80).trim() : joined;
  }
  // Title-Case each word, but keep known acronyms/implements sensible.
  const titleCaseSegment = (seg: string): string => {
    const segLower = seg.toLowerCase();
    if (ACRONYM_CASING[segLower]) return ACRONYM_CASING[segLower];
    return seg ? seg.charAt(0).toUpperCase() + seg.slice(1).toLowerCase() : seg;
  };
  const cased = tokens.map((t, i) => {
    const lower = t.toLowerCase();
    if (i > 0 && TITLE_CONNECTORS.has(lower)) return lower;
    if (ACRONYM_CASING[lower]) return ACRONYM_CASING[lower];
    // hyphenated word: case each segment ("t-bar" → "T-Bar")
    if (t.includes("-")) {
      return t.split("-").map(titleCaseSegment).join("-");
    }
    return titleCaseSegment(t);
  });
  let clean = cased.join(" ").trim();
  if (clean.length > 80) clean = clean.slice(0, 80).trim();
  // Never empty — fall back to a trimmed raw (also length-capped, emoji-scrubbed).
  if (!clean) {
    clean = stripEmoji(original).replace(/\s+/g, " ").trim().slice(0, 80).trim();
  }
  return clean || original.trim().slice(0, 80);
}

// Movements whose name implies a HOLD / duration → log time, not reps.
const TIMED_PATTERNS: RegExp[] = [
  /\bplank/,
  /side plank/,
  /dead hang/,
  /\bhang\b/,
  /wall sit/,
  /hollow (hold|body)/,
  /\bl sit/,
  /\bl-sit/,
  /\bhold\b/,
  /isometric/,
  /farmer.*(carry|carries|walk)/,
  /\bcarry\b/,
  /\bcarries\b/,
  /loaded carry/,
  /for time/,
  // Static stretches are held, not counted. A controlled-rep drill that merely says
  // "stretch" (World's Greatest Stretch, a dynamic stretch) stays reps.
  /\bcouch stretch/,
  /\bpigeon\b/,
  /\bchild s pose\b/,
  /\b(?:hip flexor|hamstring|quad|calf|pec|doorway|sleeper|lat|frog|butterfly|static) stretch/,
];

// Detect whether an exercise should be logged as a timed hold or as reps.
export function detectExerciseMode(name: string): "reps" | "timed" {
  const norm = normalizeExerciseName(name);
  if (!norm) return "reps";
  for (const re of TIMED_PATTERNS) if (re.test(norm)) return "timed";
  return "reps";
}

// PURE validator of an agent's exercise reconciliation — mirrors planMarkerMerges /
// planExerciseMerges so the safety guards are unit-testable without an agent and no
// DB write is implied here. Each group folds 1+ messy/variant inputs onto ONE clean
// canonical. Guards, in order:
//   - every member must be a VERBATIM input name (matched by normalized name);
//   - the canonical must be a real member OR a cleanExerciseName of one;
//   - a group is accepted when it folds ≥2 variants onto one canonical OR cleans a
//     single messy member (canonical ≠ member's raw display);
//   - resolve group via resolveGroup(canonical, g.group);
//   - resolve mode via (g.mode==='timed' ? 'timed' : detectExerciseMode(canonical)).
// Returns one alias row per NON-canonical member ({rawNorm → canonical}); a member
// whose norm equals the canonical's norm is skipped (no self-alias). Conservative:
// groups with no valid members are dropped.
export function planExerciseAliases(
  items: Array<{ name: string }>,
  groups: Array<{ members: string[]; canonical: string; group?: string | null; mode?: string | null }>
): Array<{ rawNorm: string; canonical: string; group: MuscleGroup | null; mode: "reps" | "timed" }> {
  const validItems = Array.isArray(items) ? items.filter((i) => i && String(i.name ?? "").trim()) : [];
  // normalized name → the verbatim display name the user actually used.
  const byNorm = new Map<string, string>();
  for (const i of validItems) {
    const display = String(i.name).replace(/\s+/g, " ").trim();
    const norm = normalizeExerciseName(display);
    if (norm && !byNorm.has(norm)) byNorm.set(norm, display);
  }

  const out: Array<{ rawNorm: string; canonical: string; group: MuscleGroup | null; mode: "reps" | "timed" }> = [];
  const seen = new Set<string>(); // dedupe rawNorm across groups (first valid wins)

  for (const g of Array.isArray(groups) ? groups : []) {
    const rawMembers: string[] = Array.isArray((g as any)?.members)
      ? (g as any).members.map((x: any) => String(x ?? "").replace(/\s+/g, " ").trim()).filter(Boolean)
      : [];
    // Keep only members that are VERBATIM inputs (by normalized match).
    const members: string[] = rawMembers
      .map((m) => byNorm.get(normalizeExerciseName(m)))
      .filter((m): m is string => !!m);
    // Dedupe member displays.
    const distinctMembers: string[] = [...new Set(members)];
    if (distinctMembers.length === 0) continue;

    // Resolve the canonical: prefer the agent's canonical when it's a real member or
    // a clean version of one; else clean the first member.
    const rawCanonical = String((g as any)?.canonical ?? "").replace(/\s+/g, " ").trim();
    const rawCanonNorm = normalizeExerciseName(rawCanonical);
    let canonical: string;
    if (rawCanonNorm && byNorm.has(rawCanonNorm)) {
      // canonical names an actual member verbatim — clean it for display.
      canonical = cleanExerciseName(byNorm.get(rawCanonNorm)!);
    } else if (rawCanonical && distinctMembers.some((m) => normalizeExerciseName(cleanExerciseName(m)) === rawCanonNorm)) {
      // canonical equals the cleaned form of a member — accept it.
      canonical = rawCanonical;
    } else if (rawCanonical) {
      // canonical is foreign to the members — reject (be conservative), fall back to
      // cleaning the first member instead.
      canonical = cleanExerciseName(distinctMembers[0]);
    } else {
      canonical = cleanExerciseName(distinctMembers[0]);
    }
    if (!canonical) continue;
    const canonNorm = normalizeExerciseName(canonical);

    // Accept only a REAL fold: ≥2 variants, OR a single messy member being cleaned
    // (its raw differs from the canonical).
    const nonCanonMembers = distinctMembers.filter((m) => normalizeExerciseName(m) !== canonNorm);
    if (nonCanonMembers.length === 0) continue; // nothing to alias (all already canonical)

    const group = resolveGroup(canonical, (g as any)?.group ?? null);
    const mode: "reps" | "timed" = (g as any)?.mode === "timed" ? "timed" : detectExerciseMode(canonical);

    for (const m of nonCanonMembers) {
      const rawNorm = normalizeExerciseName(m);
      if (!rawNorm || rawNorm === canonNorm || seen.has(rawNorm)) continue;
      seen.add(rawNorm);
      out.push({ rawNorm, canonical, group, mode });
    }
  }
  return out;
}

// PURE rename planner — the single-member half of the same reconciliation. A group
// with exactly ONE verbatim member whose canonical is a genuinely different spelling
// (not just casing) is the agent saying "this lift is called X". planExerciseAliases
// deliberately refuses such a canonical as foreign, so for years it fell on the
// floor; here it becomes a rename PROPOSAL, and repo.renameExercise's guards decide
// whether it lands or waits for a person. Never a placeholder, never a self-rename,
// first proposal per member wins.
export function planExerciseRenames(
  items: Array<{ name: string }>,
  groups: Array<{ members: string[]; canonical: string }>
): Array<{ from: string; into: string }> {
  const byNorm = new Map<string, string>();
  for (const i of Array.isArray(items) ? items : []) {
    const display = String(i?.name ?? "").replace(/\s+/g, " ").trim();
    const norm = normalizeExerciseName(display);
    if (norm && !byNorm.has(norm)) byNorm.set(norm, display);
  }
  const out: Array<{ from: string; into: string }> = [];
  const seen = new Set<string>();
  for (const g of Array.isArray(groups) ? groups : []) {
    const members = [
      ...new Set(
        (Array.isArray((g as any)?.members) ? (g as any).members : [])
          .map((m: unknown) => byNorm.get(normalizeExerciseName(String(m ?? ""))))
          .filter((m: unknown): m is string => typeof m === "string")
      ),
    ] as string[];
    if (members.length !== 1) continue;
    const from = members[0];
    const into = cleanExerciseName(String((g as any)?.canonical ?? "").replace(/\s+/g, " ").trim());
    if (!into || isPlaceholderExerciseName(into)) continue;
    const fromNorm = normalizeExerciseName(from);
    if (normalizeExerciseName(into) === fromNorm || seen.has(fromNorm)) continue;
    seen.add(fromNorm);
    out.push({ from, into });
  }
  return out;
}

// PURE merge planner: cluster the given exercise names by normalizedExerciseKey and,
// for any cluster with ≥2 distinct names, propose merging the others INTO the
// "primary" (the name with the most logged sets when counts are provided, else the
// shortest/cleanest name). No DB writes — the write lives in repo.mergeExercises.
// When `names` is omitted, reads the current distinct exercise names from the DB.
export function planExerciseMerges(
  names?: Array<{ name: string; sets?: number }>
): Array<{ from: string; into: string; reason: string }> {
  let rows: Array<{ name: string; sets: number }>;
  if (names && names.length) {
    rows = names.map((n) => ({ name: String(n.name ?? "").trim(), sets: Number(n.sets) || 0 })).filter((n) => n.name);
  } else {
    try {
      rows = (
        db
          .prepare(
            `SELECT e.name AS name, COUNT(ls.id) AS sets
               FROM exercises e LEFT JOIN logged_sets ls ON ls.exercise_id = e.id
              GROUP BY e.id`
          )
          .all() as any[]
      ).map((r) => ({ name: String(r.name), sets: Number(r.sets) || 0 }));
    } catch {
      rows = [];
    }
  }
  const clusters = new Map<string, Array<{ name: string; sets: number }>>();
  for (const r of rows) {
    const key = normalizedExerciseKey(r.name);
    if (!key) continue;
    (clusters.get(key) ?? clusters.set(key, []).get(key)!).push(r);
  }
  const out: Array<{ from: string; into: string; reason: string }> = [];
  for (const [, members] of clusters) {
    const distinct = [...new Map(members.map((m) => [m.name, m])).values()];
    if (distinct.length < 2) continue;
    // primary = most logged sets, tie-break shortest name (the cleaner label).
    distinct.sort((a, b) => b.sets - a.sets || a.name.length - b.name.length);
    const into = distinct[0].name;
    for (const m of distinct.slice(1)) {
      out.push({ from: m.name, into, reason: "same movement logged under two names" });
    }
  }
  return out;
}

// Tokens that mark a genuinely DIFFERENT exercise even when the rest of the name
// matches: a qualifier one side carries and the other lacks means they are NOT the
// same lift (incline vs flat bench, sumo vs conventional, seated vs standing calf
// raise, single-arm vs two-arm). "assisted" is checked separately — it also inverts
// the load direction, so it's an even harder stop.
export const VARIATION_TOKENS = new Set([
  "incline", "decline", "pause", "paused", "deficit", "sumo", "seated", "standing",
  "single", "close", "wide", "narrow", "reverse", "kneeling", "staggered", "tempo",
  "pin", "snatch",
]);

function exerciseTokens(name: string): Set<string> {
  return new Set(normalizeExerciseName(name).split(" ").filter(Boolean));
}
function isTokenSubset(a: Set<string>, b: Set<string>): boolean {
  for (const t of a) if (!b.has(t)) return false;
  return true;
}

export interface MergeCandidate {
  name: string;
  group?: string | null;
  mode?: string | null;
  days?: number; // distinct logged days — the "how well-trained" signal
}

// Which relation let a merge PASS, from strongest to weakest structural evidence:
//   - "same-key"   — the two names normalize to the same movement key (a pure
//                    naming/plural variant: "Leg Extensions" ≡ "Leg Extension");
//   - "subset"     — one name's tokens are a subset of the other's (a rename with an
//                    added qualifier we've already cleared: "Squat" ⊂ "Back Squat");
//   - "group-only" — they merely share a resolved muscle group (weakest — it admits
//                    genuinely different movements like Pendlay Row vs Bent-Over Row).
// The auto-apply gate (shouldAutoApplyMerge) only trusts the two STRUCTURAL relations.
export type MergeRelation = "same-key" | "subset" | "group-only";
export interface MergeVerdict {
  ok: boolean;
  relation?: MergeRelation;
  reason?: string;
}

// PURE validator of a proposed "merge `from` INTO `into`". No DB access, so the safety
// guards are unit-testable without a fixture. Mirrors planMarkerMerges' role: an
// over-merge (folding two different movements into one) is the only real harm, so
// every guard is conservative. Guards, in order (all must pass):
//   - both named, and not the same exercise;
//   - modes compatible (never fold a timed hold with a rep-counted lift);
//   - no "assisted" asymmetry (assisted pull-up ≠ pull-up);
//   - no variation token one side carries and the other lacks (incline ≠ flat);
//   - not two independently well-trained lifts (both ≥8 logged days) UNLESS they
//     already key identically (a pure naming/plural variant);
//   - resolved muscle groups agree, OR one name's tokens ⊂ the other's, OR same key.
// On acceptance it reports WHICH relation justified the pass (see MergeRelation) so the
// caller can gate irreversible auto-application on a structural relation.
export function validateExerciseMergePlan(from: MergeCandidate, into: MergeCandidate): MergeVerdict {
  const fromName = String(from?.name ?? "").trim();
  const intoName = String(into?.name ?? "").trim();
  const fromNorm = normalizeExerciseName(fromName);
  const intoNorm = normalizeExerciseName(intoName);
  if (!fromNorm || !intoNorm) return { ok: false, reason: "both exercises must be named" };
  if (fromNorm === intoNorm) return { ok: false, reason: "from and into are the same exercise" };

  const fromMode = from.mode === "timed" ? "timed" : detectExerciseMode(fromName);
  const intoMode = into.mode === "timed" ? "timed" : detectExerciseMode(intoName);
  if (fromMode !== intoMode) return { ok: false, reason: "different logging mode (timed vs reps)" };

  const fromTokens = exerciseTokens(fromName);
  const intoTokens = exerciseTokens(intoName);

  if (fromTokens.has("assisted") !== intoTokens.has("assisted")) {
    return { ok: false, reason: "one side is assisted and the other is not" };
  }
  for (const t of VARIATION_TOKENS) {
    if (fromTokens.has(t) !== intoTokens.has(t)) {
      return { ok: false, reason: `variation mismatch on "${t}"` };
    }
  }

  const sameKey = normalizedExerciseKey(fromName) === normalizedExerciseKey(intoName);
  if (!sameKey && Number(from.days ?? 0) >= 8 && Number(into.days ?? 0) >= 8) {
    return { ok: false, reason: "both lifts have substantial independent history" };
  }

  const fromGroup = resolveGroup(fromName, from.group ?? null);
  const intoGroup = resolveGroup(intoName, into.group ?? null);
  const groupsAgree = !!fromGroup && !!intoGroup && fromGroup === intoGroup;
  const subset = isTokenSubset(fromTokens, intoTokens) || isTokenSubset(intoTokens, fromTokens);
  if (!(groupsAgree || subset || sameKey)) {
    return { ok: false, reason: "different muscle groups" };
  }
  const relation: MergeRelation = sameKey ? "same-key" : subset ? "subset" : "group-only";
  return { ok: true, relation };
}

// The auto-apply gate for an AGENT-proposed merge: apply automatically ONLY when the
// agent is confident AND the pair is structurally related (same key or token subset).
// A "group-only" pass (they just share a muscle group) is demoted to a suggestion no
// matter the confidence — that branch admits distinct movements, and a merge can't be
// undone, so it deserves one-tap human confirmation instead of silent application.
export function shouldAutoApplyMerge(verdict: MergeVerdict, confidence: string): boolean {
  return verdict.ok === true && confidence === "high" && verdict.relation !== "group-only";
}

// ---------- constraint taxonomy (grip/form ≠ load) ---------------------------
// An exercise's `constraint_note` (from an injury or a coach cue) used to be a
// single boolean that FROZE load progression for ANY note — so a GRIP cue ("neutral
// grip only, no supinated curls", cubital tunnel) stranded a lift the athlete was
// crushing at a heavy working weight. A real coach distinguishes:
//   - "load"  → the note LIMITS load (pain/strain under load, "keep it light", "no
//               heavy", "reduce the weight"). Load must be held/capped — safety.
//   - "form"  → a technique/grip/range/equipment cue the athlete WORKS AROUND while
//               still earning load (neutral grip, no supination, partial ROM, tempo,
//               cable/machine only). Load may progress normally; the cue stays visible.
//   - "none"  → no constraint.
// Conservative on purpose: a note with ANY pain/load language — or one with no clear
// form cue at all — is treated as "load" (cap), so a genuine injury note is never
// wrongly un-capped. Only a clear form/grip/ROM cue WITHOUT load language frees load.
export type ConstraintKind = "load" | "form" | "none";

const CONSTRAINT_FORM_RE =
  /\b(grip|supinat|pronat|neutral|underhand|overhand|hammer|tempo|slow|pause|partial|range of motion|\brom\b|form|technique|stance|posture|alignment|cable|machine|smith|specific bar|ez[- ]?bar|footing|angle)\b/i;
const CONSTRAINT_LOAD_RE =
  /\b(no heav|keep (it )?light|lighten|reduce (the )?(load|weight)|cap (the )?(load|weight)|don'?t add|do not add|avoid load|unload|too heavy|pain|hurts?|sharp|flare|aggravat|tendin|strain|sprain|tweak|sore|ache|injur|impinge|herniat|limit (the )?(load|weight)|go easy|ease off)\b/i;

export function classifyConstraint(note?: string | null): ConstraintKind {
  const s = String(note ?? "").trim();
  if (!s) return "none";
  const load = CONSTRAINT_LOAD_RE.test(s);
  const form = CONSTRAINT_FORM_RE.test(s);
  // A clear form/grip/ROM cue with NO load/pain language → manage technically, keep
  // progressing load. Anything else (pain/load language, or ambiguous) → cap (safe).
  if (form && !load) return "form";
  return "load";
}

// True when the constraint should HOLD/cap load (a load-limiting note). A form/grip
// cue returns false — load progresses while the cue is respected technically.
export function constraintLimitsLoad(note?: string | null): boolean {
  return classifyConstraint(note) === "load";
}
