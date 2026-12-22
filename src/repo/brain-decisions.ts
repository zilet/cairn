import crypto from "node:crypto";
import { db } from "../db.js";
import { addDaysISO, localDateISO, localDayOfStamp } from "./shared.js";
import {
  type BrainDecision,
  type BrainDecisionStatus,
  type BrainSourceRefType,
  normalizeBrainDecision,
} from "../brain/decision-contract.js";
import {
  type BrainExpectation,
  type ProposedExpectation,
  normalizeBrainExpectation,
  normalizeProposedExpectation,
} from "../brain/expectation-contract.js";
import { withSqliteSavepoint } from "./sqlite-savepoint.js";
import { clinicianFloorHolds } from "../brain/autonomy.js";
import {
  MACHINE_PREFIX,
  answeredScanTopics,
  clinicianAskVoice,
  foldedClinicianQuestion,
} from "./brain/clinician-ask.js";
import { unremarkableScanDatesOnFile } from "./scans-on-file.js";
import { retireSupersededExpectations } from "./brain/expectation-arbitration.js";
import { copyDeep, memoKey, requestMemo } from "./request-memo.js";
import { storedSeat, withSeatStamp } from "./team-seats.js";

function json(value: unknown): string | null {
  return value == null ? null : JSON.stringify(value);
}

function parsedObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isoTimestamp(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  return value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
}

/**
 * The LOCAL calendar day a ledger stamp falls on.
 *
 * `created_at`/`applied_at` are INSTANTS — SQLite writes them with `datetime('now')`,
 * which is UTC — while every window below is a local calendar day. Slicing ten
 * characters off the instant answered the question in UTC, and west of Greenwich that
 * is tomorrow for the whole evening: a change applied at 8 PM local time was dated a
 * day into the future, so it sorted above changes that landed after it and fell out of
 * the window it belongs to the moment the window's far edge was today.
 *
 * `effective_date` is already a local date and is read as written; only the instants
 * come through here, which is the same rule `localDayOfStamp` documents.
 */
function stampDay(stamp: unknown): string {
  return localDayOfStamp(stamp) ?? "";
}

function hydrateDecision(row: any): BrainDecision | null {
  if (!row) return null;
  return normalizeBrainDecision({
    ...row,
    reversible: !!row.reversible,
    context: parsedObject(row.context_json),
    action: parsedObject(row.action_json),
    specialist: parsedObject(row.specialist_json),
    created_at: isoTimestamp(row.created_at),
    applied_at: isoTimestamp(row.applied_at) ?? null,
    reverted_at: isoTimestamp(row.reverted_at) ?? null,
  });
}

function hydrateExpectation(row: any): BrainExpectation | null {
  if (!row) return null;
  return normalizeBrainExpectation({
    ...row,
    baseline: parsedObject(row.baseline_json),
    target: parsedObject(row.target_json),
    minimum_data: parsedObject(row.minimum_data_json),
    created_at: isoTimestamp(row.created_at),
  });
}

export function getBrainDecision(id: number): BrainDecision | null {
  // Request-memoized: the changes feed and the ledger readers look the same decisions
  // up by id many times per open.
  if (typeof id === "number")
    return requestMemo(
      `brain_decision:${id}`,
      () => hydrateDecision(db.prepare(`SELECT * FROM brain_decisions WHERE id = ?`).get(id)),
      copyDeep
    );
  return hydrateDecision(db.prepare(`SELECT * FROM brain_decisions WHERE id = ?`).get(id));
}

// The receipt that RETIRED an older draft in favour of this one, when this draft was
// written by a regeneration rather than by an ordinary producer run. That receipt is
// the only durable record of the lineage — the replacement row itself is an ordinary
// draft — and reading it back is how the regeneration bound survives a restart: a
// replacement that goes stale in its turn is held the old way, never regenerated again.
export function regenerationReceiptForDraft(proposalId: number): BrainDecision | null {
  const id = Math.trunc(Number(proposalId));
  if (!(id > 0)) return null;
  return hydrateDecision(
    db
      .prepare(
        `SELECT * FROM brain_decisions
          WHERE json_extract(action_json, '$.regenerated_proposal_id') = ?
          ORDER BY id DESC LIMIT 1`
      )
      .get(id)
  );
}

export function findBrainDecisionByFingerprint(fingerprint: string): BrainDecision | null {
  const key = String(fingerprint || "")
    .trim()
    .slice(0, 160);
  if (!key) return null;
  return hydrateDecision(db.prepare(`SELECT * FROM brain_decisions WHERE input_fingerprint = ?`).get(key));
}

export function listBrainDecisions(
  opts: { status?: BrainDecisionStatus; domain?: string; kind?: string; limit?: number } = {}
): BrainDecision[] {
  const key = memoKey(opts);
  if (key == null) return listBrainDecisionsRead(opts);
  return requestMemo(`list_brain_decisions:${key}`, () => listBrainDecisionsRead(opts), copyDeep);
}

function listBrainDecisionsRead(opts: {
  status?: BrainDecisionStatus;
  domain?: string;
  kind?: string;
  limit?: number;
}): BrainDecision[] {
  const where: string[] = [];
  const args: any[] = [];
  if (opts.status) {
    where.push("status = ?");
    args.push(opts.status);
  }
  if (opts.domain) {
    where.push("domain = ?");
    args.push(String(opts.domain));
  }
  if (opts.kind) {
    where.push("kind = ?");
    args.push(String(opts.kind));
  }
  const limit = Math.max(1, Math.min(500, Math.trunc(Number(opts.limit) || 50)));
  const rows = db
    .prepare(
      `SELECT * FROM brain_decisions${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`
    )
    .all(...args, limit) as any[];
  return rows.map(hydrateDecision).filter((row): row is BrainDecision => row != null);
}

// The decision list as an athlete-visible surface reads it: every stored field, plus
// the one sentence written for a person lifted out of the action payload where no
// reader could find it. Additive — existing consumers of the raw rows are unaffected.
export type ReadableBrainDecision = BrainDecision & { user_explanation: string | null };

export function listReadableBrainDecisions(
  opts: { status?: BrainDecisionStatus; domain?: string; kind?: string; limit?: number } = {}
): ReadableBrainDecision[] {
  return listBrainDecisions(opts).map((decision) => ({
    ...decision,
    user_explanation: decisionExplanation(decision),
  }));
}

