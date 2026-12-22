// The redesigned Today's renderers (docs/DESIGN.md "Today"): the one Horizon glance
// line under the Brief (today-path-client), the overnight digest (today-digest-client),
// This week's strip / gauges / sparkline (today-week-client), the one new connection
// (today-horizon-client), and the today-ahead controller that mounts them. The Path
// card, Coming up and the progress board left Today for Horizon (docs/IA.md); the goal
// board is Horizon's (horizon-client, tested here too).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHost, flush, loadClientModule, renderHtml } from "./_dom.mjs";

const TODAY = "2026-10-02"; // a Friday

function path(overrides = {}) {
  return {
    as_of: TODAY,
    trail_start: "2026-09-04",
    race: {
      event: "Cambridge <Half>",
      distance_label: "Half marathon",
      date: "2026-11-01",
      days_to_race: 30,
      estimate_sec: 6896,
      target_sec: 7200,
      target_raw: "sub-2:00",
      trend_delta_sec: -720,
      since: "2026-09-04",
      fit: "fits",
    },
    weight: {
      mode: "lose",
      current_lb: 159.8,
      current_date: TODAY,
      goal_lb: 154,
      goal_date: "2026-11-15",
      trend_lb_wk: -0.76,
      needed_lb_wk: -0.92,
      points: [
        { date: "2026-09-20", weight_lb: 161.2 },
        { date: "2026-09-26", weight_lb: 160.4 },
        { date: TODAY, weight_lb: 159.8 },
      ],
    },
    anchor: { exercise: "Deadlift", est_1rm: 285, target_est_1rm: 340, lb_per_week: 4.2, projection_weeks: [11, 22] },
    milestones: [
      {
        date: "2026-10-04",
        end_date: null,
        label: "Long run · 11.8 km",
        kind: "long_run",
        detail: "Easy, 6:21–6:51 /km.",
      },
      {
        date: "2026-10-12",
        end_date: "2026-10-18",
        label: "Peak week · 34 km, a new high",
        kind: "peak_week",
        detail: null,
      },
      {
        date: "2026-11-01",
        end_date: null,
        label: "Cambridge <Half>",
        kind: "race",
        detail: "Now reading 1:54:56, inside sub-2:00.",
      },
      { date: "2026-11-15", end_date: null, label: "Goal weight · 154 lb", kind: "goal", detail: null },
      {
        date: "2026-11-16",
        end_date: "2026-11-20",
        label: "Checkup week · blood draw",
        kind: "checkup",
        detail: "One morning draw covers it.",
      },
    ],
    lever: { kind: "weight", text: "Weight is a little <behind> the line." },
    focus: "lipids & recomposition",
    board: [
      {
        key: "race",
        id: "race",
        label: "Half marathon",
        start_text: "2:06:56",
        now_text: "1:54:56",
        goal_text: "2:00:00",
        progress: 1,
        reached: true,
        note: "Past your target.",
        direction: null,
        movement: 1,
      },
      {
        key: "weight",
        id: "weight",
        label: "Weight",
        start_text: "184.3 lb",
        now_text: "159.8 lb",
        goal_text: "154 lb",
        progress: 0.8,
        reached: false,
        note: "24.5 lb down since Jun 2",
        direction: null,
        movement: 0.1,
      },
      {
        key: "marker",
        id: "marker:apob",
        label: "ApoB",
        start_text: null,
        now_text: "134 mg/dL",
        goal_text: null,
        progress: null,
        reached: false,
        note: "Falling · Recheck opens Nov 16",
        direction: "toward",
        movement: 0,
      },
    ],
    week: { km_planned: 33, km_logged: 22.3, long_km: 11.8, phase: "Sharpen" },
    frame: {
      headline: "30 days to Cambridge <Half>",
      line: "Sharpen · block week 5 of 6",
      glance: { line: "30 days to Cambridge <Half> · Sharpen, wk 5 of 6", href: "/app/horizon" },
    },
    ...overrides,
  };
}

function loadPath() {
  return loadClientModule(["html-utils", "ui-format", "today-path-client"]).CairnTodayPath;
}

function loadAhead(globals = {}) {
  return loadClientModule(
    [
      "date-utils",
      "changes-line-client",
      "changes-line-controller",
      "html-utils",
      "ui-format",
      "ui-actions-client",
      "decision-undo-client",
      "today-worth-client",
      "today-move-notice-client",
      "today-digest-client",
      "today-week-client",
      "today-horizon-client",
      "today-ahead-controller",
      // The strip's chips are the day view's (the calendar bundle today-ahead depends on).
      "day-detail-model",
      "day-glance-model",
      "day-detail-run-client",
      "day-detail-client",
      "day-glance-view",
      "day-detail-controller",
      "drill-controller",
      "today-strip-client",
      "today-strip-controller",
      "today-push-client",
      "today-push-controller",
    ],
    { globals }
  );
}

