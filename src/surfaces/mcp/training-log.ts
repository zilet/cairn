import { z } from "zod";
import {
  addActivity,
  currentLiftCapacities,
  deleteSet,
  dismissAnchorObjectiveSuggestion,
  finishSessionWithHeadline,
  getLastSet,
  getProgress,
  getStrengthJourney,
  suggestAnchorObjective,
  getRecentSessions,
  getSessionByDate,
  getSessionDetail,
  getTrainingCalendar,
  getVolumeByMuscle,
  listActivities,
  logSetByName,
  removeActivity,
  correctActivity,
  setActivityFeltEffort,
  recentTraining,
  recordExerciseSymptomObservation,
  recordMovementTolerance,
  recurTrainingSymptom,
  reportTrainingSymptom,
  resolveTrainingSymptom,
  listTrainingSymptoms,
  resolveImplicitPlanDay,
  reopenSession,
  sessionHighlights,
  setSessionFeedback,
  setStrengthObjective,
  dropStrengthObjective,
  restoreStrengthObjective,
  getStrengthJourneys,
  listActiveStrengthObjectives,
  listStrengthObjectives,
  skipExercise,
  unskipExercise,
  updateSessionNotes,
  updateSet,
  weekWins,
  withSetReaction,
} from "../../domain/training/index.js";
import { weekTrainingLoad } from "../../repo/week-training-load.js";
import { asText, type McpToolRegistrar } from "./shared.js";

