// A quiet read on a day that already holds hard work: a 14 km run rated 9 on a lifting day,
// then a brake (a run-down tap, a short night, an illness). It used to say "so today's work
// stays light", untrue once the hard part is done. It speaks of what is left of the day.
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { localDaysAgo, repo } from "./_seed.js";
import { dayReadProseConsistencyIssue } from "../dist/dayread.js";
import { DAY_READ_WHY_VARIANTS, dayReadHeadline } from "../dist/repo/day-read.js";
import { SIGNAL_VOICE_REGISTRY } from "../dist/repo/signal-voice.js";

// The hard part is in: no sentence may still ask the whole day to be a light one.
const WHOLE_DAY_LIGHT =
  /(?<!rest of )\btoday (?:stays|is|eases|leans|deserves|reads)\b[^.]*\b(?:easy|easier|light|lighter|gentle|gentler|off|resting|recovering|rest day)\b|\bkeep today\b(?! pain-free)|\btoday's work stays\b|\ban easy day\b|\brest day\b|\brest today\b|\btake today\b|\b(?:a|an) (?:\w+ )?(?:lighter|easier|gentler) (?:day|version of the day)\b|\bease into today\b|\bgo easy\b|\bease rather than\b/i;
const HARD = { trained_today: true, today_load: "hard", lift_day_open_after: { activity: "run" } };

const fits = (text, label) => {
  assert.equal(dayReadProseConsistencyIssue({ kind: "easy", why: text }, HARD), null, `${label}: ${text}`);
  assert.doesNotMatch(text, WHOLE_DAY_LIGHT, label);
};

