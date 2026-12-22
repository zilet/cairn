// "Swap the third one", straight after the coach listed today's lifts: a change for today,
// the regular plan back tomorrow, one question about keeping it, and a yes that keeps it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, localDaysAgo, repo } from "./_seed.js";
import { groundReply } from "../dist/chatGrounding.js";
import { applyChatActions, runQueuedChatTurn } from "../dist/chatTurns.js";
import { CHANGE_KEPT_VARIANTS, CHANGE_OVER_VARIANTS, PERMANENT_QUESTION_VARIANTS, keepAnswer } from "../dist/chat-listed-swap.js";
import { withKeepQuestion } from "../dist/chat-reconcile.js";
import { expirePlanAdaptations, revertDecision } from "../dist/domain/brain/autonomy-service.js";
import { activePlanAdaptations } from "../dist/repo/plan-adaptations.js";

import { landedPlanReceipt, plainPlanReason } from "../dist/chat-plan-receipt.js";
import { lastLiftList, liftAtPlace } from "../dist/chat-listed-swap.js";
import { editsListedLift, listedPlaceOnly } from "../dist/chat-intent.js";

const saysKept = (reply, what = "Upright Row in for Lateral Raise") => CHANGE_KEPT_VARIANTS.some((line) => reply.includes(line(what)));
const TOMORROW = localDaysAgo(-1);
const PLAIN_LIST = "1. Overhead Press 3x10\n2. Lateral Raise 3x12\n3. Triceps Pushdown 3x12";
const swap = (to = "Upright Row", extra = {}) => ({
  type: "plan_update",
  summary: "Swap the raise",
  changes: [{ day_number: 1, swap: { from: "Lateral Raise", to }, sets: 3, rep_low: 12, rep_high: 15, ...extra }],
});
function seed() {
  repo.setSettings({ lead_mode: "lead" });
  repo.savePlanDay(1, "Upper", "push", [
    { exercise: "Overhead Press", sets: 3, rep_low: 8, rep_high: 10, target_weight: 80 },
    { exercise: "Lateral Raise", sets: 3, rep_low: 10, rep_high: 12, target_weight: 15 },
    { exercise: "Triceps Pushdown", sets: 3, rep_low: 10, rep_high: 12, target_weight: 40 },
  ]);
}
const say = (message, prior, action = swap()) =>
  applyChatActions({ actions: action ? [structuredClone(action)] : [] }, { agent: "stub", message, priorAssistant: { message: prior } });
const lifts = () => repo.getPlanDay(1).items.map((item) => item.exercise);

test("a place in today's list is a change for today: the regular lift is back tomorrow", () => {
  seed();
  for (const list of [`Here is today:\n${PLAIN_LIST}`, PLAIN_LIST]) {
    const { applied } = say("swap the second one", list);
    const { result } = applied[0];
    assert.equal(result.persisted, true, JSON.stringify(result).slice(0, 300));
    assert.equal(result.today_scoped, true, list);
    assert.equal(result.applied[0].until, localDaysAgo(0));
    assert.equal(result.asks_permanent, true, JSON.stringify(result.applied));
    assert.ok(lifts().includes("Upright Row"));
    assert.equal(expirePlanAdaptations(TOMORROW).restored.length, 1);
    assert.ok(lifts().includes("Lateral Raise"), "back");
    assert.ok(!lifts().includes("Upright Row"));
  }
});

test("on a day the calendar leaves free, a swap off today's list still ends today", () => {
  seed();
  const free = (new Date(`${localDaysAgo(0)}T12:00:00`).getDay() + 2) % 7;
  repo.setProfile({ strength_schedule: { days: [{ dow: free }], source: "chat" } });
  const { applied } = say("swap the second one", `Here is today:\n${PLAIN_LIST}`);
  assert.equal(applied[0].result.applied[0].until, localDaysAgo(0));
  assert.equal(applied[0].result.asks_permanent, true);
  expirePlanAdaptations(TOMORROW);
  assert.ok(lifts().includes("Lateral Raise"));
});

test("a list for another day, and their own 'from now on', are not today's", () => {
  seed();
  const other = say("swap the second one", `Here is Thursday's session:\n${PLAIN_LIST}`);
  assert.notEqual(other.applied[0].result.today_scoped, true);
  assert.ok(!other.applied[0].result.asks_permanent);
  seed();
  const guessed = say("swap the second one", `Here is today:\n${PLAIN_LIST}`, swap("Upright Row", { lasting: true }));
  assert.equal(guessed.applied[0].result.applied[0].until, localDaysAgo(0), "the model cannot make it stay for them");
  seed();
  const lasting = say("swap the second one from now on", `Here is today:\n${PLAIN_LIST}`);
  assert.equal(lasting.applied[0].result.persisted, true);
  assert.equal(lasting.applied[0].result.applied[0].until, undefined);
  assert.ok(!lasting.applied[0].result.asks_permanent, "they already said");
  assert.equal(activePlanAdaptations(TOMORROW).length, 0);
});

test("the server's question comes last; only a question of the model's about keeping it goes", () => {
  seed();
  const { applied } = say("swap the second one", `Here is today:\n${PLAIN_LIST}`);
  const ask = (reply) => withKeepQuestion(reply, applied);
  const asked = (reply) => PERMANENT_QUESTION_VARIANTS.some((line) => reply.endsWith(line));
  assert.ok(asked(ask("Upright rows are in for the raises.")));
  const load = ask("Upright rows are in. Keep it at 15 lb?");
  assert.ok(load.includes("Keep it at 15 lb?") && asked(load), load);
  for (const own of ["Want me to make that permanent?", "Want to keep it?", "Should it stay in your plan from now on?"]) {
    const said = ask(`Upright rows are in for today. ${own}`);
    assert.ok(!said.includes(own) && asked(said), said);
  }
  assert.equal(withKeepQuestion("Keep it?", []), "Keep it?", "nothing changed for today, nothing asked");
});

