// "Swap the third one", straight after the coach listed today's lifts: a change for today,
// the regular plan back tomorrow, one question about keeping it, and a yes that keeps it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, localDaysAgo, repo } from "./_seed.js";
import { applyChatActions, runQueuedChatTurn } from "../dist/chatTurns.js";
import { CHANGE_KEPT_VARIANTS, CHANGE_OVER_VARIANTS, PERMANENT_QUESTION_VARIANTS } from "../dist/chat-listed-swap.js";
import { withKeepQuestion } from "../dist/chat-reconcile.js";
import { expirePlanAdaptations, revertDecision } from "../dist/domain/brain/autonomy-service.js";
import { activePlanAdaptations } from "../dist/repo/plan-adaptations.js";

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
    assert.ok(CHANGE_KEPT_VARIANTS.some((line) => reply.includes(line)), reply);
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
  assert.ok(CHANGE_KEPT_VARIANTS.some((line) => reply.includes(line)), reply);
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
  assert.match(reply, /not saved/, reply);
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
