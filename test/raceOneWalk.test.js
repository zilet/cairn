// One walk (2026-12-22): what the race ladder shows and what the engine asks for, once the plan is
// followed as written, are the same weeks. The race used only to pull a week up, and every week run
// as written became the base of the next "new high", so a marathon plan showing 45 km climbed to
// 139 km when it was followed. Each case here reads the plan every Monday and runs it as written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RUN_RACE_HOLD_VARIANTS, RUN_RACE_RUNG_VARIANTS } from "../dist/repo/run-progression.js";
import { longPeakTargetKm, NEW_PEAK_STEP, peakTargetKm } from "../dist/repo/run-ramp.js";
import { violatesReadingGrammar } from "../dist/repo/day-read.js";
import { biggest, follow, LADDER_MONDAYS, longest, PEOPLE, shownLong, shownPeak, walkGaps } from "./_followRacePlan.js";

const followed = (name) => follow(PEOPLE[name], { ladders: LADDER_MONDAYS });

// The peak a followed build reaches is the one its first Monday showed.
for (const name of [
  "halfThree",
  "halfFour",
  "halfEven",
  "halfUnsaid",
  "halfCoPrimary",
  "tenK",
  "beginnerTenK",
  "olderHalfFinish",
  "marathonFirst",
  "marathonFour",
  "marathonFive",
  "marathonSlow",
  "marathonShort",
]) {
  test(`${name}: followed as written, the build is the ladder it showed`, () => {
    const weeks = followed(name);
    assert.deepEqual(walkGaps(weeks), []);
    const [first] = weeks;
    assert.ok(biggest(weeks) <= shownPeak(first.ladder) + 1.5, `${biggest(weeks)} vs ${shownPeak(first.ladder)} shown`);
    assert.ok(longest(weeks) <= shownLong(first.ladder) + 1, `${longest(weeks)} vs ${shownLong(first.ladder)} shown`);
    assert.ok(longest(weeks) < PEOPLE[name].km, "no training run is as long as the race");
  });
}

test("a half on four runs from 30 km a week stops at what the half leans on", () => {
  const weeks = followed("halfFour");
  assert.ok(biggest(weeks) <= 42.2 + 0.5, `${biggest(weeks)}`);
  assert.ok(longest(weeks) <= 20, `${longest(weeks)}`);
});

test("someone already past the peak target holds where they are, and is told so", () => {
  for (const name of ["halfHigh", "marathonHigh"]) {
    const person = PEOPLE[name];
    const usual = person.runs.reduce((sum, [, km]) => sum + km, 0);
    const weeks = followed(name);
    assert.ok(biggest(weeks) <= usual * 1.1 + 0.5, `${name} ${biggest(weeks)}`);
    assert.deepEqual(walkGaps(weeks), [], name);
    // Not cut down either: every ordinary build week keeps the running they already do.
    const build = weeks[0].ladder.filter((r) => r.kind === "build" || r.kind === "peak");
    for (const rung of build) assert.ok(rung.km >= usual - 1, `${name} ${rung.week_start} ${rung.km}`);
    // Said on the first ordinary week (a build may open on a lighter one).
    const first = weeks[weeks[0].ladder.findIndex((r) => r.kind === "build")];
    const held = RUN_RACE_HOLD_VARIANTS.map((say) => say(`${Math.round(first.km)} km`));
    assert.ok(first.rationale.some((line) => held.includes(line)), first.rationale.join(" | "));
  }
});

test("a race far off holds an athlete already at its demand until the build opens", () => {
  const weeks = follow(PEOPLE.halfFarLed, { weeks: 24, ladders: [0] });
  // The build opens 14 weeks out: until then no week starts on a new high.
  assert.ok(biggest(weeks) <= 45 * 1.05, `${biggest(weeks)}`);
  const first = weeks[0].ladder;
  assert.ok(shownPeak(first) <= 45 * NEW_PEAK_STEP + 0.5, `${shownPeak(first)}`);
});

test("the new-high step is taken once, off what stood when the build opened", () => {
  // 44 km when it opened; a followed week at 48 is the step, not the base of another.
  assert.equal(peakTargetKm(21.1, 44, null, 44), 48.4);
  assert.equal(peakTargetKm(21.1, 48.4, null, 44), 48.4);
  assert.equal(longPeakTargetKm(21.1, 17, null, 17), 18.7);
  assert.equal(longPeakTargetKm(21.1, 18.7, null, 17), 18.7);
  // Shown stays a floor, ground lost is not stepped off, and before the opening there is no step.
  assert.equal(peakTargetKm(21.1, 60, null, 44), 60);
  assert.equal(peakTargetKm(21.1, 40, null, 50), 44);
  assert.equal(peakTargetKm(21.1, 44, null, 0), 44);
});

test("the new sentences hold the reading grammar", () => {
  for (const line of [...RUN_RACE_RUNG_VARIANTS, ...RUN_RACE_HOLD_VARIANTS.map((say) => say("42 km"))])
    assert.equal(!!violatesReadingGrammar(line), false, line);
});
