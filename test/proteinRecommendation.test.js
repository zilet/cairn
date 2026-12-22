// The protein number for one person (src/repo/protein-recommendation.ts). Everyone is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  fatFreeMassKg,
  LEAN_DEFICIT_G_PER_KG_FAT_FREE_MASS,
  nextProteinStep,
  PROTEIN_EVIDENCE,
  PROTEIN_G_PER_KG_BODY_WEIGHT,
  recommendProtein,
} from "../dist/repo/protein-recommendation.js";
import { proteinReferenceWeightLb } from "../dist/repo/protein-reference.js";
import { violatesReadingGrammar } from "../dist/repo/day-read-grammar.js";
import { PEOPLE, tape } from "./_proteinPeople.js";

const LB = 2.2046226218;
const person = (name) => structuredClone(PEOPLE.find((x) => x.name.startsWith(name)).p);
const exact = (p) => recommendProtein(p).basis.exact_g;
const keeper = person("man 30, 80 kg, lifts, keeping");
const cutter = person("man 41, 90 kg");
const has = (r, key) => r.reasons.some((x) => x.key === key);

for (const { name, about, p } of PEOPLE) {
  test(`${name}: about ${about} g`, () => {
    const r = recommendProtein(p);
    assert.equal(r.grams, about);
    assert.ok(r.low <= r.grams && r.grams <= r.high, `${r.low}-${r.high}`);
    assert.equal(r.grams % 5, 0);
    assert.ok(r.reasons.length > 0);
    const known = Object.values(PROTEIN_EVIDENCE);
    for (const reason of r.reasons) {
      assert.equal(violatesReadingGrammar(reason.text), null, reason.text);
      for (const id of reason.evidence) assert.ok(known.includes(id));
    }
    // Per kg of the weight they are: nobody lands outside what any source supports.
    assert.ok(r.grams / p.weight_kg >= 0.8 && r.grams / p.weight_kg <= 2.8, `${r.grams / p.weight_kg} g/kg`);
  });
}

// ---- order: what should only ever move it one way ----

function neverFalls(label, values, make) {
  let last = Number.NEGATIVE_INFINITY;
  for (const v of values) {
    const g = exact(make(v));
    assert.ok(g >= last - 0.11, `${label}: ${v} gave ${g} after ${last}`);
    last = g;
  }
}
const steps = (from, to, by) => Array.from({ length: Math.round((to - from) / by) + 1 }, (_, i) => from + i * by);

test("more weight, a deeper deficit and a leaner scan never lower it", () => {
  neverFalls("weight", steps(40, 200, 2), (weight_kg) => ({ ...keeper, weight_kg }));
  neverFalls("deficit", steps(0, 1200, 50), (deficit_kcal) => ({ ...cutter, deficit_kcal }));
  neverFalls("fat-free mass", steps(50, 80, 1), (m) => ({ ...cutter, scan: { age_days: 10, fat_free_mass_kg: m } }));
  neverFalls("leanness", steps(-32, -8, 1), (low) => ({
    ...cutter,
    scan: null,
    body_fat: tape(-low, -low + 2, -low + 4),
  }));
});

test("age without lifting only raises it", () => {
  const p = person("woman 72");
  neverFalls("age", steps(40, 85, 1), (age) => ({ ...p, age }));
});

test("a muscle goal raises it, and never past the top of the range", () => {
  for (const { p } of PEOPLE) {
    const plain = recommendProtein({
      ...p,
      goal: p.goal === "build" || p.goal === "recomposition" ? "keep" : p.goal,
      muscle_goal: false,
    });
    const wants = recommendProtein({ ...p, muscle_goal: true });
    assert.ok(wants.basis.exact_g >= plain.basis.exact_g);
    assert.ok(wants.grams <= wants.high);
  }
});

// ---- no cliffs ----

function noCliff(label, values, make, most) {
  let last = null;
  for (const v of values) {
    const g = exact(make(v));
    if (last != null) assert.ok(Math.abs(g - last) <= most, `${label} at ${v}: ${last} to ${g}`);
    last = g;
  }
}

test("nothing jumps at a birthday, for anyone", () => {
  for (const { name, p } of PEOPLE) noCliff(name, steps(55, 75, 1), (age) => ({ ...p, age }), 5);
});

test("a scan fades out as it ages, and its last day changes nothing", () => {
  for (const { name, p } of PEOPLE.filter((x) => x.p.scan)) {
    noCliff(name, steps(0, 420, 5), (d) => ({ ...p, scan: { ...p.scan, age_days: d } }), 3);
    const gone = exact({ ...p, scan: { ...p.scan, age_days: 400 } });
    assert.ok(Math.abs(gone - exact({ ...p, scan: null })) < 0.11);
  }
});

