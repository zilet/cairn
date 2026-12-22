// WHICH FOODS CARRY AN ALLERGEN, by the names a meal or a recipe uses: the US 9 and the EU 14.
//
// `foods` are the allergen itself and dishes named after it; `hidden` are dishes and sauces that
// usually hold it without saying so. `safe` are phrases that sound like it and are not ("coconut
// milk", "corn tortilla"): they are taken out of the text before it is checked. A dish that only
// sometimes holds it is a `may`: never refused, because a wrong block costs a whole meal.
//
// PURE data. nutrition-safety.ts does the checking.

export interface AllergenGroup {
  label: string;
  /** How a person names this allergy. */
  declarations: string[];
  foods: string[];
  hidden: string[];
  /** Dishes that only may hold it: Cairn's own ideas leave them out, a plan names a safe version. */
  may?: string[];
  /** How a safe version of a dish is named: "sesame-free". */
  free?: string;
  safe?: RegExp;
}

const list = (text: string): string[] =>
  text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

const TWO_WORDS = String.raw`(?: (?!and |with |on |in |or |over )[a-z]+){1,2}`;
const PLANT = String.raw`(?:vegan|plant based|dairy free|non dairy|nondairy)`;
const PLANT_MILK = String.raw`(?:coconut|almond|oat|soy|soya|rice|cashew|hazelnut|hemp|pea|macadamia|flax|walnut|pistachio|tofu)`;

const TREE_NUT_KINDS =
  "almond, cashew, walnut, pecan, pistachio, hazelnut, filbert, macadamia, brazil nut, pine nut, chestnut";
/** What may hold any nut, whichever one it is they react to. */
export const NUT_MIXES = list(
  "mixed nuts, trail mix, nut mix, nut butter, nut roast, praline, nougat, dukkah, baklava, muesli"
);

