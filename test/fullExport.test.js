// The JSON data export (exportAll / GET /api/export): every table in the real schema is
// exported or excluded on purpose, and no credential leaves in it.
import assert from "node:assert/strict";
import test from "node:test";
import { repo } from "./_seed.js";

const { db } = await import("../dist/db.js");
const { EXPORTED_TABLES, EXCLUDED_TABLES } = await import("../dist/repo/full-export.js");

function schemaTables() {
  return db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'`)
    .all()
    .map((row) => row.name);
}

const at = (data, path) =>
  path
    .replace(/\[\]/g, "")
    .split(".")
    .reduce((node, key) => node?.[key], data);

test("every table is either exported or excluded with a reason", () => {
  const tables = schemaTables();
  const unlisted = tables.filter((t) => !(t in EXPORTED_TABLES) && !(t in EXCLUDED_TABLES));
  assert.deepEqual(unlisted, [], "add the table to EXPORTED_TABLES or EXCLUDED_TABLES in src/repo/full-export.ts");
  for (const name of [...Object.keys(EXPORTED_TABLES), ...Object.keys(EXCLUDED_TABLES)]) {
    assert.ok(tables.includes(name), `${name} is listed but is not in the schema`);
  }
  for (const name of Object.keys(EXCLUDED_TABLES)) {
    assert.ok(!(name in EXPORTED_TABLES), `${name} is listed twice`);
    assert.ok(EXCLUDED_TABLES[name].length > 0);
  }
  const data = repo.exportAll();
  for (const [table, path] of Object.entries(EXPORTED_TABLES)) {
    if (path.includes("[]")) continue;
    assert.notEqual(at(data, path), undefined, `${table} has no "${path}" in the export`);
  }
});

const run = (sql, ...values) => db.prepare(sql).run(...values);

