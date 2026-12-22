import { primerRead, withBalanceWork } from "../../domain/training/balance-work-card.js";
import { z } from "zod";
import {
  appendDailySessionItemsUseCase,
  dailySessionErrorBody,
  discardDailySessionUseCase,
  isDailySessionAbsence,
  prepareDailySessionUseCase,
  previewAdaptiveDailySessionUseCase,
  removeAddedDailySessionItemUseCase,
} from "../../domain/training/index.js";
import { tradeRestDay } from "../../domain/brain/index.js";
import { answerBriefAsk, briefAsks } from "../../domain/today/brief-asks.js";
import {
  dailyOutcomeRead,
  decideDailySession,
  getActiveDailySession,
  recordDailySessionDecision,
} from "../../repo.js";
import { localDateISO } from "../../repo/shared.js";
import { whatIfDo } from "../../coachOps.js";
import { WHAT_IF_HINT_AREAS } from "../../contracts/what-if.js";
import { asText, type McpToolRegistrar } from "./shared.js";
import { queueMcpAgentJob } from "./background.js";

export function registerDayCoachTools(server: McpToolRegistrar) {
  server.tool(
    "get_day_read",
    "Queue a durable read of what KIND of day today should be — train, easy, or rest. Returns a job immediately; poll get_agent_job for the final read. override reshapes it ('rough night' / 'short on time' / 'I want to train anyway').",
    {
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      override: z.string().optional().describe("free-text steer, e.g. 'rough night', 'short on time', 'train anyway'"),
      agent: z.string().optional().describe("omit or 'auto' to use the configured rotation"),
    },
    async ({ date, override, agent }) => asText(queueMcpAgentJob("day_read_override", { date, override }, agent))
  );

  server.tool(
    "trade_rest_day",
    "Trade today's quiet day forward: keep today as a training day and claim TOMORROW as the rest instead. Writes one calendar event for tomorrow (the plan's rotation is untouched) and returns today's re-derived read with train_anyway. Allowed only when today reads easy, is the accumulated-load quiet day, or is the week's own rest day; a rest grounded in the athlete — a rest-grade readiness reading, a reported symptom, anything clinical — comes back ok:false with the reason. Idempotent per date, and at most one trade open at a time.",
    { date: z.string().optional().describe("YYYY-MM-DD; the day being KEPT for training. Defaults to today") },
    async ({ date }) => asText(tradeRestDay({ date }))
  );

  server.tool(
    "get_today_asks",
    "The Brief's quiet questions for a day (mirror of GET /api/today-asks): an unanswered return of a race adaptation on the clinician floor, back ONCE on the day it was stamped for (answers bring_back / keep). A lift day inside a trip is no longer asked about — the coach lays the lighter trip version down the day before, with its Undo — and a change made around pain alone comes back by itself once that pain settles. age_work offers an optional balance and bone block, once, to someone it fits (answers yes / no). Pull-only — each is asked at most once and nothing is a gate.",
    { date: z.string().optional().describe("YYYY-MM-DD; defaults to today") },
    async ({ date }) => asText(briefAsks({ date }))
  );

  server.tool(
    "answer_today_ask",
    "Answer one Brief question by its key (mirror of POST /api/today-asks/answer). trip_lift (the retired trip question, still answered for older clients; where the coach already laid the trip version down, yes and skip take it back first and easier keeps it): yes changes nothing, skip holds that day as rest (a claims_day calendar event), easier lands a one-day lighter version — each lift with a bodyweight twin swaps to it in a bodyweight rep range, every other lift stays a set lighter (the message names which) — laid over any race adaptation, which stays in force; the plan as it stood comes back the day after. adaptation_return: bring_back applies the held return, keep discards it (the adaptation stays); only a return the Brief actually asked answers. age_work: yes puts an optional balance and bone block beside the training, no leaves it out for good. Answer only with the athlete's own answer. ok:false with the reason when it cannot land.",
    {
      key: z.string().describe("the ask's key, e.g. 'trip_lift:2026-10-23' or 'adaptation_return:812'"),
      answer: z.enum(["yes", "easier", "skip", "bring_back", "keep", "no"]),
      date: z.string().optional().describe("YYYY-MM-DD; today, the day the answer is given"),
    },
    async ({ key, answer, date }) => asText(answerBriefAsk({ key, answer, date }))
  );

  server.tool(
    "suggest_session",
    "Queue one session suggestion for today, honoring time, equipment, focus, injury, and the day read. Returns a job immediately; poll get_agent_job. The result is preview-only until prepare_daily_session is called; it never mutates the weekly plan.",
    {
      minutes: z.number().int().optional().describe("time budget in minutes (compresses the session)"),
      equipment: z.string().optional().describe("equipment available, e.g. 'dumbbells only' / 'hotel gym'"),
      focus: z.string().optional().describe("muscle/quality focus, e.g. 'lower body'"),
      constraints: z.string().optional().describe("anything to work around, e.g. 'sore left shoulder'"),
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      agent: z.string().optional().describe("omit or 'auto' to use the configured rotation"),
    },
    async ({ minutes, equipment, focus, constraints, date, agent }) =>
      asText(
        queueMcpAgentJob(
          "session_suggest",
          { minutes, equipment, focus, constraints, date: date ?? localDateISO() },
          agent
        )
      )
  );

  server.tool(
    "compose_daily_session",
    "Queue a bounded agent composition for today: the server first decides the deterministic envelope (kind, muscle allow/exclude, caps, candidates), then the agent composes ONE session strictly inside it — every item is verified and clamped server-side, and absent/invalid output degrades to a deterministic session. Returns a job immediately; poll get_agent_job. Preview-only; accept via prepare_daily_session (source agent_suggest) with the job id. Never mutates the weekly plan.",
    {
      minutes: z.number().int().optional().describe("time budget in minutes"),
      equipment: z.string().optional().describe("equipment available, e.g. 'dumbbells only'"),
      override: z
        .string()
        .optional()
        .describe("free-text steer, e.g. 'train anyway' / 'rough night' / 'short on time'"),
      train_anyway: z
        .boolean()
        .optional()
        .describe("explicit athlete choice to train despite a rest/easy baseline; conservative safety caps still apply"),
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      agent: z.string().optional().describe("omit or 'auto' to use the configured rotation"),
    },
    async ({ minutes, equipment, override, train_anyway, date, agent }) =>
      asText(
        queueMcpAgentJob(
          "session_compose",
          { minutes, equipment, override, train_anyway, date: date ?? localDateISO() },
          agent
        )
      )
  );

  server.tool(
    "suggest_session_additions",
    "Queue a fast mid-session ideation run for 3-4 complementary strength exercises to add right now, grounded in what is already logged today, remaining card items, skips, active injuries/symptoms, and tomorrow's run/lift. Returns a job immediately; poll get_agent_job. Preview-only; append chosen items via append_daily_session_items. Never mutates the weekly plan.",
    {
      focus: z.string().optional().describe("optional muscle/quality focus, e.g. 'arms' or 'core'"),
      constraints: z.string().optional().describe("optional free-text steer, e.g. 'feeling strong, 10 min finisher'"),
      exclude: z.array(z.string()).optional().describe("exercise names to exclude from suggestions"),
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      agent: z.string().optional().describe("omit or 'auto' to use the configured rotation"),
    },
    async ({ focus, constraints, exclude, date, agent }) =>
      asText(
        queueMcpAgentJob(
          "session_additions",
          { focus, constraints, exclude, date: date ?? localDateISO() },
          agent
        )
      )
  );

  server.tool(
    "get_daily_session",
    "Read the active durable daily-session composition for a date, including its exact prescribed strength/cardio items and session_id. balance_work, when present, is an optional balance and bone block beside the card, never an item on it: it is not logged or counted. Returns null when none has been prepared.",
    { date: z.string().optional().describe("YYYY-MM-DD; defaults to today") },
    async ({ date }) => asText(withBalanceWork(getActiveDailySession(date)))
  );

  server.tool(
    "preview_daily_session",
    "Preview the exact read-only adaptive session candidate Cairn would persist for this date and intent. Returns athlete-facing constraints and rationale plus an input fingerprint for compare-and-set prepare, or null when the date has no weekly template day to build one from. Never records a decision or creates a workout session.",
    {
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      override: z.string().optional().describe("exact day steer used for this preview"),
      train_anyway: z.boolean().optional().describe("explicit athlete choice to train within current safety caps"),
    },
    async ({ date, override, train_anyway }) => {
      try {
        return asText(
          previewAdaptiveDailySessionUseCase({
            date,
            constraints: override ? { day_read_override: override } : {},
            train_anyway: train_anyway === true,
          })
        );
      } catch (error) {
        // Mirrors GET /api/daily-session/preview: an absent template day is null, not a
        // failure. Malformed input still surfaces as a tool error.
        if (isDailySessionAbsence(error)) return asText(null);
        throw error;
      }
    }
  );

  server.tool(
    "get_daily_session_decision",
    "Read the deterministic daily-session decision envelope for a date — the explainable, reproducible read (train/easy/rest kind, required/allowed/reduced/excluded muscles, volume/intensity/duration caps, candidate exercises, and the reason codes) BEFORE any agent composes. Same inputs always yield the same envelope and input_fingerprint. Agent-free.",
    {
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      override: z
        .string()
        .optional()
        .describe("free-text steer, e.g. 'train anyway' / 'rough night' / 'short on time'"),
      train_anyway: z.boolean().optional().describe("explicit athlete choice to train with conservative safety caps"),
      equipment: z.string().optional().describe("equipment available, e.g. 'dumbbells only'"),
      minutes: z.number().int().optional().describe("time budget in minutes"),
    },
    async ({ date, override, train_anyway, equipment, minutes }) => {
      const { envelope } = decideDailySession(date, {
        override: override ?? null,
        train_anyway: train_anyway === true,
        equipment: equipment ?? null,
        minutes: minutes ?? null,
      });
      try {
        recordDailySessionDecision(envelope);
      } catch {
        /* observability write never blocks the read */
      }
      return asText(envelope);
    }
  );

  server.tool(
    "prepare_daily_session",
    "Explicitly persist a daily session without changing the weekly plan. Pass expected_active_id alone to assert that a cached composition still owns the date without creating or replacing anything. adaptive_plan/manual_plan snapshot a plan day; agent_suggest requires its completed session-suggest agent_job_id; athlete_override accepts a user-authored session, including an empty open session. Without replace, a fingerprint or expected_active_id the call is an OPEN: it never conflicts, and a date that already has a session returns it (reused; a session logged outside any composition is adopted, never rewritten). Exact retries reuse safely; a different replace is refused after the session starts. A conflict (daily_session_active_changed / daily_session_changed / daily_session_locked, and daily_session_missing when a session still holds the date) carries `owner` — the session that owns the date — so it can be opened instead: pass expected_active_id = owner.daily_session_id, or, when that is null, call again without replace. daily_session_missing with no owner means the date is free. An owner nobody has logged on is superseded by replace:true, except that an adaptive_plan request never replaces the athlete's own chosen session that holds work.",
    {
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      expected_active_id: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("assertion-only active composition id; needs no source/session and never writes"),
      expected_input_fingerprint: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional()
        .describe("adaptive preview fingerprint; stale candidates return a fresh preview without writing"),
      day_number: z.number().int().optional().describe("explicit plan day; omit for the adaptive selection. With athlete_override it names the plan day the custom session belongs to; omitted, the day keeps the plan-day link it already has"),
      agent_job_id: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("required completed session-suggest job id for agent_suggest"),
      source: z
        .enum(["adaptive_plan", "agent_suggest", "manual_plan", "athlete_override"])
        .optional()
        .describe("composition provenance; defaults to adaptive_plan"),
      session: z.unknown().optional().describe("user-authored session shape; used only by athlete_override"),
      constraints: z.unknown().optional().describe("optional bounded JSON constraints captured with the snapshot"),
      provenance: z
        .unknown()
        .optional()
        .describe("optional bounded JSON provenance for athlete_override; agent_suggest provenance is server-derived"),
      train_anyway: z
        .boolean()
        .optional()
        .describe("explicit athlete override; adaptive_plan becomes a conservatively capped train composition"),
      replace: z.boolean().optional().describe("supersede the active composition before logging starts"),
    },
    async (input) => {
      try {
        return asText(prepareDailySessionUseCase(input));
      } catch (error) {
        return asText(dailySessionErrorBody(error));
      }
    }
  );

  server.tool(
    "append_daily_session_items",
    "Append 1-8 strength exercises onto today's active daily session without replacing it or mutating the weekly plan. Safe on already-started sessions with logged sets. If no active composition exists yet for the date, opens/adopts one first.",
    {
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      items: z
        .array(z.unknown())
        .min(1)
        .max(8)
        .describe("strength exercise items ({ exercise, mode, sets, rep_low, rep_high, target_weight, target_seconds, note })"),
      origin: z.enum(["ideation_add", "athlete_add"]).optional().describe("provenance of the added items"),
      source_job_id: z.number().int().positive().optional().describe("optional session_additions agent job id"),
    },
    async ({ date, items, origin, source_job_id }) => {
      try {
        return asText(appendDailySessionItemsUseCase({ date, items, origin, source_job_id }));
      } catch (error) {
        return asText(dailySessionErrorBody(error));
      }
    }
  );

  server.tool(
    "remove_daily_session_item",
    "Remove a mid-session added strength exercise from today's active daily session (mirror of DELETE /api/daily-session/items). Only unlogged mid-session additions can be removed; core planned exercises or exercises with logged sets are refused with daily_session_locked.",
    {
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      exercise: z.string().min(1).describe("exact exercise name to remove"),
    },
    async ({ date, exercise }) => {
      try {
        return asText(removeAddedDailySessionItemUseCase({ date, exercise }));
      } catch (error) {
        return asText(dailySessionErrorBody(error));
      }
    }
  );

  server.tool(
    "discard_daily_session",
    "Discard an accidental EMPTY session for a date (mirror of POST /api/daily-session/discard): the active composition is superseded and its zero-set session row deleted, so the date is free again. expected_active_id is the composition you read (get_daily_session). A session with logged sets, a duration, notes or feedback is never deleted — that returns code daily_session_locked with its owner; a moved composition returns daily_session_changed with the owner as it now stands.",
    {
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      expected_active_id: z
        .number()
        .int()
        .positive()
        .describe("the active composition id being discarded; a different active one is a conflict"),
    },
    async ({ date, expected_active_id }) => {
      try {
        return asText(discardDailySessionUseCase({ date, expected_active_id }));
      } catch (error) {
        return asText(dailySessionErrorBody(error));
      }
    }
  );

  server.tool(
    "get_daily_session_outcome",
    "Read the daily-session outcome reconciliation for a date or session — what was suggested vs actually trained, progression evidence, feedback, and adherence-neutral context. An athlete-facing learning is added only after completion. Deterministic, agent-free; null when no reconciled daily session exists.",
    {
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      session_id: z.number().int().positive().optional().describe("exact completed session; takes precedence over date"),
    },
    async ({ date, session_id }) => asText(dailyOutcomeRead({ date, session_id }))
  );

  server.tool(
    "get_session_primer",
    "Read the deterministic pre-session primer for a day — why today's session is what it is (from the Brief), what changed since last time, what to watch, and what's deliberately fresh. Returns immediately (no agent). null when there's nothing worth saying beyond the Brief.",
    {
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      day: z.number().int().optional().describe("explicit plan-day number to prime; omit to use the adaptive pick"),
    },
    async ({ date, day }) =>
      asText(primerRead(date, { dayNumber: day != null && Number.isFinite(day) ? day : null }))
  );

  server.tool(
    "get_week_ahead",
    "Queue a calm sketch of the next several days — lift / run / mixed / rest — honoring injuries, recovery, and health directives. Returns a job immediately; poll get_agent_job.",
    { agent: z.string().optional().describe("omit or 'auto' to use the configured rotation") },
    async ({ agent }) => asText(queueMcpAgentJob("week_ahead", {}, agent))
  );

  server.tool(
    "what_if",
    "Queue a what-if: the athlete's hypothetical in their own words ('what if I ran four days a week?'). The team answers with ONE proposed change and its ripple across the six stones (strength, endurance, fuel, recovery, body, heart) — each a direction word, one plain line of why, and a confidence word; never a score. Reads today. Returns a job immediately; poll get_agent_job for {ok, change, ripple[]}. A READ: it never changes anything. Hand the change over with what_if_do and that job's id.",
    {
      text: z.string().trim().min(1).describe("the hypothetical, in the athlete's own words"),
      hint: z
        .object({
          area: z.enum(WHAT_IF_HINT_AREAS).optional(),
          direction: z.enum(["more", "less"]).optional(),
        })
        .optional()
        .describe("optional structured nudge; the words still decide"),
      agent: z.string().optional().describe("omit or 'auto' to use the configured rotation; 'stub' answers offline"),
    },
    async ({ text, hint, agent }) => asText(queueMcpAgentJob("what_if", { text, hint: hint ?? null }, agent))
  );

  server.tool(
    "what_if_do",
    "'Do it' for a what-if: hand its change to the team as a DRAFT plan proposal, routed through the server's autonomy policy (never applied on its own authority). The server reads the question and change from the done what_if job's own stored answer (never an echo); anything clinical is held clinician-directed, a calorie target always waits on the athlete, and a goal is never drafted (the athlete names it in chat). ok:false with the reason when there is nothing concrete to hand over.",
    { job_id: z.number().int().positive().describe("the id of the done what_if job whose answer to hand over") },
    async ({ job_id }) => asText(whatIfDo({ job_id }))
  );
}
