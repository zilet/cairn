// ============================================================================
// equipment.ts — what the person HAS: the persisted statement (profile.equipment free
// text), what their log adds to it, and what a trip changes for its days. The words are
// read by ONE parser (equipment-capability.ts); a session's own request is read there too
// and outranks everything here for its day (daily-decision.ts).
// ============================================================================
import { db } from "../db.js";
import { getAppState, setAppState } from "./app-state.js";
import { isoDaysAgo } from "../lib/dates.js";
import {
  type EquipmentCapability,
  exerciseNeeds,
  type ExerciseNeeds,
  loadImplements,
  parseEquipmentCapability,
  type SessionEquipment,
  standingCapability,
  withLoggedEquipment,
} from "./equipment-capability.js";
import { type Equipment, parseEquipment } from "./exercise-variations.js";
import type { LimitedImplement, LoadLimit, LoadLimits } from "./load-limit-words.js";
import { getProfile } from "./profile.js";
import { copyDeep, requestMemo } from "./request-memo.js";
import { athleteUnits } from "./settings.js";
import { localDateISO } from "./shared.js";
import { bumpTrainingDataVersion } from "./training-cache.js";
import { tripWindowEnd } from "./underfueling.js";

/** How far back a logged implement counts as one they have, and on how many days it has to show up. */
const LOGGED_EQUIPMENT_DAYS = 42;
const LOGGED_EQUIPMENT_MIN_DAYS = 2;
/** Words from before their day was kept: only the lifting of the latest stretch speaks beside them. */
const UNDATED_STATEMENT_DAYS = 14;

function statedText(): string | null {
  try {
    return (getProfile() as any)?.equipment ?? null;
  } catch {
    return null;
  }
}

/** The last set on file when the words were said: on that day, only a set logged after it is news. */
const SAID_AFTER_SET_KEY = "equipment_said_after_set";

function saidAfterSet(statedOn: string): number | null {
  try {
    const kept = JSON.parse(getAppState(SAID_AFTER_SET_KEY) ?? "null");
    return kept?.on === statedOn && Number.isInteger(kept.set) ? kept.set : null;
  } catch {
    return null;
  }
}

function markSaidNow(on: string): void {
  const last = db.prepare(`SELECT MAX(id) AS id FROM logged_sets`).get() as { id: number | null };
  setAppState(SAID_AFTER_SET_KEY, JSON.stringify({ on, set: last.id ?? 0 }));
}

/** The day the standing words were said; null when that was never kept. */
export function equipmentStatedOn(): string | null {
  return (getProfile() as any)?.equipment_stated_on ?? null;
}

interface LoggedLift {
  name: string;
  equipment: string | null;
  date: string;
  weight: number | null;
}

// What was lifted since the words were said, and what each lift takes.
function liftedSince(
  asOf: string,
  statedOn: string | null,
  back: number
): Array<{ needs: ExerciseNeeds | null; lift: LoggedLift }> {
  const after = statedOn ? saidAfterSet(statedOn) : null;
  const window = isoDaysAgo(asOf, back);
  const rows = db
    .prepare(
      `SELECT e.name AS name, e.equipment AS equipment, s.date AS date, MAX(ls.weight) AS weight
         FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id JOIN exercises e ON e.id = ls.exercise_id
        WHERE s.date >= ? AND s.date <= ? AND (s.date <> ? OR ls.id > ?)
        GROUP BY e.id, s.date`
    )
    .all(window, asOf, after == null ? "" : statedOn, after ?? 0) as unknown as LoggedLift[];
  // What they say now outranks what they lifted before saying it. On the day itself only a set
  // logged after the words counts, and none when that order was not kept.
  // With no day on record the words are at least as
  // old as this rule, so the last two weeks they trained show what they still use; a
  // break from training is measured from its last session and takes nothing away.
  const latest = rows.reduce((max, row) => (row.date > max ? row.date : max), window);
  const counts = (on: string) =>
    statedOn ? on > statedOn || (after != null && on === statedOn) : on > isoDaysAgo(latest, UNDATED_STATEMENT_DAYS);
  return rows.flatMap((lift) => {
    if (!counts(lift.date)) return [];
    return [{ needs: exerciseNeeds(lift.name, lift.equipment), lift }];
  });
}

