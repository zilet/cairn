// A test stuck in a synchronous loop never hears node's own --test-timeout. Every test process
// the runner did not start carries test/_watchdog.mjs, which kills it from another thread.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
async function until(check, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end && !check()) await new Promise((resolve) => setTimeout(resolve, 50));
  return check();
}

function spin(t, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-watchdog-"));
  const pidFile = path.join(dir, "pid");
  const file = path.join(dir, "spin.test.js");
  fs.writeFileSync(
    file,
    `import { test } from "node:test";
import { writeFileSync } from "node:fs";
test("spins", () => { writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); for (;;); });
`
  );
  const childEnv = { ...process.env, DATA_DIR: dir, DB_PATH: path.join(dir, "c.db"), ...env };
  // A nested run that inherits these would take itself for a child of this one.
  delete childEnv.NODE_TEST_CONTEXT;
  delete childEnv.CAIRN_TEST_RUNNER_PID;
  const run = spawn(
    process.execPath,
    ["--test", "--test-timeout=1000", "--import", path.join(here, "_isolate.mjs"), file],
    { cwd: path.dirname(here), env: childEnv, stdio: ["ignore", "pipe", "pipe"] }
  );
  const state = { run, out: "", pid: () => Number(fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8")) };
  for (const stream of [run.stdout, run.stderr]) stream.on("data", (chunk) => (state.out += chunk));
  t.after(() => {
    run.kill("SIGKILL");
    if (state.pid() && alive(state.pid())) process.kill(state.pid(), "SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return state;
}

const skip = process.platform === "win32";

test("a spinning test started with bare node --test is killed at its time limit", { skip }, async (t) => {
  const state = spin(t, { CAIRN_TEST_FILE_TIMEOUT_MS: "3000" });
  const code = await new Promise((resolve) => state.run.on("close", resolve));
  assert.notEqual(code, 0, "the run fails");
  assert.match(state.out, /\[test watchdog\] killed .*still running after 3s/);
  assert.ok(state.pid() > 0 && !alive(state.pid()), "nothing keeps spinning");
});

test("a spinning test does not outlive the node --test that started it", { skip }, async (t) => {
  const state = spin(t, { CAIRN_TEST_FILE_TIMEOUT_MS: "60000" });
  assert.ok(await until(() => state.pid() > 0, 20_000), "the fixture started");
  state.run.kill("SIGKILL");
  assert.ok(await until(() => !alive(state.pid()), 5000), "it was killed once its parent was gone");
});
