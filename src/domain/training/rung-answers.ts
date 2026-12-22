// What a chat message says about a riskier bodyweight rung (src/repo/rung-words.ts), kept
// beside the button's answers: a plain no closes the open question and stands for the block,
// a clear ask lifts an earlier no. Only for someone the ladder moves; silent on any failure.
import { climbsByRung } from "../../repo/bodyweight-ladder.js";
import { standingEquipment } from "../../repo/equipment.js";
import { setProposalStatus } from "../../repo/proposals.js";
import { saveRungAnswers } from "../../repo/rung-refusals.js";
import { rungsAskedFor, rungsRefused } from "../../repo/rung-words.js";
import { ladderChangeRows } from "../../repo/unit-plateau.js";

export function hearRungAnswers(message: unknown): void {
  try {
    const refused = rungsRefused(message);
    const asked = rungsAskedFor(message);
    if ((!refused.size && !asked.size) || !climbsByRung(standingEquipment())) return;
    saveRungAnswers({ refused, asked });
    for (const row of ladderChangeRows())
      if (row.answer === "open" && row.ladder === "up" && refused.has(row.to_lift ?? ""))
        setProposalStatus(row.id, "discarded");
  } catch {
    /* a reading of their words is never a reason to fail the turn */
  }
}
