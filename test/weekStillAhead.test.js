// A week still ahead has one answer, whoever asks (2026-12-22). The engine sizes a week off the
// closed week behind it, so asked on a Tuesday about next Monday it found this week empty and
// planned 15 km for everyone, beside a race ladder that walked on as if this week were done.
// Invented people only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getCoachContext } from "../dist/repo/coach.js";
import { planWeek } from "../dist/domain/training/plan-week.js";
import { weekRead } from "../dist/domain/training/week-read.js";
import { flexibleTrainingAgenda } from "../dist/repo/flexible-training-agenda.js";
import { raceBuild } from "../dist/repo/race-build.js";
import { runComplianceRead } from "../dist/repo/run-compliance.js";
import {
  RUN_FAST_LOSS_VARIANTS,
  TIMELINE_FIT_VARIANTS,
  TIMELINE_SHORT_RUNWAY_VARIANTS,
  weeklyRunPlan,
} from "../dist/repo/run-progression.js";
import { losingFasterThanLeanSafe } from "../dist/repo/cut-quality.js";
import { violatesReadingGrammar } from "../dist/repo/day-read.js";
import { returnLongKm, returnToCapacity } from "../dist/repo/run-ramp.js";
import { weekSetToClose } from "../dist/repo/week-ahead-projection.js";
import { scheduleRecoveryCycle } from "../dist/repo/recovery-cycles.js";
import { db, repo } from "./_seed.js";
import { clockAt, follow, MONDAY, PEOPLE, round1, run, seedPerson, shift } from "./_followRacePlan.js";

const NEXT = shift(MONDAY, 7);
const NO_RACE = { ...PEOPLE.halfThree, km: null, target: null };
const kmOf = (plan) => round1(plan.runs.filter((r) => !r.race).reduce((sum, r) => sum + r.target_distance_km, 0));
const longOf = (plan) => plan.runs.find((r) => r.kind_label === "long")?.target_distance_km ?? null;
const near = (a, b, by, say) => assert.ok(Math.abs(a - b) <= by, `${say}: ${a} vs ${b}`);

test("this week as it is set to close: logged as logged, open as planned, never more runs than days", () => {
  const planned = [
    { kind_label: "easy", target_distance_km: 6 },
    { kind_label: "quality", target_distance_km: 7 },
    { kind_label: "long", target_distance_km: 14 },
  ];
  const closes = (logged, days) => {
    const { km, long_km } = weekSetToClose(
      "w",
      planned,
      logged.map((km) => ({ date: "d", km })),
      days
    );
    return [km, long_km];
  };
  assert.deepEqual(closes([], 7), [27, 14]);
  assert.deepEqual(closes([9], 5), [29, 14], "a longer run counts as it was run");
  assert.deepEqual(closes([], 1), [14, 14], "one day left holds one run, the long one first");
  assert.deepEqual(closes([], 0), [0, null]);
  assert.deepEqual(closes([10, 20], 3), [30, 20], "a week already in the bank asks for nothing more");
});

for (const name of [
  "halfThree",
  "halfFour",
  "marathonFive",
  "marathonFirst",
  "tenK",
  "halfUnsaid",
  "twoRuns",
  "halfFarOff",
]) {
  test(`${name}: on a Tuesday, every reader of a later week gives the ladder's week`, () => {
    const person = PEOPLE[name];
    seedPerson(person);
    clockAt(shift(MONDAY, 1));
    const ladder = raceBuild().weeks;
    for (const ahead of [1, 2, 3, 4, 6]) {
      const rung = ladder[ahead];
      if (!rung || rung.kind === "race") continue;
      const at = `${name} +${ahead}`;
      const plan = weeklyRunPlan(rung.week_start);
      near(kmOf(plan), rung.km, 0.15, `${at} runs sum to the rung`);
      if (longOf(plan) != null) near(longOf(plan), rung.long_km, 0.15, `${at} long run`);
      // Any day of that week, and the page, the agenda, the strip and the compliance read.
      assert.equal(kmOf(weeklyRunPlan(shift(rung.week_start, 3))), kmOf(plan), at);
      const page = raceBuild(rung.week_start);
      assert.equal(page.this_week.km, kmOf(plan), at);
      assert.equal(page.weeks[0].km, rung.km, at);
      assert.deepEqual(
        page.weeks.map((w) => w.km),
        ladder.slice(ahead).map((w) => w.km),
        at
      );
      const agenda = flexibleTrainingAgenda(rung.week_start).intents.map((i) => i.target_distance_km);
      near(round1(agenda.reduce((a, b) => a + b, 0)), kmOf(plan), 0.05, `${at} agenda`);
      const strip = planWeek(rung.week_start).days.map((d) => d.run?.km ?? 0);
      near(round1(strip.reduce((a, b) => a + b, 0)), kmOf(plan), 0.05, `${at} strip`);
      near(runComplianceRead(rung.week_start).prescribed_km, kmOf(plan), 0.05, `${at} compliance`);
    }
  });
}

