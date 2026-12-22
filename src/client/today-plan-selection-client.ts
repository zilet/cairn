// @ts-check
// Today plan-day selection: infer which plan day a session belongs to, then pick
// the next calm default when the user opens Today without explicitly choosing.

type TodayPlanSelectionItem = {
  exercise?: string | null;
  kind?: string | null;
};

type TodayPlanSelectionDay = {
  id?: number | string | null;
  day_number: number;
  items?: TodayPlanSelectionItem[] | null;
};

type TodayPlanSelectionSet = {
  exercise?: string | null;
};

type TodayPlanSelectionSession = {
  date?: string | null;
  plan_day_id?: number | string | null;
  sets?: TodayPlanSelectionSet[] | null;
};

type TodayPlanSelectionDeps = {
  state: {
    logDate: string;
    plan: TodayPlanSelectionDay[];
    // Set on every implicit pick: true when the server's choice could not be read
    // (offline / timeout) and none was remembered for this date — the surface then
    // asks the athlete to pick rather than defaulting to a day it cannot vouch for.
    planDayUnknown?: boolean;
  };
  api(path: string): Promise<unknown>;
  cachedApi?(path: string, options?: { key?: string; freshFor?: number }): Promise<unknown>;
  // The SWR tiers, for remembering the server's pick per date. Default: the globals.
  peekCached?<T = unknown>(key: string, freshFor?: number): { data: T; fresh: boolean } | null;
  storeCached?(key: string, data: unknown): void;
};

// What the day pills need to know about a day they are offering: which of its
// areas are still working through recent training, and whether that is most of
// what the day trains. Server-owned (the shared acute gate); the pill only reads
// it. A hint, never a lock — any pill is still tappable.
type TodayPlanDayRecovery = {
  recovering_groups: string[];
  mostly_recovering: boolean;
};
type TodayPlanDayRecoveryMap = Record<number, TodayPlanDayRecovery>;

