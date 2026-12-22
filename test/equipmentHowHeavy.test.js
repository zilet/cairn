// A weight they named that could not be read as a limit is asked about once, and only a yes acts;
// and a reply never says a limit is kept when none is.
import "./_seed.js";
import assert from "node:assert/strict";
import { test } from "node:test";

import { groundReply, LOAD_LIMIT_CLAIM_UNGROUNDED } from "../dist/chatGrounding.js";
import { reconcileChatPlanReply } from "../dist/chat-reconcile.js";
import { applyChatActions } from "../dist/chatTurns.js";
import { answerEquipmentQuestion, recordStatedEquipment } from "../dist/domain/training/stated-equipment.js";
import { revertDecision } from "../dist/domain/brain/autonomy-service.js";
import { equipmentOn, getEquipmentProfile, setEquipmentProfile, standingEquipment } from "../dist/repo/equipment.js";
import { howLongSaid } from "../dist/repo/for-how-long.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { weightWorthAsking } from "../dist/repo/load-limit-words.js";
import * as repo from "../dist/repo.js";

const say = (message, equipment = message) => {
  const r = recordStatedEquipment({ message, equipment });
  return r.ok ? r.sentence : r.error;
};
const POWERBLOCKS = "powerblocks w the expansion so 50 lb a hand is my roof";
const ASKED = "Is 50 lb the heaviest your dumbbells go?";

test("a weight that was not understood is asked about once, and changes no limit before the yes", () => {
  setEquipmentProfile(null);
  assert.ok(say(POWERBLOCKS).endsWith(ASKED));
  assert.equal(standingEquipment().limits, undefined);
  assert.ok(!say(POWERBLOCKS).includes("?"), "the same words are not asked about twice");
  assert.ok(!say("my powerblocks, 50 lb a hand, is the lot").includes("?"), "nor the same weight in other words");
});

test("the list itself is kept as before, with the question after it", () => {
  setEquipmentProfile(null);
  const line = say("i got dumbbells, 10 20 30, no others");
  assert.match(line, /^Saved: .*Is 30 lb the heaviest your dumbbells go\?$/);
  assert.match(getEquipmentProfile().equipment, /dumbbells/);
  assert.equal(standingEquipment().limits, undefined);
});

test("a yes keeps the limit with an Undo; anything else changes nothing", () => {
  setEquipmentProfile(null);
  for (const [answer, landed] of [
    ["what's for dinner?", null],
    ["no", "no"],
  ]) {
    repo.setAppState("equipment_question", "null");
    say(POWERBLOCKS);
    const before = getEquipmentProfile().equipment;
    assert.equal(answerEquipmentQuestion(answer, ASKED)?.answer ?? null, landed, answer);
    assert.equal(getEquipmentProfile().equipment, before, answer);
  }
  repo.setAppState("equipment_question", "null");
  const reply = reconcileChatPlanReply(
    "Nice. Want a new plan?",
    POWERBLOCKS,
    [{ type: "set_equipment", error: say(POWERBLOCKS) }],
    []
  );
  assert.equal(reply, `Nice.\n\n${ASKED}`);
  const { applied } = applyChatActions([], { message: "yes", priorAssistant: { id: 1, message: reply } });
  assert.deepEqual(
    applied.map((a) => [a.type, a.result?.ok]),
    [["set_equipment", true]]
  );
  assert.deepEqual(standingEquipment().limits, { dumbbell: { max: 50 } });
  revertDecision(applied[0].result.decision_id);
  assert.equal(standingEquipment().limits, undefined);
});

test("the question keeps their own unit", () => {
  setEquipmentProfile(null);
  assert.match(
    say("one lonely kettlebell, 16 kg, lives behind the couch"),
    /Is 16 kg the heaviest your kettlebells go\?$/
  );
});

test("a yes about one weight never settles what else a gym lifter has", () => {
  setEquipmentProfile(null);
  const day = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  for (const n of [3, 6, 9]) repo.logSetByName({ date: day(n), exercise: "Barbell Row", weight: 135, reps: 8 });
  const first = say(POWERBLOCKS);
  assert.ok(first.endsWith(ASKED));
  const next = answerEquipmentQuestion("yes", first);
  assert.match(next.result.error, /Barbell Row\. Is this all you have/);
  assert.equal(getEquipmentProfile().equipment, null);
});

test("a yes about dumbbells never takes the barbell out of a plan that has one", () => {
  setEquipmentProfile(null);
  repo.savePlanDay(1, "Full", null, [
    { exercise: "Back Squat", sets: 3, rep_low: 6, rep_high: 10, target_weight: 205 },
    { exercise: "Dumbbell Row", sets: 3, rep_low: 6, rep_high: 10, target_weight: 60 },
  ]);
  const next = answerEquipmentQuestion("yes", say(POWERBLOCKS)).result;
  assert.match(
    next.error,
    /Your plan has Back Squat\. Is this all you have to train with now: dumbbells up to 50 lb and bodyweight\?$/
  );
  assert.equal(getEquipmentProfile().equipment, null);
  assert.equal(answerEquipmentQuestion("yes", next.error).result.ok, true);
  assert.deepEqual(standingEquipment().limits, { dumbbell: { max: 50 } });
});

