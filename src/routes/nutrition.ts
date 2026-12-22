import { mealComposerContext } from "../repo/meal-context.js";
import { Router } from "express";
import fs from "node:fs";
import path from "node:path";
import { draftMealPlan, generateRecipe, nutritionCheckin, swapMealAgentic } from "../coachOps.js";
import {
  acceptMealPlan,
  addFoodNote,
  deleteFoodNote,
  estimateExpenditure,
  frequentFoods,
  getFoodNote,
  getMealPlan,
  nutritionProgress,
  listFoodNotes,
  listMealPlans,
  listMealPlansSummary,
  setMealPlanStatus,
  updateFoodNote,
  updateMealPlanDays,
  USER_TARGET_MAX_KCAL,
  USER_TARGET_MIN_KCAL,
} from "../domain/nutrition/index.js";
import { userSetNutritionTarget } from "../domain/brain/autonomy-service.js";
import { goalPace } from "../repo/goal-pace.js";
import { weightTrendRead } from "../repo/weight-trend.js";
import { nutritionDayRead } from "../repo/fuel-guides.js";
import { fuelingFollowThroughDue, listFuelingFeedback, setFuelingFeedback } from "../repo/fueling.js";
import { ACCEPTED_MIME } from "../uploadMime.js";
import { UPLOADS_DIR } from "../uploadPaths.js";
import { backgroundOp } from "./background-op.js";
import { memoizedRead } from "./response-memo.js";
import { streamEnrichRow } from "./enrich-stream.js";
import { currentUnderfuelingRead } from "../domain/brain/underfueling-service.js";
import { cutQualityRead } from "../repo/cut-quality.js";
import { intakeBand } from "../repo/intake-band.js";
import { fuelIdeasForDay as fuelIdeas } from "../repo/fuel-ideas-day.js";

export const nutritionRouter = Router();

// ---- meal plans ----
// Draft a goal-aware weekly meal plan, then run a bounded self-critique verify
// pass against the lean-safe / longevity floors before persisting (see
// coachOps.draftMealPlan). The persisted plan is the verified draft; `verified`
// carries the "checked against your floors" signal. Verify fails open.
nutritionRouter.post("/coach/mealplan", async (req, res, next) => {
  const { agent, instruction } = req.body ?? {};
  if (backgroundOp(res, "meal_plan", { agent: agent ?? null, instruction }, agent)) return;
  try {
    res.json(await draftMealPlan(agent, instruction));
  } catch (e) {
    // One error path: the shared handler logs it privately and answers the fixed
    // {ok:false,error:'internal error'} envelope instead of leaking e.message.
    next(e);
  }
});

// `?fields=summary` trims to {id, week_of, status, created_at, constraint_state,
// adequate, days:[{day, meals:[{name}]}]} — what a screen actually renders,
// without the full parsed_json/raw_output every row otherwise carries. Additive:
// the default response is unchanged.
nutritionRouter.get("/mealplans", (req, res) => {
  const limit = req.query.limit ? Number(req.query.limit) : 10;
  res.json(req.query.fields === "summary" ? listMealPlansSummary(limit) : listMealPlans(limit));
});

nutritionRouter.get("/mealplans/:id", (req, res) => {
  const plan = getMealPlan(Number(req.params.id));
  if (!plan) return res.status(404).json({ error: "not found" });
  res.json(plan);
});

// ---- adaptive nutrition (T3 / Phase 3A) ----
// Best-effort chosen expenditure with explicit outcome/prior anchors. Read-only;
// powers the calm "Energy Balance" view. ?window= is safely clamped by the domain.
// Memoized on the response freshness key (routes/response-memo.ts): a repeat open
// with nothing logged since answers without re-running the estimator.
nutritionRouter.get("/nutrition/expenditure",
  memoizedRead("nutrition-expenditure", (req) => {
    const window = req.query.window ? Number(req.query.window) : undefined;
    const expenditure = estimateExpenditure(Number.isFinite(window as number) ? (window as number) : 21);
    return {
      ...expenditure,
      underfueling: currentUnderfuelingRead(undefined, { expenditure }),
      cut_quality: cutQualityRead(undefined, { expenditure }),
    };
  })
);

