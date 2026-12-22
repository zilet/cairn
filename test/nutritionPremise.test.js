// A calorie draft is a step from the target in force, for one reason, and lives or ends by that
// (repo/nutrition-premise.ts). The person and every number are invented.
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import {
  adoptOrphanedDrafts,
  applyDueAnnouncedDecisions,
  applyProposalWithAutonomy,
  revertDecision,
  userSetNutritionTarget,
} from "../dist/domain/brain/autonomy-service.js";
import { brainChangesRead } from "../dist/domain/brain/changes-feed.js";
import { runEnergyDeficiencyWatch } from "../dist/domain/brain/energy-deficiency-service.js";
import { upsertAttentionSchedule } from "../dist/repo/attention.js";
import { estimateExpenditure } from "../dist/repo/expenditure.js";
import { learnFoodCare } from "../dist/repo/food-care-learn.js";
import {
  loweringFloorKcal,
  MIN_MEANINGFUL_TARGET_STEP_KCAL as SMALLEST,
  nutritionPremise,
} from "../dist/repo/nutrition-premise.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { askIsQuiet } from "../dist/repo/standing-asks.js";
import { clockAt, startClock } from "./_premiseMonth.js";
import { db, legacyDraft, marker, repo, resetTables, seedHealthDoc } from "./_seed.js";

afterEach(() => mock.timers.reset());

const START = "2031-03-03";
const EATS = 2200;
const day = (n) => addDaysISO(START, n);
const today = () => localDateISO();

/** Four weeks eaten at one number while the scale moves `loss` lb a day. */
function record(loss, { to = today(), meals = true } = {}) {
  resetTables("bodyweight_log", "food_notes");
  for (let i = 1; i <= 27; i++) {
    const date = addDaysISO(to, -i);
    if (meals) {
      repo.addFoodNote("breakfast", "", { kcal: 900, protein_g: 70 }, undefined, { date });
      repo.addFoodNote("dinner", "", { kcal: EATS - 900, protein_g: 80 }, undefined, { date });
    }
    if (i % 2) repo.logWeight(190 + i * loss, date);
  }
}

function begin(lead_mode = "lead", { loss = 0, target = 2200, ...profile } = {}) {
  startClock(START);
  repo.setSettings({ lead_mode });
  repo.setProfile({
    age: 40,
    height_cm: 178,
    sex: "male",
    activity_factor: 1.55,
    weight_lb: 190,
    start_weight_lb: 200,
    goal_mode: "lose",
    goal_weight_lb: 170,
    ...profile,
  });
  seedHealthDoc(day(-2), [marker("Body Fat %", 30, { unit: "%" }), marker("Total Mass", 190, { unit: "lb" })], "dexa");
  record(loss);
  repo.setNutritionTarget({ target_kcal: target, protein_g: 170, source: "checkin", effective_date: day(-10) });
}

const eats = () => Number(repo.getActiveNutritionTarget()?.target_kcal);
const CHECKIN = ["stub", "nutrition: adaptive check-in"];
const CONFERENCE = ["case_conference", "case conference: how is the cut going?"];
const PROTECT = ["underfuel-brain", "auto: protective fuel correction"];
const draft = (kcal, [agent, instruction] = CHECKIN, extra = {}) =>
  repo.createProposal(agent, instruction, "", {
    kind: "nutrition_target",
    summary: `Move calories to ${kcal}.`,
    rationale: `The team would go to ${kcal}.`,
    nutrition: { target_kcal: kcal, protein_g: 170, reason: `To ${kcal}.` },
    ...extra,
  });
const route = (p, input = {}) => applyProposalWithAutonomy(Number(p.id), { requested_tier: "quiet_apply", ...input });
const now = (p) => repo.getProposal(Number(p.id));
const premise = (p) => nutritionPremise(now(p).parsed);
const asks = (p) => now(p).parsed.nutrition.target_kcal;
const open = (status = "review") => repo.listBrainDecisions({ status, kind: "nutrition_target", limit: 50 });
const fresh = (p) => repo.verifyProposalEvidenceFreshness(now(p).parsed, today());
const ending = (p) =>
  repo
    .listBrainDecisions({ limit: 100 })
    .find((d) => d.status === "superseded" && d.context?.thaw_receipt && Number(d.source_ref_key) === Number(p.id))
    ?.action?.outcome;