// ---- forward + rotation readers ---------------------------------------------
// Both feed calm surfaces, so they return small plain shapes, never raw rows.

// The sentence the conductor wrote FOR the athlete. The case conference emits it on
// every path it takes (applied, held, advisory) as `action.user_explanation`, capped
// at 700 chars by its own contract — it is agent-authored per decision, so it passes
// through verbatim rather than rotating through a variant set. Falls back to the
// decision's `rationale`, which is the same register, when no conference wrote one.
//
// HELD TO THE READING GRAMMAR. `rationale` is the machine register, and some writers
// fill it from the draft's `instruction` — a held conference revision once read back to
// the athlete as "case conference: Unexplained regression requires a revision:
// recovery_wellbeing. …". So each candidate must open on no producer label
// (MACHINE_PREFIX) and carry no snake_case machine token (see athleteExplanation); when
// neither the conductor's sentence nor the rationale does, a plain deterministic
// sentence for the kind of change stands in. Nothing stored is rewritten.
const PLAIN_EXPLANATION: Readonly<Record<string, string>> = {
  nutrition_target: "A change to your calorie and protein targets from the team's latest review.",
  meal_plan: "A refreshed meal plan from the team's latest review.",
  training_target: "A change to your lifting targets from the team's latest review.",
  training_structure: "A change to how your training week is built, from the team's latest review.",
  exercise_rotation: "An exercise swap from the team's latest review.",
  recovery_adjustment: "An easier stretch for recovery, from the team's latest review.",
  lifestyle_adjustment: "A change to a daily habit, from the team's latest review.",
  health_directive: "A note from your latest labs.",
  goal_change: "A change to a goal's timeline, from the team's latest review.",
};

function athleteExplanation(text: unknown): string | null {
  const trimmed = typeof text === "string" ? text.trim() : "";
  // Held to what actually leaked (a producer prefix, a snake_case machine token), NOT the whole
  // reading grammar: that would swap a real sentence ("under your baseline five nights") for filler.
  if (!trimmed || MACHINE_PREFIX.test(trimmed) || /\b[a-z]+_[a-z_]+\b/.test(trimmed)) return null;
  return trimmed.slice(0, 700);
}

export function decisionExplanation(decision: BrainDecision | null | undefined): string | null {
  if (!decision) return null;
  const spoken = (decision.action as any)?.user_explanation;
  const hasSpoken = typeof spoken === "string" && !!spoken.trim();
  const hasRationale = !!String(decision.rationale ?? "").trim();
  if (!hasSpoken && !hasRationale) return null;
  return (
    athleteExplanation(spoken) ??
    athleteExplanation(decision.rationale) ??
    PLAIN_EXPLANATION[String(decision.kind)] ??
    "A change from the team's latest review."
  );
}

// A queued change the athlete will see land soon: an ANNOUNCED decision, or a
// quiet_apply-tier PENDING one, whose effective_date sits in (asOf, asOf+window].
// Mirrors applyDueAnnouncedDecisions' union with the inequality flipped forward.
export interface UpcomingBrainDecision {
  id: number;
  kind: string;
  domain: string;
  summary: string;
  effective_date: string;
  autonomy_tier: string;
  status: string;
  explanation: string | null;
}

export function upcomingBrainDecisions(windowDays = 10, asOf = localDateISO()): UpcomingBrainDecision[] {
  const horizon = addDaysISO(asOf, Math.max(1, Math.trunc(windowDays))) ?? asOf;
  const candidates = [
    ...listBrainDecisions({ status: "announced", limit: 100 }),
    ...listBrainDecisions({ status: "pending", limit: 100 }).filter((d) => d.autonomy_tier === "quiet_apply"),
  ];
  return candidates
    .filter((d) => !!d.effective_date && d.effective_date > asOf && d.effective_date <= horizon)
    .sort((a, b) => String(a.effective_date).localeCompare(String(b.effective_date)))
    .map((d) => ({
      id: Number(d.id),
      kind: String(d.kind),
      domain: String(d.domain),
      summary: String(d.summary ?? ""),
      effective_date: String(d.effective_date),
      autonomy_tier: String(d.autonomy_tier),
      status: String(d.status),
      explanation: decisionExplanation(d),
    }));
}

// The other half of the same question. upcomingBrainDecisions answers "what is
// COMING"; a change that has already landed dropped out of every surface the moment
// its effective date arrived, which is exactly when the athlete starts asking why
// their week looks different.
export interface LandedBrainDecision extends UpcomingBrainDecision {
  landed_date: string;
}

// A landed change speaks through the thing it changed, so this window is short on
// purpose: it exists to explain a week that just moved, not to build a feed. The
// bound is inclusive at both ends, so the default reads the last seven days plus
// today — "this week and the day it started from", not a rolling seven.
export function landedBrainDecisions(windowDays = 7, asOf = localDateISO()): LandedBrainDecision[] {
  const floor = addDaysISO(asOf, -Math.max(1, Math.trunc(windowDays))) ?? asOf;
  const out: LandedBrainDecision[] = [];
  for (const d of listBrainDecisions({ status: "applied", limit: 100 })) {
    const id = Number(d.id);
    // An entry they took off their own food log moved nothing in the week.
    if (!Number.isFinite(id) || d.kind === "food_log_edit") continue;
    const landed = String(d.effective_date ?? "").slice(0, 10) || stampDay(d.applied_at) || stampDay(d.created_at);
    if (!landed || landed < floor || landed > asOf) continue;
    out.push({
      id,
      kind: String(d.kind),
      domain: String(d.domain),
      summary: String(d.summary ?? ""),
      effective_date: String(d.effective_date ?? landed),
      landed_date: landed,
      autonomy_tier: String(d.autonomy_tier),
      status: String(d.status),
      explanation: decisionExplanation(d),
    });
  }
  return out.sort((a, b) => b.landed_date.localeCompare(a.landed_date) || b.id - a.id);
}

