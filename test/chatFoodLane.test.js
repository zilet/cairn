// Which food messages the cheap capture lane may read, and that a change it is handed lands
// on the entry it is about. The lane saves four fifths of a coach turn, so it takes only what
// is plainly food with nothing open to answer; every doubt is the coach's. Invented messages.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { db, repo, resetTables } from "./_seed.js";
import { classifyChatRoute } from "../dist/chatRouting.js";
import { chatTalkState } from "../dist/chat-routing-runtime.js";
import { isInstantFoodCaptureDecision } from "../dist/chat-intent.js";
import { runQueuedChatTurn } from "../dist/chatTurns.js";
import { chatRouter } from "../dist/routes/chat.js";

beforeEach(() => {
  resetTables("food_notes", "chat_turns", "chat_messages");
  repo.setSettings({ enrich_enabled: false, chat_routing_mode: "adaptive" });
});

const route = (message, talk, photo = false) =>
  classifyChatRoute({
    message,
    has_image: photo,
    recent_food_capture: talk === "receipt" || talk === "asked",
    recent_food_meals: talk === "receipt" || talk === "asked" ? ["lunch"] : [],
    talk,
  });

// [message, talk, lane, photo?]
const TABLE = [
  // plain food, nothing open: read by the capture lane's agent
  ["greek yogurt with honey", "quiet", "capture"],
  ["two boiled eggs", "quiet", "capture"],
  ["a banana", "quiet", "capture"],
  ["bowl of lentil soup", "quiet", "capture"],
  ["chicken wrap and an apple", "quiet", "capture"],
  ["handful of cashews", "quiet", "capture"],
  ["2 slices of rye bread with butter", "quiet", "capture"],
  ["I just finished a big bowl of porridge", "quiet", "capture"],
  ["having a pear", "quiet", "capture"],
  ["eating a bagel with cream cheese", "quiet", "capture"],
  ["snacked on some grapes", "quiet", "capture"],
  ["a banana", "receipt", "capture"],
  // a change to the entry just logged
  ["I only ate half", "receipt", "capture"],
  ["without the cheese", "receipt", "capture"],
  ["no butter on it", "receipt", "capture"],
  ["two slices, not three", "receipt", "capture"],
  ["delete the plum", "receipt", "capture"],
  ["same again", "receipt", "capture"],
  ["one more", "receipt", "capture"],
  ["the portion was bigger, about 300g", "receipt", "capture"],
  ["swap the rice for quinoa", "receipt", "capture"],
  ["make it two", "receipt", "capture"],
  // a photo whose words only say it is a meal
  ["", "quiet", "capture", true],
  ["this is dinner", "quiet", "capture", true],
  ["snack", "quiet", "capture", true],
  ["post-run plate", "quiet", "capture", true],
  // the same words with something open
  ["two boiled eggs", "asked", "coach"],
  ["a banana", "open", "coach"],
  ["greek yogurt with honey", "open", "coach"],
  ["make it two", "asked", "coach"],
  ["about 150g", "asked", "coach"],
  ["rice", "asked", "coach"],
  ["yes, the chicken", "asked", "coach"],
  ["I only ate half", "quiet", "coach"],
  ["one more", "open", "coach"],
  ["same again", "quiet", "coach"],
  ["this is dinner", "asked", "coach", true],
  // one word is a topic, not a meal
  ["rice", "quiet", "coach"],
  ["eggs", "receipt", "coach"],
  // a question, with its mark or without
  ["had two eggs, is that enough protein?", "quiet", "coach"],
  ["greek yogurt with honey, good before a run?", "quiet", "coach"],
  ["a banana now or after", "quiet", "coach"],
  ["chicken wrap, thoughts", "quiet", "coach"],
  ["can I still have dessert", "receipt", "coach"],
  ["without the cheese?", "receipt", "coach"],
  ["is this enough protein?", "quiet", "coach", true],
  ["how is my squat here", "quiet", "coach", true],
  ["what should I order from this menu", "quiet", "coach", true],
  // how the body took it, a condition, a medicine
  ["had yogurt and my stomach hurts", "quiet", "coach"],
  ["ate prawns, now my throat is itchy", "quiet", "coach"],
  ["just crackers today, feeling nauseous", "quiet", "coach"],
  ["two eggs, threw up after", "quiet", "coach"],
  ["had a bagel, bloated again", "quiet", "coach"],
  ["toast, still have a fever", "quiet", "coach"],
  ["crackers for morning sickness, 9 weeks pregnant", "quiet", "coach"],
  ["had juice because my sugar was low", "quiet", "coach"],
  ["had cheese, I'm breastfeeding", "quiet", "coach"],
  ["banana with my ibuprofen", "quiet", "coach"],
  ["peanut butter toast, I'm allergic to nuts right?", "quiet", "coach"],
  ["had a whole cake, binged again", "quiet", "coach"],
  ["soup, my knee is swollen", "quiet", "deep"],
  ["had grapefruit with my statin", "quiet", "deep"],
  ["had crackers, headache all day", "quiet", "coach", true],
  // inside plan talk
  ["I'll have oats before the long run tomorrow", "quiet", "coach"],
  ["planning pasta tonight before the race", "quiet", "coach"],
  ["chicken for dinner this week", "quiet", "coach"],
  ["want to eat more fish", "quiet", "coach"],
  ["skip lunch before intervals", "quiet", "coach"],
  ["swap the tempo for easy", "receipt", "coach"],
  ["drop the second set", "receipt", "coach"],
  ["no run today", "receipt", "coach"],
  ["I finished three", "receipt", "coach"],
  ["swap squats for lunges", "receipt", "coach"],
  ["two more weeks", "receipt", "coach"],
  // about something the coach said, or someone else's plate
  ["I told you no dairy", "receipt", "coach"],
  ["shared a pizza with friends", "quiet", "coach"],
  ["skipped breakfast", "quiet", "coach"],
  // a language the vocabulary does not have
  ["hoy comí arroz con pollo", "quiet", "coach"],
  ["zum Frühstück zwei Eier", "quiet", "coach"],
  ["pojeo sam jabuku", "quiet", "coach"],
];