(() => {
  type MovementBucket = "push" | "pull" | "lower" | "core" | "mobility" | "cardio" | "other";

  function movementBucket(name: string | null | undefined): MovementBucket {
    const n = String(name || "").toLowerCase();
    if (!n) return "other";
    if (/\b(run|ride|bike|cycle|swim|row|walk|hike|ruck|cardio|z2|tempo|interval)\b/.test(n)) return "cardio";
    if (/(90\s*\/\s*90|hip switch|mobility|stretch|cat[\s-]?cow|cossack|thoracic|opener|ankle|wrist prep)/.test(n)) return "mobility";
    if (/(plank|dead\s*bug|hollow|bird\s*dog|pallof|crunch|sit[\s-]?up|leg raise|rollout|carry|farmer|suitcase)/.test(n)) return "core";
    if (/(squat|deadlift|lunge|hinge|\brdl\b|leg press|leg curl|leg extension|hip thrust|glute|step[\s-]?up|calf|split squat|bulgarian)/.test(n)) return "lower";
    if (/(bench|overhead press|\bohp\b|push[\s-]?up|\bdip\b|\bfly\b|lateral raise|press|tricep|pushdown|skullcrusher)/.test(n)) return "push";
    if (/(\brow\b|pull[\s-]?up|pulldown|chin[\s-]?up|curl|face pull|\blat\b|shrug|pull[\s-]?over|rear delt)/.test(n)) return "pull";
    return "other";
  }

  function bucketSet(names: Array<string | null | undefined>): Set<MovementBucket> {
    const out = new Set<MovementBucket>();
    for (const name of names) {
      const bucket = movementBucket(name);
      if (bucket !== "other" && bucket !== "mobility") out.add(bucket);
    }
    return out;
  }

  function planDayNumberForSession(
    session: TodayPlanSelectionSession | null | undefined,
    plan: TodayPlanSelectionDay[] | null | undefined,
  ): number | null {
    const days = Array.isArray(plan) ? plan : [];
    if (!session || !(session.sets || []).length) return null;
    const byId = days.find((day) => Number(day.id) === Number(session.plan_day_id));
    if (byId) return byId.day_number;

    const loggedNames = new Set((session.sets || []).map((set) => set.exercise).filter(Boolean));
    let best: { day_number: number; hits: number } | null = null;
    for (const day of days) {
      const plannedNames = new Set((day.items || []).map((item) => item.exercise));
      let hits = 0;
      loggedNames.forEach((name) => { if (plannedNames.has(name)) hits++; });
      if (hits && (!best || hits > best.hits)) best = { day_number: day.day_number, hits };
    }
    if (best) return best.day_number;

    const loggedBuckets = bucketSet((session.sets || []).map((set) => set.exercise));
    let groupBest: { day_number: number; hits: number; ratio: number } | null = null;
    if (loggedBuckets.size) {
      for (const day of days) {
        const plannedBuckets = bucketSet((day.items || []).filter((item) => item.kind !== "cardio").map((item) => item.exercise));
        let hits = 0;
        loggedBuckets.forEach((bucket) => { if (plannedBuckets.has(bucket)) hits++; });
        if (!hits) continue;
        const ratio = hits / Math.max(1, Math.min(loggedBuckets.size, plannedBuckets.size));
        if (!groupBest || hits > groupBest.hits || (hits === groupBest.hits && ratio > groupBest.ratio)) {
          groupBest = { day_number: day.day_number, hits, ratio };
        }
      }
    }
    return groupBest?.day_number ?? null;
  }

  // The server's pick for a date, remembered in the SWR tiers so an offline or
  // timed-out open still lands on the day the server chose — never on day 1.
  const PLAN_DAY_KEY_PREFIX = "today:plan-day:";
  const planDayKey = (date: string) => PLAN_DAY_KEY_PREFIX + date;

  type SwrGlobals = {
    peekCached?<T = unknown>(key: string, freshFor?: number): { data: T; fresh: boolean } | null;
    swrSet?(key: string, data: unknown): void;
  };

  function peekRemembered(deps: TodayPlanSelectionDeps, date: string): { data: unknown } | null {
    try {
      const peek = deps.peekCached ?? (globalThis as SwrGlobals).peekCached;
      return peek ? peek(planDayKey(date)) : null;
    } catch {
      return null;
    }
  }

  function remember(deps: TodayPlanSelectionDeps, date: string, selected: unknown): void {
    try {
      const store = deps.storeCached ?? (globalThis as SwrGlobals).swrSet;
      store?.(planDayKey(date), selected);
    } catch {}
  }

  // The server's answer, read against the loaded plan. `null` = a calendar run or
  // rest day (no lift selected).
  // `offline`: the answer is a remembered pick, not the server's word now. A day it
  // names that the loaded plan no longer has (the plan was edited since) is then no
  // answer at all — the surface asks the athlete rather than guessing day 1.
  function dayFromSelection(selected: unknown, plan: TodayPlanSelectionDay[], deps?: TodayPlanSelectionDeps): number | null {
    const row = selected as { day_number?: unknown; source?: unknown } | null;
    // A calendar run or rest day has no plan day at all. Falling back to the first
    // plan day here put Push's lift list under a Brief that said "run day"; null keeps
    // the lift area empty while the pills still let the athlete train anyway.
    if (row?.source === "calendar" && row.day_number == null) return null;
    const dayNumber = Number(row?.day_number);
    if (Number.isFinite(dayNumber) && plan.some((day) => day.day_number === dayNumber)) return dayNumber;
    if (deps) {
      deps.state.planDayUnknown = true;
      return null;
    }
    return plan[0]?.day_number ?? 1;
  }

  async function suggestedPlanDayNumber(
    session: TodayPlanSelectionSession | null | undefined,
    isToday: boolean,
    deps: TodayPlanSelectionDeps,
  ): Promise<number | null> {
    const plan = deps.state.plan || [];
    deps.state.planDayUnknown = false;
    const currentLoggedDay = planDayNumberForSession(session, plan);
    if (currentLoggedDay) return currentLoggedDay;
    if (!isToday) return plan[0]?.day_number ?? 1;

    const date = deps.state.logDate;
    let selected: unknown;
    try {
      // The adaptive selector is server-owned. A direct read avoids accepting a
      // stale browser history cache after a chat or plan edit.
      selected = await deps.api(`/today-plan-day?date=${encodeURIComponent(date)}`);
    } catch {
      // Offline or timed out. The pick the server made for THIS date earlier stands
      // (a set queued now must land on that day); with none remembered, nothing is
      // selected and the surface asks the athlete to pick — day 1 is only a guess.
      const remembered = peekRemembered(deps, date);
      if (remembered) return dayFromSelection(remembered.data, plan, deps);
      deps.state.planDayUnknown = true;
      return null;
    }
    remember(deps, date, selected);
    return dayFromSelection(selected, plan);
  }

  function planDayRecoveryFromSelection(payload: unknown): TodayPlanDayRecoveryMap {
    const candidates = (payload as { candidates?: unknown } | null)?.candidates;
    if (!Array.isArray(candidates)) return {};
    const out: TodayPlanDayRecoveryMap = {};
    for (const entry of candidates) {
      const row = entry as { day_number?: unknown; recovering_groups?: unknown; mostly_recovering?: unknown } | null;
      const dayNumber = Number(row?.day_number);
      if (!Number.isFinite(dayNumber)) continue;
      const groups = Array.isArray(row?.recovering_groups)
        ? row.recovering_groups.map((group) => String(group)).filter(Boolean)
        : [];
      out[dayNumber] = { recovering_groups: groups, mostly_recovering: row?.mostly_recovering === true };
    }
    return out;
  }

  // Shares one request with suggestedPlanDayNumber: api() dedupes concurrent
  // callers of the same path, so asking for the whole selection twice in a render
  // is one network read. A failure is silence — a missing hint never blocks a pill.
  async function loadPlanDayRecovery(date: string, deps: Pick<TodayPlanSelectionDeps, "api">): Promise<TodayPlanDayRecoveryMap> {
    try {
      return planDayRecoveryFromSelection(await deps.api(`/today-plan-day?date=${encodeURIComponent(date)}`));
    } catch {
      return {};
    }
  }

  const CAIRN_TODAY_PLAN_SELECTION = {
    planDayNumberForSession,
    suggestedPlanDayNumber,
    planDayRecoveryFromSelection,
    loadPlanDayRecovery,
  };

  Object.assign(globalThis, { CairnTodayPlanSelection: CAIRN_TODAY_PLAN_SELECTION });

  if (typeof window !== "undefined") {
    window.CairnTodayPlanSelection = CAIRN_TODAY_PLAN_SELECTION;
  }
})();
