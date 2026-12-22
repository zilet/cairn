// WHICH PREDICTIONS CAN THIS ATHLETE'S RECORD ACTUALLY ANSWER?
//
// The evaluators (src/brain/evaluators.ts) read numbers under fixed keys, in fixed units,
// from evidence the athlete already produces. Nothing told an agent any of that, so a
// conference wrote what reads well to a person — `{ pain_0_10: 2 }`, `{ above: 27 }`,
// `{ completed_lifting_days: 3 }`, a six-day adherence window — and the nightly pass could
// never settle it: 13 of the 15 metrics had not reached one verdict in production. The
// causes, in the order they bite:
//   1. a target in the agent's own words, which no comparison can read;
//   2. a metric only a SERVER write can complete (a prescription to finish, a stored
//      expected_km, a meal plan to have followed) authored by an agent;
//   3. a signal the athlete does not log often enough to fill the window;
//   4. a trip or an open injury already running over a whole-window metric.
//
// So the vocabulary is closed on both sides of the write. `measurablePredictions` says
// what can be asked today (it is what the prompt is shown), and `settlePrediction` holds
// every agent-authored one to it: the server fills in the evaluator, the baseline and the
// evidence floor, normalizes the target onto the keys the evaluator reads, and refuses the
// rest with a reason that stays on the record. A deterministic writer
// (src/repo/brain/change-expectations.ts) already sizes its own and does not pass here.
import { asRecord, enumValue, isoDate, type JsonObject } from "../../brain/contract-utils.js";
import {
  AGENT_PREDICTION_METRICS,
  BRAIN_METRIC_KEYS,
  EXPECTATION_CONFIDENCE,
  EXPECTATION_DIRECTIONS,
  EXPECTATION_EVALUATORS_BY_METRIC,
  METRIC_MIN_WINDOW_DAYS,
  expectationConcludabilityIssue,
  normalizeProposedExpectation,
  type AgentPredictionMetric,
  type BrainMetricKey,
  type ExpectationConfounderPolicy,
  type ExpectationDirection,
  type ProposedExpectation,
} from "../../brain/expectation-contract.js";
import { db } from "../../db.js";
import { coerceFinite as finite } from "../../lib/numbers.js";
import {
  hrvBaseline,
  loadedExposureDays,
  standingBefore,
  recentVo2maxReadings,
  sessionFeedbackBaseline,
  sleepBaseline,
} from "../../repo/brain/change-expectations.js";
import { resolveExerciseName } from "../../repo/exercise-canon.js";
import { canonicalMarker } from "../../repo/marker-canon.js";
import { dailySiteSeries } from "../../repo/measurement-series.js";
import { addDaysISO, localDateISO } from "../../repo/shared.js";
import { openWindowConfounders } from "./evaluation-service.js";

export const AGENT_PREDICTION_VERSION = "agent-prediction-v2";
const LOOKBACK_DAYS = 28;
// How far a claim may look ahead. A lab draw is the slow one.
const MAX_WINDOW_DAYS = 120;

interface MetricRule {
  /** What the number means, in the words the prompt prints. */
  reads: string;
  directions: readonly ExpectationDirection[];
  /** The evidence floor the server attaches, in the evaluator's own counts. */
  minimum: JsonObject | null;
  policy: ExpectationConfounderPolicy;
  /** A target outside this range is in some other unit (an HRV level where a change is read). */
  range: readonly [number, number];
  /** A trip or an open injury over the window forces `inconclusive` on this metric. */
  whole_window: boolean;
}

const CHANGE = ["increase", "decrease", "at_least", "at_most", "within_band"] as const;

