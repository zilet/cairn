// "I had blood drawn today": read from the athlete's own words, remembered on the timeline,
// and heard by every checkup read until the results arrive.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { marker, repo, resetTables, seedHealthDoc } from "./_seed.js";

import { bloodRow } from "../dist/domain/training/standing/blood.js";
import { evidenceWantedRead } from "../dist/domain/health/evidence-wanted.js";
import { runQueuedChatTurn } from "../dist/chatTurns.js";
import { awaitedBloodResults, rememberStatedBloodDraw } from "../dist/repo/blood-draw.js";
import { statedBloodDraw } from "../dist/repo/blood-draw-words.js";
import { runWithTimeZone } from "../dist/tz.js";

beforeEach(() => resetTables("health_documents", "context_events", "attention_schedule", "health_directives"));

const TODAY = "2026-07-01"; // a Wednesday

test("a stated draw names its day", () => {
  const said = {
    "I had blood drawn today": TODAY,
    "I had my blood drawn this morning, 6 vials": TODAY,
    "Just got my labs done": TODAY,
    "Got bloodwork done yesterday, felt a bit light": "2026-06-30",
    "Yesterday, I had blood drawn": "2026-06-30",
    "The nurse took my blood this morning": TODAY,
    "Blood drawn this morning, now breakfast": TODAY,
    "I went for a blood draw on Monday": "2026-06-29",
    "Did my fasting blood work two days ago": "2026-06-29",
    "I had blood drawn on June 24": "2026-06-24",
    "I had blood drawn today. When will you update the checkup?": TODAY,
  };
  for (const [message, day] of Object.entries(said))
    assert.deepEqual(statedBloodDraw(message, TODAY), { from: day, to: day, approximate: false }, message);
});

test("a past draw with a fuzzy day is an approximate one", () => {
  const said = {
    "I had blood drawn last week": ["2026-06-22", "2026-06-28"],
    "Last week, I had my labs done": ["2026-06-22", "2026-06-28"],
    "Got my blood drawn a few days ago": ["2026-06-25", "2026-06-29"],
    "I had blood work done the other day": ["2026-06-24", "2026-06-30"],
    "I had blood drawn two weeks ago": ["2026-06-14", "2026-06-20"],
    "I had blood drawn earlier this week": ["2026-06-29", TODAY],
  };
  for (const [message, [from, to]] of Object.entries(said))
    assert.deepEqual(statedBloodDraw(message, TODAY), { from, to, approximate: true }, message);
  for (const message of [
    "My wife had blood drawn last week",
    "I didn't have blood drawn last week",
    "Did I have blood drawn last week?",
    "I got my blood work back last week",
    "I had blood drawn a while back in 2019",
    "I had blood drawn five months ago",
  ])
    assert.equal(statedBloodDraw(message, TODAY), null, message);
});

test("a plan, a negation, a question, results, a donation or someone else's draw is not one", () => {
  for (const message of [
    "I'll have blood drawn Friday",
    "I have a blood draw tomorrow",
    "I'm getting my blood drawn next week",
    "I had a blood draw scheduled today",
    "I didn't have blood drawn today",
    "I haven't had my labs done",
    "Should I have my blood drawn today?",
    "If I had blood drawn today would it be off",
    "My wife had blood drawn today",
    "My dad got his labs done yesterday",
    "I got my blood work back today",
    "Got my labs today",
    "Got my blood test results",
    "I had blood pressure taken today",
    "I had blood in my stool today",
    "I donated blood today",
    "I had blood drawn last year",
    "I had 2 eggs",
  ])
    assert.equal(statedBloodDraw(message, TODAY), null, message);
});

const openRecheck = () => {
  seedHealthDoc("2025-11-01", [marker("ApoB", 145, { unit: "mg/dL", flag: "high" })]);
  seedHealthDoc("2026-03-15", [marker("ApoB", 112, { unit: "mg/dL", flag: "high" })]);
};

