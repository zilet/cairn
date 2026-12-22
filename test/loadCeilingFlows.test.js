// loadCeilingFlows.test.js — a limit on their weights, through the ways a plan changes: a
// redraw, a recovery week and the days after it, a swap, an ask for today, an Undo, and the
// jump between two fixed weights. And the card's sentence always agrees with its numbers.
// Invented lifts and numbers only.
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import {
  applyDueAnnouncedDecisions,
  applyProposalWithAutonomy,
  expirePlanAdaptations,
  revertDecision,
} from "../dist/domain/brain/autonomy-service.js";
import { settleEarnedRecoveryWeek } from "../dist/domain/brain/recovery-week-change.js";
import {
  appendDailySessionItemsUseCase,
  prepareDailySessionUseCase,
} from "../dist/domain/training/adaptive-session-use-case.js";
import { applySwapByPerson } from "../dist/domain/training/plan-save-use-case.js";
import { recordStatedEquipment } from "../dist/domain/training/stated-equipment.js";
import { deterministicComposedSession } from "../dist/repo/daily-composition.js";
import { buildDailySessionDecision, gatherDailyDecisionSnapshot } from "../dist/repo/daily-decision.js";
import { getProgramState } from "../dist/repo/program-state.js";
import { buildProgressionProposal, planDayProgression } from "../dist/repo/progression.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { db, repo } from "./_seed.js";

afterEach(() => mock.timers.reset());

const TODAY = localDateISO();
const ago = (n) => addDaysISO(TODAY, -n);
const say = (words) => {
  const out = recordStatedEquipment({ message: words, equipment: words });
  assert.equal(out.ok, true, out.error);
  return out;
};
const item = (exercise, target_weight, extra = {}) => ({
  exercise,
  sets: 3,
  rep_low: 8,
  rep_high: 12,
  target_weight,
  ...extra,
});
const items = () => repo.getPlan().flatMap((d) => d.items);
const slot = (name) => items().find((i) => i.exercise === name);
const settled = () => db.prepare(`UPDATE plan_items SET prescribed_at = ?`).run(ago(120));
const log = (exercise, weight, reps, date, rir = 2) => {
  for (const r of reps) repo.logSetByName({ exercise, weight, reps: r, rir, date, day_number: 1 });
};
const within = (list, max = 25) => {
  for (const it of list)
    assert.ok(it.target_weight == null || it.target_weight <= max, `${it.exercise} ${it.target_weight}`);
};

test("a range above twelve reps the plan wrote stays through an ordinary step", () => {
  for (const words of ["I have dumbbells up to 25 lb and a bench", "dumbbells of 10, 15, 20 and 25 lb"]) {
    repo.savePlanDay(1, "A", null, [item("Lateral Raise", 20, { rep_low: 15, rep_high: 15 })], { by: "person" });
    settled();
    say(words);
    for (const d of [12, 8, 4]) log("Lateral Raise", 20, [15, 15, 15], ago(d));
    const step = planDayProgression(1)[0];
    assert.equal(step.action, "overload");
    assert.deepEqual([step.suggested.weight, step.suggested.rep_low, step.suggested.rep_high], [25, 15, 15], step.why);
  }
});

test("a range that climbed for want of weight comes back down when there is more", () => {
  say("dumbbells up to 25 lb");
  repo.savePlanDay(1, "A", null, [item("Dumbbell Row", 25)], { by: "brain" });
  settled();
  for (let round = 0; round < 3; round++) {
    const { rep_high } = slot("Dumbbell Row");
    for (const d of [9, 6, 3]) log("Dumbbell Row", 25, Array(3).fill(rep_high), ago(d + 20 - round * 4));
    const made = buildProgressionProposal(1, { forNextSession: true });
    assert.equal(made.ok, true, JSON.stringify(made));
    repo.applyProposal(made.proposal.id, {});
    settled();
  }
  const high = slot("Dumbbell Row");
  assert.ok(high.rep_low > 12, `climbed to ${high.rep_low}-${high.rep_high}`);
  say("dumbbells up to 50 lb");
  log("Dumbbell Row", 25, Array(3).fill(high.rep_high), ago(4));
  const step = planDayProgression(1)[0];
  assert.equal(step.suggested.weight, 30, JSON.stringify([high, step]));
  assert.ok(step.suggested.rep_low < high.rep_low, JSON.stringify(step.suggested));
  assert.match(step.why, /fewer|come down/);
});