export const ALLERGEN_GROUPS: AllergenGroup[] = [
  {
    label: "peanut",
    free: "peanut",
    may: list("granola, granola bar, granola bars, energy balls, energy bites, protein bar, protein bars, chocolate bar, thai curry, spring rolls, cereal"),
    declarations: list("peanut, peanuts, groundnut, groundnuts, peanut butter"),
    foods: list("peanut, peanuts, groundnut, groundnuts, monkey nuts, pb and j, pb j, pbj, pb"),
    hidden: list(
      "satay, sate, pad thai, kung pao, gado gado, massaman, dan dan, mixed nuts, trail mix, nut mix, nut butter, mole sauce, mole poblano, reeses, reese s, snickers"
    ),
    safe: /\b(?:peanut|nut) free(?: (?!and |with )[a-z]+){1,2}/g,
  },
  {
    label: "tree nuts",
    free: "nut",
    may: list("granola, granola bar, granola bars, energy balls, energy bites, protein bar, protein bars, chocolate bar, cereal, brownie, brownies, banana bread, carrot cake"),
    declarations: list("tree nut, tree nuts, nut, nuts"),
    foods: list(
      `${TREE_NUT_KINDS}, almonds, cashews, walnuts, pecans, pistachios, hazelnuts, filberts, macadamias, macadamia nuts, brazil nuts, pine nuts, chestnuts, nuts, nut butter, nut milk, nut`
    ),
    hidden: list(
      "pesto, nutella, marzipan, mixed nuts, trail mix, praline, frangipane, baklava, gianduja, nougat, amaretti, amaretto, macaron, macarons, financier, dukkah, romesco, biscotti, bakewell, turron, ferrero rocher, waldorf, nut roast, muesli, korma"
    ),
    safe: /\bnut free(?: (?!and |with )[a-z]+){1,2}|\bwater chestnuts?\b|\btiger nuts?\b|\bnut free\b/g,
  },
  {
    label: "shellfish",
    free: "shellfish",
    may: list(
      "sushi, sushi platter, sushi roll, poke, poke bowl, pad thai, ramen, noodle soup, tempura, fried rice, spring rolls, dumplings, kimchi, thai curry"
    ),
    declarations: list(
      "shellfish, seafood, crustacean, crustaceans, shrimp, shrimps, prawn, prawns, crab, crabs, lobster, lobsters, crayfish, crawfish, langoustine, langoustines, mollusc, molluscs, mollusk, mollusks, oyster, oysters, mussel, mussels, clam, clams, scallop, scallops, squid, calamari, octopus"
    ),
    foods: list(
      "shellfish, seafood, shrimp, shrimps, prawn, prawns, crab, crabs, crabmeat, crabcakes, lobster, lobsters, crayfish, crawfish, langoustine, langoustines, scampi, krill, mussel, mussels, clam, clams, scallop, scallops, oyster, oysters, cockle, cockles, whelk, whelks, conch, abalone, squid, calamari, octopus, cuttlefish, escargot, snails, sea urchin, uni"
    ),
    hidden: list(
      "paella, bouillabaisse, cioppino, gumbo, jambalaya, etouffee, bisque, chowder, california roll, surf and turf, shrimp paste, oyster sauce, frutti di mare, laksa, moules, moules frites, xo sauce, tom yum"
    ),
    safe: /\b(?:oyster|king oyster) mushrooms?\b|\bcrab ?apples?\b|\b(?:chicken|vegetable|veggie|vegan|chorizo|mushroom) (?:paella|gumbo|jambalaya|laksa)\b|\b(?:corn|potato|sweet corn|vegetable|chicken|vegan) chowder\b|\b(?:tomato|vegetable|mushroom|squash|pumpkin|pepper) bisque\b|\b(?:shellfish free|vegan|plant based)(?: (?!and |with )[a-z]+){1,2}/g,
  },
  {
    label: "fish",
    free: "fish",
    may: list("pad see ew, thai curry, green curry, red curry, poke bowl, spring rolls"),
    declarations: list("fish, seafood"),
    foods: list(
      "fish, seafood, salmon, lox, gravlax, tuna, ahi, cod, haddock, halibut, hake, pollock, pollack, plaice, flounder, dover sole, lemon sole, sole fillet, tilapia, trout, herring, kipper, kippers, sardine, sardines, mackerel, anchovy, anchovies, catfish, swordfish, monkfish, whitefish, bluefish, bass, sea bass, seabass, branzino, bream, snapper, grouper, perch, pike, carp, turbot, whiting, mahi mahi, barramundi, sturgeon, arctic char, eel, unagi, bonito, roe, caviar, tobiko, masago, surimi, sushi, sashimi, poke, ceviche, bouillabaisse, cioppino, gefilte, fishcake, fishcakes"
    ),
    hidden: list(
      "caesar, worcestershire, nuoc mam, nam pla, kimchi, pad thai, dashi, tapenade, puttanesca, nicoise, california roll, tonnato, furikake, green goddess, kedgeree, taramasalata, taramosalata, miso soup, tom yum, bouillabaisse"
    ),
    safe: /\b(?:avocado|cucumber|veg|veggie|vegetable|tofu|vegan) (?:sushi|poke|ceviche)\b|\b(?:fish free|vegan|plant based)(?: (?!and |with )[a-z]+){1,2}/g,
  },
  {
    label: "milk/dairy",
    free: "dairy",
    may: list("chocolate, chocolate bar, mashed potato, mashed potatoes, mash, protein bar, protein bars, protein shake, granola bar, granola bars, smoothie, smoothies, overnight oats, veggie burger, burger bun, brioche, scone, scones, meatballs"),
    declarations: list(
      "milk, dairy, lactose, casein, whey, cheese, butter, cream, yogurt, yoghurt, yogourt, milk protein"
    ),
    foods: list(
      "milk, cream, butter, cheese, cheeses, yogurt, yogurts, yoghurt, yoghurts, yogourt, whey, casein, caseinate, ghee, lactose, buttermilk, custard, curds, kefir, skyr, quark, labneh, lebneh, lassi, raita, tzatziki, paneer, parmesan, parmigiano, parmigiana, pecorino, grana padano, mozzarella, burrata, bocconcini, ricotta, mascarpone, feta, halloumi, cheddar, gouda, edam, gruyere, emmental, emmentaler, brie, camembert, provolone, monterey jack, pepper jack, colby, manchego, asiago, havarti, fontina, gorgonzola, roquefort, stilton, cotija, queso, queso fresco, cheesecake, cheeseburger, milkshake, gelato, ice cream, half and half, creme fraiche, dulce de leche, dairy"
    ),
    hidden: list(
      "latte, cappuccino, flat white, cortado, macchiato, mocha, frappuccino, hot chocolate, bechamel, alfredo, carbonara, lasagna, lasagne, pizza, quiche, pesto, caesar, risotto, moussaka, stroganoff, tikka masala, korma, makhani, panna cotta, tiramisu, creme brulee, rice pudding, tres leches, quesadilla, quesadillas, fettuccine alfredo, croissant, croissants, brioche, naan, scone, scones, ranch, gratin, dauphinoise, saag paneer, fondue, french toast, pancakes, pancake, waffles, waffle, crepes, protein bar, protein bars, protein shake, protein powder"
    ),
    safe: new RegExp(
      [
        String.raw`\b${PLANT}${TWO_WORDS}`,
        String.raw`\b${PLANT_MILK} (?:based )?(?:milk|butter|cream|creamer|yogurt|yoghurt|cheese|kefir|ice cream)(?: (?:latte|cappuccino|flat white|cortado|macchiato|mocha|hot chocolate|chia pudding|rice pudding|custard))?\b`,
        String.raw`\b${PLANT_MILK} (?:latte|cappuccino|flat white|mocha)\b`,
        String.raw`\b(?:vegan|plant|plant based|pea|soy|soya|rice|hemp|egg|egg white|beef|collagen) protein (?:bars?|shakes?|powder)\b`,
        String.raw`\b(?:peanut|nut|seed|sunflower|sunflower seed|pumpkin seed|apple|cookie|cocoa|shea|sun) butter\b`,
        String.raw`\bbutter (?:beans?|lettuce)\b|\bcream of (?:tartar|rice|wheat)\b|\bmilk thistle\b|\bbean curds?\b|\bmilkfish\b`,
        String.raw`\bcream crackers?\b|\bpizza (?:dough|base) \(?no cheese`,
      ].join("|"),
      "g"
    ),
  },
  {
    label: "egg",
    free: "egg",
    may: list(
      "fresh pasta, egg noodles, noodles, burger bun, burger buns, veggie burger, veggie burgers, meatballs, meatloaf, ramen, fried rice, gnocchi, protein bar, protein bars, bibimbap, tempura"
    ),
    declarations: list("egg, eggs, egg white, egg whites, egg yolk, egg yolks"),
    foods: list(
      "egg, eggs, albumen, albumin, ovalbumin, mayonnaise, mayo, omelette, omelettes, omelet, omelets, frittata, frittatas, eggnog, meringue, meringues"
    ),
    hidden: list(
      "pad thai, quiche, aioli, hollandaise, bearnaise, french toast, custard, carbonara, shakshuka, huevos rancheros, souffle, creme brulee, tiramisu, flan, pavlova, macaron, macarons, brioche, challah, pancake, pancakes, waffle, waffles, crepe, crepes, caesar, tartar sauce, tartare sauce, remoulade, coleslaw, slaw dressing, eggs benedict, scotch egg, tortilla espanola, spanish tortilla, lemon curd, popover, popovers, yorkshire pudding, benedict, tamagoyaki, tamago"
    ),
    safe: /\b(?:vegan|plant based|egg free|eggless)(?: (?!and |with |on |in |or )[a-z]+){1,2}|\b(?:flax|chia) eggs?\b|\bjust egg\b/g,
  },
  {
    label: "wheat/gluten",
    free: "gluten",
    may: list("burger, burgers, cereal, granola bar, granola bars, protein bar, protein bars, veggie burger, veggie burgers, meatballs, meatloaf, sausage, sausages, miso soup, energy balls, fries, sushi"),
    declarations: list("wheat, gluten, celiac, coeliac, bread, pasta, spelt, semolina"),
    foods: list(
      "wheat, gluten, barley, rye, malt, malted, seitan, spelt, farro, bulgur, bulghur, semolina, durum, kamut, emmer, einkorn, freekeh, triticale, couscous, tabbouleh, bread, breads, breadcrumbs, breaded, toast, sourdough, baguette, ciabatta, focaccia, bagel, bagels, bun, buns, bread roll, dinner roll, pita, pitta, naan, chapati, roti, paratha, tortilla, tortillas, wrap, wraps, flour, pasta, spaghetti, penne, fusilli, rigatoni, linguine, fettuccine, fettucine, tagliatelle, macaroni, orzo, lasagna, lasagne, ravioli, tortellini, cannelloni, noodles, noodle, ramen, udon, crackers, pretzel, pretzels, matzo, matzah, panko, croutons"
    ),
    hidden: list(
      "pizza, calzone, burrito, burritos, quesadilla, quesadillas, sandwich, sandwiches, panini, toastie, croissant, croissants, brioche, muffin, muffins, pancake, pancakes, waffle, waffles, crepe, crepes, french toast, cookie, cookies, biscuit, biscuits, brownie, brownies, cake, cakes, pie, pastry, pastries, doughnut, doughnuts, donut, donuts, scone, scones, biscotti, shortbread, cornbread, quiche, gnocchi, dumpling, dumplings, gyoza, potstickers, wonton, wontons, spring roll, spring rolls, egg roll, egg rolls, tempura, schnitzel, beer, ale, lager, stout, soy sauce, teriyaki, hoisin, granola, muesli, oat, oats, oatmeal, porridge, overnight oats, stuffing, roux, bechamel, moussaka, soba"
    ),
    safe: new RegExp(
      [
        // "Overnight oats (gluten-free)": said after the food.
        String.raw`(?:\b[a-z]+ ){1,3}(?:\| )?gluten free(?= \||$)`,
        String.raw`\bgluten free${TWO_WORDS}(?: (?:tortillas?|bread|crust|pasta))?`,
        String.raw`\bbuckwheat (?:pancakes?|crepes?|galettes?|waffles?|porridge|groats|bowls?|salad)\b`,
        String.raw`\bgf (?!and )[a-z]+(?: (?:toast|bread|pasta|wraps?|tortillas?|buns?|oats))?`,
        String.raw`\b(?:corn|almond flour|cassava|coconut|chickpea|rice) (?:tortillas?|wraps?|tacos?)\b`,
        String.raw`\b(?:almond|coconut|rice|oat|corn|chickpea|gram|tapioca|buckwheat|cassava|potato|cassava|banana|tigernut) flour(?: (?:pancakes?|waffles?|bread|tortillas?|crepes?|muffins?|cookies?|cake|pizza|crust))?\b`,
        String.raw`\b(?:rice|glass|zucchini|courgette|shirataki|konjac|konjaku|sweet potato|kelp|mung bean|cellophane|vermicelli rice|brown rice|spiralized) (?:noodles?|vermicelli|ramen)\b`,
        String.raw`\b(?:chickpea|lentil|red lentil|green lentil|rice|brown rice|corn|quinoa|black bean|edamame|bean) (?:pasta|penne|spaghetti|fusilli|rotini|macaroni|rigatoni|linguine)\b`,
        String.raw`\b(?:rice|corn|crab|fish|salmon|tuna|potato|egg|protein|oat) cakes?\b|\b(?:rice|seed|corn|nut) crackers?\b|\bspaghetti squash\b`,
        String.raw`\b(?:lettuce|collard|cabbage|nori|rice paper|egg|seaweed) (?:wraps?|buns?|rolls?)\b|\b(?:burrito|sushi) bowls?\b|\bcauliflower (?:crust )?(?:pizza|gnocchi|crust)\b`,
        String.raw`\b(?:rice paper|summer|sushi) rolls?\b|\bcoconut aminos\b|\bginger (?:beer|ale)\b|\broot beer\b|\bcottage pie\b|\bshepherd ?s pie\b|\bbeef stout\b|\bmaltodextrin\b`,
      ].join("|"),
      "g"
    ),
  },
  {
    label: "soy",
    free: "soy",
    may: list(
      "veggie burger, veggie burgers, protein bar, protein bars, chocolate bar, burger bun, burger buns, bagel, pad thai, stir fry, ramen, poke bowl, poke, fried rice, dumplings"
    ),
    declarations: list("soy, soya, soybean, soybeans, soy beans, soya beans, tofu, edamame"),
    foods: list(
      "soy, soya, soybean, soybeans, soymilk, tofu, tempeh, edamame, miso, tamari, shoyu, natto, okara, yuba, bean curd, textured vegetable protein, tvp"
    ),
    hidden: list(
      "teriyaki, hoisin, ponzu, yakisoba, sukiyaki, bulgogi, bibimbap, gochujang, doenjang, okonomiyaki, sushi, stir fry sauce"
    ),
    safe: /\bsoya? free(?: (?!and |with )[a-z]+){1,2}/g,
  },
  {
    label: "sesame",
    free: "sesame",
    may: list(
      "bagel, bagels, burger, burgers, burger bun, burger buns, hamburger bun, brioche bun, bun, buns, noodles, noodle bowl, sushi roll, sushi rolls, sushi, poke, poke bowl, stir fry, ramen, granola, crackers, breadsticks, dumplings, bibimbap"
    ),
    declarations: list("sesame, sesame seed, sesame seeds, sesame oil, tahini"),
    foods: list("sesame, tahini, tahina, gomasio, gomashio, benne"),
    hidden: list(
      "hummus, houmous, humus, halva, halvah, baba ganoush, baba ghanoush, zaatar, za atar, everything bagel, everything bagels, everything seasoning, furikake, dukkah, falafel, tahdig sesame"
    ),
    safe: /\b(?:sesame|tahini) free(?: (?!and |with )[a-z]+){1,2}/g,
  },
  {
    label: "mustard",
    free: "mustard",
    may: list("salad dressing, potato salad, burger, burgers, hot dog"),
    declarations: list("mustard"),
    foods: list("mustard, mustards, dijon, dijonnaise, wholegrain mustard"),
    hidden: list("piccalilli, honey mustard, remoulade, vinaigrette, tartar sauce"),
  },
  {
    label: "celery",
    free: "celery",
    may: list("soup, stew, stock, broth, bolognese, potato salad, tuna salad"),
    declarations: list("celery, celeriac"),
    foods: list("celery, celeriac, celery salt"),
    hidden: list("mirepoix, soffritto, sofrito, waldorf, bloody mary, bouillon, stock cube, stock cubes, remoulade"),
  },
  {
    label: "lupin",
    free: "lupin",
    may: list("gluten free pasta, gluten free bread"),
    declarations: list("lupin, lupine, lupini"),
    foods: list("lupin, lupine, lupini, lupin flour"),
    hidden: [],
  },
  {
    label: "sulphites",
    free: "sulphite",
    may: list("dried fruit, balsamic"),
    declarations: list("sulphite, sulphites, sulfite, sulfites, sulphur dioxide, sulfur dioxide"),
    foods: list("sulphite, sulphites, sulfite, sulfites, sulphur dioxide, sulfur dioxide"),
    hidden: list(
      "wine, red wine, white wine, prosecco, champagne, cider, dried apricots, dried apricot, dried fruit, golden raisins, sultanas, wine vinegar, balsamic, glace cherries, maraschino, bottled lemon juice"
    ),
    safe: /\bsul(?:ph|f)ite free(?: (?!and |with )[a-z]+){1,2}|\bunsul(?:ph|f)ured(?: (?!and |with )[a-z]+){1,2}/g,
  },
];

