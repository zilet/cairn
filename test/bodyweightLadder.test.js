// The bodyweight ladder: for someone with no weight to add, the next step is a harder
// version of the movement, earned by the log and made by the server's ordinary bounded path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import {
  GENERAL_RUNG_FLOOR_REPS,
  LADDER_PATTERNS,
  ladderFor,
  rungOf,
  STRENGTH_RUNG_FLOOR_REPS,
} from "../dist/repo/bodyweight-ladder.js";
import { parseEquipmentCapability, standingCapability } from "../dist/repo/equipment-capability.js";
import { fitOrSubstitute } from "../dist/repo/equipment-fit.js";
import { liftAlternatives } from "../dist/repo/exercise-suggestions.js";
import { keepsToSteadyRungs, steadyRungsOnly } from "../dist/repo/steadiness.js";
import { bodyweightLadderSteps, RUNG_RETRY_DAYS, rungSettling } from "../dist/repo/bodyweight-progress.js";
import {
  rungStepPayload,
  settleUnitPlateau,
  unitPlateauChangeStillFits,
} from "../dist/domain/brain/unit-plateau-change.js";
import {
  adoptOrphanedDrafts,
  applyDueAnnouncedDecisions,
  applyProposalWithAutonomy,
  revertDecision,
} from "../dist/domain/brain/autonomy-service.js";
import { hearRungAnswers } from "../dist/domain/training/rung-answers.js";
import { capabilityRead } from "../dist/repo/strength-capability.js";
import { addContextEvent } from "../dist/repo/health.js";
import { ladderChangeRows } from "../dist/repo/unit-plateau.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { bumpTrainingDataVersion } from "../dist/repo/training-cache.js";

const today = () => localDateISO();
const day = (delta) => addDaysISO(today(), delta);
const names = (n = 0) => repo.getPlan()[n].items.map((i) => i.exercise);
const item = (name, n = 0) => repo.getPlan()[n].items.find((i) => i.exercise === name);

function plan(days, { equipment = "no equipment", lead = "lead", age = 34 } = {}) {
  repo.setSettings({ lead_mode: lead });
  repo.setProfile({ age });
  repo.setEquipmentProfile(equipment);
  repo.replacePlan(
    days.map((items, i) => ({
      day_number: i + 1,
      name: `Day ${i + 1}`,
      items: items.map(([exercise, rep_low, rep_high, target_weight = null]) => ({
        exercise,
        sets: 3,
        rep_low,
        rep_high,
        target_weight,
      })),
    }))
  );
  written(-200);
}
function written(delta) {
  db.prepare(`UPDATE plan_items SET prescribed_at = ?`).run(day(delta));
  bumpTrainingDataVersion();
}
function log(exercise, delta, reps, weight = null) {
  for (const r of reps) repo.logSetByName({ exercise, weight, reps: r, date: day(delta) });
}
// The change, moved into the past so the next week can be read.
function age(id, days) {
  db.prepare(`UPDATE plan_proposals SET created_at = datetime(created_at, ?) WHERE id = ?`).run(`-${days} days`, id);
  const row = db.prepare(`SELECT parsed_json FROM plan_proposals WHERE id = ?`).get(id);
  const parsed = JSON.parse(row.parsed_json);
  parsed.unit_plateau.as_of = day(-days);
  db.prepare(`UPDATE plan_proposals SET parsed_json = ? WHERE id = ?`).run(JSON.stringify(parsed), id);
  bumpTrainingDataVersion();
}
const TOP = [15, 15, 15];
const steps = () => bodyweightLadderSteps(today(), { rows: ladderChangeRows(), touches: () => false, block_id: null });

test("two capped sessions at the raised range earn the next rung, on every day it sits on, with Undo", () => {
  plan([[["Push-Up", 11, 15]], [["Push-Up", 11, 15]]]);
  log("Push-Up", -5, TOP);
  assert.equal(settleUnitPlateau({ act: true }).status, "none", "one session earns nothing");
  log("Push-Up", -2, TOP);
  const out = settleUnitPlateau({ act: true });
  assert.equal(out.status, "routed", JSON.stringify(out));
  assert.equal(out.to_lift, "Feet-Elevated Push-Up");
  for (const n of [0, 1]) {
    const next = item("Feet-Elevated Push-Up", n);
    assert.deepEqual([next.sets, next.rep_low, next.rep_high, next.target_weight], [3, 8, 12, null]);
  }
  for (const text of [out.summary, out.explanation]) {
    assert.ok(!violatesReadingGrammar(text), text);
    assert.doesNotMatch(text, /\bmust\b|\bshould\b|\d/i);
  }
  assert.match(out.explanation, /Undo/);
  assert.equal(settleUnitPlateau({ act: true }).status, "none", "one change of the unit a week");
  assert.equal(revertDecision(out.decision_id).ok, true);
  assert.deepEqual([names(0), names(1)], [["Push-Up"], ["Push-Up"]]);
  assert.equal(item("Push-Up").rep_low, 11);
  // The no stands for the block.
  written(-200);
  assert.equal(steps()[0].code, "declined");
  assert.equal(settleUnitPlateau({ act: true }).status, "none");
});

