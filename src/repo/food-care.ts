// WHAT A PERSON'S HEALTH AND WORDS CHANGE ABOUT THEIR FOOD TARGETS — one read, for a date.
//
// Two answers, and every site that sets, clamps, checks or shows a target asks here:
//
//   PROTEIN, first match wins:
//     1. a number their clinician gave (said, or in a visit note they added);
//     2. a number they chose themselves: it stands on write and on read, higher or lower. While
//        kidneys or a rule below hold, only a lower one does;
//     3. dialysis, or kidney disease under 18, with neither: no Cairn number at all, because
//        only the care team can set it (dialysis raises the need);
//     4. kidney function that stayed reduced, or a kidney disease diagnosis: the usual number
//        held at KDIGO's upper bound, never raised by Cairn, and never set to 0.8 on its word;
//     5. the usual number: Cairn's own, the one in force today (protein-target.ts).
//   THE DEFICIT: whether Cairn may set one at all, and why not. An eating disorder goes further:
//     no food numbers, until the person says they are fine with them.
//
// Where facts live: `memory` rows with source "food_care", one plain dated sentence per topic,
// visible in what Cairn remembers and deletable there. Read beside them, never copied: other
// memories, open context events, profile text, and the documents they added. The newest dated
// statement about a topic wins, so anything can be corrected in words (food-care-learn.ts).
//
// Nothing here is a diagnosis or advice: it says what was read, and holds Cairn back.

import { db, sqliteRollbackCount } from "../db.js";
import { resolvedCurrentBodyweight } from "./bodyweight.js";
import {
  type CareStatement,
  type CareTopic,
  careStatements,
  lastCareStatements,
  type ProteinBound,
  type ProteinNumber,
} from "./food-care-words.js";
import { canonicalMarker } from "./marker-canon.js";
import { currentMarkerDataVersion } from "./marker-cache.js";
import { proteinOrigin } from "./protein-origin.js";
import { copyDeep, requestMemo, writeOdometer } from "./request-memo.js";
import { addDaysISO, daysBetweenISO, LB_PER_KG, localDateISO, stampLocalDay } from "./shared.js";
import { registerTrainingSignature } from "./training-cache.js";

/**
 * Every number the rules below rest on. `basis: "caution"` is Cairn's own conservative choice,
 * not something a guideline says.
 */
export const FOOD_CARE_EVIDENCE = {
  /** Adults with CKD at risk of progression: avoid protein above this. */
  kidney_ceiling_g_per_kg: { value: 1.3, basis: "guideline", source: "KDIGO 2024 CKD guideline, protein intake" },
  /**
   * The intake KDIGO suggests maintaining in CKD G3-G5 (grade 2C, weak). Only the bottom of
   * what Cairn accepts in a plan, never a target Cairn sets.
   */
  kidney_lowest_g_per_kg: { value: 0.8, basis: "guideline", source: "KDIGO 2024 CKD guideline, protein intake (2C)" },
  /** Reduced kidney function, mL/min/1.73 m2, and how long it has to last to be chronic. */
  egfr_reduced_below: { value: 60, basis: "guideline", source: "KDIGO 2024 CKD guideline, definition of CKD" },
  egfr_persistent_days: { value: 90, basis: "guideline", source: "KDIGO 2024 CKD guideline, at least 3 months" },
  /** Raised albumin in urine, mg/g: it needs a repeat sample, and no protein number follows from it. */
  acr_raised_from: { value: 30, basis: "guideline", source: "KDIGO 2024 CKD guideline, albuminuria A2" },
  /** Cairn holds its own protein increases while a raised ACR stands. */
  acr_holds_increases: { value: true, basis: "caution", source: "Cairn" },
  /** Dialysis raises the need (1.0-1.2 g/kg/day), so the kidney rule must not run there. */
  dialysis_reverses_it: { value: true, basis: "guideline", source: "KDOQI 2020 nutrition in CKD" },
  /** Children with CKD: protein is not restricted. */
  kidney_rule_from_age: { value: 18, basis: "guideline", source: "KDIGO 2024 CKD guideline, children" },
  adult_from_age: { value: 18, basis: "caution", source: "Cairn" },
  underweight_bmi: { value: 18.5, basis: "guideline", source: "WHO adult BMI classes" },
  /** Turning off every automatic deficit in these cases, however small. */
  no_automatic_deficit: { value: true, basis: "caution", source: "Cairn" },
  /** A pregnancy nobody said ended is not carried past this many weeks. */
  pregnancy_ends_by_weeks: { value: 42, basis: "caution", source: "Cairn" },
} as const;

