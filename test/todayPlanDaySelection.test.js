import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { db, repo, resetTables } from "./_seed.js";
import { publicTodayPlanDay } from "../dist/routes/today.js";

// Anchored to the most recent Wednesday rather than a literal: writeDayRead keeps a
// rolling 21-day retention window (day-read.ts), so a fixed REF ages out and the
// cached-read tests below silently start exercising the cache-miss path instead.
const REF = (() => {
  const d = new Date();
  d.setDate(d.getDate() - ((d.getDay() + 4) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
})();
const before = (days) => new Date(new Date(REF + "T00:00:00Z").getTime() - days * 864e5).toISOString().slice(0, 10);

beforeEach(() => {
  resetTables(
    "logged_sets",
    "session_skips",
    "sessions",
    "activities",
    "plan_items",
    "plan_days",
    "day_reads",
    "suggestions",
    "brain_decisions",
    "daily_metrics",
    "checkins",
    "profile"
  );
});

function seedAdaptiveSplit() {
  repo.setProfile({ primary_discipline: "strength" });
  repo.savePlanDay(1, "Pull", "Pull", [
    { exercise: "Lat Pulldown", sets: 3, rep_low: 8, rep_high: 12 },
    { exercise: "Seated Cable Row", sets: 3, rep_low: 8, rep_high: 12 },
    { exercise: "EZ Bar Curl", sets: 3, rep_low: 10, rep_high: 15 },
  ]);
  repo.savePlanDay(2, "Push", "Push", [
    { exercise: "Bench Press", sets: 3, rep_low: 5, rep_high: 8 },
    { exercise: "Overhead Press", sets: 3, rep_low: 6, rep_high: 10 },
    { exercise: "Triceps Pushdown", sets: 3, rep_low: 10, rep_high: 15 },
  ]);
  repo.savePlanDay(3, "Lower", "Lower", [{ exercise: "Back Squat", sets: 3, rep_low: 5, rep_high: 8 }]);

  repo.logSetByName({
    exercise: "Back Squat",
    weight: 225,
    reps: 5,
    rir: 2,
    date: before(3),
    day_number: 3,
  });
  repo.addActivity({ type: "row", duration_min: 60, distance_km: 10, date: before(1) });
}

test("canonical Today plan day stays in parity with the Brief's adaptive selection", () => {
  seedAdaptiveSplit();

  const brief = repo.dayRead(REF, { has_data: false, recovery: {} });
  const selected = repo.selectedPlanDayForDate(REF);

  assert.equal(brief.signals.plan_selection.adapted, true);
  assert.equal(selected.day_number, brief.signals.plan_selection.selected.day_number);
  assert.equal(selected.focus, brief.focus);
  assert.equal(selected.source, "adaptive");
});

test("public Today plan-day DTO never exposes adaptive scores or internal load arrays", () => {
  seedAdaptiveSplit();
  const selected = publicTodayPlanDay(REF);
  assert.ok(selected);
  assert.deepEqual(Object.keys(selected).sort(), ["candidates", "day_number", "focus", "reason", "source"]);
  assert.doesNotMatch(JSON.stringify(selected), /\b(?:score|scores|recent_load|plan_day_id|selection)\b/i);
  // The per-day recovery hint the Today pills read is bounded the same way: plain
  // muscle words and a boolean, never the residual behind them.
  for (const candidate of selected.candidates) {
    assert.deepEqual(Object.keys(candidate).sort(), [
      "day_number",
      "day_type",
      "focus",
      "mostly_recovering",
      "recovering_groups",
    ]);
    assert.ok(Array.isArray(candidate.recovering_groups));
    assert.equal(typeof candidate.mostly_recovering, "boolean");
  }
  assert.deepEqual(
    selected.candidates.map((candidate) => candidate.day_number),
    [1, 2, 3]
  );
});

test("canonical Today plan day reuses the persisted Brief selection and rejects deleted cached days", () => {
  seedAdaptiveSplit();
  const brief = repo.dayRead(REF, { has_data: false, recovery: {} });
  repo.saveDayRead(REF, { ...brief, headline: "Push.", source: "deterministic" });

  const cached = repo.selectedPlanDayForDate(REF);
  assert.equal(cached.day_number, brief.signals.plan_selection.selected.day_number);
  assert.equal(cached.source, "cached-day-read");

  db.prepare(`DELETE FROM plan_items WHERE plan_day_id = ?`).run(cached.plan_day_id);
  db.prepare(`DELETE FROM plan_days WHERE id = ?`).run(cached.plan_day_id);
  const afterDelete = repo.selectedPlanDayForDate(REF);
  assert.notEqual(afterDelete?.day_number, cached.day_number);
  assert.equal(afterDelete?.source, "adaptive");
});

// The stale ROW is nobody's current read; the day it was given is held on its evidence
// instead (day-pick.ts, test/dayPickHeld.test.js), so the pick is labelled "adaptive".
test("a STALE cached-day-read row is not the current Brief's selection", () => {
  seedAdaptiveSplit();
  const brief = repo.dayRead(REF, { has_data: false, recovery: {} });
  repo.saveDayRead(REF, {
    ...brief,
    headline: "Warm read.",
    why: "A sentence the athlete's coach actually wrote.",
    source: "agent",
    agent: "claude",
    override: null,
  });
  const cached = repo.selectedPlanDayForDate(REF);
  assert.equal(cached.source, "cached-day-read");

  repo.invalidateDayRead(REF);
  // Precondition: the row itself still exists (marked stale, not deleted) and still
  // carries the old plan_selection blob a direct `SELECT ... FROM day_reads` would see.
  assert.equal(repo.getCachedDayRead(REF), null, "stale row is hidden from current-truth readers");

  const afterInvalidate = repo.selectedPlanDayForDate(REF);
  assert.notEqual(
    afterInvalidate?.source,
    "cached-day-read",
    "a stale row must not be read as the current Brief selection"
  );
  assert.equal(afterInvalidate?.source, "adaptive");
  assert.equal(afterInvalidate?.day_number, repo.dayRead(REF, { has_data: false, recovery: {} }).signals.plan_selection.selected.day_number);
});

test("implicit session creation binds the canonical Today day while a manual day stays authoritative", () => {
  seedAdaptiveSplit();
  const selected = repo.selectedPlanDayForDate(REF);

  repo.logSetByName(repo.resolveImplicitPlanDay({ exercise: "Bench Press", weight: 105, reps: 8, rir: 3, date: REF }));
  const implicit = repo.getSessionByDate(REF);
  assert.equal(implicit.plan_day_id, selected.plan_day_id);

  const manualDate = "2026-07-16";
  repo.logSetByName(
    repo.resolveImplicitPlanDay({
      exercise: "Lat Pulldown",
      weight: 100,
      reps: 10,
      rir: 2,
      date: manualDate,
      day_number: 1,
    })
  );
  const manualDayId = db.prepare(`SELECT id FROM plan_days WHERE day_number = 1`).get().id;
  assert.equal(repo.getSessionByDate(manualDate).plan_day_id, manualDayId);
  const existing = repo.selectedPlanDayForDate(manualDate);
  assert.equal(existing.day_number, 1);
  assert.equal(existing.source, "existing-session");
  assert.equal(repo.resolveImplicitPlanDay({ exercise: "Curls", day_number: null }).day_number, null);
});
