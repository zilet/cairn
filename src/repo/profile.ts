import { type LiftPlacement, normalizeLiftPlacement, placementOf } from "./lift-placement.js";
import { noteAboutMeWritten } from "./about-me-voice.js";
import { db } from "../db.js";
import { activityLoadFamily } from "./endurance-sports.js";
import { emitBrainEvent } from "../brainEvents.js";
import { estimateExpenditure, measuredRmrWeightAdjustment, type ExpenditureEstimate } from "./expenditure.js";
import { lsqSlopePerDay } from "./health.js";
import { invalidateDayRead } from "./intelligence.js";
import { getLatestNutritionTarget } from "./nutrition.js";
import { latestMeasuredRmr, measuredRmrAssessment } from "./metabolism.js";
import { LB_PER_KG, addDaysISO, daysBetweenISO, localDateISO, sameUntil } from "./shared.js";
import { bumpTrainingDataVersion } from "./training-cache.js";
import { BODYFAT_TOLERANCE_PCT, GOAL_DIRECTED_PHASE_KINDS, WEIGHT_TOLERANCE_LB } from "./goal-consistency.js";
import { canonicalBodyweightSeries, recentIdenticalWeighIn, resolvedCurrentBodyweight } from "./bodyweight.js";
import { classifyRecompositionStage } from "./recomposition-stage.js";
import { bodyFatEstimate, type BodyFatSourceKind, profileSex } from "./body-fat-estimate.js";
import { goalChosen, learnFoodCare, markAgeStated } from "./food-care-learn.js";
import {
  ageNow,
  deficitGuard,
  deficitOff,
  FOOD_CARE_EVIDENCE,
  foodCareFacts,
  type FoodCare,
  heldKcal,
  heldProtein,
  resolveFoodCare,
} from "./food-care.js";
import { cutHold } from "./food-care-ask.js";
import { mergeTrainingIntent } from "./training-intent.js";
import { proteinHeadingLine, proteinToday } from "./protein-target.js";
import { normalizeLocationText } from "./location-context.js";
import { parseMovementConsiderations, serializeMovementConsiderations } from "./movement-considerations.js";
import { copyDeep, copyFlat, requestMemo } from "./request-memo.js";
import { keepCompletedRace } from "./race-results.js";
import { mondayOf } from "../lib/dates.js";
import { MARATHON_FROM_KM } from "./run-ramp.js";

const WEEK_MS = 7 * 864e5;

function nextUtcMidnight(instant: number): number {
  return (Math.floor(instant / 864e5) + 1) * 864e5;
}

// ---------- profile ----------
export function getProfile(): any {
  // Read thousands of times by one Today open; one row read per request (request-memo.ts).
  return requestMemo("profile", () => db.prepare(`SELECT * FROM profile WHERE id = 1`).get() || null, copyFlat);
}

// The athlete's primary training discipline, normalized (default 'strength').
// Deterministic, null-safe — the keystone of the endurance-aware reads/stats.
export function getPrimaryDiscipline(): "strength" | "endurance" | "hybrid" {
  const p = getProfile();
  return normalizeDiscipline(p?.primary_discipline, p?.primary_discipline);
}

function clampProfileNumber(v: any, min: number, max: number): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.min(max, Math.max(min, n)) * 10) / 10;
}