// A decision that is WAITING — held for the athlete, or observed without acting.
// Deliberately NOT time-windowed, unlike the landed read above: a hold is not an
// event that recedes into history, it is an open question, and one that ages out
// unseen is the failure this exists to prevent. It stays until it transitions.
//
// Included ONLY when a conductor wrote it a sentence FOR the athlete —
// `action.user_explanation`, and nothing else. decisionExplanation's fallback to
// `rationale` is right for the landed list and the general decisions payload, where
// the reader has already asked to see a record; here it admitted almost every
// `review`/`observed` row, including two writers that are pure bookkeeping (the
// per-directive rows propagation re-derives daily, and the underfuelling
// coordination link, whose rationale is machine register about immutability and
// Undo history). Bookkeeping on a "waiting on you" surface is noise, not
// accountability — and machine register on an athlete surface breaks the
// spokenSignalVoice law outright.
//
// Two kinds are additionally never a waiting question, whatever they carry:
// `health_directive` is re-derived from the markers every day and has its own
// surface, and `day_read` is an observation the Brief already speaks. Tier is NOT
// the filter: both `observe` and `clinician` carry genuine conference output.
//
// `review`/`observed` rows carry no effective_date — nothing was scheduled — so they
// are dated by their creation.
export interface AwaitingBrainDecision extends UpcomingBrainDecision {
  decided_date: string;
  // FOR THE ATHLETE AND THEIR DOCTOR, not a decision the athlete owes the coach
  // (2026-09-25 ruling). True for a hold on the deterministic clinician floor
  // (clinicianFloorHolds) and for a conference's clinical note — the sentence it lifted
  // out of a bundle so the rest could land. Surfaces render these under their own
  // "For you and your doctor" mast, never as "Waiting on you".
  for_clinician: boolean;
  // On a `for_clinician` row only: the one short question the athlete would ask their
  // doctor (clinicianAskVoice, src/repo/brain/clinician-ask.ts), or null when nothing
  // athlete-facing exists — the visit questions then leave it to the ask card.
  clinician_question?: string | null;
}

// A conference's clinical note is information to take to a visit, not an open question,
// so unlike a hold it DOES recede: three weeks, then it lives only in the ledger.
const CLINICIAN_NOTE_WINDOW_DAYS = 21;

const AWAITING_BOOKKEEPING_KINDS = new Set(["health_directive", "day_read"]);

function awaitingExplanation(decision: BrainDecision): string | null {
  // An ask that left Today unanswered (repo/standing-asks.ts) still has to be found here.
  const spoken = (decision.action as any)?.user_explanation || (decision.context as any)?.quiet_line;
  const trimmed = typeof spoken === "string" ? spoken.trim() : "";
  return trimmed ? trimmed.slice(0, 700) : null;
}

function awaitingEntry(
  d: BrainDecision,
  id: number,
  explanation: string,
  effectiveDate: string,
  decidedDate: string,
  forClinician: boolean,
  scansOnFile: () => ReadonlyMap<string, string>
): AwaitingBrainDecision {
  const entry: AwaitingBrainDecision = {
    id,
    kind: String(d.kind),
    domain: String(d.domain),
    summary: String(d.summary ?? ""),
    effective_date: effectiveDate,
    decided_date: decidedDate,
    autonomy_tier: String(d.autonomy_tier),
    status: String(d.status),
    explanation,
    for_clinician: forClinician,
  };
  if (!forClinician) return entry;
  // A clinical ask is agent text, and a conference writes its parallel actions for the
  // team — a clinician's note about the athlete in the third person reached the ask card
  // and the visit questions verbatim. Every surface reads the athlete-register projection;
  // the ledger row keeps what the agent wrote.
  // A scan the ask names that the record now holds, dated on or after the ask, is
  // answered: it leaves the question (and an ask whose every topic is answered asks nothing).
  const voice = clinicianAskVoice(d, answeredScanTopics(decidedDate, scansOnFile()));
  return { ...entry, summary: voice.line, explanation: voice.explanation, clinician_question: voice.question };
}

// THE DOCTOR LIST HOLDS HEALTH (2026-10-02 ruling): labs, scans and clinical findings.
// A training plan draft never lands there, even one the clinician floor holds — it is a
// change to the athlete's week, asked as one ("Waiting on you"), and a doctor is not
// who answers a squat prescription. The floor itself is untouched: the hold still waits,
// and still cannot land without a person.
const TRAINING_PLAN_DOMAINS = new Set(["training", "recovery"]);
const TRAINING_PLAN_KINDS = new Set(["training_target", "exercise_rotation", "training_structure"]);

function forTheDoctor(d: BrainDecision): boolean {
  if (TRAINING_PLAN_DOMAINS.has(String(d.domain)) || TRAINING_PLAN_KINDS.has(String(d.kind))) return false;
  return clinicianFloorHolds(d);
}