test("the coach reads the same next week", () => {
  seedPerson(PEOPLE.halfFour);
  clockAt(shift(MONDAY, 1));
  const seen = getCoachContext().race_build.weeks[1];
  assert.equal(seen.week_start, NEXT);
  near(seen.km, kmOf(weeklyRunPlan(NEXT)), 0.15, "the prompt's next week");
});

test("followed as written, the next week shown on a Tuesday is the one Monday asks for", () => {
  for (const name of ["halfThree", "marathonFive", "tenK"]) {
    let shown = null;
    follow(PEOPLE[name], {
      weeks: 9,
      ladders: false,
      live: (week) => {
        if (shown) near(week.km, shown.km, 1.5, `${name} ${week.monday}`);
        if (shown) near(week.long, shown.long, 1.5, `${name} ${week.monday} long`);
        const next = weeklyRunPlan(shift(week.monday, 7));
        shown = { km: kmOf(next), long: longOf(next) };
        return week.runs;
      },
    });
  }
});

test("a week that closed short is planned from on Monday; an empty one never hands over the shown long run", () => {
  seedPerson(PEOPLE.marathonFive);
  const shown = weeklyRunPlan(NEXT);
  const thisWeek = weeklyRunPlan(MONDAY);
  // Sunday, nothing run: one day is left, so one run is assumed, and Monday agrees once it is.
  clockAt(shift(MONDAY, 6));
  const sunday = weeklyRunPlan(NEXT);
  run(shift(MONDAY, 6), longOf(thisWeek), 6);
  clockAt(NEXT);
  near(kmOf(weeklyRunPlan(NEXT)), kmOf(sunday), 1, "after the one run Sunday could hold");
  near(longOf(weeklyRunPlan(NEXT)), longOf(sunday), 1, "and its long run");
  // Nothing at all: Monday starts over gently, whatever the ladder had drawn.
  seedPerson(PEOPLE.marathonFive);
  clockAt(NEXT);
  const monday = weeklyRunPlan(NEXT);
  assert.ok(kmOf(monday) <= 15, `${kmOf(monday)}`);
  assert.ok(longOf(monday) < longOf(thisWeek) / 2, `${longOf(monday)} after nothing, ${longOf(shown)} was shown`);
});

test("with no race, a later week holds the running they have instead of starting over", () => {
  seedPerson(NO_RACE);
  clockAt(shift(MONDAY, 1));
  const now = kmOf(weeklyRunPlan());
  for (const ahead of [1, 2, 4, 8]) {
    const plan = weeklyRunPlan(shift(MONDAY, 7 * ahead));
    near(kmOf(plan), now, 1, `+${ahead}`);
    assert.ok(!plan.rationale.some((line) => /No mileage logged/.test(line)), plan.rationale.join(" | "));
  }
});

test("a recovery week between now and then still eases it, in the plan and in the ladder", () => {
  seedPerson(PEOPLE.halfFour);
  clockAt(shift(MONDAY, 1));
  const plain = raceBuild().weeks.map((w) => w.km);
  scheduleRecoveryCycle({ effective_on: NEXT, reason: "a planned light week" });
  const eased = weeklyRunPlan(NEXT);
  assert.ok(kmOf(eased) < plain[1] * 0.9, `${kmOf(eased)} vs ${plain[1]}`);
  assert.ok(eased.runs.every((r) => r.kind_label !== "quality"));
  const ladder = raceBuild().weeks;
  assert.equal(ladder[1].km, kmOf(eased));
  assert.equal(ladder[0].km, plain[0]);
  assert.equal(ladder[2].km, kmOf(weeklyRunPlan(ladder[2].week_start)));
});

