// The deterministic "understand what was actually logged" layer — coach-level
// reading of a session WITHOUT an agent, used by the Brief (day-read) and by the
// Lately/history surfaces. Two questions it answers, both purely from the logged
// sets:
//   1. WHAT was it? — a content-true title (so an off-plan session whose plan-day
//      name is stale, e.g. "Full Body" for what was really mobility/core, reads
//      honestly), and
//   2. HOW HARD was it? — a training-load grade (hard / moderate / easy), so a
//      light recovery session isn't counted as a stacked hard day toward "you've
//      earned rest". A genuine recovery day should BREAK the hard-day streak.
// Leaf module: imports only `db` and the runtime-free load thresholds, so it can be
// used by both sessions/activities and intelligence (which import each other) without
// a cycle.
import { db } from "../db.js";
import { withoutShadowActivities } from "./activity-shadow.js";
import {
  activityLoadFamily,
  activitySportWhere,
  canonicalEnduranceSport,
  RUN_SPORT_PATTERNS,
} from "./endurance-sports.js";
import {
  canonicalGroup,
  classifyMuscleGroup,
  exerciseIdentityKey,
  normalizeExerciseName,
  normalizedExerciseKey,
  resolveExerciseName,
} from "./exercise-canon.js";
import {
  CARDIO_GRADE,
  HARD_EFFORT,
  lengthNeedsEffortFamily,
  neverHardOnLengthFamily,
  sawSessionEffort,
} from "./heavy-load.js";
import { registeredHybridForwardProjection } from "./hybrid-forward-projection.js";
import { activeRecoveryWeekLedger } from "./recovery-week-ledger.js";
import { recoveryCycleAt } from "./recovery-cycles.js";
import type { HrModel } from "./hr-model.js";
import {
  isLongRunForAthlete,
  personalRunReadForRow,
  runLengthBars,
  usablePersonalHrModel,
  type PersonalRunRead,
  type RunLengthBars,
} from "./run-intensity.js";
import { isStatedEasyRpe } from "./stated-effort.js";
import { addDaysISO, localDateISO } from "./shared.js";
import { median } from "../lib/numbers.js";
import { copyFlat, requestMemo } from "./request-memo.js";

export type MovementBucket = "push" | "pull" | "lower" | "core" | "mobility" | "other";
export type TrainingLoad = "hard" | "moderate" | "easy";

// muscle_group → coarse bucket (the explicit signal when an exercise has one).
const MG_BUCKET: Record<string, MovementBucket> = {
  chest: "push",
  shoulders: "push",
  triceps: "push",
  delts: "push",
  "front delts": "push",
  back: "pull",
  lats: "pull",
  biceps: "pull",
  "rear delts": "pull",
  traps: "pull",
  forearms: "pull",
  legs: "lower",
  quads: "lower",
  hamstrings: "lower",
  glutes: "lower",
  calves: "lower",
  posterior: "lower",
  hips: "lower",
  adductors: "lower",
  core: "core",
  abs: "core",
  obliques: "core",
};

// Fallback classification from the exercise NAME, for the (common) case where
// muscle_group is null. Order matters — mobility/core are checked before the
// strength patterns so "Side Plank" reads as core, not a stray match.
function nameBucket(name: string): MovementBucket {
  const n = name.toLowerCase();
  if (
    /(90\s*\/\s*90|hip switch|hip opener|mobility|stretch|cat[\s-]?cow|cossack|world'?s greatest|t[\s-]?spine|thoracic|\bhalo\b|\bcars\b|opener|ankle rock|adductor rock|hip flow|wrist prep)/.test(
      n
    )
  )
    return "mobility";
  if (
    /(plank|dead\s*bug|hollow|bird\s*dog|pallof|crunch|sit[\s-]?up|leg raise|rollout|ab wheel|l[\s-]?sit|oblique|woodchop|carry|farmer)/.test(
      n
    )
  )
    return "core";
  if (
    /(squat|deadlift|lunge|hinge|\brdl\b|leg press|leg curl|leg extension|hip thrust|glute|step[\s-]?up|calf|split squat|bulgarian|nordic|good\s*morning)/.test(
      n
    )
  )
    return "lower";
  if (
    /(bench|overhead press|\bohp\b|push[\s-]?up|\bdip\b|\bfly\b|lateral raise|press|tricep|pushdown|skullcrusher|jm press)/.test(
      n
    )
  )
    return "push";
  if (/(\brow\b|pull[\s-]?up|pulldown|chin[\s-]?up|curl|face pull|\blat\b|shrug|pull[\s-]?over|rear delt)/.test(n))
    return "pull";
  return "other";
}

export function movementBucket(name: string, muscleGroup?: string | null): MovementBucket {
  const mg = (muscleGroup || "").toLowerCase().trim();
  if (mg && MG_BUCKET[mg]) return MG_BUCKET[mg];
  return nameBucket(name);
}

// A session's character from its bucket counts → a calm, plain title. Recovery
// character (core/mobility) wins when it's at least half the work, so a light
// quality session reads as "Mobility & Core", never as the strength split it was
// nominally filed under. null when there's nothing classifiable.
export function contentTitle(buckets: Partial<Record<MovementBucket, number>>): string | null {
  const core = buckets.core || 0,
    mobility = buckets.mobility || 0;
  const push = buckets.push || 0,
    pull = buckets.pull || 0,
    lower = buckets.lower || 0;
  const soft = core + mobility;
  const hard = push + pull + lower;
  if (soft === 0 && hard === 0) return null;
  if (soft > 0 && soft >= hard) {
    if (mobility > 0 && core > 0) return "Mobility & Core";
    if (core > 0) return "Core";
    return "Mobility";
  }
  const upper = push > 0 || pull > 0;
  if (upper && lower) return "Full Body";
  if (push > 0 && pull > 0) return "Upper body";
  if (push > 0) return "Push";
  if (pull > 0) return "Pull";
  if (lower > 0) return "Lower body";
  return null;
}

function bucketCounts(rows: { name: string; mg?: string | null }[]): Partial<Record<MovementBucket, number>> {
  const buckets: Partial<Record<MovementBucket, number>> = {};
  for (const r of rows) {
    const b = movementBucket(r.name, r.mg);
    buckets[b] = (buckets[b] || 0) + 1;
  }
  return buckets;
}

// The content character a plan day prescribes (from its planned movements), so a
// logged session can be compared to it WITHOUT exact name matching. null when the
// day has no classifiable strength items (e.g. a pure cardio day).
function planDayContentTitle(planDayId: number): string | null {
  const rows = db
    .prepare(
      `SELECT e.name AS name, e.muscle_group AS mg FROM plan_items pi
       JOIN exercises e ON e.id = pi.exercise_id WHERE pi.plan_day_id = ?`
    )
    .all(planDayId) as any[];
  if (!rows.length) return null;
  return contentTitle(bucketCounts(rows));
}

/** A session the athlete chose for the day rather than the plan's own pick. */
function isChosenComposition(source: string): boolean {
  return source === "athlete_override" || source === "agent_suggest";
}

// The daily COMPOSITION bound to a session — the prescription the athlete actually
// accepted for that day, which an `athlete_override` session ("Deadlift + upper-body
// catch-up") carries INSTEAD of a plan day, not alongside one. Without it a chosen
// session fell straight through to contentTitle and its done card read "Full Body".
// Prefers the active row, then the newest version, so a superseded composition still
// names the work it prescribed.
function compositionForSession(
  sessionId: number
): { title: string; items: string[]; plan_day_id: number | null; source: string } | null {
  try {
    const row = db
      .prepare(
        `SELECT title, items_json, plan_day_id, source FROM daily_session_compositions
          WHERE session_id = ?
          ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, version DESC
          LIMIT 1`
      )
      .get(sessionId) as any;
    const title = String(row?.title ?? "").trim();
    if (!title) return null;
    let items: string[] = [];
    try {
      const parsed = JSON.parse(String(row?.items_json ?? "[]"));
      if (Array.isArray(parsed)) items = parsed.map((it: any) => String(it?.exercise ?? "").trim()).filter(Boolean);
    } catch {
      items = [];
    }
    return {
      title,
      items,
      plan_day_id: row?.plan_day_id == null ? null : Number(row.plan_day_id),
      source: String(row?.source ?? ""),
    };
  } catch {
    return null;
  }
}