test("a body-fat estimate that widens into a guess fades out too", () => {
  noCliff("error", steps(1, 8, 0.25), (e) => ({ ...cutter, body_fat: tape(24 - e, 24, 24 + e) }), 4);
  const wide = exact({ ...cutter, body_fat: tape(17, 24, 31) });
  assert.ok(Math.abs(wide - exact({ ...cutter, body_fat: null, scan: null })) < 0.11);
});

test("the deficit slides in from maintenance", () => {
  noCliff("deficit", steps(-200, 1200, 25), (deficit_kcal) => ({ ...cutter, deficit_kcal }), 3);
});

// ---- units ----

test("a DEXA's lean leaves out bone: fat-free mass is lean plus bone", () => {
  assert.deepEqual(fatFreeMassKg({ age_days: 1, lean_soft_tissue_kg: 60, bone_mineral_kg: 3 }), {
    kg: 63,
    from: "lean_plus_bone",
  });
  assert.deepEqual(fatFreeMassKg({ age_days: 1, lean_soft_tissue_kg: 60, total_mass_kg: 80, fat_mass_kg: 17 }), {
    kg: 63,
    from: "total_minus_fat",
  });
  assert.deepEqual(fatFreeMassKg({ age_days: 1, total_mass_kg: 80, body_fat_pct: 20 }), {
    kg: 64,
    from: "body_fat_pct",
  });
  const alone = recommendProtein({ ...cutter, scan: { age_days: 10, lean_soft_tissue_kg: 65 } });
  assert.equal(alone.basis.fat_free_mass_from, "lean_without_bone");
  assert.match(alone.reasons.find((x) => x.key === "size_scan").text, /slightly low/);
});

test("per-kg-of-fat-free-mass rates meet fat-free mass, and only that", () => {
  // Fully lean, full deficit: the usual rate is exactly the published fat-free-mass one.
  const p = { ...person("man 35"), scan: { age_days: 1, fat_free_mass_kg: 70 } };
  assert.ok(Math.abs(exact(p) - 70 * LEAN_DEFICIT_G_PER_KG_FAT_FREE_MASS.rest) < 0.2);
  // And with no scan the body-weight rate meets body weight.
  assert.ok(Math.abs(exact(keeper) - 80 * PROTEIN_G_PER_KG_BODY_WEIGHT.lifting.rest) < 0.11);
  // A body-weight rate is never as high as the fat-free-mass range.
  for (const r of Object.values(PROTEIN_G_PER_KG_BODY_WEIGHT))
    assert.ok(r.high < LEAN_DEFICIT_G_PER_KG_FAT_FREE_MASS.low);
});

test("a scan in pounds, or one that fits no body, is left out and said so", () => {
  for (const lean_soft_tissue_kg of [65 * LB, 12]) {
    const r = recommendProtein({ ...cutter, scan: { age_days: 10, lean_soft_tissue_kg } });
    assert.ok(has(r, "scan_unusable"));
    assert.equal(r.basis.scan_share, 0);
  }
});

test("with no scan the size is the repo's own reference weight", () => {
  const p = person("man 50");
  const ours = recommendProtein(p).basis.reference_body_weight_kg;
  const theirs =
    proteinReferenceWeightLb({ weight_lb: p.weight_kg * LB, height_cm: p.height_cm, sex: p.sex, losing: true }) / LB;
  assert.ok(Math.abs(ours - theirs) < 0.06);
});

test("with energy in balance a lean scan never takes it past 2.2 g per kg of body weight", () => {
  const p = {
    ...person("man 28"),
    muscle_goal: true,
    scan: { age_days: 1, fat_free_mass_kg: 100 },
    body_fat: tape(4, 5, 6),
  };
  assert.ok(exact(p) <= 2.2 * 105 + 0.1);
});

// ---- signals ----

const withSignals = (signals, p = { ...cutter, muscle_goal: false }) => recommendProtein({ ...p, signals });

test("absent signals change nothing, and neither does one bad week or one lift", () => {
  const plain = withSignals(null).basis.exact_g;
  assert.equal(withSignals({}).basis.exact_g, plain);
  assert.equal(withSignals({ strength: null, lean_change: null, loss: null }).basis.exact_g, plain);
  assert.equal(withSignals({ strength: { units_judged: 1, units_slipping: 1 } }).basis.exact_g, plain);
  assert.equal(withSignals({ strength: { units_judged: 2, units_slipping: 1 } }).basis.exact_g, plain);
  assert.equal(withSignals({ loss: { share_per_week: 0.03, weeks: 1 } }).basis.exact_g, plain);
  assert.equal(withSignals({ recovery_strained: true }).basis.exact_g, plain);
});

test("strength slipping across movements in a cut raises it; poor recovery explains half", () => {
  const plain = withSignals(null).basis.exact_g;
  const slipping = withSignals({ strength: { units_judged: 6, units_slipping: 4 } });
  const tired = withSignals({ strength: { units_judged: 6, units_slipping: 4 }, recovery_strained: true });
  assert.ok(slipping.basis.exact_g > tired.basis.exact_g && tired.basis.exact_g > plain);
  assert.ok(slipping.grams <= slipping.high);
});