const said = () =>
  brainChangesRead({ since: day(-1) }).set_aside?.map((line) => line.line ?? line.text ?? String(line)) ?? [];
const questionTheCut = () =>
  upsertAttentionSchedule({
    signal_key: "journey:goal-checkin",
    domain: "journey",
    tier: "weekly",
    cadence_days: 7,
    next_due: today(),
    last_checked: day(-7),
    reason: "Is the goal still the goal?",
    release_condition: "They answer.",
    source: "goal-checkin",
    state: {},
  });

// ---------- what it rests on ----------

test("the server writes what a step starts from and why, never the draft's own account", () => {
  begin();
  const lower = premise(draft(2000, CONFERENCE));
  assert.deepEqual(
    [lower.from, lower.step_kcal, lower.why, lower.cut],
    [{ kcal: 2200, stored: true, row: 1 }, -200, "pace", true]
  );
  assert.equal(lower.maintenance.measured, true);
  assert.equal(premise(draft(2400, CONFERENCE, { protective: true, why: "protect" })).why, "pace");
  assert.equal(premise(draft(2400, PROTECT)).why, "protect");
  assert.equal(premise(draft(2400, CHECKIN, { protective: true })).why, "protect");
  assert.equal(premise(draft(2200, CONFERENCE)).why, "hold");
  // A number they named is theirs.
  assert.equal(premise(draft(2000, ["chat", "chat: set me to 2000"])), null);
  assert.equal(premise(draft(2000, ["stub", "what-if: eat 200 less"])), null);
});

test("a draft stored before calorie drafts had a premise keeps the hash", () => {
  begin();
  const p = legacyDraft(draft(2000));
  assert.equal(premise(p), null);
  assert.equal(fresh(p).status, "current");
  record(0.15);
  assert.deepEqual([fresh(p).status, fresh(p).changed_components], ["changed", ["nutrition"]]);
});

// ---------- smaller, never bigger ----------

test("an ordinary weigh-in changes nothing, and a stronger case never makes the step bigger", () => {
  begin("review_everything", { loss: 0.05 });
  const p = draft(2000);
  route(p);
  repo.logWeight(190.4, today());
  adoptOrphanedDrafts();
  assert.equal(asks(p), 2000);
  record(-0.05); // gaining: the record would now take off more
  adoptOrphanedDrafts();
  assert.deepEqual([asks(p), now(p).status], [2000, "draft"]);
});

test("a waiting ask takes the smaller number in place, and a yes lands what is on screen", () => {
  begin("review_everything");
  const p = draft(2000);
  route(p);
  const [before] = open();
  const written = now(p).created_at;
  clockAt(day(2));
  record(0.05);
  adoptOrphanedDrafts();
  const kcal = asks(p);
  assert.ok(kcal > 2000 && kcal <= 2200 - SMALLEST, String(kcal));
  const [after] = open();
  assert.deepEqual([open().length, after.id, now(p).created_at], [1, before.id, written]);
  for (const text of [now(p).parsed.summary, after.summary]) {
    assert.match(text, new RegExp(`from 2200 to ${kcal} kcal`));
    assert.doesNotMatch(text, /2000/);
  }
  assert.doesNotMatch(JSON.stringify([now(p).parsed.rationale, now(p).parsed.nutrition, after.rationale]), /2000/);
  const landed = repo.applyProposal(p.id);
  assert.deepEqual([landed.ok, landed.message, eats()], [true, undefined, kcal]);
});

test("a yes to a number the record has moved past lands the smaller one and says it", () => {
  begin("review_everything");
  const p = draft(2000);
  route(p);
  record(0.05); // and no sweep before the tap
  const landed = repo.applyProposal(p.id);
  assert.ok(eats() > 2000 && eats() < 2200);
  assert.match(landed.message, new RegExp(`${eats()} kcal`));
  const applied = open("applied")[0];
  assert.match(applied.summary, new RegExp(`${eats()} kcal`));
  assert.doesNotMatch(`${applied.summary} ${applied.rationale}`, /2000|maintenance/);
});

test("one that lands by itself shrinks in place and lands at the smaller number", () => {
  begin();
  const p = draft(2000);
  const routed = route(p);
  assert.equal(routed.pending, true);
  record(0.05);
  adoptOrphanedDrafts();
  const kcal = asks(p);
  assert.ok(kcal > 2000 && kcal < 2200);
  assert.match(open("pending")[0].summary, new RegExp(String(kcal)));
  clockAt(routed.effective_date);
  assert.deepEqual(applyDueAnnouncedDecisions(routed.effective_date).applied, [routed.decision.id]);
  assert.equal(eats(), kcal);
});

