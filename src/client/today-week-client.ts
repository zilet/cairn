// @ts-check
// Body & recovery on Today (docs/DESIGN.md "Today"): the recovery gauges with the
// actual reading, its unit and the athlete's own band edges in words, the bodyweight
// sparkline with its goal line.
// The days of the week are the "What's ahead" strip's alone (today-strip-client.ts) —
// Today has ONE week view. Pure string builders over GET /api/recovery/baseline and the
// path's weigh-ins; every server string is escaped and no colour is written here.
// Lives in the lazy today-ahead bundle.

type TodayWeekBaseline = import("../contracts/client.js").ClientRecoveryBaselineRead;
type TodayWeekBand = import("../contracts/client.js").ClientRecoveryBaselineDimension;

(() => {
  const DOW_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  function dowOf(iso: string): number {
    const ms = Date.parse(`${String(iso).slice(0, 10)}T12:00:00Z`);
    return Number.isFinite(ms) ? new Date(ms).getUTCDay() : -1;
  }

  function addDays(iso: string, days: number): string {
    const ms = Date.parse(`${String(iso).slice(0, 10)}T12:00:00Z`);
    return Number.isFinite(ms) ? new Date(ms + days * 864e5).toISOString().slice(0, 10) : iso;
  }

  // ---------- recovery gauges ----------

  function sleepText(min: number): string {
    const m = Math.max(0, Math.round(min));
    return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}`;
  }

  function valueText(band: TodayWeekBand, value: number): string {
    if (band.key === "sleep") return sleepText(value);
    return `${Math.round(value)} ${band.key === "hrv" ? "ms" : "bpm"}`;
  }

  function bandEdges(band: TodayWeekBand): string {
    return band.key === "sleep"
      ? `${sleepText(band.p25)}–${sleepText(band.p75)}`
      : `${Math.round(band.p25)}–${Math.round(band.p75)}`;
  }

  // Which night a reading belongs to, in words. Rows are dated by the WAKE day, so the
  // read day's own row is last night and anything older is named by its night ("Wed
  // night") — an older night is never presented as last night.
  function nightWord(band: TodayWeekBand, today: string): string {
    const date = String(band.last_reading_date || "");
    if (!date) return "";
    if (date === today) return "last night";
    return `${DOW_SHORT[dowOf(addDays(date, -1))] || ""} night`;
  }

  const NAMES: Record<string, string> = { rhr: "Resting HR", hrv: "HRV", sleep: "Sleep" };

  function reading(band: TodayWeekBand | undefined): number | null {
    return band?.current != null && Number.isFinite(Number(band.current)) ? Number(band.current) : null;
  }

  // One column: the reading over its usual-range track. Last night is said once for the
  // row; an older reading names its own night here instead.
  function gaugeHtml(key: string, band: TodayWeekBand | undefined, today: string): string {
    const pct = (n: number) => `${Math.round(Math.max(0, Math.min(1, n)) * 1000) / 10}%`;
    const current = reading(band);
    const name = band?.label || NAMES[key];
    if (!band || current == null)
      return `<div class="tgauge" role="img" aria-label="${escAttr(`${name}: no reading`)}"><span class="tgauge-l">${escHtml(name)}</span><span class="tgauge-none">no reading</span></div>`;
    const left = Math.min(band.range_start, band.range_end);
    const width = Math.abs(band.range_end - band.range_start);
    const night = nightWord(band, today);
    const pin =
      band.position != null
        ? `<span class="tgauge-pin${band.hot ? " is-hot" : ""}" style="left:${pct(band.position)}"></span>`
        : "";
    const aria = `${name}: ${valueText(band, current)}${night ? `, ${night}` : ""}; usual ${bandEdges(band)}. ${band.phrase || ""}`;
    return `<div class="tgauge" role="img" aria-label="${escAttr(aria)}">
      <span class="tgauge-l">${escHtml(name)}</span>
      <span class="tgauge-v num">${escHtml(valueText(band, current))}</span>
      <span class="tgauge-bar" aria-hidden="true"><span class="tgauge-band" style="left:${pct(left)};width:${pct(width)}"></span>${pin}</span>
      <small class="tgauge-sub num">${escHtml(bandEdges(band))}</small>${night !== "last night" ? `<small class="tgauge-night">${escHtml(night || "night not known")}</small>` : ""}
    </div>`;
  }

  /** Resting HR, HRV and sleep as three columns; "" when the person has no such reading. */
  function gaugesHtml(baseline: TodayWeekBaseline | null | undefined, today: string): string {
    const dims = Array.isArray(baseline?.dimensions) ? baseline!.dimensions : [];
    const bands = ["rhr", "hrv", "sleep"].map((key) => ({
      key,
      band: dims.find((d) => d && d.key === key && Number.isFinite(Number(d.p25)) && Number.isFinite(Number(d.p75))),
    }));
    if (!bands.some(({ band }) => reading(band) != null)) return "";
    const lastNight = bands.some(({ band }) => band && reading(band) != null && nightWord(band, today) === "last night");
    return `<div class="tgauges"><p class="tgauges-k"><span>${lastNight ? "Last night" : "Latest readings"}</span><span>your usual range below</span></p>${bands
      .map(({ key, band }) => gaugeHtml(key, band, today))
      .join("")}</div>`;
  }

  // ---------- the bodyweight sparkline ----------

  /** The last weigh-ins as a tiny line with the goal as a dotted line; "" with under two points. */
  function sparkSvg(
    points: Array<{ date: string; weight_lb: number }> | null | undefined,
    goal: number | null | undefined
  ): string {
    const pts = (Array.isArray(points) ? points : []).filter((p) => p && Number.isFinite(Number(p.weight_lb)));
    if (pts.length < 2) return "";
    const W = 64;
    const H = 22;
    const values = pts.map((p) => Number(p.weight_lb));
    const g = goal != null && Number.isFinite(Number(goal)) ? Number(goal) : null;
    const all = g != null ? [...values, g] : values;
    const min = Math.min(...all);
    const max = Math.max(...all);
    const span = Math.max(max - min, 0.5);
    const y = (v: number) => Math.round((2 + (H - 4) * (1 - (v - min) / span)) * 10) / 10;
    const x = (i: number) => Math.round((2 + ((W - 6) * i) / (values.length - 1)) * 10) / 10;
    const line = values.map((v, i) => `${x(i)},${y(v)}`).join(" ");
    const goalLine = g != null ? `<line class="tspark-goal" x1="0" x2="${W}" y1="${y(g)}" y2="${y(g)}"/>` : "";
    const last = values.length - 1;
    return `<svg class="tspark" viewBox="0 0 ${W} ${H}" aria-hidden="true">${goalLine}<polyline class="tspark-line" points="${line}"/><circle class="tspark-dot" cx="${x(last)}" cy="${y(values[last])}" r="2"/></svg>`;
  }

  // (The week's stage words are the server's: Today's Horizon glance line, frame.glance.)
  const CAIRN_TODAY_WEEK = { gaugesHtml, sparkSvg, nightWord };

  Object.assign(globalThis, { CairnTodayWeek: CAIRN_TODAY_WEEK });
})();
