// Cairn → Garmin strength write-back. Offline end to end: the Garmin write surface is
// a recording fake, so every branch of the decision tree (create / fill / replace /
// retarget / the five skips) is asserted without a single network call.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { processGarminStrengthJob, whenEnrichQueueIdle } from "../dist/enrich.js";
import {
  buildGarminExerciseSetsPayload,
  cairnShellActivityName,
  createLiveGarminStrengthApi,
  exportSessionToGarmin,
  garminExportFingerprint,
  garminSlotsMatch,
  sessionBoundStartMs,
  setGarminStrengthApiForTests,
} from "../dist/garminExport.js";
import { deriveSessionDurationMin } from "../dist/repo/sessions.js";
import { runWithTimeZone } from "../dist/tz.js";
import { setGarminClientForTests, syncGarmin } from "../dist/garmin.js";
import { recordGarminExportOutcome } from "../dist/repo/garmin-export-telemetry.js";
import { db, repo, isoDaysAgo } from "./_seed.js";

const TODAY = isoDaysAgo(0);

function fakeApi(options = {}) {
  const calls = { get: [], put: [], create: [], delete: [], calories: [], duration: [], readBack: [], probe: [] };
  const api = {
    async getExerciseSets(activityId) {
      calls.get.push(String(activityId));
      return options.existing ?? null;
    },
    async readBackExerciseSets(activityId) {
      calls.readBack.push(String(activityId));
      return options.held ?? null;
    },
    async getActivity(activityId) {
      calls.probe.push(String(activityId));
      if (options.gone) throw Object.assign(new Error("Request failed with status code 404"), { status: 404 });
      return { activityId };
    },
    async putExerciseSets(activityId, payload) {
      calls.put.push({ activityId: String(activityId), payload });
      if (options.putAlways) throw options.putAlways;
      if (options.putThrows) {
        const error = options.putThrows;
        options.putThrows = null; // one failure only, so a retry can be observed
        throw error;
      }
    },
    async createManualActivity(input) {
      calls.create.push(input);
      if (options.createThrows) {
        const error = options.createThrows;
        options.createThrows = null;
        throw error;
      }
      return { activityId: options.createdId ?? 9001 };
    },
    async deleteActivity(activityId) {
      calls.delete.push(String(activityId));
      if (options.deleteThrows) throw options.deleteThrows;
    },
    async setActivityCalories(activityId, kcal) {
      calls.calories.push({ activityId: String(activityId), kcal });
      if (options.caloriesThrows) {
        const error = options.caloriesThrows;
        options.caloriesThrows = null; // one failure only, so the retry can be observed
        throw error;
      }
    },
    async setActivityDuration(activityId, durationSec) {
      calls.duration.push({ activityId: String(activityId), durationSec });
      if (options.durationThrows) {
        const error = options.durationThrows;
        options.durationThrows = null;
        throw error;
      }
    },
  };
  return { api, calls };
}

function install(options) {
  const { api, calls } = fakeApi(options);
  setGarminStrengthApiForTests(() => api);
  return calls;
}

function activeSlot(index, seconds = 40) {
  return {
    setType: "ACTIVE",
    messageIndex: index,
    startTime: `${TODAY}T07:${String(30 + index).padStart(2, "0")}:00.0`,
    duration: seconds,
    repetitionCount: null,
    weight: null,
    exercises: [{ category: "UNKNOWN", name: null, probability: 100 }],
  };
}

function restSlot(index) {
  return { setType: "REST", messageIndex: index, duration: 90, exercises: null };
}

function activeWritten(slots) {
  return slots.filter((slot) => slot.setType === "ACTIVE");
}

// A finished session with N sets of a lift the catalog knows, so the mapping is never
// the thing under test in the write-back cases.
function seedFinishedSession(sets = 3) {
  for (let i = 0; i < sets; i++) {
    repo.logSetByName({ exercise: "Back Squat", weight: 185 + i * 10, reps: 5, date: TODAY });
  }
  const session = repo.getSessionByDate(TODAY);
  repo.finishSession(session.id);
  return session.id;
}

function seedWatchActivity(externalId, extra = {}) {
  return repo.upsertGarminActivity({
    external_id: externalId,
    date: TODAY,
    start_time: `${TODAY}T07:30:00`,
    type: "strength_training",
    name: "Strength",
    duration_min: 32,
    ...extra,
  });
}

beforeEach(() => {
  for (const table of [
    "logged_sets",
    "session_skips",
    "sessions",
    "activities",
    "garmin_activities",
    "garmin_sources",
    "exercises",
    "settings",
  ]) {
    try {
      db.prepare(`DELETE FROM ${table}`).run();
    } catch {
      /* table may not exist in an older migration fixture */
    }
  }
  // Enrichment off: nothing agentic may run. Credentials present so the connector
  // reads as configured — the fake API is what actually answers.
  repo.setSettings({ enrich_enabled: false, garmin_username: "athlete@example.com", garmin_password: "secret" });
});

afterEach(() => {
  setGarminStrengthApiForTests(null);
  // finishSession enqueues onto a serial queue that can drain after the fake is
  // gone; flipping the toggle off makes those leftovers skip instead of hitting
  // a live account.
  try {
    repo.setSettings({ garmin_export_strength: false });
  } catch {
    /* settings table may already be gone */
  }
});

test("a Cairn-only strength day gets a manual Garmin activity, then its sets", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(3);

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.equal(result.mode, "create");
  assert.equal(calls.create.length, 1);
  // The shell says who made it, so it stays identifiable even if our record is lost.
  assert.equal(calls.create[0].name.endsWith(" · Cairn"), true);
  assert.equal(calls.create[0].name.length <= 80, true);
  assert.equal(calls.put.length, 1);
  assert.equal(activeWritten(calls.put[0].payload.exerciseSets).length, 3);
  assert.equal(calls.duration.length, 0, "create already sent duration on the POST");
  assert.equal(calls.put[0].payload.exerciseSets[0].exercises[0].category, "SQUAT");
  // Load is grams on the wire, pounds in Cairn.
  assert.equal(calls.put[0].payload.exerciseSets[0].weight, 83915);

  const stored = repo.getSessionGarminExport(sessionId);
  assert.equal(stored.source, "manual");
  assert.equal(stored.activity_id, "9001");
  assert.equal(stored.mode, "create");
  // The activity we authored is mirrored into the read side, so the day shows ONE
  // strength activity and a later real sync of the same id updates that row.
  const linked = repo.listSessionGarminStrengthActivities(sessionId);
  assert.deepEqual(
    linked.map((row) => row.external_id),
    ["9001"]
  );
});

test("a day the watch also recorded is written in place — never a second activity", async () => {
  const calls = install({ existing: { exerciseSets: [activeSlot(0)] } });
  const sessionId = await seedSettledSession(3);
  const activity = seedWatchActivity("watch-1", { avg_hr: 128, calories: 290 });
  repo.reconcileGarminStrength(activity.id);

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.equal(calls.create.length, 0, "the watch already has the activity");
  assert.equal(calls.put.length, 1);
  assert.equal(calls.put[0].activityId, "watch-1");
  assert.equal(repo.getSessionGarminExport(sessionId).source, "watch");
});

test("a Garmin-owned day is never overwritten", async () => {
  const calls = install();
  // The athlete lifted with the watch and nothing else: no Cairn sets exist when the
  // activity reconciles, so Garmin's own detected sets are the truth for that day.
  const activity = seedWatchActivity("watch-owned", {
    avg_hr: 130,
    exercise_sets: [
      { category: "SQUAT", name: "SQUAT", reps: 5, weight_kg: 84 },
      { category: "SQUAT", name: "SQUAT", reps: 5, weight_kg: 84 },
    ],
  });
  repo.reconcileGarminStrength(activity.id);
  await processGarminStrengthJob(activity.id);
  const session = repo.getSessionByDate(TODAY);
  repo.finishSession(session.id);
  assert.equal(repo.getSessionDetail(session.id).garmin.cairn_sets_authoritative, false);
  assert.ok(session.sets.length > 0, "Garmin's sets were imported");

  const result = await exportSessionToGarmin(session.id);

  assert.equal(result.skipped, "garmin_owns_sets");
  assert.equal(calls.put.length, 0);
  assert.equal(calls.create.length, 0);
  assert.equal(
    repo.sessionsEligibleForGarminExport("2020-01-01").includes(session.id),
    false,
    "sync must not even enqueue a Garmin-owned day"
  );
});

test("an unchanged session is not re-written", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(3);

  await exportSessionToGarmin(sessionId);
  assert.equal(calls.put.length, 1);

  const second = await exportSessionToGarmin(sessionId);
  assert.equal(second.skipped, "unchanged");
  assert.equal(calls.put.length, 1, "the fingerprint matched, so nothing was sent");

  // Editing the work re-exports: the log is the truth and Garmin has to follow it.
  repo.logSetByName({ exercise: "Back Squat", weight: 225, reps: 3, date: TODAY });
  const third = await exportSessionToGarmin(sessionId);
  assert.equal(third.ok, true);
  assert.equal(third.skipped, undefined);
  assert.equal(calls.put.length, 2);
  assert.equal(activeWritten(calls.put[1].payload.exerciseSets).length, 4);
});

test("the watch's own set slots are FILLED when the ACTIVE count matches", async () => {
  // Three ACTIVE slots with rest between them: the watch knows WHEN each set happened,
  // which is evidence Cairn does not have, so its segmentation is preserved.
  const existing = {
    exerciseSets: [activeSlot(0), restSlot(1), activeSlot(2), restSlot(3), activeSlot(4)],
  };
  const calls = install({ existing });
  const sessionId = await seedSettledSession(3);
  const activity = seedWatchActivity("watch-fill", { avg_hr: 126 });
  repo.reconcileGarminStrength(activity.id);

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.mode, "fill");
  const written = calls.put[0].payload.exerciseSets;
  assert.equal(written.length, existing.exerciseSets.length, "slots are preserved, not replaced");
  const active = written.filter((slot) => slot.setType === "ACTIVE");
  assert.equal(active.length, 3);
  for (const slot of active) {
    assert.equal(slot.exercises[0].category, "SQUAT");
    assert.equal(slot.repetitionCount, 5);
  }
  // Rest periods survive untouched.
  assert.equal(written.filter((slot) => slot.setType === "REST").length, 2);
  // Original timing is kept.
  assert.equal(active[0].startTime, existing.exerciseSets[0].startTime);
});

