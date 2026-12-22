// @ts-check
// Session: a finished lift folds to one line, and the page opens at the lift in progress.
//
// A fold is only a VIEW: the card, its logged chips and its log row stay in the DOM (and in
// every count that reads them), so a folded lift takes a set, a removal or a late answer from
// the server exactly like an open one. When it folds is the point:
//   - on opening the Session, every finished lift is folded;
//   - live, the lift just finished stays open (its Undo, one more set, the coach's line) until
//     a set is logged on ANOTHER lift. A pair folds together, once both are done;
//   - a card the athlete unfolded stays open until a different lift is finished.
// Nothing on screen moves for it: a fold that cannot be made up for in scroll waits for the
// next set. The same holds for the header, which drops to the title and the count once a set is in.

type SessionFoldHold = { y: number; key: string; top: number };
type SessionFoldApi = {
  begin(): void;
  refresh(card: Element | null | undefined): void;
  movedOn(card: HTMLElement | null | undefined): void;
  unfold(card: Element | null | undefined): void;
  settle(root: ParentNode, opts: { fresh: boolean }): void;
  hold(root: ParentNode): SessionFoldHold | null;
  keep(root: ParentNode, held: SessionFoldHold | null): void;
  openAtWork(root: ParentNode, bookmark?: HTMLElement | null): boolean;
};
declare const CairnTodaySessionFold: SessionFoldApi;

