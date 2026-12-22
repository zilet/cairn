// Person-facing prose ends cleanly, the road ahead makes no claim for a resting lift or a
// long-passed checkpoint, and the plan read carries a focus with no calendar claim.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { repo, resetTables } from "./_seed.js";

import { mendHealthSynthesis, normalizeHealthSynthesis } from "../dist/health-synthesis.js";
import { signalCoveredByAwaitedDraw, rememberStatedBloodDraw } from "../dist/repo/blood-draw.js";
import { hasCalendarClaim } from "../dist/repo/plan-day-focus.js";
import { clipProse, mendClippedProse } from "../dist/repo/shared.js";
import { retestSignalStands } from "../dist/repo/training-milestones.js";

beforeEach(() => resetTables("context_events", "health_documents"));

const TODAY = "2026-07-01";
const PROSE = "Fibre helps here. Oats and beans are an easy start, and nudging these up also raises satiety through the day";

test("long prose ends at a sentence or a word, never inside one", () => {
  assert.equal(clipProse(PROSE, 60), "Fibre helps here. Oats and beans are an easy start, and…");
  assert.equal(clipProse("Short.", 60), "Short.");
  assert.equal(clipProse("x".repeat(100), 60).length, 60);
  const cut = PROSE.slice(0, 80);
  const read = mendClippedProse(cut, 80);
  assert.equal(read, `${cut}…`, "what was stored is kept, and says that it was cut");
  assert.equal(mendClippedProse("Walk daily. See your doctor.", 28), "Walk daily. See your doctor.");
  const warned = "Creatine is safe here, e.g. 3 g a day, but Dr. Example said approx. 0.8 g/kg protein and do not go over it.";
  for (const cap of [40, 60, 80, 100]) assert.match(clipProse(warned, cap), /…$/);
  assert.match(clipProse("Eat well. Sleep well. Do not stop your statin without asking first.", 40), /…$/);
  assert.equal(mendClippedProse("Short and unpunctuated", 80), "Short and unpunctuated");
});

test("a synthesis stored cut mid-word reads cleanly", () => {
  const why = "Nudging these up also raises ".repeat(12).slice(0, 220);
  const mended = mendHealthSynthesis({ headline: "Fine.", priorities: [{ why_it_matters: why, the_move: "Walk." }] });
  assert.match(mended.priorities[0].why_it_matters, /…$/);
  assert.ok(mended.priorities[0].why_it_matters.length <= 221);
  const fresh = normalizeHealthSynthesis(
    { headline: "Fine.", priorities: [{ label: "Lipids", why_it_matters: "word ".repeat(80) }] },
    { generated_at: TODAY }
  );
  assert.match(fresh.priorities[0].why_it_matters, /word…$/);
});

test("a re-test stands only for a lift in the rotation, and not weeks past its date", () => {
  const state = { lifts: [{ exercise: "Cable Row", resting: true }, { exercise: "Back Squat", resting: false }] };
  const entry = (name, next_due) => ({ signal_key: `training:strength:${name}`, domain: "training", next_due });
  assert.equal(retestSignalStands(entry("cable-row", TODAY), state, TODAY), false);
  assert.equal(retestSignalStands(entry("back-squat", TODAY), state, TODAY), true);
  assert.equal(retestSignalStands(entry("back-squat", "2026-06-20"), state, TODAY), true);
  assert.equal(retestSignalStands(entry("back-squat", "2026-06-01"), state, TODAY), false);
  assert.equal(retestSignalStands({ signal_key: "marker:apob", domain: "health", next_due: "2026-05-01" }, state, TODAY), true);
});

test("a checkpoint that found nothing to re-test is not listed", () => {
  const says = (signal_key, domain, status) => retestSignalStands({ signal_key, domain, status, next_due: TODAY }, { lifts: [] }, TODAY);
  for (const quiet of ["clean", "stable", "normal"]) {
    assert.equal(says("training:endurance:benchmark", "running", quiet), false, quiet);
    assert.equal(says("training:strength:back-squat", "training", quiet), false, quiet);
    assert.equal(says("training:strength:test-week", "training", quiet), false, quiet);
  }
  assert.equal(says("training:endurance:benchmark", "running", "flagged"), true);
  assert.equal(says("training:strength:back-squat", "training", "flagged"), true);
  assert.equal(says("training:strength:test-week", "training", "active"), true);
});

test("a draw awaiting results covers the blood rechecks, not a pressure reading", () => {
  rememberStatedBloodDraw("I had blood drawn today", TODAY);
  const row = (signal_key, reason = "") => ({ signal_key, reason, next_due: TODAY });
  assert.equal(signalCoveredByAwaitedDraw(row("marker:apob"), TODAY), true);
  assert.equal(signalCoveredByAwaitedDraw(row("directive-recheck:ferritin"), TODAY), true);
  assert.equal(signalCoveredByAwaitedDraw(row("review-followup:blood-pressure:home"), TODAY), false);
  assert.equal(signalCoveredByAwaitedDraw(row("dexa:rescan"), TODAY), false);
  assert.equal(signalCoveredByAwaitedDraw(row("training:strength:back-squat"), TODAY), false);
});

test("the plan read carries each focus without its calendar claims", () => {
  repo.savePlanDay(1, "Lower", "Squat-led, three days clear of Saturday's session.", [
    { exercise: "Back Squat", sets: 3, rep_low: 5, rep_high: 8 },
  ]);
  const [day] = repo.getPlanWithPurpose(TODAY);
  assert.equal(day.focus, "Squat-led, three days clear of Saturday's session.");
  assert.equal(day.focus_read, "Squat-led.");
  assert.ok(hasCalendarClaim("Well clear of the club's session"));
});
