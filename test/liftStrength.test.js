// The one read of a lift's strength (src/repo/lift-strength.ts): the estimate, what counts,
// now, direction, and the plain words when it cannot know. Every number here is invented.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { rescaleStrengthGoals } from "../dist/migrations/frozen/v141-goal-scale.js";
import { backfillSetVariants } from "../dist/migrations/frozen/v141-set-variants.js";
import {
  estimateBand,
  estimateMax,
  goalStanding,
  isNewBest,
  liftStrength,
  liftStrengths,
  newBestDays,
  provesTarget,
} from "../dist/repo/lift-strength.js";
import { strengthWords } from "../dist/repo/lift-strength-words.js";
import { executionTokens, executionTokensFor, sessionNoteTokens } from "../dist/repo/lift-variant.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import { nextPrescription } from "../dist/repo/progression.js";
import { db, isoDaysAgo, repo } from "./_seed.js";

const LIFT = "Barbell Bench Press";
const log = (daysAgo, weight, reps, extra = {}) =>
  repo.logSetByName({ exercise: LIFT, weight, reps, date: isoDaysAgo(daysAgo), ...extra });
const weekly = (from, to, set) => {
  for (let day = from; day >= to; day -= 7) log(day, ...set(day));
};
const plan = (items) => repo.replacePlan([{ day_number: 1, name: "Day one", focus: "Day one", items }]);
const slot = (exercise, note) => ({ exercise, sets: 3, rep_low: 5, rep_high: 8, target_weight: 100, note });
const goal = (target, exercise = LIFT) =>
  repo.setStrengthObjective({ exercise, target_kind: "explicit_est_1rm", target_est_1rm: target });
const words = (read) => strengthWords(read, isoDaysAgo(0));

test("the estimate stops climbing at twelve reps, and trusts at most three reps of reserve", () => {
  assert.equal(estimateMax(100, 12), 140);
  assert.equal(estimateMax(100, 25), 140);
  assert.equal(estimateMax(90, 8, 2), 90 * (1 + 10 / 30));
  assert.equal(estimateMax(90, 8, 9), estimateMax(90, 8, 3));
  assert.equal(estimateMax(90, 11, 3), estimateMax(90, 12));
});

test("the band widens with the reps, and again when the set was never rated", () => {
  const share = (reps, rir) => Math.round(estimateBand(reps, rir) * 100);
  assert.deepEqual([share(3, 0), share(5, 0), share(5, 2), share(11, 0)], [2, 4, 7, 10]);
  assert.equal(share(3), 4);
});

test("a warm-up never speaks for the day", () => {
  log(3, 100, 25);
  log(3, 200, 3);
  const read = liftStrength(LIFT);
  assert.equal(read.points.length, 1);
  assert.equal(read.points[0].weight, 200);
});

test("now is the median of the last three: one outlier does not own it, and an old peak leaves without a cliff", () => {
  log(22, 100, 5);
  log(15, 130, 5);
  log(8, 102.5, 5);
  assert.equal(liftStrength(LIFT).now.est, 119.6);
  log(1, 105, 5);
  assert.equal(
    liftStrength(LIFT).now.est,
    122.5,
    "the peak is still in the window and moves it a plate, not thirty pounds"
  );
  log(0, 105, 5);
  assert.equal(liftStrength(LIFT).now.est, 122.5, "and leaves it without a drop");
});

test("a lift that stands still reads as holding, one that climbs as rising, one that sinks as falling", () => {
  weekly(70, 0, () => [150, 5]);
  assert.equal(liftStrength(LIFT).direction, "holding");
  db.exec("DELETE FROM logged_sets");
  weekly(70, 0, (day) => [150 - day / 2, 5]);
  const up = liftStrength(LIFT);
  assert.equal(up.direction, "rising");
  assert.ok(up.change.pct > 2 && up.change.lb > 0);
  db.exec("DELETE FROM logged_sets");
  weekly(70, 0, (day) => [100 + day / 2, 5]);
  assert.equal(liftStrength(LIFT).direction, "falling");
});