test("the single range move comes before the rung", () => {
  plan([[["Push-Up", 8, 12]]]);
  log("Push-Up", -5, [12, 12, 12]);
  log("Push-Up", -2, [12, 12, 12]);
  assert.equal(steps()[0].code, "range_first");
  log("Push-Up", -9, [12, 12, 12]);
  log("Push-Up", -12, [12, 12, 12]);
  assert.equal(steps()[0].code, "step", "a range move that never came stops holding it");
});

test("two sessions under the floor step back one, one does not, and the harder rung then waits", () => {
  plan([[["Feet-Elevated Push-Up", 8, 12]]]);
  log("Feet-Elevated Push-Up", -5, [GENERAL_RUNG_FLOOR_REPS - 1, 6, 5]);
  assert.equal(steps()[0].direction, null);
  log("Feet-Elevated Push-Up", -2, [7, 6, 5]);
  const out = settleUnitPlateau({ act: true });
  assert.equal(out.to_lift, "Push-Up", JSON.stringify(out));
  assert.deepEqual(names(), ["Push-Up"]);
  age(out.proposal_id, 14);
  written(-200);
  db.prepare(`UPDATE plan_items SET rep_low = 11, rep_high = 15`).run();
  log("Push-Up", -4, TOP);
  log("Push-Up", -1, TOP);
  assert.equal(steps()[0].code, "retry_wait");
  age(out.proposal_id, RUNG_RETRY_DAYS);
  assert.equal(steps()[0].code, "step");
});

test("a step back returns to the range they had already earned, and does not read as a slide", () => {
  plan([[["Feet-Elevated Push-Up", 8, 12]]]);
  for (const d of [-40, -36, -33, -29, -26, -22, -15, -12]) log("Push-Up", d, TOP);
  log("Feet-Elevated Push-Up", -9, [6, 5, 5]);
  log("Feet-Elevated Push-Up", -7, [6, 5, 4]);
  settleUnitPlateau({ act: true });
  assert.deepEqual([item("Push-Up").rep_low, item("Push-Up").rep_high], [11, 15]);
});

test("a strength rung has its own lower floor", () => {
  const archer = ladderFor("horizontal-push").at(-1);
  assert.equal(archer.step_back_under, STRENGTH_RUNG_FLOOR_REPS);
  plan([[["Archer Push-Up", 5, 8]]]);
  log("Archer Push-Up", -5, [5, 5, 4]);
  log("Archer Push-Up", -2, [5, 4, 4]);
  assert.equal(steps()[0].direction, null);
  log("Archer Push-Up", -1, [4, 4, 3]);
  log("Archer Push-Up", 0, [4, 3, 3]);
  assert.equal(steps()[0].direction, "back");
});

test("an injury stops the way up and never the way back", () => {
  plan([[["Push-Up", 11, 15]]]);
  log("Push-Up", -5, TOP);
  log("Push-Up", -2, TOP);
  addContextEvent({ kind: "injury", title: "Shoulder pain", detail: "shoulder hurts pressing", start_date: day(-1) });
  assert.equal(settleUnitPlateau({ act: true }).status, "none");
  assert.deepEqual(names(), ["Push-Up"]);
  plan([[["Feet-Elevated Push-Up", 8, 12]]]);
  log("Feet-Elevated Push-Up", -5, [6, 5, 5]);
  log("Feet-Elevated Push-Up", -2, [6, 5, 4]);
  assert.equal(settleUnitPlateau({ act: true }).to_lift, "Push-Up");
});

