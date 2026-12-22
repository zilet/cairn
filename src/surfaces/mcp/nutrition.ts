import { z } from "zod";
import {
  acceptMealPlan,
  addFoodNote,
  deleteFoodNote,
  estimateExpenditure,
  frequentFoods,
  getMealPlan,
  listFoodNotes,
  listMealPlans,
  nutritionProgress,
  setMealPlanStatus,
  updateFoodNote,
  updateMealPlanDays,
  USER_TARGET_MAX_KCAL,
  USER_TARGET_MIN_KCAL,
} from "../../domain/nutrition/index.js";
import { goalPace } from "../../repo/goal-pace.js";
import { weightTrendRead } from "../../repo/weight-trend.js";
import { nutritionDayRead } from "../../repo/fuel-guides.js";
import { setFuelingFeedback } from "../../repo/fueling.js";
import { asText, type McpToolRegistrar } from "./shared.js";
import { queueMcpAgentJob } from "./background.js";
import { currentUnderfuelingRead } from "../../domain/brain/underfueling-service.js";
import { userSetNutritionTarget } from "../../domain/brain/autonomy-service.js";
import { cutQualityRead } from "../../repo/cut-quality.js";
import { intakeBand } from "../../repo/intake-band.js";
import { fuelIdeasForDay as fuelIdeas } from "../../repo/fuel-ideas-day.js";

