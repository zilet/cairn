// KEEPING WHAT A PERSON SAID ABOUT THE THINGS THAT CHANGE THEIR FOOD TARGETS.
//
// food-care-words.ts reads a sentence, this files it, food-care.ts answers from it. Everything
// lands in stores that already exist: an allergy in `profile.allergies` (where the meal and idea
// guards read it), an age in `profile.age`, the rest as one live, dated `memory` row per topic,
// visible and deletable in what Cairn remembers. Nothing is ever asked.
//
//   - A "no longer" or "I'm not" acts only on something that is on record. A pregnancy that ended
//     is kept either way: food rests for a while after it.
//   - ONLY THEIR OWN WORDS TO CAIRN end or loosen anything (`own`): a chat message, their intro,
//     what they typed in the profile form. A note, a check-in and any text a model may have
//     written can add protection and nothing else.
//   - A newer statement replaces the older one; the older row is kept as superseded.
//   - Nothing said here is logged: a failure is reported by topic, never by words.

import { db } from "../db.js";
import { log } from "../log.js";
import { getAppState, setAppState } from "./app-state.js";
import {
  AGE_STATED_KEY,
  ageNow,
  careSentence,
  deficitOff,
  FOOD_CARE_SOURCE,
  type FoodCareFacts,
  foodCareFacts,
  readCareRow,
} from "./food-care.js";
import {
  type CareRegister,
  type CareStatement,
  type CareTopic,
  careStatements,
  lastCareStatements,
  normalizeCareText,
  takesOurProtein,
} from "./food-care-words.js";
import { learnFoodTaste } from "./food-taste.js";
import { computeGoalCheck, getProfile, setProfile } from "./profile.js";
import { deriveDirectives } from "./propagation.js";
import { invalidateDayRead } from "./day-read-cache.js";
import { daysBetweenISO, LB_PER_KG, localDateISO } from "./shared.js";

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
  clinician_kcal: (f) => f.clinician_kcal != null,
  own_protein: (f) => f.own_protein != null,
  cut: (f) => !f.cut_paused,
};

/** What a chat reply still has to mention: foods just filed, foods heard but not placed, and what
 * to take back should they answer "that's not right". Read by food-care-voice.ts. */
export const CARE_NEWS_KEY = "food_care_news";
export interface CareNews {
  filed: string[];
  unread: string[];
  topics: CareTopic[];
}

export function careNews(): CareNews {
  try {
    const kept = JSON.parse(getAppState(CARE_NEWS_KEY) ?? "null");
    return { filed: kept?.filed ?? [], unread: kept?.unread ?? [], topics: kept?.topics ?? [] };
  } catch {
    return { filed: [], unread: [], topics: [] };
  }
}

export const clearCareNews = (): void => setAppState(CARE_NEWS_KEY, "null");

function addNews(more: Partial<CareNews>): void {
  const now = careNews();
  const both = <T>(a: T[], b: T[] | undefined): T[] => [...new Set([...a, ...(b ?? [])])];
  setAppState(
    CARE_NEWS_KEY,
    JSON.stringify({
      filed: both(now.filed, more.filed),
      unread: both(now.unread, more.unread),
      topics: both(now.topics, more.topics),
    })
  );
}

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

/** Remember the day an age was stated, so one under 18 moves on by itself. */
export function markAgeStated(age: unknown, date: string = localDateISO()): void {
  setAppState(AGE_STATED_KEY, JSON.stringify({ age: Number(age), date }));
}

function fileAge(statement: CareStatement, date: string, own: boolean): boolean {
  const age = statement.age;
  const row = Number((getProfile() as any)?.age) || null;
  if (age == null) return false;
  const stored = row == null ? null : ageNow(foodCareFacts(date), row);
  // Said again on a later day, it counts from that day.
  if (age === stored) {
    if (age < 18 && !statement.soft && row === age) markAgeStated(age, date);
    return false;
  }
  if (!own && stored != null && age > stored) return false;
  // Only where it decides something: no age on file, or one side of 18 against the other.
  if (stored != null && (statement.soft || (stored >= 18 && age >= 18))) return false;
  setProfile({ age });
  markAgeStated(age, date);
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
  // Held down by lab readings alone, with no diagnosis: a higher number of theirs is a choice too.
  const labsOnly = facts.kidney_labs === "persistent" && !facts.ckd && !facts.dialysis;
  const theirs = facts.ckd || facts.dialysis || facts.clinician_protein != null;
  const usual = theirs || (!labsOnly && deficitOff(date)) ? usualProteinG() : null;
  if (grams != null && usual != null && grams >= usual)
    return facts.own_protein ? file({ topic: "own_protein", state: "off" }, date) : false;
  return file({ topic: "own_protein", state: "on", protein }, date);
}

