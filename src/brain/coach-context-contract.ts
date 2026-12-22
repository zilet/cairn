import type { CoachingFocus } from "../repo/coaching-focus.js";
import type { MemoryRow, RecentLearning } from "../repo/memory.js";
import type { UnifiedSignalState } from "../repo/signal-state.js";
import type { EnduranceCapacityRead } from "../repo/endurance-capacity.js";
import type { ResolvedTrainingIntent } from "../repo/training-intent.js";
import type { EffectiveLocationContext } from "../repo/location-context.js";
import type { FuelDemandWeek } from "../repo/fuel-demand.js";
import type { ClientIntakeBand } from "../contracts/fuel.js";
import type { RecentCardioRead } from "../repo/recent-cardio.js";
import type { CapabilityPromptView } from "../repo/capability-consumers.js";
import type { UnitPlateauCoachEntry } from "../repo/unit-plateau.js";

export type CoachRecord = Record<string, any>;
export type CoachGoalMode = "lose" | "maintain" | "gain";

export interface CoachNowContext {
  date?: string;
  weekday?: string;
  time?: string;
  part_of_day?: string;
  [key: string]: unknown;
}

export type CoachMemory = MemoryRow;
export type CoachLearning = RecentLearning;

export interface CoachDiscipline {
  primary: string;
  endurance_sport: string | null;
}

export interface CoachEnduranceGoal extends CoachRecord {
  mode?: "race" | "standing" | string | null;
  event?: string | null;
  date?: string | null;
  label?: string | null;
  distance_km?: number | null;
  weekly_km?: number | null;
  weekly_sessions?: number | null;
  target?: string | null;
}

export interface CoachEnduranceScheduleDay {
  dow: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  kind: "easy" | "quality" | "long" | "any" | string;
}

export interface CoachEnduranceSchedule extends CoachRecord {
  days: CoachEnduranceScheduleDay[];
  /** A one-week run move for this / next week: that week's run days; `days` above stay the standing week. */
  this_week?: { week_start: string; days: CoachEnduranceScheduleDay[]; note?: string };
  next_week?: { week_start: string; days: CoachEnduranceScheduleDay[]; note?: string };
  note?: string;
  source?: "athlete" | "chat" | string;
  updated_at?: string;
}

// Stated movement considerations (v107): lasting, painless conditions in the athlete's
// own words. Prompt context only — they shape selection and balance, never a gate.
export interface CoachMovementConsideration {
  label: string;
  detail?: string;
  wants_addressed: boolean;
  source: "athlete" | "chat" | "onboard";
  stated_on: string;
}

export interface CoachMovementConsiderations {
  items: CoachMovementConsideration[];
}

// The stated LIFTING weekdays (v102) — the strength counterpart to the run schedule
// above. No `kind`: a lifting day is named by the plan's own rotation, not here.
export interface CoachStrengthScheduleDay {
  dow: 0 | 1 | 2 | 3 | 4 | 5 | 6;
}

export interface CoachStrengthSchedule extends CoachRecord {
  days: CoachStrengthScheduleDay[];
  /**
   * HOW WE KNOW, not who typed it: "stated" is the athlete's own words, "observed" is
   * the 3-of-6-weeks pattern read off the log for an athlete who never said. The two
   * carry different weight and every surface that speaks says which one it is holding.
   */
  source: "stated" | "observed";
  /** Observed only: the weeks the THINNEST named weekday was seen in (0 when stated). */
  weeks_seen?: number;
  weeks_window?: number;
  note?: string;
}

export interface CoachGoalCheck extends CoachRecord {
  goal_mode?: CoachGoalMode | null;
  tdee?: number | null;
  message?: string;
  recommended?: CoachRecord | null;
  requested?: CoachRecord | null;
}

export interface CoachDayIntakeEntry {
  id: number;
  meal: string | null;
  summary: string;
  kcal: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
  nutrition_pattern?: CoachRecord | null;
  eaten_at: string | null; // local "HH:MM" the athlete said they ate it; null whenever nobody remembered, which is ordinary
  logged_at: string | null;
  enrichment_status: string | null;
}

