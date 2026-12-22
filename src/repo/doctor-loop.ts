import { todayISO } from "../db.js";
import {
  applyAttentionObservation,
  deleteAttentionSchedule,
  getAttentionSchedule,
  listAttentionByKeyPrefix,
  listAttentionBySource,
  listAttentionSchedule,
  type AttentionScheduleEntry,
  type AttentionSignalStatus,
  type AttentionTier,
  type CadencePolicy,
} from "./attention.js";
import { canonicalMarker } from "./marker-canon.js";
import { getLatestHealthReview, getMarkerHistory } from "./health.js";
import { listDirectives } from "./directives.js";
import { directiveIntentOf } from "./directives-read.js";
import { matchOptimalZone, optimalDistance } from "./propagation-data.js";
import { collapseDoctorLoop, isDoctorLoopSignal, type DoctorLoopItem } from "./doctor-loop-items.js";
import { withDerivedReadings } from "./doctor-loop-derived.js";
import { labRangeRead } from "./lab-range.js";
import { spokenMarkerName } from "./loop-speech.js";
import { optimalTrustworthy } from "./optimal-trust.js";
import { getProfile } from "./profile.js";
import { stampLocalDay } from "./shared.js";
import { pickDayVariant } from "./brain/day-read-rules.js";

export type { DoctorLoopItem } from "./doctor-loop-items.js";

type WorkupKind = "lab" | "dexa";

export interface MissingWorkupItem {
  key: string;
  label: string;
  kind: WorkupKind;
  reason: string;
  cadence_note: string;
}

// `attention` is every open follow-up ONCE (a panel's cadence, directive and review rows
// folded into one item — see doctor-loop-items.ts); `due` is the subset whose window is
// open. Each item still carries its representative row's attention fields plus
// `sources` for provenance.
export interface DoctorLoopRead {
  attention: DoctorLoopItem[];
  due: DoctorLoopItem[];
  missing_workup: MissingWorkupItem[];
  frame: string;
}

interface MarkerLike {
  key?: string | null;
  name?: string | null;
  unit?: string | null;
  latest?: {
    value?: unknown;
    flag?: string | null;
    date?: string | null;
    kind?: string | null;
    unit_mismatch?: boolean;
  } | null;
  points?: Array<{ date?: string | null; kind?: string | null; value?: unknown; flag?: string | null }>;
}

interface PolicySpec {
  signalClass: string;
  labels: string[];
  activeDays: number;
  confirmingDays: number;
  surveillanceInitialDays: number;
  surveillanceMaxDays: number;
  reason: string;
  release: string;
}

const POLICY_SPECS: PolicySpec[] = [
  {
    signalClass: "lipids",
    labels: ["ApoB", "LDL-C", "Non-HDL-C", "Triglycerides", "Total cholesterol", "HDL-C"],
    activeDays: 84,
    confirmingDays: 84,
    surveillanceInitialDays: 180,
    surveillanceMaxDays: 365,
    reason: "Lipids take about three months to answer a change in food or training, so a recheck after that says the most.",
    release: "Lipids are cleanly optimal and stable without an active lipid intervention; they can stay quiet until new data, symptoms, or a clinician question brings them back.",
  },
  {
    signalClass: "lpa",
    labels: ["Lp(a)"],
    activeDays: 365,
    confirmingDays: 365,
    surveillanceInitialDays: 365,
    surveillanceMaxDays: 365,
    reason: "Lp(a) is mostly genetic; once it is known to be high, it mainly shapes how the other lipid markers are read.",
    release: "Lp(a) has been measured; it does not need repeated routine scheduling unless a clinician asks or a new treatment question appears.",
  },
  {
    signalClass: "glucose",
    labels: ["HbA1c", "Fasting glucose", "Fasting insulin"],
    activeDays: 90,
    confirmingDays: 90,
    surveillanceInitialDays: 180,
    surveillanceMaxDays: 365,
    reason: "Glucose and insulin take about three months to show a change, so a recheck after that says the most.",
    release: "Glucose/insulin markers are clean and stable with no active metabolic intervention; they can stay quiet until new data or a goal change.",
  },
  {
    // Hormones had no cadence at all, so an off-optimal total testosterone was never
    // scheduled for a recheck — and a long energy deficit is exactly what can lower it.
    // Informational: a morning repeat to confirm, filed on the same pull-only schedule.
    signalClass: "hormones",
    labels: ["Testosterone"],
    activeDays: 84,
    confirmingDays: 84,
    surveillanceInitialDays: 180,
    surveillanceMaxDays: 365,
    reason: "A morning repeat after a few months confirms where testosterone sits — a long energy deficit or a heavy training block can lower it.",
    release: "Testosterone is cleanly optimal and stable; it can stay quiet until symptoms, a long deficit, or new labs bring it back.",
  },
  {
    signalClass: "iron",
    labels: ["Ferritin", "Iron", "Transferrin saturation", "Hemoglobin"],
    activeDays: 70,
    confirmingDays: 56,
    surveillanceInitialDays: 120,
    surveillanceMaxDays: 365,
    reason: "Iron and red-cell markers take about ten weeks to answer a change, so a recheck after that shows where they have moved.",
    release: "Iron/red-blood markers are cleanly stable with no active correction; they can stay quiet until symptoms, training issues, or new labs bring them back.",
  },
  {
    signalClass: "thyroid",
    labels: ["TSH", "Free T4", "Free T3"],
    activeDays: 56,
    confirmingDays: 56,
    surveillanceInitialDays: 180,
    surveillanceMaxDays: 365,
    reason: "Thyroid markers settle over about eight weeks, so a recheck after that reads truer.",
    release: "Thyroid markers are clean and stable without a medication or symptom change; no standing recheck is needed.",
  },
  {
    signalClass: "vitamin-d",
    labels: ["Vitamin D"],
    activeDays: 90,
    confirmingDays: 90,
    surveillanceInitialDays: 180,
    surveillanceMaxDays: 365,
    reason: "Vitamin D takes about three months to answer a new dose or a change of season, so a recheck after that says the most.",
    release: "Vitamin D is cleanly stable with no active dose change; it can stay quiet until seasonal change, symptoms, or clinician follow-up.",
  },
  {
    signalClass: "inflammation",
    labels: ["hs-CRP"],
    activeDays: 42,
    confirmingDays: 84,
    surveillanceInitialDays: 180,
    surveillanceMaxDays: 365,
    reason: "hs-CRP moves with many things, so it reads truest drawn when you are not ill, injured, or fresh off unusually hard training.",
    release: "Inflammation is cleanly low and stable outside transient windows; it can stay quiet until a new symptom or draw.",
  },
  {
    signalClass: "kidney-liver",
    labels: ["eGFR", "Creatinine", "ALT", "AST", "GGT"],
    activeDays: 90,
    confirmingDays: 90,
    surveillanceInitialDays: 180,
    surveillanceMaxDays: 365,
    reason: "Kidney and liver markers are worth a recheck after about three months, to see whether a change holds.",
    release: "Kidney and liver markers are clean and stable with nothing working on them; they can stay quiet until new data or symptoms.",
  },
  {
    signalClass: "body-composition",
    labels: ["Body fat"],
    activeDays: 84,
    confirmingDays: 84,
    surveillanceInitialDays: 180,
    surveillanceMaxDays: 365,
    reason: "Body composition moves slowly, so a DEXA scan (or the same body-composition method) every 8–12 weeks says more than daily numbers.",
    release: "Body composition is stable with no recomposition phase under way; it can stay quiet until a phase change or a new scan.",
  },
];

