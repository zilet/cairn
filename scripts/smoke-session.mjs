// The Session under the conditions a gym puts it through, in a real browser: no signal, a
// day recomposed meanwhile, double taps, two devices, a repaint mid-typing, and an open
// that must leave no trace. Workflows for scripts/smoke-browser.mjs; `h` is its toolbox.
import { spawnSync } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { root } from "./smoke-server.mjs";

const SESSION = "/app/today/session";
const EXTRA = "Smoke Carry-Over Row";

const q = (value) => JSON.stringify(value);
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// What a finger does, run in the page.
const PAGE = `(() => {
  const cards = () => [...document.querySelectorAll(".sess-dest .ex[data-card]")];
  const card = (name) => cards().find((el) => el.dataset.card.toLowerCase() === String(name).toLowerCase());
  const type = (input, value) => { input.value = String(value); input.dispatchEvent(new Event("input", { bubbles: true })); };
  const tap = (el) => {
    for (const kind of ["pointerdown", "mousedown", "pointerup", "mouseup"]) el.dispatchEvent(new (kind.startsWith("p") ? PointerEvent : MouseEvent)(kind, { bubbles: true, cancelable: true }));
    el.click();
  };
  window.__sess = {
    card, cards, type, tap,
    lifts: () => cards().filter((el) => el.querySelector(".logrow .in-r")).map((el) => el.dataset.card),
    shown: () => cards().map((el) => [el.dataset.card, el.querySelector("[data-prog]")?.textContent.trim() ?? "", el.querySelectorAll("[data-logged] .chip").length]),
    chips: (name) => card(name)?.querySelectorAll("[data-logged] .chip").length ?? -1,
    // A tap draws its set before the write is even queued; only the server's id says it landed.
    saved: (name) => [...(card(name)?.querySelectorAll("[data-logged] .chip [data-del]") ?? [])].filter((el) => el.dataset.del).length,
    log: (name, weight, reps, times = 1) => {
      const el = card(name);
      const w = el.querySelector(".logrow .in-w");
      if (w && weight != null) type(w, weight);
      type(el.querySelector(".logrow .in-r"), reps);
      for (let i = 0; i < times; i++) tap(el.querySelector(".logbtn"));
    },
    skip: (name) => { for (let i = 0; i < 2; i++) card(name)?.querySelector(".ex-skip")?.click(); },
    add: (name, times = 1) => {
      document.querySelector("#addExBtn").click();
      type(document.querySelector("#addExInput"), name);
      for (let i = 0; i < times; i++) document.querySelector("#addExGo").click();
    },
    queue: () => (window.CairnOutbox?.list() || []).map((i) => [i.kind, i.state]),
    toasts: () => [...document.querySelectorAll(".toast, #toast")].map((el) => el.textContent.trim()).filter(Boolean),
  };
  return true;
})()`;

/**
 * The phone's own way to the server, which can be cut. DevTools' "offline" belongs to a
 * document: a page being replaced is let back online for a moment and sends what it holds.
 */
async function openLink(serverBase) {
  const { hostname, port } = new URL(serverBase);
  const sockets = new Set();
  let cut = false;
  const gate = net.createServer((phone) => {
    if (cut) return phone.destroy();
    const server = net.connect(Number(port), hostname);
    for (const [socket, other] of [[phone, server], [server, phone]]) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => (sockets.delete(socket), other.destroy()));
      socket.pipe(other);
    }
  });
  await new Promise((resolve, reject) => gate.once("error", reject).listen(0, "127.0.0.1", resolve));
  const drop = () => sockets.forEach((socket) => socket.destroy());
  return {
    base: `http://127.0.0.1:${gate.address().port}`,
    cut: (on) => ((cut = on), on && drop()),
    close: () => (gate.close(), drop()),
  };
}

