// Today's pick inside a week. A week the athlete asked for keeps its own order unless that
// day's muscles are genuinely still recovering, and for everyone a swap may never leave a
// worse week than the one it replaces (weekPlacementCost, plan-selection.ts).
// Every athlete, date and number here is invented.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { selectAdaptivePlanDay, thisWeekPlanDayMap } from "../dist/repo/plan-selection.js";
import { moveTraining } from "../dist/domain/training/lift-move.js";
import { resetLiveWeekTables } from "./_liveWeekFixture.js";

const MON = "2031-03-03";
const day = (n, from = MON) => new Date(Date.parse(from) + n * 864e5).toISOString().slice(0, 10);
const GROUPS = {
  "Back Squat": "quads",
  "Leg Extension": "quads",
  "Standing Calf Raise": "calves",
  "Cable Crunch": "core",
  "Romanian Deadlift": "hamstrings",
  "Hip Thrust": "glutes",
  "Barbell Bench Press": "chest",
  "Triceps Pushdown": "triceps",
  "Overhead Press": "shoulders",
  "Incline Dumbbell Press": "chest",
  "Barbell Row": "back",
  "Barbell Curl": "biceps",
};
const DAYS = {
  "Lower A": ["Back Squat", "Leg Extension", "Standing Calf Raise", "Cable Crunch"],
  "Lower B": ["Romanian Deadlift", "Hip Thrust", "Leg Extension"],
  "Push A": ["Barbell Bench Press", "Overhead Press", "Triceps Pushdown"],
  "Push B": ["Overhead Press", "Incline Dumbbell Press", "Triceps Pushdown"],
  Upper: ["Barbell Row", "Barbell Bench Press", "Barbell Curl"],
};
const ASKED = ["Lower A", "Push A", "Upper", "Lower B", "Push B"];
const LEGS = new Set(["Lower A", "Lower B"]);

beforeEach(resetLiveWeekTables);

function lift(date, name) {
  const at = repo.getPlan().find((d) => d.name === name).day_number;
  for (const exercise of DAYS[name])
    for (let i = 0; i < 4; i++) repo.logSetByName({ date, exercise, weight: 100, reps: 8, day_number: at });
}
const ride = (date, duration_min = 60) => repo.addActivity({ type: "ride", date, duration_min, text: "ride" });

function seedPlanWeek({ order, asked, rides, runs, dows = [1, 2, 3, 4, 5], keyRuns = [] }) {
  for (const [name, muscle_group] of Object.entries(GROUPS)) repo.upsertExercise({ name, muscle_group, mode: "reps" });
  order.forEach((name, i) =>
    repo.savePlanDay(
      i + 1,
      name,
      name,
      DAYS[name].map((exercise) => ({ exercise, sets: 4, rep_low: 6, rep_high: 10, target_weight: 100 }))
    )
  );
  repo.setProfile({
    primary_discipline: "hybrid",
    strength_schedule: { days: dows.map((dow) => ({ dow })), source: "athlete" },
    endurance_schedule: {
      days: [
        ...runs.map((dow) => ({ dow, kind: "easy" })),
        ...keyRuns.map((dow) => ({ dow, kind: dow === 0 ? "long" : "quality" })),
      ],
      cross_training: rides.map((dow) => ({ dow, sport: "ride" })),
    },
  });
  if (asked)
    db.prepare(
      `INSERT INTO brain_decisions
         (created_at, kind, domain, summary, status, autonomy_tier, risk_class, context_json, action_json, applied_at)
       VALUES (?, 'training_structure', 'training', 'Week laid out', 'applied', 'ask', 'moderate', ?, ?, ?)`
    ).run(
      "2031-02-01T09:00:00.000Z",
      JSON.stringify({ explicit_user_request: true }),
      JSON.stringify({ plan_proposal_id: 7, day_count: order.length }),
      "2031-02-01T09:00:00.000Z"
    );
}

