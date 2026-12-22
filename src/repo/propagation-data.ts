import { profileSex } from "./body-fat-estimate.js";
import type { BloodPressureRead } from "./blood-pressure-read.js";
// ============================================================================
// CONNECTED-BRAIN DATA TABLES — the pure, DB-free evidence tables + matchers.
// Marker optimal zones, the marker→directive mapping table, and the clinical
// marker-group taxonomy, plus the pure functions that only read them. NO DB
// access lives here (kept offline-testable); the engine that consumes these
// tables lives in ./propagation.js, which re-exports everything below.
// ============================================================================

// A meaningful, clinical grouping for blood/health markers, so a long panel reads
// as a handful of health stories rather than an alphabet soup. Matching mirrors
// matchOptimalZone: lowercased substring against the marker name, LONGEST-MATCH-WINS
// (so "non-hdl" beats "hdl"; on the rare exact-length tie the earlier-listed group
// wins). The key sets are disjoint enough that a real analyte resolves to one group
// regardless of array order, so the array ORDER is effectively just the sequence the
// panels are DISPLAYED in.
//
// That display sequence is the CONVENTIONAL CLINICAL LAB-REVIEW ORDER a physician
// expects to scan, NOT a longevity-impact ranking: CBC (red line + iron studies,
// then white cells/platelets) → CMP (metabolic/glucose, electrolytes, kidney,
// liver) → lipids → inflammation → endocrine (thyroid, hormones) → vitamins →
// the less-common specialty panels (cardiac, autoimmune, cancer screening, heavy
// metals) → urinalysis → the non-blood functional reads (vitals, fitness/metabolic
// rate, body composition) → the "other" catch-all (empty keys, claims only what
// nothing else does — always LAST). Doctors are bad at finding a value that sits
// where they don't expect it, so both the doctor export (report.ts) and the
// internal Markers catalog render panels in THIS order. The motivational
// impact/priority ranking is a SEPARATE concern — it lives in prioritizeMarkers's
// per-marker sort and healthFocus(), and is unaffected by this group sequence.
interface MarkerGroup { key: string; label: string; keys: string[]; }
const MARKER_GROUPS: MarkerGroup[] = [
  { key: "iron", label: "Iron & Red Blood", keys: ["ferritin", "transferrin", "tibc", "iron", "hemoglobin", "hgb", "hematocrit", "hct", "rbc", "red blood cell", "red cell distribution", "mean corpuscular volume", "mcv", "mch", "rdw", "abo group", "rhesus", "rh factor", "blood type"] },
  { key: "blood", label: "White Cells & Platelets", keys: ["wbc", "white blood", "platelet", "neutrophil", "absolute neut", "lymphocyte", "absolute lymph", "monocyte", "absolute mono", "eosinophil", "absolute eos", "basophil", "absolute baso", "granulocyte", "immature gran", "imm gran"] },
  { key: "metabolic", label: "Metabolic & Glucose", keys: ["hemoglobin a1c", "hb a1c", "hba1c", "a1c", "glucose", "insulin", "homa", "c-peptide", "fructosamine"] },
  { key: "electrolytes", label: "Electrolytes", keys: ["sodium", "potassium", "chloride", "carbon dioxide", "bicarbonate", "anion gap"] },
  { key: "kidney", label: "Kidney", keys: ["albumin, random urine", "albumin random urine", "microalbumin", "urine albumin", "albumin/creatinine", "albumin creatinine", "egfr", "creatinine", "bun", "urea", "uric acid", "cystatin"] },
  { key: "liver", label: "Liver & Pancreas", keys: ["alt", "sgpt", "ast", "sgot", "ggt", "alp", "alkaline phosphatase", "bilirubin", "albumin", "total protein", "globulin", "amylase", "lipase"] },
  { key: "lipids", label: "Lipids & Cardiovascular", keys: ["apob", "apolipoprotein", "apo b", "non-hdl", "non hdl", "ldl", "hdl", "cholesterol", "triglyceride", "lp(a)", "lipoprotein"] },
  { key: "inflammation", label: "Inflammation", keys: ["crp", "c-reactive", "c reactive", "homocysteine", "esr", "sed rate", "fibrinogen"] },
  { key: "thyroid", label: "Thyroid", keys: ["tsh", "free t3", "free t4", "thyroxine", "triiodo", "thyroid", "thyroglobulin", "thyroid peroxidase", "tpo antibod", "thyroid antibod", "thyroxine binding globulin"] },
  { key: "hormones", label: "Hormones", keys: ["testosterone", "estradiol", "estrogen", "cortisol", "dhea", "shbg", "sex hormone binding globulin", "progesterone", "prolactin", "igf", "lh", "fsh", "leptin"] },
  { key: "vitamins", label: "Vitamins & Minerals", keys: ["vitamin d", "25-oh", "25 hydroxy", "25(oh)", "b12", "cobalamin", "folate", "vitamin b", "methylmalonic", "magnesium", "zinc", "calcium", "selenium", "copper", "omega", "arachidonic", "linoleic", "eicosapentaenoic", "docosahexaenoic"] },
  { key: "cardiac", label: "Cardiac", keys: ["troponin", "nt-probnp", "nt probnp", "pro-bnp", "probnp", "bnp", "ecg", "ekg", "electrocardiogram", "heart rhythm", "sinus rhythm", "atrial fibrillation", "afib", "qt interval", "qtc", "qrs", "pr interval", "rhythm"] },
  { key: "autoimmune", label: "Autoimmune & Antibodies", keys: ["antinuclear", "ana screen", "rheumatoid", "anti-ccp", "ccp antibod", "anti-dsdna", "dsdna"] },
  { key: "infectious", label: "Infectious Disease Screening", keys: ["hepatitis", "hiv", "hcv", "hbv", "surface antibody", "surface antigen"] },
  { key: "screening", label: "Cancer Screening", keys: ["prostate specific antigen", "psa", "cea", "alpha-fetoprotein", "ca-125", "ca 125", "ca 19-9", "ca19-9"] },
  { key: "metals", label: "Heavy Metals", keys: ["lead", "mercury", "arsenic", "cadmium", "aluminum", "aluminium"] },
  { key: "urinalysis", label: "Urinalysis", keys: ["urinalysis", "urine", "specific gravity", "leukocyte esterase", "urobilinogen", "epithelial cells", "hyaline cast", "urine cast"] },
  { key: "vitals", label: "Blood Pressure & Vitals", keys: ["systolic", "diastolic", "blood pressure", "resting heart", "resting hr", "heart rate", "pulse", "pain score", "respiratory rate", "respiration", "oxygen saturation", "spo2", "o2 sat", "temperature", "body temp"] },
  { key: "fitness", label: "Fitness & Metabolic Rate", keys: ["vo2max", "vo2 max", "vo₂max", "resting metabolic rate", "predicted rmr", "rmr", "respiratory exchange", "fat oxidation", "carbohydrate oxidation", "fat utilization", "carbohydrate utilization", "fuel utilization", "metabolic age", "fitness age", "biological age", "bio age", "inner age", "hrv", "heart rate variability"] },
  { key: "body", label: "Body Composition", keys: ["body fat", "fat mass", "fat-free mass", "fat free mass", "lean mass", "appendicular", "almi", "ffmi", "android/gynoid", "android gynoid", "gynoid", "bone density", "bone mineral content", "bmd", "t-score", "z-score", "visceral", "body weight", "total mass", "body mass index", "bmi", "height", "weight"] },
  { key: "other", label: "Other Markers", keys: [] },
];
const OTHER_GROUP: MarkerGroup = MARKER_GROUPS[MARKER_GROUPS.length - 1];

// Some "markers" extracted from uploaded documents aren't clinical lab analytes
// at all — an eyeglass prescription (sphere/cylinder/lens type) ingested from an
// eye-exam doc is the canonical example. They carry no optimal zone, generate no
// directive, and only clutter the marker list, so they're dropped at read time
// (non-destructively — the source doc + its parsed_json are left intact). Matched
// like markerGroup: lowercased substring against the marker name.
const NON_CLINICAL_MARKER_KEYS = ["sphere", "cylinder", "lens type", "pupillary distance", "visual acuity"];

// Generic document-FIELD labels an extractor sometimes emits as if they were
// markers — a report's free-text "Result" / "Summary" / "Symptoms Reported"
// line, an ordering-provider row, an interpretation blurb. They're never a named
// lab analyte, carry no zone, and only clutter the catalog (the canonical case:
// an Apple Watch ECG export whose "Result"='Sinus Rhythm', "Summary"='…no AFib',
// "Symptoms Reported"='--' fields each became a "marker" and landed in Other).
// The rhythm itself belongs to the doc's summary, not a trend series — a proper
// future ECG extraction names the analyte (e.g. "ECG Rhythm") and lands in
// Cardiac. Matched as the WHOLE name (trimmed, lowercased) so a real analyte
// that merely CONTAINS one of these words ("Test Result Flag") is unaffected.
const NON_CLINICAL_EXACT_NAMES = new Set([
  "result", "results", "summary", "note", "notes", "comment", "comments",
  "interpretation", "impression", "impressions", "conclusion", "conclusions",
  "recommendation", "recommendations", "finding", "findings",
  "symptoms", "symptoms reported", "reported symptoms", "symptom",
  "indication", "indications", "reason for test", "reason for exam",
  "status", "reported", "provider", "ordering provider", "collected", "specimen",
]);

// Vendor composite "scores" / letter grades (Body Score "C", Wellness Score,
// Readiness Score …). The constitution bans surfacing 0-100 / graded scores, and
// they carry no clinical band. t-score / z-score are REAL body-comp analytes, so
// they're exempted below. Matched as a substring.
const NON_CLINICAL_SCORE_NAMES = [
  "body score", "wellness score", "health score", "overall score", "fitness score",
  "readiness score", "recovery score", "sleep score", "stress score", "vitality score",
  "longevity score", "wellbeing score", "well-being score",
];

export function isNonClinicalMarker(name: string): boolean {
  const n = String(name ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!n) return true;
  if (NON_CLINICAL_EXACT_NAMES.has(n)) return true;
  if (NON_CLINICAL_SCORE_NAMES.some((k) => n.includes(k))) return true;
  return NON_CLINICAL_MARKER_KEYS.some((k) => n.includes(k));
}

// Best group for a marker name — longest-match-wins over substrings (so
// "non-hdl" outranks "hdl", "alkaline phosphatase" outranks "alp"). Falls back
// to the "other" group when nothing matches.
export function markerGroup(name: string): { key: string; label: string } {
  const n = String(name ?? "").toLowerCase();
  // A "<analyte> - Urine" name is a urinalysis dipstick/microscopy component
  // (urine glucose / bilirubin / RBC / WBC), NOT the serum analyte — but the
  // serum key ("glucose", "bilirubin", "red blood cell") is longer than "urine"
  // and would win the substring race. The dash-suffix is the definitive signal:
  // quantitative urine labs read "Random Urine" / "24-Hour Urine" (no dash), so
  // this only claims the dipstick panel. Checked before longest-match-wins.
  if (/[-–]\s*urine\b/.test(n)) return { key: "urinalysis", label: "Urinalysis" };
  let best: MarkerGroup | null = null;
  let bestLen = 0;
  for (const g of MARKER_GROUPS) {
    for (const k of g.keys) {
      if (k && n.includes(k) && k.length > bestLen) { best = g; bestLen = k.length; }
    }
  }
  const g = best ?? OTHER_GROUP;
  return { key: g.key, label: g.label };
}

// A group key's place in the display order (MARKER_GROUPS array order). An unknown
// key sorts with "other", last.
export function markerGroupRank(key: string): number {
  const i = MARKER_GROUPS.findIndex((g) => g.key === key);
  return i < 0 ? MARKER_GROUPS.length - 1 : i;
}

// The ONE lab panel a free-text follow-up names ("Retest lipid panel", "Repeat thyroid
// panel"), or null when it names none or several. Unlike markerGroup — a substring
// match over a marker NAME — this runs over prose, so keys match on word boundaries
// only ("alt" never fires inside "health", "ast" never inside "fasting"). The non-lab
// reads (vitals, fitness, body composition) are left out: their keys are everyday words
// ("weight", "pulse") that would pull an unrelated follow-up into a panel. Longest match
// wins here too: "hemoglobin a1c" claims its span, so the "hemoglobin" inside it never
// votes for iron.
const GROUP_TEXT_EXCLUDED = new Set(["vitals", "fitness", "body", "other"]);
const GROUP_TEXT_ALIASES: Record<string, string[]> = { lipids: ["lipid", "lipids"] };
export function markerGroupInText(text: string): { key: string; label: string } | null {
  const hay = String(text ?? "").toLowerCase();
  if (!hay.trim()) return null;
  const hits: Array<{ group: string; start: number; end: number }> = [];
  for (const g of MARKER_GROUPS) {
    if (GROUP_TEXT_EXCLUDED.has(g.key)) continue;
    for (const k of [...g.keys, ...(GROUP_TEXT_ALIASES[g.key] ?? [])]) {
      if (!k) continue;
      const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // A key ending in a letter may take a digit ("vitamin d3"); one ending in a digit may not.
      const tail = /[a-z]$/.test(k) ? "(?![a-z])" : "(?![a-z0-9])";
      for (const m of hay.matchAll(new RegExp(`(?<![a-z0-9])${escaped}${tail}`, "g"))) {
        hits.push({ group: g.key, start: m.index ?? 0, end: (m.index ?? 0) + k.length });
      }
    }
  }
  const found = new Set(
    hits
      .filter(
        (h) =>
          !hits.some(
            (o) => o !== h && o.end - o.start > h.end - h.start && o.start <= h.start && o.end >= h.end
          )
      )
      .map((h) => h.group)
  );
  if (found.size !== 1) return null;
  const g = MARKER_GROUPS.find((x) => found.has(x.key));
  return g ? { key: g.key, label: g.label } : null;
}

