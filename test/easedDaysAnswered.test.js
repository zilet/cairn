import { test } from "node:test";
import { keepsTheirStrength } from "./_halfAYear.js";

// The question settled, one way or another, and the weeks after it. SIM_WEEKS=26 runs the
// whole half year.
const weeks = Number(process.env.SIM_WEEKS) || 9;
for (const [mode, answer] of [
  ["review_everything", "no"],
  ["review_everything", "yes"],
  ["lead", "never"],
])
  test(`${weeks} weeks of doing what is offered: ${mode}, answered ${answer}`, () =>
    keepsTheirStrength(mode, answer, weeks));
