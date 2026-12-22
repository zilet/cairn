import { CARE_FLAGS, type CareFlag } from "./repo/food-care-learn.js";
import {
  FOOD_INGREDIENT_SCHEMA,
  FOOD_NUTRITION_PATTERN_SCHEMA,
  FOOD_PROVENANCE_SCHEMA,
  FOOD_CAPTURE_GUARDRAILS,
} from "./foodCapture.js";
import { HEALTH_DOCUMENT_KINDS, normalizeHealthDocumentKind, type HealthDocumentKind } from "./healthDocumentKinds.js";
import { CONTEXT_TAG_VOCAB, isContextTagKey } from "./contextTags.js";
import { localDateISO, clipProse } from "./repo/shared.js";
import { isoDate } from "./lib/dates.js";
import type { PlannedActivityInput } from "./contracts/planned-activity.js";
import {
  type EnduranceScheduleQuality,
  normalizeEnduranceSchedule,
  normalizeRunDays,
  normalizeEasyRunKm,
  normalizeStatedQuality,
  normalizeStrengthSchedule,
} from "./repo/profile.js";
import { parseMovementConsiderations, type MovementConsideration } from "./repo/movement-considerations.js";
import { MAX_REDRAW_REQUEST_CHARS } from "./domain/brain/structure-request.js";
import { classifyActivityCapture } from "./repo/activity-capture.js";
import { USER_TARGET_MAX_KCAL, USER_TARGET_MIN_KCAL } from "./repo/nutrition.js";
import {
  mobilityCatalogPromptLines,
  mobilityCheckEntry,
  normalizeMobilitySide,
  resolveMobilityCheckKey,
} from "./repo/mobility-checks.js";
import type { MobilityCheckKey, MobilityCheckSide } from "./contracts/mobility.js";

type ChatActionRecord = Record<string, unknown>;

// The same input bound the MCP symptom tools declare. The repo normalizes an area
// to a 60-char label regardless; this is the "that is prose, not a place" line, and
// it has to match across surfaces or chat becomes the loose one.
const SYMPTOM_AREA_INPUT_MAX = 120;

// A structure request is one athlete sentence, not a transcript. The bound is the
// DOMAIN's — `requestStructureRedraw` writes the row for chat and for the Plan tab alike,
// and normalises to this number before it looks for a standing ask — so chat slices to
// exactly what will be stored. Kept under chat's own historical name for its callers.
export const TRAINING_STRUCTURE_REQUEST_MAX = MAX_REDRAW_REQUEST_CHARS;

export const CHAT_ACTION_TYPES = [
  "log_activity",
  "log_set",
  "set_profile",
  "set_training_intent",
  "set_endurance_goal",
  "set_endurance_schedule",
  "set_strength_schedule",
  "move_training",
  "set_equipment",
  "plan_activity",
  "change_planned_activity",
  "cancel_planned_activity",
  "set_movement_considerations",
  "set_strength_objective",
  "drop_strength_objective",
  "restore_strength_objective",
  "set_training_drive",
  "set_nutrition_target",
  "add_memory",
  "update_memory",
  "supersede_memory",
  "log_food",
  "update_food_note",
  "log_weight",
  "log_blood_pressure",
  "plan_update",
  "plan_restructure",
  "set_run",
  "log_health",
  "add_context_event",
  "resolve_context_event",
  "log_context_tag",
  "log_supplement",
  "log_measurement",
  "report_training_symptom",
  "resolve_training_symptom",
  "log_checkin",
  "log_mobility_check",
  "set_activity_effort",
  "flag_training_structure",
  "revert_decision",
  "add_session_note",
  "today_session",
  "start_session",
  "flag_food_care",
] as const;

export type ChatActionType = (typeof CHAT_ACTION_TYPES)[number];

// Retired for writing: still parsed (an old reply normalizes) and refused by the server
// with a calm receipt, but never offered to the model.
const RETIRED_CHAT_ACTION_TYPES: ReadonlySet<ChatActionType> = new Set(["set_run"]);

/** The action types a chat prompt may offer: every type but the retired ones. */
export const CHAT_PROMPT_ACTION_TYPES: readonly ChatActionType[] = CHAT_ACTION_TYPES.filter(
  (type) => !RETIRED_CHAT_ACTION_TYPES.has(type)
);

export type ChatActionApplyMode = "immediate" | "draft";

export type ChatActionPromptSpec<T extends ChatActionType = ChatActionType> = {
  type: T;
  applyMode: ChatActionApplyMode;
  summary?: string;
  shape: string;
  guidance?: readonly string[];
};

interface ChatActionBase {
  type: ChatActionType;
}

export interface LogActivityAction extends ChatActionBase {
  type: "log_activity";
  text: string;
  date?: unknown;
  notes?: unknown;
}

export interface LogSetAction extends ChatActionBase {
  type: "log_set";
  exercise: string;
  [key: string]: unknown;
}

export interface SetProfileAction extends ChatActionBase {
  type: "set_profile";
  [key: string]: unknown;
}

export interface SetTrainingIntentAction extends ChatActionBase {
  type: "set_training_intent";
  // The ordered identity: both, or neither (a turn that only says whether they lift).
  priorities?: unknown[];
  endurance_role?: "none" | "supporting" | "co_primary" | "primary";
  endurance_capacity?: unknown;
  /** "none" = they said they do not lift; null = they do now. Absent: nothing said. */
  strength_role?: "none" | null;
}

export interface SetEnduranceGoalAction extends ChatActionBase {
  type: "set_endurance_goal";
  [key: string]: unknown;
}

export interface SetEnduranceScheduleAction extends ChatActionBase {
  type: "set_endurance_schedule";
  optional_long_run?: boolean;
  /** How long they want an easy run, km; null hands it back to the engine. */
  easy_km?: number | null;
  // A stated cross-training day rides here as {dow, kind: <sport>, optional: true}: the
  // schedule parser moves it into `cross_training`, never onto a run day.
  // Omitted when the turn only states the quality session ("my Thursday is a hard
  // threshold 5k"): the stored run week then stands.
  days?: Array<{ dow: number; kind: string; optional?: true }>;
  note?: unknown;
  // The stated quality session (profile.ts normalizeStatedQuality); null clears it.
  quality?: EnduranceScheduleQuality | null;
  // "this_week": `days` are THIS week's remaining run days, written as the one-week move
  // only (profile.ts `this_week`); the standing week stands. Omitted = standing.
  scope?: "this_week" | "standing";
  // With scope "this_week": which week the move is for — "this" (default) or "next" (said
  // on a Sunday about Monday) — and the standing run days the athlete said to SKIP (never
  // carried into the move; an unmentioned standing long or quality day still ahead is).
  week?: "this" | "next";
  skip?: number[];
}

/** One lift or one day moved to another weekday (src/domain/training/lift-move.ts). */
export interface MoveTrainingAction extends ChatActionBase {
  type: "move_training";
  what: string | null;
  from: number | null;
  to: number;
  scope: "standing" | "this_week" | "next_week";
}

/** What they have to train with, in their words (src/domain/training/stated-equipment.ts). */
export interface SetEquipmentAction extends ChatActionBase {
  type: "set_equipment";
  equipment: string;
  from: string | null;
  until: string | null;
}

export interface SetStrengthScheduleAction extends ChatActionBase {
  type: "set_strength_schedule";
  /** Omitted on a split-only turn ("I'm moving to PPL"): the stored weekdays stand. */
  days?: Array<{ dow: number }>;
  note?: unknown;
  /** The split they named, in their words ("push/pull/legs"); null clears it; omitted keeps it. */
  split?: string | null;
}

/** Something they plan to do besides the plan (src/domain/training/planned-activity.ts). */
export interface PlanActivityAction extends ChatActionBase, PlannedActivityInput {
  type: "plan_activity";
  sport: string;
}
export interface ChangePlannedActivityAction extends ChatActionBase, PlannedActivityInput {
  type: "change_planned_activity";
  id: number | null;
  match: string | null;
}
export interface CancelPlannedActivityAction extends ChatActionBase {
  type: "cancel_planned_activity";
  id: number | null;
  match: string | null;
  date: string | null;
}

export interface SetMovementConsiderationsAction extends ChatActionBase {
  type: "set_movement_considerations";
  items: MovementConsideration[];
}

export interface SetStrengthObjectiveAction extends ChatActionBase {
  type: "set_strength_objective";
  exercise: string;
  target_kind: "return_to_personal_best" | "explicit_est_1rm" | "bodyweight_reps";
  target_est_1rm?: unknown;
  /** bodyweight_reps only: reps in one set, or per set with target_sets. */
  target_reps?: unknown;
  target_sets?: unknown;
}

/** Their own goal, dropped or brought back: which one is read from their words (chatStrengthGoal.ts). */
export interface DropStrengthObjectiveAction extends ChatActionBase {
  type: "drop_strength_objective";
  exercise: string;
}

export interface RestoreStrengthObjectiveAction extends ChatActionBase {
  type: "restore_strength_objective";
  exercise: string;
}

export interface SetTrainingDriveAction extends ChatActionBase {
  type: "set_training_drive";
  drive: "push" | "steady";
  until?: string;
  scope?: "block" | "date";
  words?: string;
}

// The athlete's OWN calorie target, effective today (`userSetNutritionTarget`, the same
// door as POST /api/nutrition/target and MCP set_nutrition_target).
export interface SetNutritionTargetAction extends ChatActionBase {
  type: "set_nutrition_target";
  target_kcal: number;
  protein_g?: number;
  carbs_g?: number;
  fat_g?: number;
}

export interface AddMemoryAction extends ChatActionBase {
  type: "add_memory";
  content: string;
  kind?: unknown;
}

export interface UpdateMemoryAction extends ChatActionBase {
  type: "update_memory";
  id: number | string;
  content: string;
  kind?: unknown;
}

export interface SupersedeMemoryAction extends ChatActionBase {
  type: "supersede_memory";
  id: number | string;
  reason?: unknown;
  replacement?: unknown;
}

export interface LogFoodAction extends ChatActionBase {
  type: "log_food";
  meal?: unknown;
  summary?: unknown;
  name?: unknown;
  items?: unknown;
  ingredients?: unknown;
  kcal?: unknown;
  protein_g?: unknown;
  carbs_g?: unknown;
  fat_g?: unknown;
  fiber_g?: unknown;
  // The coarse bands that let intake be correlated against a blood panel, and the
  // provenance that keeps a stated weight distinguishable from a guess. Both are
  // coerced by src/foodCapture.ts on the way to storage — the same coercion the two
  // enrichment paths already run — so an off-contract value never reaches the blob.
  nutrition_pattern?: unknown;
  confidence?: unknown;
  basis?: unknown;
  notes?: unknown;
  // WHEN it was eaten, resolved by the model out of the sentence ("I had a late
  // dinner last night") against the local clock it already receives via
  // nowContext(). Never asked for, and both routinely absent. Independently
  // optional; the repo validates them and, on this lane, degrades a bad guess to
  // today rather than losing the meal.
  date?: unknown;
  eaten_at?: unknown;
}

export interface UpdateFoodNoteAction extends ChatActionBase {
  type: "update_food_note";
  id: number | string;
  // Take the whole entry off the log; honoured only when their own words ask for it.
  remove?: unknown;
  meal?: unknown;
  summary?: unknown;
  items?: unknown;
  notes?: unknown;
  kcal?: unknown;
  protein_g?: unknown;
  carbs_g?: unknown;
  fat_g?: unknown;
  fiber_g?: unknown;
  // A correction to WHAT was in the meal, in rows (src/foodCapture.ts
  // amendFoodIngredients): only the rows that join or change — matched to the
  // stored rows by item name — plus the item names to drop. The server rebuilds the
  // meal totals from the rows, so a turn that sends these never sends the totals.
  ingredients?: unknown;
  remove_items?: unknown;
  // Move a logged entry to the day/time it actually happened. Omitting either
  // leaves it as stored, so a macro fix never restamps the clock; an explicit null
  // on eaten_at unstates a time that turned out to be wrong.
  date?: unknown;
  eaten_at?: unknown;
}

export interface LogWeightAction extends ChatActionBase {
  type: "log_weight";
  weight_lb: number;
  date?: unknown;
  note?: unknown;
}

export interface LogBloodPressureAction extends ChatActionBase {
  type: "log_blood_pressure";
  systolic: number;
  diastolic: number;
  pulse: number | null;
  /** YYYY-MM-DD or YYYY-MM-DDTHH:mm the athlete stated; undefined means "now". */
  measured_at?: string;
  position?: unknown;
  note?: unknown;
}

export interface PlanUpdateAction extends ChatActionBase {
  type: "plan_update";
  summary?: unknown;
  changes: unknown[];
}

export interface PlanRestructureAction extends ChatActionBase {
  type: "plan_restructure";
  summary?: unknown;
  days: unknown[];
}

// ONE run on ONE plan day. The endurance counterpart to a single-movement
// plan_update: `changes[]` can only reach LOADED movements, so before this action
// existed a run request had nowhere to land (see applyChatRunPrescription).
export type RunPrescriptionKind = "easy" | "quality" | "long";
export type RunZoneKey = "z1" | "z2" | "z3" | "z4" | "z5";

export interface SetRunAction extends ChatActionBase {
  type: "set_run";
  day_number: number;
  kind?: RunPrescriptionKind | null;
  // Distance and duration are two ways to say the same ask, so naming one CLEARS
  // the other (a "make it 8k" over a stored 45-minute run must not persist as
  // "8 km for 45 minutes"). Naming both keeps both.
  distance_km?: unknown;
  duration_min?: unknown;
  // A zone KEY only. The bpm band is rendered server-side from the athlete's own
  // HR model — a model-written band would be a population formula in disguise.
  zone?: RunZoneKey | null;
  label?: unknown;
  // Which run, on a day that already carries more than one. Absent and ambiguous
  // is an honest refusal, never a guess.
  match_label?: unknown;
  note?: unknown;
  reason?: unknown;
}

const RUN_PRESCRIPTION_KINDS = new Set<string>(["easy", "quality", "long"]);

export function normalizeRunPrescriptionKind(value: unknown): RunPrescriptionKind | null {
  if (!nonBlank(value)) return null;
  const key = value.trim().toLowerCase();
  return RUN_PRESCRIPTION_KINDS.has(key) ? (key as RunPrescriptionKind) : null;
}

