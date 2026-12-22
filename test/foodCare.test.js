// What a person's health and own words change about their food targets (repo/food-care.ts):
// the protein order, the deficit guard, learning from words and taking it back, the one line
// told once, and that a target is held everywhere it is written.
import assert from "node:assert/strict";
import { test } from "node:test";
import { completeMealWeek, db, localDaysAgo, repo, seedHealthDoc } from "./_seed.js";
import { foodIdeaGuard, dislikedFoods, namesDisliked } from "../dist/repo/food-guard.js";
import { deficitCare, foodCareFacts, proteinCare, statedOwnProtein } from "../dist/repo/food-care.js";
import { careQuestions, markCareAsked } from "../dist/repo/food-care-ask.js";
import { allergiesWith, learnFoodCare } from "../dist/repo/food-care-learn.js";
import {
  foodCareLineOwed,
  foodCareRule,
  markFoodCareTold,
  withFoodCare,
  withoutCutTalk,
} from "../dist/repo/food-care-voice.js";
import { deriveCutTarget } from "../dist/repo/cut-target.js";
import { fuelIdeas } from "../dist/repo/fuel-ideas.js";
import { weightTrendRead } from "../dist/repo/weight-trend.js";
import { goalPace } from "../dist/repo/goal-pace.js";
import { effectiveGoalMode } from "../dist/repo/profile.js";
import { mealPlanFloorRefs, mealPlanFloorViolations } from "../dist/repo/verify-floors.js";
import { userSetNutritionTarget } from "../dist/domain/brain/autonomy-service.js";
import { buildNutritionCheckinPrompt } from "../dist/prompt/nutrition.js";
import { buildChatPrompt } from "../dist/prompt.js";
import { runQueuedChatTurn } from "../dist/chatTurns.js";
import { buildClinicalReportData } from "../dist/report.js";

const ADULT = {
  sex: "male",
  age: 45,
  height_cm: 180,
  weight_lb: 198,
  goal_weight_lb: 185,
  goal_mode: "lose",
  activity_factor: 1.5,
};
const person = (over = {}) => repo.setProfile({ ...ADULT, ...over });
const goal = () => repo.computeGoalCheck();
const egfr = (value, daysAgo) => seedHealthDoc(localDaysAgo(daysAgo), [{ name: "eGFR", value, unit: "mL/min/1.73m2" }]);
const visit = (summary) =>
  repo.addHealthDocument({
    kind: "visit",
    doc_date: localDaysAgo(10),
    summary,
    parsed_json: { summary },
    enrichment_status: "done",
  });
// Their own words to Cairn: what a chat turn and the welcome call with.
const say = (text) => learnFoodCare(text, { own: "chat" });
const facts = (over = {}) => ({
  pregnancy: false,
  breastfeeding: false,
  eating_disorder: false,
  food_numbers_fine: false,
  ckd: false,
  dialysis: false,
  clinician_protein: null,
  own_protein: null,
  kidney_labs: "none",
  acr: "none",
  ...over,
});
const KG = { age: 45, height_cm: 180, weight_lb: 198.416 }; // 90 kg

