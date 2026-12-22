// ============================================================================
// session-primer.ts — the pre-session "a coach was already here" read.
//
// When the athlete opens a session, this composes a calm, deterministic primer:
//   - why_today  : why today's session is what it is (REUSED from the stored day
//                  read — never recomputed here);
//   - changed[]  : per-movement deltas since last time — earned targets (the rx
//                  path) and recovery-driven caps (deloads / autoregulated holds);
//   - watch[]    : active training/watch directives, recent joint/soreness echoes,
//                  and a recovery note when the unified read is clearly low;
//   - fresh[]    : movements new this week / recently rotated in, each with its
//                  one-line rationale — what's deliberately fresh today;
//   - approach   : ONE calm line for how to attack the session.
//
// Constitution (binding): calm, suggestion-never-a-gate, plain words only — NO
// scores/grades anywhere. Pull, never push. Everything is additive + null-safe:
// empty inputs → empty arrays, and the primer is NULL when there's genuinely
// nothing to say (a bare plan day with no signals) — silence beats filler.
//
// Pure composition over existing deterministic reads; never runs an agent, never
// writes. Sibling imports (not the ../repo.js barrel) to avoid the cycle, exactly
// like today-agenda.ts.
// ============================================================================
import type { OptionalBalanceWork } from "../contracts/brief-asks.js";
import { db } from "../db.js";
import { getActiveDailySession } from "./adaptive-session.js";
import { activeRecoveryWeek } from "./recovery-week.js";
import { getCachedDayRead } from "./day-read-cache.js";
import { exerciseInputFor } from "./exercise-input.js";
import { dayRead } from "./day-read.js";
import { listBrainDecisions } from "./brain-decisions.js";
import { pickDayVariant } from "./brain/day-read-rules.js";
import { planDayFocus, planDayCandidates, selectAdaptivePlanDay } from "./plan-selection.js";
import { getProposal } from "./proposals.js";
import {
  movementTenureWeeks,
  planDayProgression,
  recentAutoregulation,
  type Prescription,
} from "./progression.js";
import { directivesForCoach } from "./propagation.js";
import { localDateISO, localDayOfStamp } from "./shared.js";
import {
  activeRelevantTrainingSymptoms,
  activeSystemicTrainingSymptoms,
  type TrainingSymptomLifecycle,
} from "./training-symptoms.js";

// ---- the public contract (mirrored in src/contracts/client-api.ts) ----------
export type SessionPrimerChangeKind = "target" | "recovery_cap" | "rotation";

export interface SessionPrimerChange {
  exercise: string;
  kind: SessionPrimerChangeKind;
  text: string; // plain words, e.g. "Back Squat — +5 lb" / "Bench Press — easing the load"
}

export interface SessionPrimerWatch {
  text: string;
  soft?: boolean; // an uncertain / uncited directive or a low-recovery nudge — a softer heads-up
}

export interface SessionPrimerFresh {
  exercise: string;
  label: "New this week" | "Fresh on your plan";
  why: string; // one-line rationale ("new this week — log your real working weight")
}

export interface SessionPrimer {
  date: string;
  day_number: number | null;
  focus: string | null;
  why_today: string;
  changed: SessionPrimerChange[];
  watch: SessionPrimerWatch[];
  fresh: SessionPrimerFresh[];
  approach: string | null;
  decision_fingerprint: string | null;
  decision_policy_version: string | null;
  decision_kind: "train" | "easy" | "rest" | null;
  decision_kind_label: "Training session" | "Easy session" | "Rest-day movement" | null;
  decision_bounds: string[];
  provenance_label: "Adapted for today" | "Training by choice" | null;
  /** Optional work beside the card, added after this read (domain/training/balance-work-card.ts). */
  balance_work?: OptionalBalanceWork;
}

const MAX_CHANGED = 4;
const MAX_WATCH = 3;
const MAX_FRESH = 3;
// Base gate for "fresh": a movement only stands out as DELIBERATELY fresh against
// an established routine. On a brand-new athlete every movement is new, which is
// noise, not novelty — so fresh[] stays empty until there's a real training base.
const FRESH_BASE_SESSIONS = 6;

// The focus label for an explicit plan-day number (the client's manual day pick).
function focusForDay(dayNumber: number): string | null {
  const day = planDayCandidates().find((c) => c.day_number === dayNumber);
  return day ? planDayFocus(day) : null;
}