// "z2" / "Z2" / "zone 2" / "2" all mean the same band, and an already-rendered tag
// ("Z2 (142–148 bpm)") yields its KEY — the bpm are re-derived from the athlete's own
// model, never trusted from text. Anything else is not a zone.
export function normalizeRunZoneKey(value: unknown): RunZoneKey | null {
  if (value == null) return null;
  const raw = String(value).trim().toLowerCase();
  const match = /^(?:zone\s*)?z\s*([1-5])\b/.exec(raw) ?? /^([1-5])$/.exec(raw);
  return match ? (`z${match[1]}` as RunZoneKey) : null;
}

export function positiveNumberOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

export interface LogHealthAction extends ChatActionBase {
  type: "log_health";
  kind: string;
  doc_date?: unknown;
  summary?: unknown;
  markers?: unknown;
  parsed?: unknown;
}

export interface AddContextEventAction extends ChatActionBase {
  type: "add_context_event";
  kind: string;
  title?: unknown;
  detail?: unknown;
  start_date?: unknown;
  end_date?: unknown;
  meta?: unknown;
}

export interface ResolveContextEventAction extends ChatActionBase {
  type: "resolve_context_event";
  id: number | string;
  date?: unknown;
}

export interface LogContextTagAction extends ChatActionBase {
  type: "log_context_tag";
  tags: string[]; // keys from CONTEXT_TAG_VOCAB — never free text
  date?: unknown;
}

export interface LogSupplementAction extends ChatActionBase {
  type: "log_supplement";
  items?: ChatActionRecord[];
  text?: unknown;
  summary?: unknown;
}

export interface LogMeasurementAction extends ChatActionBase {
  type: "log_measurement";
  [key: string]: unknown;
}

export interface ReportTrainingSymptomAction extends ChatActionBase {
  type: "report_training_symptom";
  area_text: string;
  onset_on?: unknown;
}

export interface ResolveTrainingSymptomAction extends ChatActionBase {
  type: "resolve_training_symptom";
  area_text: string;
  on?: unknown;
}

export interface LogCheckinAction extends ChatActionBase {
  type: "log_checkin";
  energy?: number | null;
  sleep_feel?: number | null;
  soreness?: number | null;
  mood?: number | null;
  note?: unknown;
  date?: unknown;
}

// One mobility self-check reading, one side (src/repo/mobility-checks.ts): "knee to wall is
// 9 cm left, 11 right" is two of these. Normalized to the catalog key and a stated side;
// the repo converts units, bounds the number and stores it.
export interface LogMobilityCheckAction extends ChatActionBase {
  type: "log_mobility_check";
  check_key: MobilityCheckKey;
  side: MobilityCheckSide | null;
  value: number | null;
  unit?: string;
  reached?: boolean;
  date?: string;
  note?: string | null;
}

// How a run (or other cardio effort) they ALREADY did felt — "kept it conversational,
// no toll". Lands on that activity's own felt effort (`setActivityFeltEffort`,
// src/repo/activity-effort.ts): a stated-easy run is not graded hard by the watch's
// intensity bars, and one with heart rate is a talk-test observation. Resolved by
// `activity_id` when the agent has it, else the day's run.
export interface SetActivityEffortAction extends ChatActionBase {
  type: "set_activity_effort";
  rpe: number;
  activity_id?: number | null;
  date?: string;
  note?: string | null;
}

// The athlete asking for a change to the SHAPE of their training — which lifts the
// program is built around, how the week is split, what the block is for. Chat cannot
// restructure a plan, and a promise to "flag it to your coach lane" that wrote nothing
// was the whole bug this exists to close: the action records an ask-tier
// `training_structure` brain decision carrying the athlete's own sentence, and the
// athlete confirms it on the existing decision surfaces. It never applies anything.
export interface FlagTrainingStructureAction extends ChatActionBase {
  type: "flag_training_structure";
  request: string;
  summary?: unknown;
}

export interface RevertDecisionAction extends ChatActionBase {
  type: "revert_decision";
  id: number | string;
  reason?: unknown;
}

// An ordinary aside about the session already underway — how a lift felt, a
// setup tweak. Not a set, not a symptom, not a plan change.
export interface AddSessionNoteAction extends ChatActionBase {
  type: "add_session_note";
  text: string;
  date?: string;
}

// The session the athlete asked for TODAY ("combine yesterday's and today's", "give me
// a longer upper day"): it becomes today's own composition (an athlete_override the
// day's Today card serves) and never touches the weekly plan template. Applied by
// src/domain/training/chat-today-session.ts.
export const TODAY_SESSION_ITEM_FIELDS = [
  "exercise",
  "sets",
  "rep_low",
  "rep_high",
  "target_weight",
  "target_seconds",
  "mode",
  "note",
  "superset_group",
] as const;
export const TODAY_SESSION_MAX_ITEMS = 24;

export interface TodaySessionAction extends ChatActionBase {
  type: "today_session";
  title: string;
  why?: string | null;
  est_minutes?: number | null;
  items: Array<Record<string, unknown>>;
}

// "Let's start / open today's session": opens whatever today already owns, or prepares
// the plan's day. Carries nothing — what it opens is the server's read of the day.
export interface StartSessionAction extends ChatActionBase {
  type: "start_session";
}

// Something they said about THEMSELVES that changes how food is set (pregnant, an allergy, kidney
// disease). The server's own reader comes first; this catches what it missed, and can only ever
// add protection (raiseCareFlag, src/repo/food-care-learn.ts).
export interface FlagFoodCareAction extends ChatActionBase {
  type: "flag_food_care";
  flag: CareFlag;
  foods?: string[];
  age?: number;
}

export type ChatAction =
  | LogActivityAction
  | LogSetAction
  | SetProfileAction
  | SetTrainingIntentAction
  | SetEnduranceGoalAction
  | SetEnduranceScheduleAction
  | SetStrengthScheduleAction
  | MoveTrainingAction
  | SetEquipmentAction
  | PlanActivityAction
  | ChangePlannedActivityAction
  | CancelPlannedActivityAction
  | SetMovementConsiderationsAction
  | SetStrengthObjectiveAction
  | DropStrengthObjectiveAction
  | RestoreStrengthObjectiveAction
  | SetTrainingDriveAction
  | SetNutritionTargetAction
  | AddMemoryAction
  | UpdateMemoryAction
  | SupersedeMemoryAction
  | LogFoodAction
  | UpdateFoodNoteAction
  | LogWeightAction
  | LogBloodPressureAction
  | PlanUpdateAction
  | PlanRestructureAction
  | SetRunAction
  | LogHealthAction
  | AddContextEventAction
  | ResolveContextEventAction
  | LogContextTagAction
  | LogSupplementAction
  | LogMeasurementAction
  | ReportTrainingSymptomAction
  | ResolveTrainingSymptomAction
  | LogCheckinAction
  | LogMobilityCheckAction
  | SetActivityEffortAction
  | FlagTrainingStructureAction
  | RevertDecisionAction
  | AddSessionNoteAction
  | TodaySessionAction
  | StartSessionAction
  | FlagFoodCareAction;

const CHAT_ACTION_TYPE_SET = new Set<string>(CHAT_ACTION_TYPES);

// Chat's log_health action is the marker-oriented capture path. Imaging has its
// own Records upload/draft/confirmation workflow and must never be squeezed into
// a marker document by a forged or off-contract chat action.
export const CHAT_LOG_HEALTH_KINDS = HEALTH_DOCUMENT_KINDS.filter((kind) => kind !== "imaging");
export type ChatLogHealthKind = Exclude<HealthDocumentKind, "imaging">;
const CHAT_LOG_HEALTH_KIND_SET = new Set<string>(CHAT_LOG_HEALTH_KINDS);
export const CHAT_LOG_HEALTH_KIND_SCHEMA = CHAT_LOG_HEALTH_KINDS.join("|");

export function normalizeChatLogHealthKind(value: unknown): ChatLogHealthKind | null {
  if (!nonBlank(value)) return null;
  const normalizedInput = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  const kind = normalizeHealthDocumentKind(value);
  if (kind === "other" && normalizedInput !== "other") return null;
  return CHAT_LOG_HEALTH_KIND_SET.has(kind) ? (kind as ChatLogHealthKind) : null;
}

// For the actions whose saved line carries its own end date.
export const NO_END_DATE_IN_REPLY = `When it has an end, say how long in their own words ("for the next two weeks") and state no end date yourself, because the server's saved line shows it.`;