export function awaitingBrainDecisions(limit = 20): AwaitingBrainDecision[] {
  const out: AwaitingBrainDecision[] = [];
  let scans: ReadonlyMap<string, string> | null = null;
  const scansOnFile = (): ReadonlyMap<string, string> => {
    if (scans) return scans;
    try {
      scans = unremarkableScanDatesOnFile();
    } catch {
      scans = new Map();
    }
    return scans;
  };
  // `review` only. An `observed` row is an advisory the brain noted and chose not to
  // act on — a report, not a question — and under a "Waiting on you" mast it reads as
  // a task with no door (two July conference readings surfaced that way in September).
  // It stays readable in the decisions ledger, where the reader has asked for a record.
  for (const d of listBrainDecisions({ status: "review", limit: 100 })) {
    const id = Number(d.id);
    const explanation = awaitingExplanation(d);
    if (!Number.isFinite(id) || !explanation) continue;
    if (AWAITING_BOOKKEEPING_KINDS.has(String(d.kind))) continue;
    // A structure REQUEST is the coach's work item, not the athlete's: under lead it is
    // being built (or was built and landed), and asking the athlete to "confirm" it is
    // asking them to approve their own sentence. It is a waiting question only where
    // the posture says so — a `review` hold with `review_required` set, which is what
    // review_everything writes. An `observed` request (the thaw's advisory re-filing)
    // is never one; that is how two answered asks sat in "Waiting on you" for weeks.
    if ((d.action as any)?.kind === "training_structure_request" && (d.context as any)?.review_required !== true) {
      continue;
    }
    // An asked adaptation return (the clinician floor's "bring it back?") is the Brief's
    // own question with its own short life (plan-adaptation-asks.ts): it comes back once
    // there and settles by itself. Listing it here too asked the same thing twice.
    if ((d.context as any)?.review_reason_code === "adaptation_return_ask") continue;
    const decided = String(d.effective_date ?? "").slice(0, 10) || stampDay(d.created_at);
    if (!decided) continue;
    out.push(awaitingEntry(d, id, explanation, String(d.effective_date ?? decided), decided, forTheDoctor(d), scansOnFile));
  }
  // A conference's clinical note restates the standing clinical picture in fresh words every
  // time it meets, so the window held seven near-identical asks for one doctor's visit. They
  // are ONE thing to take to a doctor: the newest note speaks (its own sentence, its id), and
  // its question folds in the topics older notes in the window still raise
  // (foldedClinicianQuestion). Every note stays on the ledger as written.
  const noteFloor = addDaysISO(localDateISO(), -CLINICIAN_NOTE_WINDOW_DAYS) ?? "";
  const notes: { d: BrainDecision; id: number; explanation: string; decided: string }[] = [];
  for (const d of listBrainDecisions({ status: "observed", kind: "case_conference", limit: 100 })) {
    if ((d.context as any)?.for_clinician !== true) continue;
    const id = Number(d.id);
    const explanation = awaitingExplanation(d);
    const decided = stampDay(d.created_at);
    if (!Number.isFinite(id) || !explanation || !decided || decided < noteFloor) continue;
    notes.push({ d, id, explanation, decided });
  }
  notes.sort((a, b) => b.decided.localeCompare(a.decided) || b.id - a.id);
  const [newest] = notes;
  if (newest) {
    const entry = awaitingEntry(newest.d, newest.id, newest.explanation, newest.decided, newest.decided, true, scansOnFile);
    if (notes.length > 1) {
      const folded = foldedClinicianQuestion(
        notes.map((note) => ({ decision: note.d, answered: answeredScanTopics(note.decided, scansOnFile()) }))
      );
      if (folded) entry.clinician_question = folded;
    }
    out.push(entry);
  }
  const cap = Math.max(1, Math.trunc(Number(limit)) || 20);
  return out.sort((a, b) => b.decided_date.localeCompare(a.decided_date) || b.id - a.id).slice(0, cap);
}

// Exercise rotations the brain (or the athlete) applied recently — the signal
// that a stalled-lift read has already been HANDLED and the conductor should
// speak to the new stimulus instead of re-offering buttons. Prefers the
// structured action.swaps written by recordAppliedProposalDecision; falls back
// to the legacy free-text `context.instruction` ("swap X -> Y") so pre-existing
// ledger rows still count.
export interface AppliedRotation {
  from: string;
  to: string;
  date: string; // applied_at (or created_at) local date
}

const SWAP_INSTRUCTION_RE = /^swap\s+(.+?)\s*(?:->|→)\s*(.+)$/i;

export function recentAppliedRotations(days = 21, asOf = localDateISO()): AppliedRotation[] {
  const cutoff = addDaysISO(asOf, -Math.max(1, Math.trunc(days))) ?? asOf;
  const applied = listBrainDecisions({ status: "applied", domain: "training", limit: 100 });
  const out: AppliedRotation[] = [];
  for (const d of applied) {
    const stamp = stampDay(d.applied_at) || stampDay(d.created_at);
    if (!stamp || stamp < cutoff) continue;
    const swaps = Array.isArray((d.action as any)?.swaps) ? ((d.action as any).swaps as any[]) : [];
    let matched = false;
    for (const s of swaps) {
      const from = String(s?.from ?? "").trim();
      const to = String(s?.to ?? "").trim();
      if (from && to) {
        out.push({ from, to, date: stamp });
        matched = true;
      }
    }
    if (matched) continue;
    const instruction = String((d.context as any)?.instruction ?? "").trim();
    const m = SWAP_INSTRUCTION_RE.exec(instruction);
    if (m) out.push({ from: m[1].trim(), to: m[2].trim(), date: stamp });
  }
  return out;
}

// A recently vetoed decision of this kind. Automatic re-proposal paths consult
// this so one "no" is respected for a bounded window instead of being re-asked
// at the next signal boundary (a rejected nutrition target, then a weigh-in that
// re-triggers the same check-in). created_at is SQLite CURRENT_TIMESTAMP (UTC
// text, e.g. "2026-07-13 19:09:48"), so a datetime() comparison against a
// relative modifier works directly. The window string is built from a sanitized
// integer, never raw input.
//
// Two veto shapes count. `rejected`/`reverted` are the explicit "undo/no". A
// `canceled` row counts ONLY when it carries the user-hold marker
// (context_json.held_by_user) stamped by revertDecision when the athlete taps
// "Hold this" on an announced change — a deliberate "not this, for now". SYSTEM
// cancels (cancelAnnouncementsForProposal firing on a weekly supersede, a fresh
// draft retiring an older one) never carry that marker, so they are correctly NOT
// vetoes. `canceled` is deliberately kept OUT of the demotion counters
// (domainShouldDemote) — this read is only about respecting a recent "no" before
// re-proposing the same kind, never about eroding autonomy.
//
// USER_VETO_SQL is that predicate as SQL over a `brain_decisions` row (unaliased
// columns), shared with every reader that asks "did the athlete say no to THIS
// change" rather than to a kind — the rep-range move's ledger (lift-response.ts).
export const USER_VETO_SQL = `(status IN ('rejected','reverted')
           OR (status = 'canceled' AND json_extract(context_json, '$.held_by_user') = 1))`;

export function hasRecentDecisionVeto(kind: string, days = 5): boolean {
  const key = String(kind || "").trim();
  if (!key) return false;
  const window = Math.max(1, Math.trunc(Number(days) || 5));
  const row = db
    .prepare(
      `SELECT 1 FROM brain_decisions
       WHERE kind = ?
         AND created_at >= datetime('now', ?)
         AND ${USER_VETO_SQL}
       LIMIT 1`
    )
    .get(key, `-${window} days`);
  return !!row;
}