// Goal-pace series behind the motivational weight-progress chart: the canonical
// weigh-in points, the recent-trend line (with a short forward projection), and
// the straight line to the goal. Read-only, null-safe; ?days= clamps to 14–365.
// `read` is the ONE weight-trend read (weight-trend.ts): the rate, the ask, the on-pace
// verdict and the sentence every weight surface prints — a chart draws the series, it
// never re-judges the pace.
nutritionRouter.get("/nutrition/goal-pace", (req, res) => {
  const days = req.query.days ? Number(req.query.days) : undefined;
  res.json(goalPaceResponse(Number.isFinite(days as number) ? (days as number) : 90));
});

/** The goal-pace series with the one weight-trend read beside it (REST and MCP share it). */
export function goalPaceResponse(days = 90) {
  return { ...goalPace(days), read: weightTrendRead() };
}

// GET /nutrition/day's body, shared with the /today fan-in (routes/today-responses.ts).
// The day's food guides (`guides`, repo/fuel-guides.ts) ride beside it: carbs, fat, fiber
// and saturated fat as ranges/floors/ceilings derived from the same target, and the
// weekly omega-3 line. The MCP get_day_intake tool returns the same body.
export function nutritionDayResponse(date: string | undefined) {
  return nutritionDayRead(date);
}

// A calm review of ONE day's logged food: entries stay nullable while legacy
// totals/remaining stay numeric (missing values contribute zero); additive
// `known` flags tell newer clients which nutrient sums are complete. A real
// target adds the gentle "remaining". ?date=YYYY-MM-DD overrides today.
nutritionRouter.get("/nutrition/day", (req, res) => {
  const date = typeof req.query.date === "string" ? req.query.date : undefined;
  // `fuel_demand` rides alongside the log rather than inside getDayIntake: the intake
  // read feeds the coach context, the Brief's fuel signal and the pace gauge, none of
  // which should start carrying a plan projection. The card is the one surface that
  // wants it: a quiet carb-bias line on a big day and the day's carb range, which is
  // fitted INSIDE the target this same read reports — the accepted target and the
  // "remaining" arithmetic are untouched by it.
  res.json(nutritionDayResponse(date));
});

// Meaning-first multi-week recorded-intake read. The domain clamps ?days= to
// 14–90, returns every local calendar day with honest unknowns, names record
// observation density (not full-day completeness), and conditions every target
// comparison/advice on the records reflecting most of the day.
nutritionRouter.get("/nutrition/progress", (req, res) => {
  const days = req.query.days ? Number(req.query.days) : undefined;
  res.json(nutritionProgress(Number.isFinite(days as number) ? (days as number) : 35));
});

// Quiet adaptive-nutrition check-in: medium/high outcome confidence may support
// a bounded change; low confidence is hold-only except for a server-verified
// protective fuel raise from fresh hybrid/fatigue evidence. The agent proposes and
// the server autonomy policy either schedules it for the next food-day boundary or
// holds it under explicit review posture. Most weeks nothing has moved
// (change:false) and no proposal is created. ok:false (status 200) is the
// designed failure signal, mirroring the swap/recipe endpoints.
nutritionRouter.post("/nutrition/checkin", async (req, res, next) => {
  const b = req.body ?? {};
  const window = b.window ? Number(b.window) : undefined;
  if (backgroundOp(res, "nutrition_checkin", { agent: b.agent ?? null, window }, b.agent)) return;
  try {
    res.json(await nutritionCheckin(b.agent, window));
  } catch (e) {
    // One error path: the shared handler logs it privately and answers the fixed
    // {ok:false,error:'internal error'} envelope instead of leaking e.message.
    next(e);
  }
});

