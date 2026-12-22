import { keepApart } from "./lifts-kept-apart.js";
import { db } from "../db.js";
import { notePersonPlanEdit } from "./person-plan-edits.js";
import { installingCounters } from "../readTracking.js";
import { keptRead, type KeptRead } from "./kept-read.js";
import { emitBrainEvent } from "../brainEvents.js";
import { pickDayVariant } from "./brain/day-read-rules.js";
import {
  constraintLimitsLoad,
  movementKey,
  normalizeExerciseName,
  normalizedExerciseKey,
  resolveExerciseName,
} from "./exercise-canon.js";
import {
  findExercise,
  findOrCreateExercise,
  getExercise,
  recentWorkingSeconds,
  recentWorkingWeight,
} from "./exercises.js";
import { holdToLimit, standingLoadLimit } from "./load-ceiling.js";
import { relatedLiftStart } from "./related-lift.js";
import { enteringVariantStart } from "./variant-start.js";
import { ladderRungInForce } from "./bodyweight-progress.js";
import { invalidateDayRead } from "./intelligence.js";
import { type AppliedPlanChanges, appliedPlanChanges } from "./applied-plan-changes.js";
import { localDateISO, localDayOfStamp } from "./shared.js";
import { memoNeutralWrite } from "./request-memo.js";
import {
  bumpTrainingDataVersion,
  currentTrainingDataVersion,
  registerTrainingCacheClear,
  trainingBackstopSignature,
} from "./training-cache.js";
import { PlanQualityError, pressSlotKey, qualityIssueKey, validateTrainingPlan } from "./plan-quality.js";
import { statedLiftSplit } from "./stated-split.js";
import { readVolumeFloorContext } from "./volume-floor-context.js";
import { type PrescriptionWriter, restampSlot, stampForWrite, stampNow } from "./prescription-authorship.js";
import { afterSqliteCommit, withSqliteSavepoint } from "./sqlite-savepoint.js";
import { withoutUndoWords } from "./recovery-voice.js";
import { type ReasonProvenance, normalizeHistoricalReason, validReasonProvenance } from "./proposal-truth.js";
import { isItemSpecificChangeReason } from "../domain/training/exercise-notes.js";
import { orderPlanItemsForEffect, planItemsOutOfOrder } from "../domain/training/plan-item-order.js";
import { changeMatchesPrescription, isPersonSuperseded, personSupersededMarker } from "./plan-annotation-release.js";
import { adaptationWordsAreOver, planDayRewriteGuard, supersedePlanAdaptationsForDeletedDay } from "./plan-adaptations.js";

export { PlanQualityError, pressSlotKey, validateTrainingPlan } from "./plan-quality.js";

// ---------- plan ----------
// LEFT JOIN on exercises (v35). The endurance columns stay on the row shape so the
// surface is stable, but plan reads filter run items out (PLAN_DAY_ITEMS_SQL): a plan
// day carries strength work only (migration 110). hydratePlanItem coerces the row.
const PLAN_ITEM_COLS = `pi.id, pi.plan_day_id, pi.position, pi.sets, pi.rep_low, pi.rep_high,
                pi.target_weight, pi.note, pi.warmup_sets, pi.target_seconds,
                pi.kind, pi.target_distance_km, pi.target_duration_min, pi.target_zone, pi.interval_json,
                pi.superset_group,
                e.name AS exercise, e.muscle_group, e.unit, e.constraint_note, e.mode`;

function hydratePlanItem(row: any) {
  if (!row) return row;
  const kind = row.kind === "cardio" ? "cardio" : "strength";
  let interval: any = null;
  try {
    interval = row.interval_json ? JSON.parse(row.interval_json) : null;
  } catch {
    interval = null;
  }
  const { interval_json, ...rest } = row;
  return { ...rest, kind, interval };
}

type AccountablePlanChange = {
  decision_id: number;
  summary: string;
  rationale: string | null;
  reason_provenance: ReasonProvenance | null;
  reversible: boolean;
  before: Omit<PlanPrescription, "day_number" | "exercise"> | null;
  /** The change entry's recorded numbers, so the read can check the plan still holds them. */
  recorded: Record<string, unknown>;
};

// The accountability decoration's OWN backstop: the brain ledger and the proposals it
// joins are the only two tables it reads, and NEITHER is covered by
// trainingBackstopSignature() (which watches the training log and the plan itself).
//
// COUNT catches a delete and MAX(id) an insert. UPDATES are the case they are blind to,
// and this decoration is FULL of them: patchBrainDecision (repo/brain-decisions.ts)
// rewrites a decision's whole row — action_json included — after an apply has walked the
// changes, and that JSON is exactly where this map's summaries and per-change reasons
// come from. So SQLite counts the updates for us, the same way
// coachContextBackstopSignature does: one TEMP counter row plus an AFTER UPDATE trigger
// on each of the two tables. TEMP objects live on this connection only — no schema
// change, no migration, nothing persisted. If any of that fails to install, the
// signature is a never-matching key and the memos below recompute on every call rather
// than risk serving a stale "why".
//
// ONE statement on the read side, because this runs on every getPlan() / getPlanDay()
// call, hits included.
const ACCOUNTABLE_UPDATE_TABLE = "_cairn_plan_accountable_updates";

// Installing an odometer is IDEMPOTENT and RETRY-SAFE, and nothing latches a failure:
// TEMP objects are transactional, so a CREATE that runs inside a savepoint the caller
// later rolls back is undone WITH it. A permanent "this connection refused temp objects"
// flag would then disable the odometer for the life of the process over a transaction
// that merely failed — every plan read falling back to a never-matching key forever. So
// creation is attempted again whenever there is no prepared statement, and a read that
// throws (the table vanished under a rollback) drops the statement so the next call
// rebuilds it.
function installOdometer(
  counterTable: string,
  triggerPrefix: string,
  tables: readonly string[],
  events: readonly ("INSERT" | "UPDATE" | "DELETE")[]
): void {
  // Seeding the counter row is a write no request-memoized read can have seen (the table
  // did not exist a statement ago), so it runs memo-neutral: the first plan read after a
  // boot no longer throws away every read the request memoized before it.
  memoNeutralWrite(() => installingCounters(() => {
    db.exec(`CREATE TEMP TABLE IF NOT EXISTS ${counterTable} (n INTEGER NOT NULL)`);
    const seeded = db.prepare(`SELECT COUNT(*) AS c FROM ${counterTable}`).get() as any;
    if (!seeded?.c) db.exec(`INSERT INTO ${counterTable} (n) VALUES (0)`);
    for (const t of tables) {
      for (const event of events) {
        db.exec(
          `CREATE TEMP TRIGGER IF NOT EXISTS ${triggerPrefix}_${event.toLowerCase()}_${t} AFTER ${event} ON ${t}
           BEGIN UPDATE ${counterTable} SET n = n + 1; END`
        );
      }
    }
  }));
}

let accountableBackstop: ReturnType<typeof db.prepare> | null = null;

function accountableBackstopStatement(): ReturnType<typeof db.prepare> | null {
  if (accountableBackstop) return accountableBackstop;
  try {
    installOdometer(ACCOUNTABLE_UPDATE_TABLE, "_cairn_plan_accountable_u", ["brain_decisions", "plan_proposals"], [
      "UPDATE",
    ]);
    accountableBackstop = db.prepare(
      `SELECT (SELECT n FROM ${ACCOUNTABLE_UPDATE_TABLE}) AS u,
              (SELECT COUNT(*) FROM brain_decisions) AS dc,
              (SELECT COALESCE(MAX(id),0) FROM brain_decisions) AS dm,
              (SELECT COUNT(*) FROM plan_proposals) AS pc,
              (SELECT COALESCE(MAX(id),0) FROM plan_proposals) AS pm`
    );
  } catch {
    accountableBackstop = null;
  }
  return accountableBackstop;
}

// The counter ROW is seeded inside whatever transaction happens to be open on the first
// call, so a rollback can take the row (or the whole temp table) while the prepared
// statement stays cached and every later read comes back empty — a never-matching key for
// the life of the process, and every memo below silently stops hitting. An empty read is
// therefore treated as "reinstall and re-seed", retried once in the SAME call so a single
// rollback costs no key at all.
function accountableBackstopSignature(): string {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const stmt = accountableBackstopStatement();
      if (!stmt) break;
      const r = stmt.get() as any;
      if (r?.u != null) return [r.u, r.dc, r.dm, r.pc, r.pm].join("|");
    } catch {
      /* the temp table went with a rollback — fall through and reinstall */
    }
    accountableBackstop = null;
  }
  return `noaccountable:${Math.random()}`;
}

// The PLAN's own mutation odometer, and the reason it exists: an in-place
// `UPDATE plan_items` moves no row COUNT and no MAX(id), so trainingBackstopSignature()
// is blind to it, and the writers that matter most defer their training-version bump —
// applyPlanChange's `defer_cache_bump` holds it until the apply savepoint commits, which
// is AFTER the post-apply quality gate has already re-read the plan. Without this
// counter, planCacheKey() is byte-identical across a prescription rewrite, the gate
// validates the memoized PRE-mutation plan, and a proposal that introduces a structural
// error commits instead of rolling back.
//
// So SQLite counts plan mutations for us — INSERT, UPDATE and DELETE on plan_items and
// plan_days — and the memo moves regardless of when the version bump lands. The counter
// is TEMP and therefore transactional, which is exactly right here: a rolled-back apply
// takes its increments with it, so the key returns to the pre-mutation key for a plan
// that really is pre-mutation again.
const PLAN_MUTATION_TABLE = "_cairn_plan_mutations";
let planMutationBackstop: ReturnType<typeof db.prepare> | null = null;

function planMutationStatement(): ReturnType<typeof db.prepare> | null {
  if (planMutationBackstop) return planMutationBackstop;
  try {
    installOdometer(PLAN_MUTATION_TABLE, "_cairn_plan_mut", ["plan_items", "plan_days"], [
      "INSERT",
      "UPDATE",
      "DELETE",
    ]);
    planMutationBackstop = db.prepare(`SELECT n FROM ${PLAN_MUTATION_TABLE}`);
  } catch {
    planMutationBackstop = null;
  }
  return planMutationBackstop;
}

function planMutationSignature(): string {
  // Same seed-row rollback hazard, same answer: reinstall and re-read once before giving
  // up on the key.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const stmt = planMutationStatement();
      if (!stmt) break;
      const n = (stmt.get() as any)?.n;
      if (n != null) return String(n);
    } catch {
      /* the temp table went with a rollback — fall through and reinstall */
    }
    planMutationBackstop = null;
  }
  return `noplanmut:${Math.random()}`;
}

// MEMOIZED (repo/training-cache.ts): this map is rebuilt on EVERY getPlan()/getPlanDay()
// — ~124 times per Today open — and each rebuild parses up to 100 decisions' action and
// context JSON and normalizes their prose. Pure over the two tables the signature above
// watches. A structuredClone on the way out leaves the cached map untouchable: `before`
// rides onto a plan item as `brain_change_before`, and getPlanDay hands those items
// straight to a caller.
let accountableChangesCache: KeptRead<Map<string, AccountablePlanChange>> | null = null;
registerTrainingCacheClear(() => {
  accountableChangesCache = null;
  planCache = null;
});

function accountablePlanChanges(): Map<string, AccountablePlanChange> {
  // The day is an argument: a scoped change stops speaking the day after it ends, and the
  // signature alone would keep serving yesterday's answer.
  accountableChangesCache = keptRead(
    accountableChangesCache,
    localDateISO(),
    accountableBackstopSignature,
    computeAccountablePlanChanges
  );
  return structuredClone(accountableChangesCache.value);
}

function computeAccountablePlanChanges(): Map<string, AccountablePlanChange> {
  const map = new Map<string, AccountablePlanChange>();
  // A key the athlete's own save took over (plan-annotation-release.ts) is claimed by
  // no OLDER decision either: newest first, the first word on a key is final.
  const released = new Set<string>();
  const today = localDateISO();
  try {
    const rows = db
      .prepare(
        `SELECT d.id, d.created_at, d.effective_date, d.summary, d.rationale, d.reversible,
                d.action_json, d.context_json, p.created_at AS proposal_created_at
         FROM brain_decisions d
         LEFT JOIN plan_proposals p
           ON d.source_ref_type = 'plan_proposal' AND p.id = CAST(d.source_ref_key AS INTEGER)
        WHERE d.status = 'applied' AND d.domain = 'training' AND d.autonomy_tier IN ('quiet_apply','announce')
        ORDER BY d.id DESC LIMIT 100`
      )
      .all() as any[];
    for (const row of rows) {
      let action: any = null;
      try {
        action = row.action_json ? JSON.parse(row.action_json) : null;
      } catch {
        action = null;
      }
      let context: any = null;
      try {
        context = row.context_json ? JSON.parse(row.context_json) : null;
      } catch {
        context = null;
      }
      for (const change of Array.isArray(action?.changes) ? action.changes : []) {
        const day = Number(change?.day_number);
        const exercise = String(change?.exercise ?? "")
          .trim()
          .toLowerCase();
        if (!Number.isFinite(day) || !exercise) continue;
        const key = `${day}|${exercise}`;
        if (map.has(key) || released.has(key)) continue;
        if (isPersonSuperseded(personSupersededMarker(context), key)) {
          released.add(key);
          continue;
        }
        // An adaptation that is over keeps its claim on the key (nothing older speaks for
        // the lift either) but puts no words on the plan.
        if (adaptationWordsAreOver({ action, context }, change?.exercise, today)) {
          released.add(key);
          continue;
        }
        const reasonProvenance = validReasonProvenance(change?.reason_provenance)
          ? change.reason_provenance
          : null;
        const fallbackAsOf = String(
          reasonProvenance?.as_of_date ??
            context?.proposal_as_of_date ??
            localDayOfStamp(row.proposal_created_at) ??
            row.effective_date ??
            localDayOfStamp(row.created_at) ??
            localDateISO()
        ).slice(0, 10);
        map.set(key, {
          decision_id: Number(row.id),
          summary: normalizeHistoricalReason(
            String(row.summary ?? "Cairn adjusted this exercise."),
            null,
            fallbackAsOf
          ),
          rationale: isItemSpecificChangeReason(change?.reason, row.summary)
            ? withoutUndoWords(normalizeHistoricalReason(change.reason, reasonProvenance, fallbackAsOf))
            : null,
          reason_provenance: reasonProvenance,
          reversible: !!row.reversible,
          before:
            change?.before && typeof change.before === "object"
              ? {
                  sets: change.before.sets ?? null,
                  rep_low: change.before.rep_low ?? null,
                  rep_high: change.before.rep_high ?? null,
                  target_weight: change.before.target_weight ?? null,
                  target_seconds: change.before.target_seconds ?? null,
                }
              : null,
          recorded: Object.fromEntries(
            ["sets", "rep_low", "rep_high", "target_weight", "target_seconds"]
              .filter((field) => Object.hasOwn(change, field))
              .map((field) => [field, change[field]])
          ),
        });
      }
    }
  } catch {
    /* pre-ledger / partial migration: plan reads remain unchanged */
  }
  return map;
}

