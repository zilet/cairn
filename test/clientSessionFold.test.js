// Session: a finished lift folds to one line, and the page opens at the lift in progress
// (today-session-fold-client.ts). A small layout stands in for the browser's: an open card is
// 300px tall, a folded one 50, in page order under a 100px header.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDocument, createHost, loadClientModule } from "./_dom.mjs";

const OPEN = 300;
const FOLDED = 50;
const HEADER = 100;

const chip = (text, i) =>
  `<span class="chip" data-set="${i}"><span class="chip-n">#${i}</span>${text} <span>@2</span><button class="chip-x">×</button></span>`;
const card = ({ name, sets = [], goal = 2, group = "" }) => {
  const done = sets.length >= goal;
  return `<div class="ex${done ? " ex-complete" : ""}${group ? " ex-in-group" : ""}" data-card="${name}"${group ? ` data-group="${group}"` : ""}>
    <div class="ex-top"><button class="ex-name">${name}</button></div>
    <div class="ex-meta"><span class="ex-prog" data-prog>${sets.length} / ${goal} sets</span></div>
    <span data-logged>${sets.map(chip).join("")}</span>
    <div class="logrow"><input class="in-r"><button class="logbtn">Log</button></div></div>`;
};

function session(cards, { outbox = [], extra = "" } = {}) {
  const document = createDocument();
  const host = createHost(document, {
    html: `<div class="sess-dest"><div class="sess-topbar"></div><div class="plansurface">${cards.map(card).join("")}</div>${extra}</div>`,
  });
  const scrolls = [];
  const page = { y: 0, max: 5000 };
  const win = loadClientModule(["today-session-fold-client"], {
    document,
    globals: {
      state: { logDate: "2026-10-05" },
      CairnOutbox: { list: () => outbox },
      reducedMotion: () => true,
      requestAnimationFrame: () => 0,
      innerHeight: 800,
    },
  });
  Object.defineProperty(win, "scrollY", { configurable: true, get: () => page.y });
  win.scrollTo = ({ top }) => {
    page.y = Math.max(0, Math.min(page.max, top));
    scrolls.push(page.y);
  };
  const cardEls = () => host.querySelectorAll(".ex[data-card]");
  const boxOf = (el) => {
    let top = HEADER - page.y;
    for (const other of cardEls()) {
      const height = other.classList.contains("ex-folded") ? FOLDED : OPEN;
      if (other === el || other.contains(el)) return { top, height, bottom: top + height };
      top += height;
    }
    return { top: 0, height: HEADER, bottom: 0 };
  };
  const place = (el) => {
    el.getBoundingClientRect = () => boxOf(el);
    Object.defineProperty(el, "offsetHeight", { configurable: true, get: () => boxOf(el).height });
  };
  for (const el of cardEls()) {
    place(el);
    place(el.querySelector(".logbtn"));
  }
  const fold = win.CairnTodaySessionFold;
  const get = (name) => cardEls().find((el) => el.dataset.card === name);
  const log = (name) => {
    const el = get(name);
    const wrap = el.querySelector("[data-logged]");
    const n = wrap.querySelectorAll(".chip").length + 1;
    wrap.insertAdjacentHTML("beforeend", chip("45 × 10", n));
    const goal = Number(el.querySelector("[data-prog]").textContent.split("/")[1].match(/\d+/)[0]);
    el.classList.toggle("ex-complete", n >= goal);
    fold.refresh(el);
    fold.movedOn(el);
  };
  const folded = () => [...cardEls().filter((el) => el.classList.contains("ex-folded")).map((el) => el.dataset.card)];
  return { host, fold, get, log, folded, page, scrolls, outbox };
}

const two = ["45 × 10", "45 × 10"];

