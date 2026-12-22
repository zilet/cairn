import { Router } from "express";
import { withLiftingScreens } from "../repo/lifting-screens.js";
import type { Request, Response } from "express";
import {
  getAgentCliUpdateStatus,
  installableAgentNames,
  startAgentCliRemove,
  startAgentCliUpdate,
  startInstalledAgentCliUpdate,
} from "../agentCliUpdates.js";
import { loadAgents, settleAgentLoginChecks } from "../agents.js";
import { serverDiskRead, type ServerDisk } from "../hosting.js";
import { agentInfoOp, agentModelsOp, verifyAgent } from "../coachOps.js";
import {
  AGENT_PROBE_SETTLE_MS,
  getAgentConfig,
  getAgentConfigSettled,
  getAgentStats,
  getBrainDiagnostics,
  getSettings,
  listRoutableTasks,
  setSettings,
} from "../domain/operator/index.js";
import { researchAutoEligible } from "../research.js";
import { sleepNightsMissing } from "../repo/activities.js";
import { getDiagnostics, ingestClientDiagnosticEvents, parseClientDiagnosticBatch } from "../repo/diagnostics.js";
import { lastGarminStrengthExportAt } from "../repo/garmin-strength-export.js";
import { getBuildStamp } from "../build-info.js";
import { unitsRegistryRead } from "../repo/display-words.js";
import { applyDetectedUnits, athleteUnits, unitsSource } from "../repo/settings.js";
import { checkGeminiKey, geminiKeyChanged, isPlausibleGeminiKey, writeGeminiKeyVerdict } from "../geminiKey.js";

export const operatorRouter = Router();

// The agent list. Never waits on a cold CLI probe: a sign-in check still running after a
// short settle reads `login_checking: true` (ask again shortly), exactly as GET /settings.
operatorRouter.get("/agents", async (_req, res, next) => {
  try {
    res.json(await getAgentConfigSettled(SETTINGS_LOGIN_WAIT_MS));
  } catch (e) {
    next(e);
  }
});

// Per-agent read-only visibility (subprocess probes — fetched lazily, not on
// every Settings open, and read off the event loop). Both return ok:false at HTTP
// 200, mirroring the rest of Cairn's designed failure signals.
operatorRouter.get("/agents/:name/info", async (req, res, next) => {
  try {
    res.json(await agentInfoOp(req.params.name));
  } catch (e) {
    next(e);
  }
});
operatorRouter.get("/agents/:name/models", async (req, res) => {
  const refresh = req.query.refresh === "1" || req.query.refresh === "true";
  res.json(await agentModelsOp(req.params.name, { refresh }));
});
// "Say hello": one tiny round-trip through the real spawn path for THIS agent only, no
// rotation. Always 200 — {ok:true, agent, ms} or {ok:false, agent, reason, message}
// with reason busy | not_signed_in | timeout | failed | not_installed (busy = retry,
// never a verdict). Success refreshes the cached login verdict (src/coachOps/welcome.ts).
operatorRouter.post("/agents/:name/verify", async (req, res, next) => {
  try {
    res.json(await verifyAgent(req.params.name));
  } catch (e) {
    next(e);
  }
});

operatorRouter.get("/agent-clis/update", (_req, res) => res.json(getAgentCliUpdateStatus()));
// Backward-compatible bulk update: refresh only CLIs the user already installed;
// never turns a lean image back into an all-provider image.
operatorRouter.post("/agent-clis/update", (_req, res) => res.status(202).json(startInstalledAgentCliUpdate("manual")));
operatorRouter.post("/agent-clis/:name/install", (req, res) => {
  if (!installableAgentNames().includes(req.params.name)) {
    return res.status(400).json({ ok: false, error: "unknown or non-installable agent" });
  }
  return res.status(202).json(startAgentCliUpdate(req.params.name, "manual"));
});
// Remove one provider's CLI from the tools volume to free disk (its sign-in stays in
// HOME, so a later Install needs no new login). Polled on GET /agent-clis/update.
operatorRouter.post("/agent-clis/:name/remove", (req, res) => {
  if (!installableAgentNames().includes(req.params.name)) {
    return res.status(400).json({ ok: false, error: "unknown or non-installable agent" });
  }
  return res.status(202).json(startAgentCliRemove(req.params.name, "manual"));
});

// Settings + agent metadata. route_tasks is server-owned UI metadata for the
// Settings routing controls, so frontend task labels cannot drift from the
// backend allowlist.
// Sleep coverage rides INSIDE `settings` rather than beside it: the sync surfaces
// (Today, Plan → Endurance, Progress) already hold that object and nothing else, and
// a fact about whether the watch is reporting belongs next to "last synced". Derived
// per request, never stored — a settings column would go stale the moment a night
// landed. Best-effort: a failure here must not take down the Settings screen.
// How the units were set rides inside `settings` too, derived (app_state, not a column):
// "explicit" (the person chose), "detected" (the first-run device guess), or null
// (untouched defaults — the PWA may still send its one-time hint).
function unitsState(): { units_source: "explicit" | "detected" | null } {
  try {
    return { units_source: unitsSource() };
  } catch {
    return { units_source: null };
  }
}

function garminInputState(): { garmin_sleep_gap_nights: number | null } {
  try {
    return { garmin_sleep_gap_nights: sleepNightsMissing() };
  } catch {
    return { garmin_sleep_gap_nights: null };
  }
}

function serverDiskSafe(): ServerDisk | null {
  try {
    return serverDiskRead();
  } catch {
    return null;
  }
}

