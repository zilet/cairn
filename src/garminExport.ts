// Cairn → Garmin strength write-back.
//
// Garmin stays the INPUT for runs, sleep and recovery — that direction is unchanged.
// What was missing is the other half: an athlete who lifts with Cairn on their phone
// and never starts a watch activity had a blank strength history on Garmin, and one
// who *did* start the watch got a recording with no exercises in it. So a finished
// Cairn strength session is pushed back as the day's exercise sets, in one of three
// shapes:
//
//   1. CAIRN-ONLY (no watch activity that day) — create a manual strength activity,
//      then write the sets onto it.
//   2. PARALLEL (Cairn sets AND a same-day watch strength activity) — write onto the
//      EXISTING activity, in place. Never a second upload: the watch's heart rate,
//      duration and calories are the physiology we want to keep, and a duplicate
//      activity would double-count the day everywhere Garmin aggregates.
//   3. GARMIN-ONLY (`cairn_sets_authoritative === false`) — Garmin's own detected
//      sets are the truth for that day and are never overwritten.
//
// And one repair: if we already created a manual activity and the watch's own
// recording of the same workout syncs afterwards, the sets move onto the watch
// activity and the manual shell is deleted — the day ends up with one activity.
// Physiology ranks which watch recording is the richer home; it does not gate the
// move.
//
// The endpoints are UNOFFICIAL (the same undocumented connectapi surface the read
// path already uses), so every failure is a quiet no-op: the athlete's Cairn log is
// the record of truth, and a Garmin write that didn't land costs nothing but a retry
// on the next sync.
import { createHash } from "node:crypto";
import { garminErrorStatus, makeGarminClient, rawDelete, rawGet, rawGetStrict, rawPost, rawPut } from "./garmin.js";
import { garminSourceLabel, reconcileGarminStrength, upsertGarminActivity, upsertGarminSource } from "./repo/activities.js";
import { ensureGarminMapping } from "./repo/exercises.js";
import { cairnShellActivityName, isCairnAuthoredName } from "./repo/garmin-authorship.js";
import { garminWeightGrams } from "./repo/garmin-exercise-map.js";
import { isConnectorWideGarminFailure } from "./repo/garmin-export-retry.js";
import { garminExportErrorClass } from "./repo/garmin-export-telemetry.js";
import { advanceSessionGarminExportRetry, clearSessionGarminExport, deleteGarminActivityByExternalId, garminExportSetRows, getSessionGarminExport, getSessionGarminExportRetry, listSessionGarminStrengthActivities, recordSessionGarminExport, recordSessionGarminExportCalories, sessionGarminExportContext } from "./repo/garmin-strength-export.js";
import { getGarminCredentials, getSettings } from "./repo/settings.js";
import { localDateISO } from "./repo/shared.js";
import { estimateStrengthSessionKcal, type StrengthEnergyEstimate } from "./repo/strength-energy.js";
import type {
  GarminExportSetRow,
  GarminLinkedStrengthActivity,
  GarminSessionExportRecord,
} from "./repo/garmin-strength-export.js";
import { log } from "./log.js";

// ---- the write surface -----------------------------------------------------
export interface GarminStrengthWriteApi {
  getExerciseSets(activityId: string | number): Promise<any>;
  /** The same read, but a failure throws: it proves whether a write that errored landed. */
  readBackExerciseSets(activityId: string | number): Promise<any>;
  /** The activity itself; throws 404/410 when Garmin no longer has it. */
  getActivity(activityId: string | number): Promise<any>;
  putExerciseSets(activityId: string | number, payload: any): Promise<void>;
  createManualActivity(input: { name: string; startTimeGmt: string; durationSec: number }): Promise<{
    activityId: number;
  }>;
  deleteActivity(activityId: string | number): Promise<void>;
  /**
   * Set a MANUAL shell's calories and stop Garmin auto-calculating them. Only ever
   * called on an activity Cairn authored — never on a watch recording.
   */
  setActivityCalories(activityId: string | number, kcal: number): Promise<void>;
  /**
   * Set a MANUAL shell's duration on re-export. Create already sent it, and a watch
   * recording's duration is the watch's own — callers must not use this there.
   * Optional so a fake that only records sets can omit it.
   */
  setActivityDuration?(activityId: string | number, durationSec: number): Promise<void>;
}

// The Garmin client carries no request timeout of its own, and this queue is SERIAL —
// one stalled write would park every later enrichment job behind it. A write that has
// not answered in a minute has failed as far as Cairn is concerned; the next sync
// retries from the same fingerprint.
const GARMIN_WRITE_TIMEOUT_MS = 60_000;
const GARMIN_EXPORT_JOB_MS = 90_000;

