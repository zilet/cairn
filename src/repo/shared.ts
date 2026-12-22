import { noteDayRead, noteHoldsUntil, noteTimeOfDayRead, noteZoneRead, type ReadRecord, readsAreCurrent } from "../readTracking.js";
import { activeTimeZone } from "../tz.js";

// The canonical calendar-day arithmetic now lives in `src/lib/dates.ts` (dependency-
// free, so migrations and leaf modules can use it too). Re-exported here because
// dozens of modules already import these two from `repo/shared.js`, and that path
// stays the right one for repo code — everything else in this file is zone-aware and
// belongs beside them.
export { addDaysISO, daysBetweenISO } from "../lib/dates.js";

// Intl.DateTimeFormat construction is the costly part of date formatting, and
// getCoachContext builds these labels per logged entry (dozens per prompt). Cache
// one formatter per (zone × shape), keyed by the zone string ("" = system-local).
// At most a handful of zones ever exist (the owner's home + travel), so the caches
// stay tiny — this turns O(entries) constructions into O(zones) ≈ 1.
const partsFmt = new Map<string, Intl.DateTimeFormat>();
const timeFmt = new Map<string, Intl.DateTimeFormat>();
const weekdayFmt = new Map<string, Intl.DateTimeFormat>();
const monthDayFmt = new Map<string, Intl.DateTimeFormat>();
function cached(
  cache: Map<string, Intl.DateTimeFormat>,
  key: string,
  make: () => Intl.DateTimeFormat
): Intl.DateTimeFormat {
  let f = cache.get(key);
  if (!f) {
    f = make();
    cache.set(key, f);
  }
  return f;
}

// The wall-clock parts of an instant in a given IANA zone — or system-local when
// `zone` is undefined (getFullYear()/getHours() read the server's own TZ). Uses
// Intl so ANY zone works without changing process.TZ, which is what lets "local"
// follow the traveling device (see src/tz.ts). Cheap numeric parts come from the
// fast Date getters on the system-local path; the costly weekday/time formatters
// are cached above.
type ZonedParts = ReturnType<typeof zonedPartsUncached>;

// The parts of the last instant asked about, with its zone. One request asks for
// "today" thousands of times, runs of them inside the same millisecond, and the answer
// is a pure function of the instant, the zone and — on the system-local path — the
// process's own TZ (in the key). Handed out as a copy, so a caller can never change
// what the next one reads.
let lastZoned: { ms: number; key: string; parts: ZonedParts } | null = null;

function zonedParts(d: Date, zone?: string): ZonedParts {
  if (!(d instanceof Date)) return zonedPartsUncached(d, zone);
  const ms = d.getTime();
  const key = zone ? zone : `\u0000${process.env.TZ ?? ""}`;
  if (lastZoned !== null && lastZoned.ms === ms && lastZoned.key === key) return { ...lastZoned.parts };
  const parts = zonedPartsUncached(d, zone);
  if (Number.isFinite(ms)) lastZoned = { ms, key, parts: { ...parts } };
  return parts;
}

function zonedPartsUncached(d: Date, zone?: string) {
  const key = zone ?? "";
  const time = cached(
    timeFmt,
    key,
    () => new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" })
  ).format(d);
  if (!zone) {
    const weekday = cached(weekdayFmt, "", () => new Intl.DateTimeFormat("en-US", { weekday: "long" })).format(d);
    return {
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
      weekday,
      time,
    };
  }
  const parts = cached(
    partsFmt,
    key,
    () =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        weekday: "long",
      })
  ).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")),
    minute: Number(get("minute")),
    weekday: get("weekday"),
    time,
  };
}

// A cached "MMM d" label (e.g. "May 1") in the given zone — the >6-days-ago branch
// of chatHistoryTimeLabel.
function zonedMonthDay(d: Date, zone?: string): string {
  return cached(
    monthDayFmt,
    zone ?? "",
    () => new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "short", day: "numeric" })
  ).format(d);
}

