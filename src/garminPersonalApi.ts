// Official Garmin Connect Personal API read client.
//
// A personal API key (Garmin Connect on the web → Settings → Personal API Key) is
// exchanged for a short-lived bearer JWT. Reads then go to personal.connectapi.garmin.com.
// The key never travels on a GET, and neither the key nor the bearer is logged.
// Strength write-back still uses the unofficial connector (src/garminExport.ts).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const TOKEN_REFRESH_WINDOW_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const TOKEN_FILE = "personal-api-bearer-token.json";

export class GarminPersonalApiError extends Error {
  readonly status: number;
  readonly path: string;
  constructor(status: number, requestPath: string) {
    super(`Garmin Personal API ${status} ${requestPath}`);
    this.name = "GarminPersonalApiError";
    this.status = status;
    this.path = requestPath;
  }
}

export type GarminPersonalFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface GarminPersonalApiClientOptions {
  apiKey: string;
  baseUrl?: string;
  tokenDir?: string;
  fetchImpl?: GarminPersonalFetch;
}

interface CachedBearer {
  token: string;
  exp: number;
}

interface TokenCacheFile {
  v: 1;
  entries: Record<string, CachedBearer>;
}

const memoryBearers = new Map<string, CachedBearer>();

function cacheKey(baseUrl: string, apiKey: string): string {
  return crypto.createHash("sha256").update(`${baseUrl}\0${apiKey}`).digest("hex");
}

/** `exp` (unix seconds) from a JWT payload, or null when the token is not a JWT. */
export function personalApiJwtExp(token: string): number | null {
  const part = String(token ?? "").split(".")[1];
  if (!part) return null;
  try {
    const json = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    const exp = Number(json?.exp);
    return Number.isFinite(exp) ? exp : null;
  } catch {
    return null;
  }
}

function bearerStillGood(entry: CachedBearer | undefined, now = Date.now()): entry is CachedBearer {
  if (!entry?.token || !Number.isFinite(entry.exp)) return false;
  return entry.exp * 1000 - now > TOKEN_REFRESH_WINDOW_MS;
}

function readDiskBearer(file: string, key: string): CachedBearer | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as TokenCacheFile;
    const entry = parsed?.entries?.[key];
    return entry?.token ? { token: String(entry.token), exp: Number(entry.exp) } : null;
  } catch {
    return null;
  }
}

