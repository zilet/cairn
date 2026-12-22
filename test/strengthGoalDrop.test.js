// A lift goal is the person's: they set it, and their own words drop it or bring it back.
// Dropping archives the row (never a delete, never a completed goal re-labelled), and the
// reply only says it went when it did.
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { db, localDaysAgo, repo } from "./_seed.js";
import { applyChatActions, chatActionGates, hasExplicitPlanEditIntent } from "../dist/chatTurns.js";
import { reconcileChatPlanReply, reconcileStrengthObjectiveReply } from "../dist/chat-reconcile.js";
import { reconcileStrengthGoalChangeReply } from "../dist/chatStrengthGoal.js";
import { groundReply } from "../dist/chatGrounding.js";
import { trainingLogRouter } from "../dist/routes/training-log.js";

const ROW = "Barbell Row";
const BENCH = "Barbell Bench Press";
const OHP = "Overhead Press";
const SQUAT = "Back Squat";
const DEAD = "Deadlift";
const log = (exercise, weight, reps, daysAgo) =>
  repo.logSetByName({ exercise, weight, reps, rir: 2, date: localDaysAgo(daysAgo) });
const goal = (exercise, target = 317.3, weight = 150) => {
  log(exercise, weight, 5, 6);
  return repo.setStrengthObjective({ exercise, target_kind: "explicit_est_1rm", target_est_1rm: target });
};
const status = (row) => repo.getStrengthObjective(row.id).status;
const drop = (exercise = ROW) => ({ type: "drop_strength_objective", exercise });
const restore = (exercise = ROW) => ({ type: "restore_strength_objective", exercise });

/** One chat turn, the way chatTurns.ts runs it: apply, reconcile, ground. */
function turn(message, actions, said = "Okay.", prior = "", factKept = false) {
  const { applied } = applyChatActions(
    { actions },
    {
      agent: "stub",
      message,
      priorAssistant: { message: prior, drafted: false },
      recentAthleteMessages: [],
      enqueueJob: () => {},
    }
  );
  const reply = reconcileStrengthGoalChangeReply(reconcileStrengthObjectiveReply(said, message, applied), applied);
  return { applied, reply: groundReply({ reply, applied, ctx: { message, proposedReply: said, coachSaid: prior, factKept } }).reply };
}

// ---- the operation ------------------------------------------------------------

test("dropping archives the goal, says so once, and never touches a completed one", () => {
  const row = goal(ROW);
  const first = repo.dropStrengthObjective({ exercise: ROW });
  assert.equal(first.changed, true);
  assert.equal(first.objective.status, "archived");
  const again = repo.dropStrengthObjective({ exercise: ROW });
  assert.equal(again.changed, false);
  assert.equal(again.objective.id, row.id);
  assert.equal(repo.dropStrengthObjective({ id: row.id }).changed, false);
  assert.equal(repo.dropStrengthObjective({ exercise: "Leg Press" }), null);
  assert.equal(repo.dropStrengthObjective({ id: 99999 }), null);
  assert.throws(() => repo.dropStrengthObjective({}), /exercise or id/);

  const done = goal(BENCH, 160);
  assert.equal(status(done), "completed");
  const refused = repo.dropStrengthObjective({ id: done.id });
  assert.equal(refused.changed, false);
  assert.equal(status(done), "completed");
});

test("bringing it back keeps the original target and baseline", () => {
  const row = goal(ROW);
  repo.dropStrengthObjective({ exercise: ROW });
  log(ROW, 170, 5, 1);
  const back = repo.restoreStrengthObjective({ exercise: ROW });
  assert.equal(back.changed, true);
  const now = back.objective;
  assert.equal(now.id, row.id);
  assert.equal(now.status, "active");
  assert.equal(now.target_est_1rm, 317.3);
  assert.equal(now.baseline_est_1rm, row.baseline_est_1rm);
  assert.equal(now.baseline_date, row.baseline_date);
  assert.equal(repo.restoreStrengthObjective({ exercise: ROW }).changed, false);
  assert.equal(repo.restoreStrengthObjective({ exercise: SQUAT }), null);
});