// ---------- accountable prescription diff ----------
// The ledger's `action.changes` is what lights up per-item provenance on every plan
// surface (decorateAccountablePlan below). A targeted `changes[]` apply can describe
// itself, but a RESTRUCTURE (parsed.days -> replacePlan) rewrites the whole template
// at once and used to record only `action.days` — so the athlete saw sets drop from
// four to two with nothing anywhere saying why. These two helpers give both apply
// paths one shape: snapshot the live prescriptions before the mutation, diff after.
export interface PlanPrescription {
  day_number: number;
  exercise: string;
  sets: number | null;
  rep_low: number | null;
  rep_high: number | null;
  target_weight: number | null;
  target_seconds: number | null;
}

// The canonical `action.changes` entry. After-values stay at the TOP level (the shape
// the targeted path already wrote, and the shape accountablePlanChanges reads); the
// pre-change prescription rides in `before`, so "why is this different" can be
// answered without re-deriving history.
export interface AccountablePlanChangeRecord extends PlanPrescription {
  change: "updated" | "added";
  before: Omit<PlanPrescription, "day_number" | "exercise"> | null;
  reason: string | null;
  reason_provenance: ReasonProvenance | null;
}

export function planPrescriptionKey(dayNumber: unknown, exercise: unknown): string | null {
  const day = Number(dayNumber);
  const name = String(exercise ?? "")
    .trim()
    .toLowerCase();
  return Number.isFinite(day) && name ? `${day}|${name}` : null;
}

// Every strength prescription currently on the template, keyed the same way
// decorateAccountablePlan keys its lookup. Cardio rows carry no loaded prescription
// to compare, so they stay out of the diff (their provenance rides `run_reasons`).
export function planPrescriptionSnapshot(): Map<string, PlanPrescription> {
  const map = new Map<string, PlanPrescription>();
  const rows = db
    .prepare(
      `SELECT pd.day_number, e.name AS exercise, pi.sets, pi.rep_low, pi.rep_high,
              pi.target_weight, pi.target_seconds
         FROM plan_items pi
         JOIN plan_days pd ON pd.id = pi.plan_day_id
         JOIN exercises e ON e.id = pi.exercise_id
        WHERE pi.kind IS NULL OR pi.kind != 'cardio'`
    )
    .all() as any[];
  for (const row of rows) {
    const key = planPrescriptionKey(row.day_number, row.exercise);
    if (!key || map.has(key)) continue;
    map.set(key, {
      day_number: Number(row.day_number),
      exercise: String(row.exercise),
      sets: row.sets ?? null,
      rep_low: row.rep_low ?? null,
      rep_high: row.rep_high ?? null,
      target_weight: row.target_weight ?? null,
      target_seconds: row.target_seconds ?? null,
    });
  }
  return map;
}

function samePrescription(a: PlanPrescription, b: PlanPrescription): boolean {
  return (
    a.sets === b.sets &&
    a.rep_low === b.rep_low &&
    a.rep_high === b.rep_high &&
    a.target_weight === b.target_weight &&
    a.target_seconds === b.target_seconds
  );
}

// Only what MOVED. A removed movement is deliberately absent: it is no longer on the
// plan, so nothing on a plan surface could carry its note, and listing it would only
// pad the ledger. Reasons come from the proposal's own per-item prose when it wrote
// any; an item the agent changed silently still gets its before/after. The decision's
// own rationale is the SESSION story and is never copied onto a card that has no
// reason of its own.
export function planPrescriptionDiff(
  before: Map<string, PlanPrescription>,
  after: Map<string, PlanPrescription>,
  reasons: Map<string, { reason: string | null; reason_provenance: ReasonProvenance | null }> = new Map(),
  limit = 24
): AccountablePlanChangeRecord[] {
  const out: AccountablePlanChangeRecord[] = [];
  for (const [key, next] of after) {
    const prior = before.get(key);
    if (prior && samePrescription(prior, next)) continue;
    const note = reasons.get(key);
    out.push({
      ...next,
      change: prior ? "updated" : "added",
      before: prior
        ? {
            sets: prior.sets,
            rep_low: prior.rep_low,
            rep_high: prior.rep_high,
            target_weight: prior.target_weight,
            target_seconds: prior.target_seconds,
          }
        : null,
      reason: note?.reason ?? null,
      reason_provenance: note?.reason_provenance ?? null,
    });
  }
  return out
    .sort((a, b) => a.day_number - b.day_number || a.exercise.localeCompare(b.exercise))
    .slice(0, Math.max(0, Math.trunc(limit)));
}

// Per-item prose off a restructure payload (`parsed.days[].items[]`), keyed for the
// diff above. `label` is the cardio/free-form spelling some drafts use for `exercise`.
export function planRestructureReasons(
  days: unknown
): Map<string, { reason: string | null; reason_provenance: ReasonProvenance | null }> {
  const map = new Map<string, { reason: string | null; reason_provenance: ReasonProvenance | null }>();
  for (const day of Array.isArray(days) ? days : []) {
    const dayNumber = (day as any)?.day_number;
    for (const item of Array.isArray((day as any)?.items) ? (day as any).items : []) {
      const key = planPrescriptionKey(dayNumber, item?.exercise ?? item?.label);
      if (!key || map.has(key)) continue;
      const reason = item?.reason == null ? null : String(item.reason);
      if (!reason && !item?.reason_provenance) continue;
      map.set(key, {
        reason,
        reason_provenance: validReasonProvenance(item?.reason_provenance) ? item.reason_provenance : null,
      });
    }
  }
  return map;
}

// ---------- what the plan has already DONE to one lift ------------------------
// The plan itself keeps no per-target history, so applied proposals are the only
// audit trail of a load cut. Auto-progression marks its own deload changes
// (`progression_action: 'deload'`) precisely so a SECOND cut on the same lift can
// be recognised as a repeat rather than prescribed as another identical one — see
// the escalation branch in repo/progression.ts. A fuel-protection dose never
// carries the marker: that cut is about fuel, not about this lift stalling.
//
// Fail-soft: an unreadable payload counts as nothing, so a bad row can never
// manufacture an escalation.
export function appliedProgressionDeloads(exerciseName: string, sinceISO: string, asOfISO?: string): number {
  return countAppliedProgressionChanges(exerciseName, sinceISO, asOfISO, (change) => change?.progression_action === "deload");
}

/**
 * How many times an ESCALATED rep wave has actually been applied to this lift.
 *
 * The escalation branch answers a repeated deload by changing the SHAPE of the
 * work rather than cutting again — but a wave that is itself repeated every week
 * is the same failure one rung up, and it never terminates. So the applied wave
 * carries its own marker (`progression_escalation`) and the branch reads it back:
 * a lift already inside a wave is left to run it out, not re-waved.
 */
export function appliedProgressionEscalations(exerciseName: string, sinceISO: string, asOfISO?: string): number {
  return countAppliedProgressionChanges(
    exerciseName,
    sinceISO,
    asOfISO,
    (change) => change?.progression_escalation === "rep_wave"
  );
}

function countAppliedProgressionChanges(
  exerciseName: string,
  sinceISO: string,
  asOfISO: string | undefined,
  matches: (change: any) => boolean
): number {
  const key = normalizedExerciseKey(String(exerciseName ?? ""));
  if (!key) return 0;
  const since = String(sinceISO ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return 0;
  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(String(asOfISO ?? "").slice(0, 10))
    ? String(asOfISO).slice(0, 10)
    : localDateISO();
  let applied: readonly AppliedPlanChanges[];
  try {
    applied = appliedPlanChanges();
  } catch {
    return 0;
  }
  let count = 0;
  for (const { day, changes } of applied) {
    if (day < since || day > asOf) continue;
    const hit = changes.some(
      (change: any) => matches(change) && normalizedExerciseKey(String(change?.exercise ?? "")) === key
    );
    if (hit) count += 1;
  }
  return count;
}

// A reason that quotes specific evidence ("140 went 5 and 7 ... on 2026-10-13") is a
// claim about THAT exposure. Once the lift has been trained on a later day the sentence
// is history, and printing it on today's card reads as a coach that stopped watching.
// The latest logged day per exercise, read once per plan read (one grouped query); the
// stored decision row and its provenance are never touched — only what the plan read
// surfaces. The card's own current why is the progression candidate's `note`.
function latestLoggedDayByExercise(): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const rows = db
      .prepare(
        `SELECT e.name AS name, MAX(s.date) AS last_day
           FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
           JOIN exercises e ON e.id = ls.exercise_id
          GROUP BY ls.exercise_id`
      )
      .all() as Array<{ name: string; last_day: string | null }>;
    for (const row of rows) {
      if (!row.last_day) continue;
      const key = normalizedExerciseKey(String(row.name ?? ""));
      const day = String(row.last_day).slice(0, 10);
      if (key && day > (map.get(key) ?? "")) map.set(key, day);
    }
  } catch {
    /* partial migration: keep the stored reason */
  }
  return map;
}

function decorateAccountablePlan(days: any[]): any[] {
  const changes = accountablePlanChanges();
  if (!changes.size) return days;
  const latestDay = [...changes.values()].some((c) => c.rationale && c.reason_provenance?.evidence_date)
    ? latestLoggedDayByExercise()
    : new Map<string, string>();
  return days.map((day) => ({
    ...day,
    items: (day.items ?? []).map((item: any) => {
      const change = changes.get(
        `${Number(day.day_number)}|${String(item.exercise ?? "")
          .trim()
          .toLowerCase()}`
      );
      // The note is the decision's claim about the numbers IT set. Once the item holds
      // something else — a person's edit, a later path that recorded no decision — the
      // claim is stale and the item reads plain. An entry that recorded no numbers keeps
      // annotating (changeMatchesPrescription answers null). Checked here rather than in
      // the memoized map because the item side changes with the plan, and getPlan's own
      // cache key already covers plan mutations (planMutationSignature).
      const evidenceDate = change?.reason_provenance?.evidence_date;
      const lastTrained = latestDay.get(normalizedExerciseKey(String(item?.exercise ?? "")));
      const reasonIsHistory = !!(change?.rationale && evidenceDate && lastTrained && lastTrained > evidenceDate);
      return change && changeMatchesPrescription(change.recorded, item) !== false
        ? {
            ...item,
            brain_decision_id: change.decision_id,
            brain_change_summary: change.summary,
            brain_change_reason: reasonIsHistory ? null : change.rationale,
            brain_change_reason_provenance: reasonIsHistory ? null : change.reason_provenance,
            brain_change_reversible: change.reversible,
            brain_change_before: change.before,
          }
        : item;
    }),
  }));
}

// MEMOIZED (repo/training-cache.ts), the same shape as getProgramState: the whole plan
// is read ~124 times per Today open — once per lift inside planItemFor, once per plan
// day inside planDayProgression — and each read is one query per plan day plus the accountability
// decoration. Keyed on the training backstop (which watches plan_days / plan_items /
// exercises and folds in the training write counter every plan writer bumps) plus the
// ledger signature above, so any write that can change a prescription or its "why"
// lands a new key. structuredClone on the way out because callers mutate what they get:
// the daily composition writes onto items, and several readers sort them in place.
let planCache: KeptRead<any[]> | null = null;

function planCacheKey(): string {
  // planMutationSignature() is what makes this key honest for an in-place prescription
  // rewrite whose training-version bump is deferred to the apply's commit — see the
  // odometer above. Without it the post-apply quality gate re-reads a cached plan that
  // predates the mutation it is supposed to be judging.
  return `${localDateISO()}|${currentTrainingDataVersion()}|${trainingBackstopSignature()}|${accountableBackstopSignature()}|${planMutationSignature()}`;
}

export function getPlan() {
  return structuredClone(planForReading()) as any[];
}

/** The plan itself, uncopied, for a caller that only looks something up in it. NEVER write to it. */
export function planForReading(): readonly any[] {
  planCache = keptRead<any[]>(planCache, "", planCacheKey, computePlan);
  return planCache.value;
}

// Plan days hold STRENGTH work only (migration 110): runs are the run engine's
// (weeklyRunPlan / flexibleTrainingAgenda) and a rest day is a calendar weekday the
// athlete neither lifts nor runs. The filters below are belt-and-braces for a
// database that has not migrated yet — no plan read ever hands out a run item or a
// rest row.
const PLAN_DAYS_SQL = `SELECT * FROM plan_days WHERE COALESCE(day_type, 'training') != 'rest'`;
const PLAN_DAY_ITEMS_SQL = `SELECT ${PLAN_ITEM_COLS}
       FROM plan_items pi LEFT JOIN exercises e ON e.id = pi.exercise_id
       WHERE pi.plan_day_id = ? AND COALESCE(pi.kind, 'strength') != 'cardio' ORDER BY pi.position`;

function computePlan() {
  const days = db.prepare(`${PLAN_DAYS_SQL} ORDER BY day_number`).all() as any[];
  const stmt = db.prepare(PLAN_DAY_ITEMS_SQL);
  return decorateAccountablePlan(
    days.map((d) => ({
      ...d,
      items: (stmt.all(d.id) as any[]).map(hydratePlanItem),
    }))
  );
}

