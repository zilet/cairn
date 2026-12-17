// Best-effort .FIT reader for one Garmin activity file (or the .zip Garmin's
// download endpoint returns around it). Used by the Personal API sync to recover
// laps, heart-rate time in zone, running dynamics and strength sets — the Connect
// JSON those used to come from is not on the personal read API. Malformed input
// returns an empty read; it never throws.

import yauzl, { type Entry, type ZipFile } from "yauzl";
import { round1 } from "./lib/numbers.js";
import type { RunLap, RunLapKind } from "./repo/run-structure.js";

export interface GarminFitHrZone {
  zoneNumber: number;
  secsInZone: number;
  zoneLowBoundary: number;
}

export interface GarminFitExerciseSet {
  category: string | null;
  name: null;
  reps: number | null;
  weight_kg: number | null;
  duration_sec: number | null;
  set_type: string | null;
}

/** Session-level read of the .FIT record stream (mesg 20). Null when the file has too few samples to mean anything. */
export interface FitTelemetry {
  duration_sec: number;
  samples: number;
  aerobic_decoupling_pct: number | null; // Pw:Hr or Pa:Hr drift % (first half vs second half EF); null if < 20 min valid samples
  efficiency_factor: number | null; // overall EF: NP/avgHR (power) or (avgSpeed_m_per_min / avgHR)
  hr_first_half: number | null;
  hr_second_half: number | null;
  hr_drift_bpm: number | null; // hr_second_half - hr_first_half
  pace_fade_pct: number | null; // ((speed1 - speed2) / speed1) * 100; negative = negative split
  normalized_power_w: number | null; // 30s rolling power^4 fourth-root when power records exist
  cadence_avg_spm: number | null; // double-stepped spm when running cadence <= 120, else raw
  cadence_cv_pct: number | null; // coefficient of variation %
  ascent_m: number | null; // hysteresis-smoothed (3m) gain from altitude/enhanced_altitude records
  descent_m: number | null;
}

export interface ParsedFitActivity {
  laps: RunLap[];
  hrZones: GarminFitHrZone[] | null;
  avg_vertical_osc_cm: number | null;
  avg_stance_time_percent: number | null;
  avg_ground_contact_ms: number | null;
  avg_vertical_ratio: number | null;
  exerciseSets: GarminFitExerciseSet[] | null;
  telemetry: FitTelemetry | null;
}

const EMPTY: ParsedFitActivity = {
  laps: [],
  hrZones: null,
  avg_vertical_osc_cm: null,
  avg_stance_time_percent: null,
  avg_ground_contact_ms: null,
  avg_vertical_ratio: null,
  exerciseSets: null,
  telemetry: null,
};

const LAP_INTENSITY: Record<number, RunLapKind> = {
  0: "work",
  1: "rest",
  2: "warmup",
  3: "cooldown",
  4: "recovery",
  5: "work",
  6: "other",
};

interface FieldDef {
  num: number;
  size: number;
  base: number;
}

interface MesgDef {
  le: boolean;
  global: number;
  fields: FieldDef[];
  devSizes: number[];
}

function openZip(buffer: Buffer): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) reject(error ?? new Error("invalid zip"));
      else resolve(zip);
    });
  });
}

function readEntry(zip: ZipFile, entry: Entry): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) return reject(error ?? new Error("zip entry"));
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      stream.on("end", () => resolve(Buffer.concat(chunks)));
      stream.on("error", reject);
    });
  });
}

function looksLikeFit(buffer: Buffer): boolean {
  return buffer.length >= 12 && buffer.subarray(8, 12).toString("latin1") === ".FIT";
}

