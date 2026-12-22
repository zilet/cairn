// What is dated over a week, for Horizon: a trip or an event of theirs as a band over its
// days (contract: WeekReadSpan), and the trips still to come as marks for the road and the
// Season. Which rows count and when a trip ends is travel-days.ts; this only clips and words
// them. A label on the calendar: nothing here moves a run or a lift.
import type { WeekReadJourneyMark, WeekReadSpan } from "../../contracts/week-read.js";
import { daysBetweenISO } from "../../lib/dates.js";
import { awayWords, dateRangeWords, dateWords } from "../../repo/display-words.js";
import { datedSpansIn, tripsAhead, type DatedSpan } from "../../repo/travel-days.js";

function when(span: DatedSpan, today: string): string {
  return span.end > span.start ? dateRangeWords(span.start, span.end, today) : dateWords(span.start, today);
}

/** The bands over [from, to], each clipped to it. */
export function weekSpans(from: string, to: string, today: string): WeekReadSpan[] {
  return datedSpansIn(from, to).map((span) => ({
    kind: span.kind,
    label: span.title,
    start_date: span.start < from ? from : span.start,
    end_date: span.end > to ? to : span.end,
    date_words: when(span, today),
    from_before: span.start < from,
    continues: span.end > to,
  }));
}

/** Trips that have not begun, as dated marks. */
export function tripMarks(today: string): WeekReadJourneyMark[] {
  return tripsAhead(today).map((span) => {
    const days = Math.max(0, daysBetweenISO(span.start, today) ?? 0);
    return {
      kind: "trip",
      label: span.title,
      date: span.start,
      end_date: span.end > span.start ? span.end : null,
      date_words: when(span, today),
      detail: null,
      href: null,
      short: "Trip",
      days_away: days,
      days_words: awayWords(days),
      summit: false,
    };
  });
}

/** The road's marks with the trips that begin before it ends, in calendar order. */
export function withTrips(marks: WeekReadJourneyMark[], trips: WeekReadJourneyMark[]): WeekReadJourneyMark[] {
  const roadEnd = marks.reduce((end, m) => ((m.end_date ?? m.date) > end ? (m.end_date ?? m.date) : end), "");
  const here = trips.filter((t) => t.date <= roadEnd);
  return here.length ? [...marks, ...here].sort((a, b) => a.date.localeCompare(b.date)) : marks;
}