test("extra watch slots are REPLACE, not a positional fill of the first N", async () => {
  // Four ACTIVE slots vs three logged sets: filling the first three would relabel the
  // watch's fourth lift. REPLACE is the honest shape.
  const existing = {
    exerciseSets: [activeSlot(0), restSlot(1), activeSlot(2), restSlot(3), activeSlot(4), restSlot(5), activeSlot(6)],
  };
  const calls = install({ existing });
  const sessionId = await seedSettledSession(3);
  const activity = seedWatchActivity("watch-mismatch", { avg_hr: 126 });
  repo.reconcileGarminStrength(activity.id);

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.mode, "replace");
  const written = activeWritten(calls.put[0].payload.exerciseSets);
  assert.equal(written.length, 3);
  for (const slot of written) {
    assert.equal(slot.setType, "ACTIVE");
    assert.equal(slot.exercises[0].category, "SQUAT");
  }
  assert.equal(calls.duration.length, 0, "a watch recording keeps its own duration");
});

test("when the watch recorded fewer slots than Cairn logged, the sets REPLACE them", async () => {
  const calls = install({ existing: { exerciseSets: [activeSlot(0), restSlot(1)] } });
  const sessionId = await seedSettledSession(3);
  const activity = seedWatchActivity("watch-replace", { avg_hr: 126 });
  repo.reconcileGarminStrength(activity.id);

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.mode, "replace");
  const written = activeWritten(calls.put[0].payload.exerciseSets);
  assert.equal(written.length, 3);
  for (const slot of written) {
    assert.equal(slot.setType, "ACTIVE");
    assert.equal(slot.exercises[0].category, "SQUAT");
  }
  // Spread across the session, not stacked at one instant.
  assert.notEqual(written[0].startTime, written[1].startTime);
  assert.equal(calls.duration.length, 0, "a watch recording keeps its own duration");
});

test("the watch's later recording takes the sets over, and the manual shell is deleted", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(3);
  await exportSessionToGarmin(sessionId);
  await drain(); // the export finishing queued
  assert.equal(repo.getSessionGarminExport(sessionId).source, "manual");
  assert.equal(calls.create.length, 1);

  // The watch's own recording of the same workout syncs afterwards, carrying real
  // physiology. It is the better home for the sets.
  const watch = seedWatchActivity("watch-late", { avg_hr: 131, calories: 305 });
  repo.reconcileGarminStrength(watch.id);

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.equal(result.mode, "retarget");
  assert.equal(result.activity_id, "watch-late");
  assert.deepEqual(calls.delete, ["9001"], "the shell we invented is removed");
  assert.equal(calls.put.at(-1).activityId, "watch-late");
  const stored = repo.getSessionGarminExport(sessionId);
  assert.equal(stored.source, "watch");
  assert.equal(stored.activity_id, "watch-late");
  // The day is left with one strength activity.
  assert.deepEqual(
    repo.listSessionGarminStrengthActivities(sessionId).map((row) => row.external_id),
    ["watch-late"]
  );
});

test("a session Garmin cannot place any lift from is skipped whole", async () => {
  const calls = install();
  repo.logSetByName({ exercise: "ZTest Knee Wibble", weight: 20, reps: 10, date: TODAY });
  const session = repo.getSessionByDate(TODAY);
  repo.finishSession(session.id);
  // Nothing was mapped at insert, and the mapper still cannot place it.
  const exercise = repo.findExercise("ZTest Knee Wibble");
  assert.equal(exercise.garmin_category, null);

  const result = await exportSessionToGarmin(session.id);

  assert.equal(result.skipped, "no_mapped_exercises");
  assert.equal(calls.put.length, 0);
  assert.equal(calls.create.length, 0);
});

test("turning the toggle off stops the write-back entirely", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(2);
  repo.setSettings({ garmin_export_strength: false });

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.skipped, "export_disabled");
  assert.equal(calls.put.length, 0);
  assert.equal(calls.create.length, 0);
});

test("no Garmin account means no write-back, and no error either", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(2);
  repo.setSettings({ garmin_username: "", clear_garmin_password: true });

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.equal(result.skipped, "garmin_not_configured");
  assert.equal(calls.put.length, 0);
});

test("a rejected sub-exercise falls back to the category rather than losing the session", async () => {
  // Garmin 400s a sub-exercise its firmware does not accept under that category. The
  // category is always legal, so the retry drops the sub-names.
  const error = Object.assign(new Error("Request failed with status code 400"), { status: 400 });
  const calls = install({ putThrows: error });
  const sessionId = await seedSettledSession(2);

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.equal(calls.put.length, 2);
  for (const slot of activeWritten(calls.put[1].payload.exerciseSets)) assert.equal(slot.exercises[0].name, null);
  assert.equal(calls.put[1].payload.exerciseSets[0].exercises[0].category, "SQUAT");
});

test("finishing a session enqueues the write-back without throwing when Garmin is unconfigured", async () => {
  repo.setSettings({ garmin_username: "", clear_garmin_password: true });
  setGarminStrengthApiForTests(() => {
    throw new Error("the live client must never be built for an unconfigured account");
  });
  repo.logSetByName({ exercise: "Back Squat", weight: 185, reps: 5, date: TODAY });
  const session = repo.getSessionByDate(TODAY);

  assert.doesNotThrow(() => repo.finishSession(session.id));
  // The queued job resolves to a skip; give the microtask queue a turn so a rejection
  // inside the lazy import would surface here rather than as an unhandled rejection.
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(repo.getSessionGarminExport(session.id), null);
});

test("a failed PUT after create retries onto the same activity, not a second one", async () => {
  const options = { putAlways: Object.assign(new Error("Garmin 500"), { status: 500 }) };
  const calls = install(options);
  const sessionId = await seedSettledSession(2);

  const first = await exportSessionToGarmin(sessionId);
  assert.equal(first.ok, false);
  assert.equal(calls.create.length, 1);
  assert.equal(repo.getSessionGarminExport(sessionId).activity_id, "9001");
  assert.equal(repo.getSessionGarminExport(sessionId).fingerprint, "", "empty so the retry is not skipped as unchanged");

  options.putAlways = null;
  const putsBefore = calls.put.length;
  repo.advanceSessionGarminExportRetry(sessionId, { type: "resend" });
  const second = await exportSessionToGarmin(sessionId);
  assert.equal(second.ok, true);
  assert.equal(calls.create.length, 1, "retry must not invent a second Garmin activity");
  assert.equal(calls.put.length, putsBefore + 1);
  assert.equal(calls.put.at(-1).activityId, "9001");
  assert.ok(repo.getSessionGarminExport(sessionId).fingerprint);
});

test("a watch recording with no heart rate still takes over the manual shell", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(3);
  await exportSessionToGarmin(sessionId);
  await drain(); // the export finishing queued

  const watch = seedWatchActivity("watch-no-hr");
  repo.reconcileGarminStrength(watch.id);

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.equal(result.mode, "retarget");
  assert.equal(result.activity_id, "watch-no-hr");
  assert.deepEqual(calls.delete, ["9001"]);
  assert.deepEqual(
    repo.listSessionGarminStrengthActivities(sessionId).map((row) => row.external_id),
    ["watch-no-hr"]
  );
});

test("a 410 on delete treats the shell as already gone", async () => {
  const error = Object.assign(new Error("410 gone"), { status: 410 });
  const calls = install({ deleteThrows: error });
  const sessionId = await seedSettledSession(3);
  await exportSessionToGarmin(sessionId);
  await drain(); // the export finishing queued
  const watch = seedWatchActivity("watch-late", { avg_hr: 131, calories: 305 });
  repo.reconcileGarminStrength(watch.id);

  const result = await exportSessionToGarmin(sessionId);
  assert.equal(result.ok, true);
  assert.equal(result.mode, "retarget");
  assert.deepEqual(calls.delete, ["9001"]);
  assert.deepEqual(repo.getSessionGarminExport(sessionId).pending_deletes, undefined);
  assert.deepEqual(
    repo.listSessionGarminStrengthActivities(sessionId).map((row) => row.external_id),
    ["watch-late"]
  );
});

test("a failed Garmin delete leaves the local activity row and retries the drop", async () => {
  const failCalls = install({ deleteThrows: Object.assign(new Error("502"), { status: 502 }) });
  const sessionId = await seedSettledSession(3);
  await exportSessionToGarmin(sessionId);
  await drain(); // the export finishing queued
  const watch = seedWatchActivity("watch-late", { avg_hr: 131, calories: 305 });
  repo.reconcileGarminStrength(watch.id);

  const first = await exportSessionToGarmin(sessionId);
  assert.equal(first.ok, true);
  assert.equal(first.mode, "retarget");
  assert.deepEqual(failCalls.delete, ["9001"]);
  const afterFail = repo.listSessionGarminStrengthActivities(sessionId).map((row) => row.external_id);
  assert.ok(afterFail.includes("9001"), "local row stays until Garmin actually dropped it");
  assert.ok(afterFail.includes("watch-late"));
  assert.deepEqual(repo.getSessionGarminExport(sessionId).pending_deletes, ["9001"]);
  assert.deepEqual(repo.getSessionGarminExport(sessionId).created_ids, ["9001"], "provenance outlives the retarget");

  const retryCalls = install();
  const second = await exportSessionToGarmin(sessionId);
  assert.equal(second.ok, true);
  assert.equal(retryCalls.create.length, 0, "retry must not invent a second activity");
  assert.equal(retryCalls.put.length, 0, "the sets already landed — only the shell drop was outstanding");
  assert.ok(retryCalls.delete.includes("9001"), "the shell drop is retried once Garmin answers");
  assert.deepEqual(repo.getSessionGarminExport(sessionId).pending_deletes, undefined);
  assert.equal(repo.getSessionGarminExport(sessionId).created_ids, undefined, "the dropped shell leaves the ledger");
  assert.deepEqual(
    repo.listSessionGarminStrengthActivities(sessionId).map((row) => row.external_id),
    ["watch-late"]
  );
});

