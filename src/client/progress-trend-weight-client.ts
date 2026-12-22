// @ts-check
// Progress trend and bodyweight presentation helpers.

// Why a day is left out of where a lift stands (lift-strength.ts), in two or three words.
const ONE_RM_LEFT_OUT: Record<string, string> = {
  recovery_week: "recovery week",
  eased: "kept light",
  away: "other equipment",
  other_variant: "done another way",
};

// The 1RM picker lists loaded lifts: mobility drills, core work and timed holds have
// no one-rep max to chart. It opens on the lift trained most recently, never on the
// alphabet's first drill with "No data".
function oneRmPickerExercises(exercises: ProgressExercise[]): ProgressExercise[] {
  const loaded = exercises.filter((e) => {
    const group = String(e.muscle_group ?? "").toLowerCase();
    return group !== "mobility" && group !== "core" && String(e.mode ?? "reps") !== "timed";
  });
  return loaded.length ? loaded : exercises;
}

function lastTrainedExercise(exercises: ProgressExercise[]): string | undefined {
  let best: ProgressExercise | undefined;
  for (const e of exercises) {
    const at = typeof e.last_logged === "string" ? e.last_logged : "";
    if (at && (!best || at > String(best.last_logged))) best = e;
  }
  return best?.name ?? exercises[0]?.name;
}

// The chosen lift's series (/progress/<name>) carries the hero above the chart,
// so the body paints once it is in hand: from its SWR peek at once on a warm open,
// else after the read (the skeleton holds). Painting the shell first and the hero
// later pushed the picker and chart down under the athlete's thumb.
const ONE_RM_SERIES_KEY = "progress:1rm:";

function paintProgressBody(exercises: ProgressExercise[]): void {
  const token = pollToken;
  const allExercises = exercises;
  exercises = oneRmPickerExercises(allExercises);
  const saved =
    state.progressEx && allExercises.some((e) => e.name === state.progressEx)
      ? state.progressEx
      : lastTrainedExercise(exercises);
  const name = saved ?? "";
  const key = ONE_RM_SERIES_KEY + name;
  const peek = name ? peekCached(key) : null;
  const live = () => token === pollToken && state.tab === "progress" && state.progressSeg === "trend";
  const series = name
    ? cachedApi(`/progress/${encodeURIComponent(name)}`, {
        key,
        onUpgrade: (data, { changed }) => {
          if (peek && changed && live() && $<HTMLSelectElement>("#exsel")?.value === name) paintOneRm(name, data);
        },
      })
    : Promise.resolve(null);
  if (peek) {
    paintProgressShell(exercises, allExercises, saved);
    paintOneRm(name, peek.data);
    return;
  }
  void series
    .catch(() => null)
    .then((data) => {
      if (!live()) return;
      paintProgressShell(exercises, allExercises, saved);
      if (name) paintOneRm(name, data);
    });
}

function paintProgressShell(exercises: ProgressExercise[], allExercises: ProgressExercise[], saved: string | undefined): void {
  view.innerHTML = segBar("trend", PROGRESS_SEG) + `<div id="trendHero"></div>
    <div class="field"><label>Exercise</label>
    <select id="exsel">${(exercises.some((e) => e.name === saved) ? exercises : [...exercises, ...allExercises.filter((e) => e.name === saved)]).map((e) => `<option ${e.name === saved ? "selected" : ""}>${escHtml(e.name)}</option>`).join("")}</select></div>
    <canvas id="chart" class="pchart is-strength"></canvas><div id="pstats"></div>`;
  wireSeg(PROGRESS_HANDLERS);
  const select = $<HTMLSelectElement>("#exsel");
  if (select) select.addEventListener("change", () => { state.progressEx = select.value; drawProgress(select.value); });
}

// Pounds still between the athlete and their goal, in the goal's direction (never
// negative-means-done for a gain): the stated goal mode wins, then the recorded
// start weight, then the first weigh-in on the chart.
function weightToGoal(last: number, goal: number, profile: ProgressRecord, first: number): number {
  const mode = profile.goal_mode;
  const start = profile.start_weight_lb != null ? CairnProgressData.number(profile.start_weight_lb) : first;
  const gaining = mode === "gain" || (mode !== "lose" && mode !== "maintain" && start < goal);
  if (mode === "maintain") return Math.round(Math.abs(last - goal) * 10) / 10;
  return Math.max(0, Math.round((gaining ? goal - last : last - goal) * 10) / 10);
}

