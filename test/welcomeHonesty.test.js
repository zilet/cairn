// Two honesty rules of the first conversation:
//   - "I can't lift this month" starts no lifting week today, says so, and is never stored
//     as "I don't lift"; a narrower limit still gets a week shaped around it;
//   - a starting protein number is counted against a sensible weight, whatever the model said.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { db, repo } from "./_seed.js";
import {
  WELCOME_FOOD_LATER,
  WELCOME_REPLY_FALLBACKS,
  WELCOME_REPLY_NO_FUEL_FALLBACKS,
  WELCOME_REPLY_NO_LIFTING_FALLBACKS,
  WELCOME_REPLY_ON_HOLD_FALLBACKS,
  welcomeReplyFrom,
} from "../dist/coachOps.js";
import { buildOnboardPrompt } from "../dist/prompt/program.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import { liftingOnHold } from "../dist/repo/lifting-words.js";
import { proteinForDay, proteinReferenceWeightLb } from "../dist/repo/protein-reference.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("a pause from all lifting is read; a narrower limit, a wish to work around it and a plain lifter are not", () => {
  for (const text of [
    "I usually lift three days a week but I can't lift this month, sore shoulder. Want to keep muscle.",
    "I can’t lift right now.",
    "Doctor says I can't lift for 6 weeks.",
    "I'm not lifting right now, bad back.",
    "I'm taking a break from lifting until March.",
    "No lifting until I'm home from this trip. I lift Mon and Wed.",
    "Not able to lift with my sore shoulder.",
    "I train around 4 days a week but can't lift right now, sore back.",
  ])
    assert.equal(liftingOnHold(text), true, text);
  for (const text of [
    "I lift Mon Wed Fri. No overhead pressing, sore shoulder.",
    "I can't lift overhead this month.",
    "I can't lift heavy right now.",
    "I can't lift with my left arm.",
    "I can't lift on Mondays.",
    "Can't lift this month with my shoulder, but my legs are fine.",
    "I can't lift this month, sore shoulder. Something around it would be great.",
    "I can't lift this month. Build me a lifting plan anyway.",
    "Sometimes I can't lift for a week because of travel.",
    "I couldn't lift last month, now I'm back.",
    "What if I can't lift this month?",
    "I lift Monday, Wednesday and Friday and want to get stronger.",
    "I don't lift.",
    "",
  ])
    assert.equal(liftingOnHold(text), false, text);
});

test("the reply for a pause promises nothing for today, and may speak of later", () => {
  const from = (welcome_reply) => welcomeReplyFrom({ welcome_reply }, "2026-12-21", { onHold: true });
  assert.ok(
    WELCOME_REPLY_ON_HOLD_FALLBACKS.includes(from("Good to meet you. I'm putting a first week in place that respects the break from lifting."))
  );
  const honest = "Rest that shoulder. No lifting for now; when you're ready, I'll build your first week around your usual days.";
  assert.equal(from(honest), honest);
  for (const line of WELCOME_REPLY_ON_HOLD_FALLBACKS) {
    assert.equal(violatesReadingGrammar(line), null, line);
    assert.equal(from(line), line);
  }
  assert.match(buildOnboardPrompt("hi", { welcome: true }), /cannot for now/);
});

const FUEL = { both: { target_kcal: 2200, protein_g: 150 }, protein: { target_kcal: null, protein_g: 150 }, none: null };
const replyFor = (welcome_reply, opts) => welcomeReplyFrom({ welcome_reply }, "2026-12-21", opts);

test("a reply about food that is true is never touched", () => {
  const cases = [
    ["Good to meet you. I'm putting a first week and a starting food target in place.", FUEL.both],
    ["Good to meet you. I'm putting a first week and a starting food target in place.", FUEL.protein],
    ["Good to meet you. I'll leave lifting out, and I'm setting a protein target to start.", FUEL.protein],
    ["When you're new to this, simple is best, so I'm putting a starting food target in place.", FUEL.both],
    ["I'm putting a food target in place, and we can change it once you've lived with it.", FUEL.both],
    ["Good to meet you. I'm putting a first week in place. A food target can follow once you share your weight.", FUEL.none],
    ["Good to meet you. A first week is going in, and whenever you feel like sharing your weight, a food target can follow.", FUEL.none],
    ["Good to meet you. I won't set a food target yet. We can start gently with food.", FUEL.none],
    ["Your goal is to eat better, and I'll work from your days, your food and your sleep.", FUEL.none],
  ];
  for (const [text, fuel] of cases) assert.equal(replyFor(text, { fuel }), text);
});

