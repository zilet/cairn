// Two processes, one database. rememberedReads*.test.js recompute each kept value inside the
// process that kept it, so a value nobody asks to recompute, or a cache of its own that the
// audit does not know, goes unseen there: equipment changed in Settings left program state,
// strength capability and today's decision on the old answer until the next set. Here the
// process that has lived through every save is compared with one that has just started.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { db } from "./_seed.js";
import { answers, readsOf, serve, ZONE } from "./_rememberedWalk.js";
import { seedDemo } from "../dist/demoSeed.js";
import { removeFoodEntry } from "../dist/domain/nutrition/food-removal.js";
import { moveTraining } from "../dist/domain/training/lift-move.js";
import { recordStatedEquipment } from "../dist/domain/training/stated-equipment.js";
import { learnFoodCare } from "../dist/repo/food-care-learn.js";
import { learnFoodTaste } from "../dist/repo/food-taste.js";
import { getEquipmentProfile } from "../dist/repo/equipment.js";
import { localDateISO } from "../dist/repo/shared.js";
import { runWithTimeZone } from "../dist/tz.js";

const AT_ONCE = 4;
const FRESH = fileURLToPath(new URL("./_freshReads.mjs", import.meta.url));

/** What a Cairn started now answers about the copy at `file`. */
async function freshAnswers(file, ask) {
  const out = `${file}.json`;
  const env = { ...process.env, DB_PATH: file, DATA_DIR: `${file}.data` };
  delete env.NODE_TEST_CONTEXT; // it is not a test, it is another server
  mkdirSync(env.DATA_DIR);
  const child = spawn(process.execPath, [FRESH, JSON.stringify({ ...ask, out })], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let said = "";
  child.stderr.on("data", (chunk) => (said += chunk));
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, 0, said.slice(-800));
  return JSON.parse(readFileSync(out, "utf8"));
}

test("a Cairn that lived through every kind of save answers what one started now answers", {
  timeout: 60_000,
}, async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-18T18:00:00Z") });
  seedDemo();
  const app = await serve(t);
  const lift = db
    .prepare(
      `SELECT e.name AS name FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id ORDER BY pi.id LIMIT 1`
    )
    .get().name;
  const yes = (result) => assert.equal(result.ok, true, JSON.stringify(result));
  const equipment = (words) => () => app.send("PUT", "/program/equipment", { equipment: words });
  const saves = {
    "their equipment in Settings": equipment("bodyweight only, no weights at all"),
    "a full gym": equipment("full commercial gym: barbell, rack, cables, machines"),
    "a set": (d) => app.send("POST", "/sets", { date: d, exercise: lift, weight: 135, reps: 8, rir: 2 }),
    "a check-in": (d) => app.send("POST", "/checkins", { date: d, energy: 2, sleep_feel: 2 }),
    "a meal": (d) =>
      app.send("POST", "/food-notes", {
        date: d,
        kind: "meal",
        raw: "",
        parsed: { meal: "lunch", kcal: 640, protein_g: 45 },
      }),
    "a food taken off": () =>
      removeFoodEntry(db.prepare(`SELECT MAX(id) AS id FROM food_notes`).get().id, "delete that"),
    "their equipment said in chat": (d) => {
      const said = "I only have dumbbells and a bench from now on.";
      yes(recordStatedEquipment({ equipment: "dumbbells and a bench", message: said, today: d }));
      assert.match(getEquipmentProfile().equipment, /dumbbells/);
    },
    "a trip": (d) =>
      app.send("POST", "/context-events", { kind: "trip", title: "Work trip", start_date: d, end_date: d }),
    "a day of lifting moved": (d) => yes(moveTraining({ what: lift, to: 6, today: d })),
    "a run": (d) => app.send("POST", "/activities", { date: d, type: "run", duration_min: 40, distance_km: 7 }),
    "a food they leave out": () => learnFoodTaste("I don't eat salmon any more."),
    "a protein number of their own": () => learnFoodCare("Set my protein to 140 g a day."),
    "a weigh-in": (d) => app.send("POST", "/bodyweight", { date: d, weight_lb: 179.4 }),
  };

  await livedAgainstFresh(t, app, [["nothing yet", null], ...Object.entries(saves)], {
    from: "2026-11-18T18:00:00Z",
    also: (date) => [`/strength-capability?date=${date}`, `/nutrition/day?date=${date}`],
  });
});

/**
 * Make each save, and after it ask the Cairn that made them all and one started now on a copy
 * of the same rows: every answer must be the same bytes.
 */