function withDeadline<T>(label: string, work: Promise<T>, ms = GARMIN_WRITE_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Garmin ${label} timed out`)), ms);
    timer.unref?.();
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

/** A refused credential, not a transient write failure — the memoized login is dead. */
function isGarminAuthFailure(error: unknown): boolean {
  const status = garminErrorStatus(error);
  return status === 401 || status === 403;
}

/**
 * The live write surface. `makeClient` is injectable so the memo behaviour can be
 * tested without an account; production always uses the real login.
 */
export function createLiveGarminStrengthApi(makeClient: () => Promise<any> = makeGarminClient): GarminStrengthWriteApi {
  // One login per export, resolved on first use: the client is expensive (it may
  // refresh tokens) and a skip must never pay for it. The LOGIN sits inside each
  // call's deadline too — a stalled token refresh parks the serial queue exactly the
  // same way a stalled write does.
  let pending: Promise<any> | null = null;
  const client = () => {
    if (!pending) {
      pending = makeClient().catch((error) => {
        pending = null;
        throw error;
      });
    }
    return pending;
  };
  // A memoized client outlives the process, so an expired session would 401 on every
  // export until a restart. Drop the login — and the module-level handle built from
  // it — the moment Garmin refuses the credential, so the next export signs in again.
  const guard = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (isGarminAuthFailure(error)) {
        pending = null;
        liveWriteApi = null;
      }
      throw error;
    }
  };
  const api: GarminStrengthWriteApi = {
    async getExerciseSets(activityId) {
      return guard(() =>
        withDeadline("read", (async () =>
          rawGet(await client(), `/activity-service/activity/${activityId}/exerciseSets`))())
      );
    },
    async readBackExerciseSets(activityId) {
      return guard(() =>
        withDeadline("read-back", (async () =>
          rawGetStrict(await client(), `/activity-service/activity/${activityId}/exerciseSets`))())
      );
    },
    async getActivity(activityId) {
      return guard(() =>
        withDeadline("probe", (async () =>
          rawGetStrict(await client(), `/activity-service/activity/${activityId}`))())
      );
    },
    async putExerciseSets(activityId, payload) {
      // The PUT body mirrors the GET envelope exactly: {activityId, exerciseSets}.
      // Omitting the top-level activityId 400s ("Activity ID should not be Null in
      // the Exercises Object") — verified against a live activity's GET shape.
      // A slot with no `exercises` list 500s with a bare NullPointerException, a REST
      // slot included, so every slot carries one even when it names nothing.
      const exerciseSets = existingSlots(payload).map((slot) =>
        Array.isArray(slot.exercises) ? slot : { ...slot, exercises: [] }
      );
      const body = { activityId: Number(activityId), ...payload, exerciseSets };
      await guard(() =>
        withDeadline("write", (async () =>
          rawPut(await client(), `/activity-service/activity/${activityId}/exerciseSets`, body))())
      );
    },
    async createManualActivity(input) {
      // POST /activity-service/activity — the /manual suffix 405s. The body is the
      // DTO shape the Connect web app sends; startTimeLocal is LOCAL wall-clock
      // time, and the process TZ is the athlete's (container TZ env), so a plain
      // local format of the UTC instant is correct.
      const startMs = Date.parse(`${input.startTimeGmt.replace(" ", "T")}Z`);
      const created = await guard(() =>
        withDeadline("create", (async () =>
          rawPost(await client(), "/activity-service/activity", {
            activityName: input.name,
            activityTypeDTO: { typeKey: "strength_training" },
            eventTypeDTO: { typeKey: "uncategorized" },
            timeZoneUnitDTO: { unitKey: localTimeZoneKey() },
            summaryDTO: {
              startTimeLocal: localWallClockIso(Number.isFinite(startMs) ? startMs : Date.now()),
              duration: input.durationSec,
              distance: 0,
            },
          }))())
      );
      const activityId = Number(created?.activityId ?? created?.activityIds?.[0] ?? created?.id);
      if (!Number.isFinite(activityId) || activityId <= 0) throw new Error("Garmin returned no activity id");
      return { activityId };
    },
    async deleteActivity(activityId) {
      await guard(() =>
        withDeadline("delete", (async () => rawDelete(await client(), `/activity-service/activity/${activityId}`))())
      );
    },
    async setActivityCalories(activityId, kcal) {
      // Verified live (2026-09-25): a PUT of just these three fields answers empty and
      // leaves the name, duration, start time and exerciseSets untouched; a GET then
      // shows summaryDTO.calories = kcal and metadataDTO.autoCalcCalories = false.
      // Whether the create POST would honour calories is untested, so the shell is
      // created as before and priced here.
      const body = {
        activityId: Number(activityId),
        summaryDTO: { calories: Math.round(kcal) },
        metadataDTO: { autoCalcCalories: false },
      };
      await guard(() =>
        withDeadline("calories", (async () =>
          rawPut(await client(), `/activity-service/activity/${activityId}`, body))())
      );
    },
    async setActivityDuration(activityId, durationSec) {
      // Same activity PUT as calories. A body of only activityId + summaryDTO.duration
      // corrects the length stored at create; the sets export must not depend on it.
      const body = {
        activityId: Number(activityId),
        summaryDTO: { duration: Math.round(durationSec) },
      };
      await guard(() =>
        withDeadline("duration", (async () =>
          rawPut(await client(), `/activity-service/activity/${activityId}`, body))())
      );
    },
  };
  return api;
}

let apiFactory: (() => GarminStrengthWriteApi | Promise<GarminStrengthWriteApi>) | null = null;
let liveWriteApi: GarminStrengthWriteApi | null = null;

/**
 * Inject a fake write surface. The suite is offline and deterministic, so the tests
 * drive the whole decision tree (create / fill / replace / retarget / skip) against a
 * recording fake rather than a live account. Pass null to restore the live client.
 */
export function setGarminStrengthApiForTests(
  factory: (() => GarminStrengthWriteApi | Promise<GarminStrengthWriteApi>) | null
): void {
  apiFactory = factory;
  if (factory) liveWriteApi = null;
}

async function strengthApi(): Promise<GarminStrengthWriteApi> {
  if (apiFactory) return apiFactory();
  return (liveWriteApi ??= createLiveGarminStrengthApi());
}

// ---- the payload -----------------------------------------------------------
// A REST slot and an implausibly long ACTIVE slot are both left alone: the watch
// records rest between sets as its own entry, and a multi-minute "ACTIVE" block is
// the watch mis-segmenting rather than a set we should claim.
const ACTIVE_SLOT_MAX_SEC = 600;
const DEFAULT_SET_SEC = 45;
const FALLBACK_SESSION_MIN = 30;

export interface GarminExportPayloadSet {
  exercise: string;
  set_number: number;
  weight: number | null;
  reps: number | null;
  duration_sec: number | null;
  mode: string | null;
  garmin_category: string | null;
  garmin_exercise: string | null;
}

export interface GarminExportPayload {
  mode: "fill" | "replace";
  body: { exerciseSets: any[] };
  written: number;
}

function isRestSlot(slot: any): boolean {
  return String(slot?.setType ?? "").toUpperCase() === "REST";
}

function isFillableActiveSlot(slot: any): boolean {
  if (isRestSlot(slot)) return false;
  const duration = Number(slot?.duration);
  return !Number.isFinite(duration) || duration <= ACTIVE_SLOT_MAX_SEC;
}

function existingSlots(existing: any): any[] {
  const raw = Array.isArray(existing?.exerciseSets) ? existing.exerciseSets : Array.isArray(existing) ? existing : null;
  return raw ? raw.filter((slot: any) => slot && typeof slot === "object") : [];
}

// Garmin's exerciseSets timestamps have no zone suffix; the read path parses the
// same shape, so mirror it exactly rather than inventing an offset.
function garminSlotTime(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 19)}.0`;
}

/** "YYYY-MM-DD HH:MM:SS" in UTC — the internal instant carried to the adapter. */
export function garminGmtStamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

/**
 * The instant a synced activity started. The sync stores Garmin's `startTimeLocal`, a
 * wall-clock time with no zone, so reading it as UTC put every slot hours off.
 */
function localWallClockMs(startTime: string | null | undefined): number | null {
  const raw = String(startTime ?? "").trim();
  if (!raw) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/.exec(raw);
  if (!m) return parseSessionStartMs(raw);
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  return new Date(y, mo - 1, d, h, mi, s).getTime();
}

