// What a script here starts ends with it, however it ends: done, thrown, SIGINT, SIGTERM
// (what `timeout` sends), or SIGKILL, which no handler sees.
//
// Each child leads its own process group. A small watcher (this file, run on its own)
// holds the other end of a pipe and is told every child pid and temp folder. The kernel
// closes the pipe when the script is gone; the watcher then kills those groups, removes
// those folders and exits. It only ever acts on the pids and paths it was given.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const children = new Set();
let watcher = null;

const killGroup = (pid) => {
  try { process.kill(-pid, "SIGKILL"); } catch {} // already gone
};
const removeFolder = (dir) => {
  // A process killed a moment ago may still be letting go of its files.
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {}
};

function tell(line) {
  if (!watcher) {
    // Its own session, so a signal sent to the script's group or terminal never reaches it.
    watcher = spawn(process.execPath, [self], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
    watcher.on("error", () => {});
    watcher.stdin.on("error", () => {});
    watcher.unref();
    watcher.stdin.unref();
    process.once("exit", () => children.forEach((child) => killGroup(child.pid)));
    for (const [signal, code] of [["SIGHUP", 129], ["SIGINT", 130], ["SIGTERM", 143]]) {
      process.once(signal, () => process.exit(code));
    }
  }
  watcher.stdin.write(`${JSON.stringify(line)}\n`);
}

/** `spawn`, for a child that must not outlive this process. */
export function spawnKept(command, args, options = {}) {
  tell({}); // the watcher is up before there is anything to lose
  const child = spawn(command, args, { ...options, detached: true });
  if (child.pid == null) return child; // its own "error" event says why
  children.add(child);
  tell({ child: child.pid });
  child.once("exit", () => {
    killGroup(child.pid); // helpers it left behind
    children.delete(child);
    tell({ gone: child.pid });
  });
  return child;
}

/** Kill a `spawnKept` child and its helpers, and wait (at most `ms`) until it is gone. */
export async function endChild(child, ms = 2000) {
  if (child?.pid == null || child.exitCode != null || child.signalCode != null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    child.once("exit", () => (clearTimeout(timer), resolve()));
    killGroup(child.pid);
  });
}

/** A new temp folder that is removed when this process ends, if `dropFolder` did not do it. */
export function tempFolder(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tell({ folder: dir });
  return dir;
}

export function dropFolder(dir) {
  removeFolder(dir);
  tell({ dropped: dir });
}

if (process.argv[1] === self) {
  const pids = new Set();
  const folders = new Set();
  createInterface({ input: process.stdin })
    .on("line", (text) => {
      const line = JSON.parse(text);
      if (line.child) pids.add(line.child);
      if (line.gone) pids.delete(line.gone);
      if (line.folder) folders.add(line.folder);
      if (line.dropped) folders.delete(line.dropped);
    })
    .on("close", () => {
      pids.forEach(killGroup);
      folders.forEach(removeFolder);
    });
}