// Which metrics are an agent's to predict, and why the rest are not: AGENT_PREDICTION_METRICS.
const RULES: Readonly<Record<AgentPredictionMetric, MetricRule>> = Object.freeze({
  weight_trend_lb_wk: {
    reads: "body-weight trend over the window, lb per week (losing is negative)",
    directions: CHANGE,
    minimum: { weigh_ins: 4 },
    policy: "exclude_context_events",
    range: [-5, 5],
    whole_window: true,
  },
  exercise_est_1rm_trend: {
    reads: "best estimated 1RM of one lift in the window, lb",
    directions: ["at_least", "increase"],
    minimum: { exposures: 2 },
    policy: "require_exposure",
    range: [1, 2_000],
    whole_window: false,
  },
  session_performance_feedback: {
    reads: "average session rating in the window, 1 to 5",
    directions: ["at_least"],
    minimum: { sessions: 2 },
    policy: "exclude_context_events",
    range: [1, 5],
    whole_window: false,
  },
  joint_pain_or_soreness: {
    reads: "number of times they report pain in the window (subject_key: the area, or null for anywhere)",
    directions: ["at_most", "avoid"],
    minimum: { exposures: 2 },
    policy: "require_exposure",
    range: [0, 30],
    whole_window: false,
  },
  plan_day_adherence: {
    reads: "share of started plan days that were finished, 0 to 1",
    directions: ["at_least"],
    minimum: { sessions: 2 },
    policy: "standard",
    range: [0, 1],
    whole_window: true,
  },
  vo2max_trend: {
    reads: "VO2max change per week",
    directions: ["increase", "at_least"],
    minimum: { readings: 4, span_days: 21 },
    policy: "exclude_context_events",
    range: [-2, 2],
    whole_window: true,
  },
  recovery_hrv_delta: {
    reads: "overnight HRV, second half of the window minus the first, ms",
    directions: CHANGE,
    minimum: { nights: 6 },
    policy: "exclude_context_events",
    range: [-30, 30],
    whole_window: true,
  },
  recovery_rhr_delta: {
    reads: "resting heart rate, second half of the window minus the first, bpm",
    directions: CHANGE,
    minimum: { nights: 6 },
    policy: "exclude_context_events",
    range: [-15, 15],
    whole_window: true,
  },
  sleep_duration_delta: {
    reads: "nightly sleep, second half of the window minus the first, minutes",
    directions: CHANGE,
    minimum: { nights: 6 },
    policy: "exclude_context_events",
    range: [-180, 180],
    whole_window: true,
  },
  marker_direction: {
    reads: "one lab marker at its next draw, in its own unit",
    directions: CHANGE,
    minimum: { draws: 1 },
    policy: "next_draw",
    range: [-100_000, 100_000],
    whole_window: true,
  },
  body_measurement_direction: {
    reads: "one tape site at its next measurement, inches",
    directions: CHANGE,
    minimum: { measurements: 1 },
    policy: "exclude_context_events",
    range: [1, 100],
    whole_window: true,
  },
});

const BODY_SITES = ["waist", "hip", "chest", "shoulder", "neck", "thigh", "upper_arm", "calf", "forearm"] as const;

/** The stored site key a spoken site means ("Waist", "waist_in"), or null. */
function bodySite(value: unknown): string | null {
  const key = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z]+/g, "_")
    .replace(/_(in|inches|circumference|measurement)$/g, "")
    .replace(/s$/, "");
  const site = BODY_SITES.find((candidate) => candidate === key);
  return site ? `${site}_in` : null;
}

function safely<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

function count(sql: string, ...args: Array<string | number>): number {
  return safely(() => Number((db.prepare(sql).get(...args) as { n?: number } | undefined)?.n ?? 0), 0);
}

interface MarkerReading {
  name: string;
  value: number;
  unit: string | null;
  date: string;
}

/** The newest numeric reading of every marker on file, by canonical key. */
function latestMarkers(asOf: string): Map<string, MarkerReading> {
  const out = new Map<string, MarkerReading>();
  const rows = safely(
    () =>
      db
        .prepare(
          `SELECT doc_date AS date, parsed_json FROM health_documents
            WHERE doc_date IS NOT NULL AND doc_date <= ? AND parsed_json IS NOT NULL
            ORDER BY doc_date DESC, id DESC LIMIT 40`
        )
        .all(asOf) as Array<{ date: string; parsed_json: string }>,
    []
  );
  for (const row of rows) {
    const parsed = safely(() => JSON.parse(row.parsed_json), null) as { markers?: unknown } | null;
    for (const raw of Array.isArray(parsed?.markers) ? parsed.markers.slice(0, 300) : []) {
      const marker = asRecord(raw);
      const value = finite(marker?.value);
      const { key, name } = canonicalMarker(String(marker?.name ?? ""));
      if (!key || value == null || out.has(key)) continue;
      out.set(key, { name, value, unit: marker?.unit ? String(marker.unit) : null, date: row.date });
    }
  }
  return out;
}

export interface MeasurablePredictions {
  as_of: string;
  /** Metric to the evidence it has now: null when the signal fills an ordinary window. */
  metrics: Record<AgentPredictionMetric, { issue: string | null }>;
  /** Lifts trained often enough to be judged, most trained first. */
  lifts: string[];
  /** Tape sites measured often enough to be judged. */
  sites: string[];
  markers: Map<string, MarkerReading>;
  /** The context event standing over every whole-window metric today, if one is. */
  confounder: string | null;
}