const queued = (message) => {
  const user = repo.addChatMessage("user", message);
  return repo.createChatTurn({ message, user_message_id: user.id, agent: "stub" }).id;
};
const answerWith = (raw) => {
  const run = async () => ({ raw, stderr: "", parsed: null, code: 0, truncated: false });
  return { runAgent: run, runAgentStreaming: run };
};
async function swapThen(answer, raw, { said = "Upright rows are in.", between = () => {} } = {}) {
  seed();
  repo.addChatMessage("assistant", `Here is today:\n${PLAIN_LIST}`, "stub", { applied: [] });
  const first = queued("swap the second one");
  await runQueuedChatTurn(first, answerWith(`===CAIRN_REPLY===\n${said}\n===CAIRN_ACTIONS===\n${JSON.stringify({ actions: [swap()] })}`));
  assert.ok(lifts().includes("Upright Row"), "the swap landed");
  between();
  const second = queued(answer);
  await runQueuedChatTurn(second, answerWith(raw));
  expirePlanAdaptations(TOMORROW);
  return repo.listChatMessages(5).at(-1)?.content ?? "";
}

test("a yes keeps it, whatever the model made of the yes", async () => {
  const lasting = JSON.stringify({ actions: [swap("Upright Row", { lasting: true })] });
  for (const [answer, raw] of [
    ["yes", "===CAIRN_REPLY===\nDone, it stays in your plan."],
    ["make it permanent", `===CAIRN_REPLY===\nIt stays.\n===CAIRN_ACTIONS===\n${lasting}`],
    ["Yes please, keep it", "===CAIRN_REPLY===\nI've made it permanent."],
  ]) {
    const reply = await swapThen(answer, raw);
    assert.ok(saysKept(reply), reply);
    assert.doesNotMatch(reply, /not live|unchanged|\?/, reply);
    assert.ok(lifts().includes("Upright Row"), answer);
    assert.ok(!lifts().includes("Lateral Raise"), answer);
    db.exec("DELETE FROM chat_messages; DELETE FROM chat_turns; DELETE FROM plan_adaptations;");
  }
});

test("anything short of a yes leaves it a change for today", async () => {
  for (const answer of ["no, just today", "ok thanks", "should I make it permanent?", "yeah that was rough", "how much weight?"]) {
    await swapThen(answer, "===CAIRN_REPLY===\nSure.");
    assert.ok(lifts().includes("Lateral Raise"), answer);
    db.exec("DELETE FROM chat_messages; DELETE FROM chat_turns; DELETE FROM plan_adaptations;");
  }
});

const reset = () => db.exec("DELETE FROM chat_messages; DELETE FROM chat_turns; DELETE FROM plan_adaptations;");
const messages = () => repo.listChatMessages(10);

test("a yes under 'keep it at 15 lb?' answers the server's question, which stood last", async () => {
  const said = "Upright rows are in. Keep it at 15 lb?";
  const reply = await swapThen("yes", "===CAIRN_REPLY===\nDone.", {
    said,
    between: () => {
      const { content } = messages().at(-1);
      assert.ok(content.includes("Keep it at 15 lb?"), content);
      assert.ok(PERMANENT_QUESTION_VARIANTS.some((line) => content.endsWith(line)), content);
    },
  });
  assert.ok(saysKept(reply), reply);
  assert.ok(lifts().includes("Upright Row"));
  reset();
  // The model's question alone, however it reached them, arms nothing; nor does its answer.
  await swapThen("yes", "===CAIRN_REPLY===\nFifteen it is.", {
    said,
    between: () => db.prepare("UPDATE chat_messages SET content = ? WHERE id = ?").run(said, messages().at(-1).id),
  });
  assert.ok(lifts().includes("Lateral Raise"), "the model's own question arms nothing");
  reset();
  await swapThen("keep it at 20 lb", "===CAIRN_REPLY===\nTwenty it is.", { said });
  assert.ok(lifts().includes("Lateral Raise"), "a load is not a yes to keeping it");
});

test("a different plan change beside the yes is not made, and is said", async () => {
  const other = { type: "plan_update", summary: "More", changes: [{ day_number: 1, exercise: "Overhead Press", sets: 5 }] };
  const reply = await swapThen("yes", `===CAIRN_REPLY===\nDone.\n===CAIRN_ACTIONS===\n${JSON.stringify({ actions: [other] })}`);
  assert.ok(lifts().includes("Upright Row"));
  assert.equal(repo.getPlanDay(1).items.find((item) => item.exercise === "Overhead Press").sets, 3);
  assert.match(reply, /didn't go in\. Your yes kept today's change\. Say the other one again/, reply);
});

test("once kept, the ledger and its receipt stop saying the change ends", async () => {
  let id = null;
  await swapThen("yes", "===CAIRN_REPLY===\nDone.", {
    between: () => {
      const decision = repo.listBrainDecisions({ limit: 5 }).find((row) => row.action?.plan_adaptation);
      id = decision.id;
      assert.match(decision.summary, /returns/);
    },
  });
  const kept = repo.getBrainDecision(id);
  assert.match(kept.summary, /Upright Row in for Lateral Raise: kept in your plan/);
  assert.doesNotMatch(JSON.stringify([kept.summary, kept.rationale, kept.action]), /until|returns|goes back/);
  assert.equal(kept.status, "applied");
  assert.equal(revertDecision(id).ok, true, "its Undo still puts the old lift back");
  assert.ok(lifts().includes("Lateral Raise") && !lifts().includes("Upright Row"));
});