export function getPlanDay(dayNumber: number) {
  const d = db.prepare(`${PLAN_DAYS_SQL} AND day_number = ?`).get(dayNumber) as any;
  if (!d) return null;
  return decorateAccountablePlan([
    {
      ...d,
      items: (db.prepare(PLAN_DAY_ITEMS_SQL).all(d.id) as any[]).map(hydratePlanItem),
    },
  ])[0];
}

// ---------- iCal plan export (pull-not-push calendar) ----------
// A subscribe-able weekly view of the training template — the calmest possible
// "calendar": you pull it into Apple/Google Calendar, it never pushes or nags.
// Plan days carry no inherent weekday, so day_number maps sequentially onto
// weekdays from a start day (Monday by default): Day 1 → Mon, Day 2 → Tue, …
// wrapping at 7. Each plan day becomes ONE weekly-recurring all-day VEVENT with
// no alarm. Pure over getPlan(); the only non-determinism (DTSTAMP + the first
// occurrence date) is injectable via opts for deterministic tests.
export function buildPlanICS(opts: { now?: Date; startWeekday?: number } = {}): string {
  const now = opts.now ?? new Date();
  // JS weekday index (0=Sun..6=Sat) the plan's Day 1 lands on. Default Monday = 1.
  const start = Number.isFinite(opts.startWeekday as number)
    ? ((Math.trunc(opts.startWeekday as number) % 7) + 7) % 7
    : 1;
  const plan = getPlan();

  const p2 = (n: number) => String(n).padStart(2, "0");
  const esc = (s: string) =>
    String(s ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\r?\n/g, "\\n");
  const stampUTC = (d: Date) =>
    `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}T${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}${p2(d.getUTCSeconds())}Z`;
  const dateOnly = (d: Date) => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`;
  // RFC 5545 line folding: ≤75 octets, continuation lines begin with a space.
  const fold = (line: string) => {
    if (Buffer.byteLength(line, "utf8") <= 75) return line;
    const out: string[] = [];
    let cur = "";
    for (const ch of line) {
      if (Buffer.byteLength(cur + ch, "utf8") > 74) {
        out.push(cur);
        cur = " " + ch;
      } else cur += ch;
    }
    if (cur) out.push(cur);
    return out.join("\r\n");
  };
  const fmtItem = (it: any) => {
    const name = it.exercise || "exercise";
    if (it.mode === "timed" && it.target_seconds) {
      const load = it.target_weight != null && Number(it.target_weight) !== 0 ? ` @ ${it.target_weight}` : "";
      return `${name} ${it.sets || 1}×${it.target_seconds}s${load}`;
    }
    const lo = it.rep_low,
      hi = it.rep_high;
    const reps = lo && hi ? (lo === hi ? `${lo}` : `${lo}-${hi}`) : lo || hi || "";
    return reps ? `${name} ${it.sets || 1}×${reps}` : name;
  };

  const dtstamp = stampUTC(now);
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Cairn//Training Plan//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Cairn Training Plan",
  ];

  for (const day of plan) {
    const items = (day.items ?? []) as any[];
    if (!items.length && !day.name && !day.focus) continue;
    const targetWd = (start + (Number(day.day_number) - 1)) % 7;
    const first = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    first.setDate(first.getDate() + ((targetWd - first.getDay() + 7) % 7));
    const summary = day.focus || day.name || `Day ${day.day_number}`;
    const desc = items.map(fmtItem).join(", ");
    lines.push(
      "BEGIN:VEVENT",
      `UID:cairn-plan-day-${day.day_number}@cairn`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART;VALUE=DATE:${dateOnly(first)}`,
      "RRULE:FREQ=WEEKLY",
      fold(`SUMMARY:${esc(summary)}`),
      ...(desc ? [fold(`DESCRIPTION:${esc(desc)}`)] : []),
      "TRANSP:TRANSPARENT",
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}

// ---------- code-enforced apply guardrails (Trust build V1) ----------
// A deterministic safety clamp on a load-progression step. Prompts ALREADY ask
// for conservative progression, but a prompt is a request, not a rule: an
// off-spec agent value (a +50 lb jump, a fat-finger 10x) would otherwise be
// written verbatim. This caps the *applied* (auto/reviewed) value to a safe step
// vs. the CURRENT target — transparently (every adjustment is returned and
// surfaced), NEVER silently. It only ever runs on the apply path; a deliberate
// manual edit (PUT /plan/:day/target, MCP update_target) is unclamped — the user
// drives and may choose any value directly.
//
// Encoding (domain gotchas): weight null = bodyweight, negative = assist (e.g.
// -30 = 30 lb assist). We clamp the signed difficulty value, preserving the sign.
// Bodyweight↔loaded transitions (a null on either side) are left alone — that's a
// kind change, not a progression step, and the coach owns that decision.
const CLAMP_STEP_FRAC = 0.1; // max progression step = 10% of the current target…
const CLAMP_WEIGHT_FLOOR_LB = 10; // …or this many lb, whichever is larger (so light weights still move)
const CLAMP_SECONDS_FLOOR = 10; // …or this many seconds for timed holds

// The transparent record of a code-enforced adjustment (V3 renders these as a
// calm "adjusted to a safe step" note). `field` is the value that was capped
// (target_weight/target_seconds for training; target_kcal/protein_g for the
// nutrition advisory). `exercise` names the subject (an exercise, or "nutrition
// target"). NEVER silent — every cap produces one of these.
export interface ClampAdjustment {
  exercise: string;
  field: string;
  requested: number;
  applied: number | null;
  reason: string;
}

function boundPrescriptionInt(
  field: "sets" | "rep_low" | "rep_high",
  exercise: string,
  value: unknown,
  min: number,
  max: number
): { value: number | null; adjustment: ClampAdjustment | null } {
  if (value == null || !Number.isFinite(Number(value))) return { value: null, adjustment: null };
  const requested = Math.trunc(Number(value));
  const applied = Math.max(min, Math.min(max, requested));
  return {
    value: applied,
    adjustment:
      applied === requested
        ? null
        : {
            exercise,
            field,
            requested,
            applied,
            reason: `${field} bounded to the supported ${min}–${max} range`,
          },
  };
}

// A volume cut is not a load step, and it is the one prescription field the
// progression ladder structurally cannot climb back: overload only ever moves
// load/reps, so an applied change that drops an item from 5 sets to 1 is a
// one-way ratchet. On the APPLY path an applied change may therefore lower an
// item's `sets` by at most one per revision. A halver that keeps proposing
// ceil(n/2) simply descends one step per natural boundary — which is the
// bounded-reversible-change law, not a refusal. Increases are untouched, and a
// deliberate manual edit (clamp:false) is never stepped: the athlete drives.
//
// The step is measured against where the plan stood when the REVISION began, not
// against the row's live value. Applying a proposal writes its changes[] one at a
// time, so a payload naming the same day+exercise three times would otherwise walk
// 5 → 4 → 3 → 2 inside a single apply, each hop legal on its own — one revision,
// three sets gone. `revision_baseline` (the pre-apply prescription snapshot the
// caller already reads for provenance) makes the whole revision the unit.
export const MAX_SET_REDUCTION_PER_APPLY = 1;

export function clampSetReductionStep(
  exercise: string,
  current: number | null,
  requested: number | null
): { value: number | null; adjustment: ClampAdjustment | null } {
  if (requested == null || current == null || !Number.isFinite(current)) return { value: requested, adjustment: null };
  const floor = Math.max(1, Math.trunc(current) - MAX_SET_REDUCTION_PER_APPLY);
  if (requested >= floor) return { value: requested, adjustment: null };
  return {
    value: floor,
    adjustment: {
      exercise,
      field: "sets",
      requested,
      applied: floor,
      reason: `sets lowered one step at a time (requested ${requested}, applied ${floor} from ${Math.trunc(current)})`,
    },
  };
}

// Clamp one numeric step against a current value. Returns the safe value plus an
// optional adjustment record (null when nothing was capped). `constrained` (an
// active injury constraint_note) forbids any INCREASE in resistance/duration —
// the move is held at its current value, never loaded heavier.
function clampStep(
  field: "target_weight" | "target_seconds",
  exercise: string,
  current: number | null,
  requested: number,
  floor: number,
  constrained: boolean
): { applied: number; adjustment: ClampAdjustment | null } {
  // No baseline to compare against (e.g. a brand-new prescription): accept as-is.
  if (current == null || !Number.isFinite(current)) return { applied: requested, adjustment: null };

  const isWeight = field === "target_weight";
  // For weight, "resistance" runs heavy-assist(−) → bodyweight(0) → loaded(+), so
  // more resistance = a larger signed value; for seconds, longer = harder. In both
  // cases the signed value IS the difficulty axis, so we clamp the signed delta.
  const maxStep = Math.max(Math.abs(current) * CLAMP_STEP_FRAC, floor);
  const delta = requested - current;

  // Injury constraint: never increase resistance/duration on a flagged movement.
  if (constrained && delta > 0) {
    return {
      applied: current,
      adjustment: {
        exercise,
        field,
        requested,
        applied: current,
        reason: "held — exercise has an injury constraint; load not increased",
      },
    };
  }

  if (Math.abs(delta) <= maxStep) return { applied: requested, adjustment: null };

  const applied = Math.round(current + Math.sign(delta) * maxStep);
  const dir = delta > 0 ? "increase" : "decrease";
  return {
    applied,
    adjustment: {
      exercise,
      field,
      requested,
      applied,
      reason: `${dir} capped to a safe step (≤${Math.round(maxStep)}${isWeight ? " lb" : " sec"} vs current ${current})`,
    },
  };
}

// Where the apply clamp would land a requested hold for this exercise: no more than
// one safe step under what the log shows. The progression engine asks so its sentence
// names the number the plan will actually carry.
export function timedTargetWithinLog(exercise: string, requestedSeconds: number): number {
  return clampStep("target_seconds", exercise, recentWorkingSeconds(exercise), requestedSeconds, CLAMP_SECONDS_FLOOR, false)
    .applied;
}

// The one hold on every load the server writes into the plan (load-ceiling.ts): never
// heavier than what they said they have. Their own hand in the editor is never held.
function theirWeight(exercise: string, weight: number | null): number | null {
  return weight != null && weight > 0 ? holdToLimit(standingLoadLimit(exercise), weight) : weight;
}

type AgentPrescriptionKind = "add" | "update" | "swap";

// The single load trust-boundary for agent-originated strength-plan writes. ADD,
// UPDATE and SWAP all call this before persistence. A model value is never treated
// as evidence: new/swapped movements need exact-exercise logged history, while an
// existing prescription may also use its stored target as the update baseline.
// Load-limiting constraints are never papered over with a confident new target.
function canonicalizeAgentPrescriptionLoad(
  exercise: { name: string; constraint_note?: string | null },
  kind: AgentPrescriptionKind,
  requested: { target_weight?: number; target_seconds?: number },
  current: { target_weight?: number | null; target_seconds?: number | null } = {}
): {
  target_weight?: number | null;
  target_seconds?: number | null;
  adjustments: ClampAdjustment[];
} {
  const adjustments: ClampAdjustment[] = [];
  const out: { target_weight?: number | null; target_seconds?: number | null } = {};
  const constrained = constraintLimitsLoad(exercise.constraint_note);
  // A loaded carry/hold's load step arrives WITH its seconds reset (60s → 40s at the
  // heavier load). That shorter hold is part of the step, not a cut to slow down.
  let loadRaised = false;

  const canonicalize = (
    field: "target_weight" | "target_seconds",
    value: number | undefined,
    history: number | null,
    stored: number | null | undefined,
    floor: number
  ) => {
    if (value === undefined || !Number.isFinite(value)) return;
    const baseline =
      kind === "update"
        ? stored != null && history != null
          ? Math.max(stored, history)
          : (stored ?? history)
        : history;

    // An incoming movement with a load-limiting note is intentionally left
    // unprescribed. The note remains the authority and the athlete logs a real,
    // tolerated starting point before Cairn progresses it.
    if (constrained && kind !== "update") {
      out[field] = null;
      adjustments.push({
        exercise: exercise.name,
        field,
        requested: value,
        applied: null,
        reason:
          "prescribed load removed — this exercise has a load-limiting constraint; log a tolerated working value first",
      });
      return;
    }

    if (baseline == null || !Number.isFinite(baseline)) {
      out[field] = null;
      adjustments.push({
        exercise: exercise.name,
        field,
        requested: value,
        applied: null,
        reason: constrained
          ? "prescribed load removed — the active constraint has no established safe baseline"
          : "prescribed load removed — no exact-exercise working history anchors a safe starting value",
      });
      return;
    }

    if (field === "target_seconds" && loadRaised && value < baseline) {
      out[field] = value;
      return;
    }

    const bounded = clampStep(field, exercise.name, baseline, value, floor, constrained);
    out[field] = bounded.applied;
    if (field === "target_weight" && bounded.applied > baseline) loadRaised = true;
    if (bounded.adjustment) adjustments.push(bounded.adjustment);
  };

  canonicalize(
    "target_weight",
    requested.target_weight,
    recentWorkingWeight(exercise.name),
    current.target_weight,
    CLAMP_WEIGHT_FLOOR_LB
  );
  canonicalize(
    "target_seconds",
    requested.target_seconds,
    recentWorkingSeconds(exercise.name),
    current.target_seconds,
    CLAMP_SECONDS_FLOOR
  );
  if (out.target_weight != null) {
    const there = theirWeight(exercise.name, out.target_weight);
    if (there !== out.target_weight) {
      adjustments.push({
        exercise: exercise.name,
        field: "target_weight",
        requested: requested.target_weight ?? out.target_weight,
        applied: there,
        reason: "held to the weights they said they have",
      });
      out.target_weight = there;
    }
  }
  return { ...out, adjustments };
}