test("a promised food target that was not set never reaches them, in any phrasing", () => {
  for (const text of [
    "I'm putting a first week and a starting food target in place for you. Both are only a starting point.",
    "I'm putting a simple first week in place, along with a starting food target that will get more specific as I learn more about you.",
    "I'll start you with a gentle calorie target and a first week.",
    "A first week is going in, with a starting point for food beside it.",
    "I'm setting some protein and calorie goals and a first week.",
    "I won't build lifting in yet and I'm putting a food target in place.",
  ])
    assert.notEqual(replyFor(text, { fuel: null }), text, text);
  const calories = "I'm putting a first week and a calorie target in place.";
  assert.notEqual(replyFor(calories, { fuel: FUEL.protein }), calories, "only protein was set");
  const waiting = "A first week is going in. A food target can follow once you share your weight.";
  assert.notEqual(replyFor(waiting, { fuel: FUEL.both }), waiting, "it is already set");
});

test("the floor says what was set for every week and food combination", () => {
  const weeks = { week: {}, none: { noLifting: true }, on_hold: { onHold: true } };
  const floors = { none: WELCOME_REPLY_NO_LIFTING_FALLBACKS, on_hold: WELCOME_REPLY_ON_HOLD_FALLBACKS };
  for (const [week, facts] of Object.entries(weeks))
    for (const [set, fuel] of Object.entries(FUEL))
      for (const hasWeight of [true, false])
        for (let day = 10; day < 20; day++) {
          const line = welcomeReplyFrom({}, `2026-12-${day}`, { ...facts, fuel, hasWeight });
          const where = `${week}/${set}/${hasWeight}: ${line}`;
          assert.equal(violatesReadingGrammar(line), null, where);
          assert.equal(replyFor(line, { ...facts, fuel, hasWeight }), line, `passes its own check: ${where}`);
          const floor = floors[week] ?? (set === "none" ? WELCOME_REPLY_NO_FUEL_FALLBACKS : WELCOME_REPLY_FALLBACKS);
          assert.ok(floor.some((f) => line.startsWith(f)), where);
          const later = WELCOME_FOOD_LATER[hasWeight ? "has_weight" : "needs_weight"].some((l) => line.endsWith(l));
          assert.equal(later, set === "none", where);
          assert.doesNotMatch(line, /you (?:must|need to|should)/i);
        }
});

test("welcome with no weight given: the week lands, no food target is claimed, in the reply, the phase and Ask", () => {
  const promise = "Good to meet you. I'm putting a first week and a starting food target in place for you.";
  const run = (fuel_start, profile) =>
    isolated(
      { ...REPLY, profile: { ...REPLY.profile, ...profile }, welcome_reply: promise, fuel_start },
      `repo.setSettings({ lead_mode: "lead" });
       const metas = [];
       const r = await ops.welcomeCoach("coach", "I lift Monday, Wednesday and Friday.", { onPhase: (p, meta) => metas.push(meta) });
       return { r, replies: metas.map((m) => m?.reply).filter(Boolean), chat: repo.listChatMessages(5).at(-1).content };`
    );
  const none = run({ target_kcal: null, protein_g: null, why: "" }, { weight_lb: null });
  assert.equal(none.r.fuel_state, "none");
  assert.equal(none.r.week_state, "applied");
  assert.match(none.r.reply, /first week/);
  assert.match(none.r.reply, /food target.*weight/i);
  assert.ok(none.replies.length && none.replies.every((reply) => reply === none.r.reply));
  assert.equal(none.chat, none.r.reply);
  const protein = run({ target_kcal: null, protein_g: 150, why: "Near your weight." }, { weight_lb: 180 });
  assert.equal(protein.r.fuel.target_kcal, null);
  assert.equal(protein.r.reply, promise, "a protein target is a real target");
});

