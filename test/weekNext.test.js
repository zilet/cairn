// The two weeks Horizon draws (GET /api/week: `next_week`, `spans`, `trips`): next week is
// the one read Train's "Next week" and the day pages already use, never a second one; what
// is dated over the days (a trip, an event of theirs) is a label clipped to each week.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { seedDemo } from "../dist/demoSeed.js";
import { weekRead } from "../dist/domain/training/week-read.js";
import { planLookAhead } from "../dist/domain/training/plan-look-ahead.js";
import { dayDetail } from "../dist/domain/training/day-detail.js";
import { runWithBrainSnapshot } from "../dist/brain/snapshot.js";
import { datedSpansIn, tripsAhead } from "../dist/repo/travel-days.js";

import { runQueuedChatTurn } from "../dist/chatTurns.js";
import { weekSpans } from "../dist/domain/training/week-spans.js";
import { activeContextEffect, contextEventReadsAsIllness } from "../dist/repo/context-effect.js";

const ISO = /\b\d{4}-\d{2}-\d{2}\b/;

function clear() {
  db.prepare("DELETE FROM context_events").run();
}

// Tuesday 2026-09-22: this week Sep 21 – 27, next week Sep 28 – Oct 4.
function seed(t, now = "2026-09-22T12:00:00") {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  seedDemo();
  clear();
}

const event = (over) => repo.addContextEvent({ kind: "trip", title: "Work trip", ...over });
const cut = (s) => [s.kind, s.label, s.start_date, s.end_date];

test("next week is one read: Horizon, Train and the day page agree on every day", (t) => {
  seed(t);
  repo.setProfile({
    endurance_goal: {
      mode: "race",
      event: "Riverside Half",
      date: "2026-10-18",
      distance_km: 21.1,
      target: "sub-1:45",
    },
  });
  event({ start_date: "2026-10-01", end_date: "2026-10-02" });
  const next = weekRead().next_week;
  const train = planLookAhead().weeks[1];
  assert.equal(next.week_start, "2026-09-28");
  assert.equal(next.week_end, "2026-10-04");
  assert.equal(next.days.length, 7);
  assert.deepEqual(
    next.days.map((d) => d.date),
    train.days.map((d) => d.date)
  );
  let lifts = 0;
  let runs = 0;
  next.days.forEach((chip, i) => {
    const row = train.days[i];
    const page = dayDetail(chip.date);
    const run = chip.run && !chip.run.rested && !chip.run.covered ? chip.run : null;
    lifts += chip.lift ? 1 : 0;
    runs += run ? 1 : 0;
    assert.equal(chip.lift?.title ?? null, row.lift?.title ?? null, `${chip.date} lift, Train`);
    assert.equal(chip.lift?.title ?? null, page.lift?.title ?? null, `${chip.date} lift, day page`);
    assert.equal(!!run, !!row.run, `${chip.date} run, Train`);
    assert.equal(!!run, !!page.run, `${chip.date} run, day page`);
    assert.equal(run?.km ?? null, row.run?.km ?? null, `${chip.date} km, Train`);
    assert.equal(run?.km ?? null, page.run?.km ?? null, `${chip.date} km, day page`);
    assert.equal(run?.kind ?? null, row.run?.kind ?? null, `${chip.date} kind`);
    if (run) assert.deepEqual([row.run.label, page.run.label], [run.label, run.label], `${chip.date} run words`);
    assert.equal(chip.cross?.label ?? null, row.cross ?? null, `${chip.date} cross`);
    assert.equal(chip.status === "done" || chip.status === "open", false, "nothing ahead is done or missed");
  });
  assert.ok(lifts > 0 && runs > 0, "the week holds both");
  // Train's own tags name it; with none, the week's one stage word.
  const tags = train.markers.map((m) => m.word).join(" · ");
  if (tags) assert.equal(next.stage_words, tags);
  assert.ok(next.stage_words, "a race week ahead is named");
  assert.doesNotMatch(next.range_words + next.stage_words, ISO);
});

test("only this week's read carries the week after it and the trips", (t) => {
  seed(t);
  event({ start_date: "2026-09-26", end_date: "2026-09-30" });
  const next = weekRead("2026-09-28");
  assert.equal(next.next_week, null);
  assert.deepEqual(next.trips, []);
  assert.deepEqual(next.spans.map(cut), [["trip", "Work trip", "2026-09-28", "2026-09-30"]]);
});

test("a trip over both weeks is one band in each, clipped, with its whole length in words", (t) => {
  seed(t);
  event({ start_date: "2026-09-26", end_date: "2026-09-30" });
  const read = weekRead();
  assert.deepEqual(read.spans.map(cut), [["trip", "Work trip", "2026-09-26", "2026-09-27"]]);
  assert.deepEqual(read.next_week.spans.map(cut), [["trip", "Work trip", "2026-09-28", "2026-09-30"]]);
  const [a, b] = [read.spans[0], read.next_week.spans[0]];
  assert.deepEqual([a.from_before, a.continues, b.from_before, b.continues], [false, true, true, false]);
  assert.equal(a.date_words, "Sep 26 – Sep 30");
  assert.equal(b.date_words, a.date_words);
});

