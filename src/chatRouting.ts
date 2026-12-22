import { foodRowsFromWords, mealLabelLead, startsWithFoodQuantity, statedMealSlot } from "./foodCapture.js";

export const CHAT_ROUTING_POLICY_VERSION = "chat-routing-v1" as const;

export const CHAT_LANES = ["capture", "coach", "deep"] as const;
export type ChatLane = (typeof CHAT_LANES)[number];

export const CHAT_ROUTING_REASON_CODES = [
  "photo_food_default",
  "explicit_food_log",
  "food_statement",
  "explicit_activity_log",
  "explicit_weight_log",
  "explicit_supplement_log",
  "capture_correction",
  "capture_confirmation",
  "ordinary_chat",
  "routine_coaching",
  "ambiguous_intent",
  "non_food_image",
  "explicit_fast_request",
  "clinical_or_injury",
  "lab_or_imaging",
  "medication_interaction",
  "goal_identity",
  "plan_restructure",
  "current_research",
  "multi_constraint",
  "explicit_deep_request",
  "mixed_risk",
] as const;
export type ChatRoutingReasonCode = (typeof CHAT_ROUTING_REASON_CODES)[number];

export interface ChatRoutingDecision {
  policy_version: typeof CHAT_ROUTING_POLICY_VERSION;
  lane: ChatLane;
  reason_codes: ChatRoutingReasonCode[];
}

export interface ChatRoutingInput {
  message?: unknown;
  has_image?: boolean;
  capture_confirmation?: boolean;
  /** A food note was captured recently, so a bare "add/also X" is likely a meal amendment. */
  recent_food_capture?: boolean;
  /** The meal labels already on today's log or just captured, when the caller knows them. */
  recent_food_meals?: readonly string[];
  /** Where the talk stands (chatTalkState). Left out, nothing below that turns on it applies. */
  talk?: ChatTalkState;
}

/**
 * What the message before this one leaves open. `asked`: the coach asked something, so
 * these words may be the answer. `open`: a talk is under way. `receipt`: the last thing said
 * was a food receipt. `quiet`: nothing recent to answer.
 */
export type ChatTalkState = "asked" | "open" | "receipt" | "quiet";

// Mirrors ReasoningLevel in agents.ts (kept a standalone literal so this policy
// module stays free of the CLI-adapter layer). A provider that tops out lower
// degrades in resolveAgentProfileForClass.
//
// "max" is verified against both pinned CLIs, but the two reject it differently.
// Claude's --effort validates at spawn. Codex's model_reasoning_effort does NOT:
// the config enum is broader than any single model accepts, an unsupported value
// parses fine, and the rejection ("Reasoning effort `X` is not supported for model
// `Y`") arrives at REQUEST time — which runAgentWithFallback reads as a dead agent
// rather than a bad flag. So on codex "max" is gated by whichever model that CLI
// resolves, not by this list. See the codex model_note in agents.json.
export const CHAT_REASONING_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export type ChatReasoningLevel = (typeof CHAT_REASONING_LEVELS)[number];

export interface ChatProfileBinding {
  model?: string;
  reasoning?: ChatReasoningLevel;
}

export type ProviderProfileBindings<K extends string> = Partial<Record<K, ChatProfileBinding>>;
export type ProfileBindings<K extends string> = Record<string, ProviderProfileBindings<K>>;
export type ChatProviderProfileBindings = ProviderProfileBindings<ChatLane>;
export type ChatProfileBindings = ProfileBindings<ChatLane>;

export interface ResolvedChatProfile {
  model?: string;
  // Absent only on the legacy single-profile path when the person bound a model class
  // but no lane exists to pick an effort from: the CLI keeps its own effort.
  reasoning?: ChatReasoningLevel;
}

// Which provider-neutral model class each chat lane belongs to, so the person's ONE
// Settings -> Agents choice (settings.model_class_bindings: Everyday = fast, Deep work =
// deep) governs chat as well as the ops. Kept a string literal (mirrors ModelClass in
// agents.ts) so this policy module stays free of the CLI-adapter layer. The legacy
// single-profile path has no lane and reads the everyday class.
export type ChatModelClass = "fast" | "deep";
export const CHAT_LANE_MODEL_CLASS: Record<ChatLane, ChatModelClass> = {
  capture: "fast",
  coach: "fast",
  deep: "deep",
};
// The coach lane's MODEL may have its own binding (`model_class_bindings[provider].coach`,
// "Opus for coaching, Sonnet for capture"); unbound it reads `fast`, exactly as before. The
// lane's AGENT ORDER and everything else still follow CHAT_LANE_MODEL_CLASS (coach = fast).
export type ChatBindingClass = ChatModelClass | "coach";
export type ChatClassModelBindings = Record<string, Partial<Record<ChatBindingClass, string>>>;

/** The binding key a lane's model is read from: the coach lane its own `coach` key, every other lane its class. */
export function chatLaneBindingClass(lane: ChatLane): ChatBindingClass {
  return lane === "coach" ? "coach" : CHAT_LANE_MODEL_CLASS[lane];
}

/** The model the person bound to `modelClass` for `provider`, or undefined (CLI default). An unbound `coach` reads `fast`. */
export function classBoundChatModel(
  provider: string | null | undefined,
  modelClass: ChatBindingClass,
  classBindings: ChatClassModelBindings | null | undefined
): string | undefined {
  const name = String(provider ?? "").trim();
  const read = (cls: ChatBindingClass): string | undefined => {
    const value = name ? classBindings?.[name]?.[cls] : undefined;
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  };
  return read(modelClass) ?? (modelClass === "coach" ? read("fast") : undefined);
}

const LANE_RANK: Record<ChatLane, number> = { capture: 0, coach: 1, deep: 2 };
const LANE_SET = new Set<string>(CHAT_LANES);
const REASON_SET = new Set<string>(CHAT_ROUTING_REASON_CODES);
const REASONING_SET = new Set<string>(CHAT_REASONING_LEVELS);
// Effort follows what a wrong answer costs, not what is cheapest. Capture is a receipt
// and stays low. A coach turn reads the athlete's numbers (intake, pace, load) and
// answers in words about them, and on 2026-10-16 the same low lane mis-added the day's
// calories twice and treated a social run's pace as lost fitness; so coach is medium
// unless the athlete asked for quick (`explicit_fast_request`). The deep lane keeps high.
const DEFAULT_REASONING: Record<ChatLane, ChatReasoningLevel> = {
  capture: "low",
  coach: "medium",
  deep: "high",
};

// The deep lane exists for risk AND for structure. High effort is for the first kind only:
// a clinical, injury, lab or medication turn is where a plausible-but-wrong answer costs
// most. A plan restructure, a goal change, a research or multi-constraint ask is a harder
// question, not a riskier one, and medium holds it (measured 2026-10-16: no op that passed
// at medium needed high). With no reasons given, the lane keeps its high default.
const HIGH_EFFORT_DEEP_REASONS: readonly string[] = ["clinical_or_injury", "lab_or_imaging", "medication_interaction"];

function laneReasoning(lane: ChatLane, reasonCodes?: readonly string[]): ChatReasoningLevel {
  if (lane === "coach" && reasonCodes?.includes("explicit_fast_request")) return "low";
  if (lane === "deep" && reasonCodes?.length && !reasonCodes.some((r) => HIGH_EFFORT_DEEP_REASONS.includes(r))) return "medium";
  return DEFAULT_REASONING[lane];
}

const CLINICAL_OR_INJURY =
  /\b(?:clinical|clinician|doctor|physician|diagnos(?:e|is|ed)|symptom|injur(?:y|ed)|pain|rehab|surgery|infection|disease|condition|sore|swollen|swelling|chest pain|severe (?:abdominal )?pain|(?:can(?:not|'t)|unable to) bear weight|(?:can(?:not|'t)|unable to) walk|popped|pop(?:ped)?|stress fracture|unsafe|as fast as possible)\b/i;
const LAB_OR_IMAGING =
  /\b(?:bloodwork|blood work|lab(?:s|work| result)?|biomarker|mri|ct scan|x-?ray|ultrasound|imaging|scan result|dexa|\b(?:ldl|hdl|a1c|hba1c|triglycerides?|ferritin|apob)\s*(?:is|was|of|:|=)?\s*\d+(?:\.\d+)?)\b/i;
const MEDICATION =
  /\b(?:medication|medicine|prescription|dosage|dose|drug|side effect|interaction|insulin|warfarin|antibiotics?|metformin|statin|ssri|blood pressure medicine)\b/i;
const GOAL_IDENTITY =
  /\b(?:(?:change|switch|replace|rethink|set|reset|choose)\s+(?:a |my )?(?:new\s+)?goal|goal\s+(?:is|should be|mode)|(?:lose|gain)\s+(?:weight|fat|muscle)|bulk(?:ing)?|(?<!steel[- ])cut(?:ting)?(?![- ]?out\s+(?:blocks?|squares?|pieces?|strips?|bites?)\b)|maintenance\s+goal|new goal)\b/i;
const PLAN_RESTRUCTURE =
  /\b(?:restructure|overhaul|redesign|rebuild|rewrite|replace)\s+(?:my\s+)?(?:whole\s+)?(?:training\s+)?(?:plan|program|split|week|meals?)|\b(?:change|switch)\s+(?:my\s+)?(?:training\s+)?(?:split|plan|program)\b|\bswitch me from\b|\bmove\s+(?:all|my)\s+.*\bday(?:s)?\b/i;
const CURRENT_RESEARCH =
  /\b(?:research|look up|browse|current (?:evidence|nutrition|race weather|weather|guidance|guidelines|menu)|latest (?:evidence|research|guidance|guidelines|studies)|systematic review|meta-analysis|find\s+(?:the\s+)?current|nearby (?:cafe|restaurant)|(?:restaurant|airport)\s+(?:menu|tonight)|menu at|where\s+(?:should|can)\s+(?:we|i)\s+(?:go|eat)\b|find\s+(?:a\s+)?(?:good\s+)?restaurant\s+(?:near|nearby)|where\s+(?:should|can)\s+i\s+eat\s+nearby)\b/i;