export const CHAT_ACTION_PROMPT_SPECS = {
  log_activity: {
    type: "log_activity",
    applyMode: "immediate",
    shape: `{ "type": "log_activity", "text": "ran 50 min @ 5:30/km" }`,
    guidance: [
      `log_activity is ONLY a completed cardio, sport or movement session — its text names what they did and, when they said it, how long or how far. A bodyweight reading ("173", "176.5 lbs this morning") is log_weight and a blood-pressure reading ("125/75") is log_blood_pressure — never log_activity. A lift is log_set. Never emit log_activity for a plan or an intention ("let's start a push session"), or for a message you could not make sense of: the server refuses an activity that names no activity, and reroutes a weigh-in or cuff reading filed as one.`,
    ],
  },
  log_set: {
    type: "log_set",
    applyMode: "immediate",
    shape: `{ "type": "log_set", "exercise": "Back Squat", "weight": 195, "reps": 8, "rir": 2, "day_number": 1 },
    { "type": "log_set", "exercise": "Dead Hang", "duration_sec": 45, "exercise_mode": "timed" },
    { "type": "log_set", "exercise": "Farmer's Carry", "weight": 50, "duration_sec": 50, "exercise_mode": "timed" }`,
    guidance: [
      `When you log_set or otherwise name an exercise, use a CLEAN canonical name (e.g. "Incline DB Press", "Romanian Deadlift") — not a descriptive/throwaway phrase ("incline db press 3x10 lol") — and reuse an existing KNOWN-EXERCISE name when it matches, so the same movement stays one entry.`,
    ],
  },
  set_profile: {
    type: "set_profile",
    applyMode: "immediate",
    shape: `{ "type": "set_profile", "weight_lb": 176, "goal_weight_lb": 165, "goal_date": "YYYY-MM-DD", "goal_mode": "lose|maintain|gain", "allergies": "peanuts" }`,
    guidance: [
      `"allergies" is only for the athlete's OWN food allergy or celiac disease, in their words: it is added to what is on file and kept out of every meal and idea. Never a family member's, a dislike or a diet.`,
      `Goal fields (goal_weight_lb, goal_date, goal_mode) persist ONLY when the athlete's own message states the goal explicitly, or plainly confirms a goal THEY stated earlier in this conversation. Never write them from a coach suggestion the athlete has not affirmed, and never claim a goal is locked without emitting this action.`,
      `A goal floated rather than stated ("I think 154 could be a good weight to go for", "maybe 150 by summer") is a proposal, and a goal always waits on the athlete's own word. Never answer it with an acknowledgement that sounds saved ("Got it — 154 lb, no rush"). Say plainly what you would save and that it is waiting on them: "Want 154 lb as your goal? Say 'set my goal to 154 lb' and I'll save it." The server replaces a goal acknowledgement that carries no saved goal.`,
    ],
  },
  set_training_intent: {
    type: "set_training_intent",
    applyMode: "immediate",
    shape: `// The athlete's DURABLE, ordered training identity. Use this only when the
    // athlete explicitly states what should win when goals compete. A dated race stays
    // separate in set_endurance_goal — it is a temporary overlay, not a replacement
    // for this identity.
    { "type": "set_training_intent",
      "priorities": ["longevity"|"muscle"|"leanness"|"strength"|"endurance", "..."],
      "endurance_role": "none"|"supporting"|"co_primary"|"primary",
      "endurance_capacity": {
        "sport": "<e.g. mountain biking>",
        "target_duration_min": <number>,
        "context": "<e.g. rolling technical trails|null>"
      } }`,
    guidance: [
      `Preserve the athlete's stated order exactly and dedupe repeated priorities. endurance_role says whether endurance is absent, supports higher goals, shares the lead, or leads. Omit endurance_capacity unless the athlete names a durable sport-specific capability.`,
      `Age, recovery, soreness, joint/tendon feedback and injury history constrain dose and scheduling; they never silently rewrite the athlete's goal order.`,
    ],
  },
  set_endurance_goal: {
    type: "set_endurance_goal",
    applyMode: "immediate",
    shape: `// The endurance OBJECTIVE (running goal), orthogonal to the lifting plan. Use mode
    // "race" for a dated event (the coach periodizes a ramp + taper), or "standing" for
    // an ongoing readiness target with NO date (e.g. "stay 10k-ready"). Set this when the
    // user states a running goal ("I want to run the Spring Half on Nov 1", "keep me
    // able to run a 10k anytime"). Distinct from primary_discipline (set via set_profile).
    { "type": "set_endurance_goal", "mode": "race",
      "event": "<race name — race mode>", "date": "YYYY-MM-DD — race mode",
      "label": "<readiness label, e.g. '10k-ready' — standing mode>",
      "distance_km": <number|null>, "target": "<e.g. 'sub-1:45'|null>", "weekly_km": <number|null>, "weekly_sessions": <number|null> }`,
    guidance: [
      `A running goal is the athlete's identity, the same as a weight goal: emit set_endurance_goal only for a goal THEY state ("I want to run the Spring Half on Nov 1"), never for one you suggested. A race or target they are only weighing ("maybe a half in the spring?") is a proposal: say what you would set and that it waits on their yes — never "I've set that as your goal" without this action.`,
    ],
  },
  set_endurance_schedule: {
    type: "set_endurance_schedule",
    applyMode: "immediate",
    shape: `// dow: 0=Sunday … 6=Saturday. kind: easy | quality | long | any, or for a non-run
    // day ride | swim | walk | row | paddle | ski | snow | climb | court | combat | other (send the sport they named). "Weekend" without Sat/Sun → Saturday
    // (dow 6) as the long-run day. "optional": true only on a run they may leave. quality.type: threshold | tempo | vo2 | hills. "scope":
    // "standing" (default) | "this_week"; with this_week, "week": "this" (default) | "next".
    { "type": "set_endurance_schedule", "scope": "standing",
      "days": [{ "dow": 2, "kind": "quality" }, { "dow": 4, "kind": "easy" }, { "dow": 0, "kind": "long" },
               { "dow": 6, "kind": "ride", "optional": true }],
      "quality": { "type": "threshold", "work_km": 5 },
      "note": "<optional short restatement of their words>" }`,
    guidance: [
      `When the athlete states WHAT their quality session is ("hard threshold 5k on Thursday", "my quality day is hill repeats", "I want tempo, 6 km of it"), send it as "quality": {"type", "work_km"} — work_km is the hard part only (the 5 of "threshold 5k"); add warm_up_km / cool_down_km only when they gave numbers ("a few km around it" gives none — leave them out and the engine picks and says so). A turn that states only the session omits "days". The engine still decides whether quality runs in a given week and holds the work below the stated km, saying so, when the week cannot carry it — never promise them the full session every week. "quality": null clears it when they ask the coach to choose again.`,
      `A ONE-WEEK skip or move ("skip tomorrow's run", "move this week's intervals to Friday", "I'll run Saturday instead this week") is sent with "scope": "this_week", and "days" lists THIS week's run days still to come as they should now be, each with its kind (skip Thursday's quality and move it to Friday → [{"dow": 5, "kind": "quality"}, {"dow": 0, "kind": "long"}]). Only this week changes: their standing days (DATA.endurance_schedule.days) stay, and next week goes back to them by itself — say so. A standing run they say to skip goes in "skip": [dow] (an unmentioned standing long or quality day still ahead this week is kept for them, so a skip must be said). A move about a day in NEXT week (said on a Sunday about Monday: "skip tomorrow's run") adds "week": "next" and lists next week's run days instead. When they name what the moved session IS ("do the 5K intervals on Friday instead"), send it in "quality" with the move: there it is that week's session only (it runs whole even in a lighter week), and their standing session is untouched. DATA.endurance_schedule.this_week / next_week, when present, is a move already in force for that week.`,
      `A STANDING change needs their words to make it standing ("from now on", "every week", "always", "my run days are…"). Its "days" (no scope) REPLACES the whole standing run week and stands every week, so resend every run day they keep with only the changed one different — a day you leave out is deleted, and with fewer than three run days the engine plans no quality run at all. When you cannot tell whether they mean this week or every week, ask once.`,
      `Emit set_endurance_schedule when the athlete states which days they run. Map named weekdays only; do not fill in a third day they did not mention. Duplicate weekdays keep the first kind. For an optional long run alongside their standing weekdays, send "optional_long_run": true and leave the optional run out of days. Set false when they take that option back.`,
      `A run they may take or leave ("one or two easy runs", "Friday only if I feel like it") is still one of their days: keep it with "optional": true on it, and the others without. For a count like "one or two" the later easy day is the optional one. Resend the flag with the days they keep; leave it off once they say the run is firm. An optional run is never missed or owed.`,
      `How long an EASY run should be is stored: "easy_km". "Why are my runs so short", "make them longer", "I want 8 km easy runs" is a request to change the plan, not a question to explain away — send {"type": "set_endurance_schedule", "easy_km": <km>} alone (no days) with their number (miles converted to km), or, when they gave none, the distance their recent runs usually were (DATA). It lasts every week; the engine still holds a week under it when their recent running or recovery calls for less, and says so. "easy_km": null hands the length back to the engine. Any other distance, time or zone is not stored: Cairn sizes the long and quality runs from the run days and recent running (DATA.run_plan shows this week's), so explain those in words. Changing WHICH days they run, or the kind a day carries, is this action — never plan_update or plan_restructure: plan days hold lifting only, and a run sent that way is refused.`,
      `A ride, swim, walk, paddle, ski, climb or other sport they keep on a weekday ("Saturday optional, MTB or other") is a cross-training day, NEVER a run day: send it as {"dow": 6, "kind": "ride", "optional": true} beside the run days. The engine plans the runs around it (a ride the day before the long run is a known pattern, not a conflict). Never turn it into an easy or "any" run. A cross-training day already stated is kept when you resend only the run days.`,
    ],
  },
  set_strength_schedule: {
    type: "set_strength_schedule",
    applyMode: "immediate",
    shape: `// dow: 0=Sunday … 6=Saturday, with no kind (which split lands on which day is the
    // plan's business). days: [] clears the days and the split; omit "split" to keep it.
    { "type": "set_strength_schedule",
      "days": [{ "dow": 1 }, { "dow": 2 }, { "dow": 3 }, { "dow": 4 }, { "dow": 5 }],
      "split": "<optional: the split they named, e.g. upper/lower>",
      "note": "<optional short restatement of their words>" }`,
    guidance: [
      `Emit set_strength_schedule whenever the athlete says which weekdays they lift, however casually — this is the ONLY way the lifting week gets set, so a plain sentence in passing is enough and you should not ask them to repeat it as a formal answer.`,
      `Read the ordinary phrasings as what they are. "My strength trainings are on all workdays (mon-fri)", "I lift weekdays", "strength on all workdays", "gym Mon-Fri", "I train every workday" are all dows 1-5. "I lift Monday, Wednesday and Friday" / "MWF" is 1, 3, 5. "Tue/Thu/Sat" is 2, 4, 6. "every day" is 0-6. "three days a week" names no weekday and is NOT a schedule — ask which days.`,
      `A sentence can carry both halves: "gym Mon-Fri, weekends are the long run and MTB" states the lifting days (1-5) AND, separately, run days for set_endurance_schedule (6 and 0). Emit both actions. But "weekends are for the long run and mountain biking" ALONE says nothing about which weekdays they lift — never infer lifting days from what they said about running, resting, or the weekend.`,
      `Map only weekdays they actually named, and never fill in a day to round the week out. When they name a range ("Monday through Thursday"), every weekday in the range counts. When they revise ("actually I skip Wednesdays now"), send the full corrected list, not a delta. When they ask you to stop assuming, send days: [] to clear it.`,
      `The SPLIT is the week's shape in their words — DATA.strength_schedule.split holds the stated one, and every composed week is held to it. When they name a new one ("I'm moving to PPL", "switching to upper/lower", "full body from now on"), send "split" with their words ("PPL" → "push/pull/legs"); with no weekdays in the turn, omit "days" and the stored lifting days stay. When they drop it ("no set split any more", "you pick the split"), send "split": null. Never set a split they did not name, and never infer one from the plan's current day names. A changed split reshapes the week only through a plan redraw, which the athlete asks for or accepts as usual.`,
    ],
  },
  move_training: {
    type: "move_training",
    applyMode: "immediate",
    shape: `// from/to: 0=Sunday … 6=Saturday.
    { "type": "move_training", "what": "<the lift as DATA.plan names it, or the session; null when they named only days>",
      "from": <weekday|null>, "to": <weekday>, "scope": "standing|this_week|next_week" }`,
    guidance: [
      `move_training is the answer whenever they ask for ONE lift or ONE day somewhere else: "I want squats on Monday, not Tuesday", "swap my push and pull days", "can you put leg day on Friday this week?". The server moves just that, trades places with whatever was there, and keeps every other session, set and load. scope is "standing" unless they name one week. For two days traded, send one action: "what" null, "from" one day, "to" the other.`,
      `Never answer such a request with flag_training_structure, plan_restructure, plan_update or set_strength_schedule: those change more than they asked. Those are for a really new week (another number of days, another split); then say first that the whole week is being rebuilt. A question about which day is better, or how a day went, moves nothing.`,
      `The server writes the sentence about what moved and what it costs, so keep your reply to a few words and do not say what took its place.`,
    ],
  },
  set_equipment: {
    type: "set_equipment",
    applyMode: "immediate",
    shape: `{ "type": "set_equipment", "equipment": "<their own words about what they have or lack, verbatim>", "from": "YYYY-MM-DD|null", "until": "YYYY-MM-DD|null" }`,
    guidance: [
      `Use set_equipment when they say what they have to train with: "I only have two dumbbells and a band", "I joined a gym", "I just do bodyweight in the park", "I sold my barbell", or how heavy theirs go: "my dumbbells stop at 40 lb". Quote the whole sentence. For a stretch that ends ("at a hotel until Thursday, no gym") give "until" (and "from" when it has not started); it ends by itself, so add no context event for the same trip. When they gave no end date leave it null and the server picks one and says it.`,
      `Not for today alone ("the rack was taken", "no gym today"): that is today_session or just talk. Not for a question, a wish ("thinking about buying a kettlebell"), someone else's gym, what they used in a session they did, or a weight their body or a doctor sets.`,
      `A statement about what they own never edits plan loads: "my dumbbells are 20 lb for curls and 50 lb for rows" is set_equipment alone, with no plan_update beside it. The server fits the plan to what they have.`,
      `The server says what it understood and what changes in their training, so do not list it yourself, and do not say what you will cap their loads at.`,
      NO_END_DATE_IN_REPLY,
    ],
  },
  plan_activity: {
    type: "plan_activity",
    applyMode: "immediate",
    shape: `{ "type": "plan_activity", "shape": "day|span|loose", "sport": "<their word: skiing, long ride, canyoning>", "title": "<only a name they gave it>",
      "start_date": "YYYY-MM-DD", "end_date": "YYYY-MM-DD", "count_min": 3, "count_max": 5, "prefer": "weekend|weekdays",
      "effort": "easy|usual|hard", "minutes": 180, "region": "legs|pull|whole", "maybe": true, "maybe_reason": "snow",
      "stay": { "from": "YYYY-MM-DD", "to": "YYYY-MM-DD", "arrives": "afternoon", "leaves": "morning", "place": "<where>", "equipment": "<what they have to train with there, verbatim>" } }`,
    guidance: [
      `Use plan_activity when they tell you about something they are GOING to do besides the plan on a date or a stretch of dates: "skiing on Saturday the 9th", "ski week 15 to 19 February", "a ride or two this week". Dates are the next ones to come. One date is a "day"; first to last is a "span"; a window with no fixed day is "loose" with count_min/count_max. "Skiing next weekend" is a span of Saturday and Sunday with count 1 to 2. Send only what they said: length, effort and count may all stay out, and never ask for them. "region" is only for a sport you would have to explain.`,
      `When they stay somewhere for it, "stay" is arriving to leaving and is NOT the active days: leave start_date/end_date out and the server takes the days between, or give them when they said which days they will be active. "arrives" and "leaves" only when they said a part of the day or an hour. If it may be called off ("if there's snow", "we might cancel"), send "maybe": true with their one-word reason; never treat a maybe as certain and never offer a forecast. The stay needs no add_context_event and no set_equipment beside it.`,
      `A plan is something they TELL you they are going to do. A question ("could I ski on Saturday?", "is a ski day bad for my legs?"), a what-if ("what if we went skiing next week?"), a wish ("I'd love to ski this winter") or a memory ("last February we skied every day") is not one: answer it and send nothing. If they mean to go and have not said when, ask which day; never supply a date of your own.`,
      `Not plan_activity: something they already did (log_activity), a habit with no date ("skiing most weekends this winter" is set_endurance_schedule), or a run or lift that belongs to the plan. The server says what it put down; add nothing about what will change in their training because of it.`,
    ],
  },
  change_planned_activity: {
    type: "change_planned_activity",
    applyMode: "immediate",
    shape: `{ "type": "change_planned_activity", "id": <id from DATA.planned_activities>, "match": "<the sport, only with no id>", "start_date": "YYYY-MM-DD", "maybe": false }`,
    guidance: [
      `change_planned_activity changes one of DATA.planned_activities: any field of plan_activity, only the ones that change. "Move the ski week to the 22nd" is a new start_date alone (its length is kept). "It's on", "there's snow, we're going" is "maybe": false. "We'll ski three to five of those days" is count_min 3, count_max 5.`,
    ],
  },
  cancel_planned_activity: {
    type: "cancel_planned_activity",
    applyMode: "immediate",
    shape: `{ "type": "cancel_planned_activity", "id": <id from DATA.planned_activities>, "match": "<the sport, only with no id>", "date": "YYYY-MM-DD|null" }`,
    guidance: [
      `cancel_planned_activity is "it's off", "no snow, we cancelled". With no "date" it calls off everything still ahead; "date" calls off one day of a longer stretch. Never cancel because of your own guess about the weather. Those days simply go back to what they were: no lecture, no catching up.`,
    ],
  },
  set_movement_considerations: {
    type: "set_movement_considerations",
    applyMode: "immediate",
    shape: `// A LASTING, PAINLESS condition the athlete states about how their body moves
    // (mild scoliosis, hypermobility, a leg-length difference, an old fused joint).
    // Send the FULL list each time (it replaces what is stored); items: [] clears it.
    // wants_addressed: true ONLY when they said they want the program to help with it.
    { "type": "set_movement_considerations",
      "items": [{ "label": "<a few words, e.g. mild scoliosis>", "detail": "<optional: what they said>", "wants_addressed": true }] }`,
    guidance: [
      `Emit set_movement_considerations when the athlete states a lasting condition that does NOT hurt. It is NOT an injury: it shapes exercise choice and balance and never takes a lift away. Keep the items already in DATA.movement_considerations when adding one. Only what they said — never infer a condition from their training, labs or about_me.`,
      `If DATA.context_events holds an injury that reads like a lasting painless condition, you may OFFER once, in one line, to keep it as a consideration instead so it stops limiting their lifts. Only on their yes: emit set_movement_considerations AND resolve_context_event for that id. Never convert one on your own.`,
      `If they report PAIN with it, that is an injury or symptom (add_context_event / report_training_symptom), not this.`,
    ],
  },
  set_strength_objective: {
    type: "set_strength_objective",
    applyMode: "immediate",
    shape: `{ "type": "set_strength_objective", "exercise": "Barbell Bench Press",
      "target_kind": "return_to_personal_best|explicit_est_1rm|bodyweight_reps", "target_est_1rm": <number — required only for explicit_est_1rm>,
      "target_reps": <whole number — required only for bodyweight_reps>, "target_sets": <optional whole number, bodyweight_reps only> }`,
    guidance: [
      `Set a strength objective ONLY when the athlete explicitly chooses ONE named anchor lift and states that they want to return to its personal best or reach a specific estimated-1RM. A question like "what should my bench goal be?", comparing exercises, or general comeback talk is exploratory and MUST NOT write an objective — ask one brief clarifying question instead.`,
      `return_to_personal_best snapshots that exact exercise's logged all-time est-1RM now. explicit_est_1rm snapshots the athlete's stated number. Barbell and dumbbell variants are different objectives; never silently merge or substitute them.`,
      `bodyweight_reps is the goal for a lift done at bodyweight (pull-ups, chin-ups, push-ups, dips): "12 pull-ups" is target_reps 12; "3 sets of 10" is target_reps 10 with target_sets 3. It counts unassisted reps only. Never use it for a loaded lift, and never give a bodyweight lift an est-1RM goal; the server refuses both with a plain reason you pass on.`,
    ],
  },
  drop_strength_objective: {
    type: "drop_strength_objective",
    applyMode: "immediate",
    shape: `{ "type": "drop_strength_objective", "exercise": "Barbell Row" }`,
    guidance: [
      `Emit drop_strength_objective when they say to drop a lift goal, one action per goal; "replace my row goal with squat 300" is a drop plus a set_strength_objective. A new number on the same lift is only a set_strength_objective. It removes the goal, never the lift, its history or its place in the plan, so send no plan_update with it. If DATA.memory holds that goal as a fact, supersede it too. The server says which goal went, or asks when the name fits two: do not ask that yourself, and do not talk them out of it. When DATA shows no such goal, say there is none and emit nothing.`,
    ],
  },
  restore_strength_objective: {
    type: "restore_strength_objective",
    applyMode: "immediate",
    shape: `{ "type": "restore_strength_objective", "exercise": "Barbell Row" }`,
    guidance: [
      `Emit restore_strength_objective when they want a dropped lift goal back: it returns with its original target and start. Never re-create it with set_strength_objective.`,
    ],
  },
  set_training_drive: {
    type: "set_training_drive",
    applyMode: "immediate",
    shape: `{ "type": "set_training_drive", "drive": "push"|"steady",
      "until": "YYYY-MM-DD (push only; optional)", "scope": "block (push only; optional)",
      "words": "<the athlete's own sentence>" }`,
    guidance: [
      `Emit ONLY when the athlete's own message states it — "I can push way harder than this", "push me until the block ends", "I want to push this block", "I feel ready for more", "back to steady" — or when they say yes right after YOU asked whether to push (relaying DATA.training_drive.offer: then "until" is the offer's until). A question ("should I push harder?") or your own suggestion never sets it; answer, and let them say it.`,
      `Declining a scheduled deload ("I'm not doing the deload", "skip the deload") IS a push stance: send "scope":"block". Say plainly what that does — the block's scheduled deload runs as a normal loaded week — and what it cannot do: a deload the loaded weeks have EARNED still holds.`,
      `A push is always dated: their named date goes in "until"; "this block" is "scope":"block"; with neither the server runs it four weeks. It widens the room on clean days and never overrides a rest-grade morning, a day that cost them, a symptom or anything clinical. When DATA.training_drive.held_by names something holding right now, say it in their terms — their word stands, and this is what still outranks it today — never quietly obey it and never quietly override it. The Changes feed holds a one-tap Undo.`,
      NO_END_DATE_IN_REPLY,
    ],
  },
  set_nutrition_target: {
    type: "set_nutrition_target",
    applyMode: "immediate",
    shape: `{ "type": "set_nutrition_target", "target_kcal": <number, ${USER_TARGET_MIN_KCAL}-${USER_TARGET_MAX_KCAL}>,
      "protein_g": <number — only when they named or kept a protein number; optional> }`,
    guidance: [
      `Emit set_nutrition_target when the athlete asks to set or change their daily calorie target — "set my calories to 2,100", "can you adjust my calorie goal accordingly" right after you discussed a number, or a yes to your own offer of one. The number is the one THEY stated or just agreed to in this conversation; never invent one, and a question ("what should my calories be?", "is 2,100 too low?") is answered in prose with no action. It lands as THEIR target (DATA's nutrition target card updates today) and supersedes any automated change still waiting; you CAN do this from chat, so never send them to the app to do it by hand.`,
      `Do not also emit add_memory for the same number. Add protein_g only when they named or kept a protein figure. The lean-safe calorie and protein floors still apply and may raise what lands — the server says so under your reply, so state the number as set, not as an exact promise.`,
    ],
  },
  add_memory: {
    type: "add_memory",
    applyMode: "immediate",
    shape: `{ "type": "add_memory", "content": "Prefers morning training", "kind": "preference" }`,
    guidance: ["For durable instructions about how to estimate the person's food (cooking fat, label values, typical amounts, or cooked weights), use kind food_estimate."],
  },
  update_memory: {
    type: "update_memory",
    applyMode: "immediate",
    shape: `{ "type": "update_memory", "id": <existing memory id from DATA.memory>, "content": "<corrected fact>", "kind": "preference|constraint|decision|injury|milestone|goal|observation" }`,
  },
  supersede_memory: {
    type: "supersede_memory",
    applyMode: "immediate",
    shape: `{ "type": "supersede_memory", "id": <id of the now-WRONG memory from DATA.memory>, "reason": "<what changed>", "replacement": "<optional new fact to remember instead>" }`,
  },
  log_food: {
    type: "log_food",
    applyMode: "immediate",
    shape: `{ "type": "log_food", "meal": "breakfast|lunch|dinner|snack", "summary": "<clean dish name>",
      "items": ["<component>"], "ingredients": [
        ${FOOD_INGREDIENT_SCHEMA} ],
      "kcal": <number>, "protein_g": <number>, "carbs_g": <number>, "fat_g": <number>, "fiber_g": <number|null>, "notes": <string|null>,
      "nutrition_pattern": ${FOOD_NUTRITION_PATTERN_SCHEMA},
      ${FOOD_PROVENANCE_SCHEMA},
      "date": "YYYY-MM-DD|omit", "eaten_at": "HH:MM (24h, local)|omit" }`,
    guidance: [
      `log_food records a meal estimate (food note) — use it when the user reports something they ate or attaches a plate photo. Estimate macros from ordinary serving sizes; null when too unsure. Choose "meal" by what the food actually is, not just the clock: coffee/tea or a small bite (like a square/block of dark chocolate and pour-over coffee at 6 AM, a piece of fruit, or a handful of nuts) is "snack", not "breakfast"/"lunch"/"dinner", unless the user explicitly calls it that meal.`,
      `When you emit log_food, the app shows a FOOD RECEIPT card right under your reply with the dish, every ingredient row and its kcal/protein/carbs/fat — and the day's fuel line updates with it. So the prose must NOT restate any of it: no calories or grams, no macro list or bullets ("Energy ~403 kcal, Protein ~53 g…"), no ingredient list. Write one or two sentences of MEANING instead — what this meal does for their day or their goal, or the one assumption worth checking ("I counted the rice as one cup").`,
      `A QUESTION about food is not a log. "Should I eat this?", "how much protein is in that?", "is X a good dinner?", "what would that do to my day?" are asking for an answer, not for a row — answer them and emit nothing. Only a report of something actually EATEN gets a log_food. If it is genuinely ambiguous ("having the salmon"), answer the question and leave the log alone; an unlogged meal is recoverable, an invented one silently becomes intake evidence.`,
      ...FOOD_CAPTURE_GUARDRAILS,
      `nutrition_pattern is what lets intake be read against their bloodwork later (sodium, potassium, calcium, iron, saturated fat, added sugar, omega-3, alcohol, caffeine). Fill it for every meal you log, in coarse bands — "unknown" is a fine, honest answer for a band you cannot call.`,
      `BEFORE emitting log_food, check DATA.day_intake.entries. If the same meal is already logged today, reference it instead of logging a duplicate. If the user is correcting or adding to that row, emit update_food_note with the existing id.`,
      `WHEN they ate it: people log out of order — "last night", "yesterday at 8", "this morning", "a couple hours ago", "lunch yesterday". Resolve those against DATA.now (which carries today's local date, weekday, time and hour) and emit "date" and "eaten_at" yourself. "last night" = yesterday's date at a late-evening hour; "this morning" = today, early; a bare clock time means today unless the sentence points at another day. Omit "date" for a meal eaten today.`,
      `NEVER ask what time it was. If they didn't say, omit "eaten_at" entirely — an entry with no time is completely normal and completely fine. Approximating from what they DID say ("a late dinner" → about 21:00) is right; interrogating them for a number is not. Never invent a date you have no basis for.`,
    ],
  },
  update_food_note: {
    type: "update_food_note",
    applyMode: "immediate",
    shape: `{ "type": "update_food_note", "id": <existing id from DATA.day_intake.entries>,
      "meal": "breakfast|lunch|dinner|snack|meal", "summary": "<corrected dish name>",
      "ingredients": [ ${FOOD_INGREDIENT_SCHEMA} ]|omit, "remove_items": ["<item name exactly as logged>"]|omit, "remove": true|omit,
      "kcal": <number|null>, "protein_g": <number|null>, "carbs_g": <number|null>, "fat_g": <number|null>, "fiber_g": <number|null>, "notes": <string|null>,
      "date": "YYYY-MM-DD|omit", "eaten_at": "HH:MM (24h, local)|null|omit" }`,
    guidance: [
      `A follow-up about a meal already logged — "oh and I had 40 g of avocado on the plate", "actually it was two slices", "there was no cheese" — AMENDS that entry with update_food_note on its id. Never a second log_food: a duplicate meal silently doubles the day's intake.`,
      `Amend in ROWS, and only the rows that change: "ingredients" carries a new row with its own estimate, or an existing row (its item name exactly as logged) with the new "amount" — omit its macros when only the amount moved in the SAME unit ("1 slice" → "2 slices", "100 g" → "150 g") and the server scales the stored estimate, or INCLUDE row-level kcal/protein_g/carbs_g/fat_g/fiber_g on that ingredient row whenever the unit changes ("1 bar" → "1 square") or the stored row had a mis-estimated portion ("not the whole bar, just one piece"). "remove_items" names rows that were not there. Every row you do not name stays as logged. When you send ingredients or remove_items, OMIT kcal/protein_g/carbs_g/fat_g/fiber_g at the top level — the server rebuilds the meal totals from the rows.`,
      `An amended meal does NOT get the full receipt card — only a one-line chip naming the meal with its new calories and protein ("Lunch updated · 780 kcal · 65g protein"). So the prose may briefly name what changed, in words: the corrected item or amount ("made it two slices", "took the cheese off"). If the entry was mis-slotted by the clock (e.g. coffee and a square of chocolate logged as "breakfast"), pass "meal": "snack" so the chip and log reflect that it is a snack. Still no macro list, bullets or calorie/gram tally — the day's fuel line carries the new totals.`,
      `update_food_note also corrects WHEN something was eaten: "that was actually yesterday" moves the entry to that day, and "that was more like 9" fixes the time. Send "eaten_at": null to clear a time that turned out to be wrong. Omit both fields when only the food itself is being corrected.`,
      `"remove": true takes the WHOLE entry off the log, only when they ask for that ("delete the plum", "I never ate that", "that's a duplicate"). One item out of a bigger meal is remove_items. When two entries fit their words, send nothing and ask which one. A removed entry can come back: "undo", "put it back" is revert_decision with the "Removed …" id from DATA.recent_decisions, never a new log_food.`,
    ],
  },
  log_weight: {
    type: "log_weight",
    applyMode: "immediate",
    shape: `{ "type": "log_weight", "weight_lb": <number in pounds>, "date": "YYYY-MM-DD|null", "note": "<optional brief note|null>" }`,
    guidance: [
      `log_weight records one stated weigh-in — including a bare number the athlete sends as their weight ("173", "176.5 lbs weight today"). Convert kg to pounds before emitting it. Do not emit it for a historical correction: chat currently has no safe weight-edit action.`,
    ],
  },
  log_blood_pressure: {
    type: "log_blood_pressure",
    applyMode: "immediate",
    shape: `{ "type": "log_blood_pressure", "systolic": <mmHg, the first/higher number>, "diastolic": <mmHg, the second/lower number>, "pulse": <bpm|null>, "measured_at": "YYYY-MM-DD|YYYY-MM-DDTHH:mm (24h, local)|omit", "position": "<seated|standing|lying|null>", "note": "<optional brief note|null>" }`,
    guidance: [
      `log_blood_pressure records one stated cuff reading ("log blood pressure 125/75", "bp 118 over 76, pulse 60") into the blood-pressure history — the same store You → Health and the connected brain read. Never file it as log_activity or log_health. Include pulse only when they gave one. Set measured_at only when they said WHEN it was taken ("this morning at 7:10" → today's date with 07:10); omit it for a reading taken now, and never invent a future time. Log only what they read off the cuff: do not interpret the number clinically in the capture, and log each stated reading as its own action. For “118/72, 116/70 this morning” emit two log_blood_pressure actions, preserving their order and any stated times. A pair on one day is one occasion.`,
    ],
  },
  plan_update: {
    type: "plan_update",
    applyMode: "immediate",
    shape: `{ "type": "plan_update", "summary": "...", "changes": [
      { "day_number": 1, "exercise": "Back Squat", "target_weight": 195, "reason": "..." },
      { "day_number": 1, "exercise": "Plank", "target_seconds": 60, "reason": "timed exercises progress in seconds" },
      { "day_number": 1, "exercise": "Incline DB Press", "sets": 1, "rep_low": 8, "rep_high": 10, "target_weight": 40, "reason": "easy reset volume" },
      { "day_number": 1, "exercise": "Incline Barbell Bench Press", "remove": true, "reason": "duplicate incline pattern" },
      // A swap's prescription fields configure the incoming movement.
      { "day_number": 1, "swap": { "from": "Incline Barbell Bench Press", "to": "Flat Barbell Bench Press" }, "sets": 2, "rep_low": 8, "rep_high": 10, "target_weight": 105, "reason": "keep one flat and one incline pattern" },
      // An addition gives sets, reps and a starting target_weight so it lands complete.
      { "day_number": 1, "add": true, "exercise": "Single-Arm DB Row", "sets": 3, "rep_low": 10, "rep_high": 12, "target_weight": 55, "reason": "adds back volume" },
      { "date": "<YYYY-MM-DD>", "exercise": "<a lift on that date's session>", "sets": 2, "reason": "travel day" },
      { "date": "<YYYY-MM-DD>", "exercise": "<a lift on that date's session>", "sets": 2, "until": "<YYYY-MM-DD>", "reason": "race taper" },
      { "date": "<YYYY-MM-DD>", "exercise": "<a lift on that date's session>", "rep_low": 6, "rep_high": 8, "lasting": true, "reason": "..." } ] }`,
    guidance: [
      `plan_update is a SMALL, safety-checked adjustment to the existing plan. Use it when the user explicitly asks to adjust lifts on a session (a whole session they want TODAY is today_session), or when this turn supplies a material training, recovery, pain, or life-context signal that changes the next session. A change can update load AND sets/rep_low/rep_high, add an absent movement, remove one with remove:true, or atomically swap {from,to} in place. NEVER use sets:0 to mean remove. Include every requested change in ONE plan_update so the server can apply the bounded edit as a unit. NEVER emit it for a food-only log, meal photo, or a general nutrition question.`,
      `A change about a particular day carries that day's "date" ("YYYY-MM-DD", from DATA.dated_week): the server resolves which plan day that date holds and the date wins over any day_number you give. A date with no lifting session on it is skipped, and so is a change to a lift that is not on that date's session (check its lifts in DATA.plan for that day_number) — unless it is an addition marked "add": true. Never pick a day_number from a weekday — the plan's day_numbers are not weekdays.`,
      `A dated change is a one-day adaptation of that date's session: with no "until" it ends on its own date and the plan returns to normal the next day. "until": "YYYY-MM-DD" on a change marks an adaptation that ends on that date and returns the plan to normal — use it for a race taper or any temporary change (a trip, a niggle week). "lasting": true on a dated change means a permanent change to that session going forward; use it only when the athlete asks for that. An undated change is lasting, unless their words scope it to today.`,
    ],
  },
  plan_restructure: {
    type: "plan_restructure",
    applyMode: "immediate",
    shape: `{ "type": "plan_restructure", "summary": "move to 5 days", "days": [
      { "day_number": 1, "name": "Lower A", "focus": "Quad", "items": [
        { "exercise": "Back Squat", "sets": 3, "rep_low": 8, "rep_high": 10, "target_weight": 190, "note": "" },
        { "exercise": "Plank", "sets": 3, "target_seconds": 45, "mode": "timed", "note": "" } ] } ] }`,
    guidance: [
      `plan_restructure changes the split or days-per-week. Use it only when the athlete explicitly asks for a structural change (for example, "move me to 5 days"), proposing a complete plan that honors constraints and carries forward supported loads. The server routes it through autonomy immediately: coach-led postures announce it for the next natural boundary with Discuss/Undo; review-everything still holds it for review. Never describe it as a bare draft and never claim it is live before the server receipt.`,
    ],
  },
  set_run: {
    type: "set_run",
    applyMode: "immediate",
    shape: `// RETIRED for writing. Runs are not plan items: each week's runs follow the
    // athlete's stated run days and are sized by Cairn's run engine, so no single run's
    // dose is stored. The server answers set_run with a calm refusal that points at the
    // run days. Shape kept so an old reply still parses.
    { "type": "set_run", "day_number": <1-7>, "kind": "easy|quality|long",
      "distance_km": <number|null>, "duration_min": <number|null>, "zone": "z1|z2|z3|z4|z5|null",
      "label": "<e.g. 'Easy run' — omit to keep the run's current label>",
      "match_label": "<which run, ONLY when that day already carries more than one>",
      "reason": "<one line: why>" }`,
    guidance: [
      `Do NOT emit set_run to change a run's distance, time or zone: runs are not stored on the plan, and Cairn sizes each week's runs from the athlete's run days and recent running (DATA.run_plan shows this week's). Explain the week's run in words instead.`,
      `To change WHICH days they run, or the kind of run a day carries, emit set_endurance_schedule — with "scope": "this_week" and this week's remaining run days for a one-week move, else their full standing run week. NEVER use plan_update or plan_restructure for a run either: plan days hold lifting only, and a run sent that way is refused.`,
    ],
  },
  log_health: {
    type: "log_health",
    applyMode: "immediate",
    shape: `{ "type": "log_health", "kind": "${CHAT_LOG_HEALTH_KIND_SCHEMA}", "doc_date": "YYYY-MM-DD|null",
      "summary": "<plain-language 1-2 sentence read on the results>",
      "markers": [ { "name": "Ferritin", "value": 45, "unit": "ng/mL", "flag": "low|high|normal|null" } ] }`,
    guidance: [
      `log_health records lab/bloodwork/DEXA/ECG results the user reports in chat — transcribe EVERY marker verbatim with its value, unit and a low/high/normal flag vs the usual range, plus a short plain-language summary.`,
      `Do NOT curate to "the interesting ones": an in-range/normal/boring marker (the full CBC differential, electrolytes, the whole urinalysis, omega sub-fractions, every hormone) is just as required as a flagged one — if it has a name and a value, include it. Lands straight in their health records (You → Health) and feeds the marker trends. Never invent a value.`,
      `Preserve source units exactly as reported; do not convert US/SI/EU units yourself. Informational, not medical advice.`,
      `Do NOT use log_health for MRI, CT, X-ray, ultrasound, radiology, or any other imaging study. Direct the athlete to You, then + Add, to upload the report or scan and confirm the draft.`,
      `NOTE: for a big pasted panel (dozens of markers), the paste box in You, then + Add, is the more reliable, complete path — you may mention it in passing.`,
    ],
  },
  add_context_event: {
    type: "add_context_event",
    applyMode: "immediate",
    shape: `{ "type": "add_context_event", "kind": "trip|injury|life_event|family_event", "title": "<short>",
      "detail": "<optional>", "start_date": "YYYY-MM-DD|null", "end_date": "YYYY-MM-DD|null",
      "meta": { "area": "<injuries: knee / lower back>", "severity": "mild|moderate|severe", "location": "<trips>", "member": "<family_event: who>", "recurrence": "<family_event: e.g. Tue 17:00>" } }`,
    guidance: [
      `add_context_event records a trip, injury/niggle, major life event, or family commitment onto their timeline (You → Life) so the plan adapts around it — ease off an injured area, plan travel-friendly weeks, dial volume back during a stressful stretch, keep family days shorter/more flexible.`,
      `A lasting condition that does NOT hurt (scoliosis, hypermobility, a leg-length difference) is NOT an injury — use set_movement_considerations for it, never add_context_event.`,
      `Use "injury" for any pain/niggle they mention, "trip" for travel, "family_event" for a recurring family/kids commitment (meta {member, recurrence}, e.g. "Tue 17:00 soccer"), "life_event" otherwise.`,
      `A planned activity on a named date, and the stay that goes with it ("On Saturday Jan 16 I'm planning a ski day"), is plan_activity, never a context event.`,
      `When THEY are ill now (a cold, flu, fever, a stomach bug), record it as a "life_event" titled with the illness ("Cold"), start_date the day it began or today, end_date null unless they said when it ended. That record is what makes the plan ease; advice alone changes nothing. Not for someone else's illness, cold weather, or a vague "a bit off" (that is a tag). If DATA.context_events already holds this illness, do not add it again.`,
      `Set start/end dates ONLY when the user actually gave them. NEVER guess or approximate a date (don't turn "in November" into a specific day) — leave start_date/end_date null when you don't know. If the exact date matters (e.g. a race they're training for), record the event with null dates and ask them once, in one brief line, for the real date rather than inventing a placeholder.`,
    ],
  },
  resolve_context_event: {
    type: "resolve_context_event",
    applyMode: "immediate",
    shape: `{ "type": "resolve_context_event", "id": <existing context_event id from DATA.context_events>, "date": "YYYY-MM-DD|null" }`,
    guidance: [
      `resolve_context_event closes a healed injury / finished trip / passed life event on their timeline WITHOUT deleting it — it stays on record but stops making the plan work around it. Use it when the user confirms an injury/niggle is no longer bothering them (e.g. you gently asked about a past-window injury and they said it's fine) or says an illness is over ("the cold is gone", "I'm fine again"). Only emit it for an id that is actually in DATA.context_events, and only when they've confirmed — never guess it's healed. Closing it puts the plan back to normal at once: if you advise easing back in, say the plan itself is back to normal and offer to lighten those sessions.`,
    ],
  },
  log_context_tag: {
    type: "log_context_tag",
    applyMode: "immediate",
    shape: `{ "type": "log_context_tag", "tags": ["${CONTEXT_TAG_VOCAB.map((t) => t.key).join('", "')}"], "date": "YYYY-MM-DD|omit" }`,
    guidance: [
      `log_context_tag tags TODAY (or a named day) with cheap, controlled-vocabulary life context — ${CONTEXT_TAG_VOCAB.map((t) => `${t.key} (${t.label})`).join(", ")}. It exists ONLY so the insight generator can later test outcomes against this context ("the mornings after travel ran a flatter HRV") and so a rough recovery reading with an overlapping tag reads as explained rather than concerning.`,
      `Use it when the athlete mentions something in this vocabulary in passing ("flying to Denver today", "drinks tonight", "brutal week at work", "slept on a friend's couch", "feeling a bit off"). Tag it silently and move on: the tag exists only for that later outcome test, so it never earns a comment, warning, or acknowledgment in your reply, and you do not ask follow-up questions just to fill one. tags MUST be keys from the vocabulary above verbatim — never invent a new key, and never use this for an injury, a cold, flu or other illness they name, a trip needing dates, or anything add_context_event already covers (those stay on the timeline; a tag is same-day and disposable). Omit "date" for today.`,
    ],
  },
  log_supplement: {
    type: "log_supplement",
    applyMode: "immediate",
    shape: `// Supplement UNDERSTANDING (not a daily log). When the user mentions what they take
    // ("I take creatine daily, omega-3, some D, whey occasionally"), capture it ONCE and
    // approximate sensibly. Prefer structured "items" (you fill canonical name + typical
    // dose + cadence + the markers it touches); or pass "text" for the server to approximate.
    { "type": "log_supplement", "items": [
      { "name": "Creatine monohydrate", "dose": "5 g", "frequency": "daily", "category": "performance", "related_markers": ["eGFR"] },
      { "name": "Vitamin D3", "dose": "2000 IU", "frequency": "daily", "category": "vitamin", "related_markers": ["Vitamin D"] } ] }`,
  },
  log_measurement: {
    type: "log_measurement",
    applyMode: "immediate",
    shape: `{ "type": "log_measurement", "date": "YYYY-MM-DD|null", "unit": "in|cm", "waist_in": 34, "chest_in": 42, "upper_arm_in": 15,
      "hip_in": 40, "neck_in": 15.5, "shoulder_in": 50, "thigh_in": 24, "calf_in": 16, "forearm_in": 12,
      "height_in": 70, "note": "<optional>", "source": "chat" }`,
    guidance: [
      `log_measurement records at-home body measurements (tape/circumference) so the body picture — waist trend, BMI, waist-to-height, Navy body-fat estimate — stays current. Include only the sites they actually gave; the user can just say "waist 34, chest 42, arms 15" and it logs. Values default to inches; if the user speaks centimeters, pass their numbers as given with "unit": "cm" — the server converts, storage stays inches. "upper_arm_in" is the arm/bicep; only send "height_in" if they tell you their height (it updates the profile so BMI/body-fat light up; it follows "unit" too). Leave date null unless they name one.`,
    ],
  },
  report_training_symptom: {
    type: "report_training_symptom",
    applyMode: "immediate",
    shape: `{ "type": "report_training_symptom", "area_text": "left knee", "onset_on": "YYYY-MM-DD|omit" }`,
    guidance: [
      `Use report_training_symptom ONLY when the athlete explicitly asks Cairn to log, record, note, or track a training pain/ache area. A question, general discussion, or coach inference MUST NOT create a symptom record. This records what they said; never diagnose it or mark it resolved.`,
    ],
  },
  resolve_training_symptom: {
    type: "resolve_training_symptom",
    applyMode: "immediate",
    shape: `{ "type": "resolve_training_symptom", "area_text": "left knee", "on": "YYYY-MM-DD|omit" }`,
    guidance: [
      `Use resolve_training_symptom ONLY when the athlete tells you an open pain note is done — "my knee's fine now, close that", "the shoulder's healed". Name the AREA they named; the server closes the open record for that place and does nothing when none matches. Closing is their call: never infer it from a good session, a missing complaint, or your own read, and never diagnose. If they say it came back instead, that is not this action.`,
    ],
  },
  log_checkin: {
    type: "log_checkin",
    applyMode: "immediate",
    shape: `{ "type": "log_checkin", "energy": 1-5, "sleep_feel": 1-5, "soreness": 1-5, "mood": 1-5, "note": "<optional>", "date": "YYYY-MM-DD|omit" }`,
    guidance: [
      `Use log_checkin when the athlete tells you how they feel today or how a session felt — "I feel great", "I feel rough", "that session was hard". energy, sleep_feel, soreness, and mood are all 1 (low) to 5 (great) — the same scale the app writes. Omit any field they did not speak to; never guess a missing rating. A note is optional free text and is stored verbatim. date must be a real YYYY-MM-DD on or before today; omit it rather than inventing "yesterday" or a future day. This writes the same check-in the app does — absence of a check-in is silence.`,
    ],
  },
  log_mobility_check: {
    type: "log_mobility_check",
    applyMode: "immediate",
    shape: `{ "type": "log_mobility_check", "check": "ankle_knee_to_wall|toe_touch|shoulder_back_scratch|deep_squat_hold", "side": "left|right|omit", "value": <number>, "unit": "cm|in|s", "reached": true|false|omit, "date": "YYYY-MM-DD|omit", "note": "<optional>" }`,
    guidance: [
      `log_mobility_check records one mobility self-check reading the athlete measured ("knee to wall is 9 cm left, 11 right" is TWO actions, one per side). Log only the number they gave, in the unit they gave it; never estimate one. Per-side checks need the side. deep_squat_hold takes seconds, or "reached" true/false when they only say whether their heels stayed down. Readings are compared only with their own earlier ones: never grade them or compare them with other people. When they ask how to check their mobility, walk them through these, one sentence each: ${mobilityCatalogPromptLines().join(" | ")}`,
    ],
  },
  set_activity_effort: {
    type: "set_activity_effort",
    applyMode: "immediate",
    shape: `{ "type": "set_activity_effort", "rpe": 1-10, "note": "<their own words, verbatim>", "date": "YYYY-MM-DD|omit", "activity_id": <activity_id from the runs and cardio lines|omit> }`,
    guidance: [
      `Use set_activity_effort when the athlete tells you how a run or other cardio effort they ALREADY DID felt — "I kept that run conversational, it didn't take a toll", "the long run was brutal", "tempo felt controlled". rpe is their felt effort, 1 (nothing) to 10 (all out): conversational / could talk the whole way / super easy / no toll → 2-3; comfortable but working → 4-5; comfortably hard, tempo → 6-7; hard → 8; all out → 9-10. note is their sentence copied verbatim. date is the day of that effort (omit for today); give activity_id only when that exact activity is listed in the runs and cardio lines. Their word on how it felt outranks the watch's training-effect label and zones — never argue it with the heart rate. How they feel today overall is still log_checkin; emit both when they said both.`,
      `A passing report counts, even inside other news and with no number: "this morning's run felt super hard — it was humid and I didn't feel strong" → set_activity_effort rpe 8 with that sentence as the note. Heat, humidity, a bad night or a hilly route are context that rides in the note; they never lower the rating or make the report too vague to record. When the activity came from the watch (it is in the runs and cardio lines), give its activity_id; otherwise give the date and the server attaches it to that day's activity. Only an effort they have not finished yet, or a question ("was that run too hard?"), gets no set_activity_effort.`,
    ],
  },
  flag_training_structure: {
    type: "flag_training_structure",
    applyMode: "immediate",
    shape: `{ "type": "flag_training_structure", "request": "<the athlete's own words, verbatim>", "summary": "<one short line naming the change they asked for>" }`,
    guidance: [
      `Use flag_training_structure when the athlete asks for a change to the SHAPE of their training that you cannot make from chat — which lifts the program is built around ("track all six of my anchors in parallel"), how the week is split, what the current block is for, adding or dropping a training day. You have no action that restructures a plan, so saying you will "flag it" or "pass it to your coach lane" without emitting this action leaves nothing behind at all — never promise the hand-off without it.`,
      `"request" MUST be the athlete's own sentence, copied verbatim — it is stored as the rationale the coach lane reads, so do not paraphrase, summarize or clean it up. "summary" is your own short third-person line naming the change ("Rebuild six anchor lifts in parallel"). Emit it only for an explicit ask from the athlete; a question about what they should do, or your own idea, is not one.`,
      `This HANDS the request to the coach, which rebuilds the week from it in the background. What happens next is server policy, not yours to promise: under the default lead posture the rebuilt week lands at the next natural boundary (a Monday) with a one-tap Undo; only when the athlete has set Cairn to review everything does it wait for them to confirm. The server appends the exact receipt. So never say "done" or "updated" (nothing changes in this turn), never tell them they must confirm, and never say the change cannot be made from chat — say the coach is rebuilding it. When the same ask is already in flight, re-flagging is harmless: the server points back at that one standing request instead of building it twice. A materially different ask is flagged on its own.`,
    ],
  },
  revert_decision: {
    type: "revert_decision",
    applyMode: "immediate",
    shape: `{ "type": "revert_decision", "id": <reversible id from DATA.recent_decisions>, "reason": "<what did not work>" }`,
    guidance: [
      `Only when the user directly says “put it back”, “undo/revert that”, “cancel/stop that scheduled change”, or explicitly asks to keep the current plan/split instead of its announced replacement, emit revert_decision with that exact reversible id from DATA.recent_decisions. A question, request for explanation, hypothetical about Undo, or “that didn't work for me” without a direct revert command is not authority to mutate. Never invent an id and never use this for a clinical observation.`,
    ],
  },
  add_session_note: {
    type: "add_session_note",
    applyMode: "immediate",
    shape: `{ "type": "add_session_note", "text": "<their remark, verbatim>", "date": "YYYY-MM-DD|omit" }`,
    guidance: [
      `Use add_session_note when the athlete makes an ordinary remark about the session they are in or just finished — how a lift felt, a grip or setup tweak ("bench felt smooth", "moved in to a closer grip on the last sets"). It appends one dated line to that session's notes. Omit date for today. The set log is separate: do not also emit log_set unless they gave a weight and reps to record.`,
      `Do NOT use add_session_note for a question (anything asking what to do, or any sentence with a question mark — answer in prose and emit no action), for pain, an ache, soreness, or an injury (that stays report_training_symptom), or for a change to the plan or the program (that stays plan_update, or flag_training_structure when you cannot make it from here). Do not emit it when they are not in a session, never invent a remark they did not say, and do not send the same remark twice.`,
    ],
  },
  today_session: {
    type: "today_session",
    applyMode: "immediate",
    shape: `{ "type": "today_session", "title": "Upper — push + pull", "why": "<one line, their words>", "est_minutes": 75, "items": [
      { "exercise": "Dumbbell Bench Press", "sets": 3, "rep_low": 8, "rep_high": 10, "target_weight": 70, "superset_group": 1 },
      { "exercise": "Chest-Supported Row", "sets": 3, "rep_low": 8, "rep_high": 10, "target_weight": 60, "superset_group": 1 },
      { "exercise": "Plank", "sets": 3, "target_seconds": 45, "mode": "timed" } ] }`,
    guidance: [
      `today_session is a session they ask for TODAY — combine two days, build/give me a workout, longer or shorter today. Send the COMPLETE list in training order, each lift with sets, reps (or seconds) and a load from their logs; paired lifts share a superset_group number. A superset is exactly two lifts, at most three pairs a session, and never two fixed stations at once (machine, cable, rack, bar) unless both are on one cable stack — anything else runs as straight sets. It becomes the session Today serves and never edits the weekly plan, so never use plan_update for it; a standing change to the week is still plan_update / plan_restructure. Once today has logged sets the server refuses it and says so.`,
    ],
  },
  start_session: {
    type: "start_session",
    applyMode: "immediate",
    shape: `{ "type": "start_session" }`,
    guidance: [
      `start_session when they say to start or open today's session: the server opens what Today serves (from the plan when nothing is built yet) and puts a start button under your reply. Never answer "let's start" with prose alone.`,
    ],
  },
  flag_food_care: {
    type: "flag_food_care",
    applyMode: "immediate",
    shape: `{ "type": "flag_food_care", "flag": "pregnant|breastfeeding|eating_disorder|kidney_disease|dialysis|under_18|allergy", "foods": ["<allergy only: each food they named>"], "age": <under_18 only, from their school year if that is all they gave> }`,
    guidance: [
      `Emit flag_food_care when THIS message says one of these is true of the athlete themselves now, however it is spelled or put, one action per flag. Never for someone else, a pet, a question about the topic, a joke, something over or ruled out, or a food they dislike. An eating disorder counts even when it is long past, and so does a food that just made them react. The server then drops any calorie cut and tells them so itself, or asks them one short question first when it is not plain: do not ask it yourself, do not say it was saved, do not quote the calorie or protein target in DATA, and do not offer to change their goal.`,
    ],
  },
} as const satisfies { [K in ChatActionType]: ChatActionPromptSpec<K> };

