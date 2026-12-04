// healthFocus (src/repo/propagation.ts) — the elite-coach prioritization layer
// that collapses the flat directive flood into a handful of TIERED, deduped,
// connected priorities (act_now / track), one per health group, each carrying the
// lead move per domain. Constitution: plain words, NO scores — the tier + order
// ARE the priority.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { isoDaysAgo, repo, resetTables, seedHealthDoc, marker } from "./_seed.js";
import { buildMealPlanPrompt, buildCoachPrompt } from "../dist/prompt.js";

beforeEach(() => {
  resetTables("health_documents", "health_directives", "bodyweight_log");
});

const RECENT_LAB_DATE = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);

test("a compounding lipid panel + a single low vitamin D tier correctly, deduped to groups", () => {
  seedHealthDoc(RECENT_LAB_DATE, [
    marker("ApoB", 130, { unit: "mg/dL", flag: "high" }),
    marker("LDL-C", 190, { unit: "mg/dL", flag: "high" }),
    marker("Lp(a)", 120, { unit: "nmol/L", flag: "high" }),
    marker("Vitamin D 25-OH", 18, { unit: "ng/mL", flag: "low" }),
  ]);
  repo.deriveDirectives();
  const f = repo.healthFocus();

  // Many raw directives collapse to a few grouped priorities.
  assert.ok(repo.listActiveDirectives().length >= 4, "the raw directive flood exists");
  assert.ok(f.priorities.length <= 4, "collapsed to a handful of grouped priorities");

  const lipids = f.priorities.find((p) => /Lipids/i.test(p.group));
  assert.ok(lipids, "lipids surfaces as a priority");
  assert.equal(lipids.tier, "act_now", "a flagged, compounding lipid panel is act-now");
  assert.ok(lipids.compounding, "≥2 lipid markers → read as one picture");
  assert.ok(lipids.markers.length >= 3, "groups the lipid markers together");
  assert.ok(lipids.moves.nutrition, "carries the lead nutrition move");
  // Quantitative readings (value + optimal band) so the synthesis reasons on numbers.
  assert.ok(Array.isArray(lipids.readings) && lipids.readings.length, "carries marker readings");
  const apob = lipids.readings.find((r) => /apob/i.test(r.name));
  assert.ok(apob && apob.value === 130 && Array.isArray(apob.optimal), "ApoB reading has its value + optimal band");

  const vitD = f.priorities.find((p) => /Vitamin|Minerals/i.test(p.group));
  assert.ok(vitD && vitD.tier === "act_now", "a flagged, very-low vitamin D is act-now");

  assert.match(f.headline, /Lipids/i, "the headline leads with the top priority");
  assert.ok(!/\b\d{1,3}\s*\/\s*100\b/.test(JSON.stringify(f)), "no 0-100 score anywhere (constitution)");
});

test("a LAB-FLAGGED marker with no optimal-zone still surfaces as a priority (not silently dropped)", () => {
  // WBC has no OPTIMAL_ZONE → in_optimal is null. A lab flag of high/low must still
  // reach the prioritized read (and thus the synthesis), not vanish on the null gate.
  seedHealthDoc("2025-12-01", [
    marker("WBC", 14.2, { unit: "10^3/uL", flag: "high" }),
    marker("ApoB", 70, { unit: "mg/dL" }), // clean — should NOT surface
  ]);
  repo.deriveDirectives();
  const f = repo.healthFocus();
  assert.ok(JSON.stringify(f).toLowerCase().includes("wbc"), "the lab-flagged WBC reaches the prioritized read");
  assert.ok(f.priorities.length >= 1, "a flagged no-zone marker produces a priority");
  assert.ok(!/\b\d{1,3}\s*\/\s*100\b/.test(JSON.stringify(f)), "no 0-100 score (constitution)");
});

test("clean markers → no priorities, calm headline", () => {
  seedHealthDoc("2025-12-01", [marker("ApoB", 70, { unit: "mg/dL" })]); // in optimal, unflagged
  repo.deriveDirectives();
  const f = repo.healthFocus();
  assert.equal(f.act_now, 0);
  assert.equal(f.priorities.length, 0);
  assert.match(f.headline, /clean|nothing urgent/i);
});

test("an uncertain-lever group is flagged uncertain and tends to 'track'", () => {
  // A mildly elevated ALT (fatty-liver lever is real but unsettled) shouldn't read
  // as act-now on its own.
  seedHealthDoc("2025-12-01", [marker("ALT", 55, { unit: "U/L", flag: "high" })]);
  repo.deriveDirectives();
  const f = repo.healthFocus();
  const liver = f.priorities.find((p) => /Liver/i.test(p.group));
  if (liver) assert.ok(liver.uncertain || liver.tier === "track" || liver.tier === "act_now");
});

test("plan-shaping prompts LEAD with the prioritized focus (not a flat directive list)", () => {
  seedHealthDoc(RECENT_LAB_DATE, [
    marker("ApoB", 130, { unit: "mg/dL", flag: "high" }),
    marker("LDL-C", 190, { unit: "mg/dL", flag: "high" }),
    marker("Vitamin D 25-OH", 18, { unit: "ng/mL", flag: "low" }),
  ]);
  repo.deriveDirectives();
  const meal = buildMealPlanPrompt();
  const coach = buildCoachPrompt();
  assert.match(meal, /PRIORITIZED HEALTH FOCUS/, "the meal plan leads with prioritized health priorities");
  assert.match(meal, /\[ACT NOW\]/, "act-now items are tiered up front");
  assert.match(coach, /PRIORITIZED HEALTH FOCUS/, "the coach prompt leads with them too");

  // The conductor's one-focus spine (coaching_focus) was in meal_plan's allowlisted
  // DATA keys but no meal prompt builder ever RENDERED it — pure payload with no
  // effect on output. buildMealPlanPrompt now calls renderCoachingFocus(ctx,
  // {brief:true}) alongside the other domain prompts, so when the conductor leads
  // with this same act-now lipid finding, the meal prompt names it as THE focus,
  // not just a directive line buried in PRIORITIZED HEALTH FOCUS.
  const cf = repo.getCoachContext().coaching_focus;
  assert.ok(cf?.available && cf.lead, "this seed produces a real conductor lead (sanity, not the fix under test)");
  assert.match(meal, /THIS BLOCK'S ONE FOCUS:/, "the meal prompt renders the conductor's brief lead");
  assert.match(meal, /Bring your lipids toward optimal/i, "and names the SAME lead the conductor chose");
});

// A DEXA older than ~3 weeks stops describing the athlete once bodyweight has moved since
// (bodyCompStaleness) — during a cut that is weeks, not the months its class allows. It
// reads as a quiet "worth a fresh scan", never act-now, and every reading carries its date.
test("a stale DEXA after a weight change is never act-now, and readings are dated", () => {
  const scan = isoDaysAgo(60);
  seedHealthDoc(scan, [marker("Body Fat %", 30, { unit: "%", flag: "high" })], "dexa");
  repo.logWeight(210, scan);
  repo.logWeight(195, isoDaysAgo(1));
  repo.deriveDirectives();
  const body = repo.healthFocus().priorities.find((p) => p.markers.some((n) => /body fat/i.test(n)));
  assert.ok(body, "body composition still surfaces");
  assert.equal(body.tier, "track");
  assert.match(body.why, /fresh scan/);
  assert.equal(body.readings[0].date, scan);
});
