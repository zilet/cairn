// Pure intent classification for chat turns — the regex/text gates that decide what a
// single athlete sentence AUTHORIZES, extracted verbatim from chatTurns.ts so they can
// be read and tested on their own. Every function here is a pure function of its
// arguments: no db, no repo, no clock. Anything that needs stored state (the goal
// negotiation window's own message history, a decision lookup, the lab-paste marker
// estimate) stays in chatTurns.ts, which composes these gates with the reads they need.
//
// chatTurns.ts re-exports every public name below, so existing importers are unchanged.
import { strengthGoalDropWords, strengthGoalRestoreWords } from "./strengthGoalWords.js";
import {
  chatMessageBuildsTodaySession,
  chatMessageIsNarrative,
  chatMessageRequestsCoaching,
  chatMessageStartsSession,
  coachMessageIsForAnotherDay,
  coachOfferAboutTodaySession,
  foodIntakeNegated,
  foodLogDoubtCue,
  hasFoodEvidence,
  mealHeadingCount,
  messageHasBareStart,
  messageNeedsPriorTurn,
  readsAsMealList,
  sessionAskWithoutFood,
  type ChatRoutingDecision,
} from "./chatRouting.js";
import { foodRowsFromWords, mealLabelLead } from "./foodCapture.js";

const INSTANT_FOOD_ALLOWED_REASONS = new Set(["explicit_food_log", "photo_food_default", "explicit_fast_request"]);
const QUESTION_LEAD_RE = /^(?:what|why|how|when|where|who|which|did|does|do|is|are|was|were|should|could|would|can)\b/i;

// A number followed by a portion or a counted food is an amount, not a clock ("about 30 g",
// "around two slices", "around 20 grapes"), so the hour patterns below never read one as a time.
const PORTION_UNIT = String.raw`\s*(?:g|gr|grams?|ml|oz|kcal|cals?|calories|tbsp|tsp|cups?|slices?|pieces?|scoops?|servings?|bowls?|squares?|blocks?|bars?|handfuls?|eggs?|grapes|dates|almonds|nuts|olives|berries|cherries|crackers|cookies|bananas|apples)\b`;

// Does this message place the meal in TIME at all? Deliberately a coarse "is there
// a when here", NOT a parser — the actual resolution of "last night" into a date and
// an hour is the agent's job, over DATA.now, one layer down. All this decides is
// which lane gets the sentence.
//
// It has to exist because the instant-capture lane runs with NO agent: it is a
// receipt path that stamps the note with today and no time. That is exactly right
// for "just had a protein shake" and exactly wrong for "I had a late dinner last
// night around 9", which the bypass would have silently filed under today. So any
// temporal reference disqualifies the bypass and the turn goes to the full lane,
// where the model reads the whole sentence and resolves the day and the hour.
// Erring toward the full lane is cheap (one ordinary chat turn); erring the other
// way writes the wrong day into the athlete's log.
const MENTIONS_WHEN_RE = new RegExp(
  [
    // named days and relative days
    String.raw`\b(?:yesterday|last\s+night|tonight|today|tomorrow|this\s+morning|this\s+afternoon|this\s+evening|in\s+the\s+(?:morning|afternoon|evening)|earlier|later)\b`,
    String.raw`\b(?:\d+|a|an|a\s+couple(?:\s+of)?|a\s+few|several)\s+(?:min(?:ute)?s?|hours?|hrs?)\s+(?:before|after|later|earlier)\b`,
    String.raw`\b(?:last|past|previous)\s+(?:night|evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday|week)\b`,
    String.raw`\b(?:on\s+)?(?:mon|tues?|wed(?:nes)?|thur?s?|fri|sat(?:ur)?|sun)(?:day)?\b`,
    // elapsed time ("a couple hours ago", "20 min ago")
    String.raw`\b(?:\d+|a|an|a\s+couple(?:\s+of)?|a\s+few|several)\s+(?:min(?:ute)?s?|hours?|hrs?|days?)\s+ago\b`,
    String.raw`\b(?:half\s+an?\s+hour|an?\s+hour\s+or\s+so|a\s+while)\s+ago\b|\bthe\s+(?:night|morning|day)\s+before\b|\b(?:noon|midnight)\b`,
    // a spelled-out clock hour ("at seven", "around nine")
    String.raw`\b(?:at|around|about|by)\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b(?!${PORTION_UNIT})`,
    // explicit clock times ("at 8", "around 9pm", "8:30") — never a portion: "about 30 g
    // of rice", "around 2 slices" are amounts, not hours
    String.raw`\b(?:at|around|about|near|by|before|after|since)\s+\d{1,2}(?::\d{2})?(?!\d|[.,]\d|${PORTION_UNIT})\s*(?:am|pm|o'?clock)?\b`,
    String.raw`\b\d{1,2}:\d{2}\s*(?:am|pm)?\b`,
    String.raw`\b\d{1,2}\s*(?:am|pm)\b`,
    // an explicit calendar date
    String.raw`\b\d{4}-\d{2}-\d{2}\b`,
  ].join("|"),
  "i"
);

export function mentionsWhen(message: string | null | undefined): boolean {
  return MENTIONS_WHEN_RE.test(String(message ?? ""));
}

export function isInstantFoodCaptureDecision(
  decision: ChatRoutingDecision | null | undefined,
  message: string | null | undefined
): boolean {
  if (!decision || decision.lane !== "capture") return false;
  const reasons = decision.reason_codes;
  // A bare photo is cheap to classify in the capture lane, but it is not consent
  // to log food. The receipt-only bypass requires explicit food-log language.
  if (!reasons.includes("explicit_food_log")) return false;
  if (reasons.some((reason) => !INSTANT_FOOD_ALLOWED_REASONS.has(reason))) return false;
  const text = String(message ?? "").trim();
  if (chatMessageRequestsCoaching(text) || chatMessageIsNarrative(text)) return false;
  if (text && (text.includes("?") || QUESTION_LEAD_RE.test(text))) return false;
  // A meal placed in time is a remembering, not a receipt — let the agent read it.
  if (mentionsWhen(text)) return false;
  // The receipt lane runs no agent, so it takes only a sentence that stands alone and is
  // plainly one food log. Eating nothing, a sentence that needs the turn before it ("I had
  // 75g of it", "no, this is lunch"), two meals in one message, and a "had" with no
  // food-shaped object ("I had my usual") are each the agent's to read. A photo's own
  // "Log this meal" is its referent, so a photo turn is exempt from the referent test.
  if (foodIntakeNegated(text)) return false;
  if (mealHeadingCount(text) > 1) return false;
  // A correction, a question without its "?", a lookup or someone else's food is never a
  // row nobody reads (chatRouting.ts foodLogDoubtCue).
  if (foodLogDoubtCue(text)) return false;
  if (!reasons.includes("photo_food_default")) {
    if (messageNeedsPriorTurn(text)) return false;
    if (text && !hasFoodEvidence(text)) return false;
  }
  return true;
}

// Does the coach's message end by ASKING something? Its last sentence carries a "?", or
// reads as a question without one ("Roughly how much."), or follows one ("Did you have rice
// with it? Roughly how much.").
const QUESTION_SENTENCE_LEAD_RE =
  /^(?:(?:and|so|roughly|about)\s+)?(?:how|what|which|did|do|does|was|were|is|are|any|roughly)\b/i;