/** What the record can settle, read once per prompt or per batch of predictions. */
export function measurablePredictions(asOf: string = localDateISO()): MeasurablePredictions {
  const since = addDaysISO(asOf, -LOOKBACK_DAYS) ?? asOf;
  const confounder = safely(() => openWindowConfounders(asOf)[0]?.label ?? null, null);
  const enough = (n: number, need: number, reason: string) => ({ issue: n >= need ? null : reason });
  const feedback = safely(() => sessionFeedbackBaseline(asOf), null);
  const sessions = count(`SELECT COUNT(*) AS n FROM sessions WHERE date >= ? AND date <= ?`, since, asOf);
  const planned = count(
    `SELECT COUNT(*) AS n FROM sessions WHERE date >= ? AND date <= ? AND plan_day_id IS NOT NULL`,
    since,
    asOf
  );
  const weighIns = count(
    `SELECT COUNT(DISTINCT date) AS n FROM bodyweight_log WHERE date >= ? AND date <= ?`,
    since,
    asOf
  );
  const rhrNights = safely(() => {
    const nights = new Set<string>();
    for (const table of ["daily_metrics", "garmin_daily_metrics"])
      for (const row of db
        .prepare(`SELECT DISTINCT date FROM ${table} WHERE date >= ? AND date <= ? AND resting_hr IS NOT NULL`)
        .all(since, asOf) as Array<{ date: string }>)
        nights.add(row.date);
    return nights.size;
  }, 0);
  const lifts = safely(
    () =>
      (
        db
          .prepare(
            `SELECT e.id, e.name, COUNT(DISTINCT s.date) AS n
               FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id JOIN exercises e ON e.id = ls.exercise_id
              WHERE s.date >= ? AND s.date <= ? AND ls.weight > 0 AND ls.reps > 0
                AND COALESCE(e.mode, 'reps') <> 'timed'
              GROUP BY e.id ORDER BY n DESC, e.name LIMIT 12`
          )
          .all(since, asOf) as Array<{ id: number; name: string; n: number }>
      ).filter((row) => Number(row.n) >= 3),
    []
  ).map((row) => row.name);
  const siteSince = addDaysISO(asOf, -90) ?? asOf;
  const sites = BODY_SITES.map((site) => `${site}_in`).filter(
    (site) => safely(() => dailySiteSeries(site, { since: siteSince, through: asOf }).length, 0) >= 3
  );
  const markers = latestMarkers(asOf);
  // Twice the evaluator's own floor over four weeks, so an ordinary two-week window holds it.
  const metrics: MeasurablePredictions["metrics"] = {
    weight_trend_lb_wk: enough(weighIns, 8, "weigh_ins_too_sparse"),
    exercise_est_1rm_trend: enough(lifts.length, 1, "no_lift_trained_often_enough"),
    session_performance_feedback: enough(feedback?.rated_sessions ?? 0, 4, "sessions_not_rated"),
    joint_pain_or_soreness: enough(sessions, 4, "too_few_sessions"),
    plan_day_adherence: enough(planned, 4, "too_few_plan_days"),
    vo2max_trend: enough(
      safely(() => recentVo2maxReadings(asOf, LOOKBACK_DAYS), 0),
      5,
      "vo2max_too_sparse"
    ),
    recovery_hrv_delta: enough(
      safely(() => hrvBaseline(asOf).nights, 0),
      12,
      "nights_too_sparse"
    ),
    recovery_rhr_delta: enough(rhrNights, 12, "nights_too_sparse"),
    sleep_duration_delta: enough(
      safely(() => sleepBaseline(asOf).nights, 0),
      12,
      "nights_too_sparse"
    ),
    marker_direction: enough(markers.size, 1, "no_marker_on_file"),
    body_measurement_direction: enough(sites.length, 1, "no_site_measured_often_enough"),
  };
  if (confounder)
    for (const [key, rule] of Object.entries(RULES) as Array<[AgentPredictionMetric, MetricRule]>)
      if (rule.whole_window && !metrics[key].issue) metrics[key] = { issue: "context_event_open" };
  return { as_of: asOf, metrics, lifts, sites, markers, confounder };
}

