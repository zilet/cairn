// Hybrid load reader: recent strength + endurance stress folded onto the muscle
// groups it actually loads. This is the shared floor for "do not squat heavy the
// day after a long/hard run" style coaching. Plain words only, no scores.
import { db } from "../db.js";
import { plausibleRir } from "../lib/numbers.js";
import { withoutShadowActivities } from "./activities.js";
import type { HrModel } from "./hr-model.js";
import {
  isLongRunForAthlete,
  personalRunReadForRow,
  runLengthBars,
  usablePersonalHrModel,
  type PersonalRunRead,
  type RunLengthBars,
} from "./run-intensity.js";
import { isStatedEasyRpe } from "./stated-effort.js";
import { addDaysISO, daysBetweenISO, localDateISO } from "./shared.js";
import {
  canonicalGroup,
  classifyMuscleGroup,
  isMobility,
  type MuscleGroup,
  recoveryHalfLifeHours,
} from "./exercise-canon.js";
import { effectiveVolumeByGroup, type VolumeSet } from "./exercise-variations.js";
import {
  CARDIO_GRADE,
  HARD_EFFORT,
  HEAVY_SETS,
  type EnduranceModality,
  ENDURANCE_MODALITIES,
  lengthNeedsEffortFamily,
  matchEnduranceModality,
  modalityForLoadFamily,
  regionWeight,
  sawSessionEffort,
} from "./heavy-load.js";
import { copyDeep, requestMemo } from "./request-memo.js";
import { isGenericActivityType, type LoadFamily, walkOrHikeWord } from "./endurance-sports.js";

export interface RecentLoad {
  group: MuscleGroup;
  last_date: string;
  days_ago: number;
  heavy: boolean;
  source: "strength" | "endurance" | "both";
  activity: string | null;
  detail: string;
}

export interface EnduranceImpact {
  /** The logged activities row this impact reads (null only for a synthetic impact). */
  activity_id: number | null;
  date: string;
  days_ago: number;
  type: string;
  label: string;
  /** The load family the effort reads as (endurance-sports.activityLoadFamily). */
  family: LoadFamily;
  /** false when the type named no sport Cairn can place: a light whole-body read. */
  known_sport: boolean;
  duration_min: number | null;
  distance_km: number | null;
  aerobic_te: number | null;
  anaerobic_te: number | null;
  training_load: number | null;
  ascent_m: number | null;
  elevation_loss_m: number | null;
  intensity: "easy" | "moderate" | "hard";
  load: "light" | "moderate" | "heavy";
  /** The athlete's own word (activities.rpe <= 4, stated-effort.ts) graded it easy. */
  stated_easy: boolean;
  load_character: EnduranceModality["loadCharacter"];
  aerobic_volume: "full" | "mixed" | "limited";
  regions: MuscleGroup[];
  detail: string;
  why: string;
  // How far past this modality's own heavy bar the effort went — 1.0 means it
  // landed right on the bar, 2.4 means a 3 h ride against a 75-min bar. The old
  // boolean model had nowhere to put this, so a 75-minute ride and a 3-hour ride
  // were the same event; muscleResidual scales the dose by it so a genuinely huge
  // day still reads loaded once a fast-recovering group has had a night. Never
  // rendered — a magnitude is machinery, not something an athlete is shown.
  heavy_ratio: number;
}

export function isLoadRelevantEnduranceImpact(impact: EnduranceImpact): boolean {
  if (impact.load === "moderate" || impact.load === "heavy") return true;
  if (impact.family === "walk") return false;
  // A light activity of no known sport (fishing, a stroll Garmin filed oddly) is a
  // small dose on the residual (enduranceDose), never a reason to move a lift.
  if (impact.family === "whole_body") return false;
  if (impact.aerobic_volume === "limited") return false;
  return (
    (impact.duration_min != null && impact.duration_min >= CARDIO_GRADE.moderateMin) ||
    (impact.distance_km != null && impact.distance_km >= CARDIO_GRADE.moderateKm)
  );
}

function durPhrase(min: number | null, km: number | null): string {
  if (min != null && min > 0) return min >= 90 ? `~${Math.round(min / 60)} h` : `~${Math.round(min / 5) * 5} min`;
  if (km != null && km > 0) return `~${Math.round(km)} km`;
  return "";
}

function whenWord(daysAgo: number): string {
  return daysAgo <= 0 ? "today" : daysAgo === 1 ? "yesterday" : `${daysAgo} days ago`;
}

function z45Seconds(raw: unknown): number {
  try {
    const zones = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(zones)) return 0;
    return zones.reduce((sum, z) => {
      const zone = Number(z?.zone);
      if (!Number.isFinite(zone) || zone < 4) return sum;
      return sum + (Number(z?.secs ?? z?.seconds ?? 0) || 0);
    }, 0);
  } catch {
    return 0;
  }
}