export function coachMessageAsks(message: string | null | undefined): boolean {
  const sentences = String(message ?? "")
    .trim()
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  const last = sentences.at(-1) ?? "";
  if (last.includes("?") || /\bhow\s+(?:much|many)\b/i.test(last) || QUESTION_SENTENCE_LEAD_RE.test(last)) return true;
  return sentences.length > 1 && (sentences.at(-2) ?? "").includes("?") && last.length <= 60;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A meal written as a list straight after the coach ASKED something is most likely the
// answer ("how much rice was that?") — an amendment to the meal the question is about. The
// receipt lane can only write a new note, so that reply goes to the agent, which reads the
// question. A bare list ("150g rice", "30g oats 200ml milk") answers any question; one under
// its own meal label is a new entry unless the question was about that meal or one of its
// foods ("how much rice was in lunch?" → "lunch 150g rice"). A message that says "log" is a
// new entry whatever came before it. `priorCoachMessage` is the coach's message
// immediately before this one.
export function foodListAnswersCoachQuestion(
  message: string | null | undefined,
  priorCoachMessage: string | null | undefined
): boolean {
  const text = String(message ?? "").trim();
  if (!text || /^log\b/i.test(text) || !readsAsMealList(text)) return false;
  const prior = String(priorCoachMessage ?? "");
  if (!coachMessageAsks(prior)) return false;
  const lead = mealLabelLead(text);
  if (!lead) return true;
  if (new RegExp(String.raw`\b${lead.label}s?\b`, "i").test(prior)) return true;
  return foodRowsFromWords(lead.rest).some((row) =>
    String(row.item)
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((word) => word.length >= 3)
      .some((word) => new RegExp(String.raw`\b${escapeRegExp(word)}\b`, "i").test(prior))
  );
}

// A surface opened to log food (Intake's composer) sends the athlete's words as they
// typed them, with `capture: "food"` on the request. The router needs a capture verb
// AND a food noun to read a message as a food log, and a pasted "oats 60 g / milk
// 250 ml" names neither, so the TURN carries the explicit form "Log food: <words>"
// (or "Log this meal" for a bare photo) for routing and the agent prompt. The chat
// history keeps the athlete's own words; the food row's raw text and summary are
// read back through foodCaptureWords, so neither ever says "Log food:".
const FOOD_CAPTURE_FRAME = "Log food: ";
const FOOD_CAPTURE_PHOTO_FRAME = "Log this meal";
const FOOD_CAPTURE_LOG_FOOD_RE = /^log\s+food\b\s*:?\s*/i;
const FOOD_CAPTURE_LOG_RE = /^log\b\s*:?\s*/i;

export function frameFoodCaptureMessage(text: string | null | undefined, hasImage: boolean): string {
  const trimmed = String(text ?? "").trim();
  // "Open my today's training day" typed into the food box is not a meal: it goes to the
  // coach in the athlete's own words, never framed as a food log (2026-11-07). A meal
  // typed beside the ask ("chicken and rice, start my workout") is still framed: the
  // router logs it on the coach turn that answers the ask.
  if (!hasImage && sessionAskWithoutFood(trimmed)) return trimmed;
  // A leading "log" / "log food" the athlete typed is not doubled.
  const words = trimmed.replace(FOOD_CAPTURE_LOG_FOOD_RE, "").replace(FOOD_CAPTURE_LOG_RE, "").trim();
  if (words) return `${FOOD_CAPTURE_FRAME}${words}`;
  return hasImage ? FOOD_CAPTURE_PHOTO_FRAME : trimmed;
}

// The food itself, with the capture framing above removed — what a food row stores
// as the athlete's words. Only the server's own exact framing is removed; anything
// else the athlete wrote passes through untouched.
export function foodCaptureWords(message: string | null | undefined, hasImage = false): string {
  const text = String(message ?? "").trim();
  if (text.startsWith(FOOD_CAPTURE_FRAME)) return text.slice(FOOD_CAPTURE_FRAME.length).trim();
  if (hasImage && text === FOOD_CAPTURE_PHOTO_FRAME) return "";
  return text;
}

const PHOTO_FOOD_HINT_RE =
  /\b(food|meal|breakfast|lunch|dinner|snack|plate|bowl|ate|eating|calor(?:y|ies)|macro|protein|carb|fat|fiber|weigh(?:ed)?|grams?|oz|serving|portion|recipe|restaurant|label|packag(?:e|ing)|menu)\b/i;
const PHOTO_NON_FOOD_HINT_RE =
  /\b(physique|body|mirror|pose|form|equipment|bike|run|shoe|injur(?:y|ed)?|pain|dexa|scan|lab|blood|chart|screenshot)\b/i;

export function shouldCreatePhotoFoodPlaceholder(message: string | null | undefined): boolean {
  const s = (message ?? "").toString().trim();
  if (!s) return false; // a bare photo must be identified by vision before any food write
  if (PHOTO_FOOD_HINT_RE.test(s)) return true;
  if (PHOTO_NON_FOOD_HINT_RE.test(s)) return false;
  return false;
}

// A meal is useful recovery/fuel context, but it is not by itself evidence that a
// lift should change. This backstop prevents an overreaching chat model from
// turning a food capture into a surprise training intervention. If the athlete
// also reports a training, recovery, pain, or life signal, the targeted coaching
// path remains available.
const FOOD_TURN_RE =
  /\b(food|meal|breakfast|lunch|dinner|snack|plate|bowl|salad|chicken|restaurant|cafe|café|ate|eating|calor(?:y|ies)|macro|protein|carb|fat|fiber|portion|recipe|menu)\b/i;
const TRAINING_SIGNAL_RE =
  /\b(workout|train(?:ing|ed)?|lift(?:ing|ed)?|session|exercise|bench|squat|deadlift|press|row|run|ride|cycle|pain|sore|soreness|injur(?:y|ed)|recovery|sleep|hrv|fatigue|travel|trip|ill|sick)\b/i;
export function isFoodOnlyTurn(message: string | null | undefined, imagePath?: string | null): boolean {
  const text = String(message ?? "");
  return (Boolean(imagePath) || FOOD_TURN_RE.test(text)) && !TRAINING_SIGNAL_RE.test(text);
}

// Identity-level goals must come from an explicit athlete statement, never from
// a coach inference or an answer to a "what should my goal be?" question.
function isExploratoryGoalQuestion(text: string): boolean {
  return /\b(?:what|which)\b.{0,30}\b(?:goals?|targets?|priorities)\b|\b(?:should|could|would)\s+i\b.{0,30}\b(?:goals?|targets?|weigh|train|run|race)\b|\b(?:should|could|would)\s+i\b.{0,40}\b(?:get|drop|come|cut|slim|lean|lose|gain)\b/i.test(
    text
  );
}

export function hasExplicitGoalIntent(message: string | null | undefined): boolean {
  const text = String(message ?? "").trim();
  if (!text) return false;
  if (isExploratoryGoalQuestion(text)) return false;
  return (
    /\bmy\s+(?:new\s+)?(?:goal|goals|priorities)\s+(?:is|are|will be)\b/i.test(text) ||
    /\b(?:set|change|update)\s+(?:my\s+)?(?:goals?|targets?|priorities|discipline)\b/i.test(text) ||
    /\bi\s+(?:want|plan|aim|intend|am going)\s+to\b.{0,80}\b(?:weigh|lose|gain|maintain|run|race|train|lift|cycle|ride|swim|complete|finish)\b/i.test(
      text
    ) ||
    /\b(?:train(?:ing)?\s+for|signed?\s+up\s+for|keep\s+me\b.{0,40}\bready)\b/i.test(text) ||
    // A stated bodyweight DESTINATION is a goal even without the word "goal":
    // "get down to 170 lb", "drop to 170 lbs by October". The unit is required so
    // "drop down to 135" about a barbell load never reads as a bodyweight goal.
    /\b(?:get|drop|come|cut|slim|lean|bring\s+(?:it|me|this))\s+(?:back\s+)?(?:down\s+)?to\s+\d{2,3}(?:\.\d)?\s*(?:lb|lbs|pounds|kg)\b/i.test(
      text
    ) ||
    /\block(?:ing|ed)?\s+(?:it\s+|that\s+)?in\b.{0,60}\b\d{2,3}(?:\.\d)?\s*(?:lb|lbs|pounds|kg)\b|\b\d{2,3}(?:\.\d)?\s*(?:lb|lbs|pounds|kg)\b.{0,40}\block(?:ing|ed)?\s+(?:it\s+|that\s+)?in\b/i.test(
      text
    ) ||
    /\b(?:my|the)\s+goal\b.{0,30}\b\d{2,3}(?:\.\d)?\s*(?:lb|lbs|pounds|kg)\b/i.test(text)
  );
}

// A short message that AGREES or refines a number/date rather than restating the
// whole goal — the shape a confirmation takes at the end of a negotiation ("154 by
// October 20th, then", "okay, let's lock that in"). Never a question.
function carriesGoalAffirmation(text: string): boolean {
  if (!text || isExploratoryGoalQuestion(text)) return false;
  return (
    /\b(?:ok(?:ay)?|yes|yep|yeah|sure|sounds\s+good|deal|agreed?|do\s+that|go\s+with|let'?s|lock(?:ing)?\s+(?:it\s+|that\s+)?in|make\s+it|confirm(?:ed)?|that\s+works)\b/i.test(
      text
    ) ||
    /\b\d{2,3}(?:\.\d)?\s*(?:lb|lbs|pounds|kg)\b/i.test(text) ||
    /\bby\s+(?:early\s+|mid[-\s]?|late\s+|end\s+of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.test(
      text
    ) ||
    /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}(?:st|nd|rd|th)?\b/i.test(text)
  );
}

// Goal negotiation is a CONVERSATION, not one sentence: the athlete states the goal,
// the coach pushes back on the timeline, the athlete confirms a refined number/date.
// A per-message gate reads that final confirmation as inexplicit and silently drops
// the write the athlete believes just happened. So a confirmation-shaped message may
// carry forward an explicit statement from the athlete's OWN recent messages — never
// from the coach's suggestion text, which is not searched at all. A "fresh start"
// archives the thread and closes the window.
export function hasExplicitGoalIntentInContext(
  message: string | null | undefined,
  recentAthleteMessages: readonly string[]
): boolean {
  if (hasExplicitGoalIntent(message)) return true;
  const text = String(message ?? "").trim();
  if (!text || !carriesGoalAffirmation(text)) return false;
  return recentAthleteMessages.some((m) => hasExplicitGoalIntent(m));
}

// Strength objectives are narrower than general profile/race goals: one named lift
// plus a chosen return-to-best or numeric destination. Exploratory "what should I"
// questions and broad comeback talk never create durable state.
export function hasExplicitStrengthObjectiveIntent(message: string | null | undefined): boolean {
  const text = String(message ?? "").trim();
  if (!text) return false;
  if (
    /\b(?:what|which|how (?:much|heavy))\b.{0,45}\b(?:goal|target|lift|bench|squat|deadlift|press)\b|\b(?:should|could|would)\s+i\b/i.test(
      text
    )
  )
    return false;
  const namedLift =
    /\b(?:bench(?: press)?|squat|deadlift|overhead press|ohp|barbell press|dumbbell press|db press|row|pull[- ]?up)\b/i.test(
      text
    );
  if (!namedLift) return false;
  return (
    /\b(?:set|change|update)\s+(?:my\s+)?(?:strength\s+)?(?:goal|target|objective)\b/i.test(text) ||
    /\b(?:set|change|update)\s+(?:my\s+)?(?:bench(?: press)?|squat|deadlift|overhead press|ohp|barbell press|dumbbell press|db press|row|pull[- ]?up)\s+(?:goal|target|objective)\b/i.test(
      text
    ) ||
    /\b(?:my\s+(?:strength\s+)?goal\s+is|i\s+(?:want|aim|plan|intend)\s+to)\b.{0,100}\b(?:return|get back|build|reach|hit)\b/i.test(
      text
    ) ||
    // "Replace my row goal with squat 300", "drop my row goal to 180", "drop my row goal and
    // set squat to 300": a goal named, and the number it becomes.
    /\b(?:replace|swap|switch|trade)\b.{0,60}\bgoal\b.{0,12}\b(?:with|for|to)\b.{0,60}(?:\d|\bbest\b|\bp[br]\b)/i.test(text) ||
    /\b(?:drop|lower|raise|bump|cut|move)\b.{0,40}\bgoal\s+(?:(?:back|down|up)\s+)?to\s+\d/i.test(text) ||
    /\b(?:drop|remove|ditch|scrap|get rid of)\b.{0,40}\bgoal\b.{0,30}\b(?:set|make)\b.{0,60}\d/i.test(text) ||
    /\bgoal\b.{0,30}\d.{0,30}\binstead of\b.{0,40}\bgoal\b/i.test(text) ||
    /\b(?:return|get back)\b.{0,80}\b(?:personal best|\bpb\b|\bpr\b|old max|previous max)\b/i.test(text) ||
    /\bi\s+(?:want|aim|plan|intend)\s+to\b.{0,120}\bback\s+to\s+(?:my\s+)?(?:personal best|\bpb\b|\bpr\b|old max|previous max)\b/i.test(
      text
    )
  );
}

// The training drive is the athlete's own stance ("I can push way harder than this",
// "push me until the block ends", "back to steady"). Like a strength objective it is
// durable state, so only the athlete's OWN sentence may set it: a question ("should I
// push harder?") is a conversation, and the coach suggesting a push is not their word.
// Stepping back is the athlete's word on its own: "back to steady", "stop pushing".
const DRIVE_STEP_BACK_RE =
  /\b(?:back\s+(?:to\s+)?steady|step(?:ping)?\s+back\s+from\s+(?:the\s+)?push|stop\s+pushing|ease\s+off\s+the\s+push|(?:i'?m|i\s+am)\s+done\s+pushing|don'?t\s+push\s+me)\b/i;
// "Back to normal" is a step-back only when the sentence is about the drive — "my sleep
// is back to normal" is news about sleep, never a word about how hard to train.
const DRIVE_BACK_TO_NORMAL_RE = /\bback\s+to\s+normal\b/i;
const DRIVE_CONTEXT_RE =
  /\b(?:push(?:ing)?|drive|throttle|intensity|program|plan|training|block|loads?|harder|heavier)\b/i;
// "I can't push harder", "I don't think I can go heavier" — first-person inability is
// the opposite of a push, never its word.
const DRIVE_INABILITY_RE =
  /\b(?:can'?t|cannot|can\s+not|couldn'?t|not\s+able\s+to|unable\s+to|wasn'?t\s+able\s+to|won'?t\s+be\s+able\s+to|don'?t\s+think\s+i\s+can|no\s+way\s+i\s+can)\s+(?:really\s+|even\s+|actually\s+)?(?:push|go|train|lift|handle|take|do)\b/i;
// A pain/illness clause in the same sentence makes a push phrase narration about the body
// ("I'm not taking the deload because my knee hurts"), never a request for more load. A
// pain that is GONE ("doesn't hurt anymore", "pain-free") is not one.
const DRIVE_PAIN_RE =
  /\b(?:hurts?|hurting|pain(?:ful)?|sore(?:ness)?|injur(?:y|ed|ies)|tweak(?:ed)?|strain(?:ed)?|aches?|aching|niggle|sick|ill|flu|exhausted|wrecked|fried)\b/i;
const DRIVE_PAIN_GONE_RE =
  /\b(?:(?:doesn'?t|does\s+not|don'?t|no\s+longer|isn'?t|not|stopped)\s+(?:\w+\s+){0,1}(?:hurt(?:s|ing)?|ach(?:e|es|ing)|sore)|(?:no|zero)\s+(?:more\s+)?(?:pain|soreness)|pain[-\s]free|(?:the\s+)?(?:pain|soreness)\s+(?:is\s+)?gone)\b/gi;

function drivePushIsNarration(t: string): boolean {
  if (DRIVE_INABILITY_RE.test(t)) return true;
  return DRIVE_PAIN_RE.test(t.replace(DRIVE_PAIN_GONE_RE, " "));
}

export function hasExplicitTrainingDriveIntent(message: string | null | undefined): boolean {
  const text = String(message ?? "").trim();
  if (!text) return false;
  if (/\?\s*$/.test(text) && !/\b(?:can you|could you|please)\b/i.test(text)) return false;
  if (/\b(?:should|could|would)\s+i\b/i.test(text)) return false;
  const t = text.replace(/[‘’]/g, "'");
  if (DRIVE_STEP_BACK_RE.test(t)) return true;
  if (DRIVE_BACK_TO_NORMAL_RE.test(t) && DRIVE_CONTEXT_RE.test(t.replace(DRIVE_BACK_TO_NORMAL_RE, " "))) return true;
  // Everything below RAISES the drive, so a sentence of inability or pain never counts.
  if (drivePushIsNarration(t)) return false;
  return (
    // "push me", "push (me) way harder", "I can push harder than this"
    /\bpush\s+me\b/i.test(t) ||
    /\b(?:push|pushing)\s+(?:it\s+|me\s+)?(?:way\s+|much\s+|a\s+lot\s+|a\s+bit\s+)?(?:harder|heavier|more)\b/i.test(t) ||
    // "keep pushing until the block ends", "push through the end of the block"
    /\b(?:push|pushing)\b.{0,20}\b(?:until|through)\s+(?:the\s+)?(?:end|block|next|\d)/i.test(t) ||
    /\b(?:i\s+(?:can|could)\s+(?:go|train|lift|handle|take|push)|i\s+want\s+(?:to\s+)?(?:go|train|lift))\b.{0,30}\b(?:harder|heavier|more)\b/i.test(
      t
    ) ||
    // "I want to push this block", "let's push this week", "I'm going to push it this cycle"
    /\b(?:i\s+want\s+to|i'?d\s+like\s+to|let'?s|i'?m\s+going\s+to|i'?m\s+gonna|i'?ll|i\s+will|time\s+to)\s+push\b/i.test(t) ||
    /\bpush(?:ing)?\s+(?:it\s+)?(?:this|the|my)\s+(?:block|week|cycle|month|phase|mesocycle|meso)\b/i.test(t) ||
    // "I feel I'm ready for more", "ready to push", "ready for heavier"
    /\b(?:i'?m|i\s+am|i\s+feel\s+(?:like\s+)?(?:i'?m|i\s+am)?|feeling)\s*ready\s+(?:for|to)\s+(?:more|heavier|harder|push|go\s+harder|step\s+(?:it\s+)?up|a\s+(?:bigger|harder|heavier))\b/i.test(
      t
    ) ||
    /\b(?:open\s+(?:up\s+)?the\s+throttle|step\s+it\s+up|turn\s+it\s+up|crank\s+it\s+up)\b/i.test(t) ||
    // "give me more (work|load)" as a whole clause — never "give me more protein ideas"
    /\bgive\s+me\s+more(?:\s+(?:work|load|weight|volume|sets))?\s*(?:[.!,;]|$)/i.test(t) ||
    // Declining a scheduled deload IS a push stance: under push the block's scheduled
    // deload runs as intensification unless the loaded weeks earn it (block-phase.ts).
    /\b(?:skip(?:ping)?|not\s+(?:doing|taking|running|having)|won'?t\s+(?:do|take|run)|don'?t\s+(?:want|need)|no(?:\s+need\s+for)?)\s+(?:the\s+|a\s+|this\s+|that\s+|my\s+)?deload\b/i.test(
      t
    )
  );
}

// "Yes, let's do it" is the athlete's word only beside something the coach OFFERED: the
// open push offer (src/repo/push-offer.ts) or the coach's previous message asking whether
// to open the throttle. Short, not a question, nothing that reverses it.
const DRIVE_AFFIRMATION_RE =
  /\b(?:yes|yeah|yep|yup|sure|ok(?:ay)?|deal|let'?s\s+(?:do\s+(?:it|that|this)|go|push)|do\s+it|go\s+for\s+it|sounds\s+good|open\s+it\s+up|i'?m\s+in|absolutely|definitely)\b/i;
const DRIVE_AFFIRMATION_REVERSAL_RE = /\b(?:not|don'?t|do\s+not|never|hold\s+off|wait|later|maybe|instead|but|no)\b/i;
// The coach's question has to be about the THROTTLE — the push-offer wording
// (src/repo/push-offer.ts OFFER_LINE: "open the throttle", "push you for the next two
// weeks", "open it up for two weeks") or plainly asking to push them harder. Never a bare
// "push": Push is a plan-day name ("Push is still open — want to do it after work?"),
// and "push it to Thursday" moves a session.
const COACH_PUSH_OFFER_RE =
  /\b(?:(?:open(?:ing)?\s+(?:up\s+)?)?the\s+throttle|push(?:ing)?\s+(?:you\s+)?(?:way\s+|a\s+bit\s+|a\s+little\s+)?(?:harder|heavier)|push(?:ing)?\s+(?:you\s+)?(?:for\s+)?(?:the\s+)?(?:next|rest\s+of\s+the|this|two|three|\d+)\s+(?:\w+\s+)?(?:weeks?|block|cycle|phase)|(?:a|the|your)\s+push\s+(?:stance|phase)|open\s+(?:it|things)\s+up\s+for|step\s+it\s+up|turn\s+it\s+up)\b/i;

export function carriesDriveAffirmation(message: string | null | undefined): boolean {
  const text = String(message ?? "")
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (!text || text.length > 80 || text.includes("?") || isLeadingQuestion(text)) return false;
  if (DRIVE_AFFIRMATION_REVERSAL_RE.test(text)) return false;
  return DRIVE_AFFIRMATION_RE.test(text);
}

/** The coach's previous message offered a push and asked (a question about pushing). */
export function coachOfferedPush(message: string | null | undefined): boolean {
  const text = String(message ?? "");
  return text.includes("?") && COACH_PUSH_OFFER_RE.test(text);
}

export function hasExplicitTrainingDriveIntentInContext(
  message: string | null | undefined,
  opts: { priorCoachMessage?: string | null; offerOpen?: boolean } = {}
): boolean {
  if (hasExplicitTrainingDriveIntent(message)) return true;
  if (!carriesDriveAffirmation(message)) return false;
  return opts.offerOpen === true || coachOfferedPush(opts.priorCoachMessage);
}

// THE ATHLETE'S OWN CALORIE TARGET (chat `set_nutrition_target`). Only their sentence
// sets it: one that names calories/the fuel target AND asks for a change or states a
// number ("can you adjust my caloric goals accordingly", "set my calories to 2100",
// "my target is 2,100 kcal") — or a plain yes right after the coach offered a number.
// A question about what the number should be is a conversation, never a write.
const NUTRITION_TARGET_NOUN_RE =
  /\b(?:calori\w*|kcals?|cals|macros?|deficit|(?:calorie|nutrition|nutritional|fuel|food|daily|intake|energy)\s+(?:target|goal|ceiling|budget|number)s?)\b/i;
const NUTRITION_TARGET_CHANGE_RE =
  /\b(?:set|reset|change|adjust|update|lower|raise|drop|reduce|increase|bump|cut|make|move|put|switch|lock|use|go\s+with|apply)\b|\b(?:my|the)\s+(?:new\s+)?(?:calorie\s+|daily\s+|kcal\s+)?(?:target|goal)\s+(?:is|should\s+be)\b/i;
const NUTRITION_TARGET_NUMBER_RE = /\b\d{1,2}[,.\s]?\d{3}\s*(?:kcal|cals?|calories)?\b|\b\d{4}\s*(?:kcal|cals?|calories)\b/i;
const NUTRITION_TARGET_EXPLORE_RE =
  /\b(?:what|which|how\s+(?:much|many|low|high))\b[^.!?\n]{0,50}\b(?:calori\w*|kcals?|cals|target|goal|deficit|eat)\b|\b(?:should|would)\s+i\b|\bis\s+\d[\d,.]*\s*(?:kcal|cals?|calories)?\s+(?:too|enough|ok(?:ay)?|right|good)\b/i;
// A bare number is a log ("I had 2,100 calories today") unless it is named as the target.
const NUTRITION_TARGET_NAMED_RE = /\b(?:target|goal|aim|ceiling|budget)\b|\bto\s+~?\d/i;

export function hasExplicitNutritionTargetIntent(message: string | null | undefined): boolean {
  const text = String(message ?? "").replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (!NUTRITION_TARGET_NOUN_RE.test(text)) return false;
  if (NUTRITION_TARGET_EXPLORE_RE.test(text)) return false;
  // "Can you set my calories to 2,100?" is a request; "Is 2,100 too low?" is not.
  if (/\?\s*$/.test(text) && !/\b(?:can|could|would|will)\s+you\b|\bplease\b/i.test(text)) return false;
  return (
    NUTRITION_TARGET_CHANGE_RE.test(text) ||
    (NUTRITION_TARGET_NUMBER_RE.test(text) && NUTRITION_TARGET_NAMED_RE.test(text))
  );
}

/** The coach's previous message named a calorie number and asked whether to use it. */
export function coachOfferedNutritionTarget(message: string | null | undefined): boolean {
  const text = String(message ?? "");
  return text.includes("?") && /\b(?:calori\w*|kcal|cals)\b/i.test(text) && NUTRITION_TARGET_NUMBER_RE.test(text);
}

export function hasExplicitNutritionTargetIntentInContext(
  message: string | null | undefined,
  opts: { priorCoachMessage?: string | null } = {}
): boolean {
  if (hasExplicitNutritionTargetIntent(message)) return true;
  if (!(carriesDriveAffirmation(message) || carriesPlanApplyAffirmation(message))) return false;
  return coachOfferedNutritionTarget(opts.priorCoachMessage);
}

// A question is a conversation, not an authorization. The coach may still PROPOSE the
// change; it just doesn't carry the athlete's own word with it, so autonomy policy
// decides on its ordinary terms instead of on `explicit_user_request`.
//
// ONE guard for every training-edit gate below. It used to sit on the run gate alone,
// which meant the identical sentence ("Can you make tomorrow's run 8k?") quiet-applied
// through plan_update and held through set_run. Where the two gates disagreed, the
// conservative reading is the one that survives.
// `will` belongs here for the same reason `would` does: the revert gate's own
// per-sentence strip already treats "will you " as the same politeness wrapper as
// "can|could|would you ", so leaving it out of this alternation made one modal flip
// the outcome — "Would you undo that?" was conversation while "Will you undo that?"
// was a veto. Adding it also makes "Will you make tomorrow's run 8k?" a question to
// the plan/run edit gates, which is the point: one reading for one sentence form.
export function isLeadingQuestion(text: string): boolean {
  return /^(?:should|could|would|will|can|what|how|why|is|do|does)\b/i.test(text) && /\?\s*$/.test(text);
}

// "Can you move squats to Monday?" is a polite instruction; "Should I move squats?", "would
// it be better on Monday?" and "I moved my squats yesterday" are talk.
const POLITE_MOVE_RE =
  /^(?:(?:hey|hi|ok(?:ay)?|so|and|please)[,\s]+)*(?:can|could|would|will)\s+(?:you|we)\s+(?:please\s+|just\s+|maybe\s+)*(?:move|swap|switch|put|shift|change|trade|flip|do)\b/i;
// "Could my squats sit on Wednesday?" asks for it as well.
const COULD_MINE_MOVE_RE =
  /^(?:(?:hey|hi|ok(?:ay)?|so|and|please)[,\s]+)*(?:can|could)\s+(?:my|we|i)\b[^.!?]{0,60}\b(?:be|sit|go|land|move|have|get|swap|switch|put)\b[^.!?]{0,60}\b(?:mon|tues|wednes|thurs|fri|satur|sun)days?\b/i;
const MOVE_ASK_RE =
  /\b(?:move|swap|switch|put|shift|change|trade|flip|want|prefer|rather|like|need|let'?s|make|have)\b/i;
// "Squats on Monday please" asks too, but only with a day in it: "yes please" answers something else.
const MOVE_ASK_WITH_DAY_RE = /^(?=.*\b(?:keep|please|instead|not)\b).*\b(?:mon|tues|wednes|thurs|fri|satur|sun)days?\b/i;
const MOVE_REPORT_RE = /\bi\s+(?:already\s+)?(?:did|moved|swapped|switched|squatted|benched|trained|lifted|went|shifted)\b/i;

/** Did they ask for a lift or a day to sit somewhere else in the week? */
export function asksToMoveTraining(message: string | null | undefined): boolean {
  const text = normalizePlanIntentText(message);
  if (!text) return false;
  if (POLITE_MOVE_RE.test(text) || COULD_MINE_MOVE_RE.test(text)) return true;
  return !isLeadingQuestion(text) && (MOVE_ASK_RE.test(text) || MOVE_ASK_WITH_DAY_RE.test(text)) && !(MOVE_REPORT_RE.test(text) && !/\b(?:move|swap|switch|put|shift)\b/i.test(text));
}

// The coach asked about a move ("Want me to put squats on Wednesday, just for this week?",
// "Which calf raises? I can move either to Saturday."): a short answer that is neither a no
// nor a question of its own is theirs to act on.
const COACH_MOVE_OFFER_RE =
  /\b(?:mov(?:e|ed|ing)|swap(?:ped)?|switch(?:ed)?|shift(?:ed)?|trade|put|make)\b[^.!?\n]{0,80}\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|this week|next week)\b/i;
const MOVE_DECLINED_RE = /\b(?:no|nope|nah|not|don'?t|never|leave|keep|forget|cancel|wait|later|maybe)\b/i;

/** asksToMoveTraining, or their answer to the coach's own question about a move. */
export function asksToMoveTrainingInContext(message: string | null | undefined, prior: () => string | null | undefined): boolean {
  if (asksToMoveTraining(message)) return true;
  const text = normalizePlanIntentText(message);
  if (!text || text.length > 80 || text.includes("?") || MOVE_DECLINED_RE.test(text)) return false;
  const asked = String(prior() ?? "");
  return (
    /\?|\b(?:go ahead|say so|say the word|say which|tell me)\b/i.test(asked) &&
    (COACH_MOVE_OFFER_RE.test(asked) || /\bnothing moved\b/i.test(asked))
  );
}

const PLAN_EDIT_VERB_RE =
  /\b(adjust|update|change|edit|fix|make|move|restructure|reshape|rebuild|switch|optimi[sz]e|remove|delete|drop|skip|replace|swap|add)\b/i;
// "Take squats out of my plan": said of the plan itself, never "I took a set off".
const PLAN_TAKE_OUT_RE =
  /(?<!\bi\s)\btake\b[^.!?\n]{1,60}\b(?:out\s+of|off|from)\s+(?:my|the)\s+(?:\w+\s+)?(?:plan|program|programme|split|rotation)\b/i;
const PLAN_EDIT_OBJECT_RE =
  /\b(plan|program|split|session|workout|today['’]?s|today|tonight|exercise|movement|sets?|reps?|bench|press|squat|deadlift|row|run|ride|cardio|lift)\b/i;

// The APPLY half of the athlete's vocabulary. Designing a session with the coach and
// then saying "ok apply it to my program for today" is the most direct instruction
// this gate will ever see, and it used to read as a background signal because none of
// those words were verbs here — the change was drafted, announced, and scheduled onto
// a LATER day whose premise the athlete never agreed to.
//
// Two vocabularies, because they carry different weight:
//   * STRONG apply verbs — "apply", "implement", "go with", "lock in" — mean putting a
//     change into the plan and nothing else, so a pronoun object is enough ("apply it").
//   * CONVERSATIONAL verbs — "use", "put", "set", "load", "make" — are ALSO the ordinary
//     English of REPORTING a session: "I use that machine a lot", "I had to use it with
//     less weight", "my set felt heavy". A pronoun is never enough for them. They need a
//     plan object (plan/program/session/workout/today), an imperative or future frame
//     ("use this for today", "let's use it today"), and a clause that is not narrating
//     something already done.
// Plus the phrases that ARE the whole instruction and name no object ("go ahead", "do
// it") — those say what to do without saying what to do it to, so they only mean
// something beside a proposal (see hasExplicitPlanEditIntentInContext).
const PLAN_APPLY_STRONG_VERB_RE = /\b(?:apply|implement|go\s+with|lock\s+in)\b/i;
const PLAN_APPLY_CONVERSATIONAL_VERB_RE = /\b(?:use|put|set|load|make)\b/i;
const PLAN_APPLY_OBJECT_NOUN_RE = /\b(?:plan|program|programme|split|session|workout|routine|today|tonight)\b/i;
// Imperative ("use this for today", "put that in my plan") or future ("let's use it
// today", "I'll put that in my plan") — never the bare present-tense report, which is
// the same words with the athlete as the subject ("I use that machine a lot").
const PLAN_APPLY_IMPERATIVE_FRAME_RE =
  /^(?:(?:ok(?:ay)?|yes|yeah|yep|sure|please|and|then|now|so|also|just)\s+)*(?:use|put|set|load|make)\b|\b(?:let'?s|we'll|we\s+will|we\s+can|i'll|i\s+will|going\s+to|gonna|please)\s+(?:just\s+)?(?:use|put|set|load|make)\b/i;
// Narration, not instruction: "That was brutal", "I had to use it", "I used the machine".
// A clause that reports is never an authorization, whatever verbs it happens to contain.
const PLAN_APPLY_PAST_NARRATIVE_RE =
  /\b(?:was|were|had|has\s+been|have\s+been)\b|^\s*i\s+(?:\w+ed|used|put|set|made|did|felt|went|ran|took|got|kept|tried)\b/i;
const PLAN_APPLY_STANDALONE_RE =
  /\b(?:go\s+ahead|go\s+for\s+it|do\s+it|lock\s+(?:it|that|this)\s+in|let'?s\s+do\s+(?:it|that|this))\b/i;
const PLAN_APPLY_PRONOUN_RE = /\b(?:it|that|this|these|those|them)\b/i;

function normalizePlanIntentText(message: string | null | undefined): string {
  return String(message ?? "")
    .replace(/[‘’]/g, "'")
    .trim();
}

// One clause at a time, because a single message mixes registers: "That was brutal. I
// had to use it with less weight." narrates in both of its clauses, while "use it today,
// I had a rough morning" instructs in the first and narrates in the second. Whether the
// verb sits in a narrating clause or an instructing one IS the question.
function planIntentClauses(text: string): string[] {
  return text
    .split(/[.!?;,\n]+/)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

// Does this clause name an apply instruction AND the thing it applies to? This is the
// reading that stands on its own, with no coach message beside it.
function clauseNamesPlanApply(clause: string): boolean {
  if (PLAN_APPLY_PAST_NARRATIVE_RE.test(clause)) return false;
  if (PLAN_APPLY_STRONG_VERB_RE.test(clause) && PLAN_EDIT_OBJECT_RE.test(clause)) return true;
  return (
    PLAN_APPLY_CONVERSATIONAL_VERB_RE.test(clause) &&
    PLAN_APPLY_OBJECT_NOUN_RE.test(clause) &&
    PLAN_APPLY_IMPERATIVE_FRAME_RE.test(clause)
  );
}

// A go-ahead with no object of its own: "go ahead", "do it", "apply it", "go with that".
function clauseCarriesGoAhead(clause: string): boolean {
  if (PLAN_APPLY_PAST_NARRATIVE_RE.test(clause)) return false;
  if (PLAN_APPLY_STANDALONE_RE.test(clause)) return true;
  return PLAN_APPLY_STRONG_VERB_RE.test(clause) && PLAN_APPLY_PRONOUN_RE.test(clause);
}

// The athlete's sentence naming its OWN instruction: an edit verb with a concrete object
// ("remove Incline Bench"), or an apply verb with a plan object ("apply it to my program
// for today"). Nothing here needs the coach's previous message to be understood, which is
// why this — not the go-ahead shapes below — is what the apply path short-circuits on.
export function hasSelfContainedPlanEditIntent(message: string | null | undefined): boolean {
  const text = normalizePlanIntentText(message);
  if (!text) return false;
  if (isLeadingQuestion(text)) return false;
  const objects = withoutPlanAsVerb(text);
  if (PLAN_EDIT_VERB_RE.test(objects) && PLAN_EDIT_OBJECT_RE.test(objects)) return true;
  if (PLAN_TAKE_OUT_RE.test(objects)) return true;
  return planIntentClauses(objects).some(clauseNamesPlanApply);
}

// "I plan on doing bloodwork next month" names no plan: there "plan" is the athlete's own
// verb, and read as an object it turned "optimize further … I plan on …" into a plan edit
// (2026-11-12). Only the subject-and-verb is removed, so "I plan to swap bench for dips"
// still reads its own instruction.
const PLAN_AS_VERB_RE =
  /\b(?:i|we|i'm|i\s+am|we're|we\s+are|i'll|we'll|i\s+will|we\s+will)\s+(?:also\s+|still\s+|now\s+|was\s+)?plan(?:s|ned|ning)?\s+(?:on|to)\b/gi;
function withoutPlanAsVerb(text: string): string {
  return withoutLiftGoal(text.replace(PLAN_AS_VERB_RE, " "));
}

// "Drop my row goal" lets go of a goal; it is no instruction to take rows out of the plan.
// Only the goal's own words go, so "drop my row goal and swap squats for lunges" still asks.
const LIFT_GOAL_WORDS_RE =
  /\b(?:my|the|a|that)\s+(?:(?!(?:my|the|a|and|to|in|from|with|for|plan|program|week)\b)[\w'-]+\s+){0,4}goals?\b/gi;
function withoutLiftGoal(text: string): string {
  if (!/\bgoals?\b/i.test(text) || !(strengthGoalDropWords(text) || strengthGoalRestoreWords(text))) return text;
  return text.replace(LIFT_GOAL_WORDS_RE, " ");
}

// Does the athlete's OWN writing ask for the coach's view? A question mark or an
// opinion ask ("WDYT", "thoughts") outside anything pasted: a fenced block or a quoted
// line is someone else's text (a doctor's note, a lab export) and its punctuation is not
// the athlete asking. A reply to a message like this is an answer first, whatever else
// the turn wrote.
const OPINION_ASK_RE =
  /\b(?:wdyt|what\s+do\s+you\s+think|what\s+would\s+you\s+(?:do|suggest|recommend)|thoughts|your\s+(?:take|view|opinion|analysis|point\s+of\s+view))\b/i;
export function messageAsksForAnswer(message: string | null | undefined): boolean {
  const own = String(message ?? "")
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n");
  return own.includes("?") || OPINION_ASK_RE.test(own);
}

export function hasExplicitPlanEditIntent(message: string | null | undefined): boolean {
  const text = normalizePlanIntentText(message);
  if (!text) return false;
  if (isLeadingQuestion(text)) return false;
  if (hasSelfContainedPlanEditIntent(text)) return true;
  return planIntentClauses(text).some(clauseCarriesGoAhead);
}

// A go-ahead in a conversation — the coach laid out a session, the athlete said yes — is
// the athlete's own instruction even though the sentence names no object. But a go-ahead
// is only a go-ahead when it says what to DO. "ok", "great", "thanks", "yeah that was
// rough", "I felt strong on it" are SENTIMENT: the ordinary noise of talking about a
// session that already happened, and reading them as consent let an acknowledgment reach
// into the plan. So the message must carry an apply phrase of its own ("apply it", "go
// ahead", "do it", "lock it in", "set it up"); the agreement words that usually wrap it
// ("ok", "sounds good", "that works", "yes") are optional decoration, never the signal.
// Still deliberately narrow beyond that: short, not a question, nothing that reverses it.
const PLAN_AFFIRMATION_MAX_CHARS = 120;
const PLAN_APPLY_PHRASE_RE =
  /\b(?:apply|implement|go\s+ahead|go\s+for\s+it|do\s+it|do\s+that|let'?s\s+do\s+(?:it|that|this)|lock\s+(?:it|that|this)\s+in|go\s+with\s+(?:it|that|this)|(?:set|put|queue|line)\s+(?:it|that|this)\s+up|put\s+(?:it|that|this)\s+in|run\s+with\s+(?:it|that)|make\s+it\s+happen)\b/i;
const PLAN_AFFIRMATION_REVERSAL_RE = /\b(?:not|don'?t|do\s+not|never|hold\s+off|wait|later|maybe|instead|but)\b/i;

export function carriesPlanApplyAffirmation(message: string | null | undefined): boolean {
  const text = normalizePlanIntentText(String(message ?? "").replace(/\s+/g, " "));
  if (!text || text.length > PLAN_AFFIRMATION_MAX_CHARS) return false;
  if (text.includes("?") || isLeadingQuestion(text)) return false;
  if (PLAN_AFFIRMATION_REVERSAL_RE.test(text)) return false;
  return PLAN_APPLY_PHRASE_RE.test(text);
}

// Does the coach's message spell out a session at all? Deterministic and server-side on
// purpose: what turns a go-ahead into the athlete's own instruction is the shape of what
// they are agreeing to, never the model's own claim about it. Two or more prescription
// lines ("Deadlift 3×5 @ 165", "Split squat 2x10–12") is a spelled-out session; one stray
// number in prose is not. Whether that session is PROPOSED or merely read back is a
// second question, asked by readsAsSessionProposal below.
const SESSION_PRESCRIPTION_LINE_RE = /\b\d{1,2}\s*[x×*]\s*\d{1,2}(?:\s*(?:[-–—]|to)\s*\d{1,2})?\b/i;
const SESSION_PRESCRIPTION_MIN_LINES = 2;

export function draftsSessionPrescription(message: string | null | undefined): boolean {
  const lines = String(message ?? "").split(/\r?\n/);
  let matched = 0;
  for (const line of lines) {
    if (!SESSION_PRESCRIPTION_LINE_RE.test(line)) continue;
    matched += 1;
    if (matched >= SESSION_PRESCRIPTION_MIN_LINES) return true;
  }
  return false;
}

// Prescription lines alone are not a proposal. Three of them is simply how the coach
// describes ANY training day, including the one the athlete just finished — so a
// read-back followed by "ok, thanks" would have satisfied the go-ahead path. A proposal
// also FRAMES the lines as something not yet done ("here's the session", "here's what
// I'd run", "proposed", "queued", "want me to apply this?").
const SESSION_PROPOSAL_FRAME_RE = new RegExp(
  [
    String.raw`\bhere(?:'s| is)\s+(?:the|a|an|your|today'?s?|tomorrow'?s?|what)\b`,
    String.raw`\bi(?:'d| would)\s+(?:suggest|recommend|go|run|keep|swap|start|do|put)\b`,
    String.raw`\bpropos(?:e|es|ed|al|ing)\b`,
    String.raw`\bsuggest(?:s|ion|ed|ing)?\b`,
    String.raw`\bqueued?\b`,
    String.raw`\bdraft(?:s|ed|ing)?\b`,
    String.raw`\bfor\s+today\s*:`,
    String.raw`\bwant\s+me\s+to\b`,
    String.raw`\bshall\s+i\b`,
    String.raw`\b(?:apply|set|lock|queue)\s+(?:this|that|it)\s*(?:up|in)?\s*\?`,
    String.raw`\bhow(?:'s| does| do)\s+(?:this|that|these)\s+(?:look|sound)\b`,
  ].join("|"),
  "i"
);
// …and it is never a report of work already logged. This is the read-back the athlete
// answers with "ok thanks" or "yeah that was rough", and nothing in it is on the table.
const COMPLETED_SESSION_READBACK_RE = new RegExp(
  [
    String.raw`\byou\s+(?:did|hit|logged|finished|completed|ran|lifted|knocked)\b`,
    String.raw`\byou'?ve\s+(?:logged|done|finished|completed|hit)\b`,
    String.raw`^\s*today'?s\s+session\s*:`,
    String.raw`\bnice\s+work\b`,
    String.raw`\bthat'?s\s+(?:logged|in\s+the\s+books)\b`,
    String.raw`\blogged\s+(?:today|this\s+morning|earlier)\b`,
  ].join("|"),
  "im"
);

export function readsAsSessionProposal(message: string | null | undefined): boolean {
  const text = normalizePlanIntentText(message);
  if (!text) return false;
  if (!draftsSessionPrescription(text)) return false;
  if (COMPLETED_SESSION_READBACK_RE.test(text)) return false;
  return SESSION_PROPOSAL_FRAME_RE.test(text);
}

// The plan-edit gate read across the turn boundary, and the ONLY path a go-ahead takes.
// It asks two questions, and needs both: did the athlete say something apply-shaped
// ("ok apply it", never a bare "ok thanks"), and was there a PROPOSAL to apply?
// `priorAssistantMessage` is the coach's immediately preceding message in the live thread
// and `priorAssistantDrafted` is the server's own record that the same turn stored a plan
// draft; either one answers the second question. The model cannot reach any of these
// inputs, so it can never grant itself explicit status.
//
// A sentence that names its own instruction ("apply it to my program for today") skips
// the whole thing — but a bare "apply it" does not, because what it applies to lives in
// the coach's message, and if that message was a read-back there is nothing to apply.
export function hasExplicitPlanEditIntentInContext(
  message: string | null | undefined,
  priorAssistantMessage: string | null | undefined,
  priorAssistantDrafted = false
): boolean {
  if (hasSelfContainedPlanEditIntent(message)) return true;
  if (!carriesPlanApplyAffirmation(message)) return false;
  return priorAssistantDrafted || readsAsSessionProposal(priorAssistantMessage);
}

// "Swap the third one", "drop #5", after the coach laid the lifts out: an instruction in full,
// whose object is a place in that list. Only their edit verb and a position count, only over a
// list of doses not yet done, so a list of meals or a finished session is never edited.
const LIST_PLACE = String.raw`(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|\d{1,2}(?:st|nd|rd|th)|(?:number\s+|#\s?)\d{1,2})`;
const LIST_LEAD = String.raw`^(?:(?:ok(?:ay)?|yes|please|and|also|now|actually|hey|then|just|oh)[\s,]+)*`;
const LIST_THING = String.raw`(?:\s+(?:one|lift|exercise|movement))?(?:\s+(?:too|as\s+well|also|again))?`;
// What they add after a pause is a reason, unless it takes the ask back or only wonders.
const LIST_REASON = String.raw`(?:\s*[,;:.–—-]\s*(?!.*\b(?:maybe|might|not\s+sure|should|keep|leave|stays?|fine|good|great|okay|love|like\s+it\s+as)\b)[^?]*)?`;
const LISTED_LIFT_RE = new RegExp(
  String.raw`${LIST_LEAD}(?:(?:can|could|would)\s+you\s+(?:please\s+)?)?(?:let'?s\s+)?(?:swap|replace|change|switch|drop|remove|delete|skip|lose|take\s+out)\s+(?:out\s+)?(?:the\s+)?(${LIST_PLACE})${LIST_THING}(?:(?:\s+(?:out|for|with|please|today|tonight|to)\b.*)?[\s.!?]*|${LIST_REASON})$`,
  "i"
);
const LISTED_PLACE_ONLY_RE = new RegExp(String.raw`${LIST_LEAD}(?:the\s+)?(${LIST_PLACE})${LIST_THING}${LIST_REASON}[\s.!]*$`, "i");
const LISTED_DOSE_RE = /\b\d{1,2}\s*(?:[x×*]\s*\d{1,3}|sets?\b)|\b\d{1,3}\s+(?:[a-z]+\s+)?reps?\b/i;

export function editsListedLift(message: string | null | undefined, coachList: () => string | null | undefined): boolean {
  return LISTED_LIFT_RE.test(normalizePlanIntentText(message)) && listsLiftsToDo(coachList());
}

/** "And the last one, my elbow doesn't like it": a place with no verb. Null when it is not one. */
export function listedPlaceOnly(message: string | null | undefined, coachList: () => string | null | undefined): string | null {
  const place = LISTED_PLACE_ONLY_RE.exec(normalizePlanIntentText(message))?.[1]?.toLowerCase() ?? null;
  return place && listsLiftsToDo(coachList()) ? place : null;
}

// What they did another day, or a run, is why a dose is what it is ("12 reps, you did 120 last time").
const EARLIER_DAY_RE =
  /\b(?:last\s+(?:time|week|month|session|night|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|yesterday|(?:on|since)\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:days?|weeks?)\s+ago|you\s+ran)\b/i;
const SESSION_DONE_RE = /\bnice\s+work\b|\bthat'?s\s+(?:logged|in\s+the\s+books)\b/i;

/**
 * Doses still to do, not a report of a session done. What leads up to the list, its own
 * lines and a sign-off can say it is done; an earlier day or this morning's run does not.
 */
function listsLiftsToDo(list: string | null | undefined): boolean {
  const lines = String(list ?? "").split(/\r?\n/).filter((line) => line.trim());
  const doses = lines.filter((line) => LISTED_DOSE_RE.test(line));
  if (doses.length < SESSION_PRESCRIPTION_MIN_LINES) return false;
  const head = lines.slice(0, lines.indexOf(doses[0]));
  const says = [...head, ...doses].flatMap((line) => line.split(/[();]|,\s|[.!?]\s/)).filter((part) => !EARLIER_DAY_RE.test(part));
  return !SESSION_DONE_RE.test(lines.join("\n")) && !says.some((part) => COMPLETED_SESSION_READBACK_RE.test(normalizePlanIntentText(part)));
}

// Today's session in the athlete's own words: the `startSession` gate (open what Today
// has — "let's start today's session", "open my workout") and the `todaySession` gate
// (build or change it — "make it a full upper body today", "can you make today's session
// longer?"). Both are read by ONE positive reading in chatRouting.ts ("Session asks":
// whose session, which day, what object, not negated), which the router also uses to
// put the turn on the coach lane. "Let's start today's session" is never a build:
// opening what is there never licenses replacing the day.

/** The athlete asks for today's session to be BUILT or CHANGED (the `todaySession` gate). */
export function hasExplicitTodaySessionIntent(message: string | null | undefined): boolean {
  return chatMessageBuildsTodaySession(message);
}

/**
 * The athlete asks to START or OPEN today's session (the `startSession` gate): "let's start
 * today's session", "open my workout", or a bare "…and let's start" beside a build ask.
 * Opening only — it never licenses a new session.
 */
export function hasExplicitStartSessionIntent(message: string | null | undefined): boolean {
  if (chatMessageStartsSession(message)) return true;
  return messageHasBareStart(message) && chatMessageBuildsTodaySession(message);
}

/** The coach's previous message offered to set up / build / change today's session (not merely open it). */
export function coachOfferedTodaySession(priorCoachMessage: string | null | undefined): boolean {
  return coachOfferAboutTodaySession(priorCoachMessage) === "build";
}

/** The coach's previous message offered only to OPEN today's session ("Want me to open today's session?"). */
export function coachOfferedToOpenTodaySession(priorCoachMessage: string | null | undefined): boolean {
  return coachOfferAboutTodaySession(priorCoachMessage) === "open";
}

// "Want me to open it?" — an open offer whose object is only a pronoun. It is the open
// the go-ahead answers unless the same message laid a session out (then that session is
// what "go ahead" agrees to, and it is a build).
const COACH_OPEN_IT_OFFER_RE =
  /\b(?:want\s+me\s+to|shall\s+i|should\s+i)\s+(?:(?:go\s+ahead\s+and|just)\s+)?(?:open|start|begin|pull\s+up|bring\s+up|launch|kick\s+off)\s+(?:it|that|this)(?:\s+up)?(?:\s+for\s+you)?\s*\?/i;

/**
 * A go-ahead ("yes, set it up", "go ahead") read against the coach's message before it:
 * "build" after the coach laid out a session for today or offered to set one up as
 * today's, "open" after the coach only offered to open today's own session, else null. A
 * coach message about another day or another person is no offer about today's session.
 */
export function todaySessionGoAhead(
  message: string | null | undefined,
  priorCoachMessage: string | null | undefined
): "build" | "open" | null {
  const applyShaped = carriesPlanApplyAffirmation(message);
  // A plain "yes" is enough to OPEN what is there (nothing is built or replaced); a build
  // still needs the apply-shaped go-ahead ("yes, set it up", "go ahead").
  if (!applyShaped && !carriesDriveAffirmation(message)) return null;
  const offer = coachOfferAboutTodaySession(priorCoachMessage);
  if (offer === "open") return "open";
  if (!applyShaped) return null;
  if (offer === "build") return "build";
  if (coachMessageIsForAnotherDay(priorCoachMessage)) return null;
  if (readsAsSessionProposal(priorCoachMessage)) return "build";
  return COACH_OPEN_IT_OFFER_RE.test(String(priorCoachMessage ?? "").replace(/[‘’]/g, "'")) ? "open" : null;
}


// A run prescription is durable training state, so the athlete's own words are what
// authorize writing it directly (explicit_user_request).
export function hasExplicitRunEditIntent(message: string | null | undefined): boolean {
  const text = String(message ?? "")
    .replace(/[‘’]/g, "'")
    .trim();
  if (!text) return false;
  if (isLeadingQuestion(text)) return false;
  const verb =
    /\b(?:make|set|change|adjust|update|move|drop|cut|shorten|lengthen|extend|bump|raise|lower|swap|replace|add|turn|keep)\b/i;
  const object =
    /\b(?:runs?|running|jog|jogging|mileage|tempo|intervals?|long run|easy run|quality run|threshold|shakeout)\b/i;
  return verb.test(text) && object.test(text);
}

// A symptom record is a bounded factual capture, but still durable health-adjacent
// state. The model may only write it when the athlete independently asks Cairn to
// record it; merely mentioning pain or asking a question is not mutation authority.
export function hasExplicitSymptomReportIntent(message: string | null | undefined): boolean {
  const text = String(message ?? "")
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return false;
  const write = /\b(?:log|record|note|track|save|add|report)\b/i;
  const symptom = /\b(?:pain|painful|ache|aching|aches|hurt|hurts|sore|soreness|discomfort|niggle)\b/i;
  const resolvedOrNegated =
    /\b(?:resolved|pain[- ]free|no longer (?:hurts?|aching|aches|sore|painful)|not (?:in pain|hurting|aching|sore|painful)|(?:does(?:n't|nt| not)|did(?:n't|nt| not)) (?:hurt|ache)|(?:is(?:n't|nt| not)|was(?:n't|nt| not)) (?:hurting|aching|sore|painful)|(?:pain|ache|aching|soreness|discomfort|niggle) (?:(?:is|has|feels?) (?:gone|resolved|cleared)|(?:went|has gone) away)|no (?:pain|ache|aching|soreness|discomfort|niggle))\b/i;
  const negatedWrite =
    /\b(?:do not|don't|dont|never|stop|avoid)\b[\s\S]{0,32}\b(?:log|record|note|track|save|add|report)\b/i;
  return write.test(text) && symptom.test(text) && !resolvedOrNegated.test(text) && !negatedWrite.test(text);
}

// Closing a pain note is the athlete's call, not the coach's read. The model may
// only close one when they say so in this turn — a good session, a week of silence,
// or a question about how it's going is never authority to close the record.
export function hasExplicitSymptomResolveIntent(message: string | null | undefined): boolean {
  const text = String(message ?? "")
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return false;
  if (/\?\s*$/.test(text)) return false;
  const subject =
    /\b(?:pain|painful|ache|aching|aches|hurt|hurts|hurting|sore|soreness|discomfort|niggle|symptom|injury|knee|knees|shoulder|shoulders|elbow|elbows|wrist|hip|hips|groin|glute|back|lumbar|ankle|ankles|achilles|calf|calves|shin|foot|feet|forearm|note)\b/i;
  const closeCommand =
    /\b(?:close|resolve|clear)\b|\bmark(?:\s+(?:it|that|them))?\s+(?:as\s+)?(?:resolved|healed|better|fine|done)\b/i;
  const healed =
    /\b(?:healed|all better|resolved|pain[- ]free|no longer (?:hurts?|hurting|aching|sore|painful|bothering)|(?:is|has|are) (?:gone|cleared)|cleared up|went away|no (?:more )?(?:pain|ache|aching|soreness|discomfort|niggle))\b/i;
  const negated = /\b(?:do not|don't|dont|never|not|stop)\b[\s\S]{0,24}\b(?:close|resolve|clear|mark)\b/i;
  if (negated.test(text)) return false;
  return subject.test(text) && (closeCommand.test(text) || healed.test(text));
}
