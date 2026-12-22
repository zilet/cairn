// The rest of the year (src/repo/run-hold.ts, 2026-12-22): running that supports the lifting is HELD
// between builds, a build opens off that hold, and a two-run week carries a half's long run. Running
// that leads is untouched. Weeks are followed as written (test/_followRacePlan.js).
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { repo, resetTables } from "./_seed.js";
import { preRaceRunCapacity } from "../dist/repo/run-capacity.js";
import { buildInputsForRace, buildOpening, heldRunLevelKm, maintenanceHoldOn } from "../dist/repo/run-hold.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import { deliverableRunWeek, isRampDownWeekOn, longRunShareCap, raceRunwayWeeks } from "../dist/repo/run-ramp.js";
import {
  biggest, clockAt, follow, longest, MONDAY, PEOPLE, readLadder, readWeek, seedPerson, setRace, shift, walkGaps,
} from "./_followRacePlan.js";

const DOWN = /Scheduled down week/;
const HOLDS = /km a week|km this week|near \d+ km/;
const kms = (weeks) => weeks.map((w) => w.km);
const NO_RACE = { ...PEOPLE.halfThree, km: null, target: null };
const TWO_RUNS = { ...PEOPLE.twoRuns, target: "" };

beforeEach(() => resetTables("profile"));

// ── between builds ──────────────────────────────────────────────────────────

test("sixteen weeks after a half with no new goal the running holds at its maintenance share", () => {
  const weeks = follow(PEOPLE.halfThree, { weeks: 31, ladders: false });
  const race = weeks.findIndex((w) => w.race);
  const raceDay = shift(weeks[race].monday, 6);
  const level = preRaceRunCapacity(raceDay).floor_km * 0.6;
  const after = weeks.slice(race + 1);
  assert.ok(after.length >= 16);
  for (const w of after) {
    assert.ok(Math.abs(w.km - level) <= level * 0.1, `${w.monday}: ${w.km} against ${level}`);
    assert.ok(w.long <= 13, `${w.monday}: long ${w.long}`);
    assert.ok(!w.rationale.some((line) => DOWN.test(line)), w.monday);
    assert.match(w.rationale[0], HOLDS);
  }
  // The days right after the race stay the recovery window's: easy, short, nothing hard.
  for (const r of after[0].runs.filter((x) => x.day <= 4)) assert.ok(r.kind === "easy" && r.km <= 6, JSON.stringify(r));
  assert.ok(after[2].runs.some((r) => r.kind === "quality"), "the hard session is what keeps it");
});

test("with no race set, supporting running keeps the week it has and running that leads still builds", () => {
  const held = follow(NO_RACE, { weeks: 8, ladders: false });
  assert.ok(Math.max(...kms(held)) <= 23.5, `${kms(held)}`);
  assert.ok(Math.min(...kms(held)) >= 21.5, `${kms(held)}`);
  const leads = follow({ ...NO_RACE, role: "primary" }, { weeks: 8, ladders: false });
  assert.ok(biggest(leads) - Math.min(...kms(leads)) > 3, `${kms(leads)}`);
  assert.ok(leads.some((w) => w.rationale.some((line) => DOWN.test(line))));
});

test("one light week is made good; a level above maintenance is held, never cut", () => {
  const missed = follow(NO_RACE, { weeks: 9, ladders: false, live: (w, i) => (i === 3 ? w.runs.slice(0, 1) : undefined) });
  assert.ok(missed.at(-1).km >= missed[2].km - 1, `${kms(missed)}`);
  const away = follow({ ...NO_RACE, runs: [[1, 3], [3, 3], [6, 4]] }, { weeks: 7, ladders: false, live: (w, i) => (i === 3 ? [] : undefined) });
  assert.ok(biggest(away) <= 11, `an empty week never starts past the level held: ${kms(away)}`);
  assert.ok(!/nothing added|Holding about/.test(away[4].rationale.join(" ")), away[4].rationale.join(" | "));
  const high = follow({ ...NO_RACE, runs: [[1, 14], [3, 12], [6, 20]] }, { weeks: 6, ladders: false });
  assert.ok(Math.min(...kms(high)) >= 40, `${kms(high)}`);
  assert.ok(biggest(high) <= 47, `${kms(high)}`);
});