const MODES = ["lead", "announce_first", "review_everything"];
function clear() {
  db.exec(`DELETE FROM brain_decisions; DELETE FROM plan_proposals; DELETE FROM logged_sets; DELETE FROM sessions`);
  bumpTrainingDataVersion();
}
// Every sweep that could land a held draft while nobody answers, days later.
function silence(id) {
  for (let i = 0; i < 3; i++) {
    age(id, 3);
    db.prepare(`UPDATE brain_decisions SET created_at = datetime(created_at, '-3 days')`).run();
    adoptOrphanedDrafts();
    applyDueAnnouncedDecisions(day(9));
    settleUnitPlateau({ act: true });
  }
}

test("a riskier rung waits for a yes in every lead mode, and silence never lands it", () => {
  for (const lead of MODES) {
    clear();
    plan([[["Feet-Elevated Push-Up", 11, 15]]], { lead });
    log("Feet-Elevated Push-Up", -5, TOP);
    log("Feet-Elevated Push-Up", -2, TOP);
    const out = settleUnitPlateau({ act: true });
    assert.equal(out.to_lift, "Archer Push-Up", JSON.stringify(out));
    assert.equal(out.tier, "ask", lead);
    assert.match(out.explanation, /more reps, a slower way down/);
    silence(out.proposal_id);
    assert.deepEqual(names(), ["Feet-Elevated Push-Up"], lead);
    assert.equal(repo.getProposal(out.proposal_id).status, "draft", "the same one question still stands");
    assert.equal(ladderChangeRows().length, 1, "asked once");
    // Routed again by anyone, it is still a question.
    applyProposalWithAutonomy(out.proposal_id, { requested_tier: "quiet_apply", explicit_user_request: true });
    assert.deepEqual(names(), ["Feet-Elevated Push-Up"]);
    // Their yes lands it.
    repo.applyProposal(out.proposal_id);
    assert.deepEqual(names(), ["Archer Push-Up"]);
    assert.equal(item("Archer Push-Up").rep_low, 5);
  }
});

test("the question reaches Today in lead, survives a softer session, and a no is remembered", () => {
  plan([[["Feet-Elevated Push-Up", 11, 15]]]);
  log("Feet-Elevated Push-Up", -5, TOP);
  log("Feet-Elevated Push-Up", -2, TOP);
  const out = settleUnitPlateau({ act: true });
  assert.ok(repo.listAttentionReviewHeldProposals().some((p) => p.id === out.proposal_id));
  const { context_json } = db.prepare(`SELECT context_json FROM brain_decisions WHERE id = ?`).get(out.decision_id);
  assert.equal(JSON.parse(context_json).review_reasons[0], out.explanation, "its own words, whole");
  log("Feet-Elevated Push-Up", 0, [14, 12, 11]);
  settleUnitPlateau({ act: true });
  assert.equal(repo.getProposal(out.proposal_id).status, "draft");
  repo.setProposalStatus(out.proposal_id, "discarded");
  age(out.proposal_id, 10);
  log("Feet-Elevated Push-Up", 0, TOP);
  assert.equal(settleUnitPlateau({ act: true }).status, "none");
});

test("pain withdraws the question", () => {
  plan([[["Feet-Elevated Push-Up", 11, 15]]]);
  log("Feet-Elevated Push-Up", -5, TOP);
  log("Feet-Elevated Push-Up", -2, TOP);
  const out = settleUnitPlateau({ act: true });
  addContextEvent({ kind: "injury", title: "Shoulder pain", detail: "shoulder hurts pressing", start_date: day(-1) });
  settleUnitPlateau({ act: true });
  assert.equal(repo.getProposal(out.proposal_id).status, "superseded");
});

test("a movement consideration on the area makes the step up a question, and changes nothing else", () => {
  for (const lead of MODES) {
    clear();
    plan([[["Push-Up", 11, 15]]], { lead });
    repo.setProfile({
      movement_considerations: [{ label: "Stiff shoulder", detail: "old shoulder stiffness, painless" }],
    });
    log("Push-Up", -5, TOP);
    log("Push-Up", -2, TOP);
    const out = settleUnitPlateau({ act: true });
    assert.equal(out.tier, "ask", JSON.stringify(out));
    assert.match(out.explanation, /what you told us|way you move/);
    silence(out.proposal_id);
    assert.deepEqual(names(), ["Push-Up"]);
    assert.deepEqual([item("Push-Up").sets, item("Push-Up").rep_low], [3, 11], "nothing is reduced");
  }
  // A step back is not held by it.
  clear();
  plan([[["Feet-Elevated Push-Up", 8, 12]]]);
  log("Feet-Elevated Push-Up", -5, [6, 5, 5]);
  log("Feet-Elevated Push-Up", -2, [6, 5, 4]);
  assert.equal(settleUnitPlateau({ act: true }).tier, "quiet_apply");
});

