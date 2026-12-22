// WHERE THE TEAM STANDS, for a person who asks it something.
//
// The team works between visits: conferences file each seat's opinion, changes land with
// what they expect, questions stay open. All of it was stored and none of it could be
// quoted in chat, so "what does the team think about my knee?" got one voice making up a
// view. This is the one read behind both answers: the whole standing (the coach read tool
// `read_team_standing`) and the few facts that always ride in chat (`team_standing`), so
// the coach knows there is something to look up, and knows when there is not.
//
// It only repeats what is on file. A seat that never spoke is listed as never having
// spoken; nothing here derives a view for it.
import { db } from "../db.js";
import { SPECIALIST_DOMAINS, type SpecialistDomain } from "../brain/specialist-contract.js";
import { listInsightThreads, type InsightThread } from "./brain/insight-threads.js";
import { seatOpinions } from "./brain/seat-opinions.js";
import { clipText, localDateISO, localDayOfStamp } from "./shared.js";
import { SPECIALIST_SEAT, teamSeatRole } from "./team-seats.js";
import { teamWeekRead } from "./team-week.js";

/** What each conference seat covers, so an unasked one can be named in the athlete's words. */
const SEAT_COVERS: Readonly<Record<SpecialistDomain, string>> = {
  training: "lifting",
  endurance: "running and endurance",
  nutrition: "food and the weight goal",
  health: "labs and health findings",
  recovery: "sleep, recovery and soreness",
  lifestyle: "travel, stress and daily life",
};

const words = (value: unknown, max: number) =>
  clipText(value, max, { wordBoundary: true, sentenceBoundary: true, collapseWhitespace: true });

function openQuestion(thread: InsightThread) {
  return {
    noticed: thread.noticed,
    since: thread.opened_on,
    would_settle_it: thread.check,
    last_look: thread.follow_ups.at(-1) ?? null,
    answer: thread.verdict ? (thread.verdict.verdict === "aligned" ? "held" : "did not hold") : null,
  };
}

/** The full standing. Bounded by construction: six seats, five threads, three insights. */
export function teamStanding(asOf: string = localDateISO()): Record<string, unknown> {
  const { last, opinions } = seatOpinions();
  const week = teamWeekRead({ asOf, drainBacklog: false });
  const spoken = new Set(opinions.map((opinion) => opinion.domain));
  const insights = db
    .prepare(
      `SELECT id, text, rationale, status, feedback, created_at FROM insights
        WHERE kind <> 'weekly_read' ORDER BY id DESC LIMIT 3`
    )
    .all() as Array<Record<string, unknown>>;
  const threads = listInsightThreads({ limit: 30 });
  return {
    as_of: asOf,
    this_week: {
      changes: week.did.flatMap((group) =>
        group.changes.map((change) => ({ on: change.when, by: change.specialist, what: change.text }))
      ),
      held_or_waiting: week.flagged.map((flag) => ({ on: flag.when, what: flag.text })),
      watching: week.watching.map((item) => ({ what: item.text, through: item.through })),
      landed: week.landed.map((item) => ({ on: item.when, what: item.text })),
      cut: week.cut?.text ?? null,
    },
    last_review: last
      ? {
          on: last.date,
          asked: last.question,
          conclusion: last.summary,
          gave_nothing: last.unavailable,
        }
      : null,
    opinions: opinions.map((opinion) => ({
      seat: teamSeatRole(SPECIALIST_SEAT[opinion.domain]),
      covers: SEAT_COVERS[opinion.domain],
      on: opinion.date,
      recommendation: words(opinion.recommendation, 900),
      why: words(opinion.rationale, 900),
      risks: opinion.risks.slice(0, 5).map((item) => words(item, 260)),
      avoid: opinion.contraindications.slice(0, 5).map((item) => words(item, 260)),
      unsure_about: opinion.uncertainties.slice(0, 5).map((item) => words(item, 260)),
      on_its_last_opinion: opinion.on_prior ?? null,
    })),
    no_opinion_on_file: SPECIALIST_DOMAINS.filter((domain) => !spoken.has(domain)).map((domain) => SEAT_COVERS[domain]),
    insights: insights.map((row) => {
      const thread = threads.find((candidate) => candidate.insight_id === Number(row.id));
      return {
        on: localDayOfStamp(row.created_at),
        text: row.text,
        status: row.feedback === "down" ? "waved off" : row.status,
        still_open: thread ? thread.state === "open" : false,
        outcome: thread?.closed_reason ?? null,
      };
    }),
    open_questions: threads.filter((thread) => thread.state === "open").map(openQuestion),
  };
}

/**
 * The part chat always carries: when the team last met, who has an opinion on file and
 * from when, and the questions it is holding. Enough to know that an answer exists (or
 * that none does); the words themselves are the read's.
 */
export function teamStandingCore(): Record<string, unknown> {
  const { last, opinions } = seatOpinions();
  return {
    last_review: last ? { on: last.date, asked: words(last.question, 90) } : null,
    opinions_on_file: Object.fromEntries(opinions.map((opinion) => [opinion.domain, opinion.date])),
    open_questions: listInsightThreads({ state: "open", limit: 3 }).map((thread) => words(thread.noticed, 90)),
  };
}
