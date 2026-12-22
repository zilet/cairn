// context-effect.ts — the active-context effect engine. A one-mention life event
// (late concert, travel, illness, hard week) shapes the day + guards the labs, then
// fades. DETERMINISTIC + PURE: classification, windowing/fade, aggregate flags, the
// transient-inflammation marker window, and the silent path for a non-matching event.
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, repo } from "./_seed.js";
import { planningSignalState } from "../dist/repo/signal-state.js";
import {
  activeContextEffect,
  contextEventReadsAsIllness,
  illnessActiveOn,
  markerInTransientWindow,
  isAcuteMarker,
} from "../dist/repo/context-effect.js";

// A context_event-shaped object as classifyEvent reads it (we pass events in via the
// second arg, so these never touch the DB — fully offline + deterministic).
const ev = (over = {}) => ({
  kind: "life_event",
  title: null,
  detail: null,
  start_date: null,
  end_date: null,
  meta: null,
  archived: 0,
  ...over,
});

const TODAY = "2026-06-24";
const ago = (n) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);

test("classifies a late loud concert → worse sleep + transient inflammation", () => {
  const eff = activeContextEffect(TODAY, [ev({ title: "Late loud concert", start_date: ago(1) })]);
  assert.equal(eff.any, true);
  assert.equal(eff.active.length, 1);
  const it = eff.active[0];
  assert.equal(it.expect_worse_sleep, true);
  assert.equal(it.transient_inflammation, true);
  assert.equal(it.reduce_load, false);
  assert.equal(it.fueling_disrupted, false);
  // aggregate flags mirror the single item
  assert.equal(eff.expect_worse_sleep, true);
  assert.equal(eff.transient_inflammation, true);
  assert.equal(eff.reduce_load, false);
  assert.equal(eff.fueling_disrupted, false);
});

test("classifies a hard/stressful week → worse sleep only", () => {
  const eff = activeContextEffect(TODAY, [ev({ title: "Brutal week at work, barely slept", start_date: ago(2) })]);
  assert.equal(eff.expect_worse_sleep, true);
  assert.equal(eff.transient_inflammation, false);
  assert.equal(eff.reduce_load, false);
  assert.equal(eff.fueling_disrupted, false);
});

test("classifies illness → reduce load + transient inflammation + fueling disrupted", () => {
  const eff = activeContextEffect(TODAY, [ev({ title: "Fighting a cold", start_date: ago(1) })]);
  assert.equal(eff.reduce_load, true);
  assert.equal(eff.transient_inflammation, true);
  assert.equal(eff.fueling_disrupted, true);
  assert.equal(eff.expect_worse_sleep, false);
});

test("classifies travel/trip → fueling disrupted (trip kind alone is enough)", () => {
  const eff = activeContextEffect(TODAY, [ev({ kind: "trip", title: "Conference", start_date: ago(1), end_date: ago(-3) })]);
  assert.equal(eff.fueling_disrupted, true);
  assert.equal(eff.reduce_load, false);
  assert.equal(eff.transient_inflammation, false);
  // and a plain "travelling this week" life_event also fires on the word
  const eff2 = activeContextEffect(TODAY, [ev({ title: "Travelling this week", start_date: ago(1) })]);
  assert.equal(eff2.fueling_disrupted, true);
});

test("non-matching event stays silent (any=false, all flags false)", () => {
  const eff = activeContextEffect(TODAY, [ev({ kind: "family_event", title: "Kid's recital" })]);
  assert.equal(eff.any, false);
  assert.equal(eff.active.length, 0);
  assert.equal(eff.expect_worse_sleep, false);
  assert.equal(eff.transient_inflammation, false);
  assert.equal(eff.reduce_load, false);
  assert.equal(eff.fueling_disrupted, false);
});

test("no events at all → empty effect", () => {
  const eff = activeContextEffect(TODAY, []);
  assert.equal(eff.any, false);
  assert.deepEqual(eff.active, []);
});

