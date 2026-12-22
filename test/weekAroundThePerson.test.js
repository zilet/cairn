// A week planned around what the person really does.
//
//   RUNS — someone who cuts from four runs to one or two on purpose keeps running their
//   usual distance on the day. The easy run is sized from that, never from a share of a
//   shrinking weekly total, and a length they ask for in chat is stored and followed.
//   LEGS — a hard ride, hike or ski day loads the legs like a key run, so the leg day
//   keeps off its eve; a climbing day does the same for the pulling day. Every session
//   and every stated lifting weekday stays, an order they asked for holds, and a season
//   that ended leaves nothing behind.
//
// Invented people only. 2031-01-13 is a Monday.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { applyChatActions } from "../dist/chatTurns.js";
import { normalizeChatAction } from "../dist/chatActions.js";
import { revertStatedRunWeek } from "../dist/domain/training/stated-input.js";
import { hardCrossTrainingDays } from "../dist/repo/cross-training-day.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import { placeFirstWeekLifts } from "../dist/repo/first-week.js";
import { crossTrainingAwarePlacement, thisWeekPlanDayMap } from "../dist/repo/plan-selection.js";
import { usualEasyRunKm } from "../dist/repo/run-capacity.js";
import {
  EASY_RUN_STATED_HELD_VARIANTS,
  EASY_RUN_STATED_VARIANTS,
  EASY_RUN_USUAL_EASED_VARIANTS,
  EASY_RUN_USUAL_VARIANTS,
} from "../dist/repo/run-progression.js";
import {
  CROSS_TRAINING_EVE_ITEM_NOTES,
  stressBudgetDecision,
  stressBudgetSnapshot,
} from "../dist/repo/stress-budget.js";
import { activity, resetLiveWeekTables, ride, run } from "./_liveWeekFixture.js";

const MON = "2031-01-13";
const SUN_BEFORE = "2031-01-12";
const day = (from, n) => new Date(Date.parse(`${from}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

beforeEach(() => resetLiveWeekTables());

function at(t, iso) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${iso}T12:00:00Z`) });
}

function person(extra = {}) {
  repo.setProfile({
    age: 37,
    sex: "female",
    primary_discipline: "hybrid",
    endurance_sport: "running",
    training_intent: { priorities: ["strength", "muscle", "endurance"], endurance_role: "supporting" },
    strength_schedule: { days: [1, 2, 3, 4, 5].map((dow) => ({ dow })), source: "athlete" },
    ...extra,
  });
}

const TWO_EASY = { days: [{ dow: 3, kind: "easy" }, { dow: 5, kind: "easy" }], source: "athlete" };

// Six weeks ending the Sunday before MON: `kms[w]` are that week's runs, oldest first.
function runWeeks(kms) {
  const slots = [1, 3, 5, 6];
  kms.forEach((week, w) => {
    const monday = day(MON, -7 * (kms.length - w));
    week.forEach((km, i) => run(day(monday, slots[i]), km, { rpe: 3 }));
  });
}

const HABIT = [[7, 8, 6.5, 11], [7, 7.5, 7, 11], [7, 8, 10], [7, 7.5], [7.5, 7], [7]];
const easyKm = (plan) => plan.runs.filter((r) => r.kind_label === "easy").map((r) => r.target_distance_km);


// ── runs ─────────────────────────────────────────────────────────────────────────

test("the usual easy run is the median ordinary day, long runs and thin logs left out", (t) => {
  at(t, MON);
  person();
  runWeeks(HABIT);
  assert.equal(usualEasyRunKm(SUN_BEFORE)?.km, 7);
  assert.equal(usualEasyRunKm(day(SUN_BEFORE, -40)), null, "too few days to say");
});

test("fewer runs a week keeps each run near its usual distance", (t) => {
  at(t, MON);
  person({ endurance_schedule: TWO_EASY });
  runWeeks(HABIT);
  const plan = repo.weeklyRunPlan(MON);
  assert.deepEqual(easyKm(plan), [7, 7]);
  assert.ok(plan.rationale.some((line) => EASY_RUN_USUAL_VARIANTS.includes(line)), plan.rationale.join(" | "));
  assert.ok(!plan.rationale.some((line) => /10% step|still thin|No mileage/.test(line)), plan.rationale.join(" | "));
});