test("protein counts against body weight, capped only when there is a good deal to lose", () => {
  const lb = (p) => Math.round(proteinReferenceWeightLb({ losing: true, ...p }));
  assert.equal(lb({ weight_lb: 175, height_cm: 180 }), 175, "a lean lifter's own weight");
  assert.equal(lb({ weight_lb: 175, height_cm: 178, goal_weight_lb: 162 }), 175, "an ordinary cut is untouched");
  assert.equal(lb({ weight_lb: 150, height_cm: 178, goal_weight_lb: 110 }), 150, "a low goal never lowers someone lean");
  assert.equal(lb({ weight_lb: 210, height_cm: 178 }), 192);
  assert.equal(lb({ weight_lb: 260, height_cm: 178, goal_weight_lb: 180 }), 198, "the goal is the anchor");
  assert.equal(lb({ weight_lb: 215, height_cm: 178, lean_end_body_fat_pct: 12 }), 215, "measured muscle is not fat");
  assert.equal(lb({ weight_lb: 260 }), 260, "no height: nothing to judge by");
  assert.equal(lb({ weight_lb: 200, height_cm: 178, goal_weight_lb: 165, losing: false }), 200, "holding steady keeps their weight");
  assert.equal(lb({ weight_lb: 300, height_cm: 178, losing: false }), 210);
  assert.equal(proteinForDay(1, { weight_lb: 210, height_cm: 178, losing: true }, true), 139);
  for (const height_cm of [70, 1.78, 5.1, 700])
    assert.equal(lb({ weight_lb: 210, height_cm }), 210, `a height of ${height_cm} cm is unknown, never a tiny number`);
  // Losing weight never raises the number.
  let last = Infinity;
  for (let weight = 260; weight >= 150; weight--) {
    const g = proteinForDay(1, { weight_lb: weight, height_cm: 178, goal_weight_lb: 170, losing: true }, false);
    assert.ok(g <= last);
    last = g;
  }
});

test("a measured lean read eases the cap off gradually, for either sex however it is written", () => {
  const g = (fat, more = {}) =>
    proteinForDay(1, { weight_lb: 230, height_cm: 178, goal_weight_lb: 180, losing: true, lean_end_body_fat_pct: fat, ...more }, false);
  assert.equal(g(null), 198);
  assert.equal(g(20), 230);
  assert.equal(g(28), 198);
  assert.equal(g(40), 198);
  for (let fat = 5; fat < 45; fat += 0.5) {
    assert.ok(g(fat) <= 230 && g(fat) >= 198, "only ever a cap");
    assert.ok(g(fat) - g(fat + 0.5) >= 0 && g(fat) - g(fat + 0.5) <= 3, `no jump at ${fat}`);
  }
  for (const sex of ["female", "Female", "F", " f "]) assert.equal(g(28, { sex }), 230, sex);
  for (const sex of ["male", "M", null]) assert.equal(g(28, { sex }), 198, String(sex));
});

test("a stored no-lifting fact beside a live plan leaves the protein number alone", () => {
  repo.setProfile({ sex: "male", age: 41, height_cm: 180, weight_lb: 180, goal_mode: "maintain" });
  repo.savePlanDay(1, "Push", "Push", [{ exercise: "Barbell Bench Press", sets: 3, rep_low: 6, rep_high: 8 }]);
  const protein = () => repo.computeGoalCheck().recommended.protein_g;
  const before = protein();
  repo.setProfile({ training_intent: { strength_role: "none" } });
  assert.equal(protein(), before);
  db.exec("DELETE FROM plan_items");
  assert.ok(protein() < before);
});

