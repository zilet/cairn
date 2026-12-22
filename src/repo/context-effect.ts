import { addDaysISO, localDateISO, stampLocalDay } from "./shared.js";
import { db } from "../db.js";
import { listContextEvents } from "./health.js";
import { requestMemo } from "./request-memo.js";

// ============================================================================
// THE ACTIVE-CONTEXT EFFECT — a one-mention life event shapes the day, then fades.
//
// An athlete says it once ("late loud concert last night", "travelling this week",
// "fighting a cold", "brutal week at work") as a context_event, and the system
// understands what that MEANS for the day and the labs WITHOUT being told again:
// expect worse sleep, treat an acute inflammation marker as transient (don't cap
// training on it), pull load back, know fueling is disrupted. Then it FADES — a
// late night is gone in a couple of days, a transient-inflammation window aligns
// to the acute-marker horizon, so a stale event never keeps shaping the day forever.
//
// DETERMINISTIC + PURE + null-safe: no agent calls, never throws, returns an empty
// shape when there's nothing to say. Word-bounded regexes (an `isAcuteMarker`-style
// floor) — never a score, only plain words + booleans the higher layers voice calmly.
// ============================================================================

// Decay defaults (days) when an event carries no explicit end_date. A late night
// is a 1-2 day thing; acute stress / a passing illness, several days; a
// transient-inflammation tail aligns to the acute-marker horizon (~14d) so a CRP
// drawn in the window reads informational, not a daily training cap.
const DECAY_LATE_NIGHT_DAYS = 2;
const DECAY_STRESS_DAYS = 5;
const DECAY_ILLNESS_DAYS = 5;
const DECAY_TRANSIENT_INFLAMMATION_DAYS = 14;

