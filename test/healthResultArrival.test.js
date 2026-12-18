import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { db } from "./_seed.js";
import { addHealthDocument, setHealthDocEnrichStatus } from "../dist/repo/health.js";
import { addDirective } from "../dist/repo/directives.js";
import { confirmImagingStudy } from "../dist/repo/imaging.js";
import { healthDocsRouter } from "../dist/routes/health-docs.js";
import {
  dismissHealthResultArrival,
  healthResultArrival,
  linkHealthDocumentNote,
} from "../dist/domain/health/result-arrival.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("a processed result arrives once and compares its readings to an earlier draw", () => {
  const lab = (date, value, status) =>
    addHealthDocument({
      kind: "bloodwork",
      doc_date: date,
      enrichment_status: status,
      parsed_json: { markers: [{ name: "Ferritin", unit: "ng/mL", value }] },
    });
  const prior = lab("2025-01-02", 40, "done");
  db.prepare("UPDATE health_document_arrivals SET processed_at='2025-01-02 12:00:00' WHERE document_id=?").run(
    prior.id
  );
  const fresh = lab("2025-02-03", 46, "pending_confirm");
  assert.equal(healthResultArrival(true), null);
  setHealthDocEnrichStatus(fresh.id, "done");
  const result = healthResultArrival(true);
  assert.equal(result.id, fresh.id);
  const item = result.changes.find((m) => m.name.toLowerCase() === "ferritin");
  assert.equal(item.previousDate, "2025-01-02");
  assert.match(item.current, /^46\b/);
  assert.equal(result.changedCount, 1);
  assert.equal(result.previousDate, "2025-01-02");
  db.prepare("UPDATE health_document_arrivals SET processed_at='2025-03-03 12:00:00' WHERE document_id=?").run(
    fresh.id
  );
  setHealthDocEnrichStatus(fresh.id, "done");
  assert.equal(healthResultArrival(true), null);
  assert.equal(healthResultArrival(false).id, fresh.id);
});

test("derived child panels never win as the top-level arrival candidate", () => {
  const parent = addHealthDocument({
    kind: "bloodwork",
    doc_date: "2026-04-01",
    enrichment_status: "done",
    parsed_json: { markers: [{ name: "ApoB", unit: "mg/dL", value: 88 }] },
  });
  const child = addHealthDocument({
    kind: "bloodwork",
    doc_date: "2021-01-10",
    enrichment_status: "done",
    source_doc_id: parent.id,
    parsed_json: { markers: [{ name: "ApoB", unit: "mg/dL", value: 112 }] },
  });
  const arrivalToday = healthResultArrival(true);
  assert.equal(arrivalToday.id, parent.id);
  const arrivalLatest = healthResultArrival(false);
  assert.equal(arrivalLatest.id, parent.id);
  const explicitChild = healthResultArrival(false, child.id);
  assert.equal(explicitChild.id, child.id);
});

test("server-side dismiss hides an arrival from ?today=1 while keeping You and ?document= intact", () => {
  const doc = addHealthDocument({
    kind: "bloodwork",
    doc_date: "2026-05-01",
    enrichment_status: "done",
    parsed_json: { markers: [{ name: "Ferritin", unit: "ng/mL", value: 55 }] },
  });
  assert.equal(healthResultArrival(true).id, doc.id);
  const dismissed = dismissHealthResultArrival(doc.id);
  assert.equal(dismissed.ok, true);
  assert.equal(dismissed.document_id, doc.id);
  assert.equal(healthResultArrival(true), null);
  assert.equal(healthResultArrival(false).id, doc.id);
  assert.equal(healthResultArrival(false, doc.id).id, doc.id);
});

