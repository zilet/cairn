import { db, todayISO } from "../db.js";
import { emitBrainEvent } from "../brainEvents.js";
import { emitEnrichTransition } from "../enrichBus.js";
import { reconcileDailySessionsForDateSafe } from "./daily-reconciliation.js";
import { isCairnAuthoredName } from "./garmin-authorship.js";
import { withoutGarminExportRetry } from "./garmin-export-retry.js";
import { invalidateDayRead, invalidateDayReadIfDecisionChanged } from "./intelligence.js";
import { classifyRunEffort } from "./hr-model.js";
import { getOrCreateSession, getSessionDetail, setsForSession } from "./sessions.js";
import { getSettings } from "./settings.js";
import { bumpTrainingDataVersion } from "./training-cache.js";
import { loggedSessionTitle, sessionDayCandidates } from "./session-day.js";
import type { PlanDayCandidate } from "./plan-selection.js";
import { addDaysISO, localDateISO, chatHistoryTimeLabel } from "./shared.js";
import { round1, stableJson } from "../lib/numbers.js";
import {
  duplicateMetricError,
  isShadowActivity,
  normalizeGarminType,
  shadowedActivity,
  withoutShadowActivities,
  type ShadowCheckActivity,
} from "./activity-shadow.js";
import { parseActivity } from "./activity-capture.js";
import { isGenericActivityType } from "./endurance-sports.js";
import { copyDeep, requestMemo } from "./request-memo.js";

// Re-exported for existing callers (e.g. underfueling.ts) that import the shadow
// helpers from here; the pure implementation lives in ./activity-shadow.js so a
// leaf module like training-read.ts can use it without cycling back through
// activities.ts -> training-read.ts (deriveSessionTitle).
export { isShadowActivity, withoutShadowActivities, type ShadowCheckActivity };
// The free-text parser is pure and lives beside the chat capture classifier that
// reads it (./activity-capture.js); re-exported so existing callers keep one import.
export { parseActivity };

// ---------- activities ----------
interface ManualActivityDuplicateScore {
  id: number;
  error: number;
}

// Resolve at most one explicit manual row that is sufficiently similar to an
// incoming Garmin mirror. `activities` has no activity start-time or provider-id
// field for manual entries (created_at is log time, not workout time), so duration
// and distance are the only trustworthy cross-source comparisons available here.
// Both independent metrics must agree: one-field evidence is too weak to erase
// a manual effort, even when it is the only same-day candidate.
function bestManualDuplicateId(input: {
  date: string;
  type: unknown;
  duration_min: unknown;
  distance_km: unknown;
}): number | null {
  const modality = normalizeGarminType(input.type);
  if (!["run", "ride", "swim", "hike"].includes(modality)) return null;
  const candidates = db
    .prepare(
      `SELECT id, type, duration_min, distance_km
         FROM activities
        WHERE date = ? AND source IS NULL AND external_id IS NULL`
    )
    .all(input.date) as any[];
  const scored: ManualActivityDuplicateScore[] = [];
  for (const candidate of candidates) {
    if (normalizeGarminType(candidate.type) !== modality) continue;
    const durationError = duplicateMetricError(candidate.duration_min, input.duration_min, 3, 0.08);
    const distanceError = duplicateMetricError(candidate.distance_km, input.distance_km, 0.3, 0.05);
    const comparable = [durationError, distanceError].filter((value): value is number => value != null);
    if (comparable.length < 2 || comparable.some((value) => !Number.isFinite(value))) continue;
    scored.push({
      id: Number(candidate.id),
      error: comparable.reduce((sum, value) => sum + value, 0) / comparable.length,
    });
  }
  scored.sort((a, b) => a.error - b.error || b.id - a.id);
  const best = scored[0];
  if (!best) return null;
  const runnerUp = scored[1];
  // Require a meaningful fit margin; otherwise two plausible manual efforts are
  // ambiguous and neither may be erased.
  if (runnerUp && runnerUp.error - best.error < 0.2) return null;
  return best.id;
}

// SHADOW detection (a hand log duplicating an already-synced effort) now lives in
// ./activity-shadow.js — a dependency-free leaf module — and is re-exported above
// so existing imports of isShadowActivity/withoutShadowActivities from here keep
// working. See that file's header comment for the definition of a shadow.

/**
 * The per-date work a write owes the rest of the app: the training-cache bump, the
 * guarded day-read invalidation, and the daily-session reconcile.
 *
 * A SYNC is a burst of writes, most of them onto the same handful of days, and each
 * one used to pay all three — a 100-activity pass ran a hundred guarded day-read
 * rebuilds (each of which recomputes program state, training signals, the recovery
 * window and the expenditure window) to answer the same question about the same date,
 * ninety-something times against a half-written picture. The daily-metric writer
 * already batches for exactly this reason (see upsertGarminDailyMetrics); this is the
 * same deferral for the ACTIVITY side, which is the slower half of the pass.
 *
 * Deferring is not a weaker guarantee: the surviving compare reads the FINAL state of
 * the pass, so a decision the sync genuinely moved still retires the cached read, and
 * a pass that only nudged numbers still leaves a warm Brief alone.
 */
export interface GarminSyncDeferral {
  /** Dates whose guarded day-read invalidation the batch still owes. */
  readDates: Set<string>;
  /** Dates whose daily-session reconcile the batch still owes. */
  sessionDates: Set<string>;
  /** True once any deferred write asked for a training-cache bump. */
  bump: boolean;
  /**
   * `garmin_activities` ids whose row this pass actually WROTE (new, or a stored value
   * moved). An identical re-sync writes nothing and is absent here — the sync uses it to
   * tell a changed strength activity from one it merely saw again.
   */
  written?: Set<number>;
}

export function newGarminSyncDeferral(): GarminSyncDeferral {
  return { readDates: new Set<string>(), sessionDates: new Set<string>(), bump: false, written: new Set<number>() };
}

/** Pay everything the pass deferred, once per date. Safe to call on an empty batch. */
export function flushGarminSyncDeferral(defer: GarminSyncDeferral | null | undefined): void {
  if (!defer) return;
  if (defer.bump) bumpTrainingDataVersion();
  for (const date of defer.readDates) invalidateDayReadIfDecisionChanged(date);
  for (const date of defer.sessionDates) reconcileDailySessionsForDateSafe(date);
  defer.readDates.clear();
  defer.sessionDates.clear();
  defer.bump = false;
}