export function updateTarget(
  dayNumber: number,
  exerciseName: string,
  target_weight?: number | null,
  target_seconds?: number | null,
  opts: {
    clamp?: boolean;
    quality_override?: boolean;
    bump_cache?: boolean;
    invalidate_day_read?: boolean;
    by?: PrescriptionWriter;
  } = {}
) {
  const day = db.prepare(`SELECT id FROM plan_days WHERE day_number = ?`).get(dayNumber) as any;
  if (!day) throw new Error(`No plan day ${dayNumber}`);
  // Alias-aware: a proposal naming the lift the way the athlete types it must land
  // on the plan slot the catalog stores, instead of throwing "No exercise".
  const resolvedId = resolveExerciseName(exerciseName).exercise_id;
  const ex = resolvedId != null ? getExercise(resolvedId) : null;
  if (!ex) throw new Error(`No exercise "${exerciseName}"`);
  const cur = db
    .prepare(
      `SELECT id, exercise_id, sets, rep_low, rep_high, target_weight, target_seconds, prescribed_at
         FROM plan_items WHERE plan_day_id = ? AND exercise_id = ?`
    )
    .get(day.id, ex.id) as any;
  if (!cur) throw new Error(`"${ex.name}" is not on plan day ${dayNumber}`);

  // Apply-path safety clamp (off by default → manual edits pass through verbatim).
  const clamps: ClampAdjustment[] = [];
  if (opts.clamp) {
    if (ex.mode === "reps" && target_seconds !== undefined && target_seconds !== null) {
      throw new Error(`Cannot set target_seconds on reps-based exercise "${ex.name}"`);
    }
    const bounded = canonicalizeAgentPrescriptionLoad(
      ex,
      "update",
      {
        ...(target_weight !== undefined && target_weight !== null && Number.isFinite(Number(target_weight))
          ? { target_weight: Number(target_weight) }
          : {}),
        ...(target_seconds !== undefined && target_seconds !== null && Number.isFinite(Number(target_seconds))
          ? { target_seconds: Number(target_seconds) }
          : {}),
      },
      { target_weight: cur?.target_weight ?? null, target_seconds: cur?.target_seconds ?? null }
    );
    if (Object.hasOwn(bounded, "target_weight")) target_weight = bounded.target_weight;
    if (Object.hasOwn(bounded, "target_seconds")) target_seconds = bounded.target_seconds;
    clamps.push(...bounded.adjustments);
  }

  const sets: string[] = [];
  const vals: any[] = [];
  if (target_weight !== undefined) {
    sets.push("target_weight = ?");
    vals.push(target_weight);
  }
  if (target_seconds !== undefined) {
    sets.push("target_seconds = ?");
    vals.push(target_seconds);
  }
  if (!sets.length) throw new Error("target_weight or target_seconds required");

  // Compile the complete candidate day before touching SQLite. This matters for
  // direct/manual target edits too: setting target_seconds on an explicitly
  // reps-based movement (or load on timed work) used to persist an incoherent
  // prescription because only proposal/full-day writes passed through quality.
  const beforePlan = getPlan();
  const candidatePlan = beforePlan.map((candidateDay: any) => {
    if (Number(candidateDay.day_number) !== Number(dayNumber)) return candidateDay;
    return {
      ...candidateDay,
      items: (candidateDay.items ?? []).map((item: any) =>
        Number(item.id) === Number(cur?.id)
          ? {
              ...item,
              ...(target_weight !== undefined ? { target_weight } : {}),
              ...(target_seconds !== undefined ? { target_seconds } : {}),
            }
          : item
      ),
    };
  });
  const quality = validateTrainingPlan(candidatePlan);
  const beforeKeys = new Set(validateTrainingPlan(beforePlan).errors.map(qualityIssueKey));
  const blocking = quality.errors.filter(
    (entry) => Number(entry.day_number) === Number(dayNumber) || !beforeKeys.has(qualityIssueKey(entry))
  );
  if (blocking.length && opts.quality_override !== true) {
    throw new PlanQualityError({ ok: false, errors: blocking, warnings: quality.warnings });
  }

  vals.push(day.id, ex.id);
  const info = db
    .prepare(`UPDATE plan_items SET ${sets.join(", ")} WHERE plan_day_id = ? AND exercise_id = ?`)
    .run(...vals);
  // A new target is a new prescription (prescription-authorship.ts).
  if (info.changes) restampSlot(Number(cur.id), cur, opts.by ?? "brain");
  if (
    opts.by === "person" &&
    ((target_weight !== undefined && target_weight !== cur.target_weight) ||
      (target_seconds !== undefined && target_seconds !== cur.target_seconds))
  )
    notePersonPlanEdit({ days: [Number(dayNumber)], lifts: [ex.name] });
  if (info.changes && opts.bump_cache !== false) afterSqliteCommit(bumpTrainingDataVersion);
  if (info.changes && opts.invalidate_day_read !== false) invalidateDayRead();
  return {
    updated: info.changes,
    day: dayNumber,
    exercise: ex.name,
    ...(target_weight !== undefined ? { target_weight } : {}),
    ...(target_seconds !== undefined ? { target_seconds } : {}),
    ...(clamps.length ? { clamped: clamps } : {}),
    ...(blocking.length ? { quality_override: true, quality } : {}),
  };
}

