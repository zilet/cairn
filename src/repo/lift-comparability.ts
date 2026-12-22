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
import { finite } from "../lib/numbers.js";
import { progressionLineageIds, resolveExerciseName } from "./exercise-canon.js";
import { loadAtOrAbove } from "./outcome-comparability.js";
import { copyFlat, requestMemo } from "./request-memo.js";
import { recoverySessionDose } from "./training-read.js";
import { currentTrainingDataVersion, registerTrainingCacheClear } from "./training-cache.js";

// A deliberately reduced, compliant recovery exposure is not a failed strength
// test. Keep the raw log intact, but exclude that session from comparable-lift
// trajectory math. Above-plan / overdosed / unknown sessions remain ordinary
// evidence. The recovery-dose ledger is the one policy owner for this decision.
//
// The answer is derived from the session's LOGGED sets against its prescription,
// so it moves as sets are logged: a session that read compliant at set three can
// read overdosed at set eight. The memo therefore keys on the same training-data
// version every production write bumps — the sibling memos (getProgramState and
// friends) fold that counter into their key for exactly this reason. The
// registered clear stays for the test isolate, which wipes tables out of band and
// resets the counter to zero, so a version match alone cannot be trusted there.
const trajectorySessionEligibility = new Map<number, KeptRead<boolean>>();
registerTrainingCacheClear(() => trajectorySessionEligibility.clear());