const VALUE_KEYS = ["value", "target", "target_value", "threshold", "rate"];
const MIN_KEYS = ["min", "minimum", "min_value", "at_least", "above", "floor"];
const MAX_KEYS = ["max", "maximum", "max_value", "at_most", "below", "ceiling"];
// The one spelling each metric's own unit has, beside the generic keys.
const METRIC_VALUE_KEYS: Readonly<Partial<Record<AgentPredictionMetric, readonly string[]>>> = {
  exercise_est_1rm_trend: ["est_1rm_lb", "est_1rm", "min_est_1rm_lb"],
  joint_pain_or_soreness: ["pain_reports", "pain_sessions", "occurrences"],
};

/** The target on the keys the evaluator reads, `null` when it says nothing readable. */
function readableTarget(
  metric: AgentPredictionMetric,
  direction: ExpectationDirection,
  raw: JsonObject
): JsonObject | null {
  const pick = (keys: readonly string[]) => {
    for (const key of keys) {
      const value = finite(raw[key]);
      if (value != null) return value;
    }
    return null;
  };
  const rule = RULES[metric];
  const within = (value: number | null) =>
    value != null && value >= rule.range[0] && value <= rule.range[1] ? value : null;
  const value = within(pick([...VALUE_KEYS, ...(METRIC_VALUE_KEYS[metric] ?? [])]));
  const min = within(pick(MIN_KEYS));
  const max = within(pick(MAX_KEYS));
  // The pain guard reads one key, whichever way the ceiling was phrased.
  if (metric === "joint_pain_or_soreness") {
    const ceiling = value ?? max ?? (direction === "avoid" ? 0 : null);
    return ceiling == null ? null : { max: ceiling };
  }
  switch (direction) {
    case "within_band":
      return min != null && max != null && min <= max ? { min, max } : null;
    case "at_least":
      return (value ?? min) != null ? { value: (value ?? min)! } : null;
    case "at_most":
      return (value ?? max) != null ? { value: (value ?? max)! } : null;
    // "It goes up / down" is a readable claim with no number at all.
    case "increase":
      return (value ?? min) != null ? { value: (value ?? min)! } : {};
    case "decrease":
      return (value ?? max) != null ? { value: (value ?? max)! } : {};
    default:
      return null;
  }
}

// Two natural phrasings with one exact reading: a lift that is "maintained" has not fallen
// below its standing best, and plan days "completed" are finished at the stated rate.
function spokenDirection(
  metric: AgentPredictionMetric,
  direction: ExpectationDirection | null
): ExpectationDirection | null {
  if (metric === "exercise_est_1rm_trend" && direction === "maintain") return "at_least";
  if (metric === "plan_day_adherence" && direction === "complete") return "at_least";
  return direction;
}

export interface SettledPrediction {
  expectation: ProposedExpectation | null;
  /** Why it was refused, as a code; null when it stands. */
  issue: string | null;
}

/**
 * One agent-authored prediction, held to what the evaluators can settle. The agent says
 * WHAT it expects (metric, subject, direction, number, until when); the server owns how it
 * is judged.
 */