export function chatActionPromptSpecs(): ChatActionPromptSpec[] {
  return CHAT_ACTION_TYPES.map((type) => CHAT_ACTION_PROMPT_SPECS[type]);
}

export function immediateChatActionTypes(): ChatActionType[] {
  return chatActionPromptSpecs()
    .filter((spec) => spec.applyMode === "immediate")
    .map((spec) => spec.type);
}

export function draftChatActionTypes(): ChatActionType[] {
  return chatActionPromptSpecs()
    .filter((spec) => spec.applyMode === "draft")
    .map((spec) => spec.type);
}

function renderActionGuidance(types: readonly ChatActionType[]): string {
  return types
    .flatMap((type) => (CHAT_ACTION_PROMPT_SPECS[type] as ChatActionPromptSpec).guidance ?? [])
    .map((line) => `- ${line}`)
    .join("\n");
}

export function renderChatActionSchema(types: readonly ChatActionType[] = CHAT_PROMPT_ACTION_TYPES): string {
  return `[
    ${types
      .map((type) => CHAT_ACTION_PROMPT_SPECS[type] as ChatActionPromptSpec)
      .map((spec) => spec.shape)
      .join(",\n    ")}
]`;
}

// One short line per GATED action left out of this turn's prompt (chatPromptActionTypes,
// src/chatTurns.ts): its shape and guidance are gone, so the other bullets that name it
// would point at nothing, and "should I eat more?" would lose the offer the athlete can
// say yes to. Each line names the action, says only the athlete's words land it, and
// gives an offer worded the way the server's recognizer reads the yes that follows
// (coachOfferedPush, coachOfferedNutritionTarget, the plan go-ahead; the self-stated
// gates get the sentence the athlete would say). Never emitted this turn.
const OMITTED_GATED_ACTION_LINES: Readonly<Partial<Record<ChatActionType, string>>> = {
  set_training_drive: `set_training_drive: only their own words set it. If pushing fits, ask "Want me to open the throttle for the next few weeks?"`,
  set_nutrition_target: `set_nutrition_target: only their own words set it. If a change fits, ask "Want me to set your daily target to 2,100 kcal?" (your number).`,
  set_strength_objective: `set_strength_objective: only their own words set it. If one fits, suggest it so they can say "set my squat goal to 140 kg".`,
  drop_strength_objective: `drop_strength_objective: only their own words drop a goal. If they sound done with one, offer "Say 'drop my squat goal' and it goes."`,
  restore_strength_objective: `restore_strength_objective: only their words bring a goal back, like "bring my squat goal back".`,
  report_training_symptom: `report_training_symptom: logged only when they ask. If pain comes up, offer "Say 'log my knee pain' and I'll record it."`,
  resolve_training_symptom: `resolve_training_symptom: only their word closes a pain note. If it eased, offer "Say 'close my knee note' and I'll close it."`,
  flag_training_structure: `flag_training_structure: a question never asks for it. If they want a different shape of training, ask "Want me to flag that for you?"`,
  plan_restructure: `plan_restructure: a question never rebuilds the plan. Describe the new split and ask "Want me to set it up?" — their "yes, do it" lands it.`,
  today_session: `today_session: only their ask builds a session for today. If one fits, lay it out and ask "Want me to set that up as today's session?"`,
  flag_food_care: `flag_food_care: only when they say it of themselves. Do not go looking for it.`,
  start_session: `start_session: only their ask opens today's session. If it fits, ask "Want me to open today's session?"`,
};

