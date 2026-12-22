// What a lift says while a recovery week eases it (repo/recovery-voice.ts), and the one
// dose and one name every surface gives that week.
import { ASKS, ASKS_UNSEEN, LIMITS, LIMITS_UNSEEN } from "./_recoveryNotes.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import * as progressionVoice from "../dist/repo/progression-voice.js";
import { composedDayCard, recoveryDayCard } from "../dist/domain/training/day-card.js";
import { dayDetail } from "../dist/domain/training/day-detail.js";
import { planLookAhead } from "../dist/domain/training/plan-look-ahead.js";
import { planWeek } from "../dist/domain/training/plan-week.js";
import { weekRead } from "../dist/domain/training/week-read.js";
import { programAdjustments } from "../dist/repo/progression.js";
import { coachingFocus } from "../dist/repo/coaching-focus.js";
import { raceBuild } from "../dist/repo/race-build.js";
import { raceStrengthPrinciple } from "../dist/repo/race-strength.js";
import { testWeekDue } from "../dist/repo/muscle-trajectory.js";
import { adaptationWordsAreOver } from "../dist/repo/plan-adaptations.js";
import { recoveryEasedItem, recoveryItemNote, speaksOfEndedAdaptation, withoutUndoWords } from "../dist/repo/recovery-voice.js";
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

// Every sentence the progression engine can write on a lift, with invented numbers in it.
function authoredPhrases() {
  const fill = ["Bench Press", "42.5 lb", "12", "15", "3", "8"];
  return Object.entries(progressionVoice)
    .filter(([name, set]) => Array.isArray(set) && !/^(?:PAIN|JOINT)_/.test(name))
    .flatMap(([, set]) => set.map((phrase) => (typeof phrase === "function" ? phrase(...fill.slice(0, phrase.length)) : phrase)));
}

test("no sentence the progression engine writes survives beside an eased dose, alone or after a cue", () => {
  const phrases = authoredPhrases();
  assert.ok(phrases.length > 200);
  for (const phrase of phrases) {
    assert.equal(recoveryItemNote(phrase), null, phrase);
    assert.equal(recoveryItemNote(`Elbows at 45 degrees. ${phrase}`), "Elbows at 45 degrees.", phrase);
  }
});

test("an instruction to do more goes; cues, setup, pain and the athlete's own words stay", () => {
  for (const [note, reads] of [
    ["15 on every set at RIR 2+ — add the small step, reset to 12 reps and work back up the range.", null],
    ["Elbows at 45 degrees. Add 5 lb once every set hits 15.", "Elbows at 45 degrees."],
    ["3 s eccentric, add 5 lb when all sets hit 12", "3 s eccentric."],
    ["Seat on 4, add weight each week.", "Seat on 4."],
    ["Use the 45 lb bar, feet on the box.", "Use the 45 lb bar, feet on the box."],
    ["Left side first. 2 sets only on the right until the stitches heal.", "Left side first. 2 sets only on the right until the stitches heal."],
    ["Add 5 lb each week. No more than 40 lb - hernia.", "No more than 40 lb - hernia."],
    ["Add load, 40 lb at most.", "40 lb at most."],
    ["Eased for today, no more than 40 lb.", "Eased for today, no more than 40 lb."],
    ["Stop if sharp pain, otherwise add 5 lb.", "Stop if sharp pain."],
    ["If no pain, add 5 lb.", null],
    ["Try for one more rep than last time.", null],
    ["Don't add load while the knee hurts.", "Don't add load while the knee hurts."],
    ["Never chase the last rep; brace first.", "Never chase the last rep; brace first."],
    ["Push through the heels.", "Push through the heels."],
    ["Step up with the left leg first.", "Step up with the left leg first."],
    ["My left shoulder clicks on the way down.", "My left shoulder clicks on the way down."],
  ])
    assert.equal(recoveryItemNote(note), reads, note);
  const swap = { exercise: "Machine Row", substitution_for: "Barbell Row", note: null, brain_change_reason: "Easier on the back this week. Add 5 lb when it feels light." };
  assert.equal(recoveryEasedItem(swap).brain_change_reason, "Easier on the back this week.");
  assert.match(swap.brain_change_reason, /Add 5 lb/, "the stored words are untouched");
});