function trendValues(label: string, rows: { date: string; value: string; set?: string; off?: string }[], summary = ""): string {
  if (!rows.length) return "";
  const sets = rows.some((r) => r.set);
  const firstDate = fmtShortDate(rows[0].date);
  const lastDate = fmtShortDate(rows[rows.length - 1].date);
  const range = rows.length === 1 ? firstDate : `${firstDate} – ${lastDate}`;
  const summaryHtml = summary ? `<p class="trend-values-summary">${escHtml(summary)}</p>` : "";
  return `<details class="trend-values"><summary>View values · ${escHtml(range)}</summary>
    ${summaryHtml}<table><caption>${escHtml(label)} · ${escHtml(range)} · newest first</caption>
    <thead><tr><th scope="col">Date</th>${sets ? '<th scope="col">Set</th>' : ""}<th scope="col">${escHtml(label)}</th></tr></thead>
    <tbody>${rows.slice().reverse().map((r) => `<tr${r.off ? ' class="is-off"' : ""}><th scope="row">${escHtml(fmtShortDate(r.date))}</th>${sets ? `<td>${escHtml(r.set || "—")}</td>` : ""}<td>${escHtml(r.value)}</td></tr>`).join("")}</tbody></table></details>`;
}

function paintWeightBody(rows: ProgressWeightRow[], profile: ProgressRecord): void {
  const head = segBar("weight", PROGRESS_SEG);
  const pts = rows.map((p) => ({ date: CairnProgressData.string(p.date), v: CairnProgressData.number(p.weight_lb) }));
  if (!pts.length) {
    view.innerHTML = head + progressHero("Bodyweight", []) +
      emptyStateHtml(art("activity", "walk"), "No weigh-ins yet — log one from the Today strip.");
    wireSeg(PROGRESS_HANDLERS);
    return;
  }
  const goalW = profile.goal_weight_lb != null ? CairnProgressData.number(profile.goal_weight_lb) : null;
  const first = pts[0].v, last = pts[pts.length - 1].v;
  const delta = Math.round((last - first) * 10) / 10;
  // "To go" is measured in the goal's own direction: a gain reads its shortfall
  // below the goal, a cut its excess above it. Only a reading within half a pound,
  // or already past the goal in that direction, is "at your goal".
  const toGoal = goalW != null ? weightToGoal(last, goalW, profile, first) : null;
  // One voice line and one fact; the goal-pace read above carries the pace. Every
  // weight in the athlete's unit (CairnFmt); the series stays canonical lb.
  const w = (lb: number): string => CairnFmt.weight(lb);
  const hero = progressHero("Bodyweight", [], {
    line:
      toGoal == null
        ? `${w(last)} today.`
        : toGoal > 0.5
          ? `${w(last)}, ${CairnFmt.weight(toGoal, undefined, true)} ${profile.goal_mode === "maintain" ? "from your goal" : "to go"}.`
          : `${w(last)} — at your goal.`,
    fact: pts.length > 1 ? `${delta > 0 ? "+" : delta < 0 ? "−" : "±"}${w(Math.abs(delta))} since ${fmtShortDate(pts[0].date)}` : "",
    meta: `${pts.length} weigh-in${pts.length === 1 ? "" : "s"}${goalW != null ? ` · goal ${w(goalW)}` : ""}`,
  });
  // The goal-pace read (when it resolves) is unified to LEAD, ahead of the numeral
  // hero — see mountGoalPaceChart in progress-screen.ts, which fills this anchor.
  const tableSummary = pts.length === 1
    ? `1 weigh-in on ${fmtShortDate(pts[0].date)}: ${w(last)}.`
    : `${pts.length} weigh-ins (${fmtShortDate(pts[0].date)} – ${fmtShortDate(pts[pts.length - 1].date)}): ${w(first)} to ${w(last)} (${delta > 0 ? "+" : delta < 0 ? "−" : "±"}${w(Math.abs(delta))}).`;
  view.innerHTML = head + `<div id="weightLeadMount"></div>` + hero + `<canvas id="chart" class="pchart is-body" aria-label="Bodyweight trend"></canvas>` +
    trendValues("Weight", pts.map(p => ({ date: p.date, value: w(p.v) })), tableSummary);
  wireSeg(PROGRESS_HANDLERS);
  runCountUps(view);
  drawLineChart($<HTMLCanvasElement>("#chart"), pts, { goal: goalW ?? null, fmt: (v) => w(v), per: CairnFmt.toLb(1000) / 1000 });
}

