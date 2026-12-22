// @ts-check
// Today's instant paint: what stands on screen while the real reads are still on the way.
//
//   - Inside one tab the last hydrated Today is kept in sessionStorage (today-debrief-client.ts).
//     It holds health reads, so it never reaches the disk — and a phone that closed the app has
//     lost it: Today then stood BLANK for a whole server round trip. So the bare frame of the
//     last real write (the Brief, the start, the week row; every async slot still empty) is kept
//     too, in the SWR store beside the reads it was drawn from: dated, swept after a day,
//     dropped with everything else when the sign-in changes. Never a health card.
//   - Sets logged since that paint are laid onto it, so coming back from the Session never shows
//     a moment ago's "Start" over a session with work in it.
//     Food logged in Intake shows the same way, from the day read Intake already refreshed.
//   - A tap on Start before the screen is live is kept and answered once it is.
//
// The real render always follows and settles on the server's answer.
type TodayInstantSet = { id?: unknown; exercise?: unknown };
type TodayInstantPaint = {
  date: string;
  read: unknown;
  options: { showPlan?: unknown; showDone?: unknown; isToday?: unknown; nothingToStart?: unknown };
  /** The folded session facts as painted (state.briefSession), or null: the Brief had no start. */
  session: unknown;
  open: ({ label?: unknown } & object) | null;
  name: string;
  items: Array<{ exercise?: unknown; sets?: unknown }>;
  logged: Record<string, TodayInstantSet[] | undefined>;
};
type TodayInstantState = { logDate: string; briefSession?: unknown; openSession?: unknown };
type TodayInstantPaintApi = {
  /** The real write that just landed: its bare frame goes to disk, its facts stay in memory. */
  painted(html: string, paint: TodayInstantPaint): void;
  loadFrame(date: string): string | null;
  /** A remembered paint is on screen: hold a tap on Start, and show what was saved since. */
  raise(root: HTMLElement, state: TodayInstantState, briefHtml: (read: any, options: any) => string): void;
  settle(root: ParentNode): void;
};
declare const CairnTodayInstantPaint: TodayInstantPaintApi;

(() => {
  const FRAME_KEY = "today:frame";
  const START = '[data-redirect="start-session"], #sessLaunch';
  const TAP_MAX_MS = 10000;
  let last: TodayInstantPaint | null = null;
  let watching = false;
  let tappedAt: number | null = null; // null: the live screen; 0: a remembered paint, no tap yet

  function painted(html: string, paint: TodayInstantPaint): void {
    last = paint;
    swrSet(FRAME_KEY, { date: paint.date, html });
  }

  function loadFrame(date: string): string | null {
    const frame = peekCached<{ date: string; html: string }>(FRAME_KEY)?.data;
    return frame?.date === date ? frame.html : null;
  }

  /** Redraw the painted Brief with every set saved since it was drawn. */
  function showSavedSets(
    root: ParentNode,
    state: TodayInstantState,
    briefHtml: (read: any, options: any) => string
  ): void {
    const brief = root.querySelector(".brief");
    if (!brief || !last?.session || last.date !== state.logDate) return;
    const known = new Set(Object.values(last.logged).flatMap((sets) => (sets || []).map((set) => String(set.id))));
    const fresh = CairnSessionSetLedger.recent(last.date).filter((entry) => !known.has(entry.id));
    if (!fresh.length) return;
    const logged: Record<string, TodayInstantSet[]> = {};
    for (const [name, sets] of Object.entries(last.logged)) logged[name] = [...(sets || [])];
    for (const entry of fresh) (logged[entry.exercise] ??= []).push(entry);
    const done = last.items.filter((item) => logged[String(item.exercise)]?.length).length;
    const total = last.items.length;
    const voice = (globalThis as unknown as { CairnTodayBriefVoice: TodayBriefVoiceApi }).CairnTodayBriefVoice;
    const live = voice.liveFacts({ name: last.name, done, total, items: last.items, logged: logged as any });
    state.briefSession = { ...(last.session as object), started: true, progress: total ? `${done} of ${total} logged` : "", live };
    state.openSession = last.open
      ? {
          date: last.date,
          read: { ...last.open, action: "continue", label: String(last.open.label ?? "").replace(/^Start\b/, "Continue") },
        }
      : null;
    const box = document.createElement("div");
    box.innerHTML = briefHtml(last.read, last.options);
    const next = box.querySelector(".brief");
    if (!next) return;
    next.classList.remove("reveal");
    const carry = (globalThis as { CairnTodayMainShell?: Window["CairnTodayMainShell"] }).CairnTodayMainShell?.carryBriefSlots?.(brief);
    brief.replaceWith(next);
    carry?.(next);
  }

  /** Food saved on another screen: its day read is already warm, so the glance says it now. */
  function showSavedFood(root: ParentNode, date: string): void {
    const slot = root.querySelector("#todayFuelSlot");
    const glance = (globalThis as unknown as { CairnTodayFuelGlance: { model(day: any, ideas: any): any; html(model: any): string } })
      .CairnTodayFuelGlance;
    const day = peekCached(`food:day:${date}`)?.data;
    if (slot && day) slot.innerHTML = glance.html(glance.model(day, peekCached(`fuel:ideas:${date}`)?.data ?? null));
  }

  /** The paint on screen is a remembered one: hold a tap on Start until `settle`. */
  function arm(root: HTMLElement): void {
    tappedAt = 0;
    if (watching) return;
    watching = true;
    root.addEventListener("click", (event) => {
      const button = tappedAt != null ? (event.target as Element | null)?.closest?.(START) : null;
      if (!button) return;
      tappedAt = Date.now();
      button.setAttribute("aria-busy", "true");
    });
  }

  function raise(root: HTMLElement, state: TodayInstantState, briefHtml: (read: any, options: any) => string): void {
    arm(root);
    showSavedSets(root, state, briefHtml);
    showSavedFood(root, state.logDate);
  }

  /** The real render is live and wired: answer a Start tapped just before it. */
  function settle(root: ParentNode): void {
    const waiting = tappedAt && Date.now() - tappedAt < TAP_MAX_MS;
    tappedAt = null;
    if (waiting) root.querySelector<HTMLElement>(START)?.click();
  }

  const CAIRN_TODAY_INSTANT_PAINT: TodayInstantPaintApi = { painted, loadFrame, raise, settle };
  Object.assign(globalThis, { CairnTodayInstantPaint: CAIRN_TODAY_INSTANT_PAINT });
})();
