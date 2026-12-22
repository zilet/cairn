import type {
  ClientChatMessage,
  ClientChatResetResponse,
  ClientChatSearchHit,
  ClientChatSessionSummary,
  ClientCoachingFocus,
  ClientDayIntake,
  ClientDayRead,
  ClientExerciseInput,
  ClientExpenditureEstimate,
  ClientNextStep,
  ClientNutritionProgress,
  ClientPrescription,
  ClientRestTradeResponse,
  ClientSessionSuggestion,
  ClientSessionSuggestionItem,
  ClientTodayAgenda,
  ClientTodayAgendaCandidate,
  ISODateString,
} from "./client.js";
import type { ClientFuelIdeas, ClientIntakeBand } from "./fuel.js";
import type { TodayStonesRead } from "./today-stones.js";
import type { DataCoverageRead } from "./data-coverage.js";
import type { DayRecord } from "./day-record.js";
import type { CapabilityQualifier, CapabilityVerdict, StrengthCapabilityRead } from "./strength-capability.js";
import type { DayDetail } from "./day-detail.js";
import type { RaceCountdown, RaceDays } from "./race-days.js";
import type { WeekRead } from "./week-read.js";
import type {
  MobilityCheckDeleteResult,
  MobilityCheckLogResult,
  MobilityChecksList,
  MobilityStanding,
} from "./mobility.js";
import type {
  ClientPushOfferAnswerResponse,
  ClientSetTrainingDriveResponse,
  ClientTrainingDriveRead,
} from "./training-drive.js";
import type {
  ClientEvidenceWantedRead,
  ClientHealthReportJson,
  ClientLabRange,
  ClientRecordsSearchRead,
  ClientVisitQuestionsRead,
} from "./health-records.js";

export type ClientJsonObject = Record<string, unknown>;
export type ClientJsonArray = ClientJsonObject[];

export interface ClientOkResponse {
  ok: boolean;
  error?: string;
}

export interface ClientTodayAgendaAckResponse extends ClientOkResponse {
  id: string;
  revision?: string;
  stale?: boolean;
}

export interface ClientTodayAgendaDismissResponse extends ClientOkResponse {
  id: string;
  /** True when the card's own hold was set (holdTodayAgendaDismissal): it stays off. */
  held?: boolean;
}

// One failed agent attempt recorded by the propose→apply loop (`runAgentWithFallback`
// → `runChosen`): every agentic op that can fall through a rotation carries this as
// its `tried` list so a surface can say which CLIs were attempted before giving up.
export interface ClientAgentAttempt {
  agent: string;
  error: string;
}

// The optional post-draft guardrail check (`runVerify`): present when an agentic
// draft was re-run against the non-negotiable floors, `null`/absent when verification
// was unavailable and the draft shipped as-is. `adjustments` is empty when nothing
// needed fixing.
export interface ClientAgentVerification {
  checked: boolean;
  adjustments: string[];
  // `by` says whether the deterministic floor pass is the only thing that spoke
  // ("server" — a skipped or a failed agent turn) or a turn completed ("agent").
  by?: "server" | "agent";
  // Server-computed floor breaches still standing: a repair that did not clear
  // them, or an agent turn that died before it could try. NEVER render a check
  // carrying these as a clean pass — the athlete has to be told what is still
  // over, especially on the session path, which has no downstream write gate.
  unresolved?: string[];
}

export interface ClientAgentJobEnvelope {
  ok: true;
  job: ClientAgentJob;
}

export interface ClientBuildInfo {
  version: string;
  build_sha: string | null;
  build_source: "environment" | "git" | "fallback";
  build_id: string;
}

export interface ClientHealthResponse {
  ok: true;
  auth_required: boolean;
  auth_methods?: { passkeys: boolean };
  /** Only while nobody has ever signed in: where to find the access token (no secret, no code). */
  first_visit?: {
    platform: "railway" | "installer" | "docker" | null;
    host_settings_url: string | null;
    log_code: boolean;
  };
  shell?: string;
  version: string;
  build: ClientBuildInfo;
}

export interface ClientReadinessResponse {
  ok: boolean;
  database: "ok" | "unavailable";
  queues?: {
    agent_jobs: { queued: number; running: number; oldest_age_sec: number | null; failed_24h: number };
    chat_turns: { queued: number; running: number; oldest_age_sec: number | null; failed_24h: number };
  };
  build?: ClientBuildInfo;
  scheduler?: { status: "starting" | "fresh" | "stale"; last_at: string | null; age_sec: number | null };
}

export interface ClientDiagnosticEvent {
  id: number;
  source: string;
  kind: string;
  level: string;
  operation: string | null;
  route: string | null;
  status: number | null;
  duration_ms: number | null;
  request_id: string | null;
  fingerprint: string;
  message: string | null;
  stack: string | null;
  metadata: Record<string, unknown> | null;
  release: string | null;
  occurrence_count: number;
  first_seen: string;
  created_at: string;
}

export interface ClientDiagnosticIssue {
  fingerprint: string;
  source: string;
  kind: string;
  level: string;
  route: string | null;
  operation: string | null;
  status: number | null;
  count: number;
  first_seen: string;
  last_seen: string;
  message: string | null;
  release: string | null;
}

export interface ClientDiagnosticsResponse {
  build: ClientBuildInfo;
  window_days: number;
  total: number;
  by_source: Record<string, number>;
  by_kind: Record<string, number>;
  by_route: Array<{ route: string; count: number }>;
  issues: ClientDiagnosticIssue[];
  recent: ClientDiagnosticEvent[];
  slow: ClientDiagnosticEvent[];
  current_build: {
    scope: "current_build";
    build_id: string;
    release: string;
    total: number;
    prior_build_total: number;
    issues: ClientDiagnosticIssue[];
    recent: ClientDiagnosticEvent[];
    slow: ClientDiagnosticEvent[];
  };
  performance: {
    build_id: string;
    window_days: number;
    requests: number;
    avg_ms: number | null;
    p50_ms: number | null;
    p95_ms: number | null;
    max_ms: number | null;
    observed_hours: number;
    throughput_per_hour: number;
    traffic: { product: number; internal: number };
    by_protocol: Record<string, number>;
    top_routes: Array<{
      protocol: string;
      method: string;
      route: string;
      requests: number;
      errors: number;
      avg_ms: number | null;
      p50_ms: number | null;
      p95_ms: number | null;
      max_ms: number;
    }>;
  };
  storage: {
    diagnostic_events: { rows: number; retention_days: number; row_cap: number };
    request_metric_buckets: { rows: number; retention_days: number; row_cap: number };
  };
  /** Anonymous per-screen open counts over the recent window, most-opened first. */
  ui_views: Array<{ view: string; opens: number }>;
}

export interface ClientVersionResponse {
  version: string;
  build: ClientBuildInfo;
}

export interface ClientUpdateStatus {
  current: string;
  latest?: string | null;
  update_available?: boolean;
  html_url?: string | null;
  notes?: string | null;
  checked_at?: string | null;
  error?: string | null;
  enabled?: boolean;
  /** Where this Cairn runs (src/hosting.ts). */
  platform?: "railway" | "installer" | "docker" | "source";
  /** How a new release reaches this host. */
  update_method?: "automatic" | "deploy_hook" | "trigger_file" | "manual";
  /** POST /api/update/apply can act here. */
  can_apply?: boolean;
  /** One server-owned sentence: how updates happen on this host. */
  update_how?: string;
  update_stale_hint?: string | null;
  /** trigger_file only: the host updater's last report, or null when it never reported. */
  updater?: {
    installed: boolean;
    last_run: string | null;
    last_result: string | null;
    version: string | null;
    stale: boolean;
  } | null;
  update_requested_at?: string | null;
  hook_misconfigured?: boolean;
}

export interface ClientUpdateApplyResponse {
  ok: boolean;
  method: "automatic" | "deploy_hook" | "trigger_file" | "manual";
  message: string;
}

export interface ClientFeedbackDiagnostics {
  version: string;
  build_id: string;
  platform: string;
  update_method: string;
  arch: string;
  node: string;
  uptime_hours: number;
  window_days: number;
  issues: Array<{
    fingerprint: string;
    source?: string;
    kind?: string;
    level?: string;
    route?: string | null;
    status?: number | null;
    count?: number;
    last_seen?: string;
  }>;
  issues_omitted?: number;
}

export interface ClientFeedbackPreview {
  destination: "service" | "github";
  diagnostics: ClientFeedbackDiagnostics;
}

export interface ClientFeedbackResponse {
  ok: boolean;
  method: "service" | "github";
  id?: string | null;
  /** github: the prefilled new-issue URL to open; service failure: the same fallback. */
  url?: string;
  message?: string;
  error?: string;
}

export interface ClientAppleHealthConfig {
  available: boolean;
  install_url: string | null;
  shortcut_name: string | null;
  help_url: string;
  pairing_available: boolean;
}

export interface ClientAppleHealthConnection {
  id: number;
  label: string;
  shortcut_version: string | null;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  status: "connected" | "expired" | "revoked";
}

export interface ClientAppleHealthConnectionsResponse {
  connections: ClientAppleHealthConnection[];
}

export interface ClientAppleHealthPairingResponse {
  id: number;
  code: string;
  label: string;
  shortcut_version: string | null;
  created_at: string;
  expires_at: string;
}

export interface ClientAppleHealthConnectionRevokeResponse {
  ok: true;
  id: number;
}

/** A signed-in browser (src/routes/auth.ts). Never carries a secret. */
export interface ClientAuthDevice {
  id: number;
  name: string;
  kind: string;
  created_at: string;
  last_seen_at: string;
  user_agent_summary: string | null;
  current: boolean;
  has_passkey: boolean;
}

export interface ClientAuthStatus {
  auth_required: boolean;
  method: "master" | "session" | "open";
  device: ClientAuthDevice | null;
  /** A connector consent page (same-origin path) this signed-in browser was on its way to. */
  oauth_resume?: string | null;
}

/** A passkey a sign-out would remove, as its confirm sheet names it. */
export interface ClientAuthPasskeyLabel {
  id: number;
  name: string;
}

/** A connected AI app a sign-out would disconnect, as its confirm sheet names it. */
export interface ClientAuthAppLabel {
  id: number;
  name: string;
}

export interface ClientAuthDevicesResponse {
  /**
   * Each device also names the passkeys signing it out removes and the AI apps it
   * connected, which signing it out from here disconnects ([] for this device).
   */
  devices: Array<
    ClientAuthDevice & {
      revoke_removes_passkeys: ClientAuthPasskeyLabel[];
      revoke_disconnects_apps: ClientAuthAppLabel[];
    }
  >;
  current_device_id: number | null;
  /** The passkeys "Sign out other devices" removes. */
  revoke_others_removes_passkeys: ClientAuthPasskeyLabel[];
  /** The AI apps "Sign out other devices" disconnects (the ones those devices connected). */
  revoke_others_disconnects_apps: ClientAuthAppLabel[];
}

export interface ClientAuthPasskeysResponse {
  rp_id?: string | null;
  user_id?: string | null;
  passkeys: Array<{
    id: number;
    credential_id?: string;
    name: string;
    device_id: number | null;
    this_device: boolean;
    created_at: string;
    last_used_at: string | null;
  }>;
}

/** POST /api/auth/pairing-codes — "XXXX-XXXX", single use, ten minutes. */
export interface ClientAuthPairingCode {
  code: string;
  expires_at: string;
}

/**
 * POST /api/auth/resource-link — the path with a two-minute, one-path `?sig=`;
 * POST /api/auth/calendar-link — `/api/plan.ics?feed=…`, the calendar subscription.
 * With sign-in off, the path comes back as it was.
 */
export interface ClientAuthLink {
  ok: boolean;
  url?: string;
  expires_in_sec?: number;
  error?: string;
}

/** GET /api/auth/mcp-clients — connected AI apps (per-app keys + OAuth grants), never a key. */
export interface ClientMcpClientRow {
  id: number;
  name: string;
  kind: "token" | "oauth";
  created_at: string;
  last_used_at: string | null;
  /** OAuth: the host of the redirect URI the grant was approved for. */
  redirect_host: string | null;
  /** The device that made the key / approved the grant; null under the master token. */
  device_name: string | null;
}

export interface ClientMcpClientsResponse {
  auth_required: boolean;
  mcp_url: string | null;
  oauth_available: boolean;
  /** Why apps cannot sign in here: a plain-http address, or https at an untrusted proxy. */
  oauth_unavailable_reason?: "insecure_origin" | "untrusted_proxy" | null;
  clients: ClientMcpClientRow[];
}

/** POST /api/auth/mcp-clients — the new key, returned this once. */
export interface ClientMcpClientCreated {
  ok: boolean;
  error?: string;
  client?: ClientMcpClientRow;
  token?: string;
  mcp_url?: string | null;
  oauth_available?: boolean;
  oauth_unavailable_reason?: "insecure_origin" | "untrusted_proxy" | null;
}

export interface ClientAuthMutation {
  ok: boolean;
  error?: string;
  device?: ClientAuthDevice;
  signed_out?: boolean;
  revoked?: number;
}

export interface ClientRouteTask {
  key: string;
  label: string;
}

/** Why a provider is sitting out, and until when. Null when it is available. */
export interface ClientAgentAvailability {
  state: string;
  detail: string | null;
  resets_at: string | null;
  hold_until: string | null;
  window: string | null;
}

export interface ClientAgentInfo {
  name?: string;
  description?: string | null;
  /** Display name for the first-run provider tile ("Claude", "ChatGPT", "Google", "Grok"); null when unset. */
  label?: string | null;
  /** The plain plan line under that name ("Claude Pro or Max"); null for a non-provider (the offline stub). */
  plan?: string | null;
  can_login?: boolean;
  installable?: boolean;
  enabled?: boolean;
  env_ok?: boolean;
  usable?: boolean;
  present?: boolean;
  configured?: boolean | null;
  /** Positively signed in (configured === true and installed) — never inferred from an undetectable login. */
  signed_in?: boolean;
  /** The login probe is still answering (a cold server): `configured` reads null meanwhile; ask again shortly. */
  login_checking?: boolean;
  availability?: ClientAgentAvailability | null;
  /** Provider-reported usage buckets from the status probe (agy's /quota); [] when unreported. */
  quota?: { group: string; window: string; remaining_fraction: number; reset_time: string | null }[];
  auth_state?: string | null;
  default_model?: string | null;
  models?: string[];
  error?: string | null;
  [key: string]: unknown;
}

export type ClientAgentConfig = ClientAgentInfo[];

export interface ClientSettings {
  onboarded?: boolean;
  /** The first-run welcome exchange with the coach happened (POST /api/welcome). */
  coach_welcomed?: boolean;
  enrich_enabled?: boolean;
  art_enabled?: boolean;
  proactive_enabled?: boolean;
  /** Weekly + protective meal-plan drafts without being asked (default off). */
  meal_plan_auto_draft?: boolean;
  research_enabled?: boolean;
  bg_ops_enabled?: boolean;
  update_check_enabled?: boolean;
  /** Opt-in weekly anonymous usage ping (default off). */
  usage_ping_enabled?: boolean;
  garmin_last_sync_at?: string | null;
  garmin_last_sync_status?: string | null;
  garmin_export_strength?: boolean;
  /** Athlete-facing run distance and pace: km (min/km) or mi (min/mile). */
  run_units?: "km" | "mi";
  /** Athlete-facing bodyweight and loads: lb or kg. Stored weights stay lb; the server's prose already speaks this unit. */
  weight_units?: "lb" | "kg";
  /** How the units were set (DERIVED in the route): the person's choice, the first-run device guess, or untouched (null). */
  units_source?: "explicit" | "detected" | null;
  /** Last strength write-back ATTEMPT (landed or not), and its one-line result. */
  garmin_last_export_attempt_at?: string | null;
  garmin_last_export_status?: string | null;
  /**
   * Nights in the last week no source reported sleep for. DERIVED in the route, not a
   * settings column — it rides inside `settings` because that is the object the sync
   * surfaces already hold. Absent when it could not be computed.
   */
  garmin_sleep_gap_nights?: number | null;
  agent_strategy?: string;
  agent_order?: string[];
  disabled_agents?: string[];
  agent_routes?: Record<string, string>;
  meal_prefs?: string | null;
  coach_day?: number;
  coach_hour?: number;
  time_zone?: string | null;
}

/**
 * One registered unit kind with the athlete's current choice (src/repo/display-words.ts
 * UNIT_REGISTRY). The Settings Units group renders one control per entry; `setting` is
 * the field a PUT /settings writes. A new kind arrives here with no client list to edit.
 */
export interface ClientUnitKind {
  kind: "distance" | "weight";
  setting: string;
  label: string;
  options: { value: string; words: string }[];
  default: string;
  value: string;
}

export interface ClientSettingsResponse {
  settings: ClientSettings;
  /** The units registry with the athlete's choices, registry order. */
  units?: ClientUnitKind[];
  agents: ClientAgentConfig;
  route_tasks: ClientRouteTask[];
  research_auto_eligible?: boolean;
  /** The disk provider CLIs install onto; `small` = a hosted volume that fits about one. */
  server_disk?: { platform: string; total_mb: number | null; small: boolean } | null;
}

/** POST /api/settings/units/detect: the first-run device hint's answer (src/repo/unit-system.ts). */
export interface ClientUnitsDetectResponse {
  /** True only when this hint set the units (a fresh install that never chose any). */
  applied: boolean;
  units: { distance: "km" | "mi"; weight: "lb" | "kg" };
  source: "explicit" | "detected" | null;
  settings: ClientSettings;
}

export interface ClientAgentStats {
  build_id?: string;
  runs?: number;
  ok_rate?: number | null;
  by_agent?: Array<Record<string, unknown>>;
  recent?: Array<Record<string, unknown>>;
  /** Where the agent layer stands now: the newest attempt decides (src/repo/agent-telemetry.ts). */
  current?: {
    state: "ok" | "failing" | "idle";
    last_ok_at: string | null;
    failing_since: string | null;
    error_class: string | null;
  };
  [key: string]: unknown;
}

export interface ClientBrainDecisionSummary {
  id: number;
  created_at?: string;
  effective_date?: string | null;
  kind: string;
  domain: string;
  summary: string;
  rationale?: string | null;
  status: string;
  autonomy_tier: string;
  reversible: boolean;
  latest_verdict?: string | null;
  explanation?: string | null;
}

export interface ClientBrainToolCall {
  id: number;
  run_id: string;
  op: string;
  tool: string;
  args_summary?: string | null;
  rows_returned?: number | null;
  latency_ms?: number | null;
  status?: string | null;
  created_at: string;
}

export interface ClientBrainConferenceDiagnostics {
  jobs?: number;
  /** Compatibility aggregate: complete plus useful degraded/incomplete results. */
  successful?: number;
  complete_successful?: number;
  useful_degraded_or_incomplete?: number;
  degraded?: number;
  incomplete?: number;
  [key: string]: unknown;
}

export interface ClientBrainDiagnosticsMetrics {
  conferences?: ClientBrainConferenceDiagnostics;
  [key: string]: unknown;
}

export interface ClientBrainDiagnostics {
  metrics?: ClientBrainDiagnosticsMetrics;
  decisions: ClientBrainDecisionSummary[];
  tool_calls: ClientBrainToolCall[];
}

export interface ClientAgentCliUpdateStatus {
  running?: boolean;
  status?: string;
  agents?: string[];
  started_at?: string | null;
  finished_at?: string | null;
  error?: string | null;
  stdout_tail?: string;
  stderr_tail?: string;
  result?: unknown;
}

export interface ClientAgentProbeResponse extends ClientOkResponse {
  ok: boolean;
  version?: string | null;
  model_current?: string | null;
  update_available?: boolean | null;
}

export interface ClientAgentModelsResponse extends ClientOkResponse {
  ok: boolean;
  models: string[];
}

export interface ClientArtManifestResponse {
  ready: string[];
  enabled: boolean;
}

export interface ClientArtVersionsResponse {
  versions: Record<string, number>;
}

export interface ClientArtStateResponse extends ClientArtManifestResponse, ClientArtVersionsResponse {}

export interface ClientArtRegenerateResponse extends ClientOkResponse {
  regenerated?: boolean;
  version?: number;
  reason?: "cooldown" | "in_flight";
}

export interface ClientArtUsageTotals {
  images_generated: number;
  canonicalize_calls: number;
  reused: number;
  failed: number;
  est_cost_usd: number;
  est_saved_usd: number;
}

export interface ClientArtCircuitState {
  open: boolean;
  consecutive_failures: number;
  retry_at: string | null;
  next_cooldown_ms: number;
  last_error_code: string | null;
  last_failure_at: string | null;
}

export interface ClientArtHealth {
  last_success_at: string | null;
  last_failure_at: string | null;
  failures_7d: number;
  last_error_code: string | null;
  circuit: ClientArtCircuitState;
}

export interface ClientArtStatsResponse {
  health: ClientArtHealth;
  art_enabled: boolean;
  gemini_configured: boolean;
  enabled_at: string | null;
  since_enabled: ClientArtUsageTotals;
  all_time: ClientArtUsageTotals;
  cached_assets: number;
  aliases: number;
}

