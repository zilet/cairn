// Half a year of someone who does what the card offers, under every way of answering the
// server: lead, "review everything" (never answered, no, yes) and background work off.
// Silence must never cost them their strength, and a real decline must still be seen.
// The person, the lifts and the numbers are invented.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { afterEach, mock } from "node:test";
import { writeAgentlessDayRead } from "../dist/dayread.js";
import {
  applyDueAnnouncedDecisions,
  buildProgressionWithAutonomy,
  expirePlanAdaptations,
} from "../dist/domain/brain/autonomy-service.js";
import { settleEarnedRecoveryWeek } from "../dist/domain/brain/recovery-week-change.js";
import { settleUnitPlateau } from "../dist/domain/brain/unit-plateau-change.js";
import { settleVolumeStep } from "../dist/domain/brain/volume-step.js";
import { prepareDailySessionUseCase } from "../dist/domain/training/adaptive-session-use-case.js";
import { getProgramState } from "../dist/repo/program-state.js";
import { getProposal, setProposalStatus } from "../dist/repo/proposals.js";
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

export const START = "2031-01-06"; // a Monday
const LIFTS = {
  "Bench Press": ["chest", 1, 135, 183],
  "Barbell Row": ["back", 1, 115, 156],
  "Overhead Press": ["shoulders", 1, 75, 102],
  "Back Squat": ["quads", 2, 185, 250],
  "Romanian Deadlift": ["hamstrings", 2, 155, 210],
  "Lat Pulldown": ["back", 2, 100, 136],
};

export function halfAYear({ mode, answer = "never", weeks = 26, able = (week) => 1 + week * 0.006 }) {
  const at = (date, hour) => mock.timers.setTime(Date.parse(`${date}T${hour}:00:00Z`));
  mock.timers.enable({ apis: ["Date"], now: Date.parse(`${START}T14:00:00Z`) });
  repo.setProfile({ sex: "female", age: 34, weight_lb: 150, height_cm: 168, goal_mode: "maintain" });
  repo.setProfile({ strength_schedule: { days: [{ dow: 1 }, { dow: 2 }, { dow: 4 }, { dow: 5 }] } });
  const off = mode === "off";
  repo.setSettings({ lead_mode: off ? "lead" : mode, proactive_enabled: !off, training_drive: "steady", coach_day: 0 });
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
  const seen = Object.fromEntries(Object.keys(LIFTS).map((name) => [name, []]));
  const out = { seen, asks: [], easy: [], phases: [], statuses: [], recovery: [] };
  const reply = (id) => {
    if (off || !id || getProposal(id)?.status !== "draft" || getProposal(id).autonomy?.status !== "review") return;
    if (answer === "yes") repo.applyProposal(id, {});
    if (answer === "no") setProposalStatus(id, "discarded");
  };
  let trained = 0;
  for (let day = 0; day < weeks * 7; day++) {
    const date = addDaysISO(START, day);
    const week = Math.floor(day / 7);
    at(date, "09");
    if (!off) {
      expirePlanAdaptations(date);
      applyDueAnnouncedDecisions(date);
      const settled = settleEarnedRecoveryWeek({ date, act: true });
      if (settled.status === "asked" || settled.status === "changed") out.asks.push([date, settled.status]);
      reply(settled.status === "asked" ? settled.proposal_id : null);
      for (const step of [settleVolumeStep({ date, act: true }), settleUnitPlateau({ date, act: true })])
        reply(step.proposal_id);
      if (trained) reply(buildProgressionWithAutonomy(trained).proposal?.id);
      trained = 0;
    }
    at(date, "11");
    const read = writeAgentlessDayRead(date);
    const n = { 0: 1, 1: 2, 3: 1, 4: 2 }[day % 7];
    if (!n) continue;
    const cycle = repo.recoveryCycleAt(date);
    const onRecovery = !!cycle && date < cycle.exit_on;
    if (onRecovery) out.recovery.push(date);
    if (read.kind !== "train" && !onRecovery) out.easy.push(date);
    at(date, "14");
    const prepared = prepareDailySessionUseCase({ date });
    const items = prepared.items ?? prepared.composition?.items ?? prepared.daily_session?.items ?? [];
    let minute = 0;
    for (const item of items) {
      const lift = LIFTS[item.exercise];
      if (!lift || !(item.target_weight > 0)) continue;
      const reps = Math.floor(30 * ((lift[3] * able(week)) / item.target_weight - 1)) - 1;
      for (let s = 0; s < item.sets; s++) {
        mock.timers.setTime(Date.parse(`${date}T14:00:00Z`) + ++minute * 120_000);
        repo.logSetByName({
          exercise: item.exercise,
          weight: item.target_weight,
          reps: Math.max(1, Math.min(reps, item.rep_high ?? 10)),
          rir: Math.max(0, Math.min(4, reps + 1 - Math.min(reps, item.rep_high ?? 10))),
          date,
          day_number: n,
        });
      }
      seen[item.exercise].push([
        week,
        item.target_weight,
        Math.min(reps, item.rep_high ?? 10),
        onRecovery || read.kind !== "train",
      ]);
    }
    if (prepared.session?.id) repo.finishSession(prepared.session.id);
    if (!off) trained = n;
    const state = getProgramState(date);
    out.phases.push([date, state.mesocycle.phase, state.mesocycle.deload_question ?? ""]);
    out.statuses.push(...state.lifts.filter((l) => l.status === "regressing").map((l) => [date, l.exercise]));
  }
  out.plan = repo.getPlan().flatMap((d) => d.items);
  if (process.env.SHOW) {
    for (const [name, rows] of Object.entries(seen))
      console.log("SIM", mode, answer, name, rows.map(([, l, r]) => `${l}/${r}`).join(" "));
    console.log(
      "SIM asks",
      mode,
      answer,
      JSON.stringify(out.asks),
      "easy",
      out.easy.length,
      JSON.stringify(out.easy.slice(0, 40))
    );
    console.log("SIM regress", JSON.stringify(out.statuses.slice(0, 12)), out.statuses.length);
  }
  return out;
}

