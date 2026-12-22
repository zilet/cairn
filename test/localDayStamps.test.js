// A stored stamp is UTC; a day is the athlete's own. Every case below sits on a
// stamp whose UTC day is one later than the New York day.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { db, repo, resetTables } from "./_seed.js";
import { loadClientModule } from "./_dom.mjs";
import { runWithTimeZone } from "../dist/tz.js";
import { newestHealthDocDate } from "../dist/repo/health.js";
import { labDraws } from "../dist/repo/lab-draws.js";
import { bodyFatEstimate } from "../dist/repo/body-fat-estimate.js";
import { buildHealthExport } from "../dist/repo/health-export.js";
import { buildStrengthFacts } from "../dist/repo/goal-reviews.js";
import { lastDismissedOfferDay } from "../dist/repo/push-offer.js";
import { scheduleDirectiveRecheck } from "../dist/repo/doctor-loop.js";
import { flushBrainEventsForTest, resetBrainEventsForTest } from "../dist/brainEvents.js";
import { executeCoachReadTool } from "../dist/brain/read-tool-runtime.js";
import { lapseStalePushOffers } from "../dist/domain/training/push-offer.js";
import { captureProposalEvidence } from "../dist/repo/proposal-truth.js";
import { saveHealthSynthesis } from "../dist/repo/health-focus.js";
import { compareDexaScans } from "../dist/domain/health/dexa-compare.js";
import { searchRecords } from "../dist/domain/health/records-search.js";
import { dataCoverageRead } from "../dist/domain/health/data-coverage.js";
import { buildClinicalReportData, renderClinicalReportHTML, renderClinicalReportText } from "../dist/report.js";

const STAMP = "2026-03-10 02:00:00";
const DAY = "2026-03-09";
const inNewYork = (fn) => runWithTimeZone("America/New_York", fn);

beforeEach(() => {
  resetTables(
    "health_documents",
    "health_directives",
    "profile",
    "brain_decisions",
    "brain_expectations",
    "attention_schedule"
  );
});

// A record with no result date falls back to the day it was uploaded.
function undatedDoc(kind, parsed) {
  const doc = repo.addHealthDocument({ kind, parsed_json: parsed, enrichment_status: "done" });
  db.prepare("UPDATE health_documents SET created_at = ? WHERE id = ?").run(STAMP, doc.id);
  return doc;
}

const bodyFat = { name: "Body Fat", value: 18, unit: "%" };

test("an undated health record is dated by the athlete's upload day", () => {
  undatedDoc("dexa", {
    markers: [bodyFat],
    clinical_facts: [{ kind: "condition", name: "Mild scoliosis" }],
  });
  inNewYork(() => {
    assert.equal(newestHealthDocDate(), DAY);
    assert.equal(labDraws({ today: "2026-06-01" })[0].date, DAY);
    assert.equal(repo.getMarkerHistory().markers[0].latest.date, DAY);
    assert.equal(compareDexaScans().latest.date, DAY);
    assert.ok(JSON.stringify(searchRecords({ q: "dexa", asOf: "2026-06-01" }).sections).includes(`"date":"${DAY}"`));
    assert.ok(JSON.stringify(bodyFatEstimate(repo.getProfile(), "2026-03-12")).includes(DAY));
    assert.ok(JSON.stringify(buildHealthExport()).includes(`"recordDate":"${DAY}"`));
  });
});

test("an undated visit record counts on the athlete's upload day", () => {
  undatedDoc("visit_note", { summary: "Annual visit" });
  const read = JSON.stringify(inNewYork(() => dataCoverageRead({ asOf: "2026-06-01" })));
  assert.ok(read.includes(DAY), read);
  assert.ok(!read.includes("2026-03-10"), "the upload evening is not read as the next day");
});

test("evidence captured that evening includes the record uploaded that evening", () => {
  inNewYork(() => {
    const before = captureProposalEvidence(DAY).context_fingerprint;
    undatedDoc("bloodwork", { markers: [{ name: "Ferritin", value: 20 }] });
    assert.notEqual(captureProposalEvidence(DAY).context_fingerprint, before);
  });
});

test("a generate on the eve of a newer record reads stale", () => {
  repo.addHealthDocument({ kind: "bloodwork", doc_date: "2026-03-10", parsed_json: { markers: [] } });
  saveHealthSynthesis({ headline: "x", generated_at: "2026-03-10T02:00:00.000Z", source_doc_at: null });
  inNewYork(() => assert.equal(repo.getHealthSynthesisView().stale_reason, "new_labs"));
});

test("strength facts date a completion and a start on the athlete's day", () => {
  const facts = inNewYork(() => buildStrengthFacts({ completed_at: STAMP, created_at: "2026-02-10 02:00:00" }));
  const text = JSON.stringify(facts);
  assert.ok(text.includes(DAY), text);
  assert.ok(text.includes("2026-02-09"), text);
});

