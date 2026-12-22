// The same walk as rememberedReads.test.js, over what a person SAYS rather than logs: what
// they train with, the runs they choose, whose protein number stands, their health in a
// note, what they leave out, and each Undo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db } from "./_seed.js";
import { serve, walkSaves, ZONE } from "./_rememberedWalk.js";
import { seedDemo } from "../dist/demoSeed.js";
import { removeFoodEntry } from "../dist/domain/nutrition/food-removal.js";
import { recordStatedRunWeek } from "../dist/domain/training/stated-input.js";
import { readTrackingActive, recordReads, recordedTables } from "../dist/readTracking.js";
import { deficitGuard, foodCareFacts } from "../dist/repo/food-care.js";
import { learnFoodCare } from "../dist/repo/food-care-learn.js";
import { careQuestions, markCareAsked } from "../dist/repo/food-care-ask.js";
import { learnFoodTaste } from "../dist/repo/food-taste.js";
import { addHealthDocument } from "../dist/repo/health.js";
import { addMemory, memoryForCoach } from "../dist/repo/memory.js";
import { addFoodNote, setNutritionTarget } from "../dist/repo/nutrition.js";
import { getStandingEnduranceSchedule, setProfile } from "../dist/repo/profile.js";
import { saveRungAnswers } from "../dist/repo/rung-refusals.js";
import { localDateISO, readsStillHold } from "../dist/repo/shared.js";
import { runWithTimeZone } from "../dist/tz.js";

const runWeek = (...dows) => ({ days: dows.map((dow, i) => ({ dow, kind: i ? "easy" : "long" })) });

test("after everything a person says about themselves, Today answers what a read from nothing answers", {
  timeout: 120_000,
}, async (t) => {
  if (!readTrackingActive()) return t.skip("this Node cannot say which tables a statement reads");
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-18T18:00:00Z") });
  seedDemo();
  const app = await serve(t);
  const undo = async (id) =>
    assert.equal(JSON.parse(await app.send("POST", `/brain/decisions/${id}/revert`, { reason: "asked" })).ok, true);
  const learn = (words, opts) => assert.ok(learnFoodCare(words, { own: "chat", ...opts }).length, `"${words}" was heard`);

  let cutId = null;
  let removalId = null;
  const saves = {
    "what they train with": () => app.send("PUT", "/program/equipment", { equipment: "only dumbbells and a bench" }),
    "all of it back": () => app.send("PUT", "/program/equipment", { equipment: "full gym" }),
    "their run days": () => app.send("PUT", "/profile", { endurance_schedule: runWeek(0, 2, 4, 5) }),
    "how long an easy run is": () => app.send("PUT", "/profile", { endurance_schedule: { easy_km: 6 } }),
    "fewer runs, by choice": () => {
      const before = getStandingEnduranceSchedule();
      setProfile({ endurance_schedule: runWeek(0, 3) });
      cutId = recordStatedRunWeek({ before, via: "chat" });
      assert.ok(cutId);
    },
    "that cut undone": () => undo(cutId),
    "a food taken off in chat": () => {
      const note = addFoodNote("lunch", "a bowl of chili", { meal: "lunch", kcal: 610, protein_g: 40 });
      removalId = removeFoodEntry(note.id, "delete the chili").decision_id;
    },
    "that food back": () => undo(removalId),
    "a target Cairn advised": (d) => setNutritionTarget({ target_kcal: 2300, source: "checkin", effective_date: d }),
    "a protein number of their own": () => {
      learn("Set my protein to 140 g a day.");
      assert.equal(foodCareFacts().own_protein?.g_per_day, 140);
    },
    "a clinician's number": () => {
      learn("My doctor wants me at 100 g of protein a day.");
      assert.equal(foodCareFacts().clinician_protein?.g_per_day, 100);
    },
    "a clinician's number lifted": () => {
      learnFoodCare("My doctor lifted my protein limit.", { own: "chat" });
      const [question] = careQuestions();
      markCareAsked(question.key);
      learn("yes", { reply_to: question.line });
      assert.equal(foodCareFacts().clinician_protein, null);
    },
    "Cairn's number again": () => learn("ok, do what you recommend", { reply_to: "About 160 g of protein a day." }),
    "a pregnancy in a check-in note": async (d) => {
      await app.send("POST", "/checkins", { date: d, energy: 3, note: "I'm 12 weeks pregnant" });
      assert.equal(deficitGuard().off, true);
    },
    "not pregnant after all": () => {
      learn("I'm not pregnant.");
      assert.equal(deficitGuard().off, false);
    },
    "kidney disease in a memory": async () => {
      await app.send("POST", "/memory", { content: "Has chronic kidney disease", kind: "observation" });
      // SQLite stamps rows off the real clock, not the test's.
      db.prepare(`UPDATE memory SET created_at = '2026-11-18 17:00:00' WHERE id = (SELECT MAX(id) FROM memory)`).run();
      assert.equal(foodCareFacts().ckd, true);
    },
    "a record that says dialysis and a GLP-1 medicine": (d) => {
      addHealthDocument({
        kind: "clinical_summary",
        doc_date: d,
        parsed_json: {
          clinical_facts: [
            { kind: "condition", name: "Dependence on renal dialysis", status: "active" },
            { kind: "medication", name: "Semaglutide", status: "active" },
          ],
        },
      });
      assert.equal(foodCareFacts().dialysis, true);
    },
    "a food they leave out": () => learnFoodTaste("I don't eat salmon any more."),
    "no to a harder rung": () => saveRungAnswers({ refused: ["Pistol Squat"], asked: [] }),
    "falls in a note": (d) =>
      app.send("POST", "/context-events", { kind: "injury", title: "I lost my balance and fell twice", start_date: d }),
  };
  await walkSaves(t, app, saves, [
    ["2026-11-18T18:00:00Z", Object.keys(saves)],
    ["2026-11-23T06:01:00Z", ["fewer runs, by choice", "a target Cairn advised"]], // Monday, his time; on dialysis no number of his own counts
  ]);
});

