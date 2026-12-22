/**
 * WHAT THEY SAY THEY HAVE TO TRAIN WITH, in chat or the welcome, kept in their own words
 * (src/repo/equipment.ts reads them). Three reaches in time, told apart here and never by
 * the model alone:
 *   - today only ("no gym today"): nothing is stored. That is today's session's business.
 *   - for a while ("at a hotel this week, no gym"): a dated event that ends by itself; the
 *     standing equipment is never touched.
 *   - lasting ("I joined a gym"): the standing statement, recorded with an Undo.
 * One sentence never empties a gym: something bought, something gone and an open list join
 * what was said before; only closed words ("only", "just", nothing at all) or a gym replace it.
 * And what would take away something their log shows them lifting is asked once, never assumed
 * (equipment-question.ts), unless they say plainly that this is how they train from now on.
 */
import { db } from "../../db.js";
import { mondayOf, isoDate } from "../../lib/dates.js";
import { recordDecision, saveBrainRollback } from "../../repo/brain-decisions.js";
import { invalidateDayRead } from "../../repo/day-read-cache.js";
import {
  type EquipmentCapability,
  equipmentWithLimits,
  equipmentWords,
  type SessionEquipment,
  parseEquipmentCapability,
  standingCapability,
} from "../../repo/equipment-capability.js";
import { loadWords } from "../../repo/display-words.js";
import { equipmentBar } from "../../repo/equipment-fit.js";
import { whatTheySayTheyHave } from "../../repo/equipment-said.js";
import {
  equipmentOn,
  equipmentStatedOn,
  getEquipmentProfile,
  setEquipmentProfile,
  standingEquipment,
  stateEquipment,
  withinLimit,
} from "../../repo/equipment.js";
import { type HowLong, howLongSaid } from "../../repo/for-how-long.js";
import { loadLimitFor } from "../../repo/load-ceiling.js";
import { type LimitedImplement, weightWorthAsking } from "../../repo/load-limit-words.js";
import { addContextEvent, deleteContextEvent, getContextEvent, updateContextEvent } from "../../repo/health.js";
import { getPlan } from "../../repo/plan.js";
import { WEEKDAY_NAMES } from "../../repo/profile.js";
import { addDaysISO, joinList, localDateISO } from "../../repo/shared.js";
import { athleteUnits } from "../../repo/settings.js";
import { bumpTrainingDataVersion } from "../../repo/training-cache.js";
import {
  askAboutEquipment,
  askHowHeavy,
  closeEquipmentQuestion,
  type EquipmentQuestion,
  equipmentAnswer,
  equipmentQuestionIn,
} from "./equipment-question.js";
import { type FittedLoad, fitPlanToTheirLoads, unfitPlanLoads } from "./plan-load-fit.js";
import { UNDO_UNAVAILABLE, UndoRefusal } from "../brain/undo-refusal.js";

export type StatedEquipmentResult =
  | { ok: true; sentence: string; decision_id: number | null; until: string | null }
  | { ok: false; error: string };

type EquipmentRollback =
  | { version: 1; applied: string | null; previous: string | null; previous_on?: string | null; loads?: FittedLoad[] }
  | {
      version: 1;
      event_id: number;
      applied_detail: string;
      previous: { detail: string | null; end_date: string | null } | null;
    };

const TODAY_ONLY = /\b(?:today|tonight|right now|this (?:morning|afternoon|evening)|tomorrow)\b/i;
const TRAVEL =
  /\b(?:hotels?|travel(?:l?ing)?|trip|holidays?|vacation|airbnb|away|visiting|abroad|on the road|my (?:parents|in-laws))\b/i;
const FOR_NOW =
  /\b(?:(?:this|next) (?:week(?:end)?|month)|until|till|for (?:the next |a |an? few |a couple of |(?:one|two|three|four|\d+) )?(?:days?|weeks?|months?|while)|for now|while i'?m|at the moment|temporar\w+|(?:gym|it)(?:'s| is) (?:closed|shut))\b/i;
