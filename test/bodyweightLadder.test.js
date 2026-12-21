// The bodyweight ladder: for someone with no weight to add, the next step is a harder
// version of the movement, earned by the log and made by the server's ordinary bounded path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { GENERAL_RUNG_FLOOR_REPS, ladderFor, STRENGTH_RUNG_FLOOR_REPS } from "../dist/repo/bodyweight-ladder.js";
import { bodyweightLadderSteps, RUNG_RETRY_DAYS } from "../dist/repo/bodyweight-progress.js";
import { settleUnitPlateau, unitPlateauChangeStillFits } from "../dist/domain/brain/unit-plateau-change.js";
import { revertDecision } from "../dist/domain/brain/autonomy-service.js";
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

function plan(days, { equipment = "no equipment", lead = "lead" } = {}) {
  repo.setSettings({ lead_mode: lead });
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

test("a movement consideration on the area makes the step up a question, or a heads-up under lead", () => {
  for (const [lead, tier] of [
    ["review_everything", "ask"],
    ["lead", "announce"],
  ]) {
    db.exec(`DELETE FROM plan_proposals; DELETE FROM brain_decisions; DELETE FROM logged_sets; DELETE FROM sessions`);
    plan([[["Push-Up", 11, 15]]], { lead });
    repo.setProfile({
      movement_considerations: [{ label: "Stiff shoulder", detail: "old shoulder stiffness, painless" }],
    });
    log("Push-Up", -5, TOP);
    log("Push-Up", -2, TOP);
    const out = settleUnitPlateau({ act: true });
    assert.equal(out.tier, tier, JSON.stringify(out));
    assert.deepEqual(names(), ["Push-Up"], "nothing moves today");
    if (tier === "ask") assert.match(out.explanation, /what you told us|way you move/);
  }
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
