// What they plan to do besides the plan: a ski day, a riding week, "a hike or two". The
// use-case (src/domain/training/planned-activity.ts) holds every rule; this only maps HTTP.
// DELETE calls it off like POST .../cancel does: the row stays, so an Undo can bring it back.
import { type Request, type Response, Router } from "express";
import type { PlannedActivityResult } from "../contracts/planned-activity.js";
import { cancelPlannedActivity, changePlannedActivity, planActivity, readPlannedActivity } from "../domain/training/planned-activity.js";
import { addDaysISO, isoDate } from "../lib/dates.js";
import { PLANNED_AHEAD_DAYS, plannedActivities } from "../repo/planned-activity.js";
import { localDateISO } from "../repo/shared.js";

export const plannedActivitiesRouter = Router();

const answer = (res: Response, result: PlannedActivityResult) =>
  res.status(result.ok ? 200 : result.not_found ? 404 : 400).json(result);
const said = (req: Request) => ({ source: "athlete" as const, words: typeof req.body?.words === "string" ? req.body.words : null });
const idOf = (req: Request) => ({ id: Math.trunc(Number(req.params.id)) || 0 });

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
  answer(res, planActivity(req.body ?? {}, said(req)));
});

plannedActivitiesRouter.patch("/planned-activities/:id", (req, res) => {
  answer(res, changePlannedActivity(idOf(req), req.body ?? {}, said(req)));
});

plannedActivitiesRouter.post("/planned-activities/:id/cancel", (req, res) => {
  answer(res, cancelPlannedActivity(idOf(req), req.body?.date, said(req)));
});

plannedActivitiesRouter.delete("/planned-activities/:id", (req, res) => {
  answer(res, cancelPlannedActivity(idOf(req), null, said(req)));
});
