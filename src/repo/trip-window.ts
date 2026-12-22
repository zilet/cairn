// The dates a trip covers: the ONE detector behind every "a trip confounds this" rule (the
// under-fuelling read, a lift done on borrowed equipment, travel days, equipment away).
// A leaf: only the DB and calendar arithmetic, so a read below the coaching graph can ask.
import { db } from "../db.js";
import { addDaysISO } from "./shared.js";

export const OPEN_TRIP_MAX_DAYS = 21;

export function tripWindowEnd(row: any): string | null {
  const start = row?.start_date ? String(row.start_date) : null;
  const ends = [row?.end_date, row?.resolved_at].filter(Boolean).map(String);
  if (!ends.length) return start ? addDaysISO(start, OPEN_TRIP_MAX_DAYS) : null;
  return ends.sort()[0];
}
export function tripRows(from: string, to: string): any[] {
  try {
    return db
      .prepare(
        `SELECT title, meta_json, start_date, end_date, resolved_at FROM context_events
          WHERE kind = 'trip' AND (archived IS NULL OR archived = 0)
            AND (start_date IS NULL OR start_date <= ?)
            AND (end_date IS NULL OR end_date >= ?)
            AND (resolved_at IS NULL OR resolved_at >= ?)`
      )
      .all(to, from, from) as any[];
  } catch {
    return [];
  }
}

/** The last day the trip still touches: the morning they woke up away counts, though they train at home that day (`meta.left_on`, a stay they left by noon). */
function tripTouchEnd(row: any): string | null {
  const end = tripWindowEnd(row);
  try {
    const left = JSON.parse(String(row?.meta_json ?? "null"))?.left_on;
    if (end && end === String(row.end_date ?? "") && left === addDaysISO(end, 1)) return left;
  } catch {
    /* no meta to read: the trip ends where it ends */
  }
  return end;
}
/** Does a trip still explain how `iso` felt? The days away and the day they came home. */
export function tripTouchesDay(iso: string): boolean {
  return tripRows(addDaysISO(iso, -1) ?? iso, iso).some((row) => {
    const end = tripTouchEnd(row);
    return end == null || end >= iso;
  });
}
export function tripCoversDay(iso: string): boolean {
  return tripRows(iso, iso).some((row) => {
    const end = tripWindowEnd(row);
    return end == null || end >= iso;
  });
}
export function travelWindowDates(since: string, today: string): Set<string> {
  const out = new Set<string>();
  for (const row of tripRows(addDaysISO(since, -1) ?? since, today)) {
    const from = row.start_date && String(row.start_date) > since ? String(row.start_date) : since;
    const end = tripTouchEnd(row);
    const to = end && end < today ? end : today;
    for (let d: string | null = from; d && d <= to; d = addDaysISO(d, 1)) out.add(d);
  }
  return out;
}