// GET /api/profile/movement-considerations — lasting, painless conditions the athlete
// stated; null when none. Read-only in the PWA (chat is the setter).
export interface ClientMovementConsiderations {
  items: Array<{
    label: string;
    detail?: string;
    wants_addressed: boolean;
    source: "athlete" | "chat" | "onboard";
    stated_on: string;
  }>;
}

export interface ClientProfile {
  id?: number;
  name?: string | null;
  age?: number | null;
  sex?: string | null;
  birthdate?: string | null;
  height_in?: number | null;
  weight_lb?: number | null;
  goal_weight_lb?: number | null;
  goal_date?: string | null;
  goal_mode?: "lose" | "maintain" | "gain" | null;
  start_weight_lb?: number | null;
  start_date?: string | null;
  goal_bodyfat_pct?: number | null;
  primary_discipline?: "strength" | "endurance" | "hybrid" | string | null;
  endurance_sport?: string | null;
  endurance_goal?: ClientEnduranceGoal | null;
  training_intent_json?: string | null;
  about_me?: string | null;
  home_location?: string | null;
  family_prefs?: string | null;
  smoking?: number | null;
  bp_treated?: number | null;
  statin?: number | null;
  [key: string]: unknown;
}

export type ClientJourneyPhaseKind = "cut" | "maintenance" | "diet_break" | "reverse" | "gain" | string;
export type ClientJourneyPhaseStatus = "proposed" | "active" | "completed" | "discarded" | string;
export type ClientJourneyMilestoneKind =
  | "weight_loss"
  | "goal_progress"
  | "goal_reached"
  | "bodyfat_band"
  | "bodyfat_goal"
  | string;

export interface ClientJourneyPhase {
  id?: number;
  kind: ClientJourneyPhaseKind;
  start_date?: string | null;
  end_date?: string | null;
  start_weight_lb?: number | null;
  target_weight_lb?: number | null;
  start_bodyfat_pct?: number | null;
  target_bodyfat_pct?: number | null;
  planned_rate_lb_wk?: number | null;
  status?: ClientJourneyPhaseStatus;
  reason?: string | null;
  source?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  [key: string]: unknown;
}

export interface ClientJourneyTransitionSuggestion {
  kind: ClientJourneyPhaseKind;
  reason: string;
  start_date: string;
  target_weight_lb: number | null;
  target_bodyfat_pct: number | null;
  planned_rate_lb_wk: number | null;
}

export interface ClientJourneyMilestone {
  id: string;
  kind: ClientJourneyMilestoneKind;
  label: string;
  detail: string | null;
  achieved_date: string | null;
  achieved_at: string | null;
  value: number | null;
  priority: number;
}

export interface ClientRecompositionRead {
  as_of: string;
  stage: {
    kind: "early_cut" | "mid_cut" | "leaning_out" | "stabilizing" | "maintenance" | "lean_gain" | "uncertain" | string;
    label: string;
    confidence: "low" | "medium" | "high" | string;
    basis: string[];
  };
  progress: {
    start_weight_lb: number | null;
    current_weight_lb: number | null;
    goal_weight_lb: number | null;
    lost_lb: number | null;
    remaining_lb: number | null;
    progress_fraction: number | null;
    robust_trend_lb_wk: number | null;
    target_rate: { low: number; ideal: number; high: number } | null;
    timeline: {
      earliest_weeks: number;
      likely_weeks: number;
      latest_weeks: number;
      confidence: "low" | "medium" | "high" | string;
      includes_stabilization: boolean;
    } | null;
  };
  scale: { state: string; line: string };
  muscle: { state: string; evidence: string[] };
  fuel: { state: string; evidence: string[] };
  action: {
    kind: string;
    status: "active" | "settling" | "recommended" | "holding" | string;
    label: string;
    kcal_delta: number | null;
    carb_forward: boolean;
    training_directive: string;
    autonomy: string;
    effective_boundary: string | null;
    line: string;
  };
  line: string;
  reassurance: string | null;
  evidence_keys: string[];
}

export type ClientForwardTimelineKind =
  | "goal"
  | "phase"
  | "recheck"
  | "retest"
  | "rescan"
  | "milestone"
  | "block";

export interface ClientForwardTimelineWhen {
  date?: string | null;
  window?: { start: string; end: string } | null;
}

export interface ClientForwardTimelineEntry {
  id: string;
  kind: ClientForwardTimelineKind;
  when: ClientForwardTimelineWhen;
  label: string;
  detail: string | null;
  basis: string;
}

export interface ClientJourneyRead {
  profile: {
    start_weight_lb: number | null;
    start_date: string | null;
    goal_weight_lb: number | null;
    goal_bodyfat_pct: number | null;
    goal_mode: string | null;
  } | null;
  body_fat: {
    body_fat_pct?: number | null;
    source?: string | null;
    date?: string | null;
    [key: string]: unknown;
  } | null;
  active_phase: ClientJourneyPhase | null;
  proposed_phases: ClientJourneyPhase[];
  transition_suggestion: ClientJourneyTransitionSuggestion | null;
  milestones: ClientJourneyMilestone[];
  leanness_rate?: unknown;
  recomposition: ClientRecompositionRead;
  goal_consistency: ClientGoalConsistencyRead;
}

// Profile goal (weight/date) vs the active journey phase (target/end date), reported
// in words (src/repo/goal-consistency.ts). A read only: neither side is overwritten.
export interface ClientGoalDisagreement {
  field: "goal_weight" | "goal_date" | "active_phases";
  profile_value: number | string | null;
  phase_value: number | string | null;
  words: string;
}

export interface ClientGoalConsistencyRead {
  consistent: boolean;
  goal: { weight_lb: number | null; date: string | null } | null;
  active_phase: {
    id: number;
    kind: string;
    target_weight_lb: number | null;
    end_date: string | null;
    heads_to_goal: boolean;
  } | null;
  active_phase_count: number;
  disagreements: ClientGoalDisagreement[];
  summary: string | null;
}

export interface ClientGoalCheck {
  target_kcal?: number | null;
  target_protein_g?: number | null;
  message?: string | null;
  goal_mode?: string | null;
  expenditure?: ClientExpenditureEstimate | null;
  [key: string]: unknown;
}

export interface ClientPlanItem {
  id?: number;
  kind?: "strength" | "cardio" | string | null;
  exercise?: string | null;
  sets?: number | null;
  rep_low?: number | null;
  rep_high?: number | null;
  target_weight?: number | null;
  target_seconds?: number | null;
  notes?: string | null;
  interval_json?: unknown;
  [key: string]: unknown;
}

export interface ClientPlanDay {
  id?: number;
  day_number: number;
  name: string;
  focus?: string | null;
  // 'training' (default) | 'rest'. A rest day is a real day in the week carrying
  // ZERO items — the emptiness is the prescription, not a day the athlete forgot
  // to fill in.
  day_type?: "training" | "rest";
  // A single grounded "why this session" line (repo/plan-day-purpose.ts, via getPlanWithPurpose)
  // tying the day to the active strength block/endurance goal. Absent — never
  // a fabricated fallback — whenever the program state can't ground one.
  purpose?: string | null;
  // True when stored item order differs from effect order (compounds → accessories
  // → finishers → cardio). The Plan gallery offers a quiet "Order for effect".
  out_of_order?: boolean;
  items: ClientPlanItem[];
  [key: string]: unknown;
}

export type ClientPlanWeekStatus = "done" | "today" | "upcoming" | "rest" | "open";
export type ClientPlanWeekRole = "strength" | "endurance" | "rest" | "empty";

export interface ClientPlanWeekPlanDay {
  day_number: number;
  name: string;
  focus: string | null;
  purpose: string | null;
  day_type: "training" | "rest";
  role: ClientPlanWeekRole;
  out_of_order: boolean;
  /** Today's cell only: the weekday map's day, when today's selection adapted to another. */
  swapped_from?: { day_number: number; name: string };
  /**
   * One server-authored, athlete-facing line saying why this day differs from its usual
   * slot ("Push B today — the run is already in. Lower moves to Friday." / "Lower, lighter
   * — taper week." / "Trip day — lift if you can, skip it freely."). One per cell, in the
   * priority swap/after_run > moved > taper > trip. Print `text` verbatim (escHtml).
   */
  note?: ClientPlanWeekNote | null;
}

export type ClientPlanWeekNoteKind = "swap" | "moved" | "taper" | "trip" | "after_run";

export interface ClientPlanWeekNote {
  kind: ClientPlanWeekNoteKind;
  text: string;
}

export interface ClientPlanWeekSession {
  id: number;
  title: string;
  date: ISODateString | string;
  /** Finish tapped. Today's open session rides a "today" cell, never a done one. */
  finished?: boolean;
}

export interface ClientPlanWeekRun {
  kind: string;
  label: string;
  status: "open" | "completed";
  suggested_date: ISODateString | string | null;
  completion_date: ISODateString | string | null;
  // Prescribed distance, or the logged distance once completed.
  km: number | null;
  /** What the week planned for it, where this morning's read or the log says something else. */
  planned_km?: number;
  /** An open run the day read rested: no run is prescribed today. */
  rested?: true;
}

/** The week so far, in counts — the grounding for the strip's one spoken line. */
export interface ClientPlanWeekProgress {
  lift_days_done: number;
  lift_days_planned: number | null;
  runs_done: number;
  run_km: number;
  longest_run_km: number | null;
  runs_open: { kind: string; label: string; suggested_date: ISODateString | string | null; weekday: string | null }[];
  prs: number;
  line: string | null;
}

export interface ClientPlanWeekDay {
  date: ISODateString | string | null;
  weekday: string | null;
  dow: number | null;
  status: ClientPlanWeekStatus;
  plan_day: ClientPlanWeekPlanDay | null;
  session: ClientPlanWeekSession | null;
  run: ClientPlanWeekRun | null;
  hard: boolean;
  /** Inside a trip (a context event): where he is that date, else null. */
  travel: { title: string; location: string | null } | null;
  /**
   * What the day achieved, decided on the server (plan-week-outcome.ts); optional because a
   * week cached before these fields existed lacks them until it revalidates.
   * `plan_done`: the day's plan is all in (the tick). `extra`: work logged beyond the plan.
   * `missed`: a past day's plan not all done (a neutral fade). `activity`: a logged non-run
   * activity (the diamond), by load family.
   */
  plan_done?: boolean;
  extra?: boolean;
  missed?: boolean;
  activity?: { family: string; label: string } | null;
  /** A cross-training day still ahead with nothing else on it, in the server's one label. */
  cross?: { label: string; short: string };
  /** Today's cell only: the day read's suggestion, from the one strength line. */
  suggestion?: { kind: "easy" | "rest"; label: string; caveat: string | null };
}

/**
 * Today's lift in one server-owned line (src/repo/today-strength-line.ts). The Brief,
 * the Session header, the Plan week strip and the Train overview print `text` and
 * `caveat` verbatim, so one morning reads as one answer everywhere.
 */
export interface ClientTodayStrengthLine {
  /** Something they may do today instead ("Ski day if there's snow. If not, Upper."), under the line. */
  maybe?: { id: number; text: string };
  date: ISODateString | string;
  day_number: number | null;
  /** The plan day's NAME ("Pull"), or "Pull, reshaped" when most slots moved. */
  title: string | null;
  focus: string | null;
  role: ClientPlanWeekRole | null;
  state: "not_started" | "in_progress" | "logged" | "rest_day" | "no_lift" | "none";
  /**
   * A rest/easy read, carried as a caveat on the plan day — never a replacement title.
   * Null once the athlete chose today's session (`open_session.chosen`); the read then
   * survives only in `caveat`, in "you chose to train" words.
   */
  suggestion: "easy" | "rest" | null;
  /** The suggestion in a few words beside the name ("lighter today"). */
  suggestion_label?: string | null;
  caveat: string | null;
  run_in: { km: number | null } | null;
  reshaped: boolean;
  /** The plan day's own movements when reshaped — the original list, one tap away. */
  original: string[];
  text: string;
}

/**
 * Today's open session (src/repo/open-session.ts): the date's active composition and its
 * unfinished session row, whatever its set count; null when nothing is prepared or the
 * session is finished. Every surface that offers Start/Continue prints `label` verbatim.
 */
export interface ClientOpenSession {
  daily_session_id: number;
  session_id: number;
  source: "adaptive_plan" | "agent_suggest" | "manual_plan" | "athlete_override";
  plan_day_id: number | null;
  /** The session's display name (a typed title verbatim, a plan day by its NAME). */
  title: string;
  set_count: number;
  /** Logged sets, a duration, notes, feedback or a linked activity. */
  started: boolean;
  /** The athlete picked it; a chosen session is never "rest suggested". */
  chosen: boolean;
  action: "start" | "continue";
  /** "Start <title>" / "Continue <title>" ("… your session" for the empty Open session). */
  label: string;
}

/** The session that owns a date, carried on a daily-session conflict so the client can open it. */
export interface ClientDailySessionOwner {
  daily_session_id: number | null;
  session_id: number;
  source: "adaptive_plan" | "agent_suggest" | "manual_plan" | "athlete_override" | null;
  title: string;
  set_count: number;
  started: boolean;
}

/**
 * A coded daily-session refusal (prepare/discard). `error` is a sentence for a person;
 * the machine detail is `code` and `owner`. Every ownership conflict carries the owner the
 * client opens instead: `expected_active_id = owner.daily_session_id` opens it, or — an
 * owner with `daily_session_id: null` is a session logged outside any composition — a
 * plain prepare (no `replace`, no fingerprint) adopts that same session.
 */
export interface ClientDailySessionError {
  ok: false;
  code: string;
  error: string;
  /** daily_session_preview_stale: the fresh preview to show before Start. */
  preview?: ClientDailySessionPreview;
  /**
   * Always on daily_session_active_changed / daily_session_changed / daily_session_locked.
   * On daily_session_missing only when a session row still holds the date; absent there,
   * the date is free and a plain prepare starts a new session.
   */
  owner?: ClientDailySessionOwner;
}

export interface ClientDailySessionDiscardRequest {
  date: ISODateString | string;
  /** The active composition being discarded; a different active one is a 409 conflict. */
  expected_active_id: number;
}

export type ClientDailySessionDiscardResponse =
  | { ok: true; date: ISODateString | string; discarded: true; daily_session_id: number; session_id: number }
  | ClientDailySessionError;

/** Connected Plan-tab week: calendar Mon–Sun when schedules map, else template order. */
export interface ClientPlanWeek {
  as_of: ISODateString | string;
  week_start: ISODateString | string;
  days: ClientPlanWeekDay[];
  summary: string | null;
  progress: ClientPlanWeekProgress;
  layout: { clean: boolean; suggestion: string | null };
  schedule: {
    lift_days: string[];
    lift_days_source: "stated" | "observed" | null;
    run_days: string[];
  };
  strength_line?: ClientTodayStrengthLine | null;
  /** The athlete's run units (settings.run_units); the server's word, so a header never guesses km. */
  run_units?: "km" | "mi";
  /** Plan days displaced this week that no later weekday could take, each with one server sentence (printed verbatim). */
  unplaced?: ClientPlanWeekUnplaced[];
}

export interface ClientPlanWeekUnplaced {
  day_number: number;
  name: string;
  text: string;
}

/** One lift day ahead in the Program look-ahead (GET /api/plan/look-ahead). */
export interface ClientPlanLookAheadLift {
  /** The plan day's NAME. Today's row prints the strength line instead. */
  title: string;
  focus: string | null;
  /** The plan day's first movements, in plan order. */
  lifts: string[];
  /** How many more movements the day holds. */
  more: number;
  /** Logged already (today's row only). */
  done: boolean;
  /** `order` mode only: the plan day's exercises with their next prescription. */
  exercises?: import("./day-detail.js").DayDetailExercise[];
}

export interface ClientPlanLookAheadRun {
  kind: string;
  label: string;
  /** Always km; the client prints the athlete's run units. */
  km: number | null;
  done: boolean;
}

export interface ClientPlanLookAheadDay {
  date: ISODateString | string;
  weekday: string;
  today: boolean;
  lift: ClientPlanLookAheadLift | null;
  run: ClientPlanLookAheadRun | null;
  rest: boolean;
  hard: boolean;
  /** A cross-training day's one label, when nothing else is on the day. */
  cross?: string;
}

export interface ClientPlanLookAheadMarker {
  kind: "race_build" | "recovery" | "deload";
  word: string;
  note: string | null;
}

export interface ClientPlanLookAheadWeek {
  week_start: ISODateString | string;
  label: "This week" | "Next week";
  markers: ClientPlanLookAheadMarker[];
  days: ClientPlanLookAheadDay[];
}

/** The Program landing's read-only look-ahead: today through the end of next week. */
export interface ClientPlanLookAhead {
  as_of: ISODateString | string;
  mode: "calendar" | "order" | "empty";
  run_units: "km" | "mi";
  strength_line: ClientTodayStrengthLine | null;
  weeks: ClientPlanLookAheadWeek[];
  /** `order` mode: the lifting days in the order they come round, the next first. */
  order: ClientPlanLookAheadLift[];
}

export interface ClientExercise {
  id?: number;
  name: string;
  muscle_group?: string | null;
  mode?: "reps" | "timed" | string | null;
  cues?: string | null;
  constraint_note?: string | null;
  /** The last date this lift was logged, or null when it never was. */
  last_logged?: string | null;
  /** What this movement's log row asks for (server-derived unless stated). */
  input?: ClientExerciseInput | null;
  input_profile?: string | null; // stated override: loaded | bodyweight | mobility
  per_side?: number | null;
}

export interface ClientExerciseDetail extends ClientExercise {
  history?: unknown[];
  progress?: unknown;
  // The optional imported how-to layer. null whenever the guide library has not
  // been imported, or nothing matched this movement confidently.
  guide?: ClientExerciseGuide | null;
  // The parked low-confidence candidate, present only while no guide is linked — the
  // detail sheet's quiet yes/no.
  guide_suggestion?: ClientExerciseGuideSuggestion | null;
  // The cached generated how-to (setup/move/feel/avoid), null when none was ever
  // written; `explanation_stale` asks the sheet to revalidate it in the background.
  explanation?: { setup: string; move: string; feel: string; avoid?: string } | null;
  explanation_stale?: boolean;
  /** An agent's read of what the lift is (pull-only; null before the first read). Informs no card. */
  profile?: ClientExerciseProfile | null;
}

/**
 * The agent's profile of one lift (repo/exercise-profile.ts). It fills gaps the curated tables
 * leave and never overrides them: `disagrees_with_curated` is true where it contradicts a
 * curated answer, in which case it is stored but not applied.
 */
export interface ClientExerciseProfile {
  pattern: string | null;
  region: string | null;
  primary_group: string | null;
  secondary: Array<{ group: string; share: number }>;
  length_bias: "lengthened" | "mid" | "shortened" | null;
  compound: boolean | null;
  confidence: "high" | "medium" | "low";
  source: "agent" | "user";
  agent: string | null;
  rules_version: number;
  classified_at: string | null;
  disagrees_with_curated: boolean;
  disagreements: Array<"pattern" | "region" | "primary_group" | "secondary">;
  stored_group_differs: boolean;
}

/** One imported instruction guide (free-exercise-db, public domain). */
export interface ClientExerciseGuide {
  guide_id: string;
  name: string;
  level: string | null;
  mechanic: string | null;
  force: string | null;
  equipment: string | null;
  category: string | null;
  primary_muscles: string[];
  secondary_muscles: string[];
  instructions: string[];
  /** Demonstration frames, in order: start, then finish. */
  images: Array<{ index: number; url: string }>;
  match_confidence: string | null;
  source: string;
  license: string;
  source_url: string | null;
}

export interface ClientExerciseGuideStatus {
  imported: boolean;
  guides: number;
  linked: number;
  suggested: number;
  exercises_with_guide: number;
  images_cached: number;
  source: string;
  license: string;
  source_url: string;
  imported_at: string | null;
}

export interface ClientExerciseGuideSuggestion {
  exercise: string;
  guide_id: string;
  guide_name: string;
  confidence: string;
}

export type ClientExerciseGuideImportResponse =
  | {
      ok: true;
      source: string;
      license: string;
      source_url: string;
      /** true when the metadata was reused from the local cache rather than re-fetched. */
      cached: boolean;
      records: number;
      /** Upstream rows the id/name/instructions filter discarded — normally 0. */
      dropped: number;
      stored: number;
      linked: number;
      unmatched: number;
      suggested: ClientExerciseGuideSuggestion[];
      images_fetched: number;
    }
  | { ok: false; error: string };

export interface ClientExerciseGuideAttachResponse {
  ok: boolean;
  error?: string;
}

export interface ClientExerciseExplanation {
  ok?: boolean;
  cached?: boolean;
  explanation?: string | null;
  text?: string | null;
  error?: string | null;
}