test("Today's road ahead is ONE glance line into Horizon, the server's own words, escaped", () => {
  const api = loadPath();
  const host = renderHtml(api.glanceHtml(path()));
  const link = host.querySelector("a.tglance[data-tpath-goals]");
  assert.ok(link, "the glance line");
  assert.equal(link.getAttribute("href"), "/app/horizon");
  assert.equal(link.querySelector(".tglance-t").textContent, "30 days to Cambridge <Half> · Sharpen, wk 5 of 6");
  assert.equal(link.querySelector(".tglance-go").textContent, "›");
  assert.doesNotMatch(api.glanceHtml(path()), /<Half>/, "server strings never open markup");
  // The Path card's parts left Today: no trail, no threads, no lever, no "All goals".
  assert.doesNotMatch(api.glanceHtml(path()), /tpath-svg|tpath-thread|lever|All goals|1:54:56/);
  assert.equal(api.cardHtml, undefined, "the Path card is gone");
  // Nothing to glance at: nothing painted (the slot collapses).
  assert.equal(api.glanceHtml(null), "");
  assert.equal(api.glanceHtml(path({ frame: null })), "");
  assert.equal(api.glanceHtml(path({ frame: { headline: null, line: null, glance: null } })), "");
});

test("the glance line opens Horizon through the app's own tab switch; a modified click keeps the href", async () => {
  const win = loadClientModule(["html-utils", "ui-format", "ui-actions-client", "today-path-client", "today-path-controller"]);
  const host = createHost(win.document, { html: "" });
  let opened = 0;
  win.CairnTodayPathController.mount(host, {
    date: TODAY,
    peek: () => ({ data: path(), fresh: true }),
    load: async () => path(),
    openHorizon: () => {
      opened += 1;
    },
  });
  await flush();
  const link = host.querySelector("[data-tpath-goals]");
  assert.ok(link, "the line painted");
  const plain = new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  link.dispatchEvent(plain);
  assert.equal(opened, 1);
  assert.equal(plain.defaultPrevented, true, "the app's own tab switch, not a page load");
  const modified = new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, metaKey: true });
  link.dispatchEvent(modified);
  assert.equal(opened, 1, "a modified click is the browser's (a new tab)");
  assert.equal(modified.defaultPrevented, false);
  // A re-mount on the same slot leaves exactly one listener.
  win.CairnTodayPathController.mount(host, {
    date: TODAY,
    peek: () => ({ data: path(), fresh: true }),
    load: async () => path(),
    openHorizon: () => {
      opened += 1;
    },
  });
  await flush();
  host.querySelector("[data-tpath-goals]").dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
  assert.equal(opened, 2);
});

function digestMove(exercise, from, to, reason = null) {
  return { exercise, direction: "up", from_text: from, to_text: to, reason };
}

const change = (id, moves, over = {}) => ({
  id,
  state: "applied",
  title: `Change ${id}`,
  status_line: "Landed today",
  new: true,
  undo: { available: true, label: `Restore ${id}` },
  moves,
  ...over,
});
const feedRow = (id, domain, over = {}) => ({
  id,
  day: TODAY,
  state: "applied",
  domain,
  title: `Change ${id}`,
  why: null,
  status_line: "Landed today",
  undo: { available: true, label: `Restore ${id}` },
  new: true,
  ...over,
});

