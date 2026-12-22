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

const CASES = JSON.parse(readFileSync(new URL("./fixtures/chat-claims-150.json", import.meta.url), "utf8"));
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
    recovery: s.recovery ? { state: s.recovery.state === "announced" ? "upcoming" : s.recovery.state, starts_on: "2026-12-28" } : null,
    recovery_changed: false,
    deload_ahead: false,
    plan,
    target_changed: (s.changed ?? []).includes("target"),
    rungs_asked: s.asked ?? [],
  };
}

function chain({ message, reply, applied = [], state, ground = {} }) {
  let out = R.reconcileChatPlanReply(reply, message, applied, []);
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
  // A second set from outside the repo, reported and never asserted.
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
