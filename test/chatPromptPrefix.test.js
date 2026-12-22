// The chat prompt's unchanging head and how a CLI is handed it (src/stablePrefix.ts):
// the same bytes for everyone on every turn, nothing about the person in the file, and
// the whole prompt inline whenever the CLI cannot take it.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { db, repo } from "./_seed.js";
import {
  buildAgentLaunch,
  invalidateAgentConfigured,
  loadAgents,
  runAgent,
  runAgentStreaming,
  warmStablePrefix,
} from "../dist/agents.js";
import { CHAT_GATED_ACTION_TYPES, CHAT_UNGATED_ACTION_TYPES } from "../dist/chatActions.js";
import {
  CHAT_ACTION_GATE_FOR,
  chatActionGates,
  chatPromptActionTypes,
  chatStablePrefix,
  runQueuedChatTurn,
} from "../dist/chatTurns.js";
import { buildChatPromptParts } from "../dist/prompt.js";
import { peekStablePrefix, probeStablePrefix, stablePrefixFile, stablePrefixProbing } from "../dist/stablePrefix.js";

const partsFor = (message, options = {}, history = []) => {
  const { image, ...rest } = options;
  return buildChatPromptParts(history, message, image, {
    lane: "coach",
    actionTypes: chatPromptActionTypes(chatActionGates({ message, priorAssistant: { message: "" } })),
    ...rest,
  });
};
const shape = (type) => new RegExp(`"type":\\s*"${type}"`);

test("the head is the same bytes whoever asks, whatever they ask and whatever is on file", () => {
  const first = chatStablePrefix(partsFor("How did my week go?"), true);
  assert.ok(first.length > 20_000);
  repo.setProfile({ about_me: "Zebulon keeps alpacas in Quillfeather", bodyweight: 231.7, goal_weight: 219.3 });
  repo.addMemory("Allergic to macadamia", "test");
  repo.setEnduranceSchedule?.({ days: [{ dow: 2, kind: "easy" }] });
  const cases = [
    ["I want to push harder for the next few weeks, open the throttle", {}],
    ["set my squat goal to 140 kg", { lane: "deep" }],
    ["I don't lift", { lifting: "none" }],
    ["what is this?", { image: "/tmp/plate.jpg" }],
    ["and now?", {}, [{ role: "user", content: "Zebulon again" }]],
  ];
  for (const [message, options, history] of cases)
    assert.equal(chatStablePrefix(partsFor(message, options, history), true), first, message);
  assert.doesNotMatch(first, /Zebulon|alpaca|Quillfeather|231\.7|219\.3|macadamia/);
  assert.doesNotMatch(first, /\b20\d\d-\d\d-\d\d\b/, "no date");
});

test("only the lean coach and deep prompt has one: a web turn, capture and the full context do not", () => {
  assert.equal(chatStablePrefix(partsFor("hi", { lane: "capture" }), false), undefined);
  assert.equal(chatStablePrefix(partsFor("hi", { context: "full" }), false), undefined);
  assert.equal(chatStablePrefix(partsFor("hi", { web: { mode: "search" } }), false), undefined);
  assert.equal(chatStablePrefix(partsFor("hi"), false), partsFor("hi").head);
});

test("the head holds every ungated action and no gated one; the tail says which gated ones are open", () => {
  assert.deepEqual([...CHAT_GATED_ACTION_TYPES].sort(), Object.keys(CHAT_ACTION_GATE_FOR).sort());
  const shut = partsFor("How did my week go?");
  for (const type of CHAT_UNGATED_ACTION_TYPES) assert.match(shut.head, shape(type));
  for (const type of CHAT_GATED_ACTION_TYPES) {
    assert.doesNotMatch(shut.head, shape(type), `${type} is not promised to everyone`);
    assert.match(shut.tail, new RegExp(`^- ${type}: `, "m"), `${type} is named as shut`);
  }
  const open = partsFor("set my squat goal to 140 kg");
  assert.match(open.tail, /ALSO OPEN NOW[^\n]*set_strength_objective/);
  assert.match(open.tail, shape("set_strength_objective"));
  assert.ok(open.tail.indexOf("THIS TURN'S ACTIONS") < open.tail.indexOf("USER'S MESSAGE"));
});