test("a watch that reads strained eases the run by that much and no more", (t) => {
  at(t, MON);
  person({ endurance_schedule: TWO_EASY });
  runWeeks(HABIT);
  const recovery = {
    recovery: { readiness_band: "low", training_status: "strained" },
    quality: { training_readiness: { latest_date: MON }, training_status: { freshness: "fresh" } },
  };
  const plan = repo.weeklyRunPlan(MON, { recovery });
  for (const km of easyKm(plan)) assert.ok(km >= 7 * 0.8 - 0.05 && km < 7, `eased, not shrunk to a stub: ${km}`);
  assert.ok(plan.rationale.some((line) => EASY_RUN_USUAL_EASED_VARIANTS.includes(line)));
});

test("weeks still ahead plan the same run, not a beginner's", (t) => {
  at(t, MON);
  person({ endurance_schedule: TWO_EASY });
  runWeeks(HABIT);
  for (const weeks of [1, 2, 3]) {
    const plan = repo.weeklyRunPlan(day(MON, 7 * weeks));
    assert.deepEqual(easyKm(plan), [7, 7], `${weeks} weeks out`);
    assert.ok(!plan.rationale.some((line) => /No mileage/.test(line)));
  }
});

test("a return from weeks off starts under the usual run", (t) => {
  at(t, MON);
  person({ endurance_schedule: TWO_EASY });
  runWeeks([...Array(6).fill([7, 7, 7]), [], [], [], []]);
  for (const km of easyKm(repo.weeklyRunPlan(MON))) assert.ok(km < 7 * 0.75, String(km));
});

test("the week stays inside the ramp ceiling of the last month", (t) => {
  at(t, MON);
  person({ endurance_schedule: { ...TWO_EASY, easy_km: 14 } });
  runWeeks([[8], [8], [8], [8], [8], [8]]);
  const total = easyKm(repo.weeklyRunPlan(MON)).reduce((a, b) => a + b, 0);
  assert.ok(total <= 8 * 1.4 + 0.2, String(total));
});

// ── the length they asked for ────────────────────────────────────────────────────

test("a complaint about run length lands: stored, followed, on the ledger, undoable", (t) => {
  at(t, MON);
  person({ endurance_schedule: TWO_EASY });
  runWeeks(HABIT);
  const action = normalizeChatAction({ type: "set_endurance_schedule", easy_km: 9 });
  assert.deepEqual(action, { type: "set_endurance_schedule", easy_km: 9 });
  applyChatActions({ actions: [action] }, "My runs are too short, make the easy ones 9 km");
  const stored = repo.getStandingEnduranceSchedule();
  assert.equal(stored.easy_km, 9);
  assert.deepEqual(stored.days, TWO_EASY.days, "the run days stand");
  const plan = repo.weeklyRunPlan(MON);
  assert.deepEqual(easyKm(plan), [9, 9]);
  assert.ok(plan.rationale.some((line) => EASY_RUN_STATED_VARIANTS.includes(line)));

  const decision = repo.listBrainDecisions({ limit: 10 }).find((d) => /easy runs now aim for about/.test(d.summary));
  assert.ok(decision, "said on the ledger");
  // Restating the run days keeps the length; null hands it back.
  repo.setProfile({ endurance_schedule: { days: [{ dow: 2, kind: "easy" }], source: "chat" } });
  assert.equal(repo.getStandingEnduranceSchedule().easy_km, 9);
  repo.setProfile({ endurance_schedule: { easy_km: null } });
  assert.equal(repo.getStandingEnduranceSchedule().easy_km, undefined);
});

test("Undo takes the asked-for length back and nothing else", (t) => {
  at(t, MON);
  person({ endurance_schedule: TWO_EASY });
  applyChatActions({ actions: [{ type: "set_endurance_schedule", easy_km: 9 }] }, "longer easy runs, 9 km");
  revertStatedRunWeek({
    version: 1,
    applied: {
      easy_km: 9,
      days: [{ dow: 3, kind: "easy" }, { dow: 5, kind: "easy" }],
      cross: [],
      quality: null,
    },
    previous: { ...TWO_EASY, updated_at: "2031-01-01T00:00:00Z" },
  });
  const after = repo.getStandingEnduranceSchedule();
  assert.equal(after.easy_km, undefined);
  assert.deepEqual(after.days, TWO_EASY.days);
});