export function sessionWorkflows(h) {
  const { ok, sleep, evaluate, waitForCondition, navigateAndHydrate, apiJson, apiJsonUntil, collectFailures } = h;
  const date = localToday();

  const wait = (cdp, label, expr, ms) => waitForCondition(cdp, label, `(() => { const v = (${expr}); return { ok: v === true, v, shown: window.__sess?.shown(), queue: window.__sess?.queue(), said: window.__sess?.toasts() }; })()`, ms);
  const offline = async (cdp, link, on) => {
    if (!on) link.cut(false);
    await cdp.command("Network.emulateNetworkConditions", { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    if (on) link.cut(true);
  };

  /** Today is a lifting day of a known plan; `recovery` runs a recovery week over it. */
  async function ready(server, recovery) {
    const { base } = server;
    await apiJson(base, "/profile", { method: "PUT", body: q({ strength_schedule: { days: [0, 1, 2, 3, 4, 5, 6].map((dow) => ({ dow })) } }) });
    if (recovery) {
      const code = `const r = await import(${q(path.join(root, "dist/repo/recovery-cycles.js"))});
        const c = r.scheduleRecoveryCycle({ effective_on: ${q(date)}, reason: "asked for" });
        if (r.activateRecoveryCycle(c.id)?.effective_status !== "active") throw new Error("not active"); process.exit(0);`;
      const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
        cwd: root,
        env: { ...process.env, DATA_DIR: server.dir, DB_PATH: path.join(server.dir, "cairn-smoke.db") },
        encoding: "utf8",
      });
      ok(run.status === 0, "a recovery week is running", run.stderr);
    }
    const preview = await apiJsonUntil(base, `/daily-session/preview?date=${date}`, (p) => !!p?.items?.length && (!recovery || !!p.eased_line));
    ok(preview?.items?.length > 2 && !!preview.eased_line === recovery, `today's card is ${recovery ? "eased by the recovery week" : "an ordinary one"}`, q(preview));
    return preview;
  }

  async function open(cdp, base, where = SESSION, tab = "session") {
    await navigateAndHydrate(cdp, base, where, tab);
    await evaluate(cdp, PAGE);
    if (tab === "session") await wait(cdp, "the Session draws its lifts", "window.__sess.lifts().length > 1");
  }

  const read = async (base) => ({
    session: await apiJson(base, `/sessions?date=${date}`),
    daily: await apiJson(base, `/daily-session?date=${date}`),
  });
  // An assisted lift keeps its load as a negative number: the size is what was typed.
  const setsOf = (session) => (session?.sets || []).map((s) => `${s.exercise} ${Math.abs(s.weight)}x${s.reps}`).sort();
  const dose = (items) => (items || []).map((i) => [i.exercise, i.sets, i.rep_low ?? null, i.rep_high ?? null, i.target_weight ?? null]);
  const same = (a, b) => q(a) === q(b);

  /** a / b: a whole session with no signal, the page reloaded in the middle of it. */
  async function offlineSession(cdp, server, { recovery, recompose }) {
    const { base, link } = server; // `base` is the server itself, `link.base` the phone's way to it
    const preview = await ready(server, recovery);
    await open(cdp, link.base);
    const [one, two, three] = await evaluate(cdp, "window.__sess.lifts()");
    ok(!!three, "the card has three rep lifts", q([one, two, three]));
    await wait(cdp, "the app is kept on the phone", "!!navigator.serviceWorker.controller"); // else a reload has nothing to open
    await offline(cdp, link, true);
    await evaluate(cdp, `window.__sess.log(${q(one)}, 41, 7)`);
    await wait(cdp, "the first set stays on its card", `window.__sess.chips(${q(one)}) === 1`);
    await sleep(500); // the row re-arms after a tap
    await evaluate(cdp, `window.__sess.log(${q(one)}, 41, 6)`);
    await evaluate(cdp, `window.__sess.log(${q(two)}, 42, 9)`);
    await evaluate(cdp, `window.__sess.skip(${q(three)})`);
    await wait(cdp, "the skipped lift leaves", `!window.__sess.card(${q(three)})`);
    await evaluate(cdp, `window.__sess.add(${q(EXTRA)})`);
    await wait(cdp, "a lift is added with no signal", `!!window.__sess.card(${q(EXTRA)})`);
    await evaluate(cdp, `window.__sess.log(${q(EXTRA)}, 43, 5)`);
    await wait(cdp, "all four sets are held", `window.__sess.queue().filter((i) => i[0] === "set").length === 4`);
    const finish = `(() => { const b = document.querySelector("#finishBtn"); if (!b) return "none"; b.click(); if (b.dataset.confirmPartial) b.click(); return "tapped"; })()`;
    ok((await evaluate(cdp, finish)) === "tapped", "Finish is there with no signal");
    await wait(cdp, "the finish is held too", `window.__sess.queue().some((i) => i[0] === "finish")`);
    const before = await evaluate(cdp, "window.__sess.shown()");

    await open(cdp, link.base);
    await wait(cdp, "a reload with no signal shows every set again", `[${q(one)}, ${q(two)}].map(window.__sess.chips).join() === "2,1"`);
    ok(await evaluate(cdp, `!window.__sess.card(${q(three)})`), "and the skipped lift stays skipped");
    ok((await read(base)).session == null, "nothing reached the server yet", q(before));

    if (recompose) await recompose(base);
    await offline(cdp, link, false);
    await wait(cdp, "the queue goes out by itself", "window.__sess.queue().length === 0");
    const { session, daily } = await read(base);
    ok(same(setsOf(session), [`${one} 41x6`, `${one} 41x7`, `${two} 42x9`, `${EXTRA} 43x5`].sort()), "exactly those sets, once each", q(setsOf(session)));
    ok(session.skips?.length === 1, "one skip", q(session.skips));
    ok(!!session.finished_at, "the session is finished", q(session.finished_at));
    const lifted = dose(daily?.items ?? session.daily_session?.items).slice(0, preview.items.length);
    ok(same(lifted, dose(preview.items)), "the doses are the ones that were on the card", `${q(lifted)} vs ${q(dose(preview.items))}`);
    const recent = (await apiJson(base, "/sessions?limit=20")) || [];
    ok(!Array.isArray(recent) || recent.filter((s) => s.date === date).length <= 1, "one session today");
    await open(cdp, link.base, "/app/today", "today");
    ok((await evaluate(cdp, "window.CairnOutbox.reviewItems().length")) === 0, "nothing is left asking for attention");
  }

  /** The day is recomposed on the server while the phone is away: today's plan day has other numbers and one lift more. */
  async function recomposeDay(base) {
    const preview = await apiJson(base, `/daily-session/preview?date=${date}`);
    const day = (await apiJson(base, "/plan")).find((d) => Number(d.id) === Number(preview.plan_day_id));
    const items = day.items.map((i) => ({ ...i, sets: 5, target_weight: i.target_weight ? i.target_weight + 25 : i.target_weight }));
    items.unshift({ exercise: "Smoke Hack Squat", sets: 3, rep_low: 5, rep_high: 8, target_weight: 90 });
    await apiJson(base, `/plan/${day.day_number}`, { method: "PUT", body: q({ name: day.name, focus: day.focus, items }) });
    const after = await apiJson(base, `/daily-session/preview?date=${date}`);
    ok(!same(dose(after.items), dose(preview.items)), "the server's card differs now", q(dose(after.items)));
  }

  /** c: every button that writes, tapped twice as fast as a finger can. */
  async function doubleTaps(cdp, server, { recovery }) {
    const { base } = server;
    const preview = await ready(server, recovery);
    await open(cdp, base, "/app/today", "today");
    const start = `document.querySelector('[data-redirect="start-session"], #sessLaunch')`;
    await wait(cdp, "Today offers the session", `!!${start}`);
    await evaluate(cdp, `(() => { const b = ${start}; b.click(); b.click(); return true; })()`);
    await wait(cdp, "Start opens the Session once", "window.__sess.lifts().length > 1");
    const [one] = await evaluate(cdp, "window.__sess.lifts()");
    await evaluate(cdp, `window.__sess.log(${q(one)}, 41, 7, 2)`);
    await evaluate(cdp, `window.__sess.add(${q(EXTRA)}, 2)`);
    await wait(cdp, "two taps on Add make one card", `window.__sess.cards().filter((el) => el.dataset.card === ${q(EXTRA)}).length === 1`);
    await evaluate(cdp, `window.__sess.log(${q(EXTRA)}, 43, 5, 2)`);
    await wait(cdp, "two taps on Log make one set each", `window.__sess.queue().length === 0 && window.__sess.chips(${q(one)}) === 1 && window.__sess.chips(${q(EXTRA)}) === 1 && window.__sess.saved(${q(one)}) === 1 && window.__sess.saved(${q(EXTRA)}) === 1`);
    let { session, daily } = await read(base);
    ok(same(setsOf(session), [`${one} 41x7`, `${EXTRA} 43x5`].sort()), "one set each on the server", q(setsOf(session)));
    ok(same(dose(daily.items).slice(0, preview.items.length), dose(preview.items)), "the composed doses stand", q(dose(daily.items)));
    await evaluate(cdp, `(() => { const b = document.querySelector("#finishBtn"); b.click(); b.click(); b.click(); return true; })()`);
    session = await apiJsonUntil(base, `/sessions?date=${date}`, (s) => !!s?.finished_at);
    ok(!!session?.finished_at && setsOf(session).length === 2, "Finish tapped again finishes once", q(session));
  }

  /** d: two devices on one day. */
  async function twoDevices(cdp, server, { recovery, newDevice }) {
    const { base } = server;
    const preview = await ready(server, recovery);
    const other = await newDevice();
    await Promise.all([open(cdp, base), open(other, base)]);
    const [one, two] = await evaluate(cdp, "window.__sess.lifts()");
    await evaluate(cdp, `window.__sess.log(${q(one)}, 41, 7)`);
    await apiJsonUntil(base, `/sessions?date=${date}`, (s) => s?.sets?.length === 1);
    await evaluate(other, `window.__sess.log(${q(one)}, 41, 6)`);
    await evaluate(other, `window.__sess.log(${q(two)}, 42, 9)`);
    await apiJsonUntil(base, `/sessions?date=${date}`, (s) => s?.sets?.length === 3);
    await evaluate(cdp, `window.__sess.log(${q(two)}, 42, 8)`);
    const session = await apiJsonUntil(base, `/sessions?date=${date}`, (s) => s?.sets?.length === 4);
    ok(same(setsOf(session), [`${one} 41x6`, `${one} 41x7`, `${two} 42x8`, `${two} 42x9`]), "both devices' sets, once each", q(setsOf(session)));
    const { daily } = await read(base);
    ok(same(dose(daily.items), dose(preview.items)), "one session, at the card's doses", q(dose(daily.items)));
    for (const page of [cdp, other]) {
      await open(page, base);
      await wait(page, "each device shows all four", `window.__sess.chips(${q(one)}) === 2 && window.__sess.chips(${q(two)}) === 2`);
      ok((await evaluate(page, "window.CairnOutbox.reviewItems().length + window.__sess.queue().length")) === 0, "nothing is stuck on it");
    }
  }

  /** e, f: opening writes nothing; a repaint under a half-typed weight leaves it alone. */
  async function openTypeLeave(cdp, server, { recovery }) {
    const { base } = server;
    await ready(server, recovery);
    await open(cdp, base);
    const [one] = await evaluate(cdp, "window.__sess.lifts()");
    ok(await evaluate(cdp, `(() => { const i = window.__sess.card(${q(one)}).querySelector(".in-w"); i.focus(); i.value = ""; window.__sess.type(i, "13"); return document.activeElement === i; })()`), "a weight is half typed");
    const kept = `(() => { const i = document.activeElement; return i?.matches?.(".in-w") && i.value === "13" && i.closest(".ex")?.dataset.card === ${q(one)}; })()`;
    for (const [what, how] of [
      ["a new day read", `(state.brief = null, renderSession({ soft: true }))`],
      ["a sync that refreshed the day", "(swrInvalidate('today:'), swrInvalidate('plan'), renderSession())"],
      ["the app coming back", "(document.dispatchEvent(new Event('visibilitychange')), window.dispatchEvent(new Event('focus')), window.dispatchEvent(new Event('online')), true)"],
    ]) {
      await apiJson(base, "/checkins", { method: "POST", body: q({ date, energy: 4 }) }); // the server's day moves too
      await evaluate(cdp, `(${how}, true)`);
      await h.settle(cdp);
      ok(await evaluate(cdp, kept), `${what} leaves the weight and the cursor`, q(await evaluate(cdp, "[document.activeElement?.className, document.activeElement?.value]")));
    }
    const { session, daily } = await read(base);
    ok(session == null && daily == null, "opening and typing created nothing", q({ session, daily }));
    await evaluate(cdp, `(document.activeElement.blur(), document.querySelector('.tabbar .tab[data-tab="today"]').click(), true)`);
    await wait(cdp, "back on Today", `window.state.tab === "today"`);
    await h.settle(cdp);
    const after = await read(base);
    ok(after.session == null && after.daily == null, "leaving created nothing", q(after));
    ok((await evaluate(cdp, "window.CairnOutbox.count()")) === 0, "nothing waits to be sent");
  }

  /** g: the first frame after a set, before any read has answered. */
  async function instantFrame(cdp, server, { recovery }) {
    const { base } = server;
    await ready(server, recovery);
    await open(cdp, base, "/app/today", "today");
    await open(cdp, base);
    const [one] = await evaluate(cdp, "window.__sess.lifts()");
    await evaluate(cdp, `window.__sess.log(${q(one)}, 41, 7)`);
    await wait(cdp, "the set is saved", `window.__sess.queue().length === 0 && window.__sess.chips(${q(one)}) === 1`);
    await h.settle(cdp);
    await evaluate(cdp, `document.querySelector('.tabbar .tab[data-tab="today"]').click()`);
    await wait(cdp, "Today is drawn", `window.state.tab === "today" && !!document.querySelector('#view [data-redirect="start-session"], #view #sessLaunch')`);
    await h.settle(cdp);
    // Reopened on a slow line: what is on screen before the reads land is the saved frame.
    await cdp.command("Network.emulateNetworkConditions", { offline: false, latency: 600, downloadThroughput: -1, uploadThroughput: -1 });
    // Tapped the moment it can be: before any read has answered.
    const nav = await cdp.command("Page.navigate", { url: `${base}/app/today` });
    ok(!nav.errorText, "Today reopens on a slow line", nav.errorText);
    const button = `document.querySelector('#view [data-redirect="start-session"], #view #sessLaunch')`;
    await wait(cdp, "a button is on screen", `!!${button}`);
    const words = await evaluate(cdp, `(() => { const b = ${button}; const words = b.textContent.trim(); b.click(); return words; })()`);
    ok(/^Continue/.test(words), "the first button on screen continues the session, never starts it", words);
    await evaluate(cdp, PAGE);
    await wait(cdp, "that first tap opens the Session with the set on it", `window.state.tab === "session" && window.__sess.chips(${q(one)}) === 1`);
    await cdp.command("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await h.settle(cdp);
    const { session } = await read(base);
    ok(same(setsOf(session), [`${one} 41x7`]), "one set, still", q(setsOf(session)));
  }

  // Every smoke run plays each scenario once, the two weeks shared out between them;
  // SMOKE_SESSION_WEEKS=both plays all of them in both.
  const both = process.env.SMOKE_SESSION_WEEKS === "both";
  /** A set the server saved while its answer never reached the page, which is then reloaded. */
  async function heldAnswer(cdp, server, { recovery }) {
    const { base } = server;
    await ready(server, recovery);
    await open(cdp, base);
    const [one, two] = await evaluate(cdp, "window.__sess.lifts()");
    const count = (n) => apiJsonUntil(base, `/sessions?date=${date}`, (s) => s?.sets?.length === n);
    await evaluate(cdp, `window.__sess.log(${q(one)}, 41, 7)`);
    await wait(cdp, "the first set is saved", "window.__sess.queue().length === 0");
    await sleep(500);
    await cdp.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/sets", requestStage: "Response" }] });
    await evaluate(cdp, `window.__sess.log(${q(one)}, 41, 7)`); // the same numbers again, on purpose
    await count(2);
    ok(same(await evaluate(cdp, "window.__sess.queue()"), [["set", "sending"]]), "the server has it, the page does not know");
    await open(cdp, base);
    await wait(cdp, "both sets are drawn, neither twice", `window.__sess.chips(${q(one)}) === 2 && window.__sess.queue().length === 0`, 5000);
    // Its × is the real one, and the answer arriving late does not bring the set back.
    await evaluate(cdp, `(window.__sess.card(${q(one)}).querySelectorAll("[data-del]")[1].click(), true)`);
    await count(1);
    await cdp.command("Fetch.disable");
    await h.settle(cdp);
    ok((await evaluate(cdp, `window.__sess.chips(${q(one)})`)) === 1, "a removed set stays removed");

    // A set the server never got before its page went: sent by the next page at once.
    await cdp.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/sets", requestStage: "Request" }] });
    await evaluate(cdp, `window.__sess.log(${q(two)}, 42, 9)`);
    await wait(cdp, "it is on its way", `window.__sess.queue().join() === "set,sending"`);
    await open(cdp, base);
    await wait(cdp, "the next page draws it once", `window.__sess.chips(${q(two)}) === 1`);
    await cdp.command("Fetch.disable");
    await wait(cdp, "and sends it at once", `window.__sess.queue().length === 0 && window.__sess.chips(${q(two)}) === 1`, 5000);
    ok(same(setsOf(await count(2)), [`${one} 41x7`, `${two} 42x9`].sort()), "each set once on the server");
  }

  const away = /ERR_(INTERNET_DISCONNECTED|EMPTY_RESPONSE|SOCKET_NOT_CONNECTED|CONNECTION_(RESET|CLOSED|REFUSED))/;
  // A record buzzes the phone. These taps are scripted clicks, never a user gesture, so Chrome
  // refuses the buzz and logs it whenever the set is confirmed before the scenario ends.
  const scriptedBuzz = /Blocked call to navigator\.vibrate because user hasn't tapped/;
  // A request refused while the page is offline is the point of the test, not a failure.
  const guarded = (run, allow = /$^/) => async (cdp, base, extra) => {
    const link = allow === away ? await openLink(base) : null;
    const { failures, off } = collectFailures(cdp, link?.base ?? base);
    try {
      await run(cdp, { ...extra.server, link }, extra);
      const real = failures.filter((f) => !allow.test(f) && !scriptedBuzz.test(f));
      ok(real.length === 0, "no browser runtime/load errors", real.join("\n"));
    } finally {
      off();
      link?.close();
    }
  };
  const scenarios = [
    ["offline", false, (cdp, server, x) => offlineSession(cdp, server, x), away],
    ["offline and recomposed", true, (cdp, server, x) => offlineSession(cdp, server, { ...x, recompose: recomposeDay }), away],
    ["answer held", false, heldAnswer, /ERR_ABORTED/],
    ["double taps", true, doubleTaps],
    ["on two devices", false, twoDevices],
    ["opened and left", true, openTypeLeave],
    ["instant frame", false, instantFrame],
  ];
  return scenarios.flatMap(([name, usual, run, allow]) =>
    (both ? [true, false] : [usual]).map((recovery) => ({
      name: `Session ${name}, ${recovery ? "recovery" : "ordinary"} week`,
      server: "own",
      run: guarded((cdp, server, extra) => run(cdp, server, { recovery, newDevice: extra.newDevice }), allow),
    }))
  );
}
