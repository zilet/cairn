// A plan day inside a sentence, and a focus written for another weekday: the Brief names a day by
// its short name, never its focus prose, and a run the day no longer has is never announced.
import { test } from "node:test";
import assert from "node:assert/strict";
import "./_seed.js";
import { spokenDayName } from "../dist/repo/plan-selection.js";
import { datedPlanDayFocus } from "../dist/repo/plan-day-focus.js";

const noRuns = { today: null, yesterday: null, tomorrow: null, quality_noun: null };
const on = (focus, calendar = noRuns) => datedPlanDayFocus(focus, "2026-05-04", { calendar });

test("a day is called by its short name, and one without a short name is not called at all", () => {
  const spoken = (name, focus = "Heavy squats, plus single-leg work. No run nearby.") =>
    spokenDayName({ name, focus, day_number: 1 });
  assert.equal(spoken("Lower A — squat focus"), "Lower A");
  assert.equal(spoken("Upper — back width, rear delts & arms"), "upper");
  assert.equal(spoken("Full body (short)"), "full body");
  assert.equal(spoken("Leg day"), "leg");
  assert.equal(spoken("Push"), "push");
  assert.equal(spoken("Day 3"), null, "the focus prose never stands in");
  assert.equal(spoken("Day 3", "Lower body"), "lower body");
  assert.equal(spoken("", ""), null);
});

test("a run or an order of the day written for another weekday goes, the work stays", () => {
  assert.equal(
    on("Optional easy run in the morning, this session later. Bench, cable fly, then the carry."),
    "Bench, cable fly, then the carry."
  );
  assert.equal(on("Run this morning, lift later. Rows and curls."), "Rows and curls.");
  assert.equal(
    on("Heavy squats on the freshest legs of the week, plus ankle work. No run nearby."),
    "Heavy squats, plus ankle work."
  );
  assert.equal(
    on("Easy run in the morning, this session later. Rows.", { ...noRuns, today: "easy" }).startsWith("Rows. "),
    true,
    "a day that does have a run says so from the real calendar"
  );
});

test("words that make no claim about the calendar are left alone", () => {
  for (const focus of ["Heaviest pull of the week, then arms.", "Squat first, hinge second.", "Bench later sets at a lower load."]) {
    assert.equal(on(focus), focus);
  }
});
