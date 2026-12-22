import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

class FakeElement {
  constructor(tag = "div", attrs = {}) {
    this.tag = tag;
    this.children = [];
    this.dataset = attrs.dataset ? { ...attrs.dataset } : {};
    this.listeners = new Map();
    this.parentElement = null;
    this.style = {};
    this.id = attrs.id || "";
    this.className = attrs.className || "";
    this._innerHTML = "";
    this.disabled = false;
  }

  set innerHTML(value) {
    this._innerHTML = String(value || "");
    this.children = [];
    for (const id of ["askForm", "exType", "exDelete"]) {
      if (this._innerHTML.includes(`id="${id}"`)) this.appendChild(new FakeElement("button", { id }));
    }
    if (this._innerHTML.includes("data-exercise-explain")) {
      const exercise = this._innerHTML.match(/data-exercise="([^"]*)"/)?.[1] || "";
      this.appendChild(new FakeElement("section", { dataset: { exercise } }));
    }
  }

  get innerHTML() {
    return this._innerHTML;
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }

  click() {
    const result = [];
    for (const handler of this.listeners.get("click") || []) {
      result.push(handler({ target: this, currentTarget: this, preventDefault() {} }));
    }
    return result.at(-1);
  }

  matches(selector) {
    if (selector === ".ex, .prog-row") {
      const classes = this.className.split(/\s+/);
      return classes.includes("ex") || classes.includes("prog-row");
    }
    if (selector === "[data-guide]") return this.dataset.guide != null;
    if (selector === "[data-exercise-explain]") return this.dataset.exercise != null;
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    if (selector.startsWith(".")) return this.className.split(/\s+/).includes(selector.slice(1));
    return false;
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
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

  replaceWith(next) {
    if (!this.parentElement) return;
    const index = this.parentElement.children.indexOf(this);
    if (index >= 0) {
      next.parentElement = this.parentElement;
      this.parentElement.children.splice(index, 1, next);
    }
    this.parentElement = null;
  }
}

class FakeTemplate extends FakeElement {
  constructor() {
    super("template");
    this.content = { firstElementChild: null };
  }

  set innerHTML(value) {
    this._innerHTML = String(value || "");
    const exercise = this._innerHTML.match(/data-exercise="([^"]*)"/)?.[1] || "";
    const child = new FakeElement("section", { dataset: { exercise } });
    child._innerHTML = this._innerHTML;
    this.content.firstElementChild = child;
  }
}

class FakeDocument {
  constructor() {
    this.body = new FakeElement("body");
  }

  createElement(tag) {
    return tag === "template" ? new FakeTemplate() : new FakeElement(tag);
  }

  querySelector(selector) {
    return this.body.querySelector(selector);
  }
}

