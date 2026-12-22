// @ts-check
// Active session ergonomics: repeat-set button, per-set Previous resolution,
// next-movement preview on the active card, and immediate inline set Undo.

type TodaySessionRepeatData = Record<string, unknown>;
type TodaySessionRepeatDeps = Pick<ClientTodaySessionControllerDeps, "parseDur"> & {
  fmtDur?(seconds: number): string;
};

type TodaySessionRepeatApi = {
  resolvePreviousSet(
    exercise: string,
    lastSet: unknown,
    loggedSets?: unknown[],
  ): { set: TodaySessionRepeatData; fromSession: boolean } | null;
  previousLineHtml(
    exercise: string,
    lastSet: unknown,
    loggedSets: unknown[],
    deps: {
      escapeHtml(value: unknown): string;
      escapeAttr(value: unknown): string;
      lastSetLineText(lastSet: unknown, opts?: { fromSession?: boolean }): string;
    },
  ): string;
  resolveRowLastSet(row: Element | null | undefined, lastSet: unknown): TodaySessionRepeatData | null;
  appendRepeatButton(
    lineEl: HTMLElement,
    row: HTMLElement,
    data: TodaySessionRepeatData,
    baseText: string,
    deps: TodaySessionRepeatDeps,
  ): void;
  syncNextPreviews(root: ParentNode | null | undefined): void;
  showSetUndo(
    card: HTMLElement | null,
    result: TodaySessionRepeatData,
    deps: ClientTodaySessionControllerDeps,
    onUndo: (id: string) => void,
  ): void;
  clearSetUndo(root?: ParentNode | null): void;
};

