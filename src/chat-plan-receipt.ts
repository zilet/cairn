// What a person reads under the coach's reply once a plan change has landed: nothing when the
// reply said it, one plain sentence when a number is not the one that was said, and what
// changed when the reply never named it. Field names, plan-day numbers and the checks behind
// a write stay on the server.
import { dateWords, LB_PER_KG, loadWords } from "./repo/display-words.js";
import { localDateISO } from "./repo/shared.js";
import { expandedExerciseKey } from "./repo/exercise-canon.js";
import { athleteUnits } from "./repo/settings.js";

type Row = Record<string, any>;
const list = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((row) => row && typeof row === "object") : []);

const SAYS_WEIGHT_OPEN = /\b(?:leave|leaving|left|keep|kept|with)\b[^.!?\n]*\b(?:weight|load)\b[^.!?\n]*\b(?:open|blank|unset)\b/i;
const FIGURE: Record<string, RegExp> = {
  target_weight: /(\d+(?:\.\d+)?)(?:\s*[-–]\s*(\d+(?:\.\d+)?))?[\s-]*(?:lbs?|kgs?|pounds?|kilos?)\b/gi,
  sets: /(\d{1,3})\s*(?:sets?\b|[x×]\s*\d)/gi,
  rep_low: /(?:[x×]\s*|\b)(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?(?=\s*(?:reps?\b|per\s+side|$|[,.;)]))/gi,
  rep_high: /(?:[x×]\s*|\b)(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?(?=\s*(?:reps?\b|per\s+side|$|[,.;)]))/gi,
  target_seconds: /(\d{1,3})[\s-]*(?:s|sec(?:ond)?s?)\b/gi,
};
const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

function figuresIn(text: string, field: string): number[] {
  const digits = text.replace(/\b(two|three|four|five|six|seven|eight|nine|ten|one)\b(?=\s+(?:sets?|reps?)\b)/gi, (word) => String(NUMBER_WORDS.indexOf(word.toLowerCase())));
  return [...digits.matchAll(FIGURE[field] ?? /(?!)/g)].flatMap((hit) => hit.slice(1).filter(Boolean).map(Number));
}

/** Is this stored value among the figures, in either unit it may have been said in? */
function saidAs(figures: number[], value: unknown, field: string): boolean {
  if (value == null) return false;
  const v = Math.abs(Number(value));
  return figures.some((said) => Math.abs(said - v) < 0.51 || (field === "target_weight" && Math.abs(said - v / LB_PER_KG) < 0.51));
}

/** The numbers that landed differently from what the reply, or the person, said. */
function changedNumberLines(results: Row[], reply: string, message: string): string[] {
  const units = athleteUnits().weight;
  const lifts = new Set(results.flatMap((result) => [...list(result.applied), ...list(result.added)]).map((row) => String(row.exercise ?? "")));
  const latest = new Map<string, Row>();
  for (const entry of results.flatMap((result) => list(result.clamped))) latest.set(`${entry.exercise}|${entry.field}`, entry);
  return [...latest.values()].flatMap((entry) => {
    const field = String(entry.field);
    if (!FIGURE[field]) return [];
    const inReply = figuresIn(reply, field);
    const askedSaid = saidAs([...inReply, ...figuresIn(message, field)], entry.requested, field);
    const lines = reply.split(/\n+/);
    const ofLift = (line: string) => names(line, String(entry.exercise ?? ""));
    const besideLift = lines.filter(ofLift).flatMap((line) => figuresIn(line, field));
    // A number nobody said for this lift needs no correcting: the card shows the one that stands.
    if (!askedSaid && !besideLift.length) return [];
    if (saidAs(inReply, entry.applied, field) && !saidAs(inReply, entry.requested, field)) return [];
    const not = askedSaid ? `, not ${field === "target_weight" ? loadWords(Number(entry.requested), units).split(" ")[0] : entry.requested}` : "";
    // Beside another lift's number, "the weight" would leave them guessing which.
    const which = lifts.size > 1 || lines.some((line) => !ofLift(line) && figuresIn(line, field).some((said) => !saidAs([said], entry.requested, field)));
    const on = which ? ` on the ${entry.exercise}` : "";
    const from = which ? ` for the ${entry.exercise}` : "";
    if (field === "target_weight") {
      if (entry.applied == null) return SAYS_WEIGHT_OPEN.test(reply) ? [] : [`I left the weight${on} open until you've done it once.`];
      const now = Number(entry.applied);
      return [`The ${now < 0 ? "assist" : "weight"}${on} is set to ${loadWords(Math.abs(now), units)}${not}.`];
    }
    if (entry.applied == null) return [];
    if (field === "sets") return [`It's ${entry.applied} ${Number(entry.applied) === 1 ? "set" : "sets"}${from}${not}.`];
    if (field === "target_seconds") return [`The time${on} is ${entry.applied} seconds${not}.`];
    return [`The ${field === "rep_low" ? "fewest" : "most"} reps${from} is ${entry.applied}${not}.`];
  });
}

