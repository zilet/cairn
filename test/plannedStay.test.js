// plannedStay.test.js — what a planned activity does to the lifting week, certain or not
// (src/repo/hard-days.ts), and one stay followed from the booking to the drive home.
//
// Invented people, places and dates only. 2031-01-13 is a Monday.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import express from "express";
import { db, repo } from "./_seed.js";
import { revertDecision } from "../dist/domain/brain/autonomy-service.js";
import { routeTripVersions } from "../dist/domain/today/brief-asks.js";
import { dayRecord } from "../dist/domain/today/day-record.js";
import { dayDetail } from "../dist/domain/training/day-detail.js";
import { weekRead } from "../dist/domain/training/week-read.js";
import { cancelPlannedActivity, changePlannedActivity, planActivity, readPlannedActivity, settlePlannedStays } from "../dist/domain/training/planned-activity.js";
import { planWeek } from "../dist/domain/training/plan-week.js";
import { dayPickEvidence } from "../dist/repo/day-pick.js";
import { getActiveDailySession, prepareDailySession } from "../dist/repo/adaptive-session.js";
import { decideDailySession } from "../dist/repo/daily-decision.js";
import { hardDayTomorrow, hardDaysOfWeek, plannedEveOn } from "../dist/repo/hard-days.js";
import { calendarDayRead, thisWeekPlanDayMap, trainAnywayPlanDay } from "../dist/repo/plan-selection.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import { readAdherenceOutcome, dayTrainingTruth } from "../dist/repo/brain/read-adherence.js";
import { logSetByName } from "../dist/repo/sessions.js";
import { todayStrengthLine } from "../dist/repo/today-strength-line.js";
import { stayTimesSaid, stayTimeWords } from "../dist/domain/training/stay-times.js";
import { tripCoversDay, tripTouchesDay } from "../dist/repo/trip-window.js";
import { plannedActivitiesRouter } from "../dist/routes/planned-activities.js";
import { untrainedSpanEndingYesterday } from "../dist/repo/underfueling.js";
import { activity, resetLiveWeekTables } from "./_liveWeekFixture.js";