test("windowing / fade: a stressful week decays after ~5 days", () => {
  // Drawn fresh (2 days ago) → active.
  assert.equal(activeContextEffect(TODAY, [ev({ title: "Stressful crunch, barely slept", start_date: ago(2) })]).any, true);
  // 9 days ago, no end_date → past the ~5-day stress horizon → faded.
  const faded = activeContextEffect(TODAY, [ev({ title: "Stressful crunch, barely slept", start_date: ago(9) })]);
  assert.equal(faded.any, false);
});

test("windowing: a concert's transient-inflammation tail outlives its sleep window", () => {
  // A concert raises BOTH worse-sleep (~2d) and transient inflammation (~14d). The
  // window is the LONGER of the matched effects, so it's STILL active at 5 days
  // (the inflammation tail aligns to the acute-marker horizon by design)…
  const stillActive = activeContextEffect(TODAY, [ev({ title: "Late loud concert", start_date: ago(5) })]);
  assert.equal(stillActive.any, true);
  assert.equal(stillActive.transient_inflammation, true);
  // …but well past the ~14-day horizon it's gone.
  const faded = activeContextEffect(TODAY, [ev({ title: "Late loud concert", start_date: ago(20) })]);
  assert.equal(faded.any, false);
});

test("windowing: a future event hasn't started yet → silent", () => {
  const future = activeContextEffect(TODAY, [ev({ kind: "trip", title: "Trip", start_date: ago(-3), end_date: ago(-1) })]);
  assert.equal(future.any, false);
});

test("an explicit end_date bounds the window (illness resolved last week)", () => {
  // Started 12d ago, ended 8d ago → faded by the end_date even though illness's
  // default decay would otherwise be longer than its start window.
  const eff = activeContextEffect(TODAY, [ev({ title: "Had the flu", start_date: ago(12), end_date: ago(8) })]);
  assert.equal(eff.any, false);
});

test("aggregate flags OR across multiple active items", () => {
  const eff = activeContextEffect(TODAY, [
    ev({ title: "Concert", start_date: ago(1) }),       // worse sleep + transient inflammation
    ev({ kind: "trip", title: "Work trip", start_date: ago(1) }), // fueling disrupted
  ]);
  assert.equal(eff.active.length, 2);
  assert.equal(eff.expect_worse_sleep, true);
  assert.equal(eff.transient_inflammation, true);
  assert.equal(eff.fueling_disrupted, true);
  assert.equal(eff.any, true);
});

test("markerInTransientWindow: true inside, false outside the window", () => {
  // A concert ~2 days ago raises a ~14-day transient-inflammation window.
  const eff = activeContextEffect(TODAY, [ev({ title: "Late loud concert", start_date: ago(2) })]);
  assert.equal(eff.transient_inflammation, true);
  const decaysOn = eff.active[0].decays_on;
  assert.ok(decaysOn, "a started event has a decay horizon");
  // A reading on the day of (or after the event start, before the horizon) is inside.
  assert.equal(markerInTransientWindow(ago(2), eff), true);
  assert.equal(markerInTransientWindow(TODAY, eff), true);
  // A reading AFTER the decay horizon is outside.
  const afterHorizon = new Date(Date.parse(`${decaysOn}T00:00:00Z`) + 1 * 864e5).toISOString().slice(0, 10);
  assert.equal(markerInTransientWindow(afterHorizon, eff), false);
});

test("markerInTransientWindow: false when the effect carries no transient inflammation", () => {
  // A stressful week raises expect_worse_sleep but NOT transient_inflammation.
  const eff = activeContextEffect(TODAY, [ev({ title: "Stressful deadline week", start_date: ago(1) })]);
  assert.equal(eff.transient_inflammation, false);
  assert.equal(markerInTransientWindow(TODAY, eff), false);
});

test("markerInTransientWindow: false on a malformed reading date", () => {
  const eff = activeContextEffect(TODAY, [ev({ title: "Concert", start_date: ago(1) })]);
  assert.equal(markerInTransientWindow("not-a-date", eff), false);
  assert.equal(markerInTransientWindow("", eff), false);
});