// Count of distinct logged session-days — the "does this athlete have a routine"
// base gate for the fresh signal. Null-safe.
function loggedSessionDays(): number {
  try {
    const row = db
      .prepare(
        `SELECT COUNT(DISTINCT s.date) AS n FROM sessions s JOIN logged_sets l ON l.session_id = s.id`
      )
      .get() as any;
    return Number(row?.n) || 0;
  } catch {
    return 0;
  }
}

// The strength (non-cardio) movements programmed on a plan day, in plan order.
function strengthMovementsForDay(dayNumber: number): string[] {
  try {
    const day = db.prepare(`SELECT id FROM plan_days WHERE day_number = ?`).get(dayNumber) as any;
    if (!day) return [];
    return (
      db
        .prepare(
          `SELECT e.name AS name FROM plan_items pi
             JOIN exercises e ON e.id = pi.exercise_id
            WHERE pi.plan_day_id = ? AND (pi.kind IS NULL OR pi.kind != 'cardio')
            ORDER BY pi.position`
        )
        .all(day.id) as any[]
    )
      .map((r) => String(r.name || "").trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

// changed[] — the target deltas the coach made for this exposure. Earned overloads
// (the rx path) read as new targets; deloads and autoregulation-braked holds read
// as recovery caps. Plain holds / rep advances / rotations are NOT "changes" here
// (a rep advance is already inside the prescribed range; rotations live in fresh[]).
function changedFromPrescriptions(prescriptions: Prescription[]): SessionPrimerChange[] {
  const out: SessionPrimerChange[] = [];
  for (const p of prescriptions) {
    if (!p?.exercise) continue;
    if (p.action === "overload" && !p.rep_step) {
      const delta = String(p.delta_text || "").trim();
      out.push({
        exercise: p.exercise,
        kind: "target",
        text: delta ? `${p.exercise} — ${delta}${p.reground ? " (caught up to what you're lifting)" : ""}` : `${p.exercise} — new target`,
      });
    } else if (p.action === "deload") {
      const delta = String(p.delta_text || "").trim();
      out.push({
        exercise: p.exercise,
        kind: "recovery_cap",
        text: delta ? `${p.exercise} — easing the load (${delta})` : `${p.exercise} — easing the load to recover`,
      });
    } else if (p.autoregulated && p.action === "hold") {
      out.push({
        exercise: p.exercise,
        kind: "recovery_cap",
        text: `${p.exercise} — holding the load today (recovery)`,
      });
    }
    if (out.length >= MAX_CHANGED) break;
  }
  return out;
}

// Clip at a word boundary — a clause cut mid-word ("Wednesday c") reads as a bug.
function clipWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:—–-]+$/, "")}…`;
}

function changedFromAcceptedItems(items: unknown): SessionPrimerChange[] {
  if (!Array.isArray(items)) return [];
  const out: SessionPrimerChange[] = [];
  // A summary stamped on several lifts is one plan-level change (a template rebuild),
  // not news about each lift — repeating it per row said nothing new, three times.
  const summaryCount = new Map<string, number>();
  for (const raw of items) {
    const summary = String((raw as any)?.brain_change_summary ?? "").replace(/\s+/g, " ").trim();
    if (summary) summaryCount.set(summary, (summaryCount.get(summary) ?? 0) + 1);
  }
  for (const raw of items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || (raw as any).kind === "cardio") continue;
    const item = raw as Record<string, unknown>;
    const exercise = String(item.exercise ?? "").replace(/\s+/g, " ").trim();
    if (!exercise) continue;
    const rawSummary = String(item.brain_change_summary ?? "").replace(/\s+/g, " ").trim();
    const summary = (summaryCount.get(rawSummary) ?? 0) > 1 ? "" : rawSummary;
    const reason = String(item.brain_change_reason ?? "").replace(/\s+/g, " ").trim();
    const note = String(item.note ?? "").replace(/\s+/g, " ").trim();
    if (item.brain_decision_id != null && (summary || reason)) {
      const joined = clipWords([summary, reason].filter(Boolean).join(" — "), 160);
      const kind: SessionPrimerChangeKind =
        /\b(?:swap|rotat)\w*\b/i.test(joined)
          ? "rotation"
          : /\b(?:eas|recover|deload|lighter|hold)\w*\b/i.test(joined)
            ? "recovery_cap"
            : "target";
      out.push({ exercise, kind, text: joined });
    } else if (/\b(?:eased for today|holding the current target today)\b/i.test(note)) {
      out.push({
        exercise,
        kind: "recovery_cap",
        text: `${exercise} — eased inside today's accepted recovery bounds`,
      });
    }
    if (out.length >= MAX_CHANGED) break;
  }
  return out;
}