function cleanISODate(v: any): string | null {
  if (v == null || v === "") return null;
  const s = String(v).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

// Coerce a PREVENT capture flag (smoking / bp_treated / statin) at the trust
// boundary. Accepts a boolean or 0/1 (as number or string); null/'' clears it
// back to "not captured"; anything else is treated as unset. Callers apply the
// same undefined-leaves-intact contract as about_me before calling this.
function coerceFlag(v: any): number | null {
  if (v == null || v === "") return null;
  if (v === true || v === 1 || v === "1" || v === "true") return 1;
  if (v === false || v === 0 || v === "0" || v === "false") return 0;
  return null;
}

function followsGoal(phaseValue: unknown, oldGoal: unknown, tolerance: number): boolean {
  const a = phaseValue == null ? null : Number(phaseValue);
  const b = oldGoal == null ? null : Number(oldGoal);
  if (a == null || b == null) return a == null && b == null;
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < tolerance;
}

function carryFollowingPhaseTargets(cur: any, merged: any, goalChanges: string[]): void {
  const phases = db
    .prepare(`SELECT id, kind, target_weight_lb, target_bodyfat_pct FROM journey_phases WHERE status = 'active'`)
    .all() as any[];
  const update = db.prepare(
    `UPDATE journey_phases SET target_weight_lb = ?, target_bodyfat_pct = ?, updated_at = datetime('now') WHERE id = ?`
  );
  for (const phase of phases) {
    if (!GOAL_DIRECTED_PHASE_KINDS.has(String(phase.kind || ""))) continue;
    const moveWeight =
      goalChanges.includes("goal_weight_lb") &&
      followsGoal(phase.target_weight_lb, cur.goal_weight_lb, WEIGHT_TOLERANCE_LB);
    const moveBodyfat =
      goalChanges.includes("goal_bodyfat_pct") &&
      followsGoal(phase.target_bodyfat_pct, cur.goal_bodyfat_pct, BODYFAT_TOLERANCE_PCT);
    if (!moveWeight && !moveBodyfat) continue;
    update.run(
      moveWeight ? (merged.goal_weight_lb ?? null) : phase.target_weight_lb,
      moveBodyfat ? (merged.goal_bodyfat_pct ?? null) : phase.target_bodyfat_pct,
      phase.id
    );
  }
}

export function setProfile(p: any, opts: { about_me_by?: "person" | "agent" } = {}) {
  const cur = getProfile() || {};
  // Height in inches (v59) — mirrors the app's lb/in convention. Same nullable
  // contract as the other optional fields: '' / null clears, undefined leaves
  // intact, a value is clamped to a plausible human range. NaN → null.
  const heightIn: number | null =
    p.height_in !== undefined
      ? p.height_in == null || p.height_in === ""
        ? null
        : Math.round(Math.min(108, Math.max(24, Number(p.height_in))) * 10) / 10 || null
      : (cur.height_in ?? null);
  const merged = {
    // The athlete's name (optional). Same contract as the free-text fields: an
    // explicit '' clears it, undefined leaves the existing value intact, capped.
    name:
      p.name !== undefined ? (p.name == null ? null : String(p.name).trim().slice(0, 120) || null) : (cur.name ?? null),
    // Durable home base (v81). Empty/null clears, undefined leaves intact.
    // Temporary travel is a dated context_event and never overwrites this field.
    home_location: p.home_location !== undefined ? normalizeLocationText(p.home_location) : (cur.home_location ?? null),
    // A genuinely blank profile must remain unknown until the athlete supplies
    // sex; silently defaulting to male can select the wrong health ranges.
    sex: p.sex !== undefined ? p.sex : (cur.sex ?? null),
    age: p.age ?? cur.age ?? null,
    // When only inches were ever provided, derive cm so the existing TDEE /
    // doctor-report paths (which read height_cm) light up too. An explicit cm
    // always wins.
    height_cm: p.height_cm ?? cur.height_cm ?? (heightIn != null ? Math.round(heightIn * 2.54 * 10) / 10 : null),
    height_in: heightIn,
    weight_lb: p.weight_lb ?? cur.weight_lb ?? null,
    start_weight_lb:
      p.start_weight_lb !== undefined ? clampProfileNumber(p.start_weight_lb, 50, 700) : (cur.start_weight_lb ?? null),
    start_date: p.start_date !== undefined ? cleanISODate(p.start_date) : (cur.start_date ?? null),
    goal_weight_lb: p.goal_weight_lb ?? cur.goal_weight_lb ?? null,
    goal_bodyfat_pct:
      p.goal_bodyfat_pct !== undefined ? clampProfileNumber(p.goal_bodyfat_pct, 3, 70) : (cur.goal_bodyfat_pct ?? null),
    goal_date: p.goal_date ?? cur.goal_date ?? null,
    // The journey's shape (v41). Same nullable contract as the free-text fields:
    // explicit null/'' clears it (→ derived), undefined leaves intact, a valid
    // value sets it, an unrecognized value keeps the current one.
    goal_mode: p.goal_mode !== undefined ? normalizeGoalMode(p.goal_mode, cur.goal_mode) : (cur.goal_mode ?? null),
    activity_factor: p.activity_factor ?? cur.activity_factor ?? 1.5,
    notes: p.notes ?? cur.notes ?? null,
    // Rich free-text understanding (Phase 2A). Trimmed/capped; explicit empty
    // string clears it, undefined leaves the existing value intact.
    about_me:
      p.about_me !== undefined
        ? p.about_me == null
          ? null
          : String(p.about_me).slice(0, 8000)
        : (cur.about_me ?? null),
    // Allergies (HARD safety exclusion for meals) + dietary restrictions. Same
    // contract as about_me: '' clears, undefined leaves intact, capped at 1000.
    allergies:
      p.allergies !== undefined
        ? p.allergies == null
          ? null
          : String(p.allergies).slice(0, 1000)
        : (cur.allergies ?? null),
    dietary_restrictions:
      p.dietary_restrictions !== undefined
        ? p.dietary_restrictions == null
          ? null
          : String(p.dietary_restrictions).slice(0, 1000)
        : (cur.dietary_restrictions ?? null),
    // Primary training discipline (v35) — drives coach framing, the day-read, and
    // weekly stats. Only 'strength' | 'endurance' | 'hybrid' are accepted; anything
    // else falls back to the existing value (default 'strength'). endurance_sport is
    // optional free text ('' clears, undefined leaves intact, capped at 60).
    primary_discipline: normalizeDiscipline(p.primary_discipline, cur.primary_discipline),
    endurance_sport:
      p.endurance_sport !== undefined
        ? p.endurance_sport == null
          ? null
          : String(p.endurance_sport).trim().slice(0, 60) || null
        : (cur.endurance_sport ?? null),
    // The endurance OBJECTIVE (v37). undefined leaves intact, null clears, else it's
    // normalized (race | standing) and re-serialized; an unusable non-null shape
    // preserves the current goal rather than erasing it.
    endurance_goal_json:
      p.endurance_goal !== undefined
        ? p.endurance_goal == null
          ? null
          : ((next) => (next ? stampEnduranceGoal(next, cur.endurance_goal_json) : (cur.endurance_goal_json ?? null)))(
              serializeEnduranceGoal(p.endurance_goal)
            )
        : (cur.endurance_goal_json ?? null),
    // Stated run days (v101). undefined leaves intact, null clears, else it's
    // normalized (dow 0–6 + kind) and re-serialized; an unusable non-null shape
    // preserves the current schedule rather than erasing it.
    endurance_schedule_json:
      p.endurance_schedule !== undefined
        ? p.endurance_schedule == null
          ? null
          : (serializeEnduranceSchedule(p.endurance_schedule, "athlete", cur.endurance_schedule_json) ??
            cur.endurance_schedule_json ??
            null)
        : (cur.endurance_schedule_json ?? null),
    // Stated LIFTING weekdays (v102). Identical contract to its run-day sibling above:
    // undefined leaves intact, null clears, else it's normalized (dow 0-6) and
    // re-serialized; an unusable non-null shape preserves the current schedule.
    strength_schedule_json:
      p.strength_schedule !== undefined
        ? p.strength_schedule == null
          ? null
          : (serializeStrengthSchedule(p.strength_schedule, "athlete", cur.strength_schedule_json) ??
            cur.strength_schedule_json ??
            null)
        : (cur.strength_schedule_json ?? null),
    // Stated movement considerations (v107). Same contract: undefined leaves intact,
    // null or an empty list clears, an unreadable shape preserves what is stored.
    movement_considerations_json: (() => {
      if (p.movement_considerations === undefined) return cur.movement_considerations_json ?? null;
      const next = serializeMovementConsiderations(p.movement_considerations, {
        previous: parseMovementConsiderations(cur.movement_considerations_json),
      });
      return next === undefined ? (cur.movement_considerations_json ?? null) : next;
    })(),
    // Ordered durable athlete intent (v80). An explicit null clears back to the
    // backward-compatible derived view; malformed non-null input is
    // non-destructive so a bad client cannot erase an explicit hierarchy.
    training_intent_json:
      statedLiftingDays(p.strength_schedule)
        ? // Naming lifting weekdays is saying "I lift": the stated "I don't" is over.
          mergeTrainingIntent(
            { strength_role: null },
            p.training_intent !== undefined
              ? mergeTrainingIntent(p.training_intent, cur.training_intent_json)
              : cur.training_intent_json
          )
        : p.training_intent !== undefined
          ? mergeTrainingIntent(p.training_intent, cur.training_intent_json)
          : (cur.training_intent_json ?? null),
    // AHA PREVENT capture flags (v57). Same nullable contract as the other
    // optional fields: undefined leaves intact, null/'' clears back to "not
    // captured", a boolean/0/1 sets it. Removes risk.ts's provisional assumption
    // for whichever of the three is on file.
    smoking: p.smoking !== undefined ? coerceFlag(p.smoking) : (cur.smoking ?? null),
    bp_treated: p.bp_treated !== undefined ? coerceFlag(p.bp_treated) : (cur.bp_treated ?? null),
    statin: p.statin !== undefined ? coerceFlag(p.statin) : (cur.statin ?? null),
  };
  // A race the goal is moving AWAY from is kept, not forgotten (race-results.ts): the
  // athlete sets the next race the morning after this one, and the recovery window and
  // the race day's harm/capacity exclusions must outlive the goal slot.
  if ((merged.endurance_goal_json ?? null) !== (cur.endurance_goal_json ?? null)) {
    const outgoing = normalizeEnduranceGoal(cur.endurance_goal_json);
    if (outgoing?.mode === "race" && outgoing.date) keepCompletedRace(outgoing, localDateISO());
  }
  db.prepare(
    `INSERT INTO profile (id, name, home_location, sex, age, height_cm, height_in, weight_lb, start_weight_lb, start_date, goal_weight_lb, goal_bodyfat_pct, goal_date, goal_mode, activity_factor, notes, about_me, allergies, dietary_restrictions, primary_discipline, endurance_sport, endurance_goal_json, endurance_schedule_json, strength_schedule_json, movement_considerations_json, training_intent_json, smoking, bp_treated, statin, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET
       name=excluded.name,
       home_location=excluded.home_location,
       sex=excluded.sex, age=excluded.age, height_cm=excluded.height_cm, height_in=excluded.height_in, weight_lb=excluded.weight_lb,
       start_weight_lb=excluded.start_weight_lb, start_date=excluded.start_date,
       goal_weight_lb=excluded.goal_weight_lb, goal_bodyfat_pct=excluded.goal_bodyfat_pct, goal_date=excluded.goal_date, goal_mode=excluded.goal_mode,
       activity_factor=excluded.activity_factor, notes=excluded.notes, about_me=excluded.about_me,
       allergies=excluded.allergies, dietary_restrictions=excluded.dietary_restrictions,
       primary_discipline=excluded.primary_discipline, endurance_sport=excluded.endurance_sport,
       endurance_goal_json=excluded.endurance_goal_json, endurance_schedule_json=excluded.endurance_schedule_json,
       strength_schedule_json=excluded.strength_schedule_json, movement_considerations_json=excluded.movement_considerations_json,
       training_intent_json=excluded.training_intent_json,
       smoking=excluded.smoking, bp_treated=excluded.bp_treated, statin=excluded.statin, updated_at=datetime('now')`
  ).run(
    merged.name,
    merged.home_location,
    merged.sex,
    merged.age,
    merged.height_cm,
    merged.height_in,
    merged.weight_lb,
    merged.start_weight_lb,
    merged.start_date,
    merged.goal_weight_lb,
    merged.goal_bodyfat_pct,
    merged.goal_date,
    merged.goal_mode,
    merged.activity_factor,
    merged.notes,
    merged.about_me,
    merged.allergies,
    merged.dietary_restrictions,
    merged.primary_discipline,
    merged.endurance_sport,
    merged.endurance_goal_json,
    merged.endurance_schedule_json,
    merged.strength_schedule_json,
    merged.movement_considerations_json,
    merged.training_intent_json,
    merged.smoking,
    merged.bp_treated,
    merged.statin
  );
  if (p.about_me !== undefined) noteAboutMeWritten(merged.about_me, cur.about_me ?? null, opts.about_me_by ?? "person");
  // Profile is UPDATEd in place (single row), so the SQL backstop's count/max can't
  // see a sex/age/goal/weight change — bump so program/weekly/expenditure reads refresh.
  bumpTrainingDataVersion();
  // Change-detected brain signals. weight_lb is excluded (logWeight emits its own
  // weight_logged); name/notes/about_me are soft context, not a review trigger.
  const changed = (fields: string[]) =>
    fields.filter((field) => JSON.stringify((merged as any)[field] ?? null) !== JSON.stringify(cur[field] ?? null));
  const goalChanges = changed([
    "goal_weight_lb",
    "goal_bodyfat_pct",
    "goal_date",
    "goal_mode",
    "endurance_goal_json",
    "endurance_schedule_json",
    "strength_schedule_json",
    "training_intent_json",
    "start_weight_lb",
    "start_date",
  ]);
  if (merged.age != null && Number(merged.age) < 18 && Number(merged.age) !== Number(cur.age)) markAgeStated(merged.age);
  if (goalChanges.some((field) => ["goal_weight_lb", "goal_date", "goal_mode"].includes(field))) goalChosen();
  // New words about themselves, never the ones already on file (food-care-learn.ts). Not marked as
  // their own: a model rewrites these fields too, so here they can only add protection.
  for (const field of ["about_me", "notes"] as const) {
    if (p[field] !== undefined && merged[field] !== (cur[field] ?? null))
      learnFoodCare(merged[field], {
        previous: cur[field],
        description: field === "about_me" && opts.about_me_by === "agent" ? "written_for_them" : "by_them",
      });
  }
  const profileChanges = changed([
    "home_location",
    "sex",
    "age",
    "height_cm",
    "height_in",
    "activity_factor",
    "allergies",
    "dietary_restrictions",
    "primary_discipline",
    "endurance_sport",
    "smoking",
    "bp_treated",
    "statin",
  ]);
  // A goal change carries only a phase that was already FOLLOWING the goal: an active
  // cut or gain whose target matched the OLD goal (within tolerance) moves with it, so
  // the arc never keeps reading "toward 180 lb" after the goal became 170. A phase that
  // already disagreed keeps its own target (goalConsistencyRead reports it in words),
  // and a maintenance, diet-break or reverse phase's holding weight is a deliberate
  // stop on the way, never rewritten from the goal.
  if (goalChanges.includes("goal_weight_lb") || goalChanges.includes("goal_bodyfat_pct")) {
    try {
      carryFollowingPhaseTargets(cur, merged, goalChanges);
    } catch {
      /* a DB without journey_phases has no phase to move */
    }
  }
  if (
    profileChanges.includes("home_location") ||
    goalChanges.includes("endurance_schedule_json") ||
    goalChanges.includes("strength_schedule_json")
  )
    invalidateDayRead();
  if (goalChanges.length)
    emitBrainEvent({
      kind: "goal_changed",
      domain: "person",
      date: localDateISO(),
      subject_key: "profile:goal",
      reason: `changed: ${goalChanges.join(", ")}`,
      material: true,
    });
  if (profileChanges.length)
    emitBrainEvent({
      kind: "profile_changed",
      domain: "person",
      date: localDateISO(),
      subject_key: "profile:identity",
      reason: `changed: ${profileChanges.join(", ")}`,
      // User-declared allergies and hard dietary identities change what a meal
      // plan may safely remain authoritative for. Home changes the default
      // planning context and therefore the decision identity as well.
      material:
        profileChanges.includes("allergies") ||
        profileChanges.includes("dietary_restrictions") ||
        profileChanges.includes("home_location"),
    });
  return getProfile();
}

// Coerce a primary_discipline value: 'strength' | 'endurance' | 'hybrid' only;
// anything else (including undefined) leaves the existing value intact, defaulting
// to 'strength' on a brand-new profile.
const DISCIPLINES = new Set(["strength", "endurance", "hybrid"]);
export function normalizeDiscipline(v: any, current?: any): "strength" | "endurance" | "hybrid" {
  if (v !== undefined && v !== null) {
    const s = String(v).trim().toLowerCase();
    if (DISCIPLINES.has(s)) return s as "strength" | "endurance" | "hybrid";
  }
  const cur = current != null ? String(current).trim().toLowerCase() : "";
  return (DISCIPLINES.has(cur) ? cur : "strength") as "strength" | "endurance" | "hybrid";
}

// ---------- goal mode (v41) ----------
// The journey's SHAPE, orthogonal to the goal weight number:
//   lose     → today's lean-safe deficit toward a lower weight
//   maintain → anchor to real expenditure; hold steady, no deficit pressure
//   gain     → a conservative lean-gain surplus (never a dirty bulk)
// The stored column is nullable: NULL means "derive it" for back-compat.
export type GoalMode = "lose" | "maintain" | "gain";
const GOAL_MODES = new Set<GoalMode>(["lose", "maintain", "gain"]);

// Coerce an incoming goal_mode at the trust boundary. An explicit null/'' CLEARS
// it (→ derived); a recognized value sets it; an unrecognized non-empty value
// leaves the current value intact (mirrors normalizeDiscipline, but nullable).
export function normalizeGoalMode(v: any, current?: any): GoalMode | null {
  if (v === null || v === "") return null; // explicit clear → derive from goal weight
  const s = String(v ?? "")
    .trim()
    .toLowerCase();
  if (GOAL_MODES.has(s as GoalMode)) return s as GoalMode;
  const cur = current != null ? String(current).trim().toLowerCase() : "";
  return GOAL_MODES.has(cur as GoalMode) ? (cur as GoalMode) : null;
}

// The EFFECTIVE goal mode used by the math/prompts/UI. An explicit profile
// goal_mode wins; otherwise derive for back-compat — 'lose' when a goal weight
// meaningfully below current is set, else 'maintain'. Never returns null.
// A 'lose' goal reads as 'maintain' while an automatic deficit is off for this person
// (food-care.ts): every loss rate, cut phase and piece of cut wording keys off this mode.
export function effectiveGoalMode(p?: any): GoalMode {
  const mode = statedGoalMode(p);
  return mode === "lose" && deficitGuard(p).off ? "maintain" : mode;
}

/** The goal as they set it, before anything about their health is read. */
export function statedGoalMode(p?: any): GoalMode {
  const prof = p ?? getProfile();
  const explicit =
    prof?.goal_mode && GOAL_MODES.has(String(prof.goal_mode).toLowerCase() as GoalMode)
      ? (String(prof.goal_mode).toLowerCase() as GoalMode)
      : null;
  if (explicit) return explicit;
  const w = Number(prof?.weight_lb);
  const gw = Number(prof?.goal_weight_lb);
  if (Number.isFinite(w) && Number.isFinite(gw) && gw > 0 && gw < w - 0.5) return "lose";
  return "maintain";
}

// Conservative lean-gain pace: ~0.25% bodyweight/week, capped at 0.5 lb/wk — slow
// enough to bias muscle over fat (never a dirty bulk). Single source of truth for
// both the goal math (computeGoalCheck) and the weekly pace verdict (getWeeklyStats).
export function leanGainRate(weightLb: number): number {
  return Math.min(0.5, +(0.0025 * (weightLb || 0)).toFixed(2));
}

// ---------- endurance goal (v37) ----------
// The endurance OBJECTIVE, orthogonal to primary_discipline. Two modes:
//   race     → a dated event the coach periodizes a ramp + taper toward
//   standing → an ongoing readiness target (no date): maintain + gently build
// Normalized/clamped at the trust boundary; an unusable shape returns null (= clear).
export type EnduranceGoal = {
  mode: "race" | "standing";
  event?: string | null; // race name (race mode)
  date?: string | null; // race date YYYY-MM-DD (race mode)
  label?: string | null; // readiness label, e.g. "10k-ready" (standing mode)
  distance_km?: number | null; // target/readiness distance
  target?: string | null; // qualitative target, e.g. "sub-1:45"
  weekly_km?: number | null; // optional volume anchor
  weekly_sessions?: number | null;
};
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
function clampPos(v: any, max: number): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : null;
}
function capStr(v: any, max: number): string | null {
  if (v == null) return null;
  const s = String(v).trim().slice(0, max);
  return s || null;
}
function realISODate(value: unknown): string | null {
  const raw = String(value ?? "");
  if (!ISO_DATE.test(raw)) return null;
  const [year, month, day] = raw.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? raw : null;
}
export function normalizeEnduranceGoal(input: any): EnduranceGoal | null {
  let g: any = input;
  if (typeof g === "string") {
    try {
      g = JSON.parse(g);
    } catch {
      return null;
    }
  }
  if (!g || typeof g !== "object") return null;
  const mode = String(g.mode || "")
    .trim()
    .toLowerCase();
  const distance_km = clampPos(g.distance_km, 500);
  const weekly_km = clampPos(g.weekly_km, 400);
  const weekly_sessions = clampPos(g.weekly_sessions, 14);
  if (mode === "race") {
    const date = realISODate(g.date);
    if (!date) return null; // a race without a date can't be periodized — reject
    return {
      mode: "race",
      event: capStr(g.event, 120),
      date,
      distance_km,
      target: capStr(g.target, 60),
      weekly_km,
      weekly_sessions,
    };
  }
  if (mode === "standing") {
    return {
      mode: "standing",
      label: capStr(g.label, 80),
      distance_km,
      target: capStr(g.target, 60),
      weekly_km,
      weekly_sessions,
    };
  }
  return null;
}
function serializeEnduranceGoal(input: any): string | null {
  if (input == null) return null;
  const g = normalizeEnduranceGoal(input);
  return g ? JSON.stringify(g) : null;
}

// A race goal remembers where the decision ledger stood when it was set or moved, so a
// change to the run days made after it (knowing about the race) can be told from one
// made before (chosen-run-volume.ts). Saving the same race again keeps the old mark.
function stampEnduranceGoal(next: string, previous: string | null | undefined): string {
  const goal = normalizeEnduranceGoal(next);
  if (goal?.mode !== "race") return next;
  const before = normalizeEnduranceGoal(previous);
  const same = before?.mode === "race" && before.date === goal.date && before.distance_km === goal.distance_km;
  const mark = same
    ? goalDecisionMark(previous)
    : Number((db.prepare(`SELECT MAX(id) AS id FROM brain_decisions`).get() as any)?.id ?? 0);
  return mark > 0 ? JSON.stringify({ ...goal, after_decision: mark }) : next;
}

/** The last ledger decision that already stood when this race was set or moved; 0 unmarked. */
export function goalDecisionMark(json: string | null | undefined): number {
  try {
    return Number(JSON.parse(String(json ?? ""))?.after_decision) || 0;
  } catch {
    return 0;
  }
}

/** A marathon build is 16 to 20 weeks by convention (`MARATHON_FROM_KM`, run-ramp.ts). */
export const MARATHON_BUILD_OPENS_WEEKS = 18;

/** The last weeks (ceil(days/7) to race day) of each phase, by distance: the longer the race, the longer each. */
function racePhaseWindows(distanceKm: number | null | undefined): { taper: number; sharpen: number; build: number } {
  const km = Number(distanceKm);
  if (km > MARATHON_FROM_KM) return { taper: 3, sharpen: 6, build: MARATHON_BUILD_OPENS_WEEKS };
  return km >= 15 ? { taper: 2, sharpen: 5, build: 14 } : { taper: 2, sharpen: 4, build: 10 };
}

/** The phase `weeksToRace` out from a race of `distanceKm`: the goal's own, and every projected week's. */
export function racePhaseForWeeks(
  weeksToRace: number,
  distanceKm: number | null | undefined
): "base" | "build" | "sharpen" | "taper" | "past" {
  const to = racePhaseWindows(distanceKm);
  if (weeksToRace < 0) return "past";
  return weeksToRace <= to.taper
    ? "taper"
    : weeksToRace <= to.sharpen
      ? "sharpen"
      : weeksToRace <= to.build
        ? "build"
        : "base";
}

