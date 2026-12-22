// Lays the optional balance and bone block (src/repo/age-work-today.ts) beside a session
// payload that is already built. It adds one key or nothing: the composed items, their order
// and every stored row are what they were.
import type { OptionalBalanceWork } from "../../contracts/brief-asks.js";
import { getActiveDailySession } from "../../repo/adaptive-session.js";
import { balanceWorkBeside } from "../../repo/age-work-today.js";
import { getPlanDay } from "../../repo/plan.js";
import { type SessionPrimer, sessionPrimer } from "../../repo/session-primer.js";
import { localDateISO } from "../../repo/shared.js";

function liftsOf(items: unknown): string[] {
  return (Array.isArray(items) ? items : [])
    .filter((item) => item && String(item.kind ?? "strength") !== "cardio")
    .map((item) => String(item.exercise ?? "").trim())
    .filter(Boolean);
}

function beside(lifts: readonly string[], date: unknown): OptionalBalanceWork | null {
  try {
    return balanceWorkBeside(lifts, String(date || localDateISO()).slice(0, 10));
  } catch {
    return null;
  }
}

/** A daily-session composition (null stays null). */
export function withBalanceWork<T>(session: T, date?: string): T {
  if (!session || typeof session !== "object") return session;
  const support = beside(liftsOf((session as any).items), date ?? (session as any).date);
  return support ? { ...session, balance_work: support } : session;
}

/** The pre-session primer with the block beside the accepted card, else beside the plan day it opens. */
export function primerRead(date?: string, opts: { dayNumber?: number | null } = {}): SessionPrimer | null {
  const primer = sessionPrimer(date, opts);
  const on = String(date || localDateISO()).slice(0, 10);
  const accepted = getActiveDailySession(on) as any;
  const day = primer?.day_number ?? opts.dayNumber ?? null;
  const lifts = liftsOf(accepted ? accepted.items : day == null ? [] : (getPlanDay(day) as any)?.items);
  const support = beside(lifts, on);
  if (!support) return primer;
  return { ...(primer ?? quietPrimer(on, day)), balance_work: support };
}

// Nothing else to say before the session: the block still has a place to stand.
const quietPrimer = (date: string, day_number: number | null): SessionPrimer => ({
  date,
  day_number,
  focus: null,
  why_today: "",
  changed: [],
  watch: [],
  fresh: [],
  approach: null,
  decision_fingerprint: null,
  decision_policy_version: null,
  decision_kind: null,
  decision_kind_label: null,
  decision_bounds: [],
  provenance_label: null,
});