// The implements recent sets were really done with. Only a lift that takes ONE thing says
// anything about what they have: a "bench press" could be three.
function loggedEquipment(asOf: string, statedOn: string | null): SessionEquipment[] {
  const days = new Map<SessionEquipment, Set<string>>();
  try {
    for (const { needs, lift } of liftedSince(asOf, statedOn, LOGGED_EQUIPMENT_DAYS))
      for (const one of needs?.length === 1 ? needs[0] : []) {
        if (!days.has(one)) days.set(one, new Set());
        days.get(one)!.add(lift.date);
      }
  } catch {
    return [];
  }
  return [...days].filter(([, on]) => on.size >= LOGGED_EQUIPMENT_MIN_DAYS).map(([implement]) => implement);
}

/**
 * Their words, a bare "up to 20" read in their own unit. The unit is looked up only for words
 * with a number in them: every other read of the equipment stays off the settings row.
 */
export function theirCapability(words: string | null | undefined): EquipmentCapability {
  return parseEquipmentCapability(words, /\d/.test(words ?? "") ? athleteUnits().weight : "lb");
}

/** A weight they said they have, or one under a top they gave. */
export const withinLimit = (limit: LoadLimit, weight: number): boolean =>
  limit.loads ? limit.loads.some((load) => Math.abs(load - weight) <= 0.5) : weight <= limit.max + 0.5;

/** Past this many times what they said, one set may be a slip of the thumb: it takes a second day. */
const IMPLAUSIBLE_JUMP = 2;
/** A weight once lifted is still theirs months later. */
const LOGGED_LOAD_DAYS = 365;

/** Weight hung from a belt or put on a back is not one of the things they listed. */
const OWN_LOAD = /\b(?:backpack|weighted|vest|pull[- ]?ups?|chin[- ]?ups?|dips?|push[- ]?ups?|planks?)\b/i;

// The limit a set speaks to, found the way a prescription finds the one that holds it
// (load-ceiling.ts): of the things they have that could have loaded it, the heaviest.
function limitItSpeaksTo(needs: ExerciseNeeds | null, name: string, capability: EquipmentCapability) {
  if (OWN_LOAD.test(name)) return null;
  const could = loadImplements(needs, capability) as LimitedImplement[];
  if (!could.length || could.some((one) => !capability.limits?.[one])) return null;
  return could.reduce((a, b) => (capability.limits![b]!.max > capability.limits![a]!.max ? b : a));
}

// "Up to 25 lb", and then a set of 35: they have more than they said, so the limit follows.
// Among fixed weights a lighter one they lifted is one they have, too.
function withLoggedLoads(capability: EquipmentCapability, asOf: string, statedOn: string | null): EquipmentCapability {
  const limits = capability.limits;
  if (!limits) return capability;
  const heavier: Partial<Record<LimitedImplement, number[]>> = {};
  try {
    for (const { needs, lift } of liftedSince(asOf, statedOn, LOGGED_LOAD_DAYS)) {
      const loaded = lift.weight != null && lift.weight > 0 ? limitItSpeaksTo(needs, lift.name, capability) : null;
      if (loaded && !withinLimit(limits[loaded]!, lift.weight!)) (heavier[loaded] ??= []).push(lift.weight!);
    }
  } catch {
    return capability;
  }
  const raised: LoadLimits = { ...limits };
  for (const [implement, weights] of Object.entries(heavier) as Array<[LimitedImplement, number[]]>) {
    const said = limits[implement]!;
    const far = weights.filter((weight) => weight > said.max * IMPLAUSIBLE_JUMP).sort((a, b) => b - a);
    const theirs = [...weights.filter((weight) => weight <= said.max * IMPLAUSIBLE_JUMP), ...far.slice(1)];
    if (!theirs.length) continue;
    const max = Math.max(said.max, ...theirs);
    raised[implement] = said.loads
      ? { max, loads: [...new Set([...said.loads, ...theirs])].sort((a, b) => a - b) }
      : { max };
  }
  return { ...capability, limits: raised };
}

/**
 * What they have at home or at their gym, trips aside: the standing statement, plus what an
 * open list left out and the log has shown SINCE it was said. "None" and "only ..." wording
 * always win on WHAT they have; how heavy it goes follows a heavier set under any wording.
 */
export function standingEquipment(asOf: string = localDateISO()): EquipmentCapability {
  return requestMemo(
    `standingEquipment|${asOf}`,
    () => {
      const said = standingCapability(theirCapability(statedText()));
      const stated = said.limits ? withLoggedLoads(said, asOf, equipmentStatedOn()) : said;
      if (stated.statement !== "partial" || stated.strict) return stated;
      return withLoggedEquipment(stated, loggedEquipment(asOf, equipmentStatedOn()));
    },
    copyDeep
  );
}