export interface ClientLoggedSet {
  id: number;
  exercise_id?: number;
  exercise: string;
  weight?: number | null;
  reps?: number | null;
  rir?: number | null;
  duration_sec?: number | null;
  est_1rm?: number | null;
  created_at?: string;
  /** The idempotency key it was sent under (the outbox item's id), on the day's own session read. */
  client_key?: string;
  [key: string]: unknown;
}

export interface ClientExerciseVariation {
  name: string;
  pattern: string;
  equipment: string;
  why: string;
}

export interface ClientMovementToleranceReadiness {
  movement_key: string;
  movement_name: string;
  pain_free_exposures: number;
  /** How many of those the athlete actually spoke for (the rest were inferred). */
  stated_pain_free_exposures: number;
  /**
   * Every pain-free exposure came from training the movement quietly. Real evidence,
   * but not a confirmation — surfaces must word it as "tolerated in training … no
   * word from you yet", never as a clearance.
   */
  inferred_only: boolean;
  trial_ready: boolean;
  last_observed_on: ISODateString | string;
}

export interface ClientTrainingSymptom {
  id: number;
  source_session_id: number | null;
  source_kind: string;
  /** The SHORT derived grouping label. */
  area_text: string;
  /** The athlete's own latest words, verbatim. Null for rows predating capture. */
  report_text: string | null;
  status: "active" | "resolved";
  onset_on: ISODateString | string;
  last_reported_on: ISODateString | string;
  resolved_on: ISODateString | string | null;
  recurrence_count: number;
  legacy_unconfirmed: boolean;
  /** How live the watch is — refreshed by their words OR by quiet training. */
  freshness: "acute_movement_brake" | "hold_easy_recheck" | "stale_needs_recheck";
  /** The last day the athlete themselves said something about it. */
  last_stated_on: ISODateString | string;
  /** How current their own account is. Silence never makes this fresher. */
  stated_freshness: "acute_movement_brake" | "hold_easy_recheck" | "stale_needs_recheck";
  /** 'systemic' names no place and never gates a movement. */
  scope: "area" | "systemic";
  relevant_pain_free_exposures: number;
  trial_ready: boolean;
  trial_ready_scope: "movement";
  movement_readiness: ClientMovementToleranceReadiness[];
  // Only the batched `?movements=` relevance read fills this: which of the
  // requested movement names this symptom plausibly loads.
  relevant_movements?: string[];
}

export type ClientExerciseSymptomObservationOutcome = "pain_present" | "pain_free";

export interface ClientExerciseSymptomObservationResponse {
  ok: true;
  date: ISODateString | string;
  session_id: number;
  exercise: {
    id: number;
    name: string;
    muscle_group: string | null;
  };
  outcome: ClientExerciseSymptomObservationOutcome;
  symptom: ClientTrainingSymptom;
}

export interface ClientTrainingSession {
  id: number;
  date?: ISODateString;
  name?: string | null;
  notes?: string | null;
  finished_at?: string | null;
  sets?: ClientLoggedSet[];
  daily_session?: ClientDailySessionComposition | null;
  skipped?: unknown[];
  strength_journey_movement?: {
    exercise: string;
    current_est_1rm: number;
    current_date: ISODateString | string;
    capacity_delta_lb: number;
    gap_closed_lb: number;
  } | null;
  /** Finish only (sessionSummary): counts, and the tonnage said in the athlete's weight unit. */
  summary?: {
    sets: number;
    exercises: number;
    tonnage: number;
    /** "12,450 lb" / "5,647 kg"; null with nothing loaded. Print this, never `tonnage` + a unit. */
    tonnage_words: string | null;
    skipped: number;
  };
  [key: string]: unknown;
}

export interface ClientDailySessionReach {
  weight?: number | null;
  reps?: number | null;
  note?: string | null;
  amrap?: boolean;
}

export interface ClientDailySessionItem extends ClientSessionSuggestionItem {
  position: number;
  warmup_sets?: number | null;
  superset_group?: number | null;
  /**
   * The template movement this slot used to hold, when the envelope moved the work
   * off a still-recovering group and pointed the slot at other work from the
   * athlete's own plan. Absent on an ordinary item.
   */
  substitution_for?: string | null;
  // Present on a reach top-set item (and on an assisted/bodyweight AMRAP host).
  // Athlete-facing `note` is authored on the server; the client only labels "Reach".
  reach?: ClientDailySessionReach | null;
  // Present on an agent-composed one-set top set: the lift whose block it leads.
  top_set_of?: string | null;
  // "recovery" while a running recovery week eases this lift: the card says nothing about
  // the dose it replaced, and the session's `eased_line` says why once.
  eased?: "recovery";
}

export interface ClientDailySessionComposition {
  id: number;
  version: number;
  session_id: number;
  date: ISODateString | string;
  source: "adaptive_plan" | "agent_suggest" | "manual_plan" | "athlete_override";
  status: "active" | "superseded";
  plan_day_id: number | null;
  title: string | null;
  focus: string | null;
  why: string | null;
  est_minutes: number | null;
  /** Optional work beside the card: never an item, never counted. */
  balance_work?: import("./brief-asks.js").OptionalBalanceWork;
  items: ClientDailySessionItem[];
  /** The one line a session eased by a recovery week says above its lifts; absent otherwise. */
  eased_line?: string;
  constraints: unknown;
  provenance: unknown;
  /** The normalized daily-decision context that authored this accepted composition, when available. */
  decision?: {
    policy_version: string;
    input_fingerprint: string;
    kind: "train" | "easy" | "rest";
    baseline_kind: "train" | "easy" | "rest";
    train_anyway: boolean;
  } | null;
  created_at: string;
  superseded_at: string | null;
}

export interface ClientDailySessionPrepareRequest {
  date: ISODateString | string;
  /**
   * Assertion-only cached composition check; when present, no source/session payload is
   * required and no write occurs. A stale id answers daily_session_changed (with the
   * current owner) or daily_session_missing (with the owner when a session row holds the
   * date, without one when the date is free). Omitted together with `replace` and
   * `expected_input_fingerprint`, the request is an OPEN: it never conflicts, and a date
   * that already has a session answers with that session (`reused`).
   */
  expected_active_id?: number;
  /** Compare-and-set token from the exact adaptive preview shown before Start. */
  expected_input_fingerprint?: string;
  source?: "adaptive_plan" | "agent_suggest" | "manual_plan" | "athlete_override";
  day_number?: number;
  agent_job_id?: number;
  session?: ClientSessionSuggestion;
  constraints?: unknown;
  provenance?: unknown;
  /** Explicit athlete choice to train despite the baseline read; recovery and pain caps still apply. */
  train_anyway?: boolean;
  replace?: boolean;
}

export interface ClientDailySessionPreview {
  date: ISODateString | string;
  source: "adaptive_plan";
  kind: "train" | "easy" | "rest";
  policy_version: string;
  input_fingerprint: string;
  title: string | null;
  focus: string | null;
  item_count: number;
  est_minutes: number | null;
  constraints: string[];
  primary_rationale: string;
  /** The composed doses Start would open (absent from an older cached read). */
  items?: Array<{
    exercise: string | null;
    kind: string | null;
    mode: string | null;
    sets: number | null;
    rep_low: number | null;
    rep_high: number | null;
    target_weight: number | null;
    target_seconds: number | null;
    note?: string | null;
    warmup_sets?: number | null;
    superset_group?: number | null;
    top_set?: unknown;
    reach?: unknown;
    eased?: "recovery";
  }>;
  /** The plan day this session is, and its own reason (absent from an older cached read). */
  plan_day_id?: number | null;
  why?: string | null;
  /** Set while a recovery week eases the session (the composed session's own line). */
  eased_line?: string | null;
  /** Every plan day at that week's dose, for a day picked while the phone is offline. */
  eased_days?: Array<{ day_number: number; items: NonNullable<ClientDailySessionPreview["items"]> }>;
}

export interface ClientDailySessionAthleteRead {
  learning: string;
  next_exposure: string | null;
}

export interface ClientDailySessionOutcomeRead {
  composition_id: number;
  session_id: number;
  date: ISODateString | string;
  status: "not_started" | "in_progress" | "completed";
  facts: unknown;
  athlete_read: ClientDailySessionAthleteRead | null;
}

export type ClientDailySessionPrepareResponse =
  | {
      ok: true;
      daily_session: ClientDailySessionComposition;
      session: ClientTrainingSession;
      reused: boolean;
    }
  | ClientDailySessionError;

export type ClientDailySessionItemsAppendResponse =
  | {
      ok: true;
      daily_session: ClientDailySessionComposition;
      session: ClientTrainingSession | null;
      session_id: number;
      added: ClientDailySessionItem[];
      skipped_duplicates: string[];
    }
  | ClientDailySessionError;

export type ClientDailySessionItemRemoveResponse =
  | {
      ok: true;
      date: ISODateString | string;
      removed: string;
      daily_session: ClientDailySessionComposition;
      session_id: number;
    }
  | ClientDailySessionError;

export interface ClientActivity {
  id: number;
  type?: string | null;
  text?: string | null;
  date?: ISODateString | null;
  created_at?: string;
  enrichment_status?: string | null;
  parsed_json?: unknown;
  [key: string]: unknown;
}

// One time-in-HR-zone bucket parsed from Garmin's `hr_zones_json`
// (`[{zone,secs,low_hr}]`) — the shape summed by `mergeHrZones` and rendered by the
// Today cardio/lately zone bars.
export interface ClientHrZone {
  zone: string;
  secs: number;
  low_hr?: number | null;
}

export interface ClientGarminActivity {
  id: number;
  source_id?: number | null;
  activity_id?: string | null;
  date?: ISODateString | string | null;
  type?: string | null;
  name?: string | null;
  duration_min?: number | null;
  distance_km?: number | null;
  avg_hr?: number | null;
  max_hr?: number | null;
  calories?: number | null;
  training_load?: number | null;
  training_effect?: number | null;
  aerobic_te?: number | null;
  anaerobic_te?: number | null;
  te_label?: string | null;
  avg_power?: number | null;
  vo2max?: number | null;
  session_id?: number | null;
  hr_zones?: ClientHrZone[] | null;
  exercise_sets?: Array<Record<string, unknown>> | null;
  [key: string]: unknown;
}

export interface ClientGarminDailyMetric {
  id: number;
  source_id?: number | null;
  date?: ISODateString | string | null;
  resting_hr?: number | null;
  hrv_ms?: number | null;
  body_battery?: number | null;
  stress_avg?: number | null;
  sleep_score?: number | null;
  sleep_hours?: number | null;
  calories_active?: number | null;
  calories_total?: number | null;
  vo2max?: number | null;
  training_readiness?: number | null;
  [key: string]: unknown;
}

export interface ClientGarminReconcileResponse extends ClientOkResponse {
  reconciled: number;
  sessions: ClientTrainingSession[];
}

/** What a Garmin sync finishes with: the `result` of its `garmin_sync` job. */
export interface ClientGarminSyncResult extends ClientOkResponse {
  ok: boolean;
  source_id?: number | null;
  days?: number;
  activities?: number;
  daily_metrics?: number;
  error?: string;
}

/** POST /api/garmin/export-backfill, as "Send again" reads it: how many sessions it queued. */
export interface ClientGarminExportBackfillResponse {
  ok: boolean;
  skipped?: string;
  enqueued?: number;
}

/**
 * POST /api/garmin/sync: the background sync it queued, or the one already running
 * (`joined`). The sync's own outcome is the job's `result` once it is `done`. The
 * result fields stay optional here for a server that still answered inline.
 */
export interface ClientGarminSyncResponse extends ClientGarminSyncResult {
  queued?: boolean;
  joined?: boolean;
  job_id?: number;
  job?: ClientAgentJob;
}

export interface ClientVolumeByMuscleRow {
  muscle_group: string;
  tonnage: number;
  sets: number;
  pct: number;
}

export interface ClientVolumeByMuscleResponse {
  days: number;
  total_tonnage: number;
  by_muscle: ClientVolumeByMuscleRow[];
}

export interface ClientTrainingCalendarCell {
  date: ISODateString | string;
  lifted: boolean;
  tonnage: number;
  sets: number;
  activity: boolean;
  level: number;
}

export interface ClientTrainingCalendarResponse {
  days: number;
  cells: ClientTrainingCalendarCell[];
}

export interface ClientGoalPacePoint {
  date: string;
  weight_lb: number;
}

export interface ClientGoalPaceLine {
  lb_wk: number | null;
  line: [ClientGoalPacePoint, ClientGoalPacePoint] | null;
}

export interface ClientGoalPaceResponse {
  points: ClientGoalPacePoint[];
  trend: ClientGoalPaceLine;
  needed: ClientGoalPaceLine;
  goal: { weight_lb: number | null; date: string | null };
  window_days: number;
  /**
   * The ONE weight-trend read (src/repo/weight-trend.ts): the rate, the ask, the on-pace
   * verdict and the sentence every weight surface prints, in the athlete's weight unit.
   * A chart draws `points`/`trend`/`needed`; it never re-judges the pace.
   */
  read?: import("./week-read.js").WeightTrendRead;
}

export interface ClientWeekWinsPr {
  exercise: string;
  label: string;
}

export interface ClientWeekWinsVolumeFilled {
  muscle: string;
  label: string;
}

export interface ClientWeekWinsResponse {
  prs: ClientWeekWinsPr[];
  trained_days_7: number;
  week_sets: number;
  volume_filled: ClientWeekWinsVolumeFilled[];
  pace: { status: "on" | "behind" | "fast" | null; label: string | null };
}

export type ClientRunZoneKey = "Z1" | "Z2" | "Z3" | "Z4" | "Z5";

export interface ClientRunZone {
  zone: ClientRunZoneKey;
  label: string;
  low_bpm: number;
  high_bpm: number;
  feel: string;
}

export interface ClientRunZones {
  available: boolean;
  max_hr: number | null;
  rest_hr: number | null;
  // "personal-model" is the RESOLVED answer — bands from this athlete's own
  // threshold. The rest are the population fallbacks it displaces.
  method: "personal-model" | "explicit" | "age" | "garmin-observed" | "garmin-zones" | null;
  reserve: boolean;
  zones: ClientRunZone[];
  note: string;
}

export interface ClientIntervalRep {
  reps: number;
  on: string;
  off: string;
  zone: ClientRunZoneKey;
}

export interface ClientRunPlanPrescription {
  day_number: number;
  label?: string | null;
  kind_label: "easy" | "long" | "quality";
  target_distance_km?: number | null;
  target_duration_min?: number | null;
  target_zone?: string | null;
  note?: string | null;
  day_name?: string | null;
  focus?: string | null;
  interval?: ClientIntervalRep[] | null;
  dose?: "short";
  planned_kind_label?: "easy" | "long" | "quality";
}

// This morning's call on today's quality or long run (src/repo/run-day-intensity.ts).
// Only `why` is athlete-facing; the codes are the machine register.
export interface ClientRunDayAdjustment {
  date: ISODateString | string;
  planned_kind: "easy" | "long" | "quality";
  planned_dose: "full" | "short";
  kind: "easy" | "long" | "quality";
  // "rest": a hard floor — no run is prescribed (rest, or optional easy movement).
  dose: "full" | "short" | "shortened" | "rest";
  target_distance_km: number | null;
  reason_code: string;
  changed: boolean;
  why: string;
}

export interface ClientWeeklyRunPlan {
  available: boolean;
  week_start: ISODateString | string;
  runs: ClientRunPlanPrescription[];
  rationale: string[];
  quality_focus: string | null;
  mix_summary: string;
  why: string;
  today_adjustment?: ClientRunDayAdjustment | null;
}

// The race-build layer over the run plan (GET /api/race-build). Mirrors
// src/repo/race-build.ts's RaceBuild; every number here is a suggestion in the
// athlete's register — a fit, never a grade.
export type ClientRaceFit = "fits" | "stretch" | "beyond_horizon";
export interface ClientRacePaceBand {
  key: "easy" | "long" | "tempo" | "threshold" | "vo2" | "race";
  label: string;
  slow_sec_per_km: number;
  fast_sec_per_km: number;
  text: string;
  hr_ceiling_bpm?: number | null;
}
/** THE race countdown (raceCountdown, src/repo/race-build.ts): every surface prints `words`. */
export type ClientRaceCountdown = RaceCountdown;
export interface ClientRaceBuildWeek {
  week_start: ISODateString | string;
  /** Calendar weeks to race week — sets `kind`; never printed as a countdown. */
  weeks_to_race: number;
  /** This rung's countdown in the one wording (raceCountdown): "12 days out", "Race week", "3 wks out". */
  countdown_words?: string;
  phase: "base" | "build" | "sharpen" | "taper" | "past";
  kind: "build" | "down" | "peak" | "taper" | "race";
  km: number;
  long_km: number;
  /** A held week before the build: the Monday the build opens for this person. */
  opens_on?: ISODateString | string;
  quality_hint: string;
  strength_hint: string;
  /** The week's one coaching sentence, the athlete's register. */
  focus: string;
  /** The same week in a few words, for a ladder row. */
  focus_short: string;
  /** The rung would be the biggest week on record — said in `focus`/`focus_short`, never a score. */
  new_high?: boolean;
  /** How lifting and running fit this week, in words; "" with no lifting or no running. */
  with_lifting: string;
  current: boolean;
  /** Current week only: its running is done before Sunday night, so `km` is the week as run. */
  closed?: boolean;
  /** Current week only, once closed: what the engine prescribed for it. */
  planned_km?: number | null;
  /** The peak sits within ~5% of the biggest week already run (either side): said as about it in `focus`. */
  holds_high?: boolean;
}

/**
 * One run of this week from GET /api/race-build `this_week.runs`, actual first. Lines and
 * `adjustment` are in km; restate figures in run units. Extras ride in the same list.
 */
export interface ClientRaceWeekRunActual {
  activity_id: number;
  date: ISODateString | string;
  weekday: string;
  title: string | null;
  km: number | null;
  duration_min: number | null;
  pace_sec_per_km: number | null;
  avg_hr: number | null;
  /** Machine grade: the personal model's easy / steady / quality (a stated-easy run is easy). */
  intensity: "easy" | "steady" | "quality";
  /** The same grade as the athlete reads it — never the watch's label. */
  intensity_word: ClientRunEffortWord;
  stated_easy: boolean;
  /** The planned run it closed; null for an extra. */
  kind: ClientFlexibleRunKind | null;
  intent_id: string | null;
  extra: boolean;
  planned: { kind: ClientFlexibleRunKind; label: string; km: number | null } | null;
  /** "shortened to 8 km this morning"; null when the morning changed nothing. */
  adjustment: string | null;
  /** "13.5 km · 6:11/km · easy" */
  actual_line: string;
  /** "Planned long run 10.7 km, shortened to 8 km this morning." */
  plan_line: string;
}
export interface ClientLegMapDay {
  day_number: number;
  weekday: string;
  run: { kind: ClientFlexibleRunKind; label: string; km: number | null } | null;
  strength: { name: string; heavy_lower: boolean } | null;
  ride: boolean;
  hard: boolean;
}
export interface ClientRaceFinished {
  event: string | null;
  date: ISODateString | string;
  days_since: number;
  run_km: number;
  finish_sec: number | null;
  pace_sec_per_km: number | null;
  /** "Cambridge Half Marathon, done." */
  headline: string;
  /** "13.2 mi in 2:10:18 · 9:54 /mi · Sun, Nov 1" */
  result_line: string;
  recovering: boolean;
  recovery_line: string | null;
  /** "Next: 5K time trial, May 16 · 23:06 now, 3:06 to find for 20:00."; null with no next race. */
  next_line: string | null;
}
export interface ClientRaceBuild {
  available: boolean;
  as_of: ISODateString | string;
  /**
   * What running the athlete has: `race` a dated build, `runs` running without one (the
   * week and the closed weeks still ride on `this_week` / `review`), `none` a
   * lifting-only athlete with no run or race surface at all.
   */
  running?: "race" | "runs" | "none" | null;
  race: {
    event: string | null;
    date: ISODateString | string;
    distance_km: number;
    days_to_race: number;
    weeks_to_race: number;
    /** How far off the race is from `as_of`, in the one wording every surface prints (raceCountdown). */
    countdown?: ClientRaceCountdown | null;
    phase: "base" | "build" | "sharpen" | "taper" | "past";
    target: { sec: number; pace_sec_per_km: number; raw: string; kind: "time" | "pace" } | null;
    /** The faster milestone named beside the target ("…; 1:50 stretch"); absent/null with none. */
    stretch?: { sec: number; pace_sec_per_km: number; raw: string; kind: "time" | "pace"; fit: ClientRaceFit | null } | null;
    target_raw: string | null;
  } | null;
  prediction: {
    estimate_sec: number;
    estimate_pace_sec_per_km: number;
    basis: "watch_predictor" | "recent_run_riegel";
    basis_detail: string;
    as_of: ISODateString | string;
    trend: { delta_sec: number; since: ISODateString | string; word: "faster" | "steady" | "slower" } | null;
    gap_sec: number | null;
    fit: ClientRaceFit | null;
  } | null;
  /**
   * The race just run (src/repo/race-finished.ts), shown for two weeks after a logged race:
   * the result, the recovery days, and the next dated race. Server-written words only.
   */
  finished?: ClientRaceFinished | null;
  paces: { anchored_on: "target" | "estimate"; race_pace_sec_per_km: number; bands: ClientRacePaceBand[] } | null;
  this_week: {
    week_start: ISODateString | string;
    /** What the week owes; an optional run counts once it is run. The ladder's rung is the whole week. */
    km: number;
    /** "one run optional": said beside `km`, never inside it. Null with none open. */
    optional_text?: string | null;
    /** "one run sits out": a planned run this morning's read rested, still inside `km`. */
    sits_out_text?: string | null;
    long_km: number | null;
    /** Kilometres already run this week (Monday through `as_of`), from the log. */
    logged_km: number;
    quality: { label: string; pace: ClientRacePaceBand | null } | null;
    why: string;
    /** The week's running is done before Sunday night; the ladder reads it as closed today. */
    closed?: boolean;
    closed_reason?: "last_run_day_logged" | "every_intent_done" | null;
    /** Every run logged this week, date order, actual first — extras included (`extra: true`). */
    runs?: ClientRaceWeekRunActual[];
    /** Server-written headline + one detail line (km, variant set); null with no run logged. */
    headline?: string | null;
    detail?: string | null;
  } | null;
  weeks: ClientRaceBuildWeek[];
  leg_map: ClientLegMapDay[];
  strength: { heavy_lower_days: string[]; principle: string; layout: string | null; clean: boolean } | null;
  ride: {
    label: string;
    day_number: number;
    weekday: string;
    weeks_seen: number;
    weeks_window: number;
    typical_min: number | null;
    typical_load: "light" | "moderate" | "heavy";
    placement: string;
  } | null;
  /**
   * What the running has demonstrated: the week the build climbs from and the bigger
   * weeks set aside because the body paid for them. `note` is one plain-word sentence
   * in km ("" when nothing is set aside); render it through runWords for run units.
   */
  capacity?: {
    floor_km: number | null;
    floor_week_start: ISODateString | string | null;
    best_week_km: number | null;
    set_aside: {
      week_start: ISODateString | string;
      km: number;
      kind: "rated_poorly" | "hard_cardio" | "longest_run" | "readiness_rest_grade" | "physiology_brake";
    }[];
    note: string;
  } | null;
  review: {
    weeks: { week_start: ISODateString | string; km: number; runs: number }[];
    longest_recent_km: number | null;
    volume_word: "rising" | "steady" | "easing" | null;
    /** The current week closed early and is the last of the four. */
    includes_this_week?: boolean;
  };
  /** One calm sentence (km) when the forward ladder moved because of this week; "" otherwise. */
  adapted?: string;
  /**
   * The lessons from a finished race shaping this build (src/repo/build-levers.ts): each
   * adopted lever that applies to this race, with its reason in the athlete's words. []
   * with none. `why` already says them in plain words when one moved something.
   */
  levers?: ClientRaceBuildLever[];
  why: string;
  reason: string | null;
}

