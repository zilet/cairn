// Chat's half of dropping a lift goal and bringing one back: whose goal their words mean,
// what the reply says about it, and whether a sentence that says it is gone is true.
// The words are read by strengthGoalWords.ts; the write is repo/strength-objective-drop.ts.
import {
  listActiveStrengthObjectives,
  listArchivedStrengthObjectives,
  listStrengthObjectives,
  type StrengthObjective,
} from "./repo/strength-objectives.js";
import { dropStrengthObjective, restoreStrengthObjective, strengthGoalsNamed } from "./repo/strength-objective-drop.js";
import { repsGoalOf, repsGoalText } from "./repo/strength-reps.js";
import { resolveExerciseName } from "./repo/exercise-canon.js";
import { dateWords, loadWords } from "./repo/display-words.js";
import { athleteUnits } from "./repo/settings.js";
import { localDateISO } from "./repo/shared.js";
import {
  askedToDropStrengthGoal,
  LIFT_WORD,
  strengthGoalDropWords,
  strengthGoalPhrase,
  type StrengthGoalWords,
} from "./strengthGoalWords.js";

type Change = "drop" | "restore";
type Applied = { type: string; result?: unknown; error?: string };
type GoalResult = { ok: boolean; changed?: boolean; objective?: StrengthObjective; sentence?: string };

const TYPE = { drop: "drop_strength_objective", restore: "restore_strength_objective" } as const;
/** What the goal was: "207 lb", "12 reps", "3 × 10". */
function goalFigure(goal: StrengthObjective): string {
  const reps = repsGoalOf(goal);
  return reps ? repsGoalText(reps) : loadWords(goal.target_est_1rm, athleteUnits().weight);
}

const orList = (names: string[]) =>
  names.length < 3 ? names.join(" or ") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
const parts = (phrase: string) => phrase.split(/\s*(?:,|&|\/|\band\b|\bor\b|\bplus\b)\s*/).filter(Boolean);

// ---- which goal their words mean --------------------------------------------------

type Meant = { goals: StrengthObjective[] } | { sentence: string };

function askWhich(change: Change, among: readonly StrengthObjective[]): string {
  const names = among.slice(0, 5).map((goal) => goal.exercise);
  if (names.length === 1)
    return change === "drop"
      ? `Your active lift goal is ${names[0]}. Should I drop that goal?`
      : `The goal you dropped is ${names[0]}. Should I bring that goal back?`;
  return change === "drop"
    ? `Which goal should I drop: ${orList(names)}?`
    : `Which goal should I bring back: ${orList(names)}?`;
}

function noneSentence(change: Change, phrase: string): string {
  const lift = phrase ? `${phrase} ` : "lift ";
  const past = phrase ? listStrengthObjectives(200).filter((goal) => goal.status !== "archived") : [];
  const [standing] = strengthGoalsNamed(
    phrase,
    change === "restore" ? past.filter((goal) => goal.status === "active") : []
  );
  if (standing) return `Your ${standing.exercise} goal (${goalFigure(standing)}) is already active.`;
  const [reached] = strengthGoalsNamed(
    phrase,
    past.filter((goal) => goal.status === "completed")
  );
  if (reached)
    return `You already reached your ${reached.exercise} goal${reached.achieved_date ? ` (${dateWords(reached.achieved_date, localDateISO())})` : ""}, so there is nothing to ${change === "drop" ? "drop" : "bring back"}.`;
  return change === "drop"
    ? `You have no active ${lift}goal, so there was nothing to drop.`
    : `There's no dropped ${lift}goal to bring back.`;
}

function meant(change: Change, words: StrengthGoalWords): Meant {
  const among = change === "drop" ? listActiveStrengthObjectives() : listArchivedStrengthObjectives();
  const { phrase } = words;
  const all = words.all && !(words.both && !phrase && among.length !== 2);
  if (!phrase) {
    if (!among.length) return { sentence: noneSentence(change, "") };
    return all || among.length === 1 ? { goals: [...among] } : { sentence: askWhich(change, among) };
  }
  const goals = new Set<StrengthObjective>();
  const unknown: string[] = [];
  const whole = strengthGoalsNamed(phrase, among);
  for (const part of whole.length ? [phrase] : parts(phrase)) {
    const named = strengthGoalsNamed(part, among);
    if (named.length > 1 && !all) return { sentence: askWhich(change, named) };
    if (!named.length) unknown.push(part);
    for (const goal of named) goals.add(goal);
  }
  if (goals.size) return { goals: [...goals] };
  // A lift they hold no goal on is answered; a word that names no lift is asked about.
  const lift = unknown.some((part) => LIFT_WORD.test(part) || resolveExerciseName(part).exercise_id != null);
  return { sentence: lift || !among.length ? noneSentence(change, unknown.join(" and ")) : askWhich(change, among) };
}