test("which rungs ask, and which are kept from someone on steady rungs", () => {
  const all = LADDER_PATTERNS.flatMap((p) => ladderFor(p));
  assert.deepEqual(
    all.filter((r) => r.needs_yes).map((r) => r.name),
    [
      "Archer Push-Up",
      "Feet-Elevated Pike Push-Up",
      "Handstand Wall Negative",
      "Box Pistol Squat",
      "Pistol Squat",
      "Nordic Curl Negative",
      "Nordic Curl",
      "Pull-Up Negative",
    ]
  );
  assert.deepEqual(
    all.filter((r) => r.unsteady && !r.needs_yes).map((r) => r.name),
    ["Feet-Elevated Push-Up", "Pike Push-Up", "Bodyweight Bulgarian Split Squat", "Bodyweight Single-Leg RDL"]
  );
  const known = { falls: null, low_bone_density: null };
  assert.equal(keepsToSteadyRungs({ age_band: "18-64", ...known }), false);
  assert.equal(keepsToSteadyRungs({ age_band: "65+", ...known }), true);
  assert.equal(keepsToSteadyRungs({ age_band: "unknown", ...known }), true);
  assert.equal(keepsToSteadyRungs({ age_band: "18-64", falls: true, low_bone_density: null }), true);
  assert.equal(keepsToSteadyRungs({ age_band: "18-64", falls: null, low_bone_density: true }), true);
});

test("sixty-five and over, or an unknown age: the climb ends at the last steady rung, with room to work", () => {
  for (const age of [68, null]) {
    clear();
    plan(
      [
        [
          ["Bodyweight Split Squat", 11, 15],
          ["Push-Up", 8, 12],
          ["Single-Leg Glute Bridge", 11, 15],
        ],
      ],
      { age }
    );
    // The one range move is taken first, so what is left is the end of the climb.
    log("Push-Up", -14, [12, 12, 12]);
    log("Push-Up", -12, [12, 12, 12]);
    repo.applyProposal(repo.buildProgressionProposal(1, { forNextSession: true }).proposal.id);
    assert.deepEqual([item("Push-Up").rep_low, item("Push-Up").rep_high], [11, 15]);
    written(-10);
    for (const lift of names()) for (const d of [-9, -7, -5, -2]) log(lift, d, TOP);
    assert.ok(
      steps().every((s) => s.to == null && s.code === "top"),
      JSON.stringify(steps())
    );
    assert.equal(settleUnitPlateau({ act: true }).status, "none");
    const card = repo.nextPrescription("Push-Up");
    assert.equal(card.suggested.sets, 3, "the effort is untouched");
    assert.match(card.why, /slow|pause/i);
    assert.doesNotMatch(card.why, /Feet-Elevated/);
    // Nor as a stand-in, a suggestion or an example.
    const none = standingCapability(parseEquipmentCapability("no equipment"));
    const press = fitOrSubstitute("Overhead Press", none, { target_weight: 95, steady: steadyRungsOnly() });
    assert.equal(press.stand_in.exercise, "Backpack Overhead Press");
    for (const lift of ["Overhead Press", "Back Squat", "Romanian Deadlift", "Barbell Bench Press"])
      for (const by_choice of [false, true])
        for (const v of liftAlternatives(lift, { limit: 20, care: { by_choice } }))
          assert.ok(!rungOf(v.name)?.unsteady, `${lift} -> ${v.name}`);
  }
});

test("a rung that asks is never a stand-in, and an agent cannot plan one in", () => {
  plan([[["Push-Up", 8, 12]]]);
  const none = standingCapability(parseEquipmentCapability("no equipment"));
  const taken = ladderFor("vertical-push")
    .filter((r) => !r.needs_yes)
    .map((r) => r.name);
  const answer = fitOrSubstitute("Overhead Press", none, { taken, steady: false });
  assert.ok(answer.kind === "none" || !rungOf(answer.stand_in.exercise)?.needs_yes, JSON.stringify(answer));
  assert.ok(liftAlternatives("Overhead Press", { limit: 20 }).every((v) => !rungOf(v.name)?.needs_yes));
  const draft = repo.createProposal("claude", "auto: evolve", "", {
    summary: "Swap",
    changes: [{ day_number: 1, swap: { from: "Push-Up", to: "Archer Push-Up" }, reason: "x" }],
  });
  const routed = applyProposalWithAutonomy(draft.id, {});
  assert.equal(routed.review_required, true, JSON.stringify(routed));
  assert.deepEqual(names(), ["Push-Up"]);
});