test("an asked-for length far past the running takes one step toward it, and says so", (t) => {
  at(t, MON);
  person({ endurance_schedule: { ...TWO_EASY, easy_km: 20 } });
  runWeeks([[7, 7], [7, 7], [7, 7], [7, 7], [7, 7], [7, 7]]);
  const plan = repo.weeklyRunPlan(MON);
  for (const km of easyKm(plan)) assert.ok(km > 7 && km <= 7 * 1.15 + 0.1, String(km));
  assert.ok(plan.rationale.some((line) => EASY_RUN_STATED_HELD_VARIANTS.includes(line)));
});

test("an unreadable length changes nothing", () => {
  person({ endurance_schedule: TWO_EASY });
  assert.equal(normalizeChatAction({ type: "set_endurance_schedule", easy_km: "longer" }), null);
  repo.setProfile({ endurance_schedule: { easy_km: "longer" } });
  assert.deepEqual(repo.getStandingEnduranceSchedule().days, TWO_EASY.days);
});

// ── legs before a hard day ───────────────────────────────────────────────────────

const PLAN = [
  ["Push A", ["Barbell Bench Press", "Triceps Pushdown"]],
  ["Upper", ["Overhead Press", "Barbell Row", "Lateral Raise"]],
  ["Hinge", ["Deadlift", "Leg Curl"]],
  ["Pull", ["Lat Pulldown", "Barbell Curl"]],
  ["Squat", ["Back Squat", "Leg Extension", "Standing Calf Raise"]],
];
const GROUPS = {
  "Barbell Bench Press": "chest",
  "Triceps Pushdown": "triceps",
  "Overhead Press": "shoulders",
  "Lateral Raise": "shoulders",
  "Barbell Row": "back",
  Deadlift: "hamstrings",
  "Leg Curl": "hamstrings",
  "Lat Pulldown": "back",
  "Barbell Curl": "biceps",
  "Back Squat": "quads",
  "Leg Extension": "quads",
  "Standing Calf Raise": "calves",
};
function seedPlan(plan = PLAN) {
  for (const [name, muscle_group] of Object.entries(GROUPS)) repo.upsertExercise({ name, muscle_group, mode: "reps" });
  plan.forEach(([name, names], i) =>
    repo.savePlanDay(
      i + 1,
      name,
      name,
      names.map((exercise) => ({ exercise, sets: 3, rep_low: 6, rep_high: 8, target_weight: 100 }))
    )
  );
}
const names = (date) => {
  const { map } = thisWeekPlanDayMap(date);
  return [1, 2, 3, 4, 5].map((dow) => map.get(dow)?.name ?? null);
};
const cross = (entries, extra = {}) => ({ endurance_schedule: { days: [], cross_training: entries, ...extra } });

for (const [who, schedule] of [
  ["a skier", cross([{ dow: 6, sport: "other" }], { note: "Skiing at weekends through the winter" })],
  ["a cyclist", cross([{ dow: 6, sport: "ride" }])],
  ["a hiker", cross([{ dow: 6, sport: "walk" }], { note: "Big hike on Saturdays" })],
]) {
  test(`${who}'s Saturday keeps the leg day off Friday, every session kept`, (t) => {
    at(t, MON);
    seedPlan();
    person();
    assert.deepEqual(names(MON), ["Push A", "Upper", "Hinge", "Pull", "Squat"], "the plan's own order");
    person(schedule);
    const week = names(MON);
    assert.ok(!["Squat", "Hinge"].includes(week[4]), week.join(" / "));
    assert.deepEqual([...week].sort(), PLAN.map(([name]) => name).sort(), "nothing dropped, every weekday lifts");
    const legs = week.flatMap((name, i) => (["Squat", "Hinge"].includes(name) ? [i] : []));
    assert.ok(legs[1] - legs[0] > 1, "the two leg days stay apart");
  });
}

test("a whole weekend of skiing also spares the Monday after it", (t) => {
  at(t, MON);
  seedPlan();
  person(cross([{ dow: 6, sport: "other" }, { dow: 0, sport: "other" }], { note: "ski weekends" }));
  const week = names(MON);
  assert.deepEqual([week[1], week[3]].sort(), ["Hinge", "Squat"], week.join(" / "));
});

test("a climber's Saturday moves the pulling day, and leaves the legs alone", (t) => {
  at(t, MON);
  seedPlan([PLAN[0], PLAN[4], PLAN[1], PLAN[2], PLAN[3]]);
  person(cross([{ dow: 6, sport: "other" }], { note: "Climbing on Saturdays" }));
  const week = names(MON);
  assert.notEqual(week[4], "Pull", week.join(" / "));
  assert.deepEqual([...week].sort(), PLAN.map(([name]) => name).sort());
});

