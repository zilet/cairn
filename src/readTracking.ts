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
// A table is a coarse thing to depend on: today's day-read decision lands in the same table as
// every plan change, and one more set in the same table as a year of them. So each SELECT a
// value was read from is kept too, with a digest of what it answered (StatementRead). When its
// table is written it is asked once more, whoever wants to know, and a value whose every
// SELECT still answers the same is still the answer.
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
import { hash } from "node:crypto";
import { constants, type DatabaseSync, type StatementSync } from "node:sqlite";

// 32 tables a word. Cairn has about a hundred; one past the last bit is "everything".
const WORDS = 8;
const EVERYTHING_BIT = WORDS * 32 - 1;
/** "Rests on a signal of the request it ran in" (noteScopedRead). */
const SCOPED_BIT = EVERYTHING_BIT - 1;
/** "Looked at the time of day" (noteTimeOfDayRead). */
const CLOCK_BIT = EVERYTHING_BIT - 2;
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
    bit = tableBits.size < CLOCK_BIT ? tableBits.size : EVERYTHING_BIT;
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
  /** What it depends on that no SELECT here can be asked again about: any write retires it. */
  coarse: Mask;
  /** The SELECTs it ran itself, and the answers it rests on (restsOn). */
  statements: Set<StatementRead>;
  /** The recorded values it was handed: it holds only while they do. */
  from: Set<ReadRecord>;
};

let frame: ReadRecord | null = null;

/**
 * What a read that opened its own scope may vouch for that the reads inside it cannot: every
 * signal of the scope was built within it, and (`clockHoldsUntil`, epoch ms) its owner takes
 * the time of day to say the same until then.
 */
export type OwnScope = { clockHoldsUntil?: number };

/** Run `compute`, recording everything it reads. Synchronous work only. */
export function recordReads<T>(compute: () => T, own?: OwnScope): { value: T; reads: ReadRecord } {
  const reads: ReadRecord = {
    tables: new Uint32Array(WORDS),
    since: sequence,
    day: null,
    zone: null,
    until: Infinity,
    proven: -1,
    coarse: new Uint32Array(WORDS),
    statements: new Set(),
    from: new Set(),
  };
  const outer = frame;
  frame = reads;
  try {
    return { value: compute(), reads };
  } finally {
    frame = outer;
    if (own) {
      clear(reads.tables, SCOPED_BIT);
      if (own.clockHoldsUntil !== undefined && has(reads.tables, CLOCK_BIT)) {
        clear(reads.tables, CLOCK_BIT);
        if (own.clockHoldsUntil < reads.until) reads.until = own.clockHoldsUntil;
      }
    }
    if (outer) absorb(outer, reads);
  }
}

/**
 * The read in progress took a signal of the request it runs in, which may have been built
 * from others handed in and is held whatever is written meanwhile: alone, it is good for that
 * request only. A read that opened the scope itself (recordReads with `ownScope`) saw every
 * signal in it being built, so its own record is whole.
 */
export function noteScopedRead(): void {
  if (frame) setBit(frame.tables, SCOPED_BIT);
}

/** The read in progress took the time of day: by itself it is good for its request only. */
export function noteTimeOfDayRead(): void {
  if (frame) setBit(frame.tables, CLOCK_BIT);
}

const has = (mask: Mask, bit: number): boolean => (mask[bit >>> 5] & (1 << (bit & 31))) !== 0;
const clear = (mask: Mask, bit: number): void => void (mask[bit >>> 5] &= ~(1 << (bit & 31)));
/** Good for its own request only, whatever is or is not written. */
const passing = (mask: Mask): boolean => has(mask, SCOPED_BIT) || has(mask, CLOCK_BIT);

function dependCoarsely(reads: ReadRecord, bit: number): void {
  setBit(reads.tables, bit);
  setBit(reads.coarse, bit);
}

function absorb(into: ReadRecord, from: ReadRecord): void {
  if (into.from.has(from)) return;
  into.from.add(from);
  merge(into.tables, from.tables);
  if (from.day !== null) stampDay(into, from.day);
  if (from.zone !== null) into.zone = from.zone; // one request, one zone
  if (from.until < into.until) into.until = from.until;
}