function storedMuscleGroup(name: string): string | null {
  const id = resolveExerciseName(name).exercise_id;
  if (id == null) return null;
  const row = db.prepare(`SELECT muscle_group FROM exercises WHERE id = ?`).get(id) as any;
  return row?.muscle_group == null ? null : String(row.muscle_group);
}

// The display title for a logged session. Keeps the linked plan-day name while
// the logged work still IS that day — either at least half its prescribed
// movements are present (a substitution or two is fine), OR the logged work is
// the same CHARACTER as the day prescribes (so logging "RDL" where the plan says
// "Romanian Deadlift" doesn't falsely rename a Lower day). Once the content has
// genuinely diverged (you swapped the whole thing out, as an off-plan
// session-suggest does), it names the session from what was actually trained.
// Falls back to the plan name, then "Session". Deterministic + null-safe.
export function deriveSessionTitle(sessionId: number, planDayId?: number | null, planDayName?: string | null): string {
  const rows = db
    .prepare(
      `SELECT DISTINCT e.name AS name, e.muscle_group AS mg
       FROM logged_sets l JOIN exercises e ON e.id = l.exercise_id
      WHERE l.session_id = ?`
    )
    .all(sessionId) as any[];
  // Nothing logged yet: the plan day, else the accepted prescription's own title —
  // a composition-only session is never a bare "Session".
  if (!rows.length) {
    const prescribed = compositionForSession(sessionId);
    if (prescribed?.items.length && isChosenComposition(prescribed.source)) return prescribed.title;
    return planDayName || (prescribed?.items.length ? prescribed.title : "") || "Session";
  }

  const loggedTitle = contentTitle(bucketCounts(rows));
  const identity = (name: unknown) => exerciseIdentityKey(String(name ?? "")) || String(name ?? "").toLowerCase();
  // What the plan day prescribes NOW, read only when a test below needs it. A
  // restructure rewrites a day in place (savePlanDay keeps the row id), so the name a
  // caller passes is the row as it reads today, not necessarily the day it was lifted from.
  let plannedRead: Set<string> | null = null;
  const planned = (): Set<string> => {
    if (plannedRead) return plannedRead;
    plannedRead =
      planDayId && planDayName
        ? new Set(
            (
              db
                .prepare(
                  `SELECT e.name AS name FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id WHERE pi.plan_day_id = ?`
                )
                .all(planDayId) as any[]
            ).map((r) => identity(r.name))
          )
        : new Set<string>();
    return plannedRead;
  };
  // The plan-day test: the logged work still IS that day — at least half its prescribed
  // movements present, or the same character (robust to renames).
  let isPlanDayRead: boolean | null = null;
  const isPlanDay = (): boolean => {
    if (isPlanDayRead != null) return isPlanDayRead;
    let still = false;
    if (planDayId && planDayName) {
      const p = planned();
      if (p.size && rows.filter((r) => p.has(identity(r.name))).length / rows.length >= 0.5) still = true;
      else still = !!loggedTitle && loggedTitle === planDayContentTitle(planDayId);
    }
    isPlanDayRead = still;
    return still;
  };

  // The session's OWN accepted prescription comes first — it names the day the
  // athlete chose, and it is the only name a composition-only session has. Held to
  // the SAME divergence test as the plan-day name below, so a composition whose work
  // was swapped out wholesale still reads content-true.
  const composition = compositionForSession(sessionId);
  // A composition built from the session's own plan day goes by that day's NAME —
  // its stored title is the focus sentence, and the strip, the Brief and the
  // Session header all say "Push", never "Shoulders, chest, triceps & core".
  const ownDay = !!planDayName && planDayId != null && composition?.plan_day_id === Number(planDayId);
  // ...but only while that day still prescribes some of what the card held. Monday's
  // "Lower" card, linked to day 1, read "Pull" once a mid-week redraw made day 1 the
  // Pull day — the frozen card's items matched the log, and the name was the row's
  // new one (2026-10-16: the strip and Horizon's week swapped Monday and Wednesday).
  const rewritten =
    ownDay && !!composition && planned().size > 0 && !composition.items.some((name) => planned().has(identity(name)));
  // A card the PLAN built (not one the athlete or a suggestion chose) for another plan
  // day than the one passed in yields to that day when the log IS that day. Otherwise
  // it still names the work it prescribed, as it always did — a session whose plan has
  // since moved on keeps its own title.
  const otherPlanDay =
    !ownDay &&
    composition?.plan_day_id != null &&
    (composition.source === "adaptive_plan" || composition.source === "manual_plan");
  if (otherPlanDay && isPlanDay()) return planDayName as string;
  // An EMPTY composition (a rest read's "Rest day", an open "choose as you go") holds
  // no prescription to measure the log against — once sets are logged, the work that
  // was done names the session, never "Rest day" over a lifted session.
  if (composition && composition.items.length && !rewritten) {
    // A session the athlete CHOSE (typed, or a suggestion they accepted) keeps its own
    // title even on its plan day — the same name today's strength line prints
    // (today-strength-line.ts ChosenSession), so the Brief and the day never disagree.
    const named = ownDay && !isChosenComposition(composition.source) ? (planDayName as string) : composition.title;
    const prescribed = new Set(composition.items.map(identity));
    const hits = rows.filter((r) => prescribed.has(identity(r.name))).length;
    if (hits / rows.length >= 0.5) return named;
    const prescribedTitle = contentTitle(
      bucketCounts(composition.items.map((name) => ({ name, mg: storedMuscleGroup(name) })))
    );
    if (loggedTitle && loggedTitle === prescribedTitle) return named;
  }

  if (isPlanDay()) return planDayName as string; // still that day

  return loggedTitle || planDayName || "Session";
}

export type RecoveryDoseClassification = "compliant" | "above-plan" | "overdose" | "unknown";

export interface RecoverySessionDose {
  session_id: number;
  plan_day_id: number | null;
  planned_working_sets: number | null;
  raw_logged_sets: number;
  canonical_working_sets: number;
  duplicate_alias_sets: number;
  volume_ratio: number | null;
  median_rir: number | null;
  near_failure_sets: number;
  max_target_load_ratio: number | null;
  classification: RecoveryDoseClassification;
  reason: string;
}

interface DoseSet {
  id: number;
  exercise_id: number;
  exercise: string;
  raw_key: string;
  canonical_key: string;
  alias_canonical_key: string | null;
  set_number: number;
  weight: number | null;
  reps: number | null;
  rir: number | null;
  duration_sec: number | null;
  note: string | null;
}

type DoseExerciseIdentity = { rawKey: string; canonicalKey: string; aliasCanonicalKey: string | null };

// Every session's dose reads its lifts' alias rows, and a request grades a few weeks of
// sessions over the same handful of lifts: one alias read per lift per request.
function doseExerciseIdentity(name: string): DoseExerciseIdentity {
  return requestMemo(`dose_exercise_identity:${name}`, () => doseExerciseIdentityRead(name), copyFlat);
}

function doseExerciseIdentityRead(name: string): DoseExerciseIdentity {
  const norm = normalizeExerciseName(name);
  const alias = norm ? (db.prepare(`SELECT canonical FROM exercise_aliases WHERE alias = ?`).get(norm) as any) : null;
  const aliasCanonicalKey = alias?.canonical ? normalizedExerciseKey(String(alias.canonical)) : null;
  return {
    rawKey: normalizedExerciseKey(name) || norm,
    canonicalKey: aliasCanonicalKey || normalizedExerciseKey(name) || norm,
    aliasCanonicalKey,
  };
}