test("protein: the first match in the order decides", () => {
  const p = (f, body = KG) => proteinCare(facts(f), body, 198);
  const grams = (g_per_day, bound = "target") => ({ g_per_day, g_per_kg: null, bound });
  assert.deepEqual([p({}).source, p({}).target_g, p({}).ceiling_g], ["usual", 198, null]);
  assert.deepEqual([p({ ckd: true }).source, p({ ckd: true }).target_g, p({ ckd: true }).floor_g], ["kidney", 117, 72]);
  assert.equal(p({ kidney_labs: "persistent" }).source, "kidney");
  assert.equal(p({ kidney_labs: "single" }).target_g, 198, "one low reading changes nothing");
  assert.deepEqual([p({ acr: "raised" }).target_g, p({ acr: "raised" }).hold_increases], [198, true]);
  assert.deepEqual([p({ dialysis: true, ckd: true }).source, p({ dialysis: true }).target_g], ["care_team_only", null]);
  assert.equal(
    p({ ckd: true }, { ...KG, age: 14 }).source,
    "care_team_only",
    "a child's protein is not restricted here"
  );
  assert.equal(p({ ckd: true }, { age: 45 }).target_g, null, "no weight, nothing to count from");
  const own = p({ own_protein: grams(140) });
  assert.deepEqual([own.source, own.target_g, own.floor_g, own.ceiling_g, own.usual_g], ["own", 140, 140, 140, 198]);
  assert.deepEqual([p({ own_protein: grams(230) }).source, p({ own_protein: grams(230) }).target_g], ["own", 230]);
  assert.equal(p({ own_protein: grams(230), ckd: true }).target_g, 117, "never over a kidney finding");
  const both = p({
    own_protein: grams(100),
    clinician_protein: { g_per_day: null, g_per_kg: 0.8, bound: "target" },
    ckd: true,
  });
  assert.deepEqual([both.source, both.target_g], ["clinician", 72]);
  assert.equal(p({ dialysis: true, clinician_protein: grams(105) }).target_g, 105);
  assert.equal(p({ clinician_protein: grams(120, "limit"), own_protein: grams(90) }).target_g, 90);
  // Nothing known about the usual number never turns into zero.
  assert.equal(proteinCare(facts({ clinician_protein: grams(80, "limit") }), {}, 0).target_g, 80);
});

test("the deficit is off for each condition, and only an eating disorder takes the numbers away", () => {
  const d = (f, body = KG) => deficitCare(facts(f), body);
  assert.equal(d({}).off, false);
  assert.deepEqual(d({ pregnancy: true }).reasons, ["pregnancy"]);
  assert.deepEqual(d({ breastfeeding: true }).reasons, ["breastfeeding"]);
  assert.deepEqual(d({}, { ...KG, age: 17 }).reasons, ["under_18"]);
  assert.equal(d({}, { ...KG, age: 18 }).off, false);
  assert.deepEqual(d({}, { ...KG, weight_lb: 125 }).reasons, ["underweight"]);
  assert.deepEqual(d({}, { ...KG, goal_weight_lb: 125 }).reasons, ["underweight_goal"]);
  assert.equal(d({ pregnancy: true }).no_numbers, false);
  assert.equal(d({ eating_disorder: true }).no_numbers, true);
  const fine = d({ eating_disorder: true, food_numbers_fine: true });
  assert.deepEqual([fine.no_numbers, fine.off], [false, true]);
});

// What Cairn counts for `person()` on its own: about 1.8 g per kg of the weight counted for his size.
const USUAL = 165;

test("kidney disease with a visit note's number: it stands on write, on read and in a meal week", () => {
  person();
  egfr(42, 20);
  seedHealthDoc(localDaysAgo(20), [{ name: "Albumin/Creatinine Ratio, Urine", value: 180, unit: "mg/g" }]);
  visit("Diagnosis: CKD stage 3b. Recommend protein 0.8 g/kg/day.");
  assert.equal(goal().recommended.protein_g, 72);
  const saved = userSetNutritionTarget({ target_kcal: 2400, protein_g: 76 });
  assert.equal(saved.protein_g, 72);
  assert.equal(goal().effective_target.protein_g, 72);
  const plan = repo.createMealPlan("stub", "x", completeMealWeek({ daily_kcal: 2400, daily_protein_g: 72 }));
  assert.equal(plan.parsed.daily_protein_g, 72);
  const violations = mealPlanFloorViolations(
    completeMealWeek({ daily_kcal: 2400, daily_protein_g: 180 }),
    mealPlanFloorRefs()
  );
  assert.ok(violations.length > 0, "a high-protein draft is caught");
});

test("reduced kidney function with no clinician number: held at the upper bound, never sent to 0.8", () => {
  person();
  egfr(50, 200);
  assert.equal(goal().recommended.protein_g, USUAL, "one reading");
  egfr(48, 20);
  assert.equal(goal().recommended.protein_g, 117);
  assert.equal(repo.setNutritionTarget({ target_kcal: 2400, protein_g: 220, source: "checkin" }).protein_g, 117);
});

test("a recovered reading ends it", () => {
  person();
  egfr(50, 300);
  egfr(48, 150);
  assert.equal(goal().recommended.protein_g, 117);
  egfr(78, 5);
  assert.equal(goal().recommended.protein_g, USUAL);
});

