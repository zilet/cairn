import assert from "node:assert/strict";
import { test } from "node:test";
import { resetTables } from "./_seed.js";
import { addHealthDocument } from "../dist/repo/health.js";
import { setSettings } from "../dist/repo/settings.js";
import { compareDexaScans } from "../dist/domain/health/dexa-compare.js";
import { healthResultArrival } from "../dist/domain/health/result-arrival.js";
import { healthDocsRouter } from "../dist/routes/health-docs.js";

test("compareDexaScans is quiet when no DEXA scan is on file", () => {
  const res = compareDexaScans();
  assert.equal(res.available, false);
  assert.equal(res.latest, null);
  assert.equal(res.previous, null);
  assert.deepEqual(res.deltas, []);
});

test("compareDexaScans handles a single baseline DEXA scan", () => {
  const baseline = addHealthDocument({
    kind: "dexa",
    doc_date: "2025-06-01",
    original_name: "DEXA 2025.pdf",
    enrichment_status: "done",
    parsed_json: {
      markers: [
        { name: "Body fat", value: 24.5, unit: "%" },
        { name: "Lean mass", value: 132.0, unit: "lb" },
      ],
    },
  });
  const res = compareDexaScans();
  assert.equal(res.available, true);
  assert.equal(res.latest.id, baseline.id);
  assert.equal(res.previous, null);
  assert.equal(res.deltas.find((d) => d.key === "body_fat_pct").delta, null);
  assert.match(res.headline, /Baseline DEXA/);
});

test("compareDexaScans compares latest vs previous DEXA across total/regional fat, lean mass, visceral fat, and BMD/T-score", () => {
  const earlier = addHealthDocument({
    kind: "dexa",
    doc_date: "2025-01-15",
    original_name: "DEXA Jan 2025.pdf",
    enrichment_status: "done",
    parsed_json: {
      markers: [
        { name: "Body fat", value: 26.4, unit: "%" },
        { name: "Total fat mass", value: 47.5, unit: "lb" },
        { name: "Lean mass", value: 128.0, unit: "lb" },
        { name: "Visceral fat", value: 1.8, unit: "lb" },
        { name: "Body fat - trunk", value: 28.0, unit: "%" },
        { name: "Lean mass - legs", value: 42.0, unit: "lb" },
        { name: "Total body BMD", value: 1.18, unit: "g/cm2" },
        { name: "T-score", value: -0.4, unit: "" },
      ],
    },
  });

  const latest = addHealthDocument({
    kind: "dexa",
    doc_date: "2025-07-15",
    original_name: "DEXA Jul 2025.pdf",
    enrichment_status: "done",
    parsed_json: {
      markers: [
        { name: "Body fat", value: 21.8, unit: "%" },
        { name: "Total fat mass", value: 38.2, unit: "lb" },
        { name: "Lean mass", value: 130.5, unit: "lb" },
        { name: "Visceral fat", value: 1.2, unit: "lb" },
        { name: "Body fat - trunk", value: 22.5, unit: "%" },
        { name: "Lean mass - legs", value: 43.4, unit: "lb" },
        { name: "Total body BMD", value: 1.21, unit: "g/cm2" },
        { name: "T-score", value: -0.2, unit: "" },
      ],
    },
  });

  const res = compareDexaScans();
  assert.equal(res.available, true);
  assert.equal(res.latest.id, latest.id);
  assert.equal(res.previous.id, earlier.id);
  assert.equal(res.days_between, 181);

  const byKey = new Map(res.deltas.map((d) => [d.key, d]));
  assert.equal(byKey.get("body_fat_pct").delta, -4.6);
  assert.equal(byKey.get("body_fat_pct").direction, "down");
  assert.equal(byKey.get("lean_mass").delta, 2.5);
  assert.equal(byKey.get("lean_mass").direction, "up");
  assert.equal(byKey.get("visceral_fat").delta, -0.6);
  assert.equal(byKey.get("fat_trunk").delta, -5.5);
  assert.equal(byKey.get("lean_legs").delta, 1.4);
  assert.equal(byKey.get("bmd_total").delta, 0.03);
  assert.equal(byKey.get("t_score").delta, 0.2);
  assert.ok(res.notes.some((n) => /Body fat down 4\.6%/.test(n)));

  // Arriving DEXA document attaches dexaCompare onto healthResultArrival.
  const arrival = healthResultArrival(false, latest.id);
  assert.equal(arrival.dexaCompare.available, true);
  assert.equal(arrival.dexaCompare.previous.id, earlier.id);
});