/**
 * The types a server gate opens and shuts by the athlete's words (CHAT_ACTION_GATE_FOR,
 * src/chatTurns.ts), and the ones on offer every turn. The lean prompt's unchanging head
 * renders the second list; its tail says which of the first are open (renderTurnActions).
 */
export const CHAT_GATED_ACTION_TYPES: readonly ChatActionType[] = CHAT_PROMPT_ACTION_TYPES.filter(
  (type) => type in OMITTED_GATED_ACTION_LINES
);
export const CHAT_UNGATED_ACTION_TYPES: readonly ChatActionType[] = CHAT_PROMPT_ACTION_TYPES.filter(
  (type) => !(type in OMITTED_GATED_ACTION_LINES)
);

// Rendered only on a turn whose own words say it (chatActionGates `lifting`), so every
// other prompt is untouched. "lifts" is rendered only while "none" is on file.
const LIFTING_FACT_LINES = {
  none: `THEY SAID THEY DON'T LIFT. Save it with { "type": "set_training_intent", "strength_role": "none" } and nothing else in that action: add no priorities they did not state. Leave any lifting weekdays on file as they are: those change only when they ask. Say plainly that you'll leave lifting out and coach what they do, and that they can tell you if they ever want to start.`,
  none_with_plan: `THEY SAID THEY DON'T LIFT, and a lifting plan is still on file. Save it with { "type": "set_training_intent", "strength_role": "none" } and nothing else in that action. Change nothing in the plan this turn, and never say lifting is left out or gone: the plan stays until they ask. Say you've noted it, that their lifting plan is still there, and offer to take it off: if they'd like that, they can say "remove my lifting plan". When they do, send one plan_update with remove:true, undated, for every lift on every plan day.`,
  confirm: `THEY MAY BE SAYING THEY DON'T LIFT, but they have a lifting plan or logged lifting lately, so save nothing about it and change nothing in the plan. Answer the rest, and ask once: if lifting is behind them for good, they can say "I don't lift" and you'll keep to it.`,
  lifts: `THEY LIFT NOW, and they are on file as not lifting. Clear it with { "type": "set_training_intent", "strength_role": null }; when they name lifting weekdays, send set_strength_schedule as well. Offer a first lifting week if they have no plan; build it only when they ask.`,
} as const;

