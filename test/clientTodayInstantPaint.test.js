// What Today shows before its reads land (today-instant-paint-client.ts): the last frame of
// THIS date survives a closed app, sets logged since stand on it, and an early tap is kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDocument, loadClientModule } from "./_dom.mjs";

const DATE = "2026-09-26";
const screen = readFileSync(new URL("../src/client/today-screen.ts", import.meta.url), "utf8");

const READ = { kind: "train", headline: "Pull today", why: "You slept well & are due." };
const BRIEF = `<div class="today-wrap"><div class="today-main">
  <section class="brief brief-train"><div class="brief-kicker">Train day</div><h2 class="brief-headline">Pull today</h2>
  <p class="brief-why">You slept well &amp; are due.</p><div class="brief-caveats">Knee pain on Monday</div>
  <div class="brief-now"><b>Pull</b><button data-redirect="start-session">Start Pull</button></div></section>
  <div id="todayRunSlot">That sore spot is still active</div><section class="tweek">182 lb</section></div></div>`;

function load({ sets = [], swr = new Map(), read = READ, waiting = [] } = {}) {
  const document = createDocument();
  const win = loadClientModule(["html-utils", "today-brief-voice-client", "today-instant-paint-client"], {
    document,
    globals: {
      setTimeout: (...args) => setTimeout(...args),
      clearTimeout: (...args) => clearTimeout(...args),
      swrSet: (key, data) => swr.set(key, structuredClone(data)),
      swrInvalidate: (key) => swr.delete(key),
      CairnTodayBriefCache: { read: (date) => (date === DATE ? read : null) },
      peekCached: (key) => (swr.has(key) ? { data: swr.get(key), fresh: false } : null),
      CairnSessionSetLedger: { recent: (date) => (date === DATE ? sets : []), undeliveredSets: () => waiting },
      CairnTodayFuelGlance: { model: (day) => day, html: (day) => `<b>${day.kcal}</b>` },
    },
  });
  return { win, paint: win.CairnTodayInstantPaint, document, swr };
}

const painted = (over = {}) => ({
  date: DATE,
  read: { kind: "train" },
  options: { showPlan: true },
  session: { date: DATE, started: false, progress: "2 lifts", live: null },
  open: { action: "start", label: "Start Pull" },
  name: "Pull",
  items: [{ exercise: "Row", sets: 3 }, { exercise: "Curl", sets: 2 }],
  logged: {},
  ...over,
});

test("the last frame outlives a closed app, for its own date only", () => {
  const first = load();
  first.paint.painted(BRIEF, painted());
  const reopened = load({ swr: first.swr }).paint;
  const frame = reopened.loadFrame(DATE);
  assert.match(frame, /Pull today/);
  assert.match(frame, /slept.* well &amp; are due\./s);
  assert.match(frame, /Start Pull/);
  assert.equal(reopened.loadFrame("2026-09-27"), null, "never yesterday as today");
});

test("the disk holds the shape of the Brief: no sentence, no pain, no weight", () => {
  const { paint, swr } = load();
  paint.painted(BRIEF, painted());
  const stored = JSON.stringify(swr.get("today:frame"));
  assert.match(stored, /Start Pull/);
  assert.doesNotMatch(stored, /slept|Pull today|pain|sore|182/);
  assert.equal(load({ swr, read: null }).paint.loadFrame(DATE), null, "the Brief's own words gone, no frame");
  assert.equal(load({ swr, read: { ...READ, kind: "rest" } }).paint.loadFrame(DATE), null, "another kind of day");
});

test("a steered read, or one with a set still waiting to be sent, leaves no frame", () => {
  const steered = load();
  steered.paint.painted(BRIEF, painted());
  steered.paint.painted(BRIEF.replace("</section>", '<span class="brief-steer-lead">Adjusted · rough night</span></section>'), painted());
  assert.equal(steered.swr.has("today:frame"), false);
  const offline = load({ waiting: [{ kind: "set" }] });
  offline.paint.painted(BRIEF, painted());
  assert.equal(offline.swr.has("today:frame"), false);
});

test("a write to the day drops the frame, and this tab's snapshot with it once the page is new", () => {
  const drop = /if \((\/.+\/)\.test\(keyOrPrefix\)\) swrInvalidate\("today:frame"\)/.exec(
    readFileSync(new URL("../src/client/swr-cache.ts", import.meta.url), "utf8")
  );
  const rule = new RegExp(drop[1].slice(1, -1));
  for (const key of ["plan", `today:aggregate:${DATE}`, `today:session:${DATE}`, "today:session:", "today:daily-session:"])
    assert.ok(rule.test(key), key);
  for (const key of ["today:frame", "plan:week", "stats", `food:day:${DATE}`]) assert.ok(!rule.test(key), key);

  const { paint, swr } = load();
  assert.equal(paint.loadFrame(DATE, "<i>before the set</i>"), null, "a reloaded page cannot vouch for it");
  paint.painted(BRIEF, painted());
  swr.delete("today:frame");
  assert.equal(paint.loadFrame(DATE, "<i>snapshot</i>"), "<i>snapshot</i>", "this page drew it and lays the sets on");
});

