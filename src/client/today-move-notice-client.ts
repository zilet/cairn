// @ts-check
// Session move notices with Undo, and the tap that opens the Adjust Today sheet
// (today-adjust-sheet-client.ts, in the lazy session-ideate bundle).
//
// Move notices sit inside `[data-brief-activities]` and deduplicate against the
// week strip's `[data-tstrip-now]` summary so a moved session never renders twice.
{
  type ChangesRead = import("../contracts/brain-changes.js").ClientBrainChanges;
  type ChangeRow = import("../contracts/brain-changes.js").ClientBrainChange;
  type MoveNoticeDeps = {
    state: { logDate: string; planJump?: string | null };
    api(path: string, opts?: RequestInit & { headers?: Record<string, string> }): Promise<unknown>;
    activateTab(tab: string): unknown;
    toast(message: string): void;
    invalidate(key: string): void;
    refreshToday(options: { soft: boolean }): unknown;
  };
  type AdjustSheetContext = Parameters<typeof CairnTodayAdjustSheet.openAdjustSheet>[0];

  function tomorrowIso(today: string): string {
    const d = new Date(`${today}T00:00:00Z`);
    if (!Number.isFinite(d.getTime())) return "";
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }

  /** All coach moves/changes affecting today or tomorrow, deduped by id. */
  function matchingChanges(read: ChangesRead | null | undefined, today: string, todayOnly = false): ChangeRow[] {
    const next = todayOnly ? today : tomorrowIso(today);
    const out: ChangeRow[] = [];
    const seen = new Set<number>();
    for (const day of read?.days || []) {
      for (const row of day?.changes || []) {
        if (!row || seen.has(row.id)) continue;
        const openDay = row.open_day || "";
        if (!openDay || (openDay !== today && openDay !== next)) continue;
        if (row.state !== "applied" && row.state !== "announced") continue;
        if (!row.new && !row.undo?.available) continue;
        seen.add(row.id);
        out.push(row);
      }
    }
    return out;
  }

  /** At most this many notices by the lift; the changes line counts the rest. */
  const MAX_TODAY = 2;
  /** The changes that stand by today's open lift; the changes line leaves these out. */
  const todayNotices = (read: ChangesRead | null | undefined, today: string): ChangeRow[] =>
    matchingChanges(read, today, true).slice(0, MAX_TODAY);

  /**
   * What the team changed about TODAY's session, by the lift card, with its Undo. Every
   * other change waits in the changes line. Reads the feed the line reads.
   */
  function mountToday(root: ParentNode, deps: MoveNoticeDeps): void {
    const { key, path } = CairnChangesLineController;
    const day = deps.state.logDate;
    const paint = (read: ChangesRead | null | undefined): void => {
      if (deps.state.logDate === day) syncMoveNotices(root, read, deps, true);
    };
    const warm = peekCached<ChangesRead>(key);
    if (warm) paint(warm.data);
    cachedApi(path, { key })
      .then((read) => paint(read as ChangesRead))
      .catch(() => {});
  }

  function removeDuplicateStripNotes(group: Element, dates: Set<string>): void {
    const nowBox = group.querySelector("[data-tstrip-now]");
    if (!nowBox) return;
    for (const el of Array.from(nowBox.querySelectorAll(".tstrip-now"))) {
      const d = el.getAttribute("data-tstrip-date") || "";
      if (d && dates.has(d)) el.remove();
    }
  }

  function buildChangeCard(
    doc: Document,
    change: ChangeRow,
    today: string,
    deps: MoveNoticeDeps,
  ): HTMLElement {
    const card = doc.createElement("div");
    card.className = "brief-change";
    card.dataset.sessionChange = String(change.id);
    if (change.open_day) card.dataset.changeDate = change.open_day;
    const heading = doc.createElement("strong");
    heading.textContent = (change.open_day === today ? "Today · " : "Tomorrow · ") + change.title;
    card.append(heading);
    if (change.why) {
      const why = doc.createElement("div");
      why.textContent = change.why;
      card.append(why);
    }
    if (change.undo?.available) {
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "linkbtn linkbtn-plain";
      const hold = change.state === "announced";
      button.textContent = hold ? "Hold change" : "Undo";
      if (change.undo.label) button.setAttribute("aria-label", `${button.textContent} · ${change.undo.label}`);
      button.addEventListener("click", () => {
        if (typeof CairnDecisionUndoController === "undefined") return;
        void CairnDecisionUndoController.revert(button, change.id, deps, {
          reason: "From the session on Today",
          success: hold ? "Change held" : "Change undone",
          stale: "This change can no longer be undone.",
          failed: "Couldn’t undo the change. Try again.",
          after: () => {
            if (card.isConnected && deps.state.logDate === today) {
              card.remove();
              return deps.refreshToday({ soft: true });
            }
          },
        });
      });
      card.append(button);
    }
    return card;
  }

  /** Dynamically locates `[data-brief-activities]` so Brief swaps never drop move notices. */
  function syncMoveNotices(root: ParentNode, read: ChangesRead | null | undefined, deps: MoveNoticeDeps, todayOnly = false): void {
    const group = root.querySelector("[data-brief-activities]");
    if (!group || !group.isConnected) return;
    const today = deps.state.logDate;
    const changes = todayOnly ? todayNotices(read, today) : matchingChanges(read, today);

    const busyIds = new Set<string>();
    for (const prev of Array.from(group.querySelectorAll<HTMLElement>("[data-session-change]"))) {
      if (prev.querySelector("[aria-busy=true]")) {
        if (prev.dataset.sessionChange) busyIds.add(prev.dataset.sessionChange);
      } else {
        prev.remove();
      }
    }
    if (!changes.length) return;

    const coveredDates = new Set(changes.map((c) => c.open_day).filter((d): d is string => !!d));
    removeDuplicateStripNotes(group, coveredDates);

    const anchor = group.querySelector("#todayDebriefSlot, #todayRunSlot");
    for (const change of changes) {
      if (busyIds.has(String(change.id))) continue;
      const card = buildChangeCard(group.ownerDocument, change, today, deps);
      if (anchor) anchor.before(card);
      else group.append(card);
    }
  }

  function mountChangesLine(root: ParentNode, deps: MoveNoticeDeps): () => void {
    const anchor = root.querySelector("#cfocusSlot") || root.querySelector("#attentionLead");
    const parent = anchor?.parentNode;
    if (!anchor || !parent) return () => {};
    let slot = root.querySelector("#changesLineSlot");
    if (!slot) {
      slot = anchor.ownerDocument.createElement("div");
      slot.id = "changesLineSlot";
      slot.className = "changes-line-slot";
      parent.insertBefore(slot, anchor);
    }
    return CairnChangesLineController.mount(slot, {
      onRead: (read) => syncMoveNotices(root, read, deps),
      peek: (key) => peekCached(key),
      load: (path, options) => cachedApi(path, options),
      reducedMotion: () => reducedMotion(),
      open: () => {
        deps.state.planJump = "coach";
        deps.activateTab("plan");
      },
    });
  }

  function wireAdjustTrigger(root: Element, getCtx: () => AdjustSheetContext | null): () => void {
    if (typeof CairnUiActions === "undefined") return () => {};
    return CairnUiActions.mount(root, "today-adjust", ({ delegate }) => {
      delegate("click", {
        "adjust-today": () => {
          const ctx = getCtx();
          if (!ctx) return;
          void Promise.resolve(withBundle("session-ideate", () => CairnTodayAdjustSheet.openAdjustSheet(ctx))).catch(() =>
            toast("Couldn't open that — check your connection")
          );
        },
      });
      return () => {};
    });
  }

  function wireTodayAdjust(
    root: Element,
    opts: {
      state: {
        logDate: string;
        day: number | null;
        plan: Array<{ day_number?: unknown; name?: unknown }>;
        brief?: { date?: unknown; override?: unknown; read?: unknown } | null;
      };
      getFallbackRead(): unknown;
      getBriefDeps(): ClientTodayBriefControllerDeps;
      askForSession(args: { minutes?: unknown; focus?: unknown; equipment?: unknown; constraints?: unknown }): unknown;
      reshapeToday(): unknown;
    }
  ): () => void {
    return wireAdjustTrigger(root, () => {
      const s = opts.state;
      const currentRead = (
        s.brief && s.brief.date === s.logDate ? s.brief.read : opts.getFallbackRead()
      ) as (Partial<import("../contracts/client.js").ClientDayRead> & { focus?: unknown; headline?: unknown; why?: unknown; est_minutes?: unknown }) | null;
      const activeOverride = s.brief && s.brief.date === s.logDate ? s.brief.override : "";
      const matchDay = s.plan.find((d) => Number(d?.day_number) === Number(s.day));
      const bDeps = opts.getBriefDeps();
      return {
        kind: typeof CairnTodayBrief !== "undefined" ? CairnTodayBrief.kind(currentRead) : String(currentRead?.kind || "train"),
        estMinutes: currentRead?.est_minutes != null ? Number(currentRead.est_minutes) : null,
        activeOverride: String(activeOverride || ""),
        planDayName: String(matchDay?.name || ""),
        focus: String(currentRead?.focus || ""),
        headline: String(currentRead?.headline || ""),
        why: String(currentRead?.why || ""),
        applyOverride: (intent: string) => {
          const brief = root.querySelector(".brief");
          if (!brief || brief.classList.contains("is-thinking")) return;
          if (typeof CairnTodayBriefOverrideClient !== "undefined") {
            CairnTodayBriefOverrideClient.paintBriefReshaping(brief, null, bDeps);
            s.brief = null;
            void bDeps.runOp(
              "day_read_override",
              { date: s.logDate, override: intent, agent: "auto" },
              CairnTodayBriefOverrideClient.dayReadOverrideOpOpts({ intent, prevFocus: currentRead?.focus }, bDeps)
            );
          }
        },
        askForSession: (args) => {
          void opts.askForSession(args);
        },
        resetRead: () => {
          const btn = root.querySelector<HTMLElement>("[data-steerreset]");
          if (btn) btn.click();
          else void opts.reshapeToday();
        },
      };
    });
  }

  const CAIRN_TODAY_MOVE_NOTICE = {
    matchingChanges,
    syncMoveNotices,
    todayNotices,
    mountToday,
    mountChangesLine,
    wireAdjustTrigger,
    wireTodayAdjust,
  };

  Object.assign(globalThis, { CairnTodayMoveNotice: CAIRN_TODAY_MOVE_NOTICE });
  if (typeof window !== "undefined") {
    Object.assign(window, { CairnTodayMoveNotice: CAIRN_TODAY_MOVE_NOTICE });
  }
}