test("a lean change inside scan error, or an ordinary share of the loss, says nothing", () => {
  const plain = withSignals(null).basis.exact_g;
  const scans = (change_kg, weight_change_kg = -3, more = {}) =>
    withSignals({ lean_change: { change_kg, weight_change_kg, days_between: 100, age_days: 20, ...more } }).basis
      .exact_g;
  assert.equal(scans(-1.9), plain);
  assert.equal(scans(1.5), plain);
  assert.equal(scans(-3, -14), plain);
  assert.equal(scans(-3, -3, { days_between: 14 }), plain);
  assert.equal(scans(-3, -3, { age_days: 500 }), plain);
  assert.ok(scans(-3.5) > plain);
});

test("everything going wrong at once stops at the top", () => {
  const r = recommendProtein({
    ...cutter,
    deficit_kcal: 1000,
    signals: {
      strength: { units_judged: 5, units_slipping: 5 },
      lean_change: { change_kg: -6, days_between: 90, age_days: 5 },
      loss: { share_per_week: 0.02, weeks: 3 },
    },
  });
  assert.ok(r.grams <= r.high && r.high - r.grams <= 5);
});

test("strength holding keeps a fast cut mid-range; without that evidence it moves up", () => {
  const fast = { ...cutter, muscle_goal: false, deficit_kcal: 1000 };
  const holding = recommendProtein({ ...fast, signals: { strength: { units_judged: 5, units_slipping: 0 } } });
  assert.ok(has(holding, "holding"));
  assert.ok(exact(fast) > holding.basis.exact_g);
});

test("the signals of a cut say nothing when there is no cut", () => {
  const signals = { strength: { units_judged: 5, units_slipping: 5 }, loss: { share_per_week: 0.02, weeks: 4 } };
  assert.equal(exact({ ...keeper, deficit_kcal: 0, signals }), exact({ ...keeper, deficit_kcal: 0 }));
});

// ---- limits ----

const origin = (o, protein_g) => ({ origin: o, protein_g, since: "2031-01-01", why: "own_words" });

test("GLP-1 stays under 2 g per kg of reference weight whatever the signals", () => {
  const p = person("man 44");
  const r = recommendProtein({
    ...p,
    signals: { strength: { units_judged: 4, units_slipping: 4 }, loss: { share_per_week: 0.02, weeks: 4 } },
  });
  assert.ok(r.high / r.basis.reference_body_weight_kg < 2);
  assert.ok(r.grams <= r.basis.limit_g);
});

test("with no usable weight there is no number", () => {
  for (const weight_kg of [0, Number.NaN, 900]) assert.equal(recommendProtein({ ...keeper, weight_kg }).grams, null);
});

test("the module never opens the database", () => {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, dep] of readFileSync(file, "utf8").matchAll(/from "(\.[^"]+)"/g)) walk(join(dirname(file), dep));
  };
  walk(fileURLToPath(new URL("../dist/repo/protein-recommendation.js", import.meta.url)));
  assert.ok(![...seen].some((f) => /\/db\.js$/.test(f)), [...seen].join("\n"));
});

// ---- the dead band and the step ----

test("weigh-in noise never flips the number", () => {
  let previous_g = null;
  const seen = new Set();
  // 82.8 kg sits on a rounding line; a day's water is a kilo either way.
  for (let day = 0; day < 40; day++) {
    const r = recommendProtein({ ...keeper, weight_kg: 82.8 + Math.sin(day) * 1.2, previous_g });
    previous_g = r.grams;
    seen.add(r.grams);
  }
  assert.equal(seen.size, 1);
  assert.notEqual(recommendProtein({ ...keeper, weight_kg: 87, previous_g }).grams, previous_g);
});

test("the next step is at most 10 g from where they are, up or down", () => {
  assert.deepEqual(nextProteinStep(150, 103), { grams: 110, reached: false });
  assert.deepEqual(nextProteinStep(150, 144), { grams: 150, reached: true });
  assert.equal(nextProteinStep(140, 178).grams, 170);
  for (let from = 40; from <= 260; from++) {
    const s = nextProteinStep(150, from);
    assert.ok(Math.abs(s.grams - from) <= 10);
    assert.ok(Math.abs(s.grams - 150) <= Math.abs(from - 150));
  }
});

test("steps arrive, and never turn back", () => {
  const path = [];
  for (let g = 176; g !== 145 && path.length < 20; ) path.push((g = nextProteinStep(145, g).grams));
  assert.deepEqual(path, [170, 160, 150, 145]);
});

test("a limit is not approached in steps", () => {
  assert.equal(nextProteinStep(110, 200, 110).grams, 110);
});