const MON = "2031-01-13";
const day = (n) => new Date(Date.parse(`${MON}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const day6 = day(12);
const [NEXT_MON, TUE, WED, THU, FRI] = [7, 8, 9, 10, 11].map(day);

beforeEach(() => resetLiveWeekTables());

const clock = (t, iso) => {
  if (clock.t !== t) t.mock.timers.enable({ apis: ["Date"], now: new Date(`${iso}T15:00:00Z`) });
  else t.mock.timers.setTime(Date.parse(`${iso}T15:00:00Z`));
  clock.t = t;
};

const GROUPS = {
  "Back Squat": "quads", "Leg Extension": "quads", "Standing Calf Raise": "calves",
  "Bench Press": "chest", "Overhead Press": "shoulders", "Lateral Raise": "shoulders",
  "Barbell Row": "back", "Lat Pulldown": "back", "Barbell Curl": "biceps",
  "Incline Press": "chest", "Cable Fly": "chest", "Triceps Pushdown": "triceps",
};
const lifts = Object.keys(GROUPS);
const PLAN = [["Squat", lifts.slice(0, 3)], ["Push", lifts.slice(3, 6)], ["Pull", lifts.slice(6, 9)], ["Upper", lifts.slice(9)]];

/** Lifts Mon, Tue, Thu, Fri and runs Wed unless told otherwise. */
function person(plan = PLAN, lift = [1, 2, 4, 5], runs = [{ dow: 3, kind: "easy" }]) {
  for (const [name, muscle_group] of Object.entries(GROUPS)) repo.upsertExercise({ name, muscle_group, mode: "reps" });
  plan.forEach(([name, names], i) =>
    repo.savePlanDay(i + 1, name, name, names.map((exercise) => ({ exercise, sets: 3, rep_low: 6, rep_high: 8, target_weight: 100 })))
  );
  repo.setProfile({
    age: 37,
    sex: "female",
    primary_discipline: "hybrid",
    endurance_sport: "running",
    training_intent: { priorities: ["strength", "muscle"], endurance_role: "supporting" },
    strength_schedule: { days: lift.map((dow) => ({ dow })), source: "athlete" },
    endurance_schedule: { days: runs, source: "athlete" },
  });
}
const week = (date) => Object.fromEntries([...thisWeekPlanDayMap(date).map].map(([dow, d]) => [dow, d.name]));
const plan = (input, today) => {
  const out = planActivity(input, { today, words: "invented" });
  assert.equal(out.ok, true, out.error);
  return out;
};
const ski = (date) => activity(date, { type: "ski", min: 240, garmin: { type: "resort_skiing_snowboarding_ws", name: "Resort day", aerobic_te: 3.2, load: 160 } });
const lift = (date, number) => {
  const items = repo.getPlan().find((d) => d.day_number === number).items;
  for (const it of items) for (let s = 1; s <= 3; s++) logSetByName({ date, day_number: number, exercise: it.exercise, set_number: s, weight: 100, reps: 7 });
  repo.finishSession(db.prepare("SELECT id FROM sessions WHERE date = ?").get(date).id);
};
const cells = (asOf) => Object.fromEntries(planWeek(asOf).days.map((d) => [d.date, d]));

test("a planned day keeps the heavy leg day off its eve, and no session is lost", (t) => {
  clock(t, MON);
  person([PLAN[1], PLAN[2], PLAN[3], PLAN[0]]);
  assert.equal(week(NEXT_MON)[5], "Squat");
  plan({ sport: "skiing", start_date: day(12) }, MON);
  assert.notEqual(week(NEXT_MON)[5], "Squat");
  assert.deepEqual(Object.values(week(NEXT_MON)).sort(), PLAN.map(([n]) => n).sort());
});

test("a planned Monday protects the Sunday before it and never the one after", (t) => {
  clock(t, MON);
  person(PLAN, [0, 2, 4, 6]);
  plan({ sport: "skiing", start_date: day(14) }, MON);
  const legs = (monday, key) => hardDaysOfWeek(monday).flatMap((d) => d[key]);
  assert.deepEqual(legs(NEXT_MON, "eve"), [0]);
  assert.deepEqual(legs(NEXT_MON, "on"), []);
  assert.deepEqual(legs(day(14), "on"), [1]);
  assert.deepEqual(legs(day(14), "eve"), []);
});

test("three days or more ask two days clear, a single one asks one", (t) => {
  clock(t, MON);
  person();
  plan({ sport: "skiing", start_date: FRI }, MON);
  assert.deepEqual(hardDaysOfWeek(NEXT_MON).map((d) => [d.eve, d.ahead, d.after]), [[[4], [], [6]]]);
  resetLiveWeekTables();
  db.prepare("DELETE FROM planned_activities").run();
  plan({ sport: "skiing", start_date: THU, end_date: day(12) }, MON);
  assert.deepEqual(hardDaysOfWeek(NEXT_MON).map((d) => [d.eve, d.ahead, d.after]), [[[3], [2], [0]]]);
});

test("an easy outing, a stroll, a swim and a loose plan move and take nothing", (t) => {
  clock(t, MON);
  person([PLAN[1], PLAN[2], PLAN[3], PLAN[0]]);
  const before = week(NEXT_MON);
  plan({ sport: "a long ride", start_date: day(12), effort: "easy" }, MON);
  plan({ sport: "a walk", start_date: TUE, minutes: 40 }, MON);
  plan({ sport: "swimming", start_date: NEXT_MON }, MON);
  plan({ shape: "loose", sport: "ride", start_date: NEXT_MON, end_date: day(13), count_min: 1, count_max: 2 }, MON);
  assert.deepEqual(week(NEXT_MON), before);
  assert.equal(calendarDayRead(TUE).kind, "lift");
});

test("a season said as one long span stops shaping the days after two weeks", (t) => {
  clock(t, MON);
  person();
  plan({ sport: "skiing", start_date: day(1), end_date: day(40) }, MON);
  assert.equal(calendarDayRead(day(14)).kind, "rest");
  assert.equal(calendarDayRead(day(15)).kind, "lift");
});

test("someone with no lifting week still gets the day to themselves", (t) => {
  clock(t, MON);
  person();
  repo.setProfile({ strength_schedule: null });
  plan({ sport: "skiing", start_date: MON }, MON);
  assert.equal(repo.selectAdaptivePlanDay(MON).day_number, null);
  assert.equal(todayStrengthLine(MON).text, "Ski day");
});

test("a certain day is theirs: named, nothing asked, nothing missed, and train-anyway keeps the session", (t) => {
  clock(t, MON);
  person();
  const said = plan({ sport: "skiing", start_date: TUE, end_date: THU, stay: { from: NEXT_MON, to: FRI, place: "Pine Hollow" } }, MON).sentence;
  assert.match(said, /aren't owed/);
  assert.match(said, /Heavy legs sit best by Sat/);
  assert.equal(violatesReadingGrammar(said), null, said);
  clock(t, WED);
  assert.deepEqual(Object.keys(week(WED)).sort(), ["1", "5"]);
  assert.equal(todayStrengthLine(TUE).day_number, null);
  const laid = cells(WED);
  assert.equal(laid[TUE].missed, false);
  assert.equal(laid[THU].cross.label, "Ski", "named even inside its own trip");
  assert.equal(laid[THU].plan_day, null);
  assert.equal(planWeek(WED).progress.lift_days_planned, 2);
  clock(t, THU);
  assert.equal(todayStrengthLine(THU).text, "Ski day");
  assert.ok(trainAnywayPlanDay(THU));
  const read = repo.dayRead(THU);
  assert.match(read.why, /ski day/i);
  assert.doesNotMatch(read.why, /rest/i);
});

test("a card already made for today follows the plan, and one begun does not", (t) => {
  clock(t, MON);
  person();
  prepareDailySession({ date: MON, source: "adaptive_plan" });
  assert.ok(getActiveDailySession(MON)?.items?.length);
  const made = plan({ sport: "skiing", start_date: MON }, MON);
  assert.equal(getActiveDailySession(MON), null);
  assert.equal(todayStrengthLine(MON).text, "Ski day");
  undo(made.decision_id);
  prepareDailySession({ date: MON, source: "adaptive_plan" });
  logSetByName({ date: MON, exercise: "Back Squat", set_number: 1, weight: 100, reps: 7 });
  plan({ sport: "skiing", start_date: MON }, MON);
  assert.ok(getActiveDailySession(MON)?.items?.length);
});

test("skiing on a planned day is the day going to plan; days nobody saw are not credited as rest", (t) => {
  clock(t, MON);
  person();
  plan({ sport: "skiing", start_date: TUE, end_date: THU }, MON);
  clock(t, FRI);
  assert.equal(untrainedSpanEndingYesterday(FRI), 0);
  ski(TUE);
  assert.equal(readAdherenceOutcome("rest", dayTrainingTruth(TUE)), "followed");
  lift(WED, 2);
  ski(WED);
  assert.equal(readAdherenceOutcome("rest", dayTrainingTruth(WED)), "diverged", "the lift on top was not the plan");
});

test("an order they asked for after planning the day stands", (t) => {
  clock(t, MON);
  person([PLAN[1], PLAN[2], PLAN[3], PLAN[0]]);
  plan({ sport: "skiing", start_date: day(12) }, MON);
  const since = hardDaysOfWeek(NEXT_MON)[0].since;
  assert.equal(since, MON);
});

test("the calendar shows it: a band, the day's page and the far day, certain or not", (t) => {
  clock(t, MON);
  person();
  const { planned } = plan({ sport: "skiing", start_date: TUE, end_date: THU, maybe: true, maybe_reason: "snow" }, MON);
  const next = () => weekRead(MON).next_week;
  const band = () => next().spans.filter((s) => s.kind === "activity").map((s) => [s.label, s.start_date, s.end_date, s.activity.firm]);
  assert.deepEqual(band(), [["Ski, if there's snow", TUE, THU, false]]);
  assert.ok(next().days[1].lift, "the lift stays on the day");
  const day = (date) => dayDetail(date, { today: MON });
  assert.match(day(TUE).headline, /^Ski day if there's snow\. If not, /);
  assert.ok(day(TUE).lift);
  assert.equal(day(TUE).planned.id, planned.id);
  changePlannedActivity({ id: planned.id }, { maybe: false }, { today: MON });
  assert.deepEqual(band().map((b) => b[3]), [true]);
  assert.equal(day(TUE).headline, "Ski day.");
  assert.equal(day(TUE).lift, null);
  assert.equal(dayRecord(TUE, { today: MON }).line, "Ski day.");
  const read = readPlannedActivity(planned.id, MON);
  assert.match(read.effects.during, /No lift is asked for/);
  assert.equal(readPlannedActivity(999, MON), null);
  // A certain single day is its own column; one sharing its day keeps a band to be seen by.
  plan({ sport: "skiing", start_date: day6 }, MON);
  plan({ sport: "a ride", start_date: NEXT_MON, effort: "easy" }, MON);
  assert.deepEqual(band().map((b) => b[1]), [NEXT_MON, TUE]);
});

// ── one stay, from the booking to the drive home ─────────────────────────────────
// Four nights, Monday afternoon to Friday morning. Lifting is Monday, Tuesday, Thursday and
// Friday, a run on Wednesday. Skiing on the three days between, if there is snow.

const STAY = {
  sport: "skiing", start_date: TUE, end_date: THU, maybe: true, maybe_reason: "snow",
  stay: { from: NEXT_MON, to: FRI, place: "Pine Hollow", equipment: "no gym" },
};
const never = () => ({ week: week(NEXT_MON), after: week(day(14)), pick: dayPickEvidence(NEXT_MON) });
const trips = () => db.prepare(`SELECT start_date, end_date FROM context_events WHERE kind = 'trip' AND archived = 0`).all().map((r) => [r.start_date, r.end_date]);
const undo = (id) => {
  const out = revertDecision(id, {});
  assert.ok(out?.ok !== false, JSON.stringify(out));
};

function booked(t) {
  clock(t, MON);
  person();
  const without = never();
  assert.equal(without.week[1], "Squat", "the leg day falls on the eve");
  const made = plan(STAY, MON);
  return { without, made, id: made.planned.id };
}

test("the stay, at booking: only the order at home moves, and Undo gives it all back", (t) => {
  const { without, made } = booked(t);
  const now = week(NEXT_MON);
  assert.deepEqual([now[2], now[4]], [without.week[2], without.week[4]], "the possible ski days keep their lifts");
  assert.deepEqual([now[1], now[5]], [without.week[5], "Squat"], "legs trade with the other day at home");
  assert.deepEqual(week(day(14)), without.after, "and the week after is the week it was");
  assert.deepEqual(trips(), []);
  assert.match(made.sentence, /if there's snow/);
  const ahead = planWeek(NEXT_MON).days;
  assert.equal(ahead[1].planned.line, `Ski day if there's snow. If not, ${without.week[2]}.`);
  assert.equal(ahead[1].planned.firm, false);
  assert.equal(ahead[1].plan_day.name, without.week[2]);
  undo(made.decision_id);
  assert.deepEqual(never(), without);
});

