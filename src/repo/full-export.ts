// The JSON data export (GET /api/export, Settings "download JSON"): the person's own
// records and durable coaching history, for reading elsewhere. It has no import and it is
// not the restorable backup — the .db snapshot (snapshotDbTo) is. Uploaded binaries are
// never in it.
//
// Every table in the schema is either in EXPORTED_TABLES or in EXCLUDED_TABLES with its
// reason; test/fullExport.test.js reads sqlite_master and fails on a table in neither. A
// new table picks one.
import { db } from "../db.js";
import { listActivities, listGarminActivities, listGarminDailyMetrics, listGarminSources } from "./activities.js";
import { listDailySessionCompositions } from "./adaptive-session.js";
import { listExercises } from "./exercises.js";
import { listContextEvents, listHealthReviews } from "./health.js";
import { hydrateSuggestion } from "./memory.js";
import { listFoodNotes, listMealPlans } from "./nutrition.js";
import { getPlan } from "./plan.js";
import { getProfile, listWeight } from "./profile.js";
import { getRecentSessions } from "./sessions.js";
import { getSettings } from "./settings.js";

interface TableSection {
  /** Output key; the table name unless the section is a narrowed view of it. */
  key: string;
  table: string;
  orderBy: string;
  /** Stored JSON column -> the key it is hydrated under. */
  json?: Record<string, string>;
  columns?: string;
  where?: string;
}

const section = (table: string, orderBy = "id", json?: Record<string, string>): TableSection => ({
  key: table,
  table,
  orderBy,
  json,
});

// The tables read straight off the schema: every row, every column.
const TABLE_SECTIONS: TableSection[] = [
  section("exercise_profile", "exercise_id", { secondary_json: "secondary" }),
  section("exercise_group_corrections"),
  section("exercise_aliases"),
  // The dataset's own text and photos are re-importable; which guide the person's lift is
  // linked to (or was refused) is theirs.
  {
    key: "exercise_guide_links",
    table: "exercise_guides",
    orderBy: "id",
    columns: "id, guide_id, name, exercise_id, match_confidence, match_candidate, source, imported_at",
    where: "exercise_id IS NOT NULL OR match_confidence IN ('manual','detached')",
  },
  section("plan_proposals", "id", { parsed_json: "parsed" }),
  section("daily_session_decisions", "id", { envelope_json: "envelope" }),
  section("daily_session_outcomes", "id", { facts_json: "facts" }),
  section("recovery_cycles", "id", { overlay_json: "overlay" }),
  section("program_blocks"),
  section("training_stances"),
  section("calibration_events", "id", { result_json: "result" }),
  section("training_symptom_events"),
  section("symptom_reports", "id", { extraction_json: "extraction" }),
  section("symptom_report_events", "symptom_report_id, symptom_event_id"),
  section("movement_tolerance_observations"),
  section("completed_races"),
  section("goal_reviews", "id", { facts_json: "facts", review_json: "review" }),
  section("build_levers"),
  section("journey_phases"),
  section("nutrition_targets"),
  section("fueling_feedback"),
  section("supplements", "id", { related_markers: "related_markers" }),
  section("planned_activities"),
  section("checkins"),
  section("body_measurements"),
  section("blood_pressure_readings"),
  section("mobility_checks"),
  section("family_members"),
  section("health_document_links", "study_doc_id, note_doc_id"),
  section("health_document_arrivals", "document_id"),
  section("health_directives"),
  section("marker_aliases", "raw_norm"),
  section("insights"),
  section("surface_dismissals"),
  section("belief_dispositions"),
  section("day_reads", "date", { signals: "signals" }),
  // Archived conversations included: a chat reset never deletes.
  section("chat_messages", "id", { meta: "meta" }),
];

/** table -> where its rows sit in the export. */
export const EXPORTED_TABLES: Record<string, string> = {
  profile: "profile",
  settings: "settings",
  plan_days: "plan",
  plan_items: "plan",
  plan_adaptations: "plan_adaptations",
  exercises: "exercises",
  sessions: "sessions",
  logged_sets: "sessions[].sets",
  session_skips: "sessions[].skips",
  daily_session_compositions: "daily_session_compositions",
  strength_objectives: "strength_objectives",
  activities: "activities",
  memory: "memory",
  suggestions: "suggestions",
  bodyweight_log: "bodyweight",
  meal_plans: "meal_plans",
  food_notes: "food_notes",
  health_documents: "health_documents",
  imaging_study_files: "imaging_study_files",
  dicom_series: "dicom_series",
  dicom_instances: "dicom_instances",
  health_reviews: "health_reviews",
  context_events: "context_events",
  daily_metrics: "daily_metrics",
  brain_decisions: "brain_decisions",
  brain_expectations: "brain_expectations",
  brain_evaluations: "brain_evaluations",
  brain_tool_calls: "brain_tool_calls",
  brain_rollbacks: "brain_rollbacks",
  garmin_sources: "garmin.sources",
  garmin_activities: "garmin.activities",
  garmin_daily_metrics: "garmin.daily_metrics",
  ...Object.fromEntries(TABLE_SECTIONS.map((s) => [s.table, s.key])),
};