// The last logged session-day strictly before `before` — the "since you last trained"
// anchor for what counts as newly changed. Null when there's no prior session.
function lastComparableSessionDate(before: string): string | null {
  try {
    const row = db
      .prepare(
        `SELECT MAX(s.date) AS d FROM sessions s JOIN logged_sets l ON l.session_id = s.id WHERE s.date < ?`
      )
      .get(before) as any;
    const d = row?.d ? String(row.d).slice(0, 10) : null;
    return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
  } catch {
    return null;
  }
}

// Applied exercise-rotation decisions (a swap the coach landed) that sit on today's
// plan day and landed since the athlete last trained — surfaced as "Swapped in X for Y"
// so a rotated-in movement reads as a deliberate coaching move, not a mystery. Reads the
// swap {from,to,reason} off the decision's source proposal; null-safe and bounded. An
// undated decision, one off today's day, or one whose incoming movement is no longer on
// the plan is skipped.
function appliedRotationsForDay(
  dayNumber: number,
  movements: string[],
  windowStart: string | null
): Array<{ to: string; change: SessionPrimerChange }> {
  const out: Array<{ to: string; change: SessionPrimerChange }> = [];
  const onDay = new Set(movements.map((m) => m.trim().toLowerCase()));
  const seen = new Set<string>();
  let decisions: any[] = [];
  try {
    decisions = listBrainDecisions({ status: "applied", kind: "exercise_rotation", limit: 100 }) as any[];
  } catch {
    return out;
  }
  for (const decision of decisions) {
    // Both stamps are UTC instants, and `windowStart` is a local day: sliced, an
    // evening rotation was dated tomorrow and outlived the window it belongs to.
    const when = localDayOfStamp(decision?.applied_at ?? decision?.created_at) ?? "";
    if (!when || (windowStart && when < windowStart)) continue;
    const action = (decision?.action ?? {}) as any;
    const proposalId = Number(
      action.proposal_id ??
        action.plan_proposal_id ??
        (String(decision?.source_ref_type) === "plan_proposal" ? decision?.source_ref_key : Number.NaN)
    );
    if (!(proposalId > 0)) continue;
    let proposal: any = null;
    try {
      proposal = getProposal(proposalId);
    } catch {
      proposal = null;
    }
    const changes = Array.isArray(proposal?.parsed?.changes) ? proposal.parsed.changes : [];
    for (const change of changes) {
      const from = String(change?.swap?.from ?? "").trim();
      const to = String(change?.swap?.to ?? "").trim();
      if (!from || !to) continue;
      // Touches today's plan day: the swap named this day AND the incoming movement is on it now.
      if (Number(change?.day_number) !== dayNumber) continue;
      const key = to.toLowerCase();
      if (!onDay.has(key) || seen.has(key)) continue;
      seen.add(key);
      const why = String(decision?.summary ?? change?.reason ?? "").replace(/\s+/g, " ").trim();
      const text = why ? `Swapped in ${to} for ${from} — ${why}` : `Swapped in ${to} for ${from}`;
      out.push({
        to,
        change: { exercise: to, kind: "rotation", text: text.length > 160 ? `${text.slice(0, 159).trimEnd()}...` : text },
      });
      if (out.length >= MAX_CHANGED) return out;
    }
  }
  return out;
}

function symptomPriority(event: TrainingSymptomLifecycle): number {
  // STATED freshness: the wording below is about how current the athlete's own
  // account is ("hasn't been checked since"), and quiet training is not an account.
  const freshness =
    event.stated_freshness === "acute_movement_brake" ? 0 : event.stated_freshness === "hold_easy_recheck" ? 1 : 2;
  return freshness + (event.legacy_unconfirmed ? 1 : 0);
}