const E = FOOD_CARE_EVIDENCE;
export const FOOD_CARE_SOURCE = "food_care";

export type DeficitReason =
  | "pregnancy"
  | "breastfeeding"
  | "eating_disorder"
  | "under_18"
  | "underweight"
  | "underweight_goal";

export type ProteinSource = "clinician" | "own" | "care_team_only" | "kidney" | "usual";

export interface ProteinCare {
  source: ProteinSource;
  bound: ProteinBound | null;
  /** The number to show and plan around; null = Cairn gives none. */
  target_g: number | null;
  /** The lowest and highest a written target, a plan or a day may carry; null = not bounded. */
  floor_g: number | null;
  ceiling_g: number | null;
  /** Cairn may not raise the number in force by itself. */
  hold_increases: boolean;
  /** What Cairn would say with no clinician's number and no choice of theirs. */
  usual_g: number | null;
}

export interface DeficitCare {
  off: boolean;
  reasons: DeficitReason[];
  /** No food numbers at all: the numbers themselves may do harm. */
  no_numbers: boolean;
}

export interface FoodCare {
  protein: ProteinCare;
  deficit: DeficitCare;
  /** One reading that is worth repeating, and nothing more. */
  repeat: "egfr" | "acr" | null;
  /** Anything at all differs from an ordinary profile. */
  active: boolean;
}

export interface FoodCareFacts {
  pregnancy: boolean;
  breastfeeding: boolean;
  eating_disorder: boolean;
  food_numbers_fine: boolean;
  ckd: boolean;
  dialysis: boolean;
  clinician_protein: ProteinNumber | null;
  own_protein: ProteinNumber | null;
  /** A number they stated in a target saved before its origin was recorded (protein-origin.ts). */
  stated_target_g?: number | null;
  kidney_labs: "persistent" | "single" | null;
  acr: "raised" | null;
}

// ---- the facts ------------------------------------------------------------------

type FactTopic = Exclude<CareTopic, "allergy" | "age">;
interface Fact {
  topic: FactTopic;
  state: "on" | "off";
  /** "" = undated (profile text), which yields to anything dated. */
  date: string;
  /** On the same date, their own words outrank a note about them, and that a document. */
  rank: number;
  id: number;
  weeks?: number | null;
  protein?: ProteinNumber;
}

const RANK = { said: 3, note: 2, document: 1, undated: 0 } as const;

const amountWords = (p: ProteinNumber): string =>
  `${p.bound === "limit" ? "at most " : p.bound === "minimum" ? "at least " : ""}${p.g_per_kg != null ? `${p.g_per_kg} g/kg` : `${p.g_per_day} g`} a day`;

const PLAIN: Partial<Record<FactTopic, { on: string; off: string }>> = {
  pregnancy: { on: "Pregnant", off: "Not pregnant" },
  breastfeeding: { on: "Breastfeeding", off: "Not breastfeeding" },
  eating_disorder: { on: "Has or had an eating disorder", off: "No eating disorder" },
  food_numbers: { on: "Fine with food numbers", off: "No food numbers" },
  ckd: { on: "Has kidney disease", off: "No kidney disease" },
  dialysis: { on: "On dialysis", off: "Not on dialysis" },
  clinician_protein: { on: "Protein from their care team", off: "No protein number from their care team" },
  own_protein: { on: "Chose their own protein", off: "Back to the usual protein" },
};

/** The one sentence a fact is stored as; `readCareRow` reads exactly these back. */
export function careSentence(s: CareStatement, date: string): string | null {
  const plain = PLAIN[s.topic as FactTopic];
  if (!plain) return null;
  const detail =
    s.state === "on" && s.protein
      ? `: ${amountWords(s.protein)}`
      : s.topic === "pregnancy" && s.state === "on" && s.weeks != null
        ? `, ${s.weeks} weeks`
        : "";
  return `${plain[s.state]}${detail} (said ${date}).`;
}

const ROW =
  /^(.+?)(?:, (\d{1,2}) weeks|: (at most |at least )?(\d+(?:\.\d+)?) g(\/kg)? a day)? \(said (\d{4}-\d{2}-\d{2})\)\.$/;