// Canonical-ordered list of {key,label} for the groups actually present in a
// set of enriched markers (each carrying a .group key). Shared by
// getMarkerHistory and prioritizeMarkers so both surface the same taxonomy.
export function presentGroups(markers: { group?: string }[]): { key: string; label: string }[] {
  const present = new Set(markers.map((m) => m.group).filter(Boolean) as string[]);
  return MARKER_GROUPS.filter((g) => present.has(g.key)).map((g) => ({ key: g.key, label: g.label }));
}

// A marker's clinical normal range often hides what matters: a value can sit
// "in range" yet far from where the longevity literature wants it (LDL/ApoB
// "normal" but well above optimal). OPTIMAL_ZONES are evidence-anchored target
// bands (longevity / preventive-cardiology framing — AHA/ACC, Endocrine
// Society, ADA), distinct from the lab's population reference interval. `dir`
// says which way is worse: 'high' = higher is worse (LDL), 'low' = lower is
// worse (vitamin D), 'band' = either side of the band is worse. Everything is
// INFORMATIONAL, not medical advice.
export interface OptimalZone {
  keys: string[];            // normalized marker-name matches (substring, lowercased)
  unit?: string;             // expected unit hint (informational; not enforced)
  optimal: [number, number]; // the optimal band
  dir: "high" | "low" | "band";
  actionable: boolean;       // we have a well-established lever (drives the score + derivation)
  label: string;             // canonical display label / marker key
  // The band's LOW edge is part of what "optimal" means even though only the high side
  // is ranked as the worse way (dir "high"): a reading under it is NOT in optimal and
  // its forecast never says "holding within optimal", but it is never scored as drifting
  // the wrong way either (optimalDistance stays 0 — no lowering lever fires for it).
  // Blood pressure is the case: 55 diastolic under a 60–80 band is "on the low side".
  floor?: boolean;
}

export const OPTIMAL_ZONES: OptimalZone[] = [
  { keys: ["apob", "apolipoprotein b", "apo b"], unit: "mg/dL", optimal: [40, 80], dir: "high", actionable: true, label: "ApoB" },
  { keys: ["ldl"], unit: "mg/dL", optimal: [40, 100], dir: "high", actionable: true, label: "LDL-C" },
  { keys: ["non-hdl", "non hdl"], unit: "mg/dL", optimal: [50, 130], dir: "high", actionable: true, label: "Non-HDL-C" },
  { keys: ["triglyceride"], unit: "mg/dL", optimal: [40, 100], dir: "high", actionable: true, label: "Triglycerides" },
  { keys: ["hdl"], unit: "mg/dL", optimal: [50, 90], dir: "low", actionable: true, label: "HDL-C" },
  { keys: ["total cholesterol"], unit: "mg/dL", optimal: [125, 200], dir: "high", actionable: true, label: "Total cholesterol" },
  // Omega-3 status comes on two DIFFERENT scales that must not share a band. The RBC
  // "Omega-3 Index" (EPA+DHA as % of red-cell membrane fatty acids) is desirable ≥8%.
  { keys: ["omega-3 index", "omega 3 index"], unit: "%", optimal: [8, 12], dir: "low", actionable: true, label: "Omega-3 index" },
  // The serum "OmegaCheck" / "Omega-3 Total" measure (EPA+DHA+DPA as % by WEIGHT of total
  // serum fatty acids) runs on a lower scale: >5.4-5.5 % by wt is the commonly cited
  // desirable / low-risk threshold (OmegaCheck / Cleveland HeartLab risk stratification:
  // <3.8 % high, 3.8-5.4 % moderate, >5.4 % desirable). marker-canon folds the lab's
  // "Omega-3 Total / OmegaCheck" / "OmegaCheck" names onto "Omega-3 Total", so the
  // "omega-3 total" key is what reaches this zone in the pipeline. Evidence for the exact
  // cutpoint is softer than the RBC index, so the mapped recheck is flagged uncertain.
  { keys: ["omega-3 total", "omega 3 total", "omegacheck"], unit: "% by wt", optimal: [5.5, 12], dir: "low", actionable: true, label: "Omega-3 Total" },
  // Linoleic acid (the essential omega-6, % by wt of serum fatty acids). Low LA is
  // UNUSUAL and mostly a low-fat / very lean dietary-intake signal rather than a disease
  // marker — so this is a soft, low-side-only, NON-actionable band (no standalone lever;
  // it exists to let LA participate in the essential-fatty-acid cluster). ~18 % by wt is a
  // rough lower orienting edge; anchor is soft, hence the mapping keeps it informational.
  { keys: ["linoleic acid", "linoleic"], unit: "% by wt", optimal: [18, 35], dir: "low", actionable: false, label: "Linoleic acid" },
  // CBC / iron-study orientation ranges. These are conventional clinical ranges,
  // not lifestyle targets; most are non-actionable so they populate app/report
  // context without generating coaching directives.
  { keys: ["red blood cell count", "rbc count", "rbc"], unit: "M/uL", optimal: [4.35, 5.65], dir: "band", actionable: false, label: "RBC" },
  { keys: ["hemoglobin"], unit: "g/dL", optimal: [13.2, 16.6], dir: "band", actionable: false, label: "Hemoglobin" },
  { keys: ["hematocrit"], unit: "%", optimal: [38.3, 48.6], dir: "band", actionable: false, label: "Hematocrit" },
  { keys: ["mean corpuscular volume", "mcv"], unit: "fL", optimal: [80, 100], dir: "band", actionable: false, label: "MCV" },
  { keys: ["mean corpuscular hemoglobin concentration", "mchc"], unit: "g/dL", optimal: [32, 36], dir: "band", actionable: false, label: "MCHC" },
  { keys: ["mean corpuscular hemoglobin", "mch"], unit: "pg", optimal: [27, 33], dir: "band", actionable: false, label: "MCH" },
  { keys: ["red cell distribution width, standard deviation", "red cell distribution width standard deviation", "rbc distribution width std dev", "rdw-sd", "rdw sd"], unit: "fL", optimal: [39, 46], dir: "band", actionable: false, label: "RDW-SD" },
  { keys: ["red cell distribution width", "rdw-cv", "rdw cv", "rdw"], unit: "%", optimal: [11.5, 14.5], dir: "high", actionable: false, label: "RDW" },
  { keys: ["iron % saturation", "iron saturation", "iron sat", "% saturation", "transferrin saturation"], unit: "%", optimal: [20, 50], dir: "band", actionable: false, label: "Iron saturation" },
  { keys: ["total iron binding capacity", "iron binding capacity", "tibc"], unit: "mcg/dL", optimal: [250, 450], dir: "band", actionable: false, label: "TIBC" },
  { keys: ["serum iron", "iron"], unit: "mcg/dL", optimal: [65, 175], dir: "band", actionable: false, label: "Serum iron" },
  { keys: ["transferrin"], unit: "mg/dL", optimal: [200, 360], dir: "band", actionable: false, label: "Transferrin" },
  { keys: ["white blood cell", "wbc"], unit: "K/uL", optimal: [4, 10], dir: "band", actionable: false, label: "WBC" },
  { keys: ["platelet count", "platelets", "plt"], unit: "K/uL", optimal: [150, 450], dir: "band", actionable: false, label: "Platelets" },
  { keys: ["mean platelet volume", "mpv"], unit: "fL", optimal: [7.5, 12], dir: "band", actionable: false, label: "MPV" },
  { keys: ["absolute neutrophil count", "absolute neutrophil", "neutrophil absolute", "neutrophil count", "anc"], unit: "K/uL", optimal: [1.5, 7.5], dir: "band", actionable: false, label: "Absolute neutrophils" },
  { keys: ["absolute lymphocyte count", "absolute lymphocyte", "lymphocyte absolute", "lymphocyte count"], unit: "K/uL", optimal: [1, 4], dir: "band", actionable: false, label: "Absolute lymphocytes" },
  { keys: ["absolute monocyte count", "absolute monocyte", "monocyte absolute", "monocyte count"], unit: "K/uL", optimal: [0.2, 0.8], dir: "band", actionable: false, label: "Absolute monocytes" },
  { keys: ["absolute eosinophil count", "absolute eosinophil", "eosinophil absolute", "eosinophil count"], unit: "K/uL", optimal: [0, 0.5], dir: "high", actionable: false, label: "Absolute eosinophils" },
  { keys: ["absolute basophil count", "absolute basophil", "basophil absolute", "basophil count"], unit: "K/uL", optimal: [0, 0.2], dir: "high", actionable: false, label: "Absolute basophils" },
  { keys: ["absolute immature granulocyte count", "absolute immature granulocyte", "absolute imm gran", "immature granulocyte absolute", "imm gran absolute"], unit: "K/uL", optimal: [0, 0.1], dir: "high", actionable: false, label: "Absolute immature granulocytes" },
  { keys: ["absolute nrbc count", "absolute nrbc", "nrbc absolute"], unit: "K/uL", optimal: [0, 0], dir: "high", actionable: false, label: "Absolute NRBC" },
  { keys: ["nrbc percentage", "nrbc percent", "nrbc %"], unit: "%", optimal: [0, 0], dir: "high", actionable: false, label: "NRBC percentage" },
  { keys: ["neutrophil percentage", "neutrophil percent", "neutrophils %"], unit: "%", optimal: [40, 70], dir: "band", actionable: false, label: "Neutrophil percentage" },
  { keys: ["lymphocyte percentage", "lymphocyte percent", "lymphocytes %"], unit: "%", optimal: [20, 45], dir: "band", actionable: false, label: "Lymphocyte percentage" },
  { keys: ["monocyte percentage", "monocyte percent", "monocytes %"], unit: "%", optimal: [2, 10], dir: "band", actionable: false, label: "Monocyte percentage" },
  { keys: ["eosinophil percentage", "eosinophil percent", "eosinophils %"], unit: "%", optimal: [0, 6], dir: "high", actionable: false, label: "Eosinophil percentage" },
  { keys: ["basophil percentage", "basophil percent", "basophils %"], unit: "%", optimal: [0, 2], dir: "high", actionable: false, label: "Basophil percentage" },
  { keys: ["immature granulocyte percentage", "immature granulocyte percent", "immature granulocytes %", "imm gran %"], unit: "%", optimal: [0, 1], dir: "high", actionable: false, label: "Immature granulocyte percentage" },
  { keys: ["hs-crp", "hscrp", "c-reactive", "c reactive", "crp"], unit: "mg/L", optimal: [0, 1], dir: "high", actionable: true, label: "hs-CRP" },
  { keys: ["homocysteine"], unit: "umol/L", optimal: [4, 9], dir: "high", actionable: true, label: "Homocysteine" },
  { keys: ["hba1c", "a1c", "hemoglobin a1c"], unit: "%", optimal: [4.5, 5.4], dir: "high", actionable: true, label: "HbA1c" },
  { keys: ["fasting glucose", "glucose"], unit: "mg/dL", optimal: [70, 90], dir: "band", actionable: true, label: "Fasting glucose" },
  { keys: ["fasting insulin", "insulin"], unit: "uIU/mL", optimal: [2, 6], dir: "high", actionable: true, label: "Fasting insulin" },
  { keys: ["ferritin"], unit: "ng/mL", optimal: [50, 150], dir: "band", actionable: true, label: "Ferritin" },
  { keys: ["vitamin d", "25-oh", "25 hydroxy", "25(oh)d", "25-hydroxy"], unit: "ng/mL", optimal: [40, 60], dir: "low", actionable: true, label: "Vitamin D" },
  // eGFR: keyed on the full analyte phrase so the common lab name
  // "Creatinine-Based Estimated Glomerular Filtration Rate" matches HERE (longest key
  // wins) instead of being mis-routed to the serum Creatinine band by its "creatinine" token.
  { keys: ["egfr", "glomerular filtration", "estimated gfr", "gfr"], unit: "mL/min", optimal: [90, 130], dir: "low", actionable: true, label: "eGFR" },
  { keys: ["creatinine"], unit: "mg/dL", optimal: [0.7, 1.1], dir: "band", actionable: false, label: "Creatinine" },
  { keys: ["blood urea nitrogen", "bun", "urea nitrogen"], unit: "mg/dL", optimal: [7, 20], dir: "band", actionable: false, label: "BUN" },
  // Cystatin C — a kidney-function marker independent of muscle mass (so it doesn't
  // over-read in a lean/muscular athlete the way creatinine does). Higher is worse;
  // the high edge is age-banded (cystatin C rises with normal aging like eGFR falls),
  // so a healthy older adult isn't flagged. Zone-only — no lifestyle lever moves it, so
  // it reads informational, not medical advice.
  { keys: ["cystatin c", "cystatin"], unit: "mg/L", optimal: [0.5, 1.0], dir: "high", actionable: false, label: "Cystatin C" },
  { keys: ["alt", "sgpt"], unit: "U/L", optimal: [0, 30], dir: "high", actionable: true, label: "ALT" },
  { keys: ["ast", "sgot"], unit: "U/L", optimal: [0, 30], dir: "high", actionable: true, label: "AST" },
  { keys: ["ggt"], unit: "U/L", optimal: [0, 30], dir: "high", actionable: true, label: "GGT" },
  { keys: ["alkaline phosphatase", "alp"], unit: "U/L", optimal: [40, 120], dir: "band", actionable: false, label: "Alkaline phosphatase" },
  { keys: ["bilirubin total", "total bilirubin", "bilirubin"], unit: "mg/dL", optimal: [0.2, 1.2], dir: "band", actionable: false, label: "Total bilirubin" },
  { keys: ["albumin"], unit: "g/dL", optimal: [4, 5], dir: "band", actionable: false, label: "Albumin" },
  { keys: ["total protein"], unit: "g/dL", optimal: [6.3, 7.9], dir: "band", actionable: false, label: "Total protein" },
  { keys: ["globulin"], unit: "g/dL", optimal: [2, 3.5], dir: "band", actionable: false, label: "Globulin" },
  { keys: ["sodium"], unit: "mmol/L", optimal: [135, 145], dir: "band", actionable: false, label: "Sodium" },
  { keys: ["potassium"], unit: "mmol/L", optimal: [3.5, 5], dir: "band", actionable: false, label: "Potassium" },
  { keys: ["chloride"], unit: "mmol/L", optimal: [98, 107], dir: "band", actionable: false, label: "Chloride" },
  { keys: ["carbon dioxide", "bicarbonate", "co2"], unit: "mmol/L", optimal: [22, 29], dir: "band", actionable: false, label: "CO2" },
  { keys: ["anion gap"], unit: "mmol/L", optimal: [6, 12], dir: "band", actionable: false, label: "Anion gap" },
  { keys: ["tsh"], unit: "uIU/mL", optimal: [0.5, 2.5], dir: "band", actionable: false, label: "TSH" },
  { keys: ["free t3", "free triiodothyronine", "ft3"], unit: "pg/mL", optimal: [3.0, 4.2], dir: "band", actionable: false, label: "Free T3" },
  { keys: ["free t4", "free thyroxine", "ft4"], unit: "ng/dL", optimal: [1.0, 1.5], dir: "band", actionable: false, label: "Free T4" },
  { keys: ["vitamin b12", "b12", "cobalamin"], unit: "pg/mL", optimal: [400, 900], dir: "low", actionable: true, label: "Vitamin B12" },
  { keys: ["folate", "folic acid"], unit: "ng/mL", optimal: [5, 20], dir: "low", actionable: true, label: "Folate" },
  // SERUM magnesium only. RBC magnesium runs on a different, higher scale (roughly
  // double), so a deficient RBC value would read as optimal against this band — the
  // specimen guard below keeps it off (its lab flag still speaks).
  { keys: ["magnesium"], unit: "mg/dL", optimal: [2.0, 2.6], dir: "low", actionable: true, label: "Magnesium" },
  // Serum total calcium — a tightly homeostatically-regulated value, so the "optimal"
  // band is the healthy mid-reference, either side worse. It is albumin-bound, so an
  // abnormal total calcium is often an albumin artifact — the mapped watch directive
  // carries the albumin-correction interpretation. The matchOptimalZone guard keeps a
  // DIFFERENT calcium measure (ionized calcium, a coronary-artery-calcium/Agatston
  // SCORE, urine calcium) off this serum band. Zone + interpretive note only.
  { keys: ["calcium"], unit: "mg/dL", optimal: [8.6, 10.2], dir: "band", actionable: false, label: "Calcium" },
  { keys: ["total testosterone", "testosterone, total", "testosterone"], unit: "ng/dL", optimal: [500, 900], dir: "low", actionable: true, label: "Testosterone" },
  { keys: ["estradiol", "e2"], unit: "pg/mL", optimal: [10, 40], dir: "band", actionable: false, label: "Estradiol" },
  // Morning cortisol — an 8am serum draw. Cortisol has a strong diurnal fall, so the
  // matchOptimalZone guard keeps a PM / evening / midnight / salivary / 24h-urine
  // cortisol OFF this morning band (it was never measured against it). Either side of
  // the band is worth clinical context; zone-only (no lifestyle lever), informational.
  { keys: ["cortisol"], unit: "ug/dL", optimal: [6, 18], dir: "band", actionable: false, label: "Morning cortisol" },
  // DHEA-sulfate — an adrenal androgen that declines steeply with age and runs lower
  // in women, so the band is BOTH sex- and age-personalized (see dheasBand); the base
  // here is a generic-male mid-life default for callers that pass no profile. Either
  // side matters (low = adrenal decline, high = adrenal excess / PCOS). Keyed on the
  // SULFATE form only (not bare "DHEA", a different, less stable analyte). Zone-only.
  { keys: ["dhea-s", "dheas", "dhea sulfate", "dhea-sulfate", "dehydroepiandrosterone sulfate"], unit: "ug/dL", optimal: [95, 530], dir: "band", actionable: false, label: "DHEA-S" },
  { keys: ["lp(a)", "lipoprotein(a)", "lipoprotein (a)"], unit: "nmol/L", optimal: [0, 75], dir: "high", actionable: false, label: "Lp(a)" },
  { keys: ["uric acid"], unit: "mg/dL", optimal: [3, 6], dir: "high", actionable: true, label: "Uric acid" },
  // Body composition — a broad population "elevated body fat" band (NOT sex-specific; the
  // Standing tab carries the precise sex/age percentile read). Keyed to the TOTAL body-fat
  // marker only, so the regional DEXA rows ("Body Fat - Trunk") don't each fire a directive.
  { keys: ["body fat %", "body fat percent", "percent body fat", "total body fat"], unit: "%", optimal: [10, 25], dir: "high", actionable: true, label: "Body fat" },
  { keys: ["mercury"], unit: "ug/L", optimal: [0, 10], dir: "high", actionable: true, label: "Mercury" },
  { keys: ["rheumatoid factor"], unit: "IU/mL", optimal: [0, 14], dir: "high", actionable: false, label: "Rheumatoid factor" },
  // PSA (total prostate-specific antigen) — the optimal upper edge is AGE-banded
  // (Oesterling age-specific reference limits), since PSA rises with normal prostate
  // growth; the base is the classic 4.0 ng/mL cutoff for callers with no age. Free-PSA
  // and %-free-PSA are DIFFERENT measures and are kept off this band by
  // zoneNameTrustworthy. Male-oriented; zone-only (no lifestyle lever), informational.
  { keys: ["psa", "prostate specific antigen", "prostate-specific antigen"], unit: "ng/mL", optimal: [0, 4.0], dir: "high", actionable: false, label: "PSA" },
  { keys: ["systolic", "blood pressure", "bp systolic"], unit: "mmHg", optimal: [105, 120], dir: "high", actionable: true, label: "Systolic BP", floor: true },
  // "diastolic blood pressure" is listed explicitly so longest-match-wins beats the
  // Systolic zone's generic "blood pressure" key (14 chars) — otherwise a marker named
  // "Diastolic Blood Pressure" mis-routes to the Systolic band [105,120]. The bare
  // "diastolic" key still catches "Diastolic BP" / "Diastolic".
  { keys: ["diastolic blood pressure", "diastolic", "bp diastolic"], unit: "mmHg", optimal: [60, 80], dir: "high", actionable: true, label: "Diastolic BP", floor: true },
  // Endurance / cardiorespiratory fitness markers (v35). These come from wearables
  // (injected into prioritizeMarkers from the recovery summary) but also match a lab
  // VO2max test. Optimal-ZONE framing only — higher VO2max is better, lower resting
  // HR is better, higher HRV is better — NEVER a 0-100 score. The bands are broad,
  // population-level orienting ranges (an athletic adult), not a personal verdict.
  { keys: ["vo2max", "vo2 max", "vo₂max"], unit: "mL/kg/min", optimal: [42, 60], dir: "low", actionable: true, label: "VO2max" },
  { keys: ["resting heart rate", "resting hr", "rhr"], unit: "bpm", optimal: [40, 60], dir: "high", actionable: true, label: "Resting HR" },
  { keys: ["hrv", "heart rate variability", "rmssd"], unit: "ms", optimal: [50, 120], dir: "low", actionable: true, label: "HRV" },
];

