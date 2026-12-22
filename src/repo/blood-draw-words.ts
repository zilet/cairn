// READING "I HAD BLOOD DRAWN TODAY", deterministically: no agent, and bounded on purpose
// (the same bargain as lifting-words.ts).
//
// One question about the athlete's own text: did THEIR blood get drawn, and on which day?
//
//   - "I had blood drawn today", "Got my labs done yesterday", "They took 6 vials this
//     morning", "Blood draw done" → the day.
//   - A plan, an appointment, a question, a negation, a results talk ("got my labs back"),
//     a blood donation or someone else's draw → null.
//   - "Last week", "the other day", "a few days ago" → the stretch it falls in, marked
//     approximate. Too far back or too vague ("last year", "a while ago") → null.
import { addDaysISO, daysBetweenISO, isoDate, mondayOf } from "../lib/dates.js";

/** A stated draw older than this no longer has results on the way. */
export const BLOOD_DRAW_AWAIT_DAYS = 21;

const ADJ = String.raw`(?:(?:my|some|a|the|another|fasting|fasted|routine|annual|yearly|full|quarterly|usual|follow-?up)\s+)*`;
// Results talk ("got my blood work back") is not a draw.
const NOT_RESULTS = String.raw`\b(?!\s*(?:results?|back|report|numbers|values|came|come|look\w*|show\w*|say|says|said)\b)`;
const DONE = String.raw`(?:drawn|done|taken|collected)`;
// Said with its verb ("blood drawn", "labs done"), or a word that is itself the visit.
const DRAW = String.raw`(?:(?:blood(?:\s*(?:work|tests?|panel|samples?))?|bloods|labs?|lab\s*work)\s+${DONE}|blood\s*draw(?:\s+done)?)${NOT_RESULTS}`;
// "I had blood work", "did my labs": bare, so never after "got" ("got my labs" is the results).
const BARE = String.raw`(?:blood\s*(?:work|tests?|panel)|bloods|labs|lab\s*work)${NOT_RESULTS}`;
const LEAD = String.raw`(?:just|already|finally|also|actually|now)\s+`;
const STATED = [
  // "I had my blood drawn", "Got labs done", "I went for a blood draw"
  new RegExp(
    String.raw`(?:^|\bi(?:'ve|\s+have)?\s+)(?:${LEAD})*(?:had|got|gotten|did|done|completed|finished|went\s+(?:in\s+)?for|went\s+to\s+get|came\s+(?:back\s+)?from)\s+${ADJ}${DRAW}`,
    "i"
  ),
  new RegExp(
    String.raw`(?:^|\bi(?:'ve|\s+have)?\s+)(?:${LEAD})*(?:had|did|done|completed|finished|went\s+(?:in\s+)?for|came\s+(?:back\s+)?from)\s+${ADJ}${BARE}`,
    "i"
  ),
  // "My blood was drawn", "Blood drawn this morning", "Labs done today", "Blood draw is done"
  new RegExp(
    String.raw`^(?:${LEAD})*${ADJ}(?:blood\s*(?:work|draw|tests?)?|bloods|labs?|lab\s*work)\s+(?:(?:was|were|is|are|got|has\s+been|have\s+been)\s+)?(?:${LEAD})*(?:drawn|taken|done|collected|finished)\b`,
    "i"
  ),
  // "The nurse took my blood", "They drew 6 vials"
  /\b(?:they|the\s+(?:nurse|lab|clinic|phlebotomist|doctor|tech(?:nician)?)|a\s+nurse|quest|labcorp)\s+(?:just\s+)?(?:took|drew|collected)\s+(?:my\s+|some\s+|the\s+)?(?:blood|(?:a\s+few|\w+)\s+(?:vials|tubes)(?:\s+of\s+(?:my\s+)?blood)?)\b/i,
];
const NOT_A_DRAW =
  /\b(?:not|never|no|without|cancel\w*|reschedul\w*|postpon\w*|missed|skipped|almost|nearly|scheduled|booked|supposed|going\s+to|gonna|will|should|would|could|might|need|have\s+to|has\s+to|want|plan(?:ning|s|ned)?|if|whenever|when|last\s+time|used\s+to|always|every|usually|tomorrow|tonight|next|donat\w*|plasma|dream\w*|wish)\b|n['’]t\b|['’]ll\b/i;