test("a yes the morning after keeps nothing, and the reply does not claim it", async () => {
  const lasting = JSON.stringify({ actions: [swap("Upright Row", { lasting: true })] });
  const yesterday = localDaysAgo(1);
  for (const late of [false, true]) {
    for (const restored of [true, false]) {
      const reply = await swapThen("yes", `===CAIRN_REPLY===\nDone, I've made it permanent.\n===CAIRN_ACTIONS===\n${lasting}`, {
        between: () => {
          if (restored) assert.equal(expirePlanAdaptations(TOMORROW).restored.length, 1);
          db.prepare("UPDATE plan_adaptations SET until_date = ?").run(yesterday);
          if (late) db.exec("UPDATE chat_messages SET created_at = datetime(created_at, '-20 hours')");
        },
      });
      assert.ok(CHANGE_OVER_VARIANTS.includes(reply), reply);
      assert.ok(lifts().includes("Lateral Raise") && !lifts().includes("Upright Row"), `late ${late}, restored ${restored}`);
      reset();
    }
  }
});

test("what a yes says, and what else it asks for", () => {
  for (const [said, more] of [
    ["Yes", null],
    ["yes please, make it permanent", null],
    ["I'd like to keep it that way", null],
    ["Make it permanent and move Friday's lifts to Saturday", "move friday's lifts to saturday"],
    ["yes, and also move Friday to Saturday", "move friday to saturday"],
    ["Yes. Can you move Friday to Saturday?", "can you move friday to saturday?"],
    ["Yes, keep it, and don't move my runs", "don't move my runs"],
  ]) {
    assert.equal(keepAnswer(said)?.more, more, said);
    assert.notEqual(keepAnswer(said), null, said);
  }
  for (const said of ["yes and no", "yes, but just today", "yes, and keep it for today", "yeah, long day", "yeah and that was rough", "swap bench for dips from now on", "make it permanent?", "don't keep it", "keep it at 20 lb"]) {
    assert.equal(keepAnswer(said), null, said);
  }
});

const FRIDAY = { type: "move_training", what: null, from: 5, to: 6, scope: "standing" };
const MORE_SETS = { type: "plan_update", summary: "More", changes: [{ day_number: 1, exercise: "Overhead Press", sets: 4 }] };
const raw = (reply, ...actions) => `===CAIRN_REPLY===\n${reply}\n===CAIRN_ACTIONS===\n${JSON.stringify({ actions })}`;
const pressSets = () => repo.getPlanDay(1).items.find((item) => item.exercise === "Overhead Press").sets;
const liftDows = () => repo.getStrengthSchedule().days.map((day) => day.dow).sort();
const liftsOnFriday = () => {
  repo.setProfile({ strength_schedule: { days: [{ dow: 5 }], source: "chat" } });
};

test("a keep and a second change in one message: both land, and both are said", async () => {
  for (const answer of [
    "Make it permanent and move Friday's lifts to Saturday",
    "yes, and also move Friday to Saturday",
  ]) {
    const reply = await swapThen(answer, raw("Done, both.", swap("Upright Row", { lasting: true }), FRIDAY), { between: liftsOnFriday });
    assert.ok(lifts().includes("Upright Row"), `${answer}: kept`);
    assert.deepEqual(liftDows(), [6], `${answer}: ${reply}`);
    assert.ok(saysKept(reply), reply);
    assert.match(reply, /Saturday/, reply);
    assert.doesNotMatch(reply, /not saved|not live/, reply);
    reset();
  }
});

test("a second plan change they asked for lands beside the keep, even in the same action", async () => {
  const both = swap("Upright Row", { lasting: true });
  both.changes.push(...MORE_SETS.changes);
  for (const actions of [[MORE_SETS], [both]]) {
    const reply = await swapThen("Make it permanent and add a set to the overhead press", raw("Done.", ...actions));
    assert.ok(lifts().includes("Upright Row"));
    assert.equal(pressSets(), 4, reply);
    assert.doesNotMatch(reply, /not saved|not live/, reply);
    reset();
  }
});

test("a bare yes never carries a change they did not ask for", async () => {
  for (const answer of ["yes", "make it permanent"]) {
    const reply = await swapThen(answer, raw("Done.", MORE_SETS, FRIDAY), {
      said: "Upright rows are in. I can move Friday's lifts too, if you like?",
      between: liftsOnFriday,
    });
    assert.ok(lifts().includes("Upright Row"));
    assert.equal(pressSets(), 3);
    assert.deepEqual(liftDows(), [5], "nor a moved day");
    assert.match(reply, /Say the other one again/, reply);
    reset();
  }
});

test("a yes too late for the keep still lets the second change land, and says both", async () => {
  const reply = await swapThen("Make it permanent and add a set to the overhead press", raw("I've made it permanent.", MORE_SETS), {
    between: () => {
      expirePlanAdaptations(TOMORROW);
      db.prepare("UPDATE plan_adaptations SET until_date = ?").run(localDaysAgo(1));
    },
  });
  assert.ok(lifts().includes("Lateral Raise"));
  assert.equal(pressSets(), 4, reply);
  assert.ok(CHANGE_OVER_VARIANTS.some((line) => reply.includes(line)), reply);
  assert.doesNotMatch(reply, /made it permanent/, reply);
});

