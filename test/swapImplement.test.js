// A person's swap to the same movement on another implement is a lift of its own; a swap that
// only names the slot's own lift again changed nothing, and is never told as done.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { reconcileExercises } from "../dist/coachOps.js";
import { db, repo } from "./_seed.js";
import { applyChatActions } from "../dist/chatTurns.js";
import { groundReply } from "../dist/chatGrounding.js";
import { reconcileChatPlanReply } from "../dist/chat-reconcile.js";

const PLAIN_LIST = "1. Overhead Press 3x10\n2. Lateral Raise 3x12";
const swap = (to) => ({
  type: "plan_update",
  summary: "Swap the raise",
  changes: [{ day_number: 1, swap: { from: "Lateral Raise", to }, sets: 3, rep_low: 12, rep_high: 15 }],
});
function seed() {
  repo.setSettings({ lead_mode: "lead" });
  repo.savePlanDay(1, "Upper", "push", [
    { exercise: "Overhead Press", sets: 3, rep_low: 8, rep_high: 10, target_weight: 80 },
    { exercise: "Lateral Raise", sets: 3, rep_low: 10, rep_high: 12, target_weight: 15 },
  ]);
}
const say = (message, prior, action) =>
  applyChatActions({ actions: [structuredClone(action)] }, { agent: "stub", message, priorAssistant: { message: prior } });
const lifts = () => repo.getPlanDay(1).items.map((item) => item.exercise);

test("a person's swap to another implement is its own lift, with its own row", () => {
  seed();
  const before = repo.resolveExerciseName("Lateral Raise").exercise_id;
  const { applied } = say("swap the second one for the cable version", `Here is today:\n${PLAIN_LIST}`, swap("Cable Lateral Raise"));
  assert.equal(applied[0].result.persisted, true, JSON.stringify(applied[0].result).slice(0, 300));
  assert.ok(lifts().includes("Cable Lateral Raise"));
  const row = repo.resolveExerciseName("Cable Lateral Raise").exercise_id;
  assert.ok(row && row !== before);
  assert.equal(repo.resolveExerciseName("Lateral Raise").exercise_id, before);
  // A later agent tidy-up cannot fold the two back together, from either side.
  assert.equal(repo.renameExercise(row, "Lateral Raise", { source: "agent" }).outcome, "refused");
  assert.equal(repo.renameExercise(before, "Cable Lateral Raise", { source: "agent" }).outcome, "refused");
});

test("a tap on 'swap now' is a person's too", () => {
  seed();
  assert.equal(repo.buildAndApplySwap(1, "Lateral Raise", "Cable Lateral Raise").ok, true);
  assert.ok(lifts().includes("Cable Lateral Raise"));
});

test("a spelling the resolver already knows stays the one lift, even when a person asks", () => {
  seed();
  repo.setExerciseAlias("cable lateral raise", "Lateral Raise", "user");
  const { applied } = say("swap the second one", `Here is today:\n${PLAIN_LIST}`, swap("Cable Lateral Raise"));
  assert.equal(applied[0].result.persisted, false);
  assert.ok(lifts().includes("Lateral Raise"));
  assert.match(applied[0].result.error, /Lateral Raise/);
  assert.match(applied[0].result.error, /same lift/);
});

