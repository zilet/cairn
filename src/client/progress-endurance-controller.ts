// @ts-check
// Progress -> Endurance route controller: data fan-out, stale guards, and DOM paint.

type ProgressEnduranceRecord = Record<string, unknown>;
type ProgressEnduranceStat = readonly [unknown, unknown] | readonly [unknown, unknown, { text?: boolean }];
type ProgressEnduranceGoalRow = import("../contracts/client-api.js").ClientEnduranceGoal;
type ProgressEndurancePRRows = import("../contracts/client-api.js").ClientEndurancePRs;
type ProgressEnduranceCompliance = import("../contracts/client-api.js").ClientRunCompliance;
type ProgressEnduranceSportBests = import("../contracts/client-api.js").ClientSportBests;
type ProgressEnduranceRunPlan = import("../contracts/client-api.js").ClientWeeklyRunPlan;
type ProgressEnduranceRaceBuild = import("../contracts/client-api.js").ClientRaceBuild;
type ProgressEnduranceAgenda = import("../contracts/client-api.js").ClientFlexibleTrainingAgenda;
type ProgressEnduranceProgramState = import("../contracts/client-api.js").ClientProgramState;
type ProgressEnduranceCalibration = import("../contracts/client-api.js").ClientCalibrationStatusResponse;

type ProgressEnduranceControllerDeps = {
  view: HTMLElement;
  headerTitle: HTMLElement;
  state: Pick<ClientAppState, "tab" | "progressSeg">;
  api(path: string, opts?: RequestInit & { headers?: Record<string, string> }): Promise<unknown>;
  nextToken(): number;
  isCurrent(token: number): boolean;
  segmentHtml(active: ClientProgressSection): string;
  wireSegments(): void;
  loading(message: string): string;
  empty(image: string, message: string): string;
  hero(title: string, stats: ProgressEnduranceStat[], voice?: { line?: unknown; fact?: unknown } | null): string;
  art(kind: string, label: string): string;
  runCountUps(root: ParentNode): void;
  renderSelf(): unknown;
};

function progressEnduranceRecord(value: unknown): ProgressEnduranceRecord {
  return value && typeof value === "object" ? (value as ProgressEnduranceRecord) : {};
}

function progressEnduranceNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function hasProgressEnduranceRecord(value: unknown): value is ProgressEnduranceRecord {
  return !!value && typeof value === "object";
}

