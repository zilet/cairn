// A day-read check that can wait for the answer to be sent. Whether one more set changes
// today is a whole day read, and the tap that logged it is not told the result. So the set
// routes answer first and the check is OWED. It is settled right after the response is done
// with (src/server.ts), and before anybody could notice: when a request, a job or a script
// opens a scope of reads, and in every read of the `day_reads` rows themselves.
//
// A leaf on purpose: the readers it protects sit under the module that owns the check.
import { log } from "../log.js";
import { activeTimeZone, runWithTimeZone } from "../tz.js";

/** The day, and the zone its write was made in. */
const owed = new Map<string, string | undefined>();
let deferring = false;
let check: ((date: string) => void) | null = null;

/** The check itself (day-read-cache.ts). */
export function registerDayReadCheck(run: (date: string) => void): void {
  check = run;
}

/** Run `write` (synchronous) with its day-read checks owed instead of made on the spot. */
export function owingDayReadChecks<T>(write: () => T): T {
  const outer = deferring;
  deferring = true;
  try {
    return write();
  } finally {
    deferring = outer;
  }
}

/** Inside `owingDayReadChecks`: note the check for `date` and answer true. False: make it now. */
export function oweDayReadCheck(date: string): boolean {
  if (!deferring) return false;
  owed.set(date, activeTimeZone());
  return true;
}

/** Make every owed check, each in the zone its write was made in. True when one was owed. */
export function settleDayReadChecks(): boolean {
  if (!owed.size || deferring) return false;
  for (const [date, zone] of [...owed]) {
    // Off the list first: the check reads the rows it is about.
    if (!owed.delete(date)) continue;
    try {
      runWithTimeZone(zone, () => check?.(date));
    } catch (error) {
      log.warn("[brief] the day-read check after a write failed", { error });
    }
  }
  return true;
}

/** Test hook: how many checks are owed. */
export const owedDayReadChecks = (): number => owed.size;

/** Forget them (tests: the rows they were about are gone). */
export function resetOwedDayReadChecks(): void {
  owed.clear();
}
