// The protein number in force, where it is heading, and the steps between
// (src/repo/protein-target.ts, src/domain/brain/protein-step.ts). Everyone is invented.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { nutritionCheckin } from "../dist/coachOps.js";
import {
  applyDueAnnouncedDecisions,
  revertDecision,
  userSetNutritionTarget,
} from "../dist/domain/brain/autonomy-service.js";
import { holdProteinHeading, readProteinStep, routeProteinStep } from "../dist/domain/brain/protein-step.js";
import { foodCareFacts } from "../dist/repo/food-care.js";
import { proteinPathRule } from "../dist/repo/food-care-voice.js";
import { learnFoodCare } from "../dist/repo/food-care-learn.js";
import { mealPlanFloorRefs } from "../dist/repo/verify-floors.js";
import { cutTargetState } from "../dist/repo/cut-target.js";
import { brainChangesRead } from "../dist/domain/brain/changes-feed.js";
import { buildChatPrompt } from "../dist/prompt/chat.js";
import { recommendProtein } from "../dist/repo/protein-recommendation.js";
import { keepProteinState, proteinState } from "../dist/repo/protein-target.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import { PEOPLE } from "./_proteinPeople.js";
import { answers, PROTECTED } from "./_proteinProtected.js";
import { completeMealWeek, db, localDaysAgo, repo } from "./_seed.js";

const GOLDEN = JSON.parse(readFileSync(new URL("./fixtures/protein-protected.json", import.meta.url), "utf8"));

for (const person of PROTECTED) {
  test(`${person.name}: every number is what the food-safety rules gave`, () => {
    assert.deepEqual(answers(person), GOLDEN[person.name]);
  });
}

// ---- advised numbers, week by week ----

const LIFTER = {
  sex: "male",
  age: 41,
  height_cm: 180,
  weight_lb: 176,
  goal_weight_lb: 168,
  goal_mode: "lose",
  activity_factor: 1.5,
};
const goal = () => repo.computeGoalCheck();
const KCAL = 2350;

/** An advised target on file: the lifter's own weight in grams, the way Cairn used to count. */
function advised(protein_g, person = LIFTER) {
  repo.setProfile(person);
  db.prepare(
    `INSERT INTO nutrition_targets (effective_date, target_kcal, protein_g, carbs_g, fat_g, source, note, protein_origin)
     VALUES (?, ?, ?, 230, 75, 'checkin', 'Weekly check-in.', 'advised')`
  ).run(localDaysAgo(10), KCAL, protein_g);
}

/** Seven days go by: everything dated moves back a week. */
function aWeekPasses(days = 7) {
  db.exec(`UPDATE plan_proposals SET created_at = datetime(created_at, '-${days} days');
           UPDATE nutrition_targets SET effective_date = date(effective_date, '-${days} days');
           UPDATE brain_decisions SET created_at = datetime(created_at, '-${days} days'),
             reverted_at = datetime(reverted_at, '-${days} days'),
             context_json = CASE WHEN json_extract(context_json, '$.held_by_user_on') IS NULL THEN context_json
               ELSE json_set(context_json, '$.held_by_user_on', date(json_extract(context_json, '$.held_by_user_on'), '-${days} days')) END;`);
  const s = proteinState();
  const back = (d) => (d ? new Date(Date.parse(`${d}T12:00:00Z`) - days * 86400000).toISOString().slice(0, 10) : d);
  keepProteinState({ stepped_on: back(s.stepped_on), recommended_on: back(s.recommended_on) });
}

/** The check-in, and the food-day boundary it lands at. */
async function checkIn() {
  const result = await nutritionCheckin("stub", undefined, undefined, { initiated: "auto" });
  applyDueAnnouncedDecisions(localDaysAgo(-1));
  // What lands tomorrow is read as of tomorrow.
  db.exec(
    "UPDATE nutrition_targets SET effective_date = date('now', 'localtime') WHERE effective_date > date('now', 'localtime')"
  );
  return result;
}
const row = () => repo.getLatestNutritionTarget();
const stepDecision = () =>
  repo.listBrainDecisions({ kind: "nutrition_target", limit: 50 }).find((d) => d.source === "protein-step");

