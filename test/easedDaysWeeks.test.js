import assert from "node:assert/strict";
import { test } from "node:test";
import { addDaysISO } from "../dist/repo/shared.js";
import { fullDays, halfAYear, longestSlide, START } from "./_halfAYear.js";

// The whole half year for the two ways nobody answers; the answered ones for a season
// (SIM_WEEKS=26 runs them all in full).
const SEASON = Number(process.env.SIM_WEEKS) || 15;
for (const [mode, answer, weeks] of [
  ["review_everything", "never", 26],
  ["off", "never", 26],
  ["review_everything", "no", SEASON],
  ["review_everything", "yes", SEASON],
  ["lead", "never", SEASON],
])
  test(`${weeks} weeks of doing what is offered: ${mode}, asks answered ${answer}`, () => {
    const run = halfAYear({ mode, answer, weeks });
    for (const [name, rows] of Object.entries(run.seen)) {
      assert.ok(longestSlide(rows) <= 1, `${name}: ${rows.map((r) => r[1])}`);
      const loads = fullDays(rows);
      assert.ok(Math.max(...loads.slice(-6)) > loads[0], `${name} ends above where it began: ${loads}`);
    }
    // The first full day after an applied recovery week is back at the load before it.
    for (const [name, rows] of mode === "off" ? [] : Object.entries(run.seen))
      for (let i = 1; i < rows.length; i++) {
        if (rows[i][3] || !rows[i - 1][3]) continue;
        const before = Math.max(...fullDays(rows.slice(0, i)).slice(-3));
        assert.ok(rows[i][1] >= before * 0.94, `${name} week ${rows[i][0]}: ${rows.map((row) => row[1])}`);
      }
    if (mode === "review_everything" && answer !== "yes") {
      assert.deepEqual(run.easy, [], "an open or refused question eases no day");
      assert.ok(run.asks.length >= 1 && run.asks.length <= 4, JSON.stringify(run.asks));
      for (let i = 1; i < run.asks.length; i++)
        assert.ok(run.asks[i][0] >= addDaysISO(run.asks[i - 1][0], 42), "only six fresh loaded weeks ask again");
    }
    // Nobody can be asked: the easier week still comes by itself, one in six.
    if (mode === "off") {
      const easy = new Set(run.easy.map((date) => Math.floor((Date.parse(date) - Date.parse(START)) / 6048e5)));
      assert.ok(easy.size >= 3 && easy.size <= 5, [...easy].join());
    }
  });