test("isAcuteMarker: acute reactants true, chronic/structural markers false", () => {
  assert.equal(isAcuteMarker("hs-CRP"), true);
  assert.equal(isAcuteMarker("C-Reactive Protein"), true);
  assert.equal(isAcuteMarker("ESR"), true);
  assert.equal(isAcuteMarker("ApoB"), false);
  // a cluster name mentioning CRP but dominated by chronic markers is NOT acute
  assert.equal(isAcuteMarker("ApoB+LDL-C+Lp(a)+hs-CRP+Triglycerides"), false);
  assert.equal(isAcuteMarker(null), false);
});

test("archived events are ignored even if passed in", () => {
  const eff = activeContextEffect(TODAY, [ev({ title: "Concert", start_date: ago(1), archived: 1 })]);
  assert.equal(eff.any, false);
});

// ---- what an illness is, and whose ----

const NOT_ILL = [
  "Cold plunge challenge",
  "Cold weather ski week",
  "Cold showers every morning",
  "Camping, very cold outside",
  { kind: "trip", title: "Ski trip, cold mountains" },
  { kind: "trip", title: "Oslo", detail: "A cold week, pack layers" },
  { kind: "trip", title: "Escaping the cold" },
  "Kid is sick",
  "My kids are sick",
  "Home with a sick kid",
  "Daughter home with a fever",
  "Kid is sick with flu and fever",
  "My son's stomach bug",
  "Kid is sick, I am fine",
  "Wife has the flu",
  "Mom has a bad cold",
  "Friend got covid",
  "Dog is sick",
  "Coworker out with the flu",
  "Mom in hospital with infection",
  "Coworkers all out sick, covering shifts",
  "Kid throwing up",
  "Daughter has strep",
  "Skiing in the cold",
  "Running a cold marathon",
  "Flu shot",
  "Covid booster",
  "Covid-19 vaccine",
  "Flu and covid jabs",
  "Ill-fitting ski boots",
  "Bug fixing sprint",
  "Cold storage move",
  "Fever pitch match",
  "Sick new skis arrived",
  "Partner tested positive for covid",
  "Stomach tattoo",
  "Tweaked my knee",
  "Blister",
];
const ILL = [
  "Cold",
  "Bad cold",
  "Bad cold, day 2",
  "Cold day 3",
  "Bad cold week",
  "Head cold on the trip",
  "Got sick skiing",
  "Flu",
  "Fever",
  "Stomach bug",
  "Upset stomach",
  "Food poisoning",
  "Feverish since last night",
  "Coughing all week",
  "Nausea",
  "Cold week, stayed in bed",
  "Kid's cold, now mine",
  "Weekend with friends got sick",
  "Nauseous and shaky",
  "Kid gave me the flu",
  "Kids gave me their cold",
  "Whole family has the flu",
  "Caught a cold on the ski trip",
  "Caught a cold skiing in the cold",
  "Flu shot knocked me out, feverish",
  "Sick after the covid booster",
  "Strep",
  "Strep throat",
  "Bronchitis",
  "Pneumonia",
  "Norovirus",
  "Tonsillitis",
  "Vomiting all night",
  "Throwing up since midnight",
  "Diarrhea",
  "Diarrhoea and cramps",
  "Off sick, bike in the shop",
  "The kid's cold spread to me",
  "Kid is sick, me too",
  "Kid is sick and I caught it",
  "Wife has the flu, we both have it",
  "My wife and I are sick",
  "Caught a cold from my daughter",
  "Got sick after visiting mom",
  "Flu, kid brought it home",
  "Whole family sick, me too",
  "Whole family sick",
  "Cold plunge, then the flu",
  { kind: "trip", title: "Oslo", detail: "Caught a cold on the flight" },
  { kind: "trip", title: "Ski trip with a head cold" },
  { kind: "trip", title: "Oslo", detail: "Down with cold" },
  { kind: "trip", title: "Oslo", detail: "Cold coming on" },
  { kind: "trip", title: "Oslo", detail: "Lingering cold" },
  { kind: "trip", title: "Oslo", detail: "Cold symptoms since Monday" },
  { kind: "illness", title: "Kid is sick" },
  { kind: "illness", title: "Resting" },
  { kind: "tag", title: "sick" },
];
const asEvent = (entry) => ev({ start_date: ago(1), ...(typeof entry === "string" ? { title: entry } : entry) });