/** How many weeks before the day a race's build begins: longer for a long race. */
export function raceBuildOpensWeeks(distanceKm: number | null | undefined): number {
  return racePhaseWindows(distanceKm).build;
}

/**
 * The Monday a race's build opens: the first one at most `raceBuildOpensWeeks` before race
 * day, which is where the goal's phase turns from base to build. Null with no race date.
 */
export function raceBuildOpensOn(goal: { date?: string | null; distance_km?: number | null } | null | undefined): string | null {
  const from = goal?.date ? addDaysISO(goal.date, -7 * raceBuildOpensWeeks(goal.distance_km)) : null;
  if (!from) return null;
  const monday = mondayOf(from);
  return monday === from ? from : addDaysISO(monday, 7);
}

// Deterministic read of the active endurance goal, with race timing derived for the
// coach (weeks/days out + a coarse periodization PHASE hint). Standing goals have no
// date, so no phase — the coach maintains rather than ramps. Returns null when unset.
export function getEnduranceGoal(today?: string):
  | (EnduranceGoal & {
      is_race: boolean;
      days_to_race?: number | null;
      weeks_to_race?: number | null;
      phase?: "base" | "build" | "sharpen" | "taper" | "past" | null;
    })
  | null {
  const asOf = today || localDateISO();
  return requestMemo(`endurance_goal:${asOf}`, () => enduranceGoalRead(asOf), copyDeep);
}

function enduranceGoalRead(asOf: string): ReturnType<typeof getEnduranceGoal> {
  const p = getProfile();
  const g = normalizeEnduranceGoal(p?.endurance_goal_json);
  if (!g) return null;
  if (g.mode !== "race" || !g.date) return { ...g, is_race: false };
  // Days from today TO the race. NaN (not null) on an unusable date, because the
  // next line is a Number.isFinite gate that already answers "no race timing".
  const days = daysBetweenISO(g.date, asOf) ?? Number.NaN;
  if (!Number.isFinite(days)) return { ...g, is_race: true, days_to_race: null, weeks_to_race: null, phase: null };
  const weeks = Math.ceil(days / 7);
  // Coarse phase hint from time-to-race (the coach refines against actual base).
  //
  // DISTANCE-AWARE, because time-to-race alone reads a half-marathon like a 5k. The
  // longer the race, the longer the build has to be to mean anything: 13 weeks out
  // from a half is the heart of the build, and calling it "base" left the whole
  // build phase to fall entirely inside the last 10 weeks — a window too short to
  // arrive anywhere. A long race (15 km and up) therefore gets a wider build and a
  // slightly longer sharpen; shorter races keep the original windows, where a 10-week
  // build genuinely is the whole story.
  // A marathon's are wider again (racePhaseWindows): its taper is two weeks before race week.
  //   marathon (>23.5 km): past → done; ≤3wk taper; ≤6wk sharpen; ≤18wk build; else base.
  //   long  (≥15 km): past → done; ≤2wk taper; ≤5wk sharpen; ≤14wk build; else base.
  //   short (<15 km): past → done; ≤2wk taper; ≤4wk sharpen; ≤10wk build; else base.
  const phase = days < 0 ? "past" : racePhaseForWeeks(weeks, g.distance_km);
  return { ...g, is_race: true, days_to_race: days, weeks_to_race: Math.max(0, weeks), phase };
}

// ---------- endurance schedule (v101) ----------
// The athlete's STATED run days — orthogonal to the endurance objective and to
// primary_discipline. When set, weeklyRunPlan anchors day_numbers to these dows
// and the rolling agenda never suggests a run on an unscheduled weekday.
//
// null means REJECT — the input itself was not a schedule at all (not an object,
// no `days` array present), or a non-empty `days` array named nothing this parser
// could understand — and callers leave the stored schedule untouched. A `days`
// array with at least one entry is never rejected as a whole for one bad sibling:
// an entry with an unrecognized dow/kind is DROPPED rather than voiding every
// other entry alongside it (one typo used to erase a schedule the athlete got
// right). An explicitly empty `days: []`, told apart from the "everything got
// dropped" case above, is the athlete's own clear intent and comes back as a real
// (non-null) schedule with `days: []`, which reads downstream identically to
// "unset" (every consumer already gates on `schedule?.days.length`) — that
// distinction is what lets "clear my run days" actually clear one, instead of the
// clear request itself reading as invalid input and leaving the old schedule in
// place.
export const ENDURANCE_SCHEDULE_KINDS = ["easy", "quality", "long", "any"] as const;
export type EnduranceScheduleKind = (typeof ENDURANCE_SCHEDULE_KINDS)[number];
export type EnduranceScheduleSource = "athlete" | "chat";
export type EnduranceScheduleDay = {
  dow: 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Sunday
  kind: EnduranceScheduleKind;
  /** A run they may take or leave: never counted as missed. */
  optional?: true;
};
/**
 * A recurring NON-RUN day the athlete named ("Saturday optional, MTB or other"). It lives
 * in its own field so no run-day consumer (isStatedRunDay, the run engine's slots, the
 * agenda's scheduled weekdays) can ever read it as a run. `sport` is a family key.
 */
export const CROSS_TRAINING_SPORTS = [
  "ride",
  "swim",
  "walk",
  "row",
  "paddle",
  "ski",
  "snow",
  "climb",
  "court",
  "combat",
  "other",
] as const;
export type CrossTrainingSport = (typeof CROSS_TRAINING_SPORTS)[number];
export type EnduranceScheduleCrossTraining = {
  dow: 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Sunday
  sport: CrossTrainingSport;
  optional: true;
};
/**
 * The quality session the athlete STATED ("hard threshold 5k, plus a few km around it,
 * Thursday"). When present the run engine runs THIS type on the quality day instead of
 * its phase rotation, and sizes the session as warm-up + work + cool-down — still inside
 * the week's ceiling and the athlete's demonstrated running (run-progression.ts
 * `statedQualitySession`): a week that cannot carry the stated work holds it below and
 * says so. Whether quality runs at all stays the engine's call (a recovery week, a health
 * hold, a thin base, a constrained supporting week, race week).
 *   - `work_km`: the stated work itself (the 5 of "threshold 5k"), 1–15 km. Omitted, the
 *     engine sizes the work for the type.
 *   - `warm_up_km` / `cool_down_km`: 0–5 km each. Omitted, the engine uses a default and
 *     says it did.
 */
export const STATED_QUALITY_TYPES = ["threshold", "tempo", "vo2", "hills"] as const;
export type StatedQualityType = (typeof STATED_QUALITY_TYPES)[number];
export type EnduranceScheduleQuality = {
  type: StatedQualityType;
  work_km?: number;
  warm_up_km?: number;
  cool_down_km?: number;
  note?: string;
};
export const STATED_QUALITY_WORK_KM = { min: 1, max: 15 } as const;
export const STATED_QUALITY_WARM_COOL_KM = { min: 0, max: 5 } as const;
export const STATED_EASY_RUN_KM = { min: 2, max: 30 } as const;
/**
 * A ONE-WEEK run move ("skip tomorrow's run, move the quality run to Friday"): the run
 * days of the Monday-first week starting `week_start`, as they should now be. Moves live
 * beside the standing week in the same JSON as a short list keyed by week (`week_moves`)
 * and never rewrite it; readers apply one only inside its own week
 * (getEnduranceSchedule(asOf)), so the next week is the standing one again with nothing to
 * undo — and a closed week keeps reading the days that were in force in it (the harm and
 * adherence ledgers judge it by them), because a past week's move is history: never
 * dropped by a later write, never set or cleared once its week has begun to pass... only
 * aged out past MAX_WEEK_MOVES.
 */
export type EnduranceScheduleWeekMove = {
  week_start: string;
  days: EnduranceScheduleDay[];
  note?: string;
  /**
   * The quality session the athlete stated for THAT week ("do the 5K intervals on Friday
   * instead"). Read in place of the standing `quality` inside the week only; the standing
   * session is never changed by a move. The engine runs it whole through a down week.
   */
  quality?: EnduranceScheduleQuality;
};
export type EnduranceSchedule = {
  /** A long run the athlete can choose in addition to the named weekdays. */
  optional_long_run?: true;
  days: EnduranceScheduleDay[];
  /** Stated recurring non-run days, at most one per weekday and three in all. */
  cross_training?: EnduranceScheduleCrossTraining[];
  /** The stated quality session (type + optional work / warm-up / cool-down km). */
  quality?: EnduranceScheduleQuality;
  /**
   * How long the athlete said an easy run should be, km. The run engine aims every easy
   * run at it, inside the same ramp and harm limits as its own number.
   */
  easy_km?: number;
  /**
   * The day `cross_training` was last stated. A sport can be a season (skiing, a summer
   * of rides), so a day nobody has logged or restated for a while stops shaping the
   * lifting week (cross-training-day.ts `hardCrossTrainingDays`).
   */
  cross_training_stated_on?: string;
  note?: string;
  source: EnduranceScheduleSource;
  updated_at: string;
  /** The stored one-week moves, oldest week first (raw storage; read through the readers). */
  week_moves?: EnduranceScheduleWeekMove[];
  /** Standing read only: the move stored for this week / next week, when there is one. */
  this_week?: EnduranceScheduleWeekMove;
  next_week?: EnduranceScheduleWeekMove;
  /**
   * On an EFFECTIVE read inside a moved week: `days` above are that week's moved days,
   * and this says so — the week it covers, the athlete's words, and the standing days the
   * next week returns to.
   */
  week_move?: {
    week_start: string;
    note?: string;
    standing_days: EnduranceScheduleDay[];
    /** `quality` above is the session the athlete stated for this week only. */
    quality_stated?: true;
  };
};
export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
/** How many one-week moves are kept: enough history for every closed-week read (8 weeks). */
const MAX_WEEK_MOVES = 10;
const SCHEDULE_KIND_SET = new Set<string>(ENDURANCE_SCHEDULE_KINDS);
const SCHEDULE_SOURCE_SET = new Set<string>(["athlete", "chat"]);

export function isoDow(dateISO: string): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  return new Date(`${dateISO}T00:00:00Z`).getUTCDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6;
}
export function dowToDayNumber(dow: number): number {
  return dow === 0 ? 7 : dow;
}

const MAX_CROSS_TRAINING_DAYS = 3;

// A sport word as the athlete or a model writes it, to its family key. Null for a word
// that names no non-run sport at all (a run kind, a typo).
function crossTrainingSportKey(raw: unknown): CrossTrainingSport | null {
  const word = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!word) return null;
  if ((CROSS_TRAINING_SPORTS as readonly string[]).includes(word)) return word as CrossTrainingSport;
  if (/\b(?:mtb|ride|riding|bike|biking|cycl\w*|gravel|e-?bike|mountain[\s_-]*bik\w*|spin\w*)\b/.test(word))
    return "ride";
  if (/\bswim\w*\b/.test(word)) return "swim";
  if (/\b(?:walk\w*|hik\w*|trek\w*)\b/.test(word)) return "walk";
  if (/\b(?:row\w*|erg)\b/.test(word)) return "row";
  if (/\b(?:paddl\w*|kayak\w*|canoe\w*|sup|stand[\s_-]*up)\b/.test(word)) return "paddle";
  // Skiing, climbing, court and snow sports: the load table's own families, so the
  // sport the athlete named is stored rather than folded into "other".
  const family = activityLoadFamily(word).family;
  return (CROSS_TRAINING_SPORTS as readonly string[]).includes(family) ? (family as CrossTrainingSport) : null;
}

// One stated cross-training entry, or null. `kind` is accepted beside `sport` so the
// decision's own shape ({dow: 6, kind: "ride", optional: true}) reads the same.
function crossTrainingEntry(entry: any, fromDays: boolean): EnduranceScheduleCrossTraining | null {
  if (!entry || typeof entry !== "object") return null;
  const dow = Number(entry.dow);
  if (!Number.isInteger(dow) || dow < 0 || dow > 6) return null;
  const word = entry.sport ?? entry.kind;
  // Inside days[], a run kind is a run day, never a cross-training day.
  if (
    fromDays &&
    SCHEDULE_KIND_SET.has(
      String(word ?? "")
        .trim()
        .toLowerCase()
    )
  )
    return null;
  const sport = crossTrainingSportKey(word) ?? (entry.optional === true || !fromDays ? "other" : null);
  if (!sport) return null;
  return { dow: dow as EnduranceScheduleCrossTraining["dow"], sport, optional: true };
}

// A quality-session word as the athlete or a model writes it, to its type. Null for a
// word that names no quality session (a typo, a run kind) — the stated preference is
// then dropped rather than guessed.
function statedQualityTypeKey(raw: unknown): StatedQualityType | null {
  const word = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!word) return null;
  if ((STATED_QUALITY_TYPES as readonly string[]).includes(word)) return word as StatedQualityType;
  if (/\bhill/.test(word)) return "hills";
  if (/threshold|cruise|lactate|\blt\b/.test(word)) return "threshold";
  if (/vo2|v02|interval|\b(?:400|800)(?:m|s)?\b|track|speed/.test(word)) return "vo2";
  if (/tempo|steady[\s_-]*state|marathon[\s_-]*pace/.test(word)) return "tempo";
  return null;
}

// A km field: a finite, non-negative number clamped into [min, max] to 0.1 km; anything
// else (a string that is not a number, NaN, a negative) is dropped, never guessed.
function statedKm(raw: unknown, bounds: { min: number; max: number }, positive = false): number | undefined {
  if (raw == null || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || (positive && n <= 0)) return undefined;
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, n)) * 10) / 10;
}

/**
 * The stated quality session, normalized, or null when nothing usable was said. A bare
 * type word ("threshold") is accepted; an unknown type drops the whole preference, and a
 * garbage km field drops only that field.
 */