// One stable input fires the same branch every morning, so a single literal here
// prints verbatim for weeks and reads as a broken app rather than a calm coach.
// Each branch is a SET; pickDayVariant rotates it by calendar day (same day ⇒ same
// words, consecutive days always differ). Add a phrasing to a set, never a literal.
type SymptomWatchVariants = readonly [string, ...string[]];

// Every variant must carry the SAME two facts, because a rotation that drops one
// would quietly promote an unconfirmed import to a current finding: it is OLD, and
// it is UNCONFIRMED. sessionPrimer.test.js asserts both across the set.
const LEGACY_SYMPTOM_WATCH: SymptomWatchVariants = [
  "An older {area} note is still on file, unconfirmed — treat {movement} as a careful check; it isn't a current finding.",
  "{area} came in from an older session note and is still unconfirmed — let {movement} be the careful check rather than a verdict.",
  "There's an unconfirmed older {area} note here — use {movement} to check where it actually stands today.",
  "{area} is carried over from an older note and is still unconfirmed — {movement} is the gentle way to check it.",
];

const STALE_SYMPTOM_WATCH: SymptomWatchVariants = [
  "{area} was reported a while back and hasn't been checked since — use {movement} as a careful check; it isn't current evidence.",
  "Nothing recent on {area}, just the earlier report — {movement} is a good place to see how it feels now.",
  "{area} has gone quiet since it was reported — treat {movement} as the recheck, not as a limit.",
  "The {area} note is old enough that only today can say — keep {movement} careful and let it answer.",
];

const EASING_SYMPTOM_WATCH: SymptomWatchVariants = [
  "{area} is due for a gentle recheck — keep {movement} easy and let today's response guide the next step.",
  "{area} is worth a quiet look today — stay easy on {movement} and go by what it tells you.",
  "Ease into {movement} and see how {area} responds; there's no rush to push it.",
  "{area} is still recent enough to respect — keep {movement} comfortable and let it set the next step.",
];

const ACUTE_SYMPTOM_WATCH: SymptomWatchVariants = [
  "{area} was reported recently — use {movement} as a careful check and keep the effort easy if it speaks up.",
  "{area} is fresh, so keep {movement} well within comfort and stop if it answers back.",
  "Go gently on {movement} today — {area} spoke up recently and deserves an easy answer.",
  "{area} is recent enough to lead — let {movement} stay easy and back off the moment it complains.",
];

// A whole-body report names no place, so no movement variant can carry it. It gets
// its own set: seen and said out loud, and pointedly WITHOUT a limit attached —
// "everything feels off" is information, not a gate (docs/VISION.md).
const SYSTEMIC_SYMPTOM_WATCH: SymptomWatchVariants = [
  "You said it's the whole body rather than one spot — let the first sets tell you what today actually has.",
  "That whole-body note is still open — nothing here is off the table, just worth easing into.",
  "You flagged everything feeling off, not one place — treat the openers as the read and go from there.",
  "The general note you left is still standing — let today answer it rather than deciding up front.",
];

function systemicWatchText(event: TrainingSymptomLifecycle, date: string): string {
  return pickDayVariant(SYSTEMIC_SYMPTOM_WATCH, date, `symptom-watch:${event.id}`);
}

function symptomWatchText(event: TrainingSymptomLifecycle, movement: string, date: string): string {
  const area = String(event.area_text || "that area").replace(/\s+/g, " ").trim();
  const variants = event.legacy_unconfirmed
    ? LEGACY_SYMPTOM_WATCH
    : event.stated_freshness === "stale_needs_recheck"
      ? STALE_SYMPTOM_WATCH
      : event.stated_freshness === "hold_easy_recheck"
        ? EASING_SYMPTOM_WATCH
        : ACUTE_SYMPTOM_WATCH;
  return pickDayVariant(variants, date, `symptom-watch:${event.id}`)
    .replaceAll("{area}", area)
    .replaceAll("{movement}", movement);
}

