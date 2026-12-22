// statedEquipment.test.js — what they say they have to train with is kept in their words:
// a lasting change with an Undo, a trip that ends by itself, and never a gym emptied by
// one sentence about today (stated-equipment.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { repo } from "./_seed.js";
import { applyOnboardParsed, emptyOnboardApplied } from "../dist/coachOps/memory.js";
import { revertDecision } from "../dist/domain/brain/autonomy-service.js";
import { recordStatedEquipment } from "../dist/domain/training/stated-equipment.js";
import { buildSessionPrompt } from "../dist/prompt/day.js";
import { equipmentOn, equipmentStatedOn, getEquipmentProfile, setEquipmentProfile, standingEquipment } from "../dist/repo/equipment.js";
import { parseEquipmentCapability } from "../dist/repo/equipment-capability.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";

const TODAY = localDateISO();
const plus = (n) => addDaysISO(TODAY, n);
const say = (message, extra = {}) => recordStatedEquipment({ message, equipment: message, ...extra });
const profile = () => getEquipmentProfile().equipment;
const item = (exercise) => ({ exercise, sets: 3, rep_low: 6, rep_high: 8, target_weight: 100 });

test("a lasting statement is stored as said, says what changes, and Undo puts the old one back", () => {
  repo.savePlanDay(1, "Full body", "All", [item("Back Squat"), item("Lat Pulldown"), item("Dumbbell Bench Press")]);
  setEquipmentProfile("full gym");
  const out = say("I only have two dumbbells and a band");
  assert.equal(out.ok, true, out.error);
  assert.equal(profile(), "I only have two dumbbells and a band");
  assert.deepEqual(standingEquipment().allowed, ["dumbbell", "bands", "bodyweight"]);
  assert.match(out.sentence, /from now on your training goes by dumbbells, bands and bodyweight\. .*Back Squat.*closest version/);
  assert.doesNotMatch(out.sentence, /Dumbbell Bench Press/);
  assert.equal(revertDecision(out.decision_id).ok, true);
  assert.equal(profile(), "full gym");
});

test("joining a gym and bodyweight in the park are both understood", () => {
  setEquipmentProfile("only two dumbbells");
  assert.match(say("I joined a gym").sentence, /a full gym/);
  assert.equal(standingEquipment().statement, "gym");
  assert.match(say("I just do bodyweight in the park").sentence, /bodyweight only/);
  assert.equal(standingEquipment().statement, "none");
});

test("a hotel week never touches the standing equipment and ends by itself", () => {
  setEquipmentProfile("full gym");
  const out = say("I'm at a hotel this week, no gym", { until: plus(3) });
  assert.equal(out.ok, true, out.error);
  assert.equal(profile(), "full gym");
  assert.equal(equipmentOn(TODAY).statement, "none");
  assert.equal(equipmentOn(plus(3)).statement, "none");
  assert.equal(equipmentOn(plus(4)).statement, "gym");
  assert.match(out.sentence, /by itself/);
  assert.equal(revertDecision(out.decision_id).ok, true);
  assert.equal(equipmentOn(TODAY).statement, "gym");
  assert.equal(repo.listContextEvents().length, 0);
});

test("with no end given a trip still ends; a trip already on the timeline learns what is there", () => {
  setEquipmentProfile("full gym");
  const open = say("I'm travelling, only bands with me");
  assert.ok(open.until && open.until > TODAY);
  assert.equal(equipmentOn(plus(40)).statement, "gym");
  revertDecision(open.decision_id);
  repo.addContextEvent({ kind: "trip", title: "Lisbon", detail: "work", start_date: TODAY, end_date: plus(5) });
  const joined = say("the hotel only has dumbbells");
  assert.equal(repo.listContextEvents().length, 1);
  assert.deepEqual(equipmentOn(plus(5)).allowed, ["dumbbell", "bodyweight"]);
  assert.equal(revertDecision(joined.decision_id).ok, true);
  assert.equal(repo.listContextEvents()[0].detail, "work");
});

