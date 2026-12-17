// Offline Personal API client, daily folds, .FIT decode, and the settings secret.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";
import { db, repo } from "./_seed.js";
import { GarminPersonalApiClient } from "../dist/garminPersonalApi.js";
import { extractFitFromZip, parseFitActivity } from "../dist/garminFit.js";
import {
  setGarminHybridGapFillForTests,
  setGarminPersonalClientForTests,
  syncGarmin,
} from "../dist/garmin.js";
import {
  foldPersonalDailySleep,
  foldPersonalDailySummaryV2,
  foldPersonalHrvSummary,
  foldPersonalWeightRange,
} from "../dist/garmin.js";

const savedEnv = {
  key: process.env.CAIRN_SETTINGS_SECRET_KEY,
  api: process.env.GARMIN_PERSONAL_API_KEY,
  base: process.env.GARMIN_PERSONAL_API_BASE_URL,
  user: process.env.GARMIN_USERNAME,
  pass: process.env.GARMIN_PASSWORD,
};

afterEach(() => {
  restore("CAIRN_SETTINGS_SECRET_KEY", savedEnv.key);
  restore("GARMIN_PERSONAL_API_KEY", savedEnv.api);
  restore("GARMIN_PERSONAL_API_BASE_URL", savedEnv.base);
  restore("GARMIN_USERNAME", savedEnv.user);
  restore("GARMIN_PASSWORD", savedEnv.pass);
  setGarminPersonalClientForTests(null);
  setGarminHybridGapFillForTests(null);
});

