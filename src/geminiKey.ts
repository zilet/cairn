import { resetArtCircuit } from "./artCircuit.js";
import { getAppState, setAppState } from "./repo/app-state.js";

// The picture (Gemini) key's verdict: whether Google takes the key in use. The
// verdict lives in app_state and holds NO key material, only the answer and which
// source (saved here / the server's env) it was about.
//
// Depends only on app_state and the art circuit, so src/repo/settings.ts and
// src/art.ts can both use it without an import cycle.

export const GEMINI_KEY_STATE_KEY = "gemini_key_state";
export const GEMINI_KEY_CHECK_TIMEOUT_MS = 10_000;
/** Listing one model is the cheapest call that needs a valid key. */
export const GEMINI_KEY_CHECK_URL = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1";

export type GeminiKeyVerdict = "works" | "invalid" | "unchecked";
export type GeminiKeySource = "settings" | "env" | "none";

export function readGeminiKeyVerdict(source: GeminiKeySource): GeminiKeyVerdict {
  try {
    const stored = JSON.parse(getAppState(GEMINI_KEY_STATE_KEY) || "{}");
    if (stored?.source === source && (stored.state === "works" || stored.state === "invalid")) return stored.state;
  } catch {
    /* an unreadable row is simply "not checked" */
  }
  return "unchecked";
}

/** Writes only on change, so a healthy picture run costs no write per image. */
export function writeGeminiKeyVerdict(state: GeminiKeyVerdict, source: GeminiKeySource): void {
  const next = JSON.stringify(state === "unchecked" ? {} : { state, source });
  if (getAppState(GEMINI_KEY_STATE_KEY) !== next) setAppState(GEMINI_KEY_STATE_KEY, next);
}

/** Google's standard error envelope names a bad key in `details[].reason`. */
export function isInvalidGeminiKeyBody(rawBody: string): boolean {
  try {
    const details = JSON.parse(rawBody)?.error?.details;
    return Array.isArray(details) && details.some((detail) => detail?.reason === "API_KEY_INVALID");
  } catch {
    return false;
  }
}

/** A key travels in an HTTP header: printable ASCII, no spaces. */
export function isPlausibleGeminiKey(key: string): boolean {
  return /^[\x21-\x7e]{1,512}$/.test(key);
}

/**
 * Ask Google about a candidate key. The key goes in a header, never the URL, and
 * no error from here is logged or rethrown, so it cannot ride out in a message.
 */
export async function checkGeminiKey(key: string): Promise<"valid" | "invalid" | "unverified"> {
  try {
    const res = await fetch(GEMINI_KEY_CHECK_URL, {
      headers: { "x-goog-api-key": key },
      redirect: "error",
      signal: AbortSignal.timeout(GEMINI_KEY_CHECK_TIMEOUT_MS),
    });
    if (res.ok) {
      await res.body?.cancel();
      return "valid";
    }
    return isInvalidGeminiKeyBody(await res.text()) ? "invalid" : "unverified";
  } catch {
    return "unverified";
  }
}

const listeners = new Set<() => void>();

/** src/art.ts registers here to forget the attempts the old key failed. */
export function onGeminiKeyChanged(listener: () => void): void {
  listeners.add(listener);
}

/**
 * A different key is in play: the old verdict says nothing about it, and neither
 * do the failures it caused. Nothing is queued here, so pictures resume as they
 * are asked for, one at a time through the existing art queue.
 */
export function geminiKeyChanged(): void {
  writeGeminiKeyVerdict("unchecked", "none");
  resetArtCircuit();
  for (const listener of listeners) listener();
}
