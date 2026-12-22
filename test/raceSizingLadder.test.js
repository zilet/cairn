// The sized build as shown and as followed (2026-12-22): a marathon peaks at a marathon's week and
// long run for the runs it has, tapers for two weeks, and followed as written it gets there. The 10K
// and the half with no time on it keep the peak they always had.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rampInputsForRace } from "../dist/repo/race-sizing.js";
import { harmEvidenceOnDay } from "../dist/repo/brain/read-adherence.js";
import {
  biggest, clockAt, follow, LADDER_MONDAYS, longest, MONDAY, PEOPLE, readLadder, seedPerson, shift, shownLong, shownPeak, walkGaps,
} from "./_followRacePlan.js";

const near = (actual, expected, by, what) => assert.ok(Math.abs(actual - expected) <= by, `${what}: ${actual}, not ${expected}`);

// [athlete, peak week, longest run]: 5, 3, 4 (slow), 5 (already high) and 4 runs a week.
for (const [name, week, long] of [
  ["marathonFive", 65, 30],
  ["marathonFirst", 45.3, 24.9],
  ["marathonSlow", 41.8, 23.2],
  ["marathonHigh", 77, 30.8],
  ["marathonFour", 59, 29.5],
]) {
  test(`${name}: ${week} km with a ${long} km long run, shown and followed, then two taper weeks`, () => {
    const weeks = follow(PEOPLE[name], { ladders: LADDER_MONDAYS });
    const first = weeks[0].ladder;
    near(shownPeak(first), week, 0.6, "peak shown");
    near(shownLong(first), long, 0.6, "long run shown");
    near(biggest(weeks), week, 1, "peak followed");
    near(longest(weeks), long, 0.6, "long run followed");
    assert.deepEqual(first.slice(-4).map((r) => r.kind), ["peak", "taper", "taper", "race"]);
    assert.deepEqual(walkGaps(weeks), []);
    // No long run steps more than 3 km past the longest before it.
    let high = Math.max(...PEOPLE[name].runs.map(([, km]) => km));
    for (const w of weeks) {
      assert.ok(w.long <= high + 3.05, `${w.monday}: ${w.long} after ${high}`);
      high = Math.max(high, w.long);
    }
  });
}

test("a half with a time on it peaks at 20 km long; the 10K and a half with none are as they were", () => {
  const peakOf = (person) => {
    seedPerson(person);
    const ladder = readLadder(MONDAY);
    return [shownPeak(ladder), shownLong(ladder)];
  };
  assert.deepEqual(peakOf(PEOPLE.halfFour), [42.2, 20]);
  assert.deepEqual(peakOf({ ...PEOPLE.halfFour, target: "" }), [42.2, 17.9]);
  assert.deepEqual(peakOf(PEOPLE.halfThree), [41.6, 20]);
  assert.deepEqual(peakOf(PEOPLE.tenK), [19.4, 8.5]);
});

test("a runner past 65 resets every third week on the way to the same peak", () => {
  seedPerson(PEOPLE.olderHalfTimed);
  const ladder = readLadder(MONDAY);
  const downs = ladder.flatMap((r, i) => (r.kind === "down" ? [i] : []));
  for (let i = 1; i < downs.length; i++) assert.equal(downs[i] - downs[i - 1], 3);
  assert.equal(shownPeak(ladder), 41.6);
});

test("a marathon build's own long run is its dose, not harm for being the longest yet", () => {
  // Followed to the first long run past the old 20 km ceiling.
  const weeks = follow(PEOPLE.marathonFive, { weeks: 6, ladders: false });
  const past20 = weeks.find((w) => w.long > 20);
  assert.ok(past20, "the build has passed 20 km");
  const sunday = shift(past20.monday, 6);
  clockAt(shift(past20.monday, 7));
  assert.equal(harmEvidenceOnDay(sunday, { domain: "running" }), null);
});

test("a stated weekly limit reaches the ramp through the one set it takes", () => {
  seedPerson(PEOPLE.halfThree);
  const inputs = rampInputsForRace({ distance_km: 21.1, target: "sub-1:55" }, MONDAY, { weeklyCap: { minutes: 180 } });
  near(inputs.sizing.weekly_cap_km, 30.5, 0.5, "three hours at their easy pace");
});

test("past 20 km a reset week eases the long run, in the week and on the ladder; under it, it holds", () => {
  const weeks = follow(PEOPLE.marathonFive, { ladders: [0] });
  let eased = 0;
  for (const [i, w] of weeks.entries()) {
    const rung = weeks[0].ladder[i];
    if (rung?.kind !== "down") continue;
    const shown = Math.max(18, ...weeks.slice(0, i).map((x) => x.long));
    if (shown <= 20) assert.ok(w.long <= shown, `${w.monday}`);
    else {
      eased++;
      const most = Math.max(20, shown * 0.8) + 0.06;
      assert.ok(w.long <= most && rung.long_km <= most, `${w.monday}: ${w.long} / ${rung.long_km} after ${shown}`);
    }
  }
  assert.ok(eased >= 1);
  assert.ok(longest(weeks) >= 29.5, `${longest(weeks)}`);
});
