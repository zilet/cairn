// pendingFoodEstimate.test.js — food logged and not yet estimated is on the log, in no
// total, never a zero and never a low day (nutrition.ts getDayIntake, intake-window.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { reconcileChatIntakeReply } from "../dist/chat-reconcile.js";
import { classifyIntakeDay, completedIntakeRange } from "../dist/repo/intake-window.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";

const TODAY = localDateISO();
const YESTERDAY = addDaysISO(TODAY, -1);
const log = (date, meal, eaten_at, parsed, status = "done") =>
  db
    .prepare(`INSERT INTO food_notes (date, eaten_at, meal, raw_output, parsed_json, enrichment_status) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(date, eaten_at, meal, "food", JSON.stringify(parsed), status);

test("the coach sees it as being estimated, with nothing said to be left", () => {
  log(TODAY, "breakfast", "08:00", { kcal: 500, protein_g: 30 });
  log(TODAY, "snack", "15:00", { summary: "granola bar" }, "pending");
  const day = repo.getDayIntake(TODAY);
  assert.equal(day.pending, 1);
  assert.equal(day.known.kcal, false);
  assert.equal(day.totals.kcal, 500);
  const seen = repo.getCoachContext().day_intake;
  assert.equal(seen.still_estimating, 1);
  assert.equal(seen.remaining, null);
});

test("a day missing one estimate is not a whole day, so it is never read as low", () => {
  log(YESTERDAY, "breakfast", "08:00", { kcal: 500 });
  log(YESTERDAY, "lunch", "12:30", { kcal: 500 });
  log(YESTERDAY, "snack", "18:00", { kcal: 300 });
  assert.equal(completedIntakeRange(YESTERDAY, YESTERDAY).credible_days, 1);
  log(YESTERDAY, "dinner", "20:00", { summary: "pasta" }, "pending");
  const waiting = completedIntakeRange(YESTERDAY, YESTERDAY);
  assert.equal(waiting.credible_days, 0);
  assert.equal(repo.dayIntakeCoverage(YESTERDAY).coverage, "partial");
  assert.match(repo.dayIntakeCoverage(YESTERDAY).reason, /still being estimated/);
});

test("a day holding only pending food reads as no numbers, not as zero", () => {
  assert.equal(classifyIntakeDay([{ meal: "lunch", eaten_at: null, kcal: NaN, pending: true }]).coverage, "none");
  log(YESTERDAY, "lunch", null, { summary: "soup" }, "pending");
  assert.deepEqual(completedIntakeRange(YESTERDAY, YESTERDAY).days, []);
});

test("a reply that states a total over a pending meal gets no made-up figure back", () => {
  log(TODAY, "snack", null, { summary: "granola bar" }, "pending");
  const reply = "Logged it. That brings you to about 900 kcal so far today.";
  const out = reconcileChatIntakeReply(reply, [{ type: "log_food", result: { date: TODAY, parsed: {} } }]);
  assert.doesNotMatch(out, /\b(?:900|0) kcal/);
  assert.match(out, /once that food is estimated/);
});