test("the stay, the day before: nothing trimmed, no trip version, no heavier look at the legs", (t) => {
  const { made } = booked(t);
  clock(t, NEXT_MON);
  assert.equal(hardDayTomorrow(NEXT_MON, "legs"), null, "a maybe eases nothing");
  assert.equal(plannedEveOn(NEXT_MON).length, 1);
  assert.equal(routeTripVersions({ date: NEXT_MON }).status, "none");
  const { snapshot, envelope } = decideDailySession(NEXT_MON);
  assert.equal(snapshot.stress_budget?.cross_training, undefined);
  assert.equal(snapshot.planned_legs_tomorrow, true);
  assert.equal(envelope.planned_legs_tomorrow, true);
  const sure = changePlannedActivity({ id: made.planned.id }, { maybe: false }, { today: NEXT_MON });
  assert.equal(sure.planned.since, MON, "it's on keeps the day it was planned");
  assert.equal(hardDayTomorrow(NEXT_MON, "legs").noun, "ski day");
  assert.deepEqual(trips(), [[NEXT_MON, FRI]]);
  undo(sure.decision_id);
  assert.equal(hardDayTomorrow(NEXT_MON, "legs"), null);
  assert.deepEqual(trips(), []);
});

test("the stay, beside another trip: touching one it still gets its own; inside one it says so", (t) => {
  clock(t, MON);
  person();
  const beside = repo.addContextEvent({ kind: "trip", title: "Lisbon", start_date: FRI, end_date: day(15) });
  const on = (id) => changePlannedActivity({ id }, { maybe: false }, { today: MON });
  const first = plan(STAY, MON).planned.id;
  const firm = on(first);
  assert.deepEqual(trips().sort(), [[NEXT_MON, FRI], [FRI, day(15)]]);
  assert.ok(firm.planned.trip_event_id);
  assert.match(firm.sentence, /^It's on: .*aren't owed/, "what it does to the week is said when it becomes certain");
  assert.doesNotMatch(firm.sentence, /no second one/);
  undo(firm.decision_id);
  cancelPlannedActivity({ id: first }, null, { today: MON });
  repo.updateContextEvent(beside.id, { start_date: NEXT_MON });
  const held = on(plan(STAY, MON).planned.id);
  assert.equal(held.planned.trip_event_id, null);
  assert.match(held.sentence, /already inside your trip "Lisbon"/);
  assert.equal(trips().length, 1);
});

