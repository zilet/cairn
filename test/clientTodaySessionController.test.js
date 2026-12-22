import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function decodeAttr(value) {
  return String(value || "")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeAttr(value) {
  return escapeHtml(value).replaceAll('"', "&quot;");
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

async function flushAsync() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

// Local-date (not UTC) days-ago ISO string, matching date-utils.js's localISO() convention —
// keeps humanDate() assertions stable regardless of when the suite actually runs.
function isoDaysAgo(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

class FakeClassList {
  constructor(owner) {
    this.owner = owner;
    this.names = new Set(String(owner.className || "").split(/\s+/).filter(Boolean));
  }

  add(...names) {
    for (const name of names) if (name) this.names.add(name);
    this.sync();
  }

  remove(...names) {
    for (const name of names) this.names.delete(name);
    this.sync();
  }

  contains(name) {
    return this.names.has(name);
  }

  toggle(name, on) {
    if (on) this.names.add(name);
    else this.names.delete(name);
    this.sync();
  }

  sync() {
    this.owner.className = [...this.names].join(" ");
  }
}

class FakeElement {
  constructor(tag = "div", attrs = {}) {
    this.tag = tag;
    this.id = attrs.id || "";
    this.className = attrs.className || "";
    this.dataset = { ...(attrs.dataset || {}) };
    this.value = attrs.value || "";
    this.textContent = attrs.textContent || "";
    this.hidden = false;
    this.open = false;
    this.disabled = false;
    this.children = [];
    this.parentElement = null;
    this.parentNode = null;
    this.listeners = new Map();
    this.classList = new FakeClassList(this);
    this._innerHTML = "";
    this.focusCount = 0;
    this.scrollCount = 0;
    this.removed = false;
  }

  get isConnected() {
    return Boolean(this.parentElement);
  }

  get nextElementSibling() {
    if (!this.parentElement) return null;
    const index = this.parentElement.children.indexOf(this);
    return index >= 0 ? this.parentElement.children[index + 1] || null : null;
  }

  set innerHTML(value) {
    this._innerHTML = String(value || "");
    this.children = [];
    if (this._innerHTML.includes('id="feedbackOpen"')) {
      this.appendChild(new FakeElement("button", { id: "feedbackOpen" }));
    }
    if (this._innerHTML.includes("feedback-form")) {
      this.appendChild(new FakeElement("button", { className: "feel-dot", dataset: { feel: "soreness", val: "1" } }));
      this.appendChild(new FakeElement("button", { className: "feel-dot", dataset: { feel: "soreness", val: "2" } }));
      this.appendChild(new FakeElement("button", { className: "feel-dot", dataset: { feel: "performance", val: "1" } }));
      this.appendChild(new FakeElement("button", { id: "feedbackDismiss" }));
    }
    if (this._innerHTML.includes('id="feedbackEdit"')) {
      this.appendChild(new FakeElement("button", { id: "feedbackEdit" }));
    }
    if (this._innerHTML.includes("data-movement-area")) {
      this.appendChild(new FakeElement("input", { dataset: { movementArea: "" } }));
    }
    for (const match of this._innerHTML.matchAll(/<button[^>]*data-movement-outcome="([^"]+)"[^>]*>/g)) {
      const tag = match[0];
      this.appendChild(new FakeElement("button", {
        dataset: {
          movementOutcome: match[1],
          ...(tag.match(/data-symptom-id="([^"]+)"/)?.[1]
            ? { symptomId: tag.match(/data-symptom-id="([^"]+)"/)[1] }
            : {}),
          ...(tag.match(/data-symptom-area="([^"]+)"/)?.[1]
            ? { symptomArea: decodeAttr(tag.match(/data-symptom-area="([^"]+)"/)[1]) }
            : {}),
        },
      }));
    }
    for (const key of ["movement-ease", "movement-stop", "movement-skip", "movement-alternatives"]) {
      if (this._innerHTML.includes(`data-${key}`)) {
        const dataKey = key.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
        this.appendChild(new FakeElement("button", { dataset: { [dataKey]: "" } }));
      }
    }
    if (this._innerHTML.includes("data-movement-show")) {
      this.appendChild(new FakeElement("button", { dataset: { movementShow: "" } }));
    }
    for (const match of this._innerHTML.matchAll(/<button[^>]*data-movement-alternative="([^"]+)"[^>]*>/g)) {
      this.appendChild(new FakeElement("button", {
        dataset: { movementAlternative: decodeAttr(match[1]) },
      }));
    }
  }

  get innerHTML() {
    return this._innerHTML;
  }

  appendChild(child) {
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child, ref) {
    child.parentElement = this;
    child.parentNode = this;
    const index = this.children.indexOf(ref);
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    return child;
  }

  remove() {
    this.removed = true;
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
    this.parentNode = null;
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }

  dispatch(type, event = {}) {
    for (const handler of this.listeners.get(type) || []) {
      handler({
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {},
        ...event,
      });
    }
  }

  dispatchEvent(event) {
    this.dispatch(event.type, event);
    return true;
  }

  click() {
    this.dispatch("click");
  }

  focus() {
    this.focusCount += 1;
  }

  scrollIntoView() {
    this.scrollCount += 1;
  }

  hasAttribute(name) {
    if (!name.startsWith("data-")) return false;
    const key = name.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
    return Object.hasOwn(this.dataset, key);
  }

  setAttribute(name, value) {
    if (!name.startsWith("data-")) return;
    const key = name.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
    this.dataset[key] = String(value);
  }

  removeAttribute(name) {
    if (!name.startsWith("data-")) return;
    const key = name.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
    delete this.dataset[key];
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parentElement;
    }
    return null;
  }

  matches(selector) {
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    if (selector === ".ex .logrow") return this.classList.contains("logrow") && this.parentElement?.classList.contains("ex");
    if (selector === ".ex[data-card]") return this.classList.contains("ex") && Object.hasOwn(this.dataset, "card");
    if (selector === ".ex [data-prog]") {
      return Object.hasOwn(this.dataset, "prog") && Boolean(this.parentElement?.classList.contains("ex"));
    }
    if (selector === ".logrow input") return this.tag === "input" && Boolean(this.parentElement?.classList.contains("logrow"));
    if (selector === "input") return this.tag === "input";
    if (selector === "[data-logged] .chip") return this.classList.contains("chip") && Object.hasOwn(this.parentElement?.dataset || {}, "logged");
    if (selector === ".ex [data-logged] .chip") return this.classList.contains("chip") &&
      Object.hasOwn(this.parentElement?.dataset || {}, "logged") &&
      Boolean(this.parentElement?.parentElement?.classList.contains("ex"));
    if (selector === ".feel-dot[data-feel=\"soreness\"]") return this.classList.contains("feel-dot") && this.dataset.feel === "soreness";
    if (selector === ".in-w, .in-dur, .in-r") {
      return this.classList.contains("in-w") || this.classList.contains("in-dur") || this.classList.contains("in-r");
    }
    const classAndData = selector.match(/^\.([a-zA-Z0-9_-]+)\[data-([a-z0-9-]+)="([^"]*)"\]$/i);
    if (classAndData) {
      const key = classAndData[2].replace(/-([a-z])/g, (_, char) => char.toUpperCase());
      return this.classList.contains(classAndData[1]) && String(this.dataset[key] ?? "") === classAndData[3];
    }
    if (selector.startsWith(".")) return this.classList.contains(selector.slice(1));
    if (selector === ".ex") return this.classList.contains("ex");
    if (selector === ".ex-skip") return this.classList.contains("ex-skip");
    if (selector === ".addex") return this.classList.contains("addex");
    if (selector === ".plansurface") return this.classList.contains("plansurface");
    if (selector === ".skipline-names") return this.classList.contains("skipline-names");
    if (selector === ".chip") return this.classList.contains("chip");
    if (selector === ".feel-dot") return this.classList.contains("feel-dot");
    if (selector === "[data-logged]") return Object.hasOwn(this.dataset, "logged");
    if (selector === "[data-prog]") return Object.hasOwn(this.dataset, "prog");
    if (selector === "[data-finishstat]") return Object.hasOwn(this.dataset, "finishstat");
    if (selector === "[data-del]") return Object.hasOwn(this.dataset, "del");
    if (selector === "[data-unskip]") return Object.hasOwn(this.dataset, "unskip");
    const dataOnly = selector.match(/^\[data-([a-z0-9-]+)\]$/i);
    if (dataOnly) {
      const key = dataOnly[1].replace(/-([a-z])/g, (_, char) => char.toUpperCase());
      return Object.hasOwn(this.dataset, key);
    }
    return false;
  }

  querySelector(selector) {
    if (this.matches(selector)) return this;
    for (const child of this.children) {
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }

  querySelectorAll(selector) {
    const out = [];
    if (this.matches(selector)) out.push(this);
    for (const child of this.children) out.push(...child.querySelectorAll(selector));
    return out;
  }
}

class FakeTemplate {
  constructor() {
    this.content = { firstElementChild: null };
  }

  set innerHTML(value) {
    const html = String(value || "");
    if (html.includes("data-repeat-line")) {
      const line = new FakeElement("div", {
        className: "ex-reaction ex-repeat",
        dataset: { repeatLine: "" },
        textContent: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
      });
      line.appendChild(new FakeElement("button", { dataset: { repeatRemove: "" } }));
      line.appendChild(new FakeElement("button", { dataset: { repeatKeep: "" } }));
      this.content.firstElementChild = line;
      return;
    }
    if (html.includes("data-unskip")) {
      this.content.firstElementChild = new FakeElement("button", {
        className: "skip-name",
        dataset: { unskip: html.match(/data-unskip="([^"]*)"/)?.[1] || "" },
        textContent: html.replace(/<[^>]+>/g, ""),
      });
      return;
    }
    const chip = new FakeElement("span", {
      className: "chip",
      dataset: { set: html.match(/data-set="([^"]*)"/)?.[1] || "" },
      textContent: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
    });
    const del = new FakeElement("button", {
      className: "chip-x",
      dataset: { del: html.match(/data-del="([^"]*)"/)?.[1] || "" },
    });
    chip.appendChild(del);
    this.content.firstElementChild = chip;
  }
}

function loadController({ apiImpl, contextOverrides } = {}) {
  const requests = [];
  const invalidations = [];
  const toasts = [];
  const outbox = [];
  const renders = [];
  const rxRefreshes = [];
  const transitions = [];
  const starts = [];
  const stops = [];
  const cachedWrites = [];
  const collapses = [];
  const expands = [];
  let mutationSeq = 0;
  const context = {
    Element: FakeElement,
    HTMLElement: FakeElement,
    Object,
    Promise,
    String,
    Number,
    JSON,
    decodeURIComponent,
    encodeURIComponent,
    escHtml: escapeHtml,
    escAttr: escapeAttr,
    window: null,
    globalThis: null,
    navigator: {},
    outboxEnqueue: (kind, path, body, options) => {
      const item = {
        kind,
        path,
        body,
        ...(options?.method === "DELETE" ? { method: "DELETE" } : {}),
        ...(options?.dependsOn ? { depends_on: options.dependsOn } : {}),
        ...(options?.groupId ? { group_id: options.groupId } : {}),
      };
      outbox.push(item);
      return item;
    },
    document: {
      createElement: (tag) => tag === "template" ? new FakeTemplate() : new FakeElement(tag),
      // Set by the draft-rescue case; absent activeElement means "nothing focused",
      // which is what every other case wants.
      activeElement: null,
    },
    // Delayed timers (the 400ms log re-arm) stay pending unless a case fires them.
    // Zero-delay / omitted-ms callbacks still run inline, matching the old harness.
    setTimeout: (fn, ms) => {
      if (typeof ms === "number" && ms > 0) return 0;
      fn();
      return 0;
    },
    clearTimeout: () => {},
    CairnOutbox: { list: () => outbox },
  };
  context.window = context;
  context.globalThis = context;
  context.runSessionMutation = async (input, send) => {
    const identity = input.identity || {};
    const groupId = identity.sessionId != null
      ? `session:${identity.sessionId}`
      : identity.dailySessionId != null
        ? `daily:${identity.dailySessionId}`
        : `date:${input.date}`;
    const idempotencyKey = `test-mutation-${++mutationSeq}`;
    const blocked = (prerequisite) => ({
      status: "blocked",
      reason: prerequisite.reason || "phantom",
      prerequisiteId: prerequisite.id || null,
      groupId,
    });
    let prerequisite = context.outboxSessionPrerequisite?.(input.date) || { status: "none", id: null };
    if (prerequisite.status === "blocked") return blocked(prerequisite);
    const queue = async (dependsOn) => {
      const item = await context.outboxEnqueue(input.kind, input.path, input.body, {
        dependsOn,
        groupId,
        method: input.method,
      });
      return item ? { status: "queued", item, groupId } : { status: "storage_error", groupId };
    };
    if (prerequisite.status === "ready") return queue(prerequisite.id);
    if (outbox.some((item) => item.group_id === groupId)) return queue(null);
    try {
      return { status: "sent", value: await send(idempotencyKey), groupId };
    } catch (error) {
      const classify = context.CairnApiCache?.isTransientApiFailure;
      if (typeof classify === "function" && !classify(error)) return { status: "failed", error, groupId };
      prerequisite = context.outboxSessionPrerequisite?.(input.date) || { status: "none", id: null };
      if (prerequisite.status === "blocked") return blocked(prerequisite);
      return queue(prerequisite.status === "ready" ? prerequisite.id : null);
    }
  };
  // Opt-in host globals a case needs (AbortController + a capturing setTimeout for
  // the finish-timeout path, a fake localStorage for the notes draft). Omitted by
  // default so existing cases run exactly as before (no AbortController → the finish
  // timeout logic self-skips; no localStorage → the draft helpers no-op).
  if (contextOverrides) Object.assign(context, contextOverrides);
  vm.runInNewContext(readFileSync(join(root, "public/js/date-utils.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/ui-format.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/today-session-feedback-client.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/today-session-skip-place-client.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/today-session-skip-client.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/today-session-set-model.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/today-session-set-reaction-client.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/session-entry-client.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/session-set-ledger.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/today-session-stopwatch.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/today-session-progress-client.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/today-session-set-actions.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/today-session-controller.js"), "utf8"), context);

  const rootEl = new FakeElement("section");
  const deps = {
    root: rootEl,
    state: { tab: "today", logDate: "2026-06-30", brief: { headline: "cached" }, pendingOffPlan: {} },
    api: async (path, opts) => {
      requests.push({ path, opts });
      if (apiImpl) return apiImpl(path, opts);
      if (path === "/sets" && opts?.method === "POST") return { ok: true, id: 10, set_number: 1, weight: 20, reps: 8, rir: 2 };
      if (path === "/sessions/skip" && opts?.method === "POST") return { ok: true };
      if (path.includes("/feedback")) return { soreness: 2, performance: null, joint_pain: "" };
      return { ok: true };
    },
    storeCached: (key, data) => cachedWrites.push({ key, data }),
    invalidate: (key) => invalidations.push(key),
    invalidateTodayProgression: () => invalidations.push("progression"),
    scheduleRxRefresh: () => rxRefreshes.push(true),
    renderToday: (opts) => renders.push(opts || {}),
    activateTab: (tab) => { deps.state.tab = tab; },
    withViewTransition: (fn) => {
      transitions.push(true);
      return fn();
    },
    viewEnter: () => transitions.push("enter"),
    reducedMotion: () => true,
    startRest: () => starts.push(true),
    stopRest: () => stops.push(true),
    toast: (message, options) => toasts.push({ message, options }),
    parseDur: (value) => Number(value) || null,
    fmtDur: (seconds) => `${seconds}s`,
    collapseEl: (el, done) => {
      collapses.push(el);
      if (done) done();
    },
    expandEl: (el) => expands.push(el),
    localISO: () => "2026-06-30",
    sessionStatus: {
      feedbackDoneHtml: (session) => session?.soreness != null ? `<div><button id="feedbackEdit"></button></div>` : "",
      feedbackFormHtml: () => `<div class="feedback-form"><button class="feel-dot" data-feel="soreness" data-val="1"></button><button class="feel-dot" data-feel="soreness" data-val="2"></button><button id="feedbackDismiss"></button></div>`,
      feedbackOpenHtml: () => `<button id="feedbackOpen"></button>`,
      hasFeedback: (session) => session?.soreness != null,
      // Mirrors todaySetChipHtml: a row with no id yet renders an EMPTY id, which
      // is what keeps a pending chip's × inert until the server answers.
      setChipHtml: (set) => `<span class="chip" data-set="${set.id ?? ""}">#${set.set_number} ${set.weight} <span>×</span> ${set.reps}<button data-del="${set.id ?? ""}"></button></span>`,
      skipLineHtml: () => "",
      skipNameHtml: (name) => `<button data-unskip="${encodeURIComponent(String(name))}">${name}</button>`,
    },
  };

  return {
    context,
    controller: context.CairnTodaySessionController,
    feedback: context.CairnTodaySessionFeedback,
    setModel: context.CairnTodaySessionSetModel,
    setActions: context.CairnTodaySessionSetActions,
    rootEl,
    deps,
    requests,
    invalidations,
    outbox,
    toasts,
    renders,
    rxRefreshes,
    starts,
    stops,
    cachedWrites,
    collapses,
    expands,
    transitions,
  };
}