test("the screen asks one module what may stand in, and gives a held tap back however it ends", () => {
  assert.equal(screen.match(/InstantPaint\.painted\(/g).length, 1);
  assert.match(screen, /InstantPaint\.painted\(todayWrappedHtml, \{ date: enteredDate,/);
  assert.match(screen, /InstantPaint\.loadFrame\(enteredDate, todayLoadSurfaceSnapshot\(enteredDate\)\)/);
  assert.match(screen, /paintTodayScreen\(opts\)\.finally\(\(\) => CairnTodayInstantPaint\.drop\(todayView\)\)/);
});

test("a set saved since the paint stands on it at once, and a paint that has it is left alone", () => {
  const { paint, document } = load({ sets: [{ id: "7", date: DATE, exercise: "Row", weight: 100, reps: 8 }] });
  const root = document.createElement("div");
  root.innerHTML = '<div class="brief">Start Pull</div>';
  const state = { logDate: DATE };
  const html = () => `<div class="brief reveal">${state.openSession.read.label} · ${state.briefSession.progress} · ${state.briefSession.live.next}</div>`;

  const brief = () => root.querySelector(".brief").textContent;
  paint.painted("", painted());
  paint.raise(root, state, html);
  assert.equal(brief(), "Continue Pull · 1 of 2 logged · set 2 of 3");

  for (const over of [{ logged: { Row: [{ id: 7 }] } }, { date: "2026-09-25" }]) {
    root.innerHTML = '<div class="brief">as painted</div>';
    paint.painted("", painted(over));
    paint.raise(root, state, html);
    assert.equal(brief(), "as painted", "already on it, or another date's");
  }
});

test("food saved in Intake shows on the frame from the day read Intake refreshed", () => {
  const swr = new Map([[`food:day:${DATE}`, { kcal: 640 }]]);
  const { paint, document } = load({ swr });
  const root = document.createElement("div");
  root.innerHTML = '<div id="todayFuelSlot">Nothing logged yet</div>';
  paint.raise(root, { logDate: DATE }, () => "");
  assert.equal(root.querySelector("#todayFuelSlot").textContent, "640");
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A frame on screen, tapped; `live` paints what the server really says and settles. */
function tapped({ open = { label: "Start Pull", plan_day_id: 3, title: "Pull" } } = {}) {
  const ctx = load();
  const root = ctx.document.createElement("div");
  const state = { logDate: DATE, tab: "today" };
  const count = { starts: 0 };
  const draw = (label) => {
    root.innerHTML = label ? `<button data-redirect="start-session">${label}</button>` : "<p>Rest today</p>";
    root.querySelector("button")?.addEventListener("click", () => count.starts++);
  };
  ctx.paint.painted(BRIEF, painted({ open }));
  ctx.paint.loadFrame(DATE, "<i></i>");
  draw("Start Pull");
  ctx.paint.raise(root, state, () => "");
  root.querySelector("button").click();
  count.starts = 0;
  const live = async (label, over = {}, server = {}) => {
    const now = painted({ open, ...over });
    ctx.paint.painted(BRIEF, now);
    ctx.swr.set(`today:open:${DATE}`, "open" in server ? server.open : now.open);
    draw(label);
    ctx.paint.settle(root, state, { reads: [], read: Promise.resolve(server.read ?? now.read) });
    await tick();
    return count.starts;
  };
  return { ...ctx, root, state, count, live };
}

test("a Start tapped on the frame is answered once the screen is live, and only once", async () => {
  const t = tapped();
  assert.equal(await t.live("Start Pull"), 1);
  assert.equal(await t.live("Start Pull"), 1, "answered once");
  const logged = tapped();
  assert.equal(await logged.live("Continue Pull"), 1, "the same session, with a set in it");
});

test("a Start tapped on the frame never opens another session", async () => {
  const push = { label: "Start Push", plan_day_id: 2, title: "Push" };
  assert.equal(await tapped().live("Start Push", { open: push, name: "Push" }), 0, "another plan day");
  assert.equal(await tapped().live(null, { open: null, read: { kind: "rest" } }), 0, "a rest day");
  assert.equal(await tapped().live("Start Pull", {}, { open: push }), 0, "live from memory, the server moved on");
  assert.equal(await tapped().live("Start Pull", {}, { read: { kind: "rest" } }), 0, "the read became rest");
  const left = tapped();
  left.state.tab = "progress";
  assert.equal(await left.live("Start Pull"), 0, "the athlete is elsewhere");
});

test("a render that fails gives the tap back at once, and nothing starts later", async () => {
  const t = tapped();
  assert.equal(t.root.querySelector("button").getAttribute("aria-busy"), "true");
  t.paint.drop(t.root);
  assert.equal(t.root.querySelector("button").getAttribute("aria-busy"), null);
  assert.equal(await t.live("Start Pull"), 0);
});

test("ten seconds of silence gives the tap back", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const held = tapped();
  t.mock.timers.tick(10000);
  assert.equal(held.root.querySelector("button").getAttribute("aria-busy"), null);
});

test("a finished day's frame keeps the done block's shape, with nothing felt or sore on the disk", () => {
  const { paint, swr } = load({ read: { ...READ, kind: "done" } });
  const done = `<div data-brief-activities><div class="old">run line</div><div id="todayDebriefSlot"><section data-today-debrief data-done-lift>
    <p class="tdone-facts">12 sets · 4 lifts</p><div class="tdone-feel"><div class="feedback-done">barely sore</div></div>
    <button class="tdone-watch"><span class="tdone-watch-t">left shoulder pain</span></button></section></div></div>`;
  paint.painted(BRIEF.replace("</section>\n  <div id", `${done}</section>\n  <div id`), painted({ read: { kind: "done" }, session: null, open: null }));
  const stored = JSON.stringify(swr.get("today:frame"));
  assert.match(stored, /12 sets · 4 lifts/);
  assert.match(stored, /tdone-watch/, "the line keeps its height");
  assert.match(stored, /inert/);
  assert.doesNotMatch(stored, /sore|shoulder|pain|run line/);
});
