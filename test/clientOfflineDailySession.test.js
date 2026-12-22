import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { runApiClientModules } from "./_apiClientModules.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function storage() {
  const data = new Map();
  return {
    get length() {
      return data.size;
    },
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
    key: (index) => [...data.keys()][index] ?? null,
  };
}

function loadClient(sharedStorage) {
  const context = {
    Array,
    Date,
    Error,
    JSON,
    Map,
    Math,
    Number,
    Object,
    Promise,
    Set,
    String,
    encodeURIComponent,
    localStorage: sharedStorage,
    state: { tab: "session" },
    document: { body: { classList: { toggle() {} } } },
  };
  context.globalThis = context;
  runApiClientModules(context);
  vm.runInNewContext(readFileSync(join(root, "public/js/swr-cache.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/today-plan-session-model.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/today-session-suggest-controller.js"), "utf8"), context);
  return context;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function loadOutboxRuntime({ responses }) {
  const sharedStorage = storage();
  const cache = new Map();
  const invalidations = [];
  const requests = [];
  const context = {
    Array,
    Date,
    Error,
    Intl,
    JSON,
    Map,
    Math,
    Number,
    Object,
    Promise,
    Set,
    String,
    encodeURIComponent,
    localStorage: sharedStorage,
    navigator: { onLine: true },
    fetch: async (url, init) => {
      requests.push({ url, init });
      const response = responses.shift();
      if (!response) throw new Error("missing fake response");
      if (typeof response === "function") return response({ url, init });
      return {
        status: response.status,
        headers: { get: () => null },
        json: async () => response.body,
      };
    },
    swrSet: (key, value) => cache.set(key, plain(value)),
    peekCached: (key) => cache.has(key) ? { data: cache.get(key), fresh: true } : null,
    swrInvalidate: (key) => {
      invalidations.push(key);
      if (key.endsWith(":")) {
        for (const cachedKey of [...cache.keys()]) if (cachedKey.startsWith(key)) cache.delete(cachedKey);
      } else cache.delete(key);
    },
    toast() {},
  };
  context.globalThis = context;
  runApiClientModules(context);
  return { context, cache, invalidations, requests };
}

function savedPlanRecovery(date = "2026-06-30") {
  const client = loadClient(storage());
  const accepted = {
    date,
    source: "manual_plan",
    plan_day_id: 22,
    title: "Upper",
    focus: "Push",
    why: "Explicit plan-day override: Day 2.",
    est_minutes: 42,
    constraints: { equipment: ["rack", "bench"], readiness: { shoulder: "easy" } },
    provenance: { entry: "today_launch" },
    items: [{
      position: 0,
      exercise: "Bench",
      sets: 3,
      rep_low: 5,
      rep_high: 8,
      interval: { work_sec: 30, rest_sec: 60 },
    }],
  };
  const request = {
    date,
    source: "manual_plan",
    day_number: 2,
    replace: false,
    constraints: accepted.constraints,
    provenance: accepted.provenance,
  };
  const recovery = client.CairnTodaySessionSuggestController.snapshotRecovery(accepted, request);
  return { accepted, request, recovery };
}

test("offline first workout stages, persists, queues prepare before logs, and replays without identity drift", async () => {
  const sharedStorage = storage();
  const first = loadClient(sharedStorage);
  const box = first.CairnOutbox.createOutbox({ storage: sharedStorage, now: () => 1000 });
  const request = {
    date: "2026-06-30",
    source: "manual_plan",
    day_number: 2,
    replace: false,
    constraints: {},
    provenance: { entry: "pwa" },
  };
  const plan = [
    {
      id: 22,
      day_number: 2,
      name: "Upper",
      focus: "Push",
      items: [{ exercise: "Bench", sets: 3, rep_low: 5, rep_high: 8 }],
    },
  ];

  // This is the openSession transient-failure sequence: exact prepare first,
  // then a locally paired view, then later gym-floor mutations in the same FIFO.
  const prepare = box.enqueue({ kind: "daily_session_prepare", path: "/daily-session/prepare", body: request });
  const staged = first.CairnTodaySessionSuggestController.stagedPrepareResponse({
    date: request.date,
    request,
    plan,
    selectedDay: 2,
    localPrepareId: prepare.id,
  });
  first.swrSet(`today:session:${request.date}`, staged.session);
  first.swrSet(`today:daily-session:${request.date}`, staged.daily_session);
  assert.equal(first.outboxSessionDependency(request.date), prepare.id);
  box.enqueue({
    kind: "set",
    path: "/sets",
    body: { date: request.date, exercise: "Bench", weight: 185, reps: 5, day_number: 2 },
    depends_on: prepare.id,
  });

  assert.deepEqual(
    box.list().map((item) => item.kind),
    ["daily_session_prepare", "set"]
  );
  assert.deepEqual(plain(box.list()[0].body), request, "the queued prepare body is the exact attempted POST");
  assert.equal(box.list()[1].depends_on, prepare.id);
  assert.equal(Object.hasOwn(staged.session, "id"), false);
  assert.equal(Object.hasOwn(staged.daily_session, "id"), false);
  assert.equal(Object.hasOwn(staged.daily_session, "session_id"), false);

  // A cold client over the same localStorage reopens the exact paired staging
  // records without requiring a network read or inventing a server ID.
  const reloaded = loadClient(sharedStorage);
  const cachedSession = reloaded.peekCached(`today:session:${request.date}`).data;
  const cachedDaily = reloaded.peekCached(`today:daily-session:${request.date}`).data;
  const continuation = reloaded.CairnTodaySessionSuggestController.cachedContinuation(
    cachedSession,
    cachedDaily,
    false
  );
  assert.equal(continuation.reused, true);
  assert.equal(continuation.session._local_prepare_id, prepare.id);
  assert.equal(continuation.daily_session._local_prepare_id, prepare.id);

  const replayed = [];
  await box.drain(async (item) => replayed.push({ kind: item.kind, path: item.path, body: plain(item.body) }));
  assert.deepEqual(
    replayed.map((item) => item.kind),
    ["daily_session_prepare", "set"]
  );
  assert.deepEqual(replayed[0], {
    kind: "daily_session_prepare",
    path: "/daily-session/prepare",
    body: request,
  });
  assert.deepEqual(
    plain(continuation.daily_session.items.map((item) => item.exercise)),
    ["Bench"],
    "reload and replay preserve the staged prescription identity"
  );
  assert.equal(box.count(), 0);
});

test("successful runtime prepare replay replaces staged caches with canonical server identity", async () => {
  const date = "2026-06-30";
  const canonicalDaily = { id: 81, session_id: 44, date, source: "manual_plan", status: "active", items: [] };
  const canonicalSession = { id: 44, date, sets: [], daily_session: canonicalDaily };
  const runtime = loadOutboxRuntime({
    responses: [{ status: 200, body: { ok: true, reused: false, daily_session: canonicalDaily, session: canonicalSession } }],
  });
  runtime.cache.set(`today:session:${date}`, { _staged_offline: true, _local_prepare_id: "stale" });
  runtime.cache.set(`today:daily-session:${date}`, { _staged_offline: true, _local_prepare_id: "stale" });
  await runtime.context.outboxEnqueue(
    "daily_session_prepare",
    "/daily-session/prepare",
    { date, source: "manual_plan", day_number: 2, replace: false },
    { prepareIntent: { date, source: "manual_plan", plan_day_id: null, title: null, focus: null, est_minutes: null, items: [] } }
  );

  await runtime.context.flushOutbox();

  assert.equal(runtime.context.CairnOutbox.count(), 0);
  assert.deepEqual(runtime.cache.get(`today:session:${date}`), canonicalSession);
  assert.deepEqual(runtime.cache.get(`today:daily-session:${date}`), canonicalDaily);
  assert.ok(runtime.invalidations.includes("today:session:"));
  assert.ok(runtime.invalidations.includes("today:daily-session:"));
  assert.equal(runtime.requests[0].url, "/api/daily-session/prepare");
  assert.equal(runtime.requests[0].init.headers["X-Idempotency-Key"].length > 0, true);
});

test("an outbox replay never repaints older truth: the replayed set is held and every day copy dropped", async () => {
  const date = "2026-06-30";
  const saved = { id: 311, session_id: 44, date, exercise: "Machine Chest Press", set_number: 1, weight: 90, reps: 10, rir: null, duration_sec: null };
  const runtime = loadOutboxRuntime({ responses: [{ status: 200, body: saved }] });
  vm.runInNewContext(readFileSync(join(root, "public/js/session-set-ledger.js"), "utf8"), runtime.context);
  const repaints = [];
  runtime.context.state = { tab: "session", logDate: date };
  runtime.context.renderSession = (opts) => repaints.push(opts ?? null);
  runtime.cache.set(`today:aggregate:${date}`, { session: { id: 44, date, sets: [] } });
  await runtime.context.outboxEnqueue("set", "/sets", { exercise: "Machine Chest Press", weight: 90, reps: 10, date }, { sessionDate: date });

  await runtime.context.flushOutbox();

  assert.equal(runtime.context.CairnOutbox.count(), 0);
  assert.ok(runtime.invalidations.includes("today:aggregate:"), "the day's aggregate copy predates the replay");
  assert.equal(runtime.cache.has(`today:aggregate:${date}`), false);
  assert.equal(repaints.length, 1, "the session repaints once, through its (gated) global");
  // Whatever that repaint reads, the replayed set is on it — the off-plan lift included.
  const merged = runtime.context.CairnSessionSetLedger.merge({ id: 44, date, sets: [] }, { logDate: date });
  assert.deepEqual(plain(merged.sets.map((set) => [set.id, set.exercise])), [[311, "Machine Chest Press"]]);
});

test("offline agent suggestion reconciles against its canonical job context without false drift", async () => {
  const date = "2026-06-30";
  const constraints = { minutes: 35, equipment: "barbell", constraints: "easy shoulder" };
  const provenance = {
    verification: "verified_agent_job",
    operation: "session_suggest",
    agent_job_id: 145,
    agent: "codex",
    tried: [{ agent: "codex", ok: true }],
    verified: { sources: 2 },
  };
  const stagedDaily = {
    date,
    source: "agent_suggest",
    plan_day_id: null,
    title: "Coach session",
    focus: "Posterior chain",
    why: "Matches today's constraints.",
    est_minutes: 35,
    constraints,
    provenance,
    items: [{ position: 0, exercise: "Deadlift", sets: 3, rep_low: 4, rep_high: 6 }],
  };
  const canonicalDaily = {
    ...stagedDaily,
    id: 82,
    session_id: 45,
    status: "active",
    constraints: { constraints: "easy shoulder", equipment: "barbell", minutes: 35 },
    provenance: {
      server_trace: "canonical",
      verified: { sources: 2 },
      tried: [{ ok: true, agent: "codex" }],
      agent: "codex",
      agent_job_id: 145,
      operation: "session_suggest",
      verification: "verified_agent_job",
    },
  };
  const canonicalSession = { id: 45, date, sets: [], daily_session: canonicalDaily };
  const runtime = loadOutboxRuntime({
    responses: [{ status: 200, body: { ok: true, daily_session: canonicalDaily, session: canonicalSession } }],
  });
  await runtime.context.outboxEnqueue(
    "daily_session_prepare",
    "/daily-session/prepare",
    {
      date,
      source: "agent_suggest",
      agent_job_id: 145,
      constraints,
      provenance,
      replace: true,
    },
    { prepareIntent: stagedDaily },
  );

  await runtime.context.flushOutbox();

  assert.equal(runtime.context.CairnOutbox.count(), 0);
  assert.deepEqual(runtime.cache.get(`today:daily-session:${date}`), canonicalDaily);
  assert.deepEqual(JSON.parse(runtime.requests[0].init.body), {
    date,
    source: "agent_suggest",
    agent_job_id: 145,
    constraints,
    provenance,
    replace: true,
  });
});

test("runtime permanent prepare rejection remains a non-discardable dependency barrier until retry succeeds", async () => {
  const date = "2026-06-30";
  const canonicalDaily = { id: 91, session_id: 54, date, source: "manual_plan", status: "active", items: [] };
  const canonicalSession = { id: 54, date, sets: [], daily_session: canonicalDaily };
  let resolveRetry;
  const responses = [
    { status: 409, body: { ok: false, error: "daily session is locked" } },
    () => new Promise((resolve) => {
      resolveRetry = () => resolve({
        status: 200,
        headers: { get: () => null },
        json: async () => ({ ok: true, daily_session: canonicalDaily, session: canonicalSession }),
      });
    }),
    { status: 200, body: { id: 101, session_id: 54, date, exercise: "Bench", reps: 5 } },
  ];
  const runtime = loadOutboxRuntime({ responses });
  const prepare = await runtime.context.outboxEnqueue(
    "daily_session_prepare",
    "/daily-session/prepare",
    { date, source: "manual_plan", day_number: 2, replace: false },
    { prepareIntent: { date, source: "manual_plan", plan_day_id: null, title: null, focus: null, est_minutes: null, items: [] } }
  );
  await runtime.context.outboxEnqueue(
    "set",
    "/sets",
    { date, exercise: "Bench", reps: 5 },
    { dependsOn: prepare.id }
  );
  const stagedDaily = {
    _staged_offline: true,
    _local_prepare_id: prepare.id,
    date,
    source: "manual_plan",
    status: "active",
    items: [],
  };
  runtime.cache.set(`today:session:${date}`, {
    _staged_offline: true,
    _local_prepare_id: prepare.id,
    date,
    daily_session: stagedDaily,
  });
  runtime.cache.set(`today:daily-session:${date}`, stagedDaily);

  await runtime.context.flushOutbox();
  assert.deepEqual(runtime.requests.map((request) => request.url), ["/api/daily-session/prepare"]);
  assert.equal(runtime.context.CairnOutbox.list()[0].state, "needs_attention");
  assert.equal(await runtime.context.CairnOutbox.discard(prepare.id), false);
  assert.equal(runtime.context.CairnOutbox.count(), 2);

  const retrying = runtime.context.CairnOutbox.retry(prepare.id);
  for (let i = 0; i < 12 && runtime.context.CairnOutbox.list()[0].id === prepare.id; i++) {
    await Promise.resolve();
  }
  const rekeyed = runtime.context.CairnOutbox.list()[0];
  assert.notEqual(rekeyed.id, prepare.id);
  assert.equal(runtime.cache.get(`today:session:${date}`)._local_prepare_id, rekeyed.id);
  assert.equal(runtime.cache.get(`today:session:${date}`).daily_session._local_prepare_id, rekeyed.id);
  assert.equal(runtime.cache.get(`today:daily-session:${date}`)._local_prepare_id, rekeyed.id);
  assert.equal(runtime.context.CairnOutbox.list()[1].depends_on, rekeyed.id);
  for (let i = 0; i < 12 && typeof resolveRetry !== "function"; i++) await Promise.resolve();
  resolveRetry();
  await retrying;
  assert.deepEqual(runtime.requests.map((request) => request.url), [
    "/api/daily-session/prepare",
    "/api/daily-session/prepare",
    "/api/sets",
  ]);
  assert.equal(JSON.parse(runtime.requests[0].init.body).replace, false);
  assert.equal(JSON.parse(runtime.requests[1].init.body).replace, true, "Use saved session promotes explicit replacement");
  assert.notEqual(
    runtime.requests[1].init.headers["X-Idempotency-Key"],
    runtime.requests[0].init.headers["X-Idempotency-Key"],
    "explicit recovery uses a fresh idempotency identity",
  );
  assert.equal(runtime.context.CairnOutbox.count(), 0);
});

test("canonical replay drift is marked for attention before dependent logs can attach", async () => {
  const date = "2026-06-30";
  const returnedDaily = {
    id: 92,
    session_id: 55,
    date,
    source: "manual_plan",
    status: "active",
    plan_day_id: 22,
    title: "Upper",
    focus: "Push",
    est_minutes: null,
    items: [{ position: 0, exercise: "Incline Bench", sets: 3, rep_low: 5, rep_high: 8 }],
  };
  const runtime = loadOutboxRuntime({
    responses: [{ status: 200, body: { ok: true, daily_session: returnedDaily, session: { id: 55, date } } }],
  });
  const prepare = await runtime.context.outboxEnqueue(
    "daily_session_prepare",
    "/daily-session/prepare",
    { date, source: "manual_plan", day_number: 2, replace: false },
    {
      prepareIntent: {
        date,
        source: "manual_plan",
        plan_day_id: 22,
        title: "Upper",
        focus: "Push",
        est_minutes: null,
        items: [{ position: 0, exercise: "Bench", sets: 3, rep_low: 5, rep_high: 8 }],
      },
    }
  );
  await runtime.context.outboxEnqueue(
    "set",
    "/sets",
    { date, exercise: "Bench", reps: 5 },
    { dependsOn: prepare.id }
  );

  await runtime.context.flushOutbox();

  assert.deepEqual(runtime.requests.map((request) => request.url), ["/api/daily-session/prepare"]);
  assert.equal(runtime.context.CairnOutbox.list()[0].state, "needs_attention");
  assert.equal(runtime.context.CairnOutbox.count(), 2);
});

test("queued adaptive fingerprint drift becomes attention and keeps dependent writes behind the barrier", async () => {
  const date = "2026-06-30";
  const fingerprint = "a".repeat(64);
  const runtime = loadOutboxRuntime({
    responses: [{
      status: 409,
      body: {
        ok: false,
        code: "daily_session_preview_stale",
        error: "Today’s session changed.",
        preview: { date, source: "adaptive_plan", input_fingerprint: "b".repeat(64) },
      },
    }],
  });
  const prepare = await runtime.context.outboxEnqueue(
    "daily_session_prepare",
    "/daily-session/prepare",
    { date, source: "adaptive_plan", expected_input_fingerprint: fingerprint, replace: false },
    {
      prepareIntent: {
        date,
        source: "adaptive_plan",
        plan_day_id: 22,
        title: "Upper",
        focus: "Push",
        est_minutes: 40,
        items: [{ position: 0, exercise: "Bench", sets: 3, rep_low: 5, rep_high: 8 }],
      },
    },
  );
  await runtime.context.outboxEnqueue(
    "set",
    "/sets",
    { date, exercise: "Bench", reps: 5 },
    { dependsOn: prepare.id },
  );

  await runtime.context.flushOutbox();
  await runtime.context.flushOutbox();

  assert.deepEqual(runtime.requests.map((request) => request.url), ["/api/daily-session/prepare"]);
  const queued = runtime.context.CairnOutbox.list();
  assert.equal(queued[0].state, "needs_attention");
  assert.equal(queued[0].failure_status, 409);
  assert.equal(queued[1].depends_on, queued[0].id);
  assert.equal(queued[1].state, undefined);
});

for (const source of ["adaptive_plan", "manual_plan"]) {
  test(`an offline ${source} start composed at other doses on the server still releases every set`, async () => {
    const date = "2026-06-30";
    const lift = { position: 0, exercise: "Bench", sets: 3, rep_low: 5, rep_high: 8, target_weight: 150 };
    const daily = { date, source, plan_day_id: 22, title: "Upper", focus: "Push", est_minutes: null };
    const composed = { ...daily, id: 92, session_id: 55, est_minutes: 25, items: [{ ...lift, sets: 2, target_weight: 120, note: null }] };
    const runtime = loadOutboxRuntime({
      responses: [
        { status: 200, body: { ok: true, daily_session: composed, session: { id: 55, date } } },
        { status: 200, body: { id: 101, session_id: 55, date, exercise: "Bench", reps: 5 } },
        { status: 200, body: { id: 102, session_id: 55, date, exercise: "Bench", reps: 6 } },
      ],
    });
    const prepare = await runtime.context.outboxEnqueue(
      "daily_session_prepare",
      "/daily-session/prepare",
      { date, source, replace: false },
      { prepareIntent: { ...daily, items: [lift] } },
    );
    for (const reps of [5, 6])
      await runtime.context.outboxEnqueue("set", "/sets", { date, exercise: "Bench", reps }, { dependsOn: prepare.id });
    await runtime.context.flushOutbox();
    assert.deepEqual(runtime.requests.map((r) => r.url), ["/api/daily-session/prepare", "/api/sets", "/api/sets"]);
    assert.deepEqual(runtime.requests.slice(1).map((r) => JSON.parse(r.init.body).reps), [5, 6], "in the order they were lifted");
    assert.equal(runtime.context.CairnOutbox.count(), 0);
  });
}

test("a day recomposed to other lifts while offline keeps the card the sets were lifted from", async () => {
  const date = "2026-06-30";
  const client = loadClient(storage());
  const accepted = {
    date, source: "adaptive_plan", plan_day_id: 22, title: "Pull", focus: "Back", why: null, est_minutes: null,
    constraints: {}, provenance: { entry: "brief_start" },
    items: [{ position: 0, exercise: "Row", sets: 2, rep_low: 8, rep_high: 10, target_weight: 110 }],
  };
  const request = { date, source: "adaptive_plan", replace: false, constraints: {}, provenance: { entry: "brief_start" } };
  const recovery = client.CairnTodaySessionSuggestController.snapshotRecovery(accepted, request);
  const other = { ...accepted, id: 92, session_id: 55, plan_day_id: 21, title: "Lower", items: [{ position: 0, exercise: "Squat", sets: 2 }] };
  const kept = { ...plain(recovery.intent), id: 93, session_id: 56, status: "active" };
  const runtime = loadOutboxRuntime({
    responses: [
      { status: 200, body: { ok: true, daily_session: other, session: { id: 55, date } } },
      { status: 200, body: { ok: true, daily_session: kept, session: { id: 56, date } } },
      { status: 200, body: { id: 101, session_id: 56, date, exercise: "Row", reps: 8 } },
      { status: 200, body: { id: 102, session_id: 56, date, exercise: "Row", reps: 9 } },
    ],
  });
  const prepare = await runtime.context.outboxEnqueue("daily_session_prepare", "/daily-session/prepare", request, {
    prepareIntent: accepted,
    retryBody: recovery.body,
    retryIntent: recovery.intent,
  });
  for (const reps of [8, 9])
    await runtime.context.outboxEnqueue("set", "/sets", { date, exercise: "Row", reps }, { dependsOn: prepare.id });
  await runtime.context.flushOutbox();
  const sent = runtime.requests.map((r) => [r.url, JSON.parse(r.init.body)]);
  assert.deepEqual(sent.map(([url]) => url), ["/api/daily-session/prepare", "/api/daily-session/prepare", "/api/sets", "/api/sets"]);
  assert.equal(sent[1][1].source, "athlete_override");
  assert.equal(sent[1][1].session.items[0].exercise, "Row");
  assert.notEqual(runtime.requests[1].init.headers["X-Idempotency-Key"], runtime.requests[0].init.headers["X-Idempotency-Key"]);
  assert.deepEqual([sent[2][1].reps, sent[3][1].reps], [8, 9]);
  assert.equal(runtime.context.CairnOutbox.count(), 0);
});

test("weekly-plan drift retries with the immutable saved composition and then releases its dependent log", async () => {
  const date = "2026-06-30";
  const { accepted, request, recovery } = savedPlanRecovery(date);
  const driftedDaily = {
    ...accepted,
    id: 92,
    session_id: 55,
    items: [{ ...accepted.items[0], exercise: "Incline Bench" }],
  };
  const recoveredDaily = {
    id: 93,
    session_id: 56,
    date,
    source: "athlete_override",
    status: "active",
    plan_day_id: null,
    title: "Upper",
    focus: "Push",
    why: "Explicit plan-day override: Day 2.",
    est_minutes: 42,
    items: [{
      position: 0,
      exercise: "Bench",
      sets: 3,
      rep_low: 5,
      rep_high: 8,
      interval: { rest_sec: 60, work_sec: 30 },
    }],
    constraints: { readiness: { shoulder: "easy" }, equipment: ["rack", "bench"] },
    provenance: {
      ...plain(recovery.intent.provenance),
      server_received_at: "2026-06-30T12:00:00Z",
    },
  };
  const runtime = loadOutboxRuntime({
    responses: [
      { status: 200, body: { ok: true, daily_session: driftedDaily, session: { id: 55, date } } },
      { status: 200, body: { ok: true, daily_session: recoveredDaily, session: { id: 56, date } } },
      { status: 200, body: { id: 101, session_id: 56, date, exercise: "Bench", reps: 5 } },
    ],
  });
  const prepare = await runtime.context.outboxEnqueue(
    "daily_session_prepare",
    "/daily-session/prepare",
    request,
    { prepareIntent: accepted, retryBody: recovery.body, retryIntent: recovery.intent },
  );
  await runtime.context.outboxEnqueue(
    "set",
    "/sets",
    { date, exercise: "Bench", reps: 5 },
    { dependsOn: prepare.id },
  );

  await runtime.context.flushOutbox();
  assert.equal(runtime.context.CairnOutbox.list()[0].state, "needs_attention");
  assert.deepEqual(runtime.requests.map((row) => row.url), ["/api/daily-session/prepare"]);

  await runtime.context.CairnOutbox.retry(prepare.id);

  assert.deepEqual(runtime.requests.map((row) => row.url), [
    "/api/daily-session/prepare",
    "/api/daily-session/prepare",
    "/api/sets",
  ]);
  assert.deepEqual(JSON.parse(runtime.requests[0].init.body), request, "ordinary replay stays replace:false");
  assert.deepEqual(JSON.parse(runtime.requests[1].init.body), plain(recovery.body));
  assert.equal(JSON.parse(runtime.requests[1].init.body).source, "athlete_override");
  assert.equal(JSON.parse(runtime.requests[1].init.body).replace, true);
  assert.equal(runtime.context.CairnOutbox.count(), 0);
});

test("a started-session conflict keeps immutable recovery and dependent logs locked for attention", async () => {
  const date = "2026-06-30";
  const { accepted, request, recovery } = savedPlanRecovery(date);
  const driftedDaily = {
    ...accepted,
    id: 94,
    session_id: 57,
    items: [{ ...accepted.items[0], exercise: "Incline Bench" }],
  };
  const runtime = loadOutboxRuntime({
    responses: [
      { status: 200, body: { ok: true, daily_session: driftedDaily, session: { id: 57, date } } },
      { status: 409, body: { ok: false, error: "daily session is locked" } },
    ],
  });
  const prepare = await runtime.context.outboxEnqueue(
    "daily_session_prepare",
    "/daily-session/prepare",
    request,
    { prepareIntent: accepted, retryBody: recovery.body, retryIntent: recovery.intent },
  );
  await runtime.context.outboxEnqueue(
    "set",
    "/sets",
    { date, exercise: "Bench", reps: 5 },
    { dependsOn: prepare.id },
  );

  await runtime.context.flushOutbox();
  await runtime.context.CairnOutbox.retry(prepare.id);

  const queued = runtime.context.CairnOutbox.list();
  assert.deepEqual(runtime.requests.map((row) => row.url), [
    "/api/daily-session/prepare",
    "/api/daily-session/prepare",
  ]);
  assert.deepEqual(JSON.parse(runtime.requests[1].init.body), plain(recovery.body));
  assert.equal(queued.length, 2);
  assert.equal(queued[0].state, "needs_attention");
  assert.equal(queued[1].depends_on, queued[0].id);
  assert.equal(queued[1].kind, "set");
});

test("canonical replay refuses drift in promised constraints or stable provenance", async () => {
  const date = "2026-06-30";
  for (const [label, expectedContext, actualContext] of [
    [
      "constraints",
      { constraints: { equipment: ["rack"], readiness: { shoulder: "easy" } } },
      { constraints: { readiness: { shoulder: "hard" }, equipment: ["rack"] } },
    ],
    [
      "provenance",
      { provenance: { entry: "offline_snapshot_recovery", recovered_from_source: "manual_plan" } },
      { provenance: { recovered_from_source: "adaptive_plan", entry: "offline_snapshot_recovery", server_field: true } },
    ],
  ]) {
    const daily = {
      id: 95,
      session_id: 58,
      date,
      source: "athlete_override",
      plan_day_id: null,
      title: "Saved",
      focus: null,
      why: null,
      est_minutes: null,
      items: [],
      ...actualContext,
    };
    const runtime = loadOutboxRuntime({
      responses: [{ status: 200, body: { ok: true, daily_session: daily, session: { id: 58, date } } }],
    });
    await runtime.context.outboxEnqueue(
      "daily_session_prepare",
      "/daily-session/prepare",
      { date, source: "athlete_override", replace: true, session: { name: "Saved", items: [] } },
      {
        prepareIntent: {
          date,
          source: "athlete_override",
          plan_day_id: null,
          title: "Saved",
          focus: null,
          why: null,
          est_minutes: null,
          items: [],
          ...expectedContext,
        },
      },
    );

    await runtime.context.flushOutbox();
    assert.equal(runtime.context.CairnOutbox.list()[0].state, "needs_attention", label);
  }
});

test("cached assertion replay blocks dependents when the server active composition changed", async () => {
  const date = "2026-06-30";
  const expectedDaily = {
    id: 81,
    session_id: 44,
    date,
    source: "manual_plan",
    status: "active",
    plan_day_id: 22,
    title: "Upper",
    focus: "Push",
    est_minutes: 45,
    items: [{ position: 0, exercise: "Bench", sets: 3 }],
  };
  const changedDaily = { ...expectedDaily, id: 82, session_id: 45, title: "Changed elsewhere" };
  const runtime = loadOutboxRuntime({
    responses: [{
      status: 200,
      body: { ok: true, daily_session: changedDaily, session: { id: 45, date, daily_session: changedDaily } },
    }],
  });
  const prepare = await runtime.context.outboxEnqueue(
    "daily_session_prepare",
    "/daily-session/prepare",
    { date, expected_active_id: 81 },
    { prepareIntent: expectedDaily },
  );
  await runtime.context.outboxEnqueue(
    "set",
    "/sets",
    { date, exercise: "Bench", reps: 5 },
    { dependsOn: prepare.id },
  );

  await runtime.context.flushOutbox();

  assert.deepEqual(runtime.requests.map((request) => request.url), ["/api/daily-session/prepare"]);
  assert.deepEqual(JSON.parse(runtime.requests[0].init.body), { date, expected_active_id: 81 });
  assert.equal(runtime.context.CairnOutbox.list()[0].state, "needs_attention");
  assert.equal(runtime.context.CairnOutbox.list()[1].kind, "set");
});

test("discarding a staged prepare clears only its matching SWR pair", async () => {
  const date = "2026-06-30";
  const otherDate = "2026-07-01";
  const runtime = loadOutboxRuntime({ responses: [] });
  const prepare = await runtime.context.outboxEnqueue(
    "daily_session_prepare",
    "/daily-session/prepare",
    { date, source: "athlete_override", replace: false, session: { name: "Open", items: [] } },
    { prepareIntent: { date, source: "athlete_override", plan_day_id: null, title: "Open", focus: null, why: null, est_minutes: null, items: [] } },
  );
  const daily = { _staged_offline: true, _local_prepare_id: prepare.id, date, status: "active", items: [] };
  runtime.cache.set(`today:session:${date}`, {
    _staged_offline: true,
    _local_prepare_id: prepare.id,
    date,
    daily_session: daily,
  });
  runtime.cache.set(`today:daily-session:${date}`, daily);
  runtime.cache.set(`today:session:${otherDate}`, { id: 99, date: otherDate });
  const set = await runtime.context.outboxEnqueue(
    "set",
    "/sets",
    { date, exercise: "Bench", reps: 5 },
    { dependsOn: prepare.id },
  );

  assert.equal(await runtime.context.CairnOutbox.discard(prepare.id), false);
  assert.equal(runtime.cache.has(`today:session:${date}`), true);
  assert.equal(await runtime.context.CairnOutbox.discard(set.id), true);
  assert.equal(await runtime.context.CairnOutbox.discard(prepare.id), true);

  assert.equal(runtime.cache.has(`today:session:${date}`), false);
  assert.equal(runtime.cache.has(`today:daily-session:${date}`), false);
  assert.deepEqual(runtime.cache.get(`today:session:${otherDate}`), { id: 99, date: otherDate });
});

test("phantom staged cache is refused and cleared when its prerequisite disappeared", () => {
  const date = "2026-06-30";
  const runtime = loadOutboxRuntime({ responses: [] });
  const daily = { _staged_offline: true, _local_prepare_id: "missing", date, status: "active", items: [] };
  runtime.cache.set(`today:session:${date}`, {
    _staged_offline: true,
    _local_prepare_id: "missing",
    date,
    daily_session: daily,
  });
  runtime.cache.set(`today:daily-session:${date}`, daily);

  assert.deepEqual(
    plain(runtime.context.outboxSessionPrerequisite(date)),
    { status: "blocked", id: null, reason: "phantom" },
  );
  assert.equal(runtime.cache.has(`today:session:${date}`), false);
  assert.equal(runtime.cache.has(`today:daily-session:${date}`), false);
  assert.deepEqual(
    plain(runtime.context.outboxSessionPrerequisite(date)),
    { status: "blocked", id: null, reason: "phantom" },
    "the still-mounted stale surface remains blocked after cache cleanup",
  );
  runtime.context.outboxResolveSessionPrerequisite(date);
  assert.deepEqual(plain(runtime.context.outboxSessionPrerequisite(date)), { status: "none", id: null });
});

// The gym-floor path end to end, over the real SWR cache, queue and drain: only the
// network and the DOM are missing.
function loadGymPhone(sharedStorage, server) {
  const context = {
    Array, Date, Error, Intl, JSON, Map, Math, Number, Object, Promise, Set, String, encodeURIComponent,
    localStorage: sharedStorage,
    navigator: { onLine: false },
    state: { tab: "session", logDate: server.date },
    fetch: (url, init) => server.fetch(url, init),
    toast() {},
  };
  context.globalThis = context;
  runApiClientModules(context);
  for (const file of ["swr-cache.js", "session-set-ledger.js", "today-plan-session-model.js", "today-session-suggest-controller.js", "today-session-set-model.js"])
    vm.runInNewContext(readFileSync(join(root, "public/js", file), "utf8"), context);
  // Exactly what the Log tap does: invalidate first, then the write.
  context.logSet = (weight, reps) => {
    context.CairnTodaySessionSetModel.invalidateSetTruth({
      state: context.state,
      invalidate: context.swrInvalidate,
      invalidateTodayProgression() {},
    });
    return context.runSessionMutation(
      { date: server.date, kind: "set", path: "/sets", body: { date: server.date, exercise: "Row", weight, reps }, identity: { sessionId: 44 } },
      () => {
        throw new Error("an offline set is never sent past its prepare");
      },
    );
  };
  return context;
}

function gymServer(date, prepareReply) {
  const requests = [];
  return {
    date,
    requests,
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      requests.push({ url, body, key: init.headers["X-Idempotency-Key"] });
      const reply = url.endsWith("/prepare") ? prepareReply(body) : { status: 200, body: { id: 100 + requests.length, session_id: 44, ...body } };
      return { status: reply.status, headers: { get: () => null }, json: async () => reply.body };
    },
  };
}