test("the gym being closed for a while is not a journey, and still counts", () => {
  setEquipmentProfile("full gym");
  assert.equal(say("my gym is closed this week, I only have a kettlebell").ok, true);
  assert.equal(repo.listContextEvents()[0].kind, "life_event");
  assert.deepEqual(equipmentOn(TODAY).allowed, ["kettlebell", "bodyweight"]);
  // What they already have at home is still there beside it.
  repo.deleteContextEvent(repo.listContextEvents()[0].id);
  setEquipmentProfile("a pair of dumbbells at home");
  say("gym's shut until the new year, I've got bands");
  assert.deepEqual(equipmentOn(TODAY).allowed, ["dumbbell", "bands", "bodyweight"]);
});

test("one sentence about today, or about nothing in particular, changes nothing", () => {
  setEquipmentProfile("full gym");
  for (const text of ["no gym today, just my bands", "only had dumbbells free this morning", "the bench was fun"]) {
    const out = say(text);
    assert.equal(out.ok, false, text);
    assert.match(out.error, /stays? as it was/);
  }
  assert.equal(profile(), "full gym");
  assert.equal(repo.listContextEvents().length, 0);
});

test("something bought joins what they have; something gone leaves the rest; an open list never empties a gym", () => {
  setEquipmentProfile("dumbbells and a barbell");
  say("I bought a kettlebell");
  assert.deepEqual(standingEquipment().allowed, ["barbell", "dumbbell", "kettlebell", "bodyweight"]);
  say("I don't have a barbell any more");
  assert.deepEqual(standingEquipment().allowed, ["dumbbell", "kettlebell", "bodyweight"]);
  setEquipmentProfile("full gym");
  say("I have a pair of dumbbells at home");
  assert.equal(standingEquipment().statement, "gym");
});

test("the welcome keeps what they quoted, and reads how long only from those words", () => {
  const raw = "I'm 34 and travel for work a lot. I only have two dumbbells and a band at home. This week I ran twice.";
  const applied = emptyOnboardApplied();
  applyOnboardParsed({ equipment: "I only have two dumbbells and a band at home" }, applied, { raw });
  assert.equal(profile(), "I only have two dumbbells and a band at home");
  assert.match(applied.equipment, /two dumbbells/);
  assert.equal(repo.listContextEvents().length, 0);
  // Words they never said are not theirs.
  setEquipmentProfile(null);
  applyOnboardParsed({ equipment: "a full commercial gym" }, emptyOnboardApplied(), { raw: "I run and I like hills." });
  assert.equal(profile(), null);
});

test("a suggested session is told what they have, unless this session names its own", () => {
  assert.doesNotMatch(buildSessionPrompt(), /AVAILABLE EQUIPMENT|EQUIPMENT: NONE/);
  setEquipmentProfile("only dumbbells and bands");
  assert.match(buildSessionPrompt(), /AVAILABLE EQUIPMENT: dumbbells, bands and bodyweight, and nothing else/);
  assert.doesNotMatch(buildSessionPrompt(undefined, { equipment: "full gym" }), /and nothing else/);
});

