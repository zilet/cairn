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

function hasClass(el, className) {
  return String(el.className || "").split(/\s+/).includes(className);
}

class FakeElement {
  constructor(tag = "div", attrs = {}) {
    this.tag = tag;
    this.children = [];
    this.dataset = { ...(attrs.dataset || {}) };
    this.listeners = new Map();
    this.parentElement = null;
    this._innerHTML = "";
    this.id = attrs.id || "";
    this.value = attrs.value || "";
    this.className = attrs.className || "";
    this.textContent = "";
    this.disabled = Boolean(attrs.disabled);
  }

  set innerHTML(value) {
    this._innerHTML = String(value || "");
    this.children = [];
    if (this._innerHTML.includes('id="planedit"')) {
      this.append(new FakeElement("div", { id: "planRedrawSlot" }));
      this.append(new FakeElement("div", { id: "planedit" }));
      this.append(new FakeElement("button", { id: "addDay" }));
      this.append(new FakeElement("div", { id: "planstatus" }));
      this.append(new FakeElement("datalist", { id: "exerciseNames" }));
      return;
    }
    // The redraw entry's own slot: the composer's textarea + button, or the in-flight
    // card, painted asynchronously from GET /plan/redraw.
    if (this.id === "planRedrawSlot") {
      const box = this._innerHTML.match(/<textarea id="planRedrawText"[^>]*>([\s\S]*?)<\/textarea>/);
      if (box) this.append(new FakeTextArea("textarea", { id: "planRedrawText", value: decodeAttr(box[1]) }));
      const go = this._innerHTML.match(/<button[^>]*id="planRedrawGo"[^>]*>/);
      if (go) {
        const posture = go[0].match(/data-posture="([^"]*)"/)?.[1] || "";
        const max = go[0].match(/data-max="([^"]*)"/)?.[1] || "";
        this.append(
          new FakeElement("button", {
            id: "planRedrawGo",
            dataset: { posture: decodeAttr(posture), max: decodeAttr(max) },
          })
        );
      }
      return;
    }
    if (this.id === "planedit") {
      if (this._innerHTML.includes('id="planEmptyStart"')) this.append(new FakeElement("button", { id: "planEmptyStart" }));
      if (this._innerHTML.includes('id="planComposeWeek"')) {
        if (this._innerHTML.includes('id="planComposeNote"')) {
          this.append(new FakeInput("input", { id: "planComposeNote", className: "form-input plan-empty-note" }));
        }
        this.append(new FakeElement("button", { id: "planComposeWeek", className: "draftbtn plan-empty-compose" }));
      }
      this.parsePlanEditorHtml(this._innerHTML);
    }
  }

  get innerHTML() {
    return this._innerHTML;
  }

  append(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  parsePlanEditorHtml(html) {
    for (const match of html.matchAll(/data-editday="([^"]+)"/g)) {
      this.append(new FakeElement("button", { dataset: { editday: match[1] } }));
    }
    for (const match of html.matchAll(/data-trainday="([^"]+)"/g)) {
      this.append(new FakeElement("button", { dataset: { trainday: match[1] } }));
    }

    const dayBlocks = html.split(/(?=<div class="pday" data-d=")/g).filter((block) => block.startsWith('<div class="pday"'));
    for (const block of dayBlocks) {
      const dayIndex = block.match(/<div class="pday" data-d="([^"]+)"/)?.[1] || "0";
      const day = this.append(new FakeElement("div", { className: "pday", dataset: { d: dayIndex } }));
      this.appendInputMatches(day, block, ["pday-name", "pday-focus"]);
      this.appendButtons(day, block);

      const itemBlocks = block.split(/(?=<div class="pitem)/g).filter((part) => part.startsWith('<div class="pitem'));
      for (const itemBlock of itemBlocks) {
        const className = itemBlock.match(/<div class="([^"]*pitem[^"]*)"/)?.[1] || "pitem";
        const data = {
          d: itemBlock.match(/data-d="([^"]+)"/)?.[1] || dayIndex,
          i: itemBlock.match(/data-i="([^"]+)"/)?.[1] || "0",
          kind: itemBlock.match(/data-kind="([^"]+)"/)?.[1] || "strength",
        };
        const item = day.append(new FakeElement("div", { className, dataset: data }));
        this.appendInputMatches(item, itemBlock, ["pi-ex", "pi-km", "pi-min", "pi-zone", "pi-ivl", "pi-sets", "pi-lo", "pi-hi", "pi-tw", "pi-wu", "pi-note"]);
        this.appendButtons(item, itemBlock);
      }
    }
  }

  appendInputMatches(parent, html, classes) {
    for (const className of classes) {
      const match = html.match(new RegExp(`<input class="${className}"[^>]*value="([^"]*)"`, "m"));
      if (match) parent.append(new FakeInput("input", { className, value: decodeAttr(match[1]) }));
    }
  }

  appendButtons(parent, html) {
    for (const match of html.matchAll(/<button([^>]*)>/g)) {
      const attrs = match[1];
      const data = {};
      for (const dataMatch of attrs.matchAll(/data-([a-z]+)="([^"]*)"/g)) data[dataMatch[1]] = decodeAttr(dataMatch[2]);
      if (!Object.keys(data).length) continue;
      parent.append(new FakeElement("button", { dataset: data, disabled: /\bdisabled\b/.test(attrs) }));
    }
  }

  addEventListener(type, handler) {
    this.listeners.set(type, handler);
  }

  click() {
    const handler = this.listeners.get("click");
    return handler ? handler({ target: this, currentTarget: this }) : undefined;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    const out = [];
    this.collect(selector, out);
    return out;
  }

  collect(selector, out) {
    if (this.matches(selector)) out.push(this);
    for (const child of this.children) child.collect(selector, out);
  }

  matches(selector) {
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    if (selector.startsWith(".")) return hasClass(this, selector.slice(1));
    const dataMatch = selector.match(/^\[data-([a-z]+)\]$/);
    if (dataMatch) return this.dataset[dataMatch[1]] != null;
    return false;
  }

  findData(key, value) {
    return this.querySelectorAll(`[data-${key}]`).find((el) => el.dataset[key] === value) || null;
  }
}

