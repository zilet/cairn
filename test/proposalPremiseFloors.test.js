// The asks that must never slip: a clinician ask at its first routing, one ask per lift however
// old the ask is, what counts as harder work, and how much an agent may add. Invented data.
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { rereadConferenceFloor } from "../dist/domain/brain/thaw-rereads.js";
import {
  adoptOrphanedDrafts,
  applyDueAnnouncedDecisions,
  applyProposalWithAutonomy,
} from "../dist/domain/brain/autonomy-service.js";
import { brainChangesRead } from "../dist/domain/brain/changes-feed.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { askIsQuiet } from "../dist/repo/standing-asks.js";
import { clockAt, MONTH_START, seedMonthPlan, slot, startClock } from "./_premiseMonth.js";
import { repo } from "./_seed.js";

afterEach(() => mock.timers.reset());

const BENCH = "Bench Press";
const ROW = "Barbell Row";
const longer = { rep_low: 8, rep_high: 12 };

function begin(lead_mode = "lead") {
  startClock();
  repo.setSettings({ lead_mode, training_drive: "steady" });
  seedMonthPlan();
}
const draft = (summary, list, instruction = "case conference: how is it going?") =>
  repo.createProposal("case_conference", instruction, "", {
    summary,
    rationale: `${summary}, said by the team.`,
    changes: list.map(([day_number, exercise, change]) => ({ day_number, exercise, reason: "Fresh.", ...change })),
  });
const ask = (p, input = {}) => applyProposalWithAutonomy(Number(p.id), { requested_tier: "ask", ...input });
const parsed = (p) => repo.getProposal(p.id).parsed;
const waiting = () => repo.listBrainDecisions({ status: "review", limit: 50 });
const fresh = (p) => repo.verifyProposalEvidenceFreshness(parsed(p), localDateISO());
const engineSets = (exercise, load) => repo.updateTarget(slot(exercise).day_number, exercise, load);
const benchOnBothDays = () => {
  const plan = repo.getPlan();
  plan[1].items.push({ exercise: BENCH, sets: 3, rep_low: 6, rep_high: 10, target_weight: 115 });
  repo.replacePlan(plan);
};

// ---------- a floored ask keeps its words from the first moment ----------

const MEDICATION = "Ease off until the medication change is reviewed";

for (const [how, input] of [
  ["clinical", { clinical: true }],
  ["a refused floor", { clamp_refused: true }],
  ["a lock", { user_locked: true }],
])
  test(`a draft on a floor is not trimmed at its first routing (${how})`, () => {
    begin();
    const p = draft(MEDICATION, [
      [1, BENCH, longer],
      [1, ROW, longer],
    ]);
    engineSets(BENCH, 160);
    applyProposalWithAutonomy(Number(p.id), input);
    for (let day = 1; day <= 3; day++) {
      clockAt(addDaysISO(MONTH_START, day));
      adoptOrphanedDrafts();
      applyDueAnnouncedDecisions(localDateISO());
    }
    assert.equal(parsed(p).summary, MEDICATION);
    assert.equal(parsed(p).changes.length, 2);
    assert.notEqual(repo.getProposal(p.id).status, "applied");
    assert.equal(slot(ROW).rep_low, 6);
  });

test("a draft on a floor is not requoted across a load step either", () => {
  begin();
  const words = "Medication change under review: bench stays at 135 lb";
  const p = draft(words, [[1, BENCH, { target_weight: 135, ...longer }]]);
  engineSets(BENCH, 140);
  applyProposalWithAutonomy(Number(p.id), { clinical: true });
  assert.equal(parsed(p).summary, words);
  assert.equal(parsed(p).changes[0].target_weight, 135);
});