function addLoggingCard(rootEl, name = "Push-up") {
  const card = rootEl.appendChild(new FakeElement("article", { className: "ex", dataset: { card: name } }));
  const row = card.appendChild(new FakeElement("div", {
    className: "logrow",
    dataset: { ex: encodeURIComponent(name), day: "1", mode: "reps" },
  }));
  row.appendChild(new FakeElement("input", { className: "in-w", value: "20" }));
  row.appendChild(new FakeElement("input", { className: "in-r", value: "8" }));
  row.appendChild(new FakeElement("input", { className: "in-rir", value: "2" }));
  const button = row.appendChild(new FakeElement("button", { className: "logbtn" }));
  const logged = card.appendChild(new FakeElement("div", { dataset: { logged: "" } }));
  card.appendChild(new FakeElement("div", { dataset: { prog: "" }, textContent: "0 / 3 sets" }));
  card.appendChild(new FakeElement("button", { className: "ex-skip", dataset: { skip: encodeURIComponent("Push-up") } }));
  rootEl.appendChild(new FakeElement("div", { dataset: { finishstat: "" } }));
  return { card, row, button, logged };
}

function addTimedLoggingCard(rootEl, duration = "90") {
  const card = rootEl.appendChild(new FakeElement("article", { className: "ex", dataset: { card: "Plank" } }));
  const row = card.appendChild(new FakeElement("div", {
    className: "logrow",
    dataset: { ex: encodeURIComponent("Plank"), day: "1", mode: "timed" },
  }));
  const durationEl = row.appendChild(new FakeElement("input", { className: "in-dur", value: duration }));
  const timer = row.appendChild(new FakeElement("button", { className: "timerbtn", dataset: { stopwatchState: "idle" }, textContent: "Start" }));
  const button = row.appendChild(new FakeElement("button", { className: "logbtn" }));
  const logged = card.appendChild(new FakeElement("div", { dataset: { logged: "" } }));
  card.appendChild(new FakeElement("div", { dataset: { prog: "" }, textContent: "0 / 3 sets" }));
  rootEl.appendChild(new FakeElement("div", { dataset: { finishstat: "" } }));
  return { card, row, durationEl, timer, button, logged };
}

// The per-card movement check, its stop markers and its alternatives flow are gone
// with the rest of the pain mini-UIs. A card asks for a set, nothing else; what the
// athlete wants to say about how it felt goes in words the extraction lane reads.
// trainingSymptomSurfaces.test.js asserts the markup and the fetches are absent.

test("timed logging stopwatch starts from zero, uses an absolute clock, resumes, pauses for log, and cleans detached rows", async () => {
  let now = 100_000;
  let timerId = 0;
  const intervals = new Map();
  function FakeDate(...args) {
    return new Date(...(args.length ? args : [now]));
  }
  FakeDate.now = () => now;
  const harness = loadController({
    contextOverrides: {
      Date: FakeDate,
      Event: class FakeEvent {
        constructor(type, options = {}) {
          this.type = type;
          this.bubbles = Boolean(options.bubbles);
        }
      },
      setInterval: (fn) => {
        const id = ++timerId;
        intervals.set(id, fn);
        return id;
      },
      clearInterval: (id) => intervals.delete(id),
    },
    apiImpl: async (path, opts) => {
      if (path === "/sets" && opts?.method === "POST") return { ok: true, id: 12, set_number: 1, duration_sec: 6 };
      return { ok: true };
    },
  });
  const { row, durationEl, timer, button } = addTimedLoggingCard(harness.rootEl);
  harness.deps.parseDur = (value) => Number(String(value).replace(/s$/, "")) || null;
  harness.controller.wireLogRow(row, harness.deps);

  timer.click();
  assert.equal(durationEl.value, "0s");
  assert.equal(timer.textContent, "Stop");
  assert.equal(timer.ariaLabel, "Stop Plank stopwatch");
  assert.equal(timer.ariaPressed, "true");
  now += 3_700;
  [...intervals.values()].forEach((tick) => tick());
  assert.equal(durationEl.value, "3s", "elapsed comes from the clock, not tick count");

  timer.click();
  assert.equal(timer.textContent, "Resume");
  now += 20_000;
  assert.equal(durationEl.value, "3s", "a paused stopwatch does not advance");
  timer.click();
  now += 2_300;
  [...intervals.values()].forEach((tick) => tick());
  assert.equal(durationEl.value, "6s", "resume retains the prior fractional second");

  now += 1_100;
  button.click();
  await flushAsync();
  assert.equal(JSON.parse(harness.requests[0].opts.body).duration_sec, 7, "logging preserves accumulated milliseconds before payload parsing");
  assert.equal(timer.textContent, "Start");
  assert.equal(timer.dataset.stopwatchState, "idle");
  assert.equal(timer.ariaPressed, "false");
  assert.equal(intervals.size, 0, "successful logging resets the stopwatch interval");

  timer.click();
  assert.equal(intervals.size, 1);
  row.remove();
  [...intervals.values()].forEach((tick) => tick());
  assert.equal(intervals.size, 0, "a detached row clears its own interval");
});

test("timed stopwatch updates the last-time line and only lets one timed row run", () => {
  let now = 200_000;
  let timerId = 0;
  const intervals = new Map();
  function FakeDate(...args) {
    return new Date(...(args.length ? args : [now]));
  }
  FakeDate.now = () => now;
  const harness = loadController({
    contextOverrides: {
      Date: FakeDate,
      Event: class FakeEvent {
        constructor(type, options = {}) { this.type = type; this.bubbles = Boolean(options.bubbles); }
      },
      setInterval: (fn) => { const id = ++timerId; intervals.set(id, fn); return id; },
      clearInterval: (id) => intervals.delete(id),
    },
  });
  const first = addTimedLoggingCard(harness.rootEl);
  const second = addTimedLoggingCard(harness.rootEl);
  harness.deps.parseDur = (value) => Number(String(value).replace(/s$/, "")) || null;
  const line = addLastSetLine(first.card, "Last time: 0:05 · last week");
  harness.setModel.wireLastSetLine(first.row, { duration_sec: 5, date: "2026-06-30" }, harness.deps);
  harness.controller.wireLogRow(first.row, harness.deps);
  harness.controller.wireLogRow(second.row, harness.deps);

  first.timer.click();
  now += 6_100;
  [...intervals.values()].forEach((tick) => tick());
  assert.equal(line.textContent, "That beats last time", "stopwatch display changes notify the existing last-set listener");

  second.timer.click();
  assert.equal(first.timer.textContent, "Resume", "starting a second hold pauses the first");
  assert.equal(first.durationEl.value, "6s");
  assert.equal(second.timer.textContent, "Stop");
  assert.equal(harness.stops.length, 2, "each newly started hold stops the rest countdown");
});

test("a queued timed log keeps its chip and frees the stopwatch for the next hold", async () => {
  let now = 300_000;
  let timerId = 0;
  const intervals = new Map();
  function FakeDate(...args) {
    return new Date(...(args.length ? args : [now]));
  }
  FakeDate.now = () => now;
  const harness = loadController({
    apiImpl: async () => { throw new Error("offline"); },
    contextOverrides: {
      Date: FakeDate,
      Event: class FakeEvent {
        constructor(type, options = {}) { this.type = type; this.bubbles = Boolean(options.bubbles); }
      },
      CairnApiCache: { isTransientApiFailure: () => true },
      setInterval: (fn) => { const id = ++timerId; intervals.set(id, fn); return id; },
      clearInterval: (id) => intervals.delete(id),
    },
  });
  const { row, durationEl, timer, button, logged } = addTimedLoggingCard(harness.rootEl);
  harness.deps.parseDur = (value) => Number(String(value).replace(/s$/, "")) || null;
  harness.controller.wireLogRow(row, harness.deps);

  timer.click();
  now += 3_200;
  [...intervals.values()].forEach((tick) => tick());
  button.click();
  await flushAsync();
  // The hold is durably queued AND on the card, so the row is free for the next
  // one — there is nothing left to resume, and nothing was lost.
  assert.equal(harness.outbox.length, 1);
  assert.equal(logged.children.length, 1);
  assert.equal(logged.children[0].dataset.pending, "1", "the chip stays marked pending until the outbox replays it");
  assert.equal(durationEl.value, "3s");
  assert.equal(timer.textContent, "Start");

  timer.click();
  now += 2_100;
  [...intervals.values()].forEach((tick) => tick());
  assert.equal(durationEl.value, "2s", "the next hold starts from zero");
});

function addLastSetLine(card, text) {
  return card.appendChild(new FakeElement("div", { className: "ex-lastset", textContent: text }));
}

test("Today session controller logs a set optimistically and wires delete once the id lands", async () => {
  const harness = loadController();
  const { card, row, button, logged } = addLoggingCard(harness.rootEl);

  harness.controller.wireLogRow(row, harness.deps);

  assert.equal(logged.children.length, 0);
  button.click();
  await flushAsync();

  assert.equal(harness.requests[0].path, "/sets");
  assert.equal(JSON.parse(harness.requests[0].opts.body).exercise, "Push-up");
  assert.equal(logged.children.length, 1);
  assert.equal(card.querySelector(".ex-skip"), null);
  // Dropped on the tap, and the day's session copies dropped again once the row exists.
  assert.deepEqual(harness.invalidations, ["today:aggregate:2026-06-30", "today:session:2026-06-30", "stats", "history:sessions", "progress:volume", "progress:volume-balance", "progress:1rm:", "progression", "today:aggregate:2026-06-30", "today:session:2026-06-30"]);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), ["Set logged"]);
  assert.equal(harness.starts.length, 1);
  assert.equal(harness.rxRefreshes.length, 1);

  logged.querySelector("[data-del]").click();
  await flushAsync();

  assert.equal(harness.requests[1].path, "/sets/10");
  assert.equal(harness.requests[1].opts.method, "DELETE");
  // Optimistic delete: the chip is removed locally and NO full renderToday fires.
  assert.equal(logged.children.length, 0);
  assert.equal(harness.renders.length, 0);
});

test("Today session controller rolls back an optimistic set delete when the DELETE fails", async () => {
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sets" && opts?.method === "POST") return { ok: true, id: 10, set_number: 1, weight: 20, reps: 8, rir: 2 };
      if (opts?.method === "DELETE") throw new Error("offline");
      return { ok: true };
    },
  });
  const { row, button, logged } = addLoggingCard(harness.rootEl);

  harness.controller.wireLogRow(row, harness.deps);
  button.click();
  await flushAsync();
  assert.equal(logged.children.length, 1);

  logged.querySelector("[data-del]").click();
  await flushAsync();

  // The DELETE was attempted, then rolled back — the chip is put back and a calm
  // toast fires, with no full renderToday.
  assert.equal(harness.requests.at(-1).path, "/sets/10");
  assert.equal(harness.requests.at(-1).opts.method, "DELETE");
  assert.equal(logged.children.length, 1);
  assert.equal(harness.renders.length, 0);
  assert.equal(harness.toasts.at(-1).message, "Couldn't remove that — try again.");
});

test("Today session controller rolls the card back when the set POST is refused", async () => {
  const harness = loadController({ apiImpl: async () => ({ ok: false, error: "bad set" }) });
  const { card, row, button, logged } = addLoggingCard(harness.rootEl);

  harness.controller.wireLogRow(row, harness.deps);
  button.click();
  await flushAsync();

  // The chip was painted, then removed again — along with everything it implied:
  // the card's progress is re-tallied and the skip ✕ it retired comes back.
  assert.equal(logged.children.length, 0);
  assert.ok(card.querySelector(".ex-skip"), "the skip control is restored with the card");
  assert.equal(card.querySelector("[data-prog]").innerHTML, "0 / 3 <span>sets</span>");
  // The optimistic pass already dropped the set-truth caches; a refused write just
  // means the next read re-fetches, which is harmless and still correct.
  assert.deepEqual(harness.invalidations, ["today:aggregate:2026-06-30", "today:session:2026-06-30", "stats", "history:sessions", "progress:volume", "progress:volume-balance", "progress:1rm:", "progression"]);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), ["bad set"]);
  assert.equal(button.disabled, false);
  assert.equal(harness.starts.length, 1);
  assert.equal(harness.stops.length, 1, "a refused write stops the optimistic rest");
});