test("a remembered draw turns the checkup reads to results awaited", () => {
  openRecheck();
  const before = repo.nextCheckupRead({ refresh: true, asOf: TODAY });
  assert.ok(before.due_now.some((i) => i.kind === "lab"));
  assert.equal(before.awaiting, null);

  assert.ok(rememberStatedBloodDraw("I had blood drawn today", TODAY));
  assert.equal(rememberStatedBloodDraw("yes, I had blood drawn today", TODAY), null, "one draw, one row");

  const read = repo.nextCheckupRead({ refresh: true, asOf: TODAY });
  assert.equal(read.awaiting.drawn_on, TODAY);
  assert.equal(read.lede, read.awaiting.line);
  assert.match(read.lede, /results/i);
  assert.equal(read.has_content, true);
  assert.ok(!read.due_now.some((i) => i.kind === "lab"));
  assert.ok(!(read.visit?.labs ?? []).length);
  const path = repo.todayPath ? repo.todayPath({ asOf: TODAY }) : null;
  assert.ok(!(path?.milestones ?? []).some((m) => /blood draw/i.test(m.label)));
  assert.match(bloodRow(TODAY, path)?.words ?? JSON.stringify(bloodRow(TODAY, path)), /Results awaited/i);
  assert.notEqual(evidenceWantedRead({ asOf: TODAY }).item?.kind, "recheck");
});

test("the wait ends when a panel arrives, or after three weeks", () => {
  openRecheck();
  rememberStatedBloodDraw("I had blood drawn today", TODAY);
  assert.ok(awaitedBloodResults("2026-07-20"));
  assert.equal(awaitedBloodResults("2026-07-23"), null);
  seedHealthDoc(TODAY, [marker("ApoB", 90, { unit: "mg/dL" })]);
  assert.equal(awaitedBloodResults("2026-07-05"), null);
});

test("a stated draw claims no part of the day", () => {
  rememberStatedBloodDraw("I had blood drawn today", TODAY);
  assert.deepEqual(repo.listContextEvents({ activeOnly: true, on: TODAY }), []);
});

test("a chat turn remembers the draw before the reply is written, once", async () => {
  await runWithTimeZone("America/Denver", async () => {
    const message = "I had blood drawn today";
    const user = repo.addChatMessage("user", message, null);
    const turn = repo.createChatTurn({ message, user_message_id: user.id, agent: "stub" });
    let prompt = "";
    await runQueuedChatTurn(turn.id, {
      supportsStream: () => false,
      resolveReadTransport: () => ({ transport: "prompt_loop" }),
      runAgent: async (...args) => {
        prompt += args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join("\n");
        return {
          code: 0,
          raw: `===CAIRN_REPLY===\nNoted your blood draw.\n===CAIRN_ACTIONS===\n${JSON.stringify({
            actions: [{ type: "add_context_event", kind: "life_event", title: "Blood draw" }],
          })}`,
          stderr: "",
          usage: {},
        };
      },
    });
    const done = repo.getChatTurn(turn.id);
    assert.equal(repo.getChatMessage(done.assistant_message_id).content, "Noted your blood draw.");
    assert.equal(repo.listContextEvents().length, 1);
    assert.match(prompt, /BLOOD DRAW: they told Cairn/);
    assert.match(prompt, /RIGHT NOW: \w+, \d{4}-\d{2}-\d{2}, .*America\/Denver/);
    assert.match(prompt, /Five tabs: Today, Train, Horizon, Ask, You/);
  });
});

test("an approximate draw waits for results, unless newer bloodwork covers it", () => {
  assert.ok(rememberStatedBloodDraw("I had blood drawn last week", TODAY));
  assert.equal(rememberStatedBloodDraw("yes, I had blood drawn on June 24", "2026-07-01"), null, "the same draw");
  const wait = awaitedBloodResults(TODAY);
  assert.equal(wait.approximate, true);
  assert.match(wait.line, /around Jun 25/);
  for (const day of ["2026-06-22", "2026-06-25", TODAY])
    assert.deepEqual(repo.listContextEvents({ activeOnly: true, on: day }), [], day);
  seedHealthDoc("2026-06-24", [marker("ApoB", 90, { unit: "mg/dL" })]);
  assert.equal(awaitedBloodResults(TODAY), null);
});

test("last week's draw is not awaited when last week's panel is already in", () => {
  seedHealthDoc("2026-06-24", [marker("ApoB", 90, { unit: "mg/dL" })]);
  assert.equal(rememberStatedBloodDraw("I had blood drawn last week", TODAY), null);
  assert.equal(repo.listContextEvents().length, 0);
});

test("an undated future draw shapes no day; a dated one shapes its own", async () => {
  const { dayDetail } = await import("../dist/domain/training/day-detail.js");
  const today = repo.localDateISO ? repo.localDateISO() : new Date().toISOString().slice(0, 10);
  const says = () => JSON.stringify(dayDetail(today));
  repo.addContextEvent({ kind: "life_event", title: "Follow-up blood draw" });
  assert.doesNotMatch(says(), /keep any training for after it/);
  repo.addContextEvent({ kind: "life_event", title: "Blood draw at 9", start_date: today, end_date: today });
  assert.match(says(), /keep any training for after it/);
});
