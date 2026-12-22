// Today prepared ahead of the open (src/today-prepare.ts), and the day-read check a set still
// owes when its answer is sent (owingDayReadChecks). Held by COUNT on nine months of real use
// (test/_realSize.js): how many reads, and how many SELECTs, an open pays after a save.
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { serve, ZONE } from "./_rememberedWalk.js";
import { buildRealSize, NOW } from "./_realSize.js";
import { db } from "./_seed.js";
import { runWithBrainSnapshot } from "../dist/brain/snapshot.js";
import { readTrackingActive, statementReadStats } from "../dist/readTracking.js";
import { recordClientTimeZone } from "../dist/repo/client-tz.js";
import { getCoachContext, getCoachingFocus, resetCoachContextMemo } from "../dist/repo/coach.js";
import { morningBrakes } from "../dist/repo/push-offer.js";
import { todayStones } from "../dist/domain/today/today-stones.js";
import { decideDailySession } from "../dist/repo/daily-decision.js";
import { dayPlanningSignalState, dayRead, recentDayReads } from "../dist/repo/day-read.js";
import { getCachedDayRead } from "../dist/repo/day-read-cache.js";
import { owedDayReadChecks, owingDayReadChecks, settleDayReadChecks } from "../dist/repo/day-read-owed.js";
import { selectAdaptivePlanDay, selectedPlanDayForDate } from "../dist/repo/plan-selection.js";
import { logSetByName } from "../dist/repo/sessions.js";
import { localDateISO } from "../dist/repo/shared.js";
import { resetTrainingDataCache } from "../dist/repo/training-cache.js";
import { resetResponseMemo } from "../dist/routes/response-memo.js";
import { prepareToday, resetTodayPreparation } from "../dist/today-prepare.js";
import { runWithTimeZone } from "../dist/tz.js";

afterEach(() => {
  resetTodayPreparation();
  mock.timers.reset();
});

async function athlete(t) {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  buildRealSize();
  recordClientTimeZone(ZONE);
  const app = await serve(t, { settles: false });
  const date = runWithTimeZone(ZONE, () => localDateISO());
  const open = async () => {
    resetResponseMemo();
    const asked = statementReadStats().asked;
    const computes = {};
    for (const path of [`/today-read?date=${date}`, `/daily-session/preview?date=${date}`, `/today?date=${date}`]) {
      await app.get(path);
      for (const [key, n] of Object.entries(app.stats.last.computes)) computes[key] = (computes[key] ?? 0) + n;
    }
    return { computes, reads: Object.values(computes).reduce((sum, n) => sum + n, 0), asked: statementReadStats().asked - asked };
  };
  return { app, date, open };
}

test("an open after a save reads little again, and next to nothing once Today was prepared", { timeout: 60_000 }, async (t) => {
  if (!readTrackingActive()) return t.skip("this Node cannot say which tables a statement reads");
  const { app, date, open } = await athlete(t);
  const saves = {
    "a check-in": (i) => app.send("POST", "/checkins", { date, energy: 3 + (i % 2), sleep_feel: 4 }),
    "a set": (i) => app.send("POST", "/sets", { date, exercise: "Face Pull", weight: 35, reps: 12 + i, rir: 2 }),
  };
  const cold = await open();
  for (const save of Object.values(saves)) {
    await save(0); // the first of the day changes the most (the day is now trained); the next is typical
    await open();
  }
  const cost = {};
  for (const [name, save] of Object.entries(saves)) {
    await save(1);
    cost[name] = await open();
    await save(2);
    resetTodayPreparation();
    await prepareToday();
    cost[`${name}, prepared`] = await open();
  }
  const seen = JSON.stringify({ cold: cold.reads, ...Object.fromEntries(Object.entries(cost).map(([k, c]) => [k, [c.reads, c.asked]])) });
  if (process.env.TOP) console.error(seen, JSON.stringify(cost["a set"].computes));
  assert.deepEqual(
    Object.entries(CEILING).filter(([name, [reads, asked]]) => cost[name].reads > reads || cost[name].asked > asked),
    [],
    `[reads computed, SELECTs asked again] per open: ${seen}`
  );
  for (const name of ["a check-in, prepared", "a set, prepared"])
    for (const read of ["program_state", "plan_day_progression", "coaching_focus", "harm_evidence", "weekly_run_plan"])
      assert.equal(cost[name].computes[read] ?? 0, 0, `${read} was read again by an open that found ${name}`);
});

// [reads computed, SELECTs asked again]. Measured on this data, plus a little room; cold, the same
// open computes about a thousand reads.
const CEILING = {
  "a check-in": [10, 10],
  "a check-in, prepared": [6, 5],
  "a set": [14, 1100],
  // 65 since 2026-12-22: next week is planned off this week's log, so its kept agenda asks again
  // whether a set changed anything it read. Asked, not recomputed.
  "a set, prepared": [8, 75],
};

