// Invented people whose protein food-care.ts decides: a clinician's number, a number of their
// own, kidneys, dialysis, pregnancy, breastfeeding, an eating disorder, under 18, underweight.
// test/fixtures/protein-protected.json holds what the food-safety round (83bc6a4c) answered
// for each of them, recorded from that code; proteinTargets.test.js holds today's code to it.
import { userSetNutritionTarget } from "../dist/domain/brain/autonomy-service.js";
import { cutTargetState } from "../dist/repo/cut-target.js";
import { learnFoodCare } from "../dist/repo/food-care-learn.js";
import { mealPlanFloorRefs } from "../dist/repo/verify-floors.js";
import { localDaysAgo, repo, seedHealthDoc } from "./_seed.js";

const MAN = {
  sex: "male",
  age: 45,
  height_cm: 180,
  weight_lb: 198,
  goal_weight_lb: 185,
  goal_mode: "lose",
  activity_factor: 1.5,
};
const WOMAN = {
  sex: "female",
  age: 30,
  height_cm: 168,
  weight_lb: 150,
  goal_weight_lb: 138,
  goal_mode: "lose",
  activity_factor: 1.5,
};
const say =
  (...lines) =>
  () =>
    lines.forEach((line) => learnFoodCare(line, { own: "chat" }));
const egfr = (value, days) => seedHealthDoc(localDaysAgo(days), [{ name: "eGFR", value, unit: "mL/min/1.73m2" }]);

export const PROTECTED = [
  { name: "clinician target below usual", body: MAN, given: say("My doctor told me to eat 90 g of protein a day.") },
  { name: "clinician target above usual", body: WOMAN, given: say("My dietitian wants me at 170 g of protein a day.") },
  { name: "clinician limit", body: MAN, given: say("My doctor said no more than 110 g of protein a day.") },
  { name: "clinician minimum", body: MAN, given: say("My doctor said at least 100 g of protein a day.") },
  { name: "own lower number in words", body: MAN, given: say("I want to keep my protein at 140 g a day.") },
  {
    name: "own lower number set",
    body: MAN,
    given: () => userSetNutritionTarget({ target_kcal: 2300, protein_g: 130, protein_stated: true }),
  },
  {
    name: "own number, then a clinician",
    body: MAN,
    given: say("I want to keep my protein at 140 g a day.", "My doctor told me to eat 100 g of protein a day."),
  },
  { name: "kidney disease", body: MAN, given: say("I have chronic kidney disease.") },
  { name: "kidney labs, twice", body: MAN, given: () => [egfr(50, 200), egfr(48, 20)] },
  {
    name: "kidney disease, own lower number",
    body: MAN,
    given: say("I have chronic kidney disease.", "I want to keep my protein at 95 g a day."),
  },
  { name: "dialysis", body: MAN, given: say("I'm on dialysis.") },
  { name: "pregnant", body: WOMAN, given: say("I'm 14 weeks pregnant.") },
  {
    name: "pregnant, own lower number",
    body: WOMAN,
    given: say("I'm 14 weeks pregnant.", "I want to keep my protein at 90 g a day."),
  },
  { name: "breastfeeding", body: WOMAN, given: say("I'm breastfeeding.") },
  { name: "eating disorder", body: WOMAN, given: say("I have anorexia.") },
  {
    name: "eating disorder, fine with numbers",
    body: WOMAN,
    given: say("I have anorexia, but I'm fine with calorie numbers."),
  },
  { name: "under 18", body: { ...MAN, age: 16, weight_lb: 150, goal_weight_lb: 140 }, given: () => {} },
  { name: "underweight", body: { ...WOMAN, weight_lb: 110, goal_weight_lb: 105 }, given: () => {} },
];

/** Every protein number this person meets, on each path that sets, clamps or shows one. */
export function answers({ body, given }) {
  repo.setProfile(body);
  given();
  const read = () => {
    const goal = repo.computeGoalCheck();
    return {
      recommended: goal.recommended?.protein_g ?? null,
      in_force: goal.effective_target?.protein_g ?? null,
      source: goal.care?.protein?.source ?? "usual",
      no_numbers: goal.no_numbers === true,
    };
  };
  const first = read();
  const day = repo.getDayIntake()?.target?.protein_g ?? null;
  const cut = cutTargetState().protein_floor_g ?? null;
  const wrote = (protein_g) =>
    repo.setNutritionTarget({ target_kcal: 2300, protein_g, source: "checkin" })?.protein_g ?? null;
  return {
    first,
    day,
    cut,
    plan_floor: mealPlanFloorRefs().proteinFloor,
    wrote_low: wrote(60),
    wrote_high: wrote(260),
    after: read(),
  };
}
