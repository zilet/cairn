// ==== 03-today.js ====
// ---------- Today ----------
// ---------- Adaptive next-prescription (the loop closes here) ----------
// On a lift card, render the NEXT session's adapted target straight from the
// deterministic progression engine (GET /api/program/progression). It reads what
// you actually logged + the lift's trend and proposes one calm move — overload /
// hold / deload / rotate a variation / +seconds — with a plain-words "why". NEVER a
// score; the server hands us finished plain words (delta_text + why), we just frame
// them. The whole day's prescriptions become a DRAFT plan proposal via the apply
// control in the session head — nothing auto-applies.
type TodayScreenDayRead = import("../contracts/client.js").ClientDayRead & {
  _provisional?: boolean;
  override?: string | null;
};
type TodayScreenPlanItem = import("../contracts/client.js").ClientPlanItem & {
  fromPlan?: boolean;
  muscle_group?: string | null;
  target_distance_km?: number | null;
  target_duration_min?: number | null;
  target_zone?: string | null;
};
type TodayScreenPlanDay = {
  id?: number;
  day_number: number;
  name: string;
  focus?: string | null;
  items: TodayScreenPlanItem[];
  [key: string]: unknown;
};
type TodayState = Omit<typeof state, "brief" | "_briefInflight" | "exModes" | "pendingOffPlan" | "plan"> & {
  tab?: string;
  logDate: string;
  day: number | null;
  plan: TodayScreenPlanDay[];
  exModes: Record<string, string>;
  exInputs?: Record<string, unknown>;
  brief?: { date: string; override: string; read: TodayScreenDayRead } | null;
  _briefInflight?: { date: string; override: string; promise: Promise<TodayScreenDayRead> } | null;
  _briefMorph?: boolean;
  planJump?: string;
  chatPrefill?: string;
  pendingOffPlan?: Record<string, Array<{ name: string; mode?: string | null }>>;
  capturePrefill?: string | null;
  meSeg?: string;
  healthSeg?: string;
  healthSegPicked?: boolean;
  [key: string]: unknown;
};

const todayState = state as TodayState;
const todayView = view as HTMLElement & any;
const todayRuntime = CairnTodayScreenRuntime.create({
  state: todayState,
  root: todayView,
  // Mode-aware re-render: the shared session/data wiring re-renders whichever
  // training surface is live. On the Today tab that's the full Brief screen; on
  // the isolated "session" destination it's the calm logging surface only. This
  // one lever threads through the whole deps graph, so delete/finish/reopen and
  // add-exercise all re-render the correct surface.
  renderToday: (opts?: Record<string, unknown>) => rerenderTraining(opts),
});
const todayApi = todayRuntime.api;
const todayDeps = todayRuntime.deps;
const todayPlanSurfaceRendererDeps = todayRuntime.planSurfaceRendererDeps;
const todayMainShellDeps = todayRuntime.mainShellDeps;
const todayPlanSessionPreparation = (
  globalThis as unknown as {
    CairnTodayPlanSessionPreparation: TodayPlanSessionPreparationApi;
  }
).CairnTodayPlanSessionPreparation;
const todayDataLoader = (
  globalThis as unknown as {
    CairnTodayDataLoader: Window["CairnTodayDataLoader"];
  }
).CairnTodayDataLoader;
const todayMainShell = (
  globalThis as unknown as {
    CairnTodayMainShell: Window["CairnTodayMainShell"];
  }
).CairnTodayMainShell;
const todayPlanSurfaceRenderer = (
  globalThis as unknown as {
    CairnTodayPlanSurfaceRenderer: Window["CairnTodayPlanSurfaceRenderer"];
  }
).CairnTodayPlanSurfaceRenderer;
const todayRenderState = (
  globalThis as unknown as {
    CairnTodayRenderState: TodayRenderStateApi;
  }
).CairnTodayRenderState;

const {
  sessionDeps: todaySessionDeps,
  setupAddExercise,
  loadHealthFocusBanner,
  postExerciseMode: todayRuntimePostExerciseMode,
  reconnectSessionSuggest: todayRuntimeReconnectSessionSuggest,
  reconnectDayReadOverride: todayRuntimeReconnectDayReadOverride,
  invalidateTodayProgression: _invalidateTodayProgression,
  loadBrief,
  reshapeToday: todayRuntimeReshapeToday,
  refreshBriefInPlace: todayRuntimeRefreshBriefInPlace,
  briefHtml,
} = todayRuntime;

function postExerciseMode(name: string, mode: string): Promise<unknown> { return todayRuntimePostExerciseMode(name, mode); }
function reconnectSessionSuggest(job?: unknown): unknown { return todayRuntimeReconnectSessionSuggest(job); }
function reconnectDayReadOverride(job?: unknown): unknown { return todayRuntimeReconnectDayReadOverride(job); }
async function reshapeToday(): Promise<void> { await todayRuntimeReshapeToday(); }
// A small signal (a check-in tap) reconciles the Brief in place — never a rebuild.
async function refreshTodayBrief(): Promise<void> { await todayRuntimeRefreshBriefInPlace(); }

// ---------- sync trust: a quiet freshness line where a runner needs the mileage ----------
// The Garmin freshness renderer lives in /js/cardio-sync-client.js and preserves
// the cardioSyncLine compatibility global used by Today, Progress, and Plan.

// Cardio sync execution wiring also lives in /js/cardio-sync-client.js. It preserves
// the wireCardioSync compatibility global used by Today, Progress, and Plan.

// Session status render helpers live in /js/today-session-status-client.js. They
// own tonnage, set chips, completion, skip-line, and feedback markup while this
// screen keeps DOM wiring and persistence.

// ---------- The Today salience arbiter (Era 2, §12 item 1) ----------
// Today's rail cards each decide independently whether to render, so a busy day
// can stack into a dashboard — exactly the calm-by-default pressure Era 2 relieves.
// GET /api/today-agenda runs ONE deterministic ranking + budget pass server-side
// (src/repo/today-agenda.ts), returning { hero, primary[], more[], total }. The
// arbiter changes PLACEMENT, never the cards: the top 1–2 surfaces render inline,
// the rest collapse behind one quiet "more". The rich existing cards are reused
// verbatim — we just order their stable slots by the agenda and tuck the lower-
// ranked ones into a disclosure. Pull, never push; it can only ever REDUCE.
//
// Which existing rail client_card maps to which loader fn (the loader binds to the
// slot id; we only move where the slot lives). Generic Era-2 candidates (no
// client_card — since-last / goal-checkin) render a calm card from their own text.
const todayRailDeps = () => todayDeps().rail();

// ---- warm instant-paint for the Today plan surface (mirrors Stand/Train) ------
// Several round trips stand behind the plan surface, so a bare entry showed nothing
// useful for that long. The HTML last written for a date is repainted before any fetch and
// the fetch-then-write below settles it (today-instant-paint-client.ts owns the rules).
const TODAY_PLAN_SNAP_KEY = "cairn.today.plan.v2";
const todaySlotHold = (): TodaySlotHoldApi | undefined =>
  (globalThis as unknown as { CairnTodaySlotHold?: TodaySlotHoldApi }).CairnTodaySlotHold;
let todayPaintedRealFor: string | null = null; // date last given the REAL (non-snapshot) write this session

const todaySaveSurfaceSnapshot = (date: string, html: string): void => CairnTodayDebrief.saveSnapshot(TODAY_PLAN_SNAP_KEY, date, html);
const todayLoadSurfaceSnapshot = (date: string): string | null => CairnTodayDebrief.loadSnapshot(TODAY_PLAN_SNAP_KEY, date);

function wireExerciseDecisionUndo(root: Element, repaint: () => Promise<unknown> | unknown): void {
  // Autonomous changes explain themselves at the affected exercise and can be
  // put back immediately. The server owns the exact rollback snapshot; the UI
  // only sends the durable decision id that arrived with the plan item.
  CairnDecisionUndoController.mount(root, { api, toast }, {
    "decision-undo": {
      reason: "one-tap undo from the affected exercise",
      success: "Put back the previous plan",
      stale: "This change can no longer be undone.",
      failed: "Could not undo that change",
      after: repaint,
    },
  });
}

