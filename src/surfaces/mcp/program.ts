import { z } from "zod";
import { composeWeek, draftCoachProposal, evolveProgram } from "../../coachOps.js";
import { localToday } from "../../dayread.js";
import {
  applyProposalWithAutonomy,
  buildProgressionWithAutonomy,
  buildRunPlanWithAutonomy,
  getCachedDayRead,
} from "../../domain/brain/index.js";
import { dexaTargeting } from "../../domain/health/index.js";
import {
  advanceBlockWeek,
  applyProposal,
  applySwapByPerson,
  buildSwapProposal,
  createBlock,
  ensureActiveBlock,
  getActiveBlock,
  getEquipmentProfile,
  getPlan,
  getProgramState,
  listBlocks,
  listProposals,
  muscleTrajectoryRead,
  performanceStanding,
  planDayProgression,
  programAdjustments,
  muscleLoadPayload,
  raceBuild,
  runZones,
  setProposalStatus,
  supportWorkRead,
  testWeekDue,
  trainingPlaybook,
  updateBlock,
  weeklyRunPlan,
} from "../../domain/training/index.js";
import { raceDays } from "../../domain/training/race-days.js";
import { saveEquipmentForm } from "../../domain/training/stated-equipment.js";
import { programBalanceRead } from "../../repo/program-balance-read.js";
import { asText, type McpToolRegistrar } from "./shared.js";
import { capabilityWithLadder, flexibleTrainingAgenda } from "../../repo.js";

