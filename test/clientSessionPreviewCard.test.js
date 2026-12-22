// Today's Session before anything has started it (session-preview-card-client.ts): the card
// is the one Start would open, opening it writes nothing, and the first real action
// prepares it ahead of itself, online or off. Real cache, queue and drain; only the network
// and the DOM are missing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { runApiClientModules } from "./_apiClientModules.mjs";
import { loadClientModule } from "./_dom.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATE = "2031-03-04";
const plain = (value) => JSON.parse(JSON.stringify(value));

const PLAN = [
  { id: 11, day_number: 1, name: "Push", focus: "Chest", items: [{ exercise: "Bench", sets: 3, rep_low: 6, rep_high: 8, target_weight: 90, note: "Earned: +5 today." }] },
  { id: 12, day_number: 2, name: "Pull", focus: "Back", items: [{ exercise: "Row", sets: 3, rep_low: 8, rep_high: 10, target_weight: 80 }] },
];
const PREVIEW = {
  date: DATE,
  source: "adaptive_plan",
  kind: "train",
  input_fingerprint: "a".repeat(64),
  title: "Push",
  focus: "Chest",
  why: "a lighter week by design",
  est_minutes: 30,
  plan_day_id: 11,
  eased_line: "Recovery week: every lift is eased.",
  items: [{ exercise: "Bench", kind: "strength", mode: "reps", sets: 1, rep_low: 6, rep_high: 8, target_weight: 70, target_seconds: null, note: null, eased: "recovery" }],
};

function storage() {
  const data = new Map();
  return {
    get length() { return data.size; },
    getItem: (key) => data.get(key) ?? null,
    setItem(key, value) {
      if (this.full?.(key, String(value))) throw new Error("QuotaExceededError");
      data.set(key, String(value));
    },
    removeItem: (key) => data.delete(key),
    key: (index) => [...data.keys()][index] ?? null,
  };
}

