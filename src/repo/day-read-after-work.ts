// The quiet read's words on a day that already holds real work and still has its lift open
// (`liftDayStillOpen` in day-read.ts): a 14 km run rated 9, then a run-down tap. The ordinary
// sets speak of the whole day ("so today's work stays light"), which is untrue once the hard
// part is done. So the read says what it saw, then speaks only of what is LEFT of the day.
//
// Each set names the CAUSE and nothing about how the day should go; what follows it is
// AFTER_WORK_REST (easy or rest), or the offer of the open lift where the read makes one.
import { pickDayVariant } from "./brain/day-read-rules.js";

export const AFTER_WORK_CAUSE = {
  short_nights: {
    concept: /\bnights?\b/i,
    variants: [
      "Last night was short on top of the night before.",
      "Short nights back to back sit behind today.",
      "Your sleep has come up short two or more nights running.",
    ],
  },
  short_night_on_trend: {
    concept: /\b(?:lately|while|stretch)\b/i,
    variants: [
      "Last night came up short on top of a stretch of short sleep.",
      "Another short night, and your sleep has been running short lately.",
      "Sleep was short last night and has been on the short side for a while.",
    ],
  },
  short_night: {
    concept: /\bnight\b/i,
    variants: [
      "Your most recent night came up short.",
      "The last night on record was a short one.",
      "You've got one short night behind you.",
    ],
  },
  short_sleep: {
    concept: /\b(?:sleep|nights)\b/i,
    variants: [
      "Your sleep has been coming up short lately.",
      "Short nights have been stacking up.",
      "Sleep has been running short for a while now.",
    ],
  },
  low_readiness: {
    concept: /\b(?:readiness|reading|watch)\b/i,
    variants: [
      "Your latest readiness reading came in low.",
      "The last thing your watch sent read low.",
      "Your most recent reading is on the quiet side.",
    ],
  },
  bottom_readiness: {
    concept: /\b(?:readiness|reading)\b/i,
    variants: [
      "Your readiness reading this morning is about as low as that number goes.",
      "This morning's reading is at the very bottom of its range.",
      "Readiness is scraping the floor this morning.",
    ],
  },
  low_mornings: {
    concept: /\b(?:another|again|back to back)\b/i,
    variants: [
      "This morning read low again, on top of yesterday.",
      "Another low reading came in on top of yesterday's.",
      "You've had low mornings back to back.",
    ],
  },
  hrv_below: {
    concept: /\bvariability\b/i,
    variants: [
      "Your heart-rate variability has run below your own norm this past week.",
      "Over the last week your variability has dipped under where it usually sits for you.",
      "Heart-rate variability has sat under your own norm this week.",
    ],
  },
  hrv_excursion: {
    concept: /\bvariability\b/i,
    variants: [
      "Your latest heart-rate variability reading came in a long way under where it normally sits for you.",
      "The most recent variability reading is unusually low for you.",
      "Your last heart-rate variability reading stands out as low against your own usual.",
    ],
  },
  hrv_with_shortfall: {
    concept: /\bHRV\b[\s\S]*\bshort\b/i,
    variants: [
      "Your HRV has sat below your usual range for days, and recent sessions came in short of the plan.",
      "HRV has run under your own range for a stretch while sessions fell short.",
      "You've had several days of HRV below your range, alongside sessions that came up short.",
    ],
  },
  resting_hr_up: {
    concept: /\bheart rate\b/i,
    variants: [
      "Your resting heart rate has run above your own norm this past week.",
      "Resting heart rate is up on your usual over the last week.",
      "Your resting heart rate has sat higher this week than it normally does for you.",
    ],
  },
  resting_hr_excursion: {
    concept: /\bheart rate\b/i,
    variants: [
      "Your latest resting heart rate reading came in a long way above where it normally sits for you.",
      "The most recent resting heart rate reading is unusually high for you.",
      "Your last resting heart rate reading stands out as high against your own usual.",
    ],
  },
  resting_hr_after_work: {
    concept: /\bresting heart rate\b/i,
    variants: [
      "Resting heart rate was up this morning after the recent hard work.",
      "Your resting heart rate came into today still carrying the recent hard day.",
      "After the recent hard day your resting heart rate sits above your usual range.",
    ],
  },
  resting_hr_one_reading: {
    concept: /\bresting heart rate\b/i,
    variants: [
      "Your resting heart rate read above your usual this morning, on one reading that can't say much yet.",
      "Resting heart rate came in high this morning, though a single reading isn't enough to go on.",
      "This morning's resting heart rate sits above usual, on one reading alone.",
    ],
  },
  resting_hr_thin_readings: {
    concept: /\bresting heart rate\b/i,
    variants: [
      "Your resting heart rate has read above your usual more than one morning running, on readings too thin to lean on.",
      "Resting heart rate came in high again this morning, though the readings can't say much yet.",
      "This morning's resting heart rate sits above usual again, on readings this thin.",
    ],
  },
  resting_hr_unexplained: {
    concept: /\bresting heart rate\b/i,
    variants: [
      "Your resting heart rate came into today above your usual range with nothing hard to explain it, which can be the start of something.",
      "Resting heart rate was up past your own range this morning without a hard day behind it.",
      "This morning's resting heart rate sat above its usual range with no big day before it to account for it.",
    ],
  },
  resting_hr_repeat: {
    concept: /\bresting heart rate\b/i,
    variants: [
      "Your resting heart rate is above its usual range again.",
      "This is another morning in a row with resting heart rate past your own range.",
      "Resting heart rate has stayed above your usual range two mornings running, which can be the start of something.",
    ],
  },
  resting_hr_reported: {
    concept: /\bresting heart rate\b/i,
    variants: [
      "Your resting heart rate is above your usual range, and what you reported today points the same way.",
      "Resting heart rate is up past your own range alongside what you told us this morning.",
      "What you reported today and a resting heart rate above its usual range say the same thing.",
    ],
  },
  dose_overrun: {
    concept: /\byesterday\b/i,
    variants: [
      "Yesterday ran well past what this lighter week asks for.",
      "This week is meant to be reduced, and yesterday wasn't.",
      "Yesterday went a long way over its reduced dose.",
    ],
  },
  stacked_days: {
    concept: /\b(?:trained|training|loading|stacked)\b/i,
    variants: [
      "You've trained hard several days running.",
      "That's a real run of training days.",
      "You've stacked several loading days back to back.",
    ],
  },
  stacked_days_carried: {
    concept: /\b(?:hard days|stacked|loading)\b[\s\S]*\b(?:you're|nothing)\b/i,
    variants: [
      "That's a run of hard days, and you're still carrying them well; tell me if that changes.",
      "You've stacked several training days, and nothing is pulling the other way; say so if it starts to feel off.",
      "Several loading days in a row, and you're still absorbing them; let me know if that shifts.",
    ],
  },
  deload_due: {
    concept: /\b(?:load|work)\b/i,
    variants: [
      "You've built up enough load that a lighter stretch is due.",
      "The load you've built says it's time to let it absorb.",
      "You've accumulated enough work for a lighter stretch to be the next right move.",
    ],
  },
  mileage_jump: {
    concept: /\b(?:running|run|mileage)\b/i,
    variants: [
      "Your running has ramped up this week.",
      "This week's mileage jumped.",
      "You've run more than usual this week.",
    ],
  },
  run_down: {
    concept: /\b(?:run-down|low)\b/i,
    variants: [
      "You're feeling run-down today, by your own account.",
      "You said you're low today, and that counts.",
      "You checked in run-down today.",
    ],
  },
  poor_sleep_feel: {
    concept: /\b(?:rested|recovered|slept)\b/i,
    variants: [
      "You don't feel rested, by your own read.",
      "By your own read you slept poorly.",
      "You woke up not quite recovered.",
    ],
  },
  illness: {
    concept: /\brecover(?:y|ing)?\b/i,
    variants: [
      "Recovery comes first while {} is going on.",
      "With {} in the picture, recovery leads.",
      "{} is going on, so recovery comes first.",
    ],
  },
  busy_stretch: {
    concept: /\b(?:recovery|sleep)\b/i,
    variants: [
      "What's on right now is likely to eat into your recovery.",
      "A busy or stressful stretch tends to cost you sleep.",
      "There's enough going on right now to squeeze your recovery.",
    ],
  },
  fuel_strain: {
    concept: /\b(?:strain|strained|fuel|fueling)\b/i,
    variants: [
      "Fuel, performance and recovery all still read strained.",
      "The strain hasn't lifted since the fuel change settled.",
      "Your fueling correction has settled and the strain is still there.",
    ],
  },
  fuel_first: {
    concept: /\b(?:fuel|eating)\b/i,
    variants: [
      "Your fuel needs looking after before anything else today.",
      "Fuel is the thing to protect right now, ahead of adding work.",
      "Eating enough is what matters most right now.",
    ],
  },
  protect_recovery: {
    concept: /\b(?:protect|protecting|recovery)\b/i,
    variants: [
      "What's showing up today leans toward protecting your recovery.",
      "The signals today ask for recovery more than effort.",
      "Your recovery is the thing to protect right now.",
    ],
  },
  trained_through: {
    concept: /\b(?:trained|training)\b[\s\S]*\b(?:well|held up|fine)\b/i,
    variants: [
      "You've trained through the last few reads like this one and it's gone well.",
      "The last handful of times this came up you trained, and it held up.",
      "You've been training through days like this and coming out fine.",
    ],
  },
} as const satisfies Record<string, { concept: RegExp; variants: readonly [string, string, ...string[]] }>;

export type AfterWorkCause = keyof typeof AFTER_WORK_CAUSE;

// What is left of the day, after the cause. Templated on the activity's plain noun.
export const AFTER_WORK_REST: Readonly<Record<"easy" | "rest", ReadonlyArray<(activity: string) => string>>> = {
  easy: [
    (activity) => `Keep what's left of the day easy, with the ${activity} already in.`,
    (activity) => `Easy from here is plenty; you've got the ${activity} in already.`,
    (activity) => `The rest of today is for taking it easy, now the ${activity} is done.`,
  ],
  rest: [
    (activity) => `Let what's left of the day be rest, with the ${activity} already in.`,
    (activity) => `Rest from here; the ${activity} is plenty for one day.`,
    (activity) => `The rest of today is for resting, now the ${activity} is done.`,
  ],
};

// The held ladder's closing line (OUTCOME_FEEDBACK_HELD_WHY says the day "stays the gentler
// one"). True of a check-in and of a symptom report alike.
export const AFTER_WORK_HELD: readonly string[] = [
  "What you said about today is the newest word on record, so it leads what's left of the day.",
  "You told the app how today feels, and that counts for more than the last couple of weeks.",
  "Your own word about today is the most current thing here, and it settles the rest of the day.",
];

export const AFTER_WORK_HEADLINE: Readonly<Record<"easy" | "rest", readonly string[]>> = {
  easy: ["Easy from here.", "Keep the rest of today easy.", "Take it easy from here."],
  rest: ["Rest from here.", "The rest of today is for resting.", "Time to rest now."],
};

/**
 * Has today's endurance work already loaded the body while the lift is still open? A finished
 * day reads `done`, so this is the one quiet read that follows real work.
 */
export function quietAfterWork(signals: Record<string, any> | null | undefined): boolean {
  const load = String(signals?.today_load ?? "");
  return !!signals?.lift_day_open_after && (load === "moderate" || load === "hard");
}

/** The cause's sentence for the day, and its other phrasings for the reason beneath it. */
export function afterWorkCause(
  cause: AfterWorkCause,
  date: string,
  subject?: string | null
): { why: string; reasons: [string, ...string[]] } {
  const said = String(subject ?? "").trim() || "something";
  const variants = AFTER_WORK_CAUSE[cause].variants.map((text) => {
    const line = text.replace(/\{\}/g, said);
    return line.charAt(0).toUpperCase() + line.slice(1);
  });
  const why = pickDayVariant(variants, date, `after_work:${cause}`);
  return { why, reasons: variants.filter((text) => text !== why) as [string, ...string[]] };
}