function classifyImpactLoad(
  region: EnduranceModality,
  dur: number | null,
  km: number | null,
  ate: number | null,
  anate: number | null,
  trainingLoad: number | null,
  label: string | null,
  zones45: number,
  ascent: number | null,
  descent: number | null,
  athlete: {
    stated_easy: boolean;
    personal: PersonalRunRead | null;
    /** Stated effort (activities.rpe). Silence is not easy. */
    rpe?: unknown;
    /** A run's long bar, drawn from his own recent running (run-intensity.ts). */
    run_length?: { bars: RunLengthBars; date: string } | null;
  } = { stated_easy: false, personal: null },
): Pick<EnduranceImpact, "intensity" | "load" | "why"> {
  // A RUN is long against his own ordinary run (runLengthBars: 1.5× his six-week median,
  // never under the modality's fixed bar, capped), and his long-run-day run or one of 75%
  // of his longest stays long; every other modality keeps its fixed bar.
  const runLength = athlete.run_length ?? null;
  const long = runLength
    ? isLongRunForAthlete(runLength.bars, { date: runLength.date, minutes: dur, km })
    : (dur != null && dur >= region.heavyMin) || (km != null && km >= region.heavyKm);
  // "Most of the way to long" stays on the modality's FIXED bar: it is what makes an
  // ordinary run a moderate leg session, and only the HEAVY call is his to raise.
  const substantial =
    (dur != null && dur >= region.heavyMin * 0.7) || (km != null && km >= region.heavyKm * 0.7);
  // An ordinary session's length is a leg exposure on its own merits — the same bar
  // `isLoadRelevantEnduranceImpact` holds — and it is what stands in for the watch's
  // aerobic-effect arm below whenever the athlete's own word or model is the judge.
  const ordinaryLength =
    (dur != null && dur >= CARDIO_GRADE.moderateMin) || (km != null && km >= CARDIO_GRADE.moderateKm);
  let hard: boolean;
  let moderate: boolean;
  // An activity of no known sport is graded by the watch's generic bars only. With no
  // effort evidence (or the athlete's word that it was easy) it is a light exposure
  // whatever its length: three hours of fishing is not three hours of exercise.
  const generic = region.family === "whole_body";
  const watchEffort =
    ate != null || anate != null || trainingLoad != null || zones45 > 0 || HARD_EFFORT.label.test(String(label ?? ""));
  if (generic && (athlete.stated_easy || !watchEffort)) {
    return { intensity: "easy", load: "light", why: "light general activity, no sport-specific load" };
  }
  if (athlete.stated_easy) {
    // The athlete said it was easy (stated-effort.ts): no intensity from the watch;
    // the dose is its length alone — a long easy run still loads the legs.
    hard = false;
    moderate = substantial || ordinaryLength;
  } else if (athlete.personal) {
    // A run with heart rate and a usable personal model is graded by that model and
    // his own session title (run-intensity.ts), never the watch's effect, label, zones
    // or load (owner law, 2026-09-25). Duration still carries its own leg dose.
    hard = athlete.personal.hard;
    moderate = hard || substantial || athlete.personal.effort !== "easy" || ordinaryLength;
  } else {
    // One shared definition of a hard effort (heavy-load.HARD_EFFORT) — this test
    // used to carry its own weaker label pattern, so a logged sprint or interval
    // session read as hard to the day grade and merely moderate here.
    const hardLabel = HARD_EFFORT.label.test(String(label ?? ""));
    hard =
      hardLabel ||
      (trainingLoad != null && trainingLoad >= HARD_EFFORT.trainingLoadFloor) ||
      (anate != null && anate >= HARD_EFFORT.anaerobicTe) ||
      (ate != null && ate >= HARD_EFFORT.aerobicTe) ||
      zones45 >= HARD_EFFORT.z4Seconds;
    moderate = hard || substantial || (ate != null && ate >= 2);
  }
  if (region.moderateAtOrdinaryLength && ordinaryLength) moderate = true;
  // A generic activity's length counts only once the watch saw real effort in it.
  if (generic && !(hard || (ate != null && ate >= 2))) moderate = false;
  const intensity: EnduranceImpact["intensity"] = hard ? "hard" : moderate ? "moderate" : "easy";
  // `load` is the MUSCULAR dose, `intensity` the metabolic one. Hard alone used to
  // make any effort heavy, so a 25-minute run that drifted into Z4 read as a full leg
  // session — and for an athlete who runs most days, legs never read fresh. Heavy now
  // needs duration: long, or hard AND most of the way to the modality's long bar.
  // Paddle, court and snow reach that heavy bar on length only when the session
  // showed effort (sawSessionEffort). Time alone stays moderate: an easy paddle is
  // not a full back day, and a round of stop-start play is not a leg day by the clock.
  const lengthNeedsEffort = lengthNeedsEffortFamily(region.family);
  const sessionEffort = sawSessionEffort({
    aerobicTe: ate,
    zones45Sec: zones45,
    trainingLoad,
    rpe: athlete.rpe,
  });
  const effortLimited = lengthNeedsEffort && !sessionEffort;
  const heavyLong = long && !effortLimited;
  const load: EnduranceImpact["load"] =
    (heavyLong && (!generic || moderate)) || (hard && substantial && !effortLimited)
      ? "heavy"
      : moderate
        ? "moderate"
        : "light";
  const whyParts: string[] = [];
  if (heavyLong && region.loadCharacter === "technical-eccentric") {
    whyParts.push("long enough for sustained braking, handling and trunk demand");
  } else if (heavyLong && region.loadCharacter === "eccentric") {
    whyParts.push("long enough for sustained turning, braking and leg-control demand");
  } else if (heavyLong) {
    whyParts.push("long enough to fatigue the prime movers");
  }
  if (hard) whyParts.push("hard enough to count as quality stress");
  if (!whyParts.length && moderate) {
    whyParts.push(
      region.loadCharacter === "technical-eccentric" || region.loadCharacter === "eccentric"
        ? "moderate technical and eccentric load"
        : "moderate aerobic load",
    );
  }
  if (!whyParts.length) {
    whyParts.push(
      region.loadCharacter === "technical-eccentric" || region.loadCharacter === "eccentric"
        ? "short technical and eccentric exposure"
        : "easy aerobic work",
    );
  }
  if (region.mode === "ride-trail-mtb") {
    if ((ascent ?? 0) > 0 && (descent ?? 0) > 0) {
      whyParts.push("climbing loads the legs while technical descending also asks for trunk, back and grip control");
    } else if ((ascent ?? 0) > 0) {
      whyParts.push("logged climbing adds leg and aerobic demand alongside trail handling");
    } else {
      whyParts.push("trail riding combines pedaling with trunk, back and grip demand");
    }
  } else if (region.mode === "ride-downhill-mtb") {
    whyParts.push("lift-served or downhill time is technical load, not equivalent aerobic cycling volume");
  } else if (region.mode === "ski-alpine") {
    whyParts.push("alpine turns and braking add eccentric leg and core demand");
  } else if (region.mode === "ski-nordic") {
    whyParts.push("Nordic skiing carries aerobic full-body demand");
  } else if (region.mode === "ski-touring") {
    whyParts.push("touring climbs load the legs and core, with additional control on the descent");
  } else if (region.family === "paddle") {
    whyParts.push("paddling loads the back, shoulders, arms and trunk");
  } else if (region.family === "court") {
    whyParts.push("stop-start court and field play loads the legs and trunk");
  } else if (region.family === "snow") {
    whyParts.push("turns, balance and braking add eccentric leg and core demand");
  } else if (region.family === "combat") {
    whyParts.push("punching and footwork load the shoulders, arms and trunk");
  } else if (region.family === "climb") {
    whyParts.push("climbing loads the back, shoulders, forearms and grip");
  } else if (generic) {
    whyParts.push("a general activity read across the whole body");
  }
  return { intensity, load, why: whyParts.join(" and ") };
}