test("every shell in the ledger is dropped when the real recording arrives", async () => {
  // Two shells Cairn authored (a create whose response was lost, then its retry) and
  // the athlete's own watch recording of the same workout. Provenance comes from the
  // ledger, so BOTH shells are ours to remove — `source` alone forgets, because a
  // retarget rewrites it to "watch".
  const calls = install();
  const sessionId = await seedSettledSession(3);
  repo.reconcileGarminStrength(seedWatchActivity("shell-1").id);
  repo.reconcileGarminStrength(seedWatchActivity("shell-2").id);
  repo.reconcileGarminStrength(seedWatchActivity("watch-real", { avg_hr: 133, calories: 310 }).id);
  repo.recordSessionGarminExport(sessionId, {
    activity_id: "shell-1",
    source: "manual",
    fingerprint: "",
    exported_at: "2026-09-01T12:00:00.000Z",
    mode: "create",
    created_ids: ["shell-1", "shell-2"],
  });

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.equal(result.mode, "retarget");
  assert.equal(result.activity_id, "watch-real");
  assert.deepEqual(
    calls.put.map((call) => call.activityId),
    ["watch-real"]
  );
  assert.deepEqual([...calls.delete].sort(), ["shell-1", "shell-2"]);
  assert.deepEqual(
    repo.listSessionGarminStrengthActivities(sessionId).map((row) => row.external_id),
    ["watch-real"],
    "the day is left with the athlete's own recording"
  );
  const stored = repo.getSessionGarminExport(sessionId);
  assert.equal(stored.activity_id, "watch-real");
  assert.equal(stored.created_ids, undefined, "the ledger is pruned once the shells are gone");

  // And it settles rather than moving again.
  const settled = await exportSessionToGarmin(sessionId);
  assert.equal(settled.skipped, "unchanged");
  assert.equal(settled.activity_id, "watch-real");
  assert.equal(calls.put.length, 1);
});

test("a marked orphan shell is adopted, then dropped when the real recording arrives", async () => {
  // The lost-create case. shell-1's create landed on Garmin but the response never came
  // back, so it never reached the ledger — its NAME is the only evidence it is ours.
  // shell-2 is the retry, on record. The day must still converge to one activity.
  const calls = install();
  const sessionId = await seedSettledSession(3);
  repo.reconcileGarminStrength(seedWatchActivity("shell-1", { name: "Push · Cairn" }).id);
  repo.reconcileGarminStrength(seedWatchActivity("shell-2", { name: "Push · Cairn" }).id);
  repo.recordSessionGarminExport(sessionId, {
    activity_id: "shell-2",
    source: "manual",
    fingerprint: "",
    exported_at: "2026-09-01T12:00:00.000Z",
    mode: "create",
    created_ids: ["shell-2"],
  });

  // No foreign activity yet: the sets stay on the recorded shell and the surplus one
  // goes, rather than a second shell living on as a duplicate forever.
  const collapsed = await exportSessionToGarmin(sessionId);
  assert.equal(collapsed.ok, true);
  assert.equal(collapsed.activity_id, "shell-2");
  assert.deepEqual(calls.delete, ["shell-1"]);
  assert.deepEqual(
    repo.listSessionGarminStrengthActivities(sessionId).map((row) => row.external_id),
    ["shell-2"]
  );

  // The athlete's own recording of the workout syncs: it wins, and our shell goes too.
  // Reconcile enqueues its own export. Let that job settle, then this call drives
  // the retarget on its own.
  repo.setSettings({ garmin_export_strength: false });
  repo.reconcileGarminStrength(seedWatchActivity("watch-real", { avg_hr: 133, calories: 310 }).id);
  await whenEnrichQueueIdle();
  repo.setSettings({ garmin_export_strength: true });
  const moved = await exportSessionToGarmin(sessionId);

  assert.equal(moved.mode, "retarget");
  assert.equal(moved.activity_id, "watch-real");
  assert.deepEqual(calls.delete, ["shell-1", "shell-2"]);
  assert.deepEqual(
    repo.listSessionGarminStrengthActivities(sessionId).map((row) => row.external_id),
    ["watch-real"],
    "one day, one activity"
  );
  assert.equal(repo.getSessionGarminExport(sessionId).created_ids, undefined);
  assert.equal((await exportSessionToGarmin(sessionId)).skipped, "unchanged");
});

test("an UNMARKED activity is never deleted on a physiology guess", async () => {
  // The marker is the only extra-ledger evidence accepted. An activity carrying neither
  // a ledger entry nor the mark may be the athlete's own no-HR watch recording, and
  // deleting one of those is the single unrecoverable mistake here. Cairn holds the
  // sets where they are; what must not happen is a SECOND copy of them.
  const calls = install();
  const sessionId = await seedSettledSession(3);
  repo.reconcileGarminStrength(seedWatchActivity("shell-1").id);
  repo.reconcileGarminStrength(seedWatchActivity("shell-2").id);
  repo.recordSessionGarminExport(sessionId, {
    activity_id: "shell-2",
    source: "manual",
    fingerprint: "",
    exported_at: "2026-09-01T12:00:00.000Z",
    mode: "create",
    created_ids: ["shell-2"],
  });
  await exportSessionToGarmin(sessionId);
  assert.deepEqual(calls.delete, ["shell-2"]);

  repo.reconcileGarminStrength(seedWatchActivity("watch-real", { avg_hr: 133, calories: 310 }).id);
  const after = await exportSessionToGarmin(sessionId);

  assert.equal(after.skipped, "unchanged");
  assert.equal(after.activity_id, "shell-1");
  assert.equal(
    calls.put.some((call) => call.activityId === "watch-real"),
    false,
    "the sets are never written twice"
  );
  assert.deepEqual(calls.delete, ["shell-2"], "nothing is deleted on a guess");
});

test("the activity holding the sets is pinned — a richer recording never gets a second copy", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(3);
  await exportSessionToGarmin(sessionId);

  // The watch's recording syncs with no physiology yet and takes the sets over.
  const first = seedWatchActivity("watch-a");
  repo.reconcileGarminStrength(first.id);
  assert.equal((await exportSessionToGarmin(sessionId)).activity_id, "watch-a");

  // A second recording of the same day arrives carrying HR. It ranks higher, but the
  // sets already have a home: moving them would leave BOTH activities holding the day.
  const second = seedWatchActivity("watch-b", { avg_hr: 140, calories: 310 });
  repo.reconcileGarminStrength(second.id);

  const unchanged = await exportSessionToGarmin(sessionId);
  assert.equal(unchanged.skipped, "unchanged");
  assert.equal(unchanged.activity_id, "watch-a");

  // And an edit still follows the pin rather than re-ranking.
  repo.logSetByName({ exercise: "Back Squat", weight: 245, reps: 2, date: TODAY });
  const edited = await exportSessionToGarmin(sessionId);
  assert.equal(edited.ok, true);
  assert.equal(edited.activity_id, "watch-a");
  assert.equal(repo.getSessionGarminExport(sessionId).activity_id, "watch-a");
  assert.equal(
    calls.put.some((call) => call.activityId === "watch-b"),
    false,
    "the day is never written twice"
  );
});

test("two shells from a timed-out create converge onto one activity", async () => {
  // createManualActivity timed out but landed on Garmin; the retry made a second
  // shell, and a later sync linked both. The next export has to collapse them.
  const calls = install();
  const sessionId = await seedSettledSession(3);
  const firstShell = seedWatchActivity("shell-1");
  const secondShell = seedWatchActivity("shell-2");
  repo.reconcileGarminStrength(firstShell.id);
  repo.reconcileGarminStrength(secondShell.id);
  repo.recordSessionGarminExport(sessionId, {
    activity_id: "shell-2",
    source: "manual",
    fingerprint: "",
    exported_at: "2026-09-01T12:00:00.000Z",
    mode: "create",
  });

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.equal(result.mode, "retarget");
  assert.equal(result.activity_id, "shell-1");
  assert.deepEqual(calls.delete, ["shell-2"]);
  assert.equal(calls.create.length, 0);
  assert.deepEqual(
    repo.listSessionGarminStrengthActivities(sessionId).map((row) => row.external_id),
    ["shell-1"]
  );

  // And it settles: the next pass is a no-op, not another move.
  const settled = await exportSessionToGarmin(sessionId);
  assert.equal(settled.skipped, "unchanged");
  assert.equal(settled.activity_id, "shell-1");
  assert.equal(calls.put.length, 1);
});

test("a coincidental slot count never positionally fills a partly-mapped log", async () => {
  // Five sets logged, two of them a lift Garmin has no enum for. The three that map
  // happen to equal the watch's three ACTIVE slots — filling would put squat labels
  // on slots that were something else.
  const existing = { exerciseSets: [activeSlot(0), restSlot(1), activeSlot(2), restSlot(3), activeSlot(4)] };
  const calls = install({ existing });
  for (let i = 0; i < 3; i++) repo.logSetByName({ exercise: "Back Squat", weight: 185, reps: 5, date: TODAY });
  for (let i = 0; i < 2; i++) repo.logSetByName({ exercise: "ZTest Knee Wibble", weight: 20, reps: 10, date: TODAY });
  const session = repo.getSessionByDate(TODAY);
  repo.finishSession(session.id);
  const activity = seedWatchActivity("watch-partial", { avg_hr: 126 });
  repo.reconcileGarminStrength(activity.id);

  const result = await exportSessionToGarmin(session.id);

  assert.equal(result.mode, "replace");
  const written = activeWritten(calls.put[0].payload.exerciseSets);
  assert.equal(written.length, 3, "only the mapped lifts are written");
  for (const slot of written) assert.equal(slot.setType, "ACTIVE");
});

test("deleting every set retracts the manual activity Cairn created", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(2);
  await exportSessionToGarmin(sessionId);
  await drain(); // the export finishing queued
  assert.equal(repo.getSessionGarminExport(sessionId).activity_id, "9001");

  db.prepare(`DELETE FROM logged_sets WHERE session_id = ?`).run(sessionId);
  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.equal(result.skipped, "no_logged_sets_retracted");
  assert.deepEqual(calls.delete, ["9001"]);
  assert.equal(repo.getSessionGarminExport(sessionId), null, "we no longer claim Garmin holds anything");
  assert.deepEqual(repo.listSessionGarminStrengthActivities(sessionId), []);

  // Nothing left to retract, so the next pass is a plain skip.
  const again = await exportSessionToGarmin(sessionId);
  assert.equal(again.skipped, "no_logged_sets");
  assert.equal(calls.delete.length, 1);
});