// THE ATHLETE'S OWN NUMBER: a direct set of the calorie target, effective today,
// stamped `source: "user"` — the provenance every downstream read (the next check-in's
// `previous`, the fuel card, the goal math) keys off. Every other way a target moves is
// Cairn's, so without this the only lever the athlete holds over a drifting number is
// arguing with the coach about it. The lean-safe kcal/protein floors still run inside
// setNutritionTarget; a number outside 1200-6000 kcal is a 400 with the reason rather
// than a silent clamp, because a typed number quietly changed underneath a person is
// worse than one they were told was refused. Stating a number also SUPERSEDES any
// automated change still waiting for a food-day boundary (`userSetNutritionTarget`) —
// the athlete outranks the machine, so nothing lands on top of their choice tomorrow.
// Body: { target_kcal, protein_g?, carbs_g?, fat_g?, note?, protein_stated? }. `protein_stated: true`
// marks a protein number the person typed themselves; without it a low one is not kept as their
// choice. Returns the saved row.
nutritionRouter.post("/nutrition/target", (req, res) => {
  const b = req.body ?? {};
  const kcal = Number(b.target_kcal);
  if (!Number.isFinite(kcal) || kcal < USER_TARGET_MIN_KCAL || kcal > USER_TARGET_MAX_KCAL) {
    return res
      .status(400)
      .json({ error: `target_kcal must be a number between ${USER_TARGET_MIN_KCAL} and ${USER_TARGET_MAX_KCAL}` });
  }
  try {
    const saved = userSetNutritionTarget({
      target_kcal: kcal,
      protein_g: b.protein_g,
      carbs_g: b.carbs_g,
      fat_g: b.fat_g,
      note: b.note,
      protein_stated: b.protein_stated === true,
    });
    if (!saved) return res.status(400).json({ error: "target could not be saved" });
    res.json(saved);
  } catch (e: any) {
    res.status(400).json({ error: e?.message || "target could not be saved" });
  }
});

// GET /nutrition/fueling-followup's body, shared with the /today fan-in.
export function fuelingFollowupResponse() {
  return { ...fuelingFollowThroughDue(), recent: listFuelingFeedback(14) };
}

// Fueling follow-through. After a nutrition-target change applies, Today quietly offers a
// one-tap "how's fueling feeling?" read on days the athlete logs food, only inside the
// change's 7-day window. Read-only due-check + recent reads; `due:false` is the calm
// common answer, returned at status 200 like the other nutrition reads (never a 404).
nutritionRouter.get("/nutrition/fueling-followup", (_req, res) => {
  res.json(fuelingFollowupResponse());
});

// Save today's (or ?date=) one-tap fueling read. Adherence-neutral; energy/hunger are the
// 1-3 running-low/steady/plenty scale, coerced/clamped at the trust boundary. Returns the
// saved row. Body: { date?, energy, hunger?, note? }.
nutritionRouter.post("/nutrition/fueling-feedback", (req, res) => {
  const b = req.body ?? {};
  const date = typeof b.date === "string" && b.date.trim() ? b.date.trim() : "";
  res.json(setFuelingFeedback(date, { energy: b.energy, hunger: b.hunger, note: b.note }));
});

// Agentic swap of ONE meal in a drafted plan, honoring an optional free-text
// hint ("let's go with fish"). ok:false (status 200) is the designed failure
// signal when the agent returns garbage — the PWA api() helper reads the body
// regardless of status.
nutritionRouter.post("/meal-plans/:id/swap", async (req, res, next) => {
  const b = req.body ?? {};
  const id = Number(req.params.id);
  const plan = getMealPlan(id);
  if (!plan) return res.status(404).json({ error: "not found" });
  if (
    backgroundOp(
      res,
      "meal_swap",
      { agent: b.agent ?? null, id, day: String(b.day ?? ""), meal_index: Number(b.meal_index), hint: b.hint },
      b.agent
    )
  )
    return;
  try {
    res.json(
      await swapMealAgentic(b.agent, {
        plan,
        id,
        day: String(b.day ?? ""),
        mealIndex: Number(b.meal_index),
        hint: b.hint,
      })
    );
  } catch (e) {
    // One error path: the shared handler logs it privately and answers the fixed
    // {ok:false,error:'internal error'} envelope instead of leaking e.message.
    next(e);
  }
});

