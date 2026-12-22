// @ts-check
// Today's instant paint: what stands on screen while the real reads are still on the way.
//
//   - Inside one tab the last hydrated Today is kept in sessionStorage (today-debrief-client.ts).
//     It holds health reads, so it is not kept on disk — and a phone that closed the app has
//     lost it: Today then stood BLANK for a whole server round trip. So the Brief's frame is
//     kept too, in the SWR store: its kind, today's lift and the Start, and nothing else. A run
//     line can say what hurts and the week row holds the weight, so neither is kept, and the
//     frame holds no sentence of the read: `loadFrame` puts back the ones the Brief already
//     remembers on this device (today-brief-cache-client.ts), and with those gone there is no
//     frame. A read the athlete steered ("rough night") is never kept.
//   - A write to the day drops the frame (`swrInvalidate`, swr-cache.ts), so an app closed after
//     a set never reopens on a "Start" over a session with work in it. While the page lives, the
//     saved sets are laid onto the paint instead. Food logged in Intake shows the same way, from
//     the day read Intake already refreshed.
//   - A tap on Start before the screen is live is kept, and answered only once the SERVER has
//     said today is still that session: a live screen may itself be drawn from remembered reads.
//     If the day moved on, the new screen is all the athlete sees. A render that fails, or ten
//     seconds of silence, gives the tap back.
//
// The real render always follows and settles on the server's answer.
type TodayInstantSet = { id?: unknown; exercise?: unknown };
type TodayInstantPaint = {
  date: string;
  read: unknown;
  options: { showPlan?: unknown; showDone?: unknown; isToday?: unknown; nothingToStart?: unknown };
  /** The folded session facts as painted (state.briefSession), or null: the Brief had no start. */
  session: unknown;
  open: ({ label?: unknown; plan_day_id?: unknown; title?: unknown } & object) | null;
  name: string;
  items: Array<{ exercise?: unknown; sets?: unknown }>;
  logged: Record<string, TodayInstantSet[] | undefined>;
};
type TodayInstantState = { logDate: string; tab?: unknown; briefSession?: unknown; openSession?: unknown };
type TodayInstantPaintApi = {
  /** The real write that just landed: the Brief's frame goes to disk, its facts stay in memory. */
  painted(html: string, paint: TodayInstantPaint): void;
  /** What may stand in for `date`: this tab's own snapshot while it still holds, else the frame. */
  loadFrame(date: string, snapshot?: string | null): string | null;
  /** A remembered paint is on screen: hold a tap on Start, and show what was saved since. */
  raise(root: HTMLElement, state: TodayInstantState, briefHtml: (read: any, options: any) => string): void;
  /** The real render is wired: a held tap is answered once `checks` (its reads of the server) agree. */
  settle(root: ParentNode, state: TodayInstantState, checks: { reads: Array<Promise<unknown>>; read?: Promise<unknown> | null }): void;
  /** The render ended; one that never went live (it failed, or left Today) gives a held tap back. */
  drop(root: ParentNode): void;
};
declare const CairnTodayInstantPaint: TodayInstantPaintApi;

