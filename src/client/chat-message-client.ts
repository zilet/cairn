// @ts-check
// ==== chat-message-client.js ====
// Static chat message rendering: day dividers, bubbles, copy affordances, and
// draft/apply controls shared by the live chat log and read-only history overlay.

function chatMessageRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function chatMessageRows<T extends Record<string, unknown> = Record<string, unknown>>(value: unknown): T[] {
  return Array.isArray(value) ? value.filter((row): row is T => !!row && typeof row === "object") : [];
}

function chatMessageMeta(value: unknown): ChatScreenMeta {
  return chatMessageRecord(value) as ChatScreenMeta;
}

function chatMessageApplied(value: unknown): ChatScreenAppliedAction[] {
  return chatMessageRows<ChatScreenAppliedAction>(value);
}

function chatMessageDrafts(value: unknown): ChatScreenDraft[] {
  return chatMessageRows<ChatScreenDraft>(value);
}

function chatMessageString(value: unknown): string {
  return value == null ? "" : String(value);
}

// Convert a SQLite UTC timestamp ("YYYY-MM-DD HH:MM:SS") to a local YYYY-MM-DD
// for day grouping; falls back to today on anything unparseable.
function chatMessageDayISO(ts: unknown): string {
  return CairnChatClient.dayISO(ts, localISO);
}

function chatDivider(iso: string): Element {
  const template = document.createElement("template");
  template.innerHTML = CairnChatClient.dividerHtml(iso, dateLabel(iso)).trim();
  const el = template.content?.firstElementChild;
  if (el) return el;
  const fallback = document.createElement("div");
  fallback.className = "chat-divider";
  fallback.dataset.day = iso;
  fallback.textContent = dateLabel(iso);
  return fallback;
}

