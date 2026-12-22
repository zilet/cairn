// The unchanging head of a prompt, handed to a CLI as a file for its system prompt, so the
// provider can serve it from its cache on the next turn (agents.json `stable_prefix`).
//
// Three rules hold here. The text is the caller's INSTRUCTIONS only, never anything about
// the person: it stays on disk between runs, unlike a prompt file. The file is an
// optimization: whatever goes wrong with it, the caller sends the whole prompt inline as
// before. And whether a CLI takes the flag is asked of the installed CLI, never assumed.
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { agentDataDir, buildAgentSpawnOptions } from "./agentExecution.js";

export interface AgentStablePrefixDef {
  /** The prefix is written to a file the CLI appends to its system prompt. */
  via: "system_file";
  /** The argv that hands it over; `{prefix_file}` is the path. */
  args: string[];
  /**
   * An argv that names a file which does not exist. A CLI that knows the flag complains
   * about the file, by path, before it calls a model; one that does not complains about
   * the flag. Only the first counts as support.
   */
  probe: string[];
  verified?: string;
  note?: string;
}

const KEEP_UNUSED_MS = 7 * 24 * 60 * 60_000;
const KEEP_TEMP_MS = 60 * 60_000;
const PROBE_TIMEOUT_MS = 10_000;

function prefixDir(): string {
  return path.join(path.resolve(agentDataDir()), "cache", "prompt-prefix");
}

function sweep(dir: string, keep: string): void {
  for (const name of fs.readdirSync(dir)) {
    if (name === keep) continue;
    const file = path.join(dir, name);
    try {
      const age = Date.now() - fs.statSync(file).mtimeMs;
      if (age > (name.endsWith(".txt") ? KEEP_UNUSED_MS : KEEP_TEMP_MS)) fs.rmSync(file, { force: true });
    } catch {
      /* another process swept it first */
    }
  }
}

/**
 * The file holding `text`, written once per content hash and reused; null when it cannot be
 * written. Safe with a second process on the same directory: the name is the content, the
 * write is a rename, and every use refreshes the mtime the sweep reads.
 */
export function stablePrefixFile(text: string): string | null {
  try {
    const dir = prefixDir();
    const name = `${crypto.createHash("sha256").update(text).digest("hex")}.txt`;
    const file = path.join(dir, name);
    try {
      const now = new Date();
      fs.utimesSync(file, now, now);
      if (fs.readFileSync(file, "utf8") === text) return file;
    } catch {
      /* not written yet */
    }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    const temp = path.join(dir, `${name}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`);
    fs.writeFileSync(temp, text, { mode: 0o600, flag: "wx" });
    fs.renameSync(temp, file);
    sweep(dir, name);
    return file;
  } catch {
    return null;
  }
}

export function stablePrefixArgs(def: AgentStablePrefixDef, file: string): string[] {
  return def.args.map((value) => value.replaceAll("{prefix_file}", file));
}

// One answer per command, kept until its CLI is installed, updated or signed in again.
const supported = new Map<string, boolean>();
const probing = new Map<string, Promise<boolean>>();
let epoch = 0;

/** Ask the installed CLI whether it takes the flag. No model call; false on any doubt. */
export function probeStablePrefix(command: string, def: AgentStablePrefixDef | undefined): Promise<boolean> {
  if (def?.via !== "system_file" || !Array.isArray(def.probe) || !def.probe.length) return Promise.resolve(false);
  const known = supported.get(command);
  if (known !== undefined) return Promise.resolve(known);
  const running = probing.get(command);
  if (running) return running;
  const asked = epoch;
  const missing = path.join(prefixDir(), "probe-missing.txt");
  const run = new Promise<boolean>((resolve) => {
    const answer = (ok: boolean) => {
      // An answer from the CLI as it was before an update is not remembered.
      if (asked === epoch) supported.set(command, ok);
      probing.delete(command);
      resolve(ok);
    };
    try {
      const child = execFile(
        command,
        def.probe.map((value) => value.replaceAll("{prefix_file}", missing)),
        { ...buildAgentSpawnOptions({ kind: "version" }), timeout: PROBE_TIMEOUT_MS, encoding: "utf8" },
        (_error, stdout, stderr) => answer(`${stdout ?? ""}${stderr ?? ""}`.includes(missing))
      );
      child.stdin?.on("error", () => {});
      child.stdin?.end();
    } catch {
      answer(false);
    }
  });
  if (!supported.has(command)) probing.set(command, run);
  return run;
}

/** The answer without waiting: until it is known this is false, and one background probe asks. */
export function peekStablePrefix(command: string, def: AgentStablePrefixDef | undefined): boolean {
  const known = supported.get(command);
  if (known === undefined) void probeStablePrefix(command, def);
  return known === true;
}

/** A run that failed over the flag or the file, whatever the probe had said. */
export function stablePrefixRefused(def: AgentStablePrefixDef, file: string, output: string): boolean {
  return output.includes(file) || def.args.some((arg) => arg.startsWith("--") && output.includes(arg));
}

export function noteStablePrefixRefused(command: string): void {
  supported.set(command, false);
}

export function forgetStablePrefix(command?: string): void {
  epoch++;
  if (command === undefined) {
    supported.clear();
    probing.clear();
  } else {
    supported.delete(command);
    probing.delete(command);
  }
}
