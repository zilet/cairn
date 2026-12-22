// Whose protein number is it (src/repo/protein-origin.ts). Every history here is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import "./_seed.js";
import { namedProtein, proteinOrigin } from "../dist/repo/protein-origin.js";

let id = 0;
const row = (date, source, protein_g, note = null) => ({ id: ++id, date: `2031-${date}`, source, protein_g, note });
const chat = (words) => `Set in chat: "${words}"`;
const who = (...rows) => {
  const r = proteinOrigin(rows);
  return r && [r.origin, r.protein_g, r.why];
};

test("no rows, or no protein on any, is no answer", () => {
  assert.equal(proteinOrigin([]), null);
  assert.equal(proteinOrigin([row("01-01", "user", null, chat("calories to 2300"))]), null);
});

test("a check-in's protein carried through calorie edits is still Cairn's advice", () => {
  assert.deepEqual(
    who(
      row("01-05", "checkin", 142, "Protein up a little while you lose weight."),
      row("02-02", "user", 142, chat("keep my target at 2,310 kcal")),
      row("02-20", "user", 142, chat("let's do the recommended way"))
    ),
    ["advised", 142, "agreed"]
  );
});

test("their own words with a protein number are theirs, and stay theirs", () => {
  const said = row("01-10", "user", 155, chat("set calories to 2200 and protein to 155 g"));
  assert.deepEqual(who(row("01-01", "checkin", 142), said), ["stated", 155, "own_words"]);
  assert.deepEqual(who(said, row("02-01", "user", 155, chat("calories to 2100 please"))), ["stated", 155, "own_words"]);
  assert.deepEqual(who(said, row("02-01", "checkin", 155, "Calories down a little.")), ["stated", 155, "own_words"]);
});

test("naming a number Cairn already used still makes it theirs, unless they are agreeing", () => {
  const earlier = row("01-01", "checkin", 142);
  assert.equal(who(earlier, row("01-10", "user", 142, chat("I want 142 g of protein, always")))[0], "stated");
  assert.deepEqual(who(earlier, row("01-10", "user", 142, chat("ok, 142 g protein as you suggested"))), [
    "advised",
    142,
    "agreed",
  ]);
  assert.equal(who(row("01-10", "user", 142, chat("go with your recommended 142 protein")))[0], "advised");
  assert.equal(who(row("01-10", "user", 142, chat("not your recommended number, 142 protein")))[0], "stated");
});

// Cairn's number, carried for months through words that are about calories.
const LONG_HISTORY = [
  row("01-06", "coach-confirmed", 158, "Agreed with the coach."),
  row("02-03", "checkin", 158, "Calories down a little."),
  row("03-02", "checkin", 158, "Holding steady."),
  row("04-01", "user", 158, chat("lets eat a bit more on run days")),
  row("04-20", "user", 158, "Moving calories up to 2,480 for the training weeks, keeping 158 g protein"),
];

test("words that only carry Cairn's number leave it Cairn's, and agreeing hands it back", () => {
  assert.deepEqual(who(...LONG_HISTORY), ["advised", 158, "carried_forward"]);
  const agreed = row("05-11", "user", 158, chat("ok lets do the best and recommended way"));
  assert.deepEqual(who(...LONG_HISTORY, agreed), ["advised", 158, "agreed"]);
  const newest = row("05-30", "user", 158, chat("keep my target at 2,390 kcal"));
  assert.deepEqual(who(...LONG_HISTORY, agreed, newest), ["advised", 158, "agreed"]);
  for (const words of [
    "still 158 g protein, calories 2300",
    "2300 kcal with 158g protein",
    "same protein at 158, just fewer calories",
    "I want 2300 kcal and 158 g of protein as before",
    "I want to keep 158 g protein",
    "set 2300 kcal no matter what, holding 158 g protein",
    "don't lower my calories, keep protein 158",
    "as always, 158 g protein at my usual",
  ])
    assert.equal(who(...LONG_HISTORY, row("05-12", "user", 158, chat(words)))[0], "advised", words);
});

