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
