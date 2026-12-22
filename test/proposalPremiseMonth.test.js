// How many of the team's drafts live long enough to matter over four ordinary weeks.
// Measured before the premise (the whole-world fingerprint): lead 3 of 6 landed; announce_first
// 2 of 8 and review_everything 2 of 8 reached applied, announced or a standing ask.
import assert from "node:assert/strict";
import { test } from "node:test";
import { premiseMonth } from "./_premiseMonth.js";

for (const mode of ["lead", "announce_first", "review_everything"])
  test(`four weeks of ordinary logging, ${mode}`, () => {
    const month = premiseMonth({ mode });
    if (process.env.SHOW) console.log("SIM", JSON.stringify(month));
    assert.ok(month.drafted > 0);
  });