// The ONE place that knows the plan_items column shape. Every insert — savePlanDay
// and applyPlanChange's ADD — goes through it, so a schema
// column change is a single edit instead of three parallel 15-column statements.
// Omitted columns default to NULL (kind defaults to 'strength').
function insertPlanItem(row: {
  plan_day_id: number;
  position: number;
  exercise_id: number | null;
  sets?: number | null;
  rep_low?: number | null;
  rep_high?: number | null;
  target_weight?: number | null;
  note?: string | null;
  warmup_sets?: number | null;
  target_seconds?: number | null;
  kind?: string;
  target_distance_km?: number | null;
  target_duration_min?: number | null;
  target_zone?: string | null;
  interval_json?: string | null;
  superset_group?: number | null;
  // Omitted = a brand-new slot, authored now (stampForWrite with no prior). A rewrite
  // passes what stampForWrite decided for it (null included).
  prescribed_at?: string | null;
}) {
  return db
    .prepare(
      `INSERT INTO plan_items (plan_day_id, position, exercise_id, sets, rep_low, rep_high, target_weight, note, warmup_sets, target_seconds, kind, target_distance_km, target_duration_min, target_zone, interval_json, superset_group, prescribed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.plan_day_id,
      row.position,
      row.exercise_id ?? null,
      row.sets ?? null,
      row.rep_low ?? null,
      row.rep_high ?? null,
      row.target_weight ?? null,
      row.note ?? null,
      row.warmup_sets ?? null,
      row.target_seconds ?? null,
      row.kind ?? "strength",
      row.target_distance_km ?? null,
      row.target_duration_min ?? null,
      row.target_zone ?? null,
      row.interval_json ?? null,
      row.superset_group ?? null,
      row.prescribed_at === undefined ? stampForWrite(null, row, { by: "brain" }) : row.prescribed_at
    );
}

const COACH_NOTE_PREFIX = "Coach note: ";
const PLAN_ITEM_NOTE_LIMIT = 500;

// Cut `text` down to `maxLen` without ever landing mid-word: prefer the last
// complete sentence (a `.`/`!`/`?` followed by whitespace or the string's end),
// and fall back to the last whole word when there is no sentence break in the
// budget at all.
function truncateAtSentenceBoundary(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const slice = text.slice(0, maxLen);
  const sentence = slice.match(/^[\s\S]*[.!?](?=\s|$)/);
  if (sentence && sentence[0].trim()) return sentence[0].trimEnd();
  const lastSpace = slice.lastIndexOf(" ");
  return (lastSpace > 0 ? slice.slice(0, lastSpace) : slice).trimEnd();
}

// A stored note is at most two layers: the item's own base note (manual, or
// none) and the most recent "Coach note: ..." layer. Strip the coach layer
// (and anything after it — old stacked layers from before this fix) to get
// back the stable base the next adjustment should be appended to.
function stripCoachNoteLayer(note: string): string {
  const marker = note.indexOf(`\n${COACH_NOTE_PREFIX}`);
  if (marker >= 0) return note.slice(0, marker).trim();
  if (note.startsWith(COACH_NOTE_PREFIX)) return "";
  return note.trim();
}

function currentCoachNoteLayer(note: string): string | null {
  const marker = note.indexOf(`\n${COACH_NOTE_PREFIX}`);
  if (marker >= 0) return note.slice(marker + 1);
  if (note.startsWith(COACH_NOTE_PREFIX)) return note;
  return null;
}

// Preserve the coach's "why" at the exact exercise it changed. A plan item can
// already carry a useful manual note, so a background adjustment appends a compact
// rationale instead of overwriting it. Re-applying the same reason is idempotent.
// A NEW coach note REPLACES the previous coach-note layer rather than stacking on
// top of it — the note field is a stable prescription fact, not a log, so only the
// current rationale needs to survive. That also keeps the field bounded: without
// it, every adjustment call grew the note by another layer forever, and the final
// join eventually pushed the total past the 500-char column budget, silently
// truncating whatever was left mid-word (never the newest note's own fault).
function addCoachAdjustmentNote(planDayId: number, exerciseName: string, reason: unknown): number {
  const clean = truncateAtSentenceBoundary(
    String(reason ?? "")
      .trim()
      .replace(/\s+/g, " "),
    420
  );
  if (!clean) return 0;
  const row = db
    .prepare(
      `SELECT pi.id, pi.note FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id
      WHERE pi.plan_day_id = ? AND e.name = ?`
    )
    .get(planDayId, exerciseName) as any;
  if (!row) return 0;
  const adjustment = `${COACH_NOTE_PREFIX}${clean}`;
  const existing = String(row.note ?? "").trim();
  if (currentCoachNoteLayer(existing) === adjustment) return 0;
  const base = stripCoachNoteLayer(existing);
  const budget = PLAN_ITEM_NOTE_LIMIT - (base ? 1 : 0) - adjustment.length;
  const boundedBase = base && budget > 0 ? truncateAtSentenceBoundary(base, budget) : "";
  const note = [boundedBase, adjustment].filter(Boolean).join("\n");
  return Number(db.prepare(`UPDATE plan_items SET note = ? WHERE id = ?`).run(note || null, row.id).changes);
}

// Apply ONE coach proposal change to the plan — an UPSERT, unlike updateTarget
// (edit-only). It updates the matching prescription's target when the movement is
// already on that day, and ADDS the movement to the day when it isn't yet. That
// "add a back movement" intent is the coach's most natural plan edit, and it used
// to vanish silently: applyProposal looped updateTarget, whose UPDATE matched zero
// rows for an absent exercise (or threw "No exercise") — yet the proposal still
// flipped to "applied" and the UI claimed "✓ Applied". Returns the action taken so
// applyProposal can report honestly. clamp:true runs the apply-path safety clamp on
// an UPDATE (an ADD starts at the coach's conservative target as-is).
export interface PlanChange {
  day_number: number;
  exercise?: string;
  // Remove one prescription from the template. Logged history is untouched.
  remove?: boolean;
  target_weight?: number | null;
  target_seconds?: number | null;
  sets?: number | null;
  rep_low?: number | null;
  rep_high?: number | null;
  reason?: string | null;
  reason_provenance?: ReasonProvenance | null;
  note?: string | null;
  mode?: string | null;
  // A first-class SWAP: rotate one exercise out for another IN PLACE on a day
  // (the vary/rotate intent) — replaces the matching plan item's exercise while
  // keeping its slot + rep scheme, starting the new movement light (log actual).
  swap?: { from?: string | null; to?: string | null } | null;
  // A change SCOPED TO A DATE (YYYY-MM-DD): it lands now, and the first day after it the
  // slot goes back to what it held before (src/repo/plan-adaptations.ts). The proposal
  // apply records the restoration; applyPlanChange itself writes the change as any other.
  until?: string | null;
  // With `until`: a short overlay ON TOP of whatever the slot holds ('trip', the Brief's
  // one-day easier version) — it never re-scopes a race adaptation beneath it.
  layer?: "trip" | null;
}

// The stored week's quality report, as GET /api/plan/quality and get_plan_quality show
// it. It carries the stated-split check too (stated-split.ts): a week that departs from
// the split the athlete named reads as a `stated_split` WARNING here, never an error.
export function getPlanQuality() {
  return validateTrainingPlan(getPlan(), { volumeFloor: readVolumeFloorContext(), statedSplit: statedLiftSplit() });
}

function planModeQualityError(
  dayNumber: number,
  exercise: string,
  code: "reps_timed_incoherence",
  message: string
): PlanQualityError {
  return new PlanQualityError(
    {
      ok: false,
      errors: [{ severity: "error", code, message, day_number: dayNumber, exercises: [exercise] }],
      warnings: [],
    },
    message
  );
}

// Validation must use the same exercise identity/mode that persistence will use.
// findOrCreateExercise() reuses an existing canonical exercise even when an input
// omits `mode`; compiling the raw request first would therefore let a timed DB
// movement arrive with reps/load, pass as reps work, and then persist incoherently.
function withAuthoritativeExerciseModes(items: PlanItemInput[] = []): PlanItemInput[] {
  const existing = db.prepare(`SELECT name, mode FROM exercises`).all() as Array<{ name: string; mode: string | null }>;
  const byKey = new Map(existing.map((row) => [normalizedExerciseKey(row.name), row.mode]));
  return strengthItemsOnly(items).map((item) => {
    const exercise = String(item?.exercise ?? "").trim();
    const storedMode = exercise ? byKey.get(normalizedExerciseKey(exercise)) : null;
    const declaredMode = item.mode === "timed" || item.mode === "reps" ? item.mode : null;
    // Existing exercise identity is authoritative. A brand-new prescription with
    // target_seconds is the same timed inference validateTrainingPlan makes; make
    // it explicit here so findOrCreateExercise persists that exact conclusion.
    const mode =
      storedMode === "timed" || storedMode === "reps"
        ? storedMode
        : (declaredMode ?? (item.target_seconds != null ? "timed" : "reps"));
    return { ...item, mode };
  });
}

// Manual editor authority is explicit: invalid structure is reported before any
// write, but a deliberate editor/MCP caller may pass quality_override:true. Quality
// warnings are always returned so a human can distinguish "allowed" from "optimal".
/** Convert a hydrated plan-day item row into a PlanItemInput for rewrite. */
function planItemsToInput(items: any[]): PlanItemInput[] {
  return strengthItemsOnly(Array.isArray(items) ? items : []).map((it: any) => {
    return {
      kind: "strength" as const,
      exercise: String(it.exercise ?? "").trim(),
      sets: it.sets,
      rep_low: it.rep_low,
      rep_high: it.rep_high,
      target_weight: it.target_weight,
      note: it.note ?? null,
      warmup_sets: it.warmup_sets ?? null,
      target_seconds: it.target_seconds ?? null,
      mode: it.mode ?? null,
      superset_group: it.superset_group ?? null,
    };
  });
}

/**
 * Rewrite one day's items into effect order (compounds → accessories → finishers).
 * No-op when already ordered. Used by the Plan gallery's quiet
 * "Order for effect" — never silent on GET.
 */
export function orderPlanDayForEffect(day_number: number) {
  const day = getPlanDay(day_number);
  if (!day) return null;
  const inputs = planItemsToInput(day.items ?? []);
  if (!planItemsOutOfOrder(inputs)) {
    return { ok: true as const, day, changed: false };
  }
  const result = savePlanDayChecked(
    day_number,
    String(day.name || `Day ${day_number}`),
    day.focus ?? null,
    orderPlanItemsForEffect(inputs)
  );
  return { ...result, changed: true };
}

export function savePlanDayChecked(
  day_number: number,
  name: string,
  focus: string | null,
  items: PlanItemInput[],
  opts: { quality_override?: boolean; day_type?: string | null; by?: PrescriptionWriter } = {}
) {
  const before = validateTrainingPlan(getPlan());
  // A rest day is refused BEFORE anything is read or validated: it is not a plan row
  // any more, and the athlete's words for it belong on the calendar.
  const dayType = resolvePlanDayType(opts.day_type);
  const normalizedItems = withAuthoritativeExerciseModes(items);
  const candidate = getPlan().filter((day: any) => Number(day.day_number) !== Number(day_number));
  candidate.push({ day_number, name, focus, day_type: dayType, items: normalizedItems });
  candidate.sort((a: any, b: any) => Number(a.day_number) - Number(b.day_number));
  const quality = validateTrainingPlan(candidate, { volumeFloor: readVolumeFloorContext() });
  const beforeKeys = new Set(before.errors.map(qualityIssueKey));
  const blocking = quality.errors.filter(
    (entry) => Number(entry.day_number) === Number(day_number) || !beforeKeys.has(qualityIssueKey(entry))
  );
  if (blocking.length && !opts.quality_override) {
    throw new PlanQualityError({ ok: false, errors: blocking, warnings: quality.warnings });
  }
  const day = savePlanDay(day_number, name, focus, normalizedItems, { by: opts.by });
  return { ok: true, day, quality, quality_override: blocking.length > 0 };
}

export function replacePlanChecked(
  days: {
    day_number?: number;
    name?: string;
    focus?: string | null;
    day_type?: string | null;
    items?: PlanItemInput[];
  }[],
  opts: { quality_override?: boolean; keepScaffolds?: boolean; by?: PrescriptionWriter } = {}
) {
  const normalized = strengthDaysOnly(days, { keepScaffolds: opts.keepScaffolds }).map((day) => ({
    ...day,
    items: withAuthoritativeExerciseModes(day.items),
  }));
  const quality = validateTrainingPlan(normalized, { volumeFloor: readVolumeFloorContext() });
  if (!quality.ok && !opts.quality_override) throw new PlanQualityError(quality);
  const plan = replacePlan(normalized, { keepScaffolds: opts.keepScaffolds, by: opts.by });
  return { ok: true, plan, quality, quality_override: !quality.ok };
}

function assertNoRedundantPress(dayItems: Array<{ ex_name: string }>, incoming: string, except?: string): void {
  const pattern = pressSlotKey(incoming);
  if (!pattern) return;
  const duplicate = dayItems.find((row) => row.ex_name !== except && pressSlotKey(row.ex_name) === pattern);
  if (duplicate) {
    throw new Error(`Cannot add ${incoming}: day already has the same press angle (${duplicate.ex_name})`);
  }
}

export function applyPlanChange(
  c: PlanChange,
  opts: {
    clamp?: boolean;
    defer_cache_bump?: boolean;
    defer_day_read_invalidation?: boolean;
    // What the plan held before THIS revision started writing. Only the set-reduction
    // step reads it, so that N changes naming one item still move it a single step.
    revision_baseline?: Map<string, PlanPrescription>;
    /** A person asked for this change: an implement they name is a lift of its own. */
    by_person?: boolean;
  } = {}
): {
  action: "updated" | "added" | "swapped" | "removed" | "unchanged";
  day: number;
  exercise: string;
  from?: string;
  updated?: number;
  unchanged?: "same_lift";
  sets?: number | null;
  prior_sets?: number | null;
  rep_low?: number | null;
  rep_high?: number | null;
  target_weight?: number | null;
  target_seconds?: number | null;
  mode?: string | null;
  clamped?: ClampAdjustment[];
} {
  const dayNumber = Number(c.day_number);
  const day = db.prepare(`SELECT id FROM plan_days WHERE day_number = ?`).get(dayNumber) as any;
  if (!day) throw new Error(`No plan day ${dayNumber}`);

  // SWAP: replace one movement in place (the rotate/vary intent). Handled before the
  // name-match path because a swap change carries {from,to}, not a single `exercise`.
  if (c.swap && (c.swap.from || c.swap.to)) {
    const result = applyPlanSwap(day.id, dayNumber, c, opts);
    if (result.updated && opts.defer_cache_bump !== true) afterSqliteCommit(bumpTrainingDataVersion);
    if (result.updated && opts.defer_day_read_invalidation !== true) invalidateDayRead();
    return result;
  }

  const name = String(c.exercise ?? "").trim();
  if (!name) throw new Error("exercise required");

  // Find the matching strength item already on this day — exact name first, then a
  // normalized-key drift match (so a tweak phrased "DB Row" updates an existing
  // "Single-Arm DB Row" instead of adding a near-duplicate). Only when NOTHING on
  // the day matches is this treated as an ADD.
  const dayItems = db
    .prepare(
      `SELECT e.name AS ex_name, pi.exercise_id AS exercise_id
       FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id
      WHERE pi.plan_day_id = ? AND (pi.kind IS NULL OR pi.kind != 'cardio')`
    )
    .all(day.id) as any[];
  const norm = normalizeExerciseName(name);
  const key = normalizedExerciseKey(name);
  // Last, THE resolver: a change naming the slot's lift by another spelling ("DB Bicep
  // Curl" for a slot holding "Dumbbell Biceps Curl") updates that slot. Without this tier
  // it fell through to the ADD below, whose create chokepoint resolves to the SAME row —
  // one lift twice on one day.
  const resolvedId = (() => {
    try {
      return resolveExerciseName(name).exercise_id;
    } catch {
      return null;
    }
  })();
  const match =
    dayItems.find((r) => normalizeExerciseName(r.ex_name) === norm) ??
    dayItems.find((r) => normalizedExerciseKey(r.ex_name) === key) ??
    (resolvedId == null ? undefined : dayItems.find((r) => Number(r.exercise_id) === Number(resolvedId)));

  // REMOVE: exact/canonical matching keeps a model spelling drift from leaving the
  // duplicate behind. It deletes only the plan prescription; session history remains.
  if (c.remove === true || Number(c.sets) === 0) {
    if (!match) throw new Error(`"${name}" is not on day ${dayNumber} to remove`);
    const info = db
      .prepare(
        `DELETE FROM plan_items
        WHERE plan_day_id = ? AND exercise_id = (SELECT id FROM exercises WHERE name = ?)`
      )
      .run(day.id, match.ex_name);
    if (!info.changes) throw new Error(`"${match.ex_name}" could not be removed from day ${dayNumber}`);
    if (opts.defer_cache_bump !== true) afterSqliteCommit(bumpTrainingDataVersion);
    if (opts.defer_day_read_invalidation !== true) invalidateDayRead();
    return { action: "removed", day: dayNumber, exercise: match.ex_name, updated: Number(info.changes) };
  }

  const tw = c.target_weight !== undefined && c.target_weight !== null ? Number(c.target_weight) : undefined;
  const ts = c.target_seconds !== undefined && c.target_seconds !== null ? Number(c.target_seconds) : undefined;

  if (match) {
    const current = db
      .prepare(
        `SELECT pi.id, pi.exercise_id, pi.sets, pi.rep_low, pi.rep_high, pi.target_weight, pi.target_seconds,
                pi.prescribed_at, e.mode
         FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id
        WHERE pi.plan_day_id = ? AND e.name = ?`
      )
      .get(day.id, match.ex_name) as any;
    const requestedMode = c.mode === "timed" || c.mode === "reps" ? c.mode : null;
    if (requestedMode && requestedMode !== current?.mode) {
      throw new Error(`Cannot change mode for existing exercise "${match.ex_name}" through a plan update`);
    }
    const priorSets = Number.isFinite(Number(current?.sets)) ? Math.trunc(Number(current.sets)) : null;
    const boundedSets = boundPrescriptionInt("sets", match.ex_name, c.sets, 1, 20);
    // The absolute 1–20 bound above answers "is this a supported number"; the step
    // clamp answers "is this a supported MOVE from where the plan stood when this
    // revision began" — the baseline, when the caller supplied one, so repeated
    // changes on one item cannot each take their own step.
    const baselineKey = planPrescriptionKey(dayNumber, match.ex_name);
    const baselineSets = baselineKey ? opts.revision_baseline?.get(baselineKey)?.sets : undefined;
    const stepFrom = Number.isFinite(Number(baselineSets)) ? Math.trunc(Number(baselineSets)) : priorSets;
    const steppedSets = opts.clamp
      ? clampSetReductionStep(match.ex_name, stepFrom, boundedSets.value)
      : { value: boundedSets.value, adjustment: null as ClampAdjustment | null };
    const boundedRepLow = boundPrescriptionInt("rep_low", match.ex_name, c.rep_low, 1, 100);
    const boundedRepHigh = boundPrescriptionInt("rep_high", match.ex_name, c.rep_high, 1, 100);
    const volumeClamps = [
      boundedSets.adjustment,
      steppedSets.adjustment,
      boundedRepLow.adjustment,
      boundedRepHigh.adjustment,
    ].filter((entry): entry is ClampAdjustment => !!entry);
    const nextRepLow = boundedRepLow.value ?? current?.rep_low;
    const nextRepHigh = boundedRepHigh.value ?? current?.rep_high;
    if (nextRepLow != null && nextRepHigh != null && Number(nextRepLow) > Number(nextRepHigh)) {
      throw new Error(`rep_low cannot exceed rep_high for "${match.ex_name}"`);
    }
    let updated = 0;
    const clamped: ClampAdjustment[] = [...volumeClamps];
    if (tw !== undefined || ts !== undefined) {
      // Proposal application owns one savepoint for the full change set. Defer
      // the in-memory cache bump until that savepoint commits so a later failed
      // change cannot invalidate caches for SQL that was rolled back.
      const r = updateTarget(dayNumber, match.ex_name, tw, ts, {
        clamp: opts.clamp,
        bump_cache: opts.defer_cache_bump !== true,
        invalidate_day_read: false,
      }) as any;
      updated += Number(r.updated) || 0;
      if (Array.isArray(r.clamped)) clamped.push(...r.clamped);
    }
    // A bounded session edit commonly changes volume/reps without changing load
    // (e.g. make today's incline press one easy set). These fields used to be
    // silently ignored, leaving the old prescription while chat claimed success.
    const sets: string[] = [];
    const vals: any[] = [];
    const addInt = (column: "sets" | "rep_low" | "rep_high", value: number | null) => {
      if (value == null) return;
      sets.push(`${column} = ?`);
      vals.push(value);
    };
    addInt("sets", steppedSets.value);
    addInt("rep_low", boundedRepLow.value);
    addInt("rep_high", boundedRepHigh.value);
    if (sets.length) {
      vals.push(day.id, match.ex_name);
      updated += Number(
        db
          .prepare(
            `UPDATE plan_items SET ${sets.join(", ")}
          WHERE plan_day_id = ? AND exercise_id = (SELECT id FROM exercises WHERE name = ?)`
          )
          .run(...vals).changes
      );
    }
    // `note` is the stable prescription fact; `reason` is proposal narrative and
    // belongs in the decision ledger. Keeping them separate prevents a weekly
    // template (and any daily snapshot copied from it) from freezing an old story.
    const adjustmentReason = normalizeHistoricalReason(
      c.note,
      validReasonProvenance(c.reason_provenance) ? c.reason_provenance : null
    );
    updated += addCoachAdjustmentNote(day.id, match.ex_name, adjustmentReason);
    if (!updated) throw new Error(`No supported prescription fields supplied for "${match.ex_name}"`);
    // Judged once over the whole change (target + reps + sets) against the slot as the
    // change found it — a brain's set step alone is not a new prescription.
    if (current?.id != null) restampSlot(Number(current.id), current, "brain");
    const stored = db
      .prepare(
        `SELECT pi.sets, pi.rep_low, pi.rep_high, pi.target_weight, pi.target_seconds, e.mode
         FROM plan_items pi JOIN exercises e ON e.id=pi.exercise_id
        WHERE pi.plan_day_id=? AND e.name=?`
      )
      .get(day.id, match.ex_name) as any;
    // updateTarget owns the cache bump for load edits; a volume/note-only update
    // must do the same here. Proposal savepoints defer both signals until commit.
    if (tw === undefined && ts === undefined && opts.defer_cache_bump !== true)
      afterSqliteCommit(bumpTrainingDataVersion);
    if (opts.defer_day_read_invalidation !== true) invalidateDayRead();
    return {
      action: "updated",
      day: dayNumber,
      exercise: match.ex_name,
      updated,
      sets: stored?.sets ?? null,
      // What this item's volume WAS before the change — the only record of where a
      // reduction has to climb back to, since nothing downstream can re-derive it.
      prior_sets: priorSets,
      rep_low: stored?.rep_low ?? null,
      rep_high: stored?.rep_high ?? null,
      target_weight: stored?.target_weight ?? null,
      target_seconds: stored?.target_seconds ?? null,
      mode: stored?.mode ?? null,
      ...(clamped.length ? { clamped } : {}),
    };
  }

  // ADD: the movement isn't on this day yet. Create the exercise if needed (its
  // group auto-classifies), then append it with the change's prescription + sensible
  // defaults, carrying the coach's reason as the note so the "why" survives.
  assertNoRedundantPress(dayItems, name);
  // Seconds make it timed work; a load beside them is a loaded carry/hold.
  const timed = ts !== undefined;
  const boundedSets = boundPrescriptionInt("sets", name, c.sets, 1, 20);
  const boundedRepLow = boundPrescriptionInt("rep_low", name, c.rep_low, 1, 100);
  const boundedRepHigh = boundPrescriptionInt("rep_high", name, c.rep_high, 1, 100);
  const volumeClamps = [boundedSets.adjustment, boundedRepLow.adjustment, boundedRepHigh.adjustment].filter(
    (entry): entry is ClampAdjustment => !!entry
  );
  const sets = boundedSets.value ?? 3;
  const repLow = boundedRepLow.value ?? (timed ? null : 8);
  const repHigh = boundedRepHigh.value ?? (timed ? null : 12);
  if (repLow != null && repHigh != null && repLow > repHigh) {
    throw new Error(`rep_low cannot exceed rep_high for "${name}"`);
  }
  const ex = findOrCreateExercise(name, undefined, undefined, c.mode ?? (timed ? "timed" : "reps"));
  // The create chokepoint has tiers past the resolver (a cleaned spelling, a station word);
  // one that lands on a lift ALREADY on this day is an update of that slot under its stored
  // name, never a second copy of it.
  if (ex && dayItems.some((r) => Number(r.exercise_id) === Number(ex.id))) {
    return applyPlanChange({ ...c, exercise: String(ex.name) }, opts);
  }
  const requestedMode = c.mode === "timed" || c.mode === "reps" ? c.mode : null;
  if (requestedMode && ex.mode !== requestedMode) {
    throw new Error(`Exercise "${ex.name}" already uses ${ex.mode ?? "an unknown"} mode, not ${requestedMode}`);
  }
  if (ex.mode === "reps" && ts !== undefined) {
    const message = `Cannot set target_seconds on reps-based exercise "${ex.name}"`;
    throw planModeQualityError(dayNumber, ex.name, "reps_timed_incoherence", message);
  }
  const pos = (
    db.prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS p FROM plan_items WHERE plan_day_id = ?`).get(day.id) as any
  ).p;
  const stableNote = normalizeHistoricalReason(
    c.note,
    validReasonProvenance(c.reason_provenance) ? c.reason_provenance : null
  );
  const safeLoad = opts.clamp
    ? canonicalizeAgentPrescriptionLoad(ex, "add", {
        ...(tw !== undefined ? { target_weight: tw } : {}),
        ...(ts !== undefined ? { target_seconds: ts } : {}),
      })
    : { target_weight: tw, target_seconds: ts, adjustments: [] as ClampAdjustment[] };
  const targetWeight = Object.hasOwn(safeLoad, "target_weight") ? safeLoad.target_weight : null;
  const targetSeconds = Object.hasOwn(safeLoad, "target_seconds") ? safeLoad.target_seconds : null;
  const hasStoredPrescription = targetWeight != null || targetSeconds != null;
  const reasonCarriesBaseline =
    /(?:start|begin)\s+(?:very\s+)?light/i.test(String(c.reason ?? "")) &&
    /log\b[^.]{0,60}\b(?:actual|working)/i.test(String(c.reason ?? ""));
  const note = (
    stableNote ||
    (!hasStoredPrescription || reasonCarriesBaseline ? "NEW — start light, log your actual working value." : "")
  ).slice(0, 500) || null;
  const addClamps = [...volumeClamps, ...safeLoad.adjustments];
  insertPlanItem({
    plan_day_id: day.id,
    position: pos,
    exercise_id: ex.id,
    sets,
    rep_low: repLow,
    rep_high: repHigh,
    target_weight: targetWeight ?? null,
    note,
    target_seconds: targetSeconds ?? null,
    kind: "strength",
  });
  if (opts.defer_cache_bump !== true) afterSqliteCommit(bumpTrainingDataVersion);
  if (opts.defer_day_read_invalidation !== true) invalidateDayRead();
  return {
    action: "added",
    day: dayNumber,
    exercise: ex.name,
    updated: 1,
    sets,
    rep_low: repLow,
    rep_high: repHigh,
    target_weight: targetWeight ?? null,
    target_seconds: targetSeconds ?? null,
    mode: ex.mode ?? null,
    ...(addClamps.length ? { clamped: addClamps } : {}),
  };
}