async function livedAgainstFresh(t, app, steps, { from, minutes = 1, also = () => [] }) {
  const dir = mkdtempSync(join(tmpdir(), "cairn-two-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const compared = [];
  const running = new Set();
  let now = Date.parse(from);
  for (const [kind, save] of steps) {
    t.mock.timers.setTime((now += minutes * 60_000));
    const date = runWithTimeZone(ZONE, () => localDateISO());
    const paths = [
      ...readsOf(date),
      `/program-state?date=${date}`,
      `/daily-session/decision?date=${date}`,
      ...also(date),
    ];
    if (save) await runWithTimeZone(ZONE, () => save(date));
    // Copied before the screen is read: an open leaves marks of its own.
    db.prepare(`PRAGMA wal_checkpoint(TRUNCATE)`).get();
    const file = join(dir, `${compared.length}.db`);
    copyFileSync(process.env.DB_PATH, file);
    const lived = await answers(app, date, paths);
    if (running.size >= AT_ONCE) await Promise.race(running);
    const fresh = freshAnswers(file, { now, date, paths });
    const done = fresh.catch(() => {}).then(() => running.delete(done));
    running.add(done);
    compared.push({ kind, lived, fresh });
  }
  for (const { kind, lived, fresh } of compared) {
    const from = await fresh;
    for (const path of Object.keys(lived)) assert.equal(lived[path], from[path], `${path} after ${kind}`);
  }
}

/** The same numbers every run, and a shuffle made of them. */
function shuffled(list, seed) {
  const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  return list
    .map((item) => [next(), item])
    .sort((a, b) => a[0] - b[0])
    .map(([, item]) => item);
}

// The orders the day's saves are walked in. `TWO_PROCESSES_SEEDS=1-60` (or `3,28`) sweeps others.
// 28 opens a run-down day twice in one clock hour after a run, when the floor kept replacing itself.
const SEEDS = (process.env.TWO_PROCESSES_SEEDS || "28,53").split(",").flatMap((part) => {
  const [first, last = first] = part.split("-").map(Number);
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
});
assert.ok(SEEDS.length && SEEDS.every(Number.isInteger), "TWO_PROCESSES_SEEDS names no seed");

for (const seed of SEEDS)
  test(`a day of saves, corrections and requests that fail leaves no answer a restart would change (order ${seed})`, {
    timeout: 60_000,
  }, (t) => aDayOfSaves(t, seed));

async function aDayOfSaves(t, seed) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-19T13:00:00Z") });
  seedDemo();
  const app = await serve(t);
  const lifts = db
    .prepare(`SELECT DISTINCT e.name AS name FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id LIMIT 4`)
    .all()
    .map((row) => row.name);
  const newest = (table) => db.prepare(`SELECT MAX(id) AS id FROM ${table}`).get().id;
  const refused = (method, path, body) => async () => {
    const { status } = await app.request(method, path, body);
    assert.ok(status >= 400, `${method} ${path} was meant to fail and answered ${status}`);
  };
  const set = (exercise, weight, reps) => (d) => app.send("POST", "/sets", { date: d, exercise, weight, reps, rir: 2 });
  const activity = (body) => (d) => app.send("POST", "/activities", { date: d, ...body });
  // Work done, a night that arrives late, an open, and then a request that changes nothing: what
  // is still remembered then decides which read asks for the day's signals first, and the first
  // to ask used to decide whether the day counted as done.
  const known = [
    ["a good check-in", (d) => app.send("POST", "/checkins", { date: d, energy: 5, sleep_feel: 4 })],
    ["a day on skis", activity({ type: "resort_skiing", duration_min: 240 })],
    ["a training block", () => app.send("POST", "/program/blocks/ensure", {})],
    [
      "a night from their phone",
      (d) =>
        app.send("POST", "/health-metrics", {
          date: d,
          source: "apple_health",
          sleep_min: 300,
          hrv_ms: 30,
          resting_hr: 66,
          steps: 3000,
        }),
    ],
    ["an activity that is not there taken off", refused("DELETE", "/activities/undefined")],
  ];
  const rest = shuffled(
    [
      ["a low check-in", (d) => app.send("POST", "/checkins", { date: d, energy: 2, sleep_feel: 2, soreness: 4 })],
      ["a set", set(lifts[0], 135, 8)],
      ["another lift", set(lifts[1], 95, 10)],
      [
        "the session finished",
        (d) => {
          const session = db.prepare(`SELECT id FROM sessions WHERE date = ?`).get(d);
          return session && app.send("POST", `/sessions/${session.id}/finish`, { soreness: 4, performance: 2 });
        },
      ],
      ["a set corrected", () => app.send("PUT", `/sets/${newest("logged_sets")}`, { reps: 11, weight: 140 })],
      ["a set taken off", () => app.send("DELETE", `/sets/${newest("logged_sets")}`)],
      ["a run", activity({ type: "run", duration_min: 40, distance_km: 7 })],
      ["the last activity called hard", () => app.send("PUT", `/activities/${newest("activities")}/effort`, { rpe: 9 })],
      ["the last activity taken off", () => app.send("DELETE", `/activities/${newest("activities")}`)],
      ["a set of nothing", refused("POST", "/sets", { reps: 5 })],
      ["a weigh-in", (d) => app.send("POST", "/bodyweight", { date: d, weight_lb: 183.9 })],
    ],
    seed
  );
  await livedAgainstFresh(t, app, [...known, ...rest], {
    from: "2026-11-19T13:00:00Z",
    minutes: 45,
    also: (date) => [`/week-ahead?date=${date}`],
  });
}
