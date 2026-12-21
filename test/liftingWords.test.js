import "./_seed.js";
import assert from "node:assert/strict";
import { test } from "node:test";

const { liftingStatement, liftingStatementInContext, namesLiftingPause } = await import("../dist/repo/lifting-words.js");

const cases = {
  none: [
    "I don't lift",
    "i dont lift.",
    "I run three times a week and I don't lift.",
    "I don't lift weights at all, I mostly walk and swim.",
    "I'm not a lifter, just want to eat better.",
    "I never lift. I cycle.",
    "I don't do strength training.",
    "I don't do any weights",
    "I'm not interested in lifting.",
    "I don't want to lift, just help me with food.",
    "I only run, no lifting.",
    "I quit lifting.",
    "I started lifting last year but I don't lift anymore.",
    "I do not lift and I have no plans to.",
    "I don't lift and I'm travelling this week.",
  ],
  lifts: [
    "I've started lifting",
    "I started lifting last week.",
    "I lift Tuesday and Thursday.",
    "I don't lift yet, but I want to start lifting.",
    "I'd like to try strength training.",
    "Build me a lifting week, please.",
    "Can't run right now, so I'm back to lifting.",
    "I still lift twice a week.",
    "I want to get into lifting",
  ],
  null: [
    "",
    "I run and swim.",
    "Can't lift this month, sore shoulder.",
    "I can't lift this month. Sore shoulder.",
    "I don't lift right now, my shoulder is sore.",
    "No lifting until I'm home from the trip.",
    "I'm not lifting this week",
    "I don't lift on Mondays.",
    "I don't lift heavy.",
    "I don't lift enough.",
    "I don't lift my kids after surgery",
    "What if I don't lift?",
    "What happens if I don't lift anymore",
    "I used to lift.",
    "I lift my kids all day",
    "My wife doesn't lift.",
    "I don't lift legs the day before a long run",
  ],
};

for (const [want, sentences] of Object.entries(cases)) {
  test(`liftingStatement reads ${want}`, () => {
    for (const s of sentences) assert.equal(String(liftingStatement(s)), want, s);
  });
}

test("a pause is named as a pause, a lasting statement is not", () => {
  for (const s of ["can't lift this month, sore shoulder", "No lifting until I'm home.", "I don't lift right now"])
    assert.equal(namesLiftingPause(s), true, s);
  for (const s of ["I don't lift.", "I run and never lift", "Sore from my run today. I don't lift."])
    assert.equal(namesLiftingPause(s), false, s);
});

test("a bare no answers the coach's own question about lifting, and nothing else", () => {
  assert.equal(liftingStatementInContext("No.", () => "Good to know. Do you lift at all?"), "none");
  assert.equal(liftingStatementInContext("nope, never", () => "Do you do any strength work these days?"), "none");
  assert.equal(liftingStatementInContext("No.", () => "Did you sleep well?"), null);
  assert.equal(liftingStatementInContext("Not this month", () => "Do you lift at all?"), null);
  assert.equal(liftingStatementInContext("I do now, I've started lifting", () => "Do you lift at all?"), "lifts");
});