// ── a real conversation, replayed: the model's own dated swaps, and its own words ─────
const TODAY = localDaysAgo(0);
const PULL = `**Pull day, and I'd keep it light.** You've been loading for a while.

Here's the lighter version, 2 sets of each instead of 3:

- **Assisted Pull-Up:** 6 reps with 40 lb of assist (you used 30 last time)
- **Barbell Bent-Over Row:** 8 reps at 115\u2013120 lb, down from 135 last time
- **Lat Pulldown:** 12 easy reps, neutral grip
- **Face Pull:** 15 light reps

Want me to set this up as today's session?`;
const dated = (from, to, extra = {}) => ({
  type: "plan_update",
  summary: `${to} for ${from}`,
  changes: [{ date: TODAY, swap: { from, to }, sets: 2, rep_low: 12, rep_high: 12, ...extra }],
});
const ROW = ["Assisted Pull-Up", "Single-Arm DB Row"];
const PULLDOWN = ["Lat Pulldown", "Straight-Arm Pulldown"];
const PULLDOWN_SAID =
  "I'd trade the Lat Pulldown for a **Straight-Arm Pulldown**: 2 sets of 12.\n\nThis swap is for today only. Want me to set up the whole lighter Pull day as today's session?";
const ROW_SAID = "I'd trade the pull-ups for a **Single-Arm DB Row**: 2 sets of 10 per side at about 40 lb, for today only.";
const OPENER = "I'm making the **Single-Arm DB Row** your regular opener on Pull day in place of the Assisted Pull-Up: 2 sets of 10 per side.";

function seedPull() {
  repo.setSettings({ lead_mode: "lead" });
  repo.savePlanDay(1, "Pull", "pull", [
    { exercise: "Assisted Pull-Up", sets: 3, rep_low: 6, rep_high: 8, target_weight: -30 },
    { exercise: "Barbell Bent-Over Row", sets: 3, rep_low: 8, rep_high: 10, target_weight: 140 },
    { exercise: "Lat Pulldown", sets: 3, rep_low: 10, rep_high: 12, target_weight: 100 },
    { exercise: "Face Pull", sets: 3, rep_low: 15, rep_high: 15, target_weight: 30 },
  ]);
  repo.setProfile({ strength_schedule: { days: [0, 1, 2, 3, 4, 5, 6].map((dow) => ({ dow })), source: "chat" } });
  repo.addChatMessage("assistant", PULL, "stub", { applied: [] });
}
async function turn(message, reply, ...actions) {
  await runQueuedChatTurn(queued(message), answerWith(raw(reply, ...actions)));
  return repo.listChatMessages(20).at(-1).content;
}
const endsOnQuestion = (reply) => PERMANENT_QUESTION_VARIANTS.some((line) => reply.endsWith(line));

test("the model's own swap for today ends on the server's question, and a yes keeps that swap", async () => {
  seedPull();
  const reply = await turn("Swap the third one for something else.", PULLDOWN_SAID, dated(...PULLDOWN));
  assert.ok(reply.includes("Want me to set up the whole lighter Pull day"), "its own question stays");
  assert.ok(endsOnQuestion(reply), reply);
  const kept = await turn("yes", "Here's the lighter Pull day I'm putting through.", MORE_SETS);
  assert.ok(saysKept(kept, "Straight-Arm Pulldown in for Lat Pulldown"), kept);
  expirePlanAdaptations(TOMORROW);
  assert.ok(lifts().includes("Straight-Arm Pulldown"));
});

test("nobody is asked when the one day was their own word, or the swap was not theirs", async () => {
  seedPull();
  assert.ok(!endsOnQuestion(await turn("Swap the third one for something else today", PULLDOWN_SAID, dated(...PULLDOWN))));
  assert.ok(!endsOnQuestion(await turn("My elbow is grumpy on pull-ups", ROW_SAID, dated(...ROW))));
  // Said outright, it is kept all the same.
  const kept = await turn("Actually, make it permanent", "Will do.");
  assert.ok(saysKept(kept, "Single-Arm DB Row in for Assisted Pull-Up"), kept);
  assert.equal(activePlanAdaptations(TODAY).length, 1, "the other swap still ends today");
});

test("'make it permanent' beside another request keeps the last swap, though nobody asked", async () => {
  seedPull();
  // Lifting today and in two days; the second day moves one day on.
  const now = new Date(`${TODAY}T12:00:00`).getDay();
  const [from, to] = [(now + 2) % 7, (now + 3) % 7];
  const [fromName, toName] = [from, to].map((dow) => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][dow]);
  repo.setProfile({ strength_schedule: { days: [{ dow: now }, { dow: from }], source: "chat" } });
  await turn("Swap the third one for something else today.", PULLDOWN_SAID, dated(...PULLDOWN));
  const second = await turn("Swap the first one for dumbbells today.", ROW_SAID, dated(...ROW, { rep_low: 10, rep_high: 10 }));
  assert.ok(!endsOnQuestion(second), "the question is missing");
  // The model's change names a lift already swapped out: the keep has settled it.
  const reply = await turn(
    `Make it permanent and move ${fromName}'s lifts to ${toName}.`,
    `${OPENER} The Straight-Arm Pulldown is still just for today.\n\nI'm also moving ${fromName}'s lifts to ${toName}.`,
    dated(...ROW, { lasting: true }),
    { ...FRIDAY, from, to }
  );
  assert.ok(saysKept(reply, "Single-Arm DB Row in for Assisted Pull-Up"), reply);
  assert.ok(reply.includes("your regular opener"), "true now, so it stands");
  assert.doesNotMatch(reply, /didn't change anything|didn't go through|isn't in|not saved/, reply);
  assert.ok(liftDows().includes(to) && !liftDows().includes(from), reply);
  expirePlanAdaptations(TOMORROW);
  assert.ok(lifts().includes("Single-Arm DB Row") && !lifts().includes("Assisted Pull-Up"));
  assert.ok(lifts().includes("Lat Pulldown") && !lifts().includes("Straight-Arm Pulldown"), "only the last one was kept");
});