export function recentEnduranceImpacts(days = 3, date = localDateISO()): EnduranceImpact[] {
  return requestMemo(
    `recent_endurance_impacts:${days}:${date}`,
    () => recentEnduranceImpactsRead(days, date),
    copyDeep
  );
}

/**
 * One day's non-run endurance read as OUTINGS. A ride out to the trails, the loop and
 * the ride home arrive as three rows, and graded alone the short legs are light and
 * only the middle one counts. They are one exposure: every same-day effort of one load
 * family is summed, and the outing is `heavy` when any piece is, or when the pieces
 * together reach the family's own long bar and at least one was a real session (a
 * string of strolls never adds up to one). Runs are not here: a run keeps its own
 * grade and its own rules.
 */
interface EnduranceOuting {
  family: LoadFamily;
  /** The heaviest piece's own label ("trail MTB"). */
  label: string;
  minutes: number;
  pieces: number;
  heavy: boolean;
  /** At least one piece was a session in its own right (not every piece light). */
  real_session: boolean;
  regions: MuscleGroup[];
}

export function sameDayEnduranceOutings(date = localDateISO()): EnduranceOuting[] {
  const day = String(date).slice(0, 10);
  const byFamily = new Map<LoadFamily, EnduranceImpact[]>();
  for (const impact of recentEnduranceImpacts(1, day)) {
    if (String(impact.date).slice(0, 10) !== day || impact.family === "run") continue;
    const list = byFamily.get(impact.family);
    if (list) list.push(impact);
    else byFamily.set(impact.family, [impact]);
  }
  const outings: EnduranceOuting[] = [];
  for (const [family, pieces] of byFamily) {
    // recentEnduranceImpacts sorts heaviest first.
    const lead = pieces[0] as EnduranceImpact;
    const minutes = pieces.reduce((sum, p) => sum + (p.duration_min ?? 0), 0);
    const bar = modalityForLoadFamily(family)?.heavyMin ?? 0;
    const realSession = pieces.some((p) => p.load !== "light");
    const effort = pieces.some((p) => p.intensity !== "easy");
    const summedLong =
      pieces.length > 1 && bar > 0 && minutes >= bar && realSession && (effort || !lengthNeedsEffortFamily(family));
    outings.push({
      family,
      label: lead.label,
      minutes: Math.round(minutes),
      pieces: pieces.length,
      heavy: pieces.some((p) => p.load === "heavy") || summedLong,
      real_session: realSession,
      regions: [...new Set(pieces.flatMap((p) => p.regions))],
    });
  }
  return outings.sort((a, b) => Number(b.heavy) - Number(a.heavy) || b.minutes - a.minutes);
}

function recentEnduranceImpactsRead(days: number, date: string): EnduranceImpact[] {
  const today = String(date).slice(0, 10);
  const since = addDaysISO(today, -(Math.max(1, days) - 1)) ?? today;
  const dAgo = (iso: string): number => Math.max(0, daysBetweenISO(today, String(iso).slice(0, 10)) ?? 0);
  try {
    const acts = db.prepare(
      `SELECT a.id AS id, a.date AS date, a.type AS type, a.raw_text AS raw_text, a.notes AS notes,
              a.duration_min AS duration_min, a.distance_km AS distance_km,
              a.source AS source, a.external_id AS external_id, a.rpe AS rpe,
              ga.avg_hr AS avg_hr, COALESCE(ga.moving_min, ga.duration_min, a.duration_min) AS hr_minutes,
              ga.name AS g_name, ga.hr_zones_json AS zones,
              ga.structure_json AS structure, ga.laps_json AS laps,
              ga.te_label AS te_label, ga.aerobic_te AS ate, ga.anaerobic_te AS anate,
              ga.training_load AS training_load,
              ga.hr_zones_json AS hr_zones_json,
              ga.type AS garmin_type, ga.name AS garmin_name,
              ga.ascent_m AS ascent_m, ga.elevation_loss_m AS elevation_loss_m
         FROM activities a
         LEFT JOIN garmin_activities ga ON ga.activity_id = a.id
        WHERE a.date >= ? AND a.date <= ?
        ORDER BY a.date DESC, a.id DESC`
    ).all(since, today) as any[];
    // Every grade below reads ONE calendar day alone: a shadow pairs only with a row of
    // its own day, and the HR model and the run-length bars are the activity day's. So
    // a day grades the same in every window that holds it, and the dozens of windows one
    // request asks for (each morning of the six-week cross-training read, each day of the
    // harm ledger) grade each day once. Only `days_ago`, the one field relative to the
    // window, is stamped here. The key carries the day's row ids, so a day is never
    // answered from a window that held a different set of its rows.
    const byDay = new Map<string, any[]>();
    for (const a of acts) {
      const day = String(a.date).slice(0, 10);
      const rows = byDay.get(day);
      if (rows) rows.push(a);
      else byDay.set(day, [a]);
    }
    const impacts: EnduranceImpact[] = [];
    for (const [day, rows] of byDay) {
      const ids = rows.map((a) => a.id).join(",");
      const graded = requestMemo(`endurance_impacts_on:${day}:${ids}`, () => gradeEnduranceDay(rows), copyImpacts);
      for (const impact of graded) {
        impact.days_ago = dAgo(impact.date);
        impacts.push(impact);
      }
    }
    return impacts.sort((a, b) => {
      const weight = { heavy: 0, moderate: 1, light: 2 };
      return weight[a.load] - weight[b.load] || a.days_ago - b.days_ago;
    });
  } catch {
    return [];
  }
}

// The walk modality also carries golf and the stair machines: each is named as itself.
function walkModalityName(a: { type?: unknown; raw_text?: unknown; garmin_name?: unknown }): string {
  const word = walkOrHikeWord(a.type, a.raw_text, a.garmin_name);
  if (word) return word;
  return isGenericActivityType(a.type) ? "walk" : String(a.type).toLowerCase().replace(/[_-]+/g, " ").trim();
}

function copyImpacts(impacts: EnduranceImpact[]): EnduranceImpact[] {
  return impacts.map((impact) => ({ ...impact, regions: [...impact.regions] }));
}