async function renderToday(opts: any = {}) {
  return paintTodayScreen(opts).finally(() => CairnTodayInstantPaint.drop(todayView)); // no held Start is left waiting
}
async function paintTodayScreen(opts: any = {}) {
  // Today only ever renders today (v2 wave 7): a logDate left on another day by Session/Fuel is re-measured.
  // Only on the Today tab: an async repaint (a cardio sync finishing) that lands here
  // while Fuel/Session holds a past date must not move that tab's date under it.
  if (todayState.tab === "today" && todayState.logDate !== localISO())
    Object.assign(todayState, { logDate: localISO(), day: null, dayPicked: false, dayPickedOn: null });
  const enteredDate = todayState.logDate;
  // A soft (background stale-while-revalidate) repaint must feel silent: keep the
  // scroll position and suppress the `.reveal` entrance stagger so a "nothing
  // changed" refresh never flashes the whole screen or jumps under the reader.
  // Mirrors Stand's quietPaint and the Session surface's scroll capture/restore.
  const prevY = typeof window !== "undefined" ? window.scrollY : 0;

  // Only for a genuine (non-soft) entry, and only when Today isn't ALREADY
  // showing this exact date's real content (never paint stale snapshot markup
  // OVER a live, fresher surface — the same hazard class as the instant-paint
  // Stand/Train guards).
  const showingFreshToday = todayPaintedRealFor === enteredDate && !!todayView.querySelector(".today-wrap");
  let paintedSnapshot = false;
  // A Today painted for ANOTHER date (a resume across midnight, a date switch) must
  // not stand in for this one while its data loads — that is yesterday's plan read
  // as today's. Its date-bound content gives way to the skeleton at once.
  const paintedWrap = todayView.querySelector(".today-wrap");
  const paintedDate = paintedWrap?.getAttribute("data-date");
  if (paintedWrap && paintedDate && paintedDate !== enteredDate && todayState.tab === "today") {
    const skeleton = (globalThis as { todaySkeleton?: () => string }).todaySkeleton;
    if (typeof skeleton === "function") todayView.innerHTML = skeleton();
  }
  if (!opts?.soft && !showingFreshToday && todayState.tab === "today") {
    const snap = CairnTodayInstantPaint.loadFrame(enteredDate, todayLoadSurfaceSnapshot(enteredDate));
    if (snap) {
      todayView.innerHTML = snap;
      paintedSnapshot = true;
      CairnTodayInstantPaint.raise(todayView, todayState, briefHtml);
    }
  }

  // ---- Request order: start everything independent at once, await late ----
  // Today used to fetch in serial waves: the data load, then prep + Brief +
  // preview, then (after the first paint) the run line / agenda / conductor and the
  // side panels, then (after the agenda) the rail, then (after /insights) the week's
  // wins. Each wave waited a full round trip for data it never read. Now the
  // render STARTS each request the moment its own inputs are known and only AWAITS
  // where the result is actually painted, so the order of what renders is exactly
  // as before — only the network overlaps. The paint-critical reads go out first.
  // Loaders that need a mounted slot take the in-flight request from the one-shot,
  // render-scoped CairnTodayPrefetch rather than asking again.
  const todayPrefetch = (globalThis as { CairnTodayPrefetch?: TodayPrefetchApi }).CairnTodayPrefetch;
  todayPrefetch?.reset();
  if (todayState.tab === "today") todayPrefetch?.primeFanIn?.(todayState.logDate, { api: todayApi, localISO });

  // The Brief's day-read and the session preview need only the date + any active
  // override — not the data load or the prepared plan day — so they start first.
  // (See the Brief comment further down for what `loadBrief`'s fast mode does.)
  const briefOverride =
    todayState.brief && todayState.brief.date === todayState.logDate ? todayState.brief.override : "";
  const previewTrainAnyway = /\btrain anyway\b/i.test(String(briefOverride || ""));
  const readPromise = loadBrief(todayState.logDate, briefOverride, { fast: true });
  const previewPromise = loadAdaptiveSessionPreview(
    todayState.logDate,
    String(briefOverride || ""),
    previewTrainAnyway
  ).catch(() => null);
  // Unhandled only if the load below throws; renderToday still rejects as before.
  readPromise.catch(() => {});

  const todayData = await todayDataLoader.load(opts, todayDeps().dataLoad());
  const { soft, isToday } = todayData;
  const session: any = todayData.session;
  const renderedDate = todayState.logDate;
  const railToken = pollToken;

  const prepPromise = todayPlanSessionPreparation.preparePlanSession(
    todayDeps().planSession(session, isToday, todayData)
  );

  // ---- Today's run: OUTSIDE the lift list ----
  // Runs left the strength plan: the lift card and the session hold lifts only, and
  // the run lives on the rolling agenda (the same read Plan -> Endurance shows). So
  // the run the agenda opened for today is one quiet line under the lift card, never
  // a card inside it. Asked beside everything else and painted into its own slot when
  // it lands, so first paint never waits on it; the last line for this date is
  // reused on a soft repaint so the slot does not blink. The stale "this morning's
  // run not synced yet?" nudge rides that line (see cardioSyncLine).
  const runLinePromise: Promise<string> = isToday
    ? Promise.all([
        todayApi(`/training-agenda?date=${encodeURIComponent(todayState.logDate)}`).catch(() => null),
        todayApi("/settings").catch(() => null),
      ]).then(([runAgenda, settingsRead]) => {
        const settings =
          settingsRead && typeof settingsRead === "object"
            ? ((settingsRead as unknown as { settings?: Record<string, unknown> | null }).settings ?? null)
            : null;
        const line = CairnTodayPlanSurface.runLineHtml(
          runAgenda,
          {
            date: renderedDate,
            units: runUnits(settings?.run_units),
            syncLine: cardioSyncLine(settings, { expectingRun: true }),
          },
          { escapeHtml: escHtml }
        );
        todayRunLineCache = { date: renderedDate, html: line };
        return line;
      }).catch(() => "")
    : Promise.resolve("");

  // The CONDUCTOR (whole-picture focus, GET /api/coaching-focus) and the SALIENCE
  // ARBITER (GET /api/today-agenda, which shapes the rail) are hydrated in phase two,
  // after the first paint — but asked for NOW. Both ride along on the /today
  // aggregate, but ONLY when it answered from the network in THIS render
  // (todayData.aggregateFresh). The agenda reflects today's state at the moment it
  // is asked, so a cached aggregate must never stand in for it: then, and on any
  // older server that omits them, we fall back to the two standalone reads.
  const primedAgenda: any =
    todayData.aggregateFresh &&
    todayData.agenda &&
    typeof todayData.agenda === "object" &&
    Array.isArray((todayData.agenda as any).primary) &&
    Array.isArray((todayData.agenda as any).more)
      ? todayData.agenda
      : null;
  const agendaPromise = primedAgenda
    ? Promise.resolve(primedAgenda)
    : CairnTodayRailController.fetchTodayAgenda(todayState.logDate, todayRailDeps());
  const conductorPromise = primedAgenda
    ? Promise.resolve(todayData.coachingFocus as any)
    : todayApi("/coaching-focus").catch(() => null);
  // The rail's own reads start the moment the agenda names its cards (or falls
  // back), not after the first paint and the agenda await below.
  void agendaPromise.then((agenda) => {
    if (todayState.tab !== "today" || todayState.logDate !== renderedDate || pollToken !== railToken) return;
    (
      CairnTodayRailController as typeof CairnTodayRailController & {
        prefetchRail?: (agenda: unknown, isToday: boolean, deps: ReturnType<typeof todayRailDeps>) => void;
      }
    ).prefetchRail?.(agenda, isToday, todayRailDeps());
  });
  // Phase-one side panels (post-render wiring) mount right after the paint; their
  // reads need only the date, so they start now. A pending capture hands straight
  // off to Chat before those loaders run, so it skips them.
  if (todayPrefetch && todayState.tab === "today" && !String(todayState.capturePrefill || "").trim()) {
    const sidePath = `/today-side?date=${encodeURIComponent(todayState.logDate)}`;
    todayPrefetch.prefetch(sidePath, () => todayApi(sidePath));
    if (isToday) {
      // The tag-chip row (capture.ts loadTagChips) reads the wall-clock date.
      const tagsPath = "/context-tags?date=" + localISO();
      todayPrefetch.prefetch("/context-tags/vocab", () => todayApi("/context-tags/vocab"));
      todayPrefetch.prefetch(tagsPath, () => todayApi(tagsPath));
    }
  }

  // "How it went" (today-debrief-client.ts): asked now, and no paint waits on either. What is
  // in by the paint is painted; the rest fills its held row.
  if (isToday) void cachedApi(CairnTodayDebrief.debriefPath(renderedDate), { key: CairnTodayDebrief.debriefKey(renderedDate) }).catch(() => null);
  const painNotes = isToday && session?.finished_at ? CairnTodayDebrief.loadWatching(renderedDate, todayApi) : undefined;
  const [prep, read, sessionPreview] = await Promise.all([prepPromise, readPromise, previewPromise]);
  const {
    day,
    loggedByEx,
    activeItems,
    skippedItems,
    strengthItems,
    offPlanEx,
    pendingOffPlan,
    lastSets,
    rxByEx,
    strengthJourney,
    rxFor,
    prefillFor,
    exDone,
    exTotal,
    hasSyncedCardioToday,
    isRunDay,
  } = prep;

  const [stats, profile, exercises]: any[] = [todayData.stats, todayData.profile, todayData.exercises];
  if (profile) {
    setDiscipline(profile.primary_discipline);
    setEnduranceGoalSet(!!profile.endurance_goal_json);
  } // keep the emphasis globals warm for Progress/Today/Plan
  // exercise → mode map ('reps'|'timed'), used by exCard + the add-exercise flow
  todayState.exModes = Object.fromEntries((exercises || []).map((e: any) => [e.name, e.mode || "reps"]));
  todayState.exInputs = Object.fromEntries((exercises || []).filter((e: any) => e?.input).map((e: any) => [e.name, e.input]));
  const curW = stats.weight_lb ?? (profile && profile.weight_lb != null ? profile.weight_lb : null);
  // Compass strip: adherence to this week's plan + weight-trend pace vs the goal.
  // It is trajectory only and stays inside the collapsed "This week" fold.
  const todayCompass = CairnTodayCompass.build(
    stats,
    {
      escapeHtml: escHtml,
      escapeAttr: escAttr,
      formatKm: fmtKm,
    },
    {
      currentWeight: curW,
      isToday,
      isEndurance: isEndurance(),
      isHybrid: isHybrid(),
      weightTile: false, // the weigh-in chip rides the week row (weekFoldHtml): one weight, said once
    }
  );

  // ---- The Brief: the day-read leads. A suggestion, never a gate. ----
  // The plan/logging surface is revealed when the read says "train", when the
  // user has already logged on this date (they've committed), when they tapped
  // "train anyway"/"log these" (todayState.planReveal), or when reviewing a past date.
  // Non-blocking Brief: fetched above in FAST mode (in parallel with the plan/
  // session prep) — the endpoint returns a warm cached read instantly, so the
  // common case is immediate; a cold cache resolves to a provisional read
  // (painted with the .is-thinking filament) and the real agentic read swaps in
  // via upgradeBriefInPlace() once it lands. First paint never waits on
  // agent:"auto". (Honors an active override.)
  const open = todayData.openSession;
  const { hasLoggedSets, hasGarmin, showPlan, showDone } = todayRenderState.derive({
    logDate: todayState.logDate,
    session,
    day,
    read,
    isToday,
    planReveal: todayState.planReveal,
    dailySession: prep.dailySession,
    openSession: open,
  });
  // Desktop (≥1100px): the Brief + capture + logging surface are the PRIMARY column
  // (.today-main); the week-ahead / reads / "lately" are the RIGHT RAIL (.today-rail), which
  // stacks under it on mobile. The rail is shaped by GET /api/today-agenda (the salience
  // arbiter: 1–2 primary cards, the rest behind one "more"), per-render, never SWR-cached; a
  // null agenda falls back to the fixed rail. The fallback rail deliberately has NO #fuelSlot:
  // fuel surfaces only through the agenda. (The conductor + agenda reads started before the
  // prep await and are folded in during phase two, at the end of this function.)

  // On Today the plan area is a calm launch card into the isolated Session destination
  // (the done card still shows inline). A card must have something to launch: an empty plan
  // day says nothing here (a rest/easy read already leads above), and a preview that reads 0
  // never overrules a plan day that carries lifts. The open session (the server's one fact)
  // always has something to start. Computed above the Brief so the SAME witness gates its
  // start action (today-brief-client.ts).
  const previewItemCount = prep.dailySession
    ? (prep.dailySession.items || []).length
    : sessionPreview?.item_count ?? null;
  // An open session (the server's one fact) always has something to start, whatever its item count.
  const previewHasItems = open ? true : previewItemCount == null ? null : previewItemCount > 0;
  const dayHasItems = !!(day?.items || []).length;
  // An unread pick (day.pick) starts nothing: the plan surface asks which day it is.
  const unreadPick = !open && !!day.pick;
  const nothingToStart =
    unreadPick ||
    (!open && todayState.plan.length > 0 && !hasLoggedSets && exDone === 0 && !isRunDay && !dayHasItems && previewHasItems !== true);
  // ONE ACTION, ONE BUTTON. A train read's Brief already carries the start for
  // today's session (today-brief-client.ts, gated by the same nothingToStart
  // witness), so when the launch card below would open that SAME session it is not
  // drawn: its facts — progress, minutes, guardrails, the anchor line — fold into
  // the Brief as quiet lines beside the one button, and that button binds to the
  // same reviewed preview the card would have. The card still stands wherever it is
  // the only way in: a rest/easy read (whose Brief offers no start) with the plan
  // revealed, a done read, or any read the Brief does not lead with a start.
  const launchOpts: SessionLaunchOptions = {
    day,
    dailySession: prep.dailySession,
    preview: sessionPreview,
    exDone,
    exTotal,
    isToday,
    hasLoggedSets,
    isRunDay,
    read,
    strengthJourney,
    open,
  };
  const briefCarriesStart =
    showPlan && !showDone && !nothingToStart && previewHasItems !== false && CairnTodayBrief.kind(CairnTodayOpenSession.briefRead(read, open)) === "train";
  const folded = briefCarriesStart ? sessionLaunchFacts(launchOpts) : null;

  // The awaits above (data load, session prep, the brief race) can outlast a tab
  // switch or a date change — bail rather than paint Today over whichever surface
  // the user moved to. Instant-paint Stand exposed this: a later cold repaint no
  // longer papers over a stale write. (Phase two below re-checks the same way.)
  if (todayState.tab !== "today" || todayState.logDate !== enteredDate) return;
  // Nothing between here and the paint awaits, so the bail holds for the whole write.
  // Persisted on state BEFORE this render's briefHtml call (so the fold and the live
  // card land on first paint) and so a LATER, DOM-only repaint (the brief controller's
  // upgradeBriefInPlace) and the Brief's start action reuse this render's exact
  // values. Assigned only after the bail so a superseded render never overwrites them.
  todayState.nothingToStart = nothingToStart;
  todayState.openSession = open ? { date: todayState.logDate, read: open } : null;
  todayState.briefSession = folded
    ? {
        date: todayState.logDate,
        started: folded.started,
        progress: folded.progress,
        minutes: folded.minutes,
        count: folded.count,
        lines: [folded.guardrails, folded.journey].filter(Boolean),
        rx: window.CairnTodayBriefVoice?.prescriptionLine(prep.dailySession?.items?.length ? prep.dailySession.items : sessionPreview?.items?.length ? sessionPreview.items : activeItems, strengthJourney?.available ? strengthJourney.objective?.exercise : null) ?? null,
        preview: sessionPreview,
        live: folded.started ? window.CairnTodayBriefVoice?.liveFacts({ name: folded.name, done: exDone, total: exTotal, items: activeItems, logged: loggedByEx }) : null,
      }
    : null;
  // The lift's own card; a finished lift is "How it went"'s, its card the Session's.
  const liftHtml = isToday && showDone
    ? ""
    : showPlan && !showDone && nothingToStart && !unreadPick
      ? ""
      : showPlan && !showDone && previewHasItems !== false && !unreadPick
      ? briefCarriesStart
        ? ""
        : sessionLaunchCardHtml(launchOpts)
      : todayPlanSurfaceRenderer.buildHtml(
          {
            showDone,
            showPlan,
            focus: false,
            session,
            day,
            isToday,
            plan: todayState.plan,
            activeDay: todayState.day,
            logDate: todayState.logDate,
            strengthItems,
            activeItems,
            skippedItems,
            loggedByEx,
            offPlanEx,
            pendingOffPlan,
            lastSets,
            rxByEx,
            strengthJourney,
            exDone,
            exTotal,
            hasSyncedCardioToday,
            hasLoggedSets,
            hasGarmin,
            isRunDay,
            planDayRecovery: prep.planDayRecovery,
            prefillFor,
            attributionFor: prep.attributionFor,
            rxFor,
          },
          todayPlanSurfaceRendererDeps()
        );

  // The lift, what is logged and the run line stand together inside the Brief, in every state.
  const activitiesHtml = isToday
    ? CairnTodayDebrief.activitiesHtml({
        date: renderedDate,
        session: showDone ? session : null, liftOpen: !!session && !session.finished_at,
        dayName: day?.name,
        debrief: peekCached(CairnTodayDebrief.debriefKey(renderedDate))?.data ?? null,
        watching: CairnTodayDebrief.watching(renderedDate), runIn: read?.strength_line?.run_in,
        liftHtml, runLineHtml: todayRunLineCache?.date === todayState.logDate ? todayRunLineCache.html : "",
      })
    : "";
  let html = todayMainShell.leadHtml(
    {
      isToday, conductorHtml: "", currentWeight: curW,
      briefHtml: briefHtml(read, { showPlan, showDone, isToday, nothingToStart, activitiesHtml }),
      weekHtml: todayMainShell.weekFoldHtml(todayCompass, todayMainShellDeps(), { currentWeight: curW, trendWords: stats?.weight_trend?.rate_words, runs: isEndurance() || isHybrid() || todayCompass.weekKm > 0, weekCardio: stats?.week_cardio, gauges: todayMainShell.knowsRecovery() }),
    },
    todayMainShellDeps()
  );
  if (!isToday) html += liftHtml;
  if (isToday) html += '<div id="healthArrivalSlot"></div>';

  // ---- The changes line, then the one new connection (slots the today-ahead bundle fills) ----
  html += todayMainShell.digestSlotHtml() + todayMainShell.aheadSlotsHtml();

  // The primary column (.today-main) holds the Brief, capture, and logging surface;
  // the rail (.today-rail) sits beside it on wide screens and stacks under it on
  // mobile/tablet. The rail is DEFERRED: paint an empty (but present) .today-rail now
  // so the two-column desktop layout is stable from the first frame, and hydrate its
  // structure + loaders in phase two once the agenda resolves.
  // The class must be on an ancestor when innerHTML mounts the cards (the CSS `rise`
  // fires on insertion); toggle() clears it on the next hard render.
  //
  // QUIET: this date's Today is already on screen — its real content (a resume after
  // a few minutes away, a Brief whose day kind moved, an SWR refresh) or the
  // snapshot this render just painted. Then the rewrite must read as the same
  // screen settling, never as a rebuild: no entrance stagger replayed, the scroll
  // kept, and every async slot keeps what it showed until its own loader writes it
  // again (CairnTodaySlotHold) instead of blanking and refilling one by one.
  const sameDateOnScreen =
    !!todayView.querySelector(".today-wrap") && (paintedSnapshot || todayPaintedRealFor === enteredDate);
  const quietPaint = !!soft || sameDateOnScreen;
  todayView.classList.toggle("today-soft", quietPaint);
  const todayWrappedHtml = todayMainShell.wrapHtml(html, {
    railHtml: `<aside class="today-rail" aria-busy="true"></aside>`,
  });
  const slotHold = sameDateOnScreen ? todaySlotHold()?.capture(todayView) ?? null : null;
  // Cold path: the data loader paints a skeleton before we get here, so this
  // capture is empty on that path by design — drafts only survive a warm repaint.
  const todayDrafts = CairnTodaySessionSetActions.captureExDrafts(todayView);
  todayView.innerHTML = todayWrappedHtml;
  todayView.querySelector(".today-wrap")?.setAttribute("data-date", enteredDate);
  if (slotHold) todaySlotHold()?.apply(todayView, slotHold, { rail: true });
  if (quietPaint) {
    try {
      window.scrollTo(0, prevY);
    } catch {}
  }
  // Snapshot this REAL write for next entry's instant paint (see above); the
  // hydrated surface replaces it once phase two has settled (saveHydratedSnapshot).
  todayPaintedRealFor = enteredDate;
  todaySaveSurfaceSnapshot(enteredDate, todayWrappedHtml);
  const paintedOptions = { showPlan, showDone, isToday, nothingToStart };
  CairnTodayInstantPaint.painted(todayWrappedHtml, { date: enteredDate, read, options: paintedOptions, session: todayState.briefSession, open, name: folded?.name ?? "", items: strengthItems, logged: loggedByEx });

  // The lead entry: one tap opens the isolated Session destination.
  (todayView.querySelector("#sessLaunch") as HTMLElement | null)?.addEventListener("click", (event: Event) => {
    void openSession(undefined, {
      source: "adaptive_plan",
      trigger: event.currentTarget as HTMLElement,
      provenance: { entry: "today_launch" },
      preview: sessionPreview,
    });
  });

  // Group the run with the lift without making it a strength exercise. Keep the
  // original fallback position when there is no Brief (partial shell).
  if (isToday) {
    CairnTodayDebrief.groupTodayRunSlot(todayView);
    CairnTodayDebrief.mountTodayArrival(todayView, todayApi);
  }

  // Today's run line lands on its own; a stale render never paints over a newer one.
  void runLinePromise.then((line) => {
    if (todayState.tab !== "today" || todayState.logDate !== renderedDate || pollToken !== railToken) return;
    const slot = todayView.querySelector("#todayRunSlot") as HTMLElement | null;
    if (!slot) return;
    const once = CairnTodayDebrief.runLineOnce(line, peekCached(CairnTodayDebrief.debriefKey(renderedDate))?.data, read?.strength_line?.run_in);
    if (slot.innerHTML !== once) slot.innerHTML = once;
    wireTodayRunLine(slot);
  });
  const paintedRunSlot = todayView.querySelector("#todayRunSlot") as HTMLElement | null;
  if (paintedRunSlot) wireTodayRunLine(paintedRunSlot);

  // Phase-1 wiring covers everything the user can act on immediately (capture,
  // Brief, session launch, day switch, drafts, wearable). The RAIL and the standalone
  // health lever are deferred to phase two: deferRail skips both rail loaders, and
  // conductorLeads:true holds the health-lever load so the conductor can decide whether
  // it shows at all — one voice, and no late-write race to clean up.
  CairnTodayPostRenderWiring.wirePostRender(
    todayDeps().postRender({
      read,
      isToday,
      showPlan,
      soft: quietPaint,
      conductorLeads: true,
      deferRail: true,
      agenda: null,
      agendaGeneric: [],
    })
  );
  wireExerciseDecisionUndo(todayView, () => renderToday({ soft: true }));
  if (isToday) CairnTodayFuelGlance.mountToday(todayView, { ...todayRailDeps(), date: todayState.logDate }); // under NOW
  if (isToday) CairnTodayDebrief.mountTodayDebrief(todayView, {
    date: todayState.logDate, peek: peekCached, load: cachedApi,
    liftOpen: !!session && !session.finished_at, watching: painNotes, runIn: read?.strength_line?.run_in,
    openSession: () => void activateTab("session"),
    openEndurance: openEnduranceWeek,
    openHistory: () => { todayState.progressSeg = "sessions"; activateTab("progress"); },
  });
  if (isToday && !showDone) CairnTodayMoveNotice.mountToday(todayView, todayRailDeps()); // a change to today's session, by the lift
  CairnTodayMoveNotice.wireTodayAdjust(todayView, {
    state: todayState,
    getFallbackRead: () => read,
    getBriefDeps: () => todayRuntime.briefDeps(),
    askForSession: (opts) => todayRuntime.askForSession(opts),
    reshapeToday,
  });
  // The Horizon glance line, then the lower half (digest, week, the connection): today-ahead-mount.ts.
  if (isToday) CairnTodayAheadMount.mount(todayView, { date: renderedDate, read, currentRead: () => (todayState.brief && todayState.brief.date === renderedDate ? todayState.brief.read : read), agenda: agendaPromise, isCurrent: () => todayState.tab === "today" && todayState.logDate === renderedDate && pollToken === railToken, rail: todayRailDeps() });
  wireGuides(view);

  CairnTodaySessionController.wireSessionSurface({ session, hasLoggedSets, lastSets }, todaySessionDeps());

  setupAddExercise();

  // After wiring, so a restored draft's input event reaches the live last-set line.
  CairnTodaySessionSetActions.restoreExDrafts(todayView, todayDrafts);

  todayDataLoader.scheduleSoftRepaint(todayData, todayDeps().dataRefresh());
  CairnTodayInstantPaint.settle(todayView, todayState, { reads: todayData.revalidations, read: todayState._briefInflight?.promise });

  // ---- PHASE 2: hydrate the conductor thread + agenda rail as they resolve ----
  // Everything above painted without waiting on these two network reads. Fold them in
  // now. Bail if the surface moved on (tab switch, date change, or a newer render
  // superseded this one) so a stale read never lands on the wrong screen.
  const [agenda, conductor] = await Promise.all([agendaPromise, conductorPromise]);
  if (todayState.tab !== "today" || todayState.logDate !== renderedDate || pollToken !== railToken) return;

  // One story, ONE voice on Today. The server already picked which surface holds
  // the position of prominence (read.attention.primary); when that is the fuel
  // card, a conductor thread whose lever is the same nutrition story would state
  // it twice in one column, a few hundred pixels apart. The promoted card keeps
  // it — the same arbitration the health lever already gets below, in reverse.
  // (`body` routes to meals too — see cfocusDomainRoute — so it counts as fuel.)
  const conductorDomain = String(conductor?.lead?.domain || "");
  const conductorEchoesLead =
    read?.attention?.primary === "fuel" && (conductorDomain === "nutrition" || conductorDomain === "body");
  const conductorHtml = conductor && !conductorEchoesLead && !todayMainShell.threadEchoesStage(conductor?.lead?.title, read) ? coachingFocusThreadHtml(conductor) : "";
  const conductorLeads = !!conductorHtml;
  const cfocusSlot = todayView.querySelector("#cfocusSlot");
  if (cfocusSlot) {
    // Clicks on the thread ride the global [data-cfocus-go] delegate, so dropping the
    // markup into the slot is enough — no per-render wiring to re-run.
    cfocusSlot.innerHTML = conductorHtml;
    cfocusSlot.classList.toggle("cfocus-thread-slot", conductorLeads);
  }

  // Rail: render the agenda-driven structure (or the calm fallback) into the reserved
  // .today-rail slot, then run its loaders. railHtml() fills agendaGeneric in place,
  // which runAgendaRail then wires — keep that order.
  const agendaGeneric: any[] = [];
  const railEl = todayView.querySelector(".today-rail");
  // What the column above already says (the fuel glance, the block thread) leaves the rail.
  const fuelGlance = todayView.querySelector("#todayFuelSlot");
  const railAgenda = CairnTodayWorth.railAgenda(agenda, { fuelGlance: !!fuelGlance, thread: conductorLeads ? conductor?.lead : null });
  if (fuelGlance && read?.attention?.primary === "fuel") fuelGlance.setAttribute("data-attention", "lead");
  if (railEl) {
    railEl.outerHTML = railAgenda
      ? CairnTodayRailController.railHtml(railAgenda, agendaGeneric)
      : CairnTodayRailController.fallbackRailHtml(isToday);
    // The rail's cards keep what they showed until their loaders answer (see the
    // quiet write above) — the same hold, now for the slots the new rail brings.
    const liveRail = todayView.querySelector(".today-rail");
    if (slotHold && liveRail) todaySlotHold()?.apply(liveRail, slotHold);
    // The LEAD arbitration (read.attention, server-owned): move whichever surface
    // earned today's position of prominence out of the rail and into the main
    // column BEFORE the loaders run, so each loader still finds its slot by id
    // wherever it now lives. A payload without the decision changes nothing.
    if (!(fuelGlance && read?.attention?.primary === "fuel"))
      CairnTodayRailController.promoteAttentionLead(todayView, read?.attention);
    if (railAgenda) CairnTodayRailController.runAgendaRail(railAgenda, agendaGeneric, todayRailDeps());
    else CairnTodayRailController.runFallbackRail(isToday, todayRailDeps());
  }
  CairnTodayWorth.mountInstallRow(todayView); // the install note, first row of "Worth a look"
  saveHydratedSnapshot(renderedDate, railToken);
}

