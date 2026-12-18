// @ts-check
// Chat's composer: the chat-mode mount of the shared food composer, plus the
// Chat-only pieces (the durable retry store, the persistent pending meal receipt,
// compact context prepending on send, and the turn monitor).

let chatComposerTeardown: (() => void) | null = null;

function chatComposerRetryStore(): Pick<ChatTurnRecordsApi, "clearRetry" | "loadRetry" | "saveRetry"> | null {
  const records = (globalThis as typeof globalThis & { CairnChatTurnRecords?: Partial<ChatTurnRecordsApi> })
    .CairnChatTurnRecords;
  return records &&
    typeof records.clearRetry === "function" &&
    typeof records.loadRetry === "function" &&
    typeof records.saveRetry === "function"
    ? (records as Pick<ChatTurnRecordsApi, "clearRetry" | "loadRetry" | "saveRetry">)
    : null;
}

function chatComposerRetryTtlMs(): number {
  const records = (globalThis as typeof globalThis & { CairnChatTurnRecords?: Partial<ChatTurnRecordsApi> })
    .CairnChatTurnRecords;
  return typeof records?.retryTtlMs === "number" && Number.isFinite(records.retryTtlMs)
    ? records.retryTtlMs
    : 15 * 60 * 1000;
}

function clearChatComposerPasteHandler(): void {
  const teardown = chatComposerTeardown;
  chatComposerTeardown = null;
  teardown?.();
}

function parsePendingMealLabel(
  message: string,
  opts: { mealLabel?: string; isImage?: boolean } = {}
): string {
  const raw = String(message ?? "").replace(/\s+/g, " ").trim();
  const slotMatch = /\b(breakfast|lunch|dinner|snack)\b/i.exec(raw);
  const slot = slotMatch ? slotMatch[1][0].toUpperCase() + slotMatch[1].slice(1).toLowerCase() : "";
  const attached = String(opts.mealLabel || "").trim();
  let dish = raw
    .replace(/^(?:please\s+)?(?:log|record|save)\s+(?:my\s+|a\s+|an\s+)?/i, "")
    .replace(/^(?:breakfast|lunch|dinner|snack)\s*[:,-]\s*/i, "")
    .replace(/\s+(?:for|at)\s+(?:breakfast|lunch|dinner|snack)\b.*$/i, "")
    .trim();
  if (/^(?:breakfast|lunch|dinner|snack|meal)$/i.test(dish)) dish = "";
  if (dish.length > 42) dish = `${dish.slice(0, 39).trim()}…`;
  if (dish) dish = dish[0].toUpperCase() + dish.slice(1);
  if (attached && dish && !dish.toLowerCase().startsWith(attached.toLowerCase())) {
    return `${attached} · ${dish}`;
  }
  if (slot && dish && dish.toLowerCase() !== slot.toLowerCase()) return `${slot} · ${dish}`;
  return dish || slot || attached || (opts.isImage ? "Photo meal" : "Meal");
}

function isFoodChatSubmit(
  message: string,
  context: { mealId?: number; newMeal?: boolean } | undefined,
  hasImage: boolean
): boolean {
  if (context?.mealId || context?.newMeal || hasImage) return true;
  if (/^(?:log (?:my |a )?(?:meal|breakfast|lunch|dinner|snack)|(?:breakfast|lunch|dinner|snack)\s*:)/i.test(message)) {
    return true;
  }
  return (
    /\b(?:log|ate|eaten|had)\b/i.test(message) &&
    /\b(?:breakfast|lunch|dinner|snack|meal|eggs?|oats?|chicken|yogurt|rice|salmon|salad|toast|coffee|protein|shake|bowl|food)\b/i.test(
      message
    )
  );
}

function createPendingMealReceipt(
  label: string,
  message: string,
  context: { mealId?: number; newMeal?: boolean } | undefined
): HTMLElement | null {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return null;
  const card = document.createElement("div");
  card.className = "capture-pending capture-pending-receipt";
  card.setAttribute("role", "status");
  card.setAttribute("data-pending-receipt", "1");
  card.dataset.pendingLabel = label;
  card.dataset.pendingMessage = message;
  if (context?.mealId) card.dataset.pendingMealId = String(context.mealId);
  if (context?.newMeal) card.dataset.pendingNewMeal = "1";
  card.textContent = `${label} · macros filling in…`;
  return card;
}

