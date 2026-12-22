// Training and nutrition evidence, dated and reviewable the way lab evidence already is
// (evidencePack.ts / guidelines.ts). One entry per claim a coaching constant or rule
// leans on: where it came from, how sure the source is, and when to look again.
//
// `convention` marks coaching practice rather than a finding. `source_status` says
// whether the figure was read in the source itself ('opened') or only reported about it
// ('source_only'). Never shown to the athlete; the review counts ride the evidence
// summary for whoever maintains the pack.
//
// `governs` keys are either `file#symbol` (a constant or function under src/) or
// `rule:slug` for a rule that has no single home in code yet.

import { evidenceFreshness, type EvidenceConfidence, type EvidenceFreshness } from "./evidenceGovernance.js";

export const COACHING_EVIDENCE_VERSION = "2026.12.1";
export const COACHING_EVIDENCE_REVIEWED_AT = "2026-12-21";
export const COACHING_EVIDENCE_REVIEW_DUE = "2027-06-21";

export interface CoachingEvidenceEntry {
  id: string;
  /** ONE plain sentence. */
  claim: string;
  source_title: string;
  url: string;
  year: number;
  certainty: EvidenceConfidence;
  /** True when this is coaching practice, not a finding. */
  convention: boolean;
  governs: string[];
  reviewed_at: string;
  review_due: string;
  source_status: "opened" | "source_only";
}

type RawEntry = Omit<CoachingEvidenceEntry, "reviewed_at" | "review_due" | "source_status" | "convention"> & {
  convention?: boolean;
  source_status?: CoachingEvidenceEntry["source_status"];
};

const MORTON_URL = "https://pmc.ncbi.nlm.nih.gov/articles/PMC5867436/";
const NUNES_URL = "https://pmc.ncbi.nlm.nih.gov/articles/PMC8978023/";
const CONSENSUS_URL = "https://pmc.ncbi.nlm.nih.gov/articles/PMC9304091";
const WEI_URL = "https://pmc.ncbi.nlm.nih.gov/articles/PMC10439966/";

const NUNES_TITLE = "Systematic review and meta-analysis of protein intake to support muscle mass and function";
const CONSENSUS_TITLE = "Strong, steady and straight: UK consensus on physical activity and exercise for osteoporosis";

