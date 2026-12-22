// @ts-check
// What the session screen counts, moved the moment a set is logged or taken back (split
// out of today-session-set-actions.ts): the card's own sets, the top bar, the finish line.

type TodaySessionProgressApi = {
  bumpProgress(card: HTMLElement): void;
  refreshFinishStat(deps: ClientTodaySessionControllerDeps, options?: { repaint?: boolean }): boolean;
};
declare const CairnTodaySessionProgress: TodaySessionProgressApi;

(() => {
  // The top bar counts lifts with a set in, like the render that drew it; a set logged or
  // taken back moves it now, not at the next repaint.
  function syncHeaderCount(surface: Element | null | undefined): void {
    const count = surface?.querySelector(".sess-prog b");
    if (!surface || !count) return;
    const total = Number(count.parentElement?.textContent?.match(/(\d+)\s*$/)?.[1]) || 0;
    const begun = [...surface.querySelectorAll(".ex[data-card]")].filter((ex) => ex.querySelector("[data-logged] .chip")).length;
    const done = Math.min(begun, total);
    count.textContent = String(done);
    surface.querySelectorAll(".sess-dot").forEach((dot, index) => dot.classList.toggle("on", index < done));
  }

  function bumpProgress(card: HTMLElement): void {
    const prog = card.querySelector<HTMLElement>("[data-prog]");
    if (!prog) return;
    const done = card.querySelectorAll("[data-logged] .chip").length;
    const goal = Number((prog.textContent?.match(/\/\s*(\d+)/) || [])[1] || 0);
    prog.innerHTML = `${done}${goal ? ` / ${goal}` : ""} <span>set${done === 1 && !goal ? "" : "s"}</span>`;
    const complete = goal && done >= goal;
    prog.classList.toggle("done", !!complete);
    card.classList.toggle("ex-complete", !!complete);
    syncHeaderCount(card.closest?.(".sess-dest"));
    if (typeof CairnTodaySessionRepeat !== "undefined") {
      CairnTodaySessionRepeat.syncNextPreviews(card.closest?.(".plansurface") ?? card.parentElement);
    }
    if (typeof CairnTodaySessionFold !== "undefined") CairnTodaySessionFold.refresh(card);
  }

  // Returns true when the surface has no Finish block yet — the first set of a
  // session brings one into existence, which only a full render can do.
  // `repaint:false` asks the question WITHOUT triggering that render: the optimistic
  // log path must not rebuild the surface from server truth that doesn't know about
  // the set yet, so it defers the repaint until the write has landed.
  function refreshFinishStat(
    deps: ClientTodaySessionControllerDeps,
    options: { repaint?: boolean } = {},
  ): boolean {
    const chips = deps.root.querySelectorAll(".ex [data-logged] .chip");
    if (!chips.length) return false;
    const stat = deps.root.querySelector("[data-finishstat]");
    if (!stat) {
      if (options.repaint !== false) {
        deps.withViewTransition(() => Promise.resolve(deps.renderToday()).then(() => deps.viewEnter()));
      }
      return true;
    }
    let sets = 0;
    let tonnage = 0;
    chips.forEach((chip) => {
      sets++;
      const match = chip.textContent?.match(/(-?\d+(?:\.\d+)?)\s*×\s*(\d+)/);
      if (match) {
        const wt = Number(match[1]);
        const reps = Number(match[2]);
        if (wt > 0) tonnage += wt * reps;
      }
    });
    const isToday = deps.state.logDate === deps.localISO();
    const weightUnit = typeof CairnFmt !== "undefined" && typeof CairnFmt.units === "function" ? CairnFmt.units().weight : "lb";
    stat.textContent = `${sets} sets · ${Math.round(tonnage).toLocaleString()} ${weightUnit} ${isToday ? "logged today" : "on " + CairnFmt.date(deps.state.logDate)}`;
    return false;
  }

  Object.assign(globalThis, { CairnTodaySessionProgress: { bumpProgress, refreshFinishStat } });
})();
