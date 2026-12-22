// What a coach turn no longer carries, measured on a real-sized invented week
// (test/_chatRealShape.js), and where each thing it dropped can still be found: a coach read
// the prompt names, or the same facts in a block of the same prompt.
import { test } from "node:test";
import { chatDataOf } from "./_chatData.js";
import assert from "node:assert/strict";
import { LIFTS, chatBytes, db, repo, seedRealShapedChat } from "./_chatRealShape.js";
import { renderCheckedOutcomes, signalEvidence } from "../dist/prompt/chat-blocks.js";
import { buildChatPromptParts } from "../dist/prompt/chat.js";
import { resetCoachContextMemo } from "../dist/repo/coach.js";
import { executeCoachReadTool } from "../dist/brain/read-tool-runtime.js";
import { normalizeCoachReadToolRequest } from "../dist/brain/read-tools.js";
import { chatNativeReadContract } from "../dist/chat-reads.js";
import { chatReadPromptSuffix, newChatReadState } from "../dist/chatTurns.js";

function coachPrompt() {
  const parts = buildChatPromptParts([], "How did my week go?", undefined, { lane: "coach" });
  const at = parts.tail.lastIndexOf("\nDATA:\n");
  return {
    prefix: parts.head,
    state: parts.standing + parts.tail.slice(0, at),
    data: chatDataOf(parts.standing + parts.tail),
    bytes: chatBytes(parts.head + parts.standing + parts.tail, parts.head),
  };
}
const read = (tool, args = {}) =>
  executeCoachReadTool(normalizeCoachReadToolRequest({ tool, args }), { run_id: "lean-diet", op: "chat" }).data;
const contracts = () => [chatNativeReadContract(), chatReadPromptSuffix(newChatReadState(), false, "lean")];

test("a session in the prompt is what was done; the card it was built from is one read away", () => {
  const { dates, decisions } = seedRealShapedChat();
  const stored = repo.getCoachContext().recent_sessions;
  const { data, bytes } = coachPrompt();
  assert.deepEqual(
    data.recent_sessions.map((session) => session.date),
    dates
  );
  for (const [i, session] of data.recent_sessions.entries()) {
    const full = stored[i];
    assert.deepEqual(
      session.sets.map((s) => [s.exercise, s.set_number, s.weight, s.reps, s.rir]),
      full.sets.map((s) => [s.exercise, s.set_number, s.weight, s.reps, s.rir]),
      "every set"
    );
    for (const field of ["notes", "soreness", "performance", "joint_pain", "duration_min", "title", "skips"])
      assert.deepEqual(session[field], full[field], field);
    assert.deepEqual(session.daily_session, {
      title: full.daily_session.title,
      focus: full.daily_session.focus,
      why: full.daily_session.why,
    });

    const card = read("read_today_session", { date: session.date }).session;
    assert.deepEqual(
      card.items.map((item) => [item.exercise, item.sets, item.rep_low, item.rep_high, item.target_weight, item.note]),
      full.daily_session.items.map((item) => [
        item.exercise,
        item.sets,
        item.rep_low,
        item.rep_high,
        item.target_weight,
        item.note,
      ]),
      "what was prescribed"
    );
    assert.equal(card.items.length, LIFTS.length);
    assert.deepEqual(
      card.items.map((item) => [item.change_reason, item.decision_id]),
      full.daily_session.items.map((item) => [item.brain_change_reason, item.brain_decision_id]),
      "why each lift changed"
    );
  }
  const events = read("read_training_window", { end_date: null, weeks: 2 }).events;
  for (const date of dates) assert.ok(events.some((event) => event.event === "session" && event.date === date));
  const ledger = read("read_decision_history", { limit: 20 }).decisions;
  for (const id of decisions.slice(0, 2)) assert.ok(ledger.find((row) => row.id === id)?.rationale);

  for (const contract of contracts()) assert.match(contract, /PRESCRIBED[^\n]*read_today_session/);
  assert.ok(bytes.keys.recent_sessions < 8_000, `recent_sessions is ${bytes.keys.recent_sessions} bytes`);
});