function doseExerciseKey(name: string): string {
  return doseExerciseIdentity(name).canonicalKey;
}

function doseSignature(set: DoseSet): string {
  // The signature is only a candidate. canonicalDoseSets also requires explicit
  // Garmin import provenance plus a direct persisted alias→canonical pair before
  // collapsing cross-name rows. Identical sets on the SAME stored exercise stay.
  return [set.canonical_key, set.set_number, set.weight ?? "", set.reps ?? "", set.duration_sec ?? ""].join("|");
}

function hasProviderImportProvenance(garminJson: unknown): boolean {
  try {
    const parsed = typeof garminJson === "string" ? JSON.parse(garminJson) : garminJson;
    return !!(
      parsed &&
      typeof parsed === "object" &&
      (parsed.cairn_sets_authoritative === false ||
        (Array.isArray(parsed.imported_set_activity_ids) && parsed.imported_set_activity_ids.length > 0))
    );
  } catch {
    return false;
  }
}

function canonicalProviderPair(a: DoseSet, b: DoseSet): boolean {
  return (
    (a.alias_canonical_key != null && a.alias_canonical_key === b.raw_key) ||
    (b.alias_canonical_key != null && b.alias_canonical_key === a.raw_key)
  );
}

function canonicalDoseSets(rows: DoseSet[], providerImport: boolean): { sets: DoseSet[]; duplicates: number } {
  const kept: DoseSet[] = [];
  const seen = new Map<string, DoseSet>();
  let duplicates = 0;
  for (const row of rows) {
    const signature = doseSignature(row);
    const prior = seen.get(signature);
    if (prior != null && prior.exercise_id !== row.exercise_id && providerImport && canonicalProviderPair(prior, row)) {
      duplicates++;
      continue;
    }
    if (prior == null) seen.set(signature, row);
    kept.push(row);
  }
  return { sets: kept, duplicates };
}

function workingDoseSets(rows: DoseSet[]): DoseSet[] {
  const topByExercise = new Map<string, number>();
  for (const row of rows) {
    const weight = Number(row.weight) || 0;
    if (weight > (topByExercise.get(row.canonical_key) ?? 0)) topByExercise.set(row.canonical_key, weight);
  }
  return rows.filter((row) => {
    if (/\bwarm[ -]?up\b/i.test(String(row.note ?? ""))) return false;
    const weight = Number(row.weight) || 0;
    const top = topByExercise.get(row.canonical_key) ?? 0;
    return !(top > 0 && weight > 0 && weight < top * 0.55);
  });
}

// The reduced prescription in force on `date`: the legacy recovery-week stamp's applied
// proposal, else the running recovery overlay (recovery-cycles.ts) and the `days`
// snapshot its source proposal carries — the snapshot the shared recovery-week builder
// (recovery-week.ts recoveryWeekPlanDays) writes at the overlay's own dose. `stamped_at`
// is when it took hold, so a session created before it is never graded against it.
function recoveryPrescriptionOn(date: string): { stamped_at: string | null; parsed: any } | null {
  const ledger = activeRecoveryWeekLedger(date);
  if (ledger) return ledger;
  try {
    const cycle = recoveryCycleAt(date);
    if (!cycle || cycle.legacy || !(cycle.effective_status === "active" || cycle.effective_status === "recheck"))
      return null;
    const proposalId = Number(cycle.overlay?.source_proposal_id);
    if (!(proposalId > 0)) return null;
    const row = db
      .prepare(`SELECT parsed_json FROM plan_proposals WHERE id = ? AND status = 'applied'`)
      .get(proposalId) as { parsed_json?: string | null } | undefined;
    if (!row?.parsed_json) return null;
    return { stamped_at: cycle.created_at, parsed: JSON.parse(String(row.parsed_json)) };
  } catch {
    return null;
  }
}

// Read a strength session against the deliberately reduced plan it was linked to.
// This does not mutate or delete noisy source rows. It creates a conservative,
// canonical decision view for recovery-week coaching only; global historical
// tonnage/volume metrics retain their existing semantics.
export function recoverySessionDose(sessionId: number): RecoverySessionDose {
  // Request-memoized: the trajectory, the program state and the day reads each grade
  // the same sessions. A flat row of primitives, keyed by the session id it was given.
  if (typeof sessionId === "number")
    return requestMemo(`recovery_session_dose:${sessionId}`, () => recoverySessionDoseRead(sessionId), copyFlat);
  return recoverySessionDoseRead(sessionId);
}

function recoverySessionDoseRead(sessionId: number): RecoverySessionDose {
  const session = db
    .prepare(
      `SELECT s.id, s.date, s.created_at, s.plan_day_id, s.soreness, s.performance,
              s.joint_pain, s.garmin_json, pd.day_number
         FROM sessions s LEFT JOIN plan_days pd ON pd.id = s.plan_day_id
        WHERE s.id = ?`
    )
    .get(sessionId) as any;
  const planDayId = session?.plan_day_id == null ? null : Number(session.plan_day_id);
  const identities = new Map<string, ReturnType<typeof doseExerciseIdentity>>();
  const raw = (
    db
      .prepare(
        `SELECT ls.id, ls.exercise_id, e.name AS exercise, ls.set_number, ls.weight,
            ls.reps, ls.rir, ls.duration_sec, ls.note
       FROM logged_sets ls JOIN exercises e ON e.id = ls.exercise_id
      WHERE ls.session_id = ? ORDER BY ls.id`
      )
      .all(sessionId) as any[]
  ).map((row): DoseSet => {
    // One identity per exercise name for this pass: the lookup is a pure read and
    // nothing is written while these already-fetched rows are mapped.
    const name = String(row.exercise);
    let identity = identities.get(name);
    if (!identity) {
      identity = doseExerciseIdentity(name);
      identities.set(name, identity);
    }
    return {
      id: Number(row.id),
      exercise_id: Number(row.exercise_id),
      exercise: String(row.exercise),
      raw_key: identity.rawKey,
      canonical_key: identity.canonicalKey,
      alias_canonical_key: identity.aliasCanonicalKey,
      set_number: Number(row.set_number),
      weight: row.weight == null ? null : Number(row.weight),
      reps: row.reps == null ? null : Number(row.reps),
      rir: row.rir == null ? null : Number(row.rir),
      duration_sec: row.duration_sec == null ? null : Number(row.duration_sec),
      note: row.note == null ? null : String(row.note),
    };
  });
  const canonical = canonicalDoseSets(raw, hasProviderImportProvenance(session?.garmin_json));
  const working = workingDoseSets(canonical.sets);
  const ledger = session?.date ? recoveryPrescriptionOn(String(session.date)) : null;
  const createdAt = String(session?.created_at ?? "")
    .replace("T", " ")
    .slice(0, 19);
  const stampedAt = String(ledger?.stamped_at ?? "")
    .replace("T", " ")
    .slice(0, 19);
  const predatesSnapshot = !!(ledger && createdAt && stampedAt && createdAt < stampedAt);
  const snapshotDays = !predatesSnapshot && Array.isArray(ledger?.parsed?.days) ? ledger.parsed.days : [];
  const snapshotDay = snapshotDays.find((day: any) => Number(day?.day_number) === Number(session?.day_number));
  const planned = Array.isArray(snapshotDay?.items)
    ? snapshotDay.items.filter((item: any) => String(item?.kind ?? "strength").toLowerCase() !== "cardio")
    : [];
  const plannedSets = snapshotDay
    ? planned.reduce((sum: number, row: any) => sum + Math.max(0, Number(row?.sets) || 0), 0)
    : null;
  const targetByKey = new Map<string, number>();
  for (const row of planned) {
    const target = Number(row.target_weight);
    if (row.exercise && target > 0) targetByKey.set(doseExerciseKey(String(row.exercise)), target);
  }
  const rirs = working
    .map((row) => row.rir)
    .filter((value): value is number => value != null && Number.isFinite(value));
  const medRir = median(rirs);
  const nearFailure = rirs.filter((rir) => rir <= 2).length;
  const targetRatios = working
    .map((row) => {
      const target = targetByKey.get(row.canonical_key);
      const weight = Number(row.weight);
      return target && weight > 0 ? weight / target : null;
    })
    .filter((value): value is number => value != null && Number.isFinite(value));
  const maxTargetRatio = targetRatios.length ? Math.max(...targetRatios) : null;
  const canonicalSets = working.length;
  const volumeRatio = plannedSets && plannedSets > 0 ? Math.round((canonicalSets / plannedSets) * 100) / 100 : null;

  let classification: RecoveryDoseClassification = "unknown";
  let reason = "No linked strength-plan dose is available, so the session keeps its ordinary load grade.";
  if (plannedSets != null && plannedSets > 0) {
    const compliantLimit = Math.min(plannedSets + 2, Math.ceil(plannedSets * 1.25));
    const overdoseLimit = Math.max(plannedSets + 2, Math.ceil(plannedSets * 1.5));
    const hardEffort = nearFailure >= Math.max(2, Math.ceil(Math.max(1, canonicalSets) * 0.25));
    const loadOverrun =
      (maxTargetRatio != null && maxTargetRatio > 1.3) || targetRatios.filter((ratio) => ratio > 1.15).length >= 2;
    const poorFeedback =
      (session?.performance != null && Number(session.performance) <= 2) ||
      (session?.soreness != null && Number(session.soreness) >= 4) ||
      !!String(session?.joint_pain ?? "").trim();
    if (canonicalSets >= overdoseLimit || hardEffort || loadOverrun) {
      classification = "overdose";
      reason =
        canonicalSets >= overdoseLimit
          ? `${canonicalSets} canonical working sets materially exceeded the ${plannedSets}-set recovery dose.`
          : hardEffort
            ? "Too much of the recovery session was taken near failure."
            : "Logged load materially exceeded the reduced session targets.";
    } else if (canonicalSets <= compliantLimit && !poorFeedback) {
      classification = "compliant";
      reason = `${canonicalSets} canonical working sets stayed within the ${plannedSets}-set recovery prescription.`;
    } else {
      classification = "above-plan";
      reason = poorFeedback
        ? "The reduced volume landed with a poor recovery/performance signal, so it still counts as loading."
        : `${canonicalSets} canonical working sets ran above the ${plannedSets}-set recovery prescription.`;
    }
  }

  return {
    session_id: Number(sessionId),
    plan_day_id: planDayId,
    planned_working_sets: plannedSets,
    raw_logged_sets: raw.length,
    canonical_working_sets: canonicalSets,
    duplicate_alias_sets: canonical.duplicates,
    volume_ratio: volumeRatio,
    median_rir: medRir,
    near_failure_sets: nearFailure,
    max_target_load_ratio: maxTargetRatio == null ? null : Math.round(maxTargetRatio * 100) / 100,
    classification,
    reason,
  };
}