test("the table is wide enough to mean something", () => {
  assert.ok(TABLE.length >= 60, `${TABLE.length} rows`);
});

for (const [message, talk, lane, photo = false] of TABLE)
  test(`${JSON.stringify(message)}${photo ? " + photo" : ""} (${talk}) -> ${lane}`, () => {
    const decision = route(message, talk, photo);
    assert.equal(decision.lane, lane, decision.reason_codes.join(","));
    // Nothing this change sends down is filed unread: only the lanes above run with no agent.
    if (decision.reason_codes.includes("food_statement"))
      assert.equal(isInstantFoodCaptureDecision(decision, message), false);
    // The body's words never reach a lane nobody reads, whoever asks the classifier.
    if (lane === "coach" && !photo)
      assert.equal(isInstantFoodCaptureDecision(classifyChatRoute({ message }), message), false);
  });

test("a caller that does not say where the talk stands gets no new route", () => {
  for (const [message, , , photo = false] of TABLE)
    assert.ok(
      !classifyChatRoute({ message, has_image: photo, recent_food_capture: true }).reason_codes.includes(
        "food_statement"
      )
    );
});

// ---------- the coach's, whatever the food beside it ----------

const STAYS_WITH_COACH = {
  "a request to change training": [
    "swap Thursday's run, I had a big lunch",
    "move legs to Friday, had pizza last night",
    "had a huge dinner, push my long run back a day",
    "skip squats today, I only had a banana",
    "I had two burgers so make tomorrow's session shorter",
    "ate late, can we do intervals on Saturday instead",
    "had pasta, cancel tonight's workout",
    "log a banana and build me a push session",
    "build me a push session and log a banana",
    "add my long run to Sunday, had oats already",
    "add my long run to Sunday",
    "no run tomorrow, had too much pizza",
    "had soup, I'd rather ride on Wednesday",
    "had a big breakfast, give me an easier leg day",
  ],
  "a complaint about what was logged": [
    "no, I said I had oats",
    "you logged it twice",
    "that's not what I ate",
    "that's wrong, I never ate that",
    "you put the eggs in twice",
    "the rice is there twice",
    "I told you I had salmon",
    "you forgot the toast",
    "you got the chicken wrong",
    "it's a duplicate",
    "I didn't eat that",
    "that isn't right, I had soup",
    "why did you log a pizza",
    "I already told you about lunch",
  ],
  "a question beside food, with no mark": [
    "had soup, does that fit",
    "had two eggs and toast, is that enough",
    "ate a burger, how much protein is left",
    "had pasta. can I still have dessert",
    "had a bagel, what about dinner",
    "had oats, will that do before intervals",
    "chicken and rice for lunch, thoughts",
    "had salmon, any good",
    "had a banana, was that too early",
    "had yogurt, wondering if it fits my target",
    "had rice and beans, do I need more protein",
    "had pizza, ok or not",
  ],
};
for (const [kind, messages] of Object.entries(STAYS_WITH_COACH))
  for (const message of messages)
    test(`${kind}: ${JSON.stringify(message)}`, () => {
      for (const talk of ["quiet", "receipt", undefined]) {
        const decision = route(message, talk);
        assert.notEqual(decision.lane, "capture", `${talk}: ${decision.reason_codes.join(",")}`);
        assert.equal(isInstantFoodCaptureDecision(decision, message), false);
      }
      assert.notEqual(classifyChatRoute({ message, recent_food_capture: true }).lane, "capture");
      assert.equal(isInstantFoodCaptureDecision(classifyChatRoute({ message }), message), false);
    });

