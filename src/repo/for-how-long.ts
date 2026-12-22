// ============================================================================
// for-how-long.ts — the stretch of time a short answer names ("yeah, for the next two weeks",
// "yes but only until Friday"), and the day it ends. Pure. A stretch whose end the words do not
// give ("for now", "until next Friday") comes back with no day, so it can be asked for.
// ============================================================================
import { addDaysISO, mondayOf } from "../lib/dates.js";

export interface HowLong {
  /** The words that say it. */
  phrase: string;
  /** What was said without them. */
  rest: string;
  /** The last day of it; null when the words do not place it. */
  until: string | null;
  /** Only the day itself. */
  one_day: boolean;
}

const COUNT: Readonly<Record<string, number>> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  ten: 10,
  "a couple of": 2,
  "a couple": 2,
  "couple of": 2,
};
const N = String.raw`(?:\d{1,2}|a couple of|a couple|couple of|a few|few|some|an?|one|two|three|four|five|six|seven|eight|ten)`;
const STRETCH = [
  String.raw`\bfor (?:about |around )?(?:the )?(?:next )?(?:${N} )?(?:days?|weeks?|months?|while)\b`,
  String.raw`\bfor (?:now|the moment|the time being|today|tonight)\b|\bat the moment\b|\btemporar\w+`,
  String.raw`\b(?:this|next) (?:week(?:end)?|month)\b`,
  String.raw`\b(?:until|till|til)\b[^,.;!?\n]*`,
  String.raw`\b(?:while|when) (?:i'm|im|i am|we're)\b[^,.;!?\n]*|\b(?:on|during) (?:this|my|the) (?:trip|holidays?|vacation)\b`,
].join("|");
const SAID = new RegExp(
  String.raw`(?:\bbut\s+)?(?:\b(?:only|just|at least)\s+)*(?:${STRETCH})|(?:\bbut\s+)?\b(?:(?:only|just) (?:today|tonight)|(?:today|tonight) only)\b`,
  "i"
);
/** "We've had them for two months" and "can you plan this week around it?" say nothing about when it ends. */
const NOT_ITS_END =
  /\b(?:been|had|i've|we've|since|ago)\b|\b(?:can|could|would|will) (?:you|we|i)\b|\b(?:what|how|which|plan|build|make|let's)\b/;

const WEEKDAY = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTH = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const monthEnd = (iso: string): string =>
  new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).toISOString().slice(0, 10);

/** The first such date after today, or null when there is no such day. */
function dateOf(month: number, day: number, today: string): string | null {
  const year = Number(today.slice(0, 4));
  for (const y of [year, year + 1]) {
    const date = new Date(Date.UTC(y, month, day));
    if (date.getUTCMonth() !== month) return null;
    const iso = date.toISOString().slice(0, 10);
    if (iso > today) return iso;
  }
  return null;
}

function endOf(phrase: string, today: string): string | null {
  const sunday = addDaysISO(mondayOf(today), 6)!;
  const span = new RegExp(
    String.raw`\bfor (?:about |around )?(?:the )?(?:next )?(?:(${N}) )?(day|week|month)(s?)\b`
  ).exec(phrase);
  if (span) {
    const count = span[1] ? Number(span[1]) || COUNT[span[1]] : span[3] ? 0 : 1;
    const days = { day: 1, week: 7, month: 30 }[span[2] as "day" | "week" | "month"];
    return count ? addDaysISO(today, count * days - 1) : null;
  }
  const till = /\b(?:until|till|til) (?:the )?(.*)$/.exec(phrase)?.[1];
  if (till == null) {
    if (/\bthis week(?:end)?\b/.test(phrase)) return sunday;
    if (/\bthis month\b/.test(phrase)) return monthEnd(today);
    return /\bnext week\b/.test(phrase) ? addDaysISO(sunday, 7) : null;
  }
  if (/^end of (?:the |this )?week\b/.test(till)) return sunday;
  if (/^end of (?:the |this )?month\b/.test(till)) return monthEnd(today);
  if (/^tomorrow\b/.test(till)) return addDaysISO(today, 1);
  const dow = WEEKDAY.findIndex((name) => new RegExp(String.raw`^(?:this )?${name}\b`).test(till));
  if (dow >= 0) {
    const now = new Date(`${today}T00:00:00Z`).getUTCDay();
    return addDaysISO(today, (dow - now + 7) % 7 || 7);
  }
  const named =
    /^(?:(\d{1,2})(?:st|nd|rd|th)? (?:of )?([a-z]{3,9})|([a-z]{3,9}) (?:the )?(\d{1,2})(?:st|nd|rd|th)?)\b/.exec(till);
  const month = named ? MONTH.indexOf((named[2] ?? named[3]).slice(0, 3)) : -1;
  return named && month >= 0 ? dateOf(month, Number(named[1] ?? named[4]), today) : null;
}

/** The stretch an answer names, if it names one. */
export function howLongSaid(text: string, today: string): HowLong | null {
  const said = text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .trim();
  for (const part of said.split(/[.!?;,\n]+/)) {
    const m = SAID.exec(part);
    if (!m || NOT_ITS_END.test(part)) continue;
    const one_day = /\b(?:today|tonight)\b/.test(m[0]) && !/\b(?:until|till|til)\b/.test(m[0]);
    return {
      phrase: m[0],
      rest: said.replace(m[0], " ").trim(),
      until: one_day ? today : endOf(m[0], today),
      one_day,
    };
  }
  return null;
}