/** The IANA zone this process runs in — the athlete's own (container TZ env). */
function localTimeZoneKey(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** "YYYY-MM-DDTHH:MM:SS.00" LOCAL wall-clock — summaryDTO.startTimeLocal's shape. */
function localWallClockIso(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}:${pad(d.getSeconds())}.00`;
}

function exerciseEntry(set: GarminExportPayloadSet): any[] {
  return [{ category: set.garmin_category, name: set.garmin_exercise ?? null, probability: 100 }];
}

function slotFor(set: GarminExportPayloadSet): { repetitionCount: number | null; weight: number | null; duration: number } {
  const timed = set.mode === "timed";
  return {
    repetitionCount: timed ? null : set.reps == null ? null : Math.max(0, Math.round(set.reps)),
    // A loaded carry/hold sends its load beside its duration — the same slot fields
    // a reps set uses (grams; assist/bodyweight stay null).
    weight: garminWeightGrams(set.weight),
    duration: timed && set.duration_sec != null && set.duration_sec > 0 ? Math.round(set.duration_sec) : DEFAULT_SET_SEC,
  };
}

/**
 * Build the exerciseSets body for one session, FILLING the watch's own slots when
 * the ACTIVE count matches Cairn's logged sets and REPLACING them otherwise.
 *
 * FILL matters because the watch's segmentation is real evidence: it knows when each
 * set happened and how long it took, and Cairn only knows what was lifted. So when
 * the slot COUNT MATCHES we write the exercise, reps and load INTO those slots and
 * leave rest periods exactly as they were. A mismatch (the athlete logged three
 * accessories onto an eight-set watch session) is not fillable — dropping Cairn's
 * names onto the first N slots would relabel the squats. REPLACE is then honest.
 *
 * The count that has to match is the athlete's WHOLE log (`totalLoggedSets`), not the
 * mapped subset: three mapped sets out of five logged lining up with three watch slots
 * is a coincidence, and filling positionally would move labels onto the wrong slots.
 *
 * REPLACE is also the fallback for a manual activity (no slots at all): one ACTIVE
 * slot per Cairn set. Garmin Connect sums ACTIVE and REST into moving time, so a
 * payload of only 45-second ACTIVE slots reads as a 10-minute workout. When more
 * than one set is written and the session span is longer than those ACTIVE slots,
 * REST slots fill the gaps and the durations add up to the span. One set, or a span
 * already covered by the ACTIVE slots, stays ACTIVE-only — never a zero-length rest.
 * FILL is not this path: the watch already recorded its own REST slots.
 *
 * Pure — no HTTP, no DB — so the whole shape is unit-testable.
 */
export function buildGarminExerciseSetsPayload(input: {
  sets: GarminExportPayloadSet[];
  existing?: any;
  sessionStartIso?: string | null;
  durationMin?: number | null;
  /** Every set the athlete logged, mapped or not. Defaults to the mapped count. */
  totalLoggedSets?: number | null;
}): GarminExportPayload {
  const sets = (input.sets ?? []).filter((set) => set && set.garmin_category);
  const slots = existingSlots(input.existing);
  const fillable = slots.filter(isFillableActiveSlot);
  const logged = Number.isFinite(Number(input.totalLoggedSets)) ? Number(input.totalLoggedSets) : sets.length;

  if (sets.length && fillable.length === sets.length && sets.length === logged) {
    let cursor = 0;
    const body = slots.map((slot) => {
      if (!isFillableActiveSlot(slot) || cursor >= sets.length) return slot;
      const set = sets[cursor++];
      const shaped = slotFor(set);
      return {
        ...slot,
        setType: "ACTIVE",
        exercises: exerciseEntry(set),
        repetitionCount: shaped.repetitionCount,
        weight: shaped.weight,
        // A timed hold's duration is the logged evidence; the watch's slot length is
        // not. Reps work keeps the watch's own timing (that is the point of FILL).
        ...(set.mode === "timed" ? { duration: shaped.duration } : {}),
      };
    });
    return { mode: "fill", body: { exerciseSets: body }, written: sets.length };
  }

  const startMs = parseSessionStartMs(input.sessionStartIso);
  const spanSec = Math.max(60, Math.round((Number(input.durationMin) || FALLBACK_SESSION_MIN) * 60));
  const exerciseSets = replaceExerciseSets(sets, startMs, spanSec);
  return { mode: "replace", body: { exerciseSets }, written: sets.length };
}

/**
 * REPLACE slots. `written` counts logged sets, not REST. Timestamps run end to end:
 * each slot starts when the previous one ends, and when rest is inserted the
 * durations sum to `spanSec` (any rounding remainder sits on the last REST slot).
 */
function replaceExerciseSets(sets: GarminExportPayloadSet[], startMs: number, spanSec: number): any[] {
  const shaped = sets.map((set) => slotFor(set));
  const activeDurations = shaped.map((slot) => Math.max(10, Math.min(ACTIVE_SLOT_MAX_SEC, slot.duration)));
  if (sets.length <= 1) {
    return sets.map((set, index) => ({
      setType: "ACTIVE",
      startTime: garminSlotTime(startMs),
      duration: activeDurations[index],
      exercises: exerciseEntry(set),
      repetitionCount: shaped[index].repetitionCount,
      weight: shaped[index].weight,
      messageIndex: index,
    }));
  }

  const totalActiveSec = activeDurations.reduce((sum, sec) => sum + sec, 0);
  const gaps = sets.length - 1;
  const restDurations = Array<number>(gaps).fill(0);
  if (spanSec > totalActiveSec) {
    const restTotalSec = spanSec - totalActiveSec;
    const base = Math.floor(restTotalSec / gaps);
    const remainder = restTotalSec - base * gaps;
    for (let i = 0; i < gaps; i++) restDurations[i] = i === gaps - 1 ? base + remainder : base;
  }

  const slots: any[] = [];
  let cursorMs = startMs;
  let messageIndex = 0;
  sets.forEach((set, index) => {
    const duration = activeDurations[index];
    slots.push({
      setType: "ACTIVE",
      startTime: garminSlotTime(cursorMs),
      duration,
      exercises: exerciseEntry(set),
      repetitionCount: shaped[index].repetitionCount,
      weight: shaped[index].weight,
      messageIndex: messageIndex++,
    });
    cursorMs += duration * 1000;
    const restSec = restDurations[index] ?? 0;
    if (restSec > 0) {
      slots.push({
        setType: "REST",
        startTime: garminSlotTime(cursorMs),
        duration: restSec,
        messageIndex: messageIndex++,
      });
      cursorMs += restSec * 1000;
    }
  });
  return slots;
}

// A stored timestamp is either a SQLite "YYYY-MM-DD HH:MM:SS" (UTC, from
// logged_sets.created_at) or a plain date. Neither parses portably without help.
function parseSessionStartMs(iso: string | null | undefined): number {
  const raw = String(iso ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return Date.parse(`${raw}T12:00:00Z`);
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/.test(raw)) {
    const normalized = raw.replace(" ", "T");
    const stamped = /(Z|[+-]\d{2}:?\d{2})$/.test(normalized) ? normalized : `${normalized}Z`;
    const parsed = Date.parse(stamped);
    if (Number.isFinite(parsed)) return parsed;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

/** Prefer the set's created_at only when it actually fell on the session's local date. */
export function sessionBoundStartMs(sessionDate: string | null | undefined, createdAt: string | null | undefined): number {
  const date = String(sessionDate ?? "").slice(0, 10);
  const created = createdAt ? parseSessionStartMs(createdAt) : Number.NaN;
  // sessions.date is a local calendar day; created_at is UTC. Comparing UTC
  // dates would reject an evening set west of UTC (20:30 ET is already the next
  // UTC morning) and stamp the Garmin activity at noon instead of when it happened.
  if (date && Number.isFinite(created) && localDateISO(new Date(created)) === date) return created;
  if (date) return Date.parse(`${date}T12:00:00Z`);
  return Number.isFinite(created) ? created : Date.now();
}

// ---- fingerprint -----------------------------------------------------------
/** The session facts a write carries ALONGSIDE the sets, and that can change alone. */
export interface GarminExportSessionShape {
  /** The activity's name on Garmin — the session's own title, marked. */
  title?: string | null;
  /** The activity's duration on Garmin. */
  duration_min?: number | null;
}

/**
 * A stable hash of exactly what would be written: the ordered (exercise, set, load,
 * reps, duration, FIT mapping) tuples, plus the two SESSION facts the same write
 * carries. Cheap idempotency — a re-sync, a re-finish or a scheduler pass over an
 * unchanged session skips before touching the network, while editing a single rep
 * re-exports.
 *
 * The session facts belong in the hash because they are in the WRITE: a shell's NAME
 * is the session's title and its DURATION is the session's duration. Hashing only the
 * sets meant renaming a session, or correcting a duration that had been read back
 * wrong, changed what Garmin should hold while the exporter went on reporting
 * "unchanged" — so the stale value sat on the athlete's Garmin calendar with no way to
 * correct it short of editing a rep. They are APPENDED and omitted entirely when both
 * are absent, so a caller that passes no shape hashes exactly as it did before.
 */
export function garminExportFingerprint(
  sets: GarminExportPayloadSet[] | GarminExportSetRow[],
  session?: GarminExportSessionShape | null
): string {
  const payload = (sets as any[])
    .map((set) =>
      [
        set.exercise_id ?? set.exercise ?? "",
        set.set_number ?? "",
        set.weight ?? "",
        set.reps ?? "",
        set.duration_sec ?? "",
        set.garmin_category ?? "",
        set.garmin_exercise ?? "",
      ].join(":")
    )
    .join("|");
  const title = String(session?.title ?? "").trim();
  const duration = session?.duration_min == null ? "" : String(Number(session.duration_min));
  const shape = title || duration ? `#${title}:${duration}` : "";
  return createHash("sha1").update(`${payload}${shape}`).digest("hex").slice(0, 16);
}

