// An illness on a day already trained, on nine months of real use (test/_realSize.js): the
// conductor protects the rest of the day, and nothing that decides or describes the DAY moves.
// The Brief, the decision's posture and the pick answer exactly as they do with no illness.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { serve, ZONE } from "./_rememberedWalk.js";
import { buildRealSize, NOW } from "./_realSize.js";
import { repo } from "./_seed.js";
import { runWithBrainSnapshot } from "../dist/brain/snapshot.js";
import { recordClientTimeZone } from "../dist/repo/client-tz.js";
import { dayPlanningSignalState } from "../dist/repo/day-read.js";
import { localDateISO } from "../dist/repo/shared.js";
import { resetTrainingDataCache } from "../dist/repo/training-cache.js";
import { resetResponseMemo } from "../dist/routes/response-memo.js";
import { runWithTimeZone } from "../dist/tz.js";

// What the Brief says and decides. Its provenance (`signals`, `evidence`) does list the event.
const spoken = (text) =>
  JSON.parse(text, (key, value) =>
    /^(signals|evidence|evidence_as_of|computed_at|input_fingerprint)$/.test(key) ? undefined : value
  );

test("a head cold on a trained day: recovery leads the week card, and the Brief does not move", {
  timeout: 60_000,
}, async (t) => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  t.after(() => mock.timers.reset());
  buildRealSize();
  recordClientTimeZone(ZONE);
  const app = await serve(t);
  const date = runWithTimeZone(ZONE, () => localDateISO());
  const read = async () => {
    resetResponseMemo();
    resetTrainingDataCache();
    const at = (fn) => runWithTimeZone(ZONE, () => runWithBrainSnapshot(fn));
    return {
      brief: spoken(await app.get(`/today-read?date=${date}`)),
      action: at(() => dayPlanningSignalState(date).action),
      focus: at(() => repo.getCoachingFocus()),
    };
  };
  for (const [exercise, weight] of [
    ["Back Squat", 185],
    ["Romanian Deadlift", 155],
    ["Leg Press", 270],
  ])
    for (let i = 0; i < 4; i++) await app.send("POST", "/sets", { date, exercise, weight, reps: 6, rir: 2 });
  const well = await read();
  assert.equal(well.action.posture, "done", "precondition: the day is trained");
  assert.equal(well.brief.kind, "done");
  assert.ok(well.brief.why && well.brief.headline);
  assert.equal(well.focus.lead?.day_posture, undefined, "precondition: the week's lever leads");

  await app.send("POST", "/context-events", { kind: "life_event", title: "Head cold", start_date: date });
  const ill = await read();
  assert.equal(ill.focus.lead.title, "Protect recovery today");
  assert.match(ill.focus.lead.why, /Head cold/);
  assert.equal(ill.focus.lead.day_posture, "rest");
  assert.deepEqual(ill.focus.day_state, well.focus.day_state);
  assert.ok(![...ill.focus.parallel].some((p) => ["training", "running"].includes(p.domain)));

  assert.equal(ill.action.posture, "done");
  assert.deepEqual(ill.action.voice, well.action.voice);
  assert.deepEqual(ill.brief, well.brief, "the Brief is the day's, illness or not");
});
