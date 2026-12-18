// Endurance / runner-first + hybrid support (v35). These pin the deterministic
// cores: primary_discipline round-trip, discipline-aware day-read rest behavior,
// endurance weekly stats, runs never landing as plan items (migration 110: a cardio
// item is stripped at write), endurance PRs, and the connected-brain endurance markers
// (VO2max/RHR/HRV) — including the constitution invariant that they never leak a
// 0-100 grade / impact_score. Offline + deterministic, like the rest of the suite.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { db, isoDaysAgo, localDaysAgo, repo, resetTables } from "./_seed.js";
import { runComplianceRead } from "../dist/repo/run-compliance.js";

// A reference date well clear of the recovery window (so an empty recovery fetch
// can't flip the read) — mirrors dayRead.test.js.
const REF = "2026-03-15";
const dayBefore = (base, n) =>
  new Date(new Date(base + "T00:00:00Z").getTime() - n * 864e5).toISOString().slice(0, 10);

function seedActivity(date, { type = "run", duration_min = null, distance_km = null } = {}) {
  return db
    .prepare(`INSERT INTO activities (date, type, duration_min, distance_km) VALUES (?, ?, ?, ?)`)
    .run(date, type, duration_min, distance_km);
}

beforeEach(() => {
  resetTables(
    "logged_sets", "sessions", "session_skips", "plan_items", "plan_days",
    "checkins", "daily_metrics", "garmin_daily_metrics", "garmin_activities", "garmin_sources",
    "activities", "health_documents", "health_directives"
  );
  // Reset the profile discipline + endurance goal to defaults so cases don't bleed.
  repo.setProfile({ primary_discipline: "strength", endurance_sport: "", endurance_goal: null });
});

// ---------- A.1 primary_discipline round-trip ----------
test("primary_discipline + endurance_sport round-trip through setProfile/getProfile", () => {
  const p = repo.setProfile({ primary_discipline: "endurance", endurance_sport: "running" });
  assert.equal(p.primary_discipline, "endurance");
  assert.equal(p.endurance_sport, "running");
  assert.equal(repo.getPrimaryDiscipline(), "endurance");

  // An unknown discipline value is rejected (leaves the existing value intact).
  const p2 = repo.setProfile({ primary_discipline: "triathlete" });
  assert.equal(p2.primary_discipline, "endurance", "invalid value leaves the prior discipline");

  // hybrid is accepted; '' clears endurance_sport.
  const p3 = repo.setProfile({ primary_discipline: "hybrid", endurance_sport: "" });
  assert.equal(p3.primary_discipline, "hybrid");
  assert.equal(p3.endurance_sport, null);
});

test("a brand-new profile defaults primary_discipline to 'strength'", () => {
  // getCoachContext echoes the discipline at top level (default 'strength').
  const ctx = repo.getCoachContext();
  assert.equal(ctx.discipline.primary, "strength");
});

// ---------- A.4 discipline-aware day-read rest behavior ----------
test("strength athlete: EASY cardio does NOT count toward consecutive training days", () => {
  // 3 short easy walks — below the hard-cardio bar — stay invisible to a strength
  // athlete's rest rule. (A genuinely HARD cardio day now DOES count regardless of
  // discipline — see the hard-cardio cases in dayRead.test.js.)
  for (let i = 1; i <= 3; i++) seedActivity(dayBefore(REF, i), { type: "walk", duration_min: 15 });
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  const r = repo.dayRead(REF, { has_data: false, recovery: {} });
  assert.equal(r.signals.consecutive_training_days, 0, "easy cardio is invisible to a strength athlete");
  assert.notEqual(r.kind, "rest");
});

test("endurance athlete: 3 consecutive cardio days COUNT as loading (the count is not a rest of its own)", () => {
  repo.setProfile({ primary_discipline: "endurance", endurance_sport: "running" });
  for (let i = 1; i <= 3; i++) seedActivity(dayBefore(REF, i), { type: "run", duration_min: 45, distance_km: 8 });
  const r = repo.dayRead(REF, { has_data: false, recovery: {} });
  assert.equal(r.signals.discipline, "endurance");
  assert.equal(r.signals.consecutive_training_days, 3);
  assert.equal(r.kind, "easy", "uncorroborated stacked days stay open as easy movement");
  assert.equal(r.decision.rule_code, "unprogrammed_easy_day");
});

test("endurance athlete: a single short walk doesn't read as a hard training day", () => {
  repo.setProfile({ primary_discipline: "endurance" });
  // 10-minute walks below the 20-min / any-distance bar → not counted.
  for (let i = 1; i <= 3; i++) seedActivity(dayBefore(REF, i), { type: "walk", duration_min: 10 });
  const r = repo.dayRead(REF, { has_data: false, recovery: {} });
  assert.equal(r.signals.consecutive_training_days, 0, "sub-threshold movement is not a training day");
});