export function sessionCountsTowardLiftTrajectory(sessionId: number): boolean {
  const id = Number(sessionId);
  const slot = keptRead(
    trajectorySessionEligibility.get(id),
    "",
    () => String(currentTrainingDataVersion()),
    () => recoverySessionDose(id).classification !== "compliant"
  );
  trajectorySessionEligibility.set(id, slot);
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

interface EasedCard {
  recovery: boolean;
  lifts: EasedLift[];
}

const easedCards = new Map<number, KeptRead<EasedCard | null>>();
const givenReads = new Map<number, KeptRead<boolean>>();
registerTrainingCacheClear(() => {
  easedCards.clear();
  givenReads.clear();
});

// The lifts this session's card asked for less of, and what it would otherwise have asked
// (`eased_lifts`, stamped where the card is composed). A card from before the stamp says
// only that its day was capped: a lift clearly above that card was not eased work.
const UNSTAMPED_MARGIN = 1.05;
function easedCard(sessionId: number): EasedCard | null {
  const slot = keptRead(
    easedCards.get(sessionId),
    "",
    () => String(currentTrainingDataVersion()),
    () => easedCardRead(sessionId)
  );
  easedCards.set(sessionId, slot);
  return slot.value;
}

function easedCardRead(sessionId: number): EasedCard | null {
  try {
    const row = db
      .prepare(
        `SELECT source, items_json, constraints_json, provenance_json FROM daily_session_compositions
          WHERE session_id = ? AND status = 'active' ORDER BY version DESC LIMIT 1`
      )
      .get(sessionId) as
      | { source: string; items_json: string; constraints_json: string | null; provenance_json: string | null }
      | undefined;
    // Their own session is their own prescription.
    if (!row || row.source === "athlete_override") return null;
    const decision =
      JSON.parse(row.provenance_json ?? "null")?.daily_decision ??
      JSON.parse(row.constraints_json ?? "null")?.daily_decision;
    const recovery = decision?.recovery_cycle != null;
    const stamped = JSON.parse(row.provenance_json ?? "null")?.eased_lifts;
    if (Array.isArray(stamped)) return { recovery, lifts: stamped };
    if (decision?.caps?.intensity !== "easy" && decision?.caps?.intensity !== "deload") return null;
    const items = JSON.parse(row.items_json);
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
    return lifts.length ? { recovery, lifts } : null;
  } catch {
    return null;
  }
}

function exerciseIdOf(name: string): number | null {
  try {
    return resolveExerciseName(name).exercise_id ?? null;
  } catch {
    return null;
  }
}

/** Did the day itself make this lift lighter on the session's card? */
export function cardEasedLift(sessionId: number, name: string): (EasedLift & { recovery: boolean }) | null {
  const lift = lighterOnCard(sessionId, name);
  return lift && lift.step_back == null ? lift : null;
}

function lighterOnCard(sessionId: number, name: string): (EasedLift & { recovery: boolean }) | null {
  if (!couldBeEased(Number(sessionId))) return null;
  const card = easedCard(Number(sessionId));
  if (!card) return null;
  const id = exerciseIdOf(name);
  const lift = card.lifts.find((l) => (id != null ? exerciseIdOf(l.exercise) === id : l.exercise === name));
  return lift ? { ...lift, recovery: card.recovery } : null;
}

// Was the read they opened that day an easy or rest one? The last one written before their
// first set; a read written after the work is commentary on it.
function givenAnEasyRead(sessionId: number, date: string): boolean {
  const slot = keptRead(
    givenReads.get(sessionId),
    date,
    () => String(currentTrainingDataVersion()),
    () => {
      try {
        const row = db
          .prepare(
            `SELECT json_extract(action_json, '$.kind') AS kind FROM brain_decisions
              WHERE source_ref_type = 'day_read' AND source_ref_key = ? AND kind = 'day_read'
                AND json_extract(action_json, '$.kind') IN ('train', 'easy', 'rest')
                AND created_at < COALESCE((SELECT MIN(created_at) FROM logged_sets WHERE session_id = ?), '9999')
              ORDER BY created_at DESC, id DESC LIMIT 1`
          )
          .get(date, sessionId) as { kind?: string } | undefined;
        return row?.kind === "easy" || row?.kind === "rest";
      } catch {
        return false;
      }
    }
  );
  givenReads.set(sessionId, slot);
  return slot.value;
}

// With no card to say what the full load was: clearly under what they handled lately.
const UNCARDED_WINDOW_DAYS = 42;
const UNCARDED_LIGHTER = 0.95;

/**
 * Did WE ask for less of this lift in this session, and did they do less? `recovery` for a
 * recovery week's work, `eased` for a day the read or the card made lighter, null for an
 * ordinary exposure. Work that reached the full load for the card's reps is ordinary
 * whatever was asked. THE one answer: every reader that would lower a load, count a
 * shortfall, or call a stall or a slide asks it first.
 */
export function exposureEasing(sessionId: number, name: string): "recovery" | "eased" | null {
  const id = Number(sessionId);
  return requestMemo(`exposure_easing:${id}:${name}`, () => exposureEasingRead(id, name), copyFlat);
}

// Most sessions were never made lighter: the ones that could have been, in one read.
const ON_A_RECOVERY_DAY = `EXISTS (SELECT 1 FROM recovery_cycles r
                                WHERE r.status <> 'canceled' AND s.date >= r.effective_on AND s.date < r.exit_on)`;
let mayBeEased: KeptRead<Set<number> | null> | null = null;
registerTrainingCacheClear(() => {
  mayBeEased = null;
});
function couldBeEased(sessionId: number): boolean {
  mayBeEased = keptRead(
    mayBeEased,
    "",
    () => String(currentTrainingDataVersion()),
    () => {
      try {
        const rows = db
          .prepare(
            `SELECT c.session_id AS id FROM daily_session_compositions c
              WHERE c.status = 'active' AND c.source <> 'athlete_override'
                AND CASE WHEN json_type(c.provenance_json, '$.eased_lifts') = 'array'
                         THEN json_array_length(c.provenance_json, '$.eased_lifts') > 0
                         ELSE COALESCE(json_extract(c.provenance_json, '$.daily_decision.caps.intensity'),
                                       json_extract(c.constraints_json, '$.daily_decision.caps.intensity'))
                              IN ('easy', 'deload') END
             UNION
             SELECT s.id FROM sessions s
              WHERE (s.date IN (SELECT source_ref_key FROM brain_decisions
                                WHERE source_ref_type = 'day_read' AND kind = 'day_read'
                                  AND json_extract(action_json, '$.kind') IN ('easy', 'rest')) OR ${ON_A_RECOVERY_DAY})
                AND NOT EXISTS (SELECT 1 FROM daily_session_compositions c
                                 WHERE c.session_id = s.id AND c.status = 'active')`
          )
          .all() as Array<{ id: number }>;
        return new Set(rows.map((row) => Number(row.id)));
      } catch {
        return null;
      }
    }
  );
  return mayBeEased.value?.has(sessionId) ?? true; // unreadable: ask session by session
}

function exposureEasingRead(sessionId: number, name: string): "recovery" | "eased" | null {
  if (!sessionCountsTowardLiftTrajectory(sessionId)) return "recovery";
  if (!couldBeEased(sessionId)) return null;
  const ids = progressionLineageIds(name);
  if (!ids.length) return null;
  const inIds = ids.map(() => "?").join(",");
  const asked = lighterOnCard(sessionId, name);
  if (asked) {
    const sets = db
      .prepare(
        `SELECT weight, reps, duration_sec FROM logged_sets WHERE session_id = ? AND exercise_id IN (${inIds})`
      )
      .all(sessionId, ...ids) as Array<{ weight: number | null; reps: number | null; duration_sec: number | null }>;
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
      return sets.some((set) => Number(asked.seconds != null ? set.duration_sec : set.reps) >= reached) ? "eased" : null;
    }
    return asked.recovery ? "recovery" : "eased";
  }
  const session = db
    .prepare(
      `SELECT s.date AS date,
              EXISTS (SELECT 1 FROM daily_session_compositions c
                       WHERE c.session_id = s.id AND c.status = 'active') AS carded,
              ${ON_A_RECOVERY_DAY} AS recovery
         FROM sessions s WHERE s.id = ?`
    )
    .get(sessionId) as { date?: string; carded?: number; recovery?: number } | undefined;
  if (!session?.date || session.carded) return null;
  if (!session.recovery && !givenAnEasyRead(sessionId, String(session.date))) return null;
  const best = db
    .prepare(
      `SELECT MAX(CASE WHEN s.id = ? THEN ls.weight END) AS top,
              MAX(CASE WHEN s.date < ? THEN ls.weight END) AS prior
         FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
        WHERE ls.exercise_id IN (${inIds}) AND ls.weight > 0 AND ls.reps > 0
          AND s.date <= ? AND s.date >= date(?, ?)`
    )
    .get(sessionId, session.date, ...ids, session.date, session.date, `-${UNCARDED_WINDOW_DAYS} days`) as {
    top: number | null;
    prior: number | null;
  };
  return best?.top != null && best.prior != null && best.top < best.prior * UNCARDED_LIGHTER
    ? session.recovery
      ? "recovery"
      : "eased"
    : null;
}

