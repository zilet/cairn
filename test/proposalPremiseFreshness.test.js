// A draft is judged by what it rests on (repo/proposal-premise.ts), never by whether anything
// at all happened since. Invented plan, invented numbers.
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import {
  adoptOrphanedDrafts,
  applyDueAnnouncedDecisions,
  applyProposalWithAutonomy,
} from "../dist/domain/brain/autonomy-service.js";
import { brainChangesRead } from "../dist/domain/brain/changes-feed.js";
import { PREMISE_SET_ASIDE } from "../dist/domain/brain/premise-words.js";
import { replacePlanByPerson, savePlanDayByPerson } from "../dist/domain/training/plan-save-use-case.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import { proposalPremise } from "../dist/repo/proposal-premise.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { clockAt, MONTH_START, seedMonthPlan, slot, startClock, syncWatch, trainDay } from "./_premiseMonth.js";
import { db, legacyDraft, repo } from "./_seed.js";

afterEach(() => mock.timers.reset());

const BENCH = "Bench Press";
const ROW = "Barbell Row";

function begin(lead_mode = "lead") {
  startClock();
  repo.setSettings({ lead_mode, training_drive: "steady" });
  seedMonthPlan();
}

function benchDraft(change = { target_weight: 140 }, extra = {}) {
  const load = change.target_weight;
  return repo.createProposal("stub", extra.instruction ?? repo.AUTO_EVOLUTION_INSTRUCTION, "", {
    summary: load ? `Take ${BENCH} from 135 to ${load} lb` : `A change for ${BENCH}`,
    rationale: "The last sessions left room.",
    changes: [{ day_number: 1, exercise: BENCH, reason: "Room above the current load.", ...change }],
  });
}

const conference = (change) =>
  repo.createProposal("case_conference", "case conference: how is the week going?", "", {
    summary: "A steadier rep range",
    rationale: "The team agreed on it.",
    changes: [change],
  });
const ask = (p) => applyProposalWithAutonomy(Number(p.id), { requested_tier: "ask" });
const announce = (p) => applyProposalWithAutonomy(Number(p.id), { requested_tier: "announce" });
const fresh = (p) => repo.verifyProposalEvidenceFreshness(repo.getProposal(p.id).parsed, localDateISO());
const waiting = () => repo.listBrainDecisions({ status: "review", limit: 50 });
const receipt = (p) =>
  repo
    .listBrainDecisions({ status: "superseded", limit: 100 })
    .find((d) => d.context?.thaw_receipt === true && d.source_ref_key === String(p.id));
/** The engine's own write to one slot, the way an earned step lands. */
const engineSets = (exercise, target_weight) => repo.updateTarget(slot(exercise).day_number, exercise, target_weight);
const land = (routed) => {
  clockAt(routed.effective_date, 7);
  return applyDueAnnouncedDecisions(routed.effective_date);
};

// ---------- what never makes a draft stale ----------

test("the server writes the premise from the payload; an agent's own is thrown away", () => {
  begin();
  const p = repo.createProposal("stub", "auto: a read", "", {
    summary: "A step",
    proposal_truth: { premise: { version: 1, items: [], lifts: [], facts: [] } },
    changes: [{ day_number: 1, exercise: BENCH, target_weight: 140, reason: "Room." }],
  });
  const premise = proposalPremise(repo.getProposal(p.id).parsed);
  assert.equal(premise.items.length, 1);
  assert.equal(premise.items[0].before.target_weight, 135);
  assert.deepEqual(
    premise.facts.map((f) => f.name),
    ["mesocycle.deload_due", "cut.pressure"]
  );
});

test("sessions, syncs and check-ins never stale a draft; it lands at its boundary", () => {
  begin();
  const p = benchDraft({ rep_low: 5, rep_high: 8 });
  const routed = announce(p);
  trainDay(1, MONTH_START);
  syncWatch(MONTH_START);
  repo.addCheckin(MONTH_START, { energy: 3, sleep_feel: 4 });
  repo.logWeight(149, MONTH_START);
  assert.equal(fresh(p).status, "current");
  assert.deepEqual(land(routed).applied, [routed.decision.id]);
  assert.equal(slot(BENCH).rep_low, 5);
});

test("an engine step on an unrelated lift is no change", () => {
  begin();
  const p = benchDraft();
  engineSets(ROW, 120);
  assert.equal(fresh(p).status, "current");
  assert.equal(fresh(p).premise.status, "current");
});