test("a lower protein number they stated stands, is never raised, and ends in words", () => {
  person();
  const saved = userSetNutritionTarget({ target_kcal: 2300, protein_g: 140, protein_stated: true });
  assert.equal(saved.protein_g, 140);
  assert.equal(goal().effective_target.protein_g, 140);
  assert.equal(repo.setNutritionTarget({ target_kcal: 2300, protein_g: 198, source: "checkin" }).protein_g, 140);
  say("Let's go back to the usual protein.");
  assert.equal(goal().care, undefined, "no longer theirs");
  assert.equal(goal().protein.in_force_g, 140, "Cairn's again, and it moves from where they are");
  assert.equal(goal().protein.heading_g, USUAL);
  say("I want to keep my protein at 150 g a day.");
  assert.equal(goal().recommended.protein_g, 150);
});

test("protein that was only carried along is never taken for their choice", () => {
  assert.equal(statedOwnProtein({ protein_g: 140, stated: false, in_force_g: 198 }), null);
  assert.equal(statedOwnProtein({ protein_g: 198, stated: true, in_force_g: 198 }), null);
  assert.equal(statedOwnProtein({ protein_g: 140, stated: true, in_force_g: 198 }), 140);
  person();
  const saved = userSetNutritionTarget({ target_kcal: 2300, protein_g: 140, protein_stated: false });
  assert.equal(saved.protein_g, USUAL);
  assert.equal(foodCareFacts().own_protein, null);
});

test("a higher number they state stands too, and their newest word is the one that counts", () => {
  person();
  userSetNutritionTarget({ target_kcal: 2300, protein_g: 140, protein_stated: true });
  assert.equal(userSetNutritionTarget({ target_kcal: 2300, protein_g: 200, protein_stated: true }).protein_g, 200);
  assert.equal(goal().effective_target.protein_g, 200);
  assert.equal(foodCareFacts().own_protein.g_per_day, 200);
  assert.equal(repo.setNutritionTarget({ target_kcal: 2300, protein_g: 165, source: "checkin" }).protein_g, 200);
});

test("pregnant: food rests at maintenance everywhere, whoever writes the target", () => {
  person({ sex: "female", age: 29, height_cm: 168, weight_lb: 140, goal_weight_lb: 125, goal_date: localDaysAgo(-90) });
  assert.ok(goal().recommended.target_intake_kcal < goal().tdee, "the ordinary cut");
  assert.deepEqual(say("I'm 14 weeks pregnant."), [{ topic: "pregnancy", state: "on" }]);
  const now = goal();
  assert.equal(now.recommended.target_intake_kcal, now.tdee + 340, "with what the second trimester adds");
  assert.equal(now.recommended.weekly_rate_lb, 0);
  assert.equal(effectiveGoalMode(repo.getProfile()), "maintain");
  assert.equal(deriveCutTarget(), null);
  assert.equal(goalPace().needed.lb_wk, null);
  assert.doesNotMatch(now.message, /lose|pace|lean-safe/i);
  for (const source of ["checkin", "user", "onboard"])
    assert.ok(repo.setNutritionTarget({ target_kcal: 1500, protein_g: 110, source }).target_kcal >= now.tdee, source);
  // It ends, and the old cut does not come back by itself.
  assert.deepEqual(say("I had the baby last week!"), [{ topic: "pregnancy", state: "off" }]);
  assert.equal(effectiveGoalMode(repo.getProfile()), "maintain");
  assert.ok(goal().care.deficit.reasons.includes("after_pregnancy"));
});

