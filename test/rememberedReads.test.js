// Reads kept ACROSS WRITES (src/repo/request-memo.ts, src/readTracking.ts): after a save,
// only what was read from the tables it wrote is read again. The promise is that nobody can
// tell. So a seeded athlete is walked over several days and through every ordinary kind of
// save, and after each one the Today screen's reads are asked twice — once as the app
// answers them, once from nothing — and must come back byte for byte the same. Every single
// remembered value served on the way is also recomputed on the spot and compared.
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { db } from "./_seed.js";
import { api } from "../dist/api.js";
import { seedDemo } from "../dist/demoSeed.js";
import { runWithBrainSnapshot } from "../dist/brain/snapshot.js";
import { readTrackingActive, recordReads, recordedTables } from "../dist/readTracking.js";
import { resetResponseMemo } from "../dist/routes/response-memo.js";
import { activeRequestMemoStats, auditRememberedReads, copyFlat, requestMemo } from "../dist/repo/request-memo.js";
import { keptRead } from "../dist/repo/kept-read.js";
import { calendarDay, localDateISO, readsStillHold, sameUntil } from "../dist/repo/shared.js";
import { resetTrainingDataCache } from "../dist/repo/training-cache.js";
import { runWithTimeZone } from "../dist/tz.js";

const ZONE = "America/Chicago";

async function serve(t) {
  const stats = { last: null };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) =>
    runWithBrainSnapshot(() =>
      runWithTimeZone(req.get("X-Cairn-TZ"), () => {
        const end = res.end;
        res.end = function (...args) {
          stats.last = activeRequestMemoStats();
          return end.apply(this, args);
        };
        next();
      })
    )
  );
  app.use("/api", api);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const ask = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", "X-Cairn-TZ": ZONE },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    assert.ok(res.status < 400, `${method} ${path} answered ${res.status}: ${text.slice(0, 200)}`);
    return text;
  };
  return { get: (path) => ask("GET", path), send: ask, stats };
}

const readsOf = (date) => [
  `/today?date=${date}&surface=today`,
  `/today-read?date=${date}`,
  `/training-agenda?date=${date}`,
  `/week-training-load?date=${date}`,
];