test("deleting every set leaves the watch's own recording untouched", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(2);
  const watch = seedWatchActivity("watch-keep", { avg_hr: 128, calories: 260 });
  repo.reconcileGarminStrength(watch.id);
  await exportSessionToGarmin(sessionId);
  assert.equal(repo.getSessionGarminExport(sessionId).source, "watch");

  db.prepare(`DELETE FROM logged_sets WHERE session_id = ?`).run(sessionId);
  const result = await exportSessionToGarmin(sessionId);

  // The watch's original slot labels cannot be restored, so the recording stays.
  assert.equal(result.ok, true);
  assert.equal(result.skipped, "no_logged_sets_watch_kept");
  assert.equal(calls.delete.length, 0);
  assert.equal(repo.getSessionGarminExport(sessionId).activity_id, "watch-keep");
});

test("sync eligibility survives any garmin_json shape and honours both window ends", async () => {
  install();
  const sessionId = await seedSettledSession(1);

  db.prepare(`UPDATE sessions SET garmin_json = NULL WHERE id = ?`).run(sessionId);
  assert.ok(repo.sessionsEligibleForGarminExport("2020-01-01").includes(sessionId), "a null blob is not authoritative");

  const record = { activity_id: "9001", source: "manual", fingerprint: "x", exported_at: "", mode: "create" };
  const exportOnly = { export: record };
  db.prepare(`UPDATE sessions SET garmin_json = ? WHERE id = ?`).run(JSON.stringify(exportOnly), sessionId);
  assert.ok(repo.sessionsEligibleForGarminExport("2020-01-01").includes(sessionId), "a blob with only an export row");

  assert.ok(repo.sessionsEligibleForGarminExport(TODAY, TODAY).includes(sessionId), "both bounds are inclusive");
  assert.equal(repo.sessionsEligibleForGarminExport(isoDaysAgo(-1)).includes(sessionId), false, "starts after the day");
  const endedYesterday = repo.sessionsEligibleForGarminExport("2020-01-01", isoDaysAgo(1));
  assert.equal(endedYesterday.includes(sessionId), false, "a window ending before the day excludes it");

  // With the sets gone but an export still on record, the day stays a candidate —
  // that is the pass that retracts it.
  db.prepare(`DELETE FROM logged_sets WHERE session_id = ?`).run(sessionId);
  assert.ok(repo.sessionsEligibleForGarminExport("2020-01-01").includes(sessionId));
});

test("a refused Garmin credential drops the memoized login; a server error keeps it", async () => {
  const build = (error) => {
    let logins = 0;
    const api = createLiveGarminStrengthApi(async () => {
      logins++;
      return {
        url: { GC_API: "https://garmin.invalid" },
        async put() {
          throw error;
        },
      };
    });
    return { api, logins: () => logins };
  };

  const expired = build(Object.assign(new Error("401 unauthorized"), { status: 401 }));
  await assert.rejects(() => expired.api.putExerciseSets("1", { exerciseSets: [] }));
  await assert.rejects(() => expired.api.putExerciseSets("1", { exerciseSets: [] }));
  assert.equal(expired.logins(), 2, "an expired session must not be reused until a restart");

  const flaky = build(Object.assign(new Error("502 bad gateway"), { status: 502 }));
  await assert.rejects(() => flaky.api.putExerciseSets("1", { exerciseSets: [] }));
  await assert.rejects(() => flaky.api.putExerciseSets("1", { exerciseSets: [] }));
  assert.equal(flaky.logins(), 1, "a transient failure is not an auth problem");
});

test("every slot sent to Garmin carries an exercises list, rests included", async () => {
  let sent = null;
  const api = createLiveGarminStrengthApi(async () => ({
    url: { GC_API: "https://garmin.invalid" },
    async put(_url, body) {
      sent = body;
    },
  }));
  const { body } = buildGarminExerciseSetsPayload({
    sets: [1, 2].map(() => ({ reps: 8, weight_lb: 100, mode: "reps", garmin_category: "ROW", garmin_exercise: null })),
    sessionStartIso: "2026-04-01 12:00:00",
    durationMin: 10,
  });
  await api.putExerciseSets("7", body);
  assert.equal(sent.activityId, 7);
  assert.deepEqual(sent.exerciseSets.map((slot) => slot.setType), ["ACTIVE", "REST", "ACTIVE"]);
  assert.deepEqual(sent.exerciseSets[1].exercises, []);
  assert.deepEqual(sent.exerciseSets[0], body.exerciseSets[0], "a working slot goes out as built");

  await api.putExerciseSets("7", { exerciseSets: [{ setType: "REST", duration: 90, exercises: null }] });
  assert.deepEqual(sent.exerciseSets, [{ setType: "REST", duration: 90, exercises: [] }]);
});

test("a backfilled session's Garmin start stays on the session's date", async () => {
  const calls = install();
  const date = "2026-04-01";
  for (let i = 0; i < 2; i++) {
    repo.logSetByName({ exercise: "Back Squat", weight: 185, reps: 5, date });
  }
  const session = repo.getSessionByDate(date);
  repo.finishSession(session.id);

  await exportSessionToGarmin(session.id);

  assert.equal(String(calls.create[0].startTimeGmt).slice(0, 10), date);
  const bound = sessionBoundStartMs(date, "2026-09-01T14:00:00Z");
  assert.equal(new Date(bound).toISOString().slice(0, 10), date);
  assert.equal(sessionBoundStartMs("2026-09-01", "2026-09-01T07:30:00Z"), Date.parse("2026-09-01T07:30:00Z"));
});

test("a long session title is trimmed so the Cairn marker always survives", () => {
  const long = cairnShellActivityName("x".repeat(200));
  assert.equal(long.length, 80, "Garmin's cap is 80 characters");
  assert.equal(long.endsWith(" \u00b7 Cairn"), true, "the title is what gets cut, never the marker");
  assert.equal(cairnShellActivityName("   "), "Strength \u00b7 Cairn");
});

test("an evening session west of UTC keeps the real start, not noon", () => {
  // 20:30 America/New_York on Sep 1 is already Sep 2 00:30 UTC. Comparing UTC
  // dates would reject the stamp and file the activity at 12:00 UTC (8am local).
  runWithTimeZone("America/New_York", () => {
    const ms = sessionBoundStartMs("2026-09-01", "2026-09-02 00:30:00");
    assert.equal(new Date(ms).toISOString(), "2026-09-02T00:30:00.000Z");
  });
});

test("Undo of a Garmin merge keeps an export that landed after the snapshot", async () => {
  install(); // finishSession enqueues a write; never hit a live account from the suite
  const sessionId = await seedSettledSession(1);
  repo.recordSessionGarminExport(sessionId, {
    activity_id: "9001",
    source: "manual",
    fingerprint: "abc",
    exported_at: "2026-09-01T12:00:00.000Z",
    mode: "create",
  });
  const activity = seedWatchActivity("watch-1", { avg_hr: 120 });
  db.prepare(`UPDATE garmin_activities SET session_id = ? WHERE id = ?`).run(sessionId, activity.id);

  repo.revertGarminReconcile({
    sessions: [
      {
        session_id: sessionId,
        prior_garmin_json: JSON.stringify({ linked: true }),
        activity_ids: [activity.id],
      },
    ],
  });

  const blob = JSON.parse(db.prepare(`SELECT garmin_json FROM sessions WHERE id = ?`).get(sessionId).garmin_json);
  assert.equal(blob.linked, true);
  assert.equal(blob.export.activity_id, "9001");
  assert.equal(blob.export.fingerprint, "abc");
});

// ---- the write-back's own echo coming back in -------------------------------------
//
// Every strength activity a sync sees is queued for the narrative agent. Once Cairn
// writes sessions OUT, the shells it authored sync back IN — so a workout the athlete
// logged by hand paid for an agent call, on every sync, forever, to have a model read
// Cairn's own numbers back to it as "the body's reaction". The deterministic reconcile
// must still run (that is what links the row); only the agentic layer stops.
function enableStubNarrative() {
  repo.setSettings({
    enrich_enabled: true,
    // Only the offline stub is eligible, so "did this reach an agent?" is observable
    // without a network call: the stub always answers, so a narrative appearing means
    // the agent ran and its absence means it was never asked.
    disabled_agents: ["claude", "codex", "antigravity", "grok"],
  });
}

test("a watch's own strength recording still gets the narrative agent", async () => {
  install();
  enableStubNarrative();
  const activity = seedWatchActivity("777001", {
    exercise_sets: [{ category: "BENCH_PRESS", name: "BARBELL_BENCH_PRESS", reps: 5, weight_kg: 60 }],
  });
  repo.reconcileGarminStrength(activity.id);

  await processGarminStrengthJob(activity.id);

  const linked = repo.getGarminActivity(activity.id);
  const session = repo.getSessionDetail(linked.session_id);
  assert.equal(session.garmin.agent, "stub", "an activity the watch recorded is read by the agent");
});

test("an activity Cairn authored is reconciled but never reaches the agent", async () => {
  install();
  enableStubNarrative();
  // The marker Cairn writes into the name is the provenance that survives our own
  // bookkeeping being lost, so it alone is enough to recognise the echo.
  const activity = seedWatchActivity("777002", { name: cairnShellActivityName("Push") });

  await processGarminStrengthJob(activity.id);

  const linked = repo.getGarminActivity(activity.id);
  assert.ok(linked.session_id, "the deterministic reconcile still ran and linked the day");
  const session = repo.getSessionDetail(linked.session_id);
  assert.equal(session.garmin?.agent ?? null, null, "no narrative was requested for our own shell");
});

test("an activity named in the session's export ledger never reaches the agent", async () => {
  install();
  enableStubNarrative();
  // Name unmarked on purpose: an athlete may rename the activity on Garmin, so the
  // ledger has to answer provenance on its own.
  const activity = seedWatchActivity("777003", { name: "Renamed By Athlete" });
  repo.reconcileGarminStrength(activity.id);
  const linked = repo.getGarminActivity(activity.id);
  repo.recordSessionGarminExport(linked.session_id, {
    activity_id: "777003",
    source: "manual",
    fingerprint: "abc",
    exported_at: new Date().toISOString(),
    mode: "create",
    created_ids: ["777003"],
  });

  await processGarminStrengthJob(activity.id);

  const session = repo.getSessionDetail(linked.session_id);
  assert.equal(session.garmin?.agent ?? null, null, "the ledger recognises the echo without the name marker");
});

