import assert from "node:assert/strict";
import { test } from "node:test";
import { addDaysISO } from "../dist/repo/shared.js";
import { fullDays, halfAYear, START } from "./_halfAYear.js";

for (const mode of ["review_everything", "off", "lead"])
  test(`a real decline is still seen: ${mode}`, () => {
    // Stronger for eight weeks, then losing 3% a week on full days.
    const run = halfAYear({
      mode,
      weeks: 15,
      able: (week) => (week <= 8 ? 1 + week * 0.006 : 1.048 - (week - 8) * 0.03),
    });
    const lifts = new Set(run.statuses.filter(([date]) => date >= addDaysISO(START, 56)).map(([, name]) => name));
    if (process.env.SHOW) console.log("SIM decline", mode, [...lifts].join(), JSON.stringify(run.statuses.slice(0, 5)));
    assert.ok(lifts.size >= 4, [...lifts].join());
    for (const [name, rows] of Object.entries(run.seen)) {
      const loads = fullDays(rows);
      assert.ok(loads.at(-1) < Math.max(...loads) * 0.93, `${name} follows them down: ${loads}`);
    }
  });