const answers = async (app, date) => {
  const out = {};
  for (const path of readsOf(date)) {
    resetResponseMemo(); // the response memo would answer before the reads under test
    // (A CLI's version arrives from a probe that finishes when it finishes.)
    out[path] = (await app.get(path)).replace(/"version":(null|"[^"]*")/g, '"version":null');
  }
  return out;
};

test("after every kind of save, on several days, Today answers what a read from nothing answers", { timeout: 120_000 }, async (t) => {
  if (!readTrackingActive()) return t.skip("this Node cannot say which tables a statement reads");
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-18T18:00:00Z") });
  seedDemo();
  const app = await serve(t);
  const lift = db
    .prepare(`SELECT e.name AS name FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id ORDER BY pi.id LIMIT 1`)
    .get().name;

  const differed = new Set();
  let served = 0;
  auditRememberedReads((key, kept, recompute) => {
    served++;
    try {
      assert.deepStrictEqual(kept, recompute());
    } catch {
      differed.add(key);
    }
  });
  t.after(() => auditRememberedReads(null));

  let setId = null;
  const saves = {
    "a check-in": (d) => app.send("POST", "/checkins", { date: d, energy: 2, sleep_feel: 3 }),
    "a meal": (d) =>
      app.send("POST", "/food-notes", { date: d, kind: "meal", raw: "", parsed: { meal: "lunch", kcal: 640, protein_g: 45 } }),
    "a weigh-in": (d) => app.send("POST", "/bodyweight", { date: d, weight_lb: 179.4 }),
    "a set": async (d) => {
      const body = JSON.parse(await app.send("POST", "/sets", { date: d, exercise: lift, weight: 135, reps: 8, rir: 2 }));
      setId = body.id ?? body.set?.id;
    },
    "a corrected set": () => app.send("PUT", `/sets/${setId}`, { reps: 9 }),
    "a deleted set": () => app.send("DELETE", `/sets/${setId}`),
    "a run": (d) => app.send("POST", "/activities", { date: d, type: "run", duration_min: 40, distance_km: 7 }),
    "a new goal weight": () => app.send("PUT", "/profile", { goal_weight_lb: 171 }),
    "a rewritten target": () => {
      db.prepare(`UPDATE plan_items SET target_weight = target_weight + 5 WHERE target_weight > 0`).run();
    },
    "a save taken back": (d) => {
      db.exec("SAVEPOINT taken_back");
      db.prepare(`INSERT INTO checkins (date, energy) VALUES (?, 1)`).run(d);
      db.exec("ROLLBACK TO taken_back");
      db.exec("RELEASE taken_back");
    },
  };

  const wednesday = "2026-11-18T18:00:00Z";
  const plan = [
    [wednesday, Object.keys(saves)],
    ["2026-11-19T12:30:00Z", ["a check-in", "a set", "a deleted set"]], // the next morning
    ["2026-11-22T22:00:00Z", ["a run", "a meal"]], // Sunday
    ["2026-11-23T05:59:00Z", ["a check-in"]], // one minute to Monday, his time
    ["2026-11-23T06:01:00Z", ["a weigh-in"]], // and Monday
  ];
  for (const [instant, kinds] of plan) {
    t.mock.timers.setTime(new Date(instant).getTime());
    const date = runWithTimeZone(ZONE, () => localDateISO());
    // The clock alone moved: what was remembered yesterday must know it.
    for (const kind of ["the day itself", ...kinds]) {
      if (kind !== "the day itself") await saves[kind](date);
      // An open leaves marks (what it showed, the day's read): both start from the same rows.
      db.exec("SAVEPOINT before_open");
      const kept = await answers(app, date);
      db.exec("ROLLBACK TO before_open");
      db.exec("RELEASE before_open");
      auditRememberedReads(null);
      resetTrainingDataCache();
      const fresh = await answers(app, date);
      auditRememberedReads((key, value, recompute) => {
        served++;
        try {
          assert.deepStrictEqual(value, recompute());
        } catch {
          differed.add(key);
        }
      });
      for (const path of Object.keys(fresh)) {
        if (kept[path] === fresh[path]) continue;
        assert.deepEqual(JSON.parse(kept[path]), JSON.parse(fresh[path]), `${path} at ${instant}, after ${kind}`);
        assert.fail(`${path} at ${instant}, after ${kind}: the same facts in another order`);
      }
      assert.deepEqual([...differed], [], `remembered values that no longer hold at ${instant}, after ${kind}`);
    }
  }
  assert.ok(served > 1000, `the walk leaned on remembered reads (${served} served)`);
});

test("a Today open reads each plan day's progression once, and a check-in never reads the lift history again", { timeout: 60_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-18T18:00:00Z") });
  seedDemo();
  resetTrainingDataCache();
  const app = await serve(t);
  const today = "/today?date=2026-11-18&surface=today";
  const planDays = db.prepare(`SELECT COUNT(*) AS n FROM plan_days`).get().n;
  const computes = async () => {
    resetResponseMemo();
    await app.get(today);
    return app.stats.last.computes;
  };

  // The day's first open files the synced lift into its session, a write the plan must hear.
  await computes();
  resetTrainingDataCache();
  const cold = await computes();
  assert.equal(cold.plan_day_progression, planDays, `one progression pass for each of ${planDays} plan days`);
  assert.ok(cold.program_state <= 2, `program state is read whole and inside its own pass, not ${cold.program_state} times`);

  if (!readTrackingActive()) return;
  await app.send("POST", "/food-notes", { date: "2026-11-18", kind: "note", raw: "", parsed: { kcal: 90 } });
  await computes();
  await app.send("POST", "/checkins", { date: "2026-11-18", energy: 3 });
  const after = await computes();
  for (const read of ["grade_reps_lift", "progress", "strength_capability", "weekly_tonnage", "marker_history"])
    assert.equal(after[read] ?? 0, 0, `${read} was computed again after a check-in`);
  assert.ok((after.plan_day_progression ?? 0) <= planDays);
});

test("a read is current until a table it was read from is written, whoever writes it", (t) => {
  if (!readTrackingActive()) return t.skip("this Node cannot say which tables a statement reads");
  db.exec(`CREATE TEMP TABLE rt_parent (id INTEGER PRIMARY KEY, n INTEGER);
           CREATE TEMP TABLE rt_child (id INTEGER PRIMARY KEY, parent INTEGER REFERENCES rt_parent(id) ON DELETE CASCADE);
           CREATE TEMP TABLE rt_log (n INTEGER);
           CREATE TEMP TABLE rt_other (n INTEGER);
           CREATE TEMP VIEW rt_view AS SELECT COUNT(*) AS c FROM rt_child;
           CREATE TEMP TRIGGER rt_trigger AFTER INSERT ON rt_parent BEGIN INSERT INTO rt_log VALUES (new.n); END;`);
  t.after(() => db.exec(`DROP TABLE rt_child; DROP TABLE rt_parent; DROP TABLE rt_log; DROP TABLE rt_other; DROP VIEW rt_view;`));
  const read = (sql) => recordReads(() => db.prepare(sql).get()).reads;
  const run = (sql) => db.prepare(sql).run();

  run(`INSERT INTO rt_parent VALUES (1, 1)`);
  run(`INSERT INTO rt_child VALUES (1, 1)`);
  let kept = read(`SELECT * FROM rt_parent`);
  assert.deepEqual(recordedTables(kept), ["rt_parent"]);
  run(`INSERT INTO rt_other VALUES (1)`);
  assert.equal(readsStillHold(kept), true, "another table's write leaves it standing");
  run(`UPDATE rt_parent SET n = 2 WHERE id = 99`);
  assert.equal(readsStillHold(kept), true, "so does a write that changed no row");
  run(`UPDATE rt_parent SET n = 2`);
  assert.equal(readsStillHold(kept), false, "its own does not");

  kept = read(`SELECT n FROM rt_log`);
  run(`INSERT INTO rt_parent VALUES (2, 2)`);
  assert.equal(readsStillHold(kept), false, "a trigger's write counts");

  kept = read(`SELECT c FROM rt_view`);
  run(`DELETE FROM rt_parent WHERE id = 1`);
  assert.equal(readsStillHold(kept), false, "a cascade counts, and a view names the table under it");

  kept = read(`SELECT * FROM rt_parent`);
  db.exec("SAVEPOINT rt");
  db.exec("ROLLBACK TO rt");
  db.exec("RELEASE rt");
  assert.equal(readsStillHold(kept), false, "a rollback retires everything");

  kept = read(`SELECT * FROM rt_parent`);
  db.exec(`INSERT INTO rt_other VALUES (2)`);
  assert.equal(readsStillHold(kept), false, "so does a write made through exec, which names no table");

  kept = recordReads(() => {
    try {
      db.prepare(`SELECT * FROM rt_missing`).get();
    } catch {
      return null;
    }
  }).reads;
  assert.equal(readsStillHold(kept), false, "an answer built on a failed statement is not kept");

  // A read inside a read is the outer one's too.
  kept = recordReads(() => recordReads(() => db.prepare(`SELECT * FROM rt_parent`).get()).value).reads;
  assert.deepEqual(recordedTables(kept), ["rt_parent"]);
});

test("a read that looked at the clock knows when its answer turns over", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-18T18:00:00Z") });
  if (!readTrackingActive()) return t.skip("this Node cannot say which tables a statement reads");
  const at = (iso) => t.mock.timers.setTime(new Date(iso).getTime());
  runWithTimeZone(ZONE, () => {
    const today = recordReads(() => localDateISO()).reads;
    at("2026-11-19T05:59:00Z");
    assert.equal(calendarDay(), "2026-11-18");
    assert.equal(readsStillHold(today), true, "still the same evening");
    at("2026-11-19T06:00:00Z");
    assert.equal(readsStillHold(today), false, "his midnight, not the server's");

    const aged = recordReads(() => sameUntil(Date.parse("2026-11-19T09:00:00Z"))).reads;
    assert.equal(readsStillHold(aged), true);
    at("2026-11-19T09:00:00Z");
    assert.equal(readsStillHold(aged), false);
  });
});