/** A step back they could not finish: a real test, and the answer to the heavier work before it. */
export function fellShortOfStepBack(sessionId: number, name: string): boolean {
  const lift = lighterOnCard(sessionId, name);
  if (lift?.step_back == null || lift.weight == null || !exposureCounts(sessionId, name)) return false;
  const ids = progressionLineageIds(name);
  if (!ids.length) return false;
  const top = db
    .prepare(`SELECT MAX(weight) AS top FROM logged_sets WHERE session_id = ? AND exercise_id IN (${ids.map(() => "?").join(",")})`)
    .get(sessionId, ...ids) as { top: number | null };
  return top?.top != null && top.top < lift.weight;
}

// The days a lift took its own step back on the card, newest first, in one read.
let stepBacks: KeptRead<Array<{ date: string; exercise: string }>> | null = null;
registerTrainingCacheClear(() => {
  stepBacks = null;
});
/**
 * The last day we stepped this lift back. A stall or a slide is judged on the work since:
 * the step back answered what came before it, so the same sessions never ask for another.
 */
export function steppedBackOn(name: string, through: string): string | null {
  stepBacks = keptRead(
    stepBacks,
    "",
    () => String(currentTrainingDataVersion()),
    () => {
      try {
        return db
          .prepare(
            `SELECT s.date AS date, json_extract(lift.value, '$.exercise') AS exercise
               FROM daily_session_compositions c JOIN sessions s ON s.id = c.session_id,
                    json_each(c.provenance_json, '$.eased_lifts') lift
              WHERE c.status = 'active' AND c.source <> 'athlete_override'
                AND json_extract(lift.value, '$.step_back') IS NOT NULL
              ORDER BY s.date DESC`
          )
          .all() as Array<{ date: string; exercise: string }>;
      } catch {
        return [];
      }
    }
  );
  if (!stepBacks.value.length) return null;
  const id = exerciseIdOf(name);
  const ids = progressionLineageIds(name);
  const hit = stepBacks.value.find(
    (row) =>
      row.date <= through &&
      (id != null ? exerciseIdOf(row.exercise) === id : row.exercise === name) &&
      ids.length > 0 &&
      loggedOn(row.date, ids)
  );
  return hit?.date ?? null;
}

/** Was the lift's latest session run from a card we made? Then the next card can carry a step back. */
export function trainsFromCard(name: string): boolean {
  const ids = progressionLineageIds(name);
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
  if (steppedBackOn(name, through) == null) return false;
  const ids = progressionLineageIds(name);
  const rows = db
    .prepare(
      `SELECT DISTINCT s.id AS id FROM sessions s JOIN logged_sets ls ON ls.session_id = s.id
        WHERE s.date >= MAX(date(?, ?), ?) AND s.date <= ? AND ls.exercise_id IN (${ids.map(() => "?").join(",")})`
    )
    .all(through, `-${STEP_BACK_STANDS_DAYS} days`, since ?? "", through, ...ids) as Array<{ id: number }>;
  return rows.some((row) => fellShortOfStepBack(Number(row.id), name));
}

function loggedOn(date: string, ids: readonly number[]): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
          WHERE s.date = ? AND ls.exercise_id IN (${ids.map(() => "?").join(",")}) LIMIT 1`
      )
      .get(date, ...ids) != null
  );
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
  // Alias- and lineage-aware, so this counter, getProgress and recentWorkingWeight
  // read the SAME series (a bodyweight-ladder row keeps the rungs it replaced).
  const ids = progressionLineageIds(name);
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
  return new Set(
    rows.filter((row) => exposureCounts(Number(row.session_id), name)).map((row) => String(row.date))
  );
}
