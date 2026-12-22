// Today is painted from several answers. When the last one in names another plan day, the
// screen drops the older ones and repaints once (src/client/today-one-day-client.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const DATE = "2031-03-03";
const line = (day_number, state = "not_started") => ({ date: DATE, day_number, state });

function screen({ read = line(1), week = line(1), day = 1, ...state } = {}) {
  const context = { Date };
  context.globalThis = context;
  vm.runInNewContext(readFileSync(new URL("../public/js/today-one-day-client.js", import.meta.url), "utf8"), context);
  const calls = [];
  const deps = {
    state: { tab: "today", logDate: DATE, day, brief: { date: DATE, read: { strength_line: read } }, ...state },
    localISO: () => DATE,
    peek: () => ({ data: { strength_line: week } }),
    drop: () => calls.push("drop"),
    repaint: () => calls.push("repaint"),
  };
  return { settle: () => context.CairnTodayOneDay.settle(deps), deps, calls };
}

test("one day everywhere asks for nothing", () => {
  const s = screen();
  assert.equal(s.settle(), false);
  assert.deepEqual(s.calls, []);
});

test("a strip, or a pick, from the other side of a recompute is dropped and repainted once", () => {
  for (const apart of [{ week: line(5) }, { day: 5 }]) {
    const s = screen(apart);
    assert.equal(s.settle(), true);
    assert.deepEqual(s.calls, ["drop", "repaint"]);
    assert.equal(s.settle(), false, "never a loop");
    assert.equal(s.calls.length, 2);
  }
});

test("a day they opened, a lift under way, a provisional read and another screen are left alone", () => {
  const quiet = [
    { day: 5, dayPicked: true },
    { read: line(1, "in_progress"), week: line(5) },
    { week: line(5, "logged") },
    { week: line(5), tab: "train" },
    { week: line(5), logDate: "2031-03-02" },
    { week: line(5), _briefInflight: {} },
    { week: line(5), brief: { date: DATE, read: { strength_line: line(1), _cached: true } } },
  ];
  for (const apart of quiet) assert.equal(screen(apart).settle(), false, JSON.stringify(apart));
});

test("the drop takes every answer that names the day, and leaves the fresh read", () => {
  const src = readFileSync(new URL("../src/client/write-invalidation-targets.ts", import.meta.url), "utf8");
  const targets = src.match(/day_moved: t\((\[[^\]]*\])\)/)[1];
  for (const key of ["today:aggregate:", "today:plan-day:", "plan:", "horizon:"]) assert.ok(targets.includes(key), key);
  assert.ok(!targets.includes("@brief"));
});

test("Start names the day it stood under, from the Brief and from Train's week", () => {
  const read = (file) => readFileSync(new URL(`../src/client/${file}`, import.meta.url), "utf8");
  assert.match(read("today-brief-actions-client.ts"), /shownDay:/);
  assert.match(read("train-week-client.ts"), /shownDay, onMoved/);
  assert.match(read("today-screen.ts"), /opensAnother\([\s\S]{0,600}return false;/);
  assert.match(
    read("today-screen.ts"),
    /todayApi\("\/plan"\)[\s\S]{0,300}customSession/,
    "an unread plan is not an empty one"
  );
});

test("Start is held only when it would open another plan day", () => {
  const context = { Date };
  context.globalThis = context;
  vm.runInNewContext(readFileSync(new URL("../public/js/today-one-day-client.js", import.meta.url), "utf8"), context);
  const { opensAnother } = context.CairnTodayOneDay;
  const plan = [
    { id: 11, day_number: 1 },
    { id: 12, day_number: 2 },
  ];
  assert.equal(opensAnother(plan, 1, { plan_day_id: 12 }), true);
  assert.equal(opensAnother(plan, 1, { plan_day_id: 11 }), false);
  assert.equal(opensAnother(plan, null, { plan_day_id: 12 }), false);
  assert.equal(opensAnother(plan, 1, null), false);
});