test("too few sessions say so, and never a direction", () => {
  for (const day of [12, 8, 5, 1]) log(day, 100 + day * 5, 5);
  const read = liftStrength(LIFT);
  assert.deepEqual([read.direction, read.why, read.change], ["unknown", "too_few", null]);
  assert.match(words(read).direction, /too few sessions|a few more sessions/i);
  assert.ok(read.now, "where they stand is still said");
});

test("a beginner six sessions in, three weeks apart, is read against their own start", () => {
  for (const day of [32, 28, 25, 11, 6, 1]) log(day, day > 20 ? 60 : 70, 8);
  const read = liftStrength(LIFT);
  assert.equal(read.direction, "rising");
  assert.match(words(read).direction, /over (three|four) weeks/, "and the span said is the span read");
});

test("starting to rate the sets is not getting stronger", () => {
  weekly(70, 21, () => [150, 5]);
  weekly(14, 0, () => [150, 5, { rir: 3 }]);
  assert.equal(liftStrength(LIFT).direction, "holding");
});

test("more reps at the same load count past the cap; a change of rep range is not a gain or a loss", () => {
  weekly(70, 21, () => [50, 14]);
  weekly(14, 0, () => [50, 20]);
  assert.equal(liftStrength(LIFT).direction, "rising");
  db.exec("DELETE FROM logged_sets");
  weekly(70, 21, () => [200, 4]);
  weekly(14, 0, () => [160, 10]);
  assert.equal(liftStrength(LIFT).direction, "holding");
});

test("a recovery week holds the number and says why", () => {
  weekly(70, 7, () => [150, 5]);
  const before = liftStrength(LIFT).now.est;
  db.prepare(
    `INSERT INTO recovery_cycles (status, effective_on, recheck_on, exit_on, overlay_json) VALUES ('active', ?, ?, ?, '{}')`
  ).run(isoDaysAgo(3), isoDaysAgo(-3), isoDaysAgo(-4));
  log(1, 110, 5);
  const read = liftStrength(LIFT);
  assert.equal(read.now.est, before);
  assert.equal(read.why, "recovery_week");
  assert.equal(read.points.at(-1).excluded, "recovery_week");
  assert.notEqual(read.direction, "falling");
});

test("weeks kept far from the limit are deliberately light, not falling", () => {
  weekly(77, 35, () => [150, 5, { rir: 1 }]);
  weekly(21, 0, () => [110, 5, { rir: 5 }]);
  const read = liftStrength(LIFT);
  assert.deepEqual([read.direction, read.why], ["unknown", "deliberately_light"]);
  assert.equal(read.points.at(-1).excluded, "eased");
});

test("someone who only ever trains easy still has a rough number", () => {
  weekly(35, 0, () => [40, 10, { rir: 5 }]);
  const read = liftStrength(LIFT);
  assert.equal(read.now.confidence, "rough");
  assert.equal(read.direction, "unknown");
  assert.match(words(read).now, /rough read/);
});

test("a layoff keeps the number with its date for twelve weeks, then only the best", () => {
  weekly(80, 45, () => [150, 5]);
  const read = liftStrength(LIFT);
  assert.deepEqual([read.now.confidence, read.direction, read.why], ["stale", "unknown", "layoff"]);
  assert.match(words(read).now, /last tested/);
  const later = liftStrength(LIFT, isoDaysAgo(-60));
  assert.equal(later.now, null);
  assert.equal(later.best.est, 175);
});

test("a deliberate change of variant is its own story, and the best names the other way", () => {
  plan([slot(LIFT, null)]);
  weekly(77, 21, () => [200, 5]);
  plan([slot(LIFT, "Paused, to full depth.")]);
  log(9, 160, 5);
  log(2, 162.5, 5);
  const read = liftStrength(LIFT);
  assert.match(read.variant_key, /\|full-depth\+paused$/);
  assert.deepEqual([read.direction, read.why, read.now.confidence], ["unknown", "variant_changed", "rough"]);
  assert.equal(read.now.est, 188.1);
  assert.equal(read.best.est, 233.3);
  assert.notEqual(read.best.variant_key, read.variant_key);
  assert.match(words(read).direction, /new way/i);
  assert.match(words(read).best, /the usual way/);
  assert.equal(read.points[0].excluded, "other_variant");
});

