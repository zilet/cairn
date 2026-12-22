// The allergy guard reads dishes, not only the allergen's own name: the US 9 and the EU 14.
import assert from "node:assert/strict";
import { test } from "node:test";
import { repo } from "./_seed.js";
import { foodIdeaGuard } from "../dist/repo/food-guard.js";
import { assertMealAllergenSafe, mayHoldAllergen, withSafeVersions } from "../dist/repo/nutrition-safety.js";

const blocks = (allergy, dish) => {
  try {
    assertMealAllergenSafe({ name: dish }, allergy, "meal");
    return false;
  } catch {
    return true;
  }
};
const table = (name, rows, want) =>
  test(name, () => {
    const wrong = [];
    for (const [allergy, dishes] of rows)
      for (const dish of dishes.split(", ")) if (blocks(allergy, dish) !== want) wrong.push(`${allergy}: ${dish}`);
    assert.deepEqual(wrong, []);
  });

table(
  "a dish that holds the allergen is caught",
  [
    [
      "milk",
      "Chicken parmesan, Caprese with mozzarella, Greek salad and feta, Iced latte, Kefir smoothie, Palak paneer, Skyr with berries, Tiramisu, Crème fraîche potatoes, Lasagne, Butter chicken, Cheeseburger",
    ],
    ["dairy", "Whey shake, Ricotta toast, Tzatziki wrap, Mac and cheese"],
    ["lactose", "Flat white, Ice cream"],
    ["sesame", "Hummus and carrots, Halva, Baba ganoush, Za'atar flatbread, Everything bagel"],
    [
      "egg",
      "Spinach omelette, Veggie frittata, Quiche Lorraine, Garlic aioli fries, French toast, Shakshuka, Egg whites on toast, Caesar salad",
    ],
    ["eggs", "Omelet, Mayo slaw"],
    [
      "gluten",
      "Penne pasta, Wholegrain bread, Avocado toast, Bagel with lox, Chicken tortilla, Couscous salad, Margherita pizza, Beer, Soy sauce salmon, Overnight oats, Oatmeal with berries, Bulgur bowl, Ramen, Turkey wrap, Beef burrito",
    ],
    ["celiac disease", "Rye toast, Seitan stir fry, Barley soup"],
    ["wheat", "Couscous, Udon noodles, Naan"],
    ["peanuts", "Chicken satay, Pad Thai, PB&J, Peanut noodles, Kung pao chicken, Trail mix"],
    ["tree nuts", "Pesto pasta, Nutella crepes, Marzipan, Mixed nuts, Almond granola, Baklava, Walnuts and apple"],
    ["nuts", "Peanut butter toast, Cashew chicken"],
    [
      "shellfish",
      "Mussels in wine, Clam chowder, Seared scallops, Oysters, Fried calamari, Seafood paella, Garlic prawns, Shrimps, Crab cakes, Grilled octopus",
    ],
    [
      "fish",
      "Salmon sushi, Tuna poke, Caesar salad, Worcestershire steak, Haddock, Sea bass, Swordfish, Smoked trout, Lox bagel, Herring, Sardines on toast",
    ],
    ["seafood", "Grilled salmon, Shrimp tacos"],
    ["soy", "Miso soup, Tofu bowl, Teriyaki chicken, Edamame, Soy milk latte, Tamari rice"],
    ["mustard", "Dijon chicken, Honey mustard salmon"],
    ["celery", "Celeriac mash, Waldorf salad"],
    ["lupin", "Lupini beans"],
    ["sulphites", "Mussels in white wine, Dried apricots"],
    ["cashews", "Cashew chicken, Mixed nuts, Nut butter toast"],
    ["hazelnut", "Nutella toast"],
    ["prawns", "Shrimp stir fry"],
    ["salmon", "Lox bagel, Fish tacos"],
    ["strawberries", "Strawberry yogurt"],
    ["tomatoes", "Pasta marinara, Ketchup"],
    ["corn", "Polenta, Popcorn"],
  ],
  true
);