function escapeHtml(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function loadController() {
  const document = new FakeDocument();
  const context = {
    Array,
    JSON,
    Math,
    Number,
    Object,
    Promise,
    Set,
    String,
    decodeURIComponent,
    encodeURIComponent,
    window: null,
    globalThis: null,
    document,
    // The guide layer renders through the shared escaping + authed-URL globals.
    escHtml: escapeHtml,
    escAttr: escapeHtml,
    withToken: (url) => url,
  };
  context.window = context;
  context.globalThis = context;
  for (const script of [
    "exercise-detail-data-client.js",
    "exercise-detail-explanation-client.js",
    "exercise-guide-client.js",
    "exercise-detail-render-client.js",
    "exercise-detail-actions-client.js",
    "exercise-detail-controller.js",
  ]) {
    vm.runInNewContext(readFileSync(join(root, "public/js", script), "utf8"), context);
  }
  return { context, document };
}

function exerciseDeps(overrides = {}) {
  const requests = [];
  const toasts = [];
  let mounted = null;
  let closed = 0;
  let rendered = 0;
  let chat = "";
  const deps = {
    root: new FakeElement("section"),
    state: { tab: "today", exModes: {} },
    api: async (path, opts) => {
      requests.push({ path, opts });
      if (overrides.api) return overrides.api(path, opts);
      if (path.endsWith("/explanation")) return { ok: true, explanation: { setup: "fresh setup" }, stale: false };
      return {
        found: true,
        name: "Push-up",
        muscle_group: "chest",
        unit: "lb",
        recent: [{ date: "2026-06-30", weight: 0, reps: 12, rir: 2, pr: true }],
        progress: { points: [{ best1rm: 10 }, { best1rm: 20 }] },
        appears: [{ day_number: 1, day_name: "Upper <A>" }],
        cues: "Brace <tight>",
      };
    },
    art: () => "<svg></svg>",
    artImg: (_kind, name) => `<img alt="${escapeHtml(name)}">`,
    closeDetail: () => { closed += 1; },
    escapeHtml,
    exerciseDetail: {
      explanation: (row) => ({ setup: `Setup ${row?.name || ""}` }),
      explanationHtml: (row, explanation) => `<section data-exercise-explain data-exercise="${escapeHtml(row?.name || "")}">${escapeHtml(explanation?.setup || "loading")}</section>`,
      validExplanationPayload: (payload) => Boolean(payload && payload.ok && payload.explanation),
    },
    fmtDur: (seconds) => `${seconds}s`,
    fmtWeight: (weight) => `${weight}lb`,
    gotoChatWith: (message) => { chat = message; },
    mountDetail: (html) => {
      mounted = new FakeElement("div");
      mounted.innerHTML = html;
      return mounted;
    },
    openDetailFrom: (_fromEl, build) => build(),
    postExerciseMode: async (_name, mode) => ({ ok: true, mode }),
    renderToday: () => { rendered += 1; },
    runCountUps: () => {},
    sparklineSvg: () => "<svg class='spark'></svg>",
    toast: (message) => toasts.push(message),
    wireDetailCommon: () => {},
  };
  return {
    deps,
    requests,
    toasts,
    get mounted() { return mounted; },
    get closed() { return closed; },
    get rendered() { return rendered; },
    get chat() { return chat; },
  };
}

test("the UI shell wires guide buttons once, and only a tap loads and opens the exercise sheet", async () => {
  const js = readFileSync(join(root, "public/js/02-ui.js"), "utf8");
  const wiring = js.slice(js.indexOf("function openExerciseDetail("), js.indexOf("function foodDetailDeps("));
  assert.match(wiring, /function wireGuides\(/);
  const bundles = [];
  const opened = [];
  const toasts = [];
  const view = new FakeElement("section");
  const context = {
    decodeURIComponent,
    String,
    view,
    exerciseDetailDeps: (exerciseDetail) => ({ exerciseDetail }),
    toast: (message) => toasts.push(message),
    withBundle: async (name, fn) => {
      bundles.push(name);
      // The sheet's globals exist only once its bundle has loaded.
      context.CairnExerciseDetail = { loaded: true };
      context.CairnExerciseDetailController = { openExerciseModal: (...args) => opened.push(args) };
      return fn();
    },
  };
  vm.runInNewContext(wiring, context);
  const card = new FakeElement("article", { className: "ex" });
  const tile = card.appendChild(new FakeElement("div", { className: "artile" }));
  const guide = card.appendChild(new FakeElement("button", { dataset: { guide: encodeURIComponent("Push-up") } }));
  view.appendChild(card);

  context.wireGuides();
  context.wireGuides(null);
  assert.equal(tile.style.cursor, "pointer");
  assert.deepEqual(bundles, [], "wiring alone loads nothing");

  guide.click();
  tile.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(bundles, ["exercise-detail", "exercise-detail"], "one open per tap, however often it was wired");
  assert.equal(opened.length, 2);
  for (const [name, from, deps] of opened) {
    assert.equal(name, "Push-up");
    assert.equal(from, tile);
    assert.deepEqual(deps.exerciseDetail, { loaded: true });
  }
  assert.deepEqual(toasts, []);

  // Offline before the bundle was ever fetched: the tap says so instead of doing nothing.
  context.withBundle = async () => {
    throw new Error("failed to load");
  };
  guide.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(toasts, ["Couldn't open that exercise — check your connection"]);
});

test("exercise detail controller hydrates and replaces matching explanations", async () => {
  const { context, document } = loadController();
  const harness = exerciseDeps();
  const host = new FakeElement("div");
  host.innerHTML = '<section data-exercise-explain data-exercise="Push-up">old</section>';
  document.body.appendChild(host);

  await context.CairnExerciseDetailController.hydrateExerciseExplanation(host, { name: "Push-up" }, harness.deps);

  assert.equal(harness.requests[0].path, "/exercise/Push-up/explanation");
  assert.match(host.querySelector("[data-exercise-explain]").innerHTML, /fresh setup/);
});

test("exercise detail controller action buttons route through injected dependencies", async () => {
  const { context } = loadController();
  const harness = exerciseDeps({
    api: async (path, opts) => {
      harness.requests.push({ path, opts });
      if (path === "/exercises/Push-up") return { ok: true };
      if (path.endsWith("/explanation")) return { ok: false };
      return { found: true, name: "Push-up", muscle_group: "chest", mode: "reps", recent: [], progress: { points: [] } };
    },
  });

  await context.CairnExerciseDetailController.openExerciseModal("Push-up", null, harness.deps);
  harness.mounted.querySelector("#askForm").click();
  assert.equal(harness.closed, 1);
  assert.match(harness.chat, /perform Push-up/);

  await harness.mounted.querySelector("#exType").click();
  assert.equal(harness.deps.state.exModes["Push-up"], "timed");
  assert.equal(harness.rendered, 1);

  await harness.mounted.querySelector("#exDelete").click();
  assert.equal(harness.requests.at(-1).path, "/exercises/Push-up");
  assert.equal(harness.requests.at(-1).opts.method, "DELETE");
  assert.match(harness.toasts.at(-1), /Deleted Push-up/);
});

function detailPayload(extra = {}) {
  return { found: true, name: "Push-up", muscle_group: "chest", mode: "reps", recent: [], progress: { points: [] }, ...extra };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("exercise detail paints the cached explanation from the detail payload with no extra request", async () => {
  const { context } = loadController();
  const harness = exerciseDeps({
    api: async (path) => {
      if (path.endsWith("/explanation")) throw new Error("no explanation request expected");
      return detailPayload({ explanation: { setup: "cached setup", move: "m", feel: "f" }, explanation_stale: false });
    },
  });

  await context.CairnExerciseDetailController.openExerciseModal("Push-up", null, harness.deps);
  await flush();

  assert.match(harness.mounted.innerHTML, /cached setup/);
  assert.doesNotMatch(harness.mounted.innerHTML, /loading/, "never the default template when one is cached");
  assert.deepEqual(harness.requests.map((row) => row.path), ["/exercise/Push-up"]);
});

test("a stale explanation paints immediately and revalidates at most once per app session", async () => {
  const { context } = loadController();
  let posts = 0;
  const harness = exerciseDeps({
    api: async (path, opts) => {
      if (path.endsWith("/explanation")) {
        assert.equal(opts?.method, "POST");
        posts += 1;
        return { ok: true, explanation: { setup: "regenerated setup", move: "m", feel: "f" }, stale: false };
      }
      return detailPayload({ explanation: { setup: "old setup", move: "m", feel: "f" }, explanation_stale: true });
    },
  });

  await context.CairnExerciseDetailController.openExerciseModal("Push-up", null, harness.deps);
  await flush();
  assert.match(harness.mounted.innerHTML, /old setup/);
  assert.match(harness.mounted.querySelector("[data-exercise-explain]").innerHTML, /regenerated setup/);
  assert.equal(posts, 1);

  // Reopening (the payload still says stale) paints the session copy and never re-POSTs.
  await context.CairnExerciseDetailController.openExerciseModal("Push-up", null, harness.deps);
  await flush();
  assert.match(harness.mounted.innerHTML, /regenerated setup/);
  assert.equal(posts, 1);
});

test("a failed first-ever generation keeps the default and is not retried this session", async () => {
  const { context } = loadController();
  let posts = 0;
  const harness = exerciseDeps({
    api: async (path) => {
      if (path.endsWith("/explanation")) {
        posts += 1;
        return { ok: false };
      }
      return detailPayload({ explanation: null, explanation_stale: false });
    },
  });

  await context.CairnExerciseDetailController.openExerciseModal("Push-up", null, harness.deps);
  await flush();
  assert.match(harness.mounted.innerHTML, /loading/);
  await context.CairnExerciseDetailController.openExerciseModal("Push-up", null, harness.deps);
  await flush();
  assert.equal(posts, 1);
  assert.equal(harness.requests.filter((row) => row.path.endsWith("/explanation")).length, 1, "no GET: the payload already said none");
});

test("a payload without the explanation field falls back to GET, then serves reopenings from the session store", async () => {
  const { context } = loadController();
  const harness = exerciseDeps({
    api: async (path, opts) => {
      if (path.endsWith("/explanation")) {
        if (opts?.method === "POST") throw new Error("fresh cache needs no POST");
        return { ok: true, explanation: { setup: "server setup", move: "m", feel: "f" }, stale: false };
      }
      return detailPayload();
    },
  });

  await context.CairnExerciseDetailController.openExerciseModal("Push-up", null, harness.deps);
  await flush();
  assert.match(harness.mounted.querySelector("[data-exercise-explain]").innerHTML, /server setup/);

  await context.CairnExerciseDetailController.openExerciseModal("Push-up", null, harness.deps);
  await flush();
  assert.match(harness.mounted.innerHTML, /server setup/);
  assert.equal(harness.requests.filter((row) => row.path.endsWith("/explanation")).length, 1);
});

test("the sheet's figure is the server's read, about when it is rough, in reps for a bodyweight lift", () => {
  const context = { Object, String, Number, Array, Math };
  context.window = context;
  for (const script of ["ui-format.js", "exercise-detail-data-client.js"])
    vm.runInNewContext(readFileSync(join(root, "public/js", script), "utf8"), context);
  const deps = { escapeHtml, fmtDur: (s) => `${s}s`, fmtWeight: (w) => `${w}` };
  const read = (scale, now, words) => ({
    progress: {
      strength: { scale, now, words: { now: "", best: "", direction: "", ...words } },
      points: [{ best1rm: 260 }, { best1rm: 190, counts: false }, { best1rm: 250 }],
    },
  });
  const view = (row) => context.CairnExerciseDetailData.view(row, deps);
  const top = { weight: 225, reps: 5 };

  const loaded = view(read("load", { est: 232.4, confidence: "stale", top }, { now: "About 230 lb", direction: "Holding" }));
  assert.equal(loaded.heroVal, 230);
  assert.equal(loaded.heroLbl, "est 1RM · lb");
  assert.equal(loaded.about, true);
  assert.equal(loaded.words, "About 230 lb. Holding.");
  assert.deepEqual([...loaded.sparkVals], [260, 250]);

  const pull = view(read("bodyweight", { est: 232, confidence: "good", top: { weight: -20, reps: 7 } }));
  assert.deepEqual([pull.heroVal, pull.heroLbl, pull.about], [7, "reps with help", false]);

  // Nothing counted yet: no figure, rather than one worked out here.
  assert.equal(view(read("load", null)).heroVal, 0);
});
