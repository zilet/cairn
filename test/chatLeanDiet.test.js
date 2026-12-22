// What a coach turn no longer carries, measured on a real-sized invented week
// (test/_chatRealShape.js), and where each thing it dropped can still be found: a coach read
// the prompt names, or the same facts in a block of the same prompt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LIFTS, chatBytes, db, repo, seedRealShapedChat } from "./_chatRealShape.js";
import { buildChatPromptParts } from "../dist/prompt/chat.js";
import { executeCoachReadTool } from "../dist/brain/read-tool-runtime.js";
import { normalizeCoachReadToolRequest } from "../dist/brain/read-tools.js";
import { chatNativeReadContract } from "../dist/chat-reads.js";
import { chatReadPromptSuffix, newChatReadState } from "../dist/chatTurns.js";

function coachPrompt() {
  const parts = buildChatPromptParts([], "How did my week go?", undefined, { lane: "coach" });
  const at = parts.tail.lastIndexOf("\nDATA:\n");
  return {
    prefix: parts.head,
    state: parts.tail.slice(0, at),
    data: JSON.parse(parts.tail.slice(at + "\nDATA:\n".length)),
    bytes: chatBytes(parts.head + parts.tail, parts.head),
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
