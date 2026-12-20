import { z } from "zod";
import { AGENT_JOB_KINDS } from "../../agentJobKinds.js";
import { agentInfoOp, agentModelsOp } from "../../coachOps.js";
import {
  AGENT_PROBE_SETTLE_MS,
  getAgentConfig,
  getAgentConfigSettled,
  getAgentStats,
  getBrainDiagnostics,
  getArtStats,
  getSettings,
  listRoutableTasks,
  ROUTABLE_TASKS,
  setSettings,
} from "../../domain/operator/index.js";
import { getAgentJob, listActiveAgentJobs } from "../../domain/person/index.js";
import { cancelAgentJob } from "../../agentJobs.js";
import { asText, type McpToolRegistrar } from "./shared.js";
import { getDiagnostics } from "../../repo/diagnostics.js";
import { unitsRegistryRead } from "../../repo/display-words.js";
import { athleteUnits } from "../../repo/settings.js";
import {
  getAgentCliUpdateStatus,
  startAgentCliRemove,
  startAgentCliUpdate,
  startInstalledAgentCliUpdate,
} from "../../agentCliUpdates.js";

const ROUTABLE_TASK_LIST = ROUTABLE_TASKS.join(", ");
const AGENT_JOB_KIND_LIST = AGENT_JOB_KINDS.join(", ");

