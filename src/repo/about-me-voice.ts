// Whose words `profile.about_me` holds. The person writes it, and a nightly agent may
// rewrite it from memory, family and check-ins (coachOps/memory.ts). Anything that must rest
// on the person's OWN words reads `ownAboutMe`, never the column: their last text stands in
// for an agent's rewrite of it.
import { getAppState, setAppState } from "./app-state.js";

const KEY = "about_me_voice";
/** The nightly pass that has always been able to rewrite the text. */
const GROWTH_STAMP = "memory_maint_last_date";

interface Voice {
  /** The text an agent wrote, when that is what the column holds. */
  agent: string | null;
  /** The last text the person wrote. */
  own: string | null;
}

function voice(): Voice | null {
  try {
    const parsed = JSON.parse(getAppState(KEY) ?? "null");
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** Called by the profile writer whenever the text changes hands. */
export function noteAboutMeWritten(next: string | null, before: string | null, by: "person" | "agent"): void {
  if ((next ?? "").trim() === (before ?? "").trim()) return;
  const own = by === "person" ? next : ownAboutMe(before);
  setAppState(KEY, JSON.stringify({ agent: by === "agent" ? next : null, own } satisfies Voice));
}

/**
 * The person's own words, given what the column holds. An install that kept no record and
 * has run the nightly rewrite cannot say whose they are, so it answers with nothing.
 */
export function ownAboutMe(current: unknown): string | null {
  const text = String(current ?? "").trim();
  if (!text) return null;
  const known = voice();
  if (known) return known.agent != null && known.agent.trim() === text ? known.own : text;
  return getAppState(GROWTH_STAMP) ? null : text;
}