// One day's rows (recentEnduranceImpactsRead's order) graded, `days_ago` left at 0.
function gradeEnduranceDay(acts: any[]): EnduranceImpact[] {
  // The personal model per day, read once and only when a run with heart rate is
  // there to judge (run-intensity.ts).
  const models = new Map<string, HrModel | null>();
  const modelFor = (date: string) => () => {
    if (!models.has(date)) models.set(date, usablePersonalHrModel(date));
    return models.get(date) ?? null;
  };
  const lengthBars = new Map<string, RunLengthBars>();
  const barsFor = (date: string, region: EnduranceModality): RunLengthBars => {
    if (!lengthBars.has(date)) lengthBars.set(date, runLengthBars(date, { min: region.heavyMin, km: region.heavyKm }));
    return lengthBars.get(date) as RunLengthBars;
  };
  // A hand-logged shadow of a synced effort is one endurance dose, not two legs
  // of residual for the same run.
  return withoutShadowActivities(acts)
    .map((a): EnduranceImpact | null => {
      const region = matchEnduranceModality(
        String(a.type || ""),
        `${a.raw_text || ""} ${a.notes || ""} ${a.garmin_type || ""} ${a.garmin_name || ""}`,
      );
      if (!region) return null;
      const dur = a.duration_min != null ? Number(a.duration_min) : null;
      const km = a.distance_km != null ? Number(a.distance_km) : null;
      const ate = a.ate != null ? Number(a.ate) : null;
      const anate = a.anate != null ? Number(a.anate) : null;
      const trainingLoad = a.training_load != null ? Number(a.training_load) : null;
      const ascent = a.ascent_m != null ? Number(a.ascent_m) : null;
      const descent = a.elevation_loss_m != null ? Number(a.elevation_loss_m) : null;
      const z45 = z45Seconds(a.hr_zones_json);
      const load = classifyImpactLoad(
        region,
        dur,
        km,
        ate,
        anate,
        trainingLoad,
        a.te_label ?? null,
        z45,
        Number.isFinite(ascent) ? ascent : null,
        Number.isFinite(descent) ? descent : null,
        (() => {
          const statedEasy = isStatedEasyRpe(a.rpe);
          const day = String(a.date).slice(0, 10);
          return {
            run_length: region.mode === "run" ? { bars: barsFor(day, region), date: day } : null,
            stated_easy: statedEasy,
            rpe: a.rpe,
            personal:
              statedEasy || region.mode !== "run"
                ? null
                : personalRunReadForRow({ ...a, type: "run" }, modelFor(String(a.date).slice(0, 10))),
          };
        })(),
      );
      const detail = durPhrase(dur, km);
      const aerobicVolume =
        region.loadCharacter === "technical-eccentric" || region.loadCharacter === "eccentric"
          ? "limited"
          : region.loadCharacter === "mixed-terrain"
            ? "mixed"
            : "full";
      return {
        activity_id: a.id != null && Number.isFinite(Number(a.id)) ? Number(a.id) : null,
        date: String(a.date),
        days_ago: 0,
        type: String(a.type || region.label),
        label: region.mode === "walk" ? walkModalityName(a) : region.label,
        family: region.family,
        known_sport: region.family !== "whole_body",
        duration_min: Number.isFinite(dur) ? dur : null,
        distance_km: Number.isFinite(km) ? km : null,
        aerobic_te: Number.isFinite(ate) ? ate : null,
        anaerobic_te: Number.isFinite(anate) ? anate : null,
        training_load: Number.isFinite(trainingLoad) ? trainingLoad : null,
        ascent_m: Number.isFinite(ascent) ? ascent : null,
        elevation_loss_m: Number.isFinite(descent) ? descent : null,
        intensity: load.intensity,
        load: load.load,
        stated_easy: isStatedEasyRpe(a.rpe),
        load_character: region.loadCharacter,
        aerobic_volume: aerobicVolume,
        regions: region.regions,
        detail,
        why: load.why,
        heavy_ratio: Math.max(
          1,
          dur != null && region.heavyMin > 0 ? dur / region.heavyMin : 0,
          km != null && region.heavyKm > 0 ? km / region.heavyKm : 0
        ),
      };
    })
    .filter((x): x is EnduranceImpact => !!x);
}

// ---- the temporal muscle model: a per-group decaying residual ---------------
// Fatigue used to be a BOOLEAN with a cliff — `sets >= 4` inside a 2-day window —
// so a muscle was equally smoked by 4 sets and by 30, and went from smoked to
// fresh at midnight on an arbitrary day. Every decision downstream inherited that
// flatness. The residual replaces it with a DOSE that decays:
//
//   residual(group) = Σ_days  dose(day) × 0.5 ^ (hours_since / half_life(group))
//
// * DOSE is measured in "one heavy session" units, so it is comparable across
//   groups and modalities. For strength that is effective working sets (shared
//   effectiveVolumeByGroup — warmups excluded, RIR-weighted, indirect credit at
//   half) over HEAVY_SETS. Raw rows are NEVER re-counted here.
// * HALF-LIFE is per group (exercise-canon.MUSCLE_RECOVERY_HALF_LIFE_H), so a
//   hamstring day still reads loaded on Wednesday while rear delts do not.
// * The residual is INTERNAL. It is a float, and the no-scores law means it never
//   reaches an athlete surface — consumers read the BANDS (fresh / loaded /
//   saturated) and speak in plain muscle words.
export const RESIDUAL_LOOKBACK_DAYS = 7; // ~3 half-lives of the slowest group; older work contributes <0.1

// Band thresholds on the residual, in heavy-session units.
//
// SATURATED (0.75) is calibrated to REPRODUCE the old `sets >= HEAVY_SETS` bar at
// the boundary. The old rule counted RAW logged rows, warmups included; effective
// volume excludes the ramp-up, so a typical "4 logged sets" day is ~3 effective
// working sets = 0.75 of a heavy dose. Same-day work therefore crosses at the same
// place it always did, while yesterday's work now crosses it only for the slower
// groups — which is the correction this model exists to make.
export const SATURATED_RESIDUAL = 0.75;
export const LOADED_RESIDUAL = 0.35; // still carrying real work; not a reason to hold load

// An endurance effort's dose on each region the modality loads, scaled by the
// modality's own regionWeights (heavy-load.ENDURANCE_MODALITIES) so a region the
// sport only holds steady is not credited like a prime mover. A "light" effort
// only counts when it clears isLoadRelevantEnduranceImpact — a casual walk is not
// a dose on anything.
const ENDURANCE_DOSE: Record<EnduranceImpact["load"], number> = { heavy: 1, moderate: 0.6, light: 0.25 };

