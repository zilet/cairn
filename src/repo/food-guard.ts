// WHAT A FOOD IDEA OR A PLANNED MEAL MAY NAME: the meal plan's own allergy and hard-diet guard
// (nutrition-safety.ts), then the foods they said they dislike or that sit badly with them. An idea comes from their own
// log, so it can hold something eaten before an allergy or a change of taste.

import { db } from "../db.js";
import { athleteAllergies, athleteDietaryDeclarations } from "./nutrition.js";
import { assertMealAllergenSafe, assertMealDietarySafe, mayBreakDiet, mayHoldAllergen } from "./nutrition-safety.js";
import { getSettings } from "./settings.js";

const SOMEONE_ELSE =
  /\b(?:wife|husband|partner|spouse|girlfriend|boyfriend|kids?|children|son|daughter|sister|brother|mother|mom|mum|father|dad|friends?|roommate|dog|cat)\b/i;
const DISLIKES =
  /\b(?:dislikes?|hates?|can'?t stand|cannot stand|(?:is )?not a (?:big )?fan of|(?:do|does)(?:n'?t| not) (?:like|enjoy|eat)|won'?t eat|never eats?|(?:is )?sick of|off (?:the )?menu:?)\s+(?:the taste of |any |eating )?([^.;!?\n]+)/gi;
// "Leaves out cottage cheese: it sits badly", and the same said in their own words.
const SITS_BADLY =
  /\bleaves? out ([^.:;!?\n]+): it sits badly|(?:^|[,;] )((?:[a-z'-]+ ){0,2}[a-z'-]+) (?:always |usually |often )?(?:makes? (?:me|them|him|her) (?:feel )?(?:sick|ill|nauseous|bloated)|upsets? (?:my|their|his|her) stomach|(?:doesn't|don't|does not|do not) (?:sit well|agree) with (?:me|them|him|her)|sits? badly with (?:me|them|him|her))/gi;
const LIKES =
  /\b(?:loves?|(?<!n't )(?<!not )(?<!nt )(?:likes?|enjoys?)|is fine with|eats? again|is (?:back )?on)\s+([^.;!?\n]+)/gi;
// "Eggs in the morning", "fish unless grilled": a taste with a condition is not a food to drop.
const CONDITIONAL =
  /\b(?:in the|at|before|after|when|if|unless|except|every|too much|too many|for (?:breakfast|lunch|dinner))\b/i;

const singular = (word: string): string =>
  word.length > 4 && word.endsWith("ies")
    ? `${word.slice(0, -3)}y`
    : word.length > 3
      ? word.replace(/(?:(?<=o|sh|ch|x)es|(?<!s)s)$/, "")
      : word;
/** Lower case, singular, no punctuation: how two mentions of one food are compared. */
export const foodWords = (text: unknown): string =>
  String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .map(singular)
    .join(" ");

function foodsIn(clause: string): string[] {
  const list = clause.split(
    /\b(?:but|because|so|though|although|and (?:likes?|loves?|prefers?|wants?)|, (?:likes?|loves?|prefers?))\b/i
  )[0];
  if (CONDITIONAL.test(list)) return [];
  return list
    .split(/,|\/|&|\b(?:and|or|nor)\b/i)
    .map(foodWords)
    .filter((food) => food.length >= 3 && food.split(" ").length <= 3);
}

/** PURE. Foods they plainly said they dislike, later words over earlier ones (oldest first). */
export function dislikedFoods(statements: readonly (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const statement of statements) {
    for (const sentence of String(statement ?? "")
      .replace(/[’]/g, "'")
      .split(/(?<=[.!?;])\s+|\n+/)) {
      if (SOMEONE_ELSE.test(sentence) || /\b(?:no longer|used to|anymore|any more)\b/i.test(sentence)) {
        // "No longer hates salmon" takes it back; nothing else in such a sentence is a dislike.
        if (/\bno longer (?:dislikes?|hates?)\b/i.test(sentence) && !SOMEONE_ELSE.test(sentence))
          for (const m of sentence.matchAll(DISLIKES)) for (const food of foodsIn(m[1])) out.delete(food);
        continue;
      }
      for (const m of sentence.matchAll(LIKES)) for (const food of foodsIn(m[1])) out.delete(food);
      for (const m of sentence.matchAll(DISLIKES)) for (const food of foodsIn(m[1])) out.add(food);
      for (const m of sentence.matchAll(SITS_BADLY)) for (const food of foodsIn(m[1] ?? m[2])) out.add(food);
    }
  }
  return [...out];
}

const FISH_WORDS = /^(?:fish|seafood|shellfish)$/;

/** PURE. Does this food's text name something they dislike? "Fish" covers the fish by name. */
export function namesDisliked(texts: readonly unknown[], disliked: readonly string[]): boolean {
  const said = texts.map((text) => ` ${foodWords(text)} `);
  return disliked.some((food) => {
    if (said.some((text) => text.includes(` ${food} `))) return true;
    if (!FISH_WORDS.test(food)) return false;
    try {
      assertMealAllergenSafe({ name: texts.join(", ") }, food, "", { byName: true });
      return false;
    } catch {
      return true;
    }
  });
}

function storedDislikes(): string[] {
  const statements: string[] = [];
  try {
    const profile = db.prepare(`SELECT about_me FROM profile WHERE id = 1`).get() as any;
    statements.push(String(profile?.about_me ?? ""));
    statements.push(String(getSettings().meal_prefs ?? ""));
    const rows = db
      .prepare(
        `SELECT content FROM memory WHERE superseded_by IS NULL AND COALESCE(source, '') <> 'reaction-model' ORDER BY id`
      )
      .all() as any[];
    statements.push(...rows.map((row) => String(row.content ?? "")));
  } catch {
    // What could be read is what is honoured.
  }
  return dislikedFoods(statements);
}

/** The planned meals that name a food they leave out: `Monday: Cottage cheese bowl`. */
export function mealsTheyLeaveOut(draft: any): string[] {
  const disliked = storedDislikes();
  if (!disliked.length) return [];
  return (Array.isArray(draft?.days) ? draft.days : []).flatMap((day: any) =>
    (Array.isArray(day?.meals) ? day.meals : [])
      .filter((meal: any) => namesDisliked([meal?.name, itemsText(meal?.items)], disliked))
      .map((meal: any) => `${day?.day}: ${meal?.name}`)
  );
}
const itemsText = (items: unknown): string => (typeof items === "string" ? items : JSON.stringify(items ?? ""));

/** May an idea name these foods? Read once, asked for each idea. */
export function foodIdeaGuard(): (texts: readonly unknown[]) => boolean {
  const allergies = athleteAllergies();
  const diets = athleteDietaryDeclarations();
  const disliked = storedDislikes();
  return (texts) => {
    try {
      const meal = { name: texts.filter(Boolean).join(", "), items: "" };
      assertMealAllergenSafe(meal, allergies, "idea");
      if (mayHoldAllergen(texts, allergies) || mayBreakDiet(texts, diets)) return false;
      assertMealDietarySafe(meal, diets, "idea");
    } catch {
      return false;
    }
    return !namesDisliked(texts, disliked);
  };
}