// The next entry's instant paint should be the screen as the athlete last SAW it —
// Brief, check-in line, rail cards and all — not the bare frame the first write
// carries, or every entry would paint the frame and then visibly fill in. Saved once
// the async slots have had a moment to land, and only from a settled surface (no
// held slot, no Brief mid-upgrade) of the render that is still current. A tap that
// settles in place (a fueling read, a check-in, a tag, a weekly read waved off)
// re-saves it shortly after, and a click outside Today (the tab bar, leaving it) or
// the page going to the background first saves what is on screen — so coming back never
// paints the question that was already answered. Nodes marked `data-ephemeral` (a
// one-off acknowledgement) are left out.
const TODAY_SNAPSHOT_SETTLE_MS = 1500;
const TODAY_SNAPSHOT_TAP_MS = 900;
let todaySnapshotFor: { date: string; token: number } | null = null;
let todaySnapshotTimer: ReturnType<typeof setTimeout> | null = null;
function saveHydratedNow(): void {
  if (todaySnapshotTimer) clearTimeout(todaySnapshotTimer);
  todaySnapshotTimer = null;
  const at = todaySnapshotFor;
  if (!at || todayState.tab !== "today" || todayState.logDate !== at.date || pollToken !== at.token) return;
  if (!todayView.querySelector(".today-wrap")) return;
  if (todayView.querySelector("[data-held], .brief.is-thinking, .skel, [class*='skel']")) return;
  const copy = todayView.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("[data-ephemeral]").forEach((el) => el.remove());
  todayMainShell.freezeSnapshot(copy); // a lazily wired control paints frozen until it is live again
  todaySaveSurfaceSnapshot(at.date, copy.innerHTML);
}
function scheduleHydratedSave(ms: number): void {
  if (typeof setTimeout !== "function") return;
  if (todaySnapshotTimer) clearTimeout(todaySnapshotTimer);
  todaySnapshotTimer = setTimeout(saveHydratedNow, ms);
}
let todaySnapshotWatch = false;
function saveHydratedSnapshot(date: string, token: number): void {
  todaySnapshotFor = { date, token };
  scheduleHydratedSave(TODAY_SNAPSHOT_SETTLE_MS);
  if (todaySnapshotWatch || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  todaySnapshotWatch = true;
  document.addEventListener(
    "click",
    (e: Event) => {
      if (todayState.tab !== "today") return;
      const target = e.target as Element | null;
      // Outside Today (the tab bar): it may be leaving — save first. Inside, never on
      // the tap's own path: a button tap just (re)schedules the save.
      if (!todayView.contains(target)) {
        if (todaySnapshotTimer) saveHydratedNow();
      } else if (target?.closest?.("button")) scheduleHydratedSave(TODAY_SNAPSHOT_TAP_MS);
    },
    { capture: true },
  );
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveHydratedNow();
  });
}

