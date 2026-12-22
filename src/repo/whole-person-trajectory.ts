import { db } from "../db.js";
import { chosenRunVolume, CHOSEN_RUN_WORDS } from "./chosen-run-volume.js";
import { effectiveGoalMode, getEnduranceGoal, getPrimaryDiscipline, getProfile } from "./profile.js";
import { getActiveBlock } from "./program-blocks.js";
import { addDaysISO, daysBetweenISO, joinList, localDateISO } from "./shared.js";
import { copyDeep, requestMemo } from "./request-memo.js";
import { withSymptomClosures } from "./injury-symptom-link.js";
import { getMarkerHistory, lsqSlopePerDay } from "./health.js";
import { completedIntakeRange } from "./intake-window.js";
import { changeOver, countedEstimates, liftStrength, type LiftStrength } from "./lift-strength.js";
import { comparableLiftDates, exposureEasing, sessionCountsTowardLiftTrajectory } from "./lift-comparability.js";
import { latestNutritionTargetRaise, nutritionTargetKcalByDay } from "./nutrition.js";
import { painAreaLoadsExercise } from "./pain-relevance.js";
// Straight from the leaf that DECLARES them (propagation.ts only re-exports these).
// Going through propagation.ts would pull this module into propagation -> coach ->
// whole-person-trajectory, a cycle that buys nothing: the zone table is pure data.
import { matchOptimalZone, optimalDistance } from "./propagation-data.js";
import { withoutShadowActivities } from "./activities.js";
import { dailyManualWeighIns } from "./bodyweight.js";
import { exerciseIdentityKey } from "./exercise-canon.js";
import { doseAdoptedAfterLog, loadAtOrAbove } from "./outcome-comparability.js";
// Called at read time only, so the program-state -> coach -> this-module cycle
// never touches an uninitialized binding; the recency window has ONE owner.
import { liftTrainedRecently } from "./program-state.js";
import { getTrainingIntent, type TrainingPriority } from "./training-intent.js";
import { isoDay } from "../lib/dates.js";

export type WholePersonVerdict = "better" | "holding" | "worse" | "unknown";
export type WholePersonDomain =
  | "strength"
  | "endurance"
  | "body_composition"
  | "metabolic_health"
  | "recovery_wellbeing";

export interface WholePersonDomainRead {
  domain: WholePersonDomain;
  verdict: WholePersonVerdict;
  why: string;
  evidence_keys: string[];
  parked: boolean;
  /**
   * Why this window cannot attribute the domain's direction to the program.
   *
   * A "worse" read with a confounder is still WORSE — the regression stays
   * visible and is never softened away — but it is no longer UNEXPLAINED, and
   * `unexplained_worse` is what triggers a revision. Machine register, third
   * person, one sentence per cause: these are evidence lines, not athlete voice.
   *
   * Only LIVE explanations appear here. One whose remedy was already delivered
   * and outlived is spent — it drops out of this list (so the revision it was
   * suppressing finally opens) and survives as dated history inside `why`.
   */
  confounders: string[];
  /**
   * Strength only: how the lifts trained inside the current window moved. Machine
   * register for consumers (the performance channel reads the verdict these
   * produce, never a count of its own) — never a number shown to the athlete.
   */
  lift_counts?: StrengthLiftCounts;
}

/**
 * The strength domain's lift tally. `improving`/`declining`/`steady` cover only
 * lifts trained inside LIFT_CURRENT_WINDOW_DAYS (a lift untrained for weeks has no
 * present trend — it is `not_recent`). `prescribed_lower` counts lifts whose only
 * slide came from exposures where the card asked for less than the prior load and
 * the athlete completed it; those read `steady`, never `declining`.
 */
export interface StrengthLiftCounts {
  improving: number;
  declining: number;
  steady: number;
  prescribed_lower: number;
  not_recent: number;
}

// A domain is not "worse" because one lift in fifteen dipped. The decline must be
// a meaningful share of what was trained recently: MORE lifts sliding than
// advancing, and either at least two of them or more than half the rotation (so a
// one-lift athlete whose one lift slides still reads down). Exported so every
// consumer that asks "is strength under strain?" applies this bar rather than
// deriving a stricter one of its own.
export const STRENGTH_DECLINE_MIN_LIFTS = 2;

export function strengthDeclineIsMeaningful(counts: {
  improving: number;
  declining: number;
  steady?: number;
}): boolean {
  const improving = Math.max(0, Number(counts.improving) || 0);
  const declining = Math.max(0, Number(counts.declining) || 0);
  const steady = Math.max(0, Number(counts.steady) || 0);
  if (declining === 0 || declining <= improving) return false;
  return declining >= STRENGTH_DECLINE_MIN_LIFTS || declining * 2 > improving + declining + steady;
}

export interface WholePersonTrajectory {
  window: { start: string; end: string; days: number };
  objective: "everything better";
  phase: {
    name: string | null;
    optimizes: string[];
    floors: string[];
    protects: WholePersonDomain[];
    parks: WholePersonDomain[];
  };
  domains: WholePersonDomainRead[];
  unexplained_worse: WholePersonDomain[];
  revision_needed: boolean;
  line: string;
}

