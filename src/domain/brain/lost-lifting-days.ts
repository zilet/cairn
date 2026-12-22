// A REBUILT WEEK NEVER QUIETLY LOSES A LIFTING DAY. Someone asks for squats on Monday and
// a drafted week comes back with four sessions instead of five: whatever else is good about
// it, fewer lifting days is a change of its own, so it waits for their yes unless their own
// words asked for it (applyProposalWithAutonomy, waitsForTheirYes).
import { getPlan } from "../../repo/plan.js";
import { getStrengthSchedule } from "../../repo/profile.js";
import { athleteAskedForLess } from "../../repo/volume-floor.js";
import { RECOVERY_WEEK_INSTRUCTION_PREFIX } from "../../repo/recovery-week-ledger.js";
import { requestFromInstruction } from "./structure-request.js";

const COUNT_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven"];
const DAYS_ASKED = new RegExp(
  String.raw`\b(\d|${COUNT_WORDS.slice(1).join("|")})\s*(?:x|times|(?:-?\s*(?:lifting|strength|training|gym|workout)\s*)?-?\s*(?:days?|sessions?|workouts?))\b`,
  "gi"
);
const ONE_LESS =
  /\b(?:drop|lose|remove|cut|skip|take\s+(?:out|off|away))\b[^.!?]{0,25}\b(?:day|session|workout|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\b|\bone\s+(?:less|fewer)\b|\bno\s+more\s+(?:lifting|training)\s+on\b/i;

function lifts(days: unknown): number {
  return (Array.isArray(days) ? days : []).filter((day: any) =>
    (Array.isArray(day?.items) ? day.items : []).some((item: any) => item?.exercise && item.kind !== "cardio")
  ).length;
}

function askedForFewer(words: string, days: number): boolean {
  if (athleteAskedForLess(words) || ONE_LESS.test(words)) return true;
  return [...words.matchAll(DAYS_ASKED)].some(([, said]) => {
    const n = /\d/.test(said) ? Number(said) : COUNT_WORDS.indexOf(said.toLowerCase());
    return n > 0 && n <= days;
  });
}

/** What a drafted week would take away without being asked; null when it keeps every lifting day. */
export function lostLiftingDays(proposal: any, askedIn?: string | null): { from: number; to: number } | null {
  const drafted = proposal?.parsed?.days;
  if (!Array.isArray(drafted) || String(proposal?.instruction ?? "").startsWith(RECOVERY_WEEK_INSTRUCTION_PREFIX)) return null;
  const from = lifts(getPlan());
  const to = lifts(drafted);
  if (!to || to >= from) return null;
  // They named their lifting weekdays and every one still has a session.
  const stated = getStrengthSchedule()?.days.length ?? 0;
  if (stated && to >= stated) return null;
  const words = [askedIn, requestFromInstruction(proposal?.instruction)].filter(Boolean).join(". ");
  return askedForFewer(words, to) ? null : { from, to };
}

export const lostLiftingDaysReason = (lost: { from: number; to: number }): string =>
  `This week has ${COUNT_WORDS[lost.to] ?? lost.to} lifting ${lost.to === 1 ? "session" : "sessions"} where you have ${COUNT_WORDS[lost.from] ?? lost.from} now, so it waits for your yes.`;
