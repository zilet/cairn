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

    function makeChip(label: string, ariaLabel: string, onRemove: () => void, attrs?: Record<string, string>): HTMLButtonElement {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "pillbtn";
      chip.textContent = `${label} ×`;
      chip.setAttribute("aria-label", ariaLabel);
      if (attrs) for (const [k, v] of Object.entries(attrs)) chip.setAttribute(k, v);
      chip.addEventListener("click", () => {
        onRemove();
        input.focus();
      });
      return chip;
    }

    function paint(): void {
      if (!host) return;
      host.replaceChildren();
      host.hidden = !meal && !newMeal && !generalContext;
      if (host.hidden) return;
      if (generalContext) {
        host.appendChild(
          makeChip(generalContext.label, `Remove ${generalContext.label}`, clearGeneralContext, {
            "data-context-kind": generalContext.kind,
          })
        );
      }
      if (meal || newMeal) {
        const label = meal ? [meal.meal || "Meal", meal.date].filter(Boolean).join(" · ") : "New meal";
        host.appendChild(makeChip(label, `Remove ${label}`, clearMeal));
      }
      for (const staple of meal ? staples : []) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "linkbtn";
        chip.textContent = `+ ${staple.item} · ${staple.amount}`;
        chip.addEventListener("click", () => {
          input.value += `${input.value.trim() ? ", " : "Add "}${staple.amount} ${staple.item}`;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.focus();
        });
        host.appendChild(chip);
      }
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
