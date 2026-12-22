import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function escHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escAttr(value) {
  return escHtml(value).replaceAll('"', "&quot;");
}

class FakeElement {
  constructor(tag, props = {}) {
    this.tagName = String(tag || "div").toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.className = "";
    this._textContent = "";
    this.value = "";
    this.type = "";
    this.disabled = false;
    this.hidden = false;
    this.isConnected = true;
    const self = this;
    this.classList = {
      contains: (name) => String(self.className || "").split(/\s+/).includes(name),
      add: (...names) => {
        const set = new Set(String(self.className || "").split(/\s+/).filter(Boolean));
        for (const n of names) set.add(n);
        self.className = [...set].join(" ");
      },
      remove: (...names) => {
        const set = new Set(String(self.className || "").split(/\s+/).filter(Boolean));
        for (const n of names) set.delete(n);
        self.className = [...set].join(" ");
      },
      toggle: (name, force) => {
        const has = this.classList.contains(name);
        const on = force === undefined ? !has : !!force;
        if (on) this.classList.add(name);
        else this.classList.remove(name);
        return on;
      },
    };
    Object.assign(this, props);
  }
  get textContent() {
    if (this.children.length) {
      return (this._textContent || "") + this.children.map((c) => c.textContent || "").join("");
    }
    return this._textContent || "";
  }
  set textContent(v) {
    this._textContent = String(v ?? "");
  }
  get nextSibling() {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 ? this.parentElement.children[idx + 1] || null : null;
  }
  get nextElementSibling() {
    return this.nextSibling;
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatchEvent(event) {
    const evt = typeof event === "string" ? { type: event } : event || {};
    for (const fn of this.listeners.get(evt.type) || []) {
      fn({ ...evt, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} });
    }
    return true;
  }
  click() {
    return this.dispatchEvent({ type: "click" });
  }
  appendChild(child) {
    if (!child) return child;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node && typeof node === "object" && "tagName" in node) this.appendChild(node);
    }
  }
  insertBefore(child, anchor) {
    if (!child) return child;
    child.parentElement = this;
    const idx = anchor ? this.children.indexOf(anchor) : -1;
    if (idx >= 0) this.children.splice(idx, 0, child);
    else this.children.push(child);
    return child;
  }
  after(...nodes) {
    if (!this.parentElement) return;
    let anchor = this.nextSibling;
    for (const node of nodes) {
      this.parentElement.insertBefore(node, anchor);
    }
  }
  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
  matches(selector) {
    if (selector === ".ex") return this.classList.contains("ex");
    if (selector === ".ex[data-card]") return this.classList.contains("ex") && "card" in this.dataset;
    if (selector === ".ex-lastset") return this.classList.contains("ex-lastset");
    if (selector === ".ex-repeat-btn") return this.classList.contains("ex-repeat-btn");
    if (selector === ".ex-undo-btn") return this.classList.contains("ex-undo-btn");
    if (selector === "[data-next-preview]") return "nextPreview" in this.dataset;
    if (selector === "[data-set-undo-bar]") return "setUndoBar" in this.dataset;
    if (selector === "[data-logged]") return "logged" in this.dataset;
    if (selector === "[data-finishstat]") return "finishstat" in this.dataset;
    if (selector === "[data-prog]") return "prog" in this.dataset;
    if (selector === "[data-del]") return "del" in this.dataset;
    if (selector === ".logrow") return this.classList.contains("logrow");
    if (selector === ".logbtn") return this.classList.contains("logbtn");
    if (selector === ".chip") return this.classList.contains("chip");
    const attrMatch = selector.match(/^\[data-set="([^"]+)"\]$/);
    if (attrMatch) return String(this.dataset.set || "") === attrMatch[1];
    const delMatch = selector.match(/^\[data-del="([^"]+)"\]$/);
    if (delMatch) return String(this.dataset.del || "") === delMatch[1];
    if (selector.startsWith(".")) return this.classList.contains(selector.slice(1));
    return false;
  }
  closest(selector) {
    for (let cur = this; cur; cur = cur.parentElement) {
      if (cur.matches(selector)) return cur;
    }
    return null;
  }
  querySelectorAll(selector) {
    const parts = selector.split(/\s+/).filter(Boolean);
    const matchesAll = (el, idx) => {
      if (idx < 0) return false;
      if (!el.matches(parts[idx])) return false;
      if (idx === 0) return true;
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (matchesAll(p, idx - 1)) return true;
      }
      return false;
    };
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matchesAll(child, parts.length - 1)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  focus() {}
  blur() {}
}