// A week's moving time as a voice line says it: "70 minutes", then "4 h 10 min".
function progressEnduranceMovingWords(min: number): string {
  if (min < 90) return `${min} minute${min === 1 ? "" : "s"}`;
  return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`;
}

function progressEnduranceSportRows(end: ProgressEnduranceRecord): ProgressEnduranceRecord[] {
  const raw = progressEnduranceRecord(end.by_sport);
  return Object.values(raw)
    .filter(hasProgressEnduranceRecord)
    .sort((a, b) => {
      if (a.sport === "run") return -1;
      if (b.sport === "run") return 1;
      return progressEnduranceNumber(b.moving_min) - progressEnduranceNumber(a.moving_min);
    });
}

function progressEnduranceModalityLine(row: ProgressEnduranceRecord): string {
  const bits: string[] = [];
  const km = progressEnduranceNumber(row.distance_km);
  const min = progressEnduranceNumber(row.moving_min);
  if (km > 0) bits.push(CairnFmt.distance(km));
  if (min > 0) bits.push(`${Math.round(min)} min`);
  if (row.training_load != null && progressEnduranceNumber(row.training_load) > 0) {
    bits.push(`load ${Math.round(progressEnduranceNumber(row.training_load))}`);
  }
  const sources = Array.isArray(row.sources) ? row.sources.filter(Boolean).join("+") : "";
  if (sources) bits.push(sources);
  return `<div class="end-line reveal"><span class="lbl">${escHtml(row.label || row.sport || "Other")}</span><span class="end-line-v">${escHtml(bits.join(" · "))}</span></div>`;
}

// Snapshot instant-paint, mirroring the Train overview's sessionStorage pattern
// (progress-overview-client.ts): re-entering Endurance used to show a full
// spinner every time (zero caching), even though this data barely changes
// between visits. Cache the last-fetched fan-out and paint it immediately on
// entry, then revalidate quietly behind it and repaint only if it changed.
type ProgressEnduranceSnapshot = {
  end: unknown;
  prs: ProgressEndurancePRRows | null;
  goal: ProgressEnduranceGoalRow | null;
  compliance: ProgressEnduranceCompliance | null;
  settings: unknown;
  runPlan: ProgressEnduranceRunPlan | null;
  raceBuild: ProgressEnduranceRaceBuild | null;
  agenda: ProgressEnduranceAgenda | null;
  programState: ProgressEnduranceProgramState | null;
  calibration: ProgressEnduranceCalibration | null;
};
// v3: the snapshot gained the calibration read, so a v2 payload would paint a
// body with one card silently missing until the revalidate landed. v4: the race build.
const PROGRESS_ENDURANCE_SNAP_KEY = "cairn.endurance.v4";

function progressEnduranceSaveSnapshot(data: ProgressEnduranceSnapshot): void {
  try { sessionStorage.setItem(PROGRESS_ENDURANCE_SNAP_KEY, JSON.stringify(data)); } catch { /* quota — skip */ }
}
(globalThis as { CairnWriteInvalidation?: { register(n: string, c: () => void): void } }).CairnWriteInvalidation?.register("endurance", () => { try { sessionStorage.removeItem(PROGRESS_ENDURANCE_SNAP_KEY); } catch { /* blocked */ } }); // a run-picture write retires the snapshot
function progressEnduranceLoadSnapshot(): ProgressEnduranceSnapshot | null {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(PROGRESS_ENDURANCE_SNAP_KEY) || "null");
    return parsed && typeof parsed === "object" && "end" in parsed ? parsed as ProgressEnduranceSnapshot : null;
  } catch { return null; }
}

async function renderProgressEndurance(deps: ProgressEnduranceControllerDeps): Promise<void> {
  deps.headerTitle.textContent = "Endurance";
  deps.state.progressSeg = "endurance";
  const token = deps.nextToken();
  const snap = progressEnduranceLoadSnapshot();
  deps.view.innerHTML = deps.segmentHtml("endurance") + `<div id="endBody"></div>`;
  deps.wireSegments();
  if (snap) {
    paintProgressEnduranceBody(
      snap.end,
      snap.prs,
      snap.goal,
      snap.compliance,
      snap.settings,
      snap.runPlan,
      snap.raceBuild,
      snap.agenda,
      snap.programState,
      snap.calibration,
      deps,
    );
  } else {
    const body = deps.view.querySelector("#endBody");
    if (body) body.innerHTML = deps.loading("Reading your week...");
  }

  let stats: unknown = null;
  let prs: ProgressEndurancePRRows | null = null;
  let goal: ProgressEnduranceGoalRow | null = null;
  let compliance: ProgressEnduranceCompliance | null = null;
  let settings: unknown = null;
  let runPlan: ProgressEnduranceRunPlan | null = null;
  let raceBuild: ProgressEnduranceRaceBuild | null = null;
  let agenda: ProgressEnduranceAgenda | null = null;
  let programState: ProgressEnduranceProgramState | null = null;
  let calibration: ProgressEnduranceCalibration | null = null;
  // Every other read in this fan-out already tolerates its own failure (`.catch(() =>
  // null)`); `/stats` was the one exception, so a single failed request rejected the
  // whole `Promise.all` and the catch below discarded every OTHER card that had loaded,
  // painting the calm "no history" empty state as if the athlete had never logged
  // anything. Catch it like its neighbors and track the failure explicitly.
  let statsFailed = false;
  if (typeof CairnTrainFanIn !== "undefined") CairnTrainFanIn.prime("endurance"); // one /train-home trip answers every read below
  try {
    const results = await Promise.all([
      deps.api("/stats").catch(() => { statsFailed = true; return null; }),
      deps.api("/endurance-prs").catch(() => null),
      deps.api("/endurance-goal").catch(() => null),
      deps.api("/run-compliance").catch(() => null),
      deps.api("/settings").then((row) => (row && (row as { settings?: unknown }).settings) || null).catch(() => null),
      deps.api("/run-plan").catch(() => null),
      deps.api("/race-build").catch(() => null),
      deps.api(`/training-agenda?date=${encodeURIComponent(localISO())}`).catch(() => null),
      deps.api("/program-state").catch(() => null),
      deps.api(`/calibration/status?date=${encodeURIComponent(localISO())}`).catch(() => null),
      // Every distance below is said in the athlete's units, so they are known before the paint.
      typeof CairnFmt !== "undefined" && typeof api === "function" ? CairnFmt.ready() : null,
    ]);
    stats = results[0];
    prs = results[1] as ProgressEndurancePRRows | null;
    goal = results[2] as ProgressEnduranceGoalRow | null;
    compliance = results[3] as ProgressEnduranceCompliance | null;
    settings = results[4];
    runPlan = results[5] as ProgressEnduranceRunPlan | null;
    raceBuild = results[6] as ProgressEnduranceRaceBuild | null;
    agenda = results[7] as ProgressEnduranceAgenda | null;
    programState = results[8] as ProgressEnduranceProgramState | null;
    calibration = results[9] as ProgressEnduranceCalibration | null;
  } catch {
    stats = null;
    statsFailed = true;
  }
  if (!deps.isCurrent(token) || !deps.view.querySelector("#endBody")) return;
  // A failed fan-out (stats stays null only on a caught exception) must never
  // clobber a good cached paint with the empty state — keep showing the snapshot
  // and let the next successful revalidate settle it, same as cachedApi's
  // fallback-on-failure elsewhere.
  if (stats == null && snap) return;
  const statsRow = progressEnduranceRecord(stats);
  const fresh: ProgressEnduranceSnapshot = {
    end: statsRow.endurance || null,
    prs,
    goal,
    compliance,
    settings,
    runPlan,
    raceBuild,
    agenda,
    programState,
    calibration,
  };
  const changed = !snap || JSON.stringify(snap) !== JSON.stringify(fresh);
  // A stats failure with no cached snapshot must never be persisted as the
  // canonical "nothing logged" state — the next visit deserves another try, not
  // a remembered empty history.
  if (!statsFailed) progressEnduranceSaveSnapshot(fresh);
  if (changed) {
    paintProgressEnduranceBody(
      fresh.end,
      fresh.prs,
      fresh.goal,
      fresh.compliance,
      fresh.settings,
      fresh.runPlan,
      fresh.raceBuild,
      fresh.agenda,
      fresh.programState,
      fresh.calibration,
      deps,
      statsFailed,
    );
  }
}

function paintProgressEnduranceBody(
  end: unknown,
  prs: ProgressEndurancePRRows | null,
  goal: ProgressEnduranceGoalRow | null,
  compliance: ProgressEnduranceCompliance | null,
  settings: unknown,
  runPlan: ProgressEnduranceRunPlan | null,
  raceBuild: ProgressEnduranceRaceBuild | null,
  agenda: ProgressEnduranceAgenda | null,
  programState: ProgressEnduranceProgramState | null,
  calibration: ProgressEnduranceCalibration | null,
  deps: ProgressEnduranceControllerDeps,
  statsFailed = false,
): void {
  const body = deps.view.querySelector<HTMLElement>("#endBody");
  if (!body) return;
  const endRow = progressEnduranceRecord(end);
  const goalHtml = enduranceGoalCard(goal);
  const complianceHtml = runComplianceLine(compliance);
  const calibrationHtml = enduranceCalibrationLine(calibration?.status || null);
  const agendaHtml = trainingAgendaCard(agenda);
  const runPlanHtml = weeklyRunPlanCard(runPlan);
  // The goal card is painted directly above this one in both html branches
  // below, and it already states the countdown + phase — never say it twice.
  const raceBuildHtml = raceBuildCard(raceBuild, { underGoal: true });
  const hybridHtml = hybridLoadCardHtml(programState?.hybrid || null, 1);
  const syncHtml = (typeof cardioSyncLine === "function") ? cardioSyncLine(progressEnduranceRecord(settings), {}) : "";
  const sportRows = progressEnduranceSportRows(endRow);
  const hasWeek = hasProgressEnduranceRecord(end) && (
    progressEnduranceNumber(endRow.week_km) > 0 ||
    progressEnduranceNumber(endRow.week_moving_min) > 0 ||
    sportRows.length > 0 ||
    endRow.longest_km != null ||
    endRow.longest_min != null
  );
  const hasPRs = !!prs && (
    prs.sports.length > 0 ||
    prs.longest_km != null ||
    prs.longest_min != null ||
    prs.best_pace.length > 0
  );
  if (!hasWeek && !hasPRs) {
    // A failed /stats fetch reads identically to "never logged anything" once it
    // collapses to a null endurance row — never say that to the athlete. Paint a
    // calm, retryable line instead of the settled empty-history copy.
    const example = CairnFmt.units().distance === "mi" ? "ran 5 mi easy" : "ran 8 km easy";
    const emptyMessage = statsFailed
      ? "Couldn't load your endurance stats just now - pull to refresh or check back in a moment."
      : goalHtml
        ? `No runs logged yet - log one on Today (a phrase like "${example}" is plenty) and your weekly runs build toward this.`
        : `No runs or rides logged yet - log one on Today (a phrase like "${example}" is plenty) and your mileage, zones, and pace will read here.`;
    body.innerHTML = deps.hero("Endurance", []) + goalHtml + raceBuildHtml + agendaHtml + complianceHtml + calibrationHtml + runPlanHtml + hybridHtml + syncHtml +
      deps.empty(deps.art("activity", "run"), emptyMessage);
    if (syncHtml && typeof wireCardioSync === "function") wireCardioSync(body, () => deps.renderSelf());
    return;
  }

  // One voice line, one fact (the longest). Several sports never sum into one km
  // figure (a ride is not running load): they speak moving time, else the lead sport.
  let heroVoice: { line: string; fact: string } | null = null;
  if (hasProgressEnduranceRecord(end)) {
    const distanceRows = sportRows.filter((row) => progressEnduranceNumber(row.distance_km) > 0);
    const sportWord: Record<string, string> = { run: "running", ride: "riding", bike: "riding", swim: "swimming", walk: "walking", hike: "hiking", row: "rowing" };
    const minutes = Math.round(progressEnduranceNumber(endRow.total_moving_min ?? endRow.week_moving_min));
    const movingLine = minutes > 0 ? `${progressEnduranceMovingWords(minutes)} moving this week.` : "";
    const leadRow = distanceRows[0]; // sportRows lead with the run, then the longest-moving sport
    const kmLine = (km: number, sport: unknown) =>
      km > 0 ? `${CairnFmt.distance(km)} of ${sportWord[String(sport || "")] || "endurance work"} this week.` : "";
    const line =
      distanceRows.length > 1
        ? movingLine || kmLine(progressEnduranceNumber(leadRow?.distance_km), leadRow?.sport)
        : distanceRows.length === 1
          ? kmLine(progressEnduranceNumber(distanceRows[0].distance_km), distanceRows[0].sport) || movingLine
          : kmLine(progressEnduranceNumber(endRow.week_km), "run") || movingLine;
    const fact =
      endRow.longest_km != null
        ? `longest ${CairnFmt.distance(endRow.longest_km)}`
        : endRow.longest_min != null
          ? `longest ${Math.round(progressEnduranceNumber(endRow.longest_min))} min`
          : "";
    if (line) heroVoice = { line, fact };
  }

  const coachLineHtml = enduranceCoachLine(runPlan, agenda);
  const leadHtml =
    deps.hero("Endurance", [], heroVoice) +
    coachLineHtml +
    goalHtml +
    raceBuildHtml +
    agendaHtml +
    complianceHtml +
    calibrationHtml +
    runPlanHtml +
    hybridHtml;
  const hasLead = !!(agendaHtml || runPlanHtml || raceBuildHtml || goalHtml || coachLineHtml || hybridHtml);
  let deep = "";

  if (sportRows.length) {
    deep += `<div class="end-modalities reveal"><div class="lbl end-prs-head">This week by sport</div>${sportRows.map(progressEnduranceModalityLine).join("")}</div>`;
  }

  if (hasProgressEnduranceRecord(end) && (endRow.longest_km != null || endRow.longest_min != null)) {
    const lbits: string[] = [];
    if (endRow.longest_km != null) lbits.push(CairnFmt.distance(endRow.longest_km));
    if (endRow.longest_min != null) lbits.push(`${Math.round(progressEnduranceNumber(endRow.longest_min))} min`);
    const tlabel = endRow.longest_type ? `${escHtml(endRow.longest_type)} · ` : "";
    deep += `<div class="end-line reveal" style="${stagger(1)}"><span class="lbl">Longest this week</span><span class="end-line-v">${tlabel}${lbits.join(" · ")}</span></div>`;
  }

  const paceTrend = progressEnduranceRecord(endRow.pace_trend);
  const word = paceTrendWord(hasProgressEnduranceRecord(end) ? paceTrend : null);
  if (word) {
    deep += `<div class="end-pace reveal" style="${stagger(2)}">
        <span class="lbl">Pace</span>
        <span class="end-pace-read">${escHtml(word.charAt(0).toUpperCase() + word.slice(1))}.</span>
        ${paceTrend.this_min_per_km != null ? `<span class="end-pace-num numeral">${CairnFmt.pace(Number(paceTrend.this_min_per_km) * 60)}<span class="end-pace-unit">${fmtRunUnitSuffix(CairnFmt.units().distance)}</span></span>` : ""}
      </div>`;
  }

  deep += zoneBarHtml(hasProgressEnduranceRecord(end) ? endRow.time_in_zone : null);

  if (hasPRs) {
    let groups: ProgressEnduranceSportBests[] = (Array.isArray(prs.sports) ? prs.sports : [])
      .map((group) => ({ ...group }))
      .filter((group) => enduranceBestRows(group).length);
    if (!groups.length) {
      groups = [{
        sport: prs.primary_sport || "run",
        label: "",
        count: 0,
        paced: true,
        longest_km: prs.longest_km,
        longest_min: prs.longest_min,
        best_pace: prs.best_pace,
        best_speed_kmh: null,
      }].filter((group) => enduranceBestRows(group).length);
    }
    if (groups.length) {
      if (groups.length === 1) groups[0] = { ...groups[0], label: "" };
      const lead = groups[0];
      const others = groups.slice(1);
      const otherHtml = others.length
        ? `<details class="end-pr-more">
            <summary>Cross-training bests</summary>
            <div class="end-pr-more-body">${others.map((group, index) => enduranceSportCardHtml(group, 5 + index)).join("")}</div>
          </details>`
        : "";
      deep += `<div class="end-prs">
          <div class="lbl end-prs-head reveal" style="${stagger(3)}">Personal bests</div>
          ${enduranceSportCardHtml(lead, 4)}
          ${otherHtml}
        </div>`;
    }
  }

  deep += syncHtml;

  const html = hasLead && deep.trim()
    ? leadHtml +
      `<details class="full-read reveal" style="${stagger(3)}">
        <summary>The full read</summary>
        <div class="full-read-body">${deep}</div>
      </details>`
    : leadHtml + deep;

  body.innerHTML = html;
  deps.runCountUps(body);
  if (syncHtml && typeof wireCardioSync === "function") wireCardioSync(body, () => deps.renderSelf());
}

const CAIRN_PROGRESS_ENDURANCE_CONTROLLER = {
  render: renderProgressEndurance,
  paint: paintProgressEnduranceBody,
};

Object.assign(globalThis, { CairnProgressEnduranceController: CAIRN_PROGRESS_ENDURANCE_CONTROLLER });

if (typeof window !== "undefined") {
  window.CairnProgressEnduranceController = CAIRN_PROGRESS_ENDURANCE_CONTROLLER;
}