test("no surface praises weight coming off or names a cut while the deficit is off", () => {
  person({ sex: "female", age: 29, height_cm: 168, weight_lb: 150, goal_weight_lb: 130, goal_date: localDaysAgo(-90) });
  for (let k = 28; k >= 0; k -= 2) repo.logWeight(150 + k * 0.15, localDaysAgo(k));
  seedHealthDoc(localDaysAgo(30), [{ name: "Body Fat", value: 34, unit: "%" }], "dexa");
  const phase = repo.createJourneyPhase({
    kind: "cut",
    start_date: localDaysAgo(20),
    end_date: localDaysAgo(-60),
    target_weight_lb: 130,
  });
  repo.activateJourneyPhase(phase.id);
  const words = () =>
    JSON.stringify([
      repo.healthStanding().momentum,
      repo.cardiovascularRiskRead(),
      weightTrendRead(),
      repo.journeyRead().active_phase,
      repo.journeyMilestones().map((m) => m.label),
      repo.weekWins()?.pace,
      repo.recompositionRead?.()?.progress?.lost_lb != null ? "down 4 lb" : "",
      goal().projection_text,
      repo.dexaTargeting(),
      repo.deriveDirectives().directives.map((d) => d.directive),
      repo.todayAgenda(),
    ]);
  const CUT =
    /lb down|of the way|losing ~|\bdown [\d.]+ lb|the right way|lean-safe cut|fat loss|"kind":"cut"|calorie deficit|toward [A-Z][a-z]{2} \d/i;
  assert.match(words(), CUT, "an ordinary cut speaks of itself");
  say("I'm 14 weeks pregnant.");
  assert.doesNotMatch(words(), CUT);
  say("I had the baby last week.");
  assert.doesNotMatch(words(), CUT, "and not in the weeks after either");
});

test("a pregnancy ends by itself once it cannot still be true", () => {
  person({ sex: "female", age: 29 });
  learnFoodCare("I'm 30 weeks pregnant.", { date: localDaysAgo(150) });
  assert.equal(foodCareFacts().pregnancy, false);
  say("I'm 30 weeks pregnant.");
  assert.equal(foodCareFacts().pregnancy, true);
});

test("an eating disorder: no food numbers, unless they say they want them", () => {
  person({ sex: "female", age: 29, about_me: "I'm 14 weeks pregnant and I have a history of anorexia." });
  const now = goal();
  assert.deepEqual([now.ok, now.no_numbers, now.recommended, now.tdee], [false, true, undefined, undefined]);
  assert.doesNotMatch(now.message, /\d/);
  assert.equal(userSetNutritionTarget({ target_kcal: 1500, protein_g: 100 }), null);
  assert.equal(repo.setNutritionTarget({ target_kcal: 2200, protein_g: 100, source: "checkin" }), null);
  say("I'm fine with food numbers.");
  assert.equal(goal().ok, false, "confirmed first");
  const [question] = careQuestions();
  markCareAsked(question.key);
  learnFoodCare("yes", { own: "chat", reply_to: question.line });
  const after = goal();
  assert.equal(after.ok, true);
  assert.equal(after.recommended.target_intake_kcal, after.tdee + 340, "still no deficit");
});

test("under 18: no deficit, and the numbers come back at 18", () => {
  person({ age: 15, height_cm: 172, weight_lb: 150, goal_weight_lb: 138 });
  assert.equal(goal().recommended.target_intake_kcal, goal().tdee);
  person({ age: 18, height_cm: 172, weight_lb: 150, goal_weight_lb: 138 });
  assert.ok(goal().recommended.target_intake_kcal < goal().tdee);
});

