// Half a year with only the weights they have. The person trains the card each day and gets
// slowly stronger; every weight the server writes has to be one that is really there, and the
// lifts have to keep moving. The people, lifts and numbers are invented.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { afterEach, mock, test } from "node:test";
import { deterministicComposedSession } from "../dist/repo/daily-composition.js";
import { buildDailySessionDecision, gatherDailyDecisionSnapshot } from "../dist/repo/daily-decision.js";
import { getProgramState } from "../dist/repo/program-state.js";
import { buildProgressionProposal, planDayProgression } from "../dist/repo/progression.js";
import { addDaysISO } from "../dist/repo/shared.js";
import { applyDueAnnouncedDecisions, expirePlanAdaptations } from "../dist/domain/brain/autonomy-service.js";
import { settleEarnedRecoveryWeek } from "../dist/domain/brain/recovery-week-change.js";
import { settleUnitPlateau } from "../dist/domain/brain/unit-plateau-change.js";
import { settleVolumeStep } from "../dist/domain/brain/volume-step.js";
import { recordStatedEquipment } from "../dist/domain/training/stated-equipment.js";
import { db, repo } from "./_seed.js";

afterEach(() => mock.timers.reset());
// The database's own "now" follows the test's clock, so a draft written that day is fresh.
const plainDates = new DatabaseSync(":memory:");
for (const fn of ["datetime", "date"])
  db.function(fn, { varargs: true, deterministic: true }, (...args) => {
    const given = args.length ? args : ["now"];
    if (given[0] === "now") given[0] = new Date().toISOString().slice(0, 19).replace("T", " ");
    return plainDates.prepare(`SELECT ${fn}(${given.map(() => "?").join(",")}) AS v`).get(...given).v;
  });
function nightly(date) {
  mock.timers.setTime(Date.parse(`${date}T09:00:00Z`));
  expirePlanAdaptations(date);
  applyDueAnnouncedDecisions(date);
  settleEarnedRecoveryWeek({ date, act: true });
  settleVolumeStep({ date, act: true });
  settleUnitPlateau({ date, act: true });
}

const START = "2031-01-06"; // a Monday
const WEEKS = 26;

function halfAYear({ words, lifts, there, strong, drive }) {
  mock.timers.enable({ apis: ["Date"], now: Date.parse(`${START}T14:00:00Z`) });
  repo.setProfile({ sex: "female", age: 38, weight_lb: 150, height_cm: 168, goal_mode: "maintain" });
  repo.setProfile({ strength_schedule: { days: [{ dow: 1 }, { dow: 4 }] } });
  if (drive) repo.setProfile({ training_drive: drive });
  for (const [name, group] of lifts) repo.upsertExercise({ name, muscle_group: group, mode: "reps" });
  repo.replacePlan(
    [1, 2].map((n) => ({
      day_number: n,
      name: n === 1 ? "First" : "Second",
      items: lifts
        .filter((l) => l[2] === n)
        .map(([exercise, , , target_weight]) => ({ exercise, sets: 3, rep_low: 8, rep_high: 12, target_weight })),
    }))
  );
  const said = recordStatedEquipment({ equipment: words, message: words });
  assert.equal(said.ok, true, said.error);
  const wrong = [];
  const seen = new Map(lifts.map(([name]) => [name, []]));
  const talk = [];
  const check = (where, exercise, weight) => {
    if (weight != null && weight > 0 && !there(weight)) wrong.push([where, exercise, weight]);
  };
  for (let week = 0; week < WEEKS; week++) {
    // The server's own nights: the recovery week it earns, extra sets, the plateau ladder.
    for (let d = week ? -3 : 0; d <= 0; d++) nightly(addDaysISO(START, week * 7 + d));
    for (const [n, offset] of [
      [1, 0],
      [2, 3],
    ]) {
      const date = addDaysISO(START, week * 7 + offset);
      mock.timers.setTime(Date.parse(`${date}T14:00:00Z`));
      for (const p of planDayProgression(n)) {
        check(`${date} ${p.action}`, p.exercise, p.suggested.weight);
        check(`${date} top set`, p.exercise, p.top_set?.weight);
        talk.push([week, p.exercise, p.action, p.escalated ?? "", p.why]);
      }
      const envelope = buildDailySessionDecision(gatherDailyDecisionSnapshot(date));
      const card = deterministicComposedSession(envelope);
      for (const item of card.items) {
        if (item.kind === "cardio") continue;
        check(`${date} card`, item.exercise, item.target_weight);
        const best = strong[item.exercise];
        if (!best) continue;
        const load = item.target_weight ?? 0;
        // A little stronger each week, one rep left in hand, never past the top of the range.
        const able = load > 0 ? Math.floor(30 * ((best * (1 + week * 0.012)) / load - 1)) - 1 : 15;
        for (let s = 0; s < item.sets; s++)
          repo.logSetByName({
            exercise: item.exercise,
            weight: item.target_weight,
            reps: Math.max(1, Math.min(able, item.rep_high ?? 12)),
            date,
            day_number: n,
          });
        seen.get(item.exercise)?.push([week, load, Math.max(1, Math.min(able, item.rep_high ?? 12))]);
      }
      const made = buildProgressionProposal(n, { forNextSession: true });
      if (made.ok) repo.applyProposal(made.proposal.id, {});
      for (const day of repo.getPlan())
        for (const it of day.items) check(`${date} plan`, it.exercise, it.target_weight);
    }
  }
  if (process.env.SHOW)
    for (const [name, rows] of seen) console.log("SIM", name, rows.map(([w, l, r]) => `${w}:${l}x${r}`).join(" "));
  if (process.env.SHOW) for (const t of talk.slice(-lifts.length * 2)) console.log("SAY", t.join(" | "));
  return { wrong, seen, talk, state: getProgramState() };
}

