// What their own schedule words say about stated days: which sport an "other" day is,
// and which run day is optional. Every fixture here is invented.
import assert from "node:assert/strict";
import { test } from "node:test";
import { recordStatedRunWeek } from "../dist/domain/training/stated-input.js";
import { mondayOf } from "../dist/lib/dates.js";
import { chosenRunVolume } from "../dist/repo/chosen-run-volume.js";
import {
  crossTrainingDayName,
  crossTrainingDays,
  crossTrainingLoadsLegs,
  hardCrossTrainingDays,
  statedCrossSport,
} from "../dist/repo/cross-training-day.js";
import { optionalRunDows } from "../dist/repo/profile.js";
import { runComplianceRead } from "../dist/repo/run-compliance.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { isoDaysAgo, repo } from "./_seed.js";

const MONDAY = mondayOf(localDateISO());
const NOTE = "Weekends belong to skiing through the winter.";
const WEEKENDS = [
  { dow: 0, sport: "other", optional: true },
  { dow: 6, sport: "other", optional: true },
];

test("one answer for which sport a stated day is", () => {
  const read = (note, dow = 6) => statedCrossSport({ dow, sport: "other" }, note);
  assert.equal(read(NOTE).sport, "ski");
  assert.equal(read("Saturdays I ski. Sundays are for swimming.").sport, "ski");
  assert.equal(read("Saturdays I ski. Sundays are for swimming.", 0).sport, "swim");
  assert.deepEqual(read("Weekends are skiing or climbing."), { sport: "other", unclear: true });
  assert.equal(read("Thursdays I swim.").sport, "other", "named for another day only");
  assert.equal(read("No skiing this year, weekends are free.").sport, "other");
  assert.equal(statedCrossSport({ dow: 6, sport: "ride" }, NOTE).sport, "ride", "the stored sport wins");
});

test("every reader calls the day the same thing, and stored words stay as they were", () => {
  repo.setProfile({ endurance_schedule: { days: [{ dow: 2, kind: "easy" }], cross_training: WEEKENDS, note: NOTE } });
  const saturday = addDaysISO(MONDAY, 5);
  assert.deepEqual(crossTrainingDays(MONDAY).map((d) => d.sport_family), ["ski", "ski"]);
  assert.equal(crossTrainingDayName(saturday), "Ski day");
  assert.equal(crossTrainingLoadsLegs(crossTrainingDays(MONDAY)[0].sport_family), true);
  const hard = hardCrossTrainingDays(MONDAY);
  assert.deepEqual(hard.map((d) => [d.sport_family, d.region]), [["ski", "legs"], ["ski", "legs"]]);
  assert.deepEqual(repo.getStandingEnduranceSchedule().cross_training.map((c) => c.sport), ["other", "other"]);
  const context = repo.getCoachContext().endurance_schedule.cross_training;
  assert.deepEqual(context.map((c) => [c.sport, c.read_as]), [["other", "ski"], ["other", "ski"]]);
});

test("words that do not settle it stay Cross-training", () => {
  repo.setProfile({
    endurance_schedule: { days: [], cross_training: WEEKENDS, note: "Weekends are for skiing or swimming." },
  });
  assert.equal(crossTrainingDayName(addDaysISO(MONDAY, 5)), "Cross-training");
});

test("the optional day is read from the flag or from their words", () => {
  const days = [{ dow: 2, kind: "easy" }, { dow: 4, kind: "easy" }];
  const note = "One to two easy runs a week, the second one optional.";
  assert.deepEqual(optionalRunDows({ days, note }), [4]);
  assert.deepEqual(optionalRunDows({ days, note: "1-2 runs a week." }), [4]);
  assert.deepEqual(optionalRunDows({ days, note: "The Tuesday run is optional." }), [2]);
  assert.deepEqual(optionalRunDows({ days, note: "Skiing on weekends is optional." }), []);
  assert.deepEqual(optionalRunDows({ days: [{ ...days[0], optional: true }, days[1]] }), [2]);
  repo.setProfile({ endurance_schedule: { days: [days[0], { ...days[1], optional: true }] } });
  assert.deepEqual(repo.getStandingEnduranceSchedule().days.map((d) => !!d.optional), [false, true]);
});

function smallWeek(extra = {}) {
  repo.setProfile({ age: 40, sex: "male", primary_discipline: "hybrid", endurance_sport: "running" });
  for (let wk = 3; wk < 8; wk++) for (const off of [0, 2, 4, 6]) run(wk * 7 + off, 7);
  repo.setProfile({ endurance_schedule: { days: [1, 2, 4, 5].map((dow) => ({ dow, kind: "easy" })) } });
  const before = repo.getStandingEnduranceSchedule();
  repo.setProfile({
    endurance_schedule: { days: [{ dow: 2, kind: "easy" }, { dow: 4, kind: "easy" }], ...extra },
  });
  recordStatedRunWeek({ before, via: "chat" });
}
const run = (daysAgo, km) =>
  repo.addActivity({ type: "run", date: isoDaysAgo(daysAgo), duration_min: km * 6, distance_km: km });

test("one run a week inside a two-run plan is not falling short", () => {
  smallWeek();
  run(3, 6);
  run(10, 6);
  assert.equal(chosenRunVolume(localDateISO()), "lowered");
  assert.equal(repo.getProgramState(localDateISO()).endurance.by_choice, true);
});

test("the optional run is marked, and never owed", () => {
  smallWeek({ note: "One to two easy runs a week, the second one optional." });
  run(3, 6);
  run(10, 6);
  const plan = repo.weeklyRunPlan(addDaysISO(MONDAY, 7));
  assert.deepEqual(plan.runs.map((r) => !!r.optional), [false, true]);
  const compliance = runComplianceRead(addDaysISO(MONDAY, 7));
  assert.equal(compliance.prescribed_sessions, 1);
  const agenda = repo.flexibleTrainingAgenda(addDaysISO(MONDAY, 7));
  assert.deepEqual(agenda.intents.map((i) => !!i.optional), [false, true]);
});

test("a chosen small week in a recovery week says three things and keeps the rest for the coach", () => {
  smallWeek();
  run(3, 6);
  run(10, 6);
  repo.setProfile({
    primary_discipline: "strength",
    endurance_goal: { mode: "race", event: "Old Harbour 10k", date: isoDaysAgo(300), distance_km: 10, target: "0:50" },
  });
  const plan = repo.weeklyRunPlan(MONDAY, { programState: { recovery_week: { state: "applied" } } });
  assert.ok(plan.rationale.length <= 3, plan.rationale.join(" | "));
  assert.doesNotMatch(plan.rationale.join(" "), /race time|usual easy run for now/);
  assert.match(plan.rationale.join(" "), /Two easy runs/);
  assert.match(plan.rationale.join(" "), /choice|You chose/);
  assert.ok(plan.rationale_facts.length > 0);
});
