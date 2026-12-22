// chatOutingState.test.js — what a reply says about an outing is corrected only when a plan
// of theirs says otherwise, or when the coach says it did something nothing did. Everything
// else (a usual day, their own sport, somebody's event, advice, a maybe spoken of as one)
// stays exactly as written (src/chatOutingState.ts, src/chatGrounding.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { repo } from "./_seed.js";
import { groundReply } from "../dist/chatGrounding.js";
import { applyChatActions } from "../dist/chatTurns.js";
import { planActivity } from "../dist/domain/training/planned-activity.js";

const TUE = "2031-01-14";
const ground = (reply, message = "what does my week look like?", applied = []) => groundReply({ reply, applied, ctx: { message } }).reply;
const list = (rows, applied) =>
  rows.map((row) => [row].flat()).map(([reply, message]) => ({ reply, out: ground(reply, message, applied) }));
const kept = (rows, applied) => assert.deepEqual(list(rows, applied).filter((r) => r.out !== r.reply), []);
const corrected = (rows, applied) => assert.deepEqual(list(rows, applied).filter((r) => r.out === r.reply), []);

const clock = (t) => t.mock.timers.enable({ apis: ["Date"], now: new Date(`${TUE}T15:00:00Z`) });
const lives = (over) => repo.setProfile({ endurance_schedule: { days: [{ dow: 3, kind: "easy" }], source: "athlete", ...over } });
const SKI = { sport: "skiing", stay: { from: "2031-01-19", to: "2031-01-23", place: "Pine Hollow" } };
const plan = (over = {}) => planActivity({ ...SKI, ...over }, { today: TUE, words: "invented" }).planned;
const MAYBE = { maybe: true, maybe_reason: "snow" };

const NOTHING_PLANNED = [
  "Your long ride is on Saturday.",
  "Your rides are Tuesday, Thursday and Saturday.",
  "The long ride is Saturday, as usual.",
  "Your swim is on Tuesday.",
  "The hike with Tom is on Saturday.",
  "With that knee, skiing is off the table for now.",
  "Skiing is on the cards if the knee settles.",
  "Hiking is a good option for Sunday.",
  "Your bike fit is on Friday.",
  "Riding is set to be your main cardio this block.",
  "Swimming is in your week on Wednesday as cross-training.",
  "The ride is on.",
  "Your Saturday ride is planned.",
  "I don't have a ski trip on file.",
  "Nothing about skiing is planned yet.",
  "No ski day is on your calendar.",
  "The ski trip is not on your calendar yet; tell me the dates.",
  "Skiing is booked, you said, so let's plan around it.",
  "The climb is confirmed for Sunday, from what you told me.",
  "Swimming is cancelled at the pool this week, so walk instead.",
  ["You said the ski trip is off.", "the ski trip is off"],
  ["Understood, skiing is off.", "skiing is off this year, my knee"],
  ["Understood, skiing is off.", "I'm not skiing this year"],
  ["Got it: the ride is on Saturday.", "my ride is on saturday"],
  ["Ski trip cancelled, that's a shame.", "they cancelled the ski trip"],
];

test("with nothing planned, a sentence about their sport, a friend's hike or a knee is left alone", (t) => {
  clock(t);
  lives({});
  kept(NOTHING_PLANNED);
  lives({ cross_training: [{ dow: 6, sport: "ride" }] });
  kept(NOTHING_PLANNED);
  kept(["Your Saturday ride is on.", "Your Saturday ride is now on your calendar.", "Your usual ride is on, so legs stay light on Friday."]);
  repo.setProfile({ endurance_sport: "cycling", endurance_schedule: { days: [{ dow: 2, kind: "easy" }, { dow: 4, kind: "quality" }, { dow: 6, kind: "long" }], source: "athlete" } });
  kept(NOTHING_PLANNED);
  kept(["Your long ride is on Saturday and the quality ride is Thursday."]);
});

test("with nothing planned, only saying it was done is a claim", (t) => {
  clock(t);
  lives({});
  corrected([
    "I've added the ski trip to your calendar.",
    "I've planned your ski days.",
    "I've moved your ski day to Sunday.",
    "I've locked in your ski days.",
    "I took the ski days off your calendar.",
    "Done — ski trip confirmed.",
    "Done, your ski trip is on your calendar.",
    "Your ski week is now on your calendar.",
  ]);
});

const EITHER = [
  "Your ski trip is pencilled in for Monday to Wednesday.",
  "The ski trip is on your calendar, Jan 20 to 22.",
  "Your ski days are Jan 20 – 22.",
  "Your ski days are Monday through Wednesday next week.",
  "The ski trip is from Sunday to Thursday.",
  "Skiing is Monday, Tuesday and Wednesday.",
  "Your first ski day is Monday.",
  "Your usual Saturday ski is on, as always.",
  "Your Saturday ski day is on your calendar.",
  "Skiing is hard on the quads, so heavy legs are best done by Friday.",
  "Whether the ski trip is on or off, Friday's session stands.",
  "Your lifts on the ski days are off if you go.",
  "With that knee, skiing is off the table for now.",
  "The hike with Tom is on Saturday.",
  "Your swim is on Tuesday.",
  "Your long ride is on Saturday.",
  "Your ski trip is booked at Pine Hollow.",
  "Thursday is your first day back from skiing.",
  "The ski trip is in six days.",
  ["You told me the ski trip is on.", "I told you yesterday it's on"],
  "I've put your ski days down for Monday to Wednesday.",
];

