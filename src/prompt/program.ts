// Program-facing prompts: the exercise how-to explanation, the exercise-name
// reconciliation, and the free-text onboarding extraction.
// Imported from the module, not the repo barrel: the mapper is pure (a static FIT
// catalog + token math, no db), so the prompt layer can ask it directly.
import { garminCandidatesForPrompt, mapExerciseToGarmin } from "../repo/garmin-exercise-map.js";
import { PROFILE_VOCABULARY } from "../repo/exercise-profile.js";
import { localDateISO } from "../repo/shared.js";
import { CAIRN_PERSONA, renderJsonContract } from "./shared.js";

const EXERCISE_EXPLANATION_SCHEMA = `{
  "setup": "<how to get into position, max 140 chars>",
  "move": "<the main execution cue, max 140 chars>",
  "feel": "<where it should be felt or what good reps feel like, max 140 chars>",
  "avoid": "<one safety/common-mistake cue, max 140 chars>"
}`;

// Frictionless onboarding: the user wrote ONE short free-text intro instead of
// filling a form. Extract a calm structured starting picture — never ask anything
// back. Only fill what they actually said; everything else stays null and Cairn
// learns it as they go (progressive understanding). Informational, never medical.
const ONBOARD_FIELDS = `
  "about_me": "<a clean 1-3 sentence summary of who they are, what they're training for, and any constraints — factual, in plain language>",
  "profile": { "sex": "male|female|null", "age": <int|null>, "height_cm": <number|null>, "weight_lb": <number|null>, "goal_weight_lb": <number|null>, "goal_date": "YYYY-MM-DD|null", "days_per_week": <int|null> },
  "goal": "lose|maintain|gain|recomp|null",
  "lifting": "no" | null,
  "lift_days": [ <weekday number 0-6, 0 = Sunday, ONLY for weekdays they named as lifting / gym days> ],
  "equipment": "<their exact words about what they have to train with, quoted, or null>",
  "lift_split": "<the split they NAMED for their lifting week, in their own words, e.g. upper/lower, push/pull/legs, full body — null if they named none>",
  "endurance_schedule": { "days": [ { "dow": <weekday number 0-6, 0 = Sunday, ONLY a weekday they named for running>, "kind": "easy|quality|long|any" } ] } | null,
  "endurance_goal": { "mode": "race|standing", "event": "<race name or kind, race mode>", "date": "YYYY-MM-DD (race mode)", "label": "<readiness label, e.g. 10k-ready, standing mode>", "distance_km": <number|null>, "target": "<their stated time or aim, e.g. sub-1:50|null>", "weekly_km": <number|null>, "weekly_sessions": <runs per week they said|null> } | null,
  "supplements": [ { "name": "Creatine monohydrate", "dose": "5 g", "frequency": "daily", "category": "performance", "related_markers": ["eGFR"] } ],
  "memories": [ { "content": "<durable preference or fact, e.g. trains fasted in the mornings>", "kind": "preference|constraint|decision|goal|observation" } ],
  "context_events": [ { "kind": "injury|trip|life_event", "title": "<short>", "detail": "<optional>", "meta": { "area": "<injury area>", "severity": "mild|moderate|severe" } } ],
  "movement_considerations": [ { "label": "<their condition in a few words, e.g. mild scoliosis>", "detail": "<optional: what they said about it>", "wants_addressed": <true only if they asked for the program to help with it> } ],
  "food_care_flags": [ { "flag": "pregnant|breastfeeding|eating_disorder|kidney_disease|dialysis|under_18|allergy", "foods": ["<allergy only: the foods they named>"], "age": <under_18 only: their age> } ] (only what they said is true of THEMSELVES now; [] otherwise)`;
const ONBOARD_SCHEMA = `{${ONBOARD_FIELDS}
}`;

