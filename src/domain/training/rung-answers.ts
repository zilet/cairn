// What a chat message says about a riskier bodyweight rung (src/repo/rung-words.ts), kept
// beside the button's answers: a plain no closes the open question and stands for the block,
// a clear ask lifts an earlier no. Only for someone the ladder moves; silent on any failure.
import { climbsByRung } from "../../repo/bodyweight-ladder.js";
import { standingEquipment } from "../../repo/equipment.js";
import { setProposalStatus } from "../../repo/proposals.js";
import { saveRungAnswers } from "../../repo/rung-refusals.js";
import { rungsAskedFor, rungsRefused } from "../../repo/rung-words.js";
import { ladderChangeRows } from "../../repo/unit-plateau.js";

/** Files their yes or no to a riskier movement, and says which it kept. */
export function hearRungAnswers(message: unknown): { asked: string[]; refused: string[] } {
  const none = { asked: [], refused: [] };
  try {
    const refused = rungsRefused(message);
    const asked = rungsAskedFor(message);
    if ((!refused.size && !asked.size) || !climbsByRung(standingEquipment())) return none;
    saveRungAnswers({ refused, asked });
    for (const row of ladderChangeRows())
      if (row.answer === "open" && row.ladder === "up" && refused.has(row.to_lift ?? ""))
        setProposalStatus(row.id, "discarded");
    return { asked: [...asked], refused: [...refused] };
  } catch {
    /* a reading of their words is never a reason to fail the turn */
    return none;
  }
}