test("correcting the session note corrects the read", () => {
  weekly(28, 0, () => [200, 5]);
  const last = db.prepare(`SELECT id FROM sessions ORDER BY date DESC LIMIT 1`).get().id;
  const set = (note) => {
    db.prepare(`UPDATE sessions SET notes = ? WHERE id = ?`).run(note, last);
    return liftStrength(LIFT).variant_key;
  };
  assert.match(set("Bench paused today, squats felt fine"), /\|paused$/);
  assert.match(set("Squats paused today, bench felt fine"), /\|$/);
});

test("the vocabulary is closed: a cue is not a variant", () => {
  assert.deepEqual(executionTokens("Full depth, 3-second lower"), ["full-depth", "tempo"]);
  assert.deepEqual(executionTokens("To a low box, beltless, off the pins, from a 2-inch deficit"), [
    "beltless",
    "box",
    "deficit",
    "pin",
  ]);
  for (const cue of [
    "Rest-pause the last set",
    "Pause if the shoulder talks",
    "No pause needed",
    "Pin at plate 7",
    "Hold the load, you are in a deficit",
    "Controlled tempo",
    "Step onto the box",
    "Keep your chest up",
    null,
  ])
    assert.deepEqual(executionTokens(cue), [], String(cue));
  assert.deepEqual(executionTokensFor("Paused Bench Press", "paused"), [], "the name already says it");
  assert.deepEqual(sessionNoteTokens("Back Squat", "front squat paused, back squat to full depth"), ["full-depth"]);
});

test("borrowed equipment on a trip may be a best, never where they stand", () => {
  weekly(56, 14, () => [150, 5]);
  repo.addContextEvent({
    kind: "trip",
    title: "A week away",
    start_date: isoDaysAgo(6),
    end_date: isoDaysAgo(0),
    meta: { location: "Somewhere" },
  });
  const before = liftStrength(LIFT).now.est;
  log(3, 176.4, 5);
  const read = liftStrength(LIFT);
  assert.equal(read.points.at(-1).excluded, "away", "80 kg does not exist on their plates");
  assert.equal(read.now.est, before);
  assert.deepEqual([read.best_recent.away, read.best_recent.est], [true, 205.8]);
  assert.match(words(read).best, /away from home/);
  log(1, 150, 5);
  assert.equal(liftStrength(LIFT).points.at(-1).excluded, null, "their usual plates on a trip count");
});

test("assisted, bodyweight and weighted work: less help is progress, and adding weight is no loss", () => {
  repo.setProfile({ weight_lb: 180 });
  const pull = (day, weight, reps) => repo.logSetByName({ exercise: "Pull-Up", weight, reps, date: isoDaysAgo(day) });
  for (let day = 70; day >= 0; day -= 7) pull(day, day > 21 ? -40 : -15, 6);
  let read = liftStrength("Pull-Up");
  assert.deepEqual([read.scale, read.direction], ["bodyweight", "rising"]);
  assert.match(words(read).now, /6 reps with 15 lb of help/);
  assert.equal(words(read).best, "");
  db.exec("DELETE FROM logged_sets");
  for (let day = 70; day >= 14; day -= 7) pull(day, null, 8);
  for (const day of [7, 0]) pull(day, 25, 5);
  read = liftStrength("Pull-Up");
  assert.deepEqual([read.direction, read.why], ["unknown", "variant_changed"]);
});

