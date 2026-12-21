// Calm post-activity debrief for Today + Ask ("How was my run / session?").
//
// Synthesizes a completed run (distance in `athleteUnits().distance`, duration, pace,
// avg HR vs recent typical easy/quality runs, vs planned run, week progress) and/or a
// finished strength session (sets, highlights, comparable working load) into 2-3 calm,
// factual lines without scores or clinical claims.
import { db } from "../../db.js";
import { athleteUnits } from "../../repo/settings.js";
import {
  type AthleteUnits,
  dateWords,
  distanceOfWords,
  distanceWords,
  loadChangeWords,
  loadWords,
  weightWords,
} from "../../repo/display-words.js";
import { canonicalEnduranceSport, walkOrHikeWord } from "../../repo/endurance-sports.js";
import { flexibleTrainingAgenda } from "../../repo/flexible-training-agenda.js";
import { recentCardioRead, type RecentCardioRow } from "../../repo/recent-cardio.js";
import { getSessionByDate, sessionHighlights } from "../../repo/sessions.js";
import { localDateISO } from "../../repo/shared.js";
import { sessionWorkingLoad, type WorkingLoadSet } from "../../repo/working-load.js";
import { runComplianceRead } from "./run-compliance-read.js";

export interface RunDebriefComparison {
  typical_hr: number | null;
  hr_delta: number | null;
  hr_bucket: "easy" | "quality" | "recent" | null;
  sample_count: number;
  planned_distance: string | null;
  week_progress: string | null;
}

export interface RunDebrief {
  activity_id: number;
  title: string;
  sport: string;
  distance: string | null;
  duration_min: number | null;
  pace: string | null;
  avg_hr: number | null;
  personal_effort: "easy" | "steady" | "quality" | null;
  stated_easy: boolean;
  summary_line: string;
  comparison_line: string | null;
  comparison: RunDebriefComparison;
}

export interface StrengthDebriefHighlight {
  exercise: string;
  working_load: string | null;
  delta_label: string | null;
  prev_date: string | null;
  pr_label: string | null;
}

export interface StrengthDebrief {
  session_id: number;
  title: string;
  sets_count: number;
  exercises_count: number;
  duration_min: number | null;
  tonnage_words: string | null;
  summary_line: string;
  highlight_line: string | null;
  highlights: StrengthDebriefHighlight[];
}