export interface CoachDayIntake {
  date: string;
  count: number;
  totals: CoachRecord;
  target: CoachRecord | null;
  remaining: CoachRecord | null;
  /** The day's food guides (fuel-guides.ts), said in words: carbs, fat, fiber, saturated fat, weekly omega-3. Suggestions, never targets to enforce. */
  guides?: Array<{ key: string; label: string; eaten_g: number | null; guide: string; note: string | null }>;
  /** The last two weeks' complete days against each day's own guides, and the one lever (fuel-pattern.ts). Information, never a verdict. */
  guides_pattern?: { title: string; lines: string[]; lever: string | null } | null;
  entries: CoachDayIntakeEntry[];
}

export type CoachContextEventKind = "trip" | "injury" | "life_event" | "family_event" | "tag" | (string & {});

export interface CoachContextEvent extends CoachRecord {
  id?: number;
  kind: CoachContextEventKind;
  title?: string | null;
  detail?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  meta?: CoachRecord | null;
}

export type CoachDirectiveStatus = "active" | "done" | "dismissed" | "stale" | (string & {});

export interface CoachDirective extends CoachRecord {
  id?: number;
  marker?: string | null;
  domain?: string | null;
  directive?: string | null;
  rationale?: string | null;
  status?: CoachDirectiveStatus | null;
  source?: string | null;
  trigger_date?: string | null;
  freshness?: "fresh" | "stale" | "transient" | "acute" | string | null;
}

export interface CoachRecoverySignal extends CoachRecord {
  sleep?: number | null;
  hrv?: number | null;
  rhr?: number | null;
}

export interface CoachRecoveryContext extends CoachRecord {
  days?: number;
  since?: string;
  sources?: string[];
  has_data?: boolean;
  recovery?: CoachRecord;
  recent?: CoachRecoverySignal;
  baseline?: CoachRecoverySignal;
  delta?: CoachRecoverySignal;
  activities?: CoachRecord[];
  hard_sessions?: CoachRecord[];
}

export interface CoachProgramState {
  headline?: string;
  discipline?: string;
  lifts: CoachRecord[];
  volume: unknown[];
  mesocycle?: unknown;
  recovery_week?: unknown;
  endurance?: unknown;
  hybrid?: unknown;
  adaptations_due: unknown[];
}

export interface CoachAdjustment extends CoachRecord {
  kind?: string;
  title?: string;
  why?: string;
  exercise?: string;
}

export interface CoachSymptomLink extends CoachRecord {
  note?: string;
  markers?: CoachRecord[];
}

export interface CoachFamilyMember extends CoachRecord {
  id?: number;
  name?: string;
  relation?: string | null;
}

export interface CoachSupplement extends CoachRecord {
  id?: number;
  name?: string;
  dose?: string | null;
  frequency?: string | null;
}

export interface CoachCheckin extends CoachRecord {
  id?: number;
  date?: string;
}

export interface CoachFuelingFeedback extends CoachRecord {
  id?: number;
  date?: string;
  energy?: number | null;
  hunger?: number | null;
  note?: string | null;
  decision_id?: number | null;
}

export type CoachPersonalResponseConfidence = "tentative" | "observed" | "strong";

// Every target here MUST name a live consumer. A modifier the nightly model
// computes and nothing reads is a learning loop that only looks closed, so the
// consumer is part of the declaration rather than something to go looking for:
//
//   nutrition_step             -> personalizedNutritionStep()  (domain/brain/underfueling-service.ts)
//   training_progression_step  -> trainingModifierFor()/clampedOverload()/timedStep() (repo/progression.ts)
//   run_volume_step            -> weekly build factor          (repo/run-progression.ts)
//   recovery_adjustment        -> buildRecoveryMenu()          (repo/recovery-menu.ts)
//   plan_complexity            -> softenVolume / caps.volume   (repo/daily-decision.ts)
//
// Direction is NOT uniform across targets and is set by the producer in
// reaction-model.ts `modifierFor`, so read it there before wiring a new consumer:
// a step-size target eases BELOW 1 on a disappointing outcome, while
// `recovery_adjustment` sizes the recovery response itself and therefore rises
// ABOVE 1 on one. Both mean "be more careful"; they say it in opposite directions.
export type CoachPersonalModifierTarget =
  | "nutrition_step"
  | "training_progression_step"
  | "run_volume_step"
  | "recovery_adjustment"
  | "plan_complexity";

