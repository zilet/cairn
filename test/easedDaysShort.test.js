// Lighter work we asked for is never decline, but falling short of the lighter ask is, and so
// are easy days that keep getting lighter. Doing the card as asked costs nothing. Invented numbers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { exposureEasing } from "../dist/repo/lift-comparability.js";
import { getProgramState } from "../dist/repo/program-state.js";
import { nextPrescription } from "../dist/repo/progression.js";
import { localDateISO } from "../dist/repo/shared.js";
import { bumpTrainingDataVersion } from "../dist/repo/training-cache.js";
import { db, isoDaysAgo, repo } from "./_seed.js";

const LIFT = "Incline Press";
const FULL = 100;
let version = 0;

// Three full days at 100x9, then what the test logs.
function setUp() {
  repo.upsertExercise({ name: LIFT, muscle_group: "chest", mode: "reps" });
  repo.savePlanDay(1, "Push", "Push", [{ exercise: LIFT, sets: 3, rep_low: 6, rep_high: 10, target_weight: FULL }]);
  db.prepare(`UPDATE plan_items SET prescribed_at = ?`).run(isoDaysAgo(150));
  for (const ago of [30, 27, 24])
    log(ago, [
      [100, 9],
      [100, 9],
      [100, 9],
    ]);
}

/** `asked`: the eased card's own weight for this lift. `read`: an uncarded day's morning read. */
function log(ago, sets, { asked, read } = {}) {
  const date = isoDaysAgo(ago);
  const { id } = repo.getOrCreateSession(date, null);
  sets.forEach(([weight, reps], i) =>
    db
      .prepare(
        `INSERT INTO logged_sets (session_id, exercise_id, set_number, weight, reps, rir, created_at) VALUES (?, ?, ?, ?, ?, 2, ?)`
      )
      .run(id, repo.findExercise(LIFT).id, i + 1, weight, reps, `${date} 18:00:00`)
  );
  if (asked != null)
    db.prepare(
      `INSERT INTO daily_session_compositions (version, session_id, date, source, items_json, provenance_json, request_fingerprint)
       VALUES (1, ?, ?, 'adaptive_plan', ?, ?, ?)`
    ).run(
      id,
      date,
      JSON.stringify([{ exercise: LIFT, sets: 3, rep_low: 6, target_weight: asked }]),
      JSON.stringify({ eased_lifts: [{ exercise: LIFT, weight: FULL, rep_low: 6 }] }),
      `short-${++version}`
    );
  if (read)
    db.prepare(
      `INSERT INTO brain_decisions (kind, domain, status, autonomy_tier, risk_class, source_ref_type, source_ref_key, action_json, summary, input_fingerprint, created_at)
       VALUES ('day_read', 'training', 'observed', 'observe', 'low', 'day_read', ?, ?, 'read', ?, ?)`
    ).run(date, JSON.stringify({ kind: read }), `short-read-${++version}`, `${date} 08:00:00`);
  bumpTrainingDataVersion();
  return exposureEasing(id, LIFT);
}

const three = (weight, reps) => [1, 2, 3].map(() => [weight, reps]);
const next = () => nextPrescription(LIFT, null, { day_number: 1 });
const status = () => getProgramState(localDateISO()).lifts.find((lift) => lift.exercise === LIFT).status;

function seen(why) {
  assert.equal(status(), "regressing", why);
  const rx = next();
  assert.notEqual(rx.action, "overload", rx.why);
  assert.ok(rx.suggested.weight < FULL, `${rx.action} at ${rx.suggested.weight}: ${rx.why}`);
}
// What the full days alone would have asked for still stands.
function costsNothing(logs) {
  setUp();
  const before = next();
  const read = status();
  logs();
  const after = next();
  assert.equal(status(), read);
  assert.equal(after.action, before.action, after.why);
  assert.equal(after.suggested.weight, before.suggested.weight);
}

test("three eased cards missed at the eased weight are a decline", () => {
  setUp();
  for (const [ago, reps] of [
    [8, 3],
    [5, 3],
    [2, 2],
  ])
    assert.equal(log(ago, three(90, reps), { asked: 90 }), null);
  seen("90 for 3, 3, 2 on a card asking 90 for 6");
});

test("the full load tried and missed on eased cards is a decline", () => {
  setUp();
  for (const [ago, reps] of [
    [16, 3],
    [10, 2],
    [4, 2],
  ])
    assert.equal(log(ago, three(100, reps), { asked: 90 }), null);
  seen("100 for 3, 2, 2 on a card asking 90 for 6");
});

test("uncarded easy days that keep getting lighter are a decline", () => {
  setUp();
  const answers = [
    [20, 90, 5],
    [16, 85, 4],
    [12, 80, 4],
    [8, 75, 3],
    [4, 70, 3],
  ].map(([ago, weight, reps]) => log(ago, three(weight, reps), { read: "easy" }));
  assert.deepEqual(answers, ["eased", "eased", null, null, null], "the second straight drop is the first evidence");
  seen("90x5 down to 70x3");
});

test("the eased card done as asked costs nothing, however often", () =>
  costsNothing(() => {
    for (const ago of [14, 11, 8, 5, 2]) assert.equal(log(ago, three(90, 6), { asked: 90 }), "eased");
  }));

test("one short set, the nearest plates, a ramp or fewer sets are still the card as asked", () =>
  costsNothing(() => {
    for (const [ago, sets] of [
      [
        17,
        [
          [90, 8],
          [90, 7],
          [90, 4],
        ],
      ],
      [14, three(87.5, 8)],
      [
        11,
        [
          [45, 5],
          [70, 5],
          [90, 8],
        ],
      ],
      [8, [[90, 8]]],
      [
        5,
        [
          [100, 4],
          [90, 8],
          [90, 7],
        ],
      ],
      [2, [[90, 4]]],
    ])
      assert.equal(log(ago, sets, { asked: 90 }), "eased", JSON.stringify(sets));
  }));

test("steady uncarded easy days cost nothing", () =>
  costsNothing(() => {
    for (const [ago, weight, reps] of [
      [20, 80, 8],
      [16, 80, 7],
      [12, 80, 8],
      [8, 75, 10],
      [4, 80, 8],
    ])
      assert.equal(log(ago, three(weight, reps), { read: "easy" }), "eased");
  }));

test("a full day between easy ones breaks the slide", () => {
  setUp();
  log(20, three(90, 6), { read: "easy" });
  log(16, three(85, 6), { read: "easy" });
  log(12, three(100, 9), { read: "train" });
  assert.equal(log(8, three(80, 6), { read: "easy" }), "eased");
});