const RAW: RawEntry[] = [
  {
    id: "protein-lifting-plateau",
    claim:
      "For people who lift, gains in lean mass level off on average near 1.6 g of protein per kg a day, and 2.2 g (the top of that estimate's interval) is a cautious upper choice.",
    source_title:
      "Protein supplementation and resistance training gains: a systematic review and meta-analysis (Morton)",
    url: MORTON_URL,
    year: 2018,
    certainty: "moderate",
    governs: ["repo/fuel-guide-why.ts#PROTEIN_PLATEAU_G_PER_KG", "repo/protein-reference.ts#proteinForDay"],
  },
  {
    id: "protein-lifting-under-65",
    claim: "In lifters under 65, added lean mass from protein showed at intakes of 1.6 g per kg a day or more.",
    source_title: NUNES_TITLE,
    url: NUNES_URL,
    year: 2022,
    certainty: "moderate",
    governs: ["repo/protein-reference.ts#proteinForDay"],
  },
  {
    id: "protein-lifting-65-plus",
    claim: "In lifters aged 65 and over, 1.2 to 1.6 g of protein per kg a day is a reasonable range, on thin evidence.",
    source_title: NUNES_TITLE,
    url: NUNES_URL,
    year: 2022,
    certainty: "low",
    governs: ["repo/protein-reference.ts#proteinForDay"],
  },
  {
    id: "protein-weight-loss",
    claim:
      "While losing weight, 1.2 to 1.6 g of protein per kg a day can help appetite, weight management and cardiometabolic markers.",
    source_title: "The role of protein in weight loss and maintenance (Leidy)",
    url: "https://pubmed.ncbi.nlm.nih.gov/25926512/",
    year: 2015,
    certainty: "moderate",
    governs: ["repo/protein-reference.ts#proteinForDay"],
  },
  {
    id: "protein-ckd-g3-g5",
    claim:
      "For adults with kidney disease stage G3 to G5, 0.8 g of protein per kg a day is suggested, avoiding more than 1.3 g when at risk of progression.",
    source_title: "KDIGO 2024 Clinical Practice Guideline for the Evaluation and Management of Chronic Kidney Disease",
    url: "https://kdigo.org/wp-content/uploads/2024/03/KDIGO-2024-CKD-Guideline.pdf",
    year: 2024,
    certainty: "low",
    governs: ["rule:protein.kidney_disease"],
  },
  {
    id: "protein-dialysis",
    claim: "For metabolically stable adults on dialysis, 1.0 to 1.2 g of protein per kg a day is recommended.",
    source_title: "KDOQI Clinical Practice Guideline for Nutrition in CKD: 2020 Update (EAL-KDOQI recommendations)",
    url: "https://www.andeal.org/vault/pqnew172.pdf",
    year: 2020,
    certainty: "low",
    governs: ["rule:protein.dialysis"],
  },
  {
    id: "weight-loss-pace",
    claim: "People who lose about 1 to 2 pounds a week are more likely to keep the weight off than faster losers.",
    source_title: "CDC: Steps for Losing Weight",
    url: "https://www.cdc.gov/healthy-weight-growth/losing-weight/index.html",
    year: 2025,
    certainty: "moderate",
    governs: ["repo/profile.ts#leannessAwareLossRates"],
  },
  {
    id: "load-and-adaptation",
    claim:
      "Taken near failure, lighter and heavier loads build muscle similarly, while heavier loads are better for maximal strength.",
    source_title: "Resistance training load effects on hypertrophy and strength: network meta-analysis (Lopez)",
    url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC8126497/",
    year: 2021,
    certainty: "moderate",
    governs: ["repo/equipment-fit.ts#fitOrSubstitute"],
  },
  {
    id: "band-strength",
    claim: "Elastic bands build strength about as well as conventional resistance equipment.",
    source_title:
      "Effects of training with elastic resistance versus conventional resistance on muscular strength (Lopes)",
    url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC6383082/",
    year: 2019,
    certainty: "low",
    governs: ["repo/equipment-fit.ts#fitOrSubstitute"],
  },
  {
    id: "bodyweight-strength-size",
    claim:
      "In a small six-week trial in sedentary young women, progressive bodyweight squats built leg strength and size about as well as barbell squats.",
    source_title: "Progressive body-weight versus barbell back squat training (Wei)",
    url: WEI_URL,
    year: 2023,
    certainty: "low",
    governs: ["repo/bodyweight-ladder.ts#climbsByRung"],
  },
  {
    id: "bodyweight-progression-rule",
    claim:
      "Move a bodyweight exercise up after the target is met on all sets in two consecutive sessions, and back when 8 repetitions are out of reach.",
    source_title: "Progressive body-weight versus barbell back squat training (Wei), training protocol",
    url: WEI_URL,
    year: 2023,
    certainty: "low",
    convention: true,
    governs: ["repo/bodyweight-progress.ts#RUNG_SESSIONS", "repo/bodyweight-ladder.ts#GENERAL_RUNG_FLOOR_REPS"],
  },
  {
    id: "bodyweight-ladders",
    claim: "The order of easier and harder versions in a bodyweight exercise ladder is coaching practice.",
    source_title: "Progressive body-weight versus barbell back squat training (Wei), an example ladder",
    url: WEI_URL,
    year: 2023,
    certainty: "low",
    convention: true,
    governs: ["repo/bodyweight-ladder.ts#LADDER_PATTERNS"],
  },
  {
    id: "falls-exercise",
    claim:
      "Exercise lowers the rate of falls in older people living at home by about 23%, and balance and functional work alone by about 24%.",
    source_title: "Exercise for preventing falls in older people living in the community (Sherrington, Cochrane)",
    url: "https://pubmed.ncbi.nlm.nih.gov/30703272/",
    year: 2019,
    certainty: "high",
    governs: ["repo/age-work.ts#ageWork", "repo/age-work-today.ts#AGE_WORK_EVIDENCE_IDS"],
  },
  {
    id: "falls-balance-before-impact",
    claim:
      "People at risk of falls should start with targeted strength and balance training, and progress gradually to higher-impact exercise after it.",
    source_title: CONSENSUS_TITLE,
    url: CONSENSUS_URL,
    year: 2022,
    certainty: "low",
    governs: ["repo/age-work.ts#ageWork", "repo/age-work-today.ts#AGE_WORK_EVIDENCE_IDS"],
  },
  {
    id: "bone-strength-and-impact",
    claim:
      "For bone, strength work on two or three days and at least 50 moderate impacts on most days are advised for people with osteoporosis and no vertebral or multiple low-trauma fractures.",
    source_title: CONSENSUS_TITLE,
    url: CONSENSUS_URL,
    year: 2022,
    certainty: "low",
    governs: ["repo/age-work.ts#ageWork", "repo/age-work-today.ts#AGE_WORK_EVIDENCE_IDS"],
  },
  {
    id: "bone-vertebral-fracture-impact",
    claim:
      "After a vertebral fracture or multiple low-trauma fractures, impact should usually stay at or below that of brisk walking.",
    source_title: CONSENSUS_TITLE,
    url: CONSENSUS_URL,
    year: 2022,
    certainty: "low",
    governs: ["repo/age-work.ts#ageWork", "repo/age-work-today.ts#AGE_WORK_EVIDENCE_IDS"],
  },
  {
    id: "habit-formation-time",
    claim: "A new health habit typically takes around two months of repetition to take hold, and often much longer.",
    source_title: "Time to form a habit: systematic review and meta-analysis (Singh)",
    url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC11641623/",
    year: 2024,
    certainty: "low",
    governs: ["rule:habits.repetition"],
  },
  {
    id: "cycle-phase-programming",
    claim: "Current evidence does not support programming lifting around the menstrual cycle phase.",
    source_title:
      "No influence of menstrual cycle phase on strength performance or training adaptations (Colenso-Semple)",
    url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC10076834",
    year: 2023,
    certainty: "low",
    governs: ["rule:training.no_cycle_phase_programming"],
  },
];

export const COACHING_EVIDENCE: CoachingEvidenceEntry[] = RAW.map((entry) => ({
  ...entry,
  convention: entry.convention ?? false,
  source_status: entry.source_status ?? "opened",
  reviewed_at: COACHING_EVIDENCE_REVIEWED_AT,
  review_due: COACHING_EVIDENCE_REVIEW_DUE,
}));

export function coachingEvidenceFreshness(
  entry: Pick<CoachingEvidenceEntry, "review_due">,
  asOf: Date | string | number = new Date()
): EvidenceFreshness {
  return evidenceFreshness({ expires_at: entry.review_due }, asOf);
}

export interface CoachingEvidenceReview {
  total: number;
  current: number;
  /** Within 30 days of its review date. */
  review_due: number;
  /** Past its review date. */
  expired: number;
}

export function coachingEvidenceReview(asOf: Date | string | number = new Date()): CoachingEvidenceReview {
  const out: CoachingEvidenceReview = { total: COACHING_EVIDENCE.length, current: 0, review_due: 0, expired: 0 };
  for (const entry of COACHING_EVIDENCE) {
    const freshness = coachingEvidenceFreshness(entry, asOf);
    if (freshness !== "unknown") out[freshness]++;
  }
  return out;
}