test("today's card keeps its lifts and doses until it is finished", () => {
  const { dates, sessions } = seedRealShapedChat();
  const cards = () => coachPrompt().data.recent_sessions.map((session) => session.daily_session);
  assert.ok(
    cards().every((card) => !card.lifts),
    "done sessions say what was done"
  );
  db.prepare("DELETE FROM logged_sets WHERE session_id = ?").run(sessions[0]);
  db.prepare("UPDATE sessions SET finished_at = NULL WHERE id = ?").run(sessions[0]);
  resetCoachContextMemo();
  const [today, earlier] = cards();
  assert.equal(earlier.lifts, undefined, dates[1]);
  assert.deepEqual(
    today.lifts.map((lift) => [lift.exercise, lift.sets, lift.rep_low, lift.rep_high, lift.target_weight]),
    LIFTS.map(([exercise, weight]) => [exercise, 3, 8, 12, weight + 5])
  );
  assert.ok(JSON.stringify(today.lifts).length < 1_000);
  assert.ok(!JSON.stringify(today).includes("The last three times"), "the reason stays with the read");

  // Bodyweight is said as such; a hold carries its seconds.
  const row = db.prepare("SELECT id, items_json FROM daily_session_compositions WHERE date = ?").get(dates[0]);
  const items = JSON.parse(row.items_json);
  items[0].target_weight = null;
  Object.assign(items[1], { mode: "timed", target_seconds: 45, target_weight: null, rep_low: null, rep_high: null });
  db.prepare("UPDATE daily_session_compositions SET items_json = ? WHERE id = ?").run(JSON.stringify(items), row.id);
  resetCoachContextMemo();
  const [bodyweight, hold] = cards()[0].lifts;
  assert.equal(bodyweight.target_weight, null);
  assert.equal(hold.target_seconds, 45);
  assert.ok(!("rep_low" in hold));
  for (const contract of contracts()) assert.match(contract, /Today's session is the card[^\n]*daily_session\.lifts/);
});

test("a decision keeps its id, its words and its status, and the start of its reason", () => {
  const { decisions } = seedRealShapedChat();
  const { data, bytes } = coachPrompt();
  const shown = new Map(data.recent_decisions.map((row) => [row.id, row]));
  const stored = repo.getCoachContext().recent_decisions;
  for (const id of decisions) {
    const full = stored.find((row) => row.id === id);
    // Every prompt writes a stamp in local time; the day it names is what matters here.
    const { rationale, created_at: at, ...rest } = shown.get(id);
    const { rationale: whole, created_at, ...kept } = full;
    assert.equal(at.slice(0, 10), created_at.slice(0, 10));
    assert.deepEqual(rest, JSON.parse(JSON.stringify(kept)), "everything but the reason is whole");
    assert.ok(whole.length > 1_000);
    assert.ok(rationale.length <= 300 && rationale.endsWith("…"), rationale);
    assert.ok(whole.startsWith(rationale.replace(/\s*…$/, "")));
  }
  const ledger = read("read_decision_history", { limit: 20 }).decisions;
  for (const id of decisions)
    assert.equal(ledger.find((row) => row.id === id).rationale, stored.find((row) => row.id === id).rationale);
  for (const contract of contracts()) assert.match(contract, /recent_decisions[^\n]*read_decision_history/);
  assert.ok(bytes.keys.recent_decisions < 4_000, `recent_decisions is ${bytes.keys.recent_decisions} bytes`);
});

test("a short reason is left alone", () => {
  seedRealShapedChat();
  db.prepare("UPDATE brain_decisions SET rationale = 'Two clean weeks in a row.' WHERE status = 'pending'").run();
  const row = coachPrompt().data.recent_decisions.find((decision) => decision.status === "pending");
  assert.equal(row.rationale, "Two clean weeks in a row.");
});

// Garmin's own grading of an effort ("load 88 · effect 2.9") is the one part of a row the
// lines leave out on purpose: it is never a verdict on a run.
const withoutGrades = (notes) =>
  String(notes ?? "")
    .split(" · ")
    .filter((part) => part && !/^(?:load|effect) /.test(part));

test("every recent activity is a line above DATA, with its id, its numbers and their words", () => {
  const { today } = seedRealShapedChat();
  const words =
    `Their account of it, start to finish: ${"warm, slow, talking all the way and stopping for water twice. ".repeat(3)}`.trim();
  db.prepare("UPDATE activities SET raw_text = ? WHERE date = ? AND source = 'garmin'").run(words, today);
  db.prepare(
    "UPDATE activities SET notes = notes || ' · New shoes, left heel rubbed.' WHERE raw_text LIKE 'Lane ride 1'"
  ).run();
  const rows = repo.getCoachContext().recent_activities;
  assert.ok(rows.length >= 14);
  assert.ok(rows.some((row) => row.shadow_of != null));
  const { prefix, state, data } = coachPrompt();
  assert.ok(!Object.hasOwn(data, "recent_activities"));
  for (const row of rows) {
    const lines = state.split("\n").filter((line) => new RegExp(`\\[activity_id ${row.id}[\\],]`).test(line));
    assert.ok(lines.length > 0, `activity ${row.id} has a line`);
    const text = lines.join("\n");
    assert.ok(text.includes(row.date) && text.includes(row.type), text);
    assert.ok(text.includes(row.raw_text.trim()), `${row.raw_text} in ${text}`);
    const numbers = (text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
    for (const field of ["duration_min", "distance_km", "rpe"])
      if (row[field] != null) assert.ok(numbers.includes(row[field]), `${field} ${row[field]} in ${text}`);
    if (row.pace) assert.ok(text.includes(row.pace), `${row.pace} in ${text}`);
    for (const part of withoutGrades(row.notes)) assert.ok(text.includes(part), `${part} in ${text}`);
    assert.doesNotMatch(text, /\b(?:load|effect) \d/);
  }
  const shadow = rows.find((row) => row.shadow_of != null);
  assert.match(state, new RegExp(`activity_id ${shadow.id}, the same effort as ${shadow.shadow_of}`));
  // The action that names one says where its id is.
  assert.match(prefix, /"activity_id": <activity_id from the runs and cardio lines\|omit>/);
  assert.doesNotMatch(prefix, /recent_activities/);
  // The older weeks, and the same rows in full, are a read.
  const events = read("read_training_window", { end_date: null, weeks: 2 }).events.filter(
    (e) => e.event === "activity"
  );
  for (const row of rows) assert.equal(events.find((event) => event.id === row.id)?.title, row.raw_text.trim());
});

test("an athlete on miles reads the older rows in miles, and one with no week still sees them", () => {
  seedRealShapedChat();
  repo.setSettings({ run_units: "mi" });
  resetCoachContextMemo();
  const older = coachPrompt().state.split("OTHER RECENT ACTIVITIES")[1].split("\n- THIS IS THE RUN DATA")[0];
  assert.match(older, /cycling "Lane ride 8"[^\n]* mi ·/);
  assert.doesNotMatch(older, /\d km\b|\/km/);
  db.exec("DELETE FROM activities WHERE date > date('now','-9 days')");
  resetCoachContextMemo();
  const { state } = coachPrompt();
  assert.match(state, /last 7 days\): nothing logged or synced[^\n]*\nOTHER RECENT ACTIVITIES/);
});

test("the full context keeps its own wording", () => {
  seedRealShapedChat();
  const full = buildChatPromptParts([], "How did my week go?", undefined, { lane: "coach", context: "full" }).head;
  assert.doesNotMatch(full, /OTHER RECENT ACTIVITIES/);
  assert.match(full, /"recent_activities":\[/);
});

test("every pattern learned about them is a line: its words, how sure, from how much, how lately", () => {
  seedRealShapedChat();
  const model = repo.getCoachContext().reaction_model;
  assert.equal(model.patterns.length, 6);
  const { state, data } = coachPrompt();
  assert.ok(!Object.hasOwn(data, "reaction_model"));
  assert.ok(state.includes(model.narrative));
  for (const p of model.patterns)
    assert.ok(
      state.includes(`[${p.confidence}] ${p.statement} (from ${p.evidence_n}, last ${p.last_observed})`),
      p.statement
    );
});

test("every checked outcome is a line: its words, how often it held, and the step it earned", () => {
  seedRealShapedChat();
  const works = repo.getCoachContext().what_works_for_you;
  assert.equal(works.learnings.length, 4);
  const { prefix, state, data } = coachPrompt();
  assert.ok(!Object.hasOwn(data, "what_works_for_you"));
  assert.doesNotMatch(prefix + state, /DATA\.what_works_for_you/);
  for (const row of works.learnings) {
    const line = state.split("\n").find((text) => text.includes(row.statement) && text.includes(row.change));
    assert.ok(line, row.statement);
    for (const part of [`[${row.confidence}]`, row.observed, `held ${row.aligned_n} of ${row.evidence_n}`])
      assert.ok(line.includes(part), `${part} in ${line}`);
    assert.ok(line.includes(`last ${row.last_observed.slice(0, 10)}`), line);
  }
});

test("an outcome says what it was about, and a step outlives the sentence it came from", () => {
  const step = (key, over = {}) => ({
    key,
    target: "run_volume_step",
    stage: null,
    subject_key: null,
    scale: 1,
    bounds: { min: 0.9, max: 1.1 },
    confidence: "observed",
    evidence_n: 3,
    observed_only: false,
    rationale: "keep the standard step.",
    never_overrides: ["injury"],
    ...over,
  });
  const text = renderCheckedOutcomes({
    what_works_for_you: {
      learnings: [
        {
          key: "a",
          subject_key: "Goblet Squat",
          stage: "mid_cut",
          statement: "It has missed twice.",
          observed: "Two reps short.",
          change: "go up by less.",
          confidence: "tentative",
          evidence_n: 5,
          aligned_n: 3,
          contradictions: 2,
          observed_only: true,
          last_observed: "2031-02-03T12:00:00",
        },
      ],
      modifiers: [
        step("a", { target: "load_step", scale: 0.9 }),
        step("b", { subject_key: "Hammer Curl", scale: 1.1 }),
      ],
    },
  });
  assert.match(
    text,
    /\[tentative\] Goblet Squat, mid cut: It has missed twice\. Latest: Two reps short\. Next: go up by less\./
  );
  assert.match(
    text,
    /Step earned: 0\.9x the usual load step\. \(held 3 of 5, switched 2x, watched, never tried on purpose, last 2031-02-03\)/
  );
  assert.match(
    text,
    /\[observed\] Hammer Curl: keep the standard step\. Step earned: 1\.1x the usual run volume step\. \(from 3\)/
  );
  assert.match(text, /never over an injury, an allergy, anything clinical/);
  assert.equal(renderCheckedOutcomes({ what_works_for_you: null }), "");
});

const signalLines = (state) =>
  state.slice(state.indexOf("UNIFIED DAILY PLANNING STATE"), state.indexOf("CONFLICTS TO HOLD"));

test("the planning state is lines: every reading that moves the day, its date, and what it does", () => {
  const { today } = seedRealShapedChat();
  // A very low tap this morning: a brake with a safety override.
  repo.addCheckin(today, { energy: 1, sleep_feel: 2, soreness: 5, note: "Flat." });
  resetCoachContextMemo();
  const signal = repo.getCoachContext().signal_state;
  const { prefix, state, data } = coachPrompt();
  assert.ok(!Object.hasOwn(data, "signal_state"));
  assert.doesNotMatch(prefix + state, /signal_state/);
  const text = signalLines(state);
  assert.match(text, new RegExp(`POSTURE: ${signal.action.posture.toUpperCase()} — `));
  assert.ok(text.includes(signal.action.reason));
  assert.ok(text.includes(`(${signal.action.confidence} confidence; readiness ${signal.action.readiness}`));
  let overrides = 0;
  for (const dimension of Object.values(signal.dimensions)) {
    const at = text.indexOf(`: ${dimension.status} (${dimension.confidence} confidence`);
    assert.ok(at >= 0 && text.includes(dimension.reason), dimension.dimension);
    for (const row of dimension.evidence) {
      const moves = row.safety_override === true || (row.direction !== "neutral" && row.context_only !== true);
      if (!moves) continue;
      assert.ok(text.includes(row.summary.replace(/[.\s]+$/, "")), row.summary);
      if (row.date) assert.ok(text.includes(row.date), `${row.summary} ${row.date}`);
      if (row.safety_override) overrides += 1;
    }
    for (const conflict of dimension.conflicts) assert.ok(state.includes(conflict), conflict);
  }
  assert.ok(overrides > 0, "the fixture has a safety override");
  assert.equal(text.match(/safety override/g)?.length, overrides);
});

test("an older reading says its date, and a neutral one stays out", () => {
  const row = (over) => ({ direction: "support", date: "2031-02-03", summary: "Slept well.", ...over });
  const text = signalEvidence.dimension({
    reason: "Slept well.",
    latest_date: "2031-02-03",
    evidence: [
      row(),
      row({ direction: "caution", date: "2031-02-01", summary: "Legs were heavy." }),
      row({ direction: "neutral", summary: "Mood was flat." }),
      row({ direction: "constraint", summary: "Fever.", safety_override: true }),
    ],
  });
  assert.equal(text, "\n      caution: Legs were heavy (2031-02-01) · against: Fever (safety override)");
  assert.equal(signalEvidence.dimension({ reason: "Nothing.", latest_date: null, evidence: [] }), "");
});