function restore(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function jwt(exp) {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ exp })).toString("base64url");
  return `${header}.${payload}.sig`;
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("token exchange is a plain-text JWT, and a fresh client reuses the disk cache", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "garmin-personal-"));
  const base = "https://personal.example.test";
  const apiKey = "disk-key";
  const exp = Math.floor(Date.now() / 1000) + 48 * 3600;
  const token = jwt(exp);
  const hash = crypto.createHash("sha256").update(`${base}\0${apiKey}`).digest("hex");
  fs.writeFileSync(
    path.join(dir, "personal-api-bearer-token.json"),
    JSON.stringify({ v: 1, entries: { [hash]: { token, exp } } }),
    { mode: 0o600 }
  );
  let posts = 0;
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith("/personal-api-key/token")) {
      posts += 1;
      return new Response("should-not-exchange", { status: 200 });
    }
    assert.equal(init.headers.Authorization, `Bearer ${token}`);
    return jsonResponse([{ activityId: 7 }]);
  };
  const client = new GarminPersonalApiClient({ apiKey, baseUrl: `${base}/`, tokenDir: dir, fetchImpl });
  assert.deepEqual(await client.searchActivities(0, 5), [{ activityId: 7 }]);
  assert.equal(posts, 0);
  assert.equal(fs.statSync(path.join(dir, "personal-api-bearer-token.json")).mode & 0o777, 0o600);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a 401 refreshes the bearer once and retries the GET", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "garmin-personal-"));
  const exp = Math.floor(Date.now() / 1000) + 48 * 3600;
  const first = jwt(exp);
  const second = jwt(exp + 30);
  let posts = 0;
  let gets = 0;
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith("/personal-api-key/token")) {
      posts += 1;
      assert.equal(init.method, "POST");
      assert.equal(init.headers.Authorization, "ApiKey refresh-key");
      assert.equal(init.headers.Accept, "*/*");
      return new Response(posts === 1 ? first : second, { status: 200 });
    }
    gets += 1;
    if (gets === 1) {
      assert.equal(init.headers.Authorization, `Bearer ${first}`);
      return new Response("expired", { status: 401 });
    }
    assert.equal(init.headers.Authorization, `Bearer ${second}`);
    return jsonResponse({ ok: true });
  };
  const client = new GarminPersonalApiClient({
    apiKey: "refresh-key",
    baseUrl: "https://personal.example.test",
    tokenDir: dir,
    fetchImpl,
  });
  assert.deepEqual(await client.getHeartRateZones(), { ok: true });
  assert.equal(posts, 2);
  assert.equal(gets, 2);
  const cached = JSON.parse(fs.readFileSync(path.join(dir, "personal-api-bearer-token.json"), "utf8"));
  assert.equal(Object.values(cached.entries)[0].token, second);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("personal daily folds match the live summary, sleep, HRV and weight shapes", () => {
  const day = {};
  foldPersonalDailySummaryV2(
    {
      calendarDate: "2026-12-16",
      movement: { steps: { value: 2352, distanceInMeters: 1819 }, floorsAscended: { value: 1 } },
      calories: { burnedResting: 1862, burnedActive: 166, burnedTotal: 2028 },
      heartRate: { minValue: 54, maxValue: 93, restingValue: 56 },
      intensityMinutes: { moderate: 0, vigorous: 0 },
      stress: { avgLevel: 27, maxLevel: 78 },
      bodyBattery: { minValue: 26, maxValue: 74, chargedValue: 63, drainedValue: 48 },
      respiration: { avgValue: 15, maxValue: 23, minValue: 7 },
      pulseOx: { avgValue: 96, minValue: 79 },
    },
    day
  );
  assert.equal(day.steps, 2352);
  assert.equal(day.distance_m, 1819);
  assert.equal(day.floors_climbed, 1);
  assert.equal(day.active_calories, 166);
  assert.equal(day.total_calories, 2028);
  assert.equal(day.bmr_calories, 1862);
  assert.equal(day.min_hr, 54);
  assert.equal(day.max_hr, 93);
  assert.equal(day.resting_hr, 56);
  assert.equal(day.stress_avg, 27);
  assert.equal(day.body_battery_min, 26);
  assert.equal(day.body_battery_max, 74);
  assert.equal(day.body_battery_charged, 63);
  assert.equal(day.body_battery_drained, 48);
  assert.equal(day.body_battery_avg, 50);
  assert.equal(day.spo2_avg, 96);
  assert.equal(day.respiration_avg, 15);
  assert.equal(day.intensity_min_vigorous, 0);

  const daytime = {};
  foldPersonalDailySummaryV2({ heartRate: { restingValue: 94, minValue: 78 } }, daytime);
  assert.equal(daytime.resting_hr, null);

  const slept = {};
  foldPersonalDailySleep(
    {
      calendarDate: "2026-12-16",
      sleepTimeSeconds: 29160,
      deepSleepSeconds: 2640,
      lightSleepSeconds: 24360,
      remSleepSeconds: 2160,
      awakeSleepSeconds: 1980,
      avgSleepStress: 21,
      averageRespirationValue: 15,
      sleepScores: { overall: { value: 69 } },
    },
    slept
  );
  assert.equal(slept.sleep_min, 486);
  assert.equal(slept.deep_sleep_min, 44);
  assert.equal(slept.sleep_score, 69);
  assert.equal(slept.avg_sleep_stress, 21);
  assert.equal(slept.respiration_avg, 15);

  const hrv = {};
  foldPersonalHrvSummary({ lastNightAvg: 34, weeklyAvg: 36, status: "LOW" }, hrv);
  assert.equal(hrv.hrv_ms, 34);
  assert.equal(hrv.hrv_status, "LOW");

  const weighed = {};
  foldPersonalWeightRange(
    {
      dailyWeightSummaries: [],
      allWeightMetrics: [{ calendarDate: "2026-12-06", weight: 68038, bmi: 23.54256125057445 }],
    },
    "2026-12-06",
    weighed
  );
  assert.equal(weighed.weight_kg, 68);
  assert.equal(Math.round(weighed.bmi * 10) / 10, 23.5);
  const other = {};
  foldPersonalWeightRange(
    { dailyWeightSummaries: [{ calendarDate: "2026-12-01", weight: 70000 }] },
    "2026-12-06",
    other
  );
  assert.equal(other.weight_kg, undefined);
});

function le32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}
function le16(n) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}
function be32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

