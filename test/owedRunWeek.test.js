// One planned distance on every surface: what a week OWES. A run day they called optional is named
// beside the figure and counts once it is run (src/repo/owed-runs.ts). The engine, the ladder and
// every load read keep the whole week.
import { test } from "node:test";
import assert from "node:assert/strict";
import { repo } from "./_seed.js";
import { raceBuild } from "../dist/repo/race-build.js";
import { owedRuns } from "../dist/repo/owed-runs.js";
import { runComplianceRead } from "../dist/repo/run-compliance.js";
import { weeklyRunPlan } from "../dist/repo/run-progression.js";
import { clockAt, MONDAY, PEOPLE, run, seedPerson, shift } from "./_followRacePlan.js";

const NO_RACE = { ...PEOPLE.halfThree, km: null, target: null };
const sum = (runs) => Math.round(runs.reduce((s, r) => s + (Number(r.target_distance_km) || 0), 0) * 10) / 10;

function seed(person, optional = true) {
  seedPerson(person);
  const days = person.days.map(([dow, kind]) => ({ dow, kind, ...(optional && kind === "easy" ? { optional: true } : {}) }));
  repo.setProfile({ endurance_schedule: { days, source: "athlete", updated_at: MONDAY } });
}
function read(date = MONDAY) {
  clockAt(date);
  const plan = weeklyRunPlan(date, { adjustToday: false });
  return { plan, build: raceBuild(date, { describeRunning: true }) };
}

test("the counting rule: owed runs, and an optional one once more runs are logged than owed", () => {
  const runs = [{ target_distance_km: 5, optional: true }, { target_distance_km: 6 }, { target_distance_km: 12 }];
  assert.deepEqual(owedRuns(runs, 0), { km: 18, counted: runs.slice(1), optional_open: 1 });
  assert.equal(owedRuns(runs, 2).km, 18);
  assert.deepEqual([owedRuns(runs, 3).km, owedRuns(runs, 3).optional_open], [23, 0]);
  assert.deepEqual([owedRuns(runs.slice(0, 1), 0).km, owedRuns([], 0).optional_open], [0, 0]);
});

test("with an optional day every sentence and the card say the owed distance and name the run", () => {
  for (const units of ["km", "mi"]) {
    repo.setSettings({ run_units: units });
    seed(PEOPLE.halfThree);
    const { plan, build } = read();
    const owed = sum(plan.runs.filter((r) => !r.optional));
    assert.ok(plan.runs.some((r) => r.optional) && owed < sum(plan.runs));
    const whole = `${Math.round(units === "mi" ? owed / 1.609344 : owed)} ${units}`;
    assert.ok(plan.why.startsWith(`~${whole} this week, one run optional (`), plan.why);
    assert.ok(build.why.includes(whole), build.why);
    assert.match(build.why, /One run is optional\./);
    assert.equal(build.this_week.km, owed);
    assert.equal(build.this_week.optional_text, "one run optional");
    assert.equal(runComplianceRead(MONDAY).prescribed_km, owed, "the Endurance line says the same figure");
    repo.setSettings({ run_units: "km" });
  }
});

test("the ladder keeps the whole week: the current rung counts the optional run, like its neighbours", () => {
  seed(PEOPLE.halfThree);
  const { plan, build } = read();
  const rung = build.weeks.findIndex((w) => w.current);
  assert.equal(build.weeks[rung].km, sum(plan.runs));
  assert.ok(build.weeks[rung].km > build.this_week.km);
  assert.ok(build.weeks[rung + 1].km >= build.weeks[rung].km, "no step that the words invented");
});

test("the recap measures the week against what was owed; the optional run counts once it is run", () => {
  seed(PEOPLE.halfThree);
  const { plan } = read();
  const owedOnes = plan.runs.filter((r) => !r.optional).sort((a, b) => a.day_number - b.day_number);
  const free = plan.runs.find((r) => r.optional);
  for (const r of owedOnes) run(shift(MONDAY, r.day_number - 1), r.target_distance_km, 6);
  const sunday = shift(MONDAY, 6);
  const { plan: late, build: skipped } = read(sunday);
  const said = sum(late.runs.filter((r) => !r.optional));
  assert.equal(skipped.this_week.km, said);
  assert.match(skipped.this_week.detail, new RegExp(`the ${said} km planned, one run optional`));
  assert.equal(skipped.adapted, "", "leaving an optional run is not a week that fell short");
  const rung = skipped.weeks.find((w) => w.current);
  if (rung.closed) assert.equal(rung.planned_km, said);
  run(shift(MONDAY, free.day_number - 1), free.target_distance_km, 6);
  const { plan: full, build: taken } = read(sunday);
  assert.equal(taken.this_week.km, sum(full.runs));
  assert.equal(taken.this_week.optional_text, null);
  assert.doesNotMatch(taken.this_week.detail, /optional/);
});

test("a held week says its owed distance and what sits on top of it", () => {
  seed(NO_RACE);
  const { plan, build } = read();
  const owed = sum(plan.runs.filter((r) => !r.optional));
  assert.ok(plan.rationale[0].includes(`${Math.round(owed)} km`), plan.rationale[0]);
  assert.match(plan.rationale[0], /The optional run sits on top of that\.$/);
  assert.equal(build.this_week.km, owed);
});

test("no optional day: nothing changes", () => {
  seed(PEOPLE.halfThree, false);
  const { plan, build } = read();
  assert.equal(build.this_week.km, sum(plan.runs));
  assert.equal(build.this_week.optional_text, null);
  assert.doesNotMatch(`${plan.why} ${build.why} ${plan.rationale.join(" ")}`, /optional/);
});
