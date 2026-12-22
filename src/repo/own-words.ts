// The person's own sentences about their body, and nothing anyone else wrote: what they put
// about themselves, their movement considerations, the injuries and life events they told
// Cairn about, and the facts they stated. Never an agent's prose, a relative's history, a
// lab report or what a document pass remembered. Read through age-work.ts, whose matching
// does the rest (negation, worry, other people).
import { db } from "../db.js";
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

export function ownStatements(date: string = localDateISO()): string[] {
  const out: unknown[] = [];
  const profile = getProfile() as any;
  out.push(ownAboutMe(profile?.about_me), profile?.notes);
  for (const item of movementConsiderationsRead()?.items ?? []) out.push(item.label, item.detail);
  for (const event of listContextEvents({}) as any[]) {
    if (!EVENT_KINDS.has(String(event?.kind)) || event?.archived) continue;
    if (String(event.start_date ?? "").slice(0, 10) > date) continue;
    out.push(inFirstPerson(String(event.title ?? "")), inFirstPerson(String(event.detail ?? "")));
  }
  const facts = db
    .prepare(
      `SELECT content FROM memory WHERE superseded_by IS NULL AND source IN (${STATED_SOURCES.map(() => "?").join(",")})`
    )
    .all(...STATED_SOURCES) as Array<{ content: string | null }>;
  for (const fact of facts) out.push(inFirstPerson(String(fact.content ?? "")));
  return out.map((s) => String(s ?? "").trim()).filter(Boolean);
}
