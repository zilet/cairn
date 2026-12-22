// FOODS THEY LEAVE OUT, AND WHAT THEY HAVE INSTEAD, from their own words: a food they dislike or
// one that sits badly is kept as one plain `memory` line (`source: "food_taste"`), which
// food-guard.ts reads for ideas and meal plans and every prompt already carries.
//
// Two or three alternatives are offered once, foods they already eat first. The one they have on
// two days is kept as a line of its own, and the offer is over. Offers name foods, never numbers.
import { db } from "../db.js";
import { log } from "../log.js";
import { getAppState, setAppStateStrict } from "./app-state.js";
import { namesFood, normalizeCareText } from "./food-care-words.js";
import { dislikedFoods, foodIdeaGuard, foodWords, namesDisliked } from "./food-guard.js";
import { addDaysISO, localDateISO } from "./shared.js";

export const FOOD_TASTE_SOURCE = "food_taste";
const STATE_KEY = "food_swaps";
const EATEN_WINDOW_DAYS = 60;
/** An offer nobody took up is forgotten. */
const OFFER_DAYS = 42;
const DAYS_TO_KEEP = 2;

interface FoodSwap {
  food: string;
  offer: string[];
  on: string;
  /** The reply that offered it has gone out. */
  told: boolean;
}

// Foods that do the same job in a meal. The order is the order they are offered in when none
// of them is in their log.
const STAND_INS: readonly (readonly string[])[] = [
  ["Greek yogurt", "eggs", "skyr", "cottage cheese", "tofu scramble", "protein shake"],
  ["chicken", "turkey", "salmon", "tuna", "lean beef", "tofu", "lentils", "tempeh"],
  ["rice", "potatoes", "oats", "pasta", "quinoa", "bread", "couscous"],
  ["beans", "lentils", "chickpeas", "peas", "edamame"],
  ["broccoli", "spinach", "green beans", "zucchini", "peppers", "carrots", "kale", "cauliflower"],
  ["banana", "berries", "apple", "orange", "grapes", "pear"],
  ["almonds", "walnuts", "peanut butter", "pumpkin seeds", "olive oil", "avocado"],
  ["milk", "soy milk", "oat milk", "kefir"],
];
const SAME_JOB: readonly [RegExp, number][] = [
  [/\b(?:yogh?urt|egg|cheese|skyr|quark)\b/, 0],
  [/\b(?:fish|cod|shrimp|prawn|pork|beef|steak|lamb|meat|ham|sardine|mackerel|tuna|salmon|chicken|turkey|tofu)\b/, 1],
  [/\b(?:bread|toast|oat|oatmeal|rice|pasta|potato|couscous|quinoa)\b/, 2],
  [/\b(?:bean|lentil|chickpea|pea)\b/, 3],
  [/\b(?:nut|almond|cashew|walnut|peanut)\b/, 6],
  [/\bmilk\b/, 7],
];

const swaps = (): FoodSwap[] => {
  try {
    const kept = JSON.parse(getAppState(STATE_KEY) ?? "[]");
    return Array.isArray(kept) ? kept : [];
  } catch {
    return [];
  }
};
const keepSwaps = (next: FoodSwap[]): void => setAppStateStrict(STATE_KEY, JSON.stringify(next.slice(-8)));

/** What they logged, one line of text a day. */
function eatenDays(since: string): string[] {
  const days = new Map<string, string>();
  const rows = db.prepare(`SELECT date, raw_output, parsed_json FROM food_notes WHERE date >= ?`).all(since) as any[];
  for (const row of rows) {
    let parsed: any = null;
    try {
      parsed = JSON.parse(row.parsed_json ?? "null");
    } catch {
      parsed = null;
    }
    const items = Array.isArray(parsed?.ingredients) ? parsed.ingredients.map((i: any) => i?.item) : [];
    const said = items.length ? items : [parsed?.summary ?? row.raw_output];
    days.set(row.date, [days.get(row.date), ...said].filter(Boolean).join(", "));
  }
  return [...days.values()];
}
const daysWith = (days: string[], food: string): number =>
  days.filter((day) => namesDisliked([day], [foodWords(food)])).length;

/** Two or three foods that do the same job, the ones they already eat first. */
export function alternativesFor(food: string, today: string = localDateISO()): string[] {
  const name = foodWords(food);
  const group =
    STAND_INS.findIndex((foods) => foods.some((f) => foodWords(f) === name)) >= 0
      ? STAND_INS.findIndex((foods) => foods.some((f) => foodWords(f) === name))
      : (SAME_JOB.find(([words]) => words.test(name))?.[1] ?? -1);
  if (group < 0) return [];
  const may = foodIdeaGuard();
  const eaten = eatenDays(addDaysISO(today, -EATEN_WINDOW_DAYS) ?? today);
  return STAND_INS[group]
    .filter((f) => !namesDisliked([f], [name]) && may([f]))
    .map((f, order) => ({ f, order, days: daysWith(eaten, f) }))
    .sort((a, b) => b.days - a.days || a.order - b.order)
    .slice(0, 3)
    .map(({ f }) => f);
}