async function drawProgress(name: string): Promise<void> {
  const data = await cachedApi(`/progress/${encodeURIComponent(name)}`, { key: ONE_RM_SERIES_KEY + name }).catch(() => null);
  const picker = $<HTMLSelectElement>("#exsel");
  if (!picker || picker.value === name) paintOneRm(name, data);
}

function paintOneRm(name: string, data: unknown): void {
  const row = CairnProgressData.record(data);
  const canvas = $<HTMLCanvasElement>("#chart"), stats = $<HTMLElement>("#pstats"), heroWrap = $<HTMLElement>("#trendHero");
  if (!canvas || !canvas.isConnected) return; // navigated away mid-fetch
  const rows = CairnProgressData.rows<ProgressRecord>(row.points);
  const rawUnit = String(row.unit || "lb");
  const unit = rawUnit === "lb" ? CairnFmt.units().weight : rawUnit;
  const load = (n: number) => rawUnit === "lb" ? CairnFmt.est(n) : n + " " + unit;
  // The one read of where the lift stands, in the server's words; no sum of the points here.
  const read = row.strength as import("../contracts/client-api.js").ClientLiftStrength | null | undefined;
  const words = read?.words;
  // A best that IS the current number would only say the headline again.
  const repeats = !!read?.best && !!read.now && read.best.variant_key === read.variant_key && CairnFmt.est(read.best.est) === CairnFmt.est(read.now.est);
  const leftOut = (p: ProgressRecord) => p.counts === false ? ONE_RM_LEFT_OUT[String(p.excluded)] || "not counted" : "";
  const pts = rows.filter(p => p.best1rm != null && Number(p.best1rm) > 0).map((p) => ({
    date: CairnProgressData.string(p.date),
    v: CairnProgressData.number(p.best1rm),
    off: leftOut(p),
  }));
  const mappedRows = rows.map((p) => {
    const reps = Number(p.topReps);
    const hasWeight = p.topWeight != null;
    const weight = hasWeight ? Number(p.topWeight) : 0;
    const set = !hasWeight || weight === 0 ? "Bodyweight" : weight < 0 ? CairnFmt.weight(-weight) + " assist" : CairnFmt.weight(weight);
    const off = leftOut(p);
    return {
      date: CairnProgressData.string(p.date),
      value: (Number(p.best1rm) > 0 ? load(Number(p.best1rm)) : "—") + (off ? ` · ${off}` : ""),
      set: p.topReps != null && Number.isFinite(reps) && reps > 0 ? set + " × " + reps : undefined,
      off,
    };
  });
  if (heroWrap) {
    heroWrap.innerHTML = progressHero("Estimated 1RM", [], words ? { line: words.now, fact: words.direction, meta: repeats ? "" : words.best.replace(/\.$/, "") } : null);
  }
  const count = pts.length || mappedRows.length;
  const span = mappedRows.length ? `${count} session${count === 1 ? "" : "s"}.` : "";
  const values = trendValues("Est. 1RM", mappedRows, span);
  if (!pts.length) {
    canvas.style.display = "none";
    if (stats) stats.innerHTML = values || emptyStateHtml(art("exercise", name), `No data for ${name} yet.`);
    return;
  }
  canvas.style.display = "";
  canvas.setAttribute?.("aria-label", name + " estimated one-rep maximum");
  drawLineChart(canvas, pts, { peak: true, fmt: load, per: rawUnit === "lb" ? CairnFmt.toLb(1000) / 1000 : 1 });
  const open = pts.some((p) => p.off) ? " · open rings not counted" : "";
  if (stats) stats.innerHTML = `<div class="chart-foot lbl">Estimated 1RM · best set per day · ${escHtml(unit)} · ▲ peak${open}</div>` + values;
}

const CAIRN_PROGRESS_TREND_WEIGHT = {
  paintProgressBody,
  paintWeightBody,
  drawProgress,
};

Object.assign(globalThis, {
  CairnProgressTrendWeight: CAIRN_PROGRESS_TREND_WEIGHT,
  paintProgressBody,
  paintWeightBody,
  drawProgress,
});

if (typeof window !== "undefined") {
  Object.assign(window, {
    CairnProgressTrendWeight: CAIRN_PROGRESS_TREND_WEIGHT,
    paintProgressBody,
    paintWeightBody,
    drawProgress,
  });
}