class FakeInput extends FakeElement {}
class FakeTextArea extends FakeElement {}

function loadPlanEditorController(plan) {
  const view = new FakeElement("main");
  const documentEl = new FakeElement("document");
  const requests = [];
  const invalidations = [];
  const openSessionCalls = [];
  const runOpCalls = [];
  const toasts = [];
  const activatedTabs = [];
  let dirtyCount = 0;
  let saveOptions = null;
  const context = {
    openSession: (date, options) => { openSessionCalls.push({ date, options }); return Promise.resolve(true); },
    localISO: () => "2026-07-10",
    Array,
    Math,
    Number,
    Object,
    Promise,
    Set,
    String,
    encodeURIComponent,
    console,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLInputElement: FakeInput,
    HTMLTextAreaElement: FakeTextArea,
    window: null,
    document: documentEl,
    location: { host: "example.test" },
    headerTitle: new FakeElement("h1"),
    view,
    state: { tab: "plan", plan: [] },
    pollToken: 0,
    PROGRESS_SEG: [["plan", "Plan"], ["program", "Program"]],
    PROGRESS_LINK_HANDLERS: {},
    showEnduranceTab: () => false,
    $: (selector) => view.querySelector(selector) || documentEl.querySelector(selector),
    peekCached: (key) => key === "plan" ? { data: plan, fresh: true } : null,
    cachedApi: () => Promise.resolve(plan),
    markRefreshing: () => {},
    segSkeleton: () => "<div>loading</div>",
    segBar: () => "<nav></nav>",
    planSeg: () => [],
    wireSeg: () => {},
    withToken: (path) => path,
    wireGuides: () => {},
    art: () => "<svg></svg>",
    artImg: () => "",
    fmtDur: (seconds) => `${Math.round(Number(seconds) / 60)}m`,
    fmtWeight: (weight) => `${Number(weight)} lb`,
    stagger: (index) => `--i:${index}`,
    mountSaveBar: (options) => {
      saveOptions = options;
      return {
        markDirty: () => { dirtyCount += 1; },
        save: () => options.onSave(),
      };
    },
    api: async (path, opts) => {
      requests.push({ path, opts });
      return {};
    },
    swrInvalidate: (key) => invalidations.push(key),
    // swr-cache.ts's bounded wait, as the app has it (the module's own timers stay
    // absent from this context, so the redraw poll never keeps a test alive).
    settledWithin: (reads, ms) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        Promise.allSettled(reads).then(() => {
          clearTimeout(timer);
          resolve();
        });
      }),
    // The durable-job surface the compose-week entry drives. Captured rather than
    // run, so each of the op's endings can be replayed through the recorded handlers.
    runOp: (kind, body, options) => { runOpCalls.push({ kind, body, options }); return Promise.resolve(); },
    toast: (message) => toasts.push(String(message)),
    activateTab: (name) => activatedTabs.push(String(name)),
  };
  context.window = context;
  vm.runInNewContext(readFileSync(join(root, "public/js/ui-format.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/html-utils.js"), "utf8"), context);
  // The shared strength-only filters (isCardioItem / strengthPlanItems / strengthPlanDays)
  // load ahead of the Plan bundle in the app; load the real module rather than a stub.
  vm.runInNewContext(readFileSync(join(root, "public/js/cardio-plan-client.js"), "utf8"), context);
  for (const f of ["day-detail-model", "day-glance-model", "day-detail-run-client", "day-detail-client", "day-glance-view"]) vm.runInNewContext(readFileSync(join(root, `public/js/${f}.js`), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/plan-editor-client.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/plan-editor-form-client.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/plan-head-client.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/plan-exercise-names-client.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/plan-editor-controller.js"), "utf8"), context);
  return {
    context,
    view,
    requests,
    invalidations,
    openSessionCalls,
    runOpCalls,
    toasts,
    activatedTabs,
    get dirtyCount() { return dirtyCount; },
    get saveOptions() { return saveOptions; },
  };
}

test("plan editor controller wires edit add reorder and save payload", async () => {
  const harness = loadPlanEditorController([
    {
      day_number: 1,
      name: "Upper",
      focus: "Push",
      items: [
        { kind: "strength", exercise: "Bench", sets: 3, rep_low: 5, rep_high: 5, target_weight: 185 },
        { kind: "strength", exercise: "Squat", sets: 4, rep_low: 6, rep_high: 8, target_weight: 225 },
      ],
    },
  ]);

  await harness.context.renderPlanEditor();
  harness.view.querySelector("[data-editday]").click();
  harness.view.querySelector(".pday-name").value = "Upper edited";
  harness.view.querySelector(".pday-focus").value = "Strength";
  harness.view.querySelector("[data-additem]").click();

  const added = harness.view.querySelectorAll(".pitem").at(-1);
  added.querySelector(".pi-ex").value = "Pull-up";
  added.querySelector(".pi-sets").value = "3";
  added.querySelector(".pi-lo").value = "8";
  added.querySelector(".pi-hi").value = "10";
  harness.view.querySelector("#planedit").findData("upitem", "0:2").click();

  assert.equal(harness.dirtyCount, 2);
  assert.ok(harness.saveOptions);
  assert.equal(await harness.saveOptions.onSave(), true);

  const put = harness.requests.find((request) => request.path === "/plan");
  assert.equal(put.opts.method, "PUT");
  assert.deepEqual(JSON.parse(put.opts.body), {
    days: [
      {
        day_number: 1,
        name: "Upper edited",
        focus: "Strength",
        // Every saved day declares its type: the editor saves the WHOLE week, and a
        // payload that omitted it would erase the week's rest day on any other edit.
        day_type: "training",
        items: [
          { kind: "strength", exercise: "Bench", sets: 3, rep_low: 5, rep_high: 5, target_weight: 185, note: null, warmup_sets: null, target_seconds: null },
          { kind: "strength", exercise: "Pull-up", sets: 3, rep_low: 8, rep_high: 10, target_weight: null, note: null, warmup_sets: null, target_seconds: null },
          { kind: "strength", exercise: "Squat", sets: 4, rep_low: 6, rep_high: 8, target_weight: 225, note: null, warmup_sets: null, target_seconds: null },
        ],
      },
    ],
  });
  assert.deepEqual(harness.invalidations, ["plan"]);
});

test("plan editor's exercise field gets a datalist fed from the exercise catalog, and fetches it", async () => {
  const harness = loadPlanEditorController([
    {
      day_number: 1,
      name: "Upper",
      focus: "Push",
      items: [{ kind: "strength", exercise: "Bench", sets: 3, rep_low: 5, rep_high: 5, target_weight: 185 }],
    },
  ]);
  const exerciseFetches = [];
  harness.context.cachedApi = (path) => {
    if (path === "/exercises") {
      exerciseFetches.push(path);
      return Promise.resolve([{ name: "Bench" }, { name: "Pull-up" }]);
    }
    return Promise.resolve(harness.context.state.plan);
  };

  await harness.context.renderPlanEditor();
  harness.view.querySelector("[data-editday]").click();

  // Free text still works (a genuinely new exercise is legitimate) — the field
  // just gains a `list=` pointing at the catalog datalist.
  assert.match(harness.view.innerHTML, /<datalist id="exerciseNames">/);
  assert.match(harness.view.querySelector("#planedit").innerHTML, /class="pi-ex"[^>]*list="exerciseNames"/);
  assert.deepEqual(exerciseFetches, ["/exercises"]);
});

test("the exercise catalog is asked for with the screen's first reads, not after them", async () => {
  const harness = loadPlanEditorController([
    { day_number: 1, name: "Upper", focus: "Push", items: [{ kind: "strength", exercise: "Bench", sets: 3 }] },
  ]);
  const asked = [];
  let answerPlan;
  harness.context.cachedApi = (path) => {
    asked.push(path);
    return path === "/exercises"
      ? Promise.resolve([{ name: "Bench" }])
      : new Promise((resolve) => {
          answerPlan = () => resolve(harness.context.state.plan);
        });
  };
  const painted = harness.context.renderPlanEditor();
  // The plan has not answered: the catalog read may not depend on it, or on the paint.
  assert.deepEqual([...asked].sort(), ["/exercises", "/plan"]);
  answerPlan();
  await painted;
  // It answered before the <datalist> existed, and still fills it.
  assert.match(harness.view.querySelector("#exerciseNames").innerHTML, /<option value="Bench">/);
});

test("plan editor controller saves lifts only: blank rows and any run a stale model carries never travel", () => {
  const harness = loadPlanEditorController([]);
  // Runs left the strength plan (they live in Plan -> Endurance). A model built from
  // a payload that predates that still holding a cardio row must not write it back.
  const days = harness.context.CairnPlanEditorController.serializeDays([
    {
      day_number: 8,
      name: "",
      focus: "",
      items: [
        { kind: "strength", exercise: "  " },
        { kind: "strength", exercise: " Row ", sets: 3, rep_low: 8, rep_high: 10, target_weight: null, note: " controlled ", warmup_sets: null },
        { kind: "cardio", note: "Tempo", target_zone: "Z3", target_distance_km: 6, target_duration_min: 35, interval_note: "4 x 3 min" },
      ],
    },
  ]);

  assert.deepEqual(JSON.parse(JSON.stringify(days)), [
    {
      day_number: 1,
      name: "Day 1",
      focus: null,
      day_type: "training",
      items: [
        { kind: "strength", exercise: "Row", sets: 3, rep_low: 8, rep_high: 10, target_weight: null, note: "controlled", warmup_sets: null, target_seconds: null },
      ],
    },
  ]);
});

test("an old plan's rest day and run-only day never reach the strength editor, and a save writes lift days alone", async () => {
  // Rest is the calendar and runs live in Endurance, so the editor models lift days
  // only. A payload from before the separation (a rest row, a "Long Run" day) is
  // filtered on load rather than drawn, edited or written back.
  const harness = loadPlanEditorController([
    { day_number: 1, name: "Pull", focus: "", items: [{ kind: "strength", exercise: "Row", sets: 3, rep_low: 8, rep_high: 10 }, { kind: "cardio", note: "Easy run", target_distance_km: 5 }] },
    { day_number: 2, name: "Rest", focus: "", day_type: "rest", items: [] },
    { day_number: 3, name: "Long Run", focus: "", items: [{ kind: "cardio", note: "Long run", target_distance_km: 16 }] },
  ]);
  await harness.context.renderPlanEditor();
  const html = harness.view.querySelector("#planedit").innerHTML;
  assert.match(html, /Pull/);
  assert.doesNotMatch(html, /Long Run|Easy run|Rest|cardio|data-restday|data-addcardio|data-pikind/);

  harness.view.querySelector("[data-editday]").click();
  const editing = harness.view.querySelector("#planedit").innerHTML;
  assert.doesNotMatch(editing, /\+ cardio|rest day|pi-kind|data-kind="cardio"/, "the edit view offers lifts only");
  assert.equal(await harness.saveOptions.onSave(), true);
  const put = harness.requests.find((request) => request.path === "/plan");
  const body = JSON.parse(put.opts.body);
  assert.deepEqual(body.days.map((day) => day.name), ["Pull"]);
  assert.deepEqual(body.days[0].items.map((item) => item.kind), ["strength"]);
  assert.equal(body.days[0].day_type, "training");
});

test("the Plan recovery banner announces a reshaped week — drafted asks, applied informs, null stays silent", () => {
  const harness = loadPlanEditorController([]);
  const banner = harness.context.CairnPlanEditorController.planRecoveryBannerHtml;

  // Drafted: actionable — review it, nothing changed yet.
  const drafted = banner({ state: "drafted", proposal_id: 4, summary: "Working sets <halved>, same movements." });
  assert.match(drafted, /YOUR RECOVERY WEEK/);
  assert.match(drafted, /nothing changes until you review/i);
  assert.match(drafted, /id="planRecoveryReview"/, "one tap to Drafts");
  assert.match(drafted, /Working sets &lt;halved&gt;/, "the coach's summary, escaped");

  // Upcoming in Lead mode: informed, automatic, and reversible — never an Apply ritual.
  const upcoming = banner({
    state: "upcoming",
    proposal_id: 5,
    decision_id: 8,
    effective_date: "2026-07-13",
    summary: "Working sets halved, same movement patterns.",
  });
  assert.match(upcoming, /lands automatically/i);
  assert.match(upcoming, /Hold it before then or Undo after it lands/);
  assert.doesNotMatch(upcoming, /planRecoveryReview/);

  // Applied: a calm heads-up — what this week is, what changed, when building resumes.
  const applied = banner({ state: "applied", applied_on: "2026-07-10", until: "2026-07-17", summary: "Volume −50% across all days." });
  assert.match(applied, /RECOVERY WEEK/);
  assert.match(applied, /deliberately lighter/i);
  assert.match(applied, /Volume −50% across all days\./);
  assert.match(applied, /Back to building around/i);
  assert.doesNotMatch(applied, /planRecoveryReview/, "nothing to review — it's running");

  // Null / malformed: the plan renders untouched.
  assert.equal(banner(null), "");
  assert.equal(banner({ state: "someday" }), "");
});

test("plan editor controller 'Train this day' starts logging the selected day today", async () => {
  const harness = loadPlanEditorController([
    { day_number: 1, name: "Upper", focus: "Push", items: [{ kind: "strength", exercise: "Bench", sets: 3, rep_low: 5, rep_high: 5, target_weight: 185 }] },
    { day_number: 4, name: "Lower", focus: "Squat", items: [{ kind: "strength", exercise: "Squat", sets: 4, rep_low: 5, rep_high: 5, target_weight: 245 }] },
  ]);

  await harness.context.renderPlanEditor();

  // The second day's "Train this day" preselects that plan day (day_number 4),
  // marks the pick explicit, and opens the isolated Session surface for today.
  const trainButtons = harness.view.querySelectorAll("[data-trainday]");
  assert.equal(trainButtons.length, 2, "one Train this day per plan day");
  trainButtons[1].click();

  assert.equal(harness.context.state.day, 4);
  assert.equal(harness.context.state.dayPicked, true);
  assert.equal(harness.openSessionCalls.length, 1, "opens the Session surface once");
  assert.equal(harness.openSessionCalls[0].date, "2026-07-10");
  assert.equal(harness.openSessionCalls[0].options.source, "manual_plan");
  assert.equal(harness.openSessionCalls[0].options.dayNumber, 4);
  assert.equal(harness.openSessionCalls[0].options.replace, true);
});

test("empty plan starts a durable athlete-owned open session", async () => {
  const harness = loadPlanEditorController([]);
  await harness.context.renderPlanEditor();

  const start = harness.view.querySelector("#planEmptyStart");
  assert.ok(start);
  start.click();

  assert.equal(harness.openSessionCalls.length, 1);
  assert.equal(harness.openSessionCalls[0].options.source, "athlete_override");
  assert.equal(harness.openSessionCalls[0].options.provenance.entry, "empty_plan");
});

// ---------- the blank page's way out ----------
// Every other producer refines a week that already exists, so until composeWeek the
// plan-less athlete's only route forward was hand-building seven days. These pin the
// entry that asks the team for a first week: where it appears, that it appears on the
// SAME reading of "blank" the server guards on, and that each of the op's three
// endings says something true.

test("a blank plan offers the first-week entry alongside the manual routes", async () => {
  const harness = loadPlanEditorController([]);
  await harness.context.renderPlanEditor();

  const html = harness.view.querySelector("#planedit").innerHTML;
  assert.match(html, /No days in your plan yet\./);
  assert.match(html, /Your team can shape a first week/);
  assert.match(html, /id="planComposeWeek"/, "the compose entry is present");
  assert.match(html, /id="planComposeNote"/, "the optional note input is present");
  assert.match(html, /Anything your coach should know\?/i, "the note reads as optional, not a gate");
  assert.match(html, /Shape my first week/);
  // The manual routes survive — the athlete drives, so asking the team is one option
  // among three, never the only door.
  assert.match(html, /id="planEmptyStart"/, "hand-start still offered");
  assert.match(html, /build the days yourself/i);
  // Suggestion, not a gate, and no score anywhere in the copy.
  assert.doesNotMatch(html, /you must|required|\d{1,3}\s*(?:\/\s*100|%)/i);
});

test("plan days that carry no work are still a blank page — the same predicate the server guards on", async () => {
  // A day row exists but holds nothing. The server reads this as no plan at all
  // (composeWeek's guard and the scheduler's no-op both test for a day CARRYING
  // items), so the client must not offer a compose the server would run, nor hide
  // one it would accept.
  const shell = loadPlanEditorController([{ day_number: 1, name: "Day 1", focus: "", items: [] }]);
  await shell.context.renderPlanEditor();
  const shellHtml = shell.view.querySelector("#planedit").innerHTML;
  assert.match(shellHtml, /id="planComposeWeek"/, "an empty shell day is still a blank page");
  assert.match(shellHtml, /Your plan days are still empty\./, "and the copy says so honestly");
  assert.doesNotMatch(shellHtml, /No days in your plan yet/, "it does not claim there are no days");

  // One real prescription and the entry is gone — there is a week here to evolve now.
  const real = loadPlanEditorController([
    { day_number: 1, name: "Upper", focus: "Push", items: [{ kind: "strength", exercise: "Bench", sets: 3, rep_low: 5, rep_high: 5, target_weight: 185 }] },
  ]);
  await real.context.renderPlanEditor();
  assert.doesNotMatch(real.view.querySelector("#planedit").innerHTML, /planComposeWeek/);
});

test("the first-week tap enqueues the durable compose job and never applies anything itself", async () => {
  const harness = loadPlanEditorController([]);
  await harness.context.renderPlanEditor();

  harness.view.querySelector("#planComposeWeek").click();
  await Promise.resolve();

  assert.equal(harness.runOpCalls.length, 1);
  const [call] = harness.runOpCalls;
  assert.equal(call.kind, "compose_week");
  assert.equal(call.options.path, "/program/compose-week");
  assert.equal(call.options.caption, "compose_week", "keys the job's own thinking script");
  // No note typed — an empty, optional input reads as no instruction at all.
  assert.equal(call.body.instruction, undefined, "a blank note asks for nothing extra");
  // Nothing was written from here: the draft travels the ordinary propose→apply path.
  // (The render's own banner reads are GETs and are expected; a WRITE is not.)
  const writes = harness.requests.filter((request) => request.opts?.method && request.opts.method !== "GET");
  assert.deepEqual(writes, [], "the tap issues no plan write of its own");
});

test("a typed note rides along as the compose job's instruction, trimmed", async () => {
  const harness = loadPlanEditorController([]);
  await harness.context.renderPlanEditor();

  harness.view.querySelector("#planComposeNote").value = "  I can only train 3 days  ";
  harness.view.querySelector("#planComposeWeek").click();
  await Promise.resolve();

  const [call] = harness.runOpCalls;
  assert.equal(call.body.instruction, "I can only train 3 days");
});

test("a blank or whitespace-only note still asks for nothing extra", async () => {
  const harness = loadPlanEditorController([]);
  await harness.context.renderPlanEditor();

  harness.view.querySelector("#planComposeNote").value = "   ";
  harness.view.querySelector("#planComposeWeek").click();
  await Promise.resolve();

  const [call] = harness.runOpCalls;
  assert.equal(call.body.instruction, undefined);
});

test("each ending of the compose job says something true", async () => {
  const harness = loadPlanEditorController([]);
  await harness.context.renderPlanEditor();
  harness.view.querySelector("#planComposeWeek").click();
  await Promise.resolve();
  const { options } = harness.runOpCalls[0];

  // Lead posture: a whole week is structural, so it ANNOUNCES rather than landing
  // quietly. The copy must not promise a review step this posture does not have.
  options.render({ ok: true, autonomy: { announced: true, tier: "announce" } });
  assert.match(harness.toasts.at(-1), /land your first week at the natural boundary/i);
  assert.deepEqual(harness.activatedTabs, [], "nothing to review — it stays put");

  // Review posture: the draft is waiting in the Coach segment, so go where it is.
  options.render({ ok: true, autonomy: { tier: "ask", applied: false } });
  assert.match(harness.toasts.at(-1), /drafted/i);
  assert.equal(harness.context.state.planJump, "coach");
  assert.deepEqual(harness.activatedTabs, ["plan"]);

  // The designed ok:false at 200 — a week already exists. The server's own rotating
  // sentence IS the answer, so it is spoken verbatim rather than replaced.
  const said = "You already have a training week — this one only writes the first. To change what's there, evolve it.";
  options.onFail({ ok: false, error: said });
  assert.equal(harness.toasts.at(-1), said);

  // A genuine failure with nothing to say still gets a calm, non-blaming line.
  options.onFail(null);
  assert.match(harness.toasts.at(-1), /couldn't shape a week right now/i);
});

// ---------- redraw my week ----------
// A training-STRUCTURE request used to be reachable only by knowing the magic words in
// chat. These pin the Plan tab's own door: where it appears, that a blank plan keeps the
// compose entry instead, that a reload repaints an in-flight redraw rather than losing
// it, and that a submit hands over the athlete's words and says what happens next.

// The controller's slot painting rides on a fetch promise, so let the microtask queue
// drain before reading the DOM.
async function flush(times = 6) {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

function withRedrawApi(harness, respond) {
  const calls = [];
  harness.context.api = async (path, opts) => {
    calls.push({ path, opts });
    if (path === "/plan/redraw") return respond(path, opts);
    return {};
  };
  return calls;
}

const A_WEEK = [
  {
    day_number: 1,
    name: "Upper",
    focus: "Push",
    items: [{ kind: "strength", exercise: "Bench", sets: 3, rep_low: 5, rep_high: 5, target_weight: 185 }],
  },
];

test("a week that exists gets a quiet redraw entry, in the posture the server will take", async () => {
  const harness = loadPlanEditorController(A_WEEK);
  await harness.context.renderPlanEditor();
  await flush();

  const slot = harness.view.querySelector("#planRedrawSlot");
  assert.match(slot.innerHTML, /Redraw my week/, "collapsed footnote strip at rest");
  assert.match(slot.innerHTML, /id="planRedrawText"/, "a box to say it in their own words");
  assert.match(slot.innerHTML, /id="planRedrawGo"/);
  assert.match(slot.innerHTML, /lands at the next natural boundary with Undo/, "lead posture, stated honestly");
  assert.match(slot.innerHTML, /maxlength="1000"/, "the box holds exactly what the server will keep");
  // Suggestion, not a gate, and no score anywhere in the copy.
  assert.doesNotMatch(slot.innerHTML, /you must|required|\d{1,3}\s*(?:\/\s*100|%)/i);
  assert.ok(
    harness.requests.some((request) => request.path === "/plan/redraw"),
    "the entry reads what is already standing before it paints"
  );
});

test("under review_everything the entry promises a confirm step, not an automatic landing", async () => {
  const harness = loadPlanEditorController(A_WEEK);
  withRedrawApi(harness, () => ({ posture: "asks", standing: [] }));
  await harness.context.renderPlanEditor();
  await flush();

  const slot = harness.view.querySelector("#planRedrawSlot");
  assert.match(slot.innerHTML, /waits for you to confirm/);
  assert.doesNotMatch(slot.innerHTML, /lands at the next natural boundary/);
});

test("the composer's bound is the server's, not a number the client keeps its own copy of", async () => {
  const harness = loadPlanEditorController(A_WEEK);
  withRedrawApi(harness, () => ({ posture: "lands", max_chars: 777, standing: [] }));
  await harness.context.renderPlanEditor();
  await flush();

  assert.match(harness.view.querySelector("#planRedrawSlot").innerHTML, /maxlength="777"/);
});

test("a blank plan keeps the compose entry and offers no redraw — one door to an empty room", async () => {
  const harness = loadPlanEditorController([]);
  await harness.context.renderPlanEditor();
  await flush();

  assert.equal(harness.view.querySelector("#planRedrawSlot").innerHTML, "");
  assert.deepEqual(harness.requests.filter((request) => request.path === "/plan/redraw"), []);
  assert.match(harness.view.querySelector("#planedit").innerHTML, /id="planComposeWeek"/);
});

test("an in-flight redraw repaints itself on reload instead of offering the box again", async () => {
  const harness = loadPlanEditorController(A_WEEK);
  withRedrawApi(harness, () => ({
    posture: "lands",
    standing: [
      {
        decision_id: 7,
        request: "Build my week around my six anchors",
        summary: "Build my week around my six anchors",
        source: "plan",
        posture: "lands",
        lands_on: "2026-07-10",
        build: { job_id: 3, status: "running" },
        outcome: null,
        error: null,
        review_required: false,
        built_decision: null,
        explanation:
          "You asked for a change to how your training is built: “Build my week around my six anchors”. " +
          "The coach is rebuilding the week around it now; it lands today with a one-tap Undo. Nothing has changed yet.",
        asked_at: "2026-07-10T09:00:00Z",
      },
    ],
  }));
  await harness.context.renderPlanEditor();
  await flush();

  const slot = harness.view.querySelector("#planRedrawSlot");
  assert.match(slot.innerHTML, /Redrawing your week…/);
  assert.match(slot.innerHTML, /Build my week around my six anchors/, "their own words, echoed back");
  assert.match(slot.innerHTML, /lands today with a one-tap Undo/, "the coach's own sentence, not a second wording");
  assert.doesNotMatch(slot.innerHTML, /id="planRedrawText"/, "no second box while one is already building");
  // The server sentence already quotes the ask; echoing it again above would print the
  // athlete's own words to them twice.
  assert.equal(
    slot.innerHTML.match(/Build my week around my six anchors/g).length,
    1,
    "the ask appears once, not once per element"
  );
});

test("a build the coach could not do is shown with the box back underneath", async () => {
  const harness = loadPlanEditorController(A_WEEK);
  withRedrawApi(harness, () => ({
    posture: "lands",
    standing: [
      {
        decision_id: 9,
        request: "Drop to three days",
        summary: "Drop to three days",
        source: "plan",
        posture: "lands",
        lands_on: null,
        build: null,
        outcome: "failed",
        error: "the coach was unavailable",
        review_required: true,
        built_decision: null,
        explanation: "The coach could not build it just now. Nothing has changed — ask again.",
        asked_at: "2026-07-10T09:00:00Z",
      },
    ],
  }));
  await harness.context.renderPlanEditor();
  await flush();

  const slot = harness.view.querySelector("#planRedrawSlot");
  assert.match(slot.innerHTML, /id="planRedrawText"/, "asking again is one tap away");
  assert.match(slot.innerHTML, /<details class="plan-redraw reveal" open>/, "and the box is already open");
  // The failure itself belongs to the ledger, not to this slot. settleStructureBuild sets
  // review_required, so the flag's own paragraph is already standing in "Waiting on you" —
  // which THIS tab paints, in #planUpcomingSlot directly above. Anything here would stack
  // the same failure twice on one screen.
  assert.doesNotMatch(slot.innerHTML, /plan-redraw-failed/, "no second report of it");
  assert.doesNotMatch(slot.innerHTML, /didn't go through|the coach was unavailable|Nothing changed/);
});

test("the redraw tap posts the athlete's words and paints what happens next", async () => {
  const harness = loadPlanEditorController(A_WEEK);
  const calls = withRedrawApi(harness, (_path, opts) =>
    opts?.method === "POST"
      ? {
          ok: true,
          verified: true,
          decision_id: 11,
          decision: {
            id: 11,
            status: "review",
            action: {
              kind: "training_structure_request",
              request: "Move heavy legs to Thursday",
              user_explanation: "The coach is rebuilding the week around it now; it lands tomorrow with a one-tap Undo.",
            },
          },
          posture: "lands",
          lands_on: "2026-07-11",
          build: { job_id: 4, status: "queued" },
          built_decision: null,
        }
      : { posture: "lands", standing: [] }
  );
  await harness.context.renderPlanEditor();
  await flush();

  const slot = harness.view.querySelector("#planRedrawSlot");
  slot.querySelector("#planRedrawText").value = "  Move heavy legs to Thursday  ";
  slot.querySelector("#planRedrawGo").click();
  await flush();

  const post = calls.find((call) => call.path === "/plan/redraw" && call.opts?.method === "POST");
  assert.ok(post, "the tap posts the request");
  assert.deepEqual(JSON.parse(post.opts.body), { request: "Move heavy legs to Thursday" }, "trimmed, verbatim");
  const painted = harness.view.querySelector("#planRedrawSlot").innerHTML;
  assert.match(painted, /Redrawing your week…/);
  assert.match(painted, /Move heavy legs to Thursday/);
  assert.match(painted, /lands tomorrow with a one-tap Undo/, "the server's sentence, spoken verbatim");
});

test("the designed ok:false at 200 is spoken inline, with the typed words kept", async () => {
  const harness = loadPlanEditorController(A_WEEK);
  withRedrawApi(harness, (_path, opts) =>
    opts?.method === "POST" ? { ok: false, error: "say what to change" } : { posture: "lands", standing: [] }
  );
  await harness.context.renderPlanEditor();
  await flush();

  const slot = harness.view.querySelector("#planRedrawSlot");
  slot.querySelector("#planRedrawText").value = "hm";
  slot.querySelector("#planRedrawGo").click();
  await flush();

  const painted = harness.view.querySelector("#planRedrawSlot").innerHTML;
  assert.match(painted, /say what to change/, "the server's own sentence IS the answer");
  assert.match(painted, /id="planRedrawText"/, "the box comes back");
  assert.match(painted, />hm</, "with what they typed still in it");
  assert.deepEqual(harness.toasts, [], "no toast spam");
});

test("the box under a failure offers the posture in force NOW, not the one the build was stamped with", async () => {
  // lead_mode changed to review_everything while that build was in flight. The row still
  // carries the posture it was enqueued under; the composer must not promise it.
  const harness = loadPlanEditorController(A_WEEK);
  withRedrawApi(harness, () => ({
    posture: "asks",
    standing: [
      {
        decision_id: 12,
        request: "Drop to three days",
        summary: "Drop to three days",
        source: "plan",
        posture: "lands",
        lands_on: null,
        build: null,
        outcome: "failed",
        error: "the coach was unavailable",
        review_required: true,
        built_decision: null,
        explanation: "…",
        asked_at: "2026-07-10T09:00:00Z",
      },
    ],
  }));
  await harness.context.renderPlanEditor();
  await flush();

  const slot = harness.view.querySelector("#planRedrawSlot");
  assert.match(slot.innerHTML, /waits for you to confirm/, "the read's current posture wins");
  assert.doesNotMatch(slot.innerHTML, /lands at the next natural boundary/);
});

test("re-asking for something already built never claims a build is running", async () => {
  // The receipt points at a change that exists and has not landed, with no live build
  // behind it. Painting "Redrawing your week…" over that would be four seconds of a
  // sentence that was never true.
  const harness = loadPlanEditorController(A_WEEK);
  withRedrawApi(harness, (_path, opts) =>
    opts?.method === "POST"
      ? {
          ok: true,
          verified: true,
          decision_id: 11,
          decision: { id: 11, status: "superseded", action: { kind: "training_structure_request" } },
          posture: "lands",
          lands_on: "2026-07-11",
          build: null,
          built_decision: { id: 21, status: "announced", effective_date: "2026-07-11", summary: "Rebuilt week" },
        }
      : { posture: "lands", standing: [] }
  );
  await harness.context.renderPlanEditor();
  await flush();

  const slot = harness.view.querySelector("#planRedrawSlot");
  slot.querySelector("#planRedrawText").value = "Move heavy legs to Thursday";
  slot.querySelector("#planRedrawGo").click();
  await flush();

  const painted = harness.view.querySelector("#planRedrawSlot").innerHTML;
  assert.doesNotMatch(painted, /Redrawing your week…/, "nothing is being redrawn");
  assert.match(painted, /id="planRedrawText"/, "it reads the real state and paints that");
  // The change it points at belongs in "Coming up", so that strip is refreshed too.
  assert.ok(harness.invalidations.includes("plan"));
});

// The editor is Train → Program → Plan (v2 wave 5): it wears Train's group nav, and
// each Progress leaf on it navigates back into the Progress view.
test("the plan editor paints Train's nav with its own leaf lit, never the old Plan bar", () => {
  const src = readFileSync(new URL("../src/client/plan-editor-controller.ts", import.meta.url), "utf8");
  const render = src.slice(src.indexOf("async function renderPlanEditor"));
  assert.match(render, /segSkeleton\("plan", PROGRESS_SEG, 3\)/);
  assert.match(render, /segBar\("plan", PROGRESS_SEG\)/);
  assert.match(render, /wireSeg\(PROGRESS_LINK_HANDLERS\)/);
  assert.doesNotMatch(render, /planSeg\(\)|PLAN_HANDLERS/);
});

test("the reads above the gallery are asked with the plan and the screen paints once they answer", async () => {
  const harness = loadPlanEditorController(A_WEEK);
  let answerUpcoming;
  const asked = [];
  harness.context.api = (path) => {
    asked.push(path);
    if (path === "/plan/upcoming") return new Promise((resolve) => (answerUpcoming = resolve));
    return Promise.resolve(null);
  };
  const painted = harness.context.renderPlanEditor();
  await flush();
  for (const path of ["/plan/week", "/plan/recovery-status", "/plan/upcoming", "/plan/redraw"]) {
    assert.ok(asked.includes(path), `${path} is asked up front`);
  }
  // A head slot still out holds the paint: nothing lands and then gets pushed down.
  assert.equal(harness.view.querySelector("#planedit"), null);
  answerUpcoming(null);
  await painted;
  await flush();
  assert.ok(harness.view.querySelector("#planedit"));
  // Each head read is asked once: the slots take the answers already in hand.
  assert.equal(asked.filter((path) => path === "/plan/upcoming").length, 1);
  assert.equal(asked.filter((path) => path === "/plan/redraw").length, 1);
});