// Agentic recipe for ONE planned meal, cached on the meal inside parsed_json.
// Cached recipe → instant { ok, recipe, cached:true } unless force. Like the
// swap endpoint, ok:false at status 200 is the designed failure signal.
nutritionRouter.post("/meal-plans/:id/recipe", async (req, res, next) => {
  const b = req.body ?? {};
  const id = Number(req.params.id);
  const plan = getMealPlan(id);
  if (!plan) return res.status(404).json({ error: "not found" });
  const day = String(b.day ?? "");
  const mealIndex = Number(b.meal_index);
  const dayObj = (Array.isArray(plan.parsed?.days) ? plan.parsed.days : []).find(
    (d: any) =>
      String(d?.day ?? "")
        .trim()
        .toLowerCase() === day.trim().toLowerCase()
  );
  const existing = Array.isArray(dayObj?.meals) ? dayObj.meals[mealIndex]?.recipe : undefined;
  if (existing && !b.force) return res.json({ ok: true, recipe: existing, cached: true });
  if (backgroundOp(res, "recipe", { agent: b.agent ?? null, id, day, meal_index: mealIndex }, b.agent)) return;
  try {
    res.json(await generateRecipe(b.agent, { plan, id, day, mealIndex }));
  } catch (e) {
    // One error path: the shared handler logs it privately and answers the fixed
    // {ok:false,error:'internal error'} envelope instead of leaking e.message.
    next(e);
  }
});