test("a finished lift opens folded, as one line; a tap opens the whole card and folds it again", async () => {
  const s = session([{ name: "Incline Dumbbell Press", sets: two }, { name: "Row" }]);
  s.fold.settle(s.host, { fresh: true });
  assert.deepEqual(s.folded(), ["Incline Dumbbell Press"]);
  const row = s.get("Incline Dumbbell Press").querySelector("button.ex-fold");
  assert.equal(row.getAttribute("aria-expanded"), "false");
  assert.match(row.getAttribute("aria-label"), /^Incline Dumbbell Press, done, 2 sets/);
  assert.equal(row.querySelector(".ex-fold-sets").textContent, "45 × 10, 45 × 10");
  assert.equal(s.get("Row").querySelector(".ex-fold"), null, "an open lift has nothing to fold");
  assert.ok(s.get("Incline Dumbbell Press").querySelector(".logbtn"), "the log row is still there");

  await row.click();
  assert.deepEqual(s.folded(), []);
  assert.equal(row.getAttribute("aria-expanded"), "true");
  await row.click();
  assert.deepEqual(s.folded(), ["Incline Dumbbell Press"]);
});

test("a lift with more sets than planned folds the same way", () => {
  const s = session([{ name: "Press", sets: [...two, "45 × 8"] }, { name: "Row" }]);
  s.fold.settle(s.host, { fresh: true });
  assert.deepEqual(s.folded(), ["Press"]);
  assert.match(s.get("Press").querySelector(".ex-fold").getAttribute("aria-label"), /3 sets/);
});

test("a lift with a set the server refused stays open", () => {
  const item = { kind: "set", state: "needs_attention", session_date: "2026-10-05", body: { exercise: "press" } };
  const s = session([{ name: "Press", sets: two }, { name: "Row", sets: two }, { name: "Curl" }], { outbox: [item] });
  s.fold.settle(s.host, { fresh: true });
  assert.deepEqual(s.folded(), ["Row"]);
});

test("the lift just finished stays open until a set lands on another lift", () => {
  const s = session([{ name: "Press" }, { name: "Row" }, { name: "Curl" }]);
  s.fold.settle(s.host, { fresh: true });
  s.log("Press");
  s.log("Press");
  s.log("Press"); // one more than planned, on the same open row
  assert.deepEqual(s.folded(), []);
  s.page.y = 400;
  s.log("Row");
  assert.deepEqual(s.folded(), ["Press"]);
});

test("the button under the thumb does not move when a card above it folds", () => {
  const s = session([{ name: "Press", sets: two }, { name: "Row" }]);
  s.fold.settle(s.host, { fresh: true });
  s.fold.unfold(s.get("Press")); // finished a moment ago, still open
  s.page.y = 300;
  const before = s.get("Row").getBoundingClientRect().top;
  s.log("Row");
  assert.deepEqual(s.folded(), ["Press"]);
  assert.equal(s.get("Row").getBoundingClientRect().top, before);
});

test("a fold the page cannot make up for in scroll waits", () => {
  const s = session([{ name: "Press", sets: two }, { name: "Row" }]);
  s.fold.settle(s.host, { fresh: true });
  s.fold.unfold(s.get("Press")); // finished a moment ago, still open
  s.page.y = 20;
  const before = s.get("Row").getBoundingClientRect().top;
  s.log("Row");
  assert.deepEqual(s.folded(), []);
  assert.equal(s.get("Row").getBoundingClientRect().top, before);
  s.page.y = 300;
  s.log("Row");
  assert.deepEqual(s.folded(), ["Press"]);
});

test("a pair folds together, once both lifts are done", () => {
  const s = session([
    { name: "Press", sets: two, group: "1" },
    { name: "Row", sets: ["45 × 10"], group: "1" },
    { name: "Curl", goal: 3 },
  ]);
  s.fold.settle(s.host, { fresh: true });
  assert.deepEqual(s.folded(), [], "the partner is still open");
  s.page.y = 700;
  s.log("Row");
  assert.deepEqual(s.folded(), []);
  s.log("Curl");
  assert.deepEqual(s.folded(), ["Press", "Row"]);
});

test("a pair whose group name holds a quote folds its caption with it", async () => {
  const s = session([
    { name: "Press", sets: two, group: "a&quot;]b" },
    { name: "Row", sets: two, group: "a&quot;]b" },
    { name: "Curl", goal: 3 },
  ]);
  const cap = s.host.ownerDocument.createElement("div");
  cap.className = "ex-group-cap";
  cap.dataset.group = s.get("Press").dataset.group;
  s.host.querySelector(".plansurface").prepend(cap);
  s.fold.settle(s.host, { fresh: true });
  assert.deepEqual(s.folded(), ["Press", "Row"]);
  assert.ok(cap.classList.contains("is-folded"));
});