test("timed work has no estimated max and says so", () => {
  repo.logSetByName({ exercise: "Plank", duration_sec: 60, exercise_mode: "timed", date: isoDaysAgo(1) });
  const read = liftStrength("Plank");
  assert.deepEqual([read.scale, read.now, read.direction], ["timed", null, "unknown"]);
  assert.match(words(read).now, /held for time/i);
});

test("nothing logged, or a lift nobody knows, is a quiet read", () => {
  const read = liftStrength("Invented Lift");
  assert.deepEqual([read.now, read.best, read.direction, read.points.length], [null, null, "unknown", 0]);
  assert.equal(words(read).now, "Nothing logged yet.");
});

test("the words are in the person's own unit and keep to the reading grammar", () => {
  weekly(70, 0, (day) => [220.5 - day / 2, 5]);
  repo.setSettings({ weight_units: "kg" });
  const read = liftStrength(LIFT);
  const said = words(read);
  assert.match(said.now, /^About \d+(\.5)? kg, from three recent sessions\.$/);
  assert.match(said.best, /kg/);
  for (const line of Object.values(said)) assert.ok(!violatesReadingGrammar(line), line);
});

test("a goal: moving, flat after a rebound, back, untrained, set aside, or too early to say", () => {
  plan([slot(LIFT)]);
  weekly(98, 0, (day) => [150 - day / 3, 5]);
  goal(400);
  let read = liftStrength(LIFT);
  assert.equal(read.goal.state, "moving");
  assert.ok(read.goal.pace_lb_wk > 0);
  assert.equal(read.goal.gap, Math.round((400 - read.now.est) * 10) / 10);

  db.exec("DELETE FROM logged_sets");
  weekly(119, 0, (day) => (day > 70 ? [150, 5] : day > 35 ? [120, 5] : [150, 5]));
  read = liftStrength(LIFT);
  assert.equal(read.direction, "rising", "off the trough it is climbing");
  assert.deepEqual([read.goal.state, read.goal.pace_lb_wk], ["flat", null], "over twelve weeks it went nowhere");

  db.exec("DELETE FROM logged_sets");
  weekly(98, 0, (day) => [100 + day / 3, 5]);
  assert.equal(liftStrength(LIFT).goal.state, "back");

  db.exec("DELETE FROM logged_sets");
  for (const day of [12, 5]) log(day, 150, 5);
  assert.equal(liftStrength(LIFT).goal.state, "unknown", "two sessions are no verdict");

  plan([slot("Back Squat")]);
  db.exec("DELETE FROM logged_sets");
  weekly(77, 27, () => [150, 5]);
  read = liftStrength(LIFT);
  assert.deepEqual([read.in_plan, read.why, read.goal.state], [false, "off_plan", "untrained"]);

  const objective = repo.getActiveStrengthObjectiveForExercise(LIFT);
  repo.setStrengthObjectiveStatus(objective.id, "archived");
  assert.equal(liftStrength(LIFT).goal.state, "set_aside");
  assert.equal(goalStanding({ ...objective, status: "archived" }).pace_lb_wk, null);
});

test("a goal is proven by the weight itself, or an estimate that clears it with room", () => {
  const explicit = { target_est_1rm: 200, target_kind: "explicit_est_1rm" };
  assert.equal(provesTarget({ weight: 200, est: 206, band: 8 }, explicit), true);
  assert.equal(provesTarget({ weight: 180, est: 206, band: 8 }, explicit), false);
  assert.equal(provesTarget({ weight: 185, est: 212, band: 8 }, explicit), true);
  const best = { target_est_1rm: 206, target_kind: "return_to_personal_best" };
  assert.equal(provesTarget({ weight: 180, est: 206, band: 8 }, best), true, "their best, done again, is their best");
});

test("a new best clears the old one by more than the guesswork, or is plainly more", () => {
  const first = log(20, 150, 5);
  assert.equal(isNewBest(first.id), null, "nothing before it");
  assert.equal(isNewBest(log(13, 150, 6).id), true, "one more rep at the same weight is one more rep");
  assert.equal(isNewBest(log(9, 152.5, 5).id), false, "a hair more by formula alone is not");
  assert.equal(isNewBest(log(6, 165, 6).id), true);
});

