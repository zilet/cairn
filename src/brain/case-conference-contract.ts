import { clipText } from "../repo/shared.js";
import {
  asRecord,
  cleanIdentifier,
  cleanText,
  enumValue,
  hasOwnProperties,
  normalizeJsonObject,
  normalizeStringList,
  type JsonObject,
} from "./contract-utils.js";
import { AUTONOMY_TIERS, BRAIN_DECISION_KINDS, BRAIN_DOMAINS, BRAIN_RISK_CLASSES } from "./decision-contract.js";
import { normalizeProposedExpectation, type ProposedExpectation } from "./expectation-contract.js";

export interface CaseConferenceDecision {
  kind: (typeof BRAIN_DECISION_KINDS)[number];
  domain: (typeof BRAIN_DOMAINS)[number];
  summary: string;
  rationale: string;
  risk_class: (typeof BRAIN_RISK_CLASSES)[number];
  reversible: boolean;
  autonomy_tier: (typeof AUTONOMY_TIERS)[number];
  parallel_actions: string[];
  // A resolution CITES: `evidence_key` names a key from the opinion of a
  // specialist party to the conflict, and the server checks it (see
  // citedConflictResolutions). Kept optional at the contract boundary so an
  // uncited claim degrades to "unresolved" rather than voiding the whole
  // decision; a legacy `string[]` payload normalizes away entirely, which is
  // the same safe direction.
  resolved_conflicts: Array<{ key: string; evidence_key: string | null; resolution: string }>;
  deferred: string[];
  expectations: ProposedExpectation[];
  review_window: string;
  user_explanation: string;
  revision: CaseConferenceRevision | null;
}

export type CaseConferenceRevision =
  // `replaces`: open asks this one stands in for. A request; the server decides (autonomy-service).
  | { type: "plan_update"; summary: string | null; changes: JsonObject[]; replaces?: number[] }
  | { type: "plan_restructure"; summary: string | null; days: JsonObject[] }
  | {
      type: "nutrition_target";
      summary: string | null;
      nutrition: {
        target_kcal: number;
        protein_g: number;
        carbs_g: number | null;
        fat_g: number | null;
        delta_kcal: number | null;
      };
      notes: string | null;
    };

function normalizedRevision(value: unknown): CaseConferenceRevision | null {
  const input = asRecord(value);
  if (!input) return null;
  const summary = cleanText(input.summary, 300);
  if (input.type === "plan_update") {
    const changes = (Array.isArray(input.changes) ? input.changes : [])
      .slice(0, 24)
      .map(normalizeJsonObject)
      .filter((item): item is JsonObject => {
        if (!item) return false;
        const day = Number(item.day_number);
        // A run is not a plan change any more (plan days hold strength only), so a
        // kind:"cardio" entry carries no subject here and is dropped.
        const hasSubject =
          item.kind !== "cardio" && (cleanText(item.exercise, 160) != null || normalizeJsonObject(item.swap) != null);
        return Number.isInteger(day) && day > 0 && day <= 14 && hasSubject;
      });
    const replaces = (Array.isArray(input.replaces) ? input.replaces : [])
      .map(Number)
      .filter((id) => id > 0)
      .slice(0, 12);
    return changes.length ? { type: "plan_update", summary, changes, ...(replaces.length ? { replaces } : {}) } : null;
  }
  if (input.type === "plan_restructure") {
    const days = (Array.isArray(input.days) ? input.days : [])
      .slice(0, 14)
      .map(normalizeJsonObject)
      .filter((item): item is JsonObject => {
        if (!item) return false;
        const day = Number(item.day_number);
        return (
          Number.isInteger(day) &&
          day > 0 &&
          day <= 14 &&
          cleanText(item.name, 160) != null &&
          Array.isArray(item.items)
        );
      });
    return days.length ? { type: "plan_restructure", summary, days } : null;
  }
  if (input.type === "nutrition_target") {
    const nutrition = asRecord(input.nutrition);
    const targetKcal = Number(nutrition?.target_kcal);
    const protein = Number(nutrition?.protein_g);
    if (!Number.isFinite(targetKcal) || targetKcal < 1_200 || targetKcal > 10_000) return null;
    if (!Number.isFinite(protein) || protein < 0 || protein > 500) return null;
    const optional = (value: unknown, max: number): number | null => {
      if (value == null || value === "") return null;
      const number = Number(value);
      return Number.isFinite(number) ? Math.max(0, Math.min(max, Math.round(number))) : null;
    };
    const delta = Number(nutrition?.delta_kcal);
    return {
      type: "nutrition_target",
      summary,
      nutrition: {
        target_kcal: Math.round(targetKcal),
        protein_g: Math.round(protein),
        carbs_g: optional(nutrition?.carbs_g, 2_000),
        fat_g: optional(nutrition?.fat_g, 1_000),
        delta_kcal: Number.isFinite(delta) ? Math.max(-500, Math.min(500, Math.round(delta))) : null,
      },
      notes: cleanText(input.notes, 500),
    };
  }
  return null;
}

