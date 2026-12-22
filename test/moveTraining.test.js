// moveTraining.test.js — one lift or one day moved is exactly that: every other session,
// lift, set and load stays, the ring carries on, and Undo puts it back (lift-move.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { asksToMoveTraining, asksToMoveTrainingInContext } from "../dist/chat-intent.js";
import { chatActionGates } from "../dist/chatTurns.js";
import { moveTraining } from "../dist/domain/training/lift-move.js";
import { applyProposalWithAutonomy, revertDecision } from "../dist/domain/brain/autonomy-service.js";
import { thisWeekPlanDayMap } from "../dist/repo/plan-selection.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import { mondayOf } from "../dist/lib/dates.js";

const TODAY = localDateISO();
// The Monday ahead, so a test never depends on the weekday it runs on.
const MON = addDaysISO(mondayOf(TODAY), 7);
const at = (n) => addDaysISO(MON, n);

const item = (exercise, extra = {}) => ({ exercise, sets: 3, rep_low: 6, rep_high: 8, target_weight: 100, ...extra });
const DAYS = [
  ["Push", "Chest and shoulders", [item("Barbell Bench Press"), item("Overhead Press"), item("Lateral Raise", { sets: 4, target_weight: 15, note: "slow" })]],
  ["Lower A", "Squat", [item("Back Squat", { sets: 5, target_weight: 185 }), item("Romanian Deadlift"), item("Standing Calf Raise")]],
  ["Pull", "Back", [item("Barbell Row"), item("Lat Pulldown")]],
  ["Lower B", "Hinge", [item("Deadlift", { target_weight: 225 }), item("Leg Press")]],
  ["Full Body", "Everything", [item("Incline Dumbbell Press"), item("Seated Cable Row")]],
];
function seed({ sessions = 4, dows = [1, 2, 4, 5] } = {}) {
  DAYS.slice(0, sessions).forEach(([name, focus, items], i) => repo.savePlanDay(i + 1, name, focus, items));
  if (dows) repo.setProfile({ strength_schedule: { days: dows.map((dow) => ({ dow })), source: "chat" } });
}
const week = (date) => Object.fromEntries([...thisWeekPlanDayMap(date).map].map(([dow, d]) => [dow, d.name]));
// Live a week as laid, so the ring has a log to walk on.
const live = (n) => {
  for (const [dow, name] of Object.entries(week(at(n)))) {
    const main = DAYS.find((d) => d[0] === name)[2][0];
    repo.logSetByName({ date: at(n + Number(dow) - 1), exercise: main.exercise, weight: main.target_weight, reps: 6 });
  }
};
const items = () => JSON.stringify(db.prepare(`SELECT * FROM plan_items ORDER BY id`).all());
const stored = () => repo.getProfile().strength_schedule_json;

test("squats on Monday, not Tuesday: the two days trade, for good, and nothing else changes", () => {
  seed();
  const rows = items();
  const before = stored();
  assert.deepEqual(week(MON), { 1: "Push", 2: "Lower A", 4: "Pull", 5: "Lower B" });
  const out = moveTraining({ what: "squats", from: 2, to: 1, words: "I want squats on Monday, not Tuesday", today: MON });
  assert.equal(out.ok, true, out.error);
  for (const n of [0, 7, 14]) assert.deepEqual(week(at(n)), { 1: "Lower A", 2: "Push", 4: "Pull", 5: "Lower B" });
  assert.equal(items(), rows);
  assert.match(out.sentence, /Lower A \(Back Squat\) is on Monday from this week on, and Push takes Tuesday; everything else stays/);
  assert.equal(revertDecision(out.decision_id).ok, true);
  assert.equal(stored(), before);
  assert.deepEqual(week(MON), { 1: "Push", 2: "Lower A", 4: "Pull", 5: "Lower B" });
});

test("one week only: the week after is the usual one by itself", () => {
  seed();
  const out = moveTraining({ what: null, from: 2, to: 5, scope: "this_week", today: MON });
  assert.equal(out.ok, true, out.error);
  assert.deepEqual(week(MON), { 1: "Push", 2: "Lower B", 4: "Pull", 5: "Lower A" });
  assert.deepEqual(week(at(7)), { 1: "Push", 2: "Lower A", 4: "Pull", 5: "Lower B" });
  assert.match(out.sentence, /for this week only/);
  // Lived that way, the ring still carries on as if nothing had moved.
  live(0);
  assert.deepEqual(week(at(7)), { 1: "Push", 2: "Lower A", 4: "Pull", 5: "Lower B" });
});