function average(values: number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function halves(values: Array<{ date: string; value: number }>): { first: number | null; last: number | null } {
  const ordered = [...values].sort((a, b) => a.date.localeCompare(b.date));
  if (ordered.length < 4) return { first: null, last: null };
  const half = Math.max(2, Math.floor(ordered.length / 2));
  return {
    first: average(ordered.slice(0, half).map((row) => row.value)),
    last: average(ordered.slice(-half).map((row) => row.value)),
  };
}

function compare(
  first: number | null,
  last: number | null,
  tolerance: number,
  lowerIsBetter = false
): WholePersonVerdict {
  if (first == null || last == null) return "unknown";
  const delta = last - first;
  if (Math.abs(delta) <= tolerance) return "holding";
  const improving = lowerIsBetter ? delta < 0 : delta > 0;
  return improving ? "better" : "worse";
}

// ---------- why a regression might not be the program's fault ----------
//
// The evaluators have had this discipline all along: `contextEventConfounders`
// (src/domain/brain/evaluation-service.ts) refuses a decisive verdict from a
// window a trip, an injury or an illness ran through. This read did not, so a
// strength slide with a perfectly good explanation reached the scheduler as an
// `unexplained_worse` and opened a case conference about it.
//
// The rules below MIRROR that module rather than importing it: this is `repo/`
// and that is `domain/`, and reaching upward from here would close a cycle
// through half the layer. evaluation-service.ts stays the source of truth for the
// horizon semantics; if these drift apart, that one is right.
const DISRUPTIVE_CONTEXT = /\b(trip|travel|injur|ill|sick|stress|medicat|supplement|surgery|hospital|bereave|grief)\b/i;
const OPEN_ENDED_CONTEXT_HORIZON_DAYS = 14;
const OPEN_ENDED_CONTEXT_HORIZON_MAX_DAYS = 120;

// A body shedding weight this fast is in a real energy deficit, and an est-1RM
// sliding under one is the expected cost of the cut rather than a program that
// stopped working. MEASURED, never intended: a "lose" goal alone would confound
// every cutting athlete's every regression forever, which is the same permanent
// silence the open-ended context event once caused.
const UNDERFUEL_LB_PER_WEEK = 1.0;
const UNDERFUEL_MIN_WEIGH_INS = 4;
// …or logged intake that actually came in under the target accepted FOR THOSE
// DAYS, on enough readable days to mean something. Ten days is the shortest span
// that is more than one hard week.
const UNDERFUEL_INTAKE_FRACTION = 0.9;
const UNDERFUEL_MIN_CREDIBLE_DAYS = 10;

// ---------- an explanation that was already tested and did not hold ----------
//
// A confounder answers "why did this slide?", and while that answer stands there
// is nothing for a case conference to convene about. But an answer only stays an
// answer until something acts on it. Once the remedy the explanation implies was
// actually DELIVERED, the lift has since been trained real times under it, and
// the slide continued anyway, the explanation has been TESTED and it failed. It
// stays on the record as history — it stops suppressing the conference.
//
// Without this, the suppression was permanent by construction: the fueling read
// USED to judge every day's intake against the target in force at the END of the
// window, so raising the target raised the bar days already eaten to the old one
// were measured against, and the explanation re-earned itself out of its own
// remedy, forever. The arm no longer works that way — each day is paired with
// the bar that was in force that day — but the clock below is what makes the
// suppression bounded rather than conditional on the arm's arithmetic, and it
// bounds the context and (arm-independent) fueling explanations alike.
//
// The two thresholds are the shape the expectation contract already uses for
// "don't judge a lift that wasn't trained since" — `confounder_policy:
// "require_exposure"` with `minimum_data: { exposures: 3 }`
// (src/repo/brain/change-expectations.ts). Fourteen days is the shortest span
// that holds two of most training weeks, so a remedy gets a real hearing before
// anyone calls it spent.
const EXPLANATION_TEST_DAYS = 14;
const EXPLANATION_TEST_EXPOSURES = 3;
// A rounding nudge to a macro split is not a fueling remedy. Only a raise big
// enough to be a deliberate answer to a strength slide counts as one delivered.
const EXPLANATION_TEST_MIN_KCAL_RAISE = 100;

type ConfounderKind = "context" | "fueling" | "symptom";

interface ConfounderEntry {
  kind: ConfounderKind;
  /** The evidence line itself. Machine register, third person, one sentence. */
  sentence: string;
  /**
   * The day the remedy this explanation implies took effect — the calorie
   * target's raise, the context event's real end.
   *
   * Null means nothing was ever delivered, and a null date can NEVER be spent:
   * elapsed time alone does not expire an explanation, only a tested one does.
   * That is also what keeps this adherence-neutral — the raise is the test
   * whether or not the athlete ate it, so "they didn't eat more" is never what
   * re-opens the conference.
   */
  tested_from: string | null;
  /** What was delivered, dated and factual, for the record. */
  tested_by: string | null;
}

interface StrengthExplanations {
  /** Live explanations. These still suppress, and they are the public DTO. */
  live: string[];
  /** Tested, outlived, kept as dated history in `why`. These suppress nothing. */
  spent: string[];
}

function contextEventEffectiveEnd(row: {
  end_date?: unknown;
  resolved_at?: unknown;
  start_date?: unknown;
  expected_recovery_days?: unknown;
}): string | null {
  const explicit = isoDay(row.end_date) || isoDay(row.resolved_at);
  if (explicit) return explicit;
  const start = isoDay(row.start_date);
  if (!start) return null;
  const recovery = Number(row.expected_recovery_days);
  const horizon =
    Number.isFinite(recovery) && recovery > 0
      ? Math.min(OPEN_ENDED_CONTEXT_HORIZON_MAX_DAYS, Math.trunc(recovery))
      : OPEN_ENDED_CONTEXT_HORIZON_DAYS;
  return addDaysISO(start, horizon) ?? start;
}

function contextConfounders(start: string, end: string): ConfounderEntry[] {
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = db
      .prepare(
        `SELECT id, kind, title, detail, start_date, end_date, resolved_at, expected_recovery_days, meta_json
           FROM context_events
          WHERE COALESCE(archived, 0) = 0
            AND COALESCE(start_date, ?) <= ?
            AND COALESCE(end_date, ?) >= ?
          ORDER BY COALESCE(start_date, ''), id LIMIT 100`
      )
      .all(start, end, end, start) as Array<Record<string, unknown>>;
    // An injury closed through its twin training symptom ends on that symptom's date.
    rows = withSymptomClosures(rows, localDateISO());
  } catch {
    return [];
  }
  const out: ConfounderEntry[] = [];
  for (const row of rows) {
    const effectiveEnd = contextEventEffectiveEnd(row);
    if (effectiveEnd == null || effectiveEnd < start) continue;
    const kind = String(row.kind ?? "");
    let meta = "";
    try {
      meta = row.meta_json ? String(row.meta_json) : "";
    } catch {
      meta = "";
    }
    const material =
      kind === "trip" || kind === "injury"
        ? true
        : DISRUPTIVE_CONTEXT.test(`${kind} ${String(row.title ?? "")} ${String(row.detail ?? "")} ${meta}`);
    if (!material) continue;
    const label = String(row.title ?? row.kind ?? "context event")
      .trim()
      .slice(0, 100);
    // A CLOSED event carries its own remedy: it is over, and the days after it
    // are the test of whether it was ever the reason. An OPEN one has no such
    // date — `contextEventEffectiveEnd` synthesizes a horizon so the query can
    // bound itself, but a synthesized end is a guess and must never be read as
    // "the trip finished", so an open event is never spent.
    const closedOn = isoDay(row.end_date) || isoDay(row.resolved_at) || null;
    out.push({
      kind: "context",
      sentence: `Context event '${label}' overlapped this window.`,
      tested_from: closedOn,
      tested_by: closedOn ? `context event '${label}' ended on ${closedOn}` : null,
    });
  }
  return out;
}

