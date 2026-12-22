// How much of an endless conversation one prompt carries (src/chatWindow.ts). Every word,
// number and date here is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { runQueuedChatTurn } from "../dist/chatTurns.js";
import { CHAT_HISTORY_MAX_CHARS, CHAT_HISTORY_SCAN_ROWS, chatHistoryWindow } from "../dist/chatWindow.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.now();
const stamp = (ago) => new Date(NOW - ago).toISOString().slice(0, 19).replace("T", " ");

let nextId = 1;
const row = (role, content, ago, meta = null, reply_to = null) => ({
  id: nextId++,
  role,
  content,
  created_at: stamp(ago),
  meta,
  reply_to,
});
const LOGGED = { routing: { lane: "capture" }, applied: [{ type: "log_food", result: { id: 1 } }] };
const meal = (what, ago, answer = "Logged.", meta = LOGGED) => {
  const user = row("user", what, ago);
  return [user, row("assistant", answer, ago - 5_000, meta, user.id)];
};
const talk = (question, answer, ago) => [
  row("user", question, ago),
  row("assistant", answer, ago - 20_000, { routing: { lane: "coach" } }),
];
const windowOf = (rows) => chatHistoryWindow(rows, stamp(0));
const words = (history) => history.coach.filter((line) => line.role !== "gap").map((line) => line.content);
const rendered = (history) =>
  history.coach
    .map((l) => (l.role === "gap" ? l.content : `[${l.at}] ${l.role === "user" ? "User" : "Coach"}: ${l.content}`))
    .join("\n").length;

test("a small conversation goes whole", () => {
  const rows = talk("Is the hill loop too much?", "Keep it, but walk the steep part.", 10 * MINUTE);
  const history = windowOf(rows);
  assert.deepEqual(
    words(history),
    rows.map((r) => r.content)
  );
  assert.equal(history.older, false);
  assert.ok(history.coach.every((line) => line.at));
  assert.deepEqual(windowOf([]), { coach: [], capture: [], older: false });
});

test("no shape of thread sends more than the cap, and the last four messages always go", () => {
  const long = (n) => "a word or two ".repeat(400).slice(0, n);
  const alternating = (count, size, gap) =>
    Array.from({ length: count }, (_, i) =>
      row(i % 2 ? "assistant" : "user", `${i}: ${long(size)}`, (count - i) * gap)
    );
  const shapes = {
    "twenty long messages": alternating(20, 4_200, MINUTE),
    "four hundred in a day": alternating(400, 90, 3 * MINUTE).slice(-CHAT_HISTORY_SCAN_ROWS),
    "one huge paste": [...talk("hi", "hello", HOUR), row("user", long(60_000), 5 * MINUTE)],
    "four huge receipts after a huge reply": [
      ...alternating(2, 9_000, 2 * DAY),
      ...meal(long(9_000), 3 * MINUTE, long(9_000)),
      ...meal(long(9_000), 2 * MINUTE, long(9_000)),
    ],
    "huge and old": alternating(30, 9_000, 9 * DAY),
    "accents and emoji": alternating(20, 10, MINUTE).map((r) => ({ ...r, content: "š🏃🏽‍♀️".repeat(900) })),
  };
  for (const [name, rows] of Object.entries(shapes)) {
    const history = windowOf(rows);
    assert.ok(rendered(history) <= CHAT_HISTORY_MAX_CHARS, `${name}: ${rendered(history)}`);
    const last = rows.slice(-4).map((r) => r.content.slice(0, 40));
    assert.deepEqual(
      words(history)
        .slice(-last.length)
        .map((c) => c.slice(0, 40)),
      last,
      name
    );
    assert.ok(
      words(history).every((c) => c.isWellFormed()),
      name
    );
  }
  assert.equal(windowOf(shapes["four hundred in a day"]).older, true);
});

test("a long paste keeps its start, its end and the number that opens the rest", () => {
  const paste = row("user", `First line. ${"middle ".repeat(3_000)}Last line.`, 5 * MINUTE);
  const [text] = words(windowOf([paste]));
  assert.ok(text.startsWith("First line.") && text.endsWith("Last line."));
  assert.match(text, new RegExp(`whole message is number ${paste.id}\\b`));
});