export function addActivity(input: any, defer?: GarminSyncDeferral | null) {
  // Default to the LOCAL day (device-zone aware) — an evening session belongs to
  // today, not tomorrow's UTC date. An explicit input.date (e.g. a Garmin sync or
  // the PWA's picked date) still wins.
  const date = input.date || localDateISO();
  const source = input.source ? String(input.source).trim() : null;
  const externalId = input.external_id ? String(input.external_id).trim() : null;
  if (source && externalId) {
    const existing = db
      .prepare(`SELECT * FROM activities WHERE source = ? AND external_id = ?`)
      .get(source, externalId) as any;
    if (existing) return existing;
  }
  let { type, duration_min, distance_km, pace } = input;
  const fromText = !!(input.text && String(input.text).trim());
  // A generic type ("other", "workout") names nothing; the text's sport outranks it.
  const genericType = isGenericActivityType(type);
  if (fromText && (genericType || duration_min == null)) {
    const p = parseActivity(input.text);
    type = genericType && p.type !== "other" ? p.type : type || p.type;
    duration_min = duration_min ?? p.duration_min;
    distance_km = distance_km ?? p.distance_km;
    pace = pace ?? p.pace;
  }
  // Free-text entries get queued for background agentic enrichment — but only if
  // it's enabled, so a disabled install records 'skipped' directly (no pending
  // churn, no wasted queue round-trip) rather than briefly showing 'pending'.
  const status =
    input.enrichment_status !== undefined
      ? input.enrichment_status
      : fromText && !source
        ? getSettings().enrich_enabled
          ? "pending"
          : "skipped"
        : null;

  // Soft-dedup: resolve one sufficiently similar manual effort before inserting
  // its richer Garmin mirror. The actual delete happens only AFTER the Garmin row
  // is safely inserted, and never on a sparse/ambiguous same-day collision.
  const manualDuplicateId =
    source === "garmin" && externalId ? bestManualDuplicateId({ date, type, duration_min, distance_km }) : null;

  const info = db
    .prepare(
      `INSERT INTO activities (date, type, raw_text, duration_min, distance_km, pace, rpe, notes, source, external_id, enrichment_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      date,
      type || "other",
      input.text || null,
      duration_min ?? null,
      distance_km ?? null,
      pace ?? null,
      input.rpe ?? null,
      input.notes ?? null,
      source,
      externalId,
      status
    );
  const row = db.prepare(`SELECT * FROM activities WHERE id = ?`).get(info.lastInsertRowid) as any;
  if (manualDuplicateId != null) {
    db.prepare(`DELETE FROM activities WHERE id = ? AND source IS NULL AND external_id IS NULL`).run(manualDuplicateId);
  }
  // Kick the enrichment queue AFTER the row exists. enrich.ts imports repo.ts,
  // so we import lazily here to avoid a module-eval circular dependency.
  if (status === "pending") {
    import("../enrich.js").then((m) => m.enqueueEnrich("activity", row.id)).catch(() => {});
  }
  if (defer) defer.bump = true;
  else bumpTrainingDataVersion(); // cardio feeds weekly-stats + program-state endurance reads
  // A logged activity (run/walk/class) is movement — today's Brief should reflect it.
  // A genuinely new effort always moves the decision fingerprint (it appears in the
  // day's effort list, and often in the day's grade), so the guarded form retires the
  // read exactly as the unconditional one did — while a re-recorded duplicate of an
  // effort already on the board no longer costs an agent run.
  if (defer) defer.readDates.add(date);
  else invalidateDayReadIfDecisionChanged(date);
  // Garmin's richer row is committed immediately after this helper returns; its
  // authoritative upsert emits once there so initial syncs and re-syncs match.
  if (source !== "garmin") {
    emitBrainEvent({
      kind: "activity_synced",
      domain: "training",
      date,
      entity_id: row.id,
      subject_key: row.type,
      reason: source ? `${source} activity recorded` : "activity recorded",
    });
  }
  if (defer) defer.sessionDates.add(date);
  else reconcileDailySessionsForDateSafe(date);
  return row;
}

/** A stored note may carry an unrounded Garmin float ("effect 4.300000190734863"); say it to one decimal. */
export function tidyEffectNote(notes: unknown): unknown {
  if (typeof notes !== "string") return notes;
  return notes.replace(/\beffect (\d+\.\d{2,})/g, (_m, n) => `effect ${round1(Number(n))}`);
}

export function listActivities(limit = 20) {
  const rows = db.prepare(`SELECT * FROM activities ORDER BY date DESC, id DESC LIMIT ?`).all(limit) as any[];
  // The history list keeps every row — a hand log is the athlete's own words — but
  // FLAGS a shadow (a hand log duplicating the watch's row of the same effort,
  // isShadowActivity) with `shadow_of: <synced row id>`, so a reader of this list
  // (the coach, an MCP client) never counts one run as two. The same-day peers are
  // read whole, so a partner just past the limit still resolves.
  const dates = [...new Set(rows.map((r) => String(r.date).slice(0, 10)))];
  const peersByDate = new Map<string, any[]>();
  if (dates.length) {
    const peers = db
      .prepare(
        `SELECT id, date, type, source, external_id, duration_min, distance_km FROM activities
          WHERE date IN (${dates.map(() => "?").join(",")})`
      )
      .all(...dates) as any[];
    for (const peer of peers) {
      const key = String(peer.date).slice(0, 10);
      const list = peersByDate.get(key);
      if (list) list.push(peer);
      else peersByDate.set(key, [peer]);
    }
  }
  return rows.map((r) => {
    const partner = shadowedActivity(r, peersByDate.get(String(r.date).slice(0, 10)) ?? []);
    return {
      ...r,
      notes: tidyEffectNote(r.notes),
      // logged_at: a local "1:15 PM" / "yesterday 9:40 PM" so the coach can reference
      // WHEN it happened, not just that it did. created_at stays the UTC instant.
      logged_at: chatHistoryTimeLabel(r.created_at),
      shadow_of: partner ? Number(partner.id) : null,
    };
  });
}

// ---------- Today: the unified "Lately" feed ----------
// One timeline of what the athlete actually DID — finished strength `sessions`
// and cardio/free-text `activities` merged, newest-first, normalized to a single
// row shape the PWA renders with one renderer. The old Today "RECENT" strip read
// only `activities`, so it was structurally blind to lifting (a different table);
// this surfaces both. Garmin cardio is enriched from its linked `garmin_activities`
// row — the real start time plus the body-reaction blob (HR zones, temperature,
// effort/TE, VO2) — so a synced run gets the same physiology treatment a strength
// session already gets. A calm, deterministic one-liner (`note`) rides along only
// when there's something real to say (the watch's effort label / the reconciled
// "body's reaction" summary); null is the common, quiet case.
export type FeedRow = {
  kind: "strength" | "activity";
  id: number; // source row id (session id / activity id)
  date: string; // YYYY-MM-DD — for day grouping + relative labels
  at: string | null; // ISO w/ clock time ONLY when real (session.finished_at / garmin start_time)
  title: string; // "Push day" | "run"
  stats: string; // "12 sets · 4,200 lb" | "47 min · 6.48 km · 7:15/km"
  note: string | null; // calm deterministic line, null = nothing worth saying
  source: string | null; // "garmin" | activities.source | null
  meta: Record<string, any>; // kind-specific raw bits for the renderer
  detail: Record<string, any> | null; // body-reaction blob (HR zones, temp, effort, VO2) or null
  // Strength only: the per-exercise glance breakdown (movement + top set), so a
  // Lately row can expand to WHAT the session actually was — not just "8 sets".
  // Also the honesty fix for an off-plan session whose title is stale ("Full Body"
  // for what was really mobility/core): the movements make the truth legible.
  movements?: { name: string; sets: number; best: string }[];
};

// Glance-format a logged set for the Lately breakdown. Mirrors the PWA chip
// vocabulary (BW / "30 assist" / a bare load) so the two never disagree.
function _setWeightLabel(w: number | null | undefined): string {
  if (w == null) return "BW";
  return w < 0 ? `${-w} assist` : `${w}`;
}
function _durLabel(sec: number): string {
  const v = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, "0")}`;
}
// The session's exercises with each one's top working set — heaviest set (most
// reps as tiebreak; a bodyweight movement therefore sorts by reps), or the
// longest hold for a timed movement. Takes the already-fetched sets (so the feed
// reads each session's sets ONCE — stats + movements share the fetch). [] when empty.
function _sessionMovements(sets: any[]): { name: string; sets: number; best: string }[] {
  const byEx = new Map<string, any[]>();
  for (const st of sets) {
    const k = String(st.exercise);
    if (!byEx.has(k)) byEx.set(k, []);
    byEx.get(k)!.push(st);
  }
  return [...byEx.entries()].map(([name, list]) => {
    const timed = list.some((x) => x.duration_sec != null) || list[0]?.mode === "timed";
    let best: string;
    if (timed) {
      best = _durLabel(list.reduce((m, x) => Math.max(m, Number(x.duration_sec) || 0), 0));
    } else {
      const top = list.reduce((a, b) => {
        const wa = a.weight == null ? -Infinity : Number(a.weight);
        const wb = b.weight == null ? -Infinity : Number(b.weight);
        if (wb !== wa) return wb > wa ? b : a;
        return (Number(b.reps) || 0) > (Number(a.reps) || 0) ? b : a;
      });
      best = `${_setWeightLabel(top.weight)}${top.reps != null ? ` × ${top.reps}` : ""}`;
    }
    return { name, sets: list.length, best };
  });
}

// Any non-null value? Used to drop an all-empty detail blob to null.
function _hasAny(o: Record<string, any>): boolean {
  return Object.values(o).some((v) => v != null);
}

// A run is read against the athlete's OWN HR model first (hr-model.ts is the one
// source of "was that run easy"); Garmin's effort label uses Garmin's zones and
// called a 150-bpm conversational run "tempo". Only when the personal model can't
// speak does the Garmin label ("TEMPO" / "AEROBIC_BASE" / "VO2MAX") make a calm
// note, else the dominant HR zone. Deterministic; no agent on this path.
const RUN_EFFORT_NOTE = { easy: "easy run", steady: "steady effort", quality: "quality effort" } as const;
function _cardioNote(d: Record<string, any> | null, type?: string | null, durationMin?: number | null): string | null {
  if (!d) return null;
  if (/run/i.test(String(type || "")) && d.avg_hr != null) {
    const effort = classifyRunEffort(d.avg_hr, d.moving_min ?? durationMin ?? null);
    if (effort !== "unknown") return RUN_EFFORT_NOTE[effort];
  }
  if (d.te_label) return `${String(d.te_label).replace(/_/g, " ").toLowerCase()} effort`;
  const zones = Array.isArray(d.hr_zones) ? d.hr_zones : [];
  if (zones.length) {
    const dom = zones.reduce((a: any, b: any) => ((b?.secs || 0) > (a?.secs || 0) ? b : a), zones[0]);
    const z = Number(dom?.zone) || 0;
    if (z <= 2) return "easy — mostly aerobic";
    if (z >= 4) return "hard effort";
    return "steady tempo";
  }
  return null;
}

export function recentTraining(limit = 6): FeedRow[] {
  const lim = Math.max(1, Math.min(50, limit));
  // Pull a generous window of EACH kind before merging, so a day with several
  // walks can't crowd the day's strength session off the combined slice.
  const pull = lim * 3;

  // --- finished strength sessions (the live/open session stays on Today, not here) ---
  const sessRows = db
    .prepare(
      `SELECT s.id, s.date, s.finished_at, s.garmin_json, s.plan_day_id, pd.name AS day_name
     FROM sessions s
     LEFT JOIN plan_days pd ON pd.id = s.plan_day_id
     WHERE s.finished_at IS NOT NULL
     ORDER BY s.date DESC, s.id DESC LIMIT ?`
    )
    .all(pull) as any[];

  const candidates = sessionDayCandidates();
  const sessions: FeedRow[] = sessRows.map((s) => _strengthFeedRow(s, candidates));

  // --- cardio / free-text activities, enriched from the linked Garmin row ---
  const actRows = db.prepare(`${ACTIVITY_FEED_SELECT} ORDER BY a.date DESC, a.id DESC LIMIT ?`).all(pull) as any[];

  // One effort, one row: a hand log shadowing the watch's row of the same run
  // (isShadowActivity) is folded into it here exactly as every counting read folds it.
  // The hand log itself is kept — listActivities still returns it.
  const activities: FeedRow[] = withoutShadowActivities(actRows).map(_activityFeedRow);

  return _mergeFeed(sessions, activities).slice(0, lim);
}

/**
 * One calendar day's training in the Lately feed's own row shape: the day's strength
 * session (finished or not: the log is the truth of a past day) and its cardio
 * efforts, shadows folded. The day record (src/domain/today/day-record.ts) reads it.
 */
export function trainingOnDate(date: string): FeedRow[] {
  const d = String(date || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return [];
  const sessRows = db
    .prepare(
      `SELECT s.id, s.date, s.finished_at, s.garmin_json, s.plan_day_id, pd.name AS day_name
     FROM sessions s
     LEFT JOIN plan_days pd ON pd.id = s.plan_day_id
     WHERE s.date = ?
       AND (s.finished_at IS NOT NULL OR EXISTS (SELECT 1 FROM logged_sets ls WHERE ls.session_id = s.id))
     ORDER BY s.id DESC`
    )
    .all(d) as any[];
  const actRows = db.prepare(`${ACTIVITY_FEED_SELECT} WHERE a.date = ? ORDER BY a.id DESC`).all(d) as any[];
  const candidates = sessionDayCandidates();
  return _mergeFeed(
    sessRows.map((s) => _strengthFeedRow(s, candidates)),
    withoutShadowActivities(actRows).map(_activityFeedRow)
  );
}

const ACTIVITY_FEED_SELECT = `SELECT a.id, a.date, a.type, a.raw_text, a.notes, a.duration_min, a.distance_km, a.pace, a.rpe, a.source,
            a.external_id,
            g.start_time AS g_start, g.moving_min AS g_moving, g.avg_hr AS g_avg_hr, g.max_hr AS g_max_hr,
            g.calories AS g_cal, g.training_effect AS g_te, g.aerobic_te AS g_aer, g.anaerobic_te AS g_anaer,
            g.te_label AS g_telabel, g.vo2max AS g_vo2, g.avg_temp AS g_temp, g.avg_cadence AS g_cad,
            g.avg_power AS g_pow, g.avg_speed AS g_spd, g.elevation_loss_m AS g_eloss, g.hr_zones_json AS g_zones
     FROM activities a
     LEFT JOIN garmin_activities g ON g.activity_id = a.id`;

// Merge: date desc, then real timestamp desc (nulls last), then id desc.
function _mergeFeed(sessions: FeedRow[], activities: FeedRow[]): FeedRow[] {
  return [...sessions, ...activities].sort((x, y) => {
    if (x.date !== y.date) return x.date < y.date ? 1 : -1;
    const tx = x.at ? Date.parse(x.at) || 0 : 0;
    const ty = y.at ? Date.parse(y.at) || 0 : 0;
    if (tx !== ty) return ty - tx;
    return y.id - x.id;
  });
}

function _strengthFeedRow(s: any, candidates: PlanDayCandidate[]): FeedRow {
  // Read this session's sets ONCE — stats, meta, and the movement breakdown all
  // derive from the same fetch (was two identical setsForSession queries).
  const setRows = setsForSession(s.id) as any[];
  const setCount = setRows.length;
  const tonnage = Math.round(
    setRows.reduce(
      (t, x) => t + (Number(x.weight) > 0 && Number(x.reps) > 0 ? Number(x.weight) * Number(x.reps) : 0),
      0
    )
  );
  const exCount = new Set(setRows.map((x) => x.exercise)).size;
  let g: any = null;
  try {
    g = withoutGarminExportRetry(s.garmin_json ? JSON.parse(s.garmin_json) : null);
  } catch {
    g = null;
  }
  const stats = [`${setCount} set${setCount === 1 ? "" : "s"}`, tonnage > 0 ? `${tonnage.toLocaleString()} lb` : null]
    .filter(Boolean)
    .join(" · ");
  const detail = g
    ? {
        duration_min: g.duration_min ?? null,
        avg_hr: g.avg_hr ?? null,
        max_hr: g.max_hr ?? null,
        calories: g.calories ?? null,
        training_effect: g.training_effect ?? null,
        aerobic_te: g.aerobic_te ?? null,
        anaerobic_te: g.anaerobic_te ?? null,
        hr_zones: Array.isArray(g.hr_zones) ? g.hr_zones : null,
      }
    : null;
  return {
    kind: "strength",
    id: s.id,
    date: s.date,
    at: s.finished_at ? String(s.finished_at).replace(" ", "T") + "Z" : null,
    // Content-true title: a session whose logged work diverged from its plan day
    // is named from what was actually trained (not the stale plan-day label).
    title: loggedSessionTitle(s.id, s.plan_day_id, candidates),
    stats,
    note: g && g.summary ? String(g.summary) : null,
    source: g ? "garmin" : null,
    meta: { sets: setCount, tonnage, exercises: exCount },
    detail: detail && _hasAny(detail) ? detail : null,
    movements: _sessionMovements(setRows),
  };
}

function _activityFeedRow(a: any): FeedRow {
  let hr_zones: any = null;
  try {
    hr_zones = a.g_zones ? JSON.parse(a.g_zones) : null;
  } catch {
    hr_zones = null;
  }
  const detailRaw = {
    moving_min: a.g_moving ?? null,
    avg_hr: a.g_avg_hr ?? null,
    max_hr: a.g_max_hr ?? null,
    calories: a.g_cal ?? null,
    training_effect: a.g_te ?? null,
    aerobic_te: a.g_aer ?? null,
    anaerobic_te: a.g_anaer ?? null,
    te_label: a.g_telabel ?? null,
    vo2max: a.g_vo2 ?? null,
    avg_temp: a.g_temp ?? null,
    avg_cadence: a.g_cad ?? null,
    avg_power: a.g_pow ?? null,
    avg_speed: a.g_spd ?? null,
    elevation_loss_m: a.g_eloss ?? null,
    hr_zones: Array.isArray(hr_zones) ? hr_zones : null,
  };
  const detail = _hasAny(detailRaw) ? detailRaw : null;
  const stats = [
    a.duration_min ? `${a.duration_min} min` : null,
    a.distance_km ? `${a.distance_km} km` : null,
    a.pace || null,
    a.rpe != null ? `RPE ${a.rpe}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    kind: "activity",
    id: a.id,
    date: a.date,
    at: a.g_start ? String(a.g_start) : null, // real activity start (Garmin); manual logs stay date-only
    title: a.type || a.raw_text || "activity",
    stats: stats || a.notes || "",
    note: _cardioNote(detail, a.type, a.duration_min),
    source: a.g_start ? "garmin" : a.source || null,
    meta: { duration_min: a.duration_min ?? null, distance_km: a.distance_km ?? null, pace: a.pace ?? null },
    detail,
  };
}

export function getActivity(id: number) {
  return db.prepare(`SELECT * FROM activities WHERE id = ?`).get(id) ?? null;
}

// ---------- cardio for a date (closing the runner loop) ----------
// The day's logged cardio efforts, each hydrated from the linked Garmin row so a
// synced run carries its zones + pace. Reuses the activities ⨝ garmin_activities
// LEFT JOIN (see recentTraining / getGarminActivitiesByDate). Strength is modeled
// as a session, never an activities row, but we still guard out a stray strength
// type so this only ever returns endurance efforts. Deterministic, null-safe —
// [] when there's no cardio that day. Plain numbers, never a score.
export interface CardioEffort {
  type: string;
  name: string;
  distance_km: number | null;
  duration_min: number | null;
  pace: string | null;
  avg_hr: number | null;
  source: string | null;
  zones: any | null; // parsed hr_zones_json [{zone,secs,...}] when synced, else null
}

export function getCardioForDate(date: string): CardioEffort[] {
  return cardioEffortRecordsForDate(date).map((record) => record.effort);
}

/**
 * One effort of getCardioForDate with the activity rows it stands for: its own row
 * and any hand-logged shadow of it that the count dropped (activity-shadow.ts). For a
 * reader that must know WHEN the effort entered Cairn (an adopted card's activity cut,
 * daily-reconciliation.ts) — the effort list itself is unchanged.
 */
export interface CardioEffortRecord {
  effort: CardioEffort;
  activity: ShadowCheckActivity & { id: number };
  shadow_activity_ids: number[];
}

export function cardioEffortRecordsForDate(date: string): CardioEffortRecord[] {
  const d = date || localDateISO();
  const rows = db
    .prepare(
      `SELECT a.id, a.date, a.type, a.raw_text, a.distance_km, a.duration_min, a.pace, a.source, a.external_id,
            g.avg_hr AS g_avg_hr, g.start_time AS g_start, g.hr_zones_json AS g_zones
     FROM activities a
     LEFT JOIN garmin_activities g ON g.activity_id = a.id
     WHERE a.date = ?
     ORDER BY a.id`
    )
    .all(d) as any[];

  // A hand log shadowing the synced row of the same effort is one run, not two.
  const kept = withoutShadowActivities(rows);
  const shadowIds = new Map<any, number[]>();
  for (const row of rows) {
    if (kept.includes(row)) continue;
    const of = shadowedActivity(row, rows);
    if (of) shadowIds.set(of, [...(shadowIds.get(of) ?? []), Number(row.id)]);
  }
  const out: CardioEffortRecord[] = [];
  for (const a of kept) {
    if (isStrengthGarminType(a.type)) continue; // never an endurance effort
    let zones: any = null;
    try {
      zones = a.g_zones ? JSON.parse(a.g_zones) : null;
    } catch {
      zones = null;
    }
    out.push({
      effort: {
        type: String(a.type || "activity"),
        name: String(a.raw_text || a.type || "activity"),
        distance_km: a.distance_km != null ? Number(a.distance_km) : null,
        duration_min: a.duration_min != null ? Number(a.duration_min) : null,
        pace: a.pace ?? null,
        avg_hr: a.g_avg_hr != null ? Number(a.g_avg_hr) : null,
        source: a.g_start ? "garmin" : a.source || null,
        zones: Array.isArray(zones) ? zones : null,
      },
      activity: {
        id: Number(a.id),
        date: a.date,
        type: a.type,
        source: a.source,
        external_id: a.external_id,
        duration_min: a.duration_min,
        distance_km: a.distance_km,
      },
      shadow_activity_ids: shadowIds.get(a) ?? [],
    });
  }
  return out;
}

// Update only the structured fields the enricher provides; leave the rest intact.
export function updateActivityFields(id: number, fields: Record<string, any>) {
  const previous = getActivity(id);
  const allowed = ["type", "duration_min", "distance_km", "pace", "rpe", "notes"];
  const sets: string[] = [];
  const vals: any[] = [];
  for (const k of allowed) {
    if (fields[k] !== undefined) {
      sets.push(`${k} = ?`);
      vals.push(fields[k]);
    }
  }
  if (!sets.length) return getActivity(id);
  vals.push(id);
  db.prepare(`UPDATE activities SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
  bumpTrainingDataVersion(); // enrichment can change distance/duration → weekly/endurance reads
  const row = getActivity(id);
  if (row?.date) invalidateDayRead(String(row.date));
  if (previous?.date) reconcileDailySessionsForDateSafe(String(previous.date));
  if (row?.date && String(row.date) !== String(previous?.date ?? "")) {
    reconcileDailySessionsForDateSafe(String(row.date));
  }
  return row;
}

export function deleteActivity(id: number) {
  const row = getActivity(id);
  if (!row) return false;
  db.prepare(`DELETE FROM activities WHERE id = ?`).run(id);
  bumpTrainingDataVersion();
  invalidateDayRead(String(row.date));
  reconcileDailySessionsForDateSafe(String(row.date));
  return true;
}

export type RemoveActivityResult =
  | { ok: true; id: number; date: string }
  | { ok: false; code: "invalid_id" | "not_found" | "watch_imported"; error: string };

/**
 * Delete one hand-logged activity (a mis-entry, a duplicate, a chat capture that
 * should never have been an activity). A watch-imported row is REFUSED: the next
 * sync re-creates it from the provider (addActivity keys it by source +
 * external_id), so a delete here would only hide it until then — it is removed at
 * the source instead.
 *
 * Dependents: the only foreign key onto activities is garmin_activities.activity_id
 * (ON DELETE SET NULL), and a row it links is refused here anyway. An enrichment job
 * still queued for the row reads it back and finds nothing to update; the day's
 * reads and composed sessions are refreshed by deleteActivity.
 */
export function removeActivity(id: number): RemoveActivityResult {
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, code: "invalid_id", error: "activity id must be a positive integer" };
  }
  const row = getActivity(id) as { date?: unknown; source?: unknown; external_id?: unknown } | null;
  if (!row) return { ok: false, code: "not_found", error: `activity ${id} not found` };
  const linkedToWatch = db.prepare(`SELECT 1 FROM garmin_activities WHERE activity_id = ? LIMIT 1`).get(id) != null;
  if (row.external_id != null || String(row.source ?? "") === "garmin" || linkedToWatch) {
    return {
      ok: false,
      code: "watch_imported",
      error:
        "this activity was imported from a connected watch; the next sync would bring it back, so remove it at the source instead",
    };
  }
  deleteActivity(id);
  return { ok: true, id, date: String(row.date) };
}

export type CorrectActivityResult =
  | { ok: true; activity: any }
  | { ok: false; code: "invalid_id" | "not_found" | "watch_imported" | "invalid_input"; error: string };

/**
 * Correct a hand-logged activity after the fact (the sport, its length, its notes) —
 * a log filed as "other", or a typo in the minutes. Only the fields given change.
 * A watch-imported row is refused like removeActivity: the next sync owns it.
 */
export function correctActivity(
  id: number,
  input: { type?: unknown; duration_min?: unknown; distance_km?: unknown; notes?: unknown }
): CorrectActivityResult {
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, code: "invalid_id", error: "activity id must be a positive integer" };
  }
  const row = getActivity(id) as { source?: unknown; external_id?: unknown } | null;
  if (!row) return { ok: false, code: "not_found", error: `activity ${id} not found` };
  const linkedToWatch = db.prepare(`SELECT 1 FROM garmin_activities WHERE activity_id = ? LIMIT 1`).get(id) != null;
  if (row.external_id != null || String(row.source ?? "") === "garmin" || linkedToWatch) {
    return {
      ok: false,
      code: "watch_imported",
      error: "this activity was imported from a connected watch; the next sync would overwrite a correction here",
    };
  }
  const fields: Record<string, any> = {};
  if (input.type !== undefined) {
    const type = String(input.type ?? "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(type)) {
      return { ok: false, code: "invalid_input", error: "type must be a short sport word, e.g. boxing, run, yoga" };
    }
    fields.type = type;
  }
  // A real number (or a numeric string from a form), above zero; null clears. "" and
  // true are not numbers here, and a zero-minute session is not a session.
  const bounded = (value: unknown, max: number, name: string): number | null | string => {
    if (value === null) return null;
    const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
    return Number.isFinite(n) && n > 0 && n <= max ? n : `${name} must be a number above 0 and at most ${max}`;
  };
  for (const [key, max] of [
    ["duration_min", 1440],
    ["distance_km", 1000],
  ] as const) {
    if (input[key] === undefined) continue;
    const v = bounded(input[key], max, key);
    if (typeof v === "string") return { ok: false, code: "invalid_input", error: v };
    fields[key] = v;
  }
  if (input.notes !== undefined) fields.notes = input.notes == null ? null : String(input.notes).slice(0, 2000);
  if (!Object.keys(fields).length) {
    return { ok: false, code: "invalid_input", error: "give at least one of type, duration_min, distance_km, notes" };
  }
  const current = row as {
    type?: unknown;
    duration_min?: unknown;
    distance_km?: unknown;
    date?: unknown;
    enrichment_status?: unknown;
  };
  if (fields.duration_min !== undefined || fields.distance_km !== undefined || fields.type !== undefined) {
    const duration = fields.duration_min !== undefined ? fields.duration_min : current.duration_min;
    const distance = fields.distance_km !== undefined ? fields.distance_km : current.distance_km;
    fields.pace = paceFrom(duration, distance, fields.type ?? (current.type as string | null)) ?? null;
  }
  // A person's correction wins: a still-pending enrichment never lands over it.
  if (String(current.enrichment_status ?? "") === "pending") setActivityEnrichStatus(id, "skipped");
  const activity = updateActivityFields(id, fields);
  // The morning after reads this day's work (harm, the run-day floor) — the same reach
  // as a stated effort (activity-effort.ts), once that morning has come.
  const nextMorning = addDaysISO(String(current.date ?? "").slice(0, 10), 1);
  if (nextMorning && nextMorning <= localDateISO()) invalidateDayRead(nextMorning);
  return { ok: true, activity };
}

