// The asks waiting on a person, and the ones they already answered.
//
// One ask per lift: a bundle can take a newer dose for a lift it already asks about, or lose
// the one change a newer review disagrees with, and keep its place. What they said no to is
// not asked again for three weeks, and an ask they leave alone goes quiet instead of nagging.
import { db } from "../db.js";
import { calorieWay, type NutritionPremise, nutritionPremise } from "./nutrition-premise.js";
import { type AskedChange, askedChanges, askWords, bundleWords, sameAsk } from "./proposal-overlap.js";
import {
  premiseMateriallyChanged,
  proposalPremise,
  raisesWork,
  type ProposalPremise,
  stampProposalTruth,
} from "./proposal-premise.js";
import { daysBetweenISO, localDateISO, stampLocalDay } from "./shared.js";

export const DECLINE_HOLDS_DAYS = 21;
export const QUIET_AFTER_REPEATS = 3;
export const QUIET_AFTER_DAYS = 21;
/** The team repeating itself within one week is not the person ignoring it. */
export const QUIET_NOT_BEFORE_DAYS = 7;

const union = <T>(a: readonly T[], b: readonly T[]): T[] => [...new Set([...a, ...b])];

/** Rewrite what a stored draft asks. `asks` are its own remaining changes and any taken from `from`. */
export function rewriteBundle(
  proposalId: number,
  asks: readonly AskedChange[],
  opts: { words?: { summary: unknown; rationale: unknown }; from?: any } = {}
): { summary: string; rationale: string | null } | null {
  const row = db.prepare(`SELECT parsed_json FROM plan_proposals WHERE id = ?`).get(proposalId) as any;
  const parsed = row?.parsed_json ? JSON.parse(String(row.parsed_json)) : null;
  const own = proposalPremise(parsed);
  if (!own || !asks.length) return null;
  const other = opts.from ? proposalPremise(opts.from) : null;
  const items = asks.map((ask) => ask.item);
  const facts = items.some(raisesWork)
    ? [...own.facts, ...(other?.facts ?? []).filter((fact) => !own.facts.some((had) => had.name === fact.name))]
    : [];
  const premise: ProposalPremise = {
    ...own,
    items,
    lifts: [...new Set(items.flatMap((item) => [item.exercise, ...(item.to ? [item.to] : [])]))],
    facts,
    days: { ...own.days, ...(other?.days ?? {}) },
    known: other
      ? { pain: union(own.known.pain, other.known.pain), illness: union(own.known.illness, other.known.illness) }
      : own.known,
  };
  const words = opts.words
    ? {
        summary: String(opts.words.summary ?? ""),
        rationale: opts.words.rationale ? String(opts.words.rationale) : null,
      }
    : bundleWords(asks);
  parsed.changes = asks.map((ask) => ask.change);
  parsed.summary = words.summary;
  parsed.rationale = words.rationale;
  // Its notes and provenance spoke for the bundle as it was first written.
  delete parsed.notes;
  delete parsed.rationale_provenance;
  if (opts.from?.as_of_date) parsed.as_of_date = opts.from.as_of_date;
  parsed.proposal_truth.premise = premise;
  // Said by the server now, so nothing written about the first bundle is quoted beside it.
  if (opts.words) delete parsed.proposal_truth.recomposed;
  else parsed.proposal_truth.recomposed = true;
  db.prepare(`UPDATE plan_proposals SET parsed_json = ? WHERE id = ?`).run(JSON.stringify(parsed), proposalId);
  return words;
}

// ---------- how long it has been asked ----------

export interface AskAge {
  /** The day this was first asked, through every redraft of it. */
  since: string;
  repeats: number;
}

export function askAge(proposal: any): AskAge {
  const truth = proposal?.parsed?.proposal_truth ?? {};
  return {
    since: String(truth.asked_since ?? (stampLocalDay(proposal?.created_at) || localDateISO())),
    repeats: Number(truth.repeats) || 0,
  };
}

/** Left alone long enough that asking louder is only nagging. */
export function askHasGoneUnanswered(proposal: any, today = localDateISO()): boolean {
  const { since, repeats } = askAge(proposal);
  const days = daysBetweenISO(today, since) ?? 0;
  return days >= (repeats >= QUIET_AFTER_REPEATS ? QUIET_NOT_BEFORE_DAYS : QUIET_AFTER_DAYS);
}

/** Stamped once by the autonomy layer, which knows the floors that never go quiet. */
export const askIsQuiet = (parsed: any): boolean => !!parsed?.proposal_truth?.quiet_since;

export function stampAskAge(proposalId: number, age: AskAge): void {
  stampProposalTruth(proposalId, { asked_since: age.since, repeats: age.repeats });
}

// ---------- what they already answered, or left ----------

export interface EndedAsk {
  proposal_id: number;
  ask: AskedChange;
  premise: ProposalPremise;
  ended: "declined" | "unanswered";
  on: string;
  age: AskAge;
}

const json = (text: unknown): any => {
  try {
    return JSON.parse(String(text ?? "null"));
  } catch {
    return null;
  }
};

const ENDED_SQL = `(
              d.status = 'reverted'
           OR (d.status = 'canceled' AND json_extract(d.context_json, '$.held_by_user') = 1)
           OR (d.status = 'rejected' AND json_extract(d.action_json, '$.proposal_status') = 'discarded')
           OR (d.status = 'superseded' AND json_extract(d.context_json, '$.thaw_receipt') = 1
               AND json_extract(d.action_json, '$.outcome') IN ('superseded_stale_proposal', 'superseded_week_passed')))`;

