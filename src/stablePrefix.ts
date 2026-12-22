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
  /**
   * The CLI also takes its message as blocks (`args`), and hands a block's cache mark on to
   * the provider. What is on file about the person (RunOpts.standingFacts) then goes as a
   * block of its own ahead of the turn, cached apart from the instructions: a new fact
   * writes that block again and nothing else. It travels on stdin and is never on disk.
   */
  blocks?: { args: string[] };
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
// Only what the CLI itself said is an answer: a timeout or silence (a loaded host at
// boot) leaves it unknown, and it is asked again after a wait that doubles each time.
const supported = new Map<string, boolean>();
const probing = new Map<string, Promise<boolean>>();
const askAgain = new Map<string, { at: number; wait: number }>();
const FIRST_WAIT_MS = 60_000;
const LONGEST_WAIT_MS = 60 * 60_000;
let epoch = 0;

function heardNothing(command: string): void {
  const last = askAgain.get(command)?.wait;
  const wait = last ? Math.min(last * 2, LONGEST_WAIT_MS) : FIRST_WAIT_MS;
  askAgain.set(command, { at: Date.now() + wait, wait });
}

/** Did the CLI say it does not know the flag? */
export function stablePrefixRefused(def: AgentStablePrefixDef, output: string): boolean {
  return (
    def.args.some((arg) => arg.startsWith("--") && output.includes(arg)) &&
    /\b(?:unknown|unrecogni[sz]ed|unexpected|invalid|unsupported|not (?:a )?(?:recogni[sz]ed|supported|valid))\b/i.test(
      output
    )
  );
}

/** Ask the installed CLI whether it takes the flag. No model call; false until it says yes. */
export function probeStablePrefix(command: string, def: AgentStablePrefixDef | undefined): Promise<boolean> {
  if (def?.via !== "system_file" || !Array.isArray(def.probe) || !def.probe.length) return Promise.resolve(false);
  const known = supported.get(command);
  if (known !== undefined) return Promise.resolve(known);
  const running = probing.get(command);
  if (running) return running;
  const asked = epoch;
  const missing = path.join(prefixDir(), "probe-missing.txt");
  const run = new Promise<string>((resolve) => {
    try {
      const child = execFile(
        command,
        def.probe.map((value) => value.replaceAll("{prefix_file}", missing)),
        { ...buildAgentSpawnOptions({ kind: "version" }), timeout: PROBE_TIMEOUT_MS, encoding: "utf8" },
        (_error, stdout, stderr) => resolve(`${stdout ?? ""}${stderr ?? ""}`)
      );
      child.stdin?.on("error", () => {});
      child.stdin?.end();
    } catch {
      resolve("");
    }
  }).then((said) => {
    const answer = said.includes(missing) ? true : stablePrefixRefused(def, said) ? false : null;
    // What the CLI said before an update is not remembered.
    if (asked === epoch) {
      probing.delete(command);
      if (answer === null) heardNothing(command);
      else supported.set(command, answer);
    }
    return answer === true;
  });
  probing.set(command, run);
  return run;
}

/** The answer without waiting: until it is known this is false, and one background probe asks when it is due. */
export function peekStablePrefix(command: string, def: AgentStablePrefixDef | undefined): boolean {
  const known = supported.get(command);
  if (known === undefined && Date.now() >= (askAgain.get(command)?.at ?? 0)) void probeStablePrefix(command, def);
  return known === true;
}

/** Is a probe out right now? */
export function stablePrefixProbing(command: string): boolean {
  return probing.has(command);
}

/** The CLI could not open the file: clear it, so the next use writes it again. */
export function dropStablePrefixFile(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* the next use checks it anyway */
  }
}

// ---------- the message in blocks ----------
export type CacheLife = "5m" | "1h";
// How long the CLI keeps its own cache, as its last run reported it. A provider refuses a
// prompt whose marks disagree about it, and it depends on the account, so it is read, never
// assumed: until a run has said, the message goes as one piece. "refused" ends the asking.
const cacheLives = new Map<string, CacheLife | "refused">();

/** The life to mark a block with, or null while the message has to go as one piece. */
export function blockCacheLife(command: string, def: AgentStablePrefixDef | undefined): CacheLife | null {
  const life = def?.blocks?.args?.length ? cacheLives.get(command) : undefined;
  return life && life !== "refused" ? life : null;
}

/** Read the life off a run's own usage report (`cache_creation`), when it wrote anything. */
export function noteCacheLife(command: string, printed: string): void {
  if (cacheLives.get(command) === "refused") return;
  const wrote = (life: CacheLife) => new RegExp(`"ephemeral_${life}_input_tokens"\\s*:\\s*[1-9]`).test(printed);
  if (wrote("1h") !== wrote("5m")) cacheLives.set(command, wrote("1h") ? "1h" : "5m");
}

export function noteBlocksRefused(command: string): void {
  cacheLives.set(command, "refused");
}

/** Did the run fail over the blocks or their cache mark? */
export function blocksRefused(def: AgentStablePrefixDef, output: string): boolean {
  return (
    /\bcache_control\b|\bttl\b/i.test(output) ||
    (!!def.blocks?.args.some((arg) => arg.startsWith("--") && output.includes(arg)) && /\b(?:error|unknown|invalid|requires?)\b/i.test(output))
  );
}

/** One user message, as the line the CLI reads: the facts marked for the cache, then the turn. */
export function blockMessage(facts: string, turn: string, life: CacheLife): string {
  const content = [
    { type: "text", text: facts, cache_control: { type: "ephemeral", ttl: life } },
    { type: "text", text: turn },
  ];
  return `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`;
}

export function noteStablePrefixRefused(command: string): void {
  supported.set(command, false);
}

export function forgetStablePrefix(command?: string): void {
  epoch++;
  for (const known of [supported, probing, askAgain, cacheLives]) {
    if (command === undefined) known.clear();
    else known.delete(command);
  }
}
