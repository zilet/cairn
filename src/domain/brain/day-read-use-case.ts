import { withRunDaySteer } from "../../repo/run-day-steer.js";
import { noLiftingScreens } from "../../repo/lifting-screens.js";
import { agentStatusFor } from "../../coachOps.js";
import { db } from "../../db.js";
import {
  computeCanonicalDayRead,
  computeDayRead,
  dayReadFactsMoved,
  dayReadProseConsistencyIssue,
  localToday,
  writeAgentlessDayRead,
} from "../../dayread.js";
import { ensureDayReadRefresh, scheduleDayReadRefresh } from "../../dayread-refresh.js";
import {
  dayRead,
  dayReadHeadline,
  dayReadPeriodizationContext,
  dayReadProseIdentity,
  discardDayRead,
  forwardLook,
  getCachedDayRead,
  keepDayPick,
  replaceStaleDayReadOverride,
  saveDayRead,
  type DayRead,
  type DayReadDecision,
  type DayReadPeriodizationContext,
} from "../../repo/intelligence.js";
import { morningReview, type MorningReview } from "../../repo/brain/morning-review.js";
import { recordSuggestion } from "../../repo/memory.js";
import { buildRecoveryMenu, type RecoveryMenu } from "../../repo/recovery-menu.js";
import { buildRunLegChoice, type RunLegChoice } from "../../repo/run-leg-choice.js";
import { weekWins } from "../../repo/sessions.js";
import { todayStrengthLine, type TodayStrengthLine } from "../../repo/today-strength-line.js";
import { trainingDriveRead } from "../../repo/training-drive-read.js";
import type { ClientTrainingDriveRead } from "../../contracts/training-drive.js";
import { getTrajectory } from "../../repo/trajectory.js";
import { decideTodayAttention, type TodayAttention } from "./today-attention.js";

type AgentStatus = ReturnType<typeof agentStatusFor>;

export interface DayReadResult {
  kind: "train" | "easy" | "rest" | "done";
  focus: string | null;
  why: string;
  est_minutes: number | null;
  signals: Record<string, unknown>;
  headline?: string;
  source?: string;
  cached?: boolean;
  forward: string | null;
  arc: string | null;
  // The ledger metadata the read carries, reusing the repo layer's own definition
  // (same seam as DayReadPeriodizationContext below) so the response cannot drift
  // from what dayread.ts writes. Optional to match what attachDayReadContext can
  // actually produce: it casts a plain read through, and a legacy cached row
  // (written before the decision metadata existed) carries none of these.
  // ClientDayRead has always said so.
  decision?: DayReadDecision;
  input_fingerprint?: string;
  // When the evidence behind the read last landed (see evidenceAsOf below). Absent
  // when no fresh evidence has a sync row to point at.
  evidence_as_of?: string;
  computed_at?: string;
  // A hand-authored read (the demo seed's Brief) pinned against recompute.
  curated?: boolean;
  // The optional guided recovery menu on a rest/easy day (never dayRead-computed,
  // never persisted — derived fresh alongside forward/arc; see attachDayReadContext).
  recovery?: RecoveryMenu | null;
  // The same trained-days/new-bests rollup the done card's week footnote reads
  // (today-session-status-client.ts doneWeekHtml), threaded onto rest/easy Briefs
  // too — the reassurance matters most on a day with no session card to carry it.
  // Never persisted (derived fresh, same precedent as recovery); absent on a
  // zero-training week (absence is not failure — the client renders nothing).
  week?: { trained_days_7: number; prs: number } | null;
  // The morning wake-up review (W4.7): one short past-tense passage above
  // today's suggestion, plus an optional landed win. Never persisted (derived
  // fresh, same precedent as forward/arc/week/recovery); absent entirely when
  // there's nothing to say — silence is the calm default, not a failure state.
  look_back?: MorningReview | null;
  // The one "today's lift" line every strength surface prints verbatim (see
  // repo/today-strength-line.ts). Derived fresh per response, never persisted.
  strength_line?: TodayStrengthLine | null;
  // A run already in today and a leg day still to lift: upper instead / lighter
  // legs / rest (repo/run-leg-choice.ts). Derived fresh, never persisted; absent
  // whenever the offer does not apply.
  run_leg_choice?: RunLegChoice | null;
  // The training drive on a push day (repo/training-drive-read.ts): what the athlete
  // asked for, what it opens, and — when something holds today back — the honest
  // "why not more" (`push.today.line`). Absent on a steady drive with no stance just
  // ended. Derived fresh per response, never persisted.
  push?: ClientTrainingDriveRead | null;
  periodization_context: DayReadPeriodizationContext;
  // Which Today surface earns the position of prominence (see today-attention.ts).
  // Optional by contract: absent on any non-live date and on any failure, and the
  // client renders exactly as it did before the field existed.
  attention?: TodayAttention;
  agent_status?: AgentStatus;
  agent_issue?: "invalid_response" | "unreachable";
  error?: string;
  [key: string]: unknown;
}