test("Today session controller shows the set chip before the POST resolves", async () => {
  let resolveSet;
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sets" && opts?.method === "POST") return new Promise((resolve) => { resolveSet = resolve; });
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  const { card, row, button, logged } = addLoggingCard(harness.rootEl);
  harness.controller.wireLogRow(row, harness.deps);

  button.click();
  await flushAsync();

  // Nothing here has waited on the network: the set is on the card, the card's
  // progress moved and rest is running. The button stays disabled until the
  // mutation resolves or the 400ms re-arm window, so a double-tap cannot write twice.
  assert.equal(logged.children.length, 1, "the chip is painted while the POST is still in flight");
  assert.equal(logged.children[0].dataset.pending, "1");
  assert.equal(logged.children[0].dataset.set, "", "no server id yet");
  assert.equal(card.querySelector("[data-prog]").innerHTML, "1 / 3 <span>sets</span>");
  assert.equal(button.disabled, true);
  assert.equal(harness.starts.length, 1);
  // The pending chip's × is inert — there is no row to delete yet.
  logged.querySelector("[data-del]").click();
  await flushAsync();
  assert.equal(harness.requests.length, 1, "no DELETE is attempted against a set with no id");

  resolveSet({ ok: true, id: 10, session_id: 94, date: "2026-06-30", set_number: 1, weight: 20, reps: 8, rir: 2 });
  await flushAsync();

  assert.equal(logged.children[0].dataset.pending, undefined, "the chip settles once the server answers");
  assert.equal(logged.children[0].dataset.set, "10");
  assert.equal(logged.querySelector("[data-del]").dataset.del, "10");
});

test("Today session controller does not poison the outbox on a permanent set rejection", async () => {
  const permanent = new Error("validation");
  const harness = loadController({
    apiImpl: async () => { throw permanent; },
    contextOverrides: { CairnApiCache: { isTransientApiFailure: (error) => error !== permanent } },
  });
  const { row, button, logged } = addLoggingCard(harness.rootEl);

  harness.controller.wireLogRow(row, harness.deps);
  button.click();
  await flushAsync();

  assert.equal(harness.outbox.length, 0);
  assert.equal(logged.children.length, 0);
  assert.equal(row.querySelector(".in-w").value, "20", "typed set values remain available to correct");
  assert.equal(row.querySelector(".in-r").value, "8");
  assert.equal(button.disabled, false);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), ["Couldn't log that set."]);
  assert.equal(harness.starts.length, 1);
  assert.equal(harness.stops.length, 1, "a failed write stops the optimistic rest");
});

test("offline set logging carries the current staged prepare dependency", async () => {
  const harness = loadController({
    apiImpl: async () => { throw new Error("offline"); },
    contextOverrides: {
      outboxSessionPrerequisite: () => ({ status: "ready", id: "prepare-local-1" }),
    },
  });
  const { row, button } = addLoggingCard(harness.rootEl);

  harness.controller.wireLogRow(row, harness.deps);
  button.click();
  await flushAsync();

  assert.deepEqual(plain(harness.outbox), [{
    kind: "set",
    path: "/sets",
    body: { exercise: "Push-up", weight: 20, reps: 8, rir: 2, day_number: 1, date: "2026-06-30" },
    depends_on: "prepare-local-1",
    group_id: "date:2026-06-30",
  }]);
  assert.equal(harness.starts.length, 1);
  assert.equal(harness.stops.length, 0, "a queued write keeps the rest — the set is durably held");
});

test("a reloaded staged session queues its new set behind reconciliation before any direct POST", async () => {
  const harness = loadController({
    apiImpl: async () => { throw new Error("direct set POST must not run before reconciliation"); },
    contextOverrides: {
      outboxSessionPrerequisite: () => ({ status: "ready", id: "prepare-reload-1" }),
    },
  });
  const { row, button } = addLoggingCard(harness.rootEl);

  harness.controller.wireLogRow(row, harness.deps);
  button.click();
  await flushAsync();

  assert.deepEqual(harness.requests, []);
  assert.deepEqual(plain(harness.outbox), [{
    kind: "set",
    path: "/sets",
    body: { exercise: "Push-up", weight: 20, reps: 8, rir: 2, day_number: 1, date: "2026-06-30" },
    depends_on: "prepare-reload-1",
    group_id: "date:2026-06-30",
  }]);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), ["Set saved — reconciling this session"]);
  assert.equal(harness.starts.length, 1);
  assert.equal(harness.stops.length, 0, "a queued write keeps the rest — the set is durably held");
});

test("a finish tapped while its session still waits in the queue is held behind it, by day", async () => {
  const harness = loadController({
    apiImpl: async () => { throw new Error("no direct finish"); },
    contextOverrides: {
      outboxSessionPrerequisite: () => ({ status: "ready", id: "prepare-local-1" }),
      CairnOutboxReplay: { WAITING_SESSION: "waiting", replayPath: () => assert.fail("only on replay") },
    },
  });
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));
  harness.controller.wireSessionSurface({ session: null, lastSets: {}, hasLoggedSets: true }, harness.deps);
  finish.click();
  await flushAsync();
  assert.deepEqual(harness.requests, []);
  assert.deepEqual(plain(harness.outbox).map((item) => [item.kind, item.path, item.depends_on]), [["finish", "/sessions/waiting/finish", "prepare-local-1"]]);
});

test("cross-tab prepare barriers prevent a direct finish POST in every shared queue state", async () => {
  for (const state of ["pending", "prepared", "needs_attention"]) {
    const prerequisite = () => ({ status: "blocked", id: `prepare-${state}`, reason: "other_tab" });
    const finishHarness = loadController({
      apiImpl: async () => { throw new Error("direct finish POST must stay blocked"); },
      contextOverrides: { outboxSessionPrerequisite: prerequisite },
    });
    const surface = finishHarness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
    surface.appendChild(new FakeElement("input", { id: "sessNotes", value: "saved note" }));
    const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));
    finishHarness.controller.wireSessionSurface({
      session: { id: 44, date: "2026-06-30", sets: [{ exercise: "Push-up" }] },
      hasLoggedSets: true,
    }, finishHarness.deps);
    finish.click();
    await flushAsync();

    assert.deepEqual(finishHarness.requests, [], `${state} finish barrier made no direct request`);
    assert.deepEqual(finishHarness.outbox, []);
    assert.deepEqual(finishHarness.toasts.map((toast) => toast.message), [
      "This session is being prepared in another tab or view — refresh before finishing.",
    ]);
  }
});

test("focused Session finishes with the real ID created by its first set without rewiring", async () => {
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sets" && opts?.method === "POST") {
        return { id: 10, session_id: 88, set_number: 1, weight: 20, reps: 8, rir: 2 };
      }
      if (path === "/sessions/88/finish" && opts?.method === "POST") {
        return {
          id: 88,
          date: "2026-06-30",
          finished_at: "2026-06-30T15:00:00Z",
          sets: [{ exercise: "Push-up", weight: 20, reps: 8 }],
          summary: { sets: 1, tonnage: 160 },
        };
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  harness.deps.state.tab = "session";
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  surface.appendChild(new FakeElement("textarea", { id: "sessNotes", value: "focused session" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));
  const { button } = addLoggingCard(harness.rootEl);

  // Focused Session deliberately has a Finish control before a session row exists.
  harness.controller.wireSessionSurface({ session: null, hasLoggedSets: true }, harness.deps);
  button.click();
  await flushAsync();
  finish.click();
  await flushAsync();

  assert.deepEqual(harness.requests.map((request) => request.path), ["/sets", "/sessions/88/finish"]);
  assert.equal(harness.requests.every((request) => /^test-mutation-\d+$/.test(request.opts.headers["X-Idempotency-Key"])), true);
  assert.notEqual(
    harness.requests[0].opts.headers["X-Idempotency-Key"],
    harness.requests[1].opts.headers["X-Idempotency-Key"],
  );
  assert.equal(harness.requests.some((request) => request.path.includes("/sessions//")), false);
  assert.equal(harness.outbox.length, 0);
  assert.equal(harness.deps.state.brief.read.kind, "done");
});

test("focused Session finishes with the real ID created by its first skip", async () => {
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sessions/skip" && opts?.method === "POST") {
        return { ok: true, session_id: 89, date: "2026-06-30", exercise: "Squat", skips: ["Squat"] };
      }
      if (path === "/sessions/89/finish" && opts?.method === "POST") {
        return {
          id: 89,
          date: "2026-06-30",
          finished_at: "2026-06-30T15:00:00Z",
          sets: [],
          summary: { sets: 0, tonnage: 0 },
        };
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  harness.deps.state.tab = "session";
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));
  const card = harness.rootEl.appendChild(new FakeElement("article", { className: "ex", dataset: { card: "Squat" } }));
  const skip = card.appendChild(new FakeElement("button", {
    className: "ex-skip",
    dataset: { skip: encodeURIComponent("Squat") },
  }));

  harness.controller.wireSessionSurface({ session: null, hasLoggedSets: true }, harness.deps);
  skip.click(); // arms
  skip.click(); // confirms
  await flushAsync();
  finish.click();
  await flushAsync();

  assert.deepEqual(harness.requests.map((request) => request.path), ["/sessions/skip", "/sessions/89/finish"]);
  assert.equal(harness.requests.every((request) => /^test-mutation-\d+$/.test(request.opts.headers["X-Idempotency-Key"])), true);
  assert.equal(harness.requests.some((request) => request.path.includes("/sessions//")), false);
});

test("focused Session never posts or queues a malformed finish when no real session ID exists", async () => {
  const store = new Map();
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  };
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sessions?date=2026-06-30" && !opts?.method) return null;
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
    contextOverrides: { localStorage },
  });
  harness.deps.state.tab = "session";
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  const notes = surface.appendChild(new FakeElement("textarea", { id: "sessNotes", value: "keep this note" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));

  harness.controller.wireSessionSurface({ session: null, hasLoggedSets: true }, harness.deps);
  finish.click();
  await flushAsync();
  await flushAsync(); // recovery GET + controller continuation

  assert.deepEqual(harness.requests.map((request) => request.path), ["/sessions?date=2026-06-30"]);
  assert.equal(harness.requests.some((request) => request.opts?.method === "POST"), false);
  assert.equal(harness.requests.some((request) => request.path.includes("/sessions//")), false);
  assert.equal(harness.outbox.length, 0);
  assert.equal(notes.value, "keep this note");
  assert.equal(store.get("cairn.sessnotes.2026-06-30"), "keep this note");
  assert.equal(finish.disabled, false);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), ["Session isn't ready yet — your note is saved"]);
  assert.equal(harness.setModel.sessionPathId({}, harness.deps, "2026-06-30"), null);
  assert.equal(harness.setModel.sessionPathId({ id: 0 }, harness.deps, "2026-06-30"), null);
});

test("focused Session recovers the session created by an offline replay before finishing", async () => {
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sessions?date=2026-06-30" && !opts?.method) {
        return { id: 90, date: "2026-06-30", sets: [{ exercise: "Push-up" }] };
      }
      if (path === "/sessions/90/finish" && opts?.method === "POST") {
        return {
          id: 90,
          date: "2026-06-30",
          finished_at: "2026-06-30T15:00:00Z",
          sets: [{ exercise: "Push-up" }],
          summary: { sets: 1, tonnage: 160 },
        };
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  harness.deps.state.tab = "session";
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));

  harness.controller.wireSessionSurface({ session: null, hasLoggedSets: true }, harness.deps);
  finish.click();
  await flushAsync();
  await flushAsync();

  assert.deepEqual(harness.requests.map((request) => request.path), [
    "/sessions?date=2026-06-30",
    "/sessions/90/finish",
  ]);
  assert.equal(harness.cachedWrites[0].key, "today:session:2026-06-30");
});

test("remembered session IDs are isolated by date", () => {
  const harness = loadController();
  harness.setModel.rememberMutationSessionId(harness.deps, "2026-06-30", { session_id: 91, id: 10 });

  assert.equal(harness.setModel.sessionPathId({}, harness.deps, "2026-06-30"), "91");
  harness.deps.state.logDate = "2026-07-01";
  assert.equal(harness.setModel.sessionPathId({}, harness.deps, "2026-07-01"), null);
});

test("set mutation IDs never masquerade as session IDs when session_id is absent", async () => {
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sets" && opts?.method === "POST") {
        return { id: 10, date: "2026-06-30", set_number: 1, weight: 20, reps: 8, rir: 2 };
      }
      if (path === "/sessions?date=2026-06-30" && !opts?.method) {
        return { id: 93, date: "2026-06-30", sets: [{ exercise: "Push-up" }] };
      }
      if (path === "/sessions/93/finish" && opts?.method === "POST") {
        return {
          id: 93,
          date: "2026-06-30",
          finished_at: "2026-06-30T15:00:00Z",
          sets: [{ exercise: "Push-up" }],
          summary: { sets: 1, tonnage: 160 },
        };
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  harness.deps.state.tab = "session";
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));
  const { button } = addLoggingCard(harness.rootEl);

  harness.controller.wireSessionSurface({ session: null, hasLoggedSets: true }, harness.deps);
  button.click();
  await flushAsync();
  finish.click();
  await flushAsync();
  await flushAsync();

  assert.deepEqual(harness.requests.map((request) => request.path), [
    "/sets",
    "/sessions?date=2026-06-30",
    "/sessions/93/finish",
  ]);
  assert.equal(harness.requests.some((request) => request.path === "/sessions/10/finish"), false);
});

