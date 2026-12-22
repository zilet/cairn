// The week's sentences are read on a page that speaks the athlete's distance units, so every
// distance in them does too (settings.run_units); the engine and its figures stay in km.
import { test } from "node:test";
import assert from "node:assert/strict";
import { repo } from "./_seed.js";
import {
  RUN_CAPACITY_RESUME_VARIANTS, RUN_RACE_HOLD_VARIANTS, TIMELINE_CLOSE_VARIANTS, TIMELINE_FIT_VARIANTS,
} from "../dist/repo/run-progression.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import { clockAt, MONDAY, PEOPLE, readWeek, seedPerson, shift } from "./_followRacePlan.js";

const KM = /\d ?km\b|kilomet/i;
const MI = /\d ?mi\b/;
const NO_RACE = { ...PEOPLE.halfThree, km: null, target: null };
// Too little running and too few weeks: the build lands well under what the distance leans on.
const SHORT = { ...PEOPLE.halfThree, role: "primary", weeks: 8, runs: [[1, 3], [3, 3], [6, 6]] };

/** The same Monday read in each unit: the lines, and the runs that must not move. */
function bothUnits(monday = MONDAY) {
  clockAt(monday);
  const read = (run_units) => {
    repo.setSettings({ run_units });
    return readWeek(monday);
  };
  return { km: read("km"), mi: read("mi") };
}

test("a week's sentences speak miles to someone who runs in miles, and the plan is the same", () => {
  let said = 0;
  for (const [name, person] of Object.entries({
    held: NO_RACE, farOff: PEOPLE.halfFarOff, build: PEOPLE.halfThree, high: PEOPLE.marathonHigh, short: SHORT,
    noLog: { ...NO_RACE, history: 0 },
  })) {
    seedPerson(person);
    for (const week of [0, 1, 2]) {
      const { km, mi } = bothUnits(shift(MONDAY, 7 * week));
      assert.deepEqual(mi.runs, km.runs, name);
      assert.equal(mi.rationale.length, km.rationale.length, name);
      for (const line of mi.rationale) assert.doesNotMatch(line, KM, `${name}: ${line}`);
      for (const line of km.rationale) assert.doesNotMatch(line, MI, `${name}: ${line}`);
      said += mi.rationale.filter((line) => MI.test(line)).length;
      for (const [i, line] of km.rationale.entries()) if (KM.test(line)) assert.match(mi.rationale[i], MI, line);
    }
  }
  assert.ok(said >= 8, `${said}`);
});

test("the fit sentence names both weekly distances with their unit", () => {
  seedPerson(SHORT);
  const { km, mi } = bothUnits();
  const f = km.feasibility;
  assert.notEqual(f.status, "fits");
  const line = (plan) => plan.rationale.find((l) => /race day|trajectory|mileage/i.test(l) && /\d (km|mi)\b/.test(l));
  assert.ok(line(km).includes(`${Math.round(f.constrained_peak_km)} km`), line(km));
  assert.ok(line(km).includes(`${Math.round(f.ideal_peak_km)} km`), line(km));
  assert.ok(line(mi).includes(`${Math.round(f.constrained_peak_km / 1.609344)} mi`), line(mi));
  assert.ok(line(mi).includes(`${Math.round(f.ideal_peak_km / 1.609344)} mi`), line(mi));
  for (const say of [...TIMELINE_FIT_VARIANTS, ...TIMELINE_CLOSE_VARIANTS]) {
    const text = say("17 mi", "26 mi");
    assert.match(text, /weeks[^.]*26 mi|26 mi a week/, "what the second figure is a number of");
    assert.doesNotMatch(text, /sits on weeks/);
    assert.equal(violatesReadingGrammar(text), null, text);
  }
});

test("no weekly sentence carries a unit of its own", () => {
  for (const say of [...RUN_CAPACITY_RESUME_VARIANTS, ...RUN_RACE_HOLD_VARIANTS])
    assert.ok(say("26 mi").includes("26 mi") && !KM.test(say("26 mi")), say("26 mi"));
});