// A random / post-prandial / non-fasting glucose must NOT be held to the FASTING
// glucose optimal band (70–90 mg/dL) — that band only applies to a fasting draw,
// so a perfectly normal post-meal 130 would read "out of optimal" against a
// target it was never measured against (and on a doctor-facing report that's a
// visible error). This mirrors report.ts's `optimalTrustworthy` name-based
// suppression. Deliberately narrow: only the "glucose" key (the bare Fasting
// glucose zone) is suppressed, and ONLY for an explicitly non-fasting context —
// HbA1c and fasting glucose are untouched (eAG has its own guard below).
// Word-bounded so "pp" never matches inside another word (e.g. "supplement").
const NON_FASTING_GLUCOSE = /\b(random|non[-\s]?fasting|post[-\s]?prandial|pp|2\s?-?\s?hr|2\s?-?\s?hour)\b/;
function suppressFastingGlucoseZone(name: string, z: OptimalZone | null): boolean {
  if (!z || z.label !== "Fasting glucose") return false;
  const n = String(name ?? "").toLowerCase();
  if (!n.includes("glucose")) return false;          // only the bare-glucose match
  if (n.includes("fasting") && !n.includes("non")) return false; // genuinely fasting
  return NON_FASTING_GLUCOSE.test(n);
}

// Estimated Average Glucose is COMPUTED from HbA1c (a months-long average), not a
// fasting draw, and runs well above a fasting value at the same health — held to the
// fasting band it read off-optimal beside an in-optimal fasting glucose, and the two
// contradicted each other in one prompt. HbA1c already carries this story, so eAG
// gets no zone of its own.
const ESTIMATED_AVERAGE_GLUCOSE = /\bestimated average glucose\b|\beag\b/;
function suppressEstimatedAverageGlucoseZone(name: string, z: OptimalZone | null): boolean {
  if (!z || z.label !== "Fasting glucose") return false;
  return ESTIMATED_AVERAGE_GLUCOSE.test(String(name ?? "").toLowerCase());
}

// VLDL is not LDL: the "ldl" key is a substring of "vldl", so VLDL cholesterol was
// held to the LDL-C band and, filed under the same signal, reset the LDL retest to
// "clean now". VLDL has no band of its own here (triglycerides carry that story).
function suppressVldlZone(name: string, z: OptimalZone | null): boolean {
  if (!z || z.label !== "LDL-C") return false;
  return /\bvldl\b/.test(String(name ?? "").toLowerCase());
}

// RBC magnesium is a red-cell measure on its own scale; the serum band is wrong for it.
function suppressRbcMagnesiumZone(name: string, z: OptimalZone | null): boolean {
  if (!z || z.label !== "Magnesium") return false;
  return /\brbc\b|red (blood )?cell/.test(String(name ?? "").toLowerCase());
}

// The serum total-calcium band must not be claimed by a DIFFERENT "calcium" measure:
// ionized calcium (different band/units), a coronary-artery-calcium / Agatston SCORE
// (a CT risk number, not a blood level), or a urine calcium. Same specimen-guard shape
// as the fasting-glucose suppression, so the doctor report never shows a spurious
// "low/high calcium" against the wrong analyte.
const NON_SERUM_CALCIUM = /\b(ionized|ionised|score|agatston|coronary|cac|urine|urinary)\b/;
function suppressCalciumZone(name: string, z: OptimalZone | null): boolean {
  if (!z || z.label !== "Calcium") return false;
  return NON_SERUM_CALCIUM.test(String(name ?? "").toLowerCase());
}

// The morning-cortisol band applies only to an AM serum draw. Cortisol falls sharply
// across the day, so a PM / evening / midnight / bedtime / salivary / urinary(-free)
// cortisol must not be judged against the morning band. Same guard shape as glucose.
const NON_MORNING_CORTISOL = /\b(pm|evening|afternoon|night|midnight|bedtime|salivary|saliva|urine|urinary)\b/;
function suppressNonMorningCortisolZone(name: string, z: OptimalZone | null): boolean {
  if (!z || z.label !== "Morning cortisol") return false;
  return NON_MORNING_CORTISOL.test(String(name ?? "").toLowerCase());
}

