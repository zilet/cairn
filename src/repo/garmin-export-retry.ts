// When a strength write-back that did not land is tried again, and when it stops.
//
// The whole memory of a failing export is one small record on the session blob
// (sessions.garmin_json.export_retry), and every rule about it is ONE pure function,
// `nextGarminExportRetry`: the exporter, the sync and a person's "Send again" each say
// what happened and get back the record to keep and, for an attempt, whether to stay off
// the network. No HTTP, no DB, no clock of its own.
//
// Two facts here protect the athlete's Garmin calendar rather than pace a retry:
//   - `create_unconfirmed_at`: a create was sent and its answer never came back, so an
//     activity of ours may already be there. Nothing creates another until a sync has
//     read that day. Neither an edit nor a resend clears it.
//   - `tombstone`: the activity was removed on Garmin. It is never put back unless the
//     person asks for the session to be sent again.

export interface GarminExportRetry {
  /** The activity the failing write was for; null while one still has to be created. */
  target: string | null;
  fingerprint: string;
  /** Failures that belong to this session. A sign-in, rate or network failure never counts. */
  attempts: number;
  first_at?: string;
  last_step?: string;
  last_class?: string;
  last_at?: string;
  next_at?: string;
  gave_up_at?: string;
  create_unconfirmed_at?: string;
  /** The shell a recreated one replaced. It happens at most once before the sets land. */
  recreated_from?: string;
  /** The activity id that was removed on Garmin. */
  tombstone?: string;
}

export type GarminExportRetrySkip = "retry_waiting" | "retry_stopped" | "removed_on_garmin";

export type GarminExportRetryEvent =
  | { type: "attempt"; target: string | null; fingerprint: string }
  | { type: "creating"; fingerprint: string; replacing?: string }
  | { type: "created"; target: string }
  | {
      type: "failed";
      target: string | null;
      fingerprint: string;
      step: string;
      error_class: string;
      /** Garmin answered the create with a refusal, so nothing was made. */
      create_refused?: boolean;
    }
  | { type: "removed"; target: string; fingerprint: string }
  /** A sync read this session's day; `at` is when it asked Garmin for the list. */
  | { type: "synced"; at: string }
  | { type: "landed" }
  /** The session no longer has anything Garmin could hold. */
  | { type: "nothing_to_send" }
  | { type: "resend" };

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** The wait after each counted failure. The one after the last of these stops it. */
const RETRY_GAPS_MS = [15 * MIN, HOUR, 4 * HOUR, 12 * HOUR];
export const GARMIN_EXPORT_MAX_ATTEMPTS = RETRY_GAPS_MS.length + 1;
/** The connector's trouble, not this session's: wait it out without counting. */
const CONNECTOR_WIDE = new Set(["auth", "rate_limited", "network", "timeout"]);
const GIVE_UP_AFTER_MS = 7 * DAY;
/** A create Garmin was still working on when the list was read would not be in it. */
const CREATE_SETTLE_MS = 5 * MIN;

export function isConnectorWideGarminFailure(errorClass: string): boolean {
  return CONNECTOR_WIDE.has(errorClass);
}

/** A new attempt at a different payload or home starts the count again, not the protections. */
function startOver(state: GarminExportRetry | null, target: string | null, fingerprint: string): GarminExportRetry {
  return {
    target,
    fingerprint,
    attempts: 0,
    ...(state?.create_unconfirmed_at ? { create_unconfirmed_at: state.create_unconfirmed_at } : {}),
    ...(state?.recreated_from ? { recreated_from: state.recreated_from } : {}),
    ...(state?.tombstone ? { tombstone: state.tombstone } : {}),
  };
}