// ---------- The focused Session destination (its own route, isolated from Today) ----------
// All set logging lives HERE, OUT of Today's re-render cycle. Because state.tab
// is "session" (not "today") whenever this renders, every background "brain"
// path self-gates off — the soft-SWR repaint, the day-read override job, the
// agenda/conductor rail, the adapted-Rx patcher all check `tab === "today"` and
// no-op. So nothing rebuilds the surface under your fingers while you enter a
// workout. We deliberately REUSE Today's exact data-prep (preparePlanSession),
// card/surface renderers (buildHtml), and session wiring (wireSessionSurface,
// setupAddExercise); the only differences are: (a) no Brief/rail/capture chrome,
// (b) a calm sticky top bar, (c) the finish bar is ALWAYS present so logging the
// first set never forces a full rebuild, (d) the "apply to plan" banner is
// dropped (the brain's proposals stay on Today), and (e) scroll is PRESERVED
// across the surgical re-renders (delete/finish), reset only on a fresh open or
// a day switch. Entered via openSession(); left via the ← close (or the browser
// back button, which the router handles for free since openSession pushes a URL).
let sessionFreshNext = false;

type OpenSessionOptions = {
  source?: "adaptive_plan" | "agent_suggest" | "manual_plan" | "athlete_override";
  dayNumber?: number | null;
  replace?: boolean;
  agentJobId?: number | null;
  session?: import("../contracts/client.js").ClientSessionSuggestion | null;
  constraints?: Record<string, unknown>;
  trigger?: HTMLElement | null;
  provenance?: Record<string, unknown>;
  trainAnyway?: boolean;
  /** The exact authoritative candidate the athlete just reviewed on Today. */
  preview?: DailySessionPreview | null;
  /** The plan day the tapped button stood under, where no preview was on screen to bind. */
  shownDay?: number | null;
  /** Repaint the tapped surface when that day has moved since it was drawn. */
  onMoved?: () => unknown;
};