test("a limit, a medical word or a clinician's cap always survives; an ask for more never does", () => {
  for (const note of [...LIMITS, ...LIMITS_UNSEEN]) {
    assert.equal(recoveryItemNote(note), note);
    assert.equal(recoveryItemNote(`${note} Add 5 lb each week.`), note, "with an ask after it");
  }
  for (const note of [...ASKS, ...ASKS_UNSEEN]) assert.equal(recoveryItemNote(note), null, note);
  assert.ok(LIMITS.length + LIMITS_UNSEEN.length + ASKS.length + ASKS_UNSEEN.length >= 100);
});

test("an engine sentence's open slot never takes a limit away with it", () => {
  for (const phrase of authoredPhrases()) {
    const kept = String(recoveryItemNote(`No more than 40 lb - hernia. ${phrase} Stop at 8 reps max.`));
    assert.match(kept, /^No more than 40 lb - hernia\. .*Stop at 8 reps max\.$/, phrase);
  }
});

test("on a recovery-eased day the day page never says to build on last week's best", () => {
  pushDayToday();
  repo.logSetByName({ date: addDaysISO(today, -20), exercise: "Overhead Press", weight: 60, reps: 6 });
  repo.logSetByName({ date: addDaysISO(today, -3), exercise: "Overhead Press", weight: 70, reps: 8 });
  const kinds = () => dayDetail(today).watch.map((w) => w.kind);
  assert.ok(kinds().includes("recent_best"), "an ordinary week says it");
  recoveryRunning();
  assert.deepEqual(kinds().filter((kind) => ["recent_best", "untested", "progression"].includes(kind)), []);
});

test("the stored note is untouched, and every plan day rides the preview at the eased dose", () => {
  pushDayToday();
  const push = "8 on every set at RIR 2+ — add the small step, reset to 5 reps and work back up the range.";
  repo.savePlanDay(2, "Pull", "Back", [{ exercise: "Barbell Row", sets: 4, rep_low: 5, rep_high: 8, target_weight: 100, note: `Chin tucked. ${push}` }]);
  assert.equal(repo.previewAdaptiveDailySession({ date: today }).eased_days, undefined, "only in a recovery week");
  recoveryRunning();
  const { eased_days } = repo.previewAdaptiveDailySession({ date: today });
  const [row] = eased_days.find((day) => day.day_number === 2).items;
  assert.equal(row.note, "Chin tucked.");
  assert.equal(row.eased, "recovery");
  assert.equal(row.target_weight, 90);
  assert.ok(row.sets < 4);
  assert.equal(repo.getPlanDay(2).items[0].note, `Chin tucked. ${push}`);
});

function hybridWeek() {
  repo.savePlanDay(1, "Legs", "Squat and hinge", [
    { exercise: "Back Squat", sets: 4, rep_low: 5, rep_high: 8, target_weight: 200 },
    { exercise: "Romanian Deadlift", sets: 3, rep_low: 6, rep_high: 8, target_weight: 180 },
  ]);
  const lift = addDaysISO(today, 1);
  const quality = addDaysISO(today, 2);
  const long = addDaysISO(today, 4);
  repo.setProfile({
    strength_schedule: { days: [{ dow: dow(lift) }] },
    endurance_schedule: { days: [{ dow: dow(quality), kind: "quality" }, { dow: dow(long), kind: "long" }] },
  });
  return { lift, quality, long };
}

