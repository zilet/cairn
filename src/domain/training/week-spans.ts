// What is dated over a week, for Horizon: a trip, an event or a planned activity as a band over its
// days (contract: WeekReadSpan), and the trips still to come as marks for the road and the
// Season. Which rows count and when a trip ends is travel-days.ts; this only clips and words
// them. A label on the calendar: nothing here moves a run or a lift.
import type { WeekReadJourneyMark, WeekReadSpan } from "../../contracts/week-read.js";
import { daysBetweenISO } from "../../lib/dates.js";
import { awayWords, dateRangeWords, dateWords } from "../../repo/display-words.js";
import { plannedActivities } from "../../repo/planned-activity.js";
import { datedSpansIn, tripsAhead, type DatedSpan } from "../../repo/travel-days.js";

function when(span: Pick<DatedSpan, "start" | "end">, today: string): string {
  return span.end > span.start ? dateRangeWords(span.start, span.end, today) : dateWords(span.start, today);
}

/**
 * What they plan to do over [from, to] as bands. A certain single day whose own column already
 * names it (`named`) needs none; one that shares its day, or may be called off, does.
 */
function activitySpans(from: string, to: string, today: string, named: ReadonlySet<string>): WeekReadSpan[] {
  return plannedActivities(from, to, today)
    .filter((plan) => plan.status !== "quiet" && !(plan.firm && plan.start_date === plan.end_date && named.has(plan.start_date)))
    .map((plan) => ({
      ...clipped({ start: plan.start_date, end: plan.end_date }, from, to, today),
      kind: "activity",
      label: plan.label,
      activity: { id: plan.id, firm: plan.firm },
    }));
}

function clipped(span: Pick<DatedSpan, "start" | "end">, from: string, to: string, today: string) {
  return {
    start_date: span.start < from ? from : span.start,
    end_date: span.end > to ? to : span.end,
    date_words: when(span, today),
    from_before: span.start < from,
    continues: span.end > to,
  };
}

/** The bands over [from, to], each clipped to it. */
export function weekSpans(from: string, to: string, today: string, named: ReadonlySet<string> = new Set()): WeekReadSpan[] {
  const dated = datedSpansIn(from, to).map((span) => ({
    ...clipped(span, from, to, today),
    kind: span.kind,
    label: span.title,
  }));
  return [...dated, ...activitySpans(from, to, today, named)];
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