test("a gym on file keeps the gym, and the dumbbells get their limit", () => {
  setEquipmentProfile("I joined a gym");
  const next = answerEquipmentQuestion("yes", say(POWERBLOCKS)).result;
  assert.equal(next.ok, true);
  assert.equal(standingEquipment().statement, "gym");
  assert.equal(standingEquipment().limits.dumbbell.max, 50);
});

test("nothing is asked about somebody else's weights, a set, a wish, a joke or a sore shoulder", () => {
  for (const text of [
    "my wife has powerblocks to 50 lb",
    "did 50 lb dumbbells today, felt easy",
    "thinking about getting powerblocks, the 50 lb ones",
    "my doctor says nothing over 25 lb dumbbells",
    "i used to own dumbbells up to 80 lb",
    "goblet squat 24 kg kettlebell x 15",
    "once rented a flat w a full barbell setup, 200 kg",
    "dropped a 45 lb dumbbell on my toe",
    "are 50 lb powerblocks enough?",
    "if black friday is good i get dumbbells up to 40 kg",
    "I'm 71 and do dumbbells at home",
    "my dumbbells are 20 lb for curls and 50 lb for rows",
  ])
    assert.equal(weightWorthAsking(text), null, text);
});

test("a stretch that ends by itself is not asked about", () => {
  setEquipmentProfile(null);
  assert.ok(!say("hotel this week, dumbbells there, last one on the shelf is 30 lb").includes("?"));
});

const ground = (reply, message, applied, load_limits) =>
  groundReply({
    reply,
    applied,
    ctx: { message, serverState: { kcal: [], protein_g: [], plan: [], rungs_asked: [], recovery: null, load_limits } },
  }).reply;

test("a limit that was not kept is not claimed", () => {
  const asked = [{ type: "set_equipment", error: ASKED }];
  const kept = [{ type: "set_equipment", result: { ok: true, sentence: "Saved." } }];
  for (const claim of [
    "I'll cap your dumbbell loads at 50 lb.",
    "I'll keep everything at or under 50 lb.",
    "Nothing I write will go past 50 lb.",
    "I'll work with that as your dumbbell ceiling.",
    "I'm noting that as your dumbbell limit so your work fits what you have.",
    "I'm capping your loads at 50 lb.",
    "Everything now tops out at 50 lb.",
  ]) {
    assert.equal(ground(`Nice setup. ${claim}\n\n${ASKED}`, POWERBLOCKS, asked, []), `Nice setup.\n\n${ASKED}`, claim);
    assert.equal(ground(claim, POWERBLOCKS, kept, []), LOAD_LIMIT_CLAIM_UNGROUNDED, claim);
    assert.equal(ground(claim, POWERBLOCKS, kept, [50]), claim, "true: it is kept");
  }
});

test("a save that did not happen goes, and the server's question stands alone", () => {
  for (const claim of [
    "I'm saving that with your equipment now.",
    "I'm noting the PowerBlocks and your 50 lb a hand limit.",
  ])
    assert.equal(
      ground(`Nice setup. ${claim}\n\n${ASKED}`, POWERBLOCKS, [{ type: "set_equipment", error: ASKED }], []),
      `Nice setup.\n\n${ASKED}`
    );
  const run = ground(`I've logged your run.\n\n${ASKED}`, "ran 5k", [{ type: "set_equipment", error: ASKED }], []);
  assert.match(run, /logged/, "another claim is still put right");
});

test("true and harmless lines about weights are left alone", () => {
  const eq = [{ type: "set_equipment", result: { ok: true, sentence: "Saved." } }];
  assert.equal(ground("Logged that.", "yes", eq, [50]), "Logged that.");
  for (const [reply, message, applied] of [
    ["I'll keep your presses under 25 lb until the shoulder settles.", "my doctor says nothing over 25 lb", []],
    ["Powerblocks to 50 lb cover most of it.", POWERBLOCKS, eq],
    ["If 50 lb is the top, I'd cap your loads at 50 lb.", POWERBLOCKS, eq],
    ["Want me to cap your loads at 50 lb?", POWERBLOCKS, eq],
    ["So your dumbbells go up to 50 lb?", POWERBLOCKS, eq],
    ["Your dumbbells top out at 50 lb.", POWERBLOCKS, eq],
    ["Most cable stacks top out at 200 lb.", POWERBLOCKS, eq],
    ["Everything on that machine tops out at 200 lb.", POWERBLOCKS, eq],
    ["If you want, I'll keep loads under that.", POWERBLOCKS, eq],
    ["I'll keep your easy run under 150 for the first 2 km.", "easy run today", []],
  ])
    assert.equal(ground(reply, message, applied, []), reply, reply);
});