function ownKeysAllowed(input: Record<string, unknown>, allowed: readonly string[]): boolean {
  const set = new Set(allowed);
  return Object.keys(input).every((key) => set.has(key));
}

function nullableString(value: unknown): boolean {
  return value == null || typeof value === "string";
}

function nullableBoundedFinite(value: unknown, min: number, max: number): boolean {
  return value == null || (typeof value === "number" && Number.isFinite(value) && value >= min && value <= max);
}

function nullableInteger(value: unknown, min: number, max: number): boolean {
  return value == null || (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max);
}

/** The most assistance a written load can carry. Negative = assisted, everywhere in Cairn. */
const MIN_LOAD = -1_000;
const ASSIST_SIGN_BAND = 1.5;
/** How far one change can move assistance: the step the plan's own apply clamp allows (plan.ts). */
const ASSIST_STEP_LB = 10;

const PLAN_CHANGE_KEYS = [
  "day_number",
  "exercise",
  "remove",
  "target_weight",
  "target_seconds",
  "sets",
  "rep_low",
  "rep_high",
  "reason",
  "note",
  "mode",
  "swap",
] as const;

function strictPlanChange(value: unknown): JsonObject | null {
  const input = asRecord(value);
  if (!input || !ownKeysAllowed(input, PLAN_CHANGE_KEYS)) return null;
  if (typeof input.day_number !== "number" || !Number.isInteger(input.day_number)) return null;
  if (input.day_number < 1 || input.day_number > 14) return null;
  if (input.exercise != null && (typeof input.exercise !== "string" || !input.exercise.trim())) return null;
  if (input.remove != null && typeof input.remove !== "boolean") return null;
  if (!nullableBoundedFinite(input.target_weight, MIN_LOAD, 5_000)) return null;
  if (!nullableInteger(input.target_seconds, 1, 3_600)) return null;
  if (!nullableInteger(input.sets, 0, 20)) return null;
  if (!nullableInteger(input.rep_low, 1, 100) || !nullableInteger(input.rep_high, 1, 100)) return null;
  if (typeof input.rep_low === "number" && typeof input.rep_high === "number" && input.rep_low > input.rep_high)
    return null;
  if (!nullableString(input.reason) || !nullableString(input.note)) return null;
  if (input.mode != null && input.mode !== "reps" && input.mode !== "timed") return null;
  const swap = input.swap == null ? null : asRecord(input.swap);
  if (input.swap != null) {
    if (!swap || !ownKeysAllowed(swap, ["from", "to"]) || !hasOwnProperties(swap, ["from", "to"])) return null;
    if (typeof swap.from !== "string" || !swap.from.trim() || typeof swap.to !== "string" || !swap.to.trim())
      return null;
  }
  if (!(typeof input.exercise === "string" && input.exercise.trim()) && !swap) return null;
  if (input.mode === "timed" && (input.rep_low != null || input.rep_high != null)) return null;
  if (input.mode === "reps" && input.target_seconds != null) return null;
  return normalizeJsonObject(input);
}

const PLAN_ITEM_KEYS = [
  "exercise",
  "sets",
  "rep_low",
  "rep_high",
  "target_weight",
  "note",
  "warmup_sets",
  "target_seconds",
  "superset_group",
  "mode",
  "kind",
] as const;

