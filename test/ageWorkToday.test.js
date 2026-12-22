// The balance and bone block beside a day (src/repo/age-work-today.ts), and whose words may
// call for it or for steadier footing (own-words.ts, steadiness.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import * as aw from "../dist/repo/age-work-today.js";
import { ownStatements } from "../dist/repo/own-words.js";
import { steadinessFlags, steadyRungsOnly } from "../dist/repo/steadiness.js";
import { answerBriefAsk, briefAsks } from "../dist/domain/today/brief-asks.js";
import { primerRead, withBalanceWork } from "../dist/domain/training/balance-work-card.js";
import { sessionPrimer } from "../dist/repo/session-primer.js";
import { buildDailySessionDecision, gatherDailyDecisionSnapshot } from "../dist/repo/daily-decision.js";
import { addContextEvent } from "../dist/repo/health.js";
import { addMemory } from "../dist/repo/memory.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { COACHING_EVIDENCE } from "../dist/coachingEvidence.js";
import { LADDER_EVIDENCE_IDS } from "../dist/repo/bodyweight-ladder.js";
import { hearRungAnswers } from "../dist/domain/training/rung-answers.js";
import { refusedRungs, saveRungAnswers } from "../dist/repo/rung-refusals.js";
import { riskyRungsBrought } from "../dist/repo/bodyweight-progress.js";
import { RECOVERY_WEEK_INSTRUCTION_PREFIX } from "../dist/repo/recovery-week.js";

const today = localDateISO();
const DAYS = [
  {
    day_number: 1,
    name: "Whole body",
    items: [
      { exercise: "Goblet Squat", sets: 3, rep_low: 8, rep_high: 12, target_weight: 30 },
      { exercise: "Push-Up", sets: 3, rep_low: 8, rep_high: 12 },
    ],
  },
];
const person = (age = 68, equipment = "dumbbells") => {
  repo.setProfile({ age });
  repo.setEquipmentProfile(equipment);
  repo.replacePlan(DAYS);
};
const card = () => ({ date: today, items: DAYS[0].items.map((i) => ({ ...i })) });
const state = (key) => db.prepare(`SELECT value FROM app_state WHERE key = ?`).get(key)?.value ?? null;
const keys = (work) => work?.items.map((i) => i.key) ?? [];
const openAsk = (date = today) => briefAsks({ date }).asks.find((a) => a.kind === "age_work");

test("under sixty-five with nothing stated: no question, no block, nothing written", () => {
  for (const age of [34, 64]) {
    person(age);
    aw.noteWeekLaidDown();
    assert.equal(aw.offerAgeWork(), false);
    const c = card();
    assert.equal(withBalanceWork(c), c, "the very same object");
    assert.deepEqual(primerRead(today, { dayNumber: 1 }), sessionPrimer(today, { dayNumber: 1 }));
    assert.equal(openAsk(), undefined);
    assert.ok(!("balance_work" in briefAsks({ date: today })));
    assert.equal(state("age_work"), null);
  }
});

test("a standing plan gets one question; yes puts the block beside the card and changes nothing on it", () => {
  person();
  assert.equal(withBalanceWork(card()).balance_work, undefined, "not before a yes");
  assert.equal(aw.offerAgeWork(), true);
  assert.equal(aw.offerAgeWork(), false, "once");
  assert.ok(openAsk());
  assert.equal(answerBriefAsk({ key: "age_work", answer: "keep" }).ok, false);
  assert.equal(answerBriefAsk({ key: "age_work", answer: "yes" }).ok, true);
  assert.equal(openAsk(), undefined);
  const { balance_work, ...rest } = withBalanceWork(card());
  assert.deepEqual(rest, card());
  assert.ok(keys(balance_work).includes("single_leg_stand"));
  assert.ok(keys(balance_work).includes("quick_intent_lift"), "a lower-body lift is on the card");
  for (const item of balance_work.items)
    for (const field of ["sets", "exercise", "target_weight"]) assert.ok(!(field in item));
  assert.ok(!keys(aw.balanceWorkBeside(["Push-Up"])).includes("quick_intent_lift"));
  assert.ok(!keys(aw.balanceWorkBeside(["Sit-to-Stand"])).includes("sit_to_stand"));
  assert.ok(primerRead(today, { dayNumber: 1 }).balance_work);
});

test("no, or two weeks of silence, and it is never asked again", () => {
  person();
  aw.offerAgeWork();
  assert.ok(openAsk(addDaysISO(today, aw.AGE_WORK_ASK_DAYS - 1)));
  assert.equal(openAsk(addDaysISO(today, aw.AGE_WORK_ASK_DAYS)), undefined);
  assert.equal(aw.offerAgeWork(addDaysISO(today, 60)), false);
  answerBriefAsk({ key: "age_work", answer: "no" });
  aw.noteWeekLaidDown();
  assert.equal(withBalanceWork(card()).balance_work, undefined);
});

test("a new week carries it by itself, a recovery week does not, and a no on the block ends it", () => {
  person();
  const apply = (instruction) =>
    repo.applyProposal(repo.createProposal("stub", instruction, "", { summary: "Week", days: DAYS }).id);
  apply(`${RECOVERY_WEEK_INSTRUCTION_PREFIX} lighter`);
  assert.equal(withBalanceWork(card()).balance_work, undefined);
  apply("compose the first training week");
  assert.ok(withBalanceWork(card()).balance_work);
  assert.equal(aw.offerAgeWork(), false, "nothing left to ask");
  answerBriefAsk({ key: "age_work", answer: "no" });
  assert.equal(withBalanceWork(card()).balance_work, undefined);
});