/** First `.fit` member of a Garmin activity zip, or the buffer itself when it is already a .FIT file. */
export async function extractFitFromZip(zipBuffer: Buffer): Promise<Buffer | null> {
  if (!zipBuffer || zipBuffer.length < 12) return null;
  if (looksLikeFit(zipBuffer)) return zipBuffer;
  try {
    const zip = await openZip(zipBuffer);
    const fit = await new Promise<Buffer | null>((resolve) => {
      let settled = false;
      const finish = (value: Buffer | null) => {
        if (settled) return;
        settled = true;
        try {
          zip.close();
        } catch {
          /* fromBuffer holds no fd */
        }
        resolve(value);
      };
      zip.on("error", () => finish(null));
      zip.on("end", () => finish(null));
      zip.on("entry", (entry: Entry) => {
        const name = String(entry.fileName ?? "");
        if (!name.toLowerCase().endsWith(".fit")) {
          zip.readEntry();
          return;
        }
        readEntry(zip, entry).then(finish).catch(() => finish(null));
      });
      zip.readEntry();
    });
    return fit && fit.length ? fit : null;
  } catch {
    return null;
  }
}

function baseWidth(baseType: number): number {
  switch (baseType & 0x1f) {
    case 0:
    case 1:
    case 2:
    case 7:
    case 10:
    case 13:
      return 1;
    case 3:
    case 4:
    case 11:
      return 2;
    case 5:
    case 6:
    case 8:
    case 12:
      return 4;
    case 9:
    case 14:
      return 8;
    default:
      return 0;
  }
}

function isInvalid(baseType: number, value: number): boolean {
  switch (baseType & 0x1f) {
    case 0:
    case 2:
    case 10:
    case 13:
      return value === 0xff;
    case 1:
      return value === 0x7f;
    case 3:
      return value === 0x7fff;
    case 4:
    case 11:
      return value === 0xffff;
    case 5:
      return value === 0x7fffffff;
    case 6:
    case 12:
      return value === 0xffffffff;
    default:
      return false;
  }
}

function readRaw(buf: Buffer, offset: number, baseType: number, le: boolean): number | null {
  const type = baseType & 0x1f;
  const width = baseWidth(type);
  if (!width || offset + width > buf.length) return null;
  let value: number;
  switch (type) {
    case 1:
      value = buf.readInt8(offset);
      break;
    case 3:
      value = le ? buf.readInt16LE(offset) : buf.readInt16BE(offset);
      break;
    case 5:
      value = le ? buf.readInt32LE(offset) : buf.readInt32BE(offset);
      break;
    case 8:
      value = le ? buf.readFloatLE(offset) : buf.readFloatBE(offset);
      break;
    case 9:
      value = le ? buf.readDoubleLE(offset) : buf.readDoubleBE(offset);
      break;
    case 0:
    case 2:
    case 10:
    case 13:
      value = buf.readUInt8(offset);
      break;
    case 4:
    case 11:
      value = le ? buf.readUInt16LE(offset) : buf.readUInt16BE(offset);
      break;
    case 6:
    case 12:
      value = le ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset);
      break;
    default:
      return null;
  }
  if (!Number.isFinite(value) || isInvalid(type, value)) return null;
  return value;
}

function scaled(raw: number | null, scale: number): number | null {
  if (raw == null) return null;
  const value = raw / scale;
  return Number.isFinite(value) ? value : null;
}

