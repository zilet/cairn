import { learnFoodCare } from "../repo/food-care-learn.js";
import { Router } from "express";
import {
  deleteBloodPressureReading,
  listBloodPressureReadings,
  recordBloodPressureReading,
} from "../domain/health/index.js";
import {
  addCheckin,
  computeGoalCheck,
  getCheckinByDate,
  getEnduranceCapacity,
  getStandingEnduranceSchedule,
  getStrengthSchedule,
  getProfile,
  listCheckins,
  listWeight,
  logWeight,
  movementConsiderationsRead,
  isTrainingIntentPatch,
  trainingIntentOnFile,
  reactivateGoalCheckin,
  setProfile,
} from "../domain/person/index.js";
import { acceptPushOffer, dismissPushOffer, setTrainingDrive, trainingDriveRead } from "../domain/training/index.js";

export const personRouter = Router();

// ---- profile & goal ----
// Read the athlete profile, including optional manual home_location. An active
// dated trip may override effective coaching location without rewriting home.
personRouter.get("/profile", (_req, res) => res.json(getProfile()));
// The athlete's stated run days. days[] is {dow: 0-6 (0=Sunday), kind:
// easy|quality|long|any}. The run engine and rolling agenda honor these weekdays.
// `quality` is the stated quality session {type: threshold|tempo|vo2|hills, work_km?,
// warm_up_km?, cool_down_km?, note?} the engine runs on the quality day. Set through
// PUT /profile `endurance_schedule` (a body of only `{quality}` changes just the
// session; `quality: null` clears it; omitted, the stored one stays). A ONE-WEEK move is
// `{scope: "this_week", days, note?}` — days are this week's remaining run days — and
// writes only that week's move, leaving the standing week as it is (`{this_week: null}`
// clears this week's). `week: "next"` makes it next week's move; `skip: [dow]` names standing run
// days they said to skip; `quality` beside a move is THAT week's session only. This read returns the STANDING days[] (what a write's days
// replace), with this week's / next week's move beside them as `this_week` / `next_week`
// {week_start, days, note?}. null when unset. MCP: get_endurance_schedule.
personRouter.get("/profile/endurance-schedule", (_req, res) => res.json(getStandingEnduranceSchedule()));
// The athlete's stated LIFTING weekdays. days[] is {dow: 0-6 (0=Sunday)} — no kind,
// because which split lands on which day is the plan's business. The weekday ring lays
// the plan's strength days onto exactly these weekdays. `split` is the split they named,
// in their words ("upper/lower"); composed weeks are held to it. Set through PUT
// /profile `strength_schedule` ({days, split?}: a split string sets it, `split: null`
// clears it, omitted keeps it; `days: []` clears the days and the split). null when
// unset. MCP: get_strength_schedule.
personRouter.get("/profile/strength-schedule", (_req, res) => res.json(getStrengthSchedule()));
// The athlete's stated movement considerations: lasting, painless conditions in their own
// words ({items:[{label, detail?, wants_addressed, source, stated_on}]}). They shape plan
// selection and balance and never gate a lift. Set through PUT /profile
// (movement_considerations; null or items: [] clears). null when none are stated.
// MCP: get_movement_considerations.
personRouter.get("/profile/movement-considerations", (_req, res) => res.json(movementConsiderationsRead()));
// Partially update the athlete profile. Omitted fields stay unchanged; explicit
// null/empty clears nullable fields such as home_location.
personRouter.put("/profile", (req, res) => {
  const body = req.body ?? {};
  // A real goal change re-seeds the gentle goal-check cadence at the active tier
  // (a fresh goal gets a fresh ~3-month clock, not the old goal's stretched one),
  // so it does not resurface immediately after the user just set it.
  if (
    "goal_mode" in body ||
    "goal_weight_lb" in body ||
    "goal_date" in body ||
    "endurance_goal" in body ||
    "endurance_schedule" in body ||
    "strength_schedule" in body ||
    "training_intent" in body
  ) {
    try {
      reactivateGoalCheckin();
    } catch {
      /* best-effort */
    }
  }
  const before = getProfile() as any;
  const saved = setProfile(body);
  // Typed into their own profile, so here their words may also end or loosen something.
  const learned = (["about_me", "notes"] as const).flatMap((field) =>
    typeof body[field] === "string" && body[field] !== (before?.[field] ?? "")
      ? learnFoodCare(body[field], { previous: before?.[field], own: "about_me", description: "by_them" })
      : []
  );
  res.json(learned.length ? getProfile() : saved);
});
personRouter.get("/goal", (_req, res) => res.json(computeGoalCheck()));
// Read the athlete-owned ordered priorities, endurance role, and optional
// sport-specific duration capability plus its evidence-based current status.
personRouter.get("/training-intent", (_req, res) => {
  const intent = trainingIntentOnFile();
  res.json({ intent, endurance_capacity: getEnduranceCapacity(intent) });
});
// Set or clear ordered training intent. A dated race remains a separate
// endurance goal and cannot silently replace this durable hierarchy.
// strength_role "none" = they said they do not lift; it may be sent alone, null clears it.
personRouter.put("/training-intent", (req, res) => {
  const body = req.body;
  const value =
    body && typeof body === "object" && Object.hasOwn(body, "training_intent")
      ? body.training_intent
      : body;
  if (value !== null && !isTrainingIntentPatch(value)) {
    return res.status(400).json({
      error:
        "training_intent requires ordered priorities, an endurance_role, and an optional valid endurance_capacity — or strength_role alone (\"none\" when they do not lift, null to clear)",
    });
  }
  try {
    reactivateGoalCheckin();
  } catch {
    /* best-effort */
  }
  const profile = setProfile({ training_intent: value });
  const intent = trainingIntentOnFile(profile);
  res.json({ intent, endurance_capacity: getEnduranceCapacity(intent) });
});