function strictPlanItem(value: unknown): boolean {
  const input = asRecord(value);
  if (!input || !ownKeysAllowed(input, PLAN_ITEM_KEYS)) return false;
  // Strength only: plan days carry no runs (migration 110), so a kind:"cardio" item — and
  // the run field family, which PLAN_ITEM_KEYS no longer admits — is refused.
  const kind = input.kind == null ? "strength" : input.kind;
  if (kind !== "strength") return false;
  if (!nullableString(input.exercise) || !nullableString(input.note)) return false;
  if (!nullableInteger(input.sets, 1, 20)) return false;
  if (!nullableInteger(input.rep_low, 1, 100) || !nullableInteger(input.rep_high, 1, 100)) return false;
  if (typeof input.rep_low === "number" && typeof input.rep_high === "number" && input.rep_low > input.rep_high)
    return false;
  if (!nullableBoundedFinite(input.target_weight, MIN_LOAD, 5_000)) return false;
  if (!nullableInteger(input.warmup_sets, 0, 20)) return false;
  if (!nullableInteger(input.target_seconds, 1, 3_600)) return false;
  if (!nullableInteger(input.superset_group, 1, 100)) return false;
  if (input.mode != null && input.mode !== "reps" && input.mode !== "timed") return false;
  if (typeof input.exercise !== "string" || !input.exercise.trim()) return false;
  if (input.mode === "timed" && (input.rep_low != null || input.rep_high != null)) return false;
  if (input.mode === "reps" && input.target_seconds != null) return false;
  return true;
}

function strictPlanDay(value: unknown): JsonObject | null {
  const input = asRecord(value);
  if (!input || !ownKeysAllowed(input, ["day_number", "name", "focus", "items"])) return null;
  if (!hasOwnProperties(input, ["day_number", "name", "items"])) return null;
  if (typeof input.day_number !== "number" || !Number.isInteger(input.day_number)) return null;
  if (input.day_number < 1 || input.day_number > 14) return null;
  if (typeof input.name !== "string" || !input.name.trim()) return null;
  if (!nullableString(input.focus) || !Array.isArray(input.items) || !input.items.every(strictPlanItem)) return null;
  return normalizeJsonObject(input);
}

// A model filling ONE schema node for a three-way union writes the other two shapes' slots
// as null, [] or {}. Empty says nothing, so an empty slot is dropped before the shape is
// judged; a FILLED foreign slot is two revisions at once and stays refused.
function withoutEmptySlots(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => {
      if (value == null || value === "") return false;
      if (Array.isArray(value)) return value.length > 0;
      return typeof value === "object" ? Object.values(value).some((inner) => inner != null) : true;
    })
  );
}

const REVISION_KEYS = {
  plan_update: ["type", "summary", "changes", "replaces"],
  plan_restructure: ["type", "summary", "days"],
  nutrition_target: ["type", "summary", "nutrition", "notes"],
} as const;

/** Where a rule was broken. The value is handed over whole; only its shape is ever recorded. */
export interface RefusalSite {
  path: string;
  got?: unknown;
  want?: string;
}

export interface RevisionReading {
  revision: CaseConferenceRevision | null;
  /** Why an attempted revision was refused, as a code; null when there is none or it stands. */
  issue: string | null;
  at?: RefusalSite;
}

export interface RevisionReadOptions {
  /**
   * How much assistance the plan carries for this lift today (30 for a -30 slot), or null
   * when it is not an assisted lift. A negative load means assistance, so it is believed only
   * on a lift that already carries some; anywhere else it is a mistyped load. Left out when a
   * stored row is re-read, whose loads were judged when they were written.
   */
  assistance?: (exercise: string) => number | null;
}

/**
 * The executable half of a decision: exactly what was asked, or nothing. A revision is never
 * trimmed to its valid entries, because a plan change without one of its parts is a different
 * change from the one the team argued for.
 */
