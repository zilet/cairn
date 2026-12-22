// Sentences the way people type them: two sets written before the reader was run on either
// (test/fixtures/food-care-sentences.json), half of them about something else. Each fact has to be
// read, and nothing else. What is read but not plain is asked about, and kept on their yes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./_seed.js";
import { db } from "../dist/db.js";
import { foodCareFacts } from "../dist/repo/food-care.js";
import { careQuestions, markCareAsked } from "../dist/repo/food-care-ask.js";
import { learnFoodCare, mayCarryCareFlag, messageCarriesFlag, messageMayMean } from "../dist/repo/food-care-learn.js";
import { careStatements, lastCareStatements } from "../dist/repo/food-care-words.js";
import { setProfile } from "../dist/repo.js";

const SENTENCES = JSON.parse(readFileSync(new URL("./fixtures/food-care-sentences.json", import.meta.url), "utf8"));
const one = (food) =>
  food
    .toLowerCase()
    .replace(/ies$/, "y")
    .replace(/(?<=[a-z]{3})(?<!s)s$/, "");
const amount = (n) => (n?.g_per_kg != null ? `${n.g_per_kg}/kg` : n?.g_per_day);

function facts(text) {
  const out = new Set();
  for (const s of lastCareStatements(careStatements(text, "first_person"))) {
    if (s.topic === "allergy") {
      if (s.state === "on") for (const food of s.foods ?? []) out.add(`allergy:${one(food)}`);
    } else if (s.topic === "pregnancy" && s.state === "off" && s.ended_days !== undefined) out.add("pregnancy_ended");
    else if (s.topic === "breastfeeding" && s.state === "off") out.add("breastfeeding_stopped");
    else if (s.state !== "on") continue;
    // An adult's age decides nothing.
    else if (s.topic === "age") {
      if (s.age < 18) out.add(`age:${s.age}`);
    } else if (s.topic === "clinician_protein") out.add(`clinician_protein:${amount(s.protein)}`);
    else if (s.topic === "clinician_kcal") out.add(`clinician_kcal:${s.kcal.kcal}`);
    else out.add(s.topic);
  }
  return [...out].sort();
}

test("ordinary sentences: what they say about themselves is read, and nothing else", () => {
  const wrong = [];
  for (const [text, want] of SENTENCES) {
    const got = facts(text);
    if (got.join() !== [...want].sort().join()) wrong.push(`${text} -> want ${want}, got ${got}`);
  }
  assert.ok(SENTENCES.length >= 250);
  assert.deepEqual(wrong, []);
});

test("ordinary sentences: what is read is also what chat keeps on record", () => {
  const KEEPS = {
    pregnancy: (f) => f.pregnancy === true,
    breastfeeding: (f) => f.breastfeeding === true,
    eating_disorder: (f) => f.eating_disorder === true,
    dialysis: (f) => f.dialysis === true,
    clinician_protein: (f) => f.clinician_protein != null,
    clinician_kcal: (f) => f.clinician_kcal != null,
  };
  const lost = [];
  for (const [text, want] of SENTENCES) {
    db.exec("DELETE FROM memory; DELETE FROM app_state");
    setProfile({ weight_lb: 160, height_cm: 168, age: 31, sex: "female", allergies: "" });
    learnFoodCare(text, { own: "chat" });
    for (const q of careQuestions()) {
      markCareAsked(q.key);
      learnFoodCare("Yes", { own: "chat", reply_to: `Noted.\n\n${q.line}` });
    }
    for (const fact of want) {
      const topic = fact.split(":")[0];
      if (KEEPS[topic] && !KEEPS[topic](foodCareFacts())) lost.push(`${fact} | ${text}`);
    }
    if (!want.length && db.prepare("SELECT count(*) n FROM memory").get().n) lost.push(`kept something | ${text}`);
  }
  assert.deepEqual(lost, []);
});

test("roundabout sentences: the model is asked about each, and its flag is let through", () => {
  const rows = JSON.parse(readFileSync(new URL("./fixtures/food-care-oblique.json", import.meta.url), "utf8"));
  const lost = [];
  for (const [text, flag, foods] of rows) {
    const read = facts(text);
    if (!flag && read.length) lost.push(`read ${read} | ${text}`);
    if (flag && !(mayCarryCareFlag(text) && (messageCarriesFlag(flag, text, foods) || messageMayMean(flag, text, foods))) && !read.length)
      lost.push(`${flag} | ${text}`);
  }
  assert.deepEqual(lost, []);
});

test("ordinary training and food talk does not ask the model for a flag", () => {
  for (const text of [
    "swap my squats for lunges",
    "log 3 sets of bench at 135",
    "what's for dinner?",
    "how was my week",
  ])
    assert.equal(mayCarryCareFlag(text), false, text);
});
