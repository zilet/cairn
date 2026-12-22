// @ts-check
// "Plan something ›": the one door to the future. Horizon's two weeks open it as a sheet of
// four things a person puts on a calendar (a trip, a ride or ski day, a moved session, a
// race); a day ahead opens straight onto its own date ("On Saturday, Jan 16, …"). Every
// path ends in Ask with a sentence started and the gap selected: the athlete finishes and
// sends it, never this. Chat stays the one place that changes a week.
//
// With no coach connected chat cannot take the sentence, so a trip goes to the timeline's
// own form (You › Life, open on a trip) and the rows that need the coach are left out.
//
// LAZY ("calendar" bundle): Horizon reaches it through withBundle("calendar").
{
  type PlanRow = { key: string; label: string; hint: string; prompt: string };

  /** "…" marks each gap; the first is selected when chat opens, so typing fills it. */
  const ROWS: readonly PlanRow[] = [
    { key: "trip", label: "A trip", hint: "The days you're away", prompt: "I'm away from … to …" },
    {
      key: "session",
      label: "A ride, ski day or other session",
      hint: "A day or a stretch, certain or not. The lifts make room for it.",
      prompt: "On … I'm planning a …",
    },
    { key: "move", label: "Move a session", hint: "A lift or a run to another day", prompt: "Move … to …" },
    { key: "race", label: "A race", hint: "The event and its date", prompt: "I've entered a race: … on …" },
  ];

  /** Long enough to hear from a cached or local server, short enough not to feel like waiting. */
  const COACH_WAIT_MS = 400;
  const FORM_WAIT_MS = 6000;

  /** False only on a positive "no coach connected"; unknown (offline, slow) counts as connected. */
  async function coachOn(): Promise<boolean> {
    if (typeof CairnCoachLink === "undefined") return true;
    const known =
      CairnCoachLink.peek() ||
      (await Promise.race([
        CairnCoachLink.read(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), COACH_WAIT_MS)),
      ]));
    return !(known && known.providers.length > 0 && known.usable.length === 0);
  }

  function sheetHtml(coach: boolean): string {
    const rows = ROWS.filter((r) => coach || r.key === "trip")
      .map(
        (r) => `<li><button type="button" class="plansheet-row" data-plan-row="${escAttr(r.key)}">
          <span class="plansheet-main"><span class="plansheet-t">${escHtml(r.label)}</span><span class="plansheet-d">${escHtml(r.hint)}</span></span>
          <span class="plansheet-go" aria-hidden="true">›</span>
        </button></li>`
      )
      .join("");
    return `<div class="sug-sheet-head">
        <h2 class="sug-sheet-title" id="planSheetTitle">Plan something</h2>
        <button type="button" class="xbtn sug-sheet-x" data-ui-sheet-close aria-label="Close">✕</button>
      </div>
      <p class="sug-sheet-lead">${coach ? "Pick one and finish the sentence in Ask. Nothing is sent for you." : "This goes on your timeline, and the days show it here."}</p>
      <ul class="plansheet">${rows}</ul>`;
  }

  /** You › Life with its Add form open on a trip; `start` fills the first day when it is known. */
  function openTripForm(start = ""): void {
    state.meSeg = "life";
    activateTab("me");
    const until = Date.now() + FORM_WAIT_MS;
    const tick = (): void => {
      if (state.tab !== "me" || state.meSeg !== "life") return;
      const form = view.querySelector<HTMLDetailsElement>("details.you-add");
      const kind = form?.querySelector<HTMLSelectElement>("#lKind");
      if (!form || !kind) {
        if (Date.now() < until) setTimeout(tick, 50);
        return;
      }
      form.open = true;
      kind.value = "trip";
      kind.dispatchEvent(new Event("change", { bubbles: true }));
      const first = form.querySelector<HTMLInputElement>("#lStart");
      if (first && start) first.value = start;
      form.querySelector<HTMLInputElement>("#lTitle")?.focus();
    };
    tick();
  }

  /** The sheet of four; closing it returns focus to the control that opened it. */
  async function openSheet(): Promise<void> {
    const coach = await coachOn();
    if (document.querySelector("[data-plan-row]")) return;
    const handle = CairnUiSheet.open({
      html: sheetHtml(coach),
      labelledBy: "planSheetTitle",
      initialFocus: "[data-plan-row]",
    });
    handle.sheet.addEventListener("click", (event) => {
      const key = (event.target as Element | null)?.closest("[data-plan-row]")?.getAttribute("data-plan-row");
      const row = ROWS.find((r) => r.key === key);
      if (!row) return;
      handle.close({ instant: true });
      if (coach) gotoChatWith(row.prompt, { gap: true });
      else openTripForm();
    });
  }

  /** "On Saturday, Jan 16, …": a day ahead as the sentence chat opens with. */
  function dayPrompt(date: string): string {
    return `On ${CairnFmt.date(date, { fmt: { weekday: "long", month: "short", day: "numeric" } })}, …`;
  }

  /** "Plan this day ›" on a day ahead: no list, the date is already chosen. */
  async function planDay(date: string): Promise<void> {
    if (await coachOn()) gotoChatWith(dayPrompt(date), { gap: true });
    else openTripForm(date);
  }

  const CAIRN_PLAN_AHEAD = { openSheet, planDay, sheetHtml, dayPrompt, coachOn, ROWS };

  Object.assign(globalThis, { CairnPlanAhead: CAIRN_PLAN_AHEAD });
}