export function readConferenceRevision(value: unknown, opts: RevisionReadOptions = {}): RevisionReading {
  const refuse = (issue: string, path = "", got?: unknown, want?: string): RevisionReading => ({
    revision: null,
    issue,
    at: { path: path ? `revision.${path}` : "revision", got, want },
  });
  const mistypedAssistance = (row: JsonObject): boolean => {
    const weight = row.target_weight;
    if (!opts.assistance || typeof weight !== "number" || weight === 0) return false;
    const assist = opts.assistance(String(row.exercise ?? ""));
    if (assist == null) return weight < 0;
    if (weight < 0) return false;
    // "25" on a -30 slot is 25 lb of help written without its sign: every live reply to an
    // earned assistance step came back that way. Believed only one plausible step from the
    // help the slot carries now and inside the logger's own band (sessions.ts
    // assistSignContext): a "5" there could be added load or a slip, so it is refused.
    if (weight > assist * ASSIST_SIGN_BAND || Math.abs(weight - assist) > Math.max(ASSIST_STEP_LB, assist * 0.1))
      return true;
    row.target_weight = -weight;
    return false;
  };
  if (value == null) return { revision: null, issue: null };
  const raw = asRecord(value);
  if (!raw) return refuse("revision_shape", "", value);
  const input = withoutEmptySlots(raw);
  if (!Object.keys(input).some((key) => key !== "type" && key !== "summary" && key !== "notes"))
    return input.type == null || input.type === "none"
      ? { revision: null, issue: null }
      : refuse("revision_empty", "", raw);
  const type = input.type;
  if (type !== "plan_update" && type !== "plan_restructure" && type !== "nutrition_target")
    return refuse("revision_type", "type", type, "plan_update|plan_restructure|nutrition_target");
  // `notes` beside a plan change is prose about it; the change itself is unaltered.
  if (type !== "nutrition_target") delete input.notes;
  if (!ownKeysAllowed(input, REVISION_KEYS[type])) return refuse("revision_mixed_shapes", "", input);
  if (input.summary != null && typeof input.summary !== "string")
    return refuse("revision_shape", "summary", input.summary, "string|null");
  if (type === "plan_update") {
    if (!Array.isArray(input.changes)) return refuse("revision_empty", "changes", input.changes);
    if (input.changes.length > 24) return refuse("revision_too_long", "changes", input.changes, "at most 24");
    const changes: JsonObject[] = [];
    for (const [index, item] of input.changes.entries()) {
      const row = asRecord(item);
      const slim = row ? withoutEmptySlots(row) : null;
      // "strength" is the only kind a plan change can have, so naming it changes nothing.
      if (slim?.kind === "strength") delete slim.kind;
      const change = strictPlanChange(slim);
      if (!change) {
        const { issue, field } = planChangeIssue(slim);
        return refuse(issue, `changes.${index}${field ? `.${field}` : ""}`, field ? slim?.[field] : (slim ?? item));
      }
      if (mistypedAssistance(change))
        return refuse("change_assisted_weight", `changes.${index}.target_weight`, change.target_weight);
      changes.push(change);
    }
    const normalized = normalizedRevision({ ...input, changes });
    return normalized?.type === "plan_update" && normalized.changes.length === changes.length
      ? { revision: { ...normalized, changes }, issue: null }
      : refuse("change_shape", "changes", input.changes);
  }
  if (type === "plan_restructure") {
    if (!Array.isArray(input.days)) return refuse("revision_empty", "days", input.days);
    if (input.days.length > 14) return refuse("revision_too_long", "days", input.days, "at most 14");
    const days: JsonObject[] = [];
    for (const [index, item] of input.days.entries()) {
      const day = strictPlanDay(item);
      if (!day) {
        const items = asRecord(item)?.items;
        const bad = Array.isArray(items) ? items.findIndex((entry) => !strictPlanItem(entry)) : -1;
        return refuse(
          "restructure_day",
          `days.${index}${bad >= 0 ? `.items.${bad}` : ""}`,
          bad >= 0 ? (items as unknown[])[bad] : item
        );
      }
      const wrong = (day.items as JsonObject[]).findIndex(mistypedAssistance);
      if (wrong >= 0)
        return refuse(
          "change_assisted_weight",
          `days.${index}.items.${wrong}.target_weight`,
          (day.items as JsonObject[])[wrong].target_weight
        );
      days.push(day);
    }
    const normalized = normalizedRevision(input);
    return normalized?.type === "plan_restructure"
      ? { revision: { ...normalized, days }, issue: null }
      : refuse("restructure_day", "days", input.days);
  }
  const nutrition = asRecord(input.nutrition);
  if (!nutrition) return refuse("revision_empty", "nutrition", input.nutrition);
  if (!ownKeysAllowed(nutrition, ["target_kcal", "protein_g", "carbs_g", "fat_g", "delta_kcal"]))
    return refuse("nutrition_fields", "nutrition", nutrition);
  for (const key of ["target_kcal", "protein_g"])
    if (typeof nutrition[key] !== "number" || !Number.isFinite(nutrition[key]))
      return refuse("nutrition_numbers", `nutrition.${key}`, nutrition[key], "number");
  for (const key of ["carbs_g", "fat_g", "delta_kcal"])
    if (nutrition[key] != null && (typeof nutrition[key] !== "number" || !Number.isFinite(nutrition[key])))
      return refuse("nutrition_numbers", `nutrition.${key}`, nutrition[key], "number|null");
  if (input.notes != null && typeof input.notes !== "string")
    return refuse("revision_shape", "notes", input.notes, "string|null");
  const normalized = normalizedRevision(input);
  return normalized
    ? { revision: normalized, issue: null }
    : refuse("nutrition_numbers", "nutrition", nutrition, "target_kcal 1200 to 10000, protein_g 0 to 500");
}