test("a health flag eases next week in the plan and in the ladder alike", () => {
  seedPerson(PEOPLE.halfFour);
  clockAt(shift(MONDAY, 1));
  const plain = raceBuild().weeks[1].km;
  db.exec(
    "INSERT INTO health_directives (source, domain, marker, directive, status, uncertain) VALUES ('health_review', 'training', 'Ferritin', 'Hold endurance volume until iron recovers', 'active', 0)"
  );
  const ladder = raceBuild().weeks;
  assert.ok(ladder[1].km < plain * 0.95, `${ladder[1].km} vs ${plain}`);
  for (const rung of ladder.slice(1, 3)) assert.equal(rung.km, kmOf(weeklyRunPlan(rung.week_start)));
  db.exec("DELETE FROM health_directives");
});

test("strain on the watch today eases next week, and says nothing about the one after", () => {
  seedPerson(PEOPLE.halfFour);
  clockAt(shift(MONDAY, 1));
  const strained = { quality: { training_status: { freshness: "fresh" } }, recovery: { training_status: "strained" } };
  const plan = (week, recovery) => kmOf(weeklyRunPlan(week, { recovery }));
  assert.ok(plan(NEXT, strained) < plan(NEXT, {}) * 0.95);
  assert.equal(plan(shift(MONDAY, 14), strained), plan(shift(MONDAY, 14), {}));
});

test("a run that sits out today stays in the week's figure, said the same on the race page and Horizon", () => {
  seedPerson(PEOPLE.halfThree);
  clockAt(MONDAY);
  const planned = kmOf(weeklyRunPlan());
  const runDay = shift(MONDAY, PEOPLE.halfThree.runs[0][0]);
  clockAt(runDay);
  repo.addContextEvent({ kind: "life_event", title: "Flu", start_date: shift(runDay, -1) });
  const page = raceBuild();
  assert.equal(page.this_week.km, planned);
  assert.equal(page.this_week.sits_out_text, "one run sits out");
  assert.equal(page.this_week.optional_text, null);
  const { totals, summary } = weekRead(MONDAY);
  near(totals.run_km_planned, planned, 0.05, "Horizon's figure");
  assert.match(totals.run_words, /planned, one run sits out$/);
  assert.match(summary, /of running planned/);
  assert.doesNotMatch(summary, /running ahead/);
});

// ---- the smaller ones ----

test("a marathon the weeks left cannot reach is not one of two good options", () => {
  const person = {
    ...PEOPLE.marathonShort,
    weeks: 5,
    runs: [
      [1, 4],
      [3, 4],
      [6, 7],
    ],
  };
  seedPerson(person);
  const said = weeklyRunPlan(MONDAY);
  const figures = /(\d+) km/g;
  const line = said.rationale.find((l) => /later date|shorter distance/.test(l));
  assert.ok(line, said.rationale.join(" | "));
  assert.ok((line.match(figures) ?? []).length >= 2, line);
  assert.doesNotMatch(said.rationale.join(" "), /good options|Nothing to fix|keep going as you are/);
  for (const say of TIMELINE_SHORT_RUNWAY_VARIANTS) {
    const text = say("22 km", "45 km", "a marathon");
    assert.equal(violatesReadingGrammar(text), null, text);
    assert.doesNotMatch(text, /good options|Nothing to fix/);
  }
  // A half that falls short keeps its two honest options.
  seedPerson({
    ...PEOPLE.halfThree,
    weeks: 5,
    runs: [
      [1, 3],
      [3, 3],
      [6, 6],
    ],
  });
  const half = weeklyRunPlan(MONDAY).rationale;
  assert.ok(!half.some((l) => /would suit them better|kinder to the legs|sounder choice/.test(l)));
  assert.equal(TIMELINE_FIT_VARIANTS.length, 4);
});

test("the Sunday before a build opens plans the week its Monday did", () => {
  for (const [name, weeks] of [
    ["halfFarLed", 14],
    ["marathonFive", 18],
    ["halfFour", 5],
    ["halfFour", 2],
  ]) {
    seedPerson({ ...PEOPLE[name], weeks });
    const week = (iso) => {
      clockAt(iso);
      const plan = weeklyRunPlan(iso, { adjustToday: false });
      return [
        plan.quality_focus,
        plan.mix_summary,
        plan.runs.map((r) => [r.kind_label, r.label, r.target_distance_km]),
      ];
    };
    const monday = week(MONDAY);
    assert.deepEqual(week(shift(MONDAY, 6)), monday, `${name}, ${weeks} weeks out`);
  }
});

/** Two weigh-ins a week, `perWeek` lb apart, ending near `lb` this week. */
function weighIns(lb, perWeek) {
  for (let day = -35; day <= 0; day += 2) repo.logWeight(round1(lb - (perWeek * day) / 7), shift(MONDAY, day - 1));
}

