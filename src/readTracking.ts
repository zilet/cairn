// What a read depended on, RECORDED rather than declared.
//
// Every statement in the process goes through one SQLite connection (src/db.ts), so SQLite
// itself can say exactly which tables a statement reads and writes: its authorizer is asked
// about each one while the statement compiles — through views, triggers and foreign-key
// cascades too, and again if a schema change makes SQLite recompile it. This module keeps
// those two sets beside each prepared statement and answers one question for the request
// memo (src/repo/request-memo.ts): "has anything this value was read from been written
// since it was read?" — so a check-in no longer throws away a year of lift history that
// never looked at check-ins.
//
// The answer only ever errs towards "yes":
//   • a write is credited to the tables SQLite named, but only if total_changes() moved by
//     that statement alone. A change nobody can place (a db.exec, a rollback, a schema
//     change, another process committing to the file) counts against EVERY table;
//   • state kept in memory that a read consults (the training-data counters behind the
//     process-wide caches) is a pseudo-table: read and written by name like the rest;
//   • a value read "as of today" remembers that it looked at the calendar;
//   • a stamp nobody's answer is made of (STAMP_COLUMNS) is its own entry, apart from the rest
//     of its table: only a statement that names that column reads it;
//   • a statement that failed leaves its reader's answer good for the request only;
//   • with no authorizer (Node before 24.10) nothing is tracked, and every caller falls
//     back to "any write at all invalidates".
//
// A leaf on purpose: src/db.ts imports it, so it imports nothing of Cairn's.
import { constants, type DatabaseSync, type StatementSync } from "node:sqlite";

// 32 tables a word. Cairn has about a hundred; one past the last bit is "everything".
const WORDS = 8;
const EVERYTHING_BIT = WORDS * 32 - 1;
type Mask = Uint32Array;

const tableBits = new Map<string, number>();
/** The write sequence at which each table (by bit) last changed. */
const lastWrite: number[] = new Array(WORDS * 32).fill(0);
/** The sequence of the last change that could not be placed in a table. */
let unplacedWrite = 0;
let sequence = 0;

function bitFor(name: string): number {
  let bit = tableBits.get(name);
  if (bit === undefined) {
    bit = Math.min(tableBits.size, EVERYTHING_BIT);
    tableBits.set(name, bit);
  }
  return bit;
}

function setBit(mask: Mask, bit: number): void {
  mask[bit >>> 5] |= 1 << (bit & 31);
}

function merge(into: Mask, from: Mask): void {
  for (let i = 0; i < WORDS; i++) into[i] |= from[i];
}

function touch(mask: Mask): void {
  sequence++;
  for (let word = 0; word < WORDS; word++) {
    let bits = mask[word];
    while (bits !== 0) {
      const low = 31 - Math.clz32(bits & -bits);
      lastWrite[word * 32 + low] = sequence;
      bits &= bits - 1;
    }
  }
}

function touchEverything(): void {
  unplacedWrite = ++sequence;
}

// ---------- what a value was read from ----------

/** The record of one computed value's inputs. Opaque to everyone but this module. */
export type ReadRecord = {
  tables: Mask;
  /** The write sequence when the read began: a table written later may have changed it. */
  since: number;
  /** The day it was told it is, if it asked. */
  day: string | null;
  /** The device zone it was read under, if it framed anything in one ("" = the server's own). */
  zone: string | null;
  /** The instant its answer could change by time alone (an age turning over). */
  until: number;
  /** The sequence it was last proven current at (a cheap answer until the next write). */
  proven: number;
};

let frame: ReadRecord | null = null;

/** Run `compute`, recording everything it reads. Synchronous work only. */
export function recordReads<T>(compute: () => T): { value: T; reads: ReadRecord } {
  const reads: ReadRecord = { tables: new Uint32Array(WORDS), since: sequence, day: null, zone: null, until: Infinity, proven: -1 };
  const outer = frame;
  frame = reads;
  try {
    return { value: compute(), reads };
  } finally {
    frame = outer;
    if (outer) absorb(outer, reads);
  }
}

function absorb(into: ReadRecord, from: ReadRecord): void {
  merge(into.tables, from.tables);
  if (from.day !== null) stampDay(into, from.day);
  if (from.zone !== null) into.zone = from.zone; // one request, one zone
  if (from.until < into.until) into.until = from.until;
}

function stampDay(reads: ReadRecord, day: string): void {
  // Two different todays: the read straddled midnight, and is no day's to keep.
  if (reads.day !== null && reads.day !== day) setBit(reads.tables, EVERYTHING_BIT);
  reads.day = day;
}

/** Run `fn` without the read in progress depending on what it reads (a cache's own key). */
export function offTheRecord<T>(fn: () => T): T {
  const outer = frame;
  frame = null;
  try {
    return fn();
  } finally {
    frame = outer;
  }
}