test("a legacy draft without a premise keeps the whole-picture gate", () => {
  begin();
  const p = legacyDraft(benchDraft());
  trainDay(1, MONTH_START);
  assert.deepEqual(fresh(p).changed_components, ["training"]);
});

// ---------- what does ----------

test("the person's own edit of the targeted slot always wins", () => {
  begin();
  const p = benchDraft();
  const routed = announce(p);
  repo.updateTarget(1, BENCH, 130, undefined, { by: "person" });
  const due = land(routed);
  assert.deepEqual(due.applied, []);
  assert.equal(slot(BENCH).target_weight, 130);
  assert.equal(repo.getProposal(p.id).status, "superseded");
  assert.ok(receipt(p));
});

test("a one-step edit by the person is their number, never followed as the engine's step", () => {
  begin();
  const p = benchDraft();
  const routed = announce(p);
  repo.updateTarget(1, BENCH, 140, undefined, { by: "person" });
  assert.deepEqual(land(routed).applied, []);
  assert.equal(slot(BENCH).target_weight, 140);
});

for (const [how, edit] of [
  [
    "one day",
    () => {
      const day = repo.getPlanDay(2);
      savePlanDayByPerson(
        2,
        day.name,
        null,
        day.items.map((i) => ({ ...i, sets: 2 }))
      );
    },
  ],
  [
    "the whole week",
    () =>
      replacePlanByPerson(
        repo.getPlan().map((d) => ({ ...d, items: d.items.map((i) => (i.exercise === ROW ? { ...i, sets: 2 } : i)) }))
      ),
  ],
])
  test(`nothing drafted lands on a plan the person edited since (${how}), and the line says so`, () => {
    begin();
    const p = benchDraft();
    const routed = announce(p);
    edit();
    assert.deepEqual(land(routed).applied, []);
    assert.equal(slot(BENCH).target_weight, 135);
    assert.equal(receipt(p).action.outcome, "superseded_person_edit");
  });

test("saving the plan back unchanged is not an edit", () => {
  begin();
  const p = benchDraft();
  const day = repo.getPlanDay(2);
  savePlanDayByPerson(2, day.name, day.focus, day.items);
  assert.equal(fresh(p).status, "current");
});

test("an unrelated edit of theirs leaves an ask waiting on them where it is", () => {
  begin("announce_first");
  const p = benchDraft({ rep_low: 5, rep_high: 8 });
  const held = ask(p);
  repo.updateTarget(2, "Back Squat", 175, undefined, { by: "person" });
  clockAt(addDaysISO(MONTH_START, 1));
  adoptOrphanedDrafts();
  assert.deepEqual(
    waiting().map((d) => d.id),
    [held.decision.id]
  );
  assert.equal(repo.getProposal(p.id).status, "draft");
});

for (const [what, happen, outcome] of [
  [
    "a pain report in the area it trains",
    () => repo.reportTrainingSymptom({ area_text: "left shoulder", onset_on: localDateISO() }),
    "superseded_new_pain",
  ],
  [
    "an injury in the area it trains",
    () =>
      repo.addContextEvent({
        kind: "injury",
        title: "Left shoulder strain",
        start_date: localDateISO(),
        meta: { area: "shoulder" },
      }),
    "superseded_new_pain",
  ],
  [
    "an illness",
    () => repo.addContextEvent({ kind: "life_event", title: "Down with the flu", start_date: localDateISO() }),
    "superseded_illness",
  ],
]) {
  test(`${what} stops a scheduled draft`, () => {
    begin();
    const p = benchDraft();
    const routed = announce(p);
    happen();
    assert.deepEqual(land(routed).applied, []);
    assert.equal(slot(BENCH).target_weight, 135);
    assert.equal(receipt(p).action.outcome, outcome);
  });
  test(`${what} withdraws a waiting ask`, () => {
    begin("announce_first");
    const p = benchDraft();
    ask(p);
    happen();
    adoptOrphanedDrafts();
    assert.equal(waiting().length, 0);
    assert.equal(receipt(p).action.outcome, outcome);
  });
}

test("a pain somewhere else, and one already known when it was written, change nothing", () => {
  begin();
  repo.reportTrainingSymptom({ area_text: "left shoulder", onset_on: localDateISO() });
  const p = benchDraft();
  repo.reportTrainingSymptom({ area_text: "right ankle", onset_on: localDateISO() });
  assert.equal(fresh(p).status, "current");
});