test("preparing Today writes nothing, does nothing twice, and stops for a newer round", { timeout: 60_000 }, async (t) => {
  await athlete(t);
  const rows = () => db.prepare(`SELECT total_changes() AS n`).get().n;
  await prepareToday(); // the first read of anything may install its counters
  resetTodayPreparation();
  resetTrainingDataCache();
  const before = rows();
  let steps = 0;
  await prepareToday(() => steps++);
  assert.ok(steps > 20, `cut into steps (${steps})`);
  assert.equal(rows(), before, "nothing was stamped, recorded or drained");
  steps = 0;
  await prepareToday(() => steps++);
  assert.equal(steps, 0, "nothing moved, so there was nothing to do");
  resetTodayPreparation();
  const running = prepareToday(() => steps++);
  resetTodayPreparation(); // what a newer round does to one still running
  await running;
  assert.ok(steps <= 2, `the older round gave way (${steps} steps)`);
});

test("the conductor alone says what the whole coach context says", async (t) => {
  await athlete(t);
  const { push, ...alone } = runWithBrainSnapshot(() => getCoachingFocus());
  resetCoachContextMemo();
  assert.deepEqual(JSON.parse(JSON.stringify(alone)), JSON.parse(JSON.stringify(getCoachContext().coaching_focus)));
});

test("a set is answered before the day read is checked, and nobody meets the read it would retire", { timeout: 60_000 }, async (t) => {
  const { app, date, open } = await athlete(t);
  const row = () => db.prepare(`SELECT signals FROM day_reads WHERE date = ?`).get(date)?.signals ?? null;
  const set = (reps) => app.send("POST", "/sets", { date, exercise: "Back Squat", weight: 185, reps, rir: 2 });
  await open();
  assert.ok(getCachedDayRead(date), "the open left today's read behind");
  const written = row();
  await set(6);
  assert.equal(owedDayReadChecks(), 1);
  assert.equal(row(), written, "not looked at yet");
  assert.equal(getCachedDayRead(date), null, "the day is trained now: whoever looks finds that read retired");
  assert.equal(owedDayReadChecks(), 0);

  await open();
  await set(7);
  assert.equal(settleDayReadChecks(), true, "the server settles it after the answer, too");
  assert.equal(settleDayReadChecks(), false);
});

test("a check left owing by a dropped connection is settled by whoever reads the day next", { timeout: 60_000 }, async (t) => {
  const { date, open } = await athlete(t);
  const stands = () => {
    const row = db.prepare(`SELECT json_extract(signals, '$._day_read_meta.stale') AS stale FROM day_reads WHERE date = ?`).get(date);
    return !!row && !row.stale;
  };
  const tomorrow = runWithTimeZone(ZONE, () => localDateISO(new Date(Date.now() + 86_400_000)));
  // No server around these: a scheduler tick, a chat turn, a script.
  const readers = {
    "the last few reads": () => recentDayReads(tomorrow),
    "the plan day": () => selectAdaptivePlanDay(date),
    "the cached read": () => getCachedDayRead(date),
    "a job opening its scope": () => runWithBrainSnapshot(() => null),
  };
  for (const [name, read] of Object.entries(readers)) {
    db.exec("SAVEPOINT one_reader");
    await open();
    assert.ok(stands(), "the open left today's read behind");
    runWithTimeZone(ZONE, () => {
      owingDayReadChecks(() => logSetByName({ date, exercise: "Back Squat", weight: 185, reps: 6, rir: 2 }));
      assert.equal(owedDayReadChecks(), 1);
      assert.ok(stands(), "the answer went out (or nowhere) before anybody looked");
      read();
    });
    assert.equal(owedDayReadChecks(), 0, `${name} settled it`);
    assert.equal(stands(), false, `${name} never met the read that set retired`);
    db.exec("ROLLBACK TO one_reader");
    db.exec("RELEASE one_reader");
  }
});

test("the plan day of a set already logged is asked for with nothing left owing", async (t) => {
  const { date } = await athlete(t);
  runWithTimeZone(ZONE, () => {
    owingDayReadChecks(() => logSetByName({ date, exercise: "Back Squat", weight: 185, reps: 6, rir: 2, day_number: 3 }));
    assert.equal(owedDayReadChecks(), 1);
    assert.equal(selectedPlanDayForDate(date)?.source, "existing-session"); // the branch that reads no day read
  });
  assert.equal(owedDayReadChecks(), 0);
});

test("the day's signal state is one state, whoever asks for it first", async (t) => {
  const { app, date } = await athlete(t);
  await app.send("POST", "/activities", { date, type: "resort_skiing", duration_min: 240 });
  await app.send("POST", "/sets", { date, exercise: "Back Squat", weight: 185, reps: 6, rir: 2 });
  const askers = {
    "nobody else": () => null,
    "the day read": () => dayRead(date),
    "the daily decision": () => decideDailySession(date),
    "the coach context": () => getCoachContext(),
    "the stones": () => todayStones(date),
    "the push offer": () => morningBrakes(date),
  };
  const states = {};
  runWithTimeZone(ZONE, () => {
    for (const [name, ask] of Object.entries(askers)) {
      resetCoachContextMemo();
      resetTrainingDataCache();
      states[name] = runWithBrainSnapshot(() => {
        ask();
        return JSON.parse(JSON.stringify(dayPlanningSignalState(date)));
      });
    }
  });
  const alone = states["nobody else"];
  assert.ok(
    alone.dimensions.training_load_tolerance.evidence.some((item) => item.field === "completed_today"),
    "a ski day with lifting in it is work done"
  );
  for (const [name, state] of Object.entries(states)) assert.deepEqual(state, alone, `${name} asked first`);
});