/** What else a single named food goes by in a dish. */
export const FOOD_ALSO: Record<string, string[]> = {
  corn: list(
    "corn, sweetcorn, maize, polenta, grits, popcorn, cornbread, cornstarch, cornflour, corn tortilla, hominy, masa, tortilla chips, nachos, tamales"
  ),
  maize: list(
    "corn, sweetcorn, maize, polenta, grits, popcorn, cornbread, cornstarch, cornflour, hominy, masa, tortilla chips, nachos, tamales"
  ),
  tomato: list(
    "tomato, tomatoes, ketchup, marinara, passata, salsa, pico de gallo, gazpacho, bolognese, pizza, shakshuka, arrabbiata"
  ),
  avocado: list("avocado, avocados, guacamole, guac"),
  chickpea: list("chickpea, chickpeas, garbanzo, garbanzos, hummus, houmous, falafel, gram flour, besan"),
  chocolate: list("chocolate, cocoa, cacao, mocha, brownie, brownies, nutella"),
  cocoa: list("chocolate, cocoa, cacao, mocha, brownie, brownies, nutella"),
  coconut: list("coconut, coconuts, copra"),
  pork: list("pork, bacon, ham, prosciutto, pancetta, chorizo, salami, pepperoni, sausage, lard, guanciale, carnitas"),
  beef: list(
    "beef, steak, burger, burgers, brisket, meatballs, bolognese, ground beef, corned beef, pastrami, ribeye, sirloin"
  ),
  "red meat": list(
    "beef, steak, burger, burgers, brisket, lamb, mutton, pork, bacon, ham, venison, veal, meatballs, bolognese, sausage, red meat"
  ),
  potato: list("potato, potatoes, fries, chips, hash browns, gnocchi, mash, tater tots"),
  pepper: list("pepper, peppers, bell pepper, bell peppers, capsicum, paprika, chili, chilli"),
  eggplant: list("eggplant, eggplants, aubergine, aubergines, baba ganoush, moussaka, ratatouille"),
  aubergine: list("eggplant, eggplants, aubergine, aubergines, baba ganoush, moussaka, ratatouille"),
  banana: list("banana, bananas, plantain, plantains"),
  barley: list("barley, malt, malted, beer, ale, lager, stout"),
  rye: list("rye, pumpernickel, ryvita"),
  oat: list("oat, oats, oatmeal, porridge, granola, muesli, oat milk"),
  oatmeal: list("oat, oats, oatmeal, porridge, granola, muesli, oat milk"),
  berry: list(
    "berry, berries, strawberry, strawberries, raspberry, raspberries, blueberry, blueberries, blackberry, blackberries, cranberry, cranberries, acai"
  ),
  citrus: list(
    "citrus, orange, oranges, lemon, lemons, lime, limes, grapefruit, clementine, clementines, mandarin, tangerine, yuzu"
  ),
  legume: list(
    "legume, legumes, lentil, lentils, chickpea, chickpeas, bean, beans, pea, peas, peanut, peanuts, soy, tofu, edamame, hummus, dal, lupin"
  ),
  honey: list("honey, honeycomb"),
};

/** One nut or one fish they name: that one, and the mixes and plain words it hides in. */
export const NUT_KINDS = list(TREE_NUT_KINDS);
export const NUT_DISHES: Record<string, string[]> = {
  hazelnut: list("nutella, gianduja, ferrero rocher"),
  almond: list("marzipan, frangipane, amaretti, amaretto, macaron, macarons, financier, bakewell, romesco, turron"),
  "pine nut": list("pesto"),
  cashew: list("korma, cashew cheese"),
  pistachio: [],
  walnut: list("waldorf"),
};
export const FISH_KINDS = list(
  "salmon, tuna, cod, haddock, halibut, tilapia, trout, herring, bass, sea bass, catfish, snapper, sardine, mackerel, anchovy"
);
export const FISH_DISHES: Record<string, string[]> = {
  salmon: list("lox, gravlax"),
  tuna: list("ahi, nicoise, tonnato"),
  anchovy: list("caesar, worcestershire, tapenade, puttanesca, green goddess"),
};