export function settlePrediction(raw: unknown, read: MeasurablePredictions): SettledPrediction {
  const refuse = (issue: string): SettledPrediction => ({ expectation: null, issue });
  const input = asRecord(raw);
  if (!input) return refuse("unreadable");
  if (!enumValue(input.metric_key, BRAIN_METRIC_KEYS)) return refuse("unknown_metric");
  const metric = enumValue(input.metric_key, AGENT_PREDICTION_METRICS);
  if (!metric) return refuse("server_owned_metric");
  const rule = RULES[metric];
  const direction = spokenDirection(metric, enumValue(input.direction, EXPECTATION_DIRECTIONS));
  if (!direction || !rule.directions.includes(direction)) return refuse("direction_not_read");
  const evidence = read.metrics[metric].issue;
  if (evidence) return refuse(evidence);

  let subject: string | null = null;
  let baseline: JsonObject | null = null;
  if (metric === "exercise_est_1rm_trend") {
    const resolved = resolveExerciseName(String(input.subject_key ?? ""));
    if (resolved.exercise_id == null) return refuse("subject_unknown");
    if (loadedExposureDays(resolved.exercise_id, read.as_of) < 3) return refuse("lift_trained_too_rarely");
    subject = resolved.canonical;
    const standing = standingBefore(resolved.exercise_id, read.as_of);
    baseline = standing == null ? null : { value: standing.est };
  } else if (metric === "marker_direction") {
    const known = read.markers.get(canonicalMarker(String(input.subject_key ?? "")).key);
    if (!known) return refuse("subject_unknown");
    subject = known.name;
    baseline = { value: known.value, date: known.date, ...(known.unit ? { unit: known.unit } : {}) };
  } else if (metric === "body_measurement_direction") {
    const site = bodySite(input.subject_key);
    if (!site || !read.sites.includes(site)) return refuse("subject_unknown");
    subject = site;
    const latest = safely(() => dailySiteSeries(site, { through: read.as_of }).at(-1), undefined);
    const value = finite(latest?.value);
    baseline = value == null ? null : { value };
  } else if (metric === "joint_pain_or_soreness") {
    const said = String(input.subject_key ?? "").trim();
    subject = said ? said.slice(0, 80) : null;
  }

  // Maintaining (or simply raising) a lift is measured from where it stands, less an estimate's ordinary give.
  const from = finite(baseline?.value);
  const spoken = asRecord(input.target) ?? {};
  let target = readableTarget(metric, direction, spoken as JsonObject);
  if (!target && metric === "exercise_est_1rm_trend" && from != null)
    target = { value: direction === "increase" ? from : Math.round(from * 97) / 100 };
  if (!target) return refuse("target_unreadable");
  // "Rising" to a number it already passed (or falling to one it is already under) is no
  // claim; the direction alone still is.
  const to = finite(target.value);
  if (
    from != null &&
    to != null &&
    ((direction === "increase" && to <= from) || (direction === "decrease" && to >= from))
  )
    target = {};
  // An "increase" in a lift with no number is judged first against best INSIDE the window,
  // which any normal spread satisfies. Hold it to the standing best instead.
  if (metric === "exercise_est_1rm_trend" && target.value == null) {
    if (from == null) return refuse("target_unreadable");
    target = { value: from };
  }

  const claimedStart = isoDate(input.window_start);
  const start = claimedStart && claimedStart > read.as_of ? claimedStart : read.as_of;
  const end = isoDate(input.window_end);
  if (!end) return refuse("window_unreadable");
  if (end <= start) return refuse("window_closed");
  const latestEnd = addDaysISO(start, MAX_WINDOW_DAYS) ?? end;
  const expectation = normalizeProposedExpectation({
    metric_key: metric,
    subject_key: subject,
    direction,
    baseline,
    target,
    window_start: start,
    window_end: end > latestEnd ? latestEnd : end,
    minimum_data: rule.minimum,
    confounder_policy: rule.policy,
    confidence: enumValue(input.confidence, EXPECTATION_CONFIDENCE) ?? "tentative",
    evaluator: EXPECTATION_EVALUATORS_BY_METRIC[metric][0],
    evaluator_version: AGENT_PREDICTION_VERSION,
  });
  if (!expectation) return refuse("unreadable");
  const issue = expectationConcludabilityIssue(expectation, read.as_of);
  return issue ? refuse(issue) : { expectation, issue: null };
}

/** The menu an agent chooses from: only what this record can settle, with its units. */
export function renderMeasurablePredictions(read: MeasurablePredictions): string {
  const lines: string[] = [];
  for (const [key, rule] of Object.entries(RULES) as Array<[AgentPredictionMetric, MetricRule]>) {
    if (read.metrics[key].issue !== null) continue;
    const subjects =
      key === "exercise_est_1rm_trend"
        ? `; subject_key one of: ${read.lifts.slice(0, 6).join(", ")}`
        : key === "body_measurement_direction"
          ? `; subject_key one of: ${read.sites.join(", ")}`
          : key === "marker_direction"
            ? "; subject_key a marker name from the data"
            : "";
    lines.push(
      `- ${key}: ${rule.reads}. ${rule.directions.join(" / ")}; window at least ${METRIC_MIN_WINDOW_DAYS[key]} days${subjects}`
    );
  }
  return lines.length
    ? lines.join("\n")
    : "(nothing in this record can settle a prediction today: leave predictions out)";
}

/** A settled prediction in words: what is read, which way, and when it is due. */
export function describePrediction(expectation: ProposedExpectation): string {
  const rule = (RULES as Partial<Record<BrainMetricKey, MetricRule>>)[expectation.metric_key];
  const target = (expectation.target ?? {}) as { value?: number; min?: number; max?: number };
  const number =
    target.min != null && target.max != null
      ? ` ${target.min} to ${target.max}`
      : target.value != null
        ? ` ${target.value}`
        : target.max != null
          ? ` ${target.max}`
          : "";
  const subject = expectation.subject_key ? ` (${expectation.subject_key})` : "";
  return `${rule?.reads ?? expectation.metric_key}${subject}: ${expectation.direction.replace(/_/g, " ")}${number}, read after ${expectation.window_end}`;
}