const oneRep = ([, load, reps]) => load * (1 + reps / 30);
function moved({ seen, state, talk }, names) {
  for (const name of names) {
    const rows = seen.get(name);
    assert.ok(rows.length >= 20, `${name} kept its place on the card (${rows.length})`);
    const best = Math.max(...rows.slice(-6).map(oneRep));
    assert.ok(best > oneRep(rows[0]) * 1.12, `${name} went from ${rows[0]} to ${rows.at(-1)}`);
    assert.notEqual(state.lifts.find((l) => l.exercise === name)?.status, "plateaued");
  }
  // The load standing still is never the reason for a lighter week or a swap.
  assert.deepEqual(
    talk.filter(([, , action]) => action === "deload" || action === "vary").map((t) => t.slice(0, 3)),
    []
  );
}

test("dumbbells up to 25 lb, for half a year", () => {
  const lifts = [
    ["Dumbbell Bench Press", "chest", 1, 40],
    ["Dumbbell Row", "back", 1, 20],
    ["Dumbbell Lateral Raise", "shoulders", 1, 7.5],
    ["Goblet Squat", "quads", 2, 25],
    ["Dumbbell Romanian Deadlift", "hamstrings", 2, 35],
    ["Dumbbell Shoulder Press", "shoulders", 2, 20],
  ];
  const run = halfAYear({
    words: "I only have dumbbells up to 25 lb",
    lifts,
    there: (w) => w <= 25,
    strong: {
      "Dumbbell Bench Press": 42,
      "Dumbbell Row": 34,
      "Dumbbell Lateral Raise": 11,
      "Goblet Squat": 38,
      "Dumbbell Romanian Deadlift": 41,
      "Dumbbell Shoulder Press": 29,
    },
  });
  assert.deepEqual(run.wrong, []);
  moved(run, ["Dumbbell Row", "Dumbbell Shoulder Press", "Goblet Squat"]);
});

test("one 16 kg kettlebell, for half a year", () => {
  const bell = 35.27;
  const lifts = [
    ["Kettlebell Swing", "glutes", 1, 35],
    ["Kettlebell Row", "back", 1, 45],
    ["Kettlebell Goblet Squat", "quads", 2, 35],
    ["Kettlebell Overhead Press", "shoulders", 2, 30],
  ];
  const run = halfAYear({
    words: "just one 16 kg kettlebell",
    lifts,
    there: (w) => Math.abs(w - bell) < 0.5,
    strong: {
      "Kettlebell Swing": 50,
      "Kettlebell Row": 49,
      "Kettlebell Goblet Squat": 48,
      "Kettlebell Overhead Press": 47,
    },
  });
  assert.deepEqual(run.wrong, []);
  moved(run, ["Kettlebell Swing", "Kettlebell Row", "Kettlebell Goblet Squat"]);
});