function dailySessionProvenanceLabel(
  dailySession: import("../contracts/client-api.js").ClientDailySessionComposition | null | undefined,
): string | null {
  const provenance =
    dailySession?.provenance && typeof dailySession.provenance === "object"
      ? (dailySession.provenance as Record<string, unknown>)
      : null;
  if (provenance?.choice === "training_by_choice") return "Training by choice";
  if (provenance?.choice === "adapted_for_today") return "Adapted for today";
  return null;
}

type DailySessionPreview = import("../contracts/client-api.js").ClientDailySessionPreview;

function adaptiveSessionPreviewDelta(
  previous: DailySessionPreview | null,
  fresh: DailySessionPreview,
): string {
  if (!previous) return "Today’s session has updated. Review the refreshed card, then start when it feels right.";
  const changes: string[] = [];
  if (previous.title !== fresh.title || previous.focus !== fresh.focus) changes.push("the session focus");
  if (previous.item_count !== fresh.item_count) {
    changes.push(`${fresh.item_count} movement${fresh.item_count === 1 ? "" : "s"}`);
  }
  if (previous.est_minutes !== fresh.est_minutes && fresh.est_minutes != null) {
    changes.push(`about ${fresh.est_minutes} minutes`);
  }
  if (JSON.stringify(previous.constraints) !== JSON.stringify(fresh.constraints)) changes.push("today’s guardrails");
  const detail = changes.length ? ` — ${changes.slice(0, 2).join(" and ")}` : "";
  return `Today’s session has updated${detail}. Review it, then start when it feels right.`;
}

const todaySessionSuggestController = CairnTodaySessionSuggestController as typeof CairnTodaySessionSuggestController & {
  meaningfulLegacySession(cachedSession: unknown, explicitReplacement: boolean): boolean;
  stageCachedContinuation(
    continuation: { session: Record<string, unknown>; daily_session: Record<string, unknown> },
    localPrepareId: string,
  ): Record<string, unknown> | null;
  snapshotRecovery(dailySession: unknown, originalRequest: unknown): { body: Record<string, unknown>; intent: Record<string, unknown> } | null;
  stagedPrepareResponse(input: {
    date: string;
    request: Record<string, unknown>;
    plan: Array<Record<string, unknown>>;
    selectedDay: number | null;
    suggestedSession?: Record<string, unknown> | null;
    preview?: import("../contracts/client-api.js").ClientDailySessionPreview | null;
    localPrepareId: string;
  }): Record<string, unknown> | null;
};
const { loadAdaptiveSessionPreview, queuePrepare, cachePreparedSession } = CairnSessionPreviewCard;
const sessionPrepareCoordinator = todaySessionSuggestController.createPrepareCoordinator();
let sessionPrepareAnnouncement = 0;

function announceSessionPrepare(message: string): void {
  if (typeof document === "undefined" || !document.body) return;
  let status = document.getElementById("sessionPrepareLive");
  let mounted = false;
  if (!status) {
    status = document.createElement("div");
    status.id = "sessionPrepareLive";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.setAttribute("aria-atomic", "true");
    status.setAttribute(
      "style",
      "position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0"
    );
    document.body.appendChild(status);
    mounted = true;
  }
  // A live region needs to exist before its first text mutation for reliable
  // announcement across VoiceOver/NVDA. Later updates can land synchronously.
  const announcement = ++sessionPrepareAnnouncement;
  if (mounted && typeof setTimeout === "function") {
    setTimeout(() => {
      if (status && announcement === sessionPrepareAnnouncement) status.textContent = message;
    }, 0);
  } else status.textContent = message;
}

function sessionPrepareBusy(trigger: HTMLElement | null | undefined, busy: boolean, message = ""): void {
  if (!trigger) return;
  trigger.toggleAttribute("disabled", busy);
  if (busy) trigger.setAttribute("aria-busy", "true");
  else trigger.removeAttribute("aria-busy");
  const host = trigger.closest(".sess-launch") || trigger.parentElement;
  const status = host?.querySelector<HTMLElement>(".sess-launch-status, [data-session-prepare-status]");
  if (status) status.textContent = message;
}

// One calm line, said three ways: on the trigger, to a screen reader, and as a toast.
function prepareSay(trigger: HTMLElement | null | undefined, message: string): void {
  sessionPrepareBusy(trigger, false, message);
  announceSessionPrepare(message);
  toast(message);
}

function enterSession(date: string, response?: Record<string, unknown> | null): void {
  if (response) cachePreparedSession(date, response);
  todayState.logDate = date;
  const daily = response?.daily_session as Record<string, unknown> | null | undefined;
  if (daily?.source === "manual_plan") {
    const linked = todayState.plan.find((day) => Number(day.id) === Number(daily.plan_day_id));
    if (linked) todayState.day = linked.day_number;
    // Only a genuinely other day counts as picked; entering today's own session must
    // not pin the app to this date once the calendar moves on. `dayPickedOn` anchors
    // the pick to the day it was made on, so the rollover watcher can tell a pick that
    // went stale at midnight from a deliberately opened past day.
    const measuredToday = localISO();
    todayState.dayPicked = date !== measuredToday;
    todayState.dayPickedOn = todayState.dayPicked ? measuredToday : null;
  } else if (daily && daily.source !== "adaptive_plan") {
    todayState.day = null;
    todayState.dayPicked = false;
    todayState.dayPickedOn = null;
  }
  todayState.planReveal = { date, on: true };
  sessionFreshNext = true;
  try {
    window.scrollTo(0, 0);
  } catch {}
  activateTab("session");
}

// What the open-session module (today-open-session-client.ts) borrows from this screen to resolve a
// conflict: where a prepare goes, how a session is entered, what is said, what repaints.
const openHost: OpenHost = {
  api: todayApi,
  run: (date, task) => sessionPrepareCoordinator.run(date, task),
  enter: enterSession,
  busy: sessionPrepareBusy,
  announce: announceSessionPrepare,
  toast,
  refresh: () => rerenderTraining({ soft: true }),
  resetPick: () => {
    todayState.day = null;
    todayState.dayPicked = false;
    todayState.dayPickedOn = null;
  },
};
const openSessionDeps = (date: string, trigger: HTMLElement | null): OpenOwnedDeps =>
  CairnTodayOpenSession.depsFor(openHost, date, trigger);

