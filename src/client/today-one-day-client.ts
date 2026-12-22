// @ts-check
// ONE DAY ON SCREEN. Today is painted from several answers (the Brief's read, the plan-day
// pick, the week strip), and the day can honestly move between two of them: a workout syncs,
// a plan edit lands. Whichever answer lands last, this compares the plan day each one names;
// when they differ, the older answers are dropped and Today repaints once from the server,
// so the lift line, the strip, its "in place of" note and Start all name one day without a
// reload. Asked by the Brief's own read (today-brief-controller.ts) and by the strip
// (today-strip-controller.ts).
{
  type Line = import("../contracts/client-api.js").ClientTodayStrengthLine;
  type OneDayState = {
    tab?: string;
    logDate: string;
    day?: number | null;
    dayPicked?: boolean;
    brief?: { date: string; read: { strength_line?: unknown; _cached?: boolean; _provisional?: boolean } } | null;
    _briefInflight?: unknown;
  };
  type OneDayDeps = {
    state: OneDayState;
    localISO(): string;
    peek(key: string): { data: unknown } | null | undefined;
    /** Drop every held answer that names the day (WRITE_TARGETS.day_moved). */
    drop(): void;
    repaint(): unknown;
  };

  /** Two answers still apart after a repaint are the server's to explain, never a loop. */
  const AGAIN_AFTER_MS = 10000;
  let settledAt = Number.NEGATIVE_INFINITY;

  /** The plan day a server line names for `date`, while nothing is lifted yet; else null. */
  function openDayOf(line: unknown, date: string): number | null {
    const l = line && typeof line === "object" ? (line as Partial<Line>) : null;
    if (!l || l.state !== "not_started" || l.day_number == null || (l.date && l.date !== date)) return null;
    return Number(l.day_number);
  }

  function disagrees(deps: Pick<OneDayDeps, "state" | "localISO" | "peek">): boolean {
    const { state } = deps;
    const date = state.logDate;
    const read = state.brief && state.brief.date === date ? state.brief.read : null;
    if (state.tab !== "today" || date !== deps.localISO() || state._briefInflight) return false;
    if (!read || read._cached || read._provisional) return false; // the real read is still coming
    const said = openDayOf(read.strength_line, date);
    if (said == null) return false;
    const week = deps.peek("plan:week")?.data as { strength_line?: unknown } | null | undefined;
    // A day the athlete tapped open is theirs, not an answer to reconcile.
    const others = [
      state.dayPicked || state.day == null ? null : Number(state.day),
      openDayOf(week?.strength_line, date),
    ];
    return others.some((day) => day != null && day !== said);
  }

  /** True when the screen named two days and is being repainted. */
  function settle(deps?: OneDayDeps): boolean {
    const d = deps ?? pageDeps();
    if (!disagrees(d) || Date.now() - settledAt < AGAIN_AFTER_MS) return false;
    settledAt = Date.now();
    d.drop();
    void d.repaint();
    return true;
  }

  function pageDeps(): OneDayDeps {
    return {
      state: state as unknown as OneDayState,
      localISO: () => localISO(),
      peek: (key) => peekCached(key),
      drop: () => {
        CairnWriteInvalidation.invalidateWrite("day_moved");
      },
      repaint: () => renderToday({ soft: true }),
    };
  }

  /** Whether what Start would open is another plan day than the one it stood under. */
  function opensAnother(
    plan: readonly object[],
    shownDay: unknown,
    preview: { plan_day_id?: unknown } | null
  ): boolean {
    if (shownDay == null || preview?.plan_day_id == null) return false;
    const days = plan as readonly { id?: unknown; day_number?: unknown }[];
    const shown = days.find((day) => Number(day.day_number) === Number(shownDay));
    return shown?.id != null && Number(shown.id) !== Number(preview.plan_day_id);
  }

  const CAIRN_TODAY_ONE_DAY = { disagrees, settle, opensAnother };
  Object.assign(globalThis, { CairnTodayOneDay: CAIRN_TODAY_ONE_DAY });
}