export function readCareRow(content: string): Omit<Fact, "rank" | "id"> | null {
  const row = ROW.exec(content.trim());
  if (!row) return null;
  const [, sentence, weeks, bound, amount, perKg, date] = row;
  for (const [topic, plain] of Object.entries(PLAIN) as [FactTopic, { on: string; off: string }][]) {
    const state = sentence === plain.on ? "on" : sentence === plain.off ? "off" : null;
    if (!state) continue;
    const numbered = topic === "clinician_protein" || topic === "own_protein";
    if (numbered && state === "on" && !amount) return null;
    return {
      topic,
      state,
      date,
      ...(weeks ? { weeks: Number(weeks) } : {}),
      ...(amount
        ? {
            protein: {
              bound: bound === "at most " ? "limit" : bound === "at least " ? "minimum" : "target",
              g_per_kg: perKg ? Number(amount) : null,
              g_per_day: perKg ? null : Number(amount),
            },
          }
        : {}),
    };
  }
  return null;
}

function factsFrom(
  text: string,
  register: "first_person" | "record",
  at: { date: string; rank: number; id: number }
): Fact[] {
  return (
    lastCareStatements(careStatements(text, register))
      // A number of their own is only ever something they told Cairn, never one read about them.
      .filter((s) => s.topic !== "allergy" && s.topic !== "age" && s.topic !== "own_protein" && !s.soft)
      .map((s) => ({ topic: s.topic as FactTopic, state: s.state, weeks: s.weeks, protein: s.protein, ...at }))
  );
}

// A cheap gate in SQL, so an ordinary record costs one scan and no reading.
const MAY_CARE =
  "pregnan trimester birth miscarr breast nursing weaned anorexi bulimi eating% binge arfid osfed orthorexi ckd kidney nephropathy renal dialysis protein".split(
    " "
  );
// The same gate for a document, in one pass: its text is long, and a dozen LIKEs over it are not cheap.
const DOC_MAY_CARE = new RegExp(
  [...MAY_CARE.filter((word) => word !== "eating%"), "eating", "gfr", "glomerular", "albumin", "acr"].join("|"),
  "i"
);
const mayCare = (column: string) => `(${MAY_CARE.map((word) => `${column} LIKE '%${word}%'`).join(" OR ")})`;

function rows(sql: string, ...args: string[]): any[] {
  try {
    return db.prepare(sql).all(...args) as any[];
  } catch {
    return [];
  }
}

function memoryFacts(date: string): Fact[] {
  const out: Fact[] = [];
  for (const row of rows(
    `SELECT id, content, source, created_at FROM memory
     WHERE superseded_by IS NULL AND COALESCE(source, '') <> 'reaction-model'
       AND (source = '${FOOD_CARE_SOURCE}' OR ${mayCare("content")})`
  )) {
    const id = Number(row.id);
    const content = String(row.content ?? "");
    const said = row.source === FOOD_CARE_SOURCE ? readCareRow(content) : null;
    if (said) out.push({ ...said, rank: RANK.said, id });
    else
      out.push(...factsFrom(content, "record", { date: stampLocalDay(row.created_at) || date, rank: RANK.note, id }));
  }
  return out;
}

function contextFacts(date: string): Fact[] {
  return rows(
    `SELECT id, title, detail, start_date, created_at FROM context_events
     WHERE archived = 0 AND (start_date IS NULL OR start_date <= ?) AND (end_date IS NULL OR end_date >= ?)
       AND (resolved_at IS NULL OR resolved_at > ?) AND (${mayCare("title")} OR ${mayCare("detail")})`,
    date,
    date,
    date
  ).flatMap((row) =>
    factsFrom([row.title, row.detail].filter(Boolean).join(". "), "record", {
      date: String(row.start_date || stampLocalDay(row.created_at) || date).slice(0, 10),
      rank: RANK.note,
      id: Number(row.id),
    })
  );
}

/** Profile text carries no date, so it answers only what does not pass. */
function profileFacts(): Fact[] {
  const row = rows(`SELECT about_me, notes FROM profile WHERE id = 1`)[0];
  const text = [row?.about_me, row?.notes].filter(Boolean).join("\n");
  return factsFrom(text, "first_person", { date: "", rank: RANK.undated, id: 0 }).filter(
    (fact) => fact.topic !== "pregnancy" && fact.topic !== "breastfeeding"
  );
}

// ---- documents: a clinician's record, in a clinician's words -----------------------

const CLINICAL_NOTES = new Set(["visit_note", "after_visit_summary", "clinical_summary"]);
const NOT_ESTABLISHED =
  /\b(?:family|mother|father|sister|brother|parent|maternal|paternal|screen(?:ing|ed)?|risk (?:of|for)|at risk|rule[sd]? out|r\/o|no (?:evidence|history|known|sign|current)|denies|denied|negative|without|not|possible|probable|suspected|query|unlikely|education)\b/i;