test("a date near enough to be the only one is said with no year", (t) => {
  clock(t, "2030-12-23");
  person();
  const said = plan({ sport: "skiing", start_date: "2031-01-12" }, "2030-12-23").sentence;
  assert.match(said, /Sun, Jan 12\./);
  assert.doesNotMatch(said, /20\d\d/);
  assert.match(plan({ sport: "hiking", start_date: "2030-12-30", end_date: "2031-01-04" }, "2030-12-23").sentence, /Dec 30 – Jan 4/);
  assert.match(plan({ sport: "climbing", start_date: "2031-12-20" }, "2030-12-23").sentence, /2031/);
});

test("the stay, a ski day with nothing logged: the lift is there, and never missed", (t) => {
  booked(t);
  clock(t, WED);
  assert.equal(calendarDayRead(TUE).kind, "lift");
  assert.equal(cells(WED)[TUE].missed, false);
  assert.equal(cells(WED)[THU].planned.firm, false);
  clock(t, day(14));
  assert.deepEqual(hardDaysOfWeek(NEXT_MON)[0].after, [], "no after-effect of a day nobody confirmed");
});

test("the stay, a ski day logged: certain for the rest of it", (t) => {
  booked(t);
  clock(t, TUE);
  const line = todayStrengthLine(TUE);
  assert.equal(line.role, "strength");
  assert.equal(line.maybe.text, `Ski day if there's snow. If not, ${line.title}.`);
  ski(TUE);
  settlePlannedStays(TUE);
  assert.deepEqual(trips(), [[NEXT_MON, FRI]]);
  clock(t, THU);
  assert.equal(calendarDayRead(THU).kind, "rest");
  assert.equal(todayStrengthLine(THU).text, "Ski day");
  assert.equal(cells(THU)[TUE].activity.family, "ski");
  assert.equal(week(FRI)[5], "Squat", "the day at home is still there");
});

