// What a smoke, perf or screenshot run starts is gone when the run is, even when it was
// SIGKILLed and could not clean up (scripts/leave-nothing.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";

const helper = new URL("../scripts/leave-nothing.mjs", import.meta.url).href;

// The child starts a helper of its own, as Chrome does.
const RUNNER = `
  import { spawnKept, tempFolder } from ${JSON.stringify(helper)};
  const folder = tempFolder("cairn-leave-nothing-");
  const child = spawnKept("sh", ["-c", "sleep 300 & echo $!; wait"], { stdio: ["ignore", "pipe", "ignore"] });
  child.stdout.once("data", (own) => console.log(JSON.stringify({ pids: [child.pid, Number(own)], folder })));
  process.on("message", () => { throw new Error("crashed"); });
`;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(holds, what) {
  const deadline = Date.now() + 10_000;
  while (!holds()) {
    assert.ok(Date.now() < deadline, what);
    await pause(20);
  }
}

for (const end of ["SIGKILL", "SIGTERM", "SIGINT", "crash"]) {
  test(`a run that ends by ${end} leaves no child, no helper of it and no temp folder`, async (t) => {
    const runner = spawn(process.execPath, ["--input-type=module", "-e", RUNNER], { stdio: ["ignore", "pipe", "ignore", "ipc"] });
    const bystander = spawn("sleep", ["300"], { stdio: "ignore" });
    t.after(() => (runner.kill("SIGKILL"), bystander.kill("SIGKILL")));
    const [line] = await once(createInterface({ input: runner.stdout }), "line");
    const { pids, folder } = JSON.parse(line);
    t.after(() => pids.filter(alive).forEach((pid) => process.kill(pid, "SIGKILL")));
    assert.ok(pids.every(alive) && existsSync(folder), "all of it is up first");

    const ended = once(runner, "exit");
    if (end === "crash") runner.send("now");
    else runner.kill(end);
    await ended;
    await until(() => !pids.some(alive) && !existsSync(folder), `still there after ${end}`);
    assert.ok(alive(bystander.pid), "the same command started by someone else is left alone");
  });
}

test("every Chrome and server these scripts start goes through the helper", () => {
  for (const name of ["cdp-chrome", "smoke-server", "smoke-browser", "check-perf", "capture-screens"]) {
    const source = readFileSync(new URL(`../scripts/${name}.mjs`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /\bspawn\(|mkdtempSync/, name);
  }
});