test("the plan's lifts and the goals come once each, and a read cannot be written to", () => {
  plan([slot(LIFT), slot("Back Squat")]);
  weekly(21, 0, () => [150, 5]);
  repo.logSetByName({ exercise: "Deadlift", weight: 200, reps: 5, date: isoDaysAgo(2) });
  goal(300, "Deadlift");
  goal(300);
  const reads = liftStrengths();
  assert.deepEqual(
    reads.map((one) => one.exercise),
    [LIFT, "Back Squat", "Deadlift"]
  );
  assert.throws(() => reads[0].points.push({}), TypeError);
});

test("v141 stamps logged sets from their card and the standing plan note, once, and guesses nothing else", () => {
  const old = new DatabaseSync(":memory:");
  old.exec(`
    CREATE TABLE exercises (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE sessions (id INTEGER PRIMARY KEY, date TEXT);
    CREATE TABLE logged_sets (id INTEGER PRIMARY KEY, session_id INTEGER, exercise_id INTEGER, variant_key TEXT);
    CREATE TABLE plan_items (id INTEGER PRIMARY KEY, exercise_id INTEGER, note TEXT, prescribed_at TEXT);
    CREATE TABLE daily_session_compositions (id INTEGER PRIMARY KEY, session_id INTEGER, items_json TEXT, status TEXT, version INTEGER);
    INSERT INTO exercises VALUES (1, 'Back Squat'), (2, 'Bench Press');
    INSERT INTO sessions VALUES (1, '2030-01-01'), (2, '2030-02-01'), (3, '2030-03-01');
    INSERT INTO logged_sets (id, session_id, exercise_id) VALUES (1, 1, 1), (2, 2, 1), (3, 3, 1), (4, 1, 2), (5, 3, 2);
    INSERT INTO plan_items VALUES (1, 1, 'Full depth, paused', '2030-02-15'), (2, 2, 'Paused', '2030-02-15'), (3, 2, NULL, '2030-02-15');
    INSERT INTO daily_session_compositions VALUES (1, 2, '[{"exercise":"Back Squat","note":"To a box"}]', 'active', 1);
  `);
  const stamped = () =>
    old
      .prepare(`SELECT variant_key FROM logged_sets ORDER BY id`)
      .all()
      .map((row) => row.variant_key);
  backfillSetVariants(old);
  assert.deepEqual(stamped(), [null, "box", "full-depth+paused", null, null]);
  backfillSetVariants(old);
  assert.deepEqual(stamped(), [null, "box", "full-depth+paused", null, null]);
  old.close();
});

test("v141 puts a goal's own numbers on the new scale, once, and leaves a named target alone", () => {
  const old = new DatabaseSync(":memory:");
  old.exec(`
    CREATE TABLE exercises (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE sessions (id INTEGER PRIMARY KEY, date TEXT);
    CREATE TABLE logged_sets (id INTEGER PRIMARY KEY, session_id INTEGER, exercise_id INTEGER, weight REAL, reps INTEGER, rir REAL);
    CREATE TABLE strength_objectives (id INTEGER PRIMARY KEY, exercise_key TEXT, target_kind TEXT, target_est_1rm REAL,
      baseline_est_1rm REAL, baseline_date TEXT, achieved_est_1rm REAL, achieved_date TEXT, created_at TEXT);
    INSERT INTO exercises VALUES (1, 'Back Squat');
    INSERT INTO sessions VALUES (1, '2030-01-01'), (2, '2030-02-01'), (3, '2030-03-01');
    INSERT INTO logged_sets VALUES (1, 1, 1, 200, 5, 2), (2, 2, 1, 150, 20, NULL), (3, 3, 1, 180, 5, 1);
    INSERT INTO strength_objectives VALUES
      (1, 'back squat', 'return_to_personal_best', 250, 250, '2030-02-01', NULL, NULL, '2030-02-02 10:00:00'),
      (2, 'back squat', 'explicit_est_1rm', 240, 250, '2030-02-01', 250, '2030-02-01', '2030-02-02 10:00:00'),
      (3, 'back squat', 'return_to_personal_best', 300, 111, '2030-02-01', NULL, NULL, '2030-02-02 10:00:00');
  `);
  const rows = () =>
    old
      .prepare(
        `SELECT target_est_1rm AS t, baseline_est_1rm AS b, achieved_est_1rm AS a FROM strength_objectives ORDER BY id`
      )
      .all()
      .map((r) => [r.t, r.b, r.a]);
  const want = [
    [246.7, 210, null],
    [240, 210, 250], // reached when it was reached: never written under its own target
    [300, 111, null], // the log no longer shows where these came from
  ];
  assert.equal(rescaleStrengthGoals(old), 2);
  assert.deepEqual(rows(), want);
  assert.equal(rescaleStrengthGoals(old), 0);
  assert.deepEqual(rows(), want);
  old.close();
});

