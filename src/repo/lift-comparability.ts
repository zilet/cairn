// ============================================================================
// Which logged sessions COUNT as a comparable strength exposure — the one
// question "was this lift actually trained since?" reduces to.
//
// It also owns the one answer to "did WE ask for less here?" (`exposureEasing`): the
// recovery dose, a card the day itself lightened, or a session logged without a card
// under an easy read. Lighter work we asked for is never evidence of decline, so no
// reader of loads, grades, stalls or shortfalls may judge a lift on it.
//
// A LEAF module by construction: it imports only `db`, the recovery-dose ledger
// read and the training-cache signal (the version counter every production write
// bumps, plus the clear registry the test isolate's full reset runs), and it
// must never import program-state, coach, or whole-person-trajectory. That is
// the whole reason it exists as its own file. The trajectory read (repo/whole-person-trajectory.ts) needs this
// counter, program-state.ts needs it too, and program-state reaches up into
// coach.ts, which reaches back into whole-person-trajectory.ts — so importing
// the counter from its old home closed a three-module cycle that only happened
// to survive because every edge in it resolves at call time. Pulling the
// counter down here breaks the cycle structurally instead of relying on that.
//
// program-state.ts re-exports `comparableLiftDates`, so every existing caller
// and test keeps importing it from where it has always been.
// ============================================================================
import { keptRead, type KeptRead } from "./kept-read.js";
import { db } from "../db.js";
import { offTheRecord, restsOn } from "../readTracking.js";
import { finite } from "../lib/numbers.js";
import { progressionLineageIds, resolveExerciseName } from "./exercise-canon.js";
import { epleyLoad, loadAtOrAbove } from "./outcome-comparability.js";
import { recoveryWeekSpan } from "./recovery-week-ledger.js";
import { requestMemo } from "./request-memo.js";
import { addDaysISO } from "./shared.js";
import { recoverySessionDose } from "./training-read.js";
import { currentTrainingDataVersion, registerTrainingCacheClear } from "./training-cache.js";

// A deliberately reduced, compliant recovery exposure is not a failed strength
// test. Keep the raw log intact, but exclude that session from comparable-lift
// trajectory math. Above-plan / overdosed / unknown sessions remain ordinary
// evidence. The recovery-dose ledger is the one policy owner for this decision.
//
// The answer is derived from the session's LOGGED sets against its prescription,
// so it moves as sets are logged: a session that read compliant at set three can
// read overdosed at set eight. Kept only while the tables it was read from stand; the
// registered clear is for the test isolate, which wipes tables out of band.
const doses = new Map<number, KeptRead<boolean>>();
let onRecoveryDays: KeptRead<Set<number> | null> | null = null;
registerTrainingCacheClear(() => {
  doses.clear();
  onRecoveryDays = null;
});
const dataVersion = () => String(currentTrainingDataVersion());

// Only a session dated inside a recovery week has a recovery dose to be read against: one
// read names them, so the season around them is not graded session by session.
function mayCarryRecoveryDose(sessionId: number): boolean {
  onRecoveryDays = keptRead(onRecoveryDays, "", dataVersion, () => {
    try {
      const applied = recoveryWeekSpan();
      const rows = db
        .prepare(
          `SELECT s.id AS id FROM sessions s
            WHERE (s.date >= ? AND s.date < ?)
               OR EXISTS (SELECT 1 FROM recovery_cycles r WHERE s.date >= r.effective_on AND s.date < r.exit_on)`
        )
        .all(applied?.from ?? "", applied?.until ?? "") as Array<{ id: number }>;
      return new Set(rows.map((row) => Number(row.id)));
    } catch {
      return null;
    }
  });
  return onRecoveryDays.value?.has(sessionId) ?? true; // unreadable: ask session by session
}

export function sessionCountsTowardLiftTrajectory(sessionId: number): boolean {
  const id = Number(sessionId);
  if (!mayCarryRecoveryDose(id)) return true;
  const slot = keptRead(doses.get(id), "", dataVersion, () => recoverySessionDose(id).classification !== "compliant");
  doses.set(id, slot);
  return slot.value;
}

// ---- the work we asked to be lighter ------------------------------------------------