export type CoachPersonalSafetyGuardrail = "injury" | "allergy" | "clinical" | "lean_safe";

export interface CoachPersonalModifier {
  key: string;
  target: CoachPersonalModifierTarget;
  stage: string | null;
  // WHAT the modifier was learned about, when the target carries per-item readings:
  // the exercise name for a lift-level training learning, null for a whole-athlete
  // one. Carried as a field rather than left parsed out of `key`, because the consumer
  // has to be able to ask "is this MY lift's earned default, or everyone's?" — handing
  // the squat's learned response to a bench press is worse than handing it nothing.
  subject_key: string | null;
  scale: number;
  bounds: { min: number; max: number };
  confidence: CoachPersonalResponseConfidence;
  evidence_n: number;
  // PROVENANCE. True when every outcome behind this modifier came from a decision the
  // athlete never made — an observe-tier read, an advisory prediction nobody enacted.
  // Such a modifier is deliberately hobbled at the producer (it may only move toward
  // its target's cautious direction, never away from it), and a consumer choosing
  // between two candidate modifiers must be able to prefer the one that describes a
  // change actually made.
  observed_only: boolean;
  rationale: string;
  never_overrides: CoachPersonalSafetyGuardrail[];
}

export interface CoachOutcomeLearning {
  key: string;
  domain: string;
  metric_key: string;
  subject_key: string | null;
  stage: string | null;
  statement: string;
  expected: string;
  observed: string;
  change: string;
  confidence: CoachPersonalResponseConfidence;
  evidence_n: number;
  // How many of those `evidence_n` outcomes judged a decision the athlete actually
  // MADE, and the shorthand for "none of them did". Both are here because every
  // surface that renders `evidence_n` was saying "comparable decisions" about
  // outcomes on decisions that were only ever considered — a sentence outrunning its
  // evidence. A surface that cannot tell the two apart cannot word itself honestly.
  applied_n: number;
  observed_only: boolean;
  aligned_n: number;
  missed_n: number;
  contradictions: number;
  superseded_evidence_n: number;
  last_observed: string;
}

export interface CoachWhatWorksForYou {
  version: 2;
  learnings: CoachOutcomeLearning[];
  modifiers: CoachPersonalModifier[];
}

export interface CoachTrainingDrive {
  drive: "steady" | "push";
  standing: "steady" | "push";
  stance: { since: string; until: string; scope: "block" | "date"; words: string | null; days_left: number } | null;
  ended_until: string | null;
  licenses: string[];
  never_overrides: string[];
  /**
   * While push is in force: what the floors are holding against it RIGHT NOW, in the
   * athlete's terms (a day that cost something, a fresh brake, an open symptom, a health
   * finding that governs training, a recovery week). Empty = nothing holds. Read off the
   * same deterministic reads the day uses — never the composed envelope.
   */
  held_by?: string[];
  /** The coach's open "want to open the throttle?" ask (src/repo/push-offer.ts), or null. */
  offer?: { offered_on: string; evidence: string[]; until: string } | null;
}