test("a log that only looks like one of those is still a log", () => {
  for (const message of [
    "had a banana before my run",
    "had a gel during the ride",
    "had chicken legs and rice",
    "had two eggs and toast",
    "had pasta, which was great",
    "had soup when I got home",
    "had a banana, can you log it",
    "had eggs twice today",
    "log my run, 5k in 28 minutes",
    "add my run, 5k",
    "ran 5k and had a banana",
    "had a protein bar after training",
  ])
    assert.equal(route(message, "quiet").lane, "capture", message);
  for (const message of ["No not the snack. This is lunch", "I had 75g of it", "make it 200g", "actually it was 200g"])
    assert.equal(route(message, "receipt").lane, "capture", message);
});

test("bread in French is not a pain", () => {
  for (const message of [
    "deux tranches de pain",
    "du pain et du beurre",
    "un pain au chocolat",
    "j'ai mangé le pain",
    "pain complet avec du fromage",
  ])
    assert.notEqual(route(message, "quiet").lane, "deep", message);
  for (const message of [
    "knee pain since Monday",
    "pain in my shoulder",
    "had toast, still in pain",
    "du pain ce matin, but the knee pain is back",
    "a sharp pain after lunch",
  ])
    assert.equal(route(message, "quiet").lane, "deep", message);
});

// ---------- where the talk stands ----------

const say = (role, content, minutesAgo, meta = null) => {
  const row = repo.addChatMessage(role, content, null, meta);
  db.prepare("UPDATE chat_messages SET created_at = datetime('now', ?) WHERE id = ?").run(
    `-${minutesAgo} minutes`,
    row.id
  );
};
const RECEIPT = { routing: { lane: "capture" }, applied: [{ type: "log_food", result: { id: 1 } }] };