(() => {
  let undoTimer: ReturnType<typeof setTimeout> | null = null;
  let undoSeq = 0;

  // "Last time" is a set from before the session on screen, never one of its own.
  function fromBefore(set: TodaySessionRepeatData): boolean {
    const day = typeof state !== "undefined" ? state.logDate : "";
    return !day || typeof set.date !== "string" || !set.date || set.date < day;
  }

  function hasSetValues(value: unknown): value is TodaySessionRepeatData {
    if (!value || typeof value !== "object") return false;
    const row = value as TodaySessionRepeatData;
    return row.duration_sec != null || row.reps != null;
  }

  function compactSet(set: TodaySessionRepeatData): TodaySessionRepeatData {
    const out: TodaySessionRepeatData = {};
    if (set.weight != null) out.weight = set.weight;
    if (set.reps != null) out.reps = set.reps;
    if (set.duration_sec != null) out.duration_sec = set.duration_sec;
    if (typeof set.date === "string" && set.date) out.date = set.date;
    return out;
  }

  function hasClass(el: Element | null | undefined, name: string): boolean {
    if (!el) return false;
    const cls = (el as { classList?: { contains?(c: string): boolean } }).classList;
    if (cls && typeof cls.contains === "function") return cls.contains(name);
    return String((el as { className?: unknown }).className || "").split(/\s+/).includes(name);
  }

  function peekLastSetCache(exercise: string): TodaySessionRepeatData | null {
    if (!exercise) return null;
    const g = globalThis as { peekCached?: <T = unknown>(key: string) => { data: T } | null };
    if (typeof g.peekCached !== "function") return null;
    const peek = g.peekCached("last-set:" + exercise);
    return peek && hasSetValues(peek.data) && fromBefore(peek.data) ? peek.data : null;
  }

  function resolvePreviousSet(
    exercise: string,
    lastSet: unknown,
    loggedSets?: unknown[],
  ): { set: TodaySessionRepeatData; fromSession: boolean } | null {
    if (hasSetValues(lastSet) && fromBefore(lastSet)) return { set: lastSet, fromSession: false };
    const cached = peekLastSetCache(exercise);
    if (cached) return { set: cached, fromSession: false };
    if (Array.isArray(loggedSets) && loggedSets.length > 0) {
      const latest = loggedSets[loggedSets.length - 1];
      if (hasSetValues(latest)) return { set: latest, fromSession: true };
    }
    return null;
  }

  function previousLineHtml(
    exercise: string,
    lastSet: unknown,
    loggedSets: unknown[],
    deps: {
      escapeHtml(value: unknown): string;
      escapeAttr(value: unknown): string;
      lastSetLineText(lastSet: unknown, opts?: { fromSession?: boolean }): string;
    },
  ): string {
    const resolved = resolvePreviousSet(exercise, lastSet, loggedSets);
    if (!resolved) return "";
    const text = deps.lastSetLineText(resolved.set, { fromSession: resolved.fromSession });
    if (!text) return "";
    const payload = deps.escapeAttr(JSON.stringify(compactSet(resolved.set)));
    return `<div class="ex-lastset" data-lastset="${payload}">${deps.escapeHtml(text)}</div>`;
  }

  function resolveRowLastSet(row: Element | null | undefined, lastSet: unknown): TodaySessionRepeatData | null {
    if (hasSetValues(lastSet) && fromBefore(lastSet)) return lastSet;
    if (!(row instanceof HTMLElement)) return null;
    const line = row.closest?.(".ex")?.querySelector<HTMLElement>(".ex-lastset");
    const raw = line?.dataset?.lastset;
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (hasSetValues(parsed)) return parsed;
      } catch {}
    }
    const exercise = decodeURIComponent(row.dataset?.ex || "");
    return peekLastSetCache(exercise);
  }

  function appendRepeatButton(
    lineEl: HTMLElement,
    row: HTMLElement,
    data: TodaySessionRepeatData,
    baseText: string,
    deps: TodaySessionRepeatDeps,
  ): void {
    const doc = lineEl.ownerDocument;
    if (!doc) return;
    const card = lineEl.closest?.(".ex");
    if (card?.querySelector?.(".ex-repeat-btn")) return;
    const timed = row.dataset.mode === "timed";
    const inputs = timed
      ? [row.querySelector<HTMLInputElement>(".in-w"), row.querySelector<HTMLInputElement>(".in-dur")]
      : [row.querySelector<HTMLInputElement>(".in-w"), row.querySelector<HTMLInputElement>(".in-r")];
    const quantity = Number(timed ? data.duration_sec : data.reps);
    if (!inputs[1] || !(quantity > 0) || !Number.isFinite(quantity)) return;
    if (data.weight != null && (!inputs[0] || !Number.isFinite(Number(data.weight)))) return;
    const repeat = doc.createElement("button");
    repeat.type = "button";
    repeat.className = "linkbtn linkbtn-plain ex-repeat-btn";
    repeat.textContent = "Repeat last set";
    repeat.setAttribute?.("aria-label", "Repeat last set · " + baseText);
    repeat.addEventListener("click", () => {
      if (data.weight != null && typeof CairnTodayCards !== "undefined") {
        CairnTodayCards.revealLoadForLastSet(row, data);
      }
      if (inputs[0]) inputs[0].value = data.weight == null ? "" : String(data.weight);
      const formatDuration = deps.fmtDur ?? (typeof fmtDur === "function" ? fmtDur : (s: number) => `${s}s`);
      inputs[1]!.value = timed ? formatDuration(quantity) : String(quantity);
      for (const input of inputs) input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    if (typeof lineEl.after === "function") {
      lineEl.after(repeat);
    } else if (lineEl.parentElement && typeof lineEl.parentElement.insertBefore === "function") {
      lineEl.parentElement.insertBefore(repeat, lineEl.nextSibling ?? null);
    }
  }

  function cardExerciseName(card: Element): string {
    const raw = (card as HTMLElement).dataset?.card;
    if (raw) return raw.trim();
    const btn = card.querySelector?.(".ex-name");
    return String(btn?.textContent || "").replace(/\s*ⓘ\s*$/, "").trim();
  }

  const PENDING_BASE = 1e12;
  // The newest set on a card, by id; one still on its way to the server is newer than any.
  function newestSet(card: Element): number {
    let newest = -1;
    for (const chip of card.querySelectorAll?.(".chip") ?? []) {
      const id = Number(chip.querySelector?.("[data-del]")?.getAttribute("data-del") || "");
      const seq = Number((chip as HTMLElement).dataset?.seq) || 0;
      newest = Math.max(newest, id > 0 ? id : PENDING_BASE + seq);
    }
    return newest;
  }

  /**
   * The lift in progress: the one logged last while it still has sets to do; its pair
   * partner when the two alternate; once it is finished, the next open one after it. With
   * nothing logged, the first open lift. Emphasis only: every card logs at any time.
   */
  function currentCard(cards: Element[]): Element | null {
    const open = cards.filter((card) => !hasClass(card, "ex-complete"));
    let last = -1;
    let lastSet = -1;
    cards.forEach((card, index) => {
      const set = newestSet(card);
      if (set > lastSet) {
        lastSet = set;
        last = index;
      }
    });
    if (last < 0) return open[0] ?? null;
    const after = [...cards.slice(last + 1), ...cards.slice(0, last + 1)].filter((card) => open.includes(card));
    const group = cards[last].getAttribute?.("data-group");
    if (group) {
      const partners = after.filter((card) => card.getAttribute?.("data-group") === group);
      const done = (card: Element) => card.querySelectorAll?.(".chip")?.length ?? 0;
      if (partners.length) return partners.reduce((best, card) => (done(card) < done(best) ? card : best));
    }
    return open.includes(cards[last]) ? cards[last] : (after[0] ?? null);
  }

  function syncNextPreviews(root: ParentNode | null | undefined): void {
    if (!root || typeof root.querySelectorAll !== "function") return;
    const cards = [...root.querySelectorAll(".ex[data-card]")];
    const now = currentCard(cards);
    for (const card of cards) card.classList?.toggle?.("ex-now", card === now);
    cards.forEach((card, index) => {
      card.querySelector?.("[data-next-preview]")?.remove?.();
      if (hasClass(card, "ex-complete")) return;
      const next = cards.slice(index + 1).find((candidate) => !hasClass(candidate, "ex-complete"));
      if (!next) return;
      const name = cardExerciseName(next);
      if (!name) return;
      const doc = (card as { ownerDocument?: Document }).ownerDocument ?? (typeof document !== "undefined" ? document : null);
      if (!doc || typeof doc.createElement !== "function") return;
      const dose = String(next.querySelector?.(".ex-sets")?.textContent || "").replace(/\s+/g, " ").trim();
      const preview = doc.createElement("div");
      preview.className = "ex-next";
      preview.dataset.nextPreview = "1";
      const labelEl = doc.createElement("span");
      labelEl.className = "ex-next-lbl";
      labelEl.textContent = "Next";
      const nameEl = doc.createElement("span");
      nameEl.className = "ex-next-name";
      nameEl.textContent = name;
      preview.append(labelEl, doc.createTextNode(" "), nameEl);
      if (dose && dose !== "off-plan") {
        const doseEl = doc.createElement("span");
        doseEl.className = "ex-next-dose";
        doseEl.textContent = ` · ${dose}`;
        preview.append(doseEl);
      }
      card.appendChild(preview);
    });
  }

  function clearSetUndo(root?: ParentNode | null): void {
    undoSeq += 1;
    if (undoTimer && typeof clearTimeout === "function") {
      clearTimeout(undoTimer);
      undoTimer = null;
    }
    const scope = root ?? (typeof document !== "undefined" ? document : null);
    scope?.querySelectorAll?.("[data-set-undo-bar]")?.forEach((el) => el.remove?.());
  }

  function showSetUndo(
    card: HTMLElement | null,
    result: TodaySessionRepeatData,
    deps: ClientTodaySessionControllerDeps,
    onUndo: (id: string) => void,
  ): void {
    const id = result.id == null ? "" : String(result.id).trim();
    if (!id) return;
    clearSetUndo(deps.root);
    const seq = undoSeq;
    const paint = (): boolean => {
      if (seq !== undoSeq) return true;
      const host = card?.isConnected
        ? card
        : (deps.root.querySelector?.(`[data-set="${id}"]`)?.closest?.(".ex") as HTMLElement | null) ?? null;
      if (!host) return false;
      const doc = (host as { ownerDocument?: Document }).ownerDocument ?? (typeof document !== "undefined" ? document : null);
      if (!doc || typeof doc.createElement !== "function") return false;
      const bar = doc.createElement("div");
      bar.className = "ex-undo-bar";
      bar.dataset.setUndoBar = id;
      bar.setAttribute?.("role", "status");
      const msg = doc.createElement("span");
      msg.className = "ex-undo-msg";
      msg.textContent = "Set logged";
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "ex-undo-btn";
      btn.dataset.setUndo = id;
      btn.setAttribute?.("aria-label", "Undo logged set");
      btn.textContent = "Undo";
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        clearSetUndo(deps.root);
        onUndo(id);
      });
      bar.append(msg, btn);
      const logged = host.querySelector?.("[data-logged]");
      if (logged?.parentElement && typeof logged.parentElement.insertBefore === "function") {
        logged.parentElement.insertBefore(bar, logged.nextSibling ?? null);
      } else {
        host.appendChild(bar);
      }
      if (typeof setTimeout === "function") {
        undoTimer = setTimeout(() => clearSetUndo(deps.root), 8000);
      }
      return true;
    };
    if (paint() || typeof setTimeout !== "function") return;
    let tries = 0;
    const retry = () => {
      if (seq !== undoSeq || paint() || ++tries >= 20) return;
      setTimeout(retry, 50);
    };
    setTimeout(retry, 50);
  }

  const CAIRN_TODAY_SESSION_REPEAT: TodaySessionRepeatApi = {
    resolvePreviousSet,
    previousLineHtml,
    resolveRowLastSet,
    appendRepeatButton,
    syncNextPreviews,
    showSetUndo,
    clearSetUndo,
  };

  Object.assign(globalThis, { CairnTodaySessionRepeat: CAIRN_TODAY_SESSION_REPEAT });

  if (typeof window !== "undefined") {
    window.CairnTodaySessionRepeat = CAIRN_TODAY_SESSION_REPEAT;
  }
})();