// Specimen/analyte-type guard — mirrors report.ts's `optimalTrustworthy`, but ported
// into the brain's chokepoint so a serum concentration band is NEVER claimed by a name
// that isn't that serum analyte. Without it, naive substring matching emits clinically
// BACKWARDS directives on real data: "Total Cholesterol / HDL Ratio" (5.2) matches the
// HDL-C band → "raise your low HDL" (a high ratio is high risk, not low HDL); "Albumin,
// Random Urine without Creatinine" (0.2) matches the serum Creatinine band → a spurious
// "low creatinine"; "Testosterone, Free" matches the total-T band → a false "low
// testosterone". Suppresses ratios, qualitative patterns, urine specimens, free-T, and
// advanced lipoprotein subfractions (particle count/size — different units than the band).
function zoneNameTrustworthy(name: string): boolean {
  const n = String(name ?? "").toLowerCase();
  // "Omega-3 Total / OmegaCheck" is a DUAL-NAME for one serum %-by-wt analyte, not a
  // ratio — the composite-slash guard below would wrongly reject it (that was the live
  // "isn't one of the levers Cairn maps" bug). Genuine fatty-acid RATIOS ("AA/EPA Ratio",
  // "Omega-6/3 Ratio") still carry the word "ratio" and are rejected by the guard above.
  const isOmegaCheckSerum = n.includes("omegacheck") || /omega-?\s?3 total/.test(n);
  if (/\bratio\b|\bpattern\b|\burine\b/.test(n)) return false;
  if (n.includes("/") && !isOmegaCheckSerum) return false;            // composite "x / y" names
  if (n.includes("free") && (n.includes("testosterone") || n.includes("psa"))) return false; // free-T / free-PSA are distinct measures, no total-band
  if (/\b(sex hormone binding globulin|shbg|thyroxine binding globulin)\b/.test(n)) return false; // binding globulins are not serum globulin
  if (/\b(ldl|hdl)\b/.test(n) && /\b(particle|small|medium|large|peak|number|size)\b/.test(n)) return false;
  // Sub-analytes whose name CONTAINS a band's key but measure something else. Their US
  // prints were already a unit mismatch; an SI print (g/L, µmol/L) now converts through
  // the parent's table row, so without this a fraction is judged against the whole.
  if (/pre-?\s?albumin/.test(n)) return false; // prealbumin (transthyretin) is not albumin
  if (n.includes("bilirubin") && /\b(direct|indirect|conjugated|unconjugated)\b/.test(n)) return false; // fractions, not total
  if (n.includes("globulin") && (/\b(alpha|beta|gamma)\b|[αβγ]/.test(n) || /immunoglobulin|thyroglobulin/.test(n))) return false; // electrophoresis fractions, Ig, Tg
  if (/mean cell ha?emoglobin/.test(n)) return false; // MCH/MCHC by another name — never the hemoglobin band
  return true;
}

// The unpersonalized zone a marker name matches. A pure function of the lowercased name
// over the constant tables above, so it is remembered per name (a health read matches
// the same few hundred names thousands of times); personalization stays per call.
const ZONE_FOR_NAME_LIMIT = 4000;
const zoneForName = new Map<string, OptimalZone | null>();

// `profile` (optional) personalizes the sex/age-dependent bands (testosterone,
// estradiol, ferritin, body fat, eGFR). Omitted → the male/generic default, so every
// existing caller is byte-for-byte unchanged; the connected-brain paths thread the
// athlete's profile through so a woman/older adult isn't held to a male band.
export function matchOptimalZone(name: string, profile?: ZoneProfile | null): OptimalZone | null {
  const n = String(name ?? "").toLowerCase();
  let best = zoneForName.get(n);
  if (best === undefined) {
    best = unpersonalizedZone(n);
    if (zoneForName.size >= ZONE_FOR_NAME_LIMIT) zoneForName.clear();
    zoneForName.set(n, best);
  }
  if (!best) return null;
  return personalizeZone(best, profile);
}

// The analyte a name measures, for UNIT handling only (src/repo/lab-units.ts): the same
// longest-key match behind the same analyte-identity guard (a ratio, a urine specimen,
// free-T is a different measure), but WITHOUT the draw-context guards below. A random
// glucose is not held to the fasting band, yet it is still glucose — a mmol/L reading of
// it converts exactly as a fasting one does, so its series stays in one unit.
export function unitAnalyteZone(name: string): OptimalZone | null {
  const n = String(name ?? "").toLowerCase();
  if (!zoneNameTrustworthy(n)) return null;
  return longestKeyZone(n);
}

function longestKeyZone(n: string): OptimalZone | null {
  // Prefer the most specific (longest key) match so "non-hdl" doesn't read as "hdl".
  let best: OptimalZone | null = null;
  let bestLen = 0;
  for (const z of OPTIMAL_ZONES) {
    for (const k of z.keys) {
      if (n.includes(k) && k.length > bestLen) { best = z; bestLen = k.length; }
    }
  }
  return best;
}

function unpersonalizedZone(n: string): OptimalZone | null {
  // A ratio / urine / pattern / free-T / lipoprotein-subfraction name must not be held
  // to a serum concentration band it was never measured against (the clinically-wrong
  // directive guard). Checked first so nothing downstream sees a mis-routed zone.
  if (!zoneNameTrustworthy(n)) return null;
  const best = longestKeyZone(n);
  // A non-fasting glucose substring-matched the FASTING band — don't hold it to a
  // fasting target it shouldn't be judged against (protects the physician report).
  if (suppressFastingGlucoseZone(n, best)) return null;
  if (suppressEstimatedAverageGlucoseZone(n, best)) return null;
  if (suppressVldlZone(n, best)) return null;
  if (suppressRbcMagnesiumZone(n, best)) return null;
  // Likewise a non-serum "calcium" (ionized / CT calcium score / urine) or a
  // non-morning cortisol must not be held to their serum morning-draw bands.
  if (suppressCalciumZone(n, best)) return null;
  if (suppressNonMorningCortisolZone(n, best)) return null;
  return best;
}

// Distance from the optimal band, normalized 0..1 by the band's own width
// (capped). 0 = inside optimal; grows as the value drifts the "worse" way.
export function optimalDistance(value: number, z: OptimalZone): number {
  const [lo, hi] = z.optimal;
  const width = Math.max(hi - lo, 1);
  let over = 0;
  if (z.dir === "high") over = value - hi;             // only the high side is "worse"
  else if (z.dir === "low") over = lo - value;         // only the low side is "worse"
  else over = Math.max(lo - value, value - hi);        // either side
  if (over <= 0) return 0;
  return Math.min(over / width, 3) / 3;                 // 0..1 (clamped at 3 band-widths out)
}

// Below a zone's meaningful low edge (OptimalZone.floor) — "on the low side", which is
// neither in optimal nor a drift the worse way.
export function belowOptimalFloor(value: number, z: OptimalZone): boolean {
  return !!z.floor && Number.isFinite(value) && value < z.optimal[0];
}

// THE in-optimal test: no distance the worse way, and not under a meaningful floor.
// `optimalDistance(...) === 0` alone read a 55 diastolic as in optimal against 60–80.
export function withinOptimal(value: number, z: OptimalZone): boolean {
  return optimalDistance(value, z) === 0 && !belowOptimalFloor(value, z);
}

// A single mapping from a flagged/sub-optimal marker to the domains it touches.
// `when(value, flag)` decides whether this marker currently warrants directives;
// `derive` returns the per-domain rows. citation is filled where the lever is a
// well-established guideline; left null (with uncertain:true) where the mapping
// is real but not settled, so the user/coach sees it flagged research-recommended.
// The semantic INTENT of a directive — its identity axis alongside (marker, domain).
// `recheck` = a retest/confirm/re-measure instruction; `lever` = an actionable
// lifestyle change; `notice` = a soft "worth mentioning" long-tail note. Two
// directives for the SAME marker+domain but different intent are genuinely distinct
// concerns (a "retest lipids" and a "cut saturated fat" both key off LDL-C+watch/
// nutrition but should never collapse into or suppress each other), which is why
// intent is part of directive identity.
export type DirectiveIntent = "recheck" | "lever" | "notice";
export interface MappingDirective { key?: string; domain: "nutrition" | "training" | "watch"; directive: string; rationale: string; citation?: string | null; uncertain?: boolean; intent?: DirectiveIntent; }
// A companion-marker reading a mapping can reason WITH (the engine resolves these from
// the marker history and threads them into MarkerContext — this file stays DB-free).
// `flag` is the LAB's own low/high flag (null = the lab read it normal / in-range).
export interface CompanionReading { value: number | null; flag: string | null; date: string | null; }
// MarkerContext carries the marker's own reading PLUS an optional cross-marker view so a
// derive can be CALIBRATED by the rest of the panel (testosterone read against Free T /
// SHBG / LH, rheumatoid factor read against hs-CRP). Both are optional so every existing
// caller/test that builds a bare context keeps working; the connected-brain engine
// populates them.
export interface MarkerContext {
  value: number;
  flag: string | null;
  zone: OptimalZone;
  side: "low" | "high" | "unknown";
  marker: any;
  companions?: Record<string, CompanionReading | null>;  // keyed hormone companions (free_testosterone / shbg / lh)
  offZones?: Set<string>;                                 // OPTIMAL_ZONES labels off-optimal elsewhere in the same panel
  bp?: BloodPressureRead | null;                          // blood pressure only: the reading read with the whole picture
}
export interface MarkerMapping {
  zone: string;            // OPTIMAL_ZONES label this keys off
  derive: (ctx: MarkerContext) => MappingDirective[];
}

// ---------- wearable recovery markers: a directive reads the WEEK, never a night ----------
// HRV and resting HR from a watch are noisy night to night. A directive about them is a
// standing card on the athlete's board and a line in every coach prompt, so it must be
// about something that lasts: the average of the nights in the last WEEK, read against
// the athlete's OWN range (`personal_optimal` on the marker: the one Cairn has from their
// own nights, else Garmin's balanced HRV band), the population zone only when neither
// exists. A
// single short night is the day read's job (the last-night brake, own baseline), never a
// directive's. Too few nights in the week → no trend → no directive at all.
export const WEARABLE_TREND_ZONES: ReadonlySet<string> = new Set(["HRV", "Resting HR"]);
export const WEARABLE_TREND_WINDOW_DAYS = 7;
export const WEARABLE_TREND_MIN_NIGHTS = 3;

export interface WearableTrendWindow { value: number; nights: number; from: string; to: string; }