/** What a card lightened by the day itself would have asked for on a full day. */
export interface EasedLift {
  exercise: string;
  weight?: number;
  seconds?: number;
  rep_low?: number;
  /**
   * The lift's OWN step back, not the day's: what the lighter work had to reach (reps, or
   * seconds) for the full load to stand again. Falling short of it is the athlete's answer.
   */
  step_back?: number;
}

interface LoggedSet {
  exercise_id: number;
  weight: number | null;
  reps: number | null;
  duration_sec: number | null;
}

/** One day's sets of a lift, alike ones together. */
interface DaySets {
  date: string;
  weight: number;
  reps: number | null;
  duration_sec: number | null;
  sets: number;
}

/** What the lighter card itself asked for, as they saw it. */
interface CardAsk {
  seconds: number | null;
  rep_low: number;
  sets: number;
}

/** A session some of whose work we may have asked to be lighter. */
interface EasedSession {
  date: string;
  recovery: boolean;
  /** What its card asked for less of; null when it was logged without one. */
  card: Array<{ id: number | null; lift: EasedLift; ask: CardAsk | null }> | null;
  sets: LoggedSet[];
}

interface EasedWork {
  sessions: Map<number, EasedSession>;
  /** What was lifted on each of their dates, whichever session holds it. */
  liftedOn: Map<string, Set<number>>;
  /** Everything logged per lift from the weeks before the first of them, oldest first. */
  days: Map<number, DaySets[]>;
  /** The lowest rep floor the plan asks of each lift: the floor of a day logged without a card. */
  floors: Map<number, number>;
  /** All of the above that concerns one lift, spelled out (easedWorkOf). */
  about: Map<number, string>;
}

// Every session we may have eased, read ONCE for the whole log and kept while the tables
// behind it stand. Readers ask about each exposure of each lift, so nothing below this
// line may cost a statement per question.
let easedWork: KeptRead<EasedWork> | null = null;
const lineages = new Map<string, KeptRead<{ id: number | null; ids: number[] }>>();
registerTrainingCacheClear(() => {
  easedWork = null;
  lineages.clear();
});

function theEasedWork(): EasedWork {
  easedWork = keptRead(easedWork, "", dataVersion, () => {
    try {
      return readEasedWork();
    } catch {
      return { sessions: new Map(), liftedOn: new Map(), days: new Map(), floors: new Map(), about: new Map() };
    }
  });
  return easedWork.value;
}

/** What the eased work says of one lift: all a reader asking about that lift takes from it. */
function aboutLift(work: EasedWork, id: number): string {
  let about = work.about.get(id);
  if (about === undefined) {
    const sessions: unknown[] = [];
    for (const [key, { date, recovery, card, sets }] of work.sessions) {
      const own = sets.filter((set) => Number(set.exercise_id) === id);
      const asked = card && card.filter((one) => one.id === id);
      if (own.length || asked?.length) sessions.push([key, date, recovery, asked, own]);
    }
    const lifted = [...work.liftedOn].filter(([, ids]) => ids.has(id)).map(([date]) => date);
    about = JSON.stringify([sessions, lifted, work.days.get(id) ?? null, work.floors.get(id) ?? null]);
    work.about.set(id, about);
  }
  return about;
}

/** The eased work, for a reader that asks about one lift only: another lift's sets leave its answer standing. */
function easedWorkOf({ id, ids }: { id: number | null; ids: number[] }): EasedWork {
  if (id == null || !ids.includes(id)) return theEasedWork();
  restsOn(`eased_work:${ids.join()}`, () => {
    const work = theEasedWork();
    return ids.map((one) => aboutLift(work, one)).join();
  });
  return offTheRecord(theEasedWork);
}

/** Which lift a name is, and the rungs it carries on from. */
function lineageOf(name: string): { id: number | null; ids: number[] } {
  const slot = keptRead(lineages.get(name), "", dataVersion, () => ({
    id: exerciseIdOf(name),
    ids: progressionLineageIds(name),
  }));
  lineages.set(name, slot);
  return slot.value;
}

function exerciseIdOf(name: string): number | null {
  try {
    return resolveExerciseName(name).exercise_id ?? null;
  } catch {
    return null;
  }
}