test("more sessions than lifting days: the moved one keeps its weekday, the others keep taking turns", () => {
  seed({ sessions: 5 });
  assert.equal(moveTraining({ what: "Back Squat", to: 1, today: MON }).ok, true);
  assert.deepEqual(week(MON), { 1: "Lower A", 2: "Push", 4: "Pull", 5: "Lower B" });
  const later = [7, 14, 21, 28].map((n) => {
    live(n - 7);
    return week(at(n));
  });
  for (const w of later) {
    assert.equal(w[1], "Lower A");
    assert.equal(new Set(Object.values(w)).size, 4, JSON.stringify(w));
  }
  assert.equal(new Set(later.flatMap((w) => Object.values(w))).size, 5, "every session still comes round");
});

test("a weekday they do not lift on: the day moves and the count of lifting days stays", () => {
  seed();
  const out = moveTraining({ what: "Lower B", to: 6, today: MON });
  assert.equal(out.ok, true, out.error);
  assert.deepEqual(week(MON), { 1: "Push", 2: "Lower A", 4: "Pull", 6: "Lower B" });
  assert.deepEqual(repo.getStrengthSchedule().days.map((d) => d.dow).sort(), [1, 2, 4, 6]);
  assert.match(out.sentence, /Friday has no lifting now/);
});

test("a smaller lift moves alone with its sets, load and note; Undo brings it home", () => {
  seed();
  const rows = items();
  const out = moveTraining({ what: "lateral raises", from: 1, to: 4, today: MON });
  assert.equal(out.moved, "lift", out.error);
  const moved = repo.getPlan().find((d) => d.name === "Pull").items.at(-1);
  assert.deepEqual([moved.exercise, moved.sets, moved.target_weight, moved.note], ["Lateral Raise", 4, 15, "slow"]);
  assert.equal(repo.getPlan().find((d) => d.name === "Push").items.length, 2);
  assert.deepEqual(week(MON), { 1: "Push", 2: "Lower A", 4: "Pull", 5: "Lower B" });
  assert.equal(revertDecision(out.decision_id).ok, true);
  assert.equal(items(), rows);
});

test("when sessions take turns, a moved lift is said to go with its session, and when that is", () => {
  seed({ sessions: 5 });
  const out = moveTraining({ what: "lateral raises", from: 1, to: 4, today: MON });
  assert.match(out.sentence, /Lateral Raise is part of Pull now instead of Push, next on Thursday \d\d\/\d\d; same sets/);
});

test("the real cost is said: heavy legs the day after a hard ski day", () => {
  seed();
  repo.setProfile({ endurance_schedule: { days: [{ dow: 0, kind: "ski" }], note: "skiing every Sunday", source: "chat" } });
  const out = moveTraining({ what: "squats", to: 1, today: MON });
  assert.match(out.sentence, /heavy legs on Monday, the day after your ski/i);
});

test("what cannot move is refused in one sentence and changes nothing", () => {
  seed();
  const before = [stored(), items()].join();
  for (const input of [
    { what: "squats", from: 1, to: 2 },
    { what: "kettlebell juggling", to: 2 },
    { what: "Lateral Raise", to: 3 },
    { what: null, from: 3, to: 1 },
    { what: "squats", to: 1, scope: "this_week", today: at(2) },
  ]) {
    const out = moveTraining({ today: MON, ...input });
    assert.equal(out.ok, false, JSON.stringify(out));
    assert.match(out.error, /nothing (?:moved|had to move)/i);
  }
  assert.equal([stored(), items()].join(), before);
});

test("said mid-week about days already gone, it starts next week and leaves this one alone", () => {
  seed();
  const thursday = at(3);
  const out = moveTraining({ what: "squats", to: 1, today: thursday });
  assert.match(out.sentence, /from next week on/);
  assert.deepEqual(week(thursday), { 1: "Push", 2: "Lower A", 4: "Pull", 5: "Lower B" });
  assert.deepEqual(week(at(7)), { 1: "Lower A", 2: "Push", 4: "Pull", 5: "Lower B" });
});

test("a newly stated lifting week is a new deal; an unrelated note keeps the move", () => {
  seed();
  moveTraining({ what: "squats", to: 1, today: MON });
  repo.setProfile({ strength_schedule: { ...repo.getStrengthSchedule(), note: "mornings" } });
  assert.equal(week(MON)[1], "Lower A");
  repo.setProfile({ strength_schedule: { days: [{ dow: 1 }, { dow: 3 }, { dow: 5 }], source: "chat" } });
  assert.equal(repo.getLiftPlacement(), null);
});

test("lifting on one more weekday than the move was laid for never leaves a day empty", () => {
  seed({ dows: null });
  // Four sessions, laid on four days by the move; a fifth weekday is lived in since.
  repo.setProfile({ strength_schedule: { days: [1, 2, 4, 5].map((dow) => ({ dow })), source: "chat" } });
  moveTraining({ what: "squats", to: 1, today: MON });
  const stored = JSON.parse(repo.getProfile().strength_schedule_json);
  stored.days.push({ dow: 6 });
  db.prepare("UPDATE profile SET strength_schedule_json = ? WHERE id = 1").run(JSON.stringify(stored));
  assert.equal(Object.keys(week(at(7))).length, 5);
});

