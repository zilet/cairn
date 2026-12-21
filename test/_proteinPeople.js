// Invented people for the protein recommendation: nobody here is real. Masses in kg, heights
// in cm. `about` is the answer, within the 5 g rounding, worked out from the published ranges.
const kg = (lb) => lb / 2.2046226218;
const tape = (low, value, high) => ({ measured: true, low, value, high });
const guess = (low, value, high) => ({ measured: false, low, value, high });

export const PEOPLE = [
  {
    name: "man 30, 80 kg, lifts, keeping",
    about: 130,
    p: { weight_kg: 80, height_cm: 180, age: 30, sex: "male", goal: "keep", lifts: true },
  },
  {
    name: "man 30, 80 kg, lifts, building",
    about: 145,
    p: { weight_kg: 80, height_cm: 180, age: 30, sex: "male", goal: "build", lifts: true, deficit_kcal: -200 },
  },
  {
    name: "woman 34, 60 kg, lifts, building",
    about: 110,
    p: { weight_kg: 60, height_cm: 165, age: 34, sex: "female", goal: "build", lifts: true, deficit_kcal: -150 },
  },
  {
    name: "man 35, 80 kg at 12% (scan), lifts, cutting",
    about: 190,
    p: {
      weight_kg: 80,
      height_cm: 180,
      goal_weight_kg: 76,
      age: 35,
      sex: "male",
      goal: "lose",
      lifts: true,
      trained: true,
      deficit_kcal: 500,
      body_fat: tape(10, 12, 14),
      scan: { age_days: 40, lean_soft_tissue_kg: 67, bone_mineral_kg: 3.4 },
    },
  },
  {
    name: "man 41, 90 kg at 24% (scan), lifts, cutting, wants muscle",
    about: 175,
    p: {
      weight_kg: 90,
      height_cm: 180,
      goal_weight_kg: 82,
      age: 41,
      sex: "male",
      goal: "lose",
      muscle_goal: true,
      lifts: true,
      trained: true,
      deficit_kcal: 450,
      body_fat: tape(22, 24, 26),
      scan: { age_days: 60, lean_soft_tissue_kg: 65, bone_mineral_kg: 3.4 },
    },
  },
  {
    name: "the same man with no scan",
    about: 175,
    p: {
      weight_kg: 90,
      height_cm: 180,
      goal_weight_kg: 82,
      age: 41,
      sex: "male",
      goal: "lose",
      muscle_goal: true,
      lifts: true,
      trained: true,
      deficit_kcal: 450,
      body_fat: guess(18, 24, 30),
    },
  },
  {
    name: "woman 38, 62 kg at 22% (scan), lifts, small deficit",
    about: 125,
    p: {
      weight_kg: 62,
      height_cm: 168,
      age: 38,
      sex: "female",
      goal: "recomposition",
      lifts: true,
      trained: true,
      deficit_kcal: 200,
      body_fat: tape(20, 22, 24),
      scan: { age_days: 30, lean_soft_tissue_kg: 46, bone_mineral_kg: 2.5 },
    },
  },
  {
    name: "man 45, 150 kg, new to lifting, losing",
    about: 170,
    p: {
      weight_kg: 150,
      height_cm: 183,
      goal_weight_kg: 90,
      age: 45,
      sex: "male",
      goal: "lose",
      lifts: true,
      trained: false,
    },
  },
  {
    name: "man 50, 160 kg, no lifting, losing",
    about: 130,
    p: { weight_kg: 160, height_cm: 183, age: 50, sex: "male", goal: "lose", lifts: false },
  },
  {
    name: "woman 29, 45 kg, no lifting, health",
    about: 55,
    p: { weight_kg: 45, height_cm: 152, age: 29, sex: "female", goal: "health", lifts: false },
  },
  {
    name: "woman 26, 47 kg, lifts, building",
    about: 85,
    p: { weight_kg: 47, height_cm: 155, age: 26, sex: "female", goal: "build", lifts: true, deficit_kcal: 0 },
  },
  {
    name: "woman 72, 65 kg, no lifting, health",
    about: 90,
    p: { weight_kg: 65, height_cm: 162, age: 72, sex: "female", goal: "health", lifts: false },
  },
  {
    name: "man 70, 78 kg, lifts, building",
    about: 125,
    p: { weight_kg: 78, height_cm: 175, age: 70, sex: "male", goal: "build", lifts: true, deficit_kcal: 0 },
  },
  {
    name: "woman 68, 80 kg, no lifting, losing",
    about: 100,
    p: { weight_kg: 80, height_cm: 162, age: 68, sex: "female", goal: "lose", lifts: false },
  },
  {
    name: "woman 48, 95 kg, GLP-1, no lifting",
    about: 105,
    p: { weight_kg: 95, height_cm: 165, age: 48, sex: "female", goal: "lose", lifts: false, glp1: true },
  },
  {
    name: "man 44, 110 kg, GLP-1, lifts, wants muscle",
    about: 165,
    p: {
      weight_kg: 110,
      height_cm: 180,
      age: 44,
      sex: "male",
      goal: "lose",
      lifts: true,
      muscle_goal: true,
      glp1: true,
    },
  },
  {
    name: "woman 33, 58 kg, runner, no lifting",
    about: 105,
    p: { weight_kg: 58, height_cm: 168, age: 33, sex: "female", goal: "health", lifts: false, endurance: true },
  },
  {
    name: "man 39, 75 kg, runs and lifts, keeping",
    about: 135,
    p: { weight_kg: 75, height_cm: 178, age: 39, sex: "male", goal: "keep", lifts: true, endurance: true },
  },
  {
    name: "man 28, 105 kg at 14% (scan), lifts, building",
    about: 215,
    p: {
      weight_kg: 105,
      height_cm: 183,
      age: 28,
      sex: "male",
      goal: "build",
      lifts: true,
      trained: true,
      deficit_kcal: -250,
      body_fat: tape(12, 14, 16),
      scan: { age_days: 20, lean_soft_tissue_kg: 86, bone_mineral_kg: 4.3 },
    },
  },
  {
    name: "man 57, 85 kg, kidney condition, lifts",
    about: 110,
    p: { weight_kg: 85, height_cm: 178, age: 57, sex: "male", goal: "keep", lifts: true, kidney_disease: true },
  },
];

export { guess, kg, tape };