test("reps lost at about the same load are lost, never a change of rep range", () => {
  weekly(70, 49, () => [140, 9, { rir: 1 }]);
  for (const [day, reps] of [
    [21, 6],
    [14, 5],
    [7, 5],
  ])
    log(day, 145, reps, { rir: 1 });
  const read = liftStrength(LIFT);
  assert.equal(read.direction, "falling", JSON.stringify(read.change));
});

test("a rep more at a load that sat still earns its step, and the stall is counted from there", () => {
  plan([{ exercise: LIFT, sets: 3, rep_low: 6, rep_high: 10, target_weight: 135 }]);
  db.prepare(`UPDATE plan_items SET prescribed_at = ?`).run(isoDaysAgo(120));
  const grade = () => repo.getProgramState().lifts.find((lift) => lift.exercise === LIFT);
  weekly(42, 14, () => [135, 9, { rir: 1 }]);
  assert.equal(grade().status, "plateaued");
  log(7, 135, 10, { rir: 1 });
  assert.equal(grade().reps_climbing, true);
  assert.deepEqual(grade().stall_signals, []);
  assert.notEqual(grade().suggested_action, "deload");
});

const awayTrip = (from, to) =>
  repo.addContextEvent({
    kind: "trip",
    title: "A week away",
    start_date: isoDaysAgo(from),
    end_date: isoDaysAgo(to),
    meta: { location: "Somewhere" },
  });

test("a session on borrowed equipment is away as a whole, whatever load happens to exist at home too", () => {
  weekly(56, 14, () => [150, 5]);
  awayTrip(6, 0);
  const before = liftStrength(LIFT).now.est;
  for (const set of [
    [120, 10],
    [176.4, 5],
    [176.4, 6],
  ])
    log(3, ...set);
  const read = liftStrength(LIFT);
  const day = read.points.at(-1);
  assert.deepEqual([day.excluded, day.weight, day.reps], ["away", 176.4, 6]);
  assert.equal(read.now.est, before, "the lighter set is no dip");
  assert.deepEqual([read.best.away, read.best.est], [true, day.est], "and the best away is kept");
});

test("one oddly typed set on a trip day at their usual plates does not send the day away", () => {
  weekly(56, 14, () => [150, 5]);
  awayTrip(6, 0);
  for (const set of [
    [150, 5],
    [151, 5],
    [150, 5],
  ])
    log(3, ...set);
  assert.equal(liftStrength(LIFT).points.at(-1).excluded, null);
  db.exec("DELETE FROM context_events");
  log(2, 151, 5);
  assert.equal(liftStrength(LIFT).points.at(-1).excluded, null, "at home an odd weight is just a weight");
});