function loadSessionHarness(overrides = {}) {
  const doc = {
    activeElement: null,
    createElement: (tag) => {
      if (tag === "template") {
        return {
          _html: "",
          set innerHTML(v) {
            this._html = String(v);
          },
          get content() {
            const el = new FakeElement("div", { ownerDocument: doc });
            if (this._html.includes('class="chip"')) {
              el.className = "chip";
              const idMatch = this._html.match(/data-set="([^"]*)"/);
              el.dataset.set = idMatch ? idMatch[1] : "";
              const del = new FakeElement("button", { className: "xbtn chip-x", ownerDocument: doc });
              del.dataset.del = el.dataset.set;
              el.appendChild(del);
            }
            return { firstElementChild: el };
          },
        };
      }
      return new FakeElement(tag, { ownerDocument: doc });
    },
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    addEventListener: () => {},
    querySelector: () => null,
  };
  const cache = new Map();
  const context = {
    Array,
    Date,
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    HTMLElement: FakeElement,
    JSON,
    Map,
    Math,
    Number,
    Object,
    Promise,
    Set,
    String,
    console,
    clearTimeout,
    setTimeout,
    encodeURIComponent,
    decodeURIComponent,
    escHtml,
    escAttr,
    stagger: (idx) => `--i:${idx}`,
    document: doc,
    peekCached: (key) => (cache.has(key) ? { data: cache.get(key), fresh: true } : null),
    CairnSessionEntry: {
      tapWithoutBlur(button, act) {
        button._tap = act;
      },
    },
    ...overrides,
  };
  context.window = context;
  context.globalThis = context;
  for (const file of [
    "format-utils.js",
    "date-utils.js",
    "ui-format.js",
    "ui-components.js",
    "today-training-client.js",
    "today-session-status-client.js",
    "today-plan-surface-client.js",
    "today-session-repeat-client.js",
    "today-session-set-model.js",
    "today-session-set-reaction-client.js",
    "session-set-ledger.js",
    "today-session-stopwatch.js",
    "today-session-progress-client.js",
    "today-session-set-actions.js",
    "today-cards-client.js",
  ]) {
    vm.runInNewContext(readFileSync(join(root, "public/js", file), "utf8"), context);
  }
  return { context, cache, doc };
}

test("assist formatting uses CairnFmt.units().weight + 'assist' in words without negative signs or lb-to-kg conversion", () => {
  const { context } = loadSessionHarness();
  const model = context.CairnTodaySessionSetModel;
  const deps = { fmtDur: context.fmtDur };

  assert.equal(model.lastSetLineText({ weight: -30, reps: 8 }, deps), "Last time: 30 lb assist × 8");
  assert.equal(model.lastSetLineText({ weight: -20, duration_sec: 30 }, deps), "Last time: 20 lb assist × 0:30");

  context.CairnFmt.set({ weight_units: "kg" });
  const kgReps = model.lastSetLineText({ weight: -30, reps: 8 }, deps);
  assert.match(kgReps, /^Last time: 30 kg assist × 8$/);
  assert.doesNotMatch(kgReps, /-/);
  assert.doesNotMatch(kgReps, /\blb\b/);
});

test("refreshFinishStat uses configured weight units (CairnFmt.units().weight)", () => {
  const { context } = loadSessionHarness();
  const rootEl = new FakeElement("section");
  const card = rootEl.appendChild(new FakeElement("div", { className: "ex" }));
  const logged = card.appendChild(new FakeElement("div"));
  logged.dataset.logged = "";
  logged.appendChild(new FakeElement("span", { className: "chip", textContent: "#1 100 × 5" }));
  const stat = rootEl.appendChild(new FakeElement("div"));
  stat.dataset.finishstat = "";

  context.CairnFmt.set({ weight_units: "kg" });
  context.CairnTodaySessionSetActions.refreshFinishStat({
    root: rootEl,
    state: { logDate: "2026-10-06" },
    localISO: () => "2026-10-06",
  });
  assert.equal(stat.textContent, "1 sets · 500 kg logged today");
});

