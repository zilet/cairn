// What they said they are going to do besides the plan: one shape for REST, MCP, the
// prompts and the client. Everything derived (status, firm, label) is the server's.

export type PlannedShape = "day" | "span" | "loose";
export type PlannedEffort = "easy" | "usual" | "hard";
export type PlannedRegion = "legs" | "pull" | "whole";

/**
 * ahead: still to come. on: under way, or passed with nothing that says either way.
 * done: logged. moved: a single day, done within two days of it. quiet: the day was seen
 * and it did not happen. called_off: they said so.
 */
export type PlannedStatus = "ahead" | "on" | "done" | "moved" | "quiet" | "called_off";

export interface PlannedStay {
  start: string;
  end: string;
  /** As they said it: morning, noon, afternoon, evening or HH:MM. Null when unsaid. */
  arrives: string | null;
  leaves: string | null;
  place: string | null;
  equipment: string | null;
}

export interface PlannedActivity {
  id: number;
  shape: PlannedShape;
  /** Their word for it. */
  sport: string;
  /** What a surface calls it: "Ski week", "Ski, if there's snow". */
  label: string;
  title: string | null;
  start_date: string;
  end_date: string;
  /** The last day they had meant, when it was called off part way through. */
  meant_end?: string;
  count_min: number | null;
  count_max: number | null;
  prefer: "weekend" | "weekdays" | null;
  effort: PlannedEffort | null;
  minutes: number | null;
  region: PlannedRegion | null;
  maybe: boolean;
  maybe_reason: string | null;
  /** Counted on: not a maybe, or a maybe an outing has already settled. */
  firm: boolean;
  status: PlannedStatus;
  /** Days of it an outing of its sport is logged on. */
  logged_dates: string[];
  stay: PlannedStay | null;
  trip_event_id: number | null;
  /** The day these dates were said. */
  since: string;
  words: string | null;
  source: string | null;
  cancelled_on: string | null;
}

/** What a statement about one can carry. Everything but the sport and a date is optional. */
export interface PlannedActivityInput {
  shape?: string | null;
  sport?: string | null;
  title?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  count_min?: number | null;
  count_max?: number | null;
  prefer?: string | null;
  effort?: string | null;
  minutes?: number | null;
  region?: string | null;
  maybe?: boolean | null;
  maybe_reason?: string | null;
  away?: boolean | null;
  stay?: { from?: string | null; to?: string | null; arrives?: string | null; leaves?: string | null; place?: string | null; equipment?: string | null } | null;
}

/** Which one they mean: an id, else the sport and/or a date inside it. */
export interface PlannedActivityMatch {
  id?: number | null;
  sport?: string | null;
  date?: string | null;
}

export type PlannedActivityResult =
  | {
      ok: true;
      /** The server's own sentence, printed as it stands. */
      sentence: string;
      decision_id: number | null;
      outcome: "planned" | "changed" | "unchanged" | "inside" | "called_off";
      planned: PlannedActivity;
    }
  | { ok: false; error: string; not_found?: true };

/** One planned activity opened: its own words, and what it does to the week. */
export interface PlannedActivityRead {
  ok: true;
  planned: PlannedActivity;
  /** "Ski, if there's snow". */
  title: string;
  /** "Jan 21 – Jan 23"; with a stay, when they arrive and leave. */
  when: string;
  effects: PlannedEffects;
}

/** What it does to the week, one plain sentence each; null where nothing is done. */
export interface PlannedEffects {
  before: string | null;
  during: string | null;
  after: string | null;
  if_not: string | null;
}