export function nextGarminExportRetry(
  state: GarminExportRetry | null,
  event: GarminExportRetryEvent,
  now: Date
): { state: GarminExportRetry | null; skip?: GarminExportRetrySkip } {
  const nowIso = now.toISOString();
  const since = (iso: string) => now.getTime() - Date.parse(iso);

  switch (event.type) {
    case "attempt": {
      if (!state) return { state: null };
      if (state.tombstone && (event.target === null || event.target === state.tombstone)) {
        return { state, skip: "removed_on_garmin" };
      }
      const same = state.target === event.target && state.fingerprint === event.fingerprint;
      const current = same ? state : startOver(state, event.target, event.fingerprint);
      if (current.create_unconfirmed_at && event.target === null && !current.gave_up_at) {
        if (since(current.create_unconfirmed_at) < GIVE_UP_AFTER_MS) return { state: current, skip: "retry_waiting" };
        return { state: { ...current, gave_up_at: nowIso }, skip: "retry_stopped" };
      }
      if (current.gave_up_at) return { state: current, skip: "retry_stopped" };
      if (current.next_at && Date.parse(current.next_at) > now.getTime()) {
        return { state: current, skip: "retry_waiting" };
      }
      return { state: current };
    }
    case "creating":
      return {
        state: {
          ...(state ?? startOver(null, null, event.fingerprint)),
          target: null,
          fingerprint: event.fingerprint,
          create_unconfirmed_at: nowIso,
          ...(event.replacing ? { recreated_from: event.replacing } : {}),
        },
      };
    case "created": {
      if (!state) return { state: null };
      const { create_unconfirmed_at: _confirmed, ...rest } = state;
      return { state: { ...rest, target: event.target } };
    }
    case "failed": {
      const same = state?.target === event.target && state?.fingerprint === event.fingerprint;
      const { next_at: _waited, ...base } =
        same && state ? state : startOver(state, event.target, event.fingerprint);
      if (event.create_refused) delete base.create_unconfirmed_at;
      const counted = !CONNECTOR_WIDE.has(event.error_class);
      const attempts = base.attempts + (counted ? 1 : 0);
      const firstAt = base.first_at ?? nowIso;
      const over = counted ? attempts >= GARMIN_EXPORT_MAX_ATTEMPTS : since(firstAt) >= GIVE_UP_AFTER_MS;
      const wait = counted ? RETRY_GAPS_MS[attempts - 1] : event.error_class === "rate_limited" ? 2 * HOUR : 30 * MIN;
      return {
        state: {
          ...base,
          attempts,
          first_at: firstAt,
          last_step: event.step,
          last_class: event.error_class,
          last_at: nowIso,
          ...(over ? { gave_up_at: nowIso } : { next_at: new Date(now.getTime() + wait).toISOString() }),
        },
      };
    }
    case "removed":
      return { state: { ...startOver(state, event.target, event.fingerprint), tombstone: event.target } };
    case "synced": {
      if (!state?.create_unconfirmed_at) return { state };
      if (Date.parse(event.at) - Date.parse(state.create_unconfirmed_at) < CREATE_SETTLE_MS) return { state };
      const { create_unconfirmed_at: _settled, ...rest } = state;
      return { state: rest };
    }
    case "landed":
      return { state: null };
    case "nothing_to_send": {
      // Nothing is owed any more; only what guards against a second shell is kept.
      if (!state?.create_unconfirmed_at && !state?.tombstone) return { state: null };
      const { recreated_from: _done, ...kept } = startOver(state, null, state.fingerprint);
      return { state: kept };
    }
    case "resend": {
      if (!state) return { state: null };
      const { tombstone: _asked, ...kept } = startOver(state, null, state.fingerprint);
      return { state: kept.create_unconfirmed_at || kept.recreated_from ? kept : null };
    }
  }
}

/**
 * A session's Garmin blob as every reader outside the write-back sees it. A blob that
 * holds nothing but this bookkeeping says nothing about the session, so it reads as none.
 */
export function withoutGarminExportRetry<T>(blob: T): T | null {
  if (!blob || typeof blob !== "object" || !("export_retry" in blob)) return blob;
  const { export_retry: _retry, ...rest } = blob as Record<string, unknown>;
  return Object.keys(rest).length ? (rest as T) : null;
}
