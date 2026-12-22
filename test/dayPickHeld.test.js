// One day, one answer. The plan day a date was given stands for every surface until there is
// new evidence (a workout, a changed plan or schedule, a symptom, a new read asked for), and
// never moves because a rule, a residual or an app version did (src/repo/day-pick.ts).
// Every value here is invented.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { db, localDaysAgo, repo } from "./_seed.js";
import { resetLiveWeekTables } from "./_liveWeekFixture.js";
import { readToday } from "../dist/domain/brain/day-read-use-case.js";
import { configureDayReadRefresh } from "../dist/dayread-refresh.js";
import { publicTodayPlanDay } from "../dist/routes/today.js";
import { selectAdaptivePlanDay } from "../dist/repo/plan-selection.js";
import { todayStrengthLine } from "../dist/repo/today-strength-line.js";
import { planWeek } from "../dist/domain/training/plan-week.js";
import { reportTrainingSymptom } from "../dist/repo/training-symptoms.js";
import { previewAdaptiveDailySession } from "../dist/repo/adaptive-session.js";
import { SESSION_WHY_ROTATION, sessionWhyRotation } from "../dist/repo/session-why.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import { storedDayPick } from "../dist/repo/day-pick.js";

const TODAY = localDaysAgo(0);
const row = (exercise) => ({ exercise, sets: 3, rep_low: 6, rep_high: 10, target_weight: 80 });

beforeEach(() => {
  resetLiveWeekTables();
  configureDayReadRefresh({ today: () => TODAY, setTimer: () => 0, clearTimer: () => {} });
  for (const [name, muscle_group] of [
    ["Barbell Bench Press", "chest"],
    ["Barbell Row", "back"],
    ["Back Squat", "quads"],
  ])
    repo.upsertExercise({ name, muscle_group, mode: "reps" });
  repo.savePlanDay(1, "Push", "Push", [row("Barbell Bench Press")]);
  repo.savePlanDay(2, "Pull", "Pull", [row("Barbell Row")]);
  repo.savePlanDay(3, "Legs", "Legs", [row("Back Squat")]);
  repo.setProfile({
    primary_discipline: "strength",
    strength_schedule: { days: [0, 1, 2, 3, 4, 5, 6].map((dow) => ({ dow })), source: "athlete" },
  });
});

/** The morning's read, pointing at a day today's rules would not choose. */
function morning() {
  const live = selectAdaptivePlanDay(TODAY);
  const other = repo.getPlan().find((d) => d.day_number !== live.day_number);
  const read = repo.dayRead(TODAY);
  const selection = {
    ...live.selection,
    selected: { ...live.selection.selected, day_number: other.day_number, focus: other.focus },
  };
  repo.saveDayRead(TODAY, {
    ...read,
    focus: other.focus,
    signals: { ...read.signals, plan_selection: selection },
    source: "agent",
    agent: "stub",
    override: null,
  });
  return { live: live.day_number, held: other.day_number };
}
function everySurface() {
  const strip = planWeek(TODAY);
  return {
    selector: selectAdaptivePlanDay(TODAY).day_number,
    selected: repo.selectedPlanDayForDate(TODAY).day_number,
    route: publicTodayPlanDay(TODAY).day_number,
    line: todayStrengthLine(TODAY).day_number,
    strip: strip.strength_line.day_number,
    read: repo.dayRead(TODAY).signals.plan_selection.selected.day_number,
    start: repo.getPlan().find((d) => d.id === previewAdaptiveDailySession({ date: TODAY }).plan_day_id)?.day_number,
  };
}
const allSay = (day, note) => {
  const said = everySurface();
  assert.deepEqual(said, Object.fromEntries(Object.keys(said).map((key) => [key, day])), note);
};

test("the morning's day stands on every surface though the rules would now choose another", () => {
  const { live, held } = morning();
  assert.notEqual(live, held);
  allSay(held, "fresh row");
  repo.invalidateDayRead(TODAY);
  allSay(held, "stale row, before anything recomputes");
});

test("a recompute with no new evidence keeps the day", async () => {
  const { held } = morning();
  repo.addCheckin(TODAY, { energy: 4 });
  repo.addFoodNote("lunch", "an invented lunch", { kcal: 600 });
  repo.invalidateDayRead(TODAY);
  await readToday({ date: TODAY });
  allSay(held, "after the recompute");
  await readToday({ date: TODAY });
  allSay(held, "and on the next open");
});

test("a read written before picks were kept is held from its first open", async () => {
  const { held } = morning();
  db.prepare(`DELETE FROM app_state WHERE key = 'day_pick'`).run();
  allSay(held);
  await readToday({ date: TODAY });
  assert.equal(storedDayPick(TODAY)?.selection.selected.day_number, held);
  allSay(held);
});

for (const [what, happen] of [
  ["a workout", () => repo.addActivity({ type: "ride", date: localDaysAgo(1), duration_min: 40, text: "ride" })],
  ["a symptom", () => reportTrainingSymptom({ area_text: "left elbow", onset_on: TODAY })],
  ["a changed plan", () => repo.savePlanDay(1, "Push", "Push", [row("Barbell Bench Press"), row("Overhead Press")])],
  [
    "a changed schedule",
    () => repo.setProfile({ endurance_schedule: { days: [{ dow: (new Date().getDay() + 3) % 7, kind: "easy" }] } }),
  ],
  ["a new read they asked for", () => repo.discardDayRead(TODAY)],
])
  test(`${what} is a reason to choose again`, () => {
    const { live } = morning();
    happen();
    repo.invalidateDayRead(TODAY);
    allSay(live);
  });

test("a workout that lands while the agent is writing leaves that read's pick unheld", () => {
  const live = selectAdaptivePlanDay(TODAY);
  const read = repo.dayRead(TODAY);
  repo.saveDayRead(
    TODAY,
    { ...read, source: "agent", signals: { ...read.signals, plan_selection: live.selection } },
    { pickEvidence: "older" }
  );
  assert.equal(storedDayPick(TODAY), null);
});

test("nothing special picked the day: the reason is a calm line, never a bare day number", () => {
  for (const line of SESSION_WHY_ROTATION) {
    assert.doesNotMatch(line, /\bday\s*\d/i);
    assert.equal(violatesReadingGrammar(line), null, line);
  }
  const preview = previewAdaptiveDailySession({ date: TODAY });
  assert.doesNotMatch(JSON.stringify([preview.primary_rationale, preview.constraints]), /\bDay \d+\b/);
  const prepared = repo.prepareDailySession({ date: TODAY, source: "adaptive_plan" });
  assert.doesNotMatch(JSON.stringify(prepared), /"(?:why|text|primary_rationale)":"Day \d+\.?"/);
  // A session prepared before this line existed reads the same way.
  db.prepare(`UPDATE daily_session_compositions SET why = 'Day 2.'`).run();
  assert.equal(repo.getActiveDailySession(TODAY).why, sessionWhyRotation(TODAY));
});