export function registerOperatorTools(server: McpToolRegistrar) {
  server.tool(
    "list_agents",
    "List coaching agents with enabled/order state, CLI presence, lazy-install availability, the tri-state login probe (configured: true|false|null; login_checking: true while a cold probe is still answering — ask again shortly), installed version, and login/model-catalog capabilities. usable rolls these up; missing or known-logged-out tools stay out of rotation.",
    {},
    // Never a synchronous login probe inside the tool call (the same settle as /api/agents).
    async () => asText(await getAgentConfigSettled(AGENT_PROBE_SETTLE_MS))
  );

  server.tool(
    "get_agent_info",
    "Read-only 'what's running' for one coaching CLI: installed version and (best-effort) the model it would use. Cheap subprocess probe — no coaching/paid call, no model pinning. ok:false for an unknown agent.",
    { name: z.string().describe("agent name from list_agents (claude, codex, grok, antigravity, ...)") },
    async ({ name }) => asText(await agentInfoOp(name))
  );

  server.tool(
    "list_agent_models",
    "List the models a CLI exposes (grok/antigravity/codex declare a catalog; cached for up to 6 hours and refreshed immediately after install/update/remove/sign-in or with refresh:true). These are the live choices for set_settings model_class_bindings, ahead of the provider's curated aliases (get_settings agents[].model_choices). Listing never pins anything. Returns an empty list for a CLI with no catalog (claude), ok:false for an unknown agent.",
    {
      name: z.string().describe("agent name from list_agents"),
      refresh: z.boolean().optional().describe("bypass the cached catalog and query the CLI now"),
    },
    async ({ name, refresh }) => asText(await agentModelsOp(name, { refresh }))
  );

  server.tool(
    "get_agent_cli_install_status",
    "Get the current one-at-a-time coaching-CLI install/update status. Installer output is bounded and secret-redacted.",
    {},
    async () => asText(getAgentCliUpdateStatus())
  );

  server.tool(
    "install_agent_cli",
    "Install or update one supported coaching CLI into the persistent, regenerable Cairn tools volume. Package names, versions, URLs, and checksums come only from Cairn's bundled allowlist; the caller selects an agent name, never a command.",
    { agent: z.enum(["claude", "codex", "antigravity", "grok"]) },
    async ({ agent }) => asText(startAgentCliUpdate(agent, "mcp"))
  );

  server.tool(
    "remove_agent_cli",
    "Remove one coaching CLI from the Cairn tools volume to free disk space. Its sign-in is kept, so installing it again needs no new login. Poll get_agent_cli_install_status for the result.",
    { agent: z.enum(["claude", "codex", "antigravity", "grok"]) },
    async ({ agent }) => asText(startAgentCliRemove(agent, "mcp"))
  );

  server.tool(
    "update_installed_agent_clis",
    "Update only coaching CLIs already installed by this Cairn instance. Missing providers remain uninstalled.",
    {},
    async () => asText(startInstalledAgentCliUpdate("mcp"))
  );

  server.tool(
    "get_settings",
    "Get app settings: agent selection strategy (round_robin/random/priority), agent order, disabled agents, per-task route metadata, the timezone-aware weekly background-review cadence, and Garmin sync status (garmin_last_sync_at/garmin_last_sync_status). `units` is the units registry (distance km|mi as run_units, weight lb|kg as weight_units) with the current choice. `settings.lab_units` is the explicit lab-value system (us|si, null = automatic) and `settings.lab_units_effective` the system lab values are shown in right now. `settings.model_class_bindings` is the model per provider and class (fast|deep|coach) and `settings.agent_class_order` the agents tried first per class (except on chat's coach/deep lanes, where a natively-reading agent goes first; name an agent or pin the chat route to override). Includes the merged agent list.",
    {},
    async () =>
      asText({
        settings: getSettings(),
        units: unitsRegistryRead(athleteUnits()),
        agents: await getAgentConfigSettled(AGENT_PROBE_SETTLE_MS),
        route_tasks: listRoutableTasks(),
      })
  );

  server.tool(
    "set_settings",
    "Update app settings (any subset). agent_strategy: round_robin|random|priority. agent_order / disabled_agents: arrays of agent names. agent_routes is an optional per-task agent map using the server-owned route metadata returned by get_settings. coach_day(0-6)/coach_hour(0-23) control the weekly background-review cadence in the last timezone reported by the PWA. coach_enabled is retained only for legacy clients; normal background coaching does not require this opt-in. model_class_bindings picks a provider's Everyday (fast) / Deep work (deep) model, plus an optional coach model for chat's coaching lane; empty means every CLI runs its own default model. agent_class_order names the agents tried first for everyday (fast) and deep ops, ahead of the strategy order (except on chat's coach/deep lanes, where a natively-reading agent goes first; name an agent or pin the chat route to override).",
    {
      agent_strategy: z.enum(["round_robin", "random", "priority"]).optional(),
      agent_order: z.array(z.string()).optional(),
      disabled_agents: z.array(z.string()).optional(),
      agent_routes: z
        .record(z.string(), z.string())
        .optional()
        .describe(
          `optional per-task agent routing: a map { task -> agent } pinning one of these tasks to a specific agent: ${ROUTABLE_TASK_LIST}. Unknown tasks or unknown/disabled agents are dropped; {} clears all routing (Auto rotates as before), while omitting the field leaves the stored routing unchanged.`
        ),
      model_class_bindings: z
        .record(
          z.string(),
          z.object({ fast: z.string().optional(), deep: z.string().optional(), coach: z.string().optional() })
        )
        .optional()
        .describe(
          "optional model choice per provider: { provider -> { fast?: model, deep?: model, coach?: model } } (Settings -> Agents: fast = Everyday, deep = Deep work; chat's capture lane follows fast, its deep lane deep, and its coach lane `coach` when set, else fast — e.g. claude { fast: sonnet, coach: opus, deep: opus } coaches on Opus while quick logging stays on Sonnet; `coach` changes only chat's coaching MODEL, never which agent runs or any op). Empty/absent = each CLI runs its OWN default model (the default). A model must be one the provider offers (list_agent_models, or get_settings agents[].model_choices) or a short id of letters, digits and . _ : / -; unknown providers, classes or malformed ids are dropped. A model the account cannot use falls back to the CLI default at run time. {} clears every choice; omitting the field leaves them unchanged."
        ),
      agent_class_order: z
        .object({ fast: z.array(z.string()).optional(), deep: z.array(z.string()).optional() })
        .optional()
        .describe(
          "optional agents tried FIRST per model class: { fast?: [agent…], deep?: [agent…] } — every op runs at a class (fast = everyday reads, enrichment, the Brief; deep = composition, verify passes, proposals, health review), and chat's capture/coach lanes use fast, its deep lane deep (on chat's coach/deep lanes a natively-reading agent still goes first; name an agent or pin the chat route to override). E.g. { fast: [\"antigravity\"], deep: [\"claude\"] } with model_class_bindings antigravity { fast: gemini-helium } runs everyday work on Helium and deep work on Claude. Never exclusive: every other enabled agent follows in agent_strategy order, so a dead or held CLI falls through. An agent_routes pin still wins for its task, and accuracy tasks (health, health_review, health_synthesis, brain_review) keep claude then codex first — the deep list reorders only the agents behind them. Unknown agents are dropped; {} clears it; omitting the field leaves it unchanged."
        ),
      coach_enabled: z.boolean().optional().describe("legacy weekly-draft compatibility flag; normal background coaching does not require it"),
      coach_day: z.number().int().optional(),
      coach_hour: z.number().int().optional(),
      enrich_enabled: z.boolean().optional(),
      proactive_enabled: z
        .boolean()
        .optional()
        .describe(
          "quiet proactivity on/off: nightly insight + weekly read + weekly nutrition check-in precompute (pull-never-push — only stores a waiting read, never notifies)"
        ),
      meal_plan_auto_draft: z
        .boolean()
        .optional()
        .describe(
          "automatic meal plans on/off (default OFF). Off: meal plans are drafted only when asked (chat, draft_meal_plan, the app). On: a weekly meal plan plus protective reshapes after a nutrition-target change or a new nutrition directive."
        ),
      art_enabled: z.boolean().optional().describe("generated artwork on/off (needs a Gemini key to do anything)"),
      chat_context: z
        .enum(["lean", "full"])
        .optional()
        .describe(
          "chat's DATA block: lean (default) = the always-on core — who the athlete is, today, this week, action ids — with the rest reached through the coach reads (natively on CLIs that support it); full = the whole snapshot inlined and the original contract wording, the runtime switch back if lean regresses."
        ),
      meal_prefs: z
        .string()
        .optional()
        .describe(
          "free-text meal/schedule preferences the meal-plan coach always sees (e.g. 'I train fasted first thing most mornings')"
        ),
      gemini_api_key: z
        .string()
        .optional()
        .describe("optional saved Gemini key; overrides GOOGLE_AI_KEY/GEMINI_API_KEY when non-empty"),
      garmin_username: z
        .string()
        .optional()
        .describe("optional saved Garmin email; overrides GARMIN_USERNAME when non-empty"),
      garmin_password: z
        .string()
        .optional()
        .describe("optional saved Garmin password; overrides GARMIN_PASSWORD when non-empty. Only needed to send strength sessions back."),
      garmin_personal_api_key: z
        .string()
        .optional()
        .describe(
          "official read-only Garmin Connect Personal API key (Garmin Connect on the web → Settings → Personal API Key). Preferred for activities, sleep and recovery. Overrides GARMIN_PERSONAL_API_KEY when non-empty."
        ),
      garmin_export_strength: z
        .boolean()
        .optional()
        .describe(
          "send finished Cairn strength sessions back to Garmin as that day's exercise sets (default ON). Garmin stays the input for runs/sleep/recovery either way, and a day Garmin logged itself is never overwritten."
        ),
      run_units: z
        .enum(["km", "mi"])
        .optional()
        .describe(
          "athlete-facing run distance and pace: km (min/km) or mi (min/mile). The engine stays in kilometres either way."
        ),
      weight_units: z
        .enum(["lb", "kg"])
        .optional()
        .describe(
          "athlete-facing bodyweight and loads: lb or kg. Stored weights stay pounds either way; every sentence the server writes says them in this unit."
        ),
      lab_units: z
        .enum(["us", "si", "auto"])
        .optional()
        .describe(
          "how lab values are shown everywhere (Health, the doctor report, coach prompts): us = conventional (mg/dL, g/dL, ng/mL), si = SI (mmol/L, µmol/L, g/L, nmol/L), auto = the system most of your own convertible lab readings from the last 12 months were printed in (else your most recent draw; a tie or no labs reads conventional — the weight unit plays no part). Display only — readings from any lab are compared in one canonical unit either way, and Lp(a) mass/molar results are never converted."
        ),
      clear_gemini_api_key: z.boolean().optional().describe("clear the saved Gemini key; env fallback still applies"),
      clear_garmin_password: z
        .boolean()
        .optional()
        .describe("clear the saved Garmin password; env fallback still applies"),
      clear_garmin_personal_api_key: z
        .boolean()
        .optional()
        .describe("clear the saved Garmin Personal API key; env fallback still applies"),
      research_enabled: z
        .boolean()
        .optional()
        .describe(
          "host-side evidence research on/off (default OFF; off ⇒ deterministic, no network — used to ground & verify health-review citations)"
        ),
      bg_ops_enabled: z
        .boolean()
        .optional()
        .describe(
          `legacy compatibility flag retained in settings; heavy agentic ops always use durable jobs so no user-facing request blocks. Job kinds: ${AGENT_JOB_KIND_LIST}`
        ),
      usage_ping_enabled: z
        .boolean()
        .optional()
        .describe(
          "opt-in anonymous usage ping (default OFF). On: at most once a week, and only when a feedback service is configured, Cairn sends a random install id, its version, the host platform, CPU architecture and Node version — nothing else."
        ),
    },
    // The same non-blocking agent read as PUT /api/settings.
    async (p) =>
      asText({ settings: setSettings(p), agents: getAgentConfig({ loginProbe: "peek" }), route_tasks: listRoutableTasks() })
  );

  server.tool(
    "get_art_stats",
    "Get generated-artwork spend telemetry: estimated Gemini cost (USD) since artwork was last enabled plus all-time, images generated, generations avoided via semantic reuse (and the estimated savings), and cache size. Also returns `health`: when art last rendered, failures in the last 7 days, the last upstream error code, and whether the circuit breaker has paused generation.",
    {},
    async () => asText(getArtStats())
  );

  server.tool(
    "get_agent_stats",
    "Get current-build agent-run telemetry for the coaching loop: build id, total runs, overall ok-rate, per-agent reliability (ok/fail) + median latency, and recent attempts. Older/unknown builds remain separate. An operator/health view — NOT a user-facing score. Optional recent and days bound the read.",
    { recent: z.number().int().optional(), days: z.number().int().optional() },
    async ({ recent, days }) => asText(getAgentStats({ recent, days }))
  );

  server.tool(
    "get_brain_diagnostics",
    "Operator-only bounded diagnostics for recent accountable decisions and sanitized coach read-tool calls. No raw prompts, secrets, files, chain-of-thought, or hidden scores.",
    { limit: z.number().int().min(1).max(100).optional() },
    async ({ limit }) => asText(getBrainDiagnostics(limit))
  );

  server.tool(
    "get_diagnostics",
    "Get bounded local diagnostics: preserved release-scoped history plus a marked current-build issue/recent/slow subset, product API/MCP throughput and approximate p50/p95 latency, separately counted internal telemetry, and storage caps. SSE lifetime is excluded. Never includes prompts, bodies, credentials, health values, or raw agent output.",
    { recent: z.number().int().min(1).max(200).optional(), days: z.number().int().min(1).max(30).optional() },
    async ({ recent, days }) => asText(getDiagnostics({ recent, days }))
  );

  server.tool(
    "list_active_agent_jobs",
    "List durable queued/running coaching jobs. Agentic MCP tools return immediately with one of these jobs instead of blocking the request.",
    {},
    async () => asText({ jobs: listActiveAgentJobs() })
  );

  server.tool(
    "get_agent_job",
    "Read one durable coaching job, including its terminal result or error when complete.",
    { id: z.number().int().positive() },
    async ({ id }) => asText(getAgentJob(id) ?? { error: "not found", id })
  );

  server.tool(
    "cancel_agent_job",
    "Stop a queued or running coaching job. Safe no-op after it is already terminal.",
    { id: z.number().int().positive() },
    async ({ id }) => asText(cancelAgentJob(id) ?? getAgentJob(id) ?? { error: "not found", id })
  );
}
