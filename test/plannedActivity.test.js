// plannedActivity.test.js — what they plan to do besides the plan: stored as said, its sport
// and status read off the log every time, and the stay around it kept off their week until
// it is certain (src/repo/planned-activity.ts, src/domain/training/planned-activity.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { db, repo } from "./_seed.js";
import { cancelPlannedActivity, changePlannedActivity, planActivity, settlePlannedStays } from "../dist/domain/training/planned-activity.js";
import { revertDecision } from "../dist/domain/brain/autonomy-service.js";
import { equipmentOn } from "../dist/repo/equipment.js";
import { getPlannedActivity, plannedActivities, plannedActivitiesForCoach, plannedFamily, plannedName } from "../dist/repo/planned-activity.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { tripEventOn } from "../dist/repo/travel-days.js";

const TODAY = localDateISO();
const at = (n) => addDaysISO(TODAY, n);
const plan = (input, words = null, today = TODAY) => {
  const out = planActivity(input, { words, today, source: "chat" });
  assert.equal(out.ok, true, out.error);
  return out;
};
const status = (id, today) => getPlannedActivity(id, today).status;
const log = (date, type, raw = null) =>
  db.prepare(`INSERT INTO activities (date, type, raw_text, duration_min, source) VALUES (?, ?, ?, 120, 'manual')`).run(date, type, raw);
const weigh = (date) => db.prepare(`INSERT INTO bodyweight_log (date, weight_lb) VALUES (?, 170)`).run(date);
const trips = () => db.prepare(`SELECT * FROM context_events WHERE kind = 'trip' AND archived = 0`).all();

test("a day, a span and a loose intent keep what was said", () => {
  const day = plan({ sport: "a long ride", start_date: at(3), minutes: 180, effort: "easy" }).planned;
  assert.deepEqual([day.shape, day.minutes, day.effort, day.end_date], ["day", 180, "easy", at(3)]);
  const span = plan({ sport: "skiing", title: "Ski week with the family", start_date: at(20), end_date: at(24), count_min: 3, count_max: 5 }).planned;
  assert.deepEqual([span.shape, span.count_min, span.count_max, span.label], ["span", 3, 5, "Ski week with the family"]);
  const loose = plan({ shape: "loose", sport: "hike", start_date: at(0), end_date: at(6), count_min: 1, count_max: 2, prefer: "weekend" }).planned;
  assert.deepEqual([loose.shape, loose.prefer, loose.label], ["loose", "weekend", "A hike or two"]);
  assert.deepEqual(plannedActivities(TODAY, at(30)).map((p) => p.id), [loose.id, day.id, span.id]);
});

test("the sport is read off their word, never stored, and an unknown one keeps its name", () => {
  for (const [sport, family] of [["skiing", "ski"], ["mountain biking", "ride"], ["bouldering", "climb"], ["snowboarding", "snow"]])
    assert.equal(plannedFamily({ sport }), family, sport);
  const own = plan({ sport: "canyoning", start_date: at(2), effort: "hard", region: "legs" }).planned;
  assert.equal(own.label, "Canyoning day");
  assert.equal(own.region, "legs");
  assert.equal(plannedName({ sport: "hiking", shape: "day", start_date: at(1), end_date: at(1) }), "Hike day");
});

test("a day named without its year is the next one to come; a day just gone is not a plan", () => {
  const dec = "2031-12-10";
  assert.equal(plan({ sport: "skiing", start_date: "2031-02-15", end_date: "2031-02-19" }, null, dec).planned.start_date, "2032-02-15");
  const gone = planActivity({ sport: "skiing", start_date: "2031-12-08" }, { today: dec });
  assert.equal(gone.ok, false);
  assert.match(gone.error, /already passed/);
  const across = plan({ sport: "climbing", start_date: "2031-12-30", end_date: "2032-01-02" }, null, dec);
  assert.match(across.sentence, /Dec 30, 2031 – Jan 2, 2032/);
  assert.equal(plannedActivities("2032-01-01", "2032-01-07", dec).length, 1);
  assert.equal(plannedActivities("2031-12-24", "2031-12-30", dec).length, 1);
});

test("status: ahead, under way, done, and unknown when nothing says either way", () => {
  const one = plan({ sport: "skiing", start_date: at(2) }).planned.id;
  assert.equal(status(one, TODAY), "ahead");
  assert.equal(status(one, at(2)), "on");
  assert.equal(status(one, at(3)), "on", "passed, and nobody saw the day");
  log(at(2), "resort_skiing_snowboarding_ws");
  log(at(2), "resort_skiing_snowboarding_ws");
  assert.equal(status(one, at(2)), "done");
  assert.deepEqual(getPlannedActivity(one, at(3)).logged_dates, [at(2)], "two recordings are one day");
});