function phone({ preview = PREVIEW, online = true, store = storage() } = {}) {
  const requests = [];
  const toasts = [];
  const context = {
    Array, Date, Error, Intl, JSON, Map, Math, Number, Object, Promise, RegExp, Set, String, URLSearchParams, encodeURIComponent,
    localStorage: store,
    navigator: { onLine: online },
    state: { tab: "session", logDate: DATE, day: 1, dayPicked: false, plan: PLAN, brief: null },
    CairnTodayOpenSession: { remember() {} },
    toast: (message) => toasts.push(message),
    fetch: async (url, init = {}) => {
      if (!context.navigator.onLine) throw new TypeError("offline");
      const body = init.body ? JSON.parse(init.body) : null;
      requests.push({ url, method: init.method || "GET", body, key: init.headers?.["X-Idempotency-Key"] });
      let reply = preview;
      if (url.endsWith("/prepare")) {
        const answer = await context.onPrepare?.(requests.at(-1));
        if (answer) return { ok: true, status: 200, headers: { get: () => null }, json: async () => answer };
        const daily = { id: 81, session_id: 44, date: DATE, source: "adaptive_plan", plan_day_id: 11, items: PREVIEW.items };
        reply = { ok: true, reused: false, daily_session: daily, session: { id: 44, date: DATE, sets: [], daily_session: daily } };
      } else if (url.includes("/sessions?date=")) reply = { id: 44, date: DATE };
      else if (url.endsWith("/finish")) reply = { id: 44, date: DATE, finished_at: "2031-03-04 10:00:00" };
      else if (url.endsWith("/sets")) reply = { id: 501, session_id: 44, ...body };
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => reply };
    },
  };
  context.globalThis = context;
  runApiClientModules(context);
  vm.runInNewContext("setOffline = () => {}", context); // the offline hairline needs a page
  for (const file of ["swr-cache.js", "today-plan-session-model.js", "today-session-suggest-controller.js"])
    vm.runInNewContext(readFileSync(join(root, "public/js", file), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/session-preview-card-client.js"), "utf8"), context);
  const card = context.CairnSessionPreviewCard;
  const logSet = (body = { date: DATE, exercise: "Bench", weight: 70, reps: 8 }) =>
    context.runSessionMutation({ date: DATE, kind: "set", path: "/sets", body }, (key) =>
      context.api("/sets", { method: "POST", headers: { "X-Idempotency-Key": key }, body: JSON.stringify(body) })
    );
  return { context, card, requests, toasts, logSet, writes: () => requests.filter((r) => r.method !== "GET") };
}

test("an unopened day draws the card Start would open, and opening it writes nothing", async () => {
  const { card, requests, writes, context } = phone();
  const session = await card.draw(null, true);
  const [bench] = session.daily_session.items;
  assert.deepEqual([bench.sets, bench.target_weight, bench.eased, bench.note], [1, 70, "recovery", null]);
  assert.equal(session.daily_session.eased_line, PREVIEW.eased_line);
  assert.equal(session.daily_session.why, PREVIEW.why);
  assert.equal(session.daily_session.est_minutes, 30);
  assert.equal(session.daily_session._staged_offline, undefined);
  assert.equal(writes().length, 0);
  assert.equal(requests.length, 1);
  assert.equal(context.CairnOutbox.count(), 0);
  assert.equal(context.peekCached(`today:session:${DATE}`), null, "nothing pretends a session exists");
});

test("a chosen day, logged work, a finished or past day, and a day the preview is not for stay as they are", async () => {
  const { card, context, requests } = phone();
  const logged = { id: 4, sets: [{ id: 1 }] };
  assert.equal(await card.draw(logged, true), logged);
  const finished = { id: 4, sets: [], finished_at: "2031-03-04 10:00:00" };
  assert.equal(await card.draw(finished, true), finished);
  const opened = { id: 4, sets: [], daily_session: { id: 9, items: [] } };
  assert.equal(await card.draw(opened, true), opened);
  assert.equal(await card.draw(null, false), null);
  context.state.dayPicked = true;
  assert.equal(await card.draw(null, true), null);
  assert.equal(requests.length, 0, "none of these even asks");
  const other = phone({ preview: { ...PREVIEW, plan_day_id: 99 } });
  assert.equal(await other.card.draw(null, true), null);
  const rest = phone({ preview: null });
  assert.equal(await rest.card.draw(null, true), null);
});

test("the first set prepares the card ahead of itself, once, and the page says nothing about syncing", async () => {
  const { card, context, logSet, writes, toasts } = phone();
  await card.draw(null, true);
  const [first, second] = await Promise.all([logSet(), logSet({ date: DATE, exercise: "Bench", weight: 70, reps: 7 })]);
  assert.equal(first.status, "queued");
  assert.equal(card.hushed(), true);
  await context.flushOutbox();
  assert.deepEqual(writes().map((r) => r.url), ["/api/daily-session/prepare", "/api/sets", "/api/sets"]);
  assert.deepEqual(writes().slice(1).map((r) => [r.body.reps, r.key]), [[8, first.item.id], [7, second.item.id]]);
  assert.equal(writes()[0].body.source, "adaptive_plan");
  assert.equal(writes()[0].body.replace, false);
  assert.equal(context.CairnOutbox.count(), 0);
  assert.deepEqual(toasts, []);
  assert.equal(card.hushed(), false);
});

test("offline, the card held from the last open is drawn, and its first set waits behind its own prepare", async () => {
  const store = storage();
  await phone({ store }).card.draw(null, true);
  const away = phone({ store, online: false });
  const session = await away.card.draw(null, true);
  assert.equal(session.daily_session.items[0].target_weight, 70);
  const set = await away.logSet();
  assert.equal(set.status, "queued");
  const staged = away.context.peekCached(`today:session:${DATE}`).data;
  assert.equal(staged._local_prepare_id, set.item.depends_on);
  assert.equal(staged.daily_session.items[0].sets, 1, "a reload opens the same doses");
  assert.equal(away.requests.length, 0);
  away.context.navigator.onLine = true;
  await away.context.flushOutbox();
  assert.deepEqual(away.writes().map((r) => r.url), ["/api/daily-session/prepare", "/api/sets"]);
});

test("a session begun meanwhile is never prepared over", async () => {
  const { card, context, logSet, writes } = phone();
  await card.draw(null, true);
  context.swrSet(`today:session:${DATE}`, { id: 44, date: DATE, sets: [], daily_session: { id: 81, items: [] } });
  assert.equal((await logSet()).status, "sent");
  assert.deepEqual(writes().map((r) => r.url), ["/api/sets"]);
});

test("a lift added to the drawn card opens that card first, never a blank session", async () => {
  const { card, context, writes } = phone();
  await card.draw(null, true);
  assert.equal(await card.prepareNow(DATE), true);
  assert.equal(await card.prepareNow(DATE), true, "already there");
  assert.deepEqual(writes().map((r) => r.url), ["/api/daily-session/prepare"]);
  assert.equal(context.peekCached(`today:session:${DATE}`).data.id, 44);
  const away = phone();
  await away.card.draw(null, true);
  away.context.navigator.onLine = false;
  assert.equal(await away.card.prepareNow(DATE), false);
  away.context.navigator.onLine = true;
  assert.equal(await away.card.prepareNow(DATE), true, "a failed try keeps the card to try again");
});

const outboxFull = (key, value) => key.startsWith("cairn.outbox") && value.includes("daily_session_prepare");

test("a phone that cannot keep the prepare opens the card itself, so the set still lands on it", async () => {
  const store = storage();
  const { card, logSet, writes, context } = phone({ store });
  await card.draw(null, true);
  store.full = outboxFull;
  assert.equal((await logSet()).status, "sent");
  assert.deepEqual(writes().map((r) => r.url), ["/api/daily-session/prepare", "/api/sets"]);
  assert.match(writes()[0].key, /^prepare-/);
  assert.equal(context.CairnOutbox.count(), 0);
});

test("with no storage and no signal the set is refused in words, never sent without its card, and a retry works", async () => {
  const store = storage();
  const { card, logSet, writes, context } = phone({ store });
  await card.draw(null, true);
  store.full = outboxFull;
  context.navigator.onLine = false;
  assert.equal((await logSet()).status, "storage_error");
  assert.equal(writes().length, 0);
  assert.equal(context.CairnOutbox.count(), 0);
  assert.equal(card.hushed(), false);
  context.navigator.onLine = true;
  assert.equal((await logSet()).status, "sent");
  assert.deepEqual(writes().map((r) => r.url), ["/api/daily-session/prepare", "/api/sets"]);
});

test("a second add waits for the first one's session, and a lost answer is asked again under one key", async () => {
  const { card, context, writes } = phone();
  await card.draw(null, true);
  let answer;
  context.onPrepare = () => new Promise((resolve) => (answer = resolve));
  const taps = [card.prepareNow(DATE), card.prepareNow(DATE)];
  let settled = 0;
  for (const tap of taps) tap.then(() => settled++);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(settled, 0, "neither lift goes before the session is there");
  assert.equal(writes().length, 1);
  answer(null);
  assert.deepEqual(await Promise.all(taps), [true, true]);
  assert.equal(writes().length, 1);

  const lost = phone();
  await lost.card.draw(null, true);
  lost.context.onPrepare = () => Promise.reject(new TypeError("lost"));
  assert.equal(await lost.card.prepareNow(DATE), false);
  lost.context.onPrepare = () => ({ ok: false, error: "not now" });
  assert.equal(await lost.card.prepareNow(DATE), false);
  lost.context.onPrepare = null;
  assert.equal(await lost.card.prepareNow(DATE), true);
  const keys = lost.writes().map((r) => r.key);
  assert.equal(keys[0], keys[1], "the same request, asked again");
  assert.notEqual(keys[1], keys[2], "a refused one is a new request");
});

test("a lift added right after an unsynced first set waits until that set's session is there", async () => {
  const store = storage();
  await phone({ store }).card.draw(null, true);
  const { card, context, logSet, writes } = phone({ store, online: false });
  await card.draw(null, true);
  await logSet();
  assert.equal(await card.prepareNow(DATE), false);
  context.navigator.onLine = true;
  assert.equal(await card.prepareNow(DATE), true);
  assert.deepEqual(writes().map((r) => r.url), ["/api/daily-session/prepare", "/api/sets"]);
});

test("a set tapped while the one before it is on the wire goes out as soon as that one lands", async () => {
  const { context, writes } = phone();
  context.swrSet(`today:session:${DATE}`, { id: 44, date: DATE, sets: [], daily_session: { id: 81, items: [] } });
  const set = (reps, send) => context.runSessionMutation({ date: DATE, kind: "set", path: "/sets", body: { date: DATE, exercise: "Bench", reps } }, send);
  let land;
  const first = set(8, () => new Promise((resolve) => (land = resolve)));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await set(7, () => assert.fail("it never overtakes"))).status, "queued");
  land({ id: 500, session_id: 44 });
  assert.equal((await first).status, "sent");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(writes().map((r) => [r.url, r.body.reps]), [["/api/sets", 7]]);
  assert.equal(context.CairnOutbox.count(), 0);
});

