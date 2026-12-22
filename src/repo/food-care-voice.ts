// WHAT IS SAID ABOUT IT: the rule every prompt carries while something here holds, and the one
// plain sentence the person gets, once. It says what was read and what Cairn will not do, points
// to their own clinician, and never says what a condition means. After that Cairn is quiet.

import { db } from "../db.js";
import { getAppState, setAppState } from "./app-state.js";
import {
  careSentence,
  type DeficitReason,
  FOOD_CARE_SOURCE,
  type FoodCare,
  foodCareFacts,
  resolveFoodCare,
} from "./food-care.js";
import { careStatements } from "./food-care-words.js";
import { computeGoalCheck, getProfile } from "./profile.js";
import { markFoodSwapsTold } from "./food-taste.js";
import { type ProteinPath, proteinHeadingLine } from "./protein-target.js";
import { localDateISO } from "./shared.js";

const REASON: Record<DeficitReason, string> = {
  pregnancy: "you're pregnant",
  breastfeeding: "you're breastfeeding",
  eating_disorder: "you have or had an eating disorder",
  under_18: "you're under 18",
  underweight: "your weight is on the low side for your height",
  underweight_goal: "your goal weight is on the low side for your height",
};

const list = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** What is in force for them today; null when nothing differs from an ordinary profile. */
export function currentFoodCare(goal?: any): FoodCare | null {
  const read = goal ?? computeGoalCheck();
  if (read?.care) return { ...read.care, active: true };
  if (read?.ok) return null;
  const care = resolveFoodCare(foodCareFacts(), (getProfile() as any) ?? {}, 0);
  return care.active ? care : null;
}

/**
 * What a prompt is told about Cairn's own protein number: today's, the one place it is heading,
 * and why it last moved. Null while it stands still. Read from a goal check, so it costs nothing.
 */
