import { test } from "node:test";
import { keepsTheirStrength } from "./_halfAYear.js";

// Nobody answers: long enough to be asked twice. SIM_WEEKS=26 runs the whole half year.
// One long season a file (easedDaysOff, easedDaysAnswered, easedDaysLead), so they run side by side.
const weeks = Number(process.env.SIM_WEEKS) || 14;
test(`${weeks} weeks of doing what is offered: review_everything, nobody answers`, () =>
  keepsTheirStrength("review_everything", "never", weeks));