function fuelingConfounders(start: string, end: string): ConfounderEntry[] {
  const out: ConfounderEntry[] = [];
  // BOTH arms below share one remedy — the calorie target going up — so the
  // remedy is looked up once for the kind rather than per sentence.
  //
  // A remedy tests only the explanation it was DELIVERED AGAINST, which is why
  // the raise is bounded to this window (`notBefore: start`). Without that
  // bound, any raise anywhere in recorded history that was never walked back
  // satisfies "≥14 days elapsed" and "≥3 exposures since" for free, and a
  // +500 kcal answer to last year's slide would permanently retire fueling as
  // an explanation for every deficit an athlete ever has again. The context arm
  // already holds this line — it drops events whose effective end precedes the
  // window start — and this mirrors it.
  const raise = (() => {
    try {
      return latestNutritionTargetRaise(end, EXPLANATION_TEST_MIN_KCAL_RAISE, start);
    } catch {
      return null;
    }
  })();
  const testedFrom = raise?.effective_date ?? null;
  const testedBy = raise
    ? `the calorie target rose ${Math.round(raise.delta_kcal)} kcal to ${Math.round(raise.to_kcal)}, effective ${raise.effective_date}`
    : null;
  try {
    // One weigh-in per day: the minimum-weigh-ins bar counts DAYS weighed, not taps.
    const weights: Array<{ date: string; weight_lb: number }> = dailyManualWeighIns({
      since: start,
      through: end,
      limit: 500,
    });
    const points = weights
      .map((row) => ({ date: isoDay(row.date), value: Number(row.weight_lb) }))
      .filter((point) => Number.isFinite(point.value) && point.value > 0);
    if (points.length >= UNDERFUEL_MIN_WEIGH_INS) {
      const perWeek = (lsqSlopePerDay(points) ?? 0) * 7;
      if (perWeek <= -UNDERFUEL_LB_PER_WEEK) {
        out.push({
          kind: "fueling",
          sentence: `Bodyweight fell about ${Math.abs(Math.round(perWeek * 10) / 10)} lb a week across this window, an energy deficit large enough to account for lost strength on its own.`,
          tested_from: testedFrom,
          tested_by: testedBy,
        });
      }
    }
  } catch {
    /* no weigh-in history is no fueling evidence, never a claim about one */
  }
  try {
    // Every day is judged against the bar that was in force THAT day. So a raise
    // delivered to answer a slide moves the bar from its effective date FORWARD
    // and no further: days already eaten to the old target keep being measured
    // against the old target, and the days since the raise are measured against
    // the raise — which is not the arm feeding itself, it is the only question
    // worth asking about them. The comparison is energy-weighted (everything
    // eaten against everything prescribed over the paired days) and so reduces
    // exactly to the old flat mean whenever the target never moved.
    //
    // A day with no accepted target in force — anything before the first target
    // this athlete ever had — is dropped from BOTH sides rather than compared
    // against a number that did not exist for it.
    //
    // What still bounds this arm is the explanation-expiry clock above rather
    // than its own arithmetic: `tested_from` / `spendExplanation` retire the
    // explanation once a raise has been delivered, given fourteen days and
    // genuinely trained under, whatever intake did in the meantime.
    const bars = nutritionTargetKcalByDay(start, end);
    if (bars.size) {
      const intake = completedIntakeRange(start, end, end);
      const barred = intake.days
        .filter((day) => day.credible)
        .map((day) => ({ kcal: day.kcal, target: bars.get(day.date) }))
        .filter((day): day is { kcal: number; target: number } => day.target != null);
      // The sum is energy-weighted, so a single wild bar could own the verdict —
      // and `setNutritionTarget` CLAMPS an absurd kcal to its ceiling rather than
      // rejecting it, so a fat-fingered acceptance lands as a real row. A bar
      // more than twice, or less than half, the window's median bar is not the
      // same prescription regime; those days drop from both sides the way an
      // unbarred day does, instead of manufacturing an explanation.
      const sortedBars = barred.map((day) => day.target).sort((a, b) => a - b);
      const medianBar = sortedBars.length ? sortedBars[(sortedBars.length - 1) >> 1] : 0;
      const paired = barred.filter((day) => day.target >= medianBar * 0.5 && day.target <= medianBar * 2);
      if (paired.length >= UNDERFUEL_MIN_CREDIBLE_DAYS) {
        const eaten = paired.reduce((sum, day) => sum + day.kcal, 0);
        const prescribed = paired.reduce((sum, day) => sum + day.target, 0);
        if (eaten < prescribed * UNDERFUEL_INTAKE_FRACTION) {
          out.push({
            kind: "fueling",
            sentence: `Logged intake averaged ${Math.round(eaten / paired.length)} kcal against an accepted target averaging ${Math.round(prescribed / paired.length)} kcal across ${paired.length} readable days, so this window was underfuelled relative to what was planned.`,
            tested_from: testedFrom,
            tested_by: testedBy,
          });
        }
      }
    }
  } catch {
    /* an unreadable intake window is silence, not evidence */
  }
  return out;
}

/**
 * An open symptom that could account for the lifts that slid.
 *
 * Two scopes, two different questions. An AREA watch has to actually load one of
 * the regressing movements — that is what `painAreaLoadsExercise` is for, and a
 * shoulder watch explains nothing about a squat. A SYSTEMIC watch names no place,
 * so it can never establish movement relevance (that law holds), but "everything
 * feels off" IS an explanation for a whole DOMAIN moving down, which is the
 * question being asked here. `sessions.joint_pain` is read alongside the
 * lifecycle table for the reason reaction-model states: that is where the athlete
 * actually writes it at session finish, and only some of those notes ever become
 * a lifecycle row.
 *
 * A symptom NEVER expires the way a trip or a calorie target does, so every
 * entry below leaves `tested_from` null. The others are past events whose remedy
 * can be delivered and then judged; an ACTIVE symptom is not history at all, it
 * is live evidence still being reported today. Training through pain for three
 * weeks is not a failed test of the pain — it is the pain, continuing. Only the
 * symptom resolving ends it, and a resolved symptom stops matching the query.
 */
function symptomConfounders(
  start: string,
  end: string,
  regressing: Array<{ name: string; muscle_group: string | null }>
): ConfounderEntry[] {
  const out: ConfounderEntry[] = [];
  const unexpirable = (sentence: string): ConfounderEntry => ({
    kind: "symptom",
    sentence,
    tested_from: null,
    tested_by: null,
  });
  try {
    const events = db
      .prepare(
        `SELECT area_text, scope, last_reported_on FROM training_symptom_events
          WHERE status = 'active' AND onset_on <= ?
            AND (resolved_on IS NULL OR resolved_on > ?)
            AND last_reported_on >= ?
          ORDER BY last_reported_on DESC, id DESC LIMIT 50`
      )
      .all(end, start, start) as Array<{ area_text: string; scope: string | null; last_reported_on: string }>;
    for (const event of events) {
      if (String(event.scope ?? "area") === "systemic") {
        out.push(
          unexpirable(
            `An unresolved whole-body symptom ('${String(event.area_text).slice(0, 60)}') was open across this window.`
          )
        );
        continue;
      }
      const hit = regressing.find((exercise) => painAreaLoadsExercise(String(event.area_text), exercise));
      if (hit) {
        out.push(
          unexpirable(
            `An unresolved ${String(event.area_text).slice(0, 60)} symptom, last spoken about on ${isoDay(event.last_reported_on)}, covers what ${hit.name} loads.`
          )
        );
      }
    }
  } catch {
    /* no lifecycle table is no symptom evidence */
  }
  try {
    const notes = db
      .prepare(
        `SELECT date, joint_pain FROM sessions
          WHERE date BETWEEN ? AND ? AND joint_pain IS NOT NULL AND trim(joint_pain) <> ''
          ORDER BY date DESC, id DESC LIMIT 100`
      )
      .all(start, end) as Array<{ date: string; joint_pain: string }>;
    for (const note of notes) {
      const hit = regressing.find((exercise) => painAreaLoadsExercise(String(note.joint_pain), exercise));
      if (hit) {
        out.push(unexpirable(`Joint pain was logged on ${isoDay(note.date)} covering what ${hit.name} loads.`));
        break; // one is enough to explain the window; a list of them is noise
      }
    }
  } catch {
    /* same */
  }
  return out;
}

