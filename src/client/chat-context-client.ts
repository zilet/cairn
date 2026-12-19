// @ts-check
// ==== chat-context-client.ts ====
// Ask's composer context bar: attached meal (or automatic recent meal within 3 hours),
// frequent meal staples for one-tap add, and general removable context chips from
// Today / Session / Intake / Horizon / You.

(() => {
  const AMENDMENT_RE =
    /^(?:add|include|remove|replace|swap|change|correct|adjust|actually|also|forgot|that was)\b|\b(?:that|this|my last) meal\b/i;

  function wireChatMealContext(input: HTMLTextAreaElement, options?: MealChatOptions): ChatMealContextHandle {
    const host = document.getElementById("chatMealContext");
    const retryStore = (globalThis as { CairnChatTurnRecords?: Partial<ChatTurnRecordsApi> }).CairnChatTurnRecords;
    const retry = !options && typeof retryStore?.loadRetry === "function" ? retryStore.loadRetry() : null;
    const retryRec = retry as (ReturnType<ChatTurnRecordsApi["loadRetry"]> & { mealId?: number; newMeal?: boolean }) | null;
    if (retryRec?.mealId) options = { meal: { id: retryRec.mealId, meal: "Attached meal", date: "" } };
    else if (retryRec?.newMeal) options = { newMeal: true };

    let meal = options?.meal;
    let newMeal = options?.newMeal === true;
    let generalContext: ChatContextAttachment | null = options?.context?.label ? { ...options.context } : null;
    let automatic = false;
    let cleared = false;
    let generation = 0;
    let lastFetch = 0;
    let staples: { item: string; amount: string }[] = [];

    function clearMeal(): void {
      cleared = true;
      meal = undefined;
      newMeal = false;
      paint();
    }

    function clearGeneralContext(): void {
      generalContext = null;
      paint();
    }

    function localIsoToday(): string {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    }

    function formatMealLabel(m: NonNullable<MealChatOptions["meal"]>): string {
      const raw = String(m.meal || "Meal").trim();
      const name = raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : "Meal";
      const date = String(m.date || "").trim();
      return date && date !== localIsoToday() ? `${name} · ${date}` : name;
    }

    function makeChip(label: string, ariaLabel: string, onRemove: () => void, attrs?: Record<string, string>): HTMLButtonElement {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "pillbtn chat-ctx-chip";
      chip.textContent = `${label} ×`;
      chip.setAttribute("aria-label", ariaLabel);
      if (attrs) for (const [k, v] of Object.entries(attrs)) chip.setAttribute(k, v);
      chip.addEventListener("click", () => {
        onRemove();
        input.focus();
      });
      return chip;
    }

    function makeStapleChip(staple: { item: string; amount: string }): HTMLButtonElement {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chat-staple-chip";
      const plus = document.createElement("span");
      plus.className = "chat-staple-plus";
      plus.setAttribute("aria-hidden", "true");
      plus.textContent = "+";
      const name = document.createElement("span");
      name.className = "chat-staple-name";
      name.textContent = staple.item;
      chip.appendChild(plus);
      chip.appendChild(name);
      if (staple.amount) {
        const amt = document.createElement("span");
        amt.className = "chat-staple-amt";
        amt.textContent = staple.amount;
        chip.appendChild(amt);
      }
      chip.setAttribute("aria-label", `Add ${[staple.amount, staple.item].filter(Boolean).join(" ")}`);
      chip.addEventListener("click", () => {
        input.value += `${input.value.trim() ? ", " : "Add "}${[staple.amount, staple.item].filter(Boolean).join(" ")}`;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus();
      });
      return chip;
    }

    function syncStaplesVisibility(): void {
      if (!host) return;
      const rail = host.querySelector<HTMLElement>(".chat-staples");
      const typing = input.value.trim().length > 0;
      if (rail) rail.hidden = typing;
      if (!host.hidden && rail && !typing) host.dataset.hasStaples = "1";
      else delete host.dataset.hasStaples;
    }

    function paint(): void {
      if (!host) return;
      host.replaceChildren();
      host.hidden = !meal && !newMeal && !generalContext;
      if (host.hidden) {
        delete host.dataset.hasStaples;
        return;
      }
      if (generalContext) {
        host.appendChild(
          makeChip(generalContext.label, `Remove ${generalContext.label}`, clearGeneralContext, {
            "data-context-kind": generalContext.kind,
          })
        );
      }
      if (meal || newMeal) {
        const label = meal ? formatMealLabel(meal) : "New meal";
        host.appendChild(makeChip(label, `Remove ${label}`, clearMeal));
      }
      const visibleStaples = meal ? staples.slice(0, 4) : [];
      if (visibleStaples.length) {
        const rail = document.createElement("div");
        rail.className = "chat-staples rail";
        rail.setAttribute("aria-label", "Quick add staples");
        for (const staple of visibleStaples) rail.appendChild(makeStapleChip(staple));
        host.appendChild(rail);
      }
      syncStaplesVisibility();
    }

    paint();

    function refresh(): void {
      if (!host || cleared || newMeal || (!meal && (options || new Date().getHours() < 17))) return;
      if (Date.now() - lastFetch < 30_000) return;
      lastFetch = Date.now();
      const current = ++generation;
      void api("/nutrition/meal-context")
        .then((raw) => {
          const context = raw && typeof raw === "object" ? (raw as { recent?: MealChatOptions["meal"]; staples?: { item: string; amount: string }[] }) : null;
          if (!host.isConnected || cleared || current !== generation) return;
          if (!options?.meal) {
            meal = context?.recent ?? undefined;
            automatic = !!meal;
          }
          staples = context?.staples || [];
          paint();
        })
        .catch(() => {});
    }

    refresh();
    input.addEventListener("focus", refresh);
    input.addEventListener("input", syncStaplesVisibility);

    return {
      clear() {
        meal = undefined;
        newMeal = false;
        generalContext = null;
        // The next focus may attach the meal that has just landed. Removing a chip by
        // hand keeps it dismissed until a new send or navigation.
        options = undefined;
        cleared = false;
        generation++;
        lastFetch = 0;
        paint();
      },
      request(text: string) {
        if (newMeal) return { newMeal: true };
        const amendment = AMENDMENT_RE.test(text.trim());
        return meal && (!automatic || amendment) ? { mealId: meal.id } : {};
      },
      prependContext(text: string) {
        if (!generalContext) return text;
        const summary = String(generalContext.promptContext || generalContext.label || "").trim().slice(0, 240);
        if (!summary) return text;
        const kind = generalContext.kind ? generalContext.kind.charAt(0).toUpperCase() + generalContext.kind.slice(1) : "Context";
        const prefix = `[${kind}: ${summary}]`;
        if (!text) return prefix;
        return text.startsWith(prefix) ? text : `${prefix}\n${text}`;
      },
      mealLabel() {
        if (meal) return meal.meal || "Meal";
        return newMeal ? "New meal" : "";
      },
    };
  }

  const CAIRN_CHAT_CONTEXT = { wire: wireChatMealContext };

  Object.assign(globalThis, { CairnChatContext: CAIRN_CHAT_CONTEXT, wireChatMealContext });

  if (typeof window !== "undefined") {
    Object.assign(window, { CairnChatContext: CAIRN_CHAT_CONTEXT, wireChatMealContext });
  }
})();