// DayReadPeriodizationContext now lives in the repo layer, so the Brief RESPONSE
// and the day-read PROMPT read one definition (the agent needs to know it is on
// day 3 of 7 of a deload as much as the client does). It is deliberately NOT
// re-exported from here: brain/index.ts already `export *`s both this module and
// repo/intelligence.js, so a re-export would surface the same name down two paths
// and read as a duplicate export. Import it from the repo module.

export interface ReadTodayOptions {
  date?: string;
  override?: string;
  agent?: string;
  reset?: boolean;
  recordOutcome?: boolean;
}

// (A byte-identical copy of the headline literals used to live here, a third
// implementation alongside dayread.ts's and the recovery-week clamp's. The one
// rotated implementation now lives beside the rest of the Brief's vocabulary in
// repo/day-read.ts, and takes the date it is speaking for.)

// ---------- WHEN THE EVIDENCE LANDED, NOT WHEN THE SENTENCE WAS WRITTEN ----------
//
// The Brief's stamp said one thing — "Updated 4:00 AM" — for two different facts,
// and the client has long been ready to say both ("As of 7:39 sync" over "Read at
// 4:00 AM"). Nothing on the server ever emitted the first half, so the midnight
// rollover recompute's own clock read as the age of the athlete's data.
//
// Two rules keep this honest. It reads only evidence the signal state itself
// resolved `fresh` — a stale reading is absent everywhere else and must not date
// the Brief either. And it returns an INSTANT or nothing: observations carry a
// wake-day DATE, and rendering a bare date through the client's clock formatter
// would print a midnight no sync ever happened at. The instant comes from the row
// the sync actually wrote, so the label ("As of … sync") is literally true; with no
// such row the key is omitted and the client falls back to computed_at, which is
// exactly the pre-existing single line.
function evidenceAsOf(read: Record<string, unknown>): string | null {
  try {
    const state = (read?.signals as { signal_state?: any } | undefined)?.signal_state;
    const dimensions = state?.dimensions;
    if (!dimensions || typeof dimensions !== "object") return null;
    const dates = new Set<string>();
    for (const dimension of Object.values(dimensions as Record<string, any>)) {
      for (const item of Array.isArray(dimension?.evidence) ? dimension.evidence : []) {
        if (item?.freshness !== "fresh") continue;
        const date = String(item?.date ?? "");
        if (/^\d{4}-\d{2}-\d{2}$/.test(date)) dates.add(date);
      }
    }
    if (!dates.size) return null;
    const list = [...dates];
    const landed = db
      .prepare(
        `SELECT MAX(COALESCE(updated_at, created_at)) AS at FROM garmin_daily_metrics
          WHERE date IN (${list.map(() => "?").join(",")})`
      )
      .get(...list) as { at?: string | null } | undefined;
    const at = landed?.at ? String(landed.at).trim() : "";
    if (!at) return null;
    // SQLite's datetime('now') is UTC with no zone marker, and the client parses this
    // with `new Date(...)` — which reads a bare stamp as LOCAL time and would shift
    // the label by the whole offset. Say UTC explicitly.
    return /[Zz]$|[+-]\d{2}:?\d{2}$/.test(at) ? at : `${at.replace(" ", "T")}Z`;
  } catch {
    return null;
  }
}

