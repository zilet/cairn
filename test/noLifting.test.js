// "I don't lift" (training_intent.strength_role "none"): the fact, who may set it, what
// the first run and the automatic paths do with it, and — the other half — that nothing
// at all changes for someone who never said it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { repo } from "./_seed.js";
import {
  WELCOME_REPLY_NO_LIFTING_FALLBACKS,
  applyOnboardParsed,
  emptyOnboardApplied,
  welcomeReplyFrom,
} from "../dist/coachOps.js";
import { ONBOARD_SCHEMA } from "../dist/agent-contracts.js";
import { normalizeChatAction } from "../dist/chatActions.js";
import { applyChatActions, chatActionGates, chatLiftingNote } from "../dist/chatTurns.js";
import {
  LIFTING_NONE_UNGROUNDED_VARIANTS,
  LIFTING_YES_UNGROUNDED_VARIANTS,
  groundReply,
} from "../dist/chatGrounding.js";
import { runCaseConference } from "../dist/domain/brain/case-conference.js";
import { buildChatPrompt } from "../dist/prompt/chat.js";
import { buildWeekComposePrompt } from "../dist/prompt/coach.js";
import { buildOnboardPrompt } from "../dist/prompt/program.js";
import { renderDiscipline } from "../dist/prompt/shared.js";
import { liftingStatement } from "../dist/repo/lifting-words.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import {
  automaticLiftingStandsDown,
  getTrainingIntent,
  isStrengthLedIntent,
  mergeTrainingIntent,
  normalizeTrainingIntent,
  statesNoLifting,
} from "../dist/repo/training-intent.js";
import { personRouter } from "../dist/routes/person.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stored = () => JSON.parse(repo.getProfile()?.training_intent_json ?? "null");
const sha = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const NONE = { priorities: [], strength_role: "none" };
// renderDiscipline for one fixed athlete, hashed from the build before this field existed.
const PINNED_DISCIPLINE = ["8f47f6684d091e3f", "850ab66453c77525", "11485b71adbd4da8"];
const ORDER = { priorities: ["longevity", "strength", "muscle"], endurance_role: "none", endurance_capacity: null };

// ---------- unset: nothing moves ----------

test("unset: getTrainingIntent returns exactly the shape it always did", () => {
  repo.setProfile({ primary_discipline: "strength", goal_mode: "maintain" });
  assert.deepEqual(getTrainingIntent(), {
    priorities: ["strength", "muscle", "longevity"],
    endurance_role: "none",
    endurance_capacity: null,
    source: "derived",
  });
  repo.setProfile({ training_intent: { priorities: ["muscle", "strength"], endurance_role: "supporting" } });
  assert.equal(
    repo.getProfile().training_intent_json,
    '{"priorities":["muscle","strength"],"endurance_role":"supporting","endurance_capacity":null}'
  );
  assert.deepEqual(getTrainingIntent(), {
    priorities: ["muscle", "strength"],
    endurance_role: "supporting",
    endurance_capacity: null,
    source: "explicit",
  });
  assert.equal(isStrengthLedIntent(getTrainingIntent()), true);
  // Any other word for the key is not stored, and an order is still required without it.
  for (const strength_role of ["primary", "supporting", "", 0, true])
    assert.deepEqual(normalizeTrainingIntent({ ...ORDER, strength_role }), ORDER);
  assert.equal(normalizeTrainingIntent({ endurance_role: "none" }), null);
  assert.equal(normalizeTrainingIntent({ priorities: [], endurance_role: "none" }), null);
});

test("unset: the prompts carry the bytes they carried before the field existed", () => {
  const ctx = {
    profile: { age: 41, primary_discipline: "strength" },
    training_intent: { ...ORDER, source: "explicit" },
    memory: [],
  };
  assert.deepEqual(
    ["training", "nutrition", "day"].map((focus) => sha(renderDiscipline(ctx, focus))),
    PINNED_DISCIPLINE
  );
  // A profile write stamps the clock into DATA; nothing else may move.
  const compose = () =>
    buildWeekComposePrompt("Three days, please.").replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+Z)?/g, "<stamp>");
  repo.setProfile({});
  const before = compose();
  assert.doesNotMatch(before, /strength_role|DO NOT LIFT/);
  repo.setProfile({ training_intent: { strength_role: "none" } });
  assert.match(compose(), /THEY SAID THEY DO NOT LIFT/);
  repo.setProfile({ training_intent: { strength_role: null } });
  assert.equal(compose(), before, "clearing it leaves no trace");
});

