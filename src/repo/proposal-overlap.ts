// Do two training drafts ask the same thing of a lift, or disagree about it?
//
// A team that keeps reading the same person keeps having the same good idea, bundled with
// different neighbours and with another dose. So drafts are compared change by change, per
// lift, never draft against draft.
import { getSettings } from "./settings.js";
import { loadWords } from "./display-words.js";
import { liftKey } from "./person-plan-edits.js";
import { type PremiseItem, type PremiseValues, proposalPremise } from "./proposal-premise.js";

/** One change of a stored draft beside what the server read of its slot. */
export interface AskedChange {
  index: number;
  change: any;
  item: PremiseItem;
}

/** The changes of a draft that carries its own premise; null for any other draft. */
export function askedChanges(parsed: any): AskedChange[] | null {
  const items = proposalPremise(parsed)?.items;
  if (!items || !Array.isArray(parsed?.changes) || Array.isArray(parsed?.days)) return null;
  if (items.length !== parsed.changes.length) return null;
  return parsed.changes.map((change: any, index: number) => ({ index, change, item: items[index] }));
}

type Lever = "load" | "sets" | "reps" | "seconds";

// Which way each lever is pushed: +1 harder or longer, -1 the other way. Reps read as the
// middle of the range.
function levers({ before, asks }: PremiseItem): Map<Lever, number> {
  const out = new Map<Lever, number>();
  const was = (field: keyof PremiseValues) => before?.[field] ?? 0;
  const put = (lever: Lever, way: number) => way && out.set(lever, Math.sign(way));
  if (asks.target_weight !== undefined) put("load", (asks.target_weight ?? 0) - was("target_weight"));
  if (asks.sets != null) put("sets", asks.sets - was("sets"));
  if (asks.target_seconds != null) put("seconds", asks.target_seconds - was("target_seconds"));
  if (asks.rep_low != null || asks.rep_high != null)
    put(
      "reps",
      (asks.rep_low ?? was("rep_low")) + (asks.rep_high ?? was("rep_high")) - was("rep_low") - was("rep_high")
    );
  return out;
}

/** The same lift, the same kind of change, the same direction, whatever the dose or the day. */
export function sameAsk(a: AskedChange, b: AskedChange): boolean {
  if (a.item.op !== b.item.op || liftKey(a.item.exercise) !== liftKey(b.item.exercise)) return false;
  if (!a.item.before !== !b.item.before) return false;
  if (a.item.op !== "set" || !a.item.before) return true;
  const left = levers(a.item);
  const right = levers(b.item);
  // Neither asks for a number: the same note on the same lift.
  if (!left.size && !right.size) return true;
  const shared = [...left.keys()].filter((lever) => right.has(lever));
  return shared.length > 0 && shared.every((lever) => left.get(lever) === right.get(lever));
}

export const sameSlot = (a: AskedChange, b: AskedChange): boolean =>
  a.item.day_number === b.item.day_number &&
  (liftKey(a.item.exercise) === liftKey(b.item.exercise) || (!!a.item.to && liftKey(a.item.to) === liftKey(b.item.to)));

function lifts(parsed: any): Set<string> {
  const out = new Set<string>();
  for (const change of Array.isArray(parsed?.changes) ? parsed.changes : [])
    for (const name of [change?.exercise, change?.swap?.from, change?.swap?.to])
      if (liftKey(name)) out.add(liftKey(name));
  return out;
}

/** A newer draft speaks to the same lifts. A restructure speaks to every lift. */
export function trainingAsksOverlap(a: any, b: any): boolean {
  if (Array.isArray(a?.days) || Array.isArray(b?.days)) return true;
  const left = lifts(a);
  const right = lifts(b);
  // A payload that names nothing readable is never taken as "about something else".
  if (!left.size || !right.size) return true;
  return [...left].some((key) => right.has(key));
}

/**
 * Does the newer draft replace the older one whole? Two bundles of changes that both carry a
 * premise never do: they were settled change by change when the newer one was routed.
 */
export function replacesWhole(newer: any, older: any): boolean {
  if (newer?.proposal_truth?.folded_into) return false;
  if (askedChanges(newer) && askedChanges(older)) return false;
  return trainingAsksOverlap(newer, older);
}

// ---------- words for what is left ----------

const joined = (parts: string[]): string =>
  parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

/** One change as a plain clause, from the numbers and nothing else. */
export function askWords({ item, change }: AskedChange): string {
  if (item.op === "swap") return `swap ${item.exercise} for ${item.to || "another lift"}`;
  if (item.op === "remove") return `take ${item.exercise} out`;
  if (!item.before) return `add ${item.exercise}`;
  const { asks, before } = item;
  const parts: string[] = [];
  if (asks.target_weight !== undefined) parts.push(loadWords(asks.target_weight, getSettings().weight_units));
  if (asks.rep_low != null || asks.rep_high != null) {
    const low = asks.rep_low ?? before.rep_low;
    const high = asks.rep_high ?? before.rep_high;
    parts.push(low != null && high != null && low !== high ? `${low} to ${high} reps` : `${high ?? low} reps`);
  }
  if (asks.sets != null) parts.push(asks.sets === 1 ? "1 set" : `${asks.sets} sets`);
  if (asks.target_seconds != null) parts.push(`${asks.target_seconds} seconds`);
  if (!parts.length) return `keep ${item.exercise} where it is${change?.note ? ", with a note" : ""}`;
  return `move ${item.exercise} to ${joined(parts)}`;
}

const sentence = (text: string): string => {
  const line = text.trim();
  if (!line) return "";
  return `${line[0].toUpperCase()}${line.slice(1)}${/[.!?]$/.test(line) ? "" : "."}`;
};

/**
 * A draft whose bundle changed needs its own sentence: the one it was written with still names
 * the parts that are gone. Built from what is left, with each change's own reason.
 */
export function bundleWords(asks: readonly AskedChange[]): { summary: string; rationale: string | null } {
  const reasons = [...new Set(asks.map(({ change }) => sentence(String(change?.reason ?? ""))).filter(Boolean))];
  return { summary: sentence(asks.map(askWords).join("; ")), rationale: reasons.join(" ") || null };
}
