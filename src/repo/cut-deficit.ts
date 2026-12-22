// HOW FAR UNDER THEY EAT, for the protein number. A cut is a plan that lasts months, so this
// rests on what is planned and what the scale shows, never on today's maintenance estimate:
//   - planned: the lean-safe pace this person is given, or a faster one their goal date needs,
//     held at the safe ceiling;
//   - measured: four weeks of weigh-ins, trusted more the more there are, never past half.
// Maintenance minus the calorie target is left out on purpose. It is a small difference between
// two large numbers, one of them an estimate good to a couple of hundred kcal at best.
import { finite } from "../lib/numbers.js";
import { canonicalBodyweightSeries } from "./bodyweight.js";
import { lsqSlopePerDay } from "./health.js";
import { KCAL_PER_LB, leannessAwareLossRates } from "./profile.js";
import { addDaysISO, daysBetweenISO } from "./shared.js";

export interface CutDeficitInput {
  date: string;
  weight_lb: number;
  goal_weight_lb?: number | null;
  goal_date?: string | null;
  /** The lean end of the body-fat estimate, as every protective cap reads it. */
  body_fat_low?: number | null;
  /** Weigh-ins of the last four weeks, oldest first. */
  weigh_ins?: WeighIns;
}
type WeighIns = readonly { date: string; value: number }[];

const TREND_DAYS = 28;
/** Closer to the date than this, a pound left over turns into a wild pace. */
const MIN_DAYS_TO_GOAL_DATE = 14;
const MOST_KCAL = 1000;
/** Weigh-ins and days over which a trend goes from noise to as good as it gets. */
const TRUST = { weigh_ins: [2, 8], days: [7, 21] } as const;
/** The most the scale counts against the plan: water alone can hide or fake a week of loss. */
const MEASURED_MOST = 0.5;

const share = (n: number, [from, to]: readonly [number, number]) => Math.min(1, Math.max(0, (n - from) / (to - from)));
const kcalADay = (lbPerWeek: number) => (lbPerWeek * KCAL_PER_LB) / 7;

/** PURE. kcal a day under maintenance, as well as it can be known. */
export function cutDeficit(i: CutDeficitInput): number {
  const pace = leannessAwareLossRates(i.weight_lb, i.body_fat_low);
  const left = i.weight_lb - (finite(i.goal_weight_lb) ?? i.weight_lb);
  const days = i.goal_date ? (daysBetweenISO(String(i.goal_date).slice(0, 10), i.date) ?? 0) : 0;
  const needed = left > 0 && days >= MIN_DAYS_TO_GOAL_DATE ? (left / days) * 7 : 0;
  const planned = kcalADay(Math.max(pace.lean_ideal_rate_lb, Math.min(needed, pace.safe_max_rate_lb)));

  const trend = weightTrend(i.weigh_ins ?? []);
  if (!trend) return Math.round(planned);
  const measured = Math.min(MOST_KCAL, Math.max(0, kcalADay(-trend.lb_week)));
  return Math.round(planned + (measured - planned) * trend.trust * MEASURED_MOST);
}

/** PURE. Pounds a week over these weigh-ins, and how far to trust it: 0 to 1. */
export function weightTrend(points: WeighIns): { lb_week: number; days: number; trust: number } | null {
  const days = points.length > 1 ? (daysBetweenISO(points[points.length - 1].date, points[0].date) ?? 0) : 0;
  const slope = days > 0 ? lsqSlopePerDay([...points]) : null;
  if (slope == null) return null;
  return { lb_week: slope * 7, days, trust: share(points.length, TRUST.weigh_ins) * share(days, TRUST.days) };
}

/** The last four weeks on the scale, oldest first. */
export const recentWeighIns = (date: string): WeighIns =>
  canonicalBodyweightSeries({ since: addDaysISO(date, -TREND_DAYS), through: date })
    .map((w) => ({ date: String(w.date), value: Number(w.weight_lb) }))
    .filter((w) => Number.isFinite(w.value));

/** The same, with the weigh-ins on file. */
export function cutDeficitFor(person: any, bodyFatLow: number | null, date: string): number {
  return cutDeficit({
    date,
    weight_lb: Number(person.weight_lb),
    goal_weight_lb: person.goal_weight_lb,
    goal_date: person.goal_date,
    body_fat_low: bodyFatLow,
    weigh_ins: recentWeighIns(date),
  });
}
