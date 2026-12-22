// ============================================================================
// person-facts.ts — the few facts about a PERSON that shape what they are given, in one
// read: what they have to train with, their age band, what they are after. Read-only: it
// owns no column and decides nothing. Every fact has a value for "nobody said", and a
// consumer treats that as today's behaviour.
// ============================================================================
import { equipmentOn, standingEquipment } from "./equipment.js";
import type { EquipmentCapability } from "./equipment-capability.js";
import { getProfile } from "./profile.js";
import { copyDeep, requestMemo } from "./request-memo.js";
import { localDateISO } from "./shared.js";
import { type AgeBand, ageBand, type SteadinessFlags, steadinessFlags } from "./steadiness.js";
import { effectiveTrainingDrive, type TrainingDriveValue } from "./training-drive.js";
import { type EnduranceRole, getTrainingIntent, type TrainingPriority } from "./training-intent.js";

export { type AgeBand, ageBand } from "./steadiness.js";

export interface PersonAmbition {
  priorities: TrainingPriority[];
  endurance_role: EnduranceRole;
  drive: TrainingDriveValue;
  /** false = read off the discipline and goal, never said in so many words. */
  stated: boolean;
}

/** Room for what a person eats and will not eat. Null until that read exists. */
export interface PersonFoodFacts {
  allergies: string[];
  diet: string | null;
  avoids: string[];
}

export interface PersonFacts {
  date: string;
  /** What they have on this date (a trip that says so wins). */
  equipment: EquipmentCapability;
  /** What they have trips aside: what a standing plan is built on. */
  standing_equipment: EquipmentCapability;
  age_band: AgeBand;
  /** What they have said about falls and bone density (steadiness.ts). Null: nothing read. */
  steadiness: SteadinessFlags;
  ambition: PersonAmbition;
  food: PersonFoodFacts | null;
}

export function personFacts(date: string = localDateISO()): PersonFacts {
  return requestMemo(
    `personFacts|${date}`,
    () => {
      const profile = (getProfile() ?? {}) as any;
      const intent = getTrainingIntent(profile);
      return {
        date,
        equipment: equipmentOn(date),
        standing_equipment: standingEquipment(date),
        age_band: ageBand(profile.age),
        steadiness: steadinessFlags(date),
        ambition: {
          priorities: intent.priorities,
          endurance_role: intent.endurance_role,
          drive: effectiveTrainingDrive(date),
          stated: intent.source === "explicit",
        },
        food: null,
      };
    },
    copyDeep
  );
}