// The first-run welcome asks the same extraction plus the coach's first words back and a
// starting fuel suggestion (src/coachOps/welcome.ts). The JSON Schema in
// src/agent-contracts.ts names every one of these fields, so constrained decoding keeps them.
const WELCOME_SCHEMA = `{${ONBOARD_FIELDS},
  "welcome_reply": "<2-4 warm, plain sentences in your own coaching voice, second person: what you understood about them and what you are putting in place first. No numbers about them, no scores, no 'you must', no app or engineering words.>",
  "fuel_start": { "target_kcal": <int|null>, "protein_g": <int|null>, "why": "<one plain sentence: what this starting point is based on>" }
}`;

export function buildOnboardPrompt(text: string, opts: { welcome?: boolean; today?: string; care?: string | null } = {}): string {
  const welcome = opts.welcome === true;
  const today = opts.today ?? localDateISO();
  const welcomeRules = welcome
    ? `
This is also your FIRST CONVERSATION with them. Write "welcome_reply": 2-4 warm, plain sentences that show
you understood what they are training for and what their week looks like, and say you are putting a first
week in place that they can change by just telling you. Settle "fuel_start" before you write the reply.
Only when it carries a number does the reply also say you are putting a starting food target in place
(never a calorie target when target_kcal is null). When both are null, promise no food target: when they
gave no weight, say in one light half-sentence that one can follow if they feel like sharing it, never as
a task or something missing. Second person, calm,
no exclamation marks, no numbers about their body, no scores or grades, never "you must" or "you need to".
Never name a weekday for a run they did not name themselves: Cairn places the runs on their calendar
after this conversation, so a weekday you guess here may not be the one it shows.
Write "fuel_start" only from what they said: protein_g from their bodyweight when they gave one (about
1.6 g per kg when they lift, about 2 g per kg when they lift and are losing, about 1.2-1.4 g per kg when they do
not lift; when they have a good deal to lose, count it from a sensible weight for their height, never from
their total weight; Cairn works out the exact number and may set another, so name no protein number in
"welcome_reply"), target_kcal only when their weight and goal
make a sensible estimate possible (a modest deficit for "lose", maintenance for "maintain"/"recomp", a
small surplus for "gain"); leave either null when you would be guessing. "why" says what it rests on.
When "lifting" is "no", "welcome_reply" promises no first week, no lifting and no training plan, and does
not assume they are training for something. Say plainly that you'll leave lifting out and work from what
they do and log: their days, their food, how they sleep and feel, their health readings. Mention once,
lightly, that they can tell you if they ever want to start lifting.
When they usually lift but said they cannot for now ("can't lift this month, sore shoulder"), no lifting
week starts today: "welcome_reply" promises none and says so plainly, says you'll remember the days they
usually train, and that they can tell you when they're ready or ask for work around it sooner. A narrower
limit ("no overhead pressing") is not that: they still get a week, shaped around it.
`
    : "";
  return `${CAIRN_PERSONA}

You're meeting the user for the FIRST time. They wrote a short intro about themselves.
Turn it into a calm, structured starting picture so the app is ready for them. DO NOT ask anything back —
this is a one-shot setup. Fill ONLY what they actually said or clearly implied; leave everything else
null/empty (Cairn learns the rest naturally over time). Approximate supplements sensibly (creatine →
~5 g/day; "some D" → Vitamin D3; whey → counts toward protein). Capture injuries as context_events —
an injury is something that HURTS or is healing. A lasting structural/postural condition they mention
(scoliosis, hypermobility, a leg-length difference, an old fused joint) that does not hurt goes in
movement_considerations, NOT context_events; set wants_addressed only when they say they want it worked
on. Never infer a condition they did not state. No medical advice. Fill "lift_days" only with weekdays
they actually named for lifting or the gym; a count of days alone ("three days a week") is
profile.days_per_week, never invented weekdays. Fill "lift_split" only with a split they named
("upper/lower", "PPL", "full body"), in their words; never infer one from a count of days. Fill
"equipment" with their exact words about what they have to train with ("two dumbbells and a band at home",
"I go to a big gym", "no gym this week, I'm travelling"), quoted from the intro; null when they did not say. Fill
"endurance_schedule" only with weekdays they named for running; a day's "kind" is what they said that
run is (a long run on Sunday is "long"), else "any" — never invent run days, and leave it null when
they gave none. Fill "lifting" with "no" ONLY when they said they do not lift ("I don't lift", "no weights,
I just run"); then do not repeat it in memories. Saying nothing about lifting is null, wanting to start is
null ("I don't lift, teach me" is wanting to start), and a pause ("can't lift this month", a sore shoulder, a trip) is null. Fill "endurance_goal" only for a running goal they
stated: a race with a date is mode "race" (resolve the date against today, ${today}, to the next
such day; a race with no date at all is not a race goal), an ongoing aim with no date ("stay 10k-ready")
is mode "standing"; a half marathon is 21.1 km, a marathon 42.2 km. Otherwise null.
${welcomeRules}${opts.care ? `ON RECORD ABOUT THEIR FOOD (it wins over the rules above): ${opts.care}\n` : ""}
${renderJsonContract(welcome ? WELCOME_SCHEMA : ONBOARD_SCHEMA)}

USER'S INTRO:
"""${String(text ?? "").slice(0, 4000)}"""`;
}