test("reaching the ceiling from heavier weights is no decline, and falling reps there still are", () => {
  repo.savePlanDay(1, "A", null, [item("Incline DB Press", 60)], { by: "person" });
  for (const d of [40, 36, 32]) log("Incline DB Press", 60, [10, 10, 10], ago(d));
  say("I train at home now with dumbbells up to 25 lb and a bench");
  settled();
  for (const d of [24, 20, 16, 12, 8]) log("Incline DB Press", 25, [25, 25, 25], ago(d));
  const steady = planDayProgression(1)[0];
  assert.notEqual(steady.action, "deload", steady.why);
  assert.equal(steady.suggested.weight, 25);
  assert.doesNotMatch(steady.why, /back on the load|lighter/i);
  log("Incline DB Press", 25, [18, 16, 14], ago(6), 0);
  log("Incline DB Press", 25, [15, 13, 12], ago(4), 0);
  log("Incline DB Press", 25, [12, 11, 10], ago(2), 0);
  const lift = getProgramState().lifts.find((l) => l.exercise === "Incline DB Press");
  assert.equal(lift.status, "regressing");
});

test("a redraw and the Undo of one, with the limit said before or in between", () => {
  repo.setSettings({ lead_mode: "lead" });
  repo.replacePlan([{ day_number: 1, name: "A", items: [item("Dumbbell Bench Press", 45), item("Dumbbell Row", 20)] }]);
  const redraw = (weight) => {
    const made = repo.createProposal("stub", "Redraw the plan", "", {
      summary: "Redraw",
      days: [
        { day_number: 1, name: "New A", items: [item("Dumbbell Bench Press", weight), item("Goblet Squat", weight)] },
      ],
    });
    const routed = applyProposalWithAutonomy(made.id, {});
    applyDueAnnouncedDecisions(routed.effective_date ?? routed.decision?.effective_date);
    assert.equal(repo.getProposal(made.id).status, "applied");
    return routed.decision?.id;
  };
  const between = redraw(50);
  say("dumbbells up to 25 lb");
  within(items());
  assert.equal(revertDecision(between).ok, true);
  within(items());
  const first = JSON.stringify(items().map((i) => [i.exercise, i.target_weight, i.rep_low, i.rep_high]));
  const second = redraw(60);
  within(items());
  assert.ok(slot("Goblet Squat"));
  assert.equal(revertDecision(second).ok, true);
  within(items());
  assert.equal(JSON.stringify(items().map((i) => [i.exercise, i.target_weight, i.rep_low, i.rep_high])), first);
});

test("the Undo of a coach's own load change under a limit", () => {
  repo.setSettings({ lead_mode: "lead" });
  say("dumbbells up to 25 lb");
  repo.replacePlan([{ day_number: 1, name: "A", items: [item("Dumbbell Row", 20)] }]);
  const made = repo.createProposal("stub", "", "", {
    summary: "Up",
    changes: [{ day_number: 1, exercise: "Dumbbell Row", target_weight: 40, reason: "earned" }],
  });
  const applied = applyProposalWithAutonomy(made.id, { requested_tier: "quiet_apply" });
  assert.equal(repo.getProposal(made.id).status, "applied", JSON.stringify(applied));
  const raised = slot("Dumbbell Row").target_weight;
  assert.ok(raised > 20 && raised <= 25, String(raised));
  const undone = revertDecision(applied.decision.id);
  assert.equal(undone.ok, true, JSON.stringify(undone));
  assert.equal(slot("Dumbbell Row").target_weight, 20);

  // A change made before they said it, undone after: what comes back is held too.
  repo.setEquipmentProfile("dumbbells");
  repo.replacePlan([{ day_number: 1, name: "A", items: [item("Dumbbell Bench Press", 45)] }]);
  const more = repo.createProposal("stub", "", "", {
    summary: "Up",
    changes: [{ day_number: 1, exercise: "Dumbbell Bench Press", target_weight: 50, reason: "earned" }],
  });
  const up = applyProposalWithAutonomy(more.id, { requested_tier: "quiet_apply" });
  assert.equal(slot("Dumbbell Bench Press").target_weight, 50);
  say("dumbbells up to 25 lb");
  assert.equal(revertDecision(up.decision.id).ok, true);
  within(items());
});