export interface CoachContextEnvelope {
  now: CoachNowContext;
  profile: CoachRecord | null;
  location: EffectiveLocationContext;
  discipline: CoachDiscipline;
  training_intent: ResolvedTrainingIntent;
  // The athlete's drive and dated push stance (src/repo/training-drive-read.ts
  // trainingDriveForCoach). Optional: a context built before it existed carries none.
  training_drive?: CoachTrainingDrive | null;
  endurance_capacity: EnduranceCapacityRead | null;
  endurance_goal: CoachEnduranceGoal | null;
  endurance_schedule: CoachEnduranceSchedule | null;
  strength_schedule: CoachStrengthSchedule | null;
  movement_considerations: CoachMovementConsiderations | null;
  goal: CoachGoalCheck | null;
  goal_mode: CoachGoalMode;
  journey: CoachRecord | null;
  day_intake: CoachDayIntake;
  meal_plan: CoachRecord | null;
  plan: CoachRecord[];
  recent_sessions: CoachRecord[];
  recent_activities: CoachRecord[];
  /** The last week of runs/cardio read the way a coach reads a run: display units,
   * pace, avg/max HR off the linked watch row, the stated effort and the personal
   * HR model's read (src/repo/recent-cardio.ts). */
  recent_cardio: RecentCardioRead;
  training_signals: CoachRecord;
  garmin: CoachRecord | null;
  memory: CoachMemory[];
  learnings: CoachLearning[];
  health: CoachRecord[];
  imaging: {
    total: number;
    truncated: boolean;
    index: CoachRecord[];
    details: CoachRecord[];
    measurement_trends: CoachRecord[];
  };
  health_review: CoachRecord | null;
  context_events: CoachContextEvent[];
  directives: CoachDirective[];
  health_focus: CoachRecord | null;
  coaching_focus: CoachingFocus;
  signal_state: UnifiedSignalState;
  symptom_links: CoachSymptomLink[];
  health_synthesis: CoachRecord | null;
  directive_feedback: CoachRecord[];
  recovery: CoachRecoveryContext;
  checkins: CoachCheckin[];
  fueling: CoachFuelingFeedback[];
  underfueling: CoachRecord | null;
  cut_quality: CoachRecord | null;
  // The low-energy-availability watch, when a deficit is actually running: which
  // channels agree, whether the pattern is standing, and whether the fuel target has
  // been moved to protect it. Additive + optional, exactly like `fuel_demand`, so a
  // partial context builder or an imported DB never synthesizes one — and NULL when
  // nothing is being watched, so the block carries no key rather than a row of
  // falses. It never carries a target: the accepted target stays authoritative.
  energy_deficiency?: CoachRecord | null;
  // Which of the coming days carry the week's biggest work (a long run, a quality
  // session, a heavy lower day, a strength+run double) — so carbohydrate can be
  // biased toward them instead of one flat number being spread across seven very
  // different days. It never carries a target: the accepted nutrition target stays
  // authoritative, and this read only says which days are asking for more. Additive +
  // optional, so partial context builders and imported DBs never synthesize it.
  fuel_demand?: FuelDemandWeek | null;
  // The protein anchor and the OBSERVED intake band (src/repo/intake-band.ts): where
  // this athlete's weight turned, read only off complete logged days plus the
  // bodyweight response over the same weeks. Protein first; the band bounds energy
  // only. An observation — never a target and never a maintenance measurement, so it
  // never moves `capProtectiveRaise` or the accepted target. Additive + optional.
  intake_band?: ClientIntakeBand | null;
  family: CoachFamilyMember[];
  body_composition: CoachRecord | null;
  body_metrics: CoachRecord | null;
  supplements: CoachSupplement[];
  run_compliance: CoachRecord | null;
  program_block: CoachRecord | null;
  program_state: CoachProgramState;
  // Progress per movement unit and muscle (src/repo/capability-consumers.ts
  // capabilityPromptView): the overall line, the in-plan units with their verdict, the
  // qualifier that explains a flat one and the lifts feeding each, and the muscles. Names
  // and words only; null when program state carried no available read. Optional so
  // partial context builders never synthesize it. A sibling of program_state rather than
  // a field inside it: the prompts project it per site, and programStateForCoach stays the
  // per-lift read.
  capability?: CapabilityPromptView | null;
  // The plateau ladder's next lever for each STALLED movement on the plan
  // (src/repo/unit-plateau.ts unitPlateauForCoach): the movement, whether it is a compound
  // anchor, the lever (rep_scheme / set_quality / volume / variation), the plan lift it was
  // judged on, and a variation's candidate. Only movements with a lever to pull; an empty
  // list says nothing needs changing. Optional for the same reason as `capability`.
  unit_plateau?: UnitPlateauCoachEntry[] | null;
  performance: CoachRecord | null;
  program_balance: CoachRecord | null;
  // The weekly per-group set floor (landmark low..high) the plan is held to, with what
  // the current plan gives each group. `applies:false` with no targets when the
  // athlete's intent does not prioritize muscle/strength or a light week is in force.
  // Optional so partial context builders and imported DBs never synthesize it.
  weekly_set_targets?: CoachRecord | null;
  // The standing coverage gaps in the plan as written (plan-coverage.ts coverageGapFacts):
  // a floored group under its weekly floor or a movement family left out, in plain words,
  // with declined:true where the athlete already set the server's ask aside. Optional for
  // the same reason as weekly_set_targets.
  coverage_gaps?: CoachRecord[] | null;
  recent_load: CoachRecord[];
  // Saturated groups from acuteGates() — the decision input the "do NOT program
  // these" prompt block reads. `recent_load` stays the descriptive recency list
  // (groups touched in the last two days); this is the gate, looking back over
  // the residual's own window. Additive so a partial context builder never has
  // to synthesize it.
  acute_gates?: CoachRecord[];
  // The whole-week load picture (src/repo/week-training-load.ts): the rolling seven days
  // across every sport plus the lifting, key-run spacing, the cross-training day and the
  // next 48 hours. The prompt sites read it in place of `recent_load`. Optional so a
  // partial context builder never has to synthesize it.
  week_training_load?: CoachRecord | null;
  progression: CoachRecord[];
  strength_journey: CoachRecord | null;
  // Where each planned (or goal) lift stands, its best and which way it is going
  // (src/repo/lift-strength.ts), in the words every surface prints.
  lift_strength?: CoachRecord[];
  program_adjustments: CoachAdjustment[];
  run_zones: CoachRecord | null;
  // The PERSONAL heart-rate model: observed max, threshold, the zone bands in
  // bpm, and the basis + confidence each rests on. Never an age formula — an
  // athlete whose conversational pace sits at 160 bpm is a baseline, not an
  // anomaly, and a prompt handed a population band would prescribe against a
  // pulse this athlete does not have. Optional so partial context builders and
  // imported DBs never need to synthesize it.
  hr_model?: CoachRecord | null;
  // The calibration ladder: which tests are worth an opening right now (already
  // filtered to stale AND decision-relevant), and what has recently been
  // anchored — so the coach never asks for a test the athlete just ran.
  // Suggestions only; nothing here gates anything. Optional, same reason.
  calibration?: CoachRecord | null;
  run_plan: CoachRecord | null;
  // Does the lifting week compose with the running week — the heaviest lower day
  // against the long/quality run, plus any 3-hard-days-in-a-row stretch. The
  // structured counterpart to the evolution prompt's placement rule, so a proposed
  // restructure can be checked against the real week instead of against prose.
  // Optional so partial context builders and imported DBs never synthesize it.
  week_layout?: CoachRecord | null;
  // The training asks waiting on the athlete and the ones they recently declined, in one
  // line each (repo/standing-asks.ts). Null when there are none.
  standing_asks?: CoachRecord | null;
  // The race-build layer over the run plan: estimated finish + trend, pace bands off
  // the target, the ladder to race week, the leg map with the ride. `available:false`
  // without a dated race. Optional for the same reason as week_layout.
  race_build?: CoachRecord | null;
  flexible_training_agenda: CoachRecord | null;
  run_variety: CoachRecord | null;
  endurance_tests: CoachRecord[];
  groups_trajectory: CoachRecord | null;
  test_week: CoachRecord | null;
  dexa_targeting: CoachRecord | null;
  day_read: CoachRecord | null;
  insights: CoachRecord[];
  reaction_model: CoachRecord | null;
  // Learned from the athlete's OWN subjective signals (Brief overrides / morning
  // check-ins / post-target fueling reads). Additive + null-safe; a bounded few
  // humble patterns, params stripped. Optional so partial context builders and
  // imported DBs never need to synthesize it.
  felt_signals?: CoachRecord | null;
  // Learned CROSS-DOMAIN coincidences (endurance→strength interference, short-sleep→
  // fueling). Additive + null-safe; a bounded couple of humble patterns, params
  // stripped. Optional so partial context builders and imported DBs never synthesize it.
  learned_models?: CoachRecord | null;
  what_works_for_you: CoachWhatWorksForYou | null;
  // How often each kind of morning read is actually FOLLOWED, over a rolling window
  // of closed days. COUNTS ONLY — never a rate, never a grade, and never rendered to
  // the athlete: VISION.md bans graded numbers about the person, and adherence is the
  // most tempting thing in this system to turn into one. Deliberately NOT wired into
  // any promptData site either, so no prompt can quote it back; it exists so the
  // disagreement between what the Brief suggests and what the athlete does becomes
  // MEASURABLE (operator diagnostics, MCP/REST readers, the bounded coach-read loop)
  // before anyone retunes a rest/easy/train threshold off a hunch. Additive +
  // optional, so partial context builders and imported DBs never synthesize it.
  read_adherence?: CoachRecord | null;
  recent_decisions: CoachRecord[];
  // When the specialist team last met, whose opinion is on file and from when, and the
  // questions it is holding (src/repo/team-standing.ts). Chat only; the opinions are the
  // read_team_standing coach read. Optional so partial context builders never synthesize it.
  team_standing?: CoachRecord | null;
  trajectory: CoachRecord | null;
  whole_person_trajectory: CoachRecord | null;
  // The block's goal priority order plus, per goal, the next milestone on its road
  // (strength objectives with fits/stretch/beyond-this-block words, never a percent).
  // Optional so partial context builders and imported DBs never synthesize it.
  road_ahead?: CoachRecord | null;
  context_today: CoachRecord | null;
  // What the NEXT day already holds — the context events whose `start_date` is
  // tomorrow, with the one judgement the look-ahead makes (`blocks_training`, by kind)
  // already applied. `context_events` carries the same rows and always has, which is
  // why the agent could see the appointment while the deterministic floor could not;
  // this key is the resolved question rather than the raw list, so the prompt and the
  // day-read rule that re-times a discretionary rest are looking at ONE answer.
  //
  // Additive + optional, like `read_adherence`: a partial context builder or an
  // imported DB never synthesizes it, and it stays out of the required/array key lists.
  tomorrow_holds?: CoachRecord | null;
  // The road the day sits on (src/repo/today-path.ts todayPathPromptView): race
  // estimate, weight and anchor lift with their trends, the next milestones and the
  // week's one lever. Set ONLY by the Brief's prompt builder (buildDayReadPrompt) —
  // getCoachContext never computes it. Additive + optional, like `tomorrow_holds`.
  today_path?: CoachRecord | null;
  // Which session lands on which DATE, today through next Sunday
  // (src/domain/training/dated-week.ts, a projection of the Plan strip's own week). Set
  // ONLY by the chat prompt builder (buildChatPrompt) — getCoachContext never computes
  // it, so no other build pays for two weeks of planWeek. Additive + optional, like
  // `today_path`.
  dated_week?: CoachRecord | null;
  // Round W2.2: the most common hour recent sessions were logged, bucketed into a
  // plain part-of-day label. Derived from session timestamps so chat (and any other
  // site that carries it) can answer "when do they usually train?" itself instead of
  // asking — null on thin history (nothing to derive from yet). Additive + optional,
  // like `tomorrow_holds`: a partial context builder never synthesizes it.
  typical_training_hour?: CoachRecord | null;
  // Round W3.4: the ADVISORY session constraints the recovery science produces —
  // short sleep downgrading injury-exposed elements (no PR attempts, no plyometrics)
  // while the session itself is KEPT, and a sustained stressful stretch trimming SETS
  // while intensity holds. Each item names what to TRADE, never what to cancel: they
  // inform selection and never override progression (the standing law for subjective
  // and recovery signals), and nothing renders them to the athlete as a verdict.
  // Null on an ordinary day. Additive + optional, like `tomorrow_holds`: a partial
  // context builder or an imported DB never synthesizes it.
  training_constraints?: CoachRecord | null;
  next_step: CoachRecord | null;
  // Cheap, athlete-volunteered context tags (travel/drinks/rough sleep/work crunch/
  // feeling off) over a trailing window — evidence for the quiet cross-domain insight
  // search to test against outcomes ("three travel weeks each preceded a flat HRV
  // stretch"). `context_events` only ever carries what's ACTIVE today; a tag is a
  // single day that's over by tomorrow, so a durable window needs its own key.
  // Additive + optional, like `tomorrow_holds`: a partial context builder or an
  // imported DB never synthesizes it.
  recent_context_tags?: CoachRecord[] | null;
  /** What they plan to do besides the plan (src/repo/planned-activity.ts); null when nothing. */
  planned_activities?: CoachRecord[] | null;
}

