import { getAppState, setAppStateStrict } from "./app-state.js";

// How many times the PERSON has changed their own standing plan. A draft remembers the count it
// was written at (proposal-premise.ts): once it moved, nothing the team drafted earlier lands
// by itself, because the person's own edit always wins. A count, not a date: an edit made the
// same minute as a draft still reads as later than it.
const PERSON_EDITS_KEY = "plan_person_edits";

export function personPlanEdits(): number {
  return Number(getAppState(PERSON_EDITS_KEY)) || 0;
}

/** Called by every write a person makes to the plan that really changed it, inside that write. */
export function notePersonPlanEdit(): void {
  setAppStateStrict(PERSON_EDITS_KEY, String(personPlanEdits() + 1));
}