test("a swap and an exercise asked for today", () => {
  say("dumbbells up to 25 lb and a bench");
  log("Dumbbell Shoulder Press", 50, [8, 8, 8], ago(90));
  repo.replacePlan([{ day_number: 1, name: "A", items: [item("Dumbbell Bench Press", 25), item("Dumbbell Row", 25)] }]);
  const swapped = applySwapByPerson("Dumbbell Bench Press", "Dumbbell Shoulder Press", 1);
  assert.equal(swapped.ok, true, JSON.stringify(swapped));
  assert.ok(slot("Dumbbell Shoulder Press"));
  within(items());
  prepareDailySessionUseCase({ day_number: 1, train_anyway: true });
  const out = appendDailySessionItemsUseCase({
    items: [{ kind: "strength", ...item("Goblet Squat", 70) }],
    origin: "ideation_add",
  });
  const card = out.daily_session.items;
  assert.ok(
    card.some((i) => i.exercise === "Goblet Squat"),
    JSON.stringify(out.daily_session).slice(0, 400)
  );
  within(card);
});

test("a recovery week under a limit: eased on their weights, and the full loads after it", () => {
  repo.setSettings({ lead_mode: "lead", training_drive: "steady", coach_day: 0 });
  say("dumbbells of 10, 15, 20 and 25 lb");
  repo.replacePlan([{ day_number: 1, name: "A", items: [item("Dumbbell Bench Press", 25), item("Dumbbell Row", 20)] }]);
  settled();
  for (let w = 8; w >= 1; w--)
    for (const d of [2, 4]) {
      log("Dumbbell Bench Press", 25, [11, 11, 11, 10, 10], ago(w * 7 - d));
      log("Dumbbell Row", 20, [11, 11, 11, 10, 10], ago(w * 7 - d));
    }
  const week = settleEarnedRecoveryWeek({ date: TODAY });
  assert.equal(week.status, "changed", JSON.stringify(week));
  applyDueAnnouncedDecisions(week.lands_on);
  assert.ok(repo.recoveryCycleAt(week.lands_on));
  const cardOn = (date) => {
    mock.timers.reset();
    mock.timers.enable({ apis: ["Date"], now: Date.parse(`${date}T14:00:00Z`) });
    return deterministicComposedSession(
      buildDailySessionDecision(gatherDailyDecisionSnapshot(date, { train_anyway: true, override: "train anyway" }))
    ).items;
  };
  const light = cardOn(week.lands_on);
  assert.ok(light.length);
  for (const it of light) assert.ok([10, 15, 20, 25].includes(it.target_weight), `${it.exercise} ${it.target_weight}`);
  for (const it of light) log(it.exercise, it.target_weight, Array(it.sets).fill(it.rep_low), week.lands_on);
  const after = addDaysISO(week.lands_on, 7);
  expirePlanAdaptations(after);
  const back = cardOn(after);
  assert.equal(back.find((i) => i.exercise === "Dumbbell Bench Press").target_weight, 25);
  assert.equal(back.find((i) => i.exercise === "Dumbbell Row").target_weight, 20);
});