// One row per table the export reads straight off the schema.
function insertRows() {
  const day = "2032-03-06";
  run(`INSERT INTO exercises (id, name) VALUES (901, 'Export Lift')`);
  run(`INSERT INTO exercise_profile (exercise_id, secondary_json) VALUES (901, '[{"group":"back","share":0.5}]')`);
  run(`INSERT INTO exercise_group_corrections (exercise_id, into_group, reason) VALUES (901, 'back', 'mark')`);
  run(`INSERT INTO exercise_aliases (alias, canonical) VALUES ('export lift alias', 'Export Lift')`);
  run(`INSERT INTO exercise_guides (guide_id, name, name_key, source, license, match_confidence)
       VALUES ('g-detached', 'Guide', 'guide', 'src', 'lic', 'detached')`);
  run(`INSERT INTO exercise_guides (guide_id, name, name_key, source, license)
       VALUES ('g-dataset-only', 'Other', 'other', 'src', 'lic')`);
  run(`INSERT INTO plan_proposals (instruction, parsed_json) VALUES ('mark', '{"summary":"mark"}')`);
  run(`INSERT INTO sessions (id, date) VALUES (902, ?)`, day);
  run(
    `INSERT INTO daily_session_compositions (id, version, session_id, date, source, items_json, request_fingerprint)
       VALUES (903, 1, 902, ?, 'manual_plan', '[]', 'f')`,
    day
  );
  run(
    `INSERT INTO daily_session_decisions (date, policy_version, input_fingerprint, kind, envelope_json)
       VALUES (?, 'v', 'f', 'train', '{"mark":1}')`,
    day
  );
  run(
    `INSERT INTO daily_session_outcomes (composition_id, session_id, date, status, facts_json)
       VALUES (903, 902, ?, 'done', '{"mark":1}')`,
    day
  );
  run(
    `INSERT INTO recovery_cycles (status, effective_on, recheck_on, exit_on, overlay_json)
       VALUES ('completed', ?, ?, ?, '{"mark":1}')`,
    day,
    day,
    day
  );
  run(`INSERT INTO program_blocks (goal) VALUES ('mark')`);
  run(`INSERT INTO training_stances (since, until) VALUES (?, ?)`, day, day);
  run(`INSERT INTO calibration_events (kind, date, result_json) VALUES ('talk_test', ?, '{"mark":1}')`, day);
  run(
    `INSERT INTO training_symptom_events (id, source_kind, area_text, onset_on, last_reported_on)
       VALUES (904, 'chat', 'knee', ?, ?)`,
    day,
    day
  );
  run(
    `INSERT INTO symptom_reports (id, symptom_event_id, text, source_kind, reported_on, extraction_json)
       VALUES (905, 904, 'my knee aches', 'chat', ?, '{"mark":1}')`,
    day
  );
  run(`INSERT INTO symptom_report_events (symptom_report_id, symptom_event_id) VALUES (905, 904)`);
  run(
    `INSERT INTO movement_tolerance_observations
         (symptom_event_id, movement_key, movement_name, observed_on, outcome, relevant)
       VALUES (904, 'squat', 'Squat', ?, 'pain_free', 1)`,
    day
  );
  run(`INSERT INTO completed_races (goal_date, distance_km) VALUES (?, 21.1)`, day);
  run(
    `INSERT INTO goal_reviews (id, kind, ref_key, title, achieved_on, facts_json, review_json)
       VALUES (906, 'race', 'k', 'Race', ?, '{"mark":1}', '{"mark":2}')`,
    day
  );
  run(
    `INSERT INTO build_levers (key, value, because, source_review_id, adopted_on)
       VALUES ('k', 1, 'mark', 906, ?)`,
    day
  );
  run(`INSERT INTO journey_phases (kind) VALUES ('cut')`);
  run(`INSERT INTO nutrition_targets (effective_date, target_kcal) VALUES (?, 2100)`, day);
  run(`INSERT INTO fueling_feedback (date, energy) VALUES (?, 2)`, day);
  run(`INSERT INTO supplements (name, related_markers) VALUES ('Creatine', '["eGFR"]')`);
  run(`INSERT INTO checkins (date, energy) VALUES (?, 4)`, day);
  run(`INSERT INTO body_measurements (date, waist_in) VALUES (?, 33)`, day);
  run(`INSERT INTO blood_pressure_readings (measured_at, systolic, diastolic) VALUES (?, 118, 74)`, day);
  run(`INSERT INTO mobility_checks (date, check_key, unit) VALUES (?, 'deep_squat', 's')`, day);
  run(`INSERT INTO family_members (name) VALUES ('Sam')`);
  run(`INSERT INTO health_documents (id, kind, file_path) VALUES (907, 'imaging', '/private/upload-907')`);
  run(`INSERT INTO health_documents (id, kind) VALUES (908, 'visit')`);
  run(`INSERT INTO health_document_links (study_doc_id, note_doc_id) VALUES (907, 908)`);
  run(`INSERT INTO health_document_arrivals (document_id) VALUES (907)`);
  run(`INSERT INTO health_directives (directive) VALUES ('mark')`);
  run(`INSERT INTO marker_aliases (raw_norm, canonical_key, canonical_name) VALUES ('a', 'b', 'B')`);
  run(`INSERT INTO insights (text) VALUES ('mark')`);
  run(`INSERT INTO surface_dismissals (surface, item_key, date) VALUES ('insight', 'k', ?)`, day);
  run(`INSERT INTO belief_dispositions (id, source) VALUES ('learned_model:x', 'learned_model')`);
  run(`INSERT INTO day_reads (date, signals) VALUES (?, '{"mark":1}')`, day);
  run(
    `INSERT INTO chat_messages (role, content, meta, archived_at) VALUES ('user', 'archived words', '{"mark":1}', ?)`,
    day
  );
}

const NEW_KEYS = [
  "exercise_profile",
  "exercise_group_corrections",
  "exercise_aliases",
  "exercise_guide_links",
  "plan_proposals",
  "daily_session_decisions",
  "daily_session_outcomes",
  "recovery_cycles",
  "program_blocks",
  "training_stances",
  "calibration_events",
  "training_symptom_events",
  "symptom_reports",
  "symptom_report_events",
  "movement_tolerance_observations",
  "completed_races",
  "goal_reviews",
  "build_levers",
  "journey_phases",
  "nutrition_targets",
  "fueling_feedback",
  "supplements",
  "checkins",
  "body_measurements",
  "blood_pressure_readings",
  "mobility_checks",
  "family_members",
  "health_document_links",
  "health_document_arrivals",
  "health_directives",
  "marker_aliases",
  "insights",
  "surface_dismissals",
  "belief_dispositions",
  "day_reads",
  "chat_messages",
];

