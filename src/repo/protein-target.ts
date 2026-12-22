// THE PROTEIN NUMBER IN FORCE TODAY, and where it is heading. One read for every surface,
// prompt, plan check and write.
//
//   - Whose number stands is food-care.ts's answer, always. This module gives it the last row,
//     "the usual number", and nothing more: while a clinician, kidneys, dialysis or a deficit
//     that is off decide, that is the formula they were built on (protein-reference.ts).
//   - Cairn's own number is the one in force: the newest target, else the last one a check-in
//     held, else the recommendation. It moves to the recommendation at most
//     PROTEIN_MAX_STEP_G at a check-in (domain/brain/protein-step.ts), each step with its
//     reason and an Undo. Nothing raises or lowers it on a read.
//   - The slow signals (strength, scans, pace) are read at the check-in, which keeps its answer
//     in `app_state`; a read never recomputes them, so today's number and its destination hold
//     still between check-ins.
import { db } from "../db.js";
import { finite, round5 } from "../lib/numbers.js";
import { getAppState, setAppStateStrict } from "./app-state.js";
import { type BodyFatAnchor, bodyFatEstimate } from "./body-fat-estimate.js";
import { canonicalBodyweightSeries } from "./bodyweight.js";
import { cutDeficitFor } from "./cut-deficit.js";
import { deficitCare, type FoodCare, type FoodCareFacts, resolveFoodCare } from "./food-care.js";
import { activeMedications } from "./health.js";
import { type KeptRead, keptRead, nothingWritten } from "./kept-read.js";
import { takesGlp1 } from "./propagation-data.js";
import type { GoalMode } from "./profile.js";
import {
  nextProteinStep,
  type ProteinRecommendation,
  type ProteinRecommendationInput,
  type ProteinScan,
  recommendProtein,
} from "./protein-recommendation.js";
import { measuredLeanEnd, proteinForDay } from "./protein-reference.js";
import { addDaysISO, daysBetweenISO, LB_PER_KG, localDateISO } from "./shared.js";
import { doesNotLift, getTrainingIntent } from "./training-intent.js";

const STATE_KEY = "protein_target";
/** A check-in's destination is used this long; past it the plain facts answer. */
const HEADING_DAYS = 28;
/** A step is worth explaining for this long. */
const RECENT_STEP_DAYS = 21;

interface ProteinState {
  /** Written by migration 138: this person has been shown the old formula number. */
  start?: "formula" | null;
  /** The number in force while no target row carries one. */
  in_force_g?: number | null;
  /** The last recommendation, for the dead band and as the destination. */
  recommended_g?: number | null;
  recommended_on?: string | null;
  /** Why, in the words of the reason that moved it. */
  why?: string | null;
  stepped_on?: string | null;
}

export function proteinState(): ProteinState {
  try {
    const state = JSON.parse(getAppState(STATE_KEY) ?? "{}");
    return state && typeof state === "object" ? state : {};
  } catch {
    return {};
  }
}
export const keepProteinState = (patch: ProteinState): void =>
  setAppStateStrict(STATE_KEY, JSON.stringify({ ...proteinState(), ...patch }));

/** Cairn's own number: present only while food-care.ts leaves it to Cairn. */
export interface ProteinPath {
  in_force_g: number;
  heading_g: number;
  /** The most it may reach on a medicine that caps it; null = none. */
  limit_g: number | null;
  /** The best-supported range, for a starting number (welcome). */
  low_g: number | null;
  high_g: number | null;
  why: string | null;
  last_step: { from_g: number; to_g: number; date: string; why: string | null } | null;
}

export interface ProteinToday {
  care: FoodCare;
  /** Null when the number is not Cairn's to move. */
  path: ProteinPath | null;
}

export interface ProteinTodayInput {
  /** The person, with today's weight in `weight_lb`. */
  person: any;
  mode: GoalMode;
  facts: FoodCareFacts;
  body_fat: { measured: boolean; low: number; high: number; body_fat_pct: number } | null;
  date?: string;
  /** The last day whose readings count, when that is not today (`asTheDayOpened`). */
  known_through?: string;
  /** How far maintenance is measured rather than estimated, 0 to 1 (food-care.ts extra energy). */
  measured?: number;
}

interface TargetRow {
  date: string;
  protein_g: number;
  protein_origin: string | null;
  note: string | null;
}

function newestTargets(date: string): TargetRow[] {
  return db
    .prepare(
      `SELECT effective_date AS date, protein_g, protein_origin, note FROM nutrition_targets
        WHERE effective_date <= ? AND protein_g > 0 ORDER BY effective_date DESC, id DESC LIMIT 12`
    )
    .all(date) as any[];
}

let glp1Kept: KeptRead<boolean> | null = null;
/** A GLP-1 medicine on the active list in their records. Documents rarely change, so it is kept. */
function onGlp1(): boolean {
  try {
    glp1Kept = keptRead(glp1Kept, "", nothingWritten, () => takesGlp1(activeMedications()));
    return glp1Kept.value;
  } catch {
    return false;
  }
}

