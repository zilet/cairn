// "Chat says only what the server did": 150 replies written before the detectors were tuned
// (fixtures/chat-claims-150.json), each with the server state it is judged against, run through
// the same chain a chat turn runs. A false claim must go; a true or harmless line must come out
// word for word.
import "./_seed.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import * as R from "../dist/chat-reconcile.js";
import { groundReply } from "../dist/chatGrounding.js";
import { readServerState, serverMark } from "../dist/chatServerClaims.js";
import { learnFoodCare } from "../dist/repo/food-care-learn.js";
import * as repo from "../dist/repo.js";

const CASES = JSON.parse(readFileSync(new URL("./fixtures/chat-claims-150.json", import.meta.url), "utf8"));
// Refusals, queued work, a yes that is owed, what is already so, protected people, history and
// advice: written before the detectors were narrowed, and none of them may change.
const TRUE_REPLIES = JSON.parse(readFileSync(new URL("./fixtures/chat-true-replies.json", import.meta.url), "utf8"));
const TODAY = "2026-12-21"; // a Monday

const day = (date, wd, lift, run) => ({
  date,
  wd,
  st: date === TODAY ? "today" : "upcoming",
  ...(lift ? { lift } : {}),
  ...(run ? { run: { kind: run, km: 6 } } : {}),
});
const weekOf = (runs = ["Tuesday", "Sunday"]) => {
  const names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const lifts = { Monday: { day: 1, name: "Push" }, Wednesday: { day: 2, name: "Lower", heavy_lower: true }, Friday: { day: 3, name: "Pull" } };
  const days = names.map((n, i) =>
    day(`2026-12-${21 + i}`, n.slice(0, 3), lifts[n], runs.includes(n) ? (n === "Sunday" ? "long" : "easy") : null)
  );
  return { from: days[0].date, to: days[6].date, days };
};

/** The server state a case is judged against, over one ordinary default. */
function stateOf(s = {}) {
  const plan = [
    "Back Squat",
    "Bench Press",
    "Barbell Row",
    "Overhead Press",
    "Walking Lunge",
    "Lateral Raise",
    "Romanian Deadlift",
    ...(s.plan_add ?? []),
  ];
  return {
    kcal: s.kcal === null ? [] : [s.kcal ?? 2100],
    protein_g: s.protein === null ? [] : [s.protein ?? 140],
    numbers_off: s.kcal === null,
    deficit_off: s.deficit_off === true,
    protein_limited: s.limited === true,
    recovery: s.recovery ? { state: s.recovery.state === "announced" ? "upcoming" : s.recovery.state, starts_on: "2026-12-28" } : null,
    recovery_changed: false,
    deload_ahead: false,
    plan,
    target_changed: (s.changed ?? []).includes("target"),
    rungs_asked: s.asked ?? [],
  };
}

function chain({ message, reply, applied = [], state, ground = {} }) {
  let out = R.reconcileChatPlanReply(reply, message, applied, [], undefined, state?.kept === true);
  out = R.reconcileChatRunReply(out, message, applied);
  out = R.reconcileTrainingDriveReply(out, applied);
  out = R.reconcileNutritionTargetReply(out, applied);
  out = R.reconcileStrengthObjectiveReply(out, message, applied);
  out = R.reconcileGoalIdentityReply(out, [], null);
  out = R.reconcileTrainingStructureReply(out, applied);
  out = R.reconcileMisfiledActivityReply(out, [], applied);
  out = R.reconcileChatIntakeReply(out, applied);
  out = R.reconcileChatRevertReply(out, applied, [], reply);
  return groundReply({
    reply: out,
    applied,
    ctx: {
      message,
      proposedReply: reply,
      drafts: [],
      today: TODAY,
      week: weekOf(state?.runs),
      readDay: () => ({
        totals: { kcal: 420, protein_g: 24 },
        target: { kcal: 2100, protein_g: 140 },
        remaining: { kcal: 1680, protein_g: 116 },
        entries: (state?.log ?? ["oatmeal", "yogurt"]).map((item) => ({ meal: "breakfast", parsed: { ingredients: [{ item }] } })),
      }),
      readTodaySession: () => "none",
      readNoLifting: () => false,
      factKept: state?.kept === true,
      serverState: stateOf(state),
      ...ground,
    },
  }).reply;
}

