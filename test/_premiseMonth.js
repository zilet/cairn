// Four weeks of a real-shaped life beside a team that reviews it three times a week, twice
// within a day: bundles of load, rep-range, set and swap ideas that overlap and rarely repeat
// whole. The person changes the plan in chat in three of the four weeks, misses one session
// and reports one pain. Nobody answers an ask. It answers one question: what becomes of each
// draft, and why. The person, the lifts and the numbers are invented.
import { DatabaseSync } from "node:sqlite";
import { afterEach, mock } from "node:test";
import {
  adoptOrphanedDrafts,
  applyDueAnnouncedDecisions,
  applyProposalWithAutonomy,
  buildProgressionWithAutonomy,
} from "../dist/domain/brain/autonomy-service.js";
import { addDaysISO } from "../dist/repo/shared.js";
import { db, repo } from "./_seed.js";

afterEach(() => mock.timers.reset());
// The database's own "now" follows the test's clock.
const plainDates = new DatabaseSync(":memory:");
for (const fn of ["datetime", "date"])
  db.function(fn, { varargs: true, deterministic: true }, (...args) => {
    const given = args.length ? args : ["now"];
    if (given[0] === "now") given[0] = new Date().toISOString().slice(0, 19).replace("T", " ");
    return plainDates.prepare(`SELECT ${fn}(${given.map(() => "?").join(",")}) AS v`).get(...given).v;
  });