test("hybrid athlete: a mileage SPIKE this week earns an easier day", () => {
  repo.setProfile({ primary_discipline: "hybrid", endurance_sport: "running" });
  // Prior 3 weeks: a modest base (~15 km/wk). This week: a big jump (~45 km), no
  // 3-day streak, so the spike rule (not the consecutive rule) is what trips rest.
  for (const wkBack of [7, 14, 21]) {
    seedActivity(dayBefore(REF, wkBack + 1), { type: "run", duration_min: 80, distance_km: 15 });
  }
  // This week (within the 6 days before REF), spread so consec stays < 3.
  seedActivity(dayBefore(REF, 1), { type: "run", duration_min: 120, distance_km: 25 });
  seedActivity(dayBefore(REF, 3), { type: "run", duration_min: 110, distance_km: 22 });
  const r = repo.dayRead(REF, { has_data: false, recovery: {} });
  assert.equal(r.signals.endurance_volume.volume_spike, true, "mileage jump is flagged as a spike");
  assert.ok(r.signals.consecutive_training_days < 3, "spike, not the consecutive-day rule, drives this");
  // A genuine spike now earns an EASY day, not a forced rest — a suggestion, not a
  // gate (and matching the read's own "an easier day lets it absorb" wording). The
  // hard runs this week made the recent days loading, so the spike caveat applies.
  assert.equal(r.kind, "easy");
  assert.match(r.why, /mileage|absorb|ramped/i);
});