test("a change to a number, or insisting on it, is theirs over the same history", () => {
  for (const [grams, words] of [
    [158, "I want 158 no matter what"],
    [158, "don't lower my protein"],
    [158, "I'd like 158 g of protein, calories down to 2300"],
    [170, "2300 kcal, protein 170 g"],
    [150, "keep calories, put protein at 150"],
  ])
    assert.deepEqual(
      who(...LONG_HISTORY, row("05-12", "user", grams, chat(words))).slice(0, 2),
      ["stated", grams],
      words
    );
  const insisted = row("05-12", "user", 158, chat("I want 158 no matter what"));
  assert.equal(who(...LONG_HISTORY, insisted, row("06-01", "user", 158, chat("calories 2300")))[0], "stated");
  assert.equal(
    who(...LONG_HISTORY, insisted, row("06-01", "user", 158, chat("ok, go the recommended way")))[0],
    "advised"
  );
  // Theirs to begin with: a later yes to a calorie idea does not take it from them.
  const own = row("01-02", "user", 163, chat("protein 163 please"));
  assert.equal(who(own, row("02-01", "user", 163, chat("ok the recommended way")))[0], "stated");
});

test("a calorie edit after their own number moves on when Cairn later changes it", () => {
  assert.deepEqual(
    who(row("01-10", "user", 155, chat("protein 155")), row("02-01", "checkin", 145, "Protein eased.")),
    ["advised", 145, "cairn"]
  );
});

test("a floor that raised their number leaves the word theirs", () => {
  assert.deepEqual(who(row("01-10", "user", 160, chat("set protein to 120 g"))), ["stated", 120, "own_words"]);
});

test("protein they mention having eaten is not a target", () => {
  const checkin = row("01-01", "checkin", 142);
  assert.equal(
    who(checkin, row("01-10", "user", 142, chat("I had 120 g of protein yesterday, set calories to 2100")))[0],
    "advised"
  );
});

test("a number with no words: theirs when new, Cairn's when Cairn used it before", () => {
  assert.deepEqual(who(row("01-10", "manual", 150)), ["stated", 150, "typed_in"]);
  assert.deepEqual(who(row("01-10", "user", 150)), ["stated", 150, "unclear"]);
  assert.deepEqual(
    who(row("01-01", "checkin", 142), row("01-10", "user", 150, chat("protein 150")), row("02-01", "user", 142)),
    ["advised", 142, "carried_forward"]
  );
});

test("a clinician's number wins, and undo gives a number back its old owner", () => {
  assert.deepEqual(who(row("01-01", "clinician", 90), row("01-10", "user", 90, chat("calories 1900"))), [
    "clinician",
    90,
    "clinician",
  ]);
  const said = row("01-01", "user", 155, chat("protein at 155"));
  const moved = row("01-10", "checkin", 145);
  assert.equal(who(said, moved, row("01-11", "undo", 155, "Restored after Undo"))[0], "stated");
  assert.equal(who(row("01-01", "onboard", 130), moved, row("01-11", "undo", 130))[0], "advised");
});

test("rows are read by date, then by id, and a row with no protein is passed over", () => {
  const a = row("01-01", "checkin", 142);
  const b = row("01-01", "user", 155, chat("protein 155"));
  assert.equal(who(b, a)[0], "stated");
  assert.equal(who(a, row("03-01", "user", null, chat("2,000 calories")))[0], "advised");
});

test("the number is read out of plain sentences, never from calories, carbs or a rate", () => {
  assert.equal(namedProtein("160g protein"), 160);
  assert.equal(namedProtein("protein at about 160"), 160);
  assert.equal(namedProtein("set 160 g", 160), 160);
  assert.equal(namedProtein("keep protein, set 2100"), null);
  assert.equal(namedProtein("protein the same, 180 g carbs"), null);
  assert.equal(namedProtein("protein at 1.6 per kg"), null);
  assert.equal(namedProtein("2,150 kcal"), null);
});
