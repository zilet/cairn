// What a lift says while a recovery week eases it (repo/recovery-voice.ts), and the one
// dose and one name every surface gives that week.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { composedDayCard, recoveryDayCard } from "../dist/domain/training/day-card.js";
import { dayDetail } from "../dist/domain/training/day-detail.js";
import { planLookAhead } from "../dist/domain/training/plan-look-ahead.js";
import { adaptationWordsAreOver } from "../dist/repo/plan-adaptations.js";
import { recoveryItemNote, speaksOfEndedAdaptation, withoutUndoWords } from "../dist/repo/recovery-voice.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { pushHolds } from "../dist/repo/training-drive-read.js";
import { asLivedStage, rungStage, weekFrameLine } from "../dist/repo/week-stage.js";

const today = localDateISO();
const dow = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();

function pushDayToday() {
  const day = repo.savePlanDay(1, "Push", "Shoulders and chest", [
    { exercise: "Overhead Press", sets: 2, rep_low: 6, rep_high: 8, target_weight: 70 },
    { exercise: "Incline DB Press", sets: 3, rep_low: 6, rep_high: 10, target_weight: 55, note: "Elbows at 45°." },
    { exercise: "Dead Hang", mode: "timed", sets: 2, target_seconds: 60 },
  ]);
  repo.setProfile({ strength_schedule: { days: [{ dow: dow(today) }] } });
  return day;
}

function recoveryRunning() {
  const cycle = repo.scheduleRecoveryCycle({ effective_on: addDaysISO(today, -1), reason: "asked for" });
  repo.activateRecoveryCycle(cycle.id);
}

test("a recovery note keeps the movement's own cues and drops words about the dose it replaced", () => {
  for (const gone of [
    "You owned 8 across the board — the step up is earned; back to 6 reps at the new weight.",
    "Solid hold — stretch it by 6s, the proportional step from 60s. Time is how this one progresses.",
    "Reduce assist from -40 to -30.. Recovery overlay: easy effort; stop well before strain",
    "Eased for today. Leave a little more in the tank on this lift.",
    "Holding the current target today",
  ])
    assert.doesNotMatch(
      String(recoveryItemNote(gone)),
      /earned|new weight|stretch it|assist|overlay|eased|tank|target|easy effort/i,
      gone
    );
  assert.equal(recoveryItemNote("Straps on. Sharp pain above 3/10 = stop."), "Straps on. Sharp pain above 3/10 = stop.");
  assert.equal(recoveryItemNote("3 s down, pause at the bottom."), "3 s down, pause at the bottom.");
  assert.equal(recoveryItemNote(null), null);
});

test("ended adaptations and Undo wording are recognised and never a card's words", () => {
  const ended =
    "The adaptation ran until Sunday, Nov 1 and has ended, so the plan returns to the lifting it was built for. Undo keeps the adaptation one more week.";
  assert.equal(speaksOfEndedAdaptation(ended), true);
  assert.equal(speaksOfEndedAdaptation("Swapped in for the bar while the shoulder settles."), false);
  assert.equal(withoutUndoWords("Rows move earlier in the day. Undo puts the day back."), "Rows move earlier in the day.");
  assert.equal(withoutUndoWords("One lift goes into your plan; Undo takes it back out."), "One lift goes into your plan.");
  assert.equal(withoutUndoWords("Undo puts it back."), null);
  assert.equal(adaptationWordsAreOver({ context: { plan_adaptation_restore: true } }, "Row", today), true);
  const scoped = { action: { changes: [{ exercise: "Row", until: addDaysISO(today, -3) }, { exercise: "Curl" }] } };
  assert.equal(adaptationWordsAreOver(scoped, "row", today), true);
  assert.equal(adaptationWordsAreOver(scoped, "Curl", today), false, "a lasting change keeps its words");
});