test("a set the server has is drawn from the read alone and leaves the queue; a twin on purpose stays", async () => {
  const { context } = phone({ online: false });
  vm.runInNewContext(readFileSync(join(root, "public/js/session-set-ledger.js"), "utf8"), context);
  const ledger = context.CairnSessionSetLedger;
  context.swrSet(`today:session:${DATE}`, { id: 44, date: DATE, sets: [], daily_session: { id: 81, items: [] } });
  const body = { date: DATE, exercise: "Bench", weight: 70, reps: 8 };
  const set = () => context.runSessionMutation({ date: DATE, kind: "set", path: "/sets", body }, () => Promise.reject(new TypeError("lost")));
  const first = await set();
  await set();
  assert.equal(ledger.undeliveredSets(DATE).length, 2);
  ledger.merge({ id: 44, date: DATE, sets: [{ id: 501, exercise: "Bench", weight: 70, reps: 8, client_key: first.item.id }] }, { logDate: DATE });
  assert.equal(ledger.undeliveredSets(DATE).length, 1, "at once, before the queue has caught up");
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(context.CairnOutbox.count(), 1);
  ledger.forget(501);
  ledger.remember({ id: 501, date: DATE, exercise: "Bench" });
  assert.equal(ledger.saved(DATE).length, 0, "a late answer does not bring back a removed set");
});