function definition(local, globalMesg, fields, arch = 0, devSizes = null) {
  const header = (devSizes ? 0x60 : 0x40) | local;
  const buf = Buffer.alloc(6 + fields.length * 3 + (devSizes ? 1 + devSizes.length * 3 : 0));
  buf.writeUInt8(header, 0);
  buf.writeUInt8(0, 1);
  buf.writeUInt8(arch, 2);
  if (arch === 0) buf.writeUInt16LE(globalMesg, 3);
  else buf.writeUInt16BE(globalMesg, 3);
  buf.writeUInt8(fields.length, 5);
  fields.forEach((field, i) => {
    const at = 6 + i * 3;
    buf.writeUInt8(field[0], at);
    buf.writeUInt8(field[1], at + 1);
    buf.writeUInt8(field[2], at + 2);
  });
  if (devSizes) {
    const at = 6 + fields.length * 3;
    buf.writeUInt8(devSizes.length, at);
    devSizes.forEach((size, i) => {
      buf.writeUInt8(0, at + 1 + i * 3);
      buf.writeUInt8(size, at + 2 + i * 3);
      buf.writeUInt8(0, at + 3 + i * 3);
    });
  }
  return buf;
}

function fitFile(records) {
  const data = Buffer.concat(records);
  const header = Buffer.alloc(14);
  header.writeUInt8(14, 0);
  header.writeUInt8(0x20, 1);
  header.writeUInt16LE(2132, 2);
  header.writeUInt32LE(data.length, 4);
  header.write(".FIT", 8, "latin1");
  return Buffer.concat([header, data]);
}

function storedZip(name, data) {
  const nameBuf = Buffer.from(name);
  const crc = crc32(data) >>> 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt32LE(0, 42);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + nameBuf.length, 12);
  eocd.writeUInt32LE(local.length + nameBuf.length + data.length, 16);
  return Buffer.concat([local, nameBuf, data, central, nameBuf, eocd]);
}