/** One lesson from a finished race shaping the next build (src/repo/build-levers.ts). */
export interface ClientRaceBuildLever {
  key: "build_step" | "long_step" | "long_run_ceiling_km" | "peak_week_cap_km" | "taper_weeks" | "down_week_every";
  value: number;
  because: string;
  source_review_id: number | null;
}

export type ClientFlexibleRunKind = "easy" | "quality" | "long";
export type ClientFlexibleRunStatus = "open" | "completed";

/** How hard a run was, in words — by the athlete's stated effort and personal model. */
export type ClientRunEffortWord = "easy" | "steady" | "hard";

export interface ClientRunCompletionEvidence {
  activity_id: number;
  date: ISODateString | string;
  duration_min: number | null;
  distance_km: number | null;
  intensity: "easy" | "quality";
  /** The grade as the athlete reads it: easy / steady / hard. */
  intensity_word?: ClientRunEffortWord;
  /** What graded it: the athlete's word, the personal HR model, or the watch as fallback. */
  intensity_basis?: "stated_easy" | "personal_model" | "watch";
  title?: string | null;
  avg_hr?: number | null;
  pace_sec_per_km?: number | null;
  signals: string[];
}

export interface ClientFlexibleRunIntent {
  id: string;
  kind: ClientFlexibleRunKind;
  label: string;
  status: ClientFlexibleRunStatus;
  provisional_day_number: number;
  provisional_date: ISODateString | string;
  window_start: ISODateString | string;
  window_end: ISODateString | string;
  suggested_date: ISODateString | string | null;
  target_distance_km: number | null;
  target_duration_min: number | null;
  target_zone: string | null;
  completion: ClientRunCompletionEvidence | null;
  /** The week's own plan for this slot, before any morning re-decided it. */
  planned_label?: string | null;
  planned_distance_km?: number | null;
  rationale: string;
  adjustment?: ClientRunDayAdjustment | null;
}

export interface ClientFlexibleTrainingAgenda {
  available: boolean;
  week_start: ISODateString | string;
  week_end: ISODateString | string;
  as_of: ISODateString | string;
  intents: ClientFlexibleRunIntent[];
  next: {
    intent_id: string;
    kind: ClientFlexibleRunKind;
    suggested_date: ISODateString | string;
    guidance: string;
  } | null;
  today_guidance: "open" | "easy_only" | "not_first_choice" | "complete";
  why: string;
  today_adjustment?: ClientRunDayAdjustment | null;
  /** Runs logged this week that closed no intention (an extra run), date order. */
  extras?: ClientRunCompletionEvidence[];
}

export type ClientGroupVerdict = "advancing" | "stalling" | "building" | "maintaining";
export type ClientMuscleVolumeBand = "low" | "productive" | "high";
export type ClientMuscleTrend = "rising" | "falling" | "stable" | null;

export interface ClientGroupVaryOption {
  name: string;
  why: string;
}

export interface ClientMuscleGroupRead {
  group: string;
  label: string;
  verdict: ClientGroupVerdict;
  lead_lift: string | null;
  stalled_signal: string | null;
  vary_options: ClientGroupVaryOption[];
  volume_band: ClientMuscleVolumeBand | null;
  trend: ClientMuscleTrend;
  note: string;
}

export interface ClientMuscleGroupTrajectory {
  available: boolean;
  headline: string;
  groups: ClientMuscleGroupRead[];
  /** At most one lift per big pattern, in the order to show them; empty when there are fewer than two. */
  big_lifts?: ClientBigLift[];
}

/** One big lift. Print `exercise`, never `pattern`; only `state: "ok"` stands behind a direction. */
export interface ClientBigLift {
  pattern: "squat" | "deadlift" | "bench" | "overhead_press" | "pull_up" | "chin_up" | "push_up" | "dip";
  exercise: string;
  kind: "benchmark" | "machine" | "bodyweight";
  state: "too_early" | "new_variant" | "off_plan" | "away" | "lighter_week" | "ok";
  strength: ClientLiftStrength;
  goal: ClientStrengthGoalRead | null;
  /** Bodyweight lifts only: reps at `weight` (0 bodyweight, negative help). */
  reps: { now: number; weight: number; date: ISODateString | string } | null;
}

export interface ClientTestWeekDue {
  due: boolean;
  why: string;
  key_lifts: string[];
  cadence_weeks: number;
  last_test_week: ISODateString | string | null;
}

export interface ClientDexaTarget {
  area: string;
  signal: string;
  bias: string;
  moves: string[];
  domain: "training" | "nutrition";
  path: string;
  groups: string[];
  informational: boolean;
}

export interface ClientDexaTargeting {
  available: boolean;
  targets: ClientDexaTarget[];
  lead: ClientDexaTarget | null;
  next_dexa_focus: string | null;
}

export interface ClientProgramGroupBalance {
  group: string;
  sets: number;
  band: ClientMuscleVolumeBand;
  last_trained: ISODateString | string | null;
  status: "due" | "ok" | "high";
}

// A lift with logged sets in the balance window that no muscle group could count.
export interface ClientUngroupedLift {
  exercise: string;
  sets: number;
  last_date: ISODateString | string;
}

export interface ClientProgramBalance {
  groups: ClientProgramGroupBalance[];
  due: string[];
  over: string[];
  summary: string;
  broad_low: boolean;
  // Named, never dropped: lifts the counts above could not include (repo/program-balance-read.ts).
  ungrouped?: ClientUngroupedLift[];
  ungrouped_note?: string | null;
}

export type ClientAcuteBand = "fresh" | "loaded" | "saturated";

export interface ClientMuscleLoadGroup {
  group: string;
  last_date: ISODateString | string | null;
  days_ago: number | null;
  heavy: boolean;
  // The server's acuteGate() answer. The client must read this rather than
  // re-deriving a freshness heuristic from days_ago + heavy.
  saturated: boolean;
  band: ClientAcuteBand;
  source: "strength" | "endurance" | "both" | "none";
  activity: string | null;
  detail: string;
}

export interface ClientMuscleLoad {
  days: number;
  groups: ClientMuscleLoadGroup[];
}

export interface ClientProgramAdjustment {
  kind: "progression" | "balance" | "deload" | "gap" | "cardio" | "dexa" | "test";
  title: string;
  why: string;
  exercise?: string;
  group?: string;
  suggestions?: string[];
  recovering?: boolean;
  programmed?: boolean;
}

export type ClientProgramBlockFocus = "strength" | "hypertrophy" | "endurance-base" | "peak";
export type ClientProgramBlockPhase = "accumulation" | "intensification" | "deload" | "realization";
export type ClientProgramBlockStatus = "active" | "completed" | "abandoned";

export interface ClientProgramBlock {
  id: number;
  goal: string;
  focus: ClientProgramBlockFocus;
  phase: ClientProgramBlockPhase;
  week_index: number;
  total_weeks: number;
  started_at: string;
  status: ClientProgramBlockStatus;
  created_at: string;
}

export interface ClientGuidelineEntry {
  key: string;
  keys: string[];
  body: string;
  source: string;
  url: string;
  year?: number;
}

export type ClientGuidelinesResponse =
  | { guidelines: ClientGuidelineEntry[] }
  | { marker: string; guideline: ClientGuidelineEntry | null };

export interface ClientInjuryImpactDay {
  day_number: number;
  day_name: string;
}

export interface ClientInjuryImpactSwap {
  name: string;
  muscle_group: string | null;
  mode: "reps" | "timed";
  why: string;
}

export interface ClientInjuryImpactAffected {
  exercise: string;
  muscle_group: string | null;
  mode: "reps" | "timed";
  constraint_note: string | null;
  days: ClientInjuryImpactDay[];
  swaps: ClientInjuryImpactSwap[];
}

export interface ClientInjuryImpact {
  id: number;
  title: string;
  area: string | null;
  severity: string | null;
  since: ISODateString | string | null;
  areas: string[];
  affected: ClientInjuryImpactAffected[];
}

export interface ClientInjuryImpactsResponse {
  injuries: ClientInjuryImpact[];
  count: number;
}

export type ClientExerciseNameReconcileResponse =
  | {
      ok: true;
      aligned: number;
      applied: number;
      candidates: number;
      // Additive detail from the exercise-identity merge (all optional so older
      // servers and standalone branches stay valid): the duplicate rows folded
      // into one tracked movement, softer suggestions, rows deliberately left
      // alone, and how many muscle groups the tidy corrected.
      merged?: { from: string; into: string }[];
      suggested?: { from: string; into: string; why?: string; confidence?: string }[];
      skipped?: { from: string; into: string; reason: string }[];
      groups_fixed?: number;
      agent?: string | null;
      tried?: ClientAgentAttempt[] | null;
      agent_status?: string | null;
    }
  | {
      ok: false;
      error?: string;
      agent?: string | null;
      tried?: ClientAgentAttempt[] | null;
      agent_status?: string | null;
    };

export type ClientWeekAheadDayKind = "lift" | "run" | "mixed" | "rest";

export interface ClientWeekAheadDay {
  day: string | null;
  kind: ClientWeekAheadDayKind;
  label: string;
  note?: string | null;
}

// A quiet race line for the week-ahead card — context, not a countdown. Composed
// fresh at serve time (never cached), so it rides on the deterministic floor and
// both fresh/stale agent responses alike. Absent when there's no dated race goal,
// no usable date, or the race has already happened.
export interface ClientWeekAheadRace {
  label: string;
  date: ISODateString;
  weeks_to_race: number;
  days_to_race: number;
  phase: "base" | "build" | "sharpen" | "taper";
  // The one athlete-facing line, e.g. "Half marathon · 6 weeks out · building"
  // or "Half marathon · race week".
  text: string;
}

export type ClientWeekAheadResponse =
  | {
      ok: true;
      days: ClientWeekAheadDay[];
      summary: string;
      source: "deterministic";
      cached: false;
      // Set when a cold cache handed back the floor and a background job is
      // already filling the cache for next time (GET never waits on it). The
      // Today rail only reads ok/days/summary and ignores this marker.
      computing?: true;
      race?: ClientWeekAheadRace | null;
    }
  | {
      ok: true;
      days: ClientWeekAheadDay[];
      summary: string;
      source: "agent";
      cached: boolean;
      stale?: boolean;
      agent?: string | null;
      // Set when this is a stale cache hit served while a refresh is already
      // queued in the background (GET never waits on it).
      computing?: true;
      race?: ClientWeekAheadRace | null;
    }
  | {
      ok: false;
      error?: string;
    };

export interface ClientRecentTrainingMovement {
  name: string;
  sets: number;
  best: string;
}

export interface ClientRecentTrainingFeedRow {
  kind: "strength" | "activity";
  id: number;
  date: ISODateString | string;
  at: string | null;
  title: string;
  stats: string;
  note: string | null;
  source: string | null;
  meta: Record<string, unknown>;
  detail: Record<string, unknown> | null;
  movements?: ClientRecentTrainingMovement[];
}

export interface ClientEnduranceBestValue {
  value: number;
  date: ISODateString | string;
  type: string;
}

export interface ClientEnduranceBestPace {
  distance_km: number;
  min_per_km: number;
  date: ISODateString | string;
  type: string;
}

export interface ClientSportBests {
  sport: string;
  label: string;
  count: number;
  paced: boolean;
  longest_km: ClientEnduranceBestValue | null;
  longest_min: ClientEnduranceBestValue | null;
  best_pace: ClientEnduranceBestPace[];
  best_speed_kmh: ClientEnduranceBestValue | null;
}

export interface ClientEndurancePRs {
  type: string | null;
  primary_sport: string | null;
  sports: ClientSportBests[];
  longest_km: ClientEnduranceBestValue | null;
  longest_min: ClientEnduranceBestValue | null;
  best_pace: ClientEnduranceBestPace[];
}

export interface ClientRunCompliance {
  prescribed_sessions: number;
  prescribed_km: number;
  prescribed_min: number;
  actual_sessions: number;
  actual_km: number;
  actual_min: number;
  pct_km: number | null;
  in_words: string;
  /** Where the prescription came from: the applied plan rows, or the live weekly run plan when those rows are absent/stale. */
  basis: "applied" | "live_plan";
}

/** Freshness of one calibrated quantity — a word, never a days-stale number. */
export type ClientCalibrationFreshness = "anchored" | "aging" | "stale" | "never";

export interface ClientCalibrationStatusItem {
  key: string;
  domain: "endurance" | "strength";
  label: string;
  last_anchored: ISODateString | string | null;
  freshness: ClientCalibrationFreshness;
  due: boolean;
}

export interface ClientCalibrationStatus {
  as_of: ISODateString | string;
  items: ClientCalibrationStatusItem[];
}

export interface ClientCalibrationSuggestion {
  kind: string;
  target_key: string | null;
  line: string;
  placement: string;
}

export interface ClientCalibrationStatusResponse {
  status: ClientCalibrationStatus;
  due: ClientCalibrationSuggestion[];
}

export interface ClientCardioEffort {
  type: string;
  name: string;
  distance_km: number | null;
  duration_min: number | null;
  pace: string | null;
  avg_hr: number | null;
  source: string | null;
  zones: ClientHrZone[] | null;
}

export interface ClientRunDebriefComparison {
  typical_hr: number | null;
  hr_delta: number | null;
  hr_bucket: "easy" | "quality" | "recent" | null;
  sample_count: number;
  planned_distance: string | null;
  week_progress: string | null;
}

export interface ClientRunDebrief {
  activity_id: number;
  title: string;
  sport: string;
  distance: string | null;
  duration_min: number | null;
  pace: string | null;
  avg_hr: number | null;
  personal_effort: "easy" | "steady" | "quality" | null;
  stated_easy: boolean;
  summary_line: string;
  comparison_line: string | null;
  comparison: ClientRunDebriefComparison;
}

export interface ClientStrengthDebriefHighlight {
  exercise: string;
  working_load: string | null;
  delta_label: string | null;
  prev_date: string | null;
  pr_label: string | null;
}

export interface ClientStrengthDebrief {
  session_id: number;
  title: string;
  sets_count: number;
  exercises_count: number;
  duration_min: number | null;
  tonnage_words: string | null;
  summary_line: string;
  highlight_line: string | null;
  highlights: ClientStrengthDebriefHighlight[];
}

export interface ClientActivityDebrief {
  date: ISODateString | string;
  units: { distance: "km" | "mi"; weight: "lb" | "kg" };
  headline: string;
  lines: string[];
  run: ClientRunDebrief | null;
  strength: ClientStrengthDebrief | null;
  remaining_planned: string | null;
  ask_prompt: string;
  ask_context: { kind: "today"; label: string; promptContext: string };
}

export interface ClientEnduranceGoal {
  mode: "race" | "standing";
  event?: string | null;
  date?: ISODateString | string | null;
  label?: string | null;
  distance_km?: number | null;
  target?: string | null;
  weekly_km?: number | null;
  weekly_sessions?: number | null;
  is_race: boolean;
  days_to_race?: number | null;
  weeks_to_race?: number | null;
  phase?: "base" | "build" | "sharpen" | "taper" | "past" | null;
}

export type ClientTrainingPriority = "longevity" | "muscle" | "leanness" | "strength" | "endurance";
export type ClientEnduranceRole = "none" | "supporting" | "co_primary" | "primary";

export interface ClientTrainingIntent {
  priorities: ClientTrainingPriority[];
  endurance_role: ClientEnduranceRole;
  endurance_capacity?: {
    sport: string;
    target_duration_min: number;
    context?: string | null;
  } | null;
  /** Present only when they said they do not lift; absent means nothing was said. */
  strength_role?: "none";
  source: "explicit" | "derived";
}

export interface ClientEnduranceCapacityRead {
  status: "ready" | "building" | "rebuilding" | "no_data";
  sport: string;
  target_duration_min: number;
  as_of_date: string;
  evidence: { date: string; duration_min: number } | null;
  summary: string;
  next_step: string;
}

export interface ClientTrainingIntentResponse {
  intent: ClientTrainingIntent;
  endurance_capacity: ClientEnduranceCapacityRead | null;
}

export type ClientProgramLiftStatus = "progressing" | "plateaued" | "regressing" | "maintaining" | "new";
export type ClientProgramLiftAction = "overload" | "hold" | "deload" | "vary" | "technique" | "introduce" | null;
export type ClientProgramMesoPhase = "accumulation" | "intensification" | "deload-due" | "deload" | null;

export interface ClientProgramLiftState {
  exercise: string;
  muscle_group: string | null;
  mode: "reps" | "timed";
  sessions: number;
  est_1rm: number | null;
  best_seconds: number | null;
  trend_per_wk: number | null;
  status: ClientProgramLiftStatus;
  stall_signals: string[];
  weeks_static: number | null;
  suggested_action: ClientProgramLiftAction;
  why: string;
  family_key: string;
  family_label: string;
  last_trained: string | null;
  /** On the plan (optional: older reads do not carry it). */
  in_plan?: boolean;
  /** Off the plan and untrained for weeks: status "new" with no claim, listed quietly as "resting". */
  resting?: boolean;
}

export interface ClientProgramVolumeState {
  muscle_group: string;
  weekly_sets: number;
  band: "low" | "productive" | "high";
  trend: "rising" | "falling" | "stable" | null;
}

export interface ClientProgramMesocycleState {
  weeks_since_deload: number | null;
  phase: ClientProgramMesoPhase;
  acute_chronic_ratio: number | null;
  note: string;
}

export interface ClientActiveRecoveryWeek {
  state: "applied";
  applied_on: ISODateString | string;
  until: ISODateString | string;
  summary: string | null;
}

export interface ClientProgramEnduranceState {
  last_week_km: number | null;
  acute_chronic_ratio: number | null;
  longest_km_4wk: number | null;
  has_quality: boolean;
  pace_trend: "improving" | "declining" | "stable" | null;
  status: "building" | "maintaining" | "detraining" | "spiking" | null;
  by_choice?: boolean;
  suggested_action: "build" | "hold" | "add-quality" | "ease" | null;
  why: string;
}

export interface ClientHybridEnduranceImpact {
  date: ISODateString | string;
  days_ago: number;
  type: string;
  label: string;
  duration_min: number | null;
  distance_km: number | null;
  intensity: "easy" | "moderate" | "hard";
  load: "light" | "moderate" | "heavy";
  regions: string[];
  detail: string;
  why: string;
}