test("the floor re-read never lifts a floor from words the server composed or requoted", () => {
  begin();
  const p = draft("Bench for longer sets", [[1, BENCH, longer]]);
  const held = applyProposalWithAutonomy(Number(p.id), { clinical: true }).decision;
  const inputs = () => ({ conflicts: [], markers: [] });
  for (const truth of [{ recomposed: true }, { premise: { ...parsed(p).proposal_truth.premise, rebased: true } }]) {
    const proposal = { ...repo.getProposal(p.id) };
    proposal.parsed = { ...proposal.parsed, proposal_truth: { ...proposal.parsed.proposal_truth, ...truth } };
    assert.equal(rereadConferenceFloor(held, held.context, proposal, inputs), null);
  }
  assert.equal(repo.getBrainDecision(held.id).autonomy_tier, "clinician");
});

// ---------- one ask per lift ----------

for (const mode of ["announce_first", "review_everything"])
  test(`a twelve-day-old ask still takes the newer copy in (${mode})`, () => {
    begin(mode);
    const first = draft("Longer sets for the row", [[1, ROW, longer]]);
    const held = ask(first);
    clockAt(addDaysISO(MONTH_START, 12));
    const routed = ask(draft("Even longer sets for the row", [[1, ROW, { rep_low: 10, rep_high: 14 }]]));
    assert.equal(routed.decision.id, held.decision.id);
    assert.equal(waiting().length, 1);
    assert.equal(parsed(first).changes[0].rep_high, 14);
  });

test("a lift on two plan days is two asks, and each says its day", () => {
  begin("announce_first");
  benchOnBothDays();
  const first = draft("Bench and row", [
    [1, BENCH, { target_weight: 140 }],
    [1, ROW, longer],
  ]);
  ask(first);
  const second = draft("Bench on the other day", [[2, BENCH, { target_weight: 120 }]]);
  ask(second);
  assert.equal(waiting().length, 2);
  assert.equal(parsed(first).changes.length, 2);
  ask(draft("Row eases", [[1, ROW, { rep_low: 3, rep_high: 5 }]]));
  assert.equal(parsed(first).summary, "Move Bench Press on day 1 from 135 lb to 140 lb.");
});

// ---------- what counts as harder ----------

test("a higher rep floor waits when the last session missed the present one", () => {
  begin();
  const p = draft("Longer sets", [[1, BENCH, longer]]);
  const lighter = draft("Longer and lighter", [[1, BENCH, { ...longer, target_weight: 115 }]]);
  const shorter = draft("Shorter sets", [[1, BENCH, { rep_low: 4, rep_high: 6 }]]);
  for (const reps of [4, 3, 2])
    repo.logSetByName({ exercise: BENCH, weight: 135, reps, date: MONTH_START, day_number: 1 });
  assert.equal(fresh(p).premise.change, "missed");
  assert.equal(fresh(lighter).status, "current");
  assert.equal(fresh(shorter).status, "current");
});

test("more seconds wait when no set reached the present ones", () => {
  begin();
  repo.upsertExercise({ name: "Plank", muscle_group: "core", mode: "timed" });
  const plan = repo.getPlan();
  plan[0].items.push({ exercise: "Plank", sets: 3, target_seconds: 45 });
  repo.replacePlan(plan);
  const p = draft("A longer plank", [[1, "Plank", { target_seconds: 60 }]]);
  const hold = (seconds, date) => repo.logSetByName({ exercise: "Plank", duration_sec: seconds, date, day_number: 1 });
  hold(30, MONTH_START);
  hold(25, MONTH_START);
  assert.equal(fresh(p).premise.change, "missed");
  clockAt(addDaysISO(MONTH_START, 2));
  hold(46, addDaysISO(MONTH_START, 2));
  assert.equal(fresh(p).status, "current");
});

// ---------- when an ask goes quiet, and what Today shows ----------