// How hard was this STRENGTH session? Read tonnage + how close to failure the
// working sets were taken (RIR). A mobility/recovery session — no real external
// load and easy effort — grades 'easy' and therefore does NOT extend an
// earned-rest streak. A genuinely hard bodyweight/calisthenics session (several
// near-failure sets) still grades up despite zero tonnage. Null-safe → 'easy'
// when there's nothing logged.
export function sessionLoad(sessionId: number, opts: { recoveryWeekActive?: boolean } = {}): TrainingLoad {
  const sets = db
    .prepare(`SELECT weight, reps, duration_sec, rir FROM logged_sets WHERE session_id = ?`)
    .all(sessionId) as any[];
  if (!sets.length) return "easy";
  const tonnage = sets.reduce(
    (t, s) => t + (Number(s.weight) > 0 && Number(s.reps) > 0 ? Number(s.weight) * Number(s.reps) : 0),
    0
  );
  const rirs = sets
    .map((s) => s.rir)
    .filter((r) => r != null)
    .map(Number);
  const medRir = median(rirs);
  const nearFailure = sets.filter((s) => s.rir != null && Number(s.rir) <= 3).length;
  const hardLoadedSets = sets.filter(
    (s) => s.rir != null && Number(s.rir) <= 3 && Number(s.weight) > 0 && Number(s.reps) > 0
  ).length;

  if (opts.recoveryWeekActive) {
    const dose = recoverySessionDose(sessionId);
    if (dose.classification === "compliant") return "easy";
    if (dose.classification === "overdose" || dose.classification === "above-plan") {
      if (tonnage < 3000 && nearFailure < 3) return "moderate";
    }
  }

  // Recovery/mobility: no meaningful load and nothing taken near failure.
  if (tonnage < 1000 && nearFailure === 0 && (medRir == null || medRir >= 6)) return "easy";
  // Hard: real volume taken near failure, OR a hard calisthenics session.
  if (tonnage >= 6000 && hardLoadedSets >= 3) return "hard";
  if (nearFailure >= 4 && sets.length >= 6) return "hard";
  if (tonnage >= 3000 || nearFailure >= 3) return "moderate";
  return "easy";
}

const LOAD_RANK: Record<TrainingLoad, number> = { easy: 1, moderate: 2, hard: 3 };

// One cardio effort's load, by duration/distance. Walks/hikes are easy unless
// genuinely long; runs/rides/swims grade by how much was covered. null when
// there's no duration AND no distance to judge.
//
// A run's INTENSITY comes from the athlete, never the watch (run-intensity.ts): a run
// stated easy (rpe ≤ 4) skips the intensity arm, and a run with heart rate and a usable
// personal model is graded by it — hard when it reads hard there, moderate when its
// average sat above the easy line — instead of by training effect or te_label. The
// duration/distance arms below stand for every effort: a long run still loads.
// `personal` is that read when the caller has one; otherwise the row's own fields decide.
export function cardioEffort(
  a: {
    type?: string | null;
    raw_text?: string | null;
    duration_min?: number | null;
    distance_km?: number | null;
    training_effect?: number | null;
    aerobic_te?: number | null;
    anaerobic_te?: number | null;
    te_label?: string | null;
    rpe?: number | null;
  },
  personal?: PersonalRunRead | null,
  runLength?: { bars: RunLengthBars; date: string } | null
): TrainingLoad | null {
  const type = String(a.type || "").toLowerCase();
  const dur = a.duration_min != null ? Number(a.duration_min) : null;
  const dist = a.distance_km != null ? Number(a.distance_km) : null;
  if (dur == null && dist == null) return null;
  // The load family (endurance-sports.activityLoadFamily): a walk, and an activity of
  // no known sport (fishing, bouldering, whatever Garmin adds), take the walk/hike
  // length bars — moderate when genuinely long, never hard on length alone. Paddle,
  // court and snow sports take the generic bars below.
  const family = activityLoadFamily(type, a.raw_text).family;
  const walkBarsOnly =
    (dur != null && dur >= CARDIO_GRADE.walkHikeModerateMin) || (dist != null && dist >= CARDIO_GRADE.walkHikeModerateKm)
      ? "moderate"
      : "easy";
  if (/walk|hike/.test(type) || family === "walk") return walkBarsOnly;
  const lengthOnly = family === "whole_body";
  if (isStatedEasyRpe(a.rpe)) {
    // Their word on the intensity; only the length below still speaks.
  } else if (personal) {
    if (personal.hard) return "hard";
    if (personal.effort !== "easy") return "moderate";
  } else {
    const trainingEffect = Math.max(
      Number(a.training_effect) || 0,
      Number(a.aerobic_te) || 0,
      Number(a.anaerobic_te) || 0
    );
    const label = String(a.te_label || "").toLowerCase();
    if (trainingEffect >= 4 || /\b(?:vo2(?:[\s_-]*max)?|maximal|anaerobic|sprint|interval|threshold)\b/.test(label))
      return "hard";
    if (trainingEffect >= 3 || /\btempo\b/.test(label)) return "moderate";
  }
  if (lengthOnly) return walkBarsOnly;
  // Climbing: an ordinary session is moderate, and its length alone never makes it hard.
  if (neverHardOnLengthFamily(family))
    return dur != null && dur >= CARDIO_GRADE.moderateMin ? "moderate" : "easy";
  // A run is hard on its length only when it is clearly past HIS ordinary run
  // (runLengthBars: never easier than the fixed bar, his long-run day kept long).
  if (
    runLength
      ? isLongRunForAthlete(runLength.bars, { date: runLength.date, minutes: dur, km: dist })
      : (dur != null && dur >= CARDIO_GRADE.hardMin) || (dist != null && dist >= CARDIO_GRADE.hardKm)
  )
    return "hard";
  if ((dur != null && dur >= CARDIO_GRADE.moderateMin) || (dist != null && dist >= CARDIO_GRADE.moderateKm))
    return "moderate";
  return "easy";
}

