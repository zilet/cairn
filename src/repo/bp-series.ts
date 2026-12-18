// Keep observations with their setting. A home comparison needs two distinct
// series; a run of readings on one day still describes one occasion.
import { SETTLED_MIN_DAYS, SETTLED_WINDOW_DAYS } from "./blood-pressure-read.js";
import { daysBetweenISO } from "./shared.js";

type Reading = { id: number; measured_at: string; systolic: number; diastolic: number; source?: string };
function setting(row: Reading) {
  const source = (row.source || "").toLowerCase();
  if (["mychart", "clinic", "clinical", "office", "ccda"].includes(source)) return "clinic";
  if (["manual", "home", "omron", "garmin", "chat"].includes(source)) return "home";
  return "other";
}
function day(row: Reading) {
  return String(row.measured_at).slice(0, 10);
}
function summarize(rows: Reading[]) {
  if (!rows.length) return null;
  const mean = (k: "systolic" | "diastolic") => Math.round(rows.reduce((sum, row) => sum + Number(row[k]), 0) / rows.length);
  return {
    systolic: mean("systolic"),
    diastolic: mean("diastolic"),
    start: day(rows[0]),
    at: day(rows[rows.length - 1]),
    days: new Set(rows.map(day)).size,
    readings: rows.length,
  };
}
export function bpSeries(rows: Reading[]) {
  const sorted = (Array.isArray(rows) ? rows : [])
    .filter(
      (r) =>
        r &&
        /^\d{4}-\d\d-\d\d/.test(String(r.measured_at)) &&
        Number.isFinite(Number(r.systolic)) &&
        Number.isFinite(Number(r.diastolic))
    )
    .slice()
    .sort((a, b) => a.measured_at.localeCompare(b.measured_at));
  const homes = sorted.filter((r) => setting(r) === "home");
  const latestHome = homes.at(-1);
  const current = latestHome
    ? homes.filter((r) => (daysBetweenISO(day(latestHome), day(r)) ?? Infinity) < SETTLED_WINDOW_DAYS)
    : [];
  const home = summarize(current);
  let baseline = null;
  if (home && home.days >= SETTLED_MIN_DAYS) {
    const earlier = homes.filter((r) => day(r) < home.start);
    for (const date of new Set(earlier.map(day))) {
      const window = earlier.filter(
        (r) => day(r) >= date && (daysBetweenISO(day(r), date) ?? Infinity) < SETTLED_WINDOW_DAYS
      );
      const candidate = summarize(window);
      if (candidate && candidate.days >= SETTLED_MIN_DAYS) {
        baseline = candidate;
        break;
      }
    }
  }
  const clinics = sorted.filter((r) => setting(r) === "clinic");
  return {
    home,
    baseline,
    clinic: clinics.at(-1) ?? null,
    clinicSeries: summarize(clinics),
    latest: sorted.at(-1) ?? null,
  };
}