// ---- orchestration ---------------------------------------------------------
export interface GarminExportResult {
  ok: boolean;
  skipped?: string;
  activity_id?: string;
  mode?: "fill" | "replace" | "create" | "retarget";
  error?: string;
  /** Which Garmin call failed, and the class of failure the retry is paced by. */
  step?: string;
  error_class?: string;
  /** How much of the log reached Garmin on a write that landed (see the RECEIPT). */
  exported_sets?: number;
  skipped_sets?: number;
  skipped_exercises?: string[];
  /** Calories set on the manual shell by THIS pass (never on a watch recording). */
  calories_kcal?: number;
  /** A calorie write that failed; the sets export stands and the next pass retries. */
  calories_error?: string;
}

function hasPhysiology(activity: { avg_hr: number | null; calories: number | null }): boolean {
  return activity.avg_hr != null || activity.calories != null;
}

/**
 * The sets that can be written, and — the part that used to be silent — the ones that
 * cannot. A lift the FIT catalog has no enum for is dropped from the payload on
 * purpose: an invented member 400s the whole write, and a partial history beats none.
 * But dropping it WITHOUT SAYING SO is how a 14-set session quietly became 8 on
 * Garmin with nothing to read anywhere. `skipped_exercises` is the receipt.
 */
interface GarminExportPayloadSelection {
  sets: GarminExportPayloadSet[];
  skipped_sets: number;
  skipped_exercises: string[];
}

function payloadSetsFor(rows: GarminExportSetRow[]): GarminExportPayloadSelection {
  const out: GarminExportPayloadSet[] = [];
  const skippedExercises: string[] = [];
  let skippedSets = 0;
  const mappedByExercise = new Map<number, { category: string | null; exercise: string | null; status: string }>();
  for (const row of rows) {
    let category = row.garmin_category;
    let exercise = row.garmin_exercise;
    if (!category) {
      // Persist the floor so a later export does not re-score this row. A remembered
      // miss (status unmapped) is a no-op inside ensureGarminMapping; NULL status is
      // the one-shot for pre-v100 rows. Memoized per exercise so a four-set accessory
      // does not scan the catalog four times.
      let mapped = mappedByExercise.get(row.exercise_id);
      if (!mapped) {
        mapped = ensureGarminMapping(row.exercise_id);
        mappedByExercise.set(row.exercise_id, mapped);
      }
      if (mapped.status !== "mapped" || !mapped.category) {
        skippedSets++;
        const name = String(row.exercise ?? "").trim();
        if (name && !skippedExercises.includes(name)) skippedExercises.push(name);
        continue;
      }
      category = mapped.category;
      exercise = mapped.exercise;
    }
    out.push({
      exercise: row.exercise,
      set_number: row.set_number,
      weight: row.weight,
      reps: row.reps,
      duration_sec: row.duration_sec,
      mode: row.mode,
      garmin_category: category,
      garmin_exercise: exercise,
    });
  }
  return { sets: out, skipped_sets: skippedSets, skipped_exercises: skippedExercises };
}

// A 400 from the exerciseSets PUT means Garmin refused one of the enum members —
// almost always a sub-exercise that isn't valid under its category on this account's
// firmware. The CATEGORY is always legal, so retry once with the sub-names dropped:
// a slightly less specific label beats no strength history at all.
function withoutSubExercises(body: { exerciseSets: any[] }): { exerciseSets: any[] } {
  return {
    exerciseSets: body.exerciseSets.map((slot: any) =>
      Array.isArray(slot?.exercises)
        ? { ...slot, exercises: slot.exercises.map((entry: any) => ({ ...entry, name: null })) }
        : slot
    ),
  };
}

// ---- naming and recovering a failed write ----------------------------------
/** A Garmin call that failed, named: "put_sets (PUT /activity-service/…): <their words>". */
class GarminExportStepError extends Error {
  readonly status: number | null;
  readonly errorClass: string;
  constructor(
    readonly step: string,
    call: string,
    cause: any
  ) {
    const message = cause?.message ?? String(cause);
    super(`${step} (${call}): ${message}`);
    this.status = garminErrorStatus(cause);
    this.errorClass = garminFailureClass(this.status, message);
  }
}

function garminFailureClass(status: number | null, message: string): string {
  return garminExportErrorClass(status == null ? message : `status ${status}`);
}

/** Runs one Garmin call under its name, so a failure says which call it was. */
type GarminExportStep = <T>(name: string, call: string, work: () => Promise<T>, ms?: number) => Promise<T>;

/** The extra calls a failed write makes to find out what happened get a short deadline each. */
const GARMIN_RECOVERY_MS = 15_000;

function isMissingStatus(status: number | null): boolean {
  return status === 404 || status === 410;
}

/** Garmin refused the create itself, so no activity can have been made. */
function createWasRefused(error: GarminExportStepError): boolean {
  if (error.status != null) return error.status >= 400 && error.status < 500 && error.status !== 408;
  return error.errorClass === "auth" || error.errorClass === "rate_limited";
}

async function putWithCategoryFallback(
  step: GarminExportStep,
  api: GarminStrengthWriteApi,
  activityId: string,
  body: { exerciseSets: any[] }
): Promise<void> {
  const call = `PUT /activity-service/activity/${activityId}/exerciseSets`;
  try {
    await step("put_sets", call, () => api.putExerciseSets(activityId, body));
  } catch (error: any) {
    if (garminErrorStatus(error) !== 400) throw error;
    await step("put_sets", call, () => api.putExerciseSets(activityId, withoutSubExercises(body)));
  }
}

/**
 * Do the sets Garmin holds say what we sent? The working slots in order: movement, reps
 * and load, and the time of a hold. Loads come back rounded and an empty field as null or
 * 0. Matching the movements alone would call last week's version of an edited session
 * landed.
 */
export function garminSlotsMatch(sent: { exerciseSets: any[] }, held: any): boolean {
  const working = (slots: any[]) => slots.filter((slot) => slot && !isRestSlot(slot));
  const ours = working(sent.exerciseSets);
  const theirs = working(existingSlots(held));
  const near = (a: unknown, b: unknown, within: number) => Math.abs(Number(a ?? 0) - Number(b ?? 0)) <= within;
  return (
    ours.length > 0 &&
    ours.length === theirs.length &&
    ours.every((slot, i) => {
      const other = theirs[i];
      return (
        slot.exercises?.[0]?.category === other.exercises?.[0]?.category &&
        near(slot.repetitionCount, other.repetitionCount, 0) &&
        near(slot.weight, other.weight, 100) &&
        (slot.repetitionCount != null || near(slot.duration, other.duration, 1))
      );
    })
  );
}

/**
 * Write the sets, and when Garmin errors find out what that meant before giving up: the
 * write may have landed anyway, a sub-name may be what it choked on, or the activity may
 * be gone. Null means the sets are there. `gone` is true only when Garmin answered that
 * the activity does not exist; anything less certain is an ordinary failure.
 */