test("a step that comes to less than the smallest one is over, with a line that says why", () => {
  begin("review_everything");
  const p = draft(2000);
  route(p);
  record(0.1);
  assert.throws(() => repo.applyProposal(p.id), /stays where it is: /);
  adoptOrphanedDrafts();
  assert.deepEqual([now(p).status, ending(p), eats()], ["superseded", "superseded_trend_moved", 2200]);
  assert.match(JSON.stringify(said()), /your calorie target/);
});

test("an ask on a floor is never rewritten", () => {
  begin("review_everything");
  const p = draft(2000);
  route(p, { clinical: true });
  record(0.05);
  adoptOrphanedDrafts();
  assert.deepEqual([asks(p), now(p).parsed.summary, now(p).status], [2000, "Move calories to 2000.", "draft"]);
});

// ---------- a hold ----------

test("a draft that holds the number is not fulfilled at birth, and ends when the target moves", () => {
  begin("review_everything");
  const p = draft(2200, CONFERENCE);
  route(p);
  adoptOrphanedDrafts();
  assert.deepEqual([now(p).status, open().length], ["draft", 1]);
  repo.addContextEvent({ kind: "illness", title: "Stomach flu", start_date: today() });
  adoptOrphanedDrafts();
  assert.equal(now(p).status, "draft");
  repo.setNutritionTarget({ target_kcal: 2350, protein_g: 170, source: "checkin" });
  adoptOrphanedDrafts();
  assert.equal(ending(p), "superseded_target_moved");
});

test("a hold ends when the record no longer asks for it", () => {
  begin("review_everything");
  const p = draft(2200, CONFERENCE);
  route(p);
  record(0.05);
  adoptOrphanedDrafts();
  assert.equal(now(p).status, "draft");
  record(0.15);
  adoptOrphanedDrafts();
  assert.equal(ending(p), "superseded_trend_moved");
});

// ---------- what ends it ----------

const lowerAndRaise = (mode = "review_everything") => {
  begin(mode);
  const lower = draft(2000);
  const read = { lower: () => fresh(lower).premise.change };
  const raise = draft(2400, PROTECT);
  read.raise = () => fresh(raise).premise.change;
  return read;
};

test("illness ends only a step that lowers calories", () => {
  const read = lowerAndRaise();
  repo.addContextEvent({ kind: "illness", title: "Stomach flu", start_date: today() });
  assert.deepEqual([read.lower(), read.raise()], ["illness", null]);
});

test("the cut put in question ends every draft but the protective raise", () => {
  const read = lowerAndRaise();
  const pace = draft(2350);
  const hold = draft(2200, CONFERENCE);
  questionTheCut();
  assert.deepEqual([read.lower(), read.raise()], ["goal", null]);
  assert.deepEqual([fresh(pace).premise.change, fresh(hold).premise.change], ["goal", "goal"]);
});

test("and a cut taken up since ends them too", () => {
  begin("review_everything");
  questionTheCut();
  const p = draft(2000);
  resetTables("attention_schedule");
  assert.equal(fresh(p).premise.change, "goal");
});

test("a protective raise whose cut is in question stops at measured maintenance", () => {
  begin("review_everything", { loss: 0.15, target: 2400 });
  const p = draft(2650, PROTECT);
  route(p);
  assert.deepEqual([now(p).status, asks(p)], ["draft", 2650]);
  record(0);
  questionTheCut();
  adoptOrphanedDrafts();
  const maintenance = estimateExpenditure(21).tdee;
  assert.ok(maintenance > 2500 && maintenance < 2650);
  assert.deepEqual([asks(p), now(p).status], [maintenance, "draft"]);
});

test("their own number, or a target that moved, ends the step: two never stack", () => {
  begin("review_everything");
  const first = draft(2350, CONFERENCE);
  route(first);
  const second = draft(2300);
  repo.setNutritionTarget({ target_kcal: 2350, protein_g: 170, source: "checkin" });
  assert.deepEqual([fresh(first).premise.change, fresh(second).premise.change], ["fulfilled", "fulfilled"]);
  const third = draft(2550);
  repo.setNutritionTarget({ target_kcal: 2450, protein_g: 170, source: "checkin" });
  assert.equal(fresh(third).premise.change, "target_moved");
  const fourth = draft(2600, PROTECT);
  userSetNutritionTarget({ target_kcal: 2450 });
  assert.equal(fresh(fourth).premise.change, "own_target");
  assert.throws(() => repo.applyProposal(fourth.id), /you|your/);
  assert.equal(eats(), 2450);
});