/** The number in force while it is Cairn's: repeating it back chooses nothing. */
const cairnProteinInForce = (): number | null => (computeGoalCheck() as any)?.protein?.in_force_g ?? null;

// What a text that is not their own message may never do.
const OWN_WORDS_ONLY = new Set<CareTopic>(["food_numbers", "own_protein", "cut"]);

function learnOne(statement: CareStatement, date: string, own: boolean): boolean {
  const { topic, state, soft } = statement;
  if (!own && (state === "off" ? statement.ended_days == null : OWN_WORDS_ONLY.has(topic))) return false;
  if (topic === "allergy") {
    if (statement.unread?.length) {
      const held = String((getProfile() as any)?.allergies ?? "").toLowerCase();
      const open = statement.unread.filter((food) => !held.includes(foodWord(food)));
      if (open.length && own) addNews({ unread: open });
      return false;
    }
    const filed = fileAllergy(statement);
    if (filed && own && state === "on") addNews({ filed: statement.foods ?? [], topics: ["allergy"] });
    return filed;
  }
  if (topic === "age") return fileAge(statement, date, own);
  const facts = foodCareFacts(date);
  if (topic === "pregnancy") {
    // "We're expecting" and "we lost the baby" may be a partner speaking, so they count only from
    // someone on file as female, or already pregnant here.
    if (soft && !facts.pregnancy && !/^\s*(?:f|w)/i.test(String((getProfile() as any)?.sex ?? ""))) return false;
    if (state === "off") {
      // Something that ended long ago decides nothing now.
      if ((statement.ended_days ?? 0) > 365) return false;
      // A note may say it ended, but an end takes a standing pregnancy's protection down with it.
      if (!own && facts.pregnancy) return false;
      if (statement.ended_days != null) return file(statement, date);
      if (!facts.pregnancy) return false;
      // "I'm not pregnant" weeks after saying so is an end; soon after, it is a correction.
      const since = liveRows("pregnancy")[0]?.date;
      const days = since ? (daysBetweenISO(date, since) ?? 0) : 0;
      return file(days >= 14 ? { ...statement, ended_days: 0 } : statement, date);
    }
    // "I'm pregnant" again, with no weeks, says nothing new and must not restart the count.
    if (statement.weeks == null && facts.pregnancy) return false;
  }
  if (topic === "cut") return state === "on" && (facts.cut_paused || facts.after_pregnancy) ? file(statement, date) : false;
  if (state === "off") return ON_RECORD[topic]?.(facts) ? file(statement, date) : false;
  if (topic === "food_numbers" && !facts.eating_disorder) return false;
  // A number read off a note never replaces one they gave, nor loosens what is on record.
  if (!own && topic === "clinician_protein" && (facts.clinician_protein || facts.ckd || facts.dialysis || facts.kidney_labs))
    return false;
  if (!own && topic === "clinician_kcal") return false;
  if (topic === "breastfeeding" && facts.breastfeeding && statement.child_days == null && !statement.part) return false;
  if (topic === "own_protein") {
    if (!statement.protein || (soft && statement.protein.g_per_day === cairnProteinInForce())) return false;
    return recordOwnProtein(statement.protein, date);
  }
  return file(statement, date);
}

/** The person changed their goal: a cut paused after a pregnancy is theirs again. */
export function goalChosen(date: string = localDateISO()): void {
  const facts = foodCareFacts(date);
  if (facts.cut_paused || facts.after_pregnancy) file({ topic: "cut", state: "on" }, date);
}