test("an in-flight set response stays scoped to its request date after navigation", async () => {
  let resolveSet;
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sets" && opts?.method === "POST") {
        return new Promise((resolve) => { resolveSet = resolve; });
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  const { row, button, logged } = addLoggingCard(harness.rootEl);
  harness.controller.wireLogRow(row, harness.deps);

  button.click();
  await flushAsync();
  assert.equal(JSON.parse(harness.requests[0].opts.body).date, "2026-06-30");
  harness.deps.state.logDate = "2026-07-01";
  resolveSet({
    id: 10,
    session_id: 94,
    date: "2026-06-30",
    set_number: 1,
    weight: 20,
    reps: 8,
    rir: 2,
  });
  await flushAsync();

  assert.equal(harness.deps.state.sessionIdsByDate["2026-06-30"], "94");
  assert.equal(harness.deps.state.sessionIdsByDate["2026-07-01"], undefined);
  assert.equal(harness.setModel.sessionPathId({}, harness.deps, "2026-07-01"), null);
  // The chip and the cache drops belong to the date the set was logged on — they
  // happened on that surface, before the navigation. What must NOT follow the
  // athlete to the new date is anything the late response triggers.
  assert.equal(logged.children.length, 1);
  assert.deepEqual(harness.invalidations, ["today:aggregate:2026-06-30", "today:session:2026-06-30", "stats", "history:sessions", "progress:volume", "progress:volume-balance", "progress:1rm:", "progression", "today:aggregate:2026-06-30", "today:session:2026-06-30"]);
  assert.deepEqual(harness.toasts, [], "the late response never toasts onto the next date");
  assert.deepEqual(harness.starts, [true], "rest started with the set, not with the response");
});

test("an in-flight skip response cannot mutate the next date's surface", async () => {
  let resolveSkip;
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sessions/skip" && opts?.method === "POST") {
        return new Promise((resolve) => { resolveSkip = resolve; });
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  const card = harness.rootEl.appendChild(new FakeElement("article", { className: "ex", dataset: { card: "Squat" } }));
  const skip = card.appendChild(new FakeElement("button", {
    className: "ex-skip",
    dataset: { skip: encodeURIComponent("Squat") },
  }));
  harness.controller.wireSkips(harness.deps);

  skip.click(); // arms

  skip.click(); // confirms
  await flushAsync();
  assert.deepEqual(JSON.parse(harness.requests[0].opts.body), { date: "2026-06-30", exercise: "Squat" });
  harness.deps.state.logDate = "2026-07-01";
  resolveSkip({ ok: true, session_id: 95, date: "2026-06-30", exercise: "Squat", skips: ["Squat"] });
  await flushAsync();

  assert.equal(harness.deps.state.sessionIdsByDate["2026-06-30"], "95");
  assert.equal(harness.deps.state.sessionIdsByDate["2026-07-01"], undefined);
  // The card left on the tap, on its own date's surface. The late response must
  // not reach the next date: no cache drop, no toast, no repaint.
  assert.equal(card.isConnected, false);
  assert.deepEqual(harness.collapses, [card]);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), ["Squat skipped today"]);
  assert.deepEqual(harness.invalidations, []);
  assert.deepEqual(harness.renders, []);
});

test("in-flight recovery never finishes or caches its session after the date changes", async () => {
  let resolveRecovery;
  const store = new Map();
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  };
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sessions?date=2026-06-30" && !opts?.method) {
        return new Promise((resolve) => { resolveRecovery = resolve; });
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
    contextOverrides: { localStorage },
  });
  harness.deps.state.tab = "session";
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  surface.appendChild(new FakeElement("textarea", { id: "sessNotes", value: "keep on A" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));
  harness.controller.wireSessionSurface({ session: null, hasLoggedSets: true }, harness.deps);

  finish.click();
  await flushAsync();
  harness.deps.state.logDate = "2026-07-01";
  resolveRecovery({ id: 96, date: "2026-06-30", sets: [{ exercise: "Push-up" }] });
  await flushAsync();
  await flushAsync();

  assert.deepEqual(harness.requests.map((request) => request.path), ["/sessions?date=2026-06-30"]);
  assert.equal(harness.deps.state.sessionIdsByDate["2026-06-30"], "96");
  assert.equal(harness.deps.state.sessionIdsByDate["2026-07-01"], undefined);
  assert.deepEqual(harness.cachedWrites, []);
  assert.deepEqual(harness.invalidations, []);
  assert.deepEqual(harness.toasts, []);
  assert.equal(store.get("cairn.sessnotes.2026-06-30"), "keep on A");
  assert.equal(store.has("cairn.sessnotes.2026-07-01"), false);
});

test("session recovery rejects a full-session row for a different date", async () => {
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sessions?date=2026-06-30" && !opts?.method) {
        return { id: 97, date: "2026-07-01", sets: [{ exercise: "Push-up" }] };
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  harness.deps.state.tab = "session";
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));
  harness.controller.wireSessionSurface({ session: null, hasLoggedSets: true }, harness.deps);

  finish.click();
  await flushAsync();
  await flushAsync();

  assert.deepEqual(harness.requests.map((request) => request.path), ["/sessions?date=2026-06-30"]);
  assert.equal(harness.deps.state.sessionIdsByDate?.["2026-06-30"], undefined);
  assert.equal(harness.deps.state.sessionIdsByDate?.["2026-07-01"], undefined);
  assert.deepEqual(harness.cachedWrites, []);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), ["Session isn't ready yet — your note is saved"]);
});

test("an in-flight finish response cannot cache or repaint under the next date", async () => {
  let resolveFinish;
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sessions/44/finish" && opts?.method === "POST") {
        return new Promise((resolve) => { resolveFinish = resolve; });
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  harness.deps.state.tab = "session";
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));
  harness.controller.wireSessionSurface({
    session: { id: 44, date: "2026-06-30", sets: [{ exercise: "Push-up" }] },
    hasLoggedSets: true,
  }, harness.deps);

  finish.click();
  await flushAsync();
  harness.deps.state.logDate = "2026-07-01";
  harness.deps.state.brief = { headline: "July 1" };
  resolveFinish({
    id: 44,
    date: "2026-06-30",
    finished_at: "2026-06-30T15:00:00Z",
    sets: [{ exercise: "Push-up" }],
    summary: { sets: 1, tonnage: 160 },
  });
  await flushAsync();

  assert.deepEqual(harness.requests.map((request) => request.path), ["/sessions/44/finish"]);
  assert.deepEqual(plain(harness.deps.state.brief), { headline: "July 1" });
  assert.deepEqual(harness.cachedWrites, []);
  assert.deepEqual(harness.invalidations, []);
  assert.deepEqual(harness.toasts, []);
  assert.deepEqual(harness.renders, []);
  assert.deepEqual(harness.stops, []);
});

test("an in-flight reopen response cannot reopen or cache under the next date", async () => {
  let resolveReopen;
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sessions/44/reopen" && opts?.method === "POST") {
        return new Promise((resolve) => { resolveReopen = resolve; });
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  harness.deps.state.tab = "session";
  harness.deps.state.planReveal = { date: "2026-06-30", on: false };
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  const reopen = surface.appendChild(new FakeElement("button", { id: "reopenBtn" }));
  harness.controller.wireSessionSurface({
    session: { id: 44, date: "2026-06-30", finished_at: "2026-06-30T15:00:00Z" },
    hasLoggedSets: true,
  }, harness.deps);

  reopen.click();
  await flushAsync();
  harness.deps.state.logDate = "2026-07-01";
  harness.deps.state.brief = { headline: "July 1" };
  harness.deps.state.planReveal = { date: "2026-07-01", on: false };
  resolveReopen({ id: 44, date: "2026-06-30", finished_at: null, sets: [] });
  await flushAsync();

  assert.deepEqual(plain(harness.deps.state.brief), { headline: "July 1" });
  assert.deepEqual(plain(harness.deps.state.planReveal), { date: "2026-07-01", on: false });
  assert.deepEqual(harness.cachedWrites, []);
  assert.deepEqual(harness.invalidations, []);
  assert.deepEqual(harness.toasts, []);
  assert.deepEqual(harness.renders, []);
  assert.deepEqual(harness.transitions, []);
});

test("a failed session recovery keeps the note and never poisons the finish outbox", async () => {
  const store = new Map();
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  };
  const harness = loadController({
    apiImpl: async () => { throw new Error("offline"); },
    contextOverrides: { localStorage },
  });
  harness.deps.state.tab = "session";
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  surface.appendChild(new FakeElement("textarea", { id: "sessNotes", value: "offline note" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));

  harness.controller.wireSessionSurface({ session: null, hasLoggedSets: true }, harness.deps);
  finish.click();
  await flushAsync();
  await flushAsync();

  assert.deepEqual(harness.requests.map((request) => request.path), ["/sessions?date=2026-06-30"]);
  assert.equal(harness.outbox.length, 0);
  assert.equal(store.get("cairn.sessnotes.2026-06-30"), "offline note");
  assert.equal(finish.disabled, false);
});

test("Finish fails safe while the first set is still in flight, then adopts it on retry", async () => {
  let resolveSet;
  const store = new Map();
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  };
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sets" && opts?.method === "POST") {
        return new Promise((resolve) => { resolveSet = resolve; });
      }
      if (path === "/sessions?date=2026-06-30" && !opts?.method) return null;
      if (path === "/sessions/92/finish" && opts?.method === "POST") {
        return {
          id: 92,
          date: "2026-06-30",
          finished_at: "2026-06-30T15:00:00Z",
          sets: [{ exercise: "Push-up" }],
          summary: { sets: 1, tonnage: 160 },
        };
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
    contextOverrides: { localStorage },
  });
  harness.deps.state.tab = "session";
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  surface.appendChild(new FakeElement("textarea", { id: "sessNotes", value: "race-safe note" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));
  const { button } = addLoggingCard(harness.rootEl);

  harness.controller.wireSessionSurface({ session: null, hasLoggedSets: true }, harness.deps);
  button.click();
  await flushAsync();
  finish.click();
  await flushAsync();
  await flushAsync();

  assert.deepEqual(harness.requests.map((request) => request.path), ["/sets", "/sessions?date=2026-06-30"]);
  assert.equal(harness.outbox.length, 0);
  assert.equal(store.get("cairn.sessnotes.2026-06-30"), "race-safe note");
  assert.equal(finish.disabled, false);

  resolveSet({ id: 10, session_id: 92, set_number: 1, weight: 20, reps: 8, rir: 2 });
  await flushAsync();
  await flushAsync();
  finish.click();
  await flushAsync();

  assert.equal(harness.requests.at(-1).path, "/sessions/92/finish");
  assert.equal(harness.requests.some((request) => request.path.includes("/sessions//")), false);
});

test("Reopen leaves the current UI intact when ID recovery or the POST fails", async () => {
  const missing = loadController({ apiImpl: async () => null });
  missing.deps.state.planReveal = { date: "2026-06-30", on: false };
  const missingBrief = missing.deps.state.brief;
  const missingSurface = missing.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  const missingReopen = missingSurface.appendChild(new FakeElement("button", { id: "reopenBtn" }));
  missing.controller.wireSessionSurface({ session: null, hasLoggedSets: false }, missing.deps);
  missingReopen.click();
  await flushAsync();
  await flushAsync();

  assert.equal(missing.deps.state.brief, missingBrief);
  assert.deepEqual(plain(missing.deps.state.planReveal), { date: "2026-06-30", on: false });
  assert.equal(missing.renders.length, 0);
  assert.equal(missing.transitions.length, 0);
  assert.equal(missingReopen.disabled, false);

  const rejected = loadController({ apiImpl: async () => { throw new Error("offline"); } });
  rejected.deps.state.planReveal = { date: "2026-06-30", on: false };
  const rejectedBrief = rejected.deps.state.brief;
  const rejectedSurface = rejected.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  const rejectedReopen = rejectedSurface.appendChild(new FakeElement("button", { id: "reopenBtn" }));
  rejected.controller.wireSessionSurface({ session: { id: 44 }, hasLoggedSets: false }, rejected.deps);
  rejectedReopen.click();
  await flushAsync();

  assert.deepEqual(rejected.requests.map((request) => request.path), ["/sessions/44/reopen"]);
  assert.equal(rejected.deps.state.brief, rejectedBrief);
  assert.deepEqual(plain(rejected.deps.state.planReveal), { date: "2026-06-30", on: false });
  assert.equal(rejected.renders.length, 0);
  assert.equal(rejected.transitions.length, 0);
  assert.equal(rejectedReopen.disabled, false);
});

test("FINISH re-render does not re-take the wake lock; Reopen does", async () => {
  const wake = [];
  const harness = loadController({
    contextOverrides: {
      acquireWakeLock: () => { wake.push("acquire"); },
      releaseWakeLock: () => { wake.push("release"); },
    },
    apiImpl: async (path, opts) => {
      if (path === "/sessions/44/finish" && opts?.method === "POST") {
        return {
          id: 44,
          date: "2026-06-30",
          finished_at: "2026-06-30T15:00:00Z",
          sets: [{ exercise: "Push-up" }],
          summary: { sets: 1, tonnage: 160 },
        };
      }
      if (path === "/sessions/44/reopen" && opts?.method === "POST") {
        return {
          id: 44,
          date: "2026-06-30",
          finished_at: null,
          sets: [{ exercise: "Push-up" }],
        };
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  harness.deps.state.tab = "session";
  // The live path is finish → releaseWakeLock → 300ms settle → renderToday →
  // renderSession → wireSessionSurface. Reproduce that re-render here with the
  // cached session, the same object renderSession would pass.
  harness.deps.renderToday = () => {
    harness.renders.push({});
    const cached = harness.cachedWrites.at(-1)?.data;
    harness.controller.wireSessionSurface({
      session: cached,
      hasLoggedSets: true,
    }, harness.deps);
  };

  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));
  const reopen = surface.appendChild(new FakeElement("button", { id: "reopenBtn" }));

  harness.controller.wireSessionSurface({
    session: { id: 44, date: "2026-06-30", sets: [{ exercise: "Push-up" }] },
    hasLoggedSets: true,
  }, harness.deps);
  assert.deepEqual(wake, ["acquire"]);

  finish.click();
  await flushAsync();
  assert.ok(wake.includes("release"), "FINISH drops the lock");
  assert.deepEqual(
    wake.filter((step) => step === "acquire"),
    ["acquire"],
    "the finished re-render must not take the lock back",
  );

  reopen.click();
  await flushAsync();
  assert.deepEqual(
    wake.filter((step) => step === "acquire"),
    ["acquire", "acquire"],
    "Reopen must take the lock again",
  );
});

test("Today session controller finishes into cached done mode immediately", async () => {
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sessions/44/finish" && opts?.method === "POST") {
        return {
          id: 44,
          date: "2026-06-30",
          finished_at: "2026-06-30T15:00:00Z",
          sets: [
            { exercise: "Push-up", weight: 20, reps: 8 },
            { exercise: "Push-up", weight: 20, reps: 8 },
          ],
          summary: { sets: 2, tonnage: 320, tonnage_words: "320 lb" },
        };
      }
      return { ok: true };
    },
  });
  harness.deps.state.planReveal = { date: "2026-06-30", on: true };
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  surface.appendChild(new FakeElement("textarea", { id: "sessNotes", value: "solid" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));

  harness.controller.wireSessionSurface({
    session: { id: 44, date: "2026-06-30", sets: [{ exercise: "Push-up" }] },
    hasLoggedSets: true,
  }, harness.deps);
  finish.click();
  await flushAsync();

  assert.equal(harness.requests[0].path, "/sessions/44/finish");
  assert.deepEqual(JSON.parse(harness.requests[0].opts.body), { notes: "solid" });
  assert.equal(harness.deps.state.planReveal, null);
  assert.equal(harness.deps.state.brief.read.kind, "done");
  assert.deepEqual(plain(harness.cachedWrites), [{
    key: "today:session:2026-06-30",
    data: {
      id: 44,
      date: "2026-06-30",
      finished_at: "2026-06-30T15:00:00Z",
      sets: [
        { exercise: "Push-up", weight: 20, reps: 8 },
        { exercise: "Push-up", weight: 20, reps: 8 },
      ],
    },
  }]);
  assert.deepEqual(harness.invalidations, ["stats", "history:sessions"]);
  assert.equal(harness.stops.length, 1);
  assert.equal(harness.renders.length, 1);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), ["Done · 2 sets · 320 lb"], "the tonnage is the server's words (summary.tonnage_words)");
});