const LASTING =
  /\b(?:from now on|for good|permanently|any ?more|joined|always|these days|i just do|cancell?ed|quit)\b/i;
const ADDS = /\b(?:bought|got (?:a|an|some|myself|two|new)|picked up|added|also|new|as well|too)\b/i;
/** This is how they train now, in so many words: it stands even where the log shows more. */
const FROM_NOW_ON = new RegExp(
  [
    "\\b(?:from now on|for good|permanently|these days|i just do|going forward)\\b",
    "\\b(?:no gym|without a gym|no longer (?:go to|have) (?:a|the|my) gym|don'?t (?:go to|have) (?:a|the) gym)\\b",
    "\\b(?:cancell?ed|quit|left|lost|gave up|dropped) (?:my |the |our )?(?:\\w+ )?gym\\b|\\bgym(?: membership)? (?:is|has|'s) (?:gone|closed for good|closed down)\\b",
    "\\b(?:i|we|i'?m|we'?re) (?:now |only |just )*(?:train(?:ing)?|work(?:ing)? ?out|lift(?:ing)?|exercis(?:e|ing)) (?:only |just |now )*(?:at|from) home\\b",
    "\\b(?:only|just) (?:have|got|own)\\b[^.;!?]*\\b(?:now|left)\\b|\\b(?:all|everything) i(?:'ve got| have| own| got) (?:left|now)\\b|\\bnow i(?:'ve)? (?:only|just) (?:have|got)\\b",
  ].join("|"),
  "i"
);
/** Home some of the time says nothing about the rest of it. */
const SOME_OF_THE_TIME =
  /\b(?:when(?:ever)?|sometimes|some days|some(?:times)? of the time|usually|mostly|if|as well|too|also|besides|once|twice|\d ?(?:x|times|days)|(?:one|two|three) (?:times|days?)|weekends?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|mornings?|evenings?|between|on top of|extra)\b/i;
const GO_AHEAD =
  /\b(?:yes|yeah|yep|yup|correct|right|sure|home|from now on|for good|that'?s (?:all|it|everything)|(?:all|everything) i(?:'ve got| have| own))\b/i;
