import { Router } from "express";
import { trainHomeResponses, youHealthResponses } from "./screen-responses.js";

export const screensRouter = Router();

// Train in ONE request (routes/screen-responses.ts): `?view=week|overview|program|endurance`
// picks the screen (`week` is the landing, with the next session's day detail; `goal` serves
// Horizon's goal line, `fuel` Train › Intake with `?hour=`),
// `?date=` is the device's local day its dated reads are keyed by.
// `responses` is keyed by the path each individual route answers, with that route's
// exact body — every one of those routes still stands on its own. Not memoized: the
// reads are computed on every open, as the individual routes are.
screensRouter.get("/train-home", (req, res) => {
  // `view=goal` (Horizon's goal line) and `view=fuel` (Train › Intake's today card, `?hour=` the
  // device's local hour) ride the same fan-in (trainHomeResponses).
  res.json({ responses: trainHomeResponses(req.query.view, req.query.date, req.query.hour) });
});

// You -> Health in ONE request: the standing overview's reads plus the open leaf's own
// (`?leaf=health|records|markers|share`), or the You landing's own (`?leaf=landing`:
// the data coverage, the latest result, the DEXA comparison and the directives). Health data throughout, so no-store (api.ts).
screensRouter.get("/you-health", (req, res) => {
  res.json({ responses: youHealthResponses(req.query.leaf) });
});
