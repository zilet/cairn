// What a person HAS to train with: unstated, nothing, some things and a gym are four
// different answers, read by one parser. Plus the fact sheet, the log's additions, a trip's
// override and what each exercise takes.
import { test } from "node:test";
import assert from "node:assert/strict";
import "./_seed.js";
import {
  equipmentPromptBlock,
  exerciseFit,
  parseEquipmentCapability,
  standingCapability,
} from "../dist/repo/equipment-capability.js";
import { equipmentOn, setEquipmentProfile, standingEquipment, stateEquipment } from "../dist/repo/equipment.js";
import { examplesForGroup, parseEquipment, suggestAlternatives } from "../dist/repo/exercise-variations.js";
import { ageBand, personFacts } from "../dist/repo/person-facts.js";
import { addContextEvent } from "../dist/repo/health.js";
import { upsertExercise } from "../dist/repo/exercises.js";
import { logSetByName } from "../dist/repo/sessions.js";
import { setProfile } from "../dist/repo/profile.js";

const DAY = "2031-06-18";
const read = (text) => standingCapability(parseEquipmentCapability(text));

test("unstated, none, partial and gym are four different answers", () => {
  const cases = [
    ["", "unstated", false, false],
    [null, "unstated", false, false],
    ["I like training in the morning", "unstated", false, false],
    ["no equipment", "none", true, true],
    ["None", "none", true, true],
    ["none, just the floor", "none", true, true],
    ["bodyweight only", "none", true, true],
    ["I don't have any weights", "none", true, true],
    ["nothing but bodyweight", "none", true, true],
    ["resistance bands", "partial", true, false],
    ["bands and a pull-up bar", "partial", true, false],
    ["only dumbbells", "partial", true, true],
    ["no gym, just a pair of dumbbells", "partial", true, true],
    ["nothing but dumbbells", "partial", true, true],
    ["full gym", "gym", false, false],
    ["Commercial gym setup: barbell, dumbbells", "gym", false, false],
    ["barbell, dumbbells, cables, machines", "gym", false, false],
    ["full gym, no barbell", "gym", true, false],
  ];
  for (const [text, statement, restricted, strict] of cases) {
    const c = read(text);
    assert.deepEqual([c.statement, c.restricted, c.strict], [statement, restricted, strict], String(text));
  }
  assert.deepEqual(read("bands and a pull-up bar").allowed, ["bands", "pull_up_bar", "bodyweight"]);
  assert.deepEqual(read("dumbbells and a dip station").allowed, ["dumbbell", "dip_station", "bodyweight"]);
  assert.deepEqual(read("bands but no pull-up bar").prohibited, ["pull_up_bar"]);
  assert.deepEqual(read("no barbell or machines, dumbbells").prohibited, ["barbell", "machine"]);
});

test("the rank list keeps its old answers for a gym and for silence, and stops reading nothing as a gym", () => {
  assert.deepEqual(parseEquipment(""), []);
  assert.deepEqual(parseEquipment("whatever works"), []);
  assert.deepEqual(parseEquipment("full gym"), ["barbell", "dumbbell", "machine", "cable", "kettlebell", "bodyweight"]);
  assert.deepEqual(parseEquipment("barbell, dumbbells, cables, machines"), ["barbell", "dumbbell", "machine", "cable"]);
  assert.deepEqual(parseEquipment("dumbbells and a pull-up bar"), ["dumbbell", "bodyweight"]);
  assert.deepEqual(parseEquipment("no equipment"), ["bodyweight"]);
});

test("what each exercise takes", () => {
  const none = read("no equipment");
  const bands = read("bands");
  const bar = read("only bands and a pull-up bar");
  const db_ = read("dumbbells");
  const fitOf = (c, name, stored, opts) => exerciseFit(c, name, stored, opts);
  assert.equal(fitOf(none, "Push-Up"), "fits");
  assert.equal(fitOf(none, "Pistol Squat"), "fits");
  assert.equal(fitOf(none, "Pull-Up", "bodyweight"), "missing", "a bodyweight field does not put a bar in the room");
  assert.equal(fitOf(none, "Dips", "bodyweight"), "missing");
  assert.equal(fitOf(none, "Bench Press"), "missing");
  assert.equal(fitOf(none, "Bulgarian Split Squat"), "fits");
  assert.equal(fitOf(none, "Bulgarian Split Squat", null, { loaded: true }), "missing", "the card puts weight on it");
  assert.equal(fitOf(none, "Face Pull"), "missing");
  assert.equal(fitOf(none, "Band Pull-Apart", "bodyweight"), "missing");
  assert.equal(fitOf(none, "Something Obscure"), "unknown");
  assert.equal(fitOf(bands, "Band Row"), "fits");
  assert.equal(fitOf(bands, "Pull-Up"), "unmentioned", "an open list that forgot the bar");
  assert.equal(fitOf(bar, "Dips"), "missing", "a closed list");
  assert.equal(fitOf(bar, "Band-Assisted Pull-Up"), "fits");
  assert.equal(fitOf(db_, "Bench Press"), "fits", "a bench press can be done with dumbbells");
  assert.equal(fitOf(db_, "Leg Press"), "missing");
  assert.equal(fitOf(read(""), "Leg Press"), "fits");
  assert.equal(fitOf(read("full gym"), "Dips"), "fits");
});