beforeEach(() => mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-19T18:00:00Z") }));
afterEach(() => mock.timers.reset());

const morning = {
  "a run-down tap": (date) => repo.addCheckin(date, { energy: 2 }),
  "a poor sleep-feel tap": (date) => repo.addCheckin(date, { energy: 3, sleep_feel: 2 }),
  "a run-down tap after a short night": (date) => {
    repo.addCheckin(date, { energy: 1, sleep_feel: 1 });
    repo.recordDailyMetrics("apple", date, { sleep_min: 270 });
  },
  "a very short night": (date) => repo.recordDailyMetrics("apple", date, { sleep_min: 200 }),
  "a head cold": (date) => repo.addContextEvent({ kind: "illness", title: "Head cold", start_date: date }),
};

for (const [name, brake] of Object.entries(morning))
  test(`after a hard run, ${name} speaks of the rest of the day`, () => {
    repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
    repo.setProfile({ strength_schedule: { days: [0, 1, 2, 3, 4, 5, 6].map((dow) => ({ dow })) } });
    const said = new Set();
    for (let day = 0; day < 6; day++) {
      mock.timers.setTime(new Date("2026-11-19T18:00:00Z").getTime() + day * 16 * 86_400_000);
      const date = localDaysAgo(0);
      brake(date);
      repo.addActivity({ date, type: "run", duration_min: 80, distance_km: 14, rpe: 9 });
      const read = repo.dayRead(date);
      assert.ok(["easy", "rest"].includes(read.kind), `precondition: ${read.kind} ${read.decision.rule_code}`);
      assert.ok(read.signals.lift_day_open_after, "precondition: the lift is still open");
      for (const text of [read.why, dayReadHeadline(read, date), read.decision.reason]) fits(text, name);
      assert.equal(dayReadProseConsistencyIssue({ ...read, headline: dayReadHeadline(read, date) }, read.signals), null);
      assert.match(read.why, /\brun\b/i, "it says the run is in");
      assert.ok(!read.why.includes(read.decision.reason), "the reason is not the sentence above it again");
      said.add(read.why);
    }
    assert.ok(said.size >= 3, `${said.size} wordings over six days`);
  });

test("the same brake with nothing logged keeps its ordinary words", () => {
  const date = localDaysAgo(0);
  repo.addCheckin(date, { energy: 2 });
  assert.ok(DAY_READ_WHY_VARIANTS.felt_low_easy.some((text) => repo.dayRead(date).why.startsWith(text)));
});

test("every quiet sentence has words that hold once the work is in", async () => {
  const { AFTER_WORK_CAUSE, AFTER_WORK_HEADLINE, AFTER_WORK_HELD, AFTER_WORK_REST, afterWorkCause } = await import(
    "../dist/repo/day-read-after-work.js"
  );
  const { LIFT_OPEN_AFTER_ACTIVITY_EASY_WHY, afterWorkCauseOf } = await import("../dist/repo/day-read-prose.js");
  for (const activity of ["run", "ride", "skiing", "snowboarding", "paddling", "cardio"])
    for (const render of [...AFTER_WORK_REST.easy, ...AFTER_WORK_REST.rest, ...LIFT_OPEN_AFTER_ACTIVITY_EASY_WHY])
      fits(render(activity), activity);
  for (const text of [...AFTER_WORK_HELD, ...AFTER_WORK_HEADLINE.easy, ...AFTER_WORK_HEADLINE.rest]) fits(text, "fixed");
  for (const cause of Object.keys(AFTER_WORK_CAUSE)) {
    const { why, reasons } = afterWorkCause(cause, "2026-11-19", "head cold");
    for (const text of [why, ...reasons]) fits(text, cause);
  }
  // The rules that can win beside an open lift, and every signal voice that can brake a day.
  const rules = [
    "acute_sleep_corroborated", "acute_sleep_corroborated:trend", "recovery_dose_overrun", "accumulated_load_rest",
    "resting_hr_illness_pattern", "resting_hr_illness_pattern:repeat", "resting_hr_illness_pattern:reported",
    "hrv_decline_with_shortfall", "low_mornings_easy", "short_night_eased", "resting_hr_after_endurance_easy",
    "resting_hr_caution_easy", "resting_hr_caution_easy:repeat", "low_readiness_rest", "rest_grade_readiness",
    "felt_run_down_rest", "felt_low_easy", "endurance_volume_spike", "chronic_sleep_watch", "outcome_feedback_soften",
  ];
  for (const rule of rules)
    for (const text of DAY_READ_WHY_VARIANTS[rule]) assert.ok(afterWorkCauseOf(text), `${rule} has no cause: ${text}`);
  for (const [key, { variants }] of Object.entries(SIGNAL_VOICE_REGISTRY)) {
    if (key.startsWith("run_intensity")) continue; // the pattern of recent weeks, not today
    for (const text of variants) if (!afterWorkCauseOf(text)) fits(text, `voice ${key}`);
  }
});

test("a ski, snow or paddle day is named in the after-work words, off the load family", async () => {
  const { activityNoun } = await import("../dist/repo/day-read-prose.js");
  for (const [type, noun] of [
    ["resort_skiing", "skiing"],
    ["backcountry_skiing_v2", "skiing"],
    ["Ski", "skiing"],
    ["resort_snowboarding_v2", "snowboarding"],
    ["snowshoeing", "snowshoeing"],
    ["inline_skating", "skating"],
    ["skating", "skating"],
    ["sledding", "sledding"],
    ["kayaking_v2", "paddling"],
    ["stand_up_paddleboarding_v2", "paddling"],
    ["whitewater_rafting", "paddling"],
    ["run", "run"],
    ["trail_running", "run"],
    ["mountain_biking", "ride"],
    ["walking", "walk"],
    ["hiking", "hike"],
    ["golf", "cardio"],
    ["tennis_v2", "cardio"],
    ["strength_training", "cardio"],
    ["fishing_v2", "cardio"],
    ["", "cardio"],
    [null, "cardio"],
  ])
    assert.equal(activityNoun(type), noun, String(type));

  repo.savePlanDay(1, "Lower", "Lower body", [{ exercise: "Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  repo.setProfile({ strength_schedule: { days: [0, 1, 2, 3, 4, 5, 6].map((dow) => ({ dow })) } });
  const date = localDaysAgo(0);
  repo.addCheckin(date, { energy: 2 });
  repo.addActivity({ date, type: "resort_skiing", duration_min: 240, rpe: 7 });
  const { why } = repo.dayRead(date);
  assert.match(why, /\bskiing\b/);
  assert.doesNotMatch(why, /cardio/);
});