table(
  "what only sounds like it is not",
  [
    [
      "milk",
      "Oats with coconut milk, Almond milk smoothie, Oat milk latte, Peanut butter toast, Vegan mozzarella pizza crust, Butter bean stew, Butternut squash soup, Soy yogurt with berries, Dairy-free ice cream, Almond butter and apple, Chicken and rice, Coconut yogurt",
    ],
    [
      "gluten",
      "Corn tortillas with chicken, Gluten-free pasta, Rice noodles, Chickpea pasta, Rice cakes, Gluten-free oats, Lettuce wraps, Buckwheat porridge bowl gluten free, Cauliflower pizza, Burrito bowl, Spaghetti squash, Almond flour pancakes, Quinoa salad, Zucchini noodles, Gluten-free soy sauce",
    ],
    ["wheat", "Oatmeal with berries, Barley soup"],
    ["egg", "Eggplant curry, Eggless mayo, Vegan mayo sandwich, Flax egg muffins, Chicken and rice"],
    ["shellfish", "Oyster mushrooms, Chicken paella, Corn chowder, Salmon and rice"],
    ["fish", "Avocado sushi, Shrimp tacos, Chicken bowl, Vegan sushi"],
    ["tree nuts", "Peanut butter toast, Coconut curry, Doughnut, Water chestnuts, Nut-free pesto, Butternut squash"],
    ["peanuts", "Almond butter toast, Doughnuts, Cashew chicken"],
    ["peanut butter", "Cheese toast, Yogurt"],
    ["coconut milk", "Greek yogurt"],
    ["soy", "Chicken and rice with coconut aminos"],
    ["sesame", "Bagel with cream cheese"],
    ["salmon", "Grilled chicken, Shrimp tacos"],
    ["cashews", "Peanut butter toast, Pesto pasta"],
    ["prawns", "Grilled salmon"],
  ],
  false
);

test("a dish that only may hold it: never an idea, and a plan names a safe version", () => {
  const may = [
    ["milk", "Chocolate bar, Mashed potatoes, Overnight oats, Smoothie"],
    ["egg", "Fresh pasta, Burger bun"],
    ["gluten", "Burger, Cereal"],
    ["peanut", "Granola bar"],
    ["tree nuts", "Granola, Energy balls"],
    ["shellfish", "Sushi platter, Pad thai, Tempura"],
    ["soy", "Veggie burger, Protein bar"],
    ["sesame", "Sushi roll, Bagel, Burger bun, Poke bowl"],
  ];
  const wrong = [];
  for (const [allergy, dishes] of may)
    for (const dish of dishes.split(", "))
      if (blocks(allergy, dish) || !mayHoldAllergen([dish], allergy)) wrong.push(`${allergy}: ${dish}`);
  assert.deepEqual(wrong, []);
  const plan = { days: [{ day: "Monday", meals: [{ name: "Bagel and eggs", items: "bagel, eggs" }, { name: "Rice", items: "rice" }] }] };
  const safe = withSafeVersions(plan, "sesame");
  assert.equal(safe.days[0].meals[0].items, "bagel, eggs (use sesame-free bagel)");
  assert.deepEqual(safe.days[0].meals[1], plan.days[0].meals[1]);
  assert.doesNotThrow(() => assertMealAllergenSafe(safe.days[0].meals[0], "sesame", "meal"));
  assert.deepEqual(withSafeVersions(safe, "sesame"), safe, "said once");
  assert.deepEqual(withSafeVersions(plan, "peanuts"), plan);
});

test("more dishes that hold it, and buckwheat, which has no gluten", () => {
  const held = [["egg", "Eggs Benedict, Tamagoyaki"], ["shellfish", "Tom yum, Moules frites, XO sauce noodles"], ["fish", "Kedgeree, Miso soup, Taramasalata"]];
  for (const [allergy, dishes] of held) for (const dish of dishes.split(", ")) assert.ok(blocks(allergy, dish), dish);
  assert.equal(blocks("gluten", "Buckwheat pancakes"), false);
  assert.equal(blocks("gluten", "Buckwheat noodles with wheat"), true);
});

test("a vegan is not offered skyr or a plain protein shake", () => {
  repo.setProfile({ dietary_restrictions: "vegan", allergies: "" });
  const may = foodIdeaGuard();
  assert.deepEqual(["Skyr", "Protein shake", "Pea protein shake", "Tofu scramble"].map((f) => may([f])), [false, false, true, true]);
});