test("a goal lift the week does not carry reads untrained in a recovery week too", () => {
  plan([slot("Back Squat")]);
  weekly(77, 27, () => [150, 5]);
  goal(400);
  assert.equal(liftStrength(LIFT).goal.state, "untrained");
  db.prepare(
    `INSERT INTO recovery_cycles (status, effective_on, recheck_on, exit_on, overlay_json) VALUES ('active', ?, ?, ?, '{}')`
  ).run(isoDaysAgo(3), isoDaysAgo(-3), isoDaysAgo(-4));
  const read = liftStrength(LIFT);
  assert.deepEqual([read.why, read.goal.state], ["off_plan", "untrained"]);
});

test("only back at an old best is flat, and said as back; still under it is on the way back", () => {
  plan([slot(LIFT)]);
  goal(400);
  // Strong a while ago, down, and up again inside the twelve weeks the goal is read over.
  weekly(133, 91, () => [150, 5]);
  weekly(84, 42, () => [120, 5]);
  weekly(35, 0, () => [150, 5]);
  let read = liftStrength(LIFT);
  assert.equal(read.direction, "rising");
  assert.deepEqual([read.goal.state, read.goal.pace_lb_wk], ["flat", null]);
  assert.match(words(read).direction, /^Back (at|to) your \w+( \d{4})? best$/);
  assert.equal(violatesReadingGrammar(words(read).direction), null);

  db.exec("DELETE FROM logged_sets WHERE session_id IN (SELECT id FROM sessions WHERE date > date('now', '-41 days'))");
  weekly(35, 0, () => [135, 5]);
  read = liftStrength(LIFT);
  assert.notEqual(read.goal.state, "moving");
  assert.match(words(read).direction, /on the way back|toward your/i);
  assert.doesNotMatch(words(read).direction, /^Back (at|to) your/);

  db.exec("DELETE FROM logged_sets WHERE session_id IN (SELECT id FROM sessions WHERE date > date('now', '-41 days'))");
  weekly(35, 0, () => [160, 5]);
  assert.equal(liftStrength(LIFT).goal.state, "moving", "past the old best it is progress");
});

test("fewer pounds for more reps is neither a gain nor a slide inside the guesswork", () => {
  for (const [then, now] of [
    [
      [145, 8],
      [130, 12],
    ],
    [
      [145, 8, { rir: 2 }],
      [130, 12, { rir: 1 }],
    ],
    [
      [100, 5],
      [95, 9],
    ],
  ]) {
    db.exec("DELETE FROM logged_sets");
    weekly(70, 21, () => then);
    weekly(14, 0, () => now);
    const read = liftStrength(LIFT);
    assert.equal(read.direction, "holding", JSON.stringify([then, now, read.change]));
    assert.equal(read.change.pct, 0, "inside the band there is no difference to print");
  }
  db.exec("DELETE FROM logged_sets");
  weekly(70, 21, () => [145, 8]);
  weekly(14, 0, () => [105, 12]);
  assert.equal(liftStrength(LIFT).direction, "falling", "far past the band it is one");
});

test("a lighter week of a new variant and far-from-the-limit work holds the lift, it never backs it off", () => {
  const week = (note) => {
    plan([slot(LIFT, note), slot("Barbell Row")]);
    db.prepare("UPDATE plan_items SET prescribed_at = ?").run(isoDaysAgo(120));
  };
  week(null);
  const row = (day, weight, reps, rir) =>
    repo.logSetByName({ exercise: "Barbell Row", weight, reps, rir, date: isoDaysAgo(day) });
  for (let day = 70; day >= 21; day -= 7) {
    const step = 5 * Math.floor((70 - day) / 14);
    log(day, 130 + step, 6, { rir: 2 });
    row(day, 110 + step, 6, 2);
  }
  week("paused");
  for (const day of [14, 7, 2]) {
    log(day, 125, 6, { rir: 2 });
    row(day, 105, 6, 4);
  }
  const lifts = repo.getProgramState().lifts;
  for (const name of [LIFT, "Barbell Row"]) {
    const lift = lifts.find((one) => one.exercise === name);
    assert.notEqual(lift.status, "regressing", name);
    assert.notEqual(lift.suggested_action, "deload", name);
    assert.notEqual(nextPrescription(name, null, { day_number: 1 }).action, "deload", name);
  }
});