// `garmin_activities` is UNIQUE on (source_id, external_id). The exporter used to
// resolve its own source, always "default", while the sync resolves
// process.env.GARMIN_SOURCE_LABEL — so on an install that sets the label, the shell
// Cairn created and the same activity coming back from the next sync landed as TWO
// rows, and the day then read as two merged activities.
test("the exporter writes under the same Garmin source the sync uses", async () => {
  const previous = process.env.GARMIN_SOURCE_LABEL;
  process.env.GARMIN_SOURCE_LABEL = "watch-primary";
  try {
    install();
    const sessionId = await seedSettledSession(3);
    const result = await exportSessionToGarmin(sessionId);
    assert.equal(result.ok, true);
    assert.equal(result.activity_id, "9001");

    // Exactly what a following sync does with Garmin's own copy of that activity.
    const source = repo.upsertGarminSource({ label: repo.garminSourceLabel() });
    repo.upsertGarminActivity(
      {
        external_id: "9001",
        date: TODAY,
        start_time: `${TODAY}T07:30:00`,
        type: "strength_training",
        name: cairnShellActivityName("Push"),
        duration_min: 32,
      },
      source.id
    );

    const rows = db.prepare(`SELECT source_id FROM garmin_activities WHERE external_id = '9001'`).all();
    assert.equal(rows.length, 1, "one activity, one row — the sync updates the shell instead of duplicating it");
    assert.equal(rows[0].source_id, source.id, "and it lives under the labelled source, not 'default'");
  } finally {
    if (previous === undefined) delete process.env.GARMIN_SOURCE_LABEL;
    else process.env.GARMIN_SOURCE_LABEL = previous;
  }
});

// The Settings line's data source. Derived from the sessions themselves rather than a
// settings column, so it cannot drift from what actually went out.
test("the last write-back stamp reads the most recent export across sessions", async () => {
  install();
  assert.equal(repo.lastGarminStrengthExportAt(), null, "nothing sent yet reads as nothing, not as a date");

  const sessionId = await seedSettledSession(3);
  await exportSessionToGarmin(sessionId);
  const first = repo.lastGarminStrengthExportAt();
  assert.ok(first, "an export that landed is visible");

  // An older session exporting afterwards must not move the answer backwards.
  const older = repo.getOrCreateSession(isoDaysAgo(9));
  repo.recordSessionGarminExport(older.id, {
    activity_id: "8800",
    source: "manual",
    fingerprint: "old",
    exported_at: "2020-01-01T00:00:00.000Z",
    mode: "create",
  });
  assert.equal(repo.lastGarminStrengthExportAt(), first, "the MOST RECENT export is the answer");
});

// ---- the receipt: what actually reached Garmin ---------------------------------
// A lift the FIT catalog has no enum for is left out of the payload on purpose (an
// invented member 400s the whole write), and for a long time that was completely
// silent: a 14-set session landed as 8 on Garmin with nothing anywhere saying so.

test("an export records how many sets landed and which lifts have no Garmin name", async () => {
  install();
  for (let i = 0; i < 3; i++) repo.logSetByName({ exercise: "Back Squat", weight: 185, reps: 5, date: TODAY });
  for (let i = 0; i < 2; i++) repo.logSetByName({ exercise: "ZTest Knee Wibble", weight: 20, reps: 10, date: TODAY });
  const session = repo.getSessionByDate(TODAY);
  repo.finishSession(session.id);

  const result = await exportSessionToGarmin(session.id);

  assert.equal(result.ok, true);
  assert.equal(result.exported_sets, 3);
  assert.equal(result.skipped_sets, 2);
  assert.deepEqual(result.skipped_exercises, ["ZTest Knee Wibble"]);
  const record = repo.getSessionGarminExport(session.id);
  assert.equal(record.exported_sets, 3);
  assert.equal(record.skipped_sets, 2);
  assert.deepEqual(record.skipped_exercises, ["ZTest Knee Wibble"]);
});

test("a session whose whole log maps records a receipt with nothing left behind", async () => {
  install();
  const sessionId = await seedSettledSession(3);

  await exportSessionToGarmin(sessionId);

  const record = repo.getSessionGarminExport(sessionId);
  assert.equal(record.exported_sets, 3);
  assert.equal(record.skipped_sets, 0);
  assert.equal(record.skipped_exercises, undefined);
});

// ---- the fingerprint covers the session's own shape, not just its sets ----------
// The shell's NAME is the session's title and its DURATION is the session's duration,
// so an edit to either changes what Garmin should hold. Hashing only the sets meant
// the exporter reported "unchanged" forever and the stale value stayed on Garmin.

test("the fingerprint moves when the session's name or duration does", () => {
  const sets = [
    { exercise_id: 1, set_number: 1, weight: 185, reps: 5, garmin_category: "SQUAT", garmin_exercise: "BACK_SQUAT" },
  ];
  const base = garminExportFingerprint(sets, { title: "Pull", duration_min: 34 });
  assert.notEqual(base, garminExportFingerprint(sets, { title: "Pull B", duration_min: 34 }), "a rename re-exports");
  assert.notEqual(base, garminExportFingerprint(sets, { title: "Pull", duration_min: 47 }), "a duration fix re-exports");
  assert.equal(base, garminExportFingerprint(sets, { title: "Pull", duration_min: 34 }), "and is otherwise stable");
  // A caller that states no shape hashes exactly as it always did.
  assert.equal(garminExportFingerprint(sets), garminExportFingerprint(sets, null));
});

test("correcting a session's duration re-exports in place", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(3);
  await exportSessionToGarmin(sessionId);
  assert.equal((await exportSessionToGarmin(sessionId)).skipped, "unchanged");

  db.prepare(`UPDATE sessions SET duration_min = 47 WHERE id = ?`).run(sessionId);
  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.activity_id, "9001");
  assert.equal(calls.create.length, 1);
  assert.equal(calls.put.length, 2);
});

// ---- shell calories -----------------------------------------------------------
// A manual shell carries no heart rate, so Garmin shows a 65.534 placeholder. Cairn
// prices it with its own estimate (repo/strength-energy.ts) through a separate PUT,
// and ONLY a shell it authored — a watch recording's calories are the watch's own.

test("a created shell is priced with Cairn's estimate and the ledger remembers it", async () => {
  repo.logWeight(176.4, TODAY); // 80 kg
  const calls = install();
  const sessionId = await seedSettledSession(3);
  const { estimateStrengthSessionKcal } = await import("../dist/repo/strength-energy.js");
  const estimate = estimateStrengthSessionKcal(sessionId);
  assert.ok(estimate && estimate.kcal > 0);

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.mode, "create");
  assert.deepEqual(calls.calories, [{ activityId: "9001", kcal: estimate.kcal }]);
  assert.equal(result.calories_kcal, estimate.kcal);
  assert.equal(repo.getSessionGarminExport(sessionId).calories_sent, estimate.kcal);

  // Unchanged sets and an already-sent price: nothing goes out at all.
  const again = await exportSessionToGarmin(sessionId);
  assert.equal(again.skipped, "unchanged");
  assert.equal(calls.calories.length, 1);
  assert.equal(calls.put.length, 1);
});

test("an unchanged shell exported before pricing existed gets the calorie write alone", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(3);
  // Exported with no bodyweight on file: sets land, no estimate, no calorie write.
  await exportSessionToGarmin(sessionId);
  assert.equal(calls.calories.length, 0);
  assert.equal(repo.getSessionGarminExport(sessionId).calories_sent, undefined);
  const putsBefore = calls.put.length;

  repo.logWeight(176.4, TODAY);
  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.skipped, "unchanged", "the sets fingerprint did not move");
  assert.equal(calls.put.length, putsBefore, "no sets re-PUT");
  assert.equal(calls.create.length, 1, "no second shell");
  assert.equal(calls.calories.length, 1);
  assert.equal(calls.calories[0].activityId, "9001");
  assert.equal(repo.getSessionGarminExport(sessionId).calories_sent, calls.calories[0].kcal);
});

test("a watch recording's calories are never touched", async () => {
  repo.logWeight(176.4, TODAY);
  const calls = install({ existing: { exerciseSets: [activeSlot(0)] } });
  const sessionId = await seedSettledSession(3);
  const activity = seedWatchActivity("watch-cal", { avg_hr: 128, calories: 290 });
  repo.reconcileGarminStrength(activity.id);

  await exportSessionToGarmin(sessionId);
  await exportSessionToGarmin(sessionId);

  assert.equal(calls.put[0].activityId, "watch-cal");
  assert.equal(calls.calories.length, 0);
  assert.equal(repo.getSessionGarminExport(sessionId).calories_sent, undefined);
});

test("a failed calorie write never fails the sets export, and the next pass retries it", async () => {
  repo.logWeight(176.4, TODAY);
  const failure = Object.assign(new Error("boom"), { status: 500 });
  const calls = install({ caloriesThrows: failure });
  const sessionId = await seedSettledSession(3);

  const first = await exportSessionToGarmin(sessionId);

  assert.equal(first.ok, true);
  assert.equal(first.mode, "create");
  assert.equal(calls.put.length, 1, "the sets landed");
  assert.equal(first.calories_error, "boom");
  const stored = repo.getSessionGarminExport(sessionId);
  assert.ok(stored.fingerprint, "the sets export is recorded, not rolled back");
  assert.equal(stored.calories_sent, undefined, "an unsent price stays unsent");

  const second = await exportSessionToGarmin(sessionId);
  assert.equal(second.skipped, "unchanged");
  assert.equal(calls.put.length, 1, "the retry is the calorie write alone");
  assert.equal(calls.calories.length, 2);
  assert.equal(repo.getSessionGarminExport(sessionId).calories_sent, calls.calories[1].kcal);
});

test("a shell Garmin answers 404 to for calories stops being owed a price", async () => {
  repo.logWeight(176.4, TODAY);
  const gone = Object.assign(new Error("Not Found"), { status: 404 });
  const calls = install({ caloriesThrows: gone });
  const sessionId = await seedSettledSession(3);

  const first = await exportSessionToGarmin(sessionId);
  assert.equal(first.ok, true, "the sets export still reports success");
  assert.equal(calls.calories.length, 1);
  const stored = repo.getSessionGarminExport(sessionId);
  assert.equal(stored.calories_refused, "9001");
  assert.equal(stored.calories_sent, undefined);

  const again = await exportSessionToGarmin(sessionId);
  assert.equal(again.skipped, "unchanged");
  assert.equal(calls.calories.length, 1, "no PUT into the void on every sync");
});