test("between fixed weights of 15 and 25 lb the jump is taken, once the reps are there", () => {
  say("dumbbells of 15 and 25 lb");
  repo.savePlanDay(1, "A", null, [item("Dumbbell Row", 15)], { by: "brain" });
  settled();
  const seen = [];
  for (let n = 0; n < 40 && slot("Dumbbell Row").target_weight === 15; n++) {
    const { rep_high } = slot("Dumbbell Row");
    log("Dumbbell Row", 15, Array(3).fill(rep_high), ago(60 - n));
    const made = buildProgressionProposal(1, { forNextSession: true });
    if (made.ok) repo.applyProposal(made.proposal.id, {});
    settled();
    const now = slot("Dumbbell Row");
    seen.push(`${now.target_weight}x${now.rep_low}-${now.rep_high}`);
  }
  const { target_weight, rep_low, rep_high } = slot("Dumbbell Row");
  assert.equal(target_weight, 25, seen.join(" "));
  assert.ok(rep_low >= 3 && rep_low <= 5 && rep_high <= 13, seen.join(" "));
});

// The words a card may use, held to the numbers beside them.
const DOWN =
  /step back on the load|back (it|the load|this one) off|take (some|a little|a tenth|a bit)[^.]* off|lighter (weight|load) (and|to)|drop the (load|weight)/i;
const FEWER = /reps come down|fewer (of them|reps)/i;
function agree(p, planned, where) {
  const { weight, rep_low, rep_high } = p.suggested;
  const say_ = `${where}: ${p.action} ${JSON.stringify(p.suggested)} from ${JSON.stringify(planned)} | ${p.why}`;
  const reset = /reset to (\d+) reps/i.exec(p.why);
  if (reset) assert.equal(rep_low, Number(reset[1]), say_);
  if (p.action === "deload") assert.ok(weight < planned.base || p.escalated === "rep_wave", say_);
  if (DOWN.test(p.why)) assert.ok(weight < planned.base, say_);
  if (FEWER.test(p.why)) assert.ok(rep_low < planned.rep_low, say_);
  if (!p.escalated && rep_low !== planned.rep_low) assert.match(p.why, FEWER, say_);
  assert.ok(rep_low <= rep_high, say_);
}

test("over random slots the sentence and the numbers agree", () => {
  let seed = 20261;
  const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const RANGES = [
    [5, 8],
    [6, 10],
    [8, 12],
    [10, 15],
    [12, 15],
    [15, 15],
    [15, 20],
    [17, 25],
    [20, 25],
  ];
  const WORDS = [
    "dumbbells up to 25 lb and a bench",
    "dumbbells up to 40 lb and a bench",
    "dumbbells of 10, 15, 20 and 25 lb",
    "dumbbells of 15 and 25 lb",
    "dumbbells: 10, 20 and 35 lb",
  ];
  const LIFTS = ["Dumbbell Bench Press", "Dumbbell Row", "Lateral Raise", "Goblet Squat", "Dumbbell Curl"];
  const actions = {};
  for (let n = 0; n < 220; n++) {
    const words = pick(WORDS);
    const name = `${pick(LIFTS)}`;
    const [rep_low, rep_high] = pick(RANGES);
    db.exec(`DELETE FROM logged_sets; DELETE FROM sessions; DELETE FROM plan_proposals;`);
    say(words);
    repo.replacePlan([
      { day_number: 1, name: "A", items: [item(name, pick([10, 15, 20, 25, 35, 45]), { rep_low, rep_high })] },
    ]);
    settled();
    const now = slot(name);
    const drift = pick([-2, -1, 0, 0, 0, 1]);
    const rir = pick([0, 1, 2, 2, 3]);
    const load = pick([now.target_weight, now.target_weight, now.target_weight, 60]);
    const count = 3 + Math.floor(rand() * 5);
    for (let s = 0; s < count; s++) {
      const last = s >= count - 3;
      const reps = Math.max(1, Math.min(now.rep_high, now.rep_high + drift * (s - 1)));
      log(
        name,
        last ? now.target_weight : load,
        [reps, reps, Math.max(1, reps - pick([0, 0, 1]))],
        ago(4 * (count - s)),
        rir
      );
    }
    const p = planDayProgression(1)[0];
    actions[p.action] = (actions[p.action] ?? 0) + 1;
    agree(p, { ...now, base: now.target_weight }, `#${n} ${name} ${words}`);
  }
  assert.ok(actions.overload > 20 && actions.deload > 3 && actions.hold > 20, JSON.stringify(actions));
});