test("a stroll, or a sport nobody named, moves nothing", (t) => {
  at(t, MON);
  seedPlan();
  for (const schedule of [
    cross([{ dow: 6, sport: "walk" }], { note: "a walk with the dog" }),
    cross([{ dow: 6, sport: "swim" }]),
    cross([{ dow: 6, sport: "other" }], { note: "skiing or a ride, whatever comes" }),
  ]) {
    person(schedule);
    assert.equal(names(MON)[4], "Squat");
  }
});

test("a habit read off the log counts the same as one said out loud", (t) => {
  at(t, MON);
  seedPlan();
  person();
  for (const weeks of [1, 3]) ride(day(MON, 5 - 7 * weeks), 150);
  assert.equal(hardCrossTrainingDays(SUN_BEFORE)[0]?.source, "observed");
  assert.notEqual(names(MON)[4], "Squat");
});

test("a season that ended leaves nothing, and the next one's first day brings it back", (t) => {
  at(t, MON);
  seedPlan();
  person(cross([{ dow: 6, sport: "other" }], { note: "Skiing on Saturdays" }));
  assert.notEqual(names(MON)[4], "Squat");
  t.mock.timers.setTime(Date.parse("2031-07-14T12:00:00Z"));
  assert.deepEqual(hardCrossTrainingDays("2031-07-13"), []);
  assert.equal(names("2031-07-14")[4], "Squat", "summer: the plan's own order again");
  // Changing the run days in summer is not saying the ski season again.
  repo.setProfile({ endurance_schedule: { days: [{ dow: 3, kind: "easy" }], source: "chat" } });
  assert.equal(names("2031-07-14")[4], "Squat");
  t.mock.timers.setTime(Date.parse("2031-12-15T12:00:00Z"));
  activity("2031-12-13", {
    type: "ski",
    min: 240,
    garmin: { type: "resort_skiing_snowboarding_ws", name: "Resort day", aerobic_te: 3.6, load: 180 },
  });
  assert.equal(hardCrossTrainingDays("2031-12-14")[0]?.region, "legs");
  assert.notEqual(names("2031-12-15")[4], "Squat");
});

test("key runs still win: a leg day never moves beside one to clear a ride", () => {
  const map = new Map([
    [1, { day_number: 1, names: ["a"] }],
    [5, { day_number: 2, names: ["b"] }],
  ]);
  const placed = crossTrainingAwarePlacement(map, {
    hardDays: [{ dow: 6, region: "legs" }],
    keyRunDows: [2],
    open: [1, 5],
    isLower: (d) => d.day_number === 2,
    isPull: () => false,
  });
  assert.deepEqual(placed.swaps, []);
});

test("the welcome's first week keeps the same distance", (t) => {
  at(t, MON);
  person(cross([{ dow: 6, sport: "ride" }]));
  const days = PLAN.map(([name, lifts], i) => ({
    day_number: i + 1,
    name,
    items: lifts.map((exercise) => ({ exercise, muscle_group: GROUPS[exercise] })),
  }));
  const placed = placeFirstWeekLifts(days);
  assert.equal(placed.length, 5);
  assert.notEqual(placed.find((d) => d.dow === 5).name, "Squat");
});

// ── no order avoids it ───────────────────────────────────────────────────────────

const budgetContext = (date, items, role) => ({
  date,
  kind: "train",
  baseKind: "train",
  trainAnyway: false,
  lowerWeekHolds: false,
  weekHeldGroups: new Set(),
  lowerSafetyFloor: false,
  anchor: { exercise: "Back Squat", muscle_group: "quads" },
  planItems: items,
  injuryExcluded: [],
  enduranceRole: role,
  snapshot: {},
});