/** Which rule a refused change broke, and the field it broke it in. */
function planChangeIssue(change: Record<string, unknown> | null): { issue: string; field: string | null } {
  if (!change) return { issue: "change_shape", field: null };
  if (!ownKeysAllowed(change, PLAN_CHANGE_KEYS)) return { issue: "change_fields", field: null };
  if (change.exercise == null && change.swap == null) return { issue: "change_no_lift", field: "exercise" };
  if (change.mode === "timed" && (change.rep_low != null || change.rep_high != null))
    return { issue: "change_timed_with_reps", field: "mode" };
  if (change.mode === "reps" && change.target_seconds != null)
    return { issue: "change_timed_with_reps", field: "mode" };
  const integer = (key: string, min: number, max: number) => nullableInteger(change[key], min, max);
  const checks: Array<[string, boolean]> = [
    ["day_number", change.day_number != null && integer("day_number", 1, 14)],
    ["exercise", change.exercise == null || (typeof change.exercise === "string" && !!change.exercise.trim())],
    ["remove", change.remove == null || typeof change.remove === "boolean"],
    ["target_weight", nullableBoundedFinite(change.target_weight, MIN_LOAD, 5_000)],
    ["target_seconds", integer("target_seconds", 1, 3_600)],
    ["sets", integer("sets", 0, 20)],
    ["rep_low", integer("rep_low", 1, 100)],
    ["rep_high", integer("rep_high", 1, 100)],
    ["reason", nullableString(change.reason)],
    ["note", nullableString(change.note)],
    ["mode", change.mode == null || change.mode === "reps" || change.mode === "timed"],
  ];
  const broken = checks.find(([, ok]) => !ok)?.[0];
  if (broken) return { issue: "change_values", field: broken };
  if (Number(change.rep_low) > Number(change.rep_high)) return { issue: "change_values", field: "rep_low" };
  return { issue: "change_values", field: change.swap != null ? "swap" : null };
}

const REPAIR_HINTS: Readonly<Record<string, string>> = {
  revision_shape: "revision must be null or one object with a type.",
  revision_type:
    "revision.type must be plan_update, plan_restructure or nutrition_target; use revision: null for advice.",
  revision_empty: "revision named a type but carried no change. Fill it, or set revision to null.",
  revision_too_long: "revision carried too many entries: at most 24 changes or 14 days.",
  revision_mixed_shapes:
    "revision mixed shapes. A plan_update carries only changes, a plan_restructure only days, a nutrition_target only nutrition and notes.",
  change_shape: "every entry in revision.changes must be an object with day_number and exercise (or swap).",
  change_fields: `a plan change may carry only: ${PLAN_CHANGE_KEYS.join(", ")}.`,
  change_assisted_weight:
    "a negative target_weight means assistance, and is only for a lift whose CURRENT PLAN SLOT is already negative; that lift's load stays negative (-25 = 25 lb of help). Every other load is positive.",
  change_no_lift: "every plan change must name its exercise, or a swap with from and to.",
  change_timed_with_reps: "a timed change carries target_seconds and no reps; a reps change carries no target_seconds.",
  change_values:
    "a plan change held a value outside its range: day_number 1 to 14, sets 0 to 20, reps 1 to 100 with rep_low at most rep_high.",
  restructure_day: `every day needs day_number, name and items (focus optional, nothing else); items are lifts only, with: ${PLAN_ITEM_KEYS.join(", ")}. Leave runs out.`,
  nutrition_fields: "nutrition may carry only target_kcal, protein_g, carbs_g, fat_g and delta_kcal.",
  nutrition_numbers: "nutrition needs target_kcal of at least 1200 and protein_g, both as numbers.",
  decision_shape: "the reply must be one CaseConferenceDecision object.",
  decision_words: "summary, rationale and user_explanation are all required and must say something.",
};