test("the tile's short direction is the direction when it fits a line, and never longer than one", () => {
  const today = isoDaysAgo(0);
  const base = { exercise: "Back Squat", scale: "load", variant_key: "squat|", now: null, best: null, points: [] };
  for (const why of ["recovery_week", "layoff", "variant_changed", "away_equipment", "off_plan", "deliberately_light", "too_few"])
    for (const exercise of ["Back Squat", "Bench Press", "Deadlift", "Row"]) {
      const said = strengthWords({ ...base, exercise, why, direction: null }, today);
      assert.ok(said.short.length > 0 && said.short.length <= 26, said.short);
      if (said.direction.length <= 26) assert.equal(said.short, said.direction);
    }
});

// Light work never lowers the number; weight and reps actually done can raise it.
const recoveryWeek = (from, to) =>
  db
    .prepare(
      `INSERT INTO recovery_cycles (status, effective_on, recheck_on, exit_on, overlay_json) VALUES ('active', ?, ?, ?, '{}')`
    )
    .run(isoDaysAgo(from), isoDaysAgo(to), isoDaysAgo(to));

test("a light day whose reps as done pass the number raises it, with no reserve credited", () => {
  log(11, 135, 10, { rir: 2 });
  log(7, 155, 10, { rir: 4 });
  log(7, 155, 10, { rir: 4 });
  const read = liftStrength(LIFT);
  const last = read.points.at(-1);
  assert.deepEqual([last.counts, last.excluded, last.est, last.rir], [true, null, 206.7, 4]);
  assert.deepEqual([read.now.est, read.now.date, read.now.exposures], [197.9, isoDaysAgo(7), 2]);
  assert.equal(read.best_recent.est, 206.7);
  assert.equal(read.exposures_28d, 2);
  assert.notEqual(read.why, "deliberately_light");
});

test("a light day under the number on its reps as done stays out, and one level with it counts", () => {
  log(14, 150, 5, { rir: 0 });
  log(10, 140, 5, { rir: 5 });
  let read = liftStrength(LIFT);
  assert.deepEqual([read.points.at(-1).excluded, read.now.est], ["eased", 175]);
  log(6, 150, 5, { rir: 4 });
  read = liftStrength(LIFT);
  assert.deepEqual([read.points.at(-1).counts, read.points.at(-1).est, read.now.est], [true, 175, 175]);
});

test("a recovery week's day counts on its reps as done too, rated or not, and never under the number", () => {
  log(20, 150, 5, { rir: 1 });
  recoveryWeek(12, -2);
  log(10, 160, 5);
  log(8, 170, 5, { rir: 4 });
  log(6, 100, 5);
  const read = liftStrength(LIFT);
  assert.deepEqual(
    read.points.slice(1).map((point) => [point.counts, point.excluded, point.est]),
    [
      [true, null, 186.7],
      [true, null, 198.3],
      [false, "recovery_week", 116.7],
    ]
  );
  assert.equal(read.now.est, 186.7);
  assert.equal(read.why, "recovery_week", "the week is still running");
});

test("a light set is a new best, and proves a goal, only on its reps as done", () => {
  log(14, 135, 8, { rir: 0 });
  assert.equal(isNewBest(log(10, 135, 8, { rir: 4 }).id), false);
  assert.deepEqual(newBestDays(liftStrength(LIFT)), []);
  assert.equal(isNewBest(log(6, 155, 8, { rir: 4 }).id), true);
  assert.deepEqual(newBestDays(liftStrength(LIFT)), [isoDaysAgo(6)]);
  const point = { weight: 135, reps: 10, est: 189, band: 13, excluded: "eased" };
  const best = { target_est_1rm: 185, target_kind: "return_to_personal_best" };
  assert.equal(provesTarget(point, best), false);
  assert.equal(provesTarget({ ...point, excluded: null }, best), true);
});