export function setActivityEnrichStatus(id: number, status: string) {
  db.prepare(`UPDATE activities SET enrichment_status = ? WHERE id = ?`).run(status, id);
  const row = getActivity(id);
  emitEnrichTransition("activity", id, row); // wake any SSE watcher on this row
  return row;
}

// ---------- Garmin source data ----------
export interface GarminSourceInput {
  mode?: "unofficial" | "official" | "manual" | "personal_api" | "hybrid";
  label?: string | null;
  auth_status?: string | null;
  token_json?: any;
  sync_cursor?: string | null;
  last_sync_at?: string | null;
}

export interface GarminActivityInput {
  external_id: string;
  date?: string;
  start_time?: string | null;
  type?: string | null;
  name?: string | null;
  duration_min?: number | null;
  distance_km?: number | null;
  calories?: number | null;
  avg_hr?: number | null;
  max_hr?: number | null;
  ascent_m?: number | null;
  training_load?: number | null;
  training_effect?: number | null;
  moving_min?: number | null;
  elevation_loss_m?: number | null;
  aerobic_te?: number | null;
  anaerobic_te?: number | null;
  te_label?: string | null;
  avg_cadence?: number | null;
  max_cadence?: number | null;
  avg_power?: number | null;
  max_power?: number | null;
  norm_power?: number | null;
  avg_speed?: number | null;
  max_speed?: number | null;
  avg_temp?: number | null;
  vo2max?: number | null;
  hr_zones?: any; // [{zone,secs,low_hr}] — serialized to hr_zones_json
  exercise_sets?: any; // [{category,name,reps,weight_kg,duration_sec,set_type}] — serialized to exercise_sets_json
  // per-activity richness (migration v46)
  steps?: number | null;
  avg_stride_len?: number | null;
  min_elevation_m?: number | null;
  max_elevation_m?: number | null;
  lap_count?: number | null;
  avg_ground_contact_ms?: number | null;
  avg_vertical_osc_cm?: number | null;
  avg_vertical_ratio?: number | null;
  // the run's shape (migration v117) — see run-structure.ts
  gap_speed?: number | null; // grade-adjusted average speed, m/s
  body_battery_delta?: number | null;
  structure?: any; // RunStructureSegment[] — serialized to structure_json
  laps?: any; // RunLap[] — serialized to laps_json
  fit_telemetry?: any; // FitTelemetry — serialized to fit_telemetry_json (migration v136)
  raw?: any;
}

export interface GarminDailyMetricInput {
  date: string;
  steps?: number | null;
  sleep_min?: number | null;
  sleep_score?: number | null;
  resting_hr?: number | null;
  hrv_ms?: number | null;
  stress_avg?: number | null;
  body_battery_avg?: number | null;
  body_battery_min?: number | null;
  body_battery_max?: number | null;
  active_calories?: number | null;
  // full-body dataset
  deep_sleep_min?: number | null;
  light_sleep_min?: number | null;
  rem_sleep_min?: number | null;
  awake_min?: number | null;
  nap_min?: number | null;
  restless_count?: number | null;
  avg_sleep_stress?: number | null;
  hrv_status?: string | null;
  max_hr?: number | null;
  min_hr?: number | null;
  hr_7d_avg?: number | null;
  stress_max?: number | null;
  body_battery_charged?: number | null;
  body_battery_drained?: number | null;
  respiration_avg?: number | null;
  respiration_min?: number | null;
  respiration_max?: number | null;
  spo2_avg?: number | null;
  spo2_min?: number | null;
  skin_temp_dev_c?: number | null;
  total_calories?: number | null;
  bmr_calories?: number | null;
  floors_climbed?: number | null;
  intensity_min_moderate?: number | null;
  intensity_min_vigorous?: number | null;
  distance_m?: number | null;
  vo2max?: number | null;
  vo2max_cycling?: number | null;
  training_readiness?: number | null;
  training_status?: string | null;
  acute_load?: number | null;
  fitness_age?: number | null;
  weight_kg?: number | null;
  body_fat_pct?: number | null;
  muscle_mass_kg?: number | null;
  body_water_pct?: number | null;
  bone_mass_kg?: number | null;
  bmi?: number | null;
  visceral_fat?: number | null;
  // runner performance metrics (migration v45)
  endurance_score?: number | null;
  hill_score?: number | null;
  race_predict_5k_sec?: number | null;
  race_predict_10k_sec?: number | null;
  race_predict_half_sec?: number | null;
  race_predict_marathon_sec?: number | null;
  training_load_balance?: string | null;
  // Cairn's own strength shells, taken back out of the day's energy (migration v113,
  // repo/garmin-shell-energy.ts). active/total_calories are stored NET of this.
  cairn_shell_kcal?: number | null;
  burned_calories?: number | null;
  wellness_active_calories?: number | null;
  daily_telemetry?: any; // GarminDailyTelemetry — serialized to daily_telemetry_json (migration v137)
  raw?: any;
}

export function jsonOrNull(v: any): string | null {
  if (v === undefined || v === null) return null;
  return typeof v === "string" ? v : JSON.stringify(v);
}

/**
 * jsonOrNull with object keys in a stable (sorted) order at every depth. Garmin returns
 * the same payload with its fields in a different order from one fetch to the next, so
 * the plain text of an unchanged activity moved on every sync — and "did this row
 * change" compares the stored text. A caller-supplied string is stored as given.
 */
export function stableJsonOrNull(v: any): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "string") return v;
  const sorted = (x: any): any => {
    if (Array.isArray(x)) return x.map(sorted);
    if (x && typeof x === "object" && Object.getPrototypeOf(x) === Object.prototype) {
      const out: Record<string, any> = {};
      for (const k of Object.keys(x).sort()) out[k] = sorted(x[k]);
      return out;
    }
    return x;
  };
  return JSON.stringify(sorted(v));
}

/**
 * A re-fetch of a finished activity's heart-rate zones comes back without the zone
 * boundaries (and without the zones nothing was spent in). Keep the boundaries the
 * first fetch stored rather than overwrite them with nothing.
 */
function keepStoredZoneBoundaries(incoming: unknown, storedJson: unknown): unknown {
  if (!Array.isArray(incoming) || !incoming.length) return incoming;
  if (incoming.some((z: any) => z?.low_hr != null)) return incoming;
  let stored: any;
  try {
    stored = typeof storedJson === "string" ? JSON.parse(storedJson) : storedJson;
  } catch {
    return incoming;
  }
  if (!Array.isArray(stored) || !stored.some((z: any) => z?.low_hr != null)) return incoming;
  const lowByZone = new Map(stored.map((z: any) => [Number(z?.zone), z?.low_hr ?? null]));
  const merged = incoming.map((z: any) => ({ ...z, low_hr: lowByZone.get(Number(z?.zone)) ?? null }));
  const have = new Set(merged.map((z: any) => Number(z?.zone)));
  for (const z of stored) if (!have.has(Number(z?.zone))) merged.push({ ...z, secs: 0 });
  return merged.sort((a: any, b: any) => Number(a?.zone) - Number(b?.zone));
}

export function hydrateJson(row: any, key = "raw_json") {
  if (!row) return row;
  let raw: any = null;
  try {
    raw = row[key] ? JSON.parse(row[key]) : null;
  } catch {
    raw = null;
  }
  return { ...row, raw };
}

function cleanGarminMode(mode: any): "unofficial" | "official" | "manual" | "personal_api" | "hybrid" {
  return ["unofficial", "official", "manual", "personal_api", "hybrid"].includes(mode) ? mode : "unofficial";
}

// normalizeGarminType (fold an activity type to a coarse run/ride/swim/hike/other
// modality) now lives in ./activity-shadow.js, imported above; used both for the
// Garmin sync (upsert + run-compliance) AND the manual↔Garmin soft-dedup below.

// Garmin strength-style activities (strength_training, functional_strength_training,
// indoor_cardio with weights, etc.) are modeled as Cairn *sessions*, not loose
// activities. Matches the raw provider type, not normalizeGarminType (which folds
// these into "other"). Lifting/weight phrasing also counts.
export function isStrengthGarminType(t: any): boolean {
  return /strength|weight|lifting/i.test(String(t ?? ""));
}

function paceFrom(durationMin?: number | null, distanceKm?: number | null, type?: string | null): string | null {
  if (!durationMin || !distanceKm || distanceKm <= 0 || normalizeGarminType(type) !== "run") return null;
  const secPerKm = Math.round((durationMin * 60) / distanceKm);
  const m = Math.floor(secPerKm / 60);
  const s = String(secPerKm % 60).padStart(2, "0");
  return `${m}:${s}/km`;
}

/**
 * The Garmin source this install writes under. `garmin_activities` is UNIQUE on
 * (source_id, external_id), so a writer that resolves its own label lands the same
 * activity twice the moment GARMIN_SOURCE_LABEL is set — the sync under the labelled
 * source, the exporter under "default" — and the day then reads "2 activities merged".
 * Every writer asks here so there is exactly one answer.
 */
export function garminSourceLabel(): string {
  return process.env.GARMIN_SOURCE_LABEL || "default";
}