async function openSession(date?: string | null, options: OpenSessionOptions = {}): Promise<boolean> {
  const targetDate = date || todayState.logDate || localISO();
  const trigger = options.trigger || null;
  let source = options.source || (options.dayNumber != null || todayState.dayPicked ? "manual_plan" : "adaptive_plan");
  // Replacement is an explicit action, not an inference from retained UI state.
  // Every real plan-day switch passes replace:true; dayPicked also survives a
  // reload/reopen and must not turn continuation into an unsafe replacement.
  const explicitReplacement = options.replace === true;

  // Historic/legacy sessions remain usable exactly as they were. A composition is
  // additive; never force a migration-like prepare over already-logged work.
  const cachedSession = peekCached<any>(`today:session:${targetDate}`)?.data || null;
  const cachedDaily =
    cachedSession?.daily_session || peekCached<any>(`today:daily-session:${targetDate}`)?.data || null;
  const livePreparePrerequisite = (id: string): boolean => {
    const rows = (globalThis as {
      CairnOutbox?: { list?(): Array<{ id?: unknown; kind?: unknown; state?: unknown }> };
    }).CairnOutbox?.list?.() || [];
    return rows.some((item) =>
      String(item.id || "") === id &&
      item.kind === "daily_session_prepare" &&
      item.state !== "needs_attention"
    );
  };
  const continuation = todaySessionSuggestController.cachedContinuation(
    cachedSession,
    cachedDaily,
    explicitReplacement,
    livePreparePrerequisite,
  );
  if (continuation) {
    // Locally staged work may continue only while its exact prepare barrier is
    // still live. A cached server composition must be asserted by ID before the
    // athlete can log against it; status:"active" alone is never authority.
    if (continuation.staged === true) {
      const intent = await sessionPrepareCoordinator.run(targetDate, async () => continuation);
      if (!intent.current || !intent.ok) return false;
      announceSessionPrepare("Today’s session is ready.");
      enterSession(targetDate, intent.value);
      return true;
    }

    const expectedActiveId = Number(continuation.daily_session.id);
    if (!Number.isInteger(expectedActiveId) || expectedActiveId <= 0) {
      swrInvalidate(`today:session:${targetDate}`);
      swrInvalidate(`today:daily-session:${targetDate}`);
    } else {
      const assertionBody: import("../contracts/client-api.js").ClientDailySessionPrepareRequest = {
        date: targetDate,
        expected_active_id: expectedActiveId,
      };
      sessionPrepareBusy(trigger, true, "Confirming today’s session…");
      announceSessionPrepare("Confirming today’s session…");
      const asserted = await sessionPrepareCoordinator.run(targetDate, () =>
        todayApi("/daily-session/prepare", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(assertionBody),
          acceptErrorBody: true,
        })
      );
      if (!asserted.current) {
        sessionPrepareBusy(trigger, false);
        return false;
      }
      if (asserted.ok) {
        const response = asserted.value as Record<string, unknown>;
        const daily = response.daily_session && typeof response.daily_session === "object"
          ? response.daily_session as Record<string, unknown>
          : null;
        const session = response.session && typeof response.session === "object"
          ? response.session as Record<string, unknown>
          : null;
        if (response.ok === true && daily && session && Number(daily.id) === expectedActiveId) {
          swrSet(`today:session:${targetDate}`, { ...session, daily_session: daily });
          swrSet(`today:daily-session:${targetDate}`, daily);
          outboxResolveSessionPrerequisite(targetDate);
          sessionPrepareBusy(trigger, false, "Today’s session is ready.");
          announceSessionPrepare("Today’s session is ready.");
          enterSession(targetDate, { ...response, session: { ...session, daily_session: daily } });
          return true;
        }
        // Reachable mismatch/missing truth: retire only this stale continuation.
        swrInvalidate(`today:session:${targetDate}`);
        swrInvalidate(`today:daily-session:${targetDate}`);
        // Changed elsewhere: open its owner, or re-read today — never a bare toast, never a stuck button.
        return CairnTodayOpenSession.settle(targetDate, { ...response, ok: false, code: response.code || "daily_session_missing" }, openSessionDeps(targetDate, trigger));
      }

      const classify = (globalThis as {
        CairnApiCache?: { isTransientApiFailure?: (value: unknown) => boolean };
      }).CairnApiCache?.isTransientApiFailure;
      const transient = typeof classify !== "function" || classify(asserted.error);
      if (transient) {
        const savedDaily = continuation.daily_session;
        const localPrepareId = await queuePrepare(assertionBody, savedDaily);
        const staged = localPrepareId
          ? todaySessionSuggestController.stageCachedContinuation(continuation, localPrepareId)
          : null;
        if (staged) {
          const stagedRecord = staged as {
            session: Record<string, unknown>;
            daily_session: Record<string, unknown>;
          };
          swrSet(`today:session:${targetDate}`, stagedRecord.session);
          swrSet(`today:daily-session:${targetDate}`, stagedRecord.daily_session);
          const message = "Session confirmed on this device — Cairn will reconcile it when you’re back online.";
          prepareSay(trigger, message);
          enterSession(targetDate, staged);
          return true;
        }
      }
      const message = transient
        ? "Could not save this session check on this device — free storage and try again."
        : "Could not confirm today’s session. Try again when you’re ready.";
      prepareSay(trigger, message);
      return false;
    }
  }
  if (
    (cachedSession?._staged_offline === true || cachedDaily?._staged_offline === true) &&
    !explicitReplacement
  ) {
    const stagedId = String(cachedSession?._local_prepare_id || cachedDaily?._local_prepare_id || "");
    const stagedPrerequisite = (globalThis as {
      CairnOutbox?: { list?(): Array<{ id?: unknown; kind?: unknown; state?: unknown }> };
    }).CairnOutbox?.list?.().find((item) => String(item.id || "") === stagedId && item.kind === "daily_session_prepare");
    if (stagedPrerequisite?.state === "needs_attention") {
      prepareSay(trigger, "This saved session needs attention before you can keep logging.");
      return false;
    }
    // A staged cache without its queued/prepared barrier is a phantom. Retire
    // only this date's staged pair and latch the mounted surface until a fresh
    // server reconciliation succeeds.
    outboxBlockSessionPrerequisite(targetDate);
    swrInvalidate(`today:session:${targetDate}`, true);
    swrInvalidate(`today:daily-session:${targetDate}`, true);
  }
  if (todaySessionSuggestController.meaningfulLegacySession(cachedSession, explicitReplacement)) {
    // An open log with sets and no composition is adopted by the plain prepare; offline it opens as saved.
    const taken = await CairnTodayOpenSession.adoptLegacy(targetDate, cachedSession, openSessionDeps(targetDate, trigger), () => enterSession(targetDate));
    if (taken !== null) return taken;
    const intent = await sessionPrepareCoordinator.run(targetDate, async () => cachedSession);
    if (!intent.current || !intent.ok) return false;
    announceSessionPrepare("Today’s session is ready.");
    enterSession(targetDate);
    return true;
  }

  // The date's open session (this or another device's) is opened, never a second made or replaced.
  const adopted = await CairnTodayOpenSession.adopt(
    targetDate,
    { ...options, replace: explicitReplacement },
    (owner, announce) => CairnTodayOpenSession.openOwned(targetDate, owner, openSessionDeps(targetDate, trigger), announce),
    (on) => sessionPrepareBusy(trigger, on, on ? "Checking today’s session…" : ""),
  );
  if (adopted !== null) return adopted;

  // Train's week can Start before Today ever loaded the plan: a list not read yet is not an empty plan.
  if (source === "adaptive_plan" && !todayState.plan.length) {
    const plan = await todayApi("/plan").catch(() => null);
    if (Array.isArray(plan)) todayState.plan = plan;
  }

  let customSession = options.session || null;
  // An empty weekly plan still has a useful durable destination: an explicit,
  // zero-item athlete override where exercises can be added as the session unfolds.
  if ((source === "adaptive_plan" && !todayState.plan.length) || (source === "athlete_override" && !customSession)) {
    source = "athlete_override";
    customSession = {
      name: "Open session",
      focus: "Choose as you go",
      why: "A blank session for whatever feels useful today.",
      est_minutes: null,
      items: [],
    };
  }
  const dayNumber =
    options.dayNumber != null
      ? Number(options.dayNumber)
      : source === "manual_plan" && todayState.day != null
        ? Number(todayState.day)
        : null;
  const override =
    todayState.brief && todayState.brief.date === targetDate ? String(todayState.brief.override || "").trim() : "";
  let adaptivePreview: DailySessionPreview | null = null;
  if (source === "adaptive_plan") {
    const reviewed = options.preview;
    if (
      reviewed &&
      reviewed.date === targetDate &&
      reviewed.source === "adaptive_plan" &&
      /^[a-f0-9]{64}$/.test(reviewed.input_fingerprint)
    ) {
      // Bind Start to the exact candidate rendered on the card. The server will
      // compare this token against a fresh candidate; never silently authorize a
      // newer session the athlete has not seen.
      adaptivePreview = reviewed;
    } else if (reviewed === undefined) {
      try {
        // Entry points without a visible preview (for example the Brief's direct
        // Start action) may fetch one immediately before prepare.
        adaptivePreview = await loadAdaptiveSessionPreview(targetDate, override, options.trainAnyway === true);
        if (CairnTodayOneDay.opensAnother(todayState.plan, options.shownDay, adaptivePreview)) {
          // Start opens the day on screen or shows the new one first, never a day unseen.
          prepareSay(trigger, "Today’s session changed since this was drawn. Here it is now.");
          CairnWriteInvalidation.invalidateWrite("day_moved");
          await (options.onMoved ? options.onMoved() : renderToday({ soft: true }));
          return false;
        }
      } catch {
        // Preview is additive. If the read itself is offline, preserve the
        // existing durable local staging path and reconcile when connectivity returns.
      }
    }
  }
  const body: import("../contracts/client-api.js").ClientDailySessionPrepareRequest = {
    date: targetDate,
    source,
  };
  if (adaptivePreview) body.expected_input_fingerprint = adaptivePreview.input_fingerprint;
  if (options.trainAnyway === true) body.train_anyway = true;
  if (source === "agent_suggest") {
    const agentJobId = Number(options.agentJobId);
    if (!Number.isInteger(agentJobId) || agentJobId <= 0) {
      prepareSay(trigger, "This suggested session can’t be verified yet. Draft it again, then use the new result.");
      return false;
    }
    body.agent_job_id = agentJobId;
    body.constraints = options.constraints || {};
    body.provenance = options.provenance || {
      verification: "verified_agent_job",
      operation: "session_suggest",
      agent_job_id: agentJobId,
    };
  } else {
    body.constraints = options.constraints || (override ? { day_read_override: override } : {});
    body.provenance = { entry: "pwa", ...(options.provenance || {}) };
    if (source === "athlete_override" && customSession) body.session = customSession;
  }
  if (source === "manual_plan" && dayNumber != null) body.day_number = dayNumber;
  // Ordinary opens accept the server's existing composition. Only a deliberate
  // athlete/agent/plan-day choice may replace an unstarted accepted session.
  // The server remains the authority and refuses replacement after work starts.
  body.replace = explicitReplacement;

  const offlineStageInput = {
    date: targetDate,
    request: body as unknown as Record<string, unknown>,
    plan: todayState.plan as Array<Record<string, unknown>>,
    selectedDay: todayState.day == null ? null : Number(todayState.day),
    suggestedSession:
      source === "agent_suggest" && todayState.suggestedSession
        ? (todayState.suggestedSession as unknown as Record<string, unknown>)
        : null,
    preview:
      source === "adaptive_plan"
        ? adaptivePreview
        : ((peekCached<DailySessionPreview>(`today:session-preview:${targetDate}`)?.data as DailySessionPreview | null) ?? null),
  };
  const canStageOffline = todaySessionSuggestController.stagedPrepareResponse({
    ...offlineStageInput,
    localPrepareId: "validation",
  });

  sessionPrepareBusy(trigger, true, "Preparing today’s session…");
  announceSessionPrepare("Preparing today’s session…");
  const result = await sessionPrepareCoordinator.run(targetDate, () =>
    todayApi("/daily-session/prepare", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      acceptErrorBody: true,
    })
  );
  if (!result.current) {
    sessionPrepareBusy(trigger, false);
    return false;
  }
  if (!result.ok) {
    const error = result.error as { message?: unknown } | null;
    const classify = (globalThis as {
      CairnApiCache?: { isTransientApiFailure?: (value: unknown) => boolean };
    }).CairnApiCache?.isTransientApiFailure;
    const transient = typeof classify !== "function" || classify(error);
    if (transient && canStageOffline) {
      const stagedIntent = canStageOffline.daily_session && typeof canStageOffline.daily_session === "object"
        ? canStageOffline.daily_session as Record<string, unknown>
        : null;
      const localPrepareId = await queuePrepare(body, stagedIntent);
      const staged = localPrepareId
        ? todaySessionSuggestController.stagedPrepareResponse({ ...offlineStageInput, localPrepareId })
        : null;
      if (staged) {
        const message = "Session saved on this device — it will sync when you’re back online.";
        prepareSay(trigger, message);
        enterSession(targetDate, staged);
        return true;
      }
    }
    // Not stageable offline: re-read today and open what is there, else say so calmly — never a raw error.
    if (!(transient && canStageOffline)) return CairnTodayOpenSession.recover(targetDate, openSessionDeps(targetDate, trigger));
    prepareSay(trigger, "Could not save this session on this device — free storage and try again.");
    return false;
  }
  const response = result.value as Record<string, unknown>;
  if (
    response?.ok === false &&
    response.code === "daily_session_preview_stale" &&
    response.preview &&
    typeof response.preview === "object"
  ) {
    const fresh = response.preview as DailySessionPreview;
    const message = adaptiveSessionPreviewDelta(adaptivePreview, fresh);
    prepareSay(trigger, message);
    // Repaint from server truth instead of patching individual text nodes. This
    // replaces every displayed field (including constraints) and, crucially,
    // re-wires Start with the fresh preview fingerprint so the next click cannot
    // loop on the stale token captured by the old listener. The strip and the pick may
    // name the old day too, so their held answers go first.
    CairnWriteInvalidation.invalidateWrite("day_moved");
    await renderToday({ soft: true });
    return false;
  }
  // Another session owns the date: open it (the conflict names it), or re-read today — never a dead-end toast.
  if (response?.ok === false) {
    const resolved = CairnTodayOpenSession.resolveConflict(targetDate, response, openSessionDeps(targetDate, trigger));
    if (resolved) return resolved;
  }
  if (response?.ok !== true || !response.daily_session || !response.session) {
    const message = "This session could not be prepared. Try again in a moment.";
    prepareSay(trigger, message);
    return false;
  }
  sessionPrepareBusy(trigger, false, "Today’s session is ready.");
  announceSessionPrepare("Today’s session is ready.");
  outboxResolveSessionPrerequisite(targetDate);
  enterSession(targetDate, response);
  return true;
}