export interface ClientHybridStrengthConflict {
  day_number: number;
  day_name: string;
  focus: string | null;
  days_until: number;
  groups: string[];
  impacted_groups: string[];
  heavy_leg_day: boolean;
  advice: "ok" | "hold-load" | "swap-or-upper" | "easy-only";
  why: string;
}

export interface ClientHybridFuelRead {
  risk: "low" | "watch" | "high";
  why: string;
}

export interface ClientHybridState {
  status: "clear" | "watch" | "shift-legs" | "fuel-protect";
  headline: string;
  affected_groups: string[];
  recent_endurance: ClientHybridEnduranceImpact | null;
  next_strength: ClientHybridStrengthConflict | null;
  fuel: ClientHybridFuelRead | null;
}

export interface ClientProgramState {
  generated_for: ISODateString | string;
  discipline: string;
  lifts: ClientProgramLiftState[];
  volume: ClientProgramVolumeState[];
  mesocycle: ClientProgramMesocycleState;
  recovery_week: ClientActiveRecoveryWeek | null;
  endurance: ClientProgramEnduranceState | null;
  hybrid: ClientHybridState | null;
  headline: string;
  adaptations_due: string[];
  /**
   * The capability read for this date, summarized (src/repo/capability-consumers.ts
   * `ProgramCapability`): progress per movement unit and muscle, the lift as evidence.
   * `available:false` when the read failed; absent only on a partial state.
   */
  capability?: ClientProgramCapability;
}

/** Program state's capability summary: words and names only, never a score. */
export interface ClientProgramCapability {
  available: boolean;
  overall: { verdict: CapabilityVerdict; line: string } | null;
  units: Array<{
    key: string;
    label: string;
    compound: boolean;
    in_plan: boolean;
    verdict: CapabilityVerdict;
    qualifiers: CapabilityQualifier[];
    line: string;
    lifts: Array<{ exercise: string; exercise_id: number; in_plan: boolean; resting: boolean }>;
    plan_lift: string | null;
    exposures: number;
  }>;
  muscles: Array<{
    group: string;
    verdict: "progressing" | "holding" | "slipping" | "not_enough";
    band: string | null;
    units: string[];
    line: string;
  }>;
}

export type ClientStrengthObjectiveTargetKind = "return_to_personal_best" | "explicit_est_1rm" | "bodyweight_reps";
export type ClientStrengthJourneyPhase =
  | "establishing"
  | "rebuilding"
  | "building"
  | "consolidating"
  | "protecting"
  | "reached";

export interface ClientStrengthObjective {
  id: number;
  exercise: string;
  exercise_key: string;
  target_kind: ClientStrengthObjectiveTargetKind;
  target_est_1rm: number;
  baseline_est_1rm: number | null;
  baseline_date: ISODateString | string | null;
  source: "user";
  status: "active" | "superseded" | "completed" | "archived";
  created_at: string;
  updated_at: string;
  superseded_at: string | null;
  completed_at: string | null;
  achieved_est_1rm: number | null;
  achieved_date: ISODateString | string | null;
  /** bodyweight_reps only (target_est_1rm is then 0): reps per set, and sets (null = one). */
  target_reps?: number | null;
  target_sets?: number | null;
  baseline_reps?: number | null;
  achieved_reps?: number | null;
}

/** A bodyweight lift's reps goal, read by the server (src/repo/strength-reps.ts). */
export interface ClientStrengthRepsPoint {
  value: number;
  sets: number[];
  date: ISODateString | string;
  assist_lb: number | null;
  text: string;
}

export interface ClientStrengthRepsJourney {
  target_reps: number;
  target_sets: number | null;
  goal_value: number;
  /** "12 reps" | "3 × 10". */
  goal_text: string;
  now: ClientStrengthRepsPoint | null;
  latest: ClientStrengthRepsPoint | null;
  best: ClientStrengthRepsPoint | null;
  baseline: { value: number; date: ISODateString | string | null } | null;
  four_weeks_ago: (Omit<ClientStrengthRepsPoint, "text"> & { as_of: ISODateString | string }) | null;
  direction: "toward" | "holding" | "back" | null;
  start_assist_lb: number | null;
}

/**
 * The one read of a lift's strength (src/repo/lift-strength.ts): where it stands now, its best
 * and which way it is going, with the words to print. Every payload that says any of the
 * three carries this, so no two screens can differ.
 */
export interface ClientLiftStrength {
  exercise: string;
  variant_key: string;
  /** What the number is of: the plates, the person (with help taken off), or seconds. */
  scale: "load" | "bodyweight" | "timed";
  now: {
    est: number;
    low: number;
    high: number;
    date: ISODateString | string;
    confidence: "measured" | "good" | "rough" | "stale";
    exposures: number;
    top: { weight: number; reps: number };
  } | null;
  best: { est: number; date: ISODateString | string; variant_key: string; away: boolean } | null;
  best_recent: { est: number; date: ISODateString | string; away: boolean } | null;
  direction: "rising" | "holding" | "falling" | "unknown";
  change: { lb: number; pct: number; from: ISODateString | string; to: ISODateString | string } | null;
  change_long: { lb: number; pct: number; from: ISODateString | string; to: ISODateString | string } | null;
  why:
    | "recovery_week"
    | "layoff"
    | "variant_changed"
    | "away_equipment"
    | "off_plan"
    | "too_few"
    | "deliberately_light"
    | null;
  exposures_28d: number;
  last_trained: ISODateString | string | null;
  in_plan: boolean;
  words: { now: string; best: string; direction: string; short: string };
}

/** How a lift goal is going, over twelve weeks where there are twelve. */
export interface ClientStrengthGoalRead {
  target: number;
  gap: number;
  pace_lb_wk: number | null;
  state: "moving" | "flat" | "back" | "untrained" | "set_aside" | "unknown";
}

export interface ClientAnchorObjectiveSuggestion {
  exercise: string;
  target_kind: ClientStrengthObjectiveTargetKind;
  target_est_1rm: number;
  current_est_1rm: number | null;
  gap_lb: number | null;
  title: string;
  detail: string;
  basis: string;
}

export interface ClientStrengthJourney {
  available: boolean;
  objective: ClientStrengthObjective | null;
  latest: { est_1rm: number; date: ISODateString | string } | null;
  current: { est_1rm: number; date: ISODateString | string } | null;
  best: { est_1rm: number; date: ISODateString | string } | null;
  baseline: { est_1rm: number; date: ISODateString | string | null } | null;
  gap_lb: number | null;
  trend: {
    direction: "rising" | "stable" | "falling" | null;
    est_1rm_lb_per_week: number | null;
    exposures: number;
    span_days: number;
  };
  phase: ClientStrengthJourneyPhase | null;
  /** The goal's lift is no longer on the plan. */
  off_plan?: boolean;
  /** Set only while a recorded plan swap carries the goal: the lift now trained and counted. */
  tracked?: { exercise: string; from: string; since: ISODateString | string } | null;
  /** The one read of the lift that carries the goal, and the goal on it; absent on a reps goal. */
  strength?: ClientLiftStrength;
  goal?: ClientStrengthGoalRead;
  /** Set only on a bodyweight_reps goal; every est-1RM field above is then null. */
  reps?: ClientStrengthRepsJourney | null;
  next_prescription: {
    exercise: string;
    action: "overload" | "hold" | "deload" | "vary" | "introduce";
    delta_text: string;
    why: string;
    suggested: {
      sets: number;
      rep_low?: number;
      rep_high?: number;
      weight?: number | null;
      seconds?: number;
    };
  } | null;
  planned_support: Array<{
    role: string;
    exercise: string;
    why: string;
    plan_day_number: number;
    plan_day_name: string;
  }>;
  support_suggestions: Array<{
    role: string;
    exercise: string;
    why: string;
    plan_day_number: number;
    plan_day_name: string;
  }>;
  projection: {
    earliest_weeks: number;
    latest_weeks: number;
    basis: string;
    caveat: string;
  } | null;
  projection_withheld_reason: string | null;
  safety: {
    load_constraint: boolean;
    recent_joint_pain: string | null;
    relevant_joint_pain: string | null;
    relevant_active_injuries: string[];
    stalled_or_regressing: boolean;
  };
  capacity_basis: string | null;
  // A reachable anchor-lift suggestion, present only when no objective exists yet.
  suggestion?: ClientAnchorObjectiveSuggestion | null;
}

// The pre-session primer (GET /api/session-primer) — a calm "a coach was already
// here" read the /app/session surface shows on open. why_today reuses the Brief's
// judgment; the three quiet sections carry what changed, what to watch, and what's
// deliberately fresh. Plain words only, never a score. `null` when there's nothing
// worth saying beyond the Brief (a bare plan day with no signals).
export interface ClientSessionPrimerChange {
  exercise: string;
  kind: "target" | "recovery_cap" | "rotation";
  text: string;
}
export interface ClientSessionPrimerWatch {
  text: string;
  soft?: boolean;
}
export interface ClientSessionPrimerFresh {
  exercise: string;
  label: "New this week" | "Fresh on your plan";
  why: string;
}
export interface ClientSessionPrimer {
  date: ISODateString | string;
  day_number: number | null;
  focus: string | null;
  why_today: string;
  changed: ClientSessionPrimerChange[];
  watch: ClientSessionPrimerWatch[];
  fresh: ClientSessionPrimerFresh[];
  approach: string | null;
  decision_fingerprint: string | null;
  decision_policy_version: string | null;
  decision_kind: "train" | "easy" | "rest" | null;
  decision_kind_label: "Training session" | "Easy session" | "Rest-day movement" | null;
  decision_bounds: string[];
  provenance_label: "Adapted for today" | "Training by choice" | null;
  /** Optional work beside the card, never on it (src/domain/training/balance-work-card.ts). */
  balance_work?: import("./brief-asks.js").OptionalBalanceWork;
}

export interface ClientStrengthJourneysResponse {
  journeys: ClientStrengthJourney[];
}

export interface ClientStrengthJourneySetResponse {
  objective: ClientStrengthObjective;
  journey: ClientStrengthJourney;
}

/** POST /strength-objectives/drop and /restore; null when there is no such goal. */
export interface ClientStrengthObjectiveChange {
  changed: boolean;
  objective: ClientStrengthObjective;
  /** A restore only: the goal set on this lift since, which stays. */
  held_by?: ClientStrengthObjective;
}

export type ClientPerformanceSex = "male" | "female";
export type ClientPerformanceTone = "strong" | "steady" | "watch" | "missing";
export type ClientStrengthLevel = "beginner" | "novice" | "intermediate" | "advanced" | "elite";

export interface ClientPerformanceCapacity {
  key: string;
  label: string;
  exercise: string;
  est_1rm: number;
  best_est_1rm?: number | null;
  direction?: ClientLiftStrength["direction"];
  why?: ClientLiftStrength["why"];
  confidence?: "measured" | "good" | "rough" | "stale" | null;
  ratio: number;
  percentile: number;
  reference_percentile: number;
  level: ClientStrengthLevel;
  tone: ClientPerformanceTone;
  equivalent_age: number;
  age_band: string;
  to_next: { level: ClientStrengthLevel; lb: number } | null;
}

export interface ClientPerformanceImbalance {
  title: string;
  why: string;
  severity: "note" | "watch";
}

export interface ClientPerformanceTestDue {
  exercise: string;
  kind: "strength" | "core" | "grip" | "benchmark" | "endurance" | "test";
  why: string;
}

export interface ClientPerformanceLever {
  headline: string;
  why: string;
  target?: string;
}

export interface ClientPerformanceMomentumChip {
  kind: string;
  text: string;
  dir: "good" | "neutral";
}

export interface ClientPerformanceEndurance {
  vo2max: number | null;
  percentile: number | null;
  reference_percentile: number | null;
  equivalent_age: number | null;
  age_band: string | null;
  tone: ClientPerformanceTone;
  trend: string | null;
  headline: string;
}

export interface ClientPerformanceStanding {
  generated_for: ISODateString | string;
  discipline: string;
  sex: ClientPerformanceSex;
  age: number | null;
  bodyweight_lb: number | null;
  hero: { headline: string; sub: string };
  capacities: ClientPerformanceCapacity[];
  endurance: ClientPerformanceEndurance | null;
  imbalances: ClientPerformanceImbalance[];
  lever: ClientPerformanceLever | null;
  tests_due: ClientPerformanceTestDue[];
  variety: { note: string; suggestions: string[] } | null;
  momentum: { chips: ClientPerformanceMomentumChip[] };
  balance_note: string;
}

export interface ClientWeeklyStats {
  /** The ONE weight-trend read (rate, ask, verdict, words in the athlete's unit) — print this, never re-judge `trend_lb_wk`. */
  weight_trend?: import("./week-read.js").WeightTrendRead;
  week_sets?: number;
  week_cardio?: number;
  week_cardio_km?: number;
  bodyweight?: unknown;
  goal?: unknown;
  [key: string]: unknown;
}

export interface ClientTodayAggregate {
  date: ISODateString | string;
  plan: ClientPlanDay[];
  session: ClientTrainingSession | null;
  stats: ClientWeeklyStats;
  profile: ClientProfile | null;
  exercises: ClientExercise[];
  strength_line?: ClientTodayStrengthLine | null;
  /** Today's open session — the one Start/Continue fact (null when none). */
  open_session?: ClientOpenSession | null;
  /**
   * The Brief's headline when the athlete's chosen session owns today on a training read —
   * server-written, printed verbatim in place of the day read's `headline` (which names the
   * plan day). Null when the day read's own headline stands.
   */
  chosen_session_headline?: string | null;
}

/**
 * The composite Today side read (`GET /today-side`, src/routes/today-side.ts): the
 * small independent panels the PWA used to fetch one at a time, answered in one
 * trip. Every key is exactly what its individual route returns, with one
 * deliberate exception: `mealplans` is the slim `ClientMealPlanSummary[]`
 * projection (same as `GET /mealplans?fields=summary`), because the Today side
 * loader only ever prints a meal name — the full `GET /mealplans` route is
 * unchanged for consumers that need the whole plan.
 *
 * Every key is also NULLABLE on purpose — a read that fails degrades to `null` for
 * its own panel alone, and the client falls back to that panel's own request.
 */
export interface ClientTodaySideRead {
  date: ISODateString | string;
  context_events: ClientContextEvent[] | null;
  health_synthesis: ClientHealthSynthesisResponse | null;
  garmin_daily: ClientGarminDailyMetric[] | null;
  recovery_baseline: ClientRecoveryBaselineRead | null;
  mealplans: ClientMealPlanSummary[] | null;
}

// One programmed day as the Today pills read it. `recovering_groups` names the
// areas of that day still working through recent training (the shared acute gate,
// same answer the plan-day scorer uses); `mostly_recovering` is true once they are
// half or more of what the day trains. A hint on the pill, never a disabled pill —
// the athlete can still pick any day they want.
export interface ClientPlanDayRecoveryCandidate {
  day_number: number;
  focus: string;
  day_type: "training" | "rest";
  recovering_groups: string[];
  mostly_recovering: boolean;
}

export interface ClientTodayPlanDaySelection {
  day_number: number;
  focus: string | null;
  source: "existing-session" | "cached-day-read" | "adaptive";
  reason: string | null;
  candidates?: ClientPlanDayRecoveryCandidate[];
}

/**
 * GET /api/today-plan-day on a weekday the athlete does not lift: plan days hold strength
 * only, so there is no plan-day row. `calendar` says which kind of day it is — a stated
 * run day (`run_kind` from the endurance schedule) or a rest day (neither lift nor run).
 */
export interface ClientTodayCalendarDay {
  day_number: null;
  focus: null;
  source: "calendar";
  calendar: "run" | "rest";
  run_kind: "easy" | "quality" | "long" | "any" | null;
  reason: null;
  candidates?: ClientPlanDayRecoveryCandidate[];
}

export interface ClientWeightRow {
  id: number;
  date?: ISODateString;
  weight_lb: number;
  note?: string | null;
  created_at?: string;
}

export interface ClientCheckin {
  id?: number;
  date?: ISODateString;
  mood?: number | null;
  energy?: number | null;
  sleep_feel?: number | null;
  soreness?: number | null;
  note?: string | null;
  [key: string]: unknown;
}

// One-tap fueling read (the follow-through after a nutrition-target change). energy/hunger
// are a calm 1-3 running-low/steady/plenty scale; no scores.
export interface ClientFuelingFeedback {
  id?: number;
  date?: ISODateString;
  energy?: number | null;
  hunger?: number | null;
  note?: string | null;
  decision_id?: number | null;
  created_at?: string;
  [key: string]: unknown;
}

// The fueling follow-up due-check for today plus recent reads. `due` is the calm gate;
// most days it is false and the card stays hidden.
export interface ClientFuelingFollowup {
  due: boolean;
  decision_id: number | null;
  applied_on: string | null;
  summary: string | null;
  recent: ClientFuelingFeedback[];
}

export interface ClientBloodPressureReading {
  id: number;
  measured_at?: string;
  systolic: number;
  diastolic: number;
  pulse?: number | null;
  source?: string | null;
  position?: string | null;
  note?: string | null;
  [key: string]: unknown;
}

export type ClientHealthStandingTone = "strong" | "steady" | "watch" | "missing";
export type ClientHealthStandingDirection = "younger" | "older" | "aligned" | "unknown";

export interface ClientHealthStandingMeasure {
  label: string;
  value: number | string | null;
  unit: string;
}

export interface ClientHealthStandingNextTarget {
  direction: "up" | "down";
  delta: number;
  label: string;
  equivalent_age: number;
  target_pct?: number;
  target_value?: number;
}

export interface ClientHealthStandingComparison {
  key: string;
  label: string;
  value: number;
  unit: string;
  percentile: number;
  reference_percentile: number;
  actual_age_band: string;
  reference_age_band: string;
  median?: number;
  reference_median?: number;
  equivalent_age: number;
  direction?: "higher" | "lower";
  verb?: string;
  source?: string;
  next: ClientHealthStandingNextTarget | null;
  reading?: { source?: string | null; date?: ISODateString | string | null } | null;
  estimated?: boolean;
  measured_value?: number | null;
  as_of?: string | null;
}

export interface ClientHealthStandingDimension {
  id: string;
  tone: ClientHealthStandingTone | string;
  label: string;
  headline: string;
  body: string;
  measures: Array<ClientHealthStandingMeasure | null>;
}

export interface ClientHealthStandingRegionalNote {
  kind?: string;
  tone?: ClientHealthStandingTone | string;
  text: string;
}

// The ONE body-fat estimate (src/repo/body-fat-estimate.ts): central value, its range,
// and what it rests on.
export interface ClientBodyFatEstimate {
  value: number;
  low: number;
  high: number;
  date: string | null;
  basis_line: string;
  sharpen_hint: string | null;
}

export interface ClientHealthStandingBodyComp {
  // null when no DEXA is on file and the card carries the estimate alone.
  measured: { value: number; date: ISODateString | string | null } | null;
  estimated: { value: number; as_of: string } | null;
  fat_mass: { dexa: number | null; est_now: number | null; delta_lbs: number | null } | null;
  trunk_fat_pct: number | null;
  weight?: { current: number | null; at_scan: number | null };
  trend?: string | null;
  note: string;
  regional: {
    visceral_fat_lbs?: number | null;
    almi?: number | null;
    ffmi?: number | null;
    bmd_total?: number | null;
    t_score?: number | null;
    z_score?: number | null;
    android_gynoid?: number | null;
    fat?: Record<string, number | null>;
    lean?: Record<string, number | null>;
    notes?: ClientHealthStandingRegionalNote[];
    [key: string]: unknown;
  } | null;
  effective?: number;
  estimate?: ClientBodyFatEstimate | null;
  // What the anchoring scan is called ("DEXA", "Bod Pod", "hydrostatic test").
  anchor_label?: string | null;
}

export interface ClientHealthStandingBloodPressureSeries {
  systolic: number;
  diastolic: number;
  start: string;
  at: string;
  days: number;
  readings: number;
}

export interface ClientHealthStandingBloodPressurePoint {
  systolic: number;
  diastolic: number;
  at?: string | null;
}

export interface ClientHealthStandingBloodPressure {
  latest: ClientBloodPressureReading | null;
  recent: ClientBloodPressureReading[];
  home?: ClientHealthStandingBloodPressureSeries | null;
  baseline?: ClientHealthStandingBloodPressureSeries | null;
  clinic?: ClientBloodPressureReading | null;
  clinic_series?: ClientHealthStandingBloodPressureSeries | null;
  category: "optimal" | "elevated" | "high" | "low" | null;
  label: string;
  tone: "strong" | "steady" | "watch";
  trajectory: {
    from: ClientHealthStandingBloodPressurePoint;
    to: ClientHealthStandingBloodPressurePoint;
    dir: "improving" | "rising" | "holding";
  } | null;
  white_coat_note?: string | null;
  read: string;
  note: string;
}

