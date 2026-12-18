// @ts-check
// ==== chat-message-client.js ====
// Static chat message rendering: day dividers, bubbles, copy affordances, and
// draft/apply controls shared by the live chat log and read-only history overlay.

function chatMessageRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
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

function openAgentSettings(): void {
  try {
    state.setSeg = "agents";
    activateTab("settings");
  } catch {
    toast("Open Settings → Agents");
  }
}

// Convert a SQLite UTC timestamp ("YYYY-MM-DD HH:MM:SS") to a local YYYY-MM-DD
// for day grouping; falls back to today on anything unparseable.
function chatMessageDayISO(ts: unknown): string {
  return CairnChatClient.dayISO(ts, localISO);
}

function chatDivider(iso: string): Element {
  const template = document.createElement("template");
  template.innerHTML = CairnChatClient.dividerHtml(iso, dateLabel(iso)).trim();
  const el = template.content.firstElementChild;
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
  try { return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); }
  catch { return ""; }
}

// Copy text to the clipboard with a graceful fallback + a confirming toast.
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
  try { document.execCommand("copy"); toast("Copied"); } catch { toast("Couldn't copy"); }
  ta.remove();
}

// Touch long-press -> copy (the hover copy button is desktop-only).
function attachLongPressCopy(el: Element, text: unknown): void {
  let timer = 0;
  const cancel = () => clearTimeout(timer);
  el.addEventListener("touchstart", () => {
    cancel();
    timer = window.setTimeout(() => copyText(text), 500);
  }, { passive: true });
  el.addEventListener("touchmove", cancel, { passive: true });
  el.addEventListener("touchend", cancel);
  el.addEventListener("touchcancel", cancel);
}