test("the stay, on a possible ski day: the morning read is the one it would have been", (t) => {
  const { id } = booked(t);
  clock(t, TUE);
  const pick = ({ kind, decision, focus, headline, why }) => ({ kind, rule: decision?.rule_code, focus, headline, why });
  const read = pick(repo.dayRead(TUE));
  cancelPlannedActivity({ id }, null, { today: TUE });
  assert.deepEqual(read, pick(repo.dayRead(TUE)));
  assert.equal(todayStrengthLine(TUE).maybe, undefined);
});

test("the stay, called off before it: every day reads as if it had never been planned", (t) => {
  const { without, id } = booked(t);
  const planned = never();
  const off = cancelPlannedActivity({ id }, null, { today: day(2) });
  assert.deepEqual(never(), without);
  assert.equal(cells(MON)[MON].planned, undefined);
  undo(off.decision_id);
  assert.deepEqual(never(), planned);
});

test("the stay, called off after the first ski day: the days lived stand, the rest come back", (t) => {
  const { without, id } = booked(t);
  clock(t, TUE);
  ski(TUE);
  settlePlannedStays(TUE);
  clock(t, WED);
  const off = cancelPlannedActivity({ id }, null, { today: WED });
  assert.deepEqual(trips(), [[NEXT_MON, TUE]], "the trip ends on the last day lived");
  const now = week(WED);
  assert.equal(now[2], undefined, "Tuesday was the mountain's");
  assert.equal(now[4], without.week[4], "Thursday is its lift again");
  assert.equal(calendarDayRead(THU).kind, "lift");
  assert.equal(calendarDayRead(WED).kind, "run");
  assert.deepEqual(week(day(14)), without.after);
  undo(off.decision_id);
  assert.deepEqual(trips(), [[NEXT_MON, FRI]]);
  assert.equal(calendarDayRead(THU).kind, "rest");
});

test("the stay, with a session logged under the traded order: nothing the week held is dropped", (t) => {
  const { id } = booked(t);
  clock(t, NEXT_MON);
  const first = week(NEXT_MON)[1];
  lift(NEXT_MON, PLAN.findIndex(([n]) => n === first) + 1);
  cancelPlannedActivity({ id }, null, { today: NEXT_MON });
  assert.deepEqual(Object.values(week(TUE)).sort(), PLAN.map(([n]) => n).sort());
  assert.equal(week(TUE)[1], first);
});

// ── the week of the stay, certain, to its Friday ──────────────────────────────────
// Lifting Monday to Friday; most Saturdays they ski anyway, which is a habit and not a plan.