export interface ClientHealthStandingBiologicalAge {
  value: number;
  delta: number | null;
  source: string;
  date: ISODateString | string | null;
}

export interface ClientHealthStandingLeadLever {
  headline: string;
  group: string;
  why: string;
  move: string | null;
  markers: unknown[];
  marker: unknown | null;
  tier?: unknown;
  uncertain: boolean;
}

export interface ClientHealthStandingMomentum {
  has_momentum: boolean;
  chips: Array<{ kind: string; text: string; dir: string }>;
  summary: string;
}

export interface ClientHealthStanding {
  generated_at: string;
  subject: {
    age: number | null;
    sex: "male" | "female";
    reference_age: number;
    reference_age_band: string;
  };
  headline: string;
  hero: {
    calendar_age: number | null;
    biological_age: number | null;
    biological_age_source: string;
    biological_age_delta: number | null;
    direction: ClientHealthStandingDirection | string;
    headline: string;
    // Plain-language biological-age read (a direction sentence, no number) — the hero
    // renders THIS, never the raw figure (constitution: no scores on the athlete).
    bio_read?: string | null;
  };
  biological_age: ClientHealthStandingBiologicalAge | null;
  // Deterministic Levine PhenoAge from the panel (plain-language surfaces only), else null.
  pheno_age?: { value: number; delta: number; direction: string; note: string } | null;
  momentum: ClientHealthStandingMomentum;
  lead_lever: ClientHealthStandingLeadLever | null;
  body_comp: ClientHealthStandingBodyComp | null;
  balance: string;
  signal_age: number | null;
  signal_age_label: string | null;
  confidence: string;
  comparisons: ClientHealthStandingComparison[];
  dimensions: ClientHealthStandingDimension[];
  blood_pressure: ClientHealthStandingBloodPressure;
  sources: string[];
}

// AHA PREVENT (2023) cardiovascular-risk read — see src/repo/risk.ts for the source shape.
export type ClientPreventStatus = "computed" | "computed_provisional" | "insufficient_inputs";

export interface ClientPreventAssumption {
  input: string;
  assumed: string;
  reason: string;
}

export interface ClientRiskHorizon {
  ten_year: number | null;
  thirty_year: number | null;
}

export interface ClientRiskProjectionOutcome {
  ten_year: number | null;
  thirty_year: number | null;
  vascular_age: number | null;
}

export interface ClientRiskLeverApplied {
  key: string;
  label: string;
  from: number;
  to: number;
  unit: string;
  detail: string;
}

export interface ClientPreventProjection {
  current: ClientRiskProjectionOutcome;
  targets_met: ClientRiskProjectionOutcome;
  levers_applied: ClientRiskLeverApplied[];
}

export type ClientRiskCategory = "low" | "borderline" | "intermediate" | "high";

export interface ClientPreventEstimate {
  provisional: boolean;
  assumptions: ClientPreventAssumption[];
  confidence: "provisional" | "high";
  // ACC/AHA 10-year ASCVD band (low/borderline/intermediate/high) + a plain-
  // language, whole-picture interpretation. A clinical category, NOT a 0-100
  // wellness grade. Null/empty on older payloads.
  category?: ClientRiskCategory | null;
  interpretation?: string;
  estimates: {
    total_cvd: ClientRiskHorizon;
    ascvd: ClientRiskHorizon;
    heart_failure: ClientRiskHorizon;
  };
  vascular_age: number | null;
  // A REAL recompute of PREVENT with the modifiable levers at target — genuine
  // current-vs-targets-met risk, not invented ribbon geometry. Null-safe for
  // older payloads.
  projection?: ClientPreventProjection | null;
  horizons_note: string;
  frame: string;
}

export interface ClientRiskEnhancer {
  key: string;
  label: string;
  finding: string;
  why: string;
  lever: string | null;
  recheck?: string | null;
}

export interface ClientRiskProjection {
  key: string;
  label: string;
  current: number | null;
  target: number;
  unit: string;
  expected_direction: "lower" | "higher";
  why: string;
}

export interface ClientRiskMarker {
  label: string;
  value: number | null;
  unit: string | null;
  date: string | null;
  source?: string | null;
}

// One age beside PREVENT's vascular age, labelled with what it reads and its date.
export interface ClientRiskAge {
  key: "vascular" | "bloodwork" | "fitness";
  label: string;
  value: number;
  date: string | null;
  source: string;
  reads: string;
  recheck: string | null;
}

// A protective factor on file ("Working for you"), dated.
export interface ClientRiskProtectiveFactor {
  key: string;
  label: string;
  finding: string;
  date: string | null;
  recheck: string | null;
}

// A cardiovascular imaging study on file, as a dated fact (never a PREVENT input).
export interface ClientCardiovascularImaging {
  study_id: number;
  date: string | null;
  procedure: string | null;
  impression: string | null;
  coronary_calcium: { agatston_total: number | null; percentile: string | null } | null;
  note: string | null;
}

export interface ClientCardiovascularRisk {
  model_status: {
    prevent: ClientPreventStatus;
    ascvd_pce: string;
    reason: string;
    next: string;
  };
  inputs: {
    age: number | null;
    sex: string | null;
    bmi: number | null;
    body_fat_pct: number | null;
    body_fat_source: string | null;
    body_fat_date?: string | null;
    diabetes_by_a1c: boolean | null;
    markers: Record<string, ClientRiskMarker>;
    missing_inputs: string[];
  };
  prevent: ClientPreventEstimate | null;
  ages?: ClientRiskAge[];
  enhancers: ClientRiskEnhancer[];
  working_for_you?: ClientRiskProtectiveFactor[];
  projections: ClientRiskProjection[];
  imaging?: ClientCardiovascularImaging[];
  frame: string;
}

export interface ClientFoodNote {
  id: number;
  meal?: string | null;
  raw?: string | null;
  summary?: string | null;
  parsed?: unknown;
  kcal?: number | null;
  protein_g?: number | null;
  carbs_g?: number | null;
  fat_g?: number | null;
  fiber_g?: number | null;
  enrichment_status?: string | null;
  created_at?: string;
  // LOCAL calendar day the meal belongs to (YYYY-MM-DD). May be earlier than the
  // day the row was written, when the entry was backdated.
  date?: string | null;
  // LOCAL wall-clock "HH:MM" (24-hour) the athlete said they ate. Null/absent
  // means unstated — the ordinary case. Never render an absent time as midnight.
  eaten_at?: string | null;
  [key: string]: unknown;
}

export interface ClientFrequentFood {
  meal?: string | null;
  summary: string;
  count: number;
  parsed?: unknown;
  [key: string]: unknown;
}

export interface ClientMealPlanConstraintState {
  status: "current" | "refresh_needed";
  fingerprint: string;
  planned_for_fingerprint: string | null;
  changed_since_planned: boolean;
  legacy_unstamped: boolean;
  reason: string | null;
  conflicts: Array<{ kind: "allergy" | "dietary"; detail: string }>;
  warnings: string[];
}

export interface ClientMealPlan {
  id: number;
  status?: string;
  title?: string | null;
  parsed?: unknown;
  parsed_json?: unknown;
  created_at?: string;
  autonomy?: ClientProposalAutonomy | null;
  constraint_state?: ClientMealPlanConstraintState | null;
  [key: string]: unknown;
}

// Slim projection from listMealPlansSummary() (`GET /mealplans?fields=summary`,
// src/repo/nutrition.ts) — meal NAMES only, no macros/ingredients/raw_output.
// `adequate` is the kcal/protein half of the server's own assessMealPlanAdequacy()
// verdict (`macros_ok`), so a client can pick the canonical current plan without the
// totals this shape omits. Fiber is deliberately NOT part of it — a fiber-short week is
// still the week being eaten, and the persistence gate owns fiber.
export interface ClientMealPlanSummary {
  id: number;
  week_of: string | null;
  status: string;
  created_at: string | null;
  constraint_state?: ClientMealPlanConstraintState | null;
  adequate: boolean;
  days: Array<{ day: string; meals: Array<{ name: string }> }>;
}

export interface ClientProposal {
  id: number;
  kind?: string;
  title?: string;
  status?: string;
  parsed?: unknown;
  parsed_json?: unknown;
  created_at?: string;
  autonomy?: ClientProposalAutonomy | null;
  [key: string]: unknown;
}

// The autonomy layer's outcome riding on a proposal-creating response (lead round):
// applied now (lead mode, `applied` is the change list), waiting for its natural
// boundary (`pending`/`announced` with `applied:false`), or left a reviewable draft
// (tier 'ask' / review_required). Loose on purpose — the server shape is the truth.
export interface ClientProposalAutonomy {
  ok?: boolean;
  status?: "review" | "pending" | "announced" | "applied" | string;
  tier?: string;
  applied?: unknown; // false when held; the applied-change list when it landed now
  pending?: boolean;
  announced?: boolean;
  review_required?: boolean;
  review_reason_code?: string | null;
  effective_date?: string;
  reasons?: string[];
  [key: string]: unknown;
}

export interface ClientProposalResult {
  ok?: boolean;
  proposal?: ClientProposal;
  applied?: unknown;
  swapped?: unknown;
  autonomy?: ClientProposalAutonomy | null;
  error?: string;
}

export interface ClientMealPlanDraftResponse extends ClientOkResponse {
  ok: boolean;
  plan?: ClientMealPlan;
  verified?: ClientAgentVerification | null;
  autonomy?: ClientProposalAutonomy | null;
  agent_status?: string;
}

export interface ClientMealSwapResponse extends ClientOkResponse {
  ok: boolean;
  plan?: ClientMealPlan;
  meal?: unknown;
  agent_status?: string;
}

export interface ClientMealRecipeResponse extends ClientOkResponse {
  ok: boolean;
  recipe?: unknown;
  cached?: boolean;
  agent_status?: string;
}

/**
 * One lab draw or scan (src/repo/lab-draws.ts): a (kind, date) pair, one row however
 * many documents carry it. `date` is the machine key; a person reads `date_words`.
 */
export interface ClientLabDraw {
  date: string;
  date_words: string;
  kind: string;
  label: string;
  doc_id: number;
  doc_ids: number[];
}

export interface ClientHealthDocument {
  id: number;
  kind?: string | null;
  doc_date?: ISODateString | null;
  original_name?: string | null;
  mime?: string | null;
  enrichment_status?: string | null;
  created_at?: string;
  /** When the read in progress was asked for (present only while one is). */
  enrich_since?: string | null;
  /** The upload this record was read out of (null = it is the upload). */
  source_doc_id?: number | null;
  has_file?: boolean;
  /** POST /health-docs: the upload matched this record's content exactly; nothing new was written. */
  duplicate_of?: number | null;
  reanalyzing?: boolean;
  /** A source upload Records shows through its imaging study card (decided server-side). */
  folds_into_study?: boolean;
  // the study a kept upload was folded into: Records shows it under that study's card
  folded_into_study?: number;
  parsed_json?: unknown;
  parsed?: ClientHealthDocumentParsed | null;
  study_files?: ClientImagingStudyFile[];
  [key: string]: unknown;
}

export interface ClientHealthDocumentParsed {
  imaging_study?: ClientImagingStudy;
  markers?: ClientHealthMarker[];
  clinical_facts?: unknown[];
  // A source whose only output is its imaging studies (a pasted radiology report).
  imaging_only?: boolean;
  [key: string]: unknown;
}
export interface ClientDicomImportJob {
  id: number;
  status: "queued" | "running" | "done" | "failed";
  progress?: { entries_seen?: number; instances_indexed?: number; studies_created?: number };
  warnings?: string[];
  result?: { study_ids?: number[]; instances_indexed?: number; studies_created?: number };
  error?: { code?: string };
}
export interface ClientDicomManifest {
  study_id: number;
  series: Array<{
    id: number;
    modality?: string;
    description?: string;
    previewable?: boolean;
    preview_support_reason?: string | null;
    instances: Array<{
      id: number;
      instance_number?: number;
      number_of_frames?: number;
      rows?: number;
      columns?: number;
      previewable?: boolean;
      preview_support_reason?: string | null;
      photometric_interpretation?: string | null;
      pixel_spacing?: string | null;
      image_orientation?: string | null;
      laterality?: string | null;
      [key: string]: unknown;
    }>;
  }>;
}
export interface ClientImagingStudyFile {
  id: number;
  sequence?: number;
  original_name: string;
  mime: string;
  size_bytes?: number;
  source_kind: "report" | "image" | "mychart";
  has_file?: boolean;
}
export interface ClientImagingFinding {
  id?: string;
  source?: "report" | "image_ai" | "mychart" | "patient";
  clinical_system?: string;
  body_region?: string;
  verbatim_site?: string | null;
  laterality?: string;
  finding_text?: string;
  quarantined?: boolean;
  quarantine_reason?: "image_ai_free_text_not_published" | null;
  severity?: string;
  certainty?: string;
  measurements?: Array<{
    name?: string;
    label?: string;
    value?: number | null;
    value_text?: string | null;
    unit?: string | null;
    qualifier?: string | null;
    method?: string | null;
  }>;
  source_spans?: unknown[];
}
export type ClientImagingRecommendationStatus =
  | "recommended"
  | "scheduled"
  | "completed"
  | "declined"
  | "not_needed"
  | "unknown";
export interface ClientImagingRecommendation {
  id?: string;
  source?: string;
  recommendation_text?: string;
  timeframe?: string;
  action?: string;
  status?: ClientImagingRecommendationStatus;
  source_spans?: unknown[];
}
export interface ClientImagingStudy {
  report_status?: string;
  study?: {
    modality?: string;
    raw_modality?: string;
    procedure?: string;
    accession?: string;
    study_date?: string;
    facility?: string;
    ordering_clinician?: string;
    interpreting_clinician?: string;
    [key: string]: unknown;
  };
  anatomy?: {
    clinical_system?: string;
    body_region?: string;
    verbatim_site?: string;
    laterality?: string;
    code?: string;
    [key: string]: unknown;
  };
  report?: {
    history?: string;
    technique?: string;
    comparison?: string;
    findings?: string;
    impression?: string;
    addendum?: string;
    [key: string]: unknown;
  };
  findings?: ClientImagingFinding[];
  recommendations?: ClientImagingRecommendation[];
  provenance?: unknown;
  verification?: {
    needs_confirmation?: boolean;
    user_confirmed?: boolean;
    clinician_confirmed?: boolean;
    [key: string]: unknown;
  };
  dicom?: { series?: unknown[]; [key: string]: unknown } | null;
  [key: string]: unknown;
}

export interface ClientHealthMarker {
  name: string;
  canonical_name?: string;
  value?: number | string | null;
  unit?: string | null;
  flag?: string | null;
  date?: ISODateString | null;
  history?: unknown[];
  [key: string]: unknown;
}

export interface ClientDirective {
  id: number;
  domain?: string;
  marker?: string | null;
  title?: string;
  status?: "active" | "resolved" | "dismissed" | string;
  stale?: boolean;
  acute?: boolean;
  age_days?: number | null;
  trigger_date?: string | null;
  resurfaced_from_id?: number | null;
  // The athlete said "Got it" on a reading that still stands: in effect, not a new item.
  acknowledged?: boolean;
  [key: string]: unknown;
}

// One present marker group (`presentGroups`): the canonical health-group key + its
// display label, in the conventional clinical-review order the catalog renders.
export interface ClientMarkerGroupSummary {
  key: string;
  label: string;
}

// One /api/markers/priority row (src/domain/health/marker-public.ts): the marker
// history row plus "out of range" per the LAB, finished — never re-derived by a
// renderer. The internal ordering signals (impact_score, distance) never arrive, and
// the optimal fields are null where the band is not trustworthy for the marker.
export interface ClientPriorityMarker extends ClientHealthMarker {
  lab_range?: ClientLabRange;
  lab_out_of_range?: boolean;
  lab_out_of_range_side?: "high" | "low" | null;
}

export interface ClientPriorityMarkersResponse {
  flagged_count?: number;
  markers: ClientPriorityMarker[];
  groups?: ClientMarkerGroupSummary[];
}

