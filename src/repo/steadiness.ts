// ============================================================================
// steadiness.ts — may this person be offered movements that turn them upside down or put
// them at real risk of a fall?
//
// About the RUNG, never the effort: nothing else reads this, so load, sets, reps and every
// other lift are what they would be for anyone. The answer is no at 65 and over, when the
// age is not known, and when low bone density has been stated, or a
// fall that speaks for their footing (age-work.ts decides which do).
// ============================================================================
import { statedFooting } from "./age-work.js";
import { ownStatements } from "./own-words.js";
import { getProfile } from "./profile.js";
import { requestMemo } from "./request-memo.js";
import { localDateISO } from "./shared.js";

/** Under 18 is `unknown` on purpose: nothing here is written for a minor. */
export type AgeBand = "18-64" | "65+" | "unknown";

export function ageBand(age: unknown): AgeBand {
  const years = age == null || age === "" ? Number.NaN : Number(age);
  if (!Number.isFinite(years) || years < 18 || years > 120) return "unknown";
  return years >= 65 ? "65+" : "18-64";
}

/** What the person has said about their footing and their bones. Null: nothing read. */
export interface SteadinessFlags {
  falls: boolean | null;
  low_bone_density: boolean | null;
}

export const UNKNOWN_STEADINESS: Readonly<SteadinessFlags> = Object.freeze({ falls: null, low_bone_density: null });

/** What their own words say (own-words.ts, matched by age-work.ts). Nothing said is unknown. */
export function steadinessFlags(date: string = localDateISO()): SteadinessFlags {
  try {
    const age = Number((getProfile() as any)?.age) || null;
    const said = statedFooting({ age, statements: ownStatements(date), today: date });
    return { falls: said.falls || null, low_bone_density: said.low_bone_density || null };
  } catch {
    return { ...UNKNOWN_STEADINESS };
  }
}

/** The rule itself. An unknown flag changes nothing; an unknown AGE keeps to steady rungs. */
export function keepsToSteadyRungs(person: { age_band: AgeBand } & SteadinessFlags): boolean {
  return person.age_band !== "18-64" || person.falls === true || person.low_bone_density === true;
}

export function steadyRungsOnly(date: string = localDateISO()): boolean {
  return requestMemo(
    `steady_rungs_only:${date}`,
    () => keepsToSteadyRungs({ age_band: ageBand((getProfile() as any)?.age), ...steadinessFlags(date) }),
    (steady) => steady
  );
}
