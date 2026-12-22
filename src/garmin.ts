import { DATA_DIR } from "./dataDir.js";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { emitBrainEvent } from "./brainEvents.js";
import { flushGarminSyncDeferral, garminLapsStored, garminStoredActivityBriefs, garminStoredFetchState, garminSourceLabel, getGarminCoachSummary, isStrengthGarminType, newGarminSyncDeferral, normalizeGarminHrvStatus, reconcileGarminStrength, upsertGarminActivity, upsertGarminDailyMetrics, upsertGarminSource } from "./repo/activities.js";
import { runWithFreshBrainSnapshot } from "./brain/snapshot.js";
import type { GarminActivityInput, GarminDailyMetricInput } from "./repo/activities.js";
import { detectRunCalibration } from "./repo/calibration.js";
import {
  garminActivityCalories,
  garminActivityDurationSec,
  isCairnAuthoredName,
} from "./repo/garmin-authorship.js";
import { cairnShellsOn, neutralizeCairnShellEnergy } from "./repo/garmin-shell-energy.js";
import { extractFitFromZip, parseFitActivity } from "./garminFit.js";
import { GarminPersonalApiClient } from "./garminPersonalApi.js";
import {
  sessionsEligibleForGarminExport,
  sessionsOwedToGarmin,
  settleUnconfirmedGarminCreates,
} from "./repo/garmin-strength-export.js";
import { deriveHrModel } from "./repo/hr-model.js";
import { deriveWearableDirectives } from "./repo/propagation.js";
import { getGarminCredentials, getGarminPersonalApiKey, getSettings, setGarminSyncStatus } from "./repo/settings.js";
import { normalizeGarminLaps, normalizeSplitSummaries } from "./repo/run-structure.js";
import { localDateISO } from "./repo/shared.js";
import { log } from "./log.js";
import { round1 } from "./lib/numbers.js";

const TOKEN_DIR = process.env.GARMIN_TOKEN_DIR || path.join(DATA_DIR, "garmin-token");

// How many recent activities to enrich with a per-activity HR-time-in-zone fetch
// (one extra network call each). Bounded so a 200-activity backfill doesn't fan
// out into hundreds of detail calls. Daily wellness still covers `days`.
const HR_ZONE_LIMIT = Math.max(0, Math.min(60, Number(process.env.GARMIN_HR_ZONE_LIMIT ?? 20)));

// How many recent strength activities to pull detected exercise sets for (one
// extra call each), bounded the same way.
const STRENGTH_LIMIT = Math.max(0, Math.min(60, Number(process.env.GARMIN_STRENGTH_LIMIT ?? 20)));

// How many recent activities to enrich with the per-activity detail call (one
// extra call each) for training load + running dynamics (ground contact, vertical
// oscillation/ratio). Bounded like the others.
const DETAIL_LIMIT = Math.max(0, Math.min(60, Number(process.env.GARMIN_DETAIL_LIMIT ?? 20)));

// How many recent endurance activities WITH laps to pull the per-lap list for (one
// extra call each). A run whose laps are already stored is skipped — laps never
// change after the watch saves — so a routine re-sync pays only for new runs.
const LAPS_LIMIT = Math.max(0, Math.min(60, Number(process.env.GARMIN_LAPS_LIMIT ?? 20)));

export function garminSkinTempEnabled(value = process.env.GARMIN_SKIN_TEMP_ENABLED): boolean {
  return /^(1|true|yes)$/i.test(String(value ?? "").trim());
}

const SKIN_TEMP_ENABLED = garminSkinTempEnabled();

function isoDaysAgo(days: number): string {
  return localDateISO(new Date(Date.now() - Math.max(0, days - 1) * 864e5));
}

function asNum(v: any): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Read the first present numeric key from a list of candidates — Garmin's
// undocumented JSON uses slightly different field names across endpoints/devices.
function pickNum(obj: any, keys: string[]): number | null {
  if (!obj) return null;
  for (const k of keys) {
    const v = asNum(obj[k]);
    if (v != null) return v;
  }
  return null;
}

// Garmin signals "no data" with a NEGATIVE SENTINEL rather than by omitting the
// key or sending null — `averageStressLevel: -1` is the one that shows up daily,
// and -2 appears on some firmware. Every metric guarded by these helpers is
// physically non-negative (a stress level, a body-battery reading, an SpO2
// percentage, a step count, a calorie burn), so a negative reading is ABSENCE and
// must be stored as null. Left raw, -1 lands in the averages as a real low value.
function asNonNegNum(v: any): number | null {
  const n = asNum(v);
  return n == null || n < 0 ? null : n;
}

function pickNonNegNum(obj: any, keys: string[]): number | null {
  const n = pickNum(obj, keys);
  return n == null || n < 0 ? null : n;
}

// Garmin computes the daily-summary `restingHeartRate` from the LOWEST heart rate
// it observed over the calendar day. That is only a resting figure when the watch
// was actually worn through a rest window — overnight, normally. Worn during
// waking hours only, the "resting" HR is just the day's quietest desk minute and
// lands at 90–120 against a true 52–60 baseline, which then poisons every
// recent-vs-baseline delta built on it.
//
// So the sleep-derived value (foldSleep, measured across actual sleep) always
// wins, and a summary-derived one is credible only when the day shows genuine
// rest coverage: a minimum HR low enough that the athlete was demonstrably at
// rest at some point, and a value inside a physiologically plausible band.
// Anything else stays null — wearable data is an optional input, and its absence
// must read as absence, never as a caution.
const RHR_REST_COVERAGE_MAX_HR = 65; // day's min HR at/below this ⇒ a real rest window was captured
const RHR_PLAUSIBLE_MIN = 30;
const RHR_PLAUSIBLE_MAX = 90;

export function credibleSummaryRestingHr(restingHr: number | null, minHr: number | null): number | null {
  if (restingHr == null) return null;
  if (restingHr < RHR_PLAUSIBLE_MIN || restingHr > RHR_PLAUSIBLE_MAX) return null;
  // The witness is held to the same plausibility bar as the value it vouches for.
  // A `-1` no-data sentinel or a 0 from a dropped HR trace satisfies "low enough to
  // prove a rest window" arithmetically while proving the opposite — the watch saw
  // nothing — and that is exactly the day whose summary "resting" HR is junk.
  if (minHr == null || minHr < RHR_PLAUSIBLE_MIN || minHr > RHR_REST_COVERAGE_MAX_HR) return null;
  return restingHr;
}

function pickStr(obj: any, keys: string[]): string | null {
  if (!obj) return null;
  for (const k of keys) {
    const v = obj[k];
    if (v != null && String(v).trim()) return String(v).trim();
  }
  return null;
}