test("a card the athlete opened stays open until a different lift is finished", async () => {
  const s = session([{ name: "Press", sets: two }, { name: "Row" }, { name: "Curl" }]);
  s.fold.settle(s.host, { fresh: true });
  await s.get("Press").querySelector(".ex-fold").click();
  s.page.y = 400;
  s.log("Row");
  assert.deepEqual(s.folded(), []);
  s.log("Row");
  assert.deepEqual(s.folded(), ["Press"]);
});

test("a set that comes off, or never landed, opens its card again", () => {
  const s = session([{ name: "Press", sets: two }, { name: "Row", sets: two }]);
  s.fold.settle(s.host, { fresh: true });
  const press = s.get("Press");
  press.querySelector(".chip").remove();
  press.classList.remove("ex-complete");
  s.fold.refresh(press);
  assert.deepEqual(s.folded(), ["Row"]);
  assert.equal(press.querySelector(".ex-fold"), null);
  s.fold.unfold(s.get("Row"));
  assert.deepEqual(s.folded(), []);
});

test("opening goes to the lift in progress once, and never again", () => {
  const s = session([{ name: "A", sets: ["45 × 10"], goal: 4 }, { name: "B" }, { name: "C", sets: ["45 × 10"] }]);
  s.get("C").classList.add("ex-now");
  s.fold.begin();
  s.fold.settle(s.host, { fresh: true });
  assert.equal(s.fold.openAtWork(s.host), true);
  assert.equal(s.scrolls.length, 1);
  assert.ok(s.get("C").getBoundingClientRect().top < 800 / 3, "in the top third");
  s.page.y = 40; // the athlete scrolls
  assert.equal(s.fold.openAtWork(s.host), false);
  s.log("C");
  s.log("C");
  assert.equal(s.page.y, 40);
});

test("nothing logged, or everything done: the page opens at the top", () => {
  for (const sets of [[], two]) {
    const s = session([{ name: "A", sets }, { name: "B", sets }]);
    s.page.y = 90;
    s.fold.begin();
    s.fold.settle(s.host, { fresh: true });
    s.fold.openAtWork(s.host);
    assert.equal(s.page.y, 0);
  }
});

test("a list drawn again after the finished card comes back folded; an ordinary repaint keeps an open card open", () => {
  const s = session([{ name: "A", sets: two }, { name: "B" }]);
  s.fold.begin();
  s.fold.settle(s.host, { fresh: false });
  assert.deepEqual(s.folded(), ["A"]);
  s.fold.unfold(s.get("A"));
  s.fold.settle(s.host, { fresh: false });
  assert.deepEqual(s.folded(), []);
});

test("a set in brings the header down to the title and the count", () => {
  const s = session([{ name: "A" }, { name: "B" }]);
  const root = s.host.querySelector(".sess-dest");
  s.fold.begin();
  s.fold.settle(s.host, { fresh: true });
  assert.equal(root.classList.contains("sess-begun"), false);
  s.log("A");
  assert.equal(root.classList.contains("sess-begun"), true);
});

test("the last-time line never quotes a set of the session on screen", () => {
  const deps = { lastSetLineText: (set) => `Last time: ${set.weight} × ${set.reps}`, escapeHtml: String, escapeAttr: () => "" };
  const line = (lastSet, cached = null) => {
    const win = loadClientModule(["html-utils", "today-session-repeat-client"], {
      globals: { state: { logDate: "2026-10-05" }, peekCached: () => (cached ? { data: cached } : null) },
    });
    return win.CairnTodaySessionRepeat.previousLineHtml("Press", lastSet, [], deps);
  };
  assert.match(line({ weight: 40, reps: 10, date: "2026-10-01" }), /40 × 10/);
  assert.doesNotMatch(line({ weight: 45, reps: 10, date: "2026-10-05" }), /45/);
  assert.doesNotMatch(line(null, { weight: 45, reps: 10, date: "2026-10-05" }), /45/);
  assert.match(line(null, { weight: 40, reps: 10, date: "2026-10-01" }), /40 × 10/);
});