test("an unconfirmed scan shows its written impression and comparable prior study with case-insensitive laterality", () => {
  const scan = (date, region, laterality, impression) =>
    addHealthDocument({
      kind: "imaging",
      doc_date: date,
      enrichment_status: "done",
      parsed_json: {
        imaging_study: {
          study: { modality: "MRI" },
          anatomy: { body_region: region, laterality },
          report: { impression },
          verification: { user_confirmed: false },
        },
      },
    });
  const earlier = scan("2025-01-02", "hip", "Left", "Previous report.");
  scan("2025-02-02", "knee", "left", "A different region.");
  const current = scan("2025-03-02", "hip", "left", "Current report.");
  const result = healthResultArrival(false);
  assert.equal(result.id, current.id);
  assert.equal(result.summary, "Current report.");
  assert.equal(result.confirmed, false);
  assert.deepEqual(result.guides, []);
  assert.equal(result.previousStudy.id, earlier.id);
  assert.equal(result.previousStudy.date, "2025-01-02");
  assert.equal(result.previousStudy.summary, "Previous report.");
  assert.equal(healthResultArrival(false, earlier.id).summary, "Previous report.");
});

test("3-layer imaging arrival: radiologist measurements, linked clinician note, and confirmed directives", () => {
  const study = addHealthDocument({
    kind: "imaging",
    doc_date: "2026-03-15",
    enrichment_status: "done",
    parsed_json: {
      imaging_study: {
        study: { modality: "CT", procedure: "Coronary Artery Calcium Scan" },
        anatomy: { clinical_system: "cardiovascular", body_region: "coronary arteries" },
        report: {
          impression: "Mild coronary calcification; Agatston score 18.",
          findings: "Trace LAD calcified plaque.",
          comparison: "No prior CT available.",
        },
        findings: [
          {
            id: "f1",
            source: "report",
            clinical_system: "cardiovascular",
            body_region: "coronary arteries",
            finding_text: "Calcified plaque in LAD",
            measurements: [
              { name: "Total Calcium Score", value: 18, unit: "Agatston", qualifier: "45th percentile" },
            ],
          },
        ],
        recommendations: [
          {
            id: "rec-1",
            source: "report",
            recommendation_text: "Review lipid lowering targets with cardiologist.",
            timeframe: "at next visit",
            status: "recommended",
          },
        ],
        verification: { user_confirmed: false },
      },
    },
  });

  const note = addHealthDocument({
    kind: "visit_note",
    doc_date: "2026-03-20",
    enrichment_status: "done",
    summary: "Cardiology visit: keep ApoB under 70 mg/dL given mild CAC 18.",
    parsed_json: { clinical_facts: [] },
  });

  const linked = linkHealthDocumentNote(study.id, note.id);
  assert.equal(linked.ok, true);

  addDirective({
    source: "health_review",
    domain: "nutrition",
    marker: "Coronary Artery Calcium",
    directive_key: "cac-lipids",
    directive: "Prioritize soluble fiber and unsaturated fats to keep ApoB low.",
  });

  // Before confirmation: Layer 1 & Layer 2 present, Layer 3 gated.
  const beforeConfirm = healthResultArrival(false, study.id);
  assert.equal(beforeConfirm.impression, "Mild coronary calcification; Agatston score 18.");
  assert.equal(beforeConfirm.findings, "Trace LAD calcified plaque.");
  assert.equal(beforeConfirm.measurements[0].name, "Total Calcium Score");
  assert.equal(beforeConfirm.measurements[0].value, 18);
  assert.equal(beforeConfirm.clinicianNote.id, note.id);
  assert.equal(beforeConfirm.clinicianNote.date, "2026-03-20");
  assert.equal(beforeConfirm.clinicianNote.kind, "visit_note");
  assert.match(beforeConfirm.clinicianNote.text, /ApoB under 70/);
  assert.equal(beforeConfirm.confirmed, false);
  assert.deepEqual(beforeConfirm.guides, []);
  assert.equal(beforeConfirm.recommendations.length, 1);

  // After confirmation: Layer 3 surfaces matching active directives.
  confirmImagingStudy(study.id);
  const afterConfirm = healthResultArrival(false, study.id);
  assert.equal(afterConfirm.confirmed, true);
  assert.equal(afterConfirm.guides.length, 1);
  assert.equal(afterConfirm.guides[0].domain, "nutrition");
  assert.match(afterConfirm.guides[0].text, /soluble fiber/);
});