/**
 * This turn's drop or restore, read once from their words before anything is written, then
 * asked per action. The model says WHEN; which goal is theirs to say, so an action naming
 * another goal than their words do changes nothing.
 */
export function strengthGoalChange(
  change: Change,
  words: StrengthGoalWords | null
): (exercise: unknown) => GoalResult | null {
  const read = words ? meant(change, words) : null;
  const done = new Set<number>();
  let refused = false;
  return (exercise) => {
    if (!read) return null;
    if ("sentence" in read) {
      if (refused) return null;
      refused = true;
      return { ok: false, sentence: read.sentence };
    }
    const goal = read.goals.length === 1 ? read.goals[0] : strengthGoalsNamed(String(exercise ?? ""), read.goals)[0];
    if (!goal || done.has(goal.id)) return null;
    done.add(goal.id);
    const out = change === "drop" ? dropStrengthObjective({ id: goal.id }) : restoreStrengthObjective({ id: goal.id });
    if (out?.held_by)
      return {
        ok: false,
        sentence: `You've set a ${out.held_by.exercise} goal since (${goalFigure(out.held_by)}), so I left that one in place.`,
      };
    // A new target set on this lift in the same breath already replaced it.
    return out?.changed ? { ok: true, changed: true, objective: out.objective } : null;
  };
}

// ---- what the reply says ----------------------------------------------------------

const goalResult = (entry: Applied): GoalResult => (entry.result ?? { ok: false }) as GoalResult;
const changesOf = (applied: readonly Applied[], change: Change) =>
  applied.filter((entry) => entry.type === TYPE[change] && !entry.error).map(goalResult);
const landedGoals = (applied: readonly Applied[], change: Change) =>
  changesOf(applied, change).flatMap((one) => (one.ok && one.objective ? [one.objective] : []));

function restoredReceipt(goal: StrengthObjective): string {
  const back = `Your ${goal.exercise} goal is back: ${goalFigure(goal)}, as you first set it.`;
  if (goal.status !== "completed") return back;
  const when = goal.achieved_date ? ` (${dateWords(goal.achieved_date, localDateISO())})` : "";
  return `${back} You've reached it since${when}, so it now stands as a milestone.`;
}

const SENTENCES = /(?<=[.!?])\s+/;

/** The receipt for a goal that moved, or the honest line for one that did not. */
export function reconcileStrengthGoalChangeReply(reply: string, applied: readonly Applied[]): string {
  const dropped = landedGoals(applied, "drop");
  const refusals = (["drop", "restore"] as const).flatMap((change) =>
    changesOf(applied, change).flatMap((one) => (one.ok || !one.sentence ? [] : [one.sentence]))
  );
  const receipts = [
    ...dropped.map((goal) => `Dropped your ${goal.exercise} goal (${goalFigure(goal)}).`),
    ...(dropped.length
      ? [
          `Your lifting history and plan are unchanged. To undo it, say "bring my ${dropped[0].exercise.toLowerCase()} goal back".`,
        ]
      : []),
    ...landedGoals(applied, "restore").map(restoredReceipt),
  ].join(" ");
  if (!receipts && !refusals.length) return reply;
  let said = reply;
  if (refusals.length) {
    // The server's line is the answer: the model's own claim, and its own version of the
    // question, would only argue with it.
    said = reply
      .split("\n")
      .map((line) =>
        line
          .split(SENTENCES)
          .filter(
            (one) => !strengthGoalClaims(one).length && !(/\?\s*$/.test(one) && /\bgoals?\b|\bwhich\b/i.test(one))
          )
          .join(" ")
      )
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/^\s*(?:done|sure|all\s+set|got\s+it|ok(?:ay)?)[.!]*\s*$/i, "")
      .trim();
  }
  return [said.trim(), receipts, refusals.join(" ")].filter(Boolean).join("\n\n");
}

// ---- is the sentence true ---------------------------------------------------------