test("the coach's newest reply is nearly whole, so 'swap the third one' has its list", () => {
  const list = Array.from({ length: 60 }, (_, i) => `${i + 1}. Lift number ${i + 1}, three sets of eight.`).join("\n");
  const history = windowOf(talk("Build me a list", list, 5 * MINUTE));
  assert.equal(words(history)[1], list);
});

test("months of silence still show the last exchange, with its date", () => {
  const history = windowOf([
    ...talk("Older question", "Older answer", 200 * DAY),
    ...talk("Shall I enter the lake race?", "Want me to set it as your goal?", 90 * DAY),
  ]);
  assert.equal(history.coach.length, 4);
  assert.match(history.coach.at(-1).at, /^[A-Z][a-z]{2} \d/);
});

test("yesterday's talk comes along shortened; the day before that does not", () => {
  const history = windowOf([
    ...talk("Three days ago", "Gone", 3 * DAY),
    ...talk("Same as yesterday?", "The row and the split squat, four sets each. ".repeat(30), 26 * HOUR),
    ...talk("One", "Two", 8 * HOUR),
    ...talk("Three", "Four", 7 * HOUR),
  ]);
  const text = words(history).join("\n");
  assert.match(text, /The row and the split squat/);
  assert.doesNotMatch(text, /Three days ago|Gone/);
  assert.ok(words(history)[1].length <= 500);
  assert.equal(history.older, true);
});

test("logging leaves before talk does, and a question asked while logging is talk", () => {
  const question = talk("Is Friday free?", "Which would you rather: the long run Friday, or Saturday?", 30 * HOUR);
  const logs = Array.from({ length: 6 }, (_, i) => meal(`porridge ${i}`, 20 * HOUR - i * 2 * HOUR)).flat();
  const history = windowOf([...question, ...logs]);
  const text = words(history).join("\n");
  assert.match(text, /long run Friday, or Saturday\?/, "the open question is still there");
  assert.doesNotMatch(text, /porridge [0-3]/);
  assert.match(text, /porridge 5/, "and so is what was just logged");

  const asked = windowOf([
    ...meal("two eggs", 20 * HOUR, "Logged. Was that with toast?"),
    ...meal("rice", 19 * HOUR, "Saved nothing.", {
      routing: { lane: "capture" },
      applied: [{ type: "log_food", error: "no" }],
    }),
    ...talk("One", "Two", 8 * HOUR),
    ...talk("Three", "Four", 7 * HOUR),
  ]);
  assert.match(words(asked).join("\n"), /with toast\?[\s\S]*Saved nothing/);
});

test("the last real exchange survives a week of nothing but meals", () => {
  const history = windowOf([
    ...talk("Did you look at the calf?", "Tell me on Sunday how it felt on the stairs.", 8 * DAY),
    ...Array.from({ length: 30 }, (_, i) => meal(`soup ${i}`, 7 * DAY - i * 5 * HOUR)).flat(),
  ]);
  assert.match(words(history)[1], /how it felt on the stairs/);
});

test("in a burst of talk the meals just logged stay beside it, the older ones make room", () => {
  const history = windowOf([
    ...Array.from({ length: 12 }, (_, i) => meal(`snack ${i};`, 100 * MINUTE - i * MINUTE)).flat(),
    ...talk("And the plan?", "Hold it.", 20 * MINUTE),
    ...meal("a bowl of lentils", 2 * MINUTE),
  ]);
  const text = words(history).join("\n");
  assert.match(text, /And the plan\?[\s\S]*a bowl of lentils/);
  assert.doesNotMatch(text, /snack 3;/);
});

test("two questions sent at once keep the meal with its own receipt", () => {
  const first = row("user", "banana", 20 * HOUR);
  const second = row("user", "Is the knee fine to run on", 20 * HOUR - 1_000);
  const history = windowOf([
    first,
    second,
    row("assistant", "Logged.", 20 * HOUR - 5_000, LOGGED, first.id),
    row("assistant", "Yes, easy only.", 20 * HOUR - 9_000, { routing: { lane: "coach" } }, second.id),
    ...talk("One", "Two", 8 * HOUR),
    ...talk("Three", "Four", 7 * HOUR),
  ]);
  assert.deepEqual(words(history).slice(0, 2), ["Is the knee fine to run on", "Yes, easy only."]);
});

