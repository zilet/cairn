// "Plan something ›" (src/client/plan-ahead-client.ts): the one door to the future. Every
// path ends in Ask with an UNSENT sentence, its first gap selected; with no coach connected
// a trip goes to the timeline's own form and the rows that need chat are left out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHost, flush, loadClientModule, renderHtml } from "./_dom.mjs";

function load({ usable = 1, known = true } = {}) {
  const sent = [];
  const sheets = [];
  const model = { providers: [{}], usable: Array(usable).fill({}) };
  const win = loadClientModule(["html-utils", "date-utils", "format-utils", "ui-format", "plan-ahead-client"], {
    globals: {
      Intl,
      localISO: () => "2027-01-12",
      state: { tab: "horizon", meSeg: "" },
      setTimeout,
      activateTab: (tab) => {
        win.state.tab = tab;
        sent.push(["tab", tab]);
      },
      gotoChatWith: (text, opts) => sent.push(["chat", text, opts?.gap === true]),
      CairnCoachLink: { peek: () => (known ? model : null), read: () => new Promise(() => {}) },
      CairnUiSheet: {
        open: (opts) => {
          const sheet = createHost(win.document);
          sheet.innerHTML = opts.html;
          const handle = { sheet, close: (o) => sent.push(["close", o?.instant === true]) };
          sheets.push({ sheet, opts });
          return handle;
        },
      },
    },
  });
  win.view = createHost(win.document);
  return { win, sent, sheets };
}

test("the sheet's four rows each start a sentence in Ask, with a gap to fill, and send nothing", async () => {
  const { win, sent, sheets } = load();
  await win.CairnPlanAhead.openSheet();
  const rows = sheets[0].sheet.querySelectorAll("button[data-plan-row]");
  assert.deepEqual(
    rows.map((r) => r.querySelector(".plansheet-t").textContent),
    ["A trip", "A ride, ski day or other session", "Move a session", "A race"]
  );
  for (const row of rows) await row.click();
  assert.deepEqual(
    sent.filter((s) => s[0] === "chat").map((s) => [s[1], s[2]]),
    [
      ["I'm away from … to …", true],
      ["On … I'm planning a …", true],
      ["Move … to …", true],
      ["I've entered a race: … on …", true],
    ]
  );
  assert.equal(sheets[0].opts.labelledBy, "planSheetTitle");
});

test("no coach connected: only the trip, and it opens the timeline's form on a trip", async () => {
  const { win, sent, sheets } = load({ usable: 0 });
  win.view.innerHTML = `<details class="you-add"><select id="lKind"><option value="injury"></option><option value="trip"></option></select><input id="lTitle"><input id="lStart"></details>`;
  await win.CairnPlanAhead.openSheet();
  const rows = sheets[0].sheet.querySelectorAll("[data-plan-row]");
  assert.deepEqual(
    rows.map((r) => r.getAttribute("data-plan-row")),
    ["trip"]
  );
  await rows[0].click();
  await flush();
  assert.deepEqual(sent.at(-1), ["tab", "me"]);
  assert.equal(win.state.meSeg, "life");
  assert.equal(win.view.querySelector("#lKind").value, "trip");
  assert.equal(
    sent.some((s) => s[0] === "chat"),
    false
  );
});

test("a day ahead says its own date; not knowing about the coach (offline) counts as connected", async () => {
  const { win, sent } = load({ known: false });
  assert.equal(win.CairnPlanAhead.dayPrompt("2027-01-16"), "On Saturday, Jan 16, …");
  await win.CairnPlanAhead.planDay("2027-01-16");
  assert.deepEqual(sent, [["chat", "On Saturday, Jan 16, …", true]]);
  assert.equal(
    renderHtml(win.CairnPlanAhead.sheetHtml(true), { document: win.document }).querySelectorAll("li").length,
    4
  );
});