test("a restore never pushes out the goal they set since, and closes one reached meanwhile", () => {
  const old = goal(ROW);
  repo.dropStrengthObjective({ exercise: ROW });
  const newer = repo.setStrengthObjective({ exercise: ROW, target_kind: "explicit_est_1rm", target_est_1rm: 250 });
  const held = repo.restoreStrengthObjective({ id: old.id });
  assert.equal(held.changed, false);
  assert.equal(held.held_by.id, newer.id);
  assert.equal(status(old), "archived");
  assert.equal(status(newer), "active");

  const squat = goal(SQUAT, 200);
  repo.dropStrengthObjective({ id: squat.id });
  log(SQUAT, 200, 5, 1);
  assert.equal(status(squat), "archived", "a dropped goal is not closed behind their back");
  assert.equal(repo.restoreStrengthObjective({ id: squat.id }).objective.status, "completed");
});

test("REST: one drop and one restore, idempotent, null on absence, 400 on an ambiguous lift", async () => {
  const row = goal(OHP, 180, 100);
  goal(BENCH);
  const app = express();
  app.use(express.json());
  app.use("/api", trainingLogRouter);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const post = async (path, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/strength-objectives/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { code: res.status, body: await res.json() };
  };
  try {
    const vague = await post("drop", { exercise: "press" });
    assert.equal(vague.code, 400);
    assert.match(vague.body.error, /Overhead Press/);
    assert.equal(status(row), "active");
    assert.equal((await post("drop", { exercise: OHP })).body.changed, true);
    const again = await post("drop", { id: row.id });
    assert.deepEqual([again.code, again.body.changed, again.body.objective.status], [200, false, "archived"]);
    assert.deepEqual(await post("drop", { exercise: "Leg Press" }), { code: 200, body: null });
    assert.deepEqual(await post("restore", { exercise: "Leg Press" }), { code: 200, body: null });
    assert.equal((await post("restore", { id: row.id })).body.objective.status, "active");
    assert.equal((await post("drop", {})).code, 400);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

// ---- nothing keeps speaking of it ---------------------------------------------

test("no read keeps speaking of a dropped goal, and the lift itself does not move", () => {
  repo.savePlanDay(1, "Pull", "strength", [{ exercise: ROW, sets: 3, rep_low: 5, rep_high: 8, target_weight: 150 }]);
  goal(ROW);
  assert.match(JSON.stringify(repo.getCoachContext()), /317\.3/);
  const plan = JSON.stringify(repo.getPlan());
  const progress = JSON.stringify(repo.getProgress(ROW));
  repo.dropStrengthObjective({ exercise: ROW });
  assert.doesNotMatch(JSON.stringify(repo.getCoachContext()), /317\.3/);
  assert.equal(repo.getStrengthJourney().available, false);
  assert.ok(repo.getStrengthJourneys().every((j) => !j.available));
  assert.equal(JSON.stringify(repo.getPlan()), plan);
  assert.equal(JSON.stringify(repo.getProgress(ROW)), progress);
});

test("an older milestone on the same lift does not step back in for the dropped goal", () => {
  goal(ROW, 160); // reached at once
  goal(ROW, 317.3);
  repo.dropStrengthObjective({ exercise: ROW });
  assert.equal(repo.getStrengthJourney().available, false);
  repo.restoreStrengthObjective({ exercise: ROW });
  assert.equal(repo.getStrengthJourney().objective.target_est_1rm, 317.3);
});

test("the anchor suggestion leaves the dropped lift alone for a while", () => {
  log(BENCH, 205, 5, 60);
  for (const d of [5, 3, 2]) log(BENCH, 175, 5, d);
  assert.equal(repo.suggestAnchorObjective({ capacities: [] })?.exercise, BENCH);
  const row = repo.setStrengthObjective({ exercise: BENCH, target_kind: "return_to_personal_best" });
  repo.dropStrengthObjective({ id: row.id });
  const cap = { exercise: BENCH, est_1rm: 204, level: "intermediate", to_next: { level: "advanced", lb: 16 } };
  assert.equal(repo.suggestAnchorObjective({ capacities: [cap] }), null);
  db.prepare(`UPDATE strength_objectives SET updated_at = datetime('now','-61 days') WHERE id = ?`).run(row.id);
  assert.equal(repo.suggestAnchorObjective({ capacities: [cap] })?.exercise, BENCH);
});

// ---- chat: whose words --------------------------------------------------------

const gate = (message, prior = "") => {
  const g = chatActionGates({ message, priorAssistant: { message: prior } });
  return g.strengthGoalDrop ? "drop" : g.strengthGoalRestore ? "restore" : null;
};

test("only their own clear words open the gate", () => {
  for (const m of [
    "drop my row goal",
    "Drop the row goal please.",
    "I don't want a deadlift goal any more",
    "I don’t want a goal for deadlift anymore.",
    "replace my row goal with squat 300",
    "can you remove my squat goal?",
    "get rid of the bench goal and set squat to 300",
    "no more row goal",
    "My row goal can go.",
    "keep the squat goal but drop the row",
    "drop all my lifting goals",
    "my row goal isn't realistic, drop it",
    "change my row goal to a squat goal of 300",
    "can we drop my row goal?",
    "kill my row goal",
    "please nix my row goal",
    "abandon my row goal",
    "end my row goal",
    "I want to end my row goal",
    "I'd like to end my row goal",
    "take the row goal off",
    "take my row goal off the list",
    "row goal: drop it",
    "just drop it, the row goal",
  ])
    assert.equal(gate(m), "drop", m);
  for (const m of [
    "bring my row goal back",
    "Restore my row goal.",
    "I want my row goal back",
    "can you put my row goal back?",
    "un-drop my row goal",
    "undrop my row goal",
    "undo the drop of my row goal",
  ])
    assert.equal(gate(m), "restore", m);
  for (const m of [
    "is my row goal silly?",
    "should I drop my row goal?",
    "my row goal is killing me",
    "I hate my row goal",
    "what if I drop my row goal?",
    "I'm thinking about dropping my row goal",
    "maybe drop my row goal",
    "don't drop my row goal",
    "I don't want to drop my row goal",
    "I don't want to lose my row goal",
    "I don't want you to drop my row goal",
    "I don't want my row goal to change",
    "drop my row goal to 180",
    "switch my row goal to 200",
    "switch my row goal to 3 sets of 10",
    "swap my row goal for something easier",
    "my wife says drop my row goal",
    "remove the target on bench for today",
    "I dropped my row goal last year",
    "I need to drop weight to hit my squat goal",
    "drop my calorie goal",
    "drop my goal weight to 165",
    "drop my marathon goal",
    "drop the rows from today's session",
    "why did you drop my row goal?",
    "get my row goal back on track",
    "set my squat goal back to 300",
    "I'm going to kill my row goal today",
    "in the end my row goal is fine",
    "by the end my row goal felt easy",
    "take my row goal down to 180",
    "take my row goal down a notch",
    "take the row goal off hold",
    "row goal: drop it to 180",
    "my row goal: drop it to 180",
    "the row goal: drop it by 10",
    "end of my row goal",
    "just drop it, the row goal, to 180",
    "don't drop it, the row goal",
    "is it time to end my row goal?",
    "yes",
    "",
  ])
    assert.equal(gate(m), null, m);
  assert.equal(gate("yes", "Want me to drop your Barbell Row goal?"), "drop");
  assert.equal(gate("yes", "Nice session."), null);
  assert.equal(gate("the overhead one", "Which goal should I drop: Overhead Press or Barbell Bench Press?"), "drop");
  assert.equal(gate("no, leave them", "Which goal should I drop: Overhead Press or Barbell Bench Press?"), null);
  assert.equal(gate("undo that", "Dropped your Barbell Row goal (207 lb)."), "restore");
});

test("chat drops the named goal and the receipt says so", () => {
  const row = goal(ROW);
  const squat = goal(SQUAT);
  const { applied, reply } = turn("drop my row goal", [drop()], "Done, your row goal is gone.");
  assert.equal(applied[0].result.ok, true);
  assert.deepEqual([status(row), status(squat)], ["archived", "active"]);
  assert.match(reply, /Dropped your Barbell Row goal \(317\.3 lb\)/);
  assert.match(reply, /bring my barbell row goal back/i);
  assert.equal(gate(/"([^"]+)"/.exec(reply)[1]), "restore", "the way back it names is one the gate takes");
});

test("a question or a complaint changes nothing, whatever the model sends", () => {
  const row = goal(ROW);
  for (const m of ["is my row goal silly?", "ugh, my row goal is annoying"]) {
    const { applied, reply } = turn(m, [drop()], "I've dropped your row goal.");
    assert.equal(applied.length, 0, m);
    assert.equal(status(row), "active");
    assert.doesNotMatch(reply, /I've dropped/);
    assert.match(reply, /still/i);
  }
});

test("replace drops one and sets the other", () => {
  const row = goal(ROW);
  log(SQUAT, 200, 5, 3);
  const set = { type: "set_strength_objective", exercise: SQUAT, target_kind: "explicit_est_1rm", target_est_1rm: 300 };
  const { applied, reply } = turn(
    "replace my row goal with squat 300",
    [drop(), set],
    "I've dropped the row goal and set squat to 300 lb."
  );
  assert.equal(applied.length, 2);
  assert.equal(status(row), "archived");
  assert.equal(repo.getActiveStrengthObjective().exercise, SQUAT);
  assert.match(reply, /I've dropped the row goal and set squat to 300 lb\./);
  assert.match(reply, /Dropped your Barbell Row goal/);
  assert.match(reply, /Back Squat to an estimated max of 300 lb/);
});

test("a new target on the same lift is a change, never dropped with the old one", () => {
  goal(ROW);
  const set = { type: "set_strength_objective", exercise: ROW, target_kind: "explicit_est_1rm", target_est_1rm: 260 };
  turn("replace my row goal with a row goal of 260", [set, drop()]);
  assert.equal(repo.getActiveStrengthObjective().target_est_1rm, 260);
});

test("a lift with no goal gets an honest answer", () => {
  const row = goal(ROW);
  const { reply } = turn("drop my curl goal", [drop("Barbell Curl")], "I've dropped your curl goal.");
  assert.equal(status(row), "active");
  assert.doesNotMatch(reply, /I've dropped/);
  assert.match(reply, /no active curl goal/i);
  // The model reaching for the one goal there is does not make it theirs.
  turn("drop my curl goal", [drop(ROW)]);
  assert.equal(status(row), "active");
  // Reached already: it stays a milestone.
  const done = goal(BENCH, 160);
  const reached = turn("drop my bench goal", [drop(BENCH)], "Your bench goal is gone.");
  assert.equal(status(done), "completed");
  assert.match(reached.reply, /already reached/i);
});

test("an ambiguous lift gets one short question, and the answer to it lands", () => {
  const ohp = goal(OHP, 180, 100);
  const bench = goal(BENCH);
  goal(ROW);
  const { reply } = turn("drop my press goal", [drop(BENCH)], "Done, I've dropped your press goal.");
  assert.deepEqual([status(ohp), status(bench)], ["active", "active"]);
  assert.equal((reply.match(/\?/g) ?? []).length, 1, reply);
  assert.match(reply, /Overhead Press/);
  assert.match(reply, /Barbell Bench Press/);
  assert.doesNotMatch(reply, /Barbell Row|I've dropped/);
  turn("the overhead one", [drop(OHP)], "Okay.", reply);
  assert.deepEqual([status(ohp), status(bench)], ["archived", "active"]);
});

test("a word that names no goal is asked about, never guessed", () => {
  const row = goal(ROW);
  const { reply } = turn("drop my skullcrusher goal", [drop(ROW)]);
  assert.equal(status(row), "active");
  assert.match(reply, /\?/);
  turn("drop the goal I had for squats", [drop(ROW)]);
  assert.equal(status(row), "active", "the lift named after the goal counts too");
  turn("drop that goal", [drop(ROW)]);
  assert.equal(status(row), "archived", "with one goal, 'that goal' is it");
});

test("dropping a goal is no licence to touch the plan, and a drop that never came says the goal stands", () => {
  goal(ROW);
  assert.equal(hasExplicitPlanEditIntent("drop my row goal"), false);
  assert.equal(hasExplicitPlanEditIntent("drop my row goal and swap squats for lunges in my plan"), true);
  assert.equal(hasExplicitPlanEditIntent("drop the rows from my plan"), true);
  const said = "I've removed your row goal.";
  const reply = reconcileChatPlanReply(said, "drop my row goal", [], [], false);
  const out = groundReply({ reply, applied: [], ctx: { message: "drop my row goal", proposedReply: said } }).reply;
  assert.equal(out, "Your Barbell Row goal still stands.");
});

test("both means two", () => {
  const rows = [goal(ROW), goal(SQUAT), goal(DEAD)];
  assert.match(turn("drop both my goals", [drop(ROW)]).reply, /Which goal/);
  assert.deepEqual(rows.map(status), ["active", "active", "active"]);
  repo.dropStrengthObjective({ exercise: DEAD });
  turn("drop both my goals", [drop(ROW), drop(SQUAT)]);
  assert.deepEqual(rows.map(status), ["archived", "archived", "archived"]);
});

test("several named at once each go", () => {
  const rows = [goal(ROW), goal(SQUAT), goal(DEAD)];
  turn("drop my row and squat goals", [drop(ROW), drop(SQUAT)]);
  assert.deepEqual(rows.map(status), ["archived", "archived", "active"]);
});

test("bring it back from chat, by name or right after the drop", () => {
  const row = goal(ROW);
  goal(SQUAT);
  repo.dropStrengthObjective({ exercise: SQUAT });
  const first = turn("drop my row goal", [drop()]);
  const { reply } = turn("bring my row goal back", [restore()], "Your row goal is back.");
  assert.equal(status(row), "active");
  assert.match(reply, /Barbell Row goal is back/);
  assert.match(reply, /317\.3 lb/);
  turn("drop my row goal", [drop()]);
  turn("undo that", [restore()], "Okay.", first.reply);
  assert.equal(status(row), "active");
});

// ---- chat: the claim ----------------------------------------------------------

test("a claim with nothing behind it goes, a true one stays word for word", () => {
  goal(ROW);
  const ground = (reply, applied = [], message = "drop my row goal") =>
    groundReply({ reply, applied, ctx: { message, proposedReply: reply } }).reply;
  for (const said of [
    "I've dropped your row goal.",
    "Done, your row goal is gone.",
    "Your row goal has been removed.",
    "Dropped your row goal, and your rows stay in the plan.",
  ])
    assert.match(ground(said), /goal still stands/i, said);
  for (const said of [
    "I can drop your row goal if you like.",
    "Your row goal still stands.",
    "I haven't dropped your row goal.",
    "Want me to drop your row goal?",
  ])
    assert.equal(ground(said), said);
  repo.dropStrengthObjective({ exercise: ROW });
  const kept = "Dropped your row goal, and your rows stay in the plan.";
  assert.equal(ground(kept), kept);
  assert.match(ground("Your row goal is back."), /hasn't been brought back|still dropped/i);
  const mixed = ground("I've dropped your row goal, and I've moved your long run to Sunday.");
  assert.doesNotMatch(mixed, /moved your long run/, "a true goal half never vouches for the other");
});

test("an ordinary coach sentence that mentions a goal is no claim about one", () => {
  goal(BENCH);
  const ground = (reply, message = "how is my week looking?") =>
    groundReply({ reply, applied: [], ctx: { message, proposedReply: reply } }).reply;
  for (const said of [
    "I've dropped the bench volume for your shoulder goal.",
    "I've dropped the bench volume for your bench goal.",
    "I've removed bench for your bench goal.",
    "I've cut nothing, but dropped two reps for your goal.",
  ])
    assert.doesNotMatch(ground(said), /active .*goal|nothing to drop|goal still stands|No lift goal/i, said);
  // It is a claim about the plan, and the plan check still sees it.
  const plan = "I've removed the bench volume for your shoulder goal.";
  assert.notEqual(reconcileChatPlanReply(plan, "less bench volume in my plan", [], [], false), plan);
  assert.match(ground("I've dropped your curl goal."), /no active curl goal/i);
  assert.match(ground("I've dropped your dumbbell curl goal."), /no active dumbbell curl goal/i);
  assert.match(ground("I've dropped your bench goal."), /goal still stands/i);
});

test("a bare 'Dropped.' goes when nothing, or only one of two, was dropped", () => {
  const row = goal(ROW);
  goal(SQUAT);
  for (const said of ["Dropped.", "Okay, dropped.", "Both dropped.", "Done, it's gone."]) {
    const closed = turn("ugh, my row goal is annoying", [drop()], said).reply;
    assert.doesNotMatch(closed, /okay, dropped|^dropped\.|both dropped|it's gone/i, said);
    assert.match(closed, /still stand/i, said);
    const refused = turn("drop my curl goal", [drop("Barbell Curl")], said).reply;
    assert.doesNotMatch(refused, /okay, dropped|^dropped\.|both dropped|it's gone/i, said);
    assert.match(refused, /no active curl goal/i);
    assert.equal((refused.match(/goal/g) ?? []).length, 1, refused);
  }
  for (const said of ["Both dropped.", "Dropped.", "Dropped both goals.", "Both goals are gone."]) {
    const { reply } = turn("drop my row and curl goals", [drop()], said);
    assert.match(reply, /^Only your Barbell Row goal was dropped\./, said);
    repo.restoreStrengthObjective({ id: row.id });
  }
  assert.match(turn("drop my row and squat goals", [drop(ROW), drop(SQUAT)], "Both dropped.").reply, /^Both dropped\./);
  // Someone else's "Dropped." is left alone.
  const other = groundReply({ reply: "Dropped.", applied: [], ctx: { message: "drop it", proposedReply: "Dropped." } });
  assert.doesNotMatch(other.reply, /goal/);
});

test("a bare 'Dropped.' after the coach's own question about a goal is held to what went", () => {
  goal(ROW);
  const ask = "Your back has been sore. Want me to drop your row goal?";
  for (const message of ["no", "no thanks", "nah, keep it", "yes"])
    for (const said of ["Okay, dropped.", "Done, it's gone.", "Dropped it."]) {
      const { reply } = turn(message, [], said, ask);
      assert.match(reply, /yours still stand/i, `${message}: ${said}`);
      assert.doesNotMatch(reply, /okay, dropped|it's gone|^dropped it/i, `${message}: ${said}`);
    }
  assert.match(turn("yes", [drop()], "Okay, dropped.", ask).reply, /^Okay, dropped\./);
  // Anything else the coach asked or said, and any sentence that says more, is left as it was.
  for (const [prior, said] of [
    [ask, "Okay, it stays. Row twice this week."],
    [ask, "Got it. Your rows dropped in volume last week, so we build from there."],
    ["Want me to drop two reps for your row goal?", "Okay, dropped."],
    ["Want me to drop your calorie goal?", "Okay, dropped."],
    ["Want me to drop your race goal?", "Okay, dropped."],
    ["Want me to drop the third set today?", "Okay, dropped."],
    ["Your row goal still stands.", "Okay, dropped."],
  ])
    assert.doesNotMatch(turn("no", [], said, prior).reply, /lift goal|still stand/i, `${prior} ${said}`);
  // Something else they said in the same breath was kept by the server.
  assert.doesNotMatch(turn("no, and take peanuts off my allergies", [], "Dropped.", ask, true).reply, /lift goal/i);
});

test("with no goals at all, no line says theirs still stand", () => {
  const { reply } = turn("drop my goal", [], "I've dropped your goal.");
  assert.doesNotMatch(reply, /stand|I've dropped/);
  assert.match(reply, /no active lift goal/i);
});