test("unset: an ordinary chat turn's prompt says nothing about it", () => {
  for (const message of ["How did my squats look?", "I lift on Tuesdays", "Can't lift this month, sore shoulder"])
    assert.equal(chatLiftingNote(chatActionGates({ message })), null, message);
  assert.doesNotMatch(buildChatPrompt([], "How did my squats look?"), /strength_role/);
});

// ---------- the fact ----------

test("'I don't lift' alone is stored as only that, and the rest stays the derived view", () => {
  repo.setProfile({ primary_discipline: "strength", goal_mode: "lose", training_intent: { strength_role: "none" } });
  assert.deepEqual(stored(), NONE, "no priorities or role they never stated");
  const intent = getTrainingIntent();
  assert.equal(intent.strength_role, "none");
  assert.equal(intent.source, "derived", "an order nobody stated is not explicit");
  assert.deepEqual(intent.priorities, ["leanness", "longevity"]);
  assert.equal(isStrengthLedIntent({ ...intent, source: "explicit" }), false);
  assert.equal(statesNoLifting(), true);
});

test("later writes keep it, a stated order survives it, lifting weekdays end it", () => {
  repo.setProfile({ training_intent: ORDER });
  repo.setProfile({ training_intent: { strength_role: "none" } });
  assert.deepEqual(stored().priorities, ORDER.priorities, "their stated order stands");
  assert.equal(getTrainingIntent().source, "explicit");
  repo.setProfile({ training_intent: { priorities: ["endurance"], endurance_role: "primary" } });
  assert.equal(stored().strength_role, "none", "a form that saves the order does not make them a lifter");
  repo.setProfile({ strength_schedule: { days: [] } });
  assert.equal(statesNoLifting(), true, "clearing the lifting days is not lifting");
  repo.setProfile({ strength_schedule: { days: [{ dow: 2 }] } });
  assert.equal(statesNoLifting(), false);
  assert.deepEqual(stored().priorities, ["endurance"]);
  repo.setProfile({ training_intent: { strength_role: "none" } });
  repo.setProfile({ training_intent: null });
  assert.equal(repo.getProfile().training_intent_json, null);
});

test("merge: clearing leaves what was stated, an unreadable write changes nothing", () => {
  const order = JSON.stringify(ORDER);
  assert.equal(mergeTrainingIntent({ strength_role: null }, order), order);
  assert.equal(mergeTrainingIntent({ strength_role: null }, JSON.stringify(NONE)), null);
  assert.equal(mergeTrainingIntent("garbage", order), order);
  assert.equal(mergeTrainingIntent({ priorities: [] }, order), order);
  assert.equal(
    mergeTrainingIntent({ strength_role: "none", endurance_capacity: { sport: "" } }, order),
    JSON.stringify({ priorities: ORDER.priorities, endurance_role: "none", strength_role: "none" })
  );
});

test("PUT /training-intent takes the fact alone and still refuses half an order", () => {
  const layer = personRouter.stack.find((l) => l.route?.path === "/training-intent" && l.route.methods.put);
  const put = (body) => {
    const out = { status: 200 };
    const res = { status: (n) => ((out.status = n), res), json: (b) => ((out.body = b), res) };
    layer.route.stack.at(-1).handle({ body }, res);
    return out;
  };
  assert.equal(put({ strength_role: "none" }).body.intent.strength_role, "none");
  const cleared = put({ strength_role: null });
  assert.equal(cleared.status, 200);
  assert.equal(Object.hasOwn(cleared.body.intent, "strength_role"), false);
  for (const bad of [{ priorities: ["strength"] }, { strength_role: "primary" }, { priorities: ["strength"], strength_role: null }])
    assert.equal(put(bad).status, 400, JSON.stringify(bad));
});