/** table -> why it never leaves in the JSON export. */
export const EXCLUDED_TABLES: Record<string, string> = {
  private_runtime_secrets: "secret: runtime cryptographic material",
  auth_devices: "access: browser session hashes",
  auth_pairing_codes: "access: sign-in code hashes",
  auth_passkeys: "access: passkey credentials",
  mcp_clients: "access: AI app key hashes and grants",
  oauth_clients: "access: OAuth client registrations",
  oauth_codes: "access: OAuth authorization codes",
  oauth_tokens: "access: OAuth token hashes",
  apple_health_connections: "access: Shortcut ingest token hashes",
  apple_health_pairings: "access: Shortcut pairing code hashes",
  app_state: "mixed internal key/value store that holds the calendar feed token and access stamps beside caches",
  idempotency_keys: "machinery: request replay records holding whole responses",
  agent_jobs: "machinery: background job queue",
  chat_turns: "machinery: chat turn queue (the conversation is chat_messages)",
  dicom_import_jobs: "machinery: import queue and staging paths",
  scheduler_operations: "machinery: scheduler leases and retries",
  agent_runs: "telemetry: agent attempts",
  agent_availability: "telemetry: provider limit holds",
  diagnostic_events: "telemetry: errors and slow requests",
  ui_view_counts: "telemetry: view opens",
  request_metric_buckets: "telemetry: request latency",
  art_usage: "telemetry: artwork spend",
  ai_cache: "cache: agent results",
  evidence_cache: "cache: researched citations",
  art_assets: "cache: generated artwork",
  art_aliases: "cache: generated artwork",
  art_index: "cache: generated artwork",
  day_picks: "derived: the day's pick, chosen again from the records",
  hr_model_state: "derived: rebuilt from the activities",
  attention_schedule: "derived: re-check cadence rebuilt from the records",
};

