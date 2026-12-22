// The Today screen of a seeded athlete, asked for twice after each save: once as the app
// answers it, once from nothing (rememberedReads*.test.js).
import assert from "node:assert/strict";
import express from "express";
import { db } from "./_seed.js";
import { api } from "../dist/api.js";
import { runWithBrainSnapshot } from "../dist/brain/snapshot.js";
import { resetResponseMemo } from "../dist/routes/response-memo.js";
import { settleDayReadChecks } from "../dist/repo/day-read-owed.js";
import { activeRequestMemoStats, auditRememberedReads } from "../dist/repo/request-memo.js";
import { localDateISO } from "../dist/repo/shared.js";
import { resetTrainingDataCache } from "../dist/repo/training-cache.js";
import { recordClientTimeZone } from "../dist/repo/client-tz.js";
import { prepareToday, resetTodayPreparation } from "../dist/today-prepare.js";
import { runWithTimeZone } from "../dist/tz.js";

export const ZONE = "America/Chicago";

export async function serve(t, { settles = true } = {}) {
  const stats = { last: null };
  const app = express();
  app.use(express.json());
  // As src/server.ts does it: what the last write still owes is settled before the next request.
  app.use((req, res, next) => {
    if (!settles) return next();
    settleDayReadChecks();
    res.once("close", () => setImmediate(settleDayReadChecks));
    next();
  });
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
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      })
  );
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", "X-Cairn-TZ": ZONE },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
  };
  const ask = async (method, path, body) => {
    const { status, text } = await request(method, path, body);
    assert.ok(status < 400, `${method} ${path} answered ${status}: ${text.slice(0, 200)}`);
    return text;
  };
  return { get: (path) => ask("GET", path), send: ask, request, stats };
}

export const readsOf = (date) => [
  `/today?date=${date}&surface=today`,
  `/today-read?date=${date}`,
  `/training-agenda?date=${date}`,
  `/week-training-load?date=${date}`,
];

/** The bodies `paths` answer with now, each computed rather than taken from the response memo. */
export const answers = async (app, date, paths = readsOf(date)) => {
  const out = {};
  for (const path of paths) {
    resetResponseMemo(); // the response memo would answer before the reads under test
    // (A CLI's version arrives from a probe that finishes when it finishes.)
    out[path] = (await app.get(path)).replace(/"version":(null|"[^"]*")/g, '"version":null');
  }
  return out;
};

/**
 * Walk `plan` ([instant, kinds of save]): after each save both answers must be the same bytes,
 * and every remembered value served on the way must be what computing it afresh gives. After
 * every other save the open finds Today prepared (src/today-prepare.ts), as it would seconds later.
 */
export async function walkSaves(t, app, saves, plan) {
  const differed = new Set();
  let served = 0;
  const audit = (key, kept, recompute) => {
    served++;
    try {
      assert.deepStrictEqual(kept, recompute());
    } catch {
      differed.add(key);
    }
  };
  auditRememberedReads(audit);
  t.after(() => auditRememberedReads(null));
  recordClientTimeZone(ZONE);
  let steps = 0;
  for (const [instant, kinds] of plan) {
    t.mock.timers.setTime(new Date(instant).getTime());
    const date = runWithTimeZone(ZONE, () => localDateISO());
    // The clock alone moved: what was remembered yesterday must know it.
    for (const kind of ["the day itself", ...kinds]) {
      if (kind !== "the day itself") {
        const rows = () => db.prepare(`SELECT total_changes() AS n`).get().n;
        const before = rows();
        await runWithTimeZone(ZONE, () => saves[kind](date));
        assert.ok(rows() > before, `${kind} wrote nothing, so it tested nothing`);
      }
      if (steps++ % 2) {
        resetTodayPreparation();
        await prepareToday();
      }
      // An open leaves marks (what it showed, the day's read): both start from the same rows.
      db.exec("SAVEPOINT before_open");
      const kept = await answers(app, date);
      db.exec("ROLLBACK TO before_open");
      db.exec("RELEASE before_open");
      auditRememberedReads(null);
      resetTrainingDataCache();
      const fresh = await answers(app, date);
      auditRememberedReads(audit);
      for (const path of Object.keys(fresh)) {
        if (kept[path] === fresh[path]) continue;
        assert.deepEqual(JSON.parse(kept[path]), JSON.parse(fresh[path]), `${path} at ${instant}, after ${kind}`);
        assert.fail(`${path} at ${instant}, after ${kind}: the same facts in another order`);
      }
      assert.deepEqual([...differed], [], `remembered values that no longer hold at ${instant}, after ${kind}`);
    }
  }
  return served;
}