const HINGE = ["Deadlift", "Romanian Deadlift", "Leg Curl"];
const FIVE = [PLAN[0], PLAN[2], PLAN[3], ["Deadlift", HINGE], PLAN[1]];
const SAT_SKI = [{ dow: 6, sport: "ski", optional: true }];
const NIGHTS = "Skiing next week, arriving Sunday late afternoon and leaving Thursday morning.";
const FIRM_STAY = { sport: "skiing", stay: { from: day(6), to: THU, place: "Pine Hollow", equipment: "no gym" } };

function fiveDays(t, order = FIVE, cross = SAT_SKI) {
  clock(t, MON);
  for (const name of HINGE) repo.upsertExercise({ name, muscle_group: "hamstrings", mode: "reps" });
  person(order, [1, 2, 3, 4, 5], [{ dow: 3, kind: "easy" }]);
  repo.setProfile({ endurance_schedule: { days: [{ dow: 3, kind: "easy" }], cross_training: cross, source: "athlete" } });
}
const eased = (date) => {
  const { snapshot, envelope } = decideDailySession(date);
  return { from: snapshot.stress_budget ?? null, reduced: envelope.stress?.reduced ?? [], excluded: envelope.stress?.excluded ?? [], volume: envelope.caps?.volume };
};

test("the week of the stay: the first lift back is not the heavy leg day, and neither day is trimmed", (t) => {
  fiveDays(t);
  assert.deepEqual([week(NEXT_MON)[4], week(NEXT_MON)[5]], ["Deadlift", "Push"]);
  const made = planActivity(FIRM_STAY, { today: MON, words: NIGHTS });
  assert.deepEqual([made.planned.start_date, made.planned.end_date], [NEXT_MON, WED]);
  assert.match(made.sentence, /leave Thu, Jan 23 in the morning/);
  assert.match(made.sentence, /you still have Push on Thu, Jan 23 and Deadlift on Fri, Jan 24\./, "the receipt reads the week as it is laid");
  assert.deepEqual(trips(), [[day(6), WED]], "a day they are home by noon is not a day away");
  for (const date of [NEXT_MON, TUE, WED]) { clock(t, date); ski(date); assert.equal(todayStrengthLine(date).text, "Ski day"); }
  assert.equal(routeTripVersions({ date: WED }).status, "none", "and gets no trip version");
  clock(t, THU);
  assert.deepEqual(week(THU), { 4: "Push", 5: "Deadlift" });
  assert.equal(todayStrengthLine(THU).title, "Push");
  assert.equal(cells(THU)[THU].travel, null);
  assert.deepEqual(eased(THU), { from: null, reduced: [], excluded: [], volume: "normal" });
  lift(THU, 5);
  clock(t, FRI);
  assert.equal(todayStrengthLine(FRI).title, "Deadlift");
  assert.equal(hardDayTomorrow(FRI, "legs"), null, "the usual Saturday eases nothing after three days out");
  assert.deepEqual(eased(FRI), { from: null, reduced: [], excluded: [], volume: "normal" });
  lift(FRI, 4);
  assert.deepEqual(week(FRI), { 4: "Push", 5: "Deadlift" });
});

test("the week of the stay: only a morning that was said makes the leaving day a day at home", (t) => {
  fiveDays(t);
  const ends = (words) => {
    const made = planActivity(FIRM_STAY, { today: MON, words });
    const [[, end]] = trips();
    undo(made.decision_id);
    return end;
  };
  assert.equal(ends("Skiing next week, leaving Thursday at 11am."), WED);
  assert.equal(ends("Skiing next week, leaving Thursday afternoon."), THU);
  assert.equal(ends("Skiing next week."), THU);
  // Said later, it ends the trip a day sooner; that morning still explains a tired check-in.
  const made = planActivity(FIRM_STAY, { today: MON, words: "Skiing next week." });
  changePlannedActivity({ id: made.planned.id }, { stay: { leaves: "morning" } }, { today: MON, words: "We head home first thing." });
  assert.deepEqual(trips(), [[day(6), WED]]);
  assert.deepEqual([WED, THU, FRI].map(tripCoversDay), [true, false, false]);
  assert.deepEqual([WED, THU, FRI].map(tripTouchesDay), [true, true, false]);
});