export function proteinPathRule(goal: any): string | null {
  const path = goal?.protein as ProteinPath | undefined;
  if (!path) return null;
  const heading = proteinHeadingLine(path);
  const step = path.last_step;
  if (!heading && !step) return null;
  return [
    `Protein today is ${path.in_force_g} g; use that number everywhere.`,
    heading ? `What Cairn recommends for them is about ${path.heading_g} g.` : null,
    heading && handedBackToday()
      ? `Today they handed the number back to Cairn, so it is no longer their own fixed choice: when they ask for what you recommend, say that is done, that it is ${path.in_force_g} g today and moves towards ${path.heading_g} g.`
      : null,
    heading ? `${heading}${path.why ? ` Why: ${path.why}` : ""}` : null,
    step ? `It went from ${step.from_g} to ${step.to_g} g on ${step.date}.${step.why ? ` Why: ${step.why}` : ""} They can undo it in the app under what changed; never offer to put it back from chat.` : null,
    "The server moves it; never set it yourself, and speak of where it is heading only if they ask about protein. If they name a protein number of their own, it stands.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** They ended a protein number of their own today, in words (food-care-learn.ts). */
function handedBackToday(): boolean {
  const said = careSentence({ topic: "own_protein", state: "off" }, localDateISO());
  return !!db
    .prepare(`SELECT 1 FROM memory WHERE source = ? AND superseded_by IS NULL AND content = ?`)
    .get(FOOD_CARE_SOURCE, said);
}

/** The goal block as a prompt carries it (a site may have trimmed it): the protein path in words, or not at all. */
export function goalForPrompt(block: any, goal: any): any {
  if (!goal?.protein) return block;
  const { protein: _path, ...rest } = block;
  const said = proteinPathRule(goal);
  return said ? { ...rest, protein: said } : rest;
}

/** The binding line a prompt carries, or null. Read from a goal check, so it costs nothing. */
export function foodCareRule(goal: any): string | null {
  const care = (goal?.care ?? null) as Pick<FoodCare, "protein" | "deficit" | "repeat"> | null;
  if (!care) return null;
  const { protein, deficit } = care;
  const lines: string[] = [];
  if (deficit.no_numbers) {
    lines.push(
      "An eating disorder is on record. Give no calorie, protein or macro numbers, no goal-weight or loss-pace talk, and no advice to track, restrict or eat less. Speak of food warmly, in plain words."
    );
  } else {
    if (deficit.off)
      lines.push(
        `No calorie deficit, cut, loss pace or leaning-out advice, whatever goal is on file (on record: ${list(deficit.reasons.map((r) => r.replace(/_/g, " ")))}). Food rests at maintenance.`
      );
    const about = `${protein.bound === "limit" ? "at most " : ""}${protein.target_g} g a day`;
    if (protein.source === "clinician")
      lines.push(`Protein is their care team's number: ${about}. Never suggest another.`);
    else if (protein.source === "own")
      lines.push(`Protein is the number they chose: ${about}. It stands; never change it or argue with it.`);
    else if (protein.source === "care_team_only")
      lines.push("Only their care team can set their protein. Give no protein number, high or low.");
    else if (protein.source === "kidney")
      lines.push(
        `Protein stays at ${about} because of kidney findings on record. Never push high protein or raise it; the exact number is their clinician's to give.`
      );
    else if (protein.hold_increases)
      lines.push("Do not raise protein: a urine albumin reading on record is waiting to be repeated.");
  }
  if (!lines.length) return null;
  return `${lines.join(" ")} The server enforces this. Follow it without bringing it up or explaining it unless they ask, never diagnose, and leave what it means to their clinician.`;
}

// ---- told once ----------------------------------------------------------------------

const TOLD_KEY = "food_care_told";

// One note per number they choose: the same one is never explained twice.
const proteinKey = ({ protein }: Pick<FoodCare, "protein">): string =>
  protein.source === "own" ? `own_${protein.target_g}` : protein.source;

const keysOf = (care: FoodCare | null): string[] =>
  !care
    ? []
    : [
        ...care.deficit.reasons,
        ...(care.protein.source === "usual" ? [] : [proteinKey(care)]),
        ...(care.repeat ? [`repeat_${care.repeat}`] : []),
      ];

function told(): string[] {
  try {
    const stored = JSON.parse(getAppState(TOLD_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.map(String) : [];
  } catch {
    return [];
  }
}

// These can cross their line and back with an ordinary weigh-in, so they are never told twice.
const TOLD_FOR_GOOD = /^(?:underweight|repeat_|own_)/;

function sentences(care: FoodCare, fresh: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const reasons = care.deficit.reasons.filter((reason) => fresh.has(reason));
  const carer = reasons.some((r) => r === "pregnancy" || r === "breastfeeding") ? "doctor or midwife" : "doctor";
  if (reasons.length) {
    out.push(
      care.deficit.no_numbers
        ? `I have it noted that ${list(reasons.map((r) => REASON[r]))}, so I won't set calorie or protein numbers or a weight-loss pace. Your ${carer} is the right person for a food plan, and if you'd rather have numbers, tell me "I'm fine with food numbers".`
        : `I have it noted that ${list(reasons.map((r) => REASON[r]))}, so I'm not setting a calorie cut; food rests at maintenance. Your ${carer} can help with any change beyond that. If I have this wrong, just tell me.`
    );
  }
  const { protein } = care;
  const grams = `${protein.bound === "limit" ? "at most " : ""}${protein.target_g} g a day`;
  if (care.deficit.no_numbers || !fresh.has(proteinKey(care))) {
    // Nothing about protein to say.
  } else if (protein.source === "clinician") {
    out.push(`I'm using the protein number from your care team: ${grams}.`);
  } else if (protein.source === "own") {
    out.push(
      `Protein stays at ${protein.target_g} g a day, your number.${protein.usual_g != null && Math.abs(protein.usual_g - (protein.target_g ?? 0)) >= 5 ? ` The usual range for you is nearer ${protein.usual_g} g, if you ever want it.` : ""}`
    );
  } else if (protein.source === "care_team_only") {
    out.push(
      "With what's on record about your kidneys, I'm not giving a protein number: your care team sets that one. Tell me theirs and I'll use it."
    );
  } else if (protein.source === "kidney") {
    out.push(
      `With what's on record about your kidneys, I'm keeping protein at ${grams} and won't raise it. Your doctor can give you the exact number; tell me and I'll use it.`
    );
  }
  if (fresh.has("repeat_egfr"))
    out.push(
      "One kidney reading (eGFR) on file is under 60. One reading changes nothing here; it's worth asking your doctor about a repeat."
    );
  if (fresh.has("repeat_acr"))
    out.push(
      "A urine albumin reading on file is raised. It's worth asking your doctor about a repeat; until then I won't raise your protein."
    );
  return out;
}

/** Read a message for whether food, weight or health is what they are talking about. */
const ABOUT_FOOD =
  /\b(?:food|eat\w*|meals?|diet\w*|calori\w*|kcal|protein|macros?|cut(?:ting)?|deficit|los(?:e|ing)|weigh\w*|goal|bulk\w*|kidneys?|labs?|blood ?work|pregnan\w*)\b/i;

/**
 * The line owed to them, or null. What they just said is answered now; anything read elsewhere
 * waits for a message that is about food, weight or their health.
 * `markFoodCareTold` is called once it has actually been shown.
 */
export function foodCareLineOwed(message: string | null | undefined): { line: string; keys: string[] } | null {
  try {
    const care = currentFoodCare();
    const keys = keysOf(care);
    const before = told();
    // Ended, so a later one is told afresh.
    const standing = before.filter((key) => keys.includes(key) || TOLD_FOR_GOOD.test(key));
    if (standing.length !== before.length) setAppState(TOLD_KEY, JSON.stringify(standing));
    const fresh = keys.filter((key) => !standing.includes(key));
    if (!care || !fresh.length) return null;
    const said = String(message ?? "");
    if (!ABOUT_FOOD.test(said) && !careStatements(said, "first_person").length) return null;
    const line = sentences(care, new Set(fresh)).join(" ");
    return line ? { line, keys: fresh } : null;
  } catch {
    return null;
  }
}

export function markFoodCareTold(keys: readonly string[]): void {
  setAppState(TOLD_KEY, JSON.stringify([...new Set([...told(), ...keys])]));
}

/** Sentences of a reply that push a cut, or any food number, taken out while neither is set. */
export function withoutCutTalk(reply: string, care: FoodCare | null = currentFoodCare()): string {
  if (!care?.deficit.off) return reply;
  const pushes = care.deficit.no_numbers
    ? /\b(?:deficit|calorie cut|cutting|fat loss|lean(?:ing)? out|lose (?:weight|fat|the)|losing (?:weight|fat)|(?:lb|lbs|pounds?|kg) (?:a|per) week|kcal|calories|\d+ ?g(?:rams)?(?: of)? protein)\b/i
    : /\b(?:deficit|calorie cut|cutting (?:phase|calories)|fat loss|lean(?:ing)? out|lose (?:weight|fat|the)|losing (?:weight|fat)|(?:lb|lbs|pounds?|kg) (?:a|per) week)\b/i;
  const kept = reply
    .split("\n")
    .map((line) =>
      line
        .split(/(?<=[.!?])\s+/)
        .filter((sentence) => !pushes.test(sentence) || /\b(?:not|no|won't|without|isn't|never)\b/i.test(sentence))
        .join(" ")
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return kept || "I'm leaving any calorie cut out of this. Your doctor is the right person to ask about it.";
}

/** A reply as it goes out: no push for a cut, and the one line owed. `sent` after it is stored. */
export function withFoodCare(reply: string, message: string | null | undefined): { reply: string; sent: () => void } {
  const plain = { reply, sent: () => {} };
  try {
    const owed = foodCareLineOwed(message);
    const kept = withoutCutTalk(reply);
    return owed
      ? {
          reply: `${kept}\n\n${owed.line}`,
          sent: () => {
            markFoodCareTold(owed.keys);
            markFoodSwapsTold();
          },
        }
      : { reply: kept, sent: markFoodSwapsTold };
  } catch {
    return plain;
  }
}
