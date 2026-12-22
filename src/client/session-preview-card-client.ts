// @ts-check
// Today's Session before anything has started it. Opening the page never creates a session,
// so until Start or the first log the card is drawn from the read Start would open
// (/daily-session/preview): the composed doses, never the raw plan's. The first real action
// (a set, a skip, a finish, an added lift) prepares that same card before it is sent, through
// the outbox, so the order holds and nothing is lost offline either.
// The prepare plumbing the screen shares (preview read, queue, cache) lives here too.
type SessionPreview = import("../contracts/client-api.js").ClientDailySessionPreview;
type SessionPrepareRequest = import("../contracts/client-api.js").ClientDailySessionPrepareRequest;
type SessionPreviewCardApi = {
  draw(session: any, isToday: boolean): Promise<any>;
  loadAdaptiveSessionPreview(date: string, override: string, trainAnyway: boolean): Promise<SessionPreview | null>;
  queuePrepare(body: SessionPrepareRequest, intent: Record<string, unknown> | null): Promise<string>;
  cachePreparedSession(date: string, response: Record<string, unknown>): void;
  prepareFirst(date: string): Promise<boolean>;
  prepareNow(date: string): Promise<boolean>;
  hushed(clear?: boolean): boolean;
};
declare const CairnSessionPreviewCard: SessionPreviewCardApi;