export interface ClientRecoverySummary {
  has_data?: boolean;
  sources?: string[];
  recovery?: {
    avg_sleep_min?: number | null;
    avg_deep_sleep_min?: number | null;
    avg_rem_sleep_min?: number | null;
    avg_resting_hr?: number | null;
    avg_hrv_ms?: number | null;
    hrv_status?: string | null;
    avg_stress?: number | null;
    avg_body_battery?: number | null;
    avg_respiration?: number | null;
    avg_spo2?: number | null;
    skin_temp_dev_c?: number | null;
    avg_training_readiness?: number | null;
    vo2max?: number | null;
    training_status?: string | null;
    avg_steps?: number | null;
    weight_kg?: number | null;
    body_fat_pct?: number | null;
    muscle_mass_kg?: number | null;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

// Personal-baseline reading bands (VISION Amendment 2). Each dimension carries a
// plain-language `phrase` and the [0,1] band geometry the client hands straight to
// `baselineBandHtml`; the raw numbers ride along for depth but never surface on
// the band row. `hot` (terracotta) marks a lever, never punishment.
//
// `position`/`current` are null when the newest reading is too old to speak for
// today: the band still draws, WITHOUT a dot (a stale reading is never placed as
// if it were current). The provenance trio then lets the client say how old the
// picture is — all three are optional so an older cached client just ignores them.
export interface ClientRecoveryBaselineDimension {
  key: "hrv" | "rhr" | "sleep";
  label: string;
  phrase: string;
  hot: boolean;
  position: number | null;
  range_start: number;
  range_end: number;
  current: number | null;
  p25: number;
  p75: number;
  n: number;
  readings?: number;
  span_days?: number | null;
  last_reading_date?: string | null;
}

export interface ClientRecoveryBaselineRead {
  dimensions: ClientRecoveryBaselineDimension[];
}

export interface ClientTrainingLoadBand {
  label: string;
  phrase: string;
  hot: boolean;
  position: number;
  range_start: number;
  range_end: number;
  current: number;
  p25: number;
  p75: number;
  n: number;
}

export interface ClientTrainingLoadBandResponse {
  band: ClientTrainingLoadBand | null;
}

export interface ClientDirectivesResponse {
  directives: ClientDirective[];
}

// One co-occurring off-marker a symptom link points at (`SymptomLinkMarker`) — the
// lab's own reading, never invented.
export interface ClientSymptomLinkMarker {
  name: string;
  value: number | string | null;
  side: string;
  unit: string | null;
  flag: string | null;
}

// A plausible, non-alarmist symptom → off-marker connection (`symptomMarkerLinks`).
export interface ClientSymptomMarkerLink {
  symptom: string;
  symptom_text: string;
  symptom_source: "context_event" | "checkin" | string;
  symptom_source_date: string | null;
  markers: ClientSymptomLinkMarker[];
  note: string;
}

export interface ClientEvidenceRow {
  claim?: string;
  source_title?: string;
  source_url?: string;
  body?: string;
  confidence?: string | number | null;
  retrieved_at?: string | null;
  marker?: string | null;
  [key: string]: unknown;
}

export interface ClientEvidenceSummary {
  enabled?: boolean;
  total: number;
  markers: Array<{ marker: string; count: number }>;
  [key: string]: unknown;
}

export interface ClientHealthSynthesisResponse {
  synthesis: ClientJsonObject | null;
  focus: ClientJsonObject;
  stale: boolean;
}

export interface ClientHealthReview {
  id?: number;
  status?: string;
  parsed?: unknown;
  created_at?: string;
  [key: string]: unknown;
}

export interface ClientContextEvent {
  id: number;
  kind: string;
  title?: string | null;
  detail?: string | null;
  start_date?: ISODateString | null;
  end_date?: ISODateString | null;
  /** YYYY-MM-DD the athlete explicitly closed it (healed / over); null = still open. */
  resolved_at?: ISODateString | null;
  archived?: boolean | number;
  meta?: unknown;
  [key: string]: unknown;
}

// Cheap one-tap life context (travel/drinks/rough sleep/work crunch/feeling off) —
// a controlled vocabulary reusing context_events with kind:'tag'. Evidence for the
// insight generator, never advice; never rendered as a lecture.
export interface ClientContextTagDef {
  key: string;
  label: string;
  /** What tapping the tag changes today, in one plain sentence (src/repo/context-tag-effects.ts). */
  effect?: string;
}

export interface ClientContextTag {
  id: number;
  key: string;
  label: string;
  date: ISODateString;
}

export interface ClientContextTagToggleResponse {
  on: boolean;
  row: ClientContextEvent | null;
}

export interface ClientFamilyMember {
  id: number;
  name: string;
  color?: string | null;
  relationship?: string | null;
  birthdate?: string | null;
  notes?: string | null;
  allergies?: string | null;
  dietary_restrictions?: string | null;
  [key: string]: unknown;
}

export interface ClientSupplement {
  id: number;
  name: string;
  dose?: string | null;
  active?: boolean | number;
  [key: string]: unknown;
}

export type ClientMemoryKind =
  | "note"
  | "preference"
  | "constraint"
  | "goal"
  | "fact"
  | "observation"
  | "injury"
  | "decision"
  | "milestone"
  | "learning"
  | "reaction"
  | string;

export interface ClientMemory {
  id: number;
  content: string;
  kind?: ClientMemoryKind | null;
  source?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  superseded_by?: number | null;
  confidence?: number | null;
  last_referenced_at?: string | null;
}

export interface ClientMemorySupersedeResponse {
  superseded: ClientMemory;
  replacement: ClientMemory | null;
}

export interface ClientOutcomeLearning {
  id: number;
  content: string;
  noticed_at: string | null;
}

export interface ClientOutcomeLearningsResponse {
  learnings: ClientOutcomeLearning[];
}

export type ClientLearnedKind = "memory" | "learning" | "directive" | "applied" | "about_me" | "outcome";

export interface ClientLearnedItem {
  when: string;
  kind: ClientLearnedKind;
  title: string;
  detail?: string;
  source?: string;
  // An attributed case-conference specialist line when one is durably stored on
  // the decision ("Lab reader: ApoB is the one to move"). Optional + null-safe.
  voice?: string;
}

export interface ClientLearnedTimeline {
  items: ClientLearnedItem[];
}

// ---- inspectable beliefs (W3.6): what the coach currently believes, correctable ----
export type ClientBeliefGroupKind = "learned_model" | "felt_signal" | "personal_modifier";

export interface ClientBeliefRow {
  id: string;
  group: ClientBeliefGroupKind;
  statement: string;
  why: string; // evidence provenance in plain words — never a number/score
  confidence: string; // confidence WORD only
  disputed: boolean;
}

export interface ClientBeliefGroupView {
  kind: ClientBeliefGroupKind;
  label: string;
  rows: ClientBeliefRow[];
}

export interface ClientBeliefsView {
  groups: ClientBeliefGroupView[];
  set_aside: ClientBeliefRow[];
  directives: { active_count: number; note: string };
}

// ---- the team's-week digest (GET /api/team-week) ----------------------------
/** The six seats at the table — one per stone, a role never a persona (src/repo/team-seats.ts). */
export type ClientTeamSeatKey = "strength" | "endurance" | "recovery" | "fuel" | "body" | "heart";
export interface ClientTeamWeekChange {
  text: string;
  /** The specialist's line when the conference stored one, else the seat's role word ("Strength"). */
  specialist: string | null;
  seat?: ClientTeamSeatKey;
  when: string;
}
export interface ClientTeamWeekSeat {
  seat: ClientTeamSeatKey;
  /** "Strength" | "Run" | "Recovery" | "Fuel" | "Body" | "Heart" */
  role: string;
  /** ONE spoken sentence: the seat's most material call this week. */
  did: string;
  /** What the seat expects and by when, from the decision's own expectation; null when none is open. */
  expects: string | null;
  /** How the seat's last concluded call landed, with its subject; null when none concluded. */
  landed: string | null;
  /** Local date of the call (YYYY-MM-DD). */
  when: string;
}
/** Two seats pulling against each other, said once, with a what-if to PREFILL chat with (never sent). */
export interface ClientTeamWeekLink {
  seats: ClientTeamSeatKey[];
  text: string;
  ask: string;
}
export interface ClientTeamWeekDomainGroup {
  domain: string;
  label: string;
  changes: ClientTeamWeekChange[];
}
export interface ClientTeamWeekFlag {
  kind: "directive" | "review" | string;
  text: string;
  domain: string;
  when: string;
}
export interface ClientTeamWeekWatch {
  text: string;
  through: string | null;
  source: "attention" | "expectation" | string;
}
export interface ClientTeamWeekLanded {
  text: string;
  verdict: string;
  when: string;
  tone?: "good" | "quiet" | string;
  seat?: ClientTeamSeatKey;
}
export interface ClientTeamWeekInsight {
  id: number;
  text: string;
  when: string;
  backlog: boolean;
}
export interface ClientTeamWeek {
  lead: string;
  did: ClientTeamWeekDomainGroup[];
  flagged: ClientTeamWeekFlag[];
  watching: ClientTeamWeekWatch[];
  landed: ClientTeamWeekLanded[];
  insights: ClientTeamWeekInsight[];
  /** At most 3, most material first; [] on a quiet week. */
  seats?: ClientTeamWeekSeat[];
  /** From the cut read when lifts are sliding during a confident cut; null otherwise. */
  link?: ClientTeamWeekLink | null;
  /** How many changes the week holds (a count is a fact, not a grade). */
  changes_count?: number;
}

// ---- Next checkup (the doctor-loop, surfaced) --------------------------------
export type ClientCheckupItemKind = "lab" | "dexa" | "review" | "add";
export interface ClientCheckupItem {
  signal_key: string;
  label: string;
  kind: ClientCheckupItemKind;
  next_due: string | null;
  when_text: string | null;
  why: string;
}
export type ClientFollowThroughStatus = "moving_your_way" | "not_yet" | "awaiting_recheck";
export type ClientFollowThroughRecheck = "due" | "upcoming" | "none";
export interface ClientFollowThroughItem {
  marker: string;
  marker_key: string;
  via: string[];
  status: ClientFollowThroughStatus;
  status_text: string;
  latest_value: string | null;
  latest_date: string | null;
  trend_dir: "rising" | "falling" | "stable" | null;
  trend_text: string | null;
  recheck: ClientFollowThroughRecheck;
  recheck_next_due: string | null;
  recheck_text: string;
}
export interface ClientCheckupOrderedLab {
  label: string;
  detail: string | null;
  source: "review" | "visit_note";
}
export interface ClientCheckupPrep {
  ordered_labs: ClientCheckupOrderedLab[];
  bring: string[];
  questions: string[];
}
export interface ClientCheckupVisitLab {
  label: string;
  last_date: string | null;
  state: "past_window" | "opens_in_window";
}
export interface ClientCheckupVisitDexa {
  last_date: string | null;
  last_weight_lb: number | null;
  current_weight_lb: number | null;
  why: string;
}
export interface ClientCheckupVisit {
  window_start: string;
  window_end: string;
  why: string;
  labs: ClientCheckupVisitLab[];
  add: Array<{ label: string; why: string }>;
  dexa: ClientCheckupVisitDexa | null;
  prep: string[];
}
export interface ClientNextCheckup {
  lede: string;
  due_now: ClientCheckupItem[];
  upcoming: ClientCheckupItem[];
  follow_through: ClientFollowThroughItem[];
  prep: ClientCheckupPrep;
  // Optional for older cached payloads; the server always sends it (null when nothing is due).
  visit?: ClientCheckupVisit | null;
  // A draw they said happened whose results are not in yet; `lede` then says the same line.
  awaiting?: { drawn_on: string; line: string } | null;
  has_content: boolean;
  frame: string;
}

export interface ClientInsight {
  id: number;
  title?: string | null;
  text?: string | null;
  status?: string;
  created_at?: string;
  [key: string]: unknown;
}

export interface ClientInsightGenerateResponse extends ClientOkResponse {
  ok: boolean;
  found?: boolean;
  insight?: ClientInsight;
  agent_status?: string;
}

export interface ClientAgentJob {
  id: number;
  kind: string;
  status: "queued" | "running" | "done" | "error" | "canceled" | string;
  phase?: string | null;
  progress?: number | null;
  result?: unknown;
  error?: string | null;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export type ClientSessionSuggestResponse =
  | {
      ok: true;
      session: ClientSessionSuggestion;
      verified?: ClientAgentVerification;
      agent?: string | null;
      tried?: ClientAgentAttempt[] | null;
      agent_status?: string;
    }
  | {
      ok: false;
      error?: string;
      agent?: string | null;
      tried?: ClientAgentAttempt[] | null;
      agent_status?: string;
    }
  | ClientAgentJobEnvelope;

export interface ClientSessionAdditionItem {
  exercise: string;
  mode: "reps" | "timed";
  sets: number;
  rep_low: number | null;
  rep_high: number | null;
  target_weight: number | null;
  target_seconds: number | null;
  load_basis: "assisted" | "loaded" | "bodyweight" | "open";
  input: unknown;
  muscle_group: string | null;
  fit: string;
  note: string | null;
  last_set: ClientLoggedSet | null;
}

export type ClientSessionAdditionsResponse =
  | {
      ok: true;
      date: ISODateString | string;
      why: string;
      suggestions: ClientSessionAdditionItem[];
      source: "agent" | "deterministic";
      fallback?: string;
      agent: string | null;
      tried?: ClientAgentAttempt[] | null;
      agent_status?: string;
    }
  | {
      ok: false;
      error?: string;
      agent?: string | null;
      tried?: ClientAgentAttempt[] | null;
      agent_status?: string;
    }
  | ClientAgentJobEnvelope;

export interface ClientAgentJobsResponse {
  ok: boolean;
  jobs: ClientAgentJob[];
}

/** POST /api/welcome: the coach's first conversation, always a durable `welcome` job. */
export type ClientWelcomeQueuedResponse =
  | { ok: true; job: ClientAgentJob }
  | { ok: false; error: string; tried: ClientAgentAttempt[] };

/** One lifting day in the welcome's first week. `dow` 0 = Sunday; null when no lifting weekdays were stated. */
export interface ClientWelcomeWeekDay {
  dow: number | null;
  /** null on a run-only day (the reveal's whole week). */
  day_number: number | null;
  name: string;
  /** The run the calendar places on this weekday (the reveal only). */
  run?: string;
}

/** One lifting day of the first week as it is written (a preview: always a plan day). */
export interface ClientFirstWeekDay {
  dow: number | null;
  day_number: number;
  name: string;
}

/**
 * The `welcome` job's result (src/coachOps/welcome.ts). `week_state` says where the week
 * is: applied (on the plan now), announced (lands at the person's next boundary), draft
 * (held for review), existing (a plan was already there), queued (a busy host handed it to
 * its own compose job, `week_job_id`), failed, on_hold (they cannot lift for now, so no week
 * starts; `week` holds only the runs they named), or none (they do not lift: no week is
 * composed, and `week` holds only the runs they named).
 */
export type ClientWelcomeResult =
  | {
      ok: true;
      reply: string;
      week: ClientWelcomeWeekDay[] | null;
      week_state: "applied" | "announced" | "draft" | "existing" | "queued" | "failed" | "none" | "on_hold";
      week_job_id?: number | null;
      fuel: { target_kcal: number | null; protein_g: number | null } | null;
      fuel_state: "set" | "existing" | "none";
      follow_up?: ClientWelcomeFollowUp;
      applied: {
        about_me: boolean;
        profile: boolean;
        goal: string | null;
        endurance_goal: "race" | "standing" | null;
        /** Present only when they said they do not lift. */
        lifting?: "no";
        lift_days: number[];
        lift_split: string | null;
        run_days: number[];
        supplements: number;
        memories: number;
        context_events: number;
        movement_considerations: number;
      };
      agent: string;
      tried: ClientAgentAttempt[];
      agent_status?: string;
    }
  | { ok: false; error: string; agent: null; tried: ClientAgentAttempt[]; agent_busy?: true; agent_status?: string };

/**
 * The running `welcome` job's `meta` (src/coachOps/welcome.ts WelcomePhaseMeta): the step
 * it is on and what has already landed — the coach's reply from `fuel` on, the starting
 * fuel from `week` on — so the Meet stage paints each piece as it exists, and a reload or
 * a second device re-attaching shows it too. `detail` is the week composer's own words.
 */
export interface ClientWelcomePhaseMeta {
  step: "understand" | "fuel" | "week";
  frac?: { done: number; total: number };
  reply?: string;
  fuel?: { target_kcal: number | null; protein_g: number | null } | null;
  fuel_state?: "set" | "existing" | "none";
  detail?: string;
  /** The first week's days as they are written — a preview, at most 7 rows. */
  days_so_far?: ClientFirstWeekDay[];
  /** The one follow-up question (run days / weekly distance), from `fuel` on. */
  follow_up?: ClientWelcomeFollowUp;
}

/** The welcome's one follow-up question: what it asks about, and the words. */
export interface ClientWelcomeFollowUp {
  asks: Array<"days" | "volume">;
  question: string;
}

/** POST /api/welcome/follow-up: the answer read and applied, the coach's reply, the week now. */
export interface ClientWelcomeFollowUpResponse {
  ok: true;
  reply: string;
  applied: { run_days: number[]; weekly_km: number | null };
  week: ClientWelcomeWeekDay[] | null;
}

/**
 * GET /api/welcome/first-week (and POST …/seen, which answers the status after): the
 * welcome's first week as the rest of the app sees it (src/repo/first-week.ts) —
 * `building` with the days written so far, a one-shot `ready`/`failed` until some
 * surface has said so, else `none`. `final`: nothing is building or owed.
 */
export interface ClientFirstWeekStatus {
  state: "building" | "ready" | "failed" | "none";
  job_id: number | null;
  days: ClientFirstWeekDay[];
  week_state: string | null;
  final: boolean;
}

/** POST /api/agents/:name/verify: one "say hello" round-trip for that agent only. */
export type ClientAgentVerifyResponse =
  | { ok: true; agent: string; ms: number }
  | {
      ok: false;
      agent: string;
      /** busy = the host had no free slot: retry shortly, never show it as a failure. */
      reason: "busy" | "not_signed_in" | "timeout" | "failed" | "not_installed";
      message: string;
    };

/** POST /api/what-if: always a durable job; its result is a WhatIfResult or the designed failure. */
export type ClientWhatIfQueuedResponse =
  | { ok: true; job: ClientAgentJob }
  | { ok: false; error: string; tried: ClientAgentAttempt[] };

/**
 * POST /api/what-if/do: the what-if's change handed to the team as a draft, routed by
 * the server's autonomy policy (src/coachOps/whatif.ts whatIfDo). The `state` is the
 * server's reading of the policy's outcome; a client only frames it.
 */
export type ClientWhatIfDoResponse = import("./what-if.js").WhatIfDoResult;

export interface ClientAgentJobResponse {
  ok: boolean;
  job: ClientAgentJob | null;
  error?: string;
}

export interface ClientChatTurn {
  id: number;
  status: "queued" | "running" | "done" | "error" | "canceled" | string;
  phase?: string | null;
  progress?: number | null;
  user_message_id?: number | null;
  assistant_message_id?: number | null;
  error?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface ClientChatPostResponse {
  ok: true;
  replayed?: boolean;
  turn: ClientChatTurn;
  user_message: ClientChatMessage;
}

export interface ClientChatTurnCancelResponse {
  ok: boolean;
  turn: ClientChatTurn | null;
}

export interface ClientDeleteResponse {
  ok?: boolean;
  deleted?: number;
  removed?: number;
  error?: string;
}

export interface ClientBodyMeasurement {
  id: number;
  date: string;
  waist_in: number | null;
  hip_in: number | null;
  chest_in: number | null;
  shoulder_in: number | null;
  neck_in: number | null;
  thigh_in: number | null;
  upper_arm_in: number | null;
  calf_in: number | null;
  forearm_in: number | null;
  note: string | null;
  source: string | null;
  created_at?: string;
}
export interface ClientBodyIndicator {
  key: string;
  label: string;
  value: number | null;
  unit: string;
  zone: string | null;
  tone: "ok" | "watch" | "warn" | "info";
  read: string;
  estimate?: boolean;
  needs?: string[];
}
export interface ClientBodySiteTrend {
  key: string;
  label: string;
  unit: string;
  latest: number | null;
  n: number;
  points: number[];
  slope_per_week: number | null;
  change: number | null;
  span_days: number | null;
  direction: "up" | "down" | "steady" | null;
  text: string;
}
export interface ClientBodyMetricTrends {
  window_days: number | null;
  sites: ClientBodySiteTrend[];
  weight: ClientBodySiteTrend;
}
export interface ClientBodyCompBand {
  from: number;
  to: number;
  label: string;
  tone: "ok" | "watch" | "warn" | "info";
}
export interface ClientBodyCompScale {
  key: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  bands: ClientBodyCompBand[];
  optimal: { from: number; to: number };
  value: number | null;
  projected: number | null;
  horizon_weeks: number;
  estimate: boolean;
  read: string;
}
export interface ClientBodyCompFocus {
  scales: ClientBodyCompScale[];
  focus: { key: string; label: string; line: string } | null;
  heading: string | null;
}
export interface ClientBodyMetricsSummary {
  latest: ClientBodyMeasurement | null;
  measurements: ClientBodyMeasurement[];
  indicators: ClientBodyIndicator[];
  trends: ClientBodyMetricTrends;
  profile: { height_in: number | null; sex: string; weight_lb: number | null; goal_weight_lb: number | null };
  needs_height: boolean;
  unit: "in" | "cm";
  sites: {
    key: string;
    label: string;
    hint: string;
    range: { min: number; max: number; typical_min: number | null; typical_max: number | null };
  }[];
  measurement_issues: Array<{ site: string; severity: "error" | "warning"; message: string }>;
  comp: ClientBodyCompFocus;
}

// ---- redraw my week (POST/GET /api/plan/redraw) ----
//
// The Plan tab's own door to the training-STRUCTURE hand-off that chat has always had.
// The receipt is a server-owned readback, not a claim made at the door: `verified` is
// true only when the stored request row carries the athlete's own words AND something is
// genuinely in flight for them.

export interface ClientPlanRedrawBuild {
  job_id: number;
  status: string;
}

/** The request row itself — the PWA reads only its athlete-facing sentence. */
export interface ClientPlanRedrawDecision {
  id: number;
  status: string;
  summary?: string;
  rationale?: string | null;
  action?: { kind?: string; request?: string; user_explanation?: string } | null;
}

export interface ClientPlanRedrawBuiltDecision {
  id: number;
  status: string;
  effective_date: string | null;
  summary?: string;
}

export interface ClientPlanRedrawReceipt {
  ok: boolean;
  /** The designed ok:false-at-200 signal carries the reason here. */
  error?: string;
  verified?: boolean;
  decision_id?: number | null;
  decision?: ClientPlanRedrawDecision | null;
  /** "lands" = announces and lands at the boundary with Undo; "asks" = waits to be confirmed. */
  posture?: "lands" | "asks";
  lands_on?: string | null;
  build?: ClientPlanRedrawBuild | null;
  built_decision?: ClientPlanRedrawBuiltDecision | null;
}

export interface ClientPlanRedrawStanding {
  decision_id: number;
  request: string;
  summary: string;
  source: string;
  posture: "lands" | "asks";
  lands_on: string | null;
  build: ClientPlanRedrawBuild | null;
  outcome: "built" | "failed" | null;
  error: string | null;
  review_required: boolean;
  built_decision: ClientPlanRedrawBuiltDecision | null;
  explanation: string | null;
  asked_at: string | null;
}

export interface ClientPlanRedrawStatus {
  /** Server policy — what the built week will do, so the entry's copy never promises otherwise. */
  posture: "lands" | "asks";
  /** The stored-sentence bound; the composer's maxlength, so the client never restates it. */
  max_chars: number;
  standing: ClientPlanRedrawStanding[];
}

// A fan-in (GET /horizon-race, /train-home, /you-health, and /today?surface=today|session's
// `responses`): the body each named GET path would answer, keyed by that path, for
// priming the request layer.
export interface ClientApiFanIn {
  responses: Record<string, unknown>;
}

export interface ClientApiResponses {
  "/api/health": ClientHealthResponse;
  "/api/ready": ClientReadinessResponse;
  "/api/version": ClientVersionResponse;
  "/api/update-status": ClientUpdateStatus;
  "/api/update-check": ClientUpdateStatus;
  "/api/update/apply": ClientUpdateApplyResponse;
  "/api/feedback": ClientFeedbackResponse;
  "/api/feedback/preview": ClientFeedbackPreview;
  "/api/settings": ClientSettingsResponse;
  "/api/settings/units/detect": ClientUnitsDetectResponse;
  "/api/agents": ClientAgentConfig;
  "/api/agent-stats": ClientAgentStats;
  "/api/brain-diagnostics": ClientBrainDiagnostics;
  "/api/diagnostics": ClientDiagnosticsResponse;
  "/api/telemetry/client": undefined;
  "/api/brain/decisions": ClientBrainDecisionSummary[];
  "/api/brain/decisions/waiting": ClientBrainDecisionSummary[];
  "/api/brain/changes": import("./brain-changes.js").ClientBrainChanges;
  "/api/brain/changes/seen": import("./brain-changes.js").ClientBrainChangesSeenResponse;
  "/api/agent-clis/update": ClientAgentCliUpdateStatus;
  "/api/art/manifest": ClientArtManifestResponse;
  "/api/art/versions": ClientArtVersionsResponse;
  "/api/art/state": ClientArtStateResponse;
  "/api/art/regenerate": ClientArtRegenerateResponse;
  "/api/art/stats": ClientArtStatsResponse;
  "/api/apple-health/config": ClientAppleHealthConfig;
  "/api/apple-health/connections": ClientAppleHealthConnectionsResponse;
  "/api/apple-health/connections/:id": ClientAppleHealthConnectionRevokeResponse;
  "/api/apple-health/pairings": ClientAppleHealthPairingResponse;
  "/api/auth/status": ClientAuthStatus;
  "/api/auth/devices": ClientAuthDevicesResponse;
  "/api/auth/devices/:id": ClientAuthMutation;
  "/api/auth/devices/revoke-others": ClientAuthMutation;
  "/api/auth/pairing-codes": ClientAuthPairingCode;
  "/api/auth/passkeys": ClientAuthPasskeysResponse;
  "/api/auth/passkeys/:id": ClientAuthMutation;
  "/api/auth/resource-link": ClientAuthLink;
  "/api/auth/calendar-link": ClientAuthLink;
  "/api/auth/mcp-clients": ClientMcpClientsResponse | ClientMcpClientCreated;
  "/api/auth/mcp-clients/:id": ClientAuthMutation;
  "/api/profile": ClientProfile;
  "/api/profile/movement-considerations": ClientMovementConsiderations | null;
  "/api/goal": ClientGoalCheck;
  "/api/training-intent": ClientTrainingIntentResponse;
  // GET reads the drive; PUT sets it and answers with the receipt (always 200).
  "/api/training-drive": ClientTrainingDriveRead | ClientSetTrainingDriveResponse;
  "/api/training-drive/offer/accept": ClientPushOfferAnswerResponse;
  "/api/training-drive/offer/dismiss": ClientPushOfferAnswerResponse;
  "/api/bodyweight": ClientWeightRow[];
  "/api/body-metrics": ClientBodyMetricsSummary;
  "/api/body-metrics/trends": ClientBodyMetricTrends;
  "/api/blood-pressure": ClientBloodPressureReading[];
  // GET lists readings with the catalog; POST logs one reading and answers with it.
  "/api/mobility-checks": MobilityChecksList | MobilityCheckLogResult;
  "/api/mobility-checks/:id": MobilityCheckDeleteResult;
  "/api/mobility-standing": MobilityStanding;
  "/api/checkins": ClientCheckin[] | ClientCheckin | null;
  "/api/plan": ClientPlanDay[];
  "/api/plan/week": ClientPlanWeek;
  "/api/plan/look-ahead": ClientPlanLookAhead;
  "/api/plan/day-detail": DayDetail | null;
  "/api/week": WeekRead;
  "/api/plan/:day/order-for-effect": ClientPlanDay | null;
  // POST asks for a redraw and answers with the receipt; GET reports what is standing.
  "/api/plan/redraw": ClientPlanRedrawReceipt | ClientPlanRedrawStatus;
  "/api/exercises": ClientExercise[];
  "/api/exercises/reconcile-names": ClientExerciseNameReconcileResponse;
  "/api/exercise-guides/status": ClientExerciseGuideStatus;
  "/api/exercise-guides/suggestions": ClientExerciseGuideSuggestion[];
  "/api/exercise-guides/import": ClientExerciseGuideImportResponse;
  "/api/exercise-guides/attach": ClientExerciseGuideAttachResponse;
  "/api/exercise-guides/detach": ClientExerciseGuideAttachResponse;
  "/api/sessions": ClientTrainingSession[] | ClientTrainingSession | null;
  "/api/sessions/debrief": ClientActivityDebrief | null;
  "/api/sessions/skip": ClientOkResponse;
  "/api/sets": ClientLoggedSet;
  "/api/last-set": ClientLoggedSet | null;
  // Batch form of /last-set for the PWA session card: one entry per requested
  // name, each exactly what /last-set answers for it.
  "/api/last-sets": Record<string, ClientLoggedSet | null>;
  "/api/strength-journey": ClientStrengthJourney | ClientStrengthJourneySetResponse;
  // Every anchor the athlete is rebuilding, one journey each (one active
  // objective per lift). The Progress card reads this; the singular path above
  // still answers with the primary anchor plus the no-anchor suggestion.
  "/api/strength-journeys": ClientStrengthJourneysResponse;
  "/api/strength-journey/suggestion/dismiss": { dismissed_at: string };
  "/api/strength-objectives/drop": ClientStrengthObjectiveChange | null;
  "/api/strength-objectives/restore": ClientStrengthObjectiveChange | null;
  "/api/activities": ClientActivity[];
  "/api/agent/run": ClientProposalResult | ClientAgentJobEnvelope;
  "/api/garmin/daily": ClientGarminDailyMetric[];
  "/api/garmin/unreconciled": ClientGarminActivity[];
  "/api/garmin/reconcile": ClientGarminReconcileResponse;
  "/api/garmin/export-backfill": ClientGarminExportBackfillResponse;
  "/api/garmin/sync": ClientGarminSyncResponse;
  "/api/recent-training": ClientRecentTrainingFeedRow[];
  "/api/stats": ClientWeeklyStats;
  "/api/training-load": ClientTrainingLoadBandResponse;
  "/api/endurance-prs": ClientEndurancePRs;
  "/api/run-compliance": ClientRunCompliance;
  "/api/calibration/status": ClientCalibrationStatusResponse;
  "/api/cardio": ClientCardioEffort[];
  "/api/endurance-goal": ClientEnduranceGoal | null;
  "/api/volume": ClientVolumeByMuscleResponse;
  "/api/calendar": ClientTrainingCalendarResponse;
  "/api/week-wins": ClientWeekWinsResponse;
  "/api/today": ClientTodayAggregate;
  "/api/today-side": ClientTodaySideRead;
  "/api/today-plan-day": ClientTodayPlanDaySelection | ClientTodayCalendarDay | null;
  "/api/today-strength-line": ClientTodayStrengthLine;
  "/api/today-read": ClientDayRead;
  "/api/today-read/reshape": ClientDayRead | { ok: true; job: ClientAgentJob };
  "/api/today-read/trade-rest": ClientRestTradeResponse;
  "/api/session-suggest": ClientSessionSuggestResponse;
  "/api/session-additions": ClientSessionAdditionsResponse;
  "/api/daily-session": ClientDailySessionComposition | null;
  "/api/daily-session/preview": ClientDailySessionPreview | null;
  "/api/daily-session/prepare": ClientDailySessionPrepareResponse;
  "/api/daily-session/items": ClientDailySessionItemsAppendResponse | ClientDailySessionItemRemoveResponse;
  "/api/daily-session/discard": ClientDailySessionDiscardResponse;
  "/api/daily-session/outcome": ClientDailySessionOutcomeRead | null;
  "/api/session-primer": ClientSessionPrimer | null;
  "/api/week-ahead": ClientWeekAheadResponse;
  "/api/today-agenda": ClientTodayAgenda;
  "/api/today-agenda/ack": ClientTodayAgendaAckResponse;
  "/api/today-agenda/dismiss": ClientTodayAgendaDismissResponse;
  "/api/goal-checkin/confirm": ClientOkResponse;
  "/api/today-asks": import("./brief-asks.js").BriefAsks;
  "/api/today-asks/answer": import("./brief-asks.js").BriefAskAnswerResult;
  "/api/today/stones": TodayStonesRead;
  "/api/today-path": import("./today-path.js").TodayPath;
  "/api/today-digest": import("./today-digest.js").TodayDigest;
  "/api/day-record": DayRecord;
  "/api/what-if": ClientWhatIfQueuedResponse;
  "/api/what-if/do": ClientWhatIfDoResponse;
  "/api/learned-timeline": ClientLearnedTimeline;
  "/api/beliefs": ClientBeliefsView;
  "/api/team-week": ClientTeamWeek;
  "/api/health/next-checkup": ClientNextCheckup;
  "/api/since-last": ClientTodayAgendaCandidate | null;
  "/api/guidelines": ClientGuidelinesResponse;
  "/api/nutrition/meal-context": { recent: { id: number; meal: string; date: string } | null; staples: { item: string; amount: string }[]; facts: { id: number; content: string }[] };
  "/api/nutrition/day": ClientDayIntake;
  "/api/nutrition/progress": ClientNutritionProgress;
  "/api/next-step": ClientNextStep | null;
  "/api/nutrition/expenditure": ClientExpenditureEstimate;
  "/api/nutrition/checkin": ClientProposalResult;
  "/api/nutrition/goal-pace": ClientGoalPaceResponse;
  "/api/nutrition/fueling-followup": ClientFuelingFollowup;
  "/api/nutrition/fueling-feedback": ClientFuelingFeedback;
  "/api/coach/mealplan": ClientMealPlanDraftResponse | ClientAgentJobEnvelope;
  "/api/mealplans": ClientMealPlan[];
  "/api/food-notes": ClientFoodNote[] | ClientFoodNote;
  "/api/frequent-foods": ClientFrequentFood[];
  "/api/nutrition/intake-band": ClientIntakeBand;
  "/api/fuel/ideas": ClientFuelIdeas;
  "/api/proposals": ClientProposal[];
  "/api/program/evolve": ClientProposalResult | ClientAgentJobEnvelope;
  // The blank-slate first week. Same envelope as evolve — it enqueues a durable job,
  // and the op it runs returns the same proposal/autonomy/error shape (its extra
  // `days` count is server-side bookkeeping the PWA never reads).
  "/api/program/compose-week": ClientProposalResult | ClientAgentJobEnvelope;
  "/api/program/progression": ClientPrescription[];
  "/api/program/progression/apply": ClientProposalResult;
  "/api/program/swap": ClientProposalResult;
  "/api/program/swap/apply": ClientProposalResult;
  "/api/program/variations": ClientExerciseVariation[];
  "/api/program/balance": ClientProgramBalance;
  "/api/muscle-load": ClientMuscleLoad;
  "/api/program/adjustments": ClientProgramAdjustment[];
  "/api/program/blocks": ClientProgramBlock[] | ClientProgramBlock;
  "/api/program/blocks/active": ClientProgramBlock | null;
  "/api/program-state": ClientProgramState;
  "/api/performance": ClientPerformanceStanding;
  "/api/run-plan": ClientWeeklyRunPlan;
  "/api/race-build": ClientRaceBuild;
  "/api/race-build/days": RaceDays;
  "/api/horizon-race": ClientApiFanIn;
  "/api/train-home": ClientApiFanIn;
  "/api/you-health": ClientApiFanIn;
  "/api/training-agenda": ClientFlexibleTrainingAgenda;
  "/api/run-zones": ClientRunZones;
  "/api/muscle-trajectory": ClientMuscleGroupTrajectory;
  "/api/strength-capability": StrengthCapabilityRead;
  "/api/test-week": ClientTestWeekDue;
  "/api/dexa-targeting": ClientDexaTargeting;
  "/api/journey": ClientJourneyRead;
  "/api/journey/milestones": ClientJourneyMilestone[];
  "/api/journey/goal-consistency": ClientGoalConsistencyRead;
  "/api/journey/timeline": ClientForwardTimelineEntry[];
  "/api/journey/transition-suggestion": ClientJourneyTransitionSuggestion | null;
  "/api/goal-reviews": import("./goal-reviews.js").GoalReviewListResponse;
  "/api/program/run-plan/apply": ClientProposalResult;
  "/api/coaching-focus": ClientCoachingFocus;
  "/api/health/markers": ClientHealthMarker[];
  "/api/markers/priority": ClientPriorityMarkersResponse;
  "/api/health/standing": ClientHealthStanding;
  "/api/health/risk": ClientCardiovascularRisk;
  "/api/health/review": ClientHealthReview | null;
  "/api/health/synthesis": ClientHealthSynthesisResponse;
  "/api/directives": ClientDirectivesResponse;
  "/api/directives/derive": ClientDirectivesResponse & { ok: true; derived: number };
  "/api/markers/reconcile": ClientOkResponse & { merges?: unknown[] };
  "/api/recovery": ClientRecoverySummary;
  "/api/recovery/baseline": ClientRecoveryBaselineRead;
  "/api/symptom-links": { links: ClientSymptomMarkerLink[] };
  "/api/training-symptoms": ClientTrainingSymptom[] | ClientTrainingSymptom;
  "/api/training-symptoms/observation": ClientExerciseSymptomObservationResponse;
  "/api/evidence": ClientEvidenceRow[];
  "/api/evidence/summary": ClientEvidenceSummary;
  "/api/insights": ClientInsight[];
  "/api/insights/generate": ClientInsightGenerateResponse | ClientAgentJobEnvelope;
  "/api/health-docs": ClientHealthDocument[];
  "/api/health-docs/arrival": import("./health-records.js").ClientHealthResultArrival | null;
  "/api/health-docs/dexa-compare": import("./health-records.js").ClientDexaCompareRead;
  "/api/health-docs/draws": ClientLabDraw[];
  "/api/health-docs/imaging": ClientHealthDocument;
  "/api/health-docs/imaging/dicom-imports": ClientDicomImportJob;
  "/api/context-events": ClientContextEvent[];
  "/api/context-tags": ClientContextTag[];
  "/api/context-tags/vocab": ClientContextTagDef[];
  "/api/context-tags/toggle": ClientContextTagToggleResponse;
  "/api/injury-impacts": ClientInjuryImpactsResponse;
  "/api/family": ClientFamilyMember[];
  "/api/learnings": ClientOutcomeLearningsResponse;
  "/api/memory": ClientMemory[] | ClientMemory;
  "/api/supplements": ClientSupplement[];
  "/api/supplements/understand": { ok: true; supplements: ClientSupplement[] };
  "/api/onboard": ClientOkResponse;
  "/api/welcome": ClientWelcomeQueuedResponse;
  "/api/welcome/follow-up": ClientWelcomeFollowUpResponse;
  "/api/welcome/first-week": ClientFirstWeekStatus;
  "/api/welcome/first-week/seen": ClientFirstWeekStatus;
  "/api/chat": ClientChatMessage[] | ClientChatPostResponse;
  "/api/chat/sessions": ClientChatSessionSummary[];
  "/api/chat/sessions/:sessionId": ClientChatMessage[];
  "/api/chat/search": ClientChatSearchHit[];
  "/api/chat/turns": ClientChatTurn[];
  "/api/chat/reset": ClientChatResetResponse;
  "/api/agent-jobs": ClientAgentJobsResponse;
  "/api/records/search": ClientRecordsSearchRead;
  "/api/health/visit-questions": ClientVisitQuestionsRead;
  "/api/health/evidence-wanted": ClientEvidenceWantedRead;
  "/api/health/data-coverage": DataCoverageRead;
  "/api/health-report.json": ClientHealthReportJson;
}

export type ClientApiCanonicalPath = keyof ClientApiResponses;

export type ClientApiPath = ClientApiCanonicalPath extends `/api${infer Path}` ? Path : never;

type ClientApiResponseForCleanPath<Path extends string> = `/api${Path}` extends keyof ClientApiResponses
  ? ClientApiResponses[`/api${Path}`]
  : Path extends `/auth/devices/revoke-others`
    ? ClientAuthMutation
  : Path extends `/auth/devices/${string}`
    ? ClientAuthMutation
  : Path extends `/auth/passkeys/${string}`
    ? ClientAuthMutation
  : Path extends `/apple-health/connections/${string}`
    ? ClientAppleHealthConnectionRevokeResponse
    : Path extends `/plan/${string}/target`
      ? ClientPlanItem
      : Path extends `/plan/${string}`
        ? ClientPlanDay | ClientDeleteResponse
        : Path extends `/exercises/${string}`
          ? ClientExercise | ClientDeleteResponse
          : Path extends `/exercise-guides/${string}`
            ? ClientExerciseGuide | null
          : Path extends `/exercise/${string}/explanation`
            ? ClientExerciseExplanation
            : Path extends `/exercise/${string}`
              ? ClientExerciseDetail
              : Path extends `/sessions/${string}/finish`
                ? ClientTrainingSession
                : Path extends `/training-symptoms/${string}/resolve`
                  ? ClientTrainingSymptom
                  : Path extends `/training-symptoms/${string}/recur`
                    ? ClientTrainingSymptom
                    : Path extends `/training-symptoms/${string}/tolerance`
                      ? ClientTrainingSymptom
                : Path extends `/sessions/${string}/reopen`
                  ? ClientTrainingSession
                  : Path extends `/sessions/${string}/notes`
                    ? ClientTrainingSession
                    : Path extends `/sessions/${string}/feedback`
                      ? ClientJsonObject | null
                      : Path extends `/sessions/${string}`
                        ? ClientTrainingSession
                        : Path extends `/sets/${string}`
                          ? ClientLoggedSet | ClientDeleteResponse
                          : Path extends `/progress/${string}`
                            ? ClientJsonObject
                            : Path extends `/activities/${string}`
                              ? ClientActivity
                              : Path extends `/mealplans/${string}/accept`
                                ? ClientMealPlan
                                : Path extends `/mealplans/${string}/discard`
                                  ? ClientMealPlan
                                  : Path extends `/meal-plans/${string}/swap`
                                    ? ClientMealSwapResponse | ClientAgentJobEnvelope
                                    : Path extends `/meal-plans/${string}/recipe`
                                      ? ClientMealRecipeResponse | ClientAgentJobEnvelope
                                      : Path extends `/meal-plans/${string}/days`
                                        ? ClientMealPlan
                                        : Path extends `/food-notes/${string}`
                                          ? ClientFoodNote | ClientDeleteResponse
                                          : Path extends `/proposals/${string}/apply`
                                            ? ClientProposalResult
                                            : Path extends `/proposals/${string}/lead`
                                              ? ClientProposalResult
                                              : Path extends `/proposals/${string}/discard`
                                                ? ClientProposal
                                                : Path extends `/program/blocks/${string}`
                                                  ? ClientProgramBlock
                                                  : Path extends `/directives/${string}`
                                                    ? { ok: true; directive: ClientDirective }
                                                    : Path extends `/insights/${string}`
                                                      ? ClientInsight
                                                      : Path extends `/health-docs/${string}/arrival/dismiss`
                                                        ? { ok: true; document_id: number; dismissed_at: string }
                                                        : Path extends `/health-docs/${string}/link-note`
                                                          ? { ok: true; study_doc_id: number; note_doc_id: number; relation: string }
                                                          : Path extends `/health-docs/${string}/reanalyze`
                                                        ? ClientHealthDocument
                                                        : Path extends `/health-docs/imaging/dicom-imports/${string}`
                                                          ? ClientDicomImportJob
                                                          : Path extends `/health-docs/${string}/dicom/manifest`
                                                            ? ClientDicomManifest
                                                            : Path extends `/health-docs/${string}/imaging-files/${string}`
                                                              ? Blob
                                                              : Path extends `/health-docs/${string}/imaging-files`
                                                                ? ClientImagingStudyFile
                                                                : Path extends `/health-docs/${string}/imaging-analyze`
                                                                  ? ClientHealthDocument
                                                                  : Path extends `/health-docs/${string}/imaging-details`
                                                                    ? ClientHealthDocument
                                                                    : Path extends `/health-docs/${string}/imaging-confirm`
                                                                      ? ClientHealthDocument
                                                                      : Path extends `/health-docs/${string}/imaging-recommendations/${string}/status`
                                                                        ? ClientHealthDocument
                                                                        : Path extends `/health-docs/${string}`
                                                                          ? ClientHealthDocument | ClientDeleteResponse
                                                                          : Path extends `/context-events/${string}`
                                                                            ? ClientContextEvent | ClientDeleteResponse
                                                                            : Path extends `/family/${string}`
                                                                              ?
                                                                                  | ClientFamilyMember
                                                                                  | ClientDeleteResponse
                                                                              : Path extends `/memory/${string}/supersede` ? ClientMemorySupersedeResponse
                                                                                : Path extends `/memory/${string}`
                                                                                  ? ClientMemory | ClientDeleteResponse
                                                                                  : Path extends `/supplements/${string}`
                                                                                    ?
                                                                                        | ClientSupplement
                                                                                        | ClientDeleteResponse
                                                                                    : Path extends `/chat/sessions/${string}`
                                                                                      ? ClientChatMessage[]
                                                                                      : Path extends `/chat/turns/${string}/cancel`
                                                                                        ? ClientChatTurnCancelResponse
                                                                                        : Path extends `/chat/turns/${string}`
                                                                                          ? ClientChatTurn | null
                                                                                          : Path extends `/agent-jobs/${string}/cancel`
                                                                                            ? ClientAgentJobResponse
                                                                                            : Path extends `/agent-jobs/${string}`
                                                                                              ? ClientAgentJobResponse
                                                                                              : Path extends `/agents/${string}/verify`
                                                                                                ? ClientAgentVerifyResponse
                                                                                              : Path extends `/agents/${string}/info`
                                                                                                ? ClientAgentProbeResponse
                                                                                                : Path extends `/agents/${string}/models`
                                                                                                  ? ClientAgentModelsResponse
                                                                                                  : Path extends `/agent-clis/${string}/install`
                                                                                                    ? ClientAgentCliUpdateStatus
                                                                                                    : Path extends `/brain/decisions/${string}/revert`
                                                                                                      ? ClientOkResponse & {
                                                                                                          decision?: ClientJsonObject;
                                                                                                          error?: string;
                                                                                                        }
                                                                                                      : unknown;

export type ClientApiResponse<Path extends string> = Path extends `/api${infer Rest}`
  ? ClientApiResponse<Rest>
  : Path extends `${infer Base}?${string}`
    ? ClientApiResponseForCleanPath<Base>
    : ClientApiResponseForCleanPath<Path>;