/** Every place that says a protein number says this one. */
function everywhere(protein) {
  const g = goal();
  assert.equal(g.recommended.protein_g, protein);
  assert.equal(g.effective_target.protein_g, protein);
  assert.equal(repo.getDayIntake().target.protein_g, protein);
  assert.equal(cutTargetState().protein_floor_g, protein);
  assert.equal(mealPlanFloorRefs().proteinFloor, protein);
}

test("an advised lifter comes down 10 g a check-in, calories stay and the room is carbs", async () => {
  advised(176);
  const heading = goal().protein.heading_g;
  assert.ok(heading < 160, `${heading}`);
  everywhere(176);
  const path = [];
  for (let week = 0; week < 8; week++) {
    const before = row();
    const result = await checkIn();
    const now = row();
    if (now.id !== before.id) {
      assert.ok(before.protein_g - now.protein_g <= 10 && now.protein_g < before.protein_g);
      assert.equal(now.target_kcal, KCAL);
      assert.equal(now.carbs_g - before.carbs_g, before.protein_g - now.protein_g);
      assert.equal(now.fat_g, 75);
      assert.equal(now.protein_origin, "advised");
      assert.match(now.note, new RegExp(`^Protein goes from ${before.protein_g} to ${now.protein_g} g a day\\. .+`));
      assert.equal(violatesReadingGrammar(now.note), null, now.note);
      assert.match(result.summary, /Protein goes from/);
      path.push(now.protein_g);
      everywhere(now.protein_g);
    }
    aWeekPasses();
  }
  assert.equal(path.at(-1), heading, "arrives, and stays");
  assert.equal(path.length, Math.ceil((176 - heading) / 10));
  assert.equal(goal().protein.line, null, "nothing more to say once it is there");
});

test("two check-ins in a week take one step", async () => {
  advised(176);
  await checkIn();
  const first = row().protein_g;
  await checkIn();
  assert.equal(row().protein_g, first);
});

test("strength slipping across movements on the way down turns the number back up", () => {
  advised(150);
  const calm = readProteinStep();
  assert.ok(calm.to_g < 150);
  // Four movements, each trained for ten weeks and falling over the last six.
  for (const [name, load] of [
    ["Back Squat", 275],
    ["Bench Press", 205],
    ["Barbell Row", 185],
    ["Overhead Press", 125],
  ]) {
    for (let week = 10; week >= 0; week--) {
      const falling = Math.max(0, 6 - week);
      for (let set = 0; set < 3; set++)
        repo.logSetByName({
          exercise: name,
          weight: Math.round(load * (1 - falling * 0.03)),
          reps: 5,
          date: localDaysAgo(week * 7 + 1),
        });
    }
  }
  const slipping = repo.capabilityRead().units.filter((u) => u.verdict === "slipping");
  assert.ok(slipping.length >= 2, `${slipping.length} slipping`);
  aWeekPasses();
  readProteinStep();
  const path = goal().protein;
  assert.ok(path.heading_g > calm.heading_g, `${calm.heading_g} to ${path.heading_g}`);
  assert.match(path.why, /strength/i);
});

test("Undo puts the earlier number back everywhere and stops the steps for six weeks", async () => {
  advised(176);
  await checkIn();
  assert.equal(row().protein_g, 170);
  const change = brainChangesRead().days[0].changes[0];
  assert.equal(change.title, "Protein goes from 176 to 170 g a day.");
  assert.match(change.why, /^About \d+ g is enough to hold on to muscle while you lose weight/);
  assert.deepEqual(change.undo, { available: true, label: "Restore previous protein number" });
  const undone = revertDecision(stepDecision().id);
  assert.equal(undone.ok, true, undone.message);
  everywhere(176);
  assert.equal(goal().effective_target.target_kcal, KCAL);
  for (let week = 1; week <= 5; week++) {
    aWeekPasses();
    await checkIn();
    assert.equal(goal().protein.in_force_g, 176, `week ${week}`);
  }
  aWeekPasses(10);
  await checkIn();
  assert.equal(goal().protein.in_force_g, 170, "after the pause it may be offered again");
});

