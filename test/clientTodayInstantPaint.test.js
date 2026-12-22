// What Today shows before its reads land (today-instant-paint-client.ts): the last frame of
// THIS date survives a closed app, sets logged since stand on it, and an early tap is kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDocument, loadClientModule } from "./_dom.mjs";

const DATE = "2026-09-26";
const screen = readFileSync(new URL("../src/client/today-screen.ts", import.meta.url), "utf8");

function load({ sets = [], swr = new Map() } = {}) {
  const document = createDocument();
  const win = loadClientModule(["html-utils", "today-brief-voice-client", "today-instant-paint-client"], {
    document,
    globals: {
      swrSet: (key, data) => swr.set(key, structuredClone(data)),
      peekCached: (key) => (swr.has(key) ? { data: swr.get(key), fresh: false } : null),
      CairnSessionSetLedger: { recent: (date) => (date === DATE ? sets : []) },
      CairnTodayFuelGlance: { model: (day) => day, html: (day) => `<b>${day.kcal}</b>` },
    },
  });
  return { win, paint: win.CairnTodayInstantPaint, document, swr };
}

test("the last frame outlives a closed app, for its own date only", () => {
  const first = load();
  first.paint.painted("<div class='today-wrap'>Pull</div>", painted());
  const reopened = load({ swr: first.swr }).paint;
  assert.equal(reopened.loadFrame(DATE), "<div class='today-wrap'>Pull</div>");
  assert.equal(reopened.loadFrame("2026-09-27"), null, "never yesterday as today");
});

test("only the bare frame reaches the disk; the hydrated screen, with its health cards, stays in the tab", () => {
  assert.equal(screen.match(/InstantPaint\.painted\(/g).length, 1);
  assert.match(screen, /InstantPaint\.painted\(todayWrappedHtml, \{ date: enteredDate,/);
  assert.match(screen, /todayLoadSurfaceSnapshot\(enteredDate\) \?\? CairnTodayInstantPaint\.loadFrame\(enteredDate\)/);
});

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

test("a Start tapped on the frame is answered once the screen is live, and only then", () => {
  const { paint, document } = load();
  const root = document.createElement("div");
  const button = '<button data-redirect="start-session">Start</button>';
  let starts = 0;
  const live = () => {
    root.innerHTML = button;
    root.querySelector("button").addEventListener("click", () => starts++);
  };
  root.innerHTML = button;
  paint.raise(root, { logDate: DATE }, () => "");
  root.querySelector("button").click();
  live();
  paint.settle(root);
  assert.equal(starts, 1);
  live();
  paint.settle(root);
  assert.equal(starts, 1, "answered once");
  paint.raise(root, { logDate: DATE }, () => "");
  live();
  paint.settle(root);
  assert.equal(starts, 1, "no tap, no start");
});