// The day's overall training load — the harder of its strength session(s) and
// (for an endurance/hybrid athlete) its cardio. 'none' when nothing was logged.
// This is what makes the earned-rest count intensity-aware: only 'hard'/'moderate'
// days are "loading" days that stack toward a rest read.
export function dayLoad(
  date: string,
  opts: {
    countsCardio: boolean;
    recoveryWeekActive?: boolean;
    // Activities left out of the grade — the stated week's own dose executed as planned
    // (read-adherence.ts `dayTrainingTruth`), so the day can be asked how it graded on
    // everything ELSE. Absent: every activity grades, exactly as before.
    excludeActivityIds?: ReadonlySet<number>;
  }
): TrainingLoad | "none" {
  let best: TrainingLoad | null = null;
  const bump = (l: TrainingLoad | null) => {
    if (l && (!best || LOAD_RANK[l] > LOAD_RANK[best])) best = l;
  };
  for (const r of db
    .prepare(`SELECT DISTINCT s.id AS id FROM sessions s JOIN logged_sets l ON l.session_id = s.id WHERE s.date = ?`)
    .all(date) as any[]) {
    bump(sessionLoad(r.id, { recoveryWeekActive: opts.recoveryWeekActive }));
  }
  if (opts.countsCardio) {
    // A hand-logged shadow of a synced effort is one cardio outing, not two grades
    // to take the best of — filtered here even though bump() is a max, so a
    // shadow can never contribute a grade of its own.
    const rows = db
      .prepare(
        `SELECT a.id AS id, a.date, a.source, a.external_id, a.type, a.duration_min, a.distance_km, a.rpe, a.raw_text,
              MAX(ga.training_effect) AS training_effect,
              MAX(ga.aerobic_te) AS aerobic_te,
              MAX(ga.anaerobic_te) AS anaerobic_te,
              MAX(ga.te_label) AS te_label,
              MAX(ga.avg_hr) AS avg_hr,
              MAX(COALESCE(ga.moving_min, ga.duration_min)) AS hr_minutes,
              MAX(ga.name) AS g_name,
              MAX(ga.hr_zones_json) AS zones,
              MAX(ga.structure_json) AS structure,
              MAX(ga.laps_json) AS laps
         FROM activities a LEFT JOIN garmin_activities ga ON ga.activity_id = a.id
        WHERE a.date = ?
        GROUP BY a.id`
      )
      .all(date) as any[];
    let model: HrModel | null | undefined;
    const personalModel = (): HrModel | null => (model === undefined ? (model = usablePersonalHrModel(date)) : model);
    let bars: RunLengthBars | undefined;
    for (const a of withoutShadowActivities(rows)) {
      if (opts.excludeActivityIds?.has(Number(a.id))) continue;
      const isRun = canonicalEnduranceSport(a.type).key === "run";
      if (isRun && !bars) bars = runLengthBars(date, { min: CARDIO_GRADE.hardMin, km: CARDIO_GRADE.hardKm });
      bump(
        cardioEffort(
          a,
          isStatedEasyRpe(a.rpe) ? null : personalRunReadForRow(a, personalModel),
          isRun && bars ? { bars, date } : null
        )
      );
    }
  }
  return best ?? "none";
}

// ---------- genuinely HARD cardio (discipline-independent earned-rest) ----------
// The earned-rest / consecutive-training-days read only counts an athlete's cardio
// when their discipline is endurance/hybrid (dayLoad's `countsCardio`). But a
// strength-primary lifter's genuinely HARD run or hike still loads recovery — so it
// must count toward those reads REGARDLESS of discipline, or a hard morning run is
// invisible and the Brief keeps stacking sessions on top of real fatigue.
//
// "Hard" is deterministic + simple: a cardio day qualifies when ANY effort that day is
//   (a) carries a hard training-effect (aerobic/anaerobic TE ≥ 4) or a hard te_label
//       (tempo / threshold / VO2 / interval / anaerobic), OR
//   (b) has meaningful time at Z4+ (threshold and above) ≥ HARD_CARDIO_Z4_SEC seconds, OR
//   (c) has a Garmin training_load clearly above the athlete's recent cardio median, OR
//   (d) is a SUSTAINED effort — but the duration bar is SPORT-AWARE: a genuine endurance
//       session (run/ride/swim/row) loads at ≥ HARD_CARDIO_MIN (40 min), while a walk/hike
//       (or an unknown "other" type) needs a much longer effort (CARDIO_GRADE.walkHikeModerateMin,
//       ~90 min) — so this athlete's ~43-min EASY hikes never grade as loading days, but a
//       long ruck with no wearable data still does. Intensity (a-c) qualifies any type.
// An easy stroll (short + low-intensity) clears none of these, so it never counts.
// Null-safe → false when there is no cardio that day. Reads activities ⨝ garmin_activities
// (strength is modeled as a session, never an activities row — same source dayLoad reads).
// Every one of these knobs now lives in heavy-load.HARD_EFFORT, which the
// per-muscle reader consumes too — they were duplicated literals that had already
// drifted apart. Aliased here so the reading of hardCardioDay below stays plain.
const HARD_CARDIO_MIN = HARD_EFFORT.sustainedMin; // minutes for a genuine endurance session (run/ride/swim/row); walk/hike use CARDIO_GRADE.walkHikeModerateMin
const HARD_CARDIO_Z4_SEC = HARD_EFFORT.z4Seconds; // ≥ 4 min at threshold+ (Z4/Z5) is real intensity
const HARD_CARDIO_LOAD_MULT = HARD_EFFORT.loadMedianMultiple; // training_load ≥ 1.5× the recent cardio median reads hard
const HARD_CARDIO_LABEL = HARD_EFFORT.label;

// The median Garmin training_load across the athlete's recent CARDIO efforts (the
// activities ⨝ garmin join excludes strength, which has no activities row). null when
// there aren't enough loads to form a stable baseline.
export function recentCardioLoadMedian(asOf: string, days = 42): number | null {
  const since = new Date(new Date(asOf + "T00:00:00Z").getTime() - Math.max(1, days) * 864e5)
    .toISOString()
    .slice(0, 10);
  let rows: any[] = [];
  try {
    rows = db
      .prepare(
        `SELECT g.training_load AS load FROM garmin_activities g JOIN activities a ON a.id = g.activity_id
          WHERE a.date >= ? AND a.date <= ? AND g.training_load IS NOT NULL AND g.training_load > 0`
      )
      .all(since, asOf) as any[];
  } catch {
    return null;
  }
  const loads = rows.map((r) => Number(r.load)).filter((v) => Number.isFinite(v) && v > 0);
  return loads.length >= 3 ? median(loads) : null;
}

export function hardCardioDay(date: string, loadMedian?: number | null): boolean {
  return hardCardioDayCore(date, loadMedian, false);
}