test("a row in each newly exported table reaches the export, hydrated", () => {
  insertRows();
  const data = repo.exportAll();
  for (const key of NEW_KEYS) assert.equal(data[key]?.length, 1, key);
  assert.equal(data.version, 2);
  assert.equal(data.exercise_guide_links[0].guide_id, "g-detached");
  assert.equal(data.plan_proposals[0].parsed.summary, "mark");
  assert.equal(data.symptom_reports[0].text, "my knee aches");
  assert.deepEqual(data.symptom_reports[0].extraction, { mark: 1 });
  assert.deepEqual(data.supplements[0].related_markers, ["eGFR"]);
  assert.deepEqual(data.goal_reviews[0].review, { mark: 2 });
  assert.equal(data.chat_messages[0].content, "archived words");
  assert.ok(!("parsed_json" in data.plan_proposals[0]));
  assert.ok(!JSON.stringify(data).includes("/private/upload-907"));
});

test("memory and suggestions are not cut at the list helpers' page cap", () => {
  for (let i = 0; i < 501; i++) {
    run(`INSERT INTO memory (content) VALUES (?)`, `note ${i}`);
    run(`INSERT INTO suggestions (kind, payload_json) VALUES ('day_read', '{}')`);
  }
  const data = repo.exportAll();
  assert.equal(data.memory.length, 501);
  assert.equal(data.suggestions.length, 501);
  assert.deepEqual(data.suggestions[0].payload, {});
});

test("no excluded table and no stored credential reaches the export", () => {
  const now = "2032-03-06 00:00:00";
  repo.getSettings();
  run(`UPDATE settings SET garmin_password = 'SECRET-garmin-pw', garmin_password_encrypted = 'SECRET-garmin-enc',
         garmin_personal_api_key = 'SECRET-garmin-key', gemini_api_key = 'SECRET-gemini-key' WHERE id = 1`);
  run(`INSERT INTO garmin_sources (provider, label, token_json) VALUES ('garmin', 'export', 'SECRET-garmin-token')`);
  run(`INSERT INTO private_runtime_secrets (key, value) VALUES ('k', 'SECRET-runtime')`);
  run(`INSERT INTO app_state (key, value) VALUES ('auth_calendar_feed_token', 'SECRET-feed')`);
  run(
    `INSERT INTO auth_devices (name, created_at, last_seen_at, session_hash) VALUES ('d', ?, ?, 'SECRET-session')`,
    now,
    now
  );
  run(`INSERT INTO auth_pairing_codes (code_hash, created_at, expires_at) VALUES ('SECRET-pair', ?, ?)`, now, now);
  run(
    `INSERT INTO auth_passkeys (credential_id, public_key, name, created_at) VALUES ('SECRET-cred', 'SECRET-pk', 'p', ?)`,
    now
  );
  run(`INSERT INTO mcp_clients (name, token_hash, created_at) VALUES ('m', 'SECRET-mcp', ?)`, now);
  run(`INSERT INTO oauth_clients (id, name, redirect_uris, created_at) VALUES ('SECRET-client', 'c', '[]', ?)`, now);
  run(
    `INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, code_challenge, resource, created_at, expires_at)
       VALUES ('SECRET-code', 'c', 'r', 'SECRET-challenge', 'res', ?, ?)`,
    now,
    now
  );
  run(
    `INSERT INTO oauth_tokens (grant_id, kind, token_hash, resource, created_at, expires_at)
       VALUES (1, 'access', 'SECRET-oauth', 'res', ?, ?)`,
    now,
    now
  );
  run(
    `INSERT INTO apple_health_connections (label, token_hash, created_at, expires_at)
       VALUES ('a', 'SECRET-apple', ?, ?)`,
    now,
    now
  );
  run(
    `INSERT INTO apple_health_pairings (code_hash, label, created_at, expires_at)
       VALUES ('SECRET-apple-pair', 'a', ?, ?)`,
    now,
    now
  );
  run(
    `INSERT INTO idempotency_keys (key, method, path, status, response_json, created_at)
       VALUES ('i', 'POST', '/', 200, '"SECRET-replay"', ?)`,
    now
  );

  const data = repo.exportAll();
  assert.equal(JSON.stringify(data).includes("SECRET-"), false);
  for (const table of Object.keys(EXCLUDED_TABLES)) assert.ok(!(table in data), `${table} is exported`);
});