test("a number from their care team ends a draft that would break it", () => {
  begin("review_everything");
  const p = draft(2000);
  route(p);
  assert.equal(fresh(p).status, "current");
  learnFoodCare("My doctor wants me to eat at least 2100 calories a day.", { own: "chat" });
  adoptOrphanedDrafts();
  assert.equal(ending(p), "superseded_care_number");
});

for (const [what, tell] of [
  ["pregnancy", () => learnFoodCare("I'm 14 weeks pregnant.", { own: "chat" })],
  ["breastfeeding", () => learnFoodCare("I'm breastfeeding.", { own: "chat" })],
  ["an eating disorder", () => learnFoodCare("I have had an eating disorder.", { own: "chat" })],
  ["an age under 18", () => repo.setProfile({ age: 16 })],
])
  test(`food care that turns a deficit off ends a lower target at once, and the line does not name why (${what})`, () => {
    for (const [mode, input] of [
      ["lead", {}],
      ["review_everything", {}],
      ["review_everything", { clinical: true }],
    ]) {
      resetTables("plan_proposals", "brain_decisions", "context_events", "memory", "nutrition_targets");
      mock.timers.reset();
      begin(mode, { sex: "female", age: 30 });
      const p = draft(2000);
      route(p, input);
      assert.equal(now(p).status, "draft");
      tell();
      assert.throws(() => repo.applyProposal(p.id));
      adoptOrphanedDrafts();
      assert.equal(ending(p), "superseded_food_numbers", `${what} ${mode}`);
      assert.doesNotMatch(JSON.stringify(said()), /pregnan|breast|eating disorder|\bage\b|under 18|doctor/i);
    }
  });

test("a protective raise ends when its signs settled, never because the log went thin", () => {
  begin("review_everything");
  const p = draft(2400, PROTECT);
  route(p);
  const sign = (names) => {
    const { parsed_json } = db.prepare("SELECT parsed_json FROM plan_proposals WHERE id = ?").get(p.id);
    const parsed = JSON.parse(parsed_json);
    parsed.proposal_truth.premise.signs = names;
    db.prepare("UPDATE plan_proposals SET parsed_json = ? WHERE id = ?").run(JSON.stringify(parsed), p.id);
  };
  sign(["underfuel"]);
  assert.ok(["insufficient_signal", "uncertain"].includes(repo.currentUnderfuelingRead(today()).state));
  assert.equal(fresh(p).status, "current");
  for (let i = 0; i < 6; i++) repo.addCheckin(day(-i), { energy: 4, sleep_feel: 4, soreness: 1 });
  for (const n of [1, 3, 5, 8, 10]) repo.setSessionFeedback(day(-n), { performance: 5 });
  assert.equal(repo.currentUnderfuelingRead(today()).state, "near_target");
  assert.equal(fresh(p).premise.change, "settled");
});

// ---------- nothing to read ----------