function mean(values: number[]): number | null {
  if (!values.length) return null;
  return round1(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function zoneOf(hr: number, floors: number[]): number | null {
  if (hr < floors[0]) return null;
  let zone = 1;
  for (let i = 1; i < floors.length && i < 5; i++) {
    if (hr >= floors[i]) zone = i + 1;
    else break;
  }
  return zone;
}

/**
 * Decode one activity .FIT file.
 * `hrZoneFloors` is five ascending bpm floors `[z1..z5]`. With at least two
 * heart-rate samples, time between samples (capped at 10s) accumulates into zones.
 */
export function parseFitActivity(fitBuffer: Buffer, hrZoneFloors?: number[] | null): ParsedFitActivity {
  try {
    return parseFitActivityUnsafe(fitBuffer, hrZoneFloors);
  } catch {
    return { ...EMPTY, laps: [] };
  }
}

function parseFitActivityUnsafe(fitBuffer: Buffer, hrZoneFloors?: number[] | null): ParsedFitActivity {
  if (!fitBuffer || fitBuffer.length < 12 || !looksLikeFit(fitBuffer)) return { ...EMPTY, laps: [] };
  const headerSize = fitBuffer.readUInt8(0);
  if ((headerSize !== 12 && headerSize !== 14) || fitBuffer.length < headerSize) return { ...EMPTY, laps: [] };
  const dataSize = fitBuffer.readUInt32LE(4);
  const dataEnd = Math.min(fitBuffer.length, headerSize + dataSize);
  const defs = new Map<number, MesgDef>();
  const laps: RunLap[] = [];
  const hrSamples: { t: number; hr: number }[] = [];
  const dyn = {
    osc: [] as number[],
    stancePct: [] as number[],
    stance: [] as number[],
    ratio: [] as number[],
  };
  const lapDyn = {
    osc: [] as number[],
    stancePct: [] as number[],
    stance: [] as number[],
    ratio: [] as number[],
  };
  const sets: GarminFitExerciseSet[] = [];
  const records: FitSample[] = [];
  let offset = headerSize;
  let lastTs = 0;

  const readValues = (def: MesgDef, at: number): { values: Map<number, number | null>; next: number } | null => {
    let cursor = at;
    const values = new Map<number, number | null>();
    for (const field of def.fields) {
      if (cursor + field.size > dataEnd) return null;
      const type = field.base & 0x1f;
      values.set(field.num, type === 7 ? null : readRaw(fitBuffer, cursor, field.base, def.le));
      cursor += field.size;
    }
    for (const size of def.devSizes) {
      if (cursor + size > dataEnd) return null;
      cursor += size;
    }
    return { values, next: cursor };
  };

  while (offset < dataEnd) {
    const header = fitBuffer.readUInt8(offset);
    offset += 1;
    if (header & 0x80) {
      const local = (header >> 5) & 0x3;
      const timeOffset = header & 0x1f;
      const def = defs.get(local);
      if (!def) break;
      let ts = (lastTs & 0xffffffe0) + timeOffset;
      if (ts < lastTs) ts += 0x20;
      const read = readValues(def, offset);
      if (!read) break;
      offset = read.next;
      if (!read.values.has(253)) read.values.set(253, ts);
      lastTs = read.values.get(253) ?? ts;
      collect(def, read.values, laps, hrSamples, dyn, lapDyn, sets, records);
      continue;
    }
    const local = header & 0x0f;
    if (header & 0x40) {
      if (offset + 5 > dataEnd) break;
      const le = fitBuffer.readUInt8(offset + 1) === 0;
      const global = le ? fitBuffer.readUInt16LE(offset + 2) : fitBuffer.readUInt16BE(offset + 2);
      const count = fitBuffer.readUInt8(offset + 4);
      offset += 5;
      const fields: FieldDef[] = [];
      if (offset + count * 3 > dataEnd) break;
      for (let i = 0; i < count; i++) {
        fields.push({
          num: fitBuffer.readUInt8(offset),
          size: fitBuffer.readUInt8(offset + 1),
          base: fitBuffer.readUInt8(offset + 2),
        });
        offset += 3;
      }
      const devSizes: number[] = [];
      if (header & 0x20) {
        if (offset >= dataEnd) break;
        const devCount = fitBuffer.readUInt8(offset);
        offset += 1;
        if (offset + devCount * 3 > dataEnd) break;
        for (let i = 0; i < devCount; i++) {
          devSizes.push(fitBuffer.readUInt8(offset + 1));
          offset += 3;
        }
      }
      defs.set(local, { le, global, fields, devSizes });
      continue;
    }
    const def = defs.get(local);
    if (!def) break;
    const read = readValues(def, offset);
    if (!read) break;
    offset = read.next;
    const stamped = read.values.get(253);
    if (stamped != null) lastTs = stamped;
    collect(def, read.values, laps, hrSamples, dyn, lapDyn, sets, records);
  }

  const prefer = (records: number[], laps: number[]) => mean(records.length ? records : laps);
  return {
    laps,
    hrZones: zonesFromSamples(hrSamples, hrZoneFloors),
    avg_vertical_osc_cm: prefer(dyn.osc, lapDyn.osc),
    avg_stance_time_percent: prefer(dyn.stancePct, lapDyn.stancePct),
    avg_ground_contact_ms: prefer(dyn.stance, lapDyn.stance),
    avg_vertical_ratio: prefer(dyn.ratio, lapDyn.ratio),
    exerciseSets: sets.length ? sets : null,
    telemetry: telemetryFromSamples(records),
  };
}

function collect(
  def: MesgDef,
  values: Map<number, number | null>,
  laps: RunLap[],
  hrSamples: { t: number; hr: number }[],
  dyn: { osc: number[]; stancePct: number[]; stance: number[]; ratio: number[] },
  lapDyn: { osc: number[]; stancePct: number[]; stance: number[]; ratio: number[] },
  sets: GarminFitExerciseSet[],
  records: FitSample[]
) {
  const num = (field: number, scale = 1): number | null => scaled(values.get(field) ?? null, scale);
  if (def.global === 19) {
    const secs = num(8, 1000) ?? num(7, 1000);
    const meters = num(9, 100);
    if ((secs == null || secs <= 0) && (meters == null || meters <= 0)) return;
    const speed = num(110, 1000) ?? num(13, 1000);
    const intensity = values.get(23);
    laps.push({
      n: laps.length + 1,
      kind: intensity == null ? "other" : (LAP_INTENSITY[intensity] ?? "other"),
      secs: secs == null ? null : round1(secs),
      meters: meters == null ? null : round1(meters),
      avg_hr: num(15),
      max_hr: num(16),
      avg_speed: speed == null ? null : Math.round(speed * 1000) / 1000,
      gap_speed: null,
      ascent_m: num(21),
      descent_m: null,
      cadence: num(17),
      avg_power: num(19),
    });
    const osc = num(84, 100);
    const stancePct = num(85, 100);
    const stance = num(86, 10);
    const ratio = num(87, 100);
    if (osc != null) lapDyn.osc.push(osc);
    if (stancePct != null) lapDyn.stancePct.push(stancePct);
    if (stance != null) lapDyn.stance.push(stance);
    if (ratio != null) lapDyn.ratio.push(ratio);
    return;
  }
  if (def.global === 20) {
    const t = values.get(253);
    const hr = values.get(3);
    if (t != null && hr != null && hr > 0 && hr < 255) hrSamples.push({ t, hr });
    if (t != null) {
      const altitude = fitAltitude(values.get(78) ?? null) ?? fitAltitude(values.get(2) ?? null);
      records.push({
        t,
        hr: hr != null && hr > 0 && hr < 255 ? hr : null,
        cadence: num(4),
        speed: num(73, 1000) ?? num(6, 1000),
        power: num(7),
        altitude,
      });
    }
    const osc = num(39, 100);
    const stancePct = num(40, 100);
    const stance = num(41, 10);
    const ratio = num(83, 100);
    if (osc != null) dyn.osc.push(osc);
    if (stancePct != null) dyn.stancePct.push(stancePct);
    if (stance != null) dyn.stance.push(stance);
    if (ratio != null) dyn.ratio.push(ratio);
    return;
  }
  if (def.global === 225) {
    const setType = values.get(5);
    if (setType === 0) return;
    const reps = num(3);
    const duration = num(0, 1000);
    const weight = num(4, 16);
    const category = values.get(7);
    if (reps == null && duration == null && weight == null && category == null) return;
    sets.push({
      category: category == null ? null : String(category),
      name: null,
      reps: reps == null ? null : Math.round(reps),
      weight_kg: weight == null ? null : round1(weight),
      duration_sec: duration == null ? null : round1(duration),
      set_type: setType === 1 ? "ACTIVE" : setType == null ? null : String(setType),
    });
  }
}

function zonesFromSamples(samples: { t: number; hr: number }[], floors: number[] | null | undefined): GarminFitHrZone[] | null {
  if (!floors || floors.length < 5 || samples.length < 2) return null;
  const five = floors.slice(0, 5).map(Number);
  if (five.some((n) => !Number.isFinite(n))) return null;
  for (let i = 1; i < 5; i++) if (five[i] < five[i - 1]) return null;
  const secs = [0, 0, 0, 0, 0];
  for (let i = 1; i < samples.length; i++) {
    const delta = samples[i].t - samples[i - 1].t;
    if (!Number.isFinite(delta) || delta <= 0) continue;
    const zone = zoneOf(samples[i - 1].hr, five);
    if (zone == null) continue;
    secs[zone - 1] += Math.min(10, delta);
  }
  const out: GarminFitHrZone[] = [];
  for (let i = 0; i < 5; i++) {
    if (secs[i] <= 0) continue;
    out.push({ zoneNumber: i + 1, secsInZone: secs[i], zoneLowBoundary: five[i] });
  }
  return out.length ? out : null;
}

interface FitSample {
  t: number;
  hr: number | null;
  cadence: number | null;
  speed: number | null;
  power: number | null;
  altitude: number | null;
}

function fitAltitude(raw: number | null): number | null {
  if (raw == null || !Number.isFinite(raw)) return null;
  const meters = raw / 5 - 500;
  return Number.isFinite(meters) ? meters : null;
}

function avg(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** A record counts when the athlete is moving or the heart rate is a real reading. */
function movingSample(sample: FitSample): boolean {
  return (
    (sample.speed != null && sample.speed > 0.5) ||
    (sample.power != null && sample.power > 10) ||
    (sample.hr != null && sample.hr > 40)
  );
}

function normalizedPower(samples: FitSample[]): number | null {
  const powers = samples.filter((sample) => sample.power != null);
  if (powers.length < 30) return null;
  const fourth: number[] = [];
  let start = 0;
  for (let i = 0; i < powers.length; i++) {
    const t = powers[i].t;
    if (t - powers[0].t < 30) continue;
    while (start < i && t - powers[start].t > 30) start++;
    let sum = 0;
    let count = 0;
    for (let j = start; j <= i; j++) {
      sum += powers[j].power as number;
      count++;
    }
    if (!count) continue;
    const mean = sum / count;
    fourth.push(mean ** 4);
  }
  if (!fourth.length) return null;
  const mean4 = fourth.reduce((sum, value) => sum + value, 0) / fourth.length;
  const np = Math.pow(mean4, 0.25);
  return Number.isFinite(np) ? Math.round(np) : null;
}

function halfEfficiency(
  half: FitSample[],
  kind: "power" | "speed"
): number | null {
  const rows = half.filter((sample) => {
    if (sample.hr == null || sample.hr <= 40) return false;
    return kind === "power"
      ? sample.power != null && sample.power > 10
      : sample.speed != null && sample.speed > 0.5;
  });
  if (rows.length < 30) return null;
  const hr = avg(rows.map((sample) => sample.hr as number));
  if (hr == null || hr <= 0) return null;
  if (kind === "power") {
    const power = avg(rows.map((sample) => sample.power as number));
    return power == null ? null : power / hr;
  }
  const speed = avg(rows.map((sample) => (sample.speed as number) * 60));
  return speed == null ? null : speed / hr;
}

function hysteresisClimb(samples: FitSample[]): { ascent_m: number | null; descent_m: number | null } {
  const altitudes = samples
    .filter((sample) => sample.altitude != null)
    .map((sample) => sample.altitude as number);
  if (altitudes.length < 2) return { ascent_m: null, descent_m: null };
  let ref = altitudes[0];
  let ascent = 0;
  let descent = 0;
  for (let i = 1; i < altitudes.length; i++) {
    const delta = altitudes[i] - ref;
    if (delta >= 3) {
      ascent += delta;
      ref = altitudes[i];
    } else if (delta <= -3) {
      descent += -delta;
      ref = altitudes[i];
    }
  }
  return {
    ascent_m: ascent > 0 ? round1(ascent) : ascent === 0 ? 0 : null,
    descent_m: descent > 0 ? round1(descent) : descent === 0 ? 0 : null,
  };
}

/**
 * First-half vs second-half efficiency, drift and normalized power off the record stream.
 * Fewer than 10 moving samples (a manual strength shell) is not a session to read.
 */
function telemetryFromSamples(records: FitSample[]): FitTelemetry | null {
  const valid = records.filter(movingSample).sort((a, b) => a.t - b.t);
  if (valid.length < 10) return null;
  const firstTs = valid[0].t;
  const lastTs = valid[valid.length - 1].t;
  const span = lastTs - firstTs;
  const mid = firstTs + span / 2;
  const firstHalf = valid.filter((sample) => sample.t <= mid);
  const secondHalf = valid.filter((sample) => sample.t > mid);
  const hrOf = (half: FitSample[]) => avg(half.filter((sample) => sample.hr != null && sample.hr > 40).map((sample) => sample.hr as number));
  const speedOf = (half: FitSample[]) =>
    avg(half.filter((sample) => sample.speed != null && sample.speed > 0.5).map((sample) => sample.speed as number));
  const hrFirst = hrOf(firstHalf);
  const hrSecond = hrOf(secondHalf);
  const speedFirst = speedOf(firstHalf);
  const speedSecond = speedOf(secondHalf);
  const hrAll = avg(valid.filter((sample) => sample.hr != null && sample.hr > 40).map((sample) => sample.hr as number));
  const np = normalizedPower(valid);
  const powerEf1 = halfEfficiency(firstHalf, "power");
  const powerEf2 = halfEfficiency(secondHalf, "power");
  const speedEf1 = halfEfficiency(firstHalf, "speed");
  const speedEf2 = halfEfficiency(secondHalf, "speed");
  const usePower = powerEf1 != null && powerEf2 != null;
  const ef1 = usePower ? powerEf1 : speedEf1;
  const ef2 = usePower ? powerEf2 : speedEf2;
  let decoupling: number | null = null;
  if (span >= 1200 && ef1 != null && ef2 != null && ef1 > 0) {
    decoupling = round1(((ef1 - ef2) / ef1) * 100);
  }
  let efficiency: number | null = null;
  if (hrAll != null && hrAll > 0) {
    if (np != null) efficiency = round2(np / hrAll);
    else {
      const speed = avg(
        valid.filter((sample) => sample.speed != null && sample.speed > 0.5).map((sample) => (sample.speed as number) * 60)
      );
      if (speed != null) efficiency = round2(speed / hrAll);
    }
  }
  const cadences = valid
    .map((sample) => sample.cadence)
    .filter((cadence): cadence is number => cadence != null && cadence > 0);
  const cadenceMean = avg(cadences);
  let cadenceCv: number | null = null;
  if (cadenceMean != null && cadenceMean > 0 && cadences.length >= 2) {
    const variance = cadences.reduce((sum, value) => sum + (value - cadenceMean) ** 2, 0) / cadences.length;
    cadenceCv = round1((Math.sqrt(variance) / cadenceMean) * 100);
  }
  const climb = hysteresisClimb(valid);
  return {
    duration_sec: Math.round(span),
    samples: valid.length,
    aerobic_decoupling_pct: decoupling,
    efficiency_factor: efficiency,
    hr_first_half: hrFirst == null ? null : round1(hrFirst),
    hr_second_half: hrSecond == null ? null : round1(hrSecond),
    hr_drift_bpm: hrFirst == null || hrSecond == null ? null : round1(hrSecond - hrFirst),
    pace_fade_pct:
      speedFirst == null || speedSecond == null || speedFirst <= 0
        ? null
        : round1(((speedFirst - speedSecond) / speedFirst) * 100),
    normalized_power_w: np,
    cadence_avg_spm: cadenceMean == null ? null : round1(cadenceMean <= 120 ? cadenceMean * 2 : cadenceMean),
    cadence_cv_pct: cadenceCv,
    ascent_m: climb.ascent_m,
    descent_m: climb.descent_m,
  };
}