test("only a role they stated holds, and a weekly distance they set is still built toward", () => {
  seedPerson(NO_RACE);
  assert.equal(maintenanceHoldOn(null, MONDAY, null, 23), true);
  assert.equal(maintenanceHoldOn({ is_race: false, weekly_km: 32 }, MONDAY, null, 23), false);
  assert.equal(maintenanceHoldOn({ is_race: false, weekly_km: 20 }, MONDAY, null, 23), true);
  assert.equal(maintenanceHoldOn({ is_race: true, date: shift(MONDAY, 40), distance_km: 5 }, MONDAY, null, 23), true);
  for (const role of ["co_primary", "primary"]) {
    seedPerson({ ...NO_RACE, role });
    assert.equal(maintenanceHoldOn(null, MONDAY, null, 23), false, role);
  }
  repo.setProfile({ training_intent: null });
  assert.equal(maintenanceHoldOn(null, MONDAY, null, 23), false, "a guessed role holds nothing");
});

// ── a race far off ──────────────────────────────────────────────────────────

test("a half forty weeks out holds flat until the build opens, then climbs to the same peak", () => {
  const weeks = follow(PEOPLE.halfFarOff, { ladders: [0, 13, 26, 30] });
  const ladder = weeks[0].ladder;
  const opensAt = ladder.findIndex((r) => !r.opens_on);
  const held = weeks.slice(0, opensAt);
  assert.ok(held.length >= 24, `${held.length}`);
  assert.ok(biggest(held) - Math.min(...kms(held)) <= 1, `${kms(held)}`);
  for (const rung of ladder.slice(0, opensAt)) {
    assert.equal(rung.opens_on, ladder[opensAt].week_start);
    assert.match(rung.focus, /^Holding the running you have\. The race build opens the week of [A-Z][a-z]+ \d+\.$/);
  }
  assert.deepEqual(ladder.slice(opensAt, opensAt + 2).map((r) => r.kind), ["build", "build"], "no reset off a hold");
  assert.ok(weeks[opensAt].km > held.at(-1).km);
  assert.ok(biggest(weeks) >= 40 && longest(weeks) === 20, `${biggest(weeks)}/${longest(weeks)}`);
  assert.deepEqual(walkGaps(weeks), []);
});

test("a base too small for the usual window opens the build sooner, says so, and stays open", () => {
  const weeks = follow(PEOPLE.halfFarSmall, { ladders: [0] });
  const ladder = weeks[0].ladder;
  const opensAt = ladder.findIndex((r) => !r.opens_on);
  const buildWeeks = ladder.length - 1 - opensAt;
  assert.ok(buildWeeks > 14 && buildWeeks <= 22, `${buildWeeks}`);
  assert.match(ladder[0].focus, /sooner than usual so the climb has room/);
  assert.ok(weeks[0].rationale.some((line) => /sooner than usual/.test(line)));
  // The Monday it was drawn to open is the Monday it opens, and it never closes again.
  assert.ok(weeks[opensAt - 1].rationale.some((line) => /opens the week of|build for .* opens/.test(line)));
  for (const w of weeks.slice(opensAt)) assert.ok(!w.rationale.some((line) => /the build for|holding about/i.test(line)), w.monday);
  assert.ok(biggest(weeks) >= 32, `${biggest(weeks)}`);
});

test("runway: what a base needs, between the usual window and eight weeks more", () => {
  const span = { min: 14, max: 22 };
  assert.equal(raceRunwayWeeks(21.1, 25, null, span), 14);
  assert.equal(raceRunwayWeeks(21.1, 3, null, span), 22);
  const needs = [14, 12, 10, 8, 6].map((km) => raceRunwayWeeks(21.1, km, null, span));
  assert.deepEqual([...needs].sort((a, b) => a - b), needs);
  assert.equal(raceRunwayWeeks(21.1, 8, { sizing: { weekly_cap_km: 20 } }, span), 14, "a low ceiling needs no longer climb");
});

