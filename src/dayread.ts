// The Brief's compute + cache layer. repo.dayRead() is the deterministic floor;
// this wraps it with the agentic judgment (buildDayReadPrompt → an agent writes
// the human sentence) and PERSISTS the canonical read so the morning open is
// instant. The scheduler precomputes it nightly; api.ts / mcp.ts serve the cache
// on a hit and call computeDayRead() on a miss. Kept in its own module so the
// agent-running orchestration lives in one place (api and mcp were near-duplicates).
import { namesACondition } from "./repo/day-read-grammar.js";
import { recordedClientTimeZone } from "./repo/client-tz.js";
import { latestSleep } from "./repo/coach.js";
import { dayRead } from "./repo/day-read.js";
import { getCachedDayRead, saveDayRead } from "./repo/day-read-cache.js";
import { dayPickEvidence } from "./repo/day-pick.js";
import { dayReadProseIdentity } from "./repo/day-read-prose.js";
import { SENSOR_MAX_AGE_DAYS } from "./repo/sensor-freshness.js";
import { interactiveTimeoutForOp } from "./repo/settings.js";
import { buildDayReadPrompt } from "./prompt.js";
import { runChosenWithCoachReads } from "./runChosen.js";
import type { AgentPriority } from "./agents.js";
import { localDateISO } from "./repo/shared.js";
import { isValidTimeZone } from "./tz.js";
import { pickDayVariant } from "./repo/brain/day-read-rules.js";
import { DAY_READ_SCHEMA, dayReadFinalKinds, dayReadSchemaFor } from "./agent-contracts.js";
import { matchesJsonSchema } from "./json-schema.js";
import {
  dayReadCitableBrakes,
  dayReadHeadline,
  dayReadPolicyReason,
  RECOVERY_WEEK_SOFTEN_WHY,
  violatesReadingGrammar,
} from "./repo/day-read.js";
import { log } from "./log.js";
import { noteContractRejection, noteSchemaRejection } from "./contractRejection.js";
import { isAgentBusyError } from "./agent-busy.js";
import { AgentFallbackError } from "./agents.js";
import { clearDayReadAgentFailure, noteDayReadAgentFailure, scheduleDayReadRefresh } from "./dayread-refresh.js";

// The PWA drives every request with its LOCAL calendar date (state.logDate), so
// the cache key — and the nightly precompute — must use the server's local date
// to line up (a home server shares the owner's timezone). A timezone mismatch
// only ever costs a cache miss → one compute on open, never a wrong answer.
export function localToday(d: Date = new Date()): string {
  // Delegate to the zone-aware shared helper so the day_reads cache key matches
  // the row getCoachContext reads (both follow the active device zone, else the
  // server's). Kept as a named export for its existing callers (api/scheduler).
  return localDateISO(d);
}

// The calendar date to WARM the Brief for. The scheduler runs outside any request
// so there's no device zone in scope; passing the recorded client zone explicitly
// makes the boot-warm + nightly precompute compute "today" in the DEVICE's zone
// (the date its next open will request), falling back to server-local when no zone
// has been recorded. Pure (zone in, date out) so it's trivially testable.
export function warmDate(tz: string | undefined, now: Date = new Date()): string {
  return localDateISO(now, isValidTimeZone(tz) ? tz : undefined);
}

// warmDate bound to the last recorded client zone — the date the scheduler warms.
export function warmToday(now: Date = new Date()): string {
  return warmDate(recordedClientTimeZone(), now);
}

function decisionAt(): string {
  return new Date().toISOString();
}

function policyDecision(
  baseline: any,
  ruleCode: string,
  date: string,
  evidence: Array<{ label: string; value: string; date?: string }> = []
) {
  const computedAt = decisionAt();
  // Rotated the same way as every athlete-facing `why` (see DAY_READ_WHY_VARIANTS):
  // the Brief renders this reason whenever it's non-empty, and every server-policy
  // clamp that reaches this helper can fire on consecutive days, so an unrotated
  // literal here repeats exactly like an unrotated `why` did. The lookup itself is
  // shared with computeDayRead's agent branch (dayReadPolicyReason) — that branch had
  // its own hand-written literal, which is how the fifth reason came to be the one the
  // rotation missed.
  const reason = dayReadPolicyReason(ruleCode, date);
  return {
    rule_code: ruleCode,
    basis: "server_policy",
    baseline_kind: baseline?.kind ?? "easy",
    reason,
    evidence: evidence.slice(0, 5),
    computed_at: computedAt,
  };
}

export type DayReadProseConsistencyIssue =
  | { code: "completed_load_understated"; classified_load: "moderate" | "hard"; evidence: string }
  | { code: "felt_quality_understated"; evidence: string }
  | { code: "recovery_claimed_unread"; evidence: string }
  | { code: "key_run_claimed_unplanned"; evidence: string };

// ---- a key run promised for tomorrow that the week does not hold ----
//
// The deterministic read publishes `signals.hybrid.protect_run_next` only when the
// run week has an OPEN quality or long run placed on tomorrow (the agenda's truth,
// withFlexibleRunLookahead). A sentence that calls today "the day before the quality
// run" on any other day states a calendar the server does not have: live (2026-11-11)
// the athlete moved the run in chat mid-morning, and the headline written before the
// move rode every later re-write because the agent is asked to keep its wording.
// Deliberately narrow: the eve of a NAMED key run, or "tomorrow's" one.
// A key run is NAMED as a run: "quality run", "long run", "tempo run", "intervals".
// A bare "hard", "long", "key" or "speed" is not one ("go hard tomorrow", "a long day
// tomorrow", "tomorrow's hard session" on a lifter's leg day are ordinary sentences).
const KEY_RUN =
  "(?:quality|long|tempo|threshold|interval|speed|key|hard)[- ](?:run|intervals?)|quality[- ](?:session|workout|work|day)|intervals|speedwork";
const KEY_RUN_TOMORROW_CLAIM = new RegExp(
  `\\b(?:(?:day|night|eve|evening)\\s+(?:before|ahead\\s+of)\\s+(?:the\\s+|a\\s+|your\\s+|tomorrow(?:'|’)s\\s+)?(?:${KEY_RUN})\\b|tomorrow(?:'|’)s\\s+(?:${KEY_RUN})\\b|tomorrow\\s+is\\s+(?:the\\s+|a\\s+|your\\s+)?(?:${KEY_RUN})\\b|(?:${KEY_RUN})\\s+(?:is\\s+)?tomorrow\\b)`,
  "i"
);

