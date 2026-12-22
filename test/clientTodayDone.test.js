// "How it went" (today-debrief-client.ts): Today's ONE block about what is already in,
// state by state, and the doors it keeps to everything the old "Today · logged" card held.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHost, flush, loadClientModule, renderHtml } from "./_dom.mjs";

const DATE = "2026-12-22";

function load(globals = {}) {
  return loadClientModule(
    ["html-utils", "ui-format", "format-utils", "ui-actions-client", "today-session-status-client", "today-debrief-client", "today-move-notice-client"],
    { globals: { peekCached: () => null, cachedApi: async () => ({ days: [] }), ...globals } }
  );
}

const set = (exercise, weight, reps) => ({ exercise, weight, reps });
const session = (over = {}) => ({
  id: 9,
  date: DATE,
  title: "Pull <A>",
  finished_at: `${DATE}T12:00:00Z`,
  duration_min: 35,
  sets: [set("Barbell Row", 150, 10), set("Barbell Row", 150, 10), set("Curl", 25, 10)],
  ...over,
});
const strength = {
  session_id: 9,
  title: "Pull",
  sets_count: 3,
  exercises_count: 2,
  duration_min: 35,
  tonnage_words: "3,250 lb moved",
  highlights: [
    { exercise: "Barbell Row", pr_label: "150 lb × 10 — new best" },
    { exercise: "Curl", pr_label: "25 lb × 10 — new best" },
  ],
};
const run = { activity_id: 4, sport: "run", title: "Run", distance: "5.2 km", summary_line: "5.2 km · 32 min · 6:09/km", comparison_line: "planned 4.4 km" };
const debrief = (over = {}) => ({ date: DATE, headline: "Pull debrief", lines: [], run: null, strength, remaining_planned: null, ask_prompt: "How did it go?", ask_context: { kind: "today", label: "Pull" }, ...over });

const block = (win, input) => renderHtml(win.CairnTodayDebrief.doneBlockHtml({ date: DATE, ...input }));

test("lift only: title, one facts line, a new best once, the feel row, three quiet actions", () => {
  const win = load();
  const html = win.CairnTodayDebrief.doneBlockHtml({ date: DATE, session: session(), debrief: debrief() });
  const host = renderHtml(html);
  assert.equal(host.querySelectorAll("[data-today-debrief]").length, 1);
  assert.equal(host.querySelector(".tdone-open .tdebrief-h").textContent, "Pull <A>");
  assert.doesNotMatch(html, /Pull <A>/, "escaped");
  assert.equal(host.querySelector(".tdone-facts").textContent, "3 sets · 2 lifts · 35 min · 3,250 lb");
  assert.equal(html.match(/New best/gi).length, 1);
  assert.match(host.querySelector(".tdone-best").textContent, /Barbell Row 150 lb × 10, and more/);
  assert.ok(host.querySelector('#feedbackSlot [data-feel="soreness"]'), "not rated yet: the form is right there");
  const acts = host.querySelectorAll(".tdone-acts button").map((b) => b.textContent);
  assert.deepEqual(acts, ["Ask about this", "Log more", "In your history ›"]);
  assert.equal(host.querySelector("#reopenBtn").textContent, "Log more");
  // Today has no page of its own under /app/day (it opens Today), so the door is the history.
  assert.ok(host.querySelector("[data-done-history]"));
  assert.equal(host.querySelector("[data-open-day]"), null);
});

test("a rated session says how it felt with its edit; pain notes stay one line that opens the Session", () => {
  const host = block(load(), { session: session({ soreness: 2, performance: 4 }), debrief: debrief(), watching: ["left <shoulder>"] });
  assert.ok(host.querySelector("#feedbackSlot #feedbackEdit"), "the rating's edit");
  assert.equal(host.querySelector(".feedback-form"), null);
  const watch = host.querySelector(".tdone-watch[data-done-open]");
  assert.equal(watch.querySelector(".tdone-watch-t").textContent, "left <shoulder>");
  assert.equal(host.querySelector("[data-symptom-lifecycle]"), null, "the full pain history is the finished Session's");
  assert.equal(block(load(), { session: session(), debrief: debrief() }).querySelector(".tdone-watch"), null, "nothing watched, nothing said");
});

test("lift and run: one block, each said once, with the way to the week in Endurance", () => {
  const host = block(load(), { session: session(), debrief: debrief({ run }) });
  assert.equal(host.querySelectorAll("[data-today-debrief]").length, 1);
  assert.equal(host.textContent.match(/5\.2 km/g).length, 1);
  assert.match(host.querySelector("[data-debrief-week]").textContent, /See the week in Endurance/);
});