function stampDay(reads: ReadRecord, day: string): void {
  // Two different todays: the read straddled midnight, and is no day's to keep.
  if (reads.day !== null && reads.day !== day) dependCoarsely(reads, EVERYTHING_BIT);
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

/** True while everything the value was read from still answers as it did. */
export function readsAreCurrent(reads: ReadRecord): boolean {
  return !passing(reads.tables) && stillAnswers(reads);
}

function stillAnswers(reads: ReadRecord): boolean {
  if (reads.proven === sequence) return true;
  if (!tracking || unplacedWrite > reads.since || has(reads.tables, EVERYTHING_BIT)) return false;
  if (writtenSince(reads.tables, reads.since)) {
    if (writtenSince(reads.coarse, reads.since)) return false;
    for (const statement of reads.statements) if (lastChange(statement) > reads.since) return false;
    for (const part of reads.from) if (!stillAnswers(part)) return false;
    reads.since = sequence; // as good as read now
  }
  reads.proven = sequence;
  return true;
}

function writtenSince(mask: Mask, since: number): boolean {
  for (let word = 0; word < WORDS; word++) {
    let bits = mask[word];
    while (bits !== 0) {
      if (lastWrite[word * 32 + 31 - Math.clz32(bits & -bits)] > since) return true;
      bits &= bits - 1;
    }
  }
  return false;
}

/**
 * True when nothing here can say whether the value is still current, and nothing says it is
 * not: it was read without tracking, or from something unwatched while every table it did
 * record stands unwritten. Only then has a cheaper signature anything to add.
 */
export function readsAreUnknown(reads: ReadRecord): boolean {
  if (!tracking) return true;
  if (unplacedWrite > reads.since || !(has(reads.tables, EVERYTHING_BIT) || passing(reads.tables))) return false;
  for (const [, bit] of tableBits) {
    if (bit !== EVERYTHING_BIT && lastWrite[bit] > reads.since && has(reads.tables, bit)) return false;
  }
  return true;
}

/** A read of process state that is not in the database, by name (see the header). */
export function noteMemoryRead(name: string): void {
  if (frame) dependCoarsely(frame, bitFor(name));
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
  if (frame) dependCoarsely(frame, EVERYTHING_BIT);
}

/** Test hook: the tables (and pseudo-tables) a record names. */
export function recordedTables(reads: ReadRecord): string[] {
  return [...tableBits].filter(([, bit]) => has(reads.tables, bit)).map(([name]) => name).sort();
}

// ---------- the connection ----------

type StatementTables = { reads: Mask; writes: Mask; mutates: boolean; schema: boolean };
const UNTRACKED: StatementTables = { reads: new Uint32Array(WORDS), writes: new Uint32Array(WORDS), mutates: false, schema: false };

/** One SELECT with its arguments (or one question of restsOn), and what it last answered. */
type StatementRead = {
  ask: () => unknown;
  tables: StatementTables;
  /** null: its answer cannot be compared, so any write to its tables counts as a change. */
  digest: string | null;
  /** The sequence its answer was last known at, and the one it last changed at. */
  checked: number;
  changed: number;
  /** The rows it answered, kept while they are small and nothing it reads has been written. */
  method: Method;
  reusable: boolean;
  rows: Row[] | null;
  bytes: number;
  /** For a question of restsOn: what answering it read. */
  reads?: ReadRecord;
};

type Row = Record<string, unknown>;
type Method = "g" | "a";

// One Today open asks SQLite the same few thousand small questions the open before it asked.
// Inside a request the answer is handed over again (a copy) until one of its tables is written.
const ROWS_MAX_BYTES = 4 * 1024 * 1024;
const ONE_ANSWER_MAX_BYTES = 8 * 1024;
let rowBytes = 0;
// What a table's rows do not decide: the clock, chance, the connection's own counters.
const NOT_THE_ROWS = /'now'|current_(?:date|time)|random|changes\s*\(|last_insert_rowid|pragma|sqlite_|_cairn_/i;

const copyRow = (row: Row): Row => Object.assign(Object.create(null), row);

function keepRows(statement: StatementRead, method: Method, answer: unknown, bytes: number): void {
  dropRows(statement);
  if (bytes > ONE_ANSWER_MAX_BYTES || statement.digest === null) return;
  const rows = answer === undefined ? [] : method === "a" ? (answer as Row[]) : [answer as Row];
  for (const row of rows) for (const name in row) if (typeof row[name] === "object" && row[name] !== null) return;
  if (rowBytes + bytes > ROWS_MAX_BYTES) {
    for (const other of statementReads.values()) dropRows(other);
    rowBytes = 0;
  }
  statement.rows = rows.map(copyRow);
  statement.bytes = bytes;
  rowBytes += bytes;
}

function dropRows(statement: StatementRead): void {
  if (statement.rows === null) return;
  statement.rows = null;
  rowBytes -= statement.bytes;
}

function handOver({ method, rows }: StatementRead): unknown {
  if (method === "a") return rows!.map(copyRow);
  return rows!.length ? copyRow(rows![0]) : undefined;
}

/** Whether a request is being answered; set by src/brain/snapshot.ts. */
let inRequest: () => boolean = () => false;
export function reuseAnswersWhile(active: () => boolean): void {
  inRequest = active;
}

// Kept by SQL and arguments, so a write asks each SELECT once however many values rest on it.
// Past the bound the lot is let go: a value still holds its own.
const STATEMENT_READS_MAX = 10_000;
const statementReads = new Map<string, StatementRead>();

/** How many SELECTs are being watched, and how many were asked again (diagnostics, tests). */
export function statementReadStats(): { watched: number; asked: number } {
  return { watched: statementReads.size, asked: askedAgain };
}
let askedAgain = 0;

/** The answer spelled out; null when it cannot be compared. */
function spellOut(answer: unknown): string | null {
  try {
    return JSON.stringify(answer) ?? "";
  } catch {
    return null;
  }
}

const digestOf = (text: string | null): string | null =>
  text === null || text.length <= 64 ? text : hash("sha1", text, "base64");

function lastTouched(mask: Mask): number {
  let last = unplacedWrite;
  for (let word = 0; word < WORDS; word++) {
    let bits = mask[word];
    while (bits !== 0) {
      const at = lastWrite[word * 32 + 31 - Math.clz32(bits & -bits)];
      if (at > last) last = at;
      bits &= bits - 1;
    }
  }
  return last;
}

/** Its answer was just read: note whether it moved, and when the write that moved it was. */
function answered(statement: StatementRead, method: Method, answer: unknown, written: number): void {
  const text = spellOut(answer);
  const digest = digestOf(text);
  if (digest === null || digest !== statement.digest) statement.changed = written;
  statement.digest = digest;
  statement.checked = sequence;
  if (statement.reusable) keepRows(statement, method, answer, text?.length ?? 0);
}

/** The sequence at which this SELECT's answer last changed, asking it again if it may have. */
function lastChange(statement: StatementRead): number {
  if (statement.checked === sequence) return statement.changed;
  if (statement.reads) return askAnew(statement, statement.reads);
  const written = lastTouched(statement.tables.reads);
  if (written <= statement.checked) statement.checked = sequence;
  else {
    try {
      if (statement.digest === null) throw new Error("not comparable");
      askedAgain++;
      answered(statement, statement.method, statement.ask(), written);
    } catch {
      dropRows(statement);
      statement.digest = null;
      statement.changed = written;
      statement.checked = sequence;
    }
  }
  return statement.changed;
}

function askAnew(question: StatementRead, before: ReadRecord): number {
  if (!readsAreCurrent(before)) {
    const written = lastTouched(before.tables);
    const { value, reads } = offTheRecord(() => recordReads(question.ask as () => string));
    if (value !== question.digest) question.changed = written > question.checked ? written : ++sequence;
    question.digest = value;
    question.reads = reads;
  }
  question.checked = sequence;
  return question.changed;
}

/**
 * The read in progress takes only this answer from some wider read: it holds while asking
 * `ask` again answers the same, whatever else that read's tables come to say. `key` must name
 * everything `ask` is made with, and `ask` may hold on to nothing that grows old. What the
 * read then takes from the wider one is read offTheRecord, or from the answer returned here.
 */
export function restsOn(key: string, ask: () => string): string {
  if (!frame) return ask();
  const id = `?${key}`;
  let question = statementReads.get(id);
  if (question === undefined) {
    const { value, reads } = offTheRecord(() => recordReads(ask));
    question = { ask, tables: UNTRACKED, method: "g", reusable: false, digest: value, checked: sequence, changed: 0, rows: null, bytes: 0, reads };
    watch(id, question);
  } else lastChange(question);
  const reads = question.reads!;
  merge(frame.tables, reads.tables);
  if (has(reads.tables, EVERYTHING_BIT)) setBit(frame.coarse, EVERYTHING_BIT);
  if (reads.day !== null) stampDay(frame, reads.day);
  if (reads.zone !== null) frame.zone = reads.zone;
  if (reads.until < frame.until) frame.until = reads.until;
  frame.statements.add(question);
  return question.digest!;
}

function watch(key: string, statement: StatementRead): void {
  if (statementReads.size >= STATEMENT_READS_MAX) {
    for (const old of statementReads.values()) dropRows(old);
    statementReads.clear();
  }
  statementReads.set(key, statement);
}

/** The arguments as a key, or null for a kind of argument nothing here compares. */
function argumentKey(args: unknown[]): string | null {
  let key = "";
  for (const arg of args) {
    if (typeof arg === "string") key += `s${arg.length}:${arg}`;
    else if (typeof arg === "number" || typeof arg === "bigint") key += `${typeof arg}${arg},`;
    else if (arg === null) key += "-";
    else return null;
  }
  return key;
}

/** The record of one SELECT with these arguments, its answer just read. */
function noteAnswer(select: Select, key: string, args: unknown[], answer: unknown): StatementRead {
  let statement = statementReads.get(key);
  if (statement === undefined) {
    const { tables, raw, method, reusable } = select;
    const ask = () => compileFor(tables, () => raw(...args));
    statement = { ask, tables, method, reusable, digest: null, checked: -1, changed: 0, rows: null, bytes: 0 };
    watch(key, statement);
    answered(statement, method, answer, 0);
  } else if (statement.checked !== sequence) {
    const written = lastTouched(select.tables.reads);
    if (written <= statement.checked) statement.checked = sequence;
    else answered(statement, select.method, answer, written);
  }
  return statement;
}

/** The read in progress rests on this SELECT; null = with arguments nothing can ask again. */
function dependOn(select: Select, statement: StatementRead | null): void {
  if (!frame) return;
  merge(frame.tables, select.tables.reads);
  if (statement) frame.statements.add(statement);
  else merge(frame.coarse, select.tables.reads);
}

/** Run `fn` with the authorizer's answers going to `tables` (a schema change recompiles). */
function compileFor<T>(tables: StatementTables, fn: () => T): T {
  const before = compiling;
  compiling = tables;
  try {
    return fn();
  } finally {
    compiling = before;
  }
}

let tracking = false;
/** The statement being compiled or run, which the authorizer's answers belong to. */
let compiling: StatementTables | null = null;
let readTotalChanges: (() => number) | null = null;
let readDataVersion: (() => number) | null = null;
let seenChanges = -1;
let seenDataVersion = -1;
/** When another process was last looked for: a long job inside one scope looks again. */
let lookedOutside = 0;
const OUTSIDE_LOOK_MS = 2_000;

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

let installing = false;

/**
 * Run `install`, whose db.exec calls only set up the TEMP counters and triggers some signature
 * counts writes by. They are made whenever that signature is first asked for, and change no
 * answer, so they retire nothing.
 */
export function installingCounters<T>(install: () => T): T {
  const outer = installing;
  installing = true;
  try {
    return install();
  } finally {
    installing = outer;
  }
}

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
    if (installing) noticeUnplacedChanges();
    try {
      exec(sql);
    } finally {
      if (installing) seenChanges = readTotalChanges!();
      else noticeUnplacedChanges();
      if (!installing && !TRANSACTION_ONLY.test(sql)) touchEverything();
    }
  };
  tracking = true;
}