function athlete(
  t,
  { order = ASKED, asked = true, rides = [6, 0], runs = [3, 5], lastFriday = "Lower A", weekendMin = 60 } = {}
) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${MON}T12:00:00Z`) });
  seedPlanWeek({ order, asked, rides, runs });
  for (let w = 3; w >= 1; w--) {
    order.forEach((name, i) => lift(day(-7 * w + i), w === 1 && i === 4 ? lastFriday : name));
    for (const dow of rides) ride(day(-7 * w + (dow || 7) - 1), w === 1 ? weekendMin : 120);
  }
}
const pickOn = (date) => {
  const picked = selectAdaptivePlanDay(date);
  return { ...picked, name: repo.getPlan().find((d) => d.day_number === picked.day_number)?.name };
};
const scoreOf = (picked, name) => {
  const at = repo.getPlan().find((d) => d.name === name).day_number;
  return picked.selection.scores.find((s) => s.day_number === at);
};

/** A seeded, invented athlete-week, lived as offered (or with one session done out of order). */
function randomWeek(t, seed, outOfOrder) {
  let state = seed * 7919 + 13;
  const rnd = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const any = (list) => list[Math.floor(rnd() * list.length)];
  const some = (list, n) =>
    list
      .map((x) => [rnd(), x])
      .sort((a, b) => a[0] - b[0])
      .slice(0, n)
      .map(([, x]) => x);
  const at = (dow) => (dow + 6) % 7;
  const dows = some([0, 1, 2, 3, 4, 5, 6], 2 + Math.floor(rnd() * 5)).sort((a, b) => at(a) - at(b));
  const order = some(Object.keys(DAYS), Math.min(dows.length, 2 + Math.floor(rnd() * 4)));
  const rides = any([[], [6], [6, 0], [0]]);
  resetLiveWeekTables();
  t.mock.timers.setTime(Date.parse(`${MON}T12:00:00Z`));
  seedPlanWeek({ order, dows, asked: rnd() < 0.4, rides, keyRuns: any([[], [3], [2, 0]]), runs: [] });
  let turn = 0;
  for (let w = 2; w >= 1; w--) {
    for (const dow of dows) lift(day(-7 * w + at(dow)), order[turn++ % order.length]);
    for (const dow of rides) ride(day(-7 * w + at(dow)), any([60, 240, 420]));
  }
  const done = [];
  const changed = Math.floor(rnd() * dows.length);
  dows.forEach((dow, i) => {
    t.mock.timers.setTime(Date.parse(`${day(at(dow))}T12:00:00Z`));
    const others = order.filter((name) => !done.includes(name));
    const name = outOfOrder && i === changed && others.length ? any(others) : pickOn(day(at(dow))).name;
    lift(day(at(dow)), name);
    done.push(name);
  });
  return { order, done, dows };
}

/** Live the week: `did(name, i)` says what the athlete really does with the day offered. */
function walk(t, did = (name) => name) {
  const week = [];
  for (let i = 0; i < 7; i++) {
    const date = day(i);
    t.mock.timers.setTime(Date.parse(`${date}T12:00:00Z`));
    if (i < 5) {
      const offered = pickOn(date).name;
      const done = did(offered, i);
      if (done) lift(date, done);
      week.push(done);
    } else ride(date);
  }
  return week;
}
function assertKindToLegs(week) {
  week.forEach((name, i) => assert.ok(!(LEGS.has(name) && LEGS.has(week[i + 1])), `legs doubled: ${week}`));
  assert.ok(!LEGS.has(week[4]), `legs on the eve of Saturday's ride: ${week}`);
}

test("a week they asked for opens on its own day, however due another one is", (t) => {
  athlete(t);
  const picked = pickOn(MON);
  const legs = scoreOf(picked, "Lower A");
  assert.equal(legs.mostly_recovering, false, "precondition: nothing deep");
  assert.ok(scoreOf(picked, "Upper").score >= legs.score + 2.5, "precondition: another day scores better");
  assert.equal(picked.name, "Lower A");
  assert.equal(picked.selection.adapted, false);
  assert.deepEqual(
    [...thisWeekPlanDayMap(MON).map.values()].map((d) => d.name),
    ASKED
  );
});

test("legs still deep in recovery do move, to the nearest day that keeps the week whole", (t) => {
  athlete(t, { weekendMin: 420 });
  const picked = pickOn(MON);
  assert.equal(scoreOf(picked, "Lower A").mostly_recovering, true, "precondition: the legs are deep");
  assert.equal(picked.name, "Push A", "Lower A then takes Tuesday, clear of Lower B and of Saturday");
  assert.equal(picked.selection.adapted, true);
});

test("a week nobody asked for still swaps when that is the better day", (t) => {
  athlete(t, { asked: false, lastFriday: "Push B", weekendMin: 420 });
  const picked = pickOn(MON);
  assert.equal(thisWeekPlanDayMap(MON).map.get(1).name, "Lower A", "precondition: the ring opens on legs");
  assert.equal(picked.name, "Push A");
  assert.equal(picked.selection.adapted, true);
});