// ---- what a movement ENTERING the plan starts at, and how that is said -------
// GROUNDING IS SERVER CODE, NOT MODEL JUDGEMENT. Every way a movement enters the
// plan — the agent's swap proposal, the deterministic vary/introduce swap built in
// progression.ts, and the append-instead-of-dead-end path when nothing on the plan
// trains it — lands on one of the two writers below, and only the agent path ever
// carried a target. So a lift with 95 lb × 10 × 3 in its logs one day earlier
// arrived with a NULL target and "start light" under it. The tiers run for all of
// them:
//   1. an incoming target that was supplied and survived the clamp,
//   2. the incoming movement's OWN recent working history (never the outgoing
//      lift's load — that never transfers),
//   2b. with no history of its own (or only a stale one and a learned ratio), the
//      movement UNIT's start (variant-start.ts): a current sibling's working load
//      across a learned or table ratio, under NEW_VARIANT_START_FACTOR, rounded down
//      to the lift's step — stored, the slot stamped untested,
//   3. a conservative starting idea from a RELATED lift the athlete does train
//      (see related-lift.ts), phrased as an idea rather than a settled number,
//   4. the baseline-establishing "start light, log your actual working value."
// A load-limiting constraint note stops at tier 4 by design: the note is the
// authority and the athlete logs a tolerated value first.
type SwapGrounding =
  | { kind: "direct"; label: string }
  | { kind: "related"; label: string; source: string }
  | { kind: "unit"; label: string; source: string }
  | null;

const GROUNDED_START_NOTES: readonly [(lead: string, load: string) => string, ...((lead: string, load: string) => string)[]] = [
  (lead, load) => `${lead} — picking up from your last working ${load}.`,
  (lead, load) => `${lead} — starting at ${load}, where you left this one.`,
  (lead, load) => `${lead} — your own logs put this at ${load}, so that's the start.`,
];

const RELATED_START_NOTES: readonly [
  (lead: string, source: string, load: string) => string,
  ...((lead: string, source: string, load: string) => string)[],
] = [
  (lead, source, load) =>
    `${lead} — nothing logged on this one yet; your ${source} suggests starting around ${load}. Log what you actually lift.`,
  (lead, source, load) =>
    `${lead} — no history here yet, but ${source} puts a sensible start near ${load}. Log the real number.`,
  (lead, source, load) =>
    `${lead} — untested so far; going off your ${source}, somewhere around ${load} is a fair start. Log what it really is.`,
];

// Tier 2b: a STORED first target from the movement unit (variant-start.ts) — a sibling
// variant's current working load read across a ratio, under a caution factor, rounded down.
const UNIT_START_NOTES: readonly [
  (lead: string, source: string, load: string) => string,
  ...((lead: string, source: string, load: string) => string)[],
] = [
  (lead, source, load) =>
    `${lead} — new to you, so it starts a little under what your ${source} suggests, at ${load}. Log what you actually lift.`,
  (lead, source, load) =>
    `${lead} — your ${source} puts a comfortable first session at ${load}; the log takes it from there.`,
  (lead, source, load) =>
    `${lead} — starting on the light side of your ${source}, at ${load}, so the first session is about the groove.`,
];

function swapLoadLabel(weight: number): string {
  return weight < 0 ? `${Math.abs(weight)} lb assist` : `${weight} lb`;
}

// Tiers 2 and 3 for ANY movement entering the plan. Its own logged reality first,
// then a conservative idea off a related lift; a load-limiting note skips both.
// Timed work reads seconds and is never anchored to a sibling movement (a hold
// belongs to its exact grip — see recentWorkingSeconds).
function groundIncomingMovement(ex: {
  name: string;
  mode?: string | null;
  constraint_note?: string | null;
  muscle_group?: string | null;
}): { target_weight: number | null; target_seconds: number | null; grounding: SwapGrounding } {
  const none = { target_weight: null, target_seconds: null, grounding: null };
  const loggedLoad = (): number | null => theirWeight(ex.name, recentWorkingWeight(ex.name));
  if (constraintLimitsLoad(ex.constraint_note)) return none;
  if (ex.mode === "timed") {
    const ownSeconds = recentWorkingSeconds(ex.name);
    if (ownSeconds == null) return none;
    const seconds = Math.round(ownSeconds);
    // A loaded carry/hold carries its own logged load with the time (never a sibling's).
    const ownLoad = loggedLoad();
    return {
      target_weight: ownLoad,
      target_seconds: seconds,
      grounding: { kind: "direct", label: ownLoad != null ? `${seconds}s at ${swapLoadLabel(ownLoad)}` : `${seconds}s` },
    };
  }
  // A bodyweight rung for someone with nothing to load it with starts as itself: a gym
  // history or a sibling lift must not put a number on it (bodyweight-progress.ts).
  if (ladderRungInForce(ex.name)) return none;
  const ownWeight = loggedLoad();
  // TIER 2b, THE UNIT (variant-start.ts). No history of its own (or only a stale one with a
  // learned ratio on record): a sibling variant's current working load across the unit's
  // ratio, a caution factor under it, rounded down to the lift's step — STORED, unlike the
  // related-lift idea below, because the slot is stamped untested by the write (nothing
  // judges it until lifted) and the engine's plan-ahead rule re-grounds a high guess down
  // to what the log shows. No ratio: the tiers below answer exactly as before.
  const unitIdea = enteringVariantStart(ex.name, ex.muscle_group ?? null, ownWeight);
  const unitWeight = unitIdea ? theirWeight(ex.name, unitIdea.weight) : null;
  const unitStart = unitIdea && unitWeight != null ? { ...unitIdea, weight: unitWeight } : null;
  if (unitStart)
    return {
      target_weight: unitStart.weight,
      target_seconds: null,
      grounding: { kind: "unit", label: swapLoadLabel(unitStart.weight), source: unitStart.source },
    };
  if (ownWeight != null)
    return {
      target_weight: ownWeight,
      target_seconds: null,
      grounding: { kind: "direct", label: swapLoadLabel(ownWeight) },
    };
  // TIER 3 IS ADVISORY AND IS NEVER STORED. The related-lift number is a starting
  // idea, and a stored idea stops being one: progression grounds every future step
  // at `Math.max(planWeight, recentWorkingWeight)`, so an estimate written into
  // plan_items.target_weight becomes a floor the athlete cannot log their way below
  // — 185 × 0.80 = 145 on someone who really inclines 135 would survive every
  // subsequent session, keep planBehind false, and even deload off the guess. So the
  // target stays NULL (exactly the pre-grounding behavior, which fell through to
  // real logged weight) and only the GROUNDING travels, to carry the idea in the
  // note. The number itself reaches the athlete through the live prescription
  // instead — see the no-history branch of repsPrescription — where the first
  // logged set replaces it outright.
  const relatedIdea = relatedLiftStart(ex.name);
  const relatedWeight = relatedIdea ? theirWeight(ex.name, relatedIdea.weight) : null;
  const related = relatedIdea && relatedWeight != null ? { ...relatedIdea, weight: relatedWeight } : null;
  if (related)
    return {
      target_weight: null,
      target_seconds: null,
      grounding: { kind: "related", label: swapLoadLabel(related.weight), source: related.source_exercise },
    };
  return none;
}

// `lead` is the stable fact about HOW the movement got here ("Rotated in for Bench
// Press", "Added as a fresh variation for Hack Squat"); this adds exactly one
// starting cue in the register the grounding earned. The rationale for the change
// itself stays in the proposal and decision ledger — the reusable plan note never
// repeats it.
function movementStartNote(
  lead: string,
  exercise: string,
  grounding: SwapGrounding,
  hasStoredPrescription: boolean
): string {
  const date = localDateISO();
  const key = (code: string) => `${code}:${normalizedExerciseKey(exercise)}`;
  if (grounding?.kind === "direct")
    return pickDayVariant(GROUNDED_START_NOTES, date, key("movement_grounded"))(lead, grounding.label);
  if (grounding?.kind === "related")
    return pickDayVariant(RELATED_START_NOTES, date, key("movement_related"))(lead, grounding.source, grounding.label);
  if (grounding?.kind === "unit")
    return pickDayVariant(UNIT_START_NOTES, date, key("movement_unit"))(lead, grounding.source, grounding.label);
  return `${lead}${hasStoredPrescription ? "." : " — start light, log your actual working value."}`;
}

