// Surface parity — the two protocol surfaces (REST + MCP tool modules) are
// both thin adapters over the same src/repo.ts. The most common drift in this design
// is adding a capability to one surface and forgetting the other.
//
// docs:check already locks BOTH generated indexes (docs/API.md, docs/MCP-TOOLS.md) to
// source, so an asymmetry shows up in a PR diff. This test adds the one ENFORCEABLE,
// low-maintenance invariant on top: every MCP tool must correspond to a REST resource
// (MCP ⊆ REST). The reverse isn't asserted — REST legitimately has more (file streams,
// SSE, export, health, binary art), and pinning that would need a large, brittle
// exceptions list. So we gate the clean direction and just REPORT the rest.
//
// Pure/offline: parses the source files as text (same shapes as scripts/gen-docs.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const MCP_SOURCE_FILES = [
  "src/mcp.ts",
  "src/surfaces/mcp/chat.ts",
  "src/surfaces/mcp/connected-brain.ts",
  "src/surfaces/mcp/daily-driver.ts",
  "src/surfaces/mcp/day-coach.ts",
  "src/surfaces/mcp/garmin.ts",
  "src/surfaces/mcp/health-metrics.ts",
  "src/surfaces/mcp/health-records.ts",
  "src/surfaces/mcp/journey.ts",
  "src/surfaces/mcp/memory-learning.ts",
  "src/surfaces/mcp/nutrition.ts",
  "src/surfaces/mcp/operator.ts",
  "src/surfaces/mcp/person.ts",
  "src/surfaces/mcp/person-context.ts",
  "src/surfaces/mcp/plan-exercises.ts",
  "src/surfaces/mcp/planned-activities.ts",
  "src/surfaces/mcp/program.ts",
  "src/surfaces/mcp/system.ts",
  "src/surfaces/mcp/training-log.ts",
  "src/surfaces/mcp/training-status.ts",
  "src/surfaces/mcp/body-metrics.ts",
  "src/surfaces/mcp/calibration.ts",
];

// Normalize a path segment / noun to a comparable token: drop separators, lowercase,
// and singularize (activities→activity, meal-plans→mealplan, bodies→body).
function norm(s) {
  const t = s.replace(/[-_]/g, "").toLowerCase();
  if (t.endsWith("ies")) return `${t.slice(0, -3)}y`;
  if (t.endsWith("sses")) return t.slice(0, -2); // addresses→address (n/a today, future-proof)
  if (t.endsWith("s") && !t.endsWith("ss")) return t.slice(0, -1);
  return t;
}

// Every non-:param segment of every REST route, normalized — the resource vocabulary.
function addRouteTokens(tokens, src, receiver = "api", prefix = "") {
  const re = new RegExp(`\\b${receiver}\\.(get|post|put|delete|patch)\\(\\s*["'\`]([^"'\`]+)["'\`]`, "g");
  let m;
  while ((m = re.exec(src))) {
    const route = `${prefix}${m[2] === "/" ? "" : m[2]}`;
    for (const seg of route.split("/")) {
      if (seg && !seg.startsWith(":")) tokens.add(norm(seg.replace(/\.ics$/, "")));
    }
  }
}

function restResourceTokens() {
  const tokens = new Set();
  addRouteTokens(tokens, read("src/api.ts"));
  addRouteTokens(tokens, read("src/routes/agent-jobs.ts"), "agentJobsRouter", "/agent-jobs");
  addRouteTokens(tokens, read("src/routes/art.ts"), "artRouter");
  addRouteTokens(tokens, read("src/routes/chat.ts"), "chatRouter", "/chat");
  addRouteTokens(tokens, read("src/routes/connected-brain.ts"), "connectedBrainRouter");
  addRouteTokens(tokens, read("src/routes/day-coach.ts"), "dayCoachRouter");
  addRouteTokens(tokens, read("src/routes/exports.ts"), "exportsRouter");
  addRouteTokens(tokens, read("src/routes/garmin.ts"), "garminRouter");
  addRouteTokens(tokens, read("src/routes/health-docs.ts"), "healthDocsRouter", "/health-docs");
  addRouteTokens(tokens, read("src/routes/health-metrics.ts"), "healthMetricsRouter");
  addRouteTokens(tokens, read("src/routes/journey.ts"), "journeyRouter");
  addRouteTokens(tokens, read("src/routes/memory-learning.ts"), "memoryLearningRouter");
  addRouteTokens(tokens, read("src/routes/nutrition.ts"), "nutritionRouter");
  addRouteTokens(tokens, read("src/routes/operator.ts"), "operatorRouter");
  addRouteTokens(tokens, read("src/routes/person-context.ts"), "personContextRouter");
  addRouteTokens(tokens, read("src/routes/person.ts"), "personRouter");
  addRouteTokens(tokens, read("src/routes/plan-exercises.ts"), "planExercisesRouter");
  addRouteTokens(tokens, read("src/routes/planned-activities.ts"), "plannedActivitiesRouter");
  addRouteTokens(tokens, read("src/routes/program.ts"), "programRouter");
  addRouteTokens(tokens, read("src/routes/system.ts"), "systemRouter");
  addRouteTokens(tokens, read("src/routes/today.ts"), "todayRouter");
  addRouteTokens(tokens, read("src/routes/training-log.ts"), "trainingLogRouter");
  addRouteTokens(tokens, read("src/routes/body-metrics.ts"), "bodyMetricsRouter");
  return tokens;
}

