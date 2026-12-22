// The demo athlete with a real-sized week on top: two composed sessions, long decision
// rationales, two weeks of watch activities, a full reaction model and checked outcomes. The
// demo alone is a third of what a real coach turn carries, so a cut measured on it lies.
// Every word, number and date here is invented.
// First: it points DATA_DIR/DB_PATH at a throwaway before anything in dist opens a database.
import { chatDataOf } from "./_chatData.js";
import { db, repo } from "./_seed.js";
import { seedDemo } from "../dist/demoSeed.js";
import { setAppState } from "../dist/repo/app-state.js";
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";

export const LIFTS = [
  ["Seated DB Overhead Press", 40],
  ["Incline DB Press", 42],
  ["Lateral Raise", 17],
  ["Triceps Rope Pushdown", 50],
  ["Lat Pulldown", 120],
  ["Seated Cable Row", 110],
  ["Face Pull", 35],
  ["Hammer Curl", 25],
];

const stamp = (date, time = "12:00:00") => `${date} ${time}`;

function decision(date, over = {}) {
  const row = {
    kind: "training_target",
    domain: "training",
    summary: "A small step on one lift.",
    rationale: "Three sessions in a row reached the top of the range at the same load.",
    status: "applied",
    reversible: 1,
    context: "{}",
    ...over,
  };
  return Number(
    db
      .prepare(
        `INSERT INTO brain_decisions (created_at, effective_date, kind, domain, summary, rationale, source, status,
           autonomy_tier, risk_class, reversible, context_json, action_json, evaluator_version)
         VALUES (?, ?, ?, ?, ?, ?, 'fixture', ?, 'quiet_apply', 'low', ?, ?, '{}', 'fixture-v1')`
      )
      .run(stamp(date), date, row.kind, row.domain, row.summary, row.rationale, row.status, row.reversible, row.context)
      .lastInsertRowid
  );
}

function envelope(date) {
  return {
    policy_version: "daily_decision_v7",
    input_fingerprint: "f".repeat(64),
    kind: "train",
    baseline_kind: "train",
    rationale: `The week has room on ${date}: sleep held, the last two sessions landed in range and nothing sore was reported. ${"The upper body is fresh and the legs carry Sunday's long run. ".repeat(4)}`,
    caps: { volume: null, intensity: "as_planned", compounds: "as_planned" },
    hard_constraints: [
      { kind: "muscle_reduced", groups: ["quads", "calves"], reason: "the long run is two days behind" },
    ],
    training_intent: { primary: "strength", secondary: "endurance", strength_role: "progress" },
    template: { day_number: 3, name: "Push + Pull", focus: "Upper body, both directions", items: LIFTS.length },
    reach: { level: "none", reason: "One lift moved up this week already." },
    evidence: LIFTS.map(([exercise]) => ({ exercise, read: "in range at the planned load", sessions: 3 })),
    recovery_cycle: null,
    train_anyway: false,
  };
}

function card(sessionId, date, title, changeIds) {
  const daily = envelope(date);
  const items = LIFTS.map(([exercise, weight], position) => ({
    position,
    kind: "strength",
    exercise,
    sets: 3,
    rep_low: 8,
    rep_high: 12,
    target_weight: weight + 5,
    target_seconds: null,
    warmup_sets: position < 2 ? 2 : null,
    mode: "reps",
    note: `Hold the bottom for a count on ${exercise}.`,
    target_distance_km: null,
    target_duration_min: null,
    target_zone: null,
    interval: null,
    superset_group: position > 1 ? Math.floor(position / 2) : null,
    load_basis: "external",
    brain_decision_id: changeIds[position % changeIds.length],
    brain_change_summary: `${exercise} moves up one small step to ${weight + 5} lb.`,
    brain_change_reason: `The last three times you did ${exercise} every set reached twelve with something left, so the next step is earned. The set count stays where it was, and it goes back if the reps fall under eight.`,
    brain_change_reason_provenance: {
      reason_code: "training_evidence",
      evidence_dates: [addDaysISO(date, -4), addDaysISO(date, -8)],
    },
    brain_change_reversible: true,
  }));
  db.prepare(
    `INSERT INTO daily_session_compositions (version, session_id, date, source, status, plan_day_id, title, focus, why,
       est_minutes, items_json, constraints_json, provenance_json, request_fingerprint)
     VALUES (1, ?, ?, 'adaptive_plan', 'active', NULL, ?, 'Upper body, both directions', ?, 62, ?, ?, ?, ?)`
  ).run(
    sessionId,
    date,
    title,
    `The upper body is fresh, so ${title} runs as written.`,
    JSON.stringify(items),
    JSON.stringify({ daily_decision: daily, train_anyway: false }),
    JSON.stringify({ label: "Adapted for today", daily_decision: daily, entry: "today" }),
    `fixture-${date}`
  );
}