// The goal is what went, never what something else was done for: "dropped two reps for your goal".
const GOAL_NAME = String.raw`((?:(?!(?:for|toward|towards|on|in|with|since|because|so|while)\b)[\w'’&,/-]+\s+){0,7}?)(?:goals?|objectives?)\b(?!\s+(?:weight|to\b|by\b|pace|work\b|sets?\b|volume|lifts?\b|sessions?\b|training))`;
const MOD = String.raw`(?:(?:now|also|already|just|officially|gone\s+ahead\s+and|went\s+ahead\s+and)\s+)*`;
const I_DID = String.raw`(?:\bi(?:['’]ve|\s+have)?\s+${MOD}|^[\s*_>"“(-]*(?:(?:got\s+it|done|ok(?:ay)?|sure|great|all\s+set|noted)\b[\s,.!:-]*)?)`;
const GONE = String.raw`(?:dropped|removed|cleared|retired|archived|deleted|scrapped|ditched|cancell?ed)`;
const CLAIMS: ReadonlyArray<readonly [Change, RegExp]> = [
  [
    "drop",
    new RegExp(
      String.raw`${I_DID}(?:${GONE}|replaced|swapped|let\s+go\s+of|got(?:ten)?\s+rid\s+of|taken?\s+(?:off|down|away))\s+${GOAL_NAME}`,
      "i"
    ),
  ],
  [
    "drop",
    new RegExp(
      String.raw`\b(?:your|the|that)\s+${GOAL_NAME}\s*(?:(?:is|are|['’]s)\s+${MOD}(?:gone|${GONE}|off\s+(?:the\s+)?(?:books|list|board|table|file|your\s+\w+))|(?:has|have|['’]s)\s+${MOD}been\s+${GONE})\b`,
      "i"
    ),
  ],
  [
    "restore",
    new RegExp(
      String.raw`${I_DID}(?:(?:brought|put)\s+(?:back\s+)?|restored\s+|reinstated\s+|reactivated\s+)${GOAL_NAME}`,
      "i"
    ),
  ],
  [
    "restore",
    new RegExp(
      String.raw`\b(?:your|the|that)\s+${GOAL_NAME}\s*(?:(?:is|are|['’]s)\s+${MOD}(?:back\b(?!\s+(?:to|on|under|up|down|in)\b)|restored|reinstated|active\s+again)|(?:has|have|['’]s)\s+${MOD}been\s+(?:restored|reinstated|brought\s+back|put\s+back))\b`,
      "i"
    ),
  ],
];
const NOT_DONE_YET =
  /\b(?:if|unless|once|when|before|can|could|would|should|might|may|will|want\s+me|let\s+me|say|not|never|you)\b|['’](?:ll|d)\b|n['’]t\b/i;

/** "Dropped.", "Okay, both dropped.", "Done, it's gone.": a drop said without its goal. */
const BARE_DROP = new RegExp(
  String.raw`^[\s*_]*(?:(?:got\s+it|done|ok(?:ay)?|sure|great|all\s+set)[\s,.!:-]+)?(?:i['’]ve\s+)?(?:(?:it|that|both|they)(?:\s+goals?)?(?:['’](?:s|re)|\s+(?:is|are))?\s+)?(?:now\s+)?(?:gone|${GONE})(?:\s+(?:it|that|them|both)(?:\s+(?:both|goals?))?)?[\s.!*_]*$`,
  "i"
);
const BOTH = /\bboth\b/i;

const LIFT_QUALIFIER =
  /^(?:barbell|bb|dumbbell|db|kettlebell|kb|cable|machine|smith|trap|bar|back|front|overhead|military|incline|decline|flat|close|wide|grip|seated|standing|weighted|romanian|sumo|bulgarian|split|goblet|pendlay|hammer|preacher|leg|hip|calf|chest|lat|lateral|triceps?|biceps?|up|down)$/;
/** Nothing but a lift: "curl", "dumbbell curl"; never "bench volume" or "shoulder". */
const isLift = (part: string) =>
  resolveExerciseName(part).exercise_id != null ||
  (LIFT_WORD.test(part) && part.split(/[\s-]+/).every((word) => LIFT_WORD.test(word) || LIFT_QUALIFIER.test(word)));

/** A goal on file, or a lift and nothing else. Any other sentence with "goal" in it is coaching. */
function namesAGoal({ phrase }: StrengthGoalWords): boolean {
  if (!phrase) return true;
  const onFile = [...listActiveStrengthObjectives(), ...listArchivedStrengthObjectives()];
  const named = (part: string) => strengthGoalsNamed(part, onFile).length > 0;
  return named(phrase) || parts(phrase).every((part) => named(part) || isLift(part));
}