test("the coach having seen a memory is not news to a read of what it says", () => {
  if (!readTrackingActive()) return;
  runWithTimeZone(ZONE, () => {
    const memory = addMemory("Has chronic kidney disease", "observation");
    const said = recordReads(() => foodCareFacts());
    assert.equal(said.value.ckd, true);
    assert.ok(recordedTables(said.reads).includes("memory"));
    const stamp = recordReads(() => db.prepare(`SELECT last_referenced_at FROM memory`).all()).reads;
    const row = recordReads(() => db.prepare(`SELECT * FROM memory`).all()).reads;

    assert.ok(memoryForCoach().some((shown) => shown.id === memory.id));
    assert.equal(readsStillHold(said.reads), true, "its words did not change");
    assert.equal(readsStillHold(stamp), false, "a read of the stamp hears it");
    assert.equal(readsStillHold(row), false, "and so does a read of the whole row");

    const again = recordReads(() => db.prepare(`SELECT last_referenced_at FROM memory`).all()).reads;
    db.prepare(`UPDATE memory SET content = 'Sleeps well', last_referenced_at = NULL WHERE id = ?`).run(memory.id);
    assert.equal(readsStillHold(said.reads), false, "new words do, stamped or not");
    assert.equal(readsStillHold(again), false);
    assert.equal(foodCareFacts(localDateISO()).ckd, false);
  });
});

test("a health record written and taken back in one breath leaves no answer behind", () => {
  const facts = () => foodCareFacts().dialysis;
  const add = () =>
    addHealthDocument({
      kind: "clinical_summary",
      doc_date: localDateISO(),
      parsed_json: { clinical_facts: [{ kind: "condition", name: "Dependence on renal dialysis", status: "active" }] },
    });
  assert.equal(facts(), false);
  db.exec("SAVEPOINT doc");
  add();
  assert.equal(facts(), true);
  db.exec("ROLLBACK TO doc");
  db.exec("RELEASE doc");
  assert.equal(facts(), false);
});