function wireChatComposer(deps: ChatComposerControllerDeps): ChatComposerControllerHandle {
  clearChatComposerPasteHandler();
  const prefill = deps.state.chatPrefill;
  if (prefill) deps.state.chatPrefill = null;
  let activePending: HTMLElement | null = null;
  const apiWithContext: ChatComposerControllerDeps["api"] = (path, opts) => {
    if (path === "/chat" && opts?.method === "POST" && typeof opts.body === "string" && deps.mealContext?.prependContext) {
      try {
        const parsed = JSON.parse(opts.body) as Record<string, unknown>;
        if (typeof parsed.message === "string" || parsed.message === "") {
          parsed.message = deps.mealContext.prependContext(String(parsed.message ?? ""));
          return deps.api(path, { ...opts, body: JSON.stringify(parsed) });
        }
      } catch {}
    }
    return deps.api(path, opts);
  };
  const composer = CairnFoodComposer.mount(deps.host || deps.input, {
    mode: "chat",
    mealContext: deps.mealContext?.request,
    parts: {
      input: deps.input,
      sendBtn: deps.sendBtn,
      fileInput: deps.fileInput,
      attachBtn: deps.attachBtn,
      preview: deps.preview,
      mic: deps.mic ?? null,
      freqSlot: deps.freqSlot ?? null,
    },
    api: apiWithContext,
    toast: deps.toast,
    isActive: () => deps.state.tab === "chat",
    measure: deps.measure,
    autosizeInput: deps.autosizeInput,
    prefill,
    draft: { load: deps.loadDraft, save: deps.saveDraft },
    retryStore: chatComposerRetryStore(),
    retryTtlMs: chatComposerRetryTtlMs(),
    autofocus: true,
    onSubmit: ({ message, image }) => {
      const userMsg: ChatScreenMessage = {
        role: "user",
        content: message || "(photo)",
        meta: image ? { image: image.dataUrl } : null,
      };
      const userBubble = deps.appendMsg(userMsg);
      const context = deps.mealContext?.request(message);
      let pendingCard: HTMLElement | null = null;
      if (isFoodChatSubmit(message, context, !!image)) {
        const label = parsePendingMealLabel(message, {
          mealLabel: deps.mealContext?.mealLabel?.(),
          isImage: !!image,
        });
        pendingCard = createPendingMealReceipt(label, message, context);
        if (pendingCard && typeof userBubble?.appendChild === "function") {
          userBubble.appendChild(pendingCard);
          activePending = pendingCard;
        }
      }
      deps.rememberFuelContext(userMsg);
      void deps.loadFuel(deps.token);
      return {
        rollback: () => {
          pendingCard?.remove();
          if (activePending === pendingCard) activePending = null;
          userBubble?.remove();
        },
      };
    },
    onEnqueued: (turn) => {
      const t = turn && typeof turn === "object" ? (turn as Record<string, unknown>) : {};
      if (activePending && t.id != null) activePending.dataset.pendingTurn = String(t.id);
      activePending = null;
      deps.mealContext?.clear();
      deps.spawnPendingBubble(turn);
      deps.ensureMonitor();
    },
  });
  chatComposerTeardown = composer;
  return { send: composer.send, clearAttachment: composer.clearAttachment };
}

const CAIRN_CHAT_COMPOSER_CONTROLLER = {
  wire: wireChatComposer,
  clearPasteHandler: clearChatComposerPasteHandler,
  parseMealLabel: parsePendingMealLabel,
};

Object.assign(globalThis, { CairnChatComposerController: CAIRN_CHAT_COMPOSER_CONTROLLER });

if (typeof window !== "undefined") {
  window.CairnChatComposerController = CAIRN_CHAT_COMPOSER_CONTROLLER;
}