export const MONTH_START = "2031-03-03"; // a Monday
export const clockAt = (date, hour = 9) =>
  mock.timers.setTime(Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00`)); // wherever the test runs
export const startClock = (date = MONTH_START) =>
  mock.timers.enable({ apis: ["Date"], now: Date.parse(`${date}T09:00:00`) });

const LIFTS = {
  "Bench Press": ["chest", 1, 135],
  "Barbell Row": ["back", 1, 115],
  "Overhead Press": ["shoulders", 1, 75],
  "Back Squat": ["quads", 2, 185],
  "Romanian Deadlift": ["hamstrings", 2, 155],
  "Lat Pulldown": ["back", 2, 100],
};

export function seedMonthPlan() {
  repo.setProfile({ sex: "female", age: 34, weight_lb: 150, height_cm: 168, goal_mode: "maintain" });
  for (const [name, [muscle_group]] of Object.entries(LIFTS)) repo.upsertExercise({ name, muscle_group, mode: "reps" });
  repo.replacePlan(
    [1, 2].map((n) => ({
      day_number: n,
      name: n === 1 ? "Upper" : "Lower",
      items: Object.entries(LIFTS)
        .filter(([, l]) => l[1] === n)
        .map(([exercise, l]) => ({ exercise, sets: 3, rep_low: 6, rep_high: 10, target_weight: l[2] })),
    }))
  );
}

export const slot = (exercise) =>
  repo
    .getPlan()
    .flatMap((d) => d.items.map((i) => ({ ...i, day_number: d.day_number })))
    .find((i) => i.exercise === exercise);

/** A logged session of one plan day: every planned set, two reps short of the top. */
export function trainDay(n, date) {
  for (const item of repo.getPlanDay(n).items)
    for (let s = 0; s < (item.sets ?? 3); s++)
      repo.logSetByName({
        exercise: item.exercise,
        weight: item.target_weight,
        reps: Math.max(1, (item.rep_high ?? 10) - 2 + (s === 0 ? 1 : 0)),
        rir: 2,
        date,
        day_number: n,
      });
}

export function syncWatch(date, day = 0) {
  repo.upsertGarminDailyMetric({
    date,
    sleep_min: 430 + (day % 5) * 6,
    resting_hr: 52 + (day % 3),
    hrv_ms: 61 + (day % 4),
    training_readiness: 66 + (day % 7),
  });
}

// One idea about a lift, from what the plan holds when it is drafted.
const IDEAS = {
  benchUp: ["Bench Press", (now) => ({ target_weight: now.target_weight + 5 })],
  benchUpMore: ["Bench Press", (now) => ({ target_weight: now.target_weight + 10 })],
  benchDown: ["Bench Press", (now) => ({ target_weight: now.target_weight - 10 })],
  rowLong: ["Barbell Row", () => ({ rep_low: 8, rep_high: 12 })],
  rowLonger: ["Barbell Row", () => ({ rep_low: 10, rep_high: 14 })],
  pressLong: ["Overhead Press", () => ({ rep_low: 8, rep_high: 12 })],
  pressSet: ["Overhead Press", (now) => ({ sets: now.sets + 1 })],
  squatUp: ["Back Squat", (now) => ({ target_weight: now.target_weight + 10 })],
  squatSet: ["Back Squat", (now) => ({ sets: now.sets + 1 })],
  hingeSet: ["Romanian Deadlift", (now) => ({ sets: now.sets + 1 })],
  hingeLong: ["Romanian Deadlift", () => ({ rep_low: 8, rep_high: 12 })],
  pulldownSwap: ["Lat Pulldown", () => ({ swap: { from: "Lat Pulldown", to: "Seated Cable Row" } })],
  pulldownLong: ["Lat Pulldown", () => ({ rep_low: 8, rep_high: 12 })],
};
// [day of the month, hour, who, ideas]
const REVIEWS = [
  [2, 20, "conference", ["benchUp", "rowLong"]],
  [3, 10, "conference", ["benchUpMore", "squatSet"]],
  [6, 20, "evolution", ["rowLonger", "hingeSet", "squatUp"]],
  [9, 20, "conference", ["pressLong", "benchUp", "pulldownSwap"]],
  [10, 10, "conference", ["rowLong", "pulldownLong"]],
  [13, 20, "evolution", ["squatUp", "pressLong"]],
  [16, 20, "conference", ["benchDown", "hingeLong"]],
  [17, 10, "conference", ["pressSet", "hingeSet"]],
  [20, 20, "evolution", ["squatSet", "rowLong", "benchUp"]],
  [23, 20, "conference", ["hingeLong", "pulldownSwap"]],
  [24, 10, "conference", ["squatUp", "pressSet"]],
  [27, 20, "evolution", ["rowLonger", "pulldownSwap", "hingeSet"]],
];
const CHAT_EDITS = { 4: ["Overhead Press", 80], 11: ["Romanian Deadlift", 165], 25: ["Barbell Row", 125] };
const MISSED_BENCH_DAY = 7;
const PAIN_DAY = 15;

const direction = (key) => (/Down$/.test(key) ? -1 : /Swap$/.test(key) ? 0 : 1);
/** Did the newer review say something else about a lift this one spoke of? */
const disagrees = (mine, newer) =>
  mine.some((a) =>
    newer.some((b) => IDEAS[a][0] === IDEAS[b][0] && (direction(a) !== direction(b) || sameLever(a, b) === false))
  );
const lever = (key) => (/Set$/.test(key) ? "sets" : /Long/.test(key) ? "reps" : /Swap$/.test(key) ? "swap" : "load");
const sameLever = (a, b) => lever(a) === lever(b);

// Endings that name something that really happened to the lift, the person or the plan.
const NAMED = /^superseded_(new_pain|illness|person_edit|week_changed|fulfilled|missed_session|set_bound)$/;

export function premiseMonth({ mode, days = 28 }) {
  startClock();
  repo.setSettings({ lead_mode: mode, proactive_enabled: true, training_drive: "steady", coach_day: 0 });
  seedMonthPlan();
  repo.upsertExercise({ name: "Seated Cable Row", muscle_group: "back", mode: "reps" });
  const team = new Map();
  const landed = new Set();
  const review = (who, keys) => {
    const said = keys.filter((key) => slot(IDEAS[key][0]));
    const changes = said.map((key) => {
      const [exercise, change] = IDEAS[key];
      const now = slot(exercise);
      const ask = change(now);
      return {
        day_number: now.day_number,
        ...(ask.swap ? {} : { exercise }),
        ...ask,
        reason: "The log leaves room for it.",
      };
    });
    const conference = who === "conference";
    const p = repo.createProposal(
      conference ? "case_conference" : "stub",
      conference ? "case conference: how is the week going?" : repo.AUTO_EVOLUTION_INSTRUCTION,
      "",
      { summary: `Next for ${said.length} lifts`, rationale: "The team read the last sessions.", changes }
    );
    team.set(Number(p.id), said);
    applyProposalWithAutonomy(Number(p.id), conference ? { requested_tier: "ask" } : {});
    if (!conference) repo.supersedeAutoEvolutionDrafts(p.id);
  };
  const look = () => {
    for (const id of team.keys())
      if (["applied", "announced", "pending"].includes(String(repo.getProposal(id)?.autonomy?.status ?? "")))
        landed.add(id);
  };
  const reviewsAt = (day, hour) => {
    for (const [on, at, who, keys] of REVIEWS) if (on === day && at === hour) review(who, keys);
  };
  let trained = 0;
  for (let day = 0; day < days; day++) {
    const date = addDaysISO(MONTH_START, day);
    clockAt(date, 7);
    syncWatch(date, day);
    applyDueAnnouncedDecisions(date);
    adoptOrphanedDrafts();
    look();
    if (trained) buildProgressionWithAutonomy(trained);
    trained = 0;
    clockAt(date, 10);
    reviewsAt(day, 10);
    if (CHAT_EDITS[day]) {
      const [exercise, target_weight] = CHAT_EDITS[day];
      const at = slot(exercise);
      if (at) {
        const said = repo.createProposal("chat", `chat: put my ${exercise} at ${target_weight}`, "", {
          summary: `${exercise} at ${target_weight} lb`,
          changes: [{ day_number: at.day_number, exercise, target_weight, reason: "They asked for it." }],
        });
        applyProposalWithAutonomy(Number(said.id), { explicit_user_request: true });
      }
    }
    const n = { 0: 1, 1: 2, 3: 1, 4: 2 }[day % 7];
    clockAt(date, 17);
    if (n) {
      if (day === MISSED_BENCH_DAY)
        for (const reps of [4, 3, 2])
          repo.logSetByName({
            exercise: "Bench Press",
            weight: slot("Bench Press").target_weight,
            reps,
            date,
            day_number: 1,
          });
      else trainDay(n, date);
      trained = n;
    }
    if (day === PAIN_DAY) repo.reportTrainingSymptom({ area_text: "left knee", onset_on: date });
    clockAt(date, 20);
    reviewsAt(day, 20);
    look();
    clockAt(date, 23);
    adoptOrphanedDrafts();
    look();
  }
  const endings = new Map();
  for (const d of repo.listBrainDecisions({ limit: 1000 })) {
    const id = Number(d.source_ref_key);
    if (d.source_ref_type !== "plan_proposal" || d.status !== "superseded") continue;
    const outcome = d.action?.outcome ?? d.context?.retire_reason;
    if (outcome && !endings.has(id))
      endings.set(id, {
        outcome: String(outcome),
        newer: Number(d.action?.newer_proposal_id),
        copy: Number(d.action?.regenerated_proposal_id),
      });
  }
  // `partly`: of those that reached or stand, how many carry only some of what they first said.
  const out = { mode, drafted: team.size, reached: 0, standing: 0, partly: 0, folded: 0, retired: {}, lost: {} };
  const count = (bag, key) => (bag[key] = (bag[key] ?? 0) + 1);
  for (const [id, said] of team) {
    let p = repo.getProposal(id);
    let end = endings.get(id);
    // Rewritten from today's picture: what became of the copy is what became of the idea.
    if (end?.copy) {
      p = repo.getProposal(end.copy);
      if (["applied", "announced", "pending"].includes(String(p?.autonomy?.status ?? ""))) landed.add(Number(p.id));
      end = endings.get(end.copy) ?? end;
    }
    if (p.status !== "superseded" && (p.parsed?.changes?.length ?? 0) < said.length) out.partly += 1;
    if (p.status === "applied" || (p.status === "draft" && landed.has(Number(p.id)))) out.reached += 1;
    else if (p.status === "draft" && p.autonomy?.status === "review") out.standing += 1;
    else if (p.parsed?.proposal_truth?.folded_into) out.folded += 1;
    else if (end && NAMED.test(end.outcome)) count(out.retired, end.outcome);
    else if (end?.newer && team.has(end.newer) && disagrees(said, team.get(end.newer)))
      count(out.retired, "newer_review_disagreed");
    else count(out.lost, end?.outcome ?? "replaced_without_a_word");
  }
  out.sets = repo.getPlan().flatMap((d) => d.items.map((i) => i.sets));
  if (process.env.SHOW)
    console.log(
      repo
        .getPlan()
        .flatMap((d) => d.items.map((i) => `${i.exercise} ${i.sets}x${i.rep_low}-${i.rep_high} @${i.target_weight}`))
        .join(", ")
    );
  return out;
}
