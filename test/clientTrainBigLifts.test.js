// The big lifts at the top of Train (train-big-lifts-client.ts): one tile a lift off
// `big_lifts` on /muscle-trajectory, in each state the server can name, in lb and kg.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function load({ units = "lb" } = {}) {
  const context = {};
  context.window = context;
  for (const file of ["html-utils.js", "ui-format.js", "train-big-lifts-client.js"])
    vm.runInNewContext(readFileSync(join(root, "public/js", file), "utf8"), context);
  context.CairnFmt.set({ weight_units: units });
  return { big: context.CairnTrainBigLifts };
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
      words: { now: "About 300 lb.", best: "", direction: "Moving up over six weeks", short: words?.direction ?? "Moving up over six weeks", ...words },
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
  // The goal takes the second line; a best too long for one line stays in the sheet.
  assert.doesNotMatch(one({ words, best: best(365), goal: { target: 315 } }), /Best:/);
  assert.doesNotMatch(one({ words: { best: "Best: 365 lb, March (paused reps)." }, best: best(365) }), /Best:/);
  assert.match(one({ words, best: best(365) }), /Best: 365 lb, March</);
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
  assert.match(text(one({ reps: reps(0) })), /\|12\|reps\|[^|]*\|at bodyweight\|/);
  assert.doesNotMatch(one({ reps: reps(0) }), /300|>lb</);
  assert.match(text(one({ reps: reps(-30) })), /\|12\|reps\|[^|]*\|with 30 lb of help\|/);
  assert.match(one({ reps: reps(-30) }, { units: "kg" }), /with 13\.5 kg of help/);
});

test("the tile says the short direction, and never more than two lines", () => {
  const words = { direction: "On the way back to your June best", short: "Back toward June best" };
  const tile = one({ words, goal: { target: 315 } });
  assert.match(text(tile), /\|Back Squat\|300\|lb\|Back toward June best\|Goal 315\|/);
  assert.equal(tile.match(/class="bl-l"/g).length, 2);
});

test("one line over the tiles says what the numbers are, and stays true for reps", () => {
  const caption = (lifts) => load().big.html(lifts).match(/^<span class="pahead-group-k lbl">([^<]*)</)[1];
  const reps = { now: 12, weight: 0, date: "2026-12-01" };
  assert.equal(caption([lift("Back Squat"), second]), "Big lifts · estimated max");
  assert.equal(caption([lift("Pull-Up", { reps }), lift("Dip", { reps })]), "Big lifts · reps");
  assert.equal(caption([lift("Pull-Up", { reps }), second]), "Big lifts");
});

test("every server string is escaped", () => {
  const html = load().big.html([lift(`Press "<x>"`, { words: { direction: "<i>up</i>" } }), second]);
  assert.doesNotMatch(html, /<x>|<i>/);
  assert.match(html, /data-lift="Press &quot;&lt;x&gt;&quot;"/);
});

test("nothing is reserved: the block is hidden until a read with tiles lands, and again when it has none", () => {
  const { big } = load();
  const el = { innerHTML: "", hidden: true, toggleAttribute: (_name, on) => (el.hidden = on) };
  const root = { querySelector: () => el };
  big.paint(root, { big_lifts: [lift("Back Squat"), second] });
  assert.equal(el.hidden, false);
  assert.equal(tiles(el.innerHTML).length, 2);
  big.paint(root, { big_lifts: [] });
  assert.equal(el.hidden, true);
  big.paint(root, {});
  assert.equal(el.hidden, true);
});

test("the sheet a tile opens is reachable from the lazy bundle: the shell exports its opener", () => {
  // Each built module is IIFE-wrapped, so a function the shell does not export is not there.
  assert.match(readFileSync(join(root, "public/js/02-ui.js"), "utf8"), /^\s*openExerciseDetail,$/m);
});
