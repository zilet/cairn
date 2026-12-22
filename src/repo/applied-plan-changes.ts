// What the applied proposals changed, parsed ONCE for the request.
//
// Several per-lift reads (how often was this lift stepped, deloaded, re-ranged; the
// calibration's "progressions since") each walked the whole applied ledger and parsed
// every row of it, so a plan of twenty lifts parsed it dozens of times. They share this
// one pass; each keeps its own window and its own test of a change.
import { db } from "../db.js";
import { requestMemo } from "./request-memo.js";
import { localDayOfStamp } from "./shared.js";

export interface AppliedPlanChanges {
  /** The athlete's local day it was written (`created_at` is UTC, so SQLite cannot say). */
  day: string;
  changes: readonly any[];
}

/** Every applied proposal that parses and carries a readable date. Shared: never write to it. */
export function appliedPlanChanges(): readonly AppliedPlanChanges[] {
  return requestMemo("applied_plan_changes", appliedPlanChangesRead, (rows) => rows);
}

function appliedPlanChangesRead(): readonly AppliedPlanChanges[] {
  const rows = db
    .prepare(`SELECT parsed_json, created_at FROM plan_proposals WHERE status = 'applied' AND parsed_json IS NOT NULL`)
    .all() as Array<{ parsed_json: string; created_at: string }>;
  const out: AppliedPlanChanges[] = [];
  for (const row of rows) {
    const day = localDayOfStamp(row.created_at);
    if (day == null) continue;
    try {
      const changes = JSON.parse(row.parsed_json)?.changes;
      out.push({ day, changes: Array.isArray(changes) ? changes : [] });
    } catch {
      // An unreadable row says nothing.
    }
  }
  return out;
}