// watch[] — the calm heads-ups: session-relevant active symptom/tolerance
// rechecks first, then true training directives, recent soreness, and low recovery.
// Generic `watch` directives belong to the broader health read and never spill into
// a focused session. All bounded + deduped; empty when there's nothing.
function buildWatch(movements: string[], read: any, date: string): SessionPrimerWatch[] {
  const out: SessionPrimerWatch[] = [];
  const seen = new Set<string>();
  const push = (text: string, soft?: boolean) => {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    if (!t) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(soft ? { text: t, soft: true } : { text: t });
  };

  // 1) Active symptoms relevant to a movement in THIS session. The lifecycle is
  // authoritative: stale/legacy notes are explicitly framed as old evidence that
  // needs a recheck, never as a current fact or clearance. Keep at most two so a
  // true training directive can still be heard within the three-row budget.
  try {
    const relevant = new Map<number, { event: TrainingSymptomLifecycle; movement: string }>();
    for (const movement of movements) {
      for (const event of activeRelevantTrainingSymptoms(date, { name: movement })) {
        if (!relevant.has(event.id)) relevant.set(event.id, { event, movement });
      }
    }
    const symptoms = [...relevant.values()].sort(
      (a, b) =>
        symptomPriority(a.event) - symptomPriority(b.event) ||
        b.event.last_reported_on.localeCompare(a.event.last_reported_on) ||
        a.event.id - b.event.id
    );
    for (const { event, movement } of symptoms.slice(0, 2)) {
      push(symptomWatchText(event, movement, date), true);
    }
    // A systemic watch drives no movement, so it can never arrive through the
    // relevance loop above — and before it had a scope of its own it had nowhere to
    // be said at all. One line, after the specific ones.
    for (const event of activeSystemicTrainingSymptoms(date, { seed_legacy: false }).slice(0, 1)) {
      push(systemicWatchText(event, date), true);
    }
  } catch {
    /* symptom lifecycle unavailable → skip */
  }

  // 2) Active TRAINING directives only (informational, not medical advice).
  // `domain:watch` includes general lab/body-composition reminders and is not
  // specific enough for the focused Session surface.
  try {
    const directives = directivesForCoach() as any[];
    for (const d of directives) {
      const domain = String(d?.domain || "").toLowerCase();
      if (domain !== "training") continue;
      const text = String(d?.directive || "").trim();
      if (!text) continue;
      push(text, !!d?.uncertain || !d?.citation);
      if (out.length >= MAX_WATCH) break;
    }
  } catch {
    /* directives unavailable → skip */
  }

  // 3) A recent high-soreness echo. Named joint symptoms already flow through the
  // lifecycle above, including their movement relevance and evidence age.
  if (out.length < MAX_WATCH) {
    try {
      const autoreg = recentAutoregulation();
      if (autoreg.soreness != null && Number(autoreg.soreness) >= 4) {
        push("You flagged real soreness recently — treat the first sets as a check-in and build from there.", true);
      }
    } catch {
      /* autoreg unavailable → skip */
    }
  }

  // 4) A low-recovery note when the unified read is clearly low (or a recovery week).
  if (out.length < MAX_WATCH) {
    const signals = read?.signals ?? {};
    const recoveryWeek = !!signals?.recovery_week;
    const lowSleep = !!signals?.low_sleep;
    const lowReadiness = !!signals?.fatigue?.low_readiness;
    const anticipate = !!signals?.fatigue?.anticipate_deload;
    const restOrEasy = read?.kind === "rest" || read?.kind === "easy";
    if (recoveryWeek) {
      push("This is the reduced recovery-week dose — keep every set crisp and well shy of failure.", true);
    } else if (lowSleep || lowReadiness || restOrEasy) {
      push("Recovery's running low today — keep the load conservative and leave a couple of reps in the tank.", true);
    } else if (anticipate) {
      push("Fatigue's quietly building — a couple more hard days and you'll likely want a reset.", true);
    }
  }

  return out.slice(0, MAX_WATCH);
}

// fresh[] — movements that are deliberately fresh on today's session: new this week
// or logged for the very first time (against an established base). Each carries a
// one-line rationale. Gated on a real training base so a brand-new plan — where
// EVERYTHING is new — stays quiet rather than flagging every row.
function buildFresh(movements: string[], date: string): SessionPrimerFresh[] {
  if (loggedSessionDays() < FRESH_BASE_SESSIONS) return [];
  const out: SessionPrimerFresh[] = [];
  for (const name of movements) {
    // A stretch or mobility drill is not a lift to calibrate: "log your real working
    // weight" is wrong for it, and a new drill needs no flag of its own.
    if (exerciseInputFor(name).profile === "mobility") continue;
    const tenure = movementTenureWeeks(name, date);
    if (tenure === 0) {
      out.push({
        exercise: name,
        label: "New this week",
        why: `New this week — you've only just started logging ${name}; start conservative and let the target calibrate.`,
      });
    } else if (tenure == null) {
      out.push({
        exercise: name,
        label: "Fresh on your plan",
        why: `Fresh on your plan — no history for ${name} yet, so log your real working weight and the coach will build from there.`,
      });
    }
    if (out.length >= MAX_FRESH) break;
  }
  return out;
}

