// @ts-check
// Today session set model helpers: request payloads, response guards, and shared invalidation.

type TodaySessionSetPayloadResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; message: string; focus?: () => void };
type TodaySessionIdState = ClientTodaySessionControllerDeps["state"] & { sessionIdsByDate?: Record<string, string> };
type TodayLastSetData = { weight?: unknown; reps?: unknown; duration_sec?: unknown; date?: unknown } | null | undefined;
type TodayLastSetTextOpts = { perSide?: boolean; fromSession?: boolean };

type TodaySessionSetModelApi = {
  responseRecord(value: unknown): Record<string, unknown>;
  rememberMutationSessionId(deps: Pick<ClientTodaySessionControllerDeps, "state">, date: string, value: unknown): string | null;
  rememberFullSessionId(deps: Pick<ClientTodaySessionControllerDeps, "state">, date: string, value: unknown): string | null;
  sessionPathId(session: Record<string, unknown>, deps: Pick<ClientTodaySessionControllerDeps, "state">, date: string): string | null;
  cacheSessionTruth(deps: ClientTodaySessionControllerDeps, date: string, value: unknown): boolean;
  invalidateSessionTruth(deps: ClientTodaySessionControllerDeps): void;
  invalidateSetTruth(deps: ClientTodaySessionControllerDeps): void;
  logPayloadFromRow(row: HTMLElement, deps: ClientTodaySessionControllerDeps): TodaySessionSetPayloadResult;
  lastSetScore(weight: unknown, reps: unknown, durationSec: unknown): number;
  lastSetLineText(lastSet: TodayLastSetData, deps: ClientTodaySessionControllerDeps, opts?: TodayLastSetTextOpts): string;
  currentSetScoreFromRow(row: HTMLElement, deps: Pick<ClientTodaySessionControllerDeps, "parseDur">): number | null;
  wireLastSetLine(
    row: Element | null | undefined,
    lastSet: TodayLastSetData,
    deps: Pick<ClientTodaySessionControllerDeps, "parseDur"> & { fmtDur?(seconds: number): string },
  ): void;
  weightCheckLine(kind: unknown, weight: unknown): string | null;
  showWeightCheck(card: HTMLElement | null, result: Record<string, unknown>): void;
};

