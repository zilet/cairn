/**
 * The days a sentence names ("Tuesday", "Jan 20", "the 22nd"), as tests on a date. A weekday
 * or a bare number fits more than one date, so a caller asks whether a date it knows is meant.
 */
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAY = String.raw`(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)days?\b|(?:mon|tues?|wed|thu(?:rs)?|fri|sat|sun)\b)`;
const MONTH = String.raw`(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\.?`;
export const DAY_SAID = String.raw`(?:\b${WEEKDAY}|\b${MONTH}\s+\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}|\bthe\s+\d{1,2}(?:st|nd|rd|th)\b)`;

export type DayTest = (date: string) => boolean;

function dayTest(word: string): DayTest {
  const text = word.toLowerCase();
  const month = MONTHS.findIndex((m) => new RegExp(String.raw`\b${m}`).test(text));
  const number = Number(/\d{1,2}/.exec(text)?.[0] ?? 0);
  if (number) return (date) => Number(date.slice(8)) === number && (month < 0 || Number(date.slice(5, 7)) === month + 1);
  const dow = WEEKDAYS.indexOf(text.slice(0, 3));
  return (date) => new Date(`${date}T00:00:00Z`).getUTCDay() === dow;
}

export interface DaysSaid {
  tests: DayTest[];
  /** "Tuesday to Thursday": the first and the last, not two days. */
  range: boolean;
}

export function daysSaid(text: string): DaysSaid {
  const found = [...text.matchAll(new RegExp(DAY_SAID, "gi"))];
  const tests = found.map((m) => dayTest(m[0]));
  if (!found.length) return { tests, range: false };
  const after = text.slice((found[0].index ?? 0) + found[0][0].length);
  // "Jan 20 – 22": the second end borrows the month.
  const short = /^\s*(?:to|through|thru|until|till|[-–—])\s*(\d{1,2})\b/i.exec(after);
  if (short && found.length === 1) tests.push((date) => Number(date.slice(8)) === Number(short[1]));
  return { tests, range: tests.length === 2 && /^\s*(?:to|through|thru|until|till|[-–—])/i.test(after) };
}