// ---- training drive (steady | push) and the dated push stance ----
// The UI-ready read: what is in force, what it opens, what never yields, and on a push
// day what is still holding today back ("why not more"). ?date= reads another day.
// MCP: get_training_drive.
personRouter.get("/training-drive", (req, res) => {
  const date = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : null;
  res.json(trainingDriveRead(date));
});
// Set the drive: {drive:'push', until?:'YYYY-MM-DD', scope?:'block', words?} starts a
// dated push stance (recorded in the decision ledger with a one-tap Undo);
// {drive:'steady'} steps back. Always 200 — a refusal is {ok:false, error}.
// MCP: set_training_drive. Chat: the set_training_drive action.
personRouter.put("/training-drive", (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  res.json(
    setTrainingDrive({ drive: body.drive, until: body.until, scope: body.scope, words: body.words, via: "athlete" })
  );
});
// The coach's open push offer (`read.offer`): an ASK the log earned, never a change.
// Accept = the same setTrainingDrive a stated push uses (two weeks, with its Undo);
// dismiss = "not now", remembered for four weeks. Body: {decision_id?} — the offer the
// athlete is answering; a stale id is refused. Always 200; a refusal is {ok:false, error}.
// MCP: accept_push_offer / dismiss_push_offer.
personRouter.post("/training-drive/offer/accept", (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  res.json(acceptPushOffer({ decision_id: body.decision_id, via: "athlete" }));
});
personRouter.post("/training-drive/offer/dismiss", (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  res.json(dismissPushOffer({ decision_id: body.decision_id }));
});

// ---- bodyweight log ----
personRouter.get("/bodyweight", (req, res) =>
  res.json(listWeight(req.query.limit ? Number(req.query.limit) : 60))
);
personRouter.post("/bodyweight", (req, res) => {
  const b = req.body ?? {};
  if (b.weight_lb == null) return res.status(400).json({ error: "weight_lb required" });
  res.json(logWeight(Number(b.weight_lb), b.date, b.note));
});

// ---- blood pressure log ----
// A BP reading is point-in-time, not a profile field: home cuffs, MyChart vitals
// and clinic readings all land as dated observations that also project into the
// marker history as Systolic BP / Diastolic BP / Pulse.
personRouter.get("/blood-pressure", (req, res) =>
  res.json(listBloodPressureReadings(req.query.limit ? Number(req.query.limit) : 60))
);
personRouter.post("/blood-pressure", (req, res) => {
  const b = req.body ?? {};
  try {
    const row = recordBloodPressureReading({
      measured_at: b.measured_at ?? b.measuredAt ?? null,
      systolic: b.systolic,
      diastolic: b.diastolic,
      pulse: b.pulse == null || b.pulse === "" ? null : b.pulse,
      source: b.source ?? "manual",
      position: b.position ?? null,
      note: b.note ?? null,
    });
    res.json(row);
  } catch (e: any) {
    res.status(400).json({ error: e?.message || "could not log blood pressure" });
  }
});
personRouter.delete("/blood-pressure/:id", (req, res) =>
  res.json(deleteBloodPressureReading(Number(req.params.id)))
);

// ---- optional morning check-in (T5C: a day-read signal, offered never required) ----
// All fields optional; mood/energy/sleep_feel/soreness are clamped to 1-5 in the
// repo. GET /checkins?date= returns the latest for that date (or null);
// GET /checkins (no date) lists recent.
personRouter.post("/checkins", (req, res) => {
  const b = req.body ?? {};
  res.json(addCheckin(b.date, {
    mood: b.mood,
    energy: b.energy,
    sleep_feel: b.sleep_feel,
    soreness: b.soreness,
    note: b.note,
  }));
});
personRouter.get("/checkins", (req, res) => {
  if (req.query.date) return res.json(getCheckinByDate(String(req.query.date)));
  res.json(listCheckins(req.query.limit ? Number(req.query.limit) : 14));
});
