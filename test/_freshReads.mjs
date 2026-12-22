// A second Cairn, started cold on a copy of the database: it answers one screen from nothing
// and exits (twoProcesses.test.js). It shares no memory with the process it is compared with.
import { writeFileSync } from "node:fs";
import { mock } from "node:test";

const { now, date, paths, out } = JSON.parse(process.argv[2]);
mock.timers.enable({ apis: ["Date"], now });
const { answers, serve } = await import("./_rememberedWalk.js");
const app = await serve({ after() {} });
writeFileSync(out, JSON.stringify(await answers(app, date, paths)));
process.exit(0);