test("nothing that counts work can see it", () => {
  person();
  repo.logSetByName({ exercise: "Goblet Squat", weight: 30, reps: 10, date: today });
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'app_state'`)
    .all()
    .map((t) => t.name);
  const rows = () => tables.map((t) => [t, db.prepare(`SELECT COUNT(*) n FROM "${t}"`).get().n]);
  const decision = () => {
    const d = buildDailySessionDecision(gatherDailyDecisionSnapshot(today, {}));
    return JSON.stringify(d, (k, v) => (/_at$|^id$/.test(k) ? undefined : v));
  };
  const reads = () => [
    JSON.stringify(repo.getPlan()),
    decision(),
    JSON.stringify(repo.nextPrescription("Goblet Squat")),
  ];
  reads();
  const before = [reads(), rows()];
  aw.answerAgeWork("yes");
  assert.ok(withBalanceWork(card()).balance_work);
  assert.ok(primerRead(today, { dayNumber: 1 }).balance_work);
  assert.deepEqual([reads(), rows()], before);
});

test("someone who does not lift: asked, then balance and bone on the Brief without the lift", () => {
  db.exec("DELETE FROM plan_items; DELETE FROM plan_days");
  repo.setProfile({
    age: 70,
    about_me: "I had a fall in the garden last month.",
    training_intent: { priorities: [], strength_role: "none" },
  });
  assert.equal(aw.offerAgeWork(), true);
  answerBriefAsk({ key: "age_work", answer: "yes" });
  const work = briefAsks({ date: today }).balance_work;
  assert.ok(keys(work).includes("single_leg_stand"), JSON.stringify(work));
  assert.ok(!keys(work).includes("quick_intent_lift"));
});

test("falls and thin bones come from the person's own words only", () => {
  const flags = () => steadinessFlags(today);
  const none = { falls: null, low_bone_density: null };
  repo.setProfile({ age: 45, about_me: "I like hiking." });
  assert.deepEqual(flags(), none);
  assert.equal(steadyRungsOnly(today), false);
  // An agent's prose, a document pass and a relative.
  addMemory("Athlete has osteoporosis.", "observation", "enrich");
  addMemory("Fell twice last month.", "observation", "chat-distill");
  addMemory("My mother has osteoporosis and fell last year.", "observation", "chat");
  repo.addFamily({ relation: "mother", notes: "osteoporosis" });
  repo.setProfile({ about_me: "I had two falls last month and I have osteoporosis." }, { about_me_by: "agent" });
  assert.deepEqual(flags(), none, JSON.stringify(ownStatements(today)));
  assert.ok(
    ownStatements(today).some((s) => s.text === "I like hiking."),
    "their last words stand in for the rewrite"
  );
  // Their own.
  addMemory("The athlete has osteopenia.", "observation", "chat");
  assert.deepEqual(flags(), { falls: null, low_bone_density: true });
  addContextEvent({ kind: "injury", title: "I got dizzy and fell on the stairs", start_date: today });
  assert.deepEqual(flags(), { falls: true, low_bone_density: true });
  assert.equal(steadyRungsOnly(today), true);
});

test("a young rider keeps every rung after a crash; an older fall in the log goes out of date", () => {
  repo.setProfile({ age: 30, about_me: "I fell off my bike last month." });
  addContextEvent({ kind: "injury", title: "Fell on ice", start_date: today });
  assert.equal(steadinessFlags(today).falls, null);
  assert.equal(steadyRungsOnly(today), false);
  repo.setProfile({ age: 70 });
  assert.equal(steadinessFlags(today).falls, true);
  repo.setProfile({ about_me: "I like cycling." });
  assert.equal(steadinessFlags(addDaysISO(today, 400)).falls, null);
});

test("a past vertebral fracture speaks for the bones", () => {
  repo.setProfile({ age: 45, about_me: "I had a vertebral compression fracture in 2021." });
  assert.equal(steadinessFlags(today).low_bone_density, true);
});

test("about me: text of unknown authorship is not called theirs", () => {
  repo.setProfile({ age: 45, about_me: "I have osteoporosis." });
  db.prepare(`DELETE FROM app_state WHERE key = 'about_me_voice'`).run();
  assert.equal(steadinessFlags(today).low_bone_density, true, "no rewrite has ever run");
  repo.setAppState("memory_maint_last_date", today);
  assert.equal(steadinessFlags(today).low_bone_density, null);
});

test("a no in chat is remembered for someone the ladder moves, and a later ask lifts it", () => {
  person(34, "full gym");
  hearRungAnswers("No nordics");
  assert.equal(state("rung_refusals"), null, "weight to add: nothing kept");
  person(34, "no equipment");
  hearRungAnswers("I hate archer push-ups");
  assert.deepEqual([...refusedRungs()], ["Archer Push-Up"]);
  assert.equal(refusedRungs(addDaysISO(today, 60)).size, 0, "not for ever");
  // A refused rung nobody asked for is held even when it would be freely offered.
  saveRungAnswers({ refused: ["Pike Push-Up"], asked: [] });
  const draft = { changes: [{ day_number: 1, swap: { from: "Push-Up", to: "Pike Push-Up" } }] };
  assert.deepEqual(riskyRungsBrought(draft), ["Pike Push-Up"]);
  assert.deepEqual(riskyRungsBrought(draft, new Set(["Pike Push-Up"])), []);
  hearRungAnswers("actually, add archer push-ups");
  assert.ok(!refusedRungs().has("Archer Push-Up"));
});

test("every evidence id the ladder and the block name is a real entry", () => {
  const known = new Set(COACHING_EVIDENCE.map((e) => e.id));
  for (const id of [...LADDER_EVIDENCE_IDS, ...aw.AGE_WORK_EVIDENCE_IDS]) assert.ok(known.has(id), id);
});
