// @ts-check
// Exercise detail data normalization and display model helpers.

type ExerciseDetailDataRecord = Record<string, unknown>;
type ExerciseDetailDataSetRow = ExerciseDetailDataRecord & {
  date?: string;
  duration_sec?: number | string | null;
  weight?: number | string | null;
  reps?: number | string | null;
  rir?: number | string | null;
  pr?: boolean;
};
type ExerciseDetailDataProgressPoint = ExerciseDetailDataRecord & { best1rm?: number | string | null; counts?: boolean };
type ExerciseDetailDataStrength = import("../contracts/client-api.js").ClientLiftStrength | null;
type ExerciseDetailDataPlanAppearance = ExerciseDetailDataRecord & { day_number?: number | string; day_name?: string };
type ExerciseDetailDataRow = ExerciseDetailDataRecord & {
  mode?: string;
  unit?: string;
  recent?: ExerciseDetailDataSetRow[];
  progress?: { points?: ExerciseDetailDataProgressPoint[]; strength?: ExerciseDetailDataStrength };
  appears?: ExerciseDetailDataPlanAppearance[];
};
type ExerciseDetailDataDeps = {
  escapeHtml(value: unknown): string;
  fmtDur(seconds: unknown): string;
  fmtWeight(weight: unknown): string;
};
type ExerciseDetailViewModel = {
  timed: boolean;
  heroVal: number;
  heroLbl: string;
  heroTxt: string;
  sparkVals: unknown[];
  hasPR: boolean;
  about: boolean;
  words: string;
  appears: string;
  recentLines: string;
};

function exerciseDetailDataRecord(value: unknown): ExerciseDetailDataRecord {
  return value && typeof value === "object" ? value as ExerciseDetailDataRecord : {};
}

function exerciseDetailDataRows<T extends ExerciseDetailDataRecord = ExerciseDetailDataRecord>(value: unknown): T[] {
  return Array.isArray(value) ? value.filter((row): row is T => !!row && typeof row === "object") : [];
}

function exerciseDetailDataNumber(value: unknown, fallback = 0): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function exerciseDetailView(row: ExerciseDetailDataRow, deps: ExerciseDetailDataDeps): ExerciseDetailViewModel {
  const recent = exerciseDetailDataRows<ExerciseDetailDataSetRow>(row.recent);
  const timed = row.mode === "timed" || recent.some((set) => set.duration_sec != null);
  const points = exerciseDetailDataRows<ExerciseDetailDataProgressPoint>(row.progress?.points);
  // Where the lift stands is the server's one read; nothing is estimated here.
  const strength = row.progress?.strength;
  const now = strength?.now;
  const hasPR = recent.some((set) => set.pr);

  let heroVal = 0;
  let heroLbl = "";
  let heroTxt = "";
  let sparkVals: unknown[] = [];
  if (timed) {
    const durations = recent.filter((set) => set.duration_sec != null).map((set) => exerciseDetailDataNumber(set.duration_sec));
    const best = durations.length ? Math.max(...durations) : 0;
    heroVal = best;
    heroLbl = "best duration";
    heroTxt = deps.fmtDur(best);
    sparkVals = durations.slice().reverse();
  } else if (now) {
    const reps = strength.scale === "bodyweight";
    heroVal = reps ? now.top.reps : Number(CairnFmt.est(now.est, true));
    const help = reps && now.top.weight < 0 ? " with help" : "";
    heroLbl = reps ? `reps${help || " at bodyweight"}` : `est 1RM · ${CairnFmt.units().weight}`;
    sparkVals = points.filter((point) => point.counts !== false).map((point) => point.best1rm);
  }
  const about = !timed && (now?.confidence === "rough" || now?.confidence === "stale");
  const words = timed || !strength ? "" : [strength.words.now, strength.words.direction, strength.words.best]
    .filter(Boolean)
    .map((text) => text.replace(/\.?$/, "."))
    .join(" ");

  const appears = exerciseDetailDataRows<ExerciseDetailDataPlanAppearance>(row.appears)
    .map((appearance) => `D${appearance.day_number} ${deps.escapeHtml(appearance.day_name)}`)
    .join(" · ");
  const recentLines = recent.map((set) => {
    const load = set.weight == null ? 0 : Number(set.weight);
    const fig = set.duration_sec != null
      ? `${load ? `${deps.escapeHtml(deps.fmtWeight(set.weight))}×` : ""}${deps.escapeHtml(deps.fmtDur(set.duration_sec))}`
      : `${deps.fmtWeight(set.weight)}×${deps.escapeHtml(set.reps)}${set.rir != null ? ` @${deps.escapeHtml(set.rir)}` : ""}`;
    return `<div class="detail-setline"><span>${deps.escapeHtml(set.date || "")}</span><span class="numeral">${fig}${set.pr ? ` <span class="prbadge">PR</span>` : ""}</span></div>`;
  }).join("");

  return { timed, heroVal, heroLbl, heroTxt, sparkVals, hasPR, about, words, appears, recentLines };
}

const CAIRN_EXERCISE_DETAIL_DATA = {
  number: exerciseDetailDataNumber,
  record: exerciseDetailDataRecord,
  rows: exerciseDetailDataRows,
  view: exerciseDetailView,
};

Object.assign(globalThis, { CairnExerciseDetailData: CAIRN_EXERCISE_DETAIL_DATA });

if (typeof window !== "undefined") {
  window.CairnExerciseDetailData = CAIRN_EXERCISE_DETAIL_DATA;
}