test("the kept lift named again is settled by the keep; another dose they asked for is not", async () => {
  const again = { type: "plan_update", summary: "Keep", changes: [{ day_number: 1, exercise: "Single-Arm DB Row", sets: 4, rep_low: 12, rep_high: 12 }] };
  for (const [message, sets] of [["make it permanent", 2], ["make it permanent and do 4 sets", 4]]) {
    seedPull();
    await turn("Swap the first one for dumbbells.", ROW_SAID, dated(...ROW));
    const reply = await turn(message, "Done.", again);
    assert.ok(saysKept(reply, "Single-Arm DB Row in for Assisted Pull-Up"), reply);
    assert.doesNotMatch(reply, /not saved|Say the other one again/, reply);
    assert.equal(repo.getPlanDay(1).items.find((item) => item.exercise === "Single-Arm DB Row").sets, sets, message);
    reset();
  }
});

test("'keep that swap' names it from further off; a loose 'make it permanent' does not", async () => {
  seedPull();
  await turn("Swap the first one for dumbbells today.", ROW_SAID, dated(...ROW));
  await turn("how much protein is in lentils?", "About 18 g a cooked cup.");
  assert.ok(!saysKept(await turn("make it permanent", "Sure."), "Single-Arm DB Row in for Assisted Pull-Up"));
  assert.ok(saysKept(await turn("keep that swap", "Sure."), "Single-Arm DB Row in for Assisted Pull-Up"));
});

test("keeping the swap out of a change that did more leaves the rest ending today", async () => {
  seedPull();
  const wide = dated(...ROW);
  wide.changes.push({ date: TODAY, exercise: "Face Pull", sets: 2 });
  await turn("Swap the first one for dumbbells.", ROW_SAID, wide);
  await turn("make it permanent", "Done.");
  const decision = repo.listBrainDecisions({ limit: 5 }).find((row) => row.action?.swaps?.length);
  assert.match(decision.summary, /Face Pull.*until.*Single-Arm DB Row changes for good/, decision.summary);
  expirePlanAdaptations(TOMORROW);
  assert.ok(lifts().includes("Single-Arm DB Row"));
  assert.equal(repo.getPlanDay(1).items.find((item) => item.exercise === "Face Pull").sets, 3);
});