test("Previous and one-tap Repeat stay visible on sets 2+ via cache fallback or today's logged sets", () => {
  const { context, cache, doc } = loadSessionHarness();
  cache.set("last-set:Bench Press", { weight: 185, reps: 8, date: "2026-10-01" });

  const item = { fromPlan: true, exercise: "Bench Press", sets: 3, rep_low: 6, rep_high: 8, target_weight: 185 };
  const set1 = [{ id: "11", set_number: 1, weight: 185, reps: 8, rir: 2 }];

  // Even when `lastSet` arg is omitted on sets 2+, Previous stays visible from cached last-set.
  const htmlWithCache = context.CairnTodayCards.exerciseCardHtml(item, set1, { weight: 185, reps: 8 }, 0, null, {}, null);
  assert.match(htmlWithCache, /class="ex-lastset"/);
  assert.match(htmlWithCache, /Last time: 185 × 8/);

  // Without any prior-session cache, sets 2+ still show Previous set from today's logged sets.
  cache.delete("last-set:Bench Press");
  const htmlFromSession = context.CairnTodayCards.exerciseCardHtml(item, set1, { weight: 185, reps: 8 }, 0, null, {}, null);
  assert.match(htmlFromSession, /Previous set: 185 × 8/);

  // Repeat button uses .ex-repeat-btn (never .ex-repeat) and fills row inputs cleanly.
  const card = new FakeElement("div", { className: "ex", ownerDocument: doc });
  card.dataset.card = "Bench Press";
  const lineEl = card.appendChild(new FakeElement("div", { className: "ex-lastset", textContent: "Last time: 185 × 8", ownerDocument: doc }));
  lineEl.dataset.lastset = JSON.stringify({ weight: 185, reps: 8 });
  const row = card.appendChild(new FakeElement("div", { className: "logrow", ownerDocument: doc }));
  row.dataset.ex = encodeURIComponent("Bench Press");
  const wIn = row.appendChild(new FakeElement("input", { className: "in-w", value: "", ownerDocument: doc }));
  const rIn = row.appendChild(new FakeElement("input", { className: "in-r", value: "", ownerDocument: doc }));

  context.CairnTodaySessionSetModel.wireLastSetLine(row, null, { fmtDur: context.fmtDur, parseDur: () => null });
  const btn = card.querySelector(".ex-repeat-btn");
  assert.ok(btn, "Repeat button rendered with .ex-repeat-btn");
  assert.equal(btn.classList.contains("ex-repeat"), false);
  btn.click();
  assert.equal(wIn.value, "185");
  assert.equal(rIn.value, "8");
});

test("Next movement preview updates on active card and immediate Undo deletes logged set", async () => {
  const apiCalls = [];
  const { context, doc } = loadSessionHarness({
    runSessionMutation: async (_input, send) => ({ status: "sent", value: await send("k1") }),
  });
  const rootEl = new FakeElement("section", { ownerDocument: doc });

  const card1 = rootEl.appendChild(new FakeElement("div", { className: "ex", ownerDocument: doc }));
  card1.dataset.card = "Squat";
  const prog1 = card1.appendChild(new FakeElement("span", { textContent: "0 / 1 sets", ownerDocument: doc }));
  prog1.dataset.prog = "";
  const logged1 = card1.appendChild(new FakeElement("div", { ownerDocument: doc }));
  logged1.dataset.logged = "";
  const row1 = card1.appendChild(new FakeElement("div", { className: "logrow", ownerDocument: doc }));
  row1.dataset.ex = "Squat";
  row1.appendChild(new FakeElement("input", { className: "in-w", value: "225", ownerDocument: doc }));
  row1.appendChild(new FakeElement("input", { className: "in-r", value: "5", ownerDocument: doc }));
  const logBtn1 = row1.appendChild(new FakeElement("button", { className: "logbtn", ownerDocument: doc }));

  const card2 = rootEl.appendChild(new FakeElement("div", { className: "ex", ownerDocument: doc }));
  card2.dataset.card = "Romanian Deadlift";
  card2.appendChild(new FakeElement("span", { className: "ex-sets", textContent: "3 × 8–10", ownerDocument: doc }));
  const row2 = card2.appendChild(new FakeElement("div", { className: "logrow", ownerDocument: doc }));
  row2.dataset.ex = "Romanian%20Deadlift";
  row2.appendChild(new FakeElement("button", { className: "logbtn", ownerDocument: doc }));

  const stat = rootEl.appendChild(new FakeElement("div", { ownerDocument: doc }));
  stat.dataset.finishstat = "";

  const deps = {
    root: rootEl,
    state: { logDate: "2026-10-06", tab: "session", sessionIdsByDate: {} },
    api: async (path, opts) => {
      apiCalls.push({ path, method: opts?.method || "GET" });
      if (path === "/sets") return { ok: true, id: 77, session_id: 9, set_number: 1, weight: 225, reps: 5 };
      return { ok: true };
    },
    storeCached: () => {},
    invalidate: () => {},
    invalidateTodayProgression: () => {},
    scheduleRxRefresh: () => {},
    renderToday: () => {},
    withViewTransition: (fn) => fn(),
    viewEnter: () => {},
    startRest: () => {},
    stopRest: () => {},
    toast: () => {},
    parseDur: () => null,
    fmtDur: context.fmtDur,
    localISO: () => "2026-10-06",
    sessionStatus: {
      setChipHtml: (s) => `<span class="chip" data-set="${s.id ?? ""}">${s.weight} × ${s.reps}<button data-del="${s.id ?? ""}"></button></span>`,
    },
  };

  context.CairnTodaySessionSetActions.wireLogRow(row1, deps);
  context.CairnTodaySessionSetActions.wireLogRow(row2, deps);

  const preview1 = card1.querySelector("[data-next-preview]");
  assert.ok(preview1, "active card shows Next movement preview");
  assert.match(preview1.textContent, /Romanian Deadlift/);

  await logBtn1._tap();
  assert.equal(logged1.children.length, 1);
  assert.equal(card1.classList.contains("ex-complete"), true);
  assert.equal(card1.querySelector("[data-next-preview]"), null, "completed card drops Next preview");

  const undoBtn = rootEl.querySelector(".ex-undo-btn");
  assert.ok(undoBtn, "immediate Undo affordance rendered after set log");
  assert.equal(undoBtn.dataset.setUndo, "77");
  await undoBtn.click();
  await new Promise((r) => setTimeout(r, 0));

  assert.ok(apiCalls.some((c) => c.path === "/sets/77" && c.method === "DELETE"));
  assert.equal(logged1.children.length, 0);
  assert.equal(card1.classList.contains("ex-complete"), false);
});

