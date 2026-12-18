import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "./_seed.js";
import { addHealthDocument, setHealthDocEnrichStatus } from "../dist/repo/health.js";
import { healthResultArrival } from "../dist/domain/health/result-arrival.js";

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
  db.prepare("UPDATE health_document_arrivals SET processed_at='2025-03-03 12:00:00' WHERE document_id=?").run(
    fresh.id
  );
  setHealthDocEnrichStatus(fresh.id, "done");
  assert.equal(healthResultArrival(true), null);
  assert.equal(healthResultArrival(false).id, fresh.id);
});

test("an unconfirmed scan shows its written impression and comparable prior study", () => {
  const scan = (date, region, impression) =>
    addHealthDocument({
      kind: "imaging",
      doc_date: date,
      enrichment_status: "done",
      parsed_json: {
        imaging_study: {
          study: { modality: "MRI" },
          anatomy: { body_region: region },
          report: { impression },
          verification: { user_confirmed: false },
        },
      },
    });
  const earlier = scan("2025-01-02", "hip", "Previous report.");
  scan("2025-02-02", "knee", "A different region.");
  const current = scan("2025-03-02", "hip", "Current report.");
  const result = healthResultArrival(false);
  assert.equal(result.id, current.id);
  assert.equal(result.summary, "Current report.");
  assert.equal(result.confirmed, false);
  assert.deepEqual(result.guides, []);
  assert.equal(result.previousStudy.id, earlier.id);
  assert.equal(healthResultArrival(false, earlier.id).summary, "Previous report.");
});