test("a stored turn names the head to the runner, and the prompt it passes still begins with it", async () => {
  repo.setSettings({ chat_context: "lean" });
  const message = "How should I think about this week?";
  const userMessage = repo.addChatMessage("user", message);
  const turn = repo.createChatTurn({ message, user_message_id: userMessage.id, agent: "stub" });
  const seen = [];
  const raw = "===CAIRN_REPLY===\nKeep it steady.";
  const fake = async (_name, prompt, opts) => {
    seen.push({ prompt, opts });
    return { raw, stderr: "", parsed: null, code: 0, truncated: false };
  };
  await runQueuedChatTurn(turn.id, { runAgent: fake, runAgentStreaming: fake });
  assert.ok(seen.length);
  assert.ok(seen[0].opts.stablePrefix);
  assert.ok(seen[0].prompt.startsWith(seen[0].opts.stablePrefix));
  const parts = db
    .prepare("SELECT prompt_bytes, prompt_parts_json FROM agent_runs WHERE op = 'chat' ORDER BY id DESC LIMIT 1")
    .get();
  const { photo, ...sizes } = JSON.parse(parts.prompt_parts_json);
  assert.equal(photo, 0);
  assert.ok(sizes.prefix > 20_000);
  assert.equal(
    Object.values(sizes).reduce((a, b) => a + b, 0),
    parts.prompt_bytes
  );
});

// ---------- delivery, against a fake CLI ----------
const HEAD = "STANDING INSTRUCTIONS\nBe brief.";
const DATA = '\n\nDATA: {"secret":"blood"}';