// The policy sentence a flagged DEXA scan files, and the one a review follow-up with no
// policy of its own falls back to. Both are read by a person (loopPolicySentence), so
// they speak plainly — test/visitQuestions.test.js holds every policy sentence to that.
const DEXA_RECHECK_REASON =
  "Body composition changes slowly, so a repeat scan says the most a few months after the last one.";
const REVIEW_FOLLOWUP_REASON = "The latest health review named this as something to follow up at the next checkup.";
// The DEXA sentence rows filed before it was reworded; the next refresh rewrites them.
const LEGACY_DEXA_RECHECK_REASON =
  "Body composition is actively moving or off optimal; batch the next DEXA/body-comp check after a real response window.";

/** Every policy sentence the loop can speak to a person: each class's reason and release, and the two filed above. */
export function doctorLoopPolicySentences(): string[] {
  return [
    ...POLICY_SPECS.flatMap((spec) => [spec.reason, spec.release]),
    DEXA_RECHECK_REASON,
    REVIEW_FOLLOWUP_REASON,
  ];
}

const MISSING_PANEL: MissingWorkupItem[] = [
  {
    key: "apob",
    label: "ApoB",
    kind: "lab",
    reason: "ApoB is the atherogenic particle count and helps interpret lipid risk beyond LDL-C.",
    cadence_note: "Worth adding at the next lipid draw if it has never been measured.",
  },
  {
    key: "lpa",
    label: "Lp(a)",
    kind: "lab",
    reason: "Lp(a) is largely genetic and usually only needs to be measured once to set lifetime context.",
    cadence_note: "One-time add-on unless a clinician specifically wants a repeat.",
  },
  {
    key: "hba1c",
    label: "HbA1c",
    kind: "lab",
    reason: "HbA1c anchors the longer glucose picture.",
    cadence_note: "Useful on routine metabolic panels, especially during a body-composition phase.",
  },
  {
    key: "fasting-insulin",
    label: "Fasting insulin",
    kind: "lab",
    reason: "Fasting insulin can show early insulin-resistance pressure before glucose drifts.",
    cadence_note: "Worth adding with fasting glucose/HbA1c when metabolic health is a goal.",
  },
  {
    key: "hs-crp",
    label: "hs-CRP",
    kind: "lab",
    reason: "hs-CRP adds inflammatory context to the cardiovascular picture, with transient spikes interpreted carefully.",
    cadence_note: "Best drawn when not acutely ill, injured, or right after unusually hard training.",
  },
  {
    key: "ferritin",
    label: "Ferritin",
    kind: "lab",
    reason: "Ferritin anchors iron stores, which can shape energy, endurance tolerance, and anemia workups.",
    cadence_note: "Worth adding when fatigue, endurance load, or red-cell markers matter.",
  },
  {
    key: "thyroid-axis",
    label: "Thyroid panel (TSH, Free T4, Free T3)",
    kind: "lab",
    reason: "The thyroid axis helps interpret energy, weight-change tolerance, and low-metabolic-adaptation questions.",
    cadence_note: "More useful as a panel than isolated TSH when symptoms or aggressive weight loss are in the picture.",
  },
  {
    key: "vitamin-d",
    label: "25-OH Vitamin D",
    kind: "lab",
    reason: "Vitamin D is a common, correctable micronutrient signal relevant to bone, immune, and training context.",
    cadence_note: "Worth adding if never measured, then rechecking only after a dose/season change.",
  },
  {
    key: "urine-acr",
    label: "Urine albumin/creatinine ratio",
    kind: "lab",
    reason: "Urine ACR adds kidney and vascular context that serum eGFR can miss.",
    cadence_note: "Worth adding at a clinician visit when cardiometabolic prevention is the theme.",
  },
  {
    key: "dexa-body-composition",
    label: "DEXA body composition",
    kind: "dexa",
    reason: "A DEXA anchors fat mass, lean mass, visceral fat, and bone context instead of relying on scale weight alone.",
    cadence_note: "Useful as a baseline, then only every 8-12+ weeks during active recomposition.",
  },
];

