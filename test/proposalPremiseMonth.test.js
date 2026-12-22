// What becomes of twelve overlapping reviews over four ordinary weeks (_premiseMonth.js).
// Measured on the whole-world fingerprint, before drafts carried a premise, with the same month:
//   lead               12 reached
//   announce_first      1 reached, 0 standing, 2 answered by a review that disagreed, 9 lost
//   review_everything   0 reached, 2 standing, 3 answered by a review that disagreed, 7 lost
// "Lost" is a draft that ended with no word about the lift, the person or the plan.
import assert from "node:assert/strict";
import { test } from "node:test";
import { premiseMonth } from "./_premiseMonth.js";

const ALIVE_BEFORE = { lead: 12, announce_first: 1, review_everything: 2 };

for (const mode of Object.keys(ALIVE_BEFORE))
  test(`every draft of a real-shaped month reaches the person or ends for a named reason (${mode})`, () => {
    const month = premiseMonth({ mode });
    if (process.env.SHOW) console.log("SIM", JSON.stringify(month));
    assert.deepEqual(month.lost, {}, JSON.stringify(month));
    if (mode === "review_everything") assert.equal(month.reached, 0, "nothing lands without a yes");
    // Three sets a lift is the habit and the team asks for one more seven times over: it lands once.
    assert.ok(Math.max(...month.sets) <= 4, JSON.stringify(month));
    const alive = month.reached + month.standing;
    assert.ok(mode === "lead" ? alive === ALIVE_BEFORE.lead : alive > ALIVE_BEFORE[mode] * 2, JSON.stringify(month));
  });

// The same life with a cut in it, and twelve calorie reviews beside the twelve lift ones.
for (const mode of Object.keys(ALIVE_BEFORE))
  test(`every calorie draft of the month reaches the person or ends for a named reason (${mode})`, () => {
    const month = premiseMonth({ mode, food: true });
    if (process.env.SHOW) console.log("SIM", JSON.stringify(month));
    assert.deepEqual([month.lost, month.food.lost], [{}, {}], JSON.stringify(month));
    if (mode === "review_everything") assert.equal(month.food.reached, 0, "nothing lands without a yes");
    assert.ok(month.food.asks_open <= 1, "one calorie ask at a time");
    assert.ok(month.food.lowerings.length <= 2, "two steps down in four weeks at most");
    for (const { kcal, floor } of month.food.lowerings) assert.ok(kcal >= floor, `${kcal} under ${floor}`);
  });