test("status: a board settles a ski day, a hard ride settles it differently, a stroll and a lift do not", () => {
  const ids = [2, 6, 10, 14].map((n) => plan({ sport: "skiing", start_date: at(n) }).planned.id);
  log(at(2), "snowboarding");
  log(at(6), "mountain_biking");
  log(at(10), "walking");
  log(at(14), "strength_training");
  assert.equal(status(ids[0], at(3)), "done");
  assert.equal(status(ids[1], at(7)), "done");
  assert.deepEqual(getPlannedActivity(ids[1], at(7)).logged_dates, []);
  assert.equal(status(ids[2], at(11)), "quiet");
  assert.equal(status(ids[3], at(15)), "quiet");
});

test("status: a day done within two days moved; three days off is another outing", () => {
  const near = plan({ sport: "skiing", start_date: at(3) }).planned.id;
  const far = plan({ sport: "climbing", start_date: at(3) }).planned.id;
  log(at(4), "skiing");
  log(at(6), "climbing");
  weigh(at(3));
  assert.equal(status(near, at(7)), "moved");
  assert.equal(status(far, at(7)), "quiet");
});

test("status: quiet needs the day to have been seen", () => {
  const id = plan({ sport: "skiing", start_date: at(1), end_date: at(2) }).planned.id;
  weigh(at(1));
  assert.equal(status(id, at(4)), "on");
  weigh(at(2));
  assert.equal(status(id, at(4)), "quiet");
});

test("status: a loose intent is done by its outings, a span by one day of it", () => {
  const loose = plan({ shape: "loose", sport: "ride", start_date: at(0), end_date: at(6), count_min: 2, count_max: 3 }).planned.id;
  log(at(1), "cycling");
  assert.equal(status(loose, at(2)), "on");
  log(at(3), "cycling");
  assert.equal(status(loose, at(3)), "done");
  const span = plan({ sport: "skiing", start_date: at(1), end_date: at(4) }).planned.id;
  log(at(2), "skiing");
  assert.equal(status(span, at(2)), "on");
  assert.equal(status(span, at(5)), "done");
});

test("said twice is one plan; a day inside a longer stretch adds nothing; another sport is its own", () => {
  const first = plan({ sport: "skiing", start_date: at(10), end_date: at(14) });
  const again = plan({ sport: "ski", start_date: at(10), end_date: at(13), effort: "hard" });
  assert.equal(again.planned.id, first.planned.id);
  assert.equal(again.outcome, "changed");
  const inside = plan({ sport: "skiing", start_date: at(11) });
  assert.equal(inside.outcome, "inside");
  assert.equal(inside.decision_id, null);
  assert.match(inside.sentence, /already inside your ski days/);
  assert.equal(plan({ sport: "climbing", start_date: at(11) }).outcome, "planned");
  assert.equal(plannedActivities(TODAY, at(30)).length, 2);
});

test("a move keeps the length; one day off shortens an end and lowers the count in the middle", () => {
  const id = plan({ sport: "skiing", start_date: at(10), end_date: at(14) }).planned.id;
  assert.deepEqual(["start_date", "end_date"].map((k) => changePlannedActivity({ sport: "ski" }, { start_date: at(17) }, { today: TODAY }).planned[k]), [at(17), at(21)]);
  const end = cancelPlannedActivity({ id }, at(21), { today: TODAY }).planned;
  assert.deepEqual([end.start_date, end.end_date, end.count_max], [at(17), at(20), null]);
  const middle = cancelPlannedActivity({ id }, at(18), { today: TODAY }).planned;
  assert.deepEqual([middle.start_date, middle.end_date, middle.count_max], [at(17), at(20), 3]);
  assert.equal(cancelPlannedActivity({ id }, at(25), { today: TODAY }).ok, false);
});