// The same question asked with bar (d) — the duration bar — removed: did the day's
// cardio grade hard on INTENSITY EVIDENCE (a-c) alone? A routine 45-minute easy Z2
// jog clears (d) on duration and nothing else, which is correct for the callers that
// ask "was yesterday a loading day" (streaks, corroboration — an easy run still costs
// something), and wrong for the one caller that asks "did this day HARM them":
// grading every ordinary run as harm would mean the override-softening ladders never
// activate for a regular runner. `hardCardioDay` itself is deliberately unchanged —
// only `harmEvidenceOnDay` (src/repo/brain/read-adherence.ts) takes this stricter
// reading, and the next-morning physiology arm there still catches an easy-LOOKING
// run the body disagreed with.
//
// `opts.sport: "run"` narrows the question to the day's RUNS (a hard ride or hike that
// day is not asked about): the running-capacity read (run-capacity.ts) asks it that way.
export function hardCardioDayIntense(
  date: string,
  loadMedian?: number | null,
  opts?: { sport?: "run" }
): boolean {
  return hardCardioDayCore(date, loadMedian, true, opts?.sport ?? null);
}

function hardCardioDayCore(
  date: string,
  loadMedian: number | null | undefined,
  intensityOnly: boolean,
  onlySport: "run" | null = null
): boolean {
  let rows: any[] = [];
  try {
    rows = db
      .prepare(
        `SELECT a.date AS date, a.source AS source, a.external_id AS external_id,
                a.type AS type, a.duration_min AS duration_min, a.distance_km AS distance_km, a.rpe AS rpe,
                a.raw_text AS raw_text, g.name AS g_name, g.avg_hr AS avg_hr,
                COALESCE(g.moving_min, g.duration_min, a.duration_min) AS hr_minutes,
                g.aerobic_te AS aerobic_te, g.anaerobic_te AS anaerobic_te,
                g.te_label AS te_label, g.training_load AS load, g.hr_zones_json AS zones,
                g.structure_json AS structure, g.laps_json AS laps
           FROM activities a LEFT JOIN garmin_activities g ON g.activity_id = a.id
          WHERE a.date = ?`
      )
      .all(date) as any[];
  } catch {
    return false;
  }
  // A hand-logged shadow of a synced effort must not vote for "hard" alongside it.
  rows = withoutShadowActivities(rows);
  if (onlySport) rows = rows.filter((r) => canonicalEnduranceSport(r.type).key === onlySport);
  if (!rows.length) return false;
  const median = loadMedian === undefined ? recentCardioLoadMedian(date) : loadMedian;
  // A RUN with heart rate is graded by the personal model, never the watch's effect,
  // label, zones or load (run-intensity.ts). The model is read once, and only when a
  // run with heart rate is there to judge.
  let model: HrModel | null | undefined;
  const personalModel = (): HrModel | null => (model === undefined ? (model = usablePersonalHrModel(date)) : model);
  let sustainedRunBars: RunLengthBars | undefined;
  for (const r of rows) {
    // Zones are read once: the intensity bars below, and the duration bar, which
    // asks whether a paddle, court or snow session showed any effort at all.
    let z4 = 0;
    try {
      const z = r.zones ? JSON.parse(r.zones) : null;
      if (Array.isArray(z))
        for (const it of z) if (Number(it?.zone) >= 4) z4 += Number(it?.secs ?? it?.seconds ?? 0) || 0;
    } catch {
      /* malformed zone blob → ignore */
    }
    // The athlete SAID it was easy (a stated effort in the talk-test band): the
    // watch's intensity bars do not get to overrule them. Only (d), the plain
    // duration bar, still reads the day as loading — a long easy run still costs
    // something. The next morning's physiology is asked separately by the harm read
    // and still outranks the statement (stated-effort.ts).
    const personal = isStatedEasyRpe(r.rpe) ? null : personalRunReadForRow(r, personalModel);
    if (personal?.hard) return true;
    if (personal == null && !isStatedEasyRpe(r.rpe)) {
      // (a-c) intensity qualifies ANY activity type (a hard hike is still hard) — for
      // every effort the personal model cannot judge (below).
      const te = Math.max(Number(r.aerobic_te) || 0, Number(r.anaerobic_te) || 0);
      const label = String(r.te_label || "").toLowerCase();
      if (te >= HARD_EFFORT.dayGradeTe || HARD_CARDIO_LABEL.test(label)) return true;
      if (z4 >= HARD_CARDIO_Z4_SEC) return true;
      const load = r.load != null ? Number(r.load) : null;
      if (load != null && median != null && median > 0 && load >= median * HARD_CARDIO_LOAD_MULT) return true;
    }
    if (intensityOnly) continue;
    // (d) SPORT-AWARE duration bar: a run/ride/swim/row loads at ≥ 40 min; a walk/hike
    // or ski needs a much longer effort (~90 min) so an easy hike of ~40 min never
    // grades as a loading day. Distance is deliberately not a trigger.
    // A RUN's bar is his own (runLengthBars: 1.5× his six-week median run, never under
    // the 40 minutes, capped; his long-run-day run stays loading): for a runner whose
    // ordinary run is ~40 minutes, every run was a loading day.
    // Paddle, court and snow take the short bar only when the session showed effort
    // (sawSessionEffort: aerobic TE, time in Z4/Z5, a training load, or a non-easy
    // RPE — a watch TE still counts when the athlete called it easy). Length alone
    // uses the walk bar. An unknown sport (`whole_body`) is never hard on length;
    // intensity above already had its say.
    const dur = r.duration_min != null ? Number(r.duration_min) : null;
    if (dur == null) continue;
    const sport = canonicalEnduranceSport(r.type).key;
    if (sport === "run") {
      if (!sustainedRunBars) sustainedRunBars = runLengthBars(date, { min: HARD_CARDIO_MIN, km: Number.POSITIVE_INFINITY });
      if (isLongRunForAthlete(sustainedRunBars, { date, minutes: dur, km: r.distance_km != null ? Number(r.distance_km) : null }))
        return true;
      continue;
    }
    const family = activityLoadFamily(r.type, r.raw_text).family;
    if (neverHardOnLengthFamily(family)) continue;
    const sessionEffort = sawSessionEffort({
      aerobicTe: r.aerobic_te,
      zones45Sec: z4,
      trainingLoad: r.load,
      rpe: r.rpe,
    });
    const shortBar =
      sport === "ride" || sport === "swim" || sport === "row" || (lengthNeedsEffortFamily(family) && sessionEffort);
    if (dur >= (shortBar ? HARD_CARDIO_MIN : CARDIO_GRADE.walkHikeModerateMin)) return true;
  }
  return false;
}

// ---------- the longest run they have ever done (lately) ----------
//
// `hardCardioDay` deliberately ignores distance, and the weekly-mileage spike is a
// WEEK-shaped argument. Between them sits the thing neither can see: ONE run that
// is further than anything this athlete has done in months. That is a novel
// stimulus by definition — the body has no recent adaptation to it — and the day
// after it is not an ordinary day.
//
// The signal is deliberately narrow. It says one thing about one run, it is a
// CAVEAT-grade fact (it biases the next day toward easy/rest and keeps another run
// off it), and it never brakes anything on its own.
export const LONGEST_RUN_LOOKBACK_DAYS = 90;
// A run does not have to BEAT the previous longest to be novel — matching it is the
// same stimulus, and a GPS track is not precise enough to make 9.83 km meaningfully
// different from 9.85. The tolerance is small enough that an ordinary weekly long
// run never trips it.
export const LONGEST_RUN_TOLERANCE_KM = 0.25;
// Below this many prior runs in the window there is no "longest" to be — the first
// three runs after a layoff are all personal bests and none of them are news.
export const LONGEST_RUN_MIN_PRIOR_RUNS = 3;

export interface LongestRunNovelty {
  date: string;
  distance_km: number;
  // The longest run in the window BEFORE this one — what makes today's a first.
  previous_longest_km: number;
  prior_runs: number;
  lookback_days: number;
}