test("Today session controller queues finish when the network drops", async () => {
  const harness = loadController({
    apiImpl: async () => {
      throw new Error("offline");
    },
    contextOverrides: {
      outboxSessionPrerequisite: () => ({ status: "ready", id: "prepare-local-1" }),
    },
  });
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  surface.appendChild(new FakeElement("input", { id: "sessNotes", value: "felt strong but tired" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));

  harness.controller.wireSessionSurface({
    session: { id: 44, date: "2026-06-30", sets: [{ exercise: "Push-up" }] },
    hasLoggedSets: true,
  }, harness.deps);
  finish.click();
  await flushAsync();

  assert.deepEqual(harness.requests, []);
  assert.deepEqual(plain(harness.outbox), [{
    kind: "finish",
    path: "/sessions/44/finish",
    body: { notes: "felt strong but tired" },
    depends_on: "prepare-local-1",
    group_id: "session:44",
  }]);
  assert.equal(finish.disabled, false);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), ["Finish saved — reconciling this session"]);
  assert.deepEqual(harness.cachedWrites, []);
  assert.deepEqual(harness.invalidations, []);
});

test("Today session controller reports when a transient finish cannot be stored locally", async () => {
  const harness = loadController({
    apiImpl: async () => { throw new Error("offline"); },
    contextOverrides: { outboxEnqueue: () => null },
  });
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  surface.appendChild(new FakeElement("input", { id: "sessNotes", value: "keep this note" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));

  harness.controller.wireSessionSurface({
    session: { id: 44, date: "2026-06-30", sets: [{ exercise: "Push-up" }] },
    hasLoggedSets: true,
  }, harness.deps);
  finish.click();
  await flushAsync();

  assert.equal(finish.disabled, false);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), [
    "Couldn’t save that finish on this device — free storage and try again.",
  ]);
});

test("Today set logging reports when a transient set cannot be stored locally", async () => {
  const harness = loadController({
    apiImpl: async () => { throw new Error("offline"); },
    contextOverrides: { outboxEnqueue: () => null },
  });
  const { row, button, logged } = addLoggingCard(harness.rootEl);
  harness.controller.wireLogRow(row, harness.deps);

  button.click();
  await flushAsync();

  assert.equal(button.disabled, false);
  assert.equal(logged.children.length, 0);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), [
    "Couldn’t save that set on this device — free storage and try again.",
  ]);
});

test("Today session controller keeps finish notes and skips the outbox on a permanent rejection", async () => {
  const permanent = new Error("missing session");
  const harness = loadController({
    apiImpl: async () => { throw permanent; },
    contextOverrides: { CairnApiCache: { isTransientApiFailure: (error) => error !== permanent } },
  });
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  const notes = surface.appendChild(new FakeElement("input", { id: "sessNotes", value: "do not lose this" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));

  harness.controller.wireSessionSurface({
    session: { id: 44, date: "2026-06-30", sets: [{ exercise: "Push-up" }] },
    hasLoggedSets: true,
  }, harness.deps);
  finish.click();
  await flushAsync();

  assert.equal(harness.outbox.length, 0);
  assert.equal(notes.value, "do not lose this");
  assert.equal(finish.disabled, false);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), ["Couldn't finish that session"]);
});

test("Today session controller times out a hung finish and queues it with the typed notes", async () => {
  // A flaky radio can leave the finish POST hanging forever (api() only arms its
  // safety timeout for GETs). The controller's own ~15s AbortController must abort
  // the call so it falls into the same offline outbox path a thrown fetch takes.
  let fireFinishTimeout = null;
  const harness = loadController({
    // Never resolves on its own — only rejects when the finish AbortController fires.
    apiImpl: (_path, opts) => new Promise((_resolve, reject) => {
      const signal = opts && opts.signal;
      if (signal) signal.addEventListener("abort", () => reject(new Error("aborted")));
    }),
    contextOverrides: {
      AbortController,
      clearTimeout: () => {},
      setTimeout: (fn) => { fireFinishTimeout = fn; return 1; },
    },
  });
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  surface.appendChild(new FakeElement("input", { id: "sessNotes", value: "heavy pulls, felt great" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));

  harness.controller.wireSessionSurface({
    session: { id: 44, date: "2026-06-30", sets: [{ exercise: "Push-up" }] },
    hasLoggedSets: false,
  }, harness.deps);
  finish.click();
  await flushAsync();

  // The POST is in flight (hung): nothing queued yet and the button stays disabled.
  assert.equal(harness.requests[0].path, "/sessions/44/finish");
  assert.equal(harness.outbox.length, 0);
  assert.equal(finish.disabled, true);

  // The 15s timeout fires → abort → api rejects → the offline path runs.
  assert.equal(typeof fireFinishTimeout, "function", "the finish timeout was armed");
  fireFinishTimeout();
  await flushAsync();

  assert.deepEqual(plain(harness.outbox), [{
    kind: "finish",
    path: "/sessions/44/finish",
    body: { notes: "heavy pulls, felt great" },
    group_id: "session:44",
  }]);
  assert.equal(finish.disabled, false);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), ["Finish saved — will sync when you're back online"]);
});

test("Today session controller restores a notes draft into an empty input and clears it on finish", async () => {
  const store = new Map();
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  };
  // A note drafted during a session that never finished (e.g. a reload) is keyed by
  // log date and must be restored into the empty input on the next render.
  store.set("cairn.sessnotes.2026-06-30", "draft that survived a reload");

  const harness = loadController({
    apiImpl: async (path) => path === "/sessions/44/finish"
      ? { id: 44, date: "2026-06-30", sets: [], summary: { sets: 1, tonnage: 100 } }
      : { ok: true },
    contextOverrides: { localStorage },
  });
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  const notes = surface.appendChild(new FakeElement("input", { id: "sessNotes", value: "" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));

  harness.controller.wireSessionSurface({
    session: { id: 44, date: "2026-06-30", sets: [{ exercise: "Push-up" }] },
    hasLoggedSets: false,
  }, harness.deps);

  // The empty input is seeded from the saved draft.
  assert.equal(notes.value, "draft that survived a reload");

  // Typing persists the latest value under the date key.
  notes.value = "updated mid-session";
  notes.dispatch("input");
  assert.equal(store.get("cairn.sessnotes.2026-06-30"), "updated mid-session");

  // A clean finish clears the draft — it has done its job.
  finish.click();
  await flushAsync();
  assert.equal(harness.requests[0].path, "/sessions/44/finish");
  assert.equal(store.has("cairn.sessnotes.2026-06-30"), false);
});

test("a mid-session addition's remove button is never a skip: no nameless skip is sent or queued", async () => {
  const harness = loadController();
  const card = harness.rootEl.appendChild(new FakeElement("article", { className: "ex", dataset: { card: "Shoulder Press" } }));
  const remove = card.appendChild(new FakeElement("button", {
    className: "ex-skip ex-remove",
    textContent: "✕",
    dataset: { removeAdded: encodeURIComponent("Shoulder Press") },
  }));
  harness.controller.wireSkips(harness.deps);

  remove.click();
  remove.click();
  await flushAsync();
  assert.deepEqual(harness.requests, []);
  assert.deepEqual(plain(harness.outbox), []);
  assert.equal(card.isConnected, true);
});

test("one tap on skip only arms it: the lift stays and nothing is sent", async () => {
  const harness = loadController();
  const plan = harness.rootEl.appendChild(new FakeElement("article", { className: "ex", dataset: { card: "Squat" } }));
  const skip = plan.appendChild(new FakeElement("button", {
    className: "ex-skip",
    textContent: "✕",
    dataset: { skip: encodeURIComponent("Squat") },
  }));
  harness.controller.wireSkips(harness.deps);

  skip.click();
  await flushAsync();
  assert.equal(plan.isConnected, true);
  assert.deepEqual(harness.requests, []);
  assert.equal(skip.textContent, "skip?");
  assert.equal(skip.classList.contains("armed"), true);

  // Looking away disarms it: the next tap is a first tap again.
  skip.dispatch("blur");
  assert.equal(skip.textContent, "✕");
  assert.equal(skip.classList.contains("armed"), false);
  skip.click();
  await flushAsync();
  assert.equal(plan.isConnected, true);
  assert.deepEqual(harness.requests, []);
  skip.dispatch("blur");
});

test("Today session controller skips, undoes, and removes off-plan cards", async () => {
  const harness = loadController();
  const plan = harness.rootEl.appendChild(new FakeElement("article", { className: "ex", dataset: { card: "Squat" } }));
  const skip = plan.appendChild(new FakeElement("button", { className: "ex-skip", dataset: { skip: encodeURIComponent("Squat") } }));
  const addex = harness.rootEl.appendChild(new FakeElement("div", { className: "addex" }));
  const line = harness.rootEl.appendChild(new FakeElement("div", { id: "skipLine", className: "skipline skipline-empty" }));
  const names = line.appendChild(new FakeElement("span", { className: "skipline-names" }));

  harness.controller.wireSkips(harness.deps);
  skip.click(); // arms
  skip.click(); // confirms
  await flushAsync();

  assert.equal(plan.isConnected, false);
  assert.equal(names.querySelectorAll("[data-unskip]").length, 1);
  assert.equal(line.classList.contains("skipline-empty"), false);
  assert.deepEqual(plain(harness.renders), [{ soft: true }]);
  assert.equal(harness.toasts.at(-1).options.action, "Undo");

  harness.toasts.at(-1).options.onAction();
  await flushAsync();

  assert.deepEqual(harness.requests.map((request) => request.opts.method), ["POST", "DELETE"]);
  assert.equal(harness.requests.every((request) => /^test-mutation-\d+$/.test(request.opts.headers["X-Idempotency-Key"])), true);
  assert.notEqual(
    harness.requests[0].opts.headers["X-Idempotency-Key"],
    harness.requests[1].opts.headers["X-Idempotency-Key"],
  );
  assert.equal(plan.isConnected, true);
  assert.equal(harness.rootEl.children.indexOf(plan) < harness.rootEl.children.indexOf(addex), true);
  assert.equal(harness.expands[0], plan);
  assert.equal(names.querySelectorAll("[data-unskip]").length, 0);

  harness.deps.state.pendingOffPlan["2026-06-30"] = [{ name: "Curl" }, { name: "Lunge" }];
  const offPlan = harness.rootEl.appendChild(new FakeElement("article", { className: "ex", dataset: { card: "Curl" } }));
  const remove = offPlan.appendChild(new FakeElement("button", { className: "ex-skip", dataset: { removeCard: "" } }));
  harness.controller.wireSkips(harness.deps);
  remove.click();

  assert.equal(offPlan.isConnected, false);
  assert.deepEqual(plain(harness.deps.state.pendingOffPlan["2026-06-30"]), [{ name: "Lunge" }]);
});

test("same-tab staged skip and restore queue behind preparation without a direct request", async () => {
  const harness = loadController({
    apiImpl: async () => { throw new Error("staged skip/restore must not POST directly"); },
    contextOverrides: {
      outboxSessionPrerequisite: () => ({ status: "ready", id: "prepare-local-1" }),
    },
  });
  const plan = harness.rootEl.appendChild(new FakeElement("article", {
    className: "ex",
    dataset: { card: "Squat" },
  }));
  const skip = plan.appendChild(new FakeElement("button", {
    className: "ex-skip",
    dataset: { skip: encodeURIComponent("Squat") },
  }));
  harness.rootEl.appendChild(new FakeElement("div", { className: "addex" }));
  const line = harness.rootEl.appendChild(new FakeElement("div", {
    id: "skipLine",
    className: "skipline skipline-empty",
  }));
  line.appendChild(new FakeElement("span", { className: "skipline-names" }));

  harness.controller.wireSkips(harness.deps);
  skip.click(); // arms
  skip.click(); // confirms
  await flushAsync();
  assert.deepEqual(harness.requests, []);
  assert.deepEqual(plain(harness.outbox), [{
    kind: "skip",
    path: "/sessions/skip",
    body: { date: "2026-06-30", exercise: "Squat" },
    depends_on: "prepare-local-1",
    group_id: "date:2026-06-30",
  }]);
  assert.equal(plan.isConnected, false);

  harness.toasts.at(-1).options.onAction();
  await flushAsync();
  assert.deepEqual(harness.requests, []);
  assert.deepEqual(plain(harness.outbox), [
    {
      kind: "skip",
      path: "/sessions/skip",
      body: { date: "2026-06-30", exercise: "Squat" },
      depends_on: "prepare-local-1",
      group_id: "date:2026-06-30",
    },
    {
      kind: "restore",
      path: "/sessions/skip",
      body: { date: "2026-06-30", exercise: "Squat" },
      method: "DELETE",
      depends_on: "prepare-local-1",
      group_id: "date:2026-06-30",
    },
  ]);
  assert.equal(plan.isConnected, true);
});