test("a request is a yes only to the rung it names", () => {
  const ask = (asked_in, instruction = "background: chat signal") => {
    clear();
    plan([[["Push-Up", 8, 12]]]);
    const draft = repo.createProposal("claude", instruction, "", {
      summary: "Harder push work",
      changes: [{ day_number: 1, swap: { from: "Push-Up", to: "Archer Push-Up" }, reason: "x" }],
    });
    return applyProposalWithAutonomy(draft.id, { explicit_user_request: true, asked_in });
  };
  for (const words of [
    "make my push work harder",
    "",
    "elevate my push-ups",
    "I hate archer push-ups",
    "are archer push-ups safe?",
    "my friend does archer push-ups",
  ]) {
    assert.equal(ask(words).review_required, true, words);
    assert.deepEqual(names(), ["Push-Up"], words);
  }
  ask("swap my push-ups for archer pushups please");
  assert.deepEqual(names(), ["Archer Push-Up"]);
});

test("a no in chat closes the open question and stands like the button's", () => {
  plan([[["Feet-Elevated Push-Up", 11, 15]]]);
  for (const d of [-12, -10, -5, -2]) log("Feet-Elevated Push-Up", d, TOP);
  assert.equal(steps()[0].to.name, "Archer Push-Up");
  const out = settleUnitPlateau({ act: true });
  assert.equal(out.tier, "ask");
  hearRungAnswers("no archer push-ups please");
  assert.equal(repo.getProposal(out.proposal_id).status, "discarded");
  assert.equal(steps()[0].code, "declined");
  assert.equal(settleUnitPlateau({ act: true }).status, "none");
});

test("the questions are calm, whole and offer staying put", () => {
  const steps_ = [];
  for (const pattern of LADDER_PATTERNS) {
    const rungs = ladderFor(pattern);
    rungs.forEach((to, i) => {
      if (i && to.needs_yes)
        for (const needs_yes of ["rung", "considered"]) steps_.push({ from: rungs[i - 1], to, needs_yes });
    });
  }
  for (const s of steps_)
    for (let d = 0; d < 6; d++) {
      const step = { ...s, unit_key: "u", lift: s.from.name, slots: [], direction: "up", since: today() };
      const payload = rungStepPayload(step, day(d), null);
      for (const text of [payload.summary, payload.rationale]) {
        assert.ok(!violatesReadingGrammar(text), text);
        assert.doesNotMatch(text, /\bmust\b|\bshould\b|\d|Undo/i);
        assert.ok(text.length <= 300, `${text.length} ${text}`);
      }
      assert.match(payload.rationale, /pause/);
      assert.equal(payload.unit_plateau.needs_yes, true);
    }
});

test("a new rung settles for two sessions before its range may move; a gym lift does not wait", () => {
  plan([[["Feet-Elevated Push-Up", 8, 12]]]);
  log("Feet-Elevated Push-Up", -5, [12, 12, 12]);
  assert.equal(rungSettling("Feet-Elevated Push-Up"), true);
  const first = repo.nextPrescription("Feet-Elevated Push-Up");
  assert.notEqual(first.escalated, "rep_range");
  assert.equal(first.suggested.rep_low, 8);
  log("Feet-Elevated Push-Up", -2, [12, 12, 12]);
  assert.equal(repo.nextPrescription("Feet-Elevated Push-Up").escalated, "rep_range");
  clear();
  plan([[["Push-Up", 8, 12]]], { equipment: "full gym" });
  log("Push-Up", -2, [12, 12, 12]);
  assert.equal(rungSettling("Push-Up"), false);
  assert.equal(repo.nextPrescription("Push-Up").escalated, "rep_range", "exactly as before");
});

test("a held step is withdrawn once the log no longer says so", () => {
  plan([[["Push-Up", 11, 15]]], { lead: "review_everything" });
  log("Push-Up", -5, TOP);
  log("Push-Up", -2, TOP);
  const out = settleUnitPlateau({ act: true });
  assert.equal(out.tier, "ask");
  assert.equal(unitPlateauChangeStillFits(repo.getProposal(out.proposal_id).parsed, today(), out.proposal_id), "fits");
  log("Push-Up", 0, [9, 8, 7]);
  assert.equal(unitPlateauChangeStillFits(repo.getProposal(out.proposal_id).parsed, today(), out.proposal_id), "gone");
});