// Was the longest run on `date` at least as long as anything in the trailing
// window before it? Null when there is no run that day, no distance recorded, or
// too thin a history to call anything a first. Null-safe; never throws.
export function longestRunNovelty(date: string, lookbackDays = LONGEST_RUN_LOOKBACK_DAYS): LongestRunNovelty | null {
  return requestMemo(
    `longest_run_novelty:${date}:${lookbackDays}`,
    () => longestRunNoveltyRead(date, lookbackDays),
    copyFlat
  );
}

function longestRunNoveltyRead(date: string, lookbackDays: number): LongestRunNovelty | null {
  try {
    const runSport = activitySportWhere("activities", RUN_SPORT_PATTERNS);
    const today = db
      .prepare(
        `SELECT MAX(distance_km) AS km FROM activities
          WHERE date = ? AND distance_km IS NOT NULL AND distance_km > 0 AND (${runSport.sql})`
      )
      .get(date, ...runSport.params) as any;
    const km = Number(today?.km);
    if (!Number.isFinite(km) || km <= 0) return null;
    const from = addDaysISO(date, -Math.max(1, lookbackDays));
    const to = addDaysISO(date, -1);
    if (!from || !to) return null;
    // A hand-logged shadow of a synced run is one prior run, not two — counted raw,
    // it inflates `prior_runs` and can falsely clear LONGEST_RUN_MIN_PRIOR_RUNS.
    const priorRows = withoutShadowActivities(
      db
        .prepare(
          `SELECT date, type, source, external_id, distance_km, duration_min FROM activities
            WHERE date >= ? AND date <= ? AND distance_km IS NOT NULL AND distance_km > 0 AND (${runSport.sql})`
        )
        .all(from, to, ...runSport.params) as any[]
    );
    const priorRuns = priorRows.length;
    const priorLongest = priorRows.reduce((max, r) => Math.max(max, Number(r.distance_km) || 0), 0);
    if (!Number.isFinite(priorRuns) || priorRuns < LONGEST_RUN_MIN_PRIOR_RUNS) return null;
    if (!Number.isFinite(priorLongest) || priorLongest <= 0) return null;
    if (km < priorLongest - LONGEST_RUN_TOLERANCE_KM) return null;
    return {
      date,
      distance_km: Math.round(km * 100) / 100,
      previous_longest_km: Math.round(priorLongest * 100) / 100,
      prior_runs: priorRuns,
      lookback_days: lookbackDays,
    };
  } catch {
    return null;
  }
}

// Is this template day nothing but cardio? A "Run" day in the week template has no
// strength items at all, which is exactly the day that must not be opened on the
// morning after a hard run — opening it is how a softening ladder stacks runs. A day
// carrying any strength item is not this shape: its strength half is already gated
// by the muscle model. Null-safe → false when there is no such plan day.
export function planDayIsCardioOnly(dayNumber: number | null | undefined): boolean {
  if (dayNumber == null || !Number.isFinite(Number(dayNumber))) return false;
  let rows: any[] = [];
  try {
    rows = db
      .prepare(
        `SELECT pi.kind AS kind FROM plan_days pd
           JOIN plan_items pi ON pi.plan_day_id = pd.id
          WHERE pd.day_number = ?`
      )
      .all(Number(dayNumber)) as any[];
  } catch {
    return false;
  }
  if (!rows.length) return false;
  let cardio = 0;
  for (const r of rows) {
    if (String(r?.kind ?? "").toLowerCase() === "cardio") cardio++;
    else return false;
  }
  return cardio > 0;
}

// ---------- hybrid interference/synergy: runner + lifter sequencing ----------
// A concurrent runner+lifter loads the SAME legs from two directions (a hard run and a
// heavy squat day compete for the same recovery). These deterministic, cheap, null-safe
// reads let the session prompt + Brief SEQUENCE the two: keep lower-body loading moderate
// the day after hard cardio, protect the legs before a quality/long run, and treat a
// same-day double as ONE stimulus. Every field comes from logged activities + the stored
// plan — never subjective input (which this athlete rarely supplies). Suggestions, never
// gates; no scores.

// Lower-body groups that make a plan day a genuine "heavy lower" (squat/hinge) day. Calves
// are excluded — a calf-raise day is not a leg day that gates a run.
const HEAVY_LOWER_GROUPS: ReadonlySet<string> = new Set(["quads", "hamstrings", "glutes"]);

export interface PlanDayGroups {
  day_number: number;
  /** The day's stored name ("Push", "Lower A") — what the athlete sees on the card. */
  name: string | null;
  focus: string | null;
  groups: string[]; // canonical strength muscle groups (cardio items ignored)
  heavy_lower: boolean;
  // Always 'training' now: plan days hold strength only and a rest day is a calendar
  // weekday (migration 110). Kept so every reader of this shape still type-checks.
  day_type: "training" | "rest";
}

// Each plan day's strength muscle groups, classified against the canon (cardio items are
// ignored — a run item never makes a day "lower"). Deterministic; [] when there's no plan.
// Mirrors plan-selection's per-day grouping but lives HERE so run-progression can reach it
// without an import cycle (plan-selection → progression → run-progression).
export function planDayStrengthGroups(): PlanDayGroups[] {
  let rows: any[] = [];
  try {
    rows = db
      .prepare(
        `SELECT pd.day_number AS day_number, pd.name AS name, pd.focus AS focus,
                e.name AS exercise, e.muscle_group AS muscle_group
           FROM plan_days pd
           LEFT JOIN plan_items pi ON pi.plan_day_id = pd.id AND COALESCE(pi.kind, 'strength') != 'cardio'
           LEFT JOIN exercises e ON e.id = pi.exercise_id
          WHERE COALESCE(pd.day_type, 'training') != 'rest'
          ORDER BY pd.day_number, pi.position`
      )
      .all() as any[];
  } catch {
    return [];
  }
  const map = new Map<number, PlanDayGroups>();
  for (const r of rows) {
    const dn = Number(r.day_number);
    if (!Number.isFinite(dn)) continue;
    const cur = map.get(dn) ?? {
      day_number: dn,
      name: r.name == null ? null : String(r.name),
      focus: r.focus == null ? null : String(r.focus),
      groups: [],
      heavy_lower: false,
      day_type: "training" as const,
    };
    const exercise = r.exercise == null ? "" : String(r.exercise).trim();
    if (exercise) {
      const group = canonicalGroup(r.muscle_group) ?? classifyMuscleGroup(exercise);
      if (group && group !== "mobility" && !cur.groups.includes(group)) cur.groups.push(group);
    }
    map.set(dn, cur);
  }
  const out = [...map.values()].sort((a, b) => a.day_number - b.day_number);
  for (const d of out) d.heavy_lower = d.groups.some((g) => HEAVY_LOWER_GROUPS.has(g));
  return out;
}

// The plan day_numbers that are genuine heavy-lower (squat/hinge) days. PLAN day
// numbers, not weekdays — the run engine reads weekday slots instead
// (plan-selection's heavyLowerWeekdaySlots, which lays these onto the lifting week).
export function lowerBodyPlanDayNumbers(): Set<number> {
  const set = new Set<number>();
  for (const d of planDayStrengthGroups()) if (d.heavy_lower) set.add(d.day_number);
  return set;
}

// Lower-body work that carries a genuine systemic ask — the squat/hinge/lunge family,
// as opposed to an isolation curl/extension that shares the same muscle group. Matched
// over the NORMALIZED name (the same treatment cut-quality's compound gate uses), and
// deliberately narrow: this decides which lower day reads as the week's HEAVIEST, and a
// generous pattern would let a leg-extension day outrank a squat day on set count alone.
const LOWER_COMPOUND_PATTERN =
  /\b(squat|deadlift|rdl|romanian|good ?morning|lunge|split squat|bulgarian|step[- ]?up|leg press|hack|hip thrust|glute bridge|trap bar|clean|snatch)\b/;