test("a dismissed push offer is remembered on the athlete's day", () => {
  const { decision } = repo.recordDecision({
    kind: "training_structure",
    domain: "training",
    summary: "offer",
    autonomy_tier: "ask",
    risk_class: "low",
    reversible: false,
    status: "rejected",
    context: { push_offer: true },
  });
  db.prepare("UPDATE brain_decisions SET created_at = ? WHERE id = ?").run(STAMP, decision.id);
  inNewYork(() => assert.equal(lastDismissedOfferDay(), DAY));
});

test("a recheck counts from the day the athlete tapped Done", () => {
  const entry = inNewYork(() =>
    scheduleDirectiveRecheck({ marker: "Ferritin", directive: "Recheck ferritin.", status_at: STAMP })
  );
  assert.equal(String(entry.last_checked).slice(0, 10), DAY);
});

test("the clinical report prints the athlete's day as its generated date", () => {
  inNewYork(() => {
    const data = { ...buildClinicalReportData(), generated: "2026-03-10T02:00:00.000Z" };
    for (const rendered of [renderClinicalReportText(data), renderClinicalReportHTML(data)]) {
      assert.match(rendered, /Generated (Mar 9|9 Mar|March 9|2026-03-09)/);
    }
  });
});

test("an undated draw on the anchor's own day is not a newer draw", () => {
  repo.addDirective({
    source: "markers",
    domain: "nutrition",
    marker: "Ferritin",
    directive: "Add an iron source.",
    trigger_value: 20,
    trigger_side: "low",
    trigger_date: "2026-01-05",
    status: "active",
  });
  repo.addHealthDocument({
    kind: "bloodwork",
    doc_date: "2026-01-05",
    parsed_json: { markers: [{ name: "Ferritin", value: 20, flag: "low" }] },
  });
  inNewYork(() => {
    const first = repo.markerInterventionRecording("nutrition", DAY);
    repo.recordDecision(
      {
        kind: "meal_plan",
        domain: "nutrition",
        summary: "anchored",
        autonomy_tier: "ask",
        risk_class: "low",
        reversible: false,
        status: "applied",
        effective_date: DAY,
      },
      [{ ...first.expectation, window_start: DAY }]
    );
    undatedDoc("bloodwork", { markers: [{ name: "Ferritin", value: 22, flag: "low" }] });
    assert.equal(repo.markerInterventionRecording("nutrition", DAY).expectation, null);
  });
});

test("an outcome anchors a directive on the athlete's day when it has no reading date", () => {
  const directive = repo.addDirective({
    source: "markers",
    domain: "nutrition",
    marker: "LDL-C",
    directive: "Hold the fibre lever.",
    trigger_value: 173,
    trigger_side: "high",
    status: "active",
  });
  db.prepare("UPDATE health_directives SET created_at = ?, trigger_date = NULL WHERE id = ?").run(STAMP, directive.id);
  repo.addHealthDocument({
    kind: "bloodwork",
    doc_date: "2026-03-10",
    parsed_json: { markers: [{ name: "LDL-C", value: 150, unit: "mg/dL", flag: "high" }] },
  });
  const { annotations } = inNewYork(() => repo.healthOutcomeAnnotations());
  assert.equal(annotations.find((a) => a.directive_id === directive.id)?.follow_up.date, "2026-03-10");
});

test("the coach's body-composition read dates an undated DEXA on the athlete's day", () => {
  undatedDoc("dexa", { markers: [bodyFat] });
  const result = inNewYork(() =>
    executeCoachReadTool(
      { tool: "read_body_composition_history", args: {} },
      { run_id: "local-day", op: "test" }
    )
  );
  assert.ok(JSON.stringify(result).includes(`"date":"${DAY}"`), JSON.stringify(result));
});

test("an unanswered offer ages from the athlete's day", () => {
  const { decision } = repo.recordDecision({
    kind: "training_structure",
    domain: "training",
    summary: "offer",
    autonomy_tier: "ask",
    risk_class: "low",
    reversible: false,
    status: "observed",
    context: { push_offer: true },
  });
  db.prepare("UPDATE brain_decisions SET created_at = ?, effective_date = NULL WHERE id = ?").run(STAMP, decision.id);
  // Offered on the 9th, so ten days have passed on the 20th; a UTC read says the 21st.
  assert.equal(inNewYork(() => lapseStalePushOffers("2026-03-20")), 1);
});