/**
 * One lift's comparable exposure dates through the window end, read at most once
 * per lift for a whole explanation pass.
 *
 * Every explanation carrying a remedy asks the same question of the same lifts,
 * and `comparableLiftDates` re-grades the recovery dose of every session the lift
 * appears in to answer it — so unmemoized, E explanations across L regressing
 * lifts issued E×L scans of the log. The two fueling arms in particular share one
 * `tested_from`, so they were re-asking a question they had already answered. The
 * memo is per CALL, held in the closure that builds it: a module-level cache
 * would make a trajectory read depend on what a previous read happened to look at.
 */
type LiftExposureDates = (name: string) => Set<string>;

/**
 * How many times one of the lifts that slid was ACTUALLY trained since a remedy
 * landed — the difference between "we changed something" and "we changed
 * something and then found out".
 *
 * `comparableLiftDates` (behind `dates`) is the counter rather than a fresh query
 * because it is the one that excludes a compliant recovery week, which matters
 * exactly here: a remedy delivered right before a deload would otherwise read as
 * tested by sessions that were never a strength test at all. Strictly AFTER the
 * remedy date, so the day it took effect is not counted as evidence about itself.
 *
 * The best-covered regressing lift is what answers for the domain: if any lift
 * that slid was genuinely retrained under the remedy and still slid, the remedy
 * got its hearing. Case-insensitive lift identity is `comparableLiftDates`'s own
 * (`e.name = ? COLLATE NOCASE`) and matches how `strengthRead` names them, so
 * nothing is re-resolved here.
 */
function exposuresSinceRemedy(
  regressing: Array<{ name: string; muscle_group: string | null }>,
  after: string,
  dates: LiftExposureDates
): { exposures: number; lift: string | null } {
  let best: { exposures: number; lift: string | null } = { exposures: 0, lift: null };
  for (const lift of regressing) {
    const count = [...dates(lift.name)].filter((date) => date > after).length;
    if (count > best.exposures) best = { exposures: count, lift: lift.name };
  }
  return best;
}

/** Has this explanation's remedy been delivered, given time, and outlived? */
function spendExplanation(
  entry: ConfounderEntry,
  end: string,
  regressing: Array<{ name: string; muscle_group: string | null }>,
  dates: LiftExposureDates
): string | null {
  // The one kind that can never expire, stated where the decision is made rather
  // than left implicit in a null date. See symptomConfounders for why.
  if (entry.kind === "symptom") return null;
  if (!entry.tested_from || !entry.tested_by) return null;
  const elapsed = daysBetweenISO(end, entry.tested_from);
  if (elapsed == null || elapsed < EXPLANATION_TEST_DAYS) return null;
  const { exposures, lift } = exposuresSinceRemedy(regressing, entry.tested_from, dates);
  if (!lift || exposures < EXPLANATION_TEST_EXPOSURES) return null;
  // Plural is unconditional: nothing reaches this line under three exposures.
  return `${entry.sentence} That explanation has already been tested: ${entry.tested_by}, and ${exposures} comparable ${lift} exposures have been logged since without the slide stopping.`;
}

function strengthRegressionExplanations(
  start: string,
  end: string,
  regressing: Array<{ name: string; muscle_group: string | null }>
): StrengthExplanations {
  const seen = new Set<string>();
  const live: string[] = [];
  const spent: string[] = [];
  const exposureDates = new Map<string, Set<string>>();
  // Case-insensitive because that is `comparableLiftDates`'s own lift identity
  // (`e.name = ? COLLATE NOCASE`); two spellings of one lift must share an entry.
  const dates: LiftExposureDates = (name) => {
    const key = name.toLowerCase();
    const cached = exposureDates.get(key);
    if (cached) return cached;
    let read: Set<string>;
    try {
      read = comparableLiftDates(name, end);
    } catch {
      read = new Set(); // an unreadable log is no exposure, never an assumed one
    }
    exposureDates.set(key, read);
    return read;
  };
  for (const entry of [
    ...contextConfounders(start, end),
    ...fuelingConfounders(start, end),
    ...symptomConfounders(start, end, regressing),
  ]) {
    if (seen.has(entry.sentence)) continue;
    seen.add(entry.sentence);
    const tested = spendExplanation(entry, end, regressing, dates);
    if (tested) spent.push(tested);
    else live.push(entry.sentence);
  }
  // Suppression is per-DOMAIN but spending is per-ENTRY, and that asymmetry is
  // the point: one live explanation is still an explanation, so `live` staying
  // non-empty keeps the conference closed no matter how many others are spent.
  // The guard downstream reads `confounders.length` and needs no change.
  return { live, spent };
}

// ---------- a dip the card asked for ----------
//
// The same law the recovery-dose exclusion above holds for a whole session, held
// per lift: a deliberately reduced exposure the athlete COMPLETED is not a failed
// strength test. When the day's card prescribed a load below the lift's own prior
// load (the persisted full-load reference — the recent working weight, else the
// un-reduced plan target), the athlete met or exceeded that card, and the top set
// stayed at or under the prior load, the lower est-1RM is the prescription's, not
// the body's. Work at full load is evidence whatever the card said
// (`performed_at_full_load`), a card the athlete fell short of still counts, and a
// row with no stored reference is absence — nothing is set aside on a guess.
type StoredDose = {
  movement_key?: unknown;
  exercise?: unknown;
  challenge_verdict?: unknown;
  performed_at_full_load?: unknown;
  prescribed?: { target_weight?: unknown } | null;
  achieved?: { top_weight?: unknown } | null;
  full_load_reference?: { target_weight?: unknown; recent_working_weight?: unknown } | null;
};

function finiteLoad(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n !== 0 ? n : null;
}

// Asked once per (session, lift) by the per-movement read (movement-standing.ts), so one
// session's outcome row is parsed once per request rather than once per lift it logged.
function storedDosesForSession(sessionId: number): StoredDose[] {
  return requestMemo(`stored_doses:${String(sessionId)}`, () => storedDosesForSessionRead(sessionId), copyDeep);
}

function storedDosesForSessionRead(sessionId: number): StoredDose[] {
  try {
    const row = db
      .prepare(`SELECT facts_json FROM daily_session_outcomes WHERE session_id = ? ORDER BY id DESC LIMIT 1`)
      .get(sessionId) as { facts_json?: string } | undefined;
    return storedDosesFromFacts(row?.facts_json);
  } catch {
    return []; // an unreadable outcome is no prescription evidence
  }
}

