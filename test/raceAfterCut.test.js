// A race they cut their running in front of does not take the cut back until its
// build opens. Invented athlete throughout.
import assert from "node:assert/strict";
import { test } from "node:test";
import { repo } from "./_seed.js";
import { addDaysISO, mondayOf } from "../dist/lib/dates.js";
import { localDateISO } from "../dist/repo/shared.js";
import { recordStatedRunWeek } from "../dist/domain/training/stated-input.js";
import { chosenRunCut, chosenRunVolume, raceWaiting } from "../dist/repo/chosen-run-volume.js";
import { raceBuild } from "../dist/repo/race-build.js";
import { getProgramState } from "../dist/repo/program-state.js";
import { getEnduranceGoal } from "../dist/repo/profile.js";
import { renderEnduranceGoal } from "../dist/prompt/shared.js";

const today = () => localDateISO();
const monday = () => mondayOf(today());
// A Saturday `weeks` after this week's.
const raceDate = (weeks) => addDaysISO(monday(), weeks * 7 + 5);

function run(date, km) {
  repo.addActivity({ date, type: "running", distance_km: km, duration_min: km * 6 });
}

function seed() {
  repo.setProfile({ sex: "female", age: 41, weight_lb: 140, primary_discipline: "hybrid", endurance_sport: "running" });
  repo.setProfile({
    training_intent: { priorities: [{ kind: "strength" }, { kind: "endurance" }], endurance_role: "supporting", strength_role: "primary" },
    endurance_schedule: { days: [{ dow: 2, kind: "easy" }, { dow: 4, kind: "easy" }, { dow: 6, kind: "long" }] },
  });
  for (let w = 1; w <= 10; w++) {
    run(addDaysISO(monday(), -7 * w + 1), 6);
    run(addDaysISO(monday(), -7 * w + 3), 6);
    run(addDaysISO(monday(), -7 * w + 5), 10);
  }
}

const race = (weeks) => ({
  mode: "race",
  event: "Harbour 5K time trial",
  date: raceDate(weeks),
  distance_km: 5,
});

function setDays(days) {
  const before = repo.getStandingEnduranceSchedule();
  repo.setProfile({ endurance_schedule: { days } });
  recordStatedRunWeek({ before, via: "chat" });
}

const cut = () =>
  setDays([
    { dow: 2, kind: "easy" },
    { dow: 4, kind: "easy" },
  ]);

test("a race set before the cut waits: the words and the plan keep the cut", () => {
  seed();
  repo.setProfile({ endurance_goal: race(21) });
  cut();
  assert.ok(raceWaiting(today()));
  assert.equal(chosenRunCut(today(), today()), "holds");
  assert.equal(chosenRunVolume(today()), "lowered");
  const plan = repo.weeklyRunPlan(today());
  assert.equal(plan.goal_feasibility ?? null, null);
  assert.ok(plan.rationale.length <= 3, plan.rationale.join(" | "));
  assert.match(plan.rationale.at(-1), /the 5K/);
  assert.doesNotMatch(plan.rationale.join(" "), /Stepping up|highest|higher durable|climb back to your/);
  assert.match(raceBuild(today()).why, /build|preparation/);
  assert.match(renderEnduranceGoal({ endurance_goal: getEnduranceGoal() }, "training"), /STILL FAR OFF/);
});

// A 5K has no week-by-week ladder, so the ladder is read on a 10K.
test("the race build holds its rungs until the build opens", () => {
  seed();
  repo.setProfile({ endurance_goal: { ...race(21), distance_km: 10 } });
  cut();
  const build = raceBuild(today());
  const before = build.weeks.filter((w) => w.phase === "base");
  assert.ok(before.length > 1, JSON.stringify(build.weeks.map((w) => [w.phase, w.km])));
  const top = Math.max(...before.map((w) => w.km));
  assert.ok(top <= before[0].km + 0.1, `held rungs climb: ${before.map((w) => w.km)}`);
  assert.ok(build.weeks.some((w) => w.phase !== "base" && w.km > before[0].km), "the build still opens");
  assert.match(build.why, /build|preparation/);
});

test("a recovery week keeps the three sentences", () => {
  seed();
  repo.setProfile({ endurance_goal: race(21) });
  cut();
  const plan = repo.weeklyRunPlan(today(), { programState: { ...getProgramState(today()), recovery_week: { state: "applied" } } });
  assert.equal(plan.rationale.length, 3, plan.rationale.join(" | "));
});

test("the build opening ends the wait: 10 weeks for a 5K, 14 for a half, 18 for a marathon", () => {
  for (const [km, opens] of [[5, 10], [10, 10], [21.1, 14], [42.2, 18]]) {
    repo.setProfile({ endurance_goal: null });
    seed();
    repo.setProfile({ endurance_goal: { ...race(30), distance_km: km } });
    cut();
    const date = raceDate(30);
    // The Monday whose week is `n` counted weeks from the race.
    const at = (n) => addDaysISO(mondayOf(date), -7 * (n - 1));
    assert.ok(raceWaiting(at(opens + 1)), `${km} at ${opens + 1}`);
    assert.ok(raceWaiting(addDaysISO(at(opens + 1), 6)), `${km} same week's Sunday`);
    assert.equal(raceWaiting(at(opens)), null, `${km} at ${opens}`);
    assert.equal(chosenRunVolume(at(2)), null);
  }
});

test("a race set or moved after the cut ends it; saving the same one again does not", () => {
  seed();
  repo.setProfile({ endurance_goal: race(21) });
  cut();
  repo.setProfile({ endurance_goal: { ...race(21), target: "sub 25" } });
  assert.ok(raceWaiting(today()), "same race, new target");
  repo.setProfile({ endurance_goal: race(23) });
  assert.equal(raceWaiting(today()), null, "moved");
  assert.equal(chosenRunCut(today(), today()), null);
});

test("a race first set after the cut ends it", () => {
  seed();
  cut();
  repo.setProfile({ endurance_goal: race(21) });
  assert.equal(raceWaiting(today()), null);
});

test("adding the run day back ends it", () => {
  seed();
  repo.setProfile({ endurance_goal: race(21) });
  cut();
  setDays([
    { dow: 2, kind: "easy" },
    { dow: 4, kind: "easy" },
    { dow: 6, kind: "long" },
  ]);
  assert.equal(raceWaiting(today()), null);
  assert.equal(chosenRunCut(today(), today()), null);
});