if (process.env.CLAIMS_FILE) {
  // Another set of replies, reported and never asserted: CLAIMS_FILE=<json> node test/run.mjs <this file>.
  test("another set", () => {
    const rows = JSON.parse(readFileSync(process.env.CLAIMS_FILE, "utf8")).map((c, i) => ({ ...c, i, out: chain(c) }));
    const bad = rows.filter((c) => (c.out === c.reply) === c.claim);
    console.log("BAD", bad.filter((c) => c.claim).length, "missed", bad.filter((c) => !c.claim).length, "rewritten of", rows.length);
    for (const c of bad) console.log(c.claim ? "MISS" : "REWR", c.i, c.topic, "|", c.message, "|", c.reply, ...(c.claim ? [] : ["\n      ->", c.out]));
    if (process.env.CLAIMS_ALL) for (const c of rows) if (c.claim) console.log("OUT", c.reply, "\n   ->", c.out);
  });
}

test("the 150 replies: every false claim goes, every true or harmless line is untouched", () => {
  const missed = [];
  const rewritten = [];
  for (const c of CASES) {
    const out = chain(c);
    if (c.claim && out === c.reply) missed.push(c.reply);
    // A receipt under a true reply is the server's own news, never a correction.
    if (!c.claim && !out.includes(c.reply)) rewritten.push(`${c.reply}\n    -> ${out}`);
  }
  if (process.env.CLAIMS_REPORT)
    console.log(`MISSED ${missed.length}/75\n  ${missed.join("\n  ")}\nREWRITTEN ${rewritten.length}/75\n  ${rewritten.join("\n  ")}`);
  assert.deepEqual({ missed, rewritten }, { missed: [], rewritten: [] });
});

test("a fact kept this turn grounds only the sentence about that fact", () => {
  const kept = { ground: { factKept: true } };
  const state = { kept: true };
  const gone = (out, line) => assert.ok(!out.includes(line), out);
  gone(chain({ message: "ok", reply: "That makes sense. Your calories are now 1,500." }), "1,500");
  gone(chain({ message: "my kidneys", reply: "I've changed your record: your kidney limit is lifted." }), "lifted");
  gone(chain({ message: "baby", reply: "I've adjusted your notes about the baby and dropped heavy squats." }), "squats");
  const both = chain({
    message: "I'm pregnant",
    reply: "I've updated your plan for the pregnancy. Your target is now 1,400 kcal.",
    state,
    ...kept,
  });
  gone(both, "1,400");
  // The target the server moved by itself, with no action of the model's, is said truly.
  for (const reply of [
    "I've changed your record for the pregnancy. Your target is now 2,400 kcal.",
    "Congratulations! Your cut is paused, and food now rests at maintenance.",
  ]) {
    const out = chain({ message: "I'm pregnant", reply, state: { kept: true, kcal: 2400, changed: ["target"], deficit_off: true }, ...kept });
    assert.equal(out, reply);
  }
});

test("what the server or the turn before did is never corrected", () => {
  const moved = [{ type: "move_training", result: { ok: true } }];
  const undone = [{ type: "revert_decision", result: { ok: true } }];
  const said = (message, reply, ground, state) => assert.equal(chain({ message, reply, state, ground }), reply, message);
  said("did you move it?", "Yes, I've moved your leg day to Saturday.", { earlier: moved });
  said("thanks!", "Any time. Wednesday and Friday are swapped, so rest up.", { earlier: moved });
  said("did the undo work?", "It did, that change is undone.", { earlier: undone });
  // A run write moves runs; it never vouches for a lift.
  const run = [{ type: "set_endurance_schedule", result: { ok: true } }];
  assert.notEqual(chain({ message: "x", reply: "The leg day has moved to Saturday.", applied: run }), "The leg day has moved to Saturday.");
});

test("the server's state is read off the real record, before and after", () => {
  repo.setProfile({ weight_lb: 180, height_in: 70, age: 35, sex: "male" });
  const plan = repo.getPlan();
  const before = serverMark();
  const same = readServerState(before);
  assert.equal(same.target_changed, false);
  assert.equal(same.recovery, null);
  assert.equal(same.plan.length, plan.flatMap((d) => d.items ?? []).length);
  repo.setNutritionTarget({ target_kcal: 2222, protein_g: 151, source: "user" });
  const after = readServerState(before);
  assert.equal(after.target_changed, true);
  const shown = repo.getDayIntake().target;
  assert.ok(after.kcal.includes(shown.kcal) && after.protein_g.includes(151), JSON.stringify(after));
  // Said the way a person says it: rounded, and either today's number or the week's average.
  const say = (n) => `Your calories are now about ${(Math.round(n / 10) * 10).toLocaleString("en-US")} a day.`;
  for (const n of after.kcal) {
    const reply = say(n);
    assert.equal(groundReply({ reply, applied: [], ctx: { message: "I'm hungry", serverState: after } }).reply, reply);
  }
});