export function normalizeStatedQuality(input: unknown): EnduranceScheduleQuality | null {
  const raw: any = typeof input === "string" ? { type: input } : input;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const type = statedQualityTypeKey(raw.type ?? raw.kind);
  if (!type) return null;
  const work_km = statedKm(raw.work_km, STATED_QUALITY_WORK_KM, true);
  const warm_up_km = statedKm(raw.warm_up_km, STATED_QUALITY_WARM_COOL_KM);
  const cool_down_km = statedKm(raw.cool_down_km, STATED_QUALITY_WARM_COOL_KM);
  const note = capStr(raw.note, 160);
  return {
    type,
    ...(work_km != null ? { work_km } : {}),
    ...(warm_up_km != null ? { warm_up_km } : {}),
    ...(cool_down_km != null ? { cool_down_km } : {}),
    ...(note ? { note } : {}),
  };
}

export function normalizeEnduranceSchedule(
  input: any,
  opts?: { source?: EnduranceScheduleSource }
): EnduranceSchedule | null {
  let raw: any = input;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== "object") return null;
  if (!Array.isArray(raw.days)) return null;
  // An explicit `days: []` is the athlete's own clear intent, told apart from a
  // non-empty array that happens to drop down to nothing below (every entry was
  // unrecognized) — the former must produce a real, empty schedule; the latter is
  // still a rejection, since nothing named was actually understood.
  const explicitlyCleared = raw.days.length === 0;
  const days: EnduranceScheduleDay[] = [];
  const seen = new Set<number>();
  // Stated cross-training days: the field itself first, then any non-run entry that
  // arrived inside days[] ({dow: 6, kind: "ride", optional: true}) — moved here, never
  // kept as a run day and never dropped.
  const cross: EnduranceScheduleCrossTraining[] = [];
  const crossSeen = new Set<number>();
  const pushCross = (entry: EnduranceScheduleCrossTraining | null): void => {
    if (!entry || crossSeen.has(entry.dow) || cross.length >= MAX_CROSS_TRAINING_DAYS) return;
    crossSeen.add(entry.dow);
    cross.push(entry);
  };
  if (Array.isArray(raw.cross_training))
    for (const entry of raw.cross_training) pushCross(crossTrainingEntry(entry, false));
  for (const entry of raw.days) {
    // Drop the one bad entry, not the whole schedule — a typo'd day must never
    // erase every day the athlete named correctly alongside it.
    if (!entry || typeof entry !== "object") continue;
    const crossDay = crossTrainingEntry(entry, true);
    if (crossDay) {
      pushCross(crossDay);
      continue;
    }
    const dow = Number(entry.dow);
    if (!Number.isInteger(dow) || dow < 0 || dow > 6) continue;
    const kind = String(entry.kind ?? "")
      .trim()
      .toLowerCase();
    if (!SCHEDULE_KIND_SET.has(kind)) continue;
    if (seen.has(dow)) continue;
    seen.add(dow);
    days.push({
      dow: dow as EnduranceScheduleDay["dow"],
      kind: kind as EnduranceScheduleKind,
      ...(entry.optional === true ? { optional: true as const } : {}),
    });
  }
  // Nothing named was understood -> reject, not a clear. A days[] that held only a
  // cross-training day was understood: it states no run day, and that cross day.
  if (!explicitlyCleared && !days.length && !cross.length) return null;
  days.sort((a, b) => a.dow - b.dow);
  cross.sort((a, b) => a.dow - b.dow);
  const sourceRaw = String(raw.source ?? opts?.source ?? "athlete")
    .trim()
    .toLowerCase();
  const source: EnduranceScheduleSource = SCHEDULE_SOURCE_SET.has(sourceRaw)
    ? (sourceRaw as EnduranceScheduleSource)
    : (opts?.source ?? "athlete");
  const note = capStr(raw.note, 240);
  const updatedRaw = typeof raw.updated_at === "string" ? raw.updated_at.trim().slice(0, 40) : "";
  const updated_at = updatedRaw || new Date().toISOString();
  const quality = normalizeStatedQuality(raw.quality);
  const week_moves = normalizeWeekMoves(raw.week_moves);
  const easy_km = normalizeEasyRunKm(raw.easy_km);
  const crossStatedOn = cross.length ? isoDayOrNull(raw.cross_training_stated_on) : null;
  return {
    days,
    ...(raw.optional_long_run === true && !days.some((day) => day.kind === "long") && days.length ? { optional_long_run: true as const } : {}),
    ...(cross.length ? { cross_training: cross } : {}),
    ...(crossStatedOn ? { cross_training_stated_on: crossStatedOn } : {}),
    ...(quality ? { quality } : {}),
    ...(easy_km != null ? { easy_km } : {}),
    ...(note ? { note } : {}),
    source,
    updated_at,
    ...(week_moves.length ? { week_moves } : {}),
  };
}

/** A stated easy-run length: 2–30 km to 0.1, or undefined for nothing readable. */
export function normalizeEasyRunKm(raw: unknown): number | undefined {
  return statedKm(raw, STATED_EASY_RUN_KM, true);
}

// Did this input SAY something usable about the easy-run length? A readable distance, or
// an explicit null (back to the engine's own); nothing else touches the stored one.
function statesEasyRunKm(raw: any): boolean {
  if (!raw || !Object.hasOwn(raw, "easy_km")) return false;
  return raw.easy_km === null || normalizeEasyRunKm(raw.easy_km) != null;
}

// The stored move list: one per week (the later entry wins), oldest week first, bounded.
function normalizeWeekMoves(input: unknown): EnduranceScheduleWeekMove[] {
  if (!Array.isArray(input)) return [];
  const byWeek = new Map<string, EnduranceScheduleWeekMove>();
  for (const entry of input) {
    const move = normalizeWeekMove(entry);
    if (move) byWeek.set(move.week_start, move);
  }
  return [...byWeek.values()].sort((a, b) => a.week_start.localeCompare(b.week_start)).slice(-MAX_WEEK_MOVES);
}

/**
 * A week's run days in words, Monday first: "Friday quality, Sunday long" (`and` joins the
 * last; `quality` names the session on the quality day: "Friday quality (VO2 intervals 5 km)").
 */
export function runDayWords(
  days: ReadonlyArray<{ dow: number; kind: string }>,
  opts?: { and?: boolean; quality?: string | null; optional?: readonly number[] }
): string {
  const list = mondayFirst(days).map(
    (d) =>
      `${WEEKDAY_NAMES[d.dow] ?? "a day"} ${d.kind === "any" ? "run" : d.kind}${
        d.kind === "quality" && opts?.quality ? ` (${opts.quality})` : ""
      }${opts?.optional?.includes(d.dow) ? " (optional)" : ""}`
  );
  if (!opts?.and || list.length < 2) return list.join(", ");
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/** The days sorted Monday first (Sunday last), as a week is lived. */
export function mondayFirst<T extends { dow: number }>(days: ReadonlyArray<T>): T[] {
  return [...days].sort((a, b) => ((a.dow + 6) % 7) - ((b.dow + 6) % 7));
}

const COUNT_WORDS: Readonly<Record<string, number>> = { one: 1, once: 1, two: 2, twice: 2, three: 3, four: 4 };
const COUNT = "([1-4]|one|once|two|twice|three|four)";
const RUN_RANGE = new RegExp(`\\b${COUNT}\\s*(?:-|–|to|or)\\s*${COUNT}\\b[^.;!?]*?\\b(?:run|runs|jogs?)\\b`);
const countOf = (word: string): number => COUNT_WORDS[word] ?? Number(word);

/**
 * The run weekdays they said are optional: the days flagged so, else what their own note
 * says ("1 to 2 easy runs a week, the second one optional", "the Thursday run is
 * optional"). A counted option falls on the latest easy days of the week. Never a long or
 * quality day by count.
 */
export function optionalRunDows(schedule: Pick<EnduranceSchedule, "days" | "note"> | null | undefined): number[] {
  const days = mondayFirst(schedule?.days ?? []);
  const flagged = days.filter((day) => day.optional).map((day) => day.dow);
  if (flagged.length) return flagged;
  const sentences = String(schedule?.note ?? "")
    .toLowerCase()
    .split(/[.;!?\n]+/);
  const named = days.filter((day) => {
    const name = (WEEKDAY_NAMES[day.dow] ?? "").toLowerCase();
    return sentences.some((s) => new RegExp(`\\b${name}s?(?:\\s+(?:run|jog))?\\s+(?:is\\s+)?optional\\b`).test(s));
  });
  if (named.length) return named.map((day) => day.dow);
  let count = 0;
  for (const sentence of sentences) {
    if (!/\b(?:run|runs|jogs?)\b/.test(sentence)) continue;
    const range = RUN_RANGE.exec(sentence);
    if (range && countOf(range[2]) === days.length) count = Math.max(count, days.length - countOf(range[1]));
    else if (/\b(?:second|2nd|third|3rd|extra)\b(?:\s+(?:one|run))?\s+(?:is\s+)?optional\b/.test(sentence)) count = Math.max(count, 1);
  }
  if (count <= 0) return [];
  return days
    .filter((day) => day.kind === "easy" || day.kind === "any")
    .slice(-count)
    .map((day) => day.dow);
}

// The run days of a list, under the standing parser's own rules: a bad entry is dropped,
// a duplicate weekday keeps the first kind, and a non-run sport is never a run day.
export function normalizeRunDays(entries: unknown): EnduranceScheduleDay[] {
  const days: EnduranceScheduleDay[] = [];
  if (!Array.isArray(entries)) return days;
  const seen = new Set<number>();
  for (const entry of entries as any[]) {
    if (!entry || typeof entry !== "object") continue;
    const dow = Number(entry.dow);
    if (!Number.isInteger(dow) || dow < 0 || dow > 6) continue;
    const kind = String(entry.kind ?? "")
      .trim()
      .toLowerCase();
    if (!SCHEDULE_KIND_SET.has(kind) || seen.has(dow)) continue;
    seen.add(dow);
    days.push({
      dow: dow as EnduranceScheduleDay["dow"],
      kind: kind as EnduranceScheduleKind,
      ...(entry.optional === true ? { optional: true as const } : {}),
    });
  }
  return days.sort((a, b) => a.dow - b.dow);
}

/**
 * A one-week move, normalized, or null when nothing usable was said: a real date (moved
 * to its week's Monday) and at least one run day. An empty week is not a move — "skip
 * every run this week" needs no saving, since a run not taken is simply not owed.
 */
export function normalizeWeekMove(input: unknown): EnduranceScheduleWeekMove | null {
  const raw: any = input;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const start = typeof raw.week_start === "string" ? raw.week_start.trim().slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || Number.isNaN(Date.parse(`${start}T00:00:00Z`))) return null;
  const days = normalizeRunDays(raw.days);
  if (!days.length) return null;
  const note = capStr(raw.note, 240);
  const quality = normalizeStatedQuality(raw.quality);
  return { week_start: mondayOf(start), days, ...(note ? { note } : {}), ...(quality ? { quality } : {}) };
}

// What a write states about the one-week moves: nothing (undefined), something unreadable
// (null), a move for its week (with the day it was said, for the carry below), or the
// clear of one week's move. `this_week: null` clears this week's.
type WeekMoveWrite =
  | { kind: "set"; move: EnduranceScheduleWeekMove; said_on: string; exact: boolean; skip: Set<number> }
  | { kind: "clear"; week_start: string };

function isoDayOrNull(v: unknown): string | null {
  const day = typeof v === "string" ? v.trim().slice(0, 10) : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(`${day}T00:00:00Z`)) ? day : null;
}

function weekMoveWrite(raw: any): WeekMoveWrite | null | undefined {
  if (!raw || !Object.hasOwn(raw, "this_week")) return undefined;
  const v = raw.this_week;
  if (v === null) return { kind: "clear", week_start: mondayOf(localDateISO()) };
  if (v && typeof v === "object" && v.clear === true) {
    const day = isoDayOrNull(v.week_start);
    return day ? { kind: "clear", week_start: mondayOf(day) } : null;
  }
  const move = normalizeWeekMove(v);
  if (!move) return null;
  const skip = new Set<number>(
    (Array.isArray(v.skip) ? v.skip : [])
      .map((d: unknown) => Number(d && typeof d === "object" ? (d as any).dow : d))
      .filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6)
  );
  return { kind: "set", move, said_on: isoDayOrNull(v.said_on) ?? localDateISO(), exact: v.exact === true, skip };
}

/**
 * A move never silently deletes a standing KEY run the athlete did not mention: a move
 * with no long day keeps the standing long day when it is still ahead (on or after the day
 * it was said); likewise the standing quality day, unless the move names a quality day of
 * its own — "move it to Friday" REPLACES Thursday — or the athlete said to skip it. A key
 * run already behind the day it was said is never resurrected.
 */
function carryStandingKeyRuns(
  move: EnduranceScheduleWeekMove,
  standing: readonly EnduranceScheduleDay[],
  saidOn: string,
  skip: ReadonlySet<number>
): EnduranceScheduleWeekMove {
  const days = move.days.map((d) => ({ ...d }));
  const named = (dow: number) => days.some((d) => d.dow === dow);
  const ahead = (dow: number) => (addDaysISO(move.week_start, (dow + 6) % 7) ?? "") >= saidOn;
  for (const kind of ["long", "quality"] as const) {
    if (days.some((d) => d.kind === kind)) continue;
    for (const day of standing)
      if (day.kind === kind && !named(day.dow) && !skip.has(day.dow) && ahead(day.dow)) days.push({ ...day });
  }
  return { ...move, days: days.sort((a, b) => a.dow - b.dow) };
}

