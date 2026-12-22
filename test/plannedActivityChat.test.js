// plannedActivityChat.test.js — planned activities said in chat: each sentence's action
// lands the row it states, the server's own sentence is what they read, every write is in
// the ledger with an Undo that yields to a newer word, and a plan nobody stored is not
// claimed (src/chatPlannedActivity.ts, src/chatGrounding.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { db, repo } from "./_seed.js";
import { reconcileChatPlanReply } from "../dist/chat-reconcile.js";
import { groundReply } from "../dist/chatGrounding.js";
import { applyChatActions } from "../dist/chatTurns.js";
import { revertDecision } from "../dist/domain/brain/autonomy-service.js";
import { getPlannedActivity, plannedActivities } from "../dist/repo/planned-activity.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";

const TODAY = localDateISO();
const at = (n) => addDaysISO(TODAY, n);
const say = (message, ...actions) => applyChatActions({ actions }, { agent: "stub", message });
const landed = (message, ...actions) => {
  const [entry] = say(message, ...actions).applied;
  assert.equal(entry.error, undefined, entry.error);
  return entry.result;
};
const pick = (row, ...keys) => keys.map((k) => row[k]);
const trips = () => db.prepare(`SELECT * FROM context_events WHERE kind = 'trip' AND archived = 0`).all();

test("each way of saying it lands the row it states", () => {
  const plan = (message, fields) => landed(message, { type: "plan_activity", ...fields }).planned;
  assert.deepEqual(pick(plan("Skiing on Saturday.", { shape: "day", sport: "skiing", start_date: at(5) }), "shape", "start_date"), ["day", at(5)]);
  const week = plan("Ski week with the family next month.", { shape: "span", sport: "skiing", title: "Ski week with the family", start_date: at(30), end_date: at(34) });
  assert.deepEqual(pick(week, "shape", "label", "stay"), ["span", "Ski week with the family", null]);
  const count = landed("We'll ski three to five of those days.", { type: "change_planned_activity", id: week.id, count_min: 3, count_max: 5 });
  assert.deepEqual(pick(count.planned, "count_min", "count_max"), [3, 5]);
  assert.match(count.sentence, /3 to 5 of those days; the others are free/);
  const away = landed("We're staying at the mountain, no gym.", { type: "change_planned_activity", id: week.id, away: true, stay: { equipment: "no gym" } });
  assert.deepEqual(pick(away.planned.stay, "start", "end", "equipment"), [at(30), at(34), "no gym"]);
  assert.equal(trips().length, 1);
  const loose = plan("A ride or two this week, probably at the weekend.", { shape: "loose", sport: "ride", start_date: at(0), end_date: at(6), count_min: 1, count_max: 2, prefer: "weekend" });
  assert.deepEqual(pick(loose, "shape", "label", "prefer"), ["loose", "A ride or two", "weekend"]);
  const hike = plan("Hiking with the walking group on Sunday.", { shape: "day", sport: "hike", start_date: at(9) });
  assert.equal(hike.label, "Hike day");
  const canyon = plan("Canyoning on the 9th, it's a hard day on the legs.", { shape: "day", sport: "canyoning", start_date: at(12), effort: "hard", region: "legs" });
  assert.deepEqual(pick(canyon, "effort", "region"), ["hard", "legs"]);
  const moved = landed("Move the ski week a week later.", { type: "change_planned_activity", match: "ski week", start_date: at(37) });
  assert.deepEqual(pick(moved.planned, "start_date", "end_date"), [at(37), at(41)]);
  assert.deepEqual([trips()[0].start_date, trips()[0].end_date], [at(37), at(41)]);
  const off = landed("Saturday's ski day is off, it's raining.", { type: "cancel_planned_activity", match: "skiing" });
  assert.equal(off.planned.start_date, at(5));
  assert.match(off.sentence, /is off\. .* is an ordinary day again/);
});