// GET /settings, as one call: the /today aggregate primes the same body.
export function settingsResponse() {
  // Never waits on a cold CLI login probe: the welcome's boot and the /today
  // aggregates wait on this body, and one probe may take its full 20 s leash.
  const agents = getAgentConfig({ loginProbe: "peek" });
  return withLiftingScreens({
    settings: { ...getSettings(), ...garminInputState(), ...unitsState() },
    // The units registry with the athlete's choices (display-words.ts): the Settings
    // Units group renders from this, so a new unit kind needs no client list of its own.
    units: unitsRegistryRead(athleteUnits()),
    agents,
    // The disk the provider CLIs install onto: the welcome warns when a hosted volume
    // fits only about one provider. Best-effort — a failed read is simply absent.
    server_disk: serverDiskSafe(),
    route_tasks: listRoutableTasks(),
    research_auto_eligible: researchAutoEligible(agents),
    // Quiet state for the strength write-back toggle. Derived, not a settings column,
    // so it rides alongside `settings` rather than inside it.
    garmin_last_export_at: lastGarminStrengthExportAt(),
  });
}

// How long GET /settings lets a cold login probe answer before replying "checking"
// (`login_checking`): long enough for a warm CLI, short enough that a slow one never
// holds the welcome. The probe keeps running and the next read has its verdict.
export const SETTINGS_LOGIN_WAIT_MS = AGENT_PROBE_SETTLE_MS;

operatorRouter.get("/settings", (_req, res) => {
  const first = settingsResponse();
  if (!first.agents.some((agent) => agent.login_checking)) return res.json(first);
  void settleAgentLoginChecks(SETTINGS_LOGIN_WAIT_MS).then(() => {
    let body = first;
    try {
      body = settingsResponse();
    } catch {
      /* the first read stands */
    }
    res.json(body);
  });
});
operatorRouter.put("/settings", (req, res) =>
  res.json({
    settings: { ...setSettings(req.body ?? {}), ...garminInputState(), ...unitsState() },
    units: unitsRegistryRead(athleteUnits()),
    agents: getAgentConfig({ loginProbe: "peek" }),
    route_tasks: listRoutableTasks(),
    garmin_last_export_at: lastGarminStrengthExportAt(),
  })
);

// "Save and check" for the picture (Gemini) key. A key Google rejects never replaces
// the stored one; one that could not be checked is stored and says so. The answer
// carries the settings read only, never the key.
operatorRouter.post("/settings/picture-key", async (req, res, next) => {
  try {
    const key = typeof req.body?.key === "string" ? req.body.key.trim() : "";
    const answer = (result: "works" | "unverified" | "invalid" | "malformed") =>
      res.json({ ok: result === "works" || result === "unverified", result, settings: getSettings() });
    if (!isPlausibleGeminiKey(key)) return answer("malformed");
    const verdict = await checkGeminiKey(key);
    if (verdict === "invalid") return answer("invalid");
    setSettings({ gemini_api_key: key }, { keepStances: true });
    geminiKeyChanged(); // even for the same key again: pictures retry now
    if (verdict === "valid") writeGeminiKeyVerdict("works", "settings");
    answer(verdict === "valid" ? "works" : "unverified");
  } catch (e) {
    next(e);
  }
});

// The PWA's one-time first-run hint: its locale and zone. A fresh install that never chose
// units adopts the units they point at (unit-system.ts); anything else is a no-op that
// answers with the units in effect. Never overrides a choice the person made.
operatorRouter.post("/settings/units/detect", (req, res) => {
  const body = req.body ?? {};
  const result = applyDetectedUnits({ locale: body.locale, timeZone: body.time_zone });
  res.json({ ...result, settings: { ...getSettings(), ...garminInputState(), ...unitsState() } });
});

// Agent-run telemetry: ok-rate, per-agent reliability + median latency, and the
// recent raw attempts. An operator/health view — NOT a user-facing score.
// Optional ?recent=N (last N attempts) and ?days=N (window the roll-up).
operatorRouter.get("/agent-stats", (req, res) => {
  const recent = req.query.recent != null ? Number(req.query.recent) : undefined;
  const days = req.query.days != null ? Number(req.query.days) : undefined;
  res.json(getAgentStats({ recent, days }));
});

operatorRouter.get("/brain-diagnostics", (req, res) =>
  res.json(getBrainDiagnostics(req.query.limit != null ? Number(req.query.limit) : undefined))
);

export function clientTelemetryHandler(req: Request, res: Response) {
  const events = parseClientDiagnosticBatch(req.body, { providers: new Set(Object.keys(loadAgents())) });
  if (!events) return res.status(400).json({ error: "invalid telemetry batch" });
  ingestClientDiagnosticEvents(events, getBuildStamp());
  return res.status(204).end();
}

export function diagnosticsHandler(req: Request, res: Response) {
  const recent = req.query.recent != null ? Number(req.query.recent) : undefined;
  const days = req.query.days != null ? Number(req.query.days) : undefined;
  res.json(getDiagnostics({ recent, days }));
}

// Best-effort browser error/API-failure ingestion. Accepts only the bounded,
// privacy-scrubbed client diagnostic contract. The server derives fingerprint,
// route family, tab and build identity; it never trusts those client values.
operatorRouter.post("/telemetry/client", clientTelemetryHandler);

// Local operator issue pulse: current-build browser/API/MCP/process/scheduler
// and worker failures, release-scoped history plus a marked current-build subset,
// product latency, separately counted internal telemetry, and enforceable caps.
operatorRouter.get("/diagnostics", diagnosticsHandler);