test("while weight comes off fast no week is the biggest yet; everyone else is unchanged", () => {
  const walk = (body) =>
    follow(PEOPLE.halfFour, {
      weeks: 5,
      ladders: [0],
      before: (i) => i === 0 && body?.(),
    });
  const plain = walk(null);
  const usual = PEOPLE.halfFour.runs.reduce((sum, [, km]) => sum + km, 0);
  assert.ok(plain[0].km > usual + 0.5, `${plain[0].km}`);
  const cut = {
    sex: "male",
    height_cm: 178,
    weight_lb: 180,
    goal_weight_lb: 165,
    goal_mode: "lose",
    activity_factor: 1.5,
  };
  const slow = walk(() => {
    repo.setProfile(cut);
    weighIns(180, 0.7);
    assert.equal(losingFasterThanLeanSafe(shift(MONDAY, -1)), false);
  });
  assert.deepEqual(
    slow.map((w) => w.km),
    plain.map((w) => w.km),
    "a lean-safe cut is not held"
  );
  const fast = walk(() => {
    repo.setProfile(cut);
    weighIns(180, 4);
    assert.equal(losingFasterThanLeanSafe(shift(MONDAY, -1)), true);
  });
  assert.equal(fast[0].km, usual);
  assert.equal(fast[0].ladder[0].km, usual);
  near(fast[0].ladder[1].km, usual, 0.15, "and next week, as things stand");
  const longest = Math.max(...PEOPLE.halfFour.runs.map(([, km]) => km));
  assert.ok(fast[0].long <= longest, `${fast[0].long}: no longer than the longest run so far`);
  assert.doesNotMatch(fast[0].rationale.join(" "), /Building toward the race|adds only what the climb/);
  const lines = RUN_FAST_LOSS_VARIANTS.map((say) => say(`${usual} km`));
  assert.ok(
    fast[0].rationale.some((l) => lines.includes(l)),
    fast[0].rationale.join(" | ")
  );
  for (const line of lines) assert.equal(violatesReadingGrammar(line), null, line);
});

// ---- the return rule (2026-12-22): after eased weeks a week resumes or steps, never both ----

const lowReadiness = (monday) => {
  for (let back = 1; back >= -6; back--)
    repo.upsertGarminDailyMetric({ date: shift(monday, -back), training_readiness: 22 });
};
const EASED_WEEKS = [3, 4];
const FLAG =
  "INSERT INTO health_directives (source, domain, marker, directive, status, uncertain) VALUES ('health_review', 'training', 'Ferritin', 'Hold endurance volume until iron recovers', 'active', 0)";
const cut = (week) => week.runs.map((r) => ({ ...r, km: round1(r.km * 0.65) }));
/** What eased the fortnight: seen by the engine, or only by the log. */
const CAUSES = {
  "a health flag": {
    before: (i) => (i === EASED_WEEKS[0] ? db.exec(FLAG) : i === 5 ? db.exec("DELETE FROM health_directives") : null),
  },
  "low recovery": { before: (i, monday) => EASED_WEEKS.includes(i) && lowReadiness(monday) },
  "a sore spot": { live: (week, i) => (EASED_WEEKS.includes(i) ? cut(week) : null) },
  "an illness": {
    before: (i, monday) =>
      i === EASED_WEEKS[0] &&
      repo.addContextEvent({ kind: "life_event", title: "Flu", start_date: monday, end_date: shift(monday, 9) }),
    live: (week, i) => (EASED_WEEKS.includes(i) ? cut(week) : null),
  },
};

for (const [cause, during] of Object.entries(CAUSES)) {
  test(`after a fortnight eased by ${cause}, the live week comes back to the level run well and no further`, () => {
    for (const name of ["halfFour", "marathonFive", "marathonFour"]) {
      const weeks = follow(PEOPLE[name], { weeks: 8, ladders: [4], ...during });
      db.exec("DELETE FROM health_directives");
      const best = Math.max(
        ...weeks.slice(0, 3).map((w) => w.km),
        PEOPLE[name].runs.reduce((s, [, km]) => s + km, 0)
      );
      const longest = Math.max(...weeks.slice(0, 3).map((w) => w.long), ...PEOPLE[name].runs.map(([, km]) => km));
      const at = `${name}: ${weeks.map((w) => `${w.km}/${w.long}`).join(" ")}`;
      const ran = weeks[4].km * (during.live ? 0.65 : 1);
      assert.ok(ran < best * 0.95, `eased, ${at}`);
      assert.ok(weeks[5].km <= best + 0.05, at);
      assert.ok(weeks[5].long <= longest + 0.05, at);
      assert.ok(Math.max(weeks[6].km, weeks[7].km) > weeks[5].km, `then it steps again, ${at}`);
      if (during.live) continue;
      // Eased in the plan itself, the ladder shown during it draws the same return.
      const rung = weeks[4].ladder[1];
      assert.ok(
        rung.km <= best + 0.15 && rung.long_km <= longest + 0.05,
        `the ladder: ${rung.km}/${rung.long_km}, ${at}`
      );
    }
  });
}

