// ============================================================================
// equipment.ts — what the person HAS: the persisted statement (profile.equipment free
// text), what their log adds to it, and what a trip changes for its days. The words are
// read by ONE parser (equipment-capability.ts); a session's own request is read there too
// and outranks everything here for its day (daily-decision.ts).
// ============================================================================
import { db } from "../db.js";
import { isoDaysAgo } from "../lib/dates.js";
import {
  type EquipmentCapability,
  exerciseNeeds,
  parseEquipmentCapability,
  type SessionEquipment,
  standingCapability,
  withLoggedEquipment,
} from "./equipment-capability.js";
import { type Equipment, parseEquipment } from "./exercise-variations.js";
import { getProfile } from "./profile.js";
import { copyDeep, requestMemo } from "./request-memo.js";
import { localDateISO } from "./shared.js";
import { bumpTrainingDataVersion } from "./training-cache.js";
import { tripWindowEnd } from "./underfueling.js";

/** How far back a logged implement counts as one they have, and on how many days it has to show up. */
const LOGGED_EQUIPMENT_DAYS = 42;
const LOGGED_EQUIPMENT_MIN_DAYS = 2;

function statedText(): string | null {
  try {
    return (getProfile() as any)?.equipment ?? null;
  } catch {
    return null;
  }
}

// The implements recent sets were really done with. Only a lift that takes ONE thing says
// anything: a "bench press" could be three.
function loggedEquipment(asOf: string): SessionEquipment[] {
  const days = new Map<SessionEquipment, Set<string>>();
  try {
    const rows = db
      .prepare(
        `SELECT DISTINCT e.name AS name, e.equipment AS equipment, s.date AS date
           FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id JOIN exercises e ON e.id = ls.exercise_id
          WHERE s.date >= ? AND s.date <= ?`
      )
      .all(isoDaysAgo(asOf, LOGGED_EQUIPMENT_DAYS), asOf) as Array<{
      name: string;
      equipment: string | null;
      date: string;
    }>;
    for (const row of rows) {
      const needs = exerciseNeeds(row.name, row.equipment);
      if (needs?.length !== 1) continue;
      for (const implement of needs[0]) {
        if (!days.has(implement)) days.set(implement, new Set());
        days.get(implement)!.add(row.date);
      }
    }
  } catch {
    return [];
  }
  return [...days].filter(([, on]) => on.size >= LOGGED_EQUIPMENT_MIN_DAYS).map(([implement]) => implement);
}

/**
 * What they have at home or at their gym, trips aside: the standing statement, plus what an
 * open list left out and the log shows. A statement carries no date in the store, so
 * whether the log is newer cannot be known: "none" and "only ..." wording always win.
 */
export function standingEquipment(asOf: string = localDateISO()): EquipmentCapability {
  return requestMemo(
    `standingEquipment|${asOf}`,
    () => {
      const stated = standingCapability(parseEquipmentCapability(statedText()));
      if (stated.statement !== "partial" || stated.strict) return stated;
      return withLoggedEquipment(stated, loggedEquipment(asOf));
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
      const capability = parseEquipmentCapability(text);
      if (capability.recognized) return standingCapability(capability);
    }
  } catch {
    /* no trip read: the standing answer */
  }
  return null;
}

/** What they have ON `date`: a trip that says so, else the standing answer. */
export function equipmentOn(date: string = localDateISO()): EquipmentCapability {
  return tripEquipment(date) ?? standingEquipment(date);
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

export function setEquipmentProfile(equipment: string | null): { equipment: string | null; parsed: Equipment[] } {
  const val = equipment == null ? null : String(equipment).trim().slice(0, 1000) || null;
  const existing = db.prepare(`SELECT id FROM profile WHERE id = 1`).get();
  if (existing) db.prepare(`UPDATE profile SET equipment = ? WHERE id = 1`).run(val);
  else db.prepare(`INSERT INTO profile (id, equipment) VALUES (1, ?)`).run(val);
  bumpTrainingDataVersion(); // what can be loaded shapes program state and today's card
  return { equipment: val, parsed: parseEquipment(val) };
}

/**
 * Keep a statement about equipment in the person's own words (chat, the welcome), and
 * answer what was understood. Words nothing can be read from are refused and change
 * nothing: a sentence about something else must not wipe a list that was stated.
 */
export function stateEquipment(text: string): {
  ok: boolean;
  equipment: string | null;
  capability: EquipmentCapability;
} {
  const capability = parseEquipmentCapability(text);
  if (!capability.recognized) return { ok: false, equipment: statedText(), capability: standingEquipment() };
  const { equipment } = setEquipmentProfile(text);
  return { ok: true, equipment, capability: standingEquipment() };
}