test("compareDexaScans normalizes kg inputs and formats mass deltas in athlete weight units", () => {
  setSettings({ weight_units: "kg" });
  addHealthDocument({
    kind: "dexa",
    doc_date: "2025-02-01",
    enrichment_status: "done",
    parsed_json: {
      markers: [
        { name: "Lean mass", value: 58.0, unit: "kg" },
        { name: "Visceral fat", value: 700, unit: "g" },
      ],
    },
  });
  addHealthDocument({
    kind: "dexa",
    doc_date: "2025-08-01",
    enrichment_status: "done",
    parsed_json: {
      markers: [
        { name: "Lean mass", value: 60.0, unit: "kg" },
        { name: "Visceral fat", value: 500, unit: "g" },
      ],
    },
  });
  const res = compareDexaScans();
  const lean = res.deltas.find((d) => d.key === "lean_mass");
  assert.equal(lean.unit, "kg");
  assert.equal(lean.current, 60);
  assert.equal(lean.previous, 58);
  assert.equal(lean.delta, 2);
  assert.equal(lean.deltaText, "+2 kg");
  const visc = res.deltas.find((d) => d.key === "visceral_fat");
  assert.equal(visc.unit, "kg");
  assert.equal(visc.current, 0.5);
  assert.equal(visc.previous, 0.7);
  assert.equal(visc.delta, -0.2);
});

test("GET /api/health-docs/dexa-compare route serves DEXA comparison and validates document query", () => {
  const handler = healthDocsRouter.stack
    .find((layer) => layer.route?.path === "/dexa-compare" && layer.route.methods.get)
    .route.stack.at(-1).handle;

  const mockRes = () => {
    const out = { statusCode: 200, body: null };
    return {
      out,
      setHeader() {},
      status(code) {
        out.statusCode = code;
        return this;
      },
      json(data) {
        out.body = data;
        return this;
      },
    };
  };

  addHealthDocument({
    kind: "dexa",
    doc_date: "2025-01-01",
    enrichment_status: "done",
    parsed_json: { markers: [{ name: "Body fat", value: 25, unit: "%" }] },
  });
  addHealthDocument({
    kind: "dexa",
    doc_date: "2025-07-01",
    enrichment_status: "done",
    parsed_json: { markers: [{ name: "Body fat", value: 22, unit: "%" }] },
  });

  const ok = mockRes();
  handler({ query: {} }, ok);
  assert.equal(ok.out.statusCode, 200);
  assert.equal(ok.out.body.available, true);
  assert.equal(ok.out.body.deltas[0].delta, -3);

  const bad = mockRes();
  handler({ query: { document: "abc" } }, bad);
  assert.equal(bad.out.statusCode, 400);
});

test("compareDexaScans rejects null/blank values, non-mass units, BIA scans, empty deltas, and compares earlier derived scans", () => {
  // InBody BIA printout filed as kind='dexa' must be excluded from DEXA comparisons.
  addHealthDocument({
    kind: "dexa",
    doc_date: "2026-02-01",
    original_name: "InBody 570 Scan",
    enrichment_status: "done",
    parsed_json: { markers: [{ name: "Body fat", value: 18, unit: "%" }] },
  });
  assert.equal(compareDexaScans().available, false);

  // Sparse bone-only scan with no matching METRIC_SPECS -> available: false (never empty box).
  const sparse = addHealthDocument({
    kind: "dexa",
    doc_date: "2026-02-05",
    enrichment_status: "done",
    parsed_json: { markers: [{ name: "L1-L4 BMD", value: 1.12, unit: "g/cm2" }] },
  });
  assert.equal(compareDexaScans(sparse.id).available, false);
  resetTables("health_documents");

  // Derived historical child DEXA scan from a multi-scan PDF stays eligible as `previous`.
  const parent = addHealthDocument({
    kind: "dexa",
    doc_date: "2026-03-01",
    enrichment_status: "done",
    parsed_json: {
      markers: [
        { name: "Body fat", value: 21.5, unit: "%" },
        { name: "Visceral fat", value: "", unit: "lb" },
        { name: "Visceral Fat Volume", value: 19.2, unit: "in³" },
        { name: "Lean mass", value: 78.5, unit: "%" },
      ],
    },
  });
  addHealthDocument({
    kind: "dexa",
    doc_date: "2025-11-01",
    source_doc_id: parent.id,
    enrichment_status: "done",
    parsed_json: { markers: [{ name: "Body fat", value: 24.0, unit: "%" }] },
  });

  const cmp = compareDexaScans();
  assert.equal(cmp.available, true);
  assert.equal(cmp.latest.id, parent.id);
  assert.equal(cmp.previous.date, "2025-11-01");
  assert.equal(cmp.deltas.find((d) => d.key === "visceral_fat"), undefined, "blank value and volume in³ rejected");
  assert.equal(cmp.deltas.find((d) => d.key === "lean_mass"), undefined, "percentage unit rejected on mass metric");
  assert.equal(cmp.deltas.find((d) => d.key === "body_fat_pct").delta, -2.5);
});
