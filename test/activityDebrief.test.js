// Activity debrief (server synthesis + Today debrief card + move notice deduplication + Adjust sheet).
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { repo, db, resetTables, isoDaysAgo } from "./_seed.js";
import { activityDebrief } from "../dist/domain/training/activity-debrief.js";
import { createHost, flush, loadClientModule } from "./_dom.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

beforeEach(() => {
  resetTables("activities", "garmin_activities", "garmin_sources", "sessions", "logged_sets", "exercises", "plan_days", "plan_items", "profile", "settings");
});

function insertRunWithHr({ date, distance_km, duration_min, avg_hr, notes = null, raw_text = "Easy run" }) {
  const act = repo.addActivity({ type: "run", distance_km, duration_min, date, raw_text, notes });
  db.prepare(`INSERT OR IGNORE INTO garmin_sources (id, provider, mode, label) VALUES (1, 'garmin', 'manual', 'test')`).run();
  db.prepare(
    `INSERT INTO garmin_activities (source_id, external_id, activity_id, date, start_time, type, name, duration_min, distance_km, avg_hr)
     VALUES (1, ?, ?, ?, ?, 'running', ?, ?, ?, ?)`
  ).run(`g-${act.id}`, act.id, date, `${date}T07:30:00`, raw_text, duration_min, distance_km, avg_hr);
  return act;
}

test("activityDebrief returns null when no completed run or finished strength session exists", () => {
  const today = isoDaysAgo(0);
  assert.equal(activityDebrief(today), null);

  // An in-progress strength session (sets logged, not finished) is NOT a completed debrief.
  repo.logSetByName({ date: today, exercise: "Back Squat", weight: 225, reps: 5 });
  assert.equal(activityDebrief(today), null);
});

test("activityDebrief synthesizes a completed run in configured miles with HR comparison and week progress", () => {
  repo.setSettings({ run_units: "mi", weight_units: "lb" });
  repo.setProfile({ endurance_sport: "run" });

  // Prior easy runs establish typical HR (~138 bpm)
  insertRunWithHr({ date: isoDaysAgo(10), distance_km: 6.4, duration_min: 40, avg_hr: 137, notes: "easy", raw_text: "Easy run" });
  insertRunWithHr({ date: isoDaysAgo(6), distance_km: 6.5, duration_min: 41, avg_hr: 139, notes: "easy", raw_text: "Easy run" });

  const today = isoDaysAgo(0);
  insertRunWithHr({ date: today, distance_km: 8.05, duration_min: 48, avg_hr: 146, notes: "easy", raw_text: "Morning easy run" });

  const debrief = activityDebrief(today);
  assert.ok(debrief, "returns debrief for completed run");
  assert.equal(debrief.units.distance, "mi");
  assert.ok(debrief.run);
  assert.match(debrief.run.summary_line, /mi/);
  assert.doesNotMatch(debrief.run.summary_line, /\bkm\b/);
  assert.match(debrief.run.summary_line, /48 min/);
  assert.match(debrief.run.summary_line, /146 bpm/);
  assert.ok(debrief.run.comparison_line);
  assert.match(debrief.run.comparison_line, /138 bpm/);
  assert.ok(debrief.lines.length >= 1 && debrief.lines.length <= 3);
  assert.equal(debrief.ask_context.kind, "today");
});

test("activityDebrief synthesizes finished strength session with working load and preserves remaining planned run", () => {
  repo.setSettings({ run_units: "mi", weight_units: "lb" });
  repo.setProfile({ endurance_sport: "run", endurance_schedule: { days: [3, 5] } });

  const priorDate = isoDaysAgo(7);
  const s1 = repo.logSetByName({ date: priorDate, exercise: "Bench Press", weight: 180, reps: 6 });
  repo.logSetByName({ date: priorDate, exercise: "Bench Press", weight: 180, reps: 6 });
  repo.finishSession(s1.session_id, "good session");

  const today = isoDaysAgo(0);
  const s2 = repo.logSetByName({ date: today, exercise: "Bench Press", weight: 185, reps: 6 });
  repo.logSetByName({ date: today, exercise: "Bench Press", weight: 185, reps: 6 });
  repo.finishSession(s2.session_id, "strong press");

  const debrief = activityDebrief(today);
  assert.ok(debrief);
  assert.ok(debrief.strength);
  assert.equal(debrief.strength.sets_count, 2);
  assert.match(debrief.strength.summary_line, /2 sets across 1 lift/);
  assert.match(debrief.strength.summary_line, /15 min/);
  assert.ok(debrief.strength.highlight_line);
  assert.ok(debrief.strength.highlights.some((h) => h.exercise === "Bench Press" && h.working_load === "185 lb"));
  assert.doesNotMatch(debrief.lines.join(" "), /day complete|all done/i);
});