test("the changes line: one line, the server's own count, one move named, and one door into Changes", () => {
  const { CairnTodayDigest } = loadAhead();
  const digest = {
    as_of: TODAY,
    when: "Overnight",
    headline: "11 lifts moved",
    total_rows: 11,
    changes: [
      change(71, [digestMove("Bench <Press>", "185 lb", "190 lb")]),
      change(72, [{ exercise: "Back Squat", direction: "down", from_text: "178 lb", to_text: "155 lb", reason: null }]),
      change(73, []),
    ],
  };
  const feed = [feedRow(71, "training"), feedRow(72, "training"), feedRow(73, "training")];
  const host = renderHtml(CairnTodayDigest.html(digest, null, feed));
  assert.equal(host.querySelectorAll(".tdg-row").length, 0, "no list on Today");
  const line = host.querySelectorAll("button.tdg-line[data-tdg-all]");
  assert.equal(line.length, 1);
  assert.equal(line[0].querySelector(".tdg-line-n").textContent, "11 changes since last night");
  assert.equal(line[0].querySelector(".tdg-line-lead").textContent, "Back Squat 178 → 155 lb", "a load that came down is named first");
  assert.match(line[0].textContent, /See all ›/);
  // An older server with no total counts what it sent.
  const { total_rows: _omit, ...legacy } = digest;
  assert.match(renderHtml(CairnTodayDigest.html(legacy, null, feed)).textContent, /3 changes since last night/);
  const one = { ...digest, when: "Since you last looked", total_rows: 1, changes: [digest.changes[0]] };
  const html = CairnTodayDigest.html(one, null, feed);
  assert.match(renderHtml(html).textContent, /1 change since you last looked/);
  assert.match(html, /Bench &lt;Press&gt; 185 → 190 lb/);
});

test("health, recovery, food and protective changes never fold into the line; a row nobody can place stands alone", () => {
  const { CairnTodayDigest } = loadAhead();
  const digest = {
    as_of: TODAY,
    when: "Lately",
    headline: "9 changes",
    total_rows: 9,
    changes: [
      change(1, [digestMove("Bench Press", "185 lb", "190 lb")]),
      change(2, [], { title: "Held heavy pressing" }),
      change(3, [], { title: "Eased your deficit" }),
      change(4, [digestMove("Overhead Press", "90 lb", "80 lb")], { title: "Eased your Overhead Press" }),
      change(5, [], { title: "Not in the feed" }),
    ],
  };
  const feed = [
    feedRow(1, "training"),
    feedRow(2, "health"),
    feedRow(3, "nutrition"),
    feedRow(4, "training", { why: "Your shoulder pain is still open." }),
    // Past the digest's cap: found in the feed all the same.
    feedRow(6, "recovery", { title: "A recovery week starts Monday", state: "announced" }),
    feedRow(7, "health", { title: "Too old", day: "2026-09-20", new: false }),
    feedRow(8, "health", { title: "Taken back", state: "reverted" }),
  ];
  const host = renderHtml(CairnTodayDigest.html(digest, null, feed));
  assert.deepEqual(
    host.querySelectorAll(".tdg-row .tdg-ex").map((el) => el.textContent),
    ["Held heavy pressing", "Eased your deficit", "Eased your Overhead Press", "Not in the feed", "A recovery week starts Monday"]
  );
  assert.equal(host.querySelectorAll("[data-tdg-undo]").length, 5, "each with its own Undo");
  assert.equal(host.querySelector('[data-tdg-undo="2"]').getAttribute("title"), "Restore 2");
  assert.match(host.querySelector(".tdg-line").textContent, /4 more changes lately/);
  // The feed failed: a change with no lift in it is not assumed harmless.
  assert.equal(renderHtml(CairnTodayDigest.html(digest, null, [])).querySelectorAll(".tdg-row").length, 3);
});

test("while today's lift is open its changes are not named or counted twice; once it is in they are", () => {
  const { CairnTodayDigest } = loadAhead();
  const digest = {
    as_of: TODAY, when: "Overnight", headline: null, total_rows: 4,
    changes: [
      change(1, [digestMove("Bench Press", "185 lb", "190 lb")]),
      change(2, [digestMove("Curl", "20 lb", "25 lb")]),
      change(3, [digestMove("Row", "100 lb", "105 lb")]),
      change(4, [digestMove("Squat", "200 lb", "205 lb")]),
    ],
  };
  const feed = [1, 2, 3].map((id) => feedRow(id, "training", { open_day: TODAY })).concat(feedRow(4, "training", { open_day: "2099-01-01" }));
  const text = (html) => renderHtml(html).querySelector(".tdg-line")?.textContent ?? "";
  const open = text(CairnTodayDigest.html(digest, null, feed, { date: TODAY, notices: [1, 2] }));
  assert.match(open, /2 (more )?changes/);
  assert.match(open, /Squat/);
  assert.doesNotMatch(open, /Bench|Curl|Row/);
  const done = text(CairnTodayDigest.html(digest, null, feed, null));
  assert.match(done, /4 changes/);
  assert.match(done, /Bench Press/);
  const both = { ...digest, total_rows: 2, changes: digest.changes.slice(0, 2) };
  assert.equal(CairnTodayDigest.html(both, null, feed, { date: TODAY, notices: [1, 2] }), "", "all of it stands by the lift");
});