// Local clock time for a chat turn ("2:14 PM"); now when no timestamp (the
// optimistic user bubble). Empty string if unparseable.
function chatClock(ts: unknown): string {
  const d = ts ? new Date(`${String(ts).replace(" ", "T")}Z`) : new Date();
  if (Number.isNaN(d.getTime())) return "";
  try {
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
}

const CHAT_COPY_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2.2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>`;

// One applied-action pill. A capture-lane food log renders a live chip tied to its
// food_notes row (data-capture-note): a calm "filling in details…" while background
// enrichment runs, upgraded in place to "✓ Dinner · 640 kcal · 40g protein" when it
// lands. Amended meals carry their note id too so edits sync across bubbles.
function chatAppliedTagHtml(a: ChatScreenAppliedAction, opts: FoodTagOpts = {}): string {
  const info = CairnChatClient.captureFoodInfo(a);
  if (info && !info.missing) {
    const active = CairnChatClient.captureFoodActive(info.status);
    const among = opts.among ? ` data-capture-among="1"` : "";
    const prefer = opts.among && opts.preferThing ? ` data-capture-prefer="1"` : "";
    const tagOpts = opts.among ? { among: true, preferThing: !!opts.preferThing } : undefined;
    return `<button type="button" data-open-meal="${escAttr(info.id)}" class="bubble-tag capture-food${active ? " pending" : ""}" data-capture-note="${escAttr(info.id)}"${among}${prefer}>${CairnChatClient.captureFoodTagInner(info.status, info.food, tagOpts)}</button>`;
  }
  const amended = CairnChatClient.amendedFoodRow(a);
  const amendedTag = CairnChatClient.amendedFoodTag(a, opts.among ? { among: true } : undefined); // "✓ Lunch updated · 780 kcal"
  if (amended && amendedTag) {
    const among = opts.among ? ` data-capture-among="1"` : "";
    return `<button type="button" data-open-meal="${escAttr(amended.id)}" class="bubble-tag capture-food" data-capture-note="${escAttr(amended.id)}" data-capture-amended="1"${among}>${escHtml(amendedTag)}</button>`;
  }
  const landing = CairnChatClient.planLandingTag(a);
  if (landing) return `<span class="bubble-tag">${escHtml(landing.text)}</span>`;
  const record = a as Record<string, unknown>;
  return `<span class="bubble-tag">✓ ${escHtml(String(record.type).replace(/_/g, " "))}${record.error ? " ⚠" : ""}</span>`;
}

// The settled review under a capture or amended chip: what the estimate was built from.
function chatCaptureReviewHtml(a: ChatScreenAppliedAction): string {
  const info = CairnChatClient.captureFoodInfo(a);
  if (info && !info.missing) {
    const inner = CairnChatClient.captureFoodReviewInner(info.status, info.food);
    return `<div class="capture-review" data-capture-review="${escAttr(info.id)}"${inner ? "" : " hidden"}>${inner}</div>`;
  }
  const amended = CairnChatClient.amendedFoodRow(a);
  if (amended) {
    const { status, food } = CairnChatClient.captureFoodFromRow(amended.row);
    const inner = CairnChatClient.captureFoodReviewInner(status || "done", food);
    return `<div class="capture-review" data-capture-review="${escAttr(amended.id)}"${inner ? "" : " hidden"}>${inner}</div>`;
  }
  return "";
}

// Re-render matching capture/amended chips AND their reviews in place from a food-note row,
// found anywhere in the log by its note id.
function applyCaptureFoodRow(id: number, row: unknown): void {
  const { status, food } = CairnChatClient.captureFoodFromRow(row);
  const tags = document.querySelectorAll(`.capture-food[data-capture-note="${id}"]`);
  for (const tag of tags) {
    if (!(tag instanceof HTMLElement)) continue;
    const among = tag.dataset.captureAmong === "1";
    if (tag.dataset.captureAmended === "1") {
      const text = CairnChatClient.amendedFoodTag(
        { type: "update_food_note", result: row },
        among ? { among: true } : undefined
      );
      if (text) tag.textContent = text;
      continue;
    }
    tag.classList.toggle("pending", CairnChatClient.captureFoodActive(status));
    tag.innerHTML = CairnChatClient.captureFoodTagInner(
      status,
      food,
      among ? { among: true, preferThing: tag.dataset.capturePrefer === "1" } : undefined
    );
  }
  CairnChatClient.applyCaptureReplyText(id, status);
  const reviews = document.querySelectorAll(`.capture-review[data-capture-review="${id}"]`);
  const inner = CairnChatClient.captureFoodReviewInner(status, food);
  for (const review of reviews) {
    if (!(review instanceof HTMLElement)) continue;
    if (inner === review.innerHTML) continue; // an SSE re-emit of the same state: don't re-animate
    const wasEmpty = !!review.hidden;
    review.innerHTML = inner;
    review.hidden = !inner;
    review.classList.toggle("settling", !!inner && wasEmpty);
  }
}

// Guards against arming two concurrent watchers for the same note+render token.
const captureFoodWatched = new Set<string>();

function watchCaptureFoodNote(id: number): void {
  if (typeof pollEnrichment !== "function") return;
  const token = pollToken;
  const key = `${token}:${id}`;
  if (captureFoodWatched.has(key)) return;
  captureFoodWatched.add(key);
  const done = () => {
    captureFoodWatched.delete(key);
    if (state.tab === "chat" && typeof loadChatFuel === "function") void loadChatFuel(pollToken);
  };
  Promise.resolve(
    pollEnrichment("/food-notes", id, {
      tab: "chat",
      token,
      onUpdate: (row) => applyCaptureFoodRow(id, row),
    })
  ).then((row) => {
    if (row) applyCaptureFoodRow(id, row);
    done();
  }, done);
}

function armCaptureFoodWatches(applied: ChatScreenAppliedAction[]): void {
  for (const a of applied) {
    const info = CairnChatClient.captureFoodInfo(a);
    if (info && !info.missing && CairnChatClient.captureFoodActive(info.status)) watchCaptureFoodNote(info.id);
  }
}

// Render one chat turn. `opts.readonly` (history overlay) renders drafts as a
// static note instead of an Apply button. Consecutive same-role turns group:
// the previous one drops its tail + time, this one becomes the run's last.
function appendMsg(
  m: Partial<ChatScreenMessage>,
  noScroll = false,
  parent: Element | null = null,
  opts: ChatScreenAppendOptions = {}
): HTMLElement | null {
  const log = $<HTMLElement>("#chatlog");
  const host = parent || log;
  if (!host) return null; // log torn down (tab switch mid-stream) -- bail safely
  const stickBottom = !log || log.scrollHeight - log.scrollTop - log.clientHeight < 200;
  const readonly = !!opts.readonly;
  const before = opts.before && opts.before.isConnected && opts.before.parentElement === host ? opts.before : null;
  if (!noScroll && !parent && log) {
    log.querySelector(".loadstate")?.remove();
    log.querySelector(".empty")?.remove();
    log.querySelector(".chat-chips")?.remove();
    const divs = log.querySelectorAll<HTMLElement>(".chat-divider[data-day]");
    const last = divs[divs.length - 1];
    if (!last || last.dataset.day !== localISO()) log.appendChild(chatDivider(localISO()));
    const fresh = document.getElementById("hdrFresh");
    if (fresh && state.tab === "chat") fresh.hidden = false;
  }
  const role = chatMessageString(m.role);
  const prev = m.pending ? null : before ? before.previousElementSibling : host.lastElementChild;
  const cont = !!prev && prev.classList?.contains("bubble") && prev.classList.contains(role) && !prev.classList.contains("pending");
  if (cont) {
    prev.classList.add("grouped");
    prev.querySelector(".bubble-time")?.remove();
  }
  const el = document.createElement("div");
  el.className = `bubble ${role}${m.pending ? " pending" : ""}${cont ? " cont" : ""}${noScroll ? "" : " bubble-in"}`;
  if (m.id != null) el.dataset.mid = String(m.id);

  if (m.pending) {
    el.setAttribute("role", "status");
    el.setAttribute("aria-busy", "true");
    const content = chatMessageString(m.content);
    const lead = content && content !== "…" ? `${escHtml(content)} ` : "";
    el.innerHTML = `<div class="bubble-text"><span class="typing-cap">${lead}</span><span class="typing" aria-hidden="true"><i></i><i></i><i></i></span></div>`;
    host.appendChild(el);
    if (!noScroll && log && stickBottom) log.scrollTop = log.scrollHeight;
    return el;
  }

  const meta = chatMessageMeta(m.meta);
  let extra = "";
  const applied = chatMessageApplied(meta.applied).filter(
    (a) => chatMessageRecord((a as Record<string, unknown>).result).background !== true
  );
  if (applied.length) {
    const foodOpts = CairnChatClient.foodTagOpts(applied);
    extra += `<div class="bubble-meta">${applied.map((a, i) => chatAppliedTagHtml(a, foodOpts[i])).join("")}</div>`;
    extra += applied.map(chatCaptureReviewHtml).join("");
  }
  const drafts = chatMessageDrafts(meta.drafts);
  if (drafts.length) {
    extra += drafts
      .map((d) => {
        const label = escHtml(d.summary || (d.kind === "restructure" ? "plan restructure" : "plan update"));
        if (d.status === "applied") return `<div class="draftbtn applied" aria-disabled="true">✓ Applied · ${label}</div>`;
        if (readonly) return `<div class="bubble-meta"><span class="bubble-tag">plan draft</span></div>`;
        return `<button class="draftbtn" data-apply="${escAttr(d.id)}">Apply: ${label}</button>`;
      })
      .join("");
  }
  const labConfirms = chatMessageRows<ChatScreenLabConfirm>(meta.lab_confirms);
  if (labConfirms.length) {
    extra += labConfirms
      .map((l) => {
        const status = chatMessageString(l.status);
        if (status === "missing") return "";
        if (status && status !== "pending_confirm") return `<div class="draftbtn applied" aria-disabled="true">✓ Saved to Health</div>`;
        const est = Number(l.marker_estimate) || 0;
        const label = est ? `Save ~${est} lab results to Health` : "Save lab results to Health";
        if (readonly) return `<div class="bubble-meta"><span class="bubble-tag">lab draft</span></div>`;
        return `<button class="draftbtn" data-confirm-lab="${escAttr(l.id)}">${escHtml(label)}</button>`;
      })
      .join("");
  }
  const receiptHtml = CairnChangeReceipt.listHtml(m.receipts ?? meta.receipts, { readonly });
  extra += receiptHtml;
  extra += CairnChatClient.agentCheckHtml(meta.agent_attempts);
  const hideText = !!meta.image && (!m.content || m.content === "(photo)");
  const body = hideText
    ? ""
    : role === "assistant"
      ? CairnChatClient.captureReplyBodyHtml(m.content, applied) || `<div class="bubble-text md">${mdToHtml(m.content)}</div>`
      : `<div class="bubble-text">${escHtml(m.content)}</div>`;
  const mealOffer =
    role === "assistant" && !readonly && !applied.length && m.id
      ? /^Meal to log: ([^\n]{2,400})\s*$/im.exec(String(m.content ?? "").trim().split("\n").pop() ?? "")?.[1]?.trim()
      : null;
  if (mealOffer) extra += '<button type="button" class="pillbtn" data-log-meal-offer>Log this meal</button>';
  const rawPhoto = meta.image;
  const photoSrc = rawPhoto && String(rawPhoto).startsWith("/api/chat-images/") ? withToken(String(rawPhoto)) : rawPhoto;
  const photo = photoSrc
    ? `<img class="bubble-img" alt="attached photo" loading="lazy" src="${escAttr(photoSrc)}" data-remove-on-error="1">`
    : "";
  const time = `<span class="bubble-time">${escHtml(chatClock(m.created_at))}</span>`;
  const canCopy = role === "assistant" && !hideText && !!m.content;
  const copyIcon = typeof CairnChatReceiptActions !== "undefined" ? CairnChatReceiptActions.COPY_ICON : CHAT_COPY_ICON;
  const copyBtn = canCopy ? `<button class="bubble-copy" aria-label="Copy reply" title="Copy">${copyIcon}</button>` : "";
  el.innerHTML = `${copyBtn}${role === "assistant" && !cont ? CairnChatSpeaker.forTurn(applied, drafts) : ""}${photo}${body}${extra}${time}`;
  if (before) host.insertBefore(el, before);
  else host.appendChild(el);

  el.querySelectorAll("[data-apply]").forEach((b) => {
    const btn = b instanceof HTMLButtonElement ? b : null;
    if (!btn) return;
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      let r: unknown = null;
      try {
        r = await api(`/proposals/${btn.dataset.apply || ""}/apply`, { method: "POST" });
      } catch {
        r = null;
      }
      const result = applyResultMessage(r);
      if (result.failed) {
        btn.disabled = false;
        toast(result.message);
        return;
      }
      const clamped = chatMessageRecord(r).clamped;
      const hasClamped = Array.isArray(clamped) && clamped.length > 0;
      toast(result.message);
      state.plan = [];
      CairnWriteInvalidation.invalidateWrite("proposal_apply");
      const label = btn.textContent?.replace(/^Apply:\s*/, "") || "";
      const done = document.createElement("div");
      done.className = "draftbtn applied";
      done.setAttribute("aria-disabled", "true");
      done.textContent = `✓ Applied · ${label}`;
      btn.replaceWith(done);
      if (hasClamped) done.insertAdjacentHTML("afterend", clampNoteHtml(clamped));
    });
  });
  if (receiptHtml && !readonly) CairnChangeReceipt.mount(el);
  if (typeof CairnChatReceiptActions !== "undefined") {
    CairnChatReceiptActions.wire(el, { messageId: m.id, mealOffer, canCopy, content: m.content });
  }
  if (!readonly && applied.length) armCaptureFoodWatches(applied);
  if (role === "assistant" && !readonly && !noScroll && typeof CairnChatReceiptActions !== "undefined") {
    CairnChatReceiptActions.settlePending(log, m, applied);
  }
  for (const a of !readonly && !noScroll ? applied : []) {
    const amended = CairnChatClient.amendedFoodRow(a);
    if (amended) applyCaptureFoodRow(amended.id, amended.row);
  }
  if (!noScroll && log && stickBottom && (!before || before === host.lastElementChild)) log.scrollTop = log.scrollHeight;
  return el;
}

Object.assign(globalThis, {
  appendMsg,
  applyCaptureFoodRow,
  chatDayISO: chatMessageDayISO,
  chatDivider,
});

if (typeof window !== "undefined") {
  Object.assign(window, {
    appendMsg,
    applyCaptureFoodRow,
    chatDayISO: chatMessageDayISO,
    chatDivider,
  });
}