function mcpToolNames() {
  const out = [];
  for (const file of MCP_SOURCE_FILES) {
    const re = /server\.tool\(\s*"([a-z0-9_]+)"/g;
    const src = read(file);
    let m;
    while ((m = re.exec(src))) out.push(m[1]);
  }
  return out;
}

// Leading verbs a tool name carries that aren't part of the resource noun.
const VERBS = new Set([
  "get", "list", "add", "set", "update", "delete", "log", "draft", "reconcile", "consolidate",
  "grow", "reset", "record", "swap", "derive", "generate", "onboard", "suggest", "clear",
  "archive", "supersede", "understand", "upsert", "skip", "finish", "reopen",
]);

// Candidate resource tokens for a tool — generous on purpose (we only want to catch a
// tool whose resource is ENTIRELY ABSENT from REST, not police exact naming): every
// single token, every prefix-join, and the full join — both with and without a leading
// verb stripped — all normalized.
function toolCandidates(tool) {
  const all = tool.split("_");
  const stripped = VERBS.has(all[0]) ? all.slice(1) : all;
  const cands = new Set();
  for (const list of [all, stripped]) {
    if (!list.length) continue;
    cands.add(norm(list.join("")));
    for (const tok of list) cands.add(norm(tok));
    for (let k = 1; k <= list.length; k++) cands.add(norm(list.slice(0, k).join("")));
  }
  return [...cands];
}

// The only MCP noun that legitimately differs from its REST route segment.
const ALIAS = {
  weight: "bodyweight",     // log_weight / list_weight ↔ /bodyweight
  marknextstep: "next-step", // mark_next_step ↔ POST /next-step/done|snooze (verb 'mark' + a {done|snooze} action)
  measurement: "body-metrics", // log_body_measurement / get_body_measurements ↔ /body-metrics
  symptom: "training-symptoms", // report_training_symptom ↔ /training-symptoms
};

test("every MCP tool maps to a REST resource (MCP ⊆ REST — surfaces stay in sync)", () => {
  const routeTokens = restResourceTokens();
  const tools = mcpToolNames();
  assert.ok(tools.length > 100, `expected the full MCP tool set, got ${tools.length}`);
  assert.equal(new Set(tools).size, tools.length, "MCP tool names must be unique across modular registrations");

  const orphans = [];
  for (const tool of tools) {
    const cands = toolCandidates(tool);
    const aliased = cands.some((c) => ALIAS[c] && routeTokens.has(norm(ALIAS[c])));
    const matched = aliased || cands.some((c) => routeTokens.has(c));
    if (!matched) orphans.push(tool);
  }

  assert.deepEqual(
    orphans,
    [],
    `MCP tool(s) with no REST counterpart — wire the REST route, or if the ` +
      `tool's resource is named differently from its route add an ALIAS in test/surfaceParity.test.js:\n  ` +
      orphans.join("\n  "),
  );
});

test("the ALIAS map has no dead entries (every alias target is a real REST resource)", () => {
  const routeTokens = restResourceTokens();
  for (const [from, to] of Object.entries(ALIAS)) {
    assert.ok(routeTokens.has(norm(to)), `ALIAS ${from}→${to}: "${to}" is not a REST resource anymore — prune it`);
  }
});