// approach — ONE calm line (deterministic; plain words, no scores). Reflects the
// dominant signal: recovery-first on a low day, chase-the-target when overloads are
// earned, ease-into-it when something's fresh, else a steady honest session.
function buildApproach(
  changed: SessionPrimerChange[],
  fresh: SessionPrimerFresh[],
  read: any,
  decisionKind?: string | null
): string {
  const signals = read?.signals ?? {};
  const recoveryWeek = !!signals?.recovery_week;
  // The accepted decision printed above this line ("Rest-day movement") is as much
  // today's word as the read — "Solid session ahead" beneath it contradicted it.
  const lowRecovery =
    !!signals?.low_sleep ||
    !!signals?.fatigue?.low_readiness ||
    read?.kind === "rest" ||
    read?.kind === "easy" ||
    decisionKind === "rest" ||
    decisionKind === "easy";
  if (recoveryWeek || lowRecovery) {
    return "Treat this as a quality day — smooth reps, plenty in reserve, and stop while it still feels good.";
  }
  if (changed.some((c) => c.kind === "target")) {
    return "You've earned a step up — warm up properly, then chase the new target with clean reps.";
  }
  if (fresh.length || changed.some((c) => c.kind === "rotation")) {
    return "There's something fresh in the mix — start light, find the groove, and only add load once it moves well.";
  }
  return "Solid session ahead — log honestly and the plan follows your lead.";
}

function decisionKindLabel(
  decision: any
): SessionPrimer["decision_kind_label"] {
  if (decision?.kind === "train") return "Training session";
  if (decision?.kind === "easy") return "Easy session";
  if (decision?.kind === "rest") return "Rest-day movement";
  return null;
}

// Server-owned athlete language for the accepted decision envelope. The client
// renders these strings verbatim and never interprets internal cap/reason codes.
function decisionBounds(decision: any): string[] {
  const out: string[] = [];
  const volume = decision?.caps?.volume;
  const intensity = decision?.caps?.intensity;
  const duration = Number(decision?.caps?.duration_min);
  if (volume === "minimal") out.push("Minimum dose");
  else if (volume === "reduced") out.push("Lower volume");
  if (intensity === "easy") out.push("Easy effort");
  else if (intensity === "deload") out.push("Lighter loads");
  else if (intensity === "hold") out.push("Hold the load steady");
  if (Number.isFinite(duration) && duration > 0) out.push(`Up to ${Math.round(duration)} minutes`);
  return out.slice(0, 3);
}

function provenanceLabel(provenance: any): SessionPrimer["provenance_label"] {
  if (provenance?.label === "Training by choice" || provenance?.label === "Adapted for today") {
    return provenance.label;
  }
  if (provenance?.choice === "training_by_choice") return "Training by choice";
  if (provenance?.choice === "adapted_for_today") return "Adapted for today";
  return null;
}