test("a booking that may be called off is one maybe, whatever else the model sends about it", () => {
  const message = "we're booked at the mountain for four nights from the 3rd, arriving late afternoon, but it may be called off if there's no snow. no gym there";
  const out = say(
    message,
    { type: "add_context_event", kind: "trip", title: "Ski trip", start_date: at(12), end_date: at(16), meta: { location: "the mountain" } },
    { type: "plan_activity", shape: "span", sport: "skiing", start_date: at(12), end_date: at(16), maybe: true, maybe_reason: "snow", away: true },
    { type: "set_equipment", equipment: "no gym there", from: at(12), until: at(16) }
  );
  assert.deepEqual(out.applied.map((e) => e.type), ["plan_activity"]);
  const [p, ...others] = plannedActivities(TODAY, at(60));
  assert.equal(others.length, 0);
  assert.deepEqual(pick(p, "start_date", "end_date", "firm", "label"), [at(13), at(15), false, "Ski, if there's snow"]);
  assert.deepEqual(p.stay, { start: at(12), end: at(16), arrives: "afternoon", leaves: null, place: "the mountain", equipment: "no gym there" });
  assert.equal(trips().length, 0);

  const on = landed("It's on!", { type: "change_planned_activity", id: p.id, maybe: false });
  assert.equal(on.planned.firm, true);
  assert.equal(trips()[0].title, "Ski trip, the mountain");
  const off = landed("No snow, we cancelled.", { type: "cancel_planned_activity", id: p.id });
  assert.equal(off.outcome, "called_off");
  assert.equal(trips().length, 0);
  assert.equal(revertDecision(off.decision_id).ok, true);
  assert.equal(trips().length, 1);
});

test("their own days beat the default ones", () => {
  const p = landed("We arrive Friday evening and ski every day until we leave", {
    type: "plan_activity", sport: "skiing", start_date: at(11), end_date: at(14), stay: { from: at(10), to: at(14) },
  }).planned;
  assert.deepEqual(pick(p, "start_date", "end_date"), [at(11), at(14)]);
});

test("the reply is the server's sentence, not the model's claim", () => {
  const message = "skiing on the weekend";
  const { applied, drafts } = say(message, { type: "plan_activity", sport: "skiing", start_date: at(6) });
  const reply = reconcileChatPlanReply("Have a great time. I've added it to your plan and lightened Friday.", message, applied, drafts ?? []);
  assert.match(reply, /Have a great time/);
  assert.doesNotMatch(reply, /lightened/);
  assert.ok(reply.includes(applied[0].result.sentence), reply);
});

test("every write is in the ledger in their words, and each Undo puts back what was", () => {
  const made = landed("Skiing on Saturday.", { type: "plan_activity", sport: "skiing", start_date: at(5) });
  const row = db.prepare(`SELECT * FROM brain_decisions WHERE id = ?`).get(made.decision_id);
  assert.deepEqual([row.status, row.autonomy_tier, JSON.parse(row.context_json).words], ["applied", "observe", "Skiing on Saturday."]);
  const changed = landed("Make it Sunday.", { type: "change_planned_activity", id: made.planned.id, start_date: at(6) });
  assert.equal(revertDecision(made.decision_id).ok, false, "a newer word stands");
  assert.equal(revertDecision(changed.decision_id).ok, true);
  assert.equal(getPlannedActivity(made.planned.id).start_date, at(5));
  const off = landed("It's off.", { type: "cancel_planned_activity", id: made.planned.id });
  assert.equal(revertDecision(off.decision_id).ok, true);
  assert.equal(plannedActivities(TODAY, at(30)).length, 1);
  assert.equal(revertDecision(made.decision_id).ok, true, "and the first is theirs to take back again");
  assert.equal(plannedActivities(TODAY, at(30)).length, 0);
});