test("parseFitActivity reads laps, heart-rate zones and an active strength set", async () => {
  const fit = fitFile([
    definition(0, 19, [
      [8, 4, 6],
      [9, 4, 6],
      [15, 1, 2],
      [16, 1, 2],
      [13, 2, 4],
      [21, 2, 4],
      [17, 1, 2],
      [19, 2, 4],
    ]),
    Buffer.concat([Buffer.from([0x00]), le32(120000), le32(100000), Buffer.from([142, 168]), le16(3000), le16(40), Buffer.from([172]), le16(210)]),
    definition(1, 20, [
      [253, 4, 6],
      [3, 1, 2],
      [39, 2, 4],
      [41, 2, 4],
    ]),
    Buffer.concat([Buffer.from([0x01]), le32(1000), Buffer.from([100]), le16(850), le16(2500)]),
    Buffer.concat([Buffer.from([0x01]), le32(1006), Buffer.from([130]), le16(0xffff), le16(0xffff)]),
    Buffer.concat([Buffer.from([0x01]), le32(1014), Buffer.from([155]), le16(0xffff), le16(0xffff)]),
    Buffer.concat([Buffer.from([0x01]), le32(1022), Buffer.from([170]), le16(0xffff), le16(0xffff)]),
    definition(2, 225, [
      [0, 4, 6],
      [3, 2, 4],
      [4, 2, 4],
      [5, 1, 2],
      [7, 2, 4],
    ]),
    Buffer.concat([Buffer.from([0x02]), le32(15000), le16(0), le16(0xffff), Buffer.from([0]), le16(1)]),
    Buffer.concat([Buffer.from([0x02]), le32(45000), le16(8), le16(320), Buffer.from([1]), le16(0)]),
    definition(3, 19, [[8, 4, 6]], 1),
    Buffer.concat([Buffer.from([0x03]), be32(60000)]),
  ]);

  const parsed = parseFitActivity(fit, [100, 120, 140, 160, 180]);
  assert.equal(parsed.laps.length, 2);
  assert.equal(parsed.laps[0].secs, 120);
  assert.equal(parsed.laps[0].meters, 1000);
  assert.equal(parsed.laps[0].avg_hr, 142);
  assert.equal(parsed.laps[0].max_hr, 168);
  assert.equal(parsed.laps[0].avg_speed, 3);
  assert.equal(parsed.laps[0].ascent_m, 40);
  assert.equal(parsed.laps[0].cadence, 172);
  assert.equal(parsed.laps[0].avg_power, 210);
  assert.equal(parsed.laps[1].secs, 60);
  assert.deepEqual(parsed.hrZones, [
    { zoneNumber: 1, secsInZone: 6, zoneLowBoundary: 100 },
    { zoneNumber: 2, secsInZone: 8, zoneLowBoundary: 120 },
    { zoneNumber: 3, secsInZone: 8, zoneLowBoundary: 140 },
  ]);
  assert.equal(parsed.avg_vertical_osc_cm, 8.5);
  assert.equal(parsed.avg_ground_contact_ms, 250);
  assert.equal(parsed.exerciseSets.length, 1);
  assert.equal(parsed.exerciseSets[0].reps, 8);
  assert.equal(parsed.exerciseSets[0].weight_kg, 20);
  assert.equal(parsed.exerciseSets[0].duration_sec, 45);
  assert.equal(parsed.exerciseSets[0].set_type, "ACTIVE");
  assert.equal(parsed.exerciseSets[0].category, "0");
  assert.equal(parsed.telemetry, null);

  assert.deepEqual(parseFitActivity(Buffer.from("not a fit file")).laps, []);
  assert.equal(await extractFitFromZip(fit), fit);
  assert.equal(await extractFitFromZip(Buffer.from("nope")), null);
  const unzipped = await extractFitFromZip(storedZip("activity.fit", fit));
  assert.ok(unzipped);
  assert.equal(unzipped.equals(fit), true);

  const withDev = fitFile([
    definition(0, 19, [[8, 4, 6]], 0, [2]),
    Buffer.concat([Buffer.from([0x00]), le32(30000), Buffer.from([0, 0])]),
  ]);
  const devParsed = parseFitActivity(withDev);
  assert.equal(devParsed.laps.length, 1);
  assert.equal(devParsed.laps[0].secs, 30);
});

test("a saved Personal API key is encrypted, cleared, and never returned on settings", () => {
  delete process.env.GARMIN_PERSONAL_API_KEY;
  process.env.CAIRN_SETTINGS_SECRET_KEY = "0".repeat(64);
  process.env.GARMIN_PERSONAL_API_BASE_URL = "https://personal.example.test///";
  db.prepare("DELETE FROM settings WHERE id = 1").run();
  repo.setSettings({ garmin_personal_api_key: "personal-key" });
  const saved = repo.getSettings();
  assert.equal("garmin_personal_api_key" in saved, false);
  assert.equal(saved.garmin_personal_api_key_configured, true);
  const raw = db
    .prepare("SELECT garmin_personal_api_key, garmin_personal_api_key_encrypted FROM settings WHERE id = 1")
    .get();
  assert.equal(raw.garmin_personal_api_key, "");
  assert.match(raw.garmin_personal_api_key_encrypted, /^enc:v1:/);
  assert.deepEqual(repo.getGarminPersonalApiKey(), {
    apiKey: "personal-key",
    configured: true,
    baseUrl: "https://personal.example.test",
  });

  repo.setSettings({ clear_garmin_personal_api_key: true });
  assert.equal(repo.getSettings().garmin_personal_api_key_configured, false);
  assert.equal(repo.getGarminPersonalApiKey().configured, false);

  process.env.GARMIN_PERSONAL_API_KEY = "from-env";
  assert.equal(repo.getGarminPersonalApiKey().apiKey, "from-env");
  assert.equal(repo.getGarminPersonalApiKey().configured, true);
});