test("a step they turn down in review counts as a no too", () => {
  repo.setSettings({ lead_mode: "review_everything" });
  advised(176);
  routeProteinStep(readProteinStep());
  const draft = repo.listProposals(5).find((p) => p.agent === "protein-step");
  assert.equal(draft.status, "draft");
  repo.setProposalStatus(draft.id, "discarded");
  aWeekPasses();
  assert.equal(readProteinStep(), null);
  assert.equal(goal().protein.in_force_g, 176);
});

test("'do what you recommend', said to a reply about protein, hands the number back", () => {
  advised(176);
  const yes = "ok do what you recommend";
  learnFoodCare("Keep my protein at 170.", { own: "chat" });
  assert.equal(goal().care.protein.target_g, 170);
  learnFoodCare(yes, { own: "chat", reply_to: "Your next run is easy." });
  assert.equal(goal().care?.protein.target_g, 170, "about something else");
  learnFoodCare(yes, { own: "chat", reply_to: "170 g of protein is a bit more than you need." });
  assert.equal(goal().care, undefined);
  assert.match(proteinPathRule(goal()), /handed the number back to Cairn/);
  for (const context of ["lean", "full"])
    assert.match(
      buildChatPrompt([], yes, undefined, { lane: "coach", context }),
      /handed the number back to Cairn/,
      context
    );
  assert.ok(readProteinStep().to_g <= 170);
});

test("a step that waited while they stated a number never lands", () => {
  advised(176);
  routeProteinStep(readProteinStep());
  learnFoodCare("Keep my protein at 170.", { own: "chat" });
  applyDueAnnouncedDecisions(localDaysAgo(-1));
  assert.equal(goal().effective_target.protein_g, 170);
  assert.equal(goal().care.protein.source, "own");
  assert.equal(readProteinStep(), null);
});

test("a number they stated stands, higher or lower, through every check-in", async () => {
  for (const g of [120, 220]) {
    db.exec("DELETE FROM memory; DELETE FROM nutrition_targets");
    advised(176);
    learnFoodCare(`I want to keep my protein at ${g} g a day.`, { own: "chat" });
    for (let week = 0; week < 3; week++) {
      await checkIn();
      aWeekPasses();
    }
    everywhere(g);
    assert.equal(repo.setNutritionTarget({ target_kcal: KCAL, protein_g: 150, source: "checkin" }).protein_g, g);
    assert.equal(row().protein_origin, "stated");
  }
});

test("the destination does not move with the maintenance estimate or the calorie target", () => {
  advised(176);
  const { heading_g } = goal().protein;
  for (const activity_factor of [1.35, 1.45, 1.55, 1.65]) {
    repo.setProfile({ activity_factor });
    assert.equal(goal().protein.heading_g, heading_g, `activity ${activity_factor}`);
  }
  for (const kcal of [2050, 2250, 2450, 2650]) {
    db.prepare(`UPDATE nutrition_targets SET target_kcal = ?`).run(kcal);
    assert.equal(goal().protein.heading_g, heading_g, `${kcal} kcal`);
  }
});

test("the first destination shown is kept until the first check-in reads it again", async () => {
  advised(176);
  repo.logWeight(176, localDaysAgo(1));
  holdProteinHeading();
  const { heading_g } = goal().protein;
  assert.equal(proteinState().recommended_g, heading_g);
  repo.setProfile({ goal_weight_lb: 150 });
  repo.logWeight(155, localDaysAgo(0));
  assert.equal(goal().protein.heading_g, heading_g);
  await checkIn();
  assert.ok(goal().protein.heading_g < heading_g, "a real change counts at the check-in");
});

test("the first destination is the same whether today's weigh-in lands before or after it is kept", () => {
  // The hold runs once a day off a timer: seconds after a restart, or at midnight.
  const told = (before, steps) => {
    db.exec("DELETE FROM bodyweight_log; DELETE FROM nutrition_targets; DELETE FROM app_state WHERE key = 'protein_target'");
    advised(176);
    for (const [lb, ago] of before) repo.logWeight(lb, localDaysAgo(ago));
    const seen = steps.map((step) => {
      step();
      return goal().protein;
    });
    return seen.map(({ heading_g, why }) => ({ heading_g, why }));
  };
  const weighIn = () => repo.logWeight(162, localDaysAgo(0));
  const hold = () => holdProteinHeading();
  const week = [[177, 6], [176, 3], [176, 1]];
  const [first, last] = told(week, [hold, weighIn]);
  const [early, late] = told(week, [weighIn, hold]);
  assert.deepEqual([last, early, late], [first, first, first]);
  assert.equal(proteinState().recommended_g, first.heading_g, "and it is kept");

  // Nothing before today: today's own weigh-in counts, and it is kept from tomorrow.
  assert.deepEqual(told([], [hold, weighIn]).at(-1), told([], [weighIn, hold]).at(-1));
});