test("three repeats within a week do not quiet an ask; the seventh day does", () => {
  begin("announce_first");
  const first = draft("Row", [[1, ROW, longer]]);
  ask(first);
  for (const day of [1, 2, 3, 4]) {
    clockAt(addDaysISO(MONTH_START, day));
    ask(draft("Row", [[1, ROW, longer]]));
  }
  assert.equal(askIsQuiet(parsed(first)), false);
  clockAt(addDaysISO(MONTH_START, 7));
  adoptOrphanedDrafts();
  assert.equal(askIsQuiet(parsed(first)), true);
});

test("what the person asked for never goes quiet", () => {
  begin("review_everything");
  const typed = repo.createProposal("stub", "give me longer rows please", "", {
    summary: "Row",
    changes: [{ day_number: 1, exercise: ROW, ...longer, reason: "They asked." }],
  });
  ask(typed);
  const flagged = draft("Bench", [[1, BENCH, longer]]);
  ask(flagged, { explicit_user_request: true, clamp_refused: false });
  for (const day of [22, 30]) {
    clockAt(addDaysISO(MONTH_START, day));
    adoptOrphanedDrafts();
  }
  for (const p of [typed, flagged]) assert.equal(askIsQuiet(parsed(p)), false);
});

test("Today shows the oldest open ask first, and says several above three", () => {
  begin("review_everything");
  const card = () => {
    const agenda = repo.todayAgenda();
    return [...agenda.primary, ...agenda.more].find((c) => c.id === "draft-proposals");
  };
  const oldest = draft("Row", [[1, ROW, longer]]);
  ask(oldest);
  for (const [day, lift] of [
    [1, BENCH],
    [1, "Overhead Press"],
  ]) {
    clockAt(addDaysISO(MONTH_START, 1));
    ask(draft(lift, [[day, lift, longer]]));
  }
  assert.equal(card().title, "3 plan changes are waiting");
  assert.equal(card().action.payload.proposal_id, oldest.id);
  ask(draft("Squat", [[2, "Back Squat", longer]]));
  assert.equal(card().title, "Several plan changes are waiting");
  assert.equal(card().action.payload.proposal_id, oldest.id);
});

// ---------- how many sets an agent may add ----------

const logHabit = (sets, exercise = BENCH) => {
  for (const back of [5, 12, 19, 26])
    for (let s = 0; s < sets; s++)
      repo.logSetByName({ exercise, weight: 135, reps: 9, rir: 2, date: addDaysISO(MONTH_START, -back) });
};

test("no habit on record, no added set, and the feed says nothing of it", () => {
  begin();
  const p = draft("A set for the bench", [[1, BENCH, { sets: 4 }]]);
  const routed = applyProposalWithAutonomy(Number(p.id), { requested_tier: "announce" });
  assert.equal(routed.retired, "superseded_set_bound");
  assert.equal(slot(BENCH).sets, 3);
  assert.deepEqual(brainChangesRead().set_aside, []);
});

test("one set above the habit is added, though 1.2x of three rounds back to three", () => {
  begin();
  logHabit(3);
  const p = draft("Sets for the bench", [[1, BENCH, { sets: 5 }]]);
  const routed = applyProposalWithAutonomy(Number(p.id), { requested_tier: "announce" });
  clockAt(routed.effective_date, 7);
  applyDueAnnouncedDecisions(routed.effective_date);
  assert.equal(slot(BENCH).sets, 4);
});

test("two raises in one draft share the group's week", () => {
  begin();
  repo.upsertExercise({ name: "Pec Deck", muscle_group: "chest", mode: "reps" });
  const plan = repo.getPlan();
  plan[0].items.push({ exercise: "Pec Deck", sets: 2, rep_low: 8, rep_high: 12, target_weight: 60 });
  repo.replacePlan(plan);
  logHabit(3);
  logHabit(2, "Pec Deck");
  const p = draft("Two more", [
    [1, BENCH, { sets: 4 }],
    [1, "Pec Deck", { sets: 3 }],
  ]);
  applyProposalWithAutonomy(Number(p.id), { requested_tier: "announce" });
  assert.deepEqual(
    parsed(p).changes.map((c) => c.exercise),
    [BENCH],
    "five a week is the habit, so six is the most"
  );
});

