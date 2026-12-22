// The one function that paces a Garmin write that did not land. Pure: state, event, clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { nextGarminExportRetry, withoutGarminExportRetry } from "../dist/repo/garmin-export-retry.js";

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const at = (hours) => new Date(T0 + hours * 3_600_000);
const iso = (hours) => at(hours).toISOString();

const attempt = (target = "a", fingerprint = "f1") => ({ type: "attempt", target, fingerprint });
const failed = (error_class, extra = {}) => ({
  type: "failed", target: "a", fingerprint: "f1", step: "put_sets", error_class, ...extra,
});
const failing = { target: "a", fingerprint: "f1", attempts: 1, first_at: iso(0), last_at: iso(0), next_at: iso(0.25) };
const unconfirmed = { target: null, fingerprint: "f1", attempts: 0, create_unconfirmed_at: iso(0) };
const stopped = { ...failing, attempts: 5, next_at: undefined, gave_up_at: iso(1) };
const removed = { target: "a", fingerprint: "f1", attempts: 0, tombstone: "a" };

// [what happened, state before, event, hours after T0, what must be true after, skip]
const TABLE = [
  ["nothing owed goes", null, attempt(), 0, null],
  ["before the wait is over: no call", failing, attempt(), 0.2, { attempts: 1 }, "retry_waiting"],
  ["after it: go", failing, attempt(), 0.3, { attempts: 1 }],
  ["stopped stays stopped", stopped, attempt(), 900, { attempts: 5 }, "retry_stopped"],
  ["an edit starts the count over", stopped, attempt("a", "f2"), 2, { attempts: 0, gave_up_at: undefined }],
  ["so does a new home", failing, attempt("b"), 0, { attempts: 0, target: "b" }],
  ["first failure waits 15 min", null, failed("garmin_error"), 0, { attempts: 1, next_at: iso(0.25) }],
  ["second waits an hour", failing, failed("rejected"), 1, { attempts: 2, next_at: iso(2) }],
  ["third waits four", { ...failing, attempts: 2 }, failed("unknown"), 0, { attempts: 3, next_at: iso(4) }],
  ["fourth waits twelve", { ...failing, attempts: 3 }, failed("no_target"), 0, { attempts: 4, next_at: iso(12) }],
  ["fifth stops", { ...failing, attempts: 4 }, failed("garmin_error"), 20, { attempts: 5, gave_up_at: iso(20), next_at: undefined }],
  ["a dead sign-in is not counted", failing, failed("auth"), 1, { attempts: 1, next_at: iso(1.5) }],
  ["a rate limit rests two hours", null, failed("rate_limited"), 0, { attempts: 0, next_at: iso(2) }],
  ["a week of no connection stops it", failing, failed("network"), 24 * 7, { attempts: 1, gave_up_at: iso(24 * 7) }],
  ["a lost create blocks another", unconfirmed, attempt(null), 1, unconfirmed, "retry_waiting"],
  ["through an edit too", unconfirmed, attempt(null, "f2"), 1, { create_unconfirmed_at: iso(0) }, "retry_waiting"],
  ["and a resend", unconfirmed, { type: "resend" }, 1, { create_unconfirmed_at: iso(0) }],
  ["but not a write onto an activity that is there", unconfirmed, attempt("b"), 1, { target: "b" }],
  ["a week unconfirmed stops it", unconfirmed, attempt(null), 24 * 7, { gave_up_at: iso(24 * 7) }, "retry_stopped"],
  ["a refused create made nothing", unconfirmed, failed("rejected", { target: null, create_refused: true }), 0, { create_unconfirmed_at: undefined }],
  ["a timed-out one may have", unconfirmed, failed("timeout", { target: null }), 0, { create_unconfirmed_at: iso(0) }],
  ["a sync that asked later settles it", unconfirmed, { type: "synced", at: iso(1) }, 1, { create_unconfirmed_at: undefined }],
  ["one that asked meanwhile does not", unconfirmed, { type: "synced", at: iso(0.01) }, 1, unconfirmed],
  ["replacing a shell keeps the count", failing, { type: "creating", fingerprint: "f1", replacing: "a" }, 1, { attempts: 1, recreated_from: "a", target: null }],
  ["removed on Garmin stays removed", removed, attempt(), 900, removed, "removed_on_garmin"],
  ["even edited, or with nothing left to write to", removed, attempt(null, "f2"), 1, removed, "removed_on_garmin"],
  ["a watch recording that arrives is another home", removed, attempt("watch"), 1, { target: "watch" }],
  ["a landed write forgets everything", { ...stopped, ...unconfirmed }, { type: "landed" }, 1, null],
  ["nothing left to send forgets the tries", stopped, { type: "nothing_to_send" }, 1, null],
  ["but not a create that may have landed", { ...stopped, create_unconfirmed_at: iso(0) }, { type: "nothing_to_send" }, 1, { attempts: 0, gave_up_at: undefined, create_unconfirmed_at: iso(0) }],
  ["nor a removal", removed, { type: "nothing_to_send" }, 1, { tombstone: "a" }],
  ["a resend forgets the tries and the removal", { ...stopped, tombstone: "a" }, { type: "resend" }, 1, null],
];

for (const [what, before, event, hours, after, skip] of TABLE) {
  test(`garmin export retry: ${what}`, () => {
    const frozen = before && Object.freeze({ ...before });
    const out = nextGarminExportRetry(frozen, event, at(hours));
    assert.equal(out.skip, skip);
    if (after === null) assert.equal(out.state, null);
    else for (const [key, value] of Object.entries(after)) assert.deepEqual(out.state[key], value, key);
  });
}

test("the record is dropped from a blob other readers see", () => {
  assert.deepEqual(withoutGarminExportRetry({ calories: 200, export_retry: failing }), { calories: 200 });
  assert.equal(withoutGarminExportRetry({ export_retry: failing }), null);
  assert.equal(withoutGarminExportRetry(null), null);
});
