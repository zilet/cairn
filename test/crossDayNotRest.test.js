// A day the week keeps for cross-training is named, never called a rest day; a day with
// nothing on it is still a rest day.
import { test } from "node:test";
import assert from "node:assert/strict";
import { repo } from "./_seed.js";
import { dayDetail } from "../dist/domain/training/day-detail.js";
import { fuelWeekTag } from "../dist/repo/fuel-week.js";
import { todayStrengthLine } from "../dist/repo/today-strength-line.js";
import { dayReadHeadline } from "../dist/repo/day-read-prose.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";

const dowOf = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const today = () => localDateISO();

async function seed(sport) {
  const cross = addDaysISO(today(), 2);
  const free = addDaysISO(today(), 3);
  repo.savePlanDay(1, "Full body", "Full body", [{ exercise: "Back Squat", sets: 3, rep_low: 5, rep_high: 8 }]);
  repo.setProfile({
    strength_schedule: { days: [{ dow: dowOf(today()) }] },
    endurance_schedule: { days: [], cross_training: [{ dow: dowOf(cross), sport }] },
  });
  return { cross, free };
}

const said = (detail) => [detail.cross, detail.headline, detail.why, detail.focus].join(" ");

test("the day page names the cross-training day and still says rest on a rest day", async () => {
  const { cross, free } = await seed("ski");
  const detail = await dayDetail(cross);
  assert.equal(detail.cross, "Ski day");
  assert.doesNotMatch(said(detail), /\brest\b/i);
  // Logging is said once the day is here; a day still ahead has nothing to log yet.
  assert.doesNotMatch(detail.why ?? "", /chat|how it went/i);
  assert.match((await dayDetail(cross, { today: cross })).why, /chat/);
  const rest = await dayDetail(free);
  assert.equal(rest.cross, undefined);
  assert.match(rest.headline, /rest day/i);
});

test("today's line and read headline use the same name", async () => {
  const { cross, free } = await seed("ski");
  assert.equal(todayStrengthLine(cross).text, "Ski day");
  assert.equal(todayStrengthLine(free).text, "Rest day");
  const headline = dayReadHeadline({ kind: "rest", focus: null, signals: { template_rest_day: { day_name: "Ski day" } } }, cross);
  assert.match(headline, /ski day/);
  assert.doesNotMatch(headline, /\brest\b/i);
});

test("with no sport named it is cross-training, not rest", async () => {
  const { cross } = await seed("other");
  const detail = await dayDetail(cross);
  assert.equal(detail.cross, "Cross-training");
  assert.doesNotMatch(said(detail), /\brest\b/i);
});

test("the fuel week's one word for a ski is Ski, never Work or Rest", () => {
  assert.equal(fuelWeekTag(["the optional ski you named"]), "Ski");
  assert.equal(fuelWeekTag(["your usual Saturday ski"]), "Ski");
  assert.equal(fuelWeekTag([]), "Rest");
});