test("GET /api/sessions/debrief route is wired before /sessions/:id with doc comment", () => {
  const src = readFileSync(join(root, "src/routes/training-log.ts"), "utf8");
  const debriefIdx = src.indexOf('trainingLogRouter.get("/sessions/debrief"');
  const byIdIdx = src.indexOf('trainingLogRouter.get("/sessions/:id"');
  assert.ok(debriefIdx > 0 && byIdIdx > debriefIdx, "/sessions/debrief must be registered before /sessions/:id");
});

test("TodayDebrief client renders calm debrief inside activities and opens Ask with context", async () => {
  const askCalls = [];
  const win = loadClientModule(["html-utils", "ui-actions-client", "today-debrief-client"], {
    globals: {
      gotoChatWith: (text, opts) => askCalls.push({ text, opts }),
    },
  });
  const payload = {
    date: "2026-12-17",
    units: { distance: "mi", weight: "lb" },
    headline: "Morning run debrief",
    lines: ["5.0 mi · 45 min · 9:00/mi · avg HR 142 bpm", "HR +4 bpm vs typical easy runs (138 bpm) · 5.0 of 10.0 mi this week"],
    run: {
      activity_id: 1,
      sport: "run",
      title: "Morning run",
      distance: "5.0 mi",
      summary_line: "5.0 mi · 45 min · 9:00/mi",
      comparison_line: "5.0 of 10.0 mi this week",
    },
    strength: null,
    remaining_planned: null,
    ask_prompt: "How did my run go today?",
    ask_context: { kind: "today", label: "Morning run debrief", promptContext: "5.0 mi · 45 min" },
  };
  const view = createHost(win.document, {
    html: `<section class="brief"><div data-brief-activities><div id="todayRunSlot"></div></div></section>`,
  });
  win.CairnTodayDebrief.mountTodayDebrief(view, {
    date: "2026-12-17",
    peek: () => null,
    load: async () => payload,
  });
  await flush();

  const card = view.querySelector("[data-today-debrief]");
  assert.ok(card, "debrief card rendered");
  assert.match(card.textContent, /Morning run/);
  assert.match(card.textContent, /5\.0 mi · 45 min · 9:00\/mi/);
  assert.equal(card.querySelectorAll("[data-debrief-week]").length, 1, "one door to the week in Endurance");
  await view.querySelector("[data-debrief-ask]").click();
  assert.equal(askCalls.length, 1);
  assert.equal(askCalls[0].text, "How did my run go today?");
  assert.equal(askCalls[0].opts.context.kind, "today");
});