// Word-bounded classifiers. A late LOUD night (concert/party/show) wrecks sleep AND
// is a brief inflammatory load (alcohol, sleep debt, late food) → both flags.
const LATE_NIGHT_RE = /\b(late night|late-night|stayed? up late|up late|concert|gig|festival|show|party|partied|club|clubbing|rave|loud|wedding|bar crawl|night out|out late|red[- ]?eye|jet ?lag)\b/i;
// Plain acute stress / a poor night → expect worse sleep (no inflammation claim).
const STRESS_RE = /\b(stress(ed|ful)?|burn(ed|t)? ?out|overwhelmed|anxious|anxiety|deadline|crunch|hard week|brutal week|rough week|tough week|work(ing)? late|poor sleep|bad sleep|short sleep|barely slept|couldn'?t sleep|no sleep|restless|insomnia)\b/i;
// Illness — the ONE word list every read of a context event shares, with the everyday words an athlete uses ("under the weather", "run down",
// "sore throat", "congested"). Word-bounded so e.g. "bug" in "debug" never matches.
const ILLNESS_WORD = String.raw`(?:ill|illness|sick|sickness|flu|fever(?:ish)?|cold|covid|infection|food ?poison(?:ing)?|stomach(?: (?:bug|flu|virus|infection))?|gastro|bug|virus|norovirus|strep|bronchitis|pneumonia|tonsillitis|vomit(?:ing|ed)?|throwing up|threw up|diarrho?ea|unwell|under the weather|run[- ]?down|sore throat|cough(?:ing)?|congest(?:ed|ion)|sinus|migraine|nause(?:a|ous))`;
const ILLNESS_RE = new RegExp(String.raw`\b${ILLNESS_WORD}\b`, "i");
// An illness word is not always their illness. Three readings are set aside before ILLNESS_RE
// is asked (readsAsOwnIllness); anything still unclear stays an illness, the protective side.
//
// 1. The weather, the water, a tattoo, a vaccine, slang: the word names something else. A time word after
//    "cold" is weather too, unless it counts the days of one ("cold day 3", "bad cold week").
const NOT_ILLNESS_SENSE = new RegExp(
  [
    String.raw`\bcold[- ]+(?:plung\w*|water|showers?|baths?|dips?|tubs?|exposure|therapy|immersion|swim\w*|weather|climates?|temps?|temperatures?|snaps?|fronts?|spells?|air|winds?|rain|snow|winters?|mountains?|lakes?|sea|ocean|rivers?|places?|conditions|brews?|storage|calls?|feet|outside|outdoors|out there|up there|there)\b`,
    String.raw`(?<!\b(?:bad|head|chest|nasty|common|heavy|awful|terrible)[- ])\bcold[- ]+(?:ski|days?|nights?|mornings?|weeks?|weekends?|runs?|rides?|hikes?|camping|marathons?|races?|half|start)\b(?!\s*\d)`,
    String.raw`\b(?:in|into) the cold\b`,
    String.raw`\b(?:flu|covid)(?:[- ]19)?(?:(?: and| &|,|/) ?(?:flu|covid)(?:[- ]19)?)?[- ](?:shots?|jabs?|boosters?|vaccin\w*)\b`,
    String.raw`\bill[- ](?:fitting|fitted|advised|timed|prepared|equipped|suited|conceived|defined)\b`,
    String.raw`\bbug[- ]?(?:fix\w*|hunt\w*|bash\w*|reports?|triage|backlog|bites?|spray)\b`,
    String.raw`\bfever (?:pitch|dream)\b`,
    String.raw`(?<!\b(?:home|got|off|out|am|was|feeling|called|in|been|being|still) )\bsick (?:new )?(?:skis|boards?|snowboards?|bikes?|shoes|boots|gear|powder|lines|jumps|trails?|views?|beats|tricks?)\b`,
    String.raw`\bcold (?:and|&) (?:snowy?|wet|windy|rainy?|dark|icy|dry)\b`,
    String.raw`\b(?:snowy|wet|windy|rainy|dark|icy|freezing)(?: and|,)? cold\b`,
    String.raw`\bstomach[- ]+(?:tattoos?|piercings?|exercises?|workouts?|vacuums?|fat)\b`,
  ].join("|"),
  "gi"
);
// 2. On a trip a bare "cold" is the weather; only a cold somebody HAS counts.
const TRIP_BARE_COLD_RE =
  /(?<!\b(?:a|my|bad|head|chest|nasty|common|heavy|awful|terrible|mild|slight|light|(?:have|had|got|caught|catching|fighting)(?: the| this)?)[- ])\bcold\b/gi;
// Words that make "cold" the one they have, on a trip or beside a weather word.
const COLD_THEY_HAVE_RE =
  /\b(?:down with|lingering|man|summer) cold\b|\bcold (?:symptoms|sweats|coming on|is back)\b|\bcold, (?:resting|recovering)\b|\bcold\b.*\bin bed\b/i;
// 3. Somebody else's: a named relative, friend, coworker or pet is what the illness word is
//    said OF ("kid is sick", "wife has the flu", "home with a sick kid"). "The whole family"
//    is not somebody else, and a sentence that brings the athlete in keeps the word.
const OTHER_ONE = String.raw`(?:(?:step|grand)?(?:kids?|child(?:ren)?|sons?|daughters?|mothers?|fathers?|parents?|ma|pa)|bab(?:y|ies)|toddlers?|newborn|infant|boys?|girls?|wife|husband|partner|spouse|fianc[eé]e?|girlfriend|boyfriend|mom|mum|dad|brothers?|sisters?|siblings?|twins?|nana|aunt|uncle|cousins?|niece|nephew|in-laws?|friends?|buddy|(?:room|flat|house|team)mates?|neighbou?rs?|nanny|babysitter|co-?workers?|colleagues?|boss|clients?|coach|teacher|dogs?|cats?|pupp(?:y|ies)|kittens?|pets?|horses?)`;
const LINK_WORD = String.raw`(?:is|are|was|were|has|have|had|got|gets|getting|been|being|still|both|also|home|out|off|down|all|in bed|in|hospital|the er|with|who|caught|coming|feeling|running|tested|positive|for|a|an|the|this|really|very|pretty|quite|so|bad|nasty|high|mild|slight|head|chest)`;
const OTHERS_ILLNESS_RE = new RegExp(
  String.raw`(?<!\b(?:visit(?:ing|ed)|seeing|saw|from|after|at|with)(?: (?:my|our|the|a|an|his|her))? )\b${OTHER_ONE}(?:['’]s?)?(?: (?:and|&)(?: my| our| the)? ${OTHER_ONE})*(?: ${LINK_WORD}){0,6} ${ILLNESS_WORD}\b(?:(?:,| with| and)(?: (?:a|an|the|bad|high))* (?:flu|fever|cold|covid|virus|infection|cough|sore throat|stomach bug|strep|vomiting|diarrho?ea|pneumonia|bronchitis|norovirus|tonsillitis)\b)*|\b(?:sick|ill|unwell) (?:little |old )?${OTHER_ONE}\b`,
  "gi"
);
const ATHLETE_TOO_RE =
  /\bme (?:too|also|as well|next|now)\b|\b(?:and|then|now|next|gave|giving|passed|infected|spread|got|hit)(?: (?:it|this))?(?: to)? me\b|\band i\b|\bi(?: have|['’]ve)? (?:also|too|caught|got|feel (?!fine|ok|good|great))|\bi(?: am|['’]m) (?:also|sick|ill|next|down|unwell|too)\b|\bi have (?:it|the|a)\b|\bwe(?: are|['’]re| have)? (?:all|both|caught|got|sick)\b|\b(?:all|both) of us\b|\bmyself\b|\bnow mine\b|\bsame here\b|\bso (?:am|do) i\b/i;

function readsAsOwnIllness(text: string, kind: string): boolean {
  if (/^(?:illness|sick)$/i.test(kind.trim())) return true;
  const coldTheyHave = COLD_THEY_HAVE_RE.test(text);
  let own = coldTheyHave ? text : text.replace(NOT_ILLNESS_SENSE, " ; ");
  if (kind === "trip" && !coldTheyHave) own = own.replace(TRIP_BARE_COLD_RE, " ; ");
  if (!ILLNESS_RE.test(own)) return false;
  return ATHLETE_TOO_RE.test(own) || ILLNESS_RE.test(own.replace(OTHERS_ILLNESS_RE, " ; "));
}

// Travel / a trip → fueling is disrupted (restaurants, schedule, no scale).
const TRAVEL_RE = /\b(travel(l)?(ing|ed)?|trip|flight|flying|abroad|vacation|holiday|away|on the road|hotel|conference|business trip)\b/i;
const INJURY_RE = /\b(injur|strain(ed)?|sprain(ed)?|tweak(ed)?|pulled a|pulled my|tendin|tendon|fracture|broken|torn|niggle|hobbl|blister)\b/i;
const DECAY_INJURY_DAYS = 21;

export interface ActiveContextItem {
  title: string;
  kind: string;
  expect_worse_sleep: boolean;
  transient_inflammation: boolean;
  reduce_load: boolean;
  fueling_disrupted: boolean;
  decays_on: string | null;          // YYYY-MM-DD the effect fades on (inclusive end), or null = open-ended
  // The last day it eases load, when it eases any (null = open-ended): an illness's training
  // side ends well before its lab and fuelling tail (decays_on) does.
  load_until: string | null;
  reason: string;                    // one plain-words line — never a score
  // Set only on an event that is NOT filed as an injury and eases load for its injury words
  // alone ("Tweaked my knee"): a constraint, and never an illness.
  injury_words_only?: true;
}

// An injury past its expected window but not yet confirmed healed — worth ONE gentle
// "still bothering you?" so the coach can close it, never a nag.
export interface ResolveCandidate {
  id: number | null;
  title: string;
  since: string | null;
  likely_resolved: boolean; // already decayed (area trained since) vs merely past-window
  constraint_level: "soft_recheck";
}

export interface ContextEffect {
  active: ActiveContextItem[];
  expect_worse_sleep: boolean;
  transient_inflammation: boolean;
  reduce_load: boolean;
  fueling_disrupted: boolean;
  any: boolean;
  // Injuries the coach can gently confirm are healed (past-window, unresolved). Pull,
  // never push — the coach asks once, a one-tap/one-sentence resolve closes it.
  resolve_candidates: ResolveCandidate[];
}

// The searchable text of a context_event: kind + title + detail + meta.impact.
// meta may arrive parsed (hydrateContextEvent) or as a raw JSON string.
function eventText(ev: any): string {
  let meta: any = ev?.meta;
  if (meta == null && ev?.meta_json) { try { meta = JSON.parse(ev.meta_json); } catch { meta = null; } }
  const impact = meta && typeof meta === "object" ? meta.impact : null;
  return `${ev?.kind ?? ""} ${ev?.title ?? ""} ${ev?.detail ?? ""} ${impact ?? ""}`.trim();
}

/**
 * Does this context event read as an ILLNESS, whatever kind it was filed under?
 *
 * Their OWN illness, never the weather's "cold" or a sick child's (readsAsOwnIllness).
 * The same question `classifyEvent` asks below, exported because callers
 * outside this file need the answer on its own — a look-ahead has to know that "Flu
 * starts tomorrow", filed as a life_event, is a clinical shape and not a commitment.
 * Filing is a UI affordance; this is the judgement.
 */
export function contextEventReadsAsIllness(ev: any): boolean {
  const text = eventText(ev);
  return !!text && readsAsOwnIllness(text, String(ev?.kind ?? ""));
}

// A blood draw / lab visit — a MEASUREMENT-SENSITIVE commitment, which is neither an
// illness nor a constraint on capacity. The distinction the day read needs is about
// sequencing, not load: exercise before a draw can nudge the very numbers the draw is
// there to measure (lipids, glucose, inflammatory markers — many draws are fasted), so
// the morning belongs to the needle and any movement belongs after it. Word-bounded
// like every classifier here, and exported for the same reason the illness probe is:
// "Bloodwork — follow-up labs" is filed as a life_event, and the layer that decides
// the day's KIND has to recognize the shape with the one regex every surface shares.
const LAB_DRAW_RE =
  /\b(blood ?work|blood (?:draw|test|panel|sample)|lab (?:draw|work|visit|appointment)|labs|phlebotomy|fasting (?:labs?|blood)|venipuncture)\b/i;
export function contextEventReadsAsLabDraw(ev: any): boolean {
  const text = eventText(ev);
  return !!text && LAB_DRAW_RE.test(text);
}

// ---------- THE REST TRADE'S OWN BOOKKEEPING ROW ----------
//
// When the athlete trades a quiet day forward (src/domain/brain/rest-trade.ts) the
// trade is recorded as a context_event on the day it moves the rest TO, carrying
// `claims_day` so the day reads as the rest they chose. It is the system's own
// bookkeeping, not a commitment they told us about — so every reader that treats a
// calendar row as PRESSURE on the athlete must skip it, exactly the way the clinical
// shapes above are skipped. Left in, the trade's own row came back the next morning
// as "Rest day — traded adds schedule pressure today": a fresh caution on
// life_capacity, a hasFreshBrake, and — if the athlete trained anyway, which the
// read invites them to — a session compressed to 40 minutes blaming a commitment
// that does not exist.
//
// The key lives here, beside the other two shape probes, so the writer, the day read
// and the signal state cannot drift into two spellings of one flag. `day-read.ts`
// re-exports it under the name its existing callers already import.
export const REST_TRADE_META_KEY = "rest_trade";

/** Is this context event the rest trade's own claimed-day row? */
export function contextEventIsRestTrade(ev: any): boolean {
  if (!ev || typeof ev !== "object") return false;
  let meta: any = (ev as any).meta;
  if (meta == null && (ev as any).meta_json) {
    try {
      meta = JSON.parse(String((ev as any).meta_json));
    } catch {
      meta = null;
    }
  }
  return !!meta && typeof meta === "object" && (meta as any)[REST_TRADE_META_KEY] === true;
}

const INJURY_REASON = "an active injury is worth easing or working around";
const ILLNESS_REASON = "an illness is worth easing load for, and it can lift inflammation and disrupt eating";
const ILLNESS_TAIL_REASON = "a recent illness can still lift inflammation and disrupt eating";

// Classify one event into its effect flags + a decay horizon. Returns null when
// nothing matches (a plain family commitment, an injury with no inflammation word,
// etc.) so a non-matching event stays silent.
function classifyEvent(ev: any): ActiveContextItem | null {
  const text = eventText(ev);
  if (!text) return null;

  let expect_worse_sleep = false;
  let transient_inflammation = false;
  let reduce_load = false;
  let fueling_disrupted = false;
  const reasons: string[] = [];

  // A trip context_event always disrupts fueling (kind alone is enough), and its
  // text may also name illness/late-nights while travelling.
  const isTripKind = ev?.kind === "trip";
  // A structured injury event (kind alone is enough) eases/works around load — even when
  // the title names no recognized injury word (e.g. "Foot sole cuts from beach shells").
  const isInjuryKind = ev?.kind === "injury";

  // A past-window unresolved injury remains visible as a movement-specific soft
  // recheck, but does not keep the whole program under a reduce-load flag.
  const injuryProtective =
    !ev?.resolved && !ev?.likely_resolved && ev?.constraint_level !== "soft_recheck" && !ev?.needs_recheck;
  if ((isInjuryKind || INJURY_RE.test(text)) && injuryProtective) {
    reduce_load = true;
    reasons.push(INJURY_REASON);
  }
  if (LATE_NIGHT_RE.test(text)) {
    expect_worse_sleep = true;
    transient_inflammation = true;
    reasons.push("a late night out tends to cost sleep and stir up brief inflammation");
  }
  if (STRESS_RE.test(text)) {
    expect_worse_sleep = true;
    reasons.push("a stressful stretch usually means thinner sleep");
  }
  const illness = readsAsOwnIllness(text, String(ev?.kind ?? ""));
  if (illness) {
    reduce_load = true;
    transient_inflammation = true;
    fueling_disrupted = true;
    reasons.push(ILLNESS_REASON);
  }
  if (isTripKind || TRAVEL_RE.test(text)) {
    fueling_disrupted = true;
    reasons.push("travel tends to scramble fueling and the routine");
  }

  if (!expect_worse_sleep && !transient_inflammation && !reduce_load && !fueling_disrupted) {
    return null; // nothing this engine knows how to read — stay silent
  }

  // Decay horizon: an explicit end_date wins; otherwise a tag default. When the
  // event raises transient inflammation, the window is at LEAST the acute-marker
  // horizon (so a CRP drawn during it reads informational), but a real end_date
  // still bounds it. Pick the longest applicable default among matched effects,
  // anchored to the start date (falling back to open-ended if none).
  const start = ev?.start_date && /^\d{4}-\d{2}-\d{2}$/.test(String(ev.start_date)) ? String(ev.start_date) : null;
  const end = ev?.end_date && /^\d{4}-\d{2}-\d{2}$/.test(String(ev.end_date)) ? String(ev.end_date) : null;
  let decays_on: string | null = null;
  if (end) {
    decays_on = end;
  } else if (start) {
    let days = 0;
    if (LATE_NIGHT_RE.test(text)) days = Math.max(days, DECAY_LATE_NIGHT_DAYS);
    if (STRESS_RE.test(text)) days = Math.max(days, DECAY_STRESS_DAYS);
    if (reduce_load) days = Math.max(days, DECAY_ILLNESS_DAYS);
    if (isInjuryKind) days = Math.max(days, DECAY_INJURY_DAYS); // injuries linger longer than a cold
    if (transient_inflammation) days = Math.max(days, DECAY_TRANSIENT_INFLAMMATION_DAYS);
    decays_on = days > 0 ? addDaysISO(start, days) : null;
  }
  // No start AND no end → open-ended (decays_on null); an active-only fetch already
  // bounds it to "not yet ended", so it simply rides until archived. An illness never does:
  // undated, it runs the same window from the day it was told.
  if (!start && !end && illness && !isInjuryKind) {
    const told = stampLocalDay(ev?.created_at);
    if (told) decays_on = addDaysISO(told, DECAY_TRANSIENT_INFLAMMATION_DAYS);
  }
  // The training side: a stated end wins; a filed injury eases for its whole window; anything
  // else left open eases on its start day plus the next DECAY_ILLNESS_DAYS.
  let load_until = reduce_load ? decays_on : null;
  if (reduce_load && !end && !isInjuryKind) {
    const from = start ?? (illness ? stampLocalDay(ev?.created_at) || null : null);
    if (from) load_until = addDaysISO(from, DECAY_ILLNESS_DAYS);
  }

  return {
    title: String(ev?.title ?? "").trim() || "Recent event",
    kind: String(ev?.kind ?? "life_event"),
    expect_worse_sleep,
    transient_inflammation,
    reduce_load,
    fueling_disrupted,
    decays_on,
    load_until,
    reason: reasons.join("; "),
    ...(reduce_load && !illness && !isInjuryKind ? { injury_words_only: true as const } : {}),
  };
}

// Is `date` still inside this item's active window? Started on/before `date`, and
// not yet past its decay horizon. An item with no decays_on is open-ended (active
// until archived / its end_date passes — already bounded by the active-only fetch).
function withinWindow(ev: any, item: ActiveContextItem, date: string): boolean {
  const start = ev?.start_date && /^\d{4}-\d{2}-\d{2}$/.test(String(ev.start_date)) ? String(ev.start_date) : null;
  if (start && start > date) return false;                 // hasn't started yet
  // An illness with no start began, as far as anyone said, the day it was told; one told after
  // its own end is known for that last day only.
  if (!start && itemIsIllness(item)) {
    const told = stampLocalDay(ev?.created_at);
    const from = item.decays_on && item.decays_on < told ? item.decays_on : told;
    if (from > date) return false;
  }
  if (item.decays_on && item.decays_on < date) return false; // faded
  return true;
}

// The item as it stands on `date`: past `load_until` only its other effects are left, in words
// that no longer ask for an easier day. Null when easing load was all it did.
function itemOn(item: ActiveContextItem, date: string): ActiveContextItem | null {
  if (!item.reduce_load || !item.load_until || item.load_until >= date) return item;
  if (!item.expect_worse_sleep && !item.transient_inflammation && !item.fueling_disrupted) return null;
  const reason = item.reason
    .split("; ")
    .filter((line) => line !== INJURY_REASON)
    .map((line) => (line === ILLNESS_REASON ? ILLNESS_TAIL_REASON : line))
    .join("; ");
  return { ...item, reduce_load: false, reason };
}

// The headline read: the active context effect as of `date` (local today by
// default). Reads the active context_events, classifies each, keeps only those
// still inside their window, and ORs the flags across them. `events` may be passed
// in (testing / a caller that already has them) to skip the DB read.
export function activeContextEffect(date?: string, events?: any[]): ContextEffect {
  const d = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDateISO();
  let rows: any[];
  if (Array.isArray(events)) {
    rows = events;
  } else {
    try { rows = listContextEvents({ activeOnly: true, on: d }) as any[]; } catch { rows = []; }
  }

  const active: ActiveContextItem[] = [];
  const resolve_candidates: ResolveCandidate[] = [];
  for (const ev of rows) {
    if (!ev || typeof ev !== "object") continue;
    if (ev.archived) continue; // a passed-in (non-active-only) list may include archived rows
    if (ev.resolved) continue; // an explicitly-healed injury is closed — no active effect
    // A past-window, still-open injury is worth a gentle one-time "is it still bugging
    // you?" — surfaced as a pull candidate, whether or not it's decayed yet.
    if (ev.kind === "injury" && ev.past_window && !ev.resolved) {
      resolve_candidates.push({
        id: ev.id ?? null,
        title: String(ev.title ?? "").trim() || "an injury",
        since: ev.start_date ?? null,
        likely_resolved: !!ev.likely_resolved,
        constraint_level: "soft_recheck",
      });
    }
    const item = classifyEvent(ev);
    if (!item || !withinWindow(ev, item, d)) continue;
    const today = itemOn(item, d);
    if (today) active.push(today);
  }

  const eff: ContextEffect = {
    active,
    expect_worse_sleep: active.some((a) => a.expect_worse_sleep),
    transient_inflammation: active.some((a) => a.transient_inflammation),
    reduce_load: active.some((a) => a.reduce_load),
    fueling_disrupted: active.some((a) => a.fueling_disrupted),
    any: active.length > 0,
    resolve_candidates,
  };
  return eff;
}

// Signal-state's own definition of an illness: an active item that is not a filed injury and
// reduces load for more than its injury words.
const itemIsIllness = (item: ActiveContextItem): boolean =>
  item.kind !== "injury" && item.reduce_load && !item.injury_words_only;

/** Is one of these events (already the ones active on `date`) an illness still easing load? */
export function illnessAmong(date: string, events: any[]): boolean {
  return activeContextEffect(date, events).active.some(itemIsIllness);
}

// Every illness on record with the window the Brief gives it, read once a request whatever
// number of days is asked about.
function illnessWindows(): { ev: any; item: ActiveContextItem }[] {
  return requestMemo(
    "illness_windows",
    () =>
      (
        db
          .prepare(
            `SELECT kind, title, detail, meta_json, start_date, end_date, resolved_at, created_at
               FROM context_events WHERE COALESCE(archived, 0) = 0`
          )
          .all() as any[]
      ).flatMap((ev) => {
        const item = classifyEvent(ev);
        return item && itemIsIllness(item) ? [{ ev, item }] : [];
      }),
    (windows) => windows.slice()
  );
}

function illnessOn(date: string, last: (item: ActiveContextItem) => string | null): boolean {
  return illnessWindows().some(({ ev, item }) => {
    if (ev.resolved_at && stampLocalDay(ev.resolved_at) <= date) return false;
    const until = last(item);
    return withinWindow(ev, item, date) && (!until || until >= date);
  });
}

/**
 * Was an illness easing load on `date`, today or any past day? The Brief's one end: a stated
 * end, else the start day plus the next DECAY_ILLNESS_DAYS (over the day after that), and a
 * close ends it from its day on while the days before stay ill. It holds the server's own added work and floors a run; a read that
 * fails THROWS, so a caller deciding whether to add work fails closed.
 */
export const illnessActiveOn = (date: string): boolean => illnessOn(date, (item) => item.load_until);

/** The longer tail the labs and the fuelling reads keep: appetite and the scale settle later. */
export const illnessTailOn = (date: string): boolean => illnessOn(date, (item) => item.decays_on);

// True when an acute inflammation marker drawn on `readingDate` falls inside an
// active transient-inflammation window — so the connected brain can read that
// reading as INFORMATIONAL ("likely the concert / hard week / cold talking"),
// not as a standing training cap. Conservative: requires the effect to actually
// carry transient_inflammation AND the reading to sit between an item's start
// (when known) and its decay horizon. eff defaults to the current effect.
export function markerInTransientWindow(readingDate: string, eff?: ContextEffect): boolean {
  if (!readingDate || !/^\d{4}-\d{2}-\d{2}$/.test(readingDate)) return false;
  const e = eff ?? activeContextEffect();
  if (!e?.transient_inflammation) return false;
  for (const item of e.active) {
    if (!item.transient_inflammation) continue;
    // Inside the window: not after its decay horizon (when known). A null
    // decays_on means open-ended — any reading on/before "now" qualifies.
    if (item.decays_on && readingDate > item.decays_on) continue;
    return true;
  }
  return false;
}

// The acute-marker test — re-exported from its canonical home (propagation), the natural
// companion guard for gating `markerInTransientWindow` on the marker being acute-phase
// (hs-CRP, CK, ESR, WBC) not structural/chronic (ApoB, LDL, Lp(a)). The feared cycle
// doesn't exist (propagation does not import this module); resolving it through propagation
// keeps ONE classifier with ONE chronic-cluster guard.
export { isAcuteMarker } from "./propagation.js";
