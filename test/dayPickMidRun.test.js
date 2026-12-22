// A workout that lands while the agent is still writing the day's read. The sentence was
// written about a log that has moved, so neither the old plan day nor the words naming it may
// survive. Offline: the "agent" is a node script that waits until the test lets it answer.
// Every value here is invented.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after as afterAll, beforeEach, test } from "node:test";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-midrun-"));
const script = path.join(dir, "agent.cjs");
fs.writeFileSync(
  script,
  `const fs = require("fs");
const dir = process.argv[2];
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  // Background work (a logged activity being read) asks this agent too. Only the day's read
  // is counted and held, or a late one from the test before takes this test's number.
  if (!/A rules-only baseline suggested/.test(input)) return process.stdout.write("{}");
  const run = fs.readdirSync(dir).filter((f) => f.startsWith("started")).length + 1;
  fs.writeFileSync(dir + "/started" + run, "");
  const answer = () => {
    if (!fs.existsSync(dir + "/go")) return setTimeout(answer, 10);
    const kind = (/A rules-only baseline suggested: kind="(\\w+)"/.exec(input) || [])[1] || "train";
    const focus = (/A rules-only baseline suggested:.*?focus="?([A-Za-z]+)/.exec(input) || [])[1] || null;
    process.stdout.write(JSON.stringify({ kind, headline: "Agent wrote this for run " + (run === 1 ? "one" : "two") + ".", why: "The work ahead suits you today.", focus, est_minutes: 45, brake: null }));
  };
  answer();
});
`
);
const cfg = path.join(dir, "agents.json");
fs.writeFileSync(cfg, JSON.stringify({ slow: { command: "node", args: [script, dir], input: "stdin" } }));
process.env.AGENTS_CONFIG = cfg;

const { db, localDaysAgo, repo } = await import("./_seed.js");
const { resetLiveWeekTables } = await import("./_liveWeekFixture.js");
const { computeDayRead } = await import("../dist/dayread.js");
const { readToday } = await import("../dist/domain/brain/day-read-use-case.js");
const { configureDayReadRefresh } = await import("../dist/dayread-refresh.js");
const { selectAdaptivePlanDay } = await import("../dist/repo/plan-selection.js");
const { storedDayPick } = await import("../dist/repo/day-pick.js");

const TODAY = localDaysAgo(0);
const LIFTS = { Push: "Barbell Bench Press", Pull: "Barbell Row", Legs: "Back Squat" };
let armed = 0;

beforeEach(() => {
  resetLiveWeekTables();
  db.prepare(`DELETE FROM day_reads`).run();
  for (const f of fs.readdirSync(dir)) if (/^(started|go)/.test(f)) fs.rmSync(path.join(dir, f));
  armed = 0;
  configureDayReadRefresh({ today: () => TODAY, setTimer: () => ++armed, clearTimer: () => {} });
  for (const [name, muscle_group] of [
    ["Barbell Bench Press", "chest"],
    ["Barbell Row", "back"],
    ["Back Squat", "quads"],
  ])
    repo.upsertExercise({ name, muscle_group, mode: "reps" });
  Object.entries(LIFTS).forEach(([name, exercise], i) =>
    repo.savePlanDay(i + 1, name, name, [{ exercise, sets: 4, rep_low: 6, rep_high: 10, target_weight: 80 }])
  );
  repo.setProfile({
    primary_discipline: "strength",
    strength_schedule: { days: [0, 1, 2, 3, 4, 5, 6].map((dow) => ({ dow })), source: "athlete" },
  });
});

// A failed test must not leave an agent waiting: that turns one failure into a stuck file.
afterAll(() => fs.writeFileSync(path.join(dir, "go"), ""));

const nameOf = (n) => repo.getPlan().find((d) => d.day_number === n)?.name;
async function writing(opts, meanwhile) {
  const run = computeDayRead({ date: TODAY, agent: "slow", ...opts });
  const until = Date.now() + 10_000;
  while (!fs.existsSync(path.join(dir, "started1"))) {
    assert.ok(Date.now() < until, "the agent was asked");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  meanwhile();
  armed = 0; // the write arms its own re-warm; what counts is what the read asks for
  fs.writeFileSync(path.join(dir, "go"), "");
  return run;
}
const liftYesterday = (name) => {
  for (let i = 0; i < 4; i++)
    repo.logSetByName({
      date: localDaysAgo(1),
      exercise: LIFTS[name],
      weight: 80,
      reps: 8,
      day_number: 1 + Object.keys(LIFTS).indexOf(name),
    });
};

test("the day the workout took is neither held nor named", async () => {
  const before = nameOf(selectAdaptivePlanDay(TODAY).day_number);
  const read = await writing({}, () => liftYesterday(before));
  const after = selectAdaptivePlanDay(TODAY);
  assert.notEqual(nameOf(after.day_number), before, "precondition: the workout moves the day");
  assert.equal(read.source, "deterministic", "the agent's words were about the old day");
  assert.equal(read.focus, nameOf(after.day_number));
  assert.doesNotMatch(`${read.headline} ${read.why}`, new RegExp(`\\b${before}\\b|Agent wrote`));
  assert.equal(storedDayPick(TODAY).selection.selected.day_number, after.day_number);
  assert.equal(armed, 1, "a sentence for the new day is asked for behind it");
  const opened = await readToday({ date: TODAY });
  assert.equal(opened.focus, nameOf(after.day_number));
  assert.equal(selectAdaptivePlanDay(TODAY).day_number, after.day_number, "and the next open keeps it");
});

test("work that leaves the call alone keeps the words, on the new evidence", async () => {
  const before = selectAdaptivePlanDay(TODAY).day_number;
  const read = await writing({}, () =>
    repo.addActivity({ type: "yoga", date: localDaysAgo(3), duration_min: 20, text: "yoga" })
  );
  assert.equal(read.source, "agent");
  assert.match(read.headline, /^Agent wrote/);
  assert.equal(selectAdaptivePlanDay(TODAY).day_number, before);
  assert.equal(storedDayPick(TODAY).selection.selected.day_number, before);
  assert.equal(armed, 0);
});

test("their own steer is answered once more, for the day it now is", async () => {
  const before = nameOf(selectAdaptivePlanDay(TODAY).day_number);
  const read = await writing({ override: "keep it short" }, () => liftYesterday(before));
  const after = nameOf(selectAdaptivePlanDay(TODAY).day_number);
  assert.notEqual(after, before);
  assert.match(read.headline, /run two/);
  assert.equal(read.override, "keep it short");
  assert.equal(read.signals.plan_selection.selected.day_number, selectAdaptivePlanDay(TODAY).day_number);
});

test("a row saved on evidence that has moved never brings its day back", async () => {
  const live = selectAdaptivePlanDay(TODAY);
  const read = repo.dayRead(TODAY);
  const { dayPickEvidence } = await import("../dist/repo/day-pick.js");
  const pickEvidence = dayPickEvidence(TODAY);
  liftYesterday(nameOf(live.day_number));
  repo.saveDayRead(TODAY, { ...read, source: "agent" }, { pickEvidence });
  const after = selectAdaptivePlanDay(TODAY).day_number;
  assert.notEqual(after, live.day_number);
  await readToday({ date: TODAY });
  assert.equal(selectAdaptivePlanDay(TODAY).day_number, after);
});