test("the goal check and what a write is held to use the same number", () => {
  const protein = (p) => {
    repo.setProfile({ sex: "male", age: 41, activity_factor: 1.5, goal_date: null, goal_weight_lb: null, training_intent: null, ...p });
    return repo.computeGoalCheck().recommended.protein_g;
  };
  assert.equal(
    protein({ weight_lb: 210, height_cm: 178, goal_mode: "lose", training_intent: { strength_role: "none" } }),
    125
  );
  assert.equal(repo.setNutritionTarget({ target_kcal: 2100, protein_g: 100 }).protein_g, 125, "never the 1 g per lb of all of him");
  db.exec("DELETE FROM nutrition_targets");
  assert.equal(protein({ weight_lb: 175, height_cm: 180, goal_mode: "gain" }), 145);
  assert.equal(protein({ weight_lb: 175, height_cm: 180, goal_mode: "maintain" }), 125);
  assert.equal(protein({ weight_lb: 175, height_cm: 180, goal_mode: "lose", goal_weight_lb: 165 }), 140);
});

const DAYS = [
  { day_number: 1, name: "Legs and pulls", focus: "full", items: [{ exercise: "Goblet Squat", sets: 3, rep_low: 8, rep_high: 10, target_weight: null }] },
];
const REPLY = {
  about_me: "Lifts three days a week.",
  profile: { sex: null, age: 45, height_cm: null, weight_lb: 180, goal_weight_lb: null, goal_date: null, days_per_week: 3 },
  goal: "maintain",
  lifting: null,
  lift_days: [1, 3, 5],
  supplements: [],
  memories: [],
  context_events: [],
  movement_considerations: [],
  welcome_reply: "Good to meet you. I'm putting a first week in place that respects the break from lifting.",
  fuel_start: { target_kcal: 2500, protein_g: 170, why: "About 0.95 g per lb." },
  summary: "One day.",
  days: DAYS,
};
const PAUSED = "I usually lift Monday, Wednesday and Friday but I can't lift this month, sore shoulder. Want to keep muscle.";