const KG_PER: Record<string, number> = { kg: 1, kgs: 1, lb: 1 / LB_PER_KG, lbs: 1 / LB_PER_KG, g: 0.001 };
const SCAN_ROWS = {
  fat_free_mass_kg: /^(?:total )?fat[- ]free mass(?: \(?total\)?)?$/i,
  lean_soft_tissue_kg: /^(?:total )?lean(?: (?:body|soft tissue|tissue))?(?: mass)?(?: \(?total\)?)?$/i,
  bone_mineral_kg: /^(?:total )?(?:bone mineral content|bmc)(?: \(?(?:total|bmc)\)?)?$/i,
  total_mass_kg: /^total(?: body)? mass$/i,
  fat_mass_kg: /^(?:total )?(?:body )?fat mass(?: \(?total\)?)?$/i,
} as const;

/** The masses on the scan the body-fat estimate is anchored to, in kg. A row with no unit is left out. */
export function proteinScan(anchor: BodyFatAnchor | null | undefined, date: string): ProteinScan | null {
  if (!anchor) return null;
  const scan: ProteinScan = {
    age_days: daysBetweenISO(date, anchor.date) ?? Number.POSITIVE_INFINITY,
    total_mass_kg: anchor.scan_lb != null ? anchor.scan_lb / LB_PER_KG : null,
    body_fat_pct: anchor.value,
  };
  for (const [key, name] of Object.entries(SCAN_ROWS) as [keyof typeof SCAN_ROWS, RegExp][]) {
    const row = anchor.markers.find((m) => name.test(String(m.name).trim()));
    const kg =
      finite(row?.value) != null
        ? KG_PER[
            String(row?.unit ?? "")
              .trim()
              .toLowerCase()
          ]
        : undefined;
    if (row && kg) scan[key] = Number(row.value) * kg;
  }
  return scan;
}

/** The facts the calculation counts from, without the signals only a check-in reads. */
export function proteinInput(i: ProteinTodayInput): ProteinRecommendationInput {
  const date = i.date ?? localDateISO();
  const p = i.person;
  const intent = getTrainingIntent(p);
  const estimate = i.body_fat ? bodyFatEstimate(p, i.known_through) : null;
  return {
    weight_kg: Number(p.weight_lb) / LB_PER_KG,
    height_cm: p.height_cm,
    goal_weight_kg: finite(p.goal_weight_lb) != null ? Number(p.goal_weight_lb) / LB_PER_KG : null,
    age: p.age,
    sex: p.sex,
    goal: i.mode === "lose" ? "lose" : i.mode === "gain" ? "build" : "keep",
    muscle_goal: intent.source === "explicit" && intent.priorities.includes("muscle"),
    lifts: !doesNotLift(p),
    endurance: intent.endurance_role === "primary" || intent.endurance_role === "co_primary",
    deficit_kcal: i.mode === "lose" ? cutDeficitFor(p, i.body_fat?.low ?? null, i.known_through ?? date) : 0,
    body_fat: i.body_fat
      ? { measured: i.body_fat.measured, low: i.body_fat.low, value: i.body_fat.body_fat_pct, high: i.body_fat.high }
      : null,
    scan: proteinScan(estimate?.anchor, date),
    glp1: onGlp1(),
    previous_g: proteinState().recommended_g ?? null,
  };
}

/**
 * What the first destination counts from: the person as the day opened, by the weigh-ins and
 * measurements dated before it. It is kept once a day by a timer (`holdProteinHeading`), and
 * for weeks, so today's weigh-in may not decide it by landing before or after that minute.
 * Null with no weigh-in before today: then today's own facts are all there is.
 */
function asTheDayOpened(i: ProteinTodayInput): ProteinTodayInput | null {
  const date = i.date ?? localDateISO();
  const before = addDaysISO(date, -1);
  const weight = before ? canonicalBodyweightSeries({ through: before }).at(-1) : null;
  if (!before || !weight) return null;
  const person = { ...i.person, weight_lb: weight.weight_lb };
  const fat = i.body_fat ? bodyFatEstimate(person, before) : null;
  const body_fat =
    i.body_fat && fat
      ? { ...i.body_fat, body_fat_pct: fat.value, low: fat.low, high: fat.high, measured: fat.measured }
      : null;
  return { ...i, date, person, body_fat, known_through: before };
}