{
  // One file, one scope: the screen's own state and calls are reached through the globals.
  const todayState = state as TodayState;
  const suggestController = CairnTodaySessionSuggestController as unknown as {
    snapshotRecovery(daily: unknown, request: unknown): { body: Record<string, unknown>; intent: Record<string, unknown> } | null;
    stagedPrepareResponse(input: Record<string, unknown>): Record<string, unknown> | null;
  };

  function adaptiveSessionPreviewPath(date: string, override: string, trainAnyway: boolean): string {
    const params = new URLSearchParams({ date });
    if (override) params.set("override", override);
    if (trainAnyway) params.set("train_anyway", "true");
    return `/daily-session/preview?${params.toString()}`;
  }

  async function loadAdaptiveSessionPreview(date: string, override: string, trainAnyway: boolean): Promise<SessionPreview | null> {
    const value = (await api(adaptiveSessionPreviewPath(date, override, trainAnyway))) as SessionPreview | null;
    const usable =
      !!value &&
      typeof value === "object" &&
      String(value.date || "") === date &&
      value.source === "adaptive_plan" &&
      /^[a-f0-9]{64}$/.test(String(value.input_fingerprint || ""));
    // Kept for an open with no signal; an answered "nothing to preview" is kept as that.
    if (!override && !trainAnyway) swrSet(key(date), usable ? value : null);
    return usable ? value : null;
  }

  // Queue a prepare for replay when Cairn is back; its local id ("" when it could not be queued).
  async function queuePrepare(body: SessionPrepareRequest, intent: Record<string, unknown> | null): Promise<string> {
    const planDay = todayState.plan.find((day) => intent?.plan_day_id != null && Number(day.id) === Number(intent.plan_day_id));
    const recovery = suggestController.snapshotRecovery(intent, { ...body, day_number: body.day_number ?? planDay?.day_number });
    const { expected_input_fingerprint: _reviewed, ...start } = body; // started: a moved preview must not refuse the session their sets wait behind
    const queued = await outboxEnqueue("daily_session_prepare", "/daily-session/prepare", start, {
      prepareIntent: intent,
      retryBody: recovery?.body,
      retryIntent: recovery?.intent,
    });
    return String(queued?.id || "").trim();
  }

  function cachePreparedSession(date: string, response: Record<string, unknown>): void {
    if (response.session) swrSet(`today:session:${date}`, response.session);
    if (response.daily_session) swrSet(`today:daily-session:${date}`, response.daily_session);
    CairnTodayOpenSession.remember(date, response.daily_session, response.session);
    swrInvalidate(`today:aggregate:${date}`);
    swrInvalidate("history:sessions");
  }

  type Drawn = { date: string; body: SessionPrepareRequest; key?: string; stage(localPrepareId: string): Record<string, unknown> | null };
  let drawn: Drawn | null = null;
  let preparing: Promise<unknown> = Promise.resolve();
  let hush = false;

  const key = (date: string): string => `today:session-preview:${date}`;
  const begun = (session: any): boolean =>
    !!(session && (session.daily_session || session.finished_at || session.garmin || session.sets?.length));

  /** The session as Start would open it, for today's unopened card; anything else comes back untouched. */
  async function draw(session: any, isToday: boolean): Promise<any> {
    const date = todayState.logDate;
    drawn = null;
    if (!isToday || begun(session) || todayState.planReveal?.blank) return session;
    const override = todayState.brief?.date === date ? String(todayState.brief?.override || "").trim() : "";
    const trainAnyway = /\btrain anyway\b/i.test(override);
    // A day picked by hand is the plan's own card, except at a recovery week's dose (the kept read).
    const picked = todayState.dayPicked ? Number(todayState.day) : null;
    let preview = (peekCached<SessionPreview>(key(date))?.data as SessionPreview | null) ?? null;
    if (picked == null) {
      try {
        preview = await loadAdaptiveSessionPreview(date, override, trainAnyway);
      } catch {}
    }
    const day =
      picked != null
        ? preview?.eased_days && todayState.plan.find((row) => Number(row.day_number) === picked)
        : preview?.items?.length
          ? todayState.plan.find((row) => Number(row.id) === Number(preview?.plan_day_id))
          : null;
    if (!preview || !day || todayState.logDate !== date) return session;
    const body: SessionPrepareRequest = {
      date,
      ...(picked != null ? { source: "manual_plan" as const, day_number: picked } : { source: "adaptive_plan" as const }),
      constraints: override ? { day_read_override: override } : {},
      provenance: { entry: "pwa" },
      replace: false,
    };
    const stage = (localPrepareId: string) =>
      suggestController.stagedPrepareResponse({
        date,
        request: body as unknown as Record<string, unknown>,
        plan: todayState.plan as Array<Record<string, unknown>>,
        selectedDay: Number(day.day_number),
        preview,
        localPrepareId,
      });
    const card = stage("drawn")?.daily_session as Record<string, unknown> | undefined;
    if (!card) return session;
    drawn = { date, body: trainAnyway ? { ...body, train_anyway: true } : body, stage };
    const { _staged_offline: _staged, _local_prepare_id: _id, ...daily } = card;
    return {
      date,
      sets: [],
      skips: [],
      ...session,
      daily_session:
        picked != null ? daily : { ...daily, title: preview.title, why: preview.why ?? null, est_minutes: preview.est_minutes },
    };
  }

  /** The drawn card for `date`, taken once; null when a session has begun meanwhile. */
  function take(date: string): Drawn | null {
    const held = drawn?.date === date ? drawn : null;
    if (!held) return null;
    drawn = null;
    return begun(peekCached<any>(`today:session:${date}`)?.data) ? null : held;
  }

  /** One prepare at a time: a second tap waits for the first and finds its session there. */
  function inTurn(step: () => Promise<boolean>): Promise<boolean> {
    const turn = preparing.then(step).catch(() => false);
    preparing = turn;
    return turn;
  }

  /** Open the drawn card on the server now. A try whose answer was lost is asked again under its own key. */
  async function prepareDirect(held: Drawn): Promise<boolean> {
    held.key ||= `prepare-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    const response = (await api("/daily-session/prepare", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Idempotency-Key": held.key },
      body: JSON.stringify(held.body),
      acceptErrorBody: true,
      signal: globalThis.AbortSignal?.timeout?.(15000), // the sets behind this wait for it: never forever
    }).catch(() => null)) as Record<string, unknown> | null;
    if (response?.ok === true && response.session && response.daily_session) {
      cachePreparedSession(held.date, response);
      return true;
    }
    if (response) held.key = undefined; // refused: the next try is a new request
    drawn = held;
    return false;
  }

  async function queueDrawn(date: string): Promise<boolean> {
    const held = take(date);
    if (!held) return true;
    const online = typeof navigator === "undefined" || navigator.onLine !== false;
    const intent = held.stage("drawn")?.daily_session as Record<string, unknown>;
    hush = online;
    const id = await queuePrepare(held.body, intent).catch(() => "");
    const staged = id ? held.stage(id) : null;
    if (staged) cachePreparedSession(date, staged);
    if (id) return true;
    // This device could not keep the prepare. The set never goes ahead of its card.
    hush = false;
    drawn = held;
    return online && prepareDirect(held);
  }

  /**
   * Before the first workout write: the card it belongs to goes ahead of it in the same queue.
   * False = the card could be neither kept nor opened, so the write must not be sent either.
   */
  function prepareFirst(date: string): Promise<boolean> {
    return inTurn(() => queueDrawn(date));
  }

  /** Before a direct write that needs the session on the server. False = it is not there. */
  async function prepareNow(date: string): Promise<boolean> {
    const opened = await inTurn(async () => {
      const held = take(date);
      return held ? prepareDirect(held) : true;
    });
    // A set already queued its prepare: the session is there once the queue has gone out.
    const waiting = () => !!peekCached<any>(`today:session:${date}`)?.data?._staged_offline;
    if (opened && waiting()) await flushOutbox();
    return opened && !waiting();
  }

  /** True while the online first log settles by itself: no "waiting to sync" words for it. */
  function hushed(clear = false): boolean {
    const quiet = hush;
    if (clear) hush = false;
    return quiet;
  }

  Object.assign(globalThis, { CairnSessionPreviewCard: { draw, loadAdaptiveSessionPreview, queuePrepare, cachePreparedSession, prepareFirst, prepareNow, hushed } satisfies SessionPreviewCardApi });
}