/** The words a repair adds for the rule a conductor reply broke. */
export function conferenceRepairHint(reason: string): string | null {
  return REPAIR_HINTS[reason] ?? null;
}

export function normalizeCaseConferenceDecision(value: unknown): CaseConferenceDecision | null {
  const input = asRecord(value);
  if (!input) return null;
  const kind = enumValue(input.kind, BRAIN_DECISION_KINDS);
  const domain = enumValue(input.domain, BRAIN_DOMAINS);
  const riskClass = enumValue(input.risk_class, BRAIN_RISK_CLASSES);
  const autonomyTier = enumValue(input.autonomy_tier, AUTONOMY_TIERS);
  const summary = cleanText(input.summary, 300);
  const rationale = cleanText(input.rationale, 1_500);
  const reviewWindow = cleanText(input.review_window, 200);
  const userExplanation = cleanText(input.user_explanation, 700);
  if (
    !kind ||
    !domain ||
    !riskClass ||
    !autonomyTier ||
    !summary ||
    !rationale ||
    !reviewWindow ||
    !userExplanation ||
    typeof input.reversible !== "boolean"
  )
    return null;
  const conflicts: Array<{ key: string; evidence_key: string | null; resolution: string }> = [];
  for (const item of Array.isArray(input.resolved_conflicts) ? input.resolved_conflicts.slice(0, 12) : []) {
    const row = asRecord(item);
    const key = cleanIdentifier(row?.key, 100);
    const resolution = cleanText(row?.resolution, 500);
    // Normalized through the SAME function as the keys it will be compared
    // against: normalizeSpecialistOpinion runs evidence_keys through
    // cleanText(item, 160), which truncates at a word boundary and appends an
    // ellipsis, while cleanIdentifier hard-slices. A key longer than 160 chars
    // would then never compare equal to its own citation, leaving the conflict
    // unclosable through no fault of the conductor.
    const evidenceKey = cleanText(row?.evidence_key, 160);
    if (key && resolution) conflicts.push({ key, evidence_key: evidenceKey, resolution });
  }
  const expectations: ProposedExpectation[] = [];
  for (const item of Array.isArray(input.expectations) ? input.expectations.slice(0, 10) : []) {
    const normalized = normalizeProposedExpectation(item);
    if (normalized) expectations.push(normalized);
  }
  return {
    kind,
    domain,
    summary,
    rationale,
    risk_class: riskClass,
    reversible: input.reversible,
    autonomy_tier: autonomyTier,
    parallel_actions: normalizeStringList(input.parallel_actions, { maxItems: 10, maxLength: 400 }),
    resolved_conflicts: conflicts,
    deferred: normalizeStringList(input.deferred, { maxItems: 10, maxLength: 400 }),
    expectations,
    review_window: reviewWindow,
    user_explanation: userExplanation,
    revision: input.revision == null ? null : normalizedRevision(input.revision),
  };
}

export interface ConductorReading {
  /** What stands of the reply; null only when it has no voice of its own to keep. */
  decision: CaseConferenceDecision | null;
  /** Expectations as written. The conference settles each against the record. */
  raw_expectations: unknown[];
  /** The parts left out, as codes, for the decision's own record. */
  dropped: string[];
  /** The rule worth ONE repair (no voice, or a change that could not be read), or null. */
  issue: string | null;
  /** Where that rule was broken. */
  at?: RefusalSite;
}

/**
 * Read a conductor's reply PART BY PART.
 *
 * The whole envelope used to be all or nothing: one prediction with a mistyped evaluator, an
 * eleventh expectation, or an empty `days` beside a plan change voided the decision, the
 * summary and every reconciliation with it, and the athlete got the deterministic fallback
 * after five specialists had answered. Now each part stands or falls on its own:
 *   - the voice (summary, rationale, user_explanation) is what makes a reply usable at all;
 *   - bookkeeping the server owns or re-derives anyway falls back to its cautious value;
 *   - one unreadable row in a list costs that row;
 *   - an unreadable `revision` costs the change and nothing else. It is never part-applied,
 *     and the caller must say that nothing was changed.
 */