// The loads on the days nothing was asked to be lighter.
export const fullDays = (rows) => rows.filter((row) => !row[3]).map((row) => row[1]);
// How many full days in a row a lift sat under the best it had already worked at.
export function longestSlide(rows) {
  let best = 0;
  let run = 0;
  let longest = 0;
  for (const load of fullDays(rows)) {
    best = Math.max(best, load);
    run = load < best * 0.97 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return longest;
}

/** `weeks` of doing what is offered, and what has to be true of them at any length. */
export function keepsTheirStrength(mode, answer, weeks) {
  const run = halfAYear({ mode, answer, weeks });
  for (const [name, rows] of Object.entries(run.seen)) {
    assert.ok(longestSlide(rows) <= 1, `${name}: ${rows.map((r) => r[1])}`);
    const loads = fullDays(rows);
    assert.ok(Math.max(...loads.slice(-6)) > loads[0], `${name} ends above where it began: ${loads}`);
  }
  // The first full day after an applied recovery week is back at the load before it.
  for (const [name, rows] of mode === "off" ? [] : Object.entries(run.seen))
    for (let i = 1; i < rows.length; i++) {
      if (rows[i][3] || !rows[i - 1][3]) continue;
      const before = Math.max(...fullDays(rows.slice(0, i)).slice(-3));
      assert.ok(rows[i][1] >= before * 0.94, `${name} week ${rows[i][0]}: ${rows.map((row) => row[1])}`);
    }
  if (mode === "review_everything" && answer !== "yes") {
    assert.deepEqual(run.easy, [], "an open or refused question eases no day");
    assert.ok(run.asks.length >= 1 && run.asks.length <= 4, JSON.stringify(run.asks));
    for (let i = 1; i < run.asks.length; i++)
      assert.ok(run.asks[i][0] >= addDaysISO(run.asks[i - 1][0], 42), "only six fresh loaded weeks ask again");
  }
  // Nobody can be asked: the easier week still comes by itself, one in six.
  if (mode === "off") {
    const easy = new Set(run.easy.map((date) => Math.floor((Date.parse(date) - Date.parse(START)) / 6048e5)));
    assert.ok(easy.size >= Math.floor((weeks - 2) / 6) - 1 && easy.size <= Math.ceil(weeks / 6), [...easy].join());
  }
}

/** Stronger for eight weeks, then losing 3% a week on full days: that is still a decline. */
export function declineIsSeen(mode) {
  const run = halfAYear({
    mode,
    weeks: 15,
    able: (week) => (week <= 8 ? 1 + week * 0.006 : 1.048 - (week - 8) * 0.03),
  });
  const lifts = new Set(run.statuses.filter(([date]) => date >= addDaysISO(START, 56)).map(([, name]) => name));
  if (process.env.SHOW) console.log("SIM decline", mode, [...lifts].join(), JSON.stringify(run.statuses.slice(0, 5)));
  assert.ok(lifts.size >= 4, [...lifts].join());
  for (const [name, rows] of Object.entries(run.seen)) {
    const loads = fullDays(rows);
    assert.ok(loads.at(-1) < Math.max(...loads) * 0.93, `${name} follows them down: ${loads}`);
  }
}