/**
 * A remembered value was handed to the read in progress, which now depends on whatever the
 * value did. `held` is for a value kept without checking that it is still current (the
 * brain snapshot's signals): the read is then only as fresh as that value.
 */
export function replayReads(reads: ReadRecord, held = false): void {
  if (!frame) return;
  absorb(frame, reads);
  if (held && reads.since < frame.since && !readsAreCurrent(reads)) frame.since = reads.since;
}

/** True while nothing the value was read from has been written since. */
export function readsAreCurrent(reads: ReadRecord): boolean {
  if (reads.proven === sequence) return true;
  if (!tracking || unplacedWrite > reads.since) return false;
  for (let word = 0; word < WORDS; word++) {
    let bits = reads.tables[word];
    while (bits !== 0) {
      const low = 31 - Math.clz32(bits & -bits);
      const bit = word * 32 + low;
      if (bit === EVERYTHING_BIT || lastWrite[bit] > reads.since) return false;
      bits &= bits - 1;
    }
  }
  reads.proven = sequence;
  return true;
}

/**
 * True when nothing here can say whether the value is still current, and nothing says it is
 * not: it was read without tracking, or from something unwatched while every table it did
 * record stands unwritten. Only then has a cheaper signature anything to add.
 */
export function readsAreUnknown(reads: ReadRecord): boolean {
  if (!tracking) return true;
  if (unplacedWrite > reads.since || !(reads.tables[WORDS - 1] >>> 31)) return false;
  for (const [, bit] of tableBits) {
    if (bit !== EVERYTHING_BIT && lastWrite[bit] > reads.since && reads.tables[bit >>> 5] & (1 << (bit & 31))) return false;
  }
  return true;
}

/** A read of process state that is not in the database, by name (see the header). */
export function noteMemoryRead(name: string): void {
  if (frame) setBit(frame.tables, bitFor(name));
}

export function noteMemoryWrite(name: string): void {
  lastWrite[bitFor(name)] = ++sequence;
}

/** The read in progress was told what day it is. */
export function noteDayRead(day: string): void {
  if (frame) stampDay(frame, day);
}

/** The read in progress read the clock, and would answer the same until `instant` (epoch ms). */
export function noteHoldsUntil(instant: number): void {
  if (frame && instant < frame.until) frame.until = instant;
}

/** The read in progress framed something in the device zone. */
export function noteZoneRead(zone: string): void {
  if (frame) frame.zone = zone;
}

/**
 * The read in progress consulted something nothing here can watch — the time of day, a
 * value handed in from another read: it may not be remembered past its request.
 */
export function noteUnwatchedRead(): void {
  if (frame) setBit(frame.tables, EVERYTHING_BIT);
}

/** Test hook: the tables (and pseudo-tables) a record names. */
export function recordedTables(reads: ReadRecord): string[] {
  return [...tableBits].filter(([, bit]) => reads.tables[bit >>> 5] & (1 << (bit & 31))).map(([name]) => name).sort();
}

// ---------- the connection ----------

type StatementTables = { reads: Mask; writes: Mask; mutates: boolean; schema: boolean };

let tracking = false;
/** The statement being compiled or run, which the authorizer's answers belong to. */
let compiling: StatementTables | null = null;
let readTotalChanges: (() => number) | null = null;
let readDataVersion: (() => number) | null = null;
let seenChanges = -1;
let seenDataVersion = -1;

const SCHEMA_ACTIONS = new Set<number>([
  constants.SQLITE_CREATE_TABLE, constants.SQLITE_CREATE_VIEW, constants.SQLITE_CREATE_TRIGGER,
  constants.SQLITE_CREATE_TEMP_TABLE, constants.SQLITE_CREATE_TEMP_VIEW, constants.SQLITE_CREATE_TEMP_TRIGGER,
  constants.SQLITE_CREATE_VTABLE, constants.SQLITE_DROP_TABLE, constants.SQLITE_DROP_VIEW,
  constants.SQLITE_DROP_TRIGGER, constants.SQLITE_DROP_TEMP_TABLE, constants.SQLITE_DROP_TEMP_VIEW,
  constants.SQLITE_DROP_TEMP_TRIGGER, constants.SQLITE_DROP_VTABLE, constants.SQLITE_ALTER_TABLE,
  constants.SQLITE_ATTACH, constants.SQLITE_DETACH,
]);

// Columns the app stamps while SHOWING a row: when the coach last saw a memory moves on every
// open, and says nothing new to a read of what the memory says. SQLite names the column in
// both directions, so a read of the stamp still depends on it (and on the table, for rows
// that come and go), and an update of anything else in the row still writes the table.
const STAMP_COLUMNS: ReadonlySet<string> = new Set(["memory.last_referenced_at"]);