interface GoalClaim {
  change: Change;
  words: StrengthGoalWords;
  start: number;
  end: number;
}

function strengthGoalClaims(sentence: string): GoalClaim[] {
  if (!/\b(?:goal|objective)s?\b/i.test(sentence) || /\?\s*["'”)]*\s*$/.test(sentence)) return [];
  return CLAIMS.flatMap(([change, pattern]) => {
    const match = pattern.exec(sentence);
    if (!match || NOT_DONE_YET.test(sentence.slice(0, match.index))) return [];
    const words = strengthGoalPhrase(match[1]);
    return words && namesAGoal(words)
      ? [{ change, words, start: match.index, end: match.index + match[0].length }]
      : [];
  });
}

/** The sentence with its "I've dropped your row goal" taken out: that part is no claim about the plan. */
export function withoutStrengthGoalClaim(sentence: string): string {
  return strengthGoalClaims(sentence).reduce(
    (text, claim) => text.replace(sentence.slice(claim.start, claim.end), " "),
    sentence
  );
}

/** An unnamed "Dropped." is true when every goal they asked to drop went; null when it is about something else. */
function bareDrop(unit: string, applied: readonly Applied[], message: unknown): { so: boolean; line: string } | null {
  const landed = landedGoals(applied, "drop");
  if (landed.length) {
    const asked = strengthGoalDropWords(message)?.phrase ?? "";
    const wanted = strengthGoalsNamed(asked, landed).length ? 1 : parts(asked).length;
    if (landed.length >= Math.max(wanted, BOTH.test(unit) ? 2 : 1)) return { so: true, line: "" };
    return { so: false, line: `Only your ${landed.map((goal) => goal.exercise).join(" and ")} goal was dropped.` };
  }
  // The server already said why: its line is the answer.
  if (changesOf(applied, "drop").length) return { so: false, line: "" };
  if (applied.some((entry) => !entry.error)) return null;
  return {
    so: false,
    line: listActiveStrengthObjectives().length
      ? "No lift goal has been dropped: yours still stand."
      : noneSentence("drop", ""),
  };
}

/** Whether a unit that says a lift goal went (or came back) is so; null when it says neither. */
export function readStrengthGoalClaim(
  unit: string,
  applied: readonly Applied[],
  message: unknown,
  coachSaid?: unknown
): { so: boolean; line: string } | null {
  const spoken = applied.some((entry) => entry.type === TYPE.drop || entry.type === TYPE.restore);
  const inPlay = spoken || /\b(?:lift|strength|goals?)\b/i.test(String(message ?? ""));
  if (BARE_DROP.test(unit)) return inPlay || askedToDropStrengthGoal(coachSaid) ? bareDrop(unit, applied, message) : null;
  const claims = strengthGoalClaims(unit);
  if (!claims.length) return null;
  const setNow = new Set(
    applied
      .filter((entry) => entry.type === "set_strength_objective" && !entry.error)
      .map((entry) => goalResult(entry).objective?.id)
  );
  for (const { change, words } of claims) {
    // "Your goal is gone" with no lift and no lift goal in play is about something else.
    if (!words.phrase && !inPlay) return null;
    const landed = landedGoals(applied, change);
    if (!words.phrase) {
      if (change === "drop") {
        const read = bareDrop(unit, applied, message);
        if (read && !read.so) return read;
      } else if (!landed.length) return { so: false, line: "No goal has been brought back." };
      continue;
    }
    const active = listActiveStrengthObjectives();
    const archived = listArchivedStrengthObjectives();
    for (const part of strengthGoalsNamed(words.phrase, [...landed, ...active, ...archived]).length
      ? [words.phrase]
      : parts(words.phrase)) {
      if (strengthGoalsNamed(part, landed).length) continue;
      const [standing] = strengthGoalsNamed(part, active);
      const [gone] = strengthGoalsNamed(part, archived);
      if (change === "drop" ? !standing && gone : standing) continue;
      // "I've replaced your row goal" with a new row goal, set this turn.
      if (standing && setNow.has(standing.id)) continue;
      if (standing) return { so: false, line: `Your ${standing.exercise} goal still stands.` };
      if (gone) return { so: false, line: `Your ${gone.exercise} goal hasn't been brought back: it is still dropped.` };
      return { so: false, line: noneSentence(change, part) };
    }
  }
  return { so: true, line: "" };
}