test("client health-arrival-client exports globals, formats lab headlines, 3-layer imaging, and calls dismiss", async () => {
  const esc = (v) =>
    String(v ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const calls = [];
  const stored = new Map();
  let dismissBtn = null;
  let cleared = false;
  const host = {
    isConnected: true,
    innerHTML: "",
    textContent: "",
    querySelectorAll: () => [],
    querySelector: (sel) => (sel === "[data-result-dismiss]" ? dismissBtn : null),
    replaceChildren: () => {
      cleared = true;
    },
  };
  const context = {
    Object,
    String,
    Number,
    Array,
    Math,
    Promise,
    escHtml: esc,
    escAttr: esc,
    absDate: (d) => d,
    state: {},
    activateTab: () => {},
    localStorage: {
      getItem: (k) => stored.get(k) ?? null,
      setItem: (k, v) => stored.set(k, String(v)),
    },
    api: async (path, opts) => {
      calls.push({ path, opts });
      if (path.startsWith("/health-docs/arrival")) {
        return {
          id: 42,
          kind: "bloodwork",
          date: "2026-04-10",
          title: "Bloodwork",
          summary: "",
          imaging: false,
          confirmed: true,
          impression: null,
          findings: null,
          measurements: [],
          previousStudy: null,
          clinicianNote: null,
          comparison: "",
          changes: [
            {
              key: "ferritin",
              name: "Ferritin",
              current: "46 ng/mL",
              previous: "40 ng/mL",
              previousDate: "2026-01-10",
              flagged: false,
            },
          ],
          changedCount: 3,
          previousDate: "2026-01-10",
          more: 4,
          guides: [],
          recommendations: [],
          dexaCompare: null,
          question: "Should we recheck ferritin in 3 months?",
          recheck: "Ferritin due in July.",
        };
      }
      return { ok: true };
    },
  };
  context.globalThis = context;
  vm.runInNewContext(readFileSync(join(root, "public/js/health-arrival-client.js"), "utf8"), context);
  assert.equal(typeof context.mountHealthArrival, "function");
  assert.equal(typeof context.healthArrivalHtml, "function");

  dismissBtn = { onclick: null };
  await context.mountHealthArrival(host, true);
  assert.match(host.innerHTML, /New labs from 2026-04-10: 3 things changed since 2026-01-10/);
  assert.match(host.innerHTML, /\+ 4 more markers/);
  assert.match(host.innerHTML, /Questions &amp; doctor packet|Questions & doctor packet/);

  dismissBtn.onclick();
  assert.equal(cleared, true);
  assert.equal(stored.get("cairn-result-dismissed"), "42");
  assert.ok(calls.some((c) => c.path === "/health-docs/42/arrival/dismiss" && c.opts?.method === "POST"));

  const imagingHtml = context.healthArrivalHtml(
    {
      id: 99,
      kind: "imaging",
      date: "2026-04-12",
      title: "CAC Scan <script>",
      summary: "Score 18",
      imaging: true,
      confirmed: true,
      impression: "Mild plaque",
      findings: "LAD calcification",
      measurements: [{ name: "Total Calcium Score", value: 18, value_text: null, unit: "Agatston", qualifier: null }],
      previousStudy: { id: 88, date: "2024-01-01", summary: "Score 10" },
      clinicianNote: { id: 77, date: "2026-04-14", kind: "visit_note", text: "Continue statin." },
      comparison: "Progressed slightly",
      changes: [],
      changedCount: 0,
      previousDate: null,
      more: 0,
      guides: [{ id: 1, domain: "nutrition", marker: "CAC", text: "Keep ApoB low." }],
      recommendations: [],
      dexaCompare: null,
      question: null,
      recheck: null,
    },
    false,
    false
  );
  assert.match(imagingHtml, /Radiologist report/);
  assert.match(imagingHtml, /Clinician note/);
  assert.match(imagingHtml, /What Cairn takes from it/);
  assert.doesNotMatch(imagingHtml, /<script>/);
});

test("healthDocsRouter arrival, dismiss, and link-note routes enforce validation and persist state", () => {
  const findHandler = (method, path) =>
    healthDocsRouter.stack
      .find((layer) => layer.route?.path === path && layer.route.methods[method])
      .route.stack.at(-1).handle;

  const mockRes = () => {
    const out = { statusCode: 200, body: null, headers: {} };
    return {
      out,
      setHeader(k, v) {
        out.headers[k] = v;
      },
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

  const study = addHealthDocument({
    kind: "imaging",
    doc_date: "2026-06-01",
    enrichment_status: "done",
    parsed_json: {
      imaging_study: {
        study: { modality: "MRI", procedure: "MRI Left Shoulder" },
        anatomy: { body_region: "shoulder", laterality: "left" },
        report: { impression: "Mild supraspinatus tendinosis." },
      },
    },
  });
  const note = addHealthDocument({
    kind: "visit_note",
    doc_date: "2026-06-03",
    enrichment_status: "done",
    summary: "Orthopedics note: conservative rehab.",
  });
  db.prepare("UPDATE health_document_arrivals SET processed_at='2025-01-01 12:00:00' WHERE document_id=?").run(
    note.id
  );

  const linkHandler = findHandler("post", "/:id/link-note");
  const badLink = mockRes();
  linkHandler({ params: { id: String(study.id) }, body: { note_doc_id: study.id } }, badLink);
  assert.equal(badLink.out.statusCode, 400);

  const okLink = mockRes();
  linkHandler({ params: { id: String(study.id) }, body: { note_doc_id: note.id } }, okLink);
  assert.equal(okLink.out.statusCode, 200);
  assert.equal(okLink.out.body.ok, true);

  const arrivalHandler = findHandler("get", "/arrival");
  const arrivalRes = mockRes();
  arrivalHandler({ query: { document: String(study.id) } }, arrivalRes);
  assert.equal(arrivalRes.out.statusCode, 200);
  assert.equal(arrivalRes.out.body.clinicianNote.id, note.id);

  const dismissHandler = findHandler("post", "/:id/arrival/dismiss");
  const dismissRes = mockRes();
  dismissHandler({ params: { id: String(study.id) } }, dismissRes);
  assert.equal(dismissRes.out.statusCode, 200);
  assert.equal(dismissRes.out.body.ok, true);

  const todayRes = mockRes();
  arrivalHandler({ query: { today: "1" } }, todayRes);
  assert.equal(todayRes.out.body, null);
});

test("healthResultArrival prioritizes changed markers above unchanged ones and ignores blank measurement values", () => {
  addHealthDocument({
    kind: "bloodwork",
    doc_date: "2026-01-01",
    enrichment_status: "done",
    parsed_json: {
      markers: [
        { name: "Albumin", unit: "g/dL", value: 4.5, flag: "normal" },
        { name: "Sodium", unit: "mmol/L", value: 140, flag: "normal" },
        { name: "ApoB", unit: "mg/dL", value: 88, flag: "normal" },
      ],
    },
  });
  const latest = addHealthDocument({
    kind: "bloodwork",
    doc_date: "2026-03-01",
    enrichment_status: "done",
    parsed_json: {
      markers: [
        { name: "Albumin", unit: "g/dL", value: 4.5, flag: "normal" },
        { name: "Sodium", unit: "mmol/L", value: 140, flag: "normal" },
        { name: "ApoB", unit: "mg/dL", value: 76, flag: "normal" },
      ],
    },
  });
  const imaging = addHealthDocument({
    kind: "imaging",
    doc_date: "2026-03-02",
    enrichment_status: "done",
    parsed_json: {
      imaging_study: {
        study: { modality: "CT", procedure: "Coronary calcium scan" },
        findings: [{ measurements: [{ name: "Agatston calcium score", value: "", unit: "AU" }] }],
      },
    },
  });
  const labArrival = healthResultArrival(false, latest.id);
  assert.match(labArrival.changes[0].name, /ApoB/, "changed marker sorts ahead of unchanged normal markers");
  const imgArrival = healthResultArrival(false, imaging.id);
  assert.equal(imgArrival.measurements.length, 0, "blank string measurement does not coerce to 0");
});