// ---- Current outside-world information ------------------------------------------------
// The narrow CURRENT_RESEARCH list above names a few phrasings. Most asks for what is
// happening in the world do not use them ("is there something cool happening around
// Boston area?", "do the actual search"), and on 2026-11-22 two such turns ran with web
// search off and answered from memory. So the deterministic layer reads two shapes:
//   1. an explicit ask to search or look something up online, whatever else it says;
//   2. a question about a dated real-world thing the app cannot know: an event, race or
//      venue asked about as a DISCOVERY ("any", "some", "which", "happening") or at a
//      PLACE ("around Boston", "near me"), a world fact (registration, prices, opening
//      hours, weather, news) with a place, a time or an event beside it, or
//      "latest/upcoming <world thing>".
// It stays conservative about the athlete's own data: a noun after "my/our" ("my race",
// "my latest run", "my upcoming schedule") or a question about what they did ("how many
// races have I done") is never the web, nor a noun pointed at as known ("during the race",
// "at the hotel gym"), nor a statement about their own day ("the weather was brutal on my
// run"), and weather/forecast/news count only asked about ("what's the weather in Boston
// on Saturday?"). Precision over recall: a false positive costs the athlete their own data
// reads and puts a coaching question on the web leash, while what this misses the model
// escalates (prompt/chat.ts CHAT_WEB_SEARCH_REQUEST), once per turn.
const EXPLICIT_SEARCH_ASK = new RegExp(
  [
    // "do the actual search", "run a quick web search", "try a search"
    String.raw`\b(?:do|run|try|make)\s+(?:(?:the|a|an|some)\s+)?(?:(?:actual|real|proper|quick|live|fresh|new)\s+)?(?:(?:web|online|internet|google)\s+)?search(?:es)?\b`,
    String.raw`\bsearch\s+(?:for|the\s+web|online|the\s+internet|google|around|it|that|this|again)\b`,
    String.raw`\b(?:web|online|internet|google)\s+search\b`,
    String.raw`\bgoogle\s+(?:it|that|this|for|what|when|where|whether|if)\b`,
    String.raw`\blook\s+(?:it|that|this|them|those)\s+up\b`,
    String.raw`\bcheck\s+(?:it\s+|that\s+|this\s+)?(?:online|on\s+the\s+(?:web|internet)|the\s+(?:web|internet)|their\s+(?:site|website|page))\b`,
    String.raw`\b(?:find|look)\s+(?:it\s+|that\s+)?(?:online|on\s+the\s+(?:web|internet))\b`,
    String.raw`\bfind\s+out\s+what(?:'s|\s+is|\s+are)\s+(?:happening|on|going\s+on|available|coming\s+up)\b`,
    String.raw`\bfind\s+what(?:'s|\s+is)\s+(?:happening|going\s+on)\b`,
  ].join("|"),
  "i"
);
// The kinds of real-world things that have dates, places and listings. Venues the athlete
// trains AT (gyms, pools, classes, camps, clinics) are not here: "I'm at the hotel gym in
// Denver" is a coaching turn. They count only under an explicit discovery ask (VENUE_ASK).
const WORLD_EVENT_NOUN = String.raw`(?:half[- ]marathons?|marathons?|races?|5ks?|10ks?|15ks?|ultras?|triathlons?|duathlons?|fun\s+runs?|park\s*runs?|trail\s+runs?|gran\s+fondos?|sportives?|events?|festivals?|expos?|meetups?|run(?:ning)?\s+clubs?|restaurants?|cafes?|caf[eé]s?|bakeries|stores?|shops?)`;
// Facts with listings: registration, prices, hours, course maps. Weather, forecast and
// news are AMBIENT: people mention them about their own day ("the weather was brutal on
// my run", "good news: I start a new job"), so they count only in a question about the
// world (AMBIENT_QUESTION_RE).
const LISTING_FACT_NOUN = String.raw`(?:registration|sign[- ]?ups?|entry\s+fees?|entries|tickets?|opening\s+hours|hours\s+of\s+operation|prices?|pricing|release\s+date|course\s+maps?|start\s+times?|race\s+calendar|calendar\s+of\s+(?:races|events)|lottery|qualifying\s+times?|cutoffs?)`;
const AMBIENT_FACT_NOUN = String.raw`(?:weather|forecast|news)`;
// A discovery word close before the noun ("any half marathons", "cool races", "which
// events are", "is there a 5k"). Deliberately not "good/fast/some/what" + noun: "a good
// 10k time", "a fast 5k", "some 5ks in my plan", "what race pace" are coaching questions.
const DISCOVERY_BEFORE_NOUN = new RegExp(
  String.raw`\b(?:any|cool|local|nearby|popular|scenic|upcoming|recommended)\s+(?:[\w'-]+\s+){0,2}?${WORLD_EVENT_NOUN}\b|\bis\s+there\s+an?\s+(?:[\w'-]+\s+){0,2}?${WORLD_EVENT_NOUN}\b|\b(?:what|which)\s+(?:half[- ]marathons|marathons|races|events|5ks|10ks|ultras|triathlons)\s+(?:are|is|happen|run|take|should|could|would|can|do)\b`,
  "gi"
);
const EVENT_NOUN_RE = new RegExp(String.raw`\b${WORLD_EVENT_NOUN}\b`, "gi");
const LISTING_FACT_RE = new RegExp(String.raw`\b${LISTING_FACT_NOUN}\b`, "gi");
const LATEST_EVENT_RE = new RegExp(
  String.raw`\b(?:latest|newest|current|upcoming|this\s+year'?s|next\s+year'?s)\s+(?:[\w'-]+\s+)?${WORLD_EVENT_NOUN}\b`,
  "gi"
);
const LATEST_FACT_RE = new RegExp(
  String.raw`\b(?:latest|newest|current|upcoming|this\s+year'?s|next\s+year'?s)\s+(?:[\w'-]+\s+)?${LISTING_FACT_NOUN}\b`,
  "gi"
);
// Weather / forecast / news asked ABOUT: a question word close before the noun ("what's
// the weather", "is the weather going to be", "any news on"). "The forecast says rain
// tomorrow, swap my long run?" has no question word before it and stays coaching.
const AMBIENT_QUESTION_RE = new RegExp(
  String.raw`\b(?:what(?:'s|\s+is|\s+will|\s+does)?|how(?:'s|\s+is|\s+will)|will|is|are|any)\s+(?:[\w'-]+\s+){0,3}?${AMBIENT_FACT_NOUN}\b`,
  "gi"
);
const QUESTION_SHAPE_RE = /\?|^\s*(?:what|when|where|which|who|how|will|is|are|does|do|can|could|any)\b/i;
// An explicit ask to find a venue at a place ("find me a climbing gym near me", "are there
// any pools in Denver", "where can I swim in Boston"). Needs a place beside it.
const VENUE_ASK_RE =
  /\b(?:find|any|are\s+there|is\s+there|where\s+(?:can|could|should|do)\s+(?:i|we))\b[^.?!]{0,40}?\b(?:climbing\s+gyms?|gyms?|pools?|classes|camps?|clinics?|studios?|tracks?)\b|\bwhere\s+(?:can|could|should|do)\s+(?:i|we)\s+(?:go\s+)?(?:run|swim|lift|train|climb|ride|hike|work\s+out)\b/i;
// A named event ("the Boston Half", "NYC Marathon"): capitalized words before an event word.
// Case-sensitive; read only beside a listing fact ("when does registration open for the
// Boston Half?").
const NAMED_EVENT_ROUTING_RE =
  /\b(?!(?:My|Our|Your|The|This|That|Long|Easy|Tempo|Recovery|Key|Goal)\s)[A-Z][\w.'&-]*(?:\s+[A-Z][\w.'&-]*){0,3}\s+(?:Half(?:[- ]Marathon)?|Marathon|10[Kk]|5[Kk]|Ultra|Triathlon|half|marathon)\b/;
// A statement about the athlete's own day or body is never research: "the weather in
// Austin was brutal on my run, legs felt dead", "my knee hurt during the race in Boston".
const OWN_EXPERIENCE_RE = new RegExp(
  [
    String.raw`\b(?:i|we)\s+(?:was|were|felt|had|got|went|hurt|tweaked|strained|struggled|crushed|walked|rode|swam|lifted|trained|missed|skipped|bonked|cramped)\b`,
    String.raw`\bmy\s+(?:[\w'-]+\s+){0,2}?(?:was|were|felt|feel|feels|hurt|hurts|ached|aches|is\s+(?:sore|tight|achy|hurting|killing)|are\s+(?:sore|tight|dead|heavy|toast))\b`,
    String.raw`\b(?:legs?|knees?|back|hips?|calves|feet|ankles?|hamstrings?|quads?|shins?)\s+(?:felt|feel|were|was|hurt|ached)\b`,
    String.raw`\b(?:was|were)\s+(?:brutal|rough|awful|tough|terrible|great|amazing|hot|cold|humid|windy|miserable)\b`,
    String.raw`\bi'?m\s+(?:at|in)\s+(?:the|a|my)\s`,
  ].join("|"),
  "i"
);
const HAPPENING_RE = /\b(?:happening|going\s+on|taking\s+place)\b/i;
const WHATS_ON_RE = /\bwhat(?:'s|\s+is)\s+on\b/i;
const TIME_ANCHOR_RE =
  /\b(?:this|next|coming|upcoming)\s+(?:spring|summer|fall|autumn|winter|weekend|month|year|season)\b|\b(?:spring|summer|fall|autumn|winter)\s+(?:of\s+)?20\d\d\b|\b20\d\d\b|\btonight\b|\btomorrow\b|\bthis\s+weekend\b/i;
// A place: "near me", "nearby", "locally", "around boston area", or a capitalized place
// name after near/around/in/at ("in Boston", "around New York"). The capitalized arm is
// case-sensitive and never a month, a weekday, or a training word.
const PLACE_PLAIN_RE =
  /\b(?:near|around|close\s+to)\s+(?:me|here|us|town|home|the\s+city|where\s+i\s+live)\b|\bnearby\b|\blocal(?:ly)?\b|\bin\s+(?:my|the|our)\s+(?:area|city|town|region|neighbou?rhood)\b|\b(?:around|near|in)\s+(?:the\s+)?[a-z][\w.'-]+(?:\s+[a-z][\w.'-]+)?\s+area\b/i;
const PLACE_NAME_RE =
  /\b(?:near|around|in|at|close to|outside)\s+(?:the\s+)?(?!(?:January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|I|The|My|A|An|Zone|Z\d|RPE|RIR|Week|Day|Phase|Block)\b)[A-Z][a-zA-Z.'-]{2,}(?:\s+[A-Z][a-zA-Z.'-]+){0,2}/;
