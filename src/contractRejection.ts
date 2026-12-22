// Why did an agent's parsed reply fail the op's contract?
//
// `acceptParsed` predicates answer yes/no, which left every `invalid_contract` row in
// agent_runs unexplained. A predicate that knows WHICH check failed calls
// `noteContractRejection(code, { path, got, want })`; the rotation (`runAgentWithFallback`)
// reads it back with `takeContractRejection()` and records it. A predicate that says
// nothing is explained anyway, from the op's schema and else from the reply's shape
// (`explainContractRejection`), so a refusal is never just "refused".
//
// What is recorded is the RULE, the PATH and the SHAPE of what was there, never the words:
// a string is its length, a number its kind, an object its field names. The one literal
// kept is a single plain identifier sitting in a closed vocabulary's slot ("plan_change"),
// because that is the mistake itself. Never model prose, never health data.
//
// Synchronous and process-local: reset before a predicate runs, read straight after, with
// no await in between.
import { type JsonSchema, jsonSchemaMismatch } from "./json-schema.js";

export interface ContractRejection {
  /** Short machine slug of the rule. */
  code: string;
  /** Where in the reply, dotted; null when the rule is about the whole reply. */
  path: string | null;
  got: string | null;
  want: string | null;
}

export interface ContractRejectionDetail {
  path?: string | null;
  /** The offending value itself; only its shape is kept. */
  got?: unknown;
  /** What the slot asks for. Written by the contract, never by the model. */
  want?: string | null;
}

let pending: ContractRejection | null = null;

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;

/** Normalise to a short slug of [a-z0-9_:.-]; anything else becomes "_". */
export function contractReasonCode(code: string): string {
  return (
    String(code ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9_:.-]/g, "_")
      .slice(0, 60) || "unknown"
  );
}

/** What a value IS, with none of what it says. */
export function valueShape(value: unknown, opts: { vocabulary?: boolean } = {}): string {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (Array.isArray(value)) return `array(${value.length})`;
  if (typeof value === "string")
    return opts.vocabulary && IDENTIFIER.test(value)
      ? `"${value}"`
      : value.trim()
        ? `string(${value.length})`
        : "blank string";
  if (typeof value === "number")
    return `${value < 0 ? "negative " : ""}${Number.isInteger(value) ? "integer" : "number"}`;
  if (typeof value === "object") {
    const keys = Object.keys(value).map((key) => (IDENTIFIER.test(key) ? key : "?"));
    return `object{${keys.slice(0, 16).join(",")}${keys.length > 16 ? ",+" : ""}}`;
  }
  return typeof value;
}

function safePath(path: string | null | undefined): string | null {
  const kept = String(path ?? "")
    .split(".")
    .filter(Boolean)
    .map((part) => (/^\d+$/.test(part) || IDENTIFIER.test(part) ? part : "?"))
    .join(".");
  return kept ? kept.slice(0, 100) : null;
}

function rejection(code: string, detail: ContractRejectionDetail, vocabulary = false): ContractRejection {
  return {
    code: contractReasonCode(code),
    path: safePath(detail.path),
    got: "got" in detail ? valueShape(detail.got, { vocabulary }) : null,
    want: detail.want ? String(detail.want).slice(0, 160) : null,
  };
}

export function resetContractRejection(): void {
  pending = null;
}

/** Records the FIRST failing check; later notes in the same predicate run are ignored. */
export function noteContractRejection(code: string, detail: ContractRejectionDetail = {}): void {
  if (pending == null) pending = rejection(code, detail);
}

/** Note the rule and refuse, in one breath: `return text(p.why) || refuseContract("blank", "why", p.why)`. */
export function refuseContract(code: string, path: string, got?: unknown, want?: string): false {
  noteContractRejection(code, { path, got, want });
  return false;
}

export function takeContractRejection(): ContractRejection | null {
  const noted = pending;
  pending = null;
  return noted;
}

/** A reply its own schema refuses, or null when the schema is satisfied (or there is none). */
export function schemaRejection(schema: JsonSchema | undefined, value: unknown): ContractRejection | null {
  const miss = schema ? jsonSchemaMismatch(schema, value, { coerce: true }) : null;
  return miss
    ? rejection(`schema_${miss.rule}`, { path: miss.path, got: miss.got, want: miss.want }, miss.rule === "enum")
    : null;
}

/** Note the schema rule a value breaks, and refuse. */
export function noteSchemaRejection(schema: JsonSchema, value: unknown): false {
  if (pending == null) pending = schemaRejection(schema, value);
  return false;
}

/**
 * The reason a refused reply is recorded under: what the predicate noted, else the schema
 * rule it breaks, else the op's own check with the shape of each field that check saw.
 */
export function explainContractRejection(
  noted: ContractRejection | null,
  schema: JsonSchema | undefined,
  parsed: unknown
): ContractRejection {
  if (noted) return noted;
  const structural = schemaRejection(schema, parsed);
  if (structural) return structural;
  const fields =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? Object.entries(parsed as Record<string, unknown>)
          .slice(0, 12)
          .map(([key, value]) => `${IDENTIFIER.test(key) ? key : "?"}:${valueShape(value).replace(/\{.*\}/, "")}`)
          .join(" ")
      : valueShape(parsed);
  return { code: "op_check_refused", path: null, got: fields || "object{}", want: null };
}

/** The 60-character slug a run row's error carries: the rule, and where. */
export function rejectionSlug(reason: ContractRejection): string {
  const named = !reason.path || reason.code.endsWith(`:${reason.path}`);
  return contractReasonCode(named ? reason.code : `${reason.code}:${reason.path}`);
}

/** One line for the run row and the log: rule, path, shape. */
export function describeRejection(reason: ContractRejection): string {
  return [
    `rule=${reason.code}`,
    reason.path ? `path=${reason.path}` : null,
    reason.got ? `got=${reason.got}` : null,
    reason.want ? `want=${reason.want}` : null,
  ]
    .filter(Boolean)
    .join(" ");
}

/** The same thing said to the model that has to fix it. */
export function rejectionHint(reason: ContractRejection): string | null {
  if (!reason.path || reason.code === "op_check_refused") return null;
  const got = reason.got ? ` You sent: ${reason.got}.` : "";
  return `"${reason.path}" broke the rule "${reason.code}".${reason.want ? ` It must be: ${reason.want}.` : ""}${got}`;
}
