// The big lifts at the top of Train (train-big-lifts-client.ts): one tile a lift off
// `big_lifts` on /muscle-trajectory, in each state the server can name, in lb and kg.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function load({ units = "lb", stored = {} } = {}) {
  const store = new Map(Object.entries(stored));
  const context = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };
  context.window = context;
  for (const file of ["html-utils.js", "ui-format.js", "train-big-lifts-client.js"])
    vm.runInNewContext(readFileSync(join(root, "public/js", file), "utf8"), context);
  context.CairnFmt.set({ weight_units: units });
  return { big: context.CairnTrainBigLifts, store };
}

function lift(exercise, over = {}) {
  const { now, best, words, goal = null, reps = null, state = "ok", pattern = "squat", variant_key = "squat|" } = over;
  const current = now === null ? null : { est: 302.4, low: 290, high: 315, date: "2026-12-01", confidence: "good", ...now };
  return {
    pattern,
    exercise,
    kind: reps ? "bodyweight" : "benchmark",
    state,
    goal,
    reps,
    strength: {
      variant_key,
      now: current,
      best: best ?? null,
      words: { now: "About 300 lb.", best: "", direction: "Moving up over six weeks", ...words },
    },
  };
}

const tiles = (html) => html.split("<button ").slice(1);
const text = (html) => {
  const parts = html.replace(/<span class="sr-only">[^<]*<\/span>/g, "").replace(/^[^>]*>/, "").split(/<[^>]+>/);
  return `|${parts.map((part) => part.trim()).filter(Boolean).join("|")}|`;
};
const second = lift("Barbell Bench Press", { pattern: "bench", now: { est: 221 } });
const one = (over, opts) => tiles(load(opts).big.html([lift("Barbell Back Squat", over), second]))[0];

test("a tile: the short name, the rounded number, the direction and the goal, in the server's order", () => {
  const html = load().big.html([lift("Barbell Back Squat", { goal: { target: 315 } }), second]);
  const [squat, bench] = tiles(html);
  assert.match(text(squat), /\|Back Squat\|300\|lb\|Moving up over six weeks\|Goal 315\|/);
  assert.match(squat, /data-lift="Barbell Back Squat"/);
  assert.match(text(bench), /\|Bench Press\|220\|lb\|/);
  assert.doesNotMatch(html, /squat\||is-soft|is-off|~|%/);
});

test("kilograms: the same rounding the server's words use", () => {
  const squat = one({ goal: { target: 315 } }, { units: "kg" });
  assert.match(text(squat), /\|137\.5\|kg\|/);
  assert.match(text(squat), /\|Goal 142\.9\|/);
});

test("one tile is no block, and none is none", () => {
  const { big } = load();
  assert.equal(big.html([lift("Back Squat")]), "");
  assert.equal(big.html([]), "");
  assert.equal(big.html(undefined), "");
});

test("rough and stale read as about, dimmed, and say so without colour", () => {
  for (const confidence of ["rough", "stale"]) {
    const tile = one({ now: { confidence } });
    assert.match(tile, /is-soft/);
    assert.match(tile, /<span class="bl-a" aria-hidden="true">~<\/span><span class="sr-only">about <\/span><span class="bl-n">300/);
  }
  assert.doesNotMatch(one({ now: { confidence: "measured" } }), /is-soft|~/);
  // A layoff is state "ok" with a stale number and the server's words.
  const off = one({ now: { confidence: "stale" }, words: { direction: "Not trained lately" } });
  assert.match(text(off), /~\|300\|lb\|Not trained lately/);
});

test("the best shows only when it is clearly above now or was done another way", () => {
  const words = { best: "Best: 365 lb, March." };
  const best = (est, variant_key = "squat|") => ({ est, variant_key, date: "2026-03-01" });
  assert.doesNotMatch(one({ words, best: best(310) }), /Best:/);
  assert.match(one({ words, best: best(365) }), /Best: 365 lb, March\./);
  assert.match(one({ words, best: best(305, "squat|box") }), /Best:/);
});