export function buildExerciseExplanationPrompt(detail: any): string {
  const ex = {
    name: detail?.name ?? "",
    muscle_group: detail?.muscle_group ?? null,
    mode: detail?.mode ?? "reps",
    constraint_note: detail?.constraint_note ?? null,
    cues: detail?.cues ?? null,
    appears: (Array.isArray(detail?.appears) ? detail.appears : []).map((a: any) => ({
      day: a?.day_number ?? null,
      day_name: a?.day_name ?? null,
      sets: a?.sets ?? null,
      reps: a?.rep_low != null || a?.rep_high != null ? [a?.rep_low ?? null, a?.rep_high ?? null] : null,
      seconds: a?.target_seconds ?? null,
      note: a?.note ?? null,
    })),
    recent: (Array.isArray(detail?.recent) ? detail.recent : []).slice(0, 5).map((r: any) => ({
      date: r?.date ?? null,
      weight: r?.weight ?? null,
      reps: r?.reps ?? null,
      rir: r?.rir ?? null,
      duration_sec: r?.duration_sec ?? null,
    })),
  };

  return `You write compact exercise detail text inside a strength training app.

Rules:
- Four short fields: setup, move, feel, avoid. Each field must be useful and <= 140 characters.
- Use plain coaching language for an intermediate lifter. No anatomy lecture.
- Respect constraint_note and existing cues. Never tell the user to push through pain.
- If mode is "timed", describe position and hold quality. If mode is "reps", describe repeatable reps.
- Informational only; do not diagnose or make clinical claims.

${renderJsonContract(EXERCISE_EXPLANATION_SCHEMA)}

EXERCISE DETAIL:
${JSON.stringify(ex)}`;
}

// Single-exercise classification for the background 'exercise' enrichment job
// (src/enrich.ts). When an athlete adds an off-plan movement, the deterministic
// canon already cleaned the name + guessed a group/mode; this refines that ONE
// entry so the app can file it, write a how-to, and generate good art. It only
// tidies metadata — it NEVER touches logged numbers, and it must NOT turn the
// movement into a different exercise (a different implement/angle/grip IS a
// different exercise). The apply path is conservative (fills gaps, never clobbers).
const EXERCISE_PROFILE_FIELDS = `{
  "pattern": "<ONE movement pattern from PATTERNS that this lift belongs to — or null if none fits>",
  "region": "<ONE region from REGIONS when the lift sits in one (a press angle, a curl grip, a triceps position, a calf type…) — or null when it sits in none>",
  "primary_group": "<ONE group from GROUPS: the muscle that does most of the work — or null if genuinely unclear>",
  "secondary": [{"group": "<ONE group from GROUPS that works as a synergist>", "share": <0.5 for a real second mover, 0.25 for a muscle that is only touched>}],
  "length_bias": "<lengthened when the hardest part of the rep loads the muscle stretched, shortened when it loads the muscle contracted, mid otherwise — or null>",
  "compound": <true for a multi-joint lift, false for a single-joint one, null if unclear>,
  "confidence": "<high when you are sure of this exact movement, medium when likely, low when guessing>"
}`;