test("cross-tab prepare states block direct skip and restore with refresh guidance", async () => {
  for (const state of ["pending", "prepared", "needs_attention"]) {
    const harness = loadController({
      apiImpl: async () => { throw new Error("cross-tab barrier must prevent direct mutation"); },
      contextOverrides: {
        outboxSessionPrerequisite: () => ({
          status: "blocked",
          id: `prepare-${state}`,
          reason: "other_tab",
        }),
      },
    });
    const plan = harness.rootEl.appendChild(new FakeElement("article", { className: "ex" }));
    const skip = plan.appendChild(new FakeElement("button", {
      className: "ex-skip",
      dataset: { skip: encodeURIComponent("Squat") },
    }));
    const line = harness.rootEl.appendChild(new FakeElement("div", { id: "skipLine", className: "skipline" }));
    const names = line.appendChild(new FakeElement("span", { className: "skipline-names" }));
    const restore = names.appendChild(new FakeElement("button", {
      dataset: { unskip: encodeURIComponent("Bench") },
    }));

    harness.controller.wireSkips(harness.deps);
    skip.click(); // arms
    skip.click(); // confirms
    await flushAsync();
    line.dispatch("click", { target: restore });
    await flushAsync();

    assert.deepEqual(harness.requests, [], state);
    assert.deepEqual(harness.outbox, [], state);
    // Both surfaces moved optimistically and were put back by the barrier — the
    // very node the athlete tapped, not a re-rendered copy of it.
    assert.equal(plan.isConnected, true);
    assert.equal(restore.isConnected, true);
    assert.deepEqual(harness.toasts.map((toast) => toast.message), [
      "Squat skipped today",
      "This session is being prepared in another tab or view — refresh before skipping.",
      "Bench is back on",
      "This session is being prepared in another tab or view — refresh before restoring.",
    ]);
  }
});

test("Today session controller saves feedback and merges the returned row", async () => {
  const harness = loadController();
  const slot = harness.rootEl.appendChild(new FakeElement("div", { id: "feedbackSlot" }));
  const session = { id: 44, date: "2026-06-30" };

  harness.controller.renderFeedback(slot, session, harness.deps);
  slot.querySelector("#feedbackOpen").click();
  slot.querySelector(".feel-dot[data-feel=\"soreness\"]").click();
  await flushAsync();

  assert.equal(harness.requests[0].path, "/sessions/2026-06-30/feedback");
  assert.deepEqual(JSON.parse(harness.requests[0].opts.body), { soreness: 1 });
  assert.equal(session.soreness, 2);
  assert.deepEqual(harness.toasts.map((toast) => toast.message), ["Noted"]);
});

// ---- "beat this" last-set quiet target line (setBeats / lastSetLineText / wireLastSetLine) ----

test("lastSetLineText formats every weight encoding and appends a humanized date", () => {
  const harness = loadController();
  const { setModel, deps } = harness;
  const date = isoDaysAgo(3);

  assert.equal(setModel.lastSetLineText({ weight: 165, reps: 10, date }, deps), "Last time: 165 × 10 · 3 days ago");
  assert.equal(setModel.lastSetLineText({ weight: null, reps: 12, date }, deps), "Last time: 12 reps · 3 days ago");
  assert.equal(setModel.lastSetLineText({ weight: -30, reps: 8, date }, deps), "Last time: 30 lb assist × 8 · 3 days ago");
  assert.equal(setModel.lastSetLineText({ duration_sec: 90, date }, deps), "Last time: 90s · 3 days ago");
});

test("lastSetLineText omits the date suffix when absent and renders nothing for missing/malformed data", () => {
  const harness = loadController();
  const { setModel, deps } = harness;

  assert.equal(setModel.lastSetLineText({ weight: 100, reps: 5 }, deps), "Last time: 100 × 5");
  assert.equal(setModel.lastSetLineText(null, deps), "");
  assert.equal(setModel.lastSetLineText(undefined, deps), "");
  assert.equal(setModel.lastSetLineText({}, deps), "");
  assert.equal(setModel.lastSetLineText({ weight: "not-a-number", reps: 5 }, deps), "");
});

test("a set beats the last one only as more of one and no less of the other, with no estimate", () => {
  const { setModel } = loadController();
  const beats = (w, n, lastW, lastN) => setModel.setBeats({ weight: w, count: n }, { weight: lastW, count: lastN });

  assert.equal(beats(165, 11, 165, 10), true);
  assert.equal(beats(170, 10, 165, 10), true);
  assert.equal(beats(165, 10, 165, 10), false);
  // A trade of reps for load is not called either way.
  assert.equal(beats(175, 8, 165, 10), false);
  assert.equal(beats(null, 13, null, 12), true);
  // Less help on an assisted lift is more load.
  assert.equal(beats(-20, 8, -30, 8), true);
  assert.equal(beats(-40, 8, -30, 8), false);
});

test("wireLastSetLine swaps the quiet line for a sage affirmation once the typed set beats last time, and back", async () => {
  const harness = loadController();
  const { card, row } = addLoggingCard(harness.rootEl);
  const line = addLastSetLine(card, "Last time: 165 × 10 · last week");
  row.querySelector(".in-w").value = "165";
  row.querySelector(".in-r").value = "10";

  harness.setModel.wireLastSetLine(row, { weight: 165, reps: 10, date: "2026-06-30" }, harness.deps);

  assert.equal(line.textContent, "Last time: 165 × 10 · last week");
  assert.equal(line.classList.contains("ex-lastset-beat"), false);

  row.querySelector(".in-r").value = "11";
  row.querySelector(".in-r").dispatch("input");
  assert.equal(line.textContent, "That beats last time");
  assert.equal(line.classList.contains("ex-lastset-beat"), true);

  row.querySelector(".in-r").value = "10";
  row.querySelector(".in-r").dispatch("input");
  assert.equal(line.textContent, "Last time: 165 × 10 · last week");
  assert.equal(line.classList.contains("ex-lastset-beat"), false);
});

test("wireLastSetLine handles bodyweight/assisted reps-only comparisons and timed durations", () => {
  const harness = loadController();

  // Bodyweight: more reps at no added weight beats last time.
  {
    const { card, row } = addLoggingCard(harness.rootEl);
    const line = addLastSetLine(card, "Last time: 12 reps · last week");
    row.querySelector(".in-w").value = "";
    row.querySelector(".in-r").value = "12";
    harness.setModel.wireLastSetLine(row, { weight: null, reps: 12, date: "2026-06-30" }, harness.deps);
    row.querySelector(".in-r").value = "13";
    row.querySelector(".in-r").dispatch("input");
    assert.equal(line.classList.contains("ex-lastset-beat"), true);
  }

  // Timed: a longer hold beats last time; a shorter one does not.
  {
    const rootEl = new FakeElement("section");
    const card = rootEl.appendChild(new FakeElement("article", { className: "ex" }));
    const row = card.appendChild(new FakeElement("div", { className: "logrow", dataset: { ex: "Plank", day: "1", mode: "timed" } }));
    const durEl = row.appendChild(new FakeElement("input", { className: "in-dur", value: "90" }));
    row.appendChild(new FakeElement("button", { className: "logbtn" }));
    const line = addLastSetLine(card, "Last time: 1:30 · last week");
    harness.setModel.wireLastSetLine(row, { duration_sec: 90, date: "2026-06-30" }, harness.deps);

    durEl.value = "100";
    durEl.dispatch("input");
    assert.equal(line.classList.contains("ex-lastset-beat"), true);

    durEl.value = "80";
    durEl.dispatch("input");
    assert.equal(line.classList.contains("ex-lastset-beat"), false);
  }
});

test("wireLastSetLine is a no-op without last-set data and wires each row only once", () => {
  const harness = loadController();
  const { card, row } = addLoggingCard(harness.rootEl);
  const line = addLastSetLine(card, "Last time: 165 × 10 · last week");

  // No lastSet -> nothing wired, typing never flips the class.
  harness.setModel.wireLastSetLine(row, null, harness.deps);
  row.querySelector(".in-r").value = "50";
  row.querySelector(".in-r").dispatch("input");
  assert.equal(line.classList.contains("ex-lastset-beat"), false);
  assert.equal(line.dataset.wired, undefined);

  // Wiring twice with real data only attaches listeners once (idempotent guard).
  harness.setModel.wireLastSetLine(row, { weight: 165, reps: 10, date: "2026-06-30" }, harness.deps);
  const firstWireListenerCount = row.querySelector(".in-r").listeners.get("input").length;
  harness.setModel.wireLastSetLine(row, { weight: 165, reps: 10, date: "2026-06-30" }, harness.deps);
  assert.equal(row.querySelector(".in-r").listeners.get("input").length, firstWireListenerCount);
});

test("Today session controller wires each row's last-time line automatically from wireSessionSurface's lastSets map", () => {
  const harness = loadController();
  const { card, row } = addLoggingCard(harness.rootEl);
  const line = addLastSetLine(card, "Last time: 165 × 10 · last week");
  row.querySelector(".in-w").value = "165";
  row.querySelector(".in-r").value = "10";

  harness.controller.wireSessionSurface({
    session: { id: 44, date: "2026-06-30", sets: [] },
    hasLoggedSets: false,
    lastSets: { "Push-up": { weight: 165, reps: 10, date: "2026-06-30" } },
  }, harness.deps);

  assert.equal(line.classList.contains("ex-lastset-beat"), false);

  row.querySelector(".in-r").value = "11";
  row.querySelector(".in-r").dispatch("input");
  assert.equal(line.textContent, "That beats last time");
  assert.equal(line.classList.contains("ex-lastset-beat"), true);
});

test("Today session controller's lastSets wiring is a no-op for an exercise missing last-set data", () => {
  const harness = loadController();
  const { card, row } = addLoggingCard(harness.rootEl);
  const line = addLastSetLine(card, "Last time: 165 × 10 · last week");

  harness.controller.wireSessionSurface({
    session: { id: 44, date: "2026-06-30", sets: [] },
    hasLoggedSets: false,
    lastSets: {},
  }, harness.deps);

  row.querySelector(".in-r").value = "50";
  row.querySelector(".in-r").dispatch("input");
  assert.equal(line.classList.contains("ex-lastset-beat"), false);
  assert.equal(line.dataset.wired, undefined);
});

test("skipping a plan exercise collapses the card before the POST resolves", async () => {
  let resolveSkip;
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sessions/skip" && opts?.method === "POST") return new Promise((resolve) => { resolveSkip = resolve; });
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  const card = harness.rootEl.appendChild(new FakeElement("article", { className: "ex", dataset: { card: "Squat" } }));
  const skip = card.appendChild(new FakeElement("button", {
    className: "ex-skip",
    dataset: { skip: encodeURIComponent("Squat") },
  }));
  const line = harness.rootEl.appendChild(new FakeElement("div", { id: "skipLine", className: "skipline skipline-empty" }));
  line.appendChild(new FakeElement("span", { className: "skipline-names" }));

  harness.controller.wireSkips(harness.deps);
  skip.click(); // arms
  skip.click(); // confirms
  await flushAsync();

  // "Not today" is the athlete's own decision — the card is gone and the name is on
  // the skip line while the write is still in flight.
  assert.equal(card.isConnected, false);
  assert.deepEqual(harness.collapses, [card]);
  assert.equal(line.querySelector("[data-unskip]") !== null, true);
  assert.equal(harness.toasts.at(-1).message, "Squat skipped today");
  assert.equal(harness.toasts.at(-1).options.action, "Undo");

  resolveSkip({ ok: true, date: "2026-06-30", exercise: "Squat", skips: ["Squat"] });
  await flushAsync();
  assert.equal(card.isConnected, false, "an accepted skip leaves the card off the surface");
});

test("a refused skip puts the card back on the surface", async () => {
  const harness = loadController({
    apiImpl: async () => ({ ok: false, error: "sets logged" }),
  });
  const card = harness.rootEl.appendChild(new FakeElement("article", { className: "ex", dataset: { card: "Squat" } }));
  const skip = card.appendChild(new FakeElement("button", {
    className: "ex-skip",
    dataset: { skip: encodeURIComponent("Squat") },
  }));
  const line = harness.rootEl.appendChild(new FakeElement("div", { id: "skipLine", className: "skipline skipline-empty" }));
  line.appendChild(new FakeElement("span", { className: "skipline-names" }));

  harness.controller.wireSkips(harness.deps);
  skip.click(); // arms
  skip.click(); // confirms
  await flushAsync();

  assert.equal(card.isConnected, true, "the card is re-seated where it sat");
  assert.deepEqual(harness.expands, [card]);
  assert.equal(line.querySelector("[data-unskip]"), null, "the skip line is clean again");
  assert.deepEqual(harness.toasts.map((toast) => toast.message), [
    "Squat skipped today",
    "Sets already logged — delete them first",
  ]);
  assert.deepEqual(harness.invalidations, [], "a refused skip never drops the session cache");
});

test("log-row drafts and the caret survive a full repaint of the surface", () => {
  const harness = loadController();
  const build = (weight, reps) => {
    const card = harness.rootEl.appendChild(new FakeElement("article", { className: "ex", dataset: { card: "Squat" } }));
    const row = card.appendChild(new FakeElement("div", { className: "logrow", dataset: { ex: "Squat", mode: "reps" } }));
    row.appendChild(new FakeElement("input", { className: "in-w", value: weight }));
    row.appendChild(new FakeElement("input", { className: "in-r", value: reps }));
    row.appendChild(new FakeElement("input", { className: "in-rir", value: "" }));
    return { card, row };
  };
  // A peak day renders one lift twice, so drafts are keyed by name AND ordinal.
  const top = build("225", "3");
  const backOff = build("185", "");
  top.row.children[0].dataset.dirty = "1";
  top.row.children[1].dataset.dirty = "1";
  backOff.row.children[0].dataset.dirty = "1";
  const active = backOff.row.children[1];
  active.selectionStart = 0;
  active.selectionEnd = 0;
  harness.context.document.activeElement = active;
  const setActions = harness.setActions;

  const snapshot = setActions.captureExDrafts(harness.rootEl);

  // The repaint: every card is replaced by a freshly-rendered, empty one.
  top.card.remove();
  backOff.card.remove();
  const freshTop = build("", "");
  const freshBackOff = build("", "");
  setActions.restoreExDrafts(harness.rootEl, snapshot);

  assert.equal(freshTop.row.children[0].value, "225");
  assert.equal(freshTop.row.children[1].value, "3");
  assert.equal(freshBackOff.row.children[0].value, "185");
  assert.equal(freshBackOff.row.children[1].value, "");
  assert.equal(freshBackOff.row.children[1].focusCount, 1, "the caret returns to the field it was in");
});