test("two overlapping trips are two bands, soonest first; a one-day event is one day", (t) => {
  seed(t);
  event({ title: "Lake house", start_date: "2026-10-01", end_date: "2026-10-06" });
  event({ title: "Conference", start_date: "2026-09-29", end_date: "2026-10-02" });
  event({ kind: "life_event", title: "Wedding", start_date: "2026-10-03" });
  const next = weekRead().next_week;
  assert.deepEqual(next.spans.map(cut), [
    ["trip", "Conference", "2026-09-29", "2026-10-02"],
    ["trip", "Lake house", "2026-10-01", "2026-10-04"],
    ["event", "Wedding", "2026-10-03", "2026-10-03"],
  ]);
  assert.equal(next.spans[2].date_words, "Oct 3");
});

test("never an undated event, an injury, an archived row or one closed before it began", (t) => {
  seed(t);
  event({ title: "Someday", start_date: null });
  event({ kind: "injury", title: "Knee", start_date: "2026-09-20", end_date: "2026-10-02" });
  const gone = event({ title: "Archived", start_date: "2026-09-29", end_date: "2026-09-30" });
  db.prepare("UPDATE context_events SET archived = 1 WHERE id = ?").run(gone.id);
  const off = event({ title: "Called off", start_date: "2026-09-29", end_date: "2026-09-30" });
  db.prepare("UPDATE context_events SET resolved_at = ? WHERE id = ?").run("2026-09-21", off.id);
  const early = event({ title: "Home early", start_date: "2026-09-21", end_date: "2026-10-02" });
  db.prepare("UPDATE context_events SET resolved_at = ? WHERE id = ?").run("2026-09-22", early.id);
  const read = weekRead();
  assert.deepEqual(read.spans.map(cut), [["trip", "Home early", "2026-09-21", "2026-09-22"]]);
  assert.deepEqual(read.next_week.spans, []);
  assert.deepEqual(tripsAhead("2026-09-22"), []);
});

test("across the year's end the week reads plainly and the days run on", (t) => {
  // Tuesday 2026-12-22: next week is Dec 28 – Jan 3.
  seed(t, "2026-12-22T12:00:00");
  event({ start_date: "2026-12-30", end_date: "2027-01-05" });
  const next = weekRead().next_week;
  assert.equal(next.range_words, "Dec 28 – Jan 3");
  assert.deepEqual(
    next.days.map((d) => d.date.slice(5)),
    ["12-28", "12-29", "12-30", "12-31", "01-01", "01-02", "01-03"]
  );
  assert.deepEqual(next.spans.map(cut), [["trip", "Work trip", "2026-12-30", "2027-01-03"]]);
  assert.equal(next.spans[0].continues, true);
  assert.match(next.spans[0].date_words, /2027$/);
});

test("nothing planned next week and nothing dated on it: no second week; a trip is still served", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-09-22T12:00:00") });
  assert.equal(weekRead().next_week, null, "no plan, no runs");
  event({ start_date: "2026-09-29", end_date: "2026-09-30" });
  const read = weekRead();
  assert.equal(read.next_week, null, "no days to draw: the trip is said as a line instead");
  assert.equal(read.trips.length, 1);
});

test("a trip added, moved or ended shows on the very next read", (t) => {
  seed(t);
  const read = () => runWithBrainSnapshot(() => weekRead().next_week.spans.map(cut));
  assert.deepEqual(read(), []);
  const trip = event({ start_date: "2026-09-29", end_date: "2026-09-30" });
  assert.deepEqual(read(), [["trip", "Work trip", "2026-09-29", "2026-09-30"]]);
  repo.updateContextEvent(trip.id, { end_date: "2026-10-02" });
  assert.deepEqual(read(), [["trip", "Work trip", "2026-09-29", "2026-10-02"]]);
  repo.deleteContextEvent(trip.id);
  assert.deepEqual(read(), []);
});

