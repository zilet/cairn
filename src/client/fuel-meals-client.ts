// @ts-check
// Fuel — the day's logged meals (docs/V2-PLAN.md wave 2). The view: one quiet row per
// meal (what it was, when, its estimate), which opens into the meal card
// (meal-card-*.ts) where the items are corrected in place, plus a Remove. A meal
// with no items to adjust (a whole-meal entry, an estimate that did not finish)
// opens into a small totals correction instead: what it was, its slot and its
// numbers, protein first, saved with one PUT. A meal still being estimated says so
// and opens into nothing to edit yet. Pure renderers
// over CairnFuelTodayModel's meal models; fuel-meals-controller.ts wires them.
{
  type Meal = ClientFuelMeal;

  function numsHtml(meal: Meal): string {
    const text = CairnFuelTodayModel.mealNumsText(meal);
    if (meal.pending) return `<span class="fuel-meal-nums is-pending">estimating…</span>`;
    return `<span class="fuel-meal-nums">${escHtml(text || "not estimated")}</span>`;
  }

  // What the meal was made of, in portion words ("Baked salmon, one fillet · Jasmine
  // rice, a cup"): read-only, the first few items, the rest counted. The estimator's
  // bracketed working weight is dropped, exactly as the meal card at rest reads it.
  const ITEMS_SHOWN = 3;

  function itemsText(meal: Meal): string {
    const model = (globalThis as { CairnMealCardModel?: CairnMealCardModelApi }).CairnMealCardModel;
    const rows = model?.mealCardRows(meal.note) || [];
    if (!rows.length) return "";
    const words = rows.slice(0, ITEMS_SHOWN).map((row) => {
      const portion = model?.portionWords ? model.portionWords(row.amount) : String(row.amount || "");
      return portion ? `${row.item}, ${portion}` : row.item;
    });
    const more = rows.length - ITEMS_SHOWN;
    return more > 0 ? `${words.join(" · ")} · and ${more} more` : words.join(" · ");
  }

  /** The head's text column: name, meal/time words, the items in portion words. */
  function headMainHtml(meal: Meal): string {
    const items = meal.pending ? "" : itemsText(meal);
    return `<span class="fuel-meal-name">${escHtml(meal.title)}</span>
        ${meal.meta ? `<span class="fuel-meal-meta">${escHtml(meal.meta)}</span>` : ""}
        ${items ? `<span class="fuel-meal-items">${escHtml(items)}</span>` : ""}`;
  }

  // Protein first: it is the anchor. The keys are the PUT /food-notes/:id fields.
  const FIX_FIELDS = [
    ["protein_g", "Protein (g)"],
    ["kcal", "Energy (kcal)"],
    ["carbs_g", "Carbs (g)"],
    ["fat_g", "Fat (g)"],
    ["fiber_g", "Fiber (g)"],
  ] as const;
  const FIX_SLOTS = ["breakfast", "lunch", "dinner", "snack", "meal"] as const;

  function fixValue(value: unknown): string {
    if (value == null || value === "") return "";
    const n = Number(value);
    return Number.isFinite(n) ? String(Math.round(n * 10) / 10) : "";
  }

  /** The slot the correction starts on: one of the five, or the athlete's own label. */
  function fixSlot(meal: Meal): string {
    const lower = meal.slot.toLowerCase();
    return FIX_SLOTS.some((slot) => slot === lower) ? lower : meal.slot || "meal";
  }

  /**
   * The values the totals correction starts from, keyed by its field names. The ONE
   * source for both the rendered form and the controller's "what changed" diff, so a
   * Save sends only the fields the person actually touched.
   */
  function fixFormValues(meal: Meal): Record<string, string> {
    const parsed = meal.note.parsed;
    const values: Record<string, string> = { summary: meal.title, meal: fixSlot(meal) };
    for (const [key] of FIX_FIELDS) values[key] = fixValue(parsed[key]);
    return values;
  }

  /**
   * The totals correction for a settled meal with no items to adjust. The fields
   * start from what is stored; a blank number stays unknown (never a zero).
   */
  function fixFormHtml(meal: Meal): string {
    const id = `fuelMeal${meal.id}Fix`;
    const start = fixFormValues(meal);
    // The athlete's own label (not one of the five) stays an option, chosen.
    const current = start.meal;
    const known = FIX_SLOTS.some((slot) => slot === meal.slot.toLowerCase());
    const slots = [...FIX_SLOTS, ...(known || !meal.slot ? [] : [meal.slot])]
      .map((slot) => {
        const label = CairnFuelTodayModel.mealLabel(slot) || slot;
        const selected = slot === current ? " selected" : "";
        return `<option value="${escAttr(slot)}"${selected}>${escHtml(label)}</option>`;
      })
      .join("");
    const nums = FIX_FIELDS.map(
      ([key, label]) => `<div class="field"><label for="${id}-${key}">${label}</label>
          <input id="${id}-${key}" type="number" inputmode="decimal" min="0" step="any" data-fuel-meal-fix-field="${key}" value="${escAttr(start[key])}"></div>`
    ).join("");
    return `<div class="fuel-meal-fix" data-fuel-meal-fix>
        <div class="field"><label for="${id}-summary">What it was</label>
          <input id="${id}-summary" type="text" maxlength="200" data-fuel-meal-fix-field="summary" value="${escAttr(start.summary)}"></div>
        <div class="field"><label for="${id}-meal">Meal</label>
          <select id="${id}-meal" data-fuel-meal-fix-field="meal">${slots}</select></div>
        <div class="fuel-meal-fix-nums">${nums}</div>
        <div class="fuel-meal-fix-actions">
          <button class="pillbtn pill-accent" type="button" data-fuel-meals-fix>Save</button>
        </div>
      </div>`;
  }

  function fixNoteHtml(meal: Meal): string {
    const words = meal.editable
      ? "No numbers yet. The items are in your words; enter what you know and it counts toward the day."
      : meal.failed
        ? "The estimate for this one didn't finish. Enter what you know and it counts toward the day."
        : "Logged as one whole meal. Its numbers can be corrected here.";
    return `<p class="fuel-meal-note">${words}</p>`;
  }

  function panelBodyHtml(meal: Meal): string {
    const raw = meal.raw ? `<p class="fuel-meal-raw">As logged: “${escHtml(meal.raw)}”</p>` : "";
    // Items with no numbers at all (split from the athlete's words, no estimate ran):
    // the card holds the rows, and the totals correction is where numbers go in.
    const unestimated = meal.editable && meal.kcal == null && meal.protein_g == null;
    const card = meal.editable
      ? `<div class="fuel-meal-card" data-fuel-meal-card></div>${unestimated ? `${fixNoteHtml(meal)}${fixFormHtml(meal)}` : ""}`
      : meal.pending
        ? `<p class="fuel-meal-note" role="status">Still being estimated. Its items appear here once it settles.</p>`
        : `${fixNoteHtml(meal)}${fixFormHtml(meal)}`;
    return `${card}${raw}
      <div class="fuel-meal-actions">
        <button type="button" class="linkbtn" data-fuel-meals-ask>Tell the coach about this meal</button>
        <button class="linkbtn linkbtn-quiet fuel-meal-remove" type="button" data-fuel-meals-remove>Remove this meal</button>
      </div>`;
  }

  /**
   * One meal: a disclosure head over its panel. The panel opens through the grid-rows
   * 0fr→1fr pattern (`.fuel-meal.is-open`), so no height is ever hand-animated and a
   * closed panel is out of the tab order. `enter` settles a just-arrived meal in.
   */
  function mealHtml(meal: Meal, opts: { enter?: boolean } = {}): string {
    const panelId = `fuelMeal${meal.id}Panel`;
    return `<li class="fuel-meal${opts.enter ? " settle-in" : ""}" data-fuel-meal="${meal.id}">
      <button class="fuel-meal-head" type="button" data-fuel-meals-toggle aria-expanded="false" aria-controls="${panelId}">
        <span class="fuel-meal-main">${headMainHtml(meal)}</span>
        ${numsHtml(meal)}
        <span class="fuel-meal-chev" aria-hidden="true">›</span>
      </button>
      <div class="fuel-meal-panel" id="${panelId}"><div class="fuel-meal-panel-in">${panelBodyHtml(meal)}</div></div>
    </li>`;
  }

  function emptyHtml(isToday: boolean): string {
    return isToday ? "" : `<p class="fuel-meals-empty">No meals were logged that day.</p>`;
  }

  function listHtml(meals: readonly Meal[], opts: { isToday?: boolean } = {}): string {
    if (!meals.length) return emptyHtml(opts.isToday !== false);
    const facts =
      typeof CairnEstimateFacts !== "undefined" ? CairnEstimateFacts.html({ className: "fuel-why fuel-estimate-facts" }) : "";
    return `<section class="fuel-meals reveal" style="--i:1" aria-label="Meals logged">
      <h2 class="lbl fuel-meals-title">${opts.isToday === false ? "Logged that day" : "Logged today"}</h2>
      <ul class="fuel-meals-list">${meals.map((meal) => mealHtml(meal)).join("")}</ul>
      ${facts}
    </section>`;
  }

  function errorHtml(): string {
    return `<p class="fuel-meals-empty" role="status">The meals couldn't be read just now.</p>`;
  }

  const CAIRN_FUEL_MEALS = {
    listHtml,
    mealHtml,
    headMainHtml,
    numsHtml,
    fixFormHtml,
    fixFormValues,
    FIX_FIELDS,
    emptyHtml,
    errorHtml,
  };

  Object.assign(globalThis, { CairnFuelMeals: CAIRN_FUEL_MEALS });
}
