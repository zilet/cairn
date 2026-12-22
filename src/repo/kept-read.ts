// One slot of a process-wide memo (getPlan, program state, the expenditure estimate …),
// kept beside what it was read from (src/readTracking.ts).
//
// Those memos key on a signature: a write counter plus row counts and high-water marks over
// every table the read MIGHT consult. That is safe, and coarse — a check-in moves the
// counter, so it threw away the plan; and only as good as its list — a table nobody put on it
// left the old answer standing. So the tables a value was actually READ from decide: while
// none is written it holds, and once one is it is read again, whatever the signature says.
// The signature speaks only where the record cannot: for a value read partly from something
// no table names, and on a runtime that cannot track reads.
//
// `args` must name everything the read depends on that is not in the database. A re-entrancy
// guard it consulted (request-memo.ts) is recorded beside it, so an answer given inside the
// capability pass is never served outside it (the whole answer serves inside: `args` names a
// pass that must not have it, as program state's flavor does).
import { offTheRecord, type ReadRecord, readsAreUnknown, recordReads, replayReads } from "../readTracking.js";
import { sqliteRollbackCount } from "../db.js";
import { activeSnapshotMemos } from "../brain/snapshot.js";
import { guardsStillHold, noticeOutsideWritesIn, recordGuards, writeOdometer } from "./request-memo.js";
import { readClockHolds, readsStillHold } from "./shared.js";

export interface KeptRead<T> {
  args: string;
  version: string;
  value: T;
  reads: ReadRecord;
  guard?: { consulted: number; state: string } | null;
}

/**
 * The signature for a read with no cheaper one: it vouches only while nothing at all has been
 * written, so what a write leaves standing is decided by the recorded tables alone.
 */
export function nothingWritten(): string {
  return `${writeOdometer() ?? Math.random()}|${sqliteRollbackCount()}`;
}

/** The slot to serve: `kept` itself when it still answers `args`, else a fresh one. */
export function keptRead<T>(
  kept: KeptRead<T> | null | undefined,
  args: string,
  version: () => string,
  compute: () => T
): KeptRead<T> {
  noticeOutsideWritesIn(activeSnapshotMemos());
  const same = kept != null && kept.args === args;
  if (same && readsStillHold(kept.reads) && guardsStillHold(kept.guard)) {
    replayReads(kept.reads);
    return kept;
  }
  // Working out whether to serve is not a read the caller depends on.
  const current = offTheRecord(version);
  // A signature counts rows, it does not know the date: it never vouches past the clock.
  if (
    same &&
    readsAreUnknown(kept.reads) &&
    kept.version === current &&
    readClockHolds(kept.reads) &&
    guardsStillHold(kept.guard)
  ) {
    replayReads(kept.reads, true);
    return kept;
  }
  const { result, guard } = recordGuards(() => recordReads(compute));
  return { args, version: current, ...result, guard };
}