test("five is the most sets a lift may reach", () => {
  begin();
  logHabit(5);
  const p = draft("Two more sets", [
    [1, BENCH, { sets: 9 }],
    [1, ROW, longer],
  ]);
  const routed = applyProposalWithAutonomy(Number(p.id), { requested_tier: "announce" });
  assert.equal(parsed(p).changes[0].sets, 5);
  assert.match(parsed(p).summary, /from 3 to 5 sets/);
  clockAt(routed.effective_date, 7);
  applyDueAnnouncedDecisions(routed.effective_date);
  assert.equal(slot(BENCH).sets, 5);
});

test("a rep range beside a refused set stands without it, and their own ask is theirs", () => {
  begin();
  const p = draft("Longer and one more", [[1, BENCH, { ...longer, sets: 4 }]]);
  applyProposalWithAutonomy(Number(p.id), { requested_tier: "announce" });
  assert.equal(parsed(p).changes[0].sets, undefined);
  assert.equal(parsed(p).changes[0].rep_high, 12);
  const theirs = repo.createProposal("chat", "chat: five sets of row", "", {
    summary: "Row at five sets",
    changes: [{ day_number: 1, exercise: ROW, sets: 5, reason: "They asked." }],
  });
  applyProposalWithAutonomy(Number(theirs.id), { explicit_user_request: true });
  assert.equal(slot(ROW).sets, 5);
});

test("a full week for the group, or an affirmed cut, adds no set", () => {
  const raise = () => {
    logHabit(5);
    const p = draft("Sets", [
      [1, BENCH, { sets: 5 }],
      [1, ROW, longer],
    ]);
    applyProposalWithAutonomy(Number(p.id), { requested_tier: "announce" });
    return parsed(p).changes.map((c) => c.sets ?? null);
  };
  begin();
  const plan = repo.getPlan();
  const flies = ["Cable Crossover", "Pec Deck", "Chest Fly Machine", "Dumbbell Fly"];
  for (const name of flies) {
    repo.upsertExercise({ name, muscle_group: "chest", mode: "reps" });
    plan[1].items.push({ exercise: name, sets: 4, rep_low: 8, rep_high: 12, target_weight: 30 });
  }
  repo.replacePlan(plan);
  repo.setProfile({ strength_schedule: { days: [{ dow: 1 }, { dow: 2 }] } });
  for (const name of flies) logHabit(4, name);
  assert.deepEqual(raise(), [4, null], "nineteen chest sets leave room for one");
  seedMonthPlan();
  repo.setProfile({ goal_mode: "lose", goal_weight_lb: 140 });
  assert.deepEqual(raise(), [null]);
});

test("a floored ask and the person's own are never bounded in place", () => {
  begin("review_everything");
  const floored = draft("Another set while the medication settles", [[1, BENCH, { sets: 5 }]]);
  applyProposalWithAutonomy(Number(floored.id), { clinical: true });
  const theirs = draft("Row sets", [[1, ROW, { sets: 5 }]]);
  applyProposalWithAutonomy(Number(theirs.id), { explicit_user_request: true, requested_tier: "ask" });
  adoptOrphanedDrafts();
  for (const p of [floored, theirs]) {
    assert.equal(repo.getProposal(p.id).status, "draft");
    assert.equal(parsed(p).changes[0].sets, 5);
  }
});

test("the answer to a question they asked is not the team's own idea", () => {
  begin("review_everything");
  const answer = repo.createProposal("what-if", "what if: a fourth set of bench", "", {
    summary: "A fourth set of bench",
    changes: [{ day_number: 1, exercise: BENCH, sets: 4 }],
  });
  ask(answer);
  assert.equal(repo.getProposal(answer.id).status, "draft");
  assert.equal(parsed(answer).changes[0].sets, 4);
});