test("the sets receipt is on the ledger before the calorie PUT is even attempted", async () => {
  repo.logWeight(176.4, TODAY);
  const calls = install();
  const sessionId = await seedSettledSession(3);
  let seenAtPriceTime = null;
  const { api } = fakeApi();
  setGarminStrengthApiForTests(() => ({
    ...api,
    createManualActivity: async (input) => {
      calls.create.push(input);
      return { activityId: 9001 };
    },
    async setActivityCalories(activityId, kcal) {
      seenAtPriceTime = repo.getSessionGarminExport(sessionId);
      calls.calories.push({ activityId: String(activityId), kcal });
    },
  }));

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.ok(seenAtPriceTime?.fingerprint, "the sets fingerprint was recorded first");
  assert.equal(seenAtPriceTime.exported_sets, 3);
  assert.equal(seenAtPriceTime.calories_sent, undefined);
  assert.equal(repo.getSessionGarminExport(sessionId).calories_sent, calls.calories[0].kcal);
});

// ---- REPLACE rest slots and a plausible session duration ----------------------
// Garmin Connect sums ACTIVE and REST into moving time. ACTIVE-only slots of 45s
// made a full workout look like ten minutes. A batch log or a session left open
// made the stored duration itself nonsense, and a later correction never reached
// summaryDTO.duration because that field was only sent on create.

function exportSet(n, extra = {}) {
  return {
    exercise: "Back Squat",
    set_number: n,
    weight: 185,
    reps: 5,
    duration_sec: null,
    mode: "reps",
    garmin_category: "SQUAT",
    garmin_exercise: null,
    ...extra,
  };
}

function slotStartMs(slot) {
  return Date.parse(`${String(slot.startTime).slice(0, 19)}Z`);
}

test("REPLACE interleaves REST so active plus rest equals the session span", () => {
  const payload = buildGarminExerciseSetsPayload({
    sets: [1, 2, 3, 4].map((n) => exportSet(n)),
    sessionStartIso: "2026-09-01 12:00:00",
    durationMin: 40,
  });
  assert.equal(payload.mode, "replace");
  assert.equal(payload.written, 4, "REST slots are not logged sets");
  const slots = payload.body.exerciseSets;
  assert.deepEqual(
    slots.map((slot) => slot.setType),
    ["ACTIVE", "REST", "ACTIVE", "REST", "ACTIVE", "REST", "ACTIVE"]
  );
  assert.equal(
    slots.reduce((sum, slot) => sum + slot.duration, 0),
    40 * 60
  );
  let cursor = Date.parse("2026-09-01T12:00:00Z");
  for (const slot of slots) {
    assert.equal(slotStartMs(slot), cursor);
    cursor += slot.duration * 1000;
  }
});

test("REPLACE puts leftover rest seconds on the last REST slot", () => {
  // 50 + 45 + 45 + 45 = 185s active. A 40-minute span leaves 2215s of rest across
  // 3 gaps: 738, 738, and 739.
  const payload = buildGarminExerciseSetsPayload({
    sets: [
      exportSet(1, { mode: "timed", duration_sec: 50, reps: null, weight: null, garmin_category: "PLANK", garmin_exercise: null }),
      exportSet(2),
      exportSet(3),
      exportSet(4),
    ],
    sessionStartIso: "2026-09-01 12:00:00",
    durationMin: 40,
  });
  const rests = payload.body.exerciseSets.filter((slot) => slot.setType === "REST");
  assert.deepEqual(
    rests.map((slot) => slot.duration),
    [738, 738, 739]
  );
  assert.equal(
    payload.body.exerciseSets.reduce((sum, slot) => sum + slot.duration, 0),
    40 * 60
  );
});

test("REPLACE emits no REST for one set, or when the span is already filled by ACTIVE", () => {
  const one = buildGarminExerciseSetsPayload({
    sets: [exportSet(1)],
    sessionStartIso: "2026-09-01 12:00:00",
    durationMin: 40,
  });
  assert.equal(one.mode, "replace");
  assert.equal(one.written, 1);
  assert.equal(one.body.exerciseSets.length, 1);
  assert.equal(one.body.exerciseSets[0].setType, "ACTIVE");
  assert.equal(one.body.exerciseSets[0].duration, 45);

  const packed = buildGarminExerciseSetsPayload({
    sets: [1, 2, 3, 4].map((n) => exportSet(n)),
    sessionStartIso: "2026-09-01 12:00:00",
    durationMin: 2,
  });
  assert.equal(packed.written, 4);
  assert.deepEqual(
    packed.body.exerciseSets.map((slot) => slot.setType),
    ["ACTIVE", "ACTIVE", "ACTIVE", "ACTIVE"]
  );
  let cursor = Date.parse("2026-09-01T12:00:00Z");
  for (const slot of packed.body.exerciseSets) {
    assert.equal(slotStartMs(slot), cursor);
    cursor += slot.duration * 1000;
  }
});

test("FILL leaves the watch's REST slots where they were", () => {
  const existing = {
    exerciseSets: [activeSlot(0), restSlot(1), activeSlot(2), restSlot(3), activeSlot(4)],
  };
  const payload = buildGarminExerciseSetsPayload({
    sets: [1, 2, 3].map((n) => exportSet(n)),
    existing,
    totalLoggedSets: 3,
  });
  assert.equal(payload.mode, "fill");
  assert.equal(payload.body.exerciseSets.length, existing.exerciseSets.length);
  assert.equal(payload.body.exerciseSets[1].setType, "REST");
  assert.equal(payload.body.exerciseSets[1].duration, 90);
  assert.equal(payload.body.exerciseSets[3].setType, "REST");
  assert.equal(payload.body.exerciseSets[3].duration, 90);
  assert.equal(payload.body.exerciseSets[0].startTime, existing.exerciseSets[0].startTime);
});

test("re-exporting a manual shell updates its duration; create and a watch recording do not", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(3);
  const created = await exportSessionToGarmin(sessionId);
  assert.equal(created.mode, "create");
  assert.equal(calls.duration.length, 0, "the create POST already carried duration");

  db.prepare(`UPDATE sessions SET duration_min = 47 WHERE id = ?`).run(sessionId);
  const again = await exportSessionToGarmin(sessionId);
  assert.equal(again.ok, true);
  assert.equal(again.activity_id, "9001");
  assert.equal(calls.create.length, 1, "the same shell");
  assert.deepEqual(calls.duration, [{ activityId: "9001", durationSec: 47 * 60 }]);
});

test("a watch recording's duration is not rewritten on export", async () => {
  const calls = install({ existing: { exerciseSets: [activeSlot(0), restSlot(1)] } });
  const date = isoDaysAgo(1);
  for (let i = 0; i < 3; i++) repo.logSetByName({ exercise: "Back Squat", weight: 185, reps: 5, date });
  const session = repo.getSessionByDate(date);
  repo.finishSession(session.id);
  const activity = seedWatchActivity("watch-duration", { avg_hr: 120, date, start_time: `${date}T07:30:00` });
  repo.reconcileGarminStrength(activity.id);

  const result = await exportSessionToGarmin(session.id);

  assert.equal(result.ok, true);
  assert.equal(calls.create.length, 0);
  assert.equal(calls.duration.length, 0);
});

test("a failed duration update never fails the sets export", async () => {
  const calls = install({ durationThrows: Object.assign(new Error("duration rejected"), { status: 500 }) });
  const sessionId = await seedSettledSession(3);
  await exportSessionToGarmin(sessionId);
  db.prepare(`UPDATE sessions SET duration_min = 47 WHERE id = ?`).run(sessionId);

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.equal(result.activity_id, "9001");
  assert.equal(calls.put.length, 2, "the sets were rewritten");
  assert.equal(calls.duration.length, 1);
});

test("deriveSessionDurationMin keeps a real span and replaces a batch log or a session left open", () => {
  assert.equal(
    deriveSessionDurationMin({
      existingDurationMin: 52,
      firstSetAt: "2026-09-01 12:00:00",
      lastSetAt: "2026-09-01 12:04:00",
      setCount: 14,
    }),
    52
  );
  assert.equal(
    deriveSessionDurationMin({
      existingDurationMin: null,
      firstSetAt: "2026-09-01 12:00:00",
      lastSetAt: "2026-09-01 12:48:00",
      setCount: 14,
    }),
    48
  );
  assert.equal(
    deriveSessionDurationMin({
      existingDurationMin: null,
      firstSetAt: "2026-09-01 12:00:00",
      lastSetAt: "2026-09-01 12:04:00",
      setCount: 14,
    }),
    40
  );
  assert.equal(
    deriveSessionDurationMin({
      existingDurationMin: null,
      firstSetAt: "2026-09-01 12:00:00",
      lastSetAt: "2026-09-01 14:46:00",
      setCount: 15,
    }),
    43
  );
  assert.equal(deriveSessionDurationMin({ existingDurationMin: null, setCount: 0 }), null);
});

test("finishSession stores the batch-log estimate and keeps a duration already on the row", () => {
  repo.setSettings({ garmin_export_strength: false });
  for (let i = 0; i < 14; i++) repo.logSetByName({ exercise: "Back Squat", weight: 185, reps: 5, date: TODAY });
  const session = repo.getSessionByDate(TODAY);
  repo.finishSession(session.id);
  assert.equal(db.prepare(`SELECT duration_min FROM sessions WHERE id = ?`).get(session.id).duration_min, 40);

  db.prepare(`UPDATE sessions SET duration_min = 52, finished_at = NULL WHERE id = ?`).run(session.id);
  repo.finishSession(session.id);
  assert.equal(db.prepare(`SELECT duration_min FROM sessions WHERE id = ?`).get(session.id).duration_min, 52);
});

// ---- a write that did not land ------------------------------------------------------
const boom = () => Object.assign(new Error("ERROR: (500), Internal Server Error"), { status: 500 });

const drain = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    await whenEnrichQueueIdle();
  }
};

// Finishing also queues an export. Let that one skip first, so the calls and tries
// counted below are only the ones the test makes.
async function seedSettledSession(sets) {
  repo.setSettings({ garmin_export_strength: false });
  const sessionId = seedFinishedSession(sets);
  await drain();
  repo.setSettings({ garmin_export_strength: true });
  return sessionId;
}

// Export and record it the way the queue does, so the status line is under test too.
async function runExportJob(sessionId) {
  const result = await exportSessionToGarmin(sessionId);
  recordGarminExportOutcome(sessionId, result);
  return result;
}