test("a trip inside the road is a mark on it, never its summit nor its line; every trip ahead is listed", (t) => {
  seed(t);
  repo.setProfile({
    endurance_goal: {
      mode: "race",
      event: "Riverside Half",
      date: "2026-10-18",
      distance_km: 21.1,
      target: "sub-1:45",
    },
  });
  const before = weekRead().journey;
  event({ title: "Lake house", start_date: "2026-09-24", end_date: "2026-09-25" });
  event({ title: "Far away", start_date: "2029-10-01", end_date: "2029-10-06" });
  const read = weekRead();
  assert.deepEqual(
    read.trips.map((m) => [m.kind, m.label, m.date, m.end_date, m.href, m.detail]),
    [
      ["trip", "Lake house", "2026-09-24", "2026-09-25", null, null],
      ["trip", "Far away", "2029-10-01", "2029-10-06", null, null],
    ]
  );
  const marks = read.journey.marks;
  assert.deepEqual(
    marks.filter((m) => m.kind === "trip").map((m) => m.label),
    ["Lake house"]
  );
  assert.deepEqual(
    marks.map((m) => m.date),
    marks.map((m) => m.date).sort()
  );
  assert.deepEqual(
    marks.filter((m) => m.kind !== "trip"),
    before.marks,
    "the road's own marks are untouched"
  );
  assert.equal(marks.filter((m) => m.summit).length, 1);
  assert.equal(marks.find((m) => m.summit).kind === "trip", false);
  assert.equal(read.journey.line, before.line);
});

test("a day away drops its usual optional session on every surface; a logged ride names its day", (t) => {
  seed(t);
  repo.setProfile({
    endurance_schedule: { days: [{ dow: 2, kind: "easy" }], cross_training: [{ dow: 6, label: "Ski touring" }] },
    strength_schedule: { days: [{ dow: 3 }, { dow: 4 }] },
  });
  const sat = "2026-10-03";
  const chip = () => weekRead().next_week.days.find((d) => d.date === sat);
  const row = () => planLookAhead().weeks[1].days.find((d) => d.date === sat);
  assert.ok(chip().cross, "the usual Saturday is drawn");
  assert.equal(chip().cross.label, row().cross);
  event({ start_date: "2026-10-02", end_date: "2026-10-03" });
  assert.equal(chip().cross, undefined);
  assert.equal(row().cross ?? null, null);
  assert.deepEqual(
    datedSpansIn(sat, sat).map((s) => s.title),
    ["Work trip"]
  );

  repo.addActivity({ raw_text: "ski touring 90 min", type: "ski touring", date: "2026-09-21", duration_min: 90 });
  const monday = weekRead().days[0];
  assert.ok(monday.activity?.label);
  assert.equal(monday.rest, false);
  assert.equal(monday.words, monday.activity.label);
});

test("a one-off planned day said in chat lands on the timeline and lies over its own day only", async (t) => {
  seed(t);
  const message = "On Saturday Oct 3 I'm planning a ski day";
  const user = repo.addChatMessage("user", message, null);
  const turn = repo.createChatTurn({ message, user_message_id: user.id, agent: "stub" });
  const before = JSON.stringify(repo.getStandingEnduranceSchedule?.() ?? null);
  let prompt = "";
  await runQueuedChatTurn(turn.id, {
    supportsStream: () => false,
    resolveReadTransport: () => ({ transport: "prompt_loop" }),
    runAgent: async (...args) => {
      prompt += args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join("\n");
      return {
        code: 0,
        raw: `===CAIRN_REPLY===\nSki day is on Saturday, Oct 3.\n===CAIRN_ACTIONS===\n${JSON.stringify({
          actions: [{ type: "add_context_event", kind: "life_event", title: "Ski day", start_date: "2026-10-03", end_date: "2026-10-03" }],
        })}`,
        stderr: "",
        usage: {},
      };
    },
  });
  assert.match(prompt, /one-off planned activity on a named date/);
  const events = repo.listContextEvents();
  assert.equal(events.length, 1);
  assert.deepEqual(weekSpans("2026-09-28", "2026-10-04", "2026-09-22").map(cut), [
    ["event", "Ski day", "2026-10-03", "2026-10-03"],
  ]);
  assert.deepEqual(weekRead().next_week.spans.map(cut), [["event", "Ski day", "2026-10-03", "2026-10-03"]]);
  // It is not a weekly habit, not a trip and not an illness, and it is over the day after.
  assert.equal(JSON.stringify(repo.getStandingEnduranceSchedule?.() ?? null), before);
  assert.deepEqual(tripsAhead("2026-09-22"), []);
  for (const title of ["Ski day", "Long ride", "Hike", "Climbing", "Padel with friends"]) {
    const ev = { kind: "life_event", title, start_date: "2026-10-03", end_date: "2026-10-03" };
    assert.equal(contextEventReadsAsIllness(ev), false, title);
    assert.equal(activeContextEffect("2026-10-03", [ev]).any, false, title);
  }
  assert.deepEqual(repo.listContextEvents({ activeOnly: true, on: "2026-10-04" }), []);
});

test("being ill is not a dated plan: a cold draws no band, a day out in the cold still does", (t) => {
  seed(t);
  const sat = "2026-10-03";
  const add = (title) => repo.addContextEvent({ kind: "life_event", title, start_date: sat, end_date: sat });
  add("Cold");
  assert.deepEqual(datedSpansIn(sat, sat), []);
  add("Ski day in the cold weather");
  assert.deepEqual(
    datedSpansIn(sat, sat).map((s) => s.title),
    ["Ski day in the cold weather"]
  );
});
