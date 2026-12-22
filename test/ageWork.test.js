// The 65+ / bone / falls support block (src/repo/age-work.ts): pure, additive, limited.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ageWork, statedFooting } from "../dist/repo/age-work.js";

const keys = (block) => block.items.map((i) => i.key);
const read = (age, ...statements) => ageWork({ age, statements });

test("unknown age, or under 65 with nothing stated, returns nothing", () => {
  for (const age of [null, undefined, Number.NaN, 0, -3]) {
    assert.equal(ageWork({ age, statements: ["I have osteoporosis"] }), null, String(age));
  }
  assert.equal(read(64), null);
  assert.equal(
    read(
      40,
      "I like deadlifts",
      "I cut and fell to 170",
      "I fell asleep early",
      "my weight fell to 180",
      "training for a fall marathon"
    ),
    null
  );
});

test("65+ with nothing stated gets balance, quick intent and both impacts", () => {
  const block = read(65);
  assert.deepEqual(block.reasons, ["age"]);
  assert.equal(block.impact, "heel_drops_and_hops");
  assert.deepEqual(keys(block), [
    "single_leg_stand",
    "tandem_walk",
    "sit_to_stand",
    "quick_intent_lift",
    "heel_drops",
    "low_hops",
  ]);
});

test("stated low bone density opens the block under 65, heel drops only", () => {
  for (const [statement, reason] of [
    ["I have osteoporosis", "bone"],
    ["DEXA said osteopenia", "bone"],
    ["my bone density is low", "bone"],
    ["I have osteoporosis like my mother", "bone"],
    ["my mother and I both have osteopenia", "bone"],
    ["I might have osteopenia", "bone"],
    ["I don't have knee trouble, I have osteoporosis", "bone"],
  ]) {
    const block = read(50, statement);
    assert.ok(block, statement);
    assert.deepEqual(block.reasons, [reason], statement);
    assert.equal(block.impact, "heel_drops", statement);
  }
});

test("negated, family, feared and other-person mentions do not count", () => {
  for (const statement of [
    "no history of falls",
    "no falls or osteoporosis",
    "I have never fallen",
    "I haven't had any falls",
    "I don't have osteoporosis",
    "osteoporosis was ruled out",
    "osteoporosis: none",
    "not osteopenic",
    "my mother has osteoporosis",
    "my dad had a fall",
    "she has osteopenia",
    "family history of osteoporosis",
    "osteoporosis runs in my family",
    "I want to prevent osteoporosis",
    "I'm worried about falls",
    "my wife had two falls",
  ]) {
    assert.equal(read(50, statement), null, statement);
  }
});

test("a stated vertebral or fragility fracture, or osteoporosis with a fracture, removes all impact", () => {
  for (const statements of [
    ["I had a vertebral fracture"],
    ["compression fracture at L1"],
    ["I have a collapsed vertebra"],
    ["I fractured a vertebra in 2019"],
    ["possible vertebral fracture, not confirmed"],
    ["not sure if I have a compression fracture"],
    ["I can't run because of my spinal fracture"],
    ["I have osteoporosis and I broke my wrist"],
    ["I have osteoporosis", "fractured rib last winter"],
    ["I broke my hip two years ago"],
    ["no new vertebral fractures on the last scan"],
  ]) {
    const block = read(70, ...statements);
    assert.equal(block.impact, "none", statements.join(" / "));
    assert.ok(!keys(block).includes("heel_drops") && !keys(block).includes("low_hops"));
    assert.ok(keys(block).includes("single_leg_stand"));
  }
  for (const statement of ["no vertebral fracture", "vertebral fracture: no", "my mother had a vertebral fracture"]) {
    assert.equal(read(70, statement).impact, "heel_drops_and_hops", statement);
  }
});

test("a joint replacement leaves the heel drops only", () => {
  assert.equal(read(70, "I had a hip replacement").impact, "heel_drops");
  assert.equal(read(70, "my husband has a new knee").impact, "heel_drops_and_hops");
});

test("pregnancy or early post-partum removes impact and the quick-intent lift", () => {
  for (const input of [
    { age: 66, statements: ["I'm 20 weeks pregnant"] },
    { age: 36, statements: ["osteopenia", "gave birth six weeks ago"] },
    { age: 66, pregnant_or_postpartum: true },
  ]) {
    const block = ageWork(input);
    assert.equal(block.impact, "none");
    assert.ok(!keys(block).includes("quick_intent_lift"));
  }
  assert.equal(read(70, "I'm not pregnant").impact, "heel_drops_and_hops");
  assert.equal(read(70, "my daughter is pregnant").impact, "heel_drops_and_hops");
  assert.equal(read(70, "my last pregnancy was 30 years ago").impact, "heel_drops_and_hops");
});