// One outcome row's dose evidence, the card's own asks only.
function storedDosesFromFacts(factsJson: unknown): StoredDose[] {
  if (!factsJson) return [];
  try {
    const facts = JSON.parse(String(factsJson));
    // Work logged before its card existed had no prescription: the card never asked it for anything.
    return Array.isArray(facts?.dose_evidence)
      ? (facts.dose_evidence as StoredDose[]).filter((dose) => !doseAdoptedAfterLog(dose))
      : [];
  } catch {
    return []; // an unreadable outcome is no prescription evidence
  }
}

function safeIdentity(name: string): string {
  try {
    return exerciseIdentityKey(name);
  } catch {
    return name.trim().toLowerCase();
  }
}

// The one dose a (session's doses, lift) pair is judged on, then the card's ask.
function lighterByCard(doses: readonly StoredDose[], exercise: string, identity: (name: string) => string): boolean {
  if (!doses.length) return false;
  const key = identity(String(exercise));
  const dose = doses.find(
    (candidate) =>
      String(candidate.movement_key ?? "") === key ||
      (candidate.exercise != null && identity(String(candidate.exercise)) === key)
  );
  return dose ? cardAskedForLess(dose) : false;
}

/** How many session ids one batched outcome query binds (well under SQLite's parameter limit). */
const LIGHTER_BATCH_CHUNK = 400;

/**
 * `exposureLighterOnPurpose` for MANY (session, lift) pairs, read in one pass: the outcome
 * rows of every session in `sessionIds` are fetched in one query (the latest row per
 * session, as the single read takes it), each lift name's identity key is resolved once,
 * and — when the caller already knows these sessions are not compliant recovery-dose
 * sessions (`recoveryChecked: true`, e.g. it filtered them through
 * `sessionCountsTowardLiftTrajectory`) — the recovery-dose read is skipped. Same answer as
 * `exposureLighterOnPurpose(sessionId, exercise)` for every pair (a session outside
 * `sessionIds` falls back to that single read). Read-only.
 */
