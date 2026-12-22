// THE DAY'S PICK STANDS — which plan day a date was given, held until there is a reason to
// ask again.
//
// The selector (plan-selection.ts) is a live read over a moving picture: a residual decays, a
// sync restates a run, an app update changes a rule. Asked again the same evening it could
// name another day, and the surfaces that had already printed the morning's answer then stood
// beside the ones that had not. So the pick the Brief was written with is kept with a digest
// of the EVIDENCE it was made on: the lifts and activities logged, the plan's days, the stated
// schedules, the reported symptoms, a week they asked for, a recovery week and
// what they plan besides it. While that evidence stands, so does the pick,
// for every reader (selectAdaptivePlanDay asks here first). New evidence, or the athlete
// asking for a new read (releaseDayPick), lets the selector answer afresh.
//
// Kept beside the day read rather than on it: an invalidation deletes a floor-prose row, and
// a meal logged at noon is no reason to change the day's lift.
//
// The digest holds FACTS, never a judgement of them: what was lifted, done, planned, stated or
// asked for. What only refines the reading of a fact stays out on purpose, since it arrives by
// itself through the day: a watch's restated minutes, heart rate and load; the personal run
// model; an agent's estimate of a lift's secondary muscles; the loads and reps inside a set
// already counted; and the clock's own decay.
import { createHash } from "node:crypto";
import { db } from "../db.js";
import { addDaysISO, mondayOf } from "../lib/dates.js";
import { lastAskedWeek } from "./asked-week.js";
import { plannedHardDays } from "./hard-days.js";
import { activeRecoveryWeek } from "./recovery-week.js";
import { requestMemo } from "./request-memo.js";

/** Today's, and a neighbour's when a day either side is read around midnight. */
const KEEP = 3;
/** Longer than the six weeks the usual lifting, riding and running weekdays are learned from. */
const EVIDENCE_DAYS = 45;

export interface HeldDayPick {
  /** The selector's own `selection` blob, as the read carried it. */
  selection: Record<string, any>;
  evidence: string;
}

// The group a lift is counted under: its own, or what its name says when it has none.
const LIFT_GROUP = "COALESCE(NULLIF(TRIM(e.muscle_group), ''), e.name)";

function digest(date: string): string {
  const since = addDaysISO(date, -EVIDENCE_DAYS) ?? date;
  const rows = [
    // Which lifts, not only how many sets: a merge, a corrected muscle group or a watch's
    // reconciled session changes what was trained with the count unmoved.
    db
      .prepare(
        `SELECT s.id, s.date, s.plan_day_id, l.exercise_id, ${LIFT_GROUP} AS grp, COUNT(l.id) AS sets FROM sessions s
           JOIN logged_sets l ON l.session_id = s.id
           LEFT JOIN exercises e ON e.id = l.exercise_id
          WHERE s.date BETWEEN ? AND ? GROUP BY s.id, l.exercise_id ORDER BY s.id, l.exercise_id`
      )
      .all(since, date),
    // How long and how far only as THEY said it: a sync restates a watch's own numbers.
    db
      .prepare(
        `SELECT id, date, type, rpe, CASE WHEN source IS NULL THEN duration_min END AS min,
                CASE WHEN source IS NULL THEN distance_km END AS km
           FROM activities WHERE date BETWEEN ? AND ? ORDER BY id`
      )
      .all(since, date),
    db
      .prepare(
        `SELECT pd.day_number, pd.name, pd.focus, pd.day_type, pi.exercise_id, ${LIFT_GROUP} AS grp, pi.sets
           FROM plan_days pd
           LEFT JOIN plan_items pi ON pi.plan_day_id = pd.id
           LEFT JOIN exercises e ON e.id = pi.exercise_id
          ORDER BY pd.day_number, pi.id`
      )
      .all(),
    db.prepare(`SELECT strength_schedule_json, endurance_schedule_json, endurance_goal_json FROM profile`).all(),
    db
      .prepare(
        `SELECT id, status, area_text, scope, recurrence_count, evidence_epoch FROM training_symptom_events ORDER BY id`
      )
      .all(),
    lastAskedWeek(),
    recoveryWeek(date),
    // Named only while something is planned near the date, so a week with nothing planned (or
    // with it called off) rests on what it always did.
    ...plannedNear(date),
  ];
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 24);
}

function plannedNear(date: string): unknown[] {
  const monday = mondayOf(date);
  const days = plannedHardDays(addDaysISO(monday, -1)!, addDaysISO(monday, 8)!);
  return days.length ? [days.map((day) => [day.date, day.regions, day.firm, day.since])] : [];
}

function recoveryWeek(date: string): unknown {
  const week = activeRecoveryWeek(date);
  return week && [week.applied_on, week.until];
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
  try {
    const row = db.prepare(`SELECT selection_json, evidence FROM day_picks WHERE date = ?`).get(date) as
      | { selection_json: string; evidence: string }
      | undefined;
    if (!row?.evidence) return null;
    const selection = JSON.parse(row.selection_json);
    return selection?.selected ? { selection, evidence: row.evidence } : null;
  } catch {
    return null;
  }
}

export function dayPickStands(date: string, pick: HeldDayPick | null = storedDayPick(date)): boolean {
  return !!pick && pick.evidence === dayPickEvidence(date);
}

export function holdDayPick(date: string, selection: Record<string, any>, evidence: string): void {
  if (!evidence || !selection?.selected) return;
  const stored = storedDayPick(date);
  const json = JSON.stringify(selection);
  // Re-saving the same pick writes nothing: every remembered read that looks at the day's
  // pick would be thrown away for no change.
  if (stored?.evidence === evidence && JSON.stringify(stored.selection) === json) return;
  db.prepare(
    `INSERT INTO day_picks (date, selection_json, evidence) VALUES (?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET selection_json = excluded.selection_json, evidence = excluded.evidence,
       held_at = datetime('now')`
  ).run(date, json, evidence);
  db.prepare(
    `DELETE FROM day_picks WHERE date != ? AND date NOT IN (SELECT date FROM day_picks ORDER BY date DESC LIMIT ${KEEP})`
  ).run(date);
}

export function releaseDayPick(date: string): void {
  if (storedDayPick(date)) db.prepare(`DELETE FROM day_picks WHERE date = ?`).run(date);
}