test("an untouched prefill is not restored over a new prefill; a typed value is", () => {
  const harness = loadController();
  const build = (weight, reps, dirty) => {
    const card = harness.rootEl.appendChild(new FakeElement("article", { className: "ex", dataset: { card: "Squat" } }));
    const row = card.appendChild(new FakeElement("div", { className: "logrow", dataset: { ex: "Squat", mode: "reps" } }));
    const weightEl = row.appendChild(new FakeElement("input", { className: "in-w", value: weight }));
    const repsEl = row.appendChild(new FakeElement("input", { className: "in-r", value: reps }));
    row.appendChild(new FakeElement("input", { className: "in-rir", value: "" }));
    if (dirty) {
      weightEl.dataset.dirty = "1";
      repsEl.dataset.dirty = "1";
    }
    return { card, row };
  };
  const setActions = harness.setActions;

  const untouched = build("225", "3", false);
  const snapshotUntouched = setActions.captureExDrafts(harness.rootEl);
  untouched.card.remove();
  const adapted = build("235", "5", false);
  setActions.restoreExDrafts(harness.rootEl, snapshotUntouched);
  assert.equal(adapted.row.children[0].value, "235", "untouched prefill does not overwrite a newer prefill");
  assert.equal(adapted.row.children[1].value, "5");
  adapted.card.remove();

  const typed = build("225", "3", true);
  const snapshotTyped = setActions.captureExDrafts(harness.rootEl);
  typed.card.remove();
  const replaced = build("235", "5", false);
  setActions.restoreExDrafts(harness.rootEl, snapshotTyped);
  assert.equal(replaced.row.children[0].value, "225", "a typed value wins over the new prefill");
  assert.equal(replaced.row.children[1].value, "3");
});

test("double-tapping + logs one set; a tap after the re-arm window logs another", async () => {
  const timers = [];
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sets" && opts?.method === "POST") {
        return new Promise(() => {});
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
    contextOverrides: {
      setTimeout: (fn, ms) => {
        const id = timers.push({ fn, ms });
        return id;
      },
      clearTimeout: (id) => {
        if (id) timers[id - 1] = null;
      },
    },
  });
  const { row, button } = addLoggingCard(harness.rootEl);
  harness.controller.wireLogRow(row, harness.deps);

  const original = harness.context.runSessionMutation;
  const mutationCalls = [];
  harness.context.runSessionMutation = (...args) => {
    mutationCalls.push(args[0]);
    return original(...args);
  };

  button.click();
  button.click();
  await flushAsync();
  assert.equal(mutationCalls.length, 1, "two synchronous clicks → exactly one runSessionMutation call");
  assert.equal(button.disabled, true);

  for (const timer of timers) {
    if (timer && timer.ms === 400) timer.fn();
  }
  assert.equal(button.disabled, false, "the re-arm window frees the button");
  button.click();
  await flushAsync();
  assert.equal(mutationCalls.length, 2, "a click after the window → a second call");
});

test("a queued pending chip is put back after a session re-wire", async () => {
  const harness = loadController({
    apiImpl: async () => { throw new Error("offline"); },
    contextOverrides: { CairnApiCache: { isTransientApiFailure: () => true } },
  });
  const { row, button, logged } = addLoggingCard(harness.rootEl);
  harness.controller.wireLogRow(row, harness.deps);

  button.click();
  await flushAsync();
  assert.equal(logged.children.length, 1);
  assert.equal(logged.children[0].dataset.pending, "1");
  assert.equal(harness.outbox[0].kind, "set");

  logged.children.slice().forEach((chip) => chip.remove());
  assert.equal(logged.children.length, 0, "a full render would have wiped the chip");

  harness.controller.wireSessionSurface({ session: {}, hasLoggedSets: false }, harness.deps);
  assert.equal(logged.children.length, 1, "the queued chip is still present after the repaint");
  assert.equal(logged.children[0].dataset.pending, "1");
});

test("a needs_attention set is not reprojected after a session re-wire", () => {
  const harness = loadController();
  const { logged } = addLoggingCard(harness.rootEl);
  harness.outbox.push({
    id: "att-1",
    kind: "set",
    path: "/sets",
    state: "needs_attention",
    session_date: "2026-06-30",
    body: { exercise: "Push-up", weight: 20, reps: 8, date: "2026-06-30" },
  });
  harness.controller.wireSessionSurface({ session: {}, hasLoggedSets: false }, harness.deps);
  assert.equal(logged.children.length, 0, "the review sheet owns needs_attention rows");
});

test("a queued set is reprojected after a session re-wire", () => {
  const harness = loadController();
  const { logged } = addLoggingCard(harness.rootEl);
  harness.outbox.push({
    id: "q-1",
    kind: "set",
    path: "/sets",
    session_date: "2026-06-30",
    body: { exercise: "Push-up", weight: 20, reps: 8, date: "2026-06-30" },
  });
  harness.controller.wireSessionSurface({ session: {}, hasLoggedSets: false }, harness.deps);
  assert.equal(logged.children.length, 1);
  assert.equal(logged.children[0].dataset.pending, "1");
  assert.equal(logged.children[0].dataset.mutationId, "q-1");
  assert.match(harness.rootEl.querySelector("[data-finishstat]").textContent, /1 sets/);
});

test("an explicit pending set is reprojected after a session re-wire", () => {
  const harness = loadController();
  const { logged } = addLoggingCard(harness.rootEl);
  harness.outbox.push({
    id: "p-1",
    kind: "set",
    path: "/sets",
    state: "pending",
    session_date: "2026-06-30",
    body: { exercise: "Push-up", weight: 20, reps: 8, date: "2026-06-30" },
  });
  harness.controller.wireSessionSurface({ session: {}, hasLoggedSets: false }, harness.deps);
  assert.equal(logged.children.length, 1);
  assert.equal(logged.children[0].dataset.pending, "1");
  assert.equal(logged.children[0].dataset.mutationId, "p-1");
});

function installInFlightSetMutation(harness, { id, settle }) {
  harness.context.runSessionMutation = async (input, send) => {
    harness.outbox.push({
      id,
      kind: input.kind,
      path: input.path,
      body: input.body,
      session_date: input.date,
      state: "sending",
    });
    try {
      const value = await send(id);
      const index = harness.outbox.findIndex((item) => item.id === id);
      if (index >= 0) harness.outbox.splice(index, 1);
      return { status: "sent", value, groupId: "date:2026-06-30" };
    } catch (error) {
      const current = harness.outbox.find((item) => item.id === id);
      if (current) current.state = "needs_attention";
      if (settle === "failed") return { status: "failed", error, groupId: "date:2026-06-30" };
      throw error;
    }
  };
}

function replaceLoggingCard(harness, card, name = "Push-up") {
  card.remove();
  const next = addLoggingCard(harness.rootEl, name);
  harness.controller.wireSessionSurface({ session: {}, hasLoggedSets: false }, harness.deps);
  return next;
}

test("a mid-flight repaint still commits the live chip when the mutation lands", async () => {
  let resolveSend;
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sets" && opts?.method === "POST") {
        return new Promise((resolve) => { resolveSend = resolve; });
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  installInFlightSetMutation(harness, { id: "mut-flight-1", settle: "sent" });
  const original = addLoggingCard(harness.rootEl);
  harness.controller.wireLogRow(original.row, harness.deps);

  original.button.click();
  await flushAsync();
  assert.equal(original.logged.children.length, 1);
  assert.equal(original.logged.children[0].dataset.pending, "1");
  assert.equal(original.logged.children[0].dataset.mutationId, "mut-flight-1");

  const fresh = replaceLoggingCard(harness, original.card);
  assert.equal(original.card.isConnected, false);
  assert.equal(fresh.logged.children.length, 1, "the sending chip is reprojected onto the new card");
  assert.equal(fresh.logged.children[0].dataset.pending, "1");
  assert.equal(fresh.logged.children[0].dataset.mutationId, "mut-flight-1");

  resolveSend({ ok: true, id: 99, set_number: 1, weight: 20, reps: 8, rir: 2, date: "2026-06-30" });
  await flushAsync();
  assert.equal(fresh.logged.children.length, 1);
  assert.equal(fresh.logged.children[0].dataset.pending, undefined);
  assert.equal(fresh.logged.children[0].dataset.set, "99");
  assert.equal(fresh.logged.children[0].dataset.mutationId, undefined);
  assert.equal(fresh.logged.children[0].querySelector("[data-del]").dataset.del, "99");
});

test("a mid-flight repaint still removes the live chip when the mutation fails", async () => {
  let rejectSend;
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sets" && opts?.method === "POST") {
        return new Promise((_, reject) => { rejectSend = reject; });
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  installInFlightSetMutation(harness, { id: "mut-flight-fail", settle: "failed" });
  const original = addLoggingCard(harness.rootEl);
  harness.controller.wireLogRow(original.row, harness.deps);

  original.button.click();
  await flushAsync();
  const fresh = replaceLoggingCard(harness, original.card);
  assert.equal(fresh.logged.children.length, 1);
  assert.equal(fresh.logged.children[0].dataset.mutationId, "mut-flight-fail");

  rejectSend(new Error("refused"));
  await flushAsync();
  assert.equal(fresh.logged.children.length, 0, "the visible reprojected chip is rolled back");
  assert.equal(harness.starts.length, 1);
  assert.equal(harness.stops.length, 1, "a failed write stops the optimistic rest");
});

test("a mid-flight repaint still reconciles the live chip when the mutation queues", async () => {
  let resolveQueue;
  const harness = loadController();
  harness.context.runSessionMutation = async (input) => {
    const item = {
      id: "mut-queued-1",
      kind: input.kind,
      path: input.path,
      body: input.body,
      session_date: input.date,
      state: "pending",
    };
    harness.outbox.push(item);
    await new Promise((resolve) => { resolveQueue = resolve; });
    return { status: "queued", item, groupId: "date:2026-06-30" };
  };
  const original = addLoggingCard(harness.rootEl);
  harness.controller.wireLogRow(original.row, harness.deps);

  original.button.click();
  await flushAsync();
  assert.equal(original.logged.children.length, 1);
  assert.equal(original.logged.children[0].dataset.pending, "1");
  assert.equal(original.logged.children[0].dataset.mutationId, undefined, "queued never calls send, so the chip has no id yet");

  const fresh = replaceLoggingCard(harness, original.card);
  assert.equal(fresh.logged.children.length, 1, "the queued chip is reprojected onto the new card");
  assert.equal(fresh.logged.children[0].dataset.pending, "1");
  assert.equal(fresh.logged.children[0].dataset.mutationId, "mut-queued-1");

  resolveQueue();
  await flushAsync();
  assert.equal(fresh.logged.children.length, 1, "queued writes keep the visible chip");
  assert.equal(fresh.logged.children[0].dataset.pending, "1");
  assert.equal(fresh.logged.children[0].dataset.mutationId, "mut-queued-1");
  assert.equal(harness.starts.length, 1);
  assert.equal(harness.stops.length, 0, "a queued write keeps the rest — the set is durably held");
});

test("two concurrent set taps on different exercises adopt their own ids out of order", async () => {
  const resolvers = [];
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sets" && opts?.method === "POST") {
        return new Promise((resolve) => { resolvers.push(resolve); });
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  const bench = addLoggingCard(harness.rootEl, "Bench");
  const squat = addLoggingCard(harness.rootEl, "Squat");
  harness.controller.wireLogRow(bench.row, harness.deps);
  harness.controller.wireLogRow(squat.row, harness.deps);

  bench.button.click();
  squat.button.click();
  await flushAsync();
  assert.equal(resolvers.length, 2);
  assert.equal(bench.logged.children[0].dataset.pending, "1");
  assert.equal(squat.logged.children[0].dataset.pending, "1");

  resolvers[1]({ ok: true, id: 22, set_number: 1, weight: 20, reps: 8, rir: 2, date: "2026-06-30" });
  await flushAsync();
  assert.equal(squat.logged.children[0].dataset.set, "22");
  assert.equal(bench.logged.children[0].dataset.set, "", "the first chip waits on its own response");

  resolvers[0]({ ok: true, id: 11, set_number: 1, weight: 20, reps: 8, rir: 2, date: "2026-06-30" });
  await flushAsync();
  assert.equal(bench.logged.children[0].dataset.set, "11");
  assert.equal(squat.logged.children[0].dataset.set, "22");
});

test("undoing a refused skip leaves the card restored", async () => {
  let resolveSkip;
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sessions/skip" && opts?.method === "POST") {
        return new Promise((resolve) => { resolveSkip = resolve; });
      }
      if (path === "/sessions/skip" && opts?.method === "DELETE") {
        return { ok: false, error: "not skipped" };
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  const card = harness.rootEl.appendChild(new FakeElement("article", { className: "ex", dataset: { card: "Squat" } }));
  const skip = card.appendChild(new FakeElement("button", {
    className: "ex-skip",
    dataset: { skip: encodeURIComponent("Squat") },
  }));
  const addex = harness.rootEl.appendChild(new FakeElement("div", { className: "addex" }));
  const line = harness.rootEl.appendChild(new FakeElement("div", { id: "skipLine", className: "skipline skipline-empty" }));
  line.appendChild(new FakeElement("span", { className: "skipline-names" }));

  harness.controller.wireSkips(harness.deps);
  skip.click(); // arms
  skip.click(); // confirms
  await flushAsync();
  assert.equal(card.isConnected, false);

  harness.toasts.at(-1).options.onAction();
  await flushAsync();
  assert.equal(card.isConnected, true, "Undo restored the card while the skip was in flight");
  assert.equal(harness.rootEl.children.indexOf(card) < harness.rootEl.children.indexOf(addex), true);

  resolveSkip({ ok: false, error: "sets logged" });
  await flushAsync();

  assert.equal(card.isConnected, true, "a refused skip's Undo does not collapse the card again");
  assert.equal(harness.requests.filter((request) => request.opts?.method === "DELETE").length, 0);
});

test("Finish on a partial log asks once, softly, and the second tap finishes", async () => {
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sessions/88/finish" && opts?.method === "POST") {
        return { id: 88, date: "2026-06-30", finished_at: "2026-06-30T15:00:00Z", sets: [], summary: { sets: 1 } };
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  harness.deps.state.tab = "session";
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "plansurface" }));
  surface.appendChild(new FakeElement("textarea", { id: "sessNotes", value: "" }));
  const finish = surface.appendChild(new FakeElement("button", { id: "finishBtn" }));
  const { card } = addLoggingCard(harness.rootEl);
  card.querySelector("[data-prog]").textContent = "1 / 11 sets";

  harness.controller.wireSessionSurface({ session: { id: 88, date: "2026-06-30" }, hasLoggedSets: true }, harness.deps);
  finish.click();
  await flushAsync();
  assert.deepEqual(harness.requests.map((request) => request.path), [], "the first tap only asks");
  assert.equal(finish.textContent, "Finish anyway");
  assert.match(harness.rootEl.querySelector("[data-finishstat]").textContent, /Finish with 1 of 11 sets in\?/);

  finish.click();
  await flushAsync();
  assert.deepEqual(harness.requests.map((request) => request.path), ["/sessions/88/finish"], "never a gate");
});