for (const role of ["supporting", "none"]) {
  test(`a leg day with nowhere else to go loses one accessory set (running: ${role})`, (t) => {
    at(t, MON);
    seedPlan([PLAN[4]]);
    person({
      strength_schedule: { days: [{ dow: 5 }], source: "athlete" },
      ...cross([{ dow: 6, sport: "ride" }]),
    });
    const friday = day(MON, 4);
    assert.equal(names(MON)[4], "Squat", "the stated weekday and the session both hold");
    const items = PLAN[4][1].map((exercise) => ({ exercise, muscle_group: GROUPS[exercise], kind: "strength" }));
    const ctx = { dayType: "training", planItems: items, enduranceRole: role };
    const snapshot = stressBudgetSnapshot(friday, ctx);
    assert.deepEqual(snapshot, { cross_training: { noun: "ride" } });
    const decision = stressBudgetDecision(snapshot, budgetContext(friday, items, role));
    assert.equal(decision.code, "cross_training_eve");
    assert.equal(decision.load_held, true);
    assert.deepEqual(decision.excluded, []);
    assert.deepEqual([...decision.trim_exercises].sort(), ["Leg Extension", "Standing Calf Raise"]);
    assert.match(decision.rationale, /ride tomorrow/);
    assert.equal(stressBudgetSnapshot(day(MON, 3), ctx), undefined, "only the eve");
    // The weekly heavy leg session outranks it, as on a key run's eve.
    const held = stressBudgetDecision(snapshot, { ...budgetContext(friday, items, role), lowerWeekHolds: true });
    assert.equal(held.code, null);
  });
}

// ── the order they asked for ─────────────────────────────────────────────────────

const ASKED = [PLAN[4], PLAN[0], PLAN[1], PLAN[2], PLAN[3]]; // squats open the week

function askedOrder({ athlete = true, applied = "2031-01-05T09:00:00.000Z" } = {}) {
  db.prepare(
    `INSERT INTO brain_decisions
       (created_at, kind, domain, summary, status, autonomy_tier, risk_class, context_json, action_json, applied_at)
     VALUES (?, 'training_structure', 'training', 'Week laid out', 'applied', 'ask', 'moderate', ?, ?, ?)`
  ).run(
    applied,
    JSON.stringify(athlete ? { explicit_user_request: true } : {}),
    JSON.stringify({ plan_proposal_id: 7, day_count: ASKED.length }),
    applied
  );
}

function lift(date, name) {
  const at = ASKED.findIndex(([n]) => n === name);
  for (let i = 0; i < 3; i++)
    repo.logSetByName({ date, exercise: ASKED[at][1][0], weight: 100, reps: 7, day_number: at + 1 });
}

test("an order they asked for holds through a session done out of order", (t) => {
  at(t, day(MON, 4));
  seedPlan(ASKED);
  person();
  askedOrder();
  lift(MON, "Squat");
  lift(day(MON, 1), "Push A");
  lift(day(MON, 2), "Upper");
  lift(day(MON, 3), "Pull"); // Hinge was Thursday's
  assert.deepEqual(names(day(MON, 4)), ["Squat", "Push A", "Upper", "Pull", "Hinge"], "the displaced day is kept");
  assert.deepEqual(names(day(MON, 7)), ["Squat", "Push A", "Upper", "Hinge", "Pull"], "next Monday opens on squats");
});

test("a week the coach laid out keeps the ring", (t) => {
  at(t, day(MON, 4));
  seedPlan(ASKED);
  person();
  askedOrder({ athlete: false });
  lift(day(MON, 3), "Pull");
  assert.equal(names(day(MON, 7))[0], "Push A", "phased off the last session, as before");
});

test("an order asked for with the ski day already known stands; a ski day said later is news", (t) => {
  at(t, "2031-01-02");
  const fridayLegs = PLAN;
  seedPlan(fridayLegs);
  person(cross([{ dow: 6, sport: "ride" }]));
  askedOrder();
  t.mock.timers.setTime(Date.parse(`${MON}T12:00:00Z`));
  assert.equal(names(MON)[4], "Squat", "their order, knowing the ride: the stress budget eases it instead");
  repo.setProfile({ endurance_schedule: { days: [], cross_training: [{ dow: 6, sport: "ride" }] } });
  assert.notEqual(names(MON)[4], "Squat");
});

test("every new line reads as plain, ungated words", () => {
  for (const line of [
    ...EASY_RUN_USUAL_VARIANTS,
    ...EASY_RUN_USUAL_EASED_VARIANTS,
    ...EASY_RUN_STATED_VARIANTS,
    ...EASY_RUN_STATED_HELD_VARIANTS,
    ...CROSS_TRAINING_EVE_ITEM_NOTES,
  ])
    assert.equal(violatesReadingGrammar(line), violatesReadingGrammar("A calm easy run today."), line);
});
