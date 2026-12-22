// How many of the team's drafts live long enough to matter over four ordinary weeks.
// Measured before the premise (the whole-world fingerprint): lead 3 of 6 landed; announce_first
// 2 of 8 and review_everything 2 of 8 reached applied, announced or a standing ask.
import assert from "node:assert/strict";
import { test } from "node:test";
import { premiseMonth } from "./_premiseMonth.js";

const BEFORE = { lead: 3, announce_first: 2, review_everything: 2 };

for (const mode of Object.keys(BEFORE))
  test(`four weeks of ordinary logging lose none of the team's drafts (${mode})`, () => {
    const month = premiseMonth({ mode });
    if (process.env.SHOW) console.log("SIM", JSON.stringify(month));
    const reached = month.applied + month.announced + month.standing;
    assert.equal(month.lost, 0, JSON.stringify(month));
    // A folded draft is the same idea said again: its first ask is the one still counted.
    assert.equal(reached + month.folded, month.drafted);
    if (mode === "review_everything") assert.equal(month.applied + month.announced, 0, "nothing lands without a yes");
    else assert.ok(reached > BEFORE[mode], JSON.stringify(month));
  });