export function lighterOnPurposeReader(
  sessionIds: Iterable<number>,
  opts: { recoveryChecked?: boolean } = {}
): (sessionId: number, exercise: string) => boolean {
  const ids = [...new Set([...sessionIds].map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  const doses = new Map<number, StoredDose[]>();
  for (let i = 0; i < ids.length; i += LIGHTER_BATCH_CHUNK) {
    const chunk = ids.slice(i, i + LIGHTER_BATCH_CHUNK);
    let rows: Array<{ session_id: number; facts_json?: string }> = [];
    try {
      rows = db
        .prepare(
          `SELECT session_id, facts_json FROM daily_session_outcomes
            WHERE session_id IN (${chunk.map(() => "?").join(",")}) ORDER BY id DESC`
        )
        .all(...chunk) as any[];
    } catch {
      rows = []; // an unreadable outcome is no prescription evidence
    }
    for (const id of chunk) doses.set(id, []);
    const seen = new Set<number>();
    for (const row of rows) {
      const id = Number(row.session_id);
      if (seen.has(id)) continue; // the latest row only (ORDER BY id DESC)
      seen.add(id);
      doses.set(id, storedDosesFromFacts(row.facts_json));
    }
  }
  const identities = new Map<string, string>();
  const identity = (name: string): string => {
    let key = identities.get(name);
    if (key == null) {
      key = safeIdentity(name);
      identities.set(name, key);
    }
    return key;
  };
  const compliant = new Map<number, boolean>();
  return (sessionId: number, exercise: string): boolean => {
    const id = Number(sessionId);
    if (!doses.has(id)) return exposureLighterOnPurpose(id, exercise, opts);
    if (!opts.recoveryChecked) {
      let recovery = compliant.get(id);
      if (recovery == null) {
        try {
          recovery = !sessionCountsTowardLiftTrajectory(id);
        } catch {
          recovery = false; // an unreadable session dose is no evidence of a lighter prescription
        }
        compliant.set(id, recovery);
      }
      if (recovery) return true;
    }
    return lighterByCard(doses.get(id) ?? [], exercise, identity) || easedByUs(id, exercise);
  };
}

// The day itself made it lighter (lift-comparability.ts, the one answer).
function easedByUs(sessionId: number, exercise: string): boolean {
  try {
    return exposureEasing(sessionId, exercise) === "eased";
  } catch {
    return false;
  }
}

function cardAskedForLess(dose: StoredDose): boolean {
  if (dose.performed_at_full_load === true) return false;
  const verdict = String(dose.challenge_verdict ?? "");
  if (verdict !== "met" && verdict !== "exceeded") return false;
  const card = finiteLoad(dose.prescribed?.target_weight);
  const prior =
    finiteLoad(dose.full_load_reference?.recent_working_weight) ?? finiteLoad(dose.full_load_reference?.target_weight);
  const top = finiteLoad(dose.achieved?.top_weight);
  if (card == null || prior == null || top == null) return false;
  // Signed: assist is negative, and "less" means more assist (loadAtOrAbove).
  return !loadAtOrAbove(card, prior) && loadAtOrAbove(top, card) && loadAtOrAbove(prior, top);
}

/**
 * Was this lift's exposure in this session lighter ON PURPOSE? The same two judgements
 * strengthRead applies, asked of one (session, lift): a recovery-dose session completed
 * as prescribed is no strength test at all, and a card that asked for less than the
 * lift's own prior load, met by the athlete, is the prescription's dip, not the body's
 * (cardAskedForLess). Absence of evidence is never a set-aside. Read-only; exported so
 * the per-movement read (movement-standing.ts) holds a lift to the same law.
 * `recoveryChecked: true` skips the recovery-dose read when the caller already knows the
 * session is not a compliant recovery-dose session (it counts toward the lift trajectory).
 * Many pairs at once: `lighterOnPurposeReader`.
 */
export function exposureLighterOnPurpose(
  sessionId: number,
  exercise: string,
  opts: { recoveryChecked?: boolean } = {}
): boolean {
  if (!opts.recoveryChecked) {
    try {
      if (!sessionCountsTowardLiftTrajectory(sessionId)) return true;
    } catch {
      // an unreadable session dose is no evidence of a lighter prescription
    }
  }
  return lighterByCard(storedDosesForSession(sessionId), exercise, safeIdentity) || easedByUs(sessionId, exercise);
}

const LIFT_VERDICT = { rising: "better", holding: "holding", falling: "worse" } as const;

function strengthRead(start: string, end: string, parked: boolean): WholePersonDomainRead {
  const rows = db
    .prepare(
      `SELECT s.id AS session_id, s.date, ls.exercise_id, e.name AS exercise, e.muscle_group AS muscle_group,
              ls.weight, ls.reps
       FROM logged_sets ls
       JOIN sessions s ON s.id = ls.session_id
       JOIN exercises e ON e.id = ls.exercise_id
      WHERE s.date BETWEEN ? AND ? AND ls.weight > 0 AND ls.reps > 0
      ORDER BY s.date, ls.id LIMIT 3000`
    )
    .all(start, end) as any[];
  const trajectoryEligibility = new Map<number, boolean>();
  const comparableRows = rows.filter((row) => {
    const sessionId = Number(row.session_id);
    const cached = trajectoryEligibility.get(sessionId);
    if (cached != null) return cached;
    const eligible = sessionCountsTowardLiftTrajectory(sessionId);
    trajectoryEligibility.set(sessionId, eligible);
    return eligible;
  });
  // Per lift, two series: every comparable exposure, and the ones left once a dip
  // the card asked for is set aside (cardAskedForLess). The raw series is kept
  // only so a lift whose slide was ENTIRELY prescribed can be counted as such.
  const identities = new Map<string, string>();
  const identity = (name: string): string => {
    let key = identities.get(name);
    if (key == null) {
      try {
        key = exerciseIdentityKey(name);
      } catch {
        key = name.trim().toLowerCase();
      }
      identities.set(name, key);
    }
    return key;
  };
  const sessionDoses = new Map<number, StoredDose[]>();
  const cardBounded = (row: any): boolean => {
    const sessionId = Number(row.session_id);
    if (easedByUs(sessionId, String(row.exercise))) return true;
    let doses = sessionDoses.get(sessionId);
    if (!doses) {
      doses = storedDosesForSession(sessionId);
      sessionDoses.set(sessionId, doses);
    }
    if (!doses.length) return false;
    const key = identity(String(row.exercise));
    const dose = doses.find(
      (candidate) =>
        String(candidate.movement_key ?? "") === key ||
        (candidate.exercise != null && identity(String(candidate.exercise)) === key)
    );
    return dose ? cardAskedForLess(dose) : false;
  };
  // Per lift, the days inside the window, and those the card itself made lighter.
  const byLift = new Set<string>();
  const lighterDays = new Map<string, Set<string>>();
  const muscleGroups = new Map<string, string | null>();
  const lastTrained = new Map<string, string>();
  // Recency is TRAINED, not comparable: a recovery-week exposure still says the
  // lift is in the rotation, even though it is no strength test.
  for (const row of rows) {
    const key = `${row.exercise_id}|${row.exercise}`;
    const date = String(row.date);
    if (!lastTrained.has(key) || date > String(lastTrained.get(key))) lastTrained.set(key, date);
  }
  for (const row of comparableRows) {
    const key = `${row.exercise_id}|${row.exercise}`;
    byLift.add(key);
    muscleGroups.set(key, row.muscle_group == null ? null : String(row.muscle_group));
    if (cardBounded(row))
      lighterDays.set(key, (lighterDays.get(key) ?? new Set<string>()).add(String(row.date).slice(0, 10)));
  }
  // Which way the lift is going is the one strength read's (lift-strength.ts), less any day its
  // card asked for less; `raw` is the same question over every day, so a slide that was all
  // prescribed can be said as one.
  const grade = (read: LiftStrength, lighter: ReadonlySet<string> | undefined, honest: boolean): WholePersonVerdict => {
    const points = countedEstimates(read, { eased: !honest }).filter((point) => !honest || !lighter?.has(point.date));
    const direction =
      honest && !lighter?.size ? read.direction : changeOver(points, end, undefined, { shortHistory: true })?.direction;
    return direction == null || direction === "unknown" ? "unknown" : LIFT_VERDICT[direction];
  };
  type LiftRead = {
    exercise: string;
    muscle_group: string | null;
    verdict: WholePersonVerdict;
    prescribed_lower: boolean;
  };
  let notRecent = 0;
  const comparable: LiftRead[] = [];
  for (const key of byLift) {
    const read = liftStrength(key.split("|").slice(1).join("|"), end);
    const raw = grade(read, undefined, false);
    if (raw === "unknown") continue;
    // A lift untrained inside the current window has no present trend — the
    // same guard program-state and the performance channel apply.
    if (!liftTrainedRecently({ last_trained: lastTrained.get(key) ?? null }, end)) {
      notRecent++;
      continue;
    }
    const honest = grade(read, lighterDays.get(key), true);
    const prescribedLower = raw === "worse" && honest !== "worse";
    comparable.push({
      exercise: key.split("|").slice(1).join("|"),
      muscle_group: muscleGroups.get(key) ?? null,
      // Too few exposures left once the card's dips are set aside reads as held.
      verdict: honest === "unknown" ? "holding" : honest,
      prescribed_lower: prescribedLower,
    });
  }
  const improving = comparable.filter((row) => row.verdict === "better");
  const regressing = comparable.filter((row) => row.verdict === "worse");
  const prescribedLower = comparable.filter((row) => row.prescribed_lower);
  const liftCounts: StrengthLiftCounts = {
    improving: improving.length,
    declining: regressing.length,
    steady: comparable.length - improving.length - regressing.length,
    prescribed_lower: prescribedLower.length,
    not_recent: notRecent,
  };
  const verdict: WholePersonVerdict = !comparable.length
    ? "unknown"
    : strengthDeclineIsMeaningful(liftCounts)
      ? "worse"
      : improving.length > regressing.length
        ? "better"
        : "holding";
  const names = (items: typeof comparable) =>
    items
      .slice(0, 5)
      .map((row) => row.exercise)
      .join(", ");
  // Asked ONLY of a regression, and only about the lifts that actually slid. A
  // holding or improving picture has nothing to explain away, and running the
  // reads anyway would cost, on every trajectory call, the three confounder
  // collectors' scans PLUS one comparable-exposure scan per regressing lift once
  // any explanation carries a remedy — and each of those re-grades the recovery
  // dose of every session the lift appears in.
  const explanations: StrengthExplanations =
    verdict === "worse"
      ? strengthRegressionExplanations(
          start,
          end,
          regressing.map((row) => ({ name: row.exercise, muscle_group: row.muscle_group }))
        )
      : { live: [], spent: [] };
  const confounders = explanations.live;
  const regressionWhy = `${regressing.length} comparable lift${regressing.length === 1 ? " needs" : "s need"} rebuilding: ${names(regressing)}${improving.length ? `; ${improving.length} other lift${improving.length === 1 ? " is" : "s are"} still advancing: ${names(improving)}` : ""}. Regression stays visible even when the overall program is improving.`;
  // A slide too small to move the domain is still named — never hidden, only
  // weighed against the rest of the rotation.
  const minorityWhy = regressing.length
    ? ` ${regressing.length} lift${regressing.length === 1 ? " is" : "s are"} slipping (${names(regressing)}), too small a share of the recently trained lifts to call the domain down.`
    : "";
  const prescribedWhy = prescribedLower.length
    ? ` ${names(prescribedLower)} dipped only where the card prescribed a lighter load that was completed; those exposures are not read as regression.`
    : "";
  return {
    domain: "strength",
    verdict,
    parked,
    confounders,
    lift_counts: liftCounts,
    why:
      verdict === "unknown"
        ? "Not enough comparable loaded exposures yet."
        : verdict === "better"
          ? `${improving.length} comparable lift${improving.length === 1 ? " is" : "s are"} advancing${improving.length ? `: ${names(improving)}` : ""}.${minorityWhy}${prescribedWhy}`
          : verdict === "holding"
            ? `Comparable lift capacity held steady.${minorityWhy}${prescribedWhy}`
            : // The regression itself is never softened — only the claim that nobody
              // can say why. What the window already explains is appended to it,
              // and so is what it USED to explain: a spent explanation leaves the
              // suppression list but stays in the record, dated, so a specialist
              // reading this `why` can cite what was already tried and cannot
              // propose it a second time as if it were new.
              `${regressionWhy}${prescribedWhy}${confounders.length ? ` This window already has an explanation on record: ${confounders.join(" ")}` : ""}${explanations.spent.length ? ` ${explanations.spent.join(" ")}` : ""}`,
    evidence_keys: rows.length
      ? [
          `logged_sets:${start}..${end}:n=${rows.length}`,
          `strength_exposures_comparable:${comparableRows.length}`,
          `strength_lifts_comparable:${comparable.length}`,
          ...(notRecent ? [`strength_lifts_not_recent:${notRecent}`] : []),
          ...(prescribedLower.length ? [`strength_lifts_prescribed_lower:${prescribedLower.length}`] : []),
          ...(explanations.spent.length ? [`strength_explanations_spent:${explanations.spent.length}`] : []),
        ]
      : [],
  };
}

function enduranceRead(start: string, end: string, parked: boolean): WholePersonDomainRead {
  // Every activity on those dates is fetched (not only measured ones) so the
  // shadow check sees the synced row a hand log duplicates; a hand log of an
  // effort the watch already holds is one effort, not two — it would otherwise
  // halve the mean and flip the direction.
  const fetched = db
    .prepare(
      `SELECT id, date, type, source, external_id, distance_km, duration_min
       FROM activities WHERE date BETWEEN ? AND ?
      ORDER BY date, id LIMIT 1000`
    )
    .all(start, end) as any[];
  const rows = withoutShadowActivities(fetched).filter(
    (row) => Number(row.distance_km) > 0 || Number(row.duration_min) > 0
  );
  const points = rows.map((row) => ({
    date: String(row.date),
    value: Number(row.distance_km) > 0 ? Number(row.distance_km) : Number(row.duration_min) / 10,
  }));
  const split = halves(points);
  const measured = compare(split.first, split.last, 0.25);
  // Less running by choice is not a decline (chosen-run-volume.ts).
  const chosen = measured === "worse" ? chosenRunVolume(end) : null;
  const verdict = chosen ? "holding" : measured;
  return {
    domain: "endurance",
    verdict,
    parked,
    // Only the strength read carries confounders today; the others declare the
    // field so the shape is uniform and a caller never has to null-check it.
    confounders: [],
    why: chosen
      ? `${CHOSEN_RUN_WORDS[chosen].charAt(0).toUpperCase()}${CHOSEN_RUN_WORDS[chosen].slice(1)}.`
      : verdict === "unknown"
        ? "Not enough comparable endurance work yet."
        : verdict === "better"
          ? "Endurance capacity or completed volume moved up."
          : verdict === "holding"
            ? "Endurance work held its level."
            : "Endurance capacity or completed volume moved down.",
    evidence_keys: rows.length ? [`activities:${start}..${end}:n=${rows.length}`] : [],
  };
}

function bodyRead(start: string, end: string, parked: boolean): WholePersonDomainRead {
  const profile = getProfile();
  const mode = effectiveGoalMode(profile);
  const weights = dailyManualWeighIns({ since: start, through: end, limit: 500 }).map((row) => ({
    date: row.date,
    value: row.weight_lb,
  }));
  const split = halves(weights.map((row) => ({ date: String(row.date), value: Number(row.value) })));
  let verdict: WholePersonVerdict = "unknown";
  if (split.first != null && split.last != null) {
    const delta = split.last - split.first;
    verdict =
      mode === "lose"
        ? compare(split.first, split.last, 0.5, true)
        : mode === "gain"
          ? compare(split.first, split.last, 0.5)
          : Math.abs(delta) <= 2
            ? "holding"
            : "worse";
  }
  return {
    domain: "body_composition",
    verdict,
    parked,
    // Only the strength read carries confounders today; the others declare the
    // field so the shape is uniform and a caller never has to null-check it.
    confounders: [],
    why:
      verdict === "unknown"
        ? "Not enough body-composition trend data yet."
        : verdict === "better"
          ? `Weight moved in the ${mode} phase's intended direction.`
          : verdict === "holding"
            ? "Bodyweight stayed inside the phase's intended range."
            : `Bodyweight moved against the ${mode} phase's intended direction.`,
    evidence_keys: weights.length ? [`bodyweight_log:${start}..${end}:n=${weights.length}`] : [],
  };
}

function healthRead(start: string, end: string, parked: boolean): WholePersonDomainRead {
  let improving = 0;
  let worsening = 0;
  let comparable = 0;
  let pointCount = 0;
  const history = getMarkerHistory();
  for (const marker of history.markers) {
    const points = (Array.isArray(marker?.points) ? marker.points : [])
      .filter((point: any) => point?.date >= start && point?.date <= end && Number.isFinite(Number(point?.value)))
      .sort((a: any, b: any) => String(a.date).localeCompare(String(b.date)));
    if (points.length < 2) continue;
    const zone = matchOptimalZone(marker.name);
    if (!zone) continue;
    const firstDistance = optimalDistance(Number(points[0].value), zone);
    const lastDistance = optimalDistance(Number(points[points.length - 1].value), zone);
    const delta = lastDistance - firstDistance;
    comparable++;
    pointCount += points.length;
    if (delta < -0.02) improving++;
    else if (delta > 0.02) worsening++;
  }
  const verdict: WholePersonVerdict =
    worsening > improving ? "worse" : improving > worsening ? "better" : comparable > 0 ? "holding" : "unknown";
  return {
    domain: "metabolic_health",
    verdict,
    parked,
    // Only the strength read carries confounders today; the others declare the
    // field so the shape is uniform and a caller never has to null-check it.
    confounders: [],
    why:
      verdict === "unknown"
        ? "No comparable follow-up clinical window yet."
        : verdict === "better"
          ? "More tracked markers moved favorably than unfavorably."
          : verdict === "holding"
            ? "The available marker picture held without a clear directional change."
            : "More tracked markers moved unfavorably than favorably.",
    evidence_keys: comparable ? [`marker_history:${start}..${end}:markers=${comparable}:n=${pointCount}`] : [],
  };
}

function recoveryRead(start: string, end: string, parked: boolean): WholePersonDomainRead {
  const rows = db
    .prepare(
      `SELECT date, sleep_min, resting_hr, hrv_ms FROM daily_metrics WHERE date BETWEEN ? AND ?
     UNION ALL SELECT date, sleep_min, resting_hr, hrv_ms FROM garmin_daily_metrics WHERE date BETWEEN ? AND ?
     ORDER BY date LIMIT 1000`
    )
    .all(start, end, start, end) as any[];
  const signals: Array<{ key: "sleep_min" | "hrv_ms" | "resting_hr"; tolerance: number; lower: boolean }> = [
    { key: "sleep_min", tolerance: 15, lower: false },
    { key: "hrv_ms", tolerance: 2, lower: false },
    { key: "resting_hr", tolerance: 1, lower: true },
  ];
  const reads = signals
    .map((signal) => {
      const points = rows
        .map((row) => ({ date: String(row.date), value: Number(row[signal.key]) }))
        .filter((point) => Number.isFinite(point.value));
      const split = halves(points);
      return compare(split.first, split.last, signal.tolerance, signal.lower);
    })
    .filter((read) => read !== "unknown");
  const better = reads.filter((read) => read === "better").length;
  const worse = reads.filter((read) => read === "worse").length;
  const verdict: WholePersonVerdict = !reads.length
    ? "unknown"
    : better > worse
      ? "better"
      : worse > better
        ? "worse"
        : "holding";
  return {
    domain: "recovery_wellbeing",
    verdict,
    parked,
    // Only the strength read carries confounders today; the others declare the
    // field so the shape is uniform and a caller never has to null-check it.
    confounders: [],
    why:
      verdict === "unknown"
        ? "Not enough comparable recovery nights yet."
        : verdict === "better"
          ? "Sleep, HRV, and resting-heart-rate direction improved together."
          : verdict === "holding"
            ? "Recovery signals held their level."
            : "Recovery signals weakened across the window.",
    evidence_keys: rows.length ? [`daily_metrics:${start}..${end}:n=${rows.length}`] : [],
  };
}

export function wholePersonTrajectory(opts: { end?: string; days?: number } = {}): WholePersonTrajectory {
  const end = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.end || "")) ? String(opts.end) : localDateISO();
  const days = Math.max(28, Math.min(120, Math.trunc(Number(opts.days) || 56)));
  // Request-memoized: the fuel read and the coach each ask for the same window. The
  // read depends on its arguments only through the resolved window, and on the local
  // date (open symptoms are closed as of today), so those are the key.
  return requestMemo(
    `whole_person_trajectory:${end}:${days}:${localDateISO()}`,
    () => wholePersonTrajectoryRead(end, days),
    copyDeep
  );
}