export function attachDayReadContext(readDate: string, read: Record<string, unknown>): DayReadResult {
  let arc: string | null = null;
  try {
    arc = getTrajectory(readDate)?.line ?? null;
  } catch {
    arc = null;
  }

  // The forward line rides on done days too: forwardLook() names "Next" only
  // once today's lift is logged — the day AFTER it. On a cardio-only done day the
  // still-unstarted lift is TODAY's, and the strength line below names it ("Run in
  // · Pull still open"); focus/est_minutes stay null on done (that contract is
  // enforced upstream by enforceCompletionContract).
  let forward: string | null = null;
  try {
    forward = forwardLook(readDate).text || null;
  } catch {
    forward = null;
  }

  const periodizationContext = dayReadPeriodizationContext(readDate);

  // The Today lead arbitration. Every Brief response — REST, MCP and agentJobs
  // alike — flows through here, so all three agree on what leads today. Null
  // (past date, or any failure inside) simply omits the key.
  let attention = null as ReturnType<typeof decideTodayAttention>;
  try {
    attention = decideTodayAttention(readDate, read);
  } catch {
    attention = null;
  }

  // Today's lift, named by the plan day and read off the log — the Brief prints the
  // same line the Session header, week strip and Train overview print. Read before the
  // recovery menu, which defers to it (below).
  let strengthLine: TodayStrengthLine | null = null;
  try {
    strengthLine = todayStrengthLine(readDate);
  } catch {
    strengthLine = null;
  }

  // The guided recovery menu (Track D): a rest/easy Brief is never a void. Same
  // precedent as forward/arc above — derived fresh per response, never cached
  // or persisted, so it always reflects today's live symptom/load state.
  //
  // …and for the same reason, only on a day the athlete can still act on. The menu
  // is an invitation to move NOW, grounded in today's live symptom and load state;
  // offered against a routed past date it invites a session that day is over for,
  // and it would be grounded in today's symptoms rather than that day's anyway.
  // `attention` above declines past dates on the same reasoning.
  //
  // …and never on an EASY day whose run is already in and whose lift is still open
  // (2026-10-06). The strength line already says so and offers that lift, held light
  // ("Run in · Push still open" — "Push is still there, held light"), and the read's own
  // sentence names both halves; a menu of walks and mobility beside them told a second
  // story that ignored both the run already logged and the session still waiting. The
  // line is the one source for that state — this only reads it. A REST read keeps its
  // menu: the lift there is "still yours if you want it", not the day's offer.
  //
  // …and only when the read ITSELF offered that lift (`signals.lift_open_easy.offered`,
  // day-read.ts). An easy read that is easy for a protective reason — an injury, an
  // illness, pain, a rest-grade morning, a fresh deciding brake — withholds the offer,
  // and then the menu stays: the quiet day's offer is recovery, not a lighter lift. A
  // cached read from before the gate carries no flag and keeps its menu (the safe side).
  const readOffersLift = (read.signals as { lift_open_easy?: { offered?: unknown } } | null | undefined)
    ?.lift_open_easy?.offered === true;
  const liftOpenOnEasy =
    String(read.kind ?? "") === "easy" &&
    readOffersLift &&
    strengthLine?.role === "strength" &&
    strengthLine.run_in != null &&
    (strengthLine.state === "not_started" || strengthLine.state === "in_progress");
  let recovery: RecoveryMenu | null = null;
  try {
    if (readDate >= localToday() && !liftOpenOnEasy) recovery = buildRecoveryMenu(readDate, String(read.kind ?? ""));
  } catch {
    recovery = null;
  }

  // The week-wins reassurance: rest/easy Briefs otherwise carry no reminder that
  // training has actually been happening. Same aggregate the done card's week
  // footnote reads (repo/sessions.ts weekWins) — a zero-training week yields the
  // key `undefined` here, and doneWeekHtml renders nothing for it either way.
  let week: { trained_days_7: number; prs: number } | null = null;
  try {
    const kind = String(read.kind ?? "");
    if (kind === "rest" || kind === "easy") {
      const w = weekWins(readDate);
      const days = Number(w?.trained_days_7 ?? 0);
      const prs = Array.isArray(w?.prs) ? w.prs.length : 0;
      if (days > 0 || prs > 0) week = { trained_days_7: days, prs };
    }
  } catch {
    week = null;
  }

  // The look-back: derived fresh, same precedent as forward/arc/week above.
  // Empty (no passages, no win) is omitted from the response entirely, exactly
  // like `week` on a zero-training week — absence is not failure.
  let lookBack: MorningReview | null = null;
  try {
    const review = morningReview(readDate);
    if (review.passages.length || review.win) lookBack = review;
  } catch {
    lookBack = null;
  }

  const asOf = evidenceAsOf(read);

  // Only on a day the athlete can still act on, same as the recovery menu.
  let runLegChoice: RunLegChoice | null = null;
  try {
    if (readDate >= localToday()) {
      runLegChoice = buildRunLegChoice(readDate, strengthLine, { override: (read as { override?: string | null }).override });
    }
  } catch {
    runLegChoice = null;
  }

  // The drive, said on the Brief whenever the athlete has asked to be pushed (or a push
  // they asked for just ran out): the stance, and on a day something holds back, why.
  let push: ClientTrainingDriveRead | null = null;
  try {
    const driveRead = trainingDriveRead(readDate, { read: read as unknown as DayRead });
    if (driveRead.drive === "push" || driveRead.ended || driveRead.offer) push = driveRead;
  } catch {
    push = null;
  }

  let noLifting: ReturnType<typeof noLiftingScreens> = null;
  try {
    noLifting = noLiftingScreens(readDate);
  } catch {
    noLifting = null;
  }

  return {
    ...read,
    forward,
    arc,
    ...(asOf ? { evidence_as_of: asOf } : {}),
    periodization_context: periodizationContext,
    ...(attention ? { attention } : {}),
    ...(recovery ? { recovery } : {}),
    ...(week ? { week } : {}),
    ...(lookBack ? { look_back: lookBack } : {}),
    ...(strengthLine ? { strength_line: strengthLine } : {}),
    ...(noLifting ? { no_lifting: noLifting } : {}),
    ...(runLegChoice ? { run_leg_choice: runLegChoice } : {}),
    ...(push ? { push } : {}),
  } as DayReadResult;
}