test("the talk is quiet, just logged, open, or waiting for an answer", () => {
  assert.equal(chatTalkState(), "quiet");
  say("assistant", "Tomorrow is an easy day.", 90);
  assert.equal(chatTalkState(), "quiet");
  say("assistant", "Tomorrow is an easy day.", 20);
  assert.equal(chatTalkState(), "open");
  say("assistant", "Logged your lunch.", 5, RECEIPT);
  assert.equal(chatTalkState(), "receipt");
  say("assistant", "Logged your lunch. How big was the bowl?", 5, RECEIPT);
  assert.equal(chatTalkState(), "asked");
  say("assistant", "What did you have for lunch? Take your time.", 5 * 60);
  assert.equal(chatTalkState(), "asked", "a question waits, wherever in the message it was");
  say("assistant", "What did you have for lunch?", 13 * 60);
  assert.equal(chatTalkState(), "quiet");
  say("assistant", "Logged it, and moved the run.", 5, {
    routing: { lane: "capture" },
    applied: [{ type: "log_food" }, { type: "plan_update" }],
  });
  assert.equal(chatTalkState(), "open", "more than a food receipt");
  say("assistant", "Logged your lunch.", 5, { ...RECEIPT, routing: { lane: "coach" } });
  assert.equal(chatTalkState(), "open", "logged in the middle of a talk");
  say("user", "and tomorrow", 1);
  assert.equal(chatTalkState(), "open", "their last message has no reply yet");
});

test("the chat route reads where the talk stands", () => {
  const layer = chatRouter.stack.find((entry) => entry.route?.path === "/" && entry.route.methods.post);
  const post = (message) => {
    let body = null;
    const res = {
      status: () => res,
      json: (value) => {
        body = value;
        return res;
      },
    };
    layer.route.stack[0].handle({ body: { message } }, res);
    return repo.getChatTurn(body.turn.id).routing;
  };
  say("assistant", "What would you eat before it?", 5);
  assert.equal(post("greek yogurt with honey").lane, "coach");
  resetTables("chat_turns", "chat_messages");
  assert.deepEqual(post("greek yogurt with honey").reason_codes, ["food_statement"]);
});

// ---------- the change lands on the right entry ----------

// A stand-in agent that knows only what its prompt says: it finds the entry in CAPTURE DATA.
async function send(message, act) {
  const routing = classifyChatRoute({
    message,
    recent_food_capture: repo.hasRecentFoodNote(),
    recent_food_meals: repo.recentFoodMeals(),
    talk: chatTalkState(),
  });
  const { turn } = repo.createChatRequest({ message, user_content: message, agent: "stub", routing });
  const prompts = [];
  await runQueuedChatTurn(turn.id, {
    supportsStream: () => false,
    resolveReadTransport: () => ({ transport: "prompt_loop" }),
    runAgent: async (_name, prompt) => {
      prompts.push(prompt);
      return { code: 0, raw: act(prompt), stderr: "", usage: {} };
    },
  });
  assert.equal(repo.getChatTurn(turn.id).status, "done");
  return { routing, prompts, reply: repo.listChatMessages(1)[0] };
}
const reply = (text, actions) => `===CAIRN_REPLY===\n${text}\n===CAIRN_ACTIONS===\n${JSON.stringify({ actions })}`;
function entryHolding(prompt, food) {
  assert.match(prompt, /You are handling a fast capture turn/);
  const line = prompt.slice(prompt.indexOf("CAPTURE DATA (bounded")).split("\n")[1];
  const found = JSON.parse(line).today_food.entries.filter((entry) =>
    JSON.stringify(entry.rows ?? entry.summary)
      .toLowerCase()
      .includes(food)
  );
  assert.equal(found.length, 1, `one entry holds ${food}`);
  return found[0];
}
const row = (item, amount, kcal) => ({ item, amount, kcal, protein_g: 5, carbs_g: 10, fat_g: 2, fiber_g: 1 });
const rows = (id) => repo.getFoodNote(id).parsed.ingredients.map((r) => [r.item, r.amount, r.kcal]);

