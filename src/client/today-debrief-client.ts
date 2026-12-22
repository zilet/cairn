// @ts-check
// Today's ONE block about what is already in ("How it went") + session place-restore.
//
// It stands inside `[data-brief-activities]`, painted with the screen from the finished
// session row and the held debrief (GET /api/sessions/debrief), so the first frame already
// has its final shape. A run still planned keeps its own line under it.
{
  type Debrief = import("../contracts/client-api.js").ClientActivityDebrief;
  type AskContextPayload = {
    kind: "today" | "session" | "intake" | "horizon" | "you";
    label: string;
    promptContext?: string;
  };
  type DebriefMountDeps = {
    date: string;
    peek<T>(key: string): { data: T; fresh: boolean } | null;
    load<T>(path: string, options: { key: string }): Promise<T>;
    /** The day's session is open again: a kept debrief's lift is not finished any more. */
    liftOpen?: boolean;
    /** The day read's own word that a run is in, ahead of the debrief. */
    runIn?: RunIn;
    /** The day's active pain notes, on their way. */
    watching?: Promise<string[]>;
    openSession?(): void;
    openEndurance?(): void;
    openHistory?(): void;
  };

  const debriefKey = (date: string): string => `debrief:${date}`;
  const debriefPath = (date: string): `/sessions/debrief?${string}` => `/sessions/debrief?date=${encodeURIComponent(date)}`;

  function isDebrief(value: unknown): value is Debrief {
    if (!value || typeof value !== "object") return false;
    const row = value as Partial<Debrief>;
    return typeof row.headline === "string" && Array.isArray(row.lines) && (!!row.run || !!row.strength);
  }

  type RunIn = { km: number | null } | null | undefined;
  type RunPart = Partial<NonNullable<Debrief["run"]>>;

  /** The run the block shows: the debrief's, else the little the day read already knows. */
  function runPart(debrief: Debrief | null, runIn: RunIn): RunPart | null {
    if (debrief?.run) return debrief.run;
    if (!runIn) return null;
    return { sport: "run", title: "Run", summary_line: Number(runIn.km) > 0 ? fmtDist(runIn.km, CairnFmt.units().distance) : "" };
  }

  /** The finished session row Today already holds, or null when the lift is not in. */
  type DoneSession = Record<string, unknown> & { title?: unknown; day_name?: unknown; sets?: unknown; finished_at?: unknown };
  type DoneInput = {
    date: string;
    /** Today's finished session: the block paints from it at once, with or without the debrief. */
    session?: DoneSession | null;
    /** A session row exists and is still open (reopened): the lift is not in, whatever a kept debrief says. */
    liftOpen?: boolean;
    dayName?: unknown;
    debrief?: unknown;
    /** Short labels of the pain notes still being watched; null while nobody has answered yet. */
    watching?: readonly string[] | null;
    /** The day read's own word that a run is in (`strength_line.run_in`), ahead of the debrief. */
    runIn?: RunIn;
  };

  const line = (value: unknown): string => String(value ?? "").trim();

  /** The finished session in one line: "12 sets · 4 lifts · 35 min · 11,433 lb". */
  function sessionFacts(session: DoneSession): string {
    const sets = (Array.isArray(session.sets) ? session.sets : []) as Array<{ exercise?: unknown }>;
    const lifts = new Set(sets.map((set) => String(set?.exercise ?? ""))).size;
    const status = (globalThis as { CairnTodaySessionStatus?: Window["CairnTodaySessionStatus"] }).CairnTodaySessionStatus;
    const volume = status?.setsTonnage(sets) ?? 0;
    const minutes = Math.round(Number(session.duration_min) || 0);
    return [counted(sets.length, "set"), counted(lifts, "lift"), minutes > 0 ? `${minutes} min` : "", volume ? CairnFmt.weight(Math.round(volume)) : ""]
      .filter(Boolean)
      .join(" · ");
  }
  const counted = (n: number, word: string): string => (n ? `${n} ${word}${n === 1 ? "" : "s"}` : "");

  function newBestHtml(debrief: Debrief | null): string {
    const bests = (debrief?.strength?.highlights ?? []).filter((row) => row?.exercise && row.pr_label);
    const lead = bests[0];
    if (!lead) return "";
    const figure = line(lead.pr_label).replace(/\s*[—-]\s*new best\s*$/i, "");
    return `<p class="tdone-best"><span class="lbl tdone-best-k">New best</span> <span class="tdone-best-t">${escHtml(lead.exercise)}</span> <span class="tdone-best-n">${escHtml(figure)}${bests.length > 1 ? ", and more" : ""}</span></p>`;
  }

  /** The day's run or other activity. */
  function activityHtml(debrief: Debrief | null, runIn?: RunIn): string {
    const run = runPart(debrief, runIn);
    if (!run) return "";
    const title = line(run.title) || line(debrief?.headline).replace(/ debrief$/, "");
    const said = line(run.summary_line);
    // Nothing measured: the title and the one word, never an empty row of figures.
    const facts = !said || said === `${title} logged` ? "Logged" : said;
    return `<div class="tdone-run"><h3 class="tdebrief-h">${escHtml(title)}</h3>
      <p class="tdone-facts">${escHtml(facts)}</p>
      ${line(run.comparison_line) ? `<p class="tdone-note">${escHtml(line(run.comparison_line))}</p>` : ""}</div>`;
  }

  const weekHtml = (debrief: Debrief | null, runIn?: RunIn): string =>
    runPart(debrief, runIn)?.sport === "run"
      ? `<button type="button" class="linkbtn linkbtn-plain tdone-act" data-debrief-week>See the week in Endurance →</button>`
      : "";

  function watchHtml(watching: readonly string[] | null | undefined): string {
    const areas = (watching ?? []).map(line).filter(Boolean);
    return areas.length
      ? `<button type="button" class="tdone-watch" data-done-open aria-label="${escAttr(`Watching ${areas.join(", ")}, open the finished session`)}"><span class="lbl">Watching</span><span class="tdone-watch-t">${escHtml(areas.join(", "))}</span><span aria-hidden="true">›</span></button>`
      : "";
  }

  /**
   * The ONE block about what is already in today: the finished lift (title, one facts line,
   * a new best, how it felt), then the run or other activity, then three quiet actions.
   * The title opens the finished Session, which holds the rest: per-lift detail, what was
   * learned, pain notes with their history. "" when nothing is logged.
   *
   * It never waits for a read. What is still on its way — a new best, the run's own line,
   * the pain notes — has its height held (`data-hold`) in the first frame and fills it, so
   * nothing around it moves; an answer with nothing to say leaves the space as it was, and
   * a repaint over a block already on screen keeps the heights it has.
   */
  function doneBlockHtml(input: DoneInput): string {
    const debrief = isDebrief(input.debrief) ? input.debrief : null;
    const session = input.session?.finished_at ? input.session : null;
    const strength = !session && !input.liftOpen ? debrief?.strength ?? null : null;
    const status = (globalThis as { CairnTodaySessionStatus?: Window["CairnTodaySessionStatus"] }).CairnTodaySessionStatus;
    const run = activityHtml(debrief, input.runIn);
    const hold = (name: string, pending: boolean): string =>
      `${name}${pending || document.querySelector(`[data-today-debrief] [${name}][data-hold]`) ? " data-hold" : ""}`;
    if (!session && !strength && !run) return "";
    let lift = "";
    if (session || strength) {
      const title = line(session?.title) || line(input.dayName) || line(session?.day_name) || line(strength?.title) || "Session";
      const facts = session
        ? sessionFacts(session)
        : [
            counted(strength!.sets_count, "set"),
            counted(strength!.exercises_count, "lift"),
            strength!.duration_min ? `${strength!.duration_min} min` : "",
            strength!.tonnage_words ?? "",
          ]
            .filter(Boolean)
            .join(" · ");
      const rated = !!session && Array.isArray(session.sets) && session.sets.length > 0;
      const feel = rated && status ? (status.hasFeedback(session) ? status.feedbackDoneHtml(session) : status.feedbackFormHtml(session)) : "";
      lift = `<button type="button" class="tdone-open" data-done-open aria-label="${escAttr(`${title}, open the finished session`)}"><span class="tdebrief-h">${escHtml(title)}</span><span class="tdone-go" aria-hidden="true">›</span></button>
      <p class="tdone-facts">${escHtml(facts || "Logged")}</p>
      <div ${hold("data-done-best", !!session && !debrief?.strength)}>${newBestHtml(debrief)}</div>
      ${session ? `<div id="feedbackSlot" class="feedback-slot tdone-feel">${feel.replace(LIFECYCLE_HOST, "")}</div>` : ""}`;
    }
    return `<section class="tdebrief tdone" data-today-debrief${lift ? " data-done-lift" : ""} aria-label="How it went">
      <div class="tdebrief-k lbl">How it went</div>
      ${lift}
      <div ${hold("data-done-run", !!input.runIn && !debrief?.run)}>${run}</div>
      <div class="tdone-acts"><button type="button" class="linkbtn linkbtn-plain tdone-act" data-debrief-ask>Ask about this</button>${
        session ? `<button type="button" class="linkbtn linkbtn-plain tdone-act" id="reopenBtn">Log more</button>` : ""
      }<button type="button" class="linkbtn linkbtn-plain tdone-act" data-done-history>In your history ›</button><span class="tdone-week" data-done-week>${weekHtml(debrief, input.runIn)}</span></div>
      <div ${hold("data-done-watch", !!session && input.watching === null)}>${lift ? watchHtml(input.watching) : ""}</div>
    </section>`;
  }
  const LIFECYCLE_HOST = "<div data-symptom-lifecycle></div>";

  function debriefHtml(debrief: Debrief | null | undefined): string {
    return doneBlockHtml({ date: line(debrief?.date), debrief });
  }

  /** The run line under the lift, less a "Run · logged" the block already carries. */
  function runLineOnce(html: string, debrief: unknown, runIn?: RunIn): string {
    const run = runPart(isDebrief(debrief) ? debrief : null, runIn);
    if (!run || run.sport !== "run" || !html.includes("Run · logged</span>")) return html;
    return !run.distance || html.includes(escHtml(run.distance)) ? "" : html;
  }

  /** What is logged today, with today's run line: the Brief's own activities section. */
  function activitiesHtml(input: DoneInput & { liftHtml?: string; runLineHtml?: string }): string {
    return `${input.liftHtml ?? ""}<div id="todayDebriefSlot" class="tdebrief-slot" aria-live="off">${doneBlockHtml(input)}</div><div id="todayRunSlot">${runLineOnce(input.runLineHtml ?? "", input.debrief, input.runIn)}</div>`;
  }

  // The pain notes still being watched, kept in memory for this page only: they are the
  // athlete's own words about their body, so they never enter the stored reads.
  let watched: { date: string; areas: string[] } | null = null;
  const watching = (date: string): string[] | null => (watched?.date === date ? watched.areas : null);

  async function loadWatching(date: string, api: (path: string) => Promise<unknown>): Promise<string[]> {
    try {
      const rows = await api(`/training-symptoms?on=${encodeURIComponent(date)}`);
      const areas = (Array.isArray(rows) ? rows : [])
        .filter((row) => row && row.status === "active")
        .map((row) => line(row.area_text) || line(row.report_text))
        .filter(Boolean);
      watched = { date, areas };
    } catch {
      /* what was last known stands; with nothing known the slot stays empty */
    }
    return watching(date) ?? [];
  }

  function openDebriefInAsk(debrief: Debrief): void {
    const prompt = debrief.ask_prompt || "How was today's training?";
    const context: AskContextPayload = debrief.ask_context || {
      kind: "today",
      label: debrief.headline,
      promptContext: debrief.lines.slice(0, 3).join(" "),
    };
    if (typeof gotoChatWith === "function") {
      (gotoChatWith as (t: string, o?: MealChatOptions & { context?: AskContextPayload }) => void)(prompt, { context });
    }
  }

  function mountTodayDebrief(root: ParentNode, deps: DebriefMountDeps): () => void {
    const group = root.querySelector("[data-brief-activities]");
    if (!group || !deps.date) return () => {};
    let slot = group.querySelector("#todayDebriefSlot");
    if (!slot) {
      slot = group.ownerDocument.createElement("div");
      slot.id = "todayDebriefSlot";
      slot.className = "tdebrief-slot";
      slot.setAttribute("aria-live", "off");
      const runSlot = group.querySelector("#todayRunSlot");
      if (runSlot) runSlot.before(slot);
      else group.append(slot);
    }

    let live = true;
    let current: Debrief | null = null;

    const part = (selector: string, html: string): void => {
      const el = slot?.querySelector(selector);
      if (el && el.innerHTML !== html) el.innerHTML = html;
    };

    function paint(value: unknown): void {
      if (!live || !slot || !slot.isConnected) return;
      current = isDebrief(value) ? value : null;
      // The finished lift is painted from the session itself: only what the debrief adds is
      // written, so a rating under the finger is never rebuilt.
      if (slot.querySelector("[data-done-lift] #feedbackSlot")) {
        part("[data-done-best]", newBestHtml(current));
        part("[data-done-run]", activityHtml(current, deps.runIn));
        part("[data-done-week]", weekHtml(current, deps.runIn));
      } else {
        const html = doneBlockHtml({ date: deps.date, debrief: current, liftOpen: deps.liftOpen, watching: watching(deps.date), runIn: deps.runIn });
        if (slot.innerHTML !== html) slot.innerHTML = html;
      }
      const run = group!.querySelector("#todayRunSlot");
      if (run?.innerHTML) {
        const once = runLineOnce(run.innerHTML, current, deps.runIn);
        if (once !== run.innerHTML) run.innerHTML = once;
      }
    }

    // Late pain notes stand last in the block, so nothing above them moves.
    deps.watching
      ?.then((areas) => {
        if (live && slot?.isConnected && slot.querySelector("[data-done-lift]")) part("[data-done-watch]", watchHtml(areas));
      })
      .catch(() => {});

    const warm = deps.peek<unknown>(debriefKey(deps.date));
    if (warm) paint(warm.data);

    deps
      .load<unknown>(debriefPath(deps.date), { key: debriefKey(deps.date) })
      .then((data) => paint(data))
      .catch(() => {});

    if (typeof CairnUiActions === "undefined") {
      return () => {
        live = false;
      };
    }
    return CairnUiActions.mount(slot, "today-debrief", ({ delegate }) => {
      delegate("click", {
        "debrief-ask": () => {
          if (current) openDebriefInAsk(current);
          else if (typeof gotoChatWith === "function") gotoChatWith("How did today's session look?");
        },
        "debrief-week": () => deps.openEndurance?.(),
        "done-open": () => deps.openSession?.(),
        "done-history": () => deps.openHistory?.(),
      });
      return () => {
        live = false;
      };
    });
  }

  /** Group Today's run line inside the Brief's activities section when present. */
  function groupTodayRunSlot(root: ParentNode): void {
    const activities = root.querySelector("[data-brief-activities]");
    const run = root.querySelector("#todayRunSlot");
    if (activities && run && run.parentNode !== activities) activities.append(run);
  }

  /**
   * Bookmark the active exercise card inside Session and return the matching
   * card to scroll back to on a fresh reopen after leaving/locking.
   */
  function trackSessionPlace(opts: {
    sessionRoot: HTMLElement | null;
    enteredDate: string;
    dayNumber: unknown;
    fresh: boolean;
    hadSurface: boolean;
    hasLoggedSets: boolean;
    isFinished: boolean;
    storage: Pick<Storage, "getItem" | "setItem"> | null | undefined;
  }): HTMLElement | null {
    const { sessionRoot, enteredDate, dayNumber, fresh, hadSurface, hasLoggedSets, isFinished, storage } = opts;
    if (!sessionRoot || isFinished) return null;
    const key = "cairn.session.place.v1";
    const cards = () => Array.from(sessionRoot.querySelectorAll<HTMLElement>(".ex[data-card]"));
    const identity = (el: HTMLElement, i: number) =>
      JSON.stringify([enteredDate, dayNumber, i, el.dataset.card, el.dataset.mode]);
    const remember = (event: Event) => {
      const card = event.target instanceof Element ? event.target.closest<HTMLElement>(".ex[data-card]") : null;
      if (card) {
        try {
          storage?.setItem(key, identity(card, cards().indexOf(card)));
        } catch {}
      }
    };
    sessionRoot.addEventListener("focusin", remember);
    sessionRoot.addEventListener("click", remember); // a tap; a finger that only scrolls past is no bookmark
    if (fresh && !hadSurface && hasLoggedSets) {
      try {
        const saved = storage?.getItem(key);
        return cards().find((el, i) => identity(el, i) === saved) ?? null;
      } catch {}
    }
    return null;
  }

  function saveSnapshot(key: string, date: string, html: string): void {
    try {
      sessionStorage.setItem(key, JSON.stringify({ date, html }));
    } catch {}
  }

  function loadSnapshot(key: string, date: string): string | null {
    try {
      const raw = sessionStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { date?: unknown; html?: unknown } | null;
      return parsed && parsed.date === date && typeof parsed.html === "string" ? parsed.html : null;
    } catch {
      return null;
    }
  }

  /** Today's new-result card. Most days nothing arrived: only a result loads its bundle. */
  function mountTodayArrival(root: ParentNode, ask: (path: string) => Promise<unknown>): void {
    const slot = root.querySelector<HTMLElement>("#healthArrivalSlot");
    if (!slot) return;
    void (async () => {
      const result = (await ask("/health-docs/arrival?today=1")) as
        | import("../contracts/health-records.js").ClientHealthResultArrival
        | null;
      if (!result?.id || !slot.isConnected) return;
      await withBundle("health-arrival", () => mountHealthArrival(slot, true, undefined, result));
    })().catch(() => {
      /* an optional card: Records still holds the result */
    });
  }

  const CAIRN_TODAY_DEBRIEF = {
    activitiesHtml,
    debriefHtml,
    debriefKey,
    debriefPath,
    doneBlockHtml,
    loadWatching,
    runLineOnce,
    watching,
    mountTodayDebrief,
    groupTodayRunSlot,
    mountTodayArrival,
    trackSessionPlace,
    saveSnapshot,
    loadSnapshot,
  };

  Object.assign(globalThis, { CairnTodayDebrief: CAIRN_TODAY_DEBRIEF });
  if (typeof window !== "undefined") {
    Object.assign(window, { CairnTodayDebrief: CAIRN_TODAY_DEBRIEF });
  }
}