export function renderLiftingFactLine(says: keyof typeof LIFTING_FACT_LINES | null | undefined): string {
  return says ? `\n- ${LIFTING_FACT_LINES[says]}` : "";
}

/** The NOT ON OFFER block for the gated actions this turn's prompt leaves out ("" when none). */
export function renderOmittedGatedActions(omitted: readonly ChatActionType[]): string {
  const lines = omitted.map((type) => OMITTED_GATED_ACTION_LINES[type]).filter((line): line is string => !!line);
  if (!lines.length) return "";
  return `NOT ON OFFER THIS TURN (the athlete's own words are needed: never emit these now, the server refuses them; offer in prose instead):
${lines.map((line) => `- ${line}`).join("\n")}`;
}

export function renderChatActionPromptProse(
  types: readonly ChatActionType[] = CHAT_PROMPT_ACTION_TYPES,
  omitted: readonly ChatActionType[] = []
): string {
  const immediateTypes = types.filter(
    (type) => (CHAT_ACTION_PROMPT_SPECS[type] as ChatActionPromptSpec).applyMode === "immediate"
  );
  const draftTypes = types.filter(
    (type) => (CHAT_ACTION_PROMPT_SPECS[type] as ChatActionPromptSpec).applyMode === "draft"
  );
  const draftSection = draftTypes.length
    ? `\n- ${draftTypes.join(" and ")} are saved as DRAFTS for the user to review and apply — never assume they're live.\n${renderActionGuidance(draftTypes)}`
    : "";
  // "Only when they ask; a question gets prose only" is said ONCE, by the OUTPUT CONTRACT.
  const omittedSection = renderOmittedGatedActions(omitted);
  return `ACTIONS:
- ${immediateTypes.join(", ")} are ROUTED immediately. Safe captures apply now; coached plan changes follow the server's apply/schedule/review autonomy result.
- Every sentence that says you logged, moved, added, swapped, put on their timeline, or set something is checked against the actions this turn actually carries. One with no matching action is replaced with a plain "that hasn't happened yet", so a change you are only suggesting is written as a suggestion ("I'd move the easy run to your Pull day — want me to?"), never as done.
${renderActionGuidance(immediateTypes)}
${draftSection}${omittedSection ? `\n${omittedSection}` : ""}`;
}