/**
 * WHEN the athlete last said no to a kind of decision, with no time window at all —
 * the caller decides how long that "no" stays durable (a recovery-week refusal
 * lasts the block; `hasRecentDecisionVeto` keeps its own bounded five days for the
 * re-propose etiquette). Only a DELIBERATE refusal counts: an announced change the
 * athlete held (`canceled` + `held_by_user`). System cancels carry no marker and
 * are correctly invisible here. Returns the day the hold was recorded
 * (`context.held_by_user_on`, falling back to the decision's own creation date for
 * rows written before that stamp existed), or null.
 *
 * Ordered by the REFUSAL date, not by `created_at`: a decision is created when the
 * change is proposed and held whenever the athlete gets to it, so an older proposal
 * refused today outranks a newer one refused last week. Ordering by the proposal
 * date returned the stale refusal and aged the athlete's most recent "no" out early.
 */
export function latestUserVetoAt(kind: string, domain?: string): string | null {
  const key = String(kind || "").trim();
  if (!key) return null;
  const scope = String(domain || "").trim();
  try {
    const row = db
      .prepare(
        `SELECT json_extract(context_json, '$.held_by_user_on') AS held_on, created_at
           FROM brain_decisions
          WHERE kind = ?
            AND (? = '' OR domain = ?)
            AND status = 'canceled'
            AND json_extract(context_json, '$.held_by_user') = 1
          ORDER BY COALESCE(json_extract(context_json, '$.held_by_user_on'), date(created_at)) DESC,
                   created_at DESC, id DESC
          LIMIT 1`
      )
      .get(key, scope, scope) as { held_on?: string; created_at?: string } | undefined;
    // The stamp is a UTC instant: the refusal day is the athlete's own.
    const at = String(row?.held_on ?? "").trim() || stampDay(row?.created_at);
    return at || null;
  } catch {
    return null;
  }
}

// THE SEAT RIDES THE ROW. Every write stamps `specialist.seat` — which of the six seats
// (src/repo/team-seats.ts) made this call — so the team's week can say "Strength" or
// "Fuel" beside a change instead of an anonymous team. A seat the writer passed
// explicitly wins; otherwise it is derived from the row being written (its kind,
// domain, source and what it changed), and a patch re-derives it from the patched row
// so a row whose kind moved never keeps a stale seat. A conference's opinions in the
// same blob are untouched. Older rows carry no stamp; readers derive the same seat.
function stampSeat(decision: BrainDecision, explicitSpecialist: unknown): BrainDecision {
  return {
    ...decision,
    specialist: withSeatStamp(decision, storedSeat(explicitSpecialist)) as BrainDecision["specialist"],
  };
}

