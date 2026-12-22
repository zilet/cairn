import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function loadProposal() {
  const context = {
    Array,
    Math,
    Number,
    Object,
    String,
    fmtWeight: (weight) => `${weight} lb`,
    stagger: (index) => `--i:${index}`,
    // date-utils in the browser. Stubbed deterministically so the "dates read
    // human, never raw" contract is asserted rather than a clock.
    humanDate: (iso) => (iso === "2026-07-13" ? "Jul 13, 2026" : iso === "2026-07-14" ? "Jul 14, 2026" : `on ${iso}`),
    relTime: (iso) => `${iso} ago`,
  };
  context.window = context;
  vm.runInNewContext(readFileSync(join(root, "public/js/html-utils.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/proposal-client.js"), "utf8"), context);
  return context.CairnProposal;
}

test("proposal helper renders escaped status badges", () => {
  const proposal = loadProposal();

  assert.match(proposal.statusBadge("applied"), /mp-badge ok/);
  assert.match(proposal.statusBadge("discarded"), /mp-badge off/);
  assert.match(proposal.statusBadge("superseded"), /mp-badge muted/);
  assert.match(proposal.statusBadge("<draft>"), /&lt;draft&gt;/);
});

test("proposal helper maps apply results honestly", () => {
  const proposal = loadProposal();

  assert.equal(proposal.applyResultMessage(null).failed, true);
  assert.equal(proposal.applyResultMessage(null).message, "Couldn't apply — try again");
  assert.equal(proposal.applyResultMessage({ ok: false, error: "No plan day" }).message, "No plan day");
  assert.equal(proposal.applyResultMessage({ ok: true, clamped: [{}] }).message, "Applied · adjusted to a safe step");
  assert.equal(proposal.applyResultMessage({ ok: true, added: [{}, {}] }).message, "Added 2 movements to your plan");
  assert.equal(proposal.applyResultMessage({ ok: true, restructured: true }).message, "Plan restructured");
  assert.equal(proposal.applyResultMessage({ ok: true }).message, "Applied");
  assert.equal(
    proposal.applyResultMessage({ ok: true, message: "Your target is 2075 kcal now." }).message,
    "Your target is 2075 kcal now."
  );
});

test("proposal helper renders clamp and verified transparency", () => {
  const proposal = loadProposal();
  const clamp = proposal.clampNoteHtml([
    { exercise: "Squat <heavy>", requested: 300, applied: 275, reason: "safe <step>" },
  ]);
  const verified = proposal.verifiedBadgeHtml({ checked: true, adjustments: ["protein <floor>"] });

  assert.match(clamp, /adjusted to a safe step/);
  assert.match(clamp, /Squat &lt;heavy&gt;/);
  assert.match(clamp, /safe &lt;step&gt;/);
  assert.match(verified, /Checked against your floors/);
  assert.match(verified, /protein &lt;floor&gt;/);
  assert.equal(proposal.clampNoteHtml([]), "");
  assert.equal(proposal.verifiedBadgeHtml({ checked: false }), "");
});