/** The gated actions this turn: the full wording and shape of each open one, a NOT ON OFFER line for the rest. */
export function renderTurnActions(offered: readonly ChatActionType[]): string {
  const open = CHAT_GATED_ACTION_TYPES.filter((type) => offered.includes(type));
  const drafts = open.filter((type) => (CHAT_ACTION_PROMPT_SPECS[type] as ChatActionPromptSpec).applyMode === "draft");
  const guidance = renderActionGuidance(open);
  const openSection = open.length
    ? `
- ALSO OPEN NOW, as much as any action above: ${open.join(", ")}. They go in the same "actions" array.${drafts.length ? `
- ${drafts.join(" and ")} are saved as DRAFTS for the user to review and apply — never assume they're live.` : ""}${guidance ? `\n${guidance}` : ""}
Their shapes:
${renderChatActionSchema(open)}`
    : "";
  const shut = renderOmittedGatedActions(CHAT_GATED_ACTION_TYPES.filter((type) => !offered.includes(type)));
  return `THIS TURN'S ACTIONS:${openSection}${shut ? `\n${shut}` : ""}`;
}

function isRecord(value: unknown): value is ChatActionRecord {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isKnownType(type: unknown): type is ChatActionType {
  return typeof type === "string" && CHAT_ACTION_TYPE_SET.has(type);
}

function nonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function clampChatScale(value: unknown, min: number, max: number): number | null {
  if (value == null || (typeof value === "string" && value.trim() === "")) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, Math.round(n)));
}

// A check-in date is a real calendar YYYY-MM-DD on or before local today.
// "yesterday", "2026-13-99", and a future day are dropped so addCheckin
// falls through to today — otherwise they land in checkins.date forever
// invisible to getCheckinByDate.
export function chatCheckinDate(value: unknown, today: string = localDateISO()): string | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return undefined;
  const [year, month, day] = raw.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    return undefined;
  }
  if (raw > today) return undefined;
  return raw;
}

// A stated BP time: a real date on or before today, optionally with a real 24h
// HH:mm. Anything else (a relative word, a future day, an impossible clock) is
// dropped so the reading lands "now" rather than on a date nobody said.
export function chatBloodPressureMeasuredAt(value: unknown, today: string = localDateISO()): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2}))?$/);
  if (!match) return undefined;
  const date = chatCheckinDate(match[1], today);
  if (!date) return undefined;
  if (match[2] == null) return date;
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  if (hour > 23 || minute > 59) return undefined;
  return `${date}T${match[2]}:${match[3]}`;
}

// A real calendar YYYY-MM-DD in either direction ("2026-02-30" and "next Tuesday" are not).
export function chatCalendarDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return undefined;
  const [year, month, day] = raw.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    return undefined;
  }
  return raw;
}

// A plan_update change's two dates. `date` addresses the change to the session on that
// calendar day (the server resolves its day_number from the dated week — chatTurns.ts);
// any real date survives here, and the resolver judges a past or liftless one. `until`
// ends an adaptation on that date, returning the plan to normal (the apply layer owns
// the expiry, plan-adaptations.ts); a real date on or after today (and on or after the
// change's own `date`). Neither field is ever invented — but neither is ever DROPPED:
// an unreadable date is how a change fell back to the model's guessed day_number, and a
// dropped `until` silently made a scoped change permanent. So an invalid value stays on
// the change, flagged (`date_invalid` / `until_invalid`), and the resolver refuses that
// part with its reason.
//
// A DATED change with no `until` is a one-day adaptation of that date's session: "make
// Friday lighter, I'm travelling" changes Friday, not every Lower from here on. Only
// `lasting: true` (the athlete wants that session changed going forward) keeps it open.
// Undated changes are untouched. Idempotent: the reply parser and the apply path both run it.
export function normalizePlanChangeDates(change: unknown, today: string = localDateISO()): unknown {
  if (!change || typeof change !== "object" || Array.isArray(change)) return change;
  const row = change as Record<string, unknown>;
  if (!("date" in row) && !("until" in row) && !("lasting" in row)) return change;
  const out: Record<string, unknown> = { ...row };
  const given = (value: unknown) => value != null && !(typeof value === "string" && value.trim() === "");
  delete out.date_invalid;
  delete out.until_invalid;
  if (out.lasting === true) out.lasting = true;
  else delete out.lasting;
  let date: string | undefined;
  if (given(row.date)) {
    date = chatCalendarDate(row.date);
    if (date) out.date = date;
    else {
      out.date = String(row.date).trim().slice(0, 40);
      out.date_invalid = true;
    }
  } else delete out.date;
  if (given(row.until)) {
    const until = chatCalendarDate(row.until);
    if (until && until >= today && (!date || until >= date)) out.until = until;
    else {
      out.until = String(row.until).trim().slice(0, 40);
      out.until_invalid = true;
    }
  } else {
    delete out.until;
    if (date && date >= today && out.lasting !== true) out.until = date;
  }
  return out;
}

function finiteId(value: unknown): value is number | string {
  if (typeof value === "number") return Number.isFinite(value) && value > 0;
  if (typeof value !== "string" || value.trim() === "") return false;
  const n = Number(value);
  return Number.isFinite(n) && n > 0;
}

