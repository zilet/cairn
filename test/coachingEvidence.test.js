// Contract for the training and nutrition evidence pack (src/coachingEvidence.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { COACHING_EVIDENCE, coachingEvidenceFreshness, coachingEvidenceReview } from "../dist/coachingEvidence.js";
import { isPlausibleSourceUrl, normalizeEvidenceDate } from "../dist/evidenceGovernance.js";
import { evidenceSummary } from "../dist/repo/evidence.js";

const NOW = "2026-12-21T12:00:00Z";

test("entries are uniquely identified, sourced, dated and unexpired on a fixed clock", () => {
  const ids = COACHING_EVIDENCE.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const e of COACHING_EVIDENCE) {
    assert.ok(e.id && e.claim.trim() && e.source_title.trim(), e.id);
    assert.ok(isPlausibleSourceUrl(e.url) && e.url.startsWith("https://"), `${e.id}: ${e.url}`);
    assert.ok(Number.isInteger(e.year) && e.year >= 1990 && e.year <= 2026, e.id);
    assert.ok(["high", "moderate", "low"].includes(e.certainty), e.id);
    assert.ok(["opened", "source_only"].includes(e.source_status), e.id);
    assert.equal(typeof e.convention, "boolean", e.id);
    assert.equal(normalizeEvidenceDate(e.reviewed_at), e.reviewed_at, e.id);
    assert.equal(normalizeEvidenceDate(e.review_due), e.review_due, e.id);
    assert.ok(e.review_due > e.reviewed_at, e.id);
    assert.notEqual(coachingEvidenceFreshness(e, NOW), "expired", e.id);
  }
});

test("every governs key is a stable string, and a file#symbol key points at real code", () => {
  for (const e of COACHING_EVIDENCE) {
    assert.ok(e.governs.length > 0, e.id);
    for (const key of e.governs) {
      assert.match(key, /^(rule:[a-z_]+(\.[a-z_]+)+|[a-z/-]+\.ts#[A-Za-z0-9_]+)$/, `${e.id}: ${key}`);
      if (key.startsWith("rule:")) continue;
      const [file, symbol] = key.split("#");
      const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
      assert.match(source, new RegExp(`export (const|function) ${symbol}\\b`), `${e.id}: ${key}`);
    }
  }
});

test("review counts follow the clock and ride the evidence summary", () => {
  const total = COACHING_EVIDENCE.length;
  assert.deepEqual(coachingEvidenceReview(NOW), { total, current: total, review_due: 0, expired: 0 });
  assert.equal(coachingEvidenceReview("2027-06-01").review_due, total);
  assert.equal(coachingEvidenceReview("2027-07-01").expired, total);
  assert.equal(evidenceSummary().coaching_review.total, total);
});