// The move list a write leaves stored, or null when the write must not land (a move for a
// week that is already over: a closed week's days are history).
function weekMovesAfter(
  write: WeekMoveWrite | undefined,
  stored: EnduranceScheduleWeekMove[],
  standing: readonly EnduranceScheduleDay[]
): EnduranceScheduleWeekMove[] | null {
  const kept = stored.map((m) => ({ ...m, days: m.days.map((d) => ({ ...d })) }));
  if (!write) return kept;
  const week = write.kind === "set" ? write.move.week_start : write.week_start;
  if (week < mondayOf(localDateISO())) return null;
  const rest = kept.filter((m) => m.week_start !== week);
  if (write.kind === "set")
    rest.push(write.exact ? write.move : carryStandingKeyRuns(write.move, standing, write.said_on, write.skip));
  return rest.sort((a, b) => a.week_start.localeCompare(b.week_start)).slice(-MAX_WEEK_MOVES);
}

function scheduleInput(input: any): any {
  let raw: any = input;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw && typeof raw === "object" ? raw : null;
}

// Did this input SAY anything about cross-training days? An explicit `cross_training`
// key (even []) or a non-run entry inside days[] does; a plain run-day update does not.
function statesCrossTraining(input: any): boolean {
  const raw = scheduleInput(input);
  if (!raw) return false;
  if (Object.hasOwn(raw, "cross_training")) return true;
  return Array.isArray(raw.days) && raw.days.some((entry: any) => crossTrainingEntry(entry, true) != null);
}

// Did this input name a run day (easy / quality / long / any)? A days[] that holds
// only a cross-training sport did not, and neither did days:[] beside cross_training.
function statesRunKind(input: any): boolean {
  const raw = scheduleInput(input);
  if (!raw || !Array.isArray(raw.days)) return false;
  return raw.days.some((entry: any) => {
    if (!entry || typeof entry !== "object") return false;
    const kind = String(entry.kind ?? "")
      .trim()
      .toLowerCase();
    return SCHEDULE_KIND_SET.has(kind);
  });
}

// Did this input SAY something usable about the quality session? An explicit
// `quality: null` (the clear) or a readable preference does; no `quality` key, or one
// nothing could be read from, does not — the stored preference then stands.
function statesQuality(input: any): boolean {
  const raw = scheduleInput(input);
  if (!raw || !Object.hasOwn(raw, "quality")) return false;
  return raw.quality === null || normalizeStatedQuality(raw.quality) != null;
}

function withWeekMoves(schedule: EnduranceSchedule, moves: EnduranceScheduleWeekMove[]): EnduranceSchedule {
  const out: EnduranceSchedule = { ...schedule };
  delete out.week_moves;
  delete out.this_week;
  delete out.next_week;
  delete out.week_move;
  if (moves.length) out.week_moves = moves;
  return out;
}

function serializeEnduranceSchedule(
  input: any,
  sourceDefault: EnduranceScheduleSource = "athlete",
  current?: string | null
): string | null {
  if (input == null) return null;
  let raw = scheduleInput(input);
  // A ONE-WEEK move said as {scope: "this_week", week?: "this"|"next", days, note?, skip?}:
  // the days are that week's run days as they should now be, written as that week's move
  // only (below). "next" is the week after this one (said on a Sunday about Monday).
  if (raw && raw.scope === "this_week") {
    if (!Array.isArray(raw.days)) return null;
    const today = localDateISO();
    const thisMonday = mondayOf(today);
    raw = {
      this_week: {
        week_start:
          typeof raw.week_start === "string"
            ? raw.week_start
            : raw.week === "next"
              ? (addDaysISO(thisMonday, 7) ?? thisMonday)
              : thisMonday,
        days: raw.days,
        said_on: today,
        ...(raw.note != null ? { note: raw.note } : {}),
        ...(Array.isArray(raw.skip) ? { skip: raw.skip } : {}),
        // With a move, `quality` is THAT week's session; the standing one is untouched.
        ...(raw.quality != null ? { quality: raw.quality } : {}),
      },
    };
  }
  const storedNow = normalizeEnduranceSchedule(current);
  const moveWrite = weekMoveWrite(raw);
  if (moveWrite === null) return null; // an unreadable move is no update at all
  // A move-only update ({this_week: {...}} or {this_week: null}, no days[] and no
  // quality) changes one week's move and nothing else: the standing run week, the
  // quality session, the cross-training days and the note stand.
  if (raw && !Array.isArray(raw.days) && !Object.hasOwn(raw, "quality") && moveWrite) {
    const base: EnduranceSchedule = storedNow ?? {
      days: [],
      source: SCHEDULE_SOURCE_SET.has(String(raw.source)) ? raw.source : sourceDefault,
      updated_at: new Date().toISOString(),
    };
    const moves = weekMovesAfter(moveWrite, storedNow?.week_moves ?? [], base.days);
    if (!moves) return null;
    return JSON.stringify({ ...withWeekMoves(base, moves), updated_at: new Date().toISOString() });
  }
  // An easy-run-length-only update ({easy_km: 7} or {easy_km: null}) changes that length
  // and nothing else, the same way.
  if (raw && !Array.isArray(raw.days) && !Object.hasOwn(raw, "quality") && !statesCrossTraining(raw)) {
    if (!statesEasyRunKm(raw)) return null;
    const base: any = storedNow ? { ...storedNow } : { days: [], source: raw.source ?? sourceDefault };
    delete base.easy_km;
    if (raw.easy_km !== null) base.easy_km = raw.easy_km;
    const patched = normalizeEnduranceSchedule(base, { source: sourceDefault });
    return patched ? JSON.stringify({ ...patched, updated_at: new Date().toISOString() }) : null;
  }
  // A quality-only update ({quality: {...}} or {quality: null}, no days[]) changes the
  // stated session and nothing else: the run week, the cross-training days and the note
  // stand. Unreadable quality with no days is no update at all (null → stored kept).
  if (raw && !Array.isArray(raw.days) && Object.hasOwn(raw, "quality")) {
    if (!statesQuality(raw)) return null;
    const stored = normalizeEnduranceSchedule(current);
    const base: any = stored ? { ...stored } : { days: [] };
    delete base.quality;
    if (raw.quality !== null) base.quality = raw.quality;
    if (statesEasyRunKm(raw)) base.easy_km = raw.easy_km;
    base.source = raw.source ?? stored?.source ?? sourceDefault;
    const patched = normalizeEnduranceSchedule(base, { source: sourceDefault });
    const moves = patched ? weekMovesAfter(moveWrite, storedNow?.week_moves ?? [], patched.days) : null;
    return patched && moves
      ? JSON.stringify({ ...withWeekMoves(patched, moves), updated_at: new Date().toISOString() })
      : null;
  }
  const parsed = normalizeEnduranceSchedule(input, { source: sourceDefault });
  if (!parsed) return null;
  // A standing write keeps the stored one-week moves unless it states one (`this_week:
  // null` clears this week's): "my run days are Tue/Thu/Sun from now on" said on a
  // Wednesday does not take back the Friday the athlete moved this week's quality to, and
  // no write ever changes what a closed week read.
  const moves = weekMovesAfter(moveWrite, storedNow?.week_moves ?? [], parsed.days);
  if (!moves) return null;
  const g = withWeekMoves(parsed, moves);
  if (storedNow?.optional_long_run && raw?.optional_long_run === undefined && !raw?.standing_exact && g.days.length && !g.days.some(day => day.kind === "long")) g.optional_long_run = true;
  // A run-day update that says nothing (readable) about the quality session keeps the
  // stated one, exactly as it keeps the cross-training days: "Tuesday easy, Thursday
  // quality" restated must not erase "my Thursday is a hard threshold 5k". Only an
  // explicit `quality: null` clears it.
  // `standing_exact` (Undo's own restore) writes the standing week exactly as given: none
  // of the keep rules below apply, only the one-week moves above are kept.
  if (raw?.standing_exact === true) return JSON.stringify({ ...g, updated_at: new Date().toISOString() });
  // The stated easy-run length stays unless this update says one (null clears it).
  if (!statesEasyRunKm(raw) && storedNow?.easy_km != null) g.easy_km = storedNow.easy_km;
  if (!statesQuality(input)) {
    const kept = normalizeEnduranceSchedule(current)?.quality;
    if (kept) g.quality = kept;
    else delete g.quality;
  }
  // A run-day update that says nothing about cross-training keeps the stated ones: the
  // run-day setters (set_endurance_schedule) carry no such field, and re-stating the
  // run week must not silently erase "Saturday is my optional MTB".
  if (!statesCrossTraining(input)) {
    const kept = normalizeEnduranceSchedule(current)?.cross_training;
    if (kept?.length) {
      g.cross_training = kept;
      // Kept, not restated: the day it was said stands (a schedule stored before that day
      // was recorded dates it by its last write).
      g.cross_training_stated_on = storedNow?.cross_training_stated_on ?? isoDayOrNull(storedNow?.updated_at) ?? undefined;
    }
  } else if (g.cross_training?.length && !g.cross_training_stated_on) {
    g.cross_training_stated_on = localDateISO();
  }
  // The mirror. A cross-training update that names no run day keeps the stored run
  // week: chat and MCP both send a ride-only days[] (or days:[] plus cross_training),
  // and that must not wipe Tue/Thu/Sun. days:[] with no cross-training never reaches
  // here — statesCrossTraining is false — and stays the explicit clear of the run days.
  if (!statesRunKind(input) && statesCrossTraining(input)) {
    const kept = normalizeEnduranceSchedule(current)?.days;
    if (kept?.length) g.days = kept.map((day) => ({ ...day }));
  }
  return JSON.stringify({ ...g, updated_at: new Date().toISOString() });
}

function storedEnduranceSchedule(): EnduranceSchedule | null {
  return requestMemo(
    "endurance_schedule",
    () => normalizeEnduranceSchedule(getProfile()?.endurance_schedule_json),
    copyDeep
  );
}

/**
 * The STANDING run week — the days the athlete runs every week — with this week's and next
 * week's one-week moves beside it as `this_week` / `next_week` when one is stored. For a
 * reader that means the usual week (the ledger's before/after, Undo, "are run days set"
 * checks, the GET doors and the coach context).
 */
export function getStandingEnduranceSchedule(): EnduranceSchedule | null {
  const schedule = storedEnduranceSchedule();
  if (!schedule) return null;
  const moves = schedule.week_moves ?? [];
  delete schedule.week_moves;
  const thisMonday = mondayOf(localDateISO());
  const nextMonday = addDaysISO(thisMonday, 7);
  const current = moves.find((m) => m.week_start === thisMonday);
  const next = moves.find((m) => m.week_start === nextMonday);
  if (current) schedule.this_week = current;
  if (next) schedule.next_week = next;
  return schedule;
}

/** Every stored one-week move, oldest week first (the history closed weeks are read by). */
export function getWeekMoves(): EnduranceScheduleWeekMove[] {
  return storedEnduranceSchedule()?.week_moves ?? [];
}

/** The move stored for the week starting `weekStart` (any day of it), or null. */
export function getWeekMove(weekStart: string): EnduranceScheduleWeekMove | null {
  const day = isoDayOrNull(weekStart);
  if (!day) return null;
  const monday = mondayOf(day);
  return getWeekMoves().find((m) => m.week_start === monday) ?? null;
}

/**
 * The run week IN FORCE for the Monday-first week containing `asOf` (default today): the
 * standing week, or — when a one-week move covers that week — the moved days, carrying
 * `week_move` (its week, its words, the standing days the next week returns to). Pass the
 * date a reader already has in hand, so another week never inherits this week's move.
 */
export function getEnduranceSchedule(asOf?: string): EnduranceSchedule | null {
  const day = typeof asOf === "string" && /^\d{4}-\d{2}-\d{2}/.test(asOf) ? asOf.slice(0, 10) : localDateISO();
  const monday = mondayOf(day);
  return requestMemo(
    `endurance_schedule:${monday}`,
    () => {
      const stored = storedEnduranceSchedule();
      if (!stored) return null;
      // A past week reads its own move too: the days in force then are what it is judged by.
      const move = (stored.week_moves ?? []).find((m) => m.week_start === monday);
      delete stored.week_moves;
      if (!move) return stored;
      return {
        ...stored,
        days: move.days.map((d) => ({ ...d })),
        // The session stated for this week, when one was; else the standing one.
        ...(move.quality ? { quality: { ...move.quality } } : {}),
        week_move: {
          week_start: move.week_start,
          ...(move.note ? { note: move.note } : {}),
          standing_days: stored.days,
          ...(move.quality ? { quality_stated: true as const } : {}),
        },
      };
    },
    copyDeep
  );
}

/** null when no schedule is set; otherwise whether `dateISO`'s weekday is one of that week's run days. */
export function isStatedRunDay(dateISO: string): boolean | null {
  const schedule = getEnduranceSchedule(dateISO);
  if (!schedule?.days.length) return null;
  const dow = isoDow(dateISO);
  return schedule.days.some((d) => d.dow === dow);
}

export function optionalLongRunWords(date: string): string | null {
  const schedule = getEnduranceSchedule(date);
  return schedule?.optional_long_run && !schedule.days.some(day => day.kind === "long")
    ? "A longer run is optional this week." : null;
}

export function formatEnduranceScheduleDays(schedule: EnduranceSchedule): string {
  return schedule.days.map((d) => `${WEEKDAY_NAMES[d.dow]}${d.kind !== "any" ? ` (${d.kind})` : ""}`).join(", ");
}

export function nextScheduledRunWeekday(asOf: string, kind?: EnduranceScheduleKind): string | null {
  // Each day ahead is read against ITS week's run days: a look past Sunday reads the
  // next week, which a one-week move never reaches.
  const poolOn = (date: string) => {
    const schedule = getEnduranceSchedule(date);
    if (!schedule?.days.length) return null;
    const wanted = kind ? schedule.days.filter((d) => d.kind === kind || d.kind === "any") : schedule.days;
    return wanted.length ? wanted : schedule.days;
  };
  const first = poolOn(asOf);
  if (!first) return null;
  for (let ahead = 1; ahead <= 7; ahead++) {
    const date = addDaysISO(asOf, ahead);
    if (!date) continue;
    const dow = isoDow(date);
    if (poolOn(date)?.some((d) => d.dow === dow)) return WEEKDAY_NAMES[dow];
  }
  return WEEKDAY_NAMES[first[0].dow];
}