async function putSetsWithRecovery(
  step: GarminExportStep,
  api: GarminStrengthWriteApi,
  activityId: string,
  body: { exerciseSets: any[] }
): Promise<null | { error: any; gone: boolean }> {
  let error: any;
  try {
    await putWithCategoryFallback(step, api, activityId, body);
    return null;
  } catch (e: any) {
    error = e;
  }
  const status = garminErrorStatus(error);
  let missing = isMissingStatus(status);
  if (!missing && !(status != null && status >= 500)) return { error, gone: false };

  const path = `/activity-service/activity/${activityId}`;
  let holdsSets = false; // Garmin still shows sets on it, so whatever a probe says it is not gone
  if (!missing) {
    try {
      const held = await step("read_back", `GET ${path}/exerciseSets`, () => api.readBackExerciseSets(activityId), GARMIN_RECOVERY_MS);
      if (garminSlotsMatch(body, held)) return null;
      holdsSets = existingSlots(held).length > 0;
    } catch (e: any) {
      if (isConnectorWideGarminFailure(e.errorClass)) return { error, gone: false };
      missing = isMissingStatus(garminErrorStatus(e));
    }
  }
  if (!missing) {
    try {
      const call = `PUT ${path}/exerciseSets`;
      await step("put_sets", call, () => api.putExerciseSets(activityId, withoutSubExercises(body)), GARMIN_RECOVERY_MS);
      return null;
    } catch (e: any) {
      if (isConnectorWideGarminFailure(e.errorClass)) return { error, gone: false };
    }
  }
  try {
    await step("probe", `GET ${path}`, () => api.getActivity(activityId), GARMIN_RECOVERY_MS);
    return { error, gone: false };
  } catch (e: any) {
    return { error, gone: !holdsSets && isMissingStatus(garminErrorStatus(e)) };
  }
}

/** What a refused payload looked like, for the log: shape and FIT names, never the log itself. */
function payloadShape(body: { exerciseSets: any[] }): string {
  const active = body.exerciseSets.filter((slot) => !isRestSlot(slot));
  const refs = new Set(active.map((slot) => `${slot?.exercises?.[0]?.category}/${slot?.exercises?.[0]?.name ?? "-"}`));
  return `${active.length} active + ${body.exerciseSets.length - active.length} rest, first slot ${
    body.exerciseSets[0]?.startTime ?? "none"
  }, refs ${[...refs].join(" ")}`;
}

/**
 * Every activity on this session Cairn authored itself — the shells it is allowed to
 * delete. Provenance is READ from the ledger, never inferred from physiology: a watch
 * recording with no heart rate is indistinguishable from a shell by rank alone, and
 * guessing wrong would delete the athlete's own recording. A record written before the
 * ledger existed carries provenance only in `source`, so fall back to that.
 */
// A shell Cairn authors says so in its own name. The ledger can lose an id (a create
// whose response never came back still lands on Garmin), and physiology cannot stand
// in for provenance — a watch strength recording with no heart rate looks exactly like
// an empty shell, and deleting one of those is the single unrecoverable mistake here.
// The marker is the athlete-visible answer: it travels with the activity, survives our
// bookkeeping being wrong, and nothing but Cairn writes it. It lives in
// repo/garmin-authorship.ts because the INBOUND sync needs the same answer: a shell of
// ours reports its duration and its calories differently from a watch recording, and
// reading them the watch's way is what turned a 34-minute session into six.
export { cairnShellActivityName, isCairnAuthoredName };

interface GarminExportReceipt {
  exported_sets: number;
  skipped_sets: number;
  skipped_exercises: string[];
}

/** Does the stored record already say exactly this about what reached Garmin? */
function sameReceipt(prior: GarminSessionExportRecord, receipt: GarminExportReceipt): boolean {
  return (
    prior.exported_sets === receipt.exported_sets &&
    prior.skipped_sets === receipt.skipped_sets &&
    (prior.skipped_exercises ?? []).join("|") === receipt.skipped_exercises.join("|")
  );
}

/** A delete-only pass writes nothing, so the record keeps the shape it already had. */
function priorWriteMode(prior: GarminSessionExportRecord | null): "fill" | "replace" | "create" | "retarget" {
  const kept = prior?.mode;
  return kept === "fill" || kept === "create" || kept === "retarget" ? kept : "replace";
}

/**
 * Did THIS session's write-back author this Garmin activity? The two answers the
 * export ledger can give — the activity we last wrote to, and every shell we created
 * — asked as one question, so an inbound job can tell Cairn's own echo from a
 * workout the watch actually recorded. Provenance only: it says nothing about
 * whether the export is current.
 */
export function sessionOwnsGarminActivity(sessionId: number, externalId: string | null | undefined): boolean {
  const id = String(externalId ?? "").trim();
  if (!id) return false;
  const prior = getSessionGarminExport(sessionId);
  if (!prior) return false;
  if (prior.source === "manual" && prior.activity_id === id) return true;
  return cairnAuthoredIds(prior).includes(id);
}

function cairnAuthoredIds(prior: GarminSessionExportRecord | null): string[] {
  if (!prior) return [];
  const created = prior.created_ids ?? [];
  const legacy = !created.length && prior.source === "manual" ? [prior.activity_id] : [];
  return [...new Set([...created, ...(prior.pending_deletes ?? []), ...legacy])];
}

export interface GarminExportTargetPlan {
  /** The activity that should hold these sets, or null when one has to be created. */
  target_id: string | null;
  source: "watch" | "manual";
  /** Only the moves that are decided before the network: create and retarget. */
  mode: "create" | "retarget" | null;
  /** Activities of ours that are not the target — surplus shells to withdraw. */
  shells_to_drop: string[];
  /** The foreign (watch) recording that ranks as the home, when there is one. */
  watch_activity_id: string | null;
  unchanged: boolean;
}

/**
 * WHERE this session's sets belong, and what has to move to get them there. Pure — no
 * HTTP, no DB — so the backfill preview can answer "what would the exporter do" by
 * calling the exporter's own reasoning instead of restating it. A second copy of these
 * rules is how a preview starts quietly lying about retargets and orphaned shells.
 */
export function planGarminExportTarget(input: {
  prior: GarminSessionExportRecord | null;
  linked: GarminLinkedStrengthActivity[];
  fingerprint: string;
}): GarminExportTargetPlan {
  const prior = input.prior;
  const linked = input.linked.filter((row) => row.external_id);
  // Ours by RECORD (the ledger) or by MARK (the name we gave it). The mark is what
  // rescues a shell whose create response was lost: it never reached the ledger, but it
  // still says who made it, so it can be cleaned up instead of living on as a duplicate.
  const ledgerIds = new Set(cairnAuthoredIds(prior));
  const isOurs = (row: GarminLinkedStrengthActivity) =>
    ledgerIds.has(String(row.external_id)) || isCairnAuthoredName(row.name);
  const ourLinked = linked.filter(isOurs).map((row) => String(row.external_id));
  const notOurs = linked.filter((row) => !isOurs(row));
  // Once the sets live on a watch activity they STAY there. Physiology ranks which
  // recording is the richer home only while we are still choosing one — re-ranking a
  // day that already has a home would PUT the same sets onto a second activity (a
  // later-syncing recording gaining an avg_hr is enough) and Garmin would count the
  // day twice. Retarget only ever moves off a shell we created ourselves.
  const pinned =
    prior?.source === "watch" ? notOurs.find((row) => String(row.external_id) === prior.activity_id) : undefined;
  // Physiology does not GATE retarget either: a watch strength recording with no HR
  // still owns the day — leaving the manual shell next to it would double-count it.
  const watchTarget = pinned ?? notOurs.find(hasPhysiology) ?? notOurs[0];

  let targetId: string | null = null;
  let source: "watch" | "manual" = "manual";
  let mode: "create" | "retarget" | null = null;

  if (ourLinked.length && watchTarget) {
    // The watch's own recording of this workout arrived after we invented a shell for
    // it. The real recording wins: sets move across, every shell we made goes away —
    // including one an earlier pass could not get Garmin to accept the delete for.
    targetId = String(watchTarget.external_id);
    source = "watch";
    mode = "retarget";
  } else if (watchTarget) {
    targetId = String(watchTarget.external_id);
    source = "watch";
  } else if (prior) {
    targetId = prior.activity_id;
    source = prior.source;
  } else if (ourLinked.length) {
    // A shell of ours with no record behind it — the create landed, the answer didn't.
    // Adopt it rather than inventing a second one.
    targetId = ourLinked[0];
    source = "manual";
  } else {
    mode = "create";
  }

  // Every shell of ours that is not the activity holding the sets is surplus, whether
  // this pass moves the sets or not.
  const shellsToDrop = [...new Set([...ourLinked, ...(prior?.pending_deletes ?? [])])].filter((id) => id !== targetId);
  const unchanged =
    !!prior &&
    mode !== "retarget" &&
    !shellsToDrop.length &&
    prior.fingerprint === input.fingerprint &&
    prior.activity_id === targetId;

  return {
    target_id: targetId,
    source,
    mode,
    shells_to_drop: shellsToDrop,
    watch_activity_id: watchTarget ? String(watchTarget.external_id) : null,
    unchanged,
  };
}