test("a barbell is never offered to someone who has none, and the gym's order is untouched", () => {
  const opts = (text) => ({ availableEquipment: parseEquipment(text), capability: read(text), limit: 8 });
  const none = suggestAlternatives("Bench Press", opts("no equipment"));
  assert.ok(none.length > 0);
  assert.ok(
    none.every((o) => o.equipment === "bodyweight"),
    JSON.stringify(none)
  );
  assert.ok(!suggestAlternatives("Push-Up", opts("bands")).some((o) => /barbell|bench/i.test(o.name)));
  for (const text of ["", "full gym", "barbell, dumbbells, cables, machines"]) {
    assert.deepEqual(
      suggestAlternatives("Bench Press", opts(text)),
      suggestAlternatives("Bench Press", { availableEquipment: parseEquipment(text), limit: 8 })
    );
  }
  assert.ok(examplesForGroup("chest", 3, read("no equipment")).every((n) => /push-up/i.test(n)));
});

function logOn(date, name, equipment) {
  upsertExercise({ name, muscle_group: "chest", equipment });
  logSetByName({ date, exercise: name, weight: 20, reps: 10 });
}

test("the log adds to an open list, never to a closed one, and one day is not a habit", () => {
  logOn("2031-06-10", "Kettlebell Floor Press", "kettlebell");
  setEquipmentProfile("bands");
  assert.ok(!standingEquipment(DAY).allowed.includes("kettlebell"));
  logOn("2031-06-13", "Kettlebell Floor Press", "kettlebell");
  assert.ok(standingEquipment(DAY).allowed.includes("kettlebell"));
  assert.ok(!standingEquipment("2031-09-01").allowed.includes("kettlebell"), "an old habit fades");
  for (const text of ["only bands", "no equipment", "bands, no kettlebells"]) {
    setEquipmentProfile(text);
    assert.ok(!standingEquipment(DAY).allowed.includes("kettlebell"), text);
  }
  setEquipmentProfile(null);
  assert.equal(standingEquipment(DAY).statement, "unstated", "the log alone states nothing");
});

test("a trip that speaks of equipment wins for its days; a trip that does not changes nothing", () => {
  setEquipmentProfile("full gym");
  addContextEvent({
    kind: "trip",
    title: "Travel to Lisbon",
    detail: "Hotel by the river",
    start_date: "2031-06-16",
    end_date: "2031-06-20",
  });
  assert.equal(equipmentOn(DAY).statement, "gym");
  addContextEvent({
    kind: "trip",
    title: "Lisbon",
    detail: "no gym, just bands",
    start_date: "2031-06-17",
    end_date: "2031-06-19",
  });
  assert.deepEqual(equipmentOn(DAY).allowed, ["bands", "bodyweight"]);
  assert.equal(equipmentOn("2031-06-21").statement, "gym");
  assert.equal(standingEquipment(DAY).statement, "gym", "the plan is not rewritten by a trip");
  assert.equal(personFacts(DAY).equipment.statement, "partial");
  assert.equal(personFacts(DAY).standing_equipment.statement, "gym");
});

test("the fact sheet has a value for nobody said", () => {
  const empty = personFacts(DAY);
  assert.equal(empty.equipment.statement, "unstated");
  assert.equal(empty.food, null);
  assert.equal(ageBand(null), "unknown");
  assert.equal(ageBand(""), "unknown");
  assert.equal(ageBand(16), "unknown");
  assert.equal(ageBand(64), "18-64");
  assert.equal(ageBand(65), "65+");
  setProfile({ age: 71 });
  assert.equal(personFacts(DAY).age_band, "65+");
});

test("a sentence about something else never wipes what was stated", () => {
  assert.equal(stateEquipment("bands and a pull-up bar").ok, true);
  const missed = stateEquipment("I train in the mornings");
  assert.equal(missed.ok, false);
  assert.equal(missed.equipment, "bands and a pull-up bar");
  assert.deepEqual(standingEquipment().allowed, ["bands", "pull_up_bar", "bodyweight"]);
});

test("the prompt is told the truth about each answer", () => {
  assert.match(equipmentPromptBlock(read("")), /normal gym/);
  for (const text of ["no equipment", "bands", "only dumbbells"]) {
    assert.doesNotMatch(equipmentPromptBlock(read(text)), /normal gym/, text);
  }
  assert.match(equipmentPromptBlock(read("bands")), /bands/);
  assert.match(equipmentPromptBlock(read("full gym, no barbell")), /do NOT have a barbell/);
});