let statementIds = 0;

type Select = {
  id: string;
  tables: StatementTables;
  raw: (...args: unknown[]) => unknown;
  method: Method;
  reusable: boolean;
};

function selecting(select: Select) {
  const { id, tables, raw, reusable } = select;
  return function (...args: unknown[]): unknown {
    const watched = frame !== null || (reusable && inRequest());
    const given = watched ? argumentKey(args) : null;
    const key = given === null ? null : id + given;
    if (reusable && key !== null && inRequest()) {
      const known = statementReads.get(key);
      if (performance.now() - lookedOutside > OUTSIDE_LOOK_MS) noticeOutsideWrites();
      if (known !== undefined && known.rows !== null && lastTouched(tables.reads) <= known.checked) {
        dependOn(select, known);
        return handOver(known);
      }
    }
    const before = compiling;
    compiling = tables;
    let answer: unknown;
    try {
      answer = raw(...args);
    } catch (error) {
      noteUnwatchedRead();
      throw error;
    } finally {
      compiling = before;
    }
    if (watched) dependOn(select, key === null ? null : noteAnswer(select, key, args, answer));
    return answer;
  };
}

function changing(tables: StatementTables, raw: (...args: unknown[]) => unknown, step: boolean) {
  return function (...args: unknown[]): unknown {
    if (tables.mutates) noticeUnplacedChanges();
    const before = compiling;
    compiling = tables;
    try {
      return raw(...args);
    } catch (error) {
      noteUnwatchedRead();
      throw error;
    } finally {
      compiling = before;
      if (frame) {
        merge(frame.tables, tables.reads);
        merge(frame.coarse, tables.reads);
        if (step) dependCoarsely(frame, EVERYTHING_BIT);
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
  const id = `${++statementIds}`;
  const reusable = !NOT_THE_ROWS.test(statement.sourceSQL);
  const own = statement as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const method of ["get", "all", "run", "iterate"] as const) {
    const raw = own[method].bind(statement);
    // Rows drawn after iterate() returned are nobody's to vouch for.
    own[method] =
      tables.mutates || method === "iterate" || method === "run"
        ? changing(tables, raw, method === "iterate")
        : selecting({ id: id + method[0], tables, raw, method: method === "get" ? "g" : "a", reusable });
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
  lookedOutside = performance.now();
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
