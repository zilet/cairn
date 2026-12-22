// ============================================================================
// recovery-ask.ts — where the "do you want a lighter week?" question stands.
//
// The loaded weeks can earn a lighter week (program-state.ts). Until the athlete has it,
// that is a question, and a question is not a brake: silence must never cost them their
// strength. So `deload-due` eases days only while it is news or on its way:
//   - `announced`: the week is set up and lands on its Monday; the days before it ease;
//   - `waiting`: it is held for their yes. Days read as they would without it;
//   - `declined`: they said no in this block. Same;
//   - `aged`: background work is off, so nobody asks, and the week of lighter days it was
//     good for has passed. The next multiple of the streak brings it back.
// An ask nobody answered closes after ASK_WAIT_DAYS and, like a no that has run its
// course, spends its evidence: only the loaded weeks since then count toward the next one.
// Safety-grade news re-opens a no (recovery-refusal.ts). Read-only.
// ============================================================================
import { db } from "../db.js";
import {
  latestRecoveryRefusalOn,
  newSafetyGradeSignalSince,
  recoveryWeekMayBeAnnounced,
  recoveryWeekRefusedOn,
} from "./recovery-refusal.js";
import { copyFlat, requestMemo } from "./request-memo.js";
import { RECOVERY_WEEK_INSTRUCTION_PREFIX } from "./recovery-week-ledger.js";
import { daysBetweenISO, stampLocalDay } from "./shared.js";

/** How long an unanswered ask waits: the length of the week it offers. */
export const ASK_WAIT_DAYS = 7;

export type RecoveryAskState = "announced" | "waiting" | "declined" | "open";

/** Where the question stands on `date`. A read that fails says `open`: today's ordinary read. */
export function recoveryAskState(date: string): RecoveryAskState {
  try {
    const statuses = (
      db
        .prepare(
          `SELECT DISTINCT d.status AS status, p.created_at AS asked
             FROM plan_proposals p JOIN brain_decisions d
               ON d.source_ref_type = 'plan_proposal' AND d.source_ref_key = CAST(p.id AS TEXT)
            WHERE p.status = 'draft' AND p.instruction LIKE ?
              AND d.status IN ('review', 'announced', 'pending')`
        )
        .all(`${RECOVERY_WEEK_INSTRUCTION_PREFIX}%`) as Array<{ status: string; asked: string }>
    )
      .filter((row) => String(stampLocalDay(row.asked) ?? "") <= date)
      .map((row) => row.status);
    if (statuses.includes("announced") || statuses.includes("pending")) return "announced";
    if (statuses.includes("review")) return "waiting";
    return recoveryRefusalStanding(date) == null ? "open" : "declined";
  } catch {
    return "open";
  }
}

/** Is a lighter week earned and not a question left open, refused or gone unasked? */
export function deloadEarnedNow(
  meso: { deload_evidence?: unknown; deload_question?: unknown } | null | undefined
): boolean {
  return meso?.deload_evidence === true && meso.deload_question == null;
}

/** With background work off nothing here ever asks, so nothing ever settles the question. */
export function nobodyAsks(): boolean {
  try {
    const row = db.prepare(`SELECT proactive_enabled AS on_ FROM settings WHERE id = 1`).get() as
      | { on_?: number | null }
      | undefined;
    return row?.on_ === 0;
  } catch {
    return false;
  }
}

// The no that stands on `date`, read once for both questions here: their refusal in this
// block with nothing safety-grade since.
function recoveryRefusalStanding(date: string): string | null {
  return requestMemo(
    `recovery_refusal_standing:${date}`,
    () => {
      const answer = recoveryWeekMayBeAnnounced(date);
      return answer.allowed ? null : answer.refused_on;
    },
    copyFlat
  );
}

/** The day the last unanswered ask closed, as stamped on its draft (`recovery_week.lapsed_on`). */
function lastLapseOn(date: string): string | null {
  const row = db
    .prepare(
      `SELECT MAX(json_extract(parsed_json, '$.recovery_week.lapsed_on')) AS day FROM plan_proposals
        WHERE status = 'superseded' AND instruction LIKE ? AND json_valid(parsed_json)
          AND json_extract(parsed_json, '$.recovery_week.lapsed_on') <= ?`
    )
    .get(`${RECOVERY_WEEK_INSTRUCTION_PREFIX}%`, date) as { day?: string | null } | undefined;
  return row?.day ?? null;
}

/**
 * How many whole weeks of fresh evidence there can be since the question was last closed,
 * or null when it never was (or longer ago than the `streak` weeks being asked about, which
 * changes nothing). A no still standing is `declined` above, not counted here.
 */
export function weeksSinceAskClosed(date: string, streak: number): number | null {
  try {
    const weeksAgo = (day: string | null) => {
      const age = day == null ? null : daysBetweenISO(date, day);
      return age == null ? null : Math.max(0, Math.floor(age / 7));
    };
    const lapsed = weeksAgo(lastLapseOn(date));
    const no = latestRecoveryRefusalOn();
    const refused = no != null && no <= date ? weeksAgo(no) : null;
    // What came after a no is only asked when that no could shorten the streak. One in this
    // block either still stands or was reopened by news: it closed nothing.
    const spentNo =
      refused != null &&
      refused < Math.min(streak, lapsed ?? streak) &&
      recoveryWeekRefusedOn(date) == null &&
      !newSafetyGradeSignalSince(String(no), date)
        ? refused
        : null;
    return spentNo ?? (lapsed != null && lapsed < streak ? lapsed : null);
  } catch {
    return null;
  }
}
