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

export interface ParsedFitActivity {
  laps: RunLap[];
  hrZones: GarminFitHrZone[] | null;
  avg_vertical_osc_cm: number | null;
  avg_stance_time_percent: number | null;
  avg_ground_contact_ms: number | null;
  avg_vertical_ratio: number | null;
  exerciseSets: GarminFitExerciseSet[] | null;
}

const EMPTY: ParsedFitActivity = {
  laps: [],
  hrZones: null,
  avg_vertical_osc_cm: null,
  avg_stance_time_percent: null,
  avg_ground_contact_ms: null,
  avg_vertical_ratio: null,
  exerciseSets: null,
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
      collect(def, read.values, laps, hrSamples, dyn, lapDyn, sets);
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
    collect(def, read.values, laps, hrSamples, dyn, lapDyn, sets);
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
  };
}

function collect(
  def: MesgDef,
  values: Map<number, number | null>,
  laps: RunLap[],
  hrSamples: { t: number; hr: number }[],
  dyn: { osc: number[]; stancePct: number[]; stance: number[]; ratio: number[] },
  lapDyn: { osc: number[]; stancePct: number[]; stance: number[]; ratio: number[] },
  sets: GarminFitExerciseSet[]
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