test("the day after: one day out, or a maybe, moves no leg day off it; two that are sure do", (t) => {
  const after = (input) => {
    fiveDays(t);
    const made = planActivity({ sport: "skiing", end_date: WED, ...input }, { today: MON, words: "invented" });
    const laid = [week(NEXT_MON)[4], week(NEXT_MON)[5]];
    undo(made.decision_id);
    return laid;
  };
  assert.deepEqual(after({ start_date: TUE }), ["Push", "Deadlift"]);
  assert.deepEqual(after({ start_date: TUE, maybe: true }), ["Deadlift", "Push"]);
  assert.deepEqual(after({ start_date: WED }), ["Deadlift", "Push"], "the usual Saturday outranks one day");
});

test("a maybe never undoes a trade made for a usual day, nor eases any lift", (t) => {
  // Every phase of the week's order, and the possible days on every stretch of it.
  const gained = [];
  const read = (dates) => dates.map((date) => { clock(t, date); return eased(date); });
  const dates = Array.from({ length: 8 }, (_, i) => day(4 + i));
  for (let phase = 0; phase < FIVE.length; phase++) {
    const order = [...FIVE.slice(phase), ...FIVE.slice(0, phase)];
    fiveDays(t, order);
    const without = read(dates);
    for (const [from, to] of [[NEXT_MON, WED], [TUE, THU], [THU, FRI], [day(12), day(13)]]) {
      clock(t, MON);
      const made = planActivity({ sport: "skiing", start_date: from, end_date: to, maybe: true, maybe_reason: "snow" }, { today: MON, words: "invented" });
      read(dates).forEach((now, i) => {
        const more = [...now.reduced, ...now.excluded].filter((g) => ![...without[i].reduced, ...without[i].excluded].includes(g));
        if (more.length || (now.from && !without[i].from)) gained.push([phase, from, to, dates[i], more, now.from]);
      });
      clock(t, MON);
      undo(made.decision_id);
    }
  }
  assert.deepEqual(gained, []);
});