// ---------- stated LIFTING weekdays (v102) ----------
// The strength counterpart to the run schedule above, and it follows that parser's
// rules exactly — one bad entry is DROPPED rather than voiding the siblings it was
// typed beside, an explicit `days: []` is a real (empty) schedule the athlete asked
// for, and anything that is not a schedule at all comes back null so callers leave
// what is stored alone.
//
// It carries NO `kind`. A run day is named by what the run is for (easy / quality /
// long); a lifting day is named by the plan's own rotation, and the athlete saying
// "I lift Monday through Friday" is a statement about the CALENDAR, not about which
// split lands where. Inventing a kind here would put the plan's shape in the
// schedule, where nothing could keep the two honest with each other.
//
// The one exception is a split the athlete NAMED — "upper/lower, Mon/Tue/Thu/Fri" —
// carried whole as `split`, in their own words. It names the week's shape, never a
// weekday's: which day lands where stays the plan's rotation, and the composer and the
// plan-quality check (src/repo/stated-split.ts) hold the plan to the words.
export type StrengthScheduleSource = EnduranceScheduleSource;
export type StrengthScheduleDay = {
  dow: 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Sunday
};
export type StrengthSchedule = {
  days: StrengthScheduleDay[];
  note?: string;
  /** The split they named for the week, in their own words ("upper/lower"). */
  split?: string;
  source: StrengthScheduleSource;
  updated_at: string;
};

/** Does this value name at least one lifting weekday? */
function statedLiftingDays(input: unknown): boolean {
  return input != null && !!normalizeStrengthSchedule(input)?.days.length;
}

export function normalizeStrengthSchedule(
  input: any,
  opts?: { source?: StrengthScheduleSource }
): StrengthSchedule | null {
  let raw: any = input;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== "object") return null;
  if (!Array.isArray(raw.days)) return null;
  const explicitlyCleared = raw.days.length === 0;
  const days: StrengthScheduleDay[] = [];
  const seen = new Set<number>();
  for (const entry of raw.days) {
    // A bare number is accepted alongside {dow}: with no second field to carry, a
    // day list is the one place a plain 1 is unambiguous.
    const dow = Number(entry && typeof entry === "object" ? entry.dow : entry);
    if (!Number.isInteger(dow) || dow < 0 || dow > 6) continue;
    if (seen.has(dow)) continue;
    seen.add(dow);
    days.push({ dow: dow as StrengthScheduleDay["dow"] });
  }
  if (!explicitlyCleared && !days.length) return null; // nothing named was understood -> reject, not a clear
  days.sort((a, b) => a.dow - b.dow);
  const sourceRaw = String(raw.source ?? opts?.source ?? "athlete")
    .trim()
    .toLowerCase();
  const source: StrengthScheduleSource = SCHEDULE_SOURCE_SET.has(sourceRaw)
    ? (sourceRaw as StrengthScheduleSource)
    : (opts?.source ?? "athlete");
  const note = capStr(raw.note, 240);
  const split = capStr(raw.split, 60);
  const updatedRaw = typeof raw.updated_at === "string" ? raw.updated_at.trim().slice(0, 40) : "";
  const updated_at = updatedRaw || new Date().toISOString();
  return { days, ...(note ? { note } : {}), ...(split ? { split } : {}), source, updated_at };
}

function serializeStrengthSchedule(
  input: any,
  sourceDefault: StrengthScheduleSource = "athlete",
  current?: string | null
): string | null {
  if (input == null) return null;
  const placed = placementOf(current ?? null);
  // A placement-only update (lift-move.ts) changes which session is on which weekday and
  // nothing else; their stated days, when there are any, stand.
  if (typeof input === "object" && Object.hasOwn(input, "placement") && !Array.isArray(input.days)) {
    const stated = normalizeStrengthSchedule(current ?? null);
    const placement = normalizeLiftPlacement(input.placement);
    if (!stated && !placement) return null;
    return JSON.stringify({
      ...(stated ?? {}),
      ...(placement ? { placement } : {}),
      updated_at: new Date().toISOString(),
    });
  }
  const g = normalizeStrengthSchedule(input, { source: sourceDefault });
  if (!g) return null;
  // A weekday update that says nothing about the split keeps the stated one, exactly as
  // a run-day update keeps the stated quality session: "I lift Mon/Wed/Fri now" is not
  // "forget my upper/lower". An explicit `split: null` clears it, and so does clearing
  // the lifting days (`days: []`): a split with no week to lay it on holds nothing.
  const raw = typeof input === "string" ? null : input;
  if (!g.days.length) delete g.split;
  else if (!(raw && typeof raw === "object" && Object.hasOwn(raw, "split"))) {
    const kept = normalizeStrengthSchedule(current ?? null)?.split;
    if (kept) g.split = kept;
  }
  // Sessions placed on weekdays stand while the same weekdays do; a new lifting week is a new deal.
  const asked = raw && typeof raw === "object" && Object.hasOwn(raw, "placement");
  const sameDays =
    JSON.stringify(normalizeStrengthSchedule(current ?? null)?.days ?? null) === JSON.stringify(g.days);
  const placement = asked ? normalizeLiftPlacement(raw.placement) : sameDays ? placed : null;
  return JSON.stringify({ ...g, ...(placement ? { placement } : {}), updated_at: new Date().toISOString() });
}

/** Which session they put on which weekday (lift-placement.ts); null when they moved none. */
export function getLiftPlacement(): LiftPlacement | null {
  return placementOf(getProfile()?.strength_schedule_json);
}

export function getStrengthSchedule(): StrengthSchedule | null {
  const p = getProfile();
  return normalizeStrengthSchedule(p?.strength_schedule_json);
}

/** null when no schedule is set; otherwise whether `dateISO`'s weekday is a stated lifting day. */
export function isStatedLiftDay(dateISO: string): boolean | null {
  const schedule = getStrengthSchedule();
  if (!schedule?.days.length) return null;
  const dow = isoDow(dateISO);
  return schedule.days.some((d) => d.dow === dow);
}

/** The stated lifting weekdays as dow numbers, ascending. [] when unstated. */
export function statedLiftDows(): number[] {
  return getStrengthSchedule()?.days.map((d) => d.dow) ?? [];
}

/** The stated RUN weekdays of `asOf`'s week (default today) as dow numbers, ascending. [] when unstated. */
export function statedRunDows(asOf?: string): number[] {
  return getEnduranceSchedule(asOf)?.days.map((d) => d.dow) ?? [];
}

export function formatStrengthScheduleDays(schedule: StrengthSchedule): string {
  return schedule.days.map((d) => WEEKDAY_NAMES[d.dow]).join(", ");
}

// ---------- bodyweight log ----------
const MIN_LOGGED_WEIGHT_LB = 50;
const MAX_LOGGED_WEIGHT_LB = 700;

function canonicalWeightLogDate(value: unknown): string {
  if (value === undefined) return localDateISO();
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new RangeError("weight date must be YYYY-MM-DD");
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new RangeError("weight date must be a real calendar date");
  }
  if (value > localDateISO()) throw new RangeError("weight date cannot be in the future");
  return value;
}

// Shared trust boundary for REST, MCP, chat, and direct callers. A rejected
// reading does not write a row or promote an invalid date into profile.weight_lb.
export function logWeight(weight_lb: number, date?: string, note?: string) {
  const weight = Number(weight_lb);
  if (!Number.isFinite(weight) || weight < MIN_LOGGED_WEIGHT_LB || weight > MAX_LOGGED_WEIGHT_LB) {
    throw new RangeError(`weight_lb must be between ${MIN_LOGGED_WEIGHT_LB} and ${MAX_LOGGED_WEIGHT_LB}`);
  }
  const d = canonicalWeightLogDate(date);
  // A double submit of the SAME reading is idempotent (WEIGHT_RESUBMIT_WINDOW_MIN,
  // ./bodyweight.ts): hand back the row already written, with no second row, no cache
  // bump and no brain event. The one thing a repeat may add is words — a note typed on
  // the second tap attaches to a row that had none, never replacing one it had.
  const repeat = recentIdenticalWeighIn(d, weight);
  if (repeat) {
    const words = note != null && String(note).trim() !== "" ? String(note) : null;
    if (words && (repeat.note == null || String(repeat.note).trim() === "")) {
      db.prepare(`UPDATE bodyweight_log SET note = ? WHERE id = ?`).run(words, repeat.id);
    }
    return db.prepare(`SELECT * FROM bodyweight_log WHERE id = ?`).get(repeat.id);
  }
  const info = db
    .prepare(`INSERT INTO bodyweight_log (date, weight_lb, note) VALUES (?, ?, ?)`)
    .run(d, weight, note ?? null);
  bumpTrainingDataVersion(); // a weigh-in moves the weekly trend + expenditure reads
  // Keep the profile's current weight in sync with the most recent entry.
  const latest = db.prepare(`SELECT weight_lb FROM bodyweight_log ORDER BY date DESC, id DESC LIMIT 1`).get() as any;
  if (latest) setProfile({ weight_lb: latest.weight_lb });
  // A fresh weigh-in is a brain signal (it moves the weight trend the day-read +
  // energy-balance read speak to) — refresh the Brief like its sibling signals do.
  invalidateDayRead(d);
  emitBrainEvent({
    kind: "weight_logged",
    domain: "body",
    date: d,
    entity_id: Number(info.lastInsertRowid),
    subject_key: "bodyweight",
    ...(() => {
      try {
        const goal: any = computeGoalCheck();
        const trend = Number(goal?.trend_lb_wk);
        const ideal = Number(goal?.leanness_rate?.lean_ideal_rate_lb);
        const material =
          goal?.goal_mode === "lose" && Number.isFinite(trend) && Number.isFinite(ideal) && trend < -(ideal * 1.1);
        return material ? { material: true, reason: "weight trend is faster than the lean-mass-preserving pace" } : {};
      } catch {
        return {};
      }
    })(),
  });
  return db.prepare(`SELECT * FROM bodyweight_log WHERE id = ?`).get(info.lastInsertRowid);
}

export function listWeight(limit = 60) {
  // chronological for charting
  const rows = db.prepare(`SELECT * FROM bodyweight_log ORDER BY date DESC, id DESC LIMIT ?`).all(limit) as any[];
  return rows.reverse();
}

// ---------- goal feasibility check ----------
export const KCAL_PER_LB = 3500;
// The universal kcal safety floor. Shared with the proposal-apply clamp
// (clampNutritionTarget, ./proposals.ts), which sits above this module.
export const KCAL_ABSOLUTE_FLOOR = 1500; // never advise a target below this for this user (mirrors buildMealPlanPrompt)

export interface BodyFatEstimate {
  /** The central estimate — for display. */
  body_fat_pct: number;
  /** The leaner end of the range — for anything protective (loss-rate caps, cut planning). */
  low: number;
  high: number;
  source: BodyFatSourceKind;
  date: string | null;
  estimated: boolean;
  /** True when a real measurement (a scan or a tape) sets the level — never the fallback alone. */
  measured: boolean;
  basis_line: string;
}

// Body fat has ONE estimate (src/repo/body-fat-estimate.ts): every measurement weighed by
// its known error, carried on the canonical bodyweight series. This adapter keeps the
// long-standing shape. A milestone, a "goal reached" or a percentile needs `measured`.
export function currentBodyFatEstimate(prof?: any): BodyFatEstimate | null {
  const p = prof ?? getProfile();
  if (!p) return null;
  const est = bodyFatEstimate(p);
  if (!est) return null;
  return {
    body_fat_pct: est.value,
    low: est.low,
    high: est.high,
    source: est.primary,
    date: est.date,
    estimated: true,
    measured: est.measured,
    basis_line: est.basis_line,
  };
}

/**
 * The body-fat figure a protective cap reads: the leaner end of the one estimate —
 * whatever the estimate rests on, the height/weight fallback included. A rough estimate
 * is protective by default (its wide range reads leaner) and loosens as measurements
 * narrow it. Null only when no estimate can be made at all.
 */
export function protectiveBodyFatPct(est: BodyFatEstimate | null | undefined): number | null {
  return est ? est.low : null;
}

// Decision-time phase snapshot. The classifier itself is pure/cycle-free; this
// adapter only gathers current canonical profile/bodyweight/phase inputs so an
// intervention can retain the phase it actually belonged to.
export function recompositionStageAt(today = localDateISO()) {
  const profile = getProfile() as any;
  const resolved = resolvedCurrentBodyweight(profile, today);
  const current = Number(resolved?.weight_lb ?? profile?.weight_lb);
  const start = Number(profile?.start_weight_lb);
  const goal = Number(profile?.goal_weight_lb);
  const validCurrent = Number.isFinite(current) && current > 0 ? current : null;
  const validStart = Number.isFinite(start) && start > 0 ? start : null;
  const validGoal = Number.isFinite(goal) && goal > 0 ? goal : null;
  const lost = validStart != null && validCurrent != null ? Math.max(0, validStart - validCurrent) : null;
  const total = validStart != null && validGoal != null && validStart > validGoal ? validStart - validGoal : null;
  const progress = total != null && lost != null ? Math.max(0, Math.min(1, lost / total)) : null;
  const remaining = validCurrent != null && validGoal != null ? Math.max(0, validCurrent - validGoal) : null;
  const phase = db
    .prepare(
      `SELECT kind FROM journey_phases WHERE status = 'active'
       ORDER BY COALESCE(start_date, created_at) DESC, id DESC LIMIT 1`
    )
    .get() as any;
  const bodyFat = currentBodyFatEstimate(profile);
  return classifyRecompositionStage({
    mode: effectiveGoalMode(profile),
    phaseKind: phase?.kind ?? null,
    progress,
    remaining,
    current: validCurrent,
    // Cut planning reads the leaner end: near-goal (leaning out) arrives no later than the range allows.
    bodyFatPct: protectiveBodyFatPct(bodyFat),
    bodyFatDate: bodyFat?.date ?? null,
    goalBodyFat: Number.isFinite(Number(profile?.goal_bodyfat_pct)) ? Number(profile.goal_bodyfat_pct) : null,
    today,
  });
}

