// How heavy the weights they have go, read from their own words. Every phrase is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEquipmentCapability } from "../dist/repo/equipment-capability.js";

// [words, limits] : a number is a top weight, a list the only weights there are (lb).
const PHRASES = [
  ["dumbbells up to 25 lb", { dumbbell: 25 }],
  ["pair of 10 kg dumbbells", { dumbbell: [22.1] }],
  ["adjustable dumbbells 5-52.5", { dumbbell: 52.5 }],
  ["one 16 kg kettlebell", { kettlebell: [35.3] }],
  ["barbell and 60 kg of plates", { barbell: 132.3 }],
  ["bands only", null],
  ["I have dumbbells that go up to 50 pounds", { dumbbell: 50 }],
  ["dumbbells max 20kg", { dumbbell: 44.1 }],
  ["a set of dumbbells, heaviest is 30 lbs", { dumbbell: 30 }],
  ["two 25lb dumbbells", { dumbbell: [25] }],
  ["dumbbells: 10s, 15s and 25s", { dumbbell: [10, 15, 25] }],
  ["5, 10 and 15 lb dumbbells", { dumbbell: [5, 10, 15] }],
  ["5 to 50 lb dumbbells", { dumbbell: 50 }],
  ["adjustable dumbbells (up to 24 kg each)", { dumbbell: 52.9 }],
  ["adjustable kettlebell 8-20 kg", { kettlebell: 44.1 }],
  ["kettlebells 12, 16 and 20 kg", { kettlebell: [26.5, 35.3, 44.1] }],
  ["one 35 lb kettlebell and bands", { kettlebell: [35] }],
  ["bowflex dumbbells 5 - 52.5 lb and a bench", { dumbbell: 52.5 }],
  ["just two 8kg dumbbells at home", { dumbbell: [17.6] }],
  ["dumbbells and bands", null],
  ["dumbbells", null],
  ["a full gym", null],
  ["a barbell with 100 lb of plates", { barbell: 100 }],
  ["a 20 kg barbell and 80 kg of plates", { barbell: 220.5 }],
  ["barbell up to 135 lb", { barbell: 135 }],
  ["barbell and 100 kg of plates including the bar", { barbell: 220.5 }],
  ["dumbbells up to 25 lb and a 20 kg kettlebell", { dumbbell: 25, kettlebell: [44.1] }],
  ["I weigh 180 lb and have dumbbells", null],
  ["dumbbells, I'm 80 kg", null],
  ["no dumbbells over 30 lb", { dumbbell: 30 }],
  ["my dumbbells only go to 40", { dumbbell: 40 }],
  ["dumbbells 2x12kg", { dumbbell: [26.5] }],
  ["2 x 20 lb dumbbells", { dumbbell: [20] }],
  ["a pair of dumbbells, 15 kg each", { dumbbell: [33.1] }],
  ["pairs of 5s, 10s and 20s dumbbells", { dumbbell: [5, 10, 20] }],
  ["a kettlebell", null],
  ["a 12kg and a 24kg kettlebell", { kettlebell: [26.5, 52.9] }],
  ["light dumbbells", null],
  ["dumbbells for 3 years", null],
  ["3 dumbbells", null],
  ["5 pairs of dumbbells", null],
  ["dumbbells up to 100 lb, barbell, squat rack, cable machine", { dumbbell: 100 }],
  ["hotel gym with dumbbells up to 50 lb", { dumbbell: 50 }],
  ["dumbbells to 30kg", { dumbbell: 66.1 }],
  ["dumbbells (max 25 lb), pull-up bar", { dumbbell: 25 }],
  ["Pull-up bar, 2 dumbbells of 10 kg and a mat", { dumbbell: [22.1] }],
  ["dumbbells 20 kg total", null],
  ["a 40 kg dumbbell set", null],
  ["dumbbells, heaviest pair 12.5 kg", { dumbbell: 27.6 }],
  ["barbell, 2x20kg and 2x10kg plates", { barbell: 132.3 }],
  ["barbell with 4 x 10 kg plates", { barbell: 88.2 }],
  ["barbell and plates", null],
  ["kettlebells up to 32 kg", { kettlebell: 70.6 }],
  ["single 24kg kb", { kettlebell: [52.9] }],
  ["dumbbells up to 25, bands and a bench", { dumbbell: 25 }],
  ["dbs up to 60lbs", { dumbbell: 60 }],
  ["dumbbells between 5 and 30 lb", { dumbbell: 30 }],
  ["only a 16kg kettlebell", { kettlebell: [35.3] }],
  ["15 minute walks and dumbbells", null],
  ["dumbbells 10 to 12 reps", null],
  ["my 20 lb dumbbells", { dumbbell: [20] }],
  ["dumbbells. I bench 100 lb", null],
  ["cable machine that goes up to 150 lb", { cable: 150 }],
];

const tenth = (lb) => Math.round(lb * 10) / 10;
const seen = (words, unit) => {
  const { limits } = parseEquipmentCapability(words, unit);
  if (!limits) return null;
  return Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, v.loads ? v.loads.map(tenth) : tenth(v.max)]));
};

test("the top weight, or the only weights, they said they have", () => {
  const wrong = PHRASES.map(([words, want]) => [words, want, seen(words)]).filter(([words, want, got]) => {
    try {
      assert.deepEqual(got, want);
      return false;
    } catch {
      return true;
    }
  });
  if (process.env.SHOW) console.log("WORDS", PHRASES.length - wrong.length, "/", PHRASES.length);
  assert.deepEqual(wrong, []);
});

test("a number with no unit is in the units they use", () => {
  assert.deepEqual(seen("dumbbells up to 20", "kg"), { dumbbell: 44.1 });
  assert.deepEqual(seen("dumbbells up to 20", "lb"), { dumbbell: 20 });
});

test("nothing said about weight leaves the reading exactly as it was", () => {
  for (const words of ["dumbbells and bands", "a full gym", "nothing", ""])
    assert.equal(Object.hasOwn(parseEquipmentCapability(words), "limits"), false);
});