export function registerProgramTools(server: McpToolRegistrar) {
  server.tool(
    "get_program_state",
    "Adaptive program state — the deterministic read of how the training program is evolving: per-lift est-1RM trend + plateau/stall detection, volume landmarks per muscle, mesocycle position (weeks since deload, ACWR), and endurance trends. The basis for proposing plan evolutions.",
    { date: z.string().optional() },
    async ({ date }) => asText(getProgramState(date))
  );

  server.tool(
    "get_performance",
    "The TRAINING-INTELLIGENCE / performance read — where the user actually STANDS, benchmarked like a coach would: each benchmark lift's CAPACITY as a sex- and age-adjusted percentile/level (beginner→elite) against proven strength standards, VO2max-for-age, the strength IMBALANCES (press vs pull, lower vs upper) to address, the single highest-leverage LEVER, lifts worth RE-TESTING (a heavy low-rep test to re-measure true capacity), a VARIETY nudge (don't run the identical rotation forever), motivational momentum, and a holistic balance line. Percentile/level are recognized reference reads, never a 0-100 score. The athletic counterpart to get_health_standing.",
    { date: z.string().optional() },
    async ({ date }) => asText(performanceStanding(date))
  );

  server.tool(
    "draft_plan_update",
    "Run a coaching agent over recent logs and route the plan update through Cairn's autonomy policy. In Lead mode bounded reversible changes land now or at a natural boundary and structural changes announce first; review posture keeps a draft. Returns the proposal and autonomy outcome.",
    {
      agent: z
        .string()
        .optional()
        .describe("agent name from list_agents; omit or 'auto' to use the configured rotation"),
      instruction: z.string().optional().describe("optional extra guidance"),
    },
    async ({ agent, instruction }) => {
      const result = await draftCoachProposal(agent, instruction);
      return asText({
        proposal: result.proposal,
        autonomy: result.autonomy,
        ok: result.ok,
        agent: result.agent,
        tried: result.tried,
      });
    }
  );

  server.tool(
    "evolve_program",
    "Read the deterministic program-state (per-lift trend + plateau/stall) and draft a plan EVOLUTION — progress what's working, deload/rotate what's stalled, introduce novelty, periodize — then route it through the autonomy layer. Under lead_mode='lead' a bounded, reversible evolution quiet-applies at its natural boundary and a structural restructure announces first (with one-tap Undo); under 'review_everything' it stays a DRAFT to review then apply_proposal. Returns the proposal + the program-state snapshot + the autonomy outcome.",
    {
      agent: z
        .string()
        .optional()
        .describe("agent name from list_agents; omit or 'auto' to use the configured rotation"),
      instruction: z.string().optional().describe("optional extra guidance (e.g. 'focus on my bench plateau')"),
    },
    async ({ agent, instruction }) => {
      const result = await evolveProgram(agent, instruction);
      return asText({
        proposal: result.proposal,
        state: result.state,
        // The autonomy outcome (quiet-applied / announced / left as a reviewable draft under
        // the active lead_mode) — mirrors the REST /program/evolve body so MCP ⊆ REST holds.
        autonomy: result.autonomy,
        ok: result.ok,
        agent: result.agent,
        tried: result.tried,
      });
    }
  );

  server.tool(
    "compose_week",
    "Compose the athlete's FIRST lifting week when they have NO plan at all — strength days only, placed around the runs the run engine builds on their stated run days so the week composes rather than collides (the template repeats, so Sunday is next to Monday: no two hard days back to back across that seam). This is the only producer that can write a week from nothing; apply_progression, apply_run_plan and evolve_program all require an existing plan and no-op without one. Emits a DRAFT `days` restructure and routes it through the autonomy layer, which treats a whole-week restructure as structural — it announces first and lands at a natural boundary with one-tap Undo; under 'review_everything' it stays a DRAFT to review then apply_proposal. Never applies anything itself. Returns { ok:true, proposal, autonomy, days } or the designed { ok:false, error } at 200 — including when a week already exists, where the error points at evolve_program.",
    {
      agent: z
        .string()
        .optional()
        .describe("agent name from list_agents; omit or 'auto' to use the configured rotation"),
      instruction: z
        .string()
        .optional()
        .describe("optional extra guidance (e.g. 'I can only train 3 days and I run on weekends')"),
    },
    async ({ agent, instruction }) => {
      const result = await composeWeek(agent, instruction);
      return asText({
        proposal: result.proposal,
        // The autonomy outcome (announced for a natural boundary, or left as a reviewable
        // draft under the active lead_mode) — mirrors the REST /program/compose-week body
        // so MCP ⊆ REST holds.
        autonomy: result.autonomy,
        ok: result.ok,
        agent: result.agent,
        tried: result.tried,
        ...("days" in result ? { days: result.days } : {}),
        ...("error" in result ? { error: result.error } : {}),
      });
    }
  );

  server.tool(
    "get_active_block",
    "The active periodization block (goal / focus / phase / week N of M), or null. The mesocycle the coach periodizes toward.",
    {},
    async () => asText(getActiveBlock())
  );

  server.tool(
    "list_blocks",
    "List periodization blocks (newest first) with status (active/completed/abandoned).",
    { limit: z.number().int().optional() },
    async ({ limit }) => asText(listBlocks(limit ?? 20))
  );

  server.tool(
    "ensure_active_block",
    "Ensure ONE active periodization block exists — auto-creates a sensible default aligned to the user's goal (strength base, or an endurance-base/peak block sized to an approaching race) when none is running. Idempotent: returns the existing active block untouched if the user is mid-block. Keeps periodization live.",
    {},
    async () => asText(ensureActiveBlock())
  );

  server.tool(
    "create_block",
    "Start a periodization block (a mesocycle with a goal, focus, phase, and week count) so progression is structured rather than random.",
    {
      goal: z.string().optional(),
      focus: z.string().optional().describe("strength | hypertrophy | endurance-base | peak"),
      total_weeks: z.number().int().optional(),
      phase: z.string().optional(),
      week_index: z.number().int().optional(),
    },
    async (block) => asText(createBlock(block))
  );

  server.tool(
    "update_block",
    "Update a periodization block's fields (goal/focus/phase/week_index/total_weeks/status).",
    {
      id: z.number().int().describe("the block's id, from get_active_block or list_blocks"),
      goal: z.string().optional().describe("free-text goal label; clamped to 200 chars"),
      focus: z
        .string()
        .optional()
        .describe(
          "one of strength | hypertrophy | endurance-base | peak; an unrecognized value is silently ignored and the existing focus is kept"
        ),
      phase: z
        .string()
        .optional()
        .describe(
          "one of accumulation | intensification | deload | realization; an unrecognized value is silently ignored and the existing phase is kept"
        ),
      week_index: z
        .number()
        .int()
        .optional()
        .describe(
          "1-based week within the block; use advance_block_week for normal progression, which also transitions the phase"
        ),
      total_weeks: z.number().int().optional().describe("block length in weeks; clamped to a 2-12 range"),
      status: z
        .string()
        .optional()
        .describe(
          "one of active | completed | abandoned; an unrecognized value is silently ignored and the existing status is kept"
        ),
    },
    async ({ id, ...fields }) => asText(updateBlock(id, fields) ?? { error: "not found", id })
  );

  server.tool(
    "advance_block_week",
    "Advance a block to its next week — bumps week_index, transitions the phase per the deload schedule, and auto-completes past the last week. Omit id to advance the active block.",
    { id: z.number().int().optional() },
    async ({ id }) => asText(advanceBlockWeek(id) ?? { error: "no block", id: id ?? null })
  );

  server.tool(
    "get_equipment",
    "The user's persisted equipment/preference profile (free text) + the parsed equipment types. Variation/swap suggestions rank by what they can actually load.",
    {},
    async () => asText(getEquipmentProfile())
  );

  server.tool(
    "set_equipment",
    "Set the user's available equipment / training-preference free text (e.g. 'full gym', 'dumbbells + pull-up bar at home'). Variation suggestions rank by it. Pass empty to clear.",
    { equipment: z.string().nullable().optional() },
    async ({ equipment }) => asText(saveEquipmentForm(equipment ?? null))
  );

  server.tool(
    "get_program_balance",
    "Working-set volume per canonical muscle group over the last 2 weeks, banded against productive-range landmarks (low/productive/high) with a plain-language adherence-skew summary. Tells which groups are due and which are over. `ungrouped` names lifts with logged sets in the window that no muscle group could count (exercise, sets, last_date), with a plain `ungrouped_note`.",
    {},
    async () => asText(programBalanceRead())
  );

  server.tool(
    "get_progression",
    "Per-lift next-session prescription for every STRENGTH item on a plan day: the auto-progression engine reads the latest logged top set + RIR + the lift's trend and proposes the NEXT session's target (overload/hold/deload/vary/introduce) with a one-line plain-words delta and a why. Pass day to specify a day number; omit to default to the plan day today's read points at.",
    { day: z.number().int().optional().describe("plan day number (1–N); omit to default to today's suggested day") },
    async ({ day }) => {
      let dayNumber = day;
      if (dayNumber == null) {
        const cached = getCachedDayRead(localToday());
        const focus = cached?.focus ? String(cached.focus).toLowerCase().trim() : null;
        const days = getPlan();
        const strengthDays = (days as any[]).filter(
          (d: any) => Array.isArray(d.items) && d.items.some((item: any) => item.kind !== "cardio" && item.exercise)
        );
        if (strengthDays.length) {
          const matched = focus
            ? strengthDays.find((d: any) => {
                const f = String(d.focus || d.name || "")
                  .toLowerCase()
                  .trim();
                return f && (f === focus || f.includes(focus) || focus.includes(f));
              })
            : null;
          dayNumber = (matched ?? strengthDays[0]).day_number;
        }
      }
      if (dayNumber == null) return asText([]);
      return asText(planDayProgression(dayNumber));
    }
  );

  server.tool(
    "get_program_adjustments",
    "The handful of concrete adaptations due right now — lifts to push/hold/deload, groups that are due, missing core/grip/mobility gaps — as a plain-language digest. Most-actionable first. This digest is the read: earned load, assist, seconds and rep-range steps land by themselves through the auto-progression proposal under the autonomy policy (quiet under lead, with Undo).",
    {},
    async () => asText(programAdjustments())
  );

  server.tool(
    "get_support_work",
    "Support-work intelligence — for each lagging COMPOUND lift (plateaued/regressing) whose CONTRIBUTING muscles are running under their productive volume, a targeted supporting-exercise suggestion: build the weak synergist (e.g. direct triceps work for a stalled bench, grip work for a stuck deadlift) instead of only rotating the movement. If the lift's OWN prime mover is under-trained it says the lift may simply be under-practiced. [] when nothing lags.",
    { date: z.string().optional() },
    async ({ date }) => asText(supportWorkRead(date))
  );

  server.tool(
    "apply_progression",
    "Build a DRAFT plan proposal from the current day's per-lift prescriptions (planDayProgression), then route it through the autonomy layer (shared with REST so the two never drift). Under lead_mode='lead' a bounded target nudge quiet-applies at its natural boundary with a decision + one-tap Undo; under 'review_everything' it stays a plain reviewable draft. A stalled lift's 'vary' becomes a real swap change; an autoregulation-braked hold is dropped. Returns { ok:true, proposal, autonomy } or { ok:false, error } at 200 (the designed failure signal when there's nothing to propose).",
    { day: z.number().int().describe("the plan day number to build prescriptions for") },
    async ({ day }) => asText(buildProgressionWithAutonomy(day))
  );

  server.tool(
    "swap_exercise",
    "Draft a single-exercise SWAP — rotate `from` out for a same-pattern `to` IN PLACE on a plan day — as a DRAFT proposal via the propose→apply path. Never auto-applies (review then apply_proposal). Returns { ok:true, proposal } or { ok:false, error } at 200.",
    {
      day: z.number().int().describe("the plan day number"),
      from: z.string().describe("the exact current exercise to rotate out"),
      to: z.string().describe("the same-pattern movement to rotate in"),
    },
    async ({ day, from, to }) => asText(buildSwapProposal(day, from, to))
  );

  server.tool(
    "swap_exercise_now",
    "Swap `from` out for a same-pattern `to` IN PLACE on a plan day AND APPLY it immediately (no review gate) — the in-session 'rotate one in' intent, so the new movement is ready to log against right away and the plan adapts as the athlete goes. `day` is optional — when omitted the slot resolves through a tiered ladder (exact name → conservative key → movement family, so 'Barbell Bench Press' finds the plan's 'DB Bench Press' slot), and when `from` isn't on the plan at all, `to` is ADDED to the day already training that muscle group instead of erroring. Returns { ok:true, mode:'swapped'|'added', message } or { ok:false, error } at 200.",
    {
      day: z.number().int().optional().describe("the plan day number; omit to resolve it from `from`'s plan placement"),
      from: z.string().describe("the current exercise to rotate out (the athlete's logged spelling is fine)"),
      to: z.string().describe("the same-pattern movement to rotate in"),
    },
    // Mirror of REST /program/swap/apply (MCP ⊆ REST) — one shared smart apply.
    async ({ day, from, to }) => asText(applySwapByPerson(from, to, day != null && Number.isFinite(day) ? day : null))
  );

  server.tool(
    "get_run_plan",
    "The RUNNING brain — this week's deterministic, periodized run mix (N easy Z2 + 1 long Z2 + 1 rotated quality session: tempo/threshold/VO2/hills), each with a bpm-bearing zone, distance/duration, and (for interval sessions) the interval structure. Conservative ~10%/wk build, down weeks, recovery-aware, race-week taper. The endurance counterpart to get_performance and the FLOOR the coach refines. {available:false} for a non-runner.",
    { date: z.string().optional() },
    async ({ date }) => asText(weeklyRunPlan(date))
  );

  server.tool(
    "get_race_build",
    "The RACE-BUILD layer over get_run_plan for a dated race: an estimated finish time / pace for the goal distance (the watch's own predictor, Riegel-adjusted, else a conservative read off the best recent run) and how it has moved; per-session pace bands (easy / long / tempo / threshold / VO2) derived from the stated target; the week-by-week ladder from this week to race week (volume, long run, down weeks, peak, taper, quality + strength hints); the seven-day leg map (runs, strength days with heavy-lower flagged, the habitual ride read off the log) with where heavy squats belong in this phase and one sentence about where the weekly ride sits. Each week also carries its coaching sentence (focus, focus_short) and how the lifting fits it (with_lifting). running says what the athlete runs: race (a dated build), runs (no race: available:false with a reason, but this_week and the closed-week review still read, never a ladder or an estimate) or none (a lifting-only athlete: nothing to show). this_week is actual-first: runs lists every run logged this week (km, pace, effort graded by the athlete's stated effort and personal HR model, title, the planned run it answered, or extra:true for a run that closed no intention, plus an actual_line and a quiet plan_line), headline + detail are the server's recap of the week, and closed says the week's running is already done (on its Sunday, the last stated run day run or every intention completed) — the ladder and capacity then read it as a closed week today, stepping off it as run exactly as next Monday's engine will, and adapted says in one sentence how the ladder moved. Suggestion only — a fit, never a grade.",
    { date: z.string().optional() },
    async ({ date }) => asText(raceBuild(date, { describeRunning: true }))
  );

  server.tool(
    "get_race_days",
    "The race COUNTDOWN for a dated race within three weeks: today through race day, one row a day, grouped by the build's weeks (each with its stage word, focus_short, focus and how the lifting fits). Each day: days_out, the run (kind easy|quality|long, label, km with a miles twin, distance_text and pace_text in the athlete's run units, a quality session's parts on one structure_text line, race:true on race day), the lift (the plan day the weekday map puts there, heavy_lower, legs_lighter when the taper / race-week / key-run-eve leg trim applies or a coach change adapted a heavy-leg day, done), rest, travel when a trip covers the date, and changes[] — the coach changes in effect on that day (decision_id, title, why, state applied|announced, status_line, reversible, undo). race carries the event, date, distance, the athlete's target and the race-pace band. {available:false, reason} with no dated race or more than three weeks out. Pure read, mirrors GET /api/race-build/days. `through` (YYYY-MM-DD) stops before race day.",
    { through: z.string().optional() },
    async ({ through }) => asText(raceDays({ through: through && through !== "race" ? through : undefined }))
  );

  server.tool(
    "get_training_agenda",
    "The deterministic rolling agenda for this week's easy, quality, and long run intentions. Actual compatible logs close intentions regardless of weekday. Any completed run occupies its actual date; moderate/hard cross-training also reserves its date, while light cross-training may still share a clean easy-run opening. Remaining intentions move around real lifting/riding/running load. Each run is graded by the athlete's own word first (a stated-easy RPE), then his personal HR model and his own session title, and the watch's training-effect signals only as the fallback (completion.intensity_word / intensity_basis). extras lists runs this week that closed no intention. Read-only, suggestion-not-a-gate, and no catch-up volume is owed.",
    { date: z.string().optional() },
    async ({ date }) => asText(flexibleTrainingAgenda(date))
  );

  server.tool(
    "get_run_zones",
    "The user's HR-zone bpm bands (Z1–Z5), grounded in real physiology — max-HR (explicit → age-estimated → Garmin-observed → Garmin's own zone boundaries) and resting HR (Karvonen %HRR when known). Plain words + concrete bpm. {available:false} with no age and no Garmin HR.",
    {},
    async () => asText(runZones())
  );

  server.tool(
    "apply_run_plan",
    "RETIRED: runs are not written onto the plan any more — this week's runs are computed live by the run engine on the athlete's stated run days (read them with get_run_plan / get_training_agenda). Always returns the designed { ok:false, error } explaining that; kept so older callers get a clear answer.",
    { date: z.string().optional() },
    async ({ date }) => asText(buildRunPlanWithAutonomy(date))
  );

  server.tool(
    "get_muscle_load",
    "Acute per-muscle freshness over the last ~2 days — recent strength sets AND endurance sessions folded onto the regions they fatigue (a long ride loads the legs). heavy:true means a real dose (the muscle wants a day).",
    { days: z.number().int().min(1).max(7).optional().describe("window in days (default 2)") },
    async ({ days }) => asText(muscleLoadPayload(days ?? 2))
  );

  server.tool(
    "get_muscle_trajectory",
    "Per-canonical-muscle-group ADVANCING vs STALLING read (the user's own mental model) — folds each group's member-lift statuses + its volume band/trend into one plain verdict (advancing/stalling/building/maintaining), and for a stalling group names the lead stalled lift + a MENU of same-pattern variations to rotate in. `big_lifts` beside it: at most one lift each for squat, deadlift, bench and overhead press (or the person's own machine or bodyweight lifts), with where it stands, its goal and what may be claimed of it; empty when there are fewer than two. {available:false} when nothing's logged.",
    { date: z.string().optional() },
    async ({ date }) => asText(muscleTrajectoryRead(date))
  );

  server.tool(
    "get_strength_capability",
    "How strength is moving, per MOVEMENT (squat, hinge, press, pull, isolation regions) and per MUSCLE group, with the single lifts as the evidence underneath. Directional words only (climbing / holding / slipping / not enough yet) plus one plain sentence each, never a score or a grade; a flat movement during a cut, a run build or a recovery week says so. Each movement on the plan the plateau ladder covers carries its `next` lever (none / wait / rep_scheme / set_quality / volume / variation, with the reason in words and the plan lift it reads). {available:false} when the read could not be made.",
    { date: z.string().optional() },
    async ({ date }) => asText(capabilityWithLadder(date))
  );

  server.tool(
    "get_test_week",
    "The cadenced strength TEST-WEEK read — whether a re-test is due (the active block's realization phase, or ~7 weeks since the last test week) and the benchmark lifts worth re-testing to re-anchor true capacity. Read-only (never stamps the cadence). due:false for a new user (never nags).",
    { date: z.string().optional() },
    async ({ date }) => asText(testWeekDue(date))
  );

  server.tool(
    "get_training_playbook",
    "The deterministic TRAINING PLAYBOOK — the plateau-type plays (strength plateau, endurance plateau, mono-stimulus, hybrid interference) and an adherence-fit restructure read the evolve-program loop can focus a proposal on. Each play carries a plain-language why + a short menu of adaptations, grounded in the program-state. Never mutates the plan; quiet ('no signal strong enough to change the plan') at steady state.",
    {
      date: z.string().optional(),
      window: z.number().int().positive().optional().describe("adherence lookback window in days (default 28, min 14)"),
    },
    async ({ date, window }) => asText(trainingPlaybook(date, window !== undefined ? { windowDays: window } : {}))
  );

  server.tool(
    "get_dexa_targeting",
    "DEXA-driven targeting — maps the body scan's regional read (lean asymmetry, low ALMI/FFMI, low BMD, visceral/central fat) to concrete TRAINING + one NUTRITION target, each with a plain 'path to your next scan'. T/Z-scores + ALMI are recognized reference reads; BMD/visceral stay informational (clinician-framed). {available:false} with no DEXA.",
    {},
    async () => asText(dexaTargeting())
  );

  server.tool(
    "list_proposals",
    "List recent plan-update proposals and their status (draft/applied/discarded).",
    { limit: z.number().int().optional() },
    async ({ limit }) => asText(listProposals(limit ?? 20))
  );

  server.tool(
    "apply_proposal",
    "Apply a draft proposal directly to the plan, bypassing the server autonomy policy. Use only when the athlete has already reviewed the draft and asked for it; apply_proposal_with_autonomy is the path that honors lead mode, announces structural changes, and records an undoable decision. A changes[] payload updates each named target, a days payload replaces the whole week, and a nutrition_target payload is advisory acknowledgement with no plan to mutate. Re-applying an already-applied proposal is refused. Returns the applied result, or {error} describing the refusal.",
    { id: z.number().int() },
    async ({ id }) => {
      try {
        return asText(applyProposal(id));
      } catch (error: any) {
        return asText({ error: error.message });
      }
    }
  );

  server.tool(
    "apply_proposal_with_autonomy",
    "Route a proposal through Cairn's server autonomy policy. It may quiet-apply, announce for a natural boundary, or hold for review; clinical and user-locked changes never auto-apply.",
    {
      id: z.number().int().describe("the draft proposal's id, from list_proposals or a draft_plan_update/evolve_program result"),
      requested_tier: z
        .enum(["observe", "quiet_apply", "announce", "ask", "clinician"])
        .optional()
        .describe(
          "the caller's preferred autonomy tier. Server policy otherwise only clamps it MORE restrictive, with one exception: under lead_mode 'lead', a requested ask or clinician on a training target, exercise rotation or training restructure is announced with a one-tap Undo and lands at its boundary on its own. Clinical, user-locked, safety-clamp-refused and irreversible changes still hold for the athlete."
        ),
      safety_response: z
        .boolean()
        .optional()
        .describe("true when this proposal is a direct response to a safety signal; exempts it from the weekly surprise-budget wait, but never loosens a clinical/ask/clinician tier"),
      user_locked: z.boolean().optional().describe("true when the athlete has locked this decision; forces at least an ask tier"),
      clamp_refused: z.boolean().optional().describe("true when a safety floor already refused the automatic action; forces at least an ask tier"),
    },
    async ({ id, requested_tier, safety_response, user_locked, clamp_refused }) =>
      asText(applyProposalWithAutonomy(id, { requested_tier, safety_response, user_locked, clamp_refused }))
  );

  server.tool(
    "discard_proposal",
    "Discard a draft proposal without applying it.",
    { id: z.number().int() },
    async ({ id }) => asText(setProposalStatus(id, "discarded"))
  );
}
