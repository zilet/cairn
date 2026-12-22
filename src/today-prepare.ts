// Today, prepared: the reads a Today open is made of, run ahead of it.
//
// A save, a sync or a restart leaves the open that follows with work to do over again. This
// does that work soon afterwards, off the request path, so the open finds the parts
// remembered (src/repo/request-memo.ts) and only has to put them together. It prepares the
// PARTS and never an answer:
//   • nothing here is served. A part is handed to an open only by the request memo, under the
//     same proof of currency as one a request computed, so nothing prepared can be stale;
//   • only plain reads run, so no agent is asked for anything. What an OPEN does (stamp Today
//     as seen, record the suggestion, drain the backlog, re-arm the Brief's sentence) happens
//     when somebody opens it.
//
// Node answers every request on this one thread, so the round is cut into steps with a turn of
// the event loop between them: a request waits for one step at most. A step whose part still
// holds costs next to nothing, and a new save starts the round again.
//
// It runs only when told to: after a request that may have written, after a sync or the
// Brief's own refresh, and once at boot. Nothing here ticks, and with nothing written since
// the last round it does nothing.
import { openBrainSnapshot } from "./brain/snapshot.js";
import { log } from "./log.js";
import { addDaysISO } from "./lib/dates.js";
import { cardiovascularRiskRead } from "./repo/risk.js";
import { coachContextInSteps, coachingFocusInSteps, getCoachingFocus, getRecoverySummary, programAdjustments } from "./repo.js";
import { currentEnergyDeficiencyRead } from "./repo/energy-deficiency-snapshot.js";
import { currentUnderfuelingRead } from "./repo/underfueling-snapshot.js";
import { decideDailySession } from "./repo/daily-decision.js";
import { dayRead, getPlanWithPurpose } from "./repo/day-read.js";
import { foodCareFacts } from "./repo/food-care.js";
import { getMarkerHistory } from "./repo/health.js";
import { getPlan } from "./repo/plan.js";
import { getProgramState } from "./repo/program-state.js";
import { harmEvidenceOnDay } from "./repo/brain/read-adherence.js";
import { healthFocus } from "./repo/health-focus.js";
import { hrModelForCoach } from "./repo/hr-model.js";
import { planDayProgression } from "./repo/progression.js";
import { recordedClientTimeZone } from "./repo/client-tz.js";
import { responseFreshnessKey } from "./repo/response-freshness.js";
import { localDateISO } from "./repo/shared.js";
import { todayAgenda } from "./repo/today-agenda.js";
import { weeklyRunPlan } from "./repo/run-progression.js";
import { whatWorksForYou } from "./repo/reaction-model.js";
import { wholePersonTrajectory } from "./repo/whole-person-trajectory.js";
import { runWithTimeZone } from "./tz.js";

/** Days of harm evidence the fuel and capacity reads look back over, a week to a step. */
const HARM_WEEKS = 8;

/** The parts, smallest dependencies first: what a later one needs, an earlier one has read. */
function todayParts(date: string): Array<() => unknown> {
  const harm = Array.from({ length: HARM_WEEKS }, (_, week) => () => {
    for (let day = 0; day < 7; day++) harmEvidenceOnDay(addDaysISO(date, -(week * 7 + day)) ?? date);
  });
  const planDays = getPlan().map((day) => () => planDayProgression(Number(day.day_number), { readDate: date }));
  return [
    () => getRecoverySummary(14),
    () => hrModelForCoach(date),
    () => getMarkerHistory(),
    () => foodCareFacts(date),
    ...harm,
    () => getProgramState(date),
    () => whatWorksForYou(),
    () => wholePersonTrajectory(),
    () => currentUnderfuelingRead(date),
    () => currentEnergyDeficiencyRead(date),
    () => weeklyRunPlan(date),
    () => dayRead(date),
    ...planDays,
    () => decideDailySession(date),
    () => getPlanWithPurpose(date),
    () => healthFocus(),
    () => cardiovascularRiskRead(),
    () => programAdjustments(),
    () => todayAgenda(date, { markIntroduced: false }),
    () => getCoachingFocus(),
  ];
}

export interface TodayPreparation {
  /** Build the whole coach context too: what the next prompt, not the next open, asks for. */
  context?: boolean;
}

const AFTER_MS = 300;
/** Something keeps being written while the round runs: leave it to the write that ends it. */
const RESTARTS_MAX = 3;

let timer: ReturnType<typeof setTimeout> | null = null;
let wantsContext = false;
/** Bumped by every new request for a round: a running one sees it and stops. */
let round = 0;
/** The freshness key the last finished round was made under. */
let prepared: string | null = null;

/** Prepare Today shortly. A burst of saves asks many times and gets one round. */
export function prepareTodaySoon(opts: TodayPreparation = {}): void {
  if (opts.context) wantsContext = true;
  round++;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    prepareToday().catch((error) => log.debug("[today] preparation stopped", { error }));
  }, AFTER_MS);
  timer.unref?.();
}

/** As many steps as the coach context has at most; the ones past its end do nothing. */
const CONTEXT_STEPS = 24;
const inSteps = (steps: Iterator<unknown>): Array<() => unknown> =>
  Array.from({ length: CONTEXT_STEPS }, () => () => steps.next());

/** The next turn of the event loop: whatever request is waiting is answered first. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** One round, now. `onStep` hears how long each step held the thread, in ms (measuring). */
export async function prepareToday(onStep?: (ms: number) => void): Promise<void> {
  const mine = round;
  const zone = recordedClientTimeZone();
  // Each attempt's steps share one scope, so its signals are read once; a write between two of
  // them makes that scope old, and the round begins again in a new one.
  for (let attempt = 0; attempt <= RESTARTS_MAX; attempt++) {
    const scope = openBrainSnapshot();
    const step = <T>(run: () => T): T | undefined => {
      const started = performance.now();
      try {
        return runWithTimeZone(zone, () => scope(run));
      } catch (error) {
        log.debug("[today] a part could not be prepared", { error }); // the open reads it itself
        return undefined;
      } finally {
        onStep?.(performance.now() - started);
      }
    };
    const now = () => runWithTimeZone(zone, () => scope(responseFreshnessKey));
    const key = now();
    if (key === null) return;
    let current = true;
    if (key !== prepared) {
      const parts = step(() => todayParts(localDateISO())) ?? [];
      // Nothing is remembered yet after a restart, and the conductor asks for a little of
      // everything: bring its signals in one at a time before it is read whole.
      if (prepared === null) parts.splice(-1, 0, ...inSteps(coachingFocusInSteps()));
      for (const part of parts) {
        step(part);
        await turn();
        if (mine !== round) return; // a new save asked for a round of its own
        current = now() === key;
        if (!current) break;
      }
      if (!current) continue;
      prepared = key;
    }
    if (wantsContext) {
      wantsContext = false;
      const steps = coachContextInSteps();
      while (step(() => steps.next())?.done === false) await turn();
    }
    return;
  }
}

/** Forget a round that was asked for, and what was prepared (tests, shutdown). */
export function resetTodayPreparation(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  wantsContext = false;
  prepared = null;
  round++;
}