test("a plan change dates its own 'today' on the athlete's day", () => {
  repo.savePlanDay(1, "Lower", "legs", [
    { exercise: "Front Squat", sets: 3, rep_low: 5, rep_high: 8, target_weight: 155 },
  ]);
  const { decision } = repo.recordDecision({
    kind: "training_structure",
    domain: "training",
    summary: "hold",
    autonomy_tier: "quiet_apply",
    risk_class: "low",
    reversible: true,
    status: "applied",
    action: { changes: [{ day_number: 1, exercise: "Front Squat", target_weight: 155, reason: "Today's squat moved well." }] },
  });
  db.prepare("UPDATE brain_decisions SET created_at = ?, effective_date = NULL WHERE id = ?").run(STAMP, decision.id);
  const item = inNewYork(() => repo.getPlan()).find((d) => d.day_number === 1).items[0];
  assert.match(JSON.stringify(item), /March 9|Mar 9/);
});

test("an undated record's change event carries the athlete's day", () => {
  resetBrainEventsForTest();
  const doc = undatedDoc("bloodwork", { markers: [{ name: "Ferritin", value: 20 }] });
  resetBrainEventsForTest();
  const events = inNewYork(() => {
    repo.updateHealthDocFields(doc.id, { parsed_json: { markers: [{ name: "Ferritin", value: 30 }] } });
    return flushBrainEventsForTest();
  });
  assert.ok(JSON.stringify(events).includes(DAY), JSON.stringify(events));
});

// The browser reads its own zone, so the client cases pin the process zone.
function inBrowserNewYork(fn) {
  const zone = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    fn();
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
}
const load = (...names) => loadClientModule(["html-utils", "date-utils", "ui-format", ...names]);

test("the browser helper reads a stamp as its local day and keeps a bare day", () => {
  inBrowserNewYork(() => {
    const { stampLocalDay } = load();
    assert.equal(stampLocalDay(STAMP), DAY);
    assert.equal(stampLocalDay("2026-03-10T02:00:00.000Z"), DAY);
    assert.equal(stampLocalDay("2026-03-10"), "2026-03-10");
    assert.equal(stampLocalDay(null), "");
  });
});

test("memories, food notes and the agent log show the athlete's day", () => {
  inBrowserNewYork(() => {
    const client = load("memory-client", "food-note-client", "settings-client");
    client.stagger = () => "";
    client.art = client.artImg = client.enrichBadge = () => "";
    assert.match(client.CairnMemory.memoryRowHtml({ id: 1, content: "x", created_at: STAMP }), />2026-03-09/);
    assert.match(client.CairnFoodNote.noteEntryInner({ id: 1, raw: "x", created_at: STAMP }), / 2026-03-09</);
    const log = client.CairnSettingsClient.agentActivityCard({ recent: [{ op: "chat", created_at: STAMP }] });
    assert.match(log, /title="2026-03-09"/);
    const noticed = client.CairnSettingsClient.noticedCard({ learnings: [{ content: "x", noticed_at: STAMP }] });
    assert.match(noticed, /title="2026-03-09"/);
  });
});

test("the settings cards name the athlete's day for their stamps", () => {
  inBrowserNewYork(() => {
    const surface = load("settings-client", "settings-surface-model", "settings-surface-client").CairnSettingsSurface;
    const art = surface.artSpendCardHtml({
      enabled_at: STAMP,
      art_enabled: true,
      gemini_configured: true,
      health: { last_success_at: STAMP },
    });
    assert.match(art, /since Mar 9/);
    assert.match(art, /Last new image 2026-03-09/);
  });
});

test("the packet preview is dated the athlete's day", () => {
  inBrowserNewYork(() => {
    const { CairnPacketBuilder } = load("ui-components", "ui-actions-client", "packet-builder-model", "packet-builder-client");
    const html = CairnPacketBuilder.previewHtml({
      subject: {},
      generated: "2026-03-10T02:00:00.000Z",
      sections: [],
      section_catalog: [],
      findings: [],
      visit_questions: [],
      groups: [],
      supplements: [],
      sources: [],
    });
    assert.match(html, /Prepared March 9, 2026/);
  });
});

test("the source connections title their stamps with the athlete's day", () => {
  inBrowserNewYork(() => {
    const client = load("settings-client", "settings-surface-model", "settings-surface-client");
    const dates = { absDate: client.absDate, relTime: () => "earlier" };
    const at = "2026-03-10T02:00:00.000Z";
    const html = client.CairnSettingsSurface.sourcesSliceHtml({
      settings: {},
      workingModel: {},
      garminStatusHtml: "",
      lastExportAt: at,
      dates,
      appleHealth: { connections: [{ id: 1, status: "connected", label: "x", created_at: at, last_used_at: at }], dates },
    });
    assert.ok((html.match(/title="March 9, 2026"/g) ?? []).length >= 3, html);
    assert.doesNotMatch(html, /March 10, 2026/);
  });
});
