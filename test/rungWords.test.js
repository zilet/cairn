// Did they ask for a riskier rung, or say no to it (src/repo/rung-words.ts)?
import { test } from "node:test";
import assert from "node:assert/strict";
import { rungsAskedFor, rungsRefused } from "../dist/repo/rung-words.js";

const asked = (text) => [...rungsAskedFor(text)].sort();
const refused = (text) => [...rungsRefused(text)].sort();

test("only a clear request of their own is a yes", () => {
  const yes = {
    "add archer push-ups": ["Archer Push-Up"],
    "Swap my push-ups for Archer Push-Ups please": ["Archer Push-Up"],
    "can you put nordic curls in my plan?": ["Nordic Curl"],
    "I'm ready for pistols": ["Pistol Squat"],
    "I want to try pistol squats": ["Pistol Squat"],
    "yes to the pistols": ["Pistol Squat"],
    "yes, let's do pistol squats": ["Pistol Squat"],
    "let's add box pistols": ["Box Pistol Squat"],
    "switch from split squats to pistols": ["Pistol Squat"],
    "add nordic negatives": ["Nordic Curl Negative"],
    "I'd like feet-elevated pike push-ups": ["Feet-Elevated Pike Push-Up"],
    "no nordics, but add pistols": ["Pistol Squat"],
  };
  for (const [text, names] of Object.entries(yes)) assert.deepEqual(asked(text), names, text);
});

test("a mention, a story, a worry, a question or someone else is not", () => {
  for (const text of [
    "No nordics",
    "not ready for pistols",
    "I'm not ready for pistols yet",
    "I hate archer push-ups",
    "my friend does nordics",
    "my wife wants to add pistols",
    "Add pistols to Sarah's plan",
    "are pistols safe?",
    "should I do pistols?",
    "can I do pistols?",
    "do pistols hurt your knees",
    "what about pistols?",
    "I tried pistols last week",
    "pistols",
    "ok pistols are scary",
    "I want to know about pistols",
    "I'd love to do pistols someday",
    "maybe add pistols",
    "add pistols if you think I'm ready",
    "don't add nordics",
    "please don't give me pistols",
    "swap the pistols for split squats",
    "switch from pistols to split squats",
    "replace nordics with bridges",
    "remove pistols",
    "make my push work harder",
    "give me something instead of pistols",
    "why can't I do nordics",
    "don't forget to add pistols to the list of things I hate",
    "",
    null,
  ])
    assert.deepEqual(asked(text), [], String(text));
});

test("a plain no is a refusal; anything softer is left alone", () => {
  const nordics = ["Nordic Curl", "Nordic Curl Negative"];
  const pistols = ["Box Pistol Squat", "Pistol Squat"];
  const no = {
    "No nordics": nordics,
    "no more nordic curls please": nordics,
    "no nordic negatives": ["Nordic Curl Negative"],
    "not ready for pistols": pistols,
    "I’m not ready for pistols yet": pistols,
    "I hate archer push-ups": ["Archer Push-Up"],
    "I don't want pistols": pistols,
    "please don't add nordics": nordics,
    "no handstands": ["Handstand Wall Negative"],
    "pistols aren't for me": pistols,
    "skip the nordics": nordics,
  };
  for (const [text, names] of Object.entries(no)) assert.deepEqual(refused(text), names, text);
  for (const text of [
    "my friend hates nordics",
    "are pistols safe?",
    "why can't I do nordics",
    "no problem with pistols",
    "don't forget the pistols",
    "I can't wait to try pistols",
    "no pistols today",
    "add pistols",
    "my knee hurts",
    "no push-ups",
    "no wall sits",
  ])
    assert.deepEqual(refused(text), [], text);
});
