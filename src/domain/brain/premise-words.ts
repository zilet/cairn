// Why a draft was set aside when its own premise stopped holding, in plain words. One set per
// reason, rotated by date and draft, so the changes feed never prints one literal for weeks.
import { pickDayVariant } from "../../repo/brain/day-read-rules.js";
import type { PremiseChange } from "../../repo/proposal-premise.js";

/** The receipt's machine outcome per premise change; the feed words it from this. */
export const PREMISE_OUTCOME: Record<PremiseChange, string> = {
  item: "superseded_week_changed",
  fulfilled: "superseded_fulfilled",
  missed: "superseded_missed_session",
  set_bound: "superseded_set_bound",
  fact: "superseded_week_changed",
  person_edit: "superseded_person_edit",
  pain: "superseded_new_pain",
  illness: "superseded_illness",
};

export const PREMISE_SET_ASIDE: Record<string, readonly string[]> = {
  superseded_week_changed: [
    "the week changed.",
    "the week changed under it.",
    "your week has moved on since it was written.",
    "the week it was written for looks different now.",
  ],
  superseded_fulfilled: [
    "your plan already does what it asked.",
    "your plan got there on its own.",
    "there is nothing left to change; your plan is already there.",
  ],
  superseded_missed_session: [
    "your last session there came in under the plan.",
    "the last time you trained it, the reps were not there yet.",
    "the last session said to stay where you are for now.",
  ],
  superseded_set_bound: [
    "more sets would go past what you usually do.",
    "your usual number of sets is enough for now.",
    "it asked for more sets than your training has built up to.",
  ],
  superseded_person_edit: [
    "you changed your plan yourself since.",
    "you have edited your plan since, and your version stands.",
    "your own edit came after it, so yours stays.",
  ],
  superseded_new_pain: [
    "something new started hurting where it would have worked.",
    "you reported pain in the area it trains.",
    "a new pain came up around the lifts it touches.",
  ],
  superseded_illness: [
    "you have been unwell since it was written.",
    "you got sick after it was written.",
    "being unwell comes first, so it can wait for a fresh look.",
  ],
};

export function premiseSetAsideWords(outcome: string, date: string, key: string | number): string | null {
  const set = PREMISE_SET_ASIDE[outcome];
  return set ? pickDayVariant([...set], date, `set-aside:${key}`) : null;
}