export function insertBrainDecision(value: unknown): BrainDecision {
  const parsed = normalizeBrainDecision(value);
  if (!parsed) throw new Error("invalid brain decision");
  const normalized = stampSeat(parsed, parsed.specialist);
  const insert = db.prepare(
    `INSERT OR IGNORE INTO brain_decisions
      (effective_date, kind, domain, summary, rationale, source, source_ref_type, source_ref_key,
       status, autonomy_tier, risk_class, reversible, input_fingerprint, context_json, action_json,
       specialist_json, applied_at, reverted_at, superseded_by, evaluator_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const info = insert.run(
    normalized.effective_date,
    normalized.kind,
    normalized.domain,
    normalized.summary,
    normalized.rationale,
    normalized.source,
    normalized.source_ref_type,
    normalized.source_ref_key,
    normalized.status,
    normalized.autonomy_tier,
    normalized.risk_class,
    normalized.reversible ? 1 : 0,
    normalized.input_fingerprint,
    json(normalized.context),
    json(normalized.action),
    json(normalized.specialist),
    normalized.applied_at,
    normalized.reverted_at,
    normalized.superseded_by,
    normalized.evaluator_version
  );
  const stored =
    Number(info.changes) > 0
      ? getBrainDecision(Number(info.lastInsertRowid))
      : normalized.input_fingerprint
        ? findBrainDecisionByFingerprint(normalized.input_fingerprint)
        : null;
  if (!stored) throw new Error("brain decision was not stored");
  return stored;
}

/**
 * Move a decision to a new lifecycle status, cancelling its live expectations when the
 * status is terminal.
 *
 * `keepExpectations` opts OUT of that cancel, for the one case where retiring the
 * decision does not retire the question it asked: a day-read whose outcome the day has
 * already decided (see dayReadOutcomeLocked in repo/brain/read-adherence.ts). It
 * defaults to false, so every other caller — supersedeReviewDecisionsForProposal, the
 * autonomy layer, revert/reject — keeps its existing semantics exactly.
 */
export function transitionBrainDecision(
  id: number,
  status: BrainDecisionStatus,
  opts: { supersededBy?: number | null; effectiveDate?: string | null; keepExpectations?: boolean } = {}
): BrainDecision | null {
  return withSqliteSavepoint(`transition_decision_${Math.trunc(Number(id))}`, () => {
    const current = getBrainDecision(id);
    if (!current) return null;
    const nowColumn =
      status === "applied"
        ? ", applied_at = COALESCE(applied_at, datetime('now'))"
        : status === "reverted"
          ? ", reverted_at = COALESCE(reverted_at, datetime('now'))"
          : "";
    db.prepare(
      `UPDATE brain_decisions SET status = ?, superseded_by = ?, effective_date = COALESCE(?, effective_date)${nowColumn} WHERE id = ?`
    ).run(status, opts.supersededBy ?? current.superseded_by, opts.effectiveDate ?? null, id);
    if (!opts.keepExpectations && ["reverted", "superseded", "canceled", "rejected"].includes(status)) {
      db.prepare(
        `UPDATE brain_expectations SET status = 'canceled' WHERE decision_id = ? AND status IN ('pending','mature')`
      ).run(id);
    }
    return getBrainDecision(id);
  });
}

// Every live `review` brain_decision holding ONE plan proposal, OLDEST FIRST.
//
// Asked of SQLite BY PROPOSAL ID, the way listReviewHeldProposals does, and that is the
// whole point. This used to be a page of the ledger — listBrainDecisions({status:'review',
// limit:100}) — filtered in JS, so it only ever saw the NEWEST hundred review rows. Review
// is a shared status: a chat structure request sits there while the coach builds, an
// unanswered one is re-filed there, and every other hold in the queue competes for the
// same hundred slots. Past that, an OLDER hold on this draft fell out of the page entirely
// — so the premise-gone retirement left it open behind a dead draft, and the duplicate
// fold re-created the second ask it exists to prevent.
//
// BOTH ways a hold names its draft are matched, the same pair the thaw resolves a proposal
// id from: the `plan_proposal` source ref, and `action.proposal_id`.
//
// The oldest is the ask the athlete has actually been looking at, so it sorts first and
// keeps its place in the queue.
export function listReviewDecisionsForProposal(proposalId: number, limit = 200): BrainDecision[] {
  const id = Math.trunc(Number(proposalId));
  if (!(id > 0)) return [];
  const rows = db
    .prepare(
      `SELECT * FROM brain_decisions
        WHERE status = 'review'
          AND (
            (source_ref_type = 'plan_proposal' AND source_ref_key = ?)
            OR json_extract(action_json, '$.proposal_id') = ?
          )
        ORDER BY id ASC
        LIMIT ?`
    )
    .all(String(id), id, Math.max(1, Math.trunc(limit))) as any[];
  return rows.map(hydrateDecision).filter((decision): decision is BrainDecision => !!decision);
}

// Retire every live `review` brain_decision that holds this plan proposal to
// 'superseded'. A held draft's terminal transition (applied / discarded /
// superseded) makes its outstanding review hold moot — the hold said "wait", and
// the proposal has now landed or been retired — so a dangling open review row must
// never keep reading as an active hold (listReviewHeldProposals / planDraftCandidate).
// Idempotent: a double-call after the rows are already superseded is a no-op. This is
// the shared repo-level implementation; the autonomy layer's supersedePriorReviewHolds
// delegates here so the two never drift.
export function supersedeReviewDecisionsForProposal(proposalId: number): void {
  for (const decision of listReviewDecisionsForProposal(proposalId)) {
    if (decision.id != null) transitionBrainDecision(decision.id, "superseded");
  }
}

// Every live `review` row that names a DRAFT — a plan proposal, or a meal-plan week —
// OLDEST FIRST, whatever its age.
//
// The sweep that reads this asks one question of each row: is the draft behind it still
// live? That question is only answerable for a row that names one, so the source types
// are filtered in SQL rather than in JS — a structure request (`source_ref_type` null)
// names no draft and is never in this list. Oldest first because the rows that have sat
// longest are the ones most likely to have outlived what they were asking about.
export function listDraftBackedReviewDecisions(limit = 200): BrainDecision[] {
  const rows = db
    .prepare(
      `SELECT * FROM brain_decisions
        WHERE status = 'review'
          AND source_ref_type IN ('plan_proposal','meal_plan')
          AND source_ref_key IS NOT NULL
        ORDER BY id ASC
        LIMIT ?`
    )
    .all(Math.max(1, Math.trunc(Number(limit) || 200))) as any[];
  return rows.map(hydrateDecision).filter((decision): decision is BrainDecision => !!decision);
}

// The decision that APPLIED a LATER row of the same source table — the newer meal-plan
// week that took a retired one's place. Asked in SQL by ref key rather than read out of
// a page of recent decisions, because the row that superseded a four-week-old hold is
// exactly the one a recent-N window cannot promise to contain.
//
// `source_ref_key` is TEXT holding an integer id, so the comparison and the ordering
// both CAST — otherwise '9' sorts above '30'. The newest KEY wins, with the decision id
// breaking a tie, so the answer is the latest landing rather than the latest write.
export function appliedDecisionForNewerSource(
  sourceRefType: BrainSourceRefType,
  afterKey: number
): BrainDecision | null {
  const after = Math.trunc(Number(afterKey));
  if (!Number.isFinite(after)) return null;
  return hydrateDecision(
    db
      .prepare(
        `SELECT * FROM brain_decisions
          WHERE status = 'applied'
            AND source_ref_type = ?
            AND CAST(source_ref_key AS INTEGER) > ?
          ORDER BY CAST(source_ref_key AS INTEGER) DESC, id DESC
          LIMIT 1`
      )
      .get(String(sourceRefType), after)
  );
}

export function patchBrainDecision(id: number, patch: Partial<BrainDecision>): BrainDecision | null {
  const current = getBrainDecision(id);
  if (!current) return null;
  const parsed = normalizeBrainDecision({ ...current, ...patch, id: current.id, created_at: current.created_at });
  if (!parsed) throw new Error("invalid brain decision patch");
  const normalized = stampSeat(parsed, patch.specialist);
  db.prepare(
    `UPDATE brain_decisions SET effective_date=?, kind=?, domain=?, summary=?, rationale=?, source=?,
      source_ref_type=?, source_ref_key=?, status=?, autonomy_tier=?, risk_class=?, reversible=?,
      input_fingerprint=?, context_json=?, action_json=?, specialist_json=?, applied_at=?, reverted_at=?,
      superseded_by=?, evaluator_version=? WHERE id=?`
  ).run(
    normalized.effective_date,
    normalized.kind,
    normalized.domain,
    normalized.summary,
    normalized.rationale,
    normalized.source,
    normalized.source_ref_type,
    normalized.source_ref_key,
    normalized.status,
    normalized.autonomy_tier,
    normalized.risk_class,
    normalized.reversible ? 1 : 0,
    normalized.input_fingerprint,
    json(normalized.context),
    json(normalized.action),
    json(normalized.specialist),
    normalized.applied_at,
    normalized.reverted_at,
    normalized.superseded_by,
    normalized.evaluator_version,
    id
  );
  return getBrainDecision(id);
}

// The undo snapshot kinds. 'goal_date' joined them with heads-up autonomy: a goal date
// that adapts from the signals is only allowed to announce because putting it back is
// one tap, so the rollback has to exist before the write does.
export type BrainRollbackKind =
  | "training_plan"
  | "nutrition_target"
  | "meal_plan"
  | "recovery_cycle"
  | "goal_date"
  | "garmin_strength"
  // The athlete's training drive / dated push stance (src/domain/training/training-drive.ts).
  | "training_stance"
  // The athlete's stated run week / quality session (src/domain/training/stated-input.ts).
  | "endurance_schedule"
  // A finished race's lessons for the next build (src/repo/build-levers.ts).
  | "build_levers"
  // The session the athlete asked chat for today (src/domain/training/chat-today-session.ts).
  | "daily_session"
  // A food entry the athlete took off the log (src/domain/nutrition/food-removal.ts).
  | "food_note"
  // A session moved to another weekday (src/domain/training/lift-move.ts).
  | "strength_schedule"
  // What they said they have to train with (src/domain/training/stated-equipment.ts).
  | "equipment"
  // Something they plan to do besides the plan (src/domain/training/planned-activity.ts).
  | "planned_activity";

const BRAIN_ROLLBACK_KINDS: readonly BrainRollbackKind[] = [
  "training_plan",
  "nutrition_target",
  "meal_plan",
  "recovery_cycle",
  "goal_date",
  "garmin_strength",
  "training_stance",
  "endurance_schedule",
  "build_levers",
  "daily_session",
  "food_note",
  "strength_schedule",
  "equipment",
  "planned_activity",
];

export function saveBrainRollback(decisionId: number, kind: BrainRollbackKind, payload: unknown): boolean {
  if (!getBrainDecision(decisionId)) return false;
  const encoded = JSON.stringify(payload);
  if (Buffer.byteLength(encoded, "utf8") > 256 * 1024) throw new Error("rollback snapshot exceeds 256 KiB");
  db.prepare(
    `INSERT INTO brain_rollbacks (decision_id, kind, payload_json) VALUES (?, ?, ?)
     ON CONFLICT(decision_id) DO UPDATE SET kind=excluded.kind, payload_json=excluded.payload_json, created_at=datetime('now')`
  ).run(decisionId, kind, encoded);
  return true;
}

export function getBrainRollback(decisionId: number): { kind: BrainRollbackKind; payload: any } | null {
  const row = db.prepare(`SELECT kind, payload_json FROM brain_rollbacks WHERE decision_id = ?`).get(decisionId) as any;
  if (!row || !BRAIN_ROLLBACK_KINDS.includes(String(row.kind) as BrainRollbackKind)) return null;
  try {
    return { kind: row.kind, payload: JSON.parse(row.payload_json) };
  } catch {
    return null;
  }
}

/**
 * True when a decision's training-plan snapshot shows there was NO plan to lift from
 * before it — the first week, composed onto an empty plan (the welcome). Such a week is
 * not a change to an earlier one: there is no "previous week" to restore, and it is not
 * overnight news on Today. v2 payloads carry `before`; a legacy v1 payload IS the before.
 */
export function rollbackBuiltOnEmptyPlan(decisionId: number): boolean {
  const rollback = getBrainRollback(decisionId);
  if (!rollback || rollback.kind !== "training_plan") return false;
  const before = Array.isArray(rollback.payload) ? rollback.payload : rollback.payload?.before;
  if (!Array.isArray(before)) return false;
  return !before.some((day: any) => Array.isArray(day?.items) && day.items.length > 0);
}

// ---------------------------------------------------------------------------
// Rollback evidence (W3.2): `brain_rollbacks` is written on every reversible
// decision but, until now, was only ever READ BACK to perform the undo itself —
// never as evidence about whether that DECISION KIND belongs in the coaching
// loop at all. A revert is the strongest "no" available: the change already
// applied, and the athlete deliberately walked it back, which is stronger
// evidence than an unprompted day-read verdict the athlete never acted on. So it
// gets a weight NEAR (not above) an applied/kept decision's own weight — an undo
// can never outrank the athlete's affirmative record for the same kind.
//
// This is intentionally a small, standalone read (not folded into
// evaluatedDecisionRows' verdict pipeline): W3.1's kind-weighting table lands in
// parallel and is expected to call/extend this rather than duplicate the query,
// which is why the join and the weight constant live here as one seam.
// ---------------------------------------------------------------------------

// `brain_decisions.kind` grouping — the decision KIND being reverted (e.g.
// 'nutrition_target', 'training_plan_change'), never `brain_rollbacks.kind`
// (the undo-snapshot shape from BrainRollbackKind above — a different vocabulary).
export interface RollbackEvidenceGroup {
  kind: string;
  domain: string;
  count: number;
  last_reverted_at: string | null;
}

// Near-`applied` weight, deliberately just under 1 — see the section doc above.
export const ROLLBACK_EVIDENCE_WEIGHT = 0.9;

// Rollback shapes that undo the athlete's OWN statement (a push stance, a stated run
// week) — never a change the brain made, so never evidence about the brain's calls.
const STATED_ROLLBACK_KINDS: ReadonlySet<string> = new Set(["training_stance", "endurance_schedule", "daily_session", "food_note", "strength_schedule", "equipment", "planned_activity"]);

// Is this reverted row the athlete taking back their own word rather than undoing a
// brain change? An observe-tier row records what they said (nothing was decided for
// them), and a stated statement carries `context.stated_by_athlete` /
// `training_drive_stance` — taking it back says nothing about how the coach decides.
function revertedOwnStatement(row: {
  rollback_kind?: unknown;
  autonomy_tier?: unknown;
  context_json?: unknown;
}): boolean {
  if (STATED_ROLLBACK_KINDS.has(String(row.rollback_kind ?? ""))) return true;
  if (String(row.autonomy_tier ?? "") === "observe") return true;
  const context = parsedObject(row.context_json);
  return !!context && (context.stated_by_athlete === true || context.training_drive_stance === true);
}

// Every decision kind with at least one REVERTED decision that carries a rollback
// snapshot, most-recently-reverted first. Bounded and read-only; callers gate
// their own "is this repeated" threshold (a single revert is a real signal on its
// own — unlike a dismissal, an athlete does not revert idly — but a repeat is
// what the reaction-model producer below actually surfaces). The athlete undoing
// their OWN statement (revertedOwnStatement) is not a brain change being refused, so
// it never counts here.
export function rollbackEvidenceByKind(limit = 200): RollbackEvidenceGroup[] {
  let rows: any[] = [];
  try {
    rows = db
      .prepare(
        `SELECT d.kind AS kind, d.domain AS domain, d.reverted_at AS reverted_at,
                r.kind AS rollback_kind, d.autonomy_tier AS autonomy_tier, d.context_json AS context_json
           FROM brain_rollbacks r
           JOIN brain_decisions d ON d.id = r.decision_id
          WHERE d.status = 'reverted'
          ORDER BY d.reverted_at DESC
          LIMIT ?`
      )
      .all(Math.max(1, Math.trunc(limit))) as any[];
  } catch {
    return [];
  }
  const groups = new Map<string, RollbackEvidenceGroup>();
  for (const row of rows) {
    if (revertedOwnStatement(row)) continue;
    const kind = String(row?.kind ?? "").trim();
    if (!kind) continue;
    const g = groups.get(kind) ?? { kind, domain: String(row?.domain ?? ""), count: 0, last_reverted_at: null };
    g.count++;
    const at = row?.reverted_at ? String(row.reverted_at) : null;
    if (at && (!g.last_reverted_at || at > g.last_reverted_at)) g.last_reverted_at = at;
    groups.set(kind, g);
  }
  return [...groups.values()];
}

export function insertBrainExpectation(decisionId: number, value: ProposedExpectation | unknown): BrainExpectation {
  const proposed = normalizeProposedExpectation(value);
  if (!proposed) throw new Error("invalid brain expectation");
  if (!getBrainDecision(decisionId)) throw new Error(`No brain decision ${decisionId}`);
  const info = db
    .prepare(
      `INSERT INTO brain_expectations
      (decision_id, metric_key, subject_key, direction, baseline_json, target_json, window_start,
       window_end, minimum_data_json, confounder_policy, confidence, status, evaluator, evaluator_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    )
    .run(
      decisionId,
      proposed.metric_key,
      proposed.subject_key,
      proposed.direction,
      json(proposed.baseline),
      json(proposed.target),
      proposed.window_start,
      proposed.window_end,
      json(proposed.minimum_data),
      proposed.confounder_policy,
      proposed.confidence,
      proposed.evaluator,
      proposed.evaluator_version
    );
  const stored = getBrainExpectation(Number(info.lastInsertRowid));
  if (!stored) throw new Error("brain expectation was not stored");
  // The newest change owns the metric: this window either retires the older ones it
  // overtook or — thawed out of cold storage onto a decision that only just applied —
  // arrives retired behind a newer one. Either way exactly one live window survives per
  // metric + subject, which is what lets the survivor reach a verdict instead of being
  // annihilated into `inconclusive` by the confounder rule. The rule itself lives in
  // ./brain/expectation-arbitration.js, shared with the repair migration that applied it
  // to the rows written before it existed.
  retireSupersededExpectations(db, { expectationId: stored.id! });
  return getBrainExpectation(stored.id!) ?? stored;
}

export function getBrainExpectation(id: number): BrainExpectation | null {
  return hydrateExpectation(db.prepare(`SELECT * FROM brain_expectations WHERE id = ?`).get(id));
}

export function listBrainExpectations(
  opts: { decisionId?: number; status?: string; matureOnOrBefore?: string; limit?: number } = {}
): BrainExpectation[] {
  const where: string[] = [];
  const args: any[] = [];
  if (opts.decisionId) {
    where.push("decision_id = ?");
    args.push(opts.decisionId);
  }
  if (opts.status) {
    where.push("status = ?");
    args.push(opts.status);
  }
  if (opts.matureOnOrBefore) {
    where.push("window_end <= ?");
    args.push(opts.matureOnOrBefore);
  }
  const limit = Math.max(1, Math.min(1000, Math.trunc(Number(opts.limit) || 100)));
  const rows = db
    .prepare(
      `SELECT * FROM brain_expectations${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY window_end, id LIMIT ?`
    )
    .all(...args, limit) as any[];
  return rows.map(hydrateExpectation).filter((row): row is BrainExpectation => row != null);
}

export function setBrainExpectationStatus(id: number, status: BrainExpectation["status"]): BrainExpectation | null {
  db.prepare(`UPDATE brain_expectations SET status = ? WHERE id = ?`).run(status, id);
  return getBrainExpectation(id);
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function brainDecisionFingerprint(value: unknown): string {
  return crypto.createHash("sha256").update(stable(value)).digest("hex");
}

// The one write service for decisions and attached expectations. Keeping the
// implementation beside the transaction-owning repository lets existing apply
// paths record synchronously without introducing a repo -> domain dependency;
// src/domain/brain/decision-service.ts is the use-case export for surfaces.
export function recordDecision(
  input: unknown,
  expectations: ProposedExpectation[] = []
): {
  decision: BrainDecision;
  expectations: BrainExpectation[];
} {
  const record = input && typeof input === "object" ? { ...(input as Record<string, unknown>) } : input;
  if (record && typeof record === "object" && !(record as any).input_fingerprint) {
    const rootFingerprint = brainDecisionFingerprint({
      kind: (record as any).kind,
      source_ref_type: (record as any).source_ref_type,
      source_ref_key: (record as any).source_ref_key,
      effective_date: (record as any).effective_date,
      action: (record as any).action,
    });
    let fingerprint = rootFingerprint;
    let existing = findBrainDecisionByFingerprint(fingerprint);
    let lifecycleAfter: number | null = null;
    const scheduling = ["review", "announced", "pending"].includes(String((record as any).status));
    const terminal = new Set(["canceled", "rejected", "reverted", "superseded"]);
    // A terminal row is immutable history, not ownership of a new scheduling
    // attempt. Walk the lifecycle chain until we find either a live owner or a
    // free fingerprint; repeated retries while live remain idempotent.
    while (scheduling && existing && terminal.has(String(existing.status))) {
      lifecycleAfter = Number(existing.id);
      fingerprint = brainDecisionFingerprint({ root_fingerprint: rootFingerprint, lifecycle_after: lifecycleAfter });
      existing = findBrainDecisionByFingerprint(fingerprint);
    }
    (record as any).input_fingerprint = fingerprint;
    if (lifecycleAfter != null) {
      const context =
        (record as any).context &&
        typeof (record as any).context === "object" &&
        !Array.isArray((record as any).context)
          ? (record as any).context
          : {};
      (record as any).context = { ...context, lifecycle_after_decision_id: lifecycleAfter };
    }
  }
  const normalized = normalizeBrainDecision(record);
  if (!normalized) throw new Error("invalid brain decision");
  return withSqliteSavepoint("record_decision", () => {
    const decision = insertBrainDecision(normalized);
    const existing = new Set(
      listBrainExpectations({ decisionId: decision.id! }).map(
        (item) => `${item.metric_key}|${item.subject_key}|${item.window_end}`
      )
    );
    const stored = expectations
      .filter((item) => !existing.has(`${item.metric_key}|${item.subject_key}|${item.window_end}`))
      .map((expectation) => insertBrainExpectation(decision.id!, expectation));
    return { decision, expectations: stored };
  });
}