test("active lower-body or spine pain removes impact; upper-body pain changes nothing", () => {
  for (const area of ["left knee", "lower back", "hip", "hamstring", "neck"]) {
    const block = ageWork({ age: 70, active_pain_areas: [area] });
    assert.equal(block.impact, "none", area);
    assert.ok(!keys(block).includes("quick_intent_lift"), area);
  }
  assert.equal(ageWork({ age: 70, active_pain_areas: ["right shoulder"] }).impact, "heel_drops_and_hops");
  assert.equal(ageWork({ age: 70, active_pain_areas: ["something odd"] }).impact, "heel_drops");
});

test("the block only adds: no load, volume or readiness field, and calm copy", () => {
  const block = read(80, "I had a fall");
  assert.deepEqual(Object.keys(block).sort(), ["impact", "items", "note", "reasons", "title"]);
  for (const item of block.items) assert.deepEqual(Object.keys(item).sort(), ["detail", "key", "kind", "title"]);
  const copy = [block.title, block.note, ...block.items.flatMap((i) => [i.title, i.detail])].join(" ");
  assert.doesNotMatch(copy, /\b(must|should|at your age|elderly|senior|score|lighter|reduce|rest)\b/i);
});

const TODAY = "2026-12-21";
const footing = (age, ...statements) => statedFooting({ age, statements, today: TODAY }).falls;

test("under 65 a fall counts only when the words make it about balance", () => {
  for (const statement of [
    "I've fallen twice this year",
    "history of falls",
    "I had two falls last month",
    "I keep falling",
    "I fall a lot",
    "I fell last week for no reason",
    "I had a fall, out of nowhere",
    "I got dizzy and fell",
    "I fainted and fell in the shower",
    "I felt dizzy and fell off my bike",
    "I had a fall in March. I had been light-headed all day.",
    "I lost my balance and I fell",
    "I'm unsteady on my feet",
    "my doctor is worried about my falls",
    "my GP says I'm at risk of falling",
    "I was referred to a falls clinic",
  ]) {
    assert.equal(footing(50, statement), true, statement);
    assert.deepEqual(ageWork({ age: 50, statements: [statement], today: TODAY })?.reasons, ["falls"], statement);
  }
  for (const statement of [
    "I fell off my bike",
    "I fell on ice last week",
    "I had a fall skiing",
    "I've had several falls skiing this winter",
    "I fell twice off my bike this year",
    "I had two falls last month. Both were on ice.",
    "I tripped over the dog and I fell",
    "I fell while bouldering",
    "while playing with my kids I fell",
    "I had a fall in March",
    "I fell last month",
    "my doctor checked my wrist after I fell off my bike",
    "my doctor says I'm not at risk of falling",
    "my mother's doctor is worried about her falls",
    "I get dizzy when I stand up fast",
  ]) {
    assert.equal(footing(30, statement), false, statement);
    assert.equal(ageWork({ age: 30, statements: [statement], today: TODAY }), null, statement);
  }
});

test("from 65 any fall in the last year counts, and an old one does not", () => {
  for (const statement of [
    "I fell on ice last week",
    "I fell off my bike",
    "I had a fall in March",
    "Fall on the stairs",
    "Fell in the kitchen",
    "I had a fall in 2026",
    { text: "I had a fall", on: "2026-02-01" },
    { text: "I'm unsteady on my feet", on: "2024-02-01" },
  ])
    assert.equal(footing(70, statement), true, JSON.stringify(statement));
  for (const statement of [
    "I had a fall three years ago",
    "I had a fall in 2019",
    "I had a fall in March 2025",
    "I fell out of a tree when I was a kid",
    { text: "I had a fall", on: "2025-06-01" },
    "Fell in love",
    "Fall marathon block",
    "no falls",
  ])
    assert.equal(footing(70, statement), false, JSON.stringify(statement));
});

test("falls put balance and strength first: no impact while they are the reason", () => {
  for (const [age, statement] of [
    [70, "I had a fall last winter"],
    [50, "I've fallen twice this year"],
    [70, "I have osteoporosis and I had a fall in March"],
  ]) {
    const block = ageWork({ age, statements: [statement], today: TODAY });
    assert.equal(block.impact, "none", statement);
    assert.ok(keys(block).includes("single_leg_stand") && keys(block).includes("quick_intent_lift"));
  }
  assert.equal(ageWork({ age: 70, statements: ["I had a fall in 2019"], today: TODAY }).impact, "heel_drops_and_hops");
});
