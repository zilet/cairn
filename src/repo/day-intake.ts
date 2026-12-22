// The one reading of a day's food against the DAY's own calorie number: getDayIntake's
// totals with the target flexed by that day's work (withDayEnergy). Today, Intake, chat's
// prompt and chat's receipts all read this, so no two surfaces can name a different target.
// getDayIntake() alone carries the week's average and is for week-level reads only.
import { withDayEnergy } from "./day-energy.js";
import { getDayIntake } from "./nutrition.js";

export function flexedDayIntake(date?: string): ReturnType<typeof getDayIntake> {
  return withDayEnergy(getDayIntake(date));
}