// PURE: the mean of the dated readings inside the `days`-day window ending at `asOf`
// (inclusive), or null when fewer than `minNights` readings land in it. `to` is the newest
// reading used — the date a directive off this window is anchored on.
export function wearableTrendWindow(
  points: { date: string; value: number }[],
  asOf: string,
  days = WEARABLE_TREND_WINDOW_DAYS,
  minNights = WEARABLE_TREND_MIN_NIGHTS
): WearableTrendWindow | null {
  const end = Date.parse(`${String(asOf).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(end)) return null;
  const from = new Date(end - (Math.max(1, days) - 1) * 864e5).toISOString().slice(0, 10);
  const to = String(asOf).slice(0, 10);
  const inWindow = (Array.isArray(points) ? points : []).filter(
    (p) => p && Number.isFinite(Number(p.value)) && String(p.date) >= from && String(p.date) <= to
  );
  if (inWindow.length < Math.max(1, minNights)) return null;
  const mean = inWindow.reduce((s, p) => s + Number(p.value), 0) / inWindow.length;
  const newest = inWindow.map((p) => String(p.date)).sort().pop() as string;
  return { value: Math.round(mean * 10) / 10, nights: inWindow.length, from, to: newest };
}

// What a recovery-marker context IS, so its wording can say so: a wearable week's trend
// against the athlete's own band, the same trend against the population fallback, or a
// single reading (a clinic pulse, a lab HRV) that no trend stands behind.
export function recoveryReadingKind(ctx: MarkerContext): "own_trend" | "population_trend" | "single" {
  const m = ctx?.marker;
  if (m?.source !== "wearable" || !m?.trend_window) return "single";
  return Array.isArray(m?.personal_optimal) && m.personal_optimal.length === 2 ? "own_trend" : "population_trend";
}

// Classify a directive's semantic intent from its text (deterministic, keyword-based),
// unless an explicit intent is supplied (the mapped path prefers an explicit `intent`
// on the MappingDirective; agent-emitted health_review text falls through to this).
// Precision matters more on `recheck`: a genuine retest instruction must be caught, but
// an incidental "confirm the dose with your doctor" (a lever) must NOT read as a recheck,
// so `confirm` only counts alongside a measurement/lab word, never on its own.
const RECHECK_RE =
  /\b(recheck|re-?check|retest|re-?test|re-?measure|remeasure|reconfirm|rescan)\b|\brepeat\b[^.]*\b(test|panel|lab|labs|reading|readings|measurement|draw|scan)\b|\bconfirm\b[^.]*\b(reading|readings|panel|labs?|lab result|hba1c|a1c|iron studies|egfr|cystatin|free t\d|the number|repeated home|home reading)\b|\bmeasure it once\b|repeated home readings|home readings|a fresh scan|fresh scan would confirm|worth a fresh scan/i;
const NOTICE_RE = /worth mentioning|isn'?t one of the levers|not one of the levers/i;
export function classifyDirectiveIntent(text: string | null | undefined, explicit?: string | null): DirectiveIntent {
  if (explicit === "recheck" || explicit === "lever" || explicit === "notice") return explicit;
  const s = String(text ?? "").toLowerCase();
  if (!s) return "lever";
  if (NOTICE_RE.test(s)) return "notice";
  if (RECHECK_RE.test(s)) return "recheck";
  return "lever";
}

export function markerSide(value: number, zone: OptimalZone, flag: string | null): MarkerContext["side"] {
  if (flag === "low" || flag === "high") return flag;
  if (!Number.isFinite(value)) return "unknown";
  if (value < zone.optimal[0]) return "low";
  if (value > zone.optimal[1]) return "high";
  return "unknown";
}

// Two dated readings are "same-era" when they fall within `days` of each other. Pure —
// used to require a companion marker to be from roughly the SAME draw as the primary
// (a year-old normal Free T doesn't reassure about a total-T reading taken today).
export function withinDays(a: string | null | undefined, b: string | null | undefined, days: number): boolean {
  if (!a || !b) return false;
  const ta = Date.parse(String(a).slice(0, 10));
  const tb = Date.parse(String(b).slice(0, 10));
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return false;
  return Math.abs(ta - tb) <= Math.max(0, days) * 864e5;
}

// A companion reading is "reassuring" when it has a value, the lab did NOT flag it
// low/high, and it's same-era with the primary marker. Pure.
function companionReassuring(r: CompanionReading | null | undefined, primaryDate: string | null, days: number): boolean {
  return !!r && r.value != null && r.flag !== "low" && r.flag !== "high" && withinDays(r.date, primaryDate, days);
}

// The hormone-panel correlation for a below-optimal TOTAL testosterone: when the same-era
// Free Testosterone reads normal AND at least one of SHBG / LH reads normal, the picture
// is usually unremarkable — so the coach can CALIBRATE (a soft "routine morning draw next
// panel is enough") instead of the alarmist "confirm a low testosterone" card. When Free
// T is itself low/flagged, or the companions are absent/stale (>~60d), we keep the
// confirm-with-a-morning-repeat card. Deterministic; reads only ctx.companions.
export function testosteroneCompanionsReassuring(ctx: MarkerContext): boolean {
  const c = ctx.companions;
  if (!c) return false;
  const primaryDate = ctx.marker?.latest?.date ?? null;
  const freeOk = companionReassuring(c.free_testosterone, primaryDate, 60);
  const bindingOk =
    companionReassuring(c.shbg, primaryDate, 60) || companionReassuring(c.lh, primaryDate, 60);
  return freeOk && bindingOk;
}

// ---------- medication ⇄ marker interaction table (pure) ----------
// Medication classes with a well-established, direction-specific effect on a marker
// zone, so the connected brain can reason WITH a treatment: a marker still off-optimal
// while the user is ALREADY on a med that targets it is a dose / adherence / add-on
// conversation with a doctor, NOT a naive "start a lifestyle lever" (LDL still high on a
// statin ≠ someone untreated). `side` is the direction the med moves the marker toward
// optimal (a statin lowers a HIGH LDL), so it only augments a directive on THAT side.
// Matching is a lowercased substring on the med name (generic + common brand names).
// INFORMATIONAL, never a prescription; the derived note is always flagged uncertain.
interface MedClass { label: string; patterns: string[]; zones: string[]; side: "low" | "high"; }
const MED_CLASSES: MedClass[] = [
  { label: "a statin", patterns: ["statin", "atorvastatin", "rosuvastatin", "simvastatin", "pravastatin", "lovastatin", "pitavastatin", "fluvastatin", "lipitor", "crestor", "zocor"], zones: ["ApoB", "LDL-C", "Non-HDL-C", "Total cholesterol"], side: "high" },
  { label: "ezetimibe", patterns: ["ezetimibe", "zetia"], zones: ["ApoB", "LDL-C", "Non-HDL-C", "Total cholesterol"], side: "high" },
  { label: "a PCSK9 inhibitor", patterns: ["evolocumab", "repatha", "alirocumab", "praluent", "inclisiran", "leqvio", "pcsk9"], zones: ["ApoB", "LDL-C", "Non-HDL-C", "Total cholesterol"], side: "high" },
  { label: "a fibrate", patterns: ["fenofibrate", "gemfibrozil", "fibrate", "tricor", "lopid"], zones: ["Triglycerides"], side: "high" },
  { label: "metformin", patterns: ["metformin", "glucophage"], zones: ["HbA1c", "Fasting glucose", "Fasting insulin"], side: "high" },
  { label: "an SGLT2 inhibitor", patterns: ["empagliflozin", "jardiance", "dapagliflozin", "farxiga", "canagliflozin", "invokana", "gliflozin"], zones: ["HbA1c", "Fasting glucose"], side: "high" },
  { label: "a GLP-1 medication", patterns: ["semaglutide", "ozempic", "wegovy", "rybelsus", "liraglutide", "victoza", "saxenda", "tirzepatide", "mounjaro", "zepbound", "dulaglutide", "trulicity"], zones: ["HbA1c", "Fasting glucose", "Body fat"], side: "high" },
  { label: "a sulfonylurea", patterns: ["glipizide", "glyburide", "glimepiride", "gliclazide"], zones: ["HbA1c", "Fasting glucose"], side: "high" },
  { label: "a blood-pressure medication", patterns: ["lisinopril", "enalapril", "ramipril", "benazepril", "losartan", "valsartan", "olmesartan", "irbesartan", "telmisartan", "amlodipine", "nifedipine", "hydrochlorothiazide", "hctz", "chlorthalidone", "metoprolol", "atenolol", "carvedilol", "bisoprolol", "nebivolol"], zones: ["Systolic BP", "Diastolic BP"], side: "high" },
  { label: "levothyroxine", patterns: ["levothyroxine", "synthroid", "levoxyl", "euthyrox", "unithroid"], zones: ["TSH"], side: "high" },
  { label: "allopurinol", patterns: ["allopurinol", "febuxostat", "uloric"], zones: ["Uric acid"], side: "high" },
  { label: "testosterone therapy", patterns: ["testosterone cypionate", "testosterone enanthate", "testosterone gel", "androgel", "testim", "depo-testosterone", "testosterone injection"], zones: ["Testosterone"], side: "low" },
];

/** A GLP-1 medicine among the active meds (repo.activeMedications()). */
export function takesGlp1(meds: Array<{ name?: string | null }>): boolean {
  const glp1 = MED_CLASSES.find((c) => c.label === "a GLP-1 medication");
  return meds.some((m) => glp1?.patterns.some((p) => String(m.name ?? "").toLowerCase().includes(p)));
}

// The active meds (by name) that target `zoneLabel` in the direction it's currently off.
// Returns the med names + a generic class label, or null when nothing applies. `meds`
// comes from repo.activeMedications() (the clinical_facts med list); pure so it's unit-
// testable without a DB.
export function medsTreatingZone(
  zoneLabel: string,
  side: MarkerContext["side"],
  meds: Array<{ name?: string | null }>,
): { label: string; names: string[] } | null {
  if (side !== "low" && side !== "high") return null;
  const classes = MED_CLASSES.filter((c) => c.side === side && c.zones.includes(zoneLabel));
  if (!classes.length) return null;
  const names: string[] = [];
  let label = "";
  for (const c of classes) {
    for (const m of meds) {
      const n = String(m?.name ?? "").toLowerCase();
      if (n && c.patterns.some((p) => n.includes(p))) {
        if (m?.name) names.push(String(m.name));
        if (!label) label = c.label;
      }
    }
  }
  if (!names.length) return null;
  return { label, names: [...new Set(names)] };
}

// ---------- sex/age personalization of the optimal bands ----------
// The static OPTIMAL_ZONES table above carries the MALE / generic-adult default so
// every existing caller (and the doctor report) keeps behaving exactly as before
// when no profile is supplied. A handful of analytes have optimal ranges that
// genuinely depend on SEX (testosterone, estradiol, ferritin, body fat) or AGE
// (eGFR falls with normal aging), and the male band fires clinically WRONG
// directives for a woman or an older adult ("low testosterone" on a premenopausal
// woman's 40 ng/dL; "reduced eGFR" on a healthy 70-year-old's 72). When a profile
// IS threaded through matchOptimalZone the band is adjusted here — returning a COPY,
// never mutating the shared const. Everything stays INFORMATIONAL, not medical advice.
export interface ZoneProfile { sex?: string | null; age?: number | null }

function zoneSex(profile?: ZoneProfile | null): "male" | "female" {
  return profileSex(profile) ?? "male";
}
function zoneAge(profile?: ZoneProfile | null): number | null {
  const n = Number(profile?.age);
  return Number.isFinite(n) ? n : null;
}

// eGFR declines with normal aging (~0.8-1 mL/min/1.73m² per year past 40), so a
// value that flags a 30-year-old is age-appropriate at 70. The lower optimal edge
// is age-banded to the expected range so a healthy older adult isn't read as having
// reduced kidney function; a value below the age band still flags (genuinely low).
export function egfrLowBound(age: number | null): number {
  if (age == null || age < 40) return 90;
  if (age < 50) return 82;
  if (age < 60) return 75;
  if (age < 70) return 68;
  return 60;
}

// Cystatin C rises with normal aging (like eGFR falls), so the optimal HIGH edge is
// age-banded — a value that would flag a 30-year-old is age-appropriate at 70. Below
// the band is never "worse" (dir 'high'), so only the upper edge moves.
export function cystatinHighBound(age: number | null): number {
  if (age == null || age < 50) return 1.0;
  if (age < 60) return 1.1;
  if (age < 70) return 1.2;
  return 1.3;
}

// PSA age-specific upper reference limits (Oesterling): the prostate grows with age, so
// the acceptable upper edge rises. Base 4.0 ng/mL (the classic general cutoff) when age
// is unknown. Applies to the male-oriented total-PSA band.
export function psaHighBound(age: number | null): number {
  if (age == null) return 4.0;
  if (age < 50) return 2.5;
  if (age < 60) return 3.5;
  if (age < 70) return 4.5;
  return 6.5;
}

// DHEA-sulfate falls steeply with age and runs markedly lower in women, so its band is
// both sex- and age-personalized. Broad brackets anchored to lab age-stratified
// reference intervals (µg/dL) — informational orienting ranges, not a score. Missing age
// defaults to a mid-life bracket so the band is always sane.
export function dheasBand(sex: "male" | "female", age: number | null): [number, number] {
  const a = age == null ? 40 : age;
  if (sex === "female") {
    if (a < 30) return [65, 380];
    if (a < 40) return [45, 270];
    if (a < 50) return [32, 240];
    if (a < 60) return [26, 200];
    if (a < 70) return [13, 130];
    return [10, 90];
  }
  if (a < 30) return [280, 640];
  if (a < 40) return [120, 520];
  if (a < 50) return [95, 530];
  if (a < 60) return [70, 310];
  if (a < 70) return [42, 290];
  return [28, 175];
}

// Return the profile-adjusted zone (a COPY when adjusted), or the base zone when the
// analyte isn't sex/age-dependent or no profile was supplied. Only the bands known
// to differ by sex/age are touched; everything else passes through unchanged.
export function personalizeZone(base: OptimalZone, profile?: ZoneProfile | null): OptimalZone {
  if (!profile) return base;
  const sex = zoneSex(profile);
  const age = zoneAge(profile);
  switch (base.label) {
    case "Testosterone":
      // Female total testosterone runs ~8-60 ng/dL; the male 500-900 band would fire a
      // false "low testosterone". No established longevity lever for women here → soft band.
      if (sex === "female") return { ...base, optimal: [8, 60], dir: "band", actionable: false };
      return base;
    case "Estradiol":
      // Premenopausal estradiol is cycle-dependent and spans a wide range; the male
      // 10-40 band would falsely flag a normal woman as "high estradiol".
      if (sex === "female") return { ...base, optimal: [10, 350], dir: "band", actionable: false };
      return base;
    case "Ferritin":
      // Menstruating women carry lower iron stores; the male 50 lower bound over-flags
      // "low ferritin". Frank deficiency in women is defined nearer 30.
      if (sex === "female") return { ...base, optimal: [30, 150] };
      return base;
    case "RBC":
      if (sex === "female") return { ...base, optimal: [3.92, 5.13] };
      return base;
    case "Hemoglobin":
      if (sex === "female") return { ...base, optimal: [11.6, 15] };
      return base;
    case "Hematocrit":
      if (sex === "female") return { ...base, optimal: [35.5, 44.9] };
      return base;
    case "Body fat":
      // Women carry more essential fat; the male 10-25% band would flag a lean woman.
      if (sex === "female") return { ...base, optimal: [18, 33] };
      return base;
    case "eGFR": {
      const lo = egfrLowBound(age);
      return lo === base.optimal[0] ? base : { ...base, optimal: [lo, base.optimal[1]] };
    }
    case "Cystatin C": {
      const hi = cystatinHighBound(age);
      return hi === base.optimal[1] ? base : { ...base, optimal: [base.optimal[0], hi] };
    }
    case "PSA": {
      // Age-banded upper edge; PSA is male-oriented — for a woman the marker is rarely
      // meaningful and values sit near zero, so the same band is harmless.
      const hi = psaHighBound(age);
      return hi === base.optimal[1] ? base : { ...base, optimal: [base.optimal[0], hi] };
    }
    case "DHEA-S": {
      const [lo, hi] = dheasBand(sex, age);
      return { ...base, optimal: [lo, hi] };
    }
    default:
      return base;
  }
}

// Blood pressure, either component. The levers LOWER pressure, so they belong to a HIGH
// reading only. A low reading (the BP flag reads a diastolic under 60 / systolic under 90
// as "low") once got the same DASH / "aerobic work lowers resting BP" / "discuss a
// sustained HIGH reading" rows — asking a 55 diastolic to come down further. A low
// reading gets only the recheck note, the same shape as a low fasting glucose.
function bloodPressureDirectives(ctx: MarkerContext): MappingDirective[] {
  // The read (blood-pressure-read.ts) says how many separate readings stand behind the
  // value and what else in the person's picture bears on it. One reading is a snapshot:
  // it earns a "repeat it properly" note, never a lifestyle lever as if it were a level.
  const bp = ctx.bp ?? null;
  // A low reading that repeats and fits the person's training or weight loss is their
  // level: nothing to watch, so no note at all (the marker row says why).
  if (bp?.expected) return [];
  if (ctx.side === "low") {
    return [
      {
        domain: "watch",
        directive: bp?.line ?? "A low blood-pressure reading is no reason to cut salt or add cardio, which would lower it further. Confirm it with repeated home readings, and mention dizziness, lightheadedness or fainting to your doctor.",
        rationale: bp?.rationale ?? "Lower readings are common in aerobically fit people and are usually benign without symptoms; repeated home readings confirm the level, and symptoms are what make it worth a conversation.",
        citation: bp ? "ACC/AHA 2017 Hypertension Guideline" : null,
        intent: "recheck",
      },
    ];
  }
  if (bp && bp.side === "high" && bp.basis === "one_reading" && !bp.settled) {
    return [
      { domain: "watch", directive: bp.line, rationale: bp.rationale, citation: "ACC/AHA 2017 Hypertension Guideline", intent: "recheck" },
    ];
  }
  return [
    { domain: "nutrition", directive: "Lean toward a DASH-style pattern: more vegetables, fruit and potassium, less sodium and alcohol, to support a healthier blood pressure.", rationale: "DASH and sodium reduction are first-line, evidence-backed dietary levers for blood pressure.", citation: "ACC/AHA 2017 Hypertension Guideline" },
    { domain: "training", directive: "Keep regular aerobic exercise in the week — it reliably lowers resting blood pressure.", rationale: "Aerobic training produces a consistent, dose-responsive reduction in resting BP.", citation: "ACC/AHA 2017 Hypertension Guideline" },
    { domain: "watch", directive: "Confirm with repeated home readings (a single clinic value can be elevated); discuss a sustained high reading with your doctor.", rationale: "Single BP readings overstate risk; home averaging is the standard for confirmation.", citation: "ACC/AHA 2017 Hypertension Guideline" },
  ];
}

// ---------- marker → cross-domain directive mapping table (T4 static data) ----------
export const MARKER_MAPPINGS: MarkerMapping[] = [
  { zone: "ApoB", derive: () => [
    { domain: "nutrition", directive: "Lower saturated fat (swap toward olive oil, nuts, oily fish) and add ~10g/day soluble fiber (oats, legumes, psyllium) to bring ApoB toward optimal.", rationale: "ApoB counts atherogenic particles; lowering it is the most direct dietary lever for cardiovascular risk.", citation: "AHA/ACC 2018 Cholesterol Guideline; ESC/EAS 2019 Dyslipidaemia" },
    { domain: "watch", directive: "Recheck ApoB (and a full lipid panel) in ~12 weeks after dietary changes; discuss with your doctor if it stays elevated.", rationale: "ApoB is the preferred residual-risk marker; a 12-week retest captures dietary response.", citation: "AHA/ACC 2018 Cholesterol Guideline", intent: "recheck" },
  ] },
  { zone: "LDL-C", derive: () => [
    { domain: "nutrition", directive: "Reduce saturated fat and add soluble fiber + plant sterols to nudge LDL-C toward optimal; favor unsaturated fats.", rationale: "Dietary saturated-fat reduction is a first-line, evidence-backed LDL lever.", citation: "AHA/ACC 2018 Cholesterol Guideline" },
    { domain: "watch", directive: "Retest lipids in ~12 weeks; if LDL-C remains high despite diet, raise it with your doctor.", rationale: "Elevated LDL-C is a well-established atherosclerosis driver worth tracking and discussing clinically.", citation: "AHA/ACC 2018 Cholesterol Guideline", intent: "recheck" },
  ] },
  { zone: "Non-HDL-C", derive: () => [
    { domain: "nutrition", directive: "Cut saturated fat and refined carbs and raise fiber — non-HDL captures all atherogenic cholesterol, so the lipid-lowering diet applies.", rationale: "Non-HDL-C sums LDL + other atherogenic particles; the same dietary levers move it.", citation: "AHA/ACC 2018 Cholesterol Guideline" },
    { domain: "watch", directive: "Retest a full lipid panel in ~12 weeks and discuss persistent elevation with your doctor.", rationale: "Non-HDL-C is a strong residual-risk marker worth confirming.", citation: "AHA/ACC 2018 Cholesterol Guideline", intent: "recheck" },
  ] },
  { zone: "Triglycerides", derive: () => [
    { domain: "nutrition", directive: "Cut added sugar, refined carbs and alcohol; add oily fish 2-3×/week — the strongest dietary levers for high triglycerides.", rationale: "Triglycerides respond sharply to carbohydrate/alcohol load and omega-3 intake.", citation: "AHA 2021 Scientific Statement on Triglycerides; Endocrine Society 2012" },
    { domain: "training", directive: "Keep regular aerobic work in the week — endurance volume meaningfully lowers fasting triglycerides.", rationale: "Aerobic exercise is an established, dose-responsive triglyceride-lowering lever.", citation: "AHA 2021 Scientific Statement on Triglycerides" },
  ] },
  { zone: "HDL-C", derive: () => [
    { domain: "training", directive: "Prioritize regular aerobic exercise — it's the most reliable lever for raising low HDL-C.", rationale: "Aerobic training modestly but reliably raises HDL-C; pharmacologic HDL-raising has not shown benefit.", citation: "AHA/ACC 2018 Cholesterol Guideline" },
    { domain: "nutrition", directive: "Favor unsaturated fats (olive oil, nuts, fish) over refined carbs; this can help low HDL alongside training.", rationale: "Fat-quality and carbohydrate-quality shifts support HDL; diet is a softer lever than exercise here.", citation: "AHA/ACC 2018 Cholesterol Guideline", uncertain: true },
  ] },
  { zone: "hs-CRP", derive: () => [
    { domain: "watch", directive: "Elevated hs-CRP is non-specific inflammation — recheck when not fighting an acute illness/injury, and discuss persistent elevation with your doctor.", rationale: "hs-CRP spikes with any acute inflammation; a single high reading needs context before it means cardiovascular risk.", citation: "AHA/CDC 2003 Markers of Inflammation Statement" },
    { domain: "nutrition", directive: "Lean toward an anti-inflammatory pattern (oily fish, olive oil, plenty of vegetables, fewer ultra-processed foods) while hs-CRP is up.", rationale: "Dietary pattern is associated with lower hs-CRP, though the effect size is modest.", citation: "AHA/CDC 2003 Markers of Inflammation Statement", uncertain: true },
  ] },
  { zone: "Homocysteine", derive: () => [
    { domain: "nutrition", directive: "Ensure adequate folate, B12 and B6 (leafy greens, legumes, eggs, fish); a B-complex can lower elevated homocysteine — confirm B12 status with your doctor.", rationale: "Homocysteine is lowered by B-vitamin status; whether that lowers cardiovascular events is unproven, so this is informational.", citation: "Endocrine Society / AHA — B-vitamin homocysteine literature", uncertain: true },
    { domain: "watch", directive: "Recheck homocysteine after a few months of B-vitamin sufficiency; discuss persistent elevation with your doctor.", rationale: "Confirms response and flags the small subset where elevation reflects another issue.", citation: null, uncertain: true },
  ] },
  { zone: "HbA1c", derive: () => [
    { domain: "nutrition", directive: "Reduce refined carbs and added sugar, anchor meals on protein and fiber, and avoid large glucose spikes to bring HbA1c toward optimal.", rationale: "HbA1c reflects 3-month average glucose; carbohydrate quality is the primary dietary lever.", citation: "ADA Standards of Care 2024; Endocrine Society" },
    { domain: "training", directive: "Keep both resistance training and aerobic work in the week — each independently improves glucose handling.", rationale: "Exercise improves insulin sensitivity; combined modalities outperform either alone.", citation: "ADA/ACSM 2010 Joint Position Statement" },
    { domain: "watch", directive: "Recheck HbA1c in ~3 months; if it stays in the pre-diabetic range, discuss with your doctor.", rationale: "A1c moves on a ~3-month cycle; pre-diabetic trends warrant clinical follow-up.", citation: "ADA Standards of Care 2024" },
  ] },
  { zone: "Fasting glucose", derive: (ctx) => ctx.side === "high" ? [
    { domain: "nutrition", directive: "Watch evening refined-carb load and prioritize protein/fiber at meals to steady fasting glucose.", rationale: "Fasting glucose responds to overall carbohydrate load and insulin sensitivity.", citation: "ADA Standards of Care 2024" },
    { domain: "watch", directive: "Confirm with HbA1c and recheck fasting glucose; a single high reading can be stress/illness-driven — raise a persistent trend with your doctor.", rationale: "Fasting glucose is noisy day-to-day; A1c contextualizes it.", citation: "ADA Standards of Care 2024" },
  ] : [
    { domain: "watch", directive: "Low fasting glucose is not a carb-cutting signal; confirm the reading and discuss repeated lows or symptoms with your doctor.", rationale: "Fasting glucose can run low from timing, illness, medications, or measurement noise; repeated lows need context.", citation: "ADA Standards of Care 2024" },
  ] },
  { zone: "Fasting insulin", derive: () => [
    { domain: "training", directive: "Add or maintain resistance training plus aerobic work — both improve insulin sensitivity and lower fasting insulin.", rationale: "Elevated fasting insulin signals insulin resistance, which exercise directly improves.", citation: "ADA/ACSM 2010 Joint Position Statement", uncertain: true },
    { domain: "nutrition", directive: "Reduce refined carbs and overall energy excess; fat loss is a strong lever on fasting insulin.", rationale: "Insulin resistance tracks with adiposity and carbohydrate load.", citation: null, uncertain: true },
  ] },
  { zone: "Ferritin", derive: (ctx) => ctx.side === "low" ? [
    { domain: "nutrition", directive: "Add iron-rich foods (red meat, lentils, spinach) with vitamin C, and avoid tea/coffee around iron-rich meals while ferritin is low.", rationale: "Ferritin reflects iron stores; low stores often respond to dietary or supplemental iron when clinically appropriate.", citation: "WHO 2020 Ferritin Guideline" },
    { domain: "training", directive: "While ferritin runs low, be cautious adding endurance volume and keep easy sessions easy.", rationale: "Iron is rate-limiting for oxygen transport; training hard on low stores can impair recovery.", citation: "IOC consensus on iron in athletes" },
    { domain: "watch", directive: "Recheck ferritin with iron studies / CBC after ~8-12 weeks; discuss supplementation with your doctor.", rationale: "Iron repletion takes weeks; a retest confirms direction and rules out other causes.", citation: "WHO 2020 Ferritin Guideline" },
  ] : [
    { domain: "nutrition", directive: "Do not add iron to chase ferritin down; high ferritin needs clinical context rather than a diet lever.", rationale: "Ferritin can rise with inflammation, liver stress, iron overload, or recent illness, so the cause matters.", citation: "WHO 2020 Ferritin Guideline" },
    { domain: "watch", directive: "Discuss elevated ferritin with your doctor and consider iron studies / CBC to understand why it is high.", rationale: "A high ferritin result is a context marker, not a standalone nutrition target.", citation: "WHO 2020 Ferritin Guideline" },
  ] },
  { zone: "Vitamin D", derive: (ctx) => ctx.side === "low" ? [
    { domain: "nutrition", directive: "Vitamin D is low — get sensible sun exposure and consider a D3 supplement with a fat-containing meal — confirm the dose with your doctor.", rationale: "Low 25-OH vitamin D is common and corrects reliably with D3; dosing should be clinically guided.", citation: "Endocrine Society 2011 Vitamin D Guideline" },
    { domain: "watch", directive: "Recheck vitamin D in ~3 months after supplementing to confirm you've reached an adequate level.", rationale: "Vitamin D corrects over weeks-months; a retest confirms repletion and avoids over-supplementation.", citation: "Endocrine Society 2011 Vitamin D Guideline" },
  ] : [
    // A HIGH vitamin D must NEVER trigger "supplement D3" — that was the bug. A
    // high level needs the opposite: stop supplementing and check with a doctor.
    { domain: "nutrition", directive: "Vitamin D is on the high side — do NOT add more D3; pause any supplement and confirm the dose with your doctor.", rationale: "Excess vitamin D can raise calcium and cause harm; a high level calls for backing off, not adding.", citation: "Endocrine Society 2011 Vitamin D Guideline" },
    { domain: "watch", directive: "Discuss a high vitamin D with your doctor and recheck — it usually reflects over-supplementation.", rationale: "High 25-OH vitamin D is almost always supplement-driven and worth a recheck.", citation: "Endocrine Society 2011 Vitamin D Guideline" },
  ] },
  { zone: "Systolic BP", derive: bloodPressureDirectives },
  { zone: "Diastolic BP", derive: bloodPressureDirectives },
  { zone: "Uric acid", derive: () => [
    { domain: "nutrition", directive: "Cut back on alcohol (especially beer), sugary drinks and very high-purine foods to lower elevated uric acid.", rationale: "Uric acid responds to fructose, alcohol and purine intake; reduction lowers gout risk.", citation: "ACR 2020 Gout Management Guideline", uncertain: true },
    { domain: "watch", directive: "Discuss persistently high uric acid with your doctor, especially with any joint pain history.", rationale: "Hyperuricemia is clinically actionable when symptomatic; otherwise it's a watch item.", citation: "ACR 2020 Gout Management Guideline" },
  ] },
  { zone: "ALT", derive: () => [
    { domain: "watch", directive: "Mildly elevated ALT is often fatty-liver-related; reducing alcohol, added sugar and excess body fat tends to help — discuss a persistent elevation with your doctor.", rationale: "ALT elevation commonly reflects metabolic/fatty liver, which lifestyle change improves; persistent elevation needs evaluation.", citation: "AASLD 2023 NAFLD/MASLD Guidance", uncertain: true },
  ] },
  { zone: "GGT", derive: () => [
    { domain: "watch", directive: "Elevated GGT often tracks with alcohol intake and fatty liver; cutting alcohol is the clearest lever — discuss a persistent elevation with your doctor.", rationale: "GGT is sensitive to alcohol and hepatic stress; reduction is the first dietary lever.", citation: "AASLD 2023 NAFLD/MASLD Guidance", uncertain: true },
  ] },
  { zone: "AST", derive: () => [
    { domain: "watch", directive: "Mildly elevated AST, especially alongside ALT, often reflects fatty liver or recent hard training; cut alcohol and added sugar, and discuss a persistent elevation with your doctor.", rationale: "AST rises with hepatic stress and also transiently after intense exercise, so context (and the AST:ALT ratio) matters before it means liver disease.", citation: "AASLD 2023 NAFLD/MASLD Guidance", uncertain: true },
  ] },
  { zone: "Lp(a)", derive: () => [
    { domain: "watch", directive: "Lp(a) is largely genetic and set for life — measure it ONCE; an elevated result is a reason to be stricter on every modifiable risk (especially ApoB/LDL) and to discuss it with your doctor, not a diet you can change.", rationale: "Lp(a) barely responds to lifestyle, but a high level raises lifetime cardiovascular risk, so it lowers the target you want for ApoB/LDL.", citation: "EAS 2022 Lp(a) Consensus Statement; ACC/AHA" },
    { domain: "nutrition", directive: "Because Lp(a) is elevated, be especially diligent on the ApoB/LDL levers you CAN move — lower saturated fat, raise soluble fiber, favor oily fish — to compound risk down where Lp(a) won't budge.", rationale: "You can't lower Lp(a) much by diet, so the payoff is in pushing the modifiable atherogenic markers further toward optimal.", citation: "EAS 2022 Lp(a) Consensus Statement", uncertain: true },
  ] },
  { zone: "eGFR", derive: () => [
    { domain: "watch", directive: "A reduced eGFR is a kidney-function signal worth confirming (it can dip transiently with dehydration or after heavy training) — recheck and discuss a persistent reading with your doctor before acting on it.", rationale: "eGFR is estimated from creatinine and varies with hydration and muscle mass, so a single low value needs confirmation.", citation: "KDIGO 2024 CKD Guideline" },
    { domain: "nutrition", directive: "While eGFR is reduced, be cautious with high-dose creatine and very high protein loads, and avoid NSAIDs around hard training — discuss supplement choices with your doctor.", rationale: "Some supplements and very high protein intakes add filtration load; caution is sensible until kidney function is confirmed.", citation: "KDIGO 2024 CKD Guideline", uncertain: true },
  ] },
  { zone: "Creatinine", derive: (ctx) => ctx.side === "high" ? [
    { domain: "watch", directive: "A high creatinine often just reflects muscle mass, recent hard training or dehydration rather than kidney trouble — confirm with eGFR/cystatin C and your hydration before worrying, and discuss a persistent rise with your doctor.", rationale: "Creatinine is produced by muscle and rises with training and dehydration, so it's a poor standalone kidney marker.", citation: "KDIGO 2024 CKD Guideline" },
    { domain: "nutrition", directive: "If creatinine is up, ease off high-dose creatine for a recheck and stay well hydrated — both move the number without meaning kidney disease.", rationale: "Creatine supplementation and dehydration both raise serum creatinine independent of kidney function.", citation: "KDIGO 2024 CKD Guideline", uncertain: true },
  ] : [
    { domain: "watch", directive: "A low creatinine usually just reflects lower muscle mass and is rarely a problem on its own — no action needed beyond your normal labs.", rationale: "Low creatinine tracks with low muscle mass and is generally benign.", citation: "KDIGO 2024 CKD Guideline", uncertain: true },
  ] },
  { zone: "TSH", derive: (ctx) => ctx.side === "high" ? [
    { domain: "watch", directive: "A raised TSH can point to an underactive thyroid (and explains stubborn fatigue, cold, or weight that won't move) — confirm with free T4 (and free T3) and discuss with your doctor; this is clinical, not a diet fix.", rationale: "TSH above the optimal band suggests hypothyroidism, which needs free-hormone confirmation and clinical management.", citation: "American Thyroid Association 2014 Hypothyroidism Guideline" },
    { domain: "training", directive: "If thyroid is underactive, expect recovery and energy to lag until it's addressed — keep volume conservative and don't read the fatigue as poor effort.", rationale: "Untreated hypothyroidism blunts recovery and exercise tolerance.", citation: "American Thyroid Association 2014 Hypothyroidism Guideline", uncertain: true },
  ] : [
    { domain: "watch", directive: "A low TSH can reflect an overactive thyroid — confirm with free T4/T3 and discuss with your doctor; this is clinical, not a lifestyle lever.", rationale: "Suppressed TSH suggests hyperthyroidism, which needs clinical evaluation.", citation: "American Thyroid Association 2016 Hyperthyroidism Guideline" },
  ] },
  { zone: "Free T4", derive: () => [
    { domain: "watch", directive: "An out-of-optimal free T4 belongs with its TSH and free T3 for a full thyroid picture — discuss the pattern with your doctor; thyroid is a clinical, not dietary, lever.", rationale: "Free T4 is interpreted alongside TSH/free T3, not in isolation.", citation: "American Thyroid Association 2014 Hypothyroidism Guideline" },
  ] },
  { zone: "Free T3", derive: () => [
    { domain: "watch", directive: "Free T3 can run low with very aggressive dieting or overtraining as well as thyroid issues — read it with TSH/free T4 and your recent deficit, and discuss a persistent abnormality with your doctor.", rationale: "Low free T3 (low-T3 syndrome) commonly accompanies large energy deficits and heavy training, separate from primary thyroid disease.", citation: "American Thyroid Association 2014 Hypothyroidism Guideline", uncertain: true },
    { domain: "nutrition", directive: "If free T3 is low during a long deficit, a diet break / refeed toward maintenance often helps — this is a sign to ease the deficit, not push it.", rationale: "Energy availability strongly influences T3; restoring intake can normalize it.", citation: "Endocrine Society / sports-nutrition literature on low energy availability", uncertain: true },
  ] },
  { zone: "Vitamin B12", derive: (ctx) => ctx.side === "low" ? [
    { domain: "nutrition", directive: "B12 is low — prioritize animal foods (meat, fish, eggs, dairy) or a B12 supplement if you eat little animal protein; confirm the cause with your doctor.", rationale: "Low B12 impairs red-cell formation and nerve function and corrects with dietary or supplemental B12.", citation: "BSH 2014 Cobalamin & Folate Guideline" },
    { domain: "watch", directive: "Recheck B12 (and consider methylmalonic acid) after repleting; persistent low B12 despite intake needs a doctor to rule out absorption issues.", rationale: "Ongoing low B12 despite intake can signal malabsorption (e.g. pernicious anemia) worth investigating.", citation: "BSH 2014 Cobalamin & Folate Guideline" },
  ] : [
    { domain: "watch", directive: "A high B12 is usually just supplementation; if you aren't supplementing, mention a markedly high B12 to your doctor.", rationale: "High B12 is typically benign and supplement-driven, but an unexplained high level occasionally warrants review.", citation: "BSH 2014 Cobalamin & Folate Guideline", uncertain: true },
  ] },
  { zone: "Folate", derive: (ctx) => ctx.side === "low" ? [
    { domain: "nutrition", directive: "Folate is low — load up on leafy greens, legumes and other folate-rich foods (or a folate/B-complex), and check B12 at the same time so you don't mask it.", rationale: "Folate deficiency impairs red-cell formation; it should be repleted alongside B12 to avoid masking a B12 deficiency.", citation: "BSH 2014 Cobalamin & Folate Guideline" },
  ] : [
    { domain: "watch", directive: "A high folate is generally harmless and usually reflects supplementation; no action beyond noting it.", rationale: "Elevated folate is typically benign.", citation: "BSH 2014 Cobalamin & Folate Guideline", uncertain: true },
  ] },
  { zone: "Magnesium", derive: (ctx) => ctx.side === "low" ? [
    { domain: "nutrition", directive: "Magnesium is on the low side — lean on nuts, seeds, legumes, leafy greens and whole grains; a glycinate/citrate supplement can help, especially if cramping or sleep is off. Confirm dose with your doctor if you have kidney concerns.", rationale: "Low magnesium is common and supports muscle, sleep and glucose handling; food first, then a well-tolerated supplement.", citation: "Magnesium status literature (serum underestimates body stores)", uncertain: true },
  ] : [
    { domain: "watch", directive: "A high magnesium is unusual outside supplementation or reduced kidney clearance — if you aren't supplementing heavily, mention it to your doctor.", rationale: "Elevated magnesium can reflect over-supplementation or impaired renal clearance.", citation: "Magnesium status literature", uncertain: true },
  ] },
  { zone: "Testosterone", derive: (ctx) => ctx.side === "low"
    ? (testosteroneCompanionsReassuring(ctx)
      // Companion-calibrated: Free T normal AND (SHBG or LH) normal in the same era → the
      // mildly-low TOTAL is usually unremarkable. ONE soft watch card, not the alarmist
      // "go confirm a low testosterone" (which sent the athlete to re-measure values already
      // sitting normal next to it). Keeps the Endocrine Society diurnal point.
      ? [
        // A NOTICE, not a recheck: the card explicitly says not to chase it, so tagging it
        // `recheck` would contradict itself by filing a 28-day follow-up on Done. (The
        // non-reassured confirm-with-a-morning-repeat card below rightly stays `recheck`.)
        { domain: "watch", directive: "Your total testosterone reads a touch below Cairn's optimal band, but your free testosterone, SHBG and LH all look normal — that combination is usually unremarkable, since free testosterone is the bioavailable fraction. No need to chase it; a routine morning draw on your next panel is plenty.", rationale: "When total testosterone is only mildly below optimal while free testosterone and the binding/pituitary markers (SHBG, LH) read normal in the same panel, the picture is typically benign; total T also varies with diurnal timing.", citation: "Endocrine Society 2018 Testosterone Therapy Guideline", uncertain: true, intent: "notice" },
      ]
      : [
        { domain: "training", directive: "Low testosterone (alongside fatigue or stalled progress) is often downstream of under-recovery — protect sleep, avoid chronic over-reaching, and keep resistance training in the week; don't read it as a reason to train harder.", rationale: "Low total testosterone in active men frequently reflects low energy availability and under-recovery, which lifestyle addresses before any clinical step.", citation: "Endocrine Society 2018 Testosterone Therapy Guideline", uncertain: true },
        { domain: "nutrition", directive: "Make sure you're eating enough (not stuck in a deep deficit), getting adequate fat and zinc, and recovering — chronic under-fueling suppresses testosterone. Discuss a confirmed low level with your doctor.", rationale: "Energy and fat availability influence endogenous testosterone; a deep, prolonged deficit can suppress it.", citation: "Endocrine Society 2018 Testosterone Therapy Guideline", uncertain: true },
        { domain: "watch", directive: "Confirm a low testosterone with a morning repeat (and LH/SHBG) before drawing conclusions, and discuss it with your doctor — diurnal variation is large.", rationale: "Testosterone peaks in the morning and varies day to day, so a single low value needs confirmation.", citation: "Endocrine Society 2018 Testosterone Therapy Guideline", intent: "recheck" },
      ])
    : [
    { domain: "watch", directive: "A high testosterone in a man not on therapy is worth mentioning to your doctor; if you're using exogenous hormones, that's the likely cause.", rationale: "Unexplained high testosterone warrants clinical context.", citation: "Endocrine Society 2018 Testosterone Therapy Guideline", uncertain: true },
  ] },
  { zone: "Estradiol", derive: () => [
    { domain: "watch", directive: "An out-of-band estradiol is best read alongside testosterone (and with your doctor) — in men it often tracks with body fat and aromatization; chasing it in isolation isn't useful.", rationale: "Estradiol is interpreted in the context of testosterone and body composition, not as a standalone target.", citation: "Endocrine Society 2018 Testosterone Therapy Guideline", uncertain: true },
  ] },
  // Calcium has no lifestyle lever — this is an INTERPRETIVE watch note, not a diet
  // change. Total serum calcium is albumin-bound, so an abnormal value is most often an
  // albumin artifact; correcting for albumin (or confirming with ionized calcium) is the
  // first step before it means a calcium disorder. Informational, not medical advice.
  { zone: "Calcium", derive: (ctx) => [
    { domain: "watch", directive: `Serum calcium reads ${ctx.side === "low" ? "low" : "high"} — before reading into it, correct for albumin (add ~0.8 mg/dL to the calcium for every 1 g/dL your albumin sits below 4.0 g/dL), since a low albumin can make calcium look low when it isn't. Confirm with a repeat (ionized calcium if needed) and discuss a genuinely out-of-range value with your doctor.`, rationale: "Total serum calcium is albumin-bound, so an abnormal reading is frequently an albumin artifact; albumin correction (or ionized calcium) is the first interpretive step before it points to a calcium disorder.", citation: "Clinical chemistry albumin-correction guidance (e.g. Payne's formula)", uncertain: true },
  ] },
  // ---- endurance / cardiorespiratory fitness (v35) ----
  // Device-derived markers — INFORMATIONAL, optimal-zone framing only, never a score.
  // The levers are lifestyle (training + recovery), so these are softer nudges
  // (uncertain) anchored to the consensus that cardiorespiratory fitness is one of
  // the strongest longevity signals.
  { zone: "VO2max", derive: () => [
    { domain: "training", directive: "Your estimated VO2max is below optimal — keep a steady aerobic base and add ONE weekly higher-intensity session (intervals or a tempo effort) to nudge it up; cardiorespiratory fitness is one of the strongest longevity levers.", rationale: "VO2max responds to a polarized mix of easy volume plus targeted high-intensity work, and higher fitness tracks with lower all-cause mortality.", citation: "ACSM / AHA cardiorespiratory fitness consensus", uncertain: true },
  ] },
  // HRV and resting HR from a watch arrive here as the WEEK's average (see
  // wearableTrendWindow) — the wording names which read it is: a trend against the
  // athlete's own band, a trend against the population fallback (worded softer — "read this
  // loosely"), or one reading. All stay `uncertain`: a recovery reading is context for the
  // day, never a settled lever. Stable `key`s so a change of wording updates the row in place.
  { zone: "Resting HR", derive: (ctx) => {
    if (ctx.side !== "high") return [];
    const kind = recoveryReadingKind(ctx);
    const training: MappingDirective = kind === "own_trend"
      ? { key: "rhr-level", domain: "training", directive: "Your resting heart rate has averaged above your own usual range across the last week — a trend over several mornings, not one. That can mean recovery is trailing the load, or a run of short nights or stress; easy aerobic volume and good sleep are what tend to bring it back.", rationale: "Judged against the range your own recent nights usually sit in. A sustained rise above it can reflect accumulated training or life stress; it is context for reading the day, not a verdict on it.", citation: "Cardiorespiratory fitness literature", uncertain: true, intent: "lever" }
      : kind === "single"
      ? { key: "rhr-level", domain: "training", directive: "One resting heart rate reading sits above the optimal range — a single reading can just mean a poor night, a stressful day or building fatigue, so it says little until the week's readings agree. Easy aerobic volume and good sleep are what bring a resting HR down over time.", rationale: "A lower resting HR generally reflects better aerobic fitness and parasympathetic tone; one elevated reading is a point, not a pattern.", citation: "Cardiorespiratory fitness literature", uncertain: true, intent: "lever" }
      : { key: "rhr-level", domain: "training", directive: "Read your resting heart rate against how you usually run first. It has averaged above a broad population range across the last week — a trend over several mornings, not one — and many fit people sit comfortably near there; easy aerobic volume and good sleep are what bring it down over time.", rationale: "A lower resting HR generally reflects better aerobic fitness and parasympathetic tone; a persistently elevated one can flag accumulated fatigue. Judged against a population range, since there aren't enough recent nights for one of your own yet.", citation: "Cardiorespiratory fitness literature", uncertain: true, intent: "lever" };
    return [
      training,
      { key: "rhr-watch", domain: "watch", directive: "If resting HR stays elevated for more than a week alongside poor sleep or stalled training, that pattern is worth reading as fatigue — and a sustained unexplained rise is worth mentioning to your doctor.", rationale: "A sustained resting-HR rise that isn't training-explained is worth clinical context.", citation: null, uncertain: true, intent: "lever" },
    ];
  } },
  { zone: "HRV", derive: (ctx) => {
    if (ctx.side !== "low") return [];
    const kind = recoveryReadingKind(ctx);
    if (kind === "own_trend") return [
      { key: "hrv-level", domain: "training", directive: "Your HRV has averaged below your own usual range across the last week — a trend over several nights, not one. That usually means recovery is trailing the load; good sleep and some space between the hardest sessions tend to bring it back.", rationale: `Judged against ${ctx.marker?.personal_band_source === "nights" ? "the range your own recent nights usually sit in" : "the balanced range your watch learned from your own nights"}. A sustained dip below it often reflects accumulated training or life stress; it is context for reading the day, not a verdict on it.`, citation: "Heart-rate-variability training-readiness literature", uncertain: true, intent: "lever" },
    ];
    if (kind === "population_trend") return [
      { key: "hrv-level", domain: "training", directive: "HRV is read against your own usual first, and there aren't enough recent nights to know your range yet. Until there are, last week's average sits under a broad population range, where many healthy athletes also sit, so read this loosely — worth watching alongside sleep and how training feels.", rationale: "HRV is highly individual; without a personal baseline a population range is only an orienting read. A sustained dip can reflect accumulated training or life stress.", citation: "Heart-rate-variability training-readiness literature", uncertain: true, intent: "lever" },
    ];
    return [
      { key: "hrv-level", domain: "training", directive: "One HRV reading sits under a broad population range — a single measurement says little on its own; what matters is how your readings run across a week against your own usual range.", rationale: "HRV is highly individual and varies night to night; a single reading is a point, not a pattern.", citation: "Heart-rate-variability training-readiness literature", uncertain: true, intent: "lever" },
    ];
  } },
  // ---- body composition: the connected lever that moves lipids, glucose, BP & hormones together ----
  { zone: "Body fat", derive: () => [
    { domain: "nutrition", directive: "Body fat is above optimal — the highest-leverage move is a modest, LEAN-SAFE deficit (~300-500 kcal) with high protein (~0.7-1 g/lb), not a crash diet; losing fat while holding lean improves lipids, glucose, BP and testosterone at once.", rationale: "Excess adiposity (especially visceral) raises hepatic VLDL, blood pressure, insulin resistance and aromatization — so fat loss is the single change that moves the most markers together.", citation: "AHA/ACC obesity & cardiovascular-risk literature" },
    { domain: "training", directive: "Keep resistance training central while leaning out — it's what protects the lean mass that keeps the loss healthy and the metabolism up; pair it with your aerobic base.", rationale: "Resistance training during a deficit preserves fat-free mass, so the weight that comes off is fat rather than muscle.", citation: "ACSM resistance-training-during-weight-loss literature" },
    { domain: "watch", directive: "Re-measure body composition (DEXA or a consistent method) every ~8-12 weeks rather than chasing the scale daily — body recomposition shows up in the trend, not day to day.", rationale: "Body-fat change is slow and noisy day to day; periodic composition measurement reads the real trajectory.", citation: null, uncertain: true },
  ] },
  { zone: "Total cholesterol", derive: () => [
    { domain: "nutrition", directive: "Total cholesterol is above optimal — the same lipid levers apply: cut saturated fat, add ~10g/day soluble fiber, favor unsaturated fats and oily fish. Read it alongside ApoB/LDL, which matter more for risk.", rationale: "Total cholesterol responds to the standard lipid-lowering diet, though ApoB/LDL are the better risk targets.", citation: "AHA/ACC 2018 Cholesterol Guideline" },
    { domain: "watch", directive: "Retest a full lipid panel (with ApoB) in ~12 weeks and discuss a persistently high total cholesterol with your doctor.", rationale: "A 12-week retest captures dietary response and frames total cholesterol within the fuller lipid picture.", citation: "AHA/ACC 2018 Cholesterol Guideline" },
  ] },
  { zone: "Omega-3 index", derive: (ctx) => ctx.side === "low" ? [
    { domain: "nutrition", directive: "Your omega-3 index is below the protective range — eat oily fish 2-3×/week (favor smaller, lower-mercury species: salmon, sardines, trout, herring) or add an EPA+DHA supplement; it supports triglycerides, inflammation and heart rhythm.", rationale: "A low omega-3 index tracks with higher cardiovascular risk and responds reliably to EPA/DHA intake.", citation: "AHA 2017 Omega-3 Science Advisory", intent: "lever" },
    { domain: "watch", directive: "Recheck the omega-3 index in ~3-4 months after raising intake — red-cell omega-3 turns over slowly.", rationale: "The omega-3 index reflects months of intake, so a retest is meaningful only after a sustained change.", citation: "AHA 2017 Omega-3 Science Advisory", uncertain: true, intent: "recheck" },
  ] : [] },
  // Serum OmegaCheck / Omega-3 Total (% by wt) — the SAME oily-fish/EPA+DHA lever family as
  // the RBC index, on its own scale. When ≥2 essential-fatty-acid markers run low together
  // the cluster layer folds this into ONE synthesized read (see the low-essential-fatty-acids
  // cluster); on its own it stands as this lever.
  { zone: "Omega-3 Total", derive: (ctx) => ctx.side === "low" ? [
    { domain: "nutrition", directive: "Your total omega-3 (OmegaCheck) is below the desirable range — eat oily fish 2-3×/week (salmon, sardines, trout, herring) or add an EPA+DHA supplement; it supports triglycerides, inflammation and heart rhythm.", rationale: "A low serum omega-3 (EPA+DHA+DPA % by wt) tracks with higher cardiovascular risk and responds reliably to EPA/DHA intake.", citation: "AHA 2017 Omega-3 Science Advisory", intent: "lever" },
    { domain: "watch", directive: "Recheck your omega-3 (OmegaCheck) in ~3-4 months after raising intake — fatty-acid levels turn over slowly, so a retest is meaningful only after a sustained change.", rationale: "Serum fatty-acid fractions reflect weeks-to-months of intake, so a retest is meaningful only after a sustained change; the exact desirable cutpoint is less settled than the RBC index.", citation: "AHA 2017 Omega-3 Science Advisory", uncertain: true, intent: "recheck" },
  ] : [] },
  { zone: "Mercury", derive: () => [
    { domain: "nutrition", directive: "Blood mercury is on the high side — keep getting your omega-3s, but shift away from large predatory fish (tuna, swordfish, king mackerel) toward smaller species (salmon, sardines, trout); this lowers mercury while protecting omega-3 intake.", rationale: "Mercury accumulates from large, long-lived predatory fish; smaller oily fish deliver omega-3 with far less mercury.", citation: "EPA/FDA fish-consumption advice" },
    { domain: "watch", directive: "Recheck mercury after a few months of lower-mercury fish choices; discuss a persistently elevated level with your doctor.", rationale: "Blood mercury falls over months once high-mercury intake drops.", citation: "EPA/FDA fish-consumption advice", uncertain: true },
  ] },
  // Rheumatoid factor — an INFORMATIONAL watch note, not a lever (actionable:false zone).
  // A single, mildly-elevated RF without joint symptoms has low specificity and is common,
  // so the register is "mention it and recheck", never "react". When hs-CRP is ALSO
  // off-optimal in the SAME panel (ctx.offZones), the two are folded into one inflammation
  // conversation rather than told separately. Always uncertain (a soft nudge).
  { zone: "Rheumatoid factor", derive: (ctx) => {
    const crpOff = ctx.offZones?.has("hs-CRP") ?? false;
    const valuePart = Number.isFinite(ctx.value) ? ` (${ctx.value} IU/mL)` : "";
    const crpClause = crpOff
      ? " Since your hs-CRP is also up, it's worth raising the two together as one inflammation question rather than separately."
      : "";
    const crpRationale = crpOff
      ? " Paired with an elevated hs-CRP it becomes a more coherent inflammation conversation to have together."
      : "";
    return [
      { domain: "watch", directive: `Rheumatoid factor is mildly elevated${valuePart} — but a single borderline RF without joint pain or swelling is common and often means nothing on its own. Worth mentioning at your next visit and rechecking rather than reacting.${crpClause}`, rationale: `An isolated, mildly-elevated rheumatoid factor has low specificity in someone without symptoms, so it warrants a mention and a recheck rather than alarm.${crpRationale}`, citation: "ACR/EULAR 2010 Rheumatoid Arthritis Classification Criteria", uncertain: true, intent: "notice" },
    ];
  } },
];