const SOMEONE_ELSE =
  /\b(?:he|she|his|her|hers|their|we|our|you|your|(?:my|the)\s+(?:wife|husband|partner|spouse|son|daughter|kids?|child|children|baby|mom|mum|mother|dad|father|parents?|brother|sister|friend|girlfriend|boyfriend|roommate|dog|cat|client|patient))(?:['’]s)?\b/i;
const CLAUSE_SPLIT = /[.!;\n—–]+|,\s*|\s-\s|\s+(?:and|but|so|then|because|before|after|(?<!\ba\s)while|since)\s+/i;
const VAGUE_PAST =
  /\b(?:last|ago|a\s+while|back\s+in|earlier\s+this\s+(?:week|month|year)|this\s+(?:week|month|year)|recently|the\s+other\s+day|before|once|in\s+(?:19|20)\d{2}|weeks?|months?|years?)\b/i;

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NUMBER_WORDS: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, couple: 2 };

/** The day a draw fell on, or the stretch it fell somewhere in. */
export interface StatedDraw {
  from: string;
  to: string;
  approximate: boolean;
}

// A stretch the words name without a day, else null.
function stretchNamed(text: string, today: string): StatedDraw | null {
  const back = (from: number, to: number): StatedDraw => ({
    from: addDaysISO(today, -from) ?? today,
    to: addDaysISO(today, -to) ?? today,
    approximate: true,
  });
  const monday = mondayOf(today);
  const monthStart = `${today.slice(0, 7)}-01`;
  if (/\blast\s+week\b/i.test(text))
    return { from: addDaysISO(monday, -7) ?? today, to: addDaysISO(monday, -1) ?? today, approximate: true };
  if (/\b(?:earlier\s+)?this\s+week\b/i.test(text)) return { from: monday, to: today, approximate: true };
  if (/\b(?:earlier\s+)?this\s+month\b/i.test(text)) return { from: monthStart, to: today, approximate: true };
  if (/\blast\s+month\b/i.test(text)) {
    const to = addDaysISO(monthStart, -1) ?? today;
    return { from: `${to.slice(0, 7)}-01`, to, approximate: true };
  }
  if (/\b(?:a\s+few|several|some)\s+days\s+ago\b/i.test(text)) return back(6, 2);
  if (/\b(?:the\s+other\s+day|recently)\b/i.test(text)) return back(7, 1);
  const weeks = /\b(\d|an?|one|a\s+couple(?:\s+of)?|two|three)\s+weeks?\s+ago\b/i.exec(text);
  if (weeks) {
    const n = NUMBER_WORDS[weeks[1].toLowerCase().replace(/^a\s+couple.*$/, "couple").replace(/^an$/, "a")] ?? Number(weeks[1]);
    return back(n * 7 + 3, Math.max(1, n * 7 - 3));
  }
  return null;
}

// The day the words name, else today for a bare "just had blood drawn"; null when vague.
function dayNamed(text: string, today: string): string | null {
  if (/\byesterday\b|\blast\s+night\b/i.test(text)) return addDaysISO(today, -1);
  if (/\b(?:today|this\s+(?:morning|afternoon|evening)|just\s+now|(?:minutes?|hours?|hrs?|mins?)\s+ago|earlier\s+today)\b/i.test(text)) return today;
  const ago = /\b(\d{1,2}|a\s+couple(?:\s+of)?|one|two|three|four|five|six|seven|a)\s+days?\s+ago\b/i.exec(text);
  if (ago) {
    const word = ago[1].toLowerCase().replace(/^a\s+couple.*$/, "couple");
    const n = NUMBER_WORDS[word] ?? Number(word);
    return Number.isFinite(n) ? addDaysISO(today, -n) : null;
  }
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(text);
  if (iso) return isoDate(iso[1]);
  const month =
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i.exec(text) ??
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.exec(text);
  if (month) {
    const named = /^\d/.test(month[1]) ? month[2] : month[1];
    const day = /^\d/.test(month[1]) ? month[1] : month[2];
    const mm = String(MONTHS.indexOf(named.toLowerCase().slice(0, 3)) + 1).padStart(2, "0");
    const year = Number(today.slice(0, 4));
    const here = isoDate(`${year}-${mm}-${day.padStart(2, "0")}`);
    return here && here <= today ? here : isoDate(`${year - 1}-${mm}-${day.padStart(2, "0")}`);
  }
  const weekday = /\b(last\s+)?(sun|mon|tues|wednes|thurs|fri|satur)day\b/i.exec(text);
  if (weekday) {
    const dow = WEEKDAYS.indexOf(`${weekday[2].toLowerCase()}day`);
    const back = (new Date(`${today}T00:00:00Z`).getUTCDay() - dow + 7) % 7;
    return addDaysISO(today, -(back === 0 && weekday[1] ? 7 : back));
  }
  return VAGUE_PAST.test(text) ? null : today;
}

/** When the athlete says their own blood was drawn, or null. PURE. */
export function statedBloodDraw(message: unknown, today: string): StatedDraw | null {
  const text = String(message ?? "").replace(/[‘’]/g, "'").slice(0, 2_000);
  if (!/\b(?:blood\w*|labs?|vials|tubes)\b/i.test(text)) return null;
  for (const sentence of text.split(/(?<=[.!?\n])\s+/)) {
    if (/\?\s*$/.test(sentence)) continue;
    const clauses = sentence.split(CLAUSE_SPLIT).map((part) => part.trim()).filter(Boolean);
    for (const [i, clause] of clauses.entries()) {
      const bare = clause.replace(/^(?:(?:hey|hi|ok(?:ay)?|btw|fyi|also|so|and|oh|yes|yep|by\s+the\s+way|this\s+morning|today|yesterday)\b[\s:]*)+/i, "");
      if (!STATED.some((re) => re.test(bare))) continue;
      if (NOT_A_DRAW.test(clause) || SOMEONE_ELSE.test(clause)) continue;
      // The day usually sits in the clause; "Yesterday, I had blood drawn" puts it just before.
      const near = dayNamed(clause, today) === today && i > 0 && clauses[i - 1].split(/\s+/).length <= 4 ? `${clauses[i - 1]} ${clause}` : clause;
      const day = dayNamed(near, today);
      const draw = day ? { from: day, to: day, approximate: false } : stretchNamed(near, today);
      const age = draw ? daysBetweenISO(today, draw.to) : null;
      if (draw && age != null && age >= 0 && age <= BLOOD_DRAW_AWAIT_DAYS) return draw;
    }
  }
  return null;
}