// ---- a recovery vouched for with nothing current to read it from ----
//
// The deterministic read publishes `signals.recovery_unread` when nothing current is on
// the board (nothing ever, or nothing recent). Absent data is never "fine", so on that
// day a sentence asserting a recovery state is a claim about evidence that does not
// exist. Deliberately an ASSERTION list: "go by how you feel" and "ease back in" carry
// none of these shapes.
const RECOVERY_CLAIM =
  /\brecovery\s+(?:looks|reads|is|seems|feels)\s+(?:fine|good|great|solid|clear|strong)\b|\byou(?:'re|\s+are)\s+(?:well\s+|fully\s+|all\s+)?recovered\b|\b(?:everything|all)\s+(?:looks|reads)\s+(?:fine|good|clear)\b|\bwell[- ]rested\b/i;

const COMPLETED_ACTIVITY =
  /\b(?:that|this|today(?:'s)?|the|your)\s+(?:run|ride|session|workout|lift|training|activity|effort|work)\b/gi;
const EASY_DESCRIPTOR = /\b(?:easy|light|gentle|recovery(?:-paced)?)\b/gi;
const FUTURE_OR_RECOVERY_CUE =
  /\b(?:next|tomorrow(?:'s)?|later|upcoming|afterward|afterwards|follow(?:-?up)?|cool(?:-?down)?|remainder)\b/i;
const NEGATED_EASY = /\b(?:not|never|wasn't|weren't|isn't|no)\s+(?:an?\s+)?(?:easy|light|gentle)\b/i;

// ---- the other direction: work the server saw come back STRONG, described as poor ----
//
// The mirror of the guard above, and the one that actually reached an athlete twice:
// the deterministic rollup said the freshest rated session came back strong and
// nothing rougher has been rated since (repo.trainingSignals().session_quality), and
// the agent's sentence still opened with the lifts having felt heavier than they
// should. That is not a softer reading of the same evidence — it is a claim about a
// fact the athlete themselves supplied, stated backwards.
const RECENT_WORK_SUBJECT =
  /\b(?:that|this|those|these|today(?:'s)?|the|your|recent|last)\s+(?:runs?|rides?|sessions?|workouts?|lifts?|training|activity|efforts?|work|sets|reps|weights?|bar)\b/gi;
// Deliberately an ASSERTION list, not a vocabulary list: each alternative states that
// the work came back worse than usual. Forward-looking advice ("keep the bar light"),
// prescriptions and questions carry none of these shapes.
//
// The copulas `is`/`are` were in this list and did not belong: in the PRESENT tense
// "heavier" is the ordinary word for prescribed load going up, not a complaint about
// how work came back. "Today's session is heavier than last week" is a description of
// the plan; "recent work has FELT heavier than it should" — the sentence that actually
// reached an athlete — is a claim about how it landed. The past-tense and perception
// verbs carry that distinction on their own, so the copulas only ever cost legitimate
// prose. ("was"/"were" stay: they are past tense, and read as the claim.)
const DEGRADED_QUALITY_CLAIM =
  /\b(?:felt|feeling|feels|was|were|came back|coming back|landed|landing)\s+(?:a bit\s+|a little\s+|slightly\s+|somewhat\s+)?(?:heavy|heavier|flat|sluggish|harder|tougher|laboured|labored)\b|\bheavier than (?:they|it|you) should\b|\bbelow (?:your|their|the)?\s*usual\b|\bbelow par\b/gi;
// Any of these in the sentence and it is no longer an assertion that the work was
// poor — it is the denial of one ("nothing felt heavy"), which agrees with the flags.
const NEGATED_QUALITY = /\b(?:not|never|didn't|did not|wasn't|weren't|isn't|aren't|hasn't|haven't|no|nothing)\b/i;
// Nor is it a complaint when the sentence says the heaviness was the INTENT. Harder
// work landing as harder work is progressive overload doing its job, and a coach is
// entitled to say so; the guard exists for prose that contradicts the athlete's own
// "that came back strong", not for prose that explains a deliberate step up.
const BY_DESIGN_QUALITY =
  /\bby design\b|\bon purpose\b|\bthat was the point\b|\ba good sign\b|\bplanned\b|\bthis block\b/i;

// Shared proximity test: a descriptor that follows a subject closely enough to be
// predicated on it, with an optional bridge veto for cues that re-target the claim.
function claimsAboutSubject(
  sentence: string,
  subjects: RegExp,
  descriptors: RegExp,
  bridgeVeto?: RegExp
): string | null {
  subjects.lastIndex = 0;
  descriptors.lastIndex = 0;
  const subjectHits = [...sentence.matchAll(subjects)];
  const descriptorHits = [...sentence.matchAll(descriptors)];
  for (const subject of subjectHits) {
    const subjectEnd = (subject.index ?? 0) + subject[0].length;
    for (const descriptor of descriptorHits) {
      const descriptorAt = descriptor.index ?? 0;
      if (descriptorAt < subjectEnd || descriptorAt - subjectEnd > 90) continue;
      if (bridgeVeto?.test(sentence.slice(subjectEnd, descriptorAt))) continue;
      return sentence.slice(0, 240);
    }
  }
  return null;
}

// Was the freshest rated feedback STRONG, with no low-performance brake live?
//
// Read off the unified signal state the server acted on (`signals.signal_state`),
// which is where repo.trainingSignals' two flags land as evidence: `session_quality`
// (support, added only on strong_flag) and `felt_fatigue` (constraint, added only on
// low_performance_flag), both under training_load_tolerance and both windowed, so a
// strong week ages out of `active_fields` instead of licensing this guard forever.
// Callers holding the rollup itself may pass it directly.
function feltStrongWithNoBrake(
  signals: Record<string, any> | null | undefined,
  trainingSignals?: Record<string, any> | null
): boolean {
  if (trainingSignals)
    return (
      trainingSignals.session_quality?.strong_flag === true &&
      trainingSignals.autoregulation?.low_performance_flag !== true
    );
  const active = signals?.signal_state?.dimensions?.training_load_tolerance?.coverage?.active_fields;
  if (!Array.isArray(active)) return false;
  return active.includes("session_quality") && !active.includes("felt_fatigue");
}

// The load grade of work ALREADY DONE today that the easy-descriptor guard checks
// against, or null when nothing completed today is moderate/hard. Shared by the guard
// and the prompt's reply checks so the two can never disagree about which days apply.
function checkedCompletedLoad(
  signals: Record<string, any> | null | undefined,
  kind?: unknown
): "moderate" | "hard" | null {
  const load = String(signals?.today_load ?? "").toLowerCase();
  if (load !== "moderate" && load !== "hard") return null;
  return signals?.trained_today === true || kind === "done" ? load : null;
}

// Structured, deliberately conservative semantic guard for the one contradiction
// that materially changes the athlete's read: a completed moderate/hard effort
// described as easy. It does NOT reject forward-looking recovery advice such as
// "keep tomorrow easy"; the completed activity must be the grammatical subject
// near the easy descriptor (or an "easy run complete" construction).
export function dayReadProseConsistencyIssue(
  read: { kind?: unknown; headline?: unknown; why?: unknown; source?: unknown },
  signals: Record<string, any> | null | undefined,
  trainingSignals?: Record<string, any> | null,
  // The SERVER's own plan-day focus for the day (the deterministic baseline's), never
  // the focus the agent wrote back.
  serverFocus?: unknown
): DayReadProseConsistencyIssue | null {
  const prose = [read?.headline, read?.why]
    .filter((value): value is string => typeof value === "string" && !!value.trim())
    .join("\n");
  const sentences = prose
    .split(/(?:\r?\n|(?<=[.!?])\s+)/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

  const classifiedLoad = checkedCompletedLoad(signals, read?.kind);
  const loadIsChecked = classifiedLoad != null;
  const qualityIsChecked = feltStrongWithNoBrake(signals, trainingSignals);
  const recoveryIsUnread =
    signals?.recovery_unread === "nothing_on_record" || signals?.recovery_unread === "nothing_recent";

  // Only where the read carries the deterministic signals at all (a bare `{}` from a
  // caller with no baseline says nothing about the calendar).
  // The server's own words are not policed here: floor prose, and a plan-day focus that
  // itself names the stated run calendar (plan-day-focus.ts), which the sentence may echo.
  const keyRunIsChecked =
    signals != null &&
    signals.consecutive_training_days !== undefined &&
    signals.hybrid?.protect_run_next !== true &&
    read?.source !== "deterministic" &&
    !(typeof serverFocus === "string" && /\b(?:before|next day)\b/i.test(serverFocus));

  for (const sentence of sentences) {
    if (keyRunIsChecked && KEY_RUN_TOMORROW_CLAIM.test(sentence))
      return { code: "key_run_claimed_unplanned", evidence: sentence.slice(0, 240) };
    if (recoveryIsUnread) {
      const claim = RECOVERY_CLAIM.exec(sentence);
      if (claim) return { code: "recovery_claimed_unread", evidence: sentence.slice(0, 240) };
    }
    if (loadIsChecked && !NEGATED_EASY.test(sentence)) {
      const evidence = claimsAboutSubject(sentence, COMPLETED_ACTIVITY, EASY_DESCRIPTOR, FUTURE_OR_RECOVERY_CUE);
      if (evidence)
        return {
          code: "completed_load_understated",
          classified_load: classifiedLoad as "moderate" | "hard",
          evidence,
        };

      // Headline-style construction: "Easy run complete." This is kept narrower
      // than a generic "easy run" match so suggested future easy work remains valid.
      if (
        /\b(?:easy|light|gentle|recovery(?:-paced)?)\s+(?:run|ride|session|workout|lift|training|activity|effort)\b.{0,30}\b(?:complete|completed|done|finished|logged|in the books)\b/i.test(
          sentence
        ) &&
        !FUTURE_OR_RECOVERY_CUE.test(sentence)
      ) {
        return {
          code: "completed_load_understated",
          classified_load: classifiedLoad as "moderate" | "hard",
          evidence: sentence.slice(0, 240),
        };
      }
    }

    if (qualityIsChecked && !NEGATED_QUALITY.test(sentence) && !BY_DESIGN_QUALITY.test(sentence)) {
      // No bridge veto here: unlike the load guard there is no legitimate
      // forward-looking reading of "your lifts felt heavier than they should" —
      // the claim is in the past tense by construction, and a prescription for
      // today ("keep the bar lighter") matches no alternative in the claim set.
      const evidence = claimsAboutSubject(sentence, RECENT_WORK_SUBJECT, DEGRADED_QUALITY_CLAIM);
      if (evidence) return { code: "felt_quality_understated", evidence };
    }
  }
  return null;
}

// ---------- the facts a cached sentence must still agree with ----------
// The one list of day facts whose change retires a cached sentence even when the
// deterministic call did not move: completion, work landing (or leaving), the day's
// load grade, the trained flag, and a fuel bucket flip. readToday's material-truth
// recheck and computeDayRead's prose pin both ask it, so a background re-warm can no
// longer re-stamp a morning sentence over a change the next open would have caught.
// A side missing a load grade or fuel bucket (a row from before the signal existed)
// counts as no change, so a deploy never churns the whole cache.
export function dayReadFactsMoved(
  cached: { kind?: unknown; signals?: Record<string, any> | null },
  live: { kind?: unknown; signals?: Record<string, any> | null }
): boolean {
  const hasWork = (signals: Record<string, any> | null | undefined) => {
    const logged = signals?.logged_today as { sets?: unknown; activities?: unknown[] } | undefined;
    return Number(logged?.sets ?? 0) > 0 || (Array.isArray(logged?.activities) && logged.activities.length > 0);
  };
  const c = cached?.signals ?? {};
  const l = live?.signals ?? {};
  const liveLoad = String(l.today_load ?? "");
  const cachedLoad = String(c.today_load ?? "");
  const liveFuel = (l.fuel as { bucket?: unknown } | undefined)?.bucket;
  const cachedFuel = (c.fuel as { bucket?: unknown } | undefined)?.bucket;
  return (
    (live?.kind === "done") !== (cached?.kind === "done") ||
    hasWork(l) !== hasWork(c) ||
    (!!liveLoad && !!cachedLoad && liveLoad !== cachedLoad) ||
    (typeof c.trained_today === "boolean" && Boolean(l.trained_today) !== c.trained_today) ||
    (liveFuel != null && cachedFuel != null && liveFuel !== cachedFuel)
  );
}

// Completion is a server-owned fact IN BOTH DIRECTIONS — the agent may voice a
// DONE day warmly, but it can neither downgrade a completed day back into a
// recommendation NOR claim "done" on a day the deterministic baseline says is
// not done (a midnight precompute reading yesterday's session as today's would
// otherwise lock the fresh day into a no-CTA "You're done" until the next
// invalidation). Pure so the contract is directly unit-testable.
export function enforceCompletionContract(out: any, baseline: any, date?: string): any {
  const resolvedDate = date || localToday();
  if (out.kind === "done" && baseline.kind !== "done") {
    const decision = policyDecision(baseline, "completion_fact_not_logged", resolvedDate);
    return {
      ...baseline,
      headline: dayReadHeadline(baseline, resolvedDate),
      source: "deterministic",
      agent: out.agent,
      tried: out.tried,
      decision,
      computed_at: decision.computed_at,
    };
  }
  if (baseline.kind === "done") {
    // An agent may phrase the debrief, but it cannot leave a prospective
    // focus/duration behind or turn the completed work back into another
    // recommendation. Older agents that still emit easy/train for the debrief
    // fall all the way back to the deterministic acknowledgement.
    if (out.kind !== "done") {
      out.headline = dayReadHeadline(baseline, resolvedDate);
      out.why = baseline.why;
      out.source = "deterministic";
      out.decision = policyDecision(baseline, "completion_fact_preserved", resolvedDate);
      out.computed_at = out.decision.computed_at;
    }
    out.kind = "done";
    out.focus = null;
    out.est_minutes = null;
  }
  return out;
}

// The agent supplies judgment and voice, but without an explicit athlete steer it
// cannot outrank the deterministic safety posture. `rest < easy < train` is the
// recommendation ladder: moving left is always allowed; moving right is clamped
// to the server-owned baseline with matching deterministic wording. Completion is
// deliberately handled separately below because it is a fact, not a posture.
export function enforceDayReadSafetyPosture(out: any, baseline: any, hasOverride = false, date?: string): any {
  if (hasOverride || baseline?.kind === "done" || out?.kind === "done") return out;
  const rank: Record<string, number> = { rest: 0, easy: 1, train: 2 };
  const baselineRank = rank[String(baseline?.kind ?? "")];
  const outRank = rank[String(out?.kind ?? "")];
  if (baselineRank == null || outRank == null || outRank <= baselineRank) return out;
  const resolvedDate = date || localToday();
  const decision = policyDecision(baseline, "deterministic_safety_floor", resolvedDate);
  return {
    ...baseline,
    headline: dayReadHeadline(baseline, resolvedDate),
    source: "deterministic",
    agent: out.agent,
    tried: out.tried,
    decision,
    computed_at: decision.computed_at,
  };
}

// ---------- the agent may not be quieter than the server without a NAMED, FRESH brake ----------
// (2026-09-23.) The safety ladder above lets the agent move LEFT freely, and in
// practice it used that freedom as a habit rather than a judgement: long runs of
// "easy" Briefs, and an "easy" over a deterministic read whose signal state said
// posture train and drive push. Nothing it could point to was firing; the caution came
// from context the server had already weighed (a trend, a stale reading, an
// informational note) and deliberately declined to brake on.
//
// So a train baseline read quieter must name the brake it acted on, in `brake`, and
// that name must be one the baseline itself makes citable (repo dayReadCitableBrakes:
// a fresh DECIDING brake on its own signal state, and none on a day the athlete's own
// record opened). An advisory brake does not count: it is on the board precisely so it
// can speak without walking the day down. The athlete's own steer (an override) is
// exempt, exactly as it is from every other clamp here — "rough night" is a brake they
// named themselves.
export function agentCautionLacksBrake(
  value: { kind?: unknown; brake?: unknown } | null | undefined,
  baseline: { kind?: unknown; signals?: Record<string, any> } | null | undefined
): boolean {
  if (baseline?.kind !== "train") return false;
  if (value?.kind !== "easy" && value?.kind !== "rest") return false;
  const cited = typeof value.brake === "string" ? value.brake.trim() : "";
  if (!cited) return true;
  return !dayReadCitableBrakes(baseline as any).includes(cited);
}

// The same law as a clamp, for a row that reaches finishDayRead without passing the
// predicate — a pinned sentence whose cited brake has since stopped firing, or a row
// written before the law existed. The server's train read comes back whole (its own
// rotated wording, no borrowed agent sentence); the decision reason stays empty, since
// narrating the clamp would be Cairn's internals rather than something about the day.
export function enforceNamedBrakeForCaution(out: any, baseline: any, hasOverride = false, date?: string): any {
  if (hasOverride || out?.source !== "agent") return out;
  const cited = out?.decision?.brake ?? out?.brake ?? null;
  if (!agentCautionLacksBrake({ kind: out?.kind, brake: cited }, baseline)) return out;
  const resolvedDate = date || localToday();
  const decision = policyDecision(baseline, "agent_caution_without_brake", resolvedDate);
  return {
    ...baseline,
    headline: dayReadHeadline(baseline, resolvedDate),
    source: "deterministic",
    agent: out.agent,
    tried: out.tried,
    decision,
    computed_at: decision.computed_at,
  };
}

// ---------- REST is reserved (owner rulings 2026-11-12; repo/morning-dose.ts) ----------
// A readiness number alone, a short night, a second low morning, resting HR up after a
// hard endurance day, a soft-corroborated stack of days, a dosed stated day, a lifted
// check-in and race morning are reads the server deliberately keeps OFF rest. The agent
// may still read them quieter within their own kind, never all the way to rest: those
// mornings are exactly the ones REST is no longer the answer to. The athlete's own steer
// is exempt, as from every clamp here.
const REST_RESERVED_BASELINE_CODES: ReadonlySet<string> = new Set([
  "goal_race_day",
  "rest_grade_readiness",
  "low_readiness_rest",
  "low_mornings_easy",
  "acute_sleep_corroborated",
  "short_night_eased",
  "resting_hr_after_endurance_easy",
  "resting_hr_caution_easy",
  "short_night_dosed",
  "stated_lift_morning_dosed",
  "stated_key_run_morning_dosed",
  "overnight_dip_dosed",
  "checkin_lifted_train",
]);

export function enforceRestReservation(out: any, baseline: any, hasOverride = false, date?: string): any {
  if (hasOverride || out?.kind !== "rest" || baseline?.kind === "rest" || baseline?.kind === "done") return out;
  const code = String(baseline?.decision?.rule_code ?? "");
  const stackEased = code === "accumulated_load_rest" && baseline?.kind === "easy";
  if (!REST_RESERVED_BASELINE_CODES.has(code) && !stackEased) return out;
  const resolvedDate = date || localToday();
  const decision = policyDecision(baseline, "agent_rest_reserved", resolvedDate);
  return {
    ...baseline,
    headline: dayReadHeadline(baseline, resolvedDate),
    source: "deterministic",
    agent: out.agent,
    tried: out.tried,
    decision,
    computed_at: decision.computed_at,
  };
}

// A recovery week is already the deterministic answer to accumulated load: seven
// days of reduced volume, not seven consecutive days of rest. The prose layer may
// make the day easier immediately after a real loading day, but cannot keep
// stacking non-loading days from broad context alone. Acute deterministic
// baselines remain untouched because this policy applies only to baseline=train.
export function enforceRecoveryWeekCadence(out: any, baseline: any, hasOverride = false, date?: string): any {
  if (
    hasOverride ||
    baseline?.kind !== "train" ||
    baseline?.signals?.recovery_week?.state !== "applied" ||
    (out?.kind !== "easy" && out?.kind !== "rest")
  ) {
    return out;
  }
  const yesterday = Array.isArray(baseline.signals.recent_load) ? baseline.signals.recent_load[0] : null;
  const loadedYesterday = yesterday?.load === "moderate" || yesterday?.load === "hard";
  const evidence = [
    {
      label: "Yesterday's load",
      value: String(yesterday?.load ?? "none"),
      ...(typeof yesterday?.date === "string" ? { date: yesterday.date } : {}),
    },
    {
      label: "Recovery overlay",
      value: "reduced volume",
      ...(typeof baseline.signals.recovery_week.applied_on === "string"
        ? { date: baseline.signals.recovery_week.applied_on }
        : {}),
    },
  ];
  const resolvedDate = date || localToday();
  if (!loadedYesterday) {
    const decision = policyDecision(
      baseline,
      "recovery_week_reduced_train_after_non_loading_day",
      resolvedDate,
      evidence
    );
    return {
      ...baseline,
      headline: dayReadHeadline(baseline, resolvedDate),
      source: "deterministic",
      agent: out.agent,
      tried: out.tried,
      decision,
      computed_at: decision.computed_at,
    };
  }
  if (out.kind === "rest") {
    const decision = policyDecision(
      baseline,
      "recovery_week_rest_softened_to_easy_after_loading_day",
      resolvedDate,
      evidence
    );
    return {
      ...baseline,
      kind: "easy",
      // The headline rotates for the same reason the `why` below it does, and it is the
      // MORE visible of the two — it was the only literal left on this branch after the
      // `why` was fixed, one line above the comment explaining why a literal here is the
      // worst place for one. dayReadHeadline is passed the CLAMPED kind, not the
      // baseline's, so the sentence matches the day it now describes.
      headline: dayReadHeadline({ kind: "easy", focus: null }, resolvedDate),
      focus: null,
      // Rotated the same way as every other rule (see DAY_READ_WHY_VARIANTS): this
      // clamp fires inside an APPLIED recovery week, so an unrotated literal here was
      // the branch most likely to repeat verbatim for up to seven days straight.
      why: pickDayVariant(
        RECOVERY_WEEK_SOFTEN_WHY,
        resolvedDate,
        "recovery_week_rest_softened_to_easy_after_loading_day"
      ),
      est_minutes: 20,
      source: "deterministic",
      agent: out.agent,
      tried: out.tried,
      decision,
      computed_at: decision.computed_at,
    };
  }
  return out;
}

// ---------- agent prose arrives HTML-escaped ----------
// Live data carries a stored headline of `Push session &amp; run complete`. An agent
// emitted an HTML entity (they routinely do — the prose is often assembled by tooling
// that escapes for a web context), validation had nothing to say about it, and the
// PWA then escapes for rendering a second time, so the athlete reads the entity
// itself. Neither layer is wrong on its own; storing text that is already escaped is.
//
// So the entities are decoded ON THE WAY IN, at the one boundary where agent prose
// becomes stored prose, and text that STILL carries an entity after one decode pass
// is rejected: `&amp;amp;` is not prose that needs decoding twice, it is a payload
// that has been through an escaper twice, and quietly unwrapping it would leave the
// same class of bug one level down.
const HTML_ENTITY = /&(?:amp|lt|gt|quot|apos|nbsp|#0*39);/i;

export function decodeCommonEntities(text: string): string {
  // ONE pass, and `&amp;` LAST: decoding it first would turn a literal `&amp;lt;`
  // into `&lt;` and then into `<`, which is the double-decode this guard exists to
  // refuse rather than perform.
  return String(text)
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&(?:apos|#0*39);/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&");
}

// The agent's three prose fields, decoded. Returns the value untouched when there is
// nothing to decode, so the common path allocates nothing.
export function decodeDayReadAgentProse<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  const row = value as Record<string, unknown>;
  let changed = false;
  const out: Record<string, unknown> = { ...row };
  for (const field of ["headline", "why", "focus"]) {
    const raw = row[field];
    if (typeof raw !== "string" || !HTML_ENTITY.test(raw)) continue;
    out[field] = decodeCommonEntities(raw);
    changed = true;
  }
  return (changed ? out : value) as T;
}

// The agent may wander the clock a little; it may not invent a 90-minute
// commitment day the floor compressed to 40, or a 0 / negative duration.
// Band around the floor rather than pinning — an exact pin would make every
// agentic read indistinguishable from the deterministic one. Non-positive
// values are rejected outright (the floor wins). A conservative kind change
// (train → easy) keeps its own clock: banding that against the train-day
// floor would pin an easy morning to a session length.
const EST_MINUTES_SLACK_MIN = 15;
const EST_MINUTES_SLACK_RATIO = 0.25;
// Kind-mismatch path: do not inherit the floor's clock, but still bound a
// misbehaving agent (easy + 300 minutes) to a sane absolute range.
const EST_MINUTES_KIND_CHANGE_MIN = 10;
const EST_MINUTES_KIND_CHANGE_MAX = 120;

export function clampAgentEstMinutes(
  agentValue: unknown,
  floorValue: unknown,
  agentKind?: unknown,
  floorKind?: unknown
): number | null {
  const kind = typeof agentKind === "string" ? agentKind : null;
  if (kind === "rest" || kind === "done") return null;
  const agent = Number(agentValue);
  const floor = Number(floorValue);
  const floorOk = Number.isFinite(floor) && floor > 0;
  if (!Number.isFinite(agent) || agent <= 0) return floorOk ? Math.round(floor) : null;
  const rounded = Math.round(agent);
  if (kind && typeof floorKind === "string" && kind !== floorKind) {
    return Math.max(EST_MINUTES_KIND_CHANGE_MIN, Math.min(EST_MINUTES_KIND_CHANGE_MAX, rounded));
  }
  if (!floorOk) return rounded;
  const slack = Math.max(EST_MINUTES_SLACK_MIN, Math.round(floor * EST_MINUTES_SLACK_RATIO));
  if (rounded < floor - slack || rounded > floor + slack) return Math.round(floor);
  return rounded;
}

export function dayReadAgentRejection(
  value: any,
  baseline?: { kind?: unknown; focus?: unknown; signals?: Record<string, any> },
  // The trainingSignals rollup, for a caller holding it directly. Omitted (every
  // production call site), the two flags are read off `baseline.signals.signal_state`,
  // which is the same evidence by another route — see feltStrongWithNoBrake.
  trainingSignals?: Record<string, any> | null,
  // The athlete's own steer exempts the named-brake rule (agentCautionLacksBrake).
  opts: { override?: boolean } = {}
): string | null {
  if (!matchesJsonSchema(DAY_READ_SCHEMA, value, { coerce: true })) return "schema_mismatch";
  const validShape = !!(
    value &&
    typeof value === "object" &&
    (value.kind === "train" || value.kind === "easy" || value.kind === "rest" || value.kind === "done") &&
    typeof value.why === "string" &&
    value.why.trim() &&
    (value.headline == null || typeof value.headline === "string") &&
    (value.focus == null || typeof value.focus === "string") &&
    (value.est_minutes == null || Number.isFinite(Number(value.est_minutes)))
  );
  if (!validShape) {
    if (value?.kind === "coach_read") return "coach_read_as_final";
    if (!(value?.kind === "train" || value?.kind === "easy" || value?.kind === "rest" || value?.kind === "done"))
      return "bad_field:kind";
    if (typeof value?.why !== "string" || !value.why.trim()) return "missing_field:why";
    return "bad_shape";
  }
  // Entities are decoded by decodeDayReadAgentProse before this predicate sees the
  // value, so anything still matching here survived a decode pass — double-escaped
  // prose, which is rejected rather than unwrapped (see the note above). The `focus`
  // field is checked too: it is rendered in the headline.
  for (const field of ["headline", "why", "focus"] as const) {
    const raw = (value as Record<string, unknown>)[field];
    if (typeof raw === "string" && HTML_ENTITY.test(raw)) return `html_entity:${field}`;
  }
  // The reading grammar (VISION.md Amendment 2) applies to the layer that can actually
  // break it. The deterministic vocabulary has been held to these four rules for a
  // while; the AGENT's sentence — the one the athlete reads on most mornings — was
  // held to nothing, so `{headline:"Readiness 38/100 — rest.", why:"…you must not
  // train today."}` validated and rendered verbatim as the Brief's headline and `why`.
  // The prompt already forbids both, twice, so a violation is model non-compliance:
  // rejecting here is exactly right, because the same agent gets one repair that names
  // the broken rule (dayReadRepairHint) and the deterministic floor, which passes this
  // predicate by construction, is the worst case.
  const headlineRule = violatesReadingGrammar(value.headline);
  if (headlineRule) return `grammar:${headlineRule}:headline`;
  const whyRule = violatesReadingGrammar(value.why);
  if (whyRule) return `grammar:${whyRule}:why`;
  for (const field of ["headline", "why", "focus"] as const)
    if (namesACondition(value[field])) return `names_condition:${field}`;
  const proseIssue = dayReadProseConsistencyIssue(value, baseline?.signals, trainingSignals, baseline?.focus);
  if (proseIssue) return `prose_inconsistent:${proseIssue.code}`;
  // Whether meaningful training is already DONE is a server-owned fact, not a
  // nuance the prose layer may reinterpret. Reject a mismatch so the same agent can
  // repair it, or the floor answers.
  // dayReadFinalKinds is the one rule — the per-call schema and the prompt offer the same.
  if (!(dayReadFinalKinds(baseline?.kind) as readonly unknown[]).includes(value.kind)) {
    return baseline?.kind === "done" ? "kind_vs_done_baseline" : "done_without_baseline";
  }
  // Quieter than a train baseline only on a NAMED, FRESH brake — rejected here, like
  // the grammar, so the repair can name the citable brakes (or keep the day training).
  if (!opts.override && agentCautionLacksBrake(value, baseline)) return "caution_without_brake";
  return null;
}

/** Boolean form of {@link dayReadAgentRejection}; a rejection's code is noted for telemetry. */
export function isValidDayReadAgentResult(
  value: any,
  baseline?: { kind?: unknown; focus?: unknown; signals?: Record<string, any> },
  trainingSignals?: Record<string, any> | null,
  opts: { override?: boolean } = {}
): boolean {
  const rejection = dayReadAgentRejection(value, baseline, trainingSignals, opts);
  if (rejection === "schema_mismatch") noteSchemaRejection(DAY_READ_SCHEMA, value);
  // The grammar and consistency codes already name their field; a shape miss names it here.
  if (rejection) {
    const field = /^(?:missing|bad)_field:(\w+)$/.exec(rejection)?.[1];
    noteContractRejection(rejection, field ? { path: field, got: value?.[field] } : { got: value });
  }
  return rejection === null;
}

// ---------- a content rejection is repaired ONCE, by the same agent, by name ----------
// Live (2026-10), a fifth of day_read runs ended in the floor, and the misses were
// sequential across every CLI on the same prompt: agy, grok and claude each refused
// as `invalid_contract`, then codex at its limit — the same reply contract broken four
// times in ~50 s, which is a prompt/contract mismatch, not a flaky provider. So the
// read now (1) states the checks that apply to TODAY up front (dayReadReplyChecks),
// (2) on a miss asks the SAME agent once more naming the check it broke
// (dayReadRepairHint), and (3) then serves the deterministic floor instead of handing
// the next CLI the same prompt (onContractRejection: "stop").

// The grammar in words. Each banned word is the reading grammar's own
// (src/repo/day-read-grammar.ts) — test/dayReadRepair.test.js holds every one of them
// to violatesReadingGrammar, so this sentence cannot promise a rule the server lacks.
export const DAY_READ_GRAMMAR_WORDS = [
  "baseline",
  "posture",
  "policy",
  "override",
  "directive",
  "boundary",
  "fingerprint",
  "deterministic",
] as const;

const GRAMMAR_RULE_WORDS: Record<string, string> = {
  engineering_prose: `used an internal word or a field name. No underscores or snake_case names, and none of: ${DAY_READ_GRAMMAR_WORDS.join(", ")}. Say it in a friend's plain words.`,
  device_jargon: 'used device jargon ("readiness signal", "acute warning"). Say what it means in plain words.',
  score: "gave a score. No number followed by %, /100, points or score; describe the state in words.",
  gate: 'read as an order ("you must", "do not train", "forbidden"). Offer it as a suggestion they can take or leave.',
};

const PROSE_ISSUE_WORDS: Record<string, string> = {
  completed_load_understated:
    "described work already done today as easy or light, but it was a real loading session. Credit it as the work it was.",
  felt_quality_understated:
    "said recent work felt heavy, flat or sluggish, but their own latest rating says it came back strong. Do not contradict it.",
  recovery_claimed_unread:
    "claimed their recovery looks fine, but nothing current on record reads it. Say nothing about how recovered they are.",
  key_run_claimed_unplanned:
    "said a quality or long run is tomorrow, but the run week has none open on tomorrow. Do not name a run for tomorrow.",
};

/**
 * The words the contract repair adds for one day_read rejection code
 * (dayReadAgentRejection), or null for a code it has nothing specific to say about.
 * `baseline` lets the brake repair list the brakes that can actually be cited today.
 */
export function dayReadRepairHint(
  reason: string,
  baseline?: { kind?: unknown; signals?: Record<string, any> } | null
): string | null {
  const code = String(reason ?? "");
  const [head, rule, field] = code.split(":");
  const where = field === "headline" ? '"headline"' : '"why"';
  if (head === "grammar" && rule && GRAMMAR_RULE_WORDS[rule]) return `Your ${where} ${GRAMMAR_RULE_WORDS[rule]}`;
  if (head === "prose_inconsistent") {
    const words = rule ? PROSE_ISSUE_WORDS[rule] : null;
    return words ? `Your sentence ${words}` : "Your sentence contradicted a fact the server already knows about today.";
  }
  if (head === "html_entity")
    return `Your ${rule === "focus" ? '"focus"' : rule === "headline" ? '"headline"' : '"why"'} carried an HTML entity (like &amp;). Write plain characters.`;
  switch (head) {
    case "names_condition":
      return `Your "${rule}" named a health condition or a pregnancy. This read is shown on an open screen: say what kind of day it is without naming why.`;
    case "caution_without_brake": {
      const brakes = baseline ? dayReadCitableBrakes(baseline as any) : [];
      return brakes.length
        ? `You read a training day as easy or rest without naming the brake. Either keep "kind":"train" with "brake":null, or set "brake" to exactly one of: ${brakes.join(", ")}.`
        : 'Nothing fresh is braking today, so this stays a training day: "kind":"train", "brake":null. Voice any caution as a caveat inside the session.';
    }
    case "kind_vs_done_baseline":
      return 'Real training is already logged today, so "kind" must be "done", with "focus":null and "est_minutes":null.';
    case "done_without_baseline":
      return 'Nothing logged today counts as the day\'s training yet, so "kind" cannot be "done". Use "train", "easy" or "rest".';
    case "coach_read_as_final":
    case "coach_read_malformed":
      return `Either return the final read now ("kind" one of ${dayReadFinalKinds(baseline?.kind).join(", ")}, with a "why"), or request a read in exactly the coach_read shape shown, with a tool from the list.`;
    case "missing_field":
      return `Your reply had no "why". Return the whole read again with "why" as one non-empty plain sentence the athlete reads, beside "kind" (one of ${dayReadFinalKinds(baseline?.kind).join(", ")}) and "headline". The sentence goes in "why", under no other key.`;
    case "bad_field":
    case "schema_mismatch":
    case "bad_shape":
      return `"kind" must be one of ${dayReadFinalKinds(baseline?.kind).join(", ")}; "why" must be one non-empty plain sentence; "est_minutes" a number or null.`;
    default:
      return null;
  }
}

/**
 * The checks the server will run on THIS day's reply, said up front so a compliant
 * answer is the easy path. Only the checks that can fire today are listed: the done
 * rule follows the baseline, the brake rule appears on an unsteered train day, and
 * each prose guard only when its own trigger is live (the same helpers the guards use).
 */
export function dayReadReplyChecks(
  baseline: { kind?: unknown; signals?: Record<string, any> } | null | undefined,
  opts: { override?: boolean } = {}
): string {
  const signals = baseline?.signals ?? {};
  const lines: string[] = [
    `- "headline" and "why": plain friend's words. No underscores or snake_case names; none of the words ${DAY_READ_GRAMMAR_WORDS.join(", ")}, "readiness signal" or "acute warning"; no number followed by %, /100, points or score; never "you must", "do not train" or "forbidden"; no HTML entities; never name a pregnancy, a diagnosis or an eating disorder.`,
    baseline?.kind === "done"
      ? '- "kind" is "done": real training is already logged today.'
      : '- "kind" is never "done" today: nothing logged yet counts as the day\'s training.',
  ];
  if (baseline?.kind === "train" && !opts.override) {
    const brakes = dayReadCitableBrakes(baseline as any);
    lines.push(
      brakes.length
        ? `- Reading this training day easy or rest needs "brake" set to one of: ${brakes.join(", ")}. Otherwise keep "kind":"train", "brake":null.`
        : '- This stays a training day ("kind":"train", "brake":null): nothing fresh is braking it.'
    );
  }
  const load = checkedCompletedLoad(signals, baseline?.kind);
  if (load) lines.push(`- Work already done today graded ${load}: never call it easy, light or gentle.`);
  if (feltStrongWithNoBrake(signals))
    lines.push("- Their latest rated session came back strong: never say recent work felt heavy, flat or sluggish.");
  if (signals.recovery_unread === "nothing_on_record" || signals.recovery_unread === "nothing_recent")
    lines.push(
      "- Nothing current on record reads their recovery: never say recovery looks fine or that they are recovered."
    );
  return `\n\nREPLY CHECKS (the server runs these on your JSON; a reply that fails one is thrown away):\n${lines.join("\n")}`;
}

// Did a thrown compute mean an agent was actually ASKED and failed (contract rejection,
// timeout, process failure)? Host congestion is not one — the CLI never started and the
// runner contract is defer-and-retry (src/agent-busy.ts) — and neither is an empty
// rotation (no agent enabled), which asked nobody. A cancelled run (the caller's own
// abort, e.g. the precompute deadline) is no verdict on the agent, and a rotation in
// which every provider sat out on a live availability hold (skipped before any spawn)
// asked nobody: the hold's own clock decides when that provider is asked again.
export function dayReadAgentAttemptFailed(error: unknown, signal?: AbortSignal | null): boolean {
  if (signal?.aborted) return false;
  if (isAgentBusyError(error)) return false;
  if ((error as any)?.name === "AbortError") return false;
  if (/(?:^|\s)cancell?ed$/i.test(String((error as any)?.message ?? "").trim())) return false;
  if (error instanceof AgentFallbackError) {
    if (!error.order.length) return false;
    // Only a provider skipped BEFORE any spawn sat out. One that ran and failed — junk,
    // a crash, or a quota error that only now created its hold — was really asked.
    if (error.tried.length && error.tried.every((entry) => entry.skipped_on_hold === true)) return false;
  }
  return true;
}

function agentIssueFor(error: unknown): "invalid_response" | "unreachable" {
  const message = String((error as any)?.message ?? error ?? "");
  return /outside the requested contract|no valid JSON/i.test(message) ? "invalid_response" : "unreachable";
}

// ---------- ONE WORDING PER MORNING PER IDENTITY ----------
// A morning produced three different Brief paragraphs from one set of facts: the
// 04:00 precompute wrote one before the night had synced, the sync's debounced
// refresh wrote a second, and the open's material-truth recheck overwrote that with
// floor prose and armed a third. Nothing anywhere kept the sentence the athlete had
// already read when the CALL had not changed.
//
// The pin: if the cached row is agent prose written for the SAME deterministic call
// (repo.dayReadProseIdentity — date, kind, rule_code, focus), keep its headline/why
// and refresh only `signals`, `input_fingerprint` and `computed_at`. No agent spawn.
// The agent is asked again only when the identity changes, on the athlete's explicit
// "new read" (which deletes the row first), or when the cached row is floor prose —
// that last case is the existing self-heal path and must stay open.
//
// Returns null when the cached row cannot carry the day's wording, in which case the
// caller runs the ordinary agentic compute.
export function pinnedDayReadProse(date: string, baseline: any, identity: string, cachedRow?: any): any | null {
  // A stale row is exactly what the pin exists for: an invalidation marks it rather
  // than deleting it so the same call can keep its sentence here.
  const row = cachedRow === undefined ? getCachedDayRead(date, { includeStale: true }) : cachedRow;
  if (!row || row.curated) return null;
  const { stale: _stale, ...cached } = row;
  // Floor prose is a transient outage artifact, not the day's wording: leave the
  // self-heal path (ensureDayReadRefresh) free to replace it with an agent sentence.
  if (cached.source !== "agent") return null;
  if (typeof cached.why !== "string" || !cached.why.trim()) return null;
  if (cached.override) return null; // a steered read is transient and never canonical
  if (cached.prose_identity !== identity) return null;
  // Same call, but the sentence must still not contradict the fresher signals it is
  // about to be re-stamped against (a completed hard session described as easy).
  if (dayReadProseConsistencyIssue(cached, baseline?.signals, null, (baseline as { focus?: unknown } | null | undefined)?.focus)) return null;
  // …nor may it outlive a fact readToday would have retired it for (work landed, the
  // load grade or the fuel bucket moved) — the re-warm usually beats the next open.
  if (dayReadFactsMoved(cached, baseline)) return null;
  const computedAt = decisionAt();
  return {
    ...cached,
    signals: baseline.signals,
    input_fingerprint: baseline.input_fingerprint,
    // PROSE stays pinned; PROVENANCE does not. `decision.evidence` is the dated
    // "here is what I was looking at" list the athlete can open under the read, and
    // re-stamping the row while keeping the morning's evidence produced a decision
    // claiming a fresh computed_at over readings that had since been superseded — a
    // row whose stamp and whose evidence described different moments. The wording is
    // what the pin exists to hold steady, and it is unaffected: `rule_code` is part of
    // the identity this pin already matched on, so the live evidence is the same list
    // of facts, freshly dated. Falls back to the cached list when the baseline carries
    // none, so a decision never loses provenance it already had.
    decision:
      cached.decision && typeof cached.decision === "object"
        ? {
            ...cached.decision,
            computed_at: computedAt,
            evidence: Array.isArray(baseline?.decision?.evidence)
              ? baseline.decision.evidence
              : cached.decision.evidence,
          }
        : baseline.decision,
    computed_at: computedAt,
  };
}

// Compute the agentic day-read with the deterministic floor as fallback. The
// canonical (no-override) read is persisted to the day_reads cache; escape-hatch
// overrides ("rough night" / "train anyway") are transient and never cached so
// they can't poison tomorrow's instant open. Always resolves to a real read.
export async function computeDayRead(
  opts: {
    date?: string;
    override?: string;
    agent?: string;
    priority?: AgentPriority;
    signal?: AbortSignal;
    /** This run already answers work that landed during an earlier one. */
    rerun?: boolean;
  } = {}
): Promise<any> {
  const { date, override, agent, priority, signal } = opts;
  const steered = !!override?.trim();
  const resolvedDate = date || localToday();
  // Read before the agent runs: a workout that lands meanwhile unseats this read's pick.
  const pickEvidence = dayPickEvidence(resolvedDate);
  const baseline = dayRead(date);
  const identity = dayReadProseIdentity(resolvedDate, baseline);
  let out: any;
  // The pin, above the agent call: a same-identity recompute re-stamps the wording
  // the athlete already read instead of paying for — and printing — a new sentence.
  const cached = override?.trim() ? null : getCachedDayRead(resolvedDate, { includeStale: true });
  const pinned = override?.trim() ? null : pinnedDayReadProse(resolvedDate, baseline, identity, cached);
  // The clamps still run over the pinned row (they are identity-preserving by
  // construction, and a safety floor must never be skipped because the wording is old).
  if (pinned) return finishDayRead(pinned, baseline, { override, date: resolvedDate, identity, pickEvidence });
  try {
    // Thread the SAME baseline the clamps, the persisted `signals` and the
    // `input_fingerprint` below are taken from, so the agent is never shown one
    // state while the server acts on another. (Inside a request the shared
    // signal-state memo already lines them up; the scheduler's warm runs outside
    // any request scope, where only explicit threading can.)
    // The call has changed (otherwise the pin above would have answered), so the day
    // gets a new sentence — but it is shown the one already on screen and asked to
    // change only what the change touches. A curated or steered row is not offered.
    const currentWording =
      cached && !cached.curated && !cached.override && typeof cached.why === "string" && cached.why.trim()
        ? { headline: cached.headline ?? null, why: cached.why }
        : null;
    const prompt =
      buildDayReadPrompt(undefined, { override, date, baseline, currentWording }) +
      dayReadReplyChecks(baseline, { override: steered });
    // Interactive (the Brief is on the morning-open path) → the short leash, which
    // the bounded-read loop treats as the TOTAL deadline across all query rounds, so
    // the timeout envelope is unchanged. An agent that just answers makes exactly one
    // call (same as before); depth-on-demand reads only run when it requests them.
    const {
      agent: chosen,
      result,
      tried,
    } = await runChosenWithCoachReads(agent, prompt, {
      op: "day_read",
      mode: "ordinary",
      timeoutMs: interactiveTimeoutForOp("day_read"),
      // The Brief the athlete just opened is a person waiting; the scheduler's warm is
      // not. Only the first takes the spawn cap's reserved interactive permit.
      priority,
      // The caller's deadline, honoured all the way down: an abort drops the run out
      // of the spawn queue or SIGKILLs the live subprocess, so a hung CLI stops
      // holding a permit and the next attempt is a real attempt, not a re-join.
      signal,
      acceptParsed: (parsed) =>
        isValidDayReadAgentResult(decodeDayReadAgentProse(parsed), baseline, undefined, { override: steered }),
      // A refused reply gets ONE repair from the same agent naming the broken check,
      // then the floor below — never the next CLI with the same prompt.
      contractRepairHint: (reason) => dayReadRepairHint(reason, baseline),
      onContractRejection: "stop",
      // Narrowed to the kinds this baseline admits (the validator's own rule), so a
      // "done" the server would refuse is never on offer under constrained decoding.
      schema: dayReadSchemaFor(baseline.kind),
    });
    // Decoded HERE, once, before both the predicate and the write — so what is
    // validated is exactly what is stored, and the athlete never reads an entity.
    const p = decodeDayReadAgentProse(result.parsed);
    if (isValidDayReadAgentResult(p, baseline, undefined, { override: steered })) {
      const computedAt = decisionAt();
      const conservative = baseline.kind === "train" && (p.kind === "easy" || p.kind === "rest");
      const brake = conservative && typeof p.brake === "string" && p.brake.trim() ? p.brake.trim() : null;
      out = {
        kind: p.kind,
        headline:
          typeof p.headline === "string" && p.headline.trim()
            ? p.headline.trim()
            : // The baseline's `signals` ride along so a headline written by the FLOOR
              // for an agent that supplied none still reads as the backed day the floor
              // resolved (see dayReadHeadline / push_bias). The agent's own kind still
              // gates it: a read it downgraded to easy takes the plain easy set.
              dayReadHeadline({ kind: p.kind, focus: p.focus ?? null, signals: baseline.signals }, resolvedDate),
        why: String(p.why).trim(),
        focus: p.focus == null ? null : String(p.focus).trim() || null,
        est_minutes: clampAgentEstMinutes(p.est_minutes, baseline.est_minutes, p.kind, baseline.kind),
        signals: baseline.signals,
        source: "agent",
        agent: chosen,
        tried,
        decision: {
          rule_code: conservative ? "agent_conservative_adjustment" : "agent_day_read",
          basis: "agent",
          baseline_kind: baseline.kind,
          // Only the conservative adjustment adds something the read's own `why`
          // does not already say. The ordinary case leaves the reason EMPTY rather
          // than narrating Cairn's internals at the athlete (the Brief renders a
          // reason only when there is a specific one).
          //
          // It rotates through the SAME registered vocabulary as every server-policy
          // clamp, via the same lookup. This was the one athlete-facing reason the
          // rotation missed — a single literal, and `conservative` is true only on
          // rest/easy days, which is exactly the shape the Brief renders — precisely
          // because it was hand-written here instead of read from the map.
          reason: conservative ? dayReadPolicyReason("agent_conservative_adjustment", resolvedDate) : "",
          // The fresh brake a quieter read named — kept so the clamp in finishDayRead
          // can re-check it against the signals a pinned sentence is re-stamped with.
          ...(brake ? { brake } : {}),
          evidence: Array.isArray(baseline.decision?.evidence) ? baseline.decision.evidence.slice(0, 5) : [],
          computed_at: computedAt,
        },
        input_fingerprint: baseline.input_fingerprint,
        computed_at: computedAt,
      };
      if (!steered) clearDayReadAgentFailure(resolvedDate);
    } else {
      // Agent unreachable / wrong shape → the deterministic floor (still a real read).
      // The self-heal leaves this date and call alone for the failure backoff.
      if (!steered) noteDayReadAgentFailure(resolvedDate, identity);
      out = {
        ...baseline,
        headline: dayReadHeadline(baseline, resolvedDate),
        source: "deterministic",
        agent: chosen,
        tried,
      };
    }
  } catch (e: any) {
    if (!steered && dayReadAgentAttemptFailed(e, signal)) noteDayReadAgentFailure(resolvedDate, identity);
    out = {
      ...baseline,
      headline: dayReadHeadline(baseline, resolvedDate),
      source: "deterministic",
      error: e?.message,
      agent_issue: agentIssueFor(e),
    };
  }
  // Work logged while the agent wrote: the sentence may name a day the log has moved past.
  const evidence = dayPickEvidence(resolvedDate);
  if (evidence !== pickEvidence) {
    const landed = dayRead(resolvedDate);
    const landedIdentity = dayReadProseIdentity(resolvedDate, landed);
    // Their own steer is answered again, once, on what is true now.
    if (landedIdentity !== identity && steered && !opts.rerun && !signal?.aborted)
      return computeDayRead({ ...opts, rerun: true });
    const kept = landedIdentity === identity;
    // The same call: the words stand on the new evidence. Another one: the plain read now,
    // and the agent's sentence for it behind (never the old day's words).
    const read = kept
      ? { ...out, signals: landed.signals, input_fingerprint: landed.input_fingerprint }
      : { ...landed, headline: dayReadHeadline(landed, resolvedDate), source: "deterministic" };
    const done = finishDayRead(read, landed, {
      override,
      date: resolvedDate,
      identity: landedIdentity,
      pickEvidence: evidence,
    });
    if (!kept && !steered) scheduleDayReadRefresh(resolvedDate);
    return done;
  }
  return finishDayRead(out, baseline, { override, date: resolvedDate, identity, pickEvidence });
}

// The shared tail of every computeDayRead branch — the agentic one, the deterministic
// fallbacks, and the pinned-prose short-circuit: server-policy clamps, the athlete's
// steer, the prose identity this wording answers, then the canonical persist.
function finishDayRead(read: any, baseline: any, opts: { override?: string; date: string; identity: string; pickEvidence?: string }): any {
  const { override, date: resolvedDate, identity } = opts;
  let out = enforceNamedBrakeForCaution(read, baseline, !!override?.trim(), resolvedDate);
  out = enforceDayReadSafetyPosture(out, baseline, !!override?.trim(), resolvedDate);
  out = enforceRecoveryWeekCadence(out, baseline, !!override?.trim(), resolvedDate);
  out = enforceRestReservation(out, baseline, !!override?.trim(), resolvedDate);
  out = enforceCompletionContract(out, baseline, resolvedDate);
  // The day-ahead `forward` line is NOT persisted here — it's attached fresh on every
  // /today-read response (it must reflect the current plan/balance, not a snapshot).
  // Record the athlete's steer on the read and ALWAYS persist it (the no-clobber
  // guard in saveDayRead protects a stored steer from a later canonical recompute).
  // Persisting the steer is what makes it survive a reload and reach the coach context.
  out.override = override && override.trim() ? override.trim() : null;
  // The deterministic call this wording answers. Stamped AFTER the clamps because
  // each of them returns a fresh object spread from the baseline, which would drop it.
  out.prose_identity = identity;
  try {
    saveDayRead(resolvedDate, out, { pickEvidence: opts.pickEvidence });
  } catch (err) { log.warn("[brief] could not cache the day read", { error: err }); }
  return out;
}

// ---------- one canonical recompute per date at a time ----------
// computeDayRead spawns a coaching CLI, so two of them for the same date is two
// agent calls for one answer. Nothing stopped that: a cold cache (the state every
// invalidation leaves behind) meant every concurrent open took the miss path and
// started its own, and the background re-warm armed by that same invalidation
// started a further one alongside them. All of them then wrote the same row.
//
// This is the single lane they share. In-process is enough — Cairn is one Node
// process — and the key carries the agent because naming a specific backend asks a
// different question than "whichever is up". Overrides deliberately do NOT come
// through here: an athlete steer ("rough night") is a different read, is never
// cached, and must not be answered with someone else's canonical one.
const canonicalDayReadRuns = new Map<string, Promise<any>>();

export function computeCanonicalDayRead(
  opts: { date?: string; agent?: string; force?: boolean; priority?: AgentPriority; signal?: AbortSignal } = {}
): Promise<any> {
  const key = `${opts.date || localToday()}|${opts.agent ?? ""}`;
  // `force` is the explicit athlete-driven refresh: it starts its own run rather
  // than joining one that may already be mid-flight, but it still PUBLISHES that run
  // so anything arriving behind it joins instead of adding a third.
  if (!opts.force) {
    const existing = canonicalDayReadRuns.get(key);
    if (existing) return existing;
  }
  // Priority is NOT part of the key: two runs for one answer is the thing this lane
  // exists to prevent, so an athlete arriving behind a warm joins it rather than
  // starting a second at a higher priority.
  // Nor is the signal: a deadline belongs to the caller that set it, and the lane
  // still holds ONE run per date. So a joiner arriving behind a bounded run shares
  // that bound — which is the honest outcome, since it has been waiting on the same
  // hung agent, and every joiner (readToday, the refresh loop) already degrades to
  // the deterministic floor on a rejection rather than failing the open.
  const drop = () => {
    if (canonicalDayReadRuns.get(key) === run) canonicalDayReadRuns.delete(key);
  };
  const run = computeDayRead({
    date: opts.date,
    agent: opts.agent,
    priority: opts.priority,
    signal: opts.signal,
  }).finally(drop);
  canonicalDayReadRuns.set(key, run);
  // Retire the lane the moment the deadline fires, not whenever the abandoned run
  // gets around to settling: the next attempt must start a NEW run, or the retry is
  // a re-join and the day never gets its read. Published first, so an abort that
  // already happened leaves nothing behind either.
  if (opts.signal) {
    if (opts.signal.aborted) drop();
    else opts.signal.addEventListener("abort", drop, { once: true });
  }
  return run;
}

// Test seam: the map self-clears when a run settles, so this only matters for a
// test that leaves one unsettled. Wired into test/_isolate's per-test DB wipe.
export function resetDayReadComputeCoalescing(): void {
  canonicalDayReadRuns.clear();
}

// Nightly / boot warm: compute & cache today's canonical read so the first open
// never waits on an agent. Never throws — a failed compute still caches the
// deterministic floor (instant), and the next material change re-derives it.
// Shares the canonical lane, so a warm that fires while an open is already
// computing the same date costs nothing extra.
export async function precomputeDayRead(date?: string, opts: { signal?: AbortSignal } = {}): Promise<void> {
  try {
    await computeCanonicalDayRead({ date: date || localToday(), signal: opts.signal });
  } catch (err) { log.debug("[brief] precompute did not land", { error: err }); }
}

// Has LAST NIGHT actually landed for this date? The watch syncs on its own clock
// (six-hourly), so at the small-hours precompute the night is routinely still on the
// device. Nothing downstream can tell "no sleep yet" from "slept badly" once the read
// has been written, which is how the first sentence of the day came to be written
// before the night it describes existed.
export function sleepRowExistsFor(date: string): boolean {
  try {
    return latestSleep(SENSOR_MAX_AGE_DAYS.sleep, date)?.date === date;
  } catch {
    return false;
  }
}

// Warm the DETERMINISTIC floor only — no agent, no prose written blind. Used by the
// small-hours precompute when the night has not synced yet: the row still makes the
// morning open instant, and because it is floor prose the open's self-heal path
// (ensureDayReadRefresh) asks the agent once the real evidence is in. Never throws.
export function precomputeDayReadFloor(date?: string): void {
  try {
    writeAgentlessDayRead(date);
  } catch (err) { log.warn("[brief] deterministic floor warm failed", { error: err }); }
}

// The day's read with no agent asked, clamped and persisted exactly as a computed
// read would be, and returned: the sentence already written for this call when the
// pin holds (an invalidation leaves it behind as a stale row, and a floor warm must
// not overwrite it — that is prose kept, not prose written blind), otherwise the
// deterministic floor. The floor warm above uses it, and so does the Brief's
// cache-miss open, which serves it at once while the re-warm asks the agent.
export function writeAgentlessDayRead(date?: string): any {
  const resolvedDate = date || localToday();
  const baseline = dayRead(resolvedDate);
  const identity = dayReadProseIdentity(resolvedDate, baseline);
  const read = pinnedDayReadProse(resolvedDate, baseline, identity) ?? {
    ...baseline,
    headline: dayReadHeadline(baseline, resolvedDate),
    source: "deterministic",
  };
  return finishDayRead(read, baseline, { date: resolvedDate, identity });
}