function wholePersonTrajectoryRead(end: string, days: number): WholePersonTrajectory {
  const start = addDaysISO(end, -(days - 1)) ?? end;
  const block = (() => {
    try {
      return getActiveBlock();
    } catch {
      return null;
    }
  })() as any;
  const race = (() => {
    try {
      return getEnduranceGoal(end);
    } catch {
      return null;
    }
  })() as any;
  const profile = getProfile();
  const mode = effectiveGoalMode(profile);
  const discipline = getPrimaryDiscipline();
  const intent = getTrainingIntent(profile);
  const parks: WholePersonDomain[] = [];
  const protects: WholePersonDomain[] = ["strength"];
  const floors = ["no avoidable strength regression", "no avoidable lean-mass loss"];
  const optimizes: string[] = [];
  if (intent.source === "explicit") {
    const label: Record<TrainingPriority, string> = {
      longevity: "longevity",
      muscle: "muscle development",
      leanness: "body composition",
      strength: "strength",
      endurance: "endurance",
    };
    optimizes.push(...intent.priorities.map((priority) => label[priority]));
  } else {
    // Exact legacy behavior for profiles that have not yet stated an ordered
    // hierarchy; the explicit path above is authoritative once present.
    if (discipline === "strength" || discipline === "hybrid") {
      optimizes.push("strength and muscle development");
    }
    if (race?.is_race) {
      optimizes.push("endurance");
    }
    if (mode === "lose") {
      optimizes.push("body composition");
    }
    if (mode === "gain") {
      if (!optimizes.includes("strength and muscle development")) optimizes.push("strength and muscle development");
      optimizes.push("lean mass development");
    }
    if (block?.phase) optimizes.push(String(block.phase));
  }
  const parked = (domain: WholePersonDomain) => parks.includes(domain);
  const domains = [
    strengthRead(start, end, parked("strength")),
    enduranceRead(start, end, parked("endurance")),
    bodyRead(start, end, parked("body_composition")),
    healthRead(start, end, parked("metabolic_health")),
    recoveryRead(start, end, parked("recovery_wellbeing")),
  ];
  // UNEXPLAINED is the operative word, and it now means what it says. A domain
  // that moved down inside a window already holding a trip, an injury, a real
  // energy deficit or an open symptom has an explanation on record — it is still
  // a regression, it is still visible in `domains`, and the revision trigger this
  // feeds (the scheduler's case conference) is no longer opened about it. The
  // evaluators have refused decisive verdicts from confounded windows all along;
  // this read was the one place a confounded window still demanded an answer.
  //
  // What an explanation buys is TIME, not silence. `confounders` now holds only
  // the explanations still standing, so a domain whose every explanation has been
  // tested and outlived arrives here indistinguishable from one that never had
  // an explanation — which is the correct answer, because after the remedy ran
  // and the slide continued, nobody can say why it is still sliding.
  const worse = domains.filter((domain) => domain.verdict === "worse" && !domain.parked);
  const unexplainedWorse = worse.filter((domain) => !domain.confounders.length).map((domain) => domain.domain);
  const confoundedWorse = worse.filter((domain) => domain.confounders.length).map((domain) => domain.domain);
  const readable = (domains_: WholePersonDomain[]) => joinList(domains_.map((domain) => domain.replaceAll("_", " ")));
  const better = domains
    .filter((domain) => domain.verdict === "better")
    .map((domain) => domain.domain.replaceAll("_", " "));
  const confoundedClause = confoundedWorse.length
    ? ` ${readable(confoundedWorse)} moved down too, inside a window that already explains it.`
    : "";
  const line = unexplainedWorse.length
    ? `${better.length ? `${joinList(better)} improved; ` : ""}${readable(unexplainedWorse)} moved the wrong way, so the plan needs a revision.${confoundedClause}`
    : better.length
      ? `${joinList(better)} improved; the rest is holding or still too early to call.${confoundedClause}`
      : `The whole-person picture is holding or still too early to call; no unexplained regression is visible.${confoundedClause}`;
  return {
    window: { start, end, days },
    objective: "everything better",
    phase: { name: block?.phase ?? race?.phase ?? mode, optimizes: [...new Set(optimizes)], floors, protects, parks },
    domains,
    unexplained_worse: unexplainedWorse,
    revision_needed: unexplainedWorse.length > 0,
    line,
  };
}