/**
 * The work this session described is gone (every set deleted, or every mapping lost).
 * Whatever we already pushed is now a lie on Garmin's side, so withdraw it — but only
 * when the carrier is a shell WE created. A watch recording is the watch's own
 * evidence: its original slot labels cannot be restored, so it is left alone and the
 * skip says so.
 */
async function retractGarminExport(sessionId: number, reason: string): Promise<GarminExportResult> {
  const prior = getSessionGarminExport(sessionId);
  if (!prior) return { ok: true, skipped: reason };
  const marked = listSessionGarminStrengthActivities(sessionId)
    .filter((row) => row.external_id && isCairnAuthoredName(row.name))
    .map((row) => String(row.external_id));
  const ours = [...new Set([...cairnAuthoredIds(prior), ...marked])];
  if (!ours.length) return { ok: true, skipped: `${reason}_watch_kept`, activity_id: prior.activity_id };

  const stillPending: string[] = [];
  for (const activityId of ours) {
    try {
      const api = await strengthApi();
      await withDeadline("retract", api.deleteActivity(activityId));
    } catch (e: any) {
      const status = garminErrorStatus(e);
      if (status !== 404 && status !== 410) {
        const message = e?.message ?? String(e);
        log.warn(`[garmin-export] session ${sessionId}: could not retract activity ${activityId}: ${message}`);
        stillPending.push(activityId);
        continue;
      }
      // Already gone on Garmin's side — the local bookkeeping still has to catch up.
    }
    deleteGarminActivityByExternalId(activityId);
  }
  if (stillPending.length) {
    return { ok: false, error: `Garmin kept ${stillPending.length} activity we no longer have sets for` };
  }
  // The sets themselves sat on a watch recording, which stays: its own slot labels
  // cannot be restored. Only the shells beside it were ours to withdraw.
  if (prior.source !== "manual") {
    recordSessionGarminExport(sessionId, { ...prior, created_ids: [], pending_deletes: [] });
    return { ok: true, skipped: `${reason}_watch_kept`, activity_id: prior.activity_id };
  }
  clearSessionGarminExport(sessionId);
  return { ok: true, skipped: `${reason}_retracted`, activity_id: prior.activity_id };
}

// ---- shell calories --------------------------------------------------------
/**
 * The estimate for this session, or null when it cannot be priced (no bodyweight, no
 * working set). Never throws — calories are a nicety on top of the sets.
 */
function sessionEnergyEstimate(sessionId: number): StrengthEnergyEstimate | null {
  try {
    return estimateStrengthSessionKcal(sessionId);
  } catch (e: any) {
    log.warn(`[garmin-export] session ${sessionId}: no calorie estimate: ${e?.message ?? e}`);
    return null;
  }
}

/**
 * The calories still owed to this activity, or null when none are. ONLY a manual shell
 * Cairn authored is ever priced; a watch recording's calories are the watch's own
 * measurement. A different activity than the ledger's (a fresh create) owes the full
 * estimate; a shell Garmin already answered 404/410 to owes nothing. Pure — the
 * backfill preview asks the same question.
 */
export function pendingShellCalories(input: {
  prior: GarminSessionExportRecord | null;
  target_id: string | null;
  source: "watch" | "manual";
  estimate_kcal: number | null;
}): number | null {
  if (input.source !== "manual" || input.estimate_kcal == null || input.estimate_kcal <= 0) return null;
  const same = !!input.target_id && input.prior?.activity_id === input.target_id;
  if (same && input.prior?.calories_refused === input.target_id) return null;
  const sent = same ? (input.prior?.calories_sent ?? null) : null;
  return sent === input.estimate_kcal ? null : input.estimate_kcal;
}

/** The calorie bookkeeping a rewrite of the SAME manual shell carries forward. */
function carriedCalorieFields(
  prior: GarminSessionExportRecord | null,
  targetId: string,
  source: "watch" | "manual"
): Pick<GarminSessionExportRecord, "calories_sent" | "calories_refused"> {
  if (source !== "manual" || !prior || prior.activity_id !== targetId) return {};
  return {
    ...(prior.calories_sent != null ? { calories_sent: prior.calories_sent } : {}),
    ...(prior.calories_refused ? { calories_refused: prior.calories_refused } : {}),
  };
}

/**
 * Set the shell's calories, AFTER the sets receipt is already on the ledger, and patch
 * only the calorie outcome onto it. A failure is logged and reported, never thrown: the
 * sets already landed, and leaving `calories_sent` unmoved is what makes the next
 * export retry the write. A 404/410 means the shell takes no price, so it is marked
 * and stops being owed.
 */
async function sendShellCalories(
  api: GarminStrengthWriteApi,
  sessionId: number,
  activityId: string,
  kcal: number,
  budgetMs: number = GARMIN_WRITE_TIMEOUT_MS
): Promise<{ sent: number | null; error?: string }> {
  try {
    await withDeadline("calories", api.setActivityCalories(activityId, kcal), budgetMs);
    recordSessionGarminExportCalories(sessionId, activityId, { sent: kcal });
    return { sent: kcal };
  } catch (e: any) {
    const message = e?.message ?? String(e);
    const status = garminErrorStatus(e);
    if (status === 404 || status === 410) {
      recordSessionGarminExportCalories(sessionId, activityId, { refused: true });
    }
    log.warn(`[garmin-export] session ${sessionId}: calories not set on activity ${activityId}: ${message}`);
    return { sent: null, error: message };
  }
}

/** Whatever is left of the one export job's budget, capped at a single write's. */
function remainingBudgetMs(startedAt: number): number {
  return Math.min(GARMIN_WRITE_TIMEOUT_MS, GARMIN_EXPORT_JOB_MS - (Date.now() - startedAt));
}

/**
 * Push one finished Cairn strength session to Garmin. Returns a plain result rather
 * than throwing — an unconfigured connector, a Garmin-owned day, an unmappable
 * workout and an unchanged one are all ordinary outcomes, not errors.
 */