/** A CLI that behaves like `mode` and records each launch: its argv, stdin and the file's text. */
function withCli(mode, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-prefix-"));
  const logFile = path.join(dir, "log");
  const cli = path.join(dir, "cli.cjs");
  fs.writeFileSync(
    cli,
    `#!${process.execPath}
const fs = require("fs");
const argv = process.argv.slice(2);
const at = argv.indexOf("--append-system-prompt-file");
const file = at < 0 ? null : argv[at + 1];
const probing = argv.includes("probe");
const mode = ${JSON.stringify(mode)};
const fail = (words) => { process.stderr.write(words); process.exit(1); };
const stdin = probing ? "" : fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ probing, argv, stdin, text: file && fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null }) + "\\n");
const nth = fs.readFileSync(${JSON.stringify(logFile)}, "utf8").trim().split("\\n").filter((l) => JSON.parse(l).probing === probing).length;
if (probing && (mode === "silent" || (mode === "late" && nth === 1))) process.exit(1);
if (probing && mode === "noisy") fail("the disk is busy");
if (file && mode === "lost" && !probing && nth === 1) { fs.rmSync(file); }
if (file && (mode === "old" || (mode === "changed" && !probing))) fail("error: unknown option '--append-system-prompt-file'");
if (file && !fs.existsSync(file)) fail("Error: Append system prompt file not found: " + file);
if (mode === "broken") fail("the provider is down");
if (mode === "unmarked" && stdin.includes("cache_control")) fail("API Error: 400 messages.0.content.1.cache_control.ttl: a 1h block must not come after a 5m block");
const cache_creation = { ephemeral_1h_input_tokens: mode === "short" ? 0 : 900, ephemeral_5m_input_tokens: mode === "short" ? 900 : 0 };
process.stdout.write(JSON.stringify({ type: "result", subtype: "success", result: "fine", usage: { input_tokens: 2, cache_creation } }) + "\\n");
`,
    { mode: 0o755 }
  );
  const config = path.join(dir, "agents.json");
  const def = loadAgents().claude;
  fs.writeFileSync(
    config,
    JSON.stringify({ fake: { ...def, command: cli, env_required: [], auth_state: undefined, status_check: undefined } })
  );
  const before = process.env.AGENTS_CONFIG;
  process.env.AGENTS_CONFIG = config;
  const launches = () =>
    fs.existsSync(logFile)
      ? fs
          .readFileSync(logFile, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
  return (async () => {
    try {
      await run({ launches, runs: () => launches().filter((l) => !l.probing) });
    } finally {
      process.env.AGENTS_CONFIG = before;
      invalidateAgentConfigured();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  })();
}

test("a CLI that takes the file gets the head there and the rest on stdin, streamed or not", () =>
  withCli("new", async ({ runs }) => {
    assert.equal(await warmStablePrefix("fake"), true);
    await runAgent("fake", HEAD + DATA, { timeoutMs: 10_000, stablePrefix: HEAD });
    await runAgentStreaming("fake", HEAD + DATA, { timeoutMs: 10_000, stablePrefix: HEAD, onDelta: () => {} });
    assert.equal(runs().length, 2);
    for (const { argv, stdin, text } of runs()) {
      assert.equal(text, HEAD);
      assert.ok(!argv.some((arg) => arg.includes("blood")), "DATA never travels in argv, however short");
      assert.match(stdin, /blood/);
      assert.doesNotMatch(stdin, /STANDING INSTRUCTIONS/);
      assert.match(stdin.split("\n")[0], /no tools|tools/i, "the tool policy still leads the message");
      assert.ok(argv.includes("--tools"), "and its flags still expand");
    }
  }));

test("a CLI without the flag gets the whole prompt, and its run is never spent finding out", () =>
  withCli("old", async ({ runs }) => {
    assert.equal(await warmStablePrefix("fake"), false);
    await runAgent("fake", HEAD + DATA, { timeoutMs: 10_000, stablePrefix: HEAD });
    assert.equal(runs().length, 1);
    const [{ argv, stdin, text }] = runs();
    assert.equal(text, null);
    assert.ok(`${argv.join(" ")}${stdin}`.includes(HEAD + DATA));
  }));

test("before the answer is in, the prompt goes whole and nothing waits", () =>
  withCli("new", async ({ runs }) => {
    await runAgent("fake", HEAD + DATA, { timeoutMs: 10_000, stablePrefix: HEAD });
    assert.equal(runs()[0].text, null);
    assert.equal(await warmStablePrefix("fake"), true);
  }));

test("a run that refuses the file is run once more, whole, and the file is not tried again", () =>
  withCli("changed", async ({ runs }) => {
    assert.equal(await warmStablePrefix("fake"), true);
    const res = await runAgent("fake", HEAD + DATA, { timeoutMs: 10_000, stablePrefix: HEAD });
    assert.equal(res.code, 0);
    assert.equal(runs().length, 2);
    await runAgent("fake", HEAD + DATA, { timeoutMs: 10_000, stablePrefix: HEAD });
    assert.equal(runs().length, 3);
  }));

test("a CLI that answered nothing is not remembered as refusing: it is asked again, later and not on every turn", () =>
  withCli("late", async ({ launches, runs }) => {
    const probes = () => launches().filter((l) => l.probing).length;
    const turn = () => runAgent("fake", HEAD + DATA, { timeoutMs: 10_000, stablePrefix: HEAD });
    assert.equal(await warmStablePrefix("fake"), false);
    mock.timers.enable({ apis: ["Date"], now: Date.now() });
    try {
      await turn();
      await turn();
      assert.equal(probes(), 1, "not on every turn");
      mock.timers.tick(2 * 60_000);
      await turn();
      assert.ok(
        runs().every((l) => l.text === null),
        "the turn that asks again still goes out whole"
      );
      assert.equal(await warmStablePrefix("fake"), true);
      assert.equal(probes(), 2);
      await turn();
      assert.equal(runs().at(-1).text, HEAD);
    } finally {
      mock.timers.reset();
    }
  }));

for (const mode of ["silent", "noisy"])
  test(`a probe that ends ${mode} leaves the wait growing, never an answer`, () =>
    withCli(mode, async ({ launches }) => {
      const def = loadAgents().fake;
      const probes = () => launches().filter((l) => l.probing).length;
      mock.timers.enable({ apis: ["Date"], now: Date.now() });
      try {
        assert.equal(await probeStablePrefix(def.command, def.stable_prefix), false);
        const askAfter = async (ms) => {
          mock.timers.tick(ms);
          peekStablePrefix(def.command, def.stable_prefix);
          if (stablePrefixProbing(def.command)) await probeStablePrefix(def.command, def.stable_prefix);
          return probes();
        };
        assert.equal(await askAfter(61_000), 2);
        assert.equal(await askAfter(61_000), 2, "the second wait is longer");
        assert.equal(await askAfter(61_000), 3);
      } finally {
        mock.timers.reset();
      }
    }));

test("a file that went missing costs one retry, is written again, and is used on the next turn", () =>
  withCli("lost", async ({ runs }) => {
    assert.equal(await warmStablePrefix("fake"), true);
    const turn = () => runAgent("fake", HEAD + DATA, { timeoutMs: 10_000, stablePrefix: HEAD });
    assert.equal((await turn()).code, 0);
    assert.equal(runs().length, 2);
    assert.ok(`${runs()[1].argv.join(" ")}${runs()[1].stdin}`.includes(HEAD + DATA), "the retry goes whole");
    assert.equal((await turn()).code, 0);
    assert.equal(runs().length, 3);
    assert.equal(runs()[2].text, HEAD);
  }));

test("any other failure is the run's own and is not repeated", () =>
  withCli("broken", async ({ runs }) => {
    assert.equal(await warmStablePrefix("fake"), true);
    const res = await runAgent("fake", HEAD + DATA, { timeoutMs: 10_000, stablePrefix: HEAD });
    assert.equal(res.code, 1);
    assert.equal(runs().length, 1);
  }));

test("a prompt that does not begin with the named head, or a run that names none, is as before", () =>
  withCli("new", async ({ runs }) => {
    assert.equal(await warmStablePrefix("fake"), true);
    await runAgent("fake", `Other.${DATA}`, { timeoutMs: 10_000, stablePrefix: HEAD });
    await runAgent("fake", HEAD + DATA, { timeoutMs: 10_000 });
    assert.ok(runs().every((l) => l.text === null));
  }));

test("a launch without a prefix is byte for byte what it was, and only claude declares one", () => {
  const agents = loadAgents();
  assert.deepEqual(
    Object.keys(agents).filter((name) => agents[name].stable_prefix),
    ["claude"]
  );
  const bare = { ...agents.claude, stable_prefix: undefined };
  assert.deepEqual(buildAgentLaunch(agents.claude, agents.claude.args, "hi"), buildAgentLaunch(bare, bare.args, "hi"));
});

test("the file is private, reused, rewritten when it was damaged, and old ones are cleared", () => {
  const dir = path.dirname(stablePrefixFile("alpha"));
  fs.rmSync(dir, { recursive: true });
  const file = stablePrefixFile("alpha");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  const { ino } = fs.statSync(file);
  assert.equal(stablePrefixFile("alpha"), file);
  assert.equal(fs.statSync(file).ino, ino, "written once");
  fs.writeFileSync(file, "damaged");
  assert.equal(fs.readFileSync(stablePrefixFile("alpha"), "utf8"), "alpha");
  const old = new Date(Date.now() - 8 * 24 * 60 * 60_000);
  fs.utimesSync(file, old, old);
  fs.writeFileSync(path.join(dir, "x.tmp"), "");
  fs.utimesSync(path.join(dir, "x.tmp"), old, old);
  const next = stablePrefixFile("beta");
  assert.deepEqual(fs.readdirSync(dir), [path.basename(next)]);
});

test("a second process shares the file, and a data directory that cannot be written means no file", () => {
  const url = pathToFileURL(path.resolve("dist/stablePrefix.js")).href;
  const inChild = (dataDir) =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { stablePrefixFile } from ${JSON.stringify(url)}; process.stdout.write(String(stablePrefixFile("shared")));`,
      ],
      { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "", DATA_DIR: dataDir } }
    ).stdout;
  assert.equal(inChild(process.env.DATA_DIR), stablePrefixFile("shared"));
  const blocked = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cairn-prefix-")), "file");
  fs.writeFileSync(blocked, "");
  assert.equal(inChild(blocked), "null");
});

// ---------- the standing facts, as a cached block of their own ----------
const FACTS = '\n\nON FILE: {"blood":"type"}';
const TURN = "\n\nWhat about tomorrow?";
const factsTurn = (options = {}) =>
  runAgentStreaming("fake", HEAD + FACTS + TURN, {
    timeoutMs: 10_000,
    stablePrefix: HEAD,
    standingFacts: FACTS,
    onDelta: () => {},
    ...options,
  });

for (const [mode, ttl] of [["new", "1h"], ["short", "5m"]])
  test(`once a run has said its cache lasts ${ttl}, the facts go as a block marked the same, on stdin only`, () =>
    withCli(mode, async ({ runs }) => {
      await warmStablePrefix("fake");
      await factsTurn();
      const [first] = runs();
      assert.ok(first.stdin.indexOf("ON FILE") < first.stdin.indexOf("What about tomorrow?"), "the first goes in one piece");
      assert.ok(!first.argv.includes("--input-format"));
      await factsTurn();
      const { argv, stdin, text } = runs()[1];
      assert.equal(argv[argv.indexOf("--input-format") + 1], "stream-json");
      const { message } = JSON.parse(stdin);
      assert.deepEqual(message.content[0], { type: "text", text: FACTS.trim(), cache_control: { type: "ephemeral", ttl } });
      assert.match(message.content[1].text, /What about tomorrow\?$/);
      assert.match(message.content[1].text.split("\n")[0], /tools/i, "the tool policy still leads the turn");
      assert.equal(message.content[1].cache_control, undefined);
      assert.equal(text, HEAD, "nothing about the person is in the file");
      assert.ok(!argv.some((arg) => arg.includes("blood")), "or in argv");
      assert.ok(argv.includes("--tools"), "and the tool flags still expand");
    }));

test("a refused block costs one more run, in one piece, and is not tried again", () =>
  withCli("unmarked", async ({ runs }) => {
    await warmStablePrefix("fake");
    await factsTurn();
    const res = await factsTurn();
    assert.equal(res.code, 0);
    assert.equal(runs().length, 3);
    assert.equal(runs()[2].text, HEAD, "the instructions still go as the file");
    assert.match(runs()[2].stdin, /ON FILE[\s\S]*What about tomorrow/);
    await factsTurn();
    assert.equal(runs().length, 4);
    assert.ok(!runs()[3].argv.includes("--input-format"));
  }));

test("a CLI with no file, and a run that is not streamed, read the same words in one piece", () =>
  withCli("old", async ({ runs }) => {
    await warmStablePrefix("fake");
    await factsTurn();
    await runAgent("fake", HEAD + FACTS + TURN, { timeoutMs: 10_000, stablePrefix: HEAD, standingFacts: FACTS });
    for (const { argv, stdin } of runs()) assert.ok(`${argv.join(" ")}${stdin}`.includes(HEAD + FACTS + TURN));
  }));