(() => {
  function responseRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  }

  function validSessionId(value: unknown): string | null {
    const candidate = String(value ?? "").trim();
    return /^[1-9]\d*$/.test(candidate) ? candidate : null;
  }

  function responseMatchesDate(value: Record<string, unknown>, date: string): boolean {
    return value.date == null || String(value.date) === date;
  }

  function rememberId(deps: Pick<ClientTodaySessionControllerDeps, "state">, date: string, idValue: unknown): string | null {
    const id = validSessionId(idValue);
    if (!id) return null;
    const state = deps.state as TodaySessionIdState;
    (state.sessionIdsByDate ??= {})[date] = id;
    return id;
  }

  // Mutation responses use `session_id`; their `id` is the logged-set ID. Never infer one from the other.
  function rememberMutationSessionId(deps: Pick<ClientTodaySessionControllerDeps, "state">, date: string, value: unknown): string | null {
    const result = responseRecord(value);
    if (!responseMatchesDate(result, date)) return null;
    return rememberId(deps, date, result.session_id);
  }

  // Full GET/finish/reopen session rows use `id`. Validate their date before trusting them.
  function rememberFullSessionId(deps: Pick<ClientTodaySessionControllerDeps, "state">, date: string, value: unknown): string | null {
    const session = responseRecord(value);
    if (!responseMatchesDate(session, date)) return null;
    return rememberId(deps, date, session.id);
  }

  function sessionPathId(session: Record<string, unknown>, deps: Pick<ClientTodaySessionControllerDeps, "state">, date: string): string | null {
    const direct = responseMatchesDate(session, date) ? validSessionId(session.id) : null;
    const state = deps.state as TodaySessionIdState;
    const remembered = validSessionId(state.sessionIdsByDate?.[date]);
    const id = direct ?? remembered;
    return id ? encodeURIComponent(id) : null;
  }

  function sessionCacheKey(date: string): string {
    return "today:session:" + date;
  }

  function cacheSessionTruth(deps: ClientTodaySessionControllerDeps, date: string, value: unknown): boolean {
    const session = responseRecord(value);
    if (!rememberFullSessionId(deps, date, session)) return false;
    const cacheable = { ...session };
    delete cacheable.summary;
    deps.storeCached(sessionCacheKey(date), cacheable);
    return true;
  }

  function invalidateSessionTruth(deps: ClientTodaySessionControllerDeps): void {
    deps.invalidate("today:aggregate:" + deps.state.logDate);
    deps.invalidate(sessionCacheKey(deps.state.logDate));
    deps.invalidate("history:sessions");
  }

  function invalidateSetTruth(deps: ClientTodaySessionControllerDeps): void {
    deps.state.brief = null;
    deps.invalidate("today:aggregate:" + deps.state.logDate);
    deps.invalidate(sessionCacheKey(deps.state.logDate));
    deps.invalidate("stats");
    deps.invalidate("history:sessions");
    deps.invalidate("progress:volume");
    deps.invalidate("progress:volume-balance");
    deps.invalidate("progress:1rm:");
    deps.invalidateTodayProgression();
  }

  function logPayloadFromRow(row: HTMLElement, deps: ClientTodaySessionControllerDeps): TodaySessionSetPayloadResult {
    const timed = row.dataset.mode === "timed";
    const exercise = decodeURIComponent(row.dataset.ex || "");
    const dayNumber = row.dataset.day == null || row.dataset.day === "" ? null : Number(row.dataset.day);
    if (timed) {
      const durEl = row.querySelector<HTMLInputElement>(".in-dur");
      const sec = deps.parseDur(durEl?.value || "");
      if (sec == null || sec <= 0) {
        return { ok: false, message: "Time? e.g. 1:30 or 90", focus: () => durEl?.focus() };
      }
      if (durEl) durEl.value = deps.fmtDur(sec);
      const weightRaw = row.querySelector<HTMLInputElement>(".in-w")?.value ?? "";
      const weight = weightRaw === "" || !Number.isFinite(Number(weightRaw)) ? null : Number(weightRaw);
      return {
        ok: true,
        body: {
          exercise,
          weight,
          reps: null,
          rir: null,
          duration_sec: sec,
          exercise_mode: "timed",
          day_number: dayNumber,
          date: deps.state.logDate,
        },
      };
    }

    const wEl = row.querySelector<HTMLInputElement>(".in-w");
    const rEl = row.querySelector<HTMLInputElement>(".in-r");
    const rirEl = row.querySelector<HTMLInputElement>(".in-rir");
    const weight = wEl?.value || "";
    const reps = rEl?.value || "";
    const rir = rirEl?.value || "";
    if (reps === "") return { ok: false, message: "Reps?", focus: () => rEl?.focus() };
    return {
      ok: true,
      body: {
        exercise,
        weight: weight === "" ? null : Number(weight),
        reps: Number(reps),
        rir: rir === "" ? null : Number(rir),
        day_number: dayNumber,
        date: deps.state.logDate,
      },
    };
  }

  // Timed: raw duration. Loaded (weight>0): Epley est-1RM. Bodyweight/assisted: reps alone.
  function lastSetScore(weight: unknown, reps: unknown, durationSec: unknown): number {
    if (durationSec != null) return Number(durationSec) || 0;
    const w = Number(weight);
    const r = Number(reps);
    return w > 0 && r ? w * (1 + r / 30) : r || 0;
  }

  function fmtAssistLoad(weight: number): string {
    const abs = Math.abs(weight);
    const loadText = typeof CairnFmt !== "undefined" && typeof CairnFmt.weight === "function"
      ? CairnFmt.weight(abs)
      : `${abs} lb`;
    return `${loadText} assist`;
  }

  function lastSetLineText(
    lastSet: TodayLastSetData,
    deps: ClientTodaySessionControllerDeps,
    opts: TodayLastSetTextOpts = {},
  ): string {
    const data = responseRecord(lastSet);
    const lead = opts.fromSession ? "Previous set" : "Last time";
    let base = "";
    if (data.duration_sec != null) {
      const load = data.weight == null ? 0 : Number(data.weight);
      const time = deps.fmtDur(Number(data.duration_sec));
      base = Number.isFinite(load) && load !== 0
        ? `${lead}: ${load < 0 ? fmtAssistLoad(load) : load} × ${time}`
        : `${lead}: ${time}`;
    } else if (data.reps != null) {
      const reps = Number(data.reps);
      if (!Number.isFinite(reps)) return "";
      if (data.weight == null) {
        base = `${lead}: ${reps} reps`;
      } else {
        const weight = Number(data.weight);
        if (!Number.isFinite(weight)) return "";
        base = weight < 0 ? `${lead}: ${fmtAssistLoad(weight)} × ${reps}` : `${lead}: ${weight} × ${reps}`;
      }
    } else {
      return "";
    }
    if (opts.perSide) base = `${base} / side`;
    const dateIso = typeof data.date === "string" ? data.date : "";
    return dateIso && !opts.fromSession ? `${base} · ${humanDate(dateIso)}` : base;
  }

  function timedSetBeats(
    current: { weight: number | null; seconds: number },
    last: { weight?: unknown; duration_sec?: unknown },
  ): boolean {
    const lastSec = Number(last.duration_sec) || 0;
    const lastW = last.weight == null ? 0 : Number(last.weight) || 0;
    const w = current.weight ?? 0;
    return (w >= lastW && current.seconds > lastSec) || (w > lastW && current.seconds >= lastSec);
  }

  function currentTimedSetFromRow(
    row: HTMLElement,
    deps: Pick<ClientTodaySessionControllerDeps, "parseDur">,
  ): { weight: number | null; seconds: number } | null {
    const sec = deps.parseDur(row.querySelector<HTMLInputElement>(".in-dur")?.value || "");
    if (sec == null || sec <= 0) return null;
    const raw = row.querySelector<HTMLInputElement>(".in-w")?.value ?? "";
    const weight = raw === "" || !Number.isFinite(Number(raw)) ? null : Number(raw);
    return { weight, seconds: sec };
  }

  function currentSetScoreFromRow(row: HTMLElement, deps: Pick<ClientTodaySessionControllerDeps, "parseDur">): number | null {
    if (row.dataset.mode === "timed") {
      const sec = deps.parseDur(row.querySelector<HTMLInputElement>(".in-dur")?.value || "");
      return sec != null && sec > 0 ? lastSetScore(null, null, sec) : null;
    }
    const repsRaw = row.querySelector<HTMLInputElement>(".in-r")?.value ?? "";
    if (repsRaw === "") return null;
    const reps = Number(repsRaw);
    if (!Number.isFinite(reps) || reps <= 0) return null;
    const weightRaw = row.querySelector<HTMLInputElement>(".in-w")?.value ?? "";
    const weight = weightRaw === "" ? null : Number(weightRaw);
    return lastSetScore(weight, reps, null);
  }

  // Live "beat this" affirmation + one-tap Repeat button (via CairnTodaySessionRepeat).
  function wireLastSetLine(
    row: Element | null | undefined,
    lastSet: TodayLastSetData,
    deps: Pick<ClientTodaySessionControllerDeps, "parseDur"> & { fmtDur?(seconds: number): string },
  ): void {
    const resolved = typeof CairnTodaySessionRepeat !== "undefined"
      ? CairnTodaySessionRepeat.resolveRowLastSet(row, lastSet)
      : lastSet;
    if (!(row instanceof HTMLElement) || !resolved) return;
    const lineEl = row.closest(".ex")?.querySelector<HTMLElement>(".ex-lastset");
    if (!lineEl || lineEl.dataset.wired) return;
    lineEl.dataset.wired = "1";
    const data = responseRecord(resolved);
    const baseline = lastSetScore(data.weight, data.reps, data.duration_sec);
    const baseText = lineEl.textContent || "";
    const timed = row.dataset.mode === "timed";
    const inputs = timed
      ? [row.querySelector<HTMLInputElement>(".in-w"), row.querySelector<HTMLInputElement>(".in-dur")]
      : [row.querySelector<HTMLInputElement>(".in-w"), row.querySelector<HTMLInputElement>(".in-r")];
    if (typeof CairnTodaySessionRepeat !== "undefined") {
      CairnTodaySessionRepeat.appendRepeatButton(lineEl, row, data, baseText, deps);
    }
    const update = () => {
      let beats: boolean;
      if (timed) {
        const current = currentTimedSetFromRow(row, deps);
        beats = current != null && timedSetBeats(current, data);
      } else {
        const current = currentSetScoreFromRow(row, deps);
        beats = current != null && current > baseline;
      }
      lineEl.textContent = beats ? "That beats last time" : baseText;
      lineEl.classList.toggle("ex-lastset-beat", beats);
    };
    for (const el of inputs) {
      if (el) el.addEventListener("input", update);
    }
  }

  function weightCheckLine(kind: unknown, weight: unknown): string | null {
    const assist = typeof weight === "number" && weight < 0;
    if (kind === "unusually_high") {
      return assist ? "Less assistance than your recent sets — fine if that's right" : "Heavier than your recent sets — fine if that's right";
    }
    if (kind === "unusually_low") {
      return assist ? "More assistance than your recent sets — fine if that's right" : "Lighter than your recent sets — fine if that's right";
    }
    return null;
  }

  function showWeightCheck(card: HTMLElement | null, result: Record<string, unknown>): void {
    const check = result.weight_check;
    const kind = check && typeof check === "object" ? (check as { kind?: unknown }).kind : null;
    const text = weightCheckLine(kind, result.weight);
    if (!text) return;
    const paint = (): boolean => {
      let host: HTMLElement | null = card?.isConnected ? card : null;
      if (!host) {
        const id = result.id == null ? "" : String(result.id);
        const found = /^\d+$/.test(id) && typeof document !== "undefined" ? document.querySelector(`[data-set="${id}"]`)?.closest(".ex") : null;
        host = found instanceof HTMLElement ? found : null;
      }
      if (!host) return false;
      host.querySelector("[data-weight-check]")?.remove();
      const line = document.createElement("div");
      line.className = "ex-note";
      line.dataset.weightCheck = "1";
      const span = document.createElement("span");
      span.textContent = text;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "linkbtn linkbtn-quiet";
      button.textContent = "Dismiss";
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        line.remove();
      });
      line.append(span, document.createTextNode(" "), button);
      const anchor = host.querySelector(".logrow");
      if (anchor?.parentElement) anchor.parentElement.insertBefore(line, anchor);
      else host.appendChild(line);
      return true;
    };
    if (paint() || typeof setTimeout !== "function") return;
    let tries = 0;
    const again = () => {
      if (paint() || ++tries >= 20) return;
      setTimeout(again, 50);
    };
    setTimeout(again, 50);
  }

  const CAIRN_TODAY_SESSION_SET_MODEL: TodaySessionSetModelApi = {
    responseRecord,
    rememberMutationSessionId,
    rememberFullSessionId,
    sessionPathId,
    cacheSessionTruth,
    invalidateSessionTruth,
    invalidateSetTruth,
    logPayloadFromRow,
    lastSetScore,
    lastSetLineText,
    currentSetScoreFromRow,
    wireLastSetLine,
    weightCheckLine,
    showWeightCheck,
  };

  Object.assign(globalThis, { CairnTodaySessionSetModel: CAIRN_TODAY_SESSION_SET_MODEL });
  if (typeof window !== "undefined") window.CairnTodaySessionSetModel = CAIRN_TODAY_SESSION_SET_MODEL;
})();