export function leannessAwareLossRates(weightLb: number, bodyFatPct?: number | null) {
  const w = Number(weightLb);
  const baseMax = Number.isFinite(w) ? 0.01 * w : 0;
  const baseIdeal = Number.isFinite(w) ? 0.0075 * w : 0;
  const bf = bodyFatPct == null ? Number.NaN : Number(bodyFatPct);
  let maxPct = 0.01;
  let idealPct = 0.0075;
  let reason = "standard lean-safe cut";
  if (Number.isFinite(bf)) {
    if (bf < 15) {
      maxPct = 0.0035;
      idealPct = 0.0025;
      reason = "very lean — taper the deficit hard to protect lean mass";
    } else if (bf < 20) {
      maxPct = 0.006;
      idealPct = 0.0045;
      reason = "leaner phase — slower loss protects training and lean mass";
    } else if (bf < 25) {
      maxPct = 0.008;
      idealPct = 0.006;
      reason = "mid-cut — slightly slower than the early phase";
    }
  }
  return {
    safe_max_rate_lb: +Math.min(baseMax, Math.max(0, w * maxPct)).toFixed(2),
    lean_ideal_rate_lb: +Math.min(baseIdeal, Math.max(0, w * idealPct)).toFixed(2),
    reason,
    body_fat_pct: Number.isFinite(bf) ? Math.round(bf * 10) / 10 : null,
  };
}

type GoalCheckOpts = { expenditure?: ExpenditureEstimate | null; syncMeasuredRmr?: boolean };

// The plain call — the stored profile, today, the expenditure read itself — is asked for
// by every day intake a request reads (getDayIntake frames each day against TODAY's goal),
// so a two-week food window asked for it a dozen times over. It is read once per request
// while nothing is written; a call that hands in a profile or an expenditure computes.
export function computeGoalCheck(prof?: any, opts: GoalCheckOpts = {}): ReturnType<typeof computeGoalCheckRead> {
  if (prof === undefined && opts.expenditure === undefined && opts.syncMeasuredRmr === undefined)
    return requestMemo(`goal_check:${localDateISO()}`, () => computeGoalCheckRead(undefined, opts), copyDeep);
  return computeGoalCheckRead(prof, opts);
}

interface CareKcal {
  /** The lowest daily number that is not a cut for them. */
  rest_kcal: number | null;
  /** The lowest a gentle cut of their own may go, while one counts; and the one in force. */
  own_floor_kcal: number | null;
  own_kcal: number | null;
}

const careOf = (
  { protein, deficit, kcal, extra_kcal, repeat }: FoodCare,
  own: CareKcal = { rest_kcal: null, own_floor_kcal: null, own_kcal: null }
) => ({ protein, deficit, kcal, extra_kcal, repeat, ...own });

function computeGoalCheckRead(prof: any, opts: GoalCheckOpts) {
  const storedProfile = prof ?? getProfile();
  const currentWeight = resolvedCurrentBodyweight(storedProfile);
  const facts = foodCareFacts();
  const p = currentWeight ? { ...storedProfile, weight_lb: currentWeight.weight_lb } : storedProfile;
  if (p && facts.years_since_age) p.age = ageNow(facts, p.age);
  // An eating disorder on record: no food numbers here at all, not even a request for a weight.
  const early = resolveFoodCare(facts, p ?? {}, 0);
  if (early.deficit.no_numbers) {
    return {
      ok: false,
      message: early.deficit.reasons.includes("care_team_plan")
        ? "Follow your care team's calorie plan. Cairn isn't setting a number beside it."
        : "Cairn isn't setting food numbers. Meals can be logged in words, with nothing to hit.",
      no_numbers: true,
      care: careOf(early),
    };
  }
  if (!p || !p.weight_lb || !p.height_cm || !p.age) {
    return {
      ok: false,
      message: "Profile incomplete (need age, height, weight).",
      ...(early.active ? { care: careOf(early) } : {}),
    };
  }
  const kg = p.weight_lb / LB_PER_KG;
  const sexAdj = profileSex(p) === "female" ? -161 : 5;
  const formulaBmr = 10 * kg + 6.25 * p.height_cm - 5 * p.age + sexAdj;
  const measuredRmrOpts = { syncHealthDocs: opts.syncMeasuredRmr !== false };
  const measuredRmr = latestMeasuredRmr(measuredRmrOpts);
  const rmrAdjustment = measuredRmr
    ? measuredRmrWeightAdjustment({ kcal: measuredRmr.kcal, date: measuredRmr.date }, localDateISO())
    : null;
  const measuredRmrQualityRaw = measuredRmr ? measuredRmrAssessment(localDateISO(), measuredRmrOpts) : null;
  const measuredRmrQuality = measuredRmrQualityRaw
    ? { ...measuredRmrQualityRaw, adjusted_kcal: rmrAdjustment?.adjusted_kcal ?? null }
    : null;
  const measuredWeight = measuredRmrQuality?.freshness_weight ?? 0;
  const measuredKcal = measuredRmrQuality?.adjusted_kcal ?? measuredRmrQuality?.kcal;
  const bmr =
    measuredRmrQuality && measuredKcal != null ? formulaBmr + (measuredKcal - formulaBmr) * measuredWeight : formulaBmr;
  // The manual activity factor is the cold-start seed. estimateExpenditure owns
  // the complete prior hierarchy + outcome fusion so the Goal and Energy
  // surfaces cannot disagree about which maintenance estimate is active.
  const factorTdee = Math.round(formulaBmr * (p.activity_factor || 1.5));
  let tdee = factorTdee;
  let tdee_source: "activity_factor" | "measured_rmr_plus_activity" | "garmin_total_calories" | "adaptive" | "blended" =
    "activity_factor";
  let tdee_basis = "profile_seed";
  let tdee_confidence: "none" | "low" | "medium" | "high" = "none";
  let expenditure: ExpenditureEstimate | null = null;
  if (opts.expenditure !== undefined) {
    expenditure = opts.expenditure;
  } else {
    try {
      expenditure = estimateExpenditure(21, { syncMeasuredRmr: opts.syncMeasuredRmr });
    } catch {
      expenditure = null;
    }
  }
  try {
    if (expenditure && expenditure.tdee != null && expenditure.tdee > 0) {
      tdee = expenditure.tdee;
      tdee_basis = expenditure.tdee_basis;
      tdee_confidence = expenditure.confidence;
      if (expenditure.tdee_basis === "measured_rmr_active") tdee_source = "measured_rmr_plus_activity";
      else if (expenditure.tdee_basis === "garmin_total_calories") tdee_source = "garmin_total_calories";
      else if (expenditure.tdee_basis === "profile_seed") tdee_source = "activity_factor";
      else if (expenditure.tdee_basis === "blended_outcome_prior") tdee_source = "blended";
      else tdee_source = "adaptive";
    }
  } catch {
    /* malformed optional estimate → retain the deterministic profile seed */
  }

  const mode = effectiveGoalMode(p);
  // What their health and words change: the protein in force, and whether a deficit is off.
  const guarded = early.deficit.off;
  const lbsToLose = p.goal_weight_lb != null && !guarded ? Math.max(0, p.weight_lb - p.goal_weight_lb) : 0;

  // lean-safe loss: early cuts can run near ~0.5-1% BW/week, but the ceiling
  // tapers as body fat falls. It reads the leaner end of the ONE body-fat estimate's
  // range (protective by default), so a wide, formula-only range paces gently and loosens
  // as a tape or scan narrows it. With no estimate at all the standard ceiling stands.
  const bodyFat = currentBodyFatEstimate(p);
  const lossRates = leannessAwareLossRates(p.weight_lb, protectiveBodyFatPct(bodyFat));
  // A formula-only estimate says nothing about how lean the person IS: when it tapers the
  // pace, the reason names the wide estimate, never "very lean".
  if (bodyFat && !bodyFat.measured && lossRates.reason !== "standard lean-safe cut") {
    lossRates.reason =
      "pacing assumes the leaner end of a wide body-fat estimate (height, weight and age alone) — a tape measurement narrows it";
  }
  const safeMaxRate = lossRates.safe_max_rate_lb; // upper bound (lb/wk)
  const leanIdealRate = lossRates.lean_ideal_rate_lb; // recommended (lb/wk)

  // The protein in force today: a clinician's number, their own, a kidney finding, or Cairn's
  // (food-care.ts decides whose; protein-target.ts holds Cairn's and where it is heading).
  const { care, path: proteinPath } = proteinToday({
    person: p,
    mode,
    facts,
    body_fat: bodyFat,
    measured: expenditure?.fusion?.outcome_weight ?? 0,
  });
  // While a question about them is open nothing goes under the calories already in force.
  const asking = guarded ? null : cutHold();
  // What rests at maintenance rests at what pregnancy or breastfeeding needs too.
  const needs = tdee + care.extra_kcal;
  const rest = Math.max(KCAL_ABSOLUTE_FLOOR, Math.round(needs));
  // A nutritionist's number, or one retold in a note, does not go under that.
  if (care.kcal?.nutritionist && guarded && care.kcal.bound !== "minimum" && care.kcal.kcal < rest) care.kcal = null;

  const proteinG = care.protein.target_g;
  // "with ~150 g protein", "with up to ~120 g protein" under a limit, or nothing at all.
  const proteinWords = (lead: string) =>
    proteinG == null ? "" : `${lead}${care.protein.bound === "limit" ? "up to " : ""}~${proteinG} g protein`;

  let requested: any = null;
  let recommended: {
    weekly_rate_lb: number;
    daily_deficit_kcal: number;
    target_intake_kcal: number;
    weeks_to_goal: number;
    protein_g: number | null;
  };
  let message: string;

  if (mode === "maintain") {
    // Anchor to real expenditure. No deficit, no surplus — hold steady. We only
    // ever nudge later if the measured weight trend genuinely drifts.
    recommended = {
      weekly_rate_lb: 0,
      daily_deficit_kcal: 0,
      target_intake_kcal: rest,
      weeks_to_goal: 0,
      protein_g: proteinG,
    };
    message = guarded
      ? `Food rests at maintenance: ~${recommended.target_intake_kcal} kcal${proteinWords(" with ")}. Cairn isn't setting a calorie cut.`
      : `Maintaining — anchor to ~${tdee} kcal${proteinWords(" with ")}. Hold steady; we only nudge if your weight genuinely drifts.`;
  } else if (mode === "gain") {
    // Conservative lean gain: ~0.25% bodyweight/week (capped at 0.5 lb/wk) — slow
    // enough to bias muscle over fat. NEVER a dirty bulk; lab quality (e.g. ApoB)
    // still gates WHAT the surplus is made of via the connected brain.
    const gainRate = leanGainRate(p.weight_lb);
    const dailySurplus = Math.max(care.extra_kcal, Math.round((gainRate * KCAL_PER_LB) / 7));
    recommended = {
      weekly_rate_lb: gainRate,
      daily_deficit_kcal: -dailySurplus, // negative = a surplus (field name kept for back-compat)
      target_intake_kcal: Math.max(KCAL_ABSOLUTE_FLOOR, tdee + dailySurplus),
      weeks_to_goal: 0,
      protein_g: proteinG,
    };
    message = `Lean gain — eat ~${recommended.target_intake_kcal} kcal (about +${dailySurplus}/day over maintenance)${proteinWords(" with ")}. Slow and steady builds muscle, not fat.`;
  } else {
    // lose (explicit, or derived from a goal weight below current).
    if (p.goal_date && lbsToLose > 0) {
      const goalAt = new Date(p.goal_date).getTime();
      const weeksLeft = (goalAt - Date.now()) / WEEK_MS;
      const weeks = Math.max(0.1, weeksLeft);
      const rate = +(lbsToLose / weeks).toFixed(2);
      // The weeks left shrink continuously, but nothing below reads past these two roundings.
      if (!(weeksLeft < 0.1))
        sameUntil(goalAt - (+weeks.toFixed(1) - 0.05) * WEEK_MS, goalAt - (lbsToLose / (rate + 0.005)) * WEEK_MS);
      const dailyDeficit = Math.round((rate * KCAL_PER_LB) / 7);
      requested = {
        weeks: +weeks.toFixed(1),
        weekly_rate_lb: rate,
        daily_deficit_kcal: dailyDeficit,
        target_intake_kcal: Math.max(KCAL_ABSOLUTE_FLOOR, tdee - dailyDeficit),
        aggressive: rate > safeMaxRate,
      };
    }
    const recDailyDeficit = Math.round((leanIdealRate * KCAL_PER_LB) / 7);
    recommended = {
      weekly_rate_lb: leanIdealRate,
      daily_deficit_kcal: recDailyDeficit,
      target_intake_kcal: Math.max(KCAL_ABSOLUTE_FLOOR, tdee - recDailyDeficit),
      weeks_to_goal: lbsToLose > 0 ? Math.ceil(lbsToLose / leanIdealRate) : 0,
      protein_g: proteinG,
    };
    if (lbsToLose <= 0) {
      message = "At or below goal weight — maintain and keep training for lean mass.";
    } else if (requested?.aggressive) {
      message = `Goal of ${lbsToLose} lb by ${p.goal_date} needs ~${requested.weekly_rate_lb} lb/wk (~${requested.daily_deficit_kcal} kcal/day deficit). That's above the lean-safe ceiling of ~${safeMaxRate} lb/wk and will likely cost muscle. Recommended: ~${recommended.weekly_rate_lb} lb/wk → about ${recommended.weeks_to_goal} weeks, eating ~${recommended.target_intake_kcal} kcal${proteinWords(" with ")}.`;
    } else if (requested) {
      message = `On track: ~${requested.weekly_rate_lb} lb/wk is within the lean-safe range. Eat ~${requested.target_intake_kcal} kcal${proteinWords(", ")}.`;
    } else {
      message = `No target date set. Lean-safe pace ~${recommended.weekly_rate_lb} lb/wk → ${recommended.weeks_to_goal} weeks to lose ${lbsToLose} lb, eating ~${recommended.target_intake_kcal} kcal${proteinWords(", ")}.`;
    }
  }

  // No new cut before they have answered: the pace waits, the number in force stays.
  const holdKcal = asking && !care.kcal ? Math.min(rest, Math.max(KCAL_ABSOLUTE_FLOOR, asking.kcal ?? rest)) : 0;
  if (recommended.target_intake_kcal < holdKcal) {
    const under = Math.max(0, Math.round(needs - holdKcal));
    const rate = +((under * 7) / KCAL_PER_LB).toFixed(2);
    recommended = {
      ...recommended,
      target_intake_kcal: holdKcal,
      daily_deficit_kcal: under,
      weekly_rate_lb: rate,
      weeks_to_goal: rate > 0 && lbsToLose > 0 ? Math.ceil(lbsToLose / rate) : 0,
    };
    requested = null;
    message = `Food stays at ~${holdKcal} kcal${proteinWords(" with ")} for now.`;
  }

  // Their clinician's calorie number stands exactly, under the usual floor too.
  if (care.kcal) {
    const held = heldKcal(care.kcal, recommended.target_intake_kcal);
    if (held !== recommended.target_intake_kcal) {
      const under = Math.round(needs - held);
      const rate = mode === "lose" ? +Math.max(0, (under * 7) / KCAL_PER_LB).toFixed(2) : recommended.weekly_rate_lb;
      recommended = {
        ...recommended,
        target_intake_kcal: held,
        daily_deficit_kcal: under,
        weekly_rate_lb: rate,
        weeks_to_goal: mode === "lose" && rate > 0 && lbsToLose > 0 ? Math.ceil(lbsToLose / rate) : 0,
      };
    }
    requested = null;
    message = `Your care team's number: ${care.kcal.bound === "limit" ? "up to " : care.kcal.bound === "minimum" ? "at least " : ""}${care.kcal.kcal} kcal a day${proteinWords(" with ")}.`;
  }

  // ---- goal-pace projection (from the ACTUAL weigh-in trend, not the plan) ----
  // The static math above asks "what rate would HIT the date"; this projects
  // where the CURRENT measured trend actually lands. Plain language + a date —
  // never a score. Null/silent when there isn't enough scale data or no goal.
  const goalPace = guarded ? projectGoalPace({ ...p, goal_weight_lb: null }, 0) : projectGoalPace(p, lbsToLose);

  // ---- the EFFECTIVE target the surfaces read (accepted > formula) ----------
  // If the athlete has ACCEPTED an adaptive-nutrition target, that number wins over
  // the re-derived formula (closing the loop — the accepted target is persisted, not
  // recomputed each time). The formula stays the fallback AND the lean-safe floor. Protein is
  // the number in force above; where a clinician, kidneys or a deficit that is off decide, the
  // accepted one is held inside theirs (food-care.ts heldProtein). While a deficit is off, an accepted number
  // under maintenance rests at maintenance. `accepted` is null-safe.
  let accepted: any = null;
  try {
    accepted = getLatestNutritionTarget();
  } catch {
    accepted = null;
  }
  const restKcal = guarded ? rest : Math.max(KCAL_ABSOLUTE_FLOOR, holdKcal);
  // A gentle cut of their own, saved since: held to a floor, not lifted to maintenance.
  const ownFloor =
    care.deficit.own_cut_from != null
      ? Math.min(
          rest,
          Math.max(care.deficit.own_cut_floor_kcal ?? KCAL_ABSOLUTE_FLOOR, rest - FOOD_CARE_EVIDENCE.own_cut_at_most_kcal.value)
        )
      : null;
  const theirCut =
    ownFloor != null && accepted?.source === "user" && String(accepted.effective_date) >= String(care.deficit.own_cut_from);
  const inForceKcal = (kcal: number) =>
    heldKcal(care.kcal, Math.max(theirCut ? Number(ownFloor) : restKcal, Math.round(kcal)));
  const lifted =
    (guarded || care.kcal != null) &&
    accepted?.target_kcal != null &&
    inForceKcal(accepted.target_kcal) !== Math.round(accepted.target_kcal);
  const effective_target =
    accepted && accepted.target_kcal != null && !accepted.review_due
      ? {
          target_kcal: inForceKcal(accepted.target_kcal),
          protein_g: proteinPath ? proteinG : heldProtein(care.protein, accepted.protein_g),
          // A lifted calorie number no longer adds up with the split it was saved with.
          carbs_g: accepted.carbs_g != null && !lifted ? Math.round(accepted.carbs_g) : null,
          fat_g: accepted.fat_g != null && !lifted ? Math.round(accepted.fat_g) : null,
          source: "accepted" as const,
          effective_date: accepted.effective_date,
          age_days: accepted.age_days ?? 0,
          freshness: accepted.freshness ?? "fresh",
          review_due: !!accepted.review_due,
          divergence_from_formula_kcal: Math.round(
            (guarded || care.kcal ? inForceKcal(accepted.target_kcal) : Math.max(restKcal, Number(accepted.target_kcal))) -
              Number(recommended.target_intake_kcal)
          ),
        }
      : {
          target_kcal: Math.round(recommended.target_intake_kcal),
          protein_g: proteinG,
          carbs_g: null,
          fat_g: null,
          source: "formula" as const,
          effective_date: null,
          age_days: null,
          freshness: null,
          review_due: !!accepted?.review_due,
          divergence_from_formula_kcal: 0,
          expired_target:
            accepted?.review_due && accepted.target_kcal != null
              ? {
                  target_kcal: accepted.target_kcal,
                  protein_g: accepted.protein_g,
                  effective_date: accepted.effective_date,
                  age_days: accepted.age_days,
                  freshness: accepted.freshness,
                  source: accepted.source,
                }
              : null,
        };
  const effectiveMessage =
    accepted && accepted.target_kcal != null && !accepted.review_due
      ? `Active target: ~${effective_target.target_kcal} kcal a day on average${effective_target.protein_g != null ? ` with ${care.protein.bound === "limit" ? "up to " : ""}~${effective_target.protein_g} g protein` : ""}${effective_target.carbs_g != null ? `, ${effective_target.carbs_g} g carbs` : ""}${effective_target.fat_g != null ? `, and ${effective_target.fat_g} g fat` : ""}. Cairn will recheck it against your weight trend and training performance.`
      : accepted?.review_due
        ? `${message} The prior adaptive target is review-due, so it remains visible in history but no longer overrides this current read.`
        : message;

  return {
    ok: true,
    bmr: Math.round(bmr),
    bmr_source: measuredRmrQuality?.freshness === "fresh" ? "measured" : measuredWeight > 0 ? "blended" : "formula",
    bmr_formula: Math.round(formulaBmr),
    measured_rmr: measuredRmrQuality,
    measured_rmr_adjusted_for_lb: rmrAdjustment
      ? {
          original_kcal: measuredRmr?.kcal ?? rmrAdjustment.adjusted_kcal - rmrAdjustment.adjustment_kcal,
          adjusted_kcal: rmrAdjustment.adjusted_kcal,
          test_weight_lb: rmrAdjustment.test_weight_lb,
          current_weight_lb: rmrAdjustment.current_weight_lb,
          delta_lb: rmrAdjustment.delta_lb,
          test_weight_date: rmrAdjustment.test_weight_date,
        }
      : null,
    tdee,
    tdee_source,
    tdee_basis,
    tdee_confidence,
    expenditure,
    lbs_to_lose: lbsToLose,
    // The effective journey shape (v41) — drives the day-intake target framing,
    // the pace verdict, and every nutrition prompt. Additive; older consumers ignore.
    goal_mode: mode,
    safe_max_rate_lb: guarded ? null : safeMaxRate,
    leanness_rate: {
      // NOT the person's body fat: the leaner end of the one body-fat range, which the
      // pacing reads (protective by default). The body fat itself is the estimate's
      // central value, on every surface that shows one.
      planning_body_fat_pct: lossRates.body_fat_pct,
      planning_body_fat_note: "the leaner end of the body-fat range, used for pacing",
      body_fat_source: bodyFat?.source ?? null,
      reason: guarded ? "no loss pace is set" : lossRates.reason,
      safe_max_rate_lb: guarded ? null : safeMaxRate,
      lean_ideal_rate_lb: guarded ? null : leanIdealRate,
    },
    requested,
    recommended,
    message: effectiveMessage,
    formula_message: message,
    // The persisted accepted target (or null) + the EFFECTIVE target every surface
    // should read (accepted wins, formula is the fallback/floor). Additive.
    accepted_target: accepted,
    effective_target,
    // Present only when something about this person changes the numbers above (food-care.ts).
    care: care.active
      ? careOf(care, {
          rest_kcal: rest,
          own_floor_kcal: ownFloor,
          own_kcal: theirCut && !care.kcal && effective_target.target_kcal < rest ? effective_target.target_kcal : null,
        })
      : undefined,
    // Present only when protein is Cairn's own number: today's, and where it is heading.
    protein: proteinPath ? { ...proteinPath, line: proteinHeadingLine(proteinPath) } : undefined,
    // Additive (older consumers ignore): the measured-trend forecast.
    trend_lb_wk: goalPace.trend_lb_wk,
    projected_goal_date: goalPace.projected_goal_date,
    projection_text: goalPace.projection_text,
  };
}