// Record the Brief suggestion for outcome learning, idempotent for the canonical
// read and intentionally non-idempotent for steered override reads.
export function recordDayReadSuggestion(date: string, read: Record<string, unknown>, override?: string | null): void {
  try {
    if (!override) {
      // json_extract, not a payload_json LIKE '%"override":null%' substring match —
      // the latter is brittle (any key-order or whitespace change in the serialized
      // payload silently disables the dedupe and the duplicate rows come straight
      // back; see migration 78, which backfill-deduped the historical fallout).
      // payload_json IS NOT NULL keeps the null-safety of the old LIKE, under which
      // a NULL payload_json (LIKE against NULL is NULL, never TRUE) never counted
      // as an existing canonical row.
      const existing = db
        .prepare(
          `SELECT 1 FROM suggestions
            WHERE kind = 'day_read' AND date = ? AND payload_json IS NOT NULL
              AND json_extract(payload_json, '$.override') IS NULL
            LIMIT 1`
        )
        .get(date);
      if (existing) return;
    }
    recordSuggestion("day_read", date, {
      kind: read?.kind ?? null,
      focus: read?.focus ?? null,
      est_minutes: read?.est_minutes ?? null,
      override: override ?? null,
    });
  } catch {
    // Outcome recording is best-effort and must never block the Brief.
  }
}