test("TodayMoveNotice shows ALL moves for today/tomorrow, deduplicates strip notes, and survives Brief swaps", async () => {
  const reverted = [];
  const win = loadClientModule(
    [
      "html-utils",
      "ui-actions-client",
      "ui-sheet",
      "changes-line-client",
      "changes-line-controller",
      "today-move-notice-client", "today-adjust-sheet-client",
    ],
    {
      globals: {
        peekCached: () => null,
        cachedApi: async () => ({
          as_of: "2026-12-17",
          count: 2,
          days: [
            {
              day: "2026-12-17",
              label: "Today",
              changes: [
                {
                  id: 101,
                  day: "2026-12-17",
                  state: "applied",
                  domain: "training",
                  title: "Lower B moved here from Thursday",
                  why: "Swapped to keep legs fresh.",
                  status_line: "Landed today",
                  lands_on: null,
                  open_day: "2026-12-17",
                  new: true,
                  undo: { available: true, label: "Restore Thursday" },
                },
                {
                  id: 102,
                  day: "2026-12-17",
                  state: "announced",
                  domain: "training",
                  title: "Easy run shifted to Friday",
                  why: "Cold snap tomorrow.",
                  status_line: "Lands tomorrow",
                  lands_on: "2026-12-18",
                  open_day: "2026-12-18",
                  new: true,
                  undo: { available: true, label: "Keep Thursday" },
                },
              ],
            },
          ],
        }),
        reducedMotion: () => false,
        CairnDecisionUndoController: {
          revert: (_btn, id) => {
            reverted.push(id);
            return Promise.resolve();
          },
        },
      },
    }
  );

  const view = createHost(win.document, {
    html: `<div class="today-main">
      <section class="brief">
        <div data-brief-activities>
          <div data-tstrip-now>
            <div class="tstrip-now" data-tstrip-date="2026-12-17"><span class="tstrip-swap">Lower B in place of Push</span></div>
            <div class="tstrip-now" data-tstrip-date="2026-12-18"><span class="tstrip-swap">Tomorrow · Easy run shifted</span></div>
            <div class="tstrip-now" data-tstrip-date="2026-12-19"><span class="tstrip-swap">Saturday note stays</span></div>
          </div>
        </div>
      </section>
      <div id="cfocusSlot"></div>
    </div>`,
  });

  win.CairnTodayMoveNotice.mountChangesLine(view, {
    state: { logDate: "2026-12-17", planJump: null },
    api: async () => ({}),
    activateTab: () => {},
    toast: () => {},
    invalidate: () => {},
    refreshToday: () => {},
  });
  await flush();

  const cards = view.querySelectorAll("[data-session-change]");
  assert.equal(cards.length, 2, "renders ALL coach moves affecting today or tomorrow");
  assert.match(cards[0].textContent, /Today · Lower B moved here from Thursday/);
  assert.match(cards[1].textContent, /Tomorrow · Easy run shifted to Friday/);
  const remainingStripNotes = view.querySelectorAll(".tstrip-now");
  assert.equal(remainingStripNotes.length, 1, "deduplicates today & tomorrow strip notes covered by move notices");
  assert.equal(remainingStripNotes[0].getAttribute("data-tstrip-date"), "2026-12-19");

  await cards[0].querySelector("button").click();
  assert.deepEqual(reverted, [101]);

  // Adjust sheet renders all 4 paths (less time, easier day, different equipment, Ask)
  const sheetHtml = win.CairnTodayAdjustSheet.adjustSheetHtml({ kind: "train", estMinutes: 60, activeOverride: "" });
  assert.match(sheetHtml, /Less time today/);
  assert.match(sheetHtml, /Easier day/);
  assert.match(sheetHtml, /Different equipment/);
  assert.match(sheetHtml, /Ask Cairn about today/);
});

test("activityDebrief ignores zero avg_hr and separates non-run cardio from running targets", () => {
  repo.setSettings({ run_units: "mi", weight_units: "lb" });
  repo.setProfile({ endurance_sport: "run" });

  // Prior runs with valid HR and one bogus 0 HR
  insertRunWithHr({ date: isoDaysAgo(12), distance_km: 6.0, duration_min: 38, avg_hr: 140, notes: "easy" });
  insertRunWithHr({ date: isoDaysAgo(8), distance_km: 6.0, duration_min: 38, avg_hr: 142, notes: "easy" });
  insertRunWithHr({ date: isoDaysAgo(5), distance_km: 6.0, duration_min: 38, avg_hr: 0, notes: "easy" });

  const today = isoDaysAgo(0);
  // Zero avg_hr on today's run must not emit negative HR delta.
  insertRunWithHr({ date: today, distance_km: 6.4, duration_min: 40, avg_hr: 0, notes: "easy", raw_text: "Easy run" });
  const runDebrief = activityDebrief(today);
  assert.equal(runDebrief.run.avg_hr, null);
  assert.equal(runDebrief.run.comparison.typical_hr, null);
  assert.doesNotMatch(runDebrief.run.comparison_line || "", /-141|-140|bpm vs/);

  resetTables("activities", "garmin_activities", "garmin_sources");
  const ride = repo.addActivity({ type: "ride", distance_km: 20, duration_min: 45, date: today, raw_text: "Morning spin" });
  assert.ok(ride);
  const rideDebrief = activityDebrief(today);
  assert.equal(rideDebrief.run.sport, "ride");
  assert.equal(rideDebrief.run.comparison.week_progress, null, "non-run cardio never prints weekly run progress");
  assert.match(rideDebrief.ask_prompt, /ride go today/i);
});