test("which one: the nearest ahead; two on one day are asked about once", () => {
  plan({ sport: "skiing", start_date: at(20) });
  const near = plan({ sport: "skiing", start_date: at(5) }).planned.id;
  assert.equal(cancelPlannedActivity({ sport: "ski" }, null, { today: TODAY }).planned.id, near);
  plan({ sport: "climbing", start_date: at(8) });
  plan({ sport: "canyoning", start_date: at(8) });
  const which = cancelPlannedActivity({ date: at(8) }, null, { today: TODAY });
  assert.equal(which.ok, false);
  assert.match(which.error, /Which one do you mean: climb.* or canyoning day\?/i);
  assert.match(cancelPlannedActivity({ sport: "surfing" }, null, { today: TODAY }).error, /don't have any surfing planned/);
});

test("a maybe stay touches nothing until it is on: no trip, no equipment", () => {
  const out = plan(
    { sport: "skiing", maybe: true, maybe_reason: "snow", stay: { from: at(10), to: at(14), equipment: "no gym there, bodyweight only" } },
    "we're booked at the mountain, arriving late afternoon, but it may be called off if there's no snow"
  );
  const p = out.planned;
  assert.deepEqual([p.start_date, p.end_date, p.firm, p.label], [at(11), at(13), false, "Ski, if there's snow"]);
  assert.deepEqual([p.stay.start, p.stay.end], [at(10), at(14)]);
  assert.match(out.sentence, /I took the days between/);
  assert.match(out.sentence, /if there's snow/);
  assert.equal(trips().length, 0);
  assert.notEqual(equipmentOn(at(12)).statement, "none");

  const on = changePlannedActivity({ sport: "ski" }, { maybe: false }, { today: at(3), words: "it's on" });
  assert.equal(on.ok, true, on.error);
  assert.equal(on.planned.since, TODAY, "knowing it is on is not a new date");
  assert.match(on.sentence, /^It's on/);
  const [trip] = trips();
  assert.deepEqual([trip.start_date, trip.end_date], [at(10), at(14)]);
  assert.equal(equipmentOn(at(12)).statement, "none");
  assert.equal(revertDecision(on.decision_id).ok, true);
  assert.equal(trips().length, 0, "a maybe again");
});

test("an outing logged in a maybe stay makes the rest certain", () => {
  const id = plan({ sport: "skiing", maybe: true, maybe_reason: "snow", stay: { from: at(-1), to: at(4) } }).planned.id;
  assert.equal(settlePlannedStays(at(1)), 0);
  log(at(1), "skiing");
  assert.equal(getPlannedActivity(id, at(1)).firm, true);
  assert.equal(settlePlannedStays(at(1)), 1);
  assert.equal(settlePlannedStays(at(1)), 0);
  assert.equal(tripEventOn(at(3)).meta.planned_activity_id, id);
});

test("called off before it starts is as if never said; part way, the days lived stay; Undo brings both back", () => {
  const id = plan({ sport: "skiing", stay: { from: at(2), to: at(6), equipment: "no gym" } }).planned.id;
  assert.equal(trips().length, 1);
  const off = cancelPlannedActivity({ id }, null, { today: TODAY });
  assert.deepEqual(plannedActivities(TODAY, at(30)), []);
  assert.equal(trips().length, 0);
  assert.equal(revertDecision(off.decision_id).ok, true);
  assert.equal(plannedActivities(TODAY, at(30)).length, 1);
  assert.deepEqual([trips()[0].start_date, trips()[0].end_date], [at(2), at(6)]);

  const midway = cancelPlannedActivity({ id }, null, { today: at(4) });
  assert.deepEqual(plannedActivities(at(4), at(30), at(4)), []);
  assert.deepEqual(plannedActivities(at(2), at(30), at(4)).map((p) => [p.start_date, p.end_date]), [[at(3), at(3)]]);
  assert.equal(trips()[0].end_date, at(3), "the trip ends with the last day lived");
  assert.equal(revertDecision(midway.decision_id).ok, true);
  assert.equal(trips()[0].end_date, at(6));
});

test("called off on a day already skied keeps that day", () => {
  const id = plan({ sport: "skiing", start_date: TODAY, end_date: at(3) }).planned.id;
  log(TODAY, "skiing");
  assert.equal(cancelPlannedActivity({ id }, null, { today: TODAY }).planned.cancelled_on, at(1));
  assert.equal(plannedActivities(TODAY, at(5)).length, 1);
});

test("a trip of their own over those days stands, and is never taken away", () => {
  repo.addContextEvent({ kind: "trip", title: "Cabin", start_date: at(9), end_date: at(15) });
  const id = plan({ sport: "skiing", stay: { from: at(10), to: at(14) } }).planned.id;
  assert.equal(getPlannedActivity(id).trip_event_id, null);
  cancelPlannedActivity({ id }, null, { today: TODAY });
  assert.equal(trips().length, 1);
});

test("a race it runs up to is named once and nothing is refused", () => {
  repo.setProfile({ endurance_goal: { mode: "race", event: "Half", date: at(20), distance_km: 21.1 } });
  assert.match(plan({ sport: "skiing", start_date: at(12) }).sentence, /8 days before your race/);
  assert.match(plan({ sport: "climbing", start_date: at(20) }).sentence, /over your race day/);
});

test("the coach sees at most six, eight weeks out, and null when nothing is planned", () => {
  assert.equal(plannedActivitiesForCoach(), null);
  assert.equal(repo.getCoachContext().planned_activities, null);
  for (let i = 0; i < 8; i++) plan({ sport: "skiing", start_date: at(3 + i * 4), maybe: i === 0, maybe_reason: "snow" });
  plan({ sport: "climbing", start_date: at(90) });
  const told = repo.getCoachContext().planned_activities;
  assert.equal(told.length, 6);
  assert.deepEqual([told[0].status, told[0].firm, told[0].may_be_called_off], ["ahead", false, "snow"]);
});