async function stageCachedSession(phone, date) {
  const daily = { id: 81, session_id: 44, date, source: "adaptive_plan", status: "active", title: "Pull", items: [{ position: 0, exercise: "Row", sets: 2 }] };
  const session = { id: 44, date, sets: [], daily_session: daily };
  const prepare = await phone.outboxEnqueue("daily_session_prepare", "/daily-session/prepare", { date, expected_active_id: 81 }, { prepareIntent: daily });
  const staged = phone.CairnTodaySessionSuggestController.stageCachedContinuation({ session, daily_session: daily }, prepare.id);
  phone.swrSet(`today:session:${date}`, staged.session);
  phone.swrSet(`today:daily-session:${date}`, staged.daily_session);
  return { prepare, daily, session };
}

test("offline: leave, return, log three sets, undo one, re-log it corrected, reload, reconnect", async () => {
  const date = "2026-06-30";
  const store = storage();
  let daily;
  const server = gymServer(date, () => ({
    status: 200,
    // The note was reworded meanwhile: the id is the assertion, so nothing parks.
    body: { ok: true, reused: true, daily_session: { ...daily, items: [{ ...daily.items[0], note: "reworded" }] }, session: { id: 44, date, sets: [], daily_session: daily } },
  }));
  const phone = loadGymPhone(store, server);
  const stage = await stageCachedSession(phone, date);
  daily = stage.daily;

  const first = await phone.logSet(100, 8);
  const second = await phone.logSet(100, 80);
  const third = await phone.logSet(105, 6);
  for (const result of [first, second, third]) {
    assert.equal(result.status, "queued");
    assert.equal(result.item.depends_on, stage.prepare.id);
  }
  assert.equal(await phone.CairnOutbox.withdraw(second.item.id), true, "the mistyped set comes back out");
  const corrected = await phone.logSet(100, 8);
  assert.equal(await phone.CairnOutbox.withdraw(third.item.id), true, "Undo");
  assert.equal(await phone.CairnOutbox.withdraw(third.item.id), false, "a second Undo finds nothing");

  // The app is killed and reopened with no network: a fresh page over the same storage.
  const reopened = loadGymPhone(store, server);
  assert.equal(reopened.peekCached(`today:session:${date}`)?.data?._local_prepare_id, stage.prepare.id, "the staged session outlives every set's invalidation");
  assert.deepEqual(plain(reopened.CairnSessionSetLedger.undeliveredSets(date).map((item) => item.id)), [first.item.id, corrected.item.id]);
  const last = await reopened.logSet(110, 5);
  assert.equal(last.status, "queued");
  assert.equal(server.requests.length, 0);

  reopened.navigator.onLine = true;
  await reopened.flushOutbox();
  assert.deepEqual(server.requests.map((r) => [r.url, r.key, r.body.weight ?? null, r.body.reps ?? null]), [
    ["/api/daily-session/prepare", stage.prepare.id, null, null],
    ["/api/sets", first.item.id, 100, 8],
    ["/api/sets", corrected.item.id, 100, 8],
    ["/api/sets", last.item.id, 110, 5],
  ]);
  assert.equal(reopened.CairnOutbox.count(), 0);
  assert.equal(reopened.peekCached(`today:session:${date}`)?.data?._staged_offline, undefined, "server truth took over");
});