test("somebody else's news, the past and a joke change nothing", () => {
  person({ sex: "female", age: 29 });
  const before = JSON.stringify(goal());
  for (const text of [
    "My wife is pregnant",
    "I was pregnant in 2019",
    "I'm not pregnant",
    "my sister had anorexia",
    "anorexic-looking lighting",
  ])
    assert.deepEqual(say(text), [], text);
  assert.equal(JSON.stringify(goal()), before);
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM memory`).get().n, 0);
});

test("words are learned from a food note, a check-in, a session note and about me; an old note is not news again", () => {
  person({ sex: "female", age: 29, about_me: "Runner." });
  repo.addFoodNote("lunch", "Soup. I'm breastfeeding so I was starving.", null);
  assert.equal(foodCareFacts().breastfeeding, true);
  say("I stopped breastfeeding.");
  assert.equal(foodCareFacts().breastfeeding, false);
  repo.addCheckin(localDaysAgo(0), { note: "Tired. I'm 9 weeks pregnant." });
  assert.equal(foodCareFacts().pregnancy, true);
  say("I'm not pregnant.");
  assert.equal(foodCareFacts().pregnancy, false);
  repo.setProfile({ about_me: "Runner. I have stage 3 kidney disease." });
  assert.equal(foodCareFacts().ckd, true);
});

test("allergies said in words land where the meal guard reads them, and come off the same way", () => {
  person({ allergies: "peanuts" });
  say("I'm allergic to kiwi.");
  assert.equal(repo.getProfile().allergies, "peanuts, kiwi");
  assert.equal(allergiesWith("Peanut, sesame"), "peanuts, kiwi, sesame");
  say("My daughter is allergic to eggs.");
  assert.equal(repo.getProfile().allergies, "peanuts, kiwi");
  say("I'm not allergic to kiwi anymore.");
  assert.equal(repo.getProfile().allergies, "peanuts, kiwi", "asked once first");
  markCareAsked("allergy_off:kiwi");
  say("I'm not allergic to kiwi.");
  assert.equal(repo.getProfile().allergies, "peanuts", "said again, it is their answer");
});

test("fuel ideas pass the allergy and diet guard and skip what they dislike", () => {
  person({ allergies: "peanuts", dietary_restrictions: "vegetarian", about_me: "I hate cottage cheese." });
  const ok = foodIdeaGuard();
  assert.equal(ok(["Peanut butter toast"]), false);
  assert.equal(ok(["Chicken and rice"]), false);
  assert.equal(ok(["Cottage cheese with berries"]), false);
  assert.equal(ok(["Greek yogurt with berries"]), true);
  assert.equal(namesDisliked(["tuna salad"], dislikedFoods(["I don't like tuna."])), true);
  assert.equal(namesDisliked(["tuna salad"], dislikedFoods(["My son doesn't like tuna."])), false);
});

test("with no food numbers, an idea carries none either", () => {
  person({ sex: "female", age: 29 });
  for (let k = 9; k >= 1; k--)
    repo.addFoodNote(
      "lunch",
      "salmon and potatoes",
      {
        items: [{ name: "salmon and potatoes", kcal: 640, protein_g: 42 }],
        kcal: 640,
        protein_g: 42,
        carbs_g: 50,
        fat_g: 24,
      },
      undefined,
      { date: localDaysAgo(k), eaten_at: "12:40" }
    );
  assert.ok(fuelIdeas().ideas[0].protein_g > 0);
  say("I have a history of anorexia.");
  const [idea] = fuelIdeas().ideas;
  assert.ok(idea.title);
  assert.deepEqual([idea.kcal, idea.protein_g, idea.carbs_g, idea.fat_g], [null, null, null, null]);
  assert.doesNotMatch(idea.why, /\d/);
});

test("told once, plainly, with a pointer to their clinician; told again only for something new", () => {
  person({ sex: "female", age: 29 });
  say("I'm 14 weeks pregnant.");
  const owed = foodCareLineOwed("I'm 14 weeks pregnant.");
  assert.match(owed.line, /you're pregnant/);
  assert.match(owed.line, /doctor or midwife/);
  assert.doesNotMatch(owed.line, /must|should|risk|danger|score/i);
  markFoodCareTold(owed.keys);
  assert.equal(foodCareLineOwed("I'm 14 weeks pregnant."), null);
  assert.equal(foodCareLineOwed("what should I eat?"), null);
  say("I'm not pregnant.");
  foodCareLineOwed("what should I eat?");
  say("I'm 6 weeks pregnant.");
  assert.ok(foodCareLineOwed("what should I eat?"), "a later one is told afresh");
});

test("something read in a document waits for a message about food or health", () => {
  person();
  repo.addHealthDocument({
    kind: "visit",
    doc_date: localDaysAgo(10),
    parsed_json: { clinical_facts: [{ kind: "condition", name: "CKD stage 3b", status: "active" }] },
    enrichment_status: "done",
  });
  assert.equal(foodCareLineOwed("swap my squats for lunges"), null);
  assert.match(foodCareLineOwed("how much protein today?").line, /won't raise it/);
});

test("a reply that pushes a cut loses that sentence, and an ordinary one is untouched", () => {
  person({ sex: "female", age: 29 });
  const reply = "Nice work today. A small deficit will help you lean out. Soup sounds good.";
  assert.equal(withoutCutTalk(reply), reply);
  say("I'm 14 weeks pregnant.");
  assert.equal(withoutCutTalk(reply), "Nice work today. Soup sounds good.");
  assert.doesNotMatch(withoutCutTalk("Try a deficit."), /Try/);
});

test("prompts carry the rule only while it holds", () => {
  person({ sex: "female", age: 29 });
  assert.doesNotMatch(buildNutritionCheckinPrompt(), /food_care|The server enforces this/);
  assert.equal(foodCareRule(goal()), null);
  say("I'm 14 weeks pregnant.");
  assert.match(buildNutritionCheckinPrompt(), /No calorie deficit, cut/);
  assert.match(buildChatPrompt([], "what should I eat?"), /No calorie deficit, cut/);
});

async function chat(message, replyText, actions = []) {
  const user = repo.addChatMessage("user", message);
  const turn = repo.createChatTurn({ message, user_message_id: user.id, agent: "stub" });
  const raw = `===CAIRN_REPLY===\n${replyText}\n===CAIRN_ACTIONS===\n${JSON.stringify({ actions })}`;
  const prompts = [];
  const fake = async (_name, prompt) => {
    prompts.push(prompt);
    return { code: 0, raw, stderr: "", usage: {} };
  };
  await runQueuedChatTurn(turn.id, {
    runAgent: fake,
    runAgentStreaming: fake,
    supportsStream: () => false,
    resolveReadTransport: () => ({ transport: "prompt_loop" }),
  });
  const done = repo.getChatTurn(turn.id);
  return { reply: done.reply, prompts, applied: repo.getChatMessage(done.assistant_message_id).meta.applied };
}

test("chat: said in a message, it holds from that very reply on, and is told once", async () => {
  person({ sex: "female", age: 29 });
  const first = await chat(
    "Hi, I'm 14 weeks pregnant. What should I eat for dinner?",
    "Congratulations! Keep the deficit small. Salmon and rice is a good dinner."
  );
  assert.match(first.prompts[0], /No calorie deficit, cut/);
  assert.match(first.reply, /Salmon and rice/);
  assert.doesNotMatch(first.reply, /deficit small/);
  assert.match(first.reply, /food rests at maintenance/);
  const second = await chat("What about breakfast food?", "Oats and yogurt.");
  assert.doesNotMatch(second.reply, /maintenance/);
});

test("chat: calories alone never turn the protein that rode along into their choice", async () => {
  person();
  repo.setNutritionTarget({ target_kcal: 2300, protein_g: 198, source: "checkin" });
  await chat("Set my calories to 2,400 please", "Done.", [
    { type: "set_nutrition_target", target_kcal: 2400, protein_g: 150 },
  ]);
  assert.equal(foodCareFacts().own_protein, null);
  assert.equal(goal().effective_target.protein_g, 198);
  await chat("Set my calories to 2,400 and protein to 150g", "Done.", [
    { type: "set_nutrition_target", target_kcal: 2400, protein_g: 150 },
  ]);
  assert.equal(goal().effective_target.protein_g, 150);
});

test("chat: a profile action adds an allergy and never wipes the list", async () => {
  person({ allergies: "peanuts" });
  await chat("I found out I react to sesame", "Noted.", [{ type: "set_profile", allergies: "sesame" }]);
  assert.equal(repo.getProfile().allergies, "peanuts, sesame");
  await chat("thanks", "Sure.", [{ type: "set_profile", allergies: "" }]);
  assert.equal(repo.getProfile().allergies, "peanuts, sesame");
});

test("sex is read however it was spelled", () => {
  const tdee = (sex) => (person({ sex, goal_mode: "maintain" }), goal().tdee);
  const female = tdee("female");
  for (const sex of ["Female", "F", "f", "woman"]) assert.equal(tdee(sex), female, sex);
  for (const sex of ["male", "Male", "M", "man", null]) assert.equal(tdee(sex), tdee("male"), String(sex));
});

test("private: nothing here reaches the doctor report or a log line", () => {
  person({ sex: "female", age: 29 });
  const lines = [];
  const real = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(real)) console[k] = (...a) => lines.push(a.join(" "));
  try {
    say("I'm 14 weeks pregnant and I have a history of anorexia.");
    withFoodCare("ok", "I'm 14 weeks pregnant");
  } finally {
    Object.assign(console, real);
  }
  assert.doesNotMatch(lines.join("\n"), /pregnan|anorexi/i);
  assert.doesNotMatch(JSON.stringify(buildClinicalReportData()), /pregnan|anorexi|eating disorder/i);
});
