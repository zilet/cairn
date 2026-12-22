// A cut to the run days the athlete made themselves: the run plan holds what they chose,
// with no reset, no rebuilding line and no climb back toward the old peak.
import assert from "node:assert/strict";
import { test } from "node:test";
import { recordStatedRunWeek } from "../dist/domain/training/stated-input.js";
import { mondayOf } from "../dist/lib/dates.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { repo } from "./_seed.js";

const MONDAY = mondayOf(localDateISO());
const at = (n) => addDaysISO(MONDAY, n);
const OLD_PEAK_KM = 43;
const TWO_EASY = [
  { dow: 2, kind: "easy" },
  { dow: 4, kind: "easy" },
];
const FOUR = [
  { dow: 2, kind: "easy" },
  { dow: 3, kind: "easy" },
  { dow: 4, kind: "quality" },
  { dow: 0, kind: "long" },
];

const run = (date, km) => repo.addActivity({ type: "run", date, distance_km: km, duration_min: Math.round(km * 6) });

function setDays(days, extra = {}, today = at(-42)) {
  const before = repo.getStandingEnduranceSchedule();
  repo.setProfile({ endurance_schedule: { days, ...extra } });
  recordStatedRunWeek({ before, via: "chat", today });
}

/** Four runs a week to a 43 km peak, then six weeks ago down to two easy ones. */
function cutRunner({ extra = {} } = {}) {
  repo.setProfile({ age: 40, sex: "male", primary_discipline: "hybrid", endurance_sport: "running" });
  for (let wk = 20; wk > 6; wk--)
    for (const [day, km] of [[1, 8], [2, 7], [3, 10], [6, 18]]) run(at(-7 * wk + day), km);
  repo.setProfile({ endurance_schedule: { days: FOUR } });
  setDays(TWO_EASY, extra);
  for (let wk = 6; wk > 0; wk--) for (const day of wk % 2 ? [1, 3] : [1]) run(at(-7 * wk + day), 6);
}

const km = (plan) => plan.runs.reduce((sum, r) => sum + r.target_distance_km, 0);
const said = (plan) => plan.rationale.join(" ");
const NOT_A_CUT = /Rebuilding the base|Scheduled down week|keeps climbing|Building (conservatively|gently)/;

test("the chosen cut holds: usual run length, no reset, rebuild or climb, week after week", () => {
  cutRunner();
  for (let wk = 0; wk < 5; wk++) {
    const plan = repo.weeklyRunPlan(at(7 * wk));
    assert.deepEqual(
      plan.runs.map((r) => r.target_distance_km),
      [6, 6],
      `week ${wk + 1}: ${said(plan)}`
    );
    assert.doesNotMatch(said(plan), NOT_A_CUT);
    assert.match(said(plan), /choice|You chose/);
    for (const day of [1, 3]) run(at(7 * wk + day), 6);
  }
});

test("a stated easy-run length still sizes each run", () => {
  cutRunner({ extra: { easy_km: 5 } });
  assert.deepEqual(
    repo.weeklyRunPlan(MONDAY).runs.map((r) => r.target_distance_km),
    [5, 5]
  );
});

test("days added back end the cut and the week does not jump to the old peak", () => {
  cutRunner();
  setDays(FOUR, {}, localDateISO());
  const plan = repo.weeklyRunPlan(MONDAY);
  assert.doesNotMatch(said(plan), /by (your )?choice|You chose/);
  assert.ok(km(plan) < OLD_PEAK_KM * 0.6, `${km(plan)} km`);
});

test("a race ahead ends the hold and builds from recent running", () => {
  cutRunner();
  repo.setProfile({ endurance_goal: { mode: "race", event: "Spring 10k", date: at(84), distance_km: 10 } });
  const plan = repo.weeklyRunPlan(MONDAY);
  assert.doesNotMatch(said(plan), /by (your )?choice|You chose/);
  assert.ok(km(plan) < OLD_PEAK_KM * 0.6, `${km(plan)} km`);
});