// A floor the SERVER still reads as breached must never wear the sage checkmark.
// The session path has no downstream write gate, so this badge is the whole
// safety net: an athlete handed a 90-minute session on a 45-minute budget has to
// be told, not reassured.
test("an unresolved floor breach never renders as a clean check", () => {
  const proposal = loadProposal();
  const over = "The session estimates 90 minutes against a <45>-minute budget.";

  const stillOver = proposal.verifiedBadgeHtml({ checked: true, adjustments: [], unresolved: [over] });
  assert.doesNotMatch(stillOver, /Checked against your floors/);
  assert.match(stillOver, /verified-badge is-open/);
  assert.match(stillOver, /Checked — one thing is still over your floors/);
  assert.match(stillOver, /&lt;45&gt;-minute budget/, "the message is escaped and visible, not hidden");

  // The agent turn never finished: honest about that, and still not a checkmark.
  const unfinished = proposal.verifiedBadgeHtml({
    checked: false,
    adjustments: [],
    unresolved: [over, "and one more"],
  });
  assert.match(unfinished, /Couldn't finish checking — 2 things are over your floors/);
  assert.doesNotMatch(unfinished, /✓/);

  // A repair that DID adjust something and still left a breach shows both.
  const partial = proposal.verifiedBadgeHtml({
    checked: true,
    adjustments: ["raised Tuesday to the floor"],
    unresolved: [over],
  });
  assert.match(partial, /still over your floors/);
  assert.match(partial, /what was adjusted/);
  assert.match(partial, /raised Tuesday to the floor/);
});

test("proposal helper renders strength and run prescriptions without Dundefined", () => {
  const proposal = loadProposal();
  const strength = proposal.strengthChangeHtml({
    exercise: "Bench <Press>",
    day_number: 2,
    target_weight: 155,
    rep_low: 5,
    rep_high: 8,
    reason: "earned it",
  });
  const timed = proposal.strengthChangeHtml({ exercise: "Dead hang", target_seconds: 45, note: "hold steady" });

  assert.match(strength, /Day 2/);
  assert.match(strength, /Bench &lt;Press&gt;/);
  assert.match(strength, /155 lb/);
  assert.match(strength, /× 5–8/);
  assert.match(timed, /Dead hang/);
  assert.match(timed, /45s/);
  assert.doesNotMatch(timed, /undefined/);
  assert.equal(
    proposal.runTargetText({ target_distance_km: 8, target_duration_min: 45, target_zone: "Z2" }),
    "8 km · 45 min · Z2"
  );
  assert.equal(proposal.runTargetText({}), "run");
});

test("proposal helper classifies open work conservatively", () => {
  const proposal = loadProposal();

  assert.equal(proposal.isOpenProposal({ status: "draft", parsed: { changes: [{}] } }), true);
  assert.equal(proposal.isOpenProposal({ status: "draft", parsed: { cardio: [{}] } }), true);
  assert.equal(proposal.isOpenProposal({ status: "draft", parsed: { days: [{}] } }), true);
  assert.equal(proposal.isOpenProposal({ status: "draft", parsed: { nutrition_target: {} } }), false);
  assert.equal(proposal.isOpenProposal({ status: "applied", parsed: { changes: [{}] } }), false);
});

test("proposal helper renders Coach proposal list with actions, folds, and escaping", () => {
  const proposal = loadProposal();
  const html = proposal.coachProposalListHtml(
    [
      {
        id: "draft<1>",
        status: "draft",
        agent: "coach<script>",
        created_at: "now",
        parsed: {
          summary: "Push <carefully>",
          changes: [{ exercise: "Bench <Press>", day_number: 2, target_weight: 155, reason: "earned <it>" }],
          cardio: [
            { day_number: 3, label: "Easy <run>", target_distance_km: 5, target_zone: "Z2", reason: "base <work>" },
          ],
          notes: "Hold <form>",
        },
      },
      {
        id: 2,
        status: "applied",
        agent: "stub",
        created_at: "later",
        parsed: { summary: "Done" },
      },
      {
        id: 3,
        status: "discarded",
        agent: "stub",
        created_at: "earlier",
        raw_output: "<bad json>",
      },
    ],
    {
      2: [{ exercise: "Squat <heavy>", requested: 300, applied: 275, reason: "safe <step>" }],
    }
  );

  assert.match(html, /data-apply="draft&lt;1&gt;"/);
  assert.match(html, /data-discard="draft&lt;1&gt;"/);
  assert.match(html, /class="pillbtn pill-accent" data-apply=/);
  assert.match(html, />Apply</);
  assert.match(html, /class="pillbtn" data-discard=/);
  assert.match(html, />Discard</);
  assert.doesNotMatch(html, />APPLY<|>DISCARD<|class="logbtn"/);
  assert.match(html, /coach&lt;script&gt;/);
  assert.match(html, /Push &lt;carefully&gt;/);
  assert.match(html, /Bench &lt;Press&gt;/);
  assert.match(html, /D3 Easy &lt;run&gt;/);
  assert.match(html, /Applied to your plan/);
  assert.match(html, /Squat &lt;heavy&gt;/);
  assert.match(html, /Show earlier proposals \(1\)/);
  assert.match(html, /#draft&lt;1&gt; · now ago/, "the stamp is a relative time, never a raw timestamp");
  assert.doesNotMatch(html, /coach<script>|Push <carefully>|<bad json>/);
});

test("proposal helper renders Coach proposal empty state", () => {
  const proposal = loadProposal();

  assert.match(proposal.coachProposalListHtml([]), /No program decisions yet/);
  assert.match(proposal.coachProposalListHtml(null), /adapt bounded details in the background/);
});

test("proposal helper treats an autonomy-scheduled draft as upcoming, not Apply work", () => {
  const proposal = loadProposal();
  const html = proposal.coachProposalCardHtml(
    {
      id: 9,
      status: "draft",
      agent: "team",
      parsed: { summary: "A lighter week", days: [{ day_number: 1 }] },
      autonomy: { status: "announced", effective_date: "2026-07-13" },
    },
    0
  );
  assert.match(html, /Scheduled for Jul 13, 2026/);
  assert.doesNotMatch(html, /2026-07-13/, "no bare YYYY-MM-DD in athlete-visible copy");
  assert.doesNotMatch(html, /data-apply/);
});

test("an autonomy-owned draft chip reads the scheduled truth, not a dead DRAFT", () => {
  const proposal = loadProposal();
  const announced = proposal.coachProposalCardHtml(
    {
      id: 9,
      status: "draft",
      agent: "team",
      parsed: { summary: "A bounded change", changes: [{ exercise: "Bench", target_weight: 155 }] },
      autonomy: { status: "pending", effective_date: "2026-07-14" },
    },
    0
  );
  // Sage-toned scheduled chip (the accepted/applied family), never the draft chip, and no Apply.
  assert.match(announced, /mp-badge ok">LANDS Jul 14, 2026/);
  assert.doesNotMatch(announced, /2026-07-14/, "no bare YYYY-MM-DD in athlete-visible copy");
  assert.doesNotMatch(announced, /mp-badge draft/);
  assert.doesNotMatch(announced, /data-apply/);

  // An autonomy-owned draft with no effective_date falls back to a plain SCHEDULED chip.
  const noDate = proposal.coachProposalCardHtml(
    {
      id: 10,
      status: "draft",
      agent: "team",
      parsed: { summary: "A bounded change", changes: [{ exercise: "Bench", target_weight: 155 }] },
      autonomy: { status: "pending", effective_date: null },
    },
    0
  );
  assert.match(noDate, /mp-badge ok">SCHEDULED/);
  assert.doesNotMatch(noDate, /mp-badge draft/);
});

test("a plain draft still renders a DRAFT chip and an Apply button", () => {
  const proposal = loadProposal();
  const html = proposal.coachProposalCardHtml(
    {
      id: 11,
      status: "draft",
      agent: "team",
      parsed: { summary: "A bounded change", changes: [{ exercise: "Bench", target_weight: 155 }] },
      autonomy: null,
    },
    0
  );
  assert.match(html, /mp-badge draft">draft/);
  assert.match(html, /data-apply="11"/);
  assert.doesNotMatch(html, /LANDS|SCHEDULED/);
});
