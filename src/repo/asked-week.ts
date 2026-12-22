// The last whole-week rewrite in force, when the athlete asked for it: read by the week map
// (plan-selection.ts, which then lays the days in the order given) and by the evidence a
// day's pick rests on (day-pick.ts). A leaf over the decision ledger.
import { db } from "../db.js";

export function lastAskedWeek(): { at: string; day_count: number } | null {
  try {
    const row = db
      .prepare(
        `SELECT context_json, COALESCE(applied_at, created_at) AS at, json_extract(action_json, '$.day_count') AS day_count FROM brain_decisions
          WHERE kind = 'training_structure' AND domain = 'training' AND status = 'applied' AND reverted_at IS NULL
            AND json_extract(action_json, '$.plan_proposal_id') IS NOT NULL
            AND json_extract(action_json, '$.day_count') IS NOT NULL
          ORDER BY COALESCE(applied_at, created_at) DESC, id DESC LIMIT 1`
      )
      .get() as { context_json: string | null; at: string; day_count: number } | undefined;
    if (!row) return null;
    const context = JSON.parse(row.context_json || "{}");
    return context.explicit_user_request === true || context.athlete_requested_restructure === true
      ? { at: String(row.at), day_count: Number(row.day_count) }
      : null;
  } catch {
    return null;
  }
}