test("a run on a day they are out: the outing leads, and the run is a clause of it", (t) => {
  fiveDays(t);
  plan({ ...FIRM_STAY }, MON);
  const clause = "The easy run is there if you want it.";
  clock(t, WED);
  assert.equal(calendarDayRead(WED).kind, "rest");
  assert.equal(todayStrengthLine(WED).text, "Ski day");
  const read = repo.dayRead(WED);
  assert.match(read.why, /ski day/i);
  assert.ok(read.why.endsWith(clause), read.why);
  assert.doesNotMatch(read.why, /today's work|nothing else/i);
  assert.equal(violatesReadingGrammar(read.why), null);
  const chip = weekRead(WED).days[2];
  assert.deepEqual([chip.words, chip.run, chip.cross.label], [`Ski. ${clause}`, null, "Ski"]);
  const page = dayDetail(WED, { today: WED });
  assert.deepEqual([page.headline, page.focus, page.why], [`Ski day. ${clause}`, "Ski", null]);
  assert.ok(page.run, "and it can still be opened");
  assert.equal(dayRecord(WED, { today: WED }).line, `Ski day. ${clause}`);
  assert.doesNotMatch(planWeek(WED).progress.line ?? "", /easy run/i, "never listed as owed");
  clock(t, THU);
  assert.equal(cells(THU)[WED].missed, false);
});

test("a log that arrives after they are home still settles the stay", (t) => {
  const late = (lifted) => {
    resetLiveWeekTables();
    db.prepare("DELETE FROM planned_activities").run();
    const { id } = booked(t);
    if (lifted) { clock(t, WED); lift(WED, 2); }
    clock(t, day(13));
    assert.equal(settlePlannedStays(day(13)), 0, "nothing says it happened yet");
    ski(TUE);
    const settled = settlePlannedStays(day(13));
    assert.equal(readPlannedActivity(id, day(13)).planned.firm, true);
    assert.equal(settlePlannedStays(day(13)), 0);
    return [settled, trips()];
  };
  assert.deepEqual(late(false), [1, [[NEXT_MON, FRI]]]);
  assert.deepEqual(late(true), [0, []], "a lift logged in those days was not one done away");
});

test("the HTTP door takes a yes or a no, and a date, or says what is wrong", async () => {
  const app = express();
  app.use(express.json(), plannedActivitiesRouter);
  const server = app.listen(0);
  try {
    const call = async (method, path, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/planned-activities${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return [res.status, await res.json()];
    };
    const good = { sport: "skiing", start_date: "2099-01-20", maybe: true };
    for (const bad of [{ maybe: "false" }, { away: 1 }, { start_date: "Jan 20" }, { count_max: "3" }, { sport: ["ski"] }, { stay: "yes" }, { stay: { from: 3 } }, { words: 4 }]) {
      const [status, out] = await call("POST", "", { ...good, ...bad });
      assert.equal(status, 400, JSON.stringify(bad));
      assert.equal(out.ok, false);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM planned_activities").get().n, 0);
    const [, made] = await call("POST", "", good);
    assert.equal(made.planned.maybe, true);
    assert.equal((await call("PATCH", `/${made.planned.id}`, { maybe: "false" }))[0], 400);
    assert.equal((await call("POST", `/${made.planned.id}/cancel`, { date: "the 20th" }))[0], 400, "an unread date never calls it all off");
    assert.equal((await call("PATCH", `/${made.planned.id}`, { maybe: false }))[1].planned.maybe, false);
  } finally {
    server.close();
  }
});

test("a leaving time is the way home only on the last day, or where they say so", () => {
  // Saturday to Wednesday.
  const said = (words, modelled = {}) => {
    const { arrives, leaves } = stayTimesSaid(words, { start: "2031-01-18", end: "2031-01-22" }, modelled);
    return [arrives, leaves];
  };
  for (const [words, want] of [
    ["We leave Saturday morning for the mountains, skiing Sunday to Tuesday, back Wednesday night. No gym there.", [null, "evening"]],
    ["We leave Saturday morning and come back Wednesday.", [null, null]],
    ["Leaving home Saturday at 6am, skiing Sunday to Tuesday, driving back Wednesday evening.", [null, "evening"]],
    ["Leaving home Saturday at 6am.", [null, null]],
    ["Flight leaves at 7am Saturday, we get in around noon and fly home Wednesday night.", ["noon", "evening"]],
    ["Flight leaves at 7am Saturday.", [null, null]],
    ["I'm leaving work early Saturday morning to drive up; we're there until Wednesday evening", [null, "evening"]],
    ["Arriving Saturday late afternoon, leaving Wednesday morning, skiing in between.", ["afternoon", "morning"]],
    ["We get there at 9pm and leave Wednesday by 11:30 am.", ["21:00", "11:30"]],
    ["We check in Saturday, check out Wednesday at 10am.", [null, "10:00"]],
    ["Check-out is at 10am.", [null, "10:00"]],
    ["We leave the hotel in the morning.", [null, "morning"]],
    ["Leaving Wednesday morning? Not sure, maybe the evening.", [null, null]],
    ["Leaving Wednesday in the morning or the afternoon.", [null, null]],
    ["Leaving around noon.", [null, null]],
    ["Skiing next week.", [null, null]],
  ])
    assert.deepEqual(said(words), want, words);
  // The model's reading fills in only what the words leave open.
  assert.deepEqual(said("Skiing next week.", { leaves: "morning", arrives: "whenever" }), [null, "morning"]);
  assert.deepEqual(said("Leaving around noon.", { leaves: "noon" }), [null, "noon"]);
  assert.deepEqual(said("Leaving around noon.", { leaves: "morning" }), [null, null]);
  assert.deepEqual(said("We leave Saturday morning, back Wednesday.", { leaves: "morning" }), [null, null]);
  assert.deepEqual(["16:00", "00:30", "12:00", "11:05", "noon", "evening", null].map(stayTimeWords), [" at 4 PM", " at 12:30 AM", " at 12 PM", " at 11:05 AM", " around noon", " in the evening", ""]);
});

test("a race three days on keeps the heavy leg day where it is", (t) => {
  fiveDays(t);
  const firm = () => {
    const made = planActivity(FIRM_STAY, { today: MON, words: NIGHTS });
    const laid = [week(NEXT_MON)[4], week(NEXT_MON)[5]];
    undo(made.decision_id);
    return [laid, made.sentence];
  };
  const race = (date) => repo.setProfile({ endurance_goal: { mode: "race", event: "Harbour 10K", distance_km: 10, date } });
  assert.deepEqual(firm()[0], ["Push", "Deadlift"]);
  race(day(13)); // that Sunday
  const [laid, sentence] = firm();
  assert.deepEqual(laid, ["Deadlift", "Push"]);
  assert.match(sentence, /you still have Deadlift on Thu, Jan 23 and Push on Fri, Jan 24/);
  race(day(16)); // the Wednesday after: Friday is clear of it
  assert.deepEqual(firm()[0], ["Push", "Deadlift"]);
});
