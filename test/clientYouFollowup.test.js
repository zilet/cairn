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