// ---------- one ordinary step under it ----------

test("one engine step on the targeted lift is followed: same change, from the new load", () => {
  begin();
  // History that supports the load, so the apply clamp has something to stand on.
  trainDay(1, addDaysISO(MONTH_START, -3));
  const p = benchDraft();
  const routed = announce(p);
  engineSets(BENCH, 140);
  assert.deepEqual(land(routed).applied, [routed.decision.id]);
  assert.equal(slot(BENCH).target_weight, 145);
  const stored = repo.getProposal(p.id).parsed;
  assert.equal(stored.changes[0].target_weight, 145);
  assert.equal(proposalPremise(stored).rebased, true);
  assert.match(stored.summary, /from 140 to 145 lb/);
  const decision = repo.getBrainDecision(routed.decision.id);
  assert.equal(decision.context.rebased, true);
  assert.match(decision.summary, /from 140 to 145 lb/);
});

test("a followed step never passes the apply clamp", () => {
  begin();
  trainDay(1, addDaysISO(MONTH_START, -3));
  const p = benchDraft({ target_weight: 300 });
  const routed = announce(p);
  engineSets(BENCH, 140);
  land(routed);
  const direct = slot(BENCH).target_weight;
  assert.ok(direct < 200, `clamped, not ${direct}`);
});

test("more than one step under it is a changed week", () => {
  begin();
  const p = benchDraft();
  const routed = announce(p);
  engineSets(BENCH, 155);
  assert.deepEqual(land(routed).applied, []);
  assert.equal(slot(BENCH).target_weight, 155);
  assert.equal(receipt(p).action.outcome, "superseded_week_changed");
});

test("an ask follows the step in place: same row, new numbers", () => {
  begin("announce_first");
  const p = benchDraft();
  const held = ask(p);
  engineSets(BENCH, 140);
  adoptOrphanedDrafts();
  const [only, ...rest] = waiting();
  assert.equal(rest.length, 0);
  assert.equal(only.id, held.decision.id);
  assert.match(only.summary, /from 140 to 145 lb/);
});

// ---------- a named fact ----------

/** Flip a fact as the draft recorded it: the draft was written when the week read otherwise. */
function flipFact(id) {
  const parsed = JSON.parse(
    db.prepare(`SELECT parsed_json FROM plan_proposals WHERE id = ?`).get(Number(id)).parsed_json
  );
  parsed.proposal_truth.premise.facts[0].value = "true";
  db.prepare(`UPDATE plan_proposals SET parsed_json = ? WHERE id = ?`).run(JSON.stringify(parsed), Number(id));
}

test("a fact flips: read again once, then set aside with a line in the feed", () => {
  begin();
  const p = benchDraft();
  const first = announce(p);
  flipFact(p.id);
  // Something is already logged that morning, so the fresh copy waits for the next boundary.
  clockAt(first.effective_date, 6);
  trainDay(2, first.effective_date);
  assert.deepEqual(land(first).regenerated, [first.decision.id]);
  const again = repo.listProposals(5).find((row) => row.status === "draft");
  assert.ok(again && Number(again.id) !== Number(p.id), "written again against today's facts");
  const second = repo.getBrainDecision(Number(again.autonomy.id));
  flipFact(again.id);
  clockAt(second.effective_date, 7);
  const due = applyDueAnnouncedDecisions(second.effective_date);
  assert.deepEqual([due.applied, due.regenerated], [[], []]);
  assert.equal(repo.getProposal(again.id).status, "superseded");
  assert.equal(receipt(again).context.review_reason_code, "premise_gone");
  const lines = brainChangesRead().set_aside.map((row) => row.line);
  const words = PREMISE_SET_ASIDE.superseded_week_changed;
  assert.ok(
    lines.some(
      (line) => line.startsWith(`An older draft for ${BENCH} was set aside: `) && words.some((w) => line.endsWith(w))
    ),
    JSON.stringify(lines)
  );
});

test("a waiting ask is weighed again once in place, and leaves on the second flip", () => {
  begin("announce_first");
  const p = benchDraft();
  const held = ask(p);
  flipFact(p.id);
  adoptOrphanedDrafts();
  assert.deepEqual(
    waiting().map((d) => d.id),
    [held.decision.id]
  );
  flipFact(p.id);
  adoptOrphanedDrafts();
  assert.equal(waiting().length, 0);
  assert.ok(receipt(p));
});

