// One reading of an illness, and one end to it, for the run engine and the daily decision.
// The app files every illness as a `life_event` (addContextEvent folds the kind), so a read
// that asks for kind 'illness' never sees one; rows an older build stored that way still count.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { db, repo, resetTables } from "./_seed.js";
import { runWithBrainSnapshot } from "../dist/brain/snapshot.js";
import { illnessActiveOn } from "../dist/repo/context-effect.js";
import { gatherDailyDecisionSnapshot } from "../dist/repo/daily-decision.js";
import { dayPlanningSignalState } from "../dist/repo/day-read.js";
import { demonstratedRunCapacity } from "../dist/repo/run-capacity.js";
import { runDayIntensity, runHardFloors } from "../dist/repo/run-day-intensity.js";
import { addDaysISO } from "../dist/repo/shared.js";
import { runWithTimeZone } from "../dist/tz.js";

const DATE = "2031-10-01";
const SUNDAY = "2031-09-28";
const HARMED_MORNING = "2031-09-22";

beforeEach(() => {
  resetTables(
    "activities",
    "garmin_activities",
    "garmin_daily_metrics",
    "daily_metrics",
    "context_events",
    "training_symptom_events",
    "sessions",
    "plan_items",
    "plan_days",
    "day_reads",
    "app_state",
    "profile"
  );
});

const add = (title, over = {}) => repo.addContextEvent({ kind: "life_event", title, ...over });
const legacy = (kind, start, end = null) =>
  db
    .prepare(`INSERT INTO context_events (kind, title, start_date, end_date) VALUES (?, 'Off it', ?, ?)`)
    .run(kind, start, end);
const QUALITY = { kind_label: "quality", label: "Hill repeats", target_distance_km: 7 };

test("a logged flu takes the key run off the day; a sick kid and a cold mountain do nothing", () => {
  const well = runDayIntensity(DATE, QUALITY);
  assert.ok(!runHardFloors(DATE).includes("illness"));
  add("Flu", { start_date: addDaysISO(DATE, -1) });
  assert.ok(runHardFloors(DATE).includes("illness"));
  const ill = runDayIntensity(DATE, QUALITY);
  assert.equal(ill.reason_code, "floor:illness");
  assert.equal(ill.dose, "rest");

  for (const event of [
    { title: "Kid is sick" },
    { kind: "trip", title: "Ski trip, cold mountains", end_date: addDaysISO(DATE, 2) },
  ]) {
    resetTables("context_events");
    add(event.title, { start_date: addDaysISO(DATE, -1), ...event });
    assert.ok(!runHardFloors(DATE).includes("illness"), event.title);
    assert.deepEqual(runDayIntensity(DATE, QUALITY), well, event.title);
  }
});

test("rows an older build stored as an illness still count", () => {
  for (const kind of ["illness", "sick"]) {
    resetTables("context_events");
    legacy(kind, addDaysISO(DATE, -1));
    assert.ok(runHardFloors(DATE).includes("illness"), kind);
    assert.equal(illnessActiveOn(DATE), true, kind);
  }
});

// Two closed weeks; the bigger one's long run cost a rest-grade morning.
function seedWeeks() {
  for (const [date, distance_km] of [
    ["2031-09-09", 5],
    ["2031-09-14", 13],
    ["2031-09-16", 10],
    ["2031-09-21", 18],
    ["2031-09-23", 4],
    ["2031-09-28", 8],
  ])
    repo.addActivity({ type: "run", distance_km, duration_min: distance_km * 6, date });
  repo.upsertGarminDailyMetric({ date: HARMED_MORNING, training_readiness: 1 });
}
const setAside = () => demonstratedRunCapacity(SUNDAY).set_aside.map((week) => week.week_start);

test("harm on a day they were ill is the illness's, never the running's, whenever it closed", () => {
  seedWeeks();
  assert.deepEqual(setAside(), ["2031-09-15"], "well, the harmed week is set aside");
  const cases = [
    ["ended since", () => add("Flu", { start_date: "2031-09-20", end_date: "2031-09-24" }), []],
    ["closed since", () => repo.resolveContextEvent(add("Flu", { start_date: "2031-09-20" }).id, "2031-09-25"), []],
    ["still open", () => add("Flu", { start_date: "2031-09-20" }), []],
    ["an older row", () => legacy("illness", "2031-09-20", "2031-09-24"), []],
    ["over before it", () => add("Flu", { start_date: "2031-09-10", end_date: "2031-09-15" }), ["2031-09-15"]],
    [
      "closed before it",
      () => repo.resolveContextEvent(add("Flu", { start_date: "2031-09-10" }).id, "2031-09-15"),
      ["2031-09-15"],
    ],
    ["left open weeks before", () => add("Flu", { start_date: "2031-08-20" }), ["2031-09-15"]],
    [
      "told later, with no dates",
      () => {
        const { id } = add("Flu");
        db.prepare(`UPDATE context_events SET created_at = '2031-09-27 15:00:00' WHERE id = ?`).run(id);
      },
      ["2031-09-15"],
    ],
    [
      "told later, with only its end",
      () => {
        const { id } = add("Flu", { end_date: "2031-09-26" });
        db.prepare(`UPDATE context_events SET created_at = '2031-09-27 15:00:00' WHERE id = ?`).run(id);
      },
      ["2031-09-15"],
    ],
    ["somebody else's", () => add("Kid is sick", { start_date: "2031-09-20" }), ["2031-09-15"]],
    [
      "archived",
      () => {
        const { id } = add("Flu", { start_date: "2031-09-20" });
        db.prepare(`UPDATE context_events SET archived = 1 WHERE id = ?`).run(id);
      },
      ["2031-09-15"],
    ],
  ];
  for (const [name, seed, expected] of cases) {
    resetTables("context_events");
    seed();
    assert.deepEqual(setAside(), expected, name);
  }
});