// ---------- chat, and the reply held to what landed ----------

const say = (message, actions, extra = {}) => applyChatActions({ actions }, { agent: "stub", message, ...extra });
const ground = (reply, message, applied) => groundReply({ reply, applied, ctx: { message, proposedReply: reply } });

test("chat: 'I don't lift' sets it, 'I've started lifting' clears it, and the replies hold", () => {
  const set = say("I don't lift.", [{ type: "set_training_intent", strength_role: "none" }]);
  assert.deepEqual(stored(), NONE);
  assert.deepEqual(set.droppedGoalFields, [], "no goal was asked for, so none is reported unsaved");
  for (const reply of [
    "Noted — you don't lift. I'll leave lifting out and work with your runs.",
    "I've saved that you don't lift.",
    "I've noted that.",
  ])
    assert.equal(ground(reply, "I don't lift.", set.applied).reply, reply);
  assert.notEqual(
    ground("I've set your new goal.", "I don't lift.", set.applied).reply,
    "I've set your new goal.",
    "the lifting fact never grounds a goal claim"
  );

  assert.equal(chatLiftingNote(chatActionGates({ message: "I've started lifting!" })), "lifts");
  const cleared = say("I've started lifting!", [{ type: "set_training_intent", strength_role: null }]);
  assert.equal(repo.getProfile().training_intent_json, null);
  const welcomeBack = "Got it, you're lifting now. I've cleared the note that you don't lift.";
  assert.equal(ground(welcomeBack, "I've started lifting!", cleared.applied).reply, welcomeBack);
});

test("chat: naming lifting weekdays clears it too", () => {
  repo.setProfile({ training_intent: { strength_role: "none" } });
  const { applied } = say("I lift Tuesday and Thursday now.", [
    { type: "set_strength_schedule", days: [{ dow: 2 }, { dow: 4 }] },
  ]);
  assert.equal(statesNoLifting(), false);
  const reply = "Noted, you're lifting Tuesday and Thursday.";
  assert.equal(ground(reply, "I lift Tuesday and Thursday now.", applied).reply, reply);
});

test("chat: a pause, a question or the model's own reading never sets it, and the claim is corrected", () => {
  for (const message of ["Can't lift this month, sore shoulder.", "What if I don't lift?", "I ran 5k today."]) {
    const { applied } = say(message, [{ type: "set_training_intent", strength_role: "none" }]);
    assert.equal(statesNoLifting(), false, message);
    const out = ground("Noted, you don't lift. Rest up.", message, applied).reply;
    assert.ok(LIFTING_NONE_UNGROUNDED_VARIANTS.some((v) => out.includes(v)), out);
    assert.match(out, /Rest up\./);
  }
  // A clear the words do not carry stays refused, and the reply says what still holds.
  repo.setProfile({ training_intent: { strength_role: "none" } });
  const { applied } = say("I ran 5k today.", [{ type: "set_training_intent", strength_role: null }]);
  assert.equal(statesNoLifting(), true);
  const out = ground("Got it, you're lifting now.", "I ran 5k today.", applied).reply;
  assert.ok(LIFTING_YES_UNGROUNDED_VARIANTS.includes(out), out);
});

test("chat: the correction names words that really save it, and a pause may still be answered", () => {
  for (const line of LIFTING_NONE_UNGROUNDED_VARIANTS)
    assert.equal(liftingStatement(line.match(/"(I don't lift)"/)[1]), "none");
  for (const line of LIFTING_YES_UNGROUNDED_VARIANTS)
    assert.equal(liftingStatement(line.match(/"(I've started lifting)"/)[1]), "lifts");
  const reply = "Got it, no lifting this month while that settles.";
  assert.equal(ground(reply, "Can't lift this month, sore shoulder.", []).reply, reply);
});

test("chat: the priorities half keeps its own goal gate", () => {
  const both = { type: "set_training_intent", priorities: ["endurance"], endurance_role: "primary", strength_role: "none" };
  say("I don't lift.", [both]);
  assert.deepEqual(stored(), NONE, "an order they did not state is not saved beside it");
  say("I don't lift. My priorities are endurance and longevity.", [both]);
  assert.deepEqual(stored().priorities, ["endurance"]);
  assert.equal(normalizeChatAction({ type: "set_training_intent" }), null);
});