// How heavy a plan day's lower-body work actually is, per day, so the week's HEAVIEST
// lower day can be named rather than guessed. Three measures rather than one score,
// because a plan can be fully loaded, partly loaded, or carry no target loads at all,
// and each of those has a different honest answer to "which day is the big one":
//   tonnage       — sets x mid-reps x planned load over the heavy-lower items. The real
//                   answer whenever the plan carries target loads. 0 for a bodyweight or
//                   assisted prescription (negative weight = assist; see CLAUDE.md).
//   compound_sets — sets of squat/hinge/lunge work. What ranks a plan whose loads were
//                   never filled in, and what keeps a high-rep isolation day from
//                   outranking a low-rep barbell day.
//   sets          — every heavy-lower set, the last resort.
// This is an ordering, never a number shown to anyone.
export interface HeavyLowerDayLoad {
  day_number: number;
  name: string;
  focus: string | null;
  tonnage: number;
  compound_sets: number;
  sets: number;
}

// The plan's heavy-lower (squat/hinge) days, heaviest first. Ties are left adjacent in
// day order, so a caller asking for "the top day" can see when two days are genuinely
// equal instead of being handed an arbitrary winner. [] when there's no plan.
export function heavyLowerDayLoads(): HeavyLowerDayLoad[] {
  const heavy = lowerBodyPlanDayNumbers();
  if (!heavy.size) return [];
  let rows: any[] = [];
  try {
    rows = db
      .prepare(
        `SELECT pd.day_number AS day_number, pd.name AS name, pd.focus AS focus,
                pi.sets AS sets, pi.rep_low AS rep_low, pi.rep_high AS rep_high,
                pi.target_weight AS target_weight,
                e.name AS exercise, e.muscle_group AS muscle_group
           FROM plan_days pd
           LEFT JOIN plan_items pi ON pi.plan_day_id = pd.id AND COALESCE(pi.kind, 'strength') != 'cardio'
           LEFT JOIN exercises e ON e.id = pi.exercise_id
          WHERE COALESCE(pd.day_type, 'training') != 'rest'
          ORDER BY pd.day_number, pi.position`
      )
      .all() as any[];
  } catch {
    return [];
  }
  const map = new Map<number, HeavyLowerDayLoad>();
  for (const r of rows) {
    const dn = Number(r.day_number);
    if (!Number.isFinite(dn) || !heavy.has(dn)) continue;
    const cur =
      map.get(dn) ??
      ({
        day_number: dn,
        name: String(r.name ?? "").trim(),
        focus: r.focus == null ? null : String(r.focus),
        tonnage: 0,
        compound_sets: 0,
        sets: 0,
      } satisfies HeavyLowerDayLoad);
    map.set(dn, cur);
    const exercise = r.exercise == null ? "" : String(r.exercise).trim();
    if (!exercise) continue;
    const group = canonicalGroup(r.muscle_group) ?? classifyMuscleGroup(exercise);
    if (!group || !HEAVY_LOWER_GROUPS.has(group)) continue;
    const sets = Number(r.sets);
    if (!Number.isFinite(sets) || sets <= 0) continue;
    const low = Number(r.rep_low);
    const high = Number(r.rep_high);
    const reps =
      Number.isFinite(low) && Number.isFinite(high)
        ? (low + high) / 2
        : Number.isFinite(low)
          ? low
          : Number.isFinite(high)
            ? high
            : 8;
    const load = Number(r.target_weight);
    cur.sets += sets;
    if (LOWER_COMPOUND_PATTERN.test(normalizeExerciseName(exercise))) cur.compound_sets += sets;
    if (Number.isFinite(load) && load > 0) cur.tonnage += sets * reps * load;
  }
  return [...map.values()].sort(
    (a, b) => b.tonnage - a.tonnage || b.compound_sets - a.compound_sets || b.sets - a.sets || a.day_number - b.day_number
  );
}

// The primary (longest) endurance outing logged on a date — the type + minutes for the
// hybrid reads. Strength is modeled as a session, not an activities row, so any activities
// row is a cardio-ish outing; the longest with real effort wins. null when nothing's logged.
function primaryCardioOuting(date: string): { type: string; minutes: number | null } | null {
  let rows: any[] = [];
  try {
    rows = db
      .prepare(
        `SELECT type, duration_min, distance_km FROM activities
          WHERE date = ? ORDER BY COALESCE(duration_min, 0) DESC, id DESC`
      )
      .all(date) as any[];
  } catch {
    return null;
  }
  for (const r of rows) {
    const hasEffort =
      (r.duration_min != null && Number(r.duration_min) > 0) || (r.distance_km != null && Number(r.distance_km) > 0);
    if (!hasEffort) continue;
    const label = r.type ? String(r.type) : canonicalEnduranceSport(r.type).label;
    return { type: label, minutes: r.duration_min != null ? Math.round(Number(r.duration_min)) : null };
  }
  return null;
}

export interface HybridDayContext {
  // A genuinely hard run/hike/ride yesterday still loads today's legs — keep lower work moderate.
  hard_cardio_yesterday: { type: string; minutes: number | null; why: string } | null;
  // Cardio already logged today (the same-day-double signal). `hard` = it cleared hardCardioDay;
  // `sport` is the canonical bucket (run|ride|swim|row|walk|…) the session note tiers off.
  cardio_today: { type: string; minutes: number | null; hard: boolean; sport: string } | null;
  // The next planned run over the coming days. The rolling agenda owns this
  // (withFlexibleRunLookahead overrides it whenever the agenda is available); on its own
  // this read projects the athlete's STATED run weekdays — runs are never plan items.
  // Protect the legs before a quality/long one landing tomorrow.
  planned_run_next: { date: string; kind: "easy" | "long" | "quality"; km: number | null } | null;
  // The next heavy-lower (squat/hinge) strength day, projected forward through the lifting
  // week's weekday map — informational.
  heavy_lower_next: { date: string; focus: string | null } | null;
}

// The deterministic hybrid-sequencing read for a date. Cheap + null-safe end to end: any
// sub-query that throws degrades that field to null, never the whole read.
export function hybridDayContext(date?: string): HybridDayContext {
  const d = date || localDateISO();
  const yesterday = addDaysISO(d, -1);
  // One recent cardio-load median, threaded into both hardCardioDay calls (avoids a re-query).
  const median = recentCardioLoadMedian(d);

  let hard_cardio_yesterday: HybridDayContext["hard_cardio_yesterday"] = null;
  try {
    if (yesterday && hardCardioDay(yesterday, median)) {
      const o = primaryCardioOuting(yesterday);
      const sportLabel = o ? canonicalEnduranceSport(o.type).label.toLowerCase() : "cardio effort";
      hard_cardio_yesterday = {
        type: o?.type ?? "cardio",
        minutes: o?.minutes ?? null,
        why: `a hard ${sportLabel}${o?.minutes ? ` (${o.minutes} min)` : ""} yesterday`,
      };
    }
  } catch {
    hard_cardio_yesterday = null;
  }

  let cardio_today: HybridDayContext["cardio_today"] = null;
  try {
    const o = primaryCardioOuting(d);
    if (o) {
      cardio_today = {
        type: o.type,
        minutes: o.minutes,
        hard: hardCardioDay(d, median),
        sport: canonicalEnduranceSport(o.type).key,
      };
    }
  } catch {
    cardio_today = null;
  }

  // Forward projections — best-effort heads-ups, never a committed calendar. The run is
  // the athlete's stated run weekday (the run engine lays its week on exactly those) and
  // the heavy-lower day is wherever the lifting week's map lands a squat/hinge day; both
  // are answered by plan-selection, which registers the projector (see
  // hybrid-forward-projection.ts).
  let planned_run_next: HybridDayContext["planned_run_next"] = null;
  let heavy_lower_next: HybridDayContext["heavy_lower_next"] = null;
  try {
    const projected = registeredHybridForwardProjection()?.(d) ?? null;
    planned_run_next = projected?.planned_run_next ?? null;
    heavy_lower_next = projected?.heavy_lower_next ?? null;
  } catch {
    planned_run_next = null;
    heavy_lower_next = null;
  }

  return { hard_cardio_yesterday, cardio_today, planned_run_next, heavy_lower_next };
}