test("weight to add, or nothing said, and the ladder never speaks", () => {
  for (const equipment of ["full gym", null, "dumbbells", "a barbell and a rack"]) {
    plan([[["Push-Up", 11, 15]]], { equipment });
    log("Push-Up", -5, TOP);
    log("Push-Up", -2, TOP);
    assert.deepEqual(steps(), [], String(equipment));
  }
});

test("a gym history never puts a number on a rung", () => {
  plan([[["Knee Push-Up", 13, 18]]]);
  for (const d of [-20, -15, -10]) {
    log("Barbell Bench Press", d, [8, 8, 8], 185);
    log("Push-Up", d, [10, 10], 45);
  }
  log("Knee Push-Up", -5, [18, 18, 18]);
  log("Knee Push-Up", -2, [18, 18, 18]);
  const out = settleUnitPlateau({ act: true });
  assert.equal(out.to_lift, "Push-Up", JSON.stringify(out));
  assert.equal(item("Push-Up").target_weight, null);
});

test("a second push on the day does not block the climb or pile up drafts", () => {
  plan([
    [
      ["Push-Up", 11, 15],
      ["Diamond Push-Up", 8, 12],
    ],
  ]);
  log("Push-Up", -5, TOP);
  log("Push-Up", -2, TOP);
  settleUnitPlateau({ act: true });
  assert.ok(names().includes("Feet-Elevated Push-Up"), JSON.stringify(names()));
});

test("moving up reads as climbing, never as a slide, and histories stay apart", () => {
  plan([[["Feet-Elevated Push-Up", 8, 12]]]);
  for (const d of [-42, -38, -35, -31, -28, -24]) log("Push-Up", d, TOP);
  for (const d of [-17, -14, -10, -7, -3, -1]) log("Feet-Elevated Push-Up", d, [8, 8, 7]);
  const unit = capabilityRead(today()).units.find((u) => u.key === "horizontal-push:flat");
  assert.equal(unit.verdict, "climbing", JSON.stringify(unit));
  const lifts = unit.contributors.map((c) => c.exercise ?? c.name);
  assert.ok(lifts.includes("Push-Up") && lifts.includes("Feet-Elevated Push-Up"), JSON.stringify(unit.contributors));
});

test("no trigger reads a new rung as a stall, a deload or a food problem", () => {
  plan([[["Feet-Elevated Push-Up", 8, 12]]]);
  for (const d of [-42, -38, -35, -31, -28, -24]) log("Push-Up", d, TOP);
  for (const d of [-17, -14, -10, -7, -3, -1]) log("Feet-Elevated Push-Up", d, [8, 8, 7]);
  const state = repo.getProgramState(today());
  const json = JSON.stringify(state.lifts ?? []);
  for (const l of state.lifts ?? []) {
    if (/Push-Up/.test(l.exercise ?? l.name ?? "")) assert.doesNotMatch(String(l.status), /plateau|regress|slip/, json);
  }
  assert.notEqual(state.mesocycle?.phase, "deload-due");
});

test("an illness holds the step up and never the step back", () => {
  plan([[["Push-Up", 11, 15]]]);
  log("Push-Up", -5, TOP);
  log("Push-Up", -2, TOP);
  const ill = addContextEvent({ kind: "life_event", title: "Head cold", start_date: today() });
  const held = settleUnitPlateau({ act: true });
  assert.notEqual(held.status, "routed", JSON.stringify(held));
  assert.ok(held.blocked.some((b) => b.code === "illness"));
  assert.deepEqual(names(), ["Push-Up"]);
  repo.resolveContextEvent(ill.id);
  assert.equal(settleUnitPlateau({ act: true }).to_lift, "Feet-Elevated Push-Up", "it comes once it ends");
});

test("an illness lets the easier rung in", () => {
  plan([[["Feet-Elevated Push-Up", 8, 12]]]);
  log("Feet-Elevated Push-Up", -5, [7, 6, 5]);
  log("Feet-Elevated Push-Up", -2, [7, 6, 5]);
  addContextEvent({ kind: "life_event", title: "Head cold", start_date: today() });
  assert.equal(settleUnitPlateau({ act: true }).to_lift, "Push-Up");
});