// A heavy effort scales past one session-equivalent by how far it went past the
// modality's own heavy bar, capped so a single enormous day cannot dominate the
// whole week's picture. Sub-heavy efforts do not scale — they sit below the bar by
// definition, and inflating them would re-introduce the flatness this replaces.
const MAX_ENDURANCE_MAGNITUDE = 2.5;

// A light effort of a family the legacy table never knew (a light whole-body
// activity, a short snow session, a few rounds on the bag) still lays down its small light dose once it ran
// an ordinary length: decision 2026-10-04, no logged activity is ever nothing.
function lightGenericCounts(impact: EnduranceImpact): boolean {
  const generic = impact.family === "whole_body" || impact.family === "climb";
  if (!generic && impact.family !== "snow" && impact.family !== "combat") return false;
  return (
    (impact.duration_min != null && impact.duration_min >= CARDIO_GRADE.moderateMin) ||
    (impact.distance_km != null && impact.distance_km >= CARDIO_GRADE.moderateKm)
  );
}

export function enduranceDose(impact: EnduranceImpact): number {
  const base = ENDURANCE_DOSE[impact.load];
  if (!(base > 0)) return 0;
  if (impact.load === "light" && !isLoadRelevantEnduranceImpact(impact) && !lightGenericCounts(impact)) return 0;
  if (impact.load !== "heavy") return base;
  const ratio = Number.isFinite(impact.heavy_ratio) ? Math.max(1, impact.heavy_ratio) : 1;
  return base * Math.min(ratio, MAX_ENDURANCE_MAGNITUDE);
}

// How much one logged set loads RECOVERY, by reps in reserve. ≤3 RIR (and an absent RIR,
// which is not ease) count in full, exactly as setEffortWeight; a set left far from
// failure is a light stimulus, lighter here than it is for volume: RIR 4 half, RIR 5+ a quarter.
export function acuteEffortWeight(rir: number | null | undefined): number {
  const r = plausibleRir(rir);
  if (r == null || r <= 3) return 1;
  return r < 5 ? 0.5 : 0.25;
}

export type AcuteBand = "fresh" | "loaded" | "saturated";

export interface MuscleResidual {
  group: MuscleGroup;
  residual: number; // INTERNAL — never rendered
  band: AcuteBand;
  bar: number; // INTERNAL — this group's own saturation bar (saturationBar(habitual)), never rendered
  strength: number; // residual contributed by logged sets
  endurance: number; // residual contributed by endurance regions
  half_life_h: number;
  last_date: string | null;
  days_ago: number | null;
  source: "strength" | "endurance" | "both" | "none";
  activity: string | null;
  detail: string;
}

export function residualBand(residual: number): AcuteBand {
  if (residual >= SATURATED_RESIDUAL) return "saturated";
  if (residual >= LOADED_RESIDUAL) return "loaded";
  return "fresh";
}

// ---- saturation is relative to the athlete's own normal ----------------------
// An absolute bar read a hybrid athlete's ORDINARY morning as saturated: someone
// who runs most days carries a leg residual of well over one session every day, so
// legs were "recovering" on nearly every lifting morning and lower days were
// adapted away for weeks. The gate now asks "is this group carrying clearly MORE
// than it usually does": saturated at HABITUAL_SATURATION_MULTIPLE × the group's
// median morning residual over the last HABITUAL_WINDOW_DAYS, never below the
// absolute SATURATED_RESIDUAL (a lifter with no endurance habit reads exactly as
// before), and never above SATURATED_CEILING, so a baseline that creeps up with the
// training cannot hide a genuine spike. LOADED stays absolute — it only softens.
export const HABITUAL_WINDOW_DAYS = 28;
export const HABITUAL_SATURATION_MULTIPLE = 1.35;
export const SATURATED_CEILING = 2.0;

// How far over its own bar a saturated group has to sit before the work should
// MOVE rather than be held. Just over the bar is the athlete's ordinary hybrid week
// with one more session on it: the day's lifts stay and hold load (composition's
// `muscle_saturated` hold already does that). Only a deep residual swaps a plan day
// or re-points a slot to another area — otherwise a hair's margin on a quad residual
// turned a whole week's lower days into repeats of the upper ones.
export const DEEP_SATURATION_MULTIPLE = 1.25;

export function saturationBar(habitual: number): number {
  const scaled = HABITUAL_SATURATION_MULTIPLE * (Number.isFinite(habitual) ? habitual : 0);
  return Math.min(SATURATED_CEILING, Math.max(SATURATED_RESIDUAL, scaled));
}

function relativeBand(residual: number, habitual: number): AcuteBand {
  if (residual >= saturationBar(habitual)) return "saturated";
  if (residual >= LOADED_RESIDUAL) return "loaded";
  return "fresh";
}

// Decay one dose laid down `daysAgo` days back. Logged sets carry a date, not a
// clock time, so a day is 24 h and today's work has not decayed at all.
function decayFactor(daysAgo: number, halfLifeH: number): number {
  const hours = Math.max(0, daysAgo) * 24;
  return 0.5 ** (hours / Math.max(1, halfLifeH));
}

interface DatedDose {
  group: MuscleGroup;
  date: string;
  dose: number;
  half_life_h: number;
}

// The decaying residual per canonical group. Pure-ish (reads logged sets +
// activities); null-safe — any read problem yields an empty map, never a throw.
// One read covers the lookback AND the habitual window, so the athlete's baseline
// costs no extra queries.
export function muscleResidual(
  days = RESIDUAL_LOOKBACK_DAYS,
  date = localDateISO()
): Map<MuscleGroup, MuscleResidual> {
  return requestMemo(`muscle_residual:${days}:${date}`, () => muscleResidualRead(days, date), copyDeep);
}