test("exercise.css enforces 44px touch targets for repeat, undo, and stopwatch buttons, and progress tables have summary + range + tabular figures", () => {
  const exerciseCss = readFileSync(join(root, "src/styles/session/exercise.css"), "utf8");
  assert.match(exerciseCss, /\.ex-repeat-btn,[\s\S]*?min-height:44px/);
  assert.match(exerciseCss, /\.ex-undo-btn\{min-height:44px/);
  assert.match(exerciseCss, /\.timerbtn\{[^}]*min-height:44px/);

  const progressCss = readFileSync(join(root, "src/styles/train/progress-editorial.css"), "utf8");
  assert.match(progressCss, /\.trend-values\{[^}]*tabular-nums/);
  assert.match(progressCss, /\.trend-values-summary/);

  const context = {
    Map,
    Math,
    Number,
    Object,
    Promise,
    String,
    encodeURIComponent,
    PROGRESS_HANDLERS: {},
    PROGRESS_SEG: [],
    api: async () => ({ points: [] }),
    art: () => "",
    drawLineChart: () => {},
    runCountUps: () => {},
    segBar: () => "",
    stagger: (idx) => `--i:${idx}`,
    state: {},
    view: { innerHTML: "" },
    wireSeg: () => {},
    $: () => null,
    pollToken: 0,
    peekCached: () => null,
    setTimeout,
  };
  context.window = context;
  for (const file of ["date-utils.js", "ui-format.js", "html-utils.js", "ui-components.js", "ui-chart.js", "progress-data-client.js", "progress-components-client.js", "progress-trend-weight-client.js"]) {
    vm.runInNewContext(readFileSync(join(root, "public/js", file), "utf8"), context);
  }
  context.CairnProgressTrendWeight.paintWeightBody(
    [
      { date: "2026-06-01", weight_lb: 180 },
      { date: "2026-06-30", weight_lb: 176 },
    ],
    {},
  );
  assert.match(context.view.innerHTML, /<summary>View values · Jun 1 – Jun 30<\/summary>/);
  assert.match(context.view.innerHTML, /<p class="trend-values-summary">2 weigh-ins \(Jun 1 – Jun 30\): 180 lb to 176 lb \(−4 lb\)\.<\/p>/);
  assert.match(context.view.innerHTML, /<caption>Weight · Jun 1 – Jun 30 · newest first<\/caption>/);
});

test("fmtAssistLoad keeps kg athletes in raw gym units without lb-to-kg conversion", () => {
  const ctx = {
    Math,
    Number,
    String,
    Object,
    Array,
    JSON,
    CairnFmt: {
      units: () => ({ weight: "kg", distance: "km" }),
      weight: (v) => `${Math.round(Number(v) * 0.45359237 * 10) / 10} kg`,
    },
    humanDate: () => "last week",
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInNewContext(readFileSync(join(root, "public/js/today-session-set-model.js"), "utf8"), ctx);
  const text = ctx.CairnTodaySessionSetModel.lastSetLineText(
    { weight: -30, reps: 8, date: "2026-06-10" },
    { fmtDur: (s) => `${s}s` },
  );
  assert.equal(text, "Last time: 30 kg assist × 8 · last week");
});