// "my race", "our upcoming schedule", "her latest event": the athlete's (or someone's) own.
const POSSESSED_BEFORE = /\b(?:my|our|your|his|her|their)\s+(?:[\w'-]+\s+){0,2}$/i;
// A question about what the athlete has done is their history, not the world.
const OWN_HISTORY_RE =
  /\b(?:have|did|had)\s+i\b|\bi(?:'ve|\s+have)\s+(?:done|run|raced|finished|completed|entered)\b|\bi\s+(?:ran|raced|finished|completed|did)\b/i;

// "the race", "during the race", "at the hotel gym", "this event": a noun led by a
// determiner that points at a known one (with only lowercase words between) is the
// athlete's own context, not a discovery. Case-sensitive between, so "the Boston
// Marathon" (a named event) still counts.
const LED_BEFORE = /(?:^|[^\w])(?:[Dd]uring\s+(?:(?:the|a|an|this|that)\s+)?|(?:[Tt]he|[Tt]his|[Tt]hat)\s+)(?:[a-z][\w'-]*\s+){0,2}$/;

function hasUnpossessed(re: RegExp, text: string, opts: { led?: boolean } = {}): boolean {
  re.lastIndex = 0;
  for (const match of text.matchAll(re)) {
    const before = text.slice(Math.max(0, (match.index ?? 0) - 40), match.index ?? 0);
    if (POSSESSED_BEFORE.test(before)) continue;
    if (opts.led && LED_BEFORE.test(before)) continue;
    return true;
  }
  return false;
}

/** The message names a place: near me, nearby, around <place>, in <Place>. */
export function messageNamesPlace(message: unknown): boolean {
  const text = String(message ?? "").replace(/[‘’]/g, "'");
  return PLACE_PLAIN_RE.test(text) || PLACE_NAME_RE.test(text);
}

/** An explicit ask to search, look it up or check online ("do the actual search", "google it"). */
export function chatMessageAsksToSearch(message: unknown): boolean {
  return EXPLICIT_SEARCH_ASK.test(String(message ?? "").replace(/[‘’]/g, "'"));
}

/**
 * The message needs current information about the outside world: an explicit ask to
 * search, or a question about dated real-world things (events, races, registrations,
 * prices, opening hours, weather, news) the app cannot know. Never the athlete's own data.
 */
export function chatMessageNeedsCurrentInfo(message: unknown): boolean {
  const text = String(message ?? "").replace(/[‘’]/g, "'").trim();
  if (!text) return false;
  if (chatMessageAsksToSearch(text)) return true;
  if (OWN_HISTORY_RE.test(text)) return false;
  const place = messageNamesPlace(text);
  // A discovery ask wins over a statement beside it ("I'm in Boston in April, any halves?").
  if (hasUnpossessed(DISCOVERY_BEFORE_NOUN, text, { led: true })) return true;
  if (place && VENUE_ASK_RE.test(text)) return true;
  // Precision first: a statement about the athlete's own day or body is never research,
  // and what this misses the model can still escalate (CHAT_WEB_SEARCH_REQUEST).
  if (OWN_EXPERIENCE_RE.test(text)) return false;
  const event = hasUnpossessed(EVENT_NOUN_RE, text, { led: true });
  const time = TIME_ANCHOR_RE.test(text);
  if (event && place) return true;
  if (HAPPENING_RE.test(text) && (place || time || event)) return true;
  if (WHATS_ON_RE.test(text) && place) return true;
  if (
    hasUnpossessed(LISTING_FACT_RE, text) &&
    (place || time || event || NAMED_EVENT_ROUTING_RE.test(text))
  )
    return true;
  if (QUESTION_SHAPE_RE.test(text) && hasUnpossessed(AMBIENT_QUESTION_RE, text) && (place || time || event)) return true;
  return hasUnpossessed(LATEST_EVENT_RE, text, { led: true }) || hasUnpossessed(LATEST_FACT_RE, text);
}

// Topics that are never an amendment to the meal just logged, however a sentence
// reads ("maybe I can add some spring half marathon race to my goals?").
const NOT_A_MEAL_TOPIC =
  /\b(?:races?|racing|marathons?|half[- ]marathons?|5ks?|10ks?|ultras?|triathlons?|goals?|events?|registration|sign(?:ed)?[- ]?up|search(?:ing)?|google|online|web(?:site)?|internet|happening|weather|news)\b/i;

const EXPLICIT_DEEP =
  /\b(?:think deeply|deep dive|go deep|use (?:the )?deep(?: mode)?|deep (?:analysis|review|mode)|analy[sz]e (?:this )?(?:thoroughly|deeply)|comprehensive analysis|reason (?:this )?through)\b/i;
const AMBIGUOUS =
  /\b(?:not sure|unsure|unclear|maybe|might be|could be|I don't know|can(?:not|'t) tell|either .+ or)\b/i;
const EXPLICIT_FAST = /\b(?:quick(?:ly)?|fast(?: mode| answer)?|brief answer|keep it short|no deep dive|don't overthink)\b/i;
const ROUTINE_COACHING =
  /\b(?:workout|training|session|exercise|run|ride|recovery|sleep|meal|food|nutrition|protein|calorie|weight|progress|today|this week|legs|calves|fiber|snack|dinner)\b/i;
const COACHING_REQUEST =
  /\b(?:suggest|recommend|explain|review|analy[sz]e|plan|evaluate|compare|tell|help|what\s+should)\b/i;

const FOOD_NOUN =
  /\b(?:food|meal|breakfast|lunch|dinner|snack|drink|coffee|shake|smoothie|calorie(?:s)?|kcal|macro(?:s)?|protein|carb(?:s)?|fat|serving|plate|appetizer|starter|entr[eé]e|dessert|side\s+(?:dish|of))\b/i;
const ACTIVITY_NOUN =
  /\b(?:activity|workout|training|session|exercise|run|ride|walk|hike|swim|row|cycle|cycling|bike|lifting|cardio|yoga|sport)\b/i;
const WEIGHT_NOUN = /\b(?:weight|weigh-?in|bodyweight|body weight|lb|lbs|pounds?|kg|kilograms?)\b/i;
const SUPPLEMENT_NOUN =
  /\b(?:supplement|vitamin|creatine|protein powder|electrolyte|magnesium|omega-?3|fish oil|collagen|melatonin|probiotic)\b/i;
const FOOD_ITEM =
  /\b(?:pizza|slice(?:s)?|sandwich|tacos?|banana|oatmeal|yogurt|berries|chicken|rice|broccoli|salmon|potatoes|asparagus|latte|cookie|eggs?|pasta|smoothie)\b/i;
// "log" / "record" after a determiner or a training noun is the NOUN ("open the workout
// log", "my session record"), never a request to write a row.
const CAPTURE_VERB =
  /(?<!\b(?:the|my|your|a|this|that|workout|training|session|exercise|lifting|gym)\s+)\b(?:log|record)\b|\b(?:track|add|save|enter)\b/i;
const AMENDMENT_VERB = /\b(?:add(?:ed|ing)?|include[ds]?|also|plus)\b|\b\d+(?:[.,]\d+)?\s*(?:g|gr|grams?|ml|oz|slices?|pieces?)?\s+more\b/i;
// The other way people add to the meal they just logged: no verb at all, just "oh
// and …", "… on the plate", "… with it", "… too". Only read as an amendment right
// after a food capture (the branch below), never on its own.
const ADDITION_PHRASE =
  /^\s*(?:(?:oh|oops|ah|wait)[\s,!.]+)?and\b|\b(?:on|in|with)\s+(?:the|my|that|this|it)\s+(?:plate|bowl|side|top)\b|\bon top\b|\bwith it\b|\bas well\b|\btoo\s*[.!]*\s*$/i;
const NEW_LOG_VERB = /\b(?:log|track|record|save|enter)\b/i;
const CORRECTION_VERB = /\b(?:correct(?:ion)?|fix|edit|update|change|actually|remove|forgot|don'?t log)\b/i;

// A message that REPORTS or ASKS rather than logs. "just did it 2 hours after the big
// steak that I had and I felt it" carries a food word and an activity verb, so the
// capture regexes fire on it, but nothing in it is a request to write a row: it is a
// training narrative, and answering it with "Logged your snack" is the one reply that
// is wrong. A narrative keeps its capture reasons (the coach lane can still log a
// meal it names) but never takes the receipt-only lane, which has no agent to read it.
const NARRATIVE_QUESTION_LEAD = /^(?:what|why|how|when|where|who|which|should|could|would|can|is|are|was|were|does)\b/i;
const NARRATIVE_CUES =
  /\b(?:felt|feel(?!-)|feels|feeling|energy(?!\s+(?:gel|drink|bar|chews?|shot))|tired|sluggish|drained|bonk(?:ed)?|heavy legs?|dizzy|conversational|compared?|versus|explain|evaluate|but overall)\b/i;
const NARRATIVE_MAX_WORDS = 40;

export function chatMessageIsNarrative(message: unknown): boolean {
  const text = String(message ?? "").trim();
  if (!text) return false;
  if (text.includes("?") || NARRATIVE_QUESTION_LEAD.test(text)) return true;
  // An explicit "Log food: …" paste (the Fuel composer's frame) is long because the meal is.
  // So is a meal written as a list (readsAsMealList): a ten-item breakfast is not a story.
  if (!/^log\b/i.test(text) && text.split(/\s+/).length > NARRATIVE_MAX_WORDS && !readsAsMealList(text)) return true;
  return NARRATIVE_CUES.test(text);
}

// ---- What a "had/ate" sentence is actually about -------------------------------------
// A bare "had"/"ate" is not a food log: "I had a great run", "had a rough night, only
// slept 5 hours" and "I had no lunch, was in meetings" all carry the verb. The natural-
// language capture and the receipt-only lane (no agent reads the sentence) both want a
// food-shaped OBJECT, and a sentence that needs the previous turn to be understood ("I had
// 75g of it", "no, not the snack, this is lunch") belongs to the agent, which can see it.
const MEAL_LABEL = /\b(?:breakfast|brunch|lunch|dinner|supper|snack|meal)\b/i;
const CONCRETE_FOOD =
  /\b(?:eggs?|toast|bread|bagels?|oats?|oatmeal|porridge|cereal|granola|milk|cheese|butter|avocado|apples?|pears?|peach(?:es)?|oranges?|grapes?|strawberr(?:y|ies)|blueberr(?:y|ies)|raspberr(?:y|ies)|fruits?|watermelon|melon|mango(?:e?s)?|plums?|nectarines?|apricots?|clementines?|mandarins?|tangerines?|cherries|cherry|grapefruits?|figs?|walnuts?|cashews?|pistachios?|pecans?|pineapple|kiwis?|salad|soup|steaks?|beef|pork|bacon|sausages?|ham|turkey|tuna|shrimp|prawns?|fish|wings?|burgers?|fries|chips|noodles?|quinoa|beans?|lentils?|tofu|hummus|nuts?|almonds?|peanuts?|jam|honey|sugar|chocolate|lindt|candy|ice\s*cream|cake|bars?|gel|whey|juice|tea|water|beer|wine|soda|cola|kefir|skyr|cottage|wraps?|burritos?|sushi|curry|stew|sauce|dressing|pancakes?|waffles?|muffins?|croissants?|donuts?|doughnuts?|pie|ribs|lamb|sprouts|spinach|carrots?|tomato(?:es)?|cucumbers?|peppers?|onions?|mushrooms?|corn|vegetables?|veggies|treat|sweets?|crackers?|popcorn|pretzels?|cookies?|brownies?|espresso|latte|cappuccino|flat\s+white|americano|matcha|creatine|whey)\b/i;
// Food-sized units only: kg/lb/l read as body weight or distance, never as a meal.
const QUANTITY_UNIT =
  /\b\d+(?:[.,/]\d+)?\s*(?:g|gr|grams?|ml|oz|kcal|cals?|calories|tbsp|tsp|cups?|slices?|pieces?|scoops?|servings?|bowls?)\b/i;
// "I had a great run", "had a rough night", "had a call": the object is not food.
const NON_FOOD_OBJECT =
  /\b(?:had|have)\s+(?:(?:a|an|the|my|some|one|two|three|four|five|six|several|a\s+few|a\s+couple\s+of|\d+)\s+)?(?:(?:great|good|bad|rough|long|hard|tough|nice|fun|easy|terrible|awful|short|busy|solid|decent|weird|quick|slow|back[- ]to[- ]back)\s+)*(?:run|ride|walk|hike|swim|workout|session|night|day|week|weekend|time|sleep|nap|meeting|call|chat|talk|class|review|interview|appointment|headache|cold|fever|cramp|pain|idea|question|problem|feeling|thought|look|go|trouble|stomach|issue|injury|surgery|massage|shower|bath|physio|blood\s*(?:drawn|taken|work|draw|tests?)|bloodwork|bloods|labs|scan|dexa|mri|x-?ray|checkup|haircut|lift|race|game|match|moment|chance|laugh)(?:s|es)?\b|\bhad\s+a\s+bit\s+of\s+a\b|\bonly\s+slept\b|\bslept\b/i;
// Eating NOTHING is not eating: "had no lunch", "had nothing for breakfast", "didn't eat",
// "skipped lunch", "no breakfast". The negation is read before anything else.
const INTAKE_NEGATED =
  /\b(?:had|ate|eaten|have|eat|eating|having)\s+(?:absolutely\s+|really\s+)?(?:no|nothing|none|zero)\b|\b(?:didn'?t|did\s+not|haven'?t|have\s+not|hasn'?t|never|won'?t|not)\s+(?:yet\s+)?(?:have|had|eat|ate|eaten)\b|\bskipp?(?:ed|ing)\b|\bfasted\b|\bno\s+(?:breakfast|brunch|lunch|dinner|supper|snack|food|meal)\b|\bwithout\s+(?:breakfast|lunch|dinner|eating)\b/i;
// Words that point at something said before ("it", "that", "the snack", "my usual").
const PRIOR_REFERENT =
  /\b(?:it|that|this|these|those|them|same\s+as|(?:my|the)\s+usual|usual|the\s+(?:snack|meal|breakfast|lunch|dinner|rest|other|first|last|previous))\b/i;
const PRIOR_LEAD =
  /^\s*(?:(?:oh|ok|okay|no|nope|wait|actually)[\s,.!]+)*(?:not\s+the\b|this\s+(?:is|was)\b|that\s+(?:is|was)\b|that'?s\b|it\s+(?:is|was)\b|it'?s\b|the\s+(?:snack|meal|breakfast|lunch|dinner)\s+(?:is|was)\b)/i;
const MEAL_HEADING = /\b(breakfast|brunch|lunch|dinner|supper|snack)\s*[:\-–—]/gi;

// Negation belongs to its CLAUSE: "skipped breakfast but had eggs and toast" skipped one
// meal and ate another. Clauses split on but/and/then/so, commas, semicolons, full stops
// and dashes.
const CLAUSE_SPLIT = /\b(?:but|and|then|so|though|however)\b|[,;.!—–]|\s-\s/i;
function clauses(message: string): string[] {
  return message.split(CLAUSE_SPLIT).map((c) => c.trim()).filter(Boolean);
}

/** Some clause says it did NOT eat ("had no lunch", "skipped breakfast", "didn't eat"). */
export function foodIntakeNegated(message: unknown): boolean {
  return INTAKE_NEGATED.test(String(message ?? ""));
}

/** A food noun, a quantity with a unit, or a meal label: something food-shaped to log. */
export function hasFoodEvidence(message: unknown): boolean {
  const text = String(message ?? "");
  return CONCRETE_FOOD.test(text) || FOOD_ITEM.test(text) || FOOD_NOUN.test(text) || QUANTITY_UNIT.test(text) || MEAL_LABEL.test(text);
}

/** Every food word the text names, lower case ("2 eggs and a pear" → eggs, pear). */
export function concreteFoodWords(text: unknown): string[] {
  const s = String(text ?? "");
  return [CONCRETE_FOOD, FOOD_ITEM].flatMap((re) =>
    [...s.matchAll(new RegExp(re.source, "gi"))].map((m) => m[0].toLowerCase())
  );
}

/** The message names a food of its own (not just a meal label, a quantity or a pronoun). */
export function namesConcreteFood(text: string): boolean {
  return CONCRETE_FOOD.test(text) || FOOD_ITEM.test(text);
}

/**
 * The sentence cannot be understood without the turn before it: it opens on a referent
 * ("This is lunch", "No, not the snack"), or it points at something ("75g of it", "my
 * usual", "same as yesterday") while naming no food of its own.
 */
export function messageNeedsPriorTurn(message: unknown): boolean {
  const text = String(message ?? "").trim();
  if (!text) return false;
  if (PRIOR_LEAD.test(text)) return true;
  return PRIOR_REFERENT.test(text) && !namesConcreteFood(text);
}

// ---- Doubt about a food log ----------------------------------------------------------
// The receipt lane writes a row that NO agent reads, and that row feeds intake, TDEE and
// the adaptive targets. So a food message carrying any sign that it is not simply "this
// is what I ate" goes to the agent, which can read it: a correction ("not 200g", "make it
// 200g", "sorry, I meant…"), a question or a comparison without its "?" ("is that enough
// protein", "200g rice or 300g potatoes", "if I eat…"), a nutrition lookup ("calories in
// 200g rice"), or food that was someone else's or shared ("for my wife", "I had about a
// third"). A wrong negative costs one agent turn; a wrong positive corrupts the log.
const FOOD_LOG_DOUBT_CUES = [
  // a correction or an amendment of an earlier entry
  String.raw`\b(?:not|no|nope|make\s+it|sorry|instead|rather|chang(?:e|ed|ing)|swap\w*|replac\w*|oops|wrong|meant|mistake|actually|only)\b`,
  // a question, a comparison or a hypothetical, with or without its "?"
  String.raw`\b(?:or|vs\.?|versus|if|enough|too\s+(?:much|many)|am\s+i|should\s+i|can\s+i|could\s+i|is\s+(?:that|it|this)|compar\w*|better|worse)\b`,
  // a nutrition lookup rather than a meal
  String.raw`\b(?:calories|cals?|kcal|macros?|protein|carbs?|fats?|fib(?:er|re)|sugars?)\s+(?:in|for|of)\b`,
  // someone else's food, or a shared dish
  String.raw`\b(?:wife|husband|partner|girlfriend|boyfriend|kids?|children|son|daughter|family|friends?|guests?|team|mom|mum|dad|parents?|baby|everyone|we|they|us)\b`,
  String.raw`\b(?:a\s+third|a\s+quarter|half\s+of|some\s+of|shared?|split\s+(?:it|with|between))\b`,
];
const FOOD_LOG_DOUBT_RE = new RegExp(FOOD_LOG_DOUBT_CUES.join("|"), "i");

/** The message carries a correction, a question, a lookup or someone else's food: never a receipt-only log. */
export function foodLogDoubtCue(message: unknown): boolean {
  return FOOD_LOG_DOUBT_RE.test(String(message ?? "").replace(/[‘’]/g, "'"));
}

// ---- A meal written as a list ---------------------------------------------------------
// The commonest food message carries no verb at all: "breakfast 30g rolled oats 15g chia
// 3g psyllium 180g non fat skyr 20 grapes", "Snack: 20g almonds", "2 eggs, 2 slices toast".
// It is a meal label leading food words, words that open on a written quantity, or a
// comma/line list ("oats 60g, milk 250ml, banana") — and nothing else: no doubt cue above,
// no request, plan or future word, nothing that amends an earlier entry, no other logging
// domain, one meal. The router does not guess the rows: it runs foodCapture.ts's own
// splitter and takes the meal only when EVERY row it yields is food-shaped (two or more,
// or one under a meal label), so what the router accepts is exactly what gets stored.
// Short of all of that, the message keeps the routing it had before (an agent reads it).
const MEAL_LIST_NOT_A_LOG =
  /\b(?:ideas?|options?|suggest\w*|recommend\w*|recipes?|alternatives?|substitut\w*|instead|plan(?:s|ned|ning)?|prep(?:ping)?|tomorrow|next|should|could|would|want(?:ed)?|wanna|going\s+to|gonna|i'?ll|will|crav\w*|think(?:ing)?|target|goal|budget|left|remaining|burn(?:ed|t)?|every|daily|usually|always|often|how|what|why|just|made|i)\b/i;
const MEAL_LIST_ACTIVITY_VERB = /\b(?:ran|walked|hiked|swam|rowed|cycled|biked|rode|lifted|worked\s+out|trained)\b/i;
const MEAL_LIST_AMENDS = /\b(?:add(?:ed|ing)?|also|more|same|usual|again|rest\s+of|other\s+half)\b/i;
const MEAL_LABEL_WORD = /\b(breakfast|brunch|lunch|dinner|supper|snack)s?\b/gi;
// Words that make a row a sentence rather than a food: "rice is that", "chicken for".
const ROW_FUNCTION_WORD =
  /\b(?:is|are|was|were|be|been|that|this|it|or|vs|versus|for|am|i|if|enough|we|they|he|she|you|my|her|his|their|our|not|no|should|could|would|can|will|did|do|does|had|have|has|ate|eat|eaten|than|then|but|so|because|what|how|why|when|think|maybe)\b/i;
const ROW_MAX_WORDS = 8;

function foodShapedRow(row: { item?: unknown; amount?: unknown }): boolean {
  const item = String(row?.item ?? "").trim();
  if (!/[a-z]{2,}/i.test(item) || ROW_FUNCTION_WORD.test(item)) return false;
  if (item.split(/\s+/).length > ROW_MAX_WORDS) return false;
  // A row with no written amount must at least name a food.
  return Boolean(String(row?.amount ?? "").trim()) || namesConcreteFood(item);
}

/** A single meal written as a list of foods, whose every split row is food-shaped. */
export function readsAsMealList(message: unknown): boolean {
  const text = String(message ?? "").trim();
  if (!text) return false;
  if (foodLogDoubtCue(text)) return false;
  if (MEAL_LIST_NOT_A_LOG.test(text) || MEAL_LIST_AMENDS.test(text) || CORRECTION_VERB.test(text)) return false;
  if (ACTIVITY_NOUN.test(text) || MEAL_LIST_ACTIVITY_VERB.test(text)) return false;
  if (WEIGHT_NOUN.test(text) || SUPPLEMENT_NOUN.test(text)) return false;
  if (foodIntakeNegated(text) || messageNeedsPriorTurn(text)) return false;
  const labels = new Set([...text.matchAll(MEAL_LABEL_WORD)].map((m) => m[1].toLowerCase()));
  if (labels.size > 1) return false;
  const lead = mealLabelLead(text);
  if (!lead && !startsWithFoodQuantity(text) && !/[,;\n]/.test(text)) return false;
  const rows = foodRowsFromWords(text);
  if (!rows.length || !rows.every(foodShapedRow)) return false;
  // An amount still glued inside a food's name ("rice 150g chicken", "7 grain toast") is a
  // row the receipt would show wrong: the agent reads it instead.
  if (rows.some((row) => /\d/.test(String(row.item)))) return false;
  // Two or more rows, or a single food under its meal label ("lunch 150g rice"). A bare
  // amount ("150g", "150g rice") alone is more often an answer than a meal.
  if (rows.length < 2 && !lead) return false;
  // Something in it is food by name, or every row carries the athlete's own amount.
  return rows.some((row) => namesConcreteFood(String(row.item))) || rows.every((row) => !!row.amount);
}

// ---- An added food that names its own meal -----------------------------------------------
// "Add one pear as snack" carries the amendment verb, but the meal it goes to is its own. Read
// as a correction it reached an agent told to amend an existing row, which had none to amend.
// A snack always stands alone. A main meal stands alone only when the caller knows that meal
// is not on the log yet; otherwise "add 2 eggs for breakfast" is more of that breakfast.
const OWN_ENTRY_LEAD =
  /^(?:(?:please|pls|also|plus|and|oh|ok(?:ay)?|then|hey|now)[\s,]+)*(?:(?:can|could)\s+you\s+(?:please\s+)?)?(?:add|include|log|track|record|save|enter)\b|^(?:(?:oh|ok(?:ay)?|and)[\s,]+)*(?:also|plus)\b/i;
const MORE_OF_A_MEAL =
  /\b(?:more|extra|rest\s+of|other\s+half|again|to\s+(?:my|the|that|this|today'?s)|with\s+(?:my|the|that|it)|on\s+(?:the|my)\s+(?:side|plate|top))\b/i;

export function isOwnMealEntry(
  message: unknown,
  recentFoodCapture = false,
  recentFoodMeals?: readonly string[]
): boolean {
  const text = String(message ?? "").trim();
  if (!OWN_ENTRY_LEAD.test(text) || (!namesConcreteFood(text) && !QUANTITY_UNIT.test(text))) return false;
  const lead = /^[^:\n]{0,40}\bsnack\s*:/i.test(text);
  const slot = statedMealSlot(text) ?? (lead ? "snack" : null);
  if (!slot || CORRECTION_VERB.test(text) || MORE_OF_A_MEAL.test(text)) return false;
  if (foodLogDoubtCue(text) || foodIntakeNegated(text) || messageNeedsPriorTurn(text)) return false;
  if (ACTIVITY_NOUN.test(text) || WEIGHT_NOUN.test(text) || SUPPLEMENT_NOUN.test(text)) return false;
  if (slot === "snack" || !recentFoodCapture) return true;
  return !!recentFoodMeals && !recentFoodMeals.some((meal) => String(meal).toLowerCase() === slot);
}

// ---- Food said plainly, and a change to the entry just logged ------------------------------
// "greek yogurt with honey", "having a pear", "without the cheese", "delete the plum": no log
// verb, so each took the whole coach prompt to file one row. They go to the capture lane
// (an agent still reads them there, and it can hand the turn to the coach), and only when
// EVERY word is one this vocabulary knows. A word it does not know is a doubt, and a doubt
// is the coach's: "chicken wrap, thoughts", "planning pasta tonight", another language.
const PLAIN_FOOD_WORDS = new Set(
  (
    "a an some few couple of with and in on one two three four five six seven eight nine ten dozen half " +
    "small medium large big little whole bowl bowls cup cups glass glasses mug plate plates handful slice slices " +
    "piece pieces serving servings portion portions scoop scoops spoon spoons spoonful tbsp tsp bar can tin bottle pack square squares " +
    "g gr gram grams ml oz kcal cal cals plain greek boiled fried scrambled poached grilled baked roasted roast steamed raw cooked " +
    "dried fresh frozen leftover homemade black white green red brown dark sparkling hot cold iced wholegrain wholemeal rye oat almond " +
    "soy lentil tomato cream peanut sweet side about around roughly"
  ).split(" ")
);
const EATEN_LEAD =
  /^(?:(?:ok(?:ay)?|hi|hey|so|and)[\s,]+)?(?:(?:i(?:'?m|\s+am)\s+)?(?:having|eating|drinking|snacking\s+on)|(?:i\s+)?(?:just\s+)?(?:had|ate|drank|finished|snacked\s+on))\s+/i;
const PLAIN_FOOD_MAX_WORDS = 16;

/** Every word is a food, an amount or a joining word; at least one is a food. */
function onlyFoodWords(text: string): boolean {
  if (!namesConcreteFood(text)) return false;
  let rest = text;
  for (const re of [CONCRETE_FOOD, FOOD_ITEM]) rest = rest.replace(new RegExp(re.source, "gi"), " ");
  return rest
    .toLowerCase()
    .split(/[\s,;&+.!-]+/)
    .filter(Boolean)
    .every((word) => /^\d+(?:\/\d+)?(?:g|gr|ml|oz)?$/.test(word) || PLAIN_FOOD_WORDS.has(word));
}

const plainWords = (message: unknown): string =>
  String(message ?? "")
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .replace(/[\s.!]+$/, "")
    .trim();

/** What they ate, said with no log verb: only food words, and enough of them to be a meal rather than a topic. */
export function readsAsFoodStatement(message: unknown): boolean {
  const text = plainWords(message);
  if (!text || text.split(" ").length > PLAIN_FOOD_MAX_WORDS) return false;
  if (foodLogDoubtCue(text) || foodIntakeNegated(text) || SUPPLEMENT_NOUN.test(text)) return false;
  const lead = EATEN_LEAD.exec(text);
  const food = lead ? text.slice(lead[0].length) : text;
  if (!onlyFoodWords(food)) return false;
  // "rice" alone is a topic or an answer; "a banana", "rice and beans" and "having rice" are not.
  return !!lead || /^(?:a|an|some|one|two|three|four|five|six|half|\d)/i.test(food) || new Set(concreteFoodWords(food)).size > 1 || /\bof\b/i.test(food);
}

const FEW = String.raw`(?:half|a\s+quarter|a\s+third|two\s+thirds|most|some|a\s+bit|one|two|three|four|\d+(?:\s?%)?)`;
const ATE_LESS_RE = new RegExp(
  String.raw`^(?:i\s+)?(?:(?:only|just)\s+)?(?:ate|had|drank)\s+(?:only\s+|just\s+|about\s+|around\s+)?${FEW}(?:\s+of\s+(?:it|that|them))?$`,
  "i"
);
const AGAIN_RE = /^(?:(?:the\s+)?same\s+again|(?:and\s+)?(?:one|two|three)\s+more(?:\s+of\s+(?:those|them))?|(?:and\s+)?another\s+one)$/i;
const PORTION_RE =
  /^(?:the|my)\s+(?:portion|serving|bowl|plate|slices?|pieces?)\s+(?:was|were)\s+(?:(?:a\s+(?:bit|lot)|much)\s+)?(?:bigger|smaller|larger)(?:,?\s+(?:about|around|roughly)?\s*\d+\s*(?:g|gr|grams?|ml|oz))?$/i;
const LEFT_OUT_RE = /^(?:(?:with\s+)?no|without)\s+(?:any\s+|the\s+)?(.+?)(?:\s+(?:on|in|with)\s+(?:it|that|top))?$/i;
const TAKE_OFF_RE = /^(?:please\s+)?(?:delete|remove|drop|take\s+(?:off|out))\s+(?:the\s+|that\s+|my\s+)?(.+)$/i;
const NOT_THAT_RE = /^(?:it\s+was\s+)?(.+?),?\s+not\s+(.+)$/i;
const SWAP_RE = /^(?:please\s+)?(?:swap|replace|change)\s+(?:the\s+)?(.+?)\s+(?:for|with|to)\s+(.+)$/i;
const isAmount = (text: string): boolean => /^(?:one|two|three|four|five|six|half|\d+\s*(?:g|gr|grams?|ml|oz)?)$/i.test(text.trim());

/** A change to the entry just logged: how much, one food off it, one food for another. */
export function readsAsEntryAmendment(message: unknown): boolean {
  const text = plainWords(message);
  if (!text || text.includes("?")) return false;
  if (ATE_LESS_RE.test(text) || AGAIN_RE.test(text) || PORTION_RE.test(text)) return true;
  const one = LEFT_OUT_RE.exec(text) ?? TAKE_OFF_RE.exec(text);
  if (one) return onlyFoodWords(one[1]);
  const two = NOT_THAT_RE.exec(text) ?? SWAP_RE.exec(text);
  if (!two) return false;
  const known = (part: string) => onlyFoodWords(part) || isAmount(part);
  return known(two[1]) && known(two[2]) && (namesConcreteFood(text) || /\b(?:slices?|pieces?)\b/i.test(text));
}

// A photo whose caption only says it is a meal: "this is dinner", "snack", "post-run plate".
const MEAL_CAPTION_RE =
  /^(?:(?:here(?:'?s|\s+is)|this\s+(?:is|was)|that(?:'?s|\s+was))\s+)?(?:my\s+|the\s+)?(?:(?:post|pre)[- ](?:run|ride|workout|gym)\s+)?(?:food|meal|plate|breakfast|brunch|lunch|dinner|supper|snack)(?:\s+(?:today|tonight|this\s+morning))?$/i;

/** A photo caption that names a meal, or the food on it, and nothing else. */
export function readsAsMealCaption(message: unknown): boolean {
  const text = plainWords(message);
  return MEAL_CAPTION_RE.test(text) || readsAsFoodStatement(text);
}

// Food beside how the body took it, or beside a condition or a medicine. The receipt lanes
// can file the row; they cannot answer the sentence, and one of them has no reader at all
// ("ate prawns, now my throat is itchy"). CLINICAL_OR_INJURY and MEDICATION raise their own
// words to the deep lane first; this is the rest, and it is the coach's.
const BODY_BESIDE_FOOD_RE = new RegExp(
  [
    String.raw`\b(?:hurt(?:s|ing)?|ach(?:e|es|ing|y)|itch(?:y|es|ing)?|throat|stomach|tummy|belly|gut|nause(?:a|ous)|queasy|sick(?:ness)?|vomit\w*|threw\s+up|throw(?:ing)?\s+up|puk(?:e|ed|ing)|bloat\w*|cramp(?:s|ed|ing)?|diarrh\w*|constipat\w*|reflux|heartburn|indigestion|fever|flu|covid|virus|rash|hives|dizzy|faint(?:ed|ing)?|shaky|migraine|headache|unwell|ill|illness|hospital|chok(?:ed|ing))\b`,
    String.raw`\b(?:pregnan\w*|trimester|breast-?feeding|postpartum|menopaus\w*|miscarr\w*|allerg\w*|intoleran\w*|c(?:o)?eliac|diabet\w*|hypos?|hypoglyc\w*|blood\s+(?:test|sugar|draw)|sugar\s+(?:is|was|went|dropped|crashed))\b`,
    String.raw`\b(?:ibuprofen|paracetamol|acetaminophen|aspirin|antacids?|meds|tablets?|pills?)\b`,
    String.raw`\b(?:bing(?:e|ed|ing)|purg(?:e|ed|ing)|guilty|ashamed)\b`,
  ].join("|"),
  "i"
);

/** The message says how the body took it, or names a condition or a medicine. */
export function namesBodyOrCare(message: unknown): boolean {
  return BODY_BESIDE_FOOD_RE.test(String(message ?? "").replace(/[‘’]/g, "'"));
}

// ---- Beside the food, something only the coach can do ---------------------------------------
// "swap Thursday's run, I had a big lunch", "that's not what I ate", "had soup, does that fit":
// each carries a real food log, so the capture rules fired and the lane that files a row
// answered a sentence that asked for something else. Three classes, each read by its shape
// and never by the food in it. A wrong hit costs one coach turn; a miss drops the request.
const TRAINING_THING = String.raw`(?:runs?|rides?|swims?|hikes?|workouts?|sessions?|training|cardio|intervals?|tempo|long\s+one|lifts?|lifting|squats?|deadlifts?|bench|presses|rows|lunges|sets|(?<!chicken\s|turkey\s|frog\s|lamb\s|duck\s)legs?(?:\s+day)?|(?:push|pull|upper|lower|rest|easy|hard|long|leg|gym)\s+(?:body\s+)?(?:day|session|run|ride)|upper\s+body|lower\s+body|deload|plan)`;
const COMING_DAY = String.raw`(?:tomorrow|tonight|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|satur|sun)(?:day)?s?|next\s+week|(?:this|the)\s+weekend|a\s+day|(?:later|earlier)\s+in\s+the\s+week)`;
// The verb and its object sit in one clause; between them only a few words.
const CHANGES_TRAINING_RE = new RegExp(
  [
    String.raw`\b(?:swap|move|shift|reschedule|push|skip|cancel|drop|change|replace|switch|shorten|lighten|trade|postpone|delay|reduce|trim|make|build|create|design|give\s+me|bump|bring\s+forward)\s+(?:[\w'-]+\s+){0,4}?${TRAINING_THING}\b`,
    // "add my run, 5k" is a log; "add my long run to Sunday" is a plan.
    String.raw`\b(?:add|put|do|have)\s+(?:[\w'-]+\s+){0,4}?${TRAINING_THING}\s+(?:[\w'-]+\s+){0,2}?${COMING_DAY}\b`,
    String.raw`\b(?:no|not|can'?t|instead\s+of|rather|want\s+to|wanna|let'?s)\s+(?:[\w'-]+\s+){0,4}?(?:${TRAINING_THING}|train|run|ride|lift)\s+(?:[\w'-]+\s+){0,2}?${COMING_DAY}\b`,
  ].join("|"),
  "i"
);

/** A request to change, move, skip or build training (never a report of training done). */
export function asksToChangeTraining(message: unknown): boolean {
  return CHANGES_TRAINING_RE.test(String(message ?? "").replace(/[‘’]/g, "'"));
}

const DISPUTES_LOG_RE = new RegExp(
  [
    // what the coach did with it
    String.raw`\byou(?:'ve|\s+have)?\s+(?:just\s+|already\s+|only\s+)?(?:logged|put|added|counted|wrote|entered|recorded|saved|got|missed|forgot|deleted|removed|changed|double[- ]\w+|didn'?t\s+(?:log|add|count|save))\b`,
    String.raw`\b(?:that|this|it|the\s+[\w-]+)(?:'s|\s+is|\s+was|\s+are)\s+(?:wrong|incorrect|a\s+duplicate|duplicated|(?:on\s+)?(?:there|in|listed|logged)\s+(?:twice|two\s+times|double))\b`,
    String.raw`\b(?:that|this|it)(?:'s|\s+is|\s+was)?(?:\s+not|n'?t)\s+(?:what|right|correct|true|mine)\b|\b(?:isn'?t|wasn'?t)\s+(?:right|correct|what\s+i)\b`,
    String.raw`\b(?:logged|counted|entered|added)\s+(?:[\w'-]+\s+){0,3}?(?:twice|double)\b`,
    // what they had already said, or never ate
    String.raw`\bi\s+(?:already\s+)?(?:said|told\s+you)\b`,
    String.raw`\bi\s+(?:never|didn'?t|did\s+not)\s+(?:ate|eat|had|have|say|said)\s+(?:that|this|it|those|any\s+of)\b`,
  ].join("|"),
  "i"
);

/** The entry, or the coach's account of it, is being disputed: which one is wrong needs the thread. */
export function disputesTheLog(message: unknown): boolean {
  return DISPUTES_LOG_RE.test(String(message ?? "").replace(/[‘’]/g, "'"));
}

const CLAUSE_ASKS_RE = new RegExp(
  [
    // inverted, so "had pasta, was great" is no question; "can you log it" is a request to file
    String.raw`^(?:does|do|did|is|are|am|was|were|will|would|can|could|should|has|have)\s+(?:i|we|that|this|it|these|those|there)\b`,
    String.raw`^(?:does|do|is|are|will|can|should)\s+(?:the|my)\b`,
    String.raw`^how\b|^why\b|^what(?:'s|\s+(?:about|else|now|next|is|are|do|does|can|should|would|will))\b|^which\s+(?:one|is|are)\b`,
    String.raw`^(?:any\s+(?:good|better|thoughts|ideas?)|thoughts|ok(?:ay)?\s+or\s+not|good\s+or\s+bad|good\s+idea|too\s+much)\b`,
  ].join("|"),
  "i"
);
const WONDERS_RE = /\b(?:wonder(?:ing)?\s+(?:if|whether|how|what)|or\s+not|tell\s+me\s+(?:if|whether|how|what))\b/i;

/** Some clause asks something, with or without its "?". */
export function asksBesideFood(message: unknown): boolean {
  const text = String(message ?? "").replace(/[‘’]/g, "'");
  return text.includes("?") || WONDERS_RE.test(text) || clauses(text).some((clause) => CLAUSE_ASKS_RE.test(clause));
}

// French for bread, read with the words around it so an English pain is never missed: only
// the bread leaves the sentence, and "du pain, and my knee pain is back" still names one.
const FRENCH_BREAD_RE =
  /\b(?:de|du|des|le|un|au|mon|ce|avec|et|petit)\s+pain\b|\bpain\s+(?:au|aux|complet|grill[eé]|perdu|de\s+(?:mie|seigle|campagne)|blanc|beurr[eé])(?![\w])/gi;
const withoutFrenchBread = (message: string): string => message.replace(FRENCH_BREAD_RE, " ");

/** How many DIFFERENT meals are headed in one message ("morning snack: … breakfast: …"). */
export function mealHeadingCount(message: unknown): number {
  const labels = new Set<string>();
  for (const m of String(message ?? "").matchAll(MEAL_HEADING)) labels.add(m[1].toLowerCase());
  return labels.size;
}

// A "had/ate" sentence that reads as eating: some NON-negated clause has the verb and is
// either food-shaped or a short "had a/the/my <something>" whose object is not obviously a
// run, a night or a call. A bare number ("had two") is never enough without a food noun or a
// food-sized quantity, so "I had two meetings" is not a meal.
function readsAsIntake(message: string): boolean {
  return clauses(message).some((clause) => {
    if (!/\b(?:ate|drank|had)\b/i.test(clause) || INTAKE_NEGATED.test(clause)) return false;
    if (hasFoodEvidence(clause)) return true;
    if (NON_FOOD_OBJECT.test(clause)) return false;
    return /\b(?:ate|drank|had)\s+(?:a|an|some|the|my|one)\b/i.test(clause);
  });
}

function addReason(reasons: Set<ChatRoutingReasonCode>, reason: ChatRoutingReasonCode): void {
  reasons.add(reason);
}

function constrainedInMultipleWays(message: string): boolean {
  const signals = [
    /\b(?:only|exactly|at most|no more than|under)\s+\d+/i,
    /\b(?:without|avoid|exclude|no)\s+[a-z]/i,
    /\b(?:must|need to|has to|can't|cannot)\b/i,
    /\b(?:while|but also|as well as|and also)\b/i,
    /\b(?:available equipment|equipment I have|at home|at a hotel|travel(?:ing)?)\b/i,
    /\b(?:vegetarian|vegan|nut-?free|high[- ]protein|fasting|shift work|taper)\b/i,
    /\b(?:\d+\s*(?:minutes?|days?|dinners?|runs?))\b/i,
    /\bshift work\b/i,
    /\bfasting\b/i,
    /\b(?:\d+|one|two|three|four)\s+(?:long\s+)?runs?\b/i,
  ];
  return signals.reduce((count, pattern) => count + (pattern.test(message) ? 1 : 0), 0) >= 2;
}

function captureReasons(
  message: string,
  hasImage: boolean,
  confirmation: boolean,
  recentFoodCapture: boolean,
  recentFoodMeals?: readonly string[],
  talk?: ChatTalkState
): ChatRoutingReasonCode[] {
  const reasons = new Set<ChatRoutingReasonCode>();
  const hasCaptureVerb =
    CAPTURE_VERB.test(message) &&
    !/\b(?:do\s+not|don'?t|did\s+not|didn'?t|never)\s+(?:log|track|record|add|save|enter)\b/i.test(message);
  const hasCorrectionVerb = CORRECTION_VERB.test(message);

  if ((hasCaptureVerb || hasCorrectionVerb) && (FOOD_NOUN.test(message) || FOOD_ITEM.test(message))) addReason(reasons, "explicit_food_log");
  // "Log 100g watermelon": an explicit log verb with a food-sized quantity or a food noun
  // outside the short lists above is still a food log (never when another domain owns the verb).
  if (
    hasCaptureVerb &&
    (CONCRETE_FOOD.test(message) || QUANTITY_UNIT.test(message)) &&
    !ACTIVITY_NOUN.test(message) &&
    !WEIGHT_NOUN.test(message) &&
    !SUPPLEMENT_NOUN.test(message)
  ) {
    addReason(reasons, "explicit_food_log");
  }
  // Two headed meals in one message ("Breakfast - …  Snack - …") are a food log the agent
  // can split into two entries.
  if (mealHeadingCount(message) > 1 && hasFoodEvidence(message)) addReason(reasons, "explicit_food_log");
  if (hasCaptureVerb && ACTIVITY_NOUN.test(message)) addReason(reasons, "explicit_activity_log");
  if (hasCaptureVerb && WEIGHT_NOUN.test(message)) addReason(reasons, "explicit_weight_log");
  if (hasCaptureVerb && SUPPLEMENT_NOUN.test(message)) addReason(reasons, "explicit_supplement_log");

  // Natural-language capture stays intentionally narrow: a concrete completed
  // event is eligible, while a general question about food/training is not.
  if (readsAsIntake(message) || /\b(?:breakfast|lunch|dinner)\s*(?:was|:)/i.test(message)) addReason(reasons, "explicit_food_log");
  // A meal written as a list with no verb ("breakfast 30g oats 15g chia 180g skyr") is a log.
  if (readsAsMealList(message)) addReason(reasons, "explicit_food_log");
  if (/\b(?:i\s+)?(?:ran|walked|hiked|swam|rowed|cycled|biked|rode|lifted|worked out|did|finished)\b(?:\s+(?:my\s+)?(?:strength\s+)?(?:workout|training|session))?(?:\s+(?:for\s+)?\d)?/i.test(message) && (ACTIVITY_NOUN.test(message) || /\b(?:swam|ran|walked|hiked|rowed|cycled|biked|rode)\b/i.test(message))) {
    addReason(reasons, "explicit_activity_log");
  }
  if (/\b(?:(?:i\s+)?weigh(?:ed)?\s+(?:in\s+at\s+)?\d+(?:\.\d+)?|weight(?:\s+this morning)?\s*:\s*\d+(?:\.\d+)?|scale says\s+\d+(?:\.\d+)?)\b/i.test(message)) addReason(reasons, "explicit_weight_log");
  if (
    /\b(?:i\s+)?took\s+(?:\d+(?:\.\d+)?\s*(?:mg|g|mcg|iu|capsules?|tablets?)\s+)?(?:creatine|magnesium|vitamin|omega-?3|fish oil|collagen|melatonin|probiotic|electrolytes?)\b/i.test(
      message
    )
  ) {
    addReason(reasons, "explicit_supplement_log");
  }

  // An amendment-verbed (or amendment-phrased: "oh and I had 40 g of avocado on
  // the plate") follow-up shortly after a food capture is a correction to that
  // meal even when the item is in no noun list ("Add half of Brussel sprouts from
  // their appetizer list"). It must carry capture_correction: that
  // is what keeps it OFF the no-agent instant path (which can only create a NEW
  // note — a duplicate meal here) and on the agent path where update_food_note
  // can reach the existing row. Plain log verbs ("log/track/record…") are
  // excluded so a genuinely new entry keeps its instant receipt, and the other
  // logging domains keep priority: an activity/weight/supplement-shaped message
  // never rides this branch. A bare list with no meal label of its own ("150g rice")
  // is the same question: right after a capture it may be more of that meal, so the
  // agent reads it; "lunch 150g rice" names its meal and stays a new entry.
  // A message about races, goals, events or a search, with no food in it, is never an
  // amendment to the meal ("…maybe I can add some spring half marathon race to my goals?",
  // "Do the actual search and find what is happening", 2026-11-22: both were read as a
  // capture correction because "add" and "that" rode beside a fresh food note).
  const notAMeal = !hasFoodEvidence(message) && (NOT_A_MEAL_TOPIC.test(message) || chatMessageNeedsCurrentInfo(message));
  // "Add one pear as snack" names its own meal: it is a new entry, not more of the last one.
  const ownEntry = isOwnMealEntry(message, recentFoodCapture, recentFoodMeals);
  if (ownEntry) addReason(reasons, "explicit_food_log");
  if (
    recentFoodCapture &&
    !ownEntry &&
    !notAMeal &&
    (AMENDMENT_VERB.test(message) ||
      ADDITION_PHRASE.test(message) ||
      hasCorrectionVerb ||
      messageNeedsPriorTurn(message) ||
      (readsAsMealList(message) && !mealLabelLead(message))) &&
    !NEW_LOG_VERB.test(message) &&
    !ACTIVITY_NOUN.test(message) &&
    !WEIGHT_NOUN.test(message) &&
    !SUPPLEMENT_NOUN.test(message)
  ) {
    addReason(reasons, "explicit_food_log");
    addReason(reasons, "capture_correction");
  }

  // Only food has a first-class correction target (`update_food_note` with an
  // existing id). Historical activity, weight, and supplement corrections do not
  // yet have bounded update actions, so they must stay conversational rather than
  // being misrouted as a capture the server cannot faithfully apply.
  if (hasCorrectionVerb && reasons.has("explicit_food_log")) addReason(reasons, "capture_correction");
  if (confirmation) addReason(reasons, "capture_confirmation");
  if (
    hasImage &&
    (message === "" ||
      (FOOD_NOUN.test(message) &&
        (hasCaptureVerb || /\b(?:this|my)\s+(?:food|meal|plate|breakfast|lunch|dinner|snack)\b/i.test(message))))
  ) {
    addReason(reasons, "photo_food_default");
  }
  // Said plainly, with nothing open it could be answering. Its own reason, so the
  // receipt-only lane (which no agent reads) never takes it.
  if (!reasons.size && (talk === "quiet" || talk === "receipt")) {
    if (hasImage ? readsAsMealCaption(message) : readsAsFoodStatement(message)) addReason(reasons, "food_statement");
    else if (!hasImage && talk === "receipt" && recentFoodCapture && readsAsEntryAmendment(message)) {
      addReason(reasons, "food_statement");
      addReason(reasons, "capture_correction");
    }
  }
  return CHAT_ROUTING_REASON_CODES.filter((reason) => reasons.has(reason));
}

/**
 * The turn needs live web research: the narrow CURRENT_RESEARCH list, an explicit ask to
 * search (always), the outside-world detector (only beside no capture: "log my dinner at
 * a restaurant in Boston" is a food log), or a pasted http(s) URL on a coaching turn
 * (capture-only logs stay capture even if a menu URL rode along). One answer for both
 * routing modes: the adaptive router and the single-profile path read this.
 */
export function chatMessageWantsCurrentResearch(message: unknown, opts: { captured?: boolean } = {}): boolean {
  const text = String(message ?? "").trim();
  if (!text) return false;
  if (CURRENT_RESEARCH.test(text) || chatMessageAsksToSearch(text)) return true;
  if (opts.captured) return false;
  return chatMessageNeedsCurrentInfo(text) || /https?:\/\/[^\s]+/i.test(text);
}

/**
 * Deterministic, privacy-safe lane selection. The returned object contains only
 * enums from the versioned taxonomy: never the source message or an image path.
 */
export function decideChatRouting(input: ChatRoutingInput): ChatRoutingDecision {
  const message = String(input?.message ?? "").trim();
  const hasImage = input?.has_image === true;
  // Asking to open, build or change today's session is coaching, whatever box it was
  // typed into, so the turn is the coach's. What sits BESIDE the ask is still read by the
  // capture rules (never thrown away): food named with it is a food log by the router's
  // own food detector (hasFoodEvidence), kept as a capture reason on the coach turn — the
  // mixed turn below — so the coach logs the meal and answers the ask together. The
  // Intake composer's "Log food:" frame over a start ask and nothing else is no food.
  const sessionAsk = !hasImage && chatMessageAsksForTodaySession(message);
  const besideAsk = sessionAsk ? textBesideSessionAsk(message) : message;
  // Nothing beside a session ask is nothing to capture (a bare photo's "" still is one).
  const captures =
    sessionAsk && !besideAsk
      ? []
      : captureReasons(besideAsk, hasImage, input?.capture_confirmation === true, input?.recent_food_capture === true, input?.recent_food_meals, input?.talk);
  if (sessionAsk && !captures.includes("explicit_food_log") && foodBesideSessionAsk(besideAsk)) {
    captures.unshift("explicit_food_log");
  }
  const reasons = new Set<ChatRoutingReasonCode>(captures);
  let lane: ChatLane = captures.length > 0 ? "capture" : "coach";
  const ambiguous = AMBIGUOUS.test(message);
  const explicitFast = EXPLICIT_FAST.test(message);
  if (ambiguous) addReason(reasons, "ambiguous_intent");
  if (explicitFast) addReason(reasons, "explicit_fast_request");

  // A single message may both capture a fact and ask for useful coaching. Keep
  // the capture reason (so the normal action path can log it), but do not take
  // the receipt-only instant lane and discard the requested answer.
  if (captures.length > 0 && (sessionAsk || chatMessageRequestsCoaching(message) || chatMessageIsNarrative(message))) {
    lane = "coach";
    addReason(reasons, "routine_coaching");
  }

  const aboutFood = captures.includes("explicit_food_log") || captures.includes("food_statement") || captures.includes("photo_food_default");
  // Food beside a body complaint, a condition or a medicine is the coach's to read.
  // So is a bare "make it two" right after the coach asked something: it may answer that.
  const answersCoach = input?.talk === "asked" && captures.includes("capture_correction") && !namesConcreteFood(message);
  if (aboutFood && (namesBodyOrCare(message) || answersCoach || disputesTheLog(message) || asksBesideFood(message))) {
    lane = "coach";
  }
  // Training to change is the coach's whatever was captured beside it: the capture lane has
  // no plan to change and would file the lunch and drop the request.
  if (captures.length > 0 && asksToChangeTraining(message)) lane = "coach";

  const raiseDeep = (reason: ChatRoutingReasonCode) => {
    lane = "deep";
    addReason(reasons, reason);
  };
  const deepReasons: ChatRoutingReasonCode[] = [];
  const deep = (reason: ChatRoutingReasonCode) => {
    deepReasons.push(reason);
    raiseDeep(reason);
  };
  if (CLINICAL_OR_INJURY.test(withoutFrenchBread(message))) deep("clinical_or_injury");
  if (LAB_OR_IMAGING.test(message)) {
    deep("lab_or_imaging");
    // A lab or imaging interpretation is clinical health context even when the
    // user does not name a symptom; retain both explanations for safe escalation.
    deep("clinical_or_injury");
  }
  if (MEDICATION.test(message)) deep("medication_interaction");
  if (GOAL_IDENTITY.test(message)) deep("goal_identity");
  if (PLAN_RESTRUCTURE.test(message)) deep("plan_restructure");
  if (chatMessageWantsCurrentResearch(message, { captured: captures.length > 0 })) deep("current_research");
  if (constrainedInMultipleWays(message)) deep("multi_constraint");
  if (EXPLICIT_DEEP.test(message)) deep("explicit_deep_request");

  if (ambiguous && captures.length > 0) deep("mixed_risk");
  if (
    deepReasons.filter((reason) => reason !== "mixed_risk").length > 1 ||
    (deepReasons.some((reason) => reason !== "mixed_risk") && (captures.length > 0 || explicitFast))
  ) {
    addReason(reasons, "mixed_risk");
  }
  if ((lane as ChatLane) === "coach") {
    if (hasImage && captures.length === 0) addReason(reasons, "non_food_image");
    if (ROUTINE_COACHING.test(message) || sessionAsk) addReason(reasons, "routine_coaching");
    else if (!reasons.has("ambiguous_intent") && !reasons.has("non_food_image")) addReason(reasons, "ordinary_chat");
  }

  return {
    policy_version: CHAT_ROUTING_POLICY_VERSION,
    lane,
    reason_codes: CHAT_ROUTING_REASON_CODES.filter((reason) => reasons.has(reason)),
  };
}

// ---- Session asks: whose session, which day, what object -------------------------------
// Two gates hang off the athlete's words about today's session: `startSession` (open
// what Today has — start_session) and `todaySession` (build or change it —
// today_session, which replaces the day's unstarted card with no further confirmation).
// Three review passes found leaks in permissive patterns with exclusions bolted on
// ("start my Thursday workout", "open the training plan", "I'd rather not change today's
// session", "build my wife a lower body session today"), so each ask is now read
// POSITIVELY, one clause at a time, and the gate stays shut whenever any part is unknown
// or contradicted:
//   - WHAT: the verb heads its clause and its object is a training session ("my
//     workout", "today's session", "a full upper body"), not a screen named after one
//     ("the workout history", "the training plan", "the workout timer") and not a
//     session of something else ("your sleep session", "tracking …");
//   - WHOSE: the athlete's own — no other person anywhere in the clause ("for my son",
//     "my wife's", "build my wife a …", "for my client", "the class");
//   - WHICH DAY: today, named or implied by no day being named — never another day in
//     the clause ("tomorrow", "Thursday", "from yesterday", "next week", a date), and
//     never under a "not today";
//   - NOT NEGATED: no negation ahead of the verb in its clause ("I don't want to change",
//     "I hope you won't change", "I'd rather not change", "no need to").
// Deterministic and offline: words only, no model.

/** One clause of a message, with where it sits in that message. */
export interface SessionClause {
  text: string;
  start: number;
  end: number;
  /** The sentence the clause sits in ends with a "?". */
  question: boolean;
}

// A new clause starts at sentence punctuation, a comma, a colon, a dash, or a conjunction
// that opens a NEW verb ("…upper session and let's start", "…tired so make it shorter") —
// never between two nouns ("yesterday's and today's plan", "push and pull").
const CLAUSE_STARTER = String.raw`(?:let'?s|let\s+us|time\s+to|i|i'm|i'd|i'll|we|you|can|could|would|will|please|now|ok(?:ay)?|then|just|start|open|begin|kick\s+off|pull\s+up|bring\s+up|take\s+me|launch|make|build|give|create|put\s+together|design|write|set\s+up|prep(?:are)?|turn|swap|switch|change|lengthen|extend|shorten|add|drop|remove|lighten|trim|rework|redo|rebuild|combine|merge)\b`;
const CLAUSE_BREAK_RE = new RegExp(
  String.raw`[.!?;:\n]+|,|\s[-–—]\s|[–—]|\s+(?:and|then|so|but|also|because|since)\s+(?=${CLAUSE_STARTER})`,
  "gi"
);

function normalizeAsk(message: unknown): string {
  return String(message ?? "")
    .replace(/[‘’]/g, "'")
    .trim();
}

/** The clauses of a message, each with its span, in order. */
export function sessionAskClauses(message: unknown): SessionClause[] {
  const text = normalizeAsk(message);
  const out: SessionClause[] = [];
  const push = (start: number, end: number) => {
    const raw = text.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const body = raw.trim();
    const terminator = /[.!?\n]/.exec(text.slice(end));
    const question = terminator?.[0] === "?";
    if (body) out.push({ text: body, start: start + lead, end: start + lead + body.length, question });
  };
  let last = 0;
  for (const m of text.matchAll(CLAUSE_BREAK_RE)) {
    push(last, m.index ?? 0);
    last = (m.index ?? 0) + m[0].length;
  }
  push(last, text.length);
  return out;
}

// WHICH DAY. Another day named in words, a weekday, a relative week, or a date.
const OTHER_DAY_RE = new RegExp(
  [
    String.raw`\b(?:tomorrow|tmrw|yesterday|(?:mon|tues|wednes|thurs|fri|satur|sun)day|weekend)(?:'?s)?\b`,
    String.raw`\b(?:next|last|this\s+coming|the\s+following|the\s+other)\s+(?:week|month|time|day|block|cycle)\b`,
    String.raw`\blast\s+night\b|\b(?:earlier|later)\s+this\s+week\b|\bthe\s+day\s+after\b`,
    String.raw`\bin\s+(?:\d+|two|three|four|five|a\s+few|a\s+couple(?:\s+of)?)\s+days\b|\b\d+\s+days?\s+(?:ago|from\s+now)\b`,
    String.raw`\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b`,
    String.raw`\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?\b`,
    String.raw`\b(?:on\s+)?the\s+\d{1,2}(?:st|nd|rd|th)\b(?!\s+(?:sets?|reps?|rounds?|exercises?|lifts?|movements?|time|week))`,
  ].join("|"),
  "i"
);
const TODAY_RE = /\b(?:today(?:'?s)?|todays|tonight(?:'?s)?|this\s+(?:morning|afternoon|evening)|right\s+now|now)\b/i;
// "not today", "isn't for today", "instead of today", "other than today".
const NOT_TODAY_RE =
  /\b(?:not|never|instead\s+of|other\s+than|rather\s+than)\s+(?:for\s+|on\s+)?(?:today|tonight)\b|n't\s+(?:be\s+)?(?:for\s+)?(?:today|tonight)\b/i;

/** The text names a day other than today (tomorrow, a weekday, a date, next week…). */
export function namesOtherDay(text: unknown): boolean {
  return OTHER_DAY_RE.test(normalizeAsk(text));
}
/** The text names today ("today", "today's", "tonight", "this morning", "now"), not under a "not". */
export function namesToday(text: unknown): boolean {
  const t = normalizeAsk(text);
  return TODAY_RE.test(t) && !NOT_TODAY_RE.test(t);
}
/** The text rules today out ("not today", "instead of today"). */
export function negatesToday(text: unknown): boolean {
  return NOT_TODAY_RE.test(normalizeAsk(text));
}

// WHOSE. Another person named as the session's owner or beneficiary. A bare pronoun is
// read only where it is the object ("for him", "build her a …", "their workout"), so a
// coach's "do them last" never reads as someone else's session.
const OTHER_PERSON_NOUN = String.raw`(?:wife|husband|partner|spouse|girlfriend|boyfriend|fianc[eé]e?|sons?|daughters?|kids?|child(?:ren)?|boys|girls|baby|toddler|teen(?:ager)?s?|mom|mum|mother|dad|father|parents?|brothers?|sisters?|siblings?|grand(?:ma|pa|mother|father|parents?)|aunt|uncle|cousins?|nephew|niece|family|friends?|buddy|buddies|mates?|roommates?|flatmates?|colleagues?|co-?workers?|boss|clients?|athletes?|students?|trainees?|members|team(?:mates)?|class(?:es)?|group|squad|patients?|someone\s+else|somebody\s+else|others|everyone)`;
const OTHER_PERSON_RE = new RegExp(
  [
    String.raw`\b${OTHER_PERSON_NOUN}(?:'s)?\b`,
    String.raw`\bfor\s+(?:him|her|them)\b`,
    String.raw`\b(?:build|make|give|create|set\s+up|start|open|design|write|put\s+together)\s+(?:him|her|them)\s+(?:a|an|the|their|his|her|some)\b`,
    String.raw`\b(?:his|their)\s+(?:[\w-]+\s+){0,2}?(?:sessions?|workouts?|training)\b`,
  ].join("|"),
  "i"
);
// A capitalized name as owner or beneficiary ("Sarah's session", "a session for Sam"):
// case-sensitive, and never a day, a month or a contraction.
const NAMED_PERSON_RE = /\b(?!(?:Today|Tonight|Tomorrow|Yesterday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|Let|It|That|What|Here|There|Who|Where|How|He|She|Your|My|Our)\b)[A-Z][a-z]+'s\b|\bfor\s+(?!(?:Today|Tonight|Tomorrow|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|I|Upper|Lower|Push|Pull|Legs|Full)\b)[A-Z][a-z]+\b/;

/** The text names a person other than the athlete as the session's owner or beneficiary. */
export function namesOtherPerson(text: unknown): boolean {
  const t = normalizeAsk(text);
  return OTHER_PERSON_RE.test(t) || NAMED_PERSON_RE.test(t);
}

/** Today's session of the athlete's own: no other day, no "not today", no other person. */
export function aboutTodaysOwnSession(text: unknown): boolean {
  return !namesOtherDay(text) && !negatesToday(text) && !namesOtherPerson(text);
}

// NOT NEGATED: a negation anywhere ahead of the verb in its clause.
const NEGATION_RE =
  /\b(?:not|no|never|nor|stop|without|nevermind|dont|wont|cant|didnt|doesnt|wouldnt|shouldnt|isnt)\b|n't\b|\bnever\s+mind\b/i;

/** A clause that says no to something in it. */
export function clauseNegates(clause: string): boolean {
  return NEGATION_RE.test(clause);
}

function negatedBefore(clause: string, index: number): boolean {
  return NEGATION_RE.test(clause.slice(0, Math.max(0, index)));
}

// WHAT. A screen named after a session, and a session of something other than training.
const SESSION_SCREEN_HEAD_RE =
  /^\s*(?:histor(?:y|ies)|logs?|logbook|plans?|program(?:me)?s?|timers?|clock|stopwatch|settings?|pages?|tabs?|screens?|views?|summar(?:y|ies)|stats|statistics|calendar|schedules?|list|library|notes|editor|templates?|tracker|app|charts?|graphs?|reports?|records?|data|details|playlist|music|reminders?|alarm|notifications?|feed|archive)\b/i;
const NON_TRAINING_MODIFIER_RE =
  /\b(?:sleep|nap|meditation|breathing|breathwork|mindfulness|chat|coaching|therapy|study|work|zoom|planning|tracking|recording|photo|video|journal(?:ing)?|call)\b/i;

// ---- the start ask ----
// An imperative or first-person-intent start/open verb at the HEAD of its clause ("start
// my workout", "let's start today's session", "can you open today's training day", "time
// to start my session"), whose object is a training session. A verb buried mid-clause is
// not an ask: "protein shake before I start my workout", "forgot to start my watch",
// "how do I start a workout?".
const START_FILLER = String.raw`(?:(?:ok(?:ay)?|so|and|now|alright|right|great|cool|yes|yeah|yep|hey|please)\b[,!.\s]*)*`;
const START_INTENT = String.raw`(?:(?:let'?s|let\s+us|time\s+to|i(?:'d|\s+would)\s+like\s+to|i\s+(?:want|wanna|need)\s+to|i'?m\s+(?:going\s+to|gonna|ready\s+to)|(?:can|could|would|will)\s+you(?:\s+please)?|please)\s+)?`;
const START_VERB = String.raw`(?:start|open|begin|kick\s+off|pull\s+up|bring\s+up|take\s+me\s+to|launch)`;
const START_HEAD_RE = new RegExp(String.raw`^${START_FILLER}${START_INTENT}${START_VERB}\s+(.*)$`, "i");
// The object: up to two determiners, up to two modifiers, then the session noun; the
// word after the noun decides whether it was a screen ("the workout log").
const SESSION_OBJECT_RE =
  /^(?:up\s+)?((?:(?:my|your|the|today'?s|todays|this|our|a|an)\s+){0,2})((?:[\w'-]+\s+){0,2}?)(sessions?|workouts?|training\s+day|training|lifting\s+day|gym\s+day)\b(.*)$/i;

/** `rest` (what follows an open/start verb) is a training session of the athlete's: not a screen, not a non-training session. */
function namesSessionObject(rest: string): boolean {
  const object = SESSION_OBJECT_RE.exec(rest.trim());
  if (!object) return false;
  return !NON_TRAINING_MODIFIER_RE.test(object[2]) && !SESSION_SCREEN_HEAD_RE.test(object[4]);
}

function startAskInClause(clause: string): boolean {
  const head = START_HEAD_RE.exec(clause);
  return !!head && namesSessionObject(head[1]) && aboutTodaysOwnSession(clause);
}

// A start with no session noun of its own ("…and let's start", "let's get going"): read
// only beside a build ask, where it says the session being built is for right now.
const BARE_START_CLAUSE_RE = new RegExp(
  String.raw`^${START_FILLER}(?:(?:let'?s|time\s+to|i'?m\s+ready\s+to)\s+(?:start|begin|get\s+(?:started|going)|kick\s+(?:it\s+)?off)(?:\s+(?:it|(?:my|the|this|our|today'?s)\s+(?:session|workout|training)))?|let'?s\s+go)\s*(?:now|right\s+away)?\s*$`,
  "i"
);

// Any start/open in the message under a negation ("don't open today's session yet",
// "please don't start it") contradicts a start ask elsewhere in it.
const START_NEGATED_RE =
  /\b(?:don'?t|do\s+not|not|never|can'?t|cannot|won'?t|didn'?t|did\s+not)\s+(?:\w+\s+){0,2}?(?:start|open|begin|kick\s+off|launch)\b/i;
const FOOD_FRAME_RE = /^log\s+food\s*:\s*/i;

function withoutFoodFrame(message: unknown): string {
  return normalizeAsk(message).replace(FOOD_FRAME_RE, "").trim();
}

/** The clauses that ask to start or open the athlete's own session today. */
function startAskClauses(message: unknown): SessionClause[] {
  const text = withoutFoodFrame(message);
  if (!text || START_NEGATED_RE.test(text)) return [];
  return sessionAskClauses(text).filter((clause) => startAskInClause(clause.text));
}

/**
 * The athlete asks to start or open THEIR OWN training session for TODAY ("let's start
 * today's session", "open my workout"). Read with the Intake composer's "Log food:" frame
 * taken off. Food elsewhere in the message does not undo the ask: the router logs the
 * food and the coach opens the session in the same turn (decideChatRouting).
 */
export function chatMessageStartsSession(message: unknown): boolean {
  return startAskClauses(message).length > 0;
}

/** Some clause of the message is a bare start ("…and let's start", "let's go"). */
export function messageHasBareStart(message: unknown): boolean {
  return sessionAskClauses(withoutFoodFrame(message)).some((clause) => BARE_START_CLAUSE_RE.test(clause.text));
}

/**
 * The message with its session-ask clauses (start and build) taken out — what the
 * capture lane reads beside the ask. "Log food: open my today's training day" leaves
 * nothing (the frame alone is not food); "pasta with chicken, now let's start my session"
 * leaves "pasta with chicken".
 */
export function textBesideSessionAsk(message: unknown): string {
  const text = normalizeAsk(message);
  const framed = FOOD_FRAME_RE.exec(text);
  const body = framed ? text.slice(framed[0].length) : text;
  const builds = chatMessageBuildsTodaySession(body);
  const asks = startAskClauses(body);
  if (builds) {
    for (const clause of sessionAskClauses(body)) {
      if (buildAskInClause(clause) && !asks.some((a) => a.start === clause.start)) asks.push(clause);
    }
    asks.sort((a, b) => a.start - b.start);
  }
  if (!asks.length) return text;
  let rest = "";
  let last = 0;
  for (const clause of asks) {
    rest += body.slice(last, clause.start);
    last = clause.end;
  }
  rest += body.slice(last);
  rest = rest
    .replace(/\s+(?:and|then|so|now|ok(?:ay)?)\s*$/i, "")
    // The ask's own closing "?" or "." belongs to the ask, not to what is left beside it.
    .replace(/^[\s,.;:!?–—-]+|[\s,.;:!?–—-]+$/g, "")
    .trim();
  if (!/[a-z0-9]/i.test(rest)) return "";
  return framed ? `${framed[0]}${rest}` : rest;
}

/**
 * Food named beside a session ask, by the router's own food detector (hasFoodEvidence) —
 * never a meal NOT eaten ("had no breakfast") and never a question about food.
 */
export function foodBesideSessionAsk(beside: unknown): boolean {
  const text = withoutFoodFrame(beside);
  if (!text || text.includes("?") || NARRATIVE_QUESTION_LEAD.test(text)) return false;
  return hasFoodEvidence(text) && !foodIntakeNegated(text);
}

/** A session ask with nothing food-shaped beside it: typed into the food box, still not food. */
export function sessionAskWithoutFood(message: unknown): boolean {
  if (!chatMessageAsksForTodaySession(message)) return false;
  return !foodBesideSessionAsk(textBesideSessionAsk(message));
}

// ---- the build ask ----
// A build/change verb governing a session noun in its own clause ("make today's session
// longer", "add some arm work to today's session"), or "I want / need a <…> session" /
// "let's do upper body". The polite-question form is the ask itself ("can you make
// today's session longer?"); any other question is not.
const BUILD_NOUN = String.raw`(?:sessions?|workouts?|training(?:\s+day)?|lift(?:ing)?|gym\s+session|plan|day|card|upper(?:[- ]body)?|lower(?:[- ]body)?|full[- ]body|push|pull|legs?|leg\s+day|exercises?)`;
const BUILD_VERB_RE = new RegExp(
  String.raw`\b(?:combine|merge|build|make(?!\s+sure)|give|create|put\s+together|design|write|set\s+up|prep(?:are)?|turn|swap|switch|change|lengthen|extend|shorten|add|drop|remove|lighten|trim|rework|redo|rebuild)(?:\s+(?:me|us))?(?:\s+[\w'-]+){0,6}?\s+(${BUILD_NOUN})\b`,
  "i"
);
const BUILD_WANT_RE = new RegExp(
  String.raw`\b(?:i\s+(?:want|need|'d\s+like|would\s+like)\s+(?:a|an|some)|let'?s\s+(?:do|go(?:\s+with)?))(?:\s+[\w'-]+){0,3}?\s+(${BUILD_NOUN})\b`,
  "i"
);
const MERGE_VERB_RE = /\b(?:combine|merge)\b/i;
// The polite-question form of the ask: "can you make…", "could I get…", "would you mind
// making…" (its gerund read as the verb).
const BUILD_POLITE_RE =
  /^(?:(?:can|could|would|will)\s+you(?:\s+please)?(?:\s+mind)?|(?:do|would)\s+you\s+mind|(?:can|could|may)\s+i\s+(?:get|have))\s+/i;
const BUILD_GERUND_BASE: Readonly<Record<string, string>> = {
  making: "make",
  building: "build",
  giving: "give",
  creating: "create",
  changing: "change",
  swapping: "swap",
  switching: "switch",
  shortening: "shorten",
  lengthening: "lengthen",
  extending: "extend",
  adding: "add",
  dropping: "drop",
  removing: "remove",
  lightening: "lighten",
  trimming: "trim",
  turning: "turn",
  designing: "design",
  putting: "put",
  setting: "set",
};
// A question that is not the polite form of the ask ("what is today's session?", "why did
// you make it so long?") asks nothing to be built.
const QUESTION_LEAD_RE = /^(?:should|could|would|will|can|what|how|why|is|are|was|were|do|does|did|has|when|where|which|who)\b/i;
// Rest and skip anywhere in the message contradict a build ask.
const BUILD_REST_RE =
  /\bskip(?:s|ping|ped)?\b|\brest\s+day\b|\b(?:a|to|some)\s+rest\b(?!\s+of)|\bday\s+off\b|\bsit\s+(?:it|this|today)\s+out\b|\btake\s+it\s+easy\b/i;
// A clause that logs, or that is about food (a meal plan for today is not a session).
const BUILD_LOG_RE = /\b(?:log|logged|logging|record|recorded|track|tracked)\b/i;
const BUILD_FOOD_RE = /\b(?:meals?|food|diet|nutrition|calories|macros|breakfast|lunch|dinner|snacks?|recipes?|menu)\b/i;
// WHOSE, for a build verb: the word between the verb and its article is who it is FOR —
// "give ME a session", "make IT a full upper body"; "build Sarah a session" is not ours.
const BUILD_FOR_RE =
  /^(?:set\s+up|put\s+together|\w+)\s+(?!(?:me|us|it|this|that|today|tonight|myself|up|together)\b)[\w'-]+\s+(?:a|an|some|another)\b/i;

/** The build ask in one clause: whether there is one, and whether its verb merges days. */
function buildAskInClause({ text: clause, question }: SessionClause): { merge: boolean } | null {
  const polite = BUILD_POLITE_RE.test(clause);
  if (!polite && question && QUESTION_LEAD_RE.test(clause)) return null;
  const text = polite
    ? clause
        .replace(BUILD_POLITE_RE, (m) => (/\bi\s+(?:get|have)\s+$/i.test(m) ? "give me " : ""))
        .replace(/^(\w+ing)\b/i, (gerund) => BUILD_GERUND_BASE[gerund.toLowerCase()] ?? gerund)
    : clause;
  const verb = BUILD_VERB_RE.exec(text);
  const match = verb ?? BUILD_WANT_RE.exec(text);
  if (!match) return null;
  if (negatedBefore(text, match.index)) return null;
  if (BUILD_LOG_RE.test(text) || BUILD_FOOD_RE.test(text)) return null;
  if (namesOtherPerson(text) || (verb && BUILD_FOR_RE.test(text.slice(verb.index)))) return null;
  // The noun is a screen's name ("a workout log for today").
  if (SESSION_SCREEN_HEAD_RE.test(text.slice(match.index + match[0].length))) return null;
  return { merge: MERGE_VERB_RE.test(match[0]) };
}

// The day one clause names for a session: "today", "other", or null when it names none.
// A merge names its SOURCES ("combine yesterday's and today's plan"): it is today's when
// today is among them, and dates nothing otherwise.
function clauseDay(clause: string): "today" | "other" | null {
  if (negatesToday(clause)) return "other";
  const today = TODAY_RE.test(clause);
  if (MERGE_VERB_RE.test(clause)) return today ? "today" : null;
  if (namesOtherDay(clause)) return "other";
  return today ? "today" : null;
}

/**
 * The athlete asks for TODAY's own session to be BUILT or CHANGED (the `todaySession`
 * gate). The clause carrying the ask decides its day when it names one. One that names
 * none takes the day of the NEAREST clause that does ("…, for today, can you build me a
 * push session?"; "build me a push session, I'll do it tomorrow"), or — with no day named
 * anywhere — a start beside it ("…and let's start"). Unknown is shut, and so is any "not
 * today" in the message.
 */
export function chatMessageBuildsTodaySession(message: unknown): boolean {
  const text = withoutFoodFrame(message);
  if (!text || BUILD_REST_RE.test(text) || negatesToday(text)) return false;
  const clauses = sessionAskClauses(text);
  const days = clauses.map((clause) => clauseDay(clause.text));
  const startsNow = clauses.some(
    (clause) => startAskInClause(clause.text) || BARE_START_CLAUSE_RE.test(clause.text)
  );
  return clauses.some((clause, index) => {
    if (!buildAskInClause(clause)) return false;
    const own = days[index];
    if (own) return own === "today";
    let nearest: "today" | "other" | null = null;
    for (let distance = 1; distance < clauses.length && !nearest; distance++) {
      nearest = days[index - distance] ?? days[index + distance] ?? null;
    }
    return nearest ? nearest === "today" : startsNow;
  });
}

/**
 * Every session ask in one place, for the router: a start ask (open today's own
 * session) or a build ask (build/change it). Either one makes the turn the coach's.
 */
export function chatMessageAsksForTodaySession(message: unknown): boolean {
  return chatMessageStartsSession(message) || chatMessageBuildsTodaySession(message);
}

// ---- the coach's offer ----
// The coach's own offer ("Want me to open today's session?", "Want me to set that up as
// today's session?") read the same way, offer by offer: an OPEN offer is a start/open
// verb whose object is a training session (or a pronoun — "open it?"), for today or no
// day named, for the athlete; a BUILD offer names today and a build verb. An offer about
// another day ("start tomorrow's session early?", "open your session from Tuesday?"),
// another person, a screen ("a recovery week session plan?") or something that is not
// training ("start tracking your sleep session?") is no offer about today's session.
const COACH_OFFER_RE =
  /\b(?:(?:do\s+you\s+)?want\s+me\s+to|would\s+you\s+like\s+me\s+to|shall\s+i|should\s+i|i\s+can|i\s+could)\s+([^?.!\n]*)/gi;
const COACH_OPEN_HEAD_RE =
  /^(?:(?:go\s+ahead\s+and|just)\s+)?(?:open|start|begin|pull\s+up|bring\s+up|launch|kick\s+off|load)\b(?:\s+up)?/i;
const COACH_BUILD_WORDS_RE =
  /\b(?:set\s+(?:\w+\s+)?up|build|make|swap|switch|change|combine|merge|put\s+together|create|design|rework|redo|rebuild|lighten|shorten|lengthen|extend|trim|add|drop|remove|replace|turn)\b/i;
const COACH_TODAY_NAMED_RE = /\b(?:today'?s|todays|for\s+today|today|tonight(?:'?s)?)\b/i;
const COACH_SESSION_WORD_RE = /\b(?:sessions?|workouts?|training(?:\s+day)?|lift(?:ing)?|it|that|this)\b/i;

/** What one coach offer offers about today's session: "open", "build", or null (not about today's own). */
function readCoachOffer(span: string): "open" | "build" | null {
  const offer = normalizeAsk(span);
  if (!offer || namesOtherPerson(offer) || namesOtherDay(offer) || negatesToday(offer)) return null;
  const head = COACH_OPEN_HEAD_RE.exec(offer);
  if (head && !COACH_BUILD_WORDS_RE.test(offer)) {
    return namesSessionObject(offer.slice(head[0].length)) ? "open" : null;
  }
  if (COACH_BUILD_WORDS_RE.test(offer) && COACH_TODAY_NAMED_RE.test(offer) && COACH_SESSION_WORD_RE.test(offer)) {
    return "build";
  }
  return null;
}

/**
 * Which of today's sessions the coach's message offered: "open" when every offer about
 * it only opens what is there, "build" when any sets up / builds / changes it, else null.
 */
export function coachOfferAboutTodaySession(priorCoachMessage: unknown): "open" | "build" | null {
  const text = normalizeAsk(priorCoachMessage);
  const offers = [...text.matchAll(COACH_OFFER_RE)]
    .map((m) => readCoachOffer(m[1]))
    .filter((kind): kind is "open" | "build" => kind != null);
  if (!offers.length) return null;
  return offers.every((kind) => kind === "open") ? "open" : "build";
}

/** The coach's message is about another day and not today (a session laid out for tomorrow). */
export function coachMessageIsForAnotherDay(priorCoachMessage: unknown): boolean {
  const text = normalizeAsk(priorCoachMessage);
  return (namesOtherDay(text) && !COACH_TODAY_NAMED_RE.test(text)) || namesOtherPerson(text);
}

/** Independent guard shared by classification and the receipt-only bypass. */
export function chatMessageRequestsCoaching(message: unknown): boolean {
  return COACHING_REQUEST.test(String(message ?? ""));
}

// Settled public entrypoint used by the runtime and policy benchmark. Keep the
// narrower input contract stable even if internal classifiers gain context.
export function classifyChatRoute(input: {
  message?: string | null;
  has_image?: boolean;
  recent_food_capture?: boolean;
  recent_food_meals?: readonly string[];
  talk?: ChatTalkState;
}): ChatRoutingDecision {
  return decideChatRouting(input);
}

/** Raise a prior decision to a higher lane without ever permitting a downgrade. */
export function escalateChatRouting(
  decision: ChatRoutingDecision,
  lane: ChatLane,
  reasonCodes: ChatRoutingReasonCode[] = []
): ChatRoutingDecision {
  const valid = normalizeChatRoutingDecision(decision);
  if (!valid) throw new Error("invalid chat routing decision");
  const nextLane = LANE_RANK[lane] > LANE_RANK[valid.lane] ? lane : valid.lane;
  const reasons = new Set<ChatRoutingReasonCode>(valid.reason_codes);
  for (const reason of reasonCodes) if (REASON_SET.has(reason)) reasons.add(reason);
  return {
    policy_version: CHAT_ROUTING_POLICY_VERSION,
    lane: nextLane,
    reason_codes: CHAT_ROUTING_REASON_CODES.filter((reason) => reasons.has(reason)),
  };
}

export function normalizeChatRoutingDecision(value: unknown): ChatRoutingDecision | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.policy_version !== CHAT_ROUTING_POLICY_VERSION || !LANE_SET.has(String(raw.lane))) return null;
  if (!Array.isArray(raw.reason_codes) || raw.reason_codes.length === 0) return null;
  const reasons = raw.reason_codes.map(String);
  if (reasons.some((reason) => !REASON_SET.has(reason))) return null;
  return {
    policy_version: CHAT_ROUTING_POLICY_VERSION,
    lane: raw.lane as ChatLane,
    reason_codes: CHAT_ROUTING_REASON_CODES.filter((reason) => reasons.includes(reason)),
  };
}

/**
 * Normalize a provider -> KEY -> {model, reasoning} override map. Only the shape is
 * validated here; provider capabilities stay adapter-owned (agents.ts clamps what a
 * given CLI can actually take). `keys` is the closed set of second-level names, so
 * the same normalizer serves the chat lanes and the op/task profile overrides.
 */
export function normalizeProfileBindings<K extends string>(value: unknown, keys: readonly K[]): ProfileBindings<K> {
  let raw: unknown = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: ProfileBindings<K> = {};
  for (const [providerRaw, keysRaw] of Object.entries(raw as Record<string, unknown>)) {
    const provider = providerRaw.trim().slice(0, 80);
    if (!provider || !keysRaw || typeof keysRaw !== "object" || Array.isArray(keysRaw)) continue;
    const bound: ProviderProfileBindings<K> = {};
    for (const key of keys) {
      const profileRaw = (keysRaw as Record<string, unknown>)[key];
      if (!profileRaw || typeof profileRaw !== "object" || Array.isArray(profileRaw)) continue;
      const profile: ChatProfileBinding = {};
      if (typeof (profileRaw as Record<string, unknown>).model === "string") {
        const model = ((profileRaw as Record<string, unknown>).model as string).trim().slice(0, 160);
        if (model) profile.model = model;
      }
      const reasoning = String((profileRaw as Record<string, unknown>).reasoning ?? "").trim();
      if (REASONING_SET.has(reasoning)) profile.reasoning = reasoning as ChatReasoningLevel;
      if (profile.model || profile.reasoning) bound[key] = profile;
    }
    if (Object.keys(bound).length > 0) out[provider] = bound;
  }
  return out;
}

export function normalizeChatProfileBindings(value: unknown): ChatProfileBindings {
  return normalizeProfileBindings(value, CHAT_LANES);
}
/**
 * Resolve requested model/reasoning independently of any provider CLI syntax. The
 * model is, in order: the advanced per-lane override (chat_profile_bindings), else the
 * person's class choice for the lane's class (model_class_bindings; the coach lane reads
 * its own `coach` key first, then `fast`), else nothing — the CLI's own default model.
 */
export function resolveChatProfile(
  lane: ChatLane,
  selectedProvider: string | null | undefined,
  bindings: unknown,
  classBindings?: ChatClassModelBindings | null,
  reasonCodes?: readonly string[]
): ResolvedChatProfile {
  const normalized = normalizeChatProfileBindings(bindings);
  const provider = String(selectedProvider ?? "").trim();
  const bound = provider ? normalized[provider]?.[lane] : undefined;
  const model = bound?.model ?? classBoundChatModel(provider, chatLaneBindingClass(lane), classBindings);
  return {
    ...(model ? { model } : {}),
    reasoning: bound?.reasoning ?? laneReasoning(lane, reasonCodes),
  };
}
