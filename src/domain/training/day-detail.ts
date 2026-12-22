// THE DAY DETAIL — one calendar day of the training week, rich enough to open.
//
// Horizon's tap-a-day view and Today's "what's ahead" strip ask one question of a day:
// what is it for, what is in it, and where should the athlete pay attention. The
// answer is composed here from the reads that already own each fact — nothing is
// re-derived:
//   - the calendar: planWeek, the plan strip's own week. The week holding today is read
//     AS OF today and a later week as of its own Monday (lookAheadWeekAsOf, the rule
//     the look-ahead and the day record already share), so a tapped day opens on the
//     words its row showed. A past week is read as of its Sunday, its runs all closed.
//   - the lift: the plan day's own items in plan order; the load for a day still ahead
//     is the progression engine's next prescription (planDayProgression), a day already
//     lived keeps the plan's stored target, and a guess is never shown as a load. The
//     anchor is the day's first primary-tier compound (the weekly dose ledger's read).
//   - the run: the rolling agenda's intent dated on the day (planWeek's own matcher)
//     and the weekly run plan's prescription of that kind for the structure (warm-up,
//     the work, cool-down — the engine's own reps and distances), the athlete's zones
//     (runZones) and, with a dated race, the race build's pace bands.
//   - where to look: the training-symptom watches the day's movements load, the
//     movement's constraint note, a best set in the last seven days, the progression's
//     step on the anchor; and a heavy-leg day beside a quality or long run.
//   - why the day: the race build's rung for the week and the block's phase as the week
//     actually runs it (block-phase.ts).
//   - what was done: the day record (the session log and the activity feed).
//
// Changes nothing. Words, prescriptions and distances; no score, no gate. Every
// sentence that would repeat day after day rotates through pickDayVariant. Every
// distance and load a sentence here SAYS is in the athlete's units (athleteUnits()),
// through the one server formatter (display-words.ts); the numbers travel in km / lb
// with a miles twin, so the client never restates a sentence. The week's name is the
// one stage word (week-stage.ts).
import type {
  DayDetail,
  DayDetailDone,
  DayDetailExercise,
  DayDetailLift,
  DayDetailLoad,
  DayDetailNeighbour,
  DayDetailRun,
  DayDetailRunDone,
  DayDetailRunSegment,
  DayDetailStack,
  DayDetailStatedQuality,
  DayDetailStatus,
  DayDetailWatch,
  DayDetailWeek,
  DayDetailZoneKey,
} from "../../contracts/day-detail.js";
import { crossTrainingDayOn, crossDayName } from "../../repo/cross-training-day.js";
import { runIfYouWant } from "../../repo/day-read-prose.js";
import { sleepWords } from "./standing/words.js";
import { addDaysISO, mondayOf } from "../../lib/dates.js";
import { type DayCard, composedDayCard, recoveryDayCard } from "./day-card.js";
import { getActiveDailySession } from "../../repo/adaptive-session.js";
import { round1 } from "../../lib/numbers.js";
import { raceEffortRunLabel } from "../../repo/race-recovery.js";
import { activeBlockContext } from "../../repo/program-blocks.js";
import { resolvedBlockPhase } from "../../repo/block-phase.js";
import { pickDayVariant } from "../../repo/brain/day-read-rules.js";
import { flexibleTrainingAgenda, type FlexibleRunIntent } from "../../repo/flexible-training-agenda.js";
import { activeContextEffect, contextEventReadsAsLabDraw } from "../../repo/context-effect.js";
import { listContextEvents } from "../../repo/health.js";
import { getHrModel } from "../../repo/hr-model.js";
import { getPlan } from "../../repo/plan.js";
import { isoDow, WEEKDAY_NAMES } from "../../repo/profile.js";
import { planDayProgression, type Prescription } from "../../repo/progression.js";
import { planDayAdaptations } from "../../repo/plan-adaptations.js";
import { planDayDisplayName } from "../../repo/plan-day-name.js";
import { legTrimFocus, type LegTrim } from "../../repo/plan-day-focus.js";
import { planDayLegTrimOn } from "../../repo/plan-day-trim.js";
import { raceTrimForPlanDay } from "../../repo/race-taper-card.js";
import { paceKeyForQuality, raceBuild, raceCountdown as raceCountdownOn, type PaceBand, type RaceBuild } from "../../repo/race-build.js";
import { RUN_KIND_LABELS } from "../../repo/run-edit.js";
import { activeRecoveryWeek } from "../../repo/recovery-week.js";
import { runZones, weeklyRunPlan, type RunPlanPrescription, type RunZones } from "../../repo/run-progression.js";
import { weekWins } from "../../repo/sessions.js";
import { athleteUnits } from "../../repo/settings.js";
import {
  distanceValue,
  distanceWords,
  loadChangeWords,
  loadWords,
  type WeightUnit,
} from "../../repo/display-words.js";
import { asLivedStage, rungStage } from "../../repo/week-stage.js";
import { STAGE_PHRASE, stageKeyOfBlockPhase } from "../../repo/stage-words.js";
import { localDateISO } from "../../repo/shared.js";
import { planDayStrengthGroups } from "../../repo/training-read.js";
import { trainingSymptomsForMovements } from "../../repo/training-symptoms.js";
import { awayTitleOn, dayRecord, dayRecordDate } from "../today/day-record.js";
import { dayChangesOn } from "./day-changes.js";
import { isPrepPlanItem, PLAN_ITEM_EFFECT_TIER, planItemEffectTier } from "./plan-item-order.js";
import { lookAheadWeekAsOf } from "./plan-look-ahead.js";
import { planWeek, type PlanWeek, type PlanWeekDay } from "./plan-week.js";

export type { DayDetail } from "../../contracts/day-detail.js";

/** A valid YYYY-MM-DD, or null (the route answers 400 on null). */
export const dayDetailDate = dayRecordDate;

/** The most attention notes a day carries; past that they stop being read. */
const MAX_WATCH = 5;

function safe<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

