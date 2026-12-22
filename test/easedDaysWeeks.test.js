import { test } from "node:test";
import { keepsTheirStrength } from "./_halfAYear.js";

// Nobody answers: long enough to be asked twice. SIM_WEEKS=26 runs the whole half year.
const weeks = Number(process.env.SIM_WEEKS) || 14;
for (const mode of ["review_everything", "off"])
  test(`${weeks} weeks of doing what is offered: ${mode}, nobody answers`, () =>
    keepsTheirStrength(mode, "never", weeks));
