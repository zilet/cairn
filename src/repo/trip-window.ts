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
export function tripCoversDay(iso: string): boolean {
  return tripRows(iso, iso).some((row) => {
    const end = tripWindowEnd(row);
    return end == null || end >= iso;
  });
}
export function travelWindowDates(since: string, today: string): Set<string> {
  const out = new Set<string>();
  for (const row of tripRows(since, today)) {
    const from = row.start_date && String(row.start_date) > since ? String(row.start_date) : since;
    const end = tripWindowEnd(row);
    const to = end && end < today ? end : today;
    for (let d: string | null = from; d && d <= to; d = addDaysISO(d, 1)) out.add(d);
  }
  return out;
}