test("a queued skip holds on the session drawn after a reload, and its undo lifts it", async () => {
  const { context } = phone({ online: false });
  vm.runInNewContext(readFileSync(join(root, "public/js/session-set-ledger.js"), "utf8"), context);
  const skip = (kind) => context.runSessionMutation({ date: DATE, kind, path: "/sessions/skip", body: { date: DATE, exercise: "Bench" } }, () => Promise.reject(new TypeError("lost")));
  const skips = () => plain(context.CairnSessionSetLedger.merge({ id: 44, sets: [], skips: ["Row"] }, { logDate: DATE }).skips);
  await skip("skip");
  assert.deepEqual(skips(), ["Row", "Bench"]);
  await skip("restore");
  assert.deepEqual(skips(), ["Row"]);
});

test("a finish tapped before its session reached the server goes last, to that day's session", async () => {
  const store = storage();
  await phone({ store }).card.draw(null, true);
  const { card, context, logSet, writes } = phone({ store, online: false });
  await card.draw(null, true);
  await logSet();
  const path = `/sessions/${context.CairnOutboxReplay.WAITING_SESSION}/finish`;
  const finish = await context.runSessionMutation({ date: DATE, kind: "finish", path, body: { notes: "" } }, () => assert.fail("never sent directly"));
  assert.equal(finish.status, "queued");
  context.navigator.onLine = true;
  await context.flushOutbox();
  assert.deepEqual(writes().map((r) => r.url), ["/api/daily-session/prepare", "/api/sets", "/api/sessions/44/finish"]);
  assert.equal(context.CairnOutbox.count(), 0);
});