// Replace a plan's days array (manual meal reorder/edit). Preserves every other
// parsed_json key (daily_kcal, shopping, notes, ...).
nutritionRouter.put("/meal-plans/:id/days", (req, res) => {
  try {
    const updated = updateMealPlanDays(Number(req.params.id), (req.body ?? {}).days);
    if (!updated) return res.status(404).json({ error: "not found" });
    res.json(updated);
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
});

nutritionRouter.post("/mealplans/:id/:status", (req, res) => {
  const s = req.params.status;
  if (!["accept", "discard"].includes(s)) return res.status(400).json({ error: "bad status" });
  res.json(
    s === "accept" ? acceptMealPlan(Number(req.params.id)) : setMealPlanStatus(Number(req.params.id), "discarded")
  );
});

// ---- food notes (vision happens in the Claude client; this stores the result) ----
// Composer context for meal logging and amendments: the most recent meal within
// 3 hours (across midnight), frequent staple ingredients, and food-estimate facts.
nutritionRouter.get("/nutrition/meal-context", (_req, res) => res.json(mealComposerContext()));

nutritionRouter.get("/food-notes", (req, res) =>
  res.json(listFoodNotes(req.query.limit ? Number(req.query.limit) : 20))
);

// Single food note row, hydrated (poll fallback for watching enrichment_status).
nutritionRouter.get("/food-notes/:id", (req, res) => {
  const f = getFoodNote(Number(req.params.id));
  if (!f) return res.status(404).json({ error: "not found" });
  res.json(f);
});

// Live enrichment status for one food note (Server-Sent Events) — the SSE-first
// path the PWA uses instead of polling; snapshot then transitions, close on
// terminal. EventSource can't set headers, so the PWA reaches this with ?token=.
nutritionRouter.get("/food-notes/:id/stream", streamEnrichRow("food", getFoodNote));

// Optional `date` (YYYY-MM-DD local day) backdates the entry — "I remembered last
// night's dinner" — and optional `eaten_at` ("HH:MM", 24-hour local) states when it
// was eaten. Both omitted keeps the old behavior exactly: today, no time. A date in
// the future or a malformed time is a 400 with the reason, never a silent fallback
// to today (which would file the meal on the wrong day).
nutritionRouter.post("/food-notes", (req, res) => {
  const b = req.body ?? {};
  try {
    res.json(
      addFoodNote(b.meal, b.raw ?? b.text ?? "", b.parsed ?? null, b.image_path, {
        date: b.date,
        eaten_at: b.eaten_at,
        // Strict, and NOT negotiable from the request body: this is the surface a
        // person fills in by hand, so a bad date is worth telling them about. The
        // model-driven lanes (MCP, chat) opt into degrading instead.
        lenient: false,
      })
    );
  } catch (e: any) {
    res.status(400).json({ error: e?.message || "could not log food note" });
  }
});

// Manual correction of a logged food note (fix a macro, rename it, change the meal
// slot, move it to the day it was actually eaten, "I changed my mind"). Stamps
// enrichment terminal so it isn't re-clobbered. 404 on unknown id.
//
// `date` moves the entry to another local day and `eaten_at` corrects the stated
// time (send it blank to unstate a time). Omitting either leaves it alone, so
// correcting a macro never restamps the clock. Same strict validation as the POST.
//
// `ingredients` replaces the meal's ingredient rows (foodCapture.ts row shape, plus an
// optional numeric `grams` per row): add a row, drop a row, change grams — the totals
// are recomputed from the rows deterministically, in this one call, with no agent turn.
// An edit to the estimate (rows, items, summary, any macro) locks the note against a
// late enrichment pass (`person_edited_at`); moving the slot, day or time locks
// nothing. An empty `ingredients` list clears the rows and keeps the meal totals. With
// `ingredients`, the response carries `ingredient_edit` — what the totals could and
// could not follow, with `words` to say when a row's amount changed but the total could
// not move with it.
nutritionRouter.put("/food-notes/:id", (req, res) => {
  try {
    const updated = updateFoodNote(Number(req.params.id), { ...(req.body ?? {}), lenient: false });
    if (!updated) return res.status(404).json({ error: "not found" });
    res.json(updated);
  } catch (e: any) {
    res.status(400).json({ error: e?.message || "could not update food note" });
  }
});

nutritionRouter.delete("/food-notes/:id", (req, res) => res.json(deleteFoodNote(Number(req.params.id))));

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const queryDate = (value: unknown): string | undefined =>
  typeof value === "string" && ISO_DAY.test(value) ? value : undefined;

// The protein anchor and the observed intake band (src/repo/intake-band.ts): where
// the athlete's weight turned, read ONLY off complete logged days plus the bodyweight
// response over the same weeks. An observation — never a target, never a maintenance
// measurement; it bounds energy only and never trims protein. Too few complete days →
// `status:"too_few_days"`, `band:null`, and the words say so. ?date= overrides today.
nutritionRouter.get("/nutrition/intake-band", (req, res) => {
  res.json(intakeBand(queryDate(req.query.date)));
});

// Up to three deterministic ideas for the rest of the day from what the athlete eats
// again and again, each sized as ONE meal of the room left (never sized up), inside the
// observed band, protein first (src/repo/fuel-ideas.ts). Ideas, not a plan: nothing is
// logged or drafted, and no agent turn runs. ?hour= is the device's local hour (the
// meals still ahead, and what is usually eaten now); ?exclude=key,key skips ideas
// already shown ("Another idea"); ?date= overrides today.
nutritionRouter.get("/fuel/ideas", (req, res) => {
  const hour = req.query.hour != null ? Number(req.query.hour) : undefined;
  const exclude =
    typeof req.query.exclude === "string"
      ? req.query.exclude
          .split(",")
          .map((k) => k.trim())
          .filter(Boolean)
          .slice(0, 50)
      : [];
  res.json(
    fuelIdeas(queryDate(req.query.date), {
      hour: Number.isInteger(hour) && (hour as number) >= 0 && (hour as number) <= 23 ? hour : undefined,
      exclude,
    })
  );
});

// One-tap "frequents": the foods most often logged near a time of day (±2h),
// most-frequent first (max 8), with macros carried from the latest occurrence
// when present. ?hour= overrides the server clock (the PWA passes the device
// hour so frequents match the user's local time-of-day, not UTC).
nutritionRouter.get("/frequent-foods", (req, res) => {
  const hour = req.query.hour != null ? Number(req.query.hour) : undefined;
  res.json(frequentFoods(Number.isFinite(hour) ? hour : undefined));
});

// Serve a chat-attached photo back to the PWA. Filename is locked to the
// UUID.ext shape we generate below, so no traversal / no serving arbitrary files.
nutritionRouter.get("/chat-images/:name", (req, res) => {
  const name = String(req.params.name);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|heic|heif)$/i.test(name)) {
    return res.status(400).json({ error: "bad name" });
  }
  const p = path.join(UPLOADS_DIR, name);
  if (!fs.existsSync(p)) return res.status(404).json({ error: "not found" });
  const ext = name.split(".").pop()!.toLowerCase();
  const mime = Object.entries(ACCEPTED_MIME).find(([, e]) => e === ext)?.[0] || "application/octet-stream";
  res.setHeader("Content-Type", mime);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  fs.createReadStream(p)
    .on("error", () => {
      if (!res.headersSent) res.status(500).json({ error: "read failed" });
    })
    .pipe(res);
});