function muscleResidualRead(days: number, date: string): Map<MuscleGroup, MuscleResidual> {
  const today = String(date).slice(0, 10);
  const lookback = Math.max(1, days);
  const since = addDaysISO(today, -(lookback - 1)) ?? today;
  const readSince = addDaysISO(today, -(lookback + HABITUAL_WINDOW_DAYS - 1)) ?? since;
  const dAgo = (iso: string): number => Math.max(0, daysBetweenISO(today, String(iso).slice(0, 10)) ?? 0);

  const acc = new Map<
    MuscleGroup,
    { strength: number; endurance: number; last: string | null; activity: string | null; detail: string }
  >();
  const touch = (g: MuscleGroup, when: string) => {
    const cur = acc.get(g) ?? { strength: 0, endurance: 0, last: null, activity: null, detail: "" };
    if (!cur.last || when > cur.last) cur.last = when;
    acc.set(g, cur);
    return cur;
  };
  const doses: DatedDose[] = [];

  // ---- strength: effective working volume per DAY, then decayed -------------
  try {
    const rows = db
      .prepare(
        `SELECT e.muscle_group AS muscle_group, e.name AS exercise, s.date AS date,
                ls.weight AS weight, ls.reps AS reps, ls.rir AS rir
           FROM logged_sets ls JOIN exercises e ON e.id = ls.exercise_id
           JOIN sessions s ON s.id = ls.session_id
          WHERE s.date >= ? AND s.date <= ?`
      )
      .all(readSince, today) as any[];
    const byDate = new Map<string, VolumeSet[]>();
    for (const r of rows) {
      const d = String(r.date).slice(0, 10);
      const bucket = byDate.get(d);
      if (bucket) bucket.push(r as VolumeSet);
      else byDate.set(d, [r as VolumeSet]);
    }
    for (const [day, sets] of byDate) {
      // ONE effective-volume truth, per day so each day's dose decays on its own.
      for (const [group, volume] of effectiveVolumeByGroup(sets, acuteEffortWeight)) {
        if (isMobility(group)) continue;
        const halfLife = recoveryHalfLifeHours(group);
        if (halfLife == null) continue;
        const dose = volume.sets / HEAVY_SETS;
        if (!(dose > 0)) continue;
        doses.push({ group, date: day, dose, half_life_h: halfLife });
        if (day < since) continue;
        touch(group, day).strength += dose * decayFactor(dAgo(day), halfLife);
      }
    }
  } catch {
    // Missing/older tables: stay quiet, exactly as recentMuscleLoad always has.
  }

  // ---- endurance: regional contributions, same decay ------------------------
  for (const impact of recentEnduranceImpacts(lookback + HABITUAL_WINDOW_DAYS, today)) {
    const base = enduranceDose(impact);
    if (!(base > 0)) continue;
    const modality = ENDURANCE_MODALITIES.find((m) => m.label === impact.label);
    for (const group of impact.regions) {
      if (isMobility(group)) continue;
      const halfLife = recoveryHalfLifeHours(group);
      if (halfLife == null) continue;
      const dose = base * (modality ? regionWeight(modality, group) : 1);
      if (!(dose > 0)) continue;
      doses.push({ group, date: impact.date, dose, half_life_h: halfLife });
      if (impact.date < since) continue;
      const cur = touch(group, impact.date);
      cur.endurance += dose * decayFactor(impact.days_ago, halfLife);
      // Name the endurance effort a consumer can blame — which is NOT simply the
      // most recent one. recentEnduranceImpacts arrives heaviest-first and only
      // then by recency, and `cur.last` already counts strength days, so the
      // heaviest effort takes the name whenever something more recent touched the
      // group, and otherwise it passes to whichever effort last matched the
      // running-latest date.
      if (!cur.activity || impact.date >= (cur.last ?? impact.date)) {
        cur.activity = impact.label;
        cur.detail = impact.detail;
      }
    }
  }

  const habitual = habitualMorningResidual(doses, today, lookback);
  const out = new Map<MuscleGroup, MuscleResidual>();
  for (const [group, v] of acc) {
    const residual = v.strength + v.endurance;
    const source: MuscleResidual["source"] =
      v.strength > 0 && v.endurance > 0 ? "both" : v.strength > 0 ? "strength" : v.endurance > 0 ? "endurance" : "none";
    out.set(group, {
      group,
      residual,
      band: relativeBand(residual, habitual.get(group) ?? 0),
      bar: saturationBar(habitual.get(group) ?? 0),
      strength: v.strength,
      endurance: v.endurance,
      half_life_h: recoveryHalfLifeHours(group) ?? 0,
      last_date: v.last,
      days_ago: v.last ? dAgo(v.last) : null,
      source,
      activity: v.activity,
      detail: v.detail,
    });
  }
  return out;
}

// The median MORNING residual per group over the habitual window: for each of the
// previous HABITUAL_WINDOW_DAYS mornings, the work dated before that morning within
// the lookback, decayed to it. A morning with nothing on a group counts as zero, so
// an occasional hard day does not become the athlete's "normal".
function habitualMorningResidual(doses: DatedDose[], today: string, lookback: number): Map<MuscleGroup, number> {
  const samples = new Map<MuscleGroup, number[]>();
  for (let k = 1; k <= HABITUAL_WINDOW_DAYS; k++) {
    const morning = addDaysISO(today, -k);
    if (!morning) continue;
    const perGroup = new Map<MuscleGroup, number>();
    for (const d of doses) {
      const ago = daysBetweenISO(morning, d.date);
      if (ago == null || ago < 1 || ago > lookback) continue;
      perGroup.set(d.group, (perGroup.get(d.group) ?? 0) + d.dose * decayFactor(ago, d.half_life_h));
    }
    for (const [group, value] of perGroup) {
      const arr = samples.get(group) ?? [];
      arr.push(value);
      samples.set(group, arr);
    }
  }
  const out = new Map<MuscleGroup, number>();
  for (const [group, arr] of samples) {
    while (arr.length < HABITUAL_WINDOW_DAYS) arr.push(0);
    arr.sort((x, y) => x - y);
    out.set(group, arr[Math.floor(HABITUAL_WINDOW_DAYS / 2)]);
  }
  return out;
}

// ---- acuteGate: the ONE acute-recovery question every consumer asks ---------
// Four call sites used to ask it four different ways — `rl?.heavy` alone, `heavy
// && days_ago <= 2`, `heavy && days_ago <= 1`, and a bare `heavy` inside the
// progression brake — so the same muscle could be "recovering" to the plan-day
// picker and "fresh" to the balance card on the same morning. They all read this
// now, and two surfaces that never asked at all (forwardLook, weekAheadPlan) ask
// it too.
export interface AcuteGateReading {
  group: MuscleGroup;
  band: AcuteBand;
  residual: number; // INTERNAL — never rendered
  bar: number; // INTERNAL — this group's own saturation bar, never rendered
  // The shared gate: this group carries close to a full session's worth of
  // undissipated work. Do not add load to it, and do not call it "due" today.
  saturated: boolean;
  // Saturated AND at least DEEP_SATURATION_MULTIPLE × its bar: the work should move,
  // not merely hold. A saturated-but-not-deep group keeps its slot at held load.
  deep: boolean;
  last_date: string | null;
  days_ago: number | null;
  source: MuscleResidual["source"];
  activity: string | null;
  detail: string;
}

