// One slot of a process-wide memo (getPlan, program state, the expenditure estimate …),
// kept beside what it was read from (src/readTracking.ts).
//
// Those memos key on a signature: a write counter plus row counts and high-water marks over
// every table the read MIGHT consult. That is safe, and coarse — a check-in moves the
// counter, so it threw away the plan. A slot now answers in two steps: while nothing it was
// actually read from has been written, it holds without asking for the signature at all;
// otherwise the signature decides, exactly as before (and alone, on a runtime that cannot
// track reads).
//
// `args` must name everything the read depends on that is not in the database.
import { offTheRecord, type ReadRecord, recordReads, replayReads } from "../readTracking.js";
import { sqliteRollbackCount } from "../db.js";
import { writeOdometer } from "./request-memo.js";
import { readClockHolds, readsStillHold } from "./shared.js";

export interface KeptRead<T> {
  args: string;
  version: string;
  value: T;
  reads: ReadRecord;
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
  if (kept && kept.args === args && readsStillHold(kept.reads)) {
    replayReads(kept.reads);
    return kept;
  }
  // Working out whether to serve is not a read the caller depends on.
  const current = offTheRecord(version);
  // A signature counts rows, it does not know the date: it never vouches past the clock.
  if (kept && kept.args === args && kept.version === current && readClockHolds(kept.reads)) {
    replayReads(kept.reads, true);
    return kept;
  }
  return { args, version: current, ...recordReads(compute) };
}