const COPY_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2.2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>`;

// One applied-action pill. A capture-lane food log renders a live chip tied to its
// food_notes row (data-capture-note): a calm "filling in details…" while background
// enrichment runs, upgraded in place to "✓ Dinner · 640 kcal · 40g protein" when it
// lands. A plan change that did not go live says WHICH — scheduled for a named day, or
// not applied at all — because a "✓" over a change that has not happened is the chip
// telling the athlete the opposite of the truth. Every other action keeps the plain tag.
function chatAppliedTagHtml(a: ChatScreenAppliedAction, opts: FoodTagOpts = {}): string {
  const info = CairnChatClient.captureFoodInfo(a);
  if (info && !info.missing) {
    const active = CairnChatClient.captureFoodActive(info.status);
    const among = opts.among ? ` data-capture-among="1"` : "";
    const prefer = opts.among && opts.preferThing ? ` data-capture-prefer="1"` : "";
    const tagOpts = opts.among ? { among: true, preferThing: !!opts.preferThing } : undefined;
    return `<button type="button" data-open-meal="${escAttr(info.id)}" class="bubble-tag capture-food${active ? " pending" : ""}" data-capture-note="${escAttr(info.id)}"${among}${prefer}>${CairnChatClient.captureFoodTagInner(info.status, info.food, tagOpts)}</button>`;
  }
  const amendedTag = CairnChatClient.amendedFoodTag(a, opts.among ? { among: true } : undefined); // "✓ Lunch updated · 780 kcal"
  if (amendedTag) return `<button type="button" data-open-meal="${escAttr(CairnChatClient.amendedFoodRow(a)?.id)}" class="bubble-tag capture-food">${escHtml(amendedTag)}</button>`;
  const landing = CairnChatClient.planLandingTag(a);
  if (landing) return `<span class="bubble-tag">${escHtml(landing.text)}</span>`;
  const record = a as Record<string, unknown>;
  return `<span class="bubble-tag">✓ ${escHtml(String(record.type).replace(/_/g, " "))}${record.error ? " ⚠" : ""}</span>`;
}

// The settled review under a capture chip: what the estimate was built from. The
// slot is rendered EMPTY while enrichment runs so the message the athlete already
// read can fill in place — the ack and the details are ONE message, never a
// follow-up. Empty content stays hidden, so a note that never enriches (failed,
// skipped, or an estimate with no components) leaves no orphan gap.
function chatCaptureReviewHtml(a: ChatScreenAppliedAction): string {
  const info = CairnChatClient.captureFoodInfo(a);
  if (!info || info.missing) return "";
  const inner = CairnChatClient.captureFoodReviewInner(info.status, info.food);
  return `<div class="capture-review" data-capture-review="${escAttr(info.id)}"${inner ? "" : " hidden"}>${inner}</div>`;
}

// Re-render a capture chip AND its review in place from a food-note row, found
// anywhere in the log by its note id (so it survives a re-render of the bubble).
function applyCaptureFoodRow(id: number, row: unknown): void {
  const tag = document.querySelector(`.capture-food[data-capture-note="${id}"]`);
  if (!(tag instanceof HTMLElement)) return;
  const { status, food } = CairnChatClient.captureFoodFromRow(row);
  tag.classList.toggle("pending", CairnChatClient.captureFoodActive(status));
  const among = tag.dataset.captureAmong === "1";
  tag.innerHTML = CairnChatClient.captureFoodTagInner(
    status,
    food,
    among ? { among: true, preferThing: tag.dataset.capturePrefer === "1" } : undefined,
  );
  CairnChatClient.applyCaptureReplyText(id, status);
  const review = document.querySelector(`.capture-review[data-capture-review="${id}"]`);
  if (!(review instanceof HTMLElement)) return;
  const inner = CairnChatClient.captureFoodReviewInner(status, food);
  if (inner === review.innerHTML) return; // an SSE re-emit of the same state: don't re-animate
  const wasEmpty = !!review.hidden;
  review.innerHTML = inner;
  review.hidden = !inner;
  review.classList.toggle("settling", !!inner && wasEmpty);
}

// Guards against arming two concurrent watchers for the same note+render token; a
// re-render bumps pollToken (stopping stale watchers via pollEnrichment's own guard),
// so a fresh render re-arms cleanly.
const captureFoodWatched = new Set<string>();

// Follow a still-enriching capture note over its existing SSE stream (poll fallback),
// upgrade the chip in place on each transition, and refresh the chat fuel strip once
// the macros land. The pollToken/tab stale guard is inherited from pollEnrichment.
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
    }),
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
  opts: ChatScreenAppendOptions = {},
): HTMLElement | null {
  const log = $<HTMLElement>("#chatlog");
  const host = parent || log;
  if (!host) return null; // log torn down (tab switch mid-stream) -- bail safely
  // Follow to the bottom only when the reader is already near it (measured BEFORE
  // any DOM mutation below grows the log). A turn finalizing while someone scrolled
  // up to re-read must not yank them down (D6 · 200px proximity rule).
  const stickBottom = !log || log.scrollHeight - log.scrollTop - log.clientHeight < 200;
  const readonly = !!opts.readonly;
  // Optional position-preserving insert: a streaming turn finalizes in place even
  // when a queued follow-up's pending bubble already sits below it.
  const before = opts.before && opts.before.isConnected && opts.before.parentElement === host ? opts.before : null;
  if (!noScroll && !parent && log) {
    // a live turn: clear the loading/empty state + starter chips, and make sure
    // it lands under a "Today" divider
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
  // Grouping: continue a same-role run (skip for the pending typing bubble).
  const prev = m.pending ? null : (before ? before.previousElementSibling : host.lastElementChild);
  const cont = !!prev && prev.classList?.contains("bubble") && prev.classList.contains(role) && !prev.classList.contains("pending");

  if (cont) { prev.classList.add("grouped"); prev.querySelector(".bubble-time")?.remove(); }

  const el = document.createElement("div");
  el.className = `bubble ${role}${m.pending ? " pending" : ""}${cont ? " cont" : ""}${noScroll ? "" : " bubble-in"}`;
  if (m.id != null) el.dataset.mid = String(m.id); // anchor for re-attaching a turn's pending bubble after reload

  // Pending = the house typing indicator (breathing dots); an optional caption
  // ("Reading your plate…") leads, the dots follow. Early-return so a pending
  // bubble never picks up a timestamp or copy affordance.
  if (m.pending) {
    // role=status + aria-busy couples the visible "thinking" dots to a screen-
    // reader signal; the caption is the live phase ("Thinking…" -> "Drafting…").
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
  // A background plan adjustment is deliberately quiet here: its reason lives on
  // the affected exercise, where it is useful when the athlete starts the session.
  const applied = chatMessageApplied(meta.applied).filter((a) => chatMessageRecord((a as Record<string, unknown>).result).background !== true);
  if (applied.length) {
    const foodOpts = CairnChatClient.foodTagOpts(applied);
    extra += `<div class="bubble-meta">${applied.map((a, i) => chatAppliedTagHtml(a, foodOpts[i])).join("")}</div>`;
    extra += applied.map(chatCaptureReviewHtml).join("");
  }
  const drafts = chatMessageDrafts(meta.drafts);
  if (drafts.length) {
    // Each draft reflects its CURRENT proposal status (stamped server-side). An
    // applied one is a calm "done" note -- no more Apply button to re-trigger it.
    extra += drafts.map((d) => {
      const label = escHtml(d.summary || (d.kind === "restructure" ? "plan restructure" : "plan update"));
      if (d.status === "applied")
        return `<div class="draftbtn applied" aria-disabled="true">✓ Applied · ${label}</div>`;
      if (readonly)
        return `<div class="bubble-meta"><span class="bubble-tag">plan draft</span></div>`;
      return `<button class="draftbtn" data-apply="${escAttr(d.id)}">Apply: ${label}</button>`;
    }).join("");
  }
  // A substantial pasted lab awaits one-tap confirmation before it writes to Health
  // records (propose→apply for a big write). Each reflects its doc's current status.
  const labConfirms = chatMessageRows<ChatScreenLabConfirm>(meta.lab_confirms);
  if (labConfirms.length) {
    extra += labConfirms.map((l) => {
      const status = chatMessageString(l.status);
      if (status === "missing") return ""; // dismissed / deleted — nothing to offer
      // Anything past pending_confirm (pending/in_progress/done) means committed.
      if (status && status !== "pending_confirm")
        return `<div class="draftbtn applied" aria-disabled="true">✓ Saved to Health</div>`;
      const est = Number(l.marker_estimate) || 0;
      const label = est ? `Save ~${est} lab results to Health` : "Save lab results to Health";
      if (readonly)
        return `<div class="bubble-meta"><span class="bubble-tag">lab draft</span></div>`;
      return `<button class="draftbtn" data-confirm-lab="${escAttr(l.id)}">${escHtml(label)}</button>`;
    }).join("");
  }
  // What LANDED this turn, one calm row each with its way back (change-receipt-client.ts).
  const receiptHtml = CairnChangeReceipt.listHtml(m.receipts ?? meta.receipts, { readonly });
  extra += receiptHtml;
  extra += CairnChatClient.agentCheckHtml(meta.agent_attempts);
  const hideText = !!meta.image && (!m.content || m.content === "(photo)");
  const body = hideText ? "" : role === "assistant"
    ? CairnChatClient.captureReplyBodyHtml(m.content, applied) || `<div class="bubble-text md">${mdToHtml(m.content)}</div>`
    : `<div class="bubble-text">${escHtml(m.content)}</div>`;
  const mealOffer = role === "assistant" && !readonly && !applied.length && m.id
    ? /^Meal to log: ([^\n]{2,400})\s*$/im.exec(String(m.content ?? "").trim().split("\n").pop() ?? "")?.[1]?.trim()
    : null;
  if (mealOffer) extra += '<button type="button" class="pillbtn" data-log-meal-offer>Log this meal</button>';
  const rawPhoto = meta.image;
  const photoSrc = rawPhoto && String(rawPhoto).startsWith("/api/chat-images/")
    ? withToken(String(rawPhoto))
    : rawPhoto;
  const photo = photoSrc ? `<img class="bubble-img" alt="attached photo" loading="lazy" src="${escAttr(photoSrc)}" data-remove-on-error="1">` : "";
  const time = `<span class="bubble-time">${escHtml(chatClock(m.created_at))}</span>`;
  const canCopy = role === "assistant" && !hideText && !!m.content;
  const copyBtn = canCopy ? `<button class="bubble-copy" aria-label="Copy reply" title="Copy">${COPY_ICON}</button>` : "";
  el.innerHTML = `${copyBtn}${role === "assistant" && !cont ? CairnChatSpeaker.forTurn(applied, drafts) : ""}${photo}${body}${extra}${time}`;
  if (before) host.insertBefore(el, before);
  else host.appendChild(el);
  el.querySelectorAll<HTMLButtonElement>("[data-open-meal]").forEach(btn => btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      const note = await api(`/food-notes/${Number(btn.dataset.openMeal)}`);
      if (!note || !("id" in note) || !note.id) throw new Error("missing meal");
      if (btn.isConnected) await openFoodDetail(note);
    } catch { toast("This meal could not be opened"); }
    finally { btn.disabled = false; }
  }));
  const offerBtn = el.querySelector<HTMLButtonElement>("[data-log-meal-offer]");
  if (offerBtn && mealOffer) offerBtn.addEventListener("click", async () => {
    offerBtn.disabled = true;
    offerBtn.textContent = "Sending meal…";
    try {
      const result = await api("/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ capture: "food", message: mealOffer, request_id: "meal-offer-" + m.id }),
      });
      if (!result || !("turn" in result) || !result.turn) throw new Error("Missing food turn");
      CairnWriteInvalidation.trackTurn(result.turn);
      offerBtn.textContent = result.replayed ? "Already sent" : "Sent to food log";
      if (offerBtn.isConnected && state.tab === "chat" && !result.replayed) {
        appendMsg({ ...result.user_message });
        spawnPendingBubble(result.turn);
        chatMonitorEnsure();
      }
    } catch {
      offerBtn.disabled = false;
      offerBtn.textContent = "Retry meal log";
      toast("Couldn’t send this meal");
    }
  });
  el.querySelectorAll("[data-apply]").forEach((b) => {
    const btn = b instanceof HTMLButtonElement ? b : null;
    if (!btn) return;
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      let r: unknown = null;
      try { r = await api(`/proposals/${btn.dataset.apply || ""}/apply`, { method: "POST" }); } catch { r = null; }
      // Honest failure (shared with the Coach list via applyResultMessage): a transport
      // drop, a 400 {error}, or ok:false must NOT read as "Applied". Re-enable the button
      // so the draft stays actionable instead of settling into a false "done" note.
      const result = applyResultMessage(r);
      if (result.failed) { btn.disabled = false; toast(result.message); return; }
      const clamped = chatMessageRecord(r).clamped;
      const hasClamped = Array.isArray(clamped) && clamped.length > 0;
      toast(result.message);
      state.plan = [];
      CairnWriteInvalidation.invalidateWrite("proposal_apply"); // a chat-applied plan change makes every plan read stale
      // Settle into the same calm "done" note the message renders on reload, so a
      // just-applied draft and a long-applied one look identical.
      const label = btn.textContent?.replace(/^Apply:\s*/, "") || "";
      const done = document.createElement("div");
      done.className = "draftbtn applied";
      done.setAttribute("aria-disabled", "true");
      done.textContent = `✓ Applied · ${label}`;
      btn.replaceWith(done);
      // A code guardrail nudged a load to a safe step -- show the honest hairline note
      // inline under the bubble's actions (it persists exactly here on this turn).
      if (hasClamped) done.insertAdjacentHTML("afterend", clampNoteHtml(clamped));
    });
  });
  if (receiptHtml && !readonly) CairnChangeReceipt.mount(el);
  el.querySelectorAll("[data-agent-check]").forEach((b) => {
    const btn = b instanceof HTMLButtonElement ? b : null;
    if (btn) btn.addEventListener("click", openAgentSettings);
  });
  // One-tap confirm for a pasted lab draft: commit it to Health records (nothing wrote
  // before this). Mirrors the plan-draft apply flow — honest failure re-enables the button.
  el.querySelectorAll("[data-confirm-lab]").forEach((b) => {
    const btn = b instanceof HTMLButtonElement ? b : null;
    if (!btn) return;
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      let r: unknown = null;
      try { r = await api(`/health-docs/${btn.dataset.confirmLab || ""}/confirm`, { method: "POST" }); } catch { r = null; }
      const rec = chatMessageRecord(r);
      if (!r || rec.error || rec.ok === false) { btn.disabled = false; toast("Couldn't save — try again"); return; }
      toast("Saved to Health");
      const done = document.createElement("div");
      done.className = "draftbtn applied";
      done.setAttribute("aria-disabled", "true");
      done.textContent = "✓ Saved to Health";
      btn.replaceWith(done);
    });
  });
  if (canCopy) {
    el.querySelector(".bubble-copy")?.addEventListener("click", () => copyText(m.content));
    attachLongPressCopy(el, m.content);
  }
  // Resume the enrichment watch for any still-filling capture chip — on a live turn,
  // a reload, or a tab-switch re-render. The read-only history overlay never arms it
  // (its notes have long settled). pollEnrichment's stale guard tears it down.
  if (!readonly && applied.length) armCaptureFoodWatches(applied);
  // An amendment ("oh and 40 g of avocado") reprints THAT meal's chip + review, live turn only.
  for (const a of !readonly && !noScroll ? applied : []) {
    const amended = CairnChatClient.amendedFoodRow(a);
    if (amended) applyCaptureFoodRow(amended.id, amended.row);
  }
  if (!noScroll && log && stickBottom && (!before || before === host.lastElementChild)) log.scrollTop = log.scrollHeight;
  return el;
}

Object.assign(globalThis, {
  appendMsg,
  chatDayISO: chatMessageDayISO,
  chatDivider,
});

if (typeof window !== "undefined") {
  Object.assign(window, {
    appendMsg,
    chatDayISO: chatMessageDayISO,
    chatDivider,
  });
}