test("Log more on Today's done card lands in the reopened session, not back on Today", async () => {
  const harness = loadController({
    apiImpl: async (path, opts) => {
      if (path === "/sessions/44/reopen" && opts?.method === "POST") {
        return { id: 44, date: "2026-06-30", finished_at: null, sets: [{ exercise: "Push-up" }] };
      }
      throw new Error(`unexpected request: ${opts?.method || "GET"} ${path}`);
    },
  });
  harness.deps.state.tab = "today";
  const surface = harness.rootEl.appendChild(new FakeElement("div", { className: "sessiondone" }));
  const reopen = surface.appendChild(new FakeElement("button", { id: "reopenBtn" }));
  harness.controller.wireSessionSurface({
    session: { id: 44, date: "2026-06-30", finished_at: "2026-06-30T15:00:00Z", sets: [{ exercise: "Push-up" }] },
    hasLoggedSets: true,
  }, harness.deps);

  reopen.click();
  await flushAsync();
  assert.equal(harness.deps.state.tab, "session", "one tap reaches the session screen");
  assert.deepEqual(plain(harness.deps.state.planReveal), { date: "2026-06-30", on: true });
  assert.deepEqual(harness.renders, [], "no Today repaint to tap through");
});

// ---- The resume incident (2026-11-23): sets the server saved never leave the screen ----
// Three sets each on two lifts, one of them off-plan (Machine Chest Press in for a skipped
// bench), then the surface rebuilt from a read that began before those writes landed.

// A server that answers POST /sets like logSetByName (its own id, set number, date).
function setServer(seed = []) {
  const rows = [...seed];
  let nextId = Math.max(100, ...rows.map((row) => row.id));
  const apiImpl = async (path, opts) => {
    if (path === "/sets" && opts?.method === "POST") {
      const body = JSON.parse(opts.body);
      const row = {
        id: ++nextId,
        session_id: 77,
        date: body.date,
        exercise: body.exercise,
        set_number: rows.filter((r) => r.exercise === body.exercise).length + 1,
        weight: body.weight,
        reps: body.reps,
        rir: body.rir,
        duration_sec: null,
      };
      rows.push(row);
      return row;
    }
    if (path.startsWith("/sets/") && opts?.method === "DELETE") {
      const id = Number(path.slice("/sets/".length));
      const index = rows.findIndex((row) => row.id === id);
      if (index >= 0) rows.splice(index, 1);
      return { deleted: index >= 0 ? 1 : 0 };
    }
    return { ok: true };
  };
  return { rows, apiImpl, truth: () => ({ id: 77, date: "2026-06-30", sets: rows.map((row) => ({ ...row })) }) };
}

// What renderSession does with a read: the loader lays the ledger over it
// (CairnSessionSetLedger.merge), the renderer draws a card per planned lift, per logged
// off-plan lift and per pending off-plan lift (prunePendingOffPlan), each with its chips,
// and wireSessionSurface wires the result.
function paintSession(harness, read, plan = ["Push-up"]) {
  const { context, deps, rootEl } = harness;
  const session = context.CairnSessionSetLedger.merge(read, deps.state);
  rootEl.children = [];
  const sets = (session && session.sets) || [];
  const has = (list, name) => list.some((other) => other.toLowerCase() === String(name).toLowerCase());
  const names = [...plan];
  for (const set of sets) if (!has(names, set.exercise)) names.push(set.exercise);
  deps.state.pendingOffPlan ??= {};
  const pending = deps.state.pendingOffPlan[deps.state.logDate] || [];
  deps.state.pendingOffPlan[deps.state.logDate] = pending.filter((p) => !has(names, p.name));
  for (const p of deps.state.pendingOffPlan[deps.state.logDate]) names.push(p.name);
  const cards = {};
  for (const name of names) {
    const { card, logged } = addLoggingCard(rootEl, name);
    for (const set of sets.filter((s) => String(s.exercise).toLowerCase() === name.toLowerCase())) {
      const tpl = new FakeTemplate();
      tpl.innerHTML = deps.sessionStatus.setChipHtml(set);
      logged.appendChild(tpl.content.firstElementChild);
    }
    cards[name] = card;
  }
  harness.controller.wireSessionSurface({ session, hasLoggedSets: sets.length > 0 }, deps);
  return { session, cards };
}

const chipIds = (card) => card.querySelectorAll("[data-logged] .chip").map((chip) => chip.dataset.set);

async function logOn(card, times = 1) {
  for (let i = 0; i < times; i++) {
    card.querySelector(".logbtn").click();
    await flushAsync();
  }
}

test("the resume incident: a rebuild from a read older than the sets still shows all six, the off-plan lift's too", async () => {
  const server = setServer();
  const harness = loadController({ apiImpl: server.apiImpl });
  harness.deps.state.tab = "session";
  harness.deps.state.pendingOffPlan = { "2026-06-30": [{ name: "Machine Chest Press" }] };
  const stale = { id: 77, date: "2026-06-30", sets: [] };
  let { cards } = paintSession(harness, stale);
  await logOn(cards["Push-up"], 3);
  await logOn(cards["Machine Chest Press"], 3);
  assert.equal(server.rows.length, 6, "the server holds all six");

  // A read that carries them prunes the off-plan lift's pending card (it is logged now)…
  ({ cards } = paintSession(harness, server.truth()));
  assert.deepEqual(plain(harness.deps.state.pendingOffPlan["2026-06-30"]), []);
  // …then the phone comes back and the surface is rebuilt from a read that predates them.
  ({ cards } = paintSession(harness, stale));
  assert.deepEqual(chipIds(cards["Push-up"]), ["101", "102", "103"]);
  assert.deepEqual(chipIds(cards["Machine Chest Press"]), ["104", "105", "106"], "the off-plan lift keeps its card and its sets");
  assert.equal(harness.renders.length, 0, "no extra read was needed");
  // Each chip carries its real id, so its × still deletes the row.
  assert.equal(cards["Push-up"].querySelector("[data-del]").dataset.del, "101");
});

test("a set POST answering AFTER the rebuild's read began still ends with its chip", async () => {
  let resolveSet;
  const server = setServer();
  const harness = loadController({
    apiImpl: (path, opts) => (path === "/sets" && opts?.method === "POST"
      ? new Promise((resolve) => { resolveSet = () => resolve(server.apiImpl(path, opts)); })
      : server.apiImpl(path, opts)),
  });
  harness.deps.state.tab = "session";
  const { cards } = paintSession(harness, { id: 77, date: "2026-06-30", sets: [] });
  cards["Push-up"].querySelector(".logbtn").click();
  await flushAsync();
  // The rebuild's read is taken now (the ledger is laid over it before the POST answers)…
  const read = harness.context.CairnSessionSetLedger.merge({ id: 77, date: "2026-06-30", sets: [] }, harness.deps.state);
  // …the POST answers and the outbox lets it go…
  resolveSet();
  await flushAsync();
  // …and only then does the rebuilt surface paint, from that read.
  harness.rootEl.children = [];
  const { card } = addLoggingCard(harness.rootEl, "Push-up");
  harness.controller.wireSessionSurface({ session: read, hasLoggedSets: false }, harness.deps);
  assert.deepEqual(chipIds(card), ["101"], "the server's answer puts the chip back with its id");
  assert.equal(card.querySelector(".chip").dataset.pending, undefined, "a saved set, not a pending one");
});

test("a saved set whose lift has no card yet asks for one more read, once", async () => {
  const server = setServer();
  const harness = loadController({ apiImpl: server.apiImpl });
  harness.deps.state.tab = "session";
  harness.deps.state.pendingOffPlan = { "2026-06-30": [{ name: "Machine Chest Press" }] };
  const { cards } = paintSession(harness, { id: 77, date: "2026-06-30", sets: [] });
  await logOn(cards["Machine Chest Press"], 1);
  harness.deps.state.pendingOffPlan["2026-06-30"] = [];
  // A surface drawn from a read taken before the set saved: no card for the off-plan lift.
  harness.rootEl.children = [];
  addLoggingCard(harness.rootEl, "Push-up");
  harness.controller.wireSessionSurface({ session: { id: 77, date: "2026-06-30", sets: [] }, hasLoggedSets: false }, harness.deps);
  harness.controller.wireSessionSurface({ session: { id: 77, date: "2026-06-30", sets: [] }, hasLoggedSets: false }, harness.deps);
  assert.deepEqual(plain(harness.renders.filter((opts) => opts.soft)), [{ soft: true }], "one soft repaint draws the card");
});

test("a pending set on an off-plan lift keeps its card and chip through a repaint", async () => {
  const harness = loadController();
  harness.deps.state.tab = "session";
  // The set waits in the outbox (offline); no read has ever listed the lift.
  harness.outbox.push({
    id: "m-1",
    kind: "set",
    session_date: "2026-06-30",
    body: { exercise: "Machine Chest Press", weight: 90, reps: 10, date: "2026-06-30" },
  });
  harness.deps.state.pendingOffPlan = {};
  const { cards } = paintSession(harness, { id: 77, date: "2026-06-30", sets: [] });
  const card = cards["Machine Chest Press"];
  assert.ok(card, "the off-plan lift still has a card");
  const chips = card.querySelectorAll("[data-logged] .chip");
  assert.equal(chips.length, 1);
  assert.equal(chips[0].dataset.pending, "1");
  assert.equal(chips[0].dataset.mutationId, "m-1");
});

test("a re-entered set the screen had missed is flagged, with one tap to remove the repeats", async () => {
  // Sets 1–3 were saved, but the screen showed an empty card; the athlete logs them again.
  const seed = [1, 2, 3].map((n) => ({
    id: 100 + n, session_id: 77, date: "2026-06-30", exercise: "Push-up", set_number: n, weight: 20, reps: 8, rir: 2, duration_sec: null,
  }));
  const server = setServer(seed);
  const harness = loadController({ apiImpl: server.apiImpl });
  harness.deps.state.tab = "session";
  let { cards } = paintSession(harness, { id: 77, date: "2026-06-30", sets: [] });
  await logOn(cards["Push-up"], 3);
  assert.equal(server.rows.length, 6);

  // The true session arrives: sets 104–106 repeat 101–103.
  ({ cards } = paintSession(harness, server.truth()));
  const card = cards["Push-up"];
  const flagged = card.querySelectorAll("[data-logged] .chip").filter((chip) => chip.dataset.repeat === "1");
  assert.deepEqual(flagged.map((chip) => chip.dataset.set), ["104", "105", "106"]);
  const line = card.querySelector("[data-repeat-line]");
  assert.match(line.textContent, /These 3 sets match ones already saved/);

  line.querySelector("[data-repeat-remove]").click();
  await flushAsync();
  assert.deepEqual(
    harness.requests.filter((r) => r.opts?.method === "DELETE").map((r) => r.path),
    ["/sets/104", "/sets/105", "/sets/106"],
  );
  assert.deepEqual(chipIds(card), ["101", "102", "103"]);
  assert.deepEqual(server.rows.map((row) => row.id), [101, 102, 103]);
  ({ cards } = paintSession(harness, server.truth()));
  assert.equal(cards["Push-up"].querySelector("[data-repeat-line]"), null, "nothing left to flag");
  assert.deepEqual(chipIds(cards["Push-up"]), ["101", "102", "103"], "a removed repeat never comes back");
});

test("an ordinary run of identical sets is never flagged, and Keep sticks", async () => {
  const seed = [{ id: 101, session_id: 77, date: "2026-06-30", exercise: "Push-up", set_number: 1, weight: 20, reps: 8, rir: 2, duration_sec: null }];
  const server = setServer(seed);
  const harness = loadController({ apiImpl: server.apiImpl });
  harness.deps.state.tab = "session";
  // Shown: the saved set is on screen, and two more identical sets follow it.
  let { cards } = paintSession(harness, server.truth());
  await logOn(cards["Push-up"], 2);
  ({ cards } = paintSession(harness, server.truth()));
  assert.equal(cards["Push-up"].querySelector("[data-repeat-line]"), null, "every set was on screen when the next was entered");

  // Now the screen misses all three and a fourth identical one is entered — then kept.
  ({ cards } = paintSession(harness, { id: 77, date: "2026-06-30", sets: [] }));
  harness.context.CairnSessionSetLedger.reset();
  ({ cards } = paintSession(harness, { id: 77, date: "2026-06-30", sets: [] }));
  await logOn(cards["Push-up"], 1);
  ({ cards } = paintSession(harness, server.truth()));
  const line = cards["Push-up"].querySelector("[data-repeat-line]");
  assert.ok(line, "the fourth set matches one the screen had missed");
  line.querySelector("[data-repeat-keep]").click();
  ({ cards } = paintSession(harness, server.truth()));
  assert.equal(cards["Push-up"].querySelector("[data-repeat-line]"), null, "Keep is remembered");
});

test("a saved set leaves the ledger only when this device deletes it", async () => {
  const server = setServer();
  const harness = loadController({ apiImpl: server.apiImpl });
  harness.deps.state.tab = "session";
  let { cards } = paintSession(harness, { id: 77, date: "2026-06-30", sets: [] });
  await logOn(cards["Push-up"], 2);
  ({ cards } = paintSession(harness, { id: 77, date: "2026-06-30", sets: [] }));
  cards["Push-up"].querySelector('.chip[data-set="102"]').querySelector("[data-del]").click();
  await flushAsync();
  ({ cards } = paintSession(harness, { id: 77, date: "2026-06-30", sets: [] }));
  assert.deepEqual(chipIds(cards["Push-up"]), ["101"]);
});

// A read may be BEHIND a saved set for a while (a resume, a replay), never forever: once the
// trust window has passed, a read that lacks the set is the newer truth (it was deleted from
// another device or an AI app), and the screen follows the server.
test("a saved set a read still lacks is kept for the trust window, then the read wins", async () => {
  const server = setServer();
  const harness = loadController({ apiImpl: server.apiImpl });
  harness.deps.state.tab = "session";
  let { cards } = paintSession(harness, { id: 77, date: "2026-06-30", sets: [] });
  await logOn(cards["Push-up"], 1);
  ({ cards } = paintSession(harness, { id: 77, date: "2026-06-30", sets: [] }));
  assert.deepEqual(chipIds(cards["Push-up"]), ["101"], "minutes later the stale read still shows it");
  // The page's own clock (its realm's Date), moved past the window.
  vm.runInContext("{ const now = Date.now; Date.now = () => now() + 21 * 60 * 1000; }", harness.context);
  ({ cards } = paintSession(harness, { id: 77, date: "2026-06-30", sets: [] }));
  assert.deepEqual(chipIds(cards["Push-up"]), [], "past the window the server's read is the truth");
});