function parseExportJson(value: unknown): unknown {
  if (typeof value !== "string" || !value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function exportBrainTable(
  table: "brain_decisions" | "brain_expectations" | "brain_evaluations" | "brain_tool_calls" | "brain_rollbacks"
): any[] {
  let rows: any[] = [];
  try {
    rows = db
      .prepare(`SELECT * FROM ${table} ORDER BY ${table === "brain_rollbacks" ? "decision_id" : "id"}`)
      .all() as any[];
  } catch {
    return [];
  }
  if (table === "brain_decisions") {
    return rows.map((row) => {
      const { context_json, action_json, specialist_json, ...rest } = row;
      return {
        ...rest,
        reversible: !!row.reversible,
        context: parseExportJson(context_json),
        action: parseExportJson(action_json),
        specialist: parseExportJson(specialist_json),
      };
    });
  }
  if (table === "brain_expectations") {
    return rows.map((row) => {
      const { baseline_json, target_json, minimum_data_json, ...rest } = row;
      return {
        ...rest,
        baseline: parseExportJson(baseline_json),
        target: parseExportJson(target_json),
        minimum_data: parseExportJson(minimum_data_json),
      };
    });
  }
  if (table === "brain_evaluations") {
    return rows.map((row) => {
      const { actual_json, evidence_json, confounders_json, ...rest } = row;
      return {
        ...rest,
        actual: parseExportJson(actual_json),
        evidence_keys: parseExportJson(evidence_json) ?? [],
        confounders: parseExportJson(confounders_json) ?? [],
      };
    });
  }
  if (table === "brain_rollbacks") {
    return rows.map((row) => {
      const { payload_json, ...rest } = row;
      return { ...rest, payload: parseExportJson(payload_json) };
    });
  }
  return rows;
}

// Race-scoped plan changes (src/repo/plan-adaptations.ts). Every status is history the
// export keeps — active, restored, cancelled, superseded — like superseded memories.
// `before` / `after` are the stored item snapshots, hydrated the way the brain tables
// hydrate their JSON columns.
function exportPlanAdaptations(): any[] {
  let rows: any[] = [];
  try {
    rows = db.prepare(`SELECT * FROM plan_adaptations ORDER BY id`).all() as any[];
  } catch {
    return [];
  }
  return rows.map((row) => {
    const { before_json, after_json, ...rest } = row;
    return {
      ...rest,
      before: parseExportJson(before_json),
      after: parseExportJson(after_json),
    };
  });
}

function readSection(s: TableSection): any[] {
  const rows = db
    .prepare(`SELECT ${s.columns ?? "*"} FROM ${s.table} ${s.where ? `WHERE ${s.where}` : ""} ORDER BY ${s.orderBy}`)
    .all() as any[];
  const json = Object.entries(s.json ?? {});
  if (!json.length) return rows;
  return rows.map((row) => {
    const out = { ...row };
    for (const [column, name] of json) {
      delete out[column];
      out[name] = parseExportJson(row[column]);
    }
    return out;
  });
}

export function exportAll() {
  const dailyMetrics = (db.prepare(`SELECT * FROM daily_metrics ORDER BY date DESC, id DESC`).all() as any[]).map(
    (row) => {
      let raw: any = null;
      try {
        raw = row.raw_json ? JSON.parse(row.raw_json) : null;
      } catch {
        raw = null;
      }
      const { raw_json, ...rest } = row;
      return { ...rest, raw };
    }
  );
  return {
    version: 2,
    profile: getProfile(),
    settings: getSettings(),
    plan: getPlan(),
    plan_adaptations: exportPlanAdaptations(),
    exercises: listExercises(),
    sessions: getRecentSessions(100000),
    daily_session_compositions: listDailySessionCompositions(),
    // The athlete-selected anchor and its immutable target snapshot are durable
    // coaching state, not a derived card. Keep superseded rows for a lossless
    // history just like memories and brain decisions.
    strength_objectives: db.prepare(`SELECT * FROM strength_objectives ORDER BY id DESC`).all(),
    activities: listActivities(100000),
    // Superseded rows are history we MARK rather than destroy, so they are exported.
    // Both are read straight off the table: the list helpers cap at 500.
    memory: db.prepare(`SELECT * FROM memory ORDER BY id DESC`).all(),
    suggestions: (db.prepare(`SELECT * FROM suggestions ORDER BY id DESC`).all() as any[]).map(hydrateSuggestion),
    bodyweight: listWeight(100000),
    meal_plans: listMealPlans(100000),
    food_notes: listFoodNotes(100000),
    health_documents: (
      db
        .prepare(
          `SELECT id, created_at, kind, doc_date, original_name, mime, parsed_json, summary,
                enrichment_status, source_doc_id
           FROM health_documents ORDER BY COALESCE(doc_date, substr(created_at,1,10)) DESC, id DESC`
        )
        .all() as any[]
    ).map(({ parsed_json, ...row }) => ({ ...row, parsed: parseExportJson(parsed_json) })),
    imaging_study_files: db
      .prepare(
        `SELECT id, health_document_id, sequence, created_at, original_name, mime, size_bytes, sha256, source_kind,
              dicom_study_uid, dicom_series_uid, dicom_sop_uid
         FROM imaging_study_files ORDER BY health_document_id, sequence, id`
      )
      .all(),
    dicom_series: db
      .prepare(
        `SELECT id, health_document_id, study_instance_uid, series_instance_uid, modality, series_number,
                study_date, study_description, description, body_part, laterality, frame_of_reference_uid, instance_count, frame_count,
                preview_support_reason, created_at
           FROM dicom_series ORDER BY health_document_id, COALESCE(series_number,2147483647), id`
      )
      .all(),
    dicom_instances: db
      .prepare(
        `SELECT id, series_id, imaging_study_file_id, sop_class_uid, sop_instance_uid, transfer_syntax_uid,
                instance_number, number_of_frames, rows, columns, samples_per_pixel, photometric_interpretation,
                bits_allocated, bits_stored, high_bit, pixel_representation, planar_configuration,
                rescale_slope, rescale_intercept, window_center, window_width, pixel_spacing, image_position,
                image_orientation, slice_location, frame_of_reference_uid, body_part, laterality,
                burned_in_annotation, source_deidentification_claim, preview_support_reason, sha256, size_bytes,
                created_at
           FROM dicom_instances ORDER BY series_id, COALESCE(instance_number,2147483647), id`
      )
      .all(),
    health_reviews: listHealthReviews(100000),
    context_events: listContextEvents(),
    // Source-agnostic wearable rows (Apple Health / Oura / manual) are first-class
    // exported data, not only a derived recovery view. Raw payloads stay preserved.
    daily_metrics: dailyMetrics,
    // The accountability spine is durable history. Export every row (no
    // UI pagination cap), hydrating bounded JSON columns into the same structured
    // shape consumers receive from the repository.
    brain_decisions: exportBrainTable("brain_decisions"),
    brain_expectations: exportBrainTable("brain_expectations"),
    brain_evaluations: exportBrainTable("brain_evaluations"),
    brain_tool_calls: exportBrainTable("brain_tool_calls"),
    brain_rollbacks: exportBrainTable("brain_rollbacks"),
    garmin: {
      sources: listGarminSources(),
      activities: listGarminActivities(100000),
      // {raw:true} keeps raw_json in the export; listGarminDailyMetrics's ordinary
      // callers do not get it by default.
      daily_metrics: listGarminDailyMetrics(100000, { raw: true }),
    },
    ...Object.fromEntries(TABLE_SECTIONS.map((s) => [s.key, readSection(s)])),
  };
}

export function snapshotDbTo(filePath: string): string {
  db.exec(`VACUUM INTO '${filePath.replace(/'/g, "''")}'`);
  return filePath;
}