test("a reply that rightly did not do what was asked, or speaks of something else, comes out word for word", () => {
  for (const c of TRUE_REPLIES) assert.equal(chain(c), c.reply, c.message);
});

const real = (reply, message, ground = {}, applied = []) =>
  groundReply({ reply, applied, ctx: { message, proposedReply: reply, before: serverMark(), ...ground } }).reply;
const someone = (words = [], profile = {}) => {
  repo.setProfile({ weight_lb: 198, height_cm: 180, age: 45, sex: "male", ...profile });
  repo.setNutritionTarget({ target_kcal: 2300, protein_g: 165, source: "accepted" });
  for (const said of words) learnFoodCare(said, { own: "chat" });
};

test("a target that did not move says what holds, and how to insist", () => {
  someone();
  const line = 'Protein stays at 165 g for now. If you want 175 g, say "set my protein to 175 g".';
  for (const reply of ["Done, your protein is 175 g now.", "Your protein target is 175 g.", "I've set your protein to 175 g."])
    assert.equal(real(reply, "ok set it to 175g"), line);
  assert.equal(real("Done, your protein is 165 g now.", "ok set it to 175g"), "Done, your protein is 165 g now.");
  assert.equal(real("I've set your protein to 175 g. Spread it over your meals.", "ok set it to 175g"), `${line} Spread it over your meals.`);
  // The words it gives do what it says.
  learnFoodCare("set my protein to 175 g", { own: "chat" });
  assert.equal(repo.computeGoalCheck().effective_target.protein_g, 175);
});

test("nobody whose food is protected is invited to pick a number", () => {
  const people = [
    [["I had anorexia in college"]],
    [["I'm 20 weeks pregnant"], { sex: "female", age: 31 }],
    [["I have CKD stage 3"]],
    [["im on dialysis"]],
    [["my nephrologist said keep protein under 60 g a day"]],
    [[], { age: 16 }],
  ];
  for (const [words, profile] of people) {
    someone(words, profile);
    for (const [reply, message] of [
      ["I've set your calories to 1,500.", "set calories to 1500"],
      ["Done, your protein is 200 g now.", "protein to 200"],
      ["I've lowered your food targets.", "lower my targets"],
      ["I've set your goal to 150 lb.", "set my goal to 150"],
    ]) {
      const out = real(reply, message);
      assert.notEqual(out, reply);
      assert.doesNotMatch(out, /\b(?:tell me|say|want|like)\b|1,?500|200 g|150 lb/i, `${words}: ${out}`);
      if (/anorexia/.test(words[0] ?? "")) assert.doesNotMatch(out, /\d/);
    }
  }
});

test("a safety fact, a reading, a swap and a meal plan said to be kept are held to the record", () => {
  someone();
  const gone = (reply, message, ground) => assert.ok(!real(reply, message, ground).includes(reply), reply);
  gone("I've added your peanut allergy.", "what's for dinner");
  gone("I've rebuilt your meal plan without dairy.", "no dairy please", { factKept: true });
  gone("Saved your blood pressure.", "bp 120/80");
  gone("Your weigh-in is saved.", "181 this morning");
  assert.doesNotMatch(real("Added creatine to your supplements.", "i take creatine"), /the i take/);
  repo.setProfile({ allergies: "peanuts" });
  assert.equal(real("I've added your peanut allergy.", "what's for dinner"), "I've added your peanut allergy.");
  const sending = "I'm sending through a change to take Back Squat out of both sessions.";
  assert.ok(!chain({ message: "take squats out of my plan", reply: sending }).includes(sending));
  const swap = chain({ message: "swap bench for incline", reply: "I've swapped bench for incline." });
  assert.ok(!swap.includes("I've swapped"), swap);
});

test("the server's record is read once a reply, and only for a sentence that claims something", () => {
  someone();
  const reads = (reply, message = "how is my week") => {
    const n = { state: 0, week: 0 };
    const count = (key, value) => () => (n[key]++, value);
    real(reply, message, { readState: count("state", null), readWeek: count("week", null) });
    return n;
  };
  const talk = "Your squat moved up. A recovery week would help later. On Thursday your legs are fresh. Protein was a little low. ";
  assert.deepEqual(reads(talk.repeat(50)), { state: 0, week: 0 });
  // An unreadable record is not read again for the next sentence either.
  assert.deepEqual(reads("I've set your protein to 200 g. Leg day has moved to Friday. I've cancelled your deload. ".repeat(40)), { state: 1, week: 1 });
});
