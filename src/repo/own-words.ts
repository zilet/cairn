// The person's own sentences about their body, and nothing anyone else wrote: what they put
// about themselves, their movement considerations, the injuries and life events they told
// Cairn about, and the facts they stated. Never an agent's prose, a relative's history, a
// lab report or what a document pass remembered. Read through age-work.ts, whose matching
// does the rest (negation, worry, other people). A sentence carries the day it was said, or
// the day its event began, when that is known.
import { db } from "../db.js";
import type { Statement } from "./age-work.js";
import { ownAboutMe } from "./about-me-voice.js";
import { listContextEvents } from "./health.js";
import { movementConsiderationsRead } from "./movement-considerations.js";
import { getProfile } from "./profile.js";
import { localDateISO } from "./shared.js";

/** memory.source values that hold what the person said, not what was worked out about them. */
const STATED_SOURCES = ["user", "chat", "onboard"];
const EVENT_KINDS = new Set(["injury", "life_event"]);

// Chat notes them in the third person: "Athlete has osteoporosis" is the person speaking.
const inFirstPerson = (text: string): string =>
  text.replace(/\b(?:the\s+)?(?:athlete|user)'s\b/gi, "my").replace(/\b(?:the\s+)?(?:athlete|user)\b/gi, "I");

export function ownStatements(date: string = localDateISO()): Statement[] {
  const out: Statement[] = [];
  const say = (text: unknown, on: unknown = null): void => {
    const words = String(text ?? "").trim();
    if (words) out.push({ text: words, on: on ? String(on).slice(0, 10) : null });
  };
  const profile = getProfile() as any;
  say(ownAboutMe(profile?.about_me));
  say(profile?.notes);
  for (const item of movementConsiderationsRead()?.items ?? []) {
    say(item.label);
    say(item.detail);
  }
  for (const event of listContextEvents({}) as any[]) {
    if (!EVENT_KINDS.has(String(event?.kind)) || event?.archived) continue;
    if (String(event.start_date ?? "").slice(0, 10) > date) continue;
    for (const text of [event.title, event.detail]) say(inFirstPerson(String(text ?? "")), event.start_date);
  }
  const facts = db
    .prepare(
      `SELECT content, COALESCE(updated_at, created_at) AS said_on FROM memory WHERE superseded_by IS NULL AND source IN (${STATED_SOURCES.map(() => "?").join(",")})`
    )
    .all(...STATED_SOURCES) as Array<{ content: string | null; said_on: string | null }>;
  for (const fact of facts) say(inFirstPerson(String(fact.content ?? "")), fact.said_on);
  return out;
}