const FOOD = String.raw`((?:[a-z'-]+ ){0,2}[a-z'-]+?)`;
const OFTEN = String.raw`(?: (?:always|usually|often|really|just))*`;
const SICK = String.raw`(?:sick|ill|nauseous|queasy|bloated|gassy|unwell|awful|terrible|rough)`;
// The present tense only: "made me sick on Tuesday" is one bad meal, not a food to leave out.
const SITS_BADLY = [
  `^${FOOD}${OFTEN} makes? me(?: feel)?(?: (?:so|really|very|a bit|kind of))? ${SICK}\\b`,
  `^${FOOD}${OFTEN} (?:upsets?|hurts?|bothers?|bloats?) (?:my (?:stomach|tummy|gut)|me)\\b`,
  `^${FOOD}${OFTEN} (?:gives?|causes?) me (?:gas|bloating|cramps|heartburn|reflux|(?:a )?(?:stomach|tummy) ?(?:ache|pain)s?|diarrh?o?ea|indigestion)\\b`,
  `^${FOOD}${OFTEN} (?:(?:doesn't|don't|does not|do not)(?: really)? (?:sit well|agree) with me|sits? badly(?: with me)?)\\b`,
  `^i (?:can't|cannot) (?:stomach|tolerate|digest) ${FOOD}$`,
].map((p) => new RegExp(p));
const DISLIKES = new RegExp(
  `^i(?:'m)? (?:really |just )?(?:hate|dislike|can't stand|cannot stand|don't like|do not like|don't eat|not a (?:big )?fan of) (?:the taste of |eating )?${FOOD}$`
);
const FINE_AGAIN = [
  new RegExp(`^i (?:like|eat|enjoy) ${FOOD} (?:again|now)$`),
  new RegExp(`^${FOOD} (?:is|are) (?:fine|ok|okay)(?: for me)?(?: again| now)$`),
];

type Said = { food: string; state: "sits_badly" | "dislikes" | "fine" };

function tasteStatements(text: string): Said[] {
  const out: Said[] = [];
  for (const raw of normalizeCareText(text).split(/[.;!\n]+|,? (?:and|but|so|because) (?=i |it |that )|, /)) {
    // A question asks; it says nothing about them.
    if (raw.includes("?")) continue;
    const clause = raw
      .replace(/^(?:\s|(?:ok|okay|also|well|hey|by the way|btw|actually|honestly|yeah|and|but|eating|the)\b)+/, "")
      .trim();
    const hit = (patterns: RegExp[], state: Said["state"]): boolean => {
      const food = patterns
        .map((p) => p.exec(clause)?.[1])
        .find(Boolean)
        ?.trim();
      if (!food || !namesFood(food)) return false;
      out.push({ food, state });
      return true;
    };
    hit(SITS_BADLY, "sits_badly") || hit([DISLIKES], "dislikes") || hit(FINE_AGAIN, "fine");
  }
  return out;
}

const LINE = {
  sits_badly: (food: string) => `Leaves out ${food}: it sits badly with them.`,
  dislikes: (food: string) => `Dislikes ${food}.`,
  fine: (food: string) => `Likes ${food}.`,
};
const remember = (content: string): void => {
  db.prepare(`INSERT INTO memory (content, kind, source, confidence) VALUES (?, 'preference', ?, 3)`).run(
    content,
    FOOD_TASTE_SOURCE
  );
};

/** Learn from words they wrote themselves, and see whether an offered food has stuck. */
export function learnFoodTaste(text: string | null | undefined, date: string = localDateISO()): void {
  try {
    settleSwaps(date);
    for (const { food, state } of tasteStatements(String(text ?? ""))) {
      const known = keptOut().some((f) => f === foodWords(food));
      if (known === (state !== "fine")) continue;
      remember(LINE[state](food));
      const rest = swaps().filter((s) => foodWords(s.food) !== foodWords(food));
      const offer = state === "fine" ? [] : alternativesFor(food, date);
      keepSwaps(offer.length ? [...rest, { food, offer, on: date, told: false }] : rest);
    }
  } catch (error) {
    log.warn("[food-taste] a food could not be kept", { error });
  }
}

const keptOut = (): string[] =>
  dislikedFoods(
    (
      db
        .prepare(`SELECT content FROM memory WHERE superseded_by IS NULL AND source = ? ORDER BY id`)
        .all(FOOD_TASTE_SOURCE) as any[]
    ).map((row) => row.content)
  );

/** A meal they swapped in their plan: what they took is watched like an offer they were made. */
export function noteMealSwap(
  from: string | null | undefined,
  to: string | null | undefined,
  hint?: string | null
): void {
  learnFoodTaste(hint);
  if (!from || !to) return;
  keepSwaps([...swaps(), { food: from, offer: [to], on: localDateISO(), told: true }]);
}

function settleSwaps(today: string): void {
  const open = swaps();
  if (!open.length) return;
  const next = open.filter((swap) => {
    const eaten = eatenDays(swap.on);
    const taken = swap.offer.find((f) => daysWith(eaten, f) >= DAYS_TO_KEEP);
    if (taken) remember(`Has ${taken} in place of ${swap.food}.`);
    return !taken && swap.on >= (addDaysISO(today, -OFFER_DAYS) ?? today);
  });
  if (next.length !== open.length) keepSwaps(next);
}

/** The one offer owed, for the reply being written. Null once it has gone out. */
export function foodSwapRule(): string | null {
  const swap = swaps().find((s) => !s.told);
  if (!swap) return null;
  return `They just said they leave out ${swap.food}. It is already kept out of their food ideas and meal plans. Offer, once and in one short sentence, ${swap.offer.join(", ")} instead (in that order: the first ones are what they already eat). Name foods only, no numbers, no form and no question to answer.`;
}
export function markFoodSwapsTold(): void {
  const open = swaps();
  if (open.some((s) => !s.told)) keepSwaps(open.map((s) => ({ ...s, told: true })));
}
