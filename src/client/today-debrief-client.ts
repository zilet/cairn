// @ts-check
// Today activity debrief card ("How was my run / session?") + session place-restore.
//
// Renders inside `[data-brief-activities]` whenever a run or finished strength
// session is logged on the date, while keeping any remaining planned activity
// prominent (a completed lift never implies the day is complete).
{
  type Debrief = import("../contracts/client-api.js").ClientActivityDebrief;
  type AskContextPayload = {
    kind: "today" | "session" | "intake" | "horizon" | "you";
    label: string;
    promptContext?: string;
  };
  type DebriefMountDeps = {
    date: string;
    peek<T>(key: string): { data: T; fresh: boolean } | null;
    load<T>(path: string, options: { key: string }): Promise<T>;
  };

  const debriefKey = (date: string): string => `debrief:${date}`;
  const debriefPath = (date: string): string => `/sessions/debrief?date=${encodeURIComponent(date)}`;

  function isDebrief(value: unknown): value is Debrief {
    if (!value || typeof value !== "object") return false;
    const row = value as Partial<Debrief>;
    return typeof row.headline === "string" && Array.isArray(row.lines) && (!!row.run || !!row.strength);
  }

  function debriefHtml(debrief: Debrief | null | undefined): string {
    if (!isDebrief(debrief)) return "";
    const lines = debrief.lines
      .filter((line) => typeof line === "string" && line.trim())
      .slice(0, 3)
      .map((line) => `<li>${escHtml(line.trim())}</li>`)
      .join("");
    if (!lines) return "";
    const remaining = debrief.remaining_planned
      ? `<p class="tdebrief-rem">${escHtml(debrief.remaining_planned)}</p>`
      : "";
    return `<section class="tdebrief" data-today-debrief aria-label="Activity debrief">
      <div class="tdebrief-k lbl">How it went</div>
      <h3 class="tdebrief-h">${escHtml(debrief.headline)}</h3>
      <ul class="tdebrief-lines">${lines}</ul>
      ${remaining}
      <button type="button" class="linkbtn linkbtn-plain tdebrief-ask" data-debrief-ask>Ask about this</button>
    </section>`;
  }

  function openDebriefInAsk(debrief: Debrief): void {
    const prompt = debrief.ask_prompt || "How was today's training?";
    const context: AskContextPayload = debrief.ask_context || {
      kind: "today",
      label: debrief.headline,
      promptContext: debrief.lines.slice(0, 3).join(" "),
    };
    if (typeof gotoChatWith === "function") {
      (gotoChatWith as (t: string, o?: MealChatOptions & { context?: AskContextPayload }) => void)(prompt, { context });
    }
  }

  function mountTodayDebrief(root: ParentNode, deps: DebriefMountDeps): () => void {
    const group = root.querySelector("[data-brief-activities]");
    if (!group || !deps.date) return () => {};
    let slot = group.querySelector("#todayDebriefSlot");
    if (!slot) {
      slot = group.ownerDocument.createElement("div");
      slot.id = "todayDebriefSlot";
      slot.className = "tdebrief-slot";
      slot.setAttribute("aria-live", "off");
      const runSlot = group.querySelector("#todayRunSlot");
      if (runSlot) runSlot.before(slot);
      else group.append(slot);
    }

    let live = true;
    let painted = "";
    let current: Debrief | null = null;

    function paint(value: unknown): void {
      if (!live || !slot || !slot.isConnected) return;
      current = isDebrief(value) ? value : null;
      const html = debriefHtml(current);
      if (html === painted) return;
      painted = html;
      slot.innerHTML = html;
    }

    const warm = deps.peek<unknown>(debriefKey(deps.date));
    if (warm) paint(warm.data);

    deps
      .load<unknown>(debriefPath(deps.date), { key: debriefKey(deps.date) })
      .then((data) => paint(data))
      .catch(() => {});

    if (typeof CairnUiActions === "undefined") {
      return () => {
        live = false;
      };
    }
    return CairnUiActions.mount(slot, "today-debrief", ({ delegate }) => {
      delegate("click", {
        "debrief-ask": () => {
          if (current) openDebriefInAsk(current);
        },
      });
      return () => {
        live = false;
      };
    });
  }

  /** Group Today's run line inside the Brief's activities section when present. */
  function groupTodayRunSlot(root: ParentNode): void {
    const activities = root.querySelector("[data-brief-activities]");
    const run = root.querySelector("#todayRunSlot");
    if (activities && run && run.parentNode !== activities) activities.append(run);
  }

  /**
   * Bookmark the active exercise card inside Session and return the matching
   * card to scroll back to on a fresh reopen after leaving/locking.
   */
  function trackSessionPlace(opts: {
    sessionRoot: HTMLElement | null;
    enteredDate: string;
    dayNumber: unknown;
    fresh: boolean;
    hadSurface: boolean;
    hasLoggedSets: boolean;
    isFinished: boolean;
    storage: Pick<Storage, "getItem" | "setItem"> | null | undefined;
  }): HTMLElement | null {
    const { sessionRoot, enteredDate, dayNumber, fresh, hadSurface, hasLoggedSets, isFinished, storage } = opts;
    if (!sessionRoot || isFinished) return null;
    const key = "cairn.session.place.v1";
    const cards = () => Array.from(sessionRoot.querySelectorAll<HTMLElement>(".ex[data-card]"));
    const identity = (el: HTMLElement, i: number) =>
      JSON.stringify([enteredDate, dayNumber, i, el.dataset.card, el.dataset.mode]);
    const remember = (event: Event) => {
      const card = event.target instanceof Element ? event.target.closest<HTMLElement>(".ex[data-card]") : null;
      if (card) {
        try {
          storage?.setItem(key, identity(card, cards().indexOf(card)));
        } catch {}
      }
    };
    sessionRoot.addEventListener("focusin", remember);
    sessionRoot.addEventListener("click", remember); // a tap; a finger that only scrolls past is no bookmark
    if (fresh && !hadSurface && hasLoggedSets) {
      try {
        const saved = storage?.getItem(key);
        return cards().find((el, i) => identity(el, i) === saved) ?? null;
      } catch {}
    }
    return null;
  }

  function saveSnapshot(key: string, date: string, html: string): void {
    try {
      sessionStorage.setItem(key, JSON.stringify({ date, html }));
    } catch {}
  }

  function loadSnapshot(key: string, date: string): string | null {
    try {
      const raw = sessionStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { date?: unknown; html?: unknown } | null;
      return parsed && parsed.date === date && typeof parsed.html === "string" ? parsed.html : null;
    } catch {
      return null;
    }
  }

  /** Today's new-result card. Most days nothing arrived: only a result loads its bundle. */
  function mountTodayArrival(root: ParentNode, ask: (path: string) => Promise<unknown>): void {
    const slot = root.querySelector<HTMLElement>("#healthArrivalSlot");
    if (!slot) return;
    void (async () => {
      const result = (await ask("/health-docs/arrival?today=1")) as
        | import("../contracts/health-records.js").ClientHealthResultArrival
        | null;
      if (!result?.id || !slot.isConnected) return;
      await withBundle("health-arrival", () => mountHealthArrival(slot, true, undefined, result));
    })().catch(() => {
      /* an optional card: Records still holds the result */
    });
  }

  const CAIRN_TODAY_DEBRIEF = {
    debriefHtml,
    mountTodayDebrief,
    groupTodayRunSlot,
    mountTodayArrival,
    trackSessionPlace,
    saveSnapshot,
    loadSnapshot,
  };

  Object.assign(globalThis, { CairnTodayDebrief: CAIRN_TODAY_DEBRIEF });
  if (typeof window !== "undefined") {
    Object.assign(window, { CairnTodayDebrief: CAIRN_TODAY_DEBRIEF });
  }
}
