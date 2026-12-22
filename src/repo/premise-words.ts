// Why a draft was set aside when its own premise stopped holding, in plain words. One set per
// reason, rotated by date and draft, so the changes feed never prints one literal for weeks.
import { pickDayVariant } from "./brain/day-read-rules.js";
import type { PremiseChange } from "./proposal-premise.js";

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
  food_care: "superseded_food_numbers",
  care_number: "superseded_care_number",
  own_target: "superseded_own_target",
  goal: "superseded_goal_changed",
  target_moved: "superseded_target_moved",
  settled: "superseded_fuel_settled",
  trend: "superseded_trend_moved",
  at_maintenance: "superseded_at_maintenance",
  at_floor: "superseded_at_floor",
  too_soon: "superseded_too_soon",
  fuel_first: "superseded_fuel_first",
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
  // Never names what changed: the reason behind their food numbers is theirs to bring up.
  superseded_food_numbers: [
    "what your food numbers are worked out from changed since.",
    "your food numbers are worked out differently now.",
    "it came from how your food numbers were worked out before.",
  ],
  superseded_care_number: [
    "you have a number from your care team, and that one stands.",
    "the number from your care team comes first.",
    "your care team gave you a number, and this would have gone past it.",
  ],
  superseded_own_target: [
    "you set your own target since, and yours stands.",
    "your own number came after it, so yours stays.",
    "you have picked your own number since, and that is the one in use.",
  ],
  superseded_goal_changed: [
    "what you are working toward changed since.",
    "it was written for the goal you had before.",
    "your goal is different now, so it no longer fits.",
  ],
  superseded_target_moved: [
    "your target has already moved since it was written.",
    "it was a step from a target you no longer have.",
    "the target it was built on is no longer the one in use.",
  ],
  superseded_fuel_settled: [
    "the signs that you needed more food have settled.",
    "you have been eating enough since.",
    "the need for more food behind it has passed.",
  ],
  superseded_trend_moved: [
    "your recent weigh-ins no longer ask for it.",
    "your weight has moved since, and the target you have fits it.",
    "the scale has moved enough since that the step no longer fits.",
  ],
  superseded_at_floor: [
    "your calories are already as low as this cut goes.",
    "this cut does not go any lower than what you have now.",
    "there is nothing more to take off your calories in this cut.",
  ],
  superseded_too_soon: [
    "your calories came down less than two weeks ago, and that step needs time to show.",
    "the last step down is still settling, so the next one can wait.",
    "two weeks between steps down shows what the last one did.",
  ],
  superseded_fuel_first: [
    "eating enough comes first right now.",
    "you needed more food lately, so this is not the time for less.",
    "getting enough food in matters more than a lower number right now.",
  ],
  superseded_at_maintenance: [
    "your target already sits about where your maintenance does.",
    "there is no room left between your target and your maintenance.",
    "you are already close to maintenance, so there is nothing to add.",
  ],
};

export function premiseSetAsideWords(outcome: string, date: string, key: string | number): string | null {
  const set = PREMISE_SET_ASIDE[outcome];
  return set ? pickDayVariant([...set], date, `set-aside:${key}`) : null;
}
