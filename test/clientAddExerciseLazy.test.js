// "+ Add exercise" (today-compatibility-bridges.ts armAddExercise): the form opens inside the
// tap, and its code (the lazy "add-exercise" bundle) takes over whenever it lands.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHost, flush, loadClientModule } from "./_dom.mjs";

const FORM = `<div class="addex"><button id="addExBtn">+ Add exercise</button><div id="addExForm" hidden><input id="addExInput"><button id="addExGo">Add</button><button id="addExCancel">Cancel</button></div></div>`;

function setup(withBundle) {
  const calls = [];
  const toasts = [];
  const win = loadClientModule(["today-compatibility-bridges"], {
    globals: {
      withBundle,
      CairnTodayAddExerciseController: {
        async setupAddExercise(deps, opened) {
          calls.push(["setup", opened]);
          for (const id of ["addExGo", "addExCancel"]) deps.root.querySelector(`#${id}`).addEventListener("click", () => calls.push([id]));
        },
      },
    },
  });
  const root = createHost(win.document, { html: FORM });
  const add = { root, state: { logDate: "2026-12-22" }, toast: (m) => toasts.push(m) };
  const nothing = () => ({});
  const bridge = win.CairnTodayCompatibilityBridges.create({
    api: async () => ({}),
    dependencies: () => ({ addExercise: () => add, brief: nothing, session: nothing, sessionSuggest: nothing, progression: nothing, sideLoaders: nothing }),
  });
  return { win, root, calls, toasts, bridge, $: (id) => root.querySelector(`#${id}`) };
}

test("a warm tap opens the form and hands it over in the same tap; nothing loads before one", async () => {
  let asked = 0;
  const t = setup((name, fn) => {
    assert.equal(name, "add-exercise");
    asked++;
    return fn();
  });
  await t.bridge.setupAddExercise();
  assert.equal(asked, 0);
  void t.$("addExBtn").click();
  assert.equal(t.$("addExForm").hidden, false);
  assert.equal(t.$("addExBtn").hidden, true);
  assert.deepEqual(t.calls, [["setup", true]]);
});

test("cold: the form is open at once, and an Add tapped before the code is in is carried out", async () => {
  let land;
  const t = setup((_name, fn) => new Promise((resolve) => (land = () => resolve(fn()))));
  await t.bridge.setupAddExercise();
  void t.$("addExBtn").click();
  assert.equal(t.$("addExForm").hidden, false);
  await t.$("addExGo").click();
  assert.deepEqual(t.calls, []);
  land();
  await flush();
  assert.deepEqual(t.calls, [["setup", true], ["addExGo"]]);
});

test("a failed load closes the form, says so, and the button works again", async () => {
  let fail = true;
  const t = setup((_name, fn) => (fail ? Promise.reject(new Error("offline")) : fn()));
  await t.bridge.setupAddExercise();
  void t.$("addExBtn").click();
  await flush();
  assert.equal(t.$("addExForm").hidden, true);
  assert.equal(t.$("addExBtn").hidden, false);
  assert.equal(t.toasts.length, 1);
  fail = false;
  void t.$("addExBtn").click();
  assert.deepEqual(t.calls, [["setup", true]]);
});