test("only a read listed as outliving writes does, and one in another zone is another read", () => {
  if (!readTrackingActive()) return;
  let computed = 0;
  const ask = (key, tz = ZONE) =>
    runWithTimeZone(tz, () =>
      runWithBrainSnapshot(() =>
        requestMemo(key, () => {
          computed++;
          return { today: localDateISO(), n: db.prepare(`SELECT COUNT(*) AS n FROM supplements`).get().n };
        }, copyFlat)
      )
    );
  const write = () => db.prepare(`INSERT INTO checkins (date, energy) VALUES (?, 3)`).run(localDateISO());
  ask("test:unlisted");
  write();
  ask("test:unlisted");
  assert.equal(computed, 2, "not listed: any write retires it");
  computed = 0;
  ask("progress:remembered-reads-test");
  write();
  ask("progress:remembered-reads-test");
  assert.equal(computed, 1, "listed: a check-in is not its business");
  ask("progress:remembered-reads-test", "Asia/Tokyo");
  assert.equal(computed, 2);
});

test("a signature that has not moved never carries an answer into the next day", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-18T18:00:00Z") });
  runWithTimeZone("America/New_York", () => {
    let computed = 0;
    const read = (kept) =>
      keptRead(kept, "", () => "same rows", () => {
        computed++;
        return localDateISO();
      });
    const first = read(null);
    assert.equal(read(first), first, "the same day is served");
    t.mock.timers.setTime(new Date("2026-11-19T12:00:00Z").getTime());
    const next = read(first);
    assert.equal(next.value, "2026-11-19");
    assert.equal(computed, 2);
  });
});