// The pre-session primer for `date` (defaults to today). `opts.dayNumber` pins an
// explicit plan day (the client's manual day pick); otherwise the adaptive pick is
// used, matching the Brief. Returns null when there's no plan day to prime, or when
// there's genuinely nothing to say beyond the Brief (no changes, watch, or fresh).
export function sessionPrimer(
  date?: string,
  opts: { dayNumber?: number | null } = {}
): SessionPrimer | null {
  const d = String(date || localDateISO()).slice(0, 10);
  const accepted = (() => {
    try {
      return getActiveDailySession(d) as any;
    } catch {
      return null;
    }
  })();
  const acceptedDecision =
    accepted?.provenance?.daily_decision && typeof accepted.provenance.daily_decision === "object"
      ? accepted.provenance.daily_decision
      : null;

  // 1) Resolve the plan day being opened.
  let dayNumber: number | null = null;
  let focus: string | null = null;
  if (accepted) {
    const planDay = accepted.plan_day_id
      ? (db.prepare(`SELECT day_number FROM plan_days WHERE id = ?`).get(Number(accepted.plan_day_id)) as any)
      : null;
    dayNumber = Number.isFinite(Number(planDay?.day_number)) ? Number(planDay.day_number) : null;
    focus = accepted.focus == null ? null : String(accepted.focus);
  } else if (opts.dayNumber != null && Number.isFinite(Number(opts.dayNumber))) {
    dayNumber = Number(opts.dayNumber);
    focus = focusForDay(dayNumber);
    if (focus == null) return null; // an explicit day that isn't on the plan → nothing to prime
  } else {
    const sel = (() => {
      try {
        return selectAdaptivePlanDay(d);
      } catch {
        return null;
      }
    })();
    if (!sel) return null; // no plan day (bare / empty plan) → nothing to prime
    dayNumber = sel.day_number;
    focus = sel.focus ?? null;
  }

  // 2) why_today — REUSE the stored day read (never recompute the judgment here).
  const cached = (() => {
    try {
      return getCachedDayRead(d);
    } catch {
      return null;
    }
  })();
  const read =
    cached ??
    (() => {
      try {
        return dayRead(d);
      } catch {
        return null;
      }
    })();
  const why_today = String(accepted?.why || read?.why || "").replace(/\s+/g, " ").trim();

  // 3) The three quiet sections + the approach line.
  const prescriptions = (() => {
    if (accepted || dayNumber == null) return [] as Prescription[];
    try {
      return planDayProgression(dayNumber, { readDate: d });
    } catch {
      return [] as Prescription[];
    }
  })();
  const movements =
    accepted
      ? (Array.isArray(accepted.items) ? accepted.items : [])
          .filter((item: any) => item?.kind !== "cardio")
          .map((item: any) => String(item?.exercise ?? "").trim())
          .filter(Boolean)
      : dayNumber != null
      ? strengthMovementsForDay(dayNumber)
      : [];
  // Earned/recovery target deltas from the prescriptions, plus applied exercise
  // rotations the coach landed since the athlete last trained — both are "what changed".
  const rotations =
    !accepted && dayNumber != null
      ? appliedRotationsForDay(dayNumber, movements, lastComparableSessionDate(d))
      : [];
  const changed = [
    ...(accepted
      ? changedFromAcceptedItems(accepted.items)
      : // A recovery week eases every lift: the next step's numbers are not today's news.
        activeRecoveryWeek(d)
        ? []
        : changedFromPrescriptions(prescriptions)),
    ...rotations.map((r) => r.change),
  ].slice(0, MAX_CHANGED);
  const watch = buildWatch(movements, read, d);
  // A movement the coach deliberately swapped in reads as a rotation in changed[], so it
  // must not ALSO surface as a mysteriously-"fresh" row (only suppress the ones actually
  // shown after the changed[] cap).
  const shownRotations = new Set(
    changed.filter((c) => c.kind === "rotation").map((c) => c.exercise.trim().toLowerCase())
  );
  const fresh = buildFresh(movements, d).filter((f) => !shownRotations.has(f.exercise.trim().toLowerCase()));

  // Silence beats filler: with no changes, no watch items and nothing fresh, the
  // primer would only echo the Brief — so there's genuinely nothing to say.
  const decisionFingerprint =
    typeof acceptedDecision?.input_fingerprint === "string" ? acceptedDecision.input_fingerprint : null;
  if (!changed.length && !watch.length && !fresh.length && !decisionFingerprint) return null;

  const approach =
    acceptedDecision?.train_anyway === true
      ? "You chose to train; keep the conservative bounds and let how it feels lead."
      : buildApproach(changed, fresh, read, acceptedDecision?.kind ?? null);

  return {
    date: d,
    day_number: dayNumber,
    focus,
    why_today,
    changed,
    watch,
    fresh,
    approach,
    decision_fingerprint: decisionFingerprint,
    decision_policy_version:
      typeof acceptedDecision?.policy_version === "string" ? acceptedDecision.policy_version : null,
    decision_kind:
      acceptedDecision?.kind === "train" || acceptedDecision?.kind === "easy" || acceptedDecision?.kind === "rest"
        ? acceptedDecision.kind
        : null,
    decision_kind_label: decisionKindLabel(acceptedDecision),
    decision_bounds: decisionBounds(acceptedDecision),
    provenance_label: provenanceLabel(accepted?.provenance),
  };
}
