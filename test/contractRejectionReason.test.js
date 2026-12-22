// A refused reply always says which rule it broke and where, and never what it said.
import { test } from "node:test";
import assert from "node:assert/strict";
import "./_seed.js";
import * as contracts from "../dist/agent-contracts.js";
import { readConductorDecision, readConferenceRevision } from "../dist/brain/case-conference-contract.js";
import {
  describeRejection,
  explainContractRejection,
  rejectionHint,
  rejectionSlug,
  resetContractRejection,
  takeContractRejection,
} from "../dist/contractRejection.js";
import { jsonSchemaMismatch, matchesJsonSchema } from "../dist/json-schema.js";

const SECRET = "my ferritin is 27 and the left knee aches";
const why = (predicate, value, schema) => {
  resetContractRejection();
  assert.equal(predicate(value), false);
  return explainContractRejection(takeContractRejection(), schema, value);
};

test("a schema miss carries its rule and path, and matching is the same evaluator", () => {
  const schema = {
    type: "object",
    required: ["days"],
    properties: {
      days: { type: "array", items: { type: "object", properties: { kind: { type: "string", enum: ["a", "b"] } } } },
    },
  };
  assert.deepEqual(jsonSchemaMismatch(schema, {}), { rule: "required", path: "days", want: "present", got: {} });
  const miss = jsonSchemaMismatch(schema, { days: [{ kind: "a" }, { kind: "c" }] });
  assert.equal(miss.path, "days.1.kind");
  assert.equal(miss.rule, "enum");
  assert.equal(matchesJsonSchema(schema, { days: [{ kind: "a" }] }), true);
});

test("every op's check names a rule for an empty and for a foreign reply", () => {
  const checks = Object.entries(contracts).filter(([name, fn]) => /^is[A-Z]/.test(name) && typeof fn === "function");
  assert.ok(checks.length >= 20);
  for (const [name, check] of checks)
    for (const value of [{}, { note: SECRET, summary: "" }, { [SECRET]: SECRET, days: SECRET, changes: [SECRET] }]) {
      resetContractRejection();
      if (check(value, () => false)) continue;
      const reason = explainContractRejection(takeContractRejection(), undefined, value);
      const line = `${rejectionSlug(reason)} ${describeRejection(reason)}`;
      assert.ok(reason.code && (reason.path || reason.got), `${name}: ${line}`);
      assert.doesNotMatch(line, /accept_parsed|ferritin|knee/, name);
    }
});

test("the recorded shape never carries the reply's words, only a plain word in a closed slot", () => {
  const reading = readConductorDecision({ kind: "case_conference", rationale: "", user_explanation: SECRET });
  assert.equal(reading.issue, "decision_words");
  assert.equal(reading.at.path, "rationale");
  const reason = why(contracts.isPlanProposalResult, {
    summary: "ok",
    changes: [{ day_number: 1, exercise: "", reason: SECRET }],
  });
  assert.equal(rejectionSlug(reason), "change_no_lift:changes.0.exercise");
  assert.doesNotMatch(describeRejection(reason), /ferritin/);
  const kind = explainContractRejection(null, contracts.CASE_CONFERENCE_DECISION_SCHEMA, { kind: "conference" });
  assert.match(describeRejection(kind), /^rule=schema_required path=domain/);
  assert.match(rejectionHint(reason), /"changes\.0\.exercise" broke the rule/);
});

test("a conductor's refused change names the entry and the field", () => {
  const at = (change) =>
    readConferenceRevision({
      type: "plan_update",
      summary: "s",
      changes: [{ day_number: 1, exercise: "Row" }, change],
    });
  assert.equal(at({ day_number: 1, exercise: "Row", sets: 40 }).at.path, "revision.changes.1.sets");
  assert.equal(at({ day_number: 1, exercise: "Row", rep_low: 9, rep_high: 5 }).at.path, "revision.changes.1.rep_low");
  assert.equal(at({ exercise: "Row" }).at.path, "revision.changes.1.day_number");
  assert.equal(readConferenceRevision({ type: "plan_change", changes: [{}] }).at.path, "revision.type");
});

test("assistance is a negative load, believed only where the plan is already assisted", () => {
  const revision = (weight) => ({
    type: "plan_update",
    summary: "s",
    changes: [{ day_number: 3, exercise: "Assisted Pull-Up", target_weight: weight }],
  });
  const assistance = (lift) => (lift === "Assisted Pull-Up" ? 30 : null);
  assert.equal(readConferenceRevision(revision(-40), { assistance }).revision.changes[0].target_weight, -40);
  // Real replies wrote an earned step from -30 as a bare 25: help without its sign.
  assert.equal(readConferenceRevision(revision(25), { assistance }).revision.changes[0].target_weight, -25);
  assert.equal(readConferenceRevision(revision(90), { assistance }).issue, "change_assisted_weight");
  // A number a whole kind of lift away from the help in the slot is not a forgotten sign.
  for (const far of [5, 15, 45])
    assert.equal(readConferenceRevision(revision(far), { assistance }).issue, "change_assisted_weight", String(far));
  assert.equal(readConferenceRevision(revision(40), { assistance }).revision.changes[0].target_weight, -40);
  assert.equal(readConferenceRevision(revision(-5), { assistance }).revision.changes[0].target_weight, -5);
  assert.equal(readConferenceRevision(revision(25), { assistance: () => null }).revision.changes[0].target_weight, 25);
  const refused = readConferenceRevision(revision(-40), { assistance: () => null });
  assert.equal(refused.revision, null);
  assert.equal(refused.issue, "change_assisted_weight");
  const week = {
    type: "plan_restructure",
    summary: "s",
    days: [{ day_number: 1, name: "Push", items: [{ exercise: "Bench", target_weight: -40 }] }],
  };
  assert.equal(readConferenceRevision(week, { assistance }).at.path, "revision.days.0.items.0.target_weight");
  assert.equal(readConferenceRevision(revision(-4_000), { assistance }).revision, null);
});
