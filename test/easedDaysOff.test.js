import { test } from "node:test";
import { keepsTheirStrength } from "./_halfAYear.js";

// Background work off: nobody can be asked. SIM_WEEKS=26 runs the whole half year.
const weeks = Number(process.env.SIM_WEEKS) || 14;
test(`${weeks} weeks of doing what is offered: off, nobody answers`, () => keepsTheirStrength("off", "never", weeks));