function lc(value: unknown): string {
  return String(value ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

function signalSlug(value: unknown): string {
  return lc(value).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "signal";
}

function markerLabel(marker: MarkerLike): string {
  const zone = matchOptimalZone(String(marker.name ?? ""));
  return zone?.label ?? canonicalMarker(String(marker.name ?? marker.key ?? "")).name ?? String(marker.name ?? marker.key ?? "");
}

function markerDate(marker: MarkerLike): string {
  const date = String(marker.latest?.date ?? marker.points?.at(-1)?.date ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : todayISO();
}

function numericLatest(marker: MarkerLike): number | null {
  const n = Number(marker.latest?.value);
  return Number.isFinite(n) ? n : null;
}

function markerStatus(marker: MarkerLike): AttentionSignalStatus {
  const flag = marker.latest?.flag === "low" || marker.latest?.flag === "high" ? marker.latest.flag : null;
  if (flag) return "flagged";
  const zone = matchOptimalZone(String(marker.name ?? ""));
  const value = numericLatest(marker);
  if (!zone || value == null || marker.latest?.unit_mismatch) return "normal";
  return optimalDistance(value, zone) === 0 ? "optimal" : "flagged";
}

function policyForLabel(label: string): PolicySpec | null {
  const folded = lc(label);
  return POLICY_SPECS.find((p) => p.labels.some((x) => lc(x) === folded)) ?? null;
}

function cadencePolicy(spec: PolicySpec, reason?: string): CadencePolicy {
  return {
    signal_class: spec.signalClass,
    domain: spec.signalClass === "body-composition" ? "body" : "health",
    source: spec.signalClass === "body-composition" ? "dexa" : "doctor-loop",
    active_days: spec.activeDays,
    confirming_days: spec.confirmingDays,
    surveillance_initial_days: spec.surveillanceInitialDays,
    surveillance_multiplier: 1.75,
    surveillance_max_days: spec.surveillanceMaxDays,
    surveillance_checks_before_release: 2,
    reason: reason ?? spec.reason,
    release_condition: spec.release,
  };
}

function activeDirectiveMarkers(): Set<string> {
  const out = new Set<string>();
  for (const d of listDirectives()) {
    const marker = d?.marker;
    if (!marker) continue;
    out.add(lc(marker));
    const zone = matchOptimalZone(marker);
    if (zone) out.add(lc(zone.label));
    out.add(lc(canonicalMarker(marker).name));
  }
  return out;
}

function hasActiveDirective(label: string, activeMarkers: Set<string>): boolean {
  return activeMarkers.has(lc(label)) || activeMarkers.has(lc(canonicalMarker(label).name));
}

function applyMarkerAttention(marker: MarkerLike, activeMarkers: Set<string>): AttentionScheduleEntry | null {
  const label = markerLabel(marker);
  const spec = policyForLabel(label);
  if (!spec) return null;
  let status = markerStatus(marker);
  if (hasActiveDirective(label, activeMarkers) && status !== "flagged") status = "active";
  // The STORED reason is the machine register the coach context and the MCP loop read:
  // a status clause, then the policy sentence. It never reaches a person as written —
  // the athlete-facing surfaces speak it through spokenLoopReason / loopPolicySentence,
  // which keep the lab's range and the optimal band as two separate facts.
  const reason =
    status === "flagged" || status === "active"
      ? `${label} is ${status === "active" ? "under an active follow-up lever" : "outside its optimal/lab range"}; ${spec.reason}`
      : undefined;
  return applyAttentionObservation({
    signal_key: `marker:${signalSlug(label)}`,
    policy: cadencePolicy(spec, reason),
    observation: {
      checked_at: markerDate(marker),
      status,
      reason,
      source: spec.signalClass === "body-composition" ? "dexa" : "doctor-loop",
    },
  });
}

// The attention signal_key this marker's lab retest cadence is filed under, or
// null when the marker has no recheck policy. Encapsulates the doctor-loop's
// internal label→slug mapping so composition layers (the next-checkup read) can
// join a marker from getMarkerHistory back to its attention_schedule row without
// re-deriving the policy internals.
export function markerSignalKey(marker: MarkerLike): string | null {
  const label = markerLabel(marker);
  if (!policyForLabel(label)) return null;
  return `marker:${signalSlug(label)}`;
}

// ---------- directive-sourced rechecks (the doctor loop's other half) ----------
// A watch card such as "Retest lipids in ~12 weeks" or "Confirm testosterone with a
// morning repeat" is prose until the athlete acts on it. When they mark that recheck
// DONE, we file a scheduled follow-up on the SAME adaptive attention engine — a
// separate signal_key from the periodic `marker:` cadence, so the doctor-loop's daily
// marker pass never clobbers this directive-sourced provenance/horizon. It advances
// through the existing tier machine: a fresh reading closes the loop (clean → toward
// released; still off → another window), so it never nags.
const DIRECTIVE_RECHECK_SOURCE = "directive-recheck";

// A directive is a recheck to SCHEDULE when its stored intent says so, OR its text
// carries a clear retest/repeat instruction the deterministic intent classifier can
// miss — the canonical case being the testosterone "morning repeat" watch note, which
// classifies as a lever yet is exactly a recheck the athlete is asking us to schedule.
const LOCAL_RECHECK_RE =
  /\bmorning repeat\b|\brepeat\b[^.]*\b(in the morning|reading|readings|test|panel|lab|labs|measurement|draw|scan)\b|\bre-?draw\b|\bre-?test\b|\bre-?check\b|\bre-?measure\b/i;

function isRecheckDirective(directive: any): boolean {
  try {
    if (directiveIntentOf(directive) === "recheck") return true;
  } catch {
    /* legacy row / classifier hiccup — fall through to the local text scan */
  }
  return LOCAL_RECHECK_RE.test(String(directive?.directive ?? ""));
}

// A YYYY-MM-DD from a date, a full timestamp, or a fallback.
function toDate(value: unknown, fallback: string = todayISO()): string {
  const raw = String(value ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const parsed = raw ? new Date(raw) : null;
  if (parsed && Number.isFinite(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return fallback;
}

// The attention signal_key a directive recheck for `markerName` is filed under, or null
// when there's no usable single marker. Canonicalizes through the SAME markerLabel +
// signalSlug the periodic cadence uses, so a directive's "LDL-C" and a marker reading's
// "LDL Cholesterol" resolve to the same slug and dedupe as one story downstream.
export function directiveRecheckSignalKey(markerName: string | null | undefined): string | null {
  const raw = String(markerName ?? "").trim();
  if (!raw || raw.includes("+")) return null; // compound cluster markers have no single retest
  const slug = signalSlug(markerLabel({ name: raw }));
  return slug ? `${DIRECTIVE_RECHECK_SOURCE}:${slug}` : null;
}

// Per-marker-class default recheck horizon (days), used when the directive text carries
// no parseable timeframe. Ordered longest-match-wins by intent of the panel.
function recheckHorizonClassDays(markerName: string): number {
  const n = lc(markerName);
  // Lp(a) is genetic — its own cadence is a year, never the lipid-response window.
  if (/lp\s?\(a\)|lipoprotein\s?\(a\)/.test(n)) return 365;
  if (/\b(apo\s?b|apolipoprotein|ldl|hdl|non-?hdl|cholesterol|triglyceride|lp\s?\(a\)|lipid)\b/.test(n)) return 84; // lipids ~12w
  if (/\b(vitamin d|25-?oh|25 hydroxy)\b/.test(n)) return 84; // vitamin D ~12w
  if (/\b(hs-?crp|c-?reactive)\b/.test(n)) return 35; // hs-CRP ~5w (acute-flavored, 4-6w)
  if (/\b(testosterone|estradiol|estrogen|shbg|sex hormone|dhea|cortisol|progesterone|prolactin|igf|\blh\b|\bfsh\b)\b/.test(n)) return 28; // hormones ~4w
  if (/\b(omega|epa|dha)\b/.test(n)) return 112; // omega ~16w
  return 84; // generic ~12w
}

// Parse a recheck horizon (days) from directive text. Unlike the mid-point read the
// review-followup path uses, a directive recheck takes the FAR end of a range ("in 3-4
// months" → 4 months) so the retest window opens no earlier than the response allows.
// Returns null when there's no timeframe (e.g. "morning repeat"), so the caller falls
// to the per-class default.
export function parseRecheckHorizonDays(text: unknown): number | null {
  const s = lc(text);
  if (!s) return null;
  const clamp = (d: number) => Math.max(7, Math.min(730, Math.round(d)));
  const range = s.match(/(\d{1,2})\s*[-–—]\s*~?\s*(\d{1,2})\s*(week|weeks|wk|wks|month|months|mo|mos)\b/);
  if (range) {
    const far = Math.max(Number(range[1]), Number(range[2]));
    return clamp(/mo|month/.test(range[3]) ? far * 30 : far * 7);
  }
  const single = s.match(/~?\s*(\d{1,3})\s*(day|days|week|weeks|wk|wks|month|months|mo|mos)\b/);
  if (single) {
    const n = Number(single[1]);
    const unit = single[2];
    if (/day/.test(unit)) return clamp(n);
    return clamp(/mo|month/.test(unit) ? n * 30 : n * 7);
  }
  if (/annual|yearly|1 year|12 months/.test(s)) return 365; // prefix-tolerant ("annually")
  if (/quarter|90 days/.test(s)) return 90; // "3 months" already handled by the single-unit match
  return null;
}

// The cadence policy a directive recheck advances under. The horizon sets the active
// window (when the retest first comes due); once a clean reading lands it converges
// toward released through the shared tier machine, so we never keep asking.
function directiveRecheckPolicy(markerName: string, horizonDays: number, reason?: string): CadencePolicy {
  return {
    signal_class: DIRECTIVE_RECHECK_SOURCE,
    domain: "health",
    source: DIRECTIVE_RECHECK_SOURCE,
    active_days: horizonDays,
    confirming_days: horizonDays,
    surveillance_initial_days: Math.max(120, horizonDays * 2),
    surveillance_multiplier: 1.75,
    surveillance_max_days: 365,
    surveillance_checks_before_release: 2,
    reason:
      reason ??
      `You asked for this ${spokenMarkerName(markerName)} recheck; it comes back around once a change has had time to show.`,
    release_condition: `${markerName} reads back in its optimal range on the recheck, or you clear this follow-up.`,
  };
}

// Create/refresh the scheduled follow-up for a recheck directive the athlete marked
// DONE. No-op (returns null) for a non-recheck directive, a marker-less directive, or a
// compound-marker one. Idempotent by signal_key — a repeated Done just re-dates the
// window rather than piling up rows.
export function scheduleDirectiveRecheck(
  directive: any,
  opts: { asOf?: string } = {}
): AttentionScheduleEntry | null {
  if (!directive) return null;
  const markerName = String(directive.marker ?? "").trim();
  if (!markerName || !isRecheckDirective(directive)) return null;
  const signalKey = directiveRecheckSignalKey(markerName);
  if (!signalKey) return null;
  const label = markerLabel({ name: markerName });
  const horizonDays = parseRecheckHorizonDays(directive.directive) ?? recheckHorizonClassDays(label);
  const checkedAt = toDate(stampLocalDay(directive.status_at) || opts.asOf);
  const reason = `You asked for this ${spokenMarkerName(label)} recheck; it comes back around in about ${Math.max(1, Math.round(horizonDays / 7))} weeks, once a change has had time to show.`;
  return applyAttentionObservation({
    signal_key: signalKey,
    policy: directiveRecheckPolicy(label, horizonDays, reason),
    observation: {
      checked_at: checkedAt,
      status: "active",
      event: "intervention_started",
      source: DIRECTIVE_RECHECK_SOURCE,
      reason,
    },
  });
}

// The mirror of scheduleDirectiveRecheck: a DISMISS on a recheck directive means "not
// relevant", so a follow-up an earlier Done filed for that marker stops coming back.
// No-op for a non-recheck directive (dismissing a lever never cancels a retest).
export function cancelDirectiveRecheck(directive: any): boolean {
  if (!directive) return false;
  const signalKey = directiveRecheckSignalKey(directive.marker);
  if (!signalKey || !isRecheckDirective(directive)) return false;
  if (!getAttentionSchedule(signalKey)) return false;
  deleteAttentionSchedule(signalKey);
  return true;
}

// Heal the same rule on the refresh pass: a directive-recheck row whose marker's most
// recent recheck verdict is a Dismiss is dropped. The verdict is the newest row with a
// user stamp (status_at) — a Done, an acknowledged Done kept in effect, or a Dismiss.
function pruneDismissedDirectiveRechecks(): void {
  const entries = listAttentionBySource(DIRECTIVE_RECHECK_SOURCE, { includeReleased: true });
  if (!entries.length) return;
  const verdict = new Map<string, any>();
  for (const d of listDirectives({ all: true }) as any[]) {
    if (!d?.status_at || !isRecheckDirective(d)) continue;
    const key = directiveRecheckSignalKey(d.marker);
    if (!key) continue;
    const cur = verdict.get(key);
    const rank = (x: any) => `${String(x.status_at)}|${String(x.id).padStart(12, "0")}`;
    if (!cur || rank(d) > rank(cur)) verdict.set(key, d);
  }
  for (const entry of entries) {
    if (verdict.get(entry.signal_key)?.status === "dismissed") deleteAttentionSchedule(entry.signal_key);
  }
}

// Close the loop: when a NEW reading lands for a marker with a scheduled directive
// recheck, record the measurement so the entry advances (clean → toward released, still
// off → another window) instead of staying stuck at its original due date. Called from
// the daily/ingest doctor-loop refresh. Only observes existing entries; never creates.
function refreshDirectiveRecheckAttention(markers: MarkerLike[]): AttentionScheduleEntry[] {
  const entries = listAttentionBySource(DIRECTIVE_RECHECK_SOURCE);
  if (!entries.length) return [];
  const bySignal = new Map<string, MarkerLike>();
  for (const m of markers) {
    const key = directiveRecheckSignalKey(String(m.name ?? m.key ?? ""));
    if (key && !bySignal.has(key)) bySignal.set(key, m);
  }
  const out: AttentionScheduleEntry[] = [];
  for (const entry of entries) {
    const m = bySignal.get(entry.signal_key);
    if (!m) continue;
    const readingDate = markerDate(m);
    // Only when the reading is NEWER than the state driving this entry — otherwise the
    // same reading would be observed on every refresh and never let it settle.
    if (!(readingDate > String(entry.last_checked || ""))) continue;
    const label = markerLabel(m);
    out.push(
      applyAttentionObservation({
        signal_key: entry.signal_key,
        policy: directiveRecheckPolicy(label, recheckHorizonClassDays(label)),
        observation: {
          checked_at: readingDate,
          status: markerStatus(m),
          event: "measurement",
          source: DIRECTIVE_RECHECK_SOURCE,
        },
      })
    );
  }
  return out;
}

export type DirectiveRecheckTier = AttentionTier;

export interface DirectiveRecheckAnnotation {
  scheduled: true;
  signal_key: string;
  next_due: string | null;
  due: boolean; // the recheck window is open as of the read
  tier: AttentionTier;
  when_text: string; // calm plain-language state for the UI
}

// The scheduled-recheck state for one directive (null when nothing is scheduled or it
// has already been released). Lets the /directives surfaces render "scheduled — comes
// back around <date>" without re-deriving the attention internals.
export function directiveRecheckState(
  directive: any,
  asOf: string = todayISO()
): DirectiveRecheckAnnotation | null {
  const markerName = String(directive?.marker ?? "").trim();
  if (!markerName) return null;
  const signalKey = directiveRecheckSignalKey(markerName);
  if (!signalKey) return null;
  const entry = getAttentionSchedule(signalKey);
  if (!entry || entry.tier === "released" || !entry.next_due) return null;
  const due = String(entry.next_due) <= toDate(asOf);
  return {
    scheduled: true,
    signal_key: signalKey,
    next_due: entry.next_due,
    due,
    tier: entry.tier,
    when_text: due ? "recheck window is open" : "recheck scheduled",
  };
}

// Annotate a directive list with each row's scheduled-recheck state (a `recheck` key on
// the rows that have one; others pass through untouched). Additive to whatever freshness
// annotation ran before it, so REST + MCP can share the same enriched shape.
export function annotateDirectiveRecheck<T extends { marker?: unknown }>(
  directives: T[],
  asOf: string = todayISO()
): Array<T & { recheck?: DirectiveRecheckAnnotation }> {
  return (Array.isArray(directives) ? directives : []).map((d) => {
    const recheck = directiveRecheckState(d, asOf);
    return recheck ? { ...d, recheck } : d;
  });
}

function latestDexaDate(markers: MarkerLike[]): string | null {
  let latest: string | null = null;
  for (const marker of markers) {
    const name = lc(marker.name);
    const looksDexa =
      marker.latest?.kind === "dexa" ||
      marker.points?.some((p) => p.kind === "dexa") ||
      /\b(dexa|visceral|almi|ffmi|bmd|t-score|z-score)\b/.test(name);
    if (!looksDexa) continue;
    const date = markerDate(marker);
    if (!latest || date > latest) latest = date;
  }
  return latest;
}

function applyDexaAttention(markers: MarkerLike[]): AttentionScheduleEntry | null {
  const date = latestDexaDate(markers);
  if (!date) return null;
  const bodyFat = markers.find((m) => lc(markerLabel(m)) === "body fat" || /\bbody fat\b/.test(lc(m.name)));
  const spec = policyForLabel("Body fat");
  if (!spec) return null;
  const status = bodyFat ? markerStatus(bodyFat) : "normal";
  return applyAttentionObservation({
    signal_key: "dexa:body-composition",
    policy: cadencePolicy(spec),
    observation: {
      checked_at: date,
      status,
      source: "dexa",
      reason:
        status === "flagged" || status === "active"
          ? DEXA_RECHECK_REASON
          : undefined,
    },
  });
}

function parseWhenDays(text: unknown): number | null {
  const s = lc(text);
  if (!s) return null;
  const range = s.match(/(\d{1,2})\s*[-–]\s*(\d{1,2})\s*(week|weeks|wk|wks|month|months|mo|mos)\b/);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    const unit = range[3];
    const mid = Math.round((a + b) / 2);
    return /mo/.test(unit) || /month/.test(unit) ? mid * 30 : mid * 7;
  }
  const single = s.match(/\b(?:in\s*)?(\d{1,2})\s*(week|weeks|wk|wks|month|months|mo|mos)\b/);
  if (single) {
    const n = Number(single[1]);
    const unit = single[2];
    return /mo/.test(unit) || /month/.test(unit) ? n * 30 : n * 7;
  }
  if (/\bannual|yearly|1 year|12 months\b/.test(s)) return 365;
  if (/\bquarter|3 months|90 days\b/.test(s)) return 90;
  return null;
}

// Whole-word only: a bare substring read "fasting lipids" as an AST recheck ("ast"
// inside "fasting") and "environment" as an iron one. A label ending in a letter may
// still be followed by a digit ("vitamin D3" is a vitamin D recheck); one ending in a
// digit may not ("B1" never fires inside "B12").
function labelsInText(text: string): string[] {
  const out: string[] = [];
  const hay = lc(text).replace(/[()]/g, "");
  for (const spec of POLICY_SPECS) {
    for (const label of spec.labels) {
      const plain = lc(label).replace(/[()]/g, "");
      const needle = plain.replace(/[.*+?^${}|[\]\\]/g, "\\$&");
      const tail = /[a-z]$/.test(plain) ? "(?![a-z])" : "(?![a-z0-9])";
      if (new RegExp(`(?<![a-z0-9])${needle}${tail}`).test(hay)) out.push(label);
    }
  }
  if (/\bdexa|body comp|body composition\b/i.test(text)) out.push("Body fat");
  return [...new Set(out)];
}

// Newest reading date per marker slug (the same slug the cadence and review rows use).
function newestReadingBySlug(markers: MarkerLike[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of markers) {
    const key = markerSignalKey(m);
    if (!key) continue;
    const slug = key.slice("marker:".length);
    const date = String(m.latest?.date ?? m.points?.at(-1)?.date ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (!out.has(slug) || date > String(out.get(slug))) out.set(slug, date);
  }
  return out;
}

// File the LATEST review's follow-ups, and retire every other review-followup row.
// A follow-up is an episode, not a standing cadence: once a newer review has spoken, or
// a reading newer than the review has answered it, the row is over. Left in place it
// never advanced again (nothing re-observes it), so each review's wording piled up as
// one more overdue "recheck vitamin D" beside the marker's own cadence.
function applyReviewFollowups(markers: MarkerLike[]): AttentionScheduleEntry[] {
  const review = getLatestHealthReview() as any;
  const parsed = review?.parsed;
  const followups = Array.isArray(parsed?.followups) ? parsed.followups : [];
  const created = stampLocalDay(review?.created_at);
  const checkedAt = /^\d{4}-\d{2}-\d{2}$/.test(created) ? created : todayISO();
  const answered = newestReadingBySlug(markers);
  const kept = new Set<string>();
  const out: AttentionScheduleEntry[] = [];
  for (const f of followups) {
    const what = String(f?.what ?? "").replace(/\s+/g, " ").trim();
    if (!what || !/\b(retest|recheck|repeat|draw|labs?|dexa|scan)\b/i.test(what)) continue;
    const labels = labelsInText(`${what} ${f?.when ?? ""}`);
    const days = parseWhenDays(f?.when) ?? parseWhenDays(what);
    for (const label of labels.length ? labels : ["lab follow-up"]) {
      const signalKey = `review-followup:${signalSlug(label)}:${signalSlug(what)}`;
      // The retest already happened: a reading newer than the review answers it, and the
      // marker's own cadence carries on from that reading.
      const reading = labels.length ? answered.get(signalSlug(label)) : undefined;
      if (reading && reading > checkedAt) continue;
      const spec = policyForLabel(label) ?? {
        signalClass: "review-followup",
        labels: [label],
        activeDays: days ?? 84,
        confirmingDays: 84,
        surveillanceInitialDays: 180,
        surveillanceMaxDays: 365,
        reason: REVIEW_FOLLOWUP_REASON,
        release: "The review follow-up has been completed or superseded by newer data.",
      };
      const policy = cadencePolicy({ ...spec, activeDays: days ?? spec.activeDays }, `Health review follow-up: ${what}${f?.when ? ` (${f.when})` : ""}.`);
      kept.add(signalKey);
      out.push(applyAttentionObservation({
        signal_key: signalKey,
        policy,
        observation: {
          checked_at: checkedAt,
          status: "active",
          source: "health_review",
          reason: policy.reason,
        },
      }));
    }
  }
  for (const entry of listAttentionByKeyPrefix("review-followup:", { includeReleased: true })) {
    if (!kept.has(entry.signal_key)) deleteAttentionSchedule(entry.signal_key);
  }
  return out;
}

function markerKeysOnFile(markers: MarkerLike[]): Set<string> {
  const keys = new Set<string>();
  for (const marker of markers) {
    const name = String(marker.name ?? marker.key ?? "");
    if (!name) continue;
    keys.add(lc(name));
    keys.add(lc(marker.key));
    keys.add(lc(canonicalMarker(name).name));
    keys.add(lc(canonicalMarker(name).key));
    const zone = matchOptimalZone(name);
    if (zone) keys.add(lc(zone.label));
  }
  return keys;
}

function hasAny(keys: Set<string>, labels: string[]): boolean {
  return labels.some((label) => keys.has(lc(label)) || keys.has(lc(canonicalMarker(label).name)) || keys.has(lc(canonicalMarker(label).key)));
}

export function recommendedPanel(): MissingWorkupItem[] {
  const { markers } = getMarkerHistory() as { markers: MarkerLike[] };
  const keys = markerKeysOnFile(markers);
  const hasDexa = latestDexaDate(markers) != null;
  return MISSING_PANEL.filter((item) => {
    if (item.key === "thyroid-axis") return !hasAny(keys, ["TSH", "Free T4", "Free T3"]);
    if (item.key === "dexa-body-composition") return !hasDexa;
    if (item.key === "fasting-insulin") return !hasAny(keys, ["Fasting insulin", "Insulin"]);
    if (item.key === "urine-acr") return !hasAny(keys, ["Urine albumin/creatinine ratio", "Albumin/Creatinine Ratio", "UACR"]);
    return !hasAny(keys, [item.label]);
  });
}

// ONE reading per attention signal: the newest comparable one. Several series can fold
// onto one signal (LDL-C calculated and direct), and applyMarkerAttention PERSISTS each
// observation — so without this pick the series processed last won the schedule, and an
// older or different analyte could reset a live retest to "clean now".
function newestMarkerPerSignal(markers: MarkerLike[]): MarkerLike[] {
  const best = new Map<string, MarkerLike>();
  const rank = (m: MarkerLike) => `${m.latest?.unit_mismatch ? 0 : 1}|${markerDate(m)}`;
  for (const marker of markers) {
    const key = markerSignalKey(marker);
    if (!key) continue; // no recheck policy → applyMarkerAttention would file nothing
    const cur = best.get(key);
    if (!cur || rank(marker) > rank(cur)) best.set(key, marker);
  }
  return [...best.values()];
}

export function refreshDoctorLoopAttention(): AttentionScheduleEntry[] {
  // A draw that measured a derivable marker's components (TC + HDL) is a check of the
  // derived marker too (non-HDL-C) — doctor-loop-derived.ts, the one place that says so.
  const markers = withDerivedReadings((getMarkerHistory() as { markers: MarkerLike[] }).markers);
  const activeMarkers = activeDirectiveMarkers();
  const out: AttentionScheduleEntry[] = [];
  const seen = new Set<string>();
  for (const marker of newestMarkerPerSignal(markers)) {
    const entry = applyMarkerAttention(marker, activeMarkers);
    if (!entry || seen.has(entry.signal_key)) continue;
    seen.add(entry.signal_key);
    out.push(entry);
  }
  const dexa = applyDexaAttention(markers);
  if (dexa && !seen.has(dexa.signal_key)) out.push(dexa);
  for (const entry of applyReviewFollowups(markers)) {
    if (seen.has(entry.signal_key)) continue;
    seen.add(entry.signal_key);
    out.push(entry);
  }
  // Close the doctor loop on directive-sourced rechecks: a fresh reading for a marker
  // the athlete scheduled a recheck for advances that entry (toward released when clean).
  // A recheck the athlete has since dismissed is dropped first, so it never comes back.
  pruneDismissedDirectiveRechecks();
  for (const entry of refreshDirectiveRecheckAttention(markers)) {
    if (seen.has(entry.signal_key)) continue;
    seen.add(entry.signal_key);
    out.push(entry);
  }
  return out;
}

// Display name for a marker slug: the recheck policy's own label when the slug is one
// of ours, else the marker on file that files under that slug, else null.
function slugLabelResolver(markers: MarkerLike[]): (slug: string) => string | null {
  const bySlug = new Map<string, string>();
  for (const spec of POLICY_SPECS) {
    for (const label of spec.labels) if (!bySlug.has(signalSlug(label))) bySlug.set(signalSlug(label), label);
  }
  for (const m of markers) {
    const name = String(m.name ?? m.key ?? "").trim();
    if (!name) continue;
    const label = markerLabel(m);
    const slug = signalSlug(label);
    if (!bySlug.has(slug)) bySlug.set(slug, label);
  }
  return (slug: string) => bySlug.get(slug) ?? null;
}

// Every open doctor-loop follow-up ONCE, soonest first. Read-only over the persisted
// schedule (the refresh pass owns the writes); see doctor-loop-items.ts for the fold.
export function doctorLoopItems(opts: { asOf?: string; markers?: MarkerLike[] } = {}): DoctorLoopItem[] {
  const asOf = toDate(opts.asOf);
  const markers = opts.markers ?? (getMarkerHistory() as { markers: MarkerLike[] }).markers;
  const rows = [
    ...listAttentionSchedule({ domain: "health", limit: 500 }),
    ...listAttentionSchedule({ domain: "body", limit: 100 }),
  ].filter((entry) => isDoctorLoopSignal(entry.signal_key));
  return collapseDoctorLoop(rows, { asOf, labelForSlug: slugLabelResolver(markers ?? []) });
}

export function doctorLoopRead(opts: { refresh?: boolean; asOf?: string } = {}): DoctorLoopRead {
  if (opts.refresh) refreshDoctorLoopAttention();
  const attention = doctorLoopItems({ asOf: opts.asOf });
  return {
    attention,
    due: attention.filter((item) => item.due),
    missing_workup: recommendedPanel(),
    frame: "Informational, not medical advice. Rechecks are gathered into a few calm checkups; fully normal, stable signals are allowed to go quiet until new data, symptoms, a goal change, or a question brings them back.",
  };
}

// ---------- the loop, spoken to a person ----------
//
// A marker cadence row's stored reason opens on one status clause that merges the lab's
// range with the optimal band ("<marker> is outside its optimal/lab range; …" or "… is
// under an active follow-up lever; …"). That register stays as it is for the coach and
// the MCP loop; a person reads the policy sentence behind it, and the status as the one
// or two facts that actually hold — the lab's range and the optimal band, never merged.
const LOOP_STATUS_CLAUSE = /^[^;]{1,160}? is (?:outside its optimal\/lab range|under an active follow-up lever);\s*/i;

/** The stored reason without its merged status clause: the plain policy sentence. */
export function loopPolicySentence(reason: unknown): string {
  const sentence = String(reason ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(LOOP_STATUS_CLAUSE, "");
  return sentence === LEGACY_DEXA_RECHECK_REASON ? DEXA_RECHECK_REASON : sentence;
}

type Side = "above" | "below";

interface MarkerFacts {
  name: string;
  lab: ReturnType<typeof labRangeRead>;
  optimal: Side | null;
}

// Variant sets, rotated by day and follow-up (pickDayVariant) so one standing recheck
// never prints the same sentence every morning. `{m}` is the spoken marker name, `{s}`
// the lab's side word (high / low), `{o}` above / below.
const LAB_FLAG_LINES = ["The lab flagged your last {m} {s}.", "Your last {m} came back flagged {s} by the lab."];
const LAB_FLAG_NO_SIDE_LINES = ["The lab flagged your last {m}.", "Your last {m} came back with a flag from the lab."];
const LAB_PRINTED_LINES = [
  "Your last {m} came back {o} the range the lab printed.",
  "Your last {m} sat {o} the lab's own range.",
];
const OPTIMAL_ALSO_LINES = ["It also sits {o} its optimal range.", "Separately, it is {o} its optimal range."];
const OPTIMAL_WITHIN_LAB_LINES = [
  "Your last {m} was inside the lab's range, and {o} its optimal range.",
  "The lab had no complaint about your last {m}; it sits {o} its optimal range.",
];
const OPTIMAL_ONLY_LINES = ["Your last {m} sits {o} its optimal range.", "Your last {m} was {o} its optimal range."];
const LEVER_LINES = ["You have a plan working on {m} right now.", "There is a plan in motion for {m}."];

function fill(line: string, v: { m?: string; s?: string; o?: string }): string {
  return line
    .replace("{m}", v.m ?? "")
    .replace("{s}", v.s ?? "")
    .replace("{o}", v.o ?? "");
}

function readerProfile(): { sex: string | null; age: number | null } | null {
  try {
    const p = getProfile() as any;
    return p ? { sex: p.sex ?? null, age: p.age ?? null } : null;
  } catch {
    return null;
  }
}

// The two facts about one reading: where it sits against the LAB's range (the one rule,
// src/repo/lab-range.ts) and, separately, against a trustworthy optimal band.
function markerFacts(marker: MarkerLike, label: string, profile: ReturnType<typeof readerProfile>): MarkerFacts {
  const lab = labRangeRead(marker);
  let optimal: Side | null = null;
  const value = numericLatest(marker);
  const zone = matchOptimalZone(String(marker.name ?? ""), profile as any);
  if (zone && value != null && !marker.latest?.unit_mismatch && optimalTrustworthy(String(marker.name ?? ""), value)) {
    if (optimalDistance(value, zone) > 0) optimal = value > zone.optimal[1] ? "above" : value < zone.optimal[0] ? "below" : null;
  }
  return { name: spokenMarkerName(label), lab, optimal };
}

function factsSentence(f: MarkerFacts, pick: (lines: string[]) => string): string | null {
  const parts: string[] = [];
  if (f.lab.state === "out") {
    const side = f.lab.side;
    if (f.lab.basis === "printed_range" && side)
      parts.push(fill(pick(LAB_PRINTED_LINES), { m: f.name, o: side === "high" ? "above" : "below" }));
    else if (side) parts.push(fill(pick(LAB_FLAG_LINES), { m: f.name, s: side }));
    else parts.push(fill(pick(LAB_FLAG_NO_SIDE_LINES), { m: f.name }));
    if (f.optimal) parts.push(fill(pick(OPTIMAL_ALSO_LINES), { o: f.optimal }));
  } else if (f.optimal) {
    const lines = f.lab.state === "within" ? OPTIMAL_WITHIN_LAB_LINES : OPTIMAL_ONLY_LINES;
    parts.push(fill(pick(lines), { m: f.name, o: f.optimal }));
  }
  return parts.length ? parts.join(" ") : null;
}

/**
 * The athlete-facing "why" for one doctor-loop follow-up. A lab follow-up says which
 * fact holds for the first of its markers that is off — the lab's range, the optimal
 * band, or both as two sentences — or that a plan is working on it, then the plain
 * policy sentence. Every other follow-up speaks its stored reason without the merged
 * status clause. Deterministic for a date; informational, never medical advice.
 */
export function spokenLoopReason(
  item: DoctorLoopItem,
  opts: { markers?: MarkerLike[]; asOf?: string } = {}
): string {
  const policy = loopPolicySentence(item.reason);
  if (item.kind !== "lab") return policy;
  const asOf = toDate(opts.asOf);
  const markers = withDerivedReadings(
    opts.markers ?? (getMarkerHistory() as { markers: MarkerLike[] }).markers ?? []
  );
  // One reading per label: the comparable, newest series (the rule the refresh pass
  // files the cadence by — newestMarkerPerSignal).
  const byLabel = new Map<string, MarkerLike>();
  const rank = (m: MarkerLike) => `${m.latest?.unit_mismatch ? 0 : 1}|${markerDate(m)}`;
  for (const m of markers) {
    const key = lc(markerLabel(m));
    const cur = key ? byLabel.get(key) : undefined;
    if (key && (!cur || rank(m) > rank(cur))) byLabel.set(key, m);
  }
  const pick = (lines: string[]) => pickDayVariant(lines, asOf, `doctor-loop:why:${item.key}`);
  const profile = readerProfile();
  const covered = item.markers.length ? item.markers : [item.label];
  let status: string | null = null;
  for (const label of covered) {
    const m = byLabel.get(lc(label));
    if (!m) continue;
    status = factsSentence(markerFacts(m, label, profile), pick);
    if (status) break;
  }
  if (!status) {
    const active = activeDirectiveMarkers();
    const lever = covered.find((label) => hasActiveDirective(label, active));
    if (lever) status = fill(pick(LEVER_LINES), { m: spokenMarkerName(lever) });
  }
  // A cadence row's reason is only the policy once its status clause is gone; a
  // directive recheck or review row already speaks for itself.
  const spec = policyForLabel(covered[0] ?? "");
  const tail = item.signal_key.startsWith("marker:") && spec ? spec.reason : policy;
  return [status, tail].filter(Boolean).join(" ");
}