function writeDiskBearer(file: string, key: string, entry: CachedBearer): void {
  let parsed: TokenCacheFile = { v: 1, entries: {} };
  try {
    const existing = JSON.parse(fs.readFileSync(file, "utf8")) as TokenCacheFile;
    if (existing?.entries && typeof existing.entries === "object") parsed = { v: 1, entries: existing.entries };
  } catch {
    /* a missing or unreadable cache is rewritten */
  }
  parsed.entries[key] = entry;
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    /* a volume that rejects chmod still got the mkdir mode */
  }
  const tmp = path.join(dir, `.personal-api-bearer-token.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(parsed), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* the temp file already carried 0600 */
  }
}

function forgetDiskBearer(file: string, key: string): void {
  let parsed: TokenCacheFile | null = null;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8")) as TokenCacheFile;
  } catch {
    return;
  }
  if (!parsed?.entries?.[key]) return;
  delete parsed.entries[key];
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, entries: parsed.entries }), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

function composeSignal(caller: AbortSignal | undefined, ms: number): { signal: AbortSignal; cancel: () => void } {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error("Garmin Personal API timed out")), ms);
  timer.unref?.();
  const onAbort = () => ctrl.abort(caller?.reason);
  if (caller) {
    if (caller.aborted) ctrl.abort(caller.reason);
    else caller.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: ctrl.signal,
    cancel: () => {
      clearTimeout(timer);
      caller?.removeEventListener("abort", onAbort);
    },
  };
}

export class GarminPersonalApiClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly tokenFile: string | null;
  private readonly keyHash: string;
  private readonly fetchImpl: GarminPersonalFetch;

  constructor(options: GarminPersonalApiClientOptions) {
    this.apiKey = String(options.apiKey ?? "").trim();
    this.baseUrl = String(options.baseUrl ?? "https://personal.connectapi.garmin.com")
      .trim()
      .replace(/\/+$/, "");
    this.tokenFile = options.tokenDir ? path.join(options.tokenDir, TOKEN_FILE) : null;
    this.keyHash = cacheKey(this.baseUrl, this.apiKey);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  searchActivities(start = 0, limit = 20, signal?: AbortSignal): Promise<any> {
    return this.getJson(
      `/activitylist-service/activities/search/activities?start=${encodeURIComponent(String(start))}&limit=${encodeURIComponent(String(limit))}`,
      signal
    );
  }

  getActivity(activityId: string | number, signal?: AbortSignal): Promise<any> {
    return this.getJson(`/activity-service/activity/${encodeURIComponent(String(activityId))}`, signal);
  }

  downloadActivityZip(activityId: string | number, signal?: AbortSignal): Promise<Buffer> {
    return this.getBinary(
      `/download-service/files/activity/${encodeURIComponent(String(activityId))}`,
      "application/zip, application/x-zip-compressed, application/octet-stream",
      signal
    );
  }

  getDailySummariesV2(startDate: string, endDate: string, signal?: AbortSignal): Promise<any> {
    return this.getJson(
      `/usersummary-service/v2/dailysummaries?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`,
      signal
    );
  }

  getDailySummary(calendarDate: string, signal?: AbortSignal): Promise<any> {
    return this.getJson(
      `/usersummary-service/usersummary/daily?calendarDate=${encodeURIComponent(calendarDate)}`,
      signal
    );
  }

  getDailySleepSummaries(startDate: string, endDate: string, signal?: AbortSignal): Promise<any> {
    return this.getJson(
      `/sleep-service/sleep/dailySleepSummariesByDate?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`,
      signal
    );
  }

  getDailySleep(calendarDate: string, signal?: AbortSignal): Promise<any> {
    return this.getJson(`/sleep-service/sleep/dailySleep?date=${encodeURIComponent(calendarDate)}`, signal);
  }

  getDailyHrvSummaries(startDate: string, endDate: string, signal?: AbortSignal): Promise<any> {
    return this.getJson(
      `/hrv-service/hrv/daily/${encodeURIComponent(startDate)}/${encodeURIComponent(endDate)}`,
      signal
    );
  }

  getDailyHrv(calendarDate: string, signal?: AbortSignal): Promise<any> {
    return this.getJson(`/hrv-service/hrv/${encodeURIComponent(calendarDate)}`, signal);
  }

  getDailyBodyBattery(startDate: string, endDate: string, signal?: AbortSignal): Promise<any> {
    return this.getJson(
      `/wellness-service/wellness/bodyBattery/reports/daily?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`,
      signal
    );
  }

  getDailyHeartRate(calendarDate: string, signal?: AbortSignal): Promise<any> {
    return this.getJson(
      `/wellness-service/wellness/dailyHeartRate?date=${encodeURIComponent(calendarDate)}`,
      signal
    );
  }

  getDailySpo2(calendarDate: string, signal?: AbortSignal): Promise<any> {
    return this.getJson(
      `/wellness-service/wellness/daily/spo2acclimation/${encodeURIComponent(calendarDate)}`,
      signal
    );
  }

  getWeightRange(startDate: string, endDate: string, signal?: AbortSignal): Promise<any> {
    return this.getJson(
      `/weight-service/weight/range/${encodeURIComponent(startDate)}/${encodeURIComponent(endDate)}?includeAll=true`,
      signal
    );
  }

  getDailyVo2Max(startDate: string, endDate: string, signal?: AbortSignal): Promise<any> {
    return this.getJson(
      `/metrics-service/metrics/maxmet/daily/${encodeURIComponent(startDate)}/${encodeURIComponent(endDate)}`,
      signal
    );
  }

  getFitnessAge(calendarDate: string, signal?: AbortSignal): Promise<any> {
    return this.getJson(`/fitnessage-service/fitnessage/v2/${encodeURIComponent(calendarDate)}`, signal);
  }

  getHeartRateZones(signal?: AbortSignal): Promise<any> {
    return this.getJson("/biometric-service/heartRateZones/v2", signal);
  }

  private url(requestPath: string): string {
    return `${this.baseUrl}${requestPath.startsWith("/") ? requestPath : `/${requestPath}`}`;
  }

  private cachedBearer(): CachedBearer | null {
    const mem = memoryBearers.get(this.keyHash);
    if (bearerStillGood(mem)) return mem;
    if (!this.tokenFile) return null;
    const disk = readDiskBearer(this.tokenFile, this.keyHash);
    if (bearerStillGood(disk ?? undefined)) {
      memoryBearers.set(this.keyHash, disk as CachedBearer);
      return disk;
    }
    return null;
  }

  private remember(token: string, exp: number): void {
    const entry = { token, exp };
    memoryBearers.set(this.keyHash, entry);
    if (!this.tokenFile || !Number.isFinite(exp)) return;
    try {
      writeDiskBearer(this.tokenFile, this.keyHash, entry);
    } catch {
      /* memory still serves this process */
    }
  }

  private forgetBearer(): void {
    memoryBearers.delete(this.keyHash);
    if (!this.tokenFile) return;
    try {
      forgetDiskBearer(this.tokenFile, this.keyHash);
    } catch {
      /* the next exchange overwrites the entry */
    }
  }

  private async request(url: string, init: RequestInit, caller?: AbortSignal): Promise<Response> {
    const { signal, cancel } = composeSignal(caller, REQUEST_TIMEOUT_MS);
    try {
      return await this.fetchImpl(url, { ...init, signal });
    } finally {
      cancel();
    }
  }

  private async bearer(caller?: AbortSignal, force = false): Promise<string> {
    if (!this.apiKey) throw new GarminPersonalApiError(401, "/personalapitoken-service/personal-api/personal-api-key/token");
    if (!force) {
      const cached = this.cachedBearer();
      if (cached) return cached.token;
    }
    const tokenPath = "/personalapitoken-service/personal-api/personal-api-key/token";
    const res = await this.request(this.url(tokenPath), {
      method: "POST",
      headers: {
        Authorization: `ApiKey ${this.apiKey}`,
        Accept: "*/*",
      },
    }, caller);
    if (!res.ok) throw new GarminPersonalApiError(res.status, tokenPath);
    const token = (await res.text()).trim();
    if (!token) throw new GarminPersonalApiError(res.status, tokenPath);
    const exp = personalApiJwtExp(token);
    if (exp != null) this.remember(token, exp);
    return token;
  }

  private async authorized(
    requestPath: string,
    accept: string,
    caller: AbortSignal | undefined,
    binary: boolean,
    retry: boolean
  ): Promise<Buffer | any> {
    const token = await this.bearer(caller);
    const res = await this.request(this.url(requestPath), {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: accept },
    }, caller);
    if (res.status === 401 && retry) {
      this.forgetBearer();
      await this.bearer(caller, true);
      return this.authorized(requestPath, accept, caller, binary, false);
    }
    if (!res.ok) throw new GarminPersonalApiError(res.status, requestPath);
    if (binary) return Buffer.from(await res.arrayBuffer());
    const text = await res.text();
    if (!text.trim()) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  private getJson(requestPath: string, signal?: AbortSignal): Promise<any> {
    return this.authorized(requestPath, "application/json", signal, false, true);
  }

  private getBinary(requestPath: string, accept: string, signal?: AbortSignal): Promise<Buffer> {
    return this.authorized(requestPath, accept, signal, true, true);
  }
}
