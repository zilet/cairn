// Cairn must not say false things to an active person who does not lift or run: a
// walker, a hiker and a climber, with the runner unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { repo, localDaysAgo } from "./_seed.js";
import { todayStones, TODAY_STONE_LINES } from "../dist/domain/today/today-stones.js";
import { activityLoadFamily, walkOrHikeWord } from "../dist/repo/endurance-sports.js";
import { matchEnduranceModality } from "../dist/repo/heavy-load.js";
import { recentEnduranceImpacts } from "../dist/repo/hybrid-load.js";
import { shadowModality } from "../dist/repo/activity-shadow.js";
import { dayLoad, hardCardioDay } from "../dist/repo/training-read.js";
import { crossTrainingDays, crossTrainingNoun } from "../dist/repo/cross-training-day.js";
import { fuelWeekRead } from "../dist/repo/fuel-week.js";
import { activityDebrief } from "../dist/domain/training/activity-debrief.js";
import { deriveDirectives } from "../dist/repo/propagation.js";
import { listActiveDirectives } from "../dist/repo/directives-read.js";
import { dayPlanningSignalState } from "../dist/repo/day-read.js";
import { localDateISO } from "../dist/repo/shared.js";

const byKey = () => Object.fromEntries(todayStones().stones.map((s) => [s.key, s]));
const walk = (daysAgo, min = 35) =>
  repo.addActivity({ date: localDaysAgo(daysAgo), text: `walked ${min} min`, type: "walk", duration_min: min });

test("walks read as moving on the Endurance stone, and are named walks", () => {
  for (let d = 0; d < 11; d++) walk(d);
  const stone = byKey().endurance;
  assert.equal(stone.word, "moving");
  assert.ok(TODAY_STONE_LINES.moving.includes(stone.line));
  assert.ok(recentEnduranceImpacts(14).every((i) => i.label === "walk"));
  assert.equal(byKey().strength.word, "quiet", "no lifting plan, nothing about a session");
  const week = fuelWeekRead(localDateISO(), 2400);
  const today = week.days.find((d) => d.date === localDateISO());
  assert.equal(today.tag, "Walk");
});

test("a walk debrief is capitalized and named from the walk", () => {
  repo.addActivity({ date: localDateISO(), type: "walk", duration_min: 35, distance_km: 2.8 });
  assert.equal(activityDebrief().headline, "Walk debrief");
});

test("walk and hike come from the activity's own words under the coarse stored type", () => {
  assert.equal(walkOrHikeWord("hike", "walked 35 min"), "walk");
  assert.equal(walkOrHikeWord("hike", "Lakeside Walking"), "walk");
  assert.equal(walkOrHikeWord("hike", "hiked 4h"), "hike");
  assert.equal(walkOrHikeWord("walking"), "walk");
  assert.equal(walkOrHikeWord("golf"), null);
});

test("a weekly long hike is the usual hike, not the usual walk", () => {
  for (const d of [7, 14, 21])
    repo.addActivity({ date: localDaysAgo(d), type: "hike", text: "hiked 4h", duration_min: 240, distance_km: 13 });
  const day = crossTrainingDays().find((x) => x.sport_family === "walk");
  assert.equal(day.label, "hike");
  assert.equal(crossTrainingNoun(day.sport_family, day.label), "hike");
});

test("climbing has its own family: pulling muscles, moderate, never a leg day", () => {
  for (const type of ["climbing", "bouldering", "rock_climbing", "indoor_climbing", "climb"])
    assert.equal(activityLoadFamily(type).family, "climb", type);
  for (const type of ["stair_climbing", "floor_climbing", "hill climb ride"])
    assert.notEqual(activityLoadFamily(type).family, "climb", type);
  assert.equal(matchEnduranceModality("other", "bouldering at the gym").mode, "climb");
  assert.equal(shadowModality("climbing"), shadowModality("rock_climbing"));

  repo.addActivity({ date: localDaysAgo(0), type: "bouldering", duration_min: 75 });
  const [impact] = recentEnduranceImpacts(1);
  assert.equal(impact.family, "climb");
  assert.equal(impact.known_sport, true);
  assert.equal(impact.load, "moderate");
  assert.deepEqual(impact.regions, ["back", "forearms", "shoulders", "biceps", "core"]);
  assert.equal(dayLoad(localDateISO(), { countsCardio: true }), "moderate");
  assert.equal(byKey().endurance.word, "quiet", "climbing is not endurance time");
});

test("a long climb is heavy only when it showed effort, and never a hard-cardio day", () => {
  repo.addActivity({ date: localDaysAgo(0), type: "climbing", duration_min: 240 });
  assert.equal(recentEnduranceImpacts(1)[0].load, "moderate");
  assert.equal(hardCardioDay(localDateISO()), false);
  assert.equal(dayLoad(localDateISO(), { countsCardio: true }), "moderate");
});

test("a runner's Endurance word is unchanged, with walks beside the runs", () => {
  repo.addActivity({ date: localDaysAgo(1), type: "run", duration_min: 40, distance_km: 7 });
  walk(2);
  const stone = byKey().endurance;
  assert.equal(stone.word, "running");
  assert.ok(TODAY_STONE_LINES.running.includes(stone.line));
});

test("a finding from home blood pressure alone speaks of readings, not labs", () => {
  for (let d = 0; d < 7; d++)
    repo.addBloodPressureReading({ measured_at: `${localDaysAgo(d)} 08:00:00`, systolic: 142, diastolic: 92 });
  deriveDirectives();
  assert.ok(listActiveDirectives().length, "fixture: a blood-pressure finding");
  const heart = byKey().heart;
  assert.ok(TODAY_STONE_LINES.heart_look_readings.includes(heart.line), heart.line);
  assert.doesNotMatch(heart.line, /\blab/i);
});

test("with no lifting plan the Strength stone never brakes a session that does not exist", () => {
  for (const d of [0, 1, 2])
    repo.addActivity({ date: localDaysAgo(d), type: "hike", duration_min: 240, distance_km: 13 });
  const training = dayPlanningSignalState(localDateISO()).dimensions.training_load_tolerance.evidence;
  assert.ok(
    training.some((item) => item.voice?.key === "hybrid_interference" && item.direction !== "support"),
    "fixture: recent endurance work brakes the training dimension"
  );
  const strength = byKey().strength;
  assert.equal(strength.word, "quiet");
  assert.equal(strength.line, null);

  repo.addContextEvent({ kind: "injury", title: "left knee strain", start_date: localDaysAgo(1) });
  const hurt = byKey().strength;
  assert.equal(hurt.word, "go gently");
  assert.ok(hurt.line);
});