export async function readToday(options: ReadTodayOptions = {}): Promise<DayReadResult> {
  const { date, override, agent, reset, recordOutcome = false } = options;
  const readDate = date || localToday();

  try {
    if (reset) {
      // A real delete, not the stale mark: the pin must not answer a new read with the
      // sentence the athlete just asked to replace.
      discardDayRead(readDate);
      // force: this is the athlete asking for a new read, so it must not be answered
      // with a run that started before their invalidation — but it still joins the
      // canonical lane, so opens arriving behind it share this one agent call.
      // readToday only ever runs on a request the athlete made, so every compute it
      // reaches for is interactive: it jumps the spawn queue ahead of the scheduler's
      // warms and the enrichment drain rather than opening the Brief on a spinner.
      const read = await computeCanonicalDayRead({ date, agent, force: true, priority: "interactive" });
      if (recordOutcome) recordDayReadSuggestion(readDate, read, null);
      return attachDayReadContext(readDate, { ...read, agent_status: agentStatusFor(read) });
    }

    if (!override) {
      // Stale rows included: an invalidation marks the sentence rather than deleting
      // it, and this is where it is reconciled — material truth retires it, the same
      // call re-stamps it (see invalidateDayRead).
      const row = getCachedDayRead(readDate, { includeStale: true });
      if (row) {
        const { stale, ...cached } = row;
        // A curated read is authored, not derived — its illustrative signals can
        // never match a live recompute, so every reconciliation below would fire
        // and replace the hand-written Brief with the deterministic floor on the
        // very first open. Serve it as written; invalidateDayRead() retires it.
        if (cached.curated) {
          if (recordOutcome) recordDayReadSuggestion(readDate, cached, cached.override ?? null);
          return attachDayReadContext(readDate, { ...cached, cached: true, agent_status: agentStatusFor(cached) });
        }
        // A transient all-agent failure may have cached the deterministic floor.
        // Serve it instantly, then quietly ensure one agent-gated re-warm is
        // pending so the Brief heals instead of pinning floor prose all day.
        if (cached.source === "deterministic") ensureDayReadRefresh(readDate, cached.prose_identity ?? null);
        // The cache is a prose accelerator, never the authority on whether work
        // has happened. A Garmin/manual activity can land while an older agentic
        // warm is still in flight and re-save prospective copy after invalidation.
        // Recheck only the deterministic temporal fact before serving the row so
        // a completed run can never show "Start session" from a stale morning read.
        const live = dayRead(readDate);
        // A floor the live read would say again word for word has nothing truer to give way to:
        // replacing it only moved its stamp, and armed an agent run past the failure backoff,
        // on every open of the day.
        const sameFloor =
          cached.source === "deterministic" &&
          cached.why === live.why &&
          cached.headline === dayReadHeadline(live, readDate);
        const proseContradiction = sameFloor
          ? null
          : dayReadProseConsistencyIssue(cached, live?.signals, null, live?.focus);
        const fingerprintChanged =
          typeof cached.input_fingerprint !== "string" || cached.input_fingerprint !== live.input_fingerprint;
        // A fingerprint move is NOT by itself a change of what the day is. Every input
        // that could move a recommendation moves it — a watch sync, a memoized state
        // going live — and treating that as material is what overwrote the athlete's
        // morning sentence with floor prose and armed a third agent run for one set of
        // facts. What matters is whether the deterministic CALL changed: the read's
        // prose identity (date, kind, rule_code, focus). A row written before the pin
        // existed carries no identity, so fall back to the coarse call it does carry —
        // its baseline kind — rather than churning every cached read on deploy.
        const identityChanged =
          typeof cached.prose_identity === "string"
            ? cached.prose_identity !== dayReadProseIdentity(readDate, live)
            : String(cached.decision?.baseline_kind ?? cached.kind ?? "") !== String(live.kind ?? "");
        // Completion, work landing, the load grade, the trained flag, and a fuel bucket
        // flip (a lunch that moved protein from behind → on_pace after the morning read
        // cached "protein's light so far") — the list the prose pin checks too.
        const factsChanged = dayReadFactsMoved(cached, live) || identityChanged;
        const materialTruthChanged = factsChanged || proseContradiction != null;
        if (materialTruthChanged) {
          const factual = {
            ...live,
            headline: dayReadHeadline(live, readDate),
            source: "deterministic",
            override: null,
            prose_identity: dayReadProseIdentity(readDate, live),
          };
          // No await separates the getCachedDayRead above from this write, dayRead()
          // is synchronous, and node:sqlite is synchronous in a single process — so
          // nothing can persist a newer steer in between and the compare-and-replace
          // cannot lose. (An earlier "serve the winner instead" branch guarded that
          // impossible interleaving; keep this block await-free so it stays so.)
          try {
            if (cached.override) {
              replaceStaleDayReadOverride(readDate, factual, {
                override: cached.override,
                input_fingerprint: cached.input_fingerprint,
                computed_at: cached.computed_at,
              });
            } else {
              saveDayRead(readDate, factual);
            }
          } catch {
            /* the response is still truthful */
          }
          // The factual row keeps every subsequent open truthful, but its prose is
          // the deterministic floor. Re-warm in the background (debounced, agent-gated)
          // so the day still gets the warm agentic DONE debrief instead of pinning
          // floor prose for the rest of the day. A sentence at fault on unchanged facts is no
          // new question: it heals like any floor, held back after a failed attempt.
          if (factsChanged) scheduleDayReadRefresh(readDate);
          else ensureDayReadRefresh(readDate, factual.prose_identity);
          if (recordOutcome) recordDayReadSuggestion(readDate, factual, null);
          return attachDayReadContext(readDate, { ...factual, agent_status: agentStatusFor(factual) });
        }
        // The inputs drifted but the CALL did not. Keep the sentence the athlete is
        // already reading and re-stamp the row against the fresher evidence — exactly
        // what computeDayRead's prose pin does, done inline because it needs no agent
        // and no timer. That is the whole change: this path used to write floor prose
        // over the morning's wording and arm yet another agent run. A stale row whose
        // inputs happen to match is re-stamped too, which is what clears the mark.
        if ((fingerprintChanged || stale) && !cached.override) {
          const stampedAt = new Date().toISOString();
          const restamped = {
            ...cached,
            signals: live.signals,
            input_fingerprint: live.input_fingerprint,
            prose_identity: dayReadProseIdentity(readDate, live),
            // Prose stays pinned, provenance stays current — the same split
            // pinnedDayReadProse makes, for the same reason: a decision re-stamped
            // with a fresh computed_at over the morning's evidence list describes two
            // different moments in one row. The cached list is the fallback so a
            // decision never loses provenance it already had.
            decision:
              cached.decision && typeof cached.decision === "object"
                ? {
                    ...cached.decision,
                    computed_at: stampedAt,
                    evidence: Array.isArray(live?.decision?.evidence)
                      ? live.decision.evidence
                      : cached.decision.evidence,
                  }
                : live.decision,
            computed_at: stampedAt,
          };
          try {
            saveDayRead(readDate, restamped);
          } catch {
            /* the response is still truthful */
          }
          if (recordOutcome) recordDayReadSuggestion(readDate, restamped, null);
          return attachDayReadContext(readDate, {
            ...restamped,
            cached: true,
            agent_status: agentStatusFor(restamped),
          });
        }
        if (!cached.override) keepDayPick(readDate, live);
        if (recordOutcome) recordDayReadSuggestion(readDate, cached, null);
        return attachDayReadContext(readDate, { ...cached, cached: true, agent_status: agentStatusFor(cached) });
      }
    }

    // A steered read is transient and never cached, so it keeps its own agent run —
    // the athlete asked for it, and the PWA sends it as a background job anyway.
    // The steer is heard by the read it steers (withRunDaySteer): the run morning read
    // otherwise only sees it once the suggestion row below is written, after this read.
    if (override) {
      const read = await withRunDaySteer(readDate, override, () =>
        computeDayRead({ date, override, agent, priority: "interactive" })
      );
      if (recordOutcome) recordDayReadSuggestion(readDate, read, override);
      return attachDayReadContext(readDate, { ...read, agent_status: agentStatusFor(read) });
    }
    // The floor-first shortcut only pays off for TODAY: ensureDayReadRefresh is a
    // no-op for any other date (dayread-refresh.ts), so a non-today floor would have
    // no self-heal coming and would sit there pinned forever. A non-today miss
    // computes inline instead, the same as the reset/override paths above.
    if (readDate !== localToday()) {
      const read = await computeCanonicalDayRead({ date, agent, priority: "interactive" });
      if (recordOutcome) recordDayReadSuggestion(readDate, read, null);
      return attachDayReadContext(readDate, { ...read, agent_status: agentStatusFor(read) });
    }
    // The canonical cache miss never waits on an agent. It used to await the
    // canonical lane inline, so an open landing between an invalidation and its
    // re-warm sat 5-15 s on a spinner. The deterministic floor is a real read: serve
    // it now, persisted like any floor, and let the self-heal re-warm (or a run already
    // in flight) write the agent's sentence behind it.
    const read = writeAgentlessDayRead(readDate);
    ensureDayReadRefresh(readDate, read?.prose_identity ?? null);
    if (recordOutcome) recordDayReadSuggestion(readDate, read, null);
    return attachDayReadContext(readDate, { ...read, agent_status: agentStatusFor(read) });
  } catch (e: any) {
    const fallback = dayRead(date);
    return attachDayReadContext(readDate, {
      ...fallback,
      headline: dayReadHeadline(fallback, readDate),
      source: "deterministic",
      error: e?.message ?? String(e),
    });
  }
}