test("the plan drops an ended adaptation's note, and nothing older speaks for the lift", () => {
  pushDayToday();
  const record = (extra) =>
    repo.recordDecision({
      effective_date: addDaysISO(today, -20),
      kind: "training_target",
      domain: "training",
      summary: "Overhead Press goes lighter.",
      rationale: null,
      source: "plan_adaptation",
      status: "applied",
      autonomy_tier: "announce",
      risk_class: "low",
      reversible: false,
      input_fingerprint: `t:${Math.random()}`,
      applied_at: new Date().toISOString(),
      ...extra,
    });
  const change = { day_number: 1, exercise: "Overhead Press", reason: "The press sits lighter here." };
  record({ action: { changes: [change] } });
  const press = () => repo.getPlanDay(1).items.find((item) => item.exercise === "Overhead Press");
  assert.equal(press().brain_change_reason, "The press sits lighter here.");
  record({
    context: { plan_adaptation_restore: true },
    action: { changes: [{ ...change, reason: "The adaptation ran until Sunday and has ended. Undo keeps it." }] },
  });
  assert.equal(press().brain_change_reason ?? null, null);
  assert.equal(press().brain_change_summary ?? null, null);
});

test("a recovery session says so once, and its cards keep no word about the replaced dose", () => {
  pushDayToday();
  recoveryRunning();
  const session = repo.prepareDailySession({ date: today, source: "adaptive_plan" }).daily_session;
  assert.match(session.eased_line, /recovery week/i);
  for (const item of session.items) {
    assert.equal(item.eased, "recovery", item.exercise);
    assert.doesNotMatch(String(item.note), /overlay|eased for today|earned|step up|stretch/i, item.exercise);
    assert.equal(item.brain_change_reason, null);
  }
  assert.match(session.items.find((i) => i.exercise === "Incline DB Press").note, /Elbows at 45/);
});

test("a card stored before the rule reads clean too; the athlete's own session is never called eased", () => {
  pushDayToday();
  const own = repo.prepareDailySession({
    date: today,
    source: "athlete_override",
    session: { name: "Mine", items: [{ kind: "strength", exercise: "Overhead Press", sets: 3, rep_low: 5, rep_high: 5, target_weight: 70 }] },
  }).daily_session;
  assert.equal(own.eased_line, undefined);
  const stale = own.items.map((item) => ({ ...item, note: "Step up earned.. Recovery overlay: easy effort; stop well before strain" }));
  db.prepare("UPDATE daily_session_compositions SET source = 'adaptive_plan', items_json = ? WHERE id = ?").run(JSON.stringify(stale), own.id);
  const read = repo.getActiveDailySession(today);
  assert.equal(read.items[0].note, null);
  assert.match(read.eased_line, /recovery week/i);
  assert.equal(read.items[0].target_weight, 70, "display only: the dose is what was composed");
});

test("the day page prints the composed doses, before the session opens and after", () => {
  pushDayToday();
  recoveryRunning();
  const doses = (list) => list.map((e) => [e.name ?? e.exercise, e.sets, e.load?.weight ?? e.target_weight ?? null, e.target_seconds]);
  const before = dayDetail(today).lift;
  const session = repo.prepareDailySession({ date: today, source: "adaptive_plan" }).daily_session;
  const after = dayDetail(today).lift;
  assert.deepEqual(doses(before.exercises), doses(session.items));
  assert.deepEqual(doses(after.exercises), doses(session.items));
  assert.match(after.eased_line, /recovery week/i);
  assert.equal(after.point, after.eased_line);
  const press = after.exercises.find((e) => e.name === "Overhead Press");
  assert.ok(press.load.weight < 70 && press.sets === 1);
});

test("a later day of the recovery week reads the dose that morning's composition lands on", () => {
  pushDayToday();
  recoveryRunning();
  const composed = composedDayCard(today, 1);
  const plan = repo.getPlanDay(1).items;
  const forecast = recoveryDayCard(today, plan);
  assert.deepEqual(
    forecast.items.map((i) => [i.exercise, i.sets, i.target_weight ?? null, i.target_seconds ?? null]),
    composed.items.map((i) => [i.exercise, i.sets, i.target_weight ?? null, i.target_seconds ?? null])
  );
  assert.equal(recoveryDayCard(addDaysISO(today, 30), plan), null, "outside the week nothing is eased");
});