test("offline sets land in the day's session when another device moved it on meanwhile", async () => {
  const date = "2026-06-30";
  const server = gymServer(date, () => ({
    status: 409,
    body: { ok: false, code: "daily_session_active_changed", owner: { session_id: 44, daily_session_id: 82 } },
  }));
  const phone = loadGymPhone(storage(), server);
  await stageCachedSession(phone, date);
  const set = await phone.logSet(100, 8);
  phone.navigator.onLine = true;
  await phone.flushOutbox();
  assert.deepEqual(server.requests.map((r) => r.url), ["/api/daily-session/prepare", "/api/sets"]);
  assert.equal(server.requests[1].key, set.item.id);
  assert.equal(phone.CairnOutbox.count(), 0, "nothing parked, nothing lost");
});

test("a set waits behind a prepare that needs attention, and a vanished prepare never refuses one", async () => {
  const date = "2026-06-30";
  const server = gymServer(date, () => ({ status: 422, body: { ok: false, error: "bad" } }));
  const phone = loadGymPhone(storage(), server);
  const { prepare } = await stageCachedSession(phone, date);
  phone.navigator.onLine = true;
  await phone.flushOutbox();
  assert.equal(phone.CairnOutbox.list()[0].state, "needs_attention");
  const held = await phone.logSet(100, 8);
  assert.equal(held.status, "queued");
  assert.equal(held.item.depends_on, prepare.id);
  await phone.flushOutbox();
  assert.equal(server.requests.length, 1, "it never overtakes the barrier");
  assert.equal(phone.CairnOutbox.reviewItems().length, 2, "and the athlete can see it");

  const other = loadGymPhone(storage(), server);
  const gone = await stageCachedSession(other, date);
  await other.CairnOutbox.discard(gone.prepare.id);
  let sent = 0;
  const direct = await other.runSessionMutation(
    { date, kind: "set", path: "/sets", body: { date, exercise: "Row", reps: 5 } },
    async () => ({ id: ++sent }),
  );
  assert.equal(direct.status, "sent");
  assert.equal(sent, 1);
});
