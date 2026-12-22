// @ts-check
// Today compatibility bridges: small adapters that preserve legacy globals while
// the focused controllers own the behavior.
{
type TodayCompatibilityBridgesInput = {
  api(path: string, opts?: RequestInit & { headers?: Record<string, string> }): Promise<unknown>;
  dependencies(): ClientTodayDependenciesContext;
};

type TodayCompatibilityBriefRead = { _provisional?: boolean } | null | undefined;
type TodayCompatibilityBriefOptions = Parameters<Window["CairnTodayBriefController"]["wireBrief"]>[1];
type TodayCompatibilitySessionSuggestOptions = Parameters<Window["CairnTodaySessionSuggestController"]["askForSession"]>[0];

type TodayCompatibilityBridgesContext = {
  briefDeps(): ClientTodayBriefControllerDeps;
  sessionSuggestDeps(): Parameters<Window["CairnTodaySessionSuggestController"]["askForSession"]>[1];
  sessionDeps(): ClientTodaySessionControllerDeps;
  postExerciseMode(name: string, mode: string): Promise<unknown>;
  reconnectSessionSuggest(job?: unknown): unknown;
  revealSessionComposer(): void;
  askForSession(opts?: TodayCompatibilitySessionSuggestOptions): Promise<void>;
  sessionDoneCard(session: unknown, day: unknown, options: { isToday: boolean }): string;
  wireLogRow(row: Element | null | undefined): void;
  wireSkips(): void;
  wireBrief(read: TodayCompatibilityBriefRead, options: TodayCompatibilityBriefOptions): void;
  reconnectDayReadOverride(job: unknown): unknown;
  scheduleRxRefresh(): void;
  invalidateTodayProgression(): void;
  refreshAdaptedRx(): Promise<void>;
  setupAddExercise(): Promise<void>;
  garminSessionCard(value: unknown): string;
  loadWearable(isToday: unknown): Promise<void>;
  loadTableHint(): Promise<void>;
  loadContextBanner(): Promise<void>;
  loadHealthFocusBanner(): Promise<void>;
};

function makeTodayCompatibilityBridges(input: TodayCompatibilityBridgesInput): TodayCompatibilityBridgesContext {
  const deps = () => input.dependencies();
  const briefDeps = () => deps().brief();
  const sessionSuggestDeps = () => deps().sessionSuggest();
  const sessionDeps = () => deps().session();
  const progressionDeps = () => deps().progression();
  const addExerciseDeps = () => deps().addExercise();
  const sideLoaderDeps = () => deps().sideLoaders();

  // The add form's own code is the lazy "add-exercise" bundle. The first tap opens the form
  // and takes the keyboard inside the gesture; what is tapped before the code is in (it is
  // warmed on idle, so rarely) is carried out once it is.
  function armAddExercise(add: ReturnType<typeof addExerciseDeps>): void {
    const find = (id: string) => add.root.querySelector<HTMLElement>(id);
    const [btn, form, input] = ["#addExBtn", "#addExForm", "#addExInput"].map(find);
    if (!btn || !form || !input) return;
    const open = (): void => {
      let early = "";
      const onTap = (event: Event): void => {
        early = (event.target as Element | null)?.closest?.("#addExGo, #addExCancel")?.id || early;
      };
      const onKey = (event: KeyboardEvent): void => {
        const id = ({ Enter: "addExGo", Escape: "addExCancel" } as Record<string, string>)[event.key];
        if (!id) return;
        event.preventDefault();
        early = id;
      };
      const settle = (on: boolean): void => {
        form.hidden = !on;
        btn.hidden = on;
      };
      form.addEventListener("click", onTap);
      form.addEventListener("keydown", onKey);
      settle(true);
      input.focus();
      const release = (): void => {
        form.removeEventListener("click", onTap);
        form.removeEventListener("keydown", onKey);
      };
      void Promise.resolve(
        withBundle("add-exercise", () => {
          release();
          if (!btn.isConnected) return; // repainted meanwhile: the new form has its own tap
          void CairnTodayAddExerciseController.setupAddExercise(add, true);
          if (early) find(`#${early}`)?.click();
        })
      ).catch(() => {
        release();
        settle(false);
        btn.addEventListener("click", open, { once: true });
        add.toast("Couldn’t open that. Check your connection and try again.");
      });
    };
    btn.addEventListener("click", open, { once: true });
  }

  return {
    briefDeps,
    sessionSuggestDeps,
    sessionDeps,

    postExerciseMode(name: string, mode: string) {
      return input.api("/exercises", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, mode }),
      });
    },

    reconnectSessionSuggest(job?: unknown) {
      return CairnTodaySessionSuggestController.reconnectSessionSuggest(job, sessionSuggestDeps());
    },

    revealSessionComposer() {
      CairnTodaySessionSuggestController.revealSessionComposer(sessionSuggestDeps());
    },

    async askForSession(opts: TodayCompatibilitySessionSuggestOptions = {}) {
      await CairnTodaySessionSuggestController.askForSession(opts, sessionSuggestDeps());
    },

    sessionDoneCard(session: unknown, day: unknown, { isToday }: { isToday: boolean }) {
      return CairnTodaySessionStatus.sessionDoneCardHtml(
        session as Record<string, unknown> | null | undefined,
        day as { name?: unknown } | null | undefined,
        { isToday },
      );
    },

    wireLogRow(row: Element | null | undefined) {
      CairnTodaySessionController.wireLogRow(row, sessionDeps());
    },

    wireSkips() {
      CairnTodaySessionController.wireSkips(sessionDeps());
    },

    wireBrief(read: TodayCompatibilityBriefRead, options: TodayCompatibilityBriefOptions) {
      CairnTodayBriefController.wireBrief(read as Parameters<Window["CairnTodayBriefController"]["wireBrief"]>[0], options, briefDeps());
    },

    reconnectDayReadOverride(job: unknown) {
      return CairnTodayBriefController.reconnectDayReadOverride(job, briefDeps());
    },

    scheduleRxRefresh() {
      CairnTodayProgressionController.scheduleRxRefresh(progressionDeps());
    },

    invalidateTodayProgression() {
      CairnTodayProgressionController.invalidateTodayProgression(progressionDeps());
    },

    async refreshAdaptedRx() {
      await CairnTodayProgressionController.refreshAdaptedRx(progressionDeps());
    },

    async setupAddExercise() {
      const addDeps = addExerciseDeps();
      armAddExercise(addDeps);
      const removeAddedCard = async (exercise: string, card: HTMLElement | null) => {
        const sess = sessionDeps();
        const res = (await sess.api("/daily-session/items", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ date: addDeps.state.logDate, exercise }),
          acceptErrorBody: true,
        })) as Record<string, unknown> | null;
        if (!res || res.ok !== true) {
          sess.toast(String(res?.error || `Couldn't remove ${exercise}.`));
          return;
        }
        if (card) sess.collapseEl(card, () => card.remove());
        if (typeof CairnWriteInvalidation !== "undefined") CairnWriteInvalidation.invalidateWrite("session_add_items");
        for (const p of ["today:session:", "today:daily-session:", "today:aggregate:", "today:open:"]) {
          sess.invalidate(p + addDeps.state.logDate);
        }
        sess.toast(`Removed ${exercise}`);
      };
      if (typeof CairnTodaySessionAskSheet !== "undefined") {
        CairnTodaySessionAskSheet.wireAddedRemovals?.(addDeps.root, removeAddedCard);
        CairnTodaySessionAskSheet.wireIdeateButton?.(addDeps.root, () => {
          void withBundle("session-ideate", () => {
            const suggest = sessionSuggestDeps();
            const sess = sessionDeps();
            CairnSessionAdditionsController.open({
              root: addDeps.root,
              state: addDeps.state,
              api: suggest.api,
              runOp: suggest.runOp,
              exCard: addDeps.exCard,
              wireGuides: addDeps.wireGuides,
              wireLogRow: addDeps.wireLogRow,
              wireSkips: addDeps.wireSkips,
              onCardInserted: (cardEl: HTMLElement) => {
                CairnTodaySessionAskSheet?.wireAddedRemovals?.(cardEl, removeAddedCard);
              },
              invalidate: suggest.invalidate,
              reducedMotion: suggest.reducedMotion,
              toast: sess.toast,
              collapseEl: sess.collapseEl,
              fmtDur: sess.fmtDur,
            });
          });
        });
      }
    },

    garminSessionCard(value: unknown) {
      return CairnTodaySideLoaders.garminSessionCard(value);
    },

    async loadWearable(isToday: unknown) {
      await CairnTodaySideLoaders.loadWearable(isToday, sideLoaderDeps());
    },

    async loadTableHint() {
      await CairnTodaySideLoaders.loadTableHint(sideLoaderDeps());
    },

    async loadContextBanner() {
      await CairnTodaySideLoaders.loadContextBanner(sideLoaderDeps());
    },

    async loadHealthFocusBanner() {
      await CairnTodaySideLoaders.loadHealthFocusBanner(sideLoaderDeps());
    },
  };
}

const CAIRN_TODAY_COMPATIBILITY_BRIDGES = {
  create: makeTodayCompatibilityBridges,
};

Object.assign(globalThis, { CairnTodayCompatibilityBridges: CAIRN_TODAY_COMPATIBILITY_BRIDGES });

if (typeof window !== "undefined") {
  Object.assign(window, { CairnTodayCompatibilityBridges: CAIRN_TODAY_COMPATIBILITY_BRIDGES });
}
}