function text(value: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

function num(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function positiveKm(value: unknown): number | null {
  const n = num(value);
  return n != null && n > 0 ? round1(n) : null;
}

function miOf(km: number | null): number | null {
  return km == null ? null : distanceValue(km, "mi");
}

type RunUnits = "km" | "mi";

function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

function lower(s: string): string {
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}

function shortWeekday(date: string): string {
  return (WEEKDAY_NAMES[isoDow(date)] ?? "").slice(0, 3);
}

function longWeekday(date: string): string {
  return WEEKDAY_NAMES[isoDow(date)] ?? date;
}

function listWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * The as-of day a calendar day's week is read from. The week holding today reads as of
 * today and a later week as of its Monday (lookAheadWeekAsOf — the look-ahead's and the
 * day record's rule); a week already over reads as of its Sunday, every run closed.
 */
export function dayDetailWeekAsOf(date: string, today: string): string {
  const monday = mondayOf(date);
  if (monday < mondayOf(today)) return addDaysISO(monday, 6) ?? date;
  return lookAheadWeekAsOf(date, today);
}

/** The last day a detail is read for: the end of next week. Past it, nothing is forecast. */
export function dayDetailHorizon(today: string): string {
  return addDaysISO(mondayOf(today), 13) ?? today;
}

// ---------------------------------------------------------------------------
// Reading the calendar
// ---------------------------------------------------------------------------

type DayContext = {
  today: string;
  weeks: Map<string, PlanWeek | null>;
  heavyLower: Set<number>;
};

function weekFor(ctx: DayContext, date: string): PlanWeek | null {
  const asOf = dayDetailWeekAsOf(date, ctx.today);
  if (!ctx.weeks.has(asOf))
    ctx.weeks.set(
      asOf,
      safe(() => planWeek(asOf), null)
    );
  return ctx.weeks.get(asOf) ?? null;
}

function cellFor(ctx: DayContext, date: string): PlanWeekDay | null {
  return weekFor(ctx, date)?.days.find((d) => d.date === date) ?? null;
}

/** The strength plan day on a cell, or null (a run cell, a rest cell, an unplaced session). */
function strengthOf(cell: PlanWeekDay | null): NonNullable<PlanWeekDay["plan_day"]> | null {
  const plan = cell?.plan_day;
  return plan && plan.role === "strength" && plan.day_type !== "rest" ? plan : null;
}

/** A cell's run as the day's own: never a covered run that landed elsewhere, never a rested one. */
function ownRun(cell: PlanWeekDay | null): NonNullable<PlanWeekDay["run"]> | null {
  const run = cell?.run;
  if (!run || !cell?.date) return null;
  if (run.status === "completed" && run.completion_date && run.completion_date !== cell.date) return null;
  if (run.rested) return null;
  return run;
}

function keyRunKind(cell: PlanWeekDay | null): "quality" | "long" | null {
  const run = ownRun(cell);
  return run?.kind === "quality" || run?.kind === "long" ? run.kind : null;
}

// ---------------------------------------------------------------------------
// The lift
// ---------------------------------------------------------------------------

type PlanItem = Record<string, any>;

function planItemsFor(dayNumber: number): PlanItem[] {
  const day = safe(() => (getPlan() as any[]).find((d) => Number(d?.day_number) === dayNumber), null);
  return Array.isArray(day?.items) ? (day.items as PlanItem[]).filter((i) => i && i.kind !== "cardio") : [];
}

function isDrill(item: PlanItem): boolean {
  return String(item?.mode ?? "") === "mobility" || isPrepPlanItem(item);
}

/** The day's anchor: its first primary-tier compound (the weekly dose ledger's read). */
function anchorIndex(items: PlanItem[]): number {
  return items.findIndex((item) => !isDrill(item) && planItemEffectTier(item) === PLAN_ITEM_EFFECT_TIER.primary);
}

/** The engine's change words when they speak the athlete's unit, else the step rebuilt from its numbers. */
function changeWords(p: Prescription, units: WeightUnit): string | null {
  const delta = text(p.delta_text) || null;
  if (!delta || units === "lb" || !/\blb\b/.test(delta)) return delta;
  return loadChangeWords(num(p.current?.weight), num(p.suggested?.weight), units);
}

function prescriptionText(
  mode: DayDetailExercise["mode"],
  sets: number | null,
  repLow: number | null,
  repHigh: number | null,
  seconds: number | null
): string {
  const s = sets != null && sets > 0 ? `${sets} × ` : "";
  if (mode === "timed" || (seconds != null && repLow == null && repHigh == null)) {
    return seconds != null ? `${s}${seconds} s` : sets != null ? `${sets} sets` : "";
  }
  if (repLow != null && repHigh != null && repHigh !== repLow) return `${s}${repLow}–${repHigh}`;
  const reps = repLow ?? repHigh;
  if (reps != null) return `${s}${reps}`;
  return sets != null ? `${sets} sets` : "";
}

/**
 * The load a slot carries. A day still ahead reads the progression engine's next
 * prescription; a guess borrowed from a related lift (`starting_idea`) is never shown
 * as a load. A day already lived (or no progression row) keeps the plan's target.
 */
function loadOf(
  item: PlanItem,
  p: Prescription | undefined,
  mode: DayDetailExercise["mode"],
  units: WeightUnit
): DayDetailLoad | null {
  if (mode === "mobility") return null;
  if (p && !p.starting_idea && p.suggested && "weight" in p.suggested && p.suggested.weight !== undefined) {
    const weight = num(p.suggested.weight);
    // A timed hold with no load is a hold, not a "bodyweight" load to print.
    if (weight == null && mode === "timed") return null;
    return {
      weight,
      text: loadWords(weight, units),
      source: "progression",
      change: changeWords(p, units),
      action: p.action ?? null,
    };
  }
  const planned = num(item.target_weight);
  if (planned == null) return null;
  return { weight: planned, text: loadWords(planned, units), source: "plan", change: null, action: null };
}

// A stored note that names a deload or a back-off ("Deload: backed off to 2 sets of 6–8
// reps…", "lighter this week") — words written for the prescription of the day they
// were written on.
const BACK_OFF_NOTE = /\b(?:de-?load(?:ed|ing)?|back(?:ed|ing|s)?[\s-]+off|eas(?:e|ed|ing)\s+back|lighter)\b/i;

/**
 * The plan item's note as the day can carry it. The note is stored text from whenever
 * the slot was last written; the prescription is the progression engine's read for
 * THIS day. A note that names a deload or back-off is shown only while the engine's
 * current action is a deload — beside a hold or a step it describes a prescription the
 * day no longer carries, so it gives way (to the movement's constraint note, else
 * nothing; the progression's own words are in "Worth watching"). A day already lived,
 * or a slot with no progression read, keeps its note: there is no current prescription
 * to contradict it. Stored plan data is never touched.
 */
function currentNote(item: PlanItem, p: Prescription | undefined, weekDeload: boolean): string | null {
  const note = text(item.note);
  // Stale beside a prescription that no longer deloads — and, whatever the day, in a
  // week that resolves as no deload at all (block-phase.ts; no recovery week running):
  // a lived day of an ordinary week never reads "Deload: …" off a note from another one.
  const engineMovedOn = !!p && !p.starting_idea && p.action !== "deload";
  const weekMovedOn = !weekDeload && p?.action !== "deload";
  const stale = !!note && BACK_OFF_NOTE.test(note) && (engineMovedOn || weekMovedOn);
  return (stale ? "" : note) || text(item.constraint_note) || null;
}

function exerciseOf(
  item: PlanItem,
  p: Prescription | undefined,
  anchor: boolean,
  units: WeightUnit,
  weekDeload: boolean
): DayDetailExercise {
  const mode: DayDetailExercise["mode"] = isDrill(item)
    ? "mobility"
    : String(item.mode ?? "") === "timed" || (num(item.target_seconds) != null && num(item.rep_low) == null)
      ? "timed"
      : "reps";
  const s = p?.suggested;
  const sets = num(s?.sets) ?? num(item.sets);
  const repLow = mode === "timed" ? null : (num(s?.rep_low) ?? num(item.rep_low));
  const repHigh = mode === "timed" ? null : (num(s?.rep_high) ?? num(item.rep_high));
  const seconds = mode === "reps" ? null : (num(s?.seconds) ?? num(item.target_seconds));
  return {
    name: text(item.exercise),
    muscle_group: text(item.muscle_group) || null,
    mode,
    sets,
    rep_low: repLow,
    rep_high: repHigh,
    target_seconds: seconds,
    prescription: prescriptionText(mode, sets, repLow, repHigh, seconds),
    load: loadOf(item, p, mode, units),
    anchor,
    note: currentNote(item, p, weekDeload),
  };
}

const LIFT_INTENT_LEAD: readonly ((anchor: string, rest: string) => string)[] = [
  (anchor, rest) => `${anchor} leads${rest ? `, then ${rest}` : ""}.`,
  (anchor, rest) => `Built around ${anchor}${rest ? `, with ${rest} after it` : ""}.`,
  (anchor, rest) => `${anchor} first, while you are freshest${rest ? `; ${rest} follow` : ""}.`,
];

function liftIntent(date: string, exercises: DayDetailExercise[], anchor: DayDetailExercise | null): string {
  const work = exercises.filter((e) => e.mode !== "mobility");
  if (!work.length) return "Mobility and prep work only.";
  const lead = anchor ?? work[0];
  const leadWords = `${lead.name} (${[
    lead.prescription,
    lead.load && lead.load.weight != null ? `at ${lead.load.text}` : "",
  ]
    .filter(Boolean)
    .join(" ")})`;
  const others = work.filter((e) => e !== lead).map((e) => e.name);
  const named = others.slice(0, 2);
  const more = others.length - named.length;
  const rest = named.length ? `${listWords(named)}${more > 0 ? ` and ${more} more` : ""}` : "";
  return pickDayVariant(LIFT_INTENT_LEAD, date, "day-detail:lift-intent")(leadWords, rest);
}

const POINT_OVERLOAD: readonly ((anchor: string, step: string) => string)[] = [
  (anchor, step) => `Take ${anchor} up a step (${step}) and keep the rest of the day where it is.`,
  (anchor, step) => `The step is on ${anchor} (${step}); everything else holds its numbers.`,
  (anchor, step) => `${anchor} moves on (${step}) — earn it with clean reps, the rest stays steady.`,
];
const POINT_HOLD: readonly ((anchor: string, load: string) => string)[] = [
  (anchor, load) => `Own ${anchor}${load ? ` at ${load}` : ""} — clean, repeatable reps before the next step.`,
  (anchor, load) => `${anchor} holds${load ? ` at ${load}` : ""}: make the reps look the same from first set to last.`,
  (anchor, load) =>
    `Consolidate ${anchor}${load ? ` at ${load}` : ""}; the next step comes once these sets feel settled.`,
];
const POINT_DELOAD: readonly ((anchor: string) => string)[] = [
  (anchor) => `A lighter ${anchor} on purpose — let the last weeks of work settle in.`,
  (anchor) => `${anchor} eases back this time, so the next build starts fresh.`,
];
const POINT_PHASE: Record<string, readonly string[]> = {
  accumulation: [
    "Volume is the job this block: quality sets, a rep or two in the tank.",
    "This block builds work capacity — steady sets, nothing ground out.",
  ],
  intensification: [
    "The block is sharpening: heavier, fewer, every rep crisp.",
    "Intensity is the job this block — fewer reps, more intent behind each.",
  ],
  deload: [
    "A lighter week by design: move well and leave fresher than you came.",
    "The block's easy week — lighter loads, same movements, no grinding.",
  ],
  realization: [
    "The block's top end: show what the weeks built, then stop.",
    "Realization week — a few heavy, clean sets that show the work.",
  ],
};
// A taper / race-week day whose legs the race build trims: the point is the race week's,
// never the lifting block's ("Volume is the job this block" on a taper Friday read as the
// opposite of what the card does, 2026-10-20).
const POINT_RACE_WEEK: Partial<Record<LegTrim, readonly string[]>> = {
  race_taper_legs: [
    "Taper week: lighter legs and crisp reps, so they arrive at the race fresh.",
    "The taper leads this week — smooth sets, a lighter leg dose, nothing ground out.",
  ],
  race_week_legs: [
    "Race week: the heavy leg work sits out — move well and keep the legs fresh.",
    "Race week is about staying sharp, not adding work: easy on the legs, clean reps.",
  ],
  post_race_recovery: [
    "Recovering from the race: the same lifts, fewer sets and easier weights, nothing ground out.",
    "The days after the race keep you moving — a lighter dose, smooth reps, plenty in the tank.",
  ],
};
// Never built around the plan day's focus: that is free text, often a whole sentence,
// and splicing it in front of "work" printed broken lines.
const POINT_PLAIN: readonly string[] = [
  "Steady sets today, form first.",
  "Good reps and nothing ground out: that is the whole job today.",
];

function liftPoint(
  date: string,
  anchor: DayDetailExercise | null,
  p: Prescription | undefined,
  phase: string | null,
  trim: LegTrim | null = null
): string {
  const parts: string[] = [];
  if (anchor && p && !p.starting_idea) {
    const step = anchor.load?.change ?? (text(p.delta_text) || null);
    // The days after a race take no step: the anchor holds, lighter (race-recovery.ts).
    if (p.action === "overload" && step && trim !== "post_race_recovery")
      parts.push(pickDayVariant(POINT_OVERLOAD, date, "day-detail:point:overload")(anchor.name, step));
    else if (p.action === "deload")
      parts.push(pickDayVariant(POINT_DELOAD, date, "day-detail:point:deload")(anchor.name));
    else if (p.action === "hold" || p.action === "overload")
      parts.push(
        pickDayVariant(
          POINT_HOLD,
          date,
          "day-detail:point:hold"
        )(anchor.name, anchor.load && anchor.load.weight != null ? anchor.load.text : "")
      );
  }
  const raceLines = trim ? POINT_RACE_WEEK[trim] : undefined;
  const phaseLines = phase ? POINT_PHASE[phase] : null;
  if (raceLines) parts.push(pickDayVariant(raceLines, date, `day-detail:point:race:${trim}`));
  else if (phaseLines) parts.push(pickDayVariant(phaseLines, date, `day-detail:point:phase:${phase}`));
  if (!parts.length) parts.push(pickDayVariant(POINT_PLAIN, date, "day-detail:point:plain"));
  return parts.join(" ");
}

/** A new best's set in the athlete's weight unit ("84 kg × 8"), else the engine's own label. */
function bestSetWords(pr: { label: string; weight_lb?: number; reps?: number }, units: WeightUnit): string {
  if (pr.weight_lb != null && pr.weight_lb > 0 && pr.reps != null) return `${loadWords(pr.weight_lb, units)} × ${pr.reps}`;
  return text(pr.label).replace(/\s*—\s*new best$/i, "");
}

function liftWatch(
  date: string,
  readOn: string,
  exercises: DayDetailExercise[],
  byName: Map<string, Prescription>,
  constraints: Map<string, string>,
  units: WeightUnit
): DayDetailWatch[] {
  const out: DayDetailWatch[] = [];
  const names = exercises.filter((e) => e.mode !== "mobility").map((e) => e.name);
  // A training-symptom watch the day's movements load — the athlete's own words, never re-diagnosed.
  const symptoms = safe(() => trainingSymptomsForMovements(date, names, { seed_legacy: false }), []);
  for (const s of symptoms) {
    const moves = s.relevant_movements ?? [];
    const area = text(s.area_text);
    if (!area || !moves.length) continue;
    out.push({
      kind: "symptom",
      exercise: moves[0] ?? null,
      text: `${cap(area)} is still on watch — ${listWords(moves.slice(0, 3))} ${moves.length === 1 ? "loads" : "load"} it. Let pain-free range set the depth and the load.`,
    });
  }
  // The movement's own constraint note (the injury note the exercise already carries).
  for (const e of exercises) {
    const note = constraints.get(e.name.toLowerCase());
    if (note) out.push({ kind: "constraint", exercise: e.name, text: `${e.name}: ${note}` });
  }
  // A recovery week eases these lifts: neither last week's best nor a new prescription is its business.
  if (safe(() => activeRecoveryWeek(date), null)) return out;
  // A best set in the last seven days on one of the day's lifts: build on it, don't chase it.
  // Two at most, the anchor's first: a wall of bests stops being something to look at.
  const anchorName = exercises.find((e) => e.anchor)?.name.toLowerCase() ?? null;
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  const prs = safe(
    () => weekWins(readOn).prs,
    [] as { exercise: string; label: string; weight_lb?: number; reps?: number }[]
  )
    .filter((pr) => wanted.has(String(pr.exercise).toLowerCase()))
    .sort(
      (a, b) =>
        Number(String(b.exercise).toLowerCase() === anchorName) -
        Number(String(a.exercise).toLowerCase() === anchorName)
    )
    .slice(0, 2);
  for (const pr of prs) {
    out.push({
      kind: "recent_best",
      exercise: pr.exercise,
      text: `${pr.exercise}: ${bestSetWords(pr, units)} was a new best this past week — build on it rather than chasing it again.`,
    });
  }
  // The progression's own words where a slot changes shape or is new.
  for (const e of exercises) {
    const p = byName.get(e.name.toLowerCase());
    if (!p) continue;
    if (p.untested) {
      out.push({
        kind: "untested",
        exercise: e.name,
        text: `${e.name}'s prescription is new — the first session at it sets the baseline, so stop with a rep or two in hand.`,
      });
    } else if (p.action === "deload" || p.action === "vary" || p.set_step || p.escalated) {
      const why = text(p.why);
      if (why) out.push({ kind: "progression", exercise: e.name, text: `${e.name}: ${why}` });
    }
  }
  return out;
}

/**
 * A plan day's exercises as a day reads them. A day AHEAD reads the progression
 * engine's next prescription; a day already lived keeps the plan's stored target (the
 * progression has already moved on to the next exposure).
 */
function planDayExercisesOf(
  dayNumber: number,
  date: string,
  ahead: boolean,
  phase: string | null,
  units: WeightUnit,
  today = localDateISO()
): { items: PlanItem[]; exercises: DayDetailExercise[]; byName: Map<string, Prescription>; easedLine: string | null } {
  const items = planItemsFor(dayNumber);
  const progression = ahead ? safe(() => planDayProgression(dayNumber, { readDate: date }), [] as Prescription[]) : [];
  const byItem = new Map<number, Prescription>();
  const byName = new Map<string, Prescription>();
  for (const p of progression) {
    if (p.plan_item_id != null) byItem.set(Number(p.plan_item_id), p);
    byName.set(String(p.exercise).toLowerCase(), p);
  }
  const anchorAt = anchorIndex(items);
  // The week resolves as a deload only on the block's own deload week or a running
  // recovery week; every other week's stored back-off note is another week's words.
  const weekDeload = phase === "deload" || !!safe(() => activeRecoveryWeek(date), null);
  const prescriptionOf = (item: PlanItem) => byItem.get(Number(item.id)) ?? byName.get(text(item.exercise).toLowerCase());
  const exercises = items
    .map((item, i) => exerciseOf(item, prescriptionOf(item), i === anchorAt, units, weekDeload))
    .filter((e) => e.name);
  // A taper or race week day AHEAD shows the card that morning will carry: the race
  // build's leg trim, from the stress budget and composition's own clamp
  // (src/repo/race-taper-card.ts) — never the untrimmed prescription. A trimmed lift's
  // progression step is not that day's story, so its engine words step aside.
  const trim = ahead
    ? safe(
        () =>
          raceTrimForPlanDay(date, items, (item: PlanItem) => {
            const s = prescriptionOf(item)?.suggested as any;
            return {
              sets: num(s?.sets) ?? num(item.sets),
              target_weight: s && "weight" in s && s.weight !== undefined ? num(s.weight) : num(item.target_weight),
              target_seconds: num(s?.seconds) ?? num(item.target_seconds),
            };
          }),
        null
      )
    : null;
  for (const e of trim ? exercises : []) {
    const slot = trim?.get(e.name.toLowerCase());
    if (!slot || e.mode === "mobility") continue;
    byName.delete(e.name.toLowerCase());
    e.race_trim = slot.code;
    e.note = slot.note ?? e.note;
    if (slot.excluded) {
      e.sets = 0;
      e.prescription = "Sits out this week";
      e.load = null;
      continue;
    }
    e.sets = slot.sets;
    e.target_seconds = e.mode === "reps" ? null : slot.target_seconds;
    e.prescription = prescriptionText(e.mode, e.sets, e.rep_low, e.rep_high, e.target_seconds);
    if (e.load && slot.target_weight != null)
      e.load = { ...e.load, weight: slot.target_weight, text: loadWords(slot.target_weight, units), change: null };
  }
  const card = ahead && !trim ? cardOf(dayNumber, date, today, items, prescriptionOf) : null;
  if (!card) return { items, exercises, byName, easedLine: null };
  return { items, exercises: cardExercises(card, exercises, byName, units), byName, easedLine: card.eased_line };
}

// The card this day opens as (day-card.ts): today's composition, or a later day of a
// running recovery week under its overlay. Null leaves the plain prescription standing.
function cardOf(
  dayNumber: number,
  date: string,
  today: string,
  items: PlanItem[],
  prescriptionOf: (item: PlanItem) => Prescription | undefined
): DayCard | null {
  if (date === today) {
    const composed = safe(() => composedDayCard(date, dayNumber), null);
    if (composed?.items.length) return composed;
  }
  return safe(
    () =>
      recoveryDayCard(
        date,
        items.map((item) => {
          const s = prescriptionOf(item)?.suggested as any;
          const timed = String(item.mode ?? "") === "timed";
          return {
            ...item,
            exercise: text(item.exercise),
            note: text(item.note) || null,
            sets: num(s?.sets) ?? num(item.sets),
            rep_low: num(s?.rep_low) ?? num(item.rep_low),
            rep_high: num(s?.rep_high) ?? num(item.rep_high),
            target_weight: s && s.weight !== undefined ? num(s.weight) : num(item.target_weight),
            target_seconds: timed ? (num(s?.seconds) ?? num(item.target_seconds)) : null,
          };
        })
      ),
    null
  );
}

// The day's lifts at the card's doses. A lift whose dose the card kept keeps the engine's
// own words about it; one the card changed drops them (`byName`), so a step the day does
// not take is never the day's story. The card's list is the day's list.
function cardExercises(
  card: DayCard,
  planned: DayDetailExercise[],
  byName: Map<string, Prescription>,
  units: WeightUnit
): DayDetailExercise[] {
  return card.items.map((item) => {
    const name = text(item.exercise);
    const key = name.toLowerCase();
    const base =
      planned.find((e) => e.name.toLowerCase() === key) ??
      exerciseOf(item as unknown as PlanItem, undefined, false, units, true);
    const weight = num(item.target_weight);
    const seconds = base.mode === "reps" ? null : (num(item.target_seconds) ?? base.target_seconds);
    const sets = num(item.sets) ?? base.sets;
    const repLow = base.mode === "timed" ? null : (num(item.rep_low) ?? base.rep_low);
    const repHigh = base.mode === "timed" ? null : (num(item.rep_high) ?? base.rep_high);
    const eased = card.eased_line != null;
    const sameLoad = weight == null ? !eased : base.load?.weight === weight;
    if (eased || !sameLoad || seconds !== base.target_seconds) byName.delete(key);
    return {
      ...base,
      sets,
      rep_low: repLow,
      rep_high: repHigh,
      target_seconds: seconds,
      prescription: prescriptionText(base.mode, sets, repLow, repHigh, seconds),
      load: sameLoad
        ? base.load
        : weight == null
          ? null
          : { weight, text: loadWords(weight, units), source: "plan", change: null, action: null },
      note: eased ? (text(item.note) || null) : base.note,
    };
  });
}

/**
 * The exercises of a plan day still ahead with no date to place it on (the Program
 * look-ahead's `order` mode, before any lifting weekday is known): the next
 * prescription as of `date`, each in the athlete's units.
 */
export function planDayExercisesAhead(dayNumber: number, date: string): DayDetailExercise[] {
  const phase = safe(() => resolvedBlockPhase(date), null);
  return planDayExercisesOf(dayNumber, date, true, phase, athleteUnits().weight).exercises;
}

/**
 * A session the athlete CHOSE for the date — one they (or an AI app over MCP) wrote, or
 * a suggestion they accepted — before any set is logged. It owns the day exactly as it
 * owns today's strength line (src/repo/today-strength-line.ts ChosenSession): a
 * Saturday the calendar calls rest reads the session they planned, never "Nothing is
 * planned". Once work is logged, the log's own record (done.session) takes over.
 */
type ChosenDaySession = {
  title: string;
  focus: string | null;
  why: string | null;
  items: PlanItem[];
  /** The plan day the session was filed on, by number (null when off the plan). */
  day_number: number | null;
};

function chosenSessionOn(date: string): ChosenDaySession | null {
  const row = safe(() => getActiveDailySession(date) as any, null);
  const source = text(row?.source);
  if (!row || (source !== "athlete_override" && source !== "agent_suggest")) return null;
  const items = (Array.isArray(row.items) ? row.items : [])
    .filter((it: any) => text(it?.kind) !== "cardio" && text(it?.exercise))
    .map(
      (it: any) =>
        ({
          exercise: text(it.exercise),
          sets: num(it.sets),
          rep_low: num(it.rep_low),
          rep_high: num(it.rep_high),
          target_weight: num(it.target_weight),
          target_seconds: num(it.target_seconds),
          mode: text(it.mode) || "reps",
          note: text(it.note) || null,
          muscle_group: text(it.muscle_group) || null,
        }) as unknown as PlanItem
    );
  // The line's own naming rule: a typed title prints as typed; a suggestion's reads
  // through the display rule, which drops a week-count claim ("the week's one pull day").
  const stored = text(row.title);
  const title = source === "agent_suggest" ? planDayDisplayName(stored) : stored;
  if (!title || !items.length) return null;
  return {
    title,
    focus: text(row.focus) || null,
    why: text(row.why) || null,
    items,
    day_number:
      row.plan_day_id == null
        ? null
        : (safe(() => (getPlan() as any[]).find((d) => Number(d?.id) === Number(row.plan_day_id))?.day_number, null) ??
          null),
  };
}

function buildLift(
  date: string,
  status: DayDetailStatus,
  cell: PlanWeekDay | null,
  ctx: DayContext,
  done: DayDetailDone | null,
  phase: string | null,
  todayLine: PlanWeek["strength_line"] | null,
  units: WeightUnit,
  chosen: ChosenDaySession | null = null
): { lift: DayDetailLift; watch: DayDetailWatch[] } | null {
  const plan = strengthOf(cell);
  const session = done?.session ?? null;
  // The athlete's chosen session, not yet started: its own card, its own words.
  if (!session && chosen) return { lift: chosenLift(date, ctx, chosen, todayLine, units), watch: [] };
  // A logged day names what was done (src/repo/session-day.ts), the same words the
  // headline's "<title> — done." and the strip say.
  const title = text(session?.title) || text(plan?.name);
  if (!title) return null;

  const ahead = status === "today" || status === "upcoming";
  const { items, exercises, byName, easedLine } = plan
    ? planDayExercisesOf(plan.day_number, date, ahead, phase, units, ctx.today)
    : { items: [] as PlanItem[], exercises: [] as DayDetailExercise[], byName: new Map<string, Prescription>(), easedLine: null };
  const anchor = exercises.find((e) => e.anchor) ?? null;
  const anchorP = anchor ? byName.get(anchor.name.toLowerCase()) : undefined;
  const totalSets = exercises.filter((e) => e.mode !== "mobility").reduce((n, e) => n + (e.sets ?? 0), 0);

  const isToday = date === ctx.today;
  const suggestion =
    isToday && cell?.suggestion
      ? { kind: cell.suggestion.kind, label: cell.suggestion.label, caveat: cell.suggestion.caveat }
      : null;

  // The race build's leg trim — READ through the one read every dated plan-day surface
  // asks (planDayLegTrimOn: today's envelope first, the key-run eve included, then the
  // calendar's taper / race-week trim), so this page and the week strip never disagree.
  const trim = plan && ahead ? planDayLegTrimOn(date, plan.day_number, { today: ctx.today, planItems: items }) : null;
  const lift: DayDetailLift = {
    day_number: plan?.day_number ?? null,
    title,
    // The focus follows the trim: a taper / race-week / key-run-eve day says so beside
    // its stored focus ("… Lighter on the legs — taper week."), never a new title.
    focus: legTrimFocus(text(plan?.focus) || null, trim, date),
    trim,
    intent: plan ? liftIntent(date, exercises, anchor) : "A session off the plan — what was lifted is below.",
    point: plan ? (easedLine ?? liftPoint(date, anchor, anchorP, phase, trim)) : "The log is the record of this one.",
    anchor: anchor?.name ?? null,
    exercises,
    ...(easedLine ? { eased_line: easedLine } : {}),
    total_sets: totalSets,
    heavy_lower: plan ? heavyLegsOn(ctx, plan.day_number, date) : false,
    today_line: isToday ? text(todayLine?.text) || null : null,
    suggestion,
  };
  const constraints = new Map<string, string>();
  for (const item of items) {
    const note = text(item.constraint_note);
    if (note && text(item.exercise)) constraints.set(text(item.exercise).toLowerCase(), note);
  }
  // Attention belongs to a day still to come; a lived day's record speaks for itself.
  const watch =
    plan && (status === "today" || status === "upcoming")
      ? liftWatch(date, date <= ctx.today ? date : ctx.today, exercises, byName, constraints, units)
      : [];
  return { lift, watch };
}

function chosenLift(
  date: string,
  ctx: DayContext,
  chosen: ChosenDaySession,
  todayLine: PlanWeek["strength_line"] | null,
  units: WeightUnit
): DayDetailLift {
  const anchorAt = anchorIndex(chosen.items);
  const exercises = chosen.items
    .map((item, i) => exerciseOf(item, undefined, i === anchorAt, units, false))
    .filter((e) => e.name);
  const anchor = exercises.find((e) => e.anchor) ?? null;
  return {
    // The plan day this session was filed on — never the calendar cell's day it replaced.
    day_number: chosen.day_number,
    title: chosen.title,
    focus: chosen.focus,
    trim: null,
    intent: liftIntent(date, exercises, anchor),
    point: chosen.why || "The session you chose for today.",
    anchor: anchor?.name ?? null,
    exercises,
    total_sets: exercises.filter((e) => e.mode !== "mobility").reduce((n, e) => n + (e.sets ?? 0), 0),
    heavy_lower: false,
    today_line: date === ctx.today ? text(todayLine?.text) || null : null,
    suggestion: null,
  };
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

type QualityType = "tempo" | "threshold" | "vo2" | "hills";

function qualityTypeOf(label: string): QualityType | null {
  if (/hill/i.test(label)) return "hills";
  const key = paceKeyForQuality(label);
  if (key === "threshold") return "threshold";
  if (key === "vo2") return "vo2";
  if (key === "tempo") return "tempo";
  return null;
}

const QUALITY_ZONE: Record<QualityType, DayDetailZoneKey> = { tempo: "Z3", threshold: "Z4", vo2: "Z5", hills: "Z4" };
const QUALITY_MAIN_LABEL: Record<QualityType, string> = {
  tempo: "Tempo",
  threshold: "Threshold",
  vo2: "VO2 intervals",
  hills: "Hill repeats",
};
const QUALITY_EFFORT_WORD: Record<QualityType, string> = {
  tempo: "tempo",
  threshold: "threshold",
  vo2: "a hard, controlled effort",
  hills: "a hard uphill effort",
};

function zoneKeyOf(value: unknown): DayDetailZoneKey | null {
  const m = String(value ?? "").match(/\bZ([1-5])\b/i);
  return m ? (`Z${m[1]}` as DayDetailZoneKey) : null;
}

/** "1km" → 1, "800m" → 0.8; a timed or uphill rep has no distance. */
function repKm(on: string): number | null {
  const m = String(on).match(/^\s*(\d+(?:\.\d+)?)\s*(km|k|m)\b\s*$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2].toLowerCase() === "m" ? n / 1000 : n;
}

/** The engine's rep words with a space before the unit: "1km" → "1 km", "45s uphill" → "45 s uphill". */
function spaced(words: string): string {
  return text(words).replace(/^(\d+(?:\.\d+)?)(km|m|s|min)\b/i, "$1 $2");
}

/**
 * A rep as the athlete reads it: a kilometre rep in their run units ("1km" → "0.6 mi"),
 * a track rep ("800m") and a timed one ("45s uphill") as the engine wrote them.
 */
function repWords(on: string, units: RunUnits): string {
  const km = /^\s*\d+(?:\.\d+)?\s*(?:km|k)\s*$/i.test(String(on)) ? repKm(on) : null;
  return km != null ? distanceWords(km, units) : spaced(on);
}

function hrBand(zones: RunZones | null, key: DayDetailZoneKey | null): { low_bpm: number; high_bpm: number } | null {
  if (!zones?.available || !key) return null;
  const z = zones.zones.find((b) => b.zone === key);
  return z ? { low_bpm: z.low_bpm, high_bpm: z.high_bpm } : null;
}

function paceOf(band: PaceBand | null | undefined): DayDetailRunSegment["pace"] {
  return band
    ? { text: band.text, slow_sec_per_km: band.slow_sec_per_km, fast_sec_per_km: band.fast_sec_per_km }
    : null;
}

function segment(
  part: DayDetailRunSegment["part"],
  label: string,
  line: string,
  km: number | null,
  zone: DayDetailZoneKey | null,
  zones: RunZones | null,
  band: PaceBand | null | undefined,
  rep: { reps: number | null; on: string | null; off: string | null } = { reps: null, on: null, off: null }
): DayDetailRunSegment {
  return {
    part,
    label,
    text: line,
    km,
    mi: miOf(km),
    reps: rep.reps,
    on: rep.on,
    off: rep.off,
    zone,
    hr: hrBand(zones, zone),
    pace: paceOf(band),
  };
}

/**
 * The run's parts. Quality work reads warm-up → the work → cool-down, sized from the
 * engine's own numbers: the work is its reps × rep distance, and whatever the run's
 * distance holds beyond it splits either side. A run the engine does not size beyond
 * its total (a tempo, a timed rep) keeps the parts in words with no invented km.
 */
export function dayDetailRunStructure(
  kind: DayDetailRun["kind"],
  km: number | null,
  rx: RunPlanPrescription | null,
  label: string,
  race: boolean,
  short: boolean,
  zones: RunZones | null,
  bands: PaceBand[],
  units: RunUnits = "km"
): DayDetailRunSegment[] {
  const band = (key: string) => bands.find((b) => b.key === key) ?? null;
  const dist = (n: number) => distanceWords(n, units);
  const easyBand = band("easy");
  if (race) {
    return [
      segment("main", "Race", km != null ? `${dist(km)} at race pace` : "Race pace", km, null, zones, band("race")),
    ];
  }
  if (kind === "easy") {
    return [
      segment(
        "main",
        "Easy",
        km != null ? `${dist(km)} easy and conversational` : "Easy and conversational",
        km,
        "Z2",
        zones,
        easyBand
      ),
    ];
  }
  if (kind === "long") {
    return [
      segment(
        "main",
        "Long run",
        km != null ? `${dist(km)} steady and easy throughout` : "Steady and easy throughout",
        km,
        "Z2",
        zones,
        band("long")
      ),
    ];
  }
  // The athlete's STATED session carries its own parts in km (run-progression.ts
  // statedQualitySession): warm-up → the work → cool-down, never re-derived here —
  // only said in the athlete's units.
  const sq = rx?.stated_quality ?? null;
  if (sq) {
    const statedType = sq.type as QualityType;
    const statedZone = (zoneKeyOf(rx?.interval?.[0]?.zone) ?? QUALITY_ZONE[statedType]) as DayDetailZoneKey;
    const statedBand = statedType === "hills" ? null : band(statedType === "vo2" ? "vo2" : statedType);
    const siv = Array.isArray(rx?.interval) ? rx.interval[0] : null;
    const reps = siv && Number(siv.reps) > 0 ? Number(siv.reps) : null;
    const effort = QUALITY_EFFORT_WORD[statedType];
    const mainLine =
      sq.form === "continuous"
        ? `${dist(sq.work_km)} continuous at ${effort}`
        : reps && siv
          ? `${reps} × ${repWords(siv.on, units)} at ${effort}${text(siv.off) ? `, ${spaced(text(siv.off))} between` : ""}${
              statedType === "hills" ? ` (about ${dist(sq.work_km)} with the jogs)` : ` (${dist(sq.work_km)} of work)`
            }`
          : `${dist(sq.work_km)} at ${effort}`;
    return [
      segment("warm_up", "Warm-up", `${dist(sq.warm_up_km)} easy`, sq.warm_up_km, "Z2", zones, easyBand),
      segment(
        "main",
        QUALITY_MAIN_LABEL[statedType],
        mainLine,
        sq.work_km,
        statedZone,
        zones,
        statedBand,
        reps && siv ? { reps, on: text(siv.on), off: text(siv.off) || null } : undefined
      ),
      segment("cool_down", "Cool-down", `${dist(sq.cool_down_km)} easy`, sq.cool_down_km, "Z2", zones, easyBand),
    ];
  }
  const type = qualityTypeOf(rx?.label ?? label) ?? "tempo";
  const iv = Array.isArray(rx?.interval) ? rx.interval[0] : null;
  const zone = (zoneKeyOf(iv?.zone) ?? QUALITY_ZONE[type]) as DayDetailZoneKey;
  const workBand = type === "hills" ? null : band(type === "vo2" ? "vo2" : type);
  if (iv && Number(iv.reps) > 0) {
    const reps = Number(iv.reps);
    const per = repKm(iv.on);
    const workKm = per != null ? round1(reps * per) : null;
    const around = km != null && workKm != null ? round1((km - workKm) / 2) : null;
    const aroundKm = around != null && around >= 0.5 ? around : null;
    const off = text(iv.off);
    const main = `${reps} × ${repWords(iv.on, units)} at ${QUALITY_EFFORT_WORD[type]}${off ? `, ${spaced(off)} between` : ""}${
      workKm != null && reps > 1 ? ` (${dist(workKm)} of ${type === "threshold" ? "threshold" : "hard"} work)` : ""
    }`;
    return [
      segment(
        "warm_up",
        "Warm-up",
        aroundKm != null ? `${dist(aroundKm)} easy` : "Easy running until loose",
        aroundKm,
        "Z2",
        zones,
        easyBand
      ),
      segment("main", QUALITY_MAIN_LABEL[type], main, workKm, zone, zones, workBand, {
        reps,
        on: text(iv.on),
        off: off || null,
      }),
      segment(
        "cool_down",
        "Cool-down",
        aroundKm != null ? `${dist(aroundKm)} easy` : "Easy running to finish",
        aroundKm,
        "Z2",
        zones,
        easyBand
      ),
    ];
  }
  // A continuous tempo: the engine sizes the run, not the block inside it.
  return [
    segment("warm_up", "Warm-up", "Easy running until loose", null, "Z2", zones, easyBand),
    segment(
      "main",
      QUALITY_MAIN_LABEL[type],
      short ? "About 10 minutes at tempo" : "A continuous block at tempo, comfortably hard",
      null,
      zone,
      zones,
      workBand
    ),
    segment("cool_down", "Cool-down", "Easy running to finish", null, "Z2", zones, easyBand),
  ];
}

const RUN_POINT: Record<string, readonly string[]> = {
  easy: [
    "Aerobic volume and nothing more — conversational the whole way.",
    "Easy miles build the engine; if you can't talk in full sentences, slow down.",
    "Time at an easy pace is the work here — keep it relaxed.",
  ],
  long: [
    "Time on feet: even, easy and patient — the distance is the work.",
    "The long run builds durability; start slower than feels necessary and stay there.",
    "Steady and easy throughout — finish feeling you could have gone on.",
  ],
  threshold: [
    "Raise the pace you can hold: threshold is controlled-hard, never a race.",
    "Threshold work lifts what you can sustain — even reps, the last one like the first.",
  ],
  tempo: [
    "Comfortably hard and sustained — the pace you could hold for about an hour.",
    "Tempo teaches the body to hold a strong pace calmly; settle in, don't surge.",
  ],
  vo2: [
    "Top-end work: short hard reps with full recoveries — quality over quantity.",
    "VO2 reps stretch the ceiling; run them hard but even, never all-out.",
  ],
  hills: [
    "Strength and economy uphill — effort, not pace, and easy on the way down.",
    "Hill reps build power without the pounding; drive the arms, jog back down.",
  ],
  race: ["The run this whole build was for — settle in early and run your own race."],
};
const SHORT_QUALITY_TAIL = "A short set inside a lighter week — that morning decides whether it runs.";

function runPoint(date: string, kind: DayDetailRun["kind"], label: string, race: boolean, short: boolean): string {
  const key = race ? "race" : kind === "quality" ? (qualityTypeOf(label) ?? "tempo") : kind;
  const line = pickDayVariant(RUN_POINT[key] ?? RUN_POINT.easy, date, `day-detail:run-point:${key}`);
  return short ? `${line} ${SHORT_QUALITY_TAIL}` : line;
}

/** The agenda intent dated on the day — planWeek's own matcher: a completion, else an open suggestion. */
function intentOn(intents: FlexibleRunIntent[], date: string): FlexibleRunIntent | null {
  return (
    intents.find((i) => i.completion?.date && String(i.completion.date) === date) ??
    intents.find((i) => i.status === "open" && i.suggested_date && String(i.suggested_date) === date) ??
    null
  );
}

function prescriptionFor(plan: ReturnType<typeof weeklyRunPlan> | null, kind: string): RunPlanPrescription | null {
  const runs = Array.isArray(plan?.runs) ? plan.runs : [];
  return runs.find((r) => r.kind_label === kind) ?? null;
}

const STATED_POINT_TAIL: readonly string[] = [
  "It's the session you chose for this day.",
  "Your own quality session, as you set it.",
  "The session is yours — the engine only sized it to the week.",
];

/** The held-below sentence in the athlete's units (the engine writes both twins). */
function heldLine(sq: NonNullable<RunPlanPrescription["stated_quality"]>, units: RunUnits): string | null {
  if (!sq.held) return null;
  return (units === "mi" ? sq.held.line_mi : null) || sq.held.line || null;
}

/** The run's point, with the stated session named and a hold below it said. */
function statedPoint(
  date: string,
  kind: DayDetailRun["kind"],
  rx: RunPlanPrescription | null,
  point: string,
  units: RunUnits
): string {
  const sq = kind === "quality" ? rx?.stated_quality : null;
  if (!sq) return point;
  const tail = heldLine(sq, units) ?? pickDayVariant(STATED_POINT_TAIL, date, "day-detail:run-point:stated");
  return `${point} ${tail}`;
}

/**
 * The engine's session sentence, said in the athlete's units. The engine writes its
 * note in km; for a miles athlete the sentence is the day's own parts (already said in
 * miles above), never a km sentence restated.
 */
function sessionLine(rx: RunPlanPrescription | null, structure: DayDetailRunSegment[], units: RunUnits): string | null {
  const note = text(rx?.note) || null;
  if (units === "km" || !note) return note;
  const parts = structure.map((s) => text(s.text)).filter(Boolean);
  if (!parts.length) return null;
  const total = structure.reduce((n, s) => n + (s.km ?? 0), 0);
  const sized = structure.length > 1 && structure.every((s) => s.km != null) && total > 0;
  return `${cap(parts.join(", then "))}${sized ? ` — ${distanceWords(round1(total), units)} in all` : ""}.`;
}

/** The athlete's stated session as the day carries it (contract: DayDetailStatedQuality). */
function statedOf(rx: RunPlanPrescription | null, units: RunUnits): DayDetailStatedQuality | null {
  const sq = rx?.stated_quality;
  if (!sq) return null;
  return {
    source: "stated",
    type: sq.type,
    form: sq.form,
    warm_up_km: sq.warm_up_km,
    work_km: sq.work_km,
    cool_down_km: sq.cool_down_km,
    total_km: sq.total_km,
    stated_work_km: sq.stated_work_km,
    warm_cool_default: sq.warm_cool_default,
    dose: sq.dose,
    held: heldLine(sq, units),
  };
}

function buildRun(
  date: string,
  cell: PlanWeekDay | null,
  asOf: string,
  runUnits: "km" | "mi",
  build: RaceBuild | null
): DayDetailRun | null {
  const cellRun = ownRun(cell);
  if (!cellRun || cellRun.kind === "logged") return null;
  const agenda = safe(() => flexibleTrainingAgenda(asOf), null);
  const intent = agenda?.available ? intentOn(agenda.intents ?? [], date) : null;
  const kind = (intent?.kind ?? cellRun.kind) as DayDetailRun["kind"];
  if (kind !== "easy" && kind !== "quality" && kind !== "long") return null;
  const plan = safe(() => weeklyRunPlan(asOf), null);
  const rx = prescriptionFor(plan, kind);
  const race = !!(kind === "long" && rx?.race);
  const short = kind === "quality" && rx?.dose === "short";
  const completedEv = intent?.status === "completed" ? intent.completion : null;
  const label =
    (completedEv ? raceEffortRunLabel(date) : null) || text(intent?.label) || text(cellRun.label) || RUN_KIND_LABELS[kind] || "Run";
  const km = completedEv ? positiveKm(completedEv.distance_km) : positiveKm(intent?.target_distance_km ?? cellRun.km);
  const plannedKm = positiveKm(intent?.target_distance_km) ?? positiveKm(rx?.target_distance_km) ?? km;

  // The model the week's plan read (getHrModel at the week's as-of day), so a band here
  // is the band in the engine's own zone tag — never two bpm ranges for one "easy".
  const zones = safe(() => runZones({ model: safe(() => getHrModel(asOf), null) }), null);
  const zoneKey: DayDetailZoneKey | null = race
    ? null
    : kind === "quality"
      ? (zoneKeyOf(Array.isArray(rx?.interval) ? rx.interval[0]?.zone : null) ??
        QUALITY_ZONE[qualityTypeOf(rx?.label ?? label) ?? "tempo"])
      : "Z2";
  const z = zones?.available && zoneKey ? zones.zones.find((b) => b.zone === zoneKey) : null;
  const zoneText = text(intent?.target_zone ?? rx?.target_zone) || null;
  const bands = build?.paces?.bands ?? [];
  const paceKey = race
    ? "race"
    : kind === "easy"
      ? "easy"
      : kind === "long"
        ? "long"
        : paceKeyForQuality(rx?.label ?? label);
  const band = paceKey ? (bands.find((b) => b.key === paceKey) ?? null) : null;

  const structure = dayDetailRunStructure(kind, plannedKm, rx, label, race, short, zones, bands, runUnits);

  const completed: DayDetailRunDone | null = completedEv
    ? {
        km: positiveKm(completedEv.distance_km),
        mi: miOf(positiveKm(completedEv.distance_km)),
        duration_min: num(completedEv.duration_min),
        pace_sec_per_km: num(completedEv.pace_sec_per_km),
        avg_hr: num(completedEv.avg_hr),
        effort: completedEv.intensity_word ?? null,
        title: text(completedEv.title) || null,
      }
    : null;

  return {
    kind,
    label,
    status: completedEv ? "completed" : "open",
    km,
    mi: miOf(km),
    run_units: runUnits,
    zone:
      zoneKey || zoneText
        ? {
            key: zoneKey,
            label: z?.label ?? null,
            low_bpm: z?.low_bpm ?? null,
            high_bpm: z?.high_bpm ?? null,
            feel: z?.feel ?? null,
            text: zoneText,
          }
        : null,
    pace: band
      ? {
          key: band.key,
          label: band.label,
          text: band.text,
          slow_sec_per_km: band.slow_sec_per_km,
          fast_sec_per_km: band.fast_sec_per_km,
        }
      : null,
    hr_ceiling_bpm: kind === "quality" ? null : (num(band?.hr_ceiling_bpm) ?? null),
    structure,
    stated: kind === "quality" ? statedOf(rx, runUnits) : null,
    session: sessionLine(rx, structure, runUnits),
    short,
    race,
    adjusted: intent?.adjustment?.changed ? text(intent.adjustment.why) || null : null,
    point: statedPoint(
      date,
      kind,
      rx,
      runPoint(date, kind, rx?.label ?? label, race, short && !rx?.stated_quality?.held),
      runUnits
    ),
    completed,
  };
}

// ---------------------------------------------------------------------------
// The week, the stack, the day's words
// ---------------------------------------------------------------------------

function weekOf(date: string, today: string, build: RaceBuild | null): DayDetailWeek {
  const weekStart = mondayOf(date);
  const rung = build?.available ? (build.weeks ?? []).find((w) => w.week_start === weekStart) : null;
  // The week's name is the ONE stage word (stage-words.ts), the same Horizon, Today and
  // the plan look-ahead print for this week.
  const stage = asLivedStage(rungStage(rung), date, today);
  const race =
    rung && stage
      ? {
          event: build?.race?.event ?? null,
          kind: rung.kind,
          stage: stage.key,
          word: stage.week_word,
          phrase: stage.phrase,
          focus: text(rung.focus),
          weeks_to_race: rung.weeks_to_race,
          days_to_race: daysUntil(date, build?.race?.date),
          countdown: raceCountdownOn(date, build?.race?.date),
        }
      : null;
  // The block's week as the week actually runs it. A later week is the block's next
  // week, read only while the block still has one.
  const ctx = safe(() => activeBlockContext(today), null);
  const offset = Math.round(
    (Date.parse(`${weekStart}T00:00:00Z`) - Date.parse(`${mondayOf(today)}T00:00:00Z`)) / (7 * 864e5)
  );
  let block: DayDetailWeek["block"] = null;
  if (ctx && offset === 0) {
    const phase = safe(() => resolvedBlockPhase(date), null) ?? ctx.phase;
    block = { phase, focus: ctx.focus, week_index: ctx.week_index, total_weeks: ctx.total_weeks };
  } else if (ctx && offset > 0 && ctx.week_index + offset <= ctx.total_weeks) {
    const phase = safe(() => resolvedBlockPhase(date), null);
    if (phase) block = { phase, focus: ctx.focus, week_index: ctx.week_index + offset, total_weeks: ctx.total_weeks };
  }
  return { week_start: weekStart, race, block };
}

/** Whole days from `date` to the race (null when the race has no date). */
function daysUntil(date: string, raceDate: unknown): number | null {
  const to = Date.parse(`${String(raceDate ?? "").slice(0, 10)}T00:00:00Z`);
  const from = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(to) && Number.isFinite(from) ? Math.round((to - from) / 864e5) : null;
}

/**
 * How far off the race is, in words that are true of the DAY — the countdown's one span
 * (raceCountdown, src/repo/race-build.ts): "12 days", "3 weeks". Never the rung's
 * `weeks_to_race`, which counts calendar weeks to RACE WEEK (1 for the whole week before
 * it), so "1 week to the race" over a race 13 days out would lie.
 */
function raceCountdown(race: {
  weeks_to_race: number;
  days_to_race?: number | null;
  countdown?: { span: string | null } | null;
}): string {
  const span = race.countdown?.span;
  if (span) return span;
  const days = race.days_to_race;
  if (days != null && days >= 0) return days <= 13 ? `${days} ${days === 1 ? "day" : "days"}` : `${Math.floor(days / 7)} weeks`;
  const weeks = race.weeks_to_race;
  return `${weeks} ${weeks === 1 ? "week" : "weeks"}`;
}

const WHY_RUN_RACE: readonly ((
  word: string,
  focus: string,
  toGo: string,
  event: string,
  away: string,
  raceWeek: boolean,
  phrase: string
) => string)[] = [
  (word, focus, toGo) => `${word}${toGo}. ${focus}`,
  (_word, focus, _toGo, event, away, raceWeek, phrase) =>
    raceWeek
      ? `${focus} ${cap(event)} is this week.`
      : `${focus} ${cap(event)} is ${away} out — ${phrase}.`,
];

const ORDINAL_WORDS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh"];
const COUNT_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven"];
function countWord(n: number): string {
  return COUNT_WORDS[n] ?? String(n);
}

function whyLine(
  date: string,
  asOf: string,
  week: DayDetailWeek,
  lift: DayDetailLift | null,
  run: DayDetailRun | null,
  covered: string | null,
  build: RaceBuild | null,
  liftSlot: { index: number; of: number } | null,
  units: RunUnits
): string | null {
  const parts: string[] = [];
  const race = week.race;
  if (race && (run || lift)) {
    const event = race.event || "the race";
    const toGo =
      race.kind === "race"
        ? race.event
          ? `, ${race.event}`
          : ""
        : ` · ${raceCountdown(race)} to ${event}`;
    if (run && race.focus) {
      parts.push(
        pickDayVariant(WHY_RUN_RACE, date, "day-detail:why:race")(
          race.word,
          race.focus,
          toGo,
          event,
          raceCountdown(race),
          race.kind === "race",
          race.phrase ?? lower(race.word)
        )
      );
    } else if (lift) {
      // The rung's lifting sentence only when it is about THIS day (it names the weekday or the lift).
      const rung = build?.weeks?.find((w) => w.week_start === week.week_start);
      const withLifting = text(rung?.with_lifting);
      const aboutToday = withLifting && (withLifting.includes(longWeekday(date)) || withLifting.includes(lift.title));
      parts.push(aboutToday ? `${race.word}${toGo}. ${withLifting}` : `${race.word}${toGo}.`);
    }
  }
  // A taper or race week leads with the race; the block's accumulation/intensification
  // count would claim a build the week is not doing, so the block line stays out of it.
  const raceLeads = race?.kind === "taper" || race?.kind === "race";
  if (lift && week.block && !raceLeads) {
    const b = week.block;
    // One stage per week: with a race rung naming the week, the block line names only
    // where in the block it sits; with none, the block's phase is the week's stage.
    const key = race ? null : stageKeyOfBlockPhase(b.phase);
    parts.push(
      `Week ${b.week_index} of ${b.total_weeks} of the ${b.focus.replace(/-/g, " ")} block${key ? ` — ${STAGE_PHRASE[key]}` : ""}.`
    );
  } else if (lift && !race && liftSlot && liftSlot.of > 1) {
    // No block and no race to tie it to: where the day sits in the lifting week.
    parts.push(
      `The ${ORDINAL_WORDS[liftSlot.index] ?? `${liftSlot.index + 1}th`} of ${countWord(liftSlot.of)} lifting days this week.`
    );
  }
  if (run && !race) {
    // The run engine's own headline for the week ("~20 km this week: 3 easy + 1 long"),
    // its miles twin for an imperial athlete.
    const sentence = text(
      safe(() => {
        const plan = weeklyRunPlan(asOf);
        return (units === "mi" ? plan?.why_mi : null) || plan?.why;
      }, "")
    );
    if (sentence) parts.push(sentence);
  }
  if (covered) parts.push(covered);
  return parts.length ? parts.join(" ") : null;
}

const STACK_NEXT_DAY: readonly ((run: string, day: string) => string)[] = [
  (run, day) =>
    `${day} brings the ${runNoun(run)}; keep today's leg work a rep or two shy of a grind so the legs arrive fresh.`,
  (run, day) => `With the ${runNoun(run)} on ${day}, leave the last leg sets with reps in hand.`,
];
const STACK_DAY_AFTER: readonly ((run: string, day: string) => string)[] = [
  (run, day) =>
    `${day}'s ${runNoun(run)} may still be in the legs — let the first working set tell you how heavy to go.`,
  (run, day) =>
    `The legs come off ${day}'s ${runNoun(run)}; warm up a little longer and let the load follow how they feel.`,
];
const STACK_SAME_DAY: readonly ((lift: string, run: string) => string)[] = [
  (lift, run) =>
    `${lift} and the ${runNoun(run)} share the day — put as much space between them as you can, and run first if the run matters more.`,
  (lift, run) => `The legs carry both ${lift} and the ${runNoun(run)} today; split them across the day if you can.`,
];
const STACK_RUN_AFTER_LIFT: readonly ((lift: string, day: string) => string)[] = [
  (lift, day) =>
    `The legs come off ${day}'s ${lift} — if they feel heavy in the warm-up, settle into the effort rather than forcing the pace.`,
  (lift, day) => `${day}'s ${lift} will still be in the legs; run by feel early and let the pace come to you.`,
];
const STACK_RUN_BEFORE_LIFT: readonly ((lift: string, day: string) => string)[] = [
  (lift, day) => `${day}'s ${lift} follows — finish this run with something left.`,
  (lift, day) => `${lift} comes ${day}; keep this one controlled so the legs have something for it.`,
];

/** A heavy leg day, unless a recovery week eases that date: then nothing on it is heavy. */
function heavyLegsOn(ctx: DayContext, dayNumber: number, date: string): boolean {
  return ctx.heavyLower.has(dayNumber) && !safe(() => activeRecoveryWeek(date), null);
}

function stackOf(
  date: string,
  ctx: DayContext,
  cell: PlanWeekDay | null,
  lift: DayDetailLift | null,
  run: DayDetailRun | null
): DayDetailStack | null {
  const prevDate = addDaysISO(date, -1);
  const nextDate = addDaysISO(date, 1);
  const prev = prevDate ? cellFor(ctx, prevDate) : null;
  const next = nextDate ? cellFor(ctx, nextDate) : null;
  const heavy = (c: PlanWeekDay | null) => {
    const plan = strengthOf(c);
    return plan && heavyLegsOn(ctx, plan.day_number, String(c?.date ?? date)) ? plan : null;
  };
  const runWords = (c: PlanWeekDay | null) => {
    const r = ownRun(c);
    return r ? text(r.label) || RUN_KIND_LABELS[r.kind] || "Run" : "Run";
  };
  const neighbour = (c: PlanWeekDay, what: string, kind: DayDetailNeighbour["kind"]): DayDetailNeighbour => ({
    date: String(c.date),
    weekday: shortWeekday(String(c.date)),
    what,
    kind,
  });

  const key = keyRunKind(cell);
  const keyRun = run && (run.kind === "quality" || run.kind === "long") ? run : null;
  if (lift?.heavy_lower && keyRun && key) {
    return {
      text: pickDayVariant(STACK_SAME_DAY, date, "day-detail:stack:same")(lift.title, keyRun.label),
      neighbours: [],
    };
  }
  if (lift?.heavy_lower) {
    const nextKey = keyRunKind(next);
    if (next && nextKey) {
      const words = runWords(next);
      return {
        text: pickDayVariant(STACK_NEXT_DAY, date, "day-detail:stack:next")(words, longWeekday(String(next.date))),
        neighbours: [neighbour(next, words, nextKey === "quality" ? "quality_run" : "long_run")],
      };
    }
    const prevKey = keyRunKind(prev);
    if (prev && prevKey) {
      const words = runWords(prev);
      return {
        text: pickDayVariant(STACK_DAY_AFTER, date, "day-detail:stack:after")(words, longWeekday(String(prev.date))),
        neighbours: [neighbour(prev, words, prevKey === "quality" ? "quality_run" : "long_run")],
      };
    }
  }
  if (keyRun) {
    const before = heavy(prev);
    if (prev && before) {
      return {
        text: pickDayVariant(
          STACK_RUN_AFTER_LIFT,
          date,
          "day-detail:stack:run-after"
        )(before.name, longWeekday(String(prev.date))),
        neighbours: [neighbour(prev, before.name, "heavy_lower")],
      };
    }
    const after = heavy(next);
    if (next && after) {
      return {
        text: pickDayVariant(
          STACK_RUN_BEFORE_LIFT,
          date,
          "day-detail:stack:run-before"
        )(after.name, longWeekday(String(next.date))),
        neighbours: [neighbour(next, after.name, "heavy_lower")],
      };
    }
  }
  return null;
}

function focusLine(
  lift: DayDetailLift | null,
  run: DayDetailRun | null,
  status: DayDetailStatus,
  cross?: string
): string {
  const parts = [lift?.title, run?.label].filter((s): s is string => !!s);
  if (parts.length) return parts.join(" · ");
  return status === "done" ? "Logged" : (cross ?? "Rest");
}

/** A run label inside a sentence: a leading acronym keeps its case ("VO2 intervals"). */
function runNoun(label: string): string {
  return /^[A-Z0-9]{2,}/.test(label) ? label : lower(label);
}

/** The run as a sentence names it: "an easy run", "the long run", "the quality session (VO2 intervals)". */
function runPhrase(run: DayDetailRun): string {
  if (run.race) return run.label;
  if (run.kind === "easy") return "an easy run";
  if (run.kind === "long") return "the long run";
  return `the quality session (${runNoun(run.label)})`;
}

const HEAD_CROSS: readonly ((sport: string) => string)[] = [
  (sport) => `${sport}, if you feel like it.`,
  (sport) => `The day is yours for ${lower(sport)}.`,
  (sport) => `Room for ${lower(sport)}, if you want it.`,
];
const HEAD_LIFT: readonly ((lift: string) => string)[] = [(lift) => `${lift}.`, (lift) => `The lift: ${lift}.`];
const HEAD_LIFT_RUN: readonly ((lift: string, run: string) => string)[] = [
  (lift, run) => `${lift}, then ${run}.`,
  (lift, run) => `${lift} first, then ${run}.`,
];

const CROSS_USUAL: readonly ((time: string) => string)[] = [
  (time) => `Yours usually runs about ${time}.`,
  (time) => `About ${time} is what you usually do.`,
];
const CROSS_LOG: readonly string[] = [
  "Tell chat how it went and it counts toward your week.",
  "Say how it went in chat and it joins your week.",
];

/** A cross-training day's two quiet facts: what is usual for it, and (once it is here) how to log it. */
function crossWhy(date: string, today: string): string | null {
  const ahead = date >= today;
  const usual = safe(() => crossTrainingDayOn(date)?.typical_min ?? null, null);
  const parts = [
    ahead && usual ? pickDayVariant(CROSS_USUAL, date, "day-detail:cross:usual")(sleepWords(Math.round(usual / 5) * 5)) : "",
    date > today ? "" : pickDayVariant(CROSS_LOG, date, "day-detail:cross:log"),
  ];
  return parts.filter(Boolean).join(" ") || null;
}

function headlineOf(
  date: string,
  status: DayDetailStatus,
  lift: DayDetailLift | null,
  run: DayDetailRun | null,
  done: DayDetailDone | null,
  past: boolean,
  cross?: string
): string {
  const runWords = run ? runPhrase(run) : "";
  if (status === "done") {
    const runsDone = done?.runs.length ?? 0;
    const lifted = done?.session ? done.session.title : null;
    const ran =
      run?.status === "completed" ? runWords : runsDone ? (runsDone === 1 ? "a run" : `${runsDone} runs`) : "";
    if (lifted && ran) return `${lifted}, and ${ran} — done.`;
    if (lifted) return `${lifted} — done.`;
    if (ran) return `${cap(ran)} — done.`;
    return "Logged.";
  }
  const title = lift ? lift.title.replace(/[.\s]+$/, "") : "";
  if (lift && run) return pickDayVariant(HEAD_LIFT_RUN, date, "day-detail:headline:lift-run")(cap(title), runWords);
  if (lift) return pickDayVariant(HEAD_LIFT, date, "day-detail:headline:lift")(cap(title));
  if (run) return `${cap(runWords)}.`;
  if (status === "open") return "Nothing was logged this day.";
  if (cross) return pickDayVariant(HEAD_CROSS, date, "day-detail:headline:cross")(cross);
  return past ? "A rest day." : "A rest day. Nothing is planned.";
}

/**
 * The life context that bears on the day, each with its why: "Lisbon trip — travel
 * tends to scramble fueling and the routine". A caveat is said only when the context
 * engine (activeContextEffect, context-effect.ts) reads a consequence for the day —
 * sleep, load, fueling, inflammation — or the event is a blood draw (sequencing). A
 * note it reads nothing from ("Head blurriness on walks" filed as a life event) is not
 * a caveat on a Pull day: a bare title with no why is never printed.
 */
function caveatsOf(date: string): string[] {
  // Only events whose own dates cover the day; an active injury holds every day, dated or not.
  const events = safe(() => listContextEvents({ activeOnly: true, on: date }) as any[], []).filter(
    (e) => e?.start_date || e?.end_date || e?.kind === "injury"
  );
  const effect = safe(() => activeContextEffect(date, events), null);
  const out: string[] = [];
  const add = (line: string) => {
    if (line && !out.includes(line)) out.push(line);
  };
  for (const item of effect?.active ?? []) {
    const why = text(item.reason).split("; ")[0];
    if (why) add(`${text(item.title)} — ${why}`);
  }
  for (const e of events) {
    const title = text(e?.title);
    if (title && e?.start_date && contextEventReadsAsLabDraw(e)) add(`${title} — a blood draw: keep any training for after it`);
  }
  return out.slice(0, 4);
}

function doneOf(date: string, today: string): DayDetailDone | null {
  if (date > today) return null;
  const record = safe(() => dayRecord(date, { today }), null);
  if (!record) return null;
  return {
    session: record.session,
    runs: record.activities.filter((a) => a.run),
    other: record.activities.filter((a) => !a.run),
  };
}

function statusOf(
  date: string,
  today: string,
  cell: PlanWeekDay | null,
  hasLift: boolean,
  hasRun: boolean,
  done: DayDetailDone | null
): DayDetailStatus {
  const logged = !!(done && (done.session || done.runs.length || done.other.length));
  const planned = hasLift || hasRun;
  if (date < today) {
    if (cell?.status === "done") return "done";
    if (logged) return cell?.status === "open" && hasLift && !done?.session ? "open" : "done";
    return planned ? "open" : "rest";
  }
  if (date === today) {
    // A finished lift with the day's run still open is still today's work.
    if (cell?.status === "done" && !(hasRun && ownRun(cell)?.status === "open")) return "done";
    if (!planned && !logged) return "rest";
    return "today";
  }
  return planned ? "upcoming" : "rest";
}

/**
 * One calendar day of the training week, opened. `today` defaults to the server's
 * local date. Null when the date is past the end of next week — the run engine and
 * the lifting week forecast no further than that.
 */
export function dayDetail(date: string, opts: { today?: string } = {}): DayDetail | null {
  const day = dayDetailDate(date);
  if (!day) return null;
  const today = dayDetailDate(opts.today) ?? localDateISO();
  if (day > dayDetailHorizon(today)) return null;

  const heavyLower = new Set<number>();
  for (const g of safe(() => planDayStrengthGroups(), [])) if (g.heavy_lower) heavyLower.add(g.day_number);
  const ctx: DayContext = { today, weeks: new Map(), heavyLower };
  const asOf = dayDetailWeekAsOf(day, today);
  const week = weekFor(ctx, day);
  // A day inside a trip is named by the trip: home's usual cross-training is not its story.
  const away = awayTitleOn(day);
  const laid = week?.days.find((d) => d.date === day) ?? null;
  // What they planned to do that day is theirs to name, trip or not, until it is behind them unconfirmed.
  const own = laid?.planned && (laid.planned.firm || day >= today) ? laid.planned : null;
  const cell = laid && away && !own?.firm ? { ...laid, cross: undefined } : laid;
  const placed = !!week?.days.some((d) => d.date);
  const units = athleteUnits();
  const runUnits = units.distance;
  const build = safe(() => raceBuild(today), null);
  const done = doneOf(day, today);
  const weekRead = weekOf(day, today, build);

  // A stated run weekday whose run already landed earlier in the week is covered, not ahead.
  const coveredRun =
    cell?.run && cell.run.status === "completed" && cell.run.completion_date && cell.run.completion_date !== day
      ? cell.run
      : null;
  const covered = coveredRun
    ? `This week's ${lower(text(coveredRun.label) || RUN_KIND_LABELS[coveredRun.kind] || "run")} already landed ${longWeekday(String(coveredRun.completion_date))}.`
    : null;

  // A chosen session only matters for a day not yet lived; a past day's record is the log.
  const chosen = day >= today && !done?.session ? chosenSessionOn(day) : null;
  const hasLift = !!strengthOf(cell) || !!done?.session || !!chosen;
  const hasRun = !!ownRun(cell) && ownRun(cell)?.kind !== "logged";
  const status = statusOf(day, today, cell, hasLift, hasRun, done);
  // A day they are counting on being out: it leads, and a run beside it is there if they want it.
  const leads = !!own?.firm && !hasLift && (!hasRun || !!cell?.run?.optional);
  const beside = leads && hasRun && !cell?.run?.rested ? cell!.run!.kind : null;

  const liftRead = buildLift(
    day,
    status,
    cell,
    ctx,
    done,
    weekRead.block?.phase ?? null,
    week?.strength_line ?? null,
    units.weight,
    chosen
  );
  const lift = liftRead?.lift ?? null;
  const run = buildRun(day, cell, asOf, runUnits, build);
  const watch = (liftRead?.watch ?? []).slice(0, MAX_WATCH);
  const stack = status === "done" || status === "open" ? null : stackOf(day, ctx, cell, lift, run);
  const liftDates = (week?.days ?? []).filter((d) => d.date && strengthOf(d)).map((d) => String(d.date));
  const liftSlot = liftDates.includes(day) ? { index: liftDates.indexOf(day), of: liftDates.length } : null;

  return {
    date: day,
    weekday: shortWeekday(day),
    today,
    status,
    placed,
    focus: focusLine(lift, leads ? null : run, status, cell?.cross?.label),
    ...(status === "rest" && cell?.cross ? { cross: crossDayName(cell.cross.label) } : {}),
    ...(own ? { planned: own } : {}),
    headline: own && status !== "done" && (own.line || leads) ? (own.line ?? `${crossDayName(own.name)}.${beside ? ` ${runIfYouWant(beside)}` : ""}`) : away && status !== "done" ? `Away: ${away}.` : headlineOf(day, status, lift, run, done, day < today, cell?.cross?.label),
    why:
      own?.firm && (status === "rest" || leads)
        ? null
        : status === "rest" && cell?.cross
        ? crossWhy(day, today)
        : whyLine(day, asOf, weekRead, lift, run, covered, build, liftSlot, runUnits),
    week: weekRead,
    lift,
    run,
    watch,
    stack,
    done,
    caveats: caveatsOf(day),
    changes: safe(() => dayChangesOn(day, today), []),
    run_units: runUnits,
    weight_units: units.weight,
    adaptations: planDayAdaptations(lift?.day_number, day),
  };
}
