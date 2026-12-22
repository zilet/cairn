// Which card wears the filled Log (today-session-repeat-client.ts): the lift in progress,
// not the first one still open. Lifts are done in any order; nothing here blocks a card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDocument, createHost, loadClientModule } from "./_dom.mjs";

const chip = (set) =>
  typeof set === "number" ? `<span class="chip"><button data-del="${set}">x</button></span>` : `<span class="chip" data-seq="${set}"><button data-del="">x</button></span>`;
const card = ({ name, sets = [], done = false, group = null }) =>
  `<div class="ex${done ? " ex-complete" : ""}" data-card="${name}"${group ? ` data-group="${group}"` : ""}><span data-logged>${sets.map(chip).join("")}</span></div>`;

function current(cards) {
  const document = createDocument();
  const host = createHost(document, { html: `<div class="plansurface">${cards.map(card).join("")}</div>` });
  const win = loadClientModule(["today-session-repeat-client"], { document });
  win.CairnTodaySessionRepeat.syncNextPreviews(host);
  return host.querySelectorAll(".ex-now").map((el) => el.dataset.card);
}

test("before any set the first open lift is current; one card at a time", () => {
  assert.deepEqual([...current([{ name: "A" }, { name: "B" }])], ["A"]);
});

test("the lift being logged out of order is current, not the first undone one", () => {
  assert.deepEqual([...current([{ name: "A" }, { name: "B", sets: [7] }, { name: "C" }])], ["B"]);
  assert.deepEqual([...current([{ name: "A", sets: [4] }, { name: "B" }, { name: "C", sets: [5] }])], ["C"]);
});

test("a finished lift hands on to the next open one, wrapping back to one left behind", () => {
  assert.deepEqual([...current([{ name: "A" }, { name: "B", sets: [7], done: true }, { name: "C" }])], ["C"]);
  assert.deepEqual([...current([{ name: "A" }, { name: "B", sets: [7], done: true }])], ["A"]);
  assert.deepEqual([...current([{ name: "A", sets: [7], done: true }])], []);
});

test("sets still waiting to sync are newer than saved ones, in the order they were tapped", () => {
  assert.deepEqual([...current([{ name: "A", sets: [9] }, { name: "B", sets: ["1"] }])], ["B"]);
  assert.deepEqual([...current([{ name: "A", sets: ["3"] }, { name: "B", sets: ["1", "2"] }])], ["A"]);
});

test("a pair alternates to the partner with fewer sets in", () => {
  assert.deepEqual([...current([{ name: "A", sets: [1], group: "1" }, { name: "B", group: "1" }, { name: "C" }])], ["B"]);
  assert.deepEqual([...current([{ name: "A", sets: [1], group: "1" }, { name: "B", sets: [2], group: "1" }])], ["A"]);
});