export function readConductorDecision(value: unknown, opts: RevisionReadOptions = {}): ConductorReading {
  const input = asRecord(value);
  if (!input)
    return { decision: null, raw_expectations: [], dropped: [], issue: "decision_shape", at: { path: "", got: value } };
  const dropped: string[] = [];
  const summary = cleanText(input.summary, 300);
  const rationale = cleanText(input.rationale, 1_500);
  // Kept to whole sentences: these are the words the athlete reads.
  const spoken = clipText(input.user_explanation, 700, { wordBoundary: true, sentenceBoundary: true });
  const explanation = cleanText(spoken, 701);
  // A reply that names some other kind of decision is not a reading of this conference.
  const foreign = input.kind != null && input.kind !== "case_conference";
  if (foreign || !rationale || !(summary || explanation))
    return {
      decision: null,
      raw_expectations: [],
      dropped,
      issue: foreign ? "decision_shape" : "decision_words",
      at: foreign
        ? { path: "kind", got: input.kind, want: "case_conference" }
        : rationale
          ? { path: "user_explanation", got: input.user_explanation, want: "a non-empty string" }
          : { path: "rationale", got: input.rationale, want: "a non-empty string" },
    };
  const list = (key: string): unknown[] => (Array.isArray(input[key]) ? (input[key] as unknown[]) : []);
  const fallback = <T extends string>(key: string, allowed: readonly T[], cautious: T): T => {
    const read = enumValue(input[key], allowed);
    if (!read) dropped.push(key);
    return read ?? cautious;
  };
  const { revision, issue, at } = readConferenceRevision(input.revision, opts);
  if (issue) dropped.push(`revision:${issue}`);
  const decision = normalizeCaseConferenceDecision({
    ...input,
    kind: "case_conference",
    domain: fallback("domain", BRAIN_DOMAINS, "cross_domain"),
    summary: summary ?? explanation,
    rationale,
    risk_class: fallback("risk_class", BRAIN_RISK_CLASSES, "moderate"),
    reversible: input.reversible === true,
    autonomy_tier: fallback("autonomy_tier", AUTONOMY_TIERS, "ask"),
    review_window: cleanText(input.review_window, 200) ?? "Review at the next material signal or within two weeks.",
    user_explanation: explanation ?? summary,
    expectations: [],
    revision: null,
  });
  if (!decision) return { decision: null, raw_expectations: [], dropped, issue: "decision_shape" };
  const lostConflicts = Math.min(12, list("resolved_conflicts").length) - decision.resolved_conflicts.length;
  if (lostConflicts > 0) dropped.push(`resolved_conflicts:${lostConflicts}`);
  return {
    decision: { ...decision, revision },
    raw_expectations: list("expectations").slice(0, 10),
    dropped,
    issue,
    at,
  };
}

/** A decision with every part intact. The gate for a STORED conference counting as concluded,
 * and the reading a conductor's reply had to pass whole before readConductorDecision. */
export function normalizeStrictCaseConferenceDecision(value: unknown): CaseConferenceDecision | null {
  const input = asRecord(value);
  if (!input || input.kind !== "case_conference") return null;
  if (
    !hasOwnProperties(input, [
      "kind",
      "domain",
      "summary",
      "rationale",
      "risk_class",
      "reversible",
      "autonomy_tier",
      "parallel_actions",
      "resolved_conflicts",
      "deferred",
      "expectations",
      "review_window",
      "user_explanation",
      "revision",
    ]) ||
    !Array.isArray(input.parallel_actions) ||
    !Array.isArray(input.resolved_conflicts) ||
    !Array.isArray(input.deferred) ||
    !Array.isArray(input.expectations)
  )
    return null;
  const { revision, issue } = readConferenceRevision(input.revision);
  if (issue) return null;
  const normalized = normalizeCaseConferenceDecision(value);
  if (!normalized || normalized.kind !== "case_conference") return null;
  if (normalized.resolved_conflicts.length !== input.resolved_conflicts.length) return null;
  if (normalized.expectations.length !== input.expectations.length) return null;
  return { ...normalized, revision };
}