test("a limit named by the words before it is held to what was kept", () => {
  const applied = [{ type: "set_equipment", result: { ok: true, sentence: "Saved." } }];
  const reply = "Noted: your dumbbells go up to 50 lb, and I'll keep loads under that.";
  assert.equal(
    ground(reply, POWERBLOCKS, applied, []),
    `Your dumbbells go up to 50 lb. ${LOAD_LIMIT_CLAIM_UNGROUNDED}`
  );
  assert.equal(ground(reply, POWERBLOCKS, applied, [50]), reply, "true: it is kept");
});

const TODAY = localDateISO();
/** A lifter whose log shows a barbell, asked whether dumbbells are all there is. */
const askedAll = () => {
  setEquipmentProfile(null);
  repo.setAppState("equipment_question", "null");
  for (const n of [3, 6, 9])
    repo.logSetByName({ date: addDaysISO(TODAY, -n), exercise: "Barbell Row", weight: 135, reps: 8 });
  const line = say("dumbbells up to 25 lb");
  assert.match(line, /\?$/);
  return line;
};

test("a yes for a while is dated and leaves the standing equipment alone", () => {
  for (const [yes, days] of [
    ["yeah for the next two weeks", 13],
    ["yes but only for 10 days", 9],
    ["yep, just until tomorrow", 1],
  ]) {
    const { answer, result } = answerEquipmentQuestion(yes, askedAll());
    assert.equal(answer, "yes", yes);
    assert.equal(result.until, addDaysISO(TODAY, days), yes);
    assert.doesNotMatch(result.sentence, /from now on/);
    assert.equal(getEquipmentProfile().equipment, null, yes);
    assert.equal(equipmentOn(result.until).limits.dumbbell.max, 25, yes);
    assert.equal(equipmentOn(addDaysISO(result.until, 1)).limits, undefined, yes);
    revertDecision(result.decision_id);
  }
});

test("a stretch with no day in it is asked about, never guessed", () => {
  for (const yes of ["yes for now", "yeah, until I'm back", "yes for a few weeks"]) {
    const { result } = answerEquipmentQuestion(yes, askedAll());
    assert.match(result.error, /Until which day is that so\?$/, yes);
    assert.equal(getEquipmentProfile().equipment, null, yes);
    assert.equal(answerEquipmentQuestion("what's for dinner", result.error), null);
    const again = answerEquipmentQuestion("for a while", result.error).result;
    assert.match(again.error, /Until which day is that so\?$/);
    const placed = answerEquipmentQuestion("two weeks", again.error).result;
    assert.equal(placed.until, addDaysISO(TODAY, 13), yes);
    assert.equal(getEquipmentProfile().equipment, null, yes);
    revertDecision(placed.decision_id);
  }
});

test("a plain yes is still for good, whatever else it talks about", () => {
  for (const yes of [
    "yes",
    "yeah thats all i have now",
    "yes, i've had them for two months",
    "yes. can you plan this week around it?",
    "yes, from now on",
  ]) {
    const { result } = answerEquipmentQuestion(yes, askedAll());
    assert.match(result.sentence, /^Saved: from now on/, yes);
    assert.equal(result.until, null, yes);
  }
  const { answer, result } = answerEquipmentQuestion("no, until friday I have the gym", askedAll());
  assert.deepEqual([answer, result], ["no", null]);
});

test("a yes to how heavy, for a while, keeps the day through the next question", () => {
  setEquipmentProfile(null);
  repo.setAppState("equipment_question", "null");
  repo.savePlanDay(1, "Full", null, [
    { exercise: "Back Squat", sets: 3, rep_low: 6, rep_high: 10, target_weight: 205 },
  ]);
  const next = answerEquipmentQuestion("yes for two weeks", say(POWERBLOCKS)).result;
  assert.match(next.error, /Is this all you have to train with until .*: dumbbells up to 50 lb and bodyweight\?$/);
  const kept = answerEquipmentQuestion("yes", next.error).result;
  assert.equal(kept.until, addDaysISO(TODAY, 13));
  assert.equal(getEquipmentProfile().equipment, null);
});

test("the day a stretch ends", () => {
  const monday = "2026-12-21";
  for (const [text, until] of [
    ["yes until friday", "2026-12-25"],
    ["until monday", "2026-12-28"],
    ["this week", "2026-12-27"],
    ["until the end of the month", "2026-12-31"],
    ["till january 10th", "2027-01-10"],
    ["until 3 feb", "2027-02-03"],
    ["for a month", "2027-01-19"],
    ["until next friday", null],
    ["until christmas", null],
    ["until february 31", null],
    ["for weeks", null],
  ])
    assert.equal(howLongSaid(text, monday)?.until, until, text);
  for (const text of ["yes", "since march", "they go to 25 lb", "what about this week?"])
    assert.equal(howLongSaid(text, monday), null, text);
});