function rerenderTraining(opts?: Record<string, unknown>): Promise<unknown> | unknown {
  return todayState.tab === "session" ? CairnSessionEntry.gate(todayView, ".sess-dest", renderSession)(opts) : renderToday(opts);
}

// Today's run line: the run the agenda opened for today, painted outside the lift
// card by renderToday. Kept per date so a soft repaint reuses it instead of blinking.
let todayRunLineCache: { date: string; html: string } | null = null;

// Its one tap goes where runs live — Plan -> Endurance — and its sync row (when
// Garmin is set up) keeps the shared Sync-now behaviour.
function openEnduranceWeek(): void {
  todayState.planJump = "endurance";
  activateTab("plan");
}

function wireTodayRunLine(slot: HTMLElement): void {
  slot.querySelectorAll<HTMLElement>("[data-today-run-go]").forEach((button) => {
    if (button.dataset.wired) return;
    button.dataset.wired = "1";
    button.addEventListener("click", openEnduranceWeek);
  });
  if (typeof wireCardioSync === "function") wireCardioSync(slot, () => renderToday({ soft: true }));
}

// The launch card and its facts live in today-session-launch-client.ts.
const todaySessionLaunch = (): Window["CairnTodaySessionLaunch"] => (globalThis as unknown as Window).CairnTodaySessionLaunch;
const sessionLaunchFacts = (opts: SessionLaunchOptions) => todaySessionLaunch().facts(opts);
function sessionLaunchCardHtml(opts: SessionLaunchOptions): string {
  return todaySessionLaunch().cardHtml(opts, dailySessionProvenanceLabel(opts.dailySession));
}

function wireSessionDestination(): void {
  const close = view.querySelector<HTMLButtonElement>("#sessClose");
  if (close && !close.dataset.wired) {
    close.dataset.wired = "1";
    close.addEventListener("click", () => {
      todayState.planReveal = undefined;
      activateTab("today");
    });
  }
  CairnTodayOpenSession.wireDiscard(view, {
    say: toast,
    done: () => { todayState.planReveal = undefined; activateTab("today"); },
  });
  view.querySelectorAll<HTMLElement>(".sess-dest .daybtn").forEach((btn) => {
    if (btn.dataset.wired) return;
    btn.dataset.wired = "1";
    btn.addEventListener("click", () => {
      const dayNumber = Number(btn.dataset.day);
      void openSession(todayState.logDate, {
        source: "manual_plan",
        dayNumber,
        replace: true,
        trigger: btn,
        provenance: { entry: "session_day_switch" },
      });
    });
  });
}