// A stretch without the usual setup that is no journey ("the gym is closed until Friday") is
// a dated life event marked `equipment` (stated-equipment.ts), read the same way.
// A trip changes what they have only when its own words say so. "Travel" or a hotel on its
// own says nothing about a gym.
const TRIP_SPEAKS_OF_EQUIPMENT =
  /\b(gym|equipment|gear|weights?|body ?weight|dumb?bells?|resistance bands?|kettlebells?)\b/i;

function tripEquipment(date: string): EquipmentCapability | null {
  try {
    const rows = db
      .prepare(
        `SELECT title, detail, start_date, end_date, resolved_at, meta_json FROM context_events
          WHERE (kind = 'trip' OR (kind = 'life_event' AND meta_json LIKE '%"equipment":true%'))
            AND (archived IS NULL OR archived = 0)
            AND start_date IS NOT NULL AND start_date <= ? AND (end_date IS NULL OR end_date >= ?)
            AND (resolved_at IS NULL OR resolved_at >= ?)
          ORDER BY start_date DESC, id DESC`
      )
      .all(date, date, date) as any[];
    for (const row of rows) {
      const end = tripWindowEnd(row);
      if (end != null && end < date) continue;
      const text = [row.title, row.detail].filter(Boolean).join(". ");
      // An event they made by saying what they have speaks of it, whatever the words.
      if (!TRIP_SPEAKS_OF_EQUIPMENT.test(text) && !String(row.meta_json ?? "").includes('"equipment":true')) continue;
      const capability = theirCapability(text);
      if (capability.recognized) return standingCapability(capability);
    }
  } catch {
    /* no trip read: the standing answer */
  }
  return null;
}

/** What they have ON `date`: a trip that says so, else the standing answer. */
export function equipmentOn(date: string = localDateISO()): EquipmentCapability {
  return requestMemo(`equipmentOn|${date}`, () => tripEquipment(date) ?? standingEquipment(date), copyDeep);
}

// The athlete's available equipment, parsed from the persisted profile.equipment
// free-text field. Empty → no constraint (rank neutrally).
export function availableEquipment(): Equipment[] {
  return parseEquipment(statedText());
}

// Read/write the persisted equipment/preference profile (profile.equipment free
// text). Kept here (a direct column write) rather than in setProfile so the big
// profile upsert stays untouched — setProfile never lists equipment, so it never
// clobbers it. Returns the stored text + the parsed Equipment types.
export function getEquipmentProfile(): { equipment: string | null; parsed: Equipment[] } {
  const eq = statedText();
  return { equipment: eq, parsed: parseEquipment(eq) };
}

/** `on`: the day it was said, today unless an Undo puts older words back. */
export function setEquipmentProfile(
  equipment: string | null,
  on: string | null = localDateISO()
): { equipment: string | null; parsed: Equipment[] } {
  const val = equipment == null ? null : String(equipment).trim().slice(0, 1000) || null;
  // The same words saved again (a settings form) were not said again.
  if (val && val === statedText()) on = equipmentStatedOn();
  else if (val && on === localDateISO()) markSaidNow(on);
  const existing = db.prepare(`SELECT id FROM profile WHERE id = 1`).get();
  if (existing) db.prepare(`UPDATE profile SET equipment = ?, equipment_stated_on = ? WHERE id = 1`).run(val, val && on);
  else db.prepare(`INSERT INTO profile (id, equipment, equipment_stated_on) VALUES (1, ?, ?)`).run(val, val && on);
  bumpTrainingDataVersion(); // what can be loaded shapes program state and today's card
  return { equipment: val, parsed: parseEquipment(val) };
}

/**
 * Keep a statement about equipment in the person's own words (chat, the welcome), and
 * answer what was understood. Words nothing can be read from are refused and change
 * nothing: a sentence about something else must not wipe a list that was stated.
 */
export function stateEquipment(
  text: string,
  on?: string | null
): {
  ok: boolean;
  equipment: string | null;
  capability: EquipmentCapability;
} {
  const capability = parseEquipmentCapability(text);
  if (!capability.recognized) return { ok: false, equipment: statedText(), capability: standingEquipment() };
  const { equipment } = setEquipmentProfile(text, on);
  return { ok: true, equipment, capability: standingEquipment() };
}