async function twoMeals() {
  const breakfast = repo.addFoodNote("breakfast", "", {
    summary: "Oats and a plum",
    ingredients: [row("Oats", "60 g", 220), row("Plum", "1", 30)],
    kcal: 250,
  });
  const { reply: receipt } = await send("bowl of rice with chicken and cheese", () =>
    reply("Logged your lunch.", [
      {
        type: "log_food",
        meal: "lunch",
        summary: "Chicken and rice bowl",
        ingredients: [row("Rice", "200 g", 260), row("Chicken", "120 g", 200), row("Cheese", "20 g", 80)],
        kcal: 540,
      },
    ])
  );
  assert.equal(repo.listFoodNotes(10).length, 2);
  assert.equal(chatTalkState(), "receipt");
  return { breakfast: breakfast.id, lunch: receipt.meta.applied[0].result.id };
}

test("'without the cheese' takes the cheese off the meal that has it, and nothing else moves", async () => {
  const { breakfast, lunch } = await twoMeals();
  const { routing, prompts } = await send("without the cheese", (prompt) =>
    reply("Took the cheese off.", [
      { type: "update_food_note", id: entryHolding(prompt, "cheese").id, remove_items: ["cheese"] },
    ])
  );
  assert.equal(routing.lane, "capture");
  assert.equal(prompts.length, 1);
  assert.deepEqual(rows(lunch), [
    ["Rice", "200 g", 260],
    ["Chicken", "120 g", 200],
  ]);
  assert.equal(repo.getFoodNote(lunch).parsed.kcal, 460);
  assert.equal(repo.getFoodNote(breakfast).parsed.kcal, 250);
  assert.equal(repo.listFoodNotes(10).length, 2, "no second entry");
});

test("'delete the plum' reaches the earlier meal the plum is in, not the latest one", async () => {
  const { breakfast, lunch } = await twoMeals();
  await send("delete the plum", (prompt) =>
    reply("Took the plum off breakfast.", [
      { type: "update_food_note", id: entryHolding(prompt, "plum").id, remove_items: ["plum"] },
    ])
  );
  assert.deepEqual(rows(breakfast), [["Oats", "60 g", 220]]);
  assert.equal(rows(lunch).length, 3);
  assert.equal(repo.listFoodNotes(10).length, 2);
});

test("'the portion was bigger' and 'swap the rice for quinoa' change the lunch's own rows", async () => {
  const { breakfast, lunch } = await twoMeals();
  await send("swap the rice for quinoa", (prompt) =>
    reply("Swapped.", [
      {
        type: "update_food_note",
        id: entryHolding(prompt, "rice").id,
        remove_items: ["rice"],
        ingredients: [row("Quinoa", "200 g", 240)],
      },
    ])
  );
  assert.deepEqual(
    rows(lunch)
      .map(([item]) => item)
      .sort(),
    ["Cheese", "Chicken", "Quinoa"]
  );
  const { routing } = await send("the portion was bigger, about 300g", (prompt) =>
    reply("Bigger bowl noted.", [
      {
        type: "update_food_note",
        id: entryHolding(prompt, "quinoa").id,
        ingredients: [{ item: "Quinoa", amount: "300 g" }],
      },
    ])
  );
  assert.equal(routing.lane, "capture", "an amended receipt is still a receipt");
  assert.deepEqual(
    rows(lunch).find(([item]) => item === "Quinoa"),
    ["Quinoa", "300 g", 360]
  );
  assert.equal(repo.getFoodNote(breakfast).parsed.kcal, 250);
});

test("the capture lane hands a turn it should not have to the coach, once", async () => {
  await twoMeals();
  const { routing, prompts } = await send("same again", (prompt) =>
    prompt.includes("fast capture turn") ? "===CAIRN_ESCALATE:coach===" : reply("Which one do you mean?", [])
  );
  assert.equal(routing.lane, "capture");
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /ROUTING LANE: coach/);
  assert.equal(repo.listFoodNotes(10).length, 2);
});