test("a running recovery week is the week's one name, over a race rung and the block alike", () => {
  const base = rungStage({ kind: "build", phase: "base" });
  assert.equal(asLivedStage(base, today).week_word, "Base week");
  pushDayToday();
  repo.createBlock({ goal: "Base", focus: "strength", total_weeks: 6 });
  recoveryRunning();
  assert.equal(asLivedStage(base, today).week_word, "Recovery week");
  assert.equal(asLivedStage(rungStage({ kind: "race", phase: "taper" }), today).week_word, "Race week");
  assert.equal(asLivedStage(base, addDaysISO(today, 30), today).week_word, "Base week");
  const frame = weekFrameLine(today);
  assert.match(frame.line, /^Recovery week · block week 1 of 6/);
  assert.equal(frame.glance, "Recovery week");
  const markers = planLookAhead(today).weeks[0]?.markers.map((m) => m.word) ?? [];
  assert.deepEqual(markers.filter((w) => /week$/i.test(w)), ["Recovery week"]);
});

test("in a recovery week no lift's next load answers 'why not more today'", () => {
  const envelope = (recovery_cycle) => ({
    kind: "train",
    precedence: [],
    soft_preferences: [],
    hard_constraints: [],
    caps: { intensity: "deload" },
    reach: { level: null },
    muscles: { deep: [], required: [] },
    recovery_cycle,
    candidates: [
      { exercise: "Overhead Press", action: "hold", muscle_group: "shoulders", progression_evidence: { why: "70 lb is the next one to own before it moves." } },
    ],
  });
  const codes = (cycle) =>
    pushHolds({ envelope: envelope(cycle), read: null, brakeFields: [], stanceActive: false, stanceHarm: null, consecutive: null }).map((h) => h.code);
  assert.ok(codes(null).includes("lift_hold"));
  assert.ok(!codes({ id: 1, effective_status: "active" }).includes("lift_hold"));
  assert.ok(codes({ id: 1, effective_status: "active" }).includes("deload"));
});

test("the preview Today names its lift from carries the composed doses", () => {
  pushDayToday();
  recoveryRunning();
  const preview = repo.previewAdaptiveDailySession({ date: today });
  const session = repo.prepareDailySession({ date: today, source: "adaptive_plan" }).daily_session;
  const dose = (i) => [i.exercise, i.sets, i.rep_low ?? null, i.target_weight ?? null, i.target_seconds ?? null];
  assert.deepEqual(preview.items.map(dose), session.items.map(dose));
  // The Session draws its unopened card from this read: the same words, too.
  assert.deepEqual(preview.items.map((i) => [i.note, i.eased]), session.items.map((i) => [i.note, i.eased]));
  assert.deepEqual([preview.plan_day_id, preview.why, preview.eased_line], [session.plan_day_id, session.why, session.eased_line]);
});

test("a card frozen offline keeps its plan day and its recovery line when the day was recomposed", () => {
  pushDayToday();
  recoveryRunning();
  repo.savePlanDay(2, "Lower", "Legs", [{ exercise: "Back Squat", sets: 3, rep_low: 5, rep_high: 5, target_weight: 200 }]);
  repo.prepareDailySession({ date: today, source: "manual_plan", day_number: 2 });
  const kept = repo.prepareDailySession({
    date: today,
    source: "athlete_override",
    day_number: 1,
    replace: true,
    provenance: { entry: "offline_snapshot_recovery", recovered_from_source: "adaptive_plan" },
    session: { name: "Push", items: [{ kind: "strength", exercise: "Overhead Press", sets: 1, rep_low: 6, rep_high: 8, target_weight: 55 }] },
  }).daily_session;
  assert.equal(kept.plan_day_id, repo.getPlanDay(1).id);
  assert.match(kept.eased_line, /recovery week/i);
  assert.deepEqual([kept.items[0].sets, kept.items[0].target_weight, kept.items[0].eased], [1, 55, "recovery"]);
});
