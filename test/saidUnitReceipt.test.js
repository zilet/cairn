// saidUnitReceipt.test.js — a person who says miles is answered in miles, whatever the
// setting is, in the reply's receipt and in the change's title (distanceUnitSaid).
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { reconcileChatPlanReply } from "../dist/chat-reconcile.js";
import { applyChatActions } from "../dist/chatTurns.js";
import { distanceUnitSaid } from "../dist/repo/display-words.js";

function say(message, easy_km) {
  const { applied } = applyChatActions([{ type: "set_endurance_schedule", easy_km }], { agent: "stub", message });
  const reply = reconcileChatPlanReply("Done.", message, applied, []);
  return { reply, title: db.prepare("SELECT summary FROM brain_decisions ORDER BY id DESC LIMIT 1").get().summary };
}

test("miles in, miles back; kilometres in, kilometres back", () => {
  repo.setSettings({ run_units: "km" });
  const miles = say("make my easy runs 5 miles", 8.05);
  for (const text of Object.values(miles)) {
    assert.match(text, /\b5 mi\b/);
    assert.doesNotMatch(text, /\bkm\b/);
  }
  repo.setSettings({ run_units: "mi" });
  const km = say("easy runs around 10k please", 10);
  for (const text of Object.values(km)) assert.match(text, /\b10 km\b/);
  // No unit said: the setting's.
  assert.match(say("make the easy ones six and a half", 10.46).reply, /6\.5 mi/);
});

test("which unit their words used", () => {
  for (const [text, unit] of [["5 miles", "mi"], ["5mi", "mi"], ["7k", "km"], ["8 kilometres", "km"], ["5 miles or 8 km", null], ["longer", null], ["a mild one", null]])
    assert.equal(distanceUnitSaid(text), unit, text);
});