function normKey(k: string): string {
  return String(k)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function objectNodes(root: any, path: string[] = [], depth = 0): { obj: any; path: string[] }[] {
  if (!root || typeof root !== "object" || depth > 5) return [];
  const here = !Array.isArray(root) ? [{ obj: root, path }] : [];
  const kids = Object.entries(root).flatMap(([k, v]) => objectNodes(v, [...path, k], depth + 1));
  return [...here, ...kids];
}

// Like pickNum but searches the whole object TREE (root-first) for the first node
// carrying one of the candidate keys. Garmin's undocumented metric payloads wrap the
// score we want at varying depths (e.g. endurance/hill score sometimes nest under a
// DTO; training load lives under acuteTrainingLoadDTO) — a flat top-level pickNum
// misses those. Root is visited before its children, so a top-level summary value
// still wins over a nested per-sample one. Best-effort / null-safe.
function pickNumDeep(root: any, keys: string[]): number | null {
  for (const node of objectNodes(root)) {
    const v = pickNum(node.obj, keys);
    if (v != null) return v;
  }
  return null;
}

function contextText(node: { obj: any; path: string[] }): string {
  const obj = node.obj ?? {};
  return [...node.path, obj.sport, obj.sportType, obj.activityType, obj.activityTypeKey, obj.type, obj.label, obj.name]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function normalizeVo2Value(value: number, key: string): number | null {
  const k = normKey(key);
  const v = Number(value);
  if (!Number.isFinite(v) || v <= 0) return null;
  // Some Garmin maxmet payloads report METs instead of mL/kg/min.
  const vo2 = k.includes("maxmet") && v > 3 && v < 25 ? v * 3.5 : v;
  return vo2 >= 10 && vo2 <= 100 ? round1(vo2) : null;
}

function vo2FromObject(obj: any, mode: "generic" | "cycling", trustedContainer = false): number | null {
  const hits: { score: number; value: number }[] = [];
  for (const [key, raw] of Object.entries(obj ?? {})) {
    const n = asNum(raw);
    if (n == null) continue;
    const k = normKey(key);
    const isCyclingKey = /cycl|bik/.test(k);
    const hasVo2Key = k.includes("vo2") && k.includes("max");
    const hasMaxMetKey = k.includes("maxmet");
    const isValueKey = trustedContainer && (k === "value" || k === "precisevalue");
    if (mode === "generic" && isCyclingKey) continue;
    if (mode === "cycling" && !isCyclingKey && !trustedContainer) continue;
    if (!hasVo2Key && !hasMaxMetKey && !isValueKey) continue;
    const value = normalizeVo2Value(n, key);
    if (value == null) continue;
    const precise = k.includes("precise") ? 0 : 1;
    const modeFit = mode === "cycling" ? (isCyclingKey ? 0 : 2) : /generic|run|walk/.test(k) ? 0 : 1;
    const shape = hasVo2Key ? 0 : hasMaxMetKey ? 2 : 4;
    hits.push({ score: precise + modeFit + shape, value });
  }
  hits.sort((a, b) => a.score - b.score);
  return hits[0]?.value ?? null;
}

function fitnessAgeFromObject(obj: any): number | null {
  for (const [key, raw] of Object.entries(obj ?? {})) {
    if (!normKey(key).includes("fitnessage")) continue;
    const n = asNum(raw);
    if (n != null && n >= 10 && n <= 100) return Math.round(n);
  }
  return null;
}

// The /metrics-service/metrics/trainingstatus/aggregated/{date} payload is a
// COMPOSITE — it carries the latest training status AND the monthly training-load
// balance in one response. (There is no standalone /trainingloadbalance endpoint;
// reaching for `/metrics/trainingloadbalance/latest/{name}` 404s — the data only
// ever ships inside this aggregate.) Both sit under a device-id-keyed map, so we
// take the first device's row. Pure + null-safe so it can be unit-tested offline.
export function extractTrainingStatus(status: any): {
  training_status: string | null;
  acute_load: number | null;
  training_load_balance: string | null;
} {
  const recent = status?.mostRecentTrainingStatus?.latestTrainingStatusData;
  const statusDev = recent && typeof recent === "object" ? (Object.values(recent)[0] as any) : null;
  const lbMap = status?.mostRecentTrainingLoadBalance?.metricsTrainingLoadBalanceDTOMap;
  const lbDev = lbMap && typeof lbMap === "object" ? (Object.values(lbMap)[0] as any) : null;
  return {
    training_status: pickStr(statusDev, ["trainingStatusFeedbackPhrase", "trainingStatus"]),
    // acuteTrainingLoad nests under acuteTrainingLoadDTO on most devices — search deep.
    acute_load: pickNumDeep(statusDev, ["acuteTrainingLoad", "dailyTrainingLoadAcute"]),
    training_load_balance: pickStr(lbDev, [
      "trainingBalanceFeedbackPhrase",
      "monthlyLoadBalanceFeedbackPhrase",
      "feedbackPhrase",
    ]),
  };
}

export function extractGarminActivityVo2(activity: any): number | null {
  return vo2FromObject(activity, "generic");
}

export function extractGarminFitnessMetrics(maxmet: any): {
  vo2max: number | null;
  vo2max_cycling: number | null;
  fitness_age: number | null;
} {
  const nodes = objectNodes(maxmet);
  const genericNodes = nodes.filter((node) => !/cycl|bik/.test(contextText(node)));
  const cyclingNodes = nodes.filter((node) => /cycl|bik/.test(contextText(node)));
  const namedGeneric = genericNodes.filter((node) => /generic|run|running|walk/.test(contextText(node)));

  const firstVo2 = (list: { obj: any; path: string[] }[], mode: "generic" | "cycling") => {
    for (const node of list) {
      const v = vo2FromObject(node.obj, mode, /generic|run|running|walk|cycl|bik|maxmet/.test(contextText(node)));
      if (v != null) return v;
    }
    return null;
  };

  const vo2max = firstVo2(namedGeneric, "generic") ?? firstVo2(genericNodes, "generic");
  const vo2max_cycling = firstVo2(cyclingNodes, "cycling");
  let fitness_age: number | null = null;
  for (const node of [...namedGeneric, ...genericNodes, ...nodes]) {
    fitness_age = fitnessAgeFromObject(node.obj);
    if (fitness_age != null) break;
  }
  return { vo2max, vo2max_cycling, fitness_age };
}

const secToMin = (s: any): number | null => {
  const n = asNum(s);
  return n == null ? null : Math.round((n / 60) * 10) / 10;
};

function sourceType(a: any): string {
  return a?.activityType?.typeKey || a?.activityType?.typeId || a?.type || "other";
}

// Sport-appropriate cadence (run spm, bike rpm, swim spm) from whichever the
// activity recorded.
function avgCadence(a: any): number | null {
  return pickNum(a, [
    "averageRunningCadenceInStepsPerMinute",
    "averageBikingCadenceInRevPerMinute",
    "averageSwimCadenceInStrokesPerMinute",
  ]);
}
function maxCadence(a: any): number | null {
  return pickNum(a, [
    "maxRunningCadenceInStepsPerMinute",
    "maxBikingCadenceInRevPerMinute",
    "maxSwimCadenceInStrokesPerMinute",
  ]);
}

export function extractGarminActivityHrZones(activity: any): any[] | null {
  const zones = [1, 2, 3, 4, 5]
    .map((zone) => ({ zone, secs: asNum(activity?.[`hrTimeInZone_${zone}`]), low_hr: null }))
    .filter((z) => z.secs != null && z.secs > 0);
  return zones.length ? zones : null;
}

export function extractGarminActivityTeLabel(activity: any): string | null {
  const explicit = pickStr(activity, ["trainingEffectLabel", "trainingEffect"]);
  if (explicit) return explicit.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  const text = [activity?.aerobicTrainingEffectMessage, activity?.anaerobicTrainingEffectMessage]
    .filter(Boolean)
    .join(" ")
    .toUpperCase();
  if (!text) return null;
  if (text.includes("VO2_MAX") || text.includes("VO2MAX")) return "VO2MAX";
  if (text.includes("LACTATE_THRESHOLD") || text.includes("THRESHOLD")) return "LACTATE_THRESHOLD";
  if (text.includes("ANAEROBIC") && !text.includes("NO_ANAEROBIC")) return "ANAEROBIC";
  if (text.includes("TEMPO")) return "TEMPO";
  if (text.includes("AEROBIC_BASE")) return "AEROBIC_BASE";
  if (text.includes("AEROBIC_FITNESS")) return "AEROBIC_FITNESS";
  if (text.includes("RECOVERY")) return "RECOVERY";
  return null;
}

export function extractGarminActivityTemp(activity: any): number | null {
  const direct = pickNum(activity, ["averageTemperature", "avgTemperature"]);
  if (direct != null) return direct;
  const lo = pickNum(activity, ["minTemperature"]);
  const hi = pickNum(activity, ["maxTemperature"]);
  return lo != null && hi != null ? round1((lo + hi) / 2) : null;
}

export function garminActivityInput(a: any): GarminActivityInput {
  // A STRENGTH activity (and anything Cairn authored) is timed by its ELAPSED span,
  // never by `movingDuration`: there the "moving" figure is the summed length of the
  // ACTIVE set slots, so a 34-minute lift with rest between sets reads back as six.
  // Runs and rides keep moving time. Calories from Garmin's own auto-calculation on a
  // shell Cairn created are a placeholder, not a measurement. Both rules live in
  // repo/garmin-authorship.ts so the exporter and the repair read them identically.
  const name = a.activityName || null;
  const cairnAuthored = isCairnAuthoredName(name);
  const durationSec = garminActivityDurationSec(a, {
    strength: isStrengthGarminType(sourceType(a)),
    cairnAuthored,
  });
  const meters = asNum(a?.distance);
  return {
    external_id: String(a.activityId),
    date: (a.startTimeLocal || a.startTimeGMT || "").slice(0, 10),
    start_time: a.startTimeLocal || a.startTimeGMT || null,
    type: sourceType(a),
    name,
    duration_min: secToMin(durationSec),
    distance_km: meters == null ? null : Math.round((meters / 1000) * 100) / 100,
    calories: garminActivityCalories(a, { cairnAuthored }),
    avg_hr: asNum(a.averageHR),
    max_hr: asNum(a.maxHR),
    ascent_m: asNum(a.elevationGain),
    training_load: asNum(a.activityTrainingLoad),
    training_effect: asNum(a.aerobicTrainingEffect),
    // richer per-activity body-reaction signals (all best-effort / null-safe)
    moving_min: secToMin(a.movingDuration),
    elevation_loss_m: asNum(a.elevationLoss),
    aerobic_te: asNum(a.aerobicTrainingEffect),
    anaerobic_te: asNum(a.anaerobicTrainingEffect),
    te_label: extractGarminActivityTeLabel(a),
    avg_cadence: avgCadence(a),
    max_cadence: maxCadence(a),
    avg_power: pickNum(a, ["avgPower", "averagePower"]),
    max_power: asNum(a.maxPower),
    norm_power: pickNum(a, ["normPower", "normalizedPower"]),
    avg_speed: asNum(a.averageSpeed),
    max_speed: asNum(a.maxSpeed),
    avg_temp: extractGarminActivityTemp(a),
    vo2max: extractGarminActivityVo2(a),
    hr_zones: extractGarminActivityHrZones(a),
    // list-payload richness (present but previously uncaptured). Running dynamics
    // (ground contact, vertical oscillation/ratio) come from the detail call in
    // syncGarmin — they aren't in the list payload.
    steps: asNum(a.steps),
    avg_stride_len: pickNum(a, ["avgStrideLength", "averageStrideLength"]),
    min_elevation_m: pickNum(a, ["minElevation"]),
    max_elevation_m: pickNum(a, ["maxElevation"]),
    lap_count: pickNum(a, ["lapCount"]),
    // Running dynamics ride in the LIST payload already (avgGroundContactTime etc.);
    // the detail call below only fills what this left empty.
    avg_ground_contact_ms: pickNum(a, ["avgGroundContactTime", "averageGroundContactTime"]),
    avg_vertical_osc_cm: pickNum(a, ["avgVerticalOscillation", "averageVerticalOscillation"]),
    avg_vertical_ratio: pickNum(a, ["avgVerticalRatio", "averageVerticalRatio"]),
    gap_speed: pickNum(a, ["avgGradeAdjustedSpeed", "averageGradeAdjustedSpeed"]),
    body_battery_delta: pickNum(a, ["differenceBodyBattery"]),
    // The run's shape (warm-up / work bouts / recoveries / walking), from the same
    // payload — see repo/run-structure.ts.
    structure: normalizeSplitSummaries(a?.splitSummaries),
    raw: a,
  };
}

// Cheap configured-check for the scheduler: a Personal API key, saved/env
// credentials, OR previously exported token files. Never touches the network.
export function isGarminConfigured(): boolean {
  if (getGarminPersonalApiKey().configured) return true;
  if (getGarminCredentials().configured) return true;
  return (
    fs.existsSync(path.join(TOKEN_DIR, "oauth1_token.json")) && fs.existsSync(path.join(TOKEN_DIR, "oauth2_token.json"))
  );
}

function usePersonalApi(): boolean {
  // A test's unofficial client still drives the legacy pass, even when a Personal
  // API key happens to be configured in that process.
  if (clientFactoryForTests) return false;
  if (personalClientForTests) return true;
  return getGarminPersonalApiKey().configured;
}

function personalApiClient(): GarminPersonalApiClient {
  if (personalClientForTests) return personalClientForTests();
  const key = getGarminPersonalApiKey();
  return new GarminPersonalApiClient({ apiKey: key.apiKey, baseUrl: key.baseUrl, tokenDir: TOKEN_DIR });
}

export function garminClientCredentials(username: string, password: string, hasTokenFiles: boolean) {
  if (username && password) return { username, password };
  // garmin-connect requires a credentials object even when OAuth tokens are
  // loaded immediately afterward; these placeholders are never sent to Garmin.
  if (hasTokenFiles) return { username: "token", password: "token" };
  return null;
}

// The suite is offline: a test hands in a fake client and the REAL pass runs against it
// (the single-flight, the upserts, the light check). Null restores the real connector.
let clientFactoryForTests: (() => Promise<any> | any) | null = null;

export function setGarminClientForTests(factory: (() => Promise<any> | any) | null): void {
  clientFactoryForTests = factory;
}

/** Replace the Personal API client (tests only). Null restores the real one. */
let personalClientForTests: (() => GarminPersonalApiClient) | null = null;

export function setGarminPersonalClientForTests(factory: (() => GarminPersonalApiClient) | null): void {
  personalClientForTests = factory;
}

/**
 * Replace the legacy client the hybrid gap-fill uses (tests only). Null restores
 * `makeClient()`. A throw from this factory is the auth/MFA failure the gap-fill
 * must swallow.
 */
let hybridGapFillForTests: (() => Promise<any> | any) | null = null;

export function setGarminHybridGapFillForTests(factory: (() => Promise<any> | any) | null): void {
  hybridGapFillForTests = factory;
}

// ---- Keeping a refreshed token ------------------------------------------------------
// garmin-connect refreshes its OAuth2 access token only after Garmin answers 401: one
// consumer-key fetch, one OAuth exchange, then the failed call again. The refreshed
// token lived only on that client object, and every pass (and every light check) builds
// a new client from the token FILES — so once the stored token went stale, every
// light check paid a failed call + two auth calls + a retry, all day. The
// refreshed pair is now written back to the same files the loader reads, atomically and
// with the files' own mode, once per change. Tokens are never logged.

/** The access token each client was loaded with (or last persisted), so a refresh is visible. */
const persistedAccessToken = new WeakMap<object, string | null>();
let tokenDirForTests: string | null = null;
/** The access token whose failed write was last warned about (compared, never logged). */
let tokenPersistWarnedFor: string | null = null;

/** Point token persistence somewhere else (tests only; null restores the real dir). */
export function setGarminTokenDirForTests(dir: string | null): void {
  tokenDirForTests = dir;
  tokenPersistWarnedFor = null;
}

function garminTokenPair(client: any): { oauth1: any; oauth2: any } | null {
  if (!client || typeof client.exportToken !== "function") return null;
  try {
    const pair = client.exportToken();
    return pair?.oauth1 && pair?.oauth2?.access_token ? pair : null;
  } catch {
    return null; // no token yet, or a failed exchange cleared it — nothing worth keeping
  }
}

function tightenTokenFilePerms(dir: string): void {
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    /* best effort */
  }
  for (const name of ["oauth1_token.json", "oauth2_token.json"]) {
    try {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
    } catch {
      /* best effort */
    }
  }
}

function writeTokenFileAtomically(dir: string, name: string, value: unknown): void {
  const file = path.join(dir, name);
  const mode = 0o600;
  const tmp = path.join(dir, `.${name}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), { mode });
    fs.chmodSync(tmp, mode); // writeFileSync's mode is masked by the umask
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* best effort */
    }
    throw e;
  }
}

/**
 * Write the client's token pair back to the token files when it differs from the one
 * the client was loaded with (garmin-connect refreshed it mid-call). Returns whether it
 * wrote. Never throws, and never logs a token.
 */
export function persistRefreshedGarminToken(client: any): boolean {
  // A test's fake client never writes into a real token dir.
  if (clientFactoryForTests && !tokenDirForTests) return false;
  const pair = garminTokenPair(client);
  if (!pair) return false;
  const access = String(pair.oauth2.access_token);
  if (persistedAccessToken.get(client) === access) return false;
  const dir = tokenDirForTests ?? TOKEN_DIR;
  try {
    fs.mkdirSync(dir, { recursive: true });
    // oauth2 last: a reader racing the write sees the old pair or the new one, and the
    // oauth1 token an exchange is made with does not change on a refresh.
    writeTokenFileAtomically(dir, "oauth1_token.json", pair.oauth1);
    writeTokenFileAtomically(dir, "oauth2_token.json", pair.oauth2);
    persistedAccessToken.set(client, access);
    log.info("[garmin] saved the refreshed Garmin token.");
    return true;
  } catch (e: any) {
    // Once per token value: a read-only token dir fails every check the same way, and a
    // warning on every check is noise. The token itself is never logged.
    if (tokenPersistWarnedFor !== access) {
      tokenPersistWarnedFor = access;
      log.warn(`[garmin] could not save the refreshed Garmin token: ${e?.code ?? "write failed"}`);
    }
    return false;
  }
}

async function makeClient() {
  if (clientFactoryForTests) return clientFactoryForTests();
  const mod = await import("garmin-connect");
  const GarminConnect = (mod as any).GarminConnect || (mod as any).default;
  const { username, password } = getGarminCredentials();
  const hasTokenFiles =
    fs.existsSync(path.join(TOKEN_DIR, "oauth1_token.json")) &&
    fs.existsSync(path.join(TOKEN_DIR, "oauth2_token.json"));
  const credentials = garminClientCredentials(username, password, hasTokenFiles);
  if (!credentials) {
    throw new Error("GARMIN_USERNAME/GARMIN_PASSWORD or GARMIN_TOKEN_DIR tokens are required");
  }
  const client = new GarminConnect(credentials);
  if (hasTokenFiles) {
    tightenTokenFilePerms(TOKEN_DIR);
    client.loadTokenByFile(TOKEN_DIR);
    persistedAccessToken.set(client, garminTokenPair(client)?.oauth2?.access_token ?? null);
    return client;
  }
  await client.login();
  fs.mkdirSync(TOKEN_DIR, { recursive: true, mode: 0o700 });
  client.exportTokenToFile(TOKEN_DIR);
  tightenTokenFilePerms(TOKEN_DIR);
  persistedAccessToken.set(client, garminTokenPair(client)?.oauth2?.access_token ?? null);
  return client;
}

export function garminErrorStatus(e: any): number | null {
  const direct = [
    e?.status,
    e?.statusCode,
    e?.response?.status,
    e?.response?.statusCode,
    e?.cause?.status,
    e?.cause?.response?.status,
  ];
  for (const v of direct) {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 100 && n <= 599) return n;
  }
  const msg = String(e?.message ?? e ?? "");
  const m = msg.match(/\((\d{3})\)|\bstatus(?:Code)?\D{0,8}(\d{3})\b/i);
  const n = Number(m?.[1] ?? m?.[2]);
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : null;
}

function isOptionalUnavailableStatus(status: number | null): boolean {
  return status === 403 || status === 404 || status === 410;
}

type RawGetOptions = {
  optionalKey?: string;
  unavailable?: Set<string>;
  quietStatuses?: number[];
};

// Hit any Garmin Connect endpoint via the package's generic client; never throw.
// The connector's internal endpoints are undocumented and device-dependent, so
// every caller treats a null as "not available on this account" and degrades.
export async function rawGet(client: any, url: string, options: RawGetOptions = {}): Promise<any> {
  if (options.optionalKey && options.unavailable?.has(options.optionalKey)) return null;
  // The package's get() reaches axios with NO baseURL, so a RELATIVE service path
  // throws "Invalid URL" — the connectapi host must be prepended. This was the real
  // root cause behind the all-null rich fields (the instrumentation below exposed it
  // on the first live sync: every rawGet failed "Invalid URL"). Every internal service
  // endpoint lives under GC_API (https://connectapi.garmin.com), exactly how the
  // library's own methods build their absolute URLs (UrlClass.GC_API + "/<service>…").
  const full = absoluteGarminUrl(client, url);
  try {
    return await client.get(full);
  } catch (e: any) {
    const status = garminErrorStatus(e);
    if (options.optionalKey && options.unavailable && isOptionalUnavailableStatus(status)) {
      options.unavailable.add(options.optionalKey);
    }
    const quiet = status != null && (options.quietStatuses ?? []).includes(status);
    if (quiet) return null;
    // These endpoints are undocumented and device-dependent — a null is normal.
    // But the failures used to be INVISIBLE, which masked the displayName bug
    // (a null displayName silently skipped the whole daily-summary block) and
    // made wrong-vs-unavailable endpoints indistinguishable. Log + degrade.
    log.warn(`[garmin] GET ${full} failed: ${e?.message ?? e}`);
    return null;
  }
}

/** A GET that throws, for a caller that must tell "not there" from "could not ask". */
export async function rawGetStrict(client: any, url: string): Promise<any> {
  return client.get(absoluteGarminUrl(client, url));
}

// Write-side twins of rawGet. Same URL discipline (the package's client reaches
// axios with NO baseURL, so the connectapi host has to be prepended by hand), and
// the same undocumented-endpoint reality — but these THROW rather than degrading to
// null. A read that comes back empty is a field the app can live without; a write
// that silently did nothing would leave Cairn believing Garmin holds sets it does
// not, so the caller has to see the failure.
function absoluteGarminUrl(client: any, url: string): string {
  const base = client?.url?.GC_API || "https://connectapi.garmin.com";
  return /^https?:\/\//i.test(url) ? url : `${base}${url.startsWith("/") ? "" : "/"}${url}`;
}

export async function rawPost(client: any, url: string, body: unknown): Promise<any> {
  return client.post(absoluteGarminUrl(client, url), body);
}

export async function rawPut(client: any, url: string, body: unknown): Promise<any> {
  return client.put(absoluteGarminUrl(client, url), body);
}

export async function rawDelete(client: any, url: string): Promise<any> {
  const full = absoluteGarminUrl(client, url);
  // GarminConnect exposes get/post/put directly but not delete; its underlying
  // HttpClient does, and that is the same authenticated transport.
  if (typeof client?.client?.delete === "function") return client.client.delete(full);
  if (typeof client?.delete === "function") return client.delete(full);
  throw new Error("Garmin client exposes no DELETE transport");
}

// The authenticated client, shared with the write-back path (src/garminExport.ts) so
// there is exactly one place that resolves credentials and token files.
export { makeClient as makeGarminClient };

// The displayName the /usersummary + several /metrics endpoints key on is the
// account's GUID-style profile id. When the package's getUserProfile() returned
// null (it throws on some accounts), the ENTIRE daily-summary fetch was skipped —
// losing stress, body battery, calories, HR extremes, SpO2, respiration, intensity
// minutes, floors, distance. Fall back hard so a single null never blanks the day.
async function getDisplayName(client: any, activities: any[] = []): Promise<string | null> {
  // 1. The package's profile call — the canonical GUID displayName.
  try {
    const profile = await client.getUserProfile();
    const name = pickStr(profile, ["displayName", "profileId"]);
    if (name) return name;
  } catch (e: any) {
    log.warn(`[garmin] getUserProfile failed: ${e?.message ?? e}`);
  }
  // 2. The social-profile endpoint carries the same GUID-style displayName.
  const social = await rawGet(client, "/userprofile-service/socialProfile");
  const socialName = pickStr(social, ["displayName", "profileId"]);
  if (socialName) return socialName;
  // 3. Last resort: the activity payloads carry ownerDisplayName / ownerId. Not
  //    always the GUID the usersummary endpoint wants, but far better than skipping
  //    the whole block — and rawGet now logs if the resulting URL 404s.
  for (const a of activities) {
    const name = pickStr(a, ["ownerDisplayName", "ownerId", "ownerProfilePk"]);
    if (name) return name;
  }
  return null;
}

// Per-activity detail (one bounded call each): the list payload omits the training
// load and running dynamics. /activity-service/activity/{id} carries both in
// summaryDTO. Best-effort / null-safe like every other endpoint.
function activityDetailFromPayload(data: any): {
  training_load: number | null;
  avg_ground_contact_ms: number | null;
  avg_vertical_osc_cm: number | null;
  avg_vertical_ratio: number | null;
} | null {
  const s = data?.summaryDTO ?? data ?? null;
  if (!s || typeof s !== "object") return null;
  return {
    training_load: pickNum(s, ["activityTrainingLoad", "trainingLoad"]),
    // summaryDTO names these without the avg prefix.
    avg_ground_contact_ms: pickNum(s, ["avgGroundContactTime", "averageGroundContactTime", "groundContactTime"]),
    avg_vertical_osc_cm: pickNum(s, ["avgVerticalOscillation", "averageVerticalOscillation", "verticalOscillation"]),
    avg_vertical_ratio: pickNum(s, ["avgVerticalRatio", "averageVerticalRatio", "verticalRatio"]),
  };
}

async function fetchActivityDetail(
  client: any,
  activityId: string | number
): Promise<{
  training_load: number | null;
  avg_ground_contact_ms: number | null;
  avg_vertical_osc_cm: number | null;
  avg_vertical_ratio: number | null;
} | null> {
  return activityDetailFromPayload(await rawGet(client, `/activity-service/activity/${activityId}`));
}

// ---- per-day field assemblers (each folds one source into the metric) ----
// The folds run in priority order in syncDailyMetrics: foldSleep is the BASE
// layer (it sets each field plainly); later folds (foldDailySummary/foldHrv)
// override with `pickNum(...) ?? m.x` where the daily summary is the better
// source. So precedence lives in the LATER fold, not here.

export function foldSleep(sleep: any, m: GarminDailyMetricInput) {
  const d = sleep?.dailySleepDTO;
  if (!d && !sleep) return;
  if (d) {
    m.sleep_min = secToMin(d.sleepTimeSeconds);
    m.deep_sleep_min = secToMin(d.deepSleepSeconds);
    m.light_sleep_min = secToMin(d.lightSleepSeconds);
    m.rem_sleep_min = secToMin(d.remSleepSeconds);
    m.awake_min = secToMin(d.awakeSleepSeconds);
    m.nap_min = secToMin(d.napTimeSeconds);
    m.avg_sleep_stress = asNonNegNum(d.avgSleepStress);
    m.respiration_avg = asNonNegNum(d.averageRespirationValue);
    m.respiration_min = asNonNegNum(d.lowestRespirationValue);
    m.respiration_max = asNonNegNum(d.highestRespirationValue);
    m.sleep_score = asNonNegNum(d.sleepScores?.overall?.value ?? d.sleepScore);
  }
  // SleepData top-level recovery signals.
  m.hrv_ms = asNum(sleep?.avgOvernightHrv);
  // `NONE` is the watch saying it has no status yet, not a status. Absence must look
  // like absence, or the coach context reads it as one (repo/activities.ts).
  m.hrv_status = normalizeGarminHrvStatus(pickStr(sleep, ["hrvStatus"]));
  m.resting_hr = asNum(sleep?.restingHeartRate);
  m.restless_count = asNonNegNum(sleep?.restlessMomentsCount);
  const bbChange = asNum(sleep?.bodyBatteryChange);
  if (bbChange != null && bbChange > 0) m.body_battery_charged = bbChange;
}

// The package's getSleepData returns a REDUCED DTO on some accounts/devices, so
// sleep_score / avg_sleep_stress / restless_count come back null. The richer
// wellness endpoint fills those gaps. This is a GAP-FILLER (only sets a field that's
// still null) — it must never null out a value foldSleep already captured.
function foldSleepDetail(sleep: any, m: GarminDailyMetricInput) {
  const d = sleep?.dailySleepDTO ?? sleep;
  if (!d) return;
  m.sleep_score = m.sleep_score ?? asNum(d.sleepScores?.overall?.value ?? d.sleepScore ?? d.overallSleepScore);
  m.avg_sleep_stress = m.avg_sleep_stress ?? asNum(d.avgSleepStress);
  m.restless_count = m.restless_count ?? asNum(d.restlessMomentsCount ?? sleep?.restlessMomentsCount);
  m.sleep_min = m.sleep_min ?? secToMin(d.sleepTimeSeconds);
  m.deep_sleep_min = m.deep_sleep_min ?? secToMin(d.deepSleepSeconds);
  m.light_sleep_min = m.light_sleep_min ?? secToMin(d.lightSleepSeconds);
  m.rem_sleep_min = m.rem_sleep_min ?? secToMin(d.remSleepSeconds);
  m.awake_min = m.awake_min ?? secToMin(d.awakeSleepSeconds);
}

export function foldDailySummary(s: any, m: GarminDailyMetricInput) {
  if (!s) return;
  m.steps = m.steps ?? pickNonNegNum(s, ["totalSteps", "steps"]);
  m.distance_m = pickNonNegNum(s, ["totalDistanceMeters"]);
  m.floors_climbed = pickNonNegNum(s, ["floorsAscended"]);
  m.active_calories = pickNonNegNum(s, ["activeKilocalories", "activeCalories"]);
  m.total_calories = pickNonNegNum(s, ["totalKilocalories", "totalCalories"]);
  m.bmr_calories = pickNonNegNum(s, ["bmrKilocalories", "bmrCalories"]);
  m.max_hr = pickNonNegNum(s, ["maxHeartRate"]);
  m.min_hr = pickNonNegNum(s, ["minHeartRate"]);
  // Resting HR precedence: whatever foldSleep measured across actual sleep wins
  // outright. The summary value is only ever a FALLBACK, and only when the day's
  // HR trace proves a rest window was captured — see credibleSummaryRestingHr.
  // Ordered after min_hr because that guard reads it.
  m.resting_hr = m.resting_hr ?? credibleSummaryRestingHr(pickNum(s, ["restingHeartRate"]), m.min_hr);
  m.hr_7d_avg = pickNum(s, ["lastSevenDaysAvgRestingHeartRate"]);
  m.stress_avg = pickNonNegNum(s, ["averageStressLevel", "avgStressLevel"]);
  m.stress_max = pickNonNegNum(s, ["maxStressLevel"]);
  m.body_battery_charged = pickNonNegNum(s, ["bodyBatteryChargedValue"]) ?? m.body_battery_charged;
  m.body_battery_drained = pickNonNegNum(s, ["bodyBatteryDrainedValue"]);
  m.body_battery_max = pickNonNegNum(s, ["bodyBatteryHighestValue"]);
  m.body_battery_min = pickNonNegNum(s, ["bodyBatteryLowestValue"]);
  m.spo2_avg = pickNonNegNum(s, ["averageSpo2Value", "averageSpo2", "avgSpo2"]);
  m.spo2_min = pickNonNegNum(s, ["lowestSpo2Value", "lowestSpo2"]);
  m.respiration_avg = pickNonNegNum(s, ["avgWakingRespirationValue", "respiration"]) ?? m.respiration_avg;
  m.respiration_max = pickNonNegNum(s, ["highestRespirationValue"]) ?? m.respiration_max;
  m.respiration_min = pickNonNegNum(s, ["lowestRespirationValue"]) ?? m.respiration_min;
  m.intensity_min_moderate = pickNonNegNum(s, ["moderateIntensityMinutes"]);
  m.intensity_min_vigorous = pickNonNegNum(s, ["vigorousIntensityMinutes"]);
  // body battery avg is not reported directly; mid-point of the day's range.
  if (m.body_battery_avg == null && m.body_battery_min != null && m.body_battery_max != null) {
    m.body_battery_avg = round1((m.body_battery_min + m.body_battery_max) / 2);
  }
}

/**
 * Take Cairn's own strength shells back OUT of the day's energy (see
 * repo/garmin-shell-energy.ts). Runs after foldDailySummary and recomputes from the RAW
 * summary every time, so a re-sync never subtracts twice. The activity pass of the same
 * sync has already landed, so the day's shells are known; a shell created after this
 * fold is corrected by the next sync, which re-folds the recent days.
 */
export function foldCairnShellEnergy(s: any, m: GarminDailyMetricInput) {
  if (!s) return;
  const folded = neutralizeCairnShellEnergy(s, m.date);
  m.active_calories = folded.active_calories;
  m.total_calories = folded.total_calories;
  m.cairn_shell_kcal = folded.cairn_shell_kcal;
  m.burned_calories = folded.burned_calories;
  m.wellness_active_calories = folded.wellness_active_calories;
}

function foldWeight(weight: any, iso: string, m: GarminDailyMetricInput) {
  const list = weight?.dateWeightList;
  if (!Array.isArray(list) || !list.length) return;
  // Prefer a sample on this exact date, else the latest in the window.
  const sample = list.find((w: any) => String(w?.calendarDate) === iso) || list[list.length - 1];
  if (!sample) return;
  const grams = asNum(sample.weight);
  m.weight_kg = grams == null ? null : round1(grams / 1000);
  m.body_fat_pct = asNum(sample.bodyFat);
  m.body_water_pct = asNum(sample.bodyWater);
  const muscleG = asNum(sample.muscleMass);
  m.muscle_mass_kg = muscleG == null ? null : round1(muscleG / 1000);
  const boneG = asNum(sample.boneMass);
  m.bone_mass_kg = boneG == null ? null : round1(boneG / 1000);
  m.bmi = asNum(sample.bmi);
  m.visceral_fat = asNum(sample.visceralFat);
}

export function foldHrv(hrv: any, m: GarminDailyMetricInput) {
  const sum = hrv?.hrvSummary;
  if (!sum) return;
  // `hrv_ms` is LAST NIGHT's value, and every consumer reads it as one night. On a
  // morning with no night of its own Garmin still sends `weeklyAvg`; falling back to
  // it stored a seven-day average under a one-night date, which the recovery deltas
  // and the wearable directive then read as that night. No night says nothing — the
  // weekly figure stays in `raw.hrv` for anyone who genuinely wants a week.
  m.hrv_ms = pickNum(sum, ["lastNightAvg"]) ?? m.hrv_ms;
  m.hrv_status = normalizeGarminHrvStatus(pickStr(sum, ["status"])) ?? m.hrv_status;
}

// Personal API daily summary v2 nests the same day under movement / calories /
// heartRate / … (live-verified). Resting HR still has to clear the same rest-window
// guard as the unofficial summary — a daytime minimum is not a night.
export function foldPersonalDailySummaryV2(item: any, m: GarminDailyMetricInput) {
  if (!item || typeof item !== "object") return;
  const steps = item.movement?.steps;
  const floors = item.movement?.floorsAscended;
  const calories = item.calories;
  const hr = item.heartRate;
  const stress = item.stress;
  const bb = item.bodyBattery;
  const resp = item.respiration;
  const ox = item.pulseOx;
  const intensity = item.intensityMinutes;
  const stepCount = asNonNegNum(steps?.value);
  if (stepCount != null) m.steps = m.steps ?? stepCount;
  const distance = asNonNegNum(steps?.distanceInMeters);
  if (distance != null) m.distance_m = distance;
  const climbed = asNonNegNum(floors?.value);
  if (climbed != null) m.floors_climbed = climbed;
  const active = asNonNegNum(calories?.burnedActive);
  if (active != null) m.active_calories = active;
  const total = asNonNegNum(calories?.burnedTotal);
  if (total != null) m.total_calories = total;
  const resting = asNonNegNum(calories?.burnedResting);
  if (resting != null) m.bmr_calories = resting;
  const maxHr = asNonNegNum(hr?.maxValue);
  if (maxHr != null) m.max_hr = maxHr;
  const minHr = asNonNegNum(hr?.minValue);
  if (minHr != null) m.min_hr = minHr;
  m.resting_hr = m.resting_hr ?? credibleSummaryRestingHr(asNum(hr?.restingValue), m.min_hr ?? null);
  const stressAvg = asNonNegNum(stress?.avgLevel);
  if (stressAvg != null) m.stress_avg = stressAvg;
  const stressMax = asNonNegNum(stress?.maxLevel);
  if (stressMax != null) m.stress_max = stressMax;
  const charged = asNonNegNum(bb?.chargedValue);
  if (charged != null) m.body_battery_charged = charged;
  const drained = asNonNegNum(bb?.drainedValue);
  if (drained != null) m.body_battery_drained = drained;
  const bbMax = asNonNegNum(bb?.maxValue);
  if (bbMax != null) m.body_battery_max = bbMax;
  const bbMin = asNonNegNum(bb?.minValue);
  if (bbMin != null) m.body_battery_min = bbMin;
  const spo2 = asNonNegNum(ox?.avgValue);
  if (spo2 != null) m.spo2_avg = spo2;
  const spo2Min = asNonNegNum(ox?.minValue);
  if (spo2Min != null) m.spo2_min = spo2Min;
  const respAvg = asNonNegNum(resp?.avgValue);
  if (respAvg != null) m.respiration_avg = respAvg;
  const respMax = asNonNegNum(resp?.maxValue);
  if (respMax != null) m.respiration_max = respMax;
  const respMin = asNonNegNum(resp?.minValue);
  if (respMin != null) m.respiration_min = respMin;
  const moderate = asNonNegNum(intensity?.moderate);
  if (moderate != null) m.intensity_min_moderate = moderate;
  const vigorous = asNonNegNum(intensity?.vigorous);
  if (vigorous != null) m.intensity_min_vigorous = vigorous;
  if (m.body_battery_avg == null && m.body_battery_min != null && m.body_battery_max != null) {
    m.body_battery_avg = round1((m.body_battery_min + m.body_battery_max) / 2);
  }
}

/** Flat Personal API sleep (no `dailySleepDTO` wrapper) folds through the same fields. */
export function foldPersonalDailySleep(sleep: any, m: GarminDailyMetricInput) {
  if (!sleep || typeof sleep !== "object") return;
  if (sleep.dailySleepDTO) foldSleep(sleep, m);
  else foldSleep({ ...sleep, dailySleepDTO: sleep }, m);
}

export function foldPersonalHrvSummary(sum: any, m: GarminDailyMetricInput) {
  const row = sum?.hrvSummary ?? sum;
  if (!row || typeof row !== "object") return;
  m.hrv_ms = pickNum(row, ["lastNightAvg"]) ?? m.hrv_ms;
  m.hrv_status = normalizeGarminHrvStatus(pickStr(row, ["status"])) ?? m.hrv_status;
}

export function foldPersonalWeightRange(weightRange: any, iso: string, m: GarminDailyMetricInput) {
  if (!weightRange || typeof weightRange !== "object") return;
  const pools = [
    ...(Array.isArray(weightRange.dailyWeightSummaries) ? weightRange.dailyWeightSummaries : []),
    ...(Array.isArray(weightRange.allWeightMetrics) ? weightRange.allWeightMetrics : []),
  ];
  const sample = pools.find((row: any) => String(row?.calendarDate ?? "") === iso);
  if (!sample) return;
  const grams = asNum(sample.weight);
  if (grams != null) m.weight_kg = round1(grams / 1000);
  const fat = asNum(sample.bodyFat);
  if (fat != null) m.body_fat_pct = fat;
  const water = asNum(sample.bodyWater);
  if (water != null) m.body_water_pct = water;
  const muscleG = asNum(sample.muscleMass);
  if (muscleG != null) m.muscle_mass_kg = round1(muscleG / 1000);
  const boneG = asNum(sample.boneMass);
  if (boneG != null) m.bone_mass_kg = round1(boneG / 1000);
  const bmi = asNum(sample.bmi);
  if (bmi != null) m.bmi = bmi;
  const visceral = asNum(sample.visceralFat);
  if (visceral != null) m.visceral_fat = visceral;
}

/**
 * Compact physiological read of one Garmin day. Every field is optional; a missing
 * sub-object is omitted. `null` when the payloads carried nothing usable.
 *
 * Sleep clock times are Garmin's local epoch: `sleepStartTimestampLocal` is UTC
 * milliseconds shifted so `getUTCHours()` / `getUTCMinutes()` are the wall clock.
 * Verified: `1797372298000` → 22:04, `1797403438000` → 06:43.
 */
export interface GarminDailyTelemetry {
  sleep?: {
    start_local?: string | null;
    end_local?: string | null;
    in_bed_min?: number | null;
    efficiency_pct?: number | null;
    awake_count?: number | null;
    avg_hr?: number | null;
    hr_above_rhr_bpm?: number | null;
    rem_pct?: number | null;
    deep_pct?: number | null;
    light_pct?: number | null;
    rem_qualifier?: string | null;
    deep_qualifier?: string | null;
    restlessness_qualifier?: string | null;
    feedback?: string | null;
    need_baseline_min?: number | null;
    need_actual_min?: number | null;
    need_delta_min?: number | null;
    next_need_min?: number | null;
    need_training_feedback?: string | null;
    need_hrv_adjustment?: string | null;
    breathing_disruption?: string | null;
  };
  hrv?: {
    weekly_avg_ms?: number | null;
    five_min_high_ms?: number | null;
    baseline_low_upper?: number | null;
    baseline_balanced_low?: number | null;
    baseline_balanced_high?: number | null;
    feedback?: string | null;
  };
  stress?: {
    rest_pct?: number | null;
    low_pct?: number | null;
    med_high_pct?: number | null;
    qualifier?: string | null;
  };
  body_battery?: {
    overnight_recharge?: number | null;
    activity_drain?: number | null;
  };
  biometrics?: {
    lthr_bpm?: number | null;
    max_hr_bpm?: number | null;
  };
}

function compactTelemetry<T extends Record<string, unknown>>(section: T): Partial<T> | null {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(section)) {
    if (value == null) continue;
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    if (typeof value === "string" && !value.trim()) continue;
    out[key] = value;
  }
  return Object.keys(out).length ? (out as Partial<T>) : null;
}

/** Epoch milliseconds. Garmin's shifted local timestamps are already ms; a seconds value is scaled. */
function garminEpochMs(value: unknown): number | null {
  const n = asNum(value);
  if (n == null) return null;
  return Math.abs(n) < 1e11 ? n * 1000 : n;
}

function garminLocalClock(value: unknown): string | null {
  if (typeof value === "string") {
    const iso = /T(\d{2}):(\d{2})/.exec(value);
    if (iso) return `${iso[1]}:${iso[2]}`;
    if (/^\d{2}:\d{2}$/.test(value)) return value;
  }
  const ms = garminEpochMs(value);
  if (ms == null) return null;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  return `${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}`;
}

function sleepRecord(sleep: any): any | null {
  if (!sleep || typeof sleep !== "object") return null;
  if (sleep.dailySleepDTO && typeof sleep.dailySleepDTO === "object") return sleep.dailySleepDTO;
  if (Array.isArray(sleep.dailySleepSummaries) && sleep.dailySleepSummaries[0]) return sleep.dailySleepSummaries[0];
  if (Array.isArray(sleep)) return sleep[0] ?? null;
  return sleep;
}

function hrvRecord(hrv: any): any | null {
  if (!hrv || typeof hrv !== "object") return null;
  if (hrv.hrvSummary && typeof hrv.hrvSummary === "object") return hrv.hrvSummary;
  if (Array.isArray(hrv.hrvSummaries)) return hrv.hrvSummaries[0] ?? null;
  if (hrv.weeklyAvg != null || hrv.lastNight5MinHigh != null || hrv.baseline) return hrv;
  return null;
}

function zoneRows(hrZones: any): any[] {
  if (Array.isArray(hrZones)) return hrZones;
  if (Array.isArray(hrZones?.data)) return hrZones.data;
  if (Array.isArray(hrZones?.heartRateZones)) return hrZones.heartRateZones;
  return [];
}

function zoneBpm(hrZones: any, key: "lactateThresholdHeartRateUsed" | "maxHeartRateUsed"): number | null {
  const rows = zoneRows(hrZones).filter((row) => row && typeof row === "object");
  const running = rows.find((row) => String(row.sport ?? "").toUpperCase() === "RUNNING" && asNum(row[key]) != null);
  const lactate = rows.find(
    (row) => String(row.trainingMethod ?? "").toUpperCase() === "LACTATE_THRESHOLD" && asNum(row[key]) != null
  );
  const fallback = rows.find((row) => String(row.sport ?? "").toUpperCase() === "DEFAULT" && asNum(row[key]) != null);
  const any = rows.find((row) => asNum(row[key]) != null);
  const row = running ?? lactate ?? fallback ?? any;
  const n = row ? asNum(row[key]) : null;
  return n == null || n <= 0 ? null : n;
}

function proportionPct(value: unknown): number | null {
  const n = asNum(value);
  if (n == null || n < 0) return null;
  return round1(n * 100);
}

export function extractGarminDailyTelemetry(input: {
  sleep?: any;
  hrv?: any;
  summaryV2?: any;
  restingHr?: number | null;
  hrZones?: any;
}): GarminDailyTelemetry | null {
  const sleep = input?.sleep;
  const dto = sleepRecord(sleep);
  const summary = hrvRecord(input?.hrv);
  const day = input?.summaryV2 && typeof input.summaryV2 === "object" ? input.summaryV2 : null;

  let sleepSection: GarminDailyTelemetry["sleep"] | null = null;
  if (dto) {
    const startMs = garminEpochMs(dto.sleepStartTimestampLocal ?? dto.sleepStartTimestampGMT);
    const endMs = garminEpochMs(dto.sleepEndTimestampLocal ?? dto.sleepEndTimestampGMT);
    const inBedSec = startMs != null && endMs != null && endMs > startMs ? (endMs - startMs) / 1000 : null;
    const asleepSec = asNonNegNum(dto.sleepTimeSeconds);
    const awakeSec = asNonNegNum(dto.awakeSleepSeconds);
    const inBedFromParts = asleepSec != null && awakeSec != null ? asleepSec + awakeSec : null;
    const bedSeconds = inBedSec ?? (inBedFromParts != null && inBedFromParts > 0 ? inBedFromParts : null);
    const sleepMin = secToMin(dto.sleepTimeSeconds);
    const avgHr = asNonNegNum(dto.avgHeartRate) ?? asNonNegNum(dto.averageSpO2HRSleep);
    const resting =
      asNum(input?.restingHr) ?? asNum(sleep?.restingHeartRate) ?? asNum(dto.restingHeartRate);
    const needActual = asNonNegNum(dto.sleepNeed?.actual);
    const scores = dto.sleepScores ?? {};
    sleepSection = compactTelemetry({
      start_local: garminLocalClock(dto.sleepStartTimestampLocal),
      end_local: garminLocalClock(dto.sleepEndTimestampLocal),
      in_bed_min: bedSeconds == null ? null : round1(bedSeconds / 60),
      efficiency_pct:
        asleepSec != null && bedSeconds != null && bedSeconds > 0 ? round1((asleepSec / bedSeconds) * 100) : null,
      awake_count: asNonNegNum(dto.awakeCount),
      avg_hr: avgHr,
      hr_above_rhr_bpm: avgHr != null && resting != null ? round1(avgHr - resting) : null,
      rem_pct: asNonNegNum(scores.remPercentage?.value),
      deep_pct: asNonNegNum(scores.deepPercentage?.value),
      light_pct: asNonNegNum(scores.lightPercentage?.value),
      rem_qualifier: pickStr(scores.remPercentage, ["qualifierKey"]),
      deep_qualifier: pickStr(scores.deepPercentage, ["qualifierKey"]),
      restlessness_qualifier: pickStr(scores.restlessness, ["qualifierKey"]),
      feedback: pickStr(dto, ["sleepScoreFeedback"]),
      need_baseline_min: asNonNegNum(dto.sleepNeed?.baseline),
      need_actual_min: needActual,
      need_delta_min: sleepMin != null && needActual != null ? round1(sleepMin - needActual) : null,
      next_need_min: asNonNegNum(dto.nextSleepNeed?.actual),
      need_training_feedback: pickStr(dto.sleepNeed, ["trainingFeedback"]),
      need_hrv_adjustment: pickStr(dto.sleepNeed, ["hrvAdjustment"]),
      breathing_disruption:
        pickStr(dto, ["breathingDisruptionSeverity"]) ?? pickStr(sleep, ["breathingDisruptionSeverity"]),
    });
  }

  const baseline = summary?.baseline;
  const hrvSection = summary
    ? compactTelemetry({
        weekly_avg_ms: asNonNegNum(summary.weeklyAvg),
        five_min_high_ms: asNonNegNum(summary.lastNight5MinHigh),
        baseline_low_upper: asNonNegNum(baseline?.lowUpper),
        baseline_balanced_low: asNonNegNum(baseline?.balancedLow),
        baseline_balanced_high: asNonNegNum(baseline?.balancedUpper),
        feedback: pickStr(summary, ["feedbackPhrase"]),
      })
    : null;

  const stress = day?.stress;
  const med = asNonNegNum(stress?.mediumStressProportion);
  const high = asNonNegNum(stress?.highStressProportion);
  const stressSection = stress
    ? compactTelemetry({
        rest_pct: proportionPct(stress.restProportion),
        low_pct: proportionPct(stress.lowStressProportion),
        med_high_pct: med == null && high == null ? null : proportionPct((med ?? 0) + (high ?? 0)),
        qualifier: pickStr(stress, ["qualifier"]),
      })
    : null;

  const events = Array.isArray(day?.bodyBattery?.activityEvents) ? day.bodyBattery.activityEvents : [];
  const sleepEvent = events.find((event: any) => String(event?.eventType ?? "").toUpperCase() === "SLEEP");
  const activityEvents = events.filter((event: any) => String(event?.eventType ?? "").toUpperCase() === "ACTIVITY");
  const activityDrain = activityEvents.reduce((sum: number, event: any) => sum + (asNum(event?.bodyBatteryImpact) ?? 0), 0);
  const batterySection =
    sleepEvent || activityEvents.length
      ? compactTelemetry({
          overnight_recharge: sleepEvent ? asNum(sleepEvent.bodyBatteryImpact) : null,
          activity_drain: activityEvents.length ? activityDrain : null,
        })
      : null;

  const biometrics = compactTelemetry({
    lthr_bpm: zoneBpm(input?.hrZones, "lactateThresholdHeartRateUsed"),
    max_hr_bpm: zoneBpm(input?.hrZones, "maxHeartRateUsed"),
  });

  const telemetry: GarminDailyTelemetry = {};
  if (sleepSection) telemetry.sleep = sleepSection;
  if (hrvSection) telemetry.hrv = hrvSection;
  if (stressSection) telemetry.stress = stressSection;
  if (batterySection) telemetry.body_battery = batterySection;
  if (biometrics) telemetry.biometrics = biometrics;
  return Object.keys(telemetry).length ? telemetry : null;
}

/** Running zone floors when Garmin sent them, else the account default. */
export function personalHrZoneFloors(zones: any): number[] | null {
  const list = Array.isArray(zones) ? zones : [];
  const running = list.find((row: any) => String(row?.sport ?? "").toUpperCase() === "RUNNING");
  const fallback = list.find((row: any) => String(row?.sport ?? "").toUpperCase() === "DEFAULT");
  const row = running ?? fallback ?? null;
  if (!row) return null;
  const floors = [1, 2, 3, 4, 5].map((n) => asNum(row[`zone${n}Floor`]));
  if (floors.some((n) => n == null)) return null;
  return floors as number[];
}

function personalList(payload: any, key?: string): any[] {
  if (Array.isArray(payload)) return payload;
  if (key && Array.isArray(payload?.[key])) return payload[key];
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function foldReadiness(tr: any, m: GarminDailyMetricInput) {
  const row = Array.isArray(tr) ? tr[0] : tr;
  if (!row) return;
  m.training_readiness = pickNonNegNum(row, ["score"]);
}

// Run `fn` over `items` with at most `limit` in flight; results keep the input order.
// The first rejection stops further starts and rejects the whole run, like the serial loop did.
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const at = next++;
      out[at] = await fn(items[at]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function attachDailyTelemetry(metric: GarminDailyMetricInput, hrZones?: any) {
  const raw = (metric.raw ?? null) as any;
  const telemetry = extractGarminDailyTelemetry({
    sleep: raw?.fullSleep ?? raw?.sleep,
    hrv: raw?.hrv,
    summaryV2: raw?.summary,
    restingHr: metric.resting_hr ?? null,
    hrZones,
  });
  if (telemetry) metric.daily_telemetry = telemetry;
}

async function syncDailyMetrics(
  client: any,
  sourceId: number,
  days: number,
  displayName: string | null,
  signal?: AbortSignal
) {
  const unavailable = new Set<string>();
  // Each day is independent of the others, so up to three go out together; the rows keep
  // their oldest-to-newest order (the newest one carries the slow-moving metrics below).
  const buildDay = async (i: number): Promise<{ iso: string; metric: GarminDailyMetricInput } | null> => {
    stopIfAbandoned(signal);
    const date = new Date(Date.now() - i * 864e5);
    const iso = localDateISO(date);
    const metric: GarminDailyMetricInput = { date: iso };

    try {
      metric.steps = asNonNegNum(await client.getSteps(date));
    } catch (err) { log.debug("[garmin] steps unavailable for this day", { date: iso, error: err }); }

    try {
      const sleep = await client.getSleepData(date);
      if (sleep) {
        foldSleep(sleep, metric);
        metric.raw = { ...((metric.raw as any) || {}), sleep };
      }
    } catch (err) { log.debug("[garmin] sleep unavailable for this day", { date: iso, error: err }); }

    // The daily user summary is the workhorse: stress, body battery dynamics,
    // SpO2, respiration, intensity minutes, calories, floors, HR extremes.
    if (displayName) {
      const summary = await rawGet(client, `/usersummary-service/usersummary/daily/${displayName}?calendarDate=${iso}`);
      if (summary) {
        foldDailySummary(summary, metric);
        foldCairnShellEnergy(summary, metric);
        metric.raw = { ...((metric.raw as any) || {}), summary };
      }
    }

    // HRV status + last-night average (richer than the sleep field alone).
    const hrv = await rawGet(client, `/hrv-service/hrv/${iso}`);
    if (hrv) {
      foldHrv(hrv, metric);
      metric.raw = { ...((metric.raw as any) || {}), hrv };
    }

    // Daily training readiness (0-100), device-dependent.
    const tr = await rawGet(client, `/metrics-service/metrics/trainingreadiness/${iso}`);
    if (tr) {
      foldReadiness(tr, metric);
      metric.raw = { ...((metric.raw as any) || {}), trainingReadiness: tr };
    }

    // Sleep skin-temperature deviation is optional and currently unverified for
    // this account. The Garmin client logs 404s internally before our catch can
    // quiet them, so keep this behind an explicit opt-in until the endpoint is
    // proven for a device that reports it.
    // If enabled, query a single day with startDate=endDate. Field shape varies
    // by device, so we search the tree for a deviation value (root-first, so a
    // daily avg wins over a per-sample one). This stays off until verified live.
    if (SKIN_TEMP_ENABLED) {
      const skin = await rawGet(
        client,
        `/wellness-service/wellness/daily/skinTemperature?startDate=${iso}&endDate=${iso}`,
        {
          optionalKey: "skin-temperature",
          unavailable,
          quietStatuses: [403, 404, 410],
        }
      );
      if (skin) {
        metric.skin_temp_dev_c = pickNumDeep(skin, [
          "avgDeviation",
          "deviation",
          "sleepTemperatureDeviation",
          "temperatureDeviation",
          "avgDeviationSleep",
        ]);
      }
    }

    // Richer sleep DTO — fills sleep_score / avg_sleep_stress / restless_count when
    // the package's getSleepData returned a reduced shape. Only when something's
    // actually missing, and only if we resolved a displayName.
    if (
      displayName &&
      (metric.sleep_score == null || metric.avg_sleep_stress == null || metric.restless_count == null)
    ) {
      const fullSleep = await rawGet(
        client,
        `/wellness-service/wellness/dailySleepData/${displayName}?date=${iso}&nonSleepBufferMinutes=60`
      );
      if (fullSleep) {
        foldSleepDetail(fullSleep, metric);
        metric.raw = { ...((metric.raw as any) || {}), fullSleep };
      }
    }

    try {
      const weight = await client.getDailyWeightData(date);
      if (weight) {
        foldWeight(weight, iso, metric);
        metric.raw = { ...((metric.raw as any) || {}), weight };
      }
    } catch (err) { log.debug("[garmin] weight unavailable for this day", { date: iso, error: err }); }

    attachDailyTelemetry(metric);
    return Object.keys(metric).length > 1 ? { iso, metric } : null;
  };
  const rows = (await mapLimit(
    Array.from({ length: days }, (_, k) => days - 1 - k),
    3,
    buildDay
  )).filter((r): r is { iso: string; metric: GarminDailyMetricInput } => r != null);

  // Slow-moving fitness metrics (VO2max, fitness age, training status) — fetch
  // once for the most recent day and stamp it on that row, rather than per day.
  if (rows.length) {
    const latest = rows[rows.length - 1];
    // The six reads are independent of each other; fetch them three at a time, then fold
    // in the original order (the dedicated fitness-age read overrides the maxmet one).
    const [maxmet, fa, status, racePred, endur, hill] = await mapLimit(
      [
        () => rawGet(client, `/metrics-service/metrics/maxmet/latest/${latest.iso}`),
        () => rawGet(client, `/fitnessage-service/fitnessage/${latest.iso}`),
        () => rawGet(client, `/metrics-service/metrics/trainingstatus/aggregated/${latest.iso}`),
        () =>
          displayName ? rawGet(client, `/metrics-service/metrics/racepredictions/latest/${displayName}`) : null,
        () => rawGet(client, `/metrics-service/metrics/endurancescore?calendarDate=${latest.iso}`),
        () => rawGet(client, `/metrics-service/metrics/hillscore?calendarDate=${latest.iso}`),
      ],
      3,
      async (read) => read()
    );
    if (maxmet) {
      const fit = extractGarminFitnessMetrics(maxmet);
      latest.metric.vo2max = fit.vo2max;
      latest.metric.vo2max_cycling = fit.vo2max_cycling;
      latest.metric.fitness_age = fit.fitness_age; // maxmet rarely carries this — overridden below
    }
    // Fitness age has its OWN endpoint; the maxmet payload only carries VO2max, so
    // the old maxmet read returned null almost always. Prefer the dedicated source.
    if (fa) {
      const v = pickNum(fa, ["biologicalAge", "fitnessAge", "achievableFitnessAge"]);
      if (v != null && v >= 10 && v <= 100) latest.metric.fitness_age = Math.round(v);
    }
    // Training status + monthly training-LOAD-BALANCE come from ONE aggregate. The
    // old code made a SECOND call to `/metrics/trainingloadbalance/latest/{name}` for
    // the balance phrase, which 404'd every sync — that endpoint doesn't exist; the
    // balance ships inside this same trainingstatus aggregate (see extractTrainingStatus).
    if (status) {
      const ts = extractTrainingStatus(status);
      latest.metric.training_status = ts.training_status;
      latest.metric.acute_load = ts.acute_load;
      latest.metric.training_load_balance = ts.training_load_balance;
    }

    // Runner performance signals (half-marathon prep). Race predictions key on the
    // displayName; endurance/hill score key on the account via a calendarDate query.
    // All best-effort — rawGet logs a wrong-path/unavailable endpoint, every field
    // degrades to null.
    if (displayName) {
      // `/racepredictions/latest/{displayName}` returns a single latest object (or, on
      // some accounts, a one-element list). Field names match python-garminconnect.
      if (racePred) {
        const rp = Array.isArray(racePred) ? racePred[racePred.length - 1] : racePred;
        latest.metric.race_predict_5k_sec = pickNumDeep(rp, ["time5K", "raceTime5K", "fiveK"]);
        latest.metric.race_predict_10k_sec = pickNumDeep(rp, ["time10K", "raceTime10K", "tenK"]);
        latest.metric.race_predict_half_sec = pickNumDeep(rp, [
          "timeHalfMarathon",
          "raceTimeHalfMarathon",
          "halfMarathon",
        ]);
        latest.metric.race_predict_marathon_sec = pickNumDeep(rp, ["timeMarathon", "raceTimeMarathon", "marathon"]);
      }
    }
    // FIX: endurance & hill score require a `calendarDate` QUERY param (same shape as
    // python-garminconnect's get_endurance_score / get_hill_score single-day form).
    // The old paramless calls returned nothing. Scores can nest under a DTO, so search
    // the tree (overallScore is the headline value, ahead of any sub-component).
    if (endur) latest.metric.endurance_score = pickNumDeep(endur, ["overallScore", "enduranceScore", "score", "avg"]);
    if (hill) latest.metric.hill_score = pickNumDeep(hill, ["overallScore", "hillScore", "score", "strengthScore"]);
  }

  // A sync is one recovery boundary, not N per-row review candidates. The caller
  // compares the before/after current state and may emit one material transition
  // after the batch — and the batch writer likewise bumps the training-data version
  // and asks the day-read question ONCE for the whole pass instead of once per day.
  const metrics = rows.map(({ metric }) => metric);
  stopIfAbandoned(signal);
  upsertGarminDailyMetrics(metrics, sourceId, { emitEvent: false });
  return rows.length;
}

function metricByDate(rows: { iso: string; metric: GarminDailyMetricInput }[], iso: string) {
  return rows.find((row) => row.iso === iso)?.metric ?? null;
}

/** Proprietary Connect endpoints the Personal API 404s. The gap-fill never outlives this. */
const GARMIN_GAP_FILL_DEADLINE_MS = 25_000;

function withGapFillDeadline<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error("Garmin proprietary gap-fill timed out")), GARMIN_GAP_FILL_DEADLINE_MS);
  timer.unref?.();
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return new Promise<T>((resolve, reject) => {
    const fail = () => reject(ctrl.signal.reason ?? new Error("Garmin proprietary gap-fill timed out"));
    if (ctrl.signal.aborted) fail();
    else ctrl.signal.addEventListener("abort", fail, { once: true });
    work.then(resolve, reject);
  }).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  });
}

/**
 * Best-effort fill of the five Garmin-proprietary daily metrics the Personal API does
 * not serve. Any login, MFA, Cloudflare or timeout failure is logged and swallowed —
 * the Personal API sync has already read what it can.
 */
async function gapFillProprietaryGarminMetrics(
  rows: { iso: string; metric: GarminDailyMetricInput }[],
  signal?: AbortSignal
): Promise<void> {
  if (!rows.length) return;
  let legacyClient: any = null;
  const fill = async () => {
    legacyClient = hybridGapFillForTests ? await hybridGapFillForTests() : await makeClient();
    stopIfAbandoned(signal);
    const displayName = await getDisplayName(legacyClient, []);
    const recent = rows.slice(-Math.min(rows.length, 3));
    for (const row of recent) {
      stopIfAbandoned(signal);
      const tr = await rawGet(legacyClient, `/metrics-service/metrics/trainingreadiness/${row.iso}`);
      if (tr) {
        foldReadiness(tr, row.metric);
        row.metric.raw = { ...((row.metric.raw as any) || {}), trainingReadiness: tr };
      }
    }
    const latest = rows[rows.length - 1];
    const [status, racePred, endur, hill] = await Promise.all([
      rawGet(legacyClient, `/metrics-service/metrics/trainingstatus/aggregated/${latest.iso}`),
      displayName
        ? rawGet(legacyClient, `/metrics-service/metrics/racepredictions/latest/${displayName}`)
        : null,
      rawGet(legacyClient, `/metrics-service/metrics/endurancescore?calendarDate=${latest.iso}`),
      rawGet(legacyClient, `/metrics-service/metrics/hillscore?calendarDate=${latest.iso}`),
    ]);
    if (status) {
      const ts = extractTrainingStatus(status);
      latest.metric.training_status = ts.training_status;
      latest.metric.acute_load = ts.acute_load;
      latest.metric.training_load_balance = ts.training_load_balance;
    }
    if (displayName && racePred) {
      const rp = Array.isArray(racePred) ? racePred[racePred.length - 1] : racePred;
      latest.metric.race_predict_5k_sec = pickNumDeep(rp, ["time5K", "raceTime5K", "fiveK"]);
      latest.metric.race_predict_10k_sec = pickNumDeep(rp, ["time10K", "raceTime10K", "tenK"]);
      latest.metric.race_predict_half_sec = pickNumDeep(rp, ["timeHalfMarathon", "raceTimeHalfMarathon", "halfMarathon"]);
      latest.metric.race_predict_marathon_sec = pickNumDeep(rp, ["timeMarathon", "raceTimeMarathon", "marathon"]);
    }
    if (endur) latest.metric.endurance_score = pickNumDeep(endur, ["overallScore", "enduranceScore", "score", "avg"]);
    if (hill) latest.metric.hill_score = pickNumDeep(hill, ["overallScore", "hillScore", "score", "strengthScore"]);
    if (SKIN_TEMP_ENABLED) {
      const skin = await rawGet(
        legacyClient,
        `/wellness-service/wellness/daily/skinTemperature?startDate=${latest.iso}&endDate=${latest.iso}`,
        { quietStatuses: [403, 404, 410] }
      );
      if (skin) {
        latest.metric.skin_temp_dev_c = pickNumDeep(skin, [
          "avgDeviation",
          "deviation",
          "sleepTemperatureDeviation",
          "temperatureDeviation",
          "avgDeviationSleep",
        ]);
      }
    }
  };
  try {
    await withGapFillDeadline(fill(), signal);
  } catch (e: any) {
    log.warn(`[garmin] proprietary gap-fill skipped: ${e?.message ?? e}`);
  } finally {
    persistRefreshedGarminToken(legacyClient);
  }
}

async function syncPersonalDailyMetrics(
  client: GarminPersonalApiClient,
  sourceId: number,
  days: number,
  signal?: AbortSignal,
  hrZones?: any
) {
  stopIfAbandoned(signal);
  const dates = Array.from({ length: days }, (_, k) => localDateISO(new Date(Date.now() - (days - 1 - k) * 864e5)));
  const start = dates[0];
  const end = dates[dates.length - 1];
  const rows = dates.map((iso) => ({ iso, metric: { date: iso } as GarminDailyMetricInput }));
  const quiet = async <T>(label: string, read: () => Promise<T>): Promise<T | null> => {
    try {
      return await read();
    } catch (err) {
      log.debug(`[garmin] personal ${label} unavailable`, { error: err });
      return null;
    }
  };

  const [summaries, sleep, hrv, weight, maxmet] = await Promise.all([
    quiet("daily summaries", () => client.getDailySummariesV2(start, end, signal)),
    quiet("sleep", () => client.getDailySleepSummaries(start, end, signal)),
    quiet("hrv", () => client.getDailyHrvSummaries(start, end, signal)),
    quiet("weight", () => client.getWeightRange(start, end, signal)),
    quiet("vo2", () => client.getDailyVo2Max(start, end, signal)),
  ]);
  stopIfAbandoned(signal);

  for (const item of personalList(summaries, "dailySummaries")) {
    const iso = String(item?.calendarDate ?? "");
    const metric = metricByDate(rows, iso);
    if (!metric) continue;
    foldPersonalDailySummaryV2(item, metric);
    metric.raw = { ...((metric.raw as any) || {}), summary: item };
  }
  for (const item of personalList(sleep)) {
    const iso = String(item?.calendarDate ?? "");
    const metric = metricByDate(rows, iso);
    if (!metric) continue;
    foldPersonalDailySleep(item, metric);
    metric.raw = { ...((metric.raw as any) || {}), sleep: item };
  }
  // Sleep is the base layer for the unofficial path; v2 summaries are the better
  // daytime source and must win where both spoke. Re-apply them after sleep.
  for (const item of personalList(summaries, "dailySummaries")) {
    const metric = metricByDate(rows, String(item?.calendarDate ?? ""));
    if (metric) foldPersonalDailySummaryV2(item, metric);
  }
  for (const item of personalList(hrv, "hrvSummaries")) {
    const iso = String(item?.calendarDate ?? "");
    const metric = metricByDate(rows, iso);
    if (!metric) continue;
    foldPersonalHrvSummary(item, metric);
    metric.raw = { ...((metric.raw as any) || {}), hrv: item };
  }
  for (const row of rows) foldPersonalWeightRange(weight, row.iso, row.metric);
  for (const item of personalList(maxmet)) {
    const iso = String(item?.generic?.calendarDate ?? item?.cycling?.calendarDate ?? item?.calendarDate ?? "");
    const metric = metricByDate(rows, iso);
    if (!metric) continue;
    const fit = extractGarminFitnessMetrics(item);
    if (fit.vo2max != null) metric.vo2max = fit.vo2max;
    if (fit.vo2max_cycling != null) metric.vo2max_cycling = fit.vo2max_cycling;
  }

  const latest = rows[rows.length - 1];
  if (latest) {
    const [age, hr] = await Promise.all([
      quiet("fitness age", () => client.getFitnessAge(latest.iso, signal)),
      quiet("heart rate", () => client.getDailyHeartRate(latest.iso, signal)),
    ]);
    if (age) {
      const v = pickNum(age, ["fitnessAge", "biologicalAge", "achievableFitnessAge"]);
      if (v != null && v >= 10 && v <= 100) latest.metric.fitness_age = Math.round(v);
    }
    const weekHr = asNum(hr?.lastSevenDaysAvgRestingHeartRate);
    if (weekHr != null) latest.metric.hr_7d_avg = weekHr;
  }

  for (const row of rows) {
    if (!cairnShellsOn(row.iso).length) continue;
    stopIfAbandoned(signal);
    const summary = await quiet(`daily summary ${row.iso}`, () => client.getDailySummary(row.iso, signal));
    if (!summary) continue;
    foldCairnShellEnergy(summary, row.metric);
    row.metric.raw = { ...((row.metric.raw as any) || {}), shellSummary: summary };
  }

  // Legacy login, when it is also configured, fills the proprietary scores the
  // Personal API does not serve. A failure here never fails the pass.
  if (getGarminCredentials().configured) await gapFillProprietaryGarminMetrics(rows, signal);
  for (const row of rows) attachDailyTelemetry(row.metric, hrZones);
  const metrics = rows.map(({ metric }) => metric).filter((metric) => Object.keys(metric).length > 1);
  stopIfAbandoned(signal);
  upsertGarminDailyMetrics(metrics, sourceId, { emitEvent: false });
  return metrics.length;
}

export function materialGarminRecoveryTransition(before: any, after: any): string | null {
  const b = before?.recovery ?? before ?? {};
  const a = after?.recovery ?? after ?? {};
  const bq = b?.quality?.training_readiness ?? before?.quality?.training_readiness;
  const aq = a?.quality?.training_readiness ?? after?.quality?.training_readiness;
  const br = asNum(b.training_readiness);
  const ar = asNum(a.training_readiness);
  const beforeFresh = bq?.freshness === "fresh";
  const afterFresh = aq?.freshness === "fresh";
  if (
    ar != null &&
    afterFresh &&
    ar < 35 &&
    (br == null || !beforeFresh)
  ) {
    return `fresh readiness is low (${Math.round(ar)})`;
  }
  if (br != null && ar != null && beforeFresh && afterFresh && (br < 35) !== (ar < 35)) {
    return ar < 35
      ? `fresh readiness crossed low (${Math.round(ar)})`
      : `fresh readiness recovered above low (${Math.round(ar)})`;
  }
  const bs = String(b.training_status ?? "").trim();
  const as = String(a.training_status ?? "").trim();
  // First sync should stay quiet for ordinary/benign states. These statuses are
  // the conservative subset that can reasonably change today's recovery bias.
  const materialFirstStatuses = ["DETRAINING", "OVERREACHING", "STRAINED", "UNPRODUCTIVE"];
  const canonicalStatus = as.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/_\d+$/, "");
  if (!bs && as && materialFirstStatuses.includes(canonicalStatus)) return `training status is ${as}`;
  if (bs && as && bs !== as) return `training status changed from ${bs} to ${as}`;
  return null;
}

export function emitMaterialGarminRecoveryTransition(
  before: any,
  after: any,
  sourceId: string | number,
  date = localDateISO()
): string | null {
  const reason = materialGarminRecoveryTransition(before, after);
  if (!reason) return null;
  emitBrainEvent({
    kind: "recovery_metrics_changed",
    domain: "recovery",
    date,
    entity_id: sourceId,
    subject_key: "garmin:material-recovery",
    reason,
    material: true,
  });
  return reason;
}

// Per-activity HR time-in-zone breakdown (one call each, bounded by HR_ZONE_LIMIT).
async function fetchHrZones(client: any, activityId: string | number): Promise<any[] | null> {
  const data = await rawGet(client, `/activity-service/activity/${activityId}/hrTimeInZones`);
  if (!Array.isArray(data) || !data.length) return null;
  return data
    .map((z: any) => ({
      zone: asNum(z?.zoneNumber),
      secs: asNum(z?.secsInZone),
      low_hr: asNum(z?.zoneLowBoundary),
    }))
    .filter((z) => z.zone != null);
}

// The per-lap list for one activity (bounded by LAPS_LIMIT): each lap's time,
// distance, heart rate, pace, grade-adjusted pace, climb and cadence. The TYPED list
// first — it labels warm-up / work / recovery; the plain list labels every workout lap
// "INTERVAL" (verified live), so it is the fallback for a run the typed list has no
// lap entries for.
async function fetchLaps(client: any, activityId: string | number) {
  const typed = normalizeGarminLaps(await rawGet(client, `/activity-service/activity/${activityId}/typedsplits`));
  if (typed) return typed;
  return normalizeGarminLaps(await rawGet(client, `/activity-service/activity/${activityId}/splits`));
}

// Detected strength exercise sets for one activity (one call each, bounded by
// STRENGTH_LIMIT). Garmin records each set as ACTIVE/REST with a detected
// exercise category (e.g. "BENCH_PRESS"), rep count, weight (grams) and duration.
// We keep only ACTIVE sets and normalize weight to kg. Null-safe / best-effort.
async function fetchExerciseSets(client: any, activityId: string | number): Promise<any[] | null> {
  const data = await rawGet(client, `/activity-service/activity/${activityId}/exerciseSets`);
  const raw = Array.isArray(data?.exerciseSets) ? data.exerciseSets : Array.isArray(data) ? data : null;
  if (!raw || !raw.length) return null;
  const sets = raw
    .filter((s: any) => String(s?.setType ?? "").toUpperCase() !== "REST")
    .map((s: any) => {
      const ex = Array.isArray(s?.exercises) ? s.exercises[0] : null;
      const grams = asNum(s?.weight);
      return {
        category: pickStr(ex, ["category"]),
        name: pickStr(ex, ["name"]),
        reps: asNum(s?.repetitionCount),
        weight_kg: grams == null ? null : round1(grams / 1000),
        duration_sec: asNum(s?.duration),
        set_type: pickStr(s, ["setType"]),
      };
    })
    .filter((s: any) => s.category || s.name || s.reps != null || s.duration_sec != null);
  return sets.length ? sets : null;
}

export type GarminSyncOptions = { days?: number; limit?: number; daily?: boolean };
export type GarminSyncWindow = { days: number; limit: number; daily: boolean };
export type GarminSyncResult =
  | { ok: true; source_id: number; days: number; activities: number; daily_metrics: number }
  | { ok: false; source_id: number; error: string };

function boundedSyncCount(value: unknown, fallback: unknown, max: number): number {
  const n = Number(value ?? fallback);
  const fallbackN = Number(fallback);
  const picked = Number.isFinite(n) ? n : Number.isFinite(fallbackN) ? fallbackN : max;
  return Math.max(1, Math.min(max, Math.trunc(picked)));
}

/**
 * The window a sync actually covers, from whatever a caller passed (a REST body, an
 * MCP call, nothing at all). Two calls that resolve to the same window are the same
 * sync, which is what lets a second one join the first instead of running again.
 */
export function garminSyncWindow(options: GarminSyncOptions | null | undefined = {}): GarminSyncWindow {
  const o = options ?? {};
  return {
    days: boundedSyncCount(o.days, process.env.GARMIN_SYNC_DAYS ?? 30, 180),
    limit: boundedSyncCount(o.limit, process.env.GARMIN_SYNC_LIMIT ?? 100, 200),
    daily: o.daily !== false,
  };
}

/**
 * The longest one pass may run. A pass measured 15 s typical and 53 s at worst, and
 * garmin-connect sets no timeout of its own, so a connection that stalls mid-response
 * would otherwise hold the single-flight below — and with it every later sync, the
 * scheduler's included — until a restart.
 */
export const GARMIN_SYNC_DEADLINE_MS = 4 * 60_000;

/** Why a pass was given up on: it ran past the deadline, or its caller stopped it. */
export class GarminSyncAbandonedError extends Error {
  readonly code: "timed_out" | "canceled";
  constructor(code: "timed_out" | "canceled") {
    super(code === "timed_out" ? "Garmin sync timed out" : "Garmin sync canceled");
    this.name = "GarminSyncAbandonedError";
    this.code = code;
  }
}

/** Between steps: a pass that has been given up on stops before its next write. */
function stopIfAbandoned(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason ?? new GarminSyncAbandonedError("canceled");
}

type GarminSyncPass = (window: GarminSyncWindow, signal: AbortSignal) => Promise<GarminSyncResult>;
type PendingSync = {
  promise: Promise<GarminSyncResult>;
  abandon: (code: "timed_out" | "canceled") => void;
};

// One sync at a time, process-wide. The scheduler's 6-hourly pass, a "Sync now" tap,
// a second tap, the Settings button and MCP sync_garmin all reach syncGarmin, and two
// passes at once fetch everything twice and interleave the same upserts. A call for a
// window that is already queued or running JOINS that pass and gets its result; a
// different window waits for the running pass to finish, then runs.
//
// A pass that outlives GARMIN_SYNC_DEADLINE_MS, or whose caller stops it, is ABANDONED:
// everyone waiting on it gets a GarminSyncAbandonedError, its entry leaves the map and
// the chain moves on, so the next call starts a fresh pass. The abandoned pass's own
// promise is left to finish on its own; it sees its signal at the next step and stops
// before writing anything more, and whatever it wrote before that is an idempotent
// upsert. It can never touch a newer pass's entry: removal is by identity.
const pendingSyncs = new Map<string, PendingSync>();
let syncChain: Promise<unknown> = Promise.resolve();
let syncPassForTests: GarminSyncPass | null = null;
let syncDeadlineMs = GARMIN_SYNC_DEADLINE_MS;

/**
 * Replace the network pass with a fake (the suite is offline), and optionally the
 * deadline. The single-flight, the deadline and the snapshot scope around the pass
 * stay real, so tests drive exactly what callers see. Pass null to restore both.
 */
export function setGarminSyncPassForTests(pass: GarminSyncPass | null, opts: { deadlineMs?: number } = {}): void {
  syncPassForTests = pass;
  syncDeadlineMs = pass && opts.deadlineMs != null ? opts.deadlineMs : GARMIN_SYNC_DEADLINE_MS;
}

function startSyncPass(key: string, window: GarminSyncWindow): PendingSync {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbandoned: (error: GarminSyncAbandonedError) => void = () => {};
  const abandoned = new Promise<never>((_, reject) => {
    rejectAbandoned = reject;
  });
  let settled = false;
  const abandon = (code: "timed_out" | "canceled") => {
    if (settled || controller.signal.aborted) return;
    const error = new GarminSyncAbandonedError(code);
    controller.abort(error);
    if (code === "timed_out") {
      log.warn(`[garmin] sync gave up after ${Math.round(syncDeadlineMs / 1000)}s`);
      try {
        setGarminSyncStatus("failed: timed out");
      } catch {
        /* the status line is a courtesy; the caller still gets the failure */
      }
    }
    rejectAbandoned(error);
  };
  const pass = syncChain.then(() => {
    stopIfAbandoned(controller.signal); // stopped while it was still waiting its turn
    timer = setTimeout(() => abandon("timed_out"), syncDeadlineMs);
    timer.unref?.();
    return runWithFreshBrainSnapshot(() => (syncPassForTests ?? syncGarminPass)(window, controller.signal));
  });
  // An abandoned pass finishing (or failing) later is nobody's answer any more.
  pass.catch(() => {});
  const entry: PendingSync = { abandon, promise: undefined as unknown as Promise<GarminSyncResult> };
  entry.promise = Promise.race([pass, abandoned]).finally(() => {
    settled = true;
    clearTimeout(timer);
    if (pendingSyncs.get(key) === entry) pendingSyncs.delete(key);
  });
  pendingSyncs.set(key, entry);
  // The chain only orders passes; one that threw or was abandoned must not stop the next.
  syncChain = entry.promise.catch(() => {});
  return entry;
}

/**
 * One sync pass, under ONE brain-signal snapshot.
 *
 * A sync is a burst of writes that each ask the brain the same questions back:
 * every activity upsert and every daily-metric batch reaches the guarded day-read
 * invalidation, which rebuilds program state / training signals / the recovery
 * window to compare fingerprints. Inside an HTTP request that work is already
 * memoized per request (server.ts wraps every route in `runWithBrainSnapshot`), but
 * the SCHEDULER tick has no such scope, so on the Pi — where the sync actually runs —
 * `brainSignal` was a pass-through and each of those rebuilds started from nothing.
 *
 * Scoping the pass gives the background sync exactly the memo the REST route has had
 * all along; it is parity, not a new caching regime. The writers that matter still
 * drop the memoized keys they invalidate (see invalidateDayReadIfDecisionChanged), and
 * the before/after recovery summaries the material-transition check compares are
 * direct calls that were deliberately never memoized — so the transition still fires.
 *
 * The scope is always the pass's OWN. A manual sync now runs as a background job
 * (src/agentJobs.ts), which inherits the async context of the request that queued it
 * — and of every job the same drain picks up after it — so joining whatever snapshot
 * happens to be ambient would hand the pass a finished request's memo.
 *
 * Single-flight and the deadline: see `pendingSyncs` above. It rejects with a
 * GarminSyncAbandonedError when the pass ran out of time or `signal` (the caller's
 * Stop) fired; a Stop abandons the shared pass for everyone waiting on it, since a
 * pass nobody can stop is exactly what holds every later sync.
 */
export function syncGarmin(
  options: GarminSyncOptions = {},
  opts: { signal?: AbortSignal } = {}
): Promise<GarminSyncResult> {
  const window = garminSyncWindow(options);
  const key = `${window.days}:${window.limit}:${window.daily ? 1 : 0}`;
  const entry = pendingSyncs.get(key) ?? startSyncPass(key, window);
  const signal = opts.signal;
  if (signal) {
    if (signal.aborted) entry.abandon("canceled");
    else {
      const stop = () => entry.abandon("canceled");
      signal.addEventListener("abort", stop, { once: true });
      entry.promise.then(
        () => signal.removeEventListener("abort", stop),
        () => signal.removeEventListener("abort", stop)
      );
    }
  }
  return entry.promise;
}

// ---- The light arrival check -------------------------------------------------------
// The full pass runs every six hours, so a run finished at 07:10 could wait until the
// next pass to show up. The light check is the cheap question in between: ONE list call
// for the newest few activities. Only when that list names an activity Cairn has not
// stored (or one of today's whose duration/distance moved — a watch that synced a
// partial recording first) does it run a SMALL pass over the last two days, through the
// same single-flight as every other sync. Otherwise it writes nothing at all.
//
// Two callers share one clock: the scheduler (every GARMIN_LIGHT_CHECK_MINUTES in the
// owner's waking hours) and the PWA coming to the foreground (POST /api/garmin/check,
// at most once per GARMIN_LIGHT_FOREGROUND_MIN_MS whatever the client does). The
// connector has no rate-limit handling of its own, so a check that throws — or a small
// pass that fails — backs the light check off for an hour; the full pass is untouched.

/** How many of the newest activities the list call asks for. */
export const GARMIN_LIGHT_LIST_COUNT = 5;
/** The small pass a light check runs when it finds news: two days, daily metrics included. */
export const GARMIN_LIGHT_SYNC_WINDOW: GarminSyncOptions = { days: 2, limit: 10, daily: true };
/** The foreground trigger's server-side floor between checks. */
export const GARMIN_LIGHT_FOREGROUND_MIN_MS = 5 * 60_000;
/** After a check that threw (or a small pass that failed), the light check rests this long. */
export const GARMIN_LIGHT_BACKOFF_MS = 60 * 60_000;
/** The list call gets this long; garmin-connect sets no timeout of its own. */
const GARMIN_LIGHT_LIST_DEADLINE_MS = 60_000;
/** Below this a duration/distance difference is float noise, not a revised recording. */
const GARMIN_LIGHT_TOLERANCE = 0.05;

export type GarminLightCheckResult = {
  /** True when the list call was actually made. */
  checked: boolean;
  /** Why no check was made: not configured, too soon, resting after a failure, or a sync is already running. */
  skipped?: "not_configured" | "recent" | "backoff" | "sync_running";
  /** What the list showed that the store lacks, or null when there was nothing new. */
  news?: string | null;
  /** The small pass's result, when one ran. */
  result?: GarminSyncResult;
  error?: string;
};

let lightLastCheckAt = 0;
let lightBackoffUntil = 0;
let lightInFlight: Promise<GarminLightCheckResult> | null = null;

/** Forget the light check's clock and backoff (tests; nothing else needs it). */
export function resetGarminLightCheckForTests(): void {
  lightLastCheckAt = 0;
  lightBackoffUntil = 0;
  lightInFlight = null;
}

function lightDiffers(incoming: number | null | undefined, stored: number | null | undefined): boolean {
  // An incoming null is "no information" — the upsert would keep the stored value.
  if (incoming == null) return false;
  if (stored == null) return true;
  return Math.abs(Number(incoming) - Number(stored)) > GARMIN_LIGHT_TOLERANCE;
}

/**
 * What a fresh activity list says Cairn is missing, or null when it says nothing new.
 * Only activities the small pass would actually store count (dated inside its window):
 * a late upload from last week is left to the full pass, or every check would re-run a
 * pass that never stores it.
 */
export function garminLightCheckNews(rows: any[], today = localDateISO()): string | null {
  const since = isoDaysAgo(Number(GARMIN_LIGHT_SYNC_WINDOW.days));
  const inputs = (Array.isArray(rows) ? rows : [])
    .map((row) => {
      try {
        return garminActivityInput(row);
      } catch {
        return null;
      }
    })
    .filter((input): input is GarminActivityInput => !!input && !!input.external_id && input.external_id !== "undefined")
    .filter((input) => !input.date || input.date >= since);
  if (!inputs.length) return null;
  const stored = garminStoredActivityBriefs(inputs.map((input) => String(input.external_id)));
  for (const input of inputs) {
    const have = stored.get(String(input.external_id));
    if (!have) return `new activity ${input.external_id}`;
    const isToday = input.date === today || have.date === today;
    if (
      isToday &&
      (lightDiffers(input.duration_min, have.duration_min) || lightDiffers(input.distance_km, have.distance_km))
    ) {
      return `activity ${input.external_id} changed`;
    }
  }
  return null;
}

function withLightDeadline<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Garmin activity list timed out")), GARMIN_LIGHT_LIST_DEADLINE_MS);
    timer.unref?.();
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

async function enrichPersonalActivity(
  client: GarminPersonalApiClient,
  activityId: string,
  flags: { detail: boolean; zones: boolean; laps: boolean; sets: boolean; telemetry?: boolean },
  floors: number[] | null,
  signal?: AbortSignal
) {
  const needFit = flags.zones || flags.laps || flags.sets || !!flags.telemetry;
  const [detailPayload, zip] = await Promise.all([
    flags.detail
      ? client.getActivity(activityId, signal).catch((err) => {
          log.debug("[garmin] personal activity detail unavailable", { activityId, error: err });
          return null;
        })
      : null,
    needFit
      ? client.downloadActivityZip(activityId, signal).catch((err) => {
          log.debug("[garmin] personal activity file unavailable", { activityId, error: err });
          return null;
        })
      : null,
  ]);
  let detail = detailPayload ? activityDetailFromPayload(detailPayload) : null;
  let zones: { zone: number | null; secs: number | null; low_hr: number | null }[] | null = null;
  let laps: any = null;
  let sets: any = null;
  let telemetry: any = null;
  if (zip && Buffer.isBuffer(zip)) {
    const fitBuf = await extractFitFromZip(zip);
    if (fitBuf) {
      const fit = parseFitActivity(fitBuf, flags.zones ? floors : null);
      if (flags.zones && fit.hrZones?.length) {
        zones = fit.hrZones.map((z) => ({ zone: z.zoneNumber, secs: z.secsInZone, low_hr: z.zoneLowBoundary }));
      }
      if (fit.laps.length && (flags.laps || !garminLapsStored(activityId))) laps = fit.laps;
      if (flags.sets && fit.exerciseSets?.length) sets = fit.exerciseSets;
      if (fit.telemetry) telemetry = fit.telemetry;
      const merged = {
        training_load: detail?.training_load ?? null,
        avg_ground_contact_ms: detail?.avg_ground_contact_ms ?? fit.avg_ground_contact_ms,
        avg_vertical_osc_cm: detail?.avg_vertical_osc_cm ?? fit.avg_vertical_osc_cm,
        avg_vertical_ratio: detail?.avg_vertical_ratio ?? fit.avg_vertical_ratio,
      };
      if (
        merged.training_load != null ||
        merged.avg_ground_contact_ms != null ||
        merged.avg_vertical_osc_cm != null ||
        merged.avg_vertical_ratio != null
      ) {
        detail = merged;
      }
    }
  }
  return [detail, zones, laps, sets, telemetry] as const;
}

async function runGarminLightCheck(): Promise<GarminLightCheckResult> {
  try {
    let rows: any;
    if (usePersonalApi()) {
      const client = personalApiClient();
      rows = personalList(await withLightDeadline(client.searchActivities(0, GARMIN_LIGHT_LIST_COUNT)));
    } else {
      const client = await makeClient();
      try {
        rows = await withLightDeadline(Promise.resolve(client.getActivities(0, GARMIN_LIGHT_LIST_COUNT)));
      } finally {
        // A stale stored token is refreshed by the library inside that call; keep the
        // refreshed one, or the next check pays the same 401 + two auth calls again.
        persistRefreshedGarminToken(client);
      }
    }
    const news = garminLightCheckNews(rows || []);
    if (!news) return { checked: true, news: null };
    log.info(`[garmin] light check: ${news}; running a two-day pass.`);
    const result = await syncGarmin(GARMIN_LIGHT_SYNC_WINDOW);
    if (!result.ok) lightBackoffUntil = Date.now() + GARMIN_LIGHT_BACKOFF_MS;
    return { checked: true, news, result };
  } catch (e: any) {
    lightBackoffUntil = Date.now() + GARMIN_LIGHT_BACKOFF_MS;
    const error = e?.message ?? String(e);
    log.warn(`[garmin] light check failed; resting it for an hour: ${error}`);
    return { checked: true, error };
  }
}

/**
 * Ask the light arrival question, unless it was asked within `minIntervalMs`, is
 * resting after a failure, or a sync is already running. A call while a check is in
 * flight joins it. Never throws.
 */
export function requestGarminLightCheck(opts: { minIntervalMs: number }): Promise<GarminLightCheckResult> {
  if (lightInFlight) return lightInFlight;
  if (!clientFactoryForTests && !isGarminConfigured()) return Promise.resolve({ checked: false, skipped: "not_configured" });
  const now = Date.now();
  if (now < lightBackoffUntil) return Promise.resolve({ checked: false, skipped: "backoff" });
  if (now - lightLastCheckAt < Math.max(0, opts.minIntervalMs)) return Promise.resolve({ checked: false, skipped: "recent" });
  if (pendingSyncs.size > 0) return Promise.resolve({ checked: false, skipped: "sync_running" });
  lightLastCheckAt = now;
  const run = runGarminLightCheck().finally(() => {
    if (lightInFlight === run) lightInFlight = null;
  });
  lightInFlight = run;
  return run;
}

async function syncGarminPass(window: GarminSyncWindow, signal?: AbortSignal): Promise<GarminSyncResult> {
  const { days, limit } = window;
  // A configured Personal API key is the read path. A test's fake client still drives
  // the unofficial pass, and email/password remains the path for everyone else —
  // including strength write-back, which this read transport does not perform.
  const personal = usePersonalApi();
  // Legacy email/password beside a Personal API key is hybrid: official reads stay
  // primary, and a best-effort gap-fill asks the proprietary endpoints the Personal
  // API 404s. A test's unofficial client (clientFactoryForTests) never takes this path.
  const hasLegacy = personal && getGarminCredentials().configured;
  const sourceMode = personal ? (hasLegacy ? "hybrid" : "personal_api") : "unofficial";
  // Ensures the source row exists (a new one starts "not_configured") WITHOUT stating a
  // connection state: a pass on a healthy connector used to stamp "not_configured" and
  // then "connected" again on every run, two writes that each moved the response
  // freshness key for nothing. The state is stated below once the client is known.
  const source = upsertGarminSource({
    label: garminSourceLabel(),
    mode: sourceMode,
  }) as any;
  try {
    const client = personal ? personalApiClient() : await makeClient();
    stopIfAbandoned(signal);
    upsertGarminSource({ label: source.label, mode: sourceMode, auth_status: "connected" });
    const since = isoDaysAgo(days);
    const listedAt = new Date().toISOString();
    let rows: any;
    try {
      rows = personal
        ? personalList(await (client as GarminPersonalApiClient).searchActivities(0, limit, signal))
        : await client.getActivities(0, limit);
    } finally {
      // The first call is where a stale stored token gets refreshed: keep it.
      if (!personal) persistRefreshedGarminToken(client);
    }
    stopIfAbandoned(signal);
    let activities = 0;
    let zoneFetches = 0;
    let strengthFetches = 0;
    let detailFetches = 0;
    let lapFetches = 0;
    let telemetryFetches = 0;
    const strengthIds: number[] = [];
    // Runs landed by THIS sync — the calibration reader below looks only at them,
    // so a 200-activity backfill doesn't re-read the whole history every pass.
    const runIds: number[] = [];
    // One deferral for the whole activity pass. A sync writes dozens of efforts onto a
    // handful of days, and each write used to pay its own guarded day-read rebuild —
    // the single biggest cost in a pass that measured 19 s typical and 53 s worst. The
    // daily-metric side has batched for exactly this reason since it was written; this
    // is the same batching for the activity side. Flushed once, after the strength
    // reconcile, so the surviving compare reads the pass's FINAL state.
    const defer = newGarminSyncDeferral();
    let personalFloors: number[] | null = null;
    let personalZonePayload: any = null;
    if (personal) {
      try {
        personalZonePayload = await (client as GarminPersonalApiClient).getHeartRateZones(signal);
        personalFloors = personalHrZoneFloors(personalZonePayload);
      } catch (err) {
        log.debug("[garmin] personal heart-rate zones unavailable", { error: err });
      }
    }
    let oldestListed = "9999";
    for (const row of rows || []) {
      const input = garminActivityInput(row);
      if (input.date && input.date < oldestListed) oldestListed = input.date;
      if (input.date && input.date < since) continue;
      const strength = isStrengthGarminType(sourceType(row));
      // A FINISHED activity (dated before yesterday) already stored WITH a field never
      // gets that field fetched again: detail / HR zones / exercise sets of a closed
      // activity do not move, and the upsert keeps a stored value when the input omits
      // it. Today's and yesterday's activities (possibly still syncing from the watch,
      // or just edited) are always re-fetched. Skips do not spend the bounded budgets.
      const stored = input.date && input.date < isoDaysAgo(1) ? garminStoredFetchState(input.external_id) : null;
      // Per-activity detail (bounded): training load + running dynamics. The list
      // payload omits both; activityTrainingLoad lives in the detail's summaryDTO.
      const wantsDetail = detailFetches < DETAIL_LIMIT && !stored?.detail;
      // Enrich the most recent activities with HR-time-in-zone (bounded calls).
      const wantsZones = zoneFetches < HR_ZONE_LIMIT && !stored?.zones;
      // Per-lap detail for recent endurance activities that HAVE laps (bounded,
      // and skipped once stored — a saved activity's laps never change).
      const wantsLaps = !strength && Number(input.lap_count ?? 0) > 1;
      const fetchLapsNow = wantsLaps && lapFetches < LAPS_LIMIT && !garminLapsStored(input.external_id);
      // Pull detected exercise sets for recent strength activities (bounded calls).
      const wantsSets = strength && strengthFetches < STRENGTH_LIMIT && !stored?.sets;
      // Backfill deep .FIT telemetry on recent endurance activities that predate v136 (bounded calls).
      const wantsTelemetry = personal && !strength && telemetryFetches < HR_ZONE_LIMIT && !stored?.fitTelemetry;
      if (wantsDetail) detailFetches++;
      if (wantsZones) zoneFetches++;
      if (fetchLapsNow) lapFetches++;
      if (wantsSets) strengthFetches++;
      if (wantsTelemetry) telemetryFetches++;
      // The independent calls for one activity go out together (at most three: detail,
      // zones, and laps OR sets); each only fills its own fields of `input`.
      const [detail, zones, laps, sets, telemetry] = personal
        ? await enrichPersonalActivity(
            client as GarminPersonalApiClient,
            String(input.external_id),
            { detail: wantsDetail, zones: wantsZones, laps: fetchLapsNow, sets: wantsSets, telemetry: wantsTelemetry },
            personalFloors,
            signal
          )
        : [
            ...(await Promise.all([
              wantsDetail ? fetchActivityDetail(client, input.external_id) : null,
              wantsZones ? fetchHrZones(client, input.external_id) : null,
              fetchLapsNow ? fetchLaps(client, input.external_id) : null,
              wantsSets ? fetchExerciseSets(client, input.external_id) : null,
            ])),
            null,
          ];
      stopIfAbandoned(signal);
      if (detail) {
        // Fill, never blank: the detail's summaryDTO answered null for running
        // dynamics the list payload carried, and that null used to be the only
        // value ever written — so ground contact read empty on every run.
        if (detail.training_load != null) input.training_load = detail.training_load;
        input.avg_ground_contact_ms ??= detail.avg_ground_contact_ms;
        input.avg_vertical_osc_cm ??= detail.avg_vertical_osc_cm;
        input.avg_vertical_ratio ??= detail.avg_vertical_ratio;
      }
      if (zones) input.hr_zones = zones;
      if (laps) input.laps = laps;
      if (sets) input.exercise_sets = sets;
      if (telemetry) input.fit_telemetry = telemetry;
      const saved = upsertGarminActivity(input, source.id, { defer }) as any;
      if (strength && saved?.id) strengthIds.push(saved.id);
      if (!strength && saved?.id && /run/i.test(String(saved.type ?? input.type ?? ""))) runIds.push(Number(saved.id));
      activities++;
    }

    // Reconcile each strength activity into the day's Cairn session: deterministic
    // physiology merge now (always), then queue the agentic narrative/extrapolation
    // layer on the serial enrichment queue (no-op when enrichment/agents are off).
    for (const id of strengthIds) {
      try {
        reconcileGarminStrength(id, { defer });
      } catch (e: any) {
        log.warn(`[garmin] reconcile #${id} failed: ${e?.message ?? e}`);
      }
    }
    // Everything the pass deferred, once per touched date.
    flushGarminSyncDeferral(defer);
    // Every activity on these days is stored by now, so a create whose answer was lost is
    // either linked or was never made. A full page may stop short of the window: then only
    // the days after its oldest activity were read whole.
    const fullPage = (rows || []).length >= limit;
    settleUnconfirmedGarminCreates((date) => date >= since && (!fullPage || date > oldestListed), listedAt);
    // Finished Cairn sessions whose work Garmin may not have yet. Cap the lookback
    // at 7 days so enabling the (default-on) toggle does not silently backfill a
    // month of history into the athlete's Garmin calendar. finishSession still
    // exports the session just finished, regardless of age.
    const exportSince = isoDaysAgo(Math.min(7, days));
    // Beyond it go only the sessions a write already failed for.
    const exportIds = getSettings().garmin_export_strength
      ? [...new Set([...sessionsEligibleForGarminExport(exportSince), ...sessionsOwedToGarmin(isoDaysAgo(30))])]
      : [];
    // A strength activity is re-offered to the narrative only while its narrative is
    // still owed or its row actually moved in this pass. Every pass sees the whole
    // 30-day window again, and each re-offer used to be an agent run that rewrote the
    // same sentence; an identical re-sync of an already-read lift costs nothing now.
    const changedIds: ReadonlySet<number> = new Set(defer.written ?? []);
    if (strengthIds.length || exportIds.length) {
      import("./enrich.js")
        .then((m) => {
          m.offerGarminStrengthJobs(strengthIds, changedIds);
          // After the strength reconcile above, so a session that just linked a watch
          // activity is exported against its new target rather than the old one.
          for (const id of exportIds) m.enqueueEnrich("garmin_export", id);
        })
        .catch(() => {});
    }
    const beforeRecovery = window.daily ? getGarminCoachSummary(Math.min(days, 14)) : null;
    const displayName = window.daily && !personal ? await getDisplayName(client, rows || []) : null;
    const dailyCount = Math.min(days, 14);
    const daily = window.daily
      ? personal
        ? await syncPersonalDailyMetrics(
            client as GarminPersonalApiClient,
            source.id,
            dailyCount,
            signal,
            personalZonePayload
          )
        : await syncDailyMetrics(client, source.id, dailyCount, displayName, signal)
      : 0;
    // The last await: past this line the pass only writes synchronously, so a pass
    // given up on never stamps its status over a newer one's.
    stopIfAbandoned(signal);
    if (window.daily) {
      const afterRecovery = getGarminCoachSummary(Math.min(days, 14));
      emitMaterialGarminRecoveryTransition(beforeRecovery, afterRecovery, source.id);
      // A new night moves the week an HRV / resting-HR directive reads, so re-derive the
      // wearable directives HERE rather than at the next daily propagation tick — a week
      // back inside the athlete's own band clears its card on the sync that shows it.
      // Deterministic and scoped to the wearable zones; a lab directive is never touched.
      try {
        deriveWearableDirectives();
      } catch (e: any) {
        log.warn(`[garmin] wearable directive refresh skipped: ${e?.message ?? e}`);
      }
    }
    upsertGarminSource({
      label: source.label,
      mode: sourceMode,
      auth_status: "connected",
      last_sync_at: new Date().toISOString(),
    });
    setGarminSyncStatus(`ok: ${activities} activit${activities === 1 ? "y" : "ies"} · ${daily} daily`);
    // A pass that just read the activity list answers the light check's question too.
    lightLastCheckAt = Date.now();
    // A synced run is where a calibration test physically HAPPENED, so read the
    // freshly landed runs for a test signature (a 30-min threshold effort, a
    // fixed-HR benchmark) before re-deriving the personal HR model — a detected
    // time trial anchors the very threshold the derive is about to compute.
    // Detection is idempotent per activity, so a re-sync stacks nothing, and both
    // steps are deterministic: no agent, no push, nothing the athlete must answer.
    try {
      for (const id of runIds) {
        try {
          detectRunCalibration(id);
        } catch {
          /* a detection is additive — it must never fail a sync */
        }
      }
      deriveHrModel(localDateISO());
    } catch (e: any) {
      log.warn(`[garmin] HR-model refresh skipped: ${e?.message ?? e}`);
    }
    return { ok: true, source_id: source.id, days, activities, daily_metrics: daily };
  } catch (e: any) {
    // Given up on: the caller already has its failure (and the deadline its status
    // line); recording anything now could only overwrite a newer pass's.
    if (signal?.aborted) throw e;
    const msg = e?.message ?? String(e);
    upsertGarminSource({ label: source.label, mode: sourceMode, auth_status: "failed" });
    setGarminSyncStatus(`failed: ${msg}`);
    return { ok: false, source_id: source.id, error: msg };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const daysArg = process.argv.find((x) => x.startsWith("--days="))?.split("=")[1];
  const limitArg = process.argv.find((x) => x.startsWith("--limit="))?.split("=")[1];
  syncGarmin({
    days: daysArg ? Number(daysArg) : undefined,
    limit: limitArg ? Number(limitArg) : undefined,
  })
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
    })
    .catch((e) => {
      console.error(e?.message ?? e);
      process.exitCode = 1;
    });
}
