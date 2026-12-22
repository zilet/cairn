// @ts-check
// Something they plan to do, opened: a ski week, a long ride. Horizon's band, a day's
// "Change this ›" and Today's line all open it through `data-planned-open="<id>"`
// (day-open-client.ts). It says what it does to the week in the server's own lines (a line it
// does not serve is not here), then the two answers that settle a maybe: "It's on", and "Not
// happening", one tap with an Undo in the toast. Neither needs a coach; changing its dates is
// a sentence in Ask, unsent. Nothing here decides anything about the week.
//
// LAZY ("calendar" bundle).
{
  type PlannedRead = import("../contracts/planned-activity.js").PlannedActivityRead;
  type PlannedResult = import("../contracts/planned-activity.js").PlannedActivityResult;

  const LINES: ReadonlyArray<readonly [keyof PlannedRead["effects"], string]> = [
    ["before", "Before"],
    ["during", "During"],
    ["after", "After"],
    ["if_not", "If not"],
  ];

  /** Still ahead or under way: there is something to answer. */
  function live(read: PlannedRead): boolean {
    return !read.planned.cancelled_on && read.planned.end_date >= localISO();
  }

  function sheetHtml(read: PlannedRead, coach: boolean): string {
    const lines = LINES.filter(([key]) => read.effects[key])
      .map(([key, word]) => `<div class="planned-line"><dt class="lbl">${word}</dt><dd>${escHtml(read.effects[key])}</dd></div>`)
      .join("");
    const words = String(read.planned.words || "").trim();
    const acts = live(read)
      ? `<div class="planned-acts">
          ${read.planned.firm ? "" : `<button type="button" class="btn btn-solid" data-planned-do="on">It's on</button>`}
          <button type="button" class="btn" data-planned-do="off">Not happening</button>
        </div>`
      : "";
    return `<div class="sug-sheet-head">
        <h2 class="sug-sheet-title" id="plannedTitle">${escHtml(read.title)}</h2>
        <button type="button" class="xbtn sug-sheet-x" data-ui-sheet-close aria-label="Close">✕</button>
      </div>
      <p class="sug-sheet-lead">${escHtml(read.when)}</p>
      ${words ? `<blockquote class="planned-words">${escHtml(words)}</blockquote>` : ""}
      ${lines ? `<dl class="planned-lines">${lines}</dl>` : ""}
      ${live(read) && coach ? `<button type="button" class="linkbtn linkbtn-plain planned-change" data-planned-do="change">Change the dates or the days ›</button>` : ""}
      ${acts}`;
  }

  /** The screen it was opened over, read again. */
  function repaint(): void {
    if (state.tab === "day") void renderDay();
    else activateTab(state.tab, { replace: true });
  }

  async function settle(read: PlannedRead, on: boolean): Promise<void> {
    const path = `/planned-activities/${read.planned.id}`;
    const result = (await api(on ? path : `${path}/cancel`, {
      method: on ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(on ? { maybe: false } : {}),
    })) as PlannedResult | null;
    if (!result?.ok) throw new Error(result?.error || "Could not change that just now.");
    CairnWriteInvalidation.invalidateWrite("planned_activity");
    CairnDecisionUndoController.offer(
      on ? "It's on." : "Called off.",
      result.decision_id,
      "Undo",
      { api, toast },
      {
        reason: "one-tap undo from the planned activity",
        success: "Put back as it was",
        stale: "This can no longer be undone.",
        failed: "Could not undo that",
        after: repaint,
      }
    );
    repaint();
  }

  async function openSheet(rawId: unknown): Promise<void> {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0 || document.querySelector("[data-planned-sheet]")) return;
    const [read, coach] = await Promise.all([
      api(`/planned-activities/${id}`)
        .then((value) => ((value as PlannedRead | null)?.ok ? (value as PlannedRead) : null))
        .catch(() => null),
      CairnPlanAhead.coachOn(),
    ]);
    if (document.querySelector("[data-planned-sheet]")) return;
    if (!read) {
      toast("That couldn't be opened just now.");
      return;
    }
    const handle = CairnUiSheet.open({ html: sheetHtml(read, coach), labelledBy: "plannedTitle", attrs: { "data-planned-sheet": "" } });
    let busy = false;
    handle.sheet.addEventListener("click", (event) => {
      const button = (event.target as Element | null)?.closest<HTMLButtonElement>("[data-planned-do]");
      const act = button?.getAttribute("data-planned-do");
      if (!button || !act || busy) return;
      if (act === "change") {
        handle.close({ instant: true });
        gotoChatWith(`About ${read.title.split(",")[0].toLowerCase()} (${read.when.split(".")[0]}): change it to …`, { gap: true });
        return;
      }
      busy = true;
      button.setAttribute("aria-busy", "true");
      settle(read, act === "on").then(
        () => handle.close({ instant: true }),
        (error) => {
          busy = false;
          button.removeAttribute("aria-busy");
          toast(error instanceof Error && error.message ? error.message : "Could not change that just now.");
        }
      );
    });
  }

  const CAIRN_PLANNED_SHEET = { open: openSheet, sheetHtml };

  Object.assign(globalThis, { CairnPlannedSheet: CAIRN_PLANNED_SHEET });
}