test("medicine balls fold like any lift; medication never does", () => {
  const { CairnTodayDigest } = loadAhead();
  const rows = (title) => {
    const digest = { as_of: TODAY, when: "Overnight", headline: null, total_rows: 1, changes: [change(1, [], { title })] };
    return renderHtml(CairnTodayDigest.html(digest, null, [feedRow(1, "training", { title })])).querySelectorAll(".tdg-row").length;
  };
  assert.equal(rows("Swapped in the medicine ball slam"), 0);
  assert.equal(rows("Added Medicine-Ball Throw"), 0);
  assert.equal(rows("Eased pressing around your medication"), 1);
  assert.equal(rows("Held squats after new medicine"), 1);
});

test("a change that waits on the athlete keeps its own card above the line", () => {
  const { CairnTodayDigest } = loadAhead();
  const ask = {
    id: "draft-proposals",
    title: "A plan change is waiting",
    body: "Push the goal date to Dec 12?",
    action: { label: "Review", kind: "plan-coach", payload: { proposal_id: 77, count: 1 } },
  };
  const digest = { as_of: TODAY, when: "Overnight", headline: null, changes: [change(1, [digestMove("Curl", "20 lb", "25 lb")])] };
  const html = CairnTodayDigest.html(digest, ask, [feedRow(1, "training")]);
  const host = renderHtml(html);
  assert.equal(host.querySelector(".tdg-ask-q").textContent, "Push the goal date to Dec 12?");
  assert.equal(host.querySelector("[data-tdg-apply]").getAttribute("data-tdg-apply"), "77");
  assert.equal(host.querySelector("[data-tdg-keep]").getAttribute("data-tdg-keep"), "77");
  assert.ok(host.querySelector("[data-tdg-talk]"));
  assert.ok(html.indexOf("tdg-ask") < html.indexOf("tdg-line"));
  assert.match(host.querySelector(".tdg-line").textContent, /1 change since last night/);
});

test("the race countdown waits on Horizon until eight weeks out", () => {
  const CairnTodayPath = loadPath();
  const at = (days) => {
    const p = path();
    return { ...p, race: { ...p.race, days_to_race: days }, frame: { ...p.frame, glance: { line: `${days} days to Coastal half · Base week`, href: "/app/horizon" } } };
  };
  assert.match(CairnTodayPath.glanceHtml(at(56)), /56 days to Coastal half/);
  assert.equal(CairnTodayPath.glanceHtml(at(57)), "");
  const recovering = { ...at(200), frame: { glance: { line: "Recovery week · easy days", href: "/app/horizon" } } };
  assert.match(CairnTodayPath.glanceHtml(recovering), /Recovery week/, "a line that counts nothing down stays");
});

test("recovery is one row of three; last night is said once, an older reading names its own night", () => {
  const { CairnTodayWeek } = loadAhead();
  const band = (key, over = {}) => ({
    key, label: null, p25: 48, p75: 52, range_start: 0.3, range_end: 0.6, position: 0.4, current: 50, last_reading_date: TODAY, phrase: "", hot: false, ...over,
  });
  const html = CairnTodayWeek.gaugesHtml({ dimensions: [band("rhr"), band("hrv", { last_reading_date: "2026-09-30" })] }, TODAY);
  const host = renderHtml(html);
  const cols = host.querySelectorAll(".tgauge");
  assert.equal(cols.length, 3);
  assert.equal(host.querySelector(".tgauges-k").textContent.match(/Last night/g).length, 1);
  assert.equal(cols[0].querySelector(".tgauge-night"), null);
  assert.ok(cols[1].querySelector(".tgauge-night").textContent, "its own date word");
  assert.doesNotMatch(cols[1].querySelector(".tgauge-night").textContent, /last night/i);
  assert.match(cols[2].textContent, /Sleep\s*no reading/);
  assert.equal(cols[2].querySelector(".tgauge-bar"), null, "no track without a reading");
  assert.equal(CairnTodayWeek.gaugesHtml({ dimensions: [] }, TODAY), "", "no wearable: no row");
  assert.equal(CairnTodayWeek.gaugesHtml({ dimensions: [band("rhr", { current: null })] }, TODAY), "");
});

test("the digest is omitted when the team changed nothing and asks nothing", () => {
  const { CairnTodayDigest } = loadAhead();
  assert.equal(CairnTodayDigest.html({ as_of: TODAY, when: "Lately", headline: null, changes: [] }, null), "");
  assert.equal(CairnTodayDigest.html(null, null), "");
});

