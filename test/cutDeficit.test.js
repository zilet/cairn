// How far under they eat, for the protein number (src/repo/cut-deficit.ts). Invented people.
import { test } from "node:test";
import assert from "node:assert/strict";
import "./_seed.js";
import { cutDeficit } from "../dist/repo/cut-deficit.js";
import { addDaysISO } from "../dist/repo/shared.js";

const date = "2031-06-30";
const ME = { date, weight_lb: 180, goal_weight_lb: 165, body_fat_low: 22 };
/** `n` weigh-ins over `days`, moving `lb` a week. */
const weighed = (lb, n = 20, days = 27) =>
  Array.from({ length: n }, (_, i) => {
    const ago = days - (days * i) / (n - 1);
    return { date: addDaysISO(date, -Math.round(ago)), value: 180 - (Math.round(ago) * lb) / 7 };
  });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 3, `${actual}, expected about ${expected}`);

test("with no weigh-ins it is the planned pace, whatever the leanness allows", () => {
  near(cutDeficit(ME), 540);
  assert.ok(cutDeficit({ ...ME, body_fat_low: 17 }) < 540);
});

test("a goal date counts only when it asks for more, up to the safe ceiling, and never at the last minute", () => {
  near(cutDeficit({ ...ME, goal_date: "2032-06-30" }), 540);
  near(cutDeficit({ ...ME, goal_date: "2031-09-18" }), 656);
  near(cutDeficit({ ...ME, goal_date: "2031-08-01" }), 720);
  near(cutDeficit({ ...ME, goal_date: "2031-07-05" }), 540);
  near(cutDeficit({ ...ME, goal_date: "2031-01-01" }), 540);
});

test("the scale moves it at most halfway, and a few weigh-ins hardly at all", () => {
  near(cutDeficit({ ...ME, weigh_ins: weighed(-1.08) }), 540);
  near(cutDeficit({ ...ME, weigh_ins: weighed(0) }), 270);
  near(cutDeficit({ ...ME, weigh_ins: weighed(0.5) }), 270);
  assert.ok(cutDeficit({ ...ME, weigh_ins: weighed(-1.8) }) > 700);
  near(cutDeficit({ ...ME, weigh_ins: weighed(0, 2) }), 540);
  near(cutDeficit({ ...ME, weigh_ins: weighed(0, 6, 6) }), 540);
});