// The lifts a card asked for less of, and what it would otherwise have asked
// (`eased_lifts`, stamped where the card is composed). A card from before the stamp says
// only that its day was capped: a lift clearly above that card was not eased work.
const UNSTAMPED_MARGIN = 1.05;
function easedLiftsOf(card: { stamped: string | null; items: string | null }): EasedLift[] {
  try {
    if (card.stamped != null) return JSON.parse(card.stamped);
    const items = JSON.parse(card.items ?? "null");
    const lifts: EasedLift[] = [];
    for (const item of Array.isArray(items) ? items : []) {
      if (item?.kind === "cardio" || item?.added_mid_session === true) continue;
      const weight = finite(item?.target_weight);
      const seconds = finite(item?.target_seconds);
      const lift: EasedLift = { exercise: String(item?.exercise ?? ""), rep_low: finite(item?.rep_low) ?? undefined };
      if (seconds != null) lifts.push({ ...lift, seconds: seconds * UNSTAMPED_MARGIN });
      else if (weight != null && weight !== 0)
        lifts.push({ ...lift, weight: weight > 0 ? weight * UNSTAMPED_MARGIN : weight / UNSTAMPED_MARGIN });
    }
    return lifts;
  } catch {
    return [];
  }
}

function asksOf(items: string | null): Array<{ exercise: string; ask: CardAsk }> {
  try {
    const list = JSON.parse(items ?? "null");
    return (Array.isArray(list) ? list : [])
      .filter((item) => item != null && item.kind !== "cardio")
      .map((item) => ({
        exercise: String(item.exercise ?? ""),
        ask: {
          seconds: finite(item.target_seconds),
          rep_low: finite(item.rep_low) ?? 1,
          sets: finite(item.sets) ?? 1,
        },
      }));
  } catch {
    return [];
  }
}

