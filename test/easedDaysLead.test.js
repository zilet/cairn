import { test } from "node:test";
import { keepsTheirStrength } from "./_halfAYear.js";

// The server leads and nobody has to answer. SIM_WEEKS=26 runs the whole half year.
const weeks = Number(process.env.SIM_WEEKS) || 9;
test(`${weeks} weeks of doing what is offered: lead, nobody answers`, () => keepsTheirStrength("lead", "never", weeks));