/**
 * Single changes that ended in the last three weeks without a yes: set aside, held before they
 * landed, or undone by the person ("declined"), or aged out with no answer. Newest first.
 */
export function endedAsks(today = localDateISO()): EndedAsk[] {
  const rows = db
    .prepare(
      `SELECT p.id, p.parsed_json, p.created_at AS drafted_at, d.status, d.created_at, d.reverted_at, d.context_json
         FROM brain_decisions d
         JOIN plan_proposals p ON d.source_ref_type = 'plan_proposal' AND d.source_ref_key = CAST(p.id AS TEXT)
        WHERE d.domain = 'training' AND ${ENDED_SQL}
        ORDER BY d.id DESC LIMIT 60`
    )
    .all() as any[];
  const out: EndedAsk[] = [];
  const seen = new Set<number>();
  for (const row of rows) {
    if (seen.has(Number(row.id))) continue;
    const on = json(row.context_json)?.held_by_user_on ?? stampLocalDay(row.reverted_at ?? row.created_at);
    const ago = on ? daysBetweenISO(today, String(on)) : null;
    if (ago == null || ago >= DECLINE_HOLDS_DAYS) continue;
    const parsed = json(row.parsed_json);
    const premise = proposalPremise(parsed);
    const asks = askedChanges(parsed);
    if (!premise || !asks) continue;
    seen.add(Number(row.id));
    for (const ask of asks)
      out.push({
        proposal_id: Number(row.id),
        ask,
        premise,
        ended: row.status === "superseded" ? "unanswered" : "declined",
        on: String(on),
        age: askAge({ parsed, created_at: row.drafted_at }),
      });
  }
  return out;
}

/** The newest ended ask that says what this one says and whose reasons are still the same. */
export function endedAskLike(ask: AskedChange, ended: readonly EndedAsk[], today = localDateISO()): EndedAsk | null {
  const last = ended.find((entry) => sameAsk(entry.ask, ask));
  return last && !premiseMateriallyChanged(last.premise, last.ask.index, today) ? last : null;
}

/**
 * The newest ended calorie ask that went this way from this number, for the same goal: a no holds
 * for as long as a lift's does. Applying one points its decision at the target it wrote, so the
 * draft is found through the action.
 */
export function endedCalorieAsk(
  mine: NutritionPremise,
  today = localDateISO()
): { proposal_id: number; ended: "declined" | "unanswered"; age: AskAge } | null {
  const rows = db
    .prepare(
      `SELECT p.id, p.parsed_json, p.created_at AS drafted_at, d.status, d.created_at, d.reverted_at, d.context_json
         FROM brain_decisions d
         JOIN plan_proposals p ON CAST(p.id AS TEXT) = COALESCE(
              CAST(json_extract(d.action_json, '$.plan_proposal_id') AS TEXT),
              CASE WHEN d.source_ref_type = 'plan_proposal' THEN d.source_ref_key END)
        WHERE d.kind = 'nutrition_target' AND ${ENDED_SQL}
        ORDER BY d.id DESC LIMIT 20`
    )
    .all() as any[];
  for (const row of rows) {
    const on = json(row.context_json)?.held_by_user_on ?? stampLocalDay(row.reverted_at ?? row.created_at);
    const ago = on ? daysBetweenISO(today, String(on)) : null;
    if (ago == null || ago >= DECLINE_HOLDS_DAYS) continue;
    const parsed = json(row.parsed_json);
    const premise = nutritionPremise(parsed);
    if (!premise || premise.why === "protect" || calorieWay(premise) !== calorieWay(mine)) continue;
    if (premise.from.kcal !== mine.from.kcal || premise.goal !== mine.goal || premise.cut !== mine.cut) continue;
    return {
      proposal_id: Number(row.id),
      ended: row.status === "superseded" ? "unanswered" : "declined",
      age: askAge({ parsed, created_at: row.drafted_at }),
    };
  }
  return null;
}

// ---------- what the team is shown ----------

export interface StandingAsksForPrompt {
  waiting?: Array<{ id: number; since: string; asks: string[]; answer: "waiting" | "lands_soon" }>;
  declined?: Array<{ on: string; ask: string }>;
}

const SHOWN = 6;

/** The open and recently declined training asks, in one line each. Null when there are none. */
export function standingAsksForPrompt(today = localDateISO()): StandingAsksForPrompt | null {
  const rows = db
    .prepare(
      `SELECT p.id, p.parsed_json, p.created_at, MAX(d.status = 'review') AS waits
         FROM plan_proposals p
         JOIN brain_decisions d ON d.source_ref_type = 'plan_proposal' AND d.source_ref_key = CAST(p.id AS TEXT)
        WHERE p.status = 'draft' AND d.domain = 'training' AND d.status IN ('review', 'announced', 'pending')
        GROUP BY p.id ORDER BY p.id DESC LIMIT ${SHOWN}`
    )
    .all() as any[];
  const waiting = rows.flatMap((row) => {
    const parsed = json(row.parsed_json);
    const asks = askedChanges(parsed);
    if (!asks) return [];
    return [
      {
        id: Number(row.id),
        since: askAge({ parsed, created_at: row.created_at }).since,
        asks: asks.slice(0, SHOWN).map(askWords),
        answer: Number(row.waits) ? ("waiting" as const) : ("lands_soon" as const),
      },
    ];
  });
  const declined = endedAsks(today)
    .filter((entry) => entry.ended === "declined")
    .slice(0, SHOWN)
    .map((entry) => ({ on: entry.on, ask: askWords(entry.ask) }));
  if (!waiting.length && !declined.length) return null;
  return { ...(waiting.length ? { waiting } : {}), ...(declined.length ? { declined } : {}) };
}