// Let the wait before the next try pass, without touching anything else on the record.
function passTheWait(sessionId) {
  db.prepare(
    `UPDATE sessions SET garmin_json = json_set(garmin_json, '$.export_retry.next_at', '2020-01-01T00:00:00.000Z') WHERE id = ?`
  ).run(sessionId);
}

// What the previous version left behind: a shell with nothing on it, and no retry record.
function seedEmptyShell(sessionId, id = "9001") {
  const shell = seedWatchActivity(id, { name: cairnShellActivityName("Strength") });
  repo.reconcileGarminStrength(shell.id);
  repo.recordSessionGarminExport(sessionId, {
    activity_id: id,
    source: "manual",
    fingerprint: "",
    exported_at: "2026-12-01T12:00:00.000Z",
    mode: "create",
    created_ids: [id],
  });
}

test("a session that exports normally sends the bytes it always sent and keeps no retry record", async () => {
  const calls = install();
  const date = "2026-04-01";
  for (const [weight, reps] of [[185, 5], [195, 5], [205, 3]]) {
    repo.logSetByName({ exercise: "Back Squat", weight, reps, date });
  }
  const session = repo.getSessionByDate(date);
  repo.finishSession(session.id);
  db.prepare(`UPDATE sessions SET duration_min = 40 WHERE id = ?`).run(session.id);

  await exportSessionToGarmin(session.id);

  assert.equal(repo.getSessionGarminExport(session.id).fingerprint, "1dabe55ce76a2fb4");
  const sent = JSON.stringify({ create: calls.create, put: calls.put, calories: calls.calories.length, get: calls.get });
  assert.equal(createHash("sha256").update(sent).digest("hex"), "d2a6bc6a6c659cb7a6f094d7c7637534e743b0725ff27d415ea89db915f223a5");
  assert.doesNotMatch(String(db.prepare(`SELECT garmin_json AS g FROM sessions WHERE id = ?`).get(session.id).g), /export_retry/);
});

test("a retry after the shell synced back stamps the instant the session started, not its wall clock", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(2);
  seedEmptyShell(sessionId); // its row says 07:30 local, whatever hour the sets were logged
  const loggedAt = db.prepare(`SELECT MIN(created_at) AS at FROM logged_sets WHERE session_id = ?`).get(sessionId).at;

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.equal(calls.put[0].payload.exerciseSets[0].startTime, `${String(loggedAt).replace(" ", "T")}.0`);
});

test("a watch recording's start is read as the local wall clock the sync stored", async () => {
  const calls = install();
  const sessionId = await seedSettledSession(2);
  repo.reconcileGarminStrength(seedWatchActivity("watch-clock", { avg_hr: 120 }).id);

  await exportSessionToGarmin(sessionId);

  const local = new Date(`${TODAY}T07:30:00`).toISOString().slice(0, 19);
  assert.equal(calls.put[0].payload.exerciseSets[0].startTime, `${local}.0`);
});

test("a 500 whose sets are there anyway is a landed write, with no second PUT", async () => {
  const options = { putThrows: boom() };
  const calls = install(options);
  const sessionId = await seedSettledSession(3);
  // Garmin hands the same slots back, loads as floats.
  options.held = { exerciseSets: [185, 195, 205].map((lb) => ({
    setType: "ACTIVE", repetitionCount: 5, weight: lb * 453.592 + 0.4, exercises: [{ category: "SQUAT", name: null }],
  })) };

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.equal(calls.put.length, 1);
  assert.equal(calls.probe.length, 0);
  assert.equal(repo.getSessionGarminExportRetry(sessionId), null);
});

test("the version before an edit does not pass for the edit", () => {
  const slot = (reps) => ({ setType: "ACTIVE", repetitionCount: reps, weight: 80000, exercises: [{ category: "SQUAT" }] });
  assert.equal(garminSlotsMatch({ exerciseSets: [slot(5)] }, { exerciseSets: [slot(5)] }), true);
  assert.equal(garminSlotsMatch({ exerciseSets: [slot(6)] }, { exerciseSets: [slot(5)] }), false);
  assert.equal(garminSlotsMatch({ exerciseSets: [slot(5)] }, { exerciseSets: [] }), false);
  assert.equal(garminSlotsMatch({ exerciseSets: [slot(5)] }, null), false);
});

test("a 500 that only the sub-names caused lands without them", async () => {
  const calls = install({ putThrows: boom() });
  const sessionId = await seedSettledSession(2);

  const result = await exportSessionToGarmin(sessionId);

  assert.equal(result.ok, true);
  assert.equal(calls.put.length, 2);
  for (const slot of activeWritten(calls.put[1].payload.exerciseSets)) assert.equal(slot.exercises[0].name, null);
  assert.equal(calls.create.length, 1);
});

test("an empty shell of ours that is gone from Garmin is replaced once, and never again", async () => {
  const options = { putAlways: boom(), gone: true, createdId: 9002 };
  const calls = install(options);
  const sessionId = await seedSettledSession(2);
  seedEmptyShell(sessionId);

  const first = await exportSessionToGarmin(sessionId);
  assert.equal(first.ok, false, "the new shell refused the sets too");
  assert.equal(calls.create.length, 1);
  assert.equal(calls.delete.length, 0, "nothing is deleted: Garmin says it is not there");
  assert.equal(repo.getSessionGarminExport(sessionId).activity_id, "9002");
  assert.deepEqual(repo.listSessionGarminStrengthActivities(sessionId).map((row) => row.external_id), ["9002"]);

  // Garmin says the replacement is gone as well: that answer is not believed twice.
  passTheWait(sessionId);
  assert.equal((await exportSessionToGarmin(sessionId)).ok, false);
  assert.equal(calls.create.length, 1);
  assert.equal(repo.getSessionGarminExportRetry(sessionId).attempts, 2);

  passTheWait(sessionId);
  options.putAlways = null;
  assert.equal((await exportSessionToGarmin(sessionId)).activity_id, "9002");
});

test("a replacement Garmin refuses to create is counted and waited on like any other failure", async () => {
  const refused = Object.assign(new Error("400 bad request"), { status: 400 });
  const calls = install({ putAlways: boom(), gone: true, createThrows: refused });
  const sessionId = await seedSettledSession(2);
  seedEmptyShell(sessionId);

  assert.equal((await exportSessionToGarmin(sessionId)).step, "create");
  assert.equal(repo.getSessionGarminExportRetry(sessionId).attempts, 1);
  assert.equal((await exportSessionToGarmin(sessionId)).skipped, "retry_waiting");
  assert.equal(calls.create.length, 1);
});

test("a brand-new shell Garmin cannot find yet is not made a second time", async () => {
  const calls = install({ putAlways: boom(), gone: true });
  const sessionId = await seedSettledSession(2);
  assert.equal((await exportSessionToGarmin(sessionId)).ok, false);
  assert.equal(calls.create.length, 1);
});

test("a session the person removed from Garmin stays removed until they send it again", async () => {
  const options = {};
  const calls = install(options);
  const sessionId = await seedSettledSession(2);
  await exportSessionToGarmin(sessionId);
  repo.logSetByName({ exercise: "Back Squat", weight: 225, reps: 3, date: TODAY });
  Object.assign(options, { putAlways: Object.assign(new Error("status code 404"), { status: 404 }), gone: true });

  assert.equal((await runExportJob(sessionId)).skipped, "removed_on_garmin");
  const puts = calls.put.length;
  // Another edit is not a request to put it back.
  repo.logSetByName({ exercise: "Back Squat", weight: 235, reps: 2, date: TODAY });
  assert.equal((await runExportJob(sessionId)).skipped, "removed_on_garmin");
  assert.equal(calls.put.length, puts);
  assert.equal(calls.create.length, 1);
  assert.equal(calls.delete.length, 0);
  assert.equal(repo.sessionsOwedToGarmin("2020-01-01").includes(sessionId), false);
  assert.match(repo.getSettings().garmin_last_export_status, /^ok/);

  Object.assign(options, { putAlways: null, gone: false, createdId: 9002 });
  repo.resendSessionGarminExport(sessionId);
  const again = await runExportJob(sessionId);
  assert.equal(again.mode, "create");
  assert.equal(again.activity_id, "9002");
});

test("a watch recording gone from Garmin is left alone: nothing made, deleted or written again", async () => {
  const calls = install({ putAlways: boom(), gone: true });
  const sessionId = await seedSettledSession(2);
  repo.reconcileGarminStrength(seedWatchActivity("watch-gone", { avg_hr: 120 }).id);

  assert.equal((await exportSessionToGarmin(sessionId)).skipped, "removed_on_garmin");
  const puts = calls.put.length;
  assert.equal((await exportSessionToGarmin(sessionId)).skipped, "removed_on_garmin");

  assert.equal(calls.put.length, puts);
  assert.equal(calls.create.length + calls.delete.length + calls.calories.length + calls.duration.length, 0);
});

test("a persistent 500 is tried five times with waits between, then stops and says so", async () => {
  const calls = install({ putAlways: boom() });
  const sessionId = await seedSettledSession(2);

  const first = await runExportJob(sessionId);
  assert.equal(first.step, "put_sets");
  assert.match(first.error, /^put_sets \(PUT \/activity-service\/activity\/9001\/exerciseSets\): /);
  assert.equal(repo.getSettings().garmin_last_export_status, "failed: garmin_error");

  const total = () => Object.values(calls).reduce((sum, list) => sum + list.length, 0);
  const before = total();
  assert.equal((await runExportJob(sessionId)).skipped, "retry_waiting");
  assert.equal(total(), before, "nothing is sent before the wait is over");

  for (let attempt = 2; attempt <= 5; attempt++) {
    passTheWait(sessionId);
    assert.equal((await runExportJob(sessionId)).ok, false);
    assert.equal(repo.getSessionGarminExportRetry(sessionId).attempts, attempt);
  }
  assert.equal(repo.getSettings().garmin_last_export_status, `stopped: ${TODAY}`);
  assert.equal((await runExportJob(sessionId)).skipped, "retry_stopped");
  assert.equal(calls.create.length, 1);
  const rows = db.prepare(`SELECT COUNT(*) AS n FROM diagnostic_events WHERE kind = 'garmin_export' AND operation LIKE 'skipped:retry%'`).get();
  assert.equal(rows.n, 0);
});

