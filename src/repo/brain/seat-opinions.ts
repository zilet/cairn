// WHAT EACH SEAT LAST SAID. A case conference files every specialist's opinion on the
// decision it recorded (`specialist.opinions`), and that is the only place an opinion
// lives for good: the job row that carried it is pruned. One reader, so the next
// conference, the coach's read tool and the chat core all quote the same words and dates.
import { db } from "../../db.js";
import {
  isSpecialistOpinion,
  normalizeSpecialistOpinion,
  type SpecialistOpinion,
} from "../../brain/specialist-contract.js";
import { localDayOfStamp } from "../shared.js";
import { getBrainDecision } from "../brain-decisions.js";
import { copyDeep, requestMemo } from "../request-memo.js";

export type SeatOpinion = SpecialistOpinion & {
  /** The local day this opinion was formed (a carried-forward one keeps its own). */
  date: string;
  decision_id: number;
};

export interface LastConference {
  decision_id: number;
  date: string;
  question: string | null;
  summary: string;
  status: string;
  /** Seats asked in that conference that gave nothing. */
  unavailable: string[];
}

// Conferences are weekly; a dozen covers a seat that has been unavailable for months.
const LOOKBACK_CONFERENCES = 12;

/** The newest conference on record and each seat's newest opinion, whichever one it came from. */
export function seatOpinions(): { last: LastConference | null; opinions: SeatOpinion[] } {
  return requestMemo("seat_opinions", seatOpinionsRead, copyDeep);
}

function seatOpinionsRead(): { last: LastConference | null; opinions: SeatOpinion[] } {
  const rows = db
    .prepare(
      `SELECT id FROM brain_decisions
        WHERE source = 'case_conference' AND specialist_json LIKE '%"opinions"%'
        ORDER BY id DESC LIMIT ?`
    )
    .all(LOOKBACK_CONFERENCES) as Array<{ id: number }>;
  let last: LastConference | null = null;
  const bySeat = new Map<string, SeatOpinion>();
  for (const { id } of rows) {
    const decision = getBrainDecision(Number(id));
    const specialist = decision?.specialist as { opinions?: unknown; opinion_dates?: Record<string, unknown> } | null;
    if (!decision || !Array.isArray(specialist?.opinions)) continue;
    const day = localDayOfStamp(String(decision.created_at ?? "")) ?? "";
    const context = (decision.context ?? {}) as { question?: unknown; unavailable?: unknown };
    last ??= {
      decision_id: Number(decision.id),
      date: day,
      question: typeof context.question === "string" ? context.question : null,
      summary: decision.summary,
      status: decision.status,
      unavailable: Array.isArray(context.unavailable) ? context.unavailable.map(String) : [],
    };
    for (const raw of specialist.opinions) {
      const opinion = isSpecialistOpinion(raw) ? normalizeSpecialistOpinion(raw) : null;
      if (!opinion || bySeat.has(opinion.domain)) continue;
      const formed = String(specialist.opinion_dates?.[opinion.domain] ?? "");
      bySeat.set(opinion.domain, {
        ...opinion,
        date: /^\d{4}-\d{2}-\d{2}$/.test(formed) ? formed : day,
        decision_id: Number(decision.id),
      });
    }
  }
  return { last, opinions: [...bySeat.values()] };
}