test("an agent's own draft keeps the fold, and says nothing changed", () => {
  seed();
  const proposal = repo.createProposal("stub", "coach", "", { summary: "Rotate", changes: swap("Cable Lateral Raise").changes });
  const result = repo.applyProposal(Number(proposal.id));
  assert.equal(result.ok, false);
  assert.match(result.error, /same lift/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM exercises WHERE name = 'Cable Lateral Raise'").get().n, 0);
});

test("a swap that only renamed the lift is never told as done", () => {
  seed();
  repo.setExerciseAlias("cable lateral raise", "Lateral Raise", "user");
  const action = swap("Cable Lateral Raise");
  const list = `Here is today:\n${PLAIN_LIST}`;
  const told = ({ applied, explicitPlanEdit }) => {
    const reply = "I've swapped the raise for the cable version.";
    const planned = reconcileChatPlanReply(reply, "swap the second one", applied, [], explicitPlanEdit);
    return groundReply({ reply: planned, applied, ctx: { proposedReply: reply, message: "swap the second one" } }).reply;
  };
  const lone = told(say("swap the second one", list, action));
  assert.doesNotMatch(lone, /I've swapped/);
  assert.match(lone, /same lift/);

  const mixed = structuredClone(action);
  mixed.changes.push({ day_number: 1, exercise: "Overhead Press", sets: 4 });
  const both = say("swap the second one", list, mixed);
  assert.equal(both.applied[0].result.persisted, true);
  assert.equal(both.applied[0].result.verified, true, "the part that landed is still verified");
  assert.match(told(both), /same lift/, "and the part that changed nothing is said");
});

// ── the pair stays two lifts ─────────────────────────────────────────────────
const RAISE = "Lateral Raise";
const CABLE = "Cable Lateral Raise";
const setsOf = (name) =>
  db.prepare("SELECT COUNT(*) AS n FROM logged_sets ls JOIN exercises e ON e.id = ls.exercise_id WHERE e.name = ?").get(name).n;

async function tidyWith(merges) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cairn-tidy-apart-")), "agents.json");
  const body = JSON.stringify({ groups: [], merges });
  fs.writeFileSync(
    file,
    JSON.stringify({
      tidy: {
        command: "sh",
        args: ["-c", `printf '%s' ${JSON.stringify(body)}`],
        input: "arg",
        description: "test double",
        env_required: [],
        capabilities: { model: false, reasoning: [], execution_profile_noop: true },
      },
    })
  );
  const previous = process.env.AGENTS_CONFIG;
  process.env.AGENTS_CONFIG = file;
  try {
    return await reconcileExercises("tidy", undefined, { authoritativeGroups: false });
  } finally {
    if (previous === undefined) delete process.env.AGENTS_CONFIG;
    else process.env.AGENTS_CONFIG = previous;
  }
}

function swappedAndLogged() {
  seed();
  repo.logSetByName({ exercise: RAISE, weight: 15, reps: 12 });
  assert.equal(repo.buildAndApplySwap(1, RAISE, CABLE).ok, true);
  repo.logSetByName({ exercise: CABLE, weight: 20, reps: 12 });
  assert.deepEqual([setsOf(RAISE), setsOf(CABLE)], [1, 1]);
}

test("the tidy pass skips a pair a person split, from either side, and both histories stay", async () => {
  swappedAndLogged();
  for (const [from, into] of [[CABLE, RAISE], [RAISE, CABLE]]) {
    const res = await tidyWith([{ from, into, confidence: "high", why: "same lift" }]);
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.merged.length, 0);
    assert.deepEqual(res.skipped, [{ from, into, reason: "kept as two lifts" }]);
    assert.deepEqual([setsOf(RAISE), setsOf(CABLE)], [1, 1]);
  }
});

test("without that word the same pair does fold, so the skip above is what holds it", async () => {
  seed();
  db.prepare("INSERT INTO exercises (name, muscle_group, mode) VALUES (?, 'shoulders', 'reps')").run(CABLE);
  repo.logSetByName({ exercise: CABLE, weight: 20, reps: 12 });
  const res = await tidyWith([{ from: CABLE, into: RAISE, confidence: "high", why: "same lift" }]);
  assert.equal(res.merged.length, 1, JSON.stringify(res));
});

test("a declined name and a rename both leave the pair apart", async () => {
  swappedAndLogged();
  const cable = repo.findExercise(CABLE).id;
  db.prepare("UPDATE exercises SET suggested_name = 'Cable Side Raise' WHERE id = ?").run(cable);
  repo.refuseSuggestedName(cable);
  assert.equal(repo.renameExercise(cable, RAISE, { source: "agent" }).outcome, "refused");
  const renamed = "Low Cable Lateral Raise";
  assert.equal(repo.renameExercise(cable, renamed, { source: "person" }).ok, true);
  assert.equal(repo.renameExercise(cable, RAISE, { source: "agent" }).outcome, "refused");
  const res = await tidyWith([{ from: renamed, into: RAISE, confidence: "high", why: "same lift" }]);
  assert.equal(res.merged.length, 0);
  assert.equal(res.skipped[0].reason, "kept as two lifts");
  assert.deepEqual([setsOf(RAISE), setsOf(renamed)], [1, 1]);
});

test("a row that was already there is kept apart too, and a person's own merge still lands", async () => {
  seed();
  db.prepare("INSERT INTO exercises (name, muscle_group, mode) VALUES (?, 'shoulders', 'reps')").run(CABLE);
  assert.equal(repo.buildAndApplySwap(1, RAISE, CABLE).ok, true);
  assert.equal((await tidyWith([{ from: CABLE, into: RAISE, confidence: "high", why: "same" }])).merged.length, 0);
  repo.logSetByName({ exercise: CABLE, weight: 20, reps: 12 });
  assert.equal(repo.mergeExercises(CABLE, RAISE).ok, true);
  assert.equal(setsOf(RAISE), 1);
  assert.equal(repo.getAppState("exercise_rows_kept_apart"), "[]", "nothing is left to bind a reused row id");
});