/** Parted with, which may be one of several. */
const GONE = /\b(?:sold|gave away|got rid of|returned|donated|broke|lost)\b/i;
const NOT_THAT = /\b(?:no|nope|nah|not|don'?t|still)\b/i;
/** The longest a temporary setup may run before they would have to say so again. */
const MAX_DAYS = 90;

const clean = (text: unknown, max: number) =>
  String(text ?? "")
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/**
 * Their own words about what they have: the quote when it really is one, else the sentences that
 * say something. What the sentence around it says of somebody else, a past set, a wish or a sore
 * shoulder is left out first (equipment-said.ts), so a quote cannot lose its context.
 */
export function ownEquipmentWords(quote: unknown, message: unknown): string | null {
  const said = whatTheySayTheyHave(clean(message, 4000));
  if (!said) return null;
  const quoted = clean(quote, 400);
  if (quoted && said.toLowerCase().includes(quoted.toLowerCase()) && parseEquipmentCapability(quoted).recognized)
    return quoted;
  // A number after the point is not a new sentence ("52.5 lb").
  const sentences = (said.match(/(?:[^.!?;\n]|\.(?=\d))+[.!?;]?/g) ?? [])
    .map((s) => s.trim())
    .filter((s) => !s.endsWith("?") && parseEquipmentCapability(s).recognized);
  return sentences.length ? sentences.join(" ").slice(0, 400) : null;
}

/** Words for a while, without what they said is usual: "nothing here, but normally I go to a big gym". */
function wordsForNow(words: string): string {
  const parts = words.split(/,?\s+but\s+|[.;]\s+/i);
  const now = parts.filter((p) => !/\b(?:normally|usually|otherwise|usual)\b/i.test(p)).join(". ");
  return parts.length > 1 && now && parseEquipmentCapability(now).recognized ? now : words;
}

interface Lifted {
  date: string;
  name: string;
  weight: number | null;
  /** The implement it takes is not on the list; else only its weight is not. */
  missing: boolean;
  /** In the plan, not in the log. */
  planned?: true;
}

/**
 * What the last six weeks show them lifting that this has no room for: an implement on two days, or
 * one weight past what they said (among fixed weights, one that is not on the list). `gone`: what
 * they said in so many words they do not have.
 */
function loggedPast(capability: EquipmentCapability, today: string, gone: readonly SessionEquipment[]): Lifted | null {
  const rows = db
    .prepare(
      `SELECT s.date AS date, e.name AS name, e.equipment AS equipment, MAX(l.weight) AS weight FROM logged_sets l
         JOIN sessions s ON s.id = l.session_id JOIN exercises e ON e.id = l.exercise_id
        WHERE s.date > ? AND s.date <= ? GROUP BY e.id, s.date`
    )
    .all(addDaysISO(today, -42)!, today) as unknown as Array<Lifted & { equipment: string | null }>;
  const kept = { ...capability, prohibited: capability.prohibited.filter((one) => !gone.includes(one)) };
  kept.allowed = [...new Set([...capability.allowed, ...gone])];
  const missing = rows.filter((r) => equipmentBar(r.name, kept, { equipment: r.equipment, target_weight: r.weight }));
  const past = rows.filter((r) => {
    const limit = r.weight != null && r.weight > 0 ? loadLimitFor(r.name, capability, r.equipment) : null;
    return limit != null && !withinLimit(limit, r.weight!);
  });
  const heaviest = (from: typeof rows) => from.reduce((a, b) => ((b.weight ?? 0) > (a.weight ?? 0) ? b : a));
  if (new Set(missing.map((r) => r.date)).size >= 2) return { ...heaviest(missing), missing: true };
  return past.length ? { ...heaviest(past), missing: false } : null;
}

/** A lift in the plan that takes something not on the list. */
function plannedPast(capability: EquipmentCapability): Lifted | null {
  const items = (getPlan() as any[]).flatMap((day) => day?.items ?? []);
  const barred = items.find(
    (item) =>
      item?.exercise &&
      equipmentBar(item.exercise, capability, { equipment: item.equipment ?? null, target_weight: item.target_weight })
  );
  return barred ? { date: "", name: String(barred.exercise), weight: null, missing: true, planned: true } : null;
}

/** "You've been lifting 135 lb on Barbell Row. Is 25 lb the most you have now?" */
function questionAbout(lifted: Lifted, capability: EquipmentCapability): string {
  const unit = athleteUnits().weight;
  const did = lifted.planned
    ? `Your plan has ${lifted.name}.`
    : lifted.weight != null && lifted.weight > 0
      ? `You've been lifting ${loadWords(lifted.weight, unit)} on ${lifted.name}.`
      : `You've been doing ${lifted.name}.`;
  const limit = lifted.missing ? null : loadLimitFor(lifted.name, capability);
  if (!limit) return `${did} Is this all you have to train with now: ${setupWords(capability)}?`;
  return limit.loads && limit.max > lifted.weight!
    ? `${did} Is this all you have now: ${setupWords(capability)}?`
    : `${did} Is ${loadWords(limit.max, unit)} the most you have now?`;
}

/** The sentence the words were said in. */
function sentenceOf(words: string, message: string): string {
  const at = message.toLowerCase().indexOf(words.toLowerCase());
  if (at < 0) return words;
  const before =
    message
      .slice(0, at)
      .split(/[.!?;]\s/)
      .at(-1) ?? "";
  const after = message.slice(at + words.length).split(/[.!?;](?:\s|$)/)[0] ?? "";
  return `${before}${words}${after}`;
}

function setupWords(capability: EquipmentCapability): string {
  if (capability.statement === "gym")
    return capability.prohibited.length ? `a gym without ${equipmentWords(capability.prohibited)}` : "a full gym";
  if (capability.statement === "none") return "bodyweight only";
  return capability.allowed.length
    ? equipmentWithLimits(capability, athleteUnits().weight)
    : `everything but ${equipmentWords(capability.prohibited)}`;
}

/** What that does to the lifts on the plan, said once. */
function whatChanges(capability: EquipmentCapability): string {
  const out = new Set<string>();
  let lifts = 0;
  for (const day of getPlan() as any[])
    for (const item of day?.items ?? []) {
      if (!item?.exercise) continue;
      lifts++;
      if (
        equipmentBar(item.exercise, capability, {
          equipment: item.equipment ?? null,
          target_weight: item.target_weight,
        })
      )
        out.add(String(item.exercise));
    }
  if (!lifts) return "";
  if (!out.size) return " The lifts in your plan all fit that.";
  const names = [...out];
  const shown = names.length > 3 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return ` ${joinList(shown)} ${names.length === 1 ? "needs" : "need"} more than that, so on the day each gives way to the closest version you can do.`;
}

/** What that did to the loads on the plan, said once. */
function loadsBroughtDown(fitted: readonly FittedLoad[]): string {
  const names = [...new Set(fitted.map((change) => change.exercise))];
  if (!names.length) return "";
  const shown = names.length > 3 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return ` ${joinList(shown)} ${names.length === 1 ? "comes" : "come"} down to the weight you have, with the reps to match.`;
}

function record(
  title: string,
  explanation: string,
  words: string,
  today: string,
  payload: EquipmentRollback
): number | null {
  const at = new Date().toISOString();
  const { decision } = recordDecision({
    effective_date: today,
    kind: "training_structure",
    domain: "training",
    summary: title,
    rationale: "Your word, recorded as said.",
    source: "chat",
    source_ref_type: null,
    source_ref_key: null,
    status: "applied",
    autonomy_tier: "observe",
    risk_class: "low",
    reversible: true,
    input_fingerprint: null,
    context: { stated_by_athlete: true, stated_kind: "equipment", words: words.slice(0, 240) },
    action: { kind: "stated_equipment", title, user_explanation: explanation, stated_at: at },
    specialist: null,
    applied_at: at,
    reverted_at: null,
    superseded_by: null,
    evaluator_version: null,
  });
  if (decision.id) saveBrainRollback(decision.id, "equipment", payload);
  return decision.id ?? null;
}

function settle(today: string): void {
  bumpTrainingDataVersion();
  try {
    invalidateDayRead(today);
  } catch {
    /* the next read sees it anyway */
  }
}

function tripOver(date: string): any | null {
  return (
    (db
      .prepare(
        `SELECT id, detail, end_date FROM context_events
          WHERE kind = 'trip' AND COALESCE(archived, 0) = 0 AND resolved_at IS NULL
            AND start_date IS NOT NULL AND start_date <= ? AND (end_date IS NULL OR end_date >= ?)
          ORDER BY start_date DESC, id DESC LIMIT 1`
      )
      .get(date, date) as any) ?? null
  );
}

const dayWords = (iso: string) =>
  `${WEEKDAY_NAMES[new Date(`${iso}T00:00:00Z`).getUTCDay()]} ${iso.slice(5).replace("-", "/")}`;

function forAWhile(
  words: string,
  message: string,
  input: { from?: unknown; until?: unknown },
  today: string
): StatedEquipmentResult {
  const nextWeek = /\bnext week\b/i.test(message);
  const monday = mondayOf(today);
  const asked = isoDate(input.from);
  const start = asked && asked >= today ? asked : nextWeek ? addDaysISO(monday, 7)! : today;
  const trip = tripOver(start);
  const last = addDaysISO(start, MAX_DAYS)!;
  const said = isoDate(input.until);
  const sunday = addDaysISO(mondayOf(start), 6)!;
  const until =
    said && said >= start
      ? said > last
        ? last
        : said
      : (trip?.end_date ?? (/\b(?:this|next) week\b/i.test(message) ? sunday : addDaysISO(start, 6)!));
  let id: number;
  let payload: EquipmentRollback;
  if (trip) {
    // The trip is already on their timeline: it learns what is there, and stays one trip.
    const detail = [trip.detail, words].filter(Boolean).join(". ");
    updateContextEvent(trip.id, { detail, end_date: trip.end_date ?? until });
    id = Number(trip.id);
    payload = {
      version: 1,
      event_id: id,
      applied_detail: detail,
      previous: { detail: trip.detail ?? null, end_date: trip.end_date ?? null },
    };
  } else {
    const away = TRAVEL.test(message);
    // Still at home: what they named joins what they have there, unless it is all there is.
    const own = getEquipmentProfile().equipment;
    if (
      !away &&
      own &&
      parseEquipmentCapability(own).statement === "partial" &&
      !parseEquipmentCapability(words).strict
    )
      words = `${own}. ${words}`;
    const row = addContextEvent({
      kind: away ? "trip" : "life_event",
      title: away ? "Away from home" : "A different setup for now",
      detail: words,
      start_date: start,
      end_date: until,
      meta: { equipment: true },
    }) as any;
    id = Number(row.id);
    payload = { version: 1, event_id: id, applied_detail: words, previous: null };
  }
  settle(today);
  const capability = equipmentOn(start);
  const span = `${start > today ? `From ${dayWords(start)} until` : "Until"} ${dayWords(until)}`;
  const back = "After that your usual equipment is back by itself.";
  const setup = setupWords(capability);
  const decision_id = record(`${span}: training with ${setup}`, back, words, today, payload);
  return {
    ok: true,
    until,
    decision_id,
    sentence: `Saved. ${span} your training goes by ${setup}.${whatChanges(capability)} ${back}`,
  };
}

interface Statement {
  equipment?: unknown;
  message: unknown;
  from?: unknown;
  until?: unknown;
  today?: string;
  /** A long text about many things (the welcome): only the words about equipment say for how long. */
  quoted_only?: boolean;
  /** What they said just before, for a plain "yes, that's all I have now". */
  earlier?: () => string | null | undefined;
  /** They were asked, and said yes: to all of it, or only to how heavy one thing goes. */
  sure?: boolean | "weight";
}

/**
 * Keeps what they say they have. A weight in it that could not be read as how heavy theirs go is
 * asked about once ("Is 50 lb the heaviest your dumbbells go?"); it changes nothing before a yes.
 */
export function recordStatedEquipment(input: Statement): StatedEquipmentResult {
  const kept = keepStatement(input);
  const said = kept.ok ? kept.sentence : kept.error;
  // One question at a time, and none about a stretch that ends by itself.
  if (input.quoted_only || input.sure || said.endsWith("?") || said === ONE_DAY || (kept.ok && kept.until)) return kept;
  const line = howHeavyQuestion(input);
  if (!line) return kept;
  return kept.ok ? { ...kept, sentence: `${said} ${line}` } : { ok: false, error: line };
}

const NAMES: Readonly<Partial<Record<LimitedImplement, readonly [string, string]>>> = {
  dumbbell: ["dumbbells", "go"],
  kettlebell: ["kettlebells", "go"],
  barbell: ["barbell", "goes"],
};

function howHeavyQuestion(input: Statement): string | null {
  const today = String(input.today || localDateISO()).slice(0, 10);
  const message = clean(input.message, 4000);
  const unit = athleteUnits().weight;
  if (TRAVEL.test(message) || FOR_NOW.test(message) || parseEquipmentCapability(message, unit).limits) return null;
  const weight = weightWorthAsking(message, unit);
  const name = weight && NAMES[weight.implement];
  if (!name || standingEquipment(today).limits?.[weight.implement]?.max === weight.max) return null;
  const line = `Is ${weight.said} the heaviest your ${name[0]} ${name[1]}?`;
  const words = `My ${name[0]} ${name[1]} up to ${weight.said}`;
  return askHowHeavy({ setup: `${weight.implement} ${weight.max}`, line, words, message, asked: today }) ? line : null;
}

const ONE_DAY = "That is about one day, so the equipment you have on file stays as it was.";

function keepStatement(input: Statement): StatedEquipmentResult {
  const today = String(input.today || localDateISO()).slice(0, 10);
  const all = clean(input.message, 4000);
  let words = ownEquipmentWords(input.equipment, all);
  const confirmed = !words && all.length <= 120 && !all.includes("?") && GO_AHEAD.test(all) && !NOT_THAT.test(all);
  if (confirmed) words = ownEquipmentWords(input.equipment, input.earlier?.());
  const howLong = confirmed && words ? howLongSaid(all, today) : null;
  if (words && howLong) return yesForAWhile({ words }, howLong, today);
  const message = input.quoted_only && words ? sentenceOf(words, all) : all;
  if (!words)
    return {
      ok: false,
      error: "I couldn't tell what you have to train with from that, so your equipment stays as it was.",
    };
  const lasting = confirmed || !!input.sure || LASTING.test(message);
  const dated = !!isoDate(input.until) || !!isoDate(input.from);
  if (!lasting && TODAY_ONLY.test(message) && !FOR_NOW.test(message) && !TRAVEL.test(message))
    return { ok: false, error: ONE_DAY };
  if (!lasting && (dated || FOR_NOW.test(message) || TRAVEL.test(message)))
    return forAWhile(wordsForNow(words), message, input, today);

  const previous = getEquipmentProfile().equipment;
  const next = joinedStatement(previous, words);
  const unit = athleteUnits().weight;
  const capability = standingCapability(parseEquipmentCapability(next, unit));
  // Their log shows more than this leaves them: asked once, unless they said it is so from now on.
  const plain = confirmed || input.sure === true || (FROM_NOW_ON.test(message) && !SOME_OF_THE_TIME.test(message));
  const log = plain || next === previous ? null : loggedPast(capability, today, saidGone(previous, words));
  // How heavy one thing goes they were just asked. What else they have they were not, so lifts in
  // the plan that this list has no room for are asked about like the ones in the log.
  const lifted = input.sure === "weight" && !log?.missing ? (previous ? null : plannedPast(capability)) : log;
  if (lifted) {
    const setup = setupWords(capability);
    const line = questionAbout(lifted, capability);
    const now = "your training stays as it is.";
    const say = `say "from now on I train with ${setup}" and I'll switch it.`;
    if (input.quoted_only) return { ok: false, error: `${line} Until then ${now}` };
    const answer = askAboutEquipment({ setup, line, words, message: all, asked: today });
    if (answer === "ask" || (answer === "again" && SOME_OF_THE_TIME.test(message)))
      return { ok: false, error: `Until you tell me, ${now} ${line}` };
    if (answer === "no")
      return { ok: false, error: `You told me that is not all you have, so ${now} If it is now, ${say}` };
  }
  closeEquipmentQuestion(today);
  if (next === previous)
    return {
      ok: true,
      until: null,
      decision_id: null,
      sentence: `That is already what I have: ${setupWords(capability)}.`,
    };
  // A thing added to a list leaves the rest of it as old as it was; new words are said today,
  // and how heavy a weight goes is always today's word: an older, heavier set is not newer than it.
  const previous_on = equipmentStatedOn();
  stateEquipment(next, previous && next !== words && !parseEquipmentCapability(words).limits ? previous_on : today);
  settle(today);
  const setup = setupWords(capability);
  const loads = fitPlanToTheirLoads();
  const change = whatChanges(capability) + loadsBroughtDown(loads);
  const decision_id = record(
    `Your training now goes by ${setup}`,
    change.trim() || "Every session is built with that from here on.",
    words,
    today,
    {
      version: 1,
      applied: getEquipmentProfile().equipment,
      previous,
      previous_on,
      ...(loads.length ? { loads } : {}),
    }
  );
  return {
    ok: true,
    until: null,
    decision_id,
    sentence: `Saved: from now on your training goes by ${setup}.${change}`,
  };
}

/** A yes that holds for a while: dated, never the standing equipment, and asked about when its end was not said. */
function yesForAWhile(
  asked: Pick<EquipmentQuestion, "words" | "weight">,
  { phrase, until, one_day }: Pick<HowLong, "phrase" | "until" | "one_day">,
  today: string
): StatedEquipmentResult {
  if (one_day) {
    closeEquipmentQuestion(today);
    return { ok: false, error: ONE_DAY };
  }
  const raise = (question: Pick<EquipmentQuestion, "setup" | "line" | "until" | "until_when" | "weight">) => {
    askAboutEquipment({ words: asked.words, message: phrase, asked: today, ...question });
    return { ok: false as const, error: `Until you tell me, your training stays as it is. ${question.line}` };
  };
  if (!until)
    return raise({
      setup: `until when: ${asked.words}`,
      line: "Until which day is that so?",
      until_when: true,
      weight: asked.weight,
    });
  let words = asked.words;
  if (asked.weight) {
    // Only how heavy one thing goes was asked: the rest of what they have stays.
    const own = getEquipmentProfile().equipment;
    const joined = joinedStatement(own, words);
    const capability = standingCapability(parseEquipmentCapability(joined, athleteUnits().weight));
    if (!own && (loggedPast(capability, today, [])?.missing || plannedPast(capability))) {
      const setup = setupWords(capability);
      const line = `Is this all you have to train with until ${dayWords(until)}: ${setup}?`;
      return raise({ setup: `${setup} until ${until}`, line, until });
    }
    if (own && parseEquipmentCapability(own).statement !== "partial") words = joined;
  }
  closeEquipmentQuestion(today);
  return forAWhile(words, phrase, { until }, today);
}

/**
 * What they answered to the question the coach's last message ended on: a yes is recorded as their
 * statement, a no keeps everything and is remembered. Null: no question, or no answer to it.
 */
export function answerEquipmentQuestion(
  message: string,
  coachSaid: string | null | undefined,
  today: string = localDateISO()
): { answer: "yes" | "no"; result: StatedEquipmentResult | null } | null {
  const asked = equipmentQuestionIn(coachSaid, today);
  if (!asked) return null;
  const lasting = FROM_NOW_ON.test(message);
  let howLong = lasting ? null : howLongSaid(message, today);
  if (asked.until_when && !lasting) {
    // "Friday", "two weeks": the bare answer to "until which day?".
    howLong ??=
      [`until ${message}`, `for ${message}`].map((said) => howLongSaid(said, today)).find((said) => said?.until) ??
      null;
    if (howLong) return { answer: "yes", result: yesForAWhile(asked, howLong, today) };
  }
  const answer = asked.until_when && lasting ? "yes" : equipmentAnswer(howLong ? howLong.rest : message);
  if (!answer || (asked.until_when && answer === "yes" && !lasting)) return null;
  if (answer === "no") {
    closeEquipmentQuestion(today, true);
    // "No, my dumbbells go up to 60 lb" is a statement of its own.
    if (asked.weight && parseEquipmentCapability(message, athleteUnits().weight).limits) return null;
    return { answer, result: null };
  }
  howLong ??= asked.until && !lasting ? { phrase: "", rest: "", until: asked.until, one_day: false } : null;
  if (howLong) return { answer, result: yesForAWhile(asked, howLong, today) };
  const sure = asked.weight ? "weight" : true;
  return { answer, result: recordStatedEquipment({ equipment: asked.words, message: asked.words, today, sure }) };
}

/** Things they say they do not have, plainly: "no barbell", or one gone that was on their list. */
function saidGone(previous: string | null, words: string): SessionEquipment[] {
  const { prohibited } = parseEquipmentCapability(words);
  const listed = parseEquipmentCapability(previous);
  return prohibited.filter(
    (one) => !GONE.test(words) || (listed.statement === "partial" && listed.named.includes(one))
  );
}

/** The standing words after this statement: replaced by a closed list or a gym, joined by anything smaller. */
export function joinedStatement(previous: string | null, words: string): string {
  const before = parseEquipmentCapability(previous);
  const now = parseEquipmentCapability(words);
  if (!previous || !before.recognized || now.statement === "gym") return words;
  if (previous.toLowerCase().includes(words.toLowerCase())) return previous;
  const closed = now.strict && !ADDS.test(words);
  // "I have a pair of 20s" beside "up to 50" names two of them, not the most there is.
  const oneOfThem =
    !now.strict &&
    Object.entries(now.limits ?? {}).every(([implement, limit]) => {
      const had = before.limits?.[implement as LimitedImplement];
      return limit.loads && had && had.max > limit.max;
    });
  if (now.limits && oneOfThem && !now.prohibited.length && now.named.every((one) => before.allowed.includes(one)))
    return previous;
  // From nothing at all, whatever they have now is the whole list.
  if (closed || (before.statement === "none" && now.named.length)) return words;
  return `${ADDS.test(words) ? previous : withoutOldLimits(previous, now)}. ${words}`;
}

/** How heavy the same thing goes, said again: the newer word replaces the older, the rest of the list stays. */
function withoutOldLimits(previous: string, now: EquipmentCapability): string {
  const again = Object.keys(now.limits ?? {});
  if (!again.length) return previous;
  let only = false;
  const kept = previous.split(/(?<=[.;])\s+/).flatMap((sentence) => {
    const said = parseEquipmentCapability(sentence);
    if (!again.some((implement) => said.limits?.[implement as LimitedImplement])) return [sentence];
    only ||= said.strict;
    // The rest of that sentence keeps its say, each with how heavy it goes.
    const others = said.named.filter((implement) => !again.includes(implement) && implement !== "bodyweight");
    return others.length ? [equipmentWithLimits({ ...said, allowed: others })] : [];
  });
  const rest =
    kept
      .join(". ")
      .replace(/\.\.+/g, ".")
      .replace(/[.;\s]+$/, "") || equipmentWords(now.named);
  return only ? `Only ${rest}` : rest;
}

/** The equipment form: the words as typed, and a plan past them brought down with an Undo of its own. */
export function saveEquipmentForm(equipment: string | null): ReturnType<typeof setEquipmentProfile> {
  const previous = getEquipmentProfile().equipment;
  const previous_on = equipmentStatedOn();
  const saved = setEquipmentProfile(equipment);
  if (saved.equipment === previous) return saved;
  const loads = fitPlanToTheirLoads();
  if (!loads.length) return saved;
  const today = localDateISO();
  settle(today);
  record(
    `Your training now goes by ${setupWords(standingEquipment(today))}`,
    loadsBroughtDown(loads).trim(),
    saved.equipment ?? "",
    today,
    { version: 1, applied: saved.equipment, previous, previous_on, loads }
  );
  return saved;
}

/** Undo (inside the autonomy service's revert savepoint). A newer word always stands. */
export function revertStatedEquipment(payload: unknown): void {
  const p = payload as EquipmentRollback | null;
  if (!p || p.version !== 1) throw new UndoRefusal(UNDO_UNAVAILABLE);
  if ("event_id" in p) {
    const event = getContextEvent(p.event_id) as any;
    if (!event || (event.detail ?? "") !== p.applied_detail)
      throw new UndoRefusal("That has changed since, so your newer word stands.");
    if (p.previous) updateContextEvent(p.event_id, { detail: p.previous.detail, end_date: p.previous.end_date });
    else deleteContextEvent(p.event_id);
  } else {
    if (getEquipmentProfile().equipment !== p.applied)
      throw new UndoRefusal("Your equipment has changed since, so your newer word stands.");
    setEquipmentProfile(p.previous, p.previous_on ?? null);
    if (p.loads) unfitPlanLoads(p.loads);
  }
  settle(localDateISO());
}