test("too early: a dash and no number", () => {
  const tile = one({ state: "too_early" });
  assert.match(text(tile), /\|Back Squat\|—\|A few more sessions\|/);
  assert.doesNotMatch(tile, /300/);
});

test("a new variant is about, and says the server's words", () => {
  const tile = one({ state: "new_variant", words: { direction: "A new way of doing it, still settling" } });
  assert.match(text(tile), /~\|300\|lb\|A new way of doing it, still settling/);
});

test("off the plan: dimmed, said in words, the goal kept; with no number a dash", () => {
  const tile = one({ state: "off_plan", goal: { target: 315 }, words: { direction: "Not in your week at the moment" } });
  assert.match(tile, /is-off/);
  assert.match(text(tile), /\|300\|lb\|Not on your week right now\|Goal 315\|/);
  assert.match(text(one({ state: "off_plan", now: null })), /\|—\|Not on your week right now\|/);
});

test("away and a lighter week say the server's words", () => {
  assert.match(one({ state: "away", words: { direction: "Lately on other equipment" } }), /Lately on other equipment/);
  assert.match(text(one({ state: "lighter_week", words: { direction: "A lighter week is running" } })), /\|300\|lb\|A lighter week is running/);
});

test("bodyweight lifts show reps, never pounds; help is named in their unit", () => {
  const reps = (weight) => ({ now: 12, weight, date: "2026-12-01" });
  assert.match(text(one({ reps: reps(0) })), /\|12\|reps at bodyweight\|/);
  assert.doesNotMatch(one({ reps: reps(0) }), /300|>lb</);
  assert.match(text(one({ reps: reps(-30) })), /\|12\|reps with 30 lb of help\|/);
  assert.match(one({ reps: reps(-30) }, { units: "kg" }), /reps with 13\.5 kg of help/);
});

test("every server string is escaped", () => {
  const html = load().big.html([lift(`Press "<x>"`, { words: { direction: "<i>up</i>" } }), second]);
  assert.doesNotMatch(html, /<x>|<i>/);
  assert.match(html, /data-lift="Press &quot;&lt;x&gt;&quot;"/);
});

// A slot as the week paints it.
function slot() {
  const el = {
    innerHTML: "",
    hidden: false,
    classes: new Set(["is-wait"]),
    classList: { toggle: (name, on) => (on ? el.classes.add(name) : el.classes.delete(name)) },
    toggleAttribute: (_name, on) => (el.hidden = on),
  };
  return { el, root: { querySelector: () => el } };
}

test("the height is held from the last visit while loading, and not at all for someone with no tiles", () => {
  const fresh = load();
  assert.match(fresh.big.slot(), /data-twk-big hidden><\/div>/);
  const { el, root } = slot();
  fresh.big.paint(root, { big_lifts: [lift("Back Squat"), second] });
  assert.equal(el.hidden, false);
  assert.equal(el.classes.has("is-wait"), false);
  assert.equal(tiles(el.innerHTML).length, 2);

  const again = load({ stored: Object.fromEntries(fresh.store) });
  assert.match(again.big.slot(), /class="twk-big is-wait"[^>]*data-twk-big>/);
  assert.equal(tiles(again.big.slot()).length, 2);

  again.big.paint(root, { big_lifts: [] });
  assert.equal(el.hidden, true);
  assert.match(load({ stored: Object.fromEntries(again.store) }).big.slot(), /hidden><\/div>/);
});

test("the sheet a tile opens is reachable from the lazy bundle: the shell exports its opener", () => {
  // Each built module is IIFE-wrapped, so a function the shell does not export is not there.
  assert.match(readFileSync(join(root, "public/js/02-ui.js"), "utf8"), /^\s*openExerciseDetail,$/m);
});