test("someone else's illness, the weather and a cold plunge are not an illness of theirs", () => {
  const wrong = NOT_ILL.filter((entry) => {
    const event = asEvent(entry);
    return contextEventReadsAsIllness(event) || signalFields(event).includes("illness");
  });
  assert.deepEqual(wrong, []);
});

test("their own illness still reads as one, and an unclear one is protected", () => {
  const missed = ILL.filter((entry) => {
    const event = asEvent(entry);
    return !contextEventReadsAsIllness(event) || !signalFields(event).includes("illness");
  });
  assert.deepEqual(missed, []);
});

function signalFields(event) {
  const context = activeContextEffect(TODAY, [event]);
  return planningSignalState({ date: TODAY, context }).dimensions.health_constraints.evidence.map((e) => e.field);
}

test("a tweak told as a life event still eases load, as a health constraint and never as an illness", () => {
  for (const title of ["Tweaked my knee", "Blister"]) {
    const event = ev({ title, start_date: ago(1) });
    assert.equal(activeContextEffect(TODAY, [event]).reduce_load, true);
    assert.deepEqual(signalFields(event), ["active_health_constraint"]);
    db.prepare(`DELETE FROM context_events`).run();
    repo.addContextEvent({ kind: "life_event", title, start_date: ago(1) });
    assert.equal(illnessActiveOn(TODAY), false);
  }
  assert.deepEqual(signalFields(ev({ title: "Tweaked my knee, and the flu", start_date: ago(1) })), ["illness"]);
});

test("an illness with no dates runs its own windows from the day it was told", () => {
  const told = (daysAgo, over = {}) => ev({ title: "Flu", created_at: `${ago(daysAgo)} 12:00:00`, ...over });
  assert.equal(activeContextEffect(TODAY, [told(5)]).reduce_load, true, "its last day of easing");
  assert.equal(activeContextEffect(TODAY, [told(6)]).reduce_load, false);
  assert.equal(activeContextEffect(TODAY, [told(14)]).transient_inflammation, true);
  assert.equal(activeContextEffect(TODAY, [told(15)]).any, false);
  assert.equal(activeContextEffect(TODAY, [told(15, { end_date: ago(0) })]).reduce_load, true, "their end date wins");
  assert.equal(activeContextEffect(TODAY, [told(40, { title: "Knee", kind: "injury" })]).reduce_load, true);
});

test("an illness left open stops easing load after five days; the labs and fuelling hear it for fourteen", () => {
  const at = (days, over = {}) => activeContextEffect(TODAY, [ev({ title: "Flu", start_date: ago(days), ...over })]);
  for (const [days, load, tail] of [
    [4, true, true],
    [5, true, true],
    [6, false, true],
    [13, false, true],
    [14, false, true],
    [15, false, false],
  ]) {
    const eff = at(days);
    assert.deepEqual(
      [eff.reduce_load, eff.transient_inflammation, eff.fueling_disrupted],
      [load, tail, tail],
      `day ${days}`
    );
    if (tail) assert.equal(/easing load/.test(eff.active[0].reason), load, `the words follow, day ${days}`);
  }
  // Their own end date is the end of both, later or earlier than either window.
  const late = at(10, { end_date: TODAY });
  assert.deepEqual([late.reduce_load, late.transient_inflammation], [true, true]);
  assert.equal(at(3, { end_date: ago(1) }).any, false);
});