test("chat: a bare no to the coach's own question, and an asked-for lifting week, both read", () => {
  const priorAssistant = { message: "Good. Do you lift at all?" };
  say("No.", [{ type: "set_training_intent", strength_role: "none" }], { priorAssistant });
  assert.equal(statesNoLifting(), true);
  say("Build me a lifting plan and add it to my program.", [
    {
      type: "plan_restructure",
      summary: "One lifting day",
      days: [{ day_number: 1, name: "Full body", items: [{ exercise: "Goblet Squat", sets: 3, rep_low: 8, rep_high: 10 }] }],
    },
  ]);
  assert.equal(statesNoLifting(), false, "their request for a lifting week always wins");
});

// ---------- the onboarding extraction ----------

test("onboarding: the field is named in the schema and the prose, and only their words apply it", () => {
  assert.ok(ONBOARD_SCHEMA.properties.lifting, "constrained decoding drops an unnamed field");
  for (const opts of [{}, { welcome: true }]) assert.match(buildOnboardPrompt("hi", opts), /"lifting": "no" \| null/);
  const run = (raw, parsed) => {
    repo.setProfile({ training_intent: null, strength_schedule: { days: [] } });
    const applied = emptyOnboardApplied();
    applyOnboardParsed(parsed, applied, { raw });
    return { none: statesNoLifting(), applied };
  };
  assert.deepEqual(run("I run and don't lift.", { lifting: "no" }).applied.lifting, "no");
  assert.equal(run("Weights aren't my thing, I mostly swim.", { lifting: "no" }).none, true);
  assert.equal(run("I run and don't lift.", { lifting: null }).none, false, "the extraction has to say it too");
  assert.equal(run("Can't lift this month, sore shoulder.", { lifting: "no" }).none, false);
  assert.equal(run("I don't lift yet but I want to start lifting.", { lifting: "no" }).none, false);
  assert.equal(run("Gym Mon and Wed.", { lifting: "no", lift_days: [1, 3] }).none, false);
  assert.equal(Object.hasOwn(run("I like hiking.", { lifting: null }).applied, "lifting"), false);
});

test("onboarding on an install with a plan: only an outright statement applies, and the plan stays", () => {
  repo.savePlanDay(1, "Push", "Push", [{ exercise: "Barbell Bench Press", sets: 3, rep_low: 6, rep_high: 8 }]);
  applyOnboardParsed({ lifting: "no" }, emptyOnboardApplied(), { raw: "Weights aren't really my thing." });
  assert.equal(statesNoLifting(), false);
  applyOnboardParsed({ lifting: "no" }, emptyOnboardApplied(), { raw: "I don't lift anymore." });
  assert.equal(statesNoLifting(), true);
  assert.equal(repo.getPlanDay(1).items.length, 1);
  assert.equal(automaticLiftingStandsDown(), false, "an existing plan keeps being coached");
});

test("the coach's first words promise no week to someone who does not lift", () => {
  const from = (welcome_reply) => welcomeReplyFrom({ welcome_reply }, "2026-12-20", { noLifting: true });
  for (const promise of [
    "Thanks, that's clear. I'm putting a first week and a food target in place for you.",
    "Good to meet you. I'll set up two strength sessions to support your running.",
  ])
    assert.ok(WELCOME_REPLY_NO_LIFTING_FALLBACKS.includes(from(promise)), promise);
  const honest = "Good to meet you. I won't build a lifting plan; I'll work from your walks, your food and your sleep.";
  assert.equal(from(honest), honest);
  for (const line of WELCOME_REPLY_NO_LIFTING_FALLBACKS) {
    assert.equal(violatesReadingGrammar(line), null, line);
    assert.equal(from(line), line, "the floor passes its own check");
  }
});

// ---------- the welcome, end to end, against a canned agent ----------