test("in a recovery week an eased lift or long run is never a harder day; only a standing quality run is", () => {
  const { lift, long } = hybridWeek();
  const marks = () => new Map(planLookAhead(today, 2).weeks.flatMap((week) => week.days).map((day) => [day.date, day]));
  assert.equal(marks().get(lift).hard, true, "a leg day is, in an ordinary week");
  recoveryRunning();
  const eased = marks();
  assert.equal(eased.get(lift).hard, false);
  assert.equal(eased.get(long).hard, false);
  for (const day of eased.values())
    if (day.hard && day.date <= addDaysISO(today, 5)) assert.equal(day.run?.kind, "quality", day.date);
  for (const day of planWeek(today).days) if (day.date === lift) assert.equal(day.hard, false);
  const chip = weekRead(lift).days.find((day) => day.date === lift);
  assert.equal(chip.load.word, "Easy");
  assert.equal(chip.lift.heavy_lower, false);
  assert.equal(dayDetail(lift).lift.heavy_lower, false);
  repo.setProfile({ endurance_goal: { mode: "race", event: "Harbor Half", date: addDaysISO(today, 63), distance_km: 21.1 } });
  const build = raceBuild(today);
  assert.match(build.strength.principle, /every lift is eased/);
  // On a Sunday tomorrow is next week, which this week's map does not cover.
  const slot = build.leg_map.find((day) => day.day_number === (dow(lift) || 7));
  if (dow(today) !== 0 && slot?.strength) assert.deepEqual([slot.hard, slot.strength.heavy_lower], [false, false]);
});

test("in a recovery week nothing offers a step, a catch-up or a test", () => {
  pushDayToday();
  for (let week = 6; week >= 1; week--)
    for (let set = 0; set < 3; set++)
      repo.logSetByName({ date: addDaysISO(today, -7 * week), exercise: "Overhead Press", weight: 70, reps: 8, rir: 2 });
  const offers = () => programAdjustments().filter((row) => row.kind !== "deload" && row.kind !== "cardio" && !row.recovering);
  assert.ok(offers().length > 0, "an ordinary week offers something");
  recoveryRunning();
  assert.deepEqual(offers(), []);
  assert.equal(testWeekDue(today).due, false);
  for (const lift of repo.getProgramState(today).lifts) assert.doesNotMatch(lift.why, /keep the progression|deliberate push|add a rep|take the/i);
  assert.match(raceStrengthPrinciple({ phase: "build", kind: "build", lead: "strength_led", recovery: true }).principle, /every lift is eased/);
});

test("the conductor holds its building levers and lift tests until the recovery week ends", () => {
  const input = {
    programState: { mesocycle: { phase: "accumulation" }, lifts: [] },
    recovery: { delta: { hrv: 1, rhr: 0 } },
    performance: {
      lever: { headline: "Bring up your overhead press", why: "It's your furthest-behind lift" },
      tests_due: [{ exercise: "Back Squat", kind: "strength", why: "stale max" }],
    },
    groupsTrajectory: {
      groups: [{ verdict: "stalling", label: "Shoulders", lead_lift: "Overhead Press", stalled_signal: "same load 4 sessions", vary_options: [{ name: "Push Press", why: "off the rack" }] }],
    },
    runVariety: { note: "Every run has been the same easy 5k", suggestions: ["Add a tempo"] },
    dueAttention: [{ signal_key: "lift:bench-press", domain: "training" }],
    testWeek: { due: true, key_lifts: ["Back Squat"] },
  };
  const asks = (focus) => [focus.lead, ...focus.parallel].filter((item) => item && (item.domain === "training" || item.domain === "running"));
  const ordinary = coachingFocus(input);
  assert.ok(asks(ordinary).length > 0, "an ordinary week leads with it");
  assert.ok(ordinary.retest.focus.length > 0);
  const held = coachingFocus({ ...input, recoveryWeekActive: true });
  assert.deepEqual(asks(held), []);
  assert.equal(held.lead.recovery_active, true);
  assert.equal(held.retest, null);
  assert.ok(held.later.length > 0 && held.later.every((row) => /recovery week ends/.test(row.why)));
});
