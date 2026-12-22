// The You landing's follow-up cards (you-followup-client, the lazy health-arrival bundle):
// the latest result, the DEXA trend and the active guidance, each asking its own path and
// leaving its slot empty when there is nothing to say; and the landing priming those paths
// from one fan-in. Synthetic fixtures only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHost, flush, loadClientModule } from "./_dom.mjs";

const SLOTS = `<div id="youResultSlot"></div><div id="youDexaSlot"></div><div id="youDirectiveSlot"></div>`;

function load(answers) {
  const asked = [];
  const win = loadClientModule(["html-utils", "health-arrival-client", "you-followup-client"], {
    globals: {
      api: (path) => {
        asked.push(path);
        const body = answers[path];
        return body instanceof Error ? Promise.reject(body) : Promise.resolve(body ?? null);
      },
    },
  });
  return { win, asked };
}

test("each follow-up card asks its own path, and nothing to say leaves every slot empty", async () => {
  const { win, asked } = load({ "/directives": { directives: [] }, "/health-docs/dexa-compare": new Error("down") });
  const root = createHost(win.document, { html: SLOTS });
  win.CairnYouFollowup.mount(root, { openRow() {}, openRecords() {} });
  await flush();
  assert.deepEqual([...asked].sort(), ["/directives", "/health-docs/arrival", "/health-docs/dexa-compare"]);
  for (const id of ["youResultSlot", "youDexaSlot", "youDirectiveSlot"]) {
    assert.equal(root.querySelector(`#${id}`).textContent.trim(), "", id);
  }
});

test("active guidance paints escaped and opens through the landing's own navigation", async () => {
  const { win } = load({
    "/directives": { directives: [{ id: 1, status: "active", title: "Iron <low>", directive: "Iron <low>", domain: "nutrition" }] },
  });
  const root = createHost(win.document, { html: SLOTS });
  const opened = [];
  win.CairnYouFollowup.mount(root, { openRow: (...args) => opened.push(args), openRecords() {} });
  await flush();
  const slot = root.querySelector("#youDirectiveSlot");
  assert.match(slot.textContent, /Iron <low>/);
  assert.equal(slot.innerHTML.includes("<low>"), false, "every string is escaped");
  await slot.querySelector("button").click();
  assert.equal(opened.length, 1);
});

test("the landing primes its health reads from one request before any card asks", () => {
  const src = readFileSync(join(import.meta.dirname, "../src/client/you-screen.ts"), "utf8");
  const landing = src.slice(src.indexOf("function renderLanding("));
  assert.ok(landing.indexOf("primeLanding()") > 0);
  assert.ok(landing.indexOf("primeLanding()") < landing.indexOf('withBundle("health-arrival"'));
  assert.match(src, /\/you-health\?leaf=landing/);
});

test("Today loads the result card's bundle only when a result arrived, and never asks for it twice", async () => {
  const bundles = [];
  const mounted = [];
  const win = loadClientModule(["html-utils", "today-debrief-client"], {
    globals: {
      withBundle: async (name, fn) => {
        bundles.push(name);
        return fn();
      },
      mountHealthArrival: (...args) => mounted.push(args),
    },
  });
  const root = createHost(win.document, { html: `<div id="healthArrivalSlot"></div>` });
  win.CairnTodayDebrief.mountTodayArrival(root, async () => null);
  win.CairnTodayDebrief.mountTodayArrival(root, async () => {
    throw new Error("offline");
  });
  await flush();
  assert.deepEqual(bundles, []);

  const result = { id: 7 };
  win.CairnTodayDebrief.mountTodayArrival(root, async () => result);
  await flush();
  assert.deepEqual(bundles, ["health-arrival"]);
  assert.equal(mounted[0][1], true);
  assert.equal(mounted[0][3], result, "the read it already made is handed over");
});