test("a remembered capacity read hears an illness added, ended and deleted, in one request and the next", () => {
  seedWeeks();
  let id;
  const steps = [
    [() => {}, ["2031-09-15"]],
    [() => (id = add("Flu", { start_date: "2031-09-20" }).id), []],
    [() => repo.updateContextEvent(id, { end_date: "2031-09-20" }), ["2031-09-15"]],
    [() => repo.updateContextEvent(id, { end_date: "2031-09-23" }), []],
    [() => repo.deleteContextEvent(id), ["2031-09-15"]],
  ];
  const walk = () => {
    for (const [write, expected] of steps) {
      write();
      assert.deepEqual(setAside(), expected);
      assert.deepEqual(setAside(), expected);
    }
  };
  runWithBrainSnapshot(walk);
  for (const [write, expected] of steps) {
    write();
    assert.deepEqual(runWithBrainSnapshot(setAside), expected);
  }
});

test("the events are read once a request, however many days are asked about", () => {
  seedWeeks();
  add("Flu", { start_date: "2031-09-20" });
  const prepare = db.prepare;
  let reads = 0;
  db.prepare = function (sql) {
    if (/FROM context_events/.test(sql) && /created_at/.test(sql)) reads++;
    return prepare.call(this, sql);
  };
  try {
    runWithBrainSnapshot(() => {
      for (let back = 0; back < 60; back++) illnessActiveOn(addDaysISO(DATE, -back));
      setAside();
    });
  } finally {
    db.prepare = prepare;
  }
  assert.equal(reads, 1);
});

const START = "2031-09-10";
const says = (date) => ({
  brief: dayPlanningSignalState(date).dimensions.health_constraints.evidence.some((e) => e.field === "illness"),
  decision: gatherDailyDecisionSnapshot(date).constraints.illness,
  run: runHardFloors(date).includes("illness"),
});
const ALL = (value) => ({ brief: value, decision: value, run: value });

test("an illness left open ends on one day for the Brief, the decision and the run", () => {
  const dated = () => add("Flu", { start_date: START });
  const undated = () => {
    const { id } = add("Flu");
    db.prepare(`UPDATE context_events SET created_at = ? WHERE id = ?`).run(`${START} 15:00:00`, id);
  };
  for (const seed of [dated, undated]) {
    resetTables("context_events");
    seed();
    for (const [day, ill] of [
      [0, true],
      [4, true],
      [5, true],
      [6, false],
      [13, false],
      [14, false],
      [15, false],
    ])
      assert.deepEqual(says(addDaysISO(START, day)), ALL(ill), `${seed.name}, day ${day}`);
  }
});

test("a stated end or a close always wins, either side of the window", () => {
  add("Flu", { start_date: START, end_date: addDaysISO(START, 20) });
  assert.deepEqual(says(addDaysISO(START, 20)), ALL(true), "their end is later than the window");
  assert.deepEqual(says(addDaysISO(START, 21)), ALL(false));
  resetTables("context_events");
  add("Flu", { start_date: START, end_date: addDaysISO(START, 2) });
  assert.deepEqual(says(addDaysISO(START, 2)), ALL(true));
  assert.deepEqual(says(addDaysISO(START, 3)), ALL(false));
  resetTables("context_events");
  const { id } = add("Flu", { start_date: START, end_date: addDaysISO(START, 20) });
  repo.resolveContextEvent(id, addDaysISO(START, 5));
  assert.deepEqual(says(addDaysISO(START, 4)), ALL(true));
  assert.deepEqual(says(addDaysISO(START, 5)), ALL(false), "closed is closed");
});

test("a close stored as a UTC stamp ends the illness on the athlete's own day", () => {
  const { id } = add("Flu", { start_date: "2031-09-22" });
  // 21:00 on the 24th in New York is already the 25th in UTC.
  db.prepare(`UPDATE context_events SET resolved_at = '2031-09-25 01:00:00' WHERE id = ?`).run(id);
  const ill = (zone) =>
    ["2031-09-23", "2031-09-24", "2031-09-25"].map((d) => runWithTimeZone(zone, () => illnessActiveOn(d)));
  assert.deepEqual(ill("America/New_York"), [true, false, false]);
  assert.deepEqual(ill("UTC"), [true, true, false]);
  // A bare date is the day itself, in any zone.
  db.prepare(`UPDATE context_events SET resolved_at = '2031-09-24' WHERE id = ?`).run(id);
  for (const zone of ["America/New_York", "UTC"]) assert.deepEqual(ill(zone), [true, false, false], zone);
});