test("the feed's reasons are variant sets and pass the reading grammar", () => {
  for (const [outcome, set] of Object.entries(PREMISE_SET_ASIDE)) {
    assert.ok(set.length >= 3, outcome);
    for (const words of set) assert.equal(violatesReadingGrammar(`This was set aside: ${words}`), null, words);
  }
});

// ---------- one idea, one ask ----------

const rowRange = { day_number: 1, exercise: ROW, rep_low: 8, rep_high: 12, reason: "A fresh rep range." };

test("an unanswered ask survives a week of sessions and syncs as the same row", () => {
  begin("announce_first");
  const p = conference(rowRange);
  const held = ask(p);
  for (let day = 0; day < 7; day++) {
    const date = addDaysISO(MONTH_START, day);
    clockAt(date, 8);
    syncWatch(date, day);
    if (day % 2 === 0) trainDay(day % 4 ? 2 : 1, date);
    adoptOrphanedDrafts();
    applyDueAnnouncedDecisions(date);
  }
  assert.deepEqual(
    waiting().map((d) => d.id),
    [held.decision.id]
  );
  assert.equal(repo.getProposal(p.id).status, "draft");
});

test("two equivalent conferences leave one ask, and the second makes it current again", () => {
  begin("announce_first");
  const first = conference(rowRange);
  const held = ask(first);
  clockAt(addDaysISO(MONTH_START, 7), 10);
  const second = conference({ ...rowRange, rep_high: 11 });
  const routed = ask(second);
  assert.equal(routed.kept_standing, true);
  assert.equal(routed.decision.id, held.decision.id);
  clockAt(addDaysISO(MONTH_START, 13), 10);
  adoptOrphanedDrafts();
  assert.deepEqual(
    waiting().map((d) => d.id),
    [held.decision.id]
  );
  assert.equal(repo.getProposal(first.id).status, "draft");
  assert.equal(repo.getProposal(second.id).status, "superseded");
});

test("a newer review about other lifts replaces nothing; one that disagrees replaces it", () => {
  begin("announce_first");
  const first = conference(rowRange);
  ask(first);
  clockAt(addDaysISO(MONTH_START, 1));
  const other = conference({ day_number: 2, exercise: "Lat Pulldown", rep_low: 8, rep_high: 12, reason: "Fresh." });
  ask(other);
  adoptOrphanedDrafts();
  assert.equal(waiting().length, 2);
  const against = conference({ ...rowRange, rep_low: 3, rep_high: 5 });
  ask(against);
  adoptOrphanedDrafts();
  assert.equal(repo.getProposal(first.id).status, "superseded");
  assert.equal(receipt(first).action.outcome, "superseded_by_newer_review");
  assert.equal(repo.getProposal(other.id).status, "draft");
});

test("a copy that must be held harder is never folded into a quieter one", () => {
  begin();
  const quiet = conference(rowRange);
  assert.equal(announce(quiet).announced, true);
  const floored = conference(rowRange);
  const held = applyProposalWithAutonomy(Number(floored.id), { requested_tier: "ask", clamp_refused: true });
  assert.equal(held.kept_standing, undefined);
  assert.equal(held.review_reason_code, "safety_floor");
  assert.equal(repo.getProposal(quiet.id).status, "superseded", "the announced copy never lands past the floor");
});

test("a weekly evolution retires only an earlier one about the same lifts", () => {
  begin("announce_first");
  const bench = benchDraft();
  const row = repo.createProposal("stub", repo.AUTO_EVOLUTION_INSTRUCTION, "", { summary: "Row", changes: [rowRange] });
  repo.supersedeAutoEvolutionDrafts(row.id);
  assert.equal(repo.getProposal(bench.id).status, "draft");
  const lighter = benchDraft({ target_weight: 125 });
  repo.supersedeAutoEvolutionDrafts(lighter.id);
  assert.equal(repo.getProposal(bench.id).status, "superseded");
  assert.equal(repo.getProposal(row.id).status, "draft");
});

// That it lands at its Monday with sessions logged in between: recoveryWeekChange.test.js.
test("a recovery week carries no item premise: its own evidence decides", () => {
  begin();
  const p = repo.createProposal("stub", repo.RECOVERY_WEEK_INSTRUCTION, "", {
    summary: "A lighter week",
    changes: [{ day_number: 1, exercise: BENCH, sets: 2, reason: "Lighter." }],
  });
  assert.equal(proposalPremise(repo.getProposal(p.id).parsed), null);
});