test("what is at home does not empty the gym they lift in; their next word can", () => {
  setEquipmentProfile(null);
  for (const n of [-3, -6]) repo.logSetByName({ date: plus(n), exercise: "Lat Pulldown", weight: 100, reps: 8 });
  const first = "all I've got at home is a kettlebell and a mat";
  const held = say(first);
  assert.equal(held.ok, false);
  assert.match(held.error, /stays as it is\. You've been lifting 100 lb on Lat Pulldown\. Is this all you have to train with now: kettlebells and bodyweight\?$/);
  assert.equal(profile(), null);
  const earlier = () => first;
  assert.equal(recordStatedEquipment({ message: "no, I still go to the gym", equipment: "", earlier }).ok, false);
  assert.equal(recordStatedEquipment({ message: "yes, home from now on", equipment: "", earlier }).ok, true);
  assert.equal(profile(), first);
  assert.deepEqual(standingEquipment().allowed, ["kettlebell", "bodyweight"]);
  // "Everything" they have is not a gym that has everything.
  setEquipmentProfile(null);
  assert.equal(recordStatedEquipment({ message: "that's everything I have now", equipment: "", earlier }).ok, true);
  assert.equal(profile(), first);
});

test("for a while means only what is there for a while, never what is usual", () => {
  say("This week I'm at my mum's with nothing to train with, but normally I go to a big gym near the office");
  assert.equal(equipmentOn(TODAY).statement, "none");
  assert.equal(equipmentOn(plus(10)).statement, "unstated");
  repo.deleteContextEvent(repo.listContextEvents()[0].id);
  say("I usually go to a big gym, but this week I only have bands");
  assert.deepEqual(equipmentOn(TODAY).allowed, ["bands", "bodyweight"]);
});

test("time away told in the welcome is one event, not two", () => {
  const raw = "Normally I'm at a big gym, but this week I'm at my sister's with nothing to train with.";
  const context_events = [{ kind: "trip", title: "At sister's this week" }, { kind: "trip", title: "Oslo", start_date: plus(30), end_date: plus(33) }];
  applyOnboardParsed({ equipment: raw, context_events }, emptyOnboardApplied(), { raw });
  assert.equal(repo.listContextEvents().length, 2);
  assert.equal(equipmentOn(TODAY).statement, "none");
  assert.equal(profile(), null);
});

test("a gym they no longer have is not read as a gym", () => {
  for (const [text, statement] of [
    ["the gym membership is gone", "unstated"],
    ["I cancelled my gym membership", "unstated"],
    ["my gym membership ran out", "unstated"],
    ["quit the gym, just dumbbells at home now", "partial"],
    ["I have a gym membership", "gym"],
    ["left my old gym and joined a gym downtown", "gym"],
  ])
    assert.equal(parseEquipmentCapability(text).statement, statement, text);
  const earlier = () => "got a bench and a barbell in the garage";
  recordStatedEquipment({ message: "everything I've got now, the gym membership is gone", equipment: "", earlier });
  assert.equal(profile(), "got a bench and a barbell in the garage");
});

/** Two gym sessions with a barbell and two with a machine, `ago` days back. */
function gymLog(...ago) {
  for (const n of ago) {
    repo.logSetByName({ date: plus(-n), exercise: "Barbell Row", weight: 110, reps: 8 });
    repo.logSetByName({ date: plus(-n), exercise: "Leg Press Machine", weight: 200, reps: 8 });
  }
}
for (const [words, has] of [
  ["dumbbells up to 25 lb", "dumbbell"],
  ["resistance bands", "bands"],
  ["a kettlebell", "kettlebell"],
])
  test(`"${words}" is not widened by lifting from before it was said`, () => {
    gymLog(20, 12, 5, 1);
    setEquipmentProfile(words);
    assert.deepEqual(standingEquipment().allowed, [has, "bodyweight"]);
    // What they lift with after saying it is news again.
    setEquipmentProfile(null);
    setEquipmentProfile(words, plus(-10));
    assert.ok(standingEquipment().allowed.includes("barbell"));
  });

test("words kept without their day read the last two weeks they trained, not the gym before that", () => {
  setEquipmentProfile("a pair of dumbbells", null);
  gymLog(30, 26, 22);
  assert.ok(standingEquipment().allowed.includes("barbell"), "a break takes nothing away");
  for (const n of [6, 3]) repo.logSetByName({ date: plus(-n), exercise: "Dumbbell Row", weight: 25, reps: 12 });
  assert.deepEqual(standingEquipment().allowed, ["dumbbell", "bodyweight"]);
});

test("the day it was said follows the words: re-saved, added to, undone", () => {
  setEquipmentProfile("dumbbells", plus(-10));
  setEquipmentProfile("dumbbells");
  assert.equal(equipmentStatedOn(), plus(-10));
  assert.equal(say("I also have a resistance band").ok, true);
  assert.equal(equipmentStatedOn(), plus(-10));
  const out = say("from now on I only have a kettlebell");
  assert.equal(equipmentStatedOn(), TODAY);
  assert.equal(revertDecision(out.decision_id).ok, true);
  assert.equal(equipmentStatedOn(), plus(-10));
});