test("noisy weigh-ins around the same trend keep one destination, check-in after check-in", async () => {
  advised(176);
  const wobble = [0.9, -0.7, 0.3, -1.1, 0.6, 1.2, -0.4];
  for (let ago = 60; ago >= 1; ago--)
    repo.logWeight(Math.round((176 + ago * 0.1 + wobble[ago % 7] * (ago % 3 ? 1 : -1)) * 10) / 10, localDaysAgo(ago));
  const seen = new Set();
  for (let week = 0; week < 4; week++) {
    seen.add(goal().protein.heading_g);
    await checkIn();
    seen.add(goal().protein.heading_g);
    aWeekPasses();
  }
  assert.equal(seen.size, 1, [...seen].join(", "));
});

test("a target saved with a number they gave before origins were kept still stands", () => {
  repo.setProfile(LIFTER);
  db.prepare(
    `INSERT INTO nutrition_targets (effective_date, target_kcal, protein_g, source, note) VALUES (?, 2400, 200, 'user', 'I want 200 g of protein a day.')`
  ).run(localDaysAgo(5));
  assert.equal(goal().effective_target.protein_g, 200);
  assert.equal(goal().care?.protein.source, "own");
});

test("a number Cairn gave, carried for months by calorie edits, follows the recommendation", async () => {
  repo.setProfile({ ...LIFTER, about_me: "I lift four days a week. My daily protein target is 172 g." });
  repo.addMemory("Daily protein target is 172 g; keeps 172 g protein.", "preference", "chat");
  const write = db.prepare(
    `INSERT INTO nutrition_targets (effective_date, target_kcal, protein_g, carbs_g, fat_g, source, note)
     VALUES (?, ?, 172, 230, 75, ?, ?)`
  );
  for (const [ago, source, note] of [
    [190, "coach-confirmed", "Agreed with the coach."],
    [150, "checkin", "Calories down a little."],
    [120, "checkin", "Holding steady."],
    [80, "user", 'Set in chat: "a bit more on run days"'],
    [60, "user", "Calories up for the training weeks, keeping 172 g protein"],
    [30, "user", 'Set in chat: "ok lets do the best and recommended way"'],
    [9, "user", 'Set in chat: "keep my target at 2,350 kcal"'],
  ])
    write.run(localDaysAgo(ago), KCAL, source, note);
  assert.ok(goal().protein, "it is Cairn's to move");
  everywhere(172);
  assert.ok(goal().protein.heading_g < 160);
  await checkIn();
  assert.equal(row().protein_g, 165);
  assert.equal(row().protein_origin, "advised");
  everywhere(165);
});

test("about-me words that only describe the target choose nothing; the same words in chat, with another number, do", () => {
  advised(176);
  const own = () => foodCareFacts().own_protein?.g_per_day ?? null;
  repo.setProfile({ about_me: "My daily protein target is 160 g." });
  assert.equal(own(), null);
  learnFoodCare("My daily protein target is 160 g.", { own: "about_me", description: "by_them" });
  assert.equal(own(), null, "typed into the profile form");
  repo.setProfile({ about_me: "Keep my protein at 165 g a day." }, { about_me_by: "agent" });
  assert.equal(own(), null, "an agent wrote it");
  learnFoodCare("My protein target is 176 g a day", { own: "chat" });
  assert.equal(own(), null, "Cairn's own number, repeated");
  learnFoodCare("My protein target is 160 g a day", { own: "chat" });
  assert.equal(own(), 160);
});