export function proteinToday(i: ProteinTodayInput): ProteinToday {
  const date = i.date ?? localDateISO();
  const { facts, person: p } = i;
  // What Cairn set before it counted for the person; the rows of food-care.ts stand on it.
  const formula = proteinForDay(
    i.mode === "maintain" ? 0.9 : 1,
    { ...p, losing: i.mode === "lose", lean_end_body_fat_pct: measuredLeanEnd(i.body_fat) },
    doesNotLift(p)
  );
  const theirs =
    facts.clinician_protein != null ||
    facts.ckd ||
    facts.dialysis ||
    facts.kidney_labs === "persistent" ||
    deficitCare(facts, p).off;
  if (theirs) return { care: resolveFoodCare(facts, p, formula, i.measured), path: null };

  const state = proteinState();
  const rec = recommendProtein(proteinInput({ ...i, date }));
  const limit = rec.basis.limit_g;
  const age = state.recommended_on ? daysBetweenISO(date, state.recommended_on) : null;
  const kept = state.recommended_g != null && age != null && age >= 0 && age <= HEADING_DAYS;
  const opened = kept ? null : asTheDayOpened({ ...i, date });
  const first = opened ? recommendProtein(proteinInput(opened)) : rec;
  const heading = Math.min(
    kept ? Number(state.recommended_g) : (first.grams ?? formula),
    limit ?? Number.POSITIVE_INFINITY
  );

  const targets = newestTargets(date);
  // Before origins were recorded a read lifted a target to the formula, so that is the number
  // someone already here has been eating to.
  const legacy = state.start === "formula" ? formula : null;
  const held = targets.length
    ? Math.max(targets[0].protein_g, targets[0].protein_origin == null ? (legacy ?? 0) : 0)
    : (finite(state.in_force_g) ?? legacy ?? heading);
  const inForce = Math.round(Math.min(held, limit ?? held));
  // Their own number is compared with, and explained beside, what Cairn would suggest.
  const own = resolveFoodCare(facts, p, heading, i.measured);
  if (own.protein.source !== "usual") return { care: own, path: null };

  const before = targets.findIndex((t) => t.protein_g !== targets[0].protein_g);
  const landed = targets.length ? targets[(before < 0 ? targets.length : before) - 1] : null;
  const from = before > 0 ? targets[before].protein_g : finite(state.in_force_g);
  const recent = landed ? daysBetweenISO(date, landed.date) : null;
  const why = kept ? (state.why ?? null) : proteinWhy({ ...first, grams: heading }, inForce, i.mode);
  return {
    care: resolveFoodCare(facts, p, inForce, i.measured),
    path: {
      in_force_g: inForce,
      heading_g: heading,
      limit_g: limit,
      low_g: rec.low,
      high_g: rec.high,
      why,
      last_step:
        landed && STEP.test(String(landed.note)) && from != null && recent != null && recent <= RECENT_STEP_DAYS
          ? {
              from_g: from,
              to_g: landed.protein_g,
              date: landed.date,
              why: STEP.exec(String(landed.note))?.[1]?.trim() || null,
            }
          : null,
    },
  };
}

/** What a step says: on its card, in the target's note, and when they ask why it changed. */
export const proteinStepWords = (from: number, to: number, heading: number, why: string | null): string =>
  `Protein goes from ${from} to ${to} g a day.${why ? ` ${why}` : ""}${to === heading || why?.includes(`${heading} g`) ? "" : ` It is on its way to about ${heading} g.`}`;
const STEP = /Protein goes from \d+ to \d+ g a day\.(.*?)(?: It is on its way to about \d+ g\.|$)/s;

// The reason a person would care about most, when several hold.
const LEADING = [
  "strength",
  "strength_recovery",
  "lean_mass",
  "glp1",
  "fast_loss",
  "deficit",
  "muscle_goal",
  "endurance",
  "older",
  "lifting",
  "no_lifting",
];
const ENOUGH: Record<GoalMode, string> = {
  lose: "hold on to muscle while you lose weight",
  gain: "build muscle",
  maintain: "keep the muscle you have",
};

/** Why the number moves the way it does. Coming down, "more protein helps" would be the wrong reason. */
export function proteinWhy(
  rec: Pick<ProteinRecommendation, "grams" | "reasons">,
  from_g: number,
  mode: GoalMode
): string | null {
  const said = (key: string) => rec.reasons.find((r) => r.key === key)?.text ?? null;
  if (rec.grams != null && rec.grams < from_g) {
    if (said("glp1")) return said("glp1");
    const enough = `About ${rec.grams} g is enough to ${ENOUGH[mode]}, and calories stay the same.`;
    return said("holding") ? `Your strength is holding. ${enough}` : enough;
  }
  for (const key of LEADING) if (said(key)) return said(key);
  return null;
}

/** The one plain sentence about where the number is heading, or null once it is there. */
export function proteinHeadingLine(path: ProteinPath | null | undefined): string | null {
  if (!path || Math.abs(path.in_force_g - path.heading_g) < 5) return null;
  return `It is moving ${path.heading_g < path.in_force_g ? "down" : "up"} to about ${round5(path.heading_g)} g, up to 10 g at a check-in.`;
}

/** The next number on the way, or null when it is already there. */
export function nextProtein(path: ProteinPath, heading_g: number = path.heading_g): number | null {
  if (Math.abs(heading_g - path.in_force_g) < 5) return null;
  const next = nextProteinStep(heading_g, path.in_force_g, path.limit_g).grams;
  return next === path.in_force_g ? null : next;
}
