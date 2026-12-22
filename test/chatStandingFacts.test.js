// What is on file about a person and rarely moves, as a part of the chat prompt of its own
// (splitChatStanding): the same bytes across a day of ordinary logging and across midnight,
// new bytes the turn after someone changes a fact, and nothing lost between the two parts.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { chatDataOf, standingDataOf, turnDataOf } from "./_chatData.js";
import { db, repo, seedRealShapedChat } from "./_chatRealShape.js";
import { buildChatPromptParts } from "../dist/prompt.js";
import { projectCoachContext, splitChatStanding } from "../dist/prompt/context-projection.js";
import { getCoachContext, resetCoachContextMemo } from "../dist/repo/coach.js";

const parts = (message = "How should I train today?", options = {}) => {
  resetCoachContextMemo();
  return buildChatPromptParts([], message, undefined, { lane: "coach", ...options });
};
const standing = () => parts().standing;

test("the two parts together are the whole core, and a key is in both only for what moves inside it", () => {
  seedRealShapedChat();
  const core = JSON.parse(JSON.stringify(projectCoachContext(getCoachContext(), "chat_core")));
  const { standing: still, turn } = splitChatStanding(core);
  const { profile, directives, memory, learnings, ...rest } = core;
  assert.deepEqual({ ...still.profile, ...turn.profile }, profile);
  assert.deepEqual(Object.keys(turn.profile), ["weight_lb"]);
  const order = (rows) => rows.map((row) => JSON.stringify(row)).sort();
  assert.deepEqual(order([...still.directives, ...(turn.directives ?? [])]), order(directives));
  assert.deepEqual(order(still.memory), order(memory));
  assert.deepEqual(order(still.learnings), order(learnings));
  for (const [key, value] of Object.entries(rest)) assert.deepEqual(still[key] ?? turn[key], value, key);
});

test("a directive that counts days or follows the watch stays with the turn", () => {
  const rows = [
    { marker: "Ferritin", directive: "Iron-rich meals" },
    { marker: "Lean mass", directive: "Hold protein [Note: 5 weeks old]", stale_measurement: true },
    { marker: "HRV", role: "recovery_context", context_note: "running low" },
  ];
  const { standing: still, turn } = splitChatStanding({ directives: rows });
  assert.deepEqual(still.directives, [rows[0]]);
  assert.deepEqual(turn.directives, rows.slice(1));
});

test("a day of logging, and the night after it, leave the standing part byte for byte as it was", () => {
  const { today } = seedRealShapedChat();
  const first = standing();
  assert.ok(first.length > 8_000);
  const moved = [];
  const step = (what, write) => {
    write();
    if (standing() !== first) moved.push(what);
  };
  step("breakfast", () => repo.addFoodNote("breakfast", "", { summary: "Oats and eggs", kcal: 520, protein_g: 34 }));
  step("weigh-in", () => repo.logWeight(184.2, today));
  step("check-in", () => repo.addCheckin(today, { energy: 4, mood: 4, sleep_feel: 3 }));
  step("a set", () => repo.logSetByName({ exercise: "Lat Pulldown", weight: 125, reps: 10, rir: 2 }));
  step("a run", () => db.prepare("INSERT INTO activities (date, type, distance_km, duration_min) VALUES (?, 'running', 6.2, 36)").run(today));
  step("chat", () => repo.addChatMessage("user", "Lunch was good"));
  step("another message", () => {});
  mock.timers.enable({ apis: ["Date"], now: Date.now() + 26 * 60 * 60_000 });
  try {
    step("the next day", () => {});
  } finally {
    mock.timers.reset();
  }
  assert.deepEqual(moved, []);
});

test("a changed fact is in the very next prompt", () => {
  seedRealShapedChat();
  const changes = [
    ["a memory", () => repo.addMemory("Allergic to macadamia", "test"), /Allergic to macadamia/],
    ["the profile", () => repo.setProfile({ about_me: "Keeps alpacas in Quillfeather" }), /alpacas in Quillfeather/],
    ["the family", () => repo.addFamily({ name: "Zebulon", relationship: "brother" }), /Zebulon/],
    [
      "the plan",
      () => {
        const day = repo.getPlan()[0];
        repo.updateTarget(day.day_number, day.items[0].exercise, 212.5);
      },
      /212\.5/,
    ],
  ];
  for (const [what, write, shows] of changes) {
    const before = standing();
    assert.doesNotMatch(before, shows, what);
    write();
    const after = standing();
    assert.notEqual(after, before, what);
    assert.match(after, shows, what);
  }
  const row = repo.listMemory().find((m) => /macadamia/.test(m.content));
  repo.deleteMemory(row.id);
  assert.doesNotMatch(standing(), /macadamia/, "and a removed one is gone");
});

test("a weigh-in reaches the next prompt through the turn's part", () => {
  const { today } = seedRealShapedChat();
  repo.logWeight(181.3, today);
  const { tail } = parts();
  assert.equal(turnDataOf(tail).profile.weight_lb, 181.3);
});

test("what they respond to and what has worked say when by date, in the standing part alone", () => {
  seedRealShapedChat();
  const { standing: text, tail } = parts();
  for (const heading of ["HOW THIS USER RESPONDS", "WHAT WORKS FOR YOU"]) {
    assert.match(text, new RegExp(heading));
    assert.doesNotMatch(tail, new RegExp(heading));
  }
  assert.doesNotMatch(text, /\b\d+ (?:days?|weeks?|hours?) ago\b|\byesterday\b|\bdays? left\b/i);
});

test("capture and the full context keep their one layout, with nothing taken out", () => {
  seedRealShapedChat();
  assert.equal(parts("had eggs", { lane: "capture" }).standing, "");
  const full = parts("hi", { context: "full" });
  assert.equal(full.standing, "");
  assert.ok(chatDataOf(full.head).plan.length);
  assert.deepEqual(standingDataOf(full.head), {});
});