function readEasedWork(): EasedWork {
  const sessions = new Map<number, EasedSession>();
  // The card in force per session; their own session is their own prescription.
  const cards = db
    .prepare(
      `WITH card AS (
         SELECT c.session_id, c.items_json,
                CASE WHEN json_valid(c.provenance_json) THEN c.provenance_json END AS prov,
                CASE WHEN json_valid(c.constraints_json) THEN c.constraints_json END AS cons
           FROM daily_session_compositions c
          WHERE c.status = 'active' AND c.source <> 'athlete_override'
            AND NOT EXISTS (SELECT 1 FROM daily_session_compositions n
                             WHERE n.session_id = c.session_id AND n.status = 'active' AND n.version > c.version)
       ), read AS (
         SELECT session_id, items_json,
                CASE WHEN json_type(prov, '$.eased_lifts') = 'array' THEN json_extract(prov, '$.eased_lifts') END AS stamped,
                COALESCE(json_extract(prov, '$.daily_decision'), json_extract(cons, '$.daily_decision')) AS decision
           FROM card
       )
       SELECT r.session_id AS id, s.date AS date, r.stamped AS stamped,
              json_extract(r.decision, '$.recovery_cycle') IS NOT NULL AS recovery,
              r.items_json AS items
         FROM read r JOIN sessions s ON s.id = r.session_id
        WHERE CASE WHEN r.stamped IS NOT NULL THEN r.stamped <> '[]'
                   ELSE json_extract(r.decision, '$.caps.intensity') IN ('easy', 'deload') END`
    )
    .all() as Array<{ id: number; date: string; stamped: string | null; recovery: number; items: string | null }>;
  const idOf = new Map<string, number | null>();
  const liftId = (exercise: string): number | null => {
    if (!idOf.has(exercise)) idOf.set(exercise, exerciseIdOf(exercise));
    return idOf.get(exercise) ?? null;
  };
  for (const row of cards) {
    const lifts = easedLiftsOf(row);
    const asks = lifts.length ? asksOf(row.items) : [];
    const card = lifts.map((lift) => {
      const id = liftId(lift.exercise);
      const item =
        asks.find((one) => one.exercise === lift.exercise) ??
        asks.find((one) => id != null && liftId(one.exercise) === id); // renamed since the stamp
      return { id, lift, ask: item?.ask ?? null };
    });
    if (card.length) sessions.set(Number(row.id), { date: row.date, recovery: row.recovery === 1, card, sets: [] });
  }
  // Logged without a card, in a recovery week or under an easy or rest read: the last one
  // written before their first set (a read written after the work is commentary on it).
  const uncarded = db
    .prepare(
      `WITH open AS (
         SELECT s.id, s.date,
                EXISTS (SELECT 1 FROM recovery_cycles r
                         WHERE r.status <> 'canceled' AND s.date >= r.effective_on AND s.date < r.exit_on) AS recovery
           FROM sessions s
          WHERE NOT EXISTS (SELECT 1 FROM daily_session_compositions c WHERE c.session_id = s.id AND c.status = 'active')
       )
       SELECT id, date, recovery FROM open
        WHERE recovery
           OR (SELECT json_extract(d.action_json, '$.kind') FROM brain_decisions d
                WHERE d.source_ref_type = 'day_read' AND d.source_ref_key = open.date AND d.kind = 'day_read'
                  AND json_extract(d.action_json, '$.kind') IN ('train', 'easy', 'rest')
                  AND d.created_at < COALESCE((SELECT MIN(created_at) FROM logged_sets WHERE session_id = open.id), '9999')
                ORDER BY d.created_at DESC, d.id DESC LIMIT 1) IN ('easy', 'rest')`
    )
    .all() as Array<{ id: number; date: string; recovery: number }>;
  for (const row of uncarded)
    sessions.set(Number(row.id), { date: row.date, recovery: row.recovery === 1, card: null, sets: [] });

  const liftedOn = new Map<string, Set<number>>();
  const days = new Map<number, DaySets[]>();
  const floors = new Map<number, number>();
  const about = new Map<number, string>();
  if (!sessions.size) return { sessions, liftedOn, days, floors, about };
  const dates = [...new Set([...sessions.values()].map((session) => session.date))].sort();
  for (const row of db
    .prepare(
      `SELECT s.id AS session_id, s.date AS date, ls.exercise_id, ls.weight, ls.reps, ls.duration_sec
         FROM sessions s JOIN logged_sets ls ON ls.session_id = s.id
        WHERE s.date IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify(dates)) as unknown as Array<LoggedSet & { session_id: number; date: string }>) {
    sessions.get(Number(row.session_id))?.sets.push(row);
    if (!liftedOn.has(row.date)) liftedOn.set(row.date, new Set());
    liftedOn.get(row.date)!.add(Number(row.exercise_id));
  }
  for (const { exercise_id, floor, ...row } of db
    .prepare(
      `WITH floors AS (SELECT exercise_id, MIN(rep_low) AS floor FROM plan_items GROUP BY exercise_id)
       SELECT s.date AS date, ls.exercise_id AS exercise_id, COALESCE(ls.weight, 0) AS weight, ls.reps AS reps,
              ls.duration_sec AS duration_sec, COUNT(*) AS sets, f.floor AS floor
         FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
         LEFT JOIN floors f ON f.exercise_id = ls.exercise_id
        WHERE s.date >= date(?, ?)
        GROUP BY s.date, ls.exercise_id, ls.weight, ls.reps, ls.duration_sec
        ORDER BY s.date`
    )
    .all(dates[0], `-${UNCARDED_WINDOW_DAYS} days`) as unknown as Array<
    DaySets & { exercise_id: number; floor: number | null }
  >) {
    const id = Number(exercise_id);
    if (!days.has(id)) days.set(id, []);
    days.get(id)!.push(row);
    if (floor != null) floors.set(id, Number(floor));
  }
  return { sessions, liftedOn, days, floors, about };
}

/** Did the day itself make this lift lighter on the session's card? */
export function cardEasedLift(sessionId: number, name: string): (EasedLift & { recovery: boolean }) | null {
  const lift = lighterOnCard(sessionId, name);
  return lift && lift.step_back == null ? lift : null;
}

function lighterOnCard(
  sessionId: number,
  name: string
): (EasedLift & { recovery: boolean; ask: CardAsk | null }) | null {
  const lift = lineageOf(name);
  const session = easedWorkOf(lift).sessions.get(Number(sessionId));
  if (!session?.card) return null;
  const { id } = lift;
  const hit = session.card.find((one) => (id != null ? one.id === id : one.lift.exercise === name));
  return hit ? { ...hit.lift, recovery: session.recovery, ask: hit.ask } : null;
}

// With no card to say what the full load was: clearly under what they handled lately.
const UNCARDED_WINDOW_DAYS = 42;
const UNCARDED_LIGHTER = 0.95;
// Sets this close to the session's heaviest are its work; the rest led up to it or came off it.
const WORKING_BAND = 0.1;

const workOf = (session: EasedSession, ids: number[]) =>
  session.sets.filter((set) => ids.includes(Number(set.exercise_id)));
const topOf = (sets: LoggedSet[]) =>
  Math.max(0, ...sets.filter((set) => Number(set.reps) > 0).map((set) => Number(set.weight)));
const daysOf = (work: EasedWork, ids: number[]) => ids.flatMap((id) => work.days.get(id) ?? []);
const windowFrom = (session: EasedSession) => addDaysISO(session.date, -UNCARDED_WINDOW_DAYS) ?? session.date;

/** What a set had to reach: reps, or seconds held. */
interface Floor {
  of: "reps" | "duration_sec";
  least: number;
}
/** Work that came in under its floor, at this load. */
interface Miss {
  load: number;
  floor: Floor;
}

/** The heaviest they handled in the weeks before this uncarded session, when it was clearly lighter. */
function lighterThan(session: EasedSession, ids: number[], work: EasedWork): number | null {
  const top = topOf(workOf(session, ids));
  if (!(top > 0)) return null;
  const since = windowFrom(session);
  let prior = 0;
  for (const row of daysOf(work, ids))
    if (row.date < session.date && row.date >= since && Number(row.reps) > 0 && row.weight > prior) prior = row.weight;
  return prior > 0 && top < prior * UNCARDED_LIGHTER ? prior : null;
}

/** The plan's floor for a day without a card, never above the reps they did at that heaviest. */
function uncardedFloor(session: EasedSession, ids: number[], work: EasedWork, prior: number): number | null {
  const planned = ids.map((id) => work.floors.get(id)).filter((floor) => floor != null);
  if (!planned.length) return null;
  const since = windowFrom(session);
  const done = daysOf(work, ids).filter(
    (row) => row.date < session.date && row.date >= since && row.weight === prior && Number(row.reps) > 0
  );
  return Math.min(...planned, Math.max(...done.map((row) => Number(row.reps))));
}

/**
 * Did an eased session's work come in under its floor? Reps or seconds say it, never the
 * weight: going lighter with the floor met is a choice. Judged over the working sets, so one
 * short set never says it, nor do short sets beside as many good ones.
 */
function missOf(sets: LoggedSet[], floor: Floor, asked: number): Miss | null {
  const done = sets.filter((set) => Number(set[floor.of]) > 0);
  if (!done.length) return null;
  const heaviest = Math.max(...done.map((set) => set.weight ?? 0));
  const band = heaviest - Math.abs(heaviest) * WORKING_BAND;
  const working = done.filter((set) => floor.of === "duration_sec" || (set.weight ?? 0) >= band);
  const short = working.filter((set) => Number(set[floor.of]) < floor.least).length;
  return short * 2 > working.length && short >= Math.min(2, asked) ? { load: heaviest, floor } : null;
}

function missOn(id: number, session: EasedSession, name: string, ids: number[], work: EasedWork): Miss | null {
  if (session.recovery) return null;
  if (session.card) {
    const lift = lighterOnCard(id, name);
    if (!lift?.ask || lift.step_back != null) return null;
    const { seconds, rep_low, sets } = lift.ask;
    const floor: Floor = seconds != null ? { of: "duration_sec", least: seconds } : { of: "reps", least: rep_low };
    return missOf(workOf(session, ids), floor, sets);
  }
  const prior = lighterThan(session, ids, work);
  const least = prior != null ? uncardedFloor(session, ids, work, prior) : null;
  return least != null ? missOf(workOf(session, ids), { of: "reps", least }, 2) : null;
}

/** Did a day after `after` (and before `before`) reach the floor at that load, on most of its sets there? */
function answered(miss: Miss, ids: number[], work: EasedWork, after: string, before: string | null): boolean {
  const byDay = new Map<string, number>();
  for (const row of daysOf(work, ids)) {
    if (row.date <= after || (before != null && row.date >= before)) continue;
    if (!loadAtOrAbove(row.weight, miss.load) || !(Number(row[miss.floor.of]) > 0)) continue;
    const reached = Number(row[miss.floor.of]) >= miss.floor.least;
    byDay.set(row.date, (byDay.get(row.date) ?? 0) + (reached ? row.sets : -row.sets));
  }
  return [...byDay.values()].some((balance) => balance > 0);
}

// Easy days without a card: two drops in a row, and more than a rep's worth in all.
const SLIDE_DROPS = 2;
const SLIDE_TOTAL = 0.05;

/**
 * Is a missed eased session the lift speaking, not the day? Only when it repeats: a card's
 * floor missed again, or easy days without one that keep falling. Work since that reached the
 * floor at the missed load, the full load above all, answers it.
 */
function missRepeats(id: number, session: EasedSession, name: string, ids: number[], work: EasedWork): boolean {
  const miss = missOn(id, session, name, ids, work);
  const full = session.card ? lighterOnCard(id, name)?.weight : lighterThan(session, ids, work);
  if (!miss) return false;
  const bar = { ...miss, load: full != null ? Math.min(miss.load, full) : miss.load };
  if (answered(bar, ids, work, session.date, null)) return false;
  const since = windowFrom(session);
  const before = [...work.sessions]
    .filter(([, one]) => !one.recovery && one.date < session.date && one.date >= since)
    .sort(([, a], [, b]) => (a.date < b.date ? 1 : -1));
  const strength = (sets: LoggedSet[]) =>
    Math.max(0, ...sets.map((set) => (Number(set.reps) > 0 ? epleyLoad(Number(set.weight), Number(set.reps)) : 0)));
  const last = workOf(session, ids);
  let [later, drops] = [last, 0];
  for (const [key, one] of before) {
    const sets = workOf(one, ids);
    const earlier = sets.length ? missOn(key, one, name, ids, work) : null;
    if (!earlier) continue; // another lift's day, or one that says nothing
    if (answered(earlier, ids, work, one.date, session.date)) return false;
    if (session.card) return true;
    if (topOf(later) > topOf(sets) || strength(later) >= strength(sets)) return false;
    later = sets;
    if (++drops >= SLIDE_DROPS && strength(last) < strength(sets) * (1 - SLIDE_TOTAL)) return true;
  }
  return false;
}

/**
 * Did WE ask for less of this lift in this session, and did they do less? `recovery` for a
 * recovery week's work, `eased` for a day the read or the card made lighter, null for an
 * ordinary exposure. Work that reached the full load for the card's reps is ordinary
 * whatever was asked, and so is a floor missed again and again on eased days. THE one
 * answer: every reader that would lower a load, count a shortfall, or call a stall or a
 * slide asks it first.
 */
export function exposureEasing(sessionId: number, name: string): "recovery" | "eased" | null {
  const sid = Number(sessionId);
  if (!sessionCountsTowardLiftTrajectory(sid)) return "recovery";
  const lift = lineageOf(name);
  const { ids } = lift;
  if (!ids.length) return null;
  const work = easedWorkOf(lift);
  const session = work.sessions.get(sid);
  if (!session) return null;
  const sets = workOf(session, ids);
  if (session.card) {
    const asked = lighterOnCard(sid, name);
    if (!asked) return null;
    const full = sets.some((set) =>
      asked.seconds != null
        ? Number(set.duration_sec) >= asked.seconds
        : asked.weight != null &&
          loadAtOrAbove(set.weight ?? 0, asked.weight) &&
          (set.reps == null || Number(set.reps) >= (asked.rep_low ?? 1))
    );
    if (full) return null;
    if (asked.step_back != null) {
      const reached = asked.step_back;
      return sets.some((set) => Number(asked.seconds != null ? set.duration_sec : set.reps) >= reached)
        ? "eased"
        : null;
    }
    if (asked.recovery) return "recovery";
    return missRepeats(sid, session, name, ids, work) ? null : "eased";
  }
  if (lighterThan(session, ids, work) == null) return null;
  if (session.recovery) return "recovery";
  return missRepeats(sid, session, name, ids, work) ? null : "eased";
}

/** A step back they could not finish: a real test, and the answer to the heavier work before it. */
export function fellShortOfStepBack(sessionId: number, name: string): boolean {
  const lift = lighterOnCard(sessionId, name);
  if (lift?.step_back == null || lift.weight == null || !exposureCounts(sessionId, name)) return false;
  const own = lineageOf(name);
  const { ids } = own;
  const weights = (easedWorkOf(own).sessions.get(Number(sessionId))?.sets ?? [])
    .filter((set) => set.weight != null && ids.includes(Number(set.exercise_id)))
    .map((set) => Number(set.weight));
  return weights.length > 0 && Math.max(...weights) < lift.weight;
}

// The sessions whose card took this lift's own step back and that logged it, newest first.
function stepBacksOf(name: string): Array<{ id: number; date: string }> {
  const lift = lineageOf(name);
  const { sessions, liftedOn } = easedWorkOf(lift);
  const { ids } = lift;
  const out: Array<{ id: number; date: string }> = [];
  for (const [id, session] of sessions) {
    if (!session.card?.some((one) => one.lift.step_back != null)) continue;
    if (lighterOnCard(id, name)?.step_back == null) continue;
    if (ids.some((one) => liftedOn.get(session.date)?.has(one))) out.push({ id, date: session.date });
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : -1));
}

/**
 * The last day we stepped this lift back. A stall or a slide is judged on the work since:
 * the step back answered what came before it, so the same sessions never ask for another.
 */
export function steppedBackOn(name: string, through: string): string | null {
  return stepBacksOf(name).find((row) => row.date <= through)?.date ?? null;
}

/** Was the lift's latest session run from a card we made? Then the next card can carry a step back. */
export function trainsFromCard(name: string): boolean {
  const { ids } = lineageOf(name);
  if (!ids.length) return false;
  const row = db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM daily_session_compositions c
                       WHERE c.session_id = s.id AND c.status = 'active' AND c.source <> 'athlete_override') AS carded
         FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
        WHERE ls.exercise_id IN (${ids.map(() => "?").join(",")}) ORDER BY s.date DESC, s.id DESC LIMIT 1`
    )
    .get(...ids) as { carded: number } | undefined;
  return row?.carded === 1;
}

const STEP_BACK_STANDS_DAYS = 84;
/** Has the lift come in short of a step back taken since `since` (at most a season ago)? */
export function shortStepBackSince(name: string, since: string | null, through: string): boolean {
  const season = addDaysISO(through, -STEP_BACK_STANDS_DAYS) ?? through;
  const from = since != null && since > season ? since : season;
  return stepBacksOf(name).some((row) => row.date >= from && row.date <= through && fellShortOfStepBack(row.id, name));
}

/** Is this session a fair test of the lift: neither a recovery dose nor work we made lighter? */
export function exposureCounts(sessionId: number, name: string): boolean {
  return exposureEasing(sessionId, name) == null;
}

/**
 * The newest session that speaks for the lift, from rows newest first: an eased one is
 * stepped over, so the work before it still stands. A recovery session is kept — the
 * prescription holds on it. When every session was eased, the newest is all there is.
 */
export function latestSpeakingSession<T extends { id: number }>(rows: readonly T[], name: string): T | undefined {
  return rows.find((row) => exposureEasing(Number(row.id), name) !== "eased") ?? rows[0];
}
/** How many recent sessions a reader looks through for one that speaks. */
export const SPEAKING_LOOKBACK = 40;

// `through` is the day being read. liftStates() already scopes which lifts EXIST
// as of that date, but every grade underneath it was computed from the full
// history — so a read of an earlier date graded the lift, its trend and its
// push/hold/deload status from sets logged AFTER it. Same bug class as the
// programState/trainingSignals date-scoping, one layer down.
// Also the counter the whole-person trajectory read asks when it tests whether
// an explanation for a slide has outlived itself: "how many times was this lift
// ACTUALLY trained since?" — where a compliant recovery week must not be
// mistaken for exposure. One counter, one answer.
export function comparableLiftDates(name: string, through: string): Set<string> {
  return requestMemo(
    `comparable_lift_dates:${through}:${name}`,
    () => comparableLiftDatesRead(name, through),
    (dates) => new Set(dates)
  );
}

function comparableLiftDatesRead(name: string, through: string): Set<string> {
  // Alias- and lineage-aware, so this counter, getProgress and recentWorkingWeight
  // read the SAME series (a bodyweight-ladder row keeps the rungs it replaced).
  const ids = lineageOf(name).ids;
  if (!ids.length) return new Set<string>();
  const rows = db
    .prepare(
      `SELECT DISTINCT s.id AS session_id, s.date AS date
       FROM logged_sets ls
       JOIN sessions s ON s.id = ls.session_id
      WHERE ls.exercise_id IN (${ids.map(() => "?").join(",")}) AND s.date <= ?
      ORDER BY s.date, s.id`
    )
    .all(...ids, through) as any[];
  return new Set(rows.filter((row) => exposureCounts(Number(row.session_id), name)).map((row) => String(row.date)));
}