test("what cannot be placed is said, never guessed", () => {
  const [none] = say("Cancel the climbing.", { type: "cancel_planned_activity", match: "climbing" }).applied;
  assert.match(none.error, /don't have any climbing planned/);
  const [bare] = say("We're going skiing!", { type: "plan_activity", sport: "skiing" }).applied;
  assert.match(bare.error, /Tell me the day/);
  assert.deepEqual(plannedActivities(TODAY, at(60)), []);
});

test("a plan nobody stored is not claimed", () => {
  const ground = (reply, message, applied = []) => groundReply({ reply, applied, ctx: { message } }).reply;
  for (const claim of [
    "I've put the ski week on your calendar.",
    "I've moved your ski day to Sunday.",
    "I've cancelled the ski trip.",
    "Your ski week is now on your calendar.",
    "Your climbing day is now Sunday.",
  ]) {
    const out = ground(claim, "skiing in February");
    assert.doesNotMatch(out, /calendar\.|Sunday|cancelled/, `${claim} → ${out}`);
    assert.match(out, /yet|unchanged/);
  }
  assert.match(ground("I can put a ski week in if you give me the dates.", "skiing in February"), /give me the dates/);
  assert.match(ground("Skiing is hard on the legs, so go easy.", "skiing in February"), /hard on the legs/);
  landed("Skiing on Saturday.", { type: "plan_activity", sport: "skiing", start_date: at(5) });
  assert.match(ground("Your ski day is on your calendar.", "what's coming up?"), /on your calendar/);
  assert.doesNotMatch(ground("Your climbing day is on your calendar.", "what's coming up?"), /climbing/);
});

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const named = (n) => DAYS[new Date(`${at(n)}T00:00:00Z`).getUTCDay()];

test("a plan on file vouches only for what it says: a maybe is never certain, and its days are its own", () => {
  const ground = (reply, message = "looks like snow is coming") => groundReply({ reply, applied: [], ctx: { message } }).reply;
  const stands = (claims, message) => { for (const claim of claims) assert.equal(ground(claim, message), claim); };
  const corrected = (claims, how) => {
    for (const claim of claims) {
      const out = ground(claim);
      assert.notEqual(out, claim, claim);
      assert.match(out, how, `${claim} → ${out}`);
    }
  };
  const maybe = landed("Skiing next week, if there's snow.", { type: "plan_activity", sport: "skiing", start_date: at(6), end_date: at(8), maybe: true, maybe_reason: "snow" }).planned;
  const [first, last, later, end] = [6, 8, 7, 9].map(named);
  corrected(
    [
      "Your ski days are now confirmed.",
      "Great news. The ski trip is on, and I've made it certain.",
      "The ski trip is on!",
      `Your ski days are now ${later} to ${end}.`,
      `Your ski days are ${later} to ${end}.`,
      "The ski days are off.",
      "The ski trip isn't happening.",
      `Your ski trip is set, so ${first} to ${last} there is no lifting.`,
      "If you need a hand, say so; the ski trip is confirmed.",
    ],
    /as a maybe: Ski days, .* if there's snow\. Tell me/
  );
  assert.notEqual(ground("I've made your ski days certain."), "I've made your ski days certain.");
  stands([
    "If the ski trip is on, tell me and I'll make those days certain.",
    "Once your ski days are confirmed, the lifts on them step aside.",
    'When you know the ski trip is going ahead, tell me "the ski trip is on".',
    "Tell me 'the ski trip is on' and I'll make it certain.",
    "Your ski days are on your calendar as a maybe.",
    `Your ski days are ${first} to ${last}, if there's snow.`,
    `Your ski days are set for ${first} to ${last} if the snow comes.`,
    "Your ski days are still a maybe, so your lifts stay.",
    "Is the ski trip on?",
  ]);
  landed("It's on!", { type: "change_planned_activity", id: maybe.id, maybe: false });
  stands(["The ski trip is on.", "Your ski days are now confirmed.", `Your ski trip is set, so ${first} to ${last} there is no lifting.`]);
  corrected([`Your ski days are now ${later} to ${end}.`, "The ski days are off."], /as you said it: Ski days/);
  landed("It's off.", { type: "cancel_planned_activity", id: maybe.id });
  stands(["The ski days are off."]);
  assert.notEqual(ground("The ski trip is on."), "The ski trip is on.");
});

test("a usual day of it is not the planned one", () => {
  repo.setProfile({ endurance_schedule: { days: [{ dow: 2, kind: "easy" }], cross_training: [{ dow: 6, sport: "ride" }], source: "athlete" } });
  const reply = "Your Saturday ride is on.";
  assert.equal(groundReply({ reply, applied: [], ctx: { message: "what's Saturday?" } }).reply, reply);
});

test("one that landed is a change to their plan, in whatever words the reply says so", () => {
  // The turn of 2026-12-22: the ski day landed, and "Your plan is unchanged for now" stood above
  // its receipt. The model's own sentence was replaced and not kept, so the likely ones are here.
  const around = (claim) =>
    `A ski day with the kids sounds great, and the timing is good: you're back by then. ${claim}\n\nIf the right knee grumbles on the day, take that as your cue for an early hot chocolate.`;
  const row = landed("Ski day with the kids on Saturday.", { type: "plan_activity", sport: "skiing", start_date: at(18) });
  const turns = [
    ["plan_activity", row, ["I'm putting it on your plan.", "I've added it to your plan for that Saturday.", "It's now in your plan.", "I've put it in your week and moved things around it in your plan."]],
    ["change_planned_activity", landed("Move it to Sunday.", { type: "change_planned_activity", id: row.planned.id, start_date: at(19) }), ["I've moved it to Sunday in your plan.", "I've updated your plan."]],
    ["change_planned_activity", landed("It's on!", { type: "change_planned_activity", id: row.planned.id, title: "Ski day" }), ["I've marked it as definite on your plan.", "I've confirmed it and updated your plan."]],
    ["cancel_planned_activity", landed("It's off.", { type: "cancel_planned_activity", id: row.planned.id }), ["I've taken it off your plan.", "I've removed it from your plan."]],
  ];
  for (const [type, result, claims] of turns)
    for (const claim of claims) {
      const reply = around(claim);
      assert.equal(groundReply({ reply, applied: [{ type, result }], ctx: { message: "Ski day with the kids." } }).reply, reply, claim);
    }
  // It vouches for itself only: a lift or a run said to have moved beside it has not.
  for (const claim of ["I've moved your squats to Thursday in your plan.", "I've moved your tempo run to Friday in your plan."])
    assert.notEqual(groundReply({ reply: claim, applied: [{ type: "plan_activity", result: row }], ctx: { message: "Ski day." } }).reply, claim);
  // …and one that was refused is no change at all.
  const refused = around("I'm putting it on your plan.");
  assert.notEqual(groundReply({ reply: refused, applied: [{ type: "plan_activity", error: "no day" }], ctx: { message: "Ski day." } }).reply, refused);
});

test("the sentence that made the plan is the one kept; later ones are in the ledger", () => {
  const first = "We're off skiing in the mountains next week, but it may be cancelled.";
  const { planned } = landed(first, { type: "plan_activity", sport: "skiing", start_date: at(6), end_date: at(8), maybe: true });
  for (const [message, action] of [
    ["Skiing is on!", { type: "change_planned_activity", id: planned.id, maybe: false }],
    ["Move it a day later.", { type: "change_planned_activity", id: planned.id, start_date: at(7) }],
    ["It's been called off.", { type: "cancel_planned_activity", id: planned.id }],
  ]) {
    const { decision_id } = landed(message, action);
    assert.equal(getPlannedActivity(planned.id).words, first);
    assert.match(db.prepare("SELECT context_json AS c FROM brain_decisions WHERE id = ?").get(decision_id).c, new RegExp(message.replace(/[.!]/g, "")));
  }
});

test("a day they never said is asked for, whatever date the model sent", () => {
  const ski = { type: "plan_activity", sport: "skiing", start_date: at(9) };
  const turn = (message, ctx = {}) => applyChatActions({ actions: [ski] }, { agent: "stub", message, recentAthleteMessages: [], priorAssistant: { message: "" }, ...ctx }).applied[0];
  for (const message of ["I'd love to go skiing again.", "What if we went skiing?", "Skiing would be hard on my legs, right?", "We may ski."]) {
    assert.match(turn(message).error, /Tell me the day/, message);
    assert.deepEqual(plannedActivities(TODAY, at(60)), []);
  }
  const lands = (message, ctx) => {
    const { error, result } = turn(message, ctx);
    assert.equal(error, undefined, message);
    assert.equal(revertDecision(result.decision_id).ok, true);
  };
  for (const message of ["Skiing on Saturday", "ski trip 15 to 19 February", "skiing the 9th", "we ski in two weeks", "skiing next weekend", "ski 1/21"]) lands(message);
  lands("Yes, put it in.", { recentAthleteMessages: ["We might ski on Saturday"] });
  lands("Yes please.", { priorAssistant: { message: "Shall I put the ski day down for Saturday?" } });
  lands("Anna's birthday", { priorAssistant: { message: "Tell me the day, or the first and the last one, and I'll put it down." } });
  lands("This is what we booked.", { imagePath: "/uploads/booking.jpg" });
});

test("the part of the day they arrive and leave is kept as they said it", () => {
  const stay = (message, extra = {}) => {
    const { planned, decision_id } = landed(message, { type: "plan_activity", sport: "skiing", maybe: true, stay: { from: at(10), to: at(14), ...extra } });
    assert.equal(revertDecision(decision_id).ok, true);
    return [planned.stay.arrives, planned.stay.leaves];
  };
  assert.deepEqual(stay("Ski trip next week, arriving Sunday late afternoon, leaving Thursday morning, skiing in between."), ["afternoon", "morning"]);
  assert.deepEqual(stay("Ski trip next week. We get there at 9pm and leave Thursday by 11:30 am."), ["21:00", "11:30"]);
  assert.deepEqual(stay("Ski trip next week, leaving around noon."), [null, "noon"]);
  assert.deepEqual(stay("Ski trip next week, leaving early Thursday evening."), [null, "evening"]);
  assert.deepEqual(stay("Ski trip next week, leaving in the morning or the afternoon."), [null, null], "undecided is unsaid");
  assert.deepEqual(stay("Ski trip next week."), [null, null]);
  assert.deepEqual(stay("Ski trip next week.", { leaves: "morning", arrives: "whenever" }), [null, "morning"]);
});