const DAYS = [
  { day_number: 1, name: "Full body", focus: "full", items: [{ exercise: "Goblet Squat", sets: 3, rep_low: 8, rep_high: 10, target_weight: null }] },
];
const REPLY = {
  about_me: "Runs a few times a week.",
  profile: { sex: null, age: 44, height_cm: null, weight_lb: 160, goal_weight_lb: null, goal_date: null, days_per_week: null },
  goal: "maintain",
  lifting: "no",
  lift_days: [],
  supplements: [],
  memories: [],
  context_events: [],
  movement_considerations: [],
  welcome_reply: "Good to meet you. I'll leave lifting out and work from your runs, your food and how you sleep.",
  fuel_start: { target_kcal: 2200, protein_g: 120, why: "Around maintenance for your weight." },
  summary: "One day.",
  days: DAYS,
};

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

test("welcome, no lifting: no week is composed, nothing reads as a failure, the named runs still show", () => {
  const out = isolated(
    { ...REPLY, endurance_schedule: { days: [{ dow: 2, kind: "easy" }, { dow: 0, kind: "long" }] }, endurance_goal: { mode: "standing", label: "10k-ready", weekly_km: 20 } },
    `const r = await ops.welcomeCoach("coach", "I don't lift. I run Tuesday and a long run on Sunday, to stay 10k-ready.", hooks);
     return { r, phases, runs: runs(), plan: repo.getPlan().length, proposals: repo.listProposals(10).length,
       why: repo.dayRead(localDateISO()).why };`
  );
  assert.equal(out.r.ok, true, JSON.stringify(out.r));
  assert.equal(out.r.week_state, "none");
  assert.equal(out.r.applied.lifting, "no");
  assert.equal(out.r.reply, REPLY.welcome_reply);
  assert.deepEqual(out.runs, ["onboard"], "the composer never ran");
  assert.equal(out.phases.includes("building your first week"), false);
  assert.equal(out.plan + out.proposals, 0);
  assert.ok(out.r.week.length > 0 && out.r.week.every((d) => d.day_number === null && d.run), JSON.stringify(out.r.week));
  assert.deepEqual([...new Set(out.r.week.map((d) => d.dow))].sort(), [0, 2]);
  assert.equal(out.r.fuel_state, "set", "the starting food target does not depend on lifting");
  assert.doesNotMatch(out.why, /first week|training for/i);
});

test("welcome, no lifting: a resume after a restart and a handed-off week both respect it", () => {
  const out = isolated(
    REPLY,
    `const { composeWeek } = ops;
     repo.setProfile({ training_intent: { strength_role: "none" } });
     const resumed = await ops.welcomeCoach("coach", "I don't lift.", hooks, { resume: { step: "week", reply: "Hello again." } });
     const { enqueueAgentJob } = await import(${JSON.stringify(pathToFileURL(path.join(root, "dist/agentJobs.js")).href)});
     const job = repo.createAgentJob({ kind: "compose_week", agent: "coach", input: { instruction: "I don't lift.", explicit_request: true } });
     enqueueAgentJob(job.id);
     for (let i = 0; i < 400 && !["done", "error"].includes(repo.getAgentJob(job.id).status); i++) await new Promise((r) => setTimeout(r, 10));
     const settled = repo.getAgentJob(job.id);
     const automatic = runs().length;
     const asked = await composeWeek("coach", "Build me a lifting week.");
     return { resumed, status: settled.status, job: settled.result, week: firstWeekStatus(), automatic, asked: asked.days,
       still: repo.statesNoLifting() };`
  );
  assert.equal(out.resumed.week_state, "none");
  assert.equal(out.resumed.reply, "Hello again.");
  assert.equal(out.status, "done");
  assert.equal(out.job.skipped, "no_lifting");
  assert.equal(out.week.state, "none", "no failure notice");
  assert.equal(out.automatic, 0);
  assert.equal(out.asked, 1, "their own request for a lifting week always runs");
  assert.equal(out.still, false);
});