// ── a claim about a lift whose change was refused ───────────────────────────────────
test("a reply never says a refused lift change was made, whatever else landed beside it", () => {
  const moved = { type: "move_training", result: { ok: true, sentence: "Full Body is on Saturday from this week on." } };
  const refused = { type: "plan_update", result: { ok: false, persisted: false, error: "not on that day" }, lifts: ROW };
  const ground = (reply, applied) => groundReply({ reply, applied, ctx: { proposedReply: reply, message: "x" } }).reply;
  for (const claim of [
    OPENER,
    "I've swapped the Assisted Pull-Up for the Single-Arm Dumbbell Row.",
    "The Single-Arm DB Row is now your opener.",
    "I've kept the Single-Arm DB Row in your plan.",
    "I'm keeping the Single-Arm DB Row on Pull day, and we can go up when it feels easy.",
    "The Single-Arm DB Row replaces the Assisted Pull-Up from here on.",
  ]) {
    const out = ground(`${claim} I'm also moving Friday's lifts to Saturday.`, [refused, moved]);
    assert.ok(!out.includes(claim), out);
    assert.match(out, /didn't go through/, out);
    assert.ok(out.includes("I'm also moving Friday's lifts to Saturday."), "what landed is still said");
  }
  for (const fine of ["I'd trade the Assisted Pull-Up for a row.", "I haven't changed the Assisted Pull-Up.", "The Barbell Bent-Over Row is now a little lighter.", "Want the Single-Arm DB Row now?"])
    assert.ok(ground(fine, [refused, moved]).includes(fine), fine);
  const oneDay = { type: "plan_update", result: { ok: true, persisted: true, applied: [{ exercise: "Single-Arm DB Row", from: "Assisted Pull-Up", action: "swapped", until: TODAY }] }, lifts: ROW };
  assert.match(ground(OPENER, [oneDay]), /today/, "in for the day is not your regular opener");
  assert.equal(ground(ROW_SAID, [oneDay]), ROW_SAID);
  const both = { type: "plan_update", result: { ok: true, persisted: true, applied: [{ exercise: "Single-Arm DB Row", from: "Assisted Pull-Up", action: "swapped" }] }, lifts: ROW };
  assert.equal(ground(OPENER, [refused, both]), OPENER, "refused once and landed once: it landed");
});

// ── a light day's dose is not the plan's ────────────────────────────────────────────
const slot = (exercise) => repo.getPlanDay(1).items.find((item) => item.exercise === exercise);
const swapDecision = () => repo.listBrainDecisions({ limit: 10 }).find((row) => row.action?.swaps?.length);
const SETS_AHEAD = /3 sets from next time/;

test("a kept swap from a light day takes its slot's own 3 sets once the day is over, and says so", async () => {
  seedPull();
  await turn("Swap the first one for dumbbells.", ROW_SAID, dated(...ROW, { rep_low: 10, rep_high: 10, target_weight: 40 }));
  const reply = await turn("Make it permanent.", "It stays.");
  assert.match(reply, SETS_AHEAD, reply);
  assert.equal(slot("Single-Arm DB Row").sets, 2, "today stays as light as it was");
  assert.equal(activePlanAdaptations(TODAY).length, 0, "nothing ends any more");
  expirePlanAdaptations(TOMORROW);
  const { sets, rep_low, rep_high, target_weight } = slot("Single-Arm DB Row");
  assert.deepEqual([sets, rep_low, rep_high, target_weight], [3, 10, 10, null], "the reps are the new lift's");
  const kept = swapDecision();
  assert.equal(kept.action.changes[0].sets, 3);
  assert.match(kept.rationale, /was 2 sets on the day and went to that slot's 3/);
  expirePlanAdaptations(localDaysAgo(-2));
  assert.equal(slot("Single-Arm DB Row").sets, 3, "once");
  assert.equal(revertDecision(kept.id).ok, true);
  assert.ok(lifts().includes("Assisted Pull-Up") && !lifts().includes("Single-Arm DB Row"));
  assert.equal(slot("Assisted Pull-Up").sets, 3);
});

test("an Undo before the day is over leaves no set count behind to write", async () => {
  seedPull();
  await turn("Swap the first one for dumbbells.", ROW_SAID, dated(...ROW));
  await turn("yes", "It stays.");
  assert.equal(revertDecision(swapDecision().id).ok, true);
  expirePlanAdaptations(TOMORROW);
  assert.deepEqual([slot("Assisted Pull-Up").sets, lifts().includes("Single-Arm DB Row")], [3, false]);
});

test("a dose they named themselves is the one that stays", async () => {
  const again = (extra) => ({ type: "plan_update", summary: "Dose", changes: [{ day_number: 1, exercise: "Single-Arm DB Row", sets: 2, ...extra }] });
  for (const [ask, keep, actions, sets, reps] of [
    ["Swap the first one for dumbbells, 2 sets.", "make it permanent", [], 2, 12],
    ["Swap the first one for dumbbells.", "make it permanent, 2 sets", [], 2, 12],
    ["Swap the first one for dumbbells.", "make it permanent and do 4 sets", [again({ sets: 4 })], 4, 12],
    ["Swap the first one for dumbbells.", "make it permanent and do 4 sets", [], 4, 12],
    ["Swap the first one for dumbbells.", "make it permanent and do 8 reps", [again({ rep_low: 8, rep_high: 8 })], 3, 8],
  ]) {
    seedPull();
    await turn(ask, ROW_SAID, dated(...ROW, { target_weight: 40 }));
    const reply = await turn(keep, "Done.", ...actions);
    expirePlanAdaptations(TOMORROW);
    const { sets: got, rep_low } = slot("Single-Arm DB Row");
    assert.deepEqual([got, rep_low], [sets, reps], `${ask} ${keep}: ${reply}`);
    if (sets !== 3) assert.doesNotMatch(reply, SETS_AHEAD, reply);
    reset();
  }
});

test("a load eased for a light day gives way to the lift's own history; one they named stays", async () => {
  for (const [ask, target] of [["Swap the first one for dumbbells.", 60], ["Swap the first one for dumbbells at 50 lb.", 50]]) {
    seedPull();
    db.exec("DELETE FROM logged_sets; DELETE FROM sessions;");
    for (const ago of [21, 14, 7])
      for (let set = 0; set < 3; set++) repo.logSetByName({ exercise: "Single-Arm DB Row", weight: 60, reps: 10, date: localDaysAgo(ago) });
    await turn(ask, ROW_SAID, dated(...ROW, { rep_low: 8, rep_high: 12, target_weight: 50 }));
    await turn("make it permanent", "Done.");
    assert.equal(slot("Single-Arm DB Row").target_weight, 50, "today's card is the eased one");
    expirePlanAdaptations(TOMORROW);
    const next = repo.nextPrescription("Single-Arm DB Row", undefined, { date: TOMORROW });
    const load = next.suggested.weight;
    if (target === 60) assert.ok(load >= 60, JSON.stringify(next).slice(0, 400));
    else assert.equal(load, 50, JSON.stringify(next).slice(0, 400));
    reset();
  }
});

// ── naming the lift that came in ────────────────────────────────────────────────────
test("naming the lift that came in for today keeps that one, whichever was last", async () => {
  for (const [said, kept, gone] of [
    ["Keep the pulldown", PULLDOWN, ROW],
    ["make the straight-arm pulldown permanent", PULLDOWN, ROW],
    ["Make the dumbbell row permanent", ROW, PULLDOWN],
    ["yes, keep the DB rows from now on", ROW, PULLDOWN],
  ]) {
    seedPull();
    await turn("Swap the third one for something else.", PULLDOWN_SAID, dated(...PULLDOWN));
    await turn("Swap the first one for dumbbells.", ROW_SAID, dated(...ROW));
    await turn("how much protein is in lentils?", "About 18 g a cooked cup.");
    const reply = await turn(said, "Will do.", dated(...kept, { lasting: true }));
    assert.ok(saysKept(reply, `${kept[1]} in for ${kept[0]}`), `${said}: ${reply}`);
    expirePlanAdaptations(TOMORROW);
    assert.ok(lifts().includes(kept[1]) && lifts().includes(gone[0]) && !lifts().includes(gone[1]), said);
    reset();
    db.exec("DELETE FROM brain_decisions;"); // one week's worth of changes, not four
  }
});

test("a name that fits two swaps, or none of them, is asked about, and the answer keeps it", async () => {
  const curls = ["Face Pull", "Cable Row"];
  seedPull();
  await turn("Swap the first one for dumbbells.", ROW_SAID, dated(...ROW));
  await turn("Swap the fourth one for a cable row.", "Cable rows are in.", dated(...curls));
  const asked = await turn("make the row permanent", "Done, the row stays for good.", dated(...ROW, { lasting: true }));
  assert.match(asked, /Single-Arm DB Row \(in for Assisted Pull-Up\)/, asked);
  assert.match(asked, /Cable Row \(in for Face Pull\).*\?$/, asked);
  assert.doesNotMatch(asked, /stays for good/, asked);
  assert.equal(activePlanAdaptations(TODAY).length, 2, "nothing is kept while it is unclear");
  const kept = await turn("the cable one", "OK.");
  assert.ok(saysKept(kept, "Cable Row in for Face Pull"), kept);
  reset();

  seedPull();
  await turn("Swap the first one for dumbbells.", ROW_SAID, dated(...ROW));
  const none = await turn("make the lat pulldown permanent", "Done.");
  assert.ok(none.includes("Single-Arm DB Row (in for Assisted Pull-Up)") && endsOnQuestion(none), none);
  assert.ok(saysKept(await turn("yes", "OK."), "Single-Arm DB Row in for Assisted Pull-Up"));
});

test("words about something else keep nothing", async () => {
  seedPull();
  await turn("Swap the first one for dumbbells today.", ROW_SAID, dated(...ROW));
  for (const said of ["keep the reps low", "keep the dumbbell row for today", "keep the dumbbell row light", "keep the face pull", "keep the assisted pull-up", "don't keep the dumbbell row", "keep the dumbbell row?", "the dumbbell row", "keep the dumbbell row, just for today"]) {
    const reply = await turn(said, "Sure.");
    assert.ok(!saysKept(reply, "Single-Arm DB Row in for Assisted Pull-Up"), `${said}: ${reply}`);
    assert.equal(activePlanAdaptations(TODAY).length, 1, said);
  }
});

test("a true sentence about a lift stands beside a refused change to it", () => {
  const refused = { type: "plan_update", result: { ok: false, persisted: false, error: "not on that day" }, lifts: ["Bench Press", "Barbell Row"] };
  for (const fine of [
    "Your bench press is now 10 lb above last week.",
    "Your Bench Press goal is now 200 lb, as you set it in October.",
    "The Barbell Row is now your strongest pull by the log.",
    "Next step: I'll add a set to the Barbell Row once two sessions go clean.",
    'You said "I made the bench press my first lift", and that order suits you.',
    "I keep an eye on Bench Press volume; it's fine.",
  ]) {
    const { reply } = groundReply({ reply: fine, applied: [refused], ctx: { proposedReply: fine, message: "x" } });
    assert.equal(reply, fine);
  }
  for (const claim of ["The Bench Press is now first on Push day.", "I've added a set to the Barbell Row.", "I'm making the Bench Press your regular opener."]) {
    const { reply } = groundReply({ reply: claim, applied: [refused], ctx: { proposedReply: claim, message: "x" } });
    assert.ok(!reply.includes(claim), reply);
  }
});

// ── four swaps in a row: every one is theirs ────────────────────────────────────────
const CURL = ["Hammer Curl", "Dead Bug"];
const CABLE = ["Barbell Bent-Over Row", "Seated Cable Row"];
const ENGINEER = /verified|plan day|prescribed|bounds|target.weight|null|proposal/i;
const landedOf = () => repo.listChatMessages(20).at(-1).meta.applied.find((entry) => entry.type === "plan_update").result;
function seedFive() {
  seedPull();
  repo.savePlanDay(1, "Pull", "pull", [...repo.getPlanDay(1).items.map(({ exercise, sets, rep_low, rep_high, target_weight }) => ({ exercise, sets, rep_low, rep_high, target_weight })), { exercise: "Hammer Curl", sets: 3, rep_low: 12, rep_high: 12, target_weight: 25 }]);
  repo.addChatMessage("assistant", PULL.replace("- **Face Pull:** 15 light reps", "- **Face Pull:** 15 light reps\n- **Hammer Curl:** 2 × 12 at 20-25 lb (you did 27 last time)"), "stub", { applied: [] });
}

test("follow-up swaps are the person's own, whichever message held the list", async () => {
  seedFive();
  for (const [said, reply, pair, extra] of [
    ["Swap the third one for something else.", "For today, I'd swap the Lat Pulldown for a **Straight-Arm Pulldown**, 2 × 12 at about 40 lb.\n\n- Keep a soft bend in your elbows\n- Stop with 3 reps left", PULLDOWN, { target_weight: 40 }],
    ["Swap the first one for dumbbells.", "For today, I'd swap the Assisted Pull-Up for a **Single-Arm DB Row**, 2 × 10 per side at about 40 lb.", ROW, { rep_low: 10, rep_high: 10, target_weight: 40 }],
    ["And the last one, my elbow doesn't like it.", "For today, I'd swap the Hammer Curl for a **Dead Bug**, 2 × 8 per side.", CURL, { rep_low: 8, rep_high: 8 }],
    ["Swap the second one too.", "For today, I'd swap the Barbell Bent-Over Row for a **Seated Cable Row**, 2 × 12.", CABLE, {}],
    ["Swap the third one again.", "For today, a **Lat Prayer** in place of the Straight-Arm Pulldown.", ["Straight-Arm Pulldown", "Lat Prayer"], {}],
  ]) {
    const out = await turn(said, reply, dated(...pair, extra));
    assert.equal(landedOf().explicit_user_request, true, said);
    assert.ok(lifts().includes(pair[1]), said);
    assert.ok(endsOnQuestion(out), `${said}: ${out}`);
    assert.doesNotMatch(out, ENGINEER, out);
    if (extra.target_weight) assert.match(out, /I left the weight open until you've done it once\./, out);
    else assert.doesNotMatch(out, /left the weight/, out);
  }
});

test("a place with no verb is a swap only right after one, and only for that lift", async () => {
  for (const [first, said, pair] of [
    [false, "And the last one, my elbow doesn't like it.", CURL],
    [true, "And the last one, my elbow doesn't like it.", CABLE],
    [true, "And the last one, that's fine.", CURL],
  ]) {
    seedFive();
    if (first) await turn("Swap the third one for something else.", PULLDOWN_SAID, dated(...PULLDOWN));
    await turn(said, "Noted.", dated(...pair));
    assert.equal(landedOf().explicit_user_request, false, said);
    reset();
    db.exec("DELETE FROM brain_decisions;");
  }
});

test("a place points into the last list of lifts, as it stands after the swaps", () => {
  const day = { text: "Today:\n- **Bench Press:** 3 × 8\n- **Row:** 3 × 8\n- **Curl:** 2 × 12", swaps: [] };
  const swapped = { text: "Dips are in, 2 × 10.\nWant me to ease the row to 2 × 8 too?", swaps: [{ from: "Bench Press", to: "Dips" }] };
  const list = lastLiftList([day, swapped]);
  assert.deepEqual(list.lifts, ["Dips", "Row", "Curl"]);
  assert.deepEqual(["first", "last", "3rd", "#2", "ninth"].map((place) => liftAtPlace(list.lifts, place)), ["Dips", "Curl", "Curl", "Row", null]);
  assert.equal(lastLiftList([day, { text: "Breakfast ideas:\n1. Oats\n2. Eggs on toast", swaps: [] }]), null, "a later list of something else is the one they mean");
  for (const said of ["Swap the second one too.", "swap the second one, it hurts", "drop the last one as well"]) assert.ok(editsListedLift(said, () => day.text), said);
  for (const said of ["swap the second one, maybe", "swap the second one?  should I?", "the second one is great"]) assert.ok(!editsListedLift(said, () => day.text), said);
  const why = "You ran 8k this morning, so I'd go light.\n\nI'd do 2 sets of each instead of 3:\n\n- **Lat Pulldown:** 12 reps at 100 lb, neutral grip (you did 120 last time)\n- **Curl:** 12 reps at 22 lb, down from 27";
  assert.ok(editsListedLift("Swap the second one too.", () => why), "why a dose is what it is does not make the session done");
  assert.ok(editsListedLift("Swap the second one too.", () => why.replace("I'd do 2 sets of each instead of 3:\n\n", "")));
  assert.deepEqual(lastLiftList([{ text: why, swaps: [] }]).lifts, ["Lat Pulldown", "Curl"], "a sentence with a dose in it is not a place");
  for (const done of ["Here's what you did today:\n- Bench 3 × 8\n- Row 3 × 8", "- Bench: you hit 3 × 8\n- Row: you hit 3 × 8", "Today:\n- Bench 3 × 8\n- Row 3 × 8\nNice work."]) assert.ok(!editsListedLift("Swap the second one too.", () => done), done);
  assert.equal(listedPlaceOnly("And the last one, my elbow doesn't like it.", () => day.text), "last");
  for (const said of ["And the last one, is it hard?", "the last one, keep it", "the last one was tough"]) assert.equal(listedPlaceOnly(said, () => day.text), null, said);
});

// ── what a person reads under a change that landed ──────────────────────────────────
test("a number that landed differently is one plain sentence, and only when it was said", () => {
  const result = (extra, clamp) => ({ applied: [{ exercise: "Seated Cable Row", from: "Barbell Row", action: "swapped", day: 1, until: TODAY, ...extra }], clamped: clamp ? [{ exercise: "Seated Cable Row", ...clamp }] : [] });
  const heavy = { field: "target_weight", requested: 90, applied: 104 };
  const open = { field: "target_weight", requested: 40, applied: null };
  const says = (reply, clamp, asked = true, message = "swap it") => landedPlanReceipt([result({}, clamp)], reply, message, asked);
  assert.equal(says("Seated Cable Row, 2 × 12 at about 90 lb.", heavy), "The weight is set to 104 lb, not 90.");
  assert.equal(says("Seated Cable Row, 2 × 12 at about 90 lb.", heavy, false), "The weight is set to 104 lb, not 90.", "said for a change of the coach's too");
  assert.equal(says("- Seated Cable Row: 2 × 12, about 90 lb\n- Curl: 2 × 12, about 25 lb", heavy), "The weight on the Seated Cable Row is set to 104 lb, not 90.");
  assert.equal(says("Seated Cable Row at 104 lb.", heavy), "");
  assert.equal(says("Seated Cable Row is in.", heavy), "", "no number was said");
  assert.equal(says("Seated Cable Row at about 40 lb.", open), "I left the weight open until you've done it once.");
  assert.equal(says("Seated Cable Row. I'd leave the weight open; start around 40 lb.", open), "");
  assert.equal(says("Seated Cable Row for two sets.", { field: "sets", requested: 2, applied: 3 }), "It's 3 sets, not 2.");
  assert.equal(says("Seated Cable Row is in.\nEase the bench to 120 lb.", heavy), "", "that number is another lift's");
  assert.equal(says("Done.", null), "Seated Cable Row is in for Barbell Row for today.");
  assert.equal(says("Done.", null, false), "");
  repo.setSettings({ weight_units: "kg" });
  assert.equal(says("Seated Cable Row at 41 kg.", heavy), "The weight is set to 47 kg, not 41.");
  repo.setSettings({ weight_units: "lb" });
});

test("a refusal gives a person's reason, never the server's", () => {
  assert.equal(plainPlanReason({ skipped: [{ error: '"Lat Pulldown" is not on day 3 to swap out' }] }), "Lat Pulldown isn't in that session.");
  assert.equal(plainPlanReason({ error: "Saturday has already passed." }), "Saturday has already passed.");
  for (const error of ["rep_low cannot exceed rep_high for \"Row\"", "replacePlan needs a non-empty days array", "the stored plan did not verify", "SQLITE_BUSY: database is locked", "No changes were saved because the resulting plan failed its structural quality check."])
    assert.doesNotMatch(plainPlanReason({ error }), /_|stored|verif|array|SQLITE|structural|plan day/, error);
});