const FRESH_GATE: Omit<AcuteGateReading, "group"> = {
  band: "fresh",
  residual: 0,
  bar: saturationBar(0),
  saturated: false,
  deep: false,
  last_date: null,
  days_ago: null,
  source: "none",
  activity: null,
  detail: "",
};

// Read the gate for one group. Pass a residual map computed once when gating a
// whole list — the map is a couple of queries, and callers in a loop should not
// repeat them.
export function acuteGate(
  group: MuscleGroup | string,
  date = localDateISO(),
  residuals?: Map<MuscleGroup, MuscleResidual>
): AcuteGateReading {
  const canonical = canonicalGroup(group) ?? null;
  if (!canonical) return { group: group as MuscleGroup, ...FRESH_GATE };
  const map = residuals ?? muscleResidual(RESIDUAL_LOOKBACK_DAYS, date);
  const r = map.get(canonical);
  if (!r) return { group: canonical, ...FRESH_GATE };
  return {
    group: canonical,
    band: r.band,
    residual: r.residual,
    bar: r.bar,
    saturated: r.band === "saturated",
    deep: r.band === "saturated" && r.residual >= r.bar * DEEP_SATURATION_MULTIPLE,
    last_date: r.last_date,
    days_ago: r.days_ago,
    source: r.source,
    activity: r.activity,
    detail: r.detail,
  };
}

// Gates for every group carrying any residual, for callers that filter a list.
export function acuteGates(date = localDateISO()): Map<MuscleGroup, AcuteGateReading> {
  const residuals = muscleResidual(RESIDUAL_LOOKBACK_DAYS, date);
  const out = new Map<MuscleGroup, AcuteGateReading>();
  for (const group of residuals.keys()) out.set(group, acuteGate(group, date, residuals));
  return out;
}

// The athlete-facing / prompt-facing gate: saturated groups only, with the INTERNAL
// residual/bar stripped. Callers that need the float read acuteGate() directly.
export type AcuteGatePublic = Omit<AcuteGateReading, "residual" | "bar" | "deep">;

// What the Train overview (and MCP) consume: the recency window PLUS any group the
// gate is still holding, so a Saturday ride still reads recovering on Monday even
// though it sits outside the default 2-day list. `saturated` is the acuteGate
// answer — consumers must not re-derive it from days_ago + heavy.
export interface MuscleLoadGroup {
  group: MuscleGroup;
  last_date: string | null;
  days_ago: number | null;
  heavy: boolean;
  saturated: boolean;
  band: AcuteBand;
  source: MuscleResidual["source"];
  activity: string | null;
  detail: string;
}

export interface MuscleLoadPayload {
  days: number;
  groups: MuscleLoadGroup[];
}

export function muscleLoadPayload(days = 2, date = localDateISO()): MuscleLoadPayload {
  const window = Math.max(1, Math.min(7, Number(days) || 2));
  const recent = recentMuscleLoad(window, date);
  const gates = acuteGates(date);
  const groups: MuscleLoadGroup[] = [];
  const seen = new Set<MuscleGroup>();
  for (const [group, load] of recent) {
    const gate = gates.get(group);
    groups.push({
      group,
      last_date: load.last_date,
      days_ago: load.days_ago,
      heavy: load.heavy,
      saturated: gate?.saturated === true,
      band: gate?.band ?? residualBand(0),
      source: load.source,
      activity: load.activity,
      detail: load.detail,
    });
    seen.add(group);
  }
  for (const [group, gate] of gates) {
    if (!gate.saturated || seen.has(group)) continue;
    groups.push({
      group,
      last_date: gate.last_date,
      days_ago: gate.days_ago,
      heavy: true,
      saturated: true,
      band: gate.band,
      source: gate.source,
      activity: gate.activity,
      detail: gate.detail,
    });
  }
  return { days: window, groups };
}

// Drop the groups a "due" list should not be naming today, because they are still
// carrying the work that made them tired. Volume balance answers "has this group
// had enough work lately" over two WEEKS; the gate answers "can it take work
// today". Both can be true at once — a group can be genuinely under-trained AND
// flattened by yesterday's long run — and telling the athlete to go train it in
// that state is the connected read failing. Fail-soft: a read problem leaves the
// list exactly as it was rather than silently emptying the surface.
// `alsoLoaded` additionally drops a group still in the LOADED band — for a surface
// that reads as "train this next" (the Brief's forward line), where "chest due" the
// morning after a bench session contradicts the next-day pick.
export function suppressSaturatedDue(due: string[], date = localDateISO(), alsoLoaded = false): string[] {
  if (!Array.isArray(due) || !due.length) return [];
  try {
    const gates = acuteGates(date);
    const kept = due.filter((g) => {
      const canonical = canonicalGroup(g);
      const gate = canonical ? gates.get(canonical) : undefined;
      return !(gate?.saturated || (alsoLoaded && gate?.band === "loaded"));
    });
    return kept;
  } catch {
    return due;
  }
}

// ---- strengthLegLoad: what the LIFTING has left in the running legs ---------
// The run builder's mirror of the strength side's autoregulation brake. Endurance
// load already reaches strength decisions in real time through acuteGate; the reverse
// direction was a static calendar lookup (the plan's fixed leg-day weekday slots), so
// a long run could be sized and placed with no idea that the legs had squatted heavy
// twice since Friday.
//
// It reads the STRENGTH-sourced share of the residual ON PURPOSE, not the total. The
// run builder can already see its own lane from every angle — the volume anchor is
// last week's real mileage, `spiking` reads the endurance ACWR, and the recovery gates
// read the wearable — so folding the athlete's own running back in as a second reason
// to hold would double-count it, and a runner training normally would then have every
// build week deferred by the running that earned it. What the run builder genuinely
// cannot see is the other lane. That is what this answers.
//
// The prime movers are the run modality's own regions (heavy-load.ENDURANCE_MODALITIES)
// MINUS core: core is loaded by nearly everything, recovers on its own clock, and is
// never the tissue that decides whether a long run is a good idea.
export const RUN_PRIME_GROUPS: readonly MuscleGroup[] = ["quads", "hamstrings", "glutes", "calves"];

