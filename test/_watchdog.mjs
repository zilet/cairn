// The limits of a test process the runner did not start. `node --test --test-timeout` is a
// timer on the test's own event loop, so a test stuck in a synchronous loop never hears it and
// burns a core until someone notices. This watch runs on its own thread: past the wall-clock or
// memory limit, or once the parent that started the run is gone, the process is killed.
// test/run.mjs holds its own files to the same limits from outside, so they need no second watch.
import { Worker } from "node:worker_threads";

const runnerPid = Number(process.env.CAIRN_TEST_RUNNER_PID);
const fromRunner = runnerPid > 0 && process.ppid === runnerPid;
// `node --test` itself only waits for the files it starts, each of which has its own watch.
const waitsForFiles = process.execArgv.some((arg) => arg === "--test");
// Not `--inspect-port`: `node --test` hands every file its default.
const debugging = process.execArgv.some((arg) => /^--inspect(-brk|-wait)?(=|$)/.test(arg));

const limit = (name, fallback) => {
  const value = Number(process.env[name]);
  return value > 0 ? value : fallback;
};

if (!fromRunner && !waitsForFiles && !debugging) {
  const watch = new Worker(
    `const { workerData: w } = require("node:worker_threads");
     const end = performance.now() + w.ms;
     const stop = (why) => {
       try { require("node:fs").writeSync(2, "\\n[test watchdog] killed " + w.file + ": " + why + "\\n"); } catch {}
       process.kill(process.pid, "SIGKILL");
     };
     setInterval(() => {
       const mb = process.memoryUsage.rss() / 2 ** 20;
       if (performance.now() > end) stop("still running after " + w.ms / 1000 + "s (CAIRN_TEST_FILE_TIMEOUT_MS)");
       else if (mb > w.mb) stop(Math.round(mb) + " MB in use, over " + w.mb + " MB (CAIRN_TEST_RSS_MB)");
       else if (process.ppid !== w.ppid) stop("the process that started it is gone");
     }, 250);`,
    {
      eval: true,
      execArgv: [],
      workerData: {
        file: process.argv[1] ?? "a test process",
        ms: limit("CAIRN_TEST_FILE_TIMEOUT_MS", 120_000),
        mb: limit("CAIRN_TEST_RSS_MB", 2048),
        ppid: process.ppid,
      },
    }
  );
  watch.unref();
}