// ---------- A.3 endurance weekly stats ----------
test("getWeeklyStats returns an endurance block with mileage, moving time, longest, and pace trend", () => {
  // Two runs THIS week (Monday-anchored), one in the prior week for the pace trend.
  const iso = (d) => d.toISOString().slice(0, 10);
  const monday = (() => {
    const d = new Date(localDaysAgo(0) + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return iso(d);
  })();
  const thisWk1 = monday;
  const thisWk2 = iso(new Date(new Date(monday + "T00:00:00Z").getTime() + 864e5));
  const prevWk = iso(new Date(new Date(monday + "T00:00:00Z").getTime() - 3 * 864e5));

  seedActivity(thisWk1, { type: "run", duration_min: 50, distance_km: 10 }); // 5.0 min/km
  seedActivity(thisWk2, { type: "run", duration_min: 24, distance_km: 6 });  // 4.0 min/km
  seedActivity(prevWk, { type: "run", duration_min: 60, distance_km: 10 });  // 6.0 min/km (slower)

  const e = repo.getWeeklyStats().endurance;
  assert.ok(e, "endurance block present");
  assert.equal(e.week_km, 16, "10 + 6 km this week");
  assert.equal(e.week_moving_min, 74, "50 + 24 min this week");
  assert.equal(e.longest_km, 10, "longest single effort this week");
  // This week's blended pace (74/16 ≈ 4.63) is FASTER than last week's (6.0).
  assert.equal(e.pace_trend.dir, "faster");
  assert.ok(e.pace_trend.this_min_per_km < e.pace_trend.prev_min_per_km);
});

test("weekly endurance keeps run and MTB volume separate", () => {
  const monday = (() => {
    const d = new Date(localDaysAgo(0) + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  })();
  seedActivity(monday, { type: "run", duration_min: 50, distance_km: 10 });
  seedActivity(monday, { type: "mountain_biking", duration_min: 90, distance_km: 30 });

  const e = repo.getWeeklyStats().endurance;
  assert.equal(e.week_km, 10, "legacy running mileage excludes MTB distance");
  assert.equal(e.week_moving_min, 50, "legacy running minutes stay run-specific");
  assert.equal(e.total_moving_min, 140, "cross-training time is preserved without mixing distance");
  assert.equal(e.by_sport.run.distance_km, 10);
  assert.equal(e.by_sport.ride.distance_km, 30);
  assert.deepEqual(e.by_sport.run.sources, ["manual"]);
  assert.deepEqual(e.provenance, { distance: "activities", load: "garmin_activities" });
});

test("endurance weekly time-in-zone rolls up from synced Garmin activities", () => {
  // Need a garmin_source row to satisfy the NOT NULL source_id FK.
  const src = db.prepare(`INSERT INTO garmin_sources (provider, label) VALUES ('garmin','test')`).run();
  const iso = (d) => d.toISOString().slice(0, 10);
  const monday = (() => {
    const d = new Date(localDaysAgo(0) + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return iso(d);
  })();
  db.prepare(
    `INSERT INTO garmin_activities (source_id, external_id, date, type, hr_zones_json)
     VALUES (?, 'a1', ?, 'running', ?)`
  ).run(src.lastInsertRowid, monday, JSON.stringify([{ zone: 1, secs: 600 }, { zone: 2, secs: 1800 }]));
  db.prepare(
    `INSERT INTO garmin_activities (source_id, external_id, date, type, hr_zones_json)
     VALUES (?, 'a2', ?, 'running', ?)`
  ).run(src.lastInsertRowid, monday, JSON.stringify([{ zone: 2, secs: 1200 }]));

  const e = repo.getWeeklyStats().endurance;
  assert.equal(e.time_in_zone.Z1, 600);
  assert.equal(e.time_in_zone.Z2, 3000, "Z2 secs summed across both activities");
});

// ---------- B runs are never plan items (migration 110) ----------
test("a cardio plan item is stripped at write; the strength item beside it survives", () => {
  repo.savePlanDay(1, "Endurance", "Long run", [
    { kind: "cardio", exercise: "Long run", target_distance_km: 16, target_zone: "Z2", note: "easy, conversational" },
    { exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }, // a strength item alongside it
  ]);
  const day = repo.getPlanDay(1);
  assert.equal(day.items.length, 1, "only the strength item is stored");
  assert.equal(day.items.find((i) => i.kind === "cardio"), undefined, "no cardio item comes back");
  const raw = db.prepare(`SELECT COUNT(*) AS n FROM plan_items WHERE plan_day_id = ? AND kind = 'cardio'`).get(day.id);
  assert.equal(raw.n, 0, "no cardio row is written at all");
  assert.equal(day.day_type, "training");
  const strength = day.items.find((i) => i.kind === "strength");
  assert.equal(strength.exercise, "Squat");
});

test("a run-only plan day (even an interval session) leaves no run on the plan", () => {
  repo.savePlanDay(2, "Intervals", "Track", [
    { kind: "cardio", exercise: "Intervals", target_zone: "VO2", interval: [{ reps: 6, on: "400m", off: "90s" }] },
  ]);
  const day = repo.getPlanDay(2);
  assert.deepEqual(day?.items ?? [], [], "the interval item is stripped — the run engine owns interval structure");
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM plan_items WHERE kind = 'cardio'`).get().n, 0);
  assert.equal(
    repo.getPlan().some((d) => (d.items ?? []).some((i) => i.kind === "cardio")),
    false,
    "getPlan never returns a run item"
  );
});

test("the iCal export carries the lifting only — a stripped run never becomes an endurance line", () => {
  repo.savePlanDay(1, "Endurance", "Long run", [
    { kind: "cardio", exercise: "Long run", target_distance_km: 12, target_zone: "Z2" },
    { exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 },
  ]);
  const ics = repo.buildPlanICS({ now: new Date("2026-03-16T08:00:00Z"), startWeekday: 1 });
  assert.match(ics, /Squat/, "the strength item is exported");
  assert.doesNotMatch(ics, /12 km/, "no run prescription rides into the calendar export");
});

// ---------- B2 week-ahead floor: lifts from the plan, runs from the calendar ----------
// Regression: the deterministic floor used to hardcode every day to kind:'lift', so a
// runner saw zero runs in the Today week-ahead floor. Plan days hold strength only now,
// so runs come from the agenda / the athlete's stated run weekdays instead.
test("weekAheadPlan floor marks lift days from the plan and run days from the stated run week", () => {
  repo.setProfile({ endurance_schedule: { days: [{ dow: 2, kind: "easy" }, { dow: 6, kind: "long" }] } });
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  repo.savePlanDay(2, "Easy run", "Aerobic", [{ kind: "cardio", exercise: "Easy run", target_distance_km: 8, target_zone: "Z2" }]);
  repo.savePlanDay(3, "Run + lift", "Mixed", [
    { kind: "cardio", exercise: "Tempo", target_distance_km: 6, target_zone: "Z3" },
    { exercise: "Bench", sets: 3, rep_low: 5, rep_high: 5 },
  ]);
  try {
    const { days } = repo.weekAheadPlan();
    const lifts = days.filter((d) => d.kind === "lift");
    const runs = days.filter((d) => d.kind === "run");
    assert.deepEqual(
      lifts.map((d) => d.label),
      ["Lower body", "Mixed"],
      "every plan day with strength is a lift day; the run-only day is not a plan day at all"
    );
    assert.ok(runs.length > 0, "a runner still sees runs in the floor");
    for (const run of runs) assert.ok(["Tuesday", "Saturday"].includes(run.day), `a run on a stated weekday, got ${run.day}`);
    assert.equal(days.filter((d) => d.kind === "mixed").length, 0, "no plan day is 'mixed' any more");
  } finally {
    repo.setProfile({ endurance_schedule: null });
  }
});

test("weekAheadPlan returns no days when there is no plan", () => {
  assert.deepEqual(repo.weekAheadPlan().days, []);
});

// ---------- W4.2: grounded purpose line on planned days ----------
// weekAheadDayNote never invents a purpose: it renders only when the strength
// mesocycle phase (lift/mixed) or the active endurance goal (run) actually
// grounds one, and stays a rotating variant set rather than one literal.
test("weekAheadDayNote grounds a lift/mixed purpose in the mesocycle phase, and is absent without one", () => {
  const withPhase = repo.weekAheadDayNote("lift", "2026-03-15", { phase: "accumulation" }, null);
  assert.ok(withPhase && withPhase.length, "accumulation phase grounds a purpose line");
  assert.equal(repo.weekAheadDayNote("lift", "2026-03-15", { phase: null }, null), null, "no phase → no invented purpose");
  assert.equal(repo.weekAheadDayNote("lift", "2026-03-15", null, null), null, "no mesocycle → no invented purpose");
  assert.equal(repo.weekAheadDayNote("rest", "2026-03-15", { phase: "accumulation" }, null), null, "a rest day never carries a purpose line");
});

test("weekAheadDayNote grounds a run purpose in the active race goal, and is absent without one", () => {
  const goal = { mode: "race", event: "Fall 10k", is_race: true, phase: "build" };
  const note = repo.weekAheadDayNote("run", "2026-03-15", null, goal);
  assert.match(note, /Fall 10k/);
  assert.equal(repo.weekAheadDayNote("run", "2026-03-15", null, null), null, "no goal → no invented purpose");
  assert.equal(
    repo.weekAheadDayNote("run", "2026-03-15", null, { mode: "race", event: "Fall 10k", is_race: true, phase: "past" }),
    null,
    "a past-race phase grounds nothing forward-looking"
  );
  const standing = repo.weekAheadDayNote("run", "2026-03-15", null, { mode: "standing", label: "10k-ready", is_race: false, phase: "build" });
  assert.match(standing, /10k-ready/);
});

test("weekAheadPlan attaches the grounded note per day from the live mesocycle phase", () => {
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  const { days } = repo.weekAheadPlan();
  assert.equal(days.length, 1);
  // A fresh block reads as accumulation by default, so the lift day's purpose
  // line is grounded even with no training history yet.
  assert.ok(typeof days[0].note === "string" && days[0].note.length, "a real mesocycle phase grounds the note");
});

test("getPlanWithPurpose mirrors getPlan and adds a purpose field per day", () => {
  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  const plain = repo.getPlan();
  const withPurpose = repo.getPlanWithPurpose();
  assert.equal(withPurpose.length, plain.length);
  assert.ok(Object.hasOwn(withPurpose[0], "purpose"));
  assert.equal(withPurpose[0].name, plain[0].name);
});

// ---------- C endurance PRs ----------
test("getEndurancePRs surfaces longest distance/duration and fastest pace per distance", () => {
  seedActivity("2026-01-01", { type: "run", duration_min: 50, distance_km: 10 });   // 5.0 min/km
  seedActivity("2026-02-01", { type: "run", duration_min: 44, distance_km: 10 });   // 4.4 min/km (faster 10k)
  seedActivity("2026-03-01", { type: "run", duration_min: 120, distance_km: 21.1 }); // longest, ~5.69 min/km
  const prs = repo.getEndurancePRs("run");
  assert.equal(prs.longest_km.value, 21.1, "longest distance");
  assert.equal(prs.longest_min.value, 120, "longest duration");
  // Fastest 10k pace = the 4.4 effort; a 5k PR is also derived (the 10k covered it).
  const tenK = prs.best_pace.find((p) => p.distance_km === 10);
  assert.ok(tenK, "a 10k pace PR exists");
  assert.equal(tenK.min_per_km, 4.4);
  const fiveK = prs.best_pace.find((p) => p.distance_km === 5);
  assert.ok(fiveK, "a 5k PR is derived from the longer efforts that covered it");
});

test("getEndurancePRs is null-safe with no cardio logged", () => {
  const prs = repo.getEndurancePRs();
  assert.equal(prs.longest_km, null);
  assert.equal(prs.longest_min, null);
  assert.deepEqual(prs.best_pace, []);
  assert.deepEqual(prs.sports, []);
});

// The bug: a fast bike "pace" out-ranks every run, so a runner's pace bests read as
// cycling. Bests are now grouped by sport — pace stays running-only, cycling reads in
// distance/duration/speed.
test("getEndurancePRs splits sports so cycling never pollutes running pace bests", () => {
  seedActivity("2026-01-01", { type: "run", duration_min: 50, distance_km: 10 });   // 5.0 min/km
  seedActivity("2026-02-01", { type: "run", duration_min: 44, distance_km: 10 });   // 4.4 min/km (fastest run)
  seedActivity("2026-03-01", { type: "mountain_biking", duration_min: 150, distance_km: 29.9 }); // longest ride
  seedActivity("2026-03-05", { type: "cycling", duration_min: 30, distance_km: 10 });            // 3.0 min/km bike "pace", 20 km/h

  const prs = repo.getEndurancePRs();
  assert.equal(prs.primary_sport, "run");
  assert.equal(prs.sports[0].sport, "run", "the athlete's running leads");

  const run = prs.sports.find((s) => s.sport === "run");
  assert.ok(run && run.paced, "running is a paced sport");
  const tenK = run.best_pace.find((p) => p.distance_km === 10);
  assert.equal(tenK.min_per_km, 4.4, "fastest 10k is the run, not the 3.0 bike");
  assert.ok(run.best_pace.every((p) => p.min_per_km >= 4.4), "no sub-4 'pace' leaked from cycling");

  const ride = prs.sports.find((s) => s.sport === "ride");
  assert.ok(ride && !ride.paced, "cycling is not a paced sport");
  assert.deepEqual(ride.best_pace, [], "cycling has no min/km pace bests");
  assert.equal(ride.longest_km.value, 29.9, "the 29.9 km MTB is a cycling best, not a running one");
  assert.ok(ride.best_speed_kmh, "cycling gets a speed best instead");
  assert.equal(ride.best_speed_kmh.value, 20, "best ride speed = 20 km/h (10 km / 30 min)");

  // Flat back-compat fields mirror the running lead.
  assert.equal(prs.longest_km.type, "run");
  assert.equal(prs.best_pace.find((p) => p.distance_km === 10).min_per_km, 4.4);
});

test("getEndurancePRs leads with the configured endurance sport", () => {
  repo.setProfile({ endurance_sport: "cycling" });
  seedActivity("2026-01-01", { type: "run", duration_min: 50, distance_km: 10 });
  seedActivity("2026-02-01", { type: "cycling", duration_min: 30, distance_km: 10 });
  const prs = repo.getEndurancePRs();
  assert.equal(prs.primary_sport, "ride");
  assert.equal(prs.sports[0].sport, "ride", "cycling leads when it's the athlete's sport");
  assert.deepEqual(prs.best_pace, [], "a speed-sport lead exposes no min/km pace bests");
  assert.equal(prs.longest_km.type, "cycling");
});

// ---------- C.8 connected-brain endurance markers ----------
test("VO2max / resting HR / HRV become trending markers from the recovery data", () => {
  // Source-agnostic daily metrics over a few recent days -> a trend the brain can read.
  // Keep the fixture inside wearableFitnessMarkers' rolling 120-day window so this
  // contract does not age out as the calendar advances.
  repo.recordDailyMetrics("apple", isoDaysAgo(20), { resting_hr: 58, hrv_ms: 45 });
  repo.recordDailyMetrics("apple", isoDaysAgo(15), { resting_hr: 56, hrv_ms: 48 });
  repo.recordDailyMetrics("apple", isoDaysAgo(10), { resting_hr: 54, hrv_ms: 52 });
  const { markers } = repo.prioritizeMarkers();
  const rhr = markers.find((m) => m.key === "resting hr");
  const hrv = markers.find((m) => m.key === "hrv");
  assert.ok(rhr, "resting HR is a tracked marker");
  assert.ok(hrv, "HRV is a tracked marker");
  assert.equal(rhr.latest.value, 54, "latest resting HR");
  assert.equal(rhr.trend.n, 3, "trend built from 3 readings");
  assert.equal(rhr.trend.dir, "falling", "resting HR falling over the window");
  assert.ok(rhr.optimal, "resting HR carries an optimal-zone band");
  assert.equal(rhr.optimal.dir, "high", "higher resting HR is worse");
  assert.equal(hrv.optimal.dir, "low", "lower HRV is worse");
});

test("a lab VO2max reading wins over the wearable estimate (no double-counting)", () => {
  // Wearable VO2max in garmin_daily_metrics…
  const src = db.prepare(`INSERT INTO garmin_sources (provider, label) VALUES ('garmin','t2')`).run();
  db.prepare(`INSERT INTO garmin_daily_metrics (source_id, date, vo2max) VALUES (?, '2026-03-01', 48)`).run(src.lastInsertRowid);
  db.prepare(`INSERT INTO garmin_daily_metrics (source_id, date, vo2max) VALUES (?, '2026-03-08', 49)`).run(src.lastInsertRowid);
  // …and a lab VO2max document (the source of truth).
  repo.addHealthDocument({ kind: "bloodwork", doc_date: "2026-03-10", parsed_json: { markers: [{ name: "VO2max", value: 52, unit: "mL/kg/min" }] }, enrichment_status: "done" });
  const vo2 = repo.prioritizeMarkers().markers.filter((m) => m.key === "vo2max");
  assert.equal(vo2.length, 1, "exactly one VO2max marker (no wearable + lab duplicate)");
  assert.equal(vo2[0].latest.value, 52, "the lab reading wins");
});

test("Garmin activity-level VO2max feeds recovery markers when daily maxmet is absent", () => {
  const src = db.prepare(`INSERT INTO garmin_sources (provider, label) VALUES ('garmin','activity-vo2')`).run();
  const date = isoDaysAgo(20);
  db.prepare(
    `INSERT INTO garmin_activities (source_id, external_id, date, type, name, vo2max)
     VALUES (?, 'run-vo2-1', ?, 'run', 'Tempo run', 42)`
  ).run(src.lastInsertRowid, date);

  const { markers } = repo.prioritizeMarkers();
  const vo2 = markers.find((m) => m.key === "vo2max");
  assert.ok(vo2, "activity-level Garmin VO2max becomes the wearable VO2 marker");
  assert.equal(vo2.latest.value, 42);

  const recovery = repo.getRecoverySummary(120);
  assert.equal(recovery.recovery.vo2max, 42, "recovery summary also exposes activity-level VO2max");
  assert.equal(recovery.quality.vo2max.source, "garmin_activity");
  assert.equal(recovery.quality.vo2max.latest_date, date);
  assert.equal(recovery.quality.vo2max.freshness, "stale");
  assert.deepEqual(recovery.provenance.vo2max, {
    source: "garmin_activity",
    sources: ["garmin_activity"],
    latest_date: date,
    freshness: "stale",
  });
});

test("strength activities never make the Endurance week non-empty", () => {
  const src = db.prepare(`INSERT INTO garmin_sources (provider, label) VALUES ('garmin','strength-only')`).run();
  db.prepare(
    `INSERT INTO garmin_activities
       (source_id, external_id, date, type, name, duration_min, training_load)
     VALUES (?, 'strength-only-1', ?, 'strength_training', 'Gym', 50, 95)`
  ).run(src.lastInsertRowid, localDaysAgo(1));
  seedActivity(localDaysAgo(1), { type: "strength_training", duration_min: 50 });

  const endurance = repo.getWeeklyStats().endurance;
  assert.deepEqual(endurance.by_sport, {});
  assert.equal(endurance.total_sessions, 0);
  assert.equal(endurance.total_moving_min, 0);
});

// ---------- GOLDEN: endurance markers never leak a 0-100 grade / impact_score ----------
test("GOLDEN: wearable endurance markers carry no impact_score / 0-100 grade over the API boundary", () => {
  const src = db.prepare(`INSERT INTO garmin_sources (provider, label) VALUES ('garmin','t3')`).run();
  for (const [d, v, rhr, hrv] of [[isoDaysAgo(20), 38, 70, 30], [isoDaysAgo(15), 38, 71, 28], [isoDaysAgo(10), 37, 72, 26]]) {
    db.prepare(`INSERT INTO garmin_daily_metrics (source_id, date, vo2max, resting_hr, hrv_ms) VALUES (?, ?, ?, ?, ?)`).run(src.lastInsertRowid, d, v, rhr, hrv);
  }
  const { markers } = repo.prioritizeMarkers();
  const wearable = markers.filter((m) => ["vo2max", "resting hr", "hrv"].includes(m.key));
  assert.ok(wearable.length >= 3, "all three wearable markers present");
  for (const m of wearable) {
    assert.ok(!("impact_score" in m), `${m.key} must not serialize impact_score`);
    for (const [k, v] of Object.entries(m)) {
      if (typeof v !== "number") continue;
      assert.ok(!/grade|rating|percent|pct|out_of|score/i.test(k), `${m.key}.${k} must not be a grade-shaped field`);
    }
  }
});

// ---------- v37 endurance goal: race + standing modes ----------
test("a race goal round-trips and derives weeks/days-to-race + a phase hint", () => {
  // Pick the race date relative to a fixed 'today' we pass into the reader so the
  // test is deterministic (getEnduranceGoal accepts an explicit today).
  repo.setProfile({ endurance_goal: { mode: "race", event: "Riverside Half", date: "2026-11-01", distance_km: 21.1, target: "sub-1:45", weekly_km: 40, weekly_sessions: 4 } });
  const g = repo.getEnduranceGoal("2026-09-06"); // ~8 weeks out
  assert.equal(g.mode, "race");
  assert.equal(g.is_race, true);
  assert.equal(g.event, "Riverside Half");
  assert.equal(g.days_to_race, 56);
  assert.equal(g.weeks_to_race, 8);
  assert.equal(g.phase, "build", "8 weeks out reads as the build phase");
  // Two weeks out → taper; one day after → past.
  assert.equal(repo.getEnduranceGoal("2026-10-20").phase, "taper");
  assert.equal(repo.getEnduranceGoal("2026-11-02").phase, "past");
});

test("a standing goal has no date/phase — maintain, not ramp", () => {
  repo.setProfile({ endurance_goal: { mode: "standing", label: "10k-ready", distance_km: 10, weekly_km: 25, weekly_sessions: 3 } });
  const g = repo.getEnduranceGoal("2026-09-06");
  assert.equal(g.mode, "standing");
  assert.equal(g.is_race, false);
  assert.equal(g.label, "10k-ready");
  assert.equal(g.distance_km, 10);
  assert.ok(!("phase" in g) || g.phase == null, "standing goals carry no periodization phase");
});

test("an invalid incoming race is non-destructive and explicit null clears", () => {
  repo.setProfile({ endurance_goal: { mode: "standing", distance_km: 10 } });
  repo.setProfile({ endurance_goal: { mode: "race", event: "No Date 5k" } });
  assert.equal(repo.getEnduranceGoal("2026-09-06").mode, "standing", "a dateless race preserves the current goal");
  repo.setProfile({ endurance_goal: { mode: "race", event: "Impossible", date: "2026-02-30" } });
  assert.equal(repo.getEnduranceGoal("2026-09-06").mode, "standing", "an impossible calendar date is rejected");
  repo.setProfile({ endurance_goal: null });
  assert.equal(repo.getEnduranceGoal(), null, "null clears the goal");
});

test("the endurance goal surfaces in getCoachContext (orthogonal to discipline)", () => {
  repo.setProfile({ primary_discipline: "strength", endurance_goal: { mode: "standing", label: "10k-ready", distance_km: 10 } });
  const ctx = repo.getCoachContext();
  assert.equal(ctx.discipline.primary, "strength", "discipline unchanged — running is 'on the side'");
  assert.ok(ctx.endurance_goal, "endurance_goal present in coach context");
  assert.equal(ctx.endurance_goal.mode, "standing");
});

// ---------- run compliance (closing the runner loop) ----------
// This-week Monday-anchored seeding, mirroring the getWeeklyStats endurance test.
const thisWeekMonday = () => {
  const iso = (d) => d.toISOString().slice(0, 10);
  const d = new Date(localDaysAgo(0) + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return iso(d);
};

test("getRunCompliance is ACTUALS only — a cardio item on the plan prescribes nothing", () => {
  // Runs are never plan items (migration 110): the written cardio item is stripped.
  repo.savePlanDay(1, "Run", "Endurance", [
    { kind: "cardio", exercise: "Long run", target_distance_km: 16 },
  ]);
  // This week: a 10 km run logged on Monday.
  seedActivity(thisWeekMonday(), { type: "run", duration_min: 50, distance_km: 10 });

  const rc = repo.getRunCompliance();
  assert.equal(rc.prescribed_sessions, 0, "the plan prescribes no runs");
  assert.equal(rc.prescribed_km, 0);
  assert.equal(rc.actual_sessions, 1, "one cardio effort logged this week");
  assert.equal(rc.actual_km, 10, "actual km reflects the seeded run");
  assert.equal(rc.pct_km, null, "no prescription here → no proportion");
  assert.equal(rc.basis, "applied");
  assert.match(rc.in_words, /1 run this week, none prescribed/, "the actuals in plain words");
});

test("runComplianceRead: the live run week's prescription vs this week's logged runs, in plain words", () => {
  repo.setProfile({ primary_discipline: "hybrid", endurance_sport: "running" });
  const monday = thisWeekMonday();
  // Eight weeks of history so the engine has a week to prescribe.
  for (let wk = 1; wk <= 8; wk++) {
    for (const off of [2, 4, 6]) seedActivity(dayBefore(monday, (wk - 1) * 7 + off), { type: "run", duration_min: 55, distance_km: 9 });
  }
  // This week: a 10 km run logged on Monday.
  seedActivity(monday, { type: "run", duration_min: 50, distance_km: 10 });

  const rc = runComplianceRead(monday);
  assert.equal(rc.basis, "live_plan", "the prescription is the engine's live week");
  assert.ok(rc.prescribed_sessions > 0, "the live week prescribes runs");
  assert.ok(rc.prescribed_km > 0);
  assert.equal(rc.actual_sessions, 1);
  assert.equal(rc.actual_km, 10);
  assert.equal(rc.pct_km, Math.round((10 / rc.prescribed_km) * 100) / 100, "a proportion, not a 0-100 grade");
  assert.equal(rc.in_words, `10 km logged this week · ${rc.prescribed_km} km planned`, "plain ratio in words");
  // Constitution: in_words is NOT a digit-only 0-100 score.
  assert.ok(!/^\s*\d{1,3}\s*$/.test(rc.in_words), "in_words is never a bare 0-100 number");
  assert.deepEqual(repo.vouchedRunCompliance(monday), rc, "the vouched read IS the live read");
});

test("getRunCompliance: no plan cardio AND no runs → calm, null pct, no throw", () => {
  const rc = repo.getRunCompliance();
  assert.equal(rc.prescribed_sessions, 0);
  assert.equal(rc.prescribed_km, 0);
  assert.equal(rc.actual_sessions, 0);
  assert.equal(rc.actual_km, 0);
  assert.equal(rc.pct_km, null, "no prescribed km → pct_km null, never a divide-by-zero");
  assert.match(rc.in_words, /no runs prescribed/i);
});

test("getRunCompliance: a strength activity row does NOT count as a run", () => {
  // A real run plus a stray strength-typed activity row on the same week.
  seedActivity(thisWeekMonday(), { type: "run", duration_min: 40, distance_km: 8 });
  seedActivity(thisWeekMonday(), { type: "strength_training", duration_min: 60, distance_km: null });
  const rc = repo.getRunCompliance();
  assert.equal(rc.actual_sessions, 1, "only the run counts; strength is filtered out");
  assert.equal(rc.actual_km, 8);
});

// ---------- cardio for a date ----------
test("getCardioForDate: returns the day's cardio with distance; excludes strength", () => {
  seedActivity("2026-02-10", { type: "run", duration_min: 45, distance_km: 9 });
  seedActivity("2026-02-10", { type: "strength_training", duration_min: 55, distance_km: null });
  const cardio = repo.getCardioForDate("2026-02-10");
  assert.equal(cardio.length, 1, "only the cardio effort comes back (strength excluded)");
  assert.equal(cardio[0].type, "run");
  assert.equal(cardio[0].distance_km, 9, "carries the logged distance");
  // A day with no cardio is an empty array, never a throw.
  assert.deepEqual(repo.getCardioForDate("2026-02-11"), []);
});

// ---- NEW: a Garmin-synced run dedups a hand-logged same-day run (no double-count) ----
test("addActivity: a Garmin run retires a manual same-day same-modality run (no double count)", () => {
  resetTables("activities");
  // Athlete logs the run by hand in the morning (no source/external_id).
  repo.addActivity({ date: "2026-03-15", type: "run", duration_min: 40, distance_km: 8, source: null });
  // Garmin later syncs the SAME run (source 'garmin' + external_id, richer row).
  repo.addActivity({
    date: "2026-03-15",
    type: "running",
    duration_min: 41,
    distance_km: 8.2,
    source: "garmin",
    external_id: "g-123",
  });

  const rows = db.prepare(`SELECT * FROM activities WHERE date = '2026-03-15'`).all();
  assert.equal(rows.length, 1, "the manual duplicate was retired — only one run remains");
  assert.equal(rows[0].source, "garmin", "the richer Garmin row is the one kept");
  assert.equal(rows[0].external_id, "g-123");
});

test("addActivity: a Garmin run does NOT touch a different-modality same-day activity", () => {
  resetTables("activities");
  repo.addActivity({ date: "2026-03-16", type: "ride", distance_km: 30, source: null }); // a manual RIDE
  repo.addActivity({ date: "2026-03-16", type: "running", distance_km: 8, source: "garmin", external_id: "g-456" }); // a Garmin RUN
  const rows = db.prepare(`SELECT * FROM activities WHERE date = '2026-03-16'`).all();
  assert.equal(rows.length, 2, "a different-modality activity on the same day is preserved");
});

// The modality fold uses a LEADING word-boundary: "cycling"/"indoor_cycling" must
// fold to "ride" (a closing \b wrongly failed on them, so a cycling dup never merged).
test("addActivity: Garmin 'indoor_cycling' dedups a manual 'cycling' (leading-boundary fold)", () => {
  resetTables("activities");
  repo.addActivity({ date: "2026-03-17", type: "cycling", duration_min: 60, distance_km: 30, source: null });
  repo.addActivity({
    date: "2026-03-17",
    type: "indoor_cycling",
    duration_min: 61,
    distance_km: 31,
    source: "garmin",
    external_id: "g-789",
  });
  const rows = db.prepare(`SELECT * FROM activities WHERE date = '2026-03-17'`).all();
  assert.equal(rows.length, 1, "cycling variants fold to one ride — the manual dup was retired");
  assert.equal(rows[0].source, "garmin");
});

test("addActivity: a distance-only Garmin sync never retires a manual effort", () => {
  resetTables("activities");
  repo.addActivity({ date: "2026-03-17", type: "run", duration_min: 75, distance_km: 8, source: null });
  repo.addActivity({
    date: "2026-03-17",
    type: "running",
    distance_km: 8,
    source: "garmin",
    external_id: "g-distance-only",
  });

  const rows = db.prepare(`SELECT * FROM activities WHERE date = '2026-03-17' ORDER BY id`).all();
  assert.equal(rows.length, 2, "one matching field is insufficient evidence to erase manual work");
  assert.equal(rows.filter((row) => row.source == null).length, 1);
  assert.equal(rows.filter((row) => row.source === "garmin").length, 1);
});

test("addActivity: one Garmin run retires only its best manual match", () => {
  resetTables("activities");
  repo.addActivity({ date: "2026-03-18", type: "run", duration_min: 30, distance_km: 5, source: null });
  repo.addActivity({ date: "2026-03-18", type: "run", duration_min: 61, distance_km: 10, source: null });
  repo.addActivity({
    date: "2026-03-18",
    type: "running",
    duration_min: 31,
    distance_km: 5.1,
    source: "garmin",
    external_id: "g-best-match",
  });

  const rows = db.prepare(`SELECT * FROM activities WHERE date = '2026-03-18' ORDER BY id`).all();
  assert.equal(rows.length, 2);
  assert.equal(rows.filter((row) => row.source === "garmin").length, 1);
  const manual = rows.find((row) => row.source == null);
  assert.equal(manual.duration_min, 61, "the distinct second run survives");
  assert.equal(manual.distance_km, 10);
});

test("addActivity: ambiguous sparse same-day runs survive Garmin insertion", () => {
  resetTables("activities");
  repo.addActivity({ date: "2026-03-19", type: "run", distance_km: 5, source: null });
  repo.addActivity({ date: "2026-03-19", type: "run", distance_km: 5.2, source: null });
  repo.addActivity({ date: "2026-03-19", type: "run", source: null });
  repo.addActivity({
    date: "2026-03-19",
    type: "running",
    distance_km: 5.1,
    source: "garmin",
    external_id: "g-ambiguous",
  });

  const rows = db.prepare(`SELECT * FROM activities WHERE date = '2026-03-19'`).all();
  assert.equal(rows.length, 4, "ambiguous one-field matches and a fully sparse effort all survive");
  assert.equal(rows.filter((row) => row.source == null).length, 3);
});

test("Garmin re-sync stays idempotent without erasing unrelated same-day work", () => {
  resetTables("activities", "garmin_activities", "garmin_sources");
  repo.addActivity({ date: "2026-03-20", type: "run", duration_min: 30, distance_km: 5, source: null });
  repo.addActivity({ date: "2026-03-20", type: "run", duration_min: 75, distance_km: 12, source: null });
  const input = {
    external_id: "g-repeat",
    date: "2026-03-20",
    type: "running",
    duration_min: 31,
    distance_km: 5.1,
  };
  const first = repo.upsertGarminActivity(input);
  const second = repo.upsertGarminActivity(input);

  assert.equal(second.activity_id, first.activity_id);
  const rows = db.prepare(`SELECT * FROM activities WHERE date = '2026-03-20' ORDER BY id`).all();
  assert.equal(rows.length, 2, "one Garmin mirror plus the unrelated manual run survive repeated sync");
  assert.equal(rows.filter((row) => row.source === "garmin" && row.external_id === "g-repeat").length, 1);
  assert.equal(rows.find((row) => row.source == null)?.distance_km, 12);
  assert.equal(
    db.prepare(`SELECT COUNT(*) AS n FROM garmin_activities WHERE external_id = 'g-repeat'`).get().n,
    1
  );
});