// The vocabularies and rules the profile is held to. The lists come from the engine's own
// tables, so the prompt can never offer a value the writer would drop.
function exerciseProfileRules(): string {
  return `PROFILE (what this lift IS, so the app can credit the right muscles and read its progress):
- "pattern" must be ONE of PATTERNS, "region" ONE of REGIONS, every group ONE of GROUPS. NEVER invent a value; an unknown one is discarded. null is a good answer where nothing fits.
- Describe THIS exact movement (its implement, angle, grip), not the family it resembles. A close-grip bench press is a triceps-led press, not a chest fly.
- "secondary": at most four muscles, never the primary, each with share 0.5 or 0.25 only. Single-joint lifts usually have none.
- "confidence" is honest: low is a fine answer and is never applied; only medium and high are.

PATTERNS: ${PROFILE_VOCABULARY.patterns.join(", ")}
REGIONS: ${PROFILE_VOCABULARY.regions.join(", ")}
GROUPS: ${PROFILE_VOCABULARY.groups.join(", ")}`;
}

const EXERCISE_ENRICH_SCHEMA = `{
  "profile": ${EXERCISE_PROFILE_FIELDS.replace(/\n/g, "\n  ")},
  "canonical": "<the clean, canonical Title-Case name of THIS SAME movement (fix casing/typos/junk, keep the implement + angle); return it unchanged if already clean>",
  "muscle_group": "<primary muscle group, ONE of: chest, back, shoulders, biceps, triceps, quads, hamstrings, glutes, calves, core, forearms, rear delts, mobility — or null if genuinely unclear>",
  "mode": "reps|timed",
  "per_side": <true when it is done one side at a time and dosed per side (single-arm row, split squat, couch stretch, World's Greatest Stretch), false when both sides work together, null if unclear>,
  "equipment": "<short phrase for the main implement, e.g. 'a cable machine', 'a barbell', 'dumbbells', 'a resistance band', 'bodyweight' — or null if unclear>",
  "garmin_category": "<the CATEGORY of the ONE candidate below that is this same movement, copied EXACTLY — or null if none of them is>",
  "garmin_exercise": "<that candidate's EXERCISE, copied EXACTLY, or null when the candidate has none / only the category fits>"
}`;

export function buildExerciseEnrichPrompt(detail: any): string {
  const ex = {
    name: detail?.name ?? "",
    muscle_group: detail?.muscle_group ?? null,
    mode: detail?.mode ?? "reps",
    equipment: detail?.equipment ?? null,
    // Deliberately no constraint_note (as buildExerciseProfilePrompt): it can hold pain or
    // injury text, and nothing this classification returns depends on it.
  };
  // The FIT taxonomy the watch speaks. The deterministic mapper already answered as
  // far as its token overlap can (src/repo/garmin-exercise-map.ts); the model is
  // asked only for the long tail it could not place, and STRICTLY as a choice from
  // the shortlist — an invented enum is rejected by Garmin, so it must not be
  // possible for the model to produce one.
  const suggestion = mapExerciseToGarmin(String(ex.name), {
    muscle_group: ex.muscle_group,
    equipment: ex.equipment,
  });
  const candidates = garminCandidatesForPrompt(String(ex.name), 12, {
    muscle_group: ex.muscle_group,
    equipment: ex.equipment,
    resolved: suggestion,
  }).map((c) => ({
    display: c.display,
    category: c.category,
    exercise: c.exercise,
  }));
  return `You are a strength-training data librarian tidying ONE exercise a user just added to their log.
Classify this single movement so the app can file it cleanly. Do NOT invent or substitute a different exercise.

RULES:
- "canonical": the cleanest real Title-Case name of THIS SAME movement — fix casing, typos, and junk words, but keep the implement and angle. If the name is already clean, return it unchanged. NEVER change it into a different movement.
- "muscle_group": the primary muscle group it trains, from the allowed list, or null if genuinely unclear.
- "mode": "timed" for a held position measured in seconds (plank, dead hang, wall sit, a static stretch like a couch stretch or pigeon); "reps" for anything counted in reps — including controlled-rep mobility drills (CARs, ankle rockers, World's Greatest Stretch, 90/90 hip switches).
- "per_side": true only when each side is worked separately and the dose is counted per side.
- "equipment": a short phrase naming the main implement, or null if unclear.
- "garmin_category" / "garmin_exercise": the movement's slot in the watch's own exercise taxonomy, so a session logged here reads correctly on the watch.
  • You MUST copy a category/exercise pair VERBATIM from GARMIN_CANDIDATES below. NEVER invent, translate, abbreviate or reword an enum — an unknown value is rejected outright.
  • Pick the candidate that is the SAME movement. A different implement or angle is a different movement: prefer the candidate whose implement matches, and if only the general family matches, return that candidate's category with "garmin_exercise": null.
  • If NONE of the candidates is this movement, return null for BOTH. That is a perfectly good answer — a wrong match is worse than no match.
${suggestion.confidence === "none" ? "  • The offline mapper could not place this one, so your read matters here." : `  • The offline mapper already suggests {"category":${JSON.stringify(suggestion.category)},"exercise":${JSON.stringify(suggestion.exercise)}} (${suggestion.confidence} match). Confirm it, or choose a better candidate.`}
- "profile": the lift's movement pattern, region, primary muscle and synergists — see PROFILE below.
- Plain words, no scores. Informational only; never diagnose or make clinical claims.

${exerciseProfileRules()}

${renderJsonContract(EXERCISE_ENRICH_SCHEMA)}

EXERCISE:
${JSON.stringify(ex)}

GARMIN_CANDIDATES:
${JSON.stringify(candidates)}`;
}