test("someone already here on the formula number starts from it and steps", () => {
  repo.setProfile(LIFTER);
  const fresh = goal().protein.in_force_g;
  assert.equal(fresh, goal().protein.heading_g, "a new person starts at the recommendation");
  keepProteinState({ start: "formula" });
  assert.equal(goal().protein.in_force_g, 176);
  const step = readProteinStep();
  assert.deepEqual([step.from_g, step.to_g], [176, 170]);
  // With no calorie target on file, the step sets protein and nothing else.
  routeProteinStep(step);
  applyDueAnnouncedDecisions(localDaysAgo(-1));
  assert.deepEqual([row().target_kcal, row().protein_g], [null, 170]);
});

test("a calorie change the person set is untouched by a step", () => {
  advised(176);
  userSetNutritionTarget({ target_kcal: 2500, protein_g: 176, protein_stated: false });
  assert.equal(row().source, "user");
  routeProteinStep(readProteinStep());
  applyDueAnnouncedDecisions(localDaysAgo(-1));
  assert.deepEqual([row().target_kcal, row().protein_g, row().source], [2500, 170, "user"]);
});

test("one sentence says where it is heading, and the meal plan shows today's number", async () => {
  advised(176);
  const plan = repo.createMealPlan("stub", "x", completeMealWeek({ daily_kcal: KCAL, daily_protein_g: 176 }));
  repo.setMealPlanStatus(plan.id, "accepted");
  await checkIn();
  const g = goal();
  assert.match(g.protein.line, /^It is moving down to about \d+ g, up to 10 g at a check-in\.$/);
  const rule = proteinPathRule(g);
  assert.match(rule, /Protein today is 170 g/);
  assert.match(rule, /went from 176 to 170 g/);
  const live = repo.currentMealPlan();
  assert.equal(live.parsed.protein_target_g, 170);
  assert.equal(live.parsed.daily_protein_g, 176, "what its meals add up to is not rewritten");
});

// ---- the invented people, through a stored profile, records and the goal check ----

const LB = 2.2046226218;
const MODE = { lose: "lose", build: "gain" };
/** Store one of them the way a person would be: a profile, a DEXA record, a medicine on a record. */
function store(p) {
  const scan = p.scan;
  repo.setProfile({
    sex: p.sex,
    age: p.age,
    height_cm: p.height_cm,
    weight_lb: Math.round(p.weight_kg * LB * 10) / 10,
    goal_weight_lb: p.goal_weight_kg ? Math.round(p.goal_weight_kg * LB) : null,
    goal_mode: MODE[p.goal] ?? "maintain",
    activity_factor: 1.5,
    training_intent: p.lifts
      ? {
          priorities: p.muscle_goal ? ["strength", "muscle"] : ["strength"],
          endurance_role: p.endurance ? "co_primary" : "none",
        }
      : { strength_role: "none", endurance_role: p.endurance ? "primary" : "none", priorities: ["health"] },
  });
  if (scan)
    repo.addHealthDocument({
      kind: "dexa",
      doc_date: localDaysAgo(scan.age_days),
      parsed_json: {
        markers: [
          { name: "Body Fat Percentage", value: p.body_fat.value, unit: "%" },
          { name: "Total Lean Mass", value: Math.round(scan.lean_soft_tissue_kg * LB * 10) / 10, unit: "lb" },
          { name: "Bone Mineral Content", value: scan.bone_mineral_kg, unit: "kg" },
        ],
      },
      enrichment_status: "done",
    });
  if (p.glp1)
    repo.addHealthDocument({
      kind: "note",
      doc_date: localDaysAgo(30),
      parsed_json: {
        markers: [],
        clinical_facts: [{ kind: "medication", name: "Semaglutide 1 mg", status: "active" }],
      },
      enrichment_status: "done",
    });
}

for (const { name, p } of PEOPLE) {
  test(`stored and read back, ${name}: the number the calculation gives`, () => {
    store(p);
    const g = goal();
    // The same person with the deficit the goal check sets, which the invented one may not share.
    const direct = recommendProtein({
      ...p,
      goal: p.goal === "recomposition" ? "keep" : p.goal,
      muscle_goal: p.muscle_goal ?? false,
      deficit_kcal: g.goal_mode === "lose" ? g.recommended.daily_deficit_kcal : 0,
    }).grams;
    assert.ok(Math.abs(g.protein.heading_g - direct) <= 5, `${g.protein.heading_g}, directly ${direct}`);
    everywhere(g.protein.heading_g);
  });
}
