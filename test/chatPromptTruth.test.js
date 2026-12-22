// What both chat lanes are told: today's own number, the person's clock, and the meals of the
// days before that a correction may be about.
import "./_seed.js";
import assert from "node:assert/strict";
import { test } from "node:test";

import { buildChatPrompt } from "../dist/prompt.js";
import * as repo from "../dist/repo.js";
import { flexedDayIntake } from "../dist/repo/day-intake.js";
import { localizeStampsJson } from "../dist/repo/shared.js";
import { addDaysISO } from "../dist/lib/dates.js";
import { runWithTimeZone } from "../dist/tz.js";

test("a turn sent without a zone runs on the device's last known clock", () => {
  repo.recordClientTimeZone("Asia/Tokyo");
  assert.equal(repo.createChatTurn({ message: "hello", agent: "stub" }).tz, "Asia/Tokyo");
  runWithTimeZone("America/Denver", () =>
    assert.equal(repo.createChatTurn({ message: "hello", agent: "stub" }).tz, "America/Denver")
  );
});

test("both lanes carry the day's number, the local clock and yesterday's meals", () => {
  runWithTimeZone("Pacific/Auckland", () => {
    const day = flexedDayIntake();
    const note = repo.addFoodNote("dinner", "rice bowl", { summary: "rice bowl", kcal: 600 }, undefined, {
      date: addDaysISO(day.date, -1),
    });
    const id = Number(note?.id ?? note);
    for (const lane of ["capture", "coach"]) {
      const prompt = buildChatPrompt([], "yesterday's dinner was two bowls", undefined, { lane });
      assert.match(prompt, new RegExp(`RIGHT NOW: \\w+, ${day.date}, .*Pacific/Auckland`), lane);
      assert.match(prompt, /Five tabs: Today, Train, Horizon, Ask, You/, lane);
      assert.ok(lane === "capture" ? prompt.includes('"earlier_food":[{"id":' + id) : prompt.includes(`id ${id}: `), lane);
      assert.doesNotMatch(prompt, /Stand →|Me →|Records screen/, lane);
    }
  });
});

test("a stored UTC stamp reaches chat as the person's own time", () => {
  assert.equal(
    localizeStampsJson('{"created_at":"2026-12-22 03:58:20","eaten_at":"19:30","date":"2026-12-21"}', "America/Denver"),
    '{"created_at":"2026-12-21 20:58","eaten_at":"19:30","date":"2026-12-21"}'
  );
});

// The saved line carries the end date; the model's own day count can be one off it.
test("the actions that save an end date tell the model not to state one", async () => {
  const { CHAT_ACTION_PROMPT_SPECS, NO_END_DATE_IN_REPLY } = await import("../dist/chatActions.js");
  assert.match(NO_END_DATE_IN_REPLY, /no end date/);
  for (const type of ["set_equipment", "set_training_drive"])
    assert.ok(CHAT_ACTION_PROMPT_SPECS[type].guidance.includes(NO_END_DATE_IN_REPLY), type);
});

// Told as a day tag, an illness eases nothing: the timeline record is what the plan reads.
test("the coach is told to file an illness on the timeline, and to close it when it is over", () => {
  const prompt = buildChatPrompt([], "I've caught a cold and feel rough", undefined, { lane: "coach" });
  assert.match(prompt, /When THEY are ill now \(a cold, flu, fever, a stomach bug\), record it as a "life_event"/);
  assert.match(prompt, /resolve_context_event closes[^\n]*says an illness is over/);
  assert.match(prompt, /never use this for an injury, a cold, flu or other illness they name/);
});
