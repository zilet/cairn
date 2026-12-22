// WHICH SESSION THEY PUT ON WHICH WEEKDAY. "I want squats on Monday, not Tuesday" moves one
// session and nothing else, so it is a fact about the calendar and never a rewrite of the
// plan: it rides `profile.strength_schedule_json` as `placement`, and thisWeekPlanDayMap
// (plan-selection.ts) lays the week around it. Pure: no db, no clock.
//
// `standing` holds from its Monday on. It is `full` when every lifting weekday is named (the
// plan holds no more sessions than they lift days), else only the moved session is fixed and
// the ring deals the others onto the days left. `weeks` are one-week moves: each names its
// whole week, plus the week as it would have been (`usual`), so the ring carries on from there
// as if nothing had moved.
import { isoDate, mondayOf } from "../lib/dates.js";

export interface PlacedSession {
  dow: number; // 0 = Sunday
  day_number: number;
  /** The plan day's name when it was placed: a rewritten plan is not the one they meant. */
  name: string;
}
export interface StandingPlacement {
  from: string;
  at: string;
  full: boolean;
  days: PlacedSession[];
}
export interface WeekPlacement {
  week_start: string;
  days: PlacedSession[];
  usual: PlacedSession[];
}
export interface LiftPlacement {
  standing?: StandingPlacement;
  weeks?: WeekPlacement[];
}

/** Closed weeks are kept a while: the ring reads its phase through them. */
const MAX_WEEKS = 8;

function sessions(raw: unknown): PlacedSession[] {
  const seen = new Set<number>();
  const out: PlacedSession[] = [];
  for (const row of Array.isArray(raw) ? raw : []) {
    const dow = Number(row?.dow);
    const day_number = Number(row?.day_number);
    if (!Number.isInteger(dow) || dow < 0 || dow > 6 || seen.has(dow) || !(day_number > 0)) continue;
    seen.add(dow);
    out.push({ dow, day_number, name: String(row?.name ?? "").slice(0, 80) });
  }
  return out;
}

export function normalizeLiftPlacement(raw: any): LiftPlacement | null {
  if (!raw || typeof raw !== "object") return null;
  const out: LiftPlacement = {};
  const from = isoDate(raw.standing?.from);
  const days = sessions(raw.standing?.days);
  if (from && days.length)
    out.standing = { from: mondayOf(from), at: String(raw.standing.at ?? ""), full: raw.standing.full === true, days };
  const weeks = new Map<string, WeekPlacement>();
  for (const week of Array.isArray(raw.weeks) ? raw.weeks : []) {
    const start = isoDate(week?.week_start);
    const placed = sessions(week?.days);
    if (start && placed.length)
      weeks.set(mondayOf(start), { week_start: mondayOf(start), days: placed, usual: sessions(week?.usual) });
  }
  if (weeks.size)
    out.weeks = [...weeks.values()].sort((a, b) => a.week_start.localeCompare(b.week_start)).slice(-MAX_WEEKS);
  return out.standing || out.weeks ? out : null;
}

/** The placement in a stored strength schedule, whether or not lifting weekdays are stated beside it. */
export function placementOf(stored: unknown): LiftPlacement | null {
  let raw: any = stored;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return normalizeLiftPlacement(raw?.placement);
}

export function weekPlacement(placement: LiftPlacement | null, date: string): WeekPlacement | null {
  const monday = mondayOf(date);
  return placement?.weeks?.find((week) => week.week_start === monday) ?? null;
}

/** Whether the plan still holds the sessions a placement names. */
export function stillOnPlan(
  days: readonly PlacedSession[],
  plan: ReadonlyArray<{ day_number: number; name: string }>
): PlacedSession[] {
  return days.filter((d) => plan.some((p) => p.day_number === d.day_number && p.name === d.name));
}