export interface ActivityDebrief {
  date: string;
  units: AthleteUnits;
  headline: string;
  lines: string[];
  run: RunDebrief | null;
  strength: StrengthDebrief | null;
  remaining_planned: string | null;
  ask_prompt: string;
  ask_context: { kind: "today"; label: string; promptContext: string };
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function pickPrimaryCardio(rows: RecentCardioRow[], date: string): RecentCardioRow | null {
  const todayRows = rows.filter((row) => row.date === date);
  if (!todayRows.length) return null;
  return todayRows.find((row) => canonicalEnduranceSport(row.type).key === "run") ?? todayRows[0];
}

function typicalHrComparison(
  todayRow: RecentCardioRow,
  allRows: RecentCardioRow[],
  date: string
): { typical_hr: number | null; hr_delta: number | null; hr_bucket: "easy" | "quality" | "recent" | null; sample_count: number } {
  const hr = todayRow.avg_hr != null && todayRow.avg_hr > 0 ? Math.round(todayRow.avg_hr) : null;
  if (hr == null || canonicalEnduranceSport(todayRow.type).key !== "run") {
    return { typical_hr: null, hr_delta: null, hr_bucket: null, sample_count: 0 };
  }
  const priorRuns = allRows.filter(
    (row) => row.date < date && canonicalEnduranceSport(row.type).key === "run" && row.avg_hr != null && row.avg_hr > 0
  );
  if (priorRuns.length < 2) {
    return { typical_hr: null, hr_delta: null, hr_bucket: null, sample_count: priorRuns.length };
  }
  const isEasy = todayRow.personal_effort === "easy" || todayRow.stated_easy;
  const isQuality = !isEasy && todayRow.personal_effort === "quality";
  const bucketRows = isEasy
    ? priorRuns.filter((row) => row.personal_effort === "easy" || row.stated_easy)
    : isQuality
      ? priorRuns.filter((row) => row.personal_effort === "quality")
      : [];
  const useBucket = bucketRows.length >= 2;
  const pool = useBucket ? bucketRows : priorRuns;
  const hrBucket: "easy" | "quality" | "recent" = useBucket ? (isEasy ? "easy" : "quality") : "recent";
  const typical_hr = Math.round(pool.reduce((sum, row) => sum + Number(row.avg_hr), 0) / pool.length);
  return {
    typical_hr,
    hr_delta: hr - typical_hr,
    hr_bucket: hrBucket,
    sample_count: pool.length,
  };
}

function buildRunDebrief(
  date: string,
  units: AthleteUnits,
  agenda: ReturnType<typeof flexibleTrainingAgenda> | null
): RunDebrief | null {
  const recent = safe(() => recentCardioRead(date, 28), null);
  const row = recent ? pickPrimaryCardio(recent.rows, date) : null;
  if (!row) return null;

  const sport = canonicalEnduranceSport(row.type).key;
  const named = sport === "run" ? "Run" : (walkOrHikeWord(row.type, row.title) ?? row.type);
  const said = row.title || named;
  const title = said.charAt(0).toUpperCase() + said.slice(1);
  const distance = row.distance_km != null && row.distance_km > 0 ? distanceWords(row.distance_km, units.distance) : row.distance;
  const duration_min = row.duration_min != null && row.duration_min > 0 ? Math.round(row.duration_min) : null;
  const avg_hr = row.avg_hr != null && row.avg_hr > 0 ? Math.round(row.avg_hr) : null;

  const isRun = sport === "run";
  const hrCmp = typicalHrComparison(row, recent!.rows, date);
  const matchedIntent = isRun
    ? agenda?.intents?.find(
        (intent) => intent.completion?.date === date || (intent.suggested_date === date && intent.status === "completed")
      )
    : undefined;
  const plannedKm = matchedIntent?.planned_distance_km != null && matchedIntent.planned_distance_km > 0
    ? Number(matchedIntent.planned_distance_km)
    : null;
  const planned_distance = plannedKm != null ? distanceWords(plannedKm, units.distance) : null;

  let plannedPhrase: string | null = null;
  if (isRun && plannedKm != null && row.distance_km != null && row.distance_km > 0) {
    const tol = Math.max(0.4, plannedKm * 0.1);
    plannedPhrase = Math.abs(row.distance_km - plannedKm) <= tol
      ? `on target for planned ${planned_distance}`
      : `planned ${planned_distance}`;
  } else if (isRun && planned_distance) {
    plannedPhrase = `planned ${planned_distance}`;
  }

  const compliance = isRun ? safe(() => runComplianceRead(date), null) : null;
  let week_progress: string | null = null;
  if (compliance && compliance.prescribed_km > 0) {
    week_progress = `${distanceOfWords(compliance.actual_km, compliance.prescribed_km, units.distance)} this week`;
  } else if (compliance && compliance.actual_sessions > 0 && compliance.actual_km > 0) {
    const noun = compliance.actual_sessions === 1 ? "run" : "runs";
    week_progress = `${distanceWords(compliance.actual_km, units.distance)} across ${compliance.actual_sessions} ${noun} this week`;
  }

  const summaryBits = [
    distance,
    duration_min != null ? `${duration_min} min` : null,
    row.pace,
    avg_hr != null ? `avg HR ${avg_hr} bpm` : null,
  ].filter((bit): bit is string => !!bit);
  const summary_line = summaryBits.length ? summaryBits.join(" · ") : `${title} logged`;

  let hrPhrase: string | null = null;
  if (hrCmp.typical_hr != null && hrCmp.hr_delta != null && hrCmp.hr_bucket) {
    const bucketWord = hrCmp.hr_bucket === "easy" ? "easy runs" : hrCmp.hr_bucket === "quality" ? "quality runs" : "recent runs";
    if (Math.abs(hrCmp.hr_delta) <= 3) {
      hrPhrase = `HR matched your typical ${bucketWord} (~${hrCmp.typical_hr} bpm)`;
    } else {
      const sign = hrCmp.hr_delta > 0 ? `+${hrCmp.hr_delta}` : String(hrCmp.hr_delta);
      hrPhrase = `HR ${sign} bpm vs typical ${bucketWord} (${hrCmp.typical_hr} bpm)`;
    }
  }

  const cmpBits = [hrPhrase, plannedPhrase, week_progress].filter((bit): bit is string => !!bit);
  const comparison_line = cmpBits.length ? cmpBits.join(" · ") : null;

  return {
    activity_id: row.activity_id,
    title,
    sport,
    distance,
    duration_min,
    pace: row.pace,
    avg_hr,
    personal_effort: row.personal_effort,
    stated_easy: row.stated_easy,
    summary_line,
    comparison_line,
    comparison: {
      typical_hr: hrCmp.typical_hr,
      hr_delta: hrCmp.hr_delta,
      hr_bucket: hrCmp.hr_bucket,
      sample_count: hrCmp.sample_count,
      planned_distance,
      week_progress,
    },
  };
}

function previousWorkingLoad(exerciseId: number, prevDate: string): number | null {
  const rows = db
    .prepare(
      `SELECT ls.weight, ls.reps, ls.duration_sec
         FROM logged_sets ls
         JOIN sessions s ON s.id = ls.session_id
        WHERE ls.exercise_id = ? AND s.date = ?`
    )
    .all(exerciseId, prevDate) as unknown as WorkingLoadSet[];
  return sessionWorkingLoad(rows);
}

function buildStrengthDebrief(date: string, units: AthleteUnits): StrengthDebrief | null {
  const session = safe(() => getSessionByDate(date), null) as {
    id?: number;
    title?: string | null;
    finished_at?: string | null;
    duration_min?: number | null;
    tonnage_words?: string | null;
    sets?: Array<{
      exercise?: string;
      exercise_id?: number;
      weight?: number | null;
      reps?: number | null;
      duration_sec?: number | null;
    }>;
  } | null;
  if (!session || !session.finished_at || !session.id) return null;

  const sets = Array.isArray(session.sets) ? session.sets : [];
  const sets_count = sets.length;
  const duration_min = session.duration_min != null && Number(session.duration_min) > 0 ? Math.round(Number(session.duration_min)) : null;
  if (sets_count === 0 && duration_min == null) return null;

  const title = String(session.title || "Strength session").trim() || "Strength session";
  const byEx = new Map<string, { exercise_id: number | null; sets: WorkingLoadSet[] }>();
  for (const set of sets) {
    const name = String(set.exercise || "").trim();
    if (!name) continue;
    const entry = byEx.get(name) ?? { exercise_id: set.exercise_id != null ? Number(set.exercise_id) : null, sets: [] };
    entry.sets.push({ weight: set.weight, reps: set.reps, duration_sec: set.duration_sec });
    byEx.set(name, entry);
  }
  const exercises_count = byEx.size;

  const hi = safe(() => sessionHighlights(Number(session.id)), null);
  const prByEx = new Map<string, string>();
  for (const pr of hi?.prs ?? []) {
    if (pr?.exercise && pr?.label && !prByEx.has(pr.exercise)) prByEx.set(pr.exercise, pr.label);
  }

  const highlights: StrengthDebriefHighlight[] = [];
  for (const cmp of hi?.comparisons ?? []) {
    if (!cmp?.exercise) continue;
    const exEntry = byEx.get(cmp.exercise);
    const curLoad = exEntry ? sessionWorkingLoad(exEntry.sets) : null;
    const prevDate = cmp.prev_date ? String(cmp.prev_date) : null;
    const prevLoad =
      curLoad != null && prevDate && exEntry?.exercise_id != null
        ? safe(() => previousWorkingLoad(exEntry.exercise_id!, prevDate), null)
        : null;
    const working_load = curLoad != null ? loadWords(curLoad, units.weight) : null;
    const delta_label =
      curLoad != null && prevLoad != null
        ? Math.abs(curLoad - prevLoad) < 0.01
          ? "matched"
          : loadChangeWords(prevLoad, curLoad, units.weight)
        : cmp.delta_label ?? null;
    highlights.push({
      exercise: cmp.exercise,
      working_load,
      delta_label,
      prev_date: prevDate,
      pr_label: prByEx.get(cmp.exercise) ?? null,
    });
  }

  let tonnage_words = session.tonnage_words ?? null;
  if (!tonnage_words) {
    const tonnage = sets.reduce((sum, s) => {
      const w = Number(s.weight);
      const r = Number(s.reps);
      return sum + (w > 0 && r > 0 ? w * r : 0);
    }, 0);
    if (tonnage > 0) tonnage_words = weightWords(tonnage, units.weight, { grouped: true });
  }

  const summaryBits = [
    sets_count > 0 ? `${sets_count} ${sets_count === 1 ? "set" : "sets"} across ${exercises_count} ${exercises_count === 1 ? "lift" : "lifts"}` : null,
    duration_min != null ? `${duration_min} min` : null,
    tonnage_words ? `${tonnage_words} volume` : null,
  ].filter((bit): bit is string => !!bit);
  const summary_line = summaryBits.join(" · ") || `${title} finished`;

  let highlight_line: string | null = null;
  const prs = (hi?.prs ?? []).filter((pr) => pr?.exercise && pr?.label);
  if (prs.length) {
    highlight_line = `New best: ${prs.slice(0, 2).map((pr) => `${pr.exercise} ${pr.label}`).join(", ")}`;
  } else {
    const changed = highlights.find((h) => h.working_load != null && h.delta_label && h.delta_label !== "matched");
    const best = changed ?? highlights.find((h) => h.working_load != null);
    if (best) {
      const when = best.prev_date ? dateWords(best.prev_date, date) : "";
      const cmp = best.delta_label
        ? when ? `${best.delta_label} vs ${when}` : best.delta_label
        : "";
      highlight_line = `${best.exercise} working load ${best.working_load}${cmp ? ` (${cmp})` : ""}`;
    }
  }

  return {
    session_id: Number(session.id),
    title,
    sets_count,
    exercises_count,
    duration_min,
    tonnage_words,
    summary_line,
    highlight_line,
    highlights: highlights.slice(0, 4),
  };
}

/**
 * Synthesize a completed run and/or finished strength session on `date` into a
 * calm 2-3 line debrief. Returns null when no completed activity exists on `date`.
 */
export function activityDebrief(dateInput?: string): ActivityDebrief | null {
  const raw = String(dateInput ?? "").trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : localDateISO();
  const units = safe(() => athleteUnits(), { distance: "km", weight: "lb" } as AthleteUnits);
  const agenda = safe(() => flexibleTrainingAgenda(date), null);

  const run = buildRunDebrief(date, units, agenda);
  const strength = buildStrengthDebrief(date, units);
  if (!run && !strength) return null;

  const openRunToday =
    (!run || run.sport !== "run") &&
    agenda?.intents?.find((intent) => intent.status === "open" && intent.suggested_date === date);
  const remaining_planned = openRunToday
    ? `${openRunToday.label || "Planned run"} is still ahead on today's plan.`
    : null;

  const headline =
    run && strength
      ? `${run.title} + ${strength.title} debrief`
      : run
        ? `${run.title} debrief`
        : `${strength!.title} debrief`;

  const lines: string[] = [];
  if (run && strength) {
    lines.push(`${run.title}: ${run.summary_line}`);
    if (run.comparison_line) lines.push(run.comparison_line);
    lines.push(`${strength.title}: ${strength.summary_line}${strength.highlight_line ? ` — ${strength.highlight_line}` : ""}`);
  } else if (run) {
    lines.push(run.summary_line);
    if (run.comparison_line) lines.push(run.comparison_line);
  } else if (strength) {
    lines.push(strength.summary_line);
    if (strength.highlight_line) lines.push(strength.highlight_line);
    if (remaining_planned) lines.push(remaining_planned);
  }

  const ask_prompt =
    run && !strength
      ? run.sport === "run"
        ? "How did my run go today?"
        : `How did my ${run.title.toLowerCase()} go today?`
      : strength && !run
        ? `How did today's ${strength.title} session look?`
        : "How did today's training look?";

  return {
    date,
    units,
    headline,
    lines: lines.slice(0, 3),
    run,
    strength,
    remaining_planned,
    ask_prompt,
    ask_context: {
      kind: "today",
      label: headline,
      promptContext: lines.slice(0, 3).join(" "),
    },
  };
}
