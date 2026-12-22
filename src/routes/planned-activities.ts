// What they plan to do besides the plan: a ski day, a riding week, "a hike or two". The
// use-case (src/domain/training/planned-activity.ts) holds every rule; this only maps HTTP.
// DELETE calls it off like POST .../cancel does: the row stays, so an Undo can bring it back.
import { type Request, type Response, Router } from "express";
import type { PlannedActivityInput, PlannedActivityResult } from "../contracts/planned-activity.js";
import { cancelPlannedActivity, changePlannedActivity, planActivity, readPlannedActivity } from "../domain/training/planned-activity.js";
import { addDaysISO, isoDate } from "../lib/dates.js";
import { PLANNED_AHEAD_DAYS, plannedActivities } from "../repo/planned-activity.js";
import { localDateISO } from "../repo/shared.js";

export const plannedActivitiesRouter = Router();

const answer = (res: Response, result: PlannedActivityResult) =>
  res.status(result.ok ? 200 : result.not_found ? 404 : 400).json(result);
const said = (req: Request) => ({ source: "athlete" as const, words: typeof req.body?.words === "string" ? req.body.words : null });
const idOf = (req: Request) => ({ id: Math.trunc(Number(req.params.id)) || 0 });

/** A yes or a no, and nothing that only looks like one: "false" is not a yes. */
const YES_NO = ["maybe", "away"] as const;
const WORDS = ["shape", "sport", "title", "start_date", "end_date", "prefer", "effort", "region", "maybe_reason", "words"] as const;
const COUNTS = ["count_min", "count_max", "minutes"] as const;

/** What is wrong with the shape of a statement, or null. */
function plannedInputProblem(input: unknown): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "Send the planned activity as an object.";
  const said = input as Record<string, unknown>;
  const given = (key: string) => said[key] !== undefined && said[key] !== null;
  for (const key of YES_NO) if (given(key) && typeof said[key] !== "boolean") return `${key} is true or false.`;
  for (const key of WORDS) if (given(key) && typeof said[key] !== "string") return `${key} is text.`;
  for (const key of COUNTS) if (given(key) && (typeof said[key] !== "number" || !Number.isFinite(said[key]))) return `${key} is a number.`;
  for (const key of ["start_date", "end_date"]) if (given(key) && said[key] !== "" && !isoDate(said[key])) return `${key} is a date, YYYY-MM-DD.`;
  if (!given("stay")) return null;
  const stay = said.stay as Record<string, unknown>;
  if (typeof stay !== "object" || Array.isArray(stay)) return "stay is an object with from and to.";
  for (const key of ["from", "to", "arrives", "leaves", "place", "equipment"]) if (stay[key] != null && typeof stay[key] !== "string") return `stay.${key} is text.`;
  for (const key of ["from", "to"]) if (stay[key] && !isoDate(stay[key])) return `stay.${key} is a date, YYYY-MM-DD.`;
  return null;
}

/** The statement, once its shape is right; null once the answer has been sent. */
function statement(req: Request, res: Response): PlannedActivityInput | null {
  const problem = plannedInputProblem(req.body ?? {});
  if (problem) answer(res, { ok: false, error: problem });
  return problem ? null : (req.body ?? {});
}

plannedActivitiesRouter.get("/planned-activities", (req, res) => {
  const from = isoDate(req.query.from) ?? localDateISO();
  const to = isoDate(req.query.to) ?? addDaysISO(from, PLANNED_AHEAD_DAYS)!;
  res.json(plannedActivities(from, to));
});

plannedActivitiesRouter.get("/planned-activities/:id", (req, res) => {
  const read = readPlannedActivity(idOf(req).id);
  res.status(read ? 200 : 404).json(read ?? { ok: false, error: "There is no such planned activity." });
});

plannedActivitiesRouter.post("/planned-activities", (req, res) => {
  const input = statement(req, res);
  if (input) answer(res, planActivity(input, said(req)));
});

plannedActivitiesRouter.patch("/planned-activities/:id", (req, res) => {
  const input = statement(req, res);
  if (input) answer(res, changePlannedActivity(idOf(req), input, said(req)));
});

plannedActivitiesRouter.post("/planned-activities/:id/cancel", (req, res) => {
  answer(res, cancelPlannedActivity(idOf(req), req.body?.date, said(req)));
});

plannedActivitiesRouter.delete("/planned-activities/:id", (req, res) => {
  answer(res, cancelPlannedActivity(idOf(req), null, said(req)));
});
