// "Does lifting belong on this person's screens?" One server read, carried as
// `no_lifting` only when the answer is no, so an unset or lifting athlete's payloads
// and markup are unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";
import { repo, localDaysAgo } from "./_seed.js";
import { liftingOnScreens, withLiftingScreens } from "../dist/repo/lifting-screens.js";
import { todayStones, TODAY_STONE_LINES } from "../dist/domain/today/today-stones.js";
import { readToday } from "../dist/domain/brain/index.js";
import { planWeek, planLookAhead } from "../dist/domain/training/index.js";
import { settingsResponse } from "../dist/routes/operator.js";
import { blockPriority } from "../dist/repo/road-ahead.js";
import { dayRead } from "../dist/repo/day-read.js";
import { localDateISO } from "../dist/repo/shared.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const noLifting = () => repo.setProfile({ training_intent: { strength_role: "none" } });
const byKey = () => Object.fromEntries(todayStones().stones.map((s) => [s.key, s]));
const walk = (daysAgo, min = 35) =>
  repo.addActivity({ date: localDaysAgo(daysAgo), text: `walked ${min} min`, type: "walk", duration_min: min });

async function payloads() {
  return [planWeek(), planLookAhead(), settingsResponse()]
    .map((body) => withLiftingScreens(body))
    .concat([todayStones(), await readToday()]);
}

test("unset and lifting athletes carry no new key on any payload", async () => {
  walk(1);
  assert.equal(liftingOnScreens(), true);
  for (const body of await payloads()) assert.ok(!("no_lifting" in body));
  const body = planWeek();
  assert.equal(withLiftingScreens(body), body, "the very same object goes out");
  repo.setProfile({
    training_intent: { priorities: ["strength"], endurance_role: "supporting" },
  });
  for (const b of await payloads()) assert.ok(!("no_lifting" in b));
});

test("someone who does not lift carries the answer on every payload a view loads", async () => {
  walk(1);
  noLifting();
  assert.equal(liftingOnScreens(), false);
  for (const body of await payloads()) {
    assert.deepEqual(body.no_lifting, {
      history: false,
      runs: false,
      lead: "Walking is what's on your record lately.",
    });
  }
  const strength = byKey().strength;
  assert.equal(strength.word, "set aside");
  assert.equal(strength.tone, "quiet");
  assert.ok(TODAY_STONE_LINES.set_aside.includes(strength.line));
  assert.deepEqual(blockPriority().order, []);
  assert.doesNotMatch(dayRead(localDateISO()).why, /session|the plan/i);
});

test("a plan or recent logged lifting keeps every lifting surface", () => {
  noLifting();
  repo.logSetByName({ date: localDaysAgo(20), exercise: "Test Squat", weight: 135, reps: 5 });
  assert.equal(liftingOnScreens(), true);
});

test("old lifting does not keep the screens, but stays listed as history", () => {
  noLifting();
  repo.logSetByName({ date: localDaysAgo(200), exercise: "Test Squat", weight: 135, reps: 5 });
  assert.equal(liftingOnScreens(), false);
  assert.equal(withLiftingScreens({}).no_lifting.history, true);
});

test("an injury still speaks on the Strength stone", () => {
  noLifting();
  repo.addContextEvent({ kind: "injury", title: "Sore knee", start_date: localDaysAgo(1) });
  assert.equal(byKey().strength.word, "go gently");
});

test("a lifter without a plan still hears a soreness check-in", () => {
  repo.addCheckin(localDateISO(), { soreness: 5 });
  assert.equal(byKey().strength.word, "go gently");
});

test("the activity of someone who does not lift counts toward their rhythm; walks stay easy", () => {
  for (const d of [1, 2, 3]) repo.addActivity({ date: localDaysAgo(d), type: "bouldering", duration_min: 75 });
  noLifting();
  assert.equal(dayRead(localDateISO()).signals.consecutive_training_days, 3);
});

test("three days of walking never stack", () => {
  for (const d of [1, 2, 3]) walk(d, 45);
  noLifting();
  assert.equal(dayRead(localDateISO()).signals.consecutive_training_days, 0);
});

// ---------- rendered markup ----------

function client(...files) {
  const context = { Array, JSON, Math, Number, Object, String };
  context.window = context;
  for (const file of files) vm.runInNewContext(readFileSync(join(root, `public/js/${file}.js`), "utf8"), context);
  return context;
}

const OFF = { history: false, runs: false, lead: "Walking is what's on your record lately." };

test("the week ahead leads with what they do and keeps one way back", () => {
  const c = client("html-utils", "train-nav-client", "train-empty-client", "program-week-client");
  const view = { mode: "empty", groups: [], order: [] };
  assert.match(c.CairnProgramWeek.bodyHtml(view), /Build your plan<\/button> or .*draft a week/);
  const html = c.CairnProgramWeek.bodyHtml({ ...view, no_lifting: OFF });
  assert.match(html, /Walking is what's on your record lately\./);
  assert.match(html, /Want to start lifting\? Tell the coach/);
  assert.doesNotMatch(html, /Build your plan|draft a week/);
});

test("the deeper rows drop lifting words only for someone who does not lift", () => {
  const c = client("html-utils", "train-nav-client");
  c.CairnUi = { segmentedHtml: () => "" };
  const before = c.CairnTrainNav.deeperHtml("week", false);
  assert.match(before, /Estimated 1RM/);
  c.CairnTrainNav.setLifting({});
  assert.equal(c.CairnTrainNav.deeperHtml("week", false), before);
  c.CairnTrainNav.setLifting({ no_lifting: OFF });
  assert.doesNotMatch(c.CairnTrainNav.deeperHtml("week", false), /1RM|lift by lift|muscle/i);
  assert.equal(c.CairnTrainNav.deeperHtml("program", false), "");
});

test("Today offers no session to someone who does not lift", () => {
  const c = client("html-utils", "today-brief-client", "today-brief-signals-client");
  const read = { kind: "easy", headline: "Take it easy.", why: "Nothing due.", signals: {} };
  const options = { isToday: true, showPlan: false };
  assert.match(c.CairnTodayBrief.briefHtml(read, options), /Train anyway/);
  assert.doesNotMatch(c.CairnTodayBrief.briefHtml({ ...read, no_lifting: OFF }, options), /Train anyway/);
  const train = { ...read, kind: "train" };
  assert.match(c.CairnTodayBrief.briefHtml(train, options), /data-redirect="start-session"/);
  assert.doesNotMatch(c.CairnTodayBrief.briefHtml({ ...train, no_lifting: OFF }, options), /start-session/);
});

test("stone homes change only for someone who does not lift or run", () => {
  const c = client("stone-detail-model");
  c.CairnStackModel = { model: () => null };
  const subs = (key, read) => c.CairnStoneDetailModel.model(key, read).links.map((l) => l.sub).join(" | ");
  const usual = "Your race build, week by week | Your runs and what they add up to";
  assert.equal(subs("endurance", {}), usual);
  assert.equal(subs("endurance", { no_lifting: { ...OFF, runs: true } }), usual);
  assert.doesNotMatch(subs("endurance", { no_lifting: OFF }), /Your runs|Your race build/);
  assert.match(subs("strength", {}), /The program you are running/);
  assert.doesNotMatch(subs("strength", { no_lifting: OFF }), /lifts|program/i);
});