test("ONE week view on Today, a GLANCE: the stones strip is gone, and What's ahead carries the days, no counts", () => {
  const { CairnTodayWeek, CairnTodayStrip } = loadAhead();
  const days = ["2026-09-28", "2026-09-29", "2026-09-30", "2026-10-01", TODAY, "2026-10-03", "2026-10-04"].map(
    (date) => ({ date, weekday: null, dow: null, status: "rest", plan_day: null, session: null, run: null, hard: false })
  );
  days[0].session = { id: 1, title: "Push", date: days[0].date, finished: true };
  days[4].plan_day = { day_number: 2, name: "Pull", focus: null, purpose: null, day_type: "training", role: "lift", out_of_order: false };
  assert.equal(CairnTodayWeek.stripHtml, undefined, "the stones strip left Today");
  assert.equal(CairnTodayWeek.kmNote, undefined);
  const progress = { lift_days_done: 1, lift_days_planned: 5, runs_done: 1, run_km: 6, longest_run_km: 6, runs_open: [], prs: 2, line: null };
  const host = renderHtml(CairnTodayStrip.stripHtml({ days, progress, summary: "One of five lifting days in." }, TODAY, null, { block: "Recovery week · day <2> of 7" }));
  assert.equal(host.querySelectorAll("button.tstrip-day").length, 7);
  assert.equal(host.querySelector("[data-tstrip-block]").textContent, "Recovery week · day <2> of 7");
  assert.equal(host.querySelector(".tstrip-block b"), null, "escaped");
  // The week's sentence and counts are Horizon's: never a tally line on Today.
  assert.equal(host.querySelector(".tstrip-tally"), null);
  assert.doesNotMatch(host.textContent, /lifting days|new best|One of five/);
  assert.equal(CairnTodayStrip.stripHtml({ days: days.slice(0, 5), progress }, TODAY), "", "no strip outside calendar mode");
});

test("the bodyweight sparkline draws the weigh-ins over a dotted goal line, and the week's small lines", () => {
  const { CairnTodayWeek } = loadAhead();
  const svg = CairnTodayWeek.sparkSvg(path().weight.points, 154);
  assert.match(svg, /<line class="tspark-goal"/);
  assert.match(svg, /<polyline class="tspark-line" points="[\d., ]+"/);
  assert.equal(CairnTodayWeek.sparkSvg([{ date: TODAY, weight_lb: 160 }], 154), "");
  assert.equal(CairnTodayWeek.blockLine, undefined, "the stage words are the server's (the glance line)");
});

test("Coming up left Today: the road ahead is Horizon's, one glance line away", () => {
  const { CairnTodayHorizon } = loadAhead();
  assert.equal(CairnTodayHorizon.horizonHtml, undefined);
});

test("the new connection: one sentence at Today's foot, only when new; the progress board is not on Today", () => {
  const { CairnTodayHorizon } = loadAhead();
  const html = CairnTodayHorizon.connectionHtml({
    kind: "connection",
    status: "new",
    text: "Long runs follow good sleep. More detail here.",
  });
  const host = renderHtml(html);
  assert.match(host.querySelector(".thd-insight").textContent, /Long runs follow good sleep\./);
  assert.doesNotMatch(host.querySelector(".thd-insight").textContent, /More detail/);
  assert.equal(host.querySelector(".thd-row"), null, "no progress board on Today");
  assert.equal(CairnTodayHorizon.connectionHtml({ kind: "connection", status: "seen", text: "Old news." }), "");
  assert.equal(CairnTodayHorizon.connectionHtml(null), "");
  assert.equal(CairnTodayHorizon.boardHtml, undefined, "Where you're heading left Today");
});

test("All goals on Horizon's goal line: a track per thread with numbers at the ends, the marker's direction", () => {
  const { CairnHorizon } = loadClientModule(["html-utils", "ui-format", "horizon-client"]);
  const html = CairnHorizon.goalsBoardHtml(path());
  const host = renderHtml(html);
  assert.equal(host.querySelector(".thd-mast .lbl").textContent, "All goals");
  const rows = host.querySelectorAll(".thd-row");
  assert.equal(rows.length, 3);
  assert.match(rows[0].querySelector(".thd-top").textContent, /Half marathon2:06:56 → 1:54:56 · goal 2:00:00/);
  assert.equal(rows[0].querySelector(".thd-fill").getAttribute("style"), "--w:100%");
  assert.ok(rows[0].querySelector(".thd-fill.is-reached"));
  assert.equal(rows[1].querySelector(".thd-fill").getAttribute("style"), "--w:80%");
  assert.match(rows[1].querySelector("small").textContent, /24\.5 lb down since Jun 2/);
  assert.equal(rows[2].querySelector(".thd-track"), null, "a marker row has a direction, not a track");
  assert.ok(rows[2].querySelector(".thd-dir.is-toward"));
  assert.match(rows[2].textContent, /ApoB134 mg\/dL/);
  assert.doesNotMatch(html, /\d+\s*\/\s*100|score/i);
  assert.equal(CairnHorizon.goalsBoardHtml(path({ board: [] })), "");
  assert.equal(CairnHorizon.goalsBoardHtml(null), "");
});