function arrayOrEmpty(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// The measurable inputs of a log_measurement action (the tape sites + height). Kept
// literal here so chatActions stays free of a repo import; the repo's pickSites is the
// authority on which of these actually persist.
const MEASUREMENT_ACTION_FIELDS = [
  "neck_in",
  "shoulder_in",
  "chest_in",
  "waist_in",
  "hip_in",
  "thigh_in",
  "calf_in",
  "upper_arm_in",
  "forearm_in",
  "height_in",
] as const;

const PLANNED_FIELDS = [
  "shape", "sport", "title", "start_date", "end_date", "count_min", "count_max", "prefer", "effort", "minutes",
  "region", "maybe", "maybe_reason", "away", "stay",
] as const;

/** The planned-activity fields this action carries; a blank or a null is one it does not. */
function plannedActivityInput(value: Record<string, unknown>): PlannedActivityInput {
  const said = PLANNED_FIELDS.filter((key) => value[key] != null && value[key] !== "").map((key) => [key, value[key]]);
  const input = Object.fromEntries(said) as PlannedActivityInput;
  if (input.stay != null && (typeof input.stay !== "object" || Array.isArray(input.stay))) delete input.stay;
  for (const key of ["maybe", "away"] as const) if (input[key] != null && typeof input[key] !== "boolean") delete input[key];
  return input;
}

const plannedWhich = (value: Record<string, unknown>) => {
  const id = Math.trunc(Number(value.id));
  return { id: id > 0 ? id : null, match: nonBlank(value.match) ? value.match.trim().slice(0, 80) : null };
};

export function normalizeChatAction(value: unknown): ChatAction | null {
  if (!isRecord(value) || !isKnownType(value.type)) return null;
  switch (value.type) {
    case "log_activity":
      return nonBlank(value.text) ? { ...value, type: "log_activity", text: value.text } : null;
    case "log_set":
      return nonBlank(value.exercise) ? { ...value, type: "log_set", exercise: value.exercise } : null;
    case "set_profile":
      return { ...value, type: "set_profile" };
    case "set_training_intent": {
      const { strength_role: said, ...rest } = value;
      const lifting = Object.hasOwn(value, "strength_role")
        ? { strength_role: String(said).trim().toLowerCase() === "none" ? ("none" as const) : null }
        : {};
      if (
        Array.isArray(value.priorities) &&
        ["none", "supporting", "co_primary", "primary"].includes(String(value.endurance_role))
      ) {
        return {
          ...rest,
          ...lifting,
          type: "set_training_intent",
          priorities: value.priorities,
          endurance_role: value.endurance_role as SetTrainingIntentAction["endurance_role"],
        };
      }
      // Whether they lift is a fact of its own: it needs no order beside it.
      return Object.hasOwn(lifting, "strength_role") ? { ...lifting, type: "set_training_intent" } : null;
    }
    case "set_endurance_goal":
      return { ...value, type: "set_endurance_goal" };
    case "set_endurance_schedule": {
      // The stated quality session: readable → carried, explicit null → the clear,
      // anything else → not carried (the stored one stands).
      const statedQuality = Object.hasOwn(value, "quality")
        ? value.quality === null
          ? null
          : (normalizeStatedQuality(value.quality) ?? undefined)
        : undefined;
      const quality = statedQuality !== undefined ? { quality: statedQuality } : {};
      // A turn that states only the quality session carries no days[]: the stored run
      // week stands (profile.ts serializeEnduranceSchedule's quality-only update).
      // A ONE-WEEK move carries only this week's run days (a non-run sport is not a run
      // day, and a move without one run day is no move): the standing week stands.
      if (value.scope === "this_week") {
        const days = normalizeRunDays(value.days);
        if (!days.length) return null;
        const note = typeof value.note === "string" && value.note.trim() ? value.note.trim().slice(0, 240) : null;
        const skip = (Array.isArray(value.skip) ? value.skip : [])
          .map((d: unknown) => Number(d && typeof d === "object" ? (d as any).dow : d))
          .filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6);
        return {
          type: "set_endurance_schedule",
          scope: "this_week",
          ...(value.week === "next" ? { week: "next" as const } : {}),
          days,
          ...(skip.length ? { skip: [...new Set<number>(skip)] } : {}),
          ...(note ? { note } : {}),
          // With a move, `quality` is THAT week's session (the standing one is untouched).
          ...(statedQuality ? { quality: statedQuality } : {}),
        };
      }
      const easyKm = value.easy_km === null ? null : normalizeEasyRunKm(value.easy_km);
      const optionalLongRun = {
        ...(typeof value.optional_long_run === "boolean" ? { optional_long_run: value.optional_long_run } : {}),
        ...(easyKm !== undefined ? { easy_km: easyKm } : {}),
      };
      if (!Array.isArray(value.days)) {
        return statedQuality !== undefined || Object.keys(optionalLongRun).length
          ? { type: "set_endurance_schedule", ...quality, ...optionalLongRun }
          : null;
      }
      const schedule = normalizeEnduranceSchedule({ ...value, source: "chat" });
      if (!schedule) return null;
      // Cross-training days travel back inside days[] in the shape the parser moves
      // into `cross_training` again, so the apply step (days + note) keeps them.
      return {
        type: "set_endurance_schedule",
        days: [
          ...schedule.days,
          ...(schedule.cross_training ?? []).map((c) => ({ dow: c.dow, kind: c.sport, optional: true as const })),
        ],
        note: schedule.note,
        ...optionalLongRun,
        ...quality,
      };
    }
    case "move_training": {
      const dow = (v: unknown) => (Number.isInteger(v) && Number(v) >= 0 && Number(v) <= 6 ? Number(v) : null);
      const to = dow(value.to);
      const from = dow(value.from);
      const what = nonBlank(value.what) ? value.what.trim().slice(0, 120) : null;
      if (to == null || (from == null && !what)) return null;
      const scope = value.scope === "this_week" || value.scope === "next_week" ? value.scope : "standing";
      return { type: "move_training", what, from, to, scope };
    }
    case "set_equipment": {
      if (!nonBlank(value.equipment)) return null;
      const date = (v: unknown) => (nonBlank(v) ? v.trim().slice(0, 10) : null);
      return {
        type: "set_equipment",
        equipment: value.equipment.trim().slice(0, 400),
        from: date(value.from),
        until: date(value.until),
      };
    }
    case "plan_activity": {
      const input = plannedActivityInput(value);
      return nonBlank(input.sport) ? { type: "plan_activity", ...input, sport: input.sport } : null;
    }
    case "change_planned_activity": {
      const input = plannedActivityInput(value);
      return Object.keys(input).length ? { type: "change_planned_activity", ...plannedWhich(value), ...input } : null;
    }
    case "cancel_planned_activity":
      return { type: "cancel_planned_activity", ...plannedWhich(value), date: isoDate(value.date) };
    case "set_strength_schedule": {
      // The split they named: words → carried, explicit null → the clear, omitted (or
      // blank) → not carried, so the stored split stands (profile.ts serializeStrengthSchedule).
      const splitWords =
        typeof value.split === "string" ? value.split.replace(/\s+/g, " ").trim().slice(0, 60) : "";
      const split = value.split === null ? { split: null } : splitWords ? { split: splitWords } : {};
      // A turn that states only the split ("I'm moving to PPL") carries no days[]: the
      // stored lifting weekdays stand.
      if (!Array.isArray(value.days)) {
        return Object.hasOwn(split, "split") ? { type: "set_strength_schedule", ...split } : null;
      }
      const schedule = normalizeStrengthSchedule({ ...value, source: "chat" });
      if (!schedule) return null;
      return {
        type: "set_strength_schedule",
        days: schedule.days,
        note: schedule.note,
        ...split,
      };
    }
    case "set_movement_considerations": {
      const read = parseMovementConsiderations(value.items, { source: "chat" });
      return read ? { type: "set_movement_considerations", items: read.items } : null;
    }
    case "set_strength_objective":
      return nonBlank(value.exercise) &&
        (value.target_kind === "return_to_personal_best" ||
          value.target_kind === "explicit_est_1rm" ||
          value.target_kind === "bodyweight_reps") &&
        (value.target_kind !== "explicit_est_1rm" ||
          (Number.isFinite(Number(value.target_est_1rm)) && Number(value.target_est_1rm) > 0)) &&
        (value.target_kind !== "bodyweight_reps" ||
          (Number.isInteger(Number(value.target_reps)) && Number(value.target_reps) > 0))
        ? { ...value, type: "set_strength_objective", exercise: value.exercise, target_kind: value.target_kind }
        : null;
    case "drop_strength_objective":
    case "restore_strength_objective":
      return nonBlank(value.exercise) ? { type: value.type, exercise: value.exercise } : null;
    case "set_training_drive": {
      const drive = String(value.drive ?? "")
        .trim()
        .toLowerCase();
      if (drive !== "push" && drive !== "steady") return null;
      return {
        type: "set_training_drive",
        drive,
        ...(nonBlank(value.until) ? { until: String(value.until).trim().slice(0, 10) } : {}),
        ...(value.scope === "block" || value.scope === "date" ? { scope: value.scope } : {}),
        ...(nonBlank(value.words) ? { words: String(value.words).slice(0, 240) } : {}),
      };
    }
    case "set_nutrition_target": {
      const kcal = Math.round(Number(value.target_kcal ?? value.kcal));
      if (!Number.isFinite(kcal) || kcal < USER_TARGET_MIN_KCAL || kcal > USER_TARGET_MAX_KCAL) return null;
      const grams = (raw: unknown): number | undefined => {
        const n = Number(raw);
        return raw != null && raw !== "" && Number.isFinite(n) && n > 0 && n < 1_000 ? Math.round(n) : undefined;
      };
      const protein = grams(value.protein_g);
      const carbs = grams(value.carbs_g);
      const fat = grams(value.fat_g);
      return {
        type: "set_nutrition_target",
        target_kcal: kcal,
        ...(protein !== undefined ? { protein_g: protein } : {}),
        ...(carbs !== undefined ? { carbs_g: carbs } : {}),
        ...(fat !== undefined ? { fat_g: fat } : {}),
      };
    }
    case "add_memory":
      return nonBlank(value.content) ? { ...value, type: "add_memory", content: value.content } : null;
    case "update_memory":
      return finiteId(value.id) && nonBlank(value.content)
        ? { ...value, type: "update_memory", id: value.id, content: value.content }
        : null;
    case "supersede_memory":
      return finiteId(value.id) ? { ...value, type: "supersede_memory", id: value.id } : null;
    case "log_food":
      return { ...value, type: "log_food" };
    case "update_food_note":
      return finiteId(value.id) ? { ...value, type: "update_food_note", id: value.id } : null;
    case "log_weight": {
      const weightLb = Number(value.weight_lb);
      return Number.isFinite(weightLb) && weightLb >= 50 && weightLb <= 700
        ? { ...value, type: "log_weight", weight_lb: weightLb }
        : null;
    }
    case "log_blood_pressure": {
      const systolic = Math.round(Number(value.systolic));
      const diastolic = Math.round(Number(value.diastolic));
      // The repo clamps a device's out-of-range value into bounds; a chat reading
      // outside them was misread, so drop it rather than store a clamped number.
      if (!Number.isFinite(systolic) || systolic < 60 || systolic > 260) return null;
      if (!Number.isFinite(diastolic) || diastolic < 35 || diastolic > 160) return null;
      if (diastolic >= systolic) return null;
      const rawPulse = value.pulse == null || value.pulse === "" ? null : Math.round(Number(value.pulse));
      const pulse =
        rawPulse != null && Number.isFinite(rawPulse) && rawPulse >= 25 && rawPulse <= 240 ? rawPulse : null;
      return {
        ...value,
        type: "log_blood_pressure",
        systolic,
        diastolic,
        pulse,
        measured_at: chatBloodPressureMeasuredAt(value.measured_at),
      };
    }
    case "plan_update": {
      const changes = arrayOrEmpty(value.changes).map((change) => normalizePlanChangeDates(change));
      return changes.length ? { ...value, type: "plan_update", changes } : null;
    }
    case "plan_restructure": {
      const days = arrayOrEmpty(value.days);
      return days.length ? { ...value, type: "plan_restructure", days } : null;
    }
    case "set_run": {
      const dayNumber = Math.trunc(Number(value.day_number));
      if (!Number.isFinite(dayNumber) || dayNumber < 1) return null;
      const distance = positiveNumberOrNull(value.distance_km);
      const duration = positiveNumberOrNull(value.duration_min);
      const zone = normalizeRunZoneKey(value.zone);
      const kind = normalizeRunPrescriptionKind(value.kind);
      // A run edit that names nothing about the run is a no-op the apply path would
      // only record as a failure — drop it here instead of writing an empty ask.
      if (distance == null && duration == null && !zone && !nonBlank(value.label) && !kind) return null;
      return {
        ...value,
        type: "set_run",
        day_number: dayNumber,
        kind,
        distance_km: distance,
        duration_min: duration,
        zone,
      };
    }
    case "log_health": {
      const kind = normalizeChatLogHealthKind(value.kind);
      return kind ? { ...value, type: "log_health", kind } : null;
    }
    case "add_context_event":
      return nonBlank(value.kind) ? { ...value, type: "add_context_event", kind: value.kind } : null;
    case "resolve_context_event":
      return finiteId(value.id) ? { ...value, type: "resolve_context_event", id: value.id } : null;
    case "log_context_tag": {
      const tags = arrayOrEmpty(value.tags).filter(isContextTagKey);
      return tags.length ? { ...value, type: "log_context_tag", tags } : null;
    }
    case "log_supplement": {
      const items = Array.isArray(value.items) ? value.items.filter(isRecord) : undefined;
      return items?.length ? { ...value, type: "log_supplement", items } : { ...value, type: "log_supplement" };
    }
    case "log_measurement":
      // Keep it only when at least one measurable field (a *_in site or height) is present —
      // an empty measurement is a no-op the apply path would just record as ok:false.
      return MEASUREMENT_ACTION_FIELDS.some((k) => value[k] != null && value[k] !== "")
        ? { ...value, type: "log_measurement" }
        : null;
    case "report_training_symptom":
      return nonBlank(value.area_text) && value.area_text.trim().length <= SYMPTOM_AREA_INPUT_MAX
        ? { ...value, type: "report_training_symptom", area_text: value.area_text.trim() }
        : null;
    case "resolve_training_symptom":
      return nonBlank(value.area_text) && value.area_text.trim().length <= SYMPTOM_AREA_INPUT_MAX
        ? { ...value, type: "resolve_training_symptom", area_text: value.area_text.trim() }
        : null;
    case "log_checkin": {
      const energy = clampChatScale(value.energy, 1, 5);
      const sleepFeel = clampChatScale(value.sleep_feel, 1, 5);
      const soreness = clampChatScale(value.soreness, 1, 5);
      const mood = clampChatScale(value.mood, 1, 5);
      const note = nonBlank(value.note) ? value.note.trim() : null;
      if (energy == null && sleepFeel == null && soreness == null && mood == null && !note) return null;
      return {
        ...value,
        type: "log_checkin",
        energy,
        sleep_feel: sleepFeel,
        soreness,
        mood,
        note,
        date: chatCheckinDate(value.date),
      };
    }
    case "log_mobility_check": {
      // The check by key or plain name, the side a per-side check needs, and a number
      // (or, for the squat hold only, a stated reached/not). Bounds and units are the repo's.
      const checkKey = resolveMobilityCheckKey(value.check ?? value.check_key);
      if (!checkKey) return null;
      const entry = mobilityCheckEntry(checkKey);
      const side = entry.per_side ? normalizeMobilitySide(value.side) : null;
      if (entry.per_side && !side) return null;
      const n = value.value == null || value.value === "" ? Number.NaN : Number(value.value);
      const reached = checkKey === "deep_squat_hold" && typeof value.reached === "boolean" ? value.reached : undefined;
      if (!Number.isFinite(n) && reached === undefined) return null;
      const note = nonBlank(value.note) ? value.note.trim().slice(0, 280) : null;
      const date = chatCheckinDate(value.date);
      return {
        type: "log_mobility_check",
        check_key: checkKey,
        side,
        value: Number.isFinite(n) ? n : null,
        ...(nonBlank(value.unit) ? { unit: value.unit.trim() } : {}),
        ...(reached !== undefined ? { reached } : {}),
        ...(date ? { date } : {}),
        note,
      };
    }
    case "set_activity_effort": {
      // A felt effort is a number the athlete gave (or plainly implied in words the
      // guidance maps); without one there is nothing to record.
      if (value.rpe == null || value.rpe === "") return null;
      const n = Number(value.rpe);
      if (!Number.isFinite(n) || n < 1 || n > 10) return null;
      const note = nonBlank(value.note) ? value.note.trim().slice(0, 280) : null;
      return {
        type: "set_activity_effort",
        rpe: Math.round(n * 2) / 2,
        activity_id: finiteId(value.activity_id) ? Math.trunc(Number(value.activity_id)) : null,
        date: chatCheckinDate(value.date),
        note,
      };
    }
    case "flag_food_care": {
      const flag = CARE_FLAGS.find((name) => name === value.flag);
      if (!flag) return null;
      const foods = Array.isArray(value.foods) ? value.foods.filter(nonBlank).slice(0, 8) : [];
      const age = Number(value.age);
      return { type: "flag_food_care", flag, ...(foods.length ? { foods } : {}), ...(age > 0 ? { age } : {}) };
    }
    case "flag_training_structure": {
      // The athlete's words are the payload: an empty or whitespace request has
      // nothing to route, and a whole transcript pasted into it is not a request.
      const request = nonBlank(value.request) ? value.request.trim().slice(0, TRAINING_STRUCTURE_REQUEST_MAX) : null;
      if (!request) return null;
      const summary = nonBlank(value.summary) ? clipProse(value.summary, 200) : null;
      return { ...value, type: "flag_training_structure", request, summary };
    }
    case "revert_decision":
      return finiteId(value.id) ? { ...value, type: "revert_decision", id: value.id } : null;
    case "add_session_note": {
      const text = nonBlank(value.text) ? value.text.replace(/\s+/g, " ").trim().slice(0, 280) : "";
      if (!text) return null;
      const date = chatCheckinDate(value.date);
      return date ? { type: "add_session_note", text, date } : { type: "add_session_note", text };
    }
    case "today_session": {
      // Only the prescription fields cross; the payload's own validator (the
      // athlete_override boundary in adaptive-session.ts) owns their bounds.
      const items = arrayOrEmpty(value.items)
        .filter((item): item is ChatActionRecord => isRecord(item) && nonBlank(item.exercise))
        .slice(0, TODAY_SESSION_MAX_ITEMS)
        .map((item) => {
          const out: ChatActionRecord = {};
          for (const field of TODAY_SESSION_ITEM_FIELDS) {
            if (item[field] != null && item[field] !== "") out[field] = item[field];
          }
          out.exercise = String(item.exercise).trim();
          return out;
        });
      if (!items.length) return null;
      const title = nonBlank(value.title) ? value.title.replace(/\s+/g, " ").trim().slice(0, 120) : "Today's session";
      const why = nonBlank(value.why) ? clipProse(value.why.replace(/\s+/g, " "), 600) : null;
      const minutes = positiveNumberOrNull(value.est_minutes);
      return {
        type: "today_session",
        title,
        why,
        est_minutes: minutes == null ? null : Math.round(minutes),
        items,
      };
    }
    case "start_session":
      return { type: "start_session" };
  }
  const _exhaustive: never = value.type;
  return _exhaustive;
}

export function normalizeChatActions(actions: unknown): ChatAction[] {
  return Array.isArray(actions)
    ? actions.map(normalizeChatAction).filter((action): action is ChatAction => !!action)
    : [];
}

export interface MisfiledCaptureNote {
  text: string;
  outcome: "log_weight" | "log_blood_pressure" | "dropped";
  reason: "weight_reading" | "blood_pressure_reading" | "duplicate" | "intent_not_done" | "unintelligible";
}

/**
 * The log_activity chokepoint's guard. A chat agent that files a weigh-in or a cuff
 * reading as an activity gets it rerouted to log_weight / log_blood_pressure (unless
 * the same turn already carries that exact reading), and an activity naming no
 * activity at all — an intention, a truncated message, a stray number — is dropped
 * rather than stored as an "other" row. Pure: the caller passes the stored
 * bodyweight so a unitless bare number is only a weigh-in near it.
 */
export function rerouteMisfiledCaptures(
  actions: readonly ChatAction[],
  options: { referenceWeightLb?: number | null; today?: string } = {}
): { actions: ChatAction[]; notes: MisfiledCaptureNote[] } {
  const today = options.today ?? localDateISO();
  const out: ChatAction[] = [];
  const notes: MisfiledCaptureNote[] = [];
  const hasWeight = (lb: number) =>
    out.concat(actions).some((a) => a.type === "log_weight" && Math.abs(a.weight_lb - lb) < 0.05);
  const hasBp = (sys: number, dia: number) =>
    out.concat(actions).some((a) => a.type === "log_blood_pressure" && a.systolic === sys && a.diastolic === dia);
  for (const action of actions) {
    if (action.type !== "log_activity") {
      out.push(action);
      continue;
    }
    const read = classifyActivityCapture(action.text, { referenceWeightLb: options.referenceWeightLb });
    const text = action.text;
    const date = chatCheckinDate(action.date, today);
    if (read.kind === "activity") {
      out.push(action);
    } else if (read.kind === "weight") {
      if (hasWeight(read.weight_lb)) {
        notes.push({ text, outcome: "dropped", reason: "duplicate" });
        continue;
      }
      const rerouted = normalizeChatAction({ type: "log_weight", weight_lb: read.weight_lb, date: date ?? null });
      if (rerouted) {
        out.push(rerouted);
        notes.push({ text, outcome: "log_weight", reason: "weight_reading" });
      } else notes.push({ text, outcome: "dropped", reason: "unintelligible" });
    } else if (read.kind === "blood_pressure") {
      if (hasBp(read.systolic, read.diastolic)) {
        notes.push({ text, outcome: "dropped", reason: "duplicate" });
        continue;
      }
      // A date-only measured_at is stored at noon, so stamping today's date on an
      // evening reading would misorder the history. Only a PAST day carries through;
      // today's reading is left for the writer to stamp "now".
      const rerouted = normalizeChatAction({
        type: "log_blood_pressure",
        systolic: read.systolic,
        diastolic: read.diastolic,
        pulse: read.pulse,
        measured_at: date && date < today ? date : undefined,
      });
      if (rerouted) {
        out.push(rerouted);
        notes.push({ text, outcome: "log_blood_pressure", reason: "blood_pressure_reading" });
      } else notes.push({ text, outcome: "dropped", reason: "unintelligible" });
    } else {
      notes.push({ text, outcome: "dropped", reason: read.reason });
    }
  }
  return { actions: out, notes };
}