export function upsertGarminSource(input: GarminSourceInput = {}) {
  const label = (input.label ?? "default").toString().trim() || "default";
  // `mode` preserves on omit like every sibling field on this upsert. It used to run
  // through cleanGarminMode unconditionally, so an omitted mode arrived as
  // "unofficial" and OVERWROTE a stored "official"/"manual" — a status-only update
  // silently reconfigured the connector. Only a stated mode is written; on insert the
  // absence still means "unofficial".
  const mode = input.mode == null ? null : cleanGarminMode(input.mode);
  const cur = db.prepare(`SELECT * FROM garmin_sources WHERE provider = 'garmin' AND label = ?`).get(label) as any;
  if (!cur) {
    const info = db
      .prepare(
        `INSERT INTO garmin_sources (provider, mode, label, auth_status, token_json, sync_cursor, last_sync_at)
       VALUES ('garmin', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        mode ?? "unofficial",
        label,
        input.auth_status ?? "not_configured",
        jsonOrNull(input.token_json),
        input.sync_cursor ?? null,
        input.last_sync_at ?? null
      );
    return db.prepare(`SELECT * FROM garmin_sources WHERE id = ?`).get(info.lastInsertRowid);
  }
  // A write that would change nothing is not made: a sync stamps "connected" on the
  // source several times a pass, and every UPDATE here moves the response-freshness
  // odometer (repo/response-freshness.ts) even when the values are the same.
  const fields: Array<[string, any]> = [
    ["mode", mode],
    ["auth_status", input.auth_status ?? null],
    ["token_json", jsonOrNull(input.token_json)],
    ["sync_cursor", input.sync_cursor ?? null],
    ["last_sync_at", input.last_sync_at ?? null],
  ];
  db.prepare(
    `UPDATE garmin_sources SET ${fields.map(([c]) => `${c} = COALESCE(?, ${c})`).join(", ")}, updated_at = datetime('now')
     WHERE id = ? AND (${fields.map(([c]) => `${c} IS NOT COALESCE(?, ${c})`).join(" OR ")})`
  ).run(...fields.map(([, v]) => v), cur.id, ...fields.map(([, v]) => v));
  return db.prepare(`SELECT * FROM garmin_sources WHERE id = ?`).get(cur.id);
}

export function listGarminSources() {
  return db
    .prepare(
      `SELECT id, provider, mode, label, auth_status, sync_cursor, last_sync_at, created_at, updated_at FROM garmin_sources ORDER BY id`
    )
    .all();
}

export function getGarminSource(id?: number | null) {
  if (id) return db.prepare(`SELECT * FROM garmin_sources WHERE id = ?`).get(id) ?? null;
  return db.prepare(`SELECT * FROM garmin_sources WHERE provider = 'garmin' ORDER BY id LIMIT 1`).get() ?? null;
}

// The nullable richness columns of `garmin_activities`, paired with the input key
// they read. Every one COALESCE-merges on conflict so a sparse provider re-sync (the
// Garmin sync builds a FULL object whose absent fields are explicit nulls) can never
// null out a field an earlier, richer sync filled.
//
// The cost of that blanket COALESCE was that a stored value could never be corrected
// back to empty through any surface. `{ nullsClear: true }` — passed by the REST/MCP
// ingest boundary, never by the sync — makes an EXPLICITLY null key overwrite while an
// OMITTED key still preserves, so a hand correction can clear one field without the
// sync losing anything.
const GARMIN_ACTIVITY_MERGE_COLS: Array<[string, keyof GarminActivityInput]> = [
  ["duration_min", "duration_min"],
  ["distance_km", "distance_km"],
  ["calories", "calories"],
  ["avg_hr", "avg_hr"],
  ["max_hr", "max_hr"],
  ["ascent_m", "ascent_m"],
  ["training_load", "training_load"],
  ["training_effect", "training_effect"],
  ["moving_min", "moving_min"],
  ["elevation_loss_m", "elevation_loss_m"],
  ["aerobic_te", "aerobic_te"],
  ["anaerobic_te", "anaerobic_te"],
  ["te_label", "te_label"],
  ["avg_cadence", "avg_cadence"],
  ["max_cadence", "max_cadence"],
  ["avg_power", "avg_power"],
  ["max_power", "max_power"],
  ["norm_power", "norm_power"],
  ["avg_speed", "avg_speed"],
  ["max_speed", "max_speed"],
  ["avg_temp", "avg_temp"],
  ["vo2max", "vo2max"],
  ["hr_zones_json", "hr_zones"],
  ["exercise_sets_json", "exercise_sets"],
  ["steps", "steps"],
  ["avg_stride_len", "avg_stride_len"],
  ["min_elevation_m", "min_elevation_m"],
  ["max_elevation_m", "max_elevation_m"],
  ["lap_count", "lap_count"],
  ["avg_ground_contact_ms", "avg_ground_contact_ms"],
  ["avg_vertical_osc_cm", "avg_vertical_osc_cm"],
  ["avg_vertical_ratio", "avg_vertical_ratio"],
  ["gap_speed", "gap_speed"],
  ["body_battery_delta", "body_battery_delta"],
  ["structure_json", "structure"],
  ["laps_json", "laps"],
  ["fit_telemetry_json", "fit_telemetry"],
  ["raw_json", "raw"],
];

const GARMIN_ACTIVITY_JSON_KEYS = new Set(["hr_zones", "exercise_sets", "structure", "laps", "fit_telemetry", "raw"]);

/** Are this activity's laps already stored? (The sync fetches laps once.) */
export function garminLapsStored(externalId: string): boolean {
  return !!db
    .prepare(`SELECT 1 FROM garmin_activities WHERE external_id = ? AND laps_json IS NOT NULL LIMIT 1`)
    .get(String(externalId));
}

/** Which per-activity fetches a stored activity already holds (the sync skips those for a finished one). */
export function garminStoredFetchState(
  externalId: string
): { detail: boolean; zones: boolean; sets: boolean; fitTelemetry: boolean } | null {
  const row = db
    .prepare(
      `SELECT training_load IS NOT NULL AS detail,
              hr_zones_json IS NOT NULL AS zones,
              exercise_sets_json IS NOT NULL AS sets,
              fit_telemetry_json IS NOT NULL AS fit_telemetry
         FROM garmin_activities WHERE external_id = ? LIMIT 1`
    )
    .get(String(externalId)) as any;
  return row ? { detail: !!row.detail, zones: !!row.zones, sets: !!row.sets, fitTelemetry: !!row.fit_telemetry } : null;
}

/**
 * What the light arrival check compares a fresh activity list against: the stored
 * date / duration / distance of each named external id under this install's Garmin
 * source. A pure read — it never creates the source row (upsertGarminSource would).
 */
export function garminStoredActivityBriefs(
  externalIds: string[]
): Map<string, { date: string | null; duration_min: number | null; distance_km: number | null }> {
  const ids = [...new Set(externalIds.map((id) => String(id)).filter(Boolean))];
  const out = new Map<string, { date: string | null; duration_min: number | null; distance_km: number | null }>();
  if (!ids.length) return out;
  const rows = db
    .prepare(
      `SELECT ga.external_id, ga.date, ga.duration_min, ga.distance_km
         FROM garmin_activities ga JOIN garmin_sources gs ON gs.id = ga.source_id
        WHERE gs.provider = 'garmin' AND gs.label = ? AND ga.external_id IN (${ids.map(() => "?").join(",")})`
    )
    .all(garminSourceLabel(), ...ids) as any[];
  for (const r of rows) {
    out.set(String(r.external_id), {
      date: r.date == null ? null : String(r.date),
      duration_min: r.duration_min == null ? null : Number(r.duration_min),
      distance_km: r.distance_km == null ? null : Number(r.distance_km),
    });
  }
  return out;
}

// Did the caller STATE null for this key (clear it), or just not mention it (leave it)?
// An explicitly-`undefined` key reads as "not mentioned" — that is what a spread of an
// optional field produces, and it must not clear anything.
function statedNull(input: any, key: string): boolean {
  return !!input && typeof input === "object" && Object.hasOwn(input, key) && (input as any)[key] === null;
}

export interface GarminUpsertOptions {
  /** Let an explicitly-null field clear the stored value (omitted still preserves). */
  nullsClear?: boolean;
}

export function upsertGarminActivity(
  input: GarminActivityInput,
  sourceId?: number | null,
  options: GarminUpsertOptions & { defer?: GarminSyncDeferral | null } = {}
) {
  if (!input.external_id || !String(input.external_id).trim()) throw new Error("external_id required");
  const source = sourceId ? getGarminSource(sourceId) : upsertGarminSource({ label: garminSourceLabel() });
  if (!source) throw new Error("Garmin source not found");
  // Resolve a sparse re-sync against the normalized row BEFORE mirroring it. A
  // provider retry can contain only an external id; treating that as "today / other"
  // would move and erase an older rich activity in both tables.
  const prev = db
    .prepare(`SELECT * FROM garmin_activities WHERE source_id = ? AND external_id = ?`)
    .get(source.id, String(input.external_id)) as Record<string, any> | undefined;
  const start = input.start_time ?? prev?.start_time ?? null;
  const date = input.date || (start ? String(start).slice(0, 10) : null) || prev?.date || todayISO();
  // Strength activities become enriched Cairn *sessions* (see reconcileGarminStrength),
  // so they never get a generic `activities` row that would duplicate the workout in
  // Today's RECENT list. Cardio (run/walk/ride) still surfaces as an activity.
  const strength = isStrengthGarminType(input.type ?? prev?.type);
  // Preserve a strength label on the STORED row. normalizeGarminType folds
  // strength_training → "other", and every later strength path filters on
  // isStrengthGarminType(stored.type) — so a folded "other" made reconciliation +
  // the unreconciled-lift card structurally blind to a synced lift. Keep the raw
  // provider type for strength (still matches isStrengthGarminType); normalize the
  // rest to the coarse modality as before.
  const type = strength
    ? String(input.type ?? prev?.type ?? "").trim() || "strength_training"
    : input.type != null
      ? normalizeGarminType(input.type)
      : String(prev?.type ?? "other");
  const name = input.name ?? prev?.name ?? `Garmin ${type}`;
  const activity = strength
    ? null
    : (addActivity(
        {
        date,
        type,
        duration_min: input.duration_min ?? null,
        distance_km: input.distance_km ?? null,
        pace: paceFrom(input.duration_min, input.distance_km, type),
        text: name,
        source: "garmin",
        external_id: String(input.external_id),
        enrichment_status: null,
        notes:
          [
            input.avg_hr ? `avg HR ${Math.round(input.avg_hr)}` : null,
            input.training_load ? `load ${Math.round(input.training_load)}` : null,
            input.training_effect ? `effect ${round1(Number(input.training_effect))}` : null,
          ]
            .filter(Boolean)
            .join(" · ") || null,
        },
        options.defer
      ) as any);
  // Built from GARMIN_ACTIVITY_MERGE_COLS so the column list, the bind order and the
  // conflict clause cannot drift apart. `date`/`type` always take the incoming value
  // (both were resolved from `prev` above, so a sparse retry still writes the stored
  // one); the rest merge, or overwrite when the caller stated null under nullsClear.
  const headCols = ["source_id", "external_id", "activity_id", "date", "start_time", "type", "name"];
  const cols = [...headCols, ...GARMIN_ACTIVITY_MERGE_COLS.map(([c]) => c)];
  const mergeSets = GARMIN_ACTIVITY_MERGE_COLS.map(([col, key]) =>
    options.nullsClear && statedNull(input, key as string)
      ? `${col} = excluded.${col}`
      : `${col} = COALESCE(excluded.${col}, garmin_activities.${col})`
  );
  const updateSets = [
    "activity_id = COALESCE(excluded.activity_id, garmin_activities.activity_id)",
    "date = excluded.date",
    "start_time = COALESCE(excluded.start_time, garmin_activities.start_time)",
    "type = excluded.type",
    "name = COALESCE(excluded.name, garmin_activities.name)",
    ...mergeSets,
  ];
  const updates = updateSets.join(", ");
  // The conflict branch writes ONLY when a column would actually move. A re-sync of a
  // finished activity is the common case, and an UPDATE that changes nothing still
  // stamped synced_at, fired the coach-context update odometer and bumped the training
  // version — so every no-change sync threw away the memoized Today and coach context.
  // Each SET expression is compared against the stored value it would replace, so the
  // COALESCE rule (an incoming null keeps the stored value) reads as unchanged too.
  const changedWhere = updateSets
    .map((set) => {
      const at = set.indexOf(" = ");
      return `garmin_activities.${set.slice(0, at)} IS NOT (${set.slice(at + 3)})`;
    })
    .join(" OR ");
  const values: any[] = [
    source.id,
    String(input.external_id),
    activity?.id ?? null,
    date,
    start,
    type,
    name,
    ...GARMIN_ACTIVITY_MERGE_COLS.map(([, key]) => {
      const v = key === "hr_zones" ? keepStoredZoneBoundaries(input.hr_zones, prev?.hr_zones_json) : (input as any)[key];
      return GARMIN_ACTIVITY_JSON_KEYS.has(key as string) ? stableJsonOrNull(v) : (v ?? null);
    }),
  ];
  const info = db
    .prepare(
      `INSERT INTO garmin_activities (${cols.join(", ")}, synced_at)
     VALUES (${cols.map(() => "?").join(", ")}, datetime('now'))
     ON CONFLICT(source_id, external_id) DO UPDATE SET ${updates}, synced_at = datetime('now')
     WHERE ${changedWhere}`
    )
    .run(...values);
  const wrote = Number(info.changes) > 0;
  // Unchanged: the stored row IS the answer, so it is not read back.
  const row = hydrateJson(
    wrote || !prev
      ? db
          .prepare(`SELECT * FROM garmin_activities WHERE source_id = ? AND external_id = ?`)
          .get(source.id, String(input.external_id))
      : { ...prev }
  ) as Record<string, any>;
  if (wrote && options.defer?.written && row?.id != null) options.defer.written.add(Number(row.id));
  // Keep the general activities mirror authoritative on every normalized update.
  // Date/type are safe because the sparse path above resolved them from `prev`;
  // nullable richness COALESCEs so a shell retry cannot erase duration/distance or
  // the human-readable note already used by calendar/endurance consumers. Under
  // nullsClear a field the caller deliberately cleared must not survive in the
  // calendar copy either — but ONLY that field. This gate is per column for a reason:
  // making the whole mirror unconditional wiped `notes` (written by the enricher or a
  // REST edit) whenever any unrelated Garmin field was cleared, because `mirrorNotes`
  // is derived and reads empty unless HR/load/effect happen to be stored. So each
  // mirrored column clears only when a column it is DERIVED FROM was stated null.
  // Like the upsert above, the mirror writes only when a mirrored value would move: it
  // still puts a drifted calendar copy back, but an identical re-sync is not a write.
  let mirrored = false;
  if (!strength && row?.activity_id) {
    const cleared = (...keys: Array<keyof GarminActivityInput>) =>
      !!options.nullsClear && keys.some((k) => statedNull(input, k as string));
    const mirror = (col: string, isCleared: boolean) => (isCleared ? "?" : `COALESCE(?, ${col})`);
    const mirrorNotes =
      [
        row.avg_hr != null ? `avg HR ${Math.round(Number(row.avg_hr))}` : null,
        row.training_load != null ? `load ${Math.round(Number(row.training_load))}` : null,
        row.training_effect != null ? `effect ${round1(Number(row.training_effect))}` : null,
      ]
        .filter(Boolean)
        .join(" · ") || null;
    // raw_text mirrors `name`, which was already resolved from `prev` above and so
    // is never null here — it stays on COALESCE. pace is derived from duration and
    // distance; notes from HR, training load and training effect.
    const fields: Array<[string, string, any]> = [
      ["date", "?", row.date],
      ["type", "?", normalizeGarminType(row.type)],
      ["raw_text", mirror("raw_text", false), row.name ?? null],
      ["duration_min", mirror("duration_min", cleared("duration_min")), row.duration_min ?? null],
      ["distance_km", mirror("distance_km", cleared("distance_km")), row.distance_km ?? null],
      ["pace", mirror("pace", cleared("duration_min", "distance_km")), paceFrom(row.duration_min, row.distance_km, row.type)],
      ["notes", mirror("notes", cleared("avg_hr", "training_load", "training_effect")), mirrorNotes],
    ];
    const mirrorInfo = db
      .prepare(
        `UPDATE activities SET ${fields.map(([c, expr]) => `${c} = ${expr}`).join(", ")}
          WHERE id = ? AND (${fields.map(([c, expr]) => `${c} IS NOT ${expr}`).join(" OR ")})`
      )
      .run(...fields.map(([, , v]) => v), row.activity_id, ...fields.map(([, , v]) => v));
    mirrored = Number(mirrorInfo.changes) > 0;
  }
  // Nothing moved in either table: an identical re-sync. No bump, no invalidation, no
  // session reconcile and no event — every read keyed on this row is still true.
  if (!wrote && !mirrored) return row;
  if (options.defer) options.defer.bump = true;
  else bumpTrainingDataVersion(); // a synced effort feeds weekly-stats + endurance reads
  // addActivity invalidates on first insert, but a provider re-sync can enrich an
  // existing external id from a shell row into a real duration/distance effort.
  // That material fact must also retire the morning recommendation — but ONLY on
  // a genuine change (new row, moved date, or changed type/duration/distance); an
  // unchanged re-sync must leave the cached day reads alone.
  const material =
    !prev ||
    String(prev.date ?? "") !== String(row?.date ?? "") ||
    String(prev.type ?? "") !== String(row?.type ?? "") ||
    Number(prev.duration_min ?? -1) !== Number(row?.duration_min ?? -1) ||
    Number(prev.distance_km ?? -1) !== Number(row?.distance_km ?? -1);
  if (material) {
    // `material` above compares RAW columns, so a re-sync that nudges a duration by a
    // minute or a distance by 10 m still reads as material. The fingerprint bands both,
    // so the guard is what actually decides — and a moved date still retires BOTH days,
    // because the effort leaving the old day shrinks its effort list.
    for (const touched of [date, ...(prev?.date && String(prev.date) !== date ? [String(prev.date)] : [])]) {
      if (options.defer) options.defer.readDates.add(touched);
      else invalidateDayReadIfDecisionChanged(touched);
    }
  }
  for (const touched of [date, ...(prev?.date && String(prev.date) !== date ? [String(prev.date)] : [])]) {
    if (options.defer) options.defer.sessionDates.add(touched);
    else reconcileDailySessionsForDateSafe(touched);
  }
  emitBrainEvent({
    kind: "activity_synced",
    domain: "training",
    date,
    entity_id: row?.id ?? String(input.external_id),
    subject_key: type,
    reason: strength ? "garmin strength activity synced" : "garmin activity synced",
  });
  return row;
}

// The normalized daily columns, in the order they bind. `date`/`source_id` are
// the conflict key (handled separately); `raw_json` is appended last. Built from
// a map so the ~40-column upsert stays readable and COALESCE-merges on conflict
// (a later partial sync never nulls a field an earlier richer one filled).
const GARMIN_DAILY_COLS = [
  "steps",
  "sleep_min",
  "sleep_score",
  "resting_hr",
  "hrv_ms",
  "stress_avg",
  "body_battery_avg",
  "body_battery_min",
  "body_battery_max",
  "active_calories",
  "deep_sleep_min",
  "light_sleep_min",
  "rem_sleep_min",
  "awake_min",
  "nap_min",
  "restless_count",
  "avg_sleep_stress",
  "hrv_status",
  "max_hr",
  "min_hr",
  "hr_7d_avg",
  "stress_max",
  "body_battery_charged",
  "body_battery_drained",
  "respiration_avg",
  "respiration_min",
  "respiration_max",
  "spo2_avg",
  "spo2_min",
  "skin_temp_dev_c",
  "total_calories",
  "bmr_calories",
  "floors_climbed",
  "intensity_min_moderate",
  "intensity_min_vigorous",
  "distance_m",
  "vo2max",
  "vo2max_cycling",
  "training_readiness",
  "training_status",
  "acute_load",
  "fitness_age",
  "weight_kg",
  "body_fat_pct",
  "muscle_mass_kg",
  "body_water_pct",
  "bone_mass_kg",
  "bmi",
  "visceral_fat",
  // runner performance metrics (migration v45)
  "endurance_score",
  "hill_score",
  "race_predict_5k_sec",
  "race_predict_10k_sec",
  "race_predict_half_sec",
  "race_predict_marathon_sec",
  "training_load_balance",
  // Cairn's own shells taken back out of the day's energy (migration v113)
  "cairn_shell_kcal",
  "burned_calories",
  "wellness_active_calories",
  // Compact coach read of the same day's payloads (migration v137). ~400 bytes,
  // so it rides the window select; raw_json does not.
  "daily_telemetry_json",
] as const;

// Every stored column EXCEPT `raw_json`. The multi-day window reads (the coach
// summary below, `getRecoverySummary`'s resolver in coach.ts) only ever touch
// normalized columns, but `raw_json` averages ~57 KB per row (max ~225 KB), so a
// `SELECT *` over a 14-56 day window moved megabytes per call for nothing.
// Project instead — same row shape minus the blob. Keep in sync with the
// `garmin_daily_metrics` CREATE TABLE in db.ts; the single-row/list routes that
// genuinely want the blob keep using `SELECT *` + `hydrateJson`.
// The v113 energy-audit columns (what Cairn's own shells added to Garmin's day, and
// the raw burned / wellness-active split) stay out: they explain active/total_calories,
// which are already stored net of them, and no window read or fingerprint needs them.
const GARMIN_DAILY_AUDIT_COLS = new Set<string>(["cairn_shell_kcal", "burned_calories", "wellness_active_calories"]);

/**
 * A caller-supplied daily metric (REST / MCP) minus the v113 energy-audit fields. Those
 * are written ONLY by the sync's own fold (repo/garmin-shell-energy.ts): a hand-set
 * `cairn_shell_kcal` would claim a subtraction that never happened.
 */
export function withoutGarminDailyAuditFields<T extends Record<string, any>>(input: T): T {
  const out: Record<string, any> = { ...(input ?? {}) };
  for (const col of GARMIN_DAILY_AUDIT_COLS) delete out[col];
  return out as T;
}
const GARMIN_DAILY_ROW_COL_LIST = [
  "id",
  "source_id",
  "date",
  ...GARMIN_DAILY_COLS.filter((col) => !GARMIN_DAILY_AUDIT_COLS.has(col)),
  "created_at",
  "updated_at",
];
export const GARMIN_DAILY_ROW_COLS = GARMIN_DAILY_ROW_COL_LIST.join(", ");

function garminDailyColumnValue(input: GarminDailyMetricInput, col: string): unknown {
  if (col === "daily_telemetry_json") return stableJsonOrNull(input.daily_telemetry);
  return (input as any)[col] ?? null;
}

function isRealIsoDate(value: unknown): value is string {
  const text = String(value ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text;
}

/**
 * Write one daily-metric row and say whether anything was written. The conflict branch
 * updates ONLY when a column would actually move — raw_json included — so a re-sync of
 * a day Garmin has not revised leaves the row, its `updated_at`, the coach-context
 * update odometer and every freshness key that reads them exactly where they were.
 * Each SET expression is compared with the stored value it would replace, so the
 * COALESCE rule (an incoming null keeps the stored value) counts as unchanged.
 */
function writeGarminDailyMetric(
  input: GarminDailyMetricInput,
  sourceId: number | null | undefined,
  options: GarminUpsertOptions
): { wrote: boolean; sourceId: number } {
  if (!isRealIsoDate(input.date)) throw new Error("date must be a real YYYY-MM-DD");
  const source = (
    sourceId ? getGarminSource(sourceId) : upsertGarminSource({ label: garminSourceLabel() })
  ) as { id: number } | null;
  if (!source) throw new Error("Garmin source not found");
  const cols = ["source_id", "date", ...GARMIN_DAILY_COLS, "raw_json"];
  const placeholders = cols.map(() => "?").join(", ");
  // COALESCE(excluded, existing) so a sparse re-sync preserves richer prior values.
  // Under nullsClear (the REST/MCP ingest boundary only) a key the caller EXPLICITLY
  // set to null overwrites instead — an omitted key still preserves — so a wrong
  // stored reading can be corrected back to empty without the sync ever losing data.
  const sets = [...GARMIN_DAILY_COLS, "raw_json"].map((c): [string, string] => {
    const key = c === "raw_json" ? "raw" : c === "daily_telemetry_json" ? "daily_telemetry" : c;
    return [
      c,
      options.nullsClear && statedNull(input, key) ? `excluded.${c}` : `COALESCE(excluded.${c}, garmin_daily_metrics.${c})`,
    ];
  });
  const updates = sets.map(([c, expr]) => `${c} = ${expr}`).join(", ");
  const changed = sets.map(([c, expr]) => `garmin_daily_metrics.${c} IS NOT (${expr})`).join(" OR ");
  const values: any[] = [source.id, input.date];
  for (const c of GARMIN_DAILY_COLS) values.push(garminDailyColumnValue(input, c));
  values.push(stableJsonOrNull(input.raw));
  const info = db
    .prepare(
      `INSERT INTO garmin_daily_metrics (${cols.join(", ")})
     VALUES (${placeholders})
     ON CONFLICT(source_id, date) DO UPDATE SET ${updates}, updated_at = datetime('now')
     WHERE ${changed}`
    )
    .run(...values);
  return { wrote: Number(info.changes) > 0, sourceId: Number(source.id) };
}

export function upsertGarminDailyMetric(
  input: GarminDailyMetricInput,
  sourceId?: number | null,
  options: GarminUpsertOptions & { emitEvent?: boolean; deferInvalidation?: boolean } = {}
) {
  const { wrote, sourceId: sid } = writeGarminDailyMetric(input, sourceId, options);
  // Deferred by the batch writer below, which does BOTH exactly once for the whole
  // pass instead of once per synced day — see upsertGarminDailyMetrics. An unchanged
  // row asks neither: nothing a read depends on moved.
  if (wrote && !options.deferInvalidation) {
    bumpTrainingDataVersion(); // fresh recovery (HRV/RHR) shifts the program-state deload read
    // A Garmin sync brings fresh recovery, but a sync is mostly re-writing numbers that
    // drift a point or two — and it runs several times a day, per synced date. Only
    // retire today's Brief when the decision genuinely moved (see the helper's note).
    invalidateDayReadIfDecisionChanged();
  }
  const row = hydrateGarminDaily(
    hydrateJson(db.prepare(`SELECT * FROM garmin_daily_metrics WHERE source_id = ? AND date = ?`).get(sid, input.date))
  );
  if (wrote && options.emitEvent !== false) {
    emitBrainEvent({
      kind: "recovery_metrics_changed",
      domain: "recovery",
      date: input.date,
      entity_id: sid,
      subject_key: "garmin",
    });
  }
  return row;
}

/**
 * ONE Garmin daily-metric pass, written as one pass.
 *
 * A sync writes up to 14 days of daily metrics in a loop, and each single-row upsert
 * used to end with `bumpTrainingDataVersion()` + `invalidateDayReadIfDecisionChanged()`.
 * The second of those recomputes the deterministic day read to compare fingerprints —
 * program state, training signals, the 14-day recovery window, the 21-day expenditure,
 * all of it — so a routine 14-day sync paid for FOURTEEN full day-read rebuilds
 * back-to-back, synchronously, on a Pi. They all asked the same question of the same
 * date (the guarded invalidation defaults to TODAY, whatever day the row is dated), so
 * thirteen of them were answered against a half-written picture and thrown away.
 *
 * The batch defers both and does them once, after the last row lands. That is not a
 * weaker guarantee: the surviving compare reads the FINAL state of the pass, so a
 * decision the sync genuinely moved still retires the cached read, and a sync that
 * only nudged numbers still leaves the athlete's warm Brief alone. It is strictly
 * more accurate than the per-row version, which could retire a Brief on an
 * intermediate state the completed pass then walked back.
 *
 * A pass whose every day comes back exactly as stored writes nothing and asks
 * nothing. Each row's result is a small `{date, source_id, wrote}` note rather than
 * the stored row: no caller reads the row back, and reading it meant pulling and
 * parsing every day's full raw payload for nothing.
 */
export function upsertGarminDailyMetrics(
  inputs: GarminDailyMetricInput[],
  sourceId?: number | null,
  options: GarminUpsertOptions & { emitEvent?: boolean } = {}
): Array<{ date: string; source_id: number; wrote: boolean }> {
  const out: Array<{ date: string; source_id: number; wrote: boolean }> = [];
  for (const input of inputs) {
    const { wrote, sourceId: sid } = writeGarminDailyMetric(input, sourceId, options);
    out.push({ date: String(input.date), source_id: sid, wrote });
    if (wrote && options.emitEvent !== false) {
      emitBrainEvent({
        kind: "recovery_metrics_changed",
        domain: "recovery",
        date: input.date,
        entity_id: sid,
        subject_key: "garmin",
      });
    }
  }
  if (out.some((r) => r.wrote)) {
    bumpTrainingDataVersion();
    invalidateDayReadIfDecisionChanged();
  }
  return out;
}

// ---- HRV status vocabulary --------------------------------------------------
// Garmin's `hrvStatus` carries one more value than the four that mean anything:
// `NONE`, which is the device saying it has NO status yet (too few nights to build a
// baseline). Stored verbatim it becomes a status — the coach context renders it
// beside "balanced" and "unbalanced" as though it were one, and a model reading
// "hrv_status: NONE" has no way to tell "no reading" from a reading. Absence must look
// like absence, so anything outside the documented set is stored as NULL.
export const GARMIN_HRV_STATUSES = ["balanced", "unbalanced", "low", "poor"] as const;

/** The stored value, or null when Garmin reported no status (`NONE`) or junk. */
export function normalizeGarminHrvStatus(value: unknown): string | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  // Case is preserved: consumers lowercase before comparing, and the raw casing is
  // what the provider sent. Only membership is checked.
  return (GARMIN_HRV_STATUSES as readonly string[]).includes(text.toLowerCase()) ? text : null;
}

// ---- sleep coverage ---------------------------------------------------------
// How many of the recent nights the watch sent NOTHING for.
//
// A device that stops reporting sleep is not a Cairn bug and not an athlete failure:
// the watch came off, the battery died, Garmin returned an empty sleep DTO. Cairn
// handles that absence correctly everywhere — a missing night is ABSENT, never a bad
// night — and that correctness is exactly what makes the gap invisible. The athlete
// sees a Brief that quietly stops mentioning sleep, with no way to learn why.
//
// So: one number over a short window, for one calm line on the sync surface. It is a
// COVERAGE fact, never a judgement, and it counts EVERY source — a night Apple Health
// supplied is a night that is not missing.
export const SLEEP_COVERAGE_WINDOW_NIGHTS = 7;
export function sleepNightsMissing(
  windowNights: number = SLEEP_COVERAGE_WINDOW_NIGHTS,
  asOf: string = localDateISO()
): number {
  const nights = Math.max(1, Math.min(31, Math.trunc(windowNights) || SLEEP_COVERAGE_WINDOW_NIGHTS));
  const until = /^\d{4}-\d{2}-\d{2}$/.test(String(asOf ?? "")) ? String(asOf) : localDateISO();
  const since = addDaysISO(until, -(nights - 1));
  const covered = new Set<string>();
  // Sleep rows are dated by the WAKE day (CLAUDE.md), so the window is plain dates.
  for (const table of ["garmin_daily_metrics", "daily_metrics"]) {
    try {
      for (const row of db
        .prepare(
          `SELECT DISTINCT date FROM ${table}
            WHERE sleep_min IS NOT NULL AND sleep_min > 0 AND date >= ? AND date <= ?`
        )
        .all(since, until) as any[]) {
        covered.add(String(row.date));
      }
    } catch {
      /* a table this install does not have contributes no coverage */
    }
  }
  return Math.max(0, nights - covered.size);
}

// hydrateJson + parse the per-activity JSON arrays (hr_zones, exercise_sets, structure, laps) into
// clean fields, dropping the raw *_json strings.
function hydrateGarminActivity(r: any) {
  if (!r) return r;
  const out = hydrateJson(r) as any;
  for (const key of ["hr_zones_json", "exercise_sets_json", "structure_json", "laps_json", "fit_telemetry_json"] as const) {
    const field = key.replace(/_json$/, "");
    let v: any = null;
    try {
      v = out[key] ? JSON.parse(out[key]) : null;
    } catch {
      v = null;
    }
    out[field] = v;
    delete out[key];
  }
  return out;
}

export function listGarminActivities(limit = 30) {
  return (db.prepare(`SELECT * FROM garmin_activities ORDER BY date DESC, id DESC LIMIT ?`).all(limit) as any[]).map(
    (r) => hydrateGarminActivity(r)
  );
}

export function getGarminActivity(id: number) {
  return hydrateGarminActivity(db.prepare(`SELECT * FROM garmin_activities WHERE id = ?`).get(id));
}

export function deleteGarminActivity(id: number) {
  const row = db.prepare(`SELECT * FROM garmin_activities WHERE id = ?`).get(id) as any;
  if (!row) return false;
  const date = String(row.date || todayISO());
  db.exec("SAVEPOINT delete_garmin_activity");
  try {
    db.prepare(`DELETE FROM garmin_activities WHERE id = ?`).run(id);
    if (row.activity_id != null) {
      db.prepare(`DELETE FROM activities WHERE id = ? AND source = 'garmin'`).run(Number(row.activity_id));
    }
    db.exec("RELEASE SAVEPOINT delete_garmin_activity");
  } catch (error) {
    db.exec("ROLLBACK TO SAVEPOINT delete_garmin_activity");
    db.exec("RELEASE SAVEPOINT delete_garmin_activity");
    throw error;
  }
  bumpTrainingDataVersion();
  invalidateDayRead(date);
  reconcileDailySessionsForDateSafe(date);
  return true;
}

// Strength-style Garmin activities for a single date or a recent window (used by
// the reconcile endpoint / MCP tool). Filtered by raw provider type.
export function listStrengthGarminActivities(opts: { date?: string; days?: number } = {}): any[] {
  if (opts.date) {
    return (db.prepare(`SELECT * FROM garmin_activities WHERE date = ? ORDER BY id`).all(opts.date) as any[]).filter(
      (r) => isStrengthGarminType(r.type)
    );
  }
  const days = Math.max(1, Math.min(365, opts.days ?? 30));
  const since = addDaysISO(localDateISO(), -(days - 1)) ?? localDateISO();
  return (
    db.prepare(`SELECT * FROM garmin_activities WHERE date >= ? ORDER BY date DESC, id DESC`).all(since) as any[]
  ).filter((r) => isStrengthGarminType(r.type));
}

// Synced Garmin *strength* activities that haven't been linked to a Cairn session
// yet (`session_id` null) — the watch logged a lift Cairn doesn't know about. Drives
// the calm "reconcile?" Today card; reconciling clears the list (the row gets a
// session_id). Newest-first, hydrated like listGarminActivities. Always [] when
// Garmin isn't configured (no rows).
export function listUnreconciledGarminStrength(days = 30): any[] {
  const d = Math.max(1, Math.min(365, days));
  const since = addDaysISO(localDateISO(), -(d - 1)) ?? localDateISO();
  return (
    db
      .prepare(`SELECT * FROM garmin_activities WHERE date >= ? AND session_id IS NULL ORDER BY date DESC, id DESC`)
      .all(since) as any[]
  )
    .filter((r) => isStrengthGarminType(r.type))
    .map((r) => hydrateGarminActivity(r));
}

// Sum two HR-zone arrays ([{zone,secs,low_hr?}]) by zone — the day's combined
// time-in-zone when more than one strength activity contributed. Null-safe; missing
// secs read as 0, low_hr kept from whichever side has it. Returns null only when
// BOTH sides are empty (so an absent zone breakdown never overwrites a real one).
function mergeHrZones(a: any, b: any): any {
  const av = Array.isArray(a) ? a : [];
  const bv = Array.isArray(b) ? b : [];
  if (!av.length && !bv.length) return null;
  const byZone = new Map<number, any>();
  for (const z of [...av, ...bv]) {
    const zone = Number(z?.zone);
    if (!Number.isFinite(zone)) continue;
    const prev = byZone.get(zone) || { zone, secs: 0, low_hr: null };
    prev.secs += Number(z?.secs) || 0;
    if (prev.low_hr == null && z?.low_hr != null) prev.low_hr = z.low_hr;
    byZone.set(zone, prev);
  }
  const out = [...byZone.values()].sort((x, y) => x.zone - y.zone);
  return out.length ? out : null;
}

// Combine two same-day strength physiology contributions conservatively: summable
// fields (calories, time-in-zone) ADD; the HR picture (avg/max HR, training-effect)
// takes the MAX — neither activity's load is dropped just because it was shorter.
function mergePhysiology(a: any, b: any) {
  const sum = (x: any, y: any) => (x == null && y == null ? null : (Number(x) || 0) + (Number(y) || 0));
  const max = (x: any, y: any) => (x == null && y == null ? null : Math.max(Number(x) || 0, Number(y) || 0));
  return {
    avg_hr: max(a.avg_hr, b.avg_hr),
    max_hr: max(a.max_hr, b.max_hr),
    calories: sum(a.calories, b.calories),
    training_effect: max(a.training_effect, b.training_effect),
    aerobic_te: max(a.aerobic_te, b.aerobic_te),
    anaerobic_te: max(a.anaerobic_te, b.anaerobic_te),
    hr_zones: mergeHrZones(a.hr_zones, b.hr_zones),
  };
}

// The bare physiology contribution of one garmin_activities row (HR/zones/calories/TE).
function physiologyOf(row: any) {
  let hr_zones: any = null;
  try {
    hr_zones = row.hr_zones_json ? JSON.parse(row.hr_zones_json) : null;
  } catch {
    hr_zones = null;
  }
  return {
    external_id: row.external_id ?? null,
    type: row.type ?? "strength_training",
    name: row.name ?? null,
    duration_min: row.duration_min ?? row.moving_min ?? null,
    avg_hr: row.avg_hr ?? null,
    max_hr: row.max_hr ?? null,
    calories: row.calories ?? null,
    training_effect: row.training_effect ?? null,
    aerobic_te: row.aerobic_te ?? null,
    anaerobic_te: row.anaerobic_te ?? null,
    hr_zones,
  };
}

// The session-blob fields reconcileGarminStrength DERIVES (or normalizes) on every run.
// Any other field in `sessions.garmin_json` belongs to another writer and is carried
// through the rebuild as stored.
const GARMIN_RECONCILE_OWNED_KEYS = [
  "external_id",
  "type",
  "name",
  "duration_min",
  "avg_hr",
  "max_hr",
  "calories",
  "training_effect",
  "aerobic_te",
  "anaerobic_te",
  "hr_zones",
  "activity_count",
  "imported_set_activity_ids",
  "cairn_sets_authoritative",
  "summary",
  "intensity",
  "extrapolated",
  "reconciled_at",
  "agent",
] as const;

// Deterministic merge of a Garmin strength activity into the day's Cairn session:
// attach the physiology layer (HR/zones/calories/TE) to sessions.garmin_json, link
// garmin_activities.session_id, and drop any stale duplicate generic activity row.
// Runs during sync regardless of agent availability; the agentic layer (enrich.ts)
// adds the narrative summary + extrapolated exercises on top. Returns null if the
// row isn't a strength activity. Idempotent (safe to re-run on every sync).
//
// MULTI-ACTIVITY DAYS: when two (or more) strength activities land on the SAME day
// they map to ONE session, so a single blob has to represent the whole day's load.
// The longest activity is the PRIMARY (its name/duration + any agentic narrative
// front the blob), but the physiology of EVERY contributing activity is MERGED in —
// calories + time-in-zone SUM, the HR/effort picture takes the MAX — so the shorter
// activity's load is never silently discarded. The merge is REBUILT from scratch
// from all linked same-day rows on every reconcile (not accumulated), so re-syncs
// stay perfectly idempotent (no double-counting). A single-activity day collapses to
// exactly the prior behaviour (the merge of a row with itself = that row).
export function reconcileGarminStrength(
  garminActivityId: number,
  options: { defer?: GarminSyncDeferral | null } = {}
) {
  const row = db.prepare(`SELECT * FROM garmin_activities WHERE id = ?`).get(garminActivityId) as any;
  if (!row || !isStrengthGarminType(row.type)) return null;
  const date = row.date || todayISO();

  // Clean up any stale generic activity row this Garmin activity created before we
  // started modeling strength as a session (so it stops duplicating in RECENT).
  // Every write below is counted, so a re-reconcile of an activity nothing has moved
  // (the sync re-offers every strength activity in its window, every pass) writes
  // nothing and moves no freshness key.
  let changed = 0;
  if (row.external_id) {
    changed += Number(
      db.prepare(`DELETE FROM activities WHERE source = 'garmin' AND external_id = ?`).run(String(row.external_id))
        .changes
    );
  }

  const session = getOrCreateSession(date) as any;

  // Capture whether Cairn already owns this session's sets, but leave an empty new
  // session unresolved until its queued strength job actually starts. The athlete may
  // log sets in that window. Once a boolean exists, preserve it forever: watch-only
  // false remains importable on later re-syncs even after its imported sets exist.
  const preexistingSets = setsForSession(session.id) as any[];

  // Link this row first, so the "all contributing rows" query below sees it (the
  // merge then reads every strength row attached to this session — including any
  // that linked on an earlier sync — and the one we're reconciling now).
  changed += Number(
    db
      .prepare(`UPDATE garmin_activities SET session_id = ? WHERE id = ? AND session_id IS NOT ?`)
      .run(session.id, garminActivityId, session.id).changes
  );

  // Preserve any narrative/extrapolation a prior agentic pass wrote.
  let existing: any = null;
  try {
    existing = session.garmin_json ? JSON.parse(session.garmin_json) : null;
  } catch {
    existing = null;
  }

  // Every strength activity that contributes to this day's session. Idempotent by
  // construction: we recompute the merged physiology from the full set each time
  // rather than folding the new row into a running total (a re-sync would otherwise
  // double-count). Longest-duration row is the PRIMARY (fronts name/duration).
  const contributors = (
    db.prepare(`SELECT * FROM garmin_activities WHERE session_id = ? ORDER BY id`).all(session.id) as any[]
  ).filter((r) => isStrengthGarminType(r.type));
  // Should always include `row` (just linked), but fall back to it if a read race lost it.
  const rows = contributors.length ? contributors : [row];

  const phys = rows.map(physiologyOf);
  const primary = phys.reduce((a, b) => ((b.duration_min ?? -1) > (a.duration_min ?? -1) ? b : a), phys[0]);
  const merged = phys.reduce((acc, p) => mergePhysiology(acc, p), {
    avg_hr: null,
    max_hr: null,
    calories: null,
    training_effect: null,
    aerobic_te: null,
    anaerobic_te: null,
    hr_zones: null,
  } as any);

  const existingSetAuthority = existing?.cairn_sets_authoritative;
  const setAuthority =
    typeof existingSetAuthority === "boolean" ? existingSetAuthority : preexistingSets.length > 0 ? true : undefined;
  // When the carrier is a shell CAIRN created, the session's own duration is the
  // measurement and the activity is the echo — so the echo may lengthen the blob but
  // never shorten it. Garmin reports a manual strength shell's "moving" time as the
  // summed length of the set slots Cairn wrote, which once turned a 34-minute session
  // into six on the training log. A watch recording is not touched: that IS the
  // measurement, and a session the athlete left running longer than they trained
  // should read the watch's number.
  const sessionDurationMin = session.duration_min == null ? null : Number(session.duration_min);
  const primaryDurationMin =
    isCairnAuthoredName(primary.name) && sessionDurationMin != null && Number.isFinite(sessionDurationMin)
      ? Math.max(sessionDurationMin, Number(primary.duration_min) || 0)
      : primary.duration_min;
  // Everything the reconcile does NOT derive is somebody else's record and rides
  // forward untouched: the set import's parked `unattributed_sets`, the write-back's
  // `export`, the strength job's `settled_activity_versions`, and any field a later
  // writer adds. The blob is rebuilt on every reconcile, and since the sync stopped
  // re-queueing settled activities nothing else re-writes those fields — a rebuild
  // that named only what it knew about silently dropped the rest.
  const carried: Record<string, unknown> =
    existing && typeof existing === "object" && !Array.isArray(existing) ? { ...existing } : {};
  for (const key of GARMIN_RECONCILE_OWNED_KEYS) delete carried[key];
  // Two of those records are PER ACTIVITY, and they describe only activities that still
  // feed this session. A manual shell the retarget deleted, or an activity that moved to
  // another day, would otherwise leave its parked sets counted on this session's card
  // ("N sets the watch couldn't name") and its marker riding here forever. Each parked
  // entry names its activity (`activity_key`, the set import's key); an entry with no
  // key is legacy shape and is kept rather than guessed about.
  const contributingKeys = new Set(rows.map((r) => garminStrengthActivityKey(r)));
  if (Array.isArray(carried.unattributed_sets)) {
    const kept = (carried.unattributed_sets as any[]).filter((entry) => {
      const key = entry && typeof entry === "object" ? String(entry.activity_key ?? "") : "";
      return !key || contributingKeys.has(key);
    });
    if (kept.length) carried.unattributed_sets = kept;
    else delete carried.unattributed_sets;
  }
  if (Array.isArray(carried.settled_activity_versions)) {
    carried.settled_activity_versions = (carried.settled_activity_versions as unknown[])
      .map((v) => String(v))
      .filter((v) => contributingKeys.has(v.slice(0, v.lastIndexOf("@"))));
  }
  const blob = {
    ...carried,
    // Identity fronted by the primary (longest) activity — preserves single-activity output.
    external_id: primary.external_id,
    type: primary.type,
    name: primary.name,
    duration_min: primaryDurationMin,
    // Merged physiology across ALL contributing same-day activities.
    avg_hr: merged.avg_hr,
    max_hr: merged.max_hr,
    calories: merged.calories,
    training_effect: merged.training_effect,
    aerobic_te: merged.aerobic_te,
    anaerobic_te: merged.anaerobic_te,
    hr_zones: merged.hr_zones,
    // Plain count so the surface can note "2 activities merged" when >1 (1 = the
    // normal single-activity case). Never a score; just provenance.
    activity_count: rows.length,
    imported_set_activity_ids: Array.isArray(existing?.imported_set_activity_ids)
      ? [...new Set(existing.imported_set_activity_ids.map((id: any) => String(id)).filter(Boolean))].slice(-32)
      : [],
    // Absent means pending: processGarminStrengthJob resolves it from the current
    // set state immediately before any watch-derived sets can be written.
    ...(setAuthority === undefined ? {} : { cairn_sets_authoritative: setAuthority }),
    // `export` (what we already wrote BACK to Garmin, src/garminExport.ts) rides in
    // `carried` above: forgetting it would make the next pass re-write the same sets
    // onto the watch.
    // Carry the agentic narrative forward whenever the day already had one.
    summary: existing ? (existing.summary ?? null) : null,
    intensity: existing ? (existing.intensity ?? null) : null,
    extrapolated: existing ? !!existing.extrapolated : false,
    reconciled_at: new Date().toISOString(),
    agent: existing ? (existing.agent ?? null) : null,
  };
  // `reconciled_at` is the one field that moves on every run, so it is left out of the
  // "did anything change" question: a blob equal in everything else is not rewritten.
  const { reconciled_at: _blobStamp, ...blobFacts } = blob;
  const { reconciled_at: _storedStamp, ...storedFacts } = existing && typeof existing === "object" ? existing : ({} as any);
  if (!existing || stableJson(blobFacts) !== stableJson(storedFacts)) {
    db.prepare(`UPDATE sessions SET garmin_json = ? WHERE id = ?`).run(JSON.stringify(blob), session.id);
    changed++;
  }
  let exercise_sets: any = null;
  try {
    exercise_sets = row.exercise_sets_json ? JSON.parse(row.exercise_sets_json) : null;
  } catch {
    exercise_sets = null;
  }
  if (changed > 0) {
    // The merge writes physiology onto sessions.garmin_json, which the day-read grades
    // never look at (dayLoad reads logged_sets and garmin_activities). A re-sync rewrites
    // a near-identical blob, so the guarded form keeps this idempotent — the sibling
    // patch path below (patchSessionGarmin) has been guarded for exactly this reason.
    if (options.defer) options.defer.readDates.add(date);
    else invalidateDayReadIfDecisionChanged(date);
    // links a session + deletes the stale generic activity row
    if (options.defer) {
      options.defer.bump = true;
      options.defer.sessionDates.add(date);
    } else {
      bumpTrainingDataVersion();
      reconcileDailySessionsForDateSafe(date);
    }
  }
  // is_primary reflects whether THIS reconciled row is the day's primary (longest).
  const isPrimary = primary.external_id === (row.external_id ?? null);
  return {
    session: getSessionDetail(session.id),
    has_manual_sets: preexistingSets.length > 0,
    exercise_sets,
    is_primary: isPrimary,
  };
}

// ---- quiet reconcile: one-tap Undo snapshot/restore (round W2.2) ----------------
// Today used to make the athlete tap "confirm" on a merge the server already
// computed deterministically. Under heads-up autonomy (Amendment 3) a bounded,
// reversible change like this lands quietly and announces itself with an Undo,
// instead of asking. These two functions are the snapshot/restore half of that:
// today-agenda.ts snapshots BEFORE calling reconcileGarminStrength for each row,
// stores it as a `garmin_strength` brain_rollbacks payload, and revertDecision
// (src/domain/brain/autonomy-service.ts) calls revertGarminReconcile on Undo.
export interface GarminReconcileRollbackSession {
  session_id: number;
  prior_garmin_json: string | null;
  activity_ids: number[];
}
export interface GarminReconcileRollbackPayload {
  version: 1;
  sessions: GarminReconcileRollbackSession[];
}

// Snapshot each affected session's PRE-merge garmin_json, grouped by session
// (same-day strength activities always merge into one session). Call this
// BEFORE reconcileGarminStrength() runs on any of `rows`.
export function snapshotGarminReconcileState(rows: { id: number; date?: string | null }[]): GarminReconcileRollbackPayload {
  const bySession = new Map<number, GarminReconcileRollbackSession>();
  for (const row of rows) {
    const date = row.date || todayISO();
    const session = getOrCreateSession(date) as any;
    let entry = bySession.get(session.id);
    if (!entry) {
      entry = { session_id: session.id, prior_garmin_json: session.garmin_json ?? null, activity_ids: [] };
      bySession.set(session.id, entry);
    }
    entry.activity_ids.push(Number(row.id));
  }
  return { version: 1, sessions: [...bySession.values()] };
}

// Undo a quiet reconcile: restore each affected session's garmin_json to its
// pre-merge snapshot and unlink the activities that were merged in. Ownership-
// guarded — a session is only restored while it still holds EXACTLY the
// activities this snapshot linked; anything that touched it since (a re-sync, a
// second reconcile) wins over the undo, and that session is left alone.
export function revertGarminReconcile(payload: GarminReconcileRollbackPayload): void {
  if (!payload || !Array.isArray(payload.sessions)) return;
  for (const entry of payload.sessions) {
    const linked = (
      db.prepare(`SELECT id FROM garmin_activities WHERE session_id = ?`).all(entry.session_id) as any[]
    ).map((r) => Number(r.id));
    const stillOwned =
      entry.activity_ids.length === linked.length && entry.activity_ids.every((id) => linked.includes(id));
    if (!stillOwned) continue;
    const current = db.prepare(`SELECT garmin_json FROM sessions WHERE id = ?`).get(entry.session_id) as any;
    let restored = entry.prior_garmin_json;
    // An export that landed AFTER the snapshot was taken must survive Undo: dropping
    // it would make the next write-back invent a second manual activity for a day
    // that already has one.
    try {
      const currentBlob = current?.garmin_json ? JSON.parse(current.garmin_json) : null;
      const exportRecord = currentBlob?.export;
      // The same holds for a write still owed: it remembers a create whose answer was lost.
      const retryRecord = currentBlob?.export_retry;
      if (exportRecord || retryRecord) {
        const priorBlob = restored ? JSON.parse(restored) : {};
        const merged = priorBlob && typeof priorBlob === "object" && !Array.isArray(priorBlob) ? priorBlob : {};
        if (exportRecord) merged.export = exportRecord;
        if (retryRecord) merged.export_retry = retryRecord;
        else delete merged.export_retry;
        restored = JSON.stringify(merged);
      }
    } catch {
      /* a bad blob keeps the snapshot as-is */
    }
    db.prepare(`UPDATE sessions SET garmin_json = ? WHERE id = ?`).run(restored, entry.session_id);
    for (const id of entry.activity_ids) {
      db.prepare(`UPDATE garmin_activities SET session_id = NULL WHERE id = ?`).run(id);
    }
    const session = db.prepare(`SELECT date FROM sessions WHERE id = ?`).get(entry.session_id) as any;
    if (session?.date) invalidateDayReadIfDecisionChanged(session.date);
  }
  bumpTrainingDataVersion();
}

// ---- the strength job's per-activity completion marker -----------------------------
// The `garmin_strength` enrichment job's work is per ACTIVITY (its set import is keyed
// by the activity, its narrative reads that activity), but a session can carry several
// strength activities, and the enrich queue lives in memory only. So "this activity's
// job is done" is recorded durably on the session blob as `<activity key>@<synced_at>`
// in `settled_activity_versions`, written by the job when it reaches an outcome a rerun
// would only repeat (the narrative landed, or the activity is Cairn's own echo). The
// `synced_at` half is the row's version: the upsert stamps it only when a stored value
// moves, so a revised activity no longer matches its old marker and is offered again.
// The reconcile carries the list through its rebuild like any field it does not own.

/** How many settled versions one session remembers (a day rarely holds more than two). */
const MAX_SETTLED_ACTIVITY_VERSIONS = 32;

/** The key the set import and the completion marker both name an activity by. */
export function garminStrengthActivityKey(ga: { id?: unknown; external_id?: unknown }): string {
  return String(ga?.external_id ?? `garmin-activity:${ga?.id}`);
}

/** This version of the activity row, as the completion marker records it. */
export function garminStrengthActivityVersion(ga: {
  id?: unknown;
  external_id?: unknown;
  synced_at?: unknown;
}): string {
  return `${garminStrengthActivityKey(ga)}@${String(ga?.synced_at ?? "")}`;
}

/**
 * The SQL twin of garminStrengthActivityVersion over a `garmin_activities ga JOIN
 * sessions s` row: TRUE when the session blob records this activity's CURRENT version as
 * settled. A malformed blob reads as "not settled" rather than failing the query.
 */
//
// A session narrated BEFORE the marker existed has a summary and no list at all. Its
// activities were re-narrated on every pass back then, so it reads as settled rather
// than costing one more agent run per old workout on the first pass after an upgrade;
// a row the pass actually changes is still offered (`changed`, enrich.ts), and offering
// it moves the session onto the per-activity rule durably (adoptPerActivityStrengthMarker).
export const GARMIN_STRENGTH_ACTIVITY_SETTLED_SQL = `(EXISTS (
  SELECT 1 FROM json_each(
      CASE WHEN json_valid(s.garmin_json) THEN s.garmin_json ELSE '{}' END,
      '$.settled_activity_versions') AS settled
   WHERE settled.value = COALESCE(CAST(ga.external_id AS TEXT), 'garmin-activity:' || ga.id)
                         || '@' || COALESCE(ga.synced_at, '')
) OR (json_valid(s.garmin_json)
      AND json_type(s.garmin_json, '$.settled_activity_versions') IS NULL
      AND json_extract(s.garmin_json, '$.summary') IS NOT NULL))`;

function withSettledVersion(prior: unknown, version: string): string[] {
  const key = version.slice(0, version.lastIndexOf("@"));
  // One entry per activity: a newer version of the same activity replaces its old one.
  const kept = (Array.isArray(prior) ? prior : [])
    .map((v) => String(v))
    .filter((v) => v && v.slice(0, v.lastIndexOf("@")) !== key);
  return [...kept, version].slice(-MAX_SETTLED_ACTIVITY_VERSIONS);
}

// ---- sessions narrated before the marker existed ----------------------------------
// The moment a job is offered for an activity of a legacy session (summary, no list),
// the session moves onto the per-activity rule: its OTHER linked strength activities
// are recorded settled at their current versions and the offered one is left owed. So
// a job lost to a restart stays owed, instead of being hidden again by the legacy arm.

function parseSessionGarminBlob(raw: unknown): Record<string, any> {
  let blob: any = {};
  try {
    blob = raw ? JSON.parse(String(raw)) : {};
  } catch {
    blob = {};
  }
  return blob && typeof blob === "object" && !Array.isArray(blob) ? blob : {};
}

/** The SQL legacy arm, in JS: a summary and no `settled_activity_versions` key. */
function isLegacyNarratedBlob(blob: Record<string, any>): boolean {
  return !Object.hasOwn(blob, "settled_activity_versions") && blob.summary != null;
}

/** Current versions of the session's linked strength activities, all but `exceptKey`. */
function linkedStrengthVersionsExcept(sessionId: number, exceptKey: string): string[] {
  const rows = db
    .prepare(`SELECT id, external_id, synced_at, type FROM garmin_activities WHERE session_id = ? ORDER BY id`)
    .all(sessionId) as any[];
  return rows
    .filter((r) => isStrengthGarminType(r.type) && garminStrengthActivityKey(r) !== exceptKey)
    .map((r) => garminStrengthActivityVersion(r))
    .slice(-MAX_SETTLED_ACTIVITY_VERSIONS);
}

/**
 * The list after recording `version`. `stored` is the blob AS STORED (before any patch in
 * the same write — a narrative's own new summary must not make a fresh session look
 * legacy): a legacy session's other linked activities are seeded as settled first.
 */
function settledListWith(sessionId: number, stored: Record<string, any>, version: string): string[] {
  const prior = isLegacyNarratedBlob(stored)
    ? linkedStrengthVersionsExcept(sessionId, version.slice(0, version.lastIndexOf("@")))
    : stored.settled_activity_versions;
  return withSettledVersion(prior, version);
}

/**
 * Put a legacy session (summary, no list) on the per-activity rule before a job is
 * offered for one of its activities: every OTHER linked strength activity is recorded
 * settled at its current version, this one stays owed. Returns whether it wrote — only
 * ever for a legacy session, which the sync offers only for a row this pass wrote.
 */
export function adoptPerActivityStrengthMarker(garminActivityId: number): boolean {
  const ga = db
    .prepare(`SELECT id, external_id, session_id FROM garmin_activities WHERE id = ?`)
    .get(garminActivityId) as any;
  if (!ga?.session_id) return false;
  const s = db.prepare(`SELECT garmin_json FROM sessions WHERE id = ?`).get(ga.session_id) as any;
  if (!s) return false;
  const blob = parseSessionGarminBlob(s.garmin_json);
  if (!isLegacyNarratedBlob(blob)) return false;
  blob.settled_activity_versions = linkedStrengthVersionsExcept(ga.session_id, garminStrengthActivityKey(ga));
  db.prepare(`UPDATE sessions SET garmin_json = ? WHERE id = ?`).run(JSON.stringify(blob), ga.session_id);
  return true;
}

/**
 * Record that the strength job finished for this activity version, without touching
 * anything else in the blob. A no-op (no write) when it is already recorded.
 */
export function markGarminStrengthActivitySettled(sessionId: number, version: string): boolean {
  const s = db.prepare(`SELECT garmin_json FROM sessions WHERE id = ?`).get(sessionId) as any;
  if (!s || !version) return false;
  const blob = parseSessionGarminBlob(s.garmin_json);
  const prior = Array.isArray(blob.settled_activity_versions) ? blob.settled_activity_versions.map(String) : [];
  if (prior.includes(version)) return false;
  blob.settled_activity_versions = settledListWith(sessionId, blob, version);
  db.prepare(`UPDATE sessions SET garmin_json = ? WHERE id = ?`).run(JSON.stringify(blob), sessionId);
  return true;
}

// Merge the agentic narrative (summary / intensity / extrapolated flag / agent)
// into a session's existing Garmin blob. Used by enrich.ts after the agent runs.
export function updateSessionGarminNarrative(
  sessionId: number,
  patch: {
    summary?: string | null;
    intensity?: string | null;
    extrapolated?: boolean;
    agent?: string | null;
    cairn_sets_authoritative?: boolean;
    imported_set_activity_ids?: string[];
    /** The strength job finished for this activity version (garminStrengthActivityVersion). */
    settled_activity_version?: string | null;
  }
) {
  const s = db.prepare(`SELECT garmin_json FROM sessions WHERE id = ?`).get(sessionId) as any;
  if (!s) return null;
  const blob: any = parseSessionGarminBlob(s.garmin_json);
  const stored = { ...blob };
  if (patch.summary !== undefined) blob.summary = patch.summary;
  if (patch.intensity !== undefined) blob.intensity = patch.intensity;
  if (patch.extrapolated !== undefined) blob.extrapolated = !!patch.extrapolated;
  if (patch.agent !== undefined) blob.agent = patch.agent;
  if (patch.cairn_sets_authoritative !== undefined) {
    blob.cairn_sets_authoritative = patch.cairn_sets_authoritative;
  }
  if (patch.imported_set_activity_ids !== undefined) {
    blob.imported_set_activity_ids = [
      ...new Set(patch.imported_set_activity_ids.map((id) => String(id)).filter(Boolean)),
    ].slice(-32);
  }
  // In the SAME write as the narrative: a crash between two writes would leave a
  // summary with no marker list, which the legacy arm reads as settled forever.
  if (patch.settled_activity_version) {
    blob.settled_activity_versions = settledListWith(sessionId, stored, patch.settled_activity_version);
  }
  db.prepare(`UPDATE sessions SET garmin_json = ? WHERE id = ?`).run(JSON.stringify(blob), sessionId);
  // The narrative is prose ABOUT a session, not training the day-read grades: dayLoad
  // reads logged_sets and garmin_activities, never sessions.garmin_json. The set-logging
  // half of the same enrichment job already invalidates when it changes the day, and a
  // re-sync re-writes an identical blob — which used to nuke the Brief every time.
  invalidateDayReadIfDecisionChanged();
  return getSessionDetail(sessionId);
}

// `raw_json` averages ~57 KB/row (max 225 KB observed) and nothing on the read
// side ever looks at it — only the ingest/upsert path writes it. Every ordinary
// caller (the Today wearable strip, the coach's recovery window) gets the normal
// columns only; pass {raw:true} for the rare consumer that actually wants the
// wire payload back (a full-data export, a debug dump).
/** Parse `daily_telemetry_json` into `daily_telemetry` and drop the raw string. */
function hydrateGarminDaily(row: any) {
  if (!row || !Object.hasOwn(row, "daily_telemetry_json")) return row;
  let daily_telemetry: any = null;
  try {
    daily_telemetry = row.daily_telemetry_json ? JSON.parse(row.daily_telemetry_json) : null;
  } catch {
    daily_telemetry = null;
  }
  const { daily_telemetry_json: _json, ...rest } = row;
  return daily_telemetry == null ? rest : { ...rest, daily_telemetry };
}

export function listGarminDailyMetrics(limit = 30, opts: { raw?: boolean } = {}) {
  if (opts.raw) {
    return (db.prepare(`SELECT * FROM garmin_daily_metrics ORDER BY date DESC LIMIT ?`).all(limit) as any[]).map((r) =>
      hydrateGarminDaily(hydrateJson(r))
    );
  }
  const cols = ["id", "source_id", "date", "created_at", "updated_at", ...GARMIN_DAILY_COLS].join(", ");
  return (db.prepare(`SELECT ${cols} FROM garmin_daily_metrics ORDER BY date DESC LIMIT ?`).all(limit) as any[]).map(
    (r) => hydrateGarminDaily(r)
  );
}

/**
 * How far a set of bedtimes spreads, in minutes, on a 24-hour clock.
 * 23:45 and 00:15 are 30 minutes apart. Needs three nights; fewer returns null.
 */
export function bedtimeDriftMinutes(clocks: readonly unknown[]): number | null {
  const mins: number[] = [];
  for (const clock of clocks) {
    if (typeof clock !== "string") continue;
    const match = /^(\d{2}):(\d{2})$/.exec(clock);
    if (!match) continue;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour > 23 || minute > 59) continue;
    mins.push(hour * 60 + minute);
  }
  if (mins.length < 3) return null;
  const sorted = [...new Set(mins)].sort((a, b) => a - b);
  if (sorted.length === 1) return 0;
  let largestGap = 0;
  for (let i = 0; i < sorted.length; i++) {
    const next = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + 1440;
    largestGap = Math.max(largestGap, next - sorted[i]);
  }
  return 1440 - largestGap;
}

function parsedDailyTelemetry(row: Record<string, any>): any | null {
  const raw = row.daily_telemetry_json;
  if (raw == null || raw === "") return null;
  if (typeof raw === "object") return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function formatMs(value: number): string {
  return Number.isInteger(value) ? String(value) : String(round1(value));
}

/** Fold compact daily telemetry onto the coach summary. Absent nights add nothing. */
function surfaceDailyTelemetry(daily: Record<string, any>, metricRows: Record<string, any>[], today: string) {
  const nights = metricRows
    .map((row) => ({ date: String(row.date), telemetry: parsedDailyTelemetry(row) }))
    .filter((night) => night.telemetry);
  if (!nights.length) return;
  const weekSince = addDaysISO(today, -6) ?? today;
  const week = nights.filter((night) => night.date >= weekSince && night.date <= today);
  const latestSleep = nights.find((night) => night.telemetry.sleep)?.telemetry.sleep ?? null;
  const block: Record<string, any> = {};
  if (typeof latestSleep?.start_local === "string") block.latest_bedtime = latestSleep.start_local;
  if (typeof latestSleep?.end_local === "string") block.latest_wake = latestSleep.end_local;
  const drift = bedtimeDriftMinutes(week.map((night) => night.telemetry.sleep?.start_local));
  if (drift != null) block.bedtime_drift_min = drift;
  const efficiencies = week
    .map((night) => night.telemetry.sleep?.efficiency_pct)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (latestSleep?.efficiency_pct != null || efficiencies.length) {
    const efficiency: Record<string, number> = {};
    if (typeof latestSleep?.efficiency_pct === "number") efficiency.latest = latestSleep.efficiency_pct;
    if (efficiencies.length) {
      efficiency.avg_7d = round1(efficiencies.reduce((sum, value) => sum + value, 0) / efficiencies.length);
    }
    block.efficiency_pct = efficiency;
  }
  if (latestSleep?.awake_count != null) block.awake_count = latestSleep.awake_count;
  if (latestSleep?.avg_hr != null) block.sleep_avg_hr = latestSleep.avg_hr;
  if (latestSleep?.hr_above_rhr_bpm != null) block.sleep_hr_above_rhr_bpm = latestSleep.hr_above_rhr_bpm;
  if (latestSleep?.rem_pct != null) block.rem_pct = latestSleep.rem_pct;
  if (latestSleep?.deep_pct != null) block.deep_pct = latestSleep.deep_pct;
  if (typeof latestSleep?.feedback === "string") block.feedback = latestSleep.feedback;
  if (latestSleep?.need_actual_min != null) block.sleep_need_min = latestSleep.need_actual_min;
  if (latestSleep?.need_delta_min != null) block.sleep_need_delta_min = latestSleep.need_delta_min;
  if (latestSleep?.next_need_min != null) block.tonight_sleep_need_min = latestSleep.next_need_min;
  const breathing = latestSleep?.breathing_disruption;
  if (typeof breathing === "string" && breathing.toUpperCase() !== "NONE") block.breathing_disruption = breathing;
  const recharge = nights.find((night) => night.telemetry.body_battery?.overnight_recharge != null)?.telemetry
    .body_battery.overnight_recharge;
  if (recharge != null) block.overnight_bb_recharge = recharge;
  if (Object.keys(block).length) daily.sleep_analysis = block;

  const hrv = nights.find((night) => night.telemetry.hrv)?.telemetry.hrv;
  if (hrv) {
    if (hrv.baseline_balanced_low != null && hrv.baseline_balanced_high != null) {
      daily.hrv_baseline_band = `${formatMs(Number(hrv.baseline_balanced_low))}-${formatMs(Number(hrv.baseline_balanced_high))} ms`;
    }
    if (hrv.weekly_avg_ms != null) daily.hrv_weekly_avg_ms = hrv.weekly_avg_ms;
    if (hrv.five_min_high_ms != null) daily.hrv_5min_high_ms = hrv.five_min_high_ms;
  }
  const stress = nights.find((night) => night.telemetry.stress)?.telemetry.stress;
  if (stress) {
    if (stress.rest_pct != null) daily.stress_rest_pct = stress.rest_pct;
    if (stress.med_high_pct != null) daily.stress_med_high_pct = stress.med_high_pct;
  }
  const bio = nights.find((night) => night.telemetry.biometrics)?.telemetry.biometrics;
  if (bio) {
    if (bio.lthr_bpm != null) daily.lthr_bpm = bio.lthr_bpm;
    if (bio.max_hr_bpm != null) daily.max_hr_bpm = bio.max_hr_bpm;
  }
}

export function getGarminCoachSummary(days = 14, asOfDate = localDateISO()) {
  return requestMemo(
    `garmin_coach_summary:${days}:${asOfDate}`,
    () => getGarminCoachSummaryRead(days, asOfDate),
    copyDeep
  );
}

function getGarminCoachSummaryRead(days: number, asOfDate: string) {
  const windowDays = Math.max(1, Math.min(366, Math.trunc(Number(days) || 14)));
  const today = String(asOfDate || localDateISO()).slice(0, 10);
  const since = addDaysISO(today, -Math.max(0, windowDays - 1)) ?? today;
  // Which source, and whether it is connected — not the sync's receipt. `last_sync_at`,
  // `sync_cursor` and `updated_at` move on every pass, including one that brought
  // nothing, and this summary rides the coach context, whose memo is deliberately NOT
  // keyed on them (repo/training-cache.ts). The last sync time lives in Settings.
  const sourceRow = (listGarminSources()[0] ?? null) as Record<string, unknown> | null;
  const source = sourceRow
    ? (({ last_sync_at: _at, sync_cursor: _cursor, updated_at: _updated, ...rest }) => rest)(sourceRow)
    : null;
  const activities = db
    .prepare(
      `SELECT type,
            COUNT(*) AS sessions,
            ROUND(COALESCE(SUM(duration_min), 0), 1) AS minutes,
            ROUND(COALESCE(SUM(distance_km), 0), 2) AS distance_km,
            ROUND(AVG(avg_hr), 1) AS avg_hr,
            ROUND(COALESCE(SUM(training_load), 0), 1) AS training_load,
            MAX(date) AS last_date
     FROM garmin_activities
     WHERE date >= ? AND date <= ?
     GROUP BY type
     ORDER BY minutes DESC`
    )
    .all(since, today) as any[];
  const hard = (
    db
      .prepare(
        `SELECT date, type, name, duration_min, distance_km, avg_hr, max_hr, training_load,
            training_effect, aerobic_te, anaerobic_te, te_label, avg_power, vo2max, hr_zones_json
     FROM garmin_activities
     WHERE date >= ? AND date <= ? AND (training_load >= 80 OR training_effect >= 3.5 OR duration_min >= 90)
     ORDER BY date DESC, id DESC LIMIT 8`
      )
      .all(since, today) as any[]
  ).map((r) => {
    let hr_zones: any = null;
    try {
      hr_zones = r.hr_zones_json ? JSON.parse(r.hr_zones_json) : null;
    } catch {
      hr_zones = null;
    }
    const { hr_zones_json, ...rest } = r;
    return { ...rest, hr_zones };
  });
  // Resolve one Garmin row per date, newest update/id winning. Aggregates use the
  // whole window; point-in-time fields always take the latest DATED non-null value.
  // This avoids MAX(text/value) bugs such as an older RECOVERY_2 beating a newer
  // PRODUCTIVE_9, while keeping e.g. readiness current=26 beside average=55.9.
  const metricRowsRaw = db
    .prepare(
      `SELECT ${GARMIN_DAILY_ROW_COLS} FROM garmin_daily_metrics WHERE date >= ? AND date <= ? ORDER BY date DESC, updated_at DESC, id DESC`
    )
    .all(since, today) as Record<string, any>[];
  const byDate = new Map<string, Record<string, any>>();
  for (const row of metricRowsRaw) if (!byDate.has(String(row.date))) byDate.set(String(row.date), row);
  const metricRows = [...byDate.values()];
  const avg = (col: string): number | null => {
    const values = metricRows
      .filter((row) => row[col] != null)
      .map((row) => Number(row[col]))
      .filter((value) => Number.isFinite(value));
    return values.length ? round1(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
  };
  const freshness = (date: string | null): "fresh" | "recent" | "stale" | "missing" => {
    if (!date) return "missing";
    const age = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 864e5);
    return age <= 1 ? "fresh" : age <= 3 ? "recent" : "stale";
  };
  const latest = (col: string): { value: any; date: string | null } => {
    const row = metricRows.find((candidate) => candidate[col] != null);
    return { value: row?.[col] ?? null, date: row?.date ?? null };
  };
  const quality: Record<string, any> = {};
  const qualityFor = (col: string) => {
    const point = latest(col);
    const sampleCount = metricRows.filter((row) => row[col] != null).length;
    return (quality[col] = {
      latest_value: point.value,
      latest_date: point.date,
      source: point.date ? "garmin" : null,
      sample_count: sampleCount,
      expected_days: windowDays,
      window_days: windowDays,
      freshness: freshness(point.date),
    });
  };
  const avgMap: Record<string, string> = {
    sleep_min: "avg_sleep_min",
    sleep_score: "avg_sleep_score",
    deep_sleep_min: "avg_deep_sleep_min",
    rem_sleep_min: "avg_rem_sleep_min",
    resting_hr: "avg_resting_hr",
    hrv_ms: "avg_hrv_ms",
    stress_avg: "avg_stress",
    body_battery_avg: "avg_body_battery",
    body_battery_max: "avg_body_battery_max",
    respiration_avg: "avg_respiration",
    spo2_avg: "avg_spo2",
    active_calories: "avg_active_calories",
    intensity_min_vigorous: "avg_vigorous_min",
    training_readiness: "avg_training_readiness",
    acute_load: "avg_acute_load",
    skin_temp_dev_c: "avg_skin_temp_dev_c",
    steps: "avg_steps",
  };
  const daily: Record<string, any> = { last_date: metricRows[0]?.date ?? null };
  for (const [col, out] of Object.entries(avgMap)) daily[out] = avg(col);
  const currentCols = [
    "sleep_min",
    "sleep_score",
    "resting_hr",
    "hrv_ms",
    "hrv_status",
    "stress_avg",
    "body_battery_avg",
    "respiration_avg",
    "spo2_avg",
    "spo2_min",
    "skin_temp_dev_c",
    "active_calories",
    "steps",
    "training_readiness",
    "training_status",
    "acute_load",
    "fitness_age",
    "vo2max",
    "vo2max_cycling",
    "weight_kg",
    "body_fat_pct",
    "muscle_mass_kg",
    "body_water_pct",
    "bone_mass_kg",
    "bmi",
    "visceral_fat",
    "endurance_score",
    "hill_score",
    "race_predict_5k_sec",
    "race_predict_10k_sec",
    "race_predict_half_sec",
    "race_predict_marathon_sec",
    "training_load_balance",
  ];
  for (const col of currentCols) {
    const point = latest(col);
    daily[col] = point.value;
    qualityFor(col);
  }
  for (const col of Object.keys(avgMap)) if (!quality[col]) qualityFor(col);
  daily.quality = quality;
  const latestActivityVo2 = (() => {
    try {
      const r = db
        .prepare(
          `SELECT vo2max AS value, date FROM garmin_activities
         WHERE date >= ? AND date <= ? AND vo2max IS NOT NULL
         ORDER BY date DESC, id DESC LIMIT 1`
        )
        .get(since, today) as any;
      return r?.value != null && Number.isFinite(Number(r.value))
        ? { value: Number(r.value), date: String(r.date) }
        : null;
    } catch {
      return null;
    }
  })();
  surfaceDailyTelemetry(daily, metricRows, today);
  if (daily.vo2max == null && latestActivityVo2 != null) {
    daily.vo2max = latestActivityVo2.value;
    quality.vo2max = {
      latest_value: latestActivityVo2.value,
      latest_date: latestActivityVo2.date,
      source: "garmin_activity",
      sample_count: 1,
      expected_days: windowDays,
      window_days: windowDays,
      freshness: freshness(latestActivityVo2.date),
    };
  }
  return { days: windowDays, since, source, activities, hard_sessions: hard, recovery: daily, quality };
}
