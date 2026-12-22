// THE DAY'S PICK STANDS — which plan day a date was given, held until there is a reason to
// ask again.
//
// The selector (plan-selection.ts) is a live read over a moving picture: a residual decays, a
// sync restates a run, an app update changes a rule. Asked again the same evening it could
// name another day, and the surfaces that had already printed the morning's answer then stood
// beside the ones that had not. So the pick the Brief was written with is kept with a digest
// of the EVIDENCE it was made on: the lifting and activities logged, the plan's days, the
// stated schedules and the reported symptoms. While that evidence stands, so does the pick,
// for every reader (selectAdaptivePlanDay asks here first). New evidence, or the athlete
// asking for a new read (releaseDayPick), lets the selector answer afresh.
//
// Kept beside the day read rather than on it: an invalidation deletes a floor-prose row, and
// a meal logged at noon is no reason to change the day's lift.
import { createHash } from "node:crypto";
import { db } from "../db.js";
import { addDaysISO } from "../lib/dates.js";
import { getAppState, setAppState } from "./app-state.js";
import { requestMemo } from "./request-memo.js";

const KEY = "day_pick";
/** Today's, and a neighbour's when a day either side is read around midnight. */
const KEEP = 3;
/** Longer than any window the selector reads the log through. */
const EVIDENCE_DAYS = 28;

export interface HeldDayPick {
  /** The selector's own `selection` blob, as the read carried it. */
  selection: Record<string, any>;
  evidence: string;
}

function held(): Record<string, HeldDayPick> {
  try {
    const raw = JSON.parse(getAppState(KEY) ?? "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function digest(date: string): string {
  const since = addDaysISO(date, -EVIDENCE_DAYS) ?? date;
  const rows = [
    db
      .prepare(
        `SELECT s.id, s.date, s.plan_day_id, COUNT(l.id) AS sets FROM sessions s
           JOIN logged_sets l ON l.session_id = s.id
          WHERE s.date BETWEEN ? AND ? GROUP BY s.id ORDER BY s.id`
      )
      .all(since, date),
    db.prepare(`SELECT id, date, type, rpe FROM activities WHERE date BETWEEN ? AND ? ORDER BY id`).all(since, date),
    db
      .prepare(
        `SELECT pd.day_number, pd.name, pd.day_type, pi.exercise_id, pi.sets FROM plan_days pd
           LEFT JOIN plan_items pi ON pi.plan_day_id = pd.id ORDER BY pd.day_number, pi.id`
      )
      .all(),
    db.prepare(`SELECT strength_schedule_json, endurance_schedule_json, endurance_goal_json FROM profile`).all(),
    db
      .prepare(
        `SELECT id, status, area_text, scope, recurrence_count, evidence_epoch FROM training_symptom_events ORDER BY id`
      )
      .all(),
  ];
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 24);
}

/** What a pick for `date` rests on right now. "" when it cannot be read (nothing is then held). */
export function dayPickEvidence(date: string): string {
  try {
    return requestMemo(
      `day_pick_evidence:${date}`,
      () => digest(date),
      (value) => value
    );
  } catch {
    return "";
  }
}

/** The pick given for `date`, whether or not its evidence still stands. */
export function storedDayPick(date: string): HeldDayPick | null {
  const pick = held()[date];
  return pick?.selection?.selected && pick.evidence ? pick : null;
}

export function dayPickStands(date: string, pick: HeldDayPick | null = storedDayPick(date)): boolean {
  return !!pick && pick.evidence === dayPickEvidence(date);
}

export function holdDayPick(date: string, selection: Record<string, any>, evidence: string): void {
  if (!evidence || !selection?.selected) return;
  const all = held();
  const pick = { selection, evidence };
  // Re-saving the same pick writes nothing: every remembered read that looks at app_state
  // would be thrown away for no change.
  if (JSON.stringify(all[date]) === JSON.stringify(pick)) return;
  delete all[date];
  // Newest last, so the oldest written drops first.
  setAppState(KEY, JSON.stringify(Object.fromEntries([...Object.entries(all), [date, pick]].slice(-KEEP))));
}

export function releaseDayPick(date: string): void {
  const all = held();
  if (!all[date]) return;
  delete all[date];
  setAppState(KEY, JSON.stringify(all));
}
