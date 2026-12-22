// Four weeks of ordinary logging beside a team that keeps having the same kind of good idea:
// one weekly evolution and one midweek conference, both from a stub. It answers one question:
// how many of the team's drafts live long enough to be applied, announced or still standing as
// an ask. The person, the lifts and the numbers are invented.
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
  mock.timers.setTime(Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00-05:00`));
export const startClock = (date = MONTH_START) =>
  mock.timers.enable({ apis: ["Date"], now: Date.parse(`${date}T09:00:00-05:00`) });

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

// What the stub would like, in order; it asks for the first idea the plan does not hold yet.
const EVOLUTION_IDEAS = [
  ["Barbell Row", { rep_low: 8, rep_high: 12 }],
  ["Back Squat", { rep_low: 5, rep_high: 8 }],
  ["Bench Press", { rep_low: 5, rep_high: 8 }],
];
const CONFERENCE_IDEAS = [
  ["Overhead Press", { rep_low: 8, rep_high: 12 }],
  ["Romanian Deadlift", { rep_low: 8, rep_high: 12 }],
  ["Lat Pulldown", { rep_low: 8, rep_high: 12 }],
];
function nextIdea(ideas) {
  for (const [exercise, change] of ideas) {
    const now = slot(exercise);
    if (now && Object.entries(change).some(([k, v]) => now[k] !== v))
      return { day_number: now.day_number, exercise, ...change, reason: "A fresh rep range for this lift." };
  }
  return null;
}

export function premiseMonth({ mode, days = 28 }) {
  startClock();
  repo.setSettings({ lead_mode: mode, proactive_enabled: true, training_drive: "steady", coach_day: 0 });
  seedMonthPlan();
  const team = [];
  const reached = new Set();
  const propose = (agent, instruction, ideas, input) => {
    const change = nextIdea(ideas);
    if (!change) return;
    const p = repo.createProposal(agent, instruction, "", {
      summary: `A new rep range for ${change.exercise}`,
      rationale: "The current range has done its work.",
      changes: [change],
    });
    team.push(Number(p.id));
    applyProposalWithAutonomy(Number(p.id), input);
    if (instruction === repo.AUTO_EVOLUTION_INSTRUCTION) repo.supersedeAutoEvolutionDrafts(p.id);
  };
  const look = () => {
    for (const id of team)
      if (["applied", "announced", "pending"].includes(String(repo.getProposal(id)?.autonomy?.status ?? "")))
        reached.add(id);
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
    const n = { 0: 1, 1: 2, 3: 1, 4: 2 }[day % 7];
    clockAt(date, 17);
    if (n) {
      trainDay(n, date);
      trained = n;
    }
    clockAt(date, 20);
    if (day % 7 === 2)
      propose("case_conference", "case conference: how is the week going?", CONFERENCE_IDEAS, {
        requested_tier: "ask",
      });
    if (day % 7 === 6) propose("stub", repo.AUTO_EVOLUTION_INSTRUCTION, EVOLUTION_IDEAS, {});
    look();
    clockAt(date, 23);
    adoptOrphanedDrafts();
    look();
  }
  const out = { mode, drafted: team.length, applied: 0, announced: 0, standing: 0, lost: 0, folded: 0 };
  for (const id of team) {
    const p = repo.getProposal(id);
    if (p.status === "applied") out.applied += 1;
    else if (p.status === "draft" && p.autonomy?.status === "review") out.standing += 1;
    else if (p.status === "draft" && reached.has(id)) out.announced += 1;
    else if (p.parsed?.proposal_truth?.folded_into) out.folded += 1;
    else out.lost += 1;
  }
  return out;
}
