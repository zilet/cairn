// The heavy reads on nine months of real use (test/_realSize.js), held by statement COUNT:
// a time budget drifts with the machine, and demo-sized data hides a read that costs a
// statement per past day, per session or per set until somebody's own log is that long.
// Over a ceiling? Look for the statement that repeats: `TOP=20` prints them.
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { runWithBrainSnapshot } from "../dist/brain/snapshot.js";
import { previewAdaptiveDailySessionUseCase } from "../dist/domain/training/adaptive-session-use-case.js";
import { dayRead } from "../dist/repo/day-read.js";
import { getProgramState } from "../dist/repo/program-state.js";
import { localDateISO } from "../dist/repo/shared.js";
import { resetTrainingDataCache } from "../dist/repo/training-cache.js";
import { buildRealSize, countStatements, NOW } from "./_realSize.js";
import { db, repo } from "./_seed.js";

afterEach(() => mock.timers.reset());

// Measured on this data, plus about a tenth.
const CEILING = {
  "program state": 670,
  "program state, no request around it": 1250,
  "day read": 2220,
  preview: 1070,
  "preview again": 780,
  "a set logged": 25,
  "program state after the set": 450,
};

test("nine months of data cost the reads what they should", () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  buildRealSize();
  const date = localDateISO();
  const counts = {};
  const read = (name, fn) => {
    const tally = new Map();
    const { value, count } = countStatements(fn, tally);
    counts[name] = count;
    if (process.env.TOP)
      for (const [sql, n] of [...tally].sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.TOP)))
        console.error(name, n, sql.replace(/\s+/g, " ").slice(0, 160));
    return value;
  };
  const inRequest = (fn) => () => runWithBrainSnapshot(fn);
  const state = read(
    "program state",
    inRequest(() => getProgramState(date))
  );
  resetTrainingDataCache();
  read("program state, no request around it", () => getProgramState(date));
  resetTrainingDataCache();
  read(
    "day read",
    inRequest(() => dayRead(date))
  );
  read(
    "preview",
    inRequest(() => previewAdaptiveDailySessionUseCase({ date }))
  );
  read(
    "preview again",
    inRequest(() => previewAdaptiveDailySessionUseCase({ date }))
  );
  read("a set logged", () => repo.logSetByName({ exercise: "Back Squat", weight: 205, reps: 6, date, day_number: 3 }));
  read(
    "program state after the set",
    inRequest(() => getProgramState(date))
  );

  // The data has to reach the reads that once cost a day's whole state per past day.
  assert.ok(state.lifts.length >= 25);
  assert.ok(db.prepare(`SELECT COUNT(*) AS n FROM checkins WHERE energy <= 2`).get().n >= 10);
  assert.ok(db.prepare(`SELECT 1 FROM brain_decisions WHERE domain = 'recovery' AND status = 'rejected'`).get());
  assert.deepEqual(
    Object.entries(counts).filter(([name, count]) => count > CEILING[name]),
    [],
    `statements per read: ${JSON.stringify(counts)}`
  );
});
