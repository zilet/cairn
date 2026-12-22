// The rules a kept answer is served by (src/repo/kept-read.ts, src/repo/request-memo.ts):
// what was written decides, not a signature somebody wrote; an answer given inside a pass is
// not one given outside it; another process's write counts; and memory stays bounded.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { db } from "./_seed.js";
import { runWithBrainSnapshot } from "../dist/brain/snapshot.js";
import { readTrackingActive } from "../dist/readTracking.js";
import { setEquipmentProfile } from "../dist/repo/equipment.js";
import { keptRead } from "../dist/repo/kept-read.js";
import { getProgramState, withinCapabilityPassForTest } from "../dist/repo/program-state.js";
import { copyFlat, registerMemoGuard, rememberedSize, requestMemo } from "../dist/repo/request-memo.js";
import { resetTrainingDataCache, currentTrainingDataVersion } from "../dist/repo/training-cache.js";
import { currentUnderfuelingRead } from "../dist/repo/underfueling-snapshot.js";

const tracked = readTrackingActive() ? {} : { skip: "this Node cannot say which tables a statement reads" };
const count = () => db.prepare(`SELECT COUNT(*) AS n FROM supplements`).get().n;
const addSupplement = (on = db) => on.prepare(`INSERT INTO supplements (name) VALUES ('Creatine')`).run();

test("a table it was read from was written: it is read again, whatever the signature says", tracked, () => {
  const read = (kept) => keptRead(kept, "", () => "nobody listed supplements here", count);
  const first = read(null);
  assert.equal(read(first), first);
  addSupplement();
  assert.equal(read(first).value, first.value + 1);
});

test("equipment changed is training changed", () => {
  const before = currentTrainingDataVersion();
  setEquipmentProfile("dumbbells and a bench");
  assert.notEqual(currentTrainingDataVersion(), before);
});

test("an answer given inside a pass is never served outside it", tracked, () => {
  let inside = false;
  let asked = 0;
  registerMemoGuard(() => ({ active: inside, reads: asked }));
  const read = (kept) =>
    keptRead(
      kept,
      "",
      () => "",
      () => {
        asked++;
        return inside ? "partial" : "whole";
      }
    );
  inside = true;
  const partial = read(null);
  assert.equal(partial.value, "partial");
  assert.equal(read(partial), partial, "the same pass is served");
  inside = false;
  assert.equal(read(partial).value, "whole");
});

test("the fuel read keeps the capability pass's own answer to itself", () => {
  const date = "2026-11-18";
  const alone = currentUnderfuelingRead(date);
  resetTrainingDataCache();
  withinCapabilityPassForTest(() => currentUnderfuelingRead(date));
  assert.deepEqual(currentUnderfuelingRead(date), alone);
  assert.ok(getProgramState(date));
});

test("a job with no request around it sees what another process wrote", tracked, (t) => {
  const other = new DatabaseSync(process.env.DB_PATH);
  t.after(() => other.close());
  let kept = null;
  const read = () => (kept = keptRead(kept, "", () => "", count)).value;
  const first = read();
  addSupplement(other);
  assert.equal(read(), first + 1);
  addSupplement(other);
  assert.equal(read(), first + 2);
});

test("what is remembered is bounded by its size, and what is used stays", tracked, () => {
  let computed = 0;
  const ask = (n) =>
    runWithBrainSnapshot(() =>
      requestMemo(
        `progress:bound-test-${n}`,
        () => {
          computed++;
          return { n: count(), text: "x".repeat(2_000_000) };
        },
        copyFlat
      )
    );
  const write = () => db.prepare(`INSERT INTO checkins (date, energy) VALUES ('2026-11-18', 3)`).run();
  resetTrainingDataCache();
  for (let n = 0; n < 40; n++) {
    ask(n);
    write(); // so the next ask is answered across a write
    ask(0);
    assert.ok(rememberedSize().bytes <= 24 * 1024 * 1024, `${rememberedSize().bytes} bytes after ${n + 1}`);
  }
  assert.equal(computed, 40, "the one asked for every time was never dropped");
  assert.ok(rememberedSize().entries >= 8);
  resetTrainingDataCache();
  assert.deepEqual(rememberedSize(), { entries: 0, bytes: 0 });
});