test("run only: no lift, no rating, nothing to reopen", () => {
  const host = block(load(), { debrief: debrief({ strength: null, run, headline: "Run debrief" }) });
  assert.equal(host.querySelector("[data-done-lift]"), null);
  assert.equal(host.querySelector("#feedbackSlot"), null);
  assert.equal(host.querySelector("#reopenBtn"), null);
  assert.equal(host.querySelector(".tdebrief-h").textContent, "Run");
});

test("an activity with no numbers: its title and the one word", () => {
  const host = block(load(), { debrief: debrief({ strength: null, headline: "Yoga debrief", run: { activity_id: 2, sport: "yoga", title: "Yoga", summary_line: "Yoga logged", comparison_line: null } }) });
  assert.equal(host.querySelector(".tdone-run").textContent.replace(/\s+/g, " ").trim(), "Yoga Logged");
  assert.equal(host.querySelector("[data-debrief-week]"), null);
});

test("a reopened session is not finished, whatever a kept debrief says; offline, the row alone paints the block", () => {
  const win = load();
  assert.equal(win.CairnTodayDebrief.doneBlockHtml({ date: DATE, session: session({ finished_at: null }), liftOpen: true, debrief: debrief() }), "");
  const both = block(win, { liftOpen: true, debrief: debrief({ run }) });
  assert.equal(both.querySelector("[data-done-lift]"), null);
  assert.match(both.textContent, /5\.2 km/, "the run is still in");
  const offline = block(win, { session: session(), debrief: null });
  assert.equal(offline.querySelector(".tdone-facts").textContent, "3 sets · 2 lifts · 35 min · 3,250 lb");
  assert.equal(offline.querySelector(".tdone-best"), null);
});

test("Run · logged goes only when the block carries that very run", () => {
  const { runLineOnce } = load().CairnTodayDebrief;
  const logged = `<div class="today-run-line"><span class="lbl">Run · logged</span><b>5.2 km</b></div>`;
  assert.equal(runLineOnce(logged, debrief({ run })), "");
  assert.equal(runLineOnce(logged, debrief()), logged, "no run in the debrief");
  assert.equal(runLineOnce(logged.replace("5.2", "9.1"), debrief({ run })), logged.replace("5.2", "9.1"), "another run");
  const open = `<div><span class="lbl">Run</span>Sits out today</div>`;
  assert.equal(runLineOnce(open, debrief({ run })), open, "a run still to come keeps its line");
});

test("the late debrief adds what it adds: the rating under the finger is never rebuilt, and every door answers", async () => {
  const win = load();
  const opened = [];
  const asked = [];
  win.gotoChatWith = (text) => asked.push(text);
  const first = win.CairnTodayDebrief.activitiesHtml({ date: DATE, session: session(), debrief: null, runLineHtml: "" });
  const view = createHost(win.document, { html: `<section class="brief"><div data-brief-activities>${first}</div></section>` });
  const slot = view.querySelector("#feedbackSlot");
  win.CairnTodayDebrief.mountTodayDebrief(view, {
    date: DATE,
    peek: () => null,
    load: async () => debrief({ run }),
    watching: Promise.resolve(["left shoulder"]),
    openSession: () => opened.push("session"),
    openEndurance: () => opened.push("endurance"),
    openHistory: () => opened.push("history"),
  });
  await flush();
  assert.equal(view.querySelector("#feedbackSlot"), slot, "the same rating node");
  assert.match(view.querySelector(".tdone-best").textContent, /Barbell Row/);
  assert.match(view.querySelector(".tdone-watch").textContent, /left shoulder/);
  await view.querySelector(".tdone-open").click();
  await view.querySelector(".tdone-watch").click();
  await view.querySelector("[data-debrief-week]").click();
  await view.querySelector("[data-done-history]").click();
  await view.querySelector("[data-debrief-ask]").click();
  assert.deepEqual(opened, ["session", "session", "endurance", "history"]);
  assert.deepEqual(asked, ["How did it go?"]);
});

test("pain notes: only what is still active; a failed read says nothing and keeps what was known", async () => {
  const { CairnTodayDebrief: d } = load();
  const fail = async () => { throw new Error("off"); };
  assert.deepEqual([...(await d.loadWatching(DATE, fail))], []);
  assert.equal(d.watching(DATE), null, "nobody has answered");
  const rows = [
    { status: "active", area_text: "left shoulder" },
    { status: "resolved", area_text: "right knee" },
  ];
  assert.deepEqual([...(await d.loadWatching(DATE, async () => rows))], ["left shoulder"]);
  assert.deepEqual([...(await d.loadWatching(DATE, fail))], ["left shoulder"]);
  assert.deepEqual([...d.watching(DATE)], ["left shoulder"]);
  assert.equal(d.watching("2026-12-23"), null);
});

