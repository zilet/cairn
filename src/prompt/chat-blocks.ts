// The facts chat's lean core used to carry twice: once as a line above DATA and once as
// JSON inside it. The JSON went; what only the JSON had is written here, in as few words as
// it takes, so nothing it said is lost. Lean chat only: the "full" context and every other
// prompt keep the shared renderers' own wording (shared.ts).
import type { PartialCoachContext } from "../repo/coach-context.js";
import { formatDistance, formatPace } from "../repo/recent-cardio.js";

const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);

// The parts of the sync's own summary line that are Garmin's grading of a run: never a
// verdict here, so never printed (recent-cardio.ts). The heart rate in it is a fact.
const WATCH_GRADE = /^(?:load|effect) -?\d+(?:\.\d+)?$/;
const WATCH_HR = /^avg HR \d+$/;

function noteParts(notes: unknown): { hr: string | null; words: string | null } {
  const parts = String(notes ?? "")
    .split(" · ")
    .map((part) => part.trim())
    .filter((part) => part && !WATCH_GRADE.test(part));
  const words = parts.filter((part) => !WATCH_HR.test(part)).join(" · ");
  return { hr: parts.find((part) => WATCH_HR.test(part)) ?? null, words: words || null };
}

// recent-cardio.ts clips a title there; a longer one is the athlete's own account.
const TITLE_CHARS = 80;
const NOTE_CHARS = 160;

/**
 * The recent activity rows the week's run lines above do not hold: older ones, a hand log of
 * an effort the watch also has, a lift logged as an activity. And, for a row that is listed,
 * any of the athlete's words its line cut or left out.
 */
export function renderOtherActivities(ctx: PartialCoachContext): string {
  const read = ctx?.recent_cardio as any;
  const units: "km" | "mi" = read?.units === "mi" ? "mi" : "km";
  const listed = new Map<number, any>(list(read?.rows).map((row) => [Number(row.activity_id), row]));
  const other: string[] = [];
  const more: string[] = [];
  for (const row of list(ctx?.recent_activities)) {
    const { hr, words } = noteParts(row.notes);
    const raw = typeof row.raw_text === "string" ? row.raw_text.trim() : "";
    const shown = listed.get(Number(row.id));
    if (shown) {
      const said = [
        raw.length > TITLE_CHARS ? raw : null,
        words && (shown.note == null || words.length > NOTE_CHARS) ? words : null,
      ].filter(Boolean);
      if (said.length) more.push(`- [activity_id ${row.id}] in full: ${said.map((text) => `"${text}"`).join(" · ")}`);
      continue;
    }
    const facts = [
      formatDistance(row.distance_km, units),
      row.duration_min != null ? `${row.duration_min} min` : null,
      !row.pace ? null : units === "km" ? row.pace : (formatPace(row.distance_km, row.duration_min, units) ?? row.pace),
      hr,
      row.rpe != null ? `their stated effort rpe ${row.rpe}` : null,
      words ? `note: ${words}` : null,
    ].filter(Boolean);
    const same = row.shadow_of != null ? `, the same effort as ${row.shadow_of}, in their own log` : "";
    other.push(
      `- ${row.date} ${row.type}${raw ? ` "${raw}"` : ""} [activity_id ${row.id}${same}]: ${facts.join(" · ") || "no metrics recorded"}`
    );
  }
  return [
    more.length ? `Their words cut above:\n${more.join("\n")}\n` : "",
    other.length ? `OTHER RECENT ACTIVITIES (older, or logged twice):\n${other.join("\n")}\n` : "",
  ].join("");
}

/**
 * WHAT WORKS FOR YOU, written out: each checked outcome in its own words, with what it was
 * about, how often it held, and the step it earned when that is not the standard one. The
 * bounds a step was clamped to are the engine's arithmetic and stay out.
 */
export function renderCheckedOutcomes(ctx: any): string {
  const read = ctx?.what_works_for_you;
  const learnings = list(read?.learnings);
  const steps = new Map<string, any>(list(read?.modifiers).map((step) => [String(step.key), step]));
  const about = (row: any) =>
    [row.subject_key, row.stage && row.stage !== "unknown" ? String(row.stage).replace(/_/g, " ") : null]
      .filter(Boolean)
      .join(", ");
  const earned = (step: any) =>
    step && step.scale != null && step.scale !== 1
      ? ` Step earned: ${step.scale}x the usual ${String(step.target).replace(/_/g, " ")}.`
      : "";
  const lines = learnings.map((row) => {
    const step = steps.get(String(row.key));
    steps.delete(String(row.key));
    const what = about(row);
    const tally = [
      `held ${row.aligned_n} of ${row.evidence_n}`,
      row.contradictions > 0 ? `switched ${row.contradictions}x` : null,
      row.observed_only ? "watched, never tried on purpose" : null,
      row.last_observed ? `last ${String(row.last_observed).slice(0, 10)}` : null,
    ].filter(Boolean);
    return `  - [${row.confidence}] ${what ? `${what}: ` : ""}${row.statement} Latest: ${row.observed} Next: ${row.change}${earned(step)} (${tally.join(", ")})`;
  });
  // A step can outlive the sentence it came from: the sentences are capped, the steps are not.
  for (const step of steps.values()) {
    const what = about(step);
    lines.push(
      `  - [${step.confidence}] ${what ? `${what}: ` : ""}${step.rationale}${earned(step)} (from ${step.evidence_n}${step.observed_only ? ", watched, never tried on purpose" : ""})`
    );
  }
  if (!lines.length) return "";
  return `\nWHAT WORKS FOR YOU (outcomes Cairn has already checked against this user: what happened, and how sure that pattern is. Lean on it before any generic default. A suggestion, never a gate, and never over an injury, an allergy, anything clinical or a lean-safe limit):\n${lines.join("\n")}\n`;
}

const DIRECTION_WORD: Record<string, string> = { support: "for", caution: "caution", constraint: "against" };

/**
 * What the planning state rests on, for renderSignalState: under each dimension the readings
 * that support or brake it, less the one its own line already says. A reading older than the
 * dimension's `latest` carries its date. A neutral, context-only one moves nothing and stays
 * out; a safety override always shows.
 */
export const signalEvidence = {
  dimension(dimension: any): string {
    const rows = list(dimension?.evidence).filter(
      (row) => row?.safety_override === true || (row?.direction !== "neutral" && row?.context_only !== true)
    );
    const said = rows
      .filter(
        (row) => row.summary !== dimension.reason || row.safety_override === true || row.date !== dimension.latest_date
      )
      .map((row) => {
        const text = row.summary === dimension.reason ? "that reading" : String(row.summary).replace(/[.\s]+$/, "");
        const marks = [
          row.date && row.date !== dimension.latest_date ? row.date : null,
          row.safety_override === true ? "safety override" : null,
        ].filter(Boolean);
        return `${DIRECTION_WORD[row.direction] ?? row.direction}: ${text}${marks.length ? ` (${marks.join(", ")})` : ""}`;
      });
    return said.length ? `\n      ${said.join(" · ")}` : "";
  },
  action(state: any): string {
    const action = state?.action ?? {};
    return ` (${action.confidence || "none"} confidence; readiness ${action.readiness || "unknown"}${action.support ? "; the evidence backs reaching today" : ""})`;
  },
};