function session(date, title, changeIds, rating) {
  db.prepare("DELETE FROM sessions WHERE date = ?").run(date);
  const id = Number(
    db
      .prepare(
        `INSERT INTO sessions (date, kind, duration_min, notes, soreness, performance, joint_pain, finished_at)
         VALUES (?, 'strength', 61, ?, ?, ?, NULL, ?)`
      )
      .run(date, `Felt solid, ${title} went quickly.`, rating.soreness, rating.performance, stamp(date, "17:40:00"))
      .lastInsertRowid
  );
  for (const [exercise, weight] of LIFTS) {
    const { id: exerciseId } = db.prepare("SELECT id FROM exercises WHERE name = ?").get(exercise);
    for (let n = 1; n <= 3; n++)
      db.prepare(
        "INSERT INTO logged_sets (session_id, exercise_id, set_number, weight, reps, rir) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(id, exerciseId, n, weight + n, 8 + n, 3 - n);
  }
  card(id, date, title, changeIds);
  return id;
}

function activities(today) {
  db.exec("DELETE FROM activities");
  const source = Number(
    db.prepare("INSERT INTO garmin_sources (provider, mode, label) VALUES ('garmin','unofficial','Invented')").run()
      .lastInsertRowid
  );
  const week = [
    ["running", "Harbour easy", 7.31, 44, 5, 141],
    ["cycling", "Lane ride", 31.2, 78, null, 128],
    ["running", "Hill repeats", 9.64, 57, 8, 158],
    ["walking", "Evening walk", 4.12, 46, 2, 96],
    ["running", "Long river loop", 18.45, 112, 6, 147],
    ["yoga", "Hips and shoulders", null, 35, 3, 84],
    ["running", "Shakeout", 5.27, 33, null, 136],
  ];
  // Oldest first, so the newest carries the highest id.
  for (let ago = 13; ago >= 0; ago--) {
    const [type, name, km, minutes, rpe, hr] = week[ago % 7];
    const date = addDaysISO(today, -ago);
    const distance = km == null ? null : Math.round((km + ago / 10) * 100) / 100;
    const pace =
      km == null || type === "cycling"
        ? null
        : `${Math.floor(minutes / distance)}:${String(Math.round(((minutes / distance) % 1) * 59)).padStart(2, "0")}/km`;
    const id = Number(
      db
        .prepare(
          `INSERT INTO activities (date, type, raw_text, duration_min, distance_km, pace, rpe, notes, source, external_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'garmin', ?)`
        )
        .run(
          date,
          type,
          `${name} ${ago}`,
          minutes,
          distance,
          pace,
          rpe,
          `avg HR ${hr} · load 88 · effect 2.9`,
          `fixture-${ago}`
        ).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO garmin_activities (source_id, external_id, activity_id, date, start_time, type, name, duration_min,
         distance_km, calories, avg_hr, max_hr) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      source,
      `fixture-${ago}`,
      id,
      date,
      `${date}T07:1${ago % 10}:00`,
      type,
      `${name} ${ago}`,
      minutes,
      distance,
      410 + ago,
      hr,
      hr + 21
    );
  }
  // Their own words for a run the watch already has, and one effort no watch saw.
  const hand = db.prepare(
    "INSERT INTO activities (date, type, raw_text, duration_min, distance_km, pace, rpe, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  );
  hand.run(
    addDaysISO(today, -4),
    "run",
    "long one along the river, chatty the whole way",
    112,
    18.85,
    null,
    3,
    "Fig bar at the bridge."
  );
  hand.run(addDaysISO(today, -9), "padel", "padel with the neighbours", 70, null, null, 6, "Sore forearm after.");
}

function reactionModel(today) {
  const rows = [
    ["recovery_after_long", "The morning after a long run your resting heart rate sits about 4 beats higher.", 9],
    ["sleep_and_top_sets", "Your heavier sets drop by about 1 rep after nights under 6 hours.", 8],
    ["volume_tolerance_pull", "Pulling work above 14 weekly sets has not slowed you down.", 7],
    ["travel", "The first 2 days after a flight read low and come back on their own.", 6],
    ["late_meals", "Dinners after 21:00 go with shorter deep sleep the same night.", 5],
    ["heat", "Easy runs above 26 degrees sit about 20 seconds slower for the same heart rate.", 4],
  ];
  setAppState(
    "reaction_model",
    JSON.stringify({
      patterns: rows.map(([id, statement, evidence_n], i) => ({
        id,
        kind: id,
        statement,
        confidence: i < 2 ? "strong" : i < 5 ? "observed" : "tentative",
        evidence_n,
        domains: ["training", "recovery"],
        last_observed: addDaysISO(today, -i - 1),
      })),
    })
  );
  setAppState(
    "reaction_model_narrative",
    "You absorb steady work well and pay for short nights quickly, mostly on the first heavy lift of the day."
  );
  setAppState("reaction_model_built_at", new Date().toISOString());
}

function checkedOutcomes(today) {
  const groups = [
    ["weight_trend_lb_wk", null, "nutrition_target", "nutrition", { value: -1.2 }, { min: -1, max: -0.2 }, 3],
    ["run_volume_adherence", null, "training_target", "training", { weekly_prescribed_km: 30 }, { rate: 0.8 }, 5],
    ["recovery_hrv_delta", null, "recovery_adjustment", "recovery", { hrv_avg_ms: 60 }, { value: -6 }, 8],
    ["plan_day_adherence", null, "training_structure", "training", null, { rate: 0.75, planned_sessions: 16 }, 11],
  ];
  for (const [metric, subject, kind, domain, baseline, target, ago] of groups)
    for (const [i, verdict] of ["missed", "aligned", "aligned"].entries()) {
      const at = stamp(addDaysISO(today, -(ago + 2 - i)));
      const id = decision(addDaysISO(today, -(ago + 30)), {
        kind,
        domain,
        reversible: 0,
        summary: `${metric} check ${i}.`,
      });
      const expectation = db
        .prepare(
          `INSERT INTO brain_expectations (decision_id, metric_key, subject_key, direction, baseline_json, target_json,
             window_start, window_end, confounder_policy, confidence, evaluator, evaluator_version)
           VALUES (?, ?, ?, 'complete', ?, ?, ?, ?, 'standard', 'tentative', 'fixture', 'fixture-v1')`
        )
        .run(
          id,
          metric,
          subject,
          JSON.stringify(baseline),
          JSON.stringify(target),
          addDaysISO(today, -60),
          addDaysISO(today, -30)
        ).lastInsertRowid;
      db.prepare(
        `INSERT INTO brain_evaluations (expectation_id, evaluated_at, verdict, actual_json, evidence_json,
           confounders_json, explanation, evaluator_version) VALUES (?, ?, ?, ?, '[]', '[]', ?, 'fixture-v1')`
      ).run(
        expectation,
        at,
        verdict,
        JSON.stringify({ value: 0.93, completion_rate: 0.93, outings: 9, sessions: 12, weigh_ins: 8, nights: 10 }),
        `The last 4 weeks came in at 93% of what was planned on check ${i}.`
      );
    }
}

/** Seed it, and hand back what a test wants to look for. */
export function seedRealShapedChat() {
  seedDemo();
  const today = localDateISO();
  checkedOutcomes(today);
  reactionModel(today);
  activities(today);
  const reasons =
    "The last three upper sessions all reached the top of the range, the working load held, and nothing sore was reported in the days after. Sleep stayed inside its usual band and the run week closed as planned, so there was room for one more step without touching the legs. ".repeat(
      6
    );
  const decisions = [
    ["applied", "Overhead press moves up one small step."],
    ["applied", "One set added to the row."],
    ["announced", "Next Monday the week takes a second pulling day."],
    ["review", "Calories could go up by a small step on long-run days."],
    ["pending", "The curl gets a higher rep range at the same load."],
  ].map(([status, summary], i) =>
    decision(addDaysISO(today, -i), {
      status,
      summary,
      rationale: `Reason ${i + 1}: ${reasons}Look again after ${addDaysISO(today, 10 + i)}.`,
      reversible: status === "applied" ? 1 : 0,
    })
  );
  const dates = [today, addDaysISO(today, -2)];
  const sessions = [
    session(dates[0], "Push + Pull", decisions.slice(0, 2), { soreness: 2, performance: 4 }),
    session(dates[1], "Pull + Push", decisions.slice(0, 2), { soreness: 3, performance: 3 }),
  ];
  return { today, dates, sessions, decisions, rationale: reasons };
}

/** The bytes of a chat prompt, by part and by DATA key. */
export function chatBytes(prompt, prefix) {
  const size = (value) => Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value ?? null), "utf8");
  const at = prompt.lastIndexOf("\nDATA:\n");
  const data = prompt.slice(at + "\nDATA:\n".length);
  const state = prompt.slice(prefix.length, prompt.indexOf("\nCONVERSATION SO FAR:"));
  const keys = Object.fromEntries(Object.entries(chatDataOf(prompt)).map(([key, value]) => [key, size(value)]));
  return { total: size(prompt), prefix: size(prefix), state: size(state), data: size(data), keys };
}

export { db, repo };