test("the card's reason reads as a sentence", () => {
  const { CairnSessionSnapshot } = loadClientModule(["html-utils", "session-snapshot-client"]);
  const why = (text, estimate = null) => {
    const html = CairnSessionSnapshot.shellHtml("", { fresh: false, kicker: "", dayName: "Push", dayFocus: "", exDone: 0, exTotal: 0, why: text, estimate });
    return /sess-topbar-why">([^<]*)</.exec(html)?.[1] ?? null;
  };
  assert.equal(why("picking up the chest work"), "Picking up the chest work.");
  assert.equal(why("Easy suggested. Yours either way."), "Easy suggested. Yours either way.");
  assert.equal(why("ready for more?", 40), "Ready for more? About 40 min.");
  assert.equal(why("", 40), "40 min");
  assert.equal(why(""), null);
});

test("another device's set joins a warm open once its read lands; a newer paint or an own write is left alone", async () => {
  const { CairnSessionSnapshot: snap } = loadClientModule(["html-utils", "session-snapshot-client"]);
  const after = async (change, newer = false) => {
    let data = { id: 44, sets: [1] };
    let repaints = 0;
    let land;
    snap.followReads(snap.claimPaint(), DATE, [new Promise((resolve) => (land = resolve))], () => (data ? { data } : null), () => repaints++);
    if (newer) snap.claimPaint();
    data = change(data);
    land();
    await new Promise((resolve) => setTimeout(resolve, 1));
    return repaints;
  };
  assert.equal(await after(() => ({ id: 44, sets: [1, 2] })), 1);
  assert.equal(await after((same) => ({ ...same })), 0);
  assert.equal(await after(() => null), 0, "a write from here emptied it");
  assert.equal(await after(() => ({ id: 44, sets: [1, 2] }), true), 0);
});

test("an unopened card's instant repaint stands only while its preview does", () => {
  const { CairnSessionSnapshot: snap } = loadClientModule(["html-utils", "session-snapshot-client"]);
  const map = new Map([[`today:session:${DATE}`, null], [`today:session-preview:${DATE}`, plain(PREVIEW)]]);
  const peek = (key) => (map.has(key) ? { data: map.get(key) } : null);
  const store = storage();
  snap.save(store, DATE, "<p>1 x 6-8</p>", peek);
  assert.equal(snap.load(store, DATE, peek), "<p>1 x 6-8</p>");
  map.set(`today:session-preview:${DATE}`, { ...PREVIEW, items: [] });
  assert.equal(snap.load(store, DATE, peek), null);
});

test("a day picked with no signal in a recovery week opens at that week's dose, without the plan row's push", async () => {
  const { card, context } = phone({ online: false });
  const row = { exercise: "Row", kind: "strength", mode: "reps", sets: 2, rep_low: 8, rep_high: 10, target_weight: 70, target_seconds: null, note: "Chin tucked.", eased: "recovery" };
  const pushy = "10 on every set — add the small step.";
  context.state.plan = [PLAN[0], { ...PLAN[1], items: [{ ...PLAN[1].items[0], note: pushy, brain_change_reason: pushy, brain_change_summary: pushy, brain_decision_id: 5 }] }];
  context.state.day = 2;
  context.state.dayPicked = true;
  assert.equal(await card.draw(null, true), null, "no kept read, nothing to ease it with");
  context.swrSet(`today:session-preview:${DATE}`, { ...PREVIEW, eased_days: [{ day_number: 2, items: [row] }] });
  const session = await card.draw(null, true);
  const [item] = session.daily_session.items;
  assert.deepEqual([item.sets, item.target_weight, item.note, item.brain_change_reason, item.brain_change_summary, item.brain_decision_id], [2, 70, "Chin tucked.", null, null, null]);
  assert.equal(session.daily_session.source, "manual_plan");
  assert.equal(session.daily_session.title, "Pull");
  assert.equal(session.daily_session.eased_line, PREVIEW.eased_line);
});