test("welcome, a lifter's path is what it was: composed, landed, no new key", () => {
  const { lifting: _no, ...lifter } = REPLY;
  const out = isolated(
    { ...lifter, lift_days: [1], welcome_reply: "Good to meet you. I'm putting a first week in place around your Mondays." },
    `repo.setSettings({ lead_mode: "lead" });
     const r = await ops.welcomeCoach("coach", "I lift on Mondays.", hooks);
     return { r, phases, runs: runs(), intent: repo.getProfile().training_intent_json };`
  );
  assert.equal(out.r.week_state, "applied");
  assert.equal(out.r.reply, "Good to meet you. I'm putting a first week in place around your Mondays.");
  assert.deepEqual(out.runs, ["onboard", "welcome_week"]);
  assert.ok(out.phases.includes("building your first week"));
  assert.equal(Object.hasOwn(out.r.applied, "lifting"), false);
  assert.equal(out.intent, null);
});

test("welcome, a sore shoulder this month is still a lifter: the week is composed", () => {
  const out = isolated(
    REPLY,
    `const r = await ops.welcomeCoach("coach", "Can't lift this month, sore shoulder. Otherwise I train three days.", hooks);
     return { runs: runs(), none: repo.statesNoLifting(), state: r.week_state };`
  );
  assert.equal(out.none, false);
  assert.deepEqual(out.runs, ["onboard", "welcome_week"]);
  assert.notEqual(out.state, "none");
});

// ---------- the automatic paths ----------

test("the legacy weekly review drafts nothing for them, and still drafts for everyone else", () => {
  const body = (none) => `
     const callbacks = [];
     globalThis.setInterval = (fn) => (callbacks.push(fn), { unref() {} });
     globalThis.setTimeout = ((real) => (fn, ms, ...a) => (ms >= 10_000 ? { unref() {} } : real(fn, ms, ...a)))(globalThis.setTimeout);
     const now = new Date();
     repo.setSettings({ coach_enabled: true, proactive_enabled: false, coach_day: now.getDay(), coach_hour: now.getHours() });
     ${none ? 'repo.setProfile({ training_intent: { strength_role: "none" } });' : ""}
     const { startScheduler } = await import(${JSON.stringify(pathToFileURL(path.join(root, "dist/scheduler.js")).href)});
     startScheduler();
     repo.setAppState("coach_last_slot", ""); // a fresh install starts with this week's slot already taken
     await callbacks[0]();
     return { runs: runs().filter((op) => op === "coach_draft").length, proposals: repo.listProposals(10).length };`;
  assert.deepEqual(isolated(REPLY, body(true)), { runs: 0, proposals: 0 });
  const everyoneElse = isolated(REPLY, body(false));
  assert.equal(everyoneElse.runs, 1);
  assert.equal(everyoneElse.proposals, 1);
});

test("a conference may advise and set food for them, but never drafts a lifting week", async () => {
  const conference = (revision) =>
    runCaseConference(
      "stub",
      { question: "Anything to change?", domains: ["training", "recovery"], optimizes: [], parks: [] },
      {
        context: () => ({ profile: {}, context_events: [], directives: [], health_focus: { priorities: [] } }),
        specialistRun: async (_agent, _prompt, domain) => ({
          domain,
          recommendation: "Add some lifting.",
          rationale: "Nothing is on the plan yet.",
          evidence_keys: [`${domain}:evidence`],
          risks: [],
          contraindications: [],
          uncertainties: [],
          expected_outcomes: [],
          autonomy_ceiling: "announce",
        }),
        conductorRun: async () => ({
          kind: "case_conference",
          domain: "training",
          summary: "Start with one full-body day.",
          rationale: "A plan would give the week shape.",
          risk_class: "low",
          reversible: true,
          autonomy_tier: "announce",
          parallel_actions: [],
          resolved_conflicts: [],
          deferred: [],
          expectations: [],
          review_window: "two weeks",
          user_explanation: "One day to begin with.",
          revision,
        }),
      }
    );
  const restructure = { type: "plan_restructure", summary: "One day", days: DAYS };
  repo.setProfile({ training_intent: { strength_role: "none" } });
  const held = await conference(restructure);
  assert.equal(held.ok, true);
  assert.equal(held.decision.revision, null);
  assert.equal(repo.listProposals(10).length, 0);
  repo.setProfile({ training_intent: { strength_role: null } });
  const open = await conference(restructure);
  assert.ok(open.proposal_id || open.decision.revision, "unset, the conference is untouched");
});
