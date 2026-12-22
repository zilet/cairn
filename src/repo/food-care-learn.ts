// KEEPING WHAT A PERSON SAID ABOUT THE THINGS THAT CHANGE THEIR FOOD TARGETS.
//
// food-care-words.ts reads a sentence, this files it, food-care.ts answers from it. Everything
// lands in stores that already exist: an allergy in `profile.allergies` (where the meal and idea
// guards read it), an age in `profile.age`, the rest as one live, dated `memory` row per topic,
// visible and deletable in what Cairn remembers. Nothing is ever asked.
//
//   - A "no longer" or "I'm not" acts only on something that is on record.
//   - A newer statement replaces the older one; the older row is kept as superseded.
//   - Nothing said here is logged: a failure is reported by topic, never by words.

import { db } from "../db.js";
import { log } from "../log.js";
import { careSentence, deficitOff, FOOD_CARE_SOURCE, type FoodCareFacts, foodCareFacts, readCareRow } from "./food-care.js";
import { type CareStatement, type CareTopic, careStatements, lastCareStatements, takesOurProtein } from "./food-care-words.js";
import { learnFoodTaste } from "./food-taste.js";
import { computeGoalCheck, getProfile, setProfile } from "./profile.js";
import { deriveDirectives } from "./propagation.js";
import { invalidateDayRead } from "./day-read-cache.js";
import { LB_PER_KG, localDateISO } from "./shared.js";

export interface LearnedCare {
  topic: CareTopic;
  state: "on" | "off";
}

const ON_RECORD: Partial<Record<CareTopic, (facts: FoodCareFacts) => boolean>> = {
  pregnancy: (f) => f.pregnancy,
  breastfeeding: (f) => f.breastfeeding,
  eating_disorder: (f) => f.eating_disorder,
  food_numbers: (f) => f.eating_disorder && f.food_numbers_fine,
  ckd: (f) => f.ckd,
  dialysis: (f) => f.dialysis,
  clinician_protein: (f) => f.clinician_protein != null,
  own_protein: (f) => f.own_protein != null,
};

function liveRows(topic: CareTopic): { id: number; content: string; date: string }[] {
  const rows = db
    .prepare(`SELECT id, content FROM memory WHERE source = ? AND superseded_by IS NULL ORDER BY id`)
    .all(FOOD_CARE_SOURCE) as any[];
  return rows.flatMap((row) => {
    const read = readCareRow(String(row.content));
    return read?.topic === topic ? [{ id: Number(row.id), content: String(row.content), date: read.date }] : [];
  });
}

const withoutDate = (sentence: string): string => sentence.replace(/ \(said [\d-]+\)\.$/, "");

// Written directly, not through addMemory: its near-duplicate fold would merge "Pregnant" into
// "Not pregnant" and keep the wrong one.
function file(statement: CareStatement, date: string): boolean {
  const sentence = careSentence(statement, date);
  if (!sentence) return false;
  const live = liveRows(statement.topic);
  // Something said about an earlier day never overrules what was said since.
  if (live.some((row) => row.date > date)) return false;
  const same = live.find((row) => withoutDate(row.content) === withoutDate(sentence));
  // "14 weeks" counts from the day it was said, so a repeat of it keeps its first date, unless
  // the first has run out since (a later pregnancy) or something newer overruled it.
  if (same && (ON_RECORD[statement.topic]?.(foodCareFacts(date)) ?? true) === (statement.state === "on")) return false;
  const id = Number(
    db
      .prepare(`INSERT INTO memory (content, kind, source, confidence) VALUES (?, 'constraint', ?, 5)`)
      .run(sentence, FOOD_CARE_SOURCE).lastInsertRowid
  );
  for (const row of live)
    db.prepare(`UPDATE memory SET superseded_by = ?, updated_at = datetime('now') WHERE id = ?`).run(id, row.id);
  return true;
}

/** Add what they are allergic to to what is on file. Nothing already there is ever dropped here. */
export function allergiesWith(more: unknown): string {
  const stored = allergyList((getProfile() as any)?.allergies);
  const fresh = allergyList(more).filter((food) => !stored.some((item) => foodWord(item) === foodWord(food)));
  return [...stored, ...fresh].join(", ");
}