const NEVER_WAS = /\b(?:ruled out|refuted|denied|error|negative|absent|family)\b/i;
const CLOSED = /\b(?:resolved|inactive|past|historical|completed)\b/i;
const DOC_KIDNEY =
  /\b(?:ckd|chronic kidney disease|chronic renal (?:disease|failure|insufficiency)|end[- ]stage (?:renal|kidney) disease|esrd|diabetic nephropathy|polycystic kidney disease|iga nephropathy)\b/i;
const DOC_DIALYSIS =
  /\b(?:(?:dependence on|on|receiv(?:es|ing)) (?:renal |hemo|haemo|peritoneal )?dialysis|ha?emodialysis|peritoneal dialysis)\b/i;
// A bare "anorexia" on a problem list is a loss of appetite, so the disorder has to be named.
const DOC_EATING =
  /\b(?:anorexia nervosa|bulimia(?: nervosa)?|binge[- ]eating disorder|eating disorder|arfid|avoidant[ /-]+restrictive food intake disorder)\b/i;
const DOC_PREGNANT =
  /^(?:(?:intrauterine |current |normal |high[- ]risk |supervision of (?:[\w-]+ ){0,4})?pregnan(?:cy|t)(?:,? (?:state|incidental|(?:first|second|third|unspecified) trimester|\d{1,2} weeks(?: gestation)?))*|\d{1,2} weeks(?:'? gestation| pregnant)(?: of pregnancy)?)$/i;

const DOC_PROTEIN_NUMBER =
  /(?<![\d.])(\d{1,3}(?:\.\d{1,2})?)(?:\s*(?:-|–|to)\s*(\d{1,3}(?:\.\d{1,2})?))?\s*(?:gm?|grams?)\s*(?:((?:\/|per)\s*kg)(?:\s*(?:\/|per)\s*(?:day|d)\b)?|(?:\/|per|a)\s*(?:day|d)\b|daily)/gi;
const NOT_AN_ORDER =
  /\b(?:urine|urinary|serum|plasma|total protein|c-reactive|creatine|supplement|powder|shake|(?:per|each) meal|reports?|reported|states?|currently|eating|consum\w+|was|were|had been|previous(?:ly)?|prior|usual(?:ly)?|typical(?:ly)?|estimated|no (?:protein )?(?:restriction|limit)|no need|discontinue\w*|stop)\b/i;
const NEGATED_ORDER = /\b(?:not|avoid|without|unless|if)\b(?! (?:to )?(?:exceed|more than|over|above))/i;
const DOC_LIMIT =
  /\b(?:limit\w*|restrict\w*|no more than|not (?:to )?exceed|avoid (?:more than|over|above)|at most|under|below|less than|max(?:imum)?|up to|low[- ]protein)\b|[≤<]/i;
const DOC_MINIMUM = /\b(?:at least|minimum|no less than)\b|[≥>]/i;

/** The one protein number a clinical note gives; none plain, or two that disagree, is null. */
export function proteinNumberInNote(text: string): ProteinNumber | null {
  const found: ProteinNumber[] = [];
  for (const sentence of String(text ?? "").split(/(?<=[.!?;])\s+|\n+/)) {
    if (!/\bprotein\b/i.test(sentence) || NOT_AN_ORDER.test(sentence) || NEGATED_ORDER.test(sentence)) continue;
    if (NOT_ESTABLISHED.test(sentence.replace(/\bnot (?=(?:to )?exceed)/gi, ""))) continue;
    for (const match of sentence.matchAll(DOC_PROTEIN_NUMBER)) {
      const perKg = match[3] != null;
      const low = Number(match[1]);
      const high = match[2] == null ? null : Number(match[2]);
      const bound: ProteinBound = DOC_LIMIT.test(sentence)
        ? "limit"
        : DOC_MINIMUM.test(sentence)
          ? "minimum"
          : high != null
            ? "limit"
            : "target";
      const n = bound === "minimum" ? low : (high ?? low);
      if (perKg ? n < 0.3 || n > 3.5 : n < 20 || n > 350) continue;
      found.push({ bound, g_per_kg: perKg ? n : null, g_per_day: perKg ? null : Math.round(n) });
    }
  }
  // "0.8 g/kg (76 g a day)" is one number said twice: the one that follows their weight is kept.
  const perKg = found.filter((n) => n.g_per_kg != null);
  const kept = perKg.length ? perKg : found;
  return kept.length && kept.every((n) => n.g_per_kg === kept[0].g_per_kg && n.g_per_day === kept[0].g_per_day)
    ? kept[0]
    : null;
}

interface CareDocument {
  id: number;
  kind: string;
  date: string;
  summary: string;
  parsed: any;
}

function careDocuments(date: string): CareDocument[] {
  return rows(`SELECT id, kind, doc_date, created_at, summary, parsed_json FROM health_documents ORDER BY id`)
    .filter((row) => DOC_MAY_CARE.test(`${row.parsed_json ?? ""}\n${row.summary ?? ""}`))
    .map((row) => {
      let parsed: any = null;
      try {
        parsed = row.parsed_json ? JSON.parse(row.parsed_json) : null;
      } catch {
        parsed = null;
      }
      return {
        id: Number(row.id),
        kind: String(row.kind ?? ""),
        date: String(row.doc_date || stampLocalDay(row.created_at)).slice(0, 10),
        summary: String(row.summary ?? ""),
        parsed,
      };
    })
    .filter((doc) => /^\d{4}-\d{2}-\d{2}$/.test(doc.date) && doc.date <= date);
}

function documentFacts(docs: readonly CareDocument[]): Fact[] {
  const out: Fact[] = [];
  for (const doc of docs) {
    const at = { date: doc.date, rank: RANK.document, id: doc.id };
    const facts: any[] = Array.isArray(doc.parsed?.clinical_facts) ? doc.parsed.clinical_facts : [];
    for (const fact of facts) {
      if (!["condition", "procedure", "other"].includes(fact?.kind)) continue;
      const name = String(fact.name ?? "").trim();
      const status = String(fact.status ?? "");
      if (!name || NOT_ESTABLISHED.test(name) || NEVER_WAS.test(status)) continue;
      // An eating disorder in the past still counts; nothing else does once it is closed.
      if (DOC_EATING.test(name)) out.push({ topic: "eating_disorder", state: "on", ...at });
      if (CLOSED.test(status)) continue;
      if (DOC_DIALYSIS.test(name)) out.push({ topic: "dialysis", state: "on", ...at });
      if (fact.kind !== "condition") continue;
      if (DOC_KIDNEY.test(name)) out.push({ topic: "ckd", state: "on", ...at });
      if (DOC_PREGNANT.test(name)) {
        const weeks = /(\d{1,2}) weeks/i.exec(name)?.[1];
        out.push({ topic: "pregnancy", state: "on", weeks: weeks ? Number(weeks) : null, ...at });
      }
    }
    if (!CLINICAL_NOTES.has(doc.kind)) continue;
    const notes = facts
      .filter((fact) => fact?.kind !== "family_history")
      .map((fact) => [fact?.name, fact?.detail].filter(Boolean).join(": "));
    const protein = proteinNumberInNote([doc.summary, ...notes].join("\n"));
    if (protein) out.push({ topic: "clinician_protein", state: "on", protein, ...at });
  }
  return out;
}

/** A lab value as a number; "<15" and ">60" land just past their bound. */
function labNumber(value: unknown): number | null {
  const m = /^\s*([<>≤≥])?=?\s*(\d+(?:\.\d+)?)/.exec(String(value ?? ""));
  if (!m) return null;
  const n = Number(m[2]);
  return m[1] === "<" ? n - 0.01 : m[1] === ">" || m[1] === "≥" ? n + 0.01 : n;
}

const newestFirst = (readings: Map<string, number>): [string, number][] =>
  [...readings.entries()].sort(([a], [b]) => (a < b ? 1 : -1));

// Read off the documents rather than getMarkerHistory: its numeric series drops a printed
// ">60", which is exactly the reading that ends a run of low ones.
function kidneyLabs(docs: readonly CareDocument[]): Pick<FoodCareFacts, "kidney_labs" | "acr"> {
  // One value a day: a report printing two estimates for one sample is read at its higher one.
  const egfr = new Map<string, number>();
  const acr = new Map<string, number>();
  for (const doc of docs) {
    for (const marker of Array.isArray(doc.parsed?.markers) ? doc.parsed.markers : []) {
      const name = String(marker?.name ?? "");
      const n = labNumber(marker?.value);
      if (n == null) continue;
      if (/gfr|glomerular/i.test(name) && canonicalMarker(name).key.includes("egfr")) {
        if (n <= 250) egfr.set(doc.date, Math.max(n, egfr.get(doc.date) ?? 0));
      } else if (/albumin.{0,20}creat|\bu?acr\b/i.test(name)) {
        const mgPerG = /mmol/i.test(String(marker.unit ?? "")) ? n * 8.84 : n;
        acr.set(doc.date, Math.max(mgPerG, acr.get(doc.date) ?? 0));
      }
    }
  }
  const readings = newestFirst(egfr);
  const recovered = readings.findIndex(([, value]) => value >= E.egfr_reduced_below.value);
  const low = recovered < 0 ? readings : readings.slice(0, recovered);
  const span = low.length ? (daysBetweenISO(low[0][0], low[low.length - 1][0]) ?? 0) : 0;
  const lastAcr = newestFirst(acr)[0];
  return {
    kidney_labs: !low.length ? null : span >= E.egfr_persistent_days.value ? "persistent" : "single",
    acr: lastAcr && lastAcr[1] >= E.acr_raised_from.value ? "raised" : null,
  };
}

// ---- one answer per topic -----------------------------------------------------------

const newer = (a: Fact, b: Fact): boolean =>
  a.date !== b.date ? a.date > b.date : a.rank !== b.rank ? a.rank > b.rank : a.id >= b.id;

function pregnancyStands(fact: Fact, date: string): boolean {
  // Nobody knows before about week four, so an unnumbered one is read as at least that far along.
  const weeksLeft = E.pregnancy_ends_by_weeks.value - Math.max(4, fact.weeks ?? 4);
  const until = addDaysISO(fact.date, Math.max(0, weeksLeft) * 7);
  return !!until && date <= until;
}

interface DocumentRead {
  facts: Fact[];
  labs: Pick<FoodCareFacts, "kidney_labs" | "acr">;
}
let documentCache: { key: string; read: DocumentRead } | null = null;

// Every goal read asks, and documents rarely change: kept while the marker version (moved by
// every document write) and the table's own size both stand still, as getMarkerHistory does.
function documentsRead(date: string): DocumentRead {
  const size = rows(
    `SELECT COUNT(*) AS n, MAX(id) AS id, TOTAL(octet_length(parsed_json)) AS p, TOTAL(octet_length(summary)) AS s FROM health_documents`
  )[0];
  const key = size
    ? [date, currentMarkerDataVersion(), sqliteRollbackCount(), size.n, size.id, size.p, size.s].join("|")
    : null;
  if (key && documentCache?.key === key) return documentCache.read;
  const docs = size?.n ? careDocuments(date) : [];
  const read = { facts: documentFacts(docs), labs: kidneyLabs(docs) };
  documentCache = key ? { key, read } : null;
  return read;
}

/**
 * The number they stated in a target written before origins were recorded, or null. Rows since
 * then carry `protein_origin`, and what they said is a memory row above, deletable there; so an
 * inferred one yields to anything said about it on that day or later.
 */
function statedInTargets(date: string, said: Fact | undefined): number | null {
  const history = rows(
    `SELECT id, effective_date AS date, source, note, protein_g, protein_origin FROM nutrition_targets
      WHERE effective_date <= ? AND protein_g > 0 ORDER BY effective_date, id`,
    date
  );
  if (!history.length || history[history.length - 1].protein_origin != null) return null;
  const read = proteinOrigin(history);
  return read?.origin === "stated" && !(said && said.date >= read.since) ? read.protein_g : null;
}

function readFacts(date: string): FoodCareFacts {
  const docs = documentsRead(date);
  const last = new Map<FactTopic, Fact>();
  for (const fact of [...profileFacts(), ...docs.facts, ...contextFacts(date), ...memoryFacts(date)]) {
    const held = last.get(fact.topic);
    if (fact.date <= date && (!held || newer(fact, held))) last.set(fact.topic, fact);
  }
  const on = (topic: FactTopic): Fact | null => {
    const fact = last.get(topic);
    return fact?.state === "on" ? fact : null;
  };
  const pregnancy = on("pregnancy");
  const disorder = on("eating_disorder");
  const fine = on("food_numbers");
  return {
    pregnancy: !!pregnancy && pregnancyStands(pregnancy, date),
    breastfeeding: !!on("breastfeeding"),
    eating_disorder: !!disorder,
    // Said after the disorder was, not before it.
    food_numbers_fine: !!fine && !!disorder && fine.date >= disorder.date,
    ckd: !!on("ckd"),
    dialysis: !!on("dialysis"),
    clinician_protein: on("clinician_protein")?.protein ?? null,
    own_protein: on("own_protein")?.protein ?? null,
    stated_target_g: statedInTargets(date, last.get("own_protein")),
    ...docs.labs,
  };
}

/** What is on record as of a date. Read once per request while nothing is written. */
export function foodCareFacts(date: string = localDateISO()): FoodCareFacts {
  return requestMemo(`food_care_facts:${date}`, () => readFacts(date), copyDeep);
}

// ---- what the facts do ----------------------------------------------------------------

export interface FoodCareBody {
  age?: number | null;
  height_cm?: number | null;
  weight_lb?: number | null;
  goal_weight_lb?: number | null;
}

const positive = (value: unknown): number | null => {
  const n = Number(value);
  return value != null && value !== "" && Number.isFinite(n) && n > 0 ? n : null;
};

function bmiOf(weightLb: unknown, heightCm: unknown): number | null {
  const weight = positive(weightLb);
  const height = positive(heightCm);
  // Outside this a height is a typo or another unit (protein-reference.ts reads it the same way).
  if (!weight || !height || height < 120 || height > 230) return null;
  return weight / LB_PER_KG / (height / 100) ** 2;
}

const isChild = (body: FoodCareBody): boolean => {
  const age = positive(body.age);
  return age != null && age < E.adult_from_age.value;
};

/** PURE. Whether Cairn may set a deficit for this person at all, and why not. */
export function deficitCare(facts: FoodCareFacts, body: FoodCareBody): DeficitCare {
  const reasons: DeficitReason[] = [];
  if (facts.pregnancy) reasons.push("pregnancy");
  if (facts.breastfeeding) reasons.push("breastfeeding");
  if (facts.eating_disorder) reasons.push("eating_disorder");
  if (isChild(body)) {
    // The adult BMI line says nothing about a child, who is already covered.
    reasons.push("under_18");
  } else {
    const now = bmiOf(body.weight_lb, body.height_cm);
    const goal = bmiOf(body.goal_weight_lb, body.height_cm);
    if (now != null && now < E.underweight_bmi.value) reasons.push("underweight");
    if (goal != null && goal < E.underweight_bmi.value) reasons.push("underweight_goal");
  }
  return { off: reasons.length > 0, reasons, no_numbers: facts.eating_disorder && !facts.food_numbers_fine };
}

/** PURE. The protein in force, from the usual formula number and the person's weight. */
export function proteinCare(facts: FoodCareFacts, body: FoodCareBody, usualG: number): ProteinCare {
  const kg = (positive(body.weight_lb) ?? 0) / LB_PER_KG;
  const grams = (n: ProteinNumber | null): number | null =>
    n?.g_per_day != null ? n.g_per_day : n?.g_per_kg != null && kg > 0 ? Math.round(n.g_per_kg * kg) : null;
  const child = isChild(body);
  const kidneys = facts.ckd || facts.kidney_labs === "persistent";
  // With no weight on file there is nothing to count the kidney bound from either.
  const careTeamOnly = facts.dialysis || (kidneys && (child || !(kg > 0)));
  const kidneyRule = kidneys && !careTeamOnly;
  const usual = usualG > 0 ? usualG : null;
  const ceiling = Math.round(E.kidney_ceiling_g_per_kg.value * kg);
  const lowest = Math.round(E.kidney_lowest_g_per_kg.value * kg);
  // What Cairn would say with no clinician and no choice of theirs; null = nothing.
  const base = careTeamOnly ? null : kidneyRule ? Math.max(lowest, Math.min(usual ?? ceiling, ceiling)) : usual;

  const given = grams(facts.clinician_protein);
  // Their own number stands, higher or lower. Where kidneys, a clinician or a deficit that is
  // off speak too, it counts only when it is lower than what those give.
  const plain = !kidneys && !facts.dialysis && given == null && !deficitCare(facts, body).off;
  const chosen = grams(facts.own_protein) ?? (plain ? (facts.stated_target_g ?? null) : null);
  const own = chosen != null && (plain || base == null || chosen < base) ? chosen : null;

  if (given != null) {
    const bound = facts.clinician_protein?.bound ?? "target";
    if (bound === "limit") {
      const target = Math.min(given, own ?? base ?? given);
      // Under a limit, eating less than it is fine, down to the ordinary adult minimum.
      return {
        source: "clinician",
        bound,
        target_g: target,
        floor_g: Math.min(target, lowest || target),
        ceiling_g: own != null ? Math.min(given, own) : given,
        hold_increases: true,
        usual_g: base,
      };
    }
    const target = bound === "minimum" ? Math.max(given, own ?? base ?? given) : given;
    return {
      source: "clinician",
      bound,
      target_g: target,
      floor_g: given,
      ceiling_g: target,
      hold_increases: true,
      usual_g: base,
    };
  }
  if (own != null)
    return {
      source: "own",
      bound: "target",
      target_g: own,
      floor_g: own,
      ceiling_g: own,
      hold_increases: true,
      usual_g: base,
    };
  if (careTeamOnly)
    return {
      source: "care_team_only",
      bound: null,
      target_g: null,
      floor_g: null,
      ceiling_g: null,
      hold_increases: true,
      usual_g: base,
    };
  if (kidneyRule && base != null)
    return {
      source: "kidney",
      bound: "limit",
      target_g: base,
      floor_g: Math.min(lowest, base),
      ceiling_g: ceiling,
      hold_increases: true,
      usual_g: base,
    };
  return {
    source: "usual",
    bound: null,
    target_g: usualG,
    floor_g: usualG,
    ceiling_g: null,
    hold_increases: facts.acr === "raised",
    usual_g: usualG,
  };
}

/** PURE. A stored or proposed protein number held inside what is in force; null = none given. */
export function heldProtein(protein: ProteinCare, value: number | null | undefined): number | null {
  if (protein.source === "care_team_only") return null;
  const n = positive(value) ?? protein.target_g;
  if (n == null) return null;
  const raised = protein.floor_g != null ? Math.max(n, protein.floor_g) : n;
  return Math.round(protein.ceiling_g != null ? Math.min(raised, protein.ceiling_g) : raised);
}

/**
 * The resolved read for a date: the protein in force and where it comes from, and whether an
 * automatic deficit is off and why. `body` is the person as the caller already holds them.
 */
export const foodCare = (usualG: number, body: FoodCareBody, date: string = localDateISO()): FoodCare =>
  resolveFoodCare(foodCareFacts(date), body, usualG);

/** PURE. The same read over facts already in hand. */
export function resolveFoodCare(facts: FoodCareFacts, body: FoodCareBody, usualG: number): FoodCare {
  const protein = proteinCare(facts, body, usualG);
  const deficit = deficitCare(facts, body);
  const known = facts.ckd || facts.dialysis || facts.kidney_labs === "persistent";
  const repeat = known ? null : facts.kidney_labs === "single" ? "egfr" : facts.acr === "raised" ? "acr" : null;
  return { protein, deficit, repeat, active: protein.source !== "usual" || deficit.off || repeat != null };
}

/** Whether an automatic deficit is off, filling in from the stored person what `body` leaves out. */
export function deficitGuard(body?: FoodCareBody | null, date: string = localDateISO()): DeficitCare {
  const stored = rows(`SELECT age, height_cm, weight_lb, goal_weight_lb FROM profile WHERE id = 1`)[0] ?? {};
  return deficitCare(foodCareFacts(date), {
    age: body?.age ?? stored.age,
    height_cm: body?.height_cm ?? stored.height_cm,
    weight_lb: body?.weight_lb ?? resolvedCurrentBodyweight(stored, date)?.weight_lb,
    goal_weight_lb: body?.goal_weight_lb !== undefined ? body.goal_weight_lb : stored.goal_weight_lb,
  });
}

/** Fail-soft `deficitGuard().off`, for a surface choosing its words. */
export function deficitOff(date: string = localDateISO()): boolean {
  try {
    return deficitGuard(null, date).off;
  } catch {
    return false;
  }
}

// Program state, weekly stats and maintenance are cached on the profile they personalize on,
// and none of those tables shows this.
registerTrainingSignature(() => (deficitOffUnlessWritten() ? "no_deficit" : null));

// Those caches ask on every hit, so between two writes the answer costs one statement.
let lastOff: { key: string; off: boolean } | null = null;
function deficitOffUnlessWritten(): boolean {
  const written = writeOdometer();
  const key = written == null ? null : `${written}|${sqliteRollbackCount()}|${localDateISO()}`;
  if (key && lastOff?.key === key) return lastOff.off;
  const off = deficitOff();
  lastOff = key ? { key, off } : null;
  return off;
}

/** No calorie or protein numbers at all for this person, as of a date. */
export const noFoodNumbers = (date: string = localDateISO()): boolean =>
  deficitCare(foodCareFacts(date), {}).no_numbers;

/**
 * The protein number a person themselves stated in a target they are saving, or null.
 * A target row with source "user" is no proof: often only calories were spoken of and Cairn's
 * own earlier protein was carried along. So the caller says whether THIS number was stated, and
 * one equal to the number already in force reads as carried.
 */
export function statedOwnProtein(input: {
  protein_g?: number | null;
  stated: boolean;
  in_force_g: number | null;
}): number | null {
  const n = positive(input.protein_g);
  if (!input.stated || n == null || n < 20) return null;
  return input.in_force_g != null && Math.round(n) === Math.round(input.in_force_g) ? null : Math.round(n);
}
