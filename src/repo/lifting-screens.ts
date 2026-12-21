// Does lifting belong on this person's screens? ONE read, used by every surface that
// would otherwise offer or ask for lifting. It is no only when they SAID they do not
// lift (training-intent.ts) AND nothing says otherwise: no lifting plan and no lifting
// logged in the last weeks. What they actually do is never hidden; health and safety
// reads never consult it; asking for a lifting week always works.
import type { NoLiftingScreens } from "../contracts/lifting-screens.js";
import { db } from "../db.js";
import { addDaysISO } from "../lib/dates.js";
import { activityLoadFamily, activitySportWhere, type LoadFamily, RUN_SPORT_PATTERNS } from "./endurance-sports.js";
import { hasPlannedTraining } from "./first-run.js";
import { getEnduranceGoal, getEnduranceSchedule } from "./profile.js";
import { localDateISO } from "./shared.js";
import { statesNoLifting } from "./training-intent.js";

/** Lifting logged this recently keeps it on the screens whatever they said. */
export const RECENT_LIFTING_DAYS = 90;
/** How far back "what you do" is read. */
const ACTIVITY_DAYS = 90;

const LEADS: Partial<Record<LoadFamily, string>> = {
  walk: "Walking is what's on your record lately.",
  climb: "Climbing is what's on your record lately.",
  run: "Running is what's on your record lately.",
  ride: "Riding is what's on your record lately.",
  swim: "Swimming is what's on your record lately.",
  row: "Rowing is what's on your record lately.",
  ski: "Skiing is what's on your record lately.",
  paddle: "Paddling is what's on your record lately.",
};
const LEAD_ANY = "What you do to stay moving counts here.";

function exists(sql: string, ...params: string[]): boolean {
  return !!db.prepare(sql).get(...params);
}

function since(today: string, days: number): string {
  return addDaysISO(today, -days) ?? today;
}

function liftedSince(date: string): boolean {
  return exists(
    `SELECT 1 FROM sessions s
      WHERE s.date >= ? AND (s.garmin_json IS NOT NULL OR EXISTS (SELECT 1 FROM logged_sets l WHERE l.session_id = s.id))
      LIMIT 1`,
    date
  );
}

/** True unless they said they do not lift and nothing they do says otherwise. */
export function liftingOnScreens(today: string = localDateISO(), profile?: unknown): boolean {
  try {
    if (!statesNoLifting(profile)) return true;
    return hasPlannedTraining() || liftedSince(since(today, RECENT_LIFTING_DAYS));
  } catch {
    // Unsure keeps every screen as it was.
    return true;
  }
}

function mainActivity(today: string): LoadFamily | null {
  const rows = db
    .prepare(`SELECT type, raw_text FROM activities WHERE date <= ? AND date > ?`)
    .all(today, since(today, ACTIVITY_DAYS)) as Array<{ type: string | null; raw_text: string | null }>;
  const counts = new Map<LoadFamily, number>();
  for (const row of rows) {
    const { family } = activityLoadFamily(row.type, row.raw_text);
    counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

function runs(today: string): boolean {
  if (getEnduranceGoal(today) || getEnduranceSchedule(today)?.days.length) return true;
  const sport = activitySportWhere("a", RUN_SPORT_PATTERNS);
  return !!db
    .prepare(`SELECT 1 FROM activities a WHERE a.date > ? AND (${sport.sql}) LIMIT 1`)
    .get(since(today, ACTIVITY_DAYS), ...sport.params);
}

/** The `no_lifting` a payload carries, or null when lifting belongs on the screens. */
export function noLiftingScreens(today: string = localDateISO()): NoLiftingScreens | null {
  if (liftingOnScreens(today)) return null;
  try {
    const family = mainActivity(today);
    return {
      history: exists(`SELECT 1 FROM logged_sets LIMIT 1`),
      runs: runs(today),
      lead: (family && LEADS[family]) || LEAD_ANY,
    };
  } catch {
    return null;
  }
}

/** A route body with `no_lifting` added when it applies; otherwise the body itself. */
export function withLiftingScreens<T>(body: T, today?: string): T {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const no_lifting = noLiftingScreens(today);
  return no_lifting ? { ...body, no_lifting } : body;
}