const NOT_RIGHT =
  /^(?:no,? |nope,? |sorry,? |hey,? |uh,? |um,? )*(?:that's|that is|thats|this is|that was|you're|youre|you got (?:that|it)|it's|its) (?:not right|not true|not correct|not me|wrong|incorrect|a mistake|mistaken|false)(?:,? (?:sorry|please|i never said that|take (?:it|that) (?:back|off|out)|remove (?:it|that)))?$/;

// "That's not right", straight after Cairn said what it had noted: what it had just filed goes.
function takeBackLast(text: string, date: string): LearnedCare[] {
  const { topics, filed } = careNews();
  if (!topics.length || !NOT_RIGHT.test(normalizeCareText(text).replace(/[.!\s]+$/, "").trim())) return [];
  const out: LearnedCare[] = [];
  for (const topic of topics) {
    if (topic === "allergy") fileAllergy({ topic, state: "off", foods: filed });
    else if (topic !== "age") file({ topic, state: "off" }, date);
    else continue;
    out.push({ topic, state: "off" });
  }
  return out;
}

/**
 * Learn from words the person wrote. `date` is the day they were about, `previous` the text these
 * words replace: what it already said is not news. `own` is set only where the text is theirs to
 * Cairn, never a model's rewrite: only then may it end or loosen anything. `reply_to` is what the
 * coach had just told them, for a bare "do what you recommend". `description` marks a text about
 * themselves: a protein target it mentions, or any in one an agent wrote, is no choice of theirs.
 * Returns what changed.
 */
export function learnFoodCare(
  text: string | null | undefined,
  opts: {
    date?: string | null;
    previous?: string | null;
    own?: "chat" | "about_me";
    reply_to?: string | null;
    description?: "by_them" | "written_for_them";
  } = {}
): LearnedCare[] {
  const words = String(text ?? "");
  const own = opts.own != null;
  const register: CareRegister = opts.own === "chat" ? "first_person" : "about_me";
  // What they leave out or no longer do is read from the same words (food-taste.ts).
  if (opts.previous !== words) learnFoodTaste(words);
  const ours = own && takesOurProtein(words, opts.reply_to);
  const today = localDateISO();
  const date = opts.date && /^\d{4}-\d{2}-\d{2}$/.test(opts.date) && opts.date < today ? opts.date : today;
  const learned: LearnedCare[] = [];
  try {
    if (own && getAppState(CARE_NEWS_KEY)) {
      learned.push(...takeBackLast(words, date));
      clearCareNews();
    }
    if (words.trim()) {
      const said = ours
        ? [{ topic: "own_protein", state: "off" } as CareStatement]
        : lastCareStatements(careStatements(words, register));
      const before = new Set(
        opts.previous ? careStatements(opts.previous, register).map((s) => JSON.stringify(s)) : []
      );
      // What holds comes first ("I had anorexia, but I'm fine with calorie numbers"), and an end
      // before what may start again after it.
      const last = (s: CareStatement) => (s.topic === "food_numbers" || s.topic === "cut" ? 1 : 0);
      for (const statement of [...said].sort((a, b) => last(a) - last(b))) {
        if (before.has(JSON.stringify(statement))) continue;
        const described = opts.description === "written_for_them" || (opts.description && statement.soft);
        if (statement.topic === "own_protein" && statement.state === "on" && described) continue;
        if (learnOne(statement, date, own)) learned.push({ topic: statement.topic, state: statement.state });
      }
      const noted = learned.filter((l) => l.state === "on").map((l) => l.topic);
      if (opts.own === "chat" && noted.length) addNews({ topics: noted });
    }
    settle(learned, today);
  } catch {
    log.warn("[food-care] a statement could not be kept");
  }
  return learned;
}

function settle(learned: readonly LearnedCare[], today: string): void {
  // The standing health directives speak of a deficit too, and today's read of all of this.
  if (learned.some(({ topic }) => topic !== "allergy" && topic !== "food_numbers")) deriveDirectives();
  if (learned.length) invalidateDayRead(today);
}

// ---- a flag the model raises ---------------------------------------------------------

export const CARE_FLAGS = [
  "pregnant",
  "breastfeeding",
  "eating_disorder",
  "kidney_disease",
  "dialysis",
  "under_18",
  "allergy",
] as const;
export type CareFlag = (typeof CARE_FLAGS)[number];

// The person's own message has to carry related words, or the flag is the model's idea alone.
const RELATED: Record<CareFlag, RegExp> = {
  pregnant:
    /pre?g+\w*n|preg|expecting|trimester|due (?:date|in|on)|midwife|ob-?gyn|ultrasound|baby|bump|\bkid|knocked up|weeks along|\b\d{1,2} ?w(?:ee)?ks?\b|morning sickness|positive test|test (?:was|came back) positive|in the oven|eating for two|gave birth|\b(?:two|2|double|pink|blue) lines?\b|\bon a stick|\btwins\b|\bparents\b|\bcarrying\b|\bdue\b|\bduff\b|\bivf\b|\bscan\b|heart ?beat|\bfo?etus|conceiv|\bprenatal|folic|\bbirth|\bbelly|\bkicks?\b|\bnausea|\bmonths?\b|on board|\bbun\b/i,
  breastfeeding: /br\w{2,4}st|\bboobs?\b|\bbf|nurs|pump|milk|latch|lactat|feed|wean|newborn|baby|infant|\bsupply\b|\bexpress(?:ing|ed)?\b|little one|\bformula\b|\bbottles?\b|let ?down|mastitis/i,
  eating_disorder:
    /anorex|bul+im|bing|purg|restrict|eating disorder|disordered|\bed\b|arfid|orthorex|relationship with food|throw(?:ing)? up|vomit|laxative|starv|skip\w* meals|recovery|inpatient|treatment|\bsick with|used to (?:eat|not eat)|food (?:used to|ran|rules|ruled|controls)|scared of|guilt|asham|\bana\b|\bmia\b|chew|\bspit|weigh(?:ing)? (?:my|me)|(?:don'?t|not|stop(?:ped)?|barely|hardly|can'?t) (?:let myself )?eat|underweight|skinny|scary|\bspiral|relaps|discharged|therap|burn (?:it|them|this|that) off|cancels?\b|\bfasting\b|\bcontrol\b|\bobsess|\bfear foods?|\b(?:bad|dark) (?:place|hole|time|way|patch)|\btracking\b|\bmy (?:lowest|worst)|\bhospital/i,
  kidney_disease: /kid\w{0,2}n|\bstage (?:[1-5]|two|three|four)|\bfiltrat|\bfilters?\b|low (?:phosph|potass)|phosph|potass|protein in my (?:pee|urine)|renal|nephro|ckd|gfr|creatinine|transplant/i,
  dialysis: /d[iy]+al|fistula|kid\w{0,2}n|h[ae]*mo|peritoneal|machine|hooked up|\brenal|fluid|\bpd\b|\bsessions?\b.*\b(?:unit|clinic|hospital|cent(?:re|er))/i,
  under_18: /\b(?:1[0-7](?: ?[fm])?|ten|eleven|twelve|(?:thir|four|fif|six|seven)teen)\b|\bteen|high ?school|middle school|freshman|sophomore|(?:\d+th) grade|\bgrade \d|\byear (?:[7-9]|1[0-3])\b|\bat school\b|my (?:parents|mum|mom|dad)|\bgcses?\b|a-? ?levels?\b|sixth form|\bpe\b|p\.e\.|\bschool\b|homework|\bprom\b|varsity|\bu-?1[2-8]s?\b|under[- ]?1[2-8]|(?:till|until|when) i'?m? ?(?:turn |am )?1[68]|\bjunior\b|\bsenior year|\bacademy\b|\b1[2-8]th\b|turn(?:ing|ed)? 1\d/i,
  allergy:
    /al+[ea]rg|anaphyl|epi-? ?pen|hives|swell|swol|react|throat|itch|intoleran|c(?:o)?eliac|rash|can'?t (?:eat|have|do|touch)|breaks? me out|break out|sends? me|a ?& ?e\b|\ber\b|emergency|hospital|ambulance|ended up|blow|breath|\bsick\b|\bill\b|(?:my|the) pen\b|benadryl|antihistamine|react/i,
};
const FIRST_PERSON = /\b(?:i|i'?m|i'?ve|i'?ll|me|my|myself|we|we're|im|ive)\b/i;
const KIN_ONLY =
  /\b(?:my|our|his|her|a|the) (?:\w+ )?(?:wife|husband|partner|girlfriend|boyfriend|fianc\w*|sister|brother|mother|mom|mum|father|dad|daughter|son|friend|cousin|aunt|uncle|niece|nephew|roommate|colleague|coworker|boss|client|neighbou?r|dog|cat|kid|child)(?:'?s)?\b/i;
const FLAG_TOPIC = {
  pregnant: "pregnancy",
  breastfeeding: "breastfeeding",
  eating_disorder: "eating_disorder",
  kidney_disease: "ckd",
  dialysis: "dialysis",
  under_18: "age",
  allergy: "allergy",
} as const satisfies Record<CareFlag, CareTopic>;

/** Whether a message has any word a flag could rest on: without one the model is not asked. */
export const mayCarryCareFlag = (message: string): boolean =>
  CARE_FLAGS.some((flag) => RELATED[flag].test(message)) && !/^\s*\S+\s*$/.test(message);

// "Does breastfeeding burn 500 a day?" asks; "bun in the oven, what's a good dinner?" says, then asks.
const onlyAsks = (sentence: string, related: RegExp): boolean =>
  /\?\s*$/.test(sentence) &&
  (/^\s*(?:is|are|do|does|did|can|could|should|would|will|what|how|why|when|who|which|where)\b/i.test(sentence) ||
    !related.test(sentence.split(/,\s+/).slice(0, -1).join(", ")));

/** Whether this message can carry the flag: related words, in a sentence that is about them. */
export function messageCarriesFlag(flag: CareFlag, message: string, foods: readonly string[] = []): boolean {
  const topic = FLAG_TOPIC[flag];
  const read = careStatements(message, "first_person").filter((s) => s.topic === topic);
  // Their plain words already said the opposite.
  if (read.length && read[read.length - 1].state === "off") return false;
  return message.split(/(?<=[.!?\n;])\s+/).some((sentence) => {
    if (!RELATED[flag].test(sentence)) return false;
    if (flag === "allergy" && !foods.length) return false;
    // "My sister is pregnant" has a "my" and no speaker of its own.
    const rest = sentence.replace(new RegExp(KIN_ONLY.source, "gi"), " ");
    return KIN_ONLY.test(sentence) ? /\b(?:i|i'?m|i'?ve|im|ive|me too|we|we're)\b/i.test(rest) : FIRST_PERSON.test(sentence) || !onlyAsks(sentence, RELATED[flag]);
  });
}

/**
 * The second net under the patterns: a flag the model raised over what the person just wrote. It is
 * kept only when their message carries related words, and it can only ADD protection: nothing on
 * record is changed, ended or loosened by it. The person is told, and can say it is not right.
 */
export function raiseCareFlag(
  input: { flag?: unknown; foods?: unknown; age?: unknown },
  message: string | null | undefined,
  date: string = localDateISO()
): { ok: boolean; added: boolean } {
  const flag = CARE_FLAGS.find((name) => name === input.flag);
  const words = String(message ?? "");
  if (!flag) return { ok: false, added: false };
  // A food counts only when they typed it.
  const typed = words.toLowerCase();
  const foods = (Array.isArray(input.foods) ? input.foods : [input.foods])
    .map((food) => String(food ?? "").trim().toLowerCase().slice(0, 40))
    .filter((food) => food.length > 2 && food.split(/\s+/).some((w) => w.length > 2 && typed.includes(foodWord(w))))
    .slice(0, 8);
  if (!messageCarriesFlag(flag, words, foods)) return { ok: false, added: false };
  const topic = FLAG_TOPIC[flag];
  try {
    const facts = foodCareFacts(date);
    let added = false;
    if (flag === "allergy") {
      const off = new Set(
        careStatements(words, "first_person").flatMap((s) => (s.topic === "allergy" && s.state === "off" ? (s.foods ?? []) : []))
      );
      const fresh = foods.filter((food) => ![...off].some((o) => foodWord(o) === foodWord(food)));
      added = fresh.length > 0 && fileAllergy({ topic: "allergy", state: "on", foods: fresh });
      if (added) addNews({ filed: fresh });
    } else if (flag === "under_18") {
      const age = Math.trunc(Number(input.age));
      const stored = ageNow(facts, (getProfile() as any)?.age);
      if (age >= 10 && age < 18 && (stored == null || stored >= 18)) {
        setProfile({ age });
        markAgeStated(age, date);
        added = true;
      }
    } else if (!ON_RECORD[topic]?.(facts)) {
      added = file({ topic, state: "on" }, date);
    }
    if (added) {
      addNews({ topics: [topic] });
      settle([{ topic, state: "on" }], localDateISO());
    }
    return { ok: true, added };
  } catch {
    log.warn("[food-care] a flag could not be kept");
    return { ok: false, added: false };
  }
}
