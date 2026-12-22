// The session header's calm "why" when the plan simply held its usual slot: nothing special
// picked the day, so nothing special is claimed. Never a bare "Day N". Index 0 is also the
// literal migration v82 repaired old rows with: keep the two in step.
import { pickDayVariant } from "./brain/day-read-rules.js";

export const SESSION_WHY_ROTATION = [
  "Today's regular spot in the rotation.",
  "Right on track with your usual order.",
  "Following the plan the way it normally runs.",
] as const;

export function sessionWhyRotation(date: string): string {
  return pickDayVariant(SESSION_WHY_ROTATION, date, "adaptive-session:why:rotation");
}
