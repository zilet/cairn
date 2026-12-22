// @ts-check
// Run-only display helpers (min/km pace, riders' km/h, the PR distance label), kept out of
// the eager shell: only the Program's endurance read uses them (LAZY, "train" bundle).
// Distances and paces in the athlete's units go through CairnFmt (ui-format.ts).
{
// ---------- endurance formatting (min/km pace, distance, plain-word trend) ----------
// All null-safe. Pace is min/km -> "m:ss/km". Never a score, never a grade.
function fmtPaceKm(minPerKm: unknown): string {
  const v = Number(minPerKm);
  if (!Number.isFinite(v) || v <= 0) return "—";
  const m = Math.floor(v);
  const s = Math.round((v - m) * 60);
  // 60s rounding carry
  const mm = s === 60 ? m + 1 : m;
  const ss = s === 60 ? 0 : s;
  return `${mm}:${String(ss).padStart(2, "0")}`;
}

// Speed in km/h (the metric riders read, the counterpart to a runner's min/km).
// Null-safe, one decimal. Never a score.
function fmtSpeedKmh(kmh: unknown): string {
  const v = Number(kmh);
  if (!Number.isFinite(v) || v <= 0) return "—";
  return Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : (Math.round(v * 10) / 10).toFixed(1);
}

// A stored min/km pace in the athlete's units, with its suffix ("7:23 /mi"). "" for none.
function fmtPaceUnit(minPerKm: unknown, units?: unknown): string {
  const sec = Number(minPerKm) * 60;
  if (!Number.isFinite(sec) || sec <= 0) return "";
  const u = units ?? CairnFmt.units().distance;
  return `${CairnFmt.pace(sec, u)} ${fmtRunUnitSuffix(u)}`;
}

// A stored km/h speed in the athlete's units ("24.5 km/h", "15.2 mph").
function fmtSpeedUnit(kmh: unknown, units?: unknown): string {
  const u = runUnits(units ?? CairnFmt.units().distance);
  return `${fmtSpeedKmh(CairnFmt.toUnit(kmh, u))} ${u === "mi" ? "mph" : "km/h"}`;
}

// Human label for a standard PR distance (1/5/10/half/full + anything else).
function prDistLabel(km: unknown): string {
  const v = Number(km);
  if (Math.abs(v - 21.0975) < 0.01) return "Half";
  if (Math.abs(v - 42.195) < 0.01) return "Full";
  // A race distance keeps its name ("5K") for a miles athlete; a mile reads as one.
  if (CairnFmt.units().distance !== "mi") return CairnFmt.distance(v);
  return Math.abs(v - Math.round(v)) < 0.05 ? `${Math.round(v)}K` : CairnFmt.distance(v);
}

Object.assign(globalThis, { fmtPaceKm, fmtSpeedKmh, fmtPaceUnit, fmtSpeedUnit, prDistLabel });
}