// The profile alone, for the backfill of lifts that already exist (src/enrich.ts
// `exercise_profile` job). Nothing here may rename, merge or regroup a lift: the one thing it
// returns is the profile, and the writer holds it to the engine's vocabularies.
export function buildExerciseProfilePrompt(detail: any): string {
  const ex = {
    name: detail?.name ?? "",
    muscle_group: detail?.muscle_group ?? null,
    mode: detail?.mode ?? "reps",
    equipment: detail?.equipment ?? null,
    // Deliberately no constraint_note: it can hold pain or injury text, and a lift's mechanics
    // do not depend on it.
  };
  return `You are a strength-training data librarian. Describe ONE exercise from a user's log so the app can credit the right muscles and read their strength progress. Do NOT rename it or substitute a different exercise.

${exerciseProfileRules()}
- Plain words, no scores. Informational only; never diagnose or make clinical claims.

${renderJsonContract(EXERCISE_PROFILE_FIELDS)}

EXERCISE:
${JSON.stringify(ex)}`;
}

// Agentic exercise reconciliation — the clean-naming layer over the deterministic
// canonicalizer (src/repo/exercise-canon.ts). Users (and chat/import) name the
// same movement many ways and leave messy, descriptive titles ("incline db press
// lol 3x10"); the offline normalizer folds the obvious cases, but the long tail
// (a duplicate worded differently, a throwaway phrase that needs cleaning) is
// where a model helps. It clusters ONLY same-MOVEMENT names and profiles each to a
// clean canonical + muscle group + mode. This only tidies NAMES and tags groups
// for reuse — it NEVER touches the user's logged numbers — so a conservative
// miss is harmless; an over-merge (folding two different movements together) is
// the only real risk. Hence: when unsure, do NOT merge.
export function buildExerciseReconcilePrompt(
  items: Array<{
    name: string;
    group: string | null;
    sets: number;
    days?: number;
    mode?: string | null;
    last_used?: string | null;
    in_plan?: boolean;
  }>
): string {
  const list = items
    .map((it) => {
      const days = Number(it.days ?? 0);
      const usage =
        `${it.sets} set${it.sets === 1 ? "" : "s"}` +
        (days ? ` over ${days} day${days === 1 ? "" : "s"}` : "") +
        (it.last_used ? `, last ${it.last_used}` : "") +
        (it.mode ? `, ${it.mode}` : "") +
        (it.in_plan ? ", in plan" : "");
      return `  - "${it.name}" [${it.group ? it.group : "no group"}; ${usage}]`;
    })
    .join("\n");
  return `${CAIRN_PERSONA}

Right now you're acting as a strength-training data librarian. Below is a list of EXERCISE NAMES from one
user's training log — many are messy, descriptive, or the same movement worded different ways. Each line
also shows usage context: [muscle group; set count over distinct logged days, last-used date, logging
mode, whether it's in the current plan].
Your job has TWO parts:
  1. tidy each name to a clean canonical title + muscle group + mode (the "groups" array);
  2. propose MERGES — pairs where the SAME lift was logged under two different names (the "merges" array).

RULES for "groups" (a wrong merge folds two different movements together — be CONSERVATIVE):
- Group two names ONLY if they are unambiguously the SAME MOVEMENT. A different IMPLEMENT or ANGLE is a
  DIFFERENT exercise — do NOT merge across them:
    • barbell vs dumbbell ("Barbell Bench Press" ≠ "Dumbbell Bench Press")
    • incline vs flat vs decline ("Incline DB Press" ≠ "Flat DB Press")
    • machine vs free-weight, cable vs barbell, smith vs barbell
- CORRECT merges are the SAME movement reworded: "incline db press" = "incline dumbbell press" =
  "Incline DB Press". When unsure, do NOT merge — keep them separate.
- A single messy/descriptive title with NO duplicate is STILL a valid group IF it needs cleaning —
  emit it alone with a cleaned canonical (e.g. "incline db press lol 3x10" → canonical "Incline DB
  Press", members: ["incline db press lol 3x10"]). Skip a name that is already clean and unique.
- "members" = the EXACT names from the list (verbatim) that belong to the group. Every member must be a
  string copied from the list below.
- "canonical" = the cleanest real form of the movement, Title Case, no rep schemes / no junk words
  (e.g. "Romanian Deadlift", "Incline DB Press") — the cleanest existing member is fine.
- "group" = the muscle group this movement primarily trains, ONE of: chest, back, shoulders, biceps,
  triceps, quads, hamstrings, glutes, calves, core, forearms, rear delts, mobility — or null if truly
  unclear. Use "mobility" for stretches/mobility drills, "core" for ab/anti-rotation work.
- "mode" = "timed" for held positions measured in seconds (plank, dead hang, wall sit, a stretch);
  "reps" for everything counted in reps.

RULES for "merges" — TWO separate exercise ROWS that are the SAME lift, so their split history should
become one. This ACTUALLY moves logged history, so the bar is HIGHER than tidying a name:
- Propose a merge ONLY when "from" and "into" are the SAME lift under a different name — e.g.
  "Squat" → "Back Squat", "Bench Press" → "Barbell Bench Press", "Single arm DB pulls" → "Single-Arm DB Row".
- NEVER merge across a real difference — a different implement, angle, grip, stance, or assistance is a
  DIFFERENT lift: barbell ≠ dumbbell, incline ≠ flat, assisted ≠ unassisted, Pendlay ≠ bent-over,
  sumo ≠ conventional, single-arm ≠ two-arm, seated ≠ standing.
- "into" should be the fuller / cleaner / better-established name (more logged days, or in the plan);
  "from" is the stray duplicate that should fold into it. Both MUST be verbatim names from the list.
- "confidence" = "high" only when you are certain it's the same lift; "medium"/"low" when plausible but
  not sure. Only "high" merges are applied automatically; the rest are surfaced as suggestions.
- If two names each have a lot of independent history, they are probably two real lifts — do NOT merge.

This ONLY tidies names, tags muscle groups, and folds duplicate ROWS of the same lift — it NEVER changes
the user's logged numbers (weights, reps, dates). Plain words, no scores.

${renderJsonContract(
    `{"groups": [{"members": ["<verbatim name>", ...], "canonical": "<clean Title-Case name>", "group": "<one group above or null>", "mode": "reps|timed"}],
 "merges": [{"from": "<verbatim name>", "into": "<verbatim name>", "why": "<short reason>", "confidence": "high|medium|low"}]}`,
    { note: "Include both keys; use [] when empty." }
  )}

EXERCISE NAMES (${items.length}):
${list}`;
}