test("a maybe spoken of as one stays as written", (t) => {
  clock(t);
  lives({ cross_training: [{ dow: 6, sport: "ski", optional: true }] });
  plan(MAYBE);
  kept(EITHER);
  kept([
    "Your ski days are Monday to Wednesday, if there's snow.",
    "The ski trip is still a maybe.",
    "The ski trip is not confirmed yet.",
    "The ski trip isn't certain yet, so your lifts stay.",
    "Your ski trip is on hold until you know about the snow.",
    "The ski trip is on or off depending on snow.",
    "Either way the ski trip is set for Monday to Wednesday if it happens.",
    "It sounds like the ski trip is on. Want me to make it certain?",
    "The snow report is good, so the ski trip is likely on.",
    "Once the ski trip is confirmed, those lifts step aside.",
    'Tell me "the ski trip is on" and I\'ll make it certain.',
    "I've put your ski days down as a maybe.",
    "Your ski days are certain to be hard on the legs.",
  ]);
});

test("a maybe said to be certain, moved or off, with nothing landed, is put right", (t) => {
  clock(t);
  lives({ cross_training: [{ dow: 6, sport: "ski", optional: true }] });
  plan(MAYBE);
  const wrong = [
    "Your ski days are now confirmed.",
    "The ski trip is on, and I've made it certain.",
    "Your ski days are now Tuesday to Thursday.",
    "The ski days are off.",
    "Your ski trip is set, so Monday to Wednesday there is no lifting.",
    "Done — ski trip confirmed.",
    "Ski trip: confirmed.",
    "Consider the ski trip confirmed.",
    "I've locked in your ski days.",
    "I've marked the ski trip as on.",
    "The ski trip is now firm.",
    "Your ski trip's a go.",
    "Skiing's a definite now.",
    "Skiing is locked in for Monday to Wednesday.",
    "Ski days moved to Tuesday–Thursday.",
    "I've shifted skiing to start Tuesday.",
    "Your ski week now runs Tuesday to Thursday.",
    "The ski trip no longer depends on snow.",
    "Ski trip cancelled.",
    "I took the ski days off your calendar.",
    "I've called off the ski days.",
  ];
  corrected(wrong.map((reply) => [reply, "snow looks good"]));
  // A change to something else about it vouches for none of that.
  const { applied } = applyChatActions(
    { actions: [{ type: "change_planned_activity", match: "skiing", stay: { equipment: "hotel gym with dumbbells" } }] },
    { agent: "stub", message: "there's a hotel gym", recentAthleteMessages: [], priorAssistant: { message: "" } }
  );
  assert.equal(applied[0].error, undefined);
  corrected(["The ski trip is on, and I've noted the hotel gym.", "Your ski days are now confirmed.", "I've locked in your ski days.", "The ski days are off."], applied);
  kept(["I've updated your ski trip with the hotel gym.", "I've noted the hotel gym for your ski trip."], applied);
});

test("a certain one is on, on its own days", (t) => {
  clock(t);
  lives({ cross_training: [{ dow: 6, sport: "ski", optional: true }] });
  plan();
  kept(EITHER);
  kept([
    "The ski trip is on.",
    "Your ski days are now confirmed.",
    "The ski trip is Sunday to Thursday.",
    "You're away Sunday to Thursday and skiing is Monday to Wednesday.",
    "Your last ski day is Wednesday, and Thursday is Upper.",
    "Skiing is on Monday, Tuesday and Wednesday, and your Saturday ski is still there too.",
    "The skiing is the 20th to the 22nd.",
    "You sleep at home on Thursday, since the ski trip is over by then.",
  ]);
  corrected(["Your ski days are now Tuesday to Friday.", "The ski trip is off.", "Ski trip cancelled.", "I've moved your ski days to Friday."]);
});

test("what landed is told as it landed", (t) => {
  clock(t);
  lives({});
  const { id } = plan(MAYBE);
  const turn = (message, action) => applyChatActions({ actions: [action] }, { agent: "stub", message, recentAthleteMessages: [], priorAssistant: { message: "" } }).applied;
  kept(["The ski trip is on, and I've made it certain.", "I've locked in your ski days.", "Done — ski trip confirmed."], turn("It's on!", { type: "change_planned_activity", id, maybe: false }));
  const moved = turn("Skiing is Tuesday to Thursday now.", { type: "change_planned_activity", id, start_date: "2031-01-21", end_date: "2031-01-23" });
  kept(["Your ski days are now Tuesday to Thursday.", "I've moved your ski days to Tuesday through Thursday."], moved);
  corrected(["I've moved your ski days to Friday through Sunday."], moved);
  const off = turn("It's off.", { type: "cancel_planned_activity", id });
  kept(["The ski days are off.", "I've taken the ski trip off your calendar.", "Ski trip cancelled."], off);
});

test("a dated event of theirs holds its own day", (t) => {
  clock(t);
  lives({});
  plan({ ...MAYBE, sport: "hiking", stay: undefined, start_date: "2031-01-25" });
  repo.addContextEvent({ kind: "life_event", title: "Hike day with the walking group", start_date: "2031-01-17" });
  kept(["Your hike day is Friday.", "Your hike day is Saturday."]);
  corrected(["Your hike day is Sunday."]);
});
