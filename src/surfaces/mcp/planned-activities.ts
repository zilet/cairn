import { z } from "zod";
import { cancelPlannedActivity, changePlannedActivity, planActivity, readPlannedActivity } from "../../domain/training/planned-activity.js";
import { addDaysISO, isoDate } from "../../lib/dates.js";
import { PLANNED_AHEAD_DAYS, plannedActivities } from "../../repo/planned-activity.js";
import { localDateISO } from "../../repo/shared.js";
import { asText, type McpToolRegistrar } from "./shared.js";

const day = z.string().describe("YYYY-MM-DD");
const fields = {
  title: z.string().nullable().optional().describe("their name for it, when they gave one"),
  end_date: day.nullable().optional().describe("last ACTIVE day; omit for a single day"),
  count_min: z.number().int().nullable().optional().describe("fewest active days (span) or outings (loose)"),
  count_max: z.number().int().nullable().optional(),
  prefer: z.enum(["weekend", "weekdays"]).nullable().optional().describe("loose only"),
  effort: z.enum(["easy", "usual", "hard"]).nullable().optional(),
  minutes: z.number().int().nullable().optional().describe("rough length of one outing"),
  region: z.enum(["legs", "pull", "whole"]).nullable().optional().describe("only for a sport Cairn would not know"),
  maybe: z.boolean().optional().describe("true while it may be called off; false once it is on"),
  maybe_reason: z.string().nullable().optional().describe("their word: snow, weather"),
  away: z.boolean().optional().describe("they stay away from home for it"),
  stay: z
    .object({
      from: day.optional(),
      to: day.optional(),
      arrives: z.string().optional().describe("only as said: morning, noon, afternoon, evening or HH:MM"),
      leaves: z.string().optional().describe("the same; leaving by noon makes that day a day at home"),
      place: z.string().nullable().optional(),
      equipment: z.string().nullable().optional().describe("what they have to train with there, in their words"),
    })
    .optional()
    .describe("the days away: arriving to leaving. The active days are the ones between unless start_date/end_date say otherwise"),
};
const which = {
  id: z.number().int().optional().describe("from list_planned_activities"),
  match: z.string().optional().describe("the sport, when there is no id"),
};

export function registerPlannedActivityTools(server: McpToolRegistrar) {
  server.tool(
    "list_planned_activities",
    "What they plan to do besides the plan (a ski week, a long ride, a hike or two) on any day of from..to, soonest first, each with its derived status and whether it is firm or may still be called off. Defaults to the next eight weeks. Never what happened: that is list_activities.",
    { from: day.optional(), to: day.optional() },
    async ({ from, to }) => {
      const start = isoDate(from) ?? localDateISO();
      return asText(plannedActivities(start, isoDate(to) ?? addDaysISO(start, PLANNED_AHEAD_DAYS)!));
    }
  );

  server.tool(
    "get_planned_activity",
    "One planned activity with what it does to the week around it: before, during, after, and if it is called off. A null line means nothing is done there.",
    { id: z.number().int().describe("from list_planned_activities") },
    async ({ id }) => asText(readPlannedActivity(id) ?? { ok: false, error: "There is no such planned activity." })
  );

  server.tool(
    "plan_activity",
    "Put down something they plan to do on a date or over a stretch of days. shape: day, span, or loose (a window with no fixed day). A stay that may be called off is stored as a maybe: it changes nothing they live by until it is on. Reversible.",
    {
      shape: z.enum(["day", "span", "loose"]).optional(),
      sport: z.string().describe("their word: skiing, a long ride, canyoning"),
      start_date: day.optional().describe("first ACTIVE day; omit when only a stay was given"),
      ...fields,
      words: z.string().optional().describe("their sentence, verbatim"),
    },
    async ({ words, ...input }) => asText(planActivity(input, { source: "mcp", words }))
  );

  server.tool(
    "change_planned_activity",
    "Change one planned activity: its dates (a new start alone keeps its length), how many days, how hard, where they stay, or maybe:false once it is on. Only the fields given change. Reversible.",
    { ...which, start_date: day.optional(), ...fields, words: z.string().optional() },
    async ({ id, match, words, ...input }) => asText(changePlannedActivity({ id, sport: match }, input, { source: "mcp", words }))
  );

  server.tool(
    "cancel_planned_activity",
    "Call one off: every day still ahead reads as if it had never been planned, and the trip that went with it ends. Pass date to call off one day of a longer stretch. Reversible; nothing is deleted.",
    { ...which, date: day.optional(), words: z.string().optional() },
    async ({ id, match, date, words }) => asText(cancelPlannedActivity({ id, sport: match }, date, { source: "mcp", words }))
  );
}