function personalStub() {
  const empty = async () => [];
  return {
    searchActivities: empty,
    getHeartRateZones: async () => [],
    getDailySummariesV2: empty,
    getDailySleepSummaries: empty,
    getDailyHrvSummaries: empty,
    getWeightRange: empty,
    getDailyVo2Max: empty,
    getFitnessAge: async () => null,
    getDailyHeartRate: async () => null,
    getDailySummary: async () => null,
    getActivity: async () => null,
    downloadActivityZip: async () => null,
  };
}

function gapFillClient() {
  return {
    getUserProfile: async () => ({ displayName: "runner-1" }),
    get: async (url) => {
      const path = String(url);
      if (path.includes("/trainingreadiness/")) return [{ score: 81 }];
      if (path.includes("/trainingstatus/aggregated/")) {
        return {
          mostRecentTrainingStatus: {
            latestTrainingStatusData: {
              dev: { trainingStatusFeedbackPhrase: "PRODUCTIVE", acuteTrainingLoad: 420 },
            },
          },
          mostRecentTrainingLoadBalance: {
            metricsTrainingLoadBalanceDTOMap: { dev: { trainingBalanceFeedbackPhrase: "BALANCED" } },
          },
        };
      }
      if (path.includes("/racepredictions/")) {
        return { time5K: 1230, time10K: 2560, timeHalfMarathon: 5600, timeMarathon: 12000 };
      }
      if (path.includes("/endurancescore")) return { overallScore: 6200 };
      if (path.includes("/hillscore")) return { overallScore: 48 };
      return null;
    },
  };
}

function silenceGarminEnv() {
  delete process.env.GARMIN_PERSONAL_API_KEY;
  delete process.env.GARMIN_USERNAME;
  delete process.env.GARMIN_PASSWORD;
}

test("hybrid mode gap-fills proprietary scores and survives a legacy auth failure", async () => {
  silenceGarminEnv();
  db.prepare("DELETE FROM settings WHERE id = 1").run();
  repo.setSettings({
    garmin_username: "athlete@example.com",
    garmin_password: "secret",
    garmin_personal_api_key: "personal-key",
  });
  setGarminPersonalClientForTests(() => personalStub());
  setGarminHybridGapFillForTests(() => gapFillClient());
  const filled = await syncGarmin({ days: 3, limit: 5 });
  assert.equal(filled.ok, true);
  assert.equal(db.prepare(`SELECT mode FROM garmin_sources ORDER BY id DESC LIMIT 1`).get().mode, "hybrid");
  const metrics = db.prepare(`SELECT * FROM garmin_daily_metrics ORDER BY date DESC`).all();
  assert.equal(metrics.length, 3);
  assert.equal(metrics.filter((row) => row.training_readiness === 81).length, 3);
  assert.equal(metrics[0].training_status, "PRODUCTIVE");
  assert.equal(metrics[0].acute_load, 420);
  assert.equal(metrics[0].training_load_balance, "BALANCED");
  assert.equal(metrics[0].race_predict_5k_sec, 1230);
  assert.equal(metrics[0].race_predict_10k_sec, 2560);
  assert.equal(metrics[0].race_predict_half_sec, 5600);
  assert.equal(metrics[0].race_predict_marathon_sec, 12000);
  assert.equal(metrics[0].endurance_score, 6200);
  assert.equal(metrics[0].hill_score, 48);

  setGarminHybridGapFillForTests(async () => {
    throw new Error("Garmin MFA required");
  });
  const survived = await syncGarmin({ days: 3, limit: 5 });
  assert.equal(survived.ok, true);
  assert.equal(db.prepare(`SELECT mode FROM garmin_sources ORDER BY id DESC LIMIT 1`).get().mode, "hybrid");
});

