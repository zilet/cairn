// Less running the athlete chose holds at the level they chose; it is never "Slipping".
// Measured against what they now plan, from their own stated run week and the ledger.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isoDaysAgo, repo } from "./_seed.js";
import { chosenRunVolume } from "../dist/repo/chosen-run-volume.js";
import { recordStatedRunWeek } from "../dist/domain/training/stated-input.js";
import { enduranceRow } from "../dist/domain/training/standing/endurance.js";
import { localDateISO } from "../dist/repo/shared.js";

const LB = { distance: "km", weight: "lb" };
const week = (...dows) => ({ days: dows.map((dow) => ({ dow, kind: "easy" })) });
const run = (daysAgo, km) =>
  repo.addActivity({ type: "run", date: isoDaysAgo(daysAgo), duration_min: km * 6, distance_km: km });

/** Four runs a week until two weeks ago, then `recent` (days ago) short easy ones. */
function seedStepDown(recent) {
  repo.setProfile({ age: 40, sex: "male", primary_discipline: "hybrid", endurance_sport: "running" });
  for (let wk = 2; wk < 8; wk++) for (const off of [0, 2, 4, 6]) run(wk * 7 + off, 8);
  for (const daysAgo of recent) run(daysAgo, 6);
}

function lowerCalendar(from, to) {
  repo.setProfile({ endurance_schedule: from });
  const before = repo.getStandingEnduranceSchedule();
  repo.setProfile({ endurance_schedule: to });
  return recordStatedRunWeek({ before, via: "chat" });
}

const row = () => enduranceRow(localDateISO(), LB);
const volume = (r) => r.lines.find((l) => l.id === "endurance:weekly_distance");
const trajectory = () => repo.wholePersonTrajectory({ end: localDateISO() }).domains.find((d) => d.domain === "endurance");

test("a calendar they shortened and keep to holds, on every read", () => {
  seedStepDown([1, 4, 8, 11]);
  lowerCalendar(week(1, 3, 5, 0), week(2, 6));
  assert.equal(chosenRunVolume(localDateISO()), "lowered");

  const r = row();
  assert.equal(volume(r).direction, "holding");
  assert.equal(volume(r).move_words, "fewer runs, by your choice");
  assert.equal(volume(r).note, null, "no old peak beside it");
  assert.equal(r.direction_words, "Holding");
  assert.match(r.words, /^Fewer runs, by your choice/);

  const state = repo.getProgramState(localDateISO());
  assert.equal(state.endurance.by_choice, true);
  assert.equal(state.endurance.suggested_action, "hold");
  assert.match(state.endurance.why, /by your choice/);
  assert.ok(!state.adaptations_due.some((a) => /tapered off/.test(a)));
  assert.notEqual(trajectory().verdict, "worse");
});

test("well short of the smaller plan still reads lower", () => {
  seedStepDown([11]);
  lowerCalendar(week(1, 3, 5, 0), week(2, 6));
  assert.equal(chosenRunVolume(localDateISO()), null);
  assert.equal(volume(row()).direction, "worse");
  assert.notEqual(repo.getProgramState(localDateISO()).endurance.by_choice, true);
});

test("with no change on record, the current calendar is the comparison", () => {
  seedStepDown([1, 4, 8, 11]);
  repo.setProfile({ endurance_schedule: week(2, 6) });
  assert.equal(chosenRunVolume(localDateISO()), "calendar");
  assert.equal(volume(row()).move_words, "running about what you plan");
  assert.equal(row().direction_words, "Holding");
});

test("an undone change is not their word any more", () => {
  seedStepDown([1, 4, 8, 11]);
  const id = lowerCalendar(week(1, 3, 5, 0), week(2, 6));
  repo.patchBrainDecision(id, { status: "reverted", reverted_at: new Date().toISOString() });
  assert.equal(chosenRunVolume(localDateISO()), "calendar");
});

test("a race ahead is judged against its build, not the smaller week", () => {
  seedStepDown([1, 4, 8, 11]);
  lowerCalendar(week(1, 3, 5, 0), week(2, 6));
  const date = new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10);
  repo.setProfile({ endurance_goal: { mode: "race", event: "Riverside Half", date, distance_km: 21.1 } });
  assert.equal(chosenRunVolume(localDateISO()), null);
  assert.equal(volume(row()).direction, "worse");
});