test("maintenance back to a formula leaves the draft waiting, and it never lands on that", () => {
  begin("review_everything");
  const waits = draft(2000);
  route(waits);
  record(0, { meals: false });
  assert.notEqual(estimateExpenditure(21).tdee_basis, "blended_outcome_prior");
  assert.equal(fresh(waits).status, "unverified");
  assert.throws(() => repo.applyProposal(waits.id), /can't be read/);
  for (const mode of ["review_everything", "announce_first", "lead"]) {
    repo.setSettings({ lead_mode: mode });
    clockAt(day(1), 9);
    adoptOrphanedDrafts();
    assert.deepEqual([now(waits).status, open().length], ["draft", 1], mode);
  }
  assert.equal(eats(), 2200);
});

test("one that can never be read again never lands, however long it waits", () => {
  begin();
  const p = draft(2000);
  route(p);
  for (let n = 1; n <= 20; n++) {
    clockAt(day(n), 7);
    record(0, { meals: false });
    applyDueAnnouncedDecisions(today());
    adoptOrphanedDrafts();
  }
  assert.notEqual(now(p).status, "applied");
  assert.equal(eats(), 2200);
});

test("one that lands by itself waits day by day until it can be read", () => {
  begin();
  const p = draft(2000);
  const { decision, effective_date } = route(p);
  record(0, { meals: false });
  clockAt(effective_date);
  assert.deepEqual(applyDueAnnouncedDecisions(effective_date).applied, []);
  assert.deepEqual([now(p).status, eats()], ["draft", 2200]);
  record(0);
  const next = repo.getBrainDecision(decision.id).effective_date;
  assert.equal(next, addDaysISO(effective_date, 1));
  clockAt(next);
  assert.deepEqual(applyDueAnnouncedDecisions(next).applied, [decision.id]);
  assert.equal(eats(), 2000);
});

// ---------- one ask ----------

test("the same direction again goes into the ask on screen; a bigger step is a new ask", () => {
  begin("review_everything");
  const first = draft(2000, CONFERENCE);
  route(first);
  const since = now(first).created_at;
  clockAt(day(3));
  const same = route(draft(2050, CONFERENCE));
  assert.deepEqual([same.kept_standing, asks(first), now(first).created_at], [true, 2050, since]);
  assert.match(open()[0].summary, /2050/);
  adoptOrphanedDrafts(); // the folded copy is a newer review, and does not end the ask it went into
  assert.equal(now(first).status, "draft");
  const bigger = draft(1950, CONFERENCE);
  route(bigger);
  assert.deepEqual([now(first).status, now(bigger).status, open().length], ["superseded", "draft", 1]);
});

for (const mode of ["lead", "announce_first", "review_everything"])
  test(`a protective raise ends a standing lower target at once, and is never replaced by one (${mode})`, () => {
    begin(mode, { loss: 0.1, target: 2300 }); // losing, on a measured 2550
    const lower = draft(2100);
    route(lower, { requested_tier: "ask" });
    assert.equal(now(lower).status, "draft");
    const raise = draft(2450, PROTECT);
    route(raise, { safety_response: true });
    assert.deepEqual([now(lower).status, now(raise).status], ["superseded", "draft"]);
    for (const kcal of [2100, 2300, 2400]) {
      const later = draft(kcal, CONFERENCE);
      assert.equal(route(later, { requested_tier: "ask" }).already_asked, true, String(kcal));
      assert.equal(now(later).status, "superseded");
    }
    adoptOrphanedDrafts();
    assert.deepEqual([now(raise).status, asks(raise)], ["draft", 2450]);
  });

test("a raise there is no room for is never put to them", () => {
  begin("review_everything"); // steady on 2200: that is their maintenance
  const p = draft(2350, PROTECT);
  assert.equal(route(p).retired, "superseded_at_maintenance");
  assert.deepEqual([now(p).status, open().length], ["superseded", 0]);
});

test("a recent no silences the same step down for three weeks, never a protective raise", () => {
  begin("review_everything");
  const p = draft(2000, CONFERENCE);
  route(p);
  repo.setProposalStatus(p.id, "discarded");
  clockAt(day(10));
  record(0);
  assert.equal(route(draft(1950, CONFERENCE)).declined_before, true);
  // They started the check-in themselves: they get its answer.
  const asked = draft(2000);
  assert.equal(route(asked, { asked_now: true }).review_required, true);
  repo.setProposalStatus(asked.id, "discarded");
  record(0.1);
  const raise = draft(2350, PROTECT);
  assert.equal(route(raise).review_required, true);
  repo.setProposalStatus(raise.id, "discarded");
  const again = draft(2350, PROTECT);
  assert.equal(route(again).review_required, true);
  repo.setProposalStatus(again.id, "discarded");
  clockAt(day(32));
  record(0);
  assert.equal(route(draft(2000, CONFERENCE)).review_required, true);
});

test("an Undo of a step that landed is a no as well", () => {
  begin();
  const routed = route(draft(2000));
  clockAt(routed.effective_date);
  applyDueAnnouncedDecisions(routed.effective_date);
  assert.equal(eats(), 2000);
  revertDecision(routed.decision.id);
  assert.equal(eats(), 2200);
  assert.equal(route(draft(2000)).declined_before, true);
});

test("a step nobody answers goes quiet; a protective one never does and does not age out", () => {
  begin("announce_first");
  const pace = draft(2000, CONFERENCE);
  route(pace, { requested_tier: "ask" });
  for (const n of [4, 8, 12, 16]) {
    clockAt(day(n), 20);
    record(0);
    route(draft(2000, CONFERENCE), { requested_tier: "ask" });
    adoptOrphanedDrafts();
  }
  assert.deepEqual([askIsQuiet(now(pace).parsed), now(pace).status], [true, "draft"]);
  record(0.1);
  // A target past its review window is no longer the one in force, so this one is recent.
  repo.setNutritionTarget({ target_kcal: 2200, protein_g: 170, source: "checkin" });
  const raise = draft(2350, PROTECT);
  route(raise, { requested_tier: "ask" });
  for (const n of [22, 30, 41]) {
    clockAt(day(n), 20);
    record(0.1);
    adoptOrphanedDrafts();
  }
  assert.deepEqual([now(raise).status, askIsQuiet(now(raise).parsed)], ["draft", false]);
});

test("the deficit watch still speaks after a no to another calorie idea", () => {
  begin("review_everything");
  const watch = {
    state: "sustained_cluster",
    arms: [],
    met_keys: [],
    signature: "s",
    reason: "Two signs have held.",
    protection: { raise: true, from_kcal: 2200, target_kcal: 2350, reason: "Two signs have held." },
  };
  clockAt(day(15)); // the target they eat to landed before the watch's own pause
  record(0);
  const p = draft(2000, CONFERENCE);
  route(p);
  repo.setProposalStatus(p.id, "discarded");
  record(0.1);
  assert.equal(runEnergyDeficiencyWatch(today(), { read: watch }).reason.includes("waiting for your decision"), true);
  const [ask] = open();
  repo.setProposalStatus(Number(ask.source_ref_key), "discarded");
  assert.match(runEnergyDeficiencyWatch(today(), { read: watch }).reason, /already been decided/);
});

// ---------- protein ----------

const STEP = { from_g: 170, to_g: 160, heading_g: 135, why: null };

test("a weigh-in never ends a protein step, alone or beside calories", () => {
  begin("review_everything");
  const alone = repo.createProposal("protein-step", "nutrition: protein step", "", {
    kind: "nutrition_target",
    summary: "Protein goes from 170 to 160 g a day.",
    nutrition: { target_kcal: null, protein_g: 160 },
    protein_step: STEP,
  });
  route(alone);
  const both = draft(2000, CHECKIN, { protein_step: STEP });
  route(both);
  assert.equal(open().length, 2);
  record(0.1); // the calorie half is over
  adoptOrphanedDrafts();
  assert.equal(now(alone).status, "draft");
  assert.deepEqual([now(both).status, asks(both), premise(both)], ["draft", null, null]);
  assert.match(now(both).parsed.summary, /Protein goes from 170 to 160/);
  record(0);
  adoptOrphanedDrafts();
  assert.equal(now(both).status, "draft");
  assert.equal(repo.applyProposal(both.id).ok, true);
  const target = repo.getActiveNutritionTarget();
  assert.deepEqual([target.target_kcal, target.protein_g], [2200, 160]);
});

// ---------- how low, how much, how often ----------

/** More to eat by their own formula: the floor under a team step rises with it. */
const moreActive = () => repo.setProfile({ activity_factor: 1.57 });
const landDue = (date) => {
  clockAt(date, 7);
  applyDueAnnouncedDecisions(date);
  adoptOrphanedDrafts();
};

test("a team step down stops at the floor, or is over when there is none left", () => {
  begin("review_everything", { target: 2000 });
  const floor = loweringFloorKcal();
  assert.ok(floor % 25 === 0 && floor > 1800 && floor <= 2000 - SMALLEST, String(floor));
  const p = draft(1800, CONFERENCE);
  route(p);
  assert.equal(asks(p), floor);
  assert.match(open()[0].summary, new RegExp(`from 2000 to ${floor} kcal`));
  assert.equal(repo.applyProposal(p.id).ok, true);
  assert.equal(eats(), floor);
  clockAt(day(20));
  record(0);
  const next = draft(floor - 200, CONFERENCE);
  assert.equal(route(next).retired, "superseded_at_floor");
  assert.match(JSON.stringify(said()), /cut/);
});

for (const [how, land] of [
  ["a yes", (p) => repo.applyProposal(p.id)],
  ["a boundary", (p, routed) => applyDueAnnouncedDecisions(routed.effective_date)],
  ["a caller that read nothing", (p, routed) => repo.applyProposal(p.id, { decisionId: routed.decision.id })],
])
  test(`a floor that rose since holds the step at the landing (${how})`, () => {
    begin(how === "a yes" ? "review_everything" : "lead", { target: 2100 });
    const p = draft(1875);
    const routed = route(p);
    assert.equal(asks(p), 1875);
    moreActive();
    const floor = loweringFloorKcal();
    assert.ok(floor > 1875 && floor <= 2000, String(floor));
    if (how === "a boundary") clockAt(routed.effective_date);
    land(p, routed);
    assert.equal(eats(), floor);
  });

test("an ask on a floor keeps its words, and a yes to it still lands no lower", () => {
  begin("review_everything", { target: 2000 });
  const p = draft(1800);
  route(p, { clinical: true });
  adoptOrphanedDrafts();
  assert.deepEqual([asks(p), now(p).parsed.summary], [1800, "Move calories to 1800."]);
  repo.applyProposal(p.id);
  assert.equal(eats(), loweringFloorKcal());
});

test("a raise, a hold and their own number are neither floored, bounded nor spaced", () => {
  begin("review_everything", { target: 2400, loss: 0.15 });
  userSetNutritionTarget({ target_kcal: 2300 });
  const raise = draft(2600, PROTECT);
  assert.equal(route(raise).review_required, true);
  assert.equal(asks(raise), 2600);
  repo.setProposalStatus(raise.id, "discarded");
  assert.equal(route(draft(2300, CONFERENCE)).review_required, true);
  userSetNutritionTarget({ target_kcal: 2040 });
  assert.equal(eats(), 2040);
});

test("one step down is 250 at most, stored and said at that", () => {
  begin("review_everything");
  const p = draft(1900, CONFERENCE);
  assert.deepEqual([asks(p), premise(p).step_kcal], [1950, -250]);
  assert.match(now(p).parsed.summary, /by 250 a day, from 2200 to 1950/);
  assert.doesNotMatch(JSON.stringify([now(p).parsed.rationale, now(p).parsed.nutrition]), /1900/);
});

test("two weeks between steps down, whoever took the last one", () => {
  begin("review_everything", { target: 2400 });
  userSetNutritionTarget({ target_kcal: 2300 });
  for (const n of [0, 5, 13]) {
    clockAt(day(n));
    record(0);
    const p = draft(2150, CONFERENCE);
    assert.equal(route(p).retired, "superseded_too_soon", String(n));
    assert.deepEqual([now(p).status, open().length], ["superseded", 0]);
  }
  assert.deepEqual(said(), []);
  clockAt(day(14));
  record(0);
  // Ending early was not a no.
  assert.equal(route(draft(2150, CONFERENCE)).review_required, true);
});

test("a step down that was undone does not start the two weeks", () => {
  begin();
  const routed = route(draft(2000));
  landDue(routed.effective_date);
  assert.equal(eats(), 2000);
  assert.equal(route(draft(1900)).retired, "superseded_too_soon");
  revertDecision(routed.decision.id);
  assert.notEqual(route(draft(1950)).retired, "superseded_too_soon");
});

test("in lead mode two evenings of asking for less land one step, not two", () => {
  begin("lead", { target: 2350 });
  for (const n of [0, 1]) {
    clockAt(day(n), 20);
    record(0);
    route(draft(eats() - 150, CONFERENCE), { requested_tier: "ask" });
    adoptOrphanedDrafts();
    landDue(day(n + 1));
    landDue(day(n + 2));
  }
  assert.equal(eats(), 2200);
});

test("less food is not suggested the evening a protective raise lands, nor for two weeks", () => {
  begin("lead", { loss: 0.1, target: 2300 });
  const raise = route(draft(2450, PROTECT), { safety_response: true });
  landDue(raise.effective_date);
  assert.equal(eats(), 2450);
  clockAt(raise.effective_date, 20);
  const evening = draft(2250, CONFERENCE);
  assert.equal(route(evening, { requested_tier: "ask" }).retired, "superseded_fuel_first");
  // Nor when they start the check-in themselves.
  assert.equal(route(draft(2250), { asked_now: true }).retired, "superseded_fuel_first");
  adoptOrphanedDrafts();
  landDue(addDaysISO(raise.effective_date, 1));
  assert.equal(eats(), 2450);
  clockAt(addDaysISO(raise.effective_date, 14));
  record(0.1);
  assert.equal(route(draft(2250, CONFERENCE)).pending, true);
});

/** Two ended illnesses, and energy that has slid for weeks: the deficit watch's own cluster. */
function showSign() {
  for (const n of [45, 30])
    repo.addContextEvent({
      kind: "illness",
      title: "A cold",
      start_date: addDaysISO(today(), -n),
      end_date: addDaysISO(today(), 3 - n),
    });
  for (let i = 0; i < 40; i++) repo.addCheckin(addDaysISO(today(), -i), { energy: i < 14 ? 1 : i < 26 ? 3 : 5 });
  assert.equal(repo.currentEnergyDeficiencyRead(today()).state, "sustained_cluster");
}

test("a yes never lands a step down while a sign of too little food shows, and says why", () => {
  begin("review_everything", { loss: 0.1 });
  const p = draft(2000);
  route(p);
  showSign(); // and no sweep before the tap
  assert.throws(
    () => repo.applyProposal(p.id),
    (err) => {
      assert.match(err.message, /^Your target stays where it is: .*food|^Your target stays where it is: eating enough/);
      return true;
    }
  );
  assert.deepEqual([now(p).status, eats()], ["draft", 2200]);
});

test("the sweep ends a waiting step down when such a sign shows, with a line; one on a floor waits as written", () => {
  begin("review_everything", { loss: 0.1 });
  const p = draft(2000);
  route(p);
  showSign();
  adoptOrphanedDrafts();
  assert.deepEqual([now(p).status, ending(p), eats()], ["superseded", "superseded_fuel_first", 2200]);
  assert.match(JSON.stringify(said()), /food|eating enough/);

  resetTables("context_events", "checkins");
  const floored = draft(2000);
  route(floored, { clinical: true });
  showSign();
  adoptOrphanedDrafts();
  assert.equal(route(floored).review_required, true);
  assert.deepEqual([now(floored).status, now(floored).parsed.summary], ["draft", "Move calories to 2000."]);
  assert.throws(() => repo.applyProposal(floored.id), /^\w*Error: Your target stays where it is: /);
  assert.equal(eats(), 2200);
});

test("a step down waiting for its boundary ends there when such a sign shows", () => {
  begin("lead", { loss: 0.1 });
  const p = draft(2000);
  const routed = route(p);
  clockAt(routed.effective_date);
  showSign();
  applyDueAnnouncedDecisions(routed.effective_date);
  assert.deepEqual([ending(p), eats()], ["superseded_fuel_first", 2200]);
});

test("a check-in they started inside the two weeks is a question, and only their yes lands it", () => {
  begin("lead", { target: 2400 });
  userSetNutritionTarget({ target_kcal: 2300 });
  const p = draft(2150);
  const routed = route(p, { asked_now: true });
  assert.deepEqual([routed.review_required, now(p).status], [true, "draft"]);
  for (const n of [1, 2, 15, 16]) {
    landDue(day(n));
    record(0);
  }
  assert.deepEqual([now(p).status, eats()], ["draft", 2300]);
  assert.equal(repo.applyProposal(p.id).ok, true);
  assert.equal(eats(), 2150);
});

test("a review window running out does not end a protective ask; a pace step ends with it", () => {
  begin("announce_first", { loss: 0.1 });
  const raise = draft(2350, PROTECT);
  const pace = draft(1950);
  clockAt(day(40));
  record(0.1);
  const inForce = repo.computeGoalCheck().effective_target.target_kcal;
  assert.ok(inForce < 2200);
  assert.equal(fresh(pace).premise.change, "target_moved");
  const read = fresh(raise);
  assert.deepEqual([read.status, read.premise.target_kcal], ["current", inForce + 150]);
  route(raise, { requested_tier: "ask" });
  adoptOrphanedDrafts();
  assert.deepEqual([now(raise).status, asks(raise)], ["draft", inForce + 150]);
  assert.match(now(raise).parsed.summary, new RegExp(`by 150 a day, from ${inForce} to ${inForce + 150}`));
});

test("half of a package is not a lone draft's to end", () => {
  begin("announce_first", { loss: 0.15 });
  const half = draft(2300, PROTECT);
  const routed = route(half, { safety_response: true, coordinated_update: true, coordination_key: "fuel-and-rest" });
  const lone = draft(2400, PROTECT);
  route(lone, { safety_response: true });
  assert.deepEqual(
    [now(half).status, repo.getBrainDecision(routed.decision.id).status],
    ["draft", routed.decision.status]
  );
  assert.equal(now(lone).status, "draft");
});
