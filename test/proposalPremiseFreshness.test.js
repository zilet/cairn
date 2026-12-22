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
import {
  deletePlanDayByPerson,
  replacePlanByPerson,
  savePlanDayByPerson,
} from "../dist/domain/training/plan-save-use-case.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import { buildProgramEvolutionPrompt } from "../dist/prompt.js";
import { proposalPremise } from "../dist/repo/proposal-premise.js";
import { askIsQuiet } from "../dist/repo/standing-asks.js";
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
      const day = repo.getPlanDay(1);
      savePlanDayByPerson(
        1,
        day.name,
        null,
        day.items.map((i) => (i.exercise === ROW ? { ...i, sets: 2 } : i))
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

test("their edit of another lift on another day stops nothing", () => {
  begin();
  const routed = announce(benchDraft({ rep_low: 5, rep_high: 8 }));
  repo.updateTarget(2, "Back Squat", 175, undefined, { by: "person" });
  assert.deepEqual(land(routed).applied, [routed.decision.id]);
  assert.equal(slot(BENCH).rep_low, 5);
});

test("a day they added or deleted is an edit of the week, and stops everything drafted before it", () => {
  begin();
  const p = benchDraft();
  deletePlanDayByPerson(2);
  assert.equal(fresh(p).premise.change, "person_edit");
});

test("a rebuilt week is stopped by any edit of theirs", () => {
  begin();
  const p = repo.createProposal("stub", repo.AUTO_EVOLUTION_INSTRUCTION, "", {
    summary: "A new split",
    days: repo.getPlan().map(({ day_number, name, items }) => ({ day_number, name, items })),
  });
  assert.equal(fresh(p).status, "current");
  repo.updateTarget(2, "Back Squat", 175, undefined, { by: "person" });
  assert.equal(fresh(p).status, "changed");
});

test("saving the plan back unchanged is not an edit", () => {
  begin();
  const p = benchDraft();
  const day = repo.getPlanDay(2);
  savePlanDayByPerson(2, day.name, day.focus, day.items);
  assert.equal(fresh(p).status, "current");
});

test("their edit elsewhere on the same day leaves an ask waiting on them where it is", () => {
  begin("announce_first");
  const p = benchDraft({ rep_low: 5, rep_high: 8 });
  const held = ask(p);
  repo.updateTarget(1, ROW, 110, undefined, { by: "person" });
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

// ---------- a named load is never moved along ----------

test("an engine step to the load it asked for leaves nothing to do, and says nothing", () => {
  begin();
  const p = benchDraft();
  const routed = announce(p);
  engineSets(BENCH, 140);
  assert.deepEqual(land(routed).applied, []);
  assert.equal(slot(BENCH).target_weight, 140, "raise to 140 never becomes raise to 145");
  assert.equal(repo.getProposal(p.id).parsed.changes[0].target_weight, 140);
  assert.equal(receipt(p).action.outcome, "superseded_fulfilled");
  assert.equal(brainChangesRead().set_aside.length, 0);
});

test("an engine step short of the load it asked for is a changed slot", () => {
  begin();
  const p = benchDraft({ target_weight: 150 });
  const routed = announce(p);
  engineSets(BENCH, 140);
  assert.deepEqual(land(routed).applied, []);
  assert.equal(slot(BENCH).target_weight, 140);
  assert.equal(receipt(p).action.outcome, "superseded_week_changed");
});

for (const producers of [
  ["stub", "case_conference"],
  ["case_conference", "stub"],
])
  test(`two producers on one lift never stack (${producers.join(" then ")})`, () => {
    begin();
    trainDay(1, addDaysISO(MONTH_START, -3));
    const change = (target_weight) => ({ day_number: 1, exercise: BENCH, target_weight, reason: "Room above." });
    const draft = (agent, load) => (agent === "stub" ? benchDraft({ target_weight: load }) : conference(change(load)));
    const first = announce(draft(producers[0], 140));
    const second = announce(draft(producers[1], 145));
    assert.equal(second.kept_standing, true);
    assert.equal(second.decision.id, first.decision.id);
    land(first);
    clockAt(addDaysISO(first.effective_date, 7), 7);
    applyDueAnnouncedDecisions(addDaysISO(first.effective_date, 7));
    assert.ok(slot(BENCH).target_weight <= 145, `ended at ${slot(BENCH).target_weight}`);
    assert.equal(repo.listProposals(20).filter((p) => p.status === "applied").length, 1);
  });

test("two drafts already announced on one lift: the second finds its slot changed", () => {
  begin();
  trainDay(1, addDaysISO(MONTH_START, -3));
  const a = benchDraft({ target_weight: 140 });
  const b = benchDraft({ target_weight: 145 });
  engineSets(BENCH, 140);
  assert.equal(fresh(a).premise.change, "fulfilled");
  assert.equal(fresh(b).premise.change, "item");
});

test("less assistance is more load, on both sides of bodyweight", () => {
  begin();
  const set = (load) => engineSets(BENCH, load);
  set(-30);
  const less = benchDraft({ target_weight: -20 });
  set(-25);
  assert.equal(fresh(less).premise.change, "item");
  set(-20);
  assert.equal(fresh(less).premise.change, "fulfilled");
  set(null);
  assert.equal(fresh(less).premise.change, "fulfilled", "bodyweight is past -20");
  set(-30);
  const more = benchDraft({ target_weight: -40 });
  set(-25);
  assert.equal(fresh(more).premise.change, "item", "the plan went the other way");
});

test("a change that names no load follows one engine step, and its words with it", () => {
  begin("announce_first");
  const p = repo.createProposal("case_conference", "case conference: how is the week going?", "", {
    summary: "Bench stays at 135 lb for longer sets",
    rationale: "Room at 135 lb.",
    changes: [{ day_number: 1, exercise: BENCH, target_weight: 135, rep_low: 8, rep_high: 12, reason: "At 135 lb." }],
  });
  const held = ask(p);
  engineSets(BENCH, 140);
  adoptOrphanedDrafts();
  const [only, ...rest] = waiting();
  assert.deepEqual([rest.length, only.id], [0, held.decision.id]);
  assert.match(only.summary, /at 140 lb/);
  const stored = repo.getProposal(p.id).parsed;
  assert.equal(stored.changes[0].target_weight, 140, "a load it only restated is the plan's own");
  assert.equal(proposalPremise(stored).rebased, true);
});

// ---------- a missed session ----------

const benchSets = (reps, date, weight = 135) => {
  for (const r of reps) repo.logSetByName({ exercise: BENCH, weight, reps: r, date, day_number: 1 });
};

for (const [what, change] of [
  ["a heavier load", { target_weight: 140 }],
  ["another set", { sets: 4 }],
])
  test(`a missed session on the lift stops ${what}`, () => {
    begin();
    for (const back of [20, 13]) benchSets([8, 8, 8, 8], addDaysISO(MONTH_START, -back));
    const p = benchDraft(change);
    const routed = announce(p);
    benchSets([4, 3, 2], MONTH_START);
    assert.deepEqual(land(routed).applied, []);
    assert.deepEqual([slot(BENCH).target_weight, slot(BENCH).sets], [135, 3]);
    assert.equal(receipt(p).action.outcome, "superseded_missed_session");
  });

test("a missed session on another lift, or under a change that adds nothing, stops nothing", () => {
  begin();
  const raise = benchDraft();
  const range = benchDraft({ rep_low: 5, rep_high: 8 });
  for (const r of [3, 2]) repo.logSetByName({ exercise: ROW, weight: 115, reps: r, date: MONTH_START, day_number: 1 });
  assert.equal(fresh(raise).status, "current");
  benchSets([4, 3, 2], MONTH_START);
  assert.equal(fresh(range).status, "current");
  assert.equal(fresh(raise).premise.change, "missed");
});

// ---------- a named fact ----------

/** The draft was written when the week read otherwise. */
function writtenWhen(id, name, value) {
  const row = db.prepare(`SELECT parsed_json FROM plan_proposals WHERE id = ?`).get(Number(id));
  const parsed = JSON.parse(row.parsed_json);
  parsed.proposal_truth.premise.facts.find((fact) => fact.name === name).value = value;
  db.prepare(`UPDATE plan_proposals SET parsed_json = ? WHERE id = ?`).run(JSON.stringify(parsed), Number(id));
}

/** Eight loaded weeks in a row: a lighter week is due. */
function loadedWeeks() {
  for (let w = 8; w >= 1; w--)
    for (let s = 0; s < 3; s++)
      repo.logSetByName({
        exercise: BENCH,
        weight: 135,
        reps: 10,
        date: addDaysISO(MONTH_START, 2 - w * 7),
        day_number: 1,
      });
}

for (const mode of ["lead", "announce_first", "review_everything"])
  test(`a lighter week falling due ends a waiting raise (${mode})`, () => {
    begin(mode);
    loadedWeeks();
    const p = benchDraft();
    const premise = proposalPremise(repo.getProposal(p.id).parsed);
    assert.equal(premise.facts.find((f) => f.name === "mesocycle.deload_due").value, "true");
    const routed = mode === "lead" ? announce(p) : ask(p);
    writtenWhen(p.id, "mesocycle.deload_due", "false");
    if (mode === "lead") assert.deepEqual(land(routed).applied, []);
    else adoptOrphanedDrafts();
    assert.equal(repo.getProposal(p.id).status, "superseded");
    assert.equal(receipt(p).action.outcome, "superseded_week_changed");
    const words = PREMISE_SET_ASIDE.superseded_week_changed;
    assert.ok(brainChangesRead().set_aside.some(({ line }) => words.some((w) => line.endsWith(w))));
  });

test("a fact that eases is noted in place: same row, still standing", () => {
  begin("announce_first");
  const p = conference({ day_number: 1, exercise: BENCH, target_weight: 140, reason: "Room." });
  const held = ask(p);
  writtenWhen(p.id, "cut.pressure", "sliding");
  for (let i = 0; i < 2; i++) adoptOrphanedDrafts();
  assert.deepEqual(
    waiting().map((d) => d.id),
    [held.decision.id]
  );
  const now = proposalPremise(repo.getProposal(p.id).parsed).facts.find((f) => f.name === "cut.pressure");
  assert.equal(now.value, "none");
});

test("a fact nobody could read is never read as unchanged", () => {
  begin();
  const known = benchDraft();
  db.exec("ALTER TABLE fueling_feedback RENAME TO fueling_feedback_away");
  try {
    const p = benchDraft();
    assert.equal(proposalPremise(repo.getProposal(p.id).parsed), null, "no premise: the whole picture is its gate");
    assert.equal(fresh(known).status, "unverified");
  } finally {
    db.exec("ALTER TABLE fueling_feedback_away RENAME TO fueling_feedback");
  }
  assert.equal(fresh(known).status, "current");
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

const changes = (summary, list, agent = "case_conference") =>
  repo.createProposal(
    agent,
    agent === "stub" ? repo.AUTO_EVOLUTION_INSTRUCTION : "case conference: how is it going?",
    "",
    {
      summary,
      rationale: `${summary}, said by the team.`,
      changes: list.map(([day_number, exercise, change]) => ({ day_number, exercise, reason: "Fresh.", ...change })),
    }
  );
const longer = { rep_low: 8, rep_high: 12 };
const lifts = (p) => repo.getProposal(p.id).parsed.changes.map((c) => c.exercise ?? c.swap.from);

test("the same lift, kind and direction is one ask at any dose, and takes the newer numbers and words", () => {
  begin("announce_first");
  const first = changes("Bench to 140", [[1, BENCH, { target_weight: 140 }]]);
  const held = ask(first);
  clockAt(addDaysISO(MONTH_START, 1));
  const routed = ask(changes("Bench to 150", [[1, BENCH, { target_weight: 150 }]], "stub"));
  assert.equal(routed.decision.id, held.decision.id);
  const stored = repo.getProposal(first.id).parsed;
  assert.equal(stored.changes[0].target_weight, 150);
  assert.equal(waiting()[0].summary, "Bench to 150");
});

test("overlapping bundles settle lift by lift, and each still reads as a sentence", () => {
  begin("announce_first");
  const first = changes("Longer sets for two", [
    [1, BENCH, longer],
    [1, ROW, longer],
  ]);
  ask(first);
  clockAt(addDaysISO(MONTH_START, 1));
  const second = changes("Row and pulldown", [
    [1, ROW, { rep_low: 8, rep_high: 14 }],
    [2, "Lat Pulldown", longer],
  ]);
  ask(second);
  assert.deepEqual(lifts(first), [BENCH, ROW]);
  assert.deepEqual(lifts(second), ["Lat Pulldown"]);
  const [b, a] = waiting().sort((x, y) => y.id - x.id);
  assert.equal(b.summary, "Move Lat Pulldown from 6-10 to 8-12 reps.");
  assert.equal(a.summary, "Move Bench Press from 6-10 to 8-12 reps; move Barbell Row from 6-10 to 8-14 reps.");
  for (const d of [a, b]) assert.equal(violatesReadingGrammar(`${d.summary} ${d.rationale}`), null);
});

test("a newer review takes only the change it disagrees with", () => {
  begin("announce_first");
  const first = changes("Two raises", [
    [1, BENCH, { target_weight: 140 }],
    [1, ROW, { target_weight: 120 }],
  ]);
  ask(first);
  clockAt(addDaysISO(MONTH_START, 1));
  const against = changes("Bench eases", [[1, BENCH, { target_weight: 125 }]]);
  ask(against);
  adoptOrphanedDrafts();
  assert.deepEqual(lifts(first), [ROW]);
  assert.equal(repo.getProposal(against.id).status, "draft");
  assert.deepEqual(
    waiting()
      .map((d) => d.summary)
      .sort(),
    ["Bench eases", "Move Barbell Row from 115 lb to 120 lb."]
  );
});

test("one dead change leaves the bundle; the rest stands", () => {
  begin();
  const p = changes("Two lifts", [
    [1, BENCH, { target_weight: 140 }],
    [2, "Lat Pulldown", longer],
  ]);
  const routed = announce(p);
  engineSets(BENCH, 160);
  assert.deepEqual(land(routed).applied, [routed.decision.id]);
  assert.equal(slot(BENCH).target_weight, 160);
  assert.equal(slot("Lat Pulldown").rep_high, 12);
  assert.equal(repo.getBrainDecision(routed.decision.id).summary, "Move Lat Pulldown from 6-10 to 8-12 reps.");
});

test("the team may name an ask its draft stands in for; the server refuses a floor", () => {
  begin("announce_first");
  const plain = changes("Pulldown", [[2, "Lat Pulldown", longer]]);
  ask(plain);
  const floored = changes("Squat", [[2, "Back Squat", longer]]);
  applyProposalWithAutonomy(Number(floored.id), { requested_tier: "ask", clamp_refused: true });
  const newer = repo.createProposal("case_conference", "case conference: how is it going?", "", {
    summary: "Bench instead",
    replaces: [plain.id, floored.id],
    changes: [{ day_number: 1, exercise: BENCH, ...longer, reason: "Fresh." }],
  });
  ask(newer);
  assert.equal(repo.getProposal(plain.id).status, "superseded");
  assert.equal(repo.getProposal(floored.id).status, "draft");
  assert.equal(repo.getProposal(newer.id).status, "draft");
});

test("a safety ask is never taken apart by an ordinary review that disagrees", () => {
  begin("announce_first");
  const eases = changes("Bench eases", [[1, BENCH, { target_weight: 125 }]]);
  applyProposalWithAutonomy(Number(eases.id), { requested_tier: "ask", clamp_refused: true });
  clockAt(addDaysISO(MONTH_START, 1));
  ask(changes("Bench climbs", [[1, BENCH, { target_weight: 140 }]]));
  ask(changes("Bench eases more", [[1, BENCH, { target_weight: 120 }]]));
  const stored = repo.getProposal(eases.id);
  assert.equal(stored.status, "draft");
  assert.equal(stored.parsed.changes[0].target_weight, 125);
});

test("no newer draft rewrites a clinician ask, or lets it land", () => {
  begin();
  const theirs = changes("Hold the bench until the medication change is reviewed", [
    [1, BENCH, longer],
    [2, "Lat Pulldown", { remove: true }],
  ]);
  assert.equal(applyProposalWithAutonomy(Number(theirs.id), { clinical: true }).tier, "clinician");
  const before = repo.getProposal(theirs.id).parsed.summary;
  clockAt(addDaysISO(MONTH_START, 1));
  announce(
    changes("Bench and pulldown", [
      [1, BENCH, { rep_low: 8, rep_high: 14 }],
      [2, "Lat Pulldown", longer],
    ])
  );
  engineSets(BENCH, 160);
  adoptOrphanedDrafts();
  clockAt(addDaysISO(MONTH_START, 2));
  adoptOrphanedDrafts();
  const stored = repo.getProposal(theirs.id);
  assert.equal(stored.parsed.summary, before);
  assert.equal(stored.parsed.changes.length, 2);
  assert.notEqual(stored.status, "applied");
  // A newer ask on a floor too replaces it whole, as before, and keeps all of its own words.
  const next = changes("Cap the pulldown and rest the squat", [
    [2, "Lat Pulldown", { target_weight: 70 }],
    [2, "Back Squat", { target_weight: 150 }],
  ]);
  applyProposalWithAutonomy(Number(next.id), { requested_tier: "ask", clamp_refused: true });
  assert.equal(repo.getProposal(theirs.id).status, "superseded");
  assert.equal(repo.getProposal(next.id).parsed.summary, "Cap the pulldown and rest the squat");
});

// ---------- a no, and no answer ----------

const again = (days, change = longer, input = { requested_tier: "ask" }) => {
  clockAt(addDaysISO(MONTH_START, days), 10);
  const p = changes("Longer sets for the row", [[1, ROW, change]]);
  return { p, routed: applyProposalWithAutonomy(Number(p.id), input) };
};

test("a no holds for three weeks at any dose, then the idea may come back", () => {
  begin("announce_first");
  const { p } = again(0);
  repo.setProposalStatus(p.id, "discarded");
  const soon = again(6, { rep_low: 8, rep_high: 14 });
  assert.equal(soon.routed.declined_before, true);
  assert.equal(repo.getProposal(soon.p.id).status, "superseded");
  assert.equal(waiting().length, 0);
  assert.deepEqual(repo.getCoachContext().standing_asks.declined, [
    { on: MONTH_START, ask: "move Barbell Row from 6-10 to 8-12 reps" },
  ]);
  assert.equal(again(22).routed.declined_before, undefined);
  assert.equal(waiting().length, 1);
});

test("a no never silences a safety ask", () => {
  begin("announce_first");
  repo.setProposalStatus(again(0).p.id, "discarded");
  assert.equal(
    again(1, longer, { requested_tier: "ask", clamp_refused: true }).routed.review_reason_code,
    "safety_floor"
  );
});

test("new pain in the area is news enough to raise a declined idea again", () => {
  begin("announce_first");
  repo.setProposalStatus(again(0).p.id, "discarded");
  repo.reportTrainingSymptom({ area_text: "upper back", onset_on: localDateISO() });
  assert.equal(again(1).routed.declined_before, undefined);
});

test("three times unanswered, an ask leaves Today and waits where it can still be found", () => {
  begin("review_everything");
  const { p } = again(0);
  const onToday = () => JSON.stringify(repo.todayAgenda()).includes("draft-proposals");
  for (let i = 1; i <= 2; i++) again(i * 4);
  assert.equal(askIsQuiet(repo.getProposal(p.id).parsed), false);
  assert.ok(onToday());
  again(12);
  assert.equal(askIsQuiet(repo.getProposal(p.id).parsed), true);
  assert.ok(!onToday());
  assert.equal(repo.awaitingBrainDecisions().filter((d) => /Row/i.test(d.summary)).length, 1);
  clockAt(addDaysISO(MONTH_START, 40));
  adoptOrphanedDrafts();
  assert.equal(repo.getProposal(p.id).status, "draft", "it waits as long as its reasons hold");
});

test("a safety ask never goes quiet", () => {
  begin("announce_first");
  const { p } = again(0, longer, { requested_tier: "ask", clamp_refused: true });
  for (let i = 1; i <= 4; i++) again(i * 3, longer, { requested_tier: "ask", clamp_refused: true });
  assert.equal(askIsQuiet(repo.getProposal(p.id).parsed), false);
});

test("the prompts are shown what stands, briefly, and nothing when there is nothing", () => {
  begin("announce_first");
  assert.equal(repo.getCoachContext().standing_asks, null);
  assert.doesNotMatch(buildProgramEvolutionPrompt("evolve"), /STANDING ASKS/);
  const { p } = again(0);
  const prompt = buildProgramEvolutionPrompt("evolve");
  assert.match(prompt, /STANDING ASKS/);
  const { waiting: list } = repo.getCoachContext().standing_asks;
  assert.deepEqual(list, [
    { id: p.id, since: MONTH_START, asks: ["move Barbell Row from 6-10 to 8-12 reps"], answer: "waiting" },
  ]);
  assert.ok(prompt.includes(`"standing_asks":${JSON.stringify({ waiting: list })}`));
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