test("messages left out in the middle say how many, where they were", () => {
  const history = windowOf([
    ...talk("Did you look at the calf?", "Tell me on Sunday how it felt on the stairs.", 8 * DAY),
    ...meal("soup", 7 * HOUR),
    ...meal("rice", 6 * HOUR),
    ...meal("figs", 5 * HOUR),
  ]);
  assert.deepEqual(
    history.coach.map((line) => (line.role === "gap" ? line.content : line.role)),
    ["user", "assistant", "[2 messages not shown]", "user", "assistant", "user", "assistant"]
  );
  assert.ok(
    windowOf(talk("One", "Two", HOUR)).coach.every((line) => line.role !== "gap"),
    "nothing missing, nothing said"
  );
  // Many holes at once still fit: the lines that name them are counted too.
  const holed = Array.from({ length: 40 }, (_, i) => [
    ...talk("ab ".repeat(40), "cd ".repeat(40), (81 - 2 * i) * MINUTE),
    ...meal("porridge", (80 - 2 * i) * MINUTE),
  ]).flat();
  const full = windowOf(holed);
  assert.ok(full.coach.filter((line) => line.role === "gap").length > 5);
  assert.ok(rendered(full) <= CHAT_HISTORY_MAX_CHARS, String(rendered(full)));
});

test("the capture lane keeps the last six messages, whatever they are", () => {
  const history = windowOf(Array.from({ length: 6 }, (_, i) => meal(`toast ${i}`, 30 * HOUR - i * HOUR)).flat());
  assert.equal(history.capture.length, 6);
  assert.equal(history.capture[0].content, "toast 3");
});

// ---------- whole stored turns ----------
function say(role, content, ago, meta) {
  const saved = repo.addChatMessage(role, content, role === "assistant" ? "stub" : null, meta);
  db.prepare("UPDATE chat_messages SET created_at = ? WHERE id = ?").run(stamp(ago), saved.id);
  return saved.id;
}
async function turnWith(message, routing) {
  const user = repo.addChatMessage("user", message);
  const turn = repo.createChatTurn({
    message,
    user_message_id: user.id,
    agent: "stub",
    ...(routing ? { routing } : {}),
  });
  const seen = [];
  const fake = async (_name, prompt, opts) => {
    seen.push({ prompt, prefix: opts.stablePrefix });
    return { code: 0, raw: "===CAIRN_REPLY===\nFine.", stderr: "" };
  };
  await runQueuedChatTurn(turn.id, {
    runAgent: fake,
    supportsStream: () => false,
    resolveReadTransport: () => ({ transport: "prompt_loop" }),
  });
  return seen[0];
}

test("a stored turn: photos are named, older talk is said to exist, and the prefix never moves", async () => {
  const empty = await turnWith("How is the week?");
  assert.doesNotMatch(empty.prompt, /earlier messages are not shown/);
  repo.archiveChat();
  for (let i = 40; i > 0; i--) {
    say(i % 2 ? "assistant" : "user", `Line ${i} about the harbour route.`, i * 5 * HOUR);
    if (i !== 5) continue;
    say("user", "plums", 24 * HOUR);
    say("assistant", "Logged.", 24 * HOUR - 5_000, LOGGED);
  }
  say("user", "(photo)", 3 * MINUTE, { image: "/api/chat-images/invented.jpg" });
  const full = await turnWith("How is the week?");
  assert.match(full.prompt, /CONVERSATION SO FAR:\n\(Some earlier messages are not shown\./);
  assert.match(full.prompt, /\(photo\) \[photo attached\]/);
  assert.match(full.prompt, /Line 5 about[^\n]*\n\[2 messages not shown\]\n[^\n]*Line 4 about/);
  assert.doesNotMatch(full.prompt, /invented\.jpg|Line 30 about/);
  assert.ok(full.prefix.length > 20_000);
  assert.equal(full.prefix, empty.prefix);
  const sizes = JSON.parse(
    db.prepare("SELECT prompt_parts_json FROM agent_runs ORDER BY id DESC LIMIT 1").get().prompt_parts_json
  );
  assert.ok(sizes.history < CHAT_HISTORY_MAX_CHARS);
});
