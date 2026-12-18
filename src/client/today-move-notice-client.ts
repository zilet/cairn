// @ts-check
// Session move notices with Undo + Adjust Today bottom sheet.
//
// Move notices sit inside `[data-brief-activities]` and deduplicate against the
// week strip's `[data-tstrip-now]` summary so a moved session never renders twice.
{
  type ChangesRead = import("../contracts/brain-changes.js").ClientBrainChanges;
  type ChangeRow = import("../contracts/brain-changes.js").ClientBrainChange;
  type AskContextPayload = {
    kind: "today" | "session" | "intake" | "horizon" | "you";
    label: string;
    promptContext?: string;
  };
  type MoveNoticeDeps = {
    state: { logDate: string; planJump?: string | null };
    api(path: string, opts?: RequestInit & { headers?: Record<string, string> }): Promise<unknown>;
    activateTab(tab: string): unknown;
    toast(message: string): void;
    invalidate(key: string): void;
    refreshToday(options: { soft: boolean }): unknown;
  };
  type AdjustSheetContext = {
    kind: string;
    estMinutes: number | null;
    activeOverride: string;
    planDayName: string;
    focus: string;
    headline: string;
    why: string;
    applyOverride(intent: string): void;
    askForSession(opts: { minutes?: unknown; focus?: unknown; equipment?: unknown; constraints?: unknown }): void;
    resetRead(): void;
  };

  const EQUIP_PRESETS = ["Dumbbells only", "Bodyweight", "No barbell", "Hotel gym"] as const;

  function tomorrowIso(today: string): string {
    const d = new Date(`${today}T00:00:00Z`);
    if (!Number.isFinite(d.getTime())) return "";
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }

  /** All coach moves/changes affecting today or tomorrow, deduped by id. */
  function matchingChanges(read: ChangesRead | null | undefined, today: string): ChangeRow[] {
    const next = tomorrowIso(today);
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
  function syncMoveNotices(root: ParentNode, read: ChangesRead | null | undefined, deps: MoveNoticeDeps): void {
    const group = root.querySelector("[data-brief-activities]");
    if (!group || !group.isConnected) return;
    const today = deps.state.logDate;
    const changes = matchingChanges(read, today);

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

  function adjustSheetHtml(options: {
    kind?: string;
    estMinutes?: number | null;
    activeOverride?: string;
    equipPresets?: readonly string[];
  }): string {
    const kind = String(options.kind || "train");
    const active = String(options.activeOverride || "");
    const mins = options.estMinutes != null && Number.isFinite(Number(options.estMinutes)) ? Number(options.estMinutes) : null;
    const rows: Array<{ intent: string; title: string; effect: string }> = [];
    if (active !== "short on time" && !(mins != null && mins <= 30)) {
      rows.push({
        intent: "short on time",
        title: "Less time today",
        effect: "Reshapes today's read for a shorter window and drafts a ~30 min session to review before starting.",
      });
    }
    if (kind !== "easy" && active !== "give me an easy day") {
      rows.push({
        intent: "give me an easy day",
        title: "Easier day",
        effect: "Softens today's intensity target without changing your saved program.",
      });
    }
    if (kind !== "rest" && active !== "rough night") {
      rows.push({
        intent: "rough night",
        title: "Rough night",
        effect: "Accounts for short sleep and dials today's effort back.",
      });
    }
    const presets = options.equipPresets || EQUIP_PRESETS;
    const optHtml = rows
      .map(
        (r) => `<button type="button" class="adjust-opt" data-adjust-override="${escAttr(r.intent)}">
          <span class="adjust-opt-t">${escHtml(r.title)}</span>
          <span class="adjust-opt-d">${escHtml(r.effect)}</span>
        </button>`
      )
      .join("");
    const chipsHtml = presets
      .map((p) => `<button type="button" class="adjust-chip" data-adjust-equip-chip="${escAttr(p)}">${escHtml(p)}</button>`)
      .join("");

    return `<div class="sug-sheet-head">
        <h2 class="sug-sheet-title" id="adjustSheetTitle">Adjust today</h2>
        <button type="button" class="xbtn sug-sheet-x" data-ui-sheet-close aria-label="Close">✕</button>
      </div>
      <p class="sug-sheet-lead">Adjust today only — your weekly plan stays put until you review and apply a change.</p>
      ${optHtml ? `<div class="adjust-opts">${optHtml}</div>` : ""}
      <div class="adjust-block">
        <div class="adjust-opt-t">Different equipment</div>
        <p class="adjust-opt-d">Drafts a session for today using what you have, for you to review before starting.</p>
        <div class="adjust-chips">${chipsHtml}</div>
        <div class="adjust-row">
          <input type="text" class="adjust-input" data-adjust-equip-input autocomplete="off" aria-label="Equipment available" placeholder="e.g. kettlebell and pull-up bar">
          <button type="button" class="pillbtn" data-adjust-equip-go>Draft</button>
        </div>
      </div>
      <div class="adjust-block">
        <div class="adjust-opt-t">Ask Cairn about today</div>
        <p class="adjust-opt-d">Opens Ask with today's plan attached so nothing changes until you confirm.</p>
        <div class="adjust-row">
          <input type="text" class="adjust-input" data-adjust-ask-input autocomplete="off" aria-label="Ask about today's plan" placeholder="e.g. swap legs for upper body today">
          <button type="button" class="pillbtn pill-accent" data-adjust-ask-go>Open in Ask</button>
        </div>
      </div>
      ${active ? `<button type="button" class="linkbtn linkbtn-plain adjust-reset" data-adjust-reset>Back to today's read</button>` : ""}`;
  }

  function openAskWithTodayContext(text: string, ctx: AdjustSheetContext): void {
    const prompt = text.trim() || "Can we adjust today's plan?";
    const label = ctx.planDayName ? `Today · ${ctx.planDayName}` : "Today's plan";
    const summary = [ctx.headline, ctx.focus, ctx.why].filter(Boolean).join(" — ");
    const context: AskContextPayload = {
      kind: "today",
      label,
      ...(summary ? { promptContext: summary } : {}),
    };
    if (typeof gotoChatWith === "function") {
      (gotoChatWith as (t: string, o?: MealChatOptions & { context?: AskContextPayload }) => void)(prompt, { context });
    }
  }

  function openAdjustSheet(ctx: AdjustSheetContext): boolean {
    if (typeof CairnUiSheet === "undefined") return false;
    const handle = CairnUiSheet.open({
      html: adjustSheetHtml({ kind: ctx.kind, estMinutes: ctx.estMinutes, activeOverride: ctx.activeOverride }),
      labelledBy: "adjustSheetTitle",
      sheetClass: "ui-sheet adjust-sheet",
      sheetTag: "section",
    });
    const sheet = handle.sheet;
    sheet.querySelectorAll<HTMLElement>("[data-adjust-override]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const intent = btn.getAttribute("data-adjust-override") || "";
        handle.close({ instant: true });
        if (intent) ctx.applyOverride(intent);
      });
    });
    sheet.querySelectorAll<HTMLElement>("[data-adjust-equip-chip]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const equipment = chip.getAttribute("data-adjust-equip-chip") || "";
        handle.close({ instant: true });
        if (equipment) ctx.askForSession({ equipment, constraints: `use ${equipment}` });
      });
    });
    const equipInput = sheet.querySelector<HTMLInputElement>("[data-adjust-equip-input]");
    sheet.querySelector("[data-adjust-equip-go]")?.addEventListener("click", () => {
      const equipment = (equipInput?.value || "").trim();
      handle.close({ instant: true });
      ctx.askForSession(equipment ? { equipment, constraints: `use ${equipment}` } : {});
    });
    const askInput = sheet.querySelector<HTMLInputElement>("[data-adjust-ask-input]");
    const sendAsk = () => {
      const text = askInput?.value || "";
      handle.close({ instant: true });
      openAskWithTodayContext(text, ctx);
    };
    sheet.querySelector("[data-adjust-ask-go]")?.addEventListener("click", sendAsk);
    askInput?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        sendAsk();
      }
    });
    sheet.querySelector("[data-adjust-reset]")?.addEventListener("click", () => {
      handle.close({ instant: true });
      ctx.resetRead();
    });
    return true;
  }

  function wireAdjustTrigger(root: Element, getCtx: () => AdjustSheetContext | null): () => void {
    if (typeof CairnUiActions === "undefined") return () => {};
    return CairnUiActions.mount(root, "today-adjust", ({ delegate }) => {
      delegate("click", {
        "adjust-today": () => {
          const ctx = getCtx();
          if (ctx) openAdjustSheet(ctx);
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
    mountChangesLine,
    adjustSheetHtml,
    openAdjustSheet,
    wireAdjustTrigger,
    wireTodayAdjust,
  };

  Object.assign(globalThis, { CairnTodayMoveNotice: CAIRN_TODAY_MOVE_NOTICE });
  if (typeof window !== "undefined") {
    Object.assign(window, { CairnTodayMoveNotice: CAIRN_TODAY_MOVE_NOTICE });
  }
}