test("no reset before the opening or in its first two weeks; the rest of the cadence stands", () => {
  const goal = { is_race: true, date: "2027-06-27", distance_km: 21.1 };
  const downs = (levers) =>
    Array.from({ length: 24 }, (_, i) => shift("2027-06-21", -7 * i))
      .filter((monday) => isRampDownWeekOn(goal, monday, levers))
      .map((monday) => Math.ceil((Date.parse(goal.date) - Date.parse(monday)) / 6048e5));
  assert.deepEqual(downs(null), [6, 10, 14, 18, 22]);
  assert.deepEqual(downs({ opens_weeks_out: 14 }), [6, 10]);
  assert.deepEqual(downs({ opens_weeks_out: 16 }), [6, 10, 14]);
});

test("running that leads takes no opening and no hold from here", () => {
  seedPerson({ ...PEOPLE.halfFarOff, role: "primary" });
  const goal = { is_race: true, date: shift(MONDAY, 7 * 40 + 6), distance_km: 21.1 };
  assert.equal(buildInputsForRace(goal, MONDAY).opens_weeks_out, undefined);
  assert.equal(buildOpening(goal, null).weeks_early, 0);
  const ladder = readLadder(MONDAY);
  assert.ok(ladder.every((r) => !r.opens_on));
  assert.ok(ladder.some((r) => r.kind === "down" && r.phase === "base"));
});

test("a second race set the day after the first: inside its window it builds, further out it holds", () => {
  const next = (weeksOut) =>
    follow(PEOPLE.halfThree, {
      weeks: 22,
      ladders: false,
      before: (i) => i === 15 && setRace(PEOPLE.halfThree, { weeks: 15 + weeksOut }),
    });
  const near = next(12);
  const far = next(30);
  assert.ok(near[18].km > far[18].km + 3, `${near[18].km} against ${far[18].km}`);
  for (const w of far.slice(16)) assert.ok(w.km <= 26, `${w.monday}: ${w.km}`);
});

test("the level is the middle of the last weeks, and nothing with too little running", () => {
  seedPerson(NO_RACE);
  assert.equal(heldRunLevelKm(MONDAY), 23);
  seedPerson({ ...NO_RACE, history: 2 });
  assert.equal(heldRunLevelKm(MONDAY), null);
});

test("every held sentence is plain", () => {
  const lines = new Set();
  for (const person of [NO_RACE, PEOPLE.halfFarOff, PEOPLE.halfFarSmall]) {
    seedPerson(person);
    for (let i = 0; i < 6; i++) {
      clockAt(shift(MONDAY, 7 * i));
      const plan = readWeek(shift(MONDAY, 7 * i));
      for (const line of plan.rationale) if (HOLDS.test(line) || /sooner than usual/.test(line)) lines.add(line);
    }
    if (person.km) for (const rung of readLadder(shift(MONDAY, 35))) if (rung.opens_on) lines.add(rung.focus);
  }
  assert.ok(lines.size >= 6, `${lines.size}`);
  for (const line of lines) assert.equal(violatesReadingGrammar(line), null, line);
});

// ── two runs a week ─────────────────────────────────────────────────────────

test("two runs a week reach a half's long run inside 27 km, shown and followed", () => {
  const weeks = follow(TWO_RUNS, { ladders: [0, 4, 8, 12] });
  assert.ok(longest(weeks) >= 17, `${longest(weeks)}`);
  assert.ok(biggest(weeks) <= 27, `${biggest(weeks)}`);
  assert.deepEqual(walkGaps(weeks), []);
});

test("the two-run split: the long run up to two thirds, the other run grows only beside other endurance", () => {
  const two = { easy_runs: 1, quality: false };
  assert.equal(longRunShareCap(two), 0.67);
  assert.equal(longRunShareCap({ easy_runs: 1, quality: true }), 0.55);
  assert.equal(longRunShareCap({ easy_runs: 2, quality: false }), 0.55);
  assert.deepEqual(deliverableRunWeek(26, 17, two, 8), { km: 25, long_km: 17, quality_km: 0, easy_km: 8 });
  assert.equal(deliverableRunWeek(26, 17, two, 5).easy_km, 7);
  assert.equal(deliverableRunWeek(26, 17, { ...two, cross_training: true }, 7.5).easy_km, 8.5);
});