export function registerTrainingLogTools(server: McpToolRegistrar) {
  server.tool(
    "log_set",
    "Log one working set into today's session, creating the session if none exists. Weight is in pounds and the sign is meaningful: negative is an assisted movement (-30 means 30 lb of assistance), and an omitted weight means bodyweight. A positive weight on a lift whose recent history is assisted is stored as assistance when it falls inside that lift's recent assist band, so pass a value above the band when the athlete truly went weighted. Timed exercises (plank, dead hang) take duration_sec with exercise_mode 'timed' instead of reps; a loaded carry or hold (farmer's carry, weighted plank) also passes its weight. The exercise name is resolved against the catalog and may be canonicalized in the background. Does not update the weekly plan.",
    {
      exercise: z.string(),
      weight: z.number().optional(),
      reps: z.number().int().optional(),
      rir: z.number().optional().describe("reps in reserve, 0-10; a value outside that range is not stored (the set still is)"),
      duration_sec: z.number().optional().describe("seconds held/hung, for timed exercises"),
      exercise_mode: z
        .enum(["reps", "timed"])
        .optional()
        .describe("sets the exercise's mode (applied on create; updates an existing exercise when passed)"),
      set_number: z.number().int().optional(),
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      day_number: z.number().int().optional(),
      note: z.string().optional(),
    },
    // Same opt-in as POST /api/sets: a name arriving from a person gets background cleanup.
    async (args) => asText(withSetReaction(logSetByName(resolveImplicitPlanDay(args), { enrich: true })))
  );

  server.tool(
    "get_progress",
    "One lift over time: `strength` is where it stands now, its best and its direction, with why when that is not known; `points` is each day's best set (`counts` false = left out of now and direction, reason in `excluded`).",
    { exercise: z.string() },
    async ({ exercise }) => asText(getProgress(exercise))
  );

  server.tool(
    "get_strength_journey",
    "Read the athlete-selected anchor-lift comeback journey: exact-lift history, current/best/baseline/gap/trend, safe next prescription, support roles, and a conditional wide projection. When no objective exists yet, folds in a reachable anchor suggestion. Read-only; never selects a goal.",
    {},
    async () => {
      const journey = getStrengthJourney();
      if (!journey.available) journey.suggestion = suggestAnchorObjective({ capacities: currentLiftCapacities() });
      return asText(journey);
    }
  );

  server.tool(
    "dismiss_anchor_objective_suggestion",
    "Quiet the anchor-lift comeback suggestion for a long while. A suggestion is never a gate; this only stops it from resurfacing until well later.",
    {},
    async () => asText(dismissAnchorObjectiveSuggestion())
  );

  server.tool(
    "set_strength_objective",
    "Set one athlete-explicit anchor-lift objective. Supersedes the prior active objective ON THAT LIFT ONLY — call it once per lift to hold several anchors in parallel — and snapshots either the exact exercise's current personal best, an explicit estimated-1RM target, or, for a lift done at bodyweight (pull-up, chin-up, push-up, dip), a reps goal. A reps goal on a loaded lift, or an est-1RM goal on a lift only ever done at bodyweight, is refused with the reason.",
    {
      exercise: z.string().min(1).describe("exact reps-based exercise name; timed exercises are refused"),
      target_kind: z
        .enum(["return_to_personal_best", "explicit_est_1rm", "bodyweight_reps"])
        .describe(
          "'return_to_personal_best' targets this exercise's own logged all-time-best est-1RM (requires history for it); 'explicit_est_1rm' targets target_est_1rm; 'bodyweight_reps' targets target_reps unassisted reps in one set, or target_sets sets of target_reps in one session (assisted sets never count)"
        ),
      target_est_1rm: z.number().positive().max(5000).optional().describe("estimated 1RM in pounds; required only when target_kind is explicit_est_1rm"),
      target_reps: z.number().int().positive().max(100).optional().describe("reps per set; required only when target_kind is bodyweight_reps"),
      target_sets: z.number().int().positive().max(10).optional().describe("sets in one session at target_reps; bodyweight_reps only (omit for one set)"),
    },
    async (input) => {
      const objective = setStrengthObjective(input);
      return asText({ objective, journey: getStrengthJourney({ exercise: objective.exercise }) });
    }
  );

  const objectiveRef = {
    exercise: z.string().min(1).max(80).optional().describe("the lift whose goal it is; a name that fits two goals is refused with both"),
    id: z.number().int().positive().optional().describe("the objective row id, from list_strength_objectives; wins over exercise"),
  };
  server.tool(
    "drop_strength_objective",
    "Drop one lift goal, only when the athlete says to: the goal is theirs. Archives it (nothing is deleted) and changes neither the lift, its history nor the plan. Idempotent: changed is false when it was already dropped or was completed, which stays a milestone; null when there is no such goal.",
    objectiveRef,
    async (ref) => asText(dropStrengthObjective(ref))
  );

  server.tool(
    "restore_strength_objective",
    "Bring back a lift goal the athlete dropped, with its original target and baseline. Only when they ask. A goal set on that lift since then stays and is returned as held_by; a target their logged sets reached meanwhile comes back completed; null when there is nothing to bring back.",
    objectiveRef,
    async (ref) => asText(restoreStrengthObjective(ref))
  );

  server.tool(
    "get_strength_journeys",
    "Read EVERY anchor-lift comeback journey the athlete currently holds, one per active objective. An athlete rebuilding several lifts in parallel has several active anchors (one per lift); get_strength_journey answers only for the most recently chosen one. Read-only.",
    {},
    async () => asText({ journeys: getStrengthJourneys() })
  );

  server.tool(
    "list_strength_objectives",
    "List the athlete's anchor-lift objective rows: every currently active one (at most one per lift) plus recent history (superseded/completed/archived). Read-only; never selects a goal.",
    { limit: z.number().int().positive().max(200).optional() },
    async ({ limit }) =>
      asText({ active: listActiveStrengthObjectives(), objectives: listStrengthObjectives(limit ?? 50) })
  );

  server.tool(
    "recent_sessions",
    "List recent logged sessions, each with all its sets.",
    { limit: z.number().int().optional() },
    async ({ limit }) => asText(getRecentSessions(limit ?? 10))
  );

  server.tool(
    "get_session_detail",
    "Get one logged session by its id, with all its sets.",
    { id: z.number().int() },
    async ({ id }) => asText(getSessionDetail(id) ?? { error: "not found", id })
  );

  server.tool(
    "get_recent_training",
    "The unified 'Lately' feed: finished strength sessions and cardio activities merged newest-first, each with a real timestamp (Garmin) and body-reaction detail (HR zones, temperature, effort, VO2) when available.",
    { limit: z.number().int().optional() },
    async ({ limit }) => asText(recentTraining(limit ?? 6))
  );

  server.tool(
    "get_week_training_load",
    "The whole-week load picture: the rolling seven days to `date` (default today) across every sport and the lifting — each run with the week's intention it closed (easy/quality/long or an extra) and its effort in the athlete's words, rides/paddles/walks/any other sport with its load band, each lift day's leg/upper split — plus the ISO week's intentions and totals, key-run spacing, the recurring cross-training day and the next 48 hours with one plain line. Plain words, no scores.",
    { date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD; defaults to today") },
    // Mirrors GET /api/week-training-load.
    async ({ date }) => asText(weekTrainingLoad(date))
  );

  server.tool(
    "finish_session",
    "Mark a session finished (optionally attaching notes) and return its summary (sets, tonnage, PRs) plus the rotated 'done' headline today's Brief will show. An empty or whitespace-only note is treated as no note, so it never overwrites an existing one.",
    { id: z.number().int(), notes: z.string().nullable().optional() },
    // Mirrors POST /api/sessions/:id/finish: the same note normalization (an
    // empty/whitespace-only note stays null so the repo's COALESCE preserves an
    // existing one) and the same use case, so both surfaces return the headline.
    async ({ id, notes }) => {
      const note = notes == null || !String(notes).trim() ? null : String(notes).trim();
      return asText(finishSessionWithHeadline(id, note));
    }
  );

  server.tool(
    "delete_set",
    "Delete one logged set by id (e.g. a mis-entry).",
    { id: z.number().int() },
    async ({ id }) => asText(deleteSet(id))
  );

  server.tool(
    "delete_activity",
    "Delete one hand-logged activity by id (a mis-entry or duplicate). Refuses a watch-imported activity with ok:false, since the next sync would bring it back; that one is removed at the source.",
    { id: z.number().int().describe("the activity's id, from list_activities or get_recent_training") },
    async ({ id }) => asText(removeActivity(id))
  );

  server.tool(
    "update_activity",
    "Correct one hand-logged activity by id (history correction): the sport (type, one short word such as boxing, martial_arts, run, yoga), duration_min, distance_km, notes. Only provided fields change. Refuses a watch-imported activity with ok:false, since the next sync owns it.",
    {
      id: z.number().int().describe("the activity's id, from list_activities"),
      type: z.string().optional().describe("the sport as one short word, e.g. boxing, martial_arts, run, ride, yoga"),
      duration_min: z.number().nullable().optional().describe("minutes; null clears it"),
      distance_km: z.number().nullable().optional().describe("kilometres; null clears it"),
      notes: z.string().nullable().optional().describe("free-form notes; null clears them"),
    },
    async ({ id, ...fields }) => asText(correctActivity(id, fields))
  );

  server.tool(
    "update_set",
    "Edit one logged set by id (history correction): any subset of weight (lb), reps, rir, note, duration_sec (timed work). Only provided fields change. Corrections are stored exactly as given; unlike log_set, no assist-sign normalization is applied, so pass a negative weight explicitly for assisted work.",
    {
      id: z.number().int().describe("the logged set's id, from get_session, recent_sessions, or get_session_detail"),
      weight: z.number().nullable().optional().describe("pounds; negative for assisted work, null for bodyweight; stored verbatim"),
      reps: z.number().int().nullable().optional().describe("reps completed; omit to leave unchanged, pass null to clear"),
      rir: z.number().nullable().optional().describe("reps in reserve, 0-10 (outside that range clears it); omit to leave unchanged, pass null to clear"),
      note: z.string().nullable().optional().describe("per-set note; omit to leave unchanged, pass null to clear"),
      duration_sec: z
        .number()
        .nullable()
        .optional()
        .describe("seconds held/hung, for timed exercises; omit to leave unchanged, pass null to clear"),
    },
    async ({ id, ...fields }) => {
      const row = updateSet(id, fields);
      return asText(row ?? { error: "not found", id });
    }
  );

  server.tool(
    "reopen_session",
    "Reopen a finished session to keep logging (clears its finished stamp).",
    { id: z.number().int() },
    async ({ id }) => asText(reopenSession(id) ?? { error: "not found", id })
  );

  server.tool(
    "update_session_notes",
    "Edit a session's notes after the fact (history correction).",
    { id: z.number().int(), notes: z.string().nullable() },
    async ({ id, notes }) => asText(updateSessionNotes(id, notes ?? null) ?? { error: "not found", id })
  );

  server.tool(
    "log_activity",
    "Log a cardio/other session. Pass free text (e.g. 'ran 50 min @5:30/km') and/or structured fields.",
    {
      text: z.string().optional().describe("free-text description; structured fields below override what it states"),
      type: z
        .string()
        .optional()
        .describe(
          "the sport as one short word, e.g. run, ride, swim, row, walk, hike, paddling, skiing, boxing, martial_arts, climbing, yoga, tennis. Omit to let the text decide; never 'other' when the text names a sport"
        ),
      duration_min: z.number().optional().describe("moving time in minutes; omit when text already states it"),
      distance_km: z.number().optional().describe("distance in kilometres"),
      pace: z.string().optional().describe("pace as text, e.g. '5:30/km'"),
      rpe: z.number().optional().describe("perceived effort 1 to 10; optional, and its absence is not a low rating"),
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      notes: z.string().optional().describe("free-form notes kept with the activity"),
    },
    async (activity) => asText(addActivity(activity))
  );

  server.tool(
    "set_activity_effort",
    "State how a logged activity FELT, after the fact — the athlete's own word on it. rpe 1 (nothing) to 10 (all out); conversational / could talk the whole way / no toll is 2-3. A run stated easy (rpe ≤ 4) is no longer graded hard by the watch's training effect, zones or load for harm or easy-running discipline — a bad next morning still counts — and, when the run has heart rate, it is filed as a talk-test observation (three on different days can lift the personal easy ceiling, bounded). null clears it.",
    {
      id: z.number().int().describe("activities.id (see list_activities)"),
      rpe: z.number().min(1).max(10).nullable().describe("felt effort 1-10, or null to clear"),
      note: z.string().optional().describe("the athlete's own words about how it felt, kept with the talk-test observation"),
    },
    async ({ id, rpe, note }) => asText(setActivityFeltEffort(id, { rpe, note }))
  );

  server.tool(
    "list_activities",
    "List recent logged activities.",
    { limit: z.number().int().optional() },
    async ({ limit }) => asText(listActivities(limit ?? 20))
  );

  server.tool(
    "get_volume",
    "Training volume (tonnage) broken down by muscle group over the last N days (default 30).",
    { days: z.number().int().optional().describe("Number of days to look back (default 30)") },
    async ({ days }) => asText(getVolumeByMuscle(days ?? 30))
  );

  server.tool(
    "get_calendar",
    "Day-by-day training calendar/heatmap data (lifted, tonnage, activity, intensity level) for the last N days (default 84).",
    { days: z.number().int().optional().describe("Number of days to include (default 84)") },
    async ({ days }) => asText(getTrainingCalendar(days ?? 84))
  );

  server.tool(
    "get_session",
    "Get the logged session for a specific date (YYYY-MM-DD), with its sets and any skipped exercises.",
    { date: z.string().describe("YYYY-MM-DD") },
    async ({ date }) => asText(getSessionByDate(date))
  );

  server.tool(
    "get_session_highlights",
    "Evidence of forward motion for one logged session: any PRs set (a new best est-1RM, or a longer timed hold), how each exercise compares to its previous session (delta + direction), and a small trailing-7-day rollup (new bests, days trained). Read-only and factual. An unknown session id returns null.",
    { id: z.number().int() },
    async ({ id }) => asText(sessionHighlights(id))
  );

  server.tool(
    "get_week_wins",
    "The week's motivational rollup ending on a date (default today): new bests set, days trained, hard sets, muscle groups whose volume reached its productive range, and weight-trend pace toward the goal in plain words. Read-only and factual.",
    { date: z.string().optional().describe("YYYY-MM-DD; defaults to today") },
    async ({ date }) => asText(weekWins(date))
  );

  server.tool(
    "skip_exercise",
    "Mark a planned exercise consciously skipped ('not today') for a date's session — it stops counting against that day's plan. Refuses (ok:false) when the exercise already has logged sets that session.",
    {
      exercise: z.string(),
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
    },
    async ({ exercise, date }) => asText(skipExercise(exercise, date))
  );

  server.tool(
    "unskip_exercise",
    "Restore a previously skipped exercise to a date's session plan.",
    {
      exercise: z.string(),
      date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
    },
    async ({ exercise, date }) => asText(unskipExercise(exercise, date))
  );

  server.tool(
    "get_last_set",
    "Get the most recent logged set for an exercise (for prefill).",
    { exercise: z.string() },
    async ({ exercise }) => asText(getLastSet(exercise))
  );

  server.tool(
    "set_session_feedback",
    "Record optional per-session autoregulation feedback for a date (creates that date's session if needed): soreness 1-5, performance 1-5 (how the session felt vs expected), and a short joint_pain AREA LABEL saying where it hurt (e.g. 'left knee'). joint_pain is a place, never a sentence or a coaching note — anything longer is trimmed to its first short clause. The coach reads these to pull volume/load back when sore or under-performing and to de-load/swap movements that load a painful joint. Omit any field to leave it unchanged.",
    {
      date: z.string().describe("YYYY-MM-DD"),
      soreness: z.number().int().min(1).max(5).nullable().optional(),
      performance: z.number().int().min(1).max(5).nullable().optional(),
      joint_pain: z
        .string()
        .trim()
        .max(120)
        .nullable()
        .optional()
        .describe("Short area label, e.g. 'left knee'. A place, not a sentence."),
    },
    async ({ date, soreness, performance, joint_pain }) =>
      asText(setSessionFeedback(date, { soreness, performance, joint_pain }))
  );

  server.tool(
    "list_training_symptoms",
    "List the athlete's active movement-scoped symptom records and their movement-specific tolerance evidence. Optionally include resolved records. Trial-ready means two distinct pain-free observations for that movement only; it does not resolve the symptom.",
    {
      on: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      include_resolved: z.boolean().optional(),
      movement: z.string().trim().min(1).max(120).optional(),
      exercise_id: z.number().int().positive().optional(),
    },
    async ({ on, include_resolved, movement, exercise_id }) =>
      asText(listTrainingSymptoms({ on, include_resolved, movement, exercise_id }))
  );

  server.tool(
    "record_exercise_symptom_observation",
    "Record one exercise-card pain-present or pain-free answer against an existing session and canonical exercise. Pain-free requires an explicit active relevant symptom. This records movement tolerance only and never resolves, clears, diagnoses, or implies clearance.",
    {
      date: z.string().describe("YYYY-MM-DD"),
      movement: z.string().trim().min(1).max(120),
      session_id: z.number().int().positive().optional(),
      symptom_event_id: z.number().int().positive().optional(),
      area_text: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .optional()
        .describe("Short area label, e.g. 'left knee'. A place, not a sentence."),
      outcome: z.enum(["pain_present", "pain_free"]),
    },
    async (input) => asText(recordExerciseSymptomObservation(input))
  );

  server.tool(
    "report_training_symptom",
    "Record an athlete-explicit area that hurt or ached during training. This is a factual movement-symptom log, not a diagnosis. Pass their FULL sentence as report_text — it is stored verbatim as the record, while area_text stays the short place label the surfaces group by. Use scope 'systemic' when the report is about the whole body rather than one place; a systemic record never gates a movement.",
    {
      area_text: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .describe("Short area label, e.g. 'left knee'. A place, not a sentence."),
      report_text: z
        .string()
        .trim()
        .min(1)
        .max(4000)
        .optional()
        .describe("The athlete's own words, verbatim. Defaults to area_text."),
      scope: z.enum(["area", "systemic"]).optional(),
      onset_on: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      source_session_id: z.number().int().positive().nullable().optional(),
      source_kind: z.string().trim().min(1).max(80).optional(),
    },
    async (input) => asText(reportTrainingSymptom(input))
  );

  server.tool(
    "resolve_training_symptom",
    "Mark one symptom record resolved only when the athlete explicitly says to close it. This records their lifecycle choice and does not change any clinical status.",
    {
      id: z.number().int().positive(),
      on: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
    },
    async ({ id, on }) => asText(resolveTrainingSymptom(id, on) ?? { error: "symptom not found", id })
  );

  server.tool(
    "recur_training_symptom",
    "Reopen one symptom record when the athlete explicitly reports it returned. An optional exact movement/exercise identity scopes the reset; omitting it resets tolerance evidence for every movement linked to that symptom.",
    {
      id: z.number().int().positive(),
      on: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      area_text: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .optional()
        .describe("Short area label, e.g. 'left knee'. A place, not a sentence."),
      movement: z.string().trim().min(1).max(120).optional(),
      exercise_id: z.number().int().positive().nullable().optional(),
    },
    async ({ id, ...input }) => asText(recurTrainingSymptom(id, input) ?? { error: "symptom not found", id })
  );

  server.tool(
    "record_movement_tolerance",
    "Record the athlete's pain-free or pain-present observation for one exact movement and symptom. Two distinct pain-free observations can make only that movement ready for a careful recheck under existing policy; this never resolves the symptom.",
    {
      symptom_event_id: z.number().int().positive(),
      movement: z.string().trim().min(1).max(120),
      exercise_id: z.number().int().positive().nullable().optional(),
      observed_on: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
      session_id: z.number().int().positive().nullable().optional(),
      pain_free: z.boolean(),
    },
    async (input) =>
      asText(
        recordMovementTolerance(input) ?? {
          error: "symptom not found",
          id: input.symptom_event_id,
        }
      )
  );
}