(() => {
  const folded = new Set<string>();
  const opened = new Set<string>(); // unfolded by the athlete's own tap
  let begun = false; // the header is down to the title and the count
  let landed = false; // this open has already been taken to the work (the instant paint did it)
  let listed = false; // the last paint had a list of lifts (the finished card has none)
  let surface: Element | null = null; // the painted, wired surface; a half-built one is left alone

  const cardsOf = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>(".ex[data-card]")];
  const keyOf = (card: HTMLElement) => (card.dataset.exkey || card.dataset.card || "").toLowerCase();
  const isDone = (card: Element) => card.classList.contains("ex-complete");
  const hasSets = (root: ParentNode) => !!root.querySelector(".ex [data-logged] .chip");

  /** The cards that fold together: a pair still on screen as a pair, else the card alone. */
  function unitOf(card: HTMLElement, cards: HTMLElement[]): HTMLElement[] {
    const group = card.classList.contains("ex-in-group") ? card.dataset.group : "";
    if (!group) return [card];
    return cards.filter((el) => el.dataset.group === group && el.classList.contains("ex-in-group"));
  }

  /** A set of this lift the server refused waits in the review sheet: its card stays open. */
  function refusedSet(card: HTMLElement): boolean {
    const box = (globalThis as { CairnOutbox?: { list?(): OutboxItem[] } }).CairnOutbox;
    const name = (card.dataset.card || "").toLowerCase();
    const date = typeof state !== "undefined" ? state.logDate : "";
    return (box?.list?.() || []).some((item) => {
      const body = (item.body || {}) as { exercise?: unknown; date?: unknown };
      return (
        item.kind === "set" &&
        item.state === "needs_attention" &&
        String(body.exercise || "").toLowerCase() === name &&
        String(item.session_date || body.date || "") === date
      );
    });
  }

  /** Finished, with nothing on it that still asks for something. */
  function canFold(card: HTMLElement): boolean {
    if (!isDone(card) || refusedSet(card)) return false;
    if (card.querySelector('[data-repeat-line], [data-weight-check], [data-stopwatch-state="running"]')) return false;
    const active = document.activeElement;
    return !(active?.matches?.("input, textarea") && card.contains(active));
  }

  /** "45 × 10, 45 × 10": the card's own chips, without their number, effort and remove. */
  function setsInWords(card: HTMLElement): string[] {
    return [...card.querySelectorAll("[data-logged] .chip")].map((chip) =>
      [...chip.childNodes]
        .filter((node) => !(node instanceof HTMLElement && node.matches(".chip-n, button")))
        .map((node) => node.textContent || "")
        .join("")
        .replace(/@.*$/, "")
        .replace(/\s+/g, " ")
        .trim()
    );
  }

  /** The one button a finished card carries: the whole line when folded, a chevron when open. */
  function drawRow(card: HTMLElement): void {
    const meta = card.querySelector<HTMLElement>(".ex-meta");
    let row = card.querySelector<HTMLButtonElement>(".ex-fold");
    if (!isDone(card) || !meta) return void row?.remove();
    if (!row) {
      row = document.createElement("button");
      row.type = "button";
      row.className = "ex-fold";
      row.innerHTML =
        '<span class="ex-fold-tick" aria-hidden="true">✓</span><span class="ex-fold-main"><span class="ex-fold-name"></span><span class="ex-fold-sets"></span></span><span class="ex-fold-chev" aria-hidden="true">▾</span>';
      meta.appendChild(row);
    }
    const name = card.dataset.card || "";
    const sets = setsInWords(card);
    const words = sets.join(", ");
    (row.querySelector(".ex-fold-name") as HTMLElement).textContent = name;
    (row.querySelector(".ex-fold-sets") as HTMLElement).textContent = words;
    row.setAttribute("aria-label", `${name}, done, ${sets.length} set${sets.length === 1 ? "" : "s"}: ${words}`);
    row.setAttribute("aria-expanded", card.classList.contains("ex-folded") ? "false" : "true");
  }

  function setFolded(card: HTMLElement, on: boolean): void {
    card.classList.toggle("ex-folded", on);
    if (on) folded.add(keyOf(card));
    else folded.delete(keyOf(card));
    card.querySelector(".ex-fold")?.setAttribute("aria-expanded", on ? "false" : "true");
    // A pair with a folded half reads as two plain lifts until both are open again.
    const root = card.closest(".plansurface") ?? card.parentElement;
    const unit = root ? unitOf(card, cardsOf(root)) : [card];
    const apart = unit.length > 1 && unit.some((el) => el.classList.contains("ex-folded"));
    for (const el of unit) el.classList.toggle("ex-apart", apart && !el.classList.contains("ex-folded"));
    const group = CSS.escape(card.dataset.group ?? "");
    const cap = unit.length > 1 ? root?.querySelector(`.ex-group-cap[data-group="${group}"]`) : null;
    cap?.classList.toggle("is-folded", apart);
  }

  // ---------- nothing moves ----------

  const topOf = (el: Element) => el.getBoundingClientRect().top;
  const barBottom = () => {
    const bar = document.querySelector(".sess-topbar");
    return bar ? Math.max(0, bar.getBoundingClientRect().bottom) : 0;
  };
  const scrollToY = (top: number) => window.scrollTo({ top, behavior: "instant" as ScrollBehavior });

  /**
   * Change the page with `anchor` held where it is, by scroll. When the page cannot scroll that
   * far the change is taken back (false), unless it `must` happen.
   */
  function still(anchor: Element | null, change: (on: boolean) => void, must = false): boolean {
    if (!anchor) {
      change(true);
      return true;
    }
    const page = document.documentElement;
    page.style.overflowAnchor = "none"; // the browser's own anchoring must not correct it twice
    requestAnimationFrame(() => requestAnimationFrame(() => page.style.removeProperty("overflow-anchor")));
    const y = window.scrollY;
    const top = topOf(anchor);
    change(true);
    const drift = topOf(anchor) - top;
    if (Math.abs(drift) >= 1) scrollToY(window.scrollY + drift);
    if (must || Math.abs(topOf(anchor) - top) < 1.5) return true;
    change(false);
    scrollToY(y);
    return false;
  }

  /** What the athlete is looking at: the card being used, else the lift in progress, else the first in view. */
  function inView(root: ParentNode): HTMLElement | null {
    const top = barBottom();
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.bottom > top && r.top < window.innerHeight;
    };
    const active = document.activeElement?.closest<HTMLElement>(".ex[data-card]");
    const all = [...root.querySelectorAll<HTMLElement>(".ex[data-card], .addex, .finish")];
    const picks = [active, root.querySelector<HTMLElement>(".ex-now")];
    return picks.find((el) => el && all.includes(el) && visible(el)) ?? all.find(visible) ?? null;
  }

  function showBegun(root: Element, on: boolean): void {
    begun = on;
    root.classList.toggle("sess-begun", on);
  }

  /** With a set in, the primer, the day chips and the header's prose have done their job. */
  function syncBegun(root: Element, anchor: Element | null): void {
    const want = hasSets(root) && !root.querySelector(".session-pick");
    if (want !== begun) still(anchor, (on) => showBegun(root, on ? want : !want));
  }

  // ---------- the surface's own moments ----------

  /** A fresh open: nothing carried over from the last one. */
  function begin(): void {
    folded.clear();
    opened.clear();
    begun = landed = listed = false;
    surface = null;
  }

  /** The card's count moved (a set in, a set out, a queued one drawn). */
  function refresh(el: Element | null | undefined): void {
    const card = el as HTMLElement | null | undefined;
    const root = card?.closest?.(".sess-dest");
    if (!card || !root) return;
    drawRow(card);
    if (root !== surface) return;
    if (card.classList.contains("ex-folded") && !isDone(card)) unfold(card);
    if (!hasSets(root)) syncBegun(root, inView(root));
  }

  /** A set was logged on `card`: the finished lifts elsewhere fold, under a still page. */
  function movedOn(card: HTMLElement | null | undefined): void {
    const root = card?.closest?.(".sess-dest");
    if (!card || !root || root !== surface) return;
    const cards = cardsOf(root);
    const here = unitOf(card, cards);
    if (isDone(card)) {
      const mine = new Set(here.map(keyOf));
      for (const key of [...opened]) if (!mine.has(key)) opened.delete(key);
    }
    const anchor = card.querySelector(".logbtn") ?? card; // what the finger is on
    syncBegun(root, anchor);
    for (const other of cards) {
      const unit = unitOf(other, cards);
      if (here.includes(other) || other !== unit[0] || !unit.every(isDone)) continue;
      const ready = unit.filter((el) => !el.classList.contains("ex-folded") && !opened.has(keyOf(el)) && canFold(el));
      if (ready.length) still(anchor, (on) => ready.forEach((el) => setFolded(el, on)));
    }
  }

  /** Open a card whatever the reason (a set came off it, or never landed). */
  function unfold(el: Element | null | undefined): void {
    const card = el as HTMLElement | null | undefined;
    if (!card?.classList?.contains("ex-folded")) return;
    const root = card.closest(".sess-dest");
    const anchor = root ? inView(root) : null;
    still(anchor === card ? null : anchor, () => setFolded(card, false), true);
  }

  /** After a paint, once every set (saved or queued) is on its card. */
  function settle(host: ParentNode, opts: { fresh: boolean }): void {
    const root = host.querySelector(".sess-dest");
    if (!root) return;
    surface = root;
    const cards = cardsOf(root);
    cards.forEach(drawRow);
    const first = opts.fresh || !listed; // "Log more" on the finished card draws the list anew
    listed = cards.length > 0;
    const keep = new Set(folded);
    folded.clear();
    for (const card of cards) {
      const key = keyOf(card);
      const wanted = first ? !opened.has(key) && unitOf(card, cards).every(isDone) : keep.has(key);
      if (wanted && canFold(card)) setFolded(card, true);
    }
    const finished = !!root.querySelector(".sessiondone");
    if (opts.fresh) begun = hasSets(root) && !root.querySelector(".session-pick");
    showBegun(root, begun || finished);
  }

  // ---------- where the page is ----------

  const placeKey = (el: HTMLElement) => (el.dataset.card ? keyOf(el) : el.className);
  function hold(host: ParentNode): SessionFoldHold | null {
    const root = host.querySelector(".sess-dest");
    const el = root && inView(root);
    return el ? { y: window.scrollY, key: placeKey(el), top: topOf(el) } : null;
  }

  /** After a repaint: what was in view is where it was, even when the list above it changed. */
  function keep(host: ParentNode, held: SessionFoldHold | null): void {
    if (!held || held.y <= 0) return;
    const again = [...host.querySelectorAll<HTMLElement>(".ex[data-card], .addex, .finish")].find(
      (el) => placeKey(el) === held.key
    );
    const drift = again ? topOf(again) - held.top : 0;
    if (Math.abs(drift) >= 1) scrollToY(window.scrollY + drift);
  }

  /**
   * Once per open: the lift in progress under the header, unless it is already near the top.
   * A lift the athlete had moved to without logging on it yet wins. No sets: the top.
   * False when this open has been there already (the instant paint did it): leave the page be.
   */
  function openAtWork(host: ParentNode, bookmark: HTMLElement | null = null): boolean {
    if (landed) return false;
    const root = host.querySelector(".sess-dest");
    if (!root || !hasSets(root)) {
      scrollToY(0);
      return true;
    }
    landed = true;
    const moved = bookmark && !isDone(bookmark) && !bookmark.querySelector("[data-logged] .chip") ? bookmark : null;
    const work = moved ?? root.querySelector(".ex-now");
    const y = work ? topOf(work) + window.scrollY : 0;
    const bar = root.querySelector<HTMLElement>(".sess-topbar")?.offsetHeight || 0;
    scrollToY(y > window.innerHeight / 3 ? y - bar - 12 : 0);
    return true;
  }

  // ---------- the tap ----------

  function toggle(card: HTMLElement): void {
    const on = !card.classList.contains("ex-folded");
    const from = card.offsetHeight;
    setFolded(card, on);
    if (on) opened.delete(keyOf(card));
    else opened.add(keyOf(card));
    if (on && topOf(card) < barBottom()) scrollToY(window.scrollY + topOf(card) - barBottom() - 12);
    if (reducedMotion() || typeof card.animate !== "function") return;
    const css = getComputedStyle(card);
    const ms = Number.parseFloat(css.getPropertyValue("--dur-in")) || 0;
    const easing = css.getPropertyValue("--ease").trim() || "ease";
    card.animate(
      [
        { height: `${from}px`, overflow: "hidden" },
        { height: `${card.offsetHeight}px`, overflow: "hidden" },
      ],
      { duration: ms, easing }
    );
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("click", (event) => {
      const row = event.target instanceof Element ? event.target.closest(".sess-dest .ex-fold") : null;
      const card = row?.closest<HTMLElement>(".ex[data-card]");
      if (card) toggle(card);
    });
  }

  Object.assign(globalThis, {
    CairnTodaySessionFold: { begin, refresh, movedOn, unfold, settle, hold, keep, openAtWork },
  });
})();