/** Does the reply name this lift, in most of its words? */
function names(reply: string, lift: string): boolean {
  const said = new Set(expandedExerciseKey(reply).split(" "));
  const words = expandedExerciseKey(lift).split(" ").filter(Boolean);
  return words.length > 0 && words.filter((word) => said.has(word)).length * 2 > words.length;
}

function doseWords(row: Row, stored: Row | null): string {
  const of = (field: string) => (stored ? stored[field] : row[field]);
  const sets = of("sets");
  const [low, high] = [of("rep_low"), of("rep_high")];
  const reps = of("target_seconds") != null ? `${of("target_seconds")} seconds` : low == null ? "" : high == null || high === low ? String(low) : `${low}–${high}`;
  const load = of("target_weight") == null ? "" : ` at ${loadWords(Number(of("target_weight")), athleteUnits().weight)}`;
  return `${sets == null ? "" : `${sets} ${Number(sets) === 1 ? "set" : "sets"}`}${sets != null && reps ? " of " : ""}${reps}${load}`.trim();
}

/** Each landed change in a plain sentence, the day by its name when more than one was touched. */
export function landedChangeLines(results: unknown[], unless: (lift: string) => boolean = () => false): string[] {
  const all = list(results);
  const today = localDateISO();
  const days = new Map(all.flatMap((result) => list(result.verification?.days)).map((day) => [Number(day.day_number), day]));
  const lines = all.flatMap((result) => [...list(result.applied), ...list(result.added).map((row) => ({ ...row, action: "added" }) as Row)]).flatMap((row) => {
    const lift = String(row.exercise ?? "").trim();
    if (!lift || row.unchanged === "same_lift" || unless(lift)) return [];
    const day = days.get(Number(row.day ?? row.day_number));
    const stored = list(day?.items).find((item) => item.exercise === lift) ?? null;
    const where = `${days.size > 1 && day?.name ? ` on ${day.name}` : ""}${!row.until ? "" : row.until === today ? " for today" : ` until ${dateWords(String(row.until), today)}`}`;
    if (row.action === "removed") return [`${lift} is out${where}.`];
    if (row.action === "swapped") return [`${lift} is in for ${row.from}${where}.`];
    const dose = doseWords(row, stored);
    if (row.action === "added") return [`${lift} is in${where}${dose ? `: ${dose}` : ""}.`];
    return [`${lift} is now ${dose || "changed"}${where}.`];
  });
  const once = [...new Set(lines)];
  return once.length > 5 ? [...once.slice(0, 4), `${once.length - 4} more ${once.length === 5 ? "change is" : "changes are"} in too.`] : once;
}

/**
 * The receipt for changes that all landed, or "" when the reply already said it. `asked` is
 * false for a change the person did not ask for: then only a wrong number is corrected.
 */
export function landedPlanReceipt(results: unknown[], reply: string, message: string, asked: boolean): string {
  return [
    ...(asked ? landedChangeLines(results, (lift) => names(reply, lift)) : []),
    ...changedNumberLines(list(results), reply, message),
  ].join(" ");
}

const SERVER_WORDS =
  /_|[{}[\]]|\b(?:proposals?|servers?|payload|stored?|store|verif\w*|structural|prescri\w*|polic(?:y|ies)|fingerprint|snapshot|canonical|schema|sqlite|database|constraint|null|undefined|non-empty|array|field|mode|draft|autonomy|tier|provenance|(?:plan\s+)?day\s+\d+)\b/i;

/** Why a change did not go in, for the person: a known cause in plain words, never the server's. */
export function plainPlanReason(result: unknown, error?: unknown): string {
  const row = (result ?? {}) as Row;
  if (row.ok === true && (row.review_required === true || row.tier === "ask")) return "It's waiting for your OK on Today.";
  const causes = [...list(row.skipped).map((skip) => skip.error), ...(Array.isArray(row.reasons) ? row.reasons : []), row.error, error]
    .map((cause) => String(cause ?? "").trim())
    .filter(Boolean);
  for (const cause of causes) {
    const gone = /^"(.+)" is not on (?:plan )?day \d+/.exec(cause);
    if (gone) return `${gone[1]} isn't in that session.`;
    const twin = /same press angle \((.+)\)/.exec(cause);
    if (twin) return `That day already has ${twin[1]}, which works the same angle.`;
    if (/^No plan day\b/.test(cause)) return "That day isn't in your plan.";
    if (/^rep_low cannot exceed/.test(cause)) return "The rep range was upside down.";
    const plain = cause.replace(/\s+(?:from|on)\s+(?:plan\s+)?day\s+\d+\b/gi, "");
    if (!SERVER_WORDS.test(plain)) return `${plain[0].toUpperCase()}${plain.slice(1)}${/[.!?]$/.test(plain) ? "" : "."}`;
  }
  return "It doesn't fit the plan as it stands. Tell me what you want in there and I'll try another way.";
}