test("a 30-minute .FIT record stream reports drift, heart rate, fade, power and climb", () => {
  const records = [
    definition(0, 20, [
      [253, 4, 6],
      [3, 1, 2],
      [4, 1, 2],
      [6, 2, 4],
      [7, 2, 4],
      [2, 2, 4],
    ]),
  ];
  for (let i = 0; i <= 180; i++) {
    const secondHalf = i * 10 > 900;
    const hr = secondHalf ? 145 : 130;
    const speed = secondHalf ? 2700 : 3000;
    const altitude = Math.round((100 + i * 0.5 + 500) * 5);
    records.push(
      Buffer.concat([
        Buffer.from([0x00]),
        le32(1_700_000_000 + i * 10),
        Buffer.from([hr, 80]),
        le16(speed),
        le16(200),
        le16(altitude),
      ])
    );
  }
  const parsed = parseFitActivity(fitFile(records));
  const telemetry = parsed.telemetry;
  assert.ok(telemetry);
  assert.equal(telemetry.duration_sec, 1800);
  assert.equal(telemetry.samples, 181);
  assert.equal(telemetry.hr_first_half, 130);
  assert.equal(telemetry.hr_second_half, 145);
  assert.equal(telemetry.hr_drift_bpm, 15);
  assert.equal(telemetry.pace_fade_pct, 10);
  assert.equal(telemetry.normalized_power_w, 200);
  assert.equal(telemetry.ascent_m, 90);
  assert.ok(telemetry.aerobic_decoupling_pct > 9 && telemetry.aerobic_decoupling_pct < 12);
  assert.equal(telemetry.cadence_avg_spm, 160);
  assert.equal(telemetry.cadence_cv_pct, 0);
});

test("garmin_mode follows which secrets are saved, and encryption is reported", () => {
  silenceGarminEnv();
  delete process.env.CAIRN_SETTINGS_SECRET_KEY;
  db.prepare("DELETE FROM settings WHERE id = 1").run();
  assert.equal(repo.getSettings().garmin_mode, "none");
  assert.equal(repo.getSettings().secrets_encrypted_at_rest, false);

  process.env.CAIRN_SETTINGS_SECRET_KEY = "0".repeat(64);
  repo.setSettings({ garmin_personal_api_key: "personal-key" });
  assert.equal(repo.getSettings().garmin_mode, "personal_api");
  assert.equal(repo.getSettings().secrets_encrypted_at_rest, true);

  repo.setSettings({ garmin_username: "athlete@example.com", garmin_password: "secret" });
  const hybrid = repo.getSettings();
  assert.equal(hybrid.garmin_mode, "hybrid");
  const raw = db
    .prepare(
      `SELECT garmin_password, garmin_password_encrypted, garmin_personal_api_key, garmin_personal_api_key_encrypted
         FROM settings WHERE id = 1`
    )
    .get();
  assert.equal(raw.garmin_password, "");
  assert.equal(raw.garmin_personal_api_key, "");
  assert.match(raw.garmin_password_encrypted, /^enc:v1:/);
  assert.match(raw.garmin_personal_api_key_encrypted, /^enc:v1:/);
  assert.equal(repo.getGarminCredentials().password, "secret");
  assert.equal(repo.getGarminPersonalApiKey().apiKey, "personal-key");

  repo.setSettings({ clear_garmin_personal_api_key: true });
  assert.equal(repo.getSettings().garmin_mode, "unofficial");
});

test("bearer token cache is an atomic owner-only write", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "garmin-personal-"));
  fs.chmodSync(dir, 0o755);
  const exp = Math.floor(Date.now() / 1000) + 48 * 3600;
  const token = jwt(exp);
  const fetchImpl = async (url) => {
    if (String(url).endsWith("/personal-api-key/token")) return new Response(token, { status: 200 });
    return jsonResponse({ ok: true });
  };
  const client = new GarminPersonalApiClient({
    apiKey: "atomic-key",
    baseUrl: "https://personal.example.test",
    tokenDir: dir,
    fetchImpl,
  });
  await client.getHeartRateZones();
  const file = path.join(dir, "personal-api-bearer-token.json");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(
    fs.readdirSync(dir).some((name) => name.endsWith(".tmp")),
    false
  );
  const cached = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(Object.values(cached.entries)[0].token, token);
  fs.rmSync(dir, { recursive: true, force: true });
});