const SCAN_ARRIVAL = {
  id: 9, kind: "dexa", date: "2026-11-24", processedOn: "2026-11-25", title: "DEXA <scan>", summary: "", imaging: false,
  confirmed: true, impression: null, findings: null, measurements: [], previousStudy: null, clinicianNote: null,
  comparison: "", changes: [], changedCount: 0, previousDate: null, more: 0, guides: [], recommendations: [],
  question: null, recheck: null,
};
const delta = (key, label, unit, previous, current, direction) => ({
  key, label, category: "total", unit, previous, current, direction,
  delta: current - previous, currentText: `${current} ${unit}`, previousText: `${previous} ${unit}`,
  deltaText: `${current - previous} ${unit}`,
});
const COMPARE = {
  available: true,
  latest: { id: 9, date: "2026-11-24", label: "scan" },
  previous: { id: 4, date: "2026-06-02", label: "scan" },
  days_between: 175,
  headline: "DEXA comparison",
  notes: [],
  now_words: "The scan figures are from scan day.",
  deltas: [
    delta("body_fat_pct", "Body fat", "%", 22, 20, "down"),
    delta("fat_mass", "Total fat mass", "lb", 40, 36, "down"),
    delta("lean_mass", "Lean mass", "lb", 130, 132, "up"),
    delta("visceral_fat", "Visceral fat", "lb", 1, 1, "steady"),
    delta("fat_trunk", "Trunk fat <x>", "%", 24, 22, "down"),
  ],
};

test("a DEXA comparison draws before and after on one scale a unit, regions folded, values in a table", () => {
  const { win } = load({});
  const host = createHost(win.document, { html: win.dexaCompareHtml(COMPARE) });
  const open = host.querySelectorAll(".dx > .dx-pair");
  assert.equal(open.length, 4);
  assert.equal(open[0].querySelector(".dx-change").textContent, "down 2 %");
  assert.match(open[2].querySelector(".is-after .dx-bar").getAttribute("style"), /--f:1$/, "a measure's larger figure fills its own scale");
  assert.match(open[1].querySelector(".is-before .dx-bar").getAttribute("style"), /--f:1$/);
  assert.match(open[1].querySelector(".is-after .dx-bar").getAttribute("style"), /--f:0\.9/);
  assert.match(open[3].querySelector(".is-after .dx-bar").getAttribute("style"), /--f:1$/, "a small measure is readable");
  assert.equal(host.querySelectorAll(".dx-more .dx-pair").length, 1);
  assert.equal(host.querySelector(".dx-more").hasAttribute("open"), false);
  assert.equal(host.querySelectorAll(".sr-only table tbody tr").length, 4);
  assert.match(host.textContent, /The scan figures are from scan day/);
  assert.equal(host.innerHTML.includes("<x>"), false);
  const one = createHost(win.document, { html: win.dexaCompareHtml({ ...COMPARE, previous: null }) });
  assert.equal(one.querySelector(".dx"), null, "one scan: a short list, no bars");
  assert.equal(one.querySelectorAll("li").length, 5);
});

test("a result older than a week is one row, moved to Your data, and the scan is not drawn twice", async () => {
  const { win } = load({ "/health-docs/arrival": { ...SCAN_ARRIVAL, dexaCompare: COMPARE }, "/health-docs/dexa-compare": COMPARE });
  win.localISO = () => "2026-12-22";
  const root = createHost(win.document, { html: SLOTS });
  const placed = [];
  const opened = [];
  win.CairnYouFollowup.mount(root, { openRow() {}, openRecords: (id) => opened.push(id), placeRow: (row) => placed.push(row) });
  await flush();
  assert.equal(placed.length, 1);
  assert.match(placed[0].textContent, /^DEXA · .* · compared with /);
  assert.equal(root.querySelector("#youResultSlot .health-arrival"), null);
  assert.equal(root.querySelector("#youDexaSlot").textContent.trim(), "");
  placed[0].onclick();
  assert.deepEqual(opened, [9]);
  // Within the week, and on Today or a record's page, it reads whole.
  win.localISO = () => "2026-12-02";
  assert.match(win.healthArrivalHtml({ ...SCAN_ARRIVAL, dexaCompare: null }, false), /Latest result/);
  win.localISO = () => "2026-12-22";
  assert.match(win.healthArrivalHtml({ ...SCAN_ARRIVAL, dexaCompare: null }, false, true), /Your result/);
});

test("the DEXA card folds by the day the scan was read, not the day it was taken", async () => {
  const compare = { ...COMPARE, latest: { ...COMPARE.latest, processedOn: "2026-12-20" } };
  const { win } = load({ "/health-docs/dexa-compare": compare });
  win.localISO = () => "2026-12-22";
  const root = createHost(win.document, { html: SLOTS });
  const placed = [];
  win.CairnYouFollowup.mount(root, { openRow() {}, openRecords() {}, placeRow: (row) => placed.push(row) });
  await flush();
  assert.equal(placed.length, 0, "read two days ago: the card still stands");
  assert.ok(root.querySelector("#youDexaSlot").textContent.trim());
});
