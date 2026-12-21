// @ts-check
// ---------- Train with nothing to show ----------
// The Train overview before anything is logged, and the one quiet way back into lifting
// for someone who does not lift (`no_lifting`): what they do, what is or isn't there,
// and a door into Ask with their own sentence. Shared by the week ahead, This week and
// the overview. LAZY ("train" bundle). Every caller string goes through escHtml.
{
  function linkHtml(): string {
    return `<button class="linkbtn linkbtn-plain" type="button" data-pahead-ask="I'd like to start lifting. Where should I begin?">Want to start lifting? Tell the coach</button>`;
  }

  /** `lead` is the server's words about them; `rest` is this surface's own sentence. */
  function lineHtml(cls: string, lead: string, rest: string): string {
    return `<p class="${cls}">${escHtml(lead)} ${rest} ${linkHtml()}</p>`;
  }

  /** The door's tap, for a view with no delegated `data-pahead-ask` handler of its own. */
  function wire(root: ParentNode): void {
    root.querySelector<HTMLElement>("[data-pahead-ask]")?.addEventListener("click", (event) => {
      gotoChatWith((event.currentTarget as HTMLElement).dataset.paheadAsk || "");
    });
  }

  /** The overview with nothing logged: the first-run start, or (`lead`) the way back. */
  function overviewHtml(pointerHtml: string, lead?: string): string {
    if (lead != null) {
      return `<div class="tov-empty">${pointerHtml}${lineHtml("pahead-empty", lead, "Nothing here is waiting on you.")}</div>`;
    }
    // Nothing trained yet: lead with the journey line so a fresh install still opens to
    // something. The welcome's first week, while it comes together (first-week-client.ts,
    // eager). The start button is wired by the overview (wireTovStart).
    const firstWeek = (globalThis as { CairnFirstWeek?: FirstWeekApi }).CairnFirstWeek;
    return (
      `<div class="tov-empty">` +
      (firstWeek?.slotHtml() ?? "") +
      `<button class="draftbtn tov-start reveal" style="${stagger(1)}" type="button" id="tovStart">Start today's training →</button>` +
      pointerHtml +
      emptyStateHtml(art("exercise", "barbell row"), "Log a session and this becomes your training map — what's trained, what's due, and where to push next.") +
      `</div>`
    );
  }

  Object.assign(globalThis, { CairnTrainEmpty: { linkHtml, lineHtml, wire, overviewHtml } });
}
