// Nine invented months of an athlete who uses everything: five lifting days a week run from
// cards, three runs, the watch, check-ins, food, a day read every morning, and the decisions
// all of it leaves behind (a recovery week taken, one nobody answered, one declined). Demo
// data is too small to show a read that costs one statement per day or per set; this is not.
// Raw rows, one transaction, everything derived from the day index: no randomness.
import { addDaysISO, localDateISO } from "../dist/repo/shared.js";
import { resetTrainingDataCache } from "../dist/repo/training-cache.js";
import { db, repo } from "./_seed.js";

export const NOW = new Date("2031-10-08T12:00:00"); // a Wednesday
const DAYS = 273;

const PLAN = [
  [
    "Push",
    [
      ["Bench Press", "chest", 135, 6, 10],
      ["Incline Dumbbell Press", "chest", 50, 8, 12],
      ["Overhead Press", "shoulders", 75, 6, 10],
      ["Dumbbell Lateral Raise", "shoulders", 15, 12, 15],
      ["Triceps Pushdown", "triceps", 50, 10, 15],
      ["Plank", "core", null, null, null],
    ],
  ],
  [
    "Pull",
    [
      ["Barbell Row", "back", 115, 6, 10],
      ["Lat Pulldown", "back", 100, 8, 12],
      ["Seated Cable Row", "back", 90, 8, 12],
      ["Face Pull", "rear delts", 35, 12, 15],
      ["Hammer Curl", "biceps", 25, 8, 12],
      ["Pull-Up", "back", null, 5, 10],
    ],
  ],
  [
    "Legs",
    [
      ["Back Squat", "quads", 185, 5, 8],
      ["Romanian Deadlift", "hamstrings", 155, 6, 10],
      ["Leg Press", "quads", 270, 8, 12],
      ["Leg Curl", "hamstrings", 70, 10, 15],
      ["Standing Calf Raise", "calves", 90, 10, 15],
      ["Hanging Leg Raise", "core", null, 8, 15],
    ],
  ],
  [
    "Upper",
    [
      ["Dumbbell Bench Press", "chest", 55, 8, 12],
      ["Chest Supported Row", "back", 60, 8, 12],
      ["Arnold Press", "shoulders", 35, 8, 12],
      ["Cable Fly", "chest", 25, 10, 15],
      ["Barbell Curl", "biceps", 60, 8, 12],
      ["Skull Crusher", "triceps", 55, 8, 12],
    ],
  ],
  [
    "Lower",
    [
      ["Deadlift", "hamstrings", 225, 4, 6],
      ["Bulgarian Split Squat", "quads", 40, 8, 12],
      ["Hip Thrust", "glutes", 185, 8, 12],
      ["Leg Extension", "quads", 80, 10, 15],
      ["Seated Calf Raise", "calves", 70, 10, 15],
      ["Side Plank", "core", null, null, null],
    ],
  ],
];
const LIFT_DOW = { 1: 0, 2: 1, 3: 2, 5: 3, 6: 4 };
const RUN_DOW = { 2: ["easy", 6, 38], 4: ["quality", 8, 43], 0: ["long", 14, 85] };