const never = new Promise(() => {});
const STATES = {
  before: {},
  mid: { liftOpen: true, session: session({ finished_at: null }) },
  rest: {},
  "rest with a run in": { runIn: { km: 5.2 } },
  done: { session: session(), watching: null, runIn: { km: 5.2 } },
};
for (const [state, input] of Object.entries(STATES)) {
  test(`${state}: a debrief and pain read that never answer leave a whole first frame`, async () => {
    const win = load({ cachedApi: () => never });
    const view = createHost(win.document, {
      html: `<section class="brief"><div data-brief-activities>${win.CairnTodayDebrief.activitiesHtml({ date: DATE, debrief: null, liftHtml: "<p id=lift></p>", ...input })}</div></section>`,
    });
    const before = view.innerHTML;
    win.CairnTodayDebrief.mountTodayDebrief(view, { date: DATE, peek: () => null, load: () => never, liftOpen: input.liftOpen, runIn: input.runIn, watching: never });
    await flush();
    assert.equal(view.innerHTML, before);
    assert.equal(!!view.querySelector("[data-done-lift]"), state === "done");
    assert.equal(!!view.querySelector(".tdone-run"), !!input.runIn, "the run the day read knows is already there");
  });
}

test("no paint of Today awaits the debrief or the pain notes", () => {
  const src = readFileSync(new URL("../src/client/today-screen.ts", import.meta.url), "utf8");
  assert.match(src, /await Promise\.all\(\[prepPromise, readPromise, previewPromise\]\)/);
  assert.doesNotMatch(src, /await [^;]*(CairnTodayDebrief|painNotes)/);
});

test("late reads fill rows held from the first frame; an answer with nothing to say gives none back", async () => {
  const win = load();
  const d = win.CairnTodayDebrief;
  const input = { date: DATE, session: session(), debrief: null, watching: null, runIn: { km: 5.2 } };
  const view = createHost(win.document, { html: `<div data-brief-activities>${d.activitiesHtml(input)}</div>` });
  win.document.body.append(view);
  const held = () => ["best", "run", "watch"].filter((k) => view.querySelector(`[data-done-${k}][data-hold]`));
  assert.deepEqual(held(), ["best", "run", "watch"]);
  const form = view.querySelector("#feedbackSlot");
  d.mountTodayDebrief(view, { date: DATE, peek: () => null, load: async () => debrief({ run }), runIn: { km: 5.2 }, watching: Promise.resolve(["left shoulder"]) });
  await flush();
  assert.match(view.querySelector("[data-done-best]").textContent, /Barbell Row/);
  assert.match(view.querySelector("[data-done-run]").textContent, /6:09\/km/);
  assert.match(view.querySelector("[data-done-watch]").textContent, /left shoulder/);
  assert.equal(view.querySelector("#feedbackSlot"), form, "the rating is never rebuilt");
  assert.deepEqual(held(), ["best", "run", "watch"]);
  // The next quiet repaint over it keeps the same heights, whatever has answered since.
  const again = renderHtml(d.doneBlockHtml({ ...input, debrief: debrief({ run }), watching: [] }));
  for (const k of ["best", "run", "watch"]) assert.ok(again.querySelector(`[data-done-${k}][data-hold]`), k);
});

test("a change that lands on today's session stands by the lift; tomorrow's waits in the changes line", async () => {
  const row = (id, open_day) => ({ id, day: DATE, state: "applied", domain: "training", title: `Change ${id}`, why: null, status_line: "", open_day, new: true, undo: { available: true, label: "Undo" } });
  const win = load({
    CairnChangesLineController: { key: "brain:changes", path: "/brain/changes" },
    cachedApi: async () => ({ days: [{ day: DATE, changes: [row(1, DATE), row(2, "2026-12-23"), row(3, undefined)] }] }),
  });
  const view = createHost(win.document, { html: `<section class="brief"><div data-brief-activities><div id="todayDebriefSlot"></div></div></section>` });
  win.CairnTodayMoveNotice.mountToday(view, { state: { logDate: DATE }, api: async () => ({}), activateTab() {}, toast() {}, invalidate() {}, refreshToday() {} });
  await flush();
  const notices = view.querySelectorAll("[data-brief-activities] [data-session-change]");
  assert.equal(notices.length, 1);
  assert.match(notices[0].textContent, /Change 1/);
});
