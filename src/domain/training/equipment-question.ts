/**
 * "IS THAT ALL YOU HAVE NOW?" What they say they have would take away weights their log shows them
 * lifting: that is asked once, and their training stays as it was until they answer. The question
 * is kept here; stated-equipment.ts raises it and acts on the answer, which is read the way every
 * other question in chat is (food-care-ask.ts).
 */
import { getAppState, setAppState } from "../../repo/app-state.js";
import { answerOf } from "../../repo/food-care-ask.js";
import { daysBetweenISO } from "../../repo/shared.js";

const KEY = "equipment_question";
/** Asked and not answered for this long, it is let go. */
const LAPSES_AFTER_DAYS = 14;
/** A no stands this long before the same words are asked about again. */
const NO_STANDS_DAYS = 180;

export interface EquipmentQuestion {
  /** The setup it is about, in words: the same one is not asked twice. */
  setup: string;
  line: string;
  /** What they said, to act on at a yes. */
  words: string;
  message: string;
  asked: string;
  /** It asks only how heavy one thing goes, so a yes settles that and nothing about the rest. */
  weight?: true;
  /** It asks when a stretch ends, after a yes for a while that did not say. */
  until_when?: true;
  /** What they said holds only up to this day, so a yes does too. */
  until?: string;
}

interface Kept {
  open: EquipmentQuestion | null;
  /** Setup to the day they said no. */
  no: Record<string, string>;
  /** Weights asked about, to the day: each one once, whatever was answered. */
  weights: Record<string, string>;
}

function read(today: string): Kept {
  try {
    const kept = JSON.parse(getAppState(KEY) ?? "null");
    const within = (day: string, days: number) => (daysBetweenISO(today, day) ?? 0) <= days;
    const standing = (days: unknown) =>
      Object.fromEntries(
        Object.entries((days ?? {}) as Record<string, string>).filter(([, day]) => within(day, NO_STANDS_DAYS))
      );
    return {
      open: kept?.open && within(kept.open.asked, LAPSES_AFTER_DAYS) ? kept.open : null,
      no: standing(kept?.no),
      weights: standing(kept?.weights),
    };
  } catch {
    return { open: null, no: {}, weights: {} };
  }
}

/**
 * Raise it. "ask": say `line`. "again": they were asked and said the same thing over, which is the
 * answer. "no": they said that is not all they have, so nothing is asked.
 */
export function askAboutEquipment(question: EquipmentQuestion): "ask" | "again" | "no" {
  const kept = read(question.asked);
  if (kept.no[question.setup]) return "no";
  if (kept.open?.setup === question.setup && kept.open.message !== question.message) return "again";
  setAppState(KEY, JSON.stringify({ ...kept, open: question }));
  return "ask";
}

/** Raise "is that the heaviest they go?", unless that weight was asked about before. */
export function askHowHeavy(question: Omit<EquipmentQuestion, "weight">): boolean {
  const kept = read(question.asked);
  if (kept.weights[question.setup]) return false;
  const weights = { ...kept.weights, [question.setup]: question.asked };
  setAppState(KEY, JSON.stringify({ ...kept, weights, open: { ...question, weight: true } }));
  return true;
}

/** Settled: by a yes, a no (remembered), or something they said plainly since. */
export function closeEquipmentQuestion(today: string, no = false): void {
  const kept = read(today);
  if (!kept.open) return;
  setAppState(
    KEY,
    JSON.stringify({ ...kept, open: null, no: no ? { ...kept.no, [kept.open.setup]: today } : kept.no })
  );
}

/** The question the coach's last message ended on, while it is open. */
export function equipmentQuestionIn(coachSaid: string | null | undefined, today: string): EquipmentQuestion | null {
  const { open } = read(today);
  return open && coachSaid?.trimEnd().endsWith(open.line) ? open : null;
}

const SAYS_IT_AGAIN = new Set(
  `all everything home gym only train training there here lift lifting got own from good more no longer most heaviest
  lightest dumbbell dumbbells kettlebell kettlebells barbell weight weights that'll these those them they they're
  go goes have what lb lbs kg kgs pounds pair joined quit cancelled left`.split(/\s+/)
);

/** Their answer: a plain yes, a no, or neither. */
export function equipmentAnswer(message: string): "yes" | "no" | null {
  const said = message
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .trim();
  if (/\b(?:but|except|also|plus|still)\b/.test(said) || (/\d/.test(said) && /^no?\b/.test(said) && said.length > 60))
    return /^(?:no|nope|nah)\b/.test(said) ? "no" : null;
  const answer = answerOf(said, undefined, false, SAYS_IT_AGAIN);
  // It was the one thing asked, last in the reply: a yes that goes on to something new is still its yes.
  return answer === "aside" ? "yes" : answer === "yes" || answer === "no" ? answer : null;
}