test("who is asking for a move, and who is only talking", () => {
  for (const yes of [
    "I want squats on Monday, not Tuesday",
    "Can you move leg day to Friday?",
    "could you please swap push and pull this week?",
    "put deadlifts on Thursday",
    "I'd rather do my pull session Wednesday",
  ])
    assert.equal(asksToMoveTraining(yes), true, yes);
  for (const no of ["Should I move squats to Monday?", "What if squats were on Monday?", "I squatted Monday this time", ""])
    assert.equal(asksToMoveTraining(no), false, no);
});

test("a day it only has by its turn becomes its own when they ask", () => {
  seed({ sessions: 5 });
  live(0);
  assert.equal(week(at(7))[1], "Full Body");
  const saturday = at(5);
  const out = moveTraining({ what: "incline press", to: 1, today: saturday });
  assert.equal(out.ok, true, out.error);
  assert.match(out.sentence, /Full Body \(Incline Dumbbell Press\) is on Monday every week from next week on/);
  live(7);
  assert.equal(week(at(14))[1], "Full Body");
  assert.equal(moveTraining({ what: "incline press", to: 1, today: saturday }).ok, false);
});

test("a dinner is a reason, not a meal; a yes answers the coach's own offer and nothing else", () => {
  const gate = (message, prior = null) => chatActionGates({ message, priorAssistant: { message: prior } }).moveTraining;
  assert.equal(gate("can you swap wednesday and thursday this week? got a dinner"), true);
  const offer = "Want me to put squats on Wednesday and Lower B on Thursday, just for this week?";
  assert.equal(gate("yes please", offer), true);
  assert.equal(gate("the standing ones", "Which calf raises? I can move either one to Saturday."), true);
  assert.equal(gate("could my heavy squats sit earlier in the week, maybe wednesday?"), true);
  assert.equal(gate("yep do it", "Yes, Wednesday suits them. Tell me to go ahead.\n\nNothing moved. Say which lift or day you want where."), true);
  assert.equal(gate("no, leave it", offer), false);
  assert.equal(gate("yes please", "Want me to log that as a snack?"), false);
  assert.equal(gate("had eggs", null), false);
  assert.equal(asksToMoveTrainingInContext("yes", () => null), false);
});

test("a rebuild that would lose a lifting day waits for a yes, unless they asked for fewer", () => {
  const four = DAYS.slice(0, 4).map(([name, focus, list], i) => ({ day_number: i + 1, name, focus, items: list }));
  const route = (asked_in) => {
    seed({ sessions: 5, dows: null });
    const proposal = repo.createProposal("stub", "chat: restructure", "", { summary: "a new week", days: four });
    return applyProposalWithAutonomy(proposal.id, { requested_tier: "announce", explicit_user_request: true, asked_in });
  };
  const held = route("rebuild my week around the bench");
  assert.equal(held.decision.status, "review", JSON.stringify(held).slice(0, 400));
  assert.match(JSON.stringify(held.decision), /four lifting sessions where you have five now/);
  assert.notEqual(route("make it four days a week").decision.status, "review");
  assert.notEqual(route("drop a day please").decision.status, "review");
});

test("the same muscles two days running, or one session twice, gets one calm line", () => {
  repo.savePlanDay(1, "Push", "Chest", [item("Barbell Bench Press")]);
  repo.savePlanDay(2, "Pull", "Back", [item("Barbell Row")]);
  repo.savePlanDay(3, "Upper", "Chest again", [item("Incline Dumbbell Press")]);
  repo.setProfile({ strength_schedule: { days: [1, 3, 5].map((dow) => ({ dow })), source: "chat" } });
  assert.deepEqual(week(MON), { 1: "Push", 3: "Pull", 5: "Upper" });
  const near = moveTraining({ what: "Upper", to: 2, scope: "this_week", today: MON });
  assert.match(near.sentence, /everything else stays as it was\. That works your chest on both Monday and Tuesday, so the second day may feel heavier\.$/);
  const clear = moveTraining({ what: "Upper", to: 6, scope: "this_week", today: MON });
  assert.match(clear.sentence, /everything else stays as it was\.$/);
  for (const out of [near, clear]) assert.equal(violatesReadingGrammar(out.sentence), null);
});

test("a short plan's session landing beside its own repeat says so", () => {
  seed({ sessions: 1, dows: [1, 5] });
  assert.deepEqual(week(MON), { 1: "Push", 5: "Push" });
  const out = moveTraining({ what: null, from: 5, to: 2, scope: "this_week", today: MON });
  assert.match(out.sentence, /That puts Push on Monday and again on Tuesday\.$/);
});