async function renderSession(opts: any = {}): Promise<void> {
  const enteredDate = todayState.logDate;
  const hadSurface = !!todayView.querySelector(".sess-dest");
  const fresh = !hadSurface || sessionFreshNext || !!opts.fresh;
  sessionFreshNext = false;
  if (fresh) CairnTodaySessionFold.begin();

  // A bare entry repaints this date's last session at once (see the snapshot above);
  // a soft repaint, or a surface already on screen, never does.
  if (!opts?.soft && !hadSurface && todayState.tab === "session" && enteredDate) {
    // See session-snapshot-client.ts: only while the reads it was drawn from stand.
    const snap = CairnSessionSnapshot.load(CairnSessionSnapshot.storage(), enteredDate, peekCached);
    if (snap) {
      todayView.classList.remove("today-soft");
      todayView.innerHTML = snap;
      CairnSessionSnapshot.markPainted(enteredDate);
      CairnTodaySessionFold.openAtWork(todayView);
    }
  }

  // One /today?surface=session trip answers the Session's own reads (today-prefetch).
  if (todayState.tab === "session") {
    (globalThis as { CairnTodayPrefetch?: TodayPrefetchApi }).CairnTodayPrefetch?.primeFanIn?.(todayState.logDate, { api: todayApi, localISO }, "session");
  }
  // Today's lift, in the server's one line — requested beside the data load so the
  // header names the plan day (never a rest suggestion as its title) on first paint.
  const strengthLinePromise: Promise<import("../contracts/client-api.js").ClientTodayStrengthLine | null> =
    todayState.logDate === localISO()
      ? (todayApi(`/today-strength-line?date=${encodeURIComponent(todayState.logDate)}`) as Promise<
          import("../contracts/client-api.js").ClientTodayStrengthLine | null
        >).catch(() => null)
      : Promise.resolve(null);
  const paintSeq = CairnSessionSnapshot.claimPaint();
  let todayData: TodayDataLoadResult;
  let prep: any;
  try {
    todayData = await todayDataLoader.load(opts, todayDeps().dataLoad());
    CairnSessionSnapshot.followReads(paintSeq, enteredDate, todayData.revalidations, peekCached, () => {
      if (todayState.tab === "session" && todayState.logDate === enteredDate) return CairnSessionEntry.gate(todayView, ".sess-dest", renderSession)({ soft: true });
    });
    // Nothing opened yet: the card Start would open, never the raw plan (session-preview-card-client.ts).
    todayData.session = await CairnSessionPreviewCard.draw(todayData.session, todayData.isToday);
    prep = await todayPlanSessionPreparation.preparePlanSession(todayDeps().planSession(todayData.session as any, todayData.isToday, todayData));
  } catch (err) {
    // A failed read never replaces a live log, and never leaves a workout looking un-logged.
    // api() already reported an outage; anything else is a fault worth its own row.
    if (!(err instanceof CairnApiError) && (err as Error)?.message !== "swr-offline") window.CairnClientDiagnostics?.reportError?.("render_error", err, { tab: "session", level: "error" });
    if (todayState.tab === "session" && todayState.logDate === enteredDate) CairnSessionSnapshot.keepOnFailedRead(todayView, enteredDate, () => renderSession({ fresh: true }));
    return;
  }
  const { isToday } = todayData;
  const session: any = todayData.session;

  // The primer sits ABOVE the lift list: asked once the plan day is settled, handed to
  // the primer only if it names the same day (see the wait below).
  const primerDayAtStart = todayState.day == null ? null : Number(todayState.day);
  const primerPath = CairnSessionSnapshot.primerPath(todayState.logDate, primerDayAtStart);
  const primerPending = todayApi(primerPath);
  primerPending.catch(() => {});

  const profile: any = todayData.profile;
  const exercises: any[] = (todayData.exercises as any[]) || [];
  if (profile) {
    setDiscipline(profile.primary_discipline);
    setEnduranceGoalSet(!!profile.endurance_goal_json);
  }
  todayState.exModes = Object.fromEntries(exercises.map((e: any) => [e.name, e.mode || "reps"]));
  todayState.exInputs = Object.fromEntries(exercises.filter((e: any) => e?.input).map((e: any) => [e.name, e.input]));

  const day = prep.day;
  const dailySession = prep.dailySession as import("../contracts/client-api.js").ClientDailySessionComposition | null;
  const hasLoggedSets = !!(session && (session.sets || []).length);
  const hasGarmin = !!(session && session.garmin);
  const isFinished = !!(session && session.finished_at);
  const revealOn = !!(
    todayState.planReveal &&
    todayState.planReveal.date === todayState.logDate &&
    todayState.planReveal.on
  );
  const showDone = isFinished && !revealOn;
  const showPlan = !showDone;

  const surface = todayPlanSurfaceRenderer.buildHtml(
    {
      showDone,
      showPlan,
      focus: true,
      session,
      day,
      isToday,
      plan: todayState.plan,
      activeDay: todayState.day,
      logDate: todayState.logDate,
      strengthItems: prep.strengthItems,
      activeItems: prep.activeItems,
      skippedItems: prep.skippedItems,
      loggedByEx: prep.loggedByEx,
      offPlanEx: prep.offPlanEx,
      pendingOffPlan: prep.pendingOffPlan,
      lastSets: prep.lastSets,
      rxByEx: prep.rxByEx,
      strengthJourney: prep.strengthJourney,
      exDone: prep.exDone,
      exTotal: prep.exTotal,
      hasSyncedCardioToday: prep.hasSyncedCardioToday,
      hasLoggedSets: true,
      hasGarmin,
      isRunDay: prep.isRunDay,
      planDayRecovery: prep.planDayRecovery,
      prefillFor: prep.prefillFor,
      attributionFor: prep.attributionFor,
      rxFor: prep.rxFor,
    },
    todayPlanSurfaceRendererDeps()
  );

  const strengthLine = await strengthLinePromise;
  // A first paint waits (briefly) for the primer, or it pushes the list down on landing;
  // a repaint of this date's surface (soft, Undo, Finish, snapshot) carries its card over.
  const carriedPrimer = CairnSessionSnapshot.primerCarry(todayView, enteredDate);
  if (!carriedPrimer) await settledWithin([primerPending], CairnSessionSnapshot.PRIMER_WAIT_MS);
  // The plan day's NAME is the title everywhere ("Pull"); its focus is the quiet
  // second half. The server line owns today's title when it speaks for the day this
  // session holds — or when the accepted session holds no lift at all (a rest/easy
  // read's empty composition), because a rest suggestion is a caveat on the plan
  // day, never its replacement.
  const sessionItems = Array.isArray(dailySession?.items) ? dailySession!.items : [];
  const sessionHoldsLift = sessionItems.some((item) => item && item.kind !== "cardio");
  const linePlanDay = strengthLine && strengthLine.title && strengthLine.day_number != null ? strengthLine : null;
  const lineOwnsTitle =
    !!linePlanDay &&
    (dailySession
      ? !sessionHoldsLift ||
        (dailySession.plan_day_id != null && !!day && Number(day.day_number) === linePlanDay.day_number)
      : !day || Number(day.day_number) === linePlanDay.day_number);
  const planDayName = dailySession && dailySession.plan_day_id == null ? "" : day && day.name ? String(day.name) : "";
  const dayName = lineOwnsTitle
    ? String(linePlanDay!.title)
    : planDayName || dailySession?.title || (session?.title && session.title !== "Session" ? String(session.title) : "") || (prep.isRunDay ? "Today's run" : "Today's training"); // never a bare "Session"
  const dayFocus = lineOwnsTitle
    ? String(linePlanDay!.focus || "")
    : dailySession?.focus && dailySession.focus !== dayName
      ? dailySession.focus
      : day && day.focus
        ? String(day.focus)
        : "";
  const sourceLabel = dailySessionProvenanceLabel(dailySession) || (dailySession
    ? dailySession.source === "adaptive_plan" || dailySession.source === "manual_plan"
      ? `From plan${day && day.name ? ` · ${String(day.name)}` : ""}`
      : "Built for today"
    : null);
  const kicker =
    sourceLabel ||
    (isToday
      ? "TODAY · SESSION"
      : typeof humanDate === "function"
        ? humanDate(todayState.logDate)
        : todayState.logDate);

  // Same stale-render bail as renderToday: the loads above can outlast leaving
  // the Session destination, and this paint must never land on another tab.
  if (todayState.tab !== "session" || todayState.logDate !== enteredDate) return;
  // The gate held this repaint only if a field had focus when it was ASKED. The reads
  // above take seconds on a phone just woken (the resume repaint), long enough to tap a
  // weight field and start typing: swapping every node under the raised keyboard is what
  // left an iPhone on a blank page with its rest bar adrift. A live log being typed into
  // keeps its nodes; the repaint goes back through the gate and lands on the way out.
  if (!fresh && CairnSessionSnapshot.liveSurface(todayView, enteredDate) && CairnSessionEntry.typing(todayView, ".sess-dest")) {
    void CairnSessionEntry.gate(todayView, ".sess-dest", renderSession)({ soft: !!opts?.soft });
    return;
  }
  // Where the page is NOW, not where it was when the reads began: a scroll made while
  // they were in flight is the athlete's, and the repaint must not pull it back.
  const paintY = window.scrollY;
  const inView = CairnTodaySessionFold.hold(todayView);
  if (!CairnSessionSnapshot.mayPaint(paintSeq)) return;
  const sessionDrafts = CairnTodaySessionSetActions.captureExDrafts(todayView);
  todayView.innerHTML = CairnSessionSnapshot.shellHtml(surface, {
    fresh,
    kicker,
    dayName,
    dayFocus,
    why: (lineOwnsTitle && linePlanDay!.caveat) || dailySession?.why || "",
    estimate: dailySession?.est_minutes || null,
    discardHtml: CairnTodayOpenSession.discardHtml(todayState.logDate, todayData.openSession),
    exDone: prep.exDone,
    exTotal: prep.exTotal,
    original: lineOwnsTitle && linePlanDay!.reshaped ? linePlanDay!.original : [],
    startDay:
      lineOwnsTitle && dailySession && !sessionHoldsLift && linePlanDay!.role === "strength" && linePlanDay!.state === "not_started"
        ? { dayNumber: Number(linePlanDay!.day_number), label: `Start ${linePlanDay!.title}` }
        : null,
  });

  // Calm: no mid-workout "apply these targets to my plan" banner in the focused
  // surface — the brain's proposals stay on Today. (Per-lift adapted target lines
  // still render; refreshAdaptedRx is already a no-op here since tab !== "today".)
  todayView.querySelector(".sess-dest .rx-banner")?.remove();
  CairnSessionSnapshot.painted(todayView, enteredDate, carriedPrimer);

  CairnTodaySessionController.wireSessionSurface(
    { session, hasLoggedSets, lastSets: prep.lastSets },
    todaySessionDeps()
  );
  wireExerciseDecisionUndo(todayView, () => renderSession({ soft: true }));
  // Opt-in and device-local: keep the screen lit while this surface is open, so
  // a long rest between heavy sets doesn't end on a locked phone. A no-op when
  // the preference is off, the browser has no wake-lock API, or the session is
  // already finished — FINISH re-renders this destination ~300ms later with
  // tab still "session", and that paint must not quietly take the lock back.
  if (!isFinished && typeof acquireWakeLock === "function") void acquireWakeLock();
  setupAddExercise();
  wireGuides(view);
  wireSessionDestination();
  // After wiring, so a restored draft's input event reaches the live last-set line.
  CairnTodaySessionSetActions.restoreExDrafts(todayView, sessionDrafts);
  // Every set, saved or queued, is on its card now: the finished ones fold (today-session-fold-client.ts).
  CairnTodaySessionFold.settle(todayView, { fresh });

  // Keep a single tab-local bookmark. Validate both the slot and the exercise
  // before returning to it, since changing the plan can reorder the cards.
  const resume = CairnTodayDebrief.trackSessionPlace({
    sessionRoot: todayView.querySelector(".sess-dest") as HTMLElement | null,
    enteredDate,
    dayNumber: day?.day_number,
    fresh,
    hadSurface,
    hasLoggedSets,
    isFinished,
    storage: CairnSessionSnapshot.storage(),
  });

  // A fresh entry places assistive-tech focus on the one session heading, without scrolling to it.
  if (fresh) {
    try {
      (todayView.querySelector(".sess-dayname") as HTMLElement | null)?.focus({ preventScroll: true });
    } catch {}
  }

  // The pre-session primer — "a coach was already here". Best-effort + off the paint
  // path: fetch GET /api/session-primer and hydrate #sessionPrimerSlot (collapsed once
  // the session has logged sets), decorating any fresh movement rows. A missing lib /
  // null payload / a stale render is a calm no-op. Not awaited (never blocks logging).
  const primerDay = todayState.day == null ? null : Number(todayState.day);
  const primerDayNumber = primerDay != null && Number.isFinite(primerDay) ? primerDay : null;
  const primerGuard = () => todayState.tab === "session" && todayState.logDate === enteredDate;
  const primerHydrated = window.CairnSessionPrimer?.hydrate({
    root: todayView,
    date: todayState.logDate,
    dayNumber: primerDayNumber,
    hasLoggedSets,
    api: todayApi,
    guard: primerGuard,
    pending: CairnSessionSnapshot.primerPath(todayState.logDate, primerDayNumber) === primerPath ? primerPending : undefined,
  });
  // Keep this paint (primer included) for the next bare entry's instant repaint.
  void Promise.resolve(primerHydrated)
    .catch(() => {})
    .then(() => {
      if (primerGuard() && todayView.querySelector(".sess-dest")) CairnSessionSnapshot.save(CairnSessionSnapshot.storage(), enteredDate, todayView.innerHTML, peekCached);
    });

  // Opening goes to the lift in progress, once; any later paint leaves the page where it is.
  if (!fresh) window.scrollTo(0, paintY);
  if (!fresh || !CairnTodaySessionFold.openAtWork(todayView, resume)) CairnTodaySessionFold.keep(todayView, inView);
}

Object.assign(globalThis, {
  openSession,
  postExerciseMode,
  reconnectDayReadOverride,
  reconnectSessionSuggest,
  renderSession: (opts?: any) => CairnSessionEntry.gate(todayView, ".sess-dest", renderSession)(opts),
  renderToday,
  reshapeToday,
  refreshTodayBrief,
});

if (typeof window !== "undefined") {
  Object.assign(window, {
    openSession,
    postExerciseMode,
    reconnectDayReadOverride,
    reconnectSessionSuggest,
    renderSession: (opts?: any) => CairnSessionEntry.gate(todayView, ".sess-dest", renderSession)(opts),
    renderToday,
    reshapeToday,
    refreshTodayBrief,
  });
}