// Replace one exercise IN PLACE on a day (the swap/rotate intent). Finds the plan
// item for `from` (exact name, then a normalized-key drift match), points it at the
// resolved `to` exercise, keeps the slot (position/sets/reps/superset), and grounds
// the new movement through the tiers above; load never transfers from the outgoing
// variation. Throws when `from` isn't on the day (so applyProposal reports it
// honestly) or `to` is missing.
function applyPlanSwap(
  dayId: number,
  dayNumber: number,
  change: PlanChange,
  opts: { clamp?: boolean; by_person?: boolean } = {}
): {
  action: "swapped" | "unchanged";
  day: number;
  exercise: string;
  from: string;
  updated: number;
  unchanged?: "same_lift";
  sets: number | null;
  rep_low: number | null;
  rep_high: number | null;
  target_weight: number | null;
  target_seconds: number | null;
  mode: string | null;
  clamped?: ClampAdjustment[];
} {
  const swap = change.swap ?? {};
  const fromName = String(swap.from ?? "").trim();
  const toName = String(swap.to ?? "").trim();
  if (!fromName) throw new Error("swap.from required");
  if (!toName) throw new Error("swap.to required");

  const dayItems = db
    .prepare(
      `SELECT pi.id AS id, pi.target_weight AS target_weight, pi.target_seconds AS target_seconds,
            pi.sets AS sets, pi.rep_low AS rep_low, pi.rep_high AS rep_high,
            pi.exercise_id AS exercise_id, e.name AS ex_name, e.mode AS mode
       FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id
      WHERE pi.plan_day_id = ? AND (pi.kind IS NULL OR pi.kind != 'cardio')`
    )
    .all(dayId) as any[];
  const fromNorm = normalizeExerciseName(fromName);
  const fromKey = normalizedExerciseKey(fromName);
  // Tier 3 (movementKey): the plan may name a different IMPLEMENT for the same slot
  // ("DB Bench Press" on the plan, "Barbell Bench Press" in the logs) — the swap
  // still targets that slot rather than erroring on a lift the athlete demonstrably
  // trains. Exact/normalized matches always win first.
  const fromMove = movementKey(fromName);
  const match =
    dayItems.find((r) => normalizeExerciseName(r.ex_name) === fromNorm) ??
    dayItems.find((r) => normalizedExerciseKey(r.ex_name) === fromKey) ??
    dayItems.find((r) => movementKey(r.ex_name) === fromMove);
  if (!match) throw new Error(`"${fromName}" is not on day ${dayNumber} to swap out`);

  // A swap into the lift's own other spelling ("DB Bicep Curl" for a slot holding
  // "Dumbbell Biceps Curl") is not a rotation: rewriting the slot would stamp it fresh,
  // replace its note with "Rotated in for <itself>" and re-ground its target. The slot
  // stays exactly as it is and the apply reports it unchanged (updated 0), so a lone
  // self-swap reads as nothing to change and one inside a larger proposal never fails it.
  const sameLift = (id: unknown): boolean => id != null && Number(id) === Number(match.exercise_id);
  const unchanged = (exercise: string) => ({
    action: "unchanged" as const,
    day: dayNumber,
    exercise,
    from: match.ex_name,
    updated: 0,
    unchanged: "same_lift" as const,
    sets: match.sets ?? null,
    rep_low: match.rep_low ?? null,
    rep_high: match.rep_high ?? null,
    target_weight: match.target_weight ?? null,
    target_seconds: match.target_seconds ?? null,
    mode: match.mode ?? null,
  });
  if (sameLift(resolveExerciseName(toName).exercise_id)) return unchanged(match.ex_name);

  // Resolve (or create) the incoming movement — its group + mode auto-classify from
  // the name (findOrCreateExercise applies detectExerciseMode when mode is omitted).
  assertNoRedundantPress(dayItems, toName, match.ex_name);
  const requestedMode = change.mode === "timed" || change.mode === "reps" ? change.mode : undefined;
  // Same movement on another implement ("Cable Lateral Raise" for "Lateral Raise"): when a
  // person asks, the resolver above has had its say and the station word is not folded away.
  const ownImplement =
    opts.by_person === true &&
    movementKey(toName) === movementKey(match.ex_name) &&
    normalizedExerciseKey(toName) !== normalizedExerciseKey(match.ex_name);
  const toEx = findOrCreateExercise(toName, undefined, undefined, requestedMode, { ownImplement });
  if (ownImplement && toEx.id !== match.exercise_id) keepApart(Number(toEx.id), Number(match.exercise_id));
  // The create chokepoint has tiers past the resolver (a cleaned spelling, a station
  // word); one of them landing on the slot's own row is the same no-op.
  if (sameLift(toEx?.id)) return unchanged(String(toEx.name));
  if (requestedMode && toEx.mode !== requestedMode) {
    throw new Error(`Exercise "${toEx.name}" already uses ${toEx.mode ?? "an unknown"} mode, not ${requestedMode}`);
  }
  if (toEx.mode === "reps" && change.target_seconds != null) {
    const message = `Cannot set target_seconds on reps-based exercise "${toEx.name}"`;
    throw planModeQualityError(dayNumber, toEx.name, "reps_timed_incoherence", message);
  }
  const timed = toEx.mode === "timed";
  let targetWeight =
    change.target_weight != null && Number.isFinite(Number(change.target_weight)) ? Number(change.target_weight) : null;
  let targetSeconds =
    change.target_seconds != null && Number.isFinite(Number(change.target_seconds))
      ? Number(change.target_seconds)
      : null;
  // The slot's existing duration is the LAST resort for a timed rotation — the
  // incoming hold's own logged times (below) describe it better than the outgoing
  // movement's prescription does.
  const inheritedSeconds = timed && !opts.clamp ? (match.target_seconds ?? null) : null;
  const boundedSets = boundPrescriptionInt("sets", toEx.name, change.sets, 1, 20);
  const boundedRepLow = boundPrescriptionInt("rep_low", toEx.name, change.rep_low, 1, 100);
  const boundedRepHigh = boundPrescriptionInt("rep_high", toEx.name, change.rep_high, 1, 100);
  const clamps = [boundedSets.adjustment, boundedRepLow.adjustment, boundedRepHigh.adjustment].filter(
    (entry): entry is ClampAdjustment => !!entry
  );
  if (opts.clamp) {
    const safeLoad = canonicalizeAgentPrescriptionLoad(toEx, "swap", {
      ...(targetWeight != null ? { target_weight: targetWeight } : {}),
      ...(targetSeconds != null ? { target_seconds: targetSeconds } : {}),
    });
    if (targetWeight != null) targetWeight = safeLoad.target_weight ?? null;
    if (targetSeconds != null) targetSeconds = safeLoad.target_seconds ?? null;
    clamps.push(...safeLoad.adjustments);
  }
  targetWeight = theirWeight(toEx.name, targetWeight);
  const suppliedPrescription = targetWeight != null || targetSeconds != null;
  // Tiers 2 and 3, and they run on EVERY swap — a proposal that happened to carry
  // no number is not evidence the athlete has never done this movement.
  let grounding: SwapGrounding = null;
  if (!suppliedPrescription) {
    const grounded = groundIncomingMovement(toEx);
    grounding = grounded.grounding;
    if (grounded.target_weight != null) targetWeight = grounded.target_weight;
    if (grounded.target_seconds != null) targetSeconds = grounded.target_seconds;
  }
  if (timed && targetSeconds == null) targetSeconds = inheritedSeconds;
  const hasStoredPrescription = targetWeight != null || targetSeconds != null;
  const note = movementStartNote(
    `Rotated in for ${match.ex_name}`,
    toEx.name,
    grounding,
    hasStoredPrescription
  ).slice(0, 500);
  const sets = boundedSets.value;
  const repLow = boundedRepLow.value;
  const repHigh = boundedRepHigh.value;
  const finalRepLow = repLow ?? match.rep_low ?? null;
  const finalRepHigh = repHigh ?? match.rep_high ?? null;
  if (finalRepLow != null && finalRepHigh != null && Number(finalRepLow) > Number(finalRepHigh)) {
    throw new Error(`rep_low cannot exceed rep_high for "${toEx.name}"`);
  }
  const info = db
    .prepare(
      `UPDATE plan_items SET exercise_id = ?, target_weight = ?, target_seconds = ?, note = ?,
       sets = COALESCE(?, sets), rep_low = COALESCE(?, rep_low), rep_high = COALESCE(?, rep_high),
       prescribed_at = ?
     WHERE id = ?`
    )
    .run(toEx.id, targetWeight, targetSeconds, note, sets, repLow, repHigh, stampNow("brain"), match.id);
  return {
    action: "swapped",
    day: dayNumber,
    exercise: toEx.name,
    from: match.ex_name,
    updated: Number(info.changes),
    sets: sets ?? match.sets ?? null,
    rep_low: finalRepLow,
    rep_high: finalRepHigh,
    target_weight: targetWeight,
    target_seconds: targetSeconds,
    mode: toEx.mode ?? null,
    ...(clamps.length ? { clamped: clamps } : {}),
  };
}

// Append one exercise to an existing plan day — the graceful landing for a rotate-in
// whose `from` isn't represented anywhere on the plan (nothing to swap out, but the
// athlete asked for the movement, so it lands on the day that already trains that
// area instead of dead-ending). Conservative slot defaults (3×8-12 / 30s hold), and
// the SAME grounding tiers a swap gets: arriving by the append path rather than the
// swap path is not evidence the athlete has never done this movement. `lead` is the
// stable fact about how it got here; movementStartNote adds the starting cue the
// grounding earned. Null when the day doesn't exist.
export function addExerciseToPlanDay(
  dayNumber: number,
  name: string,
  lead?: string | null
): { day: number; exercise: string } | null {
  // A legacy rest row is not a plan day (migration 110), so it is never a landing spot.
  const day = db
    .prepare(`SELECT id FROM plan_days WHERE day_number = ? AND COALESCE(day_type, 'training') != 'rest'`)
    .get(Number(dayNumber)) as any;
  if (!day) return null;
  const dayItems = db
    .prepare(
      `SELECT e.name AS ex_name
       FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id
      WHERE pi.plan_day_id = ? AND (pi.kind IS NULL OR pi.kind != 'cardio')`
    )
    .all(day.id) as Array<{ ex_name: string }>;
  assertNoRedundantPress(dayItems, String(name ?? "").trim());
  const ex = findOrCreateExercise(String(name ?? "").trim());
  const pos = (
    db.prepare(`SELECT COALESCE(MAX(position), 0) + 1 AS p FROM plan_items WHERE plan_day_id = ?`).get(day.id) as any
  ).p;
  const timed = ex.mode === "timed";
  const grounded = groundIncomingMovement(ex);
  const targetWeight = grounded.target_weight;
  // A timed slot always lands with a duration — its own logged hold when there is
  // one, otherwise the conservative default. Either way something IS prescribed, so
  // the note must not tell the athlete to start light and log their own value while
  // a 30s hold sits right beside it.
  const targetSeconds = timed ? (grounded.target_seconds ?? 30) : null;
  const note = lead
    ? movementStartNote(
        String(lead),
        ex.name,
        grounded.grounding,
        targetWeight != null || targetSeconds != null
      ).slice(0, 500)
    : null;
  insertPlanItem({
    plan_day_id: day.id,
    position: pos,
    exercise_id: ex.id,
    sets: 3,
    rep_low: timed ? null : 8,
    rep_high: timed ? null : 12,
    target_weight: targetWeight,
    note,
    target_seconds: targetSeconds,
  });
  afterSqliteCommit(bumpTrainingDataVersion);
  invalidateDayRead();
  return { day: Number(dayNumber), exercise: ex.name };
}

// ---------- plan editing (manual + restructure) ----------
// ---------- plan days hold STRENGTH work only (migration 110) ----------
// A plan day used to carry runs (kind='cardio' items) and the week used to carry a
// first-class REST row (day_type='rest', v99). Both moved out: every run comes from the
// stated run days and the run engine (weeklyRunPlan / flexibleTrainingAgenda), and a
// rest day is a CALENDAR fact — a weekday the athlete neither lifts nor runs
// (plan-selection's calendarDayRead). The `day_type` column stays so historical reads
// keep their shape, and every day written from here on is 'training'.
export type PlanDayType = "training" | "rest";

// The words a refused rest day comes back with. The editor renders this verbatim.
export const REST_DAY_NOT_A_PLAN_DAY =
  "Rest days aren't plan days any more — a rest day is any weekday you neither lift nor run. Set your lifting and run days instead.";

/** 'training' | 'rest' from any caller-supplied value; null when it is neither. */
export function normalizePlanDayType(value: unknown): PlanDayType | null {
  const v = String(value ?? "")
    .trim()
    .toLowerCase();
  if (v === "rest") return "rest";
  if (v === "training") return "training";
  return null;
}

// What a write's declared day_type means now: omitted or 'training' is a training day;
// 'rest' is refused (see REST_DAY_NOT_A_PLAN_DAY); anything else is an error.
export function resolvePlanDayType(declared: unknown): "training" {
  if (declared == null || String(declared).trim() === "") return "training";
  const normalized = normalizePlanDayType(declared);
  if (normalized === "rest") throw new Error(REST_DAY_NOT_A_PLAN_DAY);
  if (!normalized) throw new Error(`Unknown plan day type "${String(declared)}" — a plan day is a training day.`);
  return "training";
}

/** Drop run items: a plan day carries loaded (or timed) strength work only. */
export function strengthItemsOnly<T extends { kind?: unknown }>(items: readonly T[] | null | undefined): T[] {
  return (Array.isArray(items) ? items : []).filter(
    (item) => !!item && String((item as any).kind ?? "strength").toLowerCase() !== "cardio"
  );
}

/**
 * A restructure's week, as strength days only: run items stripped, and a day left with
 * nothing to lift — a rest day, a run day, an undeclared empty day — dropped rather
 * than written. The restructure DECLARES the whole week, and a day without lifting in it
 * is a calendar day, not a plan row. Day numbers are kept as given (nothing needs them
 * contiguous). Throws when no strength day is left: a week of nothing is not a plan.
 */
export function strengthDaysOnly<
  T extends { day_number?: number | null; day_type?: string | null; items?: PlanItemInput[] | null },
>(
  days: readonly T[],
  opts: { keepScaffolds?: boolean } = {}
): Array<Omit<T, "day_number" | "items" | "day_type"> & { day_number: number; items: PlanItemInput[] }> {
  const out: Array<Omit<T, "day_number" | "items" | "day_type"> & { day_number: number; items: PlanItemInput[] }> = [];
  (Array.isArray(days) ? days : []).forEach((day, index) => {
    const raw = Array.isArray(day?.items) ? day.items : [];
    const items = strengthItemsOnly<PlanItemInput>(raw).filter((item) => String(item?.exercise ?? "").trim());
    // A day that carried only runs, or a rest row, is the calendar's — dropped. A day
    // that carried NOTHING is kept only when the athlete's own editor save asks
    // (`keepScaffolds`): a day they just added and have not filled yet. An agent
    // restructure's or a rollback's empty day is never written.
    const scaffold = !!opts.keepScaffolds && !raw.length && day?.day_type !== "rest";
    if (!items.length && !scaffold) return;
    const { day_type: _dayType, ...rest } = day as any;
    out.push({ ...rest, day_number: Number(day?.day_number ?? index + 1), items });
  });
  if (!out.some((day) => day.items.length)) {
    throw new Error("A plan needs at least one day with lifting in it — runs and rest days live on your calendar.");
  }
  return out;
}