const allergyList = (text: unknown): string[] =>
  String(text ?? "")
    .split(/[,;\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
const foodWord = (item: string): string => item.toLowerCase().replace(/(?:es|s)$/, "");

function fileAllergy(statement: CareStatement): boolean {
  const stored = allergyList((getProfile() as any)?.allergies);
  const said = statement.foods ?? [];
  const next =
    statement.state === "on"
      ? [...stored, ...said.filter((food) => !stored.some((item) => foodWord(item) === foodWord(food)))]
      : stored.filter((item) => !said.some((food) => foodWord(food) === foodWord(item)));
  if (next.length === stored.length) return false;
  setProfile({ allergies: next.join(", ") });
  return true;
}

function fileAge(statement: CareStatement): boolean {
  const age = statement.age;
  const stored = Number((getProfile() as any)?.age) || null;
  if (age == null || age === stored) return false;
  // Only where it decides something: no age on file, or one side of 18 against the other.
  if (stored != null && (statement.soft || (stored >= 18 && age >= 18))) return false;
  setProfile({ age });
  return true;
}

/** The protein Cairn would give with no clinician's number and no choice of theirs. */
export function usualProteinG(): number | null {
  const goal: any = computeGoalCheck();
  const g = goal?.care?.protein ? goal.care.protein.usual_g : goal?.recommended?.protein_g;
  return Number(g) > 0 ? Number(g) : null;
}

/**
 * A protein number they stated for themselves. It is kept and stands, higher or lower than
 * Cairn's own. While kidneys, a clinician or a deficit that is off decide, only a lower one is:
 * at or above theirs there is nothing to hold, and an earlier lower choice is over.
 */
export function recordOwnProtein(
  protein: NonNullable<CareStatement["protein"]>,
  date: string = localDateISO()
): boolean {
  if (protein.bound === "minimum") return false;
  const kg = Number((getProfile() as any)?.weight_lb) / LB_PER_KG;
  const grams = protein.g_per_day ?? (protein.g_per_kg != null && kg > 0 ? protein.g_per_kg * kg : null);
  const facts = foodCareFacts(date);
  const theirs = facts.ckd || facts.dialysis || facts.kidney_labs === "persistent" || facts.clinician_protein != null;
  const usual = theirs || deficitOff(date) ? usualProteinG() : null;
  if (grams != null && usual != null && grams >= usual)
    return facts.own_protein ? file({ topic: "own_protein", state: "off" }, date) : false;
  return file({ topic: "own_protein", state: "on", protein }, date);
}

/** The number in force while it is Cairn's: repeating it back chooses nothing. */
const cairnProteinInForce = (): number | null => (computeGoalCheck() as any)?.protein?.in_force_g ?? null;

function learnOne(statement: CareStatement, date: string): boolean {
  const { topic, state, soft } = statement;
  if (topic === "allergy") return fileAllergy(statement);
  if (topic === "age") return fileAge(statement);
  // "We're expecting" may be a partner speaking, so it counts only from someone on file as female.
  if (topic === "pregnancy" && soft && !/^\s*f/i.test(String((getProfile() as any)?.sex ?? ""))) return false;
  if (state === "off") return ON_RECORD[topic]?.(foodCareFacts(date)) ? file(statement, date) : false;
  if (topic === "food_numbers" && !foodCareFacts(date).eating_disorder) return false;
  // "I'm pregnant" again, with no weeks, says nothing new and must not restart the count.
  if (topic === "pregnancy" && statement.weeks == null && foodCareFacts(date).pregnancy) return false;
  if (topic === "own_protein") {
    if (!statement.protein || (soft && statement.protein.g_per_day === cairnProteinInForce())) return false;
    return recordOwnProtein(statement.protein, date);
  }
  return file(statement, date);
}

const MAY_SPEAK_OF_IT =
  /pregnan|expecting|trimester|birth|bab(?:y|ies)|miscarr|deliver|abortion|weeks|nurs|breast|chest|feed|wean|anorexi|bulimi|eating|binge|arfid|osfed|orthorexi|numbers|calori|ckd|kidney|renal|nephro|dialysis|protein|allerg|\b(?:i'?m|i am|age|aged|years?)\b/i;

/**
 * Learn from words the person wrote themselves. `date` is the day they were about, `previous`
 * the text these words replace: what it already said is not news. `reply_to` is what the coach
 * had just told them, for a bare "do what you recommend". `description` marks a text about
 * themselves: a protein target it mentions, or any in one an agent wrote, is no choice of theirs.
 * Returns what changed.
 */
export function learnFoodCare(
  text: string | null | undefined,
  opts: {
    date?: string | null;
    previous?: string | null;
    reply_to?: string | null;
    description?: "by_them" | "written_for_them";
  } = {}
): LearnedCare[] {
  const words = String(text ?? "");
  // What they leave out or no longer do is read from the same words (food-taste.ts).
  if (opts.previous !== words) learnFoodTaste(words);
  const ours = takesOurProtein(words, opts.reply_to);
  if (!ours && !MAY_SPEAK_OF_IT.test(words)) return [];
  const today = localDateISO();
  const date = opts.date && /^\d{4}-\d{2}-\d{2}$/.test(opts.date) && opts.date < today ? opts.date : today;
  const learned: LearnedCare[] = [];
  try {
    const said = ours
      ? [{ topic: "own_protein", state: "off" } as CareStatement]
      : lastCareStatements(careStatements(words, "first_person"));
    const before = new Set(
      opts.previous ? careStatements(opts.previous, "first_person").map((s) => JSON.stringify(s)) : []
    );
    // What holds comes first: "I had anorexia, but I'm fine with calorie numbers".
    const ordered = [...said].sort((a, b) => Number(a.topic === "food_numbers") - Number(b.topic === "food_numbers"));
    for (const statement of ordered) {
      if (before.has(JSON.stringify(statement))) continue;
      const described = opts.description === "written_for_them" || (opts.description && statement.soft);
      if (statement.topic === "own_protein" && statement.state === "on" && described) continue;
      if (learnOne(statement, date)) learned.push({ topic: statement.topic, state: statement.state });
    }
    // The standing health directives speak of a deficit too, and today's read of all of this.
    if (learned.some(({ topic }) => topic !== "allergy" && topic !== "food_numbers")) deriveDirectives();
    if (learned.length) invalidateDayRead(today);
  } catch {
    log.warn("[food-care] a statement could not be kept");
  }
  return learned;
}
