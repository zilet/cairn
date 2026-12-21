// @ts-check
// The Adjust Today bottom sheet. LAZY (the session-ideate bundle): only a tap on the
// Brief's "Adjust today" opens it (today-move-notice-client.ts wireAdjustTrigger).
{
  type AskContextPayload = {
    kind: "today" | "session" | "intake" | "horizon" | "you";
    label: string;
    promptContext?: string;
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

  const CAIRN_TODAY_ADJUST_SHEET = { adjustSheetHtml, openAdjustSheet };

  Object.assign(globalThis, { CairnTodayAdjustSheet: CAIRN_TODAY_ADJUST_SHEET });
}