// Assemble a day key from already-zoned wall-clock parts. NOT the `isoDate`
// validator in `src/lib/dates.ts` — this one takes parts, not a string.
const isoDateFromParts = (p: { year: number; month: number; day: number }) =>
  `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;

// The local calendar date (YYYY-MM-DD). Frames in the active device zone when one
// is in scope (X-Cairn-TZ), else the server's own zone — so a meal logged at 9 PM
// counts toward the right day at home AND abroad. The day_reads cache is keyed by
// this; mirror it in dayread.localToday() so getCoachContext reads the row the
// Brief wrote. Defined here (not via dayread) to avoid a circular import.
export function localDateISO(d: Date = new Date(), tz: string | undefined = activeTimeZone()): string {
  const day = isoDateFromParts(zonedParts(d, tz));
  noteClock(d, tz, day);
  return day;
}

// Every zone's midnight falls on a quarter hour, so inside one the day cannot change.
const QUARTER_HOUR_MS = 15 * 60_000;
let lastDay: { quarter: number; key: string; day: string } | null = null;

/** Today in the active zone, for a cache deciding whether to serve: not a read of the day. */
export function calendarDay(): string {
  const at = Date.now();
  const tz = activeTimeZone();
  const quarter = Math.floor(at / QUARTER_HOUR_MS);
  const key = tz ? tz : `\u0000${process.env.TZ ?? ""}`;
  if (lastDay === null || lastDay.quarter !== quarter || lastDay.key !== key)
    lastDay = { quarter, key, day: isoDateFromParts(zonedParts(new Date(at), tz)) };
  return lastDay.day;
}

/** Whether the day, the time zone and the deadline a value was read under all still stand. */
export function readClockHolds(reads: ReadRecord): boolean {
  return (
    (reads.until === Infinity || Date.now() < reads.until) &&
    (reads.zone === null || reads.zone === (activeTimeZone() ?? "")) &&
    (reads.day === null || reads.day === calendarDay())
  );
}

/** Whether a value kept beside its reads is still what reading it again would answer. */
export function readsStillHold(reads: ReadRecord): boolean {
  return readsAreCurrent(reads) && readClockHolds(reads);
}

const DAY_MS = 864e5;

/** Whole days from `then` to the current instant (both epoch ms), good until the count turns over. */
export function daysSinceInstant(then: number): number {
  const age = Math.floor((Date.now() - then) / DAY_MS);
  noteHoldsUntil(then + (age + 1) * DAY_MS);
  return age;
}

/** The local date `days` × 24 hours before now. */
export function localDateDaysAgo(days: number): string {
  const at = Date.now();
  noteHoldsUntil((Math.floor(at / QUARTER_HOUR_MS) + 1) * QUARTER_HOUR_MS); // a midnight turns it over
  return localDateISO(new Date(at - days * DAY_MS));
}

/** What the read in progress took from the clock answers the same until the first of these (epoch ms). */
export function sameUntil(...instants: number[]): void {
  for (const at of instants) noteHoldsUntil(Number.isFinite(at) ? at : 0);
}

/** The current instant in epoch ms, for a read whose answer drifts with the clock (never remembered). */
export function clockNow(): number {
  noteTimeOfDayRead();
  return Date.now();
}

// Tell the read tracking (src/readTracking.ts) what a read framed itself in: always the
// zone, and — for the CURRENT instant, never a stored one — the day it was answered, or
// (day null) the time of day, which nothing may be remembered past.
function noteClock(d: Date, tz: string | undefined, day: string | null): void {
  noteZoneRead(tz ?? "");
  if (!(d instanceof Date) || Math.abs(Date.now() - d.getTime()) > 60_000) return;
  if (day === null) noteTimeOfDayRead();
  else noteDayRead(day);
}

// Integer count of LOCAL calendar days since the epoch — used to diff two dates
// by their local Y/M/D (TZ-correct, DST-safe) without wall-clock subtraction.
function localDayNumber(d: Date, tz?: string): number {
  const p = zonedParts(d, tz);
  return Math.floor(Date.UTC(p.year, p.month - 1, p.day) / 864e5);
}

// Coarse, plain-words part of the day. Buckets chosen so the coach won't ask
// about a meal that hasn't happened (at 5 PM dinner is still ahead → "evening"
// begins at 17h, but the prompt still says it's ahead). No number wall, no score.
export function partOfDay(hour: number): string {
  return hour < 5
    ? "the middle of the night"
    : hour < 12
      ? "morning"
      : hour < 17
        ? "afternoon"
        : hour < 21
          ? "evening"
          : "night";
}

// Normalize a LOCAL wall-clock time to "HH:MM" (24-hour), or null when the input
// isn't one. Tolerates a single-digit hour ("8:05") and a trailing ":SS", and
// deliberately rejects 12-hour forms ("8:00 PM") rather than guessing which half
// of the day was meant. Pure string work on purpose: a wall-clock time carries no
// zone, so there is no instant here to convert and nothing for a timezone to move.
export function normalizeWallClock(value: unknown): string | null {
  if (value == null) return null;
  const m = /^(\d{1,2}):([0-5]\d)(?::[0-5]\d)?$/.exec(String(value).trim());
  if (!m) return null;
  const hour = Number(m[1]);
  if (hour > 23) return null;
  return `${String(hour).padStart(2, "0")}:${m[2]}`;
}

// A "HH:MM" wall clock said the way a person says it ("9:00 PM"), matching what
// chatHistoryTimeLabel renders for an instant so that both clocks read identically
// in one list. Formats through the SAME Intl machinery, pinned to UTC over a
// synthetic instant carrying the wall-clock digits — a pure formatting trick, NOT a
// zone conversion: a wall clock has no zone to convert FROM, and pinning the
// formatter to UTC keeps the digits exactly as stated while still getting en-US's
// own shape (12:15 AM for midnight, 12:00 PM for noon — never 0). Empty string when
// the input isn't a wall clock, so an absent time renders as nothing at all rather
// than a dash or a placeholder, and a caller can simply fall past it.
export function clockLabel(hhmm: unknown): string {
  const t = normalizeWallClock(hhmm);
  if (!t) return "";
  const at = new Date(Date.UTC(2000, 0, 1, Number(t.slice(0, 2)), Number(t.slice(3, 5))));
  return cached(
    timeFmt,
    "UTC",
    () => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" })
  ).format(at);
}

// Meal-label windows in LOCAL wall-clock hours — the ONE source of truth for both
// directions of the time <-> label inference below. Deliberately nested inside
// partOfDay's buckets so an inferred label can never contradict the coarse words
// the coach speaks: dinner opens at 17h, exactly where partOfDay flips to
// "evening", and breakfast/lunch stay on the morning/afternoon side of it. The
// gaps between the windows are deliberate and are the point: 15:30 and 22:30 are
// snacks, not a stretched lunch or a very late dinner.
//
// These are DEFAULTS for a label nobody stated. They are not a rule about when a
// person ought to eat, and nothing grades a meal against them.
const MEAL_WINDOWS = [
  { label: "breakfast", startHour: 5, endHour: 11, approx: "08:00" },
  { label: "lunch", startHour: 11, endHour: 15, approx: "12:30" },
  { label: "dinner", startHour: 17, endHour: 22, approx: "19:00" },
] as const;

// The default meal label for a local "HH:MM" — breakfast/lunch/dinner inside their
// windows, "snack" anywhere else, null when the time is unreadable. A label the
// person actually stated always wins over this (see addFoodNote).
export function mealLabelForTime(hhmm: unknown): string | null {
  const t = normalizeWallClock(hhmm);
  if (!t) return null;
  const hour = Number(t.slice(0, 2));
  for (const w of MEAL_WINDOWS) if (hour >= w.startHour && hour < w.endHour) return w.label;
  return "snack";
}

// Meal names a person actually uses that are not one of the three default windows
// but still place a meal on the day. INVERSE ONLY, deliberately: `mealLabelForTime`
// must never assign these to an unlabeled time — 11:30 is lunch and 19:30 is dinner
// unless the athlete said otherwise — but when the athlete DID say "brunch" or
// "supper", refusing to place it sends a perfectly well-described day to the
// unplaceable pile.
// A Map rather than an object literal: the key here is athlete-supplied text, and a
// plain-object lookup answers "constructor" and "toString" with inherited members
// instead of undefined — which would return a FUNCTION from a `string | null` reader.
const EXTRA_MEAL_LABEL_HOURS = new Map<string, string>([
  ["brunch", "11:00"],
  ["supper", "19:00"],
]);

// The default meal windows a day still has AHEAD at a local hour: a window counts
// while it has not closed, unless a meal already logged today sits in it. `logged`
// takes each logged meal's stated label and/or eaten time; a label is placed through
// its representative hour, so "supper" covers dinner and "brunch" covers lunch, and a
// snack covers no window. Used to size a food idea as ONE meal rather than the whole
// day's room — a default about how a day usually splits, never a rule about when to eat.
export function mealWindowsAhead(
  hour: number,
  logged: Iterable<{ meal?: unknown; eaten_at?: unknown }> = []
): string[] {
  const covered = new Set<string>();
  for (const entry of logged) {
    if (String(entry?.meal ?? "").trim().toLowerCase() === "snack") continue;
    const byTime = mealLabelForTime(entry?.eaten_at);
    if (byTime) covered.add(byTime);
    const byLabel = mealLabelForTime(approxTimeForMealLabel(entry?.meal));
    if (byLabel) covered.add(byLabel);
  }
  return MEAL_WINDOWS.filter((w) => hour < w.endHour && !covered.has(w.label)).map((w) => w.label);
}

// The inverse: a representative local "HH:MM" for a stated meal label, for placing
// a meal on a day when someone said "breakfast" but not when. Null for "snack" and
// anything unrecognized — a snack has no representative hour, and inventing one
// would dress a guess up as something the athlete said.
export function approxTimeForMealLabel(label: unknown): string | null {
  const key = String(label ?? "")
    .trim()
    .toLowerCase();
  return MEAL_WINDOWS.find((w) => w.label === key)?.approx ?? EXTRA_MEAL_LABEL_HOURS.get(key) ?? null;
}

// The current LOCAL clock, folded into getCoachContext().now so every coaching
// prompt knows what time of day it is. Without this the agent is temporally
// blind — it would, e.g., ask "how'd dinner land last night?" at 5 PM because the
// conversation thread carries no clock. Plain words; the home server shares the
// owner's timezone (see localDateISO), so getHours()/locale formatting are local.
export function nowContext(d: Date = new Date(), tz: string | undefined = activeTimeZone()) {
  noteClock(d, tz, null);
  const p = zonedParts(d, tz);
  return {
    date: isoDateFromParts(p), // YYYY-MM-DD, local
    weekday: p.weekday, // "Tuesday"
    time: p.time, // "5:15 PM"
    hour: p.hour,
    part_of_day: partOfDay(p.hour),
    tz: tz ?? null, // which zone framed this (null = server-local) — helps the agent + debugging
  };
}

// Local fractional hour-of-day (e.g. 11.85 for 11:51 AM) of an instant in the
// active device zone — the minute-precise companion to nowContext().hour. Built
// on the same cached zonedParts machinery (never bare-string UTC math), so it
// follows the traveling device the way localDateISO/nowContext do. Used by the
// fuel-state pace model, where hour-only precision (±1h of a ~14h eating window)
// would swing the "expected by now" estimate too far to trust.
export function localHourFraction(d: Date = new Date(), tz: string | undefined = activeTimeZone()): number {
  noteClock(d, tz, null);
  const p = zonedParts(d, tz);
  return p.hour + p.minute / 60;
}

// Parse a stored timestamp into a Date INSTANT. SQLite's datetime('now') yields
// "YYYY-MM-DD HH:MM:SS" with NO zone marker but in UTC — and `new Date(that)`
// would (wrongly) read it as LOCAL. So normalize to ISO-UTC unless the string
// already carries a zone. Returns null on anything unparseable.
export function parseDbTime(s: unknown): Date | null {
  if (s instanceof Date) return Number.isNaN(s.getTime()) ? null : s;
  if (s == null) return null;
  let str = String(s).trim();
  if (!str) return null;
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(str);
  if (!hasZone) str = str.replace(" ", "T") + "Z";
  else if (str.includes(" ") && !str.includes("T")) str = str.replace(" ", "T");
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d;
}

// The LOCAL calendar day a stored timestamp actually fell on.
//
// `created_at` is written by datetime('now'), which is UTC with no zone marker —
// so slicing its first ten characters, or letting SQLite's own date() do it,
// answers the question in UTC. Every evening east of Greenwich that is the WRONG
// DAY: a proposal applied at 8 PM local time is stamped tomorrow, and a comparison
// against a local day then counts it into the wrong week, or misses it entirely.
//
// Anything that compares a stamp to a local calendar day (a plan week, a "since
// this date" count) has to come through here. Null when the stamp is unparseable,
// which callers should treat as "no day", never as today.
export function localDayOfStamp(stamp: unknown, tz: string | undefined = activeTimeZone()): string | null {
  const d = parseDbTime(stamp);
  return d ? localDateISO(d, tz) : null;
}

// The local day of a stored value that may be EITHER a bare date (kept as written)
// or a timestamp (re-keyed to the athlete's day). The drop-in for the old
// `String(x).slice(0, 10)`, which answered in UTC for a stamp. "" when neither.
export function stampLocalDay(value: unknown, tz: string | undefined = activeTimeZone()): string {
  const s = String(value ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return localDayOfStamp(s, tz) ?? "";
}

/**
 * JSON whose stored UTC stamps (`created_at`, `updated_at`, …) read as the person's own local
 * "YYYY-MM-DD HH:MM", so nothing handed to a chat model shows UTC as their clock.
 */
export function localizeStampsJson(json: string, tz: string | undefined = activeTimeZone()): string {
  return json.replace(
    /("\w+_at":)"(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)"/g,
    (whole, key: string, stamp: string) => {
      const d = parseDbTime(stamp);
      if (!d) return whole;
      const p = zonedParts(d, tz);
      const two = (n: number) => String(n).padStart(2, "0");
      return `${key}"${isoDateFromParts(p)} ${two(p.hour)}:${two(p.minute)}"`;
    }
  );
}

// The UTC stamp ("YYYY-MM-DD HH:MM:SS", the shape datetime() yields) of the instant a
// LOCAL day begins. A SQL bound on a stored stamp compares `datetime(col) >= ?` against
// this; `date(col) >= ?` would compare the UTC day to a local one. An unparseable day
// is returned as written, so the bound stays a plain string compare.
export function localDayStartStamp(day: string, tz: string | undefined = activeTimeZone()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day ?? ""));
  if (!m) return String(day ?? "");
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  let t = wall;
  // Two passes settle a DST edge: the offset is read at the guess, then at the answer.
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(t), tz);
    t += wall - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return new Date(t).toISOString().slice(0, 19).replace("T", " ");
}

// A short, human time label for a chat message relative to `now`, so the agent
// can tell this morning's turn from a 5 PM one (the history it's handed is
// otherwise timestamp-less). Today → just the clock time; yesterday/earlier this
// week → a day word; older → a calendar date. Local-day diffing throughout.
export function chatHistoryTimeLabel(
  createdAt: unknown,
  now: Date = new Date(),
  tz: string | undefined = activeTimeZone()
): string {
  const d = parseDbTime(createdAt);
  if (!d) return "";
  noteClock(now, tz, null);
  const p = zonedParts(d, tz);
  const time = p.time;
  const diff = localDayNumber(now, tz) - localDayNumber(d, tz);
  if (diff <= 0) return time;
  if (diff === 1) return `yesterday ${time}`;
  if (diff <= 6) return `${p.weekday} ${time}`;
  return `${zonedMonthDay(d, tz)} ${time}`;
}

// Plain words for a brain expectation metric key. The single source of truth for
// the team's-week read (src/repo/team-week.ts), the Learned timeline
// (src/repo/learned-timeline.ts) and the reaction model (src/repo/reaction-model.ts),
// so all three speak with one identical vocabulary — do not re-inline a private copy
// in any consumer.
const METRIC_LABELS: Record<string, string> = {
  weight_trend_lb_wk: "weight trend",
  intake_to_weight_response: "intake-to-weight response",
  exercise_target_completion: "exercise completion",
  exercise_est_1rm_trend: "strength progression",
  session_performance_feedback: "session performance",
  joint_pain_or_soreness: "joint-pain or soreness response",
  plan_day_adherence: "plan adherence",
  run_volume_adherence: "run-volume adherence",
  vo2max_trend: "VO2max trend",
  recovery_hrv_delta: "HRV response",
  recovery_rhr_delta: "resting-heart-rate response",
  sleep_duration_delta: "sleep response",
  marker_direction: "marker direction",
  body_measurement_direction: "body-measurement direction",
};
export function metricLabel(metric: unknown): string {
  const key = String(metric ?? "");
  return METRIC_LABELS[key] ?? key.replace(/_/g, " ");
}

// Pounds per kilogram — defined once in display-words.ts (the one server formatter),
// re-exported here for the modules that already import it from shared.
export { LB_PER_KG } from "./display-words.js";

export interface ClipTextOptions {
  // Collapse every whitespace run (including newlines) to a single space before
  // trimming, rather than only trimming the ends. Default false.
  collapseWhitespace?: boolean;
  // Appended after a truncation. "" means a silent hard cut with no marker at
  // all (learned-timeline.ts's original behavior). Default "…".
  ellipsis?: string;
  // Walk back to the last word boundary (space) inside the budget instead of
  // slicing at exactly `max` chars. Default false — most of the seven originals
  // this consolidates did NOT actually do this despite the shared "never cut
  // mid-word" intent behind them; see the callers in attention.ts,
  // coaching-focus.ts, forward-timeline.ts, training-milestones.ts and
  // today-agenda.ts, which preserve that pre-existing (mid-word-cutting) gap on
  // purpose — this is a refactor, not a behavior fix.
  wordBoundary?: boolean;
  // Opt-in on top of `wordBoundary`: additionally prefer ending on a sentence
  // boundary (". "/"! "/"? ") when one falls at least halfway into the budget,
  // before falling back to the word boundary. Default false — team-week.ts is
  // the one caller that wants this; it must never become every caller's default.
  sentenceBoundary?: boolean;
  // Opt-in on top of `wordBoundary`: when no sentence boundary qualifies, prefer
  // ending on a clause boundary (", " / "; " / " — ") at least halfway into the
  // budget, ellipsis after it, before falling back to the last word. Default false —
  // Today's path milestone details use it so a long reason never reads "…The repeat DE…".
  clauseBoundary?: boolean;
}

// The one truncation primitive behind what used to be seven independently
// reimplemented "trim to N chars without cutting mid-word" helpers (attention.ts,
// coaching-focus.ts, forward-timeline.ts, learned-timeline.ts, team-week.ts,
// training-milestones.ts, today-agenda.ts) — each with its own small, silent
// drift in ellipsis character, whitespace handling, or boundary behavior. The
// options above cover every behavior actually observed across those seven;
// every caller keeps its own exact prior output via the matching option set.
export function clipText(value: unknown, max: number, opts: ClipTextOptions = {}): string {
  const {
    collapseWhitespace = false,
    ellipsis = "…",
    wordBoundary = false,
    sentenceBoundary = false,
    clauseBoundary = false,
  } = opts;
  const raw = String(value ?? "");
  const s = collapseWhitespace ? raw.replace(/\s+/g, " ").trim() : raw.trim();
  if (s.length <= max) return s;

  if (!wordBoundary) {
    if (!ellipsis) return s.slice(0, max);
    return `${s.slice(0, max - 1).trimEnd()}${ellipsis}`;
  }

  const window = s.slice(0, max);
  if (sentenceBoundary) {
    const sentenceEnd = Math.max(window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? "));
    if (sentenceEnd >= Math.floor(max * 0.5)) return window.slice(0, sentenceEnd + 1).trim();
  }
  if (clauseBoundary) {
    const clauseEnd = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "), window.lastIndexOf(" — "));
    if (clauseEnd >= Math.floor(max * 0.5)) {
      const clause = window.slice(0, clauseEnd).replace(/[\s,;:—]+$/, "");
      return ellipsis ? `${clause}${ellipsis}` : clause;
    }
  }
  const lastSpace = window.lastIndexOf(" ");
  const cut = (lastSpace > 0 ? window.slice(0, lastSpace) : window).replace(/[\s,;:.!?…]+$/, "");
  return ellipsis ? `${cut}${ellipsis}` : cut;
}

// Prose a PERSON reads is cut at the end of a sentence, else of a word with an
// ellipsis: a plain `.slice(0, N)` stops mid-word and reads as broken.
/** A health directive or its reason is kept whole: a cap only against a runaway answer. */
export const DIRECTIVE_MAX_CHARS = 2000;

// Whatever is left out, an ellipsis says so: the sentence that went may be the "do not".
export function clipProse(value: unknown, max: number): string {
  const text = String(value ?? "").trim();
  if (text.length <= max) return text;
  const end = lastSentenceEnd(text.slice(0, max - 1));
  // One under the cap, so the ellipsis never pushes a cut past it.
  return end >= max * 0.5 ? `${text.slice(0, end)} …` : clipText(text, max - 1, { wordBoundary: true });
}

const NOT_A_STOP = /(?:^|[\s(])(?:e\.g|i\.e|vs|dr|mr|mrs|ms|prof|st|approx|ca|cf|incl|max|min|no|fig|etc|\p{L})\.$/iu;

/** Where the last whole sentence in a cut text ends; -1 = none. "e.g." and "Dr." end nothing. */
function lastSentenceEnd(text: string): number {
  let end = -1;
  for (const stop of text.matchAll(/[.!?](?=\s)/g)) {
    const at = (stop.index ?? 0) + 1;
    if (!NOT_A_STOP.test(text.slice(Math.max(0, at - 12), at))) end = at;
  }
  return end;
}

// The read side of the same rule, for text an older `.slice(0, cap)` already stored: a value
// filling its cap with no closing punctuation may have been cut there. What is there stays, since
// it may just as well be a whole sentence with no full stop.
export function mendClippedProse(value: string, cap: number): string {
  const text = value.trimEnd();
  return value.length < cap - 1 || value.length > cap || /[.!?…)\]"'”’]$/.test(text) ? value : `${text}…`;
}

// Round a load to the nearest 2.5 lb plate — the smallest realistic gym increment.
// Shared by the progression engine's step math and the Garmin kg→lb conversion.
export function round2_5(n: number): number {
  return Math.round(n / 2.5) * 2.5;
}

// Join a list into natural, Oxford-comma prose: "a" / "a and b" / "a, b, and c".
// Consolidates several independently reimplemented list-joiners (risk.ts,
// plan-selection.ts, team-week.ts, symptom-links.ts, support-work.ts) that had
// silently drifted apart — most dropped the Oxford comma on 3+ items ("a, b and
// c"), which reads ambiguously once any item itself contains "and". This is for
// prose a PERSON reads; a plain machine-register list (SQL columns, log lines,
// prompt DATA) should keep using a bare `.join(", ")`.
export function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}