export interface PlanItemInput {
  exercise?: string;
  sets?: number;
  rep_low?: number | null;
  rep_high?: number | null;
  target_weight?: number | null;
  note?: string | null;
  warmup_sets?: number | null;
  target_seconds?: number | null;
  superset_group?: number | null; // pair items on a day into a superset (v56); NULL = standalone
  mode?: string | null; // applied when the exercise is created (reps | timed)
  // Accepted on input so a legacy caller's payload still parses, and STRIPPED: a
  // kind:'cardio' item is never written (strengthItemsOnly). Runs belong to the run
  // engine and the stated run days, not to a plan day.
  kind?: string | null;
}

const numOrNull = (v: any): number | null => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
// Upsert one day and replace its full exercise list. Unknown exercises are created.
// STRENGTH ONLY: a kind:'cardio' item is stripped (strengthItemsOnly), and a day is
// always written as a training day — a declared rest day is refused (resolvePlanDayType).
// An empty day is allowed here, and only here: it is the editor's scaffold while the
// athlete fills it in, and it is never startable and never takes a lifting weekday.
export function savePlanDay(
  day_number: number,
  name: string,
  focus: string | null,
  items: PlanItemInput[],
  opts: {
    deferTrainingVersionBump?: boolean;
    deferDayReadInvalidation?: boolean;
    // Accepted for old callers; only an omitted value or 'training' is valid.
    day_type?: string | null;
    // Who is writing (prescription-authorship.ts: a person's set change is a new
    // prescription, a brain's is not). Omitted = the brain.
    by?: PrescriptionWriter;
    // An Undo restoring a snapshot: a stamp the item carries comes back as it was.
    restoreStamps?: boolean;
    // replacePlan emits ONE full-plan event for the whole write; a per-day event per
    // day would each become its own brain review (one agent run per day).
    deferBrainEvent?: boolean;
  } = {}
) {
  const dayType = resolvePlanDayType(opts.day_type);
  // What the server writes stays within the weights they have; what they typed, or an Undo
  // puts back, is theirs.
  const theirs = opts.by === "person" || opts.restoreStamps === true;
  const list = strengthItemsOnly(items).map((it) => {
    if (theirs || it.target_weight == null || !it.exercise) return it;
    const target_weight = theirWeight(String(it.exercise), it.target_weight);
    return target_weight === it.target_weight ? it : { ...it, target_weight };
  });
  // A day rewritten under a live race adaptation: a rebuilt day (or a restructure that
  // rewrites what the adaptation stands on) supersedes it (plan-adaptations.ts).
  const adaptationGuard = planDayRewriteGuard(day_number);
  const existing = db.prepare(`SELECT id FROM plan_days WHERE day_number = ?`).get(day_number) as any;
  let dayId: number;
  // The day's slots as they stood, by movement — what each rewrite is stamped against.
  const prior = new Map<number, any>();
  if (existing) {
    db.prepare(`UPDATE plan_days SET name = ?, focus = ?, day_type = ? WHERE id = ?`).run(
      name,
      focus ?? null,
      dayType,
      existing.id
    );
    dayId = existing.id;
    for (const row of db
      .prepare(
        `SELECT exercise_id, sets, rep_low, rep_high, target_weight, target_seconds, prescribed_at
           FROM plan_items WHERE plan_day_id = ? AND exercise_id IS NOT NULL ORDER BY position`
      )
      .all(dayId) as any[]) {
      if (!prior.has(Number(row.exercise_id))) prior.set(Number(row.exercise_id), row);
    }
    db.prepare(`DELETE FROM plan_items WHERE plan_day_id = ?`).run(dayId);
  } else {
    dayId = Number(
      db
        .prepare(`INSERT INTO plan_days (day_number, name, focus, day_type) VALUES (?, ?, ?, ?)`)
        .run(day_number, name, focus ?? null, dayType).lastInsertRowid
    );
  }
  list.forEach((it, i) => {
    if (!it.exercise || !String(it.exercise).trim()) return;
    const ex = findOrCreateExercise(String(it.exercise), undefined, undefined, it.mode ?? undefined);
    insertPlanItem({
      plan_day_id: dayId,
      position: i,
      exercise_id: ex.id,
      sets: it.sets ?? 3,
      rep_low: it.rep_low ?? null,
      rep_high: it.rep_high ?? null,
      target_weight: it.target_weight ?? null,
      note: it.note ?? null,
      warmup_sets: it.warmup_sets ?? null,
      target_seconds: it.target_seconds ?? null,
      kind: "strength",
      superset_group: numOrNull(it.superset_group),
      prescribed_at: stampForWrite(
        prior.get(Number(ex.id)),
        { ...it, exercise_id: ex.id, sets: it.sets ?? 3 },
        {
          by: opts.by ?? "brain",
          ...(opts.restoreStamps && (it as any).prescribed_at !== undefined
            ? { restore: (it as any).prescribed_at ?? null }
            : {}),
        }
      ),
    });
  });
  adaptationGuard?.settle(opts.by ?? "brain");
  // A changed plan day can change what "today" points at (focus/frequency) — refresh
  // the cached Brief so an applied edit isn't read against the old day from any surface.
  if (!opts.deferDayReadInvalidation) invalidateDayRead();
  // plan_days count feeds getWeeklyStats.week_planned; bump covers a same-count in-place
  // day rewrite too (replacePlan reaches here, so it is covered as well).
  if (!opts.deferTrainingVersionBump) afterSqliteCommit(bumpTrainingDataVersion);
  if (!opts.deferBrainEvent)
    afterSqliteCommit(() =>
      emitBrainEvent({
        kind: "plan_changed",
        domain: "training",
        date: localDateISO(),
        entity_id: dayId,
        subject_key: `day:${day_number}`,
      })
    );
  return getPlanDay(day_number);
}

// A single run prescription as the RUN ENGINE shapes it (weeklyRunPlan's `runs[]`).
// `day_number` is the Monday-anchored weekday slot of the week it belongs to (1 = Mon …
// 7 = Sun), never a plan day: runs are computed live from the stated run days and are
// not stored on the plan (migration 110 retired the old setWeeklyRuns writer).
export interface RunPrescription {
  day_number: number;
  label?: string | null; // e.g. "Easy run", "Long run", "Tempo"
  target_distance_km?: number | null;
  target_duration_min?: number | null;
  target_zone?: string | null; // Z2 | easy | tempo | threshold | intervals | long
  note?: string | null;
  day_name?: string | null;
  focus?: string | null;
  interval?: any; // structured interval reps (e.g. [{reps,on,off,zone}])
}

export function deletePlanDay(
  day_number: number,
  opts: { deferTrainingVersionBump?: boolean; deferDayReadInvalidation?: boolean; deferBrainEvent?: boolean } = {}
) {
  const d = db.prepare(`SELECT id FROM plan_days WHERE day_number = ?`).get(day_number) as any;
  if (!d) return { deleted: 0, day_number };
  db.prepare(`UPDATE sessions SET plan_day_id = NULL WHERE plan_day_id = ?`).run(d.id); // keep history, drop the link
  const r = db.prepare(`DELETE FROM plan_days WHERE id = ?`).run(d.id); // plan_items cascade
  if (r.changes) supersedePlanAdaptationsForDeletedDay(day_number); // nothing left to return to
  if (r.changes && !opts.deferTrainingVersionBump) afterSqliteCommit(bumpTrainingDataVersion); // removing a day changes week_planned
  if (r.changes && !opts.deferDayReadInvalidation) invalidateDayRead();
  if (r.changes && !opts.deferBrainEvent)
    afterSqliteCommit(() =>
      emitBrainEvent({
        kind: "plan_changed",
        domain: "training",
        date: localDateISO(),
        entity_id: d.id,
        subject_key: `day:${day_number}`,
      })
    );
  return { deleted: r.changes, day_number };
}

// ---- a lift entering the plan through a redraw ----
// The swap/append path grounds an incoming movement through its tiers (tier 2b: the
// movement UNIT, variant-start.ts). A drafted week (`replacePlan(..., {by:"restructure"})`)
// used to write a lift new to the plan with whatever load the draft carried — usually
// none, so its first card had no stored number at all. Now such a lift starts from its
// unit, exactly as tier 2b does: a current sibling variant's working load across a
// learned or table ratio, under NEW_VARIANT_START_FACTOR, rounded down to the lift's
// step. Only when ALL hold:
//   - the lift is NEW to the plan (no slot on any day of the plan being replaced);
//   - it has no history of its own (recentWorkingWeight is null);
//   - the author wrote no load (target_weight and target_seconds absent): a number the
//     agent or a person wrote is never overwritten;
//   - reps work with no load-limiting constraint note.
// The slot is new to its day, so the ordinary write stamps it now (stampForWrite with no
// prior row) — untested until lifted, exactly like a swap — and the engine's plan-ahead
// rule re-grounds a high guess down to the log. The draft's own note stands; an item
// without one gets the unit-start line. A person's save and an Undo never come here.
function withRedrawEntryStarts<T extends { items: PlanItemInput[] }>(days: T[]): T[] {
  let onPlan: Set<number>;
  try {
    onPlan = new Set(
      (db.prepare(`SELECT DISTINCT exercise_id FROM plan_items WHERE exercise_id IS NOT NULL`).all() as any[]).map(
        (row) => Number(row.exercise_id)
      )
    );
  } catch {
    return days; // a plan we cannot read grounds nothing
  }
  return days.map((day) => ({
    ...day,
    items: day.items.map((item) => {
      try {
        const start = redrawEntryStart(item, onPlan);
        if (!start) return item;
        const note = String(item.note ?? "").trim()
          ? item.note
          : movementStartNote("New in this plan", String(item.exercise), start.grounding, true).slice(0, 500);
        return { ...item, target_weight: start.weight, note };
      } catch {
        return item; // a failed read is no number: the draft stands as written
      }
    }),
  }));
}

function redrawEntryStart(
  item: PlanItemInput,
  onPlan: ReadonlySet<number>
): { weight: number; grounding: SwapGrounding } | null {
  const name = String(item.exercise ?? "").trim();
  if (!name) return null;
  if (item.target_weight != null || item.target_seconds != null) return null;
  const stored = findExercise(name);
  const mode = String(stored?.mode ?? item.mode ?? "reps");
  if (mode === "timed") return null;
  if (stored?.id != null && onPlan.has(Number(stored.id))) return null;
  if (constraintLimitsLoad(stored?.constraint_note ?? null)) return null;
  if (recentWorkingWeight(name) != null) return null;
  const group = stored?.muscle_group == null ? null : String(stored.muscle_group);
  const start = enteringVariantStart(name, group, null);
  if (!start || !(start.weight > 0)) return null;
  return { weight: start.weight, grounding: { kind: "unit", label: swapLoadLabel(start.weight), source: start.source } };
}

// Full restructure: make the plan exactly the given days (add/remove/rewrite).
export function replacePlan(
  days: {
    day_number?: number;
    name?: string;
    focus?: string | null;
    day_type?: string | null;
    items?: PlanItemInput[];
  }[],
  opts: { keepScaffolds?: boolean; by?: PrescriptionWriter; restoreStamps?: boolean } = {}
) {
  if (!Array.isArray(days) || !days.length) throw new Error("replacePlan needs a non-empty days array");
  // Strength days only: run items are stripped and a day left with nothing to lift (a
  // rest day, a run day, an empty scaffold) is not written — see strengthDaysOnly.
  const strengthDays = strengthDaysOnly(days, { keepScaffolds: opts.keepScaffolds });
  const result = withSqliteSavepoint("replace_plan", () => {
    // A drafted week (a redraw) grounds the lifts it brings in new from their unit, read
    // against the plan as it stands BEFORE this write. Never on a person's save or an Undo.
    const normalized =
      opts.by === "restructure" && !opts.restoreStamps ? withRedrawEntryStarts(strengthDays) : strengthDays;
    const keep = new Set(normalized.map((d) => d.day_number));
    const existing = db.prepare(`SELECT day_number FROM plan_days`).all() as any[];
    for (const e of existing) {
      if (!keep.has(e.day_number)) {
        deletePlanDay(e.day_number, {
          deferTrainingVersionBump: true,
          deferDayReadInvalidation: true,
          deferBrainEvent: true,
        });
      }
    }
    normalized.forEach((d, i) =>
      savePlanDay(d.day_number, d.name || `Day ${i + 1}`, d.focus ?? null, d.items, {
        deferTrainingVersionBump: true,
        deferDayReadInvalidation: true,
        deferBrainEvent: true,
        by: opts.by,
        restoreStamps: opts.restoreStamps,
      })
    );
    return getPlan();
  });
  // A restructure (new split/frequency) can move what today should be — bust the
  // cached Brief so a stale "train your old focus" read never survives an apply.
  invalidateDayRead();
  afterSqliteCommit(bumpTrainingDataVersion);
  afterSqliteCommit(() =>
    emitBrainEvent({
      kind: "plan_changed",
      domain: "training",
      date: localDateISO(),
      subject_key: "full-plan",
      material: true,
    })
  );
  return result;
}

// Put the plan back to EMPTY — the one deliberate restore to no week at all, for the
// Undo of a first week composed onto an empty plan ("Remove this first week"). replacePlan
// refuses an empty week on purpose, so a caller's bad payload can never wipe a plan; this
// is the separate, explicit door, and only the brain's revert walks through it (after
// checking the decision's own snapshot says there was nothing to restore). Logged
// sessions keep their history — deletePlanDay only drops the link.
export function restoreEmptyPlan(): { removed: number } {
  const removed = withSqliteSavepoint("restore_empty_plan", () => {
    const existing = db.prepare(`SELECT day_number FROM plan_days`).all() as any[];
    let count = 0;
    for (const e of existing) {
      count += Number(
        deletePlanDay(e.day_number, {
          deferTrainingVersionBump: true,
          deferDayReadInvalidation: true,
          deferBrainEvent: true,
        }).deleted
      );
    }
    return count;
  });
  invalidateDayRead();
  afterSqliteCommit(bumpTrainingDataVersion);
  afterSqliteCommit(() =>
    emitBrainEvent({
      kind: "plan_changed",
      domain: "training",
      date: localDateISO(),
      subject_key: "full-plan",
      material: true,
    })
  );
  return { removed };
}