export function registerNutritionTools(server: McpToolRegistrar) {
  server.tool(
    "get_frequent_foods",
    "The foods most often logged near a time of day (±2h), most-frequent first (max 8), with macros carried from the latest occurrence when known. Powers one-tap re-log of the usual foods for this time. Pass `hour` (0-23) to target a specific time; omit to use the server clock.",
    { hour: z.number().int().min(0).max(23).optional() },
    async ({ hour }) => asText(frequentFoods(hour))
  );

  server.tool(
    "draft_meal_plan",
    "Queue a durable goal-aware weekly meal-plan refresh and bounded verification pass. Returns a job immediately; poll get_agent_job. In Lead mode the result announces and becomes current at the next food-day boundary with Undo; review posture keeps a draft. Lean-safe, protein, fiber, and longevity floors always apply.",
    {
      agent: z.string().optional().describe("omit or 'auto' to use the configured rotation"),
      instruction: z.string().optional(),
    },
    async ({ agent, instruction }) => asText(queueMcpAgentJob("meal_plan", { instruction }, agent))
  );

  // ---- adaptive nutrition (T3) ----
  server.tool(
    "get_expenditure",
    "Best-effort daily energy expenditure (TDEE), adherence-neutral and provenance-rich. Preserves the outcome anchor (avg logged intake minus recency-weighted bodyweight trend), then deterministically chooses/blends it with the strongest eligible prior: measured RMR + source-resolved active calories, Garmin total calories, or a profile seed. Returns additive basis/anchors/coverage/provenance fields; confidence remains the outcome-data confidence, so a prior-backed tdee may honestly carry 'none'. Missing days stay absent, future rows are excluded, and window is clamped to 7–90 days. projection_text remains a plain-language goal-pace forecast.",
    { window: z.number().int().optional().describe("days to derive over (default 21)") },
    async ({ window }) => {
      const expenditure = estimateExpenditure(window ?? 21);
      return asText({
        ...expenditure,
        underfueling: currentUnderfuelingRead(undefined, { expenditure }),
        cut_quality: cutQualityRead(undefined, { expenditure }),
      });
    }
  );

  server.tool(
    "nutrition_checkin",
    "Queue a quiet adaptive-nutrition check-in. Returns a job immediately; poll get_agent_job. Meaningful drift may schedule a bounded reversible target change at the next food-day boundary under Lead mode; review posture holds it. Thin logging lowers confidence and cannot itself cut the target.",
    {
      agent: z.string().optional().describe("omit or 'auto' to use the configured rotation"),
      window: z.number().int().optional().describe("days to derive expenditure over (default 21)"),
    },
    async ({ agent, window }) => asText(queueMcpAgentJob("nutrition_checkin", { window }, agent))
  );

  server.tool(
    "set_nutrition_target",
    "Set the athlete's OWN calorie target, effective today — the number they state, not one Cairn derived. Use this only when the athlete says what their target is; a coaching adjustment belongs to nutrition_checkin, which is bounded and reversible. Stamped source 'user', so the next check-in measures its step from this number, and any automated target change still waiting for a food-day boundary is superseded rather than applied on top of it. The lean-safe kcal and protein floors still apply and may raise what lands. Returns the saved row, or { error } when target_kcal falls outside 1200-6000 kcal.",
    {
      target_kcal: z.number().describe(`daily calorie target, ${USER_TARGET_MIN_KCAL}-${USER_TARGET_MAX_KCAL}`),
      protein_g: z.number().optional(),
      protein_stated: z
        .boolean()
        .optional()
        .describe("true only when the athlete said this protein number themselves; then it stands as their own"),
      carbs_g: z.number().optional(),
      fat_g: z.number().optional(),
      note: z.string().optional().describe("why, in the athlete's own words"),
    },
    async ({ target_kcal, protein_g, protein_stated, carbs_g, fat_g, note }) => {
      if (!Number.isFinite(target_kcal) || target_kcal < USER_TARGET_MIN_KCAL || target_kcal > USER_TARGET_MAX_KCAL) {
        return asText({
          error: `target_kcal must be a number between ${USER_TARGET_MIN_KCAL} and ${USER_TARGET_MAX_KCAL}`,
        });
      }
      try {
        return asText(
          userSetNutritionTarget({ target_kcal, protein_g, protein_stated, carbs_g, fat_g, note }) ?? {
            error: "target could not be saved",
          }
        );
      } catch (error: any) {
        return asText({ error: error?.message || "target could not be saved" });
      }
    }
  );

  server.tool(
    "get_goal_pace",
    "The goal-pace series behind the motivational weight-progress chart: { points:[{date,weight_lb}] (canonical weigh-ins, manual beats Garmin), trend:{lb_wk, line:[{date,weight_lb},{date,weight_lb}]|null} (unweighted least-squares slope over the most recent ≤21 days, projected ~28 days out; null under 2 points or a <3-day span), needed:{lb_wk, line:[…]|null} (the straight line from today's weight to goal_weight_lb by goal_date; null with no goal, a past date, or no current weight), goal:{weight_lb,date}, window_days, read }. `read` is the ONE weight-trend read every surface prints: { rate_lb_wk, needed_lb_wk (each rounded once to a tenth), rate_words / needed_words in the athlete's weight unit, verdict on_pace|ahead|behind|steady, line, week_change }. Read-only, null-safe. ?days clamps to 14–365 (default 90).",
    { days: z.number().int().optional().describe("trailing window of weigh-ins to read (default 90, clamped 14–365)") },
    async ({ days }) => asText({ ...goalPace(days ?? 90), read: weightTrendRead() })
  );

  server.tool(
    "get_day_intake",
    "A calm review of ONE day's logged food: { date, totals:{kcal,protein_g,carbs_g,fat_g,fiber_g}, known:{kcal,protein_g,carbs_g,fat_g,fiber_g}, entries:[{id,meal,summary,kcal,protein_g,carbs_g,fat_g,fiber_g,enrichment_status,created_at}], count, target, remaining, fuel_demand, guides }. fuel_demand ({date, demand: light|standard|big, drivers, evidence, carbs}) is how much work the day carries, from the training plan, the week's run intentions and any long ride already logged — a reason to bias carbohydrate toward a big day, NEVER a change to the target and never a judgement about a day already lived. carbs ({tier: light|moderate|high, g_per_kg:{low,high}, grams:{low,high}, basis: within_target|band}) is that day's carbohydrate range from the ACSM/IOC sports-nutrition bands, fitted inside the day's target with protein held (basis within_target) — informational, never compared against what was eaten. Totals and remaining stay numeric for compatibility and entries with unknown nutrients contribute zero, so read the known flags before presenting a total or comparing against a target. target ({kcal,protein_g,mode,average_kcal,day_shift_kcal,day_words}) and remaining are present ONLY when the profile can derive one — else null. target.kcal is the DAY's number: the accepted target (average_kcal, the week's average, unchanged) laid across the week by the planned work (a week already over: by the logged work), about half of each day's cost, inside 15% either way, protein fixed; on today and lived days a session the plan did not carry, or a planned run done clearly longer or shorter, moves that one day; day_words says why, null when the day sits at the average. remaining.kcal is against the day's number. 'remaining', never 'consumed'. target carries carbs_g / fat_g only when the accepted target names them (the athlete's own numbers). guides ({date, day_state: in_progress|complete|partial|nothing_logged, target_kcal, protein_g, guides:[{key: carbs|fat|fiber|saturated_fat|omega_3|sodium|added_sugar, label, kind: range|floor|ceiling|weekly, low_g, high_g, eaten_g (null = unknown, never zero), basis_words, source: yours|derived, lab_led, room, landing, day_shape, eaten_band, words, weekly, why:{made_of, effect, source}}], explain:[{key: protein|energy, label, made_of, effect, source}], pattern}) are the day's food guides derived from the target, bodyweight, the day's work and active lab findings: a range, floor or ceiling in grams, never a must-hit number; protein + the fat floor + the top of the carb range fit inside the kcal target. room is set only while the day is in progress (what is left to place, never a shortfall); landing only on a closed complete day; a partial day says neither. Weekly lines (omega_3 always when readable; sodium / added_sugar only when they lean high on most logged days AND a lab finding makes them relevant) speak in words, never milligrams. why / explain say what each number is made of in the athlete's own weight, what the nutrient does for the goal in force, and the published basis by name. pattern (today only; null under five closed complete days in the last 14) is {since, through, complete_days, title, lines:[{key, label, words}], lever:{key, words, why}|null}: where those days landed against each day's own guides, and the one lever most worth a look, as information and never a verdict. fuel_week ({week_of, average_kcal, week_kcal, logged_extra_kcal, days:[{date, weekday, kcal, shift_kcal, outcome_shift_kcal, work, outcome_work, tag, words, when: past|today|ahead, logged_kcal}], words, sum_words}; null with no target) is the Monday-to-Sunday week the day's number belongs to, each day exactly its own day read's number; the plan's seven numbers add up to week_kcal (seven times the average). logged_kcal is set only on a lived day whose log reads complete (null on a partial or unlogged day: absent, never low) and is a fact beside the day's number, never a grade against it. ?date defaults to the user's local today.",
    { date: z.string().optional().describe("YYYY-MM-DD; defaults to today") },
    // The same shape the REST route returns — MCP ⊆ REST, so the demand read rides
    // alongside the log here too rather than being folded into getDayIntake (which
    // also feeds the coach context, the Brief's fuel signal and the pace gauge).
    async ({ date }) => asText(nutritionDayRead(date))
  );

  server.tool(
    "get_nutrition_progress",
    "A calm multi-week read of recorded intake. Returns a complete chronological local-day series with unlogged days and unknown nutrients as null, explicit record observation density (never proof of full-day capture), confidence capped at observed because no independent completeness signal exists, and target comparisons/advice qualified with 'if these records reflect most of your day'. Nutrient averages/trends use only known values; historical accepted targets stay attached per day; food/fat-quality estimates are sampled, never extrapolated. No streak or blame.",
    { days: z.number().int().optional().describe("trailing days (default 35, safely clamped 14–90)") },
    async ({ days }) => asText(nutritionProgress(days ?? 35))
  );

  server.tool("list_meal_plans", "List recent meal plans.", { limit: z.number().int().optional() }, async ({ limit }) =>
    asText(listMealPlans(limit ?? 10))
  );

  server.tool(
    "get_meal_plan",
    "Get one meal plan by id (hydrated: parsed days/meals/macros).",
    { id: z.number().int() },
    async ({ id }) => asText(getMealPlan(id) ?? { error: "not found", id })
  );

  server.tool(
    "set_meal_plan_status",
    "Accept or discard a drafted meal plan.",
    { id: z.number().int(), status: z.enum(["accepted", "discarded"]) },
    async ({ id, status }) => asText(status === "accepted" ? acceptMealPlan(id) : setMealPlanStatus(id, status))
  );

  server.tool(
    "swap_meal",
    "Queue one meal swap in a drafted plan, honoring an optional hint and the existing kcal/protein guardrails. Returns a job immediately; poll get_agent_job.",
    {
      id: z.number().int().describe("meal plan id"),
      day: z.string().describe("day label as in the plan, e.g. 'Mon'"),
      meal_index: z.number().int().describe("0-based index into that day's meals"),
      hint: z.string().optional().describe("free-text direction for the replacement"),
      agent: z.string().optional().describe("omit or 'auto' to use the configured rotation"),
    },
    async ({ id, day, meal_index, hint, agent }) => {
      if (!getMealPlan(id)) return asText({ error: "not found", id });
      return asText(queueMcpAgentJob("meal_swap", { id, day, meal_index, hint }, agent));
    }
  );

  server.tool(
    "get_meal_recipe",
    "Get a cached recipe immediately, or queue a durable recipe-writing job when absent/forced. Poll get_agent_job for a queued result.",
    {
      plan_id: z.number().int().describe("meal plan id"),
      day: z.string().describe("day label as in the plan, e.g. 'Mon'"),
      meal_index: z.number().int().describe("0-based index into that day's meals"),
      agent: z.string().optional().describe("omit or 'auto' to use the configured rotation"),
      force: z.boolean().optional().describe("regenerate even when a cached recipe exists"),
    },
    async ({ plan_id, day, meal_index, agent, force }) => {
      const plan = getMealPlan(plan_id);
      if (!plan) return asText({ error: "not found", id: plan_id });
      const dayObj = (Array.isArray(plan.parsed?.days) ? plan.parsed.days : []).find(
        (d: any) =>
          String(d?.day ?? "")
            .trim()
            .toLowerCase() ===
          String(day ?? "")
            .trim()
            .toLowerCase()
      );
      const existing = Array.isArray(dayObj?.meals) ? dayObj.meals[meal_index]?.recipe : undefined;
      if (existing && !force) return asText({ ok: true, recipe: existing, cached: true });
      return asText(queueMcpAgentJob("recipe", { id: plan_id, day, meal_index }, agent));
    }
  );

  server.tool(
    "update_meal_plan_days",
    "Replace a meal plan's days array (manual meal reorder/edit). Preserves every other parsed key (daily_kcal, shopping, notes).",
    {
      id: z.number().int(),
      days: z.array(z.any()).describe("[{ day, note?, meals: [{name, items, kcal, protein_g, carbs_g, fat_g}] }]"),
    },
    async ({ id, days }) => asText(updateMealPlanDays(id, days) ?? { error: "not found", id })
  );

  server.tool(
    "log_food_note",
    "Record a meal estimate (e.g. after looking at a plate photo): meal type, description, optional macros. Optionally backdate it with `date` and say when it was eaten with `eaten_at`.",
    {
      meal: z
        .string()
        .describe(
          "meal label (e.g. 'breakfast', 'second lunch', 'protein shake'). A generic/blank value ('', 'meal', 'food') is not treated as a real label: the stored label then falls back to a slot inferred from `eaten_at` (breakfast/lunch/dinner/snack) when a time is given, else 'meal'"
        ),
      raw: z.string().optional().describe("the athlete's own description of what was eaten, verbatim; empty/omitted is stored as an empty string. Non-empty text queues background enrichment (unless enrichment is disabled in settings)"),
      parsed: z.any().optional().describe("pre-parsed macro estimate to store instead of (or ahead of) enrichment, following the foodCapture.ts contract (ingredient rows with quantity, nutrition_pattern bands, confidence/basis); omit to let a raw-text or photo note enrich normally"),
      image_path: z.string().optional().describe("server-relative path to an already-uploaded plate photo to attach to this note; omit for a text-only entry"),
      date: z
        .string()
        .optional()
        .describe(
          "YYYY-MM-DD local day the meal belongs to; defaults to today. Past days up to a year back are fine; a future day is ignored (the entry still records, on today)."
        ),
      eaten_at: z
        .string()
        .optional()
        .describe(
          "Local 24-hour wall-clock time it was eaten, 'HH:MM'. Omit when unknown — an unstated time is normal and nothing needs one. When omitted, a stated meal label sets the slot; when given, it names the meal (breakfast/lunch/dinner/snack) unless a label was stated."
        ),
    },
    // Lenient: a model resolved this "when" from a sentence, so a date it got wrong
    // degrades to today and the meal is still recorded. Losing a food entry over a
    // guessed timestamp is by far the worse failure.
    async (f) => {
      try {
        return asText(
          addFoodNote(f.meal, f.raw ?? "", f.parsed ?? null, f.image_path, {
            date: f.date,
            eaten_at: f.eaten_at,
            lenient: true,
          })
        );
      } catch (error: any) {
        return asText({ error: error?.message || "could not log food note" });
      }
    }
  );

  server.tool(
    "list_food_notes",
    "List recent logged food notes (meal type, description, parsed macros, enrichment status).",
    { limit: z.number().int().optional() },
    async ({ limit }) => asText(listFoodNotes(limit ?? 20))
  );

  server.tool(
    "update_food_note",
    "Correct a logged food note (fix a macro, rename it, change the meal slot, move it to the day it was actually eaten, 'I changed my mind'). Pass the id + any subset of { meal, summary, kcal, protein_g, carbs_g, fat_g, fiber_g, notes, items, ingredients, date, eaten_at }. Coerced/clamped; omitting a field leaves it alone, while passing a macro or the note as null clears the stored value. `ingredients` edits the rows (add, remove, change grams) and recomputes the totals deterministically; a meal-level macro sent in the same call wins over the sum; an empty list (or null) clears the rows and keeps the meal totals. The response then carries `ingredient_edit` (scaled / unestimated / unfollowed rows, and `words` when a changed amount could not move the total). A correction of the estimate (rows, items, summary, any macro) locks the note so a background enricher — queued or already running — can never overwrite it; moving only the meal slot, date or time locks nothing, so a pending estimate still lands. Returns the updated row, or an error when the id is unknown.",
    {
      id: z.number().int().describe("id of the food_notes row to correct, from log_food_note or list_food_notes"),
      meal: z.string().optional().describe("new meal label. Omit to leave it alone; a blank/whitespace-only value is ignored (the stored label is never cleared this way)"),
      summary: z.string().optional().describe("short description of what was eaten, trimmed and capped at 200 characters. Omit to leave it alone; an empty string overwrites the stored summary with an empty string (it is never stored as null)"),
      kcal: z.number().nullable().optional().describe("calories (kcal), clamped to 0-5000 and rounded. Omit to leave it alone; pass null to clear the stored value"),
      protein_g: z.number().nullable().optional().describe("protein in grams, clamped to 0-500 and rounded. Omit to leave it alone; pass null to clear the stored value"),
      carbs_g: z.number().nullable().optional().describe("carbohydrates in grams, clamped to 0-1000 and rounded. Omit to leave it alone; pass null to clear the stored value"),
      fat_g: z.number().nullable().optional().describe("fat in grams, clamped to 0-500 and rounded. Omit to leave it alone; pass null to clear the stored value"),
      fiber_g: z.number().nullable().optional().describe("fiber in grams, clamped to 0-200 and rounded. Omit to leave it alone; pass null to clear the stored value"),
      notes: z.string().nullable().optional().describe("free-text note, trimmed and capped at 500 characters. Omit to leave it alone; pass null to clear the stored note, or an empty string to overwrite it with an empty string"),
      items: z.array(z.string()).optional().describe("replacement list of ingredient/item strings, capped to the first 30 entries at 80 characters each. Omit to leave the stored items alone; this replaces the whole list, it does not merge"),
      ingredients: z
        .array(
          z
            .object({
              item: z.string(),
              amount: z.string().nullable().optional(),
              grams: z.number().positive().nullable().optional(),
              kcal: z.number().nullable().optional(),
              protein_g: z.number().nullable().optional(),
              carbs_g: z.number().nullable().optional(),
              fat_g: z.number().nullable().optional(),
              fiber_g: z.number().nullable().optional(),
              basis: z.string().nullable().optional(),
            })
            .passthrough()
        )
        .nullable()
        .optional()
        .describe(
          "The full replacement list of ingredient rows (send every row that should remain, as returned in parsed.ingredients). Change a row's `grams` and its macros scale from its own estimate; a new row without macros is kept, flagged low confidence, and totals only what is known. The meal totals are recomputed from the rows with no agent turn. Omit to leave the rows alone."
        ),
      date: z
        .string()
        .optional()
        .describe(
          "Move the entry to this YYYY-MM-DD local day — 'that was last night, not this morning'. Omit to leave the day alone. A future day is ignored."
        ),
      eaten_at: z
        .string()
        .nullable()
        .optional()
        .describe(
          "Correct the local 24-hour time it was eaten, 'HH:MM'. Omit to leave it alone; send null or an empty string to unstate a time that was wrong. Correcting the time never renames the meal."
        ),
    },
    // Lenient for the same reason as log_food_note: a bad guess must not cost the
    // correction. Note this never re-infers the meal label from a corrected time —
    // the row already carries a label someone chose.
    async ({ id, ...fields }) => asText(updateFoodNote(id, { ...fields, lenient: true }) ?? { error: "not found", id })
  );

  server.tool("delete_food_note", "Delete a logged food note by id.", { id: z.number().int() }, async ({ id }) =>
    asText(deleteFoodNote(id))
  );

  server.tool(
    "get_intake_band",
    "The protein anchor and the observed intake band: where the athlete's weight turned, read ONLY from days the food log reads complete (partial days are absent, never low) plus the smoothed bodyweight response over the same weeks, pooled across the window (single weeks are too noisy to read on their own). Returns the protein anchor first, the observed kcal range with a confidence word (tentative / observed / strong), the energy ceiling ideas are sized within, the pooled lower/upper intake groups, and the per-week read. An observation — never a target and never a maintenance measurement; it bounds energy only and never trims protein. With too few complete days there is no band and the words say so.",
    { date: z.string().optional().describe("YYYY-MM-DD; defaults to today") },
    async ({ date }) => asText(intakeBand(date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined))
  );

  server.tool(
    "get_fuel_ideas",
    "Up to three deterministic ideas for the rest of the day, built from the athlete's own staples (meals and recurring items logged on several days, never alcohol), each sized as ONE meal of the room left — the room shared across the meals still ahead today, never sized up — inside the observed intake band, protein first; an idea never trades protein away to fit the band. Ideas, never a meal plan and never logged: each carries a `prefill` for the food composer. `today_so_far` is what is logged so far — marked `partial` until the day reads complete, summed over estimated meals only, with unestimated meals counted apart — never the day's total. No agent turn.",
    {
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      hour: z.number().int().min(0).max(23).optional().describe("the local hour, for the meals still ahead and what is usually eaten now"),
      exclude: z.array(z.string()).optional().describe("idea keys already shown, to get different ones"),
    },
    async ({ date, hour, exclude }) =>
      asText(fuelIdeas(date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined, { hour, exclude: exclude ?? [] }))
  );

  server.tool(
    "log_fueling_feedback",
    "Record the athlete's one-tap fueling read for a day — the follow-through after a nutrition-target change: energy on a calm 1-3 running-low/steady/plenty scale, an optional hunger read (1-3), and an optional note. Adherence-neutral. Upserts one row per day and, when an applied target change is still in its 7-day follow-through window, links the answer to it so the next check-in weighs the subjective signal. Returns the saved row.",
    {
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      energy: z.number().int().min(1).max(3).describe("1 running low · 2 steady · 3 plenty"),
      hunger: z.number().int().min(1).max(3).optional().describe("optional appetite read (1-3)"),
      note: z.string().optional(),
    },
    async ({ date, energy, hunger, note }) => asText(setFuelingFeedback(date ?? "", { energy, hunger, note }))
  );
}