test("the today-ahead controller fills each slot from its read and answers an ask inline", async () => {
  const calls = [];
  const toasts = [];
  let refreshed = 0;
  const win = loadAhead();
  const host = createHost(win.document, {
    html: `<section class="brief"><div id="todayPushSlot"></div><div id="todayStripSlot"></div><div id="todayPushOfferSlot"></div></section><div id="todayDigestSlot"></div><span id="tweekSpark"></span><div id="tweekGauges"></div><div id="todayHeadingSlot"></div>`,
  });
  const weekDays = ["2026-09-28", "2026-09-29", "2026-09-30", "2026-10-01", TODAY, "2026-10-03", "2026-10-04"].map((date) => ({
    date,
    weekday: null,
    dow: null,
    status: "upcoming",
    plan_day: null,
    session: null,
    run: null,
    hard: false,
  }));
  const reads = {
    [`/today-path?date=${TODAY}`]: path(),
    [`/today-digest?date=${TODAY}`]: { as_of: TODAY, when: "Overnight", headline: null, changes: [] },
    "/plan/week": {
      days: weekDays,
      progress: { lift_days_done: 2, lift_days_planned: 4, runs_done: 1, run_km: 22.3, longest_run_km: 11.8, runs_open: [], prs: 0, line: null },
    },
    "/recovery/baseline": { dimensions: [] },
    "/brain/changes": { days: [] },
    "/insights": [{ id: 3, kind: "connection", status: "new", text: "Long runs follow good sleep." }],
  };
  const ask = {
    id: "draft-proposals",
    title: "A plan change is waiting",
    body: "Push the goal date?",
    action: { kind: "plan-coach", label: "Review", payload: { proposal_id: 9, count: 1 } },
  };
  win.CairnTodayAhead.mount(host, {
    date: TODAY,
    read: { periodization_context: { program_block: { week_index: 5, total_weeks: 6 }, recovery_overlay: { day_index: 3, total_days: 7 } } },
    agenda: async () => ({ primary: [ask], more: [] }),
    peek: () => null,
    load: async (p) => reads[p],
    api: async (p, init) => {
      calls.push([p, init?.method]);
      return { ok: true };
    },
    toast: (m) => toasts.push(m),
    gotoChatWith: () => {},
    openChanges: () => {},
    openPlanCoach: () => {},
    refreshToday: () => {
      refreshed += 1;
    },
    invalidate: () => {},
  });
  await flush();
  await flush();
  // The strip is a glance: a running recovery week is its only header note (the stage
  // and block week ride the Horizon glance line), and it carries no tally line.
  assert.equal(host.querySelector("#todayStripSlot [data-tstrip-block]").textContent, "Recovery week · day 3 of 7");
  assert.equal(host.querySelector("#todayStripSlot .tstrip-tally"), null);
  assert.ok(host.querySelector("#tweekSpark svg.tspark"));
  assert.equal(host.querySelector(".thz"), null, "Coming up left Today");
  assert.ok(host.querySelector("#todayHeadingSlot .thd-insight"), "the one new connection");
  assert.equal(host.querySelector("#todayHeadingSlot .thd-row"), null, "no progress board on Today");
  // No push read: the push line and the offer stay empty (collapsed).
  assert.equal(host.querySelector("#todayPushSlot").innerHTML, "");
  assert.equal(host.querySelector("#todayPushOfferSlot").innerHTML, "");
  const apply = host.querySelector("[data-tdg-apply]");
  assert.ok(apply, "the ask landed once the agenda did");
  await apply.click();
  await flush();
  assert.deepEqual(calls, [["/proposals/9/apply", "POST"]]);
  assert.deepEqual(toasts, ["Done — your plan has it"]);
  assert.equal(refreshed, 1);
});