test("the first choice would double the legs, so the next one that does not is taken", (t) => {
  // Push A trades Lower A onto Tuesday and Upper onto Thursday, both beside Wednesday's Lower B.
  athlete(t, { order: ["Lower A", "Push A", "Lower B", "Upper", "Push B"], rides: [0], weekendMin: 480 });
  const picked = pickOn(MON);
  for (const name of ["Push A", "Upper"])
    assert.ok(
      scoreOf(picked, name).score >= scoreOf(picked, "Lower A").score + 2.5,
      `precondition: ${name} clears the bar`
    );
  assert.equal(picked.name, "Push B");
});

test("when every trade would spoil the week the mapped day stands", (t) => {
  athlete(t, { order: ["Lower A", "Push A", "Lower B", "Upper", "Push B"], weekendMin: 420 });
  const picked = pickOn(MON);
  assert.ok(
    scoreOf(picked, "Push A").score >= scoreOf(picked, "Lower A").score + 2.5,
    "precondition: a swap is wanted"
  );
  assert.equal(picked.name, "Lower A", "Friday is the eve of the ride and the rest sit beside Lower B");
  assert.equal(picked.selection.adapted, false);
});

test("a whole asked week, Monday to Sunday, trained as offered", (t) => {
  athlete(t);
  const week = walk(t);
  assert.deepEqual(week, ASKED);
  assertKindToLegs(week);
});

test("a missed day changes no other day", (t) => {
  athlete(t);
  const week = walk(t, (name, i) => (i === 1 ? null : name));
  assert.deepEqual(week, ["Lower A", null, "Upper", "Lower B", "Push B"]);
});

for (const [i, instead] of [
  [1, "Push B"],
  [2, "Lower B"],
  [0, "Upper"],
]) {
  test(`${instead} done early on weekday ${i + 1} loses nothing and keeps the legs apart`, (t) => {
    athlete(t);
    const week = walk(t, (name, at) => (at === i ? instead : name));
    assert.deepEqual([...week].sort(), [...ASKED].sort(), `every session kept: ${week}`);
    assertKindToLegs(week);
  });
}

test("a group the acute gate reads fresh is not marked down as just trained", (t) => {
  athlete(t, { rides: [], runs: [] });
  // Friday's legs, three days on: calves and core are ready again, quads still carry work.
  const legs = scoreOf(pickOn(MON), "Lower A");
  assert.deepEqual(legs.recovering, []);
  assert.deepEqual(legs.repeated, ["quads"]);
});

for (const outOfOrder of [false, true])
  test(`every session gets its day when the plan fits the week${outOfOrder ? ", one done out of order" : ""}`, (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date(`${MON}T12:00:00Z`) });
    for (let seed = 1; seed <= 60; seed++) {
      const { order, done, dows } = randomWeek(t, seed, outOfOrder);
      assert.deepEqual(
        order.filter((name) => !done.includes(name)),
        [],
        `seed ${seed}: ${order} over ${dows} lived ${done}`
      );
    }
  });

test("a session done out of order is followed by the plan's next one when that keeps every session", (t) => {
  // Friday's leg day came round again on Monday, so Upper (due then) is still next: trading
  // the two would put the other leg day right behind it.
  const order = ["Push A", "Push B", "Lower A", "Upper", "Lower B"];
  athlete(t, { order, asked: false, rides: [], runs: [2] });
  assert.equal(thisWeekPlanDayMap(MON).map.get(1).name, "Upper", "precondition: the leg day is out of order");
  lift(MON, "Lower A");
  t.mock.timers.setTime(Date.parse(`${day(1)}T12:00:00Z`));
  repo.addActivity({ type: "run", date: day(1), duration_min: 38, distance_km: 6.1, text: "run" });
  assert.equal(pickOn(day(1)).name, "Upper");
  const week = [...thisWeekPlanDayMap(day(1)).map.values()].map((d) => d.name);
  assert.deepEqual(week.sort(), [...order].sort(), "and every session still has its day");
});

test("a session they put on a day themselves is never offered early", (t) => {
  athlete(t, { weekendMin: 420 });
  assert.equal(pickOn(MON).name, "Push A", "precondition: deep legs would trade with Tuesday");
  const moved = moveTraining({ what: "Push A", to: 4, today: MON });
  assert.equal(moved.ok, true, moved.error);
  const picked = pickOn(MON);
  assert.equal(scoreOf(picked, "Lower A").mostly_recovering, true);
  assert.equal(picked.name, "Lower A", "today is eased where it stands");
  assert.equal(thisWeekPlanDayMap(MON).map.get(4).name, "Push A");
});
