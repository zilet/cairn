// The word readers compile a pattern only when the text holds one of its stems (stem-pattern.ts).
// That check may never cause a miss: every sentence the food-care tests hold, and misspelled forms
// of each, reads the same with it and without it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import "./_seed.js";
import { careStatements } from "../dist/repo/food-care-words.js";
import { stemPattern, stemsOf, withoutStemCheck } from "../dist/repo/stem-pattern.js";

const here = new URL("./", import.meta.url);
const sentences = () => {
  const out = new Set();
  for (const file of ["food-care-sentences", "food-care-oblique"])
    for (const [text] of JSON.parse(readFileSync(new URL(`./fixtures/${file}.json`, here), "utf8"))) out.add(text);
  for (const file of readdirSync(here).filter((name) => /^foodCare.*\.test\.js$/.test(name)))
    for (const [, , text] of readFileSync(new URL(file, here), "utf8").matchAll(
      /(["'`])((?:(?!\1)[^\\\n]|\\.){8,300})\1/g
    ))
      if (text.includes(" ")) out.add(text.replace(/\\(.)/g, "$1"));
  return [...out];
};

/** The slips people make: a letter lost, two swapped, one doubled. */
function misspelled(text, at) {
  const words = text.split(" ");
  const long = words.map((word, i) => [word, i]).filter(([word]) => word.length > 4);
  if (!long.length) return [];
  const [word, i] = long[at % long.length];
  const k = 1 + (at % (word.length - 2));
  const say = (next) => [...words.slice(0, i), next, ...words.slice(i + 1)].join(" ");
  const slips = [
    say(word.slice(0, k) + word.slice(k + 1)),
    say(word.slice(0, k) + word[k + 1] + word[k] + word.slice(k + 2)),
    say(word.slice(0, k) + word[k] + word.slice(k)),
  ];
  return [slips[at % 3]];
}

test("the stem check never changes what is read, typos included", () => {
  const all = sentences();
  assert.ok(all.length > 600, `${all.length} sentences`);
  const texts = all.flatMap((text, i) => [text, ...misspelled(text, i)]);
  const read = () =>
    texts.map((text, i) => {
      const register =
        i % 4 === 0 ? ["first_person", "about_me", "record"] : [["first_person", "about_me", "record"][i % 3]];
      return register.map((r) => JSON.stringify(careStatements(text, r)));
    });
  const checked = read();
  const plain = withoutStemCheck(read);
  const differ = texts.filter((_, i) => checked[i].join() !== plain[i].join());
  assert.deepEqual(differ, []);
  assert.ok(checked.flat().filter((r) => r !== "[]").length > 500, "the sentences do say things");
});

test("stems are what every match must hold", () => {
  assert.deepEqual(stemsOf("^(?:i'm (?:very )?pregnant|with child)$"), [["pregnant", "with child"]]);
  assert.deepEqual(stemsOf("my (?:ckd|kidneys?) \\d+"), [["my "], ["ckd", "kidney"]]);
  assert.deepEqual(stemsOf("colou?r(?:s){0,2}"), [["colo"], ["r"]]);
  assert.deepEqual(stemsOf("(?:dialysis)?[ab]\\d"), []);
  assert.deepEqual(stemsOf("(?!not )(?<=so )ab{2,3}c+"), [["ab"], ["c"]]);
  assert.equal(stemPattern("(?<n>\\d+) weeks").exec("14 weeks").groups.n, "14");
  assert.equal(stemPattern("(?<n>\\d+) weeks").exec("14 days"), null);
});