export async function exportSessionToGarmin(sessionId: number): Promise<GarminExportResult> {
  const startedAt = Date.now();
  const settings = getSettings();
  if (!settings.garmin_export_strength) return { ok: true, skipped: "export_disabled" };
  if (!getGarminCredentials().configured) return { ok: true, skipped: "garmin_not_configured" };

  const session = sessionGarminExportContext(sessionId);
  if (!session) return { ok: false, error: `no session ${sessionId}` };
  if (session.cairn_sets_authoritative === false) return { ok: true, skipped: "garmin_owns_sets" };

  const rows = garminExportSetRows(sessionId);
  const selection = rows.length
    ? payloadSetsFor(rows)
    : { sets: [] as GarminExportPayloadSet[], skipped_sets: 0, skipped_exercises: [] as string[] };
  const sets = selection.sets;
  if (!sets.length) advanceSessionGarminExportRetry(sessionId, { type: "nothing_to_send" });
  if (!sets.length) return await retractGarminExport(sessionId, rows.length ? "no_mapped_exercises" : "no_logged_sets");
  // The receipt travels with every write, so an unchanged re-run and a fresh one agree
  // about what Garmin actually holds.
  const receipt = {
    exported_sets: sets.length,
    skipped_sets: selection.skipped_sets,
    skipped_exercises: selection.skipped_exercises,
  };

  // The session's own title and duration ride in the write (they name and size the
  // activity), so they ride in the fingerprint — a rename or a duration correction
  // re-exports IN PLACE, onto the same external id.
  const fingerprint = garminExportFingerprint(sets, { title: session.title, duration_min: session.duration_min });
  const prior = getSessionGarminExport(sessionId);
  const linked = listSessionGarminStrengthActivities(sessionId).filter((row) => row.external_id);
  const plan = planGarminExportTarget({ prior, linked, fingerprint });
  const shellsToDrop = plan.shells_to_drop;
  let targetId = plan.target_id;
  let source = plan.source;
  const mode: "fill" | "replace" | "create" | "retarget" | null = plan.mode;

  // Nothing changed and nothing moved — the common case on a re-sync. The RECEIPT can
  // still be stale or missing (a record written before it existed, or a mapping that
  // has since been filled in), and correcting it costs nothing: no network, same
  // fingerprint, same activity. The write itself stays skipped.
  //
  // The shell's CALORIES are their own check, beside the fingerprint (whose shape does
  // not change): an unchanged set list can still owe a calorie write — every shell
  // exported before pricing existed, or one whose calorie PUT failed last time.
  const estimate = sessionEnergyEstimate(sessionId);
  if (plan.unchanged && prior) {
    const owed = pendingShellCalories({
      prior,
      target_id: prior.activity_id,
      source: prior.source,
      estimate_kcal: estimate?.kcal ?? null,
    });
    advanceSessionGarminExportRetry(sessionId, { type: "landed" });
    // The receipt first, then the price patched onto it on its own.
    if (!sameReceipt(prior, receipt)) recordSessionGarminExport(sessionId, { ...prior, ...receipt });
    let calories: { sent: number | null; error?: string } | null = null;
    if (owed != null) {
      try {
        const api = await strengthApi();
        calories = await sendShellCalories(api, sessionId, prior.activity_id, owed, remainingBudgetMs(startedAt));
      } catch (e: any) {
        calories = { sent: null, error: e?.message ?? String(e) };
      }
    }
    return {
      ok: true,
      skipped: "unchanged",
      activity_id: prior.activity_id,
      ...(calories?.sent != null ? { calories_kcal: calories.sent } : {}),
      ...(calories?.error ? { calories_error: calories.error } : {}),
    };
  }

  // An earlier attempt may have asked for a wait, or been the last one.
  const held = advanceSessionGarminExportRetry(sessionId, { type: "attempt", target: plan.target_id, fingerprint });
  if (held) return { ok: true, skipped: held, ...(targetId ? { activity_id: targetId } : {}) };

  // A retarget whose delete failed re-arms retarget on every later pass, which would
  // otherwise re-PUT the whole set list until Garmin finally accepts the drop. When
  // this fingerprint already landed on this target, the sets are where they belong and
  // only the surplus shells are outstanding.
  const deleteOnly = !!prior && prior.fingerprint === fingerprint && prior.activity_id === targetId;

  const firstSetAt = rows.find((row) => row.created_at)?.created_at ?? null;
  const startMs = sessionBoundStartMs(session.date, firstSetAt);
  const targetActivity = targetId ? linked.find((row) => String(row.external_id) === targetId) : undefined;
  const durationMin = session.duration_min ?? targetActivity?.duration_min ?? null;
  const durationSec = Math.max(60, Math.round((Number(durationMin) || FALLBACK_SESSION_MIN) * 60));

  // The calorie write that follows a landed sets export, decided inside the job and
  // sent AFTER it with whatever budget the job left — a slow price can never turn a
  // successful sets export into a reported failure. A duration correction on an
  // existing manual shell is the same kind of follow-up: best-effort, after the sets.
  let pricing: { api: GarminStrengthWriteApi; activityId: string; kcal: number } | null = null;
  let durationSync: { run: () => Promise<void>; activityId: string } | null = null;
  let result: GarminExportResult;
  // Which Garmin call is running, so even the job's own deadline can name it.
  let running = { name: "sign_in", call: "before any call" };
  // Past the job's deadline an answer still on its way is recorded, but nothing new is sent.
  let abandoned = false;
  let sentBody: { exerciseSets: any[] } | null = null;
  const step: GarminExportStep = async (name, call, work, ms) => {
    if (abandoned) throw new Error("the export job had already been given up on");
    running = { name, call };
    try {
      return await (ms == null ? work() : withDeadline(name, work(), ms));
    } catch (e: any) {
      throw new GarminExportStepError(name, call, e);
    }
  };
  try {
    const outcome = await withDeadline(
      "export",
      (async () => {
        const api = await strengthApi();
        let createdIds = [...(prior?.created_ids ?? [])];
        let createdNow = false;

        const createShell = async (replacing?: string) => {
          // Noted BEFORE the call: whatever happens to the answer, a second shell must
          // not be made until a sync has looked for this one.
          advanceSessionGarminExportRetry(sessionId, { type: "creating", fingerprint, replacing });
          const created = await step("create", "POST /activity-service/activity", () =>
            api.createManualActivity({
              name: cairnShellActivityName(session.title),
              startTimeGmt: garminGmtStamp(startMs),
              durationSec,
            })
          );
          createdNow = true;
          targetId = String(created.activityId);
          source = "manual";
          if (!createdIds.includes(targetId)) createdIds.push(targetId);
          // Remember the shell BEFORE the PUT. A create that lands and a PUT that then
          // 500s used to leave no local record, so the next retry created another empty
          // activity. An empty fingerprint keeps this attempt from looking "unchanged".
          try {
            // Under the SAME source the sync writes under (repo.garminSourceLabel()).
            // `garmin_activities` is UNIQUE on (source_id, external_id): landing the
            // shell under "default" while a labelled install syncs under its own label
            // gives the same activity two rows, and the day then reads "2 activities".
            const garminSource = upsertGarminSource({ label: garminSourceLabel() }) as any;
            const saved = upsertGarminActivity(
              {
                external_id: targetId,
                date: String(session.date),
                start_time: garminGmtStamp(startMs),
                type: "strength_training",
                // The SAME marked name locally, so the mark is readable without a sync.
                name: cairnShellActivityName(session.title),
                duration_min: durationMin,
              },
              garminSource?.id ?? null
            ) as any;
            if (saved?.id) reconcileGarminStrength(Number(saved.id));
          } catch (e: any) {
            log.warn(`[garmin-export] session ${sessionId}: could not link the manual activity: ${e?.message ?? e}`);
          }
          recordSessionGarminExport(sessionId, {
            activity_id: targetId,
            source,
            fingerprint: "",
            exported_at: new Date().toISOString(),
            mode: "create",
            created_ids: [...createdIds],
            ...receipt,
          });
          advanceSessionGarminExportRetry(sessionId, { type: "created", target: targetId });
          return targetId;
        };
        if (mode === "create") await createShell();
        if (!targetId) return { duration: null, result: { ok: false as const, error: "no Garmin activity to write to" } };

        // Only a watch recording has slots worth filling; a shell we just created has none.
        let existing: any = null;
        if (source === "watch" && !deleteOnly) {
          try {
            const watchId = targetId;
            existing = await step("get_sets", `GET /activity-service/activity/${watchId}/exerciseSets`, () =>
              api.getExerciseSets(watchId)
            );
          } catch {
            existing = null; // no slots readable → REPLACE, which is the safe shape anyway
          }
        }

        const payload = deleteOnly
          ? null
          : buildGarminExerciseSetsPayload({
              sets,
              existing,
              // A shell of ours starts when the session did. Its synced row says the same
              // moment as local wall-clock time, which is how a retry once sent it hours off.
              sessionStartIso: garminGmtStamp(
                (source === "watch" ? localWallClockMs(targetActivity?.start_time) : null) ?? startMs
              ),
              durationMin,
              totalLoggedSets: rows.length,
            });
        if (payload) {
          sentBody = payload.body;
          const goneId: string = targetId;
          const failure = await putSetsWithRecovery(step, api, goneId, payload.body);
          if (failure && !failure.gone) throw failure.error;
          if (failure) {
            const landedBefore = prior?.activity_id === goneId && !!prior.fingerprint;
            if (source === "watch" || landedBefore) {
              // Someone removed it on Garmin. That is their answer: nothing is made, moved
              // or deleted until they ask for the session to be sent again.
              advanceSessionGarminExportRetry(sessionId, { type: "removed", target: goneId, fingerprint });
              log.warn(`[garmin-export] session ${sessionId}: activity ${goneId} is gone from Garmin; leaving it that way`);
              return {
                duration: null,
                result: { ok: true as const, skipped: "removed_on_garmin", activity_id: goneId },
              };
            }
            // An empty shell of ours, from an earlier job, that no longer exists. One new one.
            const replaceable =
              prior?.activity_id === goneId &&
              cairnAuthoredIds(prior).includes(goneId) &&
              !getSessionGarminExportRetry(sessionId)?.recreated_from;
            if (!replaceable) throw failure.error;
            deleteGarminActivityByExternalId(goneId);
            clearSessionGarminExport(sessionId);
            createdIds = createdIds.filter((id) => id !== goneId);
            targetId = null;
            targetId = await createShell(goneId);
            await putWithCategoryFallback(step, api, targetId, payload.body);
          }
        }

        const stillPending: string[] = [];
        if (shellsToDrop.length) {
          for (const shellId of shellsToDrop) {
            try {
              await step("delete_shell", `DELETE /activity-service/activity/${shellId}`, () => api.deleteActivity(shellId));
              deleteGarminActivityByExternalId(shellId);
            } catch (e: any) {
              const status = garminErrorStatus(e);
              if (status === 404 || status === 410) {
                // Garmin no longer has the shell — a lost response or the athlete
                // already deleted it. Drop the local row and do not re-arm retarget.
                deleteGarminActivityByExternalId(shellId);
              } else {
                stillPending.push(shellId);
                log.warn(
                  `[garmin-export] session ${sessionId}: manual activity ${shellId} not deleted: ${e?.message ?? e}`
                );
              }
            }
          }
          const survivor = listSessionGarminStrengthActivities(sessionId)
            .find((row) => String(row.external_id) === targetId);
          if (survivor) {
            try {
              reconcileGarminStrength(survivor.id);
            } catch {
              /* the blob rebuild is bookkeeping — the sets are already on the watch */
            }
          }
        }

        // Prune the ledger: a shell Garmin accepted the delete for is gone locally too,
        // so it stops being ours to chase and the list cannot grow without bound.
        const survivingLocally = new Set(
          listSessionGarminStrengthActivities(sessionId).map((row) => String(row.external_id))
        );
        const remainingCreated = createdIds.filter((id) => survivingLocally.has(id) || stillPending.includes(id));

        // Price the shell. Only a manual activity Cairn authored; a retarget onto the
        // watch's recording dropped our shell, so there is nothing to price there.
        const owed = pendingShellCalories({
          prior,
          target_id: targetId,
          source,
          estimate_kcal: estimate?.kcal ?? null,
        });
        if (owed != null) pricing = { api, activityId: targetId, kcal: owed };

        // Create already sent durationSec. A watch recording keeps its own. A re-export
        // onto a manual shell we already made has to PUT the length, or a corrected
        // duration_min changes the sets and the fingerprint while Garmin Connect still
        // shows the minutes from the original POST.
        const setDuration = api.setActivityDuration;
        let duration: { run: () => Promise<void>; activityId: string } | null = null;
        if (
          source === "manual" &&
          !createdNow &&
          !deleteOnly &&
          Number.isFinite(durationSec) &&
          durationSec > 0 &&
          setDuration
        ) {
          const activityId = targetId;
          duration = { activityId, run: () => setDuration(activityId, durationSec) };
        }

        const resolvedMode: "fill" | "replace" | "create" | "retarget" =
          createdNow ? "create" : mode === "retarget" ? mode : (payload?.mode ?? priorWriteMode(prior));
        recordSessionGarminExport(sessionId, {
          activity_id: targetId,
          source,
          fingerprint,
          // Nothing was written on a delete-only pass, so the export is still as old
          // as the write that actually landed.
          exported_at: deleteOnly && prior ? prior.exported_at : new Date().toISOString(),
          mode: resolvedMode,
          created_ids: remainingCreated,
          pending_deletes: stillPending,
          ...receipt,
          ...carriedCalorieFields(prior, targetId, source),
        });
        advanceSessionGarminExportRetry(sessionId, { type: "landed" });
        return {
          duration,
          result: {
            ok: true as const,
            activity_id: targetId,
            mode: resolvedMode,
            exported_sets: receipt.exported_sets,
            skipped_sets: receipt.skipped_sets,
            ...(receipt.skipped_exercises.length ? { skipped_exercises: [...receipt.skipped_exercises] } : {}),
          },
        };
      })(),
      GARMIN_EXPORT_JOB_MS
    );
    result = outcome.result;
    durationSync = outcome.duration;
  } catch (e: any) {
    abandoned = true;
    const failure = e instanceof GarminExportStepError ? e : new GarminExportStepError(running.name, running.call, e);
    const { step: failedStep, errorClass, message } = failure;
    log.warn(`[garmin-export] session ${sessionId} failed at ${message}`);
    if (sentBody && !isConnectorWideGarminFailure(errorClass)) {
      log.warn(`[garmin-export] session ${sessionId} payload: ${payloadShape(sentBody)}`);
    }
    advanceSessionGarminExportRetry(sessionId, {
      type: "failed",
      target: targetId,
      fingerprint,
      step: failedStep,
      error_class: errorClass,
      create_refused: failedStep === "create" && createWasRefused(failure),
    });
    return { ok: false, error: message, step: failedStep, error_class: errorClass };
  }

  // The sets and their receipt are on the ledger. Duration first, then calories: the
  // calorie PUT was verified to leave duration alone, so a duration PUT that replaced
  // summary fields cannot wipe a price that has not been sent yet. Either failure is
  // a warning — the sets already landed.
  if (result.ok && durationSync) {
    const activityId = durationSync.activityId;
    try {
      const budget = remainingBudgetMs(startedAt);
      if (budget <= 0) {
        log.warn(
          `[garmin-export] session ${sessionId}: duration not set on activity ${activityId}: no time left in the export job`
        );
      } else {
        await withDeadline("duration", durationSync.run(), budget);
      }
    } catch (e: any) {
      log.warn(
        `[garmin-export] session ${sessionId}: duration not set on activity ${activityId}: ${e?.message ?? e}`
      );
    }
  }
  const owedPrice = pricing as { api: GarminStrengthWriteApi; activityId: string; kcal: number } | null;
  if (result.ok && owedPrice) {
    const budget = remainingBudgetMs(startedAt);
    const calories =
      budget > 0
        ? await sendShellCalories(owedPrice.api, sessionId, owedPrice.activityId, owedPrice.kcal, budget)
        : { sent: null, error: "no time left in the export job" };
    if (calories.sent != null) result.calories_kcal = calories.sent;
    if (calories.error) result.calories_error = calories.error;
  }
  return result;
}
