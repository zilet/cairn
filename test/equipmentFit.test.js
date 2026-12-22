// Equipment as a filter: a lift that cannot be done here is stood in for by the nearest
// movement of the same pattern, or named on the card. Never dropped in silence.
import { test } from "node:test";
import assert from "node:assert/strict";
import "./_seed.js";
import { parseEquipmentCapability, standingCapability } from "../dist/repo/equipment-capability.js";
import { fitOrSubstitute, NO_STAND_IN_NOTES, STAND_IN_REASONS } from "../dist/repo/equipment-fit.js";
import { ladderFor, LADDER_PATTERNS, rungOf } from "../dist/repo/bodyweight-ladder.js";
import { setEquipmentProfile } from "../dist/repo/equipment.js";
import { classifyPattern } from "../dist/repo/exercise-variations.js";
import { liftAlternatives } from "../dist/repo/exercise-suggestions.js";
import { replacePlan } from "../dist/repo/plan.js";
import { addContextEvent } from "../dist/repo/health.js";
import { buildDailySessionDecision, gatherDailyDecisionSnapshot } from "../dist/repo/daily-decision.js";
import { deterministicComposedSession, normalizeComposedSession } from "../dist/repo/daily-composition.js";
import { buildProgramEvolutionPrompt, buildWeekComposePrompt } from "../dist/prompt/coach.js";
import { violatesReadingGrammar } from "../dist/repo/day-read.js";

const DAY = "2031-06-18";
const GYM_DAY = [
  ["Back Squat", 185],
  ["Barbell Bench Press", 185],
  ["Romanian Deadlift", 155],
  ["Barbell Bent Over Row", 135],
  ["Pull-Up", null],
  ["Overhead Press", 95],
  ["Cable Curl", 40],
];
const read = (text) => standingCapability(parseEquipmentCapability(text));

function gymPlan(items = GYM_DAY) {
  replacePlan([
    {
      day_number: 1,
      name: "Full body",
      items: items.map(([exercise, target_weight]) => ({ exercise, sets: 3, rep_low: 6, rep_high: 8, target_weight })),
    },
  ]);
}
function compose({ profile = null, request = null } = {}) {
  setEquipmentProfile(profile);
  const snapshot = gatherDailyDecisionSnapshot(DAY, {
    equipment: request,
    override: "train anyway",
    train_anyway: true,
  });
  const envelope = buildDailySessionDecision(snapshot);
  return { envelope, session: deterministicComposedSession(envelope) };
}
// Every planned lift is on the card, stood in for, or named in the card's words.
function accounted(session, items = GYM_DAY) {
  for (const [name] of items) {
    const there = session.items.some((i) => i.exercise === name || i.substitution_for === name);
    assert.ok(there || session.why.includes(name), `${name} vanished: ${session.why}`);
  }
}

test("a gym plan on a day with nothing keeps its movement patterns and says what it lost", () => {
  gymPlan();
  for (const setup of [{ profile: "no equipment" }, { profile: "full gym", request: "no equipment" }]) {
    const { session } = compose(setup);
    accounted(session);
    assert.ok(session.items.length >= 5, "not one easy walk");
    const patterns = new Set(session.items.map((i) => rungOf(i.exercise)?.pattern ?? classifyPattern(i.exercise)));
    for (const p of ["squat", "horizontal-push", "hinge", "horizontal-pull", "vertical-push"])
      assert.ok(patterns.has(p), p);
    assert.ok(session.items.every((i) => i.target_weight == null));
    assert.match(session.why, /Pull-Up/);
    for (const i of session.items) if (rungOf(i.exercise)) assert.ok(i.rep_low >= 5 && i.rep_high <= 15);
  }
});

test("bands and a bar, dumbbells, a hotel: each day is built on what is there", () => {
  gymPlan();
  const bands = compose({ profile: "bands and a pull-up bar" }).session;
  accounted(bands);
  assert.ok(bands.items.some((i) => i.exercise === "Pull-Up" && !i.substitution_for));
  assert.ok(bands.items.some((i) => i.exercise === "Band Row"));
  assert.ok(
    !bands.items.some((i) => /barbell|cable/i.test(i.exercise)),
    JSON.stringify(bands.items.map((i) => i.exercise))
  );
  const db = compose({ profile: "only dumbbells" }).session;
  accounted(db);
  assert.ok(
    db.items.some((i) => i.exercise === "DB Bench Press" && i.target_weight == null),
    "a load is never carried over"
  );
  const hotel = compose({ request: "hotel gym" }).session;
  accounted(hotel);
  assert.ok(hotel.items.some((i) => i.substitution_for === "Back Squat"));
});