// Project where the athlete's CURRENT measured weight trend lands their goal —
// a real forecast off the scale, not the plan's required pace. Returns the
// measured weekly trend, a projected goal date (or null), and a plain-language
// line ("at this trend, ~Aug 20 — about 3 weeks past your date"). Words + a
// date, never a number-as-score. Null-safe: too little scale data / no goal →
// quiet (trend or date null, no false precision).
export function projectGoalPace(
  p: any,
  lbsToLose: number
): {
  trend_lb_wk: number | null;
  projected_goal_date: string | null;
  projection_text: string | null;
} {
  // Measured weekly trend over the last 28 days of weigh-ins (a bit longer than
  // the 21-day weekly-stats window so a goal forecast is steadier).
  const today = localDateISO();
  const since = addDaysISO(today, -28) ?? today;
  const wpts = canonicalBodyweightSeries({ since, through: today });
  let trend: number | null = null; // lb/week (negative = losing)
  if (wpts.length >= 2) {
    const pts = wpts
      .map((w) => ({ date: String(w.date), value: Number(w.weight_lb) }))
      .filter((x) => Number.isFinite(x.value));
    const xs = pts.map((x) => Date.parse(x.date + "T00:00:00Z") / 864e5);
    if (pts.length >= 2 && xs[xs.length - 1] - xs[0] >= 4) {
      const slope = lsqSlopePerDay(pts);
      if (slope != null) trend = Math.round(slope * 7 * 100) / 100;
    }
  }
  const curW = resolvedCurrentBodyweight(p, today)?.weight_lb ?? null;
  const goalW = p?.goal_weight_lb;
  const remainingLb = goalW != null && curW != null ? Math.max(0, curW - Number(goalW)) : lbsToLose;
  // No countdown to a lower weight while a deficit is off for this person (food-care.ts).
  if (remainingLb <= 0 || curW == null || deficitOff(today)) return { trend_lb_wk: trend, projected_goal_date: null, projection_text: null };
  if (trend == null)
    return {
      trend_lb_wk: null,
      projected_goal_date: null,
      projection_text: "Not enough recent weigh-ins to project a date yet — a few more and the forecast sharpens.",
    };

  if (goalW == null) return { trend_lb_wk: trend, projected_goal_date: null, projection_text: null };

  // Not actually losing (trend flat or gaining) while there's still weight to
  // lose → no honest date; say so plainly rather than inventing one.
  if (trend >= -0.05) {
    return {
      trend_lb_wk: trend,
      projected_goal_date: null,
      projection_text:
        trend > 0.05
          ? "At your current trend you're drifting up, not down — no date to project until the trend turns."
          : "Your weight's holding steady right now — a small deficit would start moving it toward your goal.",
    };
  }

  const weeksToGoal = (curW - goalW) / Math.abs(trend);
  if (!Number.isFinite(weeksToGoal) || weeksToGoal <= 0 || weeksToGoal > 520) {
    return {
      trend_lb_wk: trend,
      projected_goal_date: null,
      projection_text: "At this trend the goal is a long way out — worth revisiting the pace.",
    };
  }
  const now = Date.now();
  const projDate = new Date(now + weeksToGoal * WEEK_MS);
  // The projected instant slides with the clock; the answer only turns over with its date
  // (as written, and as spoken in the server's zone) and with the rounded weeks beside it.
  const projected = projDate.getTime();
  sameUntil(now + nextUtcMidnight(projected) - projected, now + new Date(projected).setHours(24, 0, 0, 0) - projected);
  const projected_goal_date = projDate.toISOString().slice(0, 10);
  const niceDate = projDate.toLocaleDateString("en-US", { month: "short", day: "numeric" });

  let projection_text: string;
  if (p?.goal_date) {
    const goalDateMs = Date.parse(p.goal_date);
    if (Number.isFinite(goalDateMs)) {
      const diffWeeks = Math.round((projected - goalDateMs) / WEEK_MS);
      sameUntil(now + goalDateMs + (diffWeeks + 0.5) * WEEK_MS - projected);
      if (diffWeeks <= -1)
        projection_text = `At your current trend, ~${niceDate} — about ${Math.abs(diffWeeks)} week${Math.abs(diffWeeks) === 1 ? "" : "s"} ahead of your date.`;
      else if (diffWeeks >= 1)
        projection_text = `At your current trend, ~${niceDate} — about ${diffWeeks} week${diffWeeks === 1 ? "" : "s"} past your date.`;
      else projection_text = `At your current trend, ~${niceDate} — right around your target date.`;
    } else {
      projection_text = `At your current trend, you'd reach your goal around ${niceDate}.`;
    }
  } else {
    projection_text = `At your current trend, you'd reach your goal around ${niceDate} — no target date set, so this is just where the scale's heading.`;
  }
  return { trend_lb_wk: trend, projected_goal_date, projection_text };
}
