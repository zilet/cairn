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
  const dir = mkdtempSync(join(tmpdir(), "cairn-two-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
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

  const compared = [];
  const running = new Set();
  let now = Date.parse("2026-11-18T18:00:00Z");
  for (const [kind, save] of [["nothing yet", null], ...Object.entries(saves)]) {
    t.mock.timers.setTime((now += 60_000));
    const date = runWithTimeZone(ZONE, () => localDateISO());
    const paths = [
      ...readsOf(date),
      `/program-state?date=${date}`,
      `/strength-capability?date=${date}`,
      `/daily-session/decision?date=${date}`,
      `/nutrition/day?date=${date}`,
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
});
