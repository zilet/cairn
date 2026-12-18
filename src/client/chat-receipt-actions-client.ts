// @ts-check
// ==== chat-receipt-actions-client.ts ====
// Interactive wiring for chat message bubbles: meal sheet opens, "Log this meal"
// offers, pending receipt retry, lab confirm, agent-check settings jump, and copy.

(() => {
  const COPY_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2.2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>`;

  function record(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  }

  function openAgentSettings(): void {
    try {
      state.setSeg = "agents";
      activateTab("settings");
    } catch {
      toast("Open Settings → Agents");
    }
  }

  function copyText(text: unknown): void {
    const t = String(text || "");
    if (!t) return;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(t).then(() => toast("Copied"), () => toast("Couldn't copy"));
      return;
    }
    const ta = document.createElement("textarea");
    ta.value = t;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try {
      document.execCommand("copy");
      toast("Copied");
    } catch {
      toast("Couldn't copy");
    }
    ta.remove();
  }

  function attachLongPressCopy(el: Element, text: unknown): void {
    let timer = 0;
    const cancel = () => clearTimeout(timer);
    el.addEventListener(
      "touchstart",
      () => {
        cancel();
        timer = window.setTimeout(() => copyText(text), 500);
      },
      { passive: true }
    );
    el.addEventListener("touchmove", cancel, { passive: true });
    el.addEventListener("touchend", cancel);
    el.addEventListener("touchcancel", cancel);
  }

  function wireMealOpenButtons(el: Element): void {
    el.querySelectorAll<HTMLButtonElement>("[data-open-meal]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          const note = await api(`/food-notes/${Number(btn.dataset.openMeal)}`);
          if (!note || typeof note !== "object" || !("id" in note) || !note.id) throw new Error("missing meal");
          if (btn.isConnected && typeof openFoodDetail === "function") await openFoodDetail(note);
        } catch {
          toast("This meal could not be opened");
        } finally {
          btn.disabled = false;
        }
      })
    );
  }

  function wireMealOfferButton(el: Element, messageId: unknown, mealOffer: string): void {
    const offerBtn = el.querySelector<HTMLButtonElement>("[data-log-meal-offer]");
    if (!offerBtn || !mealOffer) return;
    offerBtn.addEventListener("click", async () => {
      offerBtn.disabled = true;
      offerBtn.textContent = "Sending meal…";
      try {
        const result = record(
          await api("/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ capture: "food", message: mealOffer, request_id: `meal-offer-${messageId}` }),
          })
        );
        if (!result.turn) throw new Error("Missing food turn");
        if (typeof CairnWriteInvalidation !== "undefined") CairnWriteInvalidation.trackTurn(result.turn);
        offerBtn.textContent = result.replayed ? "Already sent" : "Sent to food log";
        if (offerBtn.isConnected && state.tab === "chat" && !result.replayed) {
          if (typeof appendMsg === "function" && result.user_message) appendMsg({ ...(result.user_message as Record<string, unknown>) });
          if (typeof spawnPendingBubble === "function") spawnPendingBubble(result.turn);
          if (typeof chatMonitorEnsure === "function") chatMonitorEnsure();
        }
      } catch {
        offerBtn.disabled = false;
        offerBtn.textContent = "Retry meal log";
        toast("Couldn’t send this meal");
      }
    });
  }

  function wirePendingRetryButtons(el: Element): void {
    el.querySelectorAll<HTMLButtonElement>("[data-pending-retry]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const card = btn.closest<HTMLElement>("[data-pending-receipt]");
        const message = card?.dataset.pendingMessage || "";
        const label = card?.dataset.pendingLabel || "Meal";
        const mealId = Number(card?.dataset.pendingMealId || 0);
        const newMeal = card?.dataset.pendingNewMeal === "1";
        if (!card || (!message && !mealId)) return;
        btn.disabled = true;
        btn.textContent = "Sending…";
        try {
          const body: Record<string, unknown> = {
            message,
            request_id: `retry-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          };
          if (newMeal) body.capture = "food";
          if (mealId > 0) body.meal_note_id = mealId;
          const result = record(
            await api("/chat", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            })
          );
          if (!result.turn) throw new Error("enqueue failed");
          card.classList.remove("is-failed");
          const turn = record(result.turn);
          if (turn.id != null) card.dataset.pendingTurn = String(turn.id);
          card.textContent = `${label} · macros filling in…`;
          if (typeof CairnWriteInvalidation !== "undefined") CairnWriteInvalidation.trackTurn(result.turn);
          if (typeof spawnPendingBubble === "function") spawnPendingBubble(result.turn);
          if (typeof chatMonitorEnsure === "function") chatMonitorEnsure();
        } catch {
          btn.disabled = false;
          btn.textContent = "Retry";
          toast("Couldn’t send — check your connection");
        }
      })
    );
  }

  function wire(
    el: Element,
    opts: { messageId?: unknown; mealOffer?: string | null; canCopy?: boolean; content?: unknown } = {}
  ): void {
    wireMealOpenButtons(el);
    if (opts.mealOffer) wireMealOfferButton(el, opts.messageId, opts.mealOffer);
    wirePendingRetryButtons(el);
    el.querySelectorAll("[data-agent-check]").forEach((b) => {
      if (b instanceof HTMLButtonElement) b.addEventListener("click", openAgentSettings);
    });
    el.querySelectorAll("[data-confirm-lab]").forEach((b) => {
      const btn = b instanceof HTMLButtonElement ? b : null;
      if (!btn) return;
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        let r: unknown = null;
        try {
          r = await api(`/health-docs/${btn.dataset.confirmLab || ""}/confirm`, { method: "POST" });
        } catch {
          r = null;
        }
        const rec = record(r);
        if (!r || rec.error || rec.ok === false) {
          btn.disabled = false;
          toast("Couldn't save — try again");
          return;
        }
        toast("Saved to Health");
        const done = document.createElement("div");
        done.className = "draftbtn applied";
        done.setAttribute("aria-disabled", "true");
        done.textContent = "✓ Saved to Health";
        btn.replaceWith(done);
      });
    });
    if (opts.canCopy) {
      el.querySelector(".bubble-copy")?.addEventListener("click", () => copyText(opts.content));
      attachLongPressCopy(el, opts.content);
    }
  }

  function settlePending(
    log: HTMLElement | null,
    m: Partial<ChatScreenMessage>,
    applied: ChatScreenAppliedAction[]
  ): void {
    if (!log) return;
    const allPending = Array.from(log.querySelectorAll<HTMLElement>("[data-pending-receipt]:not(.is-failed)"));
    if (!allPending.length) return;
    const msgTurnId = m.turn_id ?? record(m.meta).turn_id;
    const pending =
      msgTurnId != null
        ? allPending.filter((card) => !card.dataset.pendingTurn || card.dataset.pendingTurn === String(msgTurnId))
        : allPending.length === 1
          ? allPending
          : allPending.filter((card) => !card.dataset.pendingTurn);
    if (!pending.length) return;
    const hasFood = applied.some(
      (a) => (a.type === "log_food" || a.type === "update_food_note") && !record(a.result).error
    );
    const failed = !hasFood && m.id == null;
    for (const card of pending) {
      if (!failed) {
        card.remove();
        continue;
      }
      const label = card.dataset.pendingLabel || "Meal";
      card.classList.add("is-failed");
      card.innerHTML = `<span>${escHtml(label)} · couldn’t save</span><button type="button" class="pillbtn pill-sm" data-pending-retry>Retry</button>`;
      wire(card);
    }
  }

  const CAIRN_CHAT_RECEIPT_ACTIONS = {
    COPY_ICON,
    copyText,
    attachLongPressCopy,
    wire,
    settlePending,
  };

  Object.assign(globalThis, { CairnChatReceiptActions: CAIRN_CHAT_RECEIPT_ACTIONS });

  if (typeof window !== "undefined") {
    window.CairnChatReceiptActions = CAIRN_CHAT_RECEIPT_ACTIONS;
  }
})();