export type CoachContext = CoachContextEnvelope;
export type PartialCoachContext = Partial<CoachContextEnvelope>;

export const COACH_CONTEXT_REQUIRED_KEYS = [
  "now",
  "profile",
  "location",
  "discipline",
  "training_intent",
  "endurance_capacity",
  "goal_mode",
  "day_intake",
  "memory",
  "learnings",
  "context_events",
  "directives",
  "recovery",
  "coaching_focus",
  "whole_person_trajectory",
  "what_works_for_you",
  "recent_decisions",
  "program_state",
  "program_adjustments",
  "day_read",
  "context_today",
  "next_step",
] as const satisfies readonly (keyof CoachContextEnvelope)[];

export const COACH_CONTEXT_ARRAY_KEYS = [
  "plan",
  "recent_sessions",
  "recent_activities",
  "memory",
  "learnings",
  "health",
  "context_events",
  "directives",
  "symptom_links",
  "directive_feedback",
  "checkins",
  "fueling",
  "family",
  "supplements",
  "recent_load",
  "acute_gates",
  "progression",
  "program_adjustments",
  "endurance_tests",
  "insights",
  "recent_decisions",
] as const satisfies readonly (keyof CoachContextEnvelope)[];

export function isCoachRecord(value: unknown): value is CoachRecord {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function isCoachMemory(value: unknown): value is CoachMemory {
  return isCoachRecord(value) && typeof value.id === "number" && typeof value.content === "string";
}

export function isCoachContextEnvelope(value: unknown): value is CoachContextEnvelope {
  if (!isCoachRecord(value)) return false;
  for (const key of COACH_CONTEXT_REQUIRED_KEYS) {
    if (!Object.hasOwn(value, key)) return false;
  }
  for (const key of COACH_CONTEXT_ARRAY_KEYS) {
    if (!Array.isArray(value[key])) return false;
  }
  return (
    isCoachRecord(value.now) &&
    isCoachRecord(value.location) &&
    isCoachRecord(value.discipline) &&
    isCoachRecord(value.training_intent) &&
    (value.endurance_capacity == null || isCoachRecord(value.endurance_capacity)) &&
    typeof value.goal_mode === "string" &&
    isCoachRecord(value.day_intake) &&
    Array.isArray((value.day_intake as CoachRecord).entries) &&
    isCoachRecord(value.program_state) &&
    Array.isArray((value.program_state as CoachRecord).lifts) &&
    isCoachRecord(value.coaching_focus)
  );
}