function isolated(reply, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-nolift-"));
  try {
    const file = path.join(dir, "reply.json");
    fs.writeFileSync(file, JSON.stringify(reply));
    const config = path.join(dir, "agents.json");
    fs.writeFileSync(
      config,
      JSON.stringify({ coach: { command: "sh", args: ["-c", `cat '${file}'`], input: "arg", env_required: [] } })
    );
    const url = (rel) => JSON.stringify(pathToFileURL(path.join(root, "dist", rel)).href);
    const script = `
      import * as repo from ${url("repo.js")};
      import * as ops from ${url("coachOps.js")};
      import { db } from ${url("db.js")};
      import { firstWeekStatus } from ${url("repo/first-week.js")};
      import { localDateISO } from ${url("repo/shared.js")};
      import { setAgentRunSink } from ${url("agents.js")};
      setAgentRunSink((r) => repo.recordAgentRun(r)); // the server wires this at boot (scheduler.ts)
      const phases = [];
      const hooks = { onPhase: (p) => phases.push(p) };
      const runs = () => db.prepare("SELECT op FROM agent_runs ORDER BY id").all().map((r) => r.op);
      const out = await (async () => { ${body} })();
      process.stdout.write("===RESULT===" + JSON.stringify(out));
      process.exit(0);`;
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: root,
      env: { ...process.env, AGENTS_CONFIG: config, DATA_DIR: dir, DB_PATH: path.join(dir, "cairn.db") },
      encoding: "utf8",
      timeout: 120_000,
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout.split("===RESULT===").at(-1));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("welcome, a pause: nothing is composed, the reply says so, the usual days are kept", () => {
  const out = isolated(
    REPLY,
    `const r = await ops.welcomeCoach("coach", ${JSON.stringify(PAUSED)}, hooks);
     return { r, phases, runs: runs(), plan: repo.getPlan().length, proposals: repo.listProposals(10).length,
       none: repo.statesNoLifting(), days: repo.getStrengthSchedule()?.days.map((d) => d.dow), week: firstWeekStatus() };`
  );
  assert.equal(out.r.ok, true, JSON.stringify(out.r));
  assert.equal(out.r.week_state, "on_hold");
  assert.ok(WELCOME_REPLY_ON_HOLD_FALLBACKS.includes(out.r.reply), out.r.reply);
  assert.deepEqual(out.runs, ["onboard"]);
  assert.equal(out.phases.includes("building your first week"), false);
  assert.equal(out.plan + out.proposals, 0);
  assert.equal(out.none, false, "a pause is never 'I don't lift'");
  assert.deepEqual(out.days, [1, 3, 5]);
  assert.equal(out.week.state, "none", "no failure notice");
  assert.equal(out.r.fuel.protein_g, 130);
});

test("welcome, a pause: a resume and a handed-off week respect it, and asking for a week still works", () => {
  const out = isolated(
    REPLY,
    `const text = ${JSON.stringify(PAUSED)};
     const resumed = await ops.welcomeCoach("coach", text, hooks, { resume: { step: "week" } });
     const { enqueueAgentJob } = await import(${JSON.stringify(pathToFileURL(path.join(root, "dist/agentJobs.js")).href)});
     const job = repo.createAgentJob({ kind: "compose_week", agent: "coach", input: { instruction: text, explicit_request: true } });
     enqueueAgentJob(job.id);
     for (let i = 0; i < 400 && !["done", "error"].includes(repo.getAgentJob(job.id).status); i++) await new Promise((r) => setTimeout(r, 10));
     const settled = repo.getAgentJob(job.id);
     const automatic = runs().length;
     const asked = await ops.composeWeek("coach", "I can't lift this month, but give me a week.");
     return { resumed, status: settled.status, job: settled.result, week: firstWeekStatus(), automatic, asked: asked.days };`
  );
  assert.equal(out.resumed.week_state, "on_hold");
  assert.ok(WELCOME_REPLY_ON_HOLD_FALLBACKS.some((line) => out.resumed.reply.startsWith(line)), out.resumed.reply);
  assert.match(out.resumed.reply, /food target.*weight/i, "nothing was set, and it says so");
  assert.equal(out.status, "done");
  assert.equal(out.job.skipped, "lifting_on_hold");
  assert.equal(out.week.state, "none");
  assert.equal(out.automatic, 0);
  assert.equal(out.asked, 1);
});

test("welcome, a narrower limit: the week is composed around it", () => {
  const out = isolated(
    { ...REPLY, welcome_reply: "Good to meet you. I'm putting a first week in place with no overhead pressing." },
    `repo.setSettings({ lead_mode: "lead" });
     const r = await ops.welcomeCoach("coach", "I lift Monday, Wednesday and Friday. No overhead pressing, sore shoulder.", hooks);
     return { r, runs: runs() };`
  );
  assert.deepEqual(out.runs, ["onboard", "welcome_week"]);
  assert.equal(out.r.week_state, "applied");
  assert.match(out.r.reply, /no overhead pressing/);
});

test("welcome fuel: the protein number is the one Cairn counts, never the model's", () => {
  const start = (profile, fuel_start, extra, text) =>
    isolated(
      { ...REPLY, lift_days: [], ...extra, profile: { ...REPLY.profile, ...profile }, fuel_start },
      `const r = await ops.welcomeCoach("coach", ${JSON.stringify("TEXT")}, hooks);
       return { fuel: r.fuel, note: repo.getLatestNutritionTarget().note };`.replace('"TEXT"', JSON.stringify(text))
    );
  const walker = start(
    { age: 52, weight_lb: 210, height_cm: 178 },
    { target_kcal: 2100, protein_g: 210, why: "210 g is 1 g per lb." },
    { goal: "lose", lifting: "no" },
    "I'm 52, about 210 lb and 5'10. I'd like to lose some belly fat. I don't lift weights."
  );
  assert.equal(walker.fuel.protein_g, 125);
  assert.doesNotMatch(walker.note, /210 g/, "the reason never quotes a number that was not kept");
  const lifter = start(
    { age: 41, weight_lb: 175 },
    { target_kcal: 2800, protein_g: 175, why: "About 1 g per lb." },
    { goal: "gain" },
    "41, 175 lb, I lift Monday, Wednesday and Friday and want to get stronger."
  );
  assert.equal(lifter.fuel.protein_g, 145);
  assert.doesNotMatch(lifter.note, /About 1 g per lb/);
  const wild = start({ age: 41, weight_lb: 175 }, { target_kcal: 2800, protein_g: 350, why: null }, { goal: "gain" }, "I lift.");
  assert.equal(wild.fuel.protein_g, 145);
});
