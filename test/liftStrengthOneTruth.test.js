// One truth: every surface, tool, chat read and prompt that says how strong a lift is, what its
// best was or which way it is going says what `liftStrength()` says. And nobody else works a
// maximum out for themselves.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import express from "express";
import { executeCoachReadTool } from "../dist/brain/read-tool-runtime.js";
import { buildMcpServer } from "../dist/mcp.js";
import { projectCoachContext } from "../dist/prompt/context-projection.js";
import { goalStanding, liftStrength } from "../dist/repo/lift-strength.js";
import { strengthSummary } from "../dist/repo/lift-strength-words.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { programRouter } from "../dist/routes/program.js";
import { trainHomeResponses } from "../dist/routes/screen-responses.js";
import { trainingLogRouter } from "../dist/routes/training-log.js";
import { db, repo } from "./_seed.js";

const TODAY = localDateISO();
const BENCH = "Barbell Bench Press";
const SQUAT = "Back Squat";
const PRESS = "Overhead Press";
const LIFTS = [BENCH, SQUAT, PRESS];

const log = (exercise, weight, reps, daysAgo, rir = 2) =>
  repo.logSetByName({ exercise, weight, reps, rir, date: addDaysISO(TODAY, -daysAgo) });

/** An invented athlete: a bench that stands still, a squat that climbs, a press going back. */
function seedAthlete() {
  repo.upsertExercise({ name: BENCH, muscle_group: "chest" });
  repo.upsertExercise({ name: SQUAT, muscle_group: "quads" });
  repo.upsertExercise({ name: PRESS, muscle_group: "shoulders" });
  repo.setProfile({ age: 40, sex: "male", height_cm: 180, weight_lb: 180 });
  repo.savePlanDay(
    1,
    "Full",
    "strength",
    LIFTS.map((exercise) => ({ exercise, sets: 3, rep_low: 5, rep_high: 8 }))
  );
  // The week has stood since before the log: a slot written today reads as new whatever it says.
  db.prepare(`UPDATE plan_items SET prescribed_at = ?`).run(addDaysISO(TODAY, -120));
  for (let week = 0; week < 12; week++) {
    const ago = 78 - week * 7;
    log(BENCH, 185, 5, ago);
    log(SQUAT, 225 + week * 5, 5, ago - 1);
    log(PRESS, 125 - week * 2.5, 5, ago - 2);
  }
  repo.setStrengthObjective({ exercise: SQUAT, target_kind: "explicit_est_1rm", target_est_1rm: 400 });
  return Object.fromEntries(LIFTS.map((name) => [name, liftStrength(name, TODAY)]));
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const truthOf = (read) => plain(strengthSummary(read, TODAY));

/** What a payload's `strength` block (the shared shape) must be, word for word. */
const same = (said, read, where) => assert.deepEqual(plain(said), truthOf(read), where);

test("the fixture tells the three directions apart", () => {
  const truth = seedAthlete();
  assert.deepEqual(
    LIFTS.map((name) => truth[name].direction),
    ["holding", "rising", "falling"]
  );
});

test("REST and MCP say what the one read says", async () => {
  const truth = seedAthlete();
  const app = express();
  app.use("/api", trainingLogRouter, programRouter);
  const http = app.listen(0, "127.0.0.1");
  await new Promise((r) => http.once("listening", r));
  const rest = async (path) => (await fetch(`http://127.0.0.1:${http.address().port}/api${path}`)).json();
  const server = buildMcpServer();
  const client = new Client({ name: "one-truth", version: "1.0.0" });
  const [mine, theirs] = InMemoryTransport.createLinkedPair();
  await server.connect(theirs);
  await client.connect(mine);
  const mcp = async (name, args = {}) =>
    JSON.parse((await client.callTool({ name, arguments: args })).content.find((part) => part.type === "text").text);
  try {
    for (const name of LIFTS) {
      same((await rest(`/progress/${encodeURIComponent(name)}`)).strength, truth[name], `REST progress ${name}`);
      same((await mcp("get_progress", { exercise: name })).strength, truth[name], `MCP get_progress ${name}`);
    }
    const journeys = [(await rest("/strength-journeys")).journeys[0], await mcp("get_strength_journey")];
    for (const journey of journeys) {
      const squat = truth[SQUAT];
      same(journey.strength, squat, "journey");
      assert.equal(journey.current.est_1rm, squat.now.est);
      assert.equal(journey.best.est_1rm, squat.best.est);
      assert.equal(journey.trend.direction, "rising");
      assert.deepEqual(journey.goal, plain(goalStanding(journey.objective, TODAY)));
      assert.deepEqual(journey.goal, plain(squat.goal));
      assert.equal(journey.trend.est_1rm_lb_per_week, squat.goal.pace_lb_wk);
    }
    for (const performance of [await rest("/performance"), await mcp("get_performance")]) {
      assert.ok(performance.capacities.length >= 3);
      for (const row of performance.capacities) {
        const read = truth[row.exercise];
        assert.deepEqual(
          [row.est_1rm, row.best_est_1rm, row.direction, row.why, row.confidence],
          [Math.round(read.now.est), read.best.est, read.direction, read.why, read.now.confidence],
          row.exercise
        );
      }
    }
    const STATUS = { rising: ["progressing"], falling: ["regressing"], holding: ["maintaining", "plateaued"] };
    for (const state of [await rest("/program-state"), await mcp("get_program_state")])
      for (const name of LIFTS) {
        const row = state.lifts.find((lift) => lift.exercise === name);
        assert.equal(row.est_1rm, Math.round(truth[name].now.est), name);
        assert.ok(STATUS[truth[name].direction].includes(row.status), `${name}: ${row.status}`);
      }
  } finally {
    await client.close();
    await server.close();
    http.closeAllConnections();
    await new Promise((r) => http.close(r));
  }
});

test("the chat reads and the prompts say what the one read says", () => {
  const truth = seedAthlete();
  const context = { run_id: "one-truth", op: "chat", today: TODAY };
  for (const name of LIFTS) {
    const read = executeCoachReadTool({ tool: "read_exercise_history", args: { exercise: name, limit: 5 } }, context);
    same(read.data.strength, truth[name], `read_exercise_history ${name}`);
  }
  const progress = executeCoachReadTool({ tool: "read_strength_progress", args: {} }, context).data;
  const ctx = repo.getCoachContext();
  const said = [progress.lift_strength];
  for (const site of ["coach", "case_conference", "weekly_read", "session_additions"])
    said.push(projectCoachContext(ctx, site).lift_strength);
  for (const rows of said) {
    assert.deepEqual(rows.map((row) => row.lift).sort(), [...LIFTS].sort());
    for (const row of rows) {
      const whole = truthOf(truth[row.lift]);
      assert.deepEqual(
        [row.est_1rm, row.now, row.best, row.direction, row.going],
        [whole.now.est, whole.words.now, whole.words.best, whole.direction, whole.words.direction],
        row.lift
      );
    }
    assert.deepEqual(plain(rows.find((row) => row.lift === SQUAT).goal), plain(truth[SQUAT].goal));
  }
  // The goal's prompt line carries the same number, and its numbers are not carried twice.
  assert.equal(ctx.strength_journey.current.est_1rm, truth[SQUAT].now.est);
  for (const key of ["strength", "latest", "best", "trend"]) assert.ok(!(key in ctx.strength_journey), key);
});

test("the Train payload's big lifts say what the one read says", () => {
  const truth = seedAthlete();
  for (const view of ["week", "overview"]) {
    const { big_lifts } = trainHomeResponses(view, TODAY)["/muscle-trajectory"];
    assert.deepEqual(big_lifts.map((tile) => tile.exercise).sort(), [...LIFTS].sort(), view);
    for (const tile of big_lifts) {
      same(tile.strength, truth[tile.exercise], `${view} ${tile.exercise}`);
      assert.deepEqual(plain(tile.goal), plain(truth[tile.exercise].goal), tile.exercise);
    }
  }
});

// ---------- nobody else works it out ----------

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const sources = readdirSync(SRC, { recursive: true })
  .map(String)
  .filter((name) => name.endsWith(".ts"))
  .map((name) => ({ name: relative(SRC, join(SRC, name)), text: readFileSync(join(SRC, name), "utf8") }));

test("the formula is written once", () => {
  const FORMULA = /\b1 \+ [^;\n]*\/ ?30(?:\.0)?\b/;
  const allowed = [
    "repo/outcome-comparability.ts", // `epleyLoad`, the one copy
  ];
  const found = sources.filter(({ name, text }) => !name.startsWith("migrations/") && FORMULA.test(text));
  assert.deepEqual(found.map(({ name }) => name).sort(), [...allowed].sort());
});

test("a set's worth as a single prescribes loads and ranks sets; only the one read says how strong a lift is", () => {
  const USERS = [
    "domain/training/plan-load-fit.ts",
    "repo/calibration.ts", // the bar a peak week's top set has to clear
    "repo/exercises.ts",
    "repo/lift-comparability.ts",
    "repo/lift-strength.ts",
    "repo/outcome-comparability.ts",
    "repo/progression.ts",
    "repo/strength-objective-ledger.ts", // a goal reached before the cap stays reached
    "repo/variant-start.ts",
  ];
  assert.deepEqual(
    sources
      .filter(({ text }) => /\bepleyLoad(?:Sql)?\b/.test(text))
      .map(({ name }) => name)
      .sort(),
    USERS
  );
});