test("wherever in a build the low fortnight falls, the week after never passes the best week run well", () => {
  for (const name of ["marathonFour", "marathonFive", "halfHigh"]) {
    const usual = PEOPLE[name].runs.reduce((sum, [, km]) => sum + km, 0);
    for (let from = 2; from <= 9; from++) {
      const weeks = follow(PEOPLE[name], {
        weeks: from + 3,
        ladders: false,
        before: (i, monday) => (i === from || i === from + 1) && lowReadiness(monday),
      });
      const best = Math.max(usual, ...weeks.slice(0, from).map((w) => w.km));
      const at = `${name} from week ${from}, best ${best}: ${weeks.map((w) => `${w.km}/${w.long}`).join(" ")}`;
      const longest = Math.max(...PEOPLE[name].runs.map(([, km]) => km), ...weeks.slice(0, from).map((w) => w.long));
      assert.ok(weeks[from + 2].km <= best + 0.15, at);
      assert.ok(weeks[from + 2].long <= longest + 0.05, at);
    }
  }
});

test("a week run a little short of the last one is not an eased week: it still steps", () => {
  const prior = [30, 30, 30, 29];
  assert.deepEqual(returnToCapacity(29, 30, prior, 5), { km: 30, returns: false });
  assert.deepEqual(returnToCapacity(24, 30, [30, 30, 30, 24], 5), { km: 30, returns: true });
  // A long month off holds the return at what the four weeks support, and it still holds there.
  const back = returnToCapacity(12, 30, [30, 14, 12, 12], 5);
  assert.ok(back.returns && back.km > 12 && back.km < 30, JSON.stringify(back));
  assert.equal(returnLongKm(16.1, 14, 18), 14);
  assert.equal(returnLongKm(16.1, null, 15), 15);
});

test("a rung the engine laid out with no quality run says easy running, to the page and to the coach", () => {
  seedPerson(PEOPLE.halfFour);
  clockAt(shift(MONDAY, 1));
  assert.doesNotMatch(raceBuild().weeks[1].quality_hint, /Easy running only/);
  db.exec(FLAG);
  const { weeks } = raceBuild();
  for (const rung of weeks.slice(1, 3)) {
    const quality = weeklyRunPlan(rung.week_start).runs.some((r) => r.kind_label === "quality");
    assert.equal(/Easy running only/.test(rung.quality_hint), !quality, rung.week_start);
    if (!quality) assert.equal(rung.focus_short, "Easy running");
  }
  assert.ok(weeks.slice(1, 3).some((rung) => rung.focus_short === "Easy running"));
  assert.equal(getCoachContext().race_build.weeks[1].quality_hint, weeks[1].quality_hint);
  // Past the weeks the engine laid out, a rung speaks by its phase as before.
  assert.doesNotMatch(weeks[4].quality_hint, /Easy running only/);
  db.exec("DELETE FROM health_directives");
});

test("an optional run nobody has taken is not assumed done", () => {
  const days = [
    [2, "easy"],
    [4, "easy"],
    [5, "easy"],
    [0, "long"],
  ];
  const withOptional = (optional) => {
    seedPerson({ ...PEOPLE.halfFour, days: null });
    repo.setProfile({
      endurance_schedule: {
        days: days.map(([dow, kind]) => ({ dow, kind, ...(optional && dow === 5 ? { optional: true } : {}) })),
        source: "athlete",
        updated_at: MONDAY,
      },
    });
    clockAt(shift(MONDAY, 1));
    return { next: kmOf(weeklyRunPlan(NEXT)), rung: raceBuild().weeks[1].km };
  };
  const all = withOptional(false);
  const spare = withOptional(true);
  assert.ok(spare.next < all.next, `${spare.next} vs ${all.next}`);
  assert.equal(spare.rung, spare.next, "the ladder's rung is still the engine's own next week");
});