const inserts = new Map();
function insert(table, row) {
  const keys = Object.keys(row);
  const id = `${table}:${keys}`;
  if (!inserts.has(id))
    inserts.set(id, db.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`));
  return Number(
    inserts.get(id).run(...keys.map((k) => (row[k] && typeof row[k] === "object" ? JSON.stringify(row[k]) : row[k])))
      .lastInsertRowid
  );
}

// About what a real card keeps of its decision.
function decision(date, kind, intensity, groups) {
  const evidence = Array.from({ length: 24 }, (_, i) => ({
    code: `evidence_${i}`,
    domain: "training",
    observed_on: date,
    freshness: "current",
    confidence: "moderate",
    summary: "An invented observation kept beside the card so its row is as heavy as a lived-in one.",
  }));
  return {
    policy_version: "daily_decision_v7",
    date,
    kind,
    baseline_kind: kind,
    override: null,
    reasons: [],
    caps: { volume: "normal", intensity, duration_min: 60 },
    muscles: { required: groups, allowed: groups, reduced: [], excluded: [] },
    evidence,
  };
}

export function buildRealSize() {
  inserts.clear();
  const today = localDateISO();
  const day = (back) => addDaysISO(today, -back);
  const dow = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
  repo.setProfile({ sex: "male", age: 41, weight_lb: 180, height_cm: 180, goal_mode: "lose", goal_weight_lb: 172 });
  repo.setEquipmentProfile("full gym, dumbbells up to 100 lb");
  repo.setProfile({
    strength_schedule: { days: Object.keys(LIFT_DOW).map((d) => ({ dow: Number(d) })) },
    endurance_schedule: { days: Object.entries(RUN_DOW).map(([d, [kind]]) => ({ dow: Number(d), kind })) },
  });
  repo.setEnduranceGoal?.({ event: "Half marathon", race_date: addDaysISO(today, 60), distance_km: 21.1 });
  repo.setSettings({ lead_mode: "lead", training_drive: "steady", coach_day: 0 });
  for (const [, lifts] of PLAN)
    for (const [name, muscle_group, load, low] of lifts)
      repo.upsertExercise({ name, muscle_group, mode: load == null && low == null ? "timed" : "reps" });
  for (let i = 0; i < 25; i++)
    repo.upsertExercise({ name: `Accessory Drill ${i + 1}`, muscle_group: "core", mode: "reps" });
  repo.replacePlan(
    PLAN.map(([name, lifts], i) => ({
      day_number: i + 1,
      name,
      focus: name,
      items: lifts.map(([exercise, , load, rep_low, rep_high]) =>
        rep_low == null
          ? { exercise, sets: 3, target_seconds: 45 }
          : { exercise, sets: 3, rep_low, rep_high, target_weight: load }
      ),
    }))
  );
  const planDays = db.prepare(`SELECT id, day_number FROM plan_days ORDER BY day_number`).all();
  const exerciseId = new Map(
    db
      .prepare(`SELECT id, name FROM exercises`)
      .all()
      .map((e) => [e.name, e.id])
  );
  const source = insert("garmin_sources", { provider: "garmin", label: "Watch", auth_status: "connected" });
  const monday = (back) => {
    let d = back;
    while (dow(day(d)) !== 1) d++;
    return d;
  };
  const recovery = monday(112); // taken, sixteen weeks ago
  const inRecovery = (back) => back <= recovery && back > recovery - 7;

  db.exec("BEGIN");
  try {
    db.prepare(`UPDATE plan_items SET prescribed_at = ?`).run(day(DAYS));
    for (let back = DAYS; back >= 1; back--) {
      const date = day(back);
      const n = DAYS - back;
      const at = (hour, minute = 0) =>
        `${date} ${String(hour).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}:00`;
      const tired = n % 9 === 4;
      const kind = LIFT_DOW[dow(date)] == null && RUN_DOW[dow(date)] == null ? "rest" : n % 11 === 7 ? "easy" : "train";
      const read = { kind, headline: "An invented morning", why: "Said for the shape of the row.", focus: null };
      insert("brain_decisions", {
        created_at: at(6),
        effective_date: date,
        kind: "day_read",
        domain: "cross_domain",
        summary: read.headline,
        source: "deterministic",
        source_ref_type: "day_read",
        source_ref_key: date,
        status: "observed",
        autonomy_tier: "observe",
        risk_class: "low",
        input_fingerprint: `read-${date}`,
        context_json: { signals: decision(date, kind, "hold", []) },
        action_json: read,
      });
      insert("day_reads", { date, ...read, signals: "{}", source: "deterministic" });
      insert("garmin_daily_metrics", {
        source_id: source,
        date,
        steps: 7000 + ((n * 37) % 4000),
        sleep_min: tired ? 340 : 430 + (n % 50),
        sleep_score: 78,
        resting_hr: 52 + (n % 4),
        hrv_ms: 58 + ((n * 7) % 13),
        stress_avg: 28,
        body_battery_max: 88,
        active_calories: 600,
        deep_sleep_min: 80,
        rem_sleep_min: 95,
        light_sleep_min: 240,
        training_readiness: tired ? 44 : 62 + (n % 20),
        total_calories: 2700,
        bmr_calories: 1800,
        raw_json: { date },
      });
      if (n % 2 === 0)
        insert("checkins", {
          date,
          energy: tired ? 2 : 3 + (n % 3 === 0 ? 1 : 0),
          sleep_feel: tired ? 2 : 4,
          soreness: 2,
          created_at: at(7),
        });
      if (n % 3 === 0) insert("bodyweight_log", { date, weight_lb: 180 + Math.sin(n / 9) });
      for (const [meal, hour, kcal] of [
        ["breakfast", 8, 550],
        ["lunch", 13, 800],
        ["dinner", 19, 950],
      ])
        insert("food_notes", {
          created_at: at(hour),
          date,
          meal,
          eaten_at: `${String(hour).padStart(2, "0")}:00`,
          enrichment_status: "done",
          parsed_json: {
            summary: `${meal} bowl`,
            calories: kcal,
            protein_g: kcal / 16,
            carbs_g: kcal / 9,
            fat_g: kcal / 28,
            items: [{ name: "Rice bowl", quantity: "1 bowl", calories: kcal }],
          },
        });
      const run = RUN_DOW[dow(date)];
      if (run) {
        const activity = insert("activities", {
          date,
          type: "run",
          duration_min: run[2],
          distance_km: run[1],
          source: "garmin",
          external_id: `run-${n}`,
          created_at: at(18),
        });
        insert("garmin_activities", {
          source_id: source,
          external_id: `run-${n}`,
          activity_id: activity,
          date,
          start_time: at(17),
          type: "running",
          name: `${run[0]} run`,
          duration_min: run[2],
          distance_km: run[1],
          avg_hr: run[0] === "quality" ? 158 : 141,
          max_hr: 172,
          training_load: run[1] * 11,
          aerobic_te: 3,
          raw_json: { n },
        });
      }
      const slot = LIFT_DOW[dow(date)];
      if (slot == null) continue;
      const eased = inRecovery(back) || kind === "easy";
      const step = Math.floor(n / 35);
      const lifts = PLAN[slot][1];
      const items = lifts.map(([exercise, group, load, low, high]) => {
        const full = load == null ? null : Math.round((load * (1 + step * 0.03)) / 2.5) * 2.5;
        return {
          exercise,
          muscle_group: group,
          sets: inRecovery(back) ? 2 : 3,
          full,
          ...(low == null
            ? { mode: "timed", target_seconds: 45 }
            : {
                mode: "reps",
                rep_low: low,
                rep_high: high,
                target_weight: full == null ? null : eased ? Math.round((full * 0.8) / 2.5) * 2.5 : full,
              }),
        };
      });
      const session = insert("sessions", {
        date,
        plan_day_id: planDays[slot].id,
        soreness: 2,
        performance: 4,
        finished_at: at(18),
        created_at: at(16),
      });
      // The last quarter carries the stamp of what each lift was eased from; older cards do not.
      const lifted =
        eased && back < 90
          ? {
              eased_lifts: items
                .filter((i) => i.full)
                .map((i) => ({ exercise: i.exercise, weight: i.full, rep_low: i.rep_low })),
            }
          : {};
      if (n % 13 !== 5) {
        const context = decision(date, kind === "rest" ? "train" : kind, eased ? "easy" : "progress", [
          "chest",
          "back",
          "quads",
        ]);
        if (inRecovery(back)) context.recovery_cycle = { status: "active" };
        insert("daily_session_compositions", {
          version: 1,
          session_id: session,
          date,
          source: "adaptive_plan",
          status: "active",
          plan_day_id: planDays[slot].id,
          title: PLAN[slot][0],
          items_json: items.map(({ full, ...item }) => item),
          constraints_json: { daily_decision: context },
          provenance_json: { label: "Adapted for today", daily_decision: context, ...lifted },
          request_fingerprint: `card-${date}`,
          created_at: at(15),
        });
      }
      let minute = 0;
      for (const item of items)
        for (let set = 1; set <= item.sets; set++)
          insert("logged_sets", {
            session_id: session,
            exercise_id: exerciseId.get(item.exercise),
            set_number: set,
            created_at: at(16, minute++ * 3),
            weight: item.target_weight ?? null,
            reps: item.mode === "timed" ? null : item.rep_low + ((n + set) % 35 > 20 ? 2 : 1),
            rir: 2,
            duration_sec: item.mode === "timed" ? 45 : null,
          });
    }

    // What the team decided along the way.
    const instruction = "Reshape next week into a RECOVERY week.";
    const proposal = (back, status, parsed, text) =>
      insert("plan_proposals", {
        created_at: `${day(back)} 10:00:00`,
        agent: "brain",
        instruction: text,
        raw_output: "",
        parsed_json: parsed,
        status,
      });
    const decided = (back, id, row) =>
      insert("brain_decisions", {
        created_at: `${day(back)} 10:00:00`,
        effective_date: day(back),
        kind: "training_structure",
        domain: "recovery",
        summary: "A lighter week",
        source: "deterministic",
        source_ref_type: "plan_proposal",
        source_ref_key: String(id),
        autonomy_tier: "ask",
        risk_class: "medium",
        input_fingerprint: `decision-${id}`,
        ...row,
      });
    const lighter = PLAN.map(([name, lifts], i) => ({
      day_number: i + 1,
      name,
      items: lifts.map(([exercise, , load, rep_low, rep_high]) => ({
        exercise,
        sets: 2,
        rep_low,
        rep_high,
        target_weight: load == null ? null : load * 0.9,
      })),
    }));
    const taken = proposal(
      recovery + 5,
      "applied",
      { recovery_week: { lands_on: day(recovery) }, days: lighter },
      instruction
    );
    decided(recovery + 5, taken, { status: "applied", applied_at: `${day(recovery)} 04:00:00` });
    insert("recovery_cycles", {
      status: "completed",
      effective_on: day(recovery),
      recheck_on: day(recovery - 5),
      exit_on: day(recovery - 7),
      overlay_json: { source_proposal_id: taken },
      created_at: `${day(recovery)} 04:00:00`,
      completed_at: `${day(recovery - 7)} 04:00:00`,
    });
    const expired = proposal(
      63,
      "superseded",
      { recovery_week: { lands_on: day(monday(56)), lapsed_on: day(56) }, days: lighter },
      instruction
    );
    decided(63, expired, { status: "superseded" });
    const declined = proposal(
      39,
      "discarded",
      { recovery_week: { lands_on: day(monday(32)) }, days: lighter },
      instruction
    );
    decided(38, declined, { status: "rejected", action_json: { proposal_status: "discarded" } });
    for (let i = 0; i < 147; i++) {
      const id = proposal(
        DAYS - 5 - Math.floor(i * 1.7),
        i % 5 === 0 ? "discarded" : "applied",
        {
          changes: [
            {
              day_number: (i % 5) + 1,
              exercise: PLAN[i % 5][1][i % 5][0],
              sets: 3,
              target_weight: 100 + i,
              progression_action: "overload",
            },
          ],
        },
        `day ${(i % 5) + 1} progression`
      );
      decided(DAYS - 5 - Math.floor(i * 1.7), id, {
        kind: "training_target",
        domain: "strength",
        summary: "A step up",
        status: i % 5 === 0 ? "rejected" : "applied",
        autonomy_tier: "quiet_apply",
        risk_class: "low",
      });
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  resetTrainingDataCache();
}

// db.prepare is the one funnel every read goes through.
export function countStatements(fn, tally) {
  const original = db.prepare;
  let count = 0;
  db.prepare = function (...args) {
    count += 1;
    if (tally) tally.set(args[0], (tally.get(args[0]) ?? 0) + 1);
    return original.apply(this, args);
  };
  try {
    return { value: fn(), count };
  } finally {
    db.prepare = original;
  }
}