(() => {
  const FRAME_KEY = "today:frame";
  const START = '[data-redirect="start-session"], #sessLaunch';
  const TAP_MAX_MS = 10000;
  // The Brief's own children the disk may hold; its sentences are emptied first.
  const KEPT = ".brief-kicker, .brief-headline, .brief-why, .brief-now, .brief-strength, [data-brief-activities]";
  // The words in the "How it went" block about how the body felt: their lines keep their
  // height on disk, never their text.
  const FELT = ".tdone-feel .feedback-done, .tdone-watch-t";
  type Frame = { date: string; kind: string; offer: string; html: string };
  let last: TodayInstantPaint | null = null;
  let watching = false;
  let framed = false; // a remembered paint is on screen, not wired yet
  let offered = ""; // the session the remembered paint offers
  let tap: { offer: string; timer: ReturnType<typeof setTimeout> } | null = null;

  const briefWords = (date: string) =>
    (globalThis as { CairnTodayBriefCache?: Window["CairnTodayBriefCache"] }).CairnTodayBriefCache?.read(date) ?? null;

  /** Which session a paint's Start opens: the plan day and the name, whatever state it is in. */
  const sessionOf = (open: TodayInstantPaint["open"] | undefined): string =>
    JSON.stringify([open?.plan_day_id ?? null, String(open?.title ?? "")]);
  const offerOf = (paint: TodayInstantPaint): string => sessionOf(paint.open) + paint.name;
  const kindOf = (read: unknown): string => String((read as { kind?: unknown } | null)?.kind ?? "");
  /** The button's own words, less the verb a logged set changes. */
  const named = (button: Element): string => (button.textContent ?? "").trim().replace(/^(Start|Continue)\b\s*/, "");

  function painted(html: string, paint: TodayInstantPaint): void {
    last = paint;
    const frame = frameOf(html, paint);
    if (frame) swrSet(FRAME_KEY, frame);
    else swrInvalidate(FRAME_KEY);
  }

  function frameOf(html: string, paint: TodayInstantPaint): Frame | null {
    const box = document.createElement("div");
    box.innerHTML = html;
    const brief = box.querySelector(".brief");
    if (!brief || brief.querySelector(".brief-steer-lead")) return null;
    // A set still waiting to be sent is not in this paint.
    if (CairnSessionSetLedger.undeliveredSets(paint.date).length) return null;
    for (const part of [...brief.children]) if (!part.matches(KEPT)) part.remove();
    for (const words of brief.querySelectorAll(".brief-headline, .brief-why")) words.textContent = "";
    // Of the activities only the finished block stays, for its shape: nothing on it answers yet.
    const activities = brief.querySelector("[data-brief-activities]");
    const done = activities?.querySelector("[data-done-lift]")?.closest("#todayDebriefSlot") ?? null;
    if (activities) {
      for (const part of [...activities.children]) if (part !== done) part.remove();
      if (!done) activities.remove();
      for (const words of activities.querySelectorAll(FELT)) words.textContent = "\u00a0";
      done?.querySelector("[data-today-debrief]")?.setAttribute("inert", "");
    }
    return {
      date: paint.date,
      kind: kindOf(paint.read),
      offer: offerOf(paint),
      html: brief.outerHTML,
    };
  }

  function loadFrame(date: string, snapshot: string | null = null): string | null {
    // This page drew the snapshot, so it knows what was saved since (`showSavedSets`).
    if (snapshot && last?.date === date) {
      offered = offerOf(last);
      return snapshot;
    }
    const frame = peekCached<Frame>(FRAME_KEY)?.data;
    const read = briefWords(date);
    // No frame: nothing was painted for this date, or the day was written to since.
    if (frame?.date !== date || !read || read.kind !== frame.kind) return null;
    offered = frame.offer;
    if (snapshot) return snapshot;
    const box = document.createElement("div");
    box.innerHTML = frame.html;
    const put = (selector: string, html: string): void => {
      const slot = box.querySelector(selector);
      if (slot) slot.innerHTML = html;
    };
    const why = escHtml(read.why);
    const voice = (globalThis as unknown as { CairnTodayBriefVoice?: TodayBriefVoiceApi }).CairnTodayBriefVoice;
    put(".brief-headline", escHtml(read.headline));
    put(".brief-why", voice ? voice.whyHtml(why) : why);
    return `<div class="today-wrap" data-date="${escAttr(date)}"><div class="today-main">${box.innerHTML}</div></div>`;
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
    framed = true;
    if (watching) return;
    watching = true;
    root.addEventListener("click", (event) => {
      const button = framed ? (event.target as Element | null)?.closest?.(START) : null;
      if (!button) return;
      release(root);
      tap = { offer: offered + named(button), timer: setTimeout(() => release(root), TAP_MAX_MS) };
      button.setAttribute("aria-busy", "true");
    });
  }

  /** Forget the held tap and give its button back. */
  function release(root: ParentNode): void {
    if (!tap) return;
    clearTimeout(tap.timer);
    tap = null;
    root.querySelector(START)?.removeAttribute("aria-busy");
  }

  function raise(root: HTMLElement, state: TodayInstantState, briefHtml: (read: any, options: any) => string): void {
    arm(root);
    showSavedSets(root, state, briefHtml);
    showSavedFood(root, state.logDate);
  }

  const settle: TodayInstantPaintApi["settle"] = (root, state, checks) => {
    framed = false;
    const held = tap;
    if (!held) return;
    const date = state.logDate;
    void Promise.allSettled([checks.read, ...checks.reads]).then(([answer]) => {
      if (tap !== held) return; // answered, given back, or tapped again since
      release(root);
      if (!last || last.date !== date || state.logDate !== date || state.tab !== "today") return;
      const read = answer.status === "fulfilled" ? (answer.value as { kind?: unknown; _provisional?: unknown } | null) : null;
      const open = peekCached<TodayInstantPaint["open"]>(`today:open:${date}`)?.data ?? null;
      const moved = (!!read && !read._provisional && kindOf(read) !== kindOf(last.read)) || sessionOf(open) !== sessionOf(last.open);
      const button = root.querySelector<HTMLElement>(START);
      if (!moved && button && offerOf(last) + named(button) === held.offer) button.click();
    });
  };

  function drop(root: ParentNode): void {
    if (framed) release(root);
  }

  const CAIRN_TODAY_INSTANT_PAINT: TodayInstantPaintApi = { painted, loadFrame, raise, settle, drop };
  Object.assign(globalThis, { CairnTodayInstantPaint: CAIRN_TODAY_INSTANT_PAINT });
})();