test("a refused sign-in waits without using up a try", async () => {
  const calls = install({ putAlways: Object.assign(new Error("401 unauthorized"), { status: 401 }) });
  const sessionId = await seedSettledSession(2);

  const result = await runExportJob(sessionId);

  assert.equal(result.error_class, "auth");
  assert.equal(calls.put.length, 1, "no recovery calls on a dead sign-in");
  assert.equal(repo.getSessionGarminExportRetry(sessionId).attempts, 0);
  assert.equal((await runExportJob(sessionId)).skipped, "retry_waiting");
});

test("another session landing does not hide the one still owed", async () => {
  const options = { putAlways: boom() };
  install(options);
  const failing = await seedSettledSession(2);
  await runExportJob(failing);
  const failedAt = repo.getSettings().garmin_last_export_attempt_at;

  options.putAlways = null;
  options.createdId = 9003;
  const date = isoDaysAgo(2);
  repo.logSetByName({ exercise: "Back Squat", weight: 185, reps: 5, date });
  const other = repo.getSessionByDate(date);
  repo.finishSession(other.id);
  await drain();
  await runExportJob(other.id);
  assert.ok(repo.getSessionGarminExport(other.id).fingerprint, "the other one landed");

  assert.equal(repo.getSettings().garmin_last_export_status, "failed: garmin_error");
  assert.equal(repo.getSettings().garmin_last_export_attempt_at, failedAt, "the time is the failure's own");

  passTheWait(failing);
  await runExportJob(failing);
  assert.match(repo.getSettings().garmin_last_export_status, /^ok/);
});

test("the retry record is nobody else's business: session reads never carry it", async () => {
  install({ createThrows: Object.assign(new Error("400 bad request"), { status: 400 }) });
  const sessionId = await seedSettledSession(2);
  await exportSessionToGarmin(sessionId);
  assert.equal(repo.getSessionGarminExportRetry(sessionId).attempts, 1);
  assert.equal(repo.getSessionGarminExportRetry(sessionId).create_unconfirmed_at, undefined, "a refusal made nothing");
  assert.equal(repo.getSessionDetail(sessionId).garmin, null);
});

// ---- the sync's side ----------------------------------------------------------------
async function syncWith(activities) {
  setGarminClientForTests(() => ({
    async getActivities() {
      return activities;
    },
    async get() {
      return null;
    },
  }));
  try {
    const result = await syncGarmin({ days: 30, limit: 50, daily: false });
    assert.equal(result.ok, true);
    await drain();
  } finally {
    setGarminClientForTests(null);
  }
}

test("a create whose answer was lost is not repeated before a sync, then adopts the shell the sync found", async () => {
  const calls = install({ createThrows: new Error("Garmin create timed out") });
  const sessionId = await seedSettledSession(2);

  assert.equal((await exportSessionToGarmin(sessionId)).step, "create");
  passTheWait(sessionId);
  assert.equal((await exportSessionToGarmin(sessionId)).skipped, "retry_waiting");
  // Neither a person's resend nor an edit may make a second one.
  repo.resendSessionGarminExport(sessionId);
  repo.logSetByName({ exercise: "Back Squat", weight: 205, reps: 4, date: TODAY });
  assert.equal((await exportSessionToGarmin(sessionId)).skipped, "retry_waiting");
  assert.equal(calls.create.length, 1);

  await syncWith([
    {
      activityId: 9100,
      activityName: cairnShellActivityName("Strength"),
      activityType: { typeKey: "strength_training" },
      startTimeLocal: `${TODAY} 06:30:00`,
      duration: 1800,
    },
  ]);

  assert.equal(calls.create.length, 1, "the shell was there all along");
  assert.equal(calls.put.at(-1).activityId, "9100");
  assert.equal(repo.getSessionGarminExport(sessionId).activity_id, "9100");
  assert.equal(repo.getSessionGarminExportRetry(sessionId), null);
});

test("a sync that read the day and found no shell frees the create", async () => {
  const calls = install({ createThrows: new Error("Garmin create timed out") });
  const sessionId = await seedSettledSession(2);
  await exportSessionToGarmin(sessionId);
  passTheWait(sessionId);

  await syncWith([]);
  assert.equal(calls.create.length, 1, "asked too soon after the create to prove anything");

  db.prepare(
    `UPDATE sessions SET garmin_json = json_set(garmin_json, '$.export_retry.create_unconfirmed_at', ?) WHERE id = ?`
  ).run(new Date(Date.now() - 3600_000).toISOString(), sessionId);
  await syncWith([]);
  assert.equal(calls.create.length, 2);
  assert.equal(repo.getSessionGarminExportRetry(sessionId), null);
});

test("an export that failed before there were retry records goes out with the next sync", async () => {
  const calls = install();
  const date = isoDaysAgo(12);
  repo.logSetByName({ exercise: "Back Squat", weight: 185, reps: 5, date });
  const session = repo.getSessionByDate(date);
  repo.setSettings({ garmin_export_strength: false });
  repo.finishSession(session.id);
  await drain();
  repo.setSettings({ garmin_export_strength: true });
  repo.recordSessionGarminExport(session.id, {
    activity_id: "9001", source: "manual", fingerprint: "", exported_at: `${date}T12:00:00.000Z`, mode: "create", created_ids: ["9001"],
  });

  // One unreadable blob elsewhere in the history must not fail the sync.
  db.prepare(`INSERT INTO sessions (date, finished_at, garmin_json) VALUES (?, datetime('now'), '{oops')`).run(isoDaysAgo(20));

  await syncWith([]);

  assert.deepEqual(calls.put.map((call) => call.activityId), ["9001"]);
  assert.equal(calls.create.length, 0);
  assert.ok(repo.getSessionGarminExport(session.id).fingerprint);
});

test("a create that answers after the job was given up on is remembered, and sends nothing more", async (t) => {
  const { api, calls } = fakeApi();
  let answer;
  let asked;
  const sent = new Promise((resolve) => {
    asked = resolve;
  });
  api.createManualActivity = () => {
    asked();
    return new Promise((resolve) => {
      answer = resolve;
    });
  };
  setGarminStrengthApiForTests(() => api);
  const sessionId = await seedSettledSession(2);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const running = exportSessionToGarmin(sessionId);
  await sent;
  t.mock.timers.tick(90_000);
  const result = await running;
  t.mock.timers.reset();

  assert.equal(result.step, "create");
  assert.equal(result.error_class, "timeout");
  assert.ok(repo.getSessionGarminExportRetry(sessionId).create_unconfirmed_at);

  answer({ activityId: 9001 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(repo.getSessionGarminExport(sessionId).activity_id, "9001");
  assert.equal(repo.getSessionGarminExportRetry(sessionId).create_unconfirmed_at, undefined);
  assert.equal(calls.put.length, 0);
});

test("the live read-back and probe throw what Garmin answered, where the ordinary read says nothing", async () => {
  const asked = [];
  const api = createLiveGarminStrengthApi(async () => ({
    url: { GC_API: "https://garmin.invalid" },
    async get(url) {
      asked.push(url);
      throw Object.assign(new Error("404"), { status: 404 });
    },
  }));
  assert.equal(await api.getExerciseSets("7"), null);
  await assert.rejects(() => api.readBackExerciseSets("7"), { status: 404 });
  await assert.rejects(() => api.getActivity("7"), { status: 404 });
  assert.equal(asked.at(-1), "https://garmin.invalid/activity-service/activity/7");
});

test("Undo of a Garmin merge keeps a create that is still unconfirmed", async () => {
  const sessionId = await seedSettledSession(2);
  const watch = seedWatchActivity("watch-undo", { avg_hr: 120 });
  const snapshot = repo.snapshotGarminReconcileState([{ id: watch.id, date: TODAY }]);
  repo.reconcileGarminStrength(watch.id);
  repo.advanceSessionGarminExportRetry(sessionId, { type: "creating", fingerprint: "f" });

  repo.revertGarminReconcile(snapshot);

  assert.ok(repo.getSessionGarminExportRetry(sessionId).create_unconfirmed_at);
});

test("a failed session edited until nothing maps is no longer owed, on the status line or to a sync", async () => {
  install({ putAlways: boom() });
  const sessionId = await seedSettledSession(2);
  await runExportJob(sessionId);
  assert.match(repo.getSettings().garmin_last_export_status, /^failed/);

  db.prepare(`UPDATE exercises SET garmin_category = NULL, garmin_exercise = NULL, garmin_map_status = 'unmapped'`).run();
  assert.equal((await runExportJob(sessionId)).skipped, "no_mapped_exercises_retracted");

  assert.equal(repo.getSessionGarminExportRetry(sessionId), null);
  assert.equal(repo.getSettings().garmin_last_export_status, "ok: nothing to send");
  assert.deepEqual(repo.sessionsOwedToGarmin("2020-01-01"), []);
});

test("with nothing left to send, a create still unconfirmed keeps its note and nothing else", async () => {
  const calls = install({ createThrows: new Error("Garmin create timed out") });
  const sessionId = await seedSettledSession(2);
  await runExportJob(sessionId);
  const map = db.prepare(`SELECT garmin_category AS c, garmin_exercise AS e FROM exercises`).get();
  db.prepare(`UPDATE exercises SET garmin_category = NULL, garmin_exercise = NULL, garmin_map_status = 'unmapped'`).run();
  await runExportJob(sessionId);

  const kept = repo.getSessionGarminExportRetry(sessionId);
  assert.ok(kept.create_unconfirmed_at);
  assert.equal(kept.last_class, undefined);
  assert.match(repo.getSettings().garmin_last_export_status, /^ok/);

  // The lift maps again before any sync has looked: still no second shell.
  db.prepare(`UPDATE exercises SET garmin_category = ?, garmin_exercise = ?, garmin_map_status = 'mapped'`).run(map.c, map.e);
  assert.equal((await runExportJob(sessionId)).skipped, "retry_waiting");
  assert.equal(calls.create.length, 1);
});

test("a failed status line goes when the write-back is switched off or the sign-in is removed", async () => {
  const off = [{ garmin_export_strength: false }, { garmin_username: "", clear_garmin_password: true }];
  for (const patch of off) {
    repo.setSettings({ garmin_export_strength: true, garmin_username: "athlete@example.com", garmin_password: "secret" });
    recordGarminExportOutcome(1, { ok: false, error: "status 500" });
    repo.setSettings({ enrich_enabled: false });
    assert.match(repo.getSettings().garmin_last_export_status, /^failed/, "an unrelated save leaves it");
    assert.equal(repo.setSettings(patch).garmin_last_export_status, "");
  }
});
