// One walk when life gets in: the plan opened late, the race moved, a second race, a week missed or
// ill, more running than asked. After each the ladder redraws and the engine still asks for the
// rung it shows, never past the build's own peak.
import { test } from "node:test";
import assert from "node:assert/strict";
import { repo } from "./_seed.js";
import {
  biggest, follow, LADDER_MONDAYS, longest, PEOPLE, setRace, shift, shownPeak, walkGaps,
} from "./_followRacePlan.js";

const HALF = PEOPLE.halfFour;
const EVERY_OTHER = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20];
const PEAK = 42.2 + 0.5;

test("a plan opened mid-build walks the ladder it shows", () => {
  const weeks = follow({ ...HALF, weeks: 6 }, { ladders: LADDER_MONDAYS });
  assert.deepEqual(walkGaps(weeks), []);
  assert.ok(biggest(weeks) <= PEAK, `${biggest(weeks)}`);
});

test("a race moved later stretches the climb instead of adding to it", () => {
  const weeks = follow(HALF, {
    weeks: 18,
    ladders: EVERY_OTHER,
    before: (i) => i === 6 && setRace(HALF, { weeks: 17 }),
  });
  assert.deepEqual(walkGaps(weeks), []);
  assert.ok(biggest(weeks) <= PEAK, `${biggest(weeks)}`);
  assert.ok(longest(weeks) <= 20);
  assert.equal(weeks.at(-1).race, true);
});

test("a race moved earlier arrives with what the weeks allow", () => {
  const person = PEOPLE.marathonFive;
  const weeks = follow(person, {
    weeks: 15,
    ladders: EVERY_OTHER,
    before: (i) => i === 4 && setRace(person, { weeks: 14 }),
  });
  assert.deepEqual(walkGaps(weeks), []);
  assert.ok(biggest(weeks) <= shownPeak(weeks[0].ladder) + 1, `${biggest(weeks)}`);
  assert.equal(weeks.at(-1).race, true);
});

test("a second race takes at most one more step, off what the first left", () => {
  const weeks = follow(HALF, {
    weeks: 23,
    ladders: EVERY_OTHER,
    before: (i) => i === 13 && setRace(HALF, { weeks: 22 }),
  });
  const second = weeks.slice(13);
  assert.deepEqual(walkGaps(second), []);
  assert.ok(biggest(second) <= biggest(weeks.slice(0, 13)) * 1.1 + 0.5, `${biggest(second)}`);
  assert.ok(longest(second) <= 20, `${longest(second)}`);
});

test("a missed week comes back inside the ceilings, never past the peak", () => {
  const weeks = follow(HALF, { ladders: LADDER_MONDAYS, live: (_week, i) => (i === 5 ? [] : undefined) });
  assert.ok(biggest(weeks) <= PEAK, `${biggest(weeks)}`);
  assert.ok(weeks[6].km < weeks[4].km * 0.6, `the first week back is light: ${weeks[6].km}`);
  assert.deepEqual(walkGaps(weeks.slice(7), { braked: true }), []);
});

test("an ill week is lighter, and the build picks up under its own peak", () => {
  const weeks = follow(HALF, {
    ladders: LADDER_MONDAYS,
    before: (i, monday) =>
      i === 5 &&
      repo.addContextEvent({ kind: "illness", title: "Flu", start_date: monday, end_date: shift(monday, 6) }),
    live: (week, i) => (i === 5 ? week.runs.slice(0, 1) : undefined),
  });
  assert.ok(weeks[6].km <= weeks[4].km * 1.12, `${weeks[6].km}`);
  assert.ok(biggest(weeks) <= PEAK, `${biggest(weeks)}`);
});

test("more running than asked is theirs: held where they took it, never climbed past", () => {
  const weeks = follow(HALF, {
    ladders: LADDER_MONDAYS,
    // An 8 km run on top of the plan, four weeks running.
    live: (week, i) => (i >= 3 && i <= 6 ? [...week.runs, { day: 3, km: 8 }] : undefined),
  });
  const most = Math.max(...weeks.slice(3, 7).map((w) => w.km + 8));
  assert.ok(biggest(weeks) <= most + 1, `${biggest(weeks)} vs ${most} run`);
  assert.ok(longest(weeks) <= 20, `${longest(weeks)}`);
});