export interface StrengthLegLoad {
  /** The COMPOSITE band across the prime movers — not any single group's band. */
  band: AcuteBand;
  /** The shared bar: the legs are carrying a real lower-body session, not an accessory. */
  saturated: boolean;
  saturated_groups: MuscleGroup[];
  loaded_groups: MuscleGroup[];
  /** False when no lifting has touched a running muscle at all — absence is neutral. */
  has_data: boolean;
}

export const NO_LEG_LOAD: StrengthLegLoad = {
  band: "fresh",
  saturated: false,
  saturated_groups: [],
  loaded_groups: [],
  has_data: false,
};

export function strengthLegLoad(
  date = localDateISO(),
  residuals?: Map<MuscleGroup, MuscleResidual>
): StrengthLegLoad {
  let map: Map<MuscleGroup, MuscleResidual>;
  try {
    map = residuals ?? muscleResidual(RESIDUAL_LOOKBACK_DAYS, date);
  } catch {
    return NO_LEG_LOAD;
  }
  const saturated_groups: MuscleGroup[] = [];
  const loaded_groups: MuscleGroup[] = [];
  for (const group of RUN_PRIME_GROUPS) {
    const strength = map.get(group)?.strength ?? 0;
    if (!(strength > 0)) continue;
    const band = residualBand(strength);
    if (band === "saturated") saturated_groups.push(group);
    else if (band === "loaded") loaded_groups.push(group);
  }
  // SATURATED wants one group at the full-session bar AND a second carrying real work —
  // that is a leg day (a squat saturates the quads and leaves the glutes and hamstrings
  // loaded), where one group alone is an accessory block and no reason to shrink a long
  // run. Anything else that is carrying work at all reads LOADED, which nudges placement
  // but defers nothing.
  const carrying = saturated_groups.length + loaded_groups.length;
  const band: AcuteBand =
    saturated_groups.length >= 1 && carrying >= 2 ? "saturated" : carrying >= 1 ? "loaded" : "fresh";
  return {
    band,
    saturated: band === "saturated",
    saturated_groups,
    loaded_groups,
    has_data: carrying > 0,
  };
}

// The groups a deferral sentence names, in plain words: "your quads and glutes".
// Deliberately not loadPhrase(): that names the single most recent thing that touched
// the group, which for a hybrid athlete is often a run — and a run is exactly what this
// read is NOT about.
export function legLoadGroupsPhrase(load: StrengthLegLoad): string {
  const groups = [...load.saturated_groups, ...load.loaded_groups];
  if (!groups.length) return "your legs";
  if (groups.length === 1) return `your ${groups[0]}`;
  return `your ${groups.slice(0, -1).join(", ")} and ${groups[groups.length - 1]}`;
}

// Which groups were touched in the last `days`, and what shape that work was in.
// The WINDOW here still scopes what gets REPORTED (last_date / days_ago / source /
// activity are recency facts about the near past), but `heavy` is no longer a raw
// set count inside that window — it is the saturated band of the decaying residual,
// which looks back further and forgets at each group's own rate. So a group can be
// listed as trained yesterday and still read fresh, which the old cliff could not
// express.
//
// This record is spread whole into the coach context as `recent_load`, so it must
// carry NO internal magnitude — a consumer that needs the depth behind `heavy`
// reads acuteGate()/muscleResidual() directly rather than having the float ride
// along into every training prompt.
export function recentMuscleLoad(days = 2, date = localDateISO()): Map<MuscleGroup, RecentLoad> {
  const out = new Map<MuscleGroup, RecentLoad>();
  const today = String(date).slice(0, 10);
  const since = addDaysISO(today, -(Math.max(1, days) - 1)) ?? today;
  const dAgo = (iso: string): number => Math.max(0, daysBetweenISO(today, String(iso).slice(0, 10)) ?? 0);
  const residuals = muscleResidual(RESIDUAL_LOOKBACK_DAYS, today);
  const bump = (g: MuscleGroup, when: string, src: "strength" | "endurance", activity: string | null, detail: string) => {
    const heavy = residuals.get(g)?.band === "saturated";
    const prev = out.get(g);
    if (!prev) {
      out.set(g, { group: g, last_date: when, days_ago: dAgo(when), heavy, source: src, activity, detail });
      return;
    }
    // The name always describes the MOST RECENT contributor: a newer one takes it
    // (a newer strength day clears an endurance name to null), an older one never
    // does, and on the same date an endurance effort names the group when nothing
    // has yet — impacts arrive heaviest-first, so the heavier same-day effort keeps it.
    const newer = when > prev.last_date;
    const sameDay = when === prev.last_date;
    const takeName = newer || (sameDay && src === "endurance" && !prev.activity);
    out.set(g, {
      group: g,
      last_date: newer ? when : prev.last_date,
      days_ago: Math.min(prev.days_ago, dAgo(when)),
      heavy,
      source: prev.source === src ? src : "both",
      activity: takeName ? activity : prev.activity,
      detail: takeName ? detail : prev.detail,
    });
  };

  try {
    const sets = db.prepare(
      `SELECT e.muscle_group AS mg, e.name AS name, s.date AS date
         FROM logged_sets ls JOIN exercises e ON e.id = ls.exercise_id
         JOIN sessions s ON s.id = ls.session_id
        WHERE s.date >= ? AND s.date <= ?`
    ).all(since, today) as any[];
    const tally = new Map<MuscleGroup, { last: string }>();
    for (const r of sets) {
      const group = canonicalGroup(r.mg) ?? classifyMuscleGroup(r.name);
      if (!group || isMobility(group)) continue;
      const cur = tally.get(group) ?? { last: String(r.date) };
      if (String(r.date) > cur.last) cur.last = String(r.date);
      tally.set(group, cur);
    }
    for (const [group, v] of tally) bump(group, v.last, "strength", null, "");
  } catch {
    // Missing/older tables: stay quiet.
  }

  for (const impact of recentEnduranceImpacts(days, today)) {
    for (const group of impact.regions) {
      bump(group, impact.date, "endurance", impact.label, impact.detail);
    }
  }

  return out;
}

// What loaded this group, in plain words. Reads either shape — the recency record
// or the acute gate — since both carry the same four facts a sentence needs.
export function loadPhrase(rl: RecentLoad | AcuteGateReading): string {
  const when = rl.days_ago == null ? "recently" : whenWord(rl.days_ago);
  if (rl.activity) return `your ${rl.detail ? `${rl.detail} ` : ""}${rl.activity} ${when}`;
  return `the hard ${rl.group} work you did ${when}`;
}