function authorize(action: number, table: string | null, column: string | null): number {
  const statement = compiling;
  if (!statement) return constants.SQLITE_OK;
  const stamp = STAMP_COLUMNS.has(`${table}.${column}`) ? `${table}.${column}` : null;
  if (action === constants.SQLITE_READ) {
    if (table) setBit(statement.reads, bitFor(table));
    if (stamp) setBit(statement.reads, bitFor(stamp));
  } else if (action === constants.SQLITE_UPDATE && stamp) {
    statement.mutates = true;
    setBit(statement.writes, bitFor(stamp));
  } else if (
    action === constants.SQLITE_INSERT || action === constants.SQLITE_UPDATE || action === constants.SQLITE_DELETE
  ) {
    statement.mutates = true;
    if (table) setBit(statement.writes, bitFor(table));
  } else if (SCHEMA_ACTIONS.has(action)) {
    statement.mutates = true;
    statement.schema = true;
  }
  return constants.SQLITE_OK;
}

// Rows changed since the last look were changed by something no statement below accounts for.
function noticeUnplacedChanges(): void {
  const changes = readTotalChanges!();
  if (changes === seenChanges) return;
  seenChanges = changes;
  touchEverything();
}

// Everything that is not transaction bookkeeping: its rows and its schema are unplaced.
const TRANSACTION_ONLY = /^\s*(BEGIN|COMMIT|END|SAVEPOINT|RELEASE|PRAGMA)\b[^;]*;?\s*$/i;

/**
 * Start tracking `db`: called once by src/db.ts, after migrations, before the prepared
 * statement cache. Statements are tracked by `trackStatement`, so `db.prepare` must hand
 * out only tracked ones from here on.
 */
export function startReadTracking(db: DatabaseSync): void {
  const connection = db as DatabaseSync & { setAuthorizer?: (callback: typeof authorize) => void };
  if (typeof connection.setAuthorizer !== "function") return;
  const total = db.prepare(`SELECT total_changes() AS n`);
  const version = db.prepare(`PRAGMA data_version`);
  readTotalChanges = () => Number((total.get() as { n: number }).n);
  readDataVersion = () => Number((version.get() as { data_version: number }).data_version);
  seenChanges = readTotalChanges();
  seenDataVersion = readDataVersion();
  connection.setAuthorizer(authorize);
  const exec = db.exec.bind(db);
  db.exec = (sql: string): void => {
    try {
      exec(sql);
    } finally {
      noticeUnplacedChanges();
      if (!TRANSACTION_ONLY.test(sql)) touchEverything();
    }
  };
  tracking = true;
}

/** Compile through `prepare`, keeping the tables the statement reads and writes beside it. */
export function trackStatement(prepare: () => StatementSync): StatementSync {
  if (!tracking) return prepare();
  const tables: StatementTables = {
    reads: new Uint32Array(WORDS),
    writes: new Uint32Array(WORDS),
    mutates: false,
    schema: false,
  };
  const outer = compiling;
  compiling = tables;
  let statement: StatementSync;
  try {
    statement = prepare();
  } catch (error) {
    noteUnwatchedRead(); // a caller that shrugs this off holds an answer no table explains
    throw error;
  } finally {
    compiling = outer;
  }
  for (const method of ["get", "all", "run", "iterate"] as const) {
    const raw = statement[method] as (...args: unknown[]) => unknown;
    const step = method === "iterate";
    (statement as unknown as Record<string, unknown>)[method] = function (...args: unknown[]): unknown {
      if (tables.mutates) noticeUnplacedChanges();
      const before = compiling;
      // A schema change since makes SQLite recompile here, and ask the authorizer again.
      compiling = tables;
      try {
        return raw.apply(statement, args);
      } catch (error) {
        noteUnwatchedRead();
        throw error;
      } finally {
        compiling = before;
        if (frame) {
          merge(frame.tables, tables.reads);
          // Rows drawn after this call returned are nobody's to vouch for.
          if (step) setBit(frame.tables, EVERYTHING_BIT);
        }
        if (tables.mutates) {
          const changes = readTotalChanges!();
          if (tables.schema || step) touchEverything();
          else if (changes !== seenChanges) touch(tables.writes);
          seenChanges = changes;
        }
      }
    };
  }
  return statement;
}

/** A ROLLBACK undid rows total_changes() will never un-count. */
export function noteRollback(): void {
  touchEverything();
}

/**
 * Once per request: notice a write no statement here made — another process committing to
 * the same file (a one-off CLI, a restore). Cheap, but not free, so not on every hit.
 */
export function noticeOutsideWrites(): void {
  if (!tracking) return;
  noticeUnplacedChanges();
  const version = readDataVersion!();
  if (version === seenDataVersion) return;
  seenDataVersion = version;
  touchEverything();
}

/** False when this runtime cannot track (nothing may then outlive a write). */
export function readTrackingActive(): boolean {
  return tracking;
}

/** The connection's total_changes(), without asking SQLite; null when it must be asked. */
export function trackedTotalChanges(): number | null {
  return tracking ? seenChanges : null;
}