test("a trip that says so decides its day, and a request outranks the trip", () => {
  gymPlan();
  addContextEvent({ kind: "trip", title: "Cabin week", detail: "No equipment there", start_date: DAY, end_date: DAY });
  assert.ok(compose({ profile: "full gym" }).session.items.some((i) => i.exercise === "Push-Up"));
  const asked = compose({ profile: "full gym", request: "full gym" }).session;
  assert.ok(asked.items.some((i) => i.exercise === "Barbell Bench Press"));
});

test("a gym and an unstated profile leave no trace in the decision", () => {
  gymPlan();
  for (const profile of [null, "full gym", "barbell, dumbbells, cables, machines"]) {
    const { envelope, session } = compose({ profile });
    assert.ok(!("on_hand" in envelope));
    assert.ok(!envelope.hard_constraints.some((c) => c.code === "equipment_limited"));
    assert.deepEqual(
      session.items.map((i) => i.exercise),
      GYM_DAY.map(([n]) => n)
    );
  }
});

test("an agent's card is held to the same answer", () => {
  gymPlan();
  const { envelope } = compose({ profile: "no equipment" });
  const { session, validation } = normalizeComposedSession(
    {
      title: "Card",
      why: "Agent card.",
      items: [
        { exercise: "Barbell Bench Press", sets: 3, rep_low: 6, rep_high: 8, target_weight: 185 },
        { exercise: "Leg Press", sets: 3, rep_low: 8, rep_high: 12, target_weight: 200 },
        { exercise: "Dead Bug", sets: 2, rep_low: 8, rep_high: 10 },
      ],
    },
    envelope
  );
  assert.ok(session.items.some((i) => i.exercise === "Push-Up" && i.target_weight == null));
  assert.ok(!session.items.some((i) => i.exercise === "Leg Press"));
  assert.ok(validation.rejected.some((r) => r.exercise === "Leg Press" && r.reason === "equipment_incompatible"));
});

test("a protected area is never what a stand-in loads", () => {
  gymPlan([
    ["Barbell Bench Press", 185],
    ["Back Squat", 185],
  ]);
  const none = read("no equipment");
  const answer = fitOrSubstitute("Barbell Bench Press", none, { allowed: () => false });
  assert.equal(answer.kind, "none");
  assert.equal(fitOrSubstitute("Barbell Bench Press", none, { taken: ["Push-Up"] }).stand_in.exercise, "Knee Push-Up");
  assert.equal(
    fitOrSubstitute("Bulgarian Split Squat", none, { target_weight: 40, steady: false }).stand_in.exercise,
    "Bodyweight Bulgarian Split Squat"
  );
  assert.equal(
    fitOrSubstitute("Back Squat", none, { steady: false, near: () => rungOf("Pistol Squat") }).stand_in.exercise,
    "Pistol Squat"
  );
  assert.equal(fitOrSubstitute("Pull-Up", none).kind, "none");
  assert.equal(fitOrSubstitute("Cable Curl", read("bands"), { target_weight: 40 }).stand_in.exercise, "Band Curl");
  assert.equal(fitOrSubstitute("Pull-Up", read("only a pull-up bar"), { target_weight: 20 }).kind, "fits");
});

test("the lift sheet offers only what is there", () => {
  setEquipmentProfile("no equipment");
  const names = liftAlternatives("Barbell Bench Press", { limit: 8 }).map((v) => v.name);
  assert.ok(names.includes("Push-Up"));
  assert.ok(
    names.every((n) => /push-up/i.test(n)),
    names.join()
  );
});

test("every rung is a known movement of its own, and nothing pulls on furniture", () => {
  const seen = new Set();
  for (const pattern of LADDER_PATTERNS)
    for (const r of ladderFor(pattern)) {
      assert.ok(!seen.has(r.name));
      seen.add(r.name);
      assert.equal(rungOf(r.name).name, r.name);
      assert.ok(r.rep_low <= r.rep_high);
      assert.doesNotMatch(`${r.name} ${r.setup ?? ""}`, /\b(table|door|chair|desk|sofa)\b/i);
    }
});

test("the coach's prompt follows the capability", () => {
  setEquipmentProfile("no equipment");
  for (const prompt of [buildWeekComposePrompt(), buildProgramEvolutionPrompt()]) {
    assert.match(prompt, /EQUIPMENT: NONE/);
    assert.doesNotMatch(prompt, /normal gym/);
  }
  setEquipmentProfile(null);
  assert.match(buildWeekComposePrompt(), /normal gym/);
  setEquipmentProfile("full gym");
  assert.match(buildWeekComposePrompt(), /AVAILABLE EQUIPMENT: barbell/);
});

test("the words are plain", () => {
  for (const line of [...STAND_IN_REASONS, ...NO_STAND_IN_NOTES]) {
    const text = line("Back Squat");
    assert.ok(!violatesReadingGrammar(text), text);
    assert.doesNotMatch(text, /\d|\bmust\b|\bshould\b|—/);
  }
});
